// 核心优化器: 在 Cost 限制内组合羁绊礼装 + 选择从者, 最大化全队总羁绊加成
import type { BondScope } from "./types";
import type { ServantInfo } from "./data";
import {
  bestFormForCes,
  matchCountAnyForm,
  servantMatchesAnyForm,
  servantMatchesTrait,
} from "./data";

/** 一张可装备的礼装副本 */
export interface CeItem {
  key: string;
  id: string;
  name: string;
  isMlb: boolean;
  cost: number;
  /** 对单个符合条件从者的加成 % */
  bonus: number;
  /**
   * party   - 装备后全队(符合特性者)共享该加成
   * self    - 仅装备者获得
   * support - 装备在"助战位"(借用好友)时, 对全队(符合特性者)生效
   */
  scope: BondScope;
  /** 特性条件 (OR 列表, 空 = 无条件) */
  traits: string[];
  /** 展示标签 */
  label: string;
}

export interface OptimizeInput {
  costLimit: number;
  ownSlots: number;
  /** 最多装备的礼装数 (<= ownSlots; 卡 cost 时可减少) */
  maxCes: number;
  /** 冠位战从者数: 每位冠位从者提供 1 个免费礼装位 (受 maxCes - ownSlots 限制) */
  grandServants?: number;
  /** 折中方案权重 κ: 自由从者评分 = 特性加成 + κ×cost (0=纯加成) */
  servantCostWeight?: number;
  /** 是否计算助战位 (借用好友, cost 不计入) */
  includeSupport: boolean;
  /** 可选助战礼装 (优化器自动选最优, 含 null=无) */
  supportOptions: CeItem[];
  /** 冠位助战礼装 (第二助战位, 适配冠位战双助战; [] = 无) */
  supportOptions2: CeItem[];
  /** 自己槽位可用的全部礼装副本 */
  ceItems: CeItem[];
  /** 锁定从者 (按槽位顺序, 必须上阵) */
  lockedServants: ServantInfo[];
  /** 可选从者池 (自动填剩余槽位) */
  freePool: ServantInfo[];
  /** 是否自动选择剩余从者以最大化特性覆盖 */
  autoPickFree: boolean;
}

export interface SlotInfo {
  servant: ServantInfo | null;
  locked: boolean;
  ce: CeItem | null;
  /** 该从者从"全队共享"礼装获得的加成 % (助战礼装也算; 形态从者=其最优形态) */
  partyBonus: number;
  /** auto 形态下选中的战斗形象 (供前端提示"建议使用形象N"; 无=null) */
  formKey?: string | null;
  formLabel?: string | null;
}

export interface OptimizeResult {
  feasible: boolean;
  error?: string;
  /** 是否为「锁定加成最佳」方案 (目标=锁定从者加成最高) */
  isLockedMax?: boolean;
  /** 上阵人数 */
  ownSlots: number;
  /** 队伍 Cost 上限 */
  costLimit: number;
  slots: SlotInfo[];
  support: SlotInfo | null;
  supportCe: CeItem | null;
  /** 冠位助战位 (第二助战) */
  support2: SlotInfo | null;
  supportCe2: CeItem | null;
  /** 选中的自己槽位礼装 */
  chosenCe: CeItem[];
  /** 自身加成合计 % (仅装备者) */
  selfBonus: number;
  servantCost: number;
  ceCost: number;
  /** 自己的总 cost (不含助战) */
  totalCost: number;
  /** 全队总加成百分点 = Σ 每人加成 */
  totalPct: number;
  /** 含基础 100%*可用从者数 (已满羁绊者不计) */
  grandTotalPct: number;
}

function infeasible(error: string, input: OptimizeInput): OptimizeResult {
  return {
    feasible: false,
    error,
    ownSlots: input.ownSlots,
    costLimit: input.costLimit,
    slots: [],
    support: null,
    supportCe: null,
    support2: null,
    supportCe2: null,
    chosenCe: [],
    selfBonus: 0,
    servantCost: 0,
    ceCost: 0,
    totalCost: 0,
    totalPct: 0,
    grandTotalPct: input.ownSlots * 100,
  };
}

/**
 * 0/1 背包 (cost × 张数), 返回选中的 item 列表。
 * 值表用一维数组, 选择记录为不可变链表节点池 (回溯链不会被后续状态覆盖),
 * 避免每个 DP 状态内复制 chosen 数组。
 */
