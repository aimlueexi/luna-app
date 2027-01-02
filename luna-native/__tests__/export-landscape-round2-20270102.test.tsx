// QA 定稿 round2（2027-01-02，CR-20270102-export-landscape-fix，盲验补异常）。
// 只 QA 写用例，禁止改业务代码；本文件 = 盲验 H1/M1-M4 验收标准 + 修前红证据。
// 第一轮 export-landscape-20270102.test.tsx 已全绿，本轮只补盲验新发现的
// 异常路径，不重复第一轮用例。
//
// ==== 盲验发现 -> 用例映射（Developer 实现须满足，写法不限）====
// H1 全键失败 partial 时底栏「我的」tab 可点、能导航到帮助与反馈导出
//    （App 级）：全键读失败落 partial 后，底栏不得被整层 pointerEvents
//    ="none" 吞掉触摸（内容区可继续锁定，底栏至少「我的」必须可达）；
//    「我的」tab 本身不禁用（props.disabled 与 accessibilityState.
//    disabled 均假），点按进我的页 -> 帮助与反馈 -> 保存/分享可用且
//    点击分享真走导出（zip state 标注 partial）。诊断通道在全键失败
//    时更不能关死。
// M1 partial 期禁用点击禁止静默（同第一轮 A3 口径推广到全部禁用面）：
//    Profile RadioRow（主题单选）/ MenuRow（修改密码）/ 保存类按钮
//    （字幕 URL 保存、豆瓣接口保存）禁用时 accessibilityState.disabled
//    =true 表达禁用，但 Pressable 本身不得 disabled=true 把点击吞掉；
//    点击必须有 toast 或日志（说明加载失败/不可操作类原因），且状态
//    不变（setter 不调用、不打开弹窗）。tabBlocked 的分类/追剧 tab
//    同口径：不切换 tab，但点击有 toast 或日志反馈，不得静默无反应。
// M2 partial 期问题描述输入框可编辑，或点击有提示：描述是本地草稿、
//    导出正需要它，优先可编辑（editable 不为 false 且输入真进草稿）；
//    若实现选择不可编辑，点击输入框必须 toast 或日志提示，不得点
//    了毫无反应。二选一，本用例按实现分支断言。
// M3 常驻条关闭后新失败键出现 / 重试仍失败，条重新出现：关闭只隐藏
//    「当前失败集合」这一快照；关闭后又有新键落定失败（early partial
//    大键迟到失败），或已启动的重试落定仍失败，常驻条必须重新出现
//    （含失败域与关闭钮），不得一次关闭永久失明（本会话内）。
// M4 early partial 导出 state 标注 pendingKeys：单键先失败、大键仍
//    在途（ready=false）时导出已解禁，state.json 除 phase=partial 与
//    失败键外还须标注仍在途的键，避免把「尚未落定」误读成「已确认
//    为空」。接缝（新增 ctx 字段，QA 按此口径、开发按此实现）：
//    ctx.hydrationPendingKeys?: string[]，App 按 keyStates=pending
//    写入；Feedback 导出 state.json 写 hydrationPendingKeys 且
//    hydration.pendingKeys 同值镜像（同 failedKeys 既有双写口径）。
//    pending 只含在途键，不含已失败键。
//
// ==== 异常用例覆盖表（Lu 2027-01-02 硬规则：功能×异常×用例）====
// 底栏导航 全键失败partial  H1-全键失败我的tab可达反馈导出
// 单选行   partial禁用点击  M1-RadioRow禁用点击有反馈
// 菜单行   partial禁用点击  M1-MenuRow禁用点击有反馈
// 保存按钮 partial禁用点击  M1-保存类禁用点击有反馈（两页）
// 底栏tab  源域失败被拦     M1-分类tab被拦点击有反馈
// 底栏tab  追剧域失败被拦   M1-追剧tab被拦点击有反馈
// 描述输入 partial不可编辑  M2-问题描述可编辑或点击有提示
// 常驻条   关闭后新键失败   M3-关闭后新失败键条重新出现
// 常驻条   关闭后重试仍失败 M3-重试中关闭落定仍失败条重新出现
// 导出     early partial    M4-earlyPartial导出state标注pendingKeys
// 证据等级：App/组件行为 + pointerEvents 结构契约（真机触摸吞没的
// 构造保证），不宣称真机像素；全键失败真机导航以真机验收（G4）。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Dimensions, Text } from "react-native";
import App from "../App";
import { FeedbackPage } from "../src/Feedback";
import { LockPage, PlaybackPage, RecommendPage } from "../src/Profile";
import { clearFeedbackLogs, getFeedbackLogs, setFeedbackEnabled } from "../src/feedbackLog";
import { makeCtx } from "./ctx-fixture";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// ---- 外部依赖 mock 注册表（同第一轮口径）----
type FbMocks = {
  zipCalls: any[][];
  shareCalls: any[][];
};
const fbMocks = (): FbMocks => (globalThis as any).__fbMocks as FbMocks;

