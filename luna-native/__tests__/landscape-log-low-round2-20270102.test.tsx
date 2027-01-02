// QA 定稿（2027-01-02，横屏批 Low 日志补强 4 项，round2）。
// 只 QA 写用例，禁止改业务代码；本文件 = 验收标准 + 修前红证据。
// 现有口径见 __tests__/landscape-height-20270102.test.tsx（R2-M1
// 守卫/去重、R5-M1 持续不一致约 600ms 落定记 zoneMismatch=1、
// 瞬时旧实测不记），本文件不推翻，只补四项 Low：
//
// ==== 完成条件 -> 用例映射（Developer 实现须满足，写法不限）====
// L1① mismatch 未落定（<600ms）退横不丢证据：退横（点全屏退
//    横、或窗口直接转竖）时若有未落定 mismatch，立即补记一行
//    含 窗口=<退横前窗口> + zone=<实测> + zoneMismatch=1，
//    且只记一条（退横后定时不得再补第二条）；快速进退横每轮
//    各补记一条不串轮。守护：落定前已被正确实测纠正的瞬时值
//    退横不补记（R5 瞬时不记口径不变）；已落定记过的退横不
//    重复记。
// L2② insets 单独变化重记几何：横屏落定后窗口/zone/aspect 均
//    不变、仅 insets 变化（四边任一边），必须新增一行横屏几何
//    且 insets=<left>,<right>,<top>,<bottom> 为新值；反复
//    A->B->A->B 每变各记一行，同值重设不重复记（元组去重）。
//    守护：竖屏 insets 变化不记横屏几何行，进横后首行带当时
//    insets。insets 变化发生在 mismatch 未落定期内时，落定行
//    必须带新 insets（不得记变化前快照）且只记一条。
//    模拟口径：本文件自带 SafeAreaProvider mock，setInsets 换
//    新对象+重渲染，与真机 provider 行为一致（不逼依赖写法）。
// L3③ mismatch 双口径统一：现状判定一处比窗口（延迟落定）、
//    一处比 geo（立即记），同一 zoneMismatch=1 两种含义/两种
//    时机。统一为单一口径：zone 与期望 zone 宽/高差>2dp 才算
//    mismatch，期望 zone = min(geo,窗口) 逐边取小（与 zone
//    样式实际钉死值同源）；所有 mismatch 一律走约 600ms 落定
//    （或 L1 退横补记），不得立即记；每行横屏几何必须标明
//    口径 token：zoneMismatchBasis=min(geo,window)。
//    推论：geo>窗口且 zone=窗口（=期望）不记 mismatch（现状
//    geo 口径误报）；geo<窗口且 zone=窗口（>期望）记 mismatch
//    且延迟落定（现状 geo 口径立即记）；差=2dp 不记、3dp 记。
// L6⑥ zone 未测明确标注：未测行必须含 zone=未测 +
//    zoneMeasured=0，不得出现 zone=<数字>x<数字> 推算值、不得
//    带 zoneMismatch=1；实测行含 zone=<实测> + zoneMeasured=1；
//    未测->测到后末行切实测口径；单边为 0（837x0）仍算未测；
//    实测后回 0x0 末行回未测口径，不残留旧实测冒充当前。
//
// ==== 异常用例覆盖表（功能×异常×用例）====
// 退横   mismatch 599ms 退横        L1-未落定退横补记
// 退横   窗口直接转竖（系统旋转）    L1-窗口转竖补记
// 退横   快速进退横两轮             L1-快速两轮各一条
// 退横   瞬时纠正后退横（守护）      L1-纠正后退横不补记
// 退横   已落定后退横（守护）        L1-已落定退横不重复
// insets 单独变化                   L2-insets单独变化重记
// insets 四边逐边变化               L2-四边逐边各重记
// insets 反复 A-B-A-B+同值重设      L2-反复变化与同值去重
// insets 竖屏变化（守护）            L2-竖屏不记进横带新值
// insets mismatch 未落定期内变化    L2-未落定期内变化落定带新值
// 口径   geo>窗口 zone=期望         L3-geo大zone等于期望不误报
// 口径   geo>窗口 zone=geo 溢出     L3-geo大zone等于geo延迟记
// 口径   geo<窗口 zone=窗口         L3-geo小zone等于窗口延迟记
// 口径   容差边界 2dp/3dp           L3-容差边界
// 未测   进横未测                   L6-未测标注
// 未测   未测后测到                 L6-未测后测到切实测
// 未测   单边 0                     L6-单边零仍未测
// 未测   实测后回 0x0               L6-实测后回零回未测
// 证据等级：组件行为+日志契约防退步，不宣称真机像素；真机验
// 收诊断包横屏几何行口径/未测标注与截图对账（G4）。
import { act, cleanup, fireEvent, render } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { Dimensions } from "react-native";
import * as React from "react";
import * as SafeArea from "react-native-safe-area-context";
import * as ScreenOrientation from "expo-screen-orientation";
import {
  PlayerPage,
  __setBufferSwitchMsForTest,
  __setFirstFrameSwitchMsForTest,
  __setSlowBufferMsForTest,
} from "../src/Player";
import { __resetOrientationControllerForTest } from "../src/orientation";
import { clearFeedbackLogs, getFeedbackLogs, setFeedbackEnabled } from "../src/feedbackLog";
import { tr, trf } from "../src/i18n";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);
// 自带 SafeArea mock：setInsets 换新对象并重渲染，模拟真机
// provider 在 insets 单独变化时的行为（全局 mock 同引用不重渲染，
// 测不出②）。setter 经 globalThis 暴露给用例。
jest.mock("react-native-safe-area-context", () => {
  const React = require("react");
  const { View } = require("react-native");
  const zero = { top: 0, left: 0, bottom: 0, right: 0 };
  const InsetsCtx = React.createContext(zero);
  const FrameCtx = React.createContext({ x: 0, y: 0, width: 390, height: 844 });
  const SafeAreaProvider = ({ children }: any) => {
    const [insets, setInsets] = React.useState(zero);
    (globalThis as any).__setInsetsForTest = (next: any) => setInsets({ ...next });
    return React.createElement(InsetsCtx.Provider, { value: insets }, children);
  };
  const SafeAreaView = ({ children, style, ...rest }: any) =>
    React.createElement(View, { style, ...rest }, children);
  return {
    SafeAreaProvider,
    SafeAreaView,
    SafeAreaInsetsContext: InsetsCtx,
    SafeAreaFrameContext: FrameCtx,
    useSafeAreaInsets: () => React.useContext(InsetsCtx),
    useSafeAreaFrame: () => React.useContext(FrameCtx),
    initialWindowMetrics: { insets: zero, frame: { x: 0, y: 0, width: 390, height: 844 } },
  };
});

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

