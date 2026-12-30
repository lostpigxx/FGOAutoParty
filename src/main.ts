import {
  buildBondCatalog,
  isChaoticSevenKnightsSpecial,
  ownEquipUsable,
  servantMatchesAnyForm,
  servantMatchesTrait,
  servantPassesFilters,
  supportCeOptions,
  svSnapshots,
  toCeItems,
  toServantInfo,
  traitText,
  type BondCeCatalog,
  type ServantInfo,
  type ServantViewFilters,
} from "./data";
import { optimizePlans, type CeItem, type OptimizeInput, type OptimizeResult } from "./optimizer";
import {
  buildConfig,
  parseConfig,
  parseSlotIndex,
  parseSlotStore,
  type CeSortMode,
  type ConfigSlot,
  type ParsedConfig,
  type PersistedConfig,
  type SlotIndex,
  type SlotStore,
  type TeamPreset,
} from "./config";
import { parseCaptureJson, type SvtIdMap } from "./capture";
import type { Ce, Servant } from "./types";

/** 公开部署的纯静态构建 (vite build --mode static): 不调用会写盘的数据更新接口 */
const STATIC_DEPLOY = import.meta.env.MODE === "static";

declare const __FGO_DATA_VERSION__: string;
/** 数据快照的内容版本 (构建时由 vite.config.ts 注入); 变化时 URL 也随之变化 */
const DATA_VERSION = typeof __FGO_DATA_VERSION__ === "string" ? __FGO_DATA_VERSION__ : "dev";

// ---------------------------------------------------------------------------
// 状态
// ---------------------------------------------------------------------------

const state = {
  costLimit: 116,
  ownSlots: 5,
  maxCes: 5,
  /** 冠位战从者数: 每位提供 1 个免费礼装位 (不超过 maxCes - ownSlots) */
  grandServants: 0,
  includeSupport: true,
  supportMode: "auto" as string,
  /** 冠位助战礼装 (第二助战位, 默认无) */
  supportMode2: "none" as string,
  autoPickFree: true,
  /** 自动计算: 改动后立即重算; false=手动点「计算队伍」 */
  autoCalc: true,
  /** 深度搜索: 多起点收敛逃逸局部最优 (多职介更优但更慢; false=单起点快速模式) */
  deepSearch: true,
  /** 战斗形象手动选择: 从者title -> 形态key; 缺省=自动选最优 (搜索所有形态) */
  formSel: new Map<string, string>(),
  /** 礼装id -> 是否满破 (每张至多 1 张) */
  ownedCes: new Map<string, boolean>(),
  ownedSv: new Set<string>(),
  locked: [] as string[],
  /** 配队快捷预设: 只改锁定从者与职阶筛选, 属于当前账号配置槽 */
  teamPresets: [] as TeamPreset[],
  activeTeamId: "",
  /** 已满羁绊从者: 锁定者仍上阵并计 Cost, 但不计羁绊加成 */
  maxBondSv: new Set<string>(),
  extraTraits: new Map<string, string[]>(),
  svSearch: "",
  /** 从者列表隐藏未勾选「持有」的从者 */
  hideUnchecked: false,
  rarityFilter: new Set(["1", "2", "3", "4", "5"]),
  classFilter: new Set<string>(),
  traitFilter: new Set<string>(),
  /** 佩戴礼装列表排序方式 */
  ceSort: "bonus" as CeSortMode,
};

let catalog: BondCeCatalog[] = [];
let catalogById = new Map<string, BondCeCatalog>();
let servants: Servant[] = [];
let servantsByTitle = new Map<string, Servant>();
/** 抓包导入用的 svtId 映射；加载失败时为 null（不影响主界面） */
let svtMap: SvtIdMap | null = null;

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el as T;
};

/** 头像资源路径: 用 序号.png (纯 ASCII, 防 Windows 中文乱码); 缺序号回退标题 */
function svAvatarSrc(title: string): string {
  const no = servantsByTitle.get(title)?.collectionNo;
  return `data/sv-avatar/${no ? no : encodeURIComponent(title)}.png?v=${DATA_VERSION}`;
}

/**
 * 职阶图标: Mooncell 官方职阶图标 (金卡 4-5★ / 银卡 3★ / 铜卡 1-2★);
 * UnBeast 复用 Beast 图标, 未知职阶回退为纯文字
 */
const CLASS_ICON_ALIAS: Record<string, string> = { UnBeast: "Beast" };
function classIconSrc(className: string, rarity: number): string {
  const name = CLASS_ICON_ALIAS[className] ?? className;
  if (!/^[A-Za-z0-9]+$/.test(name)) return "";
  const tier = rarity >= 4 ? "gold" : rarity === 3 ? "silver" : "bronze";
  return `data/class-icon/${tier}/${name}.png?v=${DATA_VERSION}`;
}

/** 礼装卡面: 优先 webp (体积小), 新抓取尚未转换时回退 png, 都没有则隐藏/移除 */
function ceArtUrl(id: string): string {
  return `data/ce-img/${encodeURIComponent(id)}.webp?v=${DATA_VERSION}`;
}

function ceArtError(img: HTMLImageElement) {
  if (!img.dataset.fallbackTried) {
    img.dataset.fallbackTried = "1";
    img.src = img.src.replace(/\.webp(?=$|\?)/, ".png");
    return;
  }
  if (img.classList.contains("ce-art")) img.remove();
  else img.style.display = "none";
}
(window as unknown as { ceArtError: (img: HTMLImageElement) => void }).ceArtError = ceArtError;

function svInfoWithExtra(title: string): ServantInfo {
  const s = servantsByTitle.get(title);
  if (!s) throw new Error(`servant not found: ${title}`);
  const base = toServantInfo(s);
  base.extraTraits = state.extraTraits.get(title) ?? [];
  base.maxBond = state.maxBondSv.has(title);
  // 手动锁定的战斗形象: 直接用该形态快照 (不再自动跨形态搜索)
  const sel = state.formSel.get(title);
  if (sel && base.forms?.length) {
    const i = base.forms.findIndex((f) => f.key === sel);
    if (i >= 0) return svSnapshots(base)[i];
  }
  return base;
}

const KEY_TRAIT_SHORT: Record<string, string> = {
  "混沌且七骑士": "混沌骑士",
  "秩序·善": "秩序·善",
  "秩序的女性": "秩序女性",
  "星": "星",
  "恶": "恶",
  "中立": "中立",
  "活在当下的人类": "活在当下",
  "兽科从者": "兽科",
  "Fate/stay night从者": "FSN",
  "持有灵衣之人": "灵衣",
};
const KEY_TRAITS = Object.keys(KEY_TRAIT_SHORT);

function traitBadges(info: ServantInfo): string[] {
  // 形态从者: 任一形态命中即显示徽标 (提示该从者"能对上"哪些 20% 礼装)
  return KEY_TRAITS.filter((t) => servantMatchesAnyForm(info, t)).map((t) => {
    const label = KEY_TRAIT_SHORT[t];
    return t === "混沌且七骑士" && isChaoticSevenKnightsSpecial(info) ? `${label}（特例）` : label;
  });
}

function starClass(r: number): string {
  return `ce-star-${r}`;
}

function esc(s: string): string {
  const div = document.createElement("div");
  div.textContent = s;
  return div.innerHTML;
}

