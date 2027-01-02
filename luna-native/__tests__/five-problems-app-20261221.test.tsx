// QA 用例（测试先行，2026-12-21 五问题整批·App 集成层）
// 变更单/方案/原型见 five-problems-unit-20261221.test.tsx 头注；Lu 确认
// D1 池预算（基线更新 2026-12-23 主线①b：2 秒→8 秒，池内两段串行
// 手机代理路径物理进不了 2 秒）、D2 重试慢源保留 8 秒、D3 父签竞速
// 并发 2+递补、D4 loading 无切换钮、D5 失败原因分粒度、失败态保留
// 顶栏+控制行置灰。本文件锁行为/时序/日志，不绑内部模块名：
// P1 首页豆瓣行直连胜出上屏+路由日志；P2 全入口 auto 取址 600ms 对冲
// 换源池（已知慢立即启动、纯健康序、年份/目标集/成人/熔断/不支持
// 搜索排除、健康账记账、默认 flag 不变、迟到不抢页）；P3 三按钮点击/
// 结果日志、落失败后 busy 复位可再点、连点只一次尝试；P4 父签聚合
// 子签合并去重/成人子签过滤/部分失败上屏/全空与含失败分级/虚拟分页
// 无重复无跳条/竞速并发 2+递补/环形 pid 不死循环；子签与无 pid 签
// 单查不变（保护基线）。
// 性能：deferred 门控+假时钟推进预算，条件等待，无固定真实 sleep
// （仅 waitFor 超时上限）。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App from "../App";
import { setProxyBases, setSourceRoutes } from "../src/data";
import { getFeedbackLogs, resetFeedbackState, setFeedbackEnabled } from "../src/feedbackLog";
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
  json: async () => body, text: async () => "",
});
const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: any) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const hangUntilAbort = (init?: any) =>
  new Promise((_res, rej) => {
    const sig = init?.signal;
    if (sig?.aborted) rej(new Error("AbortError"));
    else sig?.addEventListener?.("abort", () => rej(new Error("AbortError")));
  });

const eps = (host: string, n = 3) =>
  Array.from({ length: n }, (_, i) => `第${i + 1}集$https://${host}/${i + 1}.m3u8`).join("#");
const vod = (id: number, name: string, host: string, extra: any = {}) => ({
  vod_id: id, vod_name: name, vod_pic: `https://img.example.com/${id}.jpg`,
  type_name: "电视剧", vod_year: 2024, vod_actor: "张三", vod_content: "简介",
  vod_play_url: eps(host), ...extra,
});
const TITLE = "五问题测试剧";
const vodA = vod(701, TITLE, "a.com");
const vodB = vod(801, TITLE, "b.com");
const homeVod = vod(702, "普通片", "a.com");

// ---- 可变 mock 规则（每例重置）----
let aMode: "gate" | "fail" | "ok" = "gate";
let aGate = deferred<any>();
let searchRule: ((host: string, u: string, init?: any) => any) | null = null;
let categoryRule: ((u: string, init?: any) => any) | null = null;
let doubanRule: ((raw: string, u: string, init?: any) => any) | null = null;
let requested: string[] = [];

const hostOf = (u: string) => {
  const m = /https:\/\/([^/]+)\//.exec(u);
  return m ? m[1] : "";
};
const mockFetch = jest.fn(async (url: string, init?: any) => {
  const raw = String(url);
  const u = unwrapProxyUrl(raw);
  requested.push(u);
  if (u.includes("search_subjects")) {
    if (doubanRule) return doubanRule(raw, u, init);
    return jsonRes({ subjects: [] });
  }
  if (categoryRule) {
    const r = categoryRule(u, init);
    if (r !== undefined) return r;
  }
  if (u.includes("cms-a.example.com") && u.includes("ids=701")) {
    if (aMode === "gate") return aGate.promise;
    if (aMode === "fail") return jsonRes({ list: [] });
    return jsonRes({ list: [vodA] });
  }
  if (u.includes("wd=")) {
    const host = hostOf(u);
    if (searchRule) return searchRule(host, u, init);
    if (host === "cms-b.example.com") return jsonRes({ list: [vodB] });
    return jsonRes({ list: [] });
  }
  if (u.includes("ids=")) {
    const host = hostOf(u).replace("cms-", "").replace(".example.com", "");
    return jsonRes({ list: [vod(801, TITLE, `${host}.com`)] });
  }
  if (u.includes("ac=list") || u.includes("ac=videolist")) {
    return jsonRes({ list: [homeVod], class: [{ type_id: 2, type_name: "电视剧" }], pagecount: 1 });
  }
  if (u.endsWith(".m3u8")) return { ok: true, status: 200, json: async () => ({}), text: async () => "#EXTM3U\n#EXTINF:10,\nseg1.ts" };
  if (u.endsWith(".ts")) return { ok: true, status: 206, json: async () => ({}), text: async () => "\x47\x40\x00\x10segment" }; // CR-20261231 验可播：分片须非空 TS 字节，空体判 unknown
  return jsonRes({}, 404);
});