const lockAsync = (ScreenOrientation as any).lockAsync as jest.Mock<any>;
let locks: Array<{ resolve: () => void; reject: (e: any) => void }> = [];

const flush = async (rounds = 8) => {
  for (let i = 0; i < rounds; i++) await act(async () => { await Promise.resolve(); });
};
const advance = async (ms: number) => {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  await flush();
};
const setWindowScreen = async (winW: number, winH: number, scrW = winW, scrH = winH) => {
  await act(async () => {
    Dimensions.set({
      window: { width: winW, height: winH, scale: 2, fontScale: 1 },
      screen: { width: scrW, height: scrH, scale: 2, fontScale: 1 },
    } as any);
  });
  await flush();
};
const setInsets = async (v: { top: number; left: number; bottom: number; right: number }) => {
  await act(async () => { (globalThis as any).__setInsetsForTest(v); });
  await flush();
};

const SOURCES = [
  { id: "s1", name: "源A", api: "https://cms-a.example.com/api", enabled: true, isDefault: true },
  { id: "s2", name: "源B", api: "https://cms-b.example.com/api", enabled: true },
];
const renderPlayer = async () => {
  const Harness = () => {
    const [ep, setEp] = React.useState(1);
    const [aspect, setAspect] = React.useState<"fit" | "fill">("fit");
    return (
      <SafeArea.SafeAreaProvider>
        <PlayerPage
          {...({
            item: {
              id: "cms-601", cmsId: "601", title: "播放测试剧", poster: "", category: "电视剧",
              year: "2024", episodes: 3,
              cmsSourceApi: SOURCES[0].api, cmsSourceName: "源A",
              episodeUrls: [1, 2, 3].map((n) => `https://a.com/${n}.m3u8`),
            },
            launchTick: 0, selectedEpisode: ep, setSelectedEpisode: setEp,
            lang: "zh-CN",
            t: (k: string) => tr("zh-CN" as any, k),
            tf: (k: string, v: any) => trf("zh-CN" as any, k, v),
            prefs: { autoPlay: false, loopSingle: false, quality: "AUTO", speed: 1, subtitles: false, subtitleUrl: "", aspect },
            setQuality: () => {}, setSpeed: () => {}, setAspect,
            videoSources: SOURCES, adultFilter: true, hideAdultSource: false,
            probes: { s2: { status: "ok", ms: 10, streamMs: 10, probedAt: Date.now() } },
            probe: jest.fn(), resumePosition: 0, related: [],
            onClose: () => {}, onSwitchSource: jest.fn(), onAutoSwitch: jest.fn(),
            onProgress: () => {}, onEndedMark: () => {}, onEpisodePlayed: () => {},
            onOpenRelated: () => {}, onGestureHintShown: () => {}, showToast: jest.fn(),
          } as any)}
        />
      </SafeArea.SafeAreaProvider>
    );
  };
  const utils: any = await render(<Harness />);
  await flush();
  return utils;
};

const settleLock = async () => {
  const l = locks.shift();
  expect(l).toBeDefined();
  await act(async () => { l!.resolve(); });
  await flush();
};
const LAND_W = 837;
const LAND_H = 388;
const enterLandscape = async (u: any, winW = LAND_W, winH = LAND_H, scrW = winW, scrH = winH) => {
  await fireEvent.press(u.getByTestId("player-ctl-fullscreen"));
  await flush();
  await settleLock();
  await setWindowScreen(winW, winH, scrW, scrH);
};
const exitLandscape = async (u: any) => {
  await fireEvent.press(u.getByTestId("player-ctl-fullscreen"));
  await flush();
  await settleLock();
  await setWindowScreen(390, 844);
};
const zoneNode = (u: any) => u.getByTestId("player-video-view").parent;
const fireZoneLayout = async (u: any, w: number, h: number) => {
  await fireEvent(zoneNode(u), "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: w, height: h } },
  });
  await flush();
};
const geoLogs = () =>
  getFeedbackLogs()
    .map((e: any) => String(e.message))
    .filter((m) => m.includes("横屏几何"));
const mismatchLogs = () => geoLogs().filter((m) => m.includes("zoneMismatch=1"));
const BASIS = "zoneMismatchBasis=min(geo,window)";