/** 用于双引号属性值 (esc 不转义引号) */
function escAttr(s: string): string {
  return esc(s).replace(/"/g, "&quot;");
}

// ---------------------------------------------------------------------------
// 渲染: 礼装列表
// ---------------------------------------------------------------------------

/** 当前展示的礼装列表 (仅 5★ 加成礼装, ID 倒序) */
function visibleCes(): BondCeCatalog[] {
  return catalog
    .filter((c) => ownEquipUsable(c)) // 剔除 <5% 鸡肋 (2.5% 等)
    // 按礼装 ID 倒序 (新礼装在前, 与从者"新从者在前"一致;
    // 国服未实装的一般是最新一批高 ID, 聚在一起方便快速取消勾选)
    .sort((a, b) => Number(b.id) - Number(a.id) || a.name.localeCompare(b.name));
}

function renderCeList() {
  const list = $<HTMLDivElement>("ceList");
  list.innerHTML = visibleCes()
    .map((c) => {
      const trait = c.traits.length
        ? ` <span class="trait">〔${esc(traitText(c.traits))}〕</span>`
        : "";
      return `<div class="ce-row">
        <input type="checkbox" id="ce-owned-${escAttr(c.id)}" class="ce-owned" data-id="${esc(c.id)}" aria-label="持有 ${escAttr(c.name)}" ${state.ownedCes.has(c.id) ? "checked" : ""} />
        <img class="ce-art" data-id="${esc(c.id)}" src="${ceArtUrl(c.id)}" alt="${escAttr(c.name)}" loading="lazy" title="点击查看卡面" onerror="ceArtError(this)" />
        <label class="ce-main" for="ce-owned-${escAttr(c.id)}">
          <span class="ce-name"><span class="${starClass(c.rarity)}">★${c.rarity}</span> ${esc(c.name)}<span class="jp">${esc(c.jpName)}</span></span>
          <span class="ce-effect">${esc(c.summary)}${trait} · cost ${c.cost}</span>
        </label>
      </div>`;
    })
    .join("");
}

// ---------------------------------------------------------------------------
// 渲染: 从者列表
// ---------------------------------------------------------------------------

/** 当前筛选 + 搜索条件下的从者 (不含「隐藏未勾选」的显示开关) */
function filteredServants(): Servant[] {
  const q = state.svSearch.trim().toLowerCase();
  const filters = currentViewFilters();
  return servants.filter((s) => {
    if (!servantPassesFilters(svInfoWithExtra(s.title), filters)) return false;
    if (!q) return true;
    const hay = `${s.title} ${s.name} ${s.className} ${s.traits.join(" ")}`.toLowerCase();
    return hay.includes(q);
  });
}

/** 实际渲染的从者列表: 可额外隐藏未勾选「持有」的从者 */
function visibleServants(): Servant[] {
  const list = filteredServants();
  return state.hideUnchecked ? list.filter((s) => state.ownedSv.has(s.title)) : list;
}

function renderServantList() {
  const list = $<HTMLDivElement>("svList");
  const visible = visibleServants();

  const groups = new Map<number, Servant[]>();
  for (const s of visible) {
    if (!groups.has(s.rarity)) groups.set(s.rarity, []);
    groups.get(s.rarity)!.push(s);
  }
  // 同稀有度内按序号倒序 (新从者在前)
  for (const g of groups.values()) {
    g.sort((a, b) => (b.collectionNo ?? 0) - (a.collectionNo ?? 0));
  }

  let html = "";
  for (const rarity of [5, 4, 3, 2, 1]) {
    const g = groups.get(rarity);
    if (!g) continue;
    html += `<div class="sv-group-title">★${rarity}（${g.length} 名）</div>`;
    for (const s of g) {
      const info = svInfoWithExtra(s.title);
      const badges = traitBadges(info);
      const isLocked = state.locked.includes(s.title);
      const isOwned = state.ownedSv.has(s.title);
      const isMaxBond = state.maxBondSv.has(s.title);
      const classIcon = classIconSrc(s.className, s.rarity);
      const formSel = s.forms?.length
        ? `<select class="form-sel" data-title="${esc(s.title)}" title="战斗形象：特性随形象变化的从者（如 U－奥尔加玛丽形象3 为善/活在当下的人类）。自动=搜索所有形态、按全队礼装取最优并提示建议形态；也可手动锁定">
            <option value="" ${state.formSel.has(s.title) ? "" : "selected"}>形态·自动</option>
            ${s.forms.map((f) => `<option value="${esc(f.key)}" ${state.formSel.get(s.title) === f.key ? "selected" : ""}>${esc(f.label)}</option>`).join("")}
          </select>`
        : "";
      html += `<div class="sv-row ${isLocked ? "locked" : ""}" data-title="${esc(s.title)}" data-locked="${isLocked ? "1" : ""}">
        <input type="checkbox" class="sv-owned" data-title="${esc(s.title)}" aria-label="持有 ${escAttr(s.title)}" ${state.ownedSv.has(s.title) ? "checked" : ""} />
        <img class="sv-avatar" src="${svAvatarSrc(s.title)}" alt="" loading="lazy" onerror="this.style.display='none'" />
        <div class="sv-line1">
          <span class="sv-title">${esc(s.title)}</span>
        </div>
        <div class="sv-line2">
          <span class="sv-class">${classIcon ? `<img class="class-icon" src="${classIcon}" alt="" loading="lazy" onerror="this.style.display='none'" />` : ""}${esc(s.className)}</span>
        </div>
        <div class="sv-line3 sv-traits">${badges.length ? badges.map(esc).join(" / ") : "—"}</div>
        ${formSel}
        <div class="sv-actions">
          ${s.hasCostume
            ? `<label class="sv-costume-label" title="该从者有灵衣，默认视为已解锁（持有灵衣之人特性）；国服未实装的可取消勾选">灵衣
              <input type="checkbox" class="sv-costume" data-title="${esc(s.title)}" ${info.extraTraits.includes("持有灵衣之人") ? "checked" : ""} />
            </label>`
            : ""}
          <button type="button" class="max-bond-btn${isMaxBond ? " active" : ""}" data-title="${esc(s.title)}" aria-pressed="${isMaxBond ? "true" : "false"}"${isOwned ? "" : " disabled"} title="满羁绊：仍可锁定上阵并计 Cost，但不计羁绊加成；未锁定时不进补位候选池">${isMaxBond ? "已满羁绊" : "未满羁绊"}</button>
          <button type="button" class="lock${isLocked ? " active" : ""}" data-title="${esc(s.title)}" aria-pressed="${isLocked ? "true" : "false"}">${isLocked ? "已锁定" : "未锁定"}</button>
        </div>
      </div>`;
    }
  }
  list.innerHTML =
    html ||
    `<div class="meta">${
      state.hideUnchecked && state.ownedSv.size === 0
        ? "没有已勾选的从者（关闭「隐藏未勾选」可查看全部）"
        : "没有匹配的从者"
    }</div>`;

  $<HTMLDivElement>("lockedBar").innerHTML =
    state.locked.length === 0
      ? `<span class="meta">锁定从者（最多 ${state.ownSlots} 名，按顺序入队）</span>`
      : state.locked
          .map(
            (t) => `<span class="locked-chip">${esc(t)}${state.maxBondSv.has(t) ? ` <span class="max-bond-tag">满羁绊 · 不计入加成计算</span>` : ""}
              <button class="unlock" data-title="${esc(t)}">×</button></span>`,
          )
          .join("");
}

// ---------------------------------------------------------------------------
// 渲染: 助战礼装选项
// ---------------------------------------------------------------------------

/** 20% 礼装里按属性/性别/副属性判定的特性 (用于把属性加成排成一组) */
const ATTR_20_TRAITS = new Set(["星", "恶", "中立", "秩序·善", "秩序的女性", "混沌且七骑士"]);

function renderSupportOptions() {
  const optionGroup = (o: CeItem): number => {
    if (o.bonus !== 20) return 0;
    if (o.traits.length > 0 && o.traits.every((t) => CLASS_ORDER.includes(t))) return 1;
    if (o.traits.some((t) => ATTR_20_TRAITS.has(t))) return 2;
    return 3;
  };
  const ownedCeIds = new Set(state.ownedCes.keys());
  const options = [...supportCeOptions(catalog)]
    .filter((o) => ownedCeIds.has(o.id))
    .sort((a, b) => a.bonus - b.bonus || optionGroup(a) - optionGroup(b));
  const five = options.find((o) => o.bonus === 5);
  // 5% 的礼装只保留一个选项 (同加成同效果); 其余选项按羁绊加成升序
  const displayOptions = options.filter(
    (o, i) => o.bonus !== 5 || options.findIndex((x) => x.bonus === 5) === i,
  );
  const optionHtml = displayOptions
    .map(
      (o) =>
        `<option value="${esc(o.key)}">${esc(o.label)} · ${esc(traitText(o.traits))} · cost ${o.cost}</option>`,
    )
    .join("");
  const auto = `<option value="auto">自动选最优</option>`;
  const none = `<option value="none">无</option>`;
  const blackGrail = `<option value="blackgrail">黑杯 / 其他 · 0% 羁绊加成</option>`;
  const sel = $<HTMLSelectElement>("supportCeMode");
  sel.innerHTML = auto + blackGrail + optionHtml;
  const sel2 = $<HTMLSelectElement>("supportCeMode2");
  sel2.innerHTML = auto + none + optionHtml;
  // 兼容旧配置里选中的其他 5% 选项: 归一到保留下来的那一张; 不在持有池中的选择回退为 0%
  const normalizeMode = (mode: string, allowBlackGrail: boolean): string => {
    if (mode === "auto") return mode;
    if (mode === "none") return allowBlackGrail ? "blackgrail" : "none";
    if (allowBlackGrail && mode === "blackgrail") return mode;
    if (displayOptions.some((o) => o.key === mode)) return mode;
    const old = options.find((o) => o.key === mode);
    if (old?.bonus === 5 && five) return five.key;
    return allowBlackGrail ? "blackgrail" : "none";
  };
  state.supportMode = normalizeMode(state.supportMode, true);
  state.supportMode2 = normalizeMode(state.supportMode2, false);
  sel.value = state.supportMode;
  sel2.value = state.supportMode2;
}

// ---------------------------------------------------------------------------
// 渲染: 职阶 / 特性筛选
// ---------------------------------------------------------------------------

// 职阶显示顺序 (游戏内顺序)
const CLASS_ORDER = [
  "Saber", "Archer", "Lancer", "Rider", "Caster", "Assassin", "Berserker",
  "Shielder", "Ruler", "Avenger", "MoonCancer", "Alterego", "Foreigner",
  "Pretender", "Beast", "UnBeast",
];

function renderClassChips() {
  const el = $<HTMLSpanElement>("classFilter");
  const classes = [...new Set(servants.map((s) => s.className).filter(Boolean))];
  classes.sort((a, b) => {
    const ia = CLASS_ORDER.indexOf(a);
    const ib = CLASS_ORDER.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a.localeCompare(b);
  });
  const allActive = state.classFilter.size === 0;
  el.innerHTML =
    `<button type="button" class="trait-chip ${allActive ? "active" : ""}" data-class="" aria-pressed="${allActive}">全部</button>` +
    classes
      .map((c) => {
        const icon = classIconSrc(c, 5);
        return `<button type="button" class="trait-chip class-chip ${state.classFilter.has(c) ? "active" : ""}" data-class="${escAttr(c)}" aria-pressed="${state.classFilter.has(c)}">${icon ? `<img class="class-chip-icon" src="${icon}" alt="" loading="lazy" onerror="this.style.display='none'" />` : ""}${esc(c)}</button>`;
      })
      .join("");
}

function renderTraitChips() {
  const el = $<HTMLSpanElement>("traitFilter");
  el.innerHTML = KEY_TRAITS.map(
    (t) =>
      `<button type="button" class="trait-chip ${state.traitFilter.has(t) ? "active" : ""}" data-trait="${escAttr(t)}" aria-pressed="${state.traitFilter.has(t)}">${esc(KEY_TRAIT_SHORT[t])}</button>`,
  ).join("");
}

// ---------------------------------------------------------------------------
// 数据状态 / 一键更新
// ---------------------------------------------------------------------------

async function loadDataStatus() {
  if (STATIC_DEPLOY) {
    const status = document.getElementById("dataStatus");
    if (status) {
      status.classList.add("snapshot-note");
      status.textContent =
        "公开部署 · 内置数据快照 · 配置仅存于当前浏览器本地\n不会上传配置 · 仅匿名统计每日访客数";
    }
    document.getElementById("refreshData")?.remove();
    document.getElementById("refreshDataHelp")?.remove();
    return;
  }
  try {
    const res = await fetch("api/status");
    if (!res.ok) return;
    const s = (await res.json()) as {
      ces: { size: number; mtime: string } | null;
      servants: { size: number; mtime: string } | null;
      ceImg: { size: number; count: number } | null;
      svAvatar: { size: number; count: number } | null;
    };
    const fmt = (iso: string) => {
      const d = new Date(iso);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    };
    const mb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)}MB` : `${(n / 1024).toFixed(0)}KB`);
    const imgPart = (t: { size: number; count: number } | null, label: string) =>
      t ? ` · ${label}图 ${t.count}张 ${mb(t.size)}` : "";
    $<HTMLSpanElement>("dataStatus").textContent = s.ces && s.servants
      ? `数据已本地保存 · 礼装 ${mb(s.ces.size)}${imgPart(s.ceImg, "卡面")} · 从者 ${mb(s.servants.size)}${imgPart(s.svAvatar, "头像")} · 最后更新 ${fmt(s.ces.mtime)}`
      : "数据文件缺失，请点击「一键更新数据」";
  } catch {
    $<HTMLSpanElement>("dataStatus").textContent = "数据状态查询不可用（开发服务器需通过 npm run dev 或 node server.mjs 启动）";
  }
}

interface VisitStats {
  date: string;
  count: number;
}

const VISIT_DAY_KEY = "fgo-visit-day";

/** 页脚今日访客数: 静态公开部署使用; 每个浏览器每天只上报一次匿名访问 */
async function loadVisitorCount() {
  const el = document.getElementById("visitorCount");
  if (!el) return;
  if (!STATIC_DEPLOY) {
    el.hidden = true;
    return;
  }
  try {
    const readRes = await fetch("api/visits", { cache: "no-store" });
    if (!readRes.ok) throw new Error("visit stats unavailable");
    let stats = (await readRes.json()) as VisitStats;
    let seen = "";
    try {
      seen = localStorage.getItem(VISIT_DAY_KEY) ?? "";
    } catch {
      /* 存储不可用时按新访客处理 */
    }
    if (seen !== stats.date) {
      const visitRes = await fetch("api/visit", { method: "POST", cache: "no-store" });
      if (visitRes.ok) {
        stats = (await visitRes.json()) as VisitStats;
        try {
          localStorage.setItem(VISIT_DAY_KEY, stats.date);
        } catch {
          /* 忽略 */
        }
      }
    }
    el.textContent = `今日访客：${stats.count}`;
  } catch {
    el.textContent = "今日访客：—";
  }
}

async function loadData(forceFresh = false) {
  // 生产构建用内容版本号做 URL, 让浏览器长期缓存; 开发/手动刷新时强制取最新
  const suffix = import.meta.env.DEV || forceFresh ? `?t=${Date.now()}` : `?v=${DATA_VERSION}`;
  const [cesRes, svRes, mapRes] = await Promise.all([
    fetch(`data/ces.json${suffix}`),
    fetch(`data/servants.json${suffix}`),
    fetch(`data/svt-map.json${suffix}`).catch(() => null),
  ]);
  if (!cesRes.ok || !svRes.ok) throw new Error("数据文件加载失败");
  const ces: Ce[] = await cesRes.json();
  const svs: Servant[] = await svRes.json();
  catalog = buildBondCatalog(ces);
  catalogById = new Map(catalog.map((c) => [c.id, c]));
  servants = svs;
  servantsByTitle = new Map(svs.map((s) => [s.title, s]));
  state.ownedSv = new Set(); // 默认全不选
  // 灵衣默认全勾上 (有灵衣 = 视为已解锁), 之后由保存的配置覆盖
  state.extraTraits = new Map(
    svs.filter((s) => s.hasCostume).map((s) => [s.title, ["持有灵衣之人"]]),
  );
  try {
    svtMap = mapRes && mapRes.ok ? ((await mapRes.json()) as SvtIdMap) : null;
  } catch {
    svtMap = null;
  }
}

/** 重新加载数据 (数据更新后调用, 会重新套用已保存的配置) */
async function reloadData() {
  await loadData(true);
  applyActiveSlotConfig();
  renderSupportOptions();
  renderClassChips();
  renderTraitChips();
  renderCeList();
  renderServantList();
  renderSlotTabs();
  recalcNow();
}

// ---------------------------------------------------------------------------
// 配置持久化 (localStorage + URL)
// ---------------------------------------------------------------------------

/** 旧版单账号配置 (仅用于首次迁移为配置槽) */
const LEGACY_LS_KEY = "fgo-bond-config-v2";
/** 旧版 v1 多槽单键存储 (仅用于迁移) */
const LEGACY_SLOTS_KEY = "fgo-bond-slots-v1";
/** v2 配置槽: 列表索引 + 每个槽独立数据键 (多标签页只写自己的槽, 避免互相覆盖) */
const SLOT_INDEX_KEY = "fgo-bond-slot-index-v2";
const SLOT_DATA_PREFIX = "fgo-bond-slot-data-v2:";
/** 当前标签页的活动槽 (sessionStorage: 每个标签页可独立查看不同账号) */
const ACTIVE_SESSION_KEY = "fgo-bond-active-slot";

const slotStore: SlotStore = { v: 1, activeId: "", slots: [] };
/** 正在应用其它标签页写入的配置时, 不回写 localStorage (避免 storage 事件循环) */
let applyingRemote = false;

function slotDataKey(id: string): string {
  return SLOT_DATA_PREFIX + id;
}

function availableCeIds(): Set<string> {
  return new Set(catalogById.keys());
}
function allTitles(): Set<string> {
  return new Set(servantsByTitle.keys());
}

function currentSettings() {
  return {
    costLimit: state.costLimit,
    ownSlots: state.ownSlots,
    maxCes: state.maxCes,
    grandServants: state.grandServants,
    includeSupport: state.includeSupport,
    supportMode: state.supportMode,
    supportMode2: state.supportMode2,
    autoPickFree: state.autoPickFree,
    autoCalc: state.autoCalc,
    deepSearch: state.deepSearch,
    classFilter: [...state.classFilter],
    traitFilter: [...state.traitFilter],
    rarityFilter: [...state.rarityFilter].map((r) => Number(r)),
    hideUnchecked: state.hideUnchecked,
    ceSort: state.ceSort,
  };
}

/** 显式反选的灵衣从者 (有灵衣者默认勾上, 这些除外) */
function currentCostumesOff(): string[] {
  return servants
    .filter((s) => s.hasCostume && !state.extraTraits.has(s.title))
    .map((s) => s.title);
}

/** 手动锁定的战斗形象选择 (缺省=自动) */
function currentFormSel(): Map<string, string> {
  return new Map(state.formSel);
}

/** 当前视图筛选 (稀有度/职阶/特性) —— 同时约束展示列表与优化结果 */
function currentViewFilters(): ServantViewFilters {
  return {
    rarity: new Set([...state.rarityFilter].map((r) => Number(r))),
    classes: state.classFilter,
    traits: state.traitFilter,
  };
}

/** 当前 state 的完整配置快照 (v2) */
function snapshotConfig(): PersistedConfig {
  ensureTeamPreset();
  syncActiveTeamPreset();
  return buildConfig({
    settings: currentSettings(),
    ownedCes: state.ownedCes,
    ownedSv: state.ownedSv,
    allTitles: allTitles(),
    locked: state.locked,
    teamPresets: state.teamPresets,
    activeTeamId: state.activeTeamId,
    maxBondSv: [...state.maxBondSv],
    costumeOffTitles: currentCostumesOff(),
    formSel: currentFormSel(),
  });
}

function activeSlot(): ConfigSlot | undefined {
  return slotStore.slots.find((s) => s.id === slotStore.activeId);
}

function activeTeamPreset(): TeamPreset | undefined {
  return state.teamPresets.find((t) => t.id === state.activeTeamId);
}

/** 老配置/空状态没有配队信息时, 用当前锁定与职阶筛选创建第一个配队 */
function ensureTeamPreset() {
  if (state.teamPresets.length === 0) {
    state.teamPresets.push({
      id: newTeamId(),
      name: nextTeamName(),
      locked: [...state.locked],
      classFilter: [...state.classFilter],
    });
    state.activeTeamId = state.teamPresets[0].id;
    return;
  }
  if (!state.teamPresets.some((t) => t.id === state.activeTeamId)) {
    state.activeTeamId = state.teamPresets[0].id;
  }
}

/** 当前配队只保存这两项; 其它设置属于整个账号配置 */
function syncActiveTeamPreset() {
  const team = activeTeamPreset();
  if (!team) return;
  team.locked = [...state.locked];
  team.classFilter = [...state.classFilter];
}

function newTeamId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return `team-${crypto.randomUUID()}`;
    }
  } catch {
    /* 回退 */
  }
  return `team-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function nextTeamName(): string {
  for (let i = 1; ; i++) {
    const name = `配队 ${i}`;
    if (!state.teamPresets.some((t) => t.name === name)) return name;
  }
}

/** 页面顶部显示持久化相关警告 (保存失败 / 存储损坏), 用户可手动关闭 */
function showStorageWarning(msg: string) {
  const el = document.getElementById("storageWarning");
  const text = document.getElementById("storageWarningText");
  if (!el || !text) return;
  text.textContent = msg;
  el.hidden = false;
}

/** 把损坏的原始数据另存一份, 避免直接被新配置覆盖 */
function backupCorruptStorage(key: string, raw: string): string | null {
  try {
    const backupKey = `${key}.corrupt-${Date.now()}`;
    localStorage.setItem(backupKey, raw);
    return backupKey;
  } catch {
    return null;
  }
}

function saveSlotIndex(): boolean {
  try {
    const index: SlotIndex = {
      v: 2,
      activeId: slotStore.activeId,
      slots: slotStore.slots.map((s) => ({ id: s.id, name: s.name })),
    };
    localStorage.setItem(SLOT_INDEX_KEY, JSON.stringify(index));
    return true;
  } catch {
    showStorageWarning("⚠ 配置保存失败：浏览器存储不可用或空间已满，当前改动可能在关闭页面后丢失。");
    return false;
  }
}

function saveSlotData(slot: ConfigSlot): boolean {
  try {
    localStorage.setItem(slotDataKey(slot.id), JSON.stringify(slot.config));
    return true;
  } catch {
    showStorageWarning("⚠ 配置保存失败：浏览器存储不可用或空间已满，当前改动可能在关闭页面后丢失。");
    return false;
  }
}

/** 读取某个账号槽的配置; 缺失/损坏时备份并回退空配置 */
function readSlotData(id: string): PersistedConfig | null {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(slotDataKey(id));
  } catch {
    return null;
  }
  if (raw === null) return null;
  try {
    const cfg = JSON.parse(raw) as PersistedConfig;
    if (!cfg || cfg.v !== 2) throw new Error("bad");
    if (!parseConfig(raw, availableCeIds(), allTitles())) throw new Error("bad");
    return cfg;
  } catch {
    const backup = backupCorruptStorage(slotDataKey(id), raw);
    showStorageWarning(
      `⚠ 账号槽配置损坏${backup ? `，原始数据已备份到 localStorage 键「${backup}」` : ""}，已用空配置替代。`,
    );
    return defaultSlotConfig();
  }
}

