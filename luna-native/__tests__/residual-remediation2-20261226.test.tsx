// QA 整改2轮修前红用例（2026-12-26）：代码审查 H新1/M新1-5/L新1-8，
// UI 验收 R1/R2（=M新1/M新3）、R3-R5（=L新2/直播空白槽口径）。
// 本文件即契约，Developer 按此实现；只写测试不改业务代码。
// 关键口径定版：
//  1) H新1 手动切集/切源携带的暂停意图在新 attempt loading 事件后仍保留，
//     不被 patchAttempt 默认值清掉，不触发自动切源。
//  2) M新1/R1 字幕永不进入底栏区（subtitleBottom>=底栏高，矩阵全组合），
//     且渲染序在底栏与中心钮之上（不被盖）；与旧 Low18「字幕顶不压顶栏」
//     在矮区冲突时以本条为准（字幕是内容，底栏不得盖字幕）。
//  3) M新2 partial（任一键失败）DataPage 导入/导出/清除/恢复出厂设置
//     全禁用，Feedback 导出反馈报告/清空日志同口径禁用（数据完整性：
//     partial 期导出会带不完整状态、清日志会毁诊断证据）；追剧单键
//     失败不下「还没有追剧」空结论（拦 tab 或失败/加载态均可）。
//  4) M新3/R2 骨架源卡与 Player 源卡 gap/内衬/状态行高同构，交接不跳高。
//  5) M新4 probeHitOk 目标集空位（空串/空白）不复用，哪怕集数计数达标。
//  6) M新5 探活排队等待不吃 CMS+流层共享预算（预算自拿到并发槽起算）。
//  7) L新1 Player 播报单通道：任一状态 liveRegion 节点恰 1 个。
//  8) L新2/R3-R5 chip right 用 insets.right；button 降级钮右缘距中心主钮
//     左缘 >=8；横屏单源慢因可见（降级几何下也不消失）。
//  9) L新3 直播区预留含标题动作钮 44（18+44+10+54+84=210）；直播慢槽
//     常驻空白 36 接受，但慢/非慢/骨架恒高断言。
// 10) L新4 字幕不双缩放：fontSize 与 maxFontSizeMultiplier 只缩放一次。
// 11) L新5 流层单块超 1MB 真断（cancel+abort 且不整块喂 decoder）；
//     reader 读完 decoder flush。
// 12) L新6 覆盖层（通知抽屉等）盖住首页时 shimmer 暂停。
// 13) L新7 partial 重试行恰 1 行（全局行与域行不重复）。
// 14) L新8 过期注释清理（三按钮/2秒截止/直播标题46 等旧口径）。
// 守护型（修前应绿）用例名带「守护」。CI 稳定：假时钟/条件等待。
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Animated, Dimensions, StyleSheet, Text } from "react-native";
import * as SafeArea from "react-native-safe-area-context";
import { useEffect } from "react";
import App, { probeHitOk } from "../App";
import {
  PlayerPage,
  __setBufferSwitchMsForTest,
  __setFirstFrameSwitchMsForTest,
  __setSlowBufferMsForTest,
} from "../src/Player";
import { PlayerSkeletonView } from "../src/PlaybackFailure";
import { playerGeometry } from "../src/landscapeLayout";
import { checkStreamAlive, useSourceProbes } from "../src/probe";
import { setProxyBases } from "../src/data";
import { __resetOrientationControllerForTest } from "../src/orientation";
import { tr, trf } from "../src/i18n";
import { logFeedback, setFeedbackEnabled } from "../src/feedbackLog";
import { unwrapProxyUrl } from "./mock-fetch";

declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");
const readSrc = (rel: string) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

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
const emit = async (ev: string, payload?: any) => {
  await act(async () => { (mockListeners[ev] || []).forEach((cb) => cb(payload)); });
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

const useFake = () =>
  jest.useFakeTimers({
    doNotFake: [
      "requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
      "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime",
    ] as any,
  });
const flush = async (rounds = 8) => {
  for (let i = 0; i < rounds; i++) await act(async () => { await Promise.resolve(); });
};
const advance = async (ms: number) => {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  await flush();
};
const walkAll = (utils: any): any[] => {
  const out: any[] = [];
  const walk = (n: any) => {
    if (!n || typeof n !== "object") return;
    out.push(n);
    (n.children || []).forEach(walk);
  };
  walk(utils.container);
  return out;
};
const flat = (style: any) => StyleSheet.flatten(style) || {};
const ancestors = (node: any): any[] => {
  const out: any[] = [];
  let cur = node?.parent;
  while (cur) { out.push(cur); cur = cur.parent; }
  return out;
};
const liveRegionCount = (utils: any) =>
  walkAll(utils).filter((n) => n.props?.accessibilityLiveRegion === "polite").length;

const SOURCES = [
  { id: "s1", name: "源A", api: "https://cms-a.example.com/api", enabled: true, isDefault: true },
  { id: "s2", name: "源B", api: "https://cms-b.example.com/api", enabled: true },
];
type Opts = {
  ep?: number; episodes?: number; live?: boolean; lang?: string;
  sources?: any[]; autoPlay?: boolean; subtitleUrl?: string; itemExtra?: any;
  title?: string; itemId?: string;
};
const renderPlayer = async (opts: Opts = {}) => {
  const cur: any = {
    ep: 1, episodes: 3, live: false, lang: "zh-CN", sources: SOURCES,
    autoPlay: false, subtitleUrl: "", itemExtra: {}, title: "播放测试剧", itemId: "cms-601",
    ...opts,
  };
  const onAutoSwitch: any = jest.fn();
  const onSwitchSource: any = jest.fn();
  const build = () => {
    const item: any = cur.live
      ? { id: "live-cctv1", title: "CCTV-1 综合", poster: "", category: "直播", episodes: 1, episodeUrls: ["https://live.example.com/cctv1.m3u8"], ...cur.itemExtra }
      : {
          id: cur.itemId, cmsId: "601", title: cur.title, poster: "", category: "电视剧",
          year: "2024", episodes: cur.episodes, cmsSourceApi: SOURCES[0].api, cmsSourceName: "源A",
          episodeUrls: Array.from({ length: cur.episodes }, (_, i) => `https://a.com/${i + 1}.m3u8`),
          ...cur.itemExtra,
        };
    return (
      <PlayerPage
        {...({
          item, launchTick: 0, selectedEpisode: cur.ep,
          setSelectedEpisode: (n: number) => { cur.ep = n; },
          lang: cur.lang,
          t: (k: string) => tr(cur.lang as any, k),
          tf: (k: string, v: any) => trf(cur.lang as any, k, v),
          prefs: { autoPlay: cur.autoPlay, loopSingle: false, quality: "AUTO", speed: 1, subtitles: !!cur.subtitleUrl, subtitleUrl: cur.subtitleUrl },
          setQuality: () => {}, setSpeed: () => {}, setAspect: () => {},
          videoSources: cur.sources, adultFilter: true, hideAdultSource: false,
          probes: { s2: { status: "ok", ms: 10, streamMs: 10, probedAt: Date.now() } },
          probe: jest.fn(), resumePosition: 0, related: [],
          onClose: () => {}, onSwitchSource, onAutoSwitch,
          onProgress: () => {}, onEndedMark: () => {}, onEpisodePlayed: () => {},
          onOpenRelated: () => {}, onGestureHintShown: () => {}, showToast: jest.fn(),
        } as any)}
      />
    );
  };
  const utils: any = await render(build());
  await flush();
  const rerenderWith = async (patch: Opts) => {
    Object.assign(cur, patch);
    await utils.rerender(build());
    await flush();
  };
  return { utils, onAutoSwitch, onSwitchSource, rerenderWith, cur };
};
const renderSkeleton = async (itemExtra: any = {}, propsExtra: any = {}) => {
  const item: any = {
    id: "cms-601", title: "播放测试剧", poster: "", category: "电视剧", year: "2024",
    episodes: 3, cmsSourceName: "源A", episodeUrls: ["https://a.com/1.m3u8"],
    ...itemExtra,
  };
  const utils: any = await render(
    <PlayerSkeletonView
      {...({
        item, ep: 1, status: "loading", phase: "fetch", startedAt: Date.now(),
        switchDisabled: false, enabledCount: 2,
        t: (k: string) => tr("zh-CN" as any, k),
        tf: (k: string, v: any) => trf("zh-CN" as any, k, v),
        onRetry: () => {}, onSwitchFastest: () => {}, onBack: () => {},
        onOpenSources: () => {}, onToggleLandscape: () => {}, onSelectEpisode: () => {},
        related: [], pipSupported: false, ...propsExtra,
      } as any)}
    />,
  );
  await flush();
  return utils;
};

const mockInsets = (SafeArea as any).useSafeAreaInsets() as any;
const setWindow = (w: number, h: number, fontScale = 1) => {
  Dimensions.set({
    window: { width: w, height: h, scale: 2, fontScale },
    screen: { width: w, height: h, scale: 2, fontScale },
  } as any);
};
const enterSlow = async () => {
  await emit("statusChange", { status: "readyToPlay" });
  await emit("statusChange", { status: "loading" });
  await emit("playingChange", { isPlaying: false });
  await advance(1300);
};
const enterLandscape = async (utils: any) => {
  await fireEvent.press(utils.getByLabelText("全屏"));
  await flush();
};

// ---- App 层种子（M新2/L新3/L新6/L新7 共用）----
const origGetItem = AsyncStorage.getItem.bind(AsyncStorage);
const res = (body: any, status = 200): any => ({
  ok: status >= 200 && status < 300, status,
  headers: { get: () => null },
  json: async () => body,
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});
let appRule: (u: string, init?: any) => any = () => res({ list: [], class: [] });
const cmsOk = (u: string) => {
  if (u.includes("search_subjects")) {
    return res({ subjects: [{ id: "d1", title: "豆瓣片", cover: "", url: "https://movie.douban.com/subject/1", year: 2024 }] });
  }
  return res({ list: [{ vod_id: 1, vod_name: "首页最新片", vod_pic: "", type_name: "电视剧", vod_year: 2024, vod_play_url: "第1集$https://a.com/1.m3u8" }], class: [] });
};
async function seedApp(extra: Record<string, any> = {}) {
  (AsyncStorage as any).getItem = origGetItem;
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-video-sources",
    JSON.stringify([{ id: "s1", name: "源1", api: "https://s1.example.com/api", enabled: true, isDefault: true }]));
  for (const [k, v] of Object.entries(extra)) {
    await AsyncStorage.setItem(k, typeof v === "string" ? v : JSON.stringify(v));
  }
  appRule = cmsOk;
  (globalThis as any).fetch = jest.fn(async (url: string, init?: any) => appRule(unwrapProxyUrl(url), init));
}
const failKey = (key: string) => {
  (AsyncStorage as any).getItem = jest.fn(async (k: string) => {
    if (k === key) throw new Error("read fail");
    return origGetItem(k);
  });
};