jest.mock(
  "react-native-view-shot",
  () => {
    const React = require("react");
    const { View } = require("react-native");
    const capture = () => Promise.resolve("QkFTRTY0UE5HREFUQQ==");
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
      ((globalThis as any).__fbMocks as FbMocks).shareCalls.push(args);
      return Promise.resolve(undefined);
    },
  }),
  { virtual: true },
);
const fileSystemMock = () => ({
  cacheDirectory: "file:///cache/",
  documentDirectory: "file:///docs/",
  EncodingType: { UTF8: "utf8", Base64: "base64" },
  writeAsStringAsync: () => Promise.resolve(undefined),
  readAsStringAsync: () => Promise.resolve("QkFTRTY0UE5HREFUQQ=="),
  getInfoAsync: () => Promise.resolve({ exists: true, size: 1024 }),
  deleteAsync: () => Promise.resolve(undefined),
  makeDirectoryAsync: () => Promise.resolve(undefined),
  StorageAccessFramework: {
    requestDirectoryPermissionsAsync: () =>
      Promise.resolve({ granted: true, directoryUri: "content://tree/primary%3ADownload" }),
    createFileAsync: () =>
      Promise.resolve("content://tree/primary%3ADownload/luna-feedback.zip"),
    writeAsStringAsync: () => Promise.resolve(undefined),
    deleteAsync: () => Promise.resolve(undefined),
  },
});
jest.mock("expo-file-system/legacy", () => fileSystemMock());
jest.mock("expo-file-system", () => fileSystemMock());