/** 把当前状态写入 localStorage (当前账号配置槽, 在 recalc 末尾调用) */
function persist() {
  const slot = activeSlot();
  if (!slot) return;
  slot.config = snapshotConfig();
  if (applyingRemote) return; // 远端改动只更新内存, 不回写造成事件循环
  saveSlotData(slot);
}

/** 切换当前标签页的活动槽, 并更新全局“最近活动槽” */
function setActiveSlot(id: string) {
  slotStore.activeId = id;
  try {
    sessionStorage.setItem(ACTIVE_SESSION_KEY, id);
  } catch {
    /* sessionStorage 不可用 — 只影响刷新后恢复的活动槽 */
  }
  saveSlotIndex();
}

/** 新建账号槽 (先写配置数据; 调用方决定是否切换活动槽并写索引) */
function addSlot(name: string, config: PersistedConfig): ConfigSlot {
  const slot: ConfigSlot = { id: newSlotId(), name: uniqueSlotName(name), config };
  slotStore.slots.push(slot);
  saveSlotData(slot);
  return slot;
}

/** 套用解析后的配置到 state, 并同步设置控件 */
function applyParsed(p: ParsedConfig) {
  state.costLimit = p.settings.costLimit;
  state.ownSlots = p.settings.ownSlots;
  state.maxCes = p.settings.maxCes;
  state.grandServants = p.settings.grandServants;
  state.includeSupport = p.settings.includeSupport;
  state.supportMode = p.settings.supportMode;
  state.supportMode2 = p.settings.supportMode2;
  state.autoPickFree = p.settings.autoPickFree;
  state.autoCalc = p.settings.autoCalc;
  state.deepSearch = p.settings.deepSearch;
  state.classFilter = new Set(p.settings.classFilter);
  state.traitFilter = new Set(p.settings.traitFilter);
  state.rarityFilter = new Set(p.settings.rarityFilter.map(String));
  state.hideUnchecked = p.settings.hideUnchecked;
  state.ceSort = p.settings.ceSort;
  // 剔除 <5% 鸡肋礼装 (目录未就绪时保留, boot 早期)
  // 持有即满破: 历史 false 归一为 true
  state.ownedCes = new Map(
    [...p.ownedCeIds]
      .filter(([id]) => {
        const c = catalogById.get(id);
        return c ? ownEquipUsable(c) : true;
      })
      .map(([id]) => [id, true]),
  );
  state.ownedSv = p.ownedSv;
  state.locked = p.locked;
  state.teamPresets = p.teamPresets.map((t) => ({
    id: t.id,
    name: t.name,
    locked: [...t.locked],
    classFilter: [...t.classFilter],
  }));
  state.activeTeamId = p.activeTeamId;
  state.maxBondSv = new Set(p.maxBondSv);
  state.formSel = new Map(p.formSel);
  // 灵衣: 有灵衣者默认勾上 (视为已解锁), 显式反选的除外
  const off = new Set(p.costumesOff);
  state.extraTraits = new Map();
  for (const s of servants) {
    if (s.hasCostume && !off.has(s.title)) {
      state.extraTraits.set(s.title, ["持有灵衣之人"]);
    }
  }
  syncSettingsInputs();
  renderClassChips();
  renderTraitChips();
  renderTeamTabs();
  renderSupportOptions();
}

function renderGrandFreeTip() {
  const el = $<HTMLSpanElement>("grandFreeTip");
  const free = Math.min(state.grandServants, Math.max(0, state.maxCes - state.ownSlots));
  const normal = Math.min(state.maxCes, state.ownSlots);
  el.textContent = `${normal} 张普通礼装 + ${free} 张冠位 0 cost 礼装`;
}

function syncSettingsInputs() {
  $<HTMLInputElement>("costLimit").value = String(state.costLimit);
  $<HTMLInputElement>("ownSlots").value = String(state.ownSlots);
  $<HTMLInputElement>("maxCes").value = String(state.maxCes);
  $<HTMLInputElement>("grandServants").value = String(state.grandServants);
  $<HTMLInputElement>("includeSupport").checked = state.includeSupport;
  $<HTMLSelectElement>("supportCeMode").value = state.supportMode;
  $<HTMLSelectElement>("supportCeMode2").value = state.supportMode2;
  $<HTMLInputElement>("autoPickFree").checked = state.autoPickFree;
  $<HTMLInputElement>("autoCalc").checked = state.autoCalc;
  $<HTMLInputElement>("deepSearch").checked = state.deepSearch;
  $<HTMLInputElement>("svHideUnowned").checked = state.hideUnchecked;
  document.querySelectorAll<HTMLInputElement>(".rarityFilter").forEach((cb) => {
    cb.checked = state.rarityFilter.has(cb.value);
  });
  renderGrandFreeTip();
}

