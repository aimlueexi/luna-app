// QA 修前红用例（2026-12-26 批C 播放状态机，整体方案不变量四）：
// S12 缓冲期 seek（2026-12-26 原口径排队，2026-12-31 Lu 拍板改立即执行，
//     CR-20261231 第一批；本文件 S12 已按新口径更新，守护意图保留）；S13 旋转 pending 控件禁用；
//     S17 直播边缘恢复（断流重连/边缘追赶，意图优先：暂停不自动）；
//     锁屏会话级（切集/切源不解锁，换片/退出播放器重进解锁）。
// 只写测试不改业务代码。守护型（修前应绿）用例名带「守护」。
//
// 给 Developer 的可测契约：
// S12（2026-12-31 新口径）：
// - buffering 期 seek 立即执行：双击 ±10 立即改 player.currentTime
//   并累积；进度条拖动 move 只更新显示、松手落位一次（缓冲中亦然）；
//   出画面后不得重复执行已落位 seek。钳制 [0,duration]。
// - seek 不绑 attempt 作废：已立即落位；切集后旧集 seek 不得污染
//   新集位置；error 后 ready 不得二次执行。直播 seek 仍拒绝
//   （守护）。暂停意图下 seek 只落位不顺带自动播放（意图优先）。
// S13：
// - 方向锁 pending（desired≠confirmed 或 lock 在途）期间，除全屏
//   toggle 钮外播放器控件一律禁用：中心暂停/播放、上一集/下一集、
//   字幕/画质/倍速/选集/资源、锁定、返回须带 disabled 或
//   accessibilityState.disabled，且点按无效（不只靠属性，同 tick
//   直达 handler 也不得执行）；手势双击 seek 与进度条拖动同样无效。
// - 全屏 toggle 本身不禁用：pending 期连点仍合并意图（L02 既有
//   口径不退步），在途 lock 仍 ≤1。pending 落定（成功或失败回滚）
//   后控件恢复可用。进横、退横 pending 同口径。
// S17：
// - 直播播放意图下断流（statusChange error）：自动重连同一流
//   （player.replace 同一 uri 重载，非只 play），10 秒内发起；
//   重连成功（readyToPlay）后错误层不残留、计数清零，下次断流
//   仍可自动重连。连续断流自动重连上限 3 次，超限落失败态
//   （失败文案在场）等待手动重试，不得无限重连烧流量。
// - 直播边缘追赶：播放位置远落后直播边缘（bufferedPosition 与
//   currentTime 差 ≥60 秒）且持续缓冲时，10 秒内追赶到边缘附近
//   （currentTime 跳到 bufferedPosition-10 以内）或 replace 重载
//   同一流，二者居一。
// - 意图优先：用户暂停后断流/落后边缘均不自动重连、不自动追赶、
//   不自动 play。正常短暂缓冲后恢复不得误触发重连（守护）。
// 锁屏会话级（整体方案 §4.1/§9.2，Lu 定会话级）：
// - 切集、切源不解锁；换片解锁；退出播放器（卸载）后重进同一片
//   （launchTick 递增，App 既有口径）解锁，不得残留锁屏。
// CI 稳定：假时钟推进、条件等待语义（flush/advance），无真实 sleep。
import { act, cleanup, fireEvent, render } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { Dimensions } from "react-native";
import * as SafeArea from "react-native-safe-area-context";
import * as ScreenOrientation from "expo-screen-orientation";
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

const lockAsync = (ScreenOrientation as any).lockAsync as jest.Mock<any>;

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
const gestureZone = (utils: any) =>
  walkAll(utils).find(
    (n) => n.props?.onResponderGrant && n.props?.onResponderMove && !n.props?.accessibilityLabel,
  );