const src = (id: string, host: string, extra: any = {}) => ({
  id, name: `源${id}`, api: `https://${host}/api`, enabled: true, ...extra,
});
const histItem = {
  id: "cms-701", title: TITLE, poster: "https://img.example.com/701.jpg",
  category: "电视剧", progress: 40, currentEpisode: 2, episodes: 3, year: "2024",
  watchedAt: Date.now(), timeLeft: "", cmsId: "701",
  cmsSourceApi: "https://cms-a.example.com/api", cmsSourceName: "源A",
};

async function seed(opts: {
  sources?: any[]; history?: any[]; health?: any; extra?: Record<string, string>;
} = {}) {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-feedback-enabled", "1");
  await AsyncStorage.setItem(
    "luna-video-sources",
    JSON.stringify(opts.sources ?? [
      src("A", "cms-a.example.com", { isDefault: true }),
      src("B", "cms-b.example.com"),
      src("C", "cms-c.example.com"),
    ]),
  );
  await AsyncStorage.setItem("luna-watch-history", JSON.stringify(opts.history ?? [histItem]));
  if (opts.health) await AsyncStorage.setItem("luna-source-health", JSON.stringify(opts.health));
  for (const [k, v] of Object.entries(opts.extra ?? {})) await AsyncStorage.setItem(k, v);
}

beforeEach(async () => {
  aMode = "gate";
  aGate = deferred<any>();
  searchRule = null;
  categoryRule = null;
  doubanRule = null;
  requested = [];
  await seed();
  installFetch(mockFetch as any);
  mockPlayer.replace.mockClear();
  mockPlayer.play.mockClear();
  setFeedbackEnabled(true);
});
afterEach(async () => {
  // 放行门控+清模块级代理/路由态，防挂死请求占全局槽污染下一例
  try { aGate.resolve(jsonRes({ list: [] })); } catch {}
  setProxyBases("", "");
  setSourceRoutes({});
  jest.useRealTimers();
  await act(async () => { cleanup(); });
});

const renderHome = async () => {
  const u = await render(<App />);
  await waitFor(() => u.getByLabelText("继续播"), { timeout: 6000 });
  return u;
};
const useFake = () =>
  jest.useFakeTimers({
    doNotFake: [
      "requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
      "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime",
    ] as any,
  });
const advance = async (ms: number) => {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  await act(async () => {});
};
const searchHosts = () =>
  requested.filter((u) => u.includes("wd=")).map(hostOf);
// 整改 M1：池搜索 ac=list&wd 与探活 ac=videolist&wd 区分
const poolSearchHosts = () =>
  requested.filter((u) => u.includes("ac=list") && u.includes("wd=")).map(hostOf);
const playedUri = (): string[] =>
  mockPlayer.replace.mock.calls.map((c: any[]) => String(c[0]?.uri || c[0] || ""));
const logMessages = () => getFeedbackLogs().map((e: any) => String(e.message || e));

describe("P1 首页豆瓣行竞速上屏+路由日志", () => {
  it("代理挂死、直连有数据：豆瓣行上屏且日志记路由=直连", async () => {
    await seed({
      extra: { "luna-network-proxy": JSON.stringify({ general: "https://proxy.example.com", hls: "", auth: false }) },
    });
    doubanRule = (raw, _u, init) =>
      raw.startsWith("https://proxy.example.com")
        ? hangUntilAbort(init)
        : jsonRes({ subjects: [{ id: "d1", title: "豆瓣直连片", cover: "", rate: "8.0" }] });
    const u = await render(<App />);
    await waitFor(() => expect(u.getAllByText("豆瓣直连片").length).toBeGreaterThan(0), { timeout: 6000 });
    await waitFor(
      () => expect(logMessages().some((m) => /豆瓣/.test(m) && /路由=直连|路由.*直连/.test(m))).toBe(true),
      { timeout: 6000 },
    );
  });
});