export function knapsack<T extends { cost: number; value: number }>(
  items: T[],
  budget: number,
  maxCount: number,
): { chosen: T[]; totalCost: number; totalValue: number } {
  // 精确剪枝: 同一 cost 的物品至多选 maxCount 个, 只需保留每个 cost 下 value 最高的 maxCount 个。
  // (并列时保留原始顺序靠前的，与原 DP 的严格 > 更新行为一致)
  let work = items;
  if (items.length > maxCount) {
    const groups = new Map<number, number[]>();
    for (let i = 0; i < items.length; i++) {
      const cost = items[i].cost;
      const g = groups.get(cost);
      if (g) g.push(i);
      else groups.set(cost, [i]);
    }
    const keep = new Uint8Array(items.length);
    for (const g of groups.values()) {
      if (g.length <= maxCount) {
        for (const i of g) keep[i] = 1;
      } else {
        const sorted = [...g].sort(
          (a, b) => items[b].value - items[a].value || a - b,
        );
        for (const i of sorted.slice(0, maxCount)) keep[i] = 1;
      }
    }
    work = items.filter((_, i) => keep[i] === 1);
  }

  const width = maxCount + 1;
  const size = (budget + 1) * width;
  const dp = new Float64Array(size).fill(-1);
  const stateNode = new Int32Array(size).fill(-1);
  const nodeItem: number[] = [];
  const nodePrev: number[] = [];
  dp[0] = 0;

  for (let i = 0; i < work.length; i++) {
    const it = work[i];
    for (let c = budget; c >= it.cost; c--) {
      const base = c * width;
      const prevBase = (c - it.cost) * width;
      for (let k = maxCount; k >= 1; k--) {
        const prevIdx = prevBase + k - 1;
        const prevValue = dp[prevIdx];
        if (prevValue < 0) continue;
        const nextValue = prevValue + it.value;
        const idx = base + k;
        if (nextValue > dp[idx]) {
          dp[idx] = nextValue;
          nodeItem.push(i);
          nodePrev.push(stateNode[prevIdx]);
          stateNode[idx] = nodeItem.length - 1;
        }
      }
    }
  }

  let bestIdx = 0;
  let bestV = -1;
  for (let idx = 0; idx < size; idx++) {
    if (dp[idx] > bestV) {
      bestV = dp[idx];
      bestIdx = idx;
    }
  }

  const chosenIndices: number[] = [];
  let node = stateNode[bestIdx];
  while (node !== -1) {
    chosenIndices.push(nodeItem[node]);
    node = nodePrev[node];
  }
  chosenIndices.reverse();

  return {
    chosen: chosenIndices.map((i) => work[i]),
    totalCost: Math.floor(bestIdx / width),
    totalValue: bestV,
  };
}

/** 从候选助战礼装中按价值(加成x命中数)贪心选最优 (形态从者按任意形态乐观计, 最终以精确重算为准) */
function bestSupportOption(
  options: CeItem[],
  party: ServantInfo[],
  excludeKey: string | null,
): CeItem | null {
  let best: CeItem | null = null;
  let bestV = -1;
  for (const o of options) {
    if (o.key === excludeKey) continue;
    const v = o.bonus * matchCountAnyForm(party, o.traits);
    if (v > bestV) {
      bestV = v;
      best = o;
    }
  }
  return best;
}

/** 给定队伍, 计算每个礼装 item 的价值 (形态从者按任意形态乐观计) */
function itemValue(it: CeItem, party: ServantInfo[]): number {
  if (it.scope === "party") {
    return it.bonus * matchCountAnyForm(party, it.traits);
  }
  // self / 助战礼装普通数值: 只影响装备者
  return it.bonus;
}

function cheapestFillers(pool: ServantInfo[], count: number): ServantInfo[] {
  return [...pool].sort((a, b) => a.cost - b.cost).slice(0, count);
}

/**
 * Top-K 背包 (cost × 张数), 返回前 K 个互不相同的组合。
 * 每个状态内直接保存已选集合 (避免回溯链被覆盖)。
 */
export function knapsackTopK<T extends { cost: number; value: number }>(
  items: T[],
  budget: number,
  maxCount: number,
  k: number,
): { chosen: T[]; chosenIndices: number[]; totalCost: number; totalValue: number }[] {
  interface St {
    value: number;
    cost: number;
    chosen: number[];
  }
  const sig = (chosen: number[]) => chosen.join(",");
  const merge = (list: St[], cand: St): St[] => {
    const m = new Map<string, St>();
    for (const s of list) m.set(sig(s.chosen), s);
    m.set(sig(cand.chosen), cand);
    return [...m.values()].sort((a, b) => b.value - a.value).slice(0, k);
  };

  const dp: St[][][] = [];
  for (let c = 0; c <= budget; c++) {
    dp.push(Array.from({ length: maxCount + 1 }, () => [] as St[]));
  }
  dp[0][0] = [{ value: 0, cost: 0, chosen: [] }];

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    for (let c = budget; c >= it.cost; c--) {
      for (let j = maxCount; j >= 1; j--) {
        for (const prev of dp[c - it.cost][j - 1]) {
          dp[c][j] = merge(dp[c][j], {
            value: prev.value + it.value,
            cost: c,
            chosen: [...prev.chosen, i],
          });
        }
      }
    }
  }

  const all: St[] = [];
  for (let c = 0; c <= budget; c++) {
    for (let j = 0; j <= maxCount; j++) {
      for (const s of dp[c][j]) all.push(s);
    }
  }
  all.sort((a, b) => b.value - a.value);

  const seen = new Set<string>();
  const uniq: St[] = [];
  for (const s of all) {
    const key = sig(s.chosen);
    if (seen.has(key)) continue;
    seen.add(key);
    uniq.push(s);
    if (uniq.length >= k) break;
  }

  return uniq.map((s) => ({
    chosen: s.chosen.map((i) => items[i]),
    chosenIndices: s.chosen,
    totalCost: s.cost,
    totalValue: s.value,
  }));
}

