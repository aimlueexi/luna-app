// QA 用例先行（2026-12-26 删底栏暂停 + 最新上映骨架占位，变更单
// ~/workspace/ops-system/changes/20261226-delete-bottom-pause.md v2，
// 只改测试不改业务代码）。
// 架构师契约（Developer 按此实现）：
// A) Player：删底栏暂停 Pressable，全屏「暂停/播放」标签恰 1 个（中心
//    唯一）。中心主钮可见=!locked&&!error&&!endedNext&&
//    (controlsVisible||isLoading)；rawLoading=buffering||!hasFrame；
//    intentPlaying=isPlaying||(rawLoading&&!userPaused&&!ended&&!error)；
//    isLoading=intentPlaying&&rawLoading&&!locked&&!error；
//    ±10 可见=中心可见&&!isLive&&!rawLoading；图标/label 按
//    intentPlaying；转圈绕中心主钮外圈且 pointerEvents=none（自身或
//    直接父层），缓冲层在主钮下方（树序在主钮之后；M1 竖屏慢态
//    pill 只留换源钮、无缓冲/网络较慢文字，见 P15）；
//    togglePlay 按意图切换（缓冲停顿 isPlaying=false 时点击仍是暂停：
//    player.pause 恰 1 次、userPaused 置位挂起自动切源）；暂停大指示
//    加 userPaused 门控，与中心钮不重复；换 attempt 不继承 userPaused。
// B) App 整页骨架（架构师派生状态）：testID 每卡
//    home-skeleton-continue/latest/douban。继续观看本地 ready 后真卡/
//    隐藏无常规骨架，仅水合超时 3 秒未知期 1 大卡骨架；最新
//    idle/loading 0 条→12 骨架，1-11 真卡+尾骨架补 12
//    （latestToppingUp），终局 ok/fail 骨架清；豆瓣 recommendOn 且
//    idle/loading 0 条→区头+chips+6 骨架，ok 整批替换，二败失败行，
//    关推荐无骨架，切标签保留旧卡；无源空态最高优先。最新骨架
//    112x168 radius14，不可点、无障碍不读；区头无「补齐中」文案、
//    无转圈无提示文案，顶栏+底部导航保留；迟到缓存不复活骨架，
//    缓存 5 条先行→7 骨架。
// C) 退步3-6（零退步）：见文件末 describe。
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Dimensions, StyleSheet } from "react-native";
import * as SafeArea from "react-native-safe-area-context";
import App from "../App";
import { setProxyBases } from "../src/data";
import {
  PlayerPage,
  __setBufferSwitchMsForTest,
  __setFirstFrameSwitchMsForTest,
  __setSlowBufferMsForTest,
} from "../src/Player";
import { tr, trf } from "../src/i18n";
import { clearFeedbackLogs, getFeedbackLogs, setFeedbackEnabled } from "../src/feedbackLog";
import { installFetch, jsonRes, makeFetchMock } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// ---- expo-video mock（同 buffer-timeout-switch）----
const mockListeners: Record<string, Array<(p: any) => void>> = {};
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
  seekBy: jest.fn((s: number) => {
    mockPlayer.currentTime += s;
  }),
  addListener: jest.fn((ev: string, cb: (p: any) => void) => {
    (mockListeners[ev] ||= []).push(cb);
    return { remove: jest.fn() };
  }),
};
const emit = async (ev: string, payload?: any) => {
  await act(async () => {
    (mockListeners[ev] || []).forEach((cb) => cb(payload));
  });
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

const FIRST_MS = 1000;
const MID_MS = 3000;
const useFakeTimers = () =>
  jest.useFakeTimers({
    doNotFake: [
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "setImmediate",
      "clearImmediate",
      "queueMicrotask",
      "nextTick",
      "performance",
      "hrtime",
    ] as any,
  });
const flushMicrotasks = async (rounds = 10) => {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};
const advance = async (ms: number) => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
  await flushMicrotasks();
};
// unknown 只读骨架壳定格：每键超时 2.5s < 品牌门 3s，真实/假
// 时钟推进都会先落 partial、骨架被 FailureRow 取代；捕获品牌门
// armClock(3000) 回调单独触发，定格 phase=unknown 骨架壳验几何
const captureBootGate = () => {
  const timers: Array<{ cb: any; ms: number }> = [];
  const fakeSetTimeout = globalThis.setTimeout;
  (globalThis as any).setTimeout = (cb: any, ms: number, ...args: any[]) => {
    timers.push({ cb, ms });
    return (fakeSetTimeout as any)(cb, ms, ...args);
  };
  return {
    fire: async () => {
      (globalThis as any).setTimeout = fakeSetTimeout;
      const boots = timers.filter((t) => t.ms === 3000);
      expect(boots.length).toBeGreaterThanOrEqual(1);
      // 3000 定时器含方向超时与品牌门，一并触发（方向回调无害）
      await act(async () => { boots.forEach((t) => t.cb()); });
    },
  };
};

// ---- 树遍历工具（图标/转圈/树序）----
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
const iconCount = (utils: any, name: string) =>
  walkAll(utils).filter((n) => n.props?.name === name).length;
const spinners = (utils: any) =>
  walkAll(utils).filter(
    (n) => (typeof n.type === "string" ? n.type : n.type?.name) === "ActivityIndicator",
  );
const buttonIcon = (utils: any, label: string): string | undefined => {
  const btn = walkAll(utils).find((n) => n.props?.accessibilityLabel === label);
  if (!btn) return undefined;
  const sub: any[] = [];
  const walk = (n: any) => {
    if (!n || typeof n !== "object") return;
    sub.push(n);
    (n.children || []).forEach(walk);
  };
  walk(btn);
  return sub.find((n) => typeof n.props?.name === "string")?.props?.name;
};
const treeIndex = (utils: any, pred: (n: any) => boolean) => walkAll(utils).findIndex(pred);
const gestureZone = (utils: any) =>
  walkAll(utils).find(
    (n) => n.props?.onResponderGrant && n.props?.onResponderMove && !n.props?.accessibilityLabel,
  );
const tap = async (utils: any, x = 280) => {
  const zone = gestureZone(utils);
  const ts = Date.now();
  const ev = (type: string) => ({
    nativeEvent: {
      locationX: x,
      locationY: 200,
      pageX: x,
      pageY: 200,
      timestamp: ts,
      touches: [{ identifier: 0, locationX: x, locationY: 200, pageX: x, pageY: 200 }],
      changedTouches: [{ identifier: 0, locationX: x, locationY: 200, pageX: x, pageY: 200 }],
    },
    touchHistory: {
      touchBank: [
        {
          touchActive: type !== "responderRelease",
          startPageX: x,
          startPageY: 200,
          currentPageX: x,
          currentPageY: 200,
          startTimeStamp: ts,
          currentTimeStamp: ts,
        },
      ],
      numberActiveTouches: type === "responderRelease" ? 0 : 1,
      indexOfSingleActiveTouch: 0,
      mostRecentTimeStamp: ts,
    },
  });
  await fireEvent(zone, "responderGrant", ev("responderGrant"));
  await fireEvent(zone, "responderRelease", ev("responderRelease"));
  await advance(400); // 单击显隐 350ms 落定
};

// ---- PlayerPage 组件级渲染（同 buffer-timeout harness）----
const SOURCES = [
  { id: "s1", name: "源A", api: "https://cms-a.example.com/api", enabled: true, isDefault: true },
  { id: "s2", name: "源B", api: "https://cms-b.example.com/api", enabled: true },
];
const itemFor = (src: "A" | "B") => ({
  id: "cms-601",
  cmsId: "601",
  title: "播放测试剧",
  poster: "",
  category: "电视剧",
  year: "2024",
  episodes: 3,
  cmsSourceApi: src === "A" ? SOURCES[0].api : SOURCES[1].api,
  cmsSourceName: `源${src}`,
  episodeUrls: [1, 2, 3].map((n) => `https://${src.toLowerCase()}.com/${n}.m3u8`),
});
const LIVE_ITEM: any = {
  id: "live-cctv1",
  title: "CCTV-1 综合",
  poster: "",
  category: "直播",
  episodes: 1,
  episodeUrls: ["https://live.example.com/cctv1.m3u8"],
};
type Opts = { source?: "A" | "B"; ep?: number; live?: boolean; probes?: any; sources?: any[] };
const renderPlayer = async (opts: Opts = {}) => {
  const cur: Required<Opts> = {
    source: "A",
    ep: 1,
    live: false,
    probes: { s2: { status: "ok", ms: 10 } },
    ...opts,
  } as Required<Opts>;
  const onAutoSwitch: any = jest.fn();
  const probe: any = jest.fn();
  const build = () => (
    <PlayerPage
      {...({
        item: cur.live ? LIVE_ITEM : itemFor(cur.source),
        launchTick: 0,
        selectedEpisode: cur.ep,
        setSelectedEpisode: (n: number) => {
          cur.ep = n;
        },
        lang: "zh-CN",
        t: (k: string) => tr("zh-CN" as any, k),
        tf: (k: string, v: any) => trf("zh-CN" as any, k, v),
        prefs: { autoPlay: false, loopSingle: false, quality: "AUTO", speed: 1, subtitles: false, subtitleUrl: "" },
        setQuality: () => {},
        setSpeed: () => {},
        setAspect: () => {},
        videoSources: cur.sources ?? SOURCES,
        adultFilter: true,
        hideAdultSource: false,
        probes: cur.probes,
        probe,
        resumePosition: 0,
        related: [],
        onClose: () => {},
        onSwitchSource: () => {},
        onAutoSwitch,
        onProgress: () => {},
        onEndedMark: () => {},
        onEpisodePlayed: () => {},
        onOpenRelated: () => {},
        onGestureHintShown: () => {},
        showToast: () => {},
      } as any)}
    />
  );
  const utils: any = await render(build());
  await flushMicrotasks();
  const rerenderWith = async (patch: Opts) => {
    Object.assign(cur, patch);
    await utils.rerender(build());
    await flushMicrotasks();
  };
  return { utils, onAutoSwitch, rerenderWith, probe };
};
const bottom = (utils: any) => within(utils.getByTestId("player-bottom-bar"));
const expectBottomNoPausePlay = (utils: any) => {
  expect(bottom(utils).queryByLabelText("暂停")).toBeNull();
  expect(bottom(utils).queryByLabelText("播放")).toBeNull();
};

