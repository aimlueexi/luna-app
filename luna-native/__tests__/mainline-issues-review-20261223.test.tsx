// QA 用例（审查整改轮，2026-12-23 主线 5 问题修复后代码审查 H1/M1/L1-L4，修前应红）
// 方案 ~/workspace/proactivity/2026-12-23-mainline-issues/architect-scheme.md
// 审查发现契约（本文件，只锁结果不锁实现机制）：
// H1 换源池：首波 8 候选搜索挂死时，hedge 必须及时启动下一波，
//    第 9-16 候选在池启动后 3s 内真正发出请求并可胜出（不得等首波
//    搜索段挂满才轮到、整池预算内零请求）；
//    hedge 窗口内不 abort 首波（既有用例口径保留）。池内搜索段不得
//    吃满池预算饿死详情段：list 命中后 videolist 回落挂死时，须给
//    详情段留出时间，详情命中在池预算内胜出。
// M1 搜索 srcCount 按「不同源」计数：同一源返回多条同片名+年份重复
//    条目只算 1 个源，不得虚增。
// L1 混合组（云播集+m3u8 集同组）选中后云播集不得保留喂播放器：
//    只留 m3u8 集（集名保留），episodes/probe 首集同口径；全云播组
//    （2026-12-23 Low2 修订：过滤留空位保集号，契约见
//    low2-episode-index-20261223.test.ts 头注，本节断言同步）
//    回落保留不变（保护基线在既有 unit 文件）。
// L2 .m3u8 只认路径后缀：query/fragment 里含 .m3u8 的云播页地址
//    不得误判为直链（isM3u8Url/选组同口径）；路径 .m3u8 带
//    query/fragment 仍是直链。
// L3 区头计数同轮单调：渐进上屏 contributing 只增不减，空源后到
//    落定不回退、不跳源名。（分拣注：原「计数下限不写回搜索缓存」
//    依赖 perf100x 搜索缓存先显/落盘，主线无该行为，已改同轮
//    渐进等价覆盖；缓存落盘口径随 perf 分支走。）
// L4 可测部分：池候选日志分段/结果准确（search/detail ×
//    unsupported/no-hit/winner）且不记接口地址。死代码/注释清理
//    不可测，由审查复核，不在此锁。
// ④ 方案 A 单行区头/无跳过行见 search-head-20261223.test.tsx；
//    本文件区头断言已同步为右「N 个结果 · M 个源」。
// 性能：deferred 门控+假时钟推进预算，无固定真实 sleep。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App, { __setSearchDebounceMsForTest } from "../App";
import { isM3u8Url, mapCmsVod, parseCmsPlayUrl, setProxyBases, setSourceRoutes } from "../src/data";
import { firstEpisodeUrl } from "../src/probe";
import { clearFeedbackLogs, getFeedbackLogs, setFeedbackEnabled } from "../src/feedbackLog";
import { installFetch, unwrapProxyUrl } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const mockPlayer: any = {
  currentTime: 0, duration: 100, bufferedPosition: 0, volume: 1, muted: false,
  playbackRate: 1, loop: false, maxResolution: null, subtitleTrack: null,
  availableVideoTracks: [], availableSubtitleTracks: [],
  play: jest.fn(), pause: jest.fn(), replace: jest.fn(), replay: jest.fn(),
  seekBy: jest.fn(), addListener: jest.fn(() => ({ remove: jest.fn() })),
};
jest.mock("expo-video", () => {
  const React = require("react");
  const { View } = require("react-native");
  return {
    useVideoPlayer: jest.fn((_src: any, setup?: any) => {
      if (setup) setup(mockPlayer);
      return mockPlayer;
    }),
    VideoView: React.forwardRef((props: any, ref: any) => {
      React.useImperativeHandle(ref, () => ({
        enterFullscreen: jest.fn(), exitFullscreen: jest.fn(),
        startPictureInPicture: jest.fn(), stopPictureInPicture: jest.fn(),
      }));
      return <View {...props} />;
    }),
    isPictureInPictureSupported: () => false,
  };
});

