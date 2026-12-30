#!/usr/bin/env node
// 生成“游戏 svtId -> 本地数据”映射，供抓包 JSON 导入使用。
// 本地数据来自 Mooncell（没有 svtId），需要借助 Atlas Academy 的公开主数据对齐：
//   - 从者：本地 collectionNo == Atlas collectionNo
//   - 羁绊礼装：本地 jpName == Atlas JP 名称（回退中文名），再映射到本地礼装 id
// 仅在需要更新映射时手动运行：npm run map
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ATLAS = "https://api.atlasacademy.io/export";

const norm = (s) =>
  String(s ?? "")
    .normalize("NFKC")
    .replace(/[\s\u3000]+/g, "");

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.json();
}

function readJson(file) {
  return JSON.parse(readFileSync(path.join(ROOT, file), "utf8"));
}

function push(map, key, value) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function assertUnique(map, file) {
  const out = new Map();
  for (const [key, value] of map) {
    if (typeof key !== "string" || !key) throw new Error(`${file}: 非法 id ${String(key)}`);
    const prev = out.get(key);
    if (prev !== undefined && prev !== value) {
      throw new Error(`${file}: svtId ${key} 冲突（${prev} / ${value}）`);
    }
    out.set(key, value);
  }
  return out;
}

function sortByNumericKey(map) {
  return Object.fromEntries([...map].sort((a, b) => Number(a[0]) - Number(b[0])));
}

async function main() {
  const [cnServants, jpServants, cnEquips, jpEquips, localServants, localCes] =
    await Promise.all([
      fetchJson(`${ATLAS}/CN/basic_servant.json?lang=cn`),
      fetchJson(`${ATLAS}/JP/basic_servant.json`),
      fetchJson(`${ATLAS}/CN/basic_equip.json?lang=cn`),
      fetchJson(`${ATLAS}/JP/basic_equip.json`),
      readJson("data/servants.json"),
      readJson("data/ces.json"),
    ]);

  // ---- 从者：collectionNo -> svtId ----
  const svtByCollection = new Map(); // collectionNo -> [svtId]
  const cnServantCollections = new Set();
  for (const a of cnServants) {
    push(svtByCollection, a.collectionNo, a.id);
    cnServantCollections.add(a.collectionNo);
  }
  for (const a of jpServants) {
    // 国服尚未实装的从者用日服的 collectionNo 兜底；已收录的以国服为准
    if (!cnServantCollections.has(a.collectionNo)) push(svtByCollection, a.collectionNo, a.id);
  }

  const servants = new Map();
  const unmappedServants = [];
  for (const s of localServants) {
    const ids = svtByCollection.get(s.collectionNo) ?? [];
    if (ids.length === 0) {
      unmappedServants.push(s.title);
      continue;
    }
    for (const id of ids) servants.set(String(id), s.title);
  }

  // ---- 羁绊礼装：jpName（回退中文名）-> svtId ----
  const jpEquipByName = new Map();
  const cnEquipByName = new Map();
  for (const a of jpEquips) push(jpEquipByName, norm(a.name), a.id);
  for (const a of cnEquips) push(cnEquipByName, norm(a.name), a.id);

  const ces = new Map();
  const unmappedCes = [];
  for (const c of localCes) {
    // 计算器只使用 5★ 羁绊礼装
    if (c.rarity !== 5 || !Array.isArray(c.bond) || c.bond.length === 0) continue;
    const ids =
      jpEquipByName.get(norm(c.jpName)) ?? cnEquipByName.get(norm(c.name)) ?? [];
    if (ids.length === 0) {
      unmappedCes.push(`${c.id} ${c.name}`);
      continue;
    }
    for (const id of ids) {
      const prev = ces.get(String(id));
      if (prev !== undefined && prev !== c.id) {
        throw new Error(
          `礼装 svtId ${id} 同时匹配本地 ${prev} 与 ${c.id}（${c.name}），请检查名称`,
        );
      }
      ces.set(String(id), c.id);
    }
  }

  const servantMap = assertUnique(servants, "svt-map.servants");
  const ceMap = assertUnique(ces, "svt-map.ces");
  const payload = {
    version: 1,
    source: "Atlas Academy CN/JP basic_servant + basic_equip",
    servants: sortByNumericKey(servantMap),
    ces: sortByNumericKey(ceMap),
  };
  const text = `${JSON.stringify(payload, null, 2)}\n`;
  writeFileSync(path.join(ROOT, "data/svt-map.json"), text);
  mkdirSync(path.join(ROOT, "public/data"), { recursive: true });
  writeFileSync(path.join(ROOT, "public/data/svt-map.json"), text);

  console.log(
    `已生成 svt-map.json：从者 ${servantMap.size} 条，5★ 羁绊礼装 ${ceMap.size} 条（本地从者 ${localServants.length}，本地 5★ 羁绊礼装 ${localCes.filter((c) => c.rarity === 5 && c.bond?.length).length}）`,
  );
  if (unmappedServants.length) {
    console.warn(`未映射从者 ${unmappedServants.length} 个：${unmappedServants.slice(0, 10).join("、")}…`);
  }
  if (unmappedCes.length) {
    console.warn(`未映射羁绊礼装 ${unmappedCes.length} 张：${unmappedCes.slice(0, 10).join("、")}…`);
  }
  if (unmappedServants.length || unmappedCes.length) process.exitCode = 1;
}

await main();
