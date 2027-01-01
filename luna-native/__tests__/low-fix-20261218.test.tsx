// QA 用例（测试先行，2026-12-18 快速道修 5 Low；架构方案口径，修复前应红）。
// 只 QA 改用例，不改业务代码。断言即验收标准：
// L11 骨架池空：失败态「切换最快源」禁用 + 说明文案（i18n 键 noOtherSource，
//   zh-CN/zh-TW/en 三语齐全且实际渲染）；禁用判定与换源共用同一池判定
//   （启用、排除当前源规范化 api、成人过滤、不支持搜索跳过、去重、
//   partitionSearchPool 分区），不得另写一份简化判定；全熔断时探活源
//   仍可用（不禁用、点按真发探活搜索并可起播）；池非空不禁用、无说明。
// L02 横屏单飞串行泵：lockAsync 在途时连点只合并最后意图，在途恒 ≤1，
//   落定后只补发最后意图（与在途目标相同则不补发），不逐点排队全发。
// L03 退横失败：lockAsync(PORTRAIT_UP) 拒绝回滚 landscape=true（下方仍
//   隐藏、图标 minimize、仍在播放器）；全屏钮可重试退横；二次返回
//   （硬件/顶栏）关闭播放器逃生，不困死；重试成功后再进横屏，返回
//   恢复先退横屏（逃生标记不残留）。注：本口径 supersede 横屏第二轮
//   「退横失败不回滚」旧口径，旧用例已同步更新。
// 诊断6：导出诊断报告 Share.share reject 须 Toast exportFailed + 记
//   失败日志（含错误信息）；用户取消（resolve dismissedAction）不报
//   失败（无 Toast、无失败日志）。
// 反馈7：shareAsync resolve 无法区分取消/已发送——日志改记「分享面板
//   已关闭，是否发送未知」语义（不得记导出完成/已发送），Toast 中性
//   （含分享关闭/未知语义，不报失败也不报成功），zip 保留不删；
//   shareAsync reject 仍报导出失败、记失败日志且删除 zip。
// 性能（章程规范7）：deferred 门控 lockAsync/分享，fetch 即时 mock，
// 条件等待 waitFor，无真实 sleep、无假时钟推进等待。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { BackHandler, Dimensions, Share, StyleSheet, Text } from "react-native";
import * as ScreenOrientation from "expo-screen-orientation";
import App from "../App";
import { __resetOrientationControllerForTest } from "../src/orientation";
import { Harness } from "./harness";
import { installFetch, unwrapProxyUrl } from "./mock-fetch";
import { I18N } from "../src/i18n";
import { VideoSourcePage } from "../src/Sources";
import { FeedbackPage } from "../src/Feedback";
import { clearFeedbackLogs, getFeedbackLogs, setFeedbackEnabled } from "../src/feedbackLog";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// ---- expo-video mock（同 skeleton/landscape suite 形态）----
const mockPlayer: any = {
  currentTime: 0,
  duration: 100,
  bufferedPosition: 0,
  volume: 1,
  muted: false,
  playbackRate: 1,
  loop: false,
  maxResolution: null,
  subtitleTrack: null,
  availableVideoTracks: [],
  availableSubtitleTracks: [],
  play: jest.fn(),
  pause: jest.fn(),
  replace: jest.fn(),
  replay: jest.fn(),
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
        enterFullscreen: jest.fn(),
        exitFullscreen: jest.fn(),
        startPictureInPicture: jest.fn(),
        stopPictureInPicture: jest.fn(),
      }));
      return <View {...props} />;
    }),
    isPictureInPictureSupported: () => false,
  };
});

// ---- 反馈导出外部依赖 mock 注册表（同 feedback suite，全部即时落定）----
type FbMocks = {
  shareCalls: any[][];
  share: (...args: any[]) => Promise<any>;
  deleteCalls: any[][];
};
const fbMocks = (): FbMocks => (globalThis as any).__lowFbMocks as FbMocks;
jest.mock(
  "react-native-view-shot",
  () => {
    const React = require("react");
    const { View } = require("react-native");
    const ViewShot = (props: any) => React.createElement(View, props, props?.children);
    return {
      __esModule: true,
      default: ViewShot,
      captureScreen: async () => "QkFTRTY0UE5HREFUQQ==",
      captureRef: async () => "QkFTRTY0UE5HREFUQQ==",
    };
  },
  { virtual: true },
);
jest.mock(
  "fflate",
  () => ({
    zipSync: () => new Uint8Array([80, 75, 3, 4]),
    strToU8: (s: string) => new TextEncoder().encode(s),
    strFromU8: (u: Uint8Array) => new TextDecoder().decode(u),
  }),
  { virtual: true },
);
jest.mock(
  "expo-sharing",
  () => ({
    isAvailableAsync: async () => true,
    shareAsync: (...args: any[]) => {
      const m = (globalThis as any).__lowFbMocks as FbMocks;
      m.shareCalls.push(args);
      return m.share(...args);
    },
  }),
  { virtual: true },
);
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  documentDirectory: "file:///docs/",
  EncodingType: { UTF8: "utf8", Base64: "base64" },
  writeAsStringAsync: async () => undefined,
  readAsStringAsync: async () => "QkFTRTY0UE5HREFUQQ==",
  getInfoAsync: async () => ({ exists: true, size: 1024 }),
  deleteAsync: async (...args: any[]) => {
    const m = (globalThis as any).__lowFbMocks as FbMocks;
    m.deleteCalls.push(args);
  },
  makeDirectoryAsync: async () => undefined,
}));