// expo-video mock（App 渲染必需）
const mockPlayer: any = {
  currentTime: 0, duration: 100, bufferedPosition: 0, volume: 1, muted: false,
  playbackRate: 1, loop: false, maxResolution: null, subtitleTrack: null,
  availableVideoTracks: [], availableSubtitleTracks: [],
  play: jest.fn(), pause: jest.fn(), replace: jest.fn(), replay: jest.fn(),
  seekBy: jest.fn(),
  addListener: jest.fn(() => ({ remove: jest.fn() })),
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
const WAIT_SHORT = { timeout: 3000 };
const origGetItem = AsyncStorage.getItem.bind(AsyncStorage);
const realFetch = (globalThis as any).fetch;

const flush = async (rounds = 12) => {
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
const logsText = () => JSON.stringify(getFeedbackLogs());
const logCountMatching = (re: RegExp) =>
  getFeedbackLogs().filter((l: any) => re.test(l.message)).length;
const a11yDisabled = (el: any): boolean => el.props.accessibilityState?.disabled === true;
const trulyEnabled = (el: any): boolean =>
  !el.props.disabled && el.props.accessibilityState?.disabled !== true;
// 禁用点击反馈口径：toast 被调用，或新增一条说明不可操作的日志
const DISABLED_LOG_RE = /(禁用|不可|暂不可|加载失败|partial|未完成|无法操作)/;
const expectDisabledFeedback = (showToast: any, logBaseline: number) => {
  const toastGiven = !!showToast && showToast.mock.calls.length > 0 &&
    String(showToast.mock.calls.at(-1)?.[0] ?? "").length > 0;
  const logGiven = logCountMatching(DISABLED_LOG_RE) > logBaseline;
  expect(toastGiven || logGiven).toBe(true);
};
// App 级反馈口径：点击后新上屏的 toast 文案（排除点击前已在场的
// 常驻条失败域等文案，防假绿），或新增一条 tab 专属不可操作日志
const expectAppFeedback = (
  ui: any, beforeTexts: string[], logBaseline: number, logRe: RegExp, toastRe: RegExp,
) => {
  const before = new Set(beforeTexts);
  const toastGiven = allTexts(ui).some((txt) => !before.has(txt) && toastRe.test(txt));
  const logGiven = logCountMatching(logRe) > logBaseline;
  expect(toastGiven || logGiven).toBe(true);
};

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
  (globalThis as any).__fbMocks = { zipCalls: [], shareCalls: [] } satisfies FbMocks;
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
});
afterEach(async () => {
  await act(async () => { cleanup(); });
  (AsyncStorage as any).getItem = origGetItem;
  (globalThis as any).fetch = realFetch;
  jest.clearAllTimers();
  jest.useRealTimers();
});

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
const partialCtx = (showToast: any, extra: Record<string, any> = {}) =>
  makeCtx({
    ready: true, hydrated: false, showToast,
    hydrationPhase: "partial", hydrationFailedKeys: ["luna-theme-mode"],
    ...extra,
  } as any);
const zipState = (): any => {
  const call = fbMocks().zipCalls.at(-1);
  expect(call).toBeDefined();
  const files = call![0] as Record<string, any>;
  const raw = Array.isArray(files["state.json"]) ? files["state.json"][0] : files["state.json"];
  const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw);
  return JSON.parse(text);
};

// ================= H1：全键失败 partial 底栏「我的」可达导出 =================
describe("H1 全键失败 partial 底栏我的可达（修前红）", () => {
  it("H1-全键失败我的tab可达反馈导出：我的不禁用且无 pointerEvents 吞触摸，导航到帮助与反馈分享真导出", async () => {
    await seedApp();
    (AsyncStorage as any).getItem = async (key: string) => {
      throw new Error(`io fail ${key}`);
    };
    const ui: any = await render(<App />);
    await waitFor(() => expect(ui.queryByTestId("bottom-tab-profile")).not.toBeNull(), WAIT);
    await waitFor(() => expect(ui.queryAllByText(/加载失败/).length).toBeGreaterThan(0), WAIT);
    await flush();
    const profileTab = ui.getByTestId("bottom-tab-profile");
    expect(trulyEnabled(profileTab)).toBe(true);
    // 真机触摸契约：我的 tab 祖先链不得有 pointerEvents="none"
    // （fireEvent 会绕过 pointerEvents，必须结构断言防假绿）
    const blockedAncestors: string[] = [];
    for (let n = profileTab; n; n = n.parent) {
      if (n.props?.pointerEvents === "none") blockedAncestors.push(String(n.type?.name || n.type));
    }
    expect(blockedAncestors).toEqual([]);
    // 导航链：我的 -> 帮助与反馈 -> 分享导出
    await fireEvent.press(profileTab);
    await waitFor(() => expect(ui.queryByLabelText("帮助与反馈")).not.toBeNull(), WAIT);
    await fireEvent.press(ui.getByLabelText("帮助与反馈"));
    await waitFor(() => expect(ui.queryByLabelText("分享")).not.toBeNull(), WAIT);
    expect(trulyEnabled(ui.getByLabelText("保存到下载"))).toBe(true);
    expect(trulyEnabled(ui.getByLabelText("分享"))).toBe(true);
    await fireEvent.press(ui.getByLabelText("分享"));
    await waitFor(() => expect(fbMocks().shareCalls.length).toBe(1), WAIT);
    expect(zipState().hydrationPhase).toBe("partial");
    expect(zipState().hydrationFailedKeys.length).toBeGreaterThanOrEqual(3);
  });
});