beforeEach(async () => {
  jest.useFakeTimers({
    doNotFake: [
      "requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
      "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime",
    ] as any,
  });
  Dimensions.set({
    window: { width: 390, height: 844, scale: 2, fontScale: 1 },
    screen: { width: 390, height: 844, scale: 2, fontScale: 1 },
  } as any);
  Object.keys(mockListeners).forEach((k) => delete mockListeners[k]);
  mockPlayer.currentTime = 0;
  mockPlayer.duration = 100;
  mockPlayer.bufferedPosition = 0;
  mockPlayer.availableVideoTracks = [];
  mockPlayer.play.mockClear(); mockPlayer.pause.mockClear(); mockPlayer.replace.mockClear();
  locks = [];
  lockAsync.mockClear();
  lockAsync.mockImplementation(
    () => new Promise<void>((resolve, reject) => locks.push({ resolve, reject })),
  );
  __resetOrientationControllerForTest();
  __setSlowBufferMsForTest(60000);
  __setFirstFrameSwitchMsForTest(60000);
  __setBufferSwitchMsForTest(60000);
  (globalThis as any).fetch = jest.fn(async () => ({
    ok: true, status: 200, json: async () => ({}), text: async () => "",
  }));
  setFeedbackEnabled(true);
  await clearFeedbackLogs();
});
afterEach(async () => {
  await act(async () => { cleanup(); });
  jest.clearAllTimers();
  jest.useRealTimers();
  __setSlowBufferMsForTest(8000);
  __setFirstFrameSwitchMsForTest(8000);
  __setBufferSwitchMsForTest(15000);
  __resetOrientationControllerForTest();
});

describe("L1① mismatch未落定退横立即补记（修前红，含守护）", () => {
  it("L1-未落定退横补记：zone=837x471后599ms退横，立即补记mismatch恰一条且定时不再补", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, LAND_W, 471);
    await advance(599);
    // 未落定前不记（瞬时口径不变）
    expect(mismatchLogs().length).toBe(0);
    await exitLandscape(u);
    // 退横当下补记：退横前窗口+实测 zone+mismatch，恰一条
    const mm = mismatchLogs();
    expect(mm.length).toBe(1);
    expect(mm[0]).toContain(`窗口=${LAND_W}x${LAND_H}`);
    expect(mm[0]).toContain("zone=837x471");
    // 原 600ms 定时不得在退横后再补第二条
    await advance(1000);
    expect(mismatchLogs().length).toBe(1);
  });

  it("L1-窗口转竖补记：mismatch未落定时窗口直接转竖（系统旋转），同样立即补记恰一条", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, LAND_W, 471);
    await advance(100);
    expect(mismatchLogs().length).toBe(0);
    // 不点全屏钮，窗口直接转竖
    await setWindowScreen(390, 844);
    const mm = mismatchLogs();
    expect(mm.length).toBe(1);
    expect(mm[0]).toContain(`窗口=${LAND_W}x${LAND_H}`);
    expect(mm[0]).toContain("zone=837x471");
    await advance(1000);
    expect(mismatchLogs().length).toBe(1);
  });

  it("L1-快速两轮各一条：进横mismatch未落定退横、再进横同mismatch未落定退横，每轮各补记一条", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    for (let round = 1; round <= 2; round++) {
      await enterLandscape(u);
      await fireZoneLayout(u, LAND_W, 471);
      await advance(100);
      await exitLandscape(u);
      expect(mismatchLogs().length).toBe(round);
      expect(mismatchLogs()[round - 1]).toContain("zone=837x471");
    }
    await advance(1000);
    expect(mismatchLogs().length).toBe(2);
  });

  it("L1-纠正后退横不补记（守护）：mismatch落定前被正确实测纠正，退横不补记瞬时值", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, LAND_W, 471);
    await advance(100);
    await fireZoneLayout(u, LAND_W, LAND_H);
    await advance(100);
    await exitLandscape(u);
    await advance(1000);
    expect(mismatchLogs().length).toBe(0);
    expect(geoLogs().some((m) => m.includes("zone=837x471"))).toBe(false);
    const logs = geoLogs();
    expect(logs[logs.length - 1]).toContain(`zone=${LAND_W}x${LAND_H}`);
  });

  it("L1-已落定退横不重复（守护）：mismatch持续650ms已落定记一条，退横不再补第二条", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, LAND_W, 471);
    await advance(650);
    expect(mismatchLogs().length).toBe(1);
    await exitLandscape(u);
    await advance(1000);
    expect(mismatchLogs().length).toBe(1);
  });
});

