// QA 定稿（2027-01-02，CR-20270102-export-landscape-fix，全套道）。
// 只 QA 写用例，禁止改业务代码；本文件 = 验收标准 + 修前红证据。
// 变更单：~/workspace/ops-system/changes/20270102-export-landscape-fix.md
// 审计：~/workspace/ops-system/reports/20270102-export-audit.md
// 根因（审计）：水合任一键失败/超时 -> phase=partial ->
// ctx.hydrated=false -> Feedback 保存/分享/清空三钮 disabled 且
// exportReport 静默 return，诊断通道在最需要时被关死；失败键名
// 不进日志、常驻条无失败域无关闭；34 键统一 2.5s 超时大键易误杀；
// 我的页滚动日志 3s 节流仍高频通知重渲染；横屏控件层边距/遮罩/
// 中心钮与横屏窗口+安全区脱节（标题/源名右端截断、右侧灰带、
// 中心双钮重叠）。
//
// ==== 完成条件 -> 用例映射（Developer 实现须满足，写法不限）====
// A1 partial（ready=true 且 hydrated=false）下保存/分享可用
//    （props.disabled 与 accessibilityState.disabled 均假，点击真走
//    导出流程：打包 zip + SAF 保存 / 系统分享；state.json 标注
//    phase=partial 与失败键名）；清空仍禁用
//    （accessibilityState.disabled=true）且点击有提示（toast）+
//    记日志、不弹确认、不清日志。禁用态须可点以便给提示：
//    Pressable 本身不得 disabled=true 把点击吞掉（无障碍态表达
//    禁用、onPress 给提示+日志），或等价外层可点结构。
//    接缝（新增 ctx 字段，QA 按此传参、开发按此实现）：
//    ctx.hydrationPhase?: "unknown"|"partial"|"ready"、
//    ctx.hydrationFailedKeys?: string[]；App 水合落定时写入，
//    Feedback 导出 state.json 标注二者。partial 口径同时与既有
//    ready/hydrated 一致（ready=true、hydrated=false），不得只认
//    新字段而让既有口径下仍禁用。
// A2 失败键名进诊断日志（每次 settle/重试落定都记，含键名）；
//    常驻条（全局 FailureRow 与首页域行同口径）显示失败域
//    （如视频源/主题外观/历史，人话域名而非只显键名）且可关闭。
//    接缝：FailureRow 新增可选 onClose?: () => void、
//    closeLabel?: string，传 onClose 时渲染独立关闭钮
//    （accessibilityLabel=closeLabel 或「关闭」），点关闭不触发
//    重试 onPress。关闭仅本会话隐藏：重开 App（新会话）同键仍
//    失败时常驻条必须再出现，不得持久化关闭毁掉失败感知。
// A3 禁用点击禁止静默：清空（partial/零日志）、诊断开关
//    （partial）等禁用点击必须 toast 提示 + 记日志，状态不变。
// A4 水合大键分级超时：大键（历史/视频源/分类缓存/最新缓存等）
//    超时阈值 > 小键 2.5s（大键 2.6s 才返回仍算成功、不落
//    partial、值被应用）；小键超时不变（2.6s 未返回即落
//    partial）；大键阈值有界（<=10s，永不返回最终落 partial
//    并记失败键名，不无限挂起品牌门）。
// A5 滚动日志降频：我的主页与设置子页高频滚动 10s 窗口内
//    滚动日志 <=2 条（现状 3s 节流约 4 条），且降频不是删日志
//    （窗口外再滚仍落一条）。实现可调大节流间隔/去抖/合并，
//    口径以落日志条数计。
// B1 横屏顶栏标题/源名与底栏边距含安全区不截断：顶栏/底栏
//    左右 padding >= 安全区 inset + 12dp 基础边距；标题与源名
//    可收缩（flexShrink>=1 或 flex+minWidth:0，源名容器同口径）
//    + numberOfLines=1 省略兜底，长标题/长源名/小屏横屏下
//    更多钮与全屏钮仍在场不被挤出。
// B2 横屏遮罩（顶/底栏 mediaShade 层，含未来渐变遮罩）铺满
//    横屏宽：顶栏 left/right=0；底栏背景层在带 padding 的容器
//    内必须反向补偿 padding（left<=-paddingLeft、
//    right<=-paddingRight）或移出 padding 容器铺满，不得在
//    安全区侧留未覆盖竖带。
// B3 中心暂停/播放只渲染一个钮：中心主钮与暂停态指示钮互斥
//    由构造保证（指示钮守卫含 !centerVisible，或删指示钮且
//    centerVisible 含 userPaused 使暂停+控件隐藏时中心钮仍在）；
//    快速连点暂停/播放每步恰一个中心 play/pause 图标、标签翻转。
//
// ==== 异常用例覆盖表（Lu 2027-01-02 硬规则：功能×异常×用例）====
// 导出   partial          A1-partial分享 / A1-partial保存
// 导出   流程失败         A1-partial分享失败不卡死
// 导出   空数据(零日志)   A1-partial零日志仍可导出
// 清空   禁用点击         A1-partial清空禁用点击 / A3-零日志清空禁用点击
// 清空   确认取消         A3-清空确认取消保留日志（回归守护）
// 开关   禁用点击         A3-partial诊断开关禁用点击
// 常驻条 重试仍失败       A2-重试仍失败条保留且再记键名
// 常驻条 关闭后再失败     A2-关闭仅本会话重开再现
// 常驻条 失败域/关闭接缝  A2-FailureRow关闭钮 / A2-视频源失败域+键名日志
// 水合   大键超时边界     A4-大键2.6s返回成功 / A4-大键永不返回有界落partial
// 水合   小键失败/超时    A4-小键2.6s未返回落partial
// 水合   全键失败         A2-全键失败不崩且日志含多键名
// 滚动   高频滚动         A5-主页高频滚动降频 / A5-子页高频滚动降频
// 横屏   长标题/长源名    B1-长标题长源名边距与收缩
// 横屏   小屏横屏         B1-小屏横屏边距与收缩
// 横屏   遮罩铺满         B2-底栏遮罩补偿padding铺满
// 横屏   暂停播放快速切换 B3-快速连点恰一钮 / B3-互斥构造契约
// 证据等级：组件/App 行为 + 样式契约防退步，不宣称真机像素；
// 导出真机保存/分享、横屏截断/灰带/双钮以真机截图验收（G4）。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Dimensions, StyleSheet, Text } from "react-native";
import * as SafeArea from "react-native-safe-area-context";
import * as ScreenOrientation from "expo-screen-orientation";
import App from "../App";
import { FeedbackPage } from "../src/Feedback";
import { FailureRow } from "../src/FailureRow";
import { ProfileHome, SubpageShell } from "../src/Profile";
import { PlayerPage, __setFirstFrameSwitchMsForTest, __setSlowBufferMsForTest } from "../src/Player";
import { __resetOrientationControllerForTest } from "../src/orientation";
import { clearFeedbackLogs, getFeedbackLogs, setFeedbackEnabled } from "../src/feedbackLog";
import { darkTokens } from "../src/theme";
import { tr, trf } from "../src/i18n";
import { makeCtx } from "./ctx-fixture";

declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// ---- 外部依赖 mock 注册表（同 feedback-20261216 口径）----
type FbMocks = {
  captureCalls: any[][];
  zipCalls: any[][];
  writeCalls: any[][];
  shareCalls: any[][];
  share: (...args: any[]) => Promise<any>;
  safCalls: any[][];
};
const fbMocks = (): FbMocks => (globalThis as any).__fbMocks as FbMocks;

jest.mock(
  "react-native-view-shot",
  () => {
    const React = require("react");
    const { View } = require("react-native");
    const capture = (...args: any[]) => {
      ((globalThis as any).__fbMocks as FbMocks).captureCalls.push(args);
      return Promise.resolve("QkFTRTY0UE5HREFUQQ==");
    };
    const ViewShot = (props: any) => React.createElement(View, props, props?.children);
    return { __esModule: true, default: ViewShot, captureScreen: capture, captureRef: capture };
  },
  { virtual: true },
);
jest.mock(
  "fflate",
  () => ({
    zipSync: (...args: any[]) => {
      ((globalThis as any).__fbMocks as FbMocks).zipCalls.push(args);
      return new Uint8Array([80, 75, 3, 4]);
    },
    strToU8: (s: string) => new TextEncoder().encode(s),
    strFromU8: (u: Uint8Array) => new TextDecoder().decode(u),
  }),
  { virtual: true },
);
jest.mock(
  "expo-sharing",
  () => ({
    isAvailableAsync: () => Promise.resolve(true),
    shareAsync: (...args: any[]) => {
      const m = (globalThis as any).__fbMocks as FbMocks;
      m.shareCalls.push(args);
      return m.share(...args);
    },
  }),
  { virtual: true },
);
const fileSystemMock = () => ({
  cacheDirectory: "file:///cache/",
  documentDirectory: "file:///docs/",
  EncodingType: { UTF8: "utf8", Base64: "base64" },
  writeAsStringAsync: (...args: any[]) => {
    ((globalThis as any).__fbMocks as FbMocks).writeCalls.push(args);
    return Promise.resolve(undefined);
  },
  readAsStringAsync: () => Promise.resolve("QkFTRTY0UE5HREFUQQ=="),
  getInfoAsync: () => Promise.resolve({ exists: true, size: 1024 }),
  deleteAsync: () => Promise.resolve(undefined),
  makeDirectoryAsync: () => Promise.resolve(undefined),
  StorageAccessFramework: {
    requestDirectoryPermissionsAsync: (...args: any[]) => {
      ((globalThis as any).__fbMocks as FbMocks).safCalls.push(["requestDirectory", ...args]);
      return Promise.resolve({ granted: true, directoryUri: "content://tree/primary%3ADownload" });
    },
    createFileAsync: (...args: any[]) => {
      ((globalThis as any).__fbMocks as FbMocks).safCalls.push(["createFile", ...args]);
      return Promise.resolve("content://tree/primary%3ADownload/luna-feedback.zip");
    },
    writeAsStringAsync: (...args: any[]) => {
      ((globalThis as any).__fbMocks as FbMocks).safCalls.push(["safWrite", ...args]);
      return Promise.resolve(undefined);
    },
    deleteAsync: () => Promise.resolve(undefined),
  },
});
jest.mock("expo-file-system/legacy", () => fileSystemMock());
jest.mock("expo-file-system", () => fileSystemMock());