const touch = async (zone: any, type: string, x: number, y = 200) => {
  const ts = Date.now();
  await fireEvent(zone, type, {
    // H1 后进度 track 为 Pressable，Pressability 会调 event.persist()；手势区多此字段无害
    persist: () => {},
    nativeEvent: {
      locationX: x, locationY: y, pageX: x, pageY: y, timestamp: ts,
      touches: [{ identifier: 0, locationX: x, locationY: y, pageX: x, pageY: y }],
      changedTouches: [{ identifier: 0, locationX: x, locationY: y, pageX: x, pageY: y }],
    },
    touchHistory: {
      touchBank: [{
        touchActive: type !== "responderRelease",
        startPageX: x, startPageY: y, currentPageX: x, currentPageY: y,
        startTimeStamp: ts, currentTimeStamp: ts,
      }],
      numberActiveTouches: type === "responderRelease" ? 0 : 1,
      indexOfSingleActiveTouch: 0,
      mostRecentTimeStamp: ts,
    },
  });
};
const tapZone = async (utils: any, x: number) => {
  const zone = gestureZone(utils);
  await touch(zone, "responderGrant", x);
  await touch(zone, "responderRelease", x);
};
const doubleTap = async (utils: any, x = 280) => {
  await tapZone(utils, x);
  await tapZone(utils, x);
  await flush();
};
const isDisabled = (node: any): boolean =>
  node?.props?.disabled === true || node?.props?.accessibilityState?.disabled === true;