const mockInsets = (SafeArea as any).useSafeAreaInsets() as any;
beforeEach(async () => {
  Dimensions.set({
    window: { width: 390, height: 844, scale: 2, fontScale: 1 },
    screen: { width: 390, height: 844, scale: 2, fontScale: 1 },
  } as any);
  Object.assign(mockInsets, { top: 0, left: 0, bottom: 0, right: 0 });
  Object.keys(mockListeners).forEach((k) => delete mockListeners[k]);
  mockPlayer.currentTime = 0;
  mockPlayer.duration = 100;
  mockPlayer.replace.mockClear();
  mockPlayer.play.mockClear();
  mockPlayer.pause.mockClear();
  setFeedbackEnabled(true);
  await clearFeedbackLogs();
});
afterEach(async () => {
  await act(async () => {
    cleanup();
  });
  jest.clearAllTimers();
  jest.useRealTimers();
  __setFirstFrameSwitchMsForTest(8000);
  __setBufferSwitchMsForTest(15000);
  __setSlowBufferMsForTest(8000);
  setFeedbackEnabled(false);
});

describe("删底栏暂停：中心三钮与缓冲期暂停（修前红）", () => {
  beforeEach(() => {
    useFakeTimers();
    __setFirstFrameSwitchMsForTest(FIRST_MS);
    __setBufferSwitchMsForTest(MID_MS);
  });

  it("P1 底栏无暂停、中心三钮齐全、暂停标签全屏恰1，其余底栏控件保留", async () => {
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await flushMicrotasks();
    utils.getByLabelText("后退10秒");
    utils.getByLabelText("前进10秒");
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
    expect(utils.queryAllByLabelText("播放")).toHaveLength(0);
    expectBottomNoPausePlay(utils);
    // 第二批底栏五项平铺：选集/资源/倍速/字幕/全屏；假控件全删
    for (const label of ["选集", "资源", "倍速", "字幕", "全屏", "播放进度"]) {
      bottom(utils).getByLabelText(label);
    }
    for (const label of ["上一集", "下一集", "画质", "音量", "锁定", "投屏", "画中画"]) {
      expect(utils.queryByLabelText(label)).toBeNull();
    }
    utils.getByLabelText("更多"); // 投屏/比例/锁屏/PiP 入口在更多抽屉
    expect(spinners(utils)).toHaveLength(0);
  });

  it("P2 正常暂停态中心三钮保留：播放标签恰1、±10在、无转圈，恢复播放", async () => {
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    // 挂载自动播放已调 play：清计数后只数用户点按（漏清会把恢复播放数成2）
    mockPlayer.play.mockClear();
    mockPlayer.pause.mockClear();
    await fireEvent.press(utils.getByLabelText("暂停"));
    expect(mockPlayer.pause).toHaveBeenCalledTimes(1);
    expect(utils.getAllByLabelText("播放")).toHaveLength(1);
    expect(buttonIcon(utils, "播放")).toBe("play");
    utils.getByLabelText("后退10秒");
    utils.getByLabelText("前进10秒");
    expectBottomNoPausePlay(utils);
    expect(spinners(utils)).toHaveLength(0);
    await fireEvent.press(utils.getByLabelText("播放"));
    expect(mockPlayer.play).toHaveBeenCalledTimes(1);
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
  });

  it("P3 缓冲停顿态图标/标签为暂停，点击pause恰1次且userPaused挂起切源，恢复后转圈回", async () => {
    const { utils, onAutoSwitch } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" }); // 出画面
    await emit("statusChange", { status: "loading" }); // 中途缓冲
    await emit("playingChange", { isPlaying: false }); // 停顿：isPlaying=false
    await flushMicrotasks();
    // 意图仍是播放：标签/图标暂停、±10 常显（第二批）、转圈独立
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
    expect(utils.queryAllByLabelText("播放")).toHaveLength(0);
    expect(buttonIcon(utils, "暂停")).toBe("pause");
    utils.getByLabelText("后退10秒");
    utils.getByLabelText("前进10秒");
    // 新口径：可见缓冲文字删除，只转圈+B6隐藏播报「正在缓冲」
    expect(utils.queryByText("正在缓冲…")).toBeNull();
    const announce = utils.queryAllByText("正在缓冲");
    expect(announce).toHaveLength(1);
    expect(announce[0].props.accessibilityLiveRegion).toBe("polite");
    const spin = spinners(utils);
    expect(spin.length).toBeGreaterThanOrEqual(1);
    expect(
      spin.some(
        (n: any) => n.props?.pointerEvents === "none" || n.parent?.props?.pointerEvents === "none",
      ),
    ).toBe(true);
    expectBottomNoPausePlay(utils);
    mockPlayer.pause.mockClear();
    mockPlayer.play.mockClear();
    await fireEvent.press(utils.getByLabelText("暂停"));
    expect(mockPlayer.pause).toHaveBeenCalledTimes(1); // 按意图暂停，不是误触 play
    expect(mockPlayer.play).not.toHaveBeenCalled();
    // 加载期暂停后播放钮无转圈/无缓冲文字
    expect(utils.getAllByLabelText("播放")).toHaveLength(1);
    expect(spinners(utils)).toHaveLength(0);
    expect(utils.queryByText("正在缓冲…")).toBeNull();
    // userPaused 挂起中途缓冲切源：越过阈值不切
    await advance(MID_MS * 2);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    // 恢复：play 恰1次，回到缓冲暂停态+转圈
    await fireEvent.press(utils.getByLabelText("播放"));
    expect(mockPlayer.play).toHaveBeenCalledTimes(1);
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
    expect(spinners(utils).length).toBeGreaterThanOrEqual(1);
  });

  it("P4 首帧前（未emit loading）中心暂停可点，暂停后无转圈且挂起起播切源", async () => {
    const { utils, onAutoSwitch } = await renderPlayer();
    // 无任何事件：hasFrame=false、buffering=false，仍属 rawLoading
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
    expect(buttonIcon(utils, "暂停")).toBe("pause");
    utils.getByLabelText("后退10秒"); // ±10 首帧前常显（第二批）
    utils.getByLabelText("前进10秒");
    expect(spinners(utils).length).toBeGreaterThanOrEqual(1);
    expectBottomNoPausePlay(utils);
    await fireEvent.press(utils.getByLabelText("暂停"));
    expect(mockPlayer.pause).toHaveBeenCalledTimes(1);
    expect(utils.getAllByLabelText("播放")).toHaveLength(1);
    expect(spinners(utils)).toHaveLength(0);
    await advance(FIRST_MS * 3);
    expect(onAutoSwitch).not.toHaveBeenCalled();
  });

  it("P5 控制层隐藏时缓冲中心主钮仍在且可点暂停", async () => {
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await emit("statusChange", { status: "loading" });
    await emit("playingChange", { isPlaying: false });
    await tap(utils); // 单击隐藏控制层
    expect(utils.queryByTestId("player-bottom-bar")).toBeNull(); // 控制层确已隐藏
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1); // 中心仍在
    utils.getByLabelText("前进10秒"); // 缓冲期中心三钮常显
    expect(spinners(utils).length).toBeGreaterThanOrEqual(1);
    await fireEvent.press(utils.getByLabelText("暂停"));
    expect(mockPlayer.pause).toHaveBeenCalledTimes(1);
    expect(utils.getAllByLabelText("播放")).toHaveLength(1);
    expect(spinners(utils)).toHaveLength(0);
  });

  it("P6 控制层隐藏且正常播放（非加载）中心同隐，单击唤回三钮", async () => {
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await tap(utils);
    expect(utils.queryByTestId("player-bottom-bar")).toBeNull();
    expect(utils.queryAllByLabelText("暂停")).toHaveLength(0);
    expect(utils.queryAllByLabelText("播放")).toHaveLength(0);
    expect(utils.queryByLabelText("前进10秒")).toBeNull();
    await tap(utils);
    utils.getByTestId("player-bottom-bar");
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
    utils.getByLabelText("前进10秒");
  });

  it("P7 锁屏时缓冲中心主钮/转圈隐藏，双击解锁恢复", async () => {
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await emit("statusChange", { status: "loading" });
    await emit("playingChange", { isPlaying: false });
    await fireEvent.press(utils.getByLabelText("更多"));
    await flushMicrotasks();
    await fireEvent.press(utils.getByLabelText("锁定"));
    await flushMicrotasks();
    expect(utils.queryAllByLabelText("暂停")).toHaveLength(0);
    expect(utils.queryAllByLabelText("播放")).toHaveLength(0);
    expect(utils.queryByLabelText("前进10秒")).toBeNull();
    expect(utils.queryByTestId("player-bottom-bar")).toBeNull();
    expect(spinners(utils)).toHaveLength(0);
    await tap(utils);
    await tap(utils); // 双击解锁
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
    expect(spinners(utils).length).toBeGreaterThanOrEqual(1);
  });

  it("P8 失败态缓冲中心主钮/转圈隐藏，只留失败页", async () => {
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await emit("statusChange", { status: "loading" });
    await emit("playingChange", { isPlaying: false });
    await emit("statusChange", { status: "error" });
    await flushMicrotasks();
    utils.getByText("播放失败");
    expect(utils.queryAllByLabelText("暂停")).toHaveLength(0);
    expect(utils.queryAllByLabelText("播放")).toHaveLength(0);
    expect(utils.queryByLabelText("后退10秒")).toBeNull();
    expect(utils.queryByLabelText("前进10秒")).toBeNull();
    expect(spinners(utils)).toHaveLength(0);
  });

  it("P9 直播隐藏±10：正常态与缓冲停顿态中心暂停保留唯一、可点", async () => {
    const { utils } = await renderPlayer({ live: true });
    await emit("statusChange", { status: "readyToPlay" });
    await flushMicrotasks();
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
    expect(utils.queryByLabelText("后退10秒")).toBeNull();
    expect(utils.queryByLabelText("前进10秒")).toBeNull();
    expect(utils.queryByLabelText("播放进度")).toBeNull();
    expectBottomNoPausePlay(utils);
    await emit("statusChange", { status: "loading" });
    await emit("playingChange", { isPlaying: false });
    await flushMicrotasks();
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
    expect(utils.queryByLabelText("前进10秒")).toBeNull();
    await fireEvent.press(utils.getByLabelText("暂停"));
    expect(mockPlayer.pause).toHaveBeenCalledTimes(1);
    expect(utils.getAllByLabelText("播放")).toHaveLength(1);
    expect(spinners(utils)).toHaveLength(0);
  });

  it("P10 暂停指示不重复：缓冲隐藏态无play图标；userPaused隐藏态指示恰1且无播放标签", async () => {
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await emit("statusChange", { status: "loading" });
    await emit("playingChange", { isPlaying: false });
    await tap(utils); // 控制层隐藏，中心暂停（isLoading）仍在
    expect(utils.queryByTestId("player-bottom-bar")).toBeNull();
    expect(iconCount(utils, "pause")).toBe(1);
    expect(iconCount(utils, "play")).toBe(0); // 大播放指示不得与中心钮同屏重复
    // 用户暂停后隐藏控制层：只剩大播放指示（无标签），中心钮不出现
    await fireEvent.press(utils.getByLabelText("暂停"));
    await tap(utils);
    expect(utils.queryByTestId("player-bottom-bar")).toBeNull();
    expect(utils.queryAllByLabelText("播放")).toHaveLength(0);
    expect(utils.queryAllByLabelText("暂停")).toHaveLength(0);
    expect(iconCount(utils, "play")).toBe(1);
    expect(iconCount(utils, "pause")).toBe(0);
    // 唤回控制层：中心播放钮承担，指示消失，play 图标仍恰1
    await tap(utils);
    expect(utils.getAllByLabelText("播放")).toHaveLength(1);
    expect(iconCount(utils, "play")).toBe(1);
  });

  it("P11 缓冲期连点toggle：暂停/播放/暂停各按意图，次数与终态正确", async () => {
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await emit("statusChange", { status: "loading" });
    await emit("playingChange", { isPlaying: false });
    // 挂载自动播放已调 play：清计数后只数连点 toggle（漏清 play 会数成2）
    mockPlayer.play.mockClear();
    mockPlayer.pause.mockClear();
    await fireEvent.press(utils.getByLabelText("暂停"));
    await fireEvent.press(utils.getByLabelText("播放"));
    await fireEvent.press(utils.getByLabelText("暂停"));
    expect(mockPlayer.pause).toHaveBeenCalledTimes(2);
    expect(mockPlayer.play).toHaveBeenCalledTimes(1);
    expect(utils.getAllByLabelText("播放")).toHaveLength(1);
    expect(spinners(utils)).toHaveLength(0);
  });

  it("P12 换attempt切集不继承userPaused：新集首帧前暂停态且起播计时照常切源", async () => {
    const { utils, onAutoSwitch, rerenderWith } = await renderPlayer();
    await fireEvent.press(utils.getByLabelText("暂停")); // 首帧前用户暂停
    expect(utils.getAllByLabelText("播放")).toHaveLength(1);
    await rerenderWith({ ep: 2 });
    // 新 attempt：意图恢复播放（暂停标签）、转圈在、±10 常显
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
    expect(utils.queryAllByLabelText("播放")).toHaveLength(0);
    expect(spinners(utils).length).toBeGreaterThanOrEqual(1);
    utils.getByLabelText("前进10秒");
    await advance(FIRST_MS - 1);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await advance(1);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1); // 未被旧 userPaused 挂起
  });

  it("P13 换attempt切源不继承userPaused：新源首帧前暂停态且起播计时照常切源", async () => {
    const { utils, onAutoSwitch, rerenderWith } = await renderPlayer();
    await emit("statusChange", { status: "loading" });
    await emit("playingChange", { isPlaying: false });
    await fireEvent.press(utils.getByLabelText("暂停"));
    expect(utils.getAllByLabelText("播放")).toHaveLength(1);
    await rerenderWith({ source: "B" });
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
    expect(spinners(utils).length).toBeGreaterThanOrEqual(1);
    await advance(FIRST_MS);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });

  it("P14 播完endedNext：中心主钮/±10隐藏，无暂停播放标签", async () => {
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    mockPlayer.currentTime = 99;
    await emit("playToEnd", {});
    await flushMicrotasks();
    expect(utils.queryAllByLabelText("暂停")).toHaveLength(0);
    expect(utils.queryAllByLabelText("播放")).toHaveLength(0);
    expect(utils.queryByLabelText("后退10秒")).toBeNull();
    expect(utils.queryByLabelText("前进10秒")).toBeNull();
    expect(spinners(utils)).toHaveLength(0);
    expect(utils.getAllByText("下一集").length).toBeGreaterThan(0); // 下一集大钮在场
  });

  it("P15 删慢态（Lu 定版取代方案C）：无pill/无可见慢因、切换钮恒在，主钮仍可暂停", async () => {
    __setSlowBufferMsForTest(500);
    __setBufferSwitchMsForTest(15000);
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await emit("statusChange", { status: "loading" });
    await emit("playingChange", { isPlaying: false });
    await advance(600);
    expect(utils.queryByTestId("player-buffering")).toBeNull();
    expect(utils.queryByText("正在缓冲…")).toBeNull();
    // 等价守护：可见慢因零渲染、慢态行不存在；慢因只进隐藏播报，
    // 切换钮在下方源卡（树序在中心主钮之后）
    expect(utils.queryByText("网络较慢，可尝试换源")).toBeNull();
    expect(utils.queryByTestId("slow-status-row")).toBeNull();
    utils.getByText("网络较慢，可尝试换源。"); // 隐藏播报单通道
    const btnIdx = treeIndex(utils, (n) => n.props?.accessibilityLabel === "暂停");
    const switchIdx = treeIndex(utils, (n) => n.props?.children === "切换资源");
    expect(btnIdx).toBeGreaterThanOrEqual(0);
    expect(switchIdx).toBeGreaterThan(btnIdx);
    await fireEvent.press(utils.getByLabelText("暂停"));
    expect(mockPlayer.pause).toHaveBeenCalledTimes(1);
    // 暂停后仍无可见慢因；源卡切换钮恒在不因慢态/暂停卸载（UI9）
    expect(utils.queryByText("网络较慢，可尝试换源")).toBeNull();
    utils.getByText("切换资源");
  });

  it("P16 全屏（横屏）暂停/播放标签≤1且底栏无暂停，适应/填充在更多抽屉保留", async () => {
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await flushMicrotasks();
    try {
      await fireEvent.press(utils.getByLabelText("全屏"));
      await flushMicrotasks();
      utils.getByLabelText("退出全屏");
      expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
      expect(utils.queryAllByLabelText("播放")).toHaveLength(0);
      expectBottomNoPausePlay(utils);
      expect(utils.queryByLabelText(/适应|填充/)).toBeNull(); // 不常驻底栏/顶栏
      await fireEvent.press(utils.getByLabelText("更多"));
      await flushMicrotasks();
      expect(utils.getByTestId("player-more-drawer")).toBeTruthy();
      expect(utils.queryByLabelText(/适应|填充/)).toBeTruthy();
      utils.getByLabelText("投屏");
      utils.getByLabelText("锁定");
      await fireEvent.press(utils.getAllByLabelText("关闭").at(-1)!);
      utils.getByLabelText("前进10秒");
    } finally {
      const exit = utils.queryByLabelText("退出全屏");
      if (exit) {
        await fireEvent.press(exit);
        await flushMicrotasks();
      }
    }
  });
});