/** 由 (party, chosen, supportCe) 构建结果 */
function buildResult(
  input: OptimizeInput,
  supportCe: CeItem | null,
  supportCe2: CeItem | null,
  party: ServantInfo[],
  chosen: CeItem[],
): OptimizeResult {
  const n = input.ownSlots;
  const locked = input.lockedServants;
  const lockedCost = locked.reduce((s, x) => s + x.cost, 0);
  const free = party.slice(locked.length);
  const servantCost = lockedCost + free.reduce((s, x) => s + x.cost, 0);
  const ceCost = chosen.reduce((s, x) => s + x.cost, 0);
  const totalCost = servantCost + ceCost; // 自己的 cost (不含助战)
  if (totalCost > input.costLimit) {
    return infeasible(`Cost 超出上限 (${totalCost} > ${input.costLimit})`, input);
  }

  const partyCEs = [
    ...chosen.filter((x) => x.scope === "party"),
    ...(supportCe ? [supportCe] : []),
    ...(supportCe2 ? [supportCe2] : []),
  ];
  const slots: SlotInfo[] = party.map((s, i) => {
    // 形态从者 (auto): 每人独立选使自己在当前礼装组下加成最大的形态 (精确)
    const fb = bestFormForCes(s, partyCEs);
    return {
      servant: s,
      locked: i < locked.length,
      ce: chosen[i] ?? null,
      partyBonus: fb.bonus,
      ...(fb.formKey ? { formKey: fb.formKey, formLabel: fb.formLabel } : {}),
    };
  });

  const selfBonus = chosen.filter((x) => x.scope !== "party").reduce((s, x) => s + x.bonus, 0);
  const totalPct = slots.reduce((s, x) => s + x.partyBonus, 0) + selfBonus;

  return {
    feasible: true,
    ownSlots: n,
    costLimit: input.costLimit,
    slots,
    support: input.includeSupport
      ? { servant: null, locked: false, ce: supportCe, partyBonus: 0 }
      : null,
    supportCe: input.includeSupport ? supportCe : null,
    support2: input.includeSupport && supportCe2
      ? { servant: null, locked: false, ce: supportCe2, partyBonus: 0 }
      : null,
    supportCe2: input.includeSupport ? supportCe2 : null,
    chosenCe: chosen,
    selfBonus,
    servantCost,
    ceCost,
    totalCost,
    totalPct,
    grandTotalPct: slots.filter((x) => x.servant && !x.servant.maxBond).length * 100 + totalPct,
  };
}


/** 免费礼装位: 每位冠位从者提供 1 个, 且不超过「礼装数上限 - 上阵人数」 */
function freeCeSlots(input: OptimizeInput): number {
  return Math.min(Math.max(0, input.maxCes - input.ownSlots), input.grandServants ?? 0);
}

/** 冠位模式: 免费位上的礼装 cost 计 0 */
function splitFreeCes(
  items: { it: CeItem; cost: number; value: number }[],
  freeCap: number,
  paidCap: number,
): { freeChosen: CeItem[]; paidItems: { it: CeItem; cost: number; value: number }[]; paidCap: number } {
  if (freeCap <= 0) return { freeChosen: [], paidItems: items, paidCap };
  const sorted = [...items].sort((a, b) => b.value - a.value);
  const free = sorted.slice(0, freeCap);
  const freeKeys = new Set(free.map((x) => x.it.key));
  const paidItems = sorted.filter((x) => !freeKeys.has(x.it.key));
  return {
    // 免费礼装 cost 记 0 (不消耗预算)
    freeChosen: free.map((x) => ({ ...x.it, cost: 0 })),
    paidItems,
    paidCap,
  };
}

/**
 * 对固定助战礼装做优化, 返回该助战下的 Top-K 结果。
 * 交替迭代收敛最佳队伍后, 对最终队伍取 Top-K 礼装组合。
 */
