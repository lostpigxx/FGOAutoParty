import { describe, expect, it } from "vitest";
import {
  knapsack,
  knapsackTopK,
  optimize,
  optimizeLockedBest,
  optimizePlans,
  optimizeTopN,
  type CeItem,
  type OptimizeInput,
} from "./optimizer";
import {
  bestFormForCes,
  matchCount,
  matchCountAnyForm,
  servantMatchesTrait,
  servantPassesFilters,
  type ServantInfo,
} from "./data";

function svInfo(name: string, over: Partial<ServantInfo> = {}): ServantInfo {
  return {
    name,
    cost: 3,
    rarity: 3,
    attr1: "",
    attr2: "",
    gender: "",
    subAttr: "",
    className: "",
    traits: [],
    extraTraits: [],
    ...over,
  };
}

function ce(over: Partial<CeItem> & { key: string; name: string; cost: number; bonus: number }): CeItem {
  return {
    id: over.key,
    isMlb: false,
    scope: "self",
    traits: [],
    label: `${over.name}+${over.bonus}%`,
    ...over,
  };
}

function baseInput(over: Partial<OptimizeInput> = {}): OptimizeInput {
  return {
    costLimit: 113,
    ownSlots: 6,
    maxCes: 6,
    includeSupport: false,
    supportOptions: [],
    supportOptions2: [],
    ceItems: [],
    lockedServants: [],
    freePool: [],
    autoPickFree: false,
    ...over,
  };
}

describe("特性匹配", () => {
  const gil = svInfo("吉尔伽美什", { attr1: "混沌", attr2: "善", className: "Archer" });
  const art = svInfo("阿尔托莉雅", { attr1: "秩序", attr2: "善", gender: "女性", className: "Saber" });
  const emiya = svInfo("卫宫", { traits: ["FSN从者"] });
  const beast = svInfo("玉藻前", { traits: ["兽科"] });

  it("混沌且七骑士: 混沌属性 + 七骑士职阶", () => {
    expect(servantMatchesTrait(gil, "混沌且七骑士")).toBe(true);
    expect(servantMatchesTrait(art, "混沌且七骑士")).toBe(false);
  });
  it("特例: Pretender 所罗门也算混沌且七骑士 (仅混沌属性)", () => {
    const solomon = svInfo("所罗门(Pretender)", {
      attr1: "混沌",
      attr2: "恶",
      className: "Pretender",
    });
    const otherPretender = svInfo("其他Pretender", { attr1: "混沌", className: "Pretender" });
    const nonChaosSolomon = svInfo("所罗门(Pretender)", { attr1: "秩序", className: "Pretender" });
    expect(servantMatchesTrait(solomon, "混沌且七骑士")).toBe(true);
    expect(servantMatchesTrait(otherPretender, "混沌且七骑士")).toBe(false);
    expect(servantMatchesTrait(nonChaosSolomon, "混沌且七骑士")).toBe(false);
    expect(
      servantPassesFilters(solomon, {
        rarity: new Set(),
        classes: new Set(),
        traits: new Set(["混沌且七骑士"]),
      }),
    ).toBe(true);
  });
  it("秩序·善 / 秩序的女性", () => {
    expect(servantMatchesTrait(art, "秩序·善")).toBe(true);
    expect(servantMatchesTrait(art, "秩序的女性")).toBe(true);
    expect(servantMatchesTrait(gil, "秩序·善")).toBe(false);
  });
  it("FSN从者 与 兽科从者 别名", () => {
    expect(servantMatchesTrait(emiya, "Fate/stay night从者")).toBe(true);
    expect(servantMatchesTrait(beast, "兽科从者")).toBe(true);
  });
  it("星 (副属性)", () => {
    const star = svInfo("谜之女主角X", { subAttr: "星" });
    expect(servantMatchesTrait(star, "星")).toBe(true);
  });
  it("手动标记特性 (灵衣)", () => {
    const s = svInfo("尼禄", { extraTraits: ["持有灵衣之人"] });
    expect(servantMatchesTrait(s, "持有灵衣之人")).toBe(true);
  });
});

