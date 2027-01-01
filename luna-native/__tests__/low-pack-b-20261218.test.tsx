// QA 先行（包B 横屏方向控制器 UI）：L01/L04-L18 + 新增双失败交错。
// 契约：沉浸态只随 confirmed 翻转（pending 遮罩）；全屏钮标签随意图
// 全屏/退出全屏；PiP 专用图标；横屏沉浸栏+紧凑栏；下方区卸载+滚动恢复；
// 画面比例适应/填充切换并持久化；字幕横竖屏区内 overlay 锚位
// （L13，2026-12-26 Lu 定版撤销方案 A strip、字幕移回播放界面内，
// 定版取代 strip 基线非删弱；精确公式见 subtitle-bar 套件）；
// 错误态单返回。
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { AppState, BackHandler, Dimensions, StyleSheet } from "react-native";
import * as ScreenOrientation from "expo-screen-orientation";
import * as NavigationBar from "expo-navigation-bar";
import App from "../App";
import { installFetch, makeFetchMock, playableStreamRes } from "./mock-fetch";
import { clearFeedbackLogs, getFeedbackLogs, setFeedbackEnabled } from "../src/feedbackLog";
import { __resetOrientationControllerForTest } from "../src/orientation";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);
// 等待预算与横屏套件对齐（CR-20261220）：全量负载下 waitFor 默认 ~1s
// 不够（同款 openPlayer 标记在横屏套件 5s 已复发超时），统一 10s；
// 多段链 it 给 40000 per-it 上限防撞 jest 30s。成功即返回不拖慢。
const WAIT = { timeout: 10000 };
const lockAsync = (ScreenOrientation as any).lockAsync as jest.Mock<any>;
const lockCalls = () => lockAsync.mock.calls.map((c: any[]) => c[0]);
// 第五批几何根治 supersede（2027-01-01 整改轮1）：布局方向事实源
// 改窗口尺寸（windowWidth>windowHeight），方向锁只管意图。旧 mock
// 锁成功但窗口仍竖屏=真机不存在的状态，下方区/遮罩断言随之失效。
// 忠实模拟真机：锁成功同时窗口旋转（横 844x390 同骨架 L9 先例、
// 竖恢复 750x1334）；锁失败的 override 不旋转、门控落定才旋转。
const setWindowForLock = (v: number) => {
  const d = v === 5 ? { width: 844, height: 390 } : { width: 750, height: 1334 };
  Dimensions.set({
    window: { ...d, scale: 2, fontScale: 1 },
    screen: { ...d, scale: 2, fontScale: 1 },
  } as any);
};
const lockSucceedsRotatingWindow = async (v: number) => { setWindowForLock(v); };

const navSetVisibility = (NavigationBar as any).setVisibilityAsync as jest.Mock<any>;
let orientationListener: ((e: any) => void) | null = null;
let appStateListener: ((s: string) => void) | null = null;
const playerListeners: Record<string, (p: any) => void> = {};
const mockPlayer: any = {
  currentTime: 0, duration: 100, bufferedPosition: 0, volume: 1, muted: false,
  playbackRate: 1, loop: false, maxResolution: null, availableVideoTracks: [],
  play: jest.fn(), pause: jest.fn(), replace: jest.fn(),
  addListener: jest.fn((ev: string, cb: any) => { playerListeners[ev] = cb; return { remove: jest.fn() }; }),
};
jest.mock("expo-video", () => {
  const React = require("react");
  const { View } = require("react-native");
  return {
    useVideoPlayer: jest.fn((_s: any, setup?: any) => { if (setup) setup(mockPlayer); return mockPlayer; }),
    VideoView: React.forwardRef((props: any, ref: any) => {
      React.useImperativeHandle(ref, () => ({ startPictureInPicture: jest.fn() }));
      return <View {...props} />;
    }),
    isPictureInPictureSupported: () => true,
  };
});