/**
 * 交替迭代核心: 从给定「自由从者初始种子」出发, 收敛后返回 Top-K 礼装组合结果。
 * 交替法对初始队伍敏感 (不同种子可能收敛到不同局部最优),
 * 多起点优化 = 换多个种子各跑一遍, 取全局最优。
 */
function runAlternation(
  input: OptimizeInput,
  supportCe: CeItem | null,
  initialFree: ServantInfo[],
  k: number,
): OptimizeResult[] {
  const n = input.ownSlots;
  const locked = input.lockedServants;
  if (locked.length > n) {
    return [infeasible(`锁定从者数量 (${locked.length}) 超过上阵位 (${n})`, input)];
  }
  const freeCount = n - locked.length;
  const pool = input.freePool.filter((s) => !s.maxBond);
  if (pool.length < freeCount) {
    return [infeasible(`可用从者不足: 还需要 ${freeCount} 名, 剩余可选 ${pool.length} 名`, input)];
  }

  const lockedCost = locked.reduce((s, x) => s + x.cost, 0);
  const support2Options = input.includeSupport ? input.supportOptions2 : [];
  let activeSupportCe = input.includeSupport ? supportCe : null;
  let activeSupportCe2: CeItem | null = null;

  let free = [...initialFree];
  let bestParty: ServantInfo[] | null = null;

  for (let iter = 0; iter < 6; iter++) {
    const party = [...locked, ...free];

    // ---- 礼装 DP (助战 cost 不计入自己的预算) ----
    const items = input.ceItems.map((it) => ({
      it,
      cost: it.cost,
      value: itemValue(it, party),
    }));
    const freeCost = free.reduce((s, x) => s + x.cost, 0);
    const budgetCe = input.costLimit - lockedCost - freeCost;
    if (budgetCe < 0) {
      return [
        infeasible(
          `Cost 不足: 自己从者已占 ${lockedCost + freeCost}, 超过上限 ${input.costLimit}`,
          input,
        ),
      ];
    }
    const usable = items.filter((x) => x.value > 0);
    const freeCap = freeCeSlots(input);
    const paidCap = Math.min(input.maxCes, n);
    const { freeChosen, paidItems } = splitFreeCes(usable, freeCap, paidCap);
    const kp = knapsack(paidItems, budgetCe, paidCap);
    const chosen = [...kp.chosen.map((x) => x.it), ...freeChosen];

    // ---- 冠位助战位: 贪心选最优 (不与主助战重复) ----
    activeSupportCe2 = bestSupportOption(support2Options, party, activeSupportCe?.key ?? null);

    // ---- 自动选从者: 按已选礼装评分 ----
    if (input.autoPickFree && freeCount > 0) {
      const partyCEs = [
        ...chosen.filter((x) => x.scope === "party"),
        ...(activeSupportCe ? [activeSupportCe] : []),
        ...(activeSupportCe2 ? [activeSupportCe2] : []),
      ];
      const kappa = input.servantCostWeight ?? 0;
      const scored = pool.map((s) => {
        let value = 0;
        if (s.forms?.length) {
          // 形态从者 (auto): 按其在当前礼装组下的最优形态计
          value = bestFormForCes(s, partyCEs).bonus;
        } else {
          for (const ce of partyCEs) {
            if (ce.traits.length === 0 || ce.traits.some((t) => servantMatchesTrait(s, t))) {
              value += ce.bonus;
            }
          }
        }
        return { servant: s, cost: s.cost, value: value + kappa * s.cost };
      });
      const budgetSv = input.costLimit - lockedCost - kp.totalCost;
      if (budgetSv >= 0) {
        const kp2 = knapsack(scored, budgetSv, freeCount);
        const picked = kp2.chosen.map((x) => x.servant);
        if (picked.length === freeCount) {
          free = picked;
        }
      }
    }

    // 收敛判断
    const newParty = [...locked, ...free];
    if (bestParty !== null && newParty.every((s, i) => bestParty![i] === s)) {
      bestParty = newParty;
      break;
    }
    bestParty = newParty;
  }

  const party = bestParty!;
  const freeCost = party.slice(locked.length).reduce((s, x) => s + x.cost, 0);
  const budgetCe = Math.max(input.costLimit - lockedCost - freeCost, 0);
  const freeCap = freeCeSlots(input);
  const paidCap = Math.min(input.maxCes, n);

  // 最终队伍确定后再选一次冠位助战
  const items = input.ceItems.map((it) => ({
    it,
    cost: it.cost,
    value: itemValue(it, party),
  }));
  const usable = items.filter((x) => x.value > 0);
  const { freeChosen, paidItems } = splitFreeCes(usable, freeCap, paidCap);
  activeSupportCe2 = bestSupportOption(support2Options, party, activeSupportCe?.key ?? null);
  const supportCe2 = activeSupportCe2;

  const topSets = paidItems.length ? knapsackTopK(paidItems, budgetCe, paidCap, k) : [];
  let results: OptimizeResult[];
  if (partyHasAutoForm(party)) {
    // 乐观背包选出的组合若无形态冲突, 即精确最优, 可跳过昂贵的子集枚举 (多起点只用 k=1)
    if (k === 1) {
      const optimisticChosen =
        topSets.length > 0
          ? [...topSets[0].chosen.map((x) => x.it), ...freeChosen]
          : [...freeChosen];
      if (!hasFormConflict(party, optimisticChosen, activeSupportCe, supportCe2)) {
        return [buildResult(input, activeSupportCe, supportCe2, party, optimisticChosen)];
      }
    }
    // 形态从者: 精确枚举 CE 子集 (防"不同形态各命中一张 20%"被按张数累加高估)
    const exactSets = selectCesExact(
      input,
      party,
      budgetCe,
      paidCap,
      freeCap,
      activeSupportCe,
      supportCe2,
      k,
    );
    if (exactSets.length > 0) {
      results = exactSets.map((chosen) =>
        buildResult(input, activeSupportCe, supportCe2, party, chosen),
      );
      return results;
    }
    // 子集过大回退: 走下方近似路径
  }
  // ---- Top-K 礼装组合 (对收敛后的队伍) ----
  results =
    topSets.length > 0
      ? topSets.map((ks) =>
          buildResult(input, activeSupportCe, supportCe2, party, [
            ...ks.chosen.map((x) => x.it),
            ...freeChosen,
          ]),
        )
      : [buildResult(input, activeSupportCe, supportCe2, party, [...freeChosen])];
  return results;
}