const SOURCES = [
  { id: "s1", name: "源A", api: "https://cms-a.example.com/api", enabled: true, isDefault: true },
  { id: "s2", name: "源B", api: "https://cms-b.example.com/api", enabled: true },
];
type Opts = {
  ep?: number; live?: boolean; launchTick?: number;
  itemId?: string; title?: string; sourceApi?: string;
};
const renderPlayer = async (opts: Opts = {}) => {
  const cur: any = {
    ep: 1, live: false, launchTick: 0,
    itemId: "cms-601", title: "播放测试剧", sourceApi: SOURCES[0].api,
    ...opts,
  };
  const onAutoSwitch: any = jest.fn();
  const showToast: any = jest.fn();
  const build = () => {
    const item: any = cur.live
      ? { id: "live-cctv1", title: "CCTV-1 综合", poster: "", category: "直播", episodes: 1, episodeUrls: ["https://live.example.com/cctv1.m3u8"] }
      : {
          id: cur.itemId, cmsId: "601", title: cur.title, poster: "", category: "电视剧",
          year: "2024", episodes: 3, cmsSourceApi: cur.sourceApi, cmsSourceName: "源A",
          episodeUrls: [1, 2, 3].map((n) => `https://a.com/${n}.m3u8`),
        };
    return (
      <PlayerPage
        {...({
          item, launchTick: cur.launchTick, selectedEpisode: cur.ep,
          setSelectedEpisode: (n: number) => { cur.ep = n; },
          lang: "zh-CN",
          t: (k: string) => tr("zh-CN" as any, k),
          tf: (k: string, v: any) => trf("zh-CN" as any, k, v),
          prefs: { autoPlay: false, loopSingle: false, quality: "AUTO", speed: 1, subtitles: false, subtitleUrl: "" },
          setQuality: () => {}, setSpeed: () => {}, setAspect: () => {},
          videoSources: SOURCES, adultFilter: true, hideAdultSource: false,
          probes: { s2: { status: "ok", ms: 10, streamMs: 10, probedAt: Date.now() } },
          probe: jest.fn(), resumePosition: 0, related: [],
          onClose: () => {}, onSwitchSource: () => {}, onAutoSwitch,
          onProgress: () => {}, onEndedMark: () => {}, onEpisodePlayed: () => {},
          onOpenRelated: () => {}, onGestureHintShown: () => {}, showToast,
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
  return { utils, onAutoSwitch, rerenderWith, showToast, cur };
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
  mockPlayer.bufferedPosition = 0;
  mockPlayer.play.mockClear(); mockPlayer.pause.mockClear(); mockPlayer.replace.mockClear();
  lockAsync.mockClear();
  lockAsync.mockImplementation(async () => {});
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

const enterBuffering = async (atSeconds = 20) => {
  await emit("statusChange", { status: "readyToPlay" });
  mockPlayer.currentTime = atSeconds;
  await emit("statusChange", { status: "loading" });
  await flush();
};
const exitBuffering = async () => {
  await emit("statusChange", { status: "readyToPlay" });
  await flush();
};

// ================= S12 缓冲期 seek 立即执行（2026-12-31 新口径） =================
describe("S12 缓冲期 seek 立即执行（2026-12-31 Lu 拍板，取代排队）", () => {
  it("S12a 缓冲期双击快进10立即落位，出画面后不重复执行", async () => {
    const { utils } = await renderPlayer();
    await enterBuffering(20);
    await doubleTap(utils, 280);
    expect(mockPlayer.currentTime).toBe(30); // 缓冲中立即落位
    await exitBuffering();
    expect(mockPlayer.currentTime).toBe(30); // 出画面不二次执行
    // 重复 ready 不得重复执行已落位 seek
    mockPlayer.currentTime = 35;
    await exitBuffering();
    expect(mockPlayer.currentTime).toBe(35);
  });

  it("S12b 缓冲期两次双击快进累积立即落位 +20，出画面不重复", async () => {
    const { utils } = await renderPlayer();
    await enterBuffering(20);
    await doubleTap(utils, 280);
    expect(mockPlayer.currentTime).toBe(30);
    await doubleTap(utils, 280);
    expect(mockPlayer.currentTime).toBe(40); // 累积立即落位
    await exitBuffering();
    expect(mockPlayer.currentTime).toBe(40);
  });

  it("S12c 缓冲期进度条拖动：move 不落位、松手立即落到拖动目标", async () => {
    const { utils } = await renderPlayer();
    await enterBuffering(20);
    const track = utils.getByLabelText("播放进度");
    await fireEvent(track, "layout", { nativeEvent: { layout: { width: 200, height: 36, x: 0, y: 0 } } });
    await touch(track, "responderGrant", 150, 10);
    await touch(track, "responderMove", 150, 10);
    expect(mockPlayer.currentTime).toBe(20); // move 只更新显示不落位/不刷 seek
    await touch(track, "responderRelease", 150, 10);
    await flush();
    expect(mockPlayer.currentTime).toBe(75); // 松手立即落位 150/200*100=75（缓冲中亦然）
    await exitBuffering();
    expect(mockPlayer.currentTime).toBe(75); // 出画面不重复执行
  });

  it("S12d 缓冲 seek 立即落旧集，切集后不污染新集位置", async () => {
    const { utils, rerenderWith } = await renderPlayer();
    await enterBuffering(20);
    await doubleTap(utils, 280);
    expect(mockPlayer.currentTime).toBe(30); // 立即落旧集
    await rerenderWith({ ep: 2 });
    mockPlayer.currentTime = 0;
    await exitBuffering();
    expect(mockPlayer.currentTime).toBe(0); // 旧集 seek 不得污染新集
  });

  it("S12e 缓冲 seek 立即落位，error 后 ready 不二次执行", async () => {
    const { utils } = await renderPlayer();
    await enterBuffering(20);
    await doubleTap(utils, 280);
    expect(mockPlayer.currentTime).toBe(30); // 立即落位
    await emit("statusChange", { status: "error", error: { message: "boom" } });
    await flush();
    await exitBuffering();
    expect(mockPlayer.currentTime).toBe(30); // 不二次执行、不回退
  });

  it("S12f 暂停意图下缓冲 seek 立即落位但不自动播放", async () => {
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    mockPlayer.currentTime = 20;
    await fireEvent.press(utils.getByLabelText("暂停"));
    await flush();
    mockPlayer.play.mockClear();
    await emit("statusChange", { status: "loading" });
    await flush();
    await doubleTap(utils, 280);
    expect(mockPlayer.currentTime).toBe(30); // 立即落位
    await exitBuffering();
    expect(mockPlayer.currentTime).toBe(30);
    expect(mockPlayer.play).not.toHaveBeenCalled(); // 意图优先：暂停不被 seek 顺带解除
  });

  it("S12g 非缓冲双击快进立即执行（守护）", async () => {
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    mockPlayer.currentTime = 20;
    await doubleTap(utils, 280);
    expect(mockPlayer.currentTime).toBe(30);
  });

  it("S12h 直播缓冲期双击不 seek（守护）", async () => {
    const { utils } = await renderPlayer({ live: true });
    await enterBuffering(20);
    await doubleTap(utils, 280);
    await exitBuffering();
    expect(mockPlayer.currentTime).toBe(20);
  });
});

// ================= S13 旋转 pending 控件禁用 =================
describe("S13 旋转 pending 控件禁用（全屏 toggle 除外）", () => {
  const pendingLock = () => {
    let resolveLock: (() => void) | null = null;
    lockAsync.mockImplementation(
      () => new Promise<void>((r) => { resolveLock = r; }),
    );
    return async () => {
      await act(async () => { resolveLock?.(); });
      await flush();
    };
  };

  it("S13a 进横 pending：其余控件带 disabled 且点按无效，全屏钮可连点合并", async () => {
    const { utils, cur } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    mockPlayer.currentTime = 20;
    const settle = pendingLock();
    await fireEvent.press(utils.getByLabelText("全屏"));
    await flush();
    // pending 期控件禁用（属性口径）
    for (const label of ["暂停", "选集", "资源", "倍速", "字幕", "更多", "返回"]) {
      expect(isDisabled(utils.getByLabelText(label))).toBe(true);
    }
    for (const label of ["上一集", "下一集", "画质", "音量", "锁定"]) {
      expect(utils.queryByLabelText(label)).toBeNull(); // 假控件删/锁屏进抽屉
    }
    // 点按无效（行为口径）：暂停不暂停、选集不切集不开抽屉
    mockPlayer.pause.mockClear();
    await fireEvent.press(utils.getByLabelText("暂停"));
    await fireEvent.press(utils.getByLabelText("选集"));
    await flush();
    expect(mockPlayer.pause).not.toHaveBeenCalled();
    expect(cur.ep).toBe(1);
    // 全屏 toggle 不禁用：连点合并意图回竖，在途 lock 仍 1 个（L02 不退步）
    expect(isDisabled(utils.getByLabelText("退出全屏"))).toBe(false);
    await fireEvent.press(utils.getByLabelText("退出全屏"));
    await flush();
    expect(lockAsync.mock.calls.length).toBe(1);
    await settle();
    await flush();
  });

  it("S13b pending 落定后控件恢复可用", async () => {
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    const settle = pendingLock();
    await fireEvent.press(utils.getByLabelText("全屏"));
    await flush();
    expect(isDisabled(utils.getByLabelText("暂停"))).toBe(true);
    await settle();
    await flush();
    expect(isDisabled(utils.getByLabelText("暂停"))).toBe(false);
    mockPlayer.pause.mockClear();
    await fireEvent.press(utils.getByLabelText("暂停"));
    await flush();
    expect(mockPlayer.pause).toHaveBeenCalled();
  });

  it("S13c pending 期手势双击与进度条拖动 seek 无效", async () => {
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    mockPlayer.currentTime = 20;
    const settle = pendingLock();
    await fireEvent.press(utils.getByLabelText("全屏"));
    await flush();
    await doubleTap(utils, 280);
    expect(mockPlayer.currentTime).toBe(20); // 双击 +10 不得执行
    const track = utils.getByLabelText("播放进度");
    await fireEvent(track, "layout", { nativeEvent: { layout: { width: 200, height: 36, x: 0, y: 0 } } });
    await touch(track, "responderGrant", 150, 10);
    await touch(track, "responderRelease", 150, 10);
    await flush();
    expect(mockPlayer.currentTime).toBe(20); // 拖动 seek 不得执行
    await settle();
    await flush();
  });

  it("S13d 退横 pending 同口径禁用控件", async () => {
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await fireEvent.press(utils.getByLabelText("全屏"));
    await flush(); // 进横落定（lock 立即成功）
    const settle = pendingLock();
    await fireEvent.press(utils.getByLabelText("退出全屏"));
    await flush();
    expect(isDisabled(utils.getByLabelText("暂停"))).toBe(true);
    expect(isDisabled(utils.getByLabelText("更多"))).toBe(true); // 锁屏入口随更多禁用
    expect(utils.queryByLabelText("锁定")).toBeNull();
    mockPlayer.pause.mockClear();
    await fireEvent.press(utils.getByLabelText("暂停"));
    await flush();
    expect(mockPlayer.pause).not.toHaveBeenCalled();
    await settle();
    await flush();
  });
});

// ================= S17 直播边缘恢复 =================
describe("S17 直播边缘恢复（断流重连/边缘追赶，暂停不自动）", () => {
  const replaceUris = () =>
    mockPlayer.replace.mock.calls.map((c: any[]) => String(c[0]?.uri || c[0] || ""));
  const failureVisible = (utils: any) =>
    utils.queryAllByText(/播放失败|播放失败/).length > 0;

  it("S17a 直播断流自动重连同一流，恢复后错误层不残留", async () => {
    const { utils } = await renderPlayer({ live: true });
    await emit("statusChange", { status: "readyToPlay" });
    await emit("playingChange", { isPlaying: true });
    mockPlayer.replace.mockClear();
    await emit("statusChange", { status: "error", error: { message: "network lost" } });
    await advance(10000);
    expect(replaceUris().some((u: string) => u.includes("live.example.com/cctv1.m3u8"))).toBe(true);
    await emit("statusChange", { status: "readyToPlay" });
    await flush();
    expect(failureVisible(utils)).toBe(false);
  });

  it("S17b 连续断流自动重连上限 3 次，超限落失败态不无限重连", async () => {
    const { utils } = await renderPlayer({ live: true });
    await emit("statusChange", { status: "readyToPlay" });
    await emit("playingChange", { isPlaying: true });
    mockPlayer.replace.mockClear();
    for (let i = 0; i < 6; i++) {
      await emit("statusChange", { status: "error", error: { message: "network lost" } });
      await advance(10000);
    }
    const reconnects = replaceUris().filter((u: string) => u.includes("live.example.com/cctv1.m3u8")).length;
    expect(reconnects).toBeGreaterThanOrEqual(1);
    expect(reconnects).toBeLessThanOrEqual(3);
    expect(failureVisible(utils)).toBe(true);
  });

  it("S17c 重连成功计数清零：再次断流仍自动重连", async () => {
    const { utils } = await renderPlayer({ live: true });
    await emit("statusChange", { status: "readyToPlay" });
    await emit("playingChange", { isPlaying: true });
    mockPlayer.replace.mockClear();
    await emit("statusChange", { status: "error", error: { message: "network lost" } });
    await advance(10000);
    await emit("statusChange", { status: "readyToPlay" });
    await emit("playingChange", { isPlaying: true });
    await flush();
    const first = replaceUris().length;
    expect(first).toBeGreaterThanOrEqual(1);
    await emit("statusChange", { status: "error", error: { message: "network lost again" } });
    await advance(10000);
    expect(replaceUris().length).toBeGreaterThan(first);
    expect(failureVisible(utils)).toBe(false);
  });

  it("S17d 暂停意图下直播断流不自动重连不自动播放", async () => {
    const { utils } = await renderPlayer({ live: true });
    await emit("statusChange", { status: "readyToPlay" });
    await emit("playingChange", { isPlaying: true });
    await fireEvent.press(utils.getByLabelText("暂停"));
    await flush();
    mockPlayer.replace.mockClear();
    mockPlayer.play.mockClear();
    await emit("statusChange", { status: "error", error: { message: "network lost" } });
    await advance(10000);
    expect(mockPlayer.replace).not.toHaveBeenCalled();
    expect(mockPlayer.play).not.toHaveBeenCalled();
  });

  it("S17e 直播落后边缘持续缓冲：追赶到边缘附近或重载同一流", async () => {
    const { utils } = await renderPlayer({ live: true });
    await emit("statusChange", { status: "readyToPlay" });
    await emit("playingChange", { isPlaying: true });
    mockPlayer.duration = 180;
    mockPlayer.currentTime = 10;
    mockPlayer.bufferedPosition = 170;
    await emit("timeUpdate", { currentTime: 10, bufferedPosition: 170 });
    mockPlayer.replace.mockClear();
    await emit("statusChange", { status: "loading" });
    await advance(10000);
    const chased = mockPlayer.currentTime >= 160;
    const reloaded = replaceUris().some((u: string) => u.includes("live.example.com/cctv1.m3u8"));
    expect(chased || reloaded).toBe(true);
    expect(utils).toBeTruthy();
  });

  it("S17f 暂停意图下落后边缘不自动追赶不自动播放", async () => {
    const { utils } = await renderPlayer({ live: true });
    await emit("statusChange", { status: "readyToPlay" });
    await emit("playingChange", { isPlaying: true });
    await fireEvent.press(utils.getByLabelText("暂停"));
    await flush();
    mockPlayer.duration = 180;
    mockPlayer.currentTime = 10;
    mockPlayer.bufferedPosition = 170;
    await emit("timeUpdate", { currentTime: 10, bufferedPosition: 170 });
    mockPlayer.replace.mockClear();
    mockPlayer.play.mockClear();
    await emit("statusChange", { status: "loading" });
    await advance(10000);
    expect(mockPlayer.currentTime).toBe(10);
    expect(mockPlayer.replace).not.toHaveBeenCalled();
    expect(mockPlayer.play).not.toHaveBeenCalled();
  });

  it("S17g 直播短暂缓冲后恢复不误触发重连（守护）", async () => {
    const { utils } = await renderPlayer({ live: true });
    await emit("statusChange", { status: "readyToPlay" });
    await emit("playingChange", { isPlaying: true });
    mockPlayer.currentTime = 100;
    mockPlayer.bufferedPosition = 110;
    mockPlayer.replace.mockClear();
    await emit("statusChange", { status: "loading" });
    await advance(1000);
    await emit("statusChange", { status: "readyToPlay" });
    await advance(10000);
    expect(mockPlayer.replace).not.toHaveBeenCalled();
    expect(utils).toBeTruthy();
  });
});

// ================= 锁屏会话级 =================
describe("锁屏会话级（切集/切源不解锁，换片/退出重进解锁）", () => {
  const lockViaMore = async (utils: any) => {
    await fireEvent.press(utils.getByLabelText("更多"));
    await flush();
    await fireEvent.press(utils.getByLabelText("锁定"));
    await flush();
  };
  it("锁屏后切集不解锁（守护）", async () => {
    const { utils, rerenderWith } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await lockViaMore(utils);
    expect(utils.queryByLabelText("锁定")).toBeNull();
    await rerenderWith({ ep: 2 });
    await flush();
    expect(utils.queryAllByLabelText("暂停")).toHaveLength(0);
    expect(utils.queryByTestId("player-bottom-bar")).toBeNull();
  });

  it("锁屏后切源不解锁、换片解锁（守护）", async () => {
    const { utils, rerenderWith } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await lockViaMore(utils);
    await rerenderWith({ sourceApi: SOURCES[1].api });
    await flush();
    expect(utils.queryAllByLabelText("暂停")).toHaveLength(0);
    await rerenderWith({ itemId: "cms-999", title: "另一部剧", launchTick: 1 });
    await flush();
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
    expect(utils.queryByLabelText("锁定")).toBeNull(); // 未开抽屉不常驻
    await fireEvent.press(utils.getByLabelText("更多"));
    await flush();
    utils.getByLabelText("锁定");
  });

  it("退出播放器重进同一片解锁，不残留锁屏（守护）", async () => {
    const first = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await lockViaMore(first.utils);
    expect(first.utils.queryByLabelText("锁定")).toBeNull();
    await act(async () => { first.utils.unmount(); });
    // App 退出后重进同一片：组件重挂 + launchTick 递增
    const second = await renderPlayer({ launchTick: 1 });
    await flush();
    expect(second.utils.queryByLabelText("锁定")).toBeNull();
    await fireEvent.press(second.utils.getByLabelText("更多"));
    await flush();
    second.utils.getByLabelText("锁定");
    await fireEvent.press(second.utils.getAllByLabelText("关闭").at(-1)!);
    expect(second.utils.getAllByLabelText("暂停")).toHaveLength(1);
    expect(second.utils.queryByTestId("player-bottom-bar")).not.toBeNull();
  });
});
