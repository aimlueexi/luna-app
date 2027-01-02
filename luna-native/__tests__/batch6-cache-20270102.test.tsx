// QA 定稿（2027-01-02，第六批⑤ luna-category-cache 水合失败根治，
// 全套道）。只 QA 写用例，禁止改业务代码。方案第5/7节，
// Lu 已批准：自愈删除不可读分类缓存 + 可再生缓存键放宽
// persistGuard（字节守卫前置，用户数据键守卫一字不动）。
// 根治不掩盖：先记原因原文、再自愈、字节数全进日志。
//
// ==== 期望新 API（Developer 实现并接入，签名即契约）====
// src/storage.ts:
//   CATEGORY_CACHE_MAX_BYTES=512*1024（整表上限，CursorWindow
//     2MB 四分之一）/ CATEGORY_CACHE_ENTRY_MAX_BYTES=128*1024
//   REGENERABLE_CACHE_KEYS 含 luna-category-cache/
//     luna-latest-cache/luna-cms-classes；
//   isRegenerableCacheKey(key):boolean 用户数据键恒 false
//   byteLengthUtf8(str):number 按 UTF-8 字节（中文 3 字节）
//   slimCategoryCacheItem(item):item 只留白名单字段
//     vod_id/vod_name/vod_pic/vod_pic_thumb/vod_year/
//     vod_remarks/type_name/vod_score/vod_class/vod_actor/
//     vod_director/vod_area/vod_lang/vod_hits + 派生 epCount；
//     不存 vod_play_url/vod_content/vod_blurb 全文；
//     epCount 由 vod_play_url 集数派生（无集表电影=1 或 0
//     口径见样本对：无 vod_play_url 时 epCount=0 不冒充集数，
//     已有 epCount 的瘦身条目原样保留不被 0 覆盖）
//   slimCategoryCacheTable(table):table 逐入口瘦身（旧格式
//     入口兼容读、写回自动迁移），保 pagecount/savedAt/meta
//   fitCategoryCacheTable(table):{table,bytes,evictedKeys,
//     droppedOversizeKeys} 单入口序列化 >128KB 不落盘
//     （droppedOversizeKeys 记录）；整表 >512KB 按 savedAt
//     淘汰最旧直至 <=512KB（evictedKeys 按淘汰序）；
//     返回 bytes 为最终序列化字节数 <=512KB
//   guardCacheWrite(key,raw,maxBytes?):{ok,bytes,reason}
//     latest/cms-classes 同加 512KB 守卫：超限 ok=false
//     不写（调用方记日志不静默），限内 ok=true
//   readItem 扩展返回 {value,ok,error?,ms}：失败 error 为
//     异常 name/message 截断 120 字符，ms 为耗时；成功无 error
//   removeItem 返回 Promise<boolean> 删除成败（不再静默吞）
//   isBlobTooBigError(errorLike):boolean 认 SQLiteBlobTooBig
//     Exception/blob too big/CursorWindow/row too big 类
//   hydrationSelfHealDecision({key,error,retryFailed,removeOk})
//     :{action:"delete-and-continue"|"partial",
//       countAsFailed:boolean,logLine:string}
//     仅 luna-category-cache 且（blob-too-big 类或重试仍
//     失败）才删键自愈：删除成功 action=delete-and-continue、
//     countAsFailed=false（已处置且 logLine 含原因原文）；
//     非体积错误不删、partial 照常 countAsFailed=true；
//     删除失败仍 partial+日志；其他键永不自愈删除
//   persistGuardDecision({key,pending,failed,explicit,bytesOk})
//     :boolean pending 在途恒拦；可再生缓存键 failed 时
//     bytesOk=true 放行（破死锁）、bytesOk=false 仍拦；
//     用户数据键 failed 非 explicit 拦、explicit 放行；
//     luna-watchlist/luna-search-history explicit 也不放行
//     （现行口径不回退）
// 接线静态契约：App 水合读失败日志含原因= 与耗时=、超时与
//   抛错分开标注（原因=timeout）、自愈日志「水合自愈: 删除
//   不可读分类缓存 原因=」、分类缓存写入走 slim+fit 且日志
//   含字节= 入口=、latest/cms-classes 写入走 guardCacheWrite
//   超限记日志、persistGuard 走 persistGuardDecision。
// 批量样本对（同类>=10 先行）：瘦身字段映射正常条目（电视剧
//   40 集含 vod_play_url/content）+ 易混边界（无 vod_play_url
//   电影条目/集数 0/已瘦身条目二次瘦身幂等）先行样本对，
//   QA 确认后批量——本文件即样本对+批量同表覆盖。
import { describe, expect, it, jest } from "@jest/globals";
declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");
import * as storageMod from "../src/storage";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);
// eslint-disable-next-line @typescript-eslint/no-require-imports
const AsyncStorage = require("@react-native-async-storage/async-storage");