/** 队伍中是否含 auto 形态从者 (需精确 CE 子集枚举) */
function partyHasAutoForm(party: ServantInfo[]): boolean {
  return party.some((s) => s.forms && s.forms.length > 0);
}

/**
 * 形态从者是否与当前礼装组存在冲突:
 * 若每个形态从者都存在同一形态可同时吃到所有命中礼装, 则乐观计分 == 精确计分,
 * 此时乐观背包选出的组合就是精确最优, 无需枚举全部礼装子集。
 */
function hasFormConflict(
  party: ServantInfo[],
  chosen: CeItem[],
  supportCe: CeItem | null,
  supportCe2: CeItem | null,
): boolean {
  const partyCEs = [
    ...chosen.filter((x) => x.scope === "party"),
    ...(supportCe ? [supportCe] : []),
    ...(supportCe2 ? [supportCe2] : []),
  ];
  for (const s of party) {
    if (s.maxBond || !s.forms?.length) continue;
    let optimistic = 0;
    for (const ce of partyCEs) {
      if (ce.traits.length === 0 || ce.traits.some((t) => servantMatchesAnyForm(s, t))) {
        optimistic += ce.bonus;
      }
    }
    if (bestFormForCes(s, partyCEs).bonus < optimistic) return true;
  }
  return false;
}

/**
 * 精确 CE 子集搜索: 枚举全部合法子集 (≤ paidCap 付费 + freeCap 免费, 付费 cost ≤ budget),
 * 按「每人取 argmax 形态」的精确总加成排序, 返回前 k 组。
 * 仅当子集空间可控 (礼装 ≤ 26 张) 时使用。
 */