// ---- 方向锁 mock（moduleNameMapper）----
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


// ---- mock CMS ----
// 骨架：历史条目在源 A（cms-a，id=701 第 2 集），A 取址空 -> 失败态；
// 快源 B（cms-b）搜索命中 id=801；慢源 C（cms-c）搜索挂死（abort 才拒）。
// 横屏：单源 cms.example.com，列表卡 id=601，详情 3 集 + 简介标记。
const eps = (host: string) => [1, 2, 3].map((n) => `第${n}集$https://${host}/${n}.m3u8`).join("#");
const vod701 = {
  vod_id: 701, vod_name: "骨架测试剧", vod_pic: "https://img.example.com/p701.jpg",
  type_name: "电视剧", vod_year: 2024, vod_actor: "张三", vod_content: "简介",
  vod_play_url: eps("a.com"),
};
const vod801 = { ...vod701, vod_id: 801, vod_play_url: eps("b.com") };
const vod601 = {
  vod_id: 601, vod_name: "横屏测试剧", vod_pic: "", type_name: "电视剧",
  vod_year: 2024, vod_actor: "张三", vod_content: "横屏简介标记文本",
  vod_play_url: eps("a.com"),
};
const jsonRes = (body: any, status = 200) => ({
  ok: status >= 200 && status < 300, status, json: async () => body, text: async () => "",
});
const hangUntilAbort = (init?: any) =>
  new Promise((_res, rej) => {
    const sig = init?.signal;
    if (sig) sig.addEventListener("abort", () => rej(new Error("AbortError")));
  });

let searchRequests: string[] = [];
// 基线更新（2026-12-21 五问题批）：auto 取址自动换源，池有赢家直接起播不落
// 失败态；需失败态的池判定用例先置 poolSearchEmpty 让池无赢家落失败，再
// 放行验手动切换/不禁用口径，原断言不变。
let poolSearchEmpty = false;
const mockFetch = jest.fn(async (url: string, init?: any) => {
  const u = unwrapProxyUrl(url);
  if (u.includes("wd=")) {
    searchRequests.push(u);
    if (poolSearchEmpty) return jsonRes({ list: [] });
    if (u.includes("cms-c.example.com")) return hangUntilAbort(init);
    // B / 成人源 / 不支持源搜索都命中：池判定正确时后两者根本不该被请求
    return jsonRes({ list: [vod801] });
  }
  if (u.includes("cms-a.example.com") && u.includes("ids=701")) return jsonRes({ list: [] });
  if (u.includes("ids=601")) return jsonRes({ list: [vod601] });
  if (u.includes("ids=801")) return jsonRes({ list: [vod801] });
  if (u.includes("ac=list") || u.includes("ac=videolist")) {
    return jsonRes({
      list: [{ vod_id: 601, vod_name: "横屏测试剧", vod_pic: "", type_name: "电视剧", vod_year: 2024, vod_hits: 10, vod_play_url: eps("a.com") }],
      class: [{ type_id: 2, type_name: "电视剧" }],
      pagecount: 1,
    });
  }
  if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
  if (/\.m3u8($|\?)/.test(u)) return { ok: true, status: 200, json: async () => ({}), text: async () => "#EXTM3U\n#EXTINF:10,\nseg.ts\n" };
  if (u.endsWith(".ts")) return { ok: true, status: 206, json: async () => ({}), text: async () => "" };
  return jsonRes({}, 404);
});