// expo-video mock（App/Player 共用，listeners 供缓冲态驱动）
const mockListeners: Record<string, Array<(p: any) => void>> = {};
const mockPlayer: any = {
  currentTime: 0, duration: 100, bufferedPosition: 0, volume: 1, muted: false,
  playbackRate: 1, loop: false, maxResolution: null, subtitleTrack: null,
  availableVideoTracks: [], availableSubtitleTracks: [],
  play: jest.fn(), pause: jest.fn(), replace: jest.fn(), replay: jest.fn(),
  seekBy: jest.fn((s: number) => { mockPlayer.currentTime += s; }),
  addListener: jest.fn((ev: string, cb: (p: any) => void) => {
    (mockListeners[ev] ||= []).push(cb);
    return { remove: jest.fn() };
  }),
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

const WAIT = { timeout: 10000 };
const origGetItem = AsyncStorage.getItem.bind(AsyncStorage);
const realFetch = (globalThis as any).fetch;
const mockInsets = (SafeArea as any).useSafeAreaInsets() as any;
const lockAsync = (ScreenOrientation as any).lockAsync as jest.Mock<any>;
let locks: Array<{ resolve: () => void; reject: (e: any) => void }> = [];

const flush = async (rounds = 10) => {
  for (let i = 0; i < rounds; i++) await act(async () => { await Promise.resolve(); });
};
const advance = async (ms: number) => {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  await flush();
};
const useFake = () =>
  jest.useFakeTimers({
    doNotFake: ["requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
      "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime"] as any,
  });

// ---- 通用树遍历/样式工具 ----
const flattenChildren = (c: any): string => {
  if (c === null || c === undefined || typeof c === "boolean") return "";
  if (typeof c === "string" || typeof c === "number") return String(c);
  if (Array.isArray(c)) return c.map(flattenChildren).join("");
  if (typeof c === "object" && c.props?.children !== undefined) return flattenChildren(c.props.children);
  return "";
};
const allTexts = (ui: any): string[] => {
  const out: string[] = [];
  const walk = (node: any) => {
    if (!node || typeof node !== "object") return;
    const typeName = typeof node.type === "string" ? node.type : node.type?.displayName || node.type?.name || "";
    if (node.type === Text || typeName === "Text") out.push(flattenChildren(node.props?.children));
    (node.children || []).forEach(walk);
  };
  walk(ui.container);
  return out;
};
const joinedText = (ui: any) => allTexts(ui).join("\n");
const walkNodes = (root: any, fn: (n: any) => void) => {
  if (!root || typeof root !== "object") return;
  fn(root);
  (root.children || []).forEach((c: any) => walkNodes(c, fn));
};
const flat = (style: any): Record<string, any> => (StyleSheet.flatten(style) as Record<string, any>) ?? {};
const logsText = () => JSON.stringify(getFeedbackLogs());
const logCountMatching = (re: RegExp) =>
  getFeedbackLogs().filter((l: any) => re.test(l.message)).length;
const a11yDisabled = (el: any): boolean => el.props.accessibilityState?.disabled === true;
const trulyEnabled = (el: any): boolean =>
  !el.props.disabled && el.props.accessibilityState?.disabled !== true;

const installEmptyFetch = () => {
  (globalThis as any).fetch = jest.fn(async (url: any): Promise<any> => {
    const u = String(url);
    if (u.includes("search_subjects")) {
      return { ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" };
    }
    return { ok: true, status: 200, json: async () => ({ list: [], class: [] }), text: async () => "" };
  });
};

beforeEach(async () => {
  (globalThis as any).__DEV__ = true;
  (globalThis as any).__fbMocks = {
    captureCalls: [], zipCalls: [], writeCalls: [], shareCalls: [], safCalls: [],
    share: () => Promise.resolve(undefined),
  } satisfies FbMocks;
  (AsyncStorage as any).getItem = origGetItem;
  await AsyncStorage.clear();
  await clearFeedbackLogs();
  setFeedbackEnabled(true);
  await AsyncStorage.clear();
  installEmptyFetch();
  Dimensions.set({
    window: { width: 390, height: 844, scale: 2, fontScale: 1 },
    screen: { width: 390, height: 844, scale: 2, fontScale: 1 },
  } as any);
  Object.assign(mockInsets, { top: 0, left: 0, bottom: 0, right: 0 });
  Object.keys(mockListeners).forEach((k) => delete mockListeners[k]);
  mockPlayer.currentTime = 0;
  mockPlayer.play.mockClear(); mockPlayer.pause.mockClear(); mockPlayer.replace.mockClear();
  locks = [];
  lockAsync.mockClear();
  lockAsync.mockImplementation(
    () => new Promise<void>((resolve, reject) => locks.push({ resolve, reject })),
  );
  __resetOrientationControllerForTest();
  __setSlowBufferMsForTest(60000);
  __setFirstFrameSwitchMsForTest(60000);
});
afterEach(async () => {
  await act(async () => { cleanup(); });
  (AsyncStorage as any).getItem = origGetItem;
  (globalThis as any).fetch = realFetch;
  jest.clearAllTimers();
  jest.useRealTimers();
});

// ================= A1/A3：Feedback 页 partial 导出/清空/禁用 =================
const partialCtx = (showToast: any) =>
  makeCtx({
    ready: true, hydrated: false, showToast,
    hydrationPhase: "partial", hydrationFailedKeys: ["luna-video-sources"],
  } as any);
const readyCtx = (showToast: any) =>
  makeCtx({
    ready: true, hydrated: true, showToast,
    hydrationPhase: "ready", hydrationFailedKeys: [],
  } as any);
const zipStateText = (): string => {
  const call = fbMocks().zipCalls.at(-1);
  expect(call).toBeDefined();
  const files = call![0] as Record<string, any>;
  return Object.entries(files)
    .map(([name, data]) => {
      const raw = Array.isArray(data) ? data[0] : data;
      const content = typeof raw === "string" ? raw
        : raw instanceof Uint8Array ? new TextDecoder().decode(raw)
        : JSON.stringify(raw ?? "");
      return `${name}\n${content}`;
    })
    .join("\n");
};

describe("A1 partial 导出解禁、清空仍禁（修前红）", () => {
  it("A1-partial分享：保存/分享不禁用，点击分享真走导出且 state 标注 partial+失败键", async () => {
    const showToast = jest.fn();
    const ui: any = await render(<FeedbackPage ctx={partialCtx(showToast)} />);
    await flush();
    const save = ui.getByLabelText("保存到下载");
    const share = ui.getByLabelText("分享");
    expect(trulyEnabled(save)).toBe(true);
    expect(trulyEnabled(share)).toBe(true);
    await fireEvent.press(share);
    await waitFor(() => expect(fbMocks().shareCalls.length).toBe(1), WAIT);
    expect(fbMocks().zipCalls.length).toBeGreaterThanOrEqual(1);
    const state = zipStateText();
    expect(state).toMatch(/partial/);
    expect(state).toContain("luna-video-sources");
  });

  it("A1-partial保存：点击保存真走 SAF 写下载目录，不静默返回", async () => {
    const showToast = jest.fn();
    const ui: any = await render(<FeedbackPage ctx={partialCtx(showToast)} />);
    await flush();
    const save = ui.getByLabelText("保存到下载");
    expect(trulyEnabled(save)).toBe(true);
    await fireEvent.press(save);
    await waitFor(
      () => expect(fbMocks().safCalls.some((c) => c[0] === "safWrite")).toBe(true),
      WAIT,
    );
    expect(fbMocks().zipCalls.length).toBeGreaterThanOrEqual(1);
    expect(zipStateText()).toMatch(/partial/);
  });

  it("A1-partial清空禁用点击：accessibility 禁用、点击 toast+日志、日志保留不弹确认", async () => {
    const showToast = jest.fn();
    const { logFeedback } = require("../src/feedbackLog");
    logFeedback("操作 诊断证据 保留标记");
    const before = getFeedbackLogs().length;
    const ui: any = await render(<FeedbackPage ctx={partialCtx(showToast)} />);
    await flush();
    const clear = ui.getByLabelText(/清空.*日志/);
    expect(a11yDisabled(clear)).toBe(true);
    await fireEvent.press(clear);
    await flush();
    // 提示：toast 非空且说明不可清空/加载失败类原因
    expect(showToast).toHaveBeenCalled();
    expect(String(showToast.mock.calls.at(-1)?.[0] ?? "")).toMatch(
      /清空|加载失败|部分|partial|证据|未完成|不可|禁用/,
    );
    // 日志：禁用点击本身落日志
    expect(logsText()).toMatch(/清空[^\n"]*(禁用|不可|partial|加载失败|未完成|证据)/);
    // 证据保留、无确认行
    expect(getFeedbackLogs().length).toBeGreaterThanOrEqual(before);
    expect(logsText()).toContain("保留标记");
    expect(ui.queryByLabelText(/确认清空/)).toBeNull();
  });

  it("A1-partial分享失败不卡死：share 拒绝 toast+日志，按钮恢复可用、清空仍禁用", async () => {
    const showToast = jest.fn();
    fbMocks().share = () => Promise.reject(new Error("share boom"));
    const ui: any = await render(<FeedbackPage ctx={partialCtx(showToast)} />);
    await flush();
    expect(trulyEnabled(ui.getByLabelText("分享"))).toBe(true);
    await fireEvent.press(ui.getByLabelText("分享"));
    await waitFor(() => expect(fbMocks().shareCalls.length).toBe(1), WAIT);
    await waitFor(
      () => expect(showToast.mock.calls.some((c: any[]) => /导出失败|失败/.test(String(c[0])))).toBe(true),
      WAIT,
    );
    expect(logsText()).toMatch(/导出[^\n"]*失败/);
    await waitFor(() => expect(trulyEnabled(ui.getByLabelText("分享"))).toBe(true), WAIT);
    expect(trulyEnabled(ui.getByLabelText("保存到下载"))).toBe(true);
    expect(a11yDisabled(ui.getByLabelText(/清空.*日志/))).toBe(true);
  });

  it("A1-partial零日志仍可导出：空数据不禁用保存/分享，分享真走流程", async () => {
    const showToast = jest.fn();
    await clearFeedbackLogs();
    const ui: any = await render(<FeedbackPage ctx={partialCtx(showToast)} />);
    await flush();
    expect(trulyEnabled(ui.getByLabelText("保存到下载"))).toBe(true);
    expect(trulyEnabled(ui.getByLabelText("分享"))).toBe(true);
    await fireEvent.press(ui.getByLabelText("分享"));
    await waitFor(() => expect(fbMocks().shareCalls.length).toBe(1), WAIT);
    expect(zipStateText()).toMatch(/partial/);
  });
});

describe("A3 禁用点击禁止静默（修前红）", () => {
  it("A3-零日志清空禁用点击：ready 零日志清空禁用，点击 toast+日志不弹确认", async () => {
    const showToast = jest.fn();
    await clearFeedbackLogs();
    const ui: any = await render(<FeedbackPage ctx={readyCtx(showToast)} />);
    await flush();
    const clear = ui.getByLabelText(/清空.*日志/);
    expect(a11yDisabled(clear)).toBe(true);
    await fireEvent.press(clear);
    await flush();
    expect(showToast).toHaveBeenCalled();
    expect(String(showToast.mock.calls.at(-1)?.[0] ?? "")).toMatch(/暂无|没有|空|清空|不可|禁用/);
    expect(logsText()).toMatch(/清空[^\n"]*(暂无|没有|空|禁用|不可|0)/);
    expect(ui.queryByLabelText(/确认清空/)).toBeNull();
  });

  it("A3-partial诊断开关禁用点击：toast+日志且开关状态不变", async () => {
    const showToast = jest.fn();
    const ui: any = await render(<FeedbackPage ctx={partialCtx(showToast)} />);
    await flush();
    const els = ui.getAllByLabelText(/诊断日志|诊断开关|记录诊断/);
    const sw = els.find((e: any) => e.props.accessibilityState?.checked !== undefined) ?? els[0];
    expect(sw).toBeDefined();
    expect(a11yDisabled(sw)).toBe(true);
    const checkedBefore = sw.props.accessibilityState?.checked;
    await fireEvent.press(sw);
    await flush();
    expect(showToast).toHaveBeenCalled();
    expect(logsText()).toMatch(/(诊断|开关)[^\n"]*(禁用|不可|partial|加载失败|未完成)/);
    const els2 = ui.getAllByLabelText(/诊断日志|诊断开关|记录诊断/);
    const sw2 = els2.find((e: any) => e.props.accessibilityState?.checked !== undefined) ?? els2[0];
    expect(sw2.props.accessibilityState?.checked).toBe(checkedBefore);
  });

  it("A3-清空确认取消保留日志（回归守护）：ready 点清空出确认、取消后日志保留确认消失", async () => {
    const showToast = jest.fn();
    const { logFeedback } = require("../src/feedbackLog");
    logFeedback("操作 待保留日志标记");
    const ui: any = await render(<FeedbackPage ctx={readyCtx(showToast)} />);
    await flush();
    await fireEvent.press(ui.getByLabelText(/清空.*日志/));
    await waitFor(() => expect(ui.queryByLabelText(/确认清空/)).not.toBeNull(), WAIT);
    await fireEvent.press(ui.getByLabelText("取消"));
    await flush();
    expect(ui.queryByLabelText(/确认清空/)).toBeNull();
    expect(logsText()).toContain("待保留日志标记");
  });
});

// ================= A2：失败键日志 / 常驻条失败域+关闭 =================
const seedApp = async () => {
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem(
    "luna-recommend-settings",
    JSON.stringify({ recommendOn: false, adultFilter: true, hideAdultSource: false }),
  );
};
const failKeys = (keys: string[]) => {
  const set = new Set(keys);
  (AsyncStorage as any).getItem = async (key: string) => {
    if (set.has(key)) throw new Error(`io fail ${key}`);
    return origGetItem(key);
  };
};

describe("A2 失败键进日志、常驻条显示失败域且可关闭（修前红）", () => {
  it("A2-FailureRow关闭钮：detail 显失败域、关闭钮独立可点不触发重试", async () => {
    const onPress = jest.fn();
    const onClose = jest.fn();
    const ui: any = await render(
      <FailureRow
        {...({
          label: "加载失败，点击重试",
          detail: "视频源加载失败",
          onPress,
          onClose,
          closeLabel: "关闭",
        } as any)}
      />,
    );
    await flush();
    expect(joinedText(ui)).toContain("视频源");
    const close = ui.getByLabelText(/关闭|忽略|知道了/);
    await fireEvent.press(close);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onPress).not.toHaveBeenCalled();
    await fireEvent.press(ui.getByLabelText("加载失败，点击重试"));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("A2-视频源失败域+键名日志：常驻条显「视频源」、日志含失败键名 luna-video-sources", async () => {
    await seedApp();
    failKeys(["luna-video-sources"]);
    const ui: any = await render(<App />);
    await waitFor(() => expect(ui.queryAllByText(/加载失败/).length).toBeGreaterThan(0), WAIT);
    await flush();
    expect(joinedText(ui)).toMatch(/视频源/);
    expect(logsText()).toContain("luna-video-sources");
    expect(logsText()).toMatch(/(水合|加载)[^\n"]*失败/);
  });

  it("A2-重试仍失败条保留且再记键名：点重试键仍失败，常驻条+失败域保留、键名日志再落", async () => {
    await seedApp();
    failKeys(["luna-video-sources"]);
    const ui: any = await render(<App />);
    await waitFor(() => expect(ui.queryAllByText(/加载失败/).length).toBeGreaterThan(0), WAIT);
    await flush();
    const keyLogsBefore = logCountMatching(/luna-video-sources/);
    expect(keyLogsBefore).toBeGreaterThanOrEqual(1);
    await fireEvent.press(ui.getByLabelText(/加载失败/));
    await waitFor(
      () => expect(logCountMatching(/luna-video-sources/)).toBeGreaterThan(keyLogsBefore),
      WAIT,
    );
    await flush();
    expect(ui.queryAllByText(/加载失败/).length).toBeGreaterThan(0);
    expect(joinedText(ui)).toMatch(/视频源/);
  });

  it("A2-关闭仅本会话重开再现：关常驻条后消失，重开 App 同键仍失败条再出现", async () => {
    await seedApp();
    failKeys(["luna-theme-mode"]);
    const ui: any = await render(<App />);
    await waitFor(() => expect(ui.queryAllByText(/加载失败/).length).toBeGreaterThan(0), WAIT);
    await flush();
    expect(joinedText(ui)).toMatch(/主题|外观/);
    expect(logsText()).toContain("luna-theme-mode");
    await fireEvent.press(ui.getByLabelText(/关闭|忽略|知道了/));
    await waitFor(() => expect(ui.queryAllByText(/加载失败/).length).toBe(0), WAIT);
    // 新会话：卸载重挂，同键仍失败 -> 常驻条必须再现（关闭不持久化）
    await act(async () => { cleanup(); });
    const ui2: any = await render(<App />);
    await waitFor(() => expect(ui2.queryAllByText(/加载失败/).length).toBeGreaterThan(0), WAIT);
    expect(joinedText(ui2)).toMatch(/主题|外观/);
  });

  it("A2-全键失败不崩且日志含多键名：全部读失败仍渲染、常驻条在、日志含>=3 个失败键", async () => {
    await seedApp();
    (AsyncStorage as any).getItem = async (key: string) => {
      throw new Error(`io fail ${key}`);
    };
    const ui: any = await render(<App />);
    await waitFor(() => expect(ui.queryAllByText(/加载失败/).length).toBeGreaterThan(0), WAIT);
    await flush();
    expect(ui.queryByTestId("app-root")).not.toBeNull();
    const text = logsText();
    const keys = [
      "luna-video-sources", "luna-watch-history", "luna-theme-mode",
      "luna-language", "luna-live-sources", "luna-watchlist",
    ].filter((k) => text.includes(k));
    expect(keys.length).toBeGreaterThanOrEqual(3);
    expect(joinedText(ui)).toMatch(/视频源|历史|主题|外观|设置|语言|直播源|追剧/);
  });
});

// ================= A4：水合大键分级超时 =================
const HIST = [{
  id: "cms-701", title: "大键历史片", poster: "", category: "电视剧",
  progress: 40, currentEpisode: 2, episodes: 3, watchedAt: Date.now(),
  cmsSourceApi: "https://fast.example.com/api", cmsSourceName: "快源",
}];
const seedWithSource = async () => {
  await seedApp();
  await AsyncStorage.setItem("luna-video-sources", JSON.stringify([
    { id: "s-fast", name: "快源", api: "https://fast.example.com/api", enabled: true, isDefault: true },
  ]));
};

describe("A4 水合大键分级超时（修前红）", () => {
  it("A4-大键2.6s返回成功：历史大键超小键阈值才返回仍成功、不落 partial、历史被应用", async () => {
    await seedWithSource();
    let resolveBig!: (v: string) => void;
    const bigPromise = new Promise<string>((res) => { resolveBig = res; });
    (AsyncStorage as any).getItem = async (key: string) => {
      if (key === "luna-watch-history") return bigPromise;
      return origGetItem(key);
    };
    useFake();
    const ui: any = await render(<App />);
    await flush();
    await advance(2600); // 已超小键 2.5s 阈值
    await act(async () => { resolveBig(JSON.stringify(HIST)); });
    await flush();
    await advance(600);
    // 区分水合常驻行与最新上映空数据失败行：fetch mock 回空列表时
    // 最新区保留既有「加载失败，点击重试」行（无 detail/关闭钮），
    // 不代表水合 partial。水合失败行必带失败域 detail（如「历史
    // 加载失败」）+ 独立关闭钮（见 A2），二者皆无才算不落 partial。
    expect(ui.queryByLabelText(/关闭|忽略|知道了/)).toBeNull();
    expect(joinedText(ui)).not.toMatch(
      /(历史|视频源|主题|外观|设置|语言|直播源|追剧|分类缓存|最新缓存)加载失败/,
    );
    expect(logsText()).not.toMatch(/phase=partial|水合加载失败/);
    expect(ui.queryByTestId("bottom-tab-home")).not.toBeNull();
    expect(joinedText(ui)).toContain("大键历史片");
    expect(logsText()).not.toMatch(/luna-watch-history[^\n"]*失败/);
  });

  it("A4-小键2.6s未返回落partial：主题小键超时不变、常驻条显失败域、日志含键名", async () => {
    await seedWithSource();
    (AsyncStorage as any).getItem = async (key: string) => {
      if (key === "luna-theme-mode") return new Promise<string>(() => {});
      return origGetItem(key);
    };
    useFake();
    const ui: any = await render(<App />);
    await flush();
    await advance(2600);
    await flush();
    expect(ui.queryAllByText(/加载失败/).length).toBeGreaterThan(0);
    expect(joinedText(ui)).toMatch(/主题|外观/);
    expect(logsText()).toContain("luna-theme-mode");
  });

  it("A4-大键永不返回有界落partial：历史大键挂死 <=10s 落 partial、日志含键名不无限挂", async () => {
    await seedWithSource();
    (AsyncStorage as any).getItem = async (key: string) => {
      if (key === "luna-watch-history") return new Promise<string>(() => {});
      return origGetItem(key);
    };
    useFake();
    const ui: any = await render(<App />);
    await flush();
    await advance(10500);
    await flush();
    expect(ui.queryAllByText(/加载失败/).length).toBeGreaterThan(0);
    expect(joinedText(ui)).toMatch(/历史|继续观看/);
    expect(logsText()).toContain("luna-watch-history");
  });
});

// ================= A5：滚动日志降频 =================
const scrollNodeOf = (ui: any): any => {
  let found: any = null;
  walkNodes(ui.container, (n) => {
    if (!found && typeof n.props?.onScroll === "function") found = n;
  });
  expect(found).not.toBeNull();
  return found;
};
const fireScrollBurst = async (ui: any, logRe: RegExp) => {
  const node = scrollNodeOf(ui);
  // 高频滚动：0..9.5s 每 500ms 一次（20 次）
  for (let i = 0; i < 20; i++) {
    await fireEvent.scroll(node, { nativeEvent: { contentOffset: { y: 100 + i * 40 } } });
    await advance(500);
  }
  const inWindow = logCountMatching(logRe);
  // 窗口外再滚：降频不是删日志，必须再落一条
  await advance(20000);
  await fireEvent.scroll(node, { nativeEvent: { contentOffset: { y: 999 } } });
  await flush();
  return { inWindow, after: logCountMatching(logRe) };
};

describe("A5 滚动日志降频（修前红）", () => {
  it("A5-主页高频滚动降频：10s 内 20 次滚动日志 <=2 条，窗口外再滚仍落日志", async () => {
    useFake();
    jest.setSystemTime(new Date("2027-01-02T00:00:00+08:00"));
    const ui: any = await render(
      <ProfileHome ctx={makeCtx()} onOpenPage={jest.fn()} />,
    );
    await flush();
    const { inWindow, after } = await fireScrollBurst(ui, /我的 滚动/);
    expect(inWindow).toBeGreaterThanOrEqual(1);
    expect(inWindow).toBeLessThanOrEqual(2);
    expect(after).toBeGreaterThan(inWindow);
  });

  it("A5-子页高频滚动降频：设置子页同口径 10s 内滚动日志 <=2 条", async () => {
    useFake();
    jest.setSystemTime(new Date("2027-01-02T00:00:00+08:00"));
    const ui: any = await render(
      <SubpageShell title="播放与外观" backLabel="返回" onBack={jest.fn()}>
        <Text>子页内容</Text>
      </SubpageShell>,
    );
    await flush();
    const { inWindow, after } = await fireScrollBurst(ui, /子页 滚动/);
    expect(inWindow).toBeGreaterThanOrEqual(1);
    expect(inWindow).toBeLessThanOrEqual(2);
    expect(after).toBeGreaterThan(inWindow);
  });
});

// ================= B：横屏控件层 =================
const LONG_TITLE = "这是一个非常非常长的横屏标题用来验证右端不截断更多按钮不被挤出屏幕之外";
const LONG_SOURCE = "这是一个非常长的视频源名称用来验证源名右端完整可见不截断";
const renderPlayer = async (title = LONG_TITLE, sourceName = LONG_SOURCE) => {
  const sources = [
    { id: "s1", name: sourceName, api: "https://cms-a.example.com/api", enabled: true, isDefault: true },
    { id: "s2", name: "源B", api: "https://cms-b.example.com/api", enabled: true },
  ];
  const item: any = {
    id: "cms-601", cmsId: "601", title, poster: "", category: "电视剧",
    year: "2024", episodes: 3, cmsSourceApi: sources[0].api, cmsSourceName: sourceName,
    episodeUrls: [1, 2, 3].map((n) => `https://a.com/${n}.m3u8`),
  };
  const utils: any = await render(
    <PlayerPage
      {...({
        item, launchTick: 0, selectedEpisode: 1, setSelectedEpisode: () => {},
        lang: "zh-CN",
        t: (k: string) => tr("zh-CN" as any, k),
        tf: (k: string, v: any) => trf("zh-CN" as any, k, v),
        prefs: { autoPlay: false, loopSingle: false, quality: "AUTO", speed: 1, subtitles: false, subtitleUrl: "" },
        setQuality: () => {}, setSpeed: () => {}, setAspect: () => {},
        videoSources: sources, adultFilter: true, hideAdultSource: false,
        probes: { s2: { status: "ok", ms: 10, streamMs: 10, probedAt: Date.now() } },
        probe: jest.fn(), resumePosition: 0, related: [],
        onClose: () => {}, onSwitchSource: () => {}, onAutoSwitch: jest.fn(),
        onProgress: () => {}, onEndedMark: () => {}, onEpisodePlayed: () => {},
        onOpenRelated: () => {}, onGestureHintShown: () => {}, showToast: jest.fn(),
      } as any)}
    />,
  );
  await flush();
  return utils;
};
const setWindow = async (width: number, height: number) => {
  await act(async () => {
    Dimensions.set({
      window: { width, height, scale: 2, fontScale: 1 },
      screen: { width, height, scale: 2, fontScale: 1 },
    } as any);
  });
  await flush();
};
const enterLandscape = async (u: any, width: number, height: number) => {
  await fireEvent.press(u.getByTestId("player-ctl-fullscreen"));
  await flush();
  const l = locks.shift();
  expect(l).toBeDefined();
  await act(async () => { l!.resolve(); });
  await flush();
  await setWindow(width, height);
};
const shrinkable = (style: Record<string, any>): boolean =>
  (typeof style.flexShrink === "number" && style.flexShrink >= 1) ||
  (typeof style.flex === "number" && style.flex >= 1 && style.minWidth === 0) ||
  style.minWidth === 0;
const centerIcons = (ui: any): any[] => {
  const out: any[] = [];
  walkNodes(ui.container, (n) => {
    if ((n.props?.name === "play" || n.props?.name === "pause") && (n.props?.size ?? 0) >= 26) {
      out.push(n);
    }
  });
  return out;
};
const assertLandscapeBars = (u: any, insetL: number, insetR: number) => {
  // 顶栏标题：可收缩 + 单行省略兜底；顶栏 padding 含安全区+12
  const titleNode = u.getByText(new RegExp(LONG_TITLE.slice(0, 12)));
  const titleStyle = flat(titleNode.props.style);
  expect(titleNode.props.numberOfLines).toBe(1);
  expect(shrinkable(titleStyle)).toBe(true);
  const topbarStyle = flat(titleNode.parent.props.style);
  expect(topbarStyle.left).toBe(0);
  expect(topbarStyle.right).toBe(0);
  expect(topbarStyle.paddingLeft ?? 0).toBeGreaterThanOrEqual(insetL + 12);
  expect(topbarStyle.paddingRight ?? 0).toBeGreaterThanOrEqual(insetR + 12);
  // 源名：文本或其容器可收缩 + 单行；更多钮仍在场
  const sourceNode = u.getByText(LONG_SOURCE);
  expect(sourceNode.props.numberOfLines).toBe(1);
  const sourceStyle = flat(sourceNode.props.style);
  const wrapStyle = flat(sourceNode.parent.props.style);
  expect(shrinkable(sourceStyle) || shrinkable(wrapStyle)).toBe(true);
  expect(u.queryByLabelText(/更多/)).not.toBeNull();
  // 底栏：padding 含安全区+12，全屏钮仍在场
  const bottom = u.getByTestId("player-bottom-bar");
  const bottomStyle = flat(bottom.props.style);
  expect(bottomStyle.paddingLeft ?? 0).toBeGreaterThanOrEqual(insetL + 12);
  expect(bottomStyle.paddingRight ?? 0).toBeGreaterThanOrEqual(insetR + 12);
  expect(u.queryByTestId("player-ctl-fullscreen")).not.toBeNull();
  return { bottom, bottomStyle };
};

describe("B1 横屏标题/源名边距含安全区不截断（修前红）", () => {
  it("B1-长标题长源名边距与收缩：844x390 insets 左44右34，顶/底栏 padding>=inset+12", async () => {
    useFake();
    Object.assign(mockInsets, { top: 0, left: 44, bottom: 21, right: 34 });
    const u: any = await renderPlayer();
    await enterLandscape(u, 844, 390);
    assertLandscapeBars(u, 44, 34);
  });

  it("B1-小屏横屏边距与收缩：640x320 insets 左24右24 同口径不截断", async () => {
    useFake();
    Object.assign(mockInsets, { top: 0, left: 24, bottom: 12, right: 24 });
    const u: any = await renderPlayer();
    await enterLandscape(u, 640, 320);
    assertLandscapeBars(u, 24, 24);
  });
});

describe("B2 横屏遮罩铺满横屏宽（修前红）", () => {
  it("B2-底栏遮罩补偿padding铺满：背景层 left/right 反向补偿或容器无横向 padding", async () => {
    useFake();
    Object.assign(mockInsets, { top: 0, left: 44, bottom: 21, right: 34 });
    const u: any = await renderPlayer();
    await enterLandscape(u, 844, 390);
    const bottom = u.getByTestId("player-bottom-bar");
    const bottomStyle = flat(bottom.props.style);
    const padL = bottomStyle.paddingLeft ?? 0;
    const padR = bottomStyle.paddingRight ?? 0;
    // 底栏内绝对定位背景/遮罩层（mediaShade 底色）
    const shades: any[] = [];
    walkNodes(bottom, (n) => {
      const s = flat(n.props?.style);
      if (s.position === "absolute" && s.backgroundColor === darkTokens.mediaShade) {
        shades.push(s);
      }
    });
    expect(shades.length).toBeGreaterThanOrEqual(1);
    for (const s of shades) {
      const leftOk = typeof s.left === "number" && s.left <= -padL;
      const rightOk = typeof s.right === "number" && s.right <= -padR;
      const noPad = padL === 0 && padR === 0 && s.left === 0 && s.right === 0;
      const widthOk = typeof s.width === "number" && s.width >= 844;
      expect(leftOk && rightOk || noPad || widthOk).toBe(true);
    }
  });
});

describe("B3 中心暂停/播放只渲染一个钮", () => {
  it("B3-互斥构造契约：暂停指示钮守卫含 !centerVisible，或删指示钮且 centerVisible 含 userPaused", () => {
    const srcText = fs.readFileSync(path.join(__dirname, "..", "src/Player.tsx"), "utf8");
    const centerDef = /const centerVisible\s*=\s*([^;]+);/.exec(srcText)?.[1] ?? "";
    expect(centerDef).not.toBe("");
    const hasPausedOverlay = /pausedBtn/.test(srcText);
    // 指示钮渲染守卫：pausedBtn 所在 JSX 前最近的条件表达式
    const overlayAt = srcText.indexOf("styles.pausedBtn");
    const guardWindow = overlayAt >= 0 ? srcText.slice(Math.max(0, overlayAt - 600), overlayAt) : "";
    const guardHasNotCenter = /!centerVisible/.test(guardWindow);
    const removedAndCenterCoversPaused = !hasPausedOverlay && /userPaused/.test(centerDef);
    expect(guardHasNotCenter || removedAndCenterCoversPaused).toBe(true);
  });

  it("B3-快速连点恰一钮：横屏连点暂停/播放 6 次每步恰一个中心图标且标签翻转（回归守护）", async () => {
    useFake();
    Object.assign(mockInsets, { top: 0, left: 44, bottom: 21, right: 34 });
    const u: any = await renderPlayer("快速切换剧", "源A");
    await enterLandscape(u, 844, 390);
    // 首帧前加载态：中心恰一钮（暂停入口保留）
    expect(centerIcons(u)).toHaveLength(1);
    let expectLabel = "暂停";
    for (let i = 0; i < 6; i++) {
      const btn = u.getByLabelText(expectLabel);
      await fireEvent.press(btn);
      await flush();
      expect(centerIcons(u)).toHaveLength(1);
      expectLabel = expectLabel === "暂停" ? "播放" : "暂停";
      expect(u.queryByLabelText(expectLabel)).not.toBeNull();
      // 对侧标签不得同时存在（双钮）
      expect(u.queryByLabelText(expectLabel === "暂停" ? "播放" : "暂停")).toBeNull();
    }
  });
});