function selectCesExact(
  input: OptimizeInput,
  party: ServantInfo[],
  budget: number,
  paidCap: number,
  freeCap: number,
  supportCe: CeItem | null,
  supportCe2: CeItem | null,
  k: number,
  filterParty: ServantInfo[] = party,
): CeItem[][] {
  // filterParty: 决定哪些礼装"有价值"(如只看锁定从者); party: 精确总分计数的成员
  const items = input.ceItems.filter((it) => it.scope !== "party" || itemValue(it, filterParty) > 0);
  if (items.length > 26) return [];
  const exactTotal = (chosen: CeItem[]) => {
    const partyCEs = [
      ...chosen.filter((x) => x.scope === "party"),
      ...(supportCe ? [supportCe] : []),
      ...(supportCe2 ? [supportCe2] : []),
    ];
    let t = 0;
    for (const s of party) t += bestFormForCes(s, partyCEs).bonus;
    t += chosen.filter((x) => x.scope !== "party").reduce((a, c) => a + c.bonus, 0);
    return t;
  };
  const totalCost = (chosen: CeItem[]) => chosen.reduce((a, c) => a + c.cost, 0);
  const maxCount = paidCap + freeCap;
  interface Cand { set: CeItem[]; total: number; cost: number }
  const cands: Cand[] = [];
  const rec = (start: number, chosen: CeItem[]) => {
    // 付费 = 总数 - 免费位(至多 freeCap, 优先免最贵的); 需 ≤ paidCap 且付费 cost ≤ budget
    const n = chosen.length;
    const freeUsed = Math.min(freeCap, n);
    const paidCount = n - freeUsed;
    if (paidCount <= paidCap) {
      const cost = totalCost(chosen);
      const freeCost = chosen
        .map((c) => c.cost)
        .sort((a, b) => b - a)
        .slice(0, freeUsed)
        .reduce((a, b) => a + b, 0);
      if (cost - freeCost <= budget) {
        cands.push({ set: [...chosen], total: exactTotal(chosen), cost });
      }
    }
    if (n >= maxCount) return;
    for (let i = start; i < items.length; i++) {
      chosen.push(items[i]);
      rec(i + 1, chosen);
      chosen.pop();
    }
  };
  rec(0, []);
  cands.sort((a, b) => b.total - a.total || b.cost - a.cost);
  // 免费位 (至多 freeCap 张最贵的) cost 置 0, 与常规路径一致
  const freeZero = (arr: CeItem[], cap: number): CeItem[] => {
    const free = new Set(
      arr
        .map((c, i) => ({ i, cost: c.cost }))
        .sort((a, b) => b.cost - a.cost)
        .slice(0, Math.min(cap, arr.length))
        .map((x) => x.i),
    );
    return arr.map((c, i) => (free.has(i) ? { ...c, cost: 0 } : c));
  };
  return cands.slice(0, Math.max(k, 1)).map((c) => freeZero(c.set, freeCap));
}

/** 默认单起点: 自由位以「最便宜填充」起步 */
function optimizeWithSupportTopK(
  input: OptimizeInput,
  supportCe: CeItem | null,
  k: number,
): OptimizeResult[] {
  const freeCount = input.ownSlots - input.lockedServants.length;
  const pool = input.freePool.filter((s) => !s.maxBond);
  return runAlternation(input, supportCe, cheapestFillers(pool, freeCount), k);
}

/** 多起点入口: 从指定自由从者种子起步跑完整交替收敛 (种子可来自随机/特性定向采样) */
export function optimizeFromSeed(
  input: OptimizeInput,
  supportCe: CeItem | null,
  seed: ServantInfo[],
  k = 1,
): OptimizeResult[] {
  const freeCount = input.ownSlots - input.lockedServants.length;
  if (seed.length !== freeCount) {
    throw new Error(`多起点种子需恰好 ${freeCount} 名自由从者, 实际 ${seed.length}`);
  }
  return runAlternation(input, supportCe, [...seed], k);
}

function resultSignature(r: OptimizeResult): string {
  if (!r.feasible) return "!";
  const sv = r.slots
    .map((s) => s.servant!.name)
    .sort()
    .join("|");
  const ce = r.chosenCe
    .map((c) => c.key)
    .sort()
    .join("|");
  return `${sv}§${ce}§${r.supportCe?.key ?? "none"}§${r.supportCe2?.key ?? "none"}`;
}

/** 返回 Top-N 组队方案 (跨助战礼装选项, 去重, 按总加成降序) */
export function optimizeTopN(input: OptimizeInput, n = 3): OptimizeResult[] {
  const options: (CeItem | null)[] = input.includeSupport ? [null, ...input.supportOptions] : [null];
  const seen = new Set<string>();
  const results: OptimizeResult[] = [];
  for (const opt of options) {
    for (const r of optimizeWithSupportTopK(input, opt, Math.max(n, 1))) {
      if (!r.feasible) continue;
      const sig = resultSignature(r);
      if (seen.has(sig)) continue;
      seen.add(sig);
      results.push(r);
    }
  }
  results.sort(
    (a, b) => b.grandTotalPct - a.grandTotalPct || b.totalCost - a.totalCost,
  );
  return results.slice(0, n);
}

/**
 * 「锁定加成最佳」方案: 目标只最大化【锁定从者】的总加成;
 * 自由位在剩余预算内尽量选「能吃到所选礼装加成、且 cost 更高」的从者
 * (让 总加成/总Cost 尽量高)。无锁定时返回 null。
 */