const histItem = {
  id: "cms-701", title: "骨架测试剧", poster: "https://img.example.com/p701.jpg",
  category: "电视剧", progress: 40, currentEpisode: 2, episodes: 3,
  watchedAt: Date.now(), timeLeft: "", cmsId: "701",
  cmsSourceApi: "https://cms-a.example.com/api", cmsSourceName: "主源A",
};
// 源名避开「测试」：isTestSource 会让首页取源跳过默认源、改由 B/C 胜出并
// recordHealthOk 清掉其熔断/不支持账，池判定种子就被首页污染
const srcA = { id: "s1", name: "主源A", api: "https://cms-a.example.com/api", enabled: true, isDefault: true };
const srcB = { id: "s2", name: "快源B", api: "https://cms-b.example.com/api", enabled: true };
const srcC = { id: "s3", name: "慢源C", api: "https://cms-c.example.com/api", enabled: true };

// BackHandler 捕获（同 landscape suite：逆序调用，首个 true 消费）
const backHandlers: Array<() => boolean> = [];
const pressBack = async (): Promise<boolean> => {
  let handled = false;
  await act(async () => {
    for (let i = backHandlers.length - 1; i >= 0; i--) {
      if (backHandlers[i]()) {
        handled = true;
        break;
      }
    }
  });
  return handled;
};

beforeEach(async () => {
  __resetOrientationControllerForTest();
  searchRequests = [];
  poolSearchEmpty = false;
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-video-sources", JSON.stringify([srcA, srcC, srcB]));
  await AsyncStorage.setItem("luna-watch-history", JSON.stringify([histItem]));
  installFetch(mockFetch as any);
  mockPlayer.replace.mockClear();
  mockPlayer.play.mockClear();
  lockAsync.mockClear();
  setWindowForLock(3);
  lockAsync.mockImplementation(lockSucceedsRotatingWindow);
  backHandlers.length = 0;
  jest.spyOn(BackHandler, "addEventListener").mockImplementation((_ev: any, cb: any) => {
    backHandlers.push(cb);
    return {
      remove: () => {
        const i = backHandlers.indexOf(cb);
        if (i >= 0) backHandlers.splice(i, 1);
      },
    } as any;
  });
  (globalThis as any).__lowFbMocks = {
    shareCalls: [],
    share: async () => undefined,
    deleteCalls: [],
  } satisfies FbMocks;
  setFeedbackEnabled(true);
  await clearFeedbackLogs();
});
afterEach(async () => {
  jest.restoreAllMocks();
  await act(async () => { cleanup(); });
});

// ---- 通用 helper ----
const isDisabled = (el: any): boolean =>
  el.props.disabled ?? el.props.accessibilityState?.disabled ?? false;
const logsJoined = () => JSON.stringify(getFeedbackLogs());

/** 骨架失败态（失败页 A）：渲染 App -> 点继续播 -> 等渐变重试单钮，
 * 无切换钮/提示词，顶栏单返回 */
const openSkeletonFailure = async (lang: "zh-CN" | "zh-TW" | "en" = "zh-CN") => {
  const utils = await render(<App />);
  await waitFor(() => utils.getByLabelText(I18N[lang].continuePlayBtn), { timeout: 6000 });
  await fireEvent.press(utils.getByLabelText(I18N[lang].continuePlayBtn));
  await waitFor(() => utils.getByLabelText(I18N[lang].retry), { timeout: 6000 });
  utils.getByTestId("player-skeleton");
  expect(utils.queryByLabelText(I18N[lang].switchFastestSource)).toBeNull();
  expect(utils.getAllByLabelText(I18N[lang].retry)).toHaveLength(1);
  expect(utils.getAllByLabelText(I18N[lang].back)).toHaveLength(1);
  utils.getByTestId("playback-failure-icon");
  utils.getByTestId("playback-failure-retry");
  return utils;
};
const failReasonLogged = (reason: string) =>
  getFeedbackLogs().some((e: any) => /播放取址 失败/.test(String(e.message)) && String(e.message).includes(`reason=${reason}`));