// ================= 最新上映骨架占位（App 层，真实时钟+门控 fetch）=================
const WAIT = { timeout: 10000 };
const origGetItem = AsyncStorage.getItem.bind(AsyncStorage);
const vods = (prefix: string, n: number, base = 100) =>
  Array.from({ length: n }, (_, i) => ({
    vod_id: base + i + 1,
    vod_name: `${prefix}${i + 1}`,
    vod_pic: "",
    type_name: "电视剧",
    vod_year: 2024,
    vod_play_url: "第1集$https://a.com/1.m3u8",
  }));
const CLASSES = [{ type_id: 2, type_name: "电视剧" }];
const FAST = { id: "s-fast", name: "快源", api: "https://fast.example.com/api", enabled: true, isDefault: true };
const SLOW = { id: "s-slow", name: "慢源", api: "https://slow.example.com/api", enabled: true };
const seedHome = async (sources: any[], opts: { recommendOn?: boolean; history?: any[] } = {}) => {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-video-sources", JSON.stringify(sources));
  await AsyncStorage.setItem(
    "luna-recommend-settings",
    JSON.stringify({ recommendOn: !!opts.recommendOn, adultFilter: true, hideAdultSource: false }),
  );
  if (opts.history) {
    await AsyncStorage.setItem("luna-watch-history", JSON.stringify(opts.history));
  }
  setProxyBases("", "");
};
const HIST = [
  {
    id: "cms-701",
    title: "继续片",
    poster: "https://img.example.com/p701.jpg",
    category: "电视剧",
    progress: 40,
    currentEpisode: 2,
    episodes: 3,
    watchedAt: Date.now(),
    timeLeft: "",
    cmsId: "701",
    cmsSourceApi: FAST.api,
    cmsSourceName: "快源",
  },
];
const skeletons = (utils: any) => utils.queryAllByTestId("home-skeleton-latest", { includeHiddenElements: true });
const realCards = (utils: any) => utils.queryAllByLabelText(/^(快片|慢片|缓存片)\d+$/);
// 第四批为你推荐行（home-recommend-section）会显分类热门补尾条目
// （如慢片10-12），最新上映行计数须排除推荐行子树，只锁最新行
const latestCards = (utils: any) => {
  const section = walkAll(utils).find((n) => n.props?.testID === "home-recommend-section");
  if (!section) return realCards(utils);
  const inRecommend = new Set<any>();
  const walk = (n: any) => {
    if (!n || typeof n !== "object") return;
    inRecommend.add(n);
    (n.children || []).forEach(walk);
  };
  walk(section);
  return walkAll(utils).filter(
    (n) => /^(快片|慢片|缓存片)\d+$/.test(String(n.props?.accessibilityLabel || "")) && !inRecommend.has(n),
  );
};
const latestHas = (utils: any, title: string) =>
  latestCards(utils).some((n: any) => n.props?.accessibilityLabel === title);