const jsonRes = (body: any, status = 200) => ({
  ok: status >= 200 && status < 300, status,
  json: async () => body, text: async () => JSON.stringify(body),
});
const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
};
const hangUntilAbort = (init?: any) =>
  new Promise((_res, rej) => {
    const sig = init?.signal;
    if (sig?.aborted) rej(Object.assign(new Error("aborted"), { name: "AbortError" }));
    else sig?.addEventListener?.("abort", () =>
      rej(Object.assign(new Error("aborted"), { name: "AbortError" })));
  });
const gated = (gate: ReturnType<typeof deferred<any>>, init?: any) =>
  Promise.race([gate.promise, hangUntilAbort(init)]);

const m3u8Eps = (host: string, n = 3) =>
  Array.from({ length: n }, (_, i) => `第${i + 1}集$https://${host}/${i + 1}/index.m3u8`).join("#");
const TITLE = "主线测试剧";
const vod = (id: number, extra: any = {}) => ({
  vod_id: id, vod_name: TITLE, vod_pic: "https://img.example.com/p.jpg",
  type_name: "电视剧", vod_year: 2024, vod_actor: "张三", vod_content: "简介",
  vod_play_url: m3u8Eps("cdn.example.com"), ...extra,
});

type Entry = { u: string; aborted: boolean };
let requested: Entry[] = [];
let rule: ((u: string, init?: any) => any) | null = null;
const hostOf = (u: string) => /https:\/\/([^/]+)\//.exec(u)?.[1] || "";
const mockFetch = jest.fn(async (url: string, init?: any) => {
  const u = unwrapProxyUrl(String(url));
  const entry: Entry = { u, aborted: false };
  requested.push(entry);
  const sig = init?.signal;
  if (sig?.aborted) entry.aborted = true;
  else sig?.addEventListener?.("abort", () => { entry.aborted = true; });
  if (rule) {
    const r = rule(u, init);
    if (r !== undefined) return r;
  }
  if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
  if (u.includes("wd=")) return jsonRes({ list: [] });
  if (u.includes("ids=")) return jsonRes({ list: [vod(701)] });
  if (u.includes("ac=list") || u.includes("ac=videolist")) {
    return jsonRes({ list: [vod(701)], class: [{ type_id: 2, type_name: "电视剧" }], pagecount: 1 });
  }
  if (u.endsWith(".m3u8")) return { ok: true, status: 200, json: async () => ({}), text: async () => "#EXTM3U\n#EXTINF:10,\nseg1.ts" };
  if (u.endsWith(".ts")) return { ok: true, status: 206, json: async () => ({}), text: async () => "\x47\x40\x00\x10segment" }; // CR-20261231 验可播：分片须非空 TS 字节，空体判 unknown
  return jsonRes({}, 404);
});

const src = (id: string, host: string, extra: any = {}) => ({
  id, name: `源${id}`, api: `https://${host}/api`, enabled: true, ...extra,
});
const histItem = {
  id: "cms-701", title: TITLE, poster: "https://img.example.com/p.jpg",
  category: "电视剧", progress: 40, currentEpisode: 2, episodes: 3, year: "2024",
  watchedAt: Date.now(), timeLeft: "", cmsId: "701",
  cmsSourceApi: "https://cms-a.example.com/api", cmsSourceName: "源A",
};
async function seed(opts: {
  sources?: any[]; history?: any[]; extra?: Record<string, any>;
} = {}) {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-video-sources", JSON.stringify(opts.sources ?? [
    src("A", "cms-a.example.com", { isDefault: true }),
    src("B", "cms-b.example.com"),
    src("C", "cms-c.example.com"),
  ]));
  await AsyncStorage.setItem("luna-watch-history", JSON.stringify(opts.history ?? [histItem]));
  for (const [k, v] of Object.entries(opts.extra ?? {})) {
    await AsyncStorage.setItem(k, typeof v === "string" ? v : JSON.stringify(v));
  }
}