const eps3 = [1, 2, 3].map((n) => `第${n}集$https://a.com/${n}.m3u8`).join("#");
const detail = {
  vod_id: 601, vod_name: "横屏测试剧", vod_pic: "", type_name: "电视剧",
  vod_year: 2024, vod_actor: "张三", vod_content: "横屏简介标记文本", vod_play_url: eps3,
};
const mockFetch = makeFetchMock(async (u) => {
  if (u.includes("subs.example.com")) return { ok: true, status: 200, json: async () => ({}), text: async () => "WEBVTT\n\n00:00.000 --> 00:10.000\n字幕标记文本\n" };
  // CR-20261231 验可播：清单+非空分片（旧 mock 分片落 404 判 unplayable）
  const stream = playableStreamRes(u);
  if (stream) return stream;
  if (u.includes("ac=videolist") && u.includes("ids=601")) return { ok: true, status: 200, json: async () => ({ list: [detail] }), text: async () => "" };
  if (u.includes("ac=list") || u.includes("ac=videolist")) return { ok: true, status: 200, json: async () => ({ list: [{ vod_id: 601, vod_name: "横屏测试剧", vod_pic: "", type_name: "电视剧", vod_year: 2024, vod_hits: 10, vod_play_url: eps3 }], class: [{ type_id: 2, type_name: "电视剧" }], pagecount: 1 }), text: async () => "" };
  if (u.includes("search_subjects")) return { ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" };
  return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
});

const backHandlers: Array<() => boolean> = [];
beforeEach(async () => {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-video-sources", JSON.stringify([{ id: "s1", name: "测试源", api: "https://cms.example.com/api", enabled: true, isDefault: true }]));
  installFetch(mockFetch);
  __resetOrientationControllerForTest();
  orientationListener = null; appStateListener = null;
  (ScreenOrientation as any).addOrientationChangeListener = jest.fn((cb: any) => {
    orientationListener = cb; return { remove: jest.fn() };
  });
  jest.spyOn(AppState, "addEventListener").mockImplementation((_ev: any, cb: any) => {
    appStateListener = cb; return { remove: jest.fn() } as any;
  });
  lockAsync.mockClear(); setWindowForLock(3); lockAsync.mockImplementation(lockSucceedsRotatingWindow);
  navSetVisibility.mockClear(); navSetVisibility.mockImplementation(async () => {});
  mockPlayer.replace.mockClear();
  backHandlers.length = 0;
  jest.spyOn(BackHandler, "addEventListener").mockImplementation((_ev: any, cb: any) => {
    backHandlers.push(cb);
    return { remove: () => { const i = backHandlers.indexOf(cb); if (i >= 0) backHandlers.splice(i, 1); } } as any;
  });
  setFeedbackEnabled(true);
  await clearFeedbackLogs();
});
afterEach(async () => { jest.restoreAllMocks(); await act(async () => { cleanup(); }); });

const openPlayer = async (utils: any) => {
  // 去竞争（CR-20261220 整改 Low-1，与横屏套件 openPlayer 同条件）：
  // 先等挂载竞速落定（首页卡上屏=主源胜出、全局锁竖已发）再点分类，
  // 防 mockClear 后挂载锁竖迟到污染 [5,3] 序列
  await waitFor(() => {
    utils.getByText("横屏测试剧");
    expect(lockCalls()).toContain(3);
  }, WAIT);
  await fireEvent.press(utils.getByLabelText("分类"));
  await waitFor(() => utils.getByText("横屏测试剧"), WAIT);
  await fireEvent.press(utils.getByLabelText("横屏测试剧"));
  await waitFor(() => utils.getByText(/播放第1集/), WAIT);
  await fireEvent.press(utils.getByText(/播放第1集/));
  // 合并等待段：一个 waitFor 同时等落定状态（暂停钮+下方简介标记）
  await waitFor(() => {
    utils.getByLabelText("暂停");
    utils.getByText("横屏简介标记文本");
  }, WAIT);
  lockAsync.mockClear();
};
const fsBtn = (utils: any) => utils.queryByLabelText("退出全屏") || utils.getByLabelText("全屏");
const belowVisible = (utils: any) => !!utils.queryByText("横屏简介标记文本");
const enterLandscape = async (utils: any) => {
  await fireEvent.press(fsBtn(utils));
  await waitFor(() => expect(belowVisible(utils)).toBe(false), WAIT);
};
const logsJoined = () => JSON.stringify(getFeedbackLogs());
const deferred = () => { let resolve!: () => void; let reject!: (e: any) => void; const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; }); return { promise, resolve, reject }; };