const expectNoTopUpHint = (utils: any) => {
  expect(utils.queryByText(/补齐中/)).toBeNull();
};
const pendingGateReleases: Array<() => void> = [];
const gate = () => {
  let release!: () => void;
  const promise = new Promise<void>((res) => {
    release = res;
  });
  pendingGateReleases.push(release); // afterEach 统一放行，防断言抛错后 gate 占全局 fetch 槽污染下例
  return { promise, release };
};

describe("最新上映骨架占位（修前红）", () => {
  beforeEach(() => {
    jest.useRealTimers();
    (AsyncStorage as any).getItem = origGetItem;
  });
  afterEach(async () => {
    (AsyncStorage as any).getItem = origGetItem;
    pendingGateReleases.splice(0).forEach((r) => r());
    await act(async () => {});
  });

  it("S1 暂定3条+9骨架=12：区头无补齐提示，骨架行尾/尺寸/不可点/无障碍不读", async () => {
    await seedHome([FAST, SLOW]);
    const slowGate = gate();
    installFetch(
      makeFetchMock(async (u) => {
        if (u.includes("fast.example.com")) {
          return jsonRes({ list: vods("快片", 3, 100), class: CLASSES, pagecount: 1 });
        }
        if (u.includes("slow.example.com")) {
          await slowGate.promise;
          return jsonRes({ list: vods("慢片", 12, 200), class: CLASSES, pagecount: 1 });
        }
        if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
        return jsonRes({}, 404);
      }),
    );
    const utils = await render(<App />);
    await waitFor(() => utils.getByText("快片3"), WAIT); // 暂定 3 条已上屏
    utils.getByText("最新上映");
    expectNoTopUpHint(utils);
    expect(realCards(utils)).toHaveLength(3);
    expect(skeletons(utils)).toHaveLength(9);
    expect(realCards(utils).length + skeletons(utils).length).toBe(12);
    // 行尾：首张骨架树序在最后一张真卡之后
    const lastRealIdx = treeIndex(utils, (n) => n.props?.accessibilityLabel === "快片3");
    const firstSkelIdx = treeIndex(utils, (n) => n.props?.testID === "home-skeleton-latest");
    expect(firstSkelIdx).toBeGreaterThan(lastRealIdx);
    // 尺寸与真卡同构（UI验收阻断2 修订）：宽112、封面168+标题/副行
    // 两行灰条总高约202（旧168填充跳高34dp），封面 radius14
    const flat: any = StyleSheet.flatten(skeletons(utils)[0].props.style) || {};
    expect(flat.width).toBe(112);
    if (typeof flat.height === "number") {
      expect(flat.height).toBeGreaterThanOrEqual(196);
      expect(flat.height).toBeLessThanOrEqual(208);
    }
    // 不可点/无障碍不读：无 onPress、无 button 角色、无 label、隐藏于无障碍树
    for (const sk of skeletons(utils)) {
      expect(sk.props.onPress).toBeUndefined();
      expect(sk.props.accessibilityLabel).toBeUndefined();
      expect(sk.props.accessibilityRole).not.toBe("button");
      expect(
        sk.props.accessibilityElementsHidden === true ||
          String(sk.props.importantForAccessibility || "").startsWith("no"),
      ).toBe(true);
    }
    await fireEvent.press(skeletons(utils)[0]);
    expect(utils.queryByText(/播放第1集/)).toBeNull(); // 点骨架不进详情
    utils.getByText("快片1");
    slowGate.release();
  }, 20000);

  it("S2 增量合并补齐12条：暂定3原位保留+winner补尾9，骨架0、真卡12", async () => {
    await seedHome([FAST, SLOW]);
    const slowGate = gate();
    installFetch(
      makeFetchMock(async (u) => {
        if (u.includes("fast.example.com")) {
          return jsonRes({ list: vods("快片", 3, 100), class: CLASSES, pagecount: 1 });
        }
        if (u.includes("slow.example.com")) {
          await slowGate.promise;
          return jsonRes({ list: vods("慢片", 12, 200), class: CLASSES, pagecount: 1 });
        }
        if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
        return jsonRes({}, 404);
      }),
    );
    const utils = await render(<App />);
    await waitFor(() => expect(skeletons(utils)).toHaveLength(9), { timeout: 4000 });
    slowGate.release();
    await waitFor(() => utils.getByText("慢片9"), WAIT);
    await waitFor(() => expect(skeletons(utils)).toHaveLength(0), WAIT);
    // 最新行恰 12（推荐行补尾慢片10-12 不计入最新行）
    expect(latestCards(utils)).toHaveLength(12);
    for (const t of ["快片1", "快片3", "慢片1", "慢片9"]) expect(latestHas(utils, t)).toBe(true);
    for (const t of ["慢片10", "慢片11", "慢片12"]) expect(latestHas(utils, t)).toBe(false);
    expectNoTopUpHint(utils);
  }, 20000);

  it("S3 终局不足12（慢源失败）：骨架消失、暂定3真卡保留、不报错", async () => {
    await seedHome([FAST, SLOW]);
    const slowGate = gate();
    installFetch(
      makeFetchMock(async (u) => {
        if (u.includes("fast.example.com")) {
          return jsonRes({ list: vods("快片", 3, 100), class: CLASSES, pagecount: 1 });
        }
        if (u.includes("slow.example.com")) {
          await slowGate.promise;
          return jsonRes({}, 500);
        }
        if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
        return jsonRes({}, 404);
      }),
    );
    const utils = await render(<App />);
    await waitFor(() => expect(skeletons(utils)).toHaveLength(9), { timeout: 4000 });
    slowGate.release();
    await waitFor(
      () =>
        expect(
          getFeedbackLogs().map((e) => e.message).some((m) => /最新上映 加载完成成功: 3条/.test(m)),
        ).toBe(true),
      WAIT,
    );
    await waitFor(() => expect(skeletons(utils)).toHaveLength(0), WAIT);
    expect(realCards(utils)).toHaveLength(3);
    utils.getByText("快片3");
    expect(utils.queryByText("加载失败，点击重试")).toBeNull();
    expectNoTopUpHint(utils);
  }, 20000);

  it("S4 初始空载12骨架，全源失败后骨架消失显失败重试", async () => {
    await seedHome([FAST, SLOW]);
    const fetchGate = gate();
    let released = false;
    installFetch(
      makeFetchMock(async (u) => {
        if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
        if (!released) await fetchGate.promise;
        return jsonRes({}, 500);
      }),
    );
    const utils = await render(<App />);
    await waitFor(() => utils.getByText("最新上映"), WAIT);
    await waitFor(() => expect(skeletons(utils)).toHaveLength(12), { timeout: 4000 });
    expect(realCards(utils)).toHaveLength(0);
    expectNoTopUpHint(utils);
    released = true;
    fetchGate.release();
    await waitFor(() => utils.getByText("加载失败，点击重试"), WAIT);
    expect(skeletons(utils)).toHaveLength(0);
  }, 20000);

  it("S5 缓存5条先行→7骨架补至12，补齐终局后骨架清零", async () => {
    await seedHome([FAST, SLOW]);
    const cacheItems = Array.from({ length: 5 }, (_, i) => ({
      id: `cache-${i + 1}`,
      title: `缓存片${i + 1}`,
      poster: "",
      category: "电视剧",
      rating: "",
      year: "2024",
      episodes: 1,
      currentEpisode: 1,
      videoUrl: "",
      cmsSourceApi: FAST.api,
      cmsSourceName: "快源",
    }));
    await AsyncStorage.setItem(
      "luna-latest-cache",
      JSON.stringify({
        items: cacheItems,
        savedAt: Date.now(),
        // poolKey 现行格式：启用源 id|api 排序拼接 + adultFilter/hideAdultSource
        poolKey: "s-fast|https://fast.example.com/api,s-slow|https://slow.example.com/api|true|false",
      }),
    );
    const fetchGate = gate();
    let released = false;
    installFetch(
      makeFetchMock(async (u) => {
        if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
        if (!released) await fetchGate.promise;
        if (u.includes("slow.example.com")) {
          return jsonRes({ list: vods("慢片", 12, 200), class: CLASSES, pagecount: 1 });
        }
        return jsonRes({ list: vods("快片", 3, 100), class: CLASSES, pagecount: 1 });
      }),
    );
    const utils = await render(<App />);
    await waitFor(() => utils.getByText("缓存片5"), WAIT); // 缓存先行上屏
    expect(realCards(utils)).toHaveLength(5);
    expect(skeletons(utils)).toHaveLength(7);
    expectNoTopUpHint(utils);
    released = true;
    fetchGate.release();
    await waitFor(() => utils.getByText("慢片7"), WAIT);
    await waitFor(() => expect(skeletons(utils)).toHaveLength(0), WAIT);
    expect(latestCards(utils)).toHaveLength(12);
    for (const t of ["缓存片1", "缓存片5", "慢片1", "慢片7"]) expect(latestHas(utils, t)).toBe(true);
    expect(latestHas(utils, "慢片8")).toBe(false); // 增量合并截12，不整组替换（慢片8只许在推荐行）
  }, 20000);

  it("S6 迟到缓存不复活骨架：终局后缓存到达骨架仍0", async () => {
    await seedHome([FAST, SLOW]);
    const cacheItems = Array.from({ length: 5 }, (_, i) => ({
      id: `cache-${i + 1}`,
      title: `缓存片${i + 1}`,
      poster: "",
      category: "电视剧",
      rating: "",
      year: "2024",
      episodes: 1,
      currentEpisode: 1,
      videoUrl: "",
      cmsSourceApi: FAST.api,
      cmsSourceName: "快源",
    }));
    await AsyncStorage.setItem(
      "luna-latest-cache",
      JSON.stringify({
        items: cacheItems,
        savedAt: Date.now(),
        poolKey: "s-fast|https://fast.example.com/api,s-slow|https://slow.example.com/api|true|false",
      }),
    );
    // 水合探读放行，其后最新上映 effect 的缓存读门控迟到
    let cacheReads = 0;
    const cacheGate = gate();
    (AsyncStorage as any).getItem = (key: string) => {
      if (key === "luna-latest-cache") {
        cacheReads += 1;
        if (cacheReads > 1) return cacheGate.promise.then(() => origGetItem(key));
      }
      return origGetItem(key);
    };
    installFetch(
      makeFetchMock(async (u) => {
        if (u.includes("fast.example.com")) {
          return jsonRes({ list: vods("快片", 3, 100), class: CLASSES, pagecount: 1 });
        }
        if (u.includes("slow.example.com")) return jsonRes({}, 500);
        if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
        return jsonRes({}, 404);
      }),
    );
    const utils = await render(<App />);
    const finalLogged = () =>
      getFeedbackLogs().map((e) => e.message).some((m) => /最新上映 加载完成成功: 3条/.test(m));
    // 终局等缓存读封顶 3 秒：先等暂定骨架出现，再放行迟到缓存到终局之后
    await waitFor(() => utils.getByText("快片3"), WAIT);
    await waitFor(() => expect(finalLogged()).toBe(true), { timeout: 6000, interval: 50 }).catch(() => {});
    cacheGate.release();
    await waitFor(() => expect(finalLogged()).toBe(true), WAIT);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300));
    });
    utils.getByText("最新上映");
    expect(skeletons(utils)).toHaveLength(0); // 迟到缓存不得复活骨架
    expect(realCards(utils).length).toBeGreaterThanOrEqual(3);
    expectNoTopUpHint(utils);
  }, 20000);

  it("S7 换池骨架清零：暂定期换池后旧真卡/9骨架消失，新池空载12骨架", async () => {
    const ADULT = { id: "s-adult", name: "成人源", api: "https://adult.example.com/api", enabled: true, isAdult: true };
    await seedHome([FAST, SLOW, ADULT]);
    let phase = 1;
    const phase2Gate = gate();
    installFetch(
      makeFetchMock(async (u) => {
        if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
        if (phase === 2) {
          await phase2Gate.promise; // 新池全门控：停在空载 interim
          return jsonRes({ list: vods("慢片", 12, 200), class: CLASSES, pagecount: 1 });
        }
        if (u.includes("fast.example.com")) {
          return jsonRes({ list: vods("快片", 3, 100), class: CLASSES, pagecount: 1 });
        }
        if (u.includes("slow.example.com")) {
          await gate().promise; // 旧池慢源门控挂起，保持暂定期（afterEach 放行）
        }
        return jsonRes({}, 404);
      }),
    );
    const utils = await render(<App />);
    await waitFor(() => expect(skeletons(utils)).toHaveLength(9), { timeout: 4000 });
    phase = 2;
    await fireEvent.press(utils.getByLabelText("我的"));
    await fireEvent.press(utils.getByText("推荐与过滤"));
    await waitFor(() => utils.getAllByLabelText("过滤成人内容")[0], WAIT);
    await fireEvent.press(utils.getAllByLabelText("过滤成人内容")[0]); // 关过滤换池
    await fireEvent.press(utils.getByLabelText("首页"));
    await waitFor(() => utils.getByText("最新上映"), WAIT);
    await waitFor(() => expect(utils.queryByText("快片1")).toBeNull(), WAIT);
    expect(realCards(utils)).toHaveLength(0);
    expect(skeletons(utils)).toHaveLength(12); // 旧 9 骨架清零，新池空载 12 张
    expectNoTopUpHint(utils);
    phase2Gate.release();
  }, 20000);
});