describe("L2② insets单独变化重记几何（修前红，含守护）", () => {
  const settleLandscape = async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, LAND_W, LAND_H);
    const logs = geoLogs();
    expect(logs[logs.length - 1]).toContain(`zone=${LAND_W}x${LAND_H}`);
    expect(logs[logs.length - 1]).toContain("insets=0,0,0,0");
    return u;
  };

  it("L2-insets单独变化重记：窗口/zone不变仅insets变44,34,0,21，新增一行带新insets", async () => {
    const u = await settleLandscape();
    const before = geoLogs().length;
    await setInsets({ top: 0, left: 44, bottom: 21, right: 34 });
    const logs = geoLogs();
    expect(logs.length).toBe(before + 1);
    expect(logs[logs.length - 1]).toContain(`窗口=${LAND_W}x${LAND_H}`);
    expect(logs[logs.length - 1]).toContain(`zone=${LAND_W}x${LAND_H}`);
    expect(logs[logs.length - 1]).toContain("insets=44,34,0,21");
    void u;
  });

  it("L2-四边逐边各重记：top/left/bottom/right任一边单独变化都新增一行", async () => {
    await settleLandscape();
    const steps: Array<{ v: any; text: string }> = [
      { v: { top: 24, left: 0, bottom: 0, right: 0 }, text: "insets=0,0,24,0" },
      { v: { top: 24, left: 44, bottom: 0, right: 0 }, text: "insets=44,0,24,0" },
      { v: { top: 24, left: 44, bottom: 21, right: 0 }, text: "insets=44,0,24,21" },
      { v: { top: 24, left: 44, bottom: 21, right: 34 }, text: "insets=44,34,24,21" },
    ];
    for (const s of steps) {
      const before = geoLogs().length;
      await setInsets(s.v);
      const logs = geoLogs();
      expect(logs.length).toBe(before + 1);
      expect(logs[logs.length - 1]).toContain(s.text);
    }
  });

  it("L2-反复变化与同值去重：A->B->A->B每变各记一行，同值重设不重复记", async () => {
    await settleLandscape();
    const A = { top: 0, left: 0, bottom: 0, right: 0 };
    const B = { top: 0, left: 44, bottom: 21, right: 34 };
    const before = geoLogs().length;
    await setInsets(B);
    await setInsets(A);
    await setInsets(B);
    let logs = geoLogs();
    expect(logs.length).toBe(before + 3);
    expect(logs[logs.length - 3]).toContain("insets=44,34,0,21");
    expect(logs[logs.length - 2]).toContain("insets=0,0,0,0");
    expect(logs[logs.length - 1]).toContain("insets=44,34,0,21");
    // 同值重设（新对象同数值）去重不新增
    await setInsets({ ...B });
    logs = geoLogs();
    expect(logs.length).toBe(before + 3);
  });

  it("L2-竖屏不记进横带新值（守护）：竖屏insets变化不记横屏几何，进横首行带当时insets", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await setInsets({ top: 47, left: 0, bottom: 34, right: 0 });
    expect(geoLogs().length).toBe(0);
    await enterLandscape(u);
    const logs = geoLogs();
    expect(logs.length).toBeGreaterThanOrEqual(1);
    expect(logs[logs.length - 1]).toContain("insets=0,0,47,34");
  });

  it("L2-未落定期内变化落定带新值：mismatch未落定时insets变化，落定行带新insets恰一条", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, LAND_W, 471);
    await advance(300);
    await setInsets({ top: 0, left: 44, bottom: 21, right: 34 });
    await advance(1000);
    const mm = mismatchLogs();
    expect(mm.length).toBe(1);
    expect(mm[0]).toContain("zone=837x471");
    expect(mm[0]).toContain("insets=44,34,0,21");
  });
});

describe("L3③ mismatch统一口径min(geo,window)并标明（修前红）", () => {
  it("L3-geo大zone等于期望不误报：窗口700x320/screen837x388，zone=700x320不记mismatch且行标口径", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u, 700, 320, LAND_W, LAND_H);
    await fireZoneLayout(u, 700, 320);
    await advance(1000);
    const logs = geoLogs();
    const settled = logs[logs.length - 1];
    expect(settled).toContain("窗口=700x320");
    expect(settled).toContain(`geo=${LAND_W}x${LAND_H}`);
    expect(settled).toContain("zone=700x320");
    expect(settled).toContain(BASIS);
    expect(mismatchLogs().length).toBe(0);
  });

  it("L3-geo大zone等于geo延迟记：窗口700x320/screen837x388，zone=837x388溢出延迟落定记mismatch并标口径", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u, 700, 320, LAND_W, LAND_H);
    await fireZoneLayout(u, LAND_W, LAND_H);
    await advance(100);
    expect(mismatchLogs().length).toBe(0);
    await advance(600);
    const mm = mismatchLogs();
    expect(mm.length).toBe(1);
    expect(mm[0]).toContain("窗口=700x320");
    expect(mm[0]).toContain(`zone=${LAND_W}x${LAND_H}`);
    expect(mm[0]).toContain(BASIS);
  });

  it("L3-geo小zone等于窗口延迟记：窗口900x400/screen837x388，zone=900x400超期望延迟落定记mismatch并标口径", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u, 900, 400, LAND_W, LAND_H);
    await fireZoneLayout(u, 900, 400);
    // 统一口径后不得立即记（现状 geo 口径立即记为双口径证据）
    await advance(100);
    expect(mismatchLogs().length).toBe(0);
    await advance(600);
    const mm = mismatchLogs();
    expect(mm.length).toBe(1);
    expect(mm[0]).toContain("窗口=900x400");
    expect(mm[0]).toContain(`geo=${LAND_W}x${LAND_H}`);
    expect(mm[0]).toContain("zone=900x400");
    expect(mm[0]).toContain(BASIS);
  });

  it("L3-容差边界：zone与期望差2dp不记mismatch，差3dp延迟记且两行均标口径", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, LAND_W + 2, LAND_H + 2);
    await advance(1000);
    let logs = geoLogs();
    expect(mismatchLogs().length).toBe(0);
    expect(logs[logs.length - 1]).toContain(`zone=${LAND_W + 2}x${LAND_H + 2}`);
    expect(logs[logs.length - 1]).toContain(BASIS);
    await fireZoneLayout(u, LAND_W + 3, LAND_H);
    await advance(100);
    expect(mismatchLogs().length).toBe(0);
    await advance(600);
    logs = geoLogs();
    expect(mismatchLogs().length).toBe(1);
    expect(mismatchLogs()[0]).toContain(`zone=${LAND_W + 3}x${LAND_H}`);
    expect(mismatchLogs()[0]).toContain(BASIS);
  });
});

