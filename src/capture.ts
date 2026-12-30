// 解析 FGO 登录/统计 JSON（toplogin / fgo-stat-exporter 导出），只提取本工具需要的持有信息。
// 支持：已解码的 JSON；国服/台服常见的 URL 编码 base64 响应体。
// 不保留玩家 ID、昵称、好友码、道具等任何其它字段。

export interface SvtIdMap {
  version?: number;
  source?: string;
  /** 从者 svtId -> 本地从者 title */
  servants: Record<string, string>;
  /** 5★ 羁绊礼装 svtId -> 本地礼装 id */
  ces: Record<string, string>;
}

export interface CaptureImportStats {
  /** userSvt + userSvtStorage 中的记录总数 */
  totalRows: number;
  /** 命中从者映射的记录数 */
  servantRows: number;
  ownedServantCount: number;
  /** 命中羁绊礼装映射的记录数（含未满破） */
  ceRows: number;
  /** 去重后、至少有一张 limitCount >= 4 的羁绊礼装数 */
  ownedMlbCeCount: number;
  /** 未命中映射的记录数（其他礼装、芙芙、礼装经验卡等） */
  ignoredRows: number;
}

export interface CaptureImportResult {
  /** 去重后的本地从者 title */
  ownedServantTitles: string[];
  /** 去重后满破（至少一张 limitCount >= 4）的本地羁绊礼装 id */
  ownedCeIds: string[];
  /** 快照时间（Unix 秒）；响应未提供时为 null */
  snapshotTime: number | null;
  stats: CaptureImportStats;
}

type Rec = Record<string, unknown>;

function asRecord(v: unknown): Rec | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null;
}

/** 把抓包文件内容解析成 JSON 文本；支持已解码 JSON 和 URL 编码的 base64（CN/TW） */
function decodeInput(input: string): string {
  const text = input.replace(/^\uFEFF/, "").trim();
  if (!text) throw new Error("文件为空");
  if (text.startsWith("{") || text.startsWith("[")) return text;

  let s = text;
  if (/%[0-9A-Fa-f]{2}/.test(s)) {
    try {
      s = decodeURIComponent(s);
    } catch {
      /* 不是 URL 编码就按原样处理 */
    }
  }
  s = s.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(s)) {
    throw new Error("无法识别文件格式：需要解码后的登录/统计 JSON，或 base64 响应体");
  }
  const padding = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  try {
    const bin = atob(s + padding);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("无法将文件内容按 base64 解码为 UTF-8 文本");
  }
}

function normalizeSvtId(v: unknown): string | null {
  if (typeof v === "number" && Number.isFinite(v)) return String(Math.trunc(v));
  if (typeof v === "string") {
    const s = v.trim();
    if (/^\d+$/.test(s)) return s.replace(/^0+(?=\d)/, "");
  }
  return null;
}

/**
 * 解析抓包 JSON，返回本工具可用的持有从者与满破羁绊礼装。
 * 约定了 data/svt-map.json 的映射（由 scripts/build-svt-map.mjs 生成）。
 */
export function parseCaptureJson(input: string, map: SvtIdMap): CaptureImportResult {
  const jsonText = decodeInput(input);
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error("文件内容不是有效的 JSON");
  }
  const root = asRecord(parsed);
  if (!root) throw new Error("JSON 顶层不是对象");

  const cache = asRecord(root.cache);
  const sections = [asRecord(cache?.replaced), asRecord(cache?.updated)].filter(
    (x): x is Rec => x !== null,
  );
  if (!cache || sections.length === 0) {
    throw new Error("未找到 cache.replaced / cache.updated，不是有效的 FGO 登录响应");
  }

  const rows: Rec[] = [];
  for (const section of sections) {
    for (const key of ["userSvt", "userSvtStorage"]) {
      const list = section[key];
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        const row = asRecord(item);
        if (row) rows.push(row);
      }
    }
  }
  if (rows.length === 0) {
    throw new Error("登录响应中没有 userSvt / userSvtStorage 数据");
  }

  const ownedSv = new Set<string>();
  const ceMlb = new Map<string, boolean>();
  let servantRows = 0;
  let ceRows = 0;
  let ignoredRows = 0;
  for (const row of rows) {
    const svtId = normalizeSvtId(row.svtId);
    if (svtId === null) {
      ignoredRows++;
      continue;
    }
    const title = map.servants[svtId];
    if (typeof title === "string" && title) {
      ownedSv.add(title);
      servantRows++;
      continue;
    }
    const ceId = map.ces[svtId];
    if (typeof ceId === "string" && ceId) {
      ceRows++;
      const limitCount = Number(row.limitCount);
      const isMlb = Number.isFinite(limitCount) && limitCount >= 4;
      ceMlb.set(ceId, (ceMlb.get(ceId) ?? false) || isMlb);
      continue;
    }
    ignoredRows++;
  }

  const ownedCeIds = [...ceMlb]
    .filter(([, isMlb]) => isMlb)
    .map(([id]) => id)
    .sort((a, b) => Number(a) - Number(b));

  let snapshotTime: number | null = null;
  const rawTime = Number(cache.serverTime);
  if (Number.isFinite(rawTime) && rawTime > 0) {
    snapshotTime = rawTime > 1e12 ? Math.floor(rawTime / 1000) : Math.floor(rawTime);
  }

  return {
    ownedServantTitles: [...ownedSv],
    ownedCeIds,
    snapshotTime,
    stats: {
      totalRows: rows.length,
      servantRows,
      ownedServantCount: ownedSv.size,
      ceRows,
      ownedMlbCeCount: ownedCeIds.length,
      ignoredRows,
    },
  };
}