// ================= M1：partial 禁用点击禁止静默 =================
describe("M1 partial 禁用点击有 toast 或日志（修前红）", () => {
  it("M1-RadioRow禁用点击有反馈：主题单选禁用态可点给提示、setter 不调用", async () => {
    const showToast = jest.fn();
    const setThemeMode = jest.fn();
    const ui: any = await render(
      <PlaybackPage ctx={partialCtx(showToast, { setThemeMode })} />,
    );
    await flush();
    const row = ui.getByLabelText("深色");
    expect(a11yDisabled(row)).toBe(true);
    expect(row.props.disabled).toBeFalsy();
    const baseline = logCountMatching(DISABLED_LOG_RE);
    await fireEvent.press(row);
    await flush();
    expectDisabledFeedback(showToast, baseline);
    expect(setThemeMode).not.toHaveBeenCalled();
    expect(ui.getByLabelText("深色").props.accessibilityState?.checked).toBe(false);
  });

  it("M1-MenuRow禁用点击有反馈：修改密码禁用态可点给提示、不打开弹窗", async () => {
    const showToast = jest.fn();
    const ui: any = await render(
      <LockPage ctx={partialCtx(showToast, { lockHash: "deadbeefhash" })} />,
    );
    await flush();
    const row = ui.getByLabelText("修改密码");
    expect(a11yDisabled(row)).toBe(true);
    expect(row.props.disabled).toBeFalsy();
    const baseline = logCountMatching(DISABLED_LOG_RE);
    await fireEvent.press(row);
    await flush();
    expectDisabledFeedback(showToast, baseline);
    expect(ui.queryByLabelText("新密码")).toBeNull();
  });

  it("M1-保存类禁用点击有反馈：字幕URL保存与豆瓣接口保存禁用态可点给提示、setter 不调用", async () => {
    // 页一：播放与外观 字幕 URL 保存
    const showToast1 = jest.fn();
    const setSubtitleUrl = jest.fn();
    const ui1: any = await render(
      <PlaybackPage ctx={partialCtx(showToast1, { setSubtitleUrl })} />,
    );
    await flush();
    const save1 = ui1.getByLabelText("保存");
    expect(a11yDisabled(save1)).toBe(true);
    expect(save1.props.disabled).toBeFalsy();
    const baseline1 = logCountMatching(DISABLED_LOG_RE);
    await fireEvent.press(save1);
    await flush();
    expectDisabledFeedback(showToast1, baseline1);
    expect(setSubtitleUrl).not.toHaveBeenCalled();
    await act(async () => { cleanup(); });
    // 页二：推荐与过滤 豆瓣接口保存（同类保存钮不得只修一处）
    const showToast2 = jest.fn();
    const setDoubanEndpoint = jest.fn();
    const ui2: any = await render(
      <RecommendPage ctx={partialCtx(showToast2, { setDoubanEndpoint })} />,
    );
    await flush();
    const save2 = ui2.getByLabelText("保存");
    expect(a11yDisabled(save2)).toBe(true);
    expect(save2.props.disabled).toBeFalsy();
    const baseline2 = logCountMatching(DISABLED_LOG_RE);
    await fireEvent.press(save2);
    await flush();
    expectDisabledFeedback(showToast2, baseline2);
    expect(setDoubanEndpoint).not.toHaveBeenCalled();
  });

  it("M1-分类tab被拦点击有反馈：源域失败分类 tab 不切换但点击 toast 或日志", async () => {
    await seedApp();
    failKeys(["luna-video-sources"]);
    const ui: any = await render(<App />);
    await waitFor(() => expect(ui.queryByTestId("bottom-tab-category")).not.toBeNull(), WAIT);
    await waitFor(() => expect(ui.queryAllByText(/加载失败/).length).toBeGreaterThan(0), WAIT);
    await flush();
    const tab = ui.getByTestId("bottom-tab-category");
    expect(a11yDisabled(tab)).toBe(true);
    expect(tab.props.disabled).toBeFalsy();
    const logRe = /(分类|底栏)[^\n"]*(禁用|不可|被拦|加载失败|partial)/;
    const baseline = logCountMatching(logRe);
    const beforeTexts = allTexts(ui);
    await fireEvent.press(tab);
    await flush();
    expectAppFeedback(ui, beforeTexts, baseline, logRe, /(分类|视频源)[^\n]*(失败|不可|禁用|暂)/);
    expect(ui.getByTestId("bottom-tab-category").props.accessibilityState?.selected).toBe(false);
    expect(ui.getByTestId("bottom-tab-home").props.accessibilityState?.selected).toBe(true);
  });

  it("M1-追剧tab被拦点击有反馈：追剧域失败追剧 tab 不切换但点击 toast 或日志", async () => {
    await seedApp();
    failKeys(["luna-watch-history", "luna-watchlist"]);
    const ui: any = await render(<App />);
    await waitFor(() => expect(ui.queryByTestId("bottom-tab-watchlist")).not.toBeNull(), WAIT);
    await waitFor(() => expect(ui.queryAllByText(/加载失败/).length).toBeGreaterThan(0), WAIT);
    await flush();
    const tab = ui.getByTestId("bottom-tab-watchlist");
    expect(a11yDisabled(tab)).toBe(true);
    expect(tab.props.disabled).toBeFalsy();
    const logRe = /(追剧|底栏)[^\n"]*(禁用|不可|被拦|加载失败|partial)/;
    const baseline = logCountMatching(logRe);
    const beforeTexts = allTexts(ui);
    await fireEvent.press(tab);
    await flush();
    expectAppFeedback(ui, beforeTexts, baseline, logRe, /(追剧|历史)[^\n]*(失败|不可|禁用|暂)/);
    expect(ui.getByTestId("bottom-tab-watchlist").props.accessibilityState?.selected).toBe(false);
    expect(ui.getByTestId("bottom-tab-home").props.accessibilityState?.selected).toBe(true);
  });
});

// ================= M2：partial 问题描述输入 =================
describe("M2 partial 问题描述可编辑或点击有提示（修前红）", () => {
  it("M2-问题描述可编辑或点击有提示：可编辑则输入进草稿，不可编辑则点击 toast 或日志", async () => {
    const showToast = jest.fn();
    const ui: any = await render(<FeedbackPage ctx={partialCtx(showToast)} />);
    await flush();
    const input = ui.getByLabelText("问题描述");
    if (input.props.editable !== false) {
      await fireEvent.changeText(input, "partial 期描述标记");
      await flush();
      expect(ui.getByLabelText("问题描述").props.value).toContain("partial 期描述标记");
    } else {
      const baseline = logCountMatching(DISABLED_LOG_RE);
      await fireEvent.press(input);
      await flush();
      expectDisabledFeedback(showToast, baseline);
    }
  });
});

// ================= M3：常驻条关闭后重新出现 =================
describe("M3 常驻条关闭后新失败/重试仍失败重新出现（修前红）", () => {
  it("M3-关闭后新失败键条重新出现：主题先失败关条，历史大键迟到失败条再现含历史域", async () => {
    await seedApp();
    let rejectHistory!: (e: any) => void;
    const historyPromise = new Promise<string>((_res, rej) => { rejectHistory = rej; });
    (AsyncStorage as any).getItem = async (key: string) => {
      if (key === "luna-theme-mode") throw new Error("io fail luna-theme-mode");
      if (key === "luna-watch-history") return historyPromise;
      return origGetItem(key);
    };
    useFake();
    const ui: any = await render(<App />);
    await flush();
    await advance(3100); // 品牌门兜底放行，early partial 常驻条在场
    expect(ui.queryByLabelText("关闭")).not.toBeNull();
    await fireEvent.press(ui.getByLabelText("关闭"));
    await flush();
    expect(ui.queryByLabelText("关闭")).toBeNull();
    // 新失败键落定：历史大键迟到失败 -> 条必须重新出现
    await act(async () => { rejectHistory(new Error("io fail luna-watch-history")); });
    await flush();
    await waitFor(() => expect(ui.queryByLabelText("关闭")).not.toBeNull(), WAIT_SHORT);
    expect(ui.queryAllByText(/加载失败/).length).toBeGreaterThan(0);
    expect(joinedText(ui)).toMatch(/历史|继续观看/);
    expect(logsText()).toContain("luna-watch-history");
  });

  it("M3-重试中关闭落定仍失败条重新出现：重试在途关条，落定仍失败条再现", async () => {
    await seedApp();
    let retryPending = false;
    let rejectRetry!: (e: any) => void;
    (AsyncStorage as any).getItem = async (key: string) => {
      if (key === "luna-theme-mode") {
        if (retryPending) {
          return new Promise<string>((_res, rej) => { rejectRetry = rej; });
        }
        throw new Error("io fail luna-theme-mode");
      }
      return origGetItem(key);
    };
    const ui: any = await render(<App />);
    await waitFor(() => expect(ui.queryByLabelText("关闭")).not.toBeNull(), WAIT);
    await flush();
    retryPending = true;
    await fireEvent.press(ui.getByLabelText(/加载失败，点击重试/));
    await flush();
    // 重试在途时关闭常驻条
    await fireEvent.press(ui.getByLabelText("关闭"));
    await flush();
    expect(ui.queryByLabelText("关闭")).toBeNull();
    // 重试落定仍失败 -> 条必须重新出现，不得永久失明
    await act(async () => { rejectRetry(new Error("io fail luna-theme-mode")); });
    await flush();
    await waitFor(() => expect(ui.queryByLabelText("关闭")).not.toBeNull(), WAIT_SHORT);
    expect(ui.queryAllByText(/加载失败/).length).toBeGreaterThan(0);
    expect(joinedText(ui)).toMatch(/主题|外观/);
  });
});

// ================= M4：early partial 导出标注 pendingKeys =================
describe("M4 early partial 导出 state 标注 pendingKeys（修前红）", () => {
  it("M4-earlyPartial导出state标注pendingKeys：主题先失败历史在途，导出 state 含 pending 历史键且不含失败键", async () => {
    await seedApp();
    (AsyncStorage as any).getItem = async (key: string) => {
      if (key === "luna-theme-mode") throw new Error("io fail luna-theme-mode");
      if (key === "luna-watch-history") return new Promise<string>(() => {});
      return origGetItem(key);
    };
    useFake();
    const ui: any = await render(<App />);
    await flush();
    await advance(3100); // 品牌门兜底放行；历史大键 8s 超时未到，仍 pending
    await fireEvent.press(ui.getByTestId("bottom-tab-profile"));
    await flush();
    expect(ui.queryByLabelText("帮助与反馈")).not.toBeNull();
    await fireEvent.press(ui.getByLabelText("帮助与反馈"));
    await flush();
    const share = ui.getByLabelText("分享");
    expect(trulyEnabled(share)).toBe(true);
    await fireEvent.press(share);
    await flush(24);
    expect(fbMocks().shareCalls.length).toBe(1);
    const state = zipState();
    expect(state.hydrationPhase).toBe("partial");
    expect(state.hydrationFailedKeys).toContain("luna-theme-mode");
    expect(state.hydrationPendingKeys).toContain("luna-watch-history");
    expect(state.hydration?.pendingKeys).toContain("luna-watch-history");
    expect(state.hydrationPendingKeys).not.toContain("luna-theme-mode");
  });
});