const S: any = storageMod;
const root = path.join(__dirname, "..");
const src = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
const NOW = 1767225600000;
const KB = 1024;

const tvItem = (o: any = {}) => ({
  vod_id: 101, vod_name: "听银", vod_pic: "https://img.example/p.jpg",
  vod_pic_thumb: "https://img.example/t.jpg", vod_year: "2026",
  vod_remarks: "更新至40集", type_name: "国产剧", vod_score: "8.1",
  vod_class: "剧情", vod_actor: "甲,乙", vod_director: "丙",
  vod_area: "大陆", vod_lang: "国语", vod_hits: 999,
  vod_content: "简介".repeat(200), vod_blurb: "短介".repeat(100),
  vod_play_url: Array.from({ length: 40 }, (_, i) =>
    `第${i + 1}集$https://cdn.example/ep${i + 1}.m3u8`).join("#"),
  vod_play_from: "线路1", vod_total: 40, ...o,
});
const entry = (list: any[], savedAt: number) => ({
  list, pagecount: 3, savedAt, meta: { api: "https://a.example/api" },
});

// ---------- 瘦身样本对 + 批量 ----------
describe("B6-11 分类缓存瘦身（样本对先行）", () => {
  it("样本对·正常：电视剧条目白名单齐、去 play_url/content/blurb、epCount=40", () => {
    const out = S.slimCategoryCacheItem(tvItem());
    for (const k of ["vod_id", "vod_name", "vod_pic", "vod_pic_thumb", "vod_year",
      "vod_remarks", "type_name", "vod_score", "vod_class", "vod_actor",
      "vod_director", "vod_area", "vod_lang", "vod_hits"]) {
      expect(out[k]).toBeDefined();
    }
    expect(out.vod_play_url).toBeUndefined();
    expect(out.vod_content).toBeUndefined();
    expect(out.vod_blurb).toBeUndefined();
    expect(out.epCount).toBe(40);
  });
  it("样本对·易混边界：无 vod_play_url 电影条目 epCount=0 不冒充", () => {
    const out = S.slimCategoryCacheItem(tvItem({ vod_play_url: undefined, vod_name: "电影片" }));
    expect(out.epCount).toBe(0);
    expect(out.vod_name).toBe("电影片");
  });
  it("样本对·易混边界：已瘦身条目二次瘦身幂等、epCount 不被 0 覆盖", () => {
    const once = S.slimCategoryCacheItem(tvItem());
    const twice = S.slimCategoryCacheItem(once);
    expect(twice).toEqual(once);
    expect(twice.epCount).toBe(40);
  });
  it("批量：12 条混合条目逐条瘦身无一残留大字段", () => {
    const items = Array.from({ length: 12 }, (_, i) =>
      tvItem({ vod_id: 100 + i, vod_name: `片${i}`, vod_play_url: i % 3 === 0 ? undefined : tvItem().vod_play_url }));
    for (const it0 of items) {
      const out = S.slimCategoryCacheItem(it0);
      expect(out.vod_play_url).toBeUndefined();
      expect(out.vod_content).toBeUndefined();
      expect(JSON.stringify(out).length).toBeLessThan(600);
    }
  });
  it("整表瘦身保 pagecount/savedAt/meta（旧格式迁移）", () => {
    const table = { k1: entry([tvItem()], NOW), k2: entry([tvItem({ vod_id: 2 })], NOW + 1) };
    const out = S.slimCategoryCacheTable(table);
    expect(out.k1.pagecount).toBe(3);
    expect(out.k1.savedAt).toBe(NOW);
    expect(out.k1.meta).toEqual({ api: "https://a.example/api" });
    expect(out.k1.list[0].vod_play_url).toBeUndefined();
    expect(out.k1.list[0].epCount).toBe(40);
  });
  it("脏条目不抛错（null/缺字段/错类型）", () => {
    expect(() => S.slimCategoryCacheItem(null)).not.toThrow();
    expect(() => S.slimCategoryCacheTable({ k: { list: "bad", savedAt: NOW } })).not.toThrow();
    expect(() => S.slimCategoryCacheTable(null)).not.toThrow();
  });
});