describe("P2 自动取址换源池（D1/D2）", () => {
  it("当前源未知慢：600ms 内不惊动池，满 600ms 对冲快源胜出开播，默认 flag 不变", async () => {
    const u = await renderHome();
    useFake();
    await act(async () => { fireEvent.press(u.getByLabelText("继续播")); });
    u.getByTestId("player-skeleton-spinner");
    await advance(599);
    expect(searchHosts()).toEqual([]);
    await advance(1);
    expect(searchHosts()).toContain("cms-b.example.com");
    await advance(50);
    expect(u.queryByTestId("player-video-view")).toBeTruthy();
    expect(playedUri().some((x) => x.includes("b.com/2.m3u8"))).toBe(true);
    const sources = JSON.parse((await AsyncStorage.getItem("luna-video-sources")) || "[]");
    expect(sources.find((s: any) => s.isDefault)?.id).toBe("A");
  });

  it("当前源已知慢（健康账 lastMs≥2000）：池 t0 立即启动不等 600ms", async () => {
    await seed({
      health: { "https://cms-a.example.com/api": { fails: 0, lastMs: 3000, lastOkAt: Date.now() } },
    });
    const u = await renderHome();
    requested = [];
    await fireEvent.press(u.getByLabelText("继续播"));
    await waitFor(() => expect(searchHosts()).toContain("cms-b.example.com"), { timeout: 3000 });
    await waitFor(() => u.getByTestId("player-video-view"), { timeout: 6000 });
    expect(playedUri().some((x) => x.includes("b.com/2.m3u8"))).toBe(true);
  });

  it("当前源快：600ms 内开播且换源池未启动（保护基线）", async () => {
    aMode = "ok";
    const u = await renderHome();
    requested = [];
    await fireEvent.press(u.getByLabelText("继续播"));
    await waitFor(() => u.getByTestId("player-video-view"), { timeout: 6000 });
    expect(searchHosts()).toEqual([]);
    expect(playedUri().some((x) => x.includes("a.com/2.m3u8"))).toBe(true);
  });

  it("全池挂死：池启动后 8 秒落失败页 A，超时原因进日志不进界面，旧 2 秒点不提前落态（D1/D5·2026-12-23 新口径）", async () => {
    searchRule = (_h, _u, init) => hangUntilAbort(init);
    const u = await renderHome();
    useFake();
    await act(async () => { fireEvent.press(u.getByLabelText("继续播")); });
    await advance(600);
    expect(searchHosts().length).toBeGreaterThan(0);
    // 旧预算点（池启动后 2 秒）不得提前落失败——慢赢家活路（主线①b）
    await advance(2000);
    expect(u.queryByTestId("player-skeleton-spinner")).toBeTruthy();
    expect(u.queryByLabelText("切换最快源")).toBeNull();
    await advance(5999);
    expect(u.queryByTestId("player-skeleton-spinner")).toBeTruthy();
    expect(u.queryByLabelText("切换最快源")).toBeNull();
    await advance(1);
    // 失败页 A：重试单钮+顶栏单返回，无切换钮/超时提示词，控件全隐藏
    expect(u.getAllByLabelText("重试")).toHaveLength(1);
    expect(u.getAllByLabelText("返回")).toHaveLength(1);
    expect(u.queryByLabelText("切换最快源")).toBeNull();
    expect(u.queryByTestId("player-skeleton-spinner")).toBeNull();
    expect(u.queryByText(/源站响应超时|当前源无法播放|所有源均未找到|没有其他可用源/)).toBeNull();
    expect(u.queryByTestId("player-skeleton-controls")).toBeNull();
    u.getByTestId("playback-failure-icon");
    // 超时原因分粒度保留在诊断日志（D5 不丢，只是界面不显提示词）
    expect(logMessages().some((m) => /播放取址 失败/.test(m) && /reason=timeout/.test(m))).toBe(true);
  });

  it("重试：池先行快源胜出，不等慢当前源（D2 池先行）", async () => {
    aMode = "fail";
    searchRule = () => jsonRes({ list: [] });
    const u = await renderHome();
    await fireEvent.press(u.getByLabelText("继续播"));
    await waitFor(() => u.getByLabelText("重试"), { timeout: 6000 });
    // 重试时当前源变慢挂死、快源有片：池须胜出
    aMode = "gate";
    aGate = deferred<any>();
    searchRule = (host) =>
      host === "cms-b.example.com" ? jsonRes({ list: [vodB] }) : jsonRes({ list: [] });
    await fireEvent.press(u.getByLabelText("重试"));
    await waitFor(() => u.getByTestId("player-video-view"), { timeout: 6000 });
    expect(playedUri().some((x) => x.includes("b.com/2.m3u8"))).toBe(true);
  });

  it("重试延长：池无赢家不落失败，慢当前源 8 秒内成功仍开播（D2 活路）", async () => {
    aMode = "fail";
    searchRule = () => jsonRes({ list: [] });
    const u = await renderHome();
    await fireEvent.press(u.getByLabelText("继续播"));
    await waitFor(() => u.getByLabelText("重试"), { timeout: 6000 });
    aMode = "gate";
    aGate = deferred<any>();
    useFake();
    await act(async () => { fireEvent.press(u.getByLabelText("重试")); });
    await advance(2600);
    // 池预算 8 秒未到（2026-12-23 新口径）：仍在取址只转圈，不落失败页
    expect(u.queryByTestId("player-skeleton-spinner")).toBeTruthy();
    expect(u.queryByLabelText("切换最快源")).toBeNull();
    await act(async () => { aGate.resolve(jsonRes({ list: [vodA] })); });
    await advance(50);
    expect(u.queryByTestId("player-video-view")).toBeTruthy();
    expect(playedUri().some((x) => x.includes("a.com/2.m3u8"))).toBe(true);
  });

  it("年份不符候选被排除，同名正确年份源胜出（不切到翻拍/续集）", async () => {
    searchRule = (host) => {
      if (host === "cms-b.example.com")
        return jsonRes({ list: [vod(801, TITLE, "b.com", { vod_year: 1999 })] });
      if (host === "cms-c.example.com")
        return jsonRes({ list: [vod(901, TITLE, "c.com", { vod_year: 2024 })] });
      return jsonRes({ list: [] });
    };
    const u = await renderHome();
    useFake();
    await act(async () => { fireEvent.press(u.getByLabelText("继续播")); });
    await advance(700);
    expect(u.queryByTestId("player-video-view")).toBeTruthy();
    expect(playedUri().some((x) => x.includes("c.com/2.m3u8"))).toBe(true);
    expect(playedUri().some((x) => x.includes("b.com/"))).toBe(false);
  });

  it("成人/不支持搜索源硬排除不进池，搜索熔断观察档补入，目标集缺失候选不胜出", async () => {
    const now = Date.now();
    await seed({
      sources: [
        src("A", "cms-a.example.com", { isDefault: true }),
        src("AD", "cms-adult.example.com", { isAdult: true }),
        src("CB", "cms-circuit.example.com"),
        src("US", "cms-unsupported.example.com"),
        src("B", "cms-b.example.com"),
        src("D", "cms-d.example.com"),
      ],
      health: {
        "https://cms-circuit.example.com/api": { fails: 3, lastMs: 100, lastFailAt: now },
        "https://cms-unsupported.example.com/api": { fails: 0, lastMs: 100, unsupportedSearch: true, lastFailAt: now },
      },
    });
    // 整改 M1：观察档不补满首波、下一波才探活——D 搜索门控
    // 拖住赢家落定，观察下一波请求
    const dGate = deferred<any>();
    searchRule = (host) => {
      if (host === "cms-b.example.com")
        return jsonRes({ list: [vod(801, TITLE, "b.com", { vod_play_url: eps("b.com", 1) })] });
      if (host === "cms-d.example.com")
        return dGate.promise;
      if (host === "cms-circuit.example.com")
        return jsonRes({ list: [] }); // 观察档补入探活：查无命中不胜出
      return jsonRes({ list: [vod(999, TITLE, "x.com")] });
    };
    const u = await renderHome();
    requested = [];
    useFake();
    await act(async () => { fireEvent.press(u.getByLabelText("继续播")); });
    await advance(700);
    expect(poolSearchHosts()).not.toContain("cms-adult.example.com");
    expect(poolSearchHosts()).not.toContain("cms-circuit.example.com");
    await advance(3600);
    // 第六批+整改 M1：搜索熔断观察档下一波补入发出探活请求
    expect(poolSearchHosts()).toContain("cms-circuit.example.com");
    await act(async () => { dGate.resolve(jsonRes({ list: [vod(1001, TITLE, "d.com")] })); });
    await advance(300);
    expect(poolSearchHosts()).not.toContain("cms-unsupported.example.com");
    expect(u.queryByTestId("player-video-view")).toBeTruthy();
    expect(playedUri().some((x) => x.includes("d.com/2.m3u8"))).toBe(true);
    expect(playedUri().some((x) => x.includes("b.com/"))).toBe(false);
  });

  it("池纯健康序：慢默认源不抢首波，快源先被请求", async () => {
    const now = Date.now();
    await seed({
      sources: [
        src("A", "cms-a.example.com"),
        src("B", "cms-b.example.com", { isDefault: true }),
        src("C", "cms-c.example.com"),
      ],
      health: {
        "https://cms-b.example.com/api": { fails: 0, lastMs: 5000, lastOkAt: now },
        "https://cms-c.example.com/api": { fails: 0, lastMs: 100, lastOkAt: now },
      },
    });
    searchRule = (host) =>
      host === "cms-c.example.com"
        ? jsonRes({ list: [vod(901, TITLE, "c.com")] })
        : jsonRes({ list: [] });
    const u = await renderHome();
    requested = [];
    useFake();
    await act(async () => { fireEvent.press(u.getByLabelText("继续播")); });
    await advance(700);
    const hosts = searchHosts();
    expect(hosts[0]).toBe("cms-c.example.com");
    expect(u.queryByTestId("player-video-view")).toBeTruthy();
  });

  it("迟到赢家不抢页：池启动后返回，池/当前源迟到成功均不进播放器", async () => {
    const bGate = deferred<any>();
    searchRule = (host) =>
      host === "cms-b.example.com" ? bGate.promise : jsonRes({ list: [] });
    const u = await renderHome();
    useFake();
    await act(async () => { fireEvent.press(u.getByLabelText("继续播")); });
    await advance(600);
    expect(searchHosts()).toContain("cms-b.example.com");
    await act(async () => { fireEvent.press(u.getByLabelText("返回")); });
    await advance(50);
    expect(u.queryByTestId("player-skeleton")).toBeNull();
    await act(async () => {
      bGate.resolve(jsonRes({ list: [vodB] }));
      aGate.resolve(jsonRes({ list: [vodA] }));
    });
    await advance(50);
    expect(u.queryByTestId("player-video-view")).toBeNull();
    expect(u.queryByTestId("player-skeleton")).toBeNull();
  });

  it("自动换源胜出记健康账（赢家 lastOkAt），慢当前源失败不误杀全池", async () => {
    const u = await renderHome();
    useFake();
    await act(async () => { fireEvent.press(u.getByLabelText("继续播")); });
    await advance(700);
    expect(u.queryByTestId("player-video-view")).toBeTruthy();
    await advance(1000);
    const health = JSON.parse((await AsyncStorage.getItem("luna-source-health")) || "{}");
    expect(health["https://cms-b.example.com/api"]?.lastOkAt).toBeTruthy();
  });
});