beforeEach(async () => {
  __setSearchDebounceMsForTest(0);
  requested = [];
  rule = null;
  await seed();
  installFetch(mockFetch as any);
  mockPlayer.replace.mockClear();
});
afterEach(async () => {
  __setSearchDebounceMsForTest(500);
  setProxyBases("", "");
  setSourceRoutes({});
  jest.useRealTimers();
  jest.restoreAllMocks();
  await act(async () => { cleanup(); });
});

const useFake = () =>
  jest.useFakeTimers({
    doNotFake: ["requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
      "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime"] as any,
  });
const advance = async (ms: number) => {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  await act(async () => {});
};
const playedUri = (): string[] =>
  mockPlayer.replace.mock.calls.map((c: any[]) => String(c[0]?.uri || c[0] || ""));

describe("H1 换源池下一波启动 / 搜索段不饿死详情", () => {
  it("首波 worker4 候选搜索挂死：下一波候选在池启动后 3s 内发出请求并胜出", async () => {
    const sources = [src("A", "cms-a.example.com", { isDefault: true }),
      ...Array.from({ length: 16 }, (_, i) => src(`P${i}`, `cms-p${i}.example.com`))];
    await seed({ sources });
    // 按实际请求顺序判定首波：第六批 worker=4，前 4 个不同池源
    // 搜索挂死，下一波候选一旦真正发出请求即命中 m3u8（健康序
    // 变化不影响判定）
    const poolHosts: string[] = [];
    rule = (u, init) => {
      if (u.includes("cms-a") && u.includes("ids=")) return hangUntilAbort(init);
      if (u.includes("wd=")) {
        const h = hostOf(u);
        if (!poolHosts.includes(h)) poolHosts.push(h);
        return poolHosts.indexOf(h) < 4
          ? hangUntilAbort(init)
          : jsonRes({ list: [vod(801, { vod_play_url: m3u8Eps("win.example.com") })] });
      }
      return undefined;
    };
    const u = await render(<App />);
    await waitFor(() => u.getByLabelText("继续播"), { timeout: 6000 });
    requested = [];
    poolHosts.length = 0;
    useFake();
    await act(async () => { fireEvent.press(u.getByLabelText("继续播")); });
    await advance(600); // 对冲到点，池启动，首波在途
    const firstWave = requested.filter((e) => e.u.includes("wd="));
    expect(firstWave.length).toBeGreaterThan(0);
    await advance(1100); // hedge 窗口内不 abort 首波（保护基线）
    expect(firstWave.filter((e) => e.aborted)).toEqual([]);
    // 池启动后 3s 内下一波必须已发出请求并胜出：hedge（600-1000ms）
    // 是下一波启动节拍，不得等首波搜索段超时（list 腿 4.8s/整段 8s）
    // 才轮到下一波候选（审查 H1：hedge 未启动下一波、零请求；
    // 第六批下一波节拍 1.5 秒，此窗内必已发出）
    await advance(1900);
    expect(poolHosts.length).toBeGreaterThanOrEqual(5);
    expect(u.queryByTestId("player-video-view")).toBeTruthy();
    expect(playedUri().some((x) => x.includes("win.example.com/2/index.m3u8"))).toBe(true);
  });

  it("搜索段回落挂死不吃满预算：详情段留出时间并在池预算内胜出", async () => {
    // B：ac=list 命中但缺 pic/year（触发 videolist 回落）且无集表，
    // 回落腿挂死；详情 ids 立即返回 m3u8。搜索段若吃满 8s 池预算，
    // 详情 remain=0 永不发出，整池超时（审查 H1 后半）
    rule = (u, init) => {
      if (u.includes("cms-a") && u.includes("ids=")) return hangUntilAbort(init);
      if (u.includes("cms-b") && u.includes("ac=list") && u.includes("wd=")) {
        return jsonRes({ list: [vod(801, { vod_pic: "", vod_year: 0, vod_play_url: "" })] });
      }
      if (u.includes("cms-b") && u.includes("ac=videolist") && u.includes("wd=")) {
        return hangUntilAbort(init);
      }
      if (u.includes("cms-b") && u.includes("ids=")) {
        return jsonRes({ list: [vod(801, { vod_play_url: m3u8Eps("bwin.example.com") })] });
      }
      if (u.includes("wd=")) return jsonRes({ list: [] });
      return undefined;
    };
    const u = await render(<App />);
    await waitFor(() => u.getByLabelText("继续播"), { timeout: 6000 });
    requested = [];
    useFake();
    await act(async () => { fireEvent.press(u.getByLabelText("继续播")); });
    await advance(600); // 池启动
    await advance(6000); // 池已跑 6s，仍在 8s 预算内
    expect(requested.some((e) => e.u.includes("cms-b") && e.u.includes("ids="))).toBe(true);
    expect(u.queryByTestId("player-video-view")).toBeTruthy();
    expect(playedUri().some((x) => x.includes("bwin.example.com/2/index.m3u8"))).toBe(true);
  });
});

