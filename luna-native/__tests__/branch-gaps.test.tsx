// 分支覆盖补齐（任务 4）：纯逻辑 / 存储层 / 组件级快路径，禁止 render(<App/>)。
// 目标是真实异常分支：存储读写失败、坏数据回默认值、解析边界、导入异常输入、
// 源管理表单校验、访问密码校验。每项断言具体值/具体 Toast 文案，不凑数。
import { fireEvent, render } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { makeCtx } from "./ctx-fixture";
import {
  displayTimeLeft,
  enrichCmsVod,
  episodeRangeLabel,
  extractTvboxSources,
  extractVideoSources,
  fetchCmsDetail,
  fetchDouban,
  fetchJson,
  fetchLiveChannels,
  formatHistTime,
  formatPlayerTime,
  formatSpeedLabel,
  getEpisodePage,
  hashLockPassword,
  importedVideoId,
  isRetryableFetchError,
  isM3u8Url,
  mapDoubanSubject,
  mapImportedVideo,
  parseCmsPlayUrl,
  parseM3u,
  parseQosStats,
  parseVttCues,
  proxyFetchUrl,
  resolveHlsUrl,
  resolveWatchlistItems,
} from "../src/data";
import { getItem, loadJsonArray, loadPlaybackPrefs, removeItem, safeSet } from "../src/storage";
import { applyImportedConfig } from "../src/DataConfig";
import { LiveSourcePage, TvboxPage, VideoSourcePage } from "../src/Sources";
import { LockPage } from "../src/Profile";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const realFetch = (globalThis as any).fetch;
beforeEach(async () => {
  await AsyncStorage.clear();
});
afterEach(() => {
  jest.restoreAllMocks();
  (globalThis as any).fetch = realFetch;
});

