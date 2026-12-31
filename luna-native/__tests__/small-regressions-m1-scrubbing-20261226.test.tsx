// QA 用例（2026-12-26 小退步消减复审 r2 M1；报告
// ~/workspace/proactivity/2026-12-26-small-regressions/review-r2.md）。
// QA 先行修前红，只改测试，Developer 照报告「修法」1-3 改代码：
//  ① 快速点按抬手即清 scrubbing，不滞留默认 130ms。
//     ⚠️ QA 实测：报告修法「Pressable 加 minPressDuration={0}
//     +delayPressOut={0}」在 RN 0.88 无效——Pressable 不接受/
//     不转发这两 prop（Pressable.js config 无此二字段、
//     Pressable.d.ts 无此二 prop，传了只落 restProps 被忽略）；
//     临时套用报告修法①②③实测 7/8 绿、仅快速点按仍红，
//     业务代码已还原。Developer 须另选能达成「抬手即清」的
//     实现（如 Touchable* 内置 minPressDuration:0、自接
//     responder release/terminate），本套件只断言行为不断言实现；
//  ② 状态兜底：error/locked/isLive 置真时清 scrubbing（底栏
//     卸载吞 onPressOut 的全部入口），HUD 消失、自动隐藏恢复；
//  ③ move 守卫：未 grant/已 out/被兜底清后 onPressMove 不 seek。
// 观测口：scrubbing 中央时间 HUD 文本（duration=100、track 宽
// 200，x=100→「00:50 / 01:40」、x=150→「01:15 / 01:40」）+
// mockPlayer.currentTime 落点 + 底栏在场/自动隐藏。
// 拖动中置 error/locked/isLive 时故意不发 responderRelease，
// 模拟真机底栏卸载后 Pressability.reset() 吞 onPressOut。
// 守护型（修前应绿）用例名带「守护」。
import { act, cleanup, fireEvent, render } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { Dimensions } from "react-native";
import * as SafeArea from "react-native-safe-area-context";
import {
  PlayerPage,
  __setBufferSwitchMsForTest,
  __setFirstFrameSwitchMsForTest,
  __setSlowBufferMsForTest,
} from "../src/Player";
import { __resetOrientationControllerForTest } from "../src/orientation";
import { tr, trf } from "../src/i18n";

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
  await act(async () => { jest.advanceTimersByTime(ms); });
  await flush();
};

const SOURCES = [
  { id: "s1", name: "源A", api: "https://cms-a.example.com/api", enabled: true, isDefault: true },
  { id: "s2", name: "源B", api: "https://cms-b.example.com/api", enabled: true },
];
const vodItem: any = {
  id: "cms-601", cmsId: "601", title: "播放测试剧", poster: "",
  category: "电视剧", year: "2024", episodes: 3,
  cmsSourceApi: SOURCES[0].api, cmsSourceName: "源A",
  episodeUrls: [1, 2, 3].map((i) => `https://a.com/${i}.m3u8`),
};
const liveItem: any = {
  id: "live-cctv1", title: "CCTV-1 综合", poster: "", category: "直播",
  episodes: 1, episodeUrls: ["https://live.example.com/cctv1.m3u8"],
};
const playerElement = (item: any) => (
  <PlayerPage
    {...({
      item, launchTick: 0, selectedEpisode: 1, setSelectedEpisode: () => {},
      lang: "zh-CN",
      t: (k: string) => tr("zh-CN" as any, k),
      tf: (k: string, v: any) => trf("zh-CN" as any, k, v),
      prefs: {
        autoPlay: false, loopSingle: false, quality: "AUTO", speed: 1,
        subtitles: false, subtitleUrl: "",
      },
      setQuality: () => {}, setSpeed: () => {}, setAspect: () => {},
      videoSources: SOURCES, adultFilter: true, hideAdultSource: false,
      probes: { s2: { status: "ok", ms: 10, streamMs: 10, probedAt: Date.now() } },
      probe: jest.fn(), resumePosition: 0, related: [],
      onClose: () => {}, onSwitchSource: () => {}, onAutoSwitch: jest.fn(),
      onProgress: () => {}, onEndedMark: () => {}, onEpisodePlayed: () => {},
      onOpenRelated: () => {}, onGestureHintShown: () => {}, showToast: jest.fn(),
    } as any)}
  />
);
// 渲染点播并出画面（duration 落 100），返回 utils 与已布局的 track
const renderVodReady = async () => {
  const utils: any = await render(playerElement(vodItem));
  await flush();
  await emit("statusChange", { status: "readyToPlay" });
  await emit("playingChange", { isPlaying: true });
  await emit("timeUpdate", { currentTime: 1, bufferedPosition: 6 });
  await flush();
  const track = utils.getByLabelText("播放进度");
  await fireEvent(track, "layout", {
    nativeEvent: { layout: { width: 200, height: 20, x: 0, y: 0 } },
  });
  await flush();
  return { utils, track };
};
// Pressable 桥接事件（同 small-regressions touchTrack 口径）
const touchTrack = async (track: any, type: string, x: number, y = 10, pageX = x) => {
  const ts = Date.now();
  await fireEvent(track, type, {
    persist: () => {},
    // 真机 currentTarget 为 track 宿主；缺失时 Pressability
    // _receiveSignal 对 RESPONDER_RELEASE 直接 return（jest 假象）
    currentTarget: { measure: (cb: any) => cb(0, 0, 200, 20, 0, 0) },
    target: { measure: (cb: any) => cb(0, 0, 200, 20, 0, 0) },
    nativeEvent: {
      locationX: x, locationY: y, pageX, pageY: y, timestamp: ts,
      touches: [{ identifier: 0, locationX: x, locationY: y, pageX, pageY: y }],
      changedTouches: [{ identifier: 0, locationX: x, locationY: y, pageX, pageY: y }],
    },
    touchHistory: {
      touchBank: [{
        touchActive: type !== "responderRelease",
        startPageX: pageX, startPageY: y, currentPageX: pageX, currentPageY: y,
        startTimeStamp: ts, currentTimeStamp: ts,
      }],
      numberActiveTouches: type === "responderRelease" ? 0 : 1,
      indexOfSingleActiveTouch: 0, mostRecentTimeStamp: ts,
    },
  });
  await flush();
};
const hud = (utils: any) => utils.queryByText(/^\d{2}:\d{2} \/ \d{2}:\d{2}$/);
// 解锁走视频区 onAccessibilityAction（该 View 无 label，外层
// 「播放器」label 节点是其父，fireEvent 不向下冒泡，故按 handler 定位）
const unlock = async (utils: any) => {
  const out: any[] = [];
  const walk = (n: any) => {
    if (!n || typeof n !== "object") return;
    out.push(n);
    (n.children || []).forEach(walk);
  };
  walk(utils.container);
  const zone = out.find((n) => typeof n.props?.onAccessibilityAction === "function");
  expect(zone).toBeTruthy();
  await fireEvent(zone, "accessibilityAction", {
    nativeEvent: { actionName: "unlock" },
  });
  await flush();
};