describe("包B L01/新增 控制器 UI", () => {
  it("L01 pending 不翻沉浸态+过渡遮罩，成功才隐藏下方区", async () => {
    const gate = deferred();
    // 门控落定才旋转窗口（pending 期窗口仍竖屏，布局不先闪）
    const gatedLock = (v: number) => gate.promise.then(() => setWindowForLock(v));
    lockAsync.mockImplementation(gatedLock);
    const utils = await render(<App />);
    await openPlayer(utils);
    lockAsync.mockImplementation(gatedLock);
    await fireEvent.press(fsBtn(utils));
    expect(belowVisible(utils)).toBe(true); // 物理未转，布局不先闪
    expect(utils.queryByTestId("orientation-transition")).not.toBeNull();
    await act(async () => { gate.resolve(); });
    await waitFor(() => expect(belowVisible(utils)).toBe(false), WAIT);
    expect(utils.queryByTestId("orientation-transition")).toBeNull();
  }, 40000);

  it("新增双失败交错：进横失败+退横补发失败，UI 竖屏下方可见、标签全屏", async () => {
    const gates: any[] = [];
    const utils = await render(<App />);
    await openPlayer(utils);
    lockAsync.mockImplementation(() => { const d = deferred(); gates.push(d); return d.promise; });
    await fireEvent.press(fsBtn(utils)); // 意图横
    await fireEvent.press(fsBtn(utils)); // 意图竖（连点）
    await act(async () => { gates[0].reject(new Error("enter")); });
    await waitFor(() => expect(gates.length).toBe(2), WAIT);
    await act(async () => { gates[1].reject(new Error("exit")); });
    await waitFor(() => expect(belowVisible(utils)).toBe(true), WAIT);
    expect(utils.queryByLabelText("全屏")).not.toBeNull();
    expect(utils.queryByLabelText("退出全屏")).toBeNull();
    expect(lockCalls()).toEqual([5, 3]);
  }, 40000);

  it("L05 物理方向事件对账：外部转横同步沉浸态，外部转竖恢复", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    expect(orientationListener).not.toBeNull();
    // 外部物理旋转同时窗口尺寸翻转（第五批布局随窗口）
    await act(async () => { setWindowForLock(5); orientationListener!({ orientationInfo: { orientation: 3 } }); });
    await waitFor(() => expect(belowVisible(utils)).toBe(false), WAIT);
    await act(async () => { setWindowForLock(3); orientationListener!({ orientationInfo: { orientation: 1 } }); });
    await waitFor(() => expect(belowVisible(utils)).toBe(true), WAIT);
  }, 40000);

  it("L06 前台恢复补锁当前意图（竖屏补竖、横屏补横）", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    expect(appStateListener).not.toBeNull();
    lockAsync.mockClear();
    await act(async () => { appStateListener!("active"); });
    await waitFor(() => expect(lockCalls()).toContain(3), WAIT);
    await enterLandscape(utils);
    lockAsync.mockClear();
    await act(async () => { appStateListener!("background"); });
    expect(lockCalls()).toEqual([]);
    await act(async () => { appStateListener!("active"); });
    await waitFor(() => expect(lockCalls()).toContain(5), WAIT);
  }, 40000);
});

describe("包B L04 文案与日志", () => {
  it("进横失败 Toast 分开文案+操作/失败日志；成功记成功日志", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    lockAsync.mockImplementationOnce(async () => { throw new Error("nope"); });
    await fireEvent.press(fsBtn(utils));
    // Toast 2.4s 过期：press 的 act flush 后同步断言，不 waitFor 轮询碰运气
    utils.getByText(/横屏切换失败/);
    expect(utils.queryByText("当前环境不支持全屏")).toBeNull();
    expect(logsJoined()).toMatch(/方向锁|横屏/);
    await enterLandscape(utils);
    await waitFor(() => expect(logsJoined()).toMatch(/横屏.*成功|方向锁.*成功/), WAIT);
  }, 40000);
  it("退横失败 Toast 为退横文案（与进横不同）", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    await enterLandscape(utils);
    lockAsync.mockImplementationOnce(async () => { throw new Error("nope"); });
    await fireEvent.press(fsBtn(utils));
    // Toast 2.4s 过期：同步断言（同上）
    utils.getByText(/退出横屏失败/);
    expect(belowVisible(utils)).toBe(false); // 回滚横屏 L03 保留
  }, 40000);
});

