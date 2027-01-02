// QA 定稿 round3（2027-01-02，CR-20270102-export-landscape-fix，复审残留补异常）。
// 只 QA 写用例，禁止改业务代码；本文件 = 复审残留 M1a/M1b/M2/Low 验收标准
// + 修前红证据。round1/round2 已覆盖项不重复。
//
// ==== 复审残留 -> 用例映射（Developer 实现须满足，写法不限）====
// M1a partial 期 Profile 设置类输入框禁止静默：字幕 URL / 豆瓣接口 /
//    新标签 / 通用代理 / HLS 代理五框，二选一——(a) 可编辑（editable
//    不为 false 且输入真进本地草稿，保存仍走既有禁用守卫）；或
//    (b) 不可编辑但点击输入框必须 toast+日志两者都有（说明加载失败/
//    暂不可操作），不得 editable=false 点了毫无反应。setter 不调用。
// M1b SettingSwitch / RadioRow / MenuRow 禁用点击必须 toast+日志
//    两者都要（round2 只验 toast 或日志，复审收紧为双有）：禁用态由
//    accessibilityState.disabled=true 表达，Pressable 本身不得
//    disabled=true 吞点击；点击后状态不变（setter 不调用/不打开弹窗/
//    开关 checked 不变）。
// M2 Hub 追剧行续播钮 !playable（无 cmsSourceApi 且无 videoUrl）
//    禁止 disabled 吞点击静默：accessibilityState.disabled=true、
//    Pressable disabled 假，点击必须 toast+日志两者都有（说明不可
//    播放/未知影片类原因），且不触发播放。caughtUp（已追平，等更新）
//    豁免反馈要求（文案本身已说明状态），但点击仍不得触发播放。
// Low-1 分类加载更多 busy 点击落日志：分页在途时按钮保留
//    accessibilityLabel「加载更多」（spinner 期文本消失，读屏与定位
//    靠 label）、accessibilityState.disabled=true、Pressable disabled
//    假；busy 期重复点击必须新增一条分类分页 busy/在途类日志，且
//    不重复发下一页请求。
// Low-2 重试在途导出 pendingKeys 含重试键：失败键点重试后、重试
//    未落定期间导出，state.json 的 hydrationPendingKeys 与
//    hydration.pendingKeys 必须含正在重试的键（round2 M4 只验首轮
//    在途键；重试键当前 keyStates 仍为 failed 不进 pending，导出会
//    把「重试中」误读成「已确认失败且无在途」）。
//
// ==== 异常用例覆盖表（Lu 2027-01-02 硬规则：功能×异常×用例）====
// 字幕URL输入 partial不可编辑 M1a-字幕URL输入框不静默
// 豆瓣接口输入 partial不可编辑 M1a-豆瓣接口输入框不静默
// 新标签输入   partial不可编辑 M1a-新标签输入框不静默
// 代理地址输入 partial不可编辑 M1a-通用代理输入框不静默 / M1a-HLS代理输入框不静默
// 设置开关行   partial禁用点击 M1b-SettingSwitch禁用点击toast加日志
// 单选行       partial禁用点击 M1b-RadioRow禁用点击toast加日志
// 菜单行       partial禁用点击 M1b-MenuRow禁用点击toast加日志
// 追剧续播钮   !playable点击   M2-不可播放续播钮点击toast加日志
// 追剧续播钮   caughtUp点击    M2-caughtUp豁免反馈但不播放（守卫）
// 分类加载更多 busy重复点击    Low-加载更多busy点击落日志不重复请求
// 导出         重试在途        Low-重试在途导出pendingKeys含重试键
// 证据等级：App/组件行为断言，不宣称真机像素；真机触摸以 G4 验收。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Dimensions } from "react-native";
import App from "../App";
import { HubPage } from "../src/Hub";
import { LockPage, NetworkPage, PlaybackPage, RecommendPage } from "../src/Profile";
import { clearFeedbackLogs, getFeedbackLogs, setFeedbackEnabled } from "../src/feedbackLog";
import { makeCtx } from "./ctx-fixture";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

type FbMocks = { zipCalls: any[][]; shareCalls: any[][] };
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
const origGetItem = AsyncStorage.getItem.bind(AsyncStorage);
const realFetch = (globalThis as any).fetch;

const flush = async (rounds = 12) => {
  for (let i = 0; i < rounds; i++) await act(async () => { await Promise.resolve(); });
};
const logCountMatching = (re: RegExp) =>
  getFeedbackLogs().filter((l: any) => re.test(l.message)).length;