/** 横屏播放器：单源种子 -> 分类 -> 卡 -> 详情 -> 播放第 1 集 */
const openPlayer = async () => {
  await AsyncStorage.setItem(
    "luna-video-sources",
    JSON.stringify([{ id: "s1", name: "测试源", api: "https://cms.example.com/api", enabled: true, isDefault: true }]),
  );
  await AsyncStorage.setItem("luna-watch-history", JSON.stringify([]));
  const utils = await render(<App />);
  await waitFor(() => utils.getByLabelText("分类"), { timeout: 6000 });
  await fireEvent.press(utils.getByLabelText("分类"));
  await waitFor(() => utils.getByText("横屏测试剧"), { timeout: 6000 });
  await fireEvent.press(utils.getByLabelText("横屏测试剧"));
  await waitFor(() => utils.getByText(/播放第1集/), { timeout: 6000 });
  await fireEvent.press(utils.getByText(/播放第1集/));
  await waitFor(() => utils.getByLabelText("暂停"), { timeout: 6000 });
  await waitFor(() => utils.getByText("横屏简介标记文本"), { timeout: 6000 });
  lockAsync.mockClear();
  return utils;
};
const belowHidden = (utils: any) => {
  const node = utils.queryByText("横屏简介标记文本");
  if (!node) return true;
  let cur: any = node;
  while (cur) {
    const st = StyleSheet.flatten(cur.props?.style) || {};
    if (st.display === "none" || st.opacity === 0) return true;
    cur = cur.parent;
  }
  return false;
};
const iconCount = (utils: any, name: string): number => {
  let count = 0;
  const walk = (node: any) => {
    if (!node || typeof node !== "object") return;
    if (node.props?.name === name) count += 1;
    (node.children || []).forEach(walk);
  };
  walk(utils.container);
  return count;
};
const enterLandscape = async (utils: any) => {
  await fireEvent.press(fullscreenBtn(utils));
  await waitFor(() => expect(belowHidden(utils)).toBe(true), { timeout: 3000 });
  expect(lockCalls()).toEqual([5]);
};