beforeEach(() => {
  setWindow(390, 844);
  Object.assign(mockInsets, { top: 0, left: 0, bottom: 0, right: 0 });
  Object.keys(mockListeners).forEach((k) => delete mockListeners[k]);
  mockPlayer.currentTime = 0;
  mockPlayer.duration = 100;
  mockPlayer.play.mockClear(); mockPlayer.pause.mockClear(); mockPlayer.replace.mockClear();
  __resetOrientationControllerForTest();
  __setSlowBufferMsForTest(1000);
  __setFirstFrameSwitchMsForTest(60000);
  __setBufferSwitchMsForTest(60000);
  setProxyBases("", "");
  (globalThis as any).fetch = jest.fn(async () => ({
    ok: true, status: 200, headers: { get: () => null }, json: async () => ({}),
    text: async () => "WEBVTT\n\n00:00.000 --> 00:10.000\n字幕标记文本\n",
  }));
});
afterEach(async () => {
  await act(async () => { cleanup(); });
  jest.clearAllTimers();
  jest.useRealTimers();
  (AsyncStorage as any).getItem = origGetItem;
  __setSlowBufferMsForTest(8000);
  __setFirstFrameSwitchMsForTest(8000);
  __setBufferSwitchMsForTest(15000);
  __resetOrientationControllerForTest();
  setProxyBases("", "");
});

// ================= H新1：暂停切集/切源 loading 后保留 =================
describe("H新1 暂停切集/切源 loading 后 userPaused 保留不自动切", () => {
  beforeEach(() => { useFake(); });

  it("暂停中手动切集 + loading 事件：仍暂停、首帧超时不自动切", async () => {
    __setFirstFrameSwitchMsForTest(3000);
    const { utils, onAutoSwitch, rerenderWith } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await fireEvent.press(utils.getByLabelText("暂停"));
    expect(utils.getAllByLabelText("播放")).toHaveLength(1);
    const below = within(utils.getByTestId("player-below-scroll"));
    await fireEvent.press(below.getByLabelText("第2集"));
    await rerenderWith({}); // App 回传 selectedEpisode=2，新 attempt 生效
    // 新 attempt 的 loading 事件不得清掉携带的暂停意图
    await emit("statusChange", { status: "loading" });
    await emit("playingChange", { isPlaying: false });
    await flush();
    expect(utils.getAllByLabelText("播放")).toHaveLength(1);
    expect(utils.queryAllByLabelText("暂停")).toHaveLength(0);
    await advance(4000);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    expect(utils.getAllByLabelText("播放")).toHaveLength(1);
  });

  it("暂停中手动切源 + loading 事件：仍暂停、不自动切", async () => {
    __setFirstFrameSwitchMsForTest(3000);
    const { utils, onAutoSwitch, onSwitchSource, rerenderWith } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await fireEvent.press(utils.getByLabelText("暂停"));
    const below = within(utils.getByTestId("player-below-scroll"));
    await fireEvent.press(below.getByLabelText("切换资源"));
    await flush();
    await fireEvent.press(utils.getByLabelText("源B"));
    await flush();
    expect(onSwitchSource).toHaveBeenCalled();
    // App 换源后新 item 到达（新 attempt），随后 loading 事件
    await rerenderWith({
      itemExtra: {
        cmsSourceApi: SOURCES[1].api, cmsSourceName: "源B",
        episodeUrls: ["https://b.com/1.m3u8", "https://b.com/2.m3u8", "https://b.com/3.m3u8"],
      },
    });
    await emit("statusChange", { status: "loading" });
    await emit("playingChange", { isPlaying: false });
    await flush();
    expect(utils.getAllByLabelText("播放")).toHaveLength(1);
    expect(utils.queryAllByLabelText("暂停")).toHaveLength(0);
    await advance(4000);
    expect(onAutoSwitch).not.toHaveBeenCalled();
  });

  it("未暂停切集 + loading：播放意图保留（守护）", async () => {
    const { utils, rerenderWith } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    const below = within(utils.getByTestId("player-below-scroll"));
    await fireEvent.press(below.getByLabelText("第2集"));
    await rerenderWith({});
    await emit("statusChange", { status: "loading" });
    await flush();
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
    expect(utils.queryAllByLabelText("播放")).toHaveLength(0);
  });
});