describe("P3 失败页 A 点击日志与 busy 复位（App 层，2026-12-23 新口径）", () => {
  const openFailed = async () => {
    aMode = "fail";
    searchRule = () => jsonRes({ list: [] });
    const u = await renderHome();
    await fireEvent.press(u.getByLabelText("继续播"));
    await waitFor(() => u.getByLabelText("重试"), { timeout: 6000 });
    // 失败页 A 前提：无切换钮/提示词，只留重试单钮+顶栏单返回
    expect(u.queryByLabelText("切换最快源")).toBeNull();
    expect(u.getAllByLabelText("重试")).toHaveLength(1);
    expect(u.getAllByLabelText("返回")).toHaveLength(1);
    return u;
  };

  it("重试/返回点击均有日志、无切换点击日志，点击后有可见落态且 busy 复位", async () => {
    const u = await openFailed();
    await resetFeedbackState();
    setFeedbackEnabled(true);
    const before = logMessages().length;
    await fireEvent.press(u.getByLabelText("重试"));
    // 池全空+当前源失败立即回失败态：重试复位可再点（不锁死）
    await waitFor(
      () => expect(u.getByLabelText("重试").props.accessibilityState?.disabled).toBeFalsy(),
      { timeout: 6000 },
    );
    expect(u.queryByLabelText("切换最快源")).toBeNull();
    await fireEvent.press(u.getByLabelText("重试"));
    await waitFor(
      () => expect(u.getByLabelText("返回").props.accessibilityState?.disabled).toBeFalsy(),
      { timeout: 6000 },
    );
    await fireEvent.press(u.getByLabelText("返回"));
    await waitFor(() => expect(u.queryByTestId("player-skeleton")).toBeNull(), { timeout: 6000 });
    const added = logMessages().slice(before);
    expect(added.filter((m) => /播放失败/.test(m) && /重试点击/.test(m))).toHaveLength(2);
    expect(added.some((m) => /播放失败/.test(m) && /返回点击/.test(m))).toBe(true);
    expect(added.some((m) => /切换最快源点击/.test(m))).toBe(false);
  });

  it("连点重试只产生一次尝试（池搜索不重复扇出）", async () => {
    const u = await openFailed();
    const bGate = deferred<any>();
    searchRule = (host) =>
      host === "cms-b.example.com" ? bGate.promise : jsonRes({ list: [] });
    requested = [];
    await act(async () => {
      fireEvent.press(u.getByLabelText("重试"));
      const again = u.queryByLabelText("重试");
      if (again) fireEvent.press(again);
    });
    await act(async () => {});
    // 重试池先行（D2）：b 只被查一次，连点不重复扇出
    expect(searchHosts().filter((h) => h === "cms-b.example.com")).toHaveLength(1);
    expect(u.queryByLabelText("切换最快源")).toBeNull();
    await act(async () => { bGate.resolve(jsonRes({ list: [vodB] })); });
    await waitFor(() => u.getByTestId("player-video-view"), { timeout: 6000 });
  });

  it("无其他源与全源无此片失败原因分粒度进日志（D5），界面同为失败页 A 无提示词", async () => {
    // 全源无此片：reason=all-failed 进日志，界面无说明/切换钮
    const u = await openFailed();
    expect(u.queryByText(/所有源均未找到|没有其他可用源|当前源无法播放/)).toBeNull();
    expect(logMessages().some((m) => /播放取址 失败/.test(m) && /reason=all-failed/.test(m))).toBe(true);
    await act(async () => { cleanup(); });
    // 无其他源：reason=no-candidate 进日志，界面同口径
    await seed({ sources: [src("A", "cms-a.example.com", { isDefault: true })] });
    aMode = "fail";
    const u2 = await renderHome();
    await fireEvent.press(u2.getByLabelText("继续播"));
    await waitFor(() => u2.getByLabelText("重试"), { timeout: 6000 });
    expect(u2.queryByLabelText("切换最快源")).toBeNull();
    expect(u2.queryByText(/没有其他可用源|所有源均未找到|当前源无法播放/)).toBeNull();
    expect(u2.getAllByLabelText("重试")).toHaveLength(1);
    expect(u2.getAllByLabelText("返回")).toHaveLength(1);
    expect(u2.getByLabelText("返回").props.accessibilityState?.disabled).toBeFalsy();
    expect(logMessages().some((m) => /播放取址 失败/.test(m) && /reason=no-candidate/.test(m))).toBe(true);
  });
});