// ---------- 字节上限 ----------
describe("B6-12 字节上限 512KB/单入口 128KB", () => {
  it("常量与 UTF-8 字节数（中文 3 字节）", () => {
    expect(S.CATEGORY_CACHE_MAX_BYTES).toBe(512 * KB);
    expect(S.CATEGORY_CACHE_ENTRY_MAX_BYTES).toBe(128 * KB);
    expect(S.byteLengthUtf8("听银")).toBe(6);
    expect(S.byteLengthUtf8("abc")).toBe(3);
    expect(S.byteLengthUtf8("")).toBe(0);
  });
  it("整表超 512KB 按 savedAt 淘汰最旧直至达标", () => {
    const big = (n: number) => entry(
      Array.from({ length: 20 }, (_, i) => S.slimCategoryCacheItem(tvItem({ vod_id: n * 100 + i, vod_actor: "演".repeat(400) }))),
      NOW + n * 1000,
    );
    const table: any = {};
    for (let n = 0; n < 40; n++) table[`k${n}`] = big(n);
    const out = S.fitCategoryCacheTable(table);
    expect(out.bytes).toBeLessThanOrEqual(512 * KB);
    expect(S.byteLengthUtf8(JSON.stringify(out.table))).toBeLessThanOrEqual(512 * KB);
    expect(out.evictedKeys.length).toBeGreaterThan(0);
    expect(out.evictedKeys[0]).toBe("k0");
    expect(out.table.k39).toBeDefined();
    expect(out.table.k0).toBeUndefined();
  });
  it("单入口超 128KB 不落盘（dropped 记录、其余入口保留）", () => {
    const huge = entry(
      Array.from({ length: 30 }, (_, i) => ({ vod_id: i, vod_name: "片".repeat(3000) })),
      NOW,
    );
    const table = { huge, small: entry([S.slimCategoryCacheItem(tvItem())], NOW + 1) };
    const out = S.fitCategoryCacheTable(table);
    expect(out.table.huge).toBeUndefined();
    expect(out.droppedOversizeKeys).toContain("huge");
    expect(out.table.small).toBeDefined();
  });
  it("限内整表原样保留零淘汰", () => {
    const table = { k1: entry([S.slimCategoryCacheItem(tvItem())], NOW) };
    const out = S.fitCategoryCacheTable(table);
    expect(out.evictedKeys).toEqual([]);
    expect(out.droppedOversizeKeys).toEqual([]);
    expect(out.table.k1.list[0].vod_name).toBe("听银");
  });
  it("latest/cms-classes 同守卫：超 512KB 不写、限内放行", () => {
    const over = "x".repeat(512 * KB + 1);
    for (const key of ["luna-latest-cache", "luna-cms-classes"]) {
      const out = S.guardCacheWrite(key, over);
      expect(out.ok).toBe(false);
      expect(out.bytes).toBeGreaterThan(512 * KB);
    }
    expect(S.guardCacheWrite("luna-latest-cache", "{}").ok).toBe(true);
    expect(S.guardCacheWrite("luna-category-cache", "x".repeat(512 * KB)).ok).toBe(true);
  });
});