// ================= 整页骨架（水合超时/渐进填充/失败/真空态）=================
const skelOf = (utils: any, kind: "continue" | "latest" | "douban") =>
  utils.queryAllByTestId(
    kind === "douban" ? /^home-skeleton-douban-\d+$/ : `home-skeleton-${kind}`,
    { includeHiddenElements: true },
  );
// B3-24/25 豆瓣骨架与最新上映同宽 112、封面 112×168+标题灰条，
// 带唯一 testID home-skeleton-douban-<i>（尺寸识别会与最新骨架混淆，故用 testID 正则计数）。
const doubanSkeletons = (utils: any) => skelOf(utils, "douban");
const doubanSubjects = (prefix: string, n = 6) => ({
  subjects: Array.from({ length: n }, (_, i) => ({
    id: `d${i + 1}`,
    title: `${prefix}${i + 1}`,
    cover: "",
    url: `https://movie.douban.com/subject/${i + 1}`,
    year: 2024,
    rate: "8.0",
  })),
});

describe("整页骨架（修前红）", () => {
  beforeEach(() => {
    jest.useRealTimers();
    (AsyncStorage as any).getItem = origGetItem;
  });
  afterEach(async () => {
    (AsyncStorage as any).getItem = origGetItem;
    pendingGateReleases.splice(0).forEach((r) => r());
    await act(async () => {});
  });

  it("W1 水合挂起：每键超时落partial失败行、三区骨架、只读壳、顶栏底栏在", async () => {
    await seedHome([FAST, SLOW], { recommendOn: true, history: HIST });
    // S6 契约（Lu 定版）：历史键先行放行决定继续区显隐，其余键永挂起
    (AsyncStorage as any).getItem = (key: string) =>
      key === "luna-watch-history" ? origGetItem(key) : new Promise(() => {});
    const fetchGate = gate();
    installFetch(
      makeFetchMock(async (u) => {
        if (u.includes("search_subjects")) {
          await fetchGate.promise;
          return jsonRes(doubanSubjects("豆瓣片"));
        }
        await fetchGate.promise;
        return jsonRes({ list: vods("快片", 12, 100), class: CLASSES, pagecount: 1 });
      }),
    );
    // armClock 单 setTimeout：render 前装假时钟，同步推进 3s
    // 品牌门退场进 unknown 只读骨架壳（每键超时微任务未落
    // partial 前断言骨架），再 flush 落 partial 失败行
    useFakeTimers();
    const bootGate = captureBootGate();
    const utils = await render(<App />);
    utils.getByTestId("boot-brand-gate", { includeHiddenElements: true }); // 水合瞬间品牌门在场
    await bootGate.fire();
    expect(utils.queryByTestId("boot-brand-gate", { includeHiddenElements: true })).toBeNull();
    const shell = walkAll(utils).find((n: any) => n.props?.pointerEvents === "none" &&
      JSON.stringify(n.props?.style || {}).includes("flex"));
    expect(shell || walkAll(utils).some((n: any) => n.props?.pointerEvents === "none")).toBeTruthy();
    // 顶栏 + 底部导航保留（只读壳内，读屏隐藏故 includeHidden）
    expect(utils.getAllByText(/Luna/, { includeHiddenElements: true }).length).toBeGreaterThan(0);
    utils.getByLabelText(tr("zh-CN" as any, "searchAction"), { includeHiddenElements: true });
    for (const id of ["home", "category", "watchlist", "profile"]) {
      utils.getByTestId(`bottom-tab-${id}`, { includeHiddenElements: true });
    }
    // 三区区头 + 骨架（继续大卡+露边第二卡/最新12/豆瓣6）
    utils.getByText(tr("zh-CN" as any, "homeContinue"), { includeHiddenElements: true });
    utils.getByText(tr("zh-CN" as any, "cmsLatest"), { includeHiddenElements: true });
    utils.getByText(tr("zh-CN" as any, "homeDouban"), { includeHiddenElements: true });
    // A2：tags未settled chips不以默认标签渲染、不可点
    expect(utils.queryByLabelText("热门")).toBeNull();
    expect(skelOf(utils, "continue").length).toBeGreaterThanOrEqual(1);
    expect(skelOf(utils, "latest")).toHaveLength(12);
    expect(doubanSkeletons(utils)).toHaveLength(12);
    expect(spinners(utils)).toHaveLength(0);
    expect(utils.queryByText(/补齐中/)).toBeNull();
    // 加载播报至多一处且隐藏（A7 liveRegion），无可见加载提示
    const loadingAnnounce = utils.queryAllByText(tr("zh-CN" as any, "loadingText"));
    expect(loadingAnnounce.length).toBeLessThanOrEqual(1);
    if (loadingAnnounce.length === 1) {
      expect(loadingAnnounce[0].props.accessibilityLiveRegion).toBe("polite");
    }
    expect(utils.queryByText(tr("zh-CN" as any, "emptyTitle"))).toBeNull(); // 不下空态结论
    // 推进每键超时：落 partial 多域 FailureRow（不永久骨架）
    await advance(2600);
    expect(utils.getAllByText(tr("zh-CN" as any, "loadFailRetry")).length).toBeGreaterThanOrEqual(1);
    fetchGate.release();
    jest.useRealTimers();
  }, 20000);

  it("W2 渐进填充逐区替换：继续真卡先行，最新暂定/豆瓣/补齐依次替换", async () => {
    await seedHome([FAST, SLOW], { recommendOn: true, history: HIST });
    const fastGate = gate();
    const slowGate = gate();
    const doubanGate = gate();
    installFetch(
      makeFetchMock(async (u) => {
        if (u.includes("search_subjects")) {
          await doubanGate.promise;
          return jsonRes(doubanSubjects("豆瓣片"));
        }
        if (u.includes("fast.example.com")) {
          await fastGate.promise;
          return jsonRes({ list: vods("快片", 3, 100), class: CLASSES, pagecount: 1 });
        }
        if (u.includes("slow.example.com")) {
          await slowGate.promise;
          return jsonRes({ list: vods("慢片", 12, 200), class: CLASSES, pagecount: 1 });
        }
        return jsonRes({}, 404);
      }),
    );
    const utils = await render(<App />);
    // 继续观看本地 ready 真卡（无常规骨架），最新12骨架，豆瓣12骨架
    await waitFor(() => utils.getByText("继续片"), WAIT);
    expect(skelOf(utils, "continue")).toHaveLength(0);
    expect(skelOf(utils, "latest")).toHaveLength(12);
    expect(doubanSkeletons(utils)).toHaveLength(12);
    expect(spinners(utils)).toHaveLength(0);
    // 最新暂定3到：真卡3+尾骨架9，豆瓣骨架不动
    fastGate.release();
    await waitFor(() => utils.getByText("快片3"), WAIT);
    expect(skelOf(utils, "latest")).toHaveLength(9);
    expect(doubanSkeletons(utils)).toHaveLength(12);
    utils.getByText("继续片");
    // 豆瓣到：整批替换真卡（夹具6条），最新骨架不动
    doubanGate.release();
    await waitFor(() => utils.getByText("豆瓣片6"), WAIT);
    expect(doubanSkeletons(utils)).toHaveLength(0);
    utils.getByTestId("douban-row");
    expect(skelOf(utils, "latest")).toHaveLength(9);
    // 最新增量补齐12（快3+慢9）：骨架清零
    slowGate.release();
    await waitFor(() => utils.getByText("慢片9"), WAIT);
    expect(utils.queryByText("慢片12")).toBeNull();
    await waitFor(() => expect(skelOf(utils, "latest")).toHaveLength(0), WAIT);
    expectNoTopUpHint(utils);
  }, 20000);

  it("W3 失败区骨架消失落失败态：最新+豆瓣二败失败行，继续真卡保留", async () => {
    await seedHome([FAST, SLOW], { recommendOn: true, history: HIST });
    const fetchGate = gate();
    let released = false;
    installFetch(
      makeFetchMock(async (u) => {
        if (!released) await fetchGate.promise;
        if (u.includes("search_subjects")) return jsonRes({}, 500);
        return jsonRes({}, 500);
      }),
    );
    const utils = await render(<App />);
    await waitFor(() => utils.getByText("继续片"), WAIT);
    expect(skelOf(utils, "latest")).toHaveLength(12);
    expect(doubanSkeletons(utils)).toHaveLength(12);
    released = true;
    fetchGate.release();
    // 豆瓣自动重试一轮后二败落失败行；最新全败失败行
    await waitFor(
      () => expect(utils.queryAllByText("加载失败，点击重试").length).toBeGreaterThanOrEqual(2),
      WAIT,
    );
    expect(skelOf(utils, "latest")).toHaveLength(0);
    expect(doubanSkeletons(utils)).toHaveLength(0);
    utils.getByText("继续片");
  }, 20000);

  it("W4 无源真空态最高优先：暂无首页内容，三区骨架全无", async () => {
    await seedHome([], { recommendOn: true, history: HIST });
    installFetch(
      makeFetchMock(async (u) => {
        if (u.includes("search_subjects")) return jsonRes(doubanSubjects("豆瓣片"));
        return jsonRes({}, 404);
      }),
    );
    const utils = await render(<App />);
    await waitFor(() => utils.getByText("暂无首页内容"), WAIT);
    expect(skelOf(utils, "continue")).toHaveLength(0);
    expect(skelOf(utils, "latest")).toHaveLength(0);
    expect(skelOf(utils, "douban")).toHaveLength(0);
    expect(utils.queryByText("最新上映")).toBeNull();
    expect(utils.queryByText("豆瓣热门推荐")).toBeNull();
  }, 20000);

  it("W5 无历史+关推荐真空态不被骨架盖：继续/豆瓣区不出现，最新真卡12", async () => {
    await seedHome([FAST], { recommendOn: false });
    installFetch(
      makeFetchMock(async (u) => {
        if (u.includes("search_subjects")) return jsonRes(doubanSubjects("豆瓣片"));
        return jsonRes({ list: vods("快片", 12, 100), class: CLASSES, pagecount: 1 });
      }),
    );
    const utils = await render(<App />);
    await waitFor(() => utils.getByText("快片12"), WAIT);
    expect(utils.queryByText("继续观看")).toBeNull();
    expect(utils.queryByText("豆瓣热门推荐")).toBeNull();
    expect(skelOf(utils, "continue")).toHaveLength(0);
    expect(skelOf(utils, "latest")).toHaveLength(0);
    expect(skelOf(utils, "douban")).toHaveLength(0);
  }, 20000);

  it("W6 豆瓣切类型/标签保留旧卡：新标签加载期无骨架，数据到整批替换（B3-30 标签行已删，经设置切换）", async () => {
    await seedHome([FAST], { recommendOn: true });
    await AsyncStorage.setItem("luna-douban-movie-tags", JSON.stringify(["热门"]));
    await AsyncStorage.setItem("luna-douban-tv-tags", JSON.stringify(["最新"]));
    const tagGate = gate();
    let phase = 1;
    let tagCalls = 0;
    installFetch(
      makeFetchMock(async (u) => {
        if (u.includes("search_subjects")) {
          if (phase === 2) {
            tagCalls += 1;
            await tagGate.promise;
            return jsonRes(doubanSubjects("新签片"));
          }
          return jsonRes(doubanSubjects("豆瓣片"));
        }
        return jsonRes({ list: vods("快片", 12, 100), class: CLASSES, pagecount: 1 });
      }),
    );
    const utils = await render(<App />);
    await waitFor(() => utils.getByText("豆瓣片6"), WAIT);
    phase = 2;
    // B3-30 首页标签行已删：经 我的→推荐与过滤 切电视剧（tv 首标签=最新）触发新标签请求
    await fireEvent.press(utils.getByLabelText("我的"));
    await fireEvent.press(utils.getByText("推荐与过滤"));
    await fireEvent.press(utils.getByLabelText("电视剧"));
    await fireEvent.press(utils.getByLabelText("首页"));
    // 条件等待：新标签请求已发出且被门控（加载期），再断言旧卡保留
    await waitFor(() => expect(tagCalls).toBeGreaterThanOrEqual(1), WAIT);
    utils.getByText("豆瓣片6"); // 旧卡保留
    expect(skelOf(utils, "douban")).toHaveLength(0);
    tagGate.release();
    await waitFor(() => utils.getByText("新签片6"), WAIT);
    expect(utils.queryByText("豆瓣片6")).toBeNull();
    expect(skelOf(utils, "douban")).toHaveLength(0);
  }, 20000);

  it("W7 关推荐加载期无豆瓣骨架：最新12骨架，豆瓣区不出现", async () => {
    await seedHome([FAST], { recommendOn: false });
    const fetchGate = gate();
    installFetch(
      makeFetchMock(async (u) => {
        if (u.includes("search_subjects")) return jsonRes(doubanSubjects("豆瓣片"));
        await fetchGate.promise;
        return jsonRes({ list: vods("快片", 12, 100), class: CLASSES, pagecount: 1 });
      }),
    );
    const utils = await render(<App />);
    await waitFor(() => utils.getByText("最新上映"), WAIT);
    expect(skelOf(utils, "latest")).toHaveLength(12);
    expect(skelOf(utils, "douban")).toHaveLength(0);
    expect(utils.queryByText("豆瓣热门推荐")).toBeNull();
    fetchGate.release();
    await waitFor(() => utils.getByText("快片12"), WAIT);
    expect(skelOf(utils, "latest")).toHaveLength(0);
  }, 20000);
});

