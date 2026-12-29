import { describe, expect, it } from "vitest";
import {
  buildConfig,
  parseConfig,
  parseSlotIndex,
  parseSlotStore,
  type ConfigInput,
} from "./config";

function baseInput(): ConfigInput {
  const allTitles = new Set(["吉尔伽美什", "阿尔托莉雅", "玛修", "卫宫", "玉藻前"]);
  return {
    settings: {
      costLimit: 113,
      ownSlots: 6,
      maxCes: 5,
      grandServants: 0,
      includeSupport: true,
      supportMode: "auto",
      supportMode2: "none",
      autoPickFree: true,
      autoCalc: true,
      deepSearch: true,
      classFilter: ["Berserker"],
      traitFilter: ["混沌且七骑士"],
      rarityFilter: [1, 2, 3, 4, 5],
      hideUnchecked: false,
      ceSort: "cost",
    },
    ownedCes: new Map([
      ["2509", true],
      ["2052", false],
    ]),
    ownedSv: new Set(["吉尔伽美什", "阿尔托莉雅", "玛修"]),
    allTitles,
    locked: ["玛修"],
    costumeOffTitles: ["玉藻前"],
  };
}

describe("配置持久化", () => {
  it("build -> parse 往返一致", () => {
    const input = baseInput();
    const cfg = buildConfig(input);
    expect(cfg.v).toBe(2);
    const parsed = parseConfig(JSON.stringify(cfg), new Set(["2509", "2052"]), input.allTitles)!;

    expect(parsed.settings.costLimit).toBe(113);
    expect(parsed.settings.supportMode).toBe("auto");
    expect(parsed.settings.classFilter).toEqual(["Berserker"]);
    expect(parsed.settings.traitFilter).toEqual(["混沌且七骑士"]);
    expect(parsed.settings.hideUnchecked).toBe(false);
    expect(parsed.settings.ceSort).toBe("cost");
    expect(parsed.ownedCeIds.get("2509")).toBe(true);
    expect(parsed.ownedCeIds.get("2052")).toBe(false);
    expect(parsed.ownedSv).toEqual(new Set(["吉尔伽美什", "阿尔托莉雅", "玛修"]));
    expect(parsed.locked).toEqual(["玛修"]);
    expect(parsed.costumesOff).toEqual(["玉藻前"]);
  });

  it("从者只存较小一侧 (unowned)", () => {
    const input = baseInput();
    input.ownedSv = new Set(["吉尔伽美什", "阿尔托莉雅", "玛修", "卫宫"]); // 持有 4 名 -> 存 unowned(1名)
    const cfg = buildConfig(input);
    expect(cfg.svMode).toBe("unowned");
    const parsed = parseConfig(JSON.stringify(cfg), new Set(), input.allTitles)!;
    expect(parsed.ownedSv).toEqual(new Set(["吉尔伽美什", "阿尔托莉雅", "玛修", "卫宫"]));
  });

  it("锁定/灵衣反选的从者不受持有强制", () => {
    // 只有锁定强制视为持有; 灵衣反选不影响持有
    const input = baseInput();
    input.ownedSv = new Set(["阿尔托莉雅"]);
    const parsed = parseConfig(JSON.stringify(buildConfig(input)), new Set(), input.allTitles)!;
    expect(parsed.ownedSv.has("玛修")).toBe(true); // locked
    expect(parsed.ownedSv.has("玉藻前")).toBe(false); // costumeOff 不影响
  });

  it("满羁绊标记往返持久化, 旧配置缺字段时默认为空", () => {
    const input = baseInput();
    input.maxBondSv = ["吉尔伽美什", "玛修", "不存在的从者"];
    const cfg = buildConfig(input);
    expect(cfg.maxBondSv).toEqual(["吉尔伽美什", "玛修"]);
    const parsed = parseConfig(JSON.stringify(cfg), new Set(["2509", "2052"]), input.allTitles)!;
    expect(parsed.maxBondSv).toEqual(["吉尔伽美什", "玛修"]);

    const old = JSON.parse(JSON.stringify(cfg)) as typeof cfg;
    delete old.maxBondSv;
    const oldParsed = parseConfig(JSON.stringify(old), new Set(["2509", "2052"]), input.allTitles)!;
    expect(oldParsed.maxBondSv).toEqual([]);
  });

  it("容错: 不存在的礼装/从者被跳过, 非法 JSON 返回 null", () => {
    const input = baseInput();
    const cfg = buildConfig(input);
    const parsed = parseConfig(
      JSON.stringify({
        ...cfg,
        ownedCes: [["不存在的id", true]],
        svList: ["不存在的人"],
      }),
      new Set(["2509", "2052"]),
      input.allTitles,
    )!;
    expect(parsed.ownedCeIds.has("不存在的id")).toBe(false);
    expect([...parsed.ownedSv].some((t) => t.includes("不存在"))).toBe(false);
    expect(parseConfig("not json", new Set(), input.allTitles)).toBeNull();
    expect(parseConfig(JSON.stringify({ v: 99 }), new Set(), input.allTitles)).toBeNull();
  });

  it("设置值钳制", () => {
    const input = baseInput();
    const cfg = JSON.parse(JSON.stringify(buildConfig(input)));
    cfg.settings.costLimit = 99999;
    cfg.settings.ownSlots = 0;
    cfg.settings.rarityFilter = [1, 99, "x", 3];
    const parsed = parseConfig(JSON.stringify(cfg), new Set(), input.allTitles)!;
    expect(parsed.settings.costLimit).toBe(999);
    expect(parsed.settings.ownSlots).toBe(1);
    expect(parsed.settings.rarityFilter).toEqual([1, 3]);

    cfg.settings.ownSlots = 99;
    cfg.settings.maxCes = 99;
    cfg.settings.grandServants = 99;
    const high = parseConfig(JSON.stringify(cfg), new Set(), input.allTitles)!;
    expect(high.settings.ownSlots).toBe(6);
    expect(high.settings.maxCes).toBe(18);
    expect(high.settings.grandServants).toBe(6);
  });

  it("缺字段时取默认: 筛选空/稀有度全选", () => {
    const input = baseInput();
    const cfg = JSON.parse(JSON.stringify(buildConfig(input)));
    delete cfg.settings.classFilter;
    delete cfg.settings.traitFilter;
    delete cfg.settings.rarityFilter;
    delete cfg.settings.ceSort;
    delete cfg.settings.autoCalc;
    delete cfg.settings.grandServants;
    delete cfg.settings.hideUnchecked;
    const parsed = parseConfig(JSON.stringify(cfg), new Set(), input.allTitles)!;
    expect(parsed.settings.autoCalc).toBe(true);
    expect(parsed.settings.maxCes).toBe(5);
    expect(parsed.settings.grandServants).toBe(0);
    expect(parsed.settings.hideUnchecked).toBe(false);
    expect(parsed.settings.classFilter).toEqual([]);
    expect(parsed.settings.traitFilter).toEqual([]);
    expect(parsed.settings.rarityFilter).toEqual([1, 2, 3, 4, 5]);
    expect(parsed.settings.ceSort).toBe("bonus");
  });

  it("礼装排序方式: 非法值回退 bonus", () => {
    const input = baseInput();
    const cfg = JSON.parse(JSON.stringify(buildConfig(input)));
    cfg.settings.ceSort = "whatever";
    const parsed = parseConfig(JSON.stringify(cfg), new Set(), input.allTitles)!;
    expect(parsed.settings.ceSort).toBe("bonus");
  });

  it("兼容 v0.1 风格旧配置: 缺失的新设置字段用默认值补齐", () => {
    const legacy = {
      v: 2,
      settings: {
        costLimit: 113,
        ownSlots: 5,
        maxCes: 5,
        includeSupport: true,
        supportMode: "auto",
        supportMode2: "none",
        autoPickFree: true,
        ceOnly5: true,
        classFilter: [],
        traitFilter: [],
        rarityFilter: [1, 2, 3, 4, 5],
      },
      ownedCes: [["2509", true]],
      svMode: "owned",
      svList: ["吉尔伽美什"],
      locked: ["玛修"],
      costumesOff: [],
    };
    const parsed = parseConfig(
      JSON.stringify(legacy),
      new Set(["2509"]),
      new Set(["吉尔伽美什", "玛修"]),
    )!;
    expect(parsed).not.toBeNull();
    expect(parsed.settings.costLimit).toBe(113);
    expect(parsed.settings.autoCalc).toBe(true);
    expect(parsed.settings.deepSearch).toBe(true);
    expect(parsed.settings.grandServants).toBe(0);
    expect(parsed.settings.hideUnchecked).toBe(false);
    expect(parsed.settings.ceSort).toBe("bonus");
    expect(parsed.maxBondSv).toEqual([]);
    expect(parsed.ownedSv).toEqual(new Set(["吉尔伽美什", "玛修"]));
  });

  it("配队预设只保存锁定与职阶筛选, 并可往返; 无配队字段的旧配置自动补配队 1", () => {
    const input = baseInput();
    input.settings = { ...input.settings, classFilter: ["Assassin"] };
    input.teamPresets = [
      { id: "t1", name: "杀阶队", locked: ["玛修"], classFilter: ["Assassin"] },
      { id: "t2", name: "空队", locked: [], classFilter: [] },
    ];
    input.activeTeamId = "t1";
    const cfg = buildConfig(input);
    expect(cfg.teamPresets).toEqual(input.teamPresets);
    expect(cfg.activeTeamId).toBe("t1");

    const parsed = parseConfig(
      JSON.stringify(cfg),
      new Set(["2509", "2052"]),
      input.allTitles,
    )!;
    expect(parsed.teamPresets).toEqual(input.teamPresets);
    expect(parsed.activeTeamId).toBe("t1");

    const legacy = JSON.parse(JSON.stringify(cfg));
    delete legacy.teamPresets;
    delete legacy.activeTeamId;
    const legacyParsed = parseConfig(
      JSON.stringify(legacy),
      new Set(["2509", "2052"]),
      input.allTitles,
    )!;
    expect(legacyParsed.teamPresets).toHaveLength(1);
    expect(legacyParsed.teamPresets[0].name).toBe("配队 1");
    expect(legacyParsed.teamPresets[0].locked).toEqual(["玛修"]);
    expect(legacyParsed.teamPresets[0].classFilter).toEqual(["Assassin"]);
    expect(legacyParsed.activeTeamId).toBe(legacyParsed.teamPresets[0].id);
  });
});