// ---------- 水合自愈 ----------
describe("B6-13 blob-too-big 自愈删键/非体积不删", () => {
  const blobErr = "SQLiteBlobTooBigException: Row too big to fit into CursorWindow";
  it("blob-too-big 类错误识别", () => {
    expect(S.isBlobTooBigError(blobErr)).toBe(true);
    expect(S.isBlobTooBigError(new Error("CursorWindow allocation failed"))).toBe(true);
    expect(S.isBlobTooBigError("database disk image is malformed")).toBe(false);
    expect(S.isBlobTooBigError("")).toBe(false);
    expect(S.isBlobTooBigError(null)).toBe(false);
  });
  it("分类缓存 blob-too-big：删键自愈、空缓存继续、failedKeys 不含该键、日志含原因原文", () => {
    const out = S.hydrationSelfHealDecision({
      key: "luna-category-cache", error: blobErr, retryFailed: false, removeOk: true,
    });
    expect(out.action).toBe("delete-and-continue");
    expect(out.countAsFailed).toBe(false);
    expect(out.logLine).toContain("水合自愈");
    expect(out.logLine).toContain("SQLiteBlobTooBigException");
  });
  it("非体积错误重试仍失败不删键（整改 L1，partial 照常）", () => {
    const out = S.hydrationSelfHealDecision({
      key: "luna-category-cache", error: "unknown read failure", retryFailed: true, removeOk: true,
    });
    expect(out.action).toBe("partial");
    expect(out.countAsFailed).toBe(true);
  });
  it("非体积错误首次失败不删、partial 照常", () => {
    const out = S.hydrationSelfHealDecision({
      key: "luna-category-cache", error: "database disk image is malformed",
      retryFailed: false, removeOk: true,
    });
    expect(out.action).toBe("partial");
    expect(out.countAsFailed).toBe(true);
  });
  it("删除失败仍 partial+日志（不假报自愈成功）", () => {
    const out = S.hydrationSelfHealDecision({
      key: "luna-category-cache", error: blobErr, retryFailed: true, removeOk: false,
    });
    expect(out.action).toBe("partial");
    expect(out.countAsFailed).toBe(true);
    expect(out.logLine.length).toBeGreaterThan(0);
  });
  it("其他键永不自愈删除（用户数据不丢）", () => {
    for (const key of ["luna-watch-history", "luna-watchlist", "luna-video-sources", "luna-latest-cache"]) {
      const out = S.hydrationSelfHealDecision({ key, error: blobErr, retryFailed: true, removeOk: true });
      expect(out.action).toBe("partial");
      expect(out.countAsFailed).toBe(true);
    }
  });
  it("readItem 失败透出原因截断 120 字符+耗时，成功无 error", async () => {
    const orig = AsyncStorage.getItem;
    AsyncStorage.getItem = jest.fn(async () => { throw new Error("E".repeat(300)); });
    const bad = await S.readItem("luna-category-cache");
    expect(bad.ok).toBe(false);
    expect(bad.value).toBeNull();
    expect(typeof bad.error).toBe("string");
    expect(bad.error.length).toBeLessThanOrEqual(120);
    expect(typeof bad.ms).toBe("number");
    AsyncStorage.getItem = orig;
    await AsyncStorage.setItem("luna-category-cache", "{}");
    const good = await S.readItem("luna-category-cache");
    expect(good.ok).toBe(true);
    expect(good.value).toBe("{}");
    expect(good.error).toBeUndefined();
  });
  it("removeItem 返回删除成败不静默", async () => {
    await AsyncStorage.setItem("luna-category-cache", "x");
    expect(await S.removeItem("luna-category-cache")).toBe(true);
    expect(await AsyncStorage.getItem("luna-category-cache")).toBeNull();
    const orig = AsyncStorage.removeItem;
    AsyncStorage.removeItem = jest.fn(async () => { throw new Error("io"); });
    expect(await S.removeItem("luna-category-cache")).toBe(false);
    AsyncStorage.removeItem = orig;
  });
});

