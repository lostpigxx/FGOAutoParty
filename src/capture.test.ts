import { describe, expect, it } from "vitest";
import { parseCaptureJson, type SvtIdMap } from "./capture";

const map: SvtIdMap = {
  version: 1,
  servants: {
    "100100": "阿尔托莉雅·潘德拉贡",
    "100300": "阿尔托莉雅·潘德拉贡〔Lily〕",
    "200100": "吉尔伽美什",
    "300100": "未持有从者",
    "800100": "玛修·基列莱特",
  },
  ces: {
    "9401970": "330",
    "9403520": "910",
  },
};

function login(cache: Record<string, unknown>) {
  return JSON.stringify({
    response: [{ nid: "login", resCode: "00", success: {} }],
    cache,
  });
}

describe("抓包 JSON 解析", () => {
  it("从 userSvt 提取从者与满破羁绊礼装并去重", () => {
    const text = login({
      serverTime: 1795425508,
      replaced: {
        userSvt: [
          { svtId: "100100", limitCount: "4" },
          { svtId: "100100", limitCount: "4" },
          { svtId: "200100", limitCount: "0" },
          // 同一张礼装先有未满破副本、后有满破副本 → 算满破
          { svtId: "9401970", limitCount: 3 },
          { svtId: "9401970", limitCount: 4 },
          { svtId: "9403520", limitCount: 3 },
          // 未映射的芙芙/其他礼装应忽略
          { svtId: "9501300", limitCount: 0 },
          { svtId: "90086011", limitCount: 4 },
        ],
      },
    });
    const r = parseCaptureJson(text, map);
    expect(r.ownedServantTitles).toEqual(["阿尔托莉雅·潘德拉贡", "吉尔伽美什"]);
    expect(r.ownedCeIds).toEqual(["330"]);
    expect(r.snapshotTime).toBe(1795425508);
    expect(r.stats).toEqual({
      totalRows: 8,
      servantRows: 3,
      ownedServantCount: 2,
      ceRows: 3,
      ownedMlbCeCount: 1,
      bondRows: 0,
      maxBondServantCount: 0,
      ignoredRows: 2,
    });
  });

  it("合并 userSvtStorage（保管室）中的持有物", () => {
    const text = login({
      replaced: {
        userSvt: [{ svtId: 100100, limitCount: 4 }],
        userSvtStorage: [{ svtId: 800100, limitCount: 4 }],
      },
    });
    const r = parseCaptureJson(text, map);
    expect(r.ownedServantTitles).toEqual(["阿尔托莉雅·潘德拉贡", "玛修·基列莱特"]);
  });

  it("从 userSvtCollection 读取羁绊信息并标记满羁绊从者", () => {
    const text = login({
      replaced: {
        userSvt: [
          { svtId: "100100", limitCount: "4" },
          { svtId: "100300", limitCount: "4" },
          { svtId: "200100", limitCount: "4" },
          { svtId: "800100", limitCount: "4" },
        ],
        userSvtCollection: [
          // 普通从者基础上限 10 + 0 = 10，已满
          { svtId: "100100", friendshipRank: "10", friendshipExceedCount: "0" },
          // 基础上限 10 + 已解放 1 = 11，当前 10 级，未满
          { svtId: "100300", friendshipRank: "10", friendshipExceedCount: "1" },
          // 玛修基础上限 5 + 已解放 3 = 8，当前 8 级，已满
          { svtId: "800100", friendshipRank: "8", friendshipExceedCount: "3" },
          // 未持有的从者不参与满羁绊标记
          { svtId: "300100", friendshipRank: "10", friendshipExceedCount: "0" },
        ],
      },
    });
    const r = parseCaptureJson(text, map);
    expect(r.ownedServantTitles).toEqual([
      "阿尔托莉雅·潘德拉贡",
      "阿尔托莉雅·潘德拉贡〔Lily〕",
      "吉尔伽美什",
      "玛修·基列莱特",
    ]);
    expect(r.maxBondServantTitles).toEqual(["阿尔托莉雅·潘德拉贡", "玛修·基列莱特"]);
    expect(r.stats.bondRows).toBe(3);
    expect(r.stats.maxBondServantCount).toBe(2);
  });

  it("接受 URL 编码的 base64 响应体（国服/台服原始 body）", () => {
    const raw = login({
      serverTime: 1795425508,
      replaced: {
        userSvt: [
          { svtId: "100100", limitCount: "4" },
          { svtId: "9401970", limitCount: "4" },
        ],
      },
    });
    const body = encodeURIComponent(Buffer.from(raw, "utf-8").toString("base64"));
    expect(body).toContain("%3D");
    const r = parseCaptureJson(body, map);
    expect(r.ownedServantTitles).toEqual(["阿尔托莉雅·潘德拉贡"]);
    expect(r.ownedCeIds).toEqual(["330"]);
  });

  it("未提供 serverTime 时返回 null，不因此报错", () => {
    const text = login({ updated: { userSvt: [{ svtId: "200100", limitCount: "4" }] } });
    const r = parseCaptureJson(text, map);
    expect(r.ownedServantTitles).toEqual(["吉尔伽美什"]);
    expect(r.snapshotTime).toBeNull();
  });

  it("不是登录响应时抛出可读错误", () => {
    expect(() => parseCaptureJson("{broken", map)).toThrow("JSON");
    expect(() => parseCaptureJson(login({ replaced: { userItem: [] } }), map)).toThrow("userSvt");
    expect(() => parseCaptureJson("not-json!!", map)).toThrow("无法识别");
    expect(() => parseCaptureJson(JSON.stringify({ v: 2, ownedCes: [] }), map)).toThrow("cache");
  });
});
