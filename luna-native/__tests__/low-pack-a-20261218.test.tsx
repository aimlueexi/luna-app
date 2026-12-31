// QA 用例（包A：播放失败/换源统一状态机，骨架 L1-L10,L12，修前红）
// L1 统一失败组件/返回语义；L2 大池截断+hedge下限；L3 详情/播放器换源 signal；
// L4 全失败立即结算；L5 loading源名+秒数+慢提示；L6 按钮主次；L7 无障碍；
// L8 按压反馈；L9 ScrollView/横屏布局；L10 海报占位/片名2行/集数；
// L12 16:9/黑底（基线更新 2026-12-21 整改第3轮：失败扩高已批准，
// 两态等高旧口径废止——失败内容区须高于 loading 且扩高被视频区
// minHeight 真实容纳，见 L9/L12 用例）。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Dimensions, StyleSheet } from "react-native";
import App from "../App";
import { installFetch, unwrapProxyUrl } from "./mock-fetch";
import { getFeedbackLogs } from "../src/feedbackLog";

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
  // 探活（videolist+wd）：B/C 快速 fail（500，不占槽污染后续），
  // 自动切源不抢；第四批 notfound 行禁用不可点选，L3 手动换源
  // signal 用例须 fail 态（可点选）才能进手动搜索
  if (u.includes("wd=") && u.includes("ac=videolist") && (u.includes("cms-b.example.com") || u.includes("cms-c.example.com"))) {
    return jsonRes({}, 500);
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
  // 池挂死时靠单腿超时落失败（约 5 秒+对冲），6 秒等待在负载下抖动；
  // 条件等待放宽到 15 秒（非固定 sleep，落态即返回）
  await waitFor(() => utils.getByLabelText("重试"), { timeout: 15000 });
  // 失败页 A：无切换钮/提示词，渐变重试单钮+顶栏单返回
  expect(utils.queryByLabelText("切换最快源")).toBeNull();
  expect(utils.getAllByLabelText("重试")).toHaveLength(1);
  expect(utils.getAllByLabelText("返回")).toHaveLength(1);
  utils.getByTestId("playback-failure-icon");
  utils.getByTestId("playback-failure-retry");
};
const flat = (s: any) => (StyleSheet.flatten(typeof s === "function" ? s({ pressed: false }) : s) as any) ?? {};
const fakeTimers = () => jest.useFakeTimers({ doNotFake: ["requestAnimationFrame", "cancelAnimationFrame", "setImmediate", "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime"] as any });

describe("包A L1 统一失败/返回语义", () => {
  it("Player报错进池切源（M1），池败落骨架失败页 A，无自有资源幽灵钮", async () => {
    // 基线更新（2026-12-21 五问题整改 M1）：播放器报错不再停在 Player
    // 错误层，先进 resolver 换源池（排除当前源）；池无赢家落骨架失败态
    // （标题「播放失败」），三按钮/单返回/无幽灵钮断言不变，
    // 并加严断言池确实按名查了 B/C 两源、未查当前源 A。
    aMode = "ok";
    switchMode = "empty"; // 池内 B/C 搜索全空，快速落失败态
    const utils = await renderHome();
    await fireEvent.press(utils.getByLabelText("继续播"));
    await waitFor(() => utils.getByTestId("player-video-view"), { timeout: 6000 });
    const mark = searchRequests.length;
    await emit("statusChange", { status: "error" });
    await waitFor(() => utils.getByText("播放失败"), { timeout: 6000 });
    utils.getByTestId("player-skeleton");
    const poolHosts = searchRequests.slice(mark)
      .filter((r) => r.url.includes("ac=list") && r.url.includes("wd="))
      .map((r) => r.url);
    expect(poolHosts.some((u) => u.includes("cms-b.example.com"))).toBe(true);
    expect(poolHosts.some((u) => u.includes("cms-c.example.com"))).toBe(true);
    expect(poolHosts.some((u) => u.includes("cms-a.example.com"))).toBe(false);
    expect(utils.getAllByLabelText("重试")).toHaveLength(1);
    expect(utils.queryByLabelText("切换最快源")).toBeNull();
    expect(utils.queryByText(/当前源无法播放|没有其他可用源/)).toBeNull();
    utils.getByTestId("playback-failure-icon");
    utils.getByTestId("playback-failure-retry");
    expect(utils.queryByTestId("player-skeleton-controls")).toBeNull();
    // 返回只有一个（顶栏单返回，不与失败区重复）
    expect(utils.getAllByLabelText("返回")).toHaveLength(1);
    expect(utils.queryByText("资源与测速")).toBeNull();
  });
  it("播放器内换源进骨架后返回：退出播放链，不回落旧播放器", async () => {
    aMode = "ok"; switchMode = "hang";
    const utils = await renderHome();
    await fireEvent.press(utils.getByLabelText("继续播"));
    await waitFor(() => utils.getByTestId("player-video-view"), { timeout: 6000 });
    await emit("statusChange", { status: "error" });
    await waitFor(() => utils.getByLabelText("重试"), { timeout: 6000 });
    expect(utils.queryByLabelText("切换最快源")).toBeNull();
    // 重试含当前源腿（旧切换排除当前源）：当前源改挂死，池亦挂死，
    // 保持 loading 场景验返回退出
    aMode = "gate";
    await fireEvent.press(utils.getByLabelText("重试"));
    await waitFor(() => utils.getByTestId("player-skeleton-spinner"), { timeout: 6000 });
    // loading 只转圈，无进度/取址文字
    expect(utils.queryByText(/已查 \d+\/\d+ 个源|正在切换|正在从|源站较慢/)).toBeNull();
    await fireEvent.press(utils.getByLabelText("返回"));
    await waitFor(() => expect(utils.queryByTestId("player-skeleton")).toBeNull(), { timeout: 6000 });
    expect(utils.queryByTestId("player-video-view")).toBeNull();
    utils.getByLabelText("继续播");
  });
});