const fullscreenBtn = (utils: any) => utils.queryByLabelText("退出全屏") || utils.getByLabelText("全屏");
describe("L11 骨架池空：失败页 A 无切换钮/提示词，共享池判定进日志与请求（2026-12-23 新口径）", () => {
  it("noOtherSource 三语齐全：zh-CN/zh-TW/en 均有非空译文且互不相同（键保留，界面不渲染）", () => {
    const zh = (I18N["zh-CN"] as any).noOtherSource;
    const tw = (I18N["zh-TW"] as any).noOtherSource;
    const en = (I18N.en as any).noOtherSource;
    for (const [lang, v] of [["zh-CN", zh], ["zh-TW", tw], ["en", en]] as const) {
      expect(typeof v).toBe("string");
      expect(String(v).trim().length).toBeGreaterThan(0);
      expect(v).not.toBe("noOtherSource");
      void lang;
    }
    expect(zh).toMatch(/[一-鿿]/);
    expect(tw).toMatch(/[一-鿿]/);
    expect(en).toMatch(/[A-Za-z]/);
    expect(new Set([zh, tw, en]).size).toBe(3);
  });

  it.each([
    ["zh-CN", "只有当前源启用（其余未启用）"],
    ["zh-TW", "只有當前源啟用（其餘未啟用）"],
    ["en", "only current source enabled"],
  ] as const)("池空 %s：无切换钮/无其他源提示，reason=no-candidate 进日志，重试/返回仍可用（%s）", async (lang, _desc) => {
    await AsyncStorage.setItem("luna-language", lang);
    await AsyncStorage.setItem(
      "luna-video-sources",
      JSON.stringify([srcA, { ...srcB, enabled: false }, { ...srcC, enabled: false }]),
    );
    const utils = await openSkeletonFailure(lang);
    expect(utils.queryByLabelText(I18N[lang].switchFastestSource)).toBeNull();
    const note = (I18N[lang] as any).noOtherSource;
    expect(typeof note).toBe("string");
    expect(utils.queryByText(note)).toBeNull();
    expect(failReasonLogged("no-candidate")).toBe(true);
    expect(isDisabled(utils.getByLabelText(I18N[lang].retry))).toBe(false);
    expect(isDisabled(utils.getByLabelText(I18N[lang].back))).toBe(false);
    // 池空重试：不发换源池搜索（当前源腿除外），回失败态仍单钮单返回
    const before = searchRequests.length;
    await fireEvent.press(utils.getByLabelText(I18N[lang].retry));
    await waitFor(
      () => expect(isDisabled(utils.getByLabelText(I18N[lang].retry))).toBe(false),
      { timeout: 6000 },
    );
    expect(searchRequests.length).toBe(before);
    expect(utils.queryByTestId("player-skeleton-spinner")).toBeNull();
    expect(utils.queryByLabelText(I18N[lang].switchFastestSource)).toBeNull();
  });

  it("共享池判定：其余源全不支持搜索（unsupportedSearch）时池空，不发其搜索", async () => {
    await AsyncStorage.setItem("luna-video-sources", JSON.stringify([srcA, srcB]));
    await AsyncStorage.setItem(
      "luna-source-health",
      JSON.stringify({ [srcB.api]: { fails: 1, lastFailAt: Date.now(), unsupportedSearch: true } }),
    );
    const utils = await openSkeletonFailure();
    expect(utils.queryByLabelText("切换最快源")).toBeNull();
    expect(utils.queryByText((I18N["zh-CN"] as any).noOtherSource)).toBeNull();
    expect(failReasonLogged("no-candidate")).toBe(true);
    expect(searchRequests.some((u) => u.includes("cms-b.example.com"))).toBe(false);
    const before = searchRequests.length;
    await fireEvent.press(utils.getByLabelText("重试"));
    await waitFor(
      () => expect(isDisabled(utils.getByLabelText("重试"))).toBe(false),
      { timeout: 6000 },
    );
    expect(searchRequests.length).toBe(before);
  });

  it("共享池判定：其余源全为成人源且成人过滤开时池空，不发其搜索", async () => {
    await AsyncStorage.setItem(
      "luna-video-sources",
      JSON.stringify([srcA, { ...srcB, isAdult: true }]),
    );
    const utils = await openSkeletonFailure();
    expect(utils.queryByLabelText("切换最快源")).toBeNull();
    expect(utils.queryByText((I18N["zh-CN"] as any).noOtherSource)).toBeNull();
    expect(failReasonLogged("no-candidate")).toBe(true);
    expect(searchRequests.some((u) => u.includes("cms-b.example.com"))).toBe(false);
  });

  it("共享池判定：其余源 api 与当前源规范化相同（大小写/尾斜杠）时池空，不发池搜索", async () => {
    await AsyncStorage.setItem(
      "luna-video-sources",
      JSON.stringify([
        srcA,
        { id: "s9", name: "同址源", api: "https://CMS-A.example.com/api/", enabled: true },
      ]),
    );
    const utils = await openSkeletonFailure();
    expect(utils.queryByLabelText("切换最快源")).toBeNull();
    expect(utils.queryByText((I18N["zh-CN"] as any).noOtherSource)).toBeNull();
    expect(failReasonLogged("no-candidate")).toBe(true);
    expect(searchRequests).toEqual([]);
  });

  it("全熔断探活仍可用：其余源全熔断时重试池先行探活一源并起播", async () => {
    const now = Date.now();
    await AsyncStorage.setItem(
      "luna-source-health",
      JSON.stringify({
        [srcB.api]: { fails: 3, lastMs: 100, lastFailAt: now },
        [srcC.api]: { fails: 3, lastMs: 9000, lastFailAt: now },
      }),
    );
    // auto 轮探活源 B 搜空落失败（全熔断半开只探 1 源，C 不得被请求）
    poolSearchEmpty = true;
    const utils = await openSkeletonFailure();
    expect(searchRequests.some((u) => u.includes("cms-b.example.com"))).toBe(true);
    expect(searchRequests.some((u) => u.includes("cms-c.example.com"))).toBe(false);
    expect(utils.queryByLabelText("切换最快源")).toBeNull();
    const note = (I18N["zh-CN"] as any).noOtherSource;
    if (typeof note === "string") expect(utils.queryByText(note)).toBeNull();
    expect(isDisabled(utils.getByLabelText("重试"))).toBe(false);
    const before = searchRequests.length;
    poolSearchEmpty = false;
    await fireEvent.press(utils.getByLabelText("重试"));
    // 重试池先行探活源（健康排序靠前的快源 B）真发搜索并起播续播第 2 集
    await waitFor(() => utils.getByTestId("player-video-view"), { timeout: 6000 });
    expect(searchRequests.slice(before).some((u) => u.includes("cms-b.example.com"))).toBe(true);
    await waitFor(
      () => expect(mockPlayer.replace.mock.calls.some((c: any[]) => String(c[0]?.uri || c[0] || "").includes("b.com/2.m3u8"))).toBe(true),
      { timeout: 6000 },
    );
  });

  it("池非空守卫：有可用其余源时失败页 A 同口径，进度日志 0/2→2/2、reason=all-failed", async () => {
    poolSearchEmpty = true;
    const utils = await openSkeletonFailure();
    expect(utils.queryByLabelText("切换最快源")).toBeNull();
    const note = (I18N["zh-CN"] as any).noOtherSource;
    expect(typeof note).toBe("string");
    expect(utils.queryByText(note)).toBeNull();
    expect(isDisabled(utils.getByLabelText("重试"))).toBe(false);
    expect(failReasonLogged("all-failed")).toBe(true);
    const msgs = getFeedbackLogs().map((e: any) => String(e.message));
    expect(msgs.some((m) => /换源进度: 已查 0\/2/.test(m))).toBe(true);
    expect(msgs.some((m) => /换源进度: 已查 2\/2/.test(m))).toBe(true);
    expect(utils.queryByText(/已查 \d+\/\d+ 个源/)).toBeNull();
  });
});

