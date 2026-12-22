// 配置持久化: 序列化 / 解析 / URL 压缩
// 持有配置 (礼装、从者、锁定、灵衣反选、设置) 可存 localStorage 或编码进 URL 分享
// 注: v1 未发布, 不兼容旧配置; 有 schema 变化直接升 v

/** 佩戴礼装列表排序方式 */
export type CeSortMode = "bonus" | "cost" | "name";

export interface PersistedConfig {
  v: 2;
  settings: {
    costLimit: number;
    ownSlots: number;
    /** 最多装备的礼装数 (卡 cost 时可减少, 让更多高星从者上阵) */
    maxCes: number;
    /** 冠位战从者数: 每位冠位从者提供 1 个免费礼装位 (受 maxCes-ownSlots 限制) */
    grandServants: number;
    includeSupport: boolean;
    supportMode: string;
    /** 冠位助战礼装 (第二助战位): none/auto/礼装key */
    supportMode2: string;
    autoPickFree: boolean;
    /** 改动后是否自动计算 (false=手动点「计算队伍」) */
    autoCalc: boolean;
    /** 深度搜索: 多起点收敛逃逸局部最优 (多职介池更优但更慢; false=单起点快速模式) */
    deepSearch: boolean;
    /** 记住筛选选择 (刷新后恢复); 空数组 = 不限制 */
    classFilter: string[];
    traitFilter: string[];
    rarityFilter: number[];
    /** 从者列表隐藏未勾选「持有」的从者 */
    hideUnchecked: boolean;
    /** 佩戴礼装列表排序: bonus=加成优先 / cost=Cost 优先 / name=名称 */
    ceSort: CeSortMode;
  };
  /** [礼装id, 是否满破]; 每张礼装至多 1 张 */
  ownedCes: Array<[string, boolean]>;
  /** 从者默认全不选, 只存较小的一侧 (持有 / 未持有) */
  svMode: "owned" | "unowned";
  svList: string[];
  locked: string[];
  /** 显式反选的灵衣从者 (国服未实装灵衣等); 有灵衣者默认勾上, 此列表内的除外 */
  costumesOff: string[];
  /** 手动锁定的战斗形象: [从者title, 形态key]; 缺省(不在此列表)=自动搜索所有形态 */
  formSel?: Array<[string, string]>;
}

export interface ConfigInput {
  settings: PersistedConfig["settings"];
  ownedCes: Map<string, boolean>;
  ownedSv: Set<string>;
  allTitles: Set<string>;
  locked: string[];
  costumeOffTitles: string[];
  formSel?: Map<string, string>;
}

/** 一个账号配置槽: 名称 + 完整单账号配置 */
export interface ConfigSlot {
  id: string;
  name: string;
  config: PersistedConfig;
}

/** 多账号配置槽存储 (localStorage) */
export interface SlotStore {
  v: 1;
  activeId: string;
  slots: ConfigSlot[];
}

/** v2 配置槽索引 (配置本体按槽分键存储) */
export interface SlotIndexEntry {
  id: string;
  name: string;
}

export interface SlotIndex {
  v: 2;
  /** 最近一次切换的账号 (新标签页默认打开); 每个标签页可在 sessionStorage 中记住自己的活动槽 */
  activeId: string;
  slots: SlotIndexEntry[];
}

/** 解析配置槽索引; 无效返回 null; 重复 id 跳过, activeId 不存在时回退到首个槽 */
export function parseSlotIndex(json: string): SlotIndex | null {
  try {
    const raw = JSON.parse(json) as Partial<SlotIndex>;
    if (!raw || raw.v !== 2 || !Array.isArray(raw.slots)) return null;
    const usedIds = new Set<string>();
    const slots: SlotIndexEntry[] = [];
    for (const s of raw.slots) {
      if (!s || typeof s.id !== "string" || !s.id || usedIds.has(s.id)) continue;
      usedIds.add(s.id);
      const name =
        typeof s.name === "string" ? s.name.trim().slice(0, 40) || "未命名账号" : "未命名账号";
      slots.push({ id: s.id, name });
    }
    if (slots.length === 0) return null;
    const activeId = slots.some((s) => s.id === raw.activeId)
      ? (raw.activeId as string)
      : slots[0].id;
    return { v: 2, activeId, slots };
  } catch {
    return null;
  }
}