describe("L6⑥ zone未测明确标注非推算（修前红）", () => {
  it("L6-未测标注：进横未报onLayout，行含zone=未测+zoneMeasured=0，无推算zone值无mismatch", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    const logs = geoLogs();
    expect(logs.length).toBeGreaterThanOrEqual(1);
    const line = logs[logs.length - 1];
    expect(line).toContain(`窗口=${LAND_W}x${LAND_H}`);
    expect(line).toContain("zone=未测");
    expect(line).toContain("zoneMeasured=0");
    expect(line).not.toMatch(/zone=\d+x\d+/);
    expect(line).not.toContain("zoneMismatch=1");
  });

  it("L6-未测后测到切实测：未测行后报onLayout 837x388，末行zone实测+zoneMeasured=1", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    expect(geoLogs()[geoLogs().length - 1]).toContain("zoneMeasured=0");
    await fireZoneLayout(u, LAND_W, LAND_H);
    const logs = geoLogs();
    const line = logs[logs.length - 1];
    expect(line).toContain(`zone=${LAND_W}x${LAND_H}`);
    expect(line).toContain("zoneMeasured=1");
    expect(line).not.toContain("zone=未测");
  });

  it("L6-单边零仍未测：onLayout报837x0，行仍zone=未测+zoneMeasured=0不记837x0", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, LAND_W, 0);
    const logs = geoLogs();
    const line = logs[logs.length - 1];
    expect(line).toContain("zone=未测");
    expect(line).toContain("zoneMeasured=0");
    expect(logs.some((m) => m.includes(`zone=${LAND_W}x0`))).toBe(false);
    expect(mismatchLogs().length).toBe(0);
  });

  it("L6-实测后回零回未测：实测837x388后onLayout报0x0，末行回zone=未测+zoneMeasured=0", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, LAND_W, LAND_H);
    expect(geoLogs()[geoLogs().length - 1]).toContain("zoneMeasured=1");
    await fireZoneLayout(u, 0, 0);
    const logs = geoLogs();
    const line = logs[logs.length - 1];
    expect(line).toContain("zone=未测");
    expect(line).toContain("zoneMeasured=0");
    expect(line).not.toMatch(/zone=\d+x\d+/);
  });
});

// ==== round3 盲验 Low4（2027-01-02，Lu 定本批清，日志证据完整性）====
// 只 QA 写用例，禁止改业务代码；核心条修前红、守护条修前绿。
// L-1 卸载补记：pending mismatch 未落定时组件卸载，卸载当下
//     补记恰一条（退横前窗口+实测 zone+zoneMismatch=1），原
//     定时不得再补第二条。守护：已纠正/已落定/无 pending 卸载
//     不补记、不多记伪行；意图退横已补记后卸载不重复。
// L-2 意图退横伪行：意图退横（desired 落竖）但窗口未落竖、
//     zone 未测、screen≠window 时，不得新增横屏几何行（geo
//     口径随 layout 翻转产生的伪行）；意图退横期间 insets
//     变化同样不记。守护：screen=window 未测意图退横不记、
//     zone 已测意图退横不记（现状口径不变）。
// L-3 窗口未落竖快速再进横：意图退横后窗口始终横屏、快速再
//     进横同几何，第二轮必须各记一条（正常几何行/mismatch
//     行/未测行均然），轮次以意图退横为界、去重不得跨轮吞行。
//     守护：同一轮内同几何重复触发仍去重不重复记。
// L-4 pending 期间 zone 回 0：mismatch 未落定时 zone 回 0x0
//     或单边 0 不是纠正，不得吞 pending；退横（意图退横或
//     窗口转竖）仍补记原实测 mismatch 恰一条，久等后退横
//     总数仍恰一条。守护：回 0 后测到正确值再退横不补记；
//     回 0 后测到新 mismatch 退横只补新值恰一条。
//
// ==== 异常用例覆盖表（round3）====
// 卸载   pending 未落定卸载          L-1-卸载补记
// 卸载   pending+zone回0后卸载      L-1-回零后卸载补记
// 卸载   纠正后/已落定/无pending卸载 L-1 守护三条
// 卸载   意图退横已补记后卸载        L-1-已补记卸载不重复
// 意图退横 未测+screen≠window       L-2-意图退横不记伪行
// 意图退横 期间 insets 变化          L-2-意图退横期间insets不记
// 意图退横 screen=window/已测（守护）L-2 守护两条
// 再进横 窗口未落竖同几何正常行      L-3-未落竖再进横正常行各一条
// 再进横 窗口未落竖同 mismatch       L-3-未落竖再进横mismatch各一条
// 再进横 未测+screen≠window         L-3-未落竖再进横未测行各一条
// 再进横 同轮重复触发（守护）        L-3-同轮去重不重复
// 回0    pending期间回0x0退横       L-4-回零退横仍补记
// 回0    pending期间单边0窗口转竖    L-4-单边零窗口转竖仍补记
// 回0    回0久等后退横               L-4-回零久等退横恰一条
// 回0    回0后纠正/新mismatch（守护）L-4 守护两条
const toggleIntent = async (u: any) => {
  // 只翻意图（desired），窗口尺寸不变：意图退横窗口未落竖 /
  // 窗口未落竖快速再进横的共同动作
  await fireEvent.press(u.getByTestId("player-ctl-fullscreen"));
  await flush();
  await settleLock();
};
const unmountPlayer = async (u: any) => {
  await act(async () => { u.unmount(); });
  await flush();
};