// ================= 退步3 慢源被切：探候选首分片更慢不切 =================
// 2026-12-31 新口径：探活起播即启动；partial 不延期到点即切；
// slow-confirmed 短延期硬上限 +2 秒（首帧 8→10 秒、中途缓冲 15→17 秒）；
// error 绕门控立即切；延期不烧自动切上限。假时钟推进真实阈值。
describe("退步3 慢源延期切源（修前红）", () => {
  beforeEach(() => {
    useFakeTimers();
    __setFirstFrameSwitchMsForTest(8000);
    __setBufferSwitchMsForTest(15000);
  });
  // 批A S3 同步（2026-12-26）：门控只认 streamMs，总 ms 不替代；
  // 慢候选夹具补 streamMs=5000（>=4000 slow-confirmed 才延期），
  // 只给 ms=5000 对门控是 unknown 会按原口径 8 秒切（R3c/d/f/h 冲突根因）
  const slowCandidate = { s2: { status: "ok", ms: 5000, streamMs: 5000, hit: { title: "播放测试剧", year: "2024", episodes: 3, episodeUrls: ["https://b.com/1.m3u8", "https://b.com/2.m3u8", "https://b.com/3.m3u8"] } } }; // M1 命中证据
  const fastCandidate = { s2: { status: "ok", ms: 1000, hit: { title: "播放测试剧", year: "2024", episodes: 3, episodeUrls: ["https://b.com/1.m3u8", "https://b.com/2.m3u8", "https://b.com/3.m3u8"] } } };

  it("R3a 探活提前：起播1秒未出画面启动probe（无loading事件也探，不等旧2秒）", async () => {
    const { probe } = await renderPlayer({ probes: fastCandidate });
    await advance(999);
    expect(probe).not.toHaveBeenCalled(); // 健康起播1秒内出画面不白探全源
    await advance(1);
    expect(probe).toHaveBeenCalled();
    expect(probe.mock.calls[0][0]).toBe("播放测试剧");
  });

  it("R3b 候选快(ms<4000)：8秒决策照常切源1次", async () => {
    const { onAutoSwitch } = await renderPlayer({ probes: fastCandidate });
    await advance(7999);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await advance(1);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });

  it("R3c 候选慢(streamMs>=4000)：8秒不切，+2秒硬上限前出画面得救不切", async () => {
    const { onAutoSwitch } = await renderPlayer({ probes: slowCandidate });
    await advance(8000);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await advance(1999); // t=9.999s 硬上限(10s)前慢源出画面
    await emit("statusChange", { status: "readyToPlay" });
    await advance(10000);
    expect(onAutoSwitch).not.toHaveBeenCalled();
  });

  it("R3d 候选慢且始终无画面：延期至10秒硬切恰1次（8+2）", async () => {
    const { onAutoSwitch } = await renderPlayer({ probes: slowCandidate });
    await advance(9999);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await advance(1); // t=10s 硬切（旧口径 15s 已废）
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });

  it("R3e 候选streamMs恰4000不算快：8秒延期不切", async () => {
    const { onAutoSwitch } = await renderPlayer({ probes: { s2: { status: "ok", ms: 4000, streamMs: 4000, hit: { title: "播放测试剧", year: "2024", episodes: 3, episodeUrls: ["https://b.com/1.m3u8", "https://b.com/2.m3u8", "https://b.com/3.m3u8"] } } } });
    await advance(8000);
    expect(onAutoSwitch).not.toHaveBeenCalled();
  });

  it("R3f 中途缓冲候选慢：15秒延期+2硬上限内恢复得救；不恢复17秒硬切", async () => {
    const first = await renderPlayer({ probes: slowCandidate });
    await emit("statusChange", { status: "readyToPlay" });
    await emit("statusChange", { status: "loading" });
    await advance(16999);
    expect(first.onAutoSwitch).not.toHaveBeenCalled();
    await emit("playingChange", { isPlaying: true }); // 硬上限(17s)前恢复
    await advance(10000);
    expect(first.onAutoSwitch).not.toHaveBeenCalled();
    await act(async () => {
      cleanup();
    });
    Object.keys(mockListeners).forEach((k) => delete mockListeners[k]);
    const second = await renderPlayer({ probes: slowCandidate });
    await emit("statusChange", { status: "readyToPlay" });
    await emit("statusChange", { status: "loading" });
    await advance(16999);
    expect(second.onAutoSwitch).not.toHaveBeenCalled();
    await advance(1); // 17 秒硬切（15+2，旧口径 19s 已废）
    expect(second.onAutoSwitch).toHaveBeenCalledTimes(1);
  });

  it("R3g error绕门控：候选慢也立即切源不等延期", async () => {
    const { onAutoSwitch } = await renderPlayer({ probes: slowCandidate });
    await advance(3000);
    await emit("statusChange", { status: "error" });
    await flushMicrotasks();
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });

  it("R3h 延期不烧上限：延期得救后后续两次自动切仍可用", async () => {
    // B3-03 无候选落失败页：两源场景第二次切无候选会落失败页而非切源，
    // 故补第三源 C 使第二次切有候选，保「延期不烧上限」原判定力
    const { onAutoSwitch, rerenderWith } = await renderPlayer({
      probes: slowCandidate,
      sources: [...SOURCES, { id: "s3", name: "源C", api: "https://cms-c.example.com/api", enabled: true }],
    });
    await advance(8000); // 延期，不切、不烧次数
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await emit("statusChange", { status: "readyToPlay" }); // 得救
    // 后续中途缓冲（候选仍慢走延期硬切）第1次
    await emit("statusChange", { status: "loading" });
    await advance(19000);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
    // 切到源B新 attempt 起播超时硬切第2次（上限2未被延期烧掉）
    await rerenderWith({ source: "B" });
    await advance(15000);
    expect(onAutoSwitch).toHaveBeenCalledTimes(2);
  });
});