function newSlotId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return `slot-${crypto.randomUUID()}`;
    }
  } catch {
    /* 回退到时间戳 + 随机数 */
  }
  return `slot-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 取一个未被占用的槽名: base / base 2 / base 3 … */
function uniqueSlotName(base: string): string {
  const taken = new Set(slotStore.slots.map((s) => s.name));
  if (!taken.has(base)) return base;
  // 「账号 N」重名时优先找下一个空闲编号, 避免出现「账号 1 2」
  if (/^账号 \d+$/.test(base)) {
    for (let i = 1; ; i++) {
      const name = `账号 ${i}`;
      if (!taken.has(name)) return name;
    }
  }
  for (let i = 2; ; i++) {
    const name = `${base} ${i}`;
    if (!taken.has(name)) return name;
  }
}

/** 新建空账号的默认名: 账号 1 / 账号 2 … */
function nextAccountName(): string {
  for (let i = 1; ; i++) {
    const name = `账号 ${i}`;
    if (!slotStore.slots.some((s) => s.name === name)) return name;
  }
}

/** 新建账号的默认配置 (与首次打开页面时的初始状态一致; 可选带入持有从者/礼装/满羁绊标记) */
function defaultSlotConfig(
  ownedSv: Set<string> = new Set(),
  ownedCes: Map<string, boolean> = new Map(),
  maxBondSv: Iterable<string> = [],
): PersistedConfig {
  return buildConfig({
    settings: {
      costLimit: 116,
      ownSlots: 5,
      maxCes: 5,
      grandServants: 0,
      includeSupport: true,
      supportMode: "auto",
      supportMode2: "none",
      autoPickFree: true,
      autoCalc: true,
      deepSearch: true,
      classFilter: [],
      traitFilter: [],
      rarityFilter: [1, 2, 3, 4, 5],
      hideUnchecked: false,
      ceSort: "bonus",
    },
    ownedCes,
    ownedSv,
    allTitles: allTitles(),
    locked: [],
    maxBondSv: [...maxBondSv],
    costumeOffTitles: [],
    formSel: new Map(),
  });
}

function applySlotConfig(slot: ConfigSlot): boolean {
  const p = parseConfig(JSON.stringify(slot.config), availableCeIds(), allTitles());
  if (!p) return false;
  applyParsed(p);
  return true;
}

function applyActiveSlotConfig(): boolean {
  const slot = activeSlot();
  return slot ? applySlotConfig(slot) : false;
}

/** 上一次公开部署曾用 sessionStorage：若本标签页还留着数据, 首次加载时迁移到 localStorage */
function migrateSessionSlots() {
  try {
    if (localStorage.getItem(SLOT_INDEX_KEY)) return;
    const sessIndex = sessionStorage.getItem(SLOT_INDEX_KEY);
    if (!sessIndex || !parseSlotIndex(sessIndex)) return;
    const dataKeys: string[] = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith(SLOT_DATA_PREFIX)) dataKeys.push(k);
    }
    localStorage.setItem(SLOT_INDEX_KEY, sessIndex);
    for (const k of dataKeys) {
      const raw = sessionStorage.getItem(k);
      if (raw !== null) localStorage.setItem(k, raw);
    }
    sessionStorage.removeItem(SLOT_INDEX_KEY);
    for (const k of dataKeys) sessionStorage.removeItem(k);
  } catch {
    /* 存储不可用或已满: 按正常流程初始化 */
  }
}

/**
 * 初始化多账号配置槽:
 * 1) 读取 v2 索引与各槽独立数据;
 * 2) 没有则把旧版 v1 多槽单键存储迁移过来;
 * 3) 再没有则把旧版单账号配置 (fgo-bond-config-v2) 迁移为「账号 1」;
 * 4) 都没有则创建默认槽。
 */
function initSlotStore() {
  migrateSessionSlots();
  let indexRaw: string | null = null;
  try {
    indexRaw = localStorage.getItem(SLOT_INDEX_KEY);
  } catch {
    /* localStorage 不可用 — 走下面的默认创建 */
  }
  if (indexRaw) {
    const index = parseSlotIndex(indexRaw);
    if (index) {
      slotStore.slots = index.slots.map((meta) => ({
        id: meta.id,
        name: meta.name,
        config: readSlotData(meta.id) ?? defaultSlotConfig(),
      }));
      // 当前标签页的活动槽优先 (各标签页可独立查看不同账号)
      let active = index.activeId;
      try {
        const sess = sessionStorage.getItem(ACTIVE_SESSION_KEY);
        if (sess && slotStore.slots.some((s) => s.id === sess)) active = sess;
      } catch {
        /* sessionStorage 不可用 — 使用索引里的 activeId */
      }
      if (!slotStore.slots.some((s) => s.id === active)) active = slotStore.slots[0].id;
      slotStore.activeId = active;
      try {
        sessionStorage.setItem(ACTIVE_SESSION_KEY, active);
      } catch {
        /* 忽略 */
      }
      return;
    }
    const backup = backupCorruptStorage(SLOT_INDEX_KEY, indexRaw);
    showStorageWarning(
      `⚠ 账号槽列表损坏${backup ? `，原始数据已备份到「${backup}」` : ""}，已尝试从旧版数据恢复。`,
    );
  }

  // 旧版 v1 多槽 (单键)
  let legacyV1: SlotStore | null = null;
  try {
    const raw = localStorage.getItem(LEGACY_SLOTS_KEY);
    if (raw) {
      const parsed = parseSlotStore(raw);
      if (parsed) {
        legacyV1 = parsed;
      } else {
        const backup = backupCorruptStorage(LEGACY_SLOTS_KEY, raw);
        if (backup) showStorageWarning(`⚠ 旧版账号槽数据损坏，已备份到「${backup}」。`);
      }
    }
  } catch {
    /* 忽略 */
  }

  let migratedKey: string | null = null;
  if (legacyV1) {
    slotStore.slots = legacyV1.slots;
    slotStore.activeId = legacyV1.activeId;
    migratedKey = LEGACY_SLOTS_KEY;
  } else {
    // 旧版单账号配置
    let legacyRaw: string | null = null;
    try {
      legacyRaw = localStorage.getItem(LEGACY_LS_KEY);
    } catch {
      /* 忽略 */
    }
    if (legacyRaw) {
      const p = parseConfig(legacyRaw, availableCeIds(), allTitles());
      if (p) {
        applyParsed(p);
        migratedKey = LEGACY_LS_KEY;
      } else {
        const backup = backupCorruptStorage(LEGACY_LS_KEY, legacyRaw);
        if (backup) showStorageWarning(`⚠ 旧版单账号配置损坏，已备份到「${backup}」。`);
      }
    }
    const id = newSlotId();
    slotStore.slots = [{ id, name: "账号 1", config: snapshotConfig() }];
    slotStore.activeId = id;
  }

  // 先写各槽数据, 再写索引; 全部成功后才清理旧键
  let allSaved = true;
  for (const slot of slotStore.slots) {
    if (!saveSlotData(slot)) allSaved = false;
  }
  if (!saveSlotIndex()) allSaved = false;
  try {
    sessionStorage.setItem(ACTIVE_SESSION_KEY, slotStore.activeId);
  } catch {
    /* 忽略 */
  }
  if (migratedKey && allSaved) {
    try {
      localStorage.removeItem(migratedKey);
    } catch {
      /* 忽略 */
    }
  }
}

/** 解析单账号配置 JSON, 同时保留原始 v2 对象 (用于导入为新账号槽) */
function parseConfigWithRaw(text: string): { parsed: ParsedConfig; raw: PersistedConfig } | null {
  const parsed = parseConfig(text, availableCeIds(), allTitles());
  if (!parsed) return null;
  try {
    const raw = JSON.parse(text) as PersistedConfig;
    if (!raw || raw.v !== 2) return null;
    return { parsed, raw };
  } catch {
    return null;
  }
}

const hintTimers = new Map<string, number>();
function showHint(id: string, msg: string) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = msg;
  const prev = hintTimers.get(id);
  if (prev) window.clearTimeout(prev);
  hintTimers.set(
    id,
    window.setTimeout(() => {
      el.textContent = "";
      hintTimers.delete(id);
    }, 4000),
  );
}
function hint(msg: string) {
  showHint("configHint", msg);
}
function slotHint(msg: string) {
  showHint("slotHint", msg);
}

// ---- 多标签页同步 (每个槽独立数据键, 只写当前槽) ----

/** 其它标签页新增/改名/删除槽后同步槽列表; 返回是否切换了当前活动槽 */
function syncSlotsFromStorageIndex(): boolean {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(SLOT_INDEX_KEY);
  } catch {
    return false;
  }
  if (!raw) return false;
  const index = parseSlotIndex(raw);
  if (!index) {
    showStorageWarning("⚠ 账号槽列表在其它页面被修改为无法读取的内容，已忽略本次同步。");
    return false;
  }
  const metaChanged =
    index.slots.length !== slotStore.slots.length ||
    index.slots.some((m, i) => {
      const cur = slotStore.slots[i];
      return !cur || cur.id !== m.id || cur.name !== m.name;
    });
  if (!metaChanged) return false;

  const oldById = new Map(slotStore.slots.map((s) => [s.id, s]));
  const oldActive = slotStore.activeId;
  const oldIndex = slotStore.slots.findIndex((s) => s.id === oldActive);
  slotStore.slots = index.slots.map((m) => {
    const existing = oldById.get(m.id);
    if (existing) {
      existing.name = m.name;
      return existing;
    }
    return { id: m.id, name: m.name, config: readSlotData(m.id) ?? defaultSlotConfig() };
  });

  if (slotStore.slots.some((s) => s.id === oldActive)) {
    renderSlotTabs();
    slotHint("账号槽列表已在其它页面更新");
    return false;
  }
  // 当前活动槽在其它页面被删除: 切到相邻槽
  const next = slotStore.slots[Math.min(Math.max(oldIndex, 0), slotStore.slots.length - 1)];
  slotStore.activeId = next.id;
  try {
    sessionStorage.setItem(ACTIVE_SESSION_KEY, next.id);
  } catch {
    /* 忽略 */
  }
  applySlotConfig(next);
  refreshAfterSlotChange();
  recalcNow();
  slotHint(`当前账号槽已在其它页面被删除，已切换到「${next.name}」`);
  return true;
}

/** 其它标签页修改了某个槽的配置: 非活动槽只更新内存; 活动槽同步到界面并重算 */
function syncSlotDataFromStorage(id: string) {
  const slot = slotStore.slots.find((s) => s.id === id);
  if (!slot) return;
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(slotDataKey(id));
  } catch {
    return;
  }
  if (raw === null) return;
  let cfg: PersistedConfig;
  let parsed: ParsedConfig;
  try {
    const parsedRaw = JSON.parse(raw) as PersistedConfig;
    if (!parsedRaw || parsedRaw.v !== 2) throw new Error("bad");
    const p = parseConfig(raw, availableCeIds(), allTitles());
    if (!p) throw new Error("bad");
    cfg = parsedRaw;
    parsed = p;
  } catch {
    showStorageWarning(`⚠ 账号槽「${slot.name}」在其它页面写入的数据无法读取，已忽略本次同步。`);
    return;
  }
  slot.config = cfg;
  if (id !== slotStore.activeId) return;

  applyingRemote = true;
  try {
    applyParsed(parsed);
    refreshAfterSlotChange();
    recalcNow();
    slotHint(`账号「${slot.name}」已在其它页面更新，已同步`);
  } finally {
    applyingRemote = false;
  }
}

function bindStorageSync() {
  window.addEventListener("storage", (e) => {
    if (e.key === SLOT_INDEX_KEY) {
      syncSlotsFromStorageIndex();
    } else if (e.key && e.key.startsWith(SLOT_DATA_PREFIX)) {
      syncSlotDataFromStorage(e.key.slice(SLOT_DATA_PREFIX.length));
    }
  });
}

// ---- 多账号配置槽 UI ----

function renderSlotTabs() {
  const tabs = $<HTMLSpanElement>("slotTabs");
  tabs.innerHTML = slotStore.slots
    .map(
      (s) =>
        `<button type="button" class="trait-chip slot-chip ${s.id === slotStore.activeId ? "active" : ""}" data-slot-id="${escAttr(s.id)}" title="切换到账号配置「${escAttr(s.name)}」">${esc(s.name)}</button>`,
    )
    .join("");
  $<HTMLButtonElement>("slotDelete").disabled = slotStore.slots.length <= 1;
}

function teamPresetTitle(team: TeamPreset): string {
  const cls = team.classFilter.length ? team.classFilter.join(" / ") : "职阶不限";
  const locked = team.locked.length ? `锁定 ${team.locked.join("、")}` : "未锁定从者";
  return `切换到配队「${team.name}」：${cls} · ${locked}`;
}

function renderTeamTabs() {
  const tabs = $<HTMLSpanElement>("teamTabs");
  tabs.innerHTML = state.teamPresets
    .map(
      (t) =>
        `<button type="button" class="trait-chip slot-chip team-chip ${t.id === state.activeTeamId ? "active" : ""}" data-team-id="${escAttr(t.id)}" title="${escAttr(teamPresetTitle(t))}">${esc(t.name)}</button>`,
    )
    .join("");
  $<HTMLButtonElement>("teamDelete").disabled = state.teamPresets.length <= 1;
}

/** 切换配队: 只替换「锁定从者」与「职阶筛选」, 其它账号设置保持不变 */
function switchTeam(id: string) {
  if (!id || id === state.activeTeamId) return;
  const next = state.teamPresets.find((t) => t.id === id);
  if (!next) return;
  persist(); // 先把当前状态写回当前配队
  state.activeTeamId = id;
  state.locked = [...next.locked];
  state.classFilter = new Set(next.classFilter);
  renderClassChips();
  renderTeamTabs();
  renderServantList();
  recalcNow();
  showHint("teamHint", `已切换到配队「${next.name}」`);
}

/** 槽变化后刷新所有配置相关视图 (不负责应用配置/重算) */
function refreshAfterSlotChange() {
  renderSupportOptions();
  renderClassChips();
  renderTraitChips();
  renderCeList();
  renderServantList();
  renderSlotTabs();
}

function switchSlot(id: string) {
  if (!id || id === slotStore.activeId) return;
  const next = slotStore.slots.find((s) => s.id === id);
  if (!next) return;
  persist(); // 先保存当前槽
  if (!applySlotConfig(next)) {
    slotHint("该账号配置无法读取，已取消切换");
    return;
  }
  setActiveSlot(id);
  refreshAfterSlotChange();
  recalcNow();
  slotHint(`已切换到「${next.name}」`);
}

function bindSlotButtons() {
  $<HTMLSpanElement>("slotTabs").addEventListener("click", (e) => {
    const chip = (e.target as HTMLElement).closest("button.slot-chip") as HTMLButtonElement | null;
    if (!chip) return;
    switchSlot(chip.dataset.slotId ?? "");
  });

  // 新建: 先保存当前槽, 再建一个默认空账号并切换过去
  $<HTMLButtonElement>("slotNew").addEventListener("click", () => {
    persist();
    const slot = addSlot(nextAccountName(), defaultSlotConfig());
    if (!applySlotConfig(slot)) {
      slotHint("新建账号槽失败：默认配置无法读取");
      return;
    }
    setActiveSlot(slot.id);
    refreshAfterSlotChange();
    recalcNow();
      slotHint(`已新建并切换到「${slot.name}」（从者/礼装均为空）`);
  });

  // 复制: 以当前槽的完整配置建一个副本并切换过去
  $<HTMLButtonElement>("slotDup").addEventListener("click", () => {
    persist();
    const cur = activeSlot();
    if (!cur) return;
    const slot = addSlot(`${cur.name} 副本`, snapshotConfig());
    setActiveSlot(slot.id);
    renderSlotTabs();
    slotHint(`已复制当前配置为「${slot.name}」并切换`);
  });

  $<HTMLButtonElement>("slotRename").addEventListener("click", () => {
    const cur = activeSlot();
    if (!cur) return;
    const input = window.prompt("重命名当前账号配置槽：", cur.name);
    if (input === null) return;
    const name = input.trim().slice(0, 40);
    if (!name) {
      slotHint("名称不能为空");
      return;
    }
    if (name === cur.name) return;
    if (slotStore.slots.some((s) => s.id !== cur.id && s.name === name)) {
      slotHint(`已存在同名账号配置槽「${name}」`);
      return;
    }
    cur.name = name;
    saveSlotIndex();
    renderSlotTabs();
    slotHint(`已重命名为「${name}」`);
  });

  $<HTMLButtonElement>("slotDelete").addEventListener("click", () => {
    if (slotStore.slots.length <= 1) {
      slotHint("至少保留一个账号配置槽");
      return;
    }
    const cur = activeSlot();
    if (!cur) return;
    if (
      !window.confirm(
        `确定删除账号配置槽「${cur.name}」？\n其中的持有/锁定/设置将一并删除，且无法恢复。`,
      )
    ) {
      return;
    }
    const idx = slotStore.slots.findIndex((s) => s.id === cur.id);
    slotStore.slots.splice(idx, 1);
    try {
      localStorage.removeItem(slotDataKey(cur.id));
    } catch {
      /* 忽略 */
    }
    const next = slotStore.slots[Math.min(idx, slotStore.slots.length - 1)];
    applySlotConfig(next);
    setActiveSlot(next.id);
    refreshAfterSlotChange();
    recalcNow();
      slotHint(`已删除「${cur.name}」，当前账号「${next.name}」`);
  });
}

function bindTeamButtons() {
  $<HTMLSpanElement>("teamTabs").addEventListener("click", (e) => {
    const chip = (e.target as HTMLElement).closest("button.team-chip") as HTMLButtonElement | null;
    if (!chip) return;
    switchTeam(chip.dataset.teamId ?? "");
  });

  $<HTMLButtonElement>("teamNew").addEventListener("click", () => {
    persist();
    const team: TeamPreset = {
      id: newTeamId(),
      name: nextTeamName(),
      locked: [...state.locked],
      classFilter: [...state.classFilter],
    };
    state.teamPresets.push(team);
    state.activeTeamId = team.id;
    renderTeamTabs();
    recalcNow();
    showHint("teamHint", `已新建配队「${team.name}」并切换（继承当前锁定与职阶筛选）`);
  });

  $<HTMLButtonElement>("teamRename").addEventListener("click", () => {
    const cur = activeTeamPreset();
    if (!cur) return;
    const input = window.prompt("重命名当前配队：", cur.name);
    if (input === null) return;
    const name = input.trim().slice(0, 40);
    if (!name) {
      showHint("teamHint", "配队名称不能为空");
      return;
    }
    if (name === cur.name) return;
    if (state.teamPresets.some((t) => t.id !== cur.id && t.name === name)) {
      showHint("teamHint", `已存在同名配队「${name}」`);
      return;
    }
    cur.name = name;
    persist();
    renderTeamTabs();
    showHint("teamHint", `已重命名为「${name}」`);
  });

  $<HTMLButtonElement>("teamDelete").addEventListener("click", () => {
    if (state.teamPresets.length <= 1) {
      showHint("teamHint", "至少保留一个配队");
      return;
    }
    const cur = activeTeamPreset();
    if (!cur) return;
    if (!window.confirm(`确定删除配队「${cur.name}」？\n其保存的锁定从者与职阶筛选将一并删除。`)) {
      return;
    }
    persist();
    const idx = state.teamPresets.findIndex((t) => t.id === cur.id);
    state.teamPresets.splice(idx, 1);
    const next = state.teamPresets[Math.min(idx, state.teamPresets.length - 1)];
    state.activeTeamId = next.id;
    state.locked = [...next.locked];
    state.classFilter = new Set(next.classFilter);
    renderClassChips();
    renderTeamTabs();
    renderServantList();
    recalcNow();
    showHint("teamHint", `已删除配队「${cur.name}」，当前配队「${next.name}」`);
  });
}

// ---- 选择弹窗 / 下载工具 ----

type ChoiceKey = "a" | "b" | "cancel";
let choiceResolve: ((key: ChoiceKey) => void) | null = null;

/** 三选一弹窗: a / b / cancel (取消) */
function askChoice(opts: {
  title: string;
  text: string;
  a: string;
  b: string;
  cancel?: string;
}): Promise<ChoiceKey> {
  return new Promise((resolve) => {
    $<HTMLHeadingElement>("choiceTitle").textContent = opts.title;
    $<HTMLParagraphElement>("choiceText").textContent = opts.text;
    $<HTMLButtonElement>("choiceA").textContent = opts.a;
    $<HTMLButtonElement>("choiceB").textContent = opts.b;
    $<HTMLButtonElement>("choiceCancel").textContent = opts.cancel ?? "取消";
    choiceResolve = resolve;
    $<HTMLDivElement>("choiceModal").hidden = false;
    $<HTMLButtonElement>("choiceA").focus();
  });
}

function bindChoiceModal() {
  const modal = $<HTMLDivElement>("choiceModal");
  const finish = (key: ChoiceKey) => {
    if (modal.hidden) return;
    modal.hidden = true;
    const resolve = choiceResolve;
    choiceResolve = null;
    resolve?.(key);
  };
  $<HTMLButtonElement>("choiceA").addEventListener("click", () => finish("a"));
  $<HTMLButtonElement>("choiceB").addEventListener("click", () => finish("b"));
  $<HTMLButtonElement>("choiceCancel").addEventListener("click", () => finish("cancel"));
  modal.addEventListener("click", (e) => {
    if (e.target === modal) finish("cancel");
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !modal.hidden) {
      finish("cancel");
      e.stopImmediatePropagation();
    }
  });
}

// ---- 配置弹窗 (礼装 / 从者) ----

let lastModalTrigger: HTMLElement | null = null;

function openConfigModal(modal: HTMLDivElement) {
  lastModalTrigger =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;
  modal.hidden = false;
  document.body.classList.add("modal-open");
  const focusTarget =
    modal.id === "svConfigModal"
      ? modal.querySelector<HTMLElement>("#svSearch")
      : modal.querySelector<HTMLElement>(".config-modal-close");
  focusTarget?.focus();
}

function closeConfigModal(modal: HTMLDivElement) {
  if (modal.hidden) return;
  modal.hidden = true;
  const ceModal = document.getElementById("ceConfigModal") as HTMLDivElement | null;
  const svModal = document.getElementById("svConfigModal") as HTMLDivElement | null;
  if (!ceModal?.hidden || !svModal?.hidden) return;
  document.body.classList.remove("modal-open");
  lastModalTrigger?.focus();
  lastModalTrigger = null;
}

function bindConfigModals() {
  const ceModal = $<HTMLDivElement>("ceConfigModal");
  const svModal = $<HTMLDivElement>("svConfigModal");
  $<HTMLButtonElement>("openCeConfig").addEventListener("click", () => openConfigModal(ceModal));
  $<HTMLButtonElement>("openSvConfig").addEventListener("click", () => openConfigModal(svModal));
  for (const modal of [ceModal, svModal]) {
    modal.addEventListener("click", (e) => {
      if (e.target === modal) closeConfigModal(modal);
    });
    modal.querySelectorAll<HTMLButtonElement>(".config-modal-close").forEach((btn) => {
      btn.addEventListener("click", () => closeConfigModal(modal));
    });
  }
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!ceModal.hidden) closeConfigModal(ceModal);
    if (!svModal.hidden) closeConfigModal(svModal);
  });
}

function downloadJson(filename: string, content: string) {
  const blob = new Blob([content], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function timestamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** 把一份已校验的配置导入为新账号槽并切换 */
function importConfigAsNewSlot(name: string, raw: PersistedConfig): boolean {
  persist();
  const slot = addSlot(name, raw);
  if (!applySlotConfig(slot)) {
    slotHint("该配置无法读取，已取消导入");
    return false;
  }
  setActiveSlot(slot.id);
  refreshAfterSlotChange();
  recalcNow();
  return true;
}

/** 把一份已校验的配置覆盖到当前账号槽 */
function overwriteCurrentSlot(parsed: ParsedConfig) {
  applyParsed(parsed);
  refreshAfterSlotChange();
  recalcNow();
}

/** 抓包快照时间格式化为 YYYY-MM-DD HH:mm（本地时区） */
function formatCaptureTime(ts: number | null): string {
  if (ts === null) return "";
  const d = new Date(ts * 1000);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 抓包导入新建账号槽时的名称（带快照日期） */
function captureSlotName(ts: number | null): string {
  if (ts === null) return "抓包导入";
  const d = new Date(ts * 1000);
  if (Number.isNaN(d.getTime())) return "抓包导入";
  const p = (n: number) => String(n).padStart(2, "0");
  return `抓包导入 ${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * 用抓包快照的持有数据覆盖当前账号。
 * maxBondTitles 为 null 表示文件不含羁绊数据，保持当前满羁绊标记（仅移除不再持有的）。
 */
function overwriteCurrentWithCapture(
  titles: string[],
  ceIds: string[],
  maxBondTitles: string[] | null,
) {
  state.ownedSv = new Set(titles);
  state.ownedCes = new Map(ceIds.map((id) => [id, true] as [string, boolean]));
  state.locked = state.locked.filter((t) => state.ownedSv.has(t));
  state.teamPresets = state.teamPresets.map((t) => ({
    ...t,
    locked: t.locked.filter((x) => state.ownedSv.has(x)),
  }));
  state.maxBondSv =
    maxBondTitles === null
      ? new Set([...state.maxBondSv].filter((t) => state.ownedSv.has(t)))
      : new Set(maxBondTitles.filter((t) => state.ownedSv.has(t)));
  ensureTeamPreset();
  refreshAfterSlotChange();
  renderTeamTabs();
  recalcNow();
}

function bindConfigButtons() {
  $<HTMLButtonElement>("storageWarningClose").addEventListener("click", () => {
    $<HTMLDivElement>("storageWarning").hidden = true;
  });
  $<HTMLButtonElement>("resetConfig").addEventListener("click", () => {
    const cur = activeSlot();
    if (
      !window.confirm(
        `确定重置当前账号「${cur?.name ?? ""}」的配置吗？\n将清空持有礼装/从者、锁定、战斗形象与全部设置（其他账号不受影响），且无法恢复。`,
      )
    ) {
      return;
    }
    state.ownedCes = new Map();
    state.ownedSv = new Set();
    state.locked = [];
    state.maxBondSv = new Set();
    state.formSel = new Map();
    state.extraTraits = new Map(
      servants.filter((s) => s.hasCostume).map((s) => [s.title, ["持有灵衣之人"]]),
    );
    state.costLimit = 116;
    state.ownSlots = 5;
    state.maxCes = 5;
    state.grandServants = 0;
    state.includeSupport = true;
    state.supportMode = "auto";
    state.supportMode2 = "none";
    state.autoPickFree = true;
    state.autoCalc = true;
    state.deepSearch = true;
    state.classFilter = new Set();
    state.traitFilter = new Set();
    state.rarityFilter = new Set(["1", "2", "3", "4", "5"]);
    state.hideUnchecked = false;
    state.ceSort = "bonus";
    state.teamPresets = [{ id: newTeamId(), name: "配队 1", locked: [], classFilter: [] }];
    state.activeTeamId = state.teamPresets[0].id;
    syncSettingsInputs();
    renderClassChips();
    renderTraitChips();
    renderSupportOptions();
    renderCeList();
    renderServantList();
    renderTeamTabs();
    recalcNow();
    hint("当前账号配置已重置为默认（其他账号配置槽不受影响）");
  });
  // ---- 导出配置: 直接浏览器下载本地 JSON 文件 (下载目录由浏览器决定) ----
  const cfgContent = () => JSON.stringify(snapshotConfig(), null, 2);
  const defaultCfgName = () => {
    const slotName =
      (activeSlot()?.name ?? "账号").replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 30) || "账号";
    return `fgo-bond-config-${slotName}-${timestamp()}.json`;
  };
  $<HTMLButtonElement>("exportConfig").addEventListener("click", () => {
    downloadJson(defaultCfgName(), cfgContent());
    hint(`当前账号「${activeSlot()?.name ?? ""}」的配置已导出（浏览器下载），可在「导入配置」恢复`);
  });

  // ---- 导出/导入全部账号配置槽 ----
  $<HTMLButtonElement>("exportAllConfig").addEventListener("click", () => {
    const payload: SlotStore = {
      v: 1,
      activeId: slotStore.activeId,
      slots: slotStore.slots.map((s) => ({ id: s.id, name: s.name, config: s.config })),
    };
    downloadJson(`fgo-bond-accounts-${timestamp()}.json`, JSON.stringify(payload, null, 2));
    hint(`已导出全部 ${slotStore.slots.length} 个账号配置槽（浏览器下载）`);
  });

  const importBtn = $<HTMLButtonElement>("importConfig");
  const fileInput = $<HTMLInputElement>("importFile");
  importBtn.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => {
    const f = fileInput.files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const text = String(reader.result ?? "");
        const both = parseConfigWithRaw(text);
        if (!both) throw new Error("bad");
        const curName = activeSlot()?.name ?? "";
        const choice = await askChoice({
          title: "导入配置",
          text: `文件「${f.name}」中包含一份账号配置。\n选择「新建账号槽」会保留现有账号；选择「覆盖当前账号」会替换当前「${curName}」的全部配置。`,
          a: "新建账号槽（推荐）",
          b: `覆盖当前账号「${curName}」`,
        });
        if (choice === "a") {
          if (importConfigAsNewSlot("导入配置", both.raw)) {
            hint(`已新建账号槽「${activeSlot()?.name ?? ""}」并导入：${f.name}`);
          }
        } else if (choice === "b") {
          overwriteCurrentSlot(both.parsed);
          hint(`已覆盖当前账号「${curName}」：${f.name}`);
        }
      } catch {
        hint("导入失败：文件不是有效的配置 JSON（可先用「导出配置」生成）");
      }
      fileInput.value = "";
    };
    reader.readAsText(f, "utf-8");
  });

  const importAllBtn = $<HTMLButtonElement>("importAllConfig");
  const importAllInput = $<HTMLInputElement>("importAllFile");
  importAllBtn.addEventListener("click", () => importAllInput.click());
  importAllInput.addEventListener("change", () => {
    const f = importAllInput.files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = parseSlotStore(String(reader.result ?? ""));
        if (!parsed) throw new Error("bad");
        if (
          !window.confirm(
            `将导入 ${parsed.slots.length} 个账号配置槽，并追加到现有 ${slotStore.slots.length} 个账号（不会覆盖现有账号）。\n是否继续？`,
          )
        ) {
          importAllInput.value = "";
          return;
        }
        persist();
        const pairs = parsed.slots.map((s) => ({ imported: s, local: addSlot(s.name, s.config) }));
        saveSlotIndex();
        const target =
          pairs.find((p) => p.imported.id === parsed.activeId)?.local ?? pairs[0]?.local;
        if (target && applySlotConfig(target)) {
          setActiveSlot(target.id);
          refreshAfterSlotChange();
          recalcNow();
        } else {
          renderSlotTabs();
        }
              hint(
          `已导入 ${parsed.slots.length} 个账号配置槽${target ? `，当前账号「${target.name}」` : ""}`,
        );
      } catch {
        hint("导入全部账号失败：文件不是有效的账号备份 JSON（可先用「导出全部账号」生成）");
      }
      importAllInput.value = "";
    };
    reader.readAsText(f, "utf-8");
  });
}