describe("L-1 卸载时pending mismatch补记一条（round3，含守护）", () => {
  it("L-1-卸载补记：zone=837x471未落定100ms卸载，补记mismatch恰一条且定时不再补", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, LAND_W, 471);
    await advance(100);
    expect(mismatchLogs().length).toBe(0);
    await unmountPlayer(u);
    const mm = mismatchLogs();
    expect(mm.length).toBe(1);
    expect(mm[0]).toContain(`窗口=${LAND_W}x${LAND_H}`);
    expect(mm[0]).toContain("zone=837x471");
    await advance(1000);
    expect(mismatchLogs().length).toBe(1);
  });

  it("L-1-回零后卸载补记：pending期间zone回0x0后卸载，仍补记原mismatch恰一条", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, LAND_W, 471);
    await advance(100);
    await fireZoneLayout(u, 0, 0);
    await advance(100);
    await unmountPlayer(u);
    const mm = mismatchLogs();
    expect(mm.length).toBe(1);
    expect(mm[0]).toContain("zone=837x471");
    await advance(1000);
    expect(mismatchLogs().length).toBe(1);
  });

  it("L-1-纠正后卸载不补记（守护）：mismatch被正确实测纠正后卸载，不补记瞬时值", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, LAND_W, 471);
    await advance(100);
    await fireZoneLayout(u, LAND_W, LAND_H);
    await advance(100);
    await unmountPlayer(u);
    await advance(1000);
    expect(mismatchLogs().length).toBe(0);
    expect(geoLogs().some((m) => m.includes("zone=837x471"))).toBe(false);
  });

  it("L-1-已落定卸载不重复（守护）：mismatch持续650ms已落定记一条，卸载不再补第二条", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, LAND_W, 471);
    await advance(650);
    expect(mismatchLogs().length).toBe(1);
    await unmountPlayer(u);
    await advance(1000);
    expect(mismatchLogs().length).toBe(1);
  });

  it("L-1-无pending卸载不多记（守护）：正常几何卸载不新增横屏几何行", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, LAND_W, LAND_H);
    const before = geoLogs().length;
    await unmountPlayer(u);
    await advance(1000);
    expect(geoLogs().length).toBe(before);
    expect(mismatchLogs().length).toBe(0);
  });

  it("L-1-已补记卸载不重复（守护）：意图退横已补记一条后卸载（窗口未落竖），仍恰一条", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, LAND_W, 471);
    await advance(100);
    await toggleIntent(u);
    expect(mismatchLogs().length).toBe(1);
    await unmountPlayer(u);
    await advance(1000);
    expect(mismatchLogs().length).toBe(1);
  });
});

describe("L-2 意图退横+zone未测+screen≠window不多记伪几何行（round3，含守护）", () => {
  it("L-2-意图退横不记伪行：窗口700x320/screen837x388未测，意图退横窗口未落竖不新增几何行", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u, 700, 320, LAND_W, LAND_H);
    const before = geoLogs();
    expect(before.length).toBeGreaterThanOrEqual(1);
    expect(before[before.length - 1]).toContain("zone=未测");
    expect(before[before.length - 1]).toContain(`geo=${LAND_W}x${LAND_H}`);
    await toggleIntent(u);
    const logs = geoLogs();
    expect(logs.length).toBe(before.length);
    expect(logs.some((m) => m.includes("geo=700x320"))).toBe(false);
    // 窗口随后真落竖也不补伪行
    await setWindowScreen(390, 844);
    expect(geoLogs().length).toBe(before.length);
  });

  it("L-2-意图退横期间insets不记：未测+screen≠window意图退横后insets变化，仍不新增几何行", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u, 700, 320, LAND_W, LAND_H);
    const before = geoLogs().length;
    await toggleIntent(u);
    await setInsets({ top: 0, left: 44, bottom: 21, right: 34 });
    expect(geoLogs().length).toBe(before);
    expect(geoLogs().some((m) => m.includes("geo=700x320"))).toBe(false);
  });

  it("L-2-screen等于window不记（守护）：窗口=screen=837x388未测意图退横，不新增几何行", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    const before = geoLogs().length;
    await toggleIntent(u);
    expect(geoLogs().length).toBe(before);
  });

  it("L-2-已测意图退横不记（守护）：窗口700x320/screen837x388 zone=700x320已测，意图退横不新增几何行", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u, 700, 320, LAND_W, LAND_H);
    await fireZoneLayout(u, 700, 320);
    const before = geoLogs().length;
    await toggleIntent(u);
    expect(geoLogs().length).toBe(before);
    expect(mismatchLogs().length).toBe(0);
  });
});