// ================= M新1/R1：字幕不入底栏矩阵 + 渲染序 =================
describe("M新1/R1 字幕不入底栏矩阵 + 渲染序在底栏之上", () => {
  it.each([
    // [w, zoneH, bar, landscape, topbarH, insetBottom, slow, live]
    [320, 180, 60, false, 97, 34, false, false],
    [360, 203, 60, false, 50, 0, false, false],
    [390, 219, 60, false, 50, 0, false, false],
    [430, 242, 60, false, 84, 34, false, false],
    [390, 219, 40, false, 50, 0, false, true],
    [569, 320, 81, true, 46, 21, false, false],
    [640, 360, 81, true, 46, 21, true, false],
    [764, 430, 81, true, 46, 21, true, false],
    [569, 320, 61, true, 46, 21, false, true],
  ])("w=%i zoneH=%i bar=%i 横=%s：subtitleBottom>=底栏高",
    (w, zoneH, bar, landscape, topbarH, ib, slow, live) => {
      // Lu 定版字幕 overlay：入参无 zoneH/slowVisible，锚位恒 bar+6（A1）
      const g = playerGeometry({
        w, h: zoneH, landscape,
        insets: { top: 0, left: landscape ? 47 : 0, right: landscape ? 47 : 0, bottom: ib },
        isLive: live, bottomBarHeight: bar, topbarH,
        controlsVisible: true,
      }) as any;
      expect(g.chip).toBeUndefined();
      expect(g.subtitleBottom).toBe(bar + 6);
      expect(g.subtitleBottom).toBeGreaterThanOrEqual(bar);
      void slow;
    });

  it("字幕渲染序在底栏与中心钮之上（不被底栏盖）", async () => {
    useFake();
    const { utils } = await renderPlayer({ subtitleUrl: "https://subs.example.com/a.vtt" });
    await emit("statusChange", { status: "readyToPlay" });
    await emit("timeUpdate", { currentTime: 1, bufferedPosition: 5 });
    await flush();
    const nodes = walkAll(utils);
    const cueIdx = nodes.findIndex((n) => n.props?.children === "字幕标记文本");
    const barIdx = nodes.findIndex((n) => n.props?.testID === "player-bottom-bar");
    const pauseIdx = nodes.findIndex((n) => n.props?.accessibilityLabel === "暂停");
    expect(cueIdx).toBeGreaterThanOrEqual(0);
    expect(barIdx).toBeGreaterThanOrEqual(0);
    expect(cueIdx).toBeGreaterThan(barIdx);
    expect(cueIdx).toBeGreaterThan(pauseIdx);
  });
});