describe("包B L08-L13 UI 适配", () => {
  it("L08 全屏钮标签/selected/44宽；L09 PiP 在更多抽屉专用图标不与全屏同形", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    expect(utils.queryByTestId("pip-icon")).toBeNull(); // 不常驻顶栏
    await fireEvent.press(utils.getByLabelText("更多"));
    await waitFor(() => utils.getByTestId("player-more-drawer"), WAIT);
    expect(utils.queryByTestId("pip-icon")).not.toBeNull();
    utils.getByLabelText("画中画");
    await fireEvent.press(utils.getAllByLabelText("关闭").at(-1)!);
    const btn = fsBtn(utils);
    expect(StyleSheet.flatten(btn.props.style)?.width).toBeGreaterThanOrEqual(44);
    expect(btn.props.accessibilityState?.selected).toBe(false);
    await enterLandscape(utils);
    const exitBtn = utils.getByLabelText("退出全屏");
    expect(exitBtn.props.accessibilityState?.selected).toBe(true);
  }, 40000);

  it("L10 横屏隐藏导航栏、音量假控件全删，退横恢复导航栏", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    expect(utils.queryByText("音量")).toBeNull(); // 音量钮/微标签全删
    expect(utils.queryByLabelText("音量")).toBeNull();
    await enterLandscape(utils);
    await waitFor(() => expect(navSetVisibility).toHaveBeenCalledWith("hidden"), WAIT);
    expect(utils.queryByText("音量")).toBeNull();
    await fireEvent.press(fsBtn(utils));
    await waitFor(() => expect(belowVisible(utils)).toBe(true), WAIT);
    await waitFor(() => expect(navSetVisibility).toHaveBeenCalledWith("visible"), WAIT);
  }, 40000);

  it("L11 横屏卸载下方区，退横恢复滚动位置", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    const scroll = utils.getByTestId("player-below-scroll");
    await fireEvent(scroll, "scroll", { nativeEvent: { contentOffset: { x: 0, y: 320 }, contentSize: { width: 390, height: 1600 }, layoutMeasurement: { width: 390, height: 600 } } });
    await enterLandscape(utils);
    expect(utils.queryByTestId("player-below-scroll")).toBeNull();
    await fireEvent.press(fsBtn(utils));
    await waitFor(() => expect(belowVisible(utils)).toBe(true), WAIT);
    const restored = utils.getByTestId("player-below-scroll");
    expect(restored.props.contentOffset?.y).toBe(320);
  }, 40000);

  it("L12 画面比例适应/填充切换（更多抽屉）+持久化", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    expect(utils.getByTestId("player-video-view").props.contentFit).toBe("contain");
    await enterLandscape(utils);
    expect(utils.queryByLabelText(/适应|填充/)).toBeNull(); // 不常驻
    await fireEvent.press(utils.getByLabelText("更多"));
    await waitFor(() => utils.getByLabelText("适应"), WAIT);
    await fireEvent.press(utils.getByLabelText("适应"));
    await waitFor(() => expect(utils.getByTestId("player-video-view").props.contentFit).toBe("cover"), WAIT);
    await waitFor(async () => {
      const raw = await AsyncStorage.getItem("luna-playback-settings");
      expect(JSON.parse(raw || "{}").aspect).toBe("fill");
    }, WAIT);
    await fireEvent.press(utils.getByLabelText("填充")); // 抽屉内切换后标签翻转
    await waitFor(() => expect(utils.getByTestId("player-video-view").props.contentFit).toBe("contain"), WAIT);
    await fireEvent.press(utils.getAllByLabelText("关闭").at(-1)!);
  }, 40000);

  it("L13 字幕区内 overlay：竖屏 bottom=底栏实测高+6（A1）、无 strip，横屏 overlay 保留", async () => {
    // 2026-12-26 Lu 定版：撤销竖屏区下 strip，横竖一致区内 overlay；
    // 控件显 bottom=barH+6（底栏瘦身 A1），字号封顶 1.3。
    await AsyncStorage.setItem("luna-subtitle-url", "https://subs.example.com/s.vtt");
    const utils = await render(<App />);
    await openPlayer(utils);
    await waitFor(() => utils.getByText("字幕标记文本"), WAIT);
    expect(utils.queryByTestId("player-subtitle-strip")).toBeNull();
    expect(utils.queryByTestId("slow-status-row")).toBeNull();
    const overlay = utils.getByTestId("player-subtitle-overlay");
    const cue = within(overlay).getByText("字幕标记文本");
    expect(utils.getAllByText("字幕标记文本")).toHaveLength(1);
    const overlayStyle = StyleSheet.flatten(overlay.props.style) || {};
    expect(overlayStyle.position).toBe("absolute");
    expect(overlay.props.pointerEvents).toBe("none");
    const bottomOf = (n: any) => {
      const b = (StyleSheet.flatten(n.props.style) || {}).bottom;
      return typeof b === "number" ? b : b?.__getValue?.();
    };
    expect(bottomOf(overlay)).toBe(66); // 竖点播 A1 bar60+6
    expect(cue.props.maxFontSizeMultiplier).toBeLessThanOrEqual(1.3);
    // 底栏实测高变化字幕跟随避让：视觉高 64 -> bottom=70。
    // 小退步①同步（CR-20261226-small-regressions）：onLayout 高含
    // 顶部透明垫层 12、回注时扣垫层，故注入 layout 高=64+12=76
    // （同 bottom-slim/small-regressions 72->锚66 口径，非删弱）。
    const bar = utils.getByTestId("player-bottom-bar");
    await fireEvent(bar, "layout", { nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 76 } } });
    await waitFor(() => expect(bottomOf(utils.getByTestId("player-subtitle-overlay"))).toBe(70), WAIT);
    within(utils.getByTestId("player-subtitle-overlay")).getByText("字幕标记文本");
    // 横屏 overlay 保留：无 strip，cue 区内 absolute 锚位 bottom>0
    await enterLandscape(utils);
    expect(utils.queryByTestId("player-subtitle-strip")).toBeNull();
    const landOverlay = utils.getByTestId("player-subtitle-overlay");
    within(landOverlay).getByText("字幕标记文本");
    expect(bottomOf(landOverlay)).toBeGreaterThan(0);
  }, 40000);
});

