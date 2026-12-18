// QA 用例（包A：播放失败/换源统一状态机，骨架 L1-L10,L12，修前红）
// L1 统一失败组件/返回语义；L2 大池截断+hedge下限；L3 详情/播放器换源 signal；
// L4 全失败立即结算；L5 loading源名+秒数+慢提示；L6 按钮主次；L7 无障碍；
// L8 按压反馈；L9 ScrollView/横屏布局；L10 海报占位/片名2行/集数；L12 等高/16:9/黑底。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Dimensions, StyleSheet } from "react-native";
import App from "../App";
import { installFetch, unwrapProxyUrl } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);
const mockListeners: Record<string, Array<(p: any) => void>> = {};
const mockPlayer: any = {
  currentTime: 0, duration: 100, bufferedPosition: 0, volume: 1, muted: false,
  playbackRate: 1, loop: false, maxResolution: null, subtitleTrack: null,
  availableVideoTracks: [], availableSubtitleTracks: [],
  play: jest.fn(), pause: jest.fn(), replace: jest.fn(), replay: jest.fn(), seekBy: jest.fn(),
  addListener: jest.fn((ev: string, cb: (p: any) => void) => {
    (mockListeners[ev] ||= []).push(cb);
    return { remove: jest.fn() };
  }),
};
jest.mock("expo-video", () => {
  const React = require("react");
  const { View } = require("react-native");
  return {
    useVideoPlayer: jest.fn((_s: any, setup?: any) => { if (setup) setup(mockPlayer); return mockPlayer; }),
    VideoView: React.forwardRef((props: any, ref: any) => {
      React.useImperativeHandle(ref, () => ({ enterFullscreen: jest.fn(), exitFullscreen: jest.fn(), startPictureInPicture: jest.fn(), stopPictureInPicture: jest.fn() }));
      return <View {...props} />;
    }),
    isPictureInPictureSupported: () => false,
  };
});
const emit = async (ev: string, payload?: any) => {
  await act(async () => { (mockListeners[ev] || []).forEach((cb) => cb(payload)); });
};
const eps = (host: string) => [1, 2, 3].map((n) => `第${n}集$https://${host}/${n}.m3u8`).join("#");
const vod701 = { vod_id: 701, vod_name: "骨架测试剧", vod_pic: "https://img.example.com/p701.jpg", type_name: "电视剧", vod_year: 2024, vod_actor: "张三", vod_content: "简介", vod_play_url: eps("a.com") };
const vod801 = { ...vod701, vod_id: 801, vod_play_url: eps("b.com") };
const vod702 = { vod_id: 702, vod_name: "普通片", vod_pic: "", type_name: "电视剧", vod_year: 2024, vod_hits: 10, vod_play_url: eps("a.com") };
const deferred = <T,>() => { let resolve!: (v: T) => void; const promise = new Promise<T>((res) => { resolve = res; }); return { promise, resolve }; };
const jsonRes = (body: any, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => "" });
const hangUntilAbort = (init?: any) => new Promise((_res, rej) => {
  const sig = init?.signal;
  if (sig) sig.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })));
});
// aMode: gate/fail/ok；switchMode: hang=B/C搜索挂死 empty=全空 failfast同empty
let aMode: "gate" | "fail" | "ok" = "fail";
let aGate = deferred<any>();
let switchMode: "hang" | "empty" | "ok" = "hang";
let searchRequests: { url: string; signal: any }[] = [];
const mockFetch = jest.fn(async (url: string, init?: any) => {
  const u = unwrapProxyUrl(url);
  if (u.includes("wd=")) searchRequests.push({ url: u, signal: init?.signal });
  if (u.includes("cms-a.example.com") && u.includes("ids=701")) {
    if (aMode === "gate") return aGate.promise;
    if (aMode === "fail") return jsonRes({ list: [] });
    return jsonRes({ list: [vod701] });
  }
  if (u.includes("cms-a.example.com") && u.includes("ids=702")) return jsonRes({ list: [vod702] });
  // 探活（videolist+wd）：B/C 快速 notfound（不占槽污染后续），自动切源不抢
  if (u.includes("wd=") && u.includes("ac=videolist") && (u.includes("cms-b.example.com") || u.includes("cms-c.example.com"))) {
    return jsonRes({ list: [] });
  }
  if (u.includes("wd=") && (u.includes("cms-b.example.com") || u.includes("cms-c.example.com"))) {
    if (switchMode === "hang") return hangUntilAbort(init);
    if (switchMode === "empty") return jsonRes({ list: [] });
    return jsonRes({ list: [vod801] });
  }
  if (u.includes("wd=") && u.includes("cms-slow")) return hangUntilAbort(init);
  if (u.includes("wd=") && u.includes("cms-fail")) return jsonRes({ list: [] });
  if (u.includes("wd=") && u.includes("cms-extra")) return jsonRes({ list: [vod801] });
  if (u.includes("cms-b.example.com") && u.includes("ids=801")) return jsonRes({ list: [vod801] });
  if (u.includes("ac=list") || u.includes("ac=videolist")) {
    return jsonRes({ list: [vod702], class: [{ type_id: 2, type_name: "电视剧" }], pagecount: 1 });
  }
  if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
  if (u.endsWith(".m3u8")) return { ok: true, status: 200, json: async () => ({}), text: async () => "#EXTM3U\n#EXTINF:10,\nseg.ts\n" };
  if (u.endsWith(".ts")) return { ok: true, status: 206, json: async () => ({}), text: async () => "" };
  return jsonRes({}, 404);
});
const histItem = {
  id: "cms-701", title: "骨架测试剧", poster: "https://img.example.com/p701.jpg",
  category: "电视剧", progress: 40, currentEpisode: 2, episodes: 3,
  watchedAt: Date.now(), timeLeft: "", cmsId: "701",
  cmsSourceApi: "https://cms-a.example.com/api", cmsSourceName: "测试源A",
};
const seedSources = async (extra: any[] = []) => {
  await AsyncStorage.setItem("luna-video-sources", JSON.stringify([
    { id: "s1", name: "测试源A", api: "https://cms-a.example.com/api", enabled: true, isDefault: true },
    { id: "s3", name: "慢源C", api: "https://cms-c.example.com/api", enabled: true },
    { id: "s2", name: "快源B", api: "https://cms-b.example.com/api", enabled: true },
    ...extra,
  ]));
};
beforeEach(async () => {
  aMode = "fail"; aGate = deferred<any>(); switchMode = "hang"; searchRequests = [];
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await seedSources();
  await AsyncStorage.setItem("luna-watch-history", JSON.stringify([histItem]));
  installFetch(mockFetch as any);
  mockPlayer.replace.mockClear(); mockPlayer.play.mockClear();
  Object.keys(mockListeners).forEach((k) => delete mockListeners[k]);
});
afterEach(async () => {
  jest.useRealTimers();
  Dimensions.set({ window: { width: 750, height: 1334, scale: 2, fontScale: 1 }, screen: { width: 750, height: 1334, scale: 2, fontScale: 1 } } as any);
  await act(async () => { cleanup(); });
});
const renderHome = async () => {
  const utils = await render(<App />);
  await waitFor(() => utils.getByLabelText("继续播"), { timeout: 6000 });
  return utils;
};
const openFailure = async (utils: any) => {
  await fireEvent.press(utils.getByLabelText("继续播"));
  await waitFor(() => utils.getByLabelText("切换最快源"), { timeout: 6000 });
};
const flat = (s: any) => (StyleSheet.flatten(typeof s === "function" ? s({ pressed: false }) : s) as any) ?? {};
const fakeTimers = () => jest.useFakeTimers({ doNotFake: ["requestAnimationFrame", "cancelAnimationFrame", "setImmediate", "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime"] as any });