describe("多账号配置槽存储", () => {
  it("多槽 + activeId 往返一致", () => {
    const a = buildConfig(baseInput());
    const bInput = baseInput();
    bInput.settings = { ...bInput.settings, costLimit: 100 };
    const b = buildConfig(bInput);
    const raw = JSON.stringify({
      v: 1,
      activeId: "slot-b",
      slots: [
        { id: "slot-a", name: "主账号", config: a },
        { id: "slot-b", name: "小号", config: b },
      ],
    });
    const parsed = parseSlotStore(raw)!;
    expect(parsed.v).toBe(1);
    expect(parsed.activeId).toBe("slot-b");
    expect(parsed.slots.map((s) => s.name)).toEqual(["主账号", "小号"]);
    expect(parsed.slots[1].config.settings.costLimit).toBe(100);
    expect(parsed.slots[0].config.ownedCes).toEqual(a.ownedCes);
  });

  it("容错: 跳过无效槽 / 重复 id 补后缀 / activeId 回退首个 / 名称清洗", () => {
    const cfg = buildConfig(baseInput());
    const parsed = parseSlotStore(
      JSON.stringify({
        v: 1,
        activeId: "missing",
        slots: [
          { id: "x", name: "  A  ", config: cfg },
          { id: "x", name: "B", config: cfg },
          { id: "bad-config", name: "C", config: { v: 3 } },
          { id: "", name: "no id", config: cfg },
          { id: "long", name: "n".repeat(80), config: cfg },
          { id: "blank", name: "   ", config: cfg },
        ],
      }),
    )!;
    expect(parsed.slots.map((s) => s.id)).toEqual(["x", "x-2", "long", "blank"]);
    expect(parsed.slots[0].name).toBe("A");
    expect(parsed.slots[2].name.length).toBe(40);
    expect(parsed.slots[3].name).toBe("未命名账号");
    expect(parsed.activeId).toBe("x");
  });

  it("非法存储返回 null", () => {
    expect(parseSlotStore("not json")).toBeNull();
    expect(parseSlotStore(JSON.stringify({ v: 2, activeId: "", slots: [] }))).toBeNull();
    expect(parseSlotStore(JSON.stringify({ v: 1, activeId: "", slots: [] }))).toBeNull();
    expect(parseSlotStore(JSON.stringify({ v: 1, activeId: "" }))).toBeNull();
  });

  it("旧版单账号配置仍是合法 v2, 可迁移进配置槽", () => {
    const legacy = JSON.parse(JSON.stringify(buildConfig(baseInput())));
    const slots = parseSlotStore(
      JSON.stringify({
        v: 1,
        activeId: "slot-1",
        slots: [{ id: "slot-1", name: "账号 1", config: legacy }],
      }),
    )!;
    expect(slots.slots).toHaveLength(1);
    expect(slots.slots[0].config.v).toBe(2);
    expect(slots.slots[0].config.settings.costLimit).toBe(113);
  });
});