describe("L-3 窗口未落竖快速再进横同几何第二轮各记一条（round3，含守护）", () => {
  it("L-3-未落竖再进横正常行各一条：同几何意图退横再进横两轮，正常行每轮各新增一条", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, LAND_W, LAND_H);
    const round1 = geoLogs().length;
    expect(geoLogs()[round1 - 1]).toContain(`zone=${LAND_W}x${LAND_H}`);
    for (let round = 2; round <= 3; round++) {
      await toggleIntent(u); // 意图退横，窗口未落竖
      expect(geoLogs().length).toBe(round1 + round - 2);
      await toggleIntent(u); // 快速再进横，同几何
      const logs = geoLogs();
      expect(logs.length).toBe(round1 + round - 1);
      expect(logs[logs.length - 1]).toContain(`窗口=${LAND_W}x${LAND_H}`);
      expect(logs[logs.length - 1]).toContain(`zone=${LAND_W}x${LAND_H}`);
      expect(logs[logs.length - 1]).toContain("zoneMeasured=1");
    }
    expect(mismatchLogs().length).toBe(0);
  });

  it("L-3-未落竖再进横mismatch各一条：同mismatch意图退横补记、未落竖再进横未落定再退横，每轮各一条", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, LAND_W, 471);
    await advance(100);
    await toggleIntent(u); // 第一轮意图退横补记
    expect(mismatchLogs().length).toBe(1);
    await toggleIntent(u); // 窗口未落竖快速再进横，zone 仍 837x471
    await advance(100);
    // 第二轮 mismatch 重新走未落定，不得立即记、不得被去重吞
    expect(mismatchLogs().length).toBe(1);
    await toggleIntent(u); // 第二轮意图退横补记
    const mm = mismatchLogs();
    expect(mm.length).toBe(2);
    expect(mm[1]).toContain(`窗口=${LAND_W}x${LAND_H}`);
    expect(mm[1]).toContain("zone=837x471");
    await advance(1000);
    expect(mismatchLogs().length).toBe(2);
  });

  it("L-3-未落竖再进横未测行各一条：窗口700x320/screen837x388未测，意图退横不记伪行、再进横记第二轮未测行", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u, 700, 320, LAND_W, LAND_H);
    const round1 = geoLogs().length;
    expect(geoLogs()[round1 - 1]).toContain("zone=未测");
    await toggleIntent(u);
    expect(geoLogs().length).toBe(round1);
    await toggleIntent(u);
    const logs = geoLogs();
    expect(logs.length).toBe(round1 + 1);
    expect(logs[logs.length - 1]).toContain("窗口=700x320");
    expect(logs[logs.length - 1]).toContain(`geo=${LAND_W}x${LAND_H}`);
    expect(logs[logs.length - 1]).toContain("zone=未测");
    expect(logs[logs.length - 1]).toContain("zoneMeasured=0");
    expect(logs.some((m) => m.includes("geo=700x320"))).toBe(false);
  });

  it("L-3-同轮去重不重复（守护）：同轮内同zone重复上报+同值insets重设，不新增几何行", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, LAND_W, LAND_H);
    const before = geoLogs().length;
    await fireZoneLayout(u, LAND_W, LAND_H);
    await setInsets({ top: 0, left: 0, bottom: 0, right: 0 });
    await advance(1000);
    expect(geoLogs().length).toBe(before);
  });
});

describe("L-4 pending期间zone回0不吞mismatch退横仍补记（round3，含守护）", () => {
  it("L-4-回零退横仍补记：zone=837x471未落定回0x0，意图退横补记原mismatch恰一条", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, LAND_W, 471);
    await advance(100);
    await fireZoneLayout(u, 0, 0);
    await advance(100);
    await toggleIntent(u);
    const mm = mismatchLogs();
    expect(mm.length).toBe(1);
    expect(mm[0]).toContain(`窗口=${LAND_W}x${LAND_H}`);
    expect(mm[0]).toContain("zone=837x471");
    await setWindowScreen(390, 844);
    await advance(1000);
    expect(mismatchLogs().length).toBe(1);
  });

  it("L-4-单边零窗口转竖仍补记：zone=837x471未落定回837x0，窗口直接转竖补记原mismatch恰一条", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, LAND_W, 471);
    await advance(100);
    await fireZoneLayout(u, LAND_W, 0);
    await advance(100);
    await setWindowScreen(390, 844);
    const mm = mismatchLogs();
    expect(mm.length).toBe(1);
    expect(mm[0]).toContain(`窗口=${LAND_W}x${LAND_H}`);
    expect(mm[0]).toContain("zone=837x471");
    await advance(1000);
    expect(mismatchLogs().length).toBe(1);
  });

  it("L-4-回零久等退横恰一条：回0x0后等1000ms再退横，mismatch总数恰一条不丢不重", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, LAND_W, 471);
    await advance(100);
    await fireZoneLayout(u, 0, 0);
    await advance(1000);
    await exitLandscape(u);
    const mm = mismatchLogs();
    expect(mm.length).toBe(1);
    expect(mm[0]).toContain("zone=837x471");
    await advance(1000);
    expect(mismatchLogs().length).toBe(1);
  });

  it("L-4-回零后纠正不补记（守护）：回0x0后测到正确837x388再退横，不补记旧mismatch", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, LAND_W, 471);
    await advance(100);
    await fireZoneLayout(u, 0, 0);
    await advance(100);
    await fireZoneLayout(u, LAND_W, LAND_H);
    await advance(100);
    await exitLandscape(u);
    await advance(1000);
    expect(mismatchLogs().length).toBe(0);
    expect(geoLogs().some((m) => m.includes("zone=837x471"))).toBe(false);
  });

  it("L-4-回零后新mismatch只补新值（守护）：回0x0后测到837x500未落定退横，只补新值恰一条", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, LAND_W, 471);
    await advance(100);
    await fireZoneLayout(u, 0, 0);
    await advance(100);
    await fireZoneLayout(u, LAND_W, 500);
    await advance(100);
    await exitLandscape(u);
    const mm = mismatchLogs();
    expect(mm.length).toBe(1);
    expect(mm[0]).toContain("zone=837x500");
    await advance(1000);
    expect(mismatchLogs().length).toBe(1);
  });
});