/**
 * 解析多账号配置槽存储; 无效返回 null。
 * 容错: 跳过缺少 id/name 或 config 不是 v2 的槽; id 重复时补后缀;
 * 名称去空白并截断; activeId 指向不存在的槽时回退到第一个槽。
 */
export function parseSlotStore(json: string): SlotStore | null {
  try {
    const raw = JSON.parse(json) as Partial<SlotStore>;
    if (!raw || raw.v !== 1 || !Array.isArray(raw.slots)) return null;
    const usedIds = new Set<string>();
    const slots: ConfigSlot[] = [];
    for (const s of raw.slots) {
      if (!s || typeof s.id !== "string" || !s.id || typeof s.name !== "string") continue;
      const cfg = s.config as PersistedConfig | undefined;
      if (!cfg || typeof cfg !== "object" || cfg.v !== 2) continue;
      let id = s.id;
      if (usedIds.has(id)) {
        let n = 2;
        while (usedIds.has(`${id}-${n}`)) n++;
        id = `${id}-${n}`;
      }
      usedIds.add(id);
      const name = s.name.trim().slice(0, 40) || "未命名账号";
      slots.push({ id, name, config: cfg });
    }
    if (slots.length === 0) return null;
    const activeId = slots.some((s) => s.id === raw.activeId)
      ? (raw.activeId as string)
      : slots[0].id;
    return { v: 1, activeId, slots };
  } catch {
    return null;
  }
}

export function buildConfig(input: ConfigInput): PersistedConfig {
  const ownedCes = [...input.ownedCes.entries()].map(
    ([id, mlb]) => [id, mlb] as [string, boolean],
  );
  const unowned = [...input.allTitles].filter((t) => !input.ownedSv.has(t));
  const svMode: "owned" | "unowned" =
    input.ownedSv.size <= unowned.length ? "owned" : "unowned";
  const svList = svMode === "owned" ? [...input.ownedSv] : unowned;
  return {
    v: 2,
    settings: { ...input.settings },
    ownedCes,
    svMode,
    svList,
    locked: [...input.locked],
    costumesOff: [...input.costumeOffTitles],
    formSel: [...(input.formSel ?? new Map()).entries()],
  };
}

export interface ParsedConfig {
  settings: PersistedConfig["settings"];
  ownedCeIds: Map<string, boolean>;
  ownedSv: Set<string>;
  locked: string[];
  costumesOff: string[];
  formSel: Map<string, string>;
}