// ---- P4 分类父签聚合 ----
const parentClasses = [
  { type_id: 20, type_name: "电影", type_pid: 0 },
  { type_id: 21, type_name: "动作片", type_pid: 20 },
  { type_id: 22, type_name: "喜剧片", type_pid: 20 },
  { type_id: 29, type_name: "伦理", type_pid: 20 },
  { type_id: 30, type_name: "电视剧", type_pid: 0 },
  { type_id: 31, type_name: "国产剧", type_pid: 30 },
];
const catVod = (id: number, name: string) => vod(id, name, "a.com", { type_name: "电影" });
const tOf = (u: string) => {
  const m = /[?&]t=(\d+)/.exec(u);
  return m ? m[1] : null;
};
const pgOf = (u: string) => {
  const m = /[?&]pg=(\d+)/.exec(u);
  return m ? Number(m[1]) : 1;
};
async function seedCategory(rule: (u: string, init?: any) => any, sources?: any[]) {
  await seed({ sources: sources ?? [src("A", "cms-a.example.com", { isDefault: true })], history: [] });
  categoryRule = (u, init) => {
    if (u.includes("search_subjects")) return undefined;
    return rule(u, init);
  };
}
const openCategory = async (u: any, chip: string) => {
  await waitFor(() => u.getByLabelText("分类"), { timeout: 6000 });
  await fireEvent.press(u.getByLabelText("分类"));
  await waitFor(() => u.getByLabelText(chip), { timeout: 6000 });
  requested = [];
  await fireEvent.press(u.getByLabelText(chip));
};
const categoryTitles = (u: any): string[] => {
  // 分类 FlatList 的 data 即已上屏条目（虚拟化下渲染子集不可靠，读 data）
  const found: any[] = [];
  const walk = (n: any) => {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n.props?.data) && typeof n.props?.onEndReached === "function") found.push(n);
    (n.children || []).forEach(walk);
  };
  walk(u.container);
  for (const l of found) {
    const data = l.props.data || [];
    if (data.length && data.some((d: any) => /片|剧/.test(String(d.title || "")))) {
      return data.map((d: any) => String(d.title));
    }
  }
  return [];
};