const mockInsets = (SafeArea as any).useSafeAreaInsets() as any;
beforeEach(async () => {
  useFake();
  Dimensions.set({
    window: { width: 390, height: 844, scale: 2, fontScale: 1 },
    screen: { width: 390, height: 844, scale: 2, fontScale: 1 },
  } as any);
  Object.assign(mockInsets, { top: 0, left: 0, bottom: 0, right: 0 });
  Object.keys(mockListeners).forEach((k) => delete mockListeners[k]);
  mockPlayer.currentTime = 0;
  mockPlayer.duration = 100;
  mockPlayer.play.mockClear(); mockPlayer.pause.mockClear(); mockPlayer.replace.mockClear();
  __resetOrientationControllerForTest();
  __setSlowBufferMsForTest(60000);
  __setFirstFrameSwitchMsForTest(60000);
  __setBufferSwitchMsForTest(60000);
  (globalThis as any).fetch = jest.fn(async () => ({
    ok: true, status: 200, json: async () => ({}), text: async () => "",
  }));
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

describe("M1 守护：正常拖动 seek/HUD/释放清不被修法破坏", () => {
  it("守护 grant→move→release：拖动只显HUD目标不落位、松手落75、释放后HUD消失", async () => {
    const { utils, track } = await renderVodReady();
    await touchTrack(track, "responderGrant", 100);
    expect(mockPlayer.currentTime).toBe(0); // 2026-12-31：grant 不 seek（旧 seek-on-grant 已废）
    expect([].concat(hud(utils)?.props?.children).join("")).toBe("00:50 / 01:40");
    await touchTrack(track, "responderMove", 150);
    expect(mockPlayer.currentTime).toBe(0); // move 不逐帧 seek/刷日志
    expect([].concat(hud(utils)?.props?.children).join("")).toBe("01:15 / 01:40");
    await touchTrack(track, "responderRelease", 150);
    expect(mockPlayer.currentTime).toBe(75); // 松手落位一次
    await advance(200);
    expect(hud(utils)).toBeNull();
    expect(mockPlayer.currentTime).toBe(75);
  });
});

describe("M1② 拖动中底栏卸载（不发 release）：error/locked/isLive 清 scrubbing", () => {
  it("拖动中 error：HUD消失（不常驻失败页）、底栏卸载", async () => {
    const { utils, track } = await renderVodReady();
    await touchTrack(track, "responderGrant", 100);
    expect(hud(utils)).toBeTruthy();
    // 拖动中途报错：底栏整棵卸载，真机 onPressOut 被 reset 吞掉，
    // 此处故意不发 responderRelease 复现该路径
    await emit("statusChange", { status: "error", error: { message: "boom" } });
    await flush();
    expect(utils.queryByTestId("player-bottom-bar")).toBeNull();
    expect(hud(utils)).toBeNull();
  });

  it("拖动中 locked：HUD消失、底栏卸载；解锁后自动隐藏恢复（3秒淡出）", async () => {
    const { utils, track } = await renderVodReady();
    // 拖动中顶栏隐藏、更多入口不可达：先开更多抽屉再 grant，
    // 保留「locked 清 scrubbing」状态守卫（单指拖动时本就点不到锁屏）
    await fireEvent.press(utils.getByLabelText("更多"));
    await flush();
    await touchTrack(track, "responderGrant", 100);
    expect(hud(utils)).toBeTruthy();
    await fireEvent.press(utils.getByLabelText("锁定"));
    await flush();
    expect(utils.queryByTestId("player-bottom-bar")).toBeNull();
    expect(hud(utils)).toBeNull();
    // 解锁（读屏动作口径）：scrubbing 已清则播放中 3 秒自动隐藏；
    // 卡死 true 时 effect 强制 controlsVisible，底栏永不淡出
    await unlock(utils);
    expect(utils.queryByTestId("player-bottom-bar")).toBeTruthy();
    await advance(3100);
    expect(utils.queryByTestId("player-bottom-bar")).toBeNull();
    expect(hud(utils)).toBeNull();
  });

  it("拖动中切 isLive：HUD消失、进度行卸载", async () => {
    const { utils, track } = await renderVodReady();
    await touchTrack(track, "responderGrant", 100);
    expect(hud(utils)).toBeTruthy();
    await act(async () => { utils.rerender(playerElement(liveItem)); });
    await flush();
    expect(utils.queryByLabelText("播放进度")).toBeNull();
    expect(hud(utils)).toBeNull();
  });
});

describe("M1① 快速点按：抬手即清，不滞留 minPressDuration 130ms", () => {
  it("grant 后立即 release（<130ms、不推进定时器）：seek 落50 且 HUD 当即消失", async () => {
    const { utils, track } = await renderVodReady();
    await touchTrack(track, "responderGrant", 100);
    expect(hud(utils)).toBeTruthy();
    await touchTrack(track, "responderRelease", 100);
    // 不 advance：默认 minPressDuration=130 时 onPressOut 被延迟，
    // 手指已抬起 HUD 仍滞留；minPressDuration=0 时当即清
    expect(mockPlayer.currentTime).toBe(50);
    expect(hud(utils)).toBeNull();
  });
});

describe("M1③ move 守卫：未 grant/已 out/被兜底清后 move 不 seek", () => {
  it("未 grant 直接 move：不 seek、不出 HUD", async () => {
    const { utils, track } = await renderVodReady();
    await touchTrack(track, "responderMove", 150);
    expect(mockPlayer.currentTime).toBe(0);
    expect(hud(utils)).toBeNull();
  });

  it("terminate（系统中断）清后 move 续发：不 seek、HUD 不复活", async () => {
    const { utils, track } = await renderVodReady();
    await touchTrack(track, "responderGrant", 100);
    await touchTrack(track, "responderMove", 150);
    expect(mockPlayer.currentTime).toBe(0); // 拖动中不落位
    expect(hud(utils)).toBeTruthy();
    // PanResponder 无 press-rect deactivate；等价清 scrubbing 入口为
    // terminate（来电/系统手势抢占）：取消拖动不落位、HUD 消失
    await touchTrack(track, "responderTerminate", 150);
    expect(mockPlayer.currentTime).toBe(0);
    expect(hud(utils)).toBeNull();
    // 清后未重新 grant 直接 move：守卫须拦下，不 seek 不复活 HUD
    await touchTrack(track, "responderMove", 100);
    expect(mockPlayer.currentTime).toBe(0);
    expect(hud(utils)).toBeNull();
  });

  it("拖动中 locked 兜底清后解锁、未重新 grant 直接 move：不 seek", async () => {
    const { utils, track } = await renderVodReady();
    await fireEvent.press(utils.getByLabelText("更多"));
    await flush();
    await touchTrack(track, "responderGrant", 100);
    expect(mockPlayer.currentTime).toBe(0); // grant 只显目标不落位
    expect(hud(utils)).toBeTruthy();
    await fireEvent.press(utils.getByLabelText("锁定"));
    await flush();
    await unlock(utils);
    const track2 = utils.getByLabelText("播放进度");
    await fireEvent(track2, "layout", {
      nativeEvent: { layout: { width: 200, height: 20, x: 0, y: 0 } },
    });
    await flush();
    await touchTrack(track2, "responderMove", 150);
    expect(mockPlayer.currentTime).toBe(0); // 兜底清后 move 不 seek（旧落点50口径已废）
    expect(hud(utils)).toBeNull();
  });
});