/** 解析并校验配置; 对当前数据中不存在的礼装/从者做容错 */
export function parseConfig(
  json: string,
  availableCeIds: Set<string>,
  allTitles: Set<string>,
): ParsedConfig | null {
  try {
    const raw = JSON.parse(json) as PersistedConfig;
    if (!raw || raw.v !== 2) return null;

    const settings = {
      costLimit: clampInt(raw.settings?.costLimit, 1, 999, 116),
      ownSlots: clampInt(raw.settings?.ownSlots, 1, 6, 5),
      maxCes: clampInt(raw.settings?.maxCes, 0, 18, 5),
      grandServants: clampInt(raw.settings?.grandServants, 0, 6, 0),
      includeSupport: raw.settings?.includeSupport !== false,
      supportMode: typeof raw.settings?.supportMode === "string" ? raw.settings.supportMode : "auto",
      supportMode2: typeof raw.settings?.supportMode2 === "string" ? raw.settings.supportMode2 : "none",
      autoPickFree: raw.settings?.autoPickFree !== false,
      autoCalc: raw.settings?.autoCalc !== false,
      deepSearch: raw.settings?.deepSearch !== false,
      classFilter: Array.isArray(raw.settings?.classFilter)
        ? raw.settings.classFilter.filter((x) => typeof x === "string")
        : [],
      traitFilter: Array.isArray(raw.settings?.traitFilter)
        ? raw.settings.traitFilter.filter((x) => typeof x === "string")
        : [],
      rarityFilter: Array.isArray(raw.settings?.rarityFilter)
        ? raw.settings.rarityFilter
            .map(Number)
            .filter((x) => Number.isFinite(x) && [1, 2, 3, 4, 5].includes(x))
        : [1, 2, 3, 4, 5],
      hideUnchecked: raw.settings?.hideUnchecked === true,
      ceSort: parseCeSort(raw.settings?.ceSort),
    };

    const ownedCeIds = new Map<string, boolean>();
    for (const [id, mlb] of Array.isArray(raw.ownedCes) ? raw.ownedCes : []) {
      if (availableCeIds.has(id)) ownedCeIds.set(id, mlb === true);
    }

    const list = (Array.isArray(raw.svList) ? raw.svList : []).filter((t) => allTitles.has(t));
    const ownedSv =
      raw.svMode === "unowned"
        ? new Set([...allTitles].filter((t) => !new Set(list).has(t)))
        : new Set(list);

    const locked = (Array.isArray(raw.locked) ? raw.locked : [])
      .filter((t) => allTitles.has(t))
      .slice(0, 6);
    const costumesOff = (Array.isArray(raw.costumesOff) ? raw.costumesOff : []).filter((t) =>
      allTitles.has(t),
    );
    const formSel = new Map<string, string>();
    for (const [t, k] of Array.isArray(raw.formSel) ? raw.formSel : []) {
      if (allTitles.has(t) && typeof k === "string") formSel.set(t, k);
    }
    // 锁定意味着已持有
    for (const t of locked) ownedSv.add(t);

    return { settings, ownedCeIds, ownedSv, locked, costumesOff, formSel };
  } catch {
    return null;
  }
}

function clampInt(v: unknown, min: number, max: number, def: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function parseCeSort(v: unknown): CeSortMode {
  return v === "cost" || v === "name" ? v : "bonus";
}

// ---------------------------------------------------------------------------
// URL 压缩: deflate + base64url (无 = 填充, 无 +/ 字符, 可直接放 query)
// 旧链接的 base64url 格式仍可解析
// ---------------------------------------------------------------------------

const URL_COMPRESSED_PREFIX = "z1.";

function base64UrlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function transformBytes(
  bytes: Uint8Array,
  streamCtor: typeof CompressionStream | typeof DecompressionStream,
): Promise<Uint8Array> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const stream = new Blob([copy.buffer]).stream().pipeThrough(new streamCtor("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** 新格式: z1.<deflate+base64url>; 浏览器不支持压缩时回退旧格式 base64url */
export async function encodeConfig(json: string): Promise<string> {
  const bytes = new TextEncoder().encode(json);
  if (typeof CompressionStream === "undefined") return base64UrlEncode(bytes);
  return URL_COMPRESSED_PREFIX + base64UrlEncode(await transformBytes(bytes, CompressionStream));
}

/** 兼容旧版 base64url 链接 */
export async function decodeConfig(s: string): Promise<string> {
  if (s.startsWith(URL_COMPRESSED_PREFIX)) {
    if (typeof DecompressionStream === "undefined") throw new Error("当前浏览器不支持解压配置链接");
    const packed = base64UrlDecode(s.slice(URL_COMPRESSED_PREFIX.length));
    return new TextDecoder().decode(await transformBytes(packed, DecompressionStream));
  }
  return new TextDecoder().decode(base64UrlDecode(s));
}