describe("满羁绊从者", () => {
  it("不计入特性命中数和特性礼装加成", () => {
    const normal = svInfo("混沌A", { attr1: "混沌", className: "Archer" });
    const maxed = svInfo("混沌B", { attr1: "混沌", className: "Saber", maxBond: true });
    const chaosCe = ce({
      key: "chaos",
      name: "混沌且七骑士+20%",
      cost: 9,
      bonus: 20,
      scope: "party",
      traits: ["混沌且七骑士"],
    });
    expect(matchCountAnyForm([normal, maxed], ["混沌且七骑士"])).toBe(1);
    expect(matchCountAnyForm([normal, maxed], [])).toBe(1);
    expect(matchCount([normal, maxed], [])).toBe(1);
    expect(bestFormForCes(maxed, [chaosCe]).bonus).toBe(0);
  });

  it("满羁绊锁定从者仍占位计 Cost, 但不计加成/特性命中", () => {
    const maxed = svInfo("满羁绊锁", {
      cost: 16,
      attr1: "混沌",
      className: "Saber",
      maxBond: true,
    });
    const normal = svInfo("可用从者", { cost: 3, attr1: "混沌", className: "Saber" });
    const other = svInfo("其他从者", { cost: 3, className: "Caster" });
    const r = optimize(
      baseInput({
        ownSlots: 2,
        maxCes: 1,
        costLimit: 60,
        lockedServants: [maxed],
        freePool: [normal, other],
        autoPickFree: true,
        ceItems: [
          ce({
            key: "chaos",
            name: "混沌且七骑士+20%",
            cost: 6,
            bonus: 20,
            scope: "party",
            traits: ["混沌且七骑士"],
          }),
        ],
      }),
    );
    expect(r.feasible).toBe(true);
    expect(r.servantCost).toBe(19);
    expect(r.slots[0].servant!.name).toBe("满羁绊锁");
    expect(r.slots[0].partyBonus).toBe(0);
    expect(r.slots[1].servant!.name).toBe("可用从者");
    expect(r.totalPct).toBe(20); // 只有普通从者吃到 20%
    expect(r.grandTotalPct).toBe(120); // 100 基础只算 1 名可用从者
  });

  it("未锁定的满羁绊从者从自由池剔除", () => {
    const maxed = svInfo("满羁绊候选", { cost: 3, maxBond: true });
    const normal = svInfo("正常候选", { cost: 16 });
    const r = optimize(
      baseInput({
        ownSlots: 1,
        freePool: [maxed, normal],
        autoPickFree: true,
      }),
    );
    expect(r.feasible).toBe(true);
    expect(r.slots[0].servant!.name).toBe("正常候选");
  });

  it("所有锁定从者满羁绊时, 不生成锁定加成最佳方案", () => {
    const maxed = svInfo("满羁绊锁", { cost: 16, maxBond: true });
    const input = baseInput({
      ownSlots: 2,
      lockedServants: [maxed],
      freePool: [svInfo("普通A", { cost: 3 }), svInfo("普通B", { cost: 3 })],
      autoPickFree: true,
    });
    expect(optimizeLockedBest(input)).toBeNull();
    expect(optimizePlans(input).some((r) => r.isLockedMax)).toBe(false);
  });
});