describe("包B L17/L18", () => {
  it("L17 免责声明 Modal supportedOrientations 双向", async () => {
    await AsyncStorage.removeItem("luna-disclaimer-accepted");
    const utils = await render(<App />);
    await waitFor(() => utils.getByText("使用声明"), WAIT);
    let found: any = null;
    const walk = (n: any) => { if (!n || typeof n !== "object" || found) return; if (n.type === "Modal" && n.props?.visible) found = n.props; (n.children || []).forEach(walk); };
    walk(utils.container);
    expect(found?.supportedOrientations).toEqual(expect.arrayContaining(["portrait", "landscape"]));
  });

  it("L18 错误态单返回（失败页 A）：控件全隐藏不与错误层叠，只留顶栏单返回+渐变重试单钮", async () => {
    // 基线更新（2026-12-23 失败页 A，Lu 确认）：单源报错先进换源池，
    // 池无候选落骨架失败态；失败态播放控件全隐藏（进度/控制行/锁屏/
    // 音量/画中画，资源/全屏不保留），无切换钮/无提示词，只留顶栏
    // 单返回 + 图标标题 + 渐变重试单钮。
    const utils = await render(<App />);
    await openPlayer(utils);
    await act(async () => { playerListeners.statusChange?.({ status: "error" }); });
    await waitFor(() => utils.getByText("播放失败"), WAIT);
    utils.getByTestId("player-skeleton");
    expect(utils.getAllByLabelText("返回")).toHaveLength(1);
    expect(utils.getByLabelText("返回").props.accessibilityState?.disabled).toBeFalsy();
    expect(utils.getAllByLabelText("重试")).toHaveLength(1);
    utils.getByTestId("playback-failure-icon");
    utils.getByTestId("playback-failure-retry");
    for (const label of ["暂停", "播放", "上一集", "下一集", "字幕", "画质", "倍速", "选集", "资源", "全屏", "锁定", "音量", "画中画", "播放进度", "切换最快源"]) {
      expect(utils.queryByLabelText(label)).toBeNull();
    }
    expect(utils.queryByTestId("player-skeleton-controls")).toBeNull();
    expect(utils.queryByText("没有其他可用源可切换")).toBeNull();
    expect(utils.queryByText(/当前源无法播放|源站响应超时|所有源均未找到/)).toBeNull();
  }, 40000);
});