/** 导入 FGO 登录/统计 JSON: 本地解析持有从者、5★ 满破羁绊礼装与满羁绊从者 */
function bindCaptureImport() {
  const btn = $<HTMLButtonElement>("importCapture");
  const fileInput = $<HTMLInputElement>("importCaptureFile");
  btn.addEventListener("click", () => {
    if (!svtMap || typeof svtMap.servants !== "object" || typeof svtMap.ces !== "object") {
      hint("导入抓包失败：缺少 data/svt-map.json（可运行 npm run map 生成）");
      return;
    }
    fileInput.click();
  });

  fileInput.addEventListener("change", () => {
    const f = fileInput.files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        if (!svtMap) throw new Error("缺少 svtId 映射数据");
        const res = parseCaptureJson(String(reader.result ?? ""), svtMap);
        const titles = res.ownedServantTitles.filter((t) => allTitles().has(t));
        const titleSet = new Set(titles);
        const mappedCeIds = res.ownedCeIds.filter((id) => catalogById.has(id));
        const usableCeIds = mappedCeIds.filter((id) => {
          const c = catalogById.get(id);
          return !!c && ownEquipUsable(c);
        });
        const filteredCe = mappedCeIds.length - usableCeIds.length;
        if (titles.length === 0 && usableCeIds.length === 0) {
          throw new Error("没有识别到可导入的持有从者或可用羁绊礼装");
        }
        const hasBondData = res.stats.bondRows > 0;
        const maxBondTitles = hasBondData
          ? res.maxBondServantTitles.filter((t) => titleSet.has(t))
          : null;

        const when = formatCaptureTime(res.snapshotTime);
        const curName = activeSlot()?.name ?? "";
        const detail = [
          `文件「${f.name}」已在本机解析${when ? `（快照时间 ${when}）` : ""}：`,
          `持有从者 ${titles.length} 名、5★ 满破羁绊礼装 ${usableCeIds.length} 张。`,
        ];
        if (hasBondData) {
          detail.push(
            `已识别满羁绊从者 ${maxBondTitles?.length ?? 0} 名（羁绊等级已达当前上限，自动打「满羁绊」标记）。`,
          );
        } else {
          detail.push("文件里没有从者羁绊数据，本次不会改动满羁绊标记。");
        }
        if (filteredCe > 0) {
          detail.push(`另有 ${filteredCe} 张 5★ 满破羁绊礼装因加成低于 5% 被计算器过滤。`);
        }
        detail.push(
          "",
          hasBondData
            ? `「新建账号槽」会保留现有账号；「覆盖当前账号」会替换当前「${curName}」的持有从者/礼装与满羁绊标记，不在快照中的锁定会被移除，其余设置保留。`
            : `「新建账号槽」会保留现有账号；「覆盖当前账号」只替换当前「${curName}」的持有从者/礼装，不在快照中的锁定会被移除，满羁绊标记保持不变，其余设置保留。`,
          "原始文件包含账号快照，本工具只在本地读取，不会保存或上传它。",
        );
        const choice = await askChoice({
          title: "导入抓包数据",
          text: detail.join("\n"),
          a: "新建账号槽（推荐）",
          b: `覆盖当前账号「${curName}」`,
        });
        const bondHint = hasBondData ? `、${maxBondTitles?.length ?? 0} 名满羁绊` : "";
        if (choice === "a") {
          const config = defaultSlotConfig(
            new Set(titles),
            new Map(usableCeIds.map((id) => [id, true] as [string, boolean])),
            maxBondTitles ?? [],
          );
          if (importConfigAsNewSlot(captureSlotName(res.snapshotTime), config)) {
            hint(
              `已新建账号槽「${activeSlot()?.name ?? ""}」：${titles.length} 名从者、${usableCeIds.length} 张 5★ 满破羁绊礼装${bondHint}`,
            );
          }
        } else if (choice === "b") {
          overwriteCurrentWithCapture(titles, usableCeIds, maxBondTitles);
          hint(
            `已覆盖当前账号「${curName}」的持有数据：${titles.length} 名从者、${usableCeIds.length} 张 5★ 满破羁绊礼装${bondHint}`,
          );
        }
      } catch (e) {
        hint(`导入抓包失败：${e instanceof Error ? e.message : "无法解析该文件"}`);
      }
      fileInput.value = "";
    };
    reader.onerror = () => {
      hint("导入抓包失败：文件读取失败");
      fileInput.value = "";
    };
    reader.readAsText(f, "utf-8");
  });
}