describe("背包算法", () => {
  it("同 cost 剪枝后仍与穷举结果一致", () => {
    const items = Array.from({ length: 16 }, (_, i) => ({
      cost: [9, 12, 15][i % 3],
      value: ((i * 37) % 53) + 1,
      name: `I${i}`,
    }));
    const budget = 30;
    const maxCount = 3;
    let bruteBest = 0;
    for (let mask = 0; mask < (1 << items.length); mask++) {
      let count = 0;
      let cost = 0;
      let value = 0;
      for (let i = 0; i < items.length; i++) {
        if ((mask >> i) & 1) {
          count++;
          cost += items[i].cost;
          value += items[i].value;
        }
      }
      if (count <= maxCount && cost <= budget && value > bruteBest) bruteBest = value;
    }
    const r = knapsack(items, budget, maxCount);
    expect(r.totalValue).toBe(bruteBest);
  });

  it("相同 cost 不同 value 的 item 不会重复选取 (状态覆盖回归)", () => {
    const items = [
      { cost: 9, value: 20, name: "A" },
      { cost: 9, value: 100, name: "B" },
    ];
    const r = knapsack(items, 39, 6);
    expect(r.chosen.map((x) => x.name).sort()).toEqual(["A", "B"]);
    expect(r.totalValue).toBe(120);
  });

  it("满破与未满破副本是独立 item", () => {
    const items = [
      { cost: 9, value: 100, name: "mlb" },
      { cost: 12, value: 40, name: "normal" },
    ];
    const r = knapsack(items, 21, 6);
    expect(r.chosen.length).toBe(2);
  });

  it("Top-K 背包: 返回 K 个互不相同的组合", () => {
    const items = [
      { cost: 9, value: 100, name: "B" },
      { cost: 9, value: 20, name: "A" },
      { cost: 12, value: 40, name: "C" },
      { cost: 6, value: 15, name: "D" },
    ];
    const top = knapsackTopK(items, 30, 6, 3);
    expect(top.length).toBe(3);
    const sigs = new Set(top.map((t) => t.chosenIndices.join(",")));
    expect(sigs.size).toBe(3);
    for (let i = 1; i < top.length; i++) {
      expect(top[i].totalValue).toBeLessThanOrEqual(top[i - 1].totalValue);
    }
    expect(top[0].totalValue).toBe(160); // A + B + C (cost 9+9+12=30)
  });

  it("Top-N 优化: 去重、降序、top1 等于 optimize()", () => {
    const pool = [
      svInfo("混沌A", { attr1: "混沌", className: "Saber", cost: 16 }),
      svInfo("混沌B", { attr1: "混沌", className: "Archer", cost: 16 }),
      svInfo("秩序C", { attr1: "秩序", className: "Caster", cost: 3 }),
      svInfo("秩序D", { attr1: "秩序", className: "Rider", cost: 3 }),
      svInfo("秩序E", { attr1: "秩序", className: "Lancer", cost: 3 }),
      svInfo("秩序F", { attr1: "秩序", className: "Berserker", cost: 3 }),
    ];
    const input = baseInput({
      costLimit: 80,
      freePool: pool,
      autoPickFree: true,
      includeSupport: true,
      supportOptions: [
        ce({ key: "tea", name: "午茶+15%", cost: 9, bonus: 15, scope: "party", traits: [] }),
      ],
      ceItems: [
        ce({ key: "c1", name: "混沌+20%", cost: 9, bonus: 20, scope: "party", traits: ["混沌且七骑士"], isMlb: true }),
        ce({ key: "c2", name: "秩序善+20%", cost: 9, bonus: 20, scope: "party", traits: ["秩序·善"], isMlb: true }),
      ],
    });
    const top = optimizeTopN(input, 3);
    expect(top.length).toBeGreaterThanOrEqual(1);
    expect(top.length).toBeLessThanOrEqual(3);
    for (let i = 1; i < top.length; i++) {
      expect(top[i].grandTotalPct).toBeLessThanOrEqual(top[i - 1].grandTotalPct);
    }
    expect(top[0].grandTotalPct).toBe(optimize(input).grandTotalPct);
    // 去重: 方案签名互不相同
    const sigs = new Set(top.map((r) => r.chosenCe.map((c) => c.key).sort().join("|") + "§" + (r.supportCe?.key ?? "")));
    expect(sigs.size).toBe(top.length);
  });
});