// ================= UI验收整改（2026-12-26，修前红，只改测试）=================
// 阻断1 转圈非外圈：size="large" 实际直径36、树序在主钮前被压钮下。
//   契约：size 数值约72（>=64 且不溢出76的 wrap）、树序在主钮之后
//   （置主钮之上）、pointerEvents=none 不挡暂停点击。
// 阻断2 骨架不同构：只有168封面+封面内一条绝对定位灰条，真卡填充
//   跳高34dp。契约：封面+标题灰条+副行灰条（两行在封面下方流内，
//   或绝对定位 top>=封面底），最新总高约202；豆瓣 fluid 宽（100%/
//   flex/自适应，不得写死112）+封面 aspectRatio 2/3+两行灰条、
//   总高自适应（不得写死168）。
// Medium：骨架 opacity0.6 过淡且无 shimmer（须 Animated 脉冲/扫光且
//   根不静态低透明）；竖屏缓冲文字与底栏重叠（须避开底栏区，或底栏
//   缓冲期不在场，或文字自带实底 pill）；继续骨架须内构（标题/副行/
//   进度/按钮占位块，不得只有一个空盒+一条灰条）。
const uiFlat = (n: any): any => StyleSheet.flatten(n?.props?.style) || {};
const uiSubtree = (root: any): any[] => {
  const out: any[] = [];
  const walk = (n: any) => {
    if (!n || typeof n !== "object") return;
    out.push(n);
    (n.children || []).forEach(walk);
  };
  walk(root);
  return out;
};
// 标题/副行灰条：有底色、高6-20、位于封面下方（流内，或绝对定位
// top>=160）；封面内 bottom 定位的装饰条不算（现行 homeSkeletonTitle）
const uiBars = (skel: any): any[] =>
  uiSubtree(skel)
    .slice(1)
    .filter((n) => {
      const s = uiFlat(n);
      if (!s.backgroundColor) return false;
      if (typeof s.height !== "number" || s.height < 6 || s.height > 20) return false;
      if (s.position === "absolute") return typeof s.top === "number" && s.top >= 160;
      return true;
    });
// 总高：根写死高取根高，否则封面+灰条+margin/gap/padding 逐层求和
const uiMeasure = (n: any): number => {
  const s = uiFlat(n);
  const mt = typeof s.marginTop === "number" ? s.marginTop : 0;
  const mb = typeof s.marginBottom === "number" ? s.marginBottom : 0;
  if (typeof s.height === "number") return s.height + mt + mb;
  const kids = (n.children || []).filter((c: any) => c && typeof c === "object");
  if (!kids.length) return mt + mb;
  const gap = typeof s.gap === "number" ? s.gap * Math.max(0, kids.length - 1) : 0;
  const pad =
    (typeof s.paddingTop === "number" ? s.paddingTop : 0) +
    (typeof s.paddingBottom === "number" ? s.paddingBottom : 0);
  return kids.reduce((sum: number, c: any) => sum + uiMeasure(c), 0) + gap + pad + mt + mb;
};
const uiHasAnimated = (skel: any): boolean =>
  uiSubtree(skel).some((n) => {
    const s = uiFlat(n);
    if (s.opacity && typeof s.opacity === "object") return true; // Animated 脉冲
    if (Array.isArray(s.transform)) {
      return s.transform.some((tr: any) =>
        Object.values(tr || {}).some((v: any) => v && typeof v === "object"),
      ); // Animated 扫光位移
    }
    return false;
  });