describe("M1 搜索同源重复合并单行（零计数）", () => {
  const search = async () => {
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("搜索"));
    await fireEvent.changeText(u.getByLabelText(/搜索片名/), TITLE);
    return u;
  };

  it("同源 2 条重复 + 另一源 1 条：合并单行不虚增", async () => {
    await seed({ history: [] });
    rule = (u) => {
      if (!u.includes("wd=")) return undefined;
      if (u.includes("cms-a")) return jsonRes({ list: [vod(701), vod(702)] });
      if (u.includes("cms-b")) return jsonRes({ list: [vod(801)] });
      return jsonRes({ list: [] });
    };
    const u = await search();
    await waitFor(() => u.getByText(TITLE), { timeout: 6000 });
    expect(u.getAllByTestId(/^search-row-/)).toHaveLength(1); // 合并单行
    expect(u.queryByText(/\d+ 个结果/)).toBeNull(); // 零计数
    expect(u.getByText(/2024 · 电视剧/)).toBeTruthy();
    expect(u.queryByText(/个源/)).toBeNull();
    expect(u.queryByText(/3 个源/)).toBeNull();
  });

  it("仅同源 3 条重复：合并单行、零计数", async () => {
    await seed({ history: [] });
    rule = (u) => {
      if (!u.includes("wd=")) return undefined;
      if (u.includes("cms-a")) return jsonRes({ list: [vod(701), vod(702), vod(703)] });
      return jsonRes({ list: [] });
    };
    const u = await search();
    await waitFor(() => u.getByText(TITLE), { timeout: 6000 });
    expect(u.getAllByTestId(/^search-row-/)).toHaveLength(1); // 合并单行
    expect(u.queryByText(/\d+ 个结果/)).toBeNull(); // 零计数
    expect(u.getByText(/2024 · 电视剧/)).toBeTruthy();
    expect(u.queryByText(/个源/)).toBeNull();
    expect(u.queryByText(/3 个源/)).toBeNull();
  });
});