function bindRefreshButton() {
  if (STATIC_DEPLOY) return;
  const btn = $<HTMLButtonElement>("refreshData");
  btn.addEventListener("click", async () => {
    if (btn.disabled) return;
    btn.disabled = true;
    const original = btn.textContent;
    btn.textContent = "正在从 Mooncell 拉取数据（约 2~3 分钟）…";
    $<HTMLSpanElement>("dataStatus").textContent = "更新中，请勿关闭页面…";
    try {
      const res = await fetch("api/refresh", { method: "POST" });
      const data = (await res.json()) as { ok: boolean; error?: string; log?: string };
      if (data.ok) {
        $<HTMLSpanElement>("dataStatus").textContent = "更新成功，正在加载新数据…";
        await reloadData();
        await loadDataStatus();
      } else {
        $<HTMLSpanElement>("dataStatus").textContent = `更新失败：${data.error ?? "未知错误"}`;
      }
    } catch (e) {
      $<HTMLSpanElement>("dataStatus").textContent = `更新失败：${esc((e as Error).message)}`;
    } finally {
      btn.disabled = false;
      btn.textContent = original;
    }
  });
}

// ---------------------------------------------------------------------------
// 计算 (Web Worker; 不可用时回退主线程同步计算)
// ---------------------------------------------------------------------------

interface CalcRequest {
  id: number;
  input: OptimizeInput;
  deepSearch: boolean;
}

interface CalcResponse {
  id: number;
  results: OptimizeResult[];
  error?: string;
}

let calcWorker: Worker | null = null;
let workerUnavailable = false;
let calcSeq = 0;
/** 最新计算请求 id; 0 = 当前没有等待中的结果 */
let activeCalcId = 0;
let activeWarnings: string[] = [];
let calcDebounce: number | undefined;
let inFlightTask: CalcRequest | null = null;
let staleCalc = false;

/** 让挂起的旧计算结果失效 (手动模式改动 / 新的校验错误) */
function invalidatePendingCalc() {
  if (calcDebounce !== undefined) {
    window.clearTimeout(calcDebounce);
    calcDebounce = undefined;
  }
  activeCalcId = 0;
  activeWarnings = [];
  inFlightTask = null;
}

/** 把 worker (或主线程回退) 结果应用到界面 */
function finishCalc(id: number, response: CalcResponse) {
  if (id !== activeCalcId) return;
  activeCalcId = 0;
  inFlightTask = null;
  const warnings = activeWarnings;
  activeWarnings = [];
  if (response.error) {
    $<HTMLDivElement>("result").innerHTML =
      `<div class="error-box">计算失败：${esc(response.error)}</div>`;
  } else {
    renderResult(response.results, warnings);
  }
  staleCalc = false;
  paintCalcState();
}