const expectShimmerNotFaint = (skel: any) => {
  const rootOpacity = uiFlat(skel).opacity;
  // 根不得静态 opacity<=0.65 过淡（Animated 对象或未设/较高才可）
  expect(typeof rootOpacity !== "number" || rootOpacity > 0.65).toBe(true);
  expect(uiHasAnimated(skel)).toBe(true); // shimmer/脉冲在场
};

describe("UI验收阻断1：转圈外圈（修前红）", () => {
  beforeEach(() => {
    useFakeTimers();
    __setFirstFrameSwitchMsForTest(FIRST_MS);
    __setBufferSwitchMsForTest(MID_MS);
  });

  it("U1 缓冲转圈独立右上角 small、pointerEvents none且不挡中心主钮", async () => {
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await emit("statusChange", { status: "loading" });
    await emit("playingChange", { isPlaying: false });
    await flushMicrotasks();
    const spin = spinners(utils);
    expect(spin).toHaveLength(1);
    // 第二批独立小转圈：testID 锚定、small、绝对定位右上，不绕暂停钮
    expect(spin[0].props.testID).toBe("player-buffer-spinner");
    expect(spin[0].props.size).toBe("small");
    const spinStyle = StyleSheet.flatten(spin[0].props.style) || {};
    expect(spinStyle.position).toBe("absolute");
    expect(typeof spinStyle.top).toBe("number");
    expect(typeof spinStyle.right).toBe("number");
    const all = walkAll(utils);
    const btnIdx = all.findIndex((n) => n.props?.accessibilityLabel === "暂停");
    const spinIdx = all.findIndex((n) => n === spin[0]);
    expect(btnIdx).toBeGreaterThanOrEqual(0);
    expect(spinIdx).toBeGreaterThan(btnIdx);
    expect(
      spin[0].props?.pointerEvents === "none" || spin[0].parent?.props?.pointerEvents === "none",
    ).toBe(true);
    mockPlayer.pause.mockClear();
    await fireEvent.press(utils.getByLabelText("暂停"));
    expect(mockPlayer.pause).toHaveBeenCalledTimes(1);
  });
});

describe("UI验收Medium：竖屏缓冲文字不与底栏重叠（修前红）", () => {
  beforeEach(() => {
    useFakeTimers();
    __setFirstFrameSwitchMsForTest(FIRST_MS);
    __setBufferSwitchMsForTest(MID_MS);
  });

  it("U4 竖屏390缓冲无可见文字不压底栏（区内只转圈，慢因移源卡）", async () => {
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await emit("statusChange", { status: "loading" });
    await emit("playingChange", { isPlaying: false });
    await flushMicrotasks();
    // 新口径：视频区内无缓冲 pill/可见文字，底栏保留在场不被压
    expect(utils.queryByTestId("player-buffering")).toBeNull();
    expect(utils.queryByText("正在缓冲…")).toBeNull();
    expect(utils.queryByTestId("player-bottom-bar")).toBeTruthy();
    expect(spinners(utils).length).toBeGreaterThanOrEqual(1);
    // B6 隐藏播报在场（opacity 0，不占视觉区）
    const announce = utils.queryAllByText("正在缓冲");
    expect(announce).toHaveLength(1);
    expect(uiFlat(announce[0]).opacity).toBe(0);
  });
});

describe("UI验收阻断2+Medium：骨架同构（修前红）", () => {
  beforeEach(() => {
    jest.useRealTimers();
    (AsyncStorage as any).getItem = origGetItem;
  });
  afterEach(async () => {
    (AsyncStorage as any).getItem = origGetItem;
    pendingGateReleases.splice(0).forEach((r) => r());
    await act(async () => {});
  });

  it("U2 最新骨架封面168+标题/副行两灰条、总高约202、shimmer不淡", async () => {
    await seedHome([FAST, SLOW]);
    const slowGate = gate();
    installFetch(
      makeFetchMock(async (u) => {
        if (u.includes("fast.example.com")) {
          return jsonRes({ list: vods("快片", 3, 100), class: CLASSES, pagecount: 1 });
        }
        if (u.includes("slow.example.com")) {
          await slowGate.promise;
          return jsonRes({ list: vods("慢片", 12, 200), class: CLASSES, pagecount: 1 });
        }
        if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
        return jsonRes({}, 404);
      }),
    );
    const utils = await render(<App />);
    await waitFor(() => expect(skeletons(utils)).toHaveLength(9), { timeout: 4000 });
    const skel = skeletons(utils)[0];
    expect(uiFlat(skel).width).toBe(112);
    // 封面块：子树中高168的封面（根总高202时封面为子块）
    const cover = uiSubtree(skel)
      .slice(1)
      .find((n) => uiFlat(n).height === 168);
    expect(cover).toBeTruthy();
    expect(uiFlat(cover).borderRadius).toBe(14);
    // 标题+副行两行灰条在封面下方
    expect(uiBars(skel).length).toBeGreaterThanOrEqual(2);
    // 总高同真卡约202，填充不跳高（现行168，跳34）
    const total = uiMeasure(skel);
    expect(total).toBeGreaterThanOrEqual(196);
    expect(total).toBeLessThanOrEqual(208);
    expectShimmerNotFaint(skel);
    slowGate.release();
  }, 20000);

  it("U3 豆瓣横滚骨架12张112宽封面112×168、行高固定208、有标题灰条（B3-24/25 与最新同尺寸）", async () => {
    await seedHome([FAST], { recommendOn: true });
    const doubanGate = gate();
    installFetch(
      makeFetchMock(async (u) => {
        if (u.includes("search_subjects")) {
          await doubanGate.promise;
          return jsonRes(doubanSubjects("豆瓣片", 12));
        }
        return jsonRes({ list: vods("快片", 12, 100), class: CLASSES, pagecount: 1 });
      }),
    );
    const utils = await render(<App />);
    await waitFor(() => expect(doubanSkeletons(utils)).toHaveLength(12), WAIT);
    expect(utils.queryAllByTestId(/^douban-skeleton-title-\d+$/, { includeHiddenElements: true })).toHaveLength(12); // B3-24 标题灰条
    for (const skel of doubanSkeletons(utils)) {
      const root = uiFlat(skel);
      expect(root.width).toBe(112); // B3-25 与最新上映卡同宽
      const cover = uiSubtree(skel).slice(1).find((n: any) => uiFlat(n).height === 168);
      expect(cover).toBeTruthy(); // 封面 112×168
      expect(uiFlat(cover).width).toBe(112);
      expect(uiFlat(cover).borderRadius).toBe(14);
      expect(skel.props.onPress).toBeUndefined();
      expect(skel.props.accessibilityLabel).toBeUndefined();
    }
    // 行高固定 208（与最新上映卡行同高），骨架/真卡同高不顶动下方区
    expect(walkAll(utils).some((n: any) => uiFlat(n).height === 208)).toBe(true);
    doubanGate.release();
    await waitFor(() => utils.getByText("豆瓣片12"), WAIT);
    expect(doubanSkeletons(utils)).toHaveLength(0);
    expect((StyleSheet.flatten(utils.getByTestId("douban-row").props.style) || {}).height).toBe(208);
  }, 20000);

  it("U5 继续骨架内构：高134宽85%+标题/副行/进度/按钮占位+shimmer", async () => {
    await seedHome([FAST, SLOW], { recommendOn: true, history: HIST });
    // S6 契约（Lu 定版）：历史键先行放行决定继续区显隐，其余键挂起
    (AsyncStorage as any).getItem = (key: string) =>
      key === "luna-watch-history" ? origGetItem(key) : new Promise(() => {});
    const fetchGate = gate();
    installFetch(
      makeFetchMock(async (u) => {
        await fetchGate.promise;
        if (u.includes("search_subjects")) return jsonRes(doubanSubjects("豆瓣片"));
        return jsonRes({ list: vods("快片", 12, 100), class: CLASSES, pagecount: 1 });
      }),
    );
    useFakeTimers(); // render 前装假时钟（armClock 单 setTimeout）
    const bootGate = captureBootGate();
    const utils = await render(<App />);
    await bootGate.fire(); // 品牌门退场、unknown 骨架壳
    expect(utils.queryByTestId("boot-brand-gate", { includeHiddenElements: true })).toBeNull();
    expect(skelOf(utils, "continue").length).toBeGreaterThanOrEqual(1); // 第二轮UI M2 露边第二卡
    const skel = skelOf(utils, "continue")[0];
    const root = uiFlat(skel);
    // 真卡高=内衬24+max(封面108,内构110)=134，骨架同高不跳
    expect(root.height === 134 || root.minHeight === 134).toBe(true);
    expect(root.width).toBe(Math.round(390 * 0.85));
    // 内构占位块：有底色数值高子块>=3，含按钮块(>=36)与至少两行条(6-28)
    const blocks = uiSubtree(skel)
      .slice(1)
      .filter((n) => {
        const s = uiFlat(n);
        return !!s.backgroundColor && typeof s.height === "number";
      });
    expect(blocks.length).toBeGreaterThanOrEqual(3);
    expect(blocks.some((n) => uiFlat(n).height >= 36)).toBe(true); // 继续播按钮占位
    expect(
      blocks.filter((n) => uiFlat(n).height >= 6 && uiFlat(n).height <= 28).length,
    ).toBeGreaterThanOrEqual(2); // 标题/副行/进度条
    expectShimmerNotFaint(skel);
    fetchGate.release();
    jest.useRealTimers();
  }, 20000);
});