describe("从者视图筛选 (约束结果)", () => {
  it("职阶多选 = 任一符合", () => {
    const f = {
      rarity: new Set<number>(),
      classes: new Set(["Saber", "Archer"]),
      traits: new Set<string>(),
    };
    expect(servantPassesFilters(svInfo("A", { className: "Saber" }), f)).toBe(true);
    expect(servantPassesFilters(svInfo("B", { className: "Archer" }), f)).toBe(true);
    expect(servantPassesFilters(svInfo("C", { className: "Caster" }), f)).toBe(false);
  });

  it("特性多选 = 需同时满足", () => {
    const f = {
      rarity: new Set<number>(),
      classes: new Set<string>(),
      traits: new Set(["秩序·善", "秩序的女性"]),
    };
    // 阿尔托莉雅(秩序·善, 女性): 两个特性都满足
    const art = svInfo("阿尔托莉雅", { attr1: "秩序", attr2: "善", gender: "女性", className: "Saber" });
    expect(servantPassesFilters(art, f)).toBe(true);
    // 秩序·善 男性: 只满足一个
    expect(servantPassesFilters(svInfo("秩序男", { attr1: "秩序", attr2: "善", gender: "男性", className: "Saber" }), f)).toBe(false);
    // 混沌·善(吉尔伽美什): 不是秩序·善
    expect(servantPassesFilters(svInfo("吉尔伽美什", { attr1: "混沌", attr2: "善", className: "Archer" }), f)).toBe(false);
  });

  it("稀有度约束 (空 = 不限)", () => {
    const f5 = { rarity: new Set([5]), classes: new Set<string>(), traits: new Set<string>() };
    expect(servantPassesFilters(svInfo("A", { rarity: 5 }), f5)).toBe(true);
    expect(servantPassesFilters(svInfo("B", { rarity: 3 }), f5)).toBe(false);
    const fEmpty = { rarity: new Set<number>(), classes: new Set<string>(), traits: new Set<string>() };
    expect(servantPassesFilters(svInfo("B", { rarity: 1 }), fEmpty)).toBe(true);
  });
});