describe("L02 横屏单飞串行泵：连点合并最后意图", () => {
  type LockGate = { value: number; resolve: () => void; reject: (e: any) => void };
  const gatedLocks = () => {
    const gates: LockGate[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    lockAsync.mockImplementation((v: number) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise<void>((resolve, reject) => {
        gates.push({
          value: v,
          resolve: () => { inFlight -= 1; setWindowForLock(v); resolve(); },
          reject: (e: any) => { inFlight -= 1; reject(e); },
        });
      });
    });
    return { gates, maxInFlight: () => maxInFlight };
  };

  it("在途连点 3 次合并为最后意图：只补发一次竖屏，不逐点全发", async () => {
    const utils = await openPlayer();
    const { gates, maxInFlight } = gatedLocks();
    // 意图序列：横（在途）-> 竖 -> 横 -> 竖（最后意图竖屏）
    await fireEvent.press(fullscreenBtn(utils));
    await fireEvent.press(fullscreenBtn(utils));
    await fireEvent.press(fullscreenBtn(utils));
    await fireEvent.press(fullscreenBtn(utils));
    // 单飞：在途未落定前只发了第一发，不得并发发后续 lock
    expect(lockCalls()).toEqual([5]);
    expect(gates).toHaveLength(1);
    await act(async () => { gates[0].resolve(); });
    // 落定后只补发最后意图（竖屏）一发，中间意图全合并掉
    await waitFor(() => expect(lockCalls()).toEqual([5, 3]), { timeout: 3000 });
    expect(gates).toHaveLength(2);
    await act(async () => { gates[1].resolve(); });
    await act(async () => {});
    expect(lockCalls()).toEqual([5, 3]);
    expect(maxInFlight()).toBe(1);
    expect(belowHidden(utils)).toBe(false);
    expect(iconCount(utils, "maximize")).toBeGreaterThan(0);
    expect(iconCount(utils, "minimize")).toBe(0);
    utils.getByLabelText("暂停");
  });

  it("最后意图与在途目标相同：落定后不补发，最终横屏", async () => {
    const utils = await openPlayer();
    const { gates, maxInFlight } = gatedLocks();
    // 意图序列：横（在途）-> 竖 -> 横（最后意图与在途相同）
    await fireEvent.press(fullscreenBtn(utils));
    await fireEvent.press(fullscreenBtn(utils));
    await fireEvent.press(fullscreenBtn(utils));
    expect(lockCalls()).toEqual([5]);
    await act(async () => { gates[0].resolve(); });
    await act(async () => {});
    await act(async () => {});
    // 无补发：全程只一发 LANDSCAPE
    expect(lockCalls()).toEqual([5]);
    expect(gates).toHaveLength(1);
    expect(maxInFlight()).toBe(1);
    await waitFor(() => expect(belowHidden(utils)).toBe(true), { timeout: 3000 });
    expect(iconCount(utils, "minimize")).toBeGreaterThan(0);
    utils.getByLabelText("暂停");
  });
});