describe("包A L2/L4 大池截断与全失败立即结算", () => {
  it("L4 全源快速失败立即落失败态，不等满8秒池预算（假时钟100ms）", async () => {
    switchMode = "empty";
    const utils = await renderHome();
    await openFailure(utils);
    fakeTimers();
    try {
      await act(async () => { fireEvent.press(utils.getByLabelText("重试")); });
      await act(async () => { await jest.advanceTimersByTimeAsync(100); });
      await act(async () => {});
      expect(utils.getAllByLabelText("重试")).toHaveLength(1);
      expect(utils.queryByLabelText("切换最快源")).toBeNull();
      expect(utils.queryByTestId("player-skeleton-spinner")).toBeNull();
    } finally { jest.useRealTimers(); }
  });
  it("L2 大池截断16：17名后源不被请求，8000ms池预算内结算落失败（2026-12-23 新口径）", async () => {
    // 基线更新（2026-12-23 主线①b）：换源池硬截止为池启动后 8000ms
    // （RESOLVE_POOL_BUDGET_MS，旧 2000ms 两段串行物理进不了、全池
    // 误杀）；hedge 不再 abort 在途、下一波排队取槽。截断断言不变并
    // 加严：池内被请求源 ≤16 个不同源、后排源零请求，旧 2000ms 点
    // 不得提前落态（挂死源在途），8000ms 预算到必须落失败页 A。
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
      await act(async () => { fireEvent.press(utils.getByLabelText("重试")); });
      await act(async () => { await jest.advanceTimersByTimeAsync(1500); });
      await act(async () => {});
      const issued = searchRequests.slice(mark).map((r) => r.url);
      expect(issued.some((u) => u.includes("cms-extra"))).toBe(false);
      const issuedHosts = new Set(
        issued.map((u) => /https:\/\/([^/]+)\//.exec(u)?.[1]).filter(Boolean),
      );
      expect(issuedHosts.size).toBeLessThanOrEqual(16);
      // 旧预算点 2000ms（已推进 1500+500）：挂死源在途，不得提前落态
      await act(async () => { await jest.advanceTimersByTimeAsync(500); });
      await act(async () => {});
      expect(utils.queryByTestId("player-skeleton-spinner")).toBeTruthy();
      // 池预算 8000ms 到必须结算，不无限转圈
      await act(async () => { await jest.advanceTimersByTimeAsync(6100); });
      await act(async () => {});
      expect(
        searchRequests.slice(mark).some((r) => r.url.includes("cms-extra")),
      ).toBe(false);
      expect(utils.getAllByLabelText("重试")).toHaveLength(1);
      expect(utils.getAllByLabelText("返回")).toHaveLength(1);
      expect(utils.queryByLabelText("切换最快源")).toBeNull();
      expect(utils.queryByTestId("player-skeleton-spinner")).toBeNull();
    } finally {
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
  it("L5 loading 只转圈：无源名/秒数/慢提示/进度文字，进度进日志（池预算8秒）", async () => {
    // 2026-12-23 新口径（Lu 确认）：换源/取址 loading 只转圈，界面无
    // 取址文案/慢提示/已查进度；进度进诊断日志。auto 两阶段均验：
    // 取址阶段（0 秒）与池启动后（3.2 秒，旧慢提示时点）同口径。
    aMode = "gate";
    switchMode = "empty";
    const utils = await renderHome();
    fakeTimers();
    try {
      await act(async () => { fireEvent.press(utils.getByLabelText("继续播")); });
      utils.getByTestId("player-skeleton-spinner");
      expect(utils.queryByText(/正在从|正在切换|源站较慢|已查 \d+\/\d+|已等\d+秒/)).toBeNull();
      expect(utils.queryByLabelText("重试")).toBeNull();
      expect(utils.queryByLabelText("切换最快源")).toBeNull();
      expect(utils.getAllByLabelText("返回")).toHaveLength(1);
      await act(async () => { await jest.advanceTimersByTimeAsync(3200); });
      // 池已启动（600ms 对冲）且候选落定：仍只转圈，进度只进日志
      utils.getByTestId("player-skeleton-spinner");
      expect(utils.queryByText(/正在从|正在切换|源站较慢|已查 \d+\/\d+|已等\d+秒/)).toBeNull();
      const msgs = getFeedbackLogs().map((e: any) => String(e.message));
      expect(msgs.some((m) => /换源进度: 已查 0\/2/.test(m))).toBe(true);
      expect(msgs.some((m) => /换源进度: 已查 2\/2/.test(m))).toBe(true);
      // 池预算未到未落失败：仍在 loading、返回可用
      expect(utils.queryByLabelText("切换最快源")).toBeNull();
      expect(utils.queryByLabelText("重试")).toBeNull();
      expect(utils.getByLabelText("返回").props.accessibilityState?.disabled).toBeFalsy();
    } finally { jest.useRealTimers(); }
    await fireEvent.press(utils.getByLabelText("返回"));
  });
  it("L6/L7/L8 失败页 A 按钮主次+role+liveRegion+pressed反馈", async () => {
    const utils = await renderHome();
    await openFailure(utils);
    const retry = utils.getByLabelText("重试");
    const back = utils.getByLabelText("返回");
    expect(retry.props.accessibilityRole).toBe("button");
    // 顶栏单返回 role=button 且未禁用（可点性在用例末尾实测点按退出）；
    // Developer 已补齐顶栏返回 accessibilityRole=button 共 6 处
    // （搜索/详情 miniBar/详情 backBtn/播放器/我的子页/骨架顶栏），
    // 此处锁定骨架顶栏返回 role，防回退
    expect(back.props.accessibilityRole).toBe("button");
    expect(back.props.accessibilityState?.disabled).toBeFalsy();
    // 双钮：重试实色主钮 min128×48 + 切换资源描边钮（池空置灰）
    expect(utils.queryByLabelText("切换最快源")).toBeNull();
    utils.getByTestId("playback-failure-retry");
    utils.getByTestId("playback-failure-switch");
    utils.getByTestId("playback-failure-icon");
    expect(flat(retry.props.style).backgroundColor).toBe("#7A3BFF");
    expect(flat(retry.props.style).minWidth).toBe(128);
    expect(flat(retry.props.style).minHeight).toBe(48);
    expect(flat(retry.props.style).borderRadius).toBe(999);
    const sw = utils.getByLabelText("切换资源");
    expect(flat(sw.props.style).minWidth).toBe(128);
    expect(flat(sw.props.style).borderWidth).toBe(1);
    // 顶栏返回透明底（纯深色失败，无海报压暗）
    expect(flat(back.props.style).backgroundColor ?? "transparent").toBe("transparent");
    expect(flat(utils.getByTestId("player-skeleton-topbar").props.style).backgroundColor).toBe("transparent");
    expect(utils.queryByTestId("player-skeleton-poster")).toBeNull();
    // pressed 反馈见单元组件用例（pressIn 实测）
    // 失败标题 liveRegion 播报
    const title = utils.getByText("播放失败");
    expect(title.props.accessibilityLiveRegion).toBe("polite");
    // 顶栏/下方区片名在场，副文案在场
    expect(utils.getAllByText(/骨架测试剧/).length).toBeGreaterThan(0);
    utils.getByText("当前源不可用");
    // 顶栏单返回实测可点退出骨架
    await fireEvent.press(back);
    await waitFor(() => expect(utils.queryByTestId("player-skeleton")).toBeNull(), { timeout: 6000 });
  });
  it("L9/L12 ScrollView+安全区padding+16:9舞台+黑底+失败扩高（等高旧口径废止）", async () => {
    // 基线更新（2026-12-21 五问题整改第3轮）：竖屏失败态视频区扩高
    // 已批准（16:9 塞不下顶栏+失败内容+控制层），两态等高断言废止。
    // 新口径不放宽为「任意高」：失败内容区 minHeight 须 > loading，
    // 须 ≥ 失败页 A 内容真实下限（图标64+间隔14+标题20+间隔14+重试48
    // =160），且顶栏预留(top)+底部预留(bottom=0，无控制层)+失败高
    // 须被视频区 minHeight 真实容纳（扩高不是把内容撑出视频区）。
    aMode = "gate";
    const utils = await renderHome();
    await fireEvent.press(utils.getByLabelText("继续播"));
    await waitFor(() => utils.getByTestId("player-skeleton-spinner"), { timeout: 6000 });
    utils.getByTestId("player-skeleton-scroll");
    expect(flat(utils.getByTestId("player-skeleton").props.style).backgroundColor).toBe("#000000");
    expect(utils.queryByTestId("player-skeleton-poster")).toBeNull(); // 无海报舞台
    expect(flat(utils.getByTestId("player-skeleton-video").props.style).aspectRatio).toBeCloseTo(16 / 9, 2);
    const loadingH = flat(utils.getByTestId("player-skeleton-actions").props.style).minHeight;
    expect(typeof loadingH).toBe("number");
    await act(async () => { aGate.resolve(jsonRes({ list: [] })); });
    // 首腿空→detail回落腿再请求（gate已放行但aMode仍gate，新请求挂新gate？aGate已resolve同promise）
    await waitFor(() => utils.getByLabelText("重试"), { timeout: 6000 });
    expect(utils.queryByLabelText("切换最快源")).toBeNull();
    expect(utils.queryByTestId("player-skeleton-controls")).toBeNull();
    const actionS = flat(utils.getByTestId("player-skeleton-actions").props.style);
    const failedH = actionS.minHeight;
    expect(typeof failedH).toBe("number");
    expect(failedH).toBeGreaterThan(loadingH);
    expect(failedH).toBeGreaterThanOrEqual(160);
    expect(actionS.bottom).toBe(0);
    const videoMinH = flat(utils.getByTestId("player-skeleton-video").props.style).minHeight;
    expect(typeof videoMinH).toBe("number");
    expect(actionS.top + actionS.bottom + failedH).toBeLessThanOrEqual(videoMinH);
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
  it("L10 无海报纯深色骨架：源名在场，片名2行，集数未知显第1集", async () => {
    const longTitle = "这是一个非常非常长的片名用来验证截断行为骨架测试剧场版";
    await AsyncStorage.setItem("luna-watch-history", JSON.stringify([{
      ...histItem, title: longTitle, poster: "", currentEpisode: 1, episodes: undefined,
    }]));
    aMode = "gate";
    const utils = await renderHome();
    await fireEvent.press(utils.getByLabelText("继续播"));
    await waitFor(() => utils.getByTestId("player-skeleton-spinner"), { timeout: 6000 });
    expect(utils.queryByTestId("player-skeleton-poster")).toBeNull();
    expect(utils.getAllByText(/测试源A/).length).toBeGreaterThan(0);
    const titleNodes = utils.getAllByText(longTitle);
    expect(titleNodes.some((n: any) => n.props.numberOfLines === 2)).toBe(true);
    // 集数未知显第1集见单元组件用例（历史水合强制 episodes>=1）
    await fireEvent.press(utils.getByLabelText("返回"));
  });
});