describe("L1 混合组云播集不保留（Low2 留空位保集号）", () => {
  const MIXED = "第1集$https://yun.example.com/play/ep1"
    + "#第2集$https://cdn.example.com/2/index.m3u8"
    + "#第3集$https://cdn.example.com/3/index.m3u8";

  it("单混合组：云播集清地址留空位，集名/位置保留，不喂播放器", () => {
    expect(parseCmsPlayUrl(MIXED)).toEqual([
      { name: "第1集", url: "" },
      { name: "第2集", url: "https://cdn.example.com/2/index.m3u8" },
      { name: "第3集", url: "https://cdn.example.com/3/index.m3u8" },
    ]);
  });

  it("混合组胜纯 m3u8 小组时同样过滤云播集；probe 首集为 m3u8", () => {
    const raw = `${MIXED}$$$${m3u8Eps("pure.example.com", 1)}`;
    const eps = parseCmsPlayUrl(raw);
    expect(eps.map((e) => e.url)).toEqual([
      "",
      "https://cdn.example.com/2/index.m3u8",
      "https://cdn.example.com/3/index.m3u8",
    ]);
    expect(firstEpisodeUrl(MIXED)).toBe("https://cdn.example.com/2/index.m3u8");
  });

  it("mapCmsVod episodes=原集数，episodeUrls 空位保集号", () => {
    const item = mapCmsVod(
      { vod_id: 701, vod_name: TITLE, vod_year: 2024, vod_play_url: MIXED },
      "源A", "https://cms-a.example.com/api",
    );
    expect(item.episodes).toBe(3);
    expect(item.episodeUrls).toEqual([
      "",
      "https://cdn.example.com/2/index.m3u8",
      "https://cdn.example.com/3/index.m3u8",
    ]);
    expect(item.videoUrl).toBe("https://cdn.example.com/2/index.m3u8");
  });
});

describe("L2 query/fragment 含 .m3u8 不误判直链", () => {
  it("isM3u8Url 只认路径后缀", () => {
    expect(isM3u8Url("https://yun.example.com/play?file=ep1.m3u8")).toBe(false);
    expect(isM3u8Url("https://yun.example.com/play?next=/x/index.m3u8")).toBe(false);
    expect(isM3u8Url("https://yun.example.com/play#ep1.m3u8")).toBe(false);
    expect(isM3u8Url("https://yun.example.com/play.m3u8.html")).toBe(false);
    // 路径真 .m3u8 带 query/fragment/大写仍是直链（保护基线）
    expect(isM3u8Url("https://cdn.example.com/1/index.m3u8?token=abc")).toBe(true);
    expect(isM3u8Url("https://cdn.example.com/1.M3U8#t=10")).toBe(true);
    expect(isM3u8Url("https://cdn.example.com/1/index.m3u8")).toBe(true);
  });

  it("选组：query 含 .m3u8 的云播组不胜真 m3u8 组", () => {
    const fake = "第1集$https://yun.example.com/play?file=ep1.m3u8"
      + "#第2集$https://yun.example.com/play?file=ep2.m3u8"
      + "#第3集$https://yun.example.com/play?file=ep3.m3u8";
    const eps = parseCmsPlayUrl(`${fake}$$$${m3u8Eps("cdn.example.com", 2)}`);
    expect(eps.map((e) => e.url)).toEqual([
      "https://cdn.example.com/1/index.m3u8",
      "https://cdn.example.com/2/index.m3u8",
    ]);
    expect(firstEpisodeUrl(`${fake}$$$${m3u8Eps("cdn.example.com", 2)}`))
      .toBe("https://cdn.example.com/1/index.m3u8");
  });

  it("全组仅 query 含 .m3u8：按无直链回落第一组不丢集（保护基线）", () => {
    const fake = "第1集$https://yun.example.com/play?file=ep1.m3u8";
    expect(parseCmsPlayUrl(fake)).toEqual([
      { name: "第1集", url: "https://yun.example.com/play?file=ep1.m3u8" },
    ]);
  });
});