describe("P4 父签聚合子签", () => {
  it("点电影聚合动作+喜剧合并去重，成人子签不进聚合", async () => {
    const action = Array.from({ length: 12 }, (_, i) => catVod(2100 + i, `动作片${i}`));
    const comedy = [
      catVod(2100, "动作片0"), // 跨子签重复 vod_id，只显一次
      ...Array.from({ length: 11 }, (_, i) => catVod(2200 + i, `喜剧片${i}`)),
    ];
    await seedCategory((u) => {
      if (u.includes("ac=videolist") && tOf(u) === "20") return jsonRes({ list: [catVod(2000, "父签直挂片")], pagecount: 1 });
      if (u.includes("ac=videolist") && tOf(u) === "21") return jsonRes({ list: action, pagecount: 1 });
      if (u.includes("ac=videolist") && tOf(u) === "22") return jsonRes({ list: comedy, pagecount: 1 });
      if (u.includes("ac=videolist") && tOf(u) === "29") return jsonRes({ list: [catVod(2900, "伦理片")], pagecount: 1 });
      if (u.includes("ac=list")) return jsonRes({ list: [catVod(901, "首页片")], class: parentClasses });
      if (u.includes("ac=videolist")) return jsonRes({ list: [catVod(901, "首页片")], pagecount: 1 });
      return undefined;
    });
    const u = await render(<App />);
    await openCategory(u, "电影");
    await waitFor(() => expect(categoryTitles(u).length).toBeGreaterThanOrEqual(20), { timeout: 6000 });
    const titles = categoryTitles(u);
    expect(titles).toContain("动作片0");
    expect(titles.filter((x) => x === "动作片0")).toHaveLength(1);
    expect(titles.some((x) => x.startsWith("喜剧片"))).toBe(true);
    expect(titles).not.toContain("伦理片");
    const ts = requested.filter((x) => x.includes("ac=videolist") && tOf(x)).map(tOf);
    expect(ts).toContain("21");
    expect(ts).toContain("22");
    expect(ts).not.toContain("29");
  });

  it("子签单查不变：点动作片只请求 t=21（保护基线）", async () => {
    await seedCategory((u) => {
      if (u.includes("ac=videolist") && tOf(u))
        return jsonRes({ list: [catVod(2100, `子签片${tOf(u)}`)], pagecount: 1 });
      if (u.includes("ac=list")) return jsonRes({ list: [catVod(901, "首页片")], class: parentClasses });
      if (u.includes("ac=videolist")) return jsonRes({ list: [catVod(901, "首页片")], pagecount: 1 });
      return undefined;
    });
    const u = await render(<App />);
    await openCategory(u, "动作片");
    await waitFor(() => u.getByText("子签片21"), { timeout: 6000 });
    const ts = requested.filter((x) => x.includes("ac=videolist") && tOf(x)).map(tOf);
    expect(ts).toEqual(["21"]);
  });

  it("部分子签失败仍上屏成功部分，不整页失败", async () => {
    await seedCategory((u) => {
      if (u.includes("ac=videolist") && tOf(u) === "22") throw new TypeError("Network request failed");
      if (u.includes("ac=videolist") && tOf(u) === "21")
        return jsonRes({ list: Array.from({ length: 5 }, (_, i) => catVod(2100 + i, `动作片${i}`)), pagecount: 1 });
      if (u.includes("ac=videolist") && tOf(u)) return jsonRes({ list: [], pagecount: 1 });
      if (u.includes("ac=list")) return jsonRes({ list: [catVod(901, "首页片")], class: parentClasses });
      if (u.includes("ac=videolist")) return jsonRes({ list: [catVod(901, "首页片")], pagecount: 1 });
      return undefined;
    });
    const u = await render(<App />);
    await openCategory(u, "电影");
    await waitFor(() => u.getByText("动作片0"), { timeout: 6000 });
    expect(u.queryByText("加载失败，点击重试")).toBeNull();
  });

  it("父签全空显空态；含子签失败且合并为空显失败重试（分级）", async () => {
    let failChildren = false;
    await seedCategory((u) => {
      if (u.includes("ac=videolist") && tOf(u)) {
        if (failChildren && tOf(u) !== "20") throw new TypeError("Network request failed");
        return jsonRes({ list: [], pagecount: 1 });
      }
      if (u.includes("ac=list")) return jsonRes({ list: [catVod(901, "首页片")], class: parentClasses });
      if (u.includes("ac=videolist")) return jsonRes({ list: [catVod(901, "首页片")], pagecount: 1 });
      return undefined;
    });
    const u = await render(<App />);
    await openCategory(u, "电影");
    await waitFor(() => u.getByText("该分类下暂无内容"), { timeout: 6000 });
    failChildren = true;
    await fireEvent.press(u.getByLabelText("全部"));
    await waitFor(() => u.getByText("首页片"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("电影"));
    // 失败态与空态区分：有重试且不再显空态文案（空态也带重试条，只查重试不够）
    await waitFor(() => u.getByText("加载失败，点击重试"), { timeout: 6000 });
    expect(u.queryByText("该分类下暂无内容")).toBeNull();
  });

  it("虚拟分页：首屏 20、加载更多补齐缓冲无重复，再翻取子签第 2 页无跳条", async () => {
    await seedCategory((u) => {
      const t = tOf(u);
      if (u.includes("ac=videolist") && (t === "21" || t === "22")) {
        const pg = pgOf(u);
        const base = t === "21" ? 2100 : 2200;
        const label = t === "21" ? "动作" : "喜剧";
        const list = pg === 1
          ? Array.from({ length: 15 }, (_, i) => catVod(base + i, `${label}片${i}`))
          : Array.from({ length: 5 }, (_, i) => catVod(base + 100 + i, `${label}二页片${i}`));
        return jsonRes({ list, pagecount: 2 });
      }
      if (u.includes("ac=videolist") && t) return jsonRes({ list: [], pagecount: 1 });
      if (u.includes("ac=list")) return jsonRes({ list: [catVod(901, "首页片")], class: parentClasses });
      if (u.includes("ac=videolist")) return jsonRes({ list: [catVod(901, "首页片")], pagecount: 1 });
      return undefined;
    });
    const u = await render(<App />);
    await openCategory(u, "电影");
    await waitFor(() => expect(categoryTitles(u)).toHaveLength(20), { timeout: 6000 });
    await fireEvent.press(u.getByText("加载更多"));
    await waitFor(() => expect(categoryTitles(u)).toHaveLength(30), { timeout: 6000 });
    expect(new Set(categoryTitles(u)).size).toBe(30);
    await fireEvent.press(u.getByText("加载更多"));
    await waitFor(() => expect(categoryTitles(u)).toHaveLength(40), { timeout: 6000 });
    expect(new Set(categoryTitles(u)).size).toBe(40);
    expect(categoryTitles(u)).toContain("动作二页片0");
    expect(categoryTitles(u)).toContain("喜剧二页片0");
  });

  it("父签竞速并发 2：两候选未落定不扇出第 3/4 源，一候选失败才递补（D3）", async () => {
    const gates = new Map<string, ReturnType<typeof deferred<any>>[]>();
    const gateFor = (host: string) => {
      const d = deferred<any>();
      gates.set(host, [...(gates.get(host) || []), d]);
      return d.promise;
    };
    const sources = [1, 2, 3, 4].map((n) =>
      src(String(n), `cms-${n}.example.com`, n === 1 ? { isDefault: true } : {}),
    );
    await seedCategory((u, _init) => {
      const host = hostOf(u);
      if (u.includes("ac=videolist") && tOf(u)) return gateFor(host);
      if (u.includes("ac=list")) return jsonRes({ list: [catVod(901, "首页片")], class: parentClasses });
      if (u.includes("ac=videolist")) return jsonRes({ list: [catVod(901, "首页片")], pagecount: 1 });
      return undefined;
    }, sources);
    const u = await render(<App />);
    await openCategory(u, "电影");
    await act(async () => {});
    const hostsWithT = () =>
      [...new Set(requested.filter((x) => x.includes("ac=videolist") && tOf(x)).map(hostOf))];
    await waitFor(() => expect(hostsWithT().length).toBe(2), { timeout: 6000 });
    // 一候选全部子请求失败 → 递补第 3 个候选，仍保持并发 2
    const firstHost = hostsWithT()[0];
    await act(async () => {
      (gates.get(firstHost) || []).forEach((d) => d.reject(new TypeError("Network request failed")));
    });
    await waitFor(() => expect(hostsWithT().length).toBe(3), { timeout: 6000 });
    // 清理挂死门控
    await act(async () => {
      gates.forEach((ds) => ds.forEach((d) => d.resolve(jsonRes({ list: [], pagecount: 1 }))));
    });
  });

  it("环形/自指 pid 不死循环：聚合只含直接可见子签并正常上屏", async () => {
    const ringClasses = [
      { type_id: 20, type_name: "电影", type_pid: 21 },
      { type_id: 21, type_name: "动作片", type_pid: 20 },
      { type_id: 22, type_name: "喜剧片", type_pid: 22 },
    ];
    await seedCategory((u) => {
      if (u.includes("ac=videolist") && tOf(u))
        return jsonRes({ list: [catVod(2000 + Number(tOf(u)), `环片${tOf(u)}`)], pagecount: 1 });
      if (u.includes("ac=list")) return jsonRes({ list: [catVod(901, "首页片")], class: ringClasses });
      if (u.includes("ac=videolist")) return jsonRes({ list: [catVod(901, "首页片")], pagecount: 1 });
      return undefined;
    });
    const u = await render(<App />);
    await openCategory(u, "电影");
    await waitFor(() => expect(categoryTitles(u).length).toBeGreaterThan(0), { timeout: 6000 });
    const ts = requested.filter((x) => x.includes("ac=videolist") && tOf(x)).map(tOf);
    expect(new Set(ts).size).toBe(ts.length);
  });
});
