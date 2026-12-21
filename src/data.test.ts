// 数据层基础回归: 从者 cost 表 (真实 FGO 数值, 防再次拍脑袋)
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildBondCatalog, ownEquipUsable, servantCostByRarity } from "./data";
import type { Ce } from "./types";

const ces: Ce[] = JSON.parse(readFileSync("public/data/ces.json", "utf-8"));

describe("从者 cost 表 (真实 FGO 数值)", () => {
  it("1★=3 / 2★=4 / 3★=7 / 4★=12 / 5★=16", () => {
    expect([1, 2, 3, 4, 5].map((r) => servantCostByRarity(r))).toEqual([3, 4, 7, 12, 16]);
  });
});

describe("礼装范围: 只考虑 5★ 羁绊礼装", () => {
  it("4★ 英灵逢魔等礼装不可用, 可用礼装全部为 5★", () => {
    const catalog = buildBondCatalog(ces);
    const four = catalog.filter((c) => c.rarity === 4 && c.name.includes("英灵逢魔"));
    expect(four.length).toBeGreaterThan(0);
    expect(four.every((c) => !ownEquipUsable(c))).toBe(true);
    const usable = catalog.filter((c) => ownEquipUsable(c));
    expect(usable.length).toBeGreaterThan(0);
    expect(usable.every((c) => c.rarity === 5)).toBe(true);
  });
});