describe("L03 退横失败回滚 landscape=true：可重试、二次返回逃生", () => {
  /** 进横屏后让下一次退横（PORTRAIT_UP）拒绝一次，之后恢复成功 */
  const failNextExitOnce = () => {
    let failed = false;
    lockAsync.mockImplementation(async (v: number) => {
      if (v === 3 && !failed) {
        failed = true;
        throw new Error("orientation lock denied");
      }
      setWindowForLock(v);
    });
  };

  it("硬件返回退横失败回滚横屏态，全屏钮重试退横成功", async () => {
    const utils = await openPlayer();
    await enterLandscape(utils);
    failNextExitOnce();
    expect(await pressBack()).toBe(true);
    await waitFor(() => expect(lockCalls()).toEqual([5, 3]), { timeout: 3000 });
    await act(async () => {});
    // 回滚 landscape=true：下方仍隐藏、图标 minimize、仍在播放器
    expect(belowHidden(utils)).toBe(true);
    expect(iconCount(utils, "minimize")).toBeGreaterThan(0);
    expect(iconCount(utils, "maximize")).toBe(0);
    utils.getByLabelText("暂停");
    // 可重试：全屏钮再退横，这次成功
    await fireEvent.press(fullscreenBtn(utils));
    await waitFor(() => expect(lockCalls()).toEqual([5, 3, 3]), { timeout: 3000 });
    await waitFor(() => expect(belowHidden(utils)).toBe(false), { timeout: 3000 });
    expect(iconCount(utils, "maximize")).toBeGreaterThan(0);
    utils.getByLabelText("暂停");
  });

  it("退横失败后二次硬件返回关闭播放器逃生，不困死", async () => {
    const utils = await openPlayer();
    await enterLandscape(utils);
    failNextExitOnce();
    expect(await pressBack()).toBe(true);
    await waitFor(() => expect(lockCalls()).toEqual([5, 3]), { timeout: 3000 });
    await act(async () => {});
    expect(belowHidden(utils)).toBe(true);
    utils.getByLabelText("暂停");
    // 二次返回 = 逃生关闭（卸载清理至多再补一发锁竖）
    expect(await pressBack()).toBe(true);
    await waitFor(() => expect(utils.queryByLabelText("全屏")).toBeNull(), { timeout: 3000 });
    expect(lockCalls().filter((v: number) => v === 3).length).toBeLessThanOrEqual(2);
  });

  it("顶栏返回退横失败回滚横屏态，二次顶栏返回关闭逃生", async () => {
    const utils = await openPlayer();
    await enterLandscape(utils);
    failNextExitOnce();
    await fireEvent.press(utils.getByLabelText("返回"));
    await waitFor(() => expect(lockCalls()).toEqual([5, 3]), { timeout: 3000 });
    await act(async () => {});
    expect(belowHidden(utils)).toBe(true);
    expect(iconCount(utils, "minimize")).toBeGreaterThan(0);
    utils.getByLabelText("暂停");
    await fireEvent.press(utils.getByLabelText("返回"));
    await waitFor(() => expect(utils.queryByLabelText("全屏")).toBeNull(), { timeout: 3000 });
  });

  it("重试成功后再进横屏：返回恢复先退横屏，逃生标记不残留", async () => {
    const utils = await openPlayer();
    await enterLandscape(utils);
    failNextExitOnce();
    expect(await pressBack()).toBe(true);
    await waitFor(() => expect(lockCalls()).toEqual([5, 3]), { timeout: 3000 });
    await act(async () => {});
    expect(belowHidden(utils)).toBe(true);
    // 全屏钮重试退横成功
    await fireEvent.press(fullscreenBtn(utils));
    await waitFor(() => expect(belowHidden(utils)).toBe(false), { timeout: 3000 });
    // 再进横屏
    await fireEvent.press(fullscreenBtn(utils));
    await waitFor(() => expect(belowHidden(utils)).toBe(true), { timeout: 3000 });
    expect(lockCalls()).toEqual([5, 3, 3, 5]);
    // 返回先退横屏、不关播放器（旧逃生标记不得残留误关）
    expect(await pressBack()).toBe(true);
    await waitFor(() => expect(lockCalls()).toEqual([5, 3, 3, 5, 3]), { timeout: 3000 });
    await waitFor(() => expect(belowHidden(utils)).toBe(false), { timeout: 3000 });
    utils.getByLabelText("暂停");
    fullscreenBtn(utils);
  });
});

describe("诊断6：导出诊断报告 Share.share reject/取消", () => {
  const renderDiagnosed = async () => {
    (globalThis as any).fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ list: [], class: [] }),
      text: async () => JSON.stringify({ list: [], class: [] }),
    }));
    const utils = await render(
      <Harness
        initial={{
          videoSources: [{ id: "v1", name: "甲源", api: "https://a.example.com/api", enabled: true, isDefault: true }],
          networkProxy: { general: "", hls: "", auth: false },
        }}
      >
        {(ctx) => <VideoSourcePage ctx={ctx} />}
      </Harness>,
    );
    await fireEvent.press(utils.getByLabelText("网络诊断"));
    await waitFor(
      () => expect(isDisabled(utils.getByLabelText("导出诊断报告"))).toBe(false),
      { timeout: 3000 },
    );
    await clearFeedbackLogs();
    return utils;
  };

  it("Share.share reject：Toast exportFailed + 失败日志含错误信息", async () => {
    const share = jest
      .spyOn(Share, "share")
      .mockRejectedValue(new Error("share-boom-diag"));
    const utils = await renderDiagnosed();
    await fireEvent.press(utils.getByLabelText("导出诊断报告"));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1), { timeout: 3000 });
    // Toast 文案走既有 exportFailed 键（zh-CN「导出失败」），harness 渲染为 Text
    await waitFor(() => utils.getByText(I18N["zh-CN"].exportFailed), { timeout: 3000 });
    await waitFor(() => {
      const text = logsJoined();
      expect(text).toMatch(/导出诊断报告/);
      expect(text).toMatch(/失败/);
      expect(text).toContain("share-boom-diag");
    }, { timeout: 3000 });
  });

  it("用户取消（resolve dismissedAction）：不报失败，无 Toast 无失败日志", async () => {
    const share = jest
      .spyOn(Share, "share")
      .mockResolvedValue({ action: "dismissedAction" } as any);
    const utils = await renderDiagnosed();
    await fireEvent.press(utils.getByLabelText("导出诊断报告"));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1), { timeout: 3000 });
    await act(async () => {});
    await act(async () => {});
    expect(utils.queryByText(I18N["zh-CN"].exportFailed)).toBeNull();
    expect(logsJoined()).not.toMatch(/导出诊断报告[^"]*失败/);
  });
});