describe("优化器基础", () => {
  it("无礼装: 6 名最低 cost 从者, 总 cost=18", () => {
    const pool = Array.from({ length: 10 }, (_, i) => svInfo(`从者${i}`, { cost: 3 }));
    const r = optimize(baseInput({ freePool: pool }));
    expect(r.feasible).toBe(true);
    expect(r.servantCost).toBe(18);
    expect(r.totalCost).toBe(18);
    expect(r.totalPct).toBe(0);
  });

  it("自身礼装: 只加 1 名从者", () => {
    const pool = Array.from({ length: 6 }, (_, i) => svInfo(`从者${i}`, { cost: 3 }));
    const r = optimize(
      baseInput({
        freePool: pool,
        ceItems: [ce({ key: "a", name: "自身+2%", cost: 9, bonus: 2, scope: "self" })],
      }),
    );
    expect(r.feasible).toBe(true);
    expect(r.selfBonus).toBe(2);
    expect(r.totalPct).toBe(2);
    expect(r.totalCost).toBe(18 + 9);
  });

  it("无条件全体礼装: 加成 ×6", () => {
    const pool = Array.from({ length: 6 }, (_, i) => svInfo(`从者${i}`, { cost: 3 }));
    const r = optimize(
      baseInput({
        freePool: pool,
        ceItems: [ce({ key: "b", name: "全体+5%", cost: 9, bonus: 5, scope: "party", traits: [] })],
      }),
    );
    expect(r.totalPct).toBe(30);
  });

  it("特性全体礼装: 只加符合特性的从者", () => {
    const party = [
      svInfo("混沌A", { attr1: "混沌", className: "Saber" }),
      svInfo("混沌B", { attr1: "混沌", className: "Archer" }),
      svInfo("秩序C", { attr1: "秩序", className: "Caster" }),
    ];
    const pool = [
      ...party,
      svInfo("秩序D", { attr1: "秩序", className: "Rider" }),
      svInfo("秩序E", { attr1: "秩序", className: "Lancer" }),
      svInfo("秩序F", { attr1: "秩序", className: "Berserker" }),
    ];
    const r = optimize(
      baseInput({
        freePool: pool,
        ceItems: [ce({ key: "c", name: "混沌且七骑士+20%", cost: 9, bonus: 20, scope: "party", traits: ["混沌且七骑士"], isMlb: true })],
      }),
    );
    // 6 人中 2 人符合 → 40
    expect(r.totalPct).toBe(40);
  });



  it("optimizePlans: 结果按(加成, cost)降序且非空", () => {
    const pool = [
      svInfo("高星A", { cost: 16 }),
      svInfo("低星B", { cost: 3 }),
      svInfo("低星C", { cost: 3 }),
    ];
    const top = optimizePlans(baseInput({ costLimit: 40, ownSlots: 3, freePool: pool }));
    expect(top.length).toBeGreaterThanOrEqual(1);
    for (let i = 1; i < top.length; i++) {
      const a = top[i - 1];
      const b = top[i];
      // (加成降序, 同加成 cost 降序)
      expect(a.totalPct > b.totalPct || (a.totalPct === b.totalPct && a.totalCost >= b.totalCost)).toBe(true);
    }
  });

  it("满配加成(κ=1)同加成时 cost 不低 (实景由集成测试验证排序/压制)", () => {
    const pool = [
      svInfo("高星A", { cost: 16, traits: ["X"] }),
      svInfo("低星X", { cost: 3, traits: ["X"] }),
    ];
    const ceItems = [
      ce({ key: "c", name: "X+30%", cost: 12, bonus: 30, scope: "party", traits: ["X"] }),
    ];
    const input = baseInput({
      costLimit: 70,
      ownSlots: 3,
      lockedServants: [svInfo("锁定1", { cost: 16 }), svInfo("锁定2", { cost: 16 })],
      freePool: pool,
      ceItems,
      autoPickFree: true,
    });
    const top = optimizePlans(input);
    expect(top.length).toBeGreaterThanOrEqual(1);
    // 任意同加成的两方案, cost 高者在前 (排序已保证)
    for (let i = 1; i < top.length; i++) {
      const a = top[i - 1];
      const b = top[i];
      if (a.totalPct === b.totalPct) expect(a.totalCost).toBeGreaterThanOrEqual(b.totalCost);
    }
  });

  it("礼装数上限: maxCes 限制装备张数", () => {
    const pool = Array.from({ length: 6 }, (_, i) => svInfo(`从者${i}`, { cost: 3 }));
    const ceItems = [
      ce({ key: "a", name: "A+5%", cost: 9, bonus: 5, scope: "self" }),
      ce({ key: "b", name: "B+5%", cost: 9, bonus: 5, scope: "self" }),
      ce({ key: "c", name: "C+5%", cost: 9, bonus: 5, scope: "self" }),
    ];
    const r = optimize(baseInput({ costLimit: 60, freePool: pool, ceItems, maxCes: 2 }));
    expect(r.feasible).toBe(true);
    expect(r.chosenCe.length).toBe(2); // 预算充足也只装 2 张
  });

  it("冠位从者数: 每位提供 1 个免费礼装位, 受 maxCes-ownSlots 限制", () => {
    const pool = Array.from({ length: 6 }, (_, i) => svInfo(`从者${i}`, { cost: 3 }));
    const ceItems = Array.from({ length: 12 }, (_, i) =>
      ce({ key: `c${i}`, name: `C${i}+5%`, cost: 12, bonus: 5, scope: "self" }),
    );
    const input = (grandServants: number) =>
      baseInput({
        costLimit: 90,
        ownSlots: 6,
        maxCes: 10,
        grandServants,
        freePool: pool,
        ceItems,
      });
    const two = optimize(input(2));
    expect(two.feasible).toBe(true);
    expect(two.chosenCe.length).toBe(8); // 6 付费 + 2 免费
    expect(two.chosenCe.filter((c) => c.cost === 0).length).toBe(2);
    expect(two.totalCost).toBe(90); // 6 从者×3 + 6 付费礼装×12

    const four = optimize(input(4));
    expect(four.chosenCe.length).toBe(10); // 6 付费 + 4 免费
    expect(four.chosenCe.filter((c) => c.cost === 0).length).toBe(4);
    expect(four.totalCost).toBe(90);

    expect(optimize(input(0)).chosenCe.length).toBe(6); // 0 冠位 → 没有免费位
    // 冠位从者数再高, 免费位也不会超过 maxCes - ownSlots (10 - 6 = 4)
    const capped = optimize(input(5));
    expect(capped.chosenCe.length).toBe(10);
    expect(capped.chosenCe.filter((c) => c.cost === 0).length).toBe(4);
  });


  it("冠位助战位: 双助战叠加生效", () => {
    const pool = Array.from({ length: 6 }, (_, i) => svInfo(`从者${i}`, { cost: 3 }));
    const tea = ce({ key: "tea", name: "助战+15%", cost: 9, bonus: 15, scope: "party", traits: [] });
    const lunch = ce({ key: "lunch", name: "助战+10%", cost: 12, bonus: 10, scope: "party", traits: [] });
    const r = optimize(
      baseInput({
        includeSupport: true,
        supportOptions: [tea],
        supportOptions2: [lunch],
        freePool: pool,
      }),
    );
    expect(r.feasible).toBe(true);
    expect(r.supportCe?.key).toBe("tea");
    expect(r.supportCe2?.key).toBe("lunch");
    expect(r.totalPct).toBe(6 * 15 + 6 * 10); // 双助战都计入全队
  });

  it("好友助战不计入 Cost (回归)", () => {
    const pool = Array.from({ length: 6 }, (_, i) => svInfo(`从者${i}`, { cost: 3 }));
    const tea = ce({ key: "tea", name: "午茶+15%", cost: 9, bonus: 15, scope: "party", traits: [] });
    const r = optimize(
      baseInput({
        costLimit: 30, // 只够 6 名从者(18) + 少量自己礼装
        includeSupport: true,
        supportOptions: [tea], // 助战礼装 cost 9 (不应计入)
        freePool: pool,
      }),
    );
    expect(r.feasible).toBe(true);
    expect(r.totalCost).toBe(18); // 自己的 cost 仅 6×3
    expect(r.supportCe?.key).toBe("tea");
    expect(r.totalPct).toBe(90);
  });

  it("cost 不足时报错", () => {
    const r = optimize(
      baseInput({
        costLimit: 10,
        freePool: Array.from({ length: 6 }, (_, i) => svInfo(`从者${i}`, { cost: 3 })),
      }),
    );
    expect(r.feasible).toBe(false);
  });

  it("助战位: 满破午茶时光 +15% 全队", () => {
    const pool = Array.from({ length: 6 }, (_, i) => svInfo(`从者${i}`, { cost: 3 }));
    const teaTime = ce({ key: "tea", name: "助战+15%", cost: 9, bonus: 15, scope: "party", traits: [] });
    const r = optimize(
      baseInput({
        includeSupport: true,
        supportOptions: [teaTime],
        freePool: pool,
      }),
    );
    expect(r.feasible).toBe(true);
    expect(r.supportCe?.key).toBe("tea");
    expect(r.totalPct).toBe(90);
  });

  it("自动选从者: 优先选符合特性的从者", () => {
    const pool = [
      svInfo("混沌A", { attr1: "混沌", className: "Saber", cost: 16 }),
      svInfo("混沌B", { attr1: "混沌", className: "Archer", cost: 16 }),
      svInfo("秩序C", { attr1: "秩序", className: "Caster", cost: 3 }),
      svInfo("秩序D", { attr1: "秩序", className: "Rider", cost: 3 }),
      svInfo("秩序E", { attr1: "秩序", className: "Lancer", cost: 3 }),
      svInfo("秩序F", { attr1: "秩序", className: "Berserker", cost: 3 }),
    ];
    const r = optimize(
      baseInput({
        costLimit: 60,
        freePool: pool,
        autoPickFree: true,
        ceItems: [ce({ key: "c", name: "混沌且七骑士+20%", cost: 9, bonus: 20, scope: "party", traits: ["混沌且七骑士"], isMlb: true })],
      }),
    );
    expect(r.feasible).toBe(true);
    // 应尽量带上 2 名混沌从者
    const chaotic = r.slots.filter((s) => s.servant!.attr1 === "混沌").length;
    expect(chaotic).toBeGreaterThanOrEqual(1);
  });
});