describe("包A L1 统一失败/返回语义", () => {
  it("Player错误层同一三按钮（重试/切换最快源/返回），无自有资源幽灵钮", async () => {
    aMode = "ok";
    const utils = await renderHome();
    await fireEvent.press(utils.getByLabelText("继续播"));
    await waitFor(() => utils.getByTestId("player-video-view"), { timeout: 6000 });
    await emit("statusChange", { status: "error" });
    await waitFor(() => utils.getByText("播放失败"), { timeout: 6000 });
    utils.getByLabelText("重试");
    utils.getByLabelText("切换最快源");
    // 返回只有一个（顶栏不与错误层重复）
    expect(utils.getAllByLabelText("返回")).toHaveLength(1);
    expect(utils.queryByText("资源与测速")).toBeNull();
  });
  it("播放器内换源进骨架后返回：退出播放链，不回落旧播放器", async () => {
    aMode = "ok"; switchMode = "hang";
    const utils = await renderHome();
    await fireEvent.press(utils.getByLabelText("继续播"));
    await waitFor(() => utils.getByTestId("player-video-view"), { timeout: 6000 });
    await emit("statusChange", { status: "error" });
    await waitFor(() => utils.getByLabelText("切换最快源"), { timeout: 6000 });
    await fireEvent.press(utils.getByLabelText("切换最快源"));
    await waitFor(() => utils.getByTestId("player-skeleton-spinner"), { timeout: 6000 });
    await fireEvent.press(utils.getByLabelText("返回"));
    await waitFor(() => expect(utils.queryByTestId("player-skeleton")).toBeNull(), { timeout: 6000 });
    expect(utils.queryByTestId("player-video-view")).toBeNull();
    utils.getByLabelText("继续播");
  });
});