const a11yDisabled = (el: any): boolean => el.props.accessibilityState?.disabled === true;
const DISABLED_LOG_RE = /(禁用|不可|暂不可|加载失败|partial|未完成|无法操作)/;
// toast+日志双有（M1a 不可编辑分支 / M1b / M2 口径）
const expectToastAndLog = (showToast: any, logBaseline: number, logRe: RegExp = DISABLED_LOG_RE) => {
  const toastGiven = !!showToast && showToast.mock.calls.length > 0 &&
    String(showToast.mock.calls.at(-1)?.[0] ?? "").length > 0;
  expect(toastGiven).toBe(true);
  expect(logCountMatching(logRe)).toBeGreaterThan(logBaseline);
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

const partialCtx = (showToast: any, extra: Record<string, any> = {}) =>
  makeCtx({
    ready: true, hydrated: false, showToast,
    hydrationPhase: "partial", hydrationFailedKeys: ["luna-theme-mode"],
    ...extra,
  } as any);

// M1a 通用断言：可编辑则输入进草稿；不可编辑则点击 toast+日志双有
const expectInputNotSilent = async (
  ui: any, label: string, showToast: any, probeText: string,
) => {
  const input = ui.getByLabelText(label);
  if (input.props.editable !== false) {
    await fireEvent.changeText(input, probeText);
    await flush();
    expect(ui.getByLabelText(label).props.value).toContain(probeText);
  } else {
    const baseline = logCountMatching(DISABLED_LOG_RE);
    await fireEvent.press(input);
    await flush();
    expectToastAndLog(showToast, baseline);
  }
};

// ================= M1a：partial 设置类输入框不静默 =================
describe("M1a partial 输入框可编辑或点击 toast+日志（修前红）", () => {
  it("M1a-字幕URL输入框不静默：可编辑进草稿，或不可编辑点击 toast+日志、setter 不调用", async () => {
    const showToast = jest.fn();
    const setSubtitleUrl = jest.fn();
    const ui: any = await render(
      <PlaybackPage ctx={partialCtx(showToast, { setSubtitleUrl })} />,
    );
    await flush();
    await expectInputNotSilent(ui, "默认字幕 URL", showToast, "https://example.com/a.vtt");
    expect(setSubtitleUrl).not.toHaveBeenCalled();
  });

  it("M1a-豆瓣接口输入框不静默：可编辑进草稿，或不可编辑点击 toast+日志、setter 不调用", async () => {
    const showToast = jest.fn();
    const setDoubanEndpoint = jest.fn();
    const ui: any = await render(
      <RecommendPage ctx={partialCtx(showToast, { setDoubanEndpoint })} />,
    );
    await flush();
    await expectInputNotSilent(ui, "豆瓣接口地址", showToast, "https://douban.example.com");
    expect(setDoubanEndpoint).not.toHaveBeenCalled();
  });

  it("M1a-新标签输入框不静默：可编辑进草稿，或不可编辑点击 toast+日志、setter 不调用", async () => {
    const showToast = jest.fn();
    const setDoubanMovieTags = jest.fn();
    const ui: any = await render(
      <RecommendPage ctx={partialCtx(showToast, { setDoubanMovieTags })} />,
    );
    await flush();
    await expectInputNotSilent(ui, "新标签", showToast, "悬疑探案");
    expect(setDoubanMovieTags).not.toHaveBeenCalled();
  });

  it("M1a-通用代理输入框不静默：可编辑进草稿，或不可编辑点击 toast+日志、setter 不调用", async () => {
    const showToast = jest.fn();
    const setNetworkProxy = jest.fn();
    const ui: any = await render(
      <NetworkPage ctx={partialCtx(showToast, { setNetworkProxy })} />,
    );
    await flush();
    await expectInputNotSilent(ui, "通用代理", showToast, "https://proxy.example.com");
    expect(setNetworkProxy).not.toHaveBeenCalled();
  });

  it("M1a-HLS代理输入框不静默：可编辑进草稿，或不可编辑点击 toast+日志、setter 不调用", async () => {
    const showToast = jest.fn();
    const setNetworkProxy = jest.fn();
    const ui: any = await render(
      <NetworkPage ctx={partialCtx(showToast, { setNetworkProxy })} />,
    );
    await flush();
    await expectInputNotSilent(ui, "HLS 代理", showToast, "https://hls.example.com");
    expect(setNetworkProxy).not.toHaveBeenCalled();
  });
});

// ================= M1b：三行组件禁用点击 toast+日志双有 =================
describe("M1b 禁用点击 toast+日志两者都要（修前红）", () => {
  it("M1b-SettingSwitch禁用点击toast加日志：自动连播禁用态可点双反馈、setter 不调用", async () => {
    const showToast = jest.fn();
    const setAutoPlay = jest.fn();
    const ui: any = await render(
      <PlaybackPage ctx={partialCtx(showToast, { setAutoPlay })} />,
    );
    await flush();
    const row = ui.getByLabelText("自动连播下一集");
    expect(a11yDisabled(row)).toBe(true);
    expect(row.props.disabled).toBeFalsy();
    const baseline = logCountMatching(DISABLED_LOG_RE);
    await fireEvent.press(row);
    await flush();
    expectToastAndLog(showToast, baseline);
    expect(setAutoPlay).not.toHaveBeenCalled();
    expect(ui.getByLabelText("自动连播下一集").props.accessibilityState?.checked).toBe(true);
  });

  it("M1b-RadioRow禁用点击toast加日志：主题深色禁用态可点双反馈、setter 不调用", async () => {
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
    expectToastAndLog(showToast, baseline);
    expect(setThemeMode).not.toHaveBeenCalled();
    expect(ui.getByLabelText("深色").props.accessibilityState?.checked).toBe(false);
  });

  it("M1b-MenuRow禁用点击toast加日志：修改密码禁用态可点双反馈、不打开弹窗", async () => {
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
    expectToastAndLog(showToast, baseline);
    expect(ui.queryByLabelText("新密码")).toBeNull();
  });
});

// ================= M2：Hub 追剧续播钮 =================
describe("M2 Hub 追剧续播钮 !playable 不静默（修前红）", () => {
  const hubItem = (extra: Record<string, any> = {}) => ({
    id: "u1", title: "无源追剧片", poster: "", category: "", rating: "",
    year: "2026", currentUpdate: "", description: "", episodes: 1,
    currentEpisode: 1, videoUrl: "", ...extra,
  }) as any;

  it("M2-不可播放续播钮点击toast加日志：无源条目续播钮禁用态可点双反馈、不触发播放", async () => {
    const showToast = jest.fn();
    const playItemWithDetail = jest.fn();
    const ui: any = await render(
      <HubPage
        ctx={makeCtx({ showToast, playItemWithDetail, myWatchlist: ["u1"], watchHistory: [] })}
        pool={[hubItem()]}
        freshPool={[]}
      />,
    );
    await flush();
    const btn = ui.getByLabelText("立即播放");
    expect(a11yDisabled(btn)).toBe(true);
    expect(btn.props.disabled).toBeFalsy();
    const logRe = /(不可播放|无法播放|未知影片|无播放|没有.*源|禁用点击|不可操作)/;
    const baseline = logCountMatching(logRe);
    await fireEvent.press(btn);
    await flush();
    expectToastAndLog(showToast, baseline, logRe);
    expect(playItemWithDetail).not.toHaveBeenCalled();
  });

  it("M2-caughtUp豁免反馈但不播放：已追平钮点击不触发播放（守卫）", async () => {
    const showToast = jest.fn();
    const playItemWithDetail = jest.fn();
    const item = hubItem({
      id: "c1", title: "已追平片", episodes: 5, currentEpisode: 5,
      videoUrl: "https://a.com/1.m3u8",
    });
    const hist = { ...item, progress: 50, watchedAt: Date.now(), lastPositionSeconds: 60 };
    const ui: any = await render(
      <HubPage
        ctx={makeCtx({ showToast, playItemWithDetail, myWatchlist: ["c1"], watchHistory: [hist] as any })}
        pool={[item]}
        freshPool={[]}
      />,
    );
    await flush();
    const btn = ui.getByLabelText("已追平，等更新");
    await fireEvent.press(btn);
    await flush();
    expect(playItemWithDetail).not.toHaveBeenCalled();
  });
});

// ================= Low：分类加载更多 busy / 重试在途 pendingKeys =================
describe("Low 加载更多 busy 落日志 + 重试在途 pendingKeys（修前红）", () => {
  it("Low-加载更多busy点击落日志不重复请求：分页在途重复点击新增 busy 日志、pg2 不新增", async () => {
    await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
    await AsyncStorage.setItem("luna-language", "zh-CN");
    await AsyncStorage.setItem(
      "luna-recommend-settings",
      JSON.stringify({ recommendOn: false, adultFilter: true, hideAdultSource: false }),
    );
    await AsyncStorage.setItem(
      "luna-video-sources",
      JSON.stringify([{ id: "s1", name: "测试源", api: "https://cms.example.com/api", enabled: true, isDefault: true }]),
    );
    const classes = [{ type_id: 1, type_name: "电影" }, { type_id: 2, type_name: "电视剧" }];
    const vod = (id: number, name: string) => ({
      vod_id: id, vod_name: name, vod_pic: "", type_name: "电影",
      vod_class: "剧情", vod_year: 2024, vod_area: "中国大陆",
      vod_hits: 100, vod_play_url: "https://a.com/1.m3u8",
    });
    const page1 = [vod(201, "分类片A"), vod(202, "分类片B"), vod(203, "分类片C")];
    let pg2Calls = 0;
    (globalThis as any).fetch = jest.fn(async (url: any): Promise<any> => {
      const u = String(url);
      if (u.includes("search_subjects")) {
        return { ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" };
      }
      if ((u.includes("ac=list") || u.includes("ac=videolist")) && u.includes("pg=2")) {
        pg2Calls += 1;
        return new Promise(() => {}); // 分页在途不落定，busy 期
      }
      if (u.includes("ac=list") || u.includes("ac=videolist")) {
        return { ok: true, status: 200, json: async () => ({ list: page1, class: classes, pagecount: 2 }), text: async () => "" };
      }
      return { ok: true, status: 200, json: async () => ({ list: [], class: [] }), text: async () => "" };
    });
    const ui: any = await render(<App />);
    await waitFor(() => expect(ui.queryByTestId("bottom-tab-category")).not.toBeNull(), WAIT);
    await fireEvent.press(ui.getByTestId("bottom-tab-category"));
    await waitFor(() => expect(ui.queryByText("分类片A")).not.toBeNull(), WAIT);
    await waitFor(() => expect(ui.queryByText("加载更多")).not.toBeNull(), WAIT);
    await fireEvent.press(ui.getByText("加载更多"));
    await flush();
    // 聚合分页首击可并发多子签 pg2，只断言 busy 重复点击不新增请求
    expect(pg2Calls).toBeGreaterThanOrEqual(1);
    const pg2AfterFirst = pg2Calls;
    // busy 期：按钮保留 label、a11y 禁用、Pressable 不吞点击
    const busyBtn = ui.getByLabelText("加载更多");
    expect(a11yDisabled(busyBtn)).toBe(true);
    expect(busyBtn.props.disabled).toBeFalsy();
    const logRe = /(加载更多|分页)[^\n"]*(busy|在途|进行|重复|禁用|不可|加载中)/;
    const baseline = logCountMatching(logRe);
    await fireEvent.press(busyBtn);
    await flush();
    expect(logCountMatching(logRe)).toBeGreaterThan(baseline);
    expect(pg2Calls).toBe(pg2AfterFirst);
  });

  it("Low-重试在途导出pendingKeys含重试键：主题失败点重试未落定，导出 state pending 含主题键", async () => {
    await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
    await AsyncStorage.setItem("luna-language", "zh-CN");
    await AsyncStorage.setItem(
      "luna-recommend-settings",
      JSON.stringify({ recommendOn: false, adultFilter: true, hideAdultSource: false }),
    );
    let retryPending = false;
    (AsyncStorage as any).getItem = async (key: string) => {
      if (key === "luna-theme-mode") {
        if (retryPending) return new Promise<string>(() => {});
        throw new Error("io fail luna-theme-mode");
      }
      return origGetItem(key);
    };
    const ui: any = await render(<App />);
    await waitFor(() => expect(ui.queryByLabelText(/加载失败，点击重试/)).not.toBeNull(), WAIT);
    await flush();
    retryPending = true;
    await fireEvent.press(ui.getByLabelText(/加载失败，点击重试/));
    await flush();
    // 重试在途期间走诊断通道导出
    await fireEvent.press(ui.getByTestId("bottom-tab-profile"));
    await waitFor(() => expect(ui.queryByLabelText("帮助与反馈")).not.toBeNull(), WAIT);
    await fireEvent.press(ui.getByLabelText("帮助与反馈"));
    await waitFor(() => expect(ui.queryByLabelText("分享")).not.toBeNull(), WAIT);
    await fireEvent.press(ui.getByLabelText("分享"));
    await waitFor(() => expect(fbMocks().shareCalls.length).toBe(1), WAIT);
    const call = fbMocks().zipCalls.at(-1);
    expect(call).toBeDefined();
    const files = call![0] as Record<string, any>;
    const raw = Array.isArray(files["state.json"]) ? files["state.json"][0] : files["state.json"];
    const state = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw));
    expect(state.hydrationPhase).toBe("partial");
    expect(state.hydrationPendingKeys).toContain("luna-theme-mode");
    expect(state.hydration?.pendingKeys).toContain("luna-theme-mode");
  });
});