// ================= M新2：partial 禁导入导出清除 + 追剧不下空结论 =================
describe("M新2 DataPage partial 禁导入导出清除 + 单键失败追剧不下空结论", () => {
  it("任一键失败 partial：数据页导入/导出/清除/恢复出厂全禁用", async () => {
    await seedApp();
    failKey("luna-watch-history");
    const u = await render(<App />);
    await waitFor(() => expect(u.queryAllByText(/加载失败，点击重试/).length).toBeGreaterThanOrEqual(1), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("我的"));
    await flush();
    await fireEvent.press(u.getByLabelText("数据与配置"));
    await flush();
    for (const label of ["导入配置", "导出配置", "清除观看记录", "清除追剧", "清除搜索历史", "恢复出厂设置"]) {
      const btn = u.getByLabelText(label);
      expect(btn.props.accessibilityState?.disabled).toBe(true);
    }
  });

  it("追剧单键失败（历史正常）：不下「还没有追剧」空结论", async () => {
    await seedApp({ "luna-watchlist": ["cms-1"] });
    failKey("luna-watchlist");
    const u = await render(<App />);
    await waitFor(() => expect(u.queryAllByText(/加载失败，点击重试/).length).toBeGreaterThanOrEqual(1), { timeout: 6000 });
    await fireEvent.press(u.getByTestId("bottom-tab-watchlist"));
    await flush();
    expect(u.queryByText("还没有追剧")).toBeNull();
  });

  it("任一键失败 partial：Feedback 保存到下载/分享可用、清空日志禁用（新口径）", async () => {
    await seedApp();
    // 先造一条真实日志：清日志禁用须来自 partial 口径，非零条假禁用
    setFeedbackEnabled(true);
    logFeedback("操作 QA partial-feedback-marker");
    failKey("luna-watch-history");
    const u = await render(<App />);
    await waitFor(() => expect(u.queryAllByText(/加载失败，点击重试/).length).toBeGreaterThanOrEqual(1), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("我的"));
    await flush();
    await fireEvent.press(u.getByLabelText("帮助与反馈"));
    await flush();
    // 新口径：partial 期保存/分享解禁（诊断导出通道不关死），
    // 清空仍禁用（保留诊断证据）；三钮一次断言全报
    expect(Object.fromEntries(["保存到下载", "分享", "清空日志"].map((label) => [
      label, u.getByLabelText(label).props.accessibilityState?.disabled,
    ]))).toEqual({ "保存到下载": false, "分享": false, "清空日志": true });
  });

  it("全键正常：Feedback 导出/清空可用（守护，日志非零）", async () => {
    await seedApp();
    setFeedbackEnabled(true);
    logFeedback("操作 QA feedback-guard-marker");
    const u = await render(<App />);
    await waitFor(() => u.getByText("首页最新片"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("我的"));
    await flush();
    await fireEvent.press(u.getByLabelText("帮助与反馈"));
    await flush();
    expect(u.getByLabelText("保存到下载").props.accessibilityState?.disabled).not.toBe(true);
    expect(u.getByLabelText("分享").props.accessibilityState?.disabled).not.toBe(true);
    expect(u.getByLabelText("清空日志").props.accessibilityState?.disabled).not.toBe(true);
  });

  it("全键正常：数据页导入导出可用（守护）", async () => {
    await seedApp();
    const u = await render(<App />);
    await waitFor(() => u.getByText("首页最新片"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("我的"));
    await flush();
    await fireEvent.press(u.getByLabelText("数据与配置"));
    await flush();
    expect(u.getByLabelText("导入配置").props.accessibilityState?.disabled).not.toBe(true);
    expect(u.getByLabelText("导出配置").props.accessibilityState?.disabled).not.toBe(true);
  });
});

// ================= M新3/R2：骨架源卡同高（删慢态行后） =================
// Lu 定版取代状态行同高基线：源卡样式两态一致 + 无慢态行零空槽。
describe("M新3/R2 骨架源卡与 Player 同高、无慢态行", () => {
  beforeEach(() => { useFake(); });
  const cardStyleOf = (utils: any) => {
    // 源名顶栏+下方源卡各一处，取下方源卡那处（树后段）
    const name = utils.getAllByText("源A").at(-1);
    const card = ancestors(name).map((n) => flat(n.props?.style))
      .find((st) => st.borderRadius === 14 && typeof st.marginTop === "number");
    return card;
  };

  it("骨架源卡 gap/内衬/边距与 Player 一致且均无慢态行", async () => {
    const { utils } = await renderPlayer();
    const player = cardStyleOf(utils);
    const skelUtils = await renderSkeleton();
    const skel = cardStyleOf(skelUtils);
    expect(player).toBeTruthy();
    expect(skel).toBeTruthy();
    expect(skel.gap ?? 0).toBe(player.gap ?? 0);
    expect(skel.paddingVertical).toBe(player.paddingVertical);
    expect(skel.paddingHorizontal).toBe(player.paddingHorizontal);
    expect(skel.marginTop).toBe(player.marginTop);
    expect(utils.queryByTestId("slow-status-row")).toBeNull();
    expect(skelUtils.queryByTestId("slow-status-row")).toBeNull();
  });

  it("直播零空槽：Player 非慢/慢态 + 骨架均无慢态行/源卡（守护口径）", async () => {
    const { utils } = await renderPlayer({ live: true });
    expect(utils.queryByTestId("slow-status-row")).toBeNull();
    await enterSlow();
    expect(utils.queryByTestId("slow-status-row")).toBeNull();
    expect(utils.queryByText("网络较慢，可尝试换源")).toBeNull();
    const skel = await renderSkeleton(
      { id: "live-cctv1", title: "CCTV-1 综合", category: "直播", episodes: 1 },
      { enabledCount: 0 },
    );
    expect(skel.queryByTestId("slow-status-row")).toBeNull();
    expect(skel.queryByText("源A")).toBeNull();
  });
});

// ================= M新4：probeHitOk 空位不复用 =================
describe("M新4 probeHitOk 目标集空位不复用", () => {
  const cur = { title: "家族计划", year: "2025", episodes: 3 };
  const hit = (urls: any[], extra: any = {}) => ({
    title: "家族计划", year: "2025", episodes: urls.length, episodeUrls: urls, ...extra,
  });

  it("目标集空串空位：集数计数达标也不复用", () => {
    expect(probeHitOk(cur, hit(["https://a.com/1.m3u8", "", "https://a.com/3.m3u8"]), 2)).toBe(false);
  });
  it("目标集纯空白空位：不复用", () => {
    expect(probeHitOk(cur, hit(["https://a.com/1.m3u8", "   ", "https://a.com/3.m3u8"]), 2)).toBe(false);
  });
  it("首集空位（详情换源无目标集）：不复用", () => {
    expect(probeHitOk(cur, hit(["", "https://a.com/2.m3u8"]))).toBe(false);
  });
  it("目标集有地址：复用（守护）", () => {
    expect(probeHitOk(cur, hit(["https://a.com/1.m3u8", "https://a.com/2.m3u8"]), 2)).toBe(true);
  });
  it("无 episodeUrls 仅集数证据达标：复用（守护）", () => {
    expect(probeHitOk(cur, { title: "家族计划", year: "2025", episodes: 3 }, 2)).toBe(true);
  });
});

// ================= M新5：探活排队不吃流层预算 =================
describe("M新5 探活排队不吃流层预算", () => {
  it("第5源排队7秒后拿到槽：CMS+流层预算自拿到槽起算，流层2秒仍 ok", async () => {
    useFake();
    const sources = Array.from({ length: 5 }, (_, i) => ({
      id: `s${i + 1}`, name: `源${i + 1}`, api: `https://s${i + 1}.example.com/api`, enabled: true,
    }));
    (globalThis as any).fetch = jest.fn(async (url: string): Promise<any> => {
      const u = unwrapProxyUrl(url);
      if (u.includes("ac=videolist")) {
        if (u.includes("s5.example.com")) {
          return res({ list: [{ vod_id: 1, vod_name: "排队片", vod_year: 2024, vod_play_url: "第1集$https://cdn.example.com/1.m3u8" }] });
        }
        // 前 4 源占满并发槽 7 秒后落 notfound 释放
        await new Promise((r) => setTimeout(r, 7000));
        return res({ list: [] });
      }
      if (u.includes("cdn.example.com/1.m3u8")) {
        await new Promise((r) => setTimeout(r, 2000));
        return res("#EXTM3U\n#EXTINF:10,\nseg.ts\n");
      }
      return res("seg");
    });
    let api: any = null;
    function ProbeHarness() {
      const a = useSourceProbes(sources as any, true, false);
      useEffect(() => { api = a; });
      return <Text>{JSON.stringify(a.probes)}</Text>;
    }
    await render(<ProbeHarness />);
    await act(async () => { api.probe("排队片"); });
    await flush();
    await advance(7000);
    await advance(2500);
    expect(api.probes.s5?.status).toBe("ok");
  });
});

// ================= L新1：播报单通道 =================
describe("L新1 播报单通道", () => {
  beforeEach(() => { useFake(); });

  it("慢态+缓冲：liveRegion 恰 1 个", async () => {
    const { utils } = await renderPlayer();
    await enterSlow();
    expect(liveRegionCount(utils)).toBe(1);
  });

  it("失败态：liveRegion 恰 1 个（失败标题与 announce 不双通道）", async () => {
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await fireEvent.press(utils.getByLabelText("暂停"));
    await emit("statusChange", { status: "error" });
    await flush();
    expect(utils.queryAllByText("播放失败").length).toBeGreaterThanOrEqual(1);
    expect(liveRegionCount(utils)).toBe(1);
  });
});

// ================= L新2/R3-R5：删 chip 后字幕 inset/单源慢态 =================
// Lu 定版取代 chip inset/降级间距基线：字幕左右 16+insets、
// 单源横屏慢态无可见慢因只转圈播报。
describe("L新2/R3-R5 字幕 inset 安全区/单源慢态无渲染", () => {
  beforeEach(() => { useFake(); });

  it("几何无 chip：字幕左右=16+insets、bottom=bar+6（A1，不侵中心/底栏）", () => {
    const g = playerGeometry({
      w: 569, h: 320, landscape: true,
      insets: { top: 0, left: 47, right: 47, bottom: 21 },
      bottomBarHeight: 81, topbarH: 46, controlsVisible: true,
    }) as any;
    expect(g.chip).toBeUndefined();
    expect(g.subtitleLeft).toBe(16 + 47);
    expect(g.subtitleRight).toBe(16 + 47);
    expect(g.subtitleBottom).toBe(87);
  });

  it("字幕 overlay right 用 insets.right（非对称刘海不偏）", async () => {
    setWindow(764, 430);
    Object.assign(mockInsets, { left: 47, right: 0, bottom: 21 });
    const { utils } = await renderPlayer({ subtitleUrl: "https://subs.example.com/a.vtt" });
    await enterLandscape(utils);
    await fireEvent(utils.getByTestId("player-bottom-bar"), "layout",
      { nativeEvent: { layout: { width: 764, height: 93, x: 0, y: 337 } } });
    await emit("statusChange", { status: "readyToPlay" });
    await emit("timeUpdate", { currentTime: 1, bufferedPosition: 5 });
    await flush();
    const cue = utils.getByText("字幕标记文本");
    const overlay = ancestors(cue).map((n) => flat(n.props?.style))
      .find((st) => typeof st.bottom === "number" && typeof st.left === "number");
    expect(overlay).toBeTruthy();
    expect(overlay.left).toBe(16 + 47);
    expect(overlay.right).toBe(16 + 0);
    expect(overlay.bottom).toBe(87);
  });

  it("横屏矮屏单源慢态：无可见慢因/chip，只播报（不造假切换钮）", async () => {
    setWindow(569, 320);
    Object.assign(mockInsets, { left: 47, right: 47, bottom: 21 });
    const { utils } = await renderPlayer({ sources: [SOURCES[0]] });
    await enterLandscape(utils);
    await fireEvent(utils.getByTestId("player-bottom-bar"), "layout",
      { nativeEvent: { layout: { width: 569, height: 93, x: 0, y: 227 } } });
    await enterSlow();
    expect(utils.queryByText("网络较慢，可尝试换源")).toBeNull();
    expect(utils.queryByTestId("slow-status-row")).toBeNull();
    expect(utils.queryAllByText("切换资源")).toHaveLength(0);
    expect(liveRegionCount(utils)).toBe(1);
  });
});

// ================= L新3：直播预留含标题 44 =================
describe("L新3 直播预留含标题44", () => {
  it("直播 pending 区预留 minHeight>=210（18+44+10+54+84）", async () => {
    await seedApp({
      "luna-live-sources": [{ id: "live1", name: "直播源", m3u: "https://live.example.com/list.m3u", enabled: true }],
    });
    let resolveLive: (v: any) => void = () => {};
    appRule = (u) => {
      if (u.includes("list.m3u")) return new Promise((r) => { resolveLive = r; });
      return cmsOk(u);
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("正在直播"), { timeout: 6000 });
    await flush();
    const title = u.getByText("正在直播");
    const reserved = [title, ...ancestors(title)]
      .map((n) => flat(n.props?.style).minHeight)
      .find((v) => typeof v === "number");
    expect(reserved).toBeGreaterThanOrEqual(210);
    await act(async () => {
      resolveLive(res("#EXTM3U\n#EXTINF:-1 group-title=\"央视\",CCTV-1\nhttps://live.example.com/cctv1.m3u8\n"));
    });
    await flush();
  });
});

// ================= L新4：字幕不双缩放 =================
describe("L新4 字幕不双缩放", () => {
  it("fontScale=2：字幕有效字号 <=15*1.3（只缩放一次）", async () => {
    useFake();
    setWindow(390, 844, 2);
    const { utils } = await renderPlayer({ subtitleUrl: "https://subs.example.com/a.vtt" });
    await emit("statusChange", { status: "readyToPlay" });
    await emit("timeUpdate", { currentTime: 1, bufferedPosition: 5 });
    await flush();
    const cue = utils.getByText("字幕标记文本");
    const fontSize = flat(cue.props?.style).fontSize;
    const multiplier = cue.props.maxFontSizeMultiplier ?? 1;
    const effective = fontSize * Math.min(2, multiplier);
    expect(effective).toBeLessThanOrEqual(15 * 1.3 + 0.01);
  });
});

// ================= L新5：单块超限真断 + decoder flush =================
describe("L新5 单块超限真断 + decoder flush", () => {
  const RealDecoder = (globalThis as any).TextDecoder;
  afterEach(() => { (globalThis as any).TextDecoder = RealDecoder; });

  it("单块 >1MB：cancel+abort 真断且不整块喂 decoder", async () => {
    const decodeInputs: number[] = [];
    class SpyDecoder extends RealDecoder {
      decode(input?: any, opts?: any) {
        if (input) decodeInputs.push(input.byteLength ?? input.length ?? 0);
        return super.decode(input, opts);
      }
    }
    (globalThis as any).TextDecoder = SpyDecoder;
    const cancel = jest.fn(async () => {});
    let sent = false;
    const reader = {
      read: async () => {
        if (sent) return { done: true };
        sent = true;
        return { done: false, value: new Uint8Array(1024 * 1024 + 1).fill(65) };
      },
      cancel,
    };
    let signal: any = null;
    (globalThis as any).fetch = jest.fn(async (_url: string, init?: any) => {
      signal = init?.signal;
      return { ok: true, status: 200, body: { getReader: () => reader }, text: async () => "" };
    });
    const alive = await checkStreamAlive("https://cdn.example.com/big.m3u8", 6000);
    expect(alive).toBe(false);
    expect(cancel).toHaveBeenCalled();
    expect(signal?.aborted).toBe(true);
    expect(Math.max(0, ...decodeInputs)).toBeLessThanOrEqual(1024 * 1024);
  });

  it("reader 读完 decoder flush（尾部多字节不丢）", async () => {
    let flushes = 0;
    class SpyDecoder extends RealDecoder {
      decode(input?: any, opts?: any) {
        if (!input) flushes += 1;
        return super.decode(input, opts);
      }
    }
    (globalThis as any).TextDecoder = SpyDecoder;
    const enc = new TextEncoder();
    const chunks = [enc.encode("#EXTM3U\n#EXTINF:10,\nseg"), enc.encode(".ts\n")];
    let i = 0;
    const reader = {
      read: async () => (i < chunks.length ? { done: false, value: chunks[i++] } : { done: true }),
      cancel: jest.fn(async () => {}),
    };
    (globalThis as any).fetch = jest.fn(async (url: string): Promise<any> => {
      if (String(url).includes(".m3u8")) {
        return { ok: true, status: 200, body: { getReader: () => reader }, text: async () => "" };
      }
      return { ok: true, status: 200, text: async () => "seg" };
    });
    const alive = await checkStreamAlive("https://cdn.example.com/a.m3u8", 6000);
    expect(alive).toBe(true);
    expect(flushes).toBeGreaterThanOrEqual(1);
  });
});

// ================= L新6：shimmer 覆盖层暂停 =================
describe("L新6 shimmer 覆盖层暂停", () => {
  it("通知抽屉覆盖首页骨架：shimmer loop stop", async () => {
    await seedApp();
    let resolveLatest: (v: any) => void = () => {};
    appRule = (u) => {
      if (u.includes("search_subjects")) return cmsOk(u);
      return new Promise((r) => { resolveLatest = r; });
    };
    const stop = jest.fn();
    const loopSpy = jest.spyOn(Animated, "loop")
      .mockImplementation((() => ({ start: jest.fn(), stop, reset: jest.fn() })) as any);
    try {
      const u = await render(<App />);
      await waitFor(
        () => expect(u.queryAllByTestId(/home-skeleton/, { includeHiddenElements: true }).length)
          .toBeGreaterThanOrEqual(1),
        { timeout: 6000 },
      );
      await flush(20);
      stop.mockClear();
      await fireEvent.press(u.getByLabelText("提醒"));
      await flush();
      expect(stop).toHaveBeenCalled();
      await act(async () => { resolveLatest(cmsOk("https://s1.example.com/api/?ac=videolist")); });
      await flush();
    } finally {
      loopSpy.mockRestore();
    }
  });
});

// ================= L新7：partial 重试行不重复 =================
describe("L新7 partial 重试行不重复", () => {
  it("历史单键失败：首页重试行恰 1 行", async () => {
    await seedApp();
    failKey("luna-watch-history");
    const u = await render(<App />);
    await waitFor(() => expect(u.queryAllByText(/加载失败，点击重试/).length).toBeGreaterThanOrEqual(1), { timeout: 6000 });
    await flush();
    expect(u.queryAllByText("加载失败，点击重试")).toHaveLength(1);
  });

  it("源单键失败：首页重试行恰 1 行", async () => {
    await seedApp();
    failKey("luna-video-sources");
    const u = await render(<App />);
    await waitFor(() => expect(u.queryAllByText(/加载失败，点击重试/).length).toBeGreaterThanOrEqual(1), { timeout: 6000 });
    await flush();
    expect(u.queryAllByText("加载失败，点击重试")).toHaveLength(1);
  });
});

// ================= L新8：过期注释清理静态断言 =================
describe("L新8 过期注释清理静态断言", () => {
  it("App 无三按钮/switch-manual 2秒截止旧口径注释", () => {
    const src = readSrc("App.tsx");
    expect(src).not.toMatch(/三按钮/);
    expect(src).not.toMatch(/switch\/manual\/auto-switch 2 秒|manual-source 模式，立即进骨架、2 秒截止/);
  });

  it("直播预留注释与标题44口径一致（无标题46）", () => {
    const src = readSrc("App.tsx");
    expect(src).not.toMatch(/直播区预留：标题46/);
  });

  it("字幕注释与 geo 不入底栏口径一致（无旧上移/回底部默认描述）", () => {
    const src = readSrc("src/Player.tsx");
    expect(src).not.toMatch(/控制栏可见时上移到控制行上方，控制栏隐藏时回到底部默认位置/);
  });
});