describe("包A L2/L4 大池截断与全失败立即结算", () => {
  it("L4 全源快速失败立即落失败态，不等满2秒（假时钟100ms）", async () => {
    switchMode = "empty";
    const utils = await renderHome();
    await openFailure(utils);
    fakeTimers();
    try {
      await act(async () => { fireEvent.press(utils.getByLabelText("切换最快源")); });
      await act(async () => { await jest.advanceTimersByTimeAsync(100); });
      await act(async () => {});
      utils.getByLabelText("重试");
      expect(utils.queryByTestId("player-skeleton-spinner")).toBeNull();
    } finally { jest.useRealTimers(); }
  });
  it("L2 大池截断16：17名后源不被请求，hedge后全失败提前结算", async () => {
    const slow = Array.from({ length: 8 }, (_, i) => ({ id: `slow${i}`, name: `挂死${i}`, api: `https://cms-slow${i}.example.com/api`, enabled: true }));
    const fail = Array.from({ length: 8 }, (_, i) => ({ id: `fail${i}`, name: `空源${i}`, api: `https://cms-fail${i}.example.com/api`, enabled: true }));
    const extra = Array.from({ length: 3 }, (_, i) => ({ id: `extra${i}`, name: `后排${i}`, api: `https://cms-extra${i}.example.com/api`, enabled: true }));
    await AsyncStorage.setItem("luna-video-sources", JSON.stringify([
      { id: "s1", name: "测试源A", api: "https://cms-a.example.com/api", enabled: true, isDefault: true },
      ...slow, ...fail, ...extra,
    ]));
    const utils = await renderHome();
    await openFailure(utils);
    const mark = searchRequests.length;
    fakeTimers();
    try {
      await act(async () => { fireEvent.press(utils.getByLabelText("切换最快源")); });
      await act(async () => { await jest.advanceTimersByTimeAsync(1500); });
      await act(async () => {});
      const issued = searchRequests.slice(mark).map((r) => r.url);
      expect(issued.some((u) => u.includes("cms-extra"))).toBe(false);
      // 已提前落失败（不等满2000）
      utils.getByLabelText("重试");
      expect(utils.queryByTestId("player-skeleton-spinner")).toBeNull();
    } finally {
      await act(async () => { await jest.advanceTimersByTimeAsync(2000); });
      jest.useRealTimers();
    }
  });
});

describe("包A L3 详情/播放器换源 signal", () => {
  it("详情换源搜索带signal，关详情即abort", async () => {
    switchMode = "hang";
    const utils = await renderHome();
    // 普通卡进详情
    await waitFor(() => utils.getByLabelText("普通片"), { timeout: 6000 });
    await fireEvent.press(utils.getByLabelText("普通片"));
    await waitFor(() => utils.getByText("切换资源"), { timeout: 6000 });
    await fireEvent.press(utils.getByText("切换资源"));
    await waitFor(() => utils.getByLabelText("快源B"), { timeout: 6000 });
    const mark = searchRequests.length;
    await fireEvent.press(utils.getByLabelText("快源B"));
    await waitFor(() => expect(searchRequests.slice(mark).some((r) => r.url.includes("cms-b") && r.url.includes("ac=list"))).toBe(true), { timeout: 6000 });
    const req = searchRequests.slice(mark).find((r) => r.url.includes("cms-b") && r.url.includes("ac=list"))!;
    expect(req.signal).toBeTruthy();
    expect(req.signal.aborted).toBe(false);
    // 关详情（关闭钮）→ 作废并 abort
    await fireEvent.press(utils.getAllByLabelText("关闭")[0]);
    await waitFor(() => expect(req.signal.aborted).toBe(true), { timeout: 1500 });
  });
  it("播放器换源搜索带signal，关播放器即abort", async () => {
    aMode = "ok"; switchMode = "hang";
    const utils = await renderHome();
    await fireEvent.press(utils.getByLabelText("继续播"));
    await waitFor(() => utils.getByTestId("player-video-view"), { timeout: 6000 });
    await fireEvent.press(utils.getByLabelText("资源"));
    await waitFor(() => utils.getByLabelText("快源B"), { timeout: 6000 });
    const mark = searchRequests.length;
    await fireEvent.press(utils.getByLabelText("快源B"));
    await waitFor(() => expect(searchRequests.slice(mark).some((r) => r.url.includes("cms-b") && r.url.includes("ac=list"))).toBe(true), { timeout: 6000 });
    const req = searchRequests.slice(mark).find((r) => r.url.includes("cms-b") && r.url.includes("ac=list"))!;
    expect(req.signal).toBeTruthy();
    await fireEvent.press(utils.getAllByLabelText("返回")[0]);
    await waitFor(() => expect(req.signal.aborted).toBe(true), { timeout: 1500 });
  });
});