describe("L3 搜索渐进合并单行不回退", () => {
  it("A 先到单行、B 后到仍单行、C 空落定不回退不跳源名", async () => {
    await seed({ history: [] });
    const bGate = deferred<any>();
    const cGate = deferred<any>();
    rule = (u, init) => {
      if (!u.includes("wd=")) return undefined;
      if (u.includes("cms-a")) return jsonRes({ list: [vod(701)] });
      if (u.includes("cms-b")) return gated(bGate, init).then(() => jsonRes({ list: [vod(801)] }));
      if (u.includes("cms-c")) return gated(cGate, init).then(() => jsonRes({ list: [] }));
      return jsonRes({ list: [] });
    };
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("搜索"));
    await fireEvent.changeText(u.getByLabelText(/搜索片名/), TITLE);
    // A 先到：同名合并单行已上屏（零文案，以行上屏为渐进同步点）
    await waitFor(() => expect(u.getAllByTestId(/^search-row-/)).toHaveLength(1),
      { timeout: 6000 });
    await act(async () => { bGate.resolve(null); });
    await act(async () => { cGate.resolve(null); });
    // 全源落定：仍合并单行、零计数（C 空不回退、不显源名）
    await waitFor(() => expect(u.getAllByTestId(/^search-row-/)).toHaveLength(1),
      { timeout: 6000 });
    expect(u.queryByText(/\d+ 个结果|\d+ 个源/)).toBeNull();
    expect(u.queryByText(/源站结果|源A|源B/)).toBeNull();
  });
});

describe("L4 池候选日志分段（可测部分）", () => {
  it("search/detail 段与 unsupported/no-hit/winner 结果准确且脱敏", async () => {
    await seed({
      sources: [
        src("A", "cms-a.example.com", { isDefault: true }),
        src("B", "cms-b.example.com"),
        src("C", "cms-c.example.com"),
        src("D", "cms-d.example.com"),
      ],
    });
    setFeedbackEnabled(true);
    await clearFeedbackLogs();
    const dGate = deferred<any>();
    rule = (u, init) => {
      if (u.includes("cms-a") && u.includes("ids=")) return jsonRes({ list: [] });
      if (u.includes("cms-b") && u.includes("wd=")) {
        return jsonRes({ list: [vod(801, { vod_play_url: "" })] });
      }
      if (u.includes("cms-b") && u.includes("ids=")) return jsonRes({ list: [] });
      if (u.includes("cms-b") && u.includes("ac=detail")) return jsonRes({ list: [] });
      if (u.includes("cms-c") && u.includes("wd=")) {
        return jsonRes({ list: [], msg: "暂不支持搜索" });
      }
      if (u.includes("cms-d") && u.includes("wd=")) {
        return jsonRes({ list: [vod(901, { vod_play_url: "" })] });
      }
      if (u.includes("cms-d") && u.includes("ids=")) {
        return gated(dGate, init).then(() =>
          jsonRes({ list: [vod(901, { vod_play_url: m3u8Eps("dwin.example.com") })] }));
      }
      if (u.includes("wd=")) return jsonRes({ list: [] });
      return undefined;
    };
    const u = await render(<App />);
    await waitFor(() => u.getByLabelText("继续播"), { timeout: 6000 });
    await clearFeedbackLogs();
    await fireEvent.press(u.getByLabelText("继续播"));
    const poolLogs = () => getFeedbackLogs().map((e) => e.message)
      .filter((m) => m.includes("池候选"));
    // B/C 先落定再放行 D 胜出，避免赢家 settle abort 掉待验日志
    await waitFor(() => {
      expect(poolLogs().some((m) => m.includes("源=源B"))).toBe(true);
      expect(poolLogs().some((m) => m.includes("源=源C"))).toBe(true);
    }, { timeout: 6000 });
    await act(async () => { dGate.resolve(null); });
    await waitFor(() => u.getByTestId("player-video-view"), { timeout: 6000 });
    const logs = poolLogs();
    expect(logs.some((m) => /源=源B 段=detail 结果=no-hit/.test(m))).toBe(true);
    expect(logs.some((m) => /源=源C 段=search 结果=unsupported/.test(m))).toBe(true);
    expect(logs.some((m) => /源=源D 段=detail 结果=winner/.test(m))).toBe(true);
    // 脱敏：不记接口地址
    expect(logs.some((m) => m.includes("example.com/api"))).toBe(false);
  });
});