describe("反馈7：shareAsync resolve 中性口径 / reject 删 zip", () => {
  const flattenChildren = (c: any): string => {
    if (c === null || c === undefined || typeof c === "boolean") return "";
    if (typeof c === "string" || typeof c === "number") return String(c);
    if (Array.isArray(c)) return c.map(flattenChildren).join("");
    if (typeof c === "object") {
      if (c.props?.children !== undefined) return flattenChildren(c.props.children);
      if (Array.isArray(c.children)) return c.children.map(flattenChildren).join("");
    }
    return "";
  };
  const allTexts = (ui: any): string[] => {
    const out: string[] = [];
    const walk = (node: any) => {
      if (!node || typeof node !== "object") return;
      const typeName =
        typeof node.type === "string" ? node.type : node.type?.displayName || node.type?.name || "";
      if (node.type === Text || typeName === "Text") out.push(flattenChildren(node.props?.children));
      (node.children || []).forEach(walk);
    };
    walk(ui.container);
    return out;
  };
  const renderFeedback = async () => {
    const utils = await render(
      <Harness>{(ctx) => <FeedbackPage ctx={ctx} />}</Harness>,
    );
    await waitFor(() => utils.getByLabelText("分享"), { timeout: 3000 });
    await clearFeedbackLogs();
    return utils;
  };

  it("shareAsync resolve：日志记分享面板已关闭是否发送未知 + 中性 Toast，zip 保留", async () => {
    fbMocks().share = async () => undefined;
    const utils = await renderFeedback();
    const beforeTexts = new Set(allTexts(utils));
    await fireEvent.press(utils.getByLabelText("分享"));
    await waitFor(() => expect(fbMocks().shareCalls).toHaveLength(1), { timeout: 3000 });
    await waitFor(
      () => expect(isDisabled(utils.getByLabelText("分享"))).toBe(false),
      { timeout: 3000 },
    );
    const sharedUri = String(fbMocks().shareCalls[0][0]);
    expect(sharedUri).toMatch(/\.zip($|\?)/);
    // 日志：无法区分取消/已发送，不得记完成/已发送
    await waitFor(() => {
      const text = logsJoined();
      expect(text).toMatch(/分享面板已关闭/);
      expect(text).toMatch(/是否发送未知|发送与否未知|是否已发送未知/);
    }, { timeout: 3000 });
    expect(logsJoined()).not.toMatch(/导出反馈报告完成/);
    expect(logsJoined()).not.toMatch(/已发送|发送成功/);
    // 中性 Toast：导出后新出现的文案含分享关闭/未知语义，不报失败不报成功
    const newTexts = allTexts(utils).filter((t) => t.trim() && !beforeTexts.has(t));
    const neutral = newTexts.filter(
      (t) => /分享/.test(t) && /(关闭|未知|无法确认|是否|结束)/.test(t) && !/失败|成功|已发送|完成/.test(t),
    );
    expect(neutral.length).toBeGreaterThan(0);
    expect(utils.queryByText(I18N["zh-CN"].feedbackExportFailed)).toBeNull();
    // zip 保留：分享目标可能异步读取，导出流程内不删
    expect(fbMocks().deleteCalls.map((c) => String(c[0]))).not.toContain(sharedUri);
  });

  it("shareAsync reject：Toast 导出失败 + 失败日志 + 删除 zip", async () => {
    fbMocks().share = async () => {
      throw new Error("share-boom-feedback");
    };
    const utils = await renderFeedback();
    await fireEvent.press(utils.getByLabelText("分享"));
    await waitFor(() => expect(fbMocks().shareCalls).toHaveLength(1), { timeout: 3000 });
    await waitFor(
      () => expect(isDisabled(utils.getByLabelText("分享"))).toBe(false),
      { timeout: 3000 },
    );
    const sharedUri = String(fbMocks().shareCalls[0][0]);
    await waitFor(() => utils.getByText(I18N["zh-CN"].feedbackExportFailed), { timeout: 3000 });
    await waitFor(() => {
      const text = logsJoined();
      expect(text).toMatch(/导出反馈报告/);
      expect(text).toMatch(/失败/);
      expect(text).toContain("share-boom-feedback");
    }, { timeout: 3000 });
    expect(fbMocks().deleteCalls.map((c) => String(c[0]))).toContain(sharedUri);
  });
});