describe("包A L5-L10,L12 骨架UI", () => {
  it("L5 loading显源名+已等秒数，超3秒慢提示", async () => {
    aMode = "gate";
    const utils = await renderHome();
    fakeTimers();
    try {
      await act(async () => { fireEvent.press(utils.getByLabelText("继续播")); });
      utils.getByTestId("player-skeleton-spinner");
      expect(utils.getByText(/测试源A/)).toBeTruthy();
      await act(async () => { await jest.advanceTimersByTimeAsync(3200); });
      expect(utils.getByText(/3\s*秒/)).toBeTruthy();
      expect(utils.getByText(/源站较慢/)).toBeTruthy();
    } finally { jest.useRealTimers(); }
    await fireEvent.press(utils.getByLabelText("返回"));
  });
  it("L6/L7/L8 按钮主次+role+liveRegion+pressed反馈", async () => {
    const utils = await renderHome();
    await openFailure(utils);
    const retry = utils.getByLabelText("重试");
    const sw = utils.getByLabelText("切换最快源");
    const back = utils.getByLabelText("返回");
    [retry, sw, back].forEach((b: any) => expect(b.props.accessibilityRole).toBe("button"));
    expect(flat(retry.props.style).backgroundColor).toBe("#7A3BFF");
    expect(flat(sw.props.style).backgroundColor).not.toBe("#7A3BFF");
    expect(flat(back.props.style).backgroundColor ?? "transparent").toBe("transparent");
    // pressed 反馈见单元组件用例（pressIn 实测）
    // 失败标题 liveRegion 播报
    const title = utils.getByText("无法获取播放地址");
    expect(title.props.accessibilityLiveRegion).toBe("polite");
    // 海报区有片名 label
    expect(utils.getByTestId("player-skeleton-poster").props.accessibilityLabel).toContain("骨架测试剧");
  });
  it("L9/L12 ScrollView+安全区padding+16:9舞台+黑底+两态等高", async () => {
    aMode = "gate";
    const utils = await renderHome();
    await fireEvent.press(utils.getByLabelText("继续播"));
    await waitFor(() => utils.getByTestId("player-skeleton-spinner"), { timeout: 6000 });
    utils.getByTestId("player-skeleton-scroll");
    expect(flat(utils.getByTestId("player-skeleton").props.style).backgroundColor).toBe("#000000");
    expect(flat(utils.getByTestId("player-skeleton-poster").props.style).aspectRatio).toBeCloseTo(16 / 9, 2);
    const loadingH = flat(utils.getByTestId("player-skeleton-actions").props.style).minHeight;
    expect(typeof loadingH).toBe("number");
    await act(async () => { aGate.resolve(jsonRes({ list: [] })); });
    // 首腿空→detail回落腿再请求（gate已放行但aMode仍gate，新请求挂新gate？aGate已resolve同promise）
    await waitFor(() => utils.getByLabelText("切换最快源"), { timeout: 6000 });
    const failedH = flat(utils.getByTestId("player-skeleton-actions").props.style).minHeight;
    expect(failedH).toBe(loadingH);
  });
  it("L9 横屏左右布局（content row）", async () => {
    Dimensions.set({ window: { width: 844, height: 390, scale: 2, fontScale: 1 }, screen: { width: 844, height: 390, scale: 2, fontScale: 1 } } as any);
    aMode = "gate";
    const utils = await renderHome();
    await fireEvent.press(utils.getByLabelText("继续播"));
    await waitFor(() => utils.getByTestId("player-skeleton-spinner"), { timeout: 6000 });
    expect(flat(utils.getByTestId("player-skeleton-content").props.style).flexDirection).toBe("row");
    await fireEvent.press(utils.getByLabelText("返回"));
  });
  it("L10 海报缺失显首字+源名，片名2行，集数未知显第1集", async () => {
    const longTitle = "这是一个非常非常长的片名用来验证截断行为骨架测试剧场版";
    await AsyncStorage.setItem("luna-watch-history", JSON.stringify([{
      ...histItem, title: longTitle, poster: "", currentEpisode: 1, episodes: undefined,
    }]));
    aMode = "gate";
    const utils = await renderHome();
    await fireEvent.press(utils.getByLabelText("继续播"));
    await waitFor(() => utils.getByTestId("player-skeleton-spinner"), { timeout: 6000 });
    utils.getByText("这");
    expect(utils.getAllByText(/测试源A/).length).toBeGreaterThan(0);
    const titleNodes = utils.getAllByText(longTitle);
    expect(titleNodes.some((n: any) => n.props.numberOfLines === 2)).toBe(true);
    // 集数未知显第1集见单元组件用例（历史水合强制 episodes>=1）
    await fireEvent.press(utils.getByLabelText("返回"));
  });
});