// ==== 横屏日志复审 Low-1（2027-01-02，分数 dp 跨容差被舍入
// 元组去重吞掉）====
// 只 QA 写用例，禁止改业务代码；核心三条修前红、守护两条修前绿。
// 场景：窗口 837x388（期望 zone=837x388），zone 宽 839.0 与
// 期望差恰 2.0dp 不算 mismatch，正常行已记；再报 839.4 差
// 2.4dp>2 应算 mismatch，但两者舍入同为 839，去重元组相同，
// mismatch 被吞、永不落定记、退横也不补记——证据丢失。
// 完成条件：跨容差的分数 dp 变化不得被舍入去重吞：
// ① 839.0->839.4 持续约 600ms 落定记 mismatch 恰一条（未落
//    定前不立即记）；② 未落定时退横立即补记恰一条、定时不再
//    补；③ 反向 839.4（已落定记 mismatch）->839.0 必须新记
//    一行正常行（末行无 zoneMismatch=1），不得因舍入同元组
//    吞掉、让末行停留在旧 mismatch 误导对账；④ 亚 dp 同侧
//    变化不重复记：正常侧 839.0->838.6、mismatch 侧
//    839.4->839.49 均不新增行（守护：修复不得以原始浮点值
//    入元组换取跨容差不吞、却让亚 dp 抖动刷行）。
// zone 行内显示仍为舍入值 zone=839x388（本批不改显示口径），
// 跨容差新行以行数新增 + zoneMismatch 标记区分。
//
// ==== 异常用例覆盖表（Low-1）====
// 分数dp 839.0->839.4 落定          L5-分数dp跨容差落定记
// 分数dp 839.0->839.4 未落定退横     L5-分数dp跨容差退横补记
// 分数dp 839.4已落定->839.0 反向     L5-分数dp反向回正常新记行
// 亚dp   正常侧 839.0->838.6（守护） L5-亚dp正常侧不重复
// 亚dp   mismatch侧 839.4->839.49（守护）L5-亚dpMismatch侧不重复
describe("L5 分数dp跨容差不被舍入元组去重吞（复审Low-1，含守护）", () => {
  it("L5-分数dp跨容差落定记：zone宽839.0正常行已记后报839.4，约600ms落定记mismatch恰一条", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, 839.0, LAND_H);
    await advance(1000);
    // 差恰 2.0dp：正常行已记、无 mismatch
    expect(mismatchLogs().length).toBe(0);
    let logs = geoLogs();
    expect(logs[logs.length - 1]).toContain(`窗口=${LAND_W}x${LAND_H}`);
    expect(logs[logs.length - 1]).toContain(`zone=839x${LAND_H}`);
    expect(logs[logs.length - 1]).not.toContain("zoneMismatch=1");
    const before = logs.length;
    await fireZoneLayout(u, 839.4, LAND_H);
    // 差 2.4dp>2：走落定，不得立即记
    await advance(100);
    expect(mismatchLogs().length).toBe(0);
    await advance(600);
    const mm = mismatchLogs();
    expect(mm.length).toBe(1);
    expect(mm[0]).toContain(`窗口=${LAND_W}x${LAND_H}`);
    expect(mm[0]).toContain(`zone=839x${LAND_H}`);
    expect(mm[0]).toContain(BASIS);
    logs = geoLogs();
    expect(logs.length).toBe(before + 1);
    expect(logs[logs.length - 1]).toContain("zoneMismatch=1");
  });

  it("L5-分数dp跨容差退横补记：839.0后报839.4未落定100ms退横，立即补记mismatch恰一条且定时不再补", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, 839.0, LAND_H);
    await advance(1000);
    expect(mismatchLogs().length).toBe(0);
    await fireZoneLayout(u, 839.4, LAND_H);
    await advance(100);
    expect(mismatchLogs().length).toBe(0);
    await exitLandscape(u);
    const mm = mismatchLogs();
    expect(mm.length).toBe(1);
    expect(mm[0]).toContain(`窗口=${LAND_W}x${LAND_H}`);
    expect(mm[0]).toContain(`zone=839x${LAND_H}`);
    await advance(1000);
    expect(mismatchLogs().length).toBe(1);
  });

  it("L5-分数dp反向回正常新记行：839.4落定记mismatch后报839.0，新记正常行恰一条且末行无mismatch", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, 839.4, LAND_H);
    await advance(650);
    expect(mismatchLogs().length).toBe(1);
    const before = geoLogs().length;
    await fireZoneLayout(u, 839.0, LAND_H);
    await advance(1000);
    const logs = geoLogs();
    expect(logs.length).toBe(before + 1);
    expect(logs[logs.length - 1]).toContain(`窗口=${LAND_W}x${LAND_H}`);
    expect(logs[logs.length - 1]).toContain(`zone=839x${LAND_H}`);
    expect(logs[logs.length - 1]).not.toContain("zoneMismatch=1");
    expect(mismatchLogs().length).toBe(1);
  });

  it("L5-亚dp正常侧不重复（守护）：839.0正常行后报838.6仍在容差内，不新增几何行", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, 839.0, LAND_H);
    await advance(1000);
    const before = geoLogs().length;
    expect(mismatchLogs().length).toBe(0);
    await fireZoneLayout(u, 838.6, LAND_H);
    await advance(1000);
    expect(geoLogs().length).toBe(before);
    expect(mismatchLogs().length).toBe(0);
  });

  it("L5-亚dpMismatch侧不重复（守护）：839.4落定记mismatch后报839.49仍超容差，不新增几何行", async () => {
    const u = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, 839.4, LAND_H);
    await advance(650);
    expect(mismatchLogs().length).toBe(1);
    const before = geoLogs().length;
    await fireZoneLayout(u, 839.49, LAND_H);
    await advance(1000);
    expect(geoLogs().length).toBe(before);
    expect(mismatchLogs().length).toBe(1);
  });
});