describe("配置槽索引 (v2 分槽存储)", () => {
  it("解析并清洗: 跳过空/重复 id, 名称截断, activeId 回退首个", () => {
    const parsed = parseSlotIndex(
      JSON.stringify({
        v: 2,
        activeId: "missing",
        slots: [
          { id: "a", name: " 主账号 " },
          { id: "a", name: "duplicate" },
          { id: "", name: "empty" },
          { id: "b", name: "n".repeat(80) },
          { id: "c", name: "" },
          { id: "d" },
        ],
      }),
    )!;
    expect(parsed.v).toBe(2);
    expect(parsed.activeId).toBe("a");
    expect(parsed.slots.map((s) => s.id)).toEqual(["a", "b", "c", "d"]);
    expect(parsed.slots[0].name).toBe("主账号");
    expect(parsed.slots[1].name.length).toBe(40);
    expect(parsed.slots[2].name).toBe("未命名账号");
    expect(parsed.slots[3].name).toBe("未命名账号");
  });

  it("保留有效 activeId 并忽略非 v2 数据", () => {
    const parsed = parseSlotIndex(
      JSON.stringify({ v: 2, activeId: "b", slots: [{ id: "a", name: "A" }, { id: "b", name: "B" }] }),
    )!;
    expect(parsed.activeId).toBe("b");
    expect(parseSlotIndex("not json")).toBeNull();
    expect(parseSlotIndex(JSON.stringify({ v: 1, slots: [] }))).toBeNull();
    expect(parseSlotIndex(JSON.stringify({ v: 2, slots: [] }))).toBeNull();
  });
});