export function optimizeLockedBest(input: OptimizeInput): OptimizeResult | null {
  const locked = input.lockedServants;
  const n = input.ownSlots;
  if (locked.length === 0 || locked.length > n) return null;
  if (!locked.some((s) => !s.maxBond)) return null;
  const freeCount = n - locked.length;
  const pool = input.freePool.filter((s) => !s.maxBond);
  if (pool.length < freeCount) return null;
  const lockedCost = locked.reduce((s, x) => s + x.cost, 0);
  const freeCap = freeCeSlots(input);
  const paidCap = Math.min(input.maxCes, n);
  const cheapest = cheapestFillers(pool, freeCount);
  const cheapestCost = cheapest.reduce((s, x) => s + x.cost, 0);
  const enumBudget = Math.max(input.costLimit - lockedCost - cheapestCost, 0);
  const partyCesOf = (set: CeItem[], sup: CeItem | null, sup2: CeItem | null): CeItem[] => [
    ...set.filter((x) => x.scope === "party"),
    ...(sup ? [sup] : []),
    ...(sup2 ? [sup2] : []),
  ];
  const fill = (ces: CeItem[], maxFreeCost: number): ServantInfo[] => {
    const scored = pool.map((sv) => ({
      cost: sv.cost,
      value: bestFormForCes(sv, ces).bonus * 1000 + sv.cost,
      servant: sv,
    }));
    const kp = knapsack(scored, maxFreeCost, freeCount);
    const picked = kp.chosen.map((x) => x.servant);
    if (picked.length >= freeCount) return picked;
    const have = new Set(picked.map((x) => x.name));
    const rest = pool
      .filter((x) => !have.has(x.name))
      .sort((a, b) => a.cost - b.cost)
      .slice(0, freeCount - picked.length);
    return [...picked, ...rest];
  };
  const lockedPctOf = (r: OptimizeResult) =>
    r.slots.slice(0, locked.length).reduce((a, s) => a + s.partyBonus, 0);
  const options: (CeItem | null)[] = input.includeSupport ? [null, ...input.supportOptions] : [null];
  let best: OptimizeResult | null = null;
  for (const sup of options) {
    const sup2 = bestSupportOption(input.supportOptions2, locked, sup?.key ?? null);
    const sets = selectCesExact(input, locked, enumBudget, paidCap, freeCap, sup, sup2, 1, locked);
    for (const set of sets) {
      const paidCost = set.reduce((a, c) => a + c.cost, 0); // 免费位 cost 已置 0
      const maxFreeCost = input.costLimit - lockedCost - paidCost;
      if (maxFreeCost < cheapestCost) continue; // 剩余预算装不下整队
      const party = [...locked, ...fill(partyCesOf(set, sup, sup2), maxFreeCost)];
      const r = buildResult(input, sup, sup2, party, set);
      if (!r.feasible) continue;
      const lp = lockedPctOf(r);
      const blp = best ? lockedPctOf(best) : -1;
      const better =
        !best ||
        lp > blp ||
        (lp === blp && r.totalPct > best.totalPct) ||
        (lp === blp && r.totalPct === best.totalPct && r.totalCost > best.totalCost);
      if (better) best = r;
    }
  }
  return best;
}

/** 智能方案(首选)的自由从者 cost 权重 κ: 加成第一, 同加成尽量上高星 */
const SMART_K = 1;

// ---------------------------------------------------------------------------
// 多起点: 交替法对初始队伍敏感, 从多个确定性种子出发收敛取全局最优
// ---------------------------------------------------------------------------