// ---------------------------------------------------------------- storage.ts
describe("storage 异常分支", () => {
  it("safeSet 写失败：handler 只通知一次，第二次失败不再弹", async () => {
    // storageFailNotified 是模块级状态，用 isolateModulesAsync 拿全新模块实例
    // （resetModules 会污染后续组件渲染的 React 注册表，不能用）
    const handler = jest.fn();
    await jest.isolateModulesAsync(async () => {
      const FreshAS = require("@react-native-async-storage/async-storage");
      const freshAS = FreshAS.default ?? FreshAS;
      const fresh = require("../src/storage");
      // 不用 spyOn/mockRestore：官方 mock 的 setItem 本身是 jest.fn，restore 会清掉其实现
      const origSetItem = freshAS.setItem;
      freshAS.setItem = jest.fn(async () => { throw new Error("disk full"); });
      try {
        fresh.setStorageFailHandler(handler);
        await expect(fresh.safeSet("k1", "v")).resolves.toBe(false);
        await expect(fresh.safeSet("k2", "v")).resolves.toBe(false);
      } finally {
        freshAS.setItem = origSetItem;
      }
    });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("safeSet 写失败且无 handler：静默不抛；成功写入可读回", async () => {
    await jest.isolateModulesAsync(async () => {
      const FreshAS = require("@react-native-async-storage/async-storage");
      const freshAS = FreshAS.default ?? FreshAS;
      const fresh = require("../src/storage");
      const origSetItem = freshAS.setItem;
      freshAS.setItem = jest.fn(async () => { throw new Error("io"); });
      try {
        await expect(fresh.safeSet("k", "v")).resolves.toBe(false);
      } finally {
        freshAS.setItem = origSetItem;
      }
    });
    await expect(safeSet("luna-test-key", "hello")).resolves.toBe(true);
    await expect(getItem("luna-test-key")).resolves.toBe("hello");
    await expect(getItem("luna-missing-key")).resolves.toBeNull();
  });

  it("getItem/removeItem 底层失败：分别回 null / 返回 false（第六批自愈判定）", async () => {
    jest.spyOn(AsyncStorage, "getItem").mockRejectedValueOnce(new Error("io"));
    await expect(getItem("any")).resolves.toBeNull();
    jest.spyOn(AsyncStorage, "removeItem").mockRejectedValueOnce(new Error("io"));
    await expect(removeItem("any")).resolves.toBe(false);
    await AsyncStorage.setItem("gone", "1");
    await expect(removeItem("gone")).resolves.toBe(true);
    await expect(AsyncStorage.getItem("gone")).resolves.toBeNull();
  });

  it("loadJsonArray：正常数组原样回，坏 JSON/非数组/缺失/读失败回 []", async () => {
    await AsyncStorage.setItem("arr", JSON.stringify([{ id: 1 }, "x"]));
    await expect(loadJsonArray("arr")).resolves.toEqual([{ id: 1 }, "x"]);
    await AsyncStorage.setItem("bad", "{not json");
    await expect(loadJsonArray("bad")).resolves.toEqual([]);
    await AsyncStorage.setItem("obj", JSON.stringify({ a: 1 }));
    await expect(loadJsonArray("obj")).resolves.toEqual([]);
    await AsyncStorage.setItem("num", "42");
    await expect(loadJsonArray("num")).resolves.toEqual([]);
    await expect(loadJsonArray("missing")).resolves.toEqual([]);
    jest.spyOn(AsyncStorage, "getItem").mockRejectedValueOnce(new Error("io"));
    await expect(loadJsonArray("arr")).resolves.toEqual([]);
  });

  it("loadPlaybackPrefs：全字段类型坏数据逐字段回默认值", async () => {
    const dflt = { autoPlay: false, subtitles: true, quality: "1080P", loopSingle: false, speed: 1, aspect: "fit" };
    await AsyncStorage.setItem(
      "luna-playback-settings",
      JSON.stringify({ autoPlay: "yes", subtitles: 0, quality: 720, loopSingle: "no", speed: "2" }),
    );
    await expect(loadPlaybackPrefs()).resolves.toEqual(dflt);
    // speed 非正数同样回默认，其余合法字段保留
    await AsyncStorage.setItem(
      "luna-playback-settings",
      JSON.stringify({ autoPlay: true, subtitles: false, quality: "720P", loopSingle: true, speed: 0 }),
    );
    await expect(loadPlaybackPrefs()).resolves.toEqual({
      autoPlay: true, subtitles: false, quality: "720P", loopSingle: true, speed: 1, aspect: "fit",
    });
    await AsyncStorage.setItem(
      "luna-playback-settings",
      JSON.stringify({ autoPlay: true, speed: -1.5 }),
    );
    await expect(loadPlaybackPrefs()).resolves.toEqual({ ...dflt, autoPlay: true });
  });

  it("loadPlaybackPrefs：合法全量保留；非对象/坏 JSON/缺失/读失败回默认", async () => {
    const dflt = { autoPlay: false, subtitles: true, quality: "1080P", loopSingle: false, speed: 1, aspect: "fit" };
    await AsyncStorage.setItem(
      "luna-playback-settings",
      JSON.stringify({ autoPlay: true, subtitles: false, quality: "4K", loopSingle: true, speed: 1.5 }),
    );
    await expect(loadPlaybackPrefs()).resolves.toEqual({
      autoPlay: true, subtitles: false, quality: "4K", loopSingle: true, speed: 1.5, aspect: "fit",
    });
    await AsyncStorage.setItem("luna-playback-settings", "42");
    await expect(loadPlaybackPrefs()).resolves.toEqual(dflt);
    await AsyncStorage.setItem("luna-playback-settings", "null");
    await expect(loadPlaybackPrefs()).resolves.toEqual(dflt);
    await AsyncStorage.setItem("luna-playback-settings", "{broken");
    await expect(loadPlaybackPrefs()).resolves.toEqual(dflt);
    await AsyncStorage.removeItem("luna-playback-settings");
    await expect(loadPlaybackPrefs()).resolves.toEqual(dflt);
    jest.spyOn(AsyncStorage, "getItem").mockRejectedValueOnce(new Error("io"));
    await expect(loadPlaybackPrefs()).resolves.toEqual(dflt);
  });
});

// ------------------------------------------------------------------- data.ts
describe("data 纯函数边界", () => {
  it("proxyFetchUrl/resolveHlsUrl/isM3u8Url：空代理、尾斜杠、非 http、查询串", () => {
    expect(proxyFetchUrl("https://a.com/x?y=1", "")).toBe("https://a.com/x?y=1");
    expect(proxyFetchUrl("https://a.com/x", " https://p.com/// ")).toBe(
      "https://p.com/proxy?url=https%3A%2F%2Fa.com%2Fx",
    );
    expect(resolveHlsUrl("https://a.com/1.m3u8", "")).toBe("https://a.com/1.m3u8");
    expect(resolveHlsUrl("ftp://a.com/1.m3u8", "https://p.com")).toBe("ftp://a.com/1.m3u8");
    expect(resolveHlsUrl("https://a.com/1.m3u8", "https://p.com/")).toBe(
      "https://p.com/proxy?url=https%3A%2F%2Fa.com%2F1.m3u8",
    );
    expect(isM3u8Url("https://a.com/1.M3U8?token=1")).toBe(true);
    expect(isM3u8Url("https://a.com/1.m3u8#frag")).toBe(true);
    expect(isM3u8Url("https://a.com/1.mp4")).toBe(false);
    expect(isM3u8Url("")).toBe(false);
  });

  it("displayTimeLeft/formatHistTime：占位替换与相对日期各档", () => {
    expect(displayTimeLeft("zh-CN", "--")).toBe("刚刚开始");
    expect(displayTimeLeft("en", "12:30")).toBe("12:30");
    expect(displayTimeLeft("zh-CN", "")).toBe("");
    const nowSec = Math.floor(Date.now() / 1000);
    expect(formatHistTime("zh-CN", 0)).toBe("");
    expect(formatHistTime("zh-CN", nowSec)).toBe("今天");
    expect(formatHistTime("zh-CN", nowSec - 86400)).toBe("昨天");
    expect(formatHistTime("zh-CN", nowSec - 5 * 86400)).toBe("5 天前");
    const old = new Date(2020, 0, 15, 12, 0, 0);
    expect(formatHistTime("zh-CN", Math.floor(old.getTime() / 1000))).toBe("1/15");
  });

  it("formatPlayerTime/formatSpeedLabel：NaN/负数/进位/整数倍速", () => {
    expect(formatPlayerTime(NaN)).toBe("00:00");
    expect(formatPlayerTime(-5)).toBe("00:00");
    expect(formatPlayerTime(Infinity)).toBe("00:00");
    expect(formatPlayerTime(59.9)).toBe("00:59");
    expect(formatPlayerTime(3661)).toBe("61:01");
    expect(formatSpeedLabel(1)).toBe("1.0×");
    expect(formatSpeedLabel(2)).toBe("2.0×");
    expect(formatSpeedLabel(1.25)).toBe("1.25×");
  });

  it("getEpisodePage/episodeRangeLabel：页码钳制、倒序、空集数", () => {
    expect(getEpisodePage(0, 0, false)).toEqual({ list: [], pages: 1, page: 0 });
    expect(getEpisodePage(65, 99, false)).toEqual({ list: [61, 62, 63, 64, 65], pages: 3, page: 2 });
    expect(getEpisodePage(65, -3, false).page).toBe(0);
    expect(getEpisodePage(35, 0, true).list[0]).toBe(35);
    expect(getEpisodePage(35, 1, true).list).toEqual([5, 4, 3, 2, 1]);
    expect(episodeRangeLabel(0, 35, false)).toBe("1-30");
    expect(episodeRangeLabel(0, 35, true)).toBe("6-35");
    expect(episodeRangeLabel(0, 0, false)).toBe("");
    expect(episodeRangeLabel(9, 35, false)).toBe("");
  });

  it("parseVttCues/parseQosStats：坏时间行跳过、标签剥离、坏统计回零", () => {
    const vtt = [
      "WEBVTT",
      "",
      "00:00:01.000 --> 00:00:03.500",
      "<b>你好</b>",
      "",
      "xx --> yy",
      "坏块",
      "",
      "01:02:03,250 --> 01:02:05,000",
      "第二句",
      "",
      "00:00:06.000 --> 00:00:07.000",
      "",
    ].join("\n");
    expect(parseVttCues(vtt)).toEqual([
      { start: 1, end: 3.5, text: "你好" },
      { start: 3723.25, end: 3725, text: "第二句" },
    ]);
    expect(parseVttCues("")).toEqual([]);
    expect(parseVttCues("没有时间行")).toEqual([]);
    const zero = { sessions: 0, startTotalMs: 0, startCount: 0, bufferCount: 0, bufferTotalMs: 0, errors: 0 };
    expect(parseQosStats(null)).toEqual(zero);
    expect(parseQosStats("{broken")).toEqual(zero);
    expect(parseQosStats(JSON.stringify({ sessions: 3, errors: 1 }))).toEqual({ ...zero, sessions: 3, errors: 1 });
  });

  it("extractVideoSources 异常形状：null/数字/空串/非法 scheme/去重/元数据不误认", () => {
    expect(extractVideoSources(null)).toEqual([]);
    expect(extractVideoSources(42)).toEqual([]);
    expect(extractVideoSources("")).toEqual([]);
    expect(extractVideoSources("ftp://a.com/api")).toEqual([]);
    expect(extractVideoSources([{ name: "甲", api: "https://a.com/api" }, { name: "乙", api: "https://a.com/api" }])).toHaveLength(1);
    // 递归兜底：detail/homepage 是元数据链接，不能当接口源
    expect(extractVideoSources({ site: { name: "站", detail: "https://home.com/", homepage: "https://home.com/" } })).toEqual([]);
    // 名字→地址字典 + enabled:false 保留 + 非法 detailUrl 丢弃
    const dict = extractVideoSources({ api_site: { 源甲: "a.com/api", 源乙: { api: "https://b.com/api", enabled: false, detailUrl: "not-a-url" } } });
    expect(dict).toHaveLength(2);
    expect(dict[0]).toMatchObject({ name: "源甲", api: "https://a.com/api", enabled: true });
    expect(dict[1]).toMatchObject({ name: "源乙", enabled: false, detailUrl: "" });
  });

  it("extractTvboxSources：null、直播去重/非法地址、.m3u 不混入视频源", () => {
    expect(extractTvboxSources(null)).toEqual({ video: [], live: [] });
    const out = extractTvboxSources({
      sites: [
        { name: "视频", api: "https://v.com/api" },
        { name: "误入", api: "https://v.com/list.m3u" },
      ],
      lives: [
        { name: "直播甲", url: "https://l.com/a.m3u", epg: "https://l.com/epg.xml" },
        { name: "重复", url: "https://l.com/a.m3u" },
        { name: "非法", url: "ftp://l.com/b.m3u" },
        "不是对象",
        { url: "https://l.com/c.m3u", enabled: false },
      ],
    });
    expect(out.video.map((s) => s.api)).toEqual(["https://v.com/api"]);
    expect(out.live).toEqual([
      { name: "直播甲", m3u: "https://l.com/a.m3u", epg: "https://l.com/epg.xml", enabled: true },
      { name: "https://l.com/c.m3u", m3u: "https://l.com/c.m3u", epg: "", enabled: false },
    ]);
  });

  it("parseCmsPlayUrl/parseM3u 垃圾输入：空地址段、非 http 频道、200 上限", () => {
    expect(parseCmsPlayUrl(null as any)).toEqual([]);
    expect(parseCmsPlayUrl("第1集$#第2集$  #纯文字")).toEqual([]);
    expect(parseCmsPlayUrl("$https://a.com/1.m3u8")).toEqual([]);
    expect(parseM3u("")).toEqual([]);
    expect(parseM3u('#EXTINF:-1,频道甲\nftp://a.com/x.m3u8\n#EXTINF:-1,频道乙')).toEqual([]);
    const many = ["#EXTM3U", ...Array.from({ length: 205 }, (_, i) => `#EXTINF:-1,频道${i}\nhttps://a.com/${i}.m3u8`)].join("\n");
    expect(parseM3u(many)).toHaveLength(200);
  });

  it("mapImportedVideo/importedVideoId/mapDoubanSubject/enrichCmsVod 边界", () => {
    expect(mapImportedVideo(null)).toBeNull();
    expect(mapImportedVideo({ id: 1, title: "  " })).toBeNull();
    expect(mapImportedVideo({ title: "无 id" })).toBeNull();
    const byTitle = mapImportedVideo({ id: "19967::episode::391", title: "炼气十万年 第391集", poster: "http://a.com/p.jpg" });
    expect(byTitle).toMatchObject({ id: "cms-19967", title: "炼气十万年", currentEpisode: 391, poster: "http://a.com/p.jpg" }); // 第四批保 http
    const byId = mapImportedVideo({ id: "abc::episode::2", title: "某剧" });
    expect(byId).toMatchObject({ id: "imported-abc", currentEpisode: 3 });
    expect(importedVideoId("")).toBe("");
    expect(importedVideoId(null)).toBe("");
    expect(mapDoubanSubject({ id: 9, title: "豆瓣片", cover: "http://img9.doubanio.com/x.jpg", url: "u" }, "tv")).toMatchObject({
      id: "douban-9", category: "电视剧", poster: "https://img2.doubanio.com/x.jpg",
    });
    expect(mapDoubanSubject({ id: 1 }).poster).toBe("");
    const item = { description: "原简介", cast: ["甲"], director: "导", area: "", lang: "", year: "2020", currentUpdate: "更新至1集" };
    expect(enrichCmsVod(item, {})).toMatchObject({ description: "原简介", cast: ["甲"], episodes: 1, videoUrl: "" });
  });

  it("hashLockPassword：确定性、16 位 hex、不同密码不同哈希", () => {
    expect(hashLockPassword("1234")).toBe(hashLockPassword("1234"));
    expect(hashLockPassword("1234")).toMatch(/^[0-9a-f]{16}$/);
    expect(hashLockPassword("1234")).not.toBe(hashLockPassword("1235"));
    expect(hashLockPassword("")).toMatch(/^[0-9a-f]{16}$/);
  });

  it("fetchJson/fetchDouban/fetchLiveChannels：HTTP 错误抛错、无 subjects 抛形状错误不重试、单路清单0频道不占位", async () => {
    (globalThis as any).fetch = jest.fn(async () => ({ ok: false, status: 503, json: async () => ({}), text: async () => "" }));
    await expect(fetchJson("https://a.com/api")).rejects.toThrow("HTTP 503");
    // 新口径（退步4）：subjects 缺失/非数组是形状错误真故障，
    // 抛 __lunaShapeError 且分类器判不重试（旧预期回 [] 作废）；
    // subjects=[] 合法 0 条仍回 []，与形状错误区分
    const doubanFetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" }));
    (globalThis as any).fetch = doubanFetch;
    const shapeErr: any = await fetchDouban("", "movie", "").catch((e: any) => e);
    expect(shapeErr).toBeInstanceOf(Error);
    expect(shapeErr.message).toContain("形状错误");
    expect(shapeErr.__lunaShapeError).toBe(true);
    expect(isRetryableFetchError(shapeErr)).toBe(false);
    expect(doubanFetch).toHaveBeenCalledTimes(1);
    (globalThis as any).fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" }));
    await expect(fetchDouban("", "movie", "")).resolves.toEqual([]);
    (globalThis as any).fetch = jest.fn(async () => ({
      ok: true, status: 200, json: async () => ({}),
      text: async () => "#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nseg.ts",
    }));
    await expect(
      fetchLiveChannels({ id: "l1", name: "单路源", m3u: "https://a.com/live.m3u8", enabled: true }),
    ).resolves.toEqual([]);
    (globalThis as any).fetch = jest.fn(async () => ({ ok: false, status: 404, json: async () => ({}), text: async () => "" }));
    await expect(
      fetchLiveChannels({ id: "l1", name: "单路源", m3u: "https://a.com/live.m3u8", enabled: true }),
    ).rejects.toThrow("HTTP 404");
  });

  it("fetchCmsDetail 回落 ac=detail；resolveWatchlistItems 跳过非 cms id", async () => {
    const calls: string[] = [];
    (globalThis as any).fetch = jest.fn(async (u: string) => {
      calls.push(String(u));
      if (String(u).includes("ac=videolist")) return { ok: true, status: 200, json: async () => ({ list: [] }), text: async () => "" };
      return { ok: true, status: 200, json: async () => ({ list: [{ vod_id: 7, vod_name: "详情片" }] }), text: async () => "" };
    });
    await expect(fetchCmsDetail({ cmsSourceApi: "https://a.com/api/", cmsId: "7" })).resolves.toMatchObject({ vod_name: "详情片" });
    expect(calls[0]).toContain("ac=videolist&ids=7");
    expect(calls[1]).toContain("ac=detail&ids=7");
    (globalThis as any).fetch = jest.fn(async () => { throw new Error("不应被调用"); });
    await expect(resolveWatchlistItems(["douban-1", "imported-x"], [])).resolves.toEqual([]);
  });
});

// ------------------------------------------------------------ DataConfig 导入
describe("applyImportedConfig 异常输入", () => {
  it("空数组/原始值：ok=false、计数全零、不写任何源", () => {
    for (const bad of [[], "纯文本", 42, true]) {
      const ctx = makeCtx();
      expect(applyImportedConfig(ctx, bad)).toEqual({ ok: false, video: 0, live: 0, fav: 0, hist: 0, rejectedHttp: 0 });
      expect(ctx.setVideoSources).not.toHaveBeenCalled();
      expect(ctx.setLiveSources).not.toHaveBeenCalled();
    }
  });

  // 回归守卫：parsed=null（导入 JSON "null"）曾因 parsed.live 未判空抛 TypeError，已修。
  it("null 输入回 ok=false 而非抛错", () => {
    expect(applyImportedConfig(makeCtx(), null)).toEqual({ ok: false, video: 0, live: 0, fav: 0, hist: 0, rejectedHttp: 0 });
  });

  it("settings 字段类型全错：逐项不生效，密码哈希与代理绝不导入", () => {
    const ctx = makeCtx();
    const out = applyImportedConfig(ctx, {
      version: 2,
      sources: [],
      settings: {
        themeMode: "neon",
        appLocale: 123,
        autoPlayNext: "yes",
        loopPlayback: 1,
        quality: "",
        playbackSpeed: -2,
        defaultSubtitleUrl: "",
        recentSubtitleUrls: "not-array",
        doubanDisplayType: "book",
        doubanMovieTags: "not-array",
        accessPasswordHash: "deadbeef",
        accessPasswordSalt: "salt",
        proxyBaseUrl: "https://proxy.example.com",
        hlsProxyBaseUrl: "https://proxy.example.com",
      },
    });
    expect(out).toEqual({ ok: true, video: 0, live: 0, fav: 0, hist: 0, rejectedHttp: 0 });
    expect(ctx.setThemeMode).not.toHaveBeenCalled();
    expect(ctx.setLangSetting).not.toHaveBeenCalled();
    expect(ctx.setAutoPlay).not.toHaveBeenCalled();
    expect(ctx.setSpeed).not.toHaveBeenCalled();
    expect(ctx.setQuality).not.toHaveBeenCalled();
    expect(ctx.setLockHash).not.toHaveBeenCalled();
    expect(ctx.setNetworkProxy).not.toHaveBeenCalled();
  });

  it("settings 别名字段：appThemeMode/language/hideBuiltIn/hlsAdFilter/adFilters 类型映射", () => {
    const ctx = makeCtx();
    applyImportedConfig(ctx, {
      sources: [],
      settings: {
        appThemeMode: "light",
        language: "zh-Hant",
        hideBuiltInAdultSources: true,
        hlsAdFilterEnabled: true,
        adFilters: [
          { pattern: "ads.example.com", type: "domain" },
          { value: "/banner/", type: "urlPattern", enabled: false },
          { content: "博彩", type: "keyword" },
          { pattern: 42 },
          "不是对象",
          null,
        ],
      },
    });
    expect(ctx.setThemeMode).toHaveBeenCalledWith("light");
    expect(ctx.setLangSetting).toHaveBeenCalledWith("zh-TW");
    expect(ctx.setHideAdultSource).toHaveBeenCalledWith(true);
    expect(ctx.setAdFilter).toHaveBeenCalledWith(true);
    expect(ctx.setFilterRules).toHaveBeenCalledWith([
      { content: "ads.example.com", type: "域名", enabled: true },
      { content: "/banner/", type: "URL 规则", enabled: false },
      { content: "博彩", type: "关键词", enabled: true },
    ]);
  });

  it("重复源不计数、空源不落盘、搜索历史同词取新者、混合收藏逐项过滤", () => {
    const existing = { id: "v1", name: "已有", api: "https://a.com/api", enabled: true };
    const ctx = makeCtx({
      videoSources: [existing],
      searchHistory: [{ keyword: "旧词", searchedAt: 100 }],
    });
    const out = applyImportedConfig(ctx, {
      version: 2,
      sources: [
        { name: "重复", api: "https://a.com/api" },
        { name: "新源", api: "https://b.com/api" },
      ],
      live: { sources: [{ name: "直播", url: "https://l.com/a.m3u" }, { name: "重复直播", url: "https://l.com/a.m3u" }, { name: "无地址" }] },
      searchHistory: [
        { keyword: "旧词", searchedAt: 50 },
        { keyword: "新词", searchedAt: 200 },
        { keyword: 42 },
        null,
      ],
      favorites: ["123", "", { id: 9, title: "收藏片" }, { noTitle: true }, null],
      history: [{ video: { id: 5, title: "历史片" }, watchedAt: "not-a-date" }, { noVideo: true }, "垃圾"],
    });
    expect(out.video).toBe(1);
    expect(out.live).toBe(1);
    expect(out.hist).toBe(1);
    expect(ctx.setSearchHistory).toHaveBeenCalledWith([
      { keyword: "新词", searchedAt: 200 },
      { keyword: "旧词", searchedAt: 100 },
    ]);
    const histArg = (ctx.setWatchHistory as any).mock.calls[0][0];
    expect(histArg).toHaveLength(1);
    expect(histArg[0]).toMatchObject({ id: "cms-5", title: "历史片", progress: 0 });
    expect(histArg[0].watchedAt).toBeUndefined();
  });
});

// ------------------------------------------------------------- Sources 组件级
describe("Sources 表单校验分支", () => {
  it("VideoSourcePage：空名/非法 URL/重复 API 各自 Toast 且不落盘", async () => {
    const ctx = makeCtx({ videoSources: [{ id: "v1", name: "已有", api: "https://a.com/api", enabled: true }] });
    const ui = await render(<VideoSourcePage ctx={ctx} />);
    await fireEvent.press(ui.getByLabelText("添加视频源"));
    await fireEvent.press(ui.getByLabelText("保存"));
    expect(ctx.showToast).toHaveBeenLastCalledWith("请填写源名称与 API 地址");
    await fireEvent.changeText(ui.getByLabelText("源名称"), "新源");
    await fireEvent.changeText(ui.getByLabelText("API 地址"), "a.com/api");
    await fireEvent.press(ui.getByLabelText("保存"));
    expect(ctx.showToast).toHaveBeenLastCalledWith("API 地址需以 http:// 或 https:// 开头");
    await fireEvent.changeText(ui.getByLabelText("API 地址"), "https://a.com/api");
    await fireEvent.press(ui.getByLabelText("保存"));
    expect(ctx.showToast).toHaveBeenLastCalledWith("该 API 地址已存在");
    expect(ctx.setVideoSources).not.toHaveBeenCalled();
  });

  it("LiveSourcePage：空名/非法订阅地址/重复订阅各自 Toast 且不落盘", async () => {
    const ctx = makeCtx({ liveSources: [{ id: "l1", name: "已有", m3u: "https://l.com/a.m3u", enabled: true }] });
    const ui = await render(<LiveSourcePage ctx={ctx} />);
    await fireEvent.press(ui.getByLabelText("添加直播源"));
    await fireEvent.press(ui.getByLabelText("保存"));
    expect(ctx.showToast).toHaveBeenLastCalledWith("请填写源名称与订阅地址");
    await fireEvent.changeText(ui.getByLabelText("源名称"), "新直播");
    await fireEvent.changeText(ui.getByLabelText("M3U 订阅地址"), "l.com/a.m3u");
    await fireEvent.press(ui.getByLabelText("保存"));
    expect(ctx.showToast).toHaveBeenLastCalledWith("订阅地址需以 http:// 或 https:// 开头");
    await fireEvent.changeText(ui.getByLabelText("M3U 订阅地址"), "https://l.com/a.m3u");
    await fireEvent.press(ui.getByLabelText("保存"));
    expect(ctx.showToast).toHaveBeenLastCalledWith("该订阅地址已存在");
    expect(ctx.setLiveSources).not.toHaveBeenCalled();
  });

  it("TvboxPage：空粘贴/粘贴链接/无源 JSON/空 URL/非法 scheme 各自 Toast", async () => {
    const ctx = makeCtx();
    const ui = await render(<TvboxPage ctx={ctx} />);
    await fireEvent.press(ui.getByLabelText("导入 TVBox 配置"));
    await fireEvent.press(ui.getByLabelText("导入 JSON"));
    expect(ctx.showToast).toHaveBeenLastCalledWith("请先粘贴 JSON 内容");
    await fireEvent.changeText(ui.getByLabelText("粘贴 JSON 文本"), "https://example.com/config.json");
    await fireEvent.press(ui.getByLabelText("导入 JSON"));
    expect(ctx.showToast).toHaveBeenLastCalledWith("粘贴内容是链接，请用「从 URL 导入」");
    await fireEvent.changeText(ui.getByLabelText("粘贴 JSON 文本"), JSON.stringify({ sites: [], lives: [] }));
    await fireEvent.press(ui.getByLabelText("导入 JSON"));
    expect(ctx.showToast).toHaveBeenLastCalledWith("未识别到 TVBox 源");
    await fireEvent.press(ui.getByLabelText("从 URL 导入"));
    expect(ctx.showToast).toHaveBeenLastCalledWith("请输入配置链接");
    await fireEvent.changeText(ui.getByLabelText("配置 URL"), "example.com/config.json");
    await fireEvent.press(ui.getByLabelText("从 URL 导入"));
    expect(ctx.showToast).toHaveBeenLastCalledWith("配置链接需以 http:// 或 https:// 开头");
    expect(ctx.setVideoSources).not.toHaveBeenCalled();
    expect(ctx.setLiveSources).not.toHaveBeenCalled();
    expect(ctx.setTvboxSubs).not.toHaveBeenCalled();
  });
});

// -------------------------------------------------------------- Profile 密码
describe("LockPage 密码校验分支", () => {
  it("设置模式：太短/两次不一致不落盘，一致才写哈希", async () => {
    const ctx = makeCtx({ lockHash: null });
    const ui = await render(<LockPage ctx={ctx} />);
    await fireEvent.press(ui.getByLabelText("设置访问密码"));
    await fireEvent.changeText(ui.getByLabelText("新密码"), "123");
    await fireEvent.changeText(ui.getByLabelText("确认新密码"), "123");
    await fireEvent.press(ui.getByLabelText("保存"));
    expect(ctx.showToast).toHaveBeenLastCalledWith("密码至少 4 位");
    await fireEvent.changeText(ui.getByLabelText("新密码"), "1234");
    await fireEvent.changeText(ui.getByLabelText("确认新密码"), "5678");
    await fireEvent.press(ui.getByLabelText("保存"));
    expect(ctx.showToast).toHaveBeenLastCalledWith("两次输入的密码不一致");
    expect(ctx.setLockHash).not.toHaveBeenCalled();
    await fireEvent.changeText(ui.getByLabelText("确认新密码"), "1234");
    await fireEvent.press(ui.getByLabelText("保存"));
    expect(ctx.setLockHash).toHaveBeenCalledWith(hashLockPassword("1234"));
    expect(ctx.showToast).toHaveBeenLastCalledWith("访问密码已设置");
  });

  it("修改模式：当前密码错误先拦下，正确后仍校验两次一致", async () => {
    const ctx = makeCtx({ lockHash: hashLockPassword("old-pass") });
    const ui = await render(<LockPage ctx={ctx} />);
    await fireEvent.press(ui.getByLabelText("修改密码"));
    await fireEvent.changeText(ui.getByLabelText("当前密码"), "wrong");
    await fireEvent.changeText(ui.getByLabelText("新密码"), "new-pass");
    await fireEvent.changeText(ui.getByLabelText("确认新密码"), "new-pass");
    await fireEvent.press(ui.getByLabelText("保存"));
    expect(ctx.showToast).toHaveBeenLastCalledWith("当前密码不正确");
    expect(ctx.setLockHash).not.toHaveBeenCalled();
    await fireEvent.changeText(ui.getByLabelText("当前密码"), "old-pass");
    await fireEvent.changeText(ui.getByLabelText("确认新密码"), "other-pass");
    await fireEvent.press(ui.getByLabelText("保存"));
    expect(ctx.showToast).toHaveBeenLastCalledWith("两次输入的密码不一致");
    expect(ctx.setLockHash).not.toHaveBeenCalled();
  });
});