function ensureCalcWorker(): Worker | null {
  if (workerUnavailable) return null;
  if (calcWorker) return calcWorker;
  try {
    const w = new Worker(new URL("./optimizer.worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (ev: MessageEvent<CalcResponse>) => {
      const data = ev.data;
      if (data.id === activeCalcId) {
        inFlightTask = null;
        finishCalc(data.id, data);
      }
    };
    w.onerror = () => {
      // Worker 无法使用: 改用主线程同步计算, 之后也不再创建 Worker
      workerUnavailable = true;
      calcWorker = null;
      try {
        w.terminate();
      } catch {
        /* ignore */
      }
      const task = inFlightTask;
      inFlightTask = null;
      if (task && task.id === activeCalcId) runCalcSync(task);
    };
    calcWorker = w;
    return w;
  } catch {
    workerUnavailable = true;
    return null;
  }
}

function runCalcSync(task: CalcRequest) {
  try {
    finishCalc(task.id, { id: task.id, results: optimizePlans(task.input, task.deepSearch) });
  } catch (e) {
    finishCalc(task.id, {
      id: task.id,
      results: [],
      error: e instanceof Error ? e.message : String(e),
    });
  }
}

function runCalc(task: CalcRequest) {
  if (workerUnavailable) {
    runCalcSync(task);
    return;
  }
  const w = ensureCalcWorker();
  if (!w) {
    runCalcSync(task);
    return;
  }
  inFlightTask = task;
  try {
    w.postMessage(task);
  } catch {
    workerUnavailable = true;
    calcWorker = null;
    try {
      w.terminate();
    } catch {
      /* ignore */
    }
    inFlightTask = null;
    runCalcSync(task);
  }
}

/** 构建当前输入; 输入不足时直接把错误显示到结果区并返回 null */
function prepareCalc(): { input: OptimizeInput; warnings: string[] } | null {
  const resultEl = $<HTMLDivElement>("result");
  const filters = currentViewFilters();

  let lockedAll: ServantInfo[];
  try {
    lockedAll = state.locked.map(svInfoWithExtra);
  } catch (e) {
    resultEl.innerHTML = `<div class="error-box">${esc((e as Error).message)}</div>`;
    invalidatePendingCalc();
    paintCalcState();
    return null;
  }
  // 筛选约束一切: 不满足筛选的锁定从者不参与计算 (提示并移出)
  const locked = lockedAll.filter((info) => servantPassesFilters(info, filters));
  const droppedLocked = lockedAll.filter((info) => !servantPassesFilters(info, filters));

  // 可用从者池: 已持有且未被锁定, 且满足当前筛选 (职阶/特性/稀有度)
  const freePool = [...state.ownedSv]
    .filter((t) => !state.locked.includes(t))
    .filter((t) => !state.maxBondSv.has(t))
    .map(svInfoWithExtra)
    .filter((info) => servantPassesFilters(info, filters));

  const needed = state.ownSlots - locked.length;
  if (freePool.length < needed) {
    if (state.ownedSv.size === 0) {
      resultEl.innerHTML = `<div class="error-box">尚未选择任何持有从者：请点击「配置从者」打开弹窗勾选你拥有的从者（可用「全选」或按职阶/特性筛选后「清空」）。</div>`;
    } else if (
      filters.classes.size > 0 ||
      filters.traits.size > 0 ||
      filters.rarity.size > 0
    ) {
      resultEl.innerHTML = `<div class="error-box">可用从者不足：当前筛选（职阶/特性/稀有度）后只剩 ${freePool.length} 名可补位，还需要 ${needed} 名。请放宽筛选、减少上阵人数或锁定更多从者。</div>`;
    } else {
      const available = [...state.ownedSv].filter((t) => !state.maxBondSv.has(t)).length;
      resultEl.innerHTML = `<div class="error-box">可用持有从者不足：可用 ${available} 名${state.maxBondSv.size ? `（${state.maxBondSv.size} 名已满羁绊并排除）` : ""}，还需要 ${needed} 名可补位。请点击「配置从者」勾选更多从者。</div>`;
    }
    invalidatePendingCalc();
    persist();
    staleCalc = false;
    paintCalcState();
    return null;
  }

  // 被筛选挡掉的锁定从者提示
  const filterWarnings = droppedLocked.map(
    (info) => `锁定从者「${info.name}」不满足当前职阶/特性/稀有度筛选，已移出本次计算（放宽筛选后会自动恢复）`,
  );

  // 持有礼装一律视为满破 (不再区分满破/未满破)
  const ownedCes: { catalog: BondCeCatalog; mlb: boolean }[] = [];
  for (const id of state.ownedCes.keys()) {
    const c = catalogById.get(id);
    if (c && ownEquipUsable(c)) ownedCes.push({ catalog: c, mlb: true });
  }

  const ceItems = toCeItems(ownedCes);
  // 助战礼装池 = 当前配置里勾选持有的礼装池
  const ownedCeIdSet = new Set(state.ownedCes.keys());
  const supportOptions = supportCeOptions(catalog).filter((o) => ownedCeIdSet.has(o.id));
  const supportSel =
    state.supportMode === "none"
      ? []
      : state.supportMode === "auto"
        ? supportOptions
        : supportOptions.filter((o) => o.key === state.supportMode);
  const supportSel2 =
    state.supportMode2 === "none"
      ? []
      : state.supportMode2 === "auto"
        ? supportOptions
        : supportOptions.filter((o) => o.key === state.supportMode2);

  const input: OptimizeInput = {
    costLimit: state.costLimit,
    ownSlots: state.ownSlots,
    maxCes: state.maxCes,
    grandServants: state.grandServants,
    includeSupport: state.includeSupport,
    supportOptions: supportSel,
    supportOptions2: supportSel2,
    ceItems,
    lockedServants: locked,
    freePool,
    autoPickFree: state.autoPickFree,
  };

  return { input, warnings: filterWarnings };
}

/**
 * 请求计算: 立即构建输入并保存配置, 再交给 Worker (可防抖 150ms)。
 * 自动计算开启时由 recalc() 带防抖调用; 手动点击/切换账号/导入等立即计算。
 */
function recalcNow(debounceMs = 0) {
  const prepared = prepareCalc();
  if (!prepared) return;
  const id = ++calcSeq;
  activeCalcId = id;
  activeWarnings = prepared.warnings;
  persist();
  staleCalc = false;
  paintCalcState();
  if (calcDebounce !== undefined) {
    window.clearTimeout(calcDebounce);
    calcDebounce = undefined;
  }
  const task: CalcRequest = { id, input: prepared.input, deepSearch: state.deepSearch };
  if (debounceMs > 0) {
    calcDebounce = window.setTimeout(() => {
      calcDebounce = undefined;
      if (id === activeCalcId) runCalc(task);
    }, debounceMs);
  } else {
    runCalc(task);
  }
}

// ---- 自动/手动计算 ----
function paintCalcState() {
  const b = document.getElementById("calcBtn") as HTMLButtonElement | null;
  const calculating = activeCalcId !== 0;
  if (b) {
    b.classList.toggle("dirty", staleCalc && !state.autoCalc && !calculating);
    b.disabled = calculating;
  }
  const h = document.getElementById("calcHint");
  if (h) {
    h.textContent = calculating
      ? "正在计算…"
      : !state.autoCalc && staleCalc
        ? "有改动 · 点「计算队伍」更新"
        : "";
  }
}
function markStale() {
  staleCalc = true;
  paintCalcState();
}
/** 交互入口: 自动计算开启时改动即重算; 关闭时仅保存改动并标记待更新, 由「计算队伍」按钮手动重算 */
function recalc() {
  if (state.autoCalc) {
    recalcNow(150);
  } else {
    persist();
    invalidatePendingCalc();
    markStale();
  }
}

const CE_SORT_OPTIONS: { value: CeSortMode; label: string }[] = [
  { value: "bonus", label: "加成从高到低" },
  { value: "cost", label: "Cost 从高到低" },
  { value: "name", label: "名称" },
];

interface CeSortKey {
  name: string;
  bonus: number;
  cost: number;
}

function compareCeSort(a: CeSortKey, b: CeSortKey, mode: CeSortMode): number {
  const byName = a.name.localeCompare(b.name, "zh-Hans-CN");
  if (mode === "name") return byName;
  if (mode === "cost") return b.cost - a.cost || b.bonus - a.bonus || byName;
  return b.bonus - a.bonus || b.cost - a.cost || byName;
}

function sortCesForDisplay(ces: CeItem[], mode: CeSortMode): CeItem[] {
  return [...ces].sort((a, b) => compareCeSort(a, b, mode));
}

/** 按卡片上的 data-ce-* 重排已渲染的佩戴礼装, 并更新序号角标 (不重算方案) */
function sortEquippedList(list: HTMLElement, mode: CeSortMode) {
  const items = [...list.querySelectorAll<HTMLElement>(".eq-item")];
  const key = (el: HTMLElement): CeSortKey => ({
    name: el.dataset.ceName ?? "",
    bonus: Number(el.dataset.ceBonus ?? 0),
    cost: Number(el.dataset.ceCost ?? 0),
  });
  items.sort((a, b) => compareCeSort(key(a), key(b), mode));
  for (const el of items) list.appendChild(el);
  items.forEach((el, i) => {
    const badge = el.querySelector<HTMLElement>(".eq-index");
    if (badge) badge.textContent = String(i + 1);
  });
}

function renderTeam(r: OptimizeResult): string {
  // 全队共享礼装 (带来源标签): 自己装备 + 助战 + 冠位
  const taggedCes: { ce: CeItem; tag: string }[] = [
    ...r.chosenCe.filter((c) => c.scope === "party").map((ce) => ({ ce, tag: "自己" })),
    ...(r.supportCe ? [{ ce: r.supportCe, tag: "助战" }] : []),
    ...(r.supportCe2 ? [{ ce: r.supportCe2, tag: "助战" }] : []),
  ];
  const appliesTo = (ce: CeItem, sv: ServantInfo) =>
    ce.traits.length === 0 || ce.traits.some((t) => servantMatchesTrait(sv, t));

  const slotHtml = (slot: (typeof r.slots)[number], pos: string) => {
    const sv = slot.servant!;
    const isMaxBond = !!sv.maxBond;
    // auto 形态: 展示按优化器选中的战斗形象 (buildResult 已按该形态计算加成)
    let displaySv = sv;
    if (slot.formLabel && sv.forms?.length) {
      const i = sv.forms.findIndex((f) => f.label === slot.formLabel);
      if (i >= 0) displaySv = svSnapshots(sv)[i];
    }
    const badges = traitBadges(displaySv);
    const classIcon = classIconSrc(displaySv.className, displaySv.rarity);
    // 对该从者生效的礼装构成: 颜色点 + 等宽短前缀 (自/助/冠) 区分来源, 行首对齐
    const srcCls: Record<string, string> = { 自己: "own", 助战: "sup", 冠位: "crown" };
    const parts = isMaxBond
      ? ""
      : taggedCes
          .filter(({ ce: c }) => appliesTo(c, displaySv))
          .map(
            ({ ce: c, tag }) =>
              `<div class="bd"><span class="src-txt src-txt-${srcCls[tag] ?? "own"}">${tag}</span>${esc(c.name)} +${round(c.bonus)}%</div>`,
          )
          .join("");
    const formTip =
      slot.formLabel && sv.forms?.length
        ? `<div class="form-tip">⚠ 需使用「${esc(slot.formLabel)}」形态（可在此从者卡片手动锁定）</div>`
        : "";
    return `<div class="slot">
      <div class="pos">${pos}${slot.locked ? ` <span class="locked-tag">· 锁定</span> <button class="unlock-slot" data-title="${esc(sv.name)}" title="快速取消锁定（该从者将不再强制上阵）">取消锁定</button>` : ""}${isMaxBond ? ` <span class="max-bond-tag">满羁绊 · 不计入加成计算</span>` : ""}</div>
      <div class="sv">
        <div class="sv-name-row"><img class="slot-avatar" src="${svAvatarSrc(sv.name)}" alt="" loading="lazy" onerror="this.style.display='none'" /> <span>${esc(sv.name)}</span> <span class="slot-cost">cost ${sv.cost}</span></div>
        <div class="slot-action-row">
          ${slot.locked ? "" : `<button class="sv-kick" data-title="${esc(sv.name)}" title="把该从者移出『持有』，下次组队不再选他（可在「配置从者」弹窗重新勾选）">移除持有</button>`}
          <button type="button" class="sv-maxbond${isMaxBond ? " active" : ""}" data-title="${esc(sv.name)}" aria-pressed="${isMaxBond ? "true" : "false"}" title="快速标记该从者为已满羁绊：仍可上阵并计 Cost，但不计羁绊加成；再点可取消">${isMaxBond ? "已满羁绊" : "标记羁绊已满"}</button>
        </div>
      </div>
      <div class="sv-meta">
        <span class="slot-rarity ${starClass(displaySv.rarity)}">★${displaySv.rarity}</span>
        <span class="slot-class">${classIcon ? `<img class="class-icon" src="${classIcon}" alt="" loading="lazy" onerror="this.style.display='none'" />` : ""}${esc(displaySv.className)}</span>
      </div>
      <div class="sv-traits">${badges.length ? badges.map(esc).join(" / ") : "—"}</div>
      <div class="bonus">${isMaxBond ? "该从者已满羁绊，不计羁绊加成" : `该从者全队加成 +${round(slot.partyBonus)}%`}</div>
      ${formTip}
      ${parts ? `<div class="bonus-detail">${parts}</div>` : ""}
    </div>`;
  };

  let teamHtml = "";
  if (r.support) {
    const ce = r.support.ce;
    const ce2 = r.support2?.ce ?? null;
    teamHtml += `<div class="slot support-slot">
      <div class="pos">助战位（好友${ce2 ? " ×2" : ""}，cost 不计入）</div>
      <div class="ce">${ce ? `<img class="eq-thumb" src="${ceArtUrl(ce.id)}" alt="" loading="lazy" onerror="ceArtError(this)" /> <span>① <span class="ce-name2">${esc(ce.name)}</span> ${esc(ce.label)} · cost ${ce.cost}<span class="sv-cost">（不计入）</span></span>` : "① 无礼装"}</div>
      ${ce2 ? `<div class="ce"><img class="eq-thumb" src="${ceArtUrl(ce2.id)}" alt="" loading="lazy" onerror="ceArtError(this)" /> <span>② <span class="ce-name2">${esc(ce2.name)}</span> ${esc(ce2.label)} · cost ${ce2.cost}<span class="sv-cost">（不计入）</span></span></div>` : ""}
      <div class="bonus">效果已计入下方各从者加成</div>
    </div>`;
  }
  const front = r.slots.slice(0, 2).map((s, i) => slotHtml(s, `前排 ${i + 1}`));
  const back = r.slots.slice(2).map((s, i) => slotHtml(s, `后排 ${i + 1}`));
  teamHtml += [...front, ...back].join("");

  // 佩戴礼装 (自己, 单独列出, 可与上阵人数不同)
  const ownCes = sortCesForDisplay(r.chosenCe, state.ceSort)
    .map(
      (c, i) =>
        `<div class="eq-item" data-ce-name="${escAttr(c.name)}" data-ce-bonus="${c.bonus}" data-ce-cost="${c.cost}">
          <div class="eq-cover">
            <img class="eq-img" src="${ceArtUrl(c.id)}" alt="${escAttr(c.name)}" loading="lazy" onerror="ceArtError(this)" />
            <span class="eq-index">${i + 1}</span>
          </div>
          <div class="eq-name" title="${escAttr(c.name)}">${esc(c.name)}</div>
          <div class="eq-label">${esc(c.label)}</div>
          <div class="eq-cost">cost ${c.cost === 0 ? "0（冠位从者）" : c.cost}</div>
        </div>`,
    )
    .join("");
  const sortOptions = CE_SORT_OPTIONS.map(
    (o) =>
      `<option value="${o.value}" ${state.ceSort === o.value ? "selected" : ""}>${o.label}</option>`,
  ).join("");
  const equippedHtml = ownCes
    ? `<div class="equipped-ces">
        <div class="eq-title">
          <span>佩戴礼装（自己 · ${r.chosenCe.length} 张）</span>
          <label class="eq-sort-label" title="调整佩戴礼装的显示顺序">排序
            <select class="eq-sort">${sortOptions}</select>
          </label>
        </div>
        <div class="eq-list">${ownCes}</div>
      </div>`
    : "";

  return `
    ${equippedHtml}
    <div class="team">${teamHtml}</div>`;
}

function renderResult(results: OptimizeResult[], warnings: string[] = []) {
  const el = $<HTMLDivElement>("result");
  if (results.length === 0 || !results[0].feasible) {
    const err = results[0]?.error ?? "无法组队";
    el.innerHTML = `<div class="error-box">无法组队：${esc(err)}</div>`;
    return;
  }
  const r0 = results[0];
  const warnHtml = warnings.length
    ? `<div class="notes" style="color:var(--bad)">⚠ ${warnings.map(esc).join("<br>⚠ ")}</div>`
    : "";

  // 对比表
  const planLabel = (i: number, r: OptimizeResult) => {
    if (i === 0) return `<span class="best">🤖 智能方案</span>`;
    if (r.isLockedMax) return `<span class="best" style="color:var(--good)">锁定加成最佳</span>`;
    return `<span style="color:var(--accent2)">加成最佳</span>`;
  };
  const rows = results
    .map((r, i) => {
      const isBest = i === 0;
      return `<tr class="${isBest ? "best-row" : ""}">
        <td>${planLabel(i, r)}</td>
        <td>${isBest ? '<span class="best">' : ""}+${r.totalPct}%${isBest ? "</span>" : ""}</td>
        <td>${r.totalCost} / ${r.costLimit}</td>
        <td>${r.supportCe ? esc(r.supportCe.name) + "（" + esc(r.supportCe.label) + "）" : "无"}</td>
      </tr>`;
    })
    .join("");

  const details = results
    .map((r, i) => {
      const title = i === 0
        ? `<span class="rank-best">🤖 智能方案</span> · 加成第一，同加成尽量上高星 · 总Cost ${r.totalCost}/${r.costLimit} · 全队加成 +${r.totalPct}%`
        : r.isLockedMax
          ? `<span style="color:var(--good)">🎯 锁定加成最佳</span> · 只让锁定从者吃满加成 · 总Cost ${r.totalCost}/${r.costLimit} · 全队加成 +${r.totalPct}%`
          : `<span style="color:var(--accent2)">⚡ 加成最佳</span> · 纯加成最大化 · 总Cost ${r.totalCost}/${r.costLimit} · 全队加成 +${r.totalPct}%`;
      return `<details class="team-details" ${i === 0 ? "open" : ""}>
        <summary>${title}</summary>
        ${renderTeam(r)}
      </details>`;
    })
    .join("");

  const avg = r0.totalPct / r0.ownSlots;

  el.innerHTML = `
    ${warnHtml}
    <div class="summary-grid">
      <div class="summary-item"><div class="k">最优方案 · 自己 Cost</div><div class="v ${r0.totalCost > r0.costLimit ? "bad" : ""}">${r0.totalCost} / ${r0.costLimit}</div></div>
      <div class="summary-item"><div class="k">最优方案 · 全队总羁绊加成</div><div class="v good">+${r0.totalPct}%</div></div>
      <div class="summary-item"><div class="k">平均每人加成</div><div class="v">+${round(avg)}%</div></div>
    </div>
    ${r0.support ? `<div class="notes">助战位（好友）的从者与礼装 Cost <strong>不计入</strong>你的 Cost 上限。</div>` : ""}
    ${results.length > 1 ? `<table class="compare-table">
      <thead><tr><th>方案</th><th>全队加成</th><th>自己 Cost</th><th>助战礼装</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>` : ""}
    ${details}`;
}

function round(x: number): number {
  return Math.round(x * 10) / 10;
}

/** 读取数字输入框; 空/非法返回 null (保留原值, 不把 0 误当空) */
function readIntInput(el: HTMLInputElement, min: number, max: number): number | null {
  const raw = el.value.trim();
  if (raw === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.min(max, Math.max(min, Math.round(n)));
}

// ---------------------------------------------------------------------------
// 事件绑定
// ---------------------------------------------------------------------------

function bindEvents() {
  const syncCeCapToSlots = () => {
    state.maxCes = Math.min(18, state.ownSlots + state.grandServants);
    $<HTMLInputElement>("maxCes").value = String(state.maxCes);
    renderGrandFreeTip();
  };
  $<HTMLInputElement>("costLimit").addEventListener("input", (e) => {
    const v = readIntInput(e.target as HTMLInputElement, 1, 999);
    if (v === null) return;
    state.costLimit = v;
    recalc();
  });
  $<HTMLInputElement>("ownSlots").addEventListener("input", (e) => {
    const v = readIntInput(e.target as HTMLInputElement, 1, 6);
    if (v === null) return;
    state.ownSlots = v;
    syncCeCapToSlots();
    renderServantList();
    recalc();
  });
  $<HTMLInputElement>("maxCes").addEventListener("input", (e) => {
    const v = readIntInput(e.target as HTMLInputElement, 0, 18);
    if (v === null) return;
    state.maxCes = v;
    renderGrandFreeTip();
    recalc();
  });
  $<HTMLInputElement>("grandServants").addEventListener("input", (e) => {
    const v = readIntInput(e.target as HTMLInputElement, 0, 6);
    if (v === null) return;
    state.grandServants = v;
    syncCeCapToSlots();
    recalc();
  });
  $<HTMLInputElement>("costLimit").addEventListener("blur", (e) => {
    (e.target as HTMLInputElement).value = String(state.costLimit);
  });
  $<HTMLInputElement>("ownSlots").addEventListener("blur", (e) => {
    (e.target as HTMLInputElement).value = String(state.ownSlots);
  });
  $<HTMLInputElement>("maxCes").addEventListener("blur", (e) => {
    (e.target as HTMLInputElement).value = String(state.maxCes);
  });
  $<HTMLInputElement>("grandServants").addEventListener("blur", (e) => {
    (e.target as HTMLInputElement).value = String(state.grandServants);
  });
  const applyPreset = (own: number, ces: number, sup2: string, grand: number, msg: string) => {
    state.ownSlots = own;
    state.maxCes = ces;
    state.supportMode2 = sup2;
    state.grandServants = grand;
    syncSettingsInputs();
    recalc();
    hint(msg);
  };
  $<HTMLButtonElement>("presetCrown").addEventListener("click", () =>
    applyPreset(5, 6, "auto", 1, "冠位战模式：上阵 5 / 礼装 6（第 6 张免费）/ 冠位从者数 1 / 冠位助战自动选最优"),
  );
  $<HTMLButtonElement>("presetNormal").addEventListener("click", () =>
    applyPreset(5, 5, "none", 0, "普通模式：上阵 5 / 礼装 5 / 冠位从者数 0 / 冠位助战无"),
  );
  $<HTMLInputElement>("includeSupport").addEventListener("change", (e) => {
    state.includeSupport = (e.target as HTMLInputElement).checked;
    recalc();
  });
  $<HTMLSelectElement>("supportCeMode").addEventListener("change", (e) => {
    state.supportMode = (e.target as HTMLSelectElement).value;
    recalc();
  });
  $<HTMLSelectElement>("supportCeMode2").addEventListener("change", (e) => {
    state.supportMode2 = (e.target as HTMLSelectElement).value;
    recalc();
  });
  $<HTMLInputElement>("autoPickFree").addEventListener("change", (e) => {
    state.autoPickFree = (e.target as HTMLInputElement).checked;
    recalc();
  });
  $<HTMLInputElement>("autoCalc").addEventListener("change", (e) => {
    state.autoCalc = (e.target as HTMLInputElement).checked;
    persist();
    if (state.autoCalc) {
      recalcNow(); // 重新开启自动时按最新改动立即算一次
    } else {
      paintCalcState();
    }
  });
  $<HTMLButtonElement>("calcBtn").addEventListener("click", () => {
    recalcNow();
  });
  $<HTMLInputElement>("deepSearch").addEventListener("change", (e) => {
    state.deepSearch = (e.target as HTMLInputElement).checked;
    recalc();
  });

  $<HTMLInputElement>("svSearch").addEventListener("input", (e) => {
    state.svSearch = (e.target as HTMLInputElement).value;
    renderServantList();
  });
  $<HTMLInputElement>("svHideUnowned").addEventListener("change", (e) => {
    state.hideUnchecked = (e.target as HTMLInputElement).checked;
    renderServantList();
    persist();
  });
  document.querySelectorAll<HTMLInputElement>(".rarityFilter").forEach((cb) => {
    cb.addEventListener("change", () => {
      state.rarityFilter = new Set(
        [...document.querySelectorAll<HTMLInputElement>(".rarityFilter")]
          .filter((x) => x.checked)
          .map((x) => x.value),
      );
      renderServantList();
      recalc();
    });
  });

  $<HTMLButtonElement>("ceSelectAll").addEventListener("click", () => {
    for (const c of visibleCes()) {
      state.ownedCes.set(c.id, true); // 默认满破
    }
    renderCeList();
    renderSupportOptions();
    recalc();
  });
  $<HTMLButtonElement>("ceSelectNone").addEventListener("click", () => {
    for (const c of visibleCes()) state.ownedCes.delete(c.id);
    renderCeList();
    renderSupportOptions();
    recalc();
  });

  // 事件委托: 礼装列表
  $<HTMLDivElement>("ceList").addEventListener("change", (e) => {
    const t = e.target as HTMLElement;
    if (t.classList.contains("ce-owned")) {
      const id = t.dataset.id!;
      if ((t as HTMLInputElement).checked) state.ownedCes.set(id, true); // 勾选即满破
      else state.ownedCes.delete(id);
      renderCeList();
      renderSupportOptions();
      recalc();
    }
  });

  // 礼装卡面弹窗 (点击缩略图看大图)
  const artModal = $<HTMLDivElement>("artModal");
  const artImg = $<HTMLImageElement>("artImg");
  const artName = $<HTMLHeadingElement>("artName");
  const showArt = (id: string) => {
    artImg.style.display = "";
    delete artImg.dataset.fallbackTried;
    artImg.onerror = () => ceArtError(artImg);
    artImg.src = ceArtUrl(id);
    artName.textContent = catalogById.get(id)?.name ?? `礼装 ${id}`;
    artModal.hidden = false;
  };
  $<HTMLDivElement>("ceList").addEventListener("click", (e) => {
    const t = (e.target as HTMLElement).closest("img.ce-art");
    if (t) showArt((t as HTMLElement).dataset.id!);
  });
  $<HTMLButtonElement>("artClose").addEventListener("click", () => (artModal.hidden = true));
  artModal.addEventListener("click", (e) => {
    if (e.target === artModal) artModal.hidden = true;
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !artModal.hidden) {
      artModal.hidden = true;
      e.stopImmediatePropagation();
    }
  });

  // 事件委托: 从者列表
  $<HTMLDivElement>("svList").addEventListener("change", (e) => {
    const t = e.target as HTMLElement;
    const title = t.dataset.title!;
    if (t.classList.contains("sv-owned")) {
      if ((t as HTMLInputElement).checked) state.ownedSv.add(title);
      else {
        state.ownedSv.delete(title);
        state.maxBondSv.delete(title);
      }
      renderServantList();
      recalc();
    } else if (t.classList.contains("sv-costume")) {
      // 灵衣勾选 (有灵衣的从者才显示; 默认勾上, 可反选国服未实装的)
      if ((t as HTMLInputElement).checked) state.extraTraits.set(title, ["持有灵衣之人"]);
      else state.extraTraits.delete(title);
      renderServantList();
      recalc();
    } else if (t.classList.contains("form-sel")) {
      // 战斗形象选择: 空=自动(搜索所有形态), 否则手动锁定该形态
      const key = (t as HTMLSelectElement).value;
      if (key) state.formSel.set(title, key);
      else state.formSel.delete(title);
      renderServantList();
      recalc();
    }
  });

  $<HTMLDivElement>("svList").addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    // 锁定按钮
    const lock = target.closest("button.lock") as HTMLElement | null;
    if (lock) {
      const title = lock.dataset.title!;
      if (state.locked.includes(title)) {
        state.locked = state.locked.filter((x) => x !== title);
      } else {
        if (state.locked.length >= state.ownSlots) return;
        state.locked.push(title);
      }
      renderServantList();
      recalc();
      return;
    }
    // 满羁绊开关: 只能对已持有的从者使用
    const maxBond = target.closest("button.max-bond-btn") as HTMLButtonElement | null;
    if (maxBond) {
      const title = maxBond.dataset.title!;
      if (!state.ownedSv.has(title)) return;
      if (state.maxBondSv.has(title)) state.maxBondSv.delete(title);
      else state.maxBondSv.add(title);
      renderServantList();
      recalc();
      return;
    }
    // 其他控件(勾选框/形态下拉/灵衣)各自处理, 排除整卡切换
    if (
      target.closest(".sv-owned") ||
      target.closest(".form-sel") ||
      target.closest(".sv-costume-label") ||
      target.closest(".sv-actions")
    ) {
      return;
    }
    // 点卡片任意其它位置 = 勾选/反选持有
    const row = target.closest(".sv-row") as HTMLElement | null;
    if (!row) return;
    const title = row.dataset.title!;
    if (state.ownedSv.has(title)) {
      state.ownedSv.delete(title);
      state.maxBondSv.delete(title);
    } else state.ownedSv.add(title);
    renderServantList();
    recalc();
  });

  $<HTMLDivElement>("lockedBar").addEventListener("click", (e) => {
    const t = (e.target as HTMLElement).closest("button.unlock");
    if (!t) return;
    const title = (t as HTMLElement).dataset.title!;
    state.locked = state.locked.filter((x) => x !== title);
    renderServantList();
    recalc();
  });

  // 佩戴礼装排序: 只重排已渲染卡片并保存偏好, 不重算方案
  $<HTMLDivElement>("result").addEventListener("change", (e) => {
    const t = e.target as HTMLElement;
    if (!t.classList.contains("eq-sort")) return;
    const mode = (t as HTMLSelectElement).value;
    if (mode !== "bonus" && mode !== "cost" && mode !== "name") return;
    state.ceSort = mode;
    persist();
    document
      .querySelectorAll<HTMLSelectElement>("#result select.eq-sort")
      .forEach((s) => (s.value = mode));
    document
      .querySelectorAll<HTMLElement>("#result .eq-list")
      .forEach((list) => sortEquippedList(list, mode));
  });

  // 方案卡: 快速移除持有 (之后组队不再选)
  $<HTMLDivElement>("result").addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    const kick = t.closest("button.sv-kick");
    if (kick) {
      const title = (kick as HTMLElement).dataset.title!;
      if (!state.ownedSv.has(title)) return;
      state.ownedSv.delete(title);
      state.maxBondSv.delete(title);
      renderServantList();
      recalc();
      hint(`已移除持有「${title}」，可到「配置从者」弹窗重新勾选`);
      return;
    }
    const maxBond = t.closest("button.sv-maxbond");
    if (maxBond) {
      const title = (maxBond as HTMLElement).dataset.title!;
      if (!state.ownedSv.has(title)) return;
      if (state.maxBondSv.has(title)) {
        state.maxBondSv.delete(title);
        hint(`已取消「${title}」的满羁绊标记`);
      } else {
        state.maxBondSv.add(title);
        hint(`已标记「${title}」为满羁绊：仍可上阵，但不计羁绊加成`);
      }
      renderServantList();
      recalc();
      return;
    }
    const ul = t.closest("button.unlock-slot");
    if (ul) {
      const title = (ul as HTMLElement).dataset.title!;
      state.locked = state.locked.filter((x) => x !== title);
      renderServantList();
      recalc();
      hint(`已取消锁定「${title}」`);
    }
  });

  // 职阶筛选 chips (多选 = 任一符合; 点「全部」清空)
  $<HTMLSpanElement>("classFilter").addEventListener("click", (e) => {
    const chip = (e.target as HTMLElement).closest(".trait-chip") as HTMLElement | null;
    if (!chip) return;
    const cls = chip.dataset.class ?? "";
    if (cls === "") {
      state.classFilter.clear();
    } else if (state.classFilter.has(cls)) {
      state.classFilter.delete(cls);
    } else {
      state.classFilter.add(cls);
    }
    renderClassChips();
    renderServantList();
    recalc();
  });
  // 特性筛选 chips
  $<HTMLSpanElement>("traitFilter").addEventListener("click", (e) => {
    const chip = (e.target as HTMLElement).closest(".trait-chip") as HTMLElement | null;
    if (!chip) return;
    const t = chip.dataset.trait!;
    if (state.traitFilter.has(t)) state.traitFilter.delete(t);
    else state.traitFilter.add(t);
    renderTraitChips();
    renderServantList();
    recalc();
  });

  // 从者: 全选 / 清空 (作用于当前筛选结果)
  $<HTMLButtonElement>("svSelectAll").addEventListener("click", () => {
    for (const s of filteredServants()) state.ownedSv.add(s.title);
    renderServantList();
    recalc();
  });
  $<HTMLButtonElement>("svSelectInvert").addEventListener("click", () => {
    for (const s of filteredServants()) {
      state.ownedSv.delete(s.title);
      state.maxBondSv.delete(s.title);
    }
    renderServantList();
    recalc();
    hint("已清空当前筛选结果的持有勾选");
  });
}

// ---------------------------------------------------------------------------
// 启动
// ---------------------------------------------------------------------------

async function main() {
  try {
    await loadData();
    renderSupportOptions();
    renderClassChips();
    bindChoiceModal();
    initSlotStore();
    // 先载入当前账号槽
    applyActiveSlotConfig();

    renderSlotTabs();
    renderTeamTabs();
    renderTraitChips();
    renderCeList();
    renderServantList();
    bindEvents();
    bindRefreshButton();
    bindSlotButtons();
    bindTeamButtons();
    bindConfigButtons();
    bindCaptureImport();
    bindConfigModals();
    bindStorageSync();
    void loadDataStatus();
    void loadVisitorCount();
    recalcNow();
  } catch (e) {
    $<HTMLDivElement>("result").innerHTML =
      `<div class="error-box">数据加载失败：${esc((e as Error).message)}<br>请确认 public/data/ 下存在 ces.json 与 servants.json，或点击「一键更新数据」重新拉取</div>`;
  }
}

void main();