/** 确定性 PRNG (随机种子固定, 保证结果可复现/可分享) */
function mulberry32(a: number): () => number {
  return () => {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** cost 降序 (同 cost 高稀有度优先) */
function byCostDesc(a: ServantInfo, b: ServantInfo): number {
  return b.cost - a.cost || b.rarity - a.rarity;
}

/**
 * 构建多起点初始种子 (自由从者集合, 每个长度 = freeCount):
 * - 最便宜: 等价于原单起点 (保证多起点结果不倒退)
 * - 最高星: cost 降序
 * - 特性定向: 秩序善/秩序女性/星或恶/灵衣/兽科, 各自 cost 降序
 * - 职阶定向: 七职阶各自 cost 降序
 * - 随机: 固定种子抽样 (多样性兜底)
 * 特性/职阶种子匹配不足 freeCount 人时跳过。
 */
function buildSeeds(pool: ServantInfo[], freeCount: number): ServantInfo[][] {
  const seeds: ServantInfo[][] = [];
  const push = (arr: ServantInfo[]) => {
    const uniq = [...new Map(arr.map((s) => [s.name, s])).values()];
    if (uniq.length >= freeCount) seeds.push(uniq.slice(0, freeCount));
  };
  const top = (list: ServantInfo[]) => [...list].sort(byCostDesc);
  const cheapest = [...pool].sort((a, b) => a.cost - b.cost);

  push(cheapest); // 默认起点 (单起点行为)
  push(top(pool)); // 最高星
  for (const ts of [["秩序·善"], ["秩序的女性"], ["星", "恶"], ["持有灵衣之人"], ["兽科从者"]]) {
    push(top(pool.filter((s) => ts.some((t) => servantMatchesAnyForm(s, t)))));
  }
  for (const cls of ["Saber", "Archer", "Lancer", "Rider", "Caster", "Assassin", "Berserker"]) {
    push(top(pool.filter((s) => s.className === cls)));
  }
  const rng = mulberry32(20240511);
  for (let i = 0; i < 6; i++) {
    push([...pool].sort(() => rng() - 0.5));
  }

  const seen = new Set<string>();
  const key = (p: ServantInfo[]) => p.map((s) => s.name).sort().join("|");
  return seeds.filter((p) => (seen.has(key(p)) ? false : (seen.add(key(p)), true)));
}

/**
 * 多起点优化: 每个种子 × 每种助战礼装选项做交替收敛, 返回全局最优。
 * 含默认「最便宜」种子, 因此结果不差于单起点 (optimizeTopN)。
 * 返回 null 表示无可行解 (由调用方回退到单起点以保留错误信息)。
 */
export function optimizeMultiStart(input: OptimizeInput): OptimizeResult | null {
  const freeCount = input.ownSlots - input.lockedServants.length;
  const pool = input.freePool.filter((s) => !s.maxBond);
  if (pool.length < freeCount) return null;
  const seeds = buildSeeds(pool, freeCount);
  const allOptions: (CeItem | null)[] = input.includeSupport
    ? [null, ...input.supportOptions]
    : [null];
  let best: OptimizeResult | null = null;
  for (const seed of seeds) {
    for (const opt of allOptions) {
      const r = runAlternation(input, opt, seed, 1)[0];
      if (!r?.feasible) continue;
      if (
        !best ||
        r.totalPct > best.totalPct ||
        (r.totalPct === best.totalPct && r.totalCost > best.totalCost)
      ) {
        best = r;
      }
    }
  }
  return best;
}

/**
 * 方案列表 (全部展示, 由前端折叠后排):
 *   候选1: 加成最优 (κ=0, 纯加成)
 *   候选2: 智能方案 (κ=1, 加成第一 + κ×cost 尽量上高星) —— 通常榜首
 * useMultiStart=false 时退化为单起点快速模式 (深度搜索开关关闭)。
 * 签名去重后按 (加成降序, 同加成 cost 降序) 排序。
 */
export function optimizePlans(input: OptimizeInput, useMultiStart = true): OptimizeResult[] {
  const candidates: OptimizeResult[] = [];

  const pushUnique = (r: OptimizeResult | undefined, mark?: (x: OptimizeResult) => void) => {
    if (!r?.feasible) return;
    if (candidates.some((x) => resultSignature(x) === resultSignature(r))) return;
    mark?.(r);
    candidates.push(r);
  };

  const smart = { ...input, servantCostWeight: SMART_K };
  const pureR = useMultiStart
    ? optimizeMultiStart({ ...input, servantCostWeight: 0 }) ?? optimizeTopN(input, 1)[0]
    : optimizeTopN(input, 1)[0]; // 加成最佳 (κ=0)
  const smartR = useMultiStart
    ? optimizeMultiStart(smart) ?? optimizeTopN(smart, 1)[0]
    : optimizeTopN(smart, 1)[0]; // 智能方案 (κ=1)
  pushUnique(pureR);
  pushUnique(smartR);
  // 锁定加成最佳 (仅当有锁定时出现; 目标=锁定从者加成最高)
  let lockedR: OptimizeResult | undefined;
  pushUnique(optimizeLockedBest(input) ?? undefined, (x) => {
    x.isLockedMax = true;
    lockedR = x;
  });

  candidates.sort((a, b) => b.totalPct - a.totalPct || b.totalCost - a.totalCost);

  // 加成最佳若加成不超过智能方案则隐藏 (仅当两者都实际存在时才移除;
  // 签名相同被去重时, 保留的那一个即代表两者, 不删)
  if (
    pureR?.feasible &&
    smartR?.feasible &&
    pureR.totalPct <= smartR.totalPct &&
    candidates.includes(pureR) &&
    candidates.includes(smartR) &&
    pureR !== smartR
  ) {
    candidates.splice(candidates.indexOf(pureR), 1);
  }
  // 锁定加成最佳默认排第 2 行 (紧随智能方案)
  if (lockedR) {
    const idx = candidates.indexOf(lockedR);
    if (idx !== -1) {
      candidates.splice(idx, 1);
      candidates.splice(1, 0, lockedR);
    }
  }
  return candidates;
}

export function optimize(input: OptimizeInput): OptimizeResult {
  const top = optimizeTopN(input, 1);
  if (top.length > 0) return top[0];
  // 全不可行: 返回第一个(无助战)的错误信息
  const r = optimizeWithSupportTopK(input, null, 1);
  return r[0] ?? infeasible("无法组队", input);
}