// ---------- persistGuard 放宽口径 ----------
describe("B6-14 可再生键放宽/用户键守卫不动", () => {
  it("可再生键集合恰三缓存键，用户键恒 false", () => {
    for (const k of ["luna-category-cache", "luna-latest-cache", "luna-cms-classes"]) {
      expect(S.isRegenerableCacheKey(k)).toBe(true);
    }
    for (const k of ["luna-watch-history", "luna-watchlist", "luna-video-sources",
      "luna-search-history", "luna-network-proxy", "luna-source-health"]) {
      expect(S.isRegenerableCacheKey(k)).toBe(false);
    }
  });
  it("缓存键 failed+字节守卫过自动写入放行（破死锁）", () => {
    expect(S.persistGuardDecision({
      key: "luna-category-cache", pending: false, failed: true, explicit: false, bytesOk: true,
    })).toBe(true);
  });
  it("缓存键字节守卫不过仍拦（不把大值写回去）", () => {
    expect(S.persistGuardDecision({
      key: "luna-category-cache", pending: false, failed: true, explicit: false, bytesOk: false,
    })).toBe(false);
  });
  it("pending 在途恒拦（大键默认值不覆盖存量）", () => {
    expect(S.persistGuardDecision({
      key: "luna-category-cache", pending: true, failed: false, explicit: true, bytesOk: true,
    })).toBe(false);
  });
  it("用户数据键守卫不放宽：failed 非 explicit 拦、explicit 放行", () => {
    expect(S.persistGuardDecision({
      key: "luna-watch-history", pending: false, failed: true, explicit: false, bytesOk: true,
    })).toBe(false);
    expect(S.persistGuardDecision({
      key: "luna-watch-history", pending: false, failed: true, explicit: true, bytesOk: true,
    })).toBe(true);
  });
  it("watchlist/search-history explicit 也不放行（现行口径）", () => {
    for (const key of ["luna-watchlist", "luna-search-history"]) {
      expect(S.persistGuardDecision({
        key, pending: false, failed: true, explicit: true, bytesOk: true,
      })).toBe(false);
    }
  });
  it("未失败键照常放行", () => {
    expect(S.persistGuardDecision({
      key: "luna-watch-history", pending: false, failed: false, explicit: false, bytesOk: false,
    })).toBe(true);
  });
});

// ---------- 接线静态契约 ----------
describe("B6-15 接线：原因先记再自愈/写入守卫", () => {
  const app = src("App.tsx");
  it("水合读失败日志含原因与耗时、超时单独标注", () => {
    expect(app).toContain("原因=");
    expect(app).toContain("耗时=");
    expect(app).toContain("原因=timeout");
  });
  it("自愈接线：决策函数+日志原文", () => {
    expect(app).toContain("hydrationSelfHealDecision");
    expect(app).toContain("水合自愈");
    expect(app).toContain("删除不可读分类缓存");
  });
  it("分类缓存写入走瘦身+字节上限且日志含字节/入口", () => {
    expect(app).toContain("slimCategoryCacheTable");
    expect(app).toContain("fitCategoryCacheTable");
    expect(app).toContain("字节=");
    expect(app).toContain("入口=");
  });
  it("latest/cms-classes 写入走字节守卫超限不静默", () => {
    expect(app).toContain("guardCacheWrite");
  });
  it("persistGuard 走纯决策函数", () => {
    expect(app).toContain("persistGuardDecision");
  });
});
