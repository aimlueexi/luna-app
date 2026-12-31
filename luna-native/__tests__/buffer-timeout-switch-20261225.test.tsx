// QA 用例先行（2026-12-25 缓冲超时自动换源，变更单
// ~/workspace/ops-system/changes/20261225-buffer-timeout-switch.md）
// 架构师定版 B+ 双阶段计时契约（Developer 只改 src/Player.tsx）：
//   未出画面 firstFrameSwitchMs=8000 自动换源（__setFirstFrameSwitchMsForTest 注入）；
//   出画面后中途缓冲 bufferSwitchMs=15000（既有 __setBufferSwitchMsForTest）。
//   首帧闩锁 frameSeen 按 attemptKey=playIdentity|selectedEpisode|launchTick|retryTick|attemptSeq
//   绑定；readyToPlay 或 playingChange(true) 置位（广告算成功），sourceLoad 不算。
//   起播计时锚 attempt 落定、不依赖 buffering（覆盖无 loading 挂死）；
//   抽屉/骨架遮盖/用户暂停挂起并在恢复时重计；直播永不切；
//   与报错共用上限 2 次、tried 排除、triggerAutoSwitch 新 reason
//   "first-frame-timeout"；B3-03：上限耗尽/无候选落失败页（带重试+日志原因），不再无限转圈。
// 注入小值：起播 1000 / 中途 3000，假时钟精确推进（规范 7：禁真实等
// 8/15s、禁固定 sleep、条件/边界断言）。harness 复用 p0-autoswitch 的
// expo-video mock 模式与 useBufferFakeTimers，不新造 mock；组件级直测
// PlayerPage 以便精确控制 attempt 身份/骨架遮盖/无 onAutoSwitch 回落。
// 修前证据口径：__setFirstFrameSwitchMsForTest 尚不存在时注入为 no-op，
// 用例按旧代码（15s 单阶段、注入中途值 3000）真实跑出红/绿，不以
// TypeError 冒充失败；19 条单独断言该导出必须存在。
import { act, cleanup, fireEvent, render } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { Dimensions } from "react-native";
import * as SafeArea from "react-native-safe-area-context";
import { PlayerPage, __setBufferSwitchMsForTest } from "../src/Player";
import * as PlayerModule from "../src/Player";
import { tr, trf } from "../src/i18n";
import { clearFeedbackLogs, getFeedbackLogs, setFeedbackEnabled } from "../src/feedbackLog";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// expo-video mock（同 p0-autoswitch.test.tsx）：事件经 addListener 捕获后手动 emit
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

const FIRST_MS = 1000; // 注入起播阈值（生产 8000）
const MID_MS = 3000; // 注入中途阈值（生产 15000）
const setFirstFrameMs = (ms: number) => {
  const fn = (PlayerModule as any).__setFirstFrameSwitchMsForTest;
  if (typeof fn === "function") fn(ms);
};

// 假定时器（同 p0 useBufferFakeTimers）：只假 setTimeout 家族 + Date，
// rAF/setImmediate/微任务走真实时钟，避免 Animated.loop 帧爆炸
const useBufferFakeTimers = () =>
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
const advance = async (ms: number, flushRounds = 10) => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
  await flushMicrotasks(flushRounds);
};

// 新口径：player-buffering pill 已删，转圈=中心主钮外圈 ActivityIndicator
const spinners = (utils: any) => {
  const out: any[] = [];
  const walk = (n: any) => { if (!n || typeof n !== "object") return; out.push(n); (n.children || []).forEach(walk); };
  walk(utils.root);
  return out.filter((n) => (typeof n.type === "string" ? n.type : n.type?.name) === "ActivityIndicator");
};
const SOURCES = [
  { id: "s1", name: "源A", api: "https://cms-a.example.com/api", enabled: true, isDefault: true },
  { id: "s2", name: "源B", api: "https://cms-b.example.com/api", enabled: true },
  { id: "s3", name: "源C", api: "https://cms-c.example.com/api", enabled: true },
  { id: "s4", name: "源D", api: "https://cms-d.example.com/api", enabled: true },
];
const API: Record<string, string> = {
  A: SOURCES[0].api,
  B: SOURCES[1].api,
  C: SOURCES[2].api,
  D: SOURCES[3].api,
};
const itemFor = (src: string) => ({
  id: "cms-601",
  cmsId: "601",
  title: "播放测试剧",
  poster: "",
  category: "电视剧",
  year: "2024",
  episodes: 3,
  cmsSourceApi: API[src],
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
// 探活：C 最快、B 次之、D 最慢（回落路径选 C，tried 后不得回切）
const PROBE_HIT = { title: "播放测试剧", year: "2024", episodes: 3, episodeUrls: ["https://b.com/1.m3u8", "https://b.com/2.m3u8", "https://b.com/3.m3u8"] }; // M1 命中证据：无 hit 候选不合格
const PROBES: any = {
  s2: { status: "ok", ms: 20, hit: PROBE_HIT },
  s3: { status: "ok", ms: 10, hit: PROBE_HIT },
  s4: { status: "ok", ms: 30, hit: PROBE_HIT },
};

type Opts = {
  source?: string;
  ep?: number;
  launchTick?: number;
  accessibilityHidden?: boolean;
  withAutoSwitch?: boolean;
  probes?: any;
  videoSources?: any[];
  live?: boolean;
  resumePosition?: number;
};

// 组件级渲染：rerenderWith 模拟 App 落定新源/切集/骨架遮盖/重launch
const renderPlayer = async (opts: Opts = {}) => {
  const cur: Required<Opts> = {
    source: "A",
    ep: 1,
    launchTick: 0,
    accessibilityHidden: false,
    withAutoSwitch: true,
    probes: PROBES,
    videoSources: SOURCES,
    live: false,
    resumePosition: 0,
    ...opts,
  } as Required<Opts>;
  const onAutoSwitch: any = jest.fn();
  const onSwitchSource: any = jest.fn();
  const showToast: any = jest.fn();
  const probe: any = jest.fn();
  const build = () => (
    <PlayerPage
      {...({
        item: cur.live ? LIVE_ITEM : itemFor(cur.source),
        launchTick: cur.launchTick,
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
        videoSources: cur.videoSources,
        adultFilter: true,
        hideAdultSource: false,
        probes: cur.probes,
        probe,
        resumePosition: cur.resumePosition,
        related: [],
        onClose: () => {},
        onSwitchSource,
        onAutoSwitch: cur.withAutoSwitch ? onAutoSwitch : undefined,
        accessibilityHidden: cur.accessibilityHidden,
        onProgress: () => {},
        onEndedMark: () => {},
        onEpisodePlayed: () => {},
        onOpenRelated: () => {},
        onGestureHintShown: () => {},
        showToast,
      } as any)}
    />
  );
  const utils: any = await render(build());
  const rerenderWith = async (patch: Opts, flushRounds = 10) => {
    Object.assign(cur, patch);
    await utils.rerender(build());
    await flushMicrotasks(flushRounds);
  };
  return { utils, cur, onAutoSwitch, onSwitchSource, showToast, probe, rerenderWith };
};
const switchCalls = (fn: any) => fn.mock.calls.map((c: any[]) => ({ resume: c[0], exclude: [...(c[1] || [])] }));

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
  setFirstFrameMs(FIRST_MS);
  __setBufferSwitchMsForTest(MID_MS);
  useBufferFakeTimers();
});
afterEach(async () => {
  await act(async () => {
    cleanup();
  });
  jest.clearAllTimers();
  jest.useRealTimers();
  setFirstFrameMs(8000);
  __setBufferSwitchMsForTest(15000);
  setFeedbackEnabled(false);
});
// 同一用例内多次渲染之间清场（监听器 remove 为 mock no-op，须手动清）
const resetBetweenRenders = async () => {
  await act(async () => {
    cleanup();
  });
  jest.clearAllTimers();
  Object.keys(mockListeners).forEach((k) => delete mockListeners[k]);
  mockPlayer.currentTime = 0;
  mockPlayer.replace.mockClear();
};

describe("缓冲超时自动换源 B+ 双阶段（架构师 19 条）", () => {
  it("1 起播 loading：阈值前不切、到界切 1 次且排除当前源，同 attempt 不重复切", async () => {
    const { onAutoSwitch } = await renderPlayer();
    await emit("statusChange", { status: "loading" });
    await advance(FIRST_MS - 1);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await advance(1);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
    expect(switchCalls(onAutoSwitch)[0].exclude).toEqual([API.A]);
    // 同 attempt 继续挂死不得重复切（pending 闩锁）
    await advance(MID_MS * 2);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });

  it("2a readyToPlay 在起播阈值前到达：起播计时作废，越界不切", async () => {
    const { onAutoSwitch } = await renderPlayer();
    await emit("statusChange", { status: "loading" });
    await advance(FIRST_MS - 1);
    await emit("statusChange", { status: "readyToPlay" });
    await advance(FIRST_MS * 3);
    expect(onAutoSwitch).not.toHaveBeenCalled();
  });

  it("2b playingChange(true) 在起播阈值前到达：起播计时作废，越界不切", async () => {
    const { onAutoSwitch } = await renderPlayer();
    await emit("statusChange", { status: "loading" });
    await advance(FIRST_MS - 1);
    await emit("playingChange", { isPlaying: true });
    await advance(FIRST_MS * 3);
    expect(onAutoSwitch).not.toHaveBeenCalled();
  });

  it("3 仅 sourceLoad（无 ready/playing）：不算出画面，起播到界仍切", async () => {
    const { onAutoSwitch } = await renderPlayer();
    await emit("statusChange", { status: "loading" });
    await advance(100);
    await emit("sourceLoad", {});
    await advance(FIRST_MS - 101);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await advance(1);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
    expect(switchCalls(onAutoSwitch)[0].exclude).toEqual([API.A]);
  });

  it("4 无任何播放器事件（无 loading 挂死）：起播到界仍切", async () => {
    const { onAutoSwitch } = await renderPlayer();
    await advance(FIRST_MS - 1);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await advance(1);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });

  it("5 广告 playing 后正片 buffering：起播阈值不切，中途阈值切", async () => {
    const { onAutoSwitch } = await renderPlayer();
    await emit("playingChange", { isPlaying: true }); // 广告片头出画面算成功
    await advance(200);
    await emit("statusChange", { status: "loading" }); // 正片缓冲
    await advance(FIRST_MS);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await advance(MID_MS - FIRST_MS - 1);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await advance(1);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });

  it("6 出画面后中途 buffering：起播阈值不切，中途阈值切", async () => {
    const { onAutoSwitch } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await advance(200);
    await emit("statusChange", { status: "loading" });
    await advance(FIRST_MS);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await advance(MID_MS - FIRST_MS - 1);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await advance(1);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });

  it("7 切后仍起播超时第二次切；第三源超时上限耗尽落失败页（B3-03，不再无限转圈）", async () => {
    const { utils, onAutoSwitch, rerenderWith } = await renderPlayer();
    await emit("statusChange", { status: "loading" });
    await advance(FIRST_MS);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
    await rerenderWith({ source: "C" }); // App 换源池落定源C，新 attempt
    await emit("statusChange", { status: "loading" });
    await advance(FIRST_MS - 1);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(onAutoSwitch).toHaveBeenCalledTimes(2);
    expect(switchCalls(onAutoSwitch)[1].exclude).toEqual(expect.arrayContaining([API.A, API.C]));
    await rerenderWith({ source: "B" }); // 第三源
    await emit("statusChange", { status: "loading" });
    await advance(MID_MS * 2);
    expect(onAutoSwitch).toHaveBeenCalledTimes(2); // 上限耗尽不切
    utils.getByText("播放失败"); // B3-03 落失败页
    utils.getByText("重试"); // 手动重试入口在场
    expect(utils.queryByTestId("player-buffering")).toBeNull();
    expect(spinners(utils)).toHaveLength(0); // 不再无限转圈
    expect(getFeedbackLogs().map((e) => e.message).join("\n")).toMatch(/decision=fail|落失败页/);
  });

  it("8 报错 1 次 + 起播超时 1 次共用上限，第三次（报错）不再切", async () => {
    const { utils, onAutoSwitch, rerenderWith } = await renderPlayer();
    await emit("statusChange", { status: "error" });
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
    await rerenderWith({ source: "C" });
    await emit("statusChange", { status: "loading" });
    await advance(FIRST_MS);
    expect(onAutoSwitch).toHaveBeenCalledTimes(2);
    await rerenderWith({ source: "B" });
    await emit("statusChange", { status: "error" });
    await flushMicrotasks();
    expect(onAutoSwitch).toHaveBeenCalledTimes(2);
    utils.getByText("播放失败"); // 真报错落错误层手动处理
  });

  it("9a 同 tick 竞速：起播到界与报错先后到达只切 1 次（超时先）", async () => {
    const { onAutoSwitch } = await renderPlayer();
    await emit("statusChange", { status: "loading" });
    await advance(FIRST_MS);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
    await emit("statusChange", { status: "error" });
    await flushMicrotasks();
    await advance(FIRST_MS);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });

  it("9b 同 tick 竞速：报错先切、起播计时随后到界不重复切", async () => {
    const { onAutoSwitch } = await renderPlayer();
    await emit("statusChange", { status: "loading" });
    await advance(FIRST_MS - 1);
    await emit("statusChange", { status: "error" });
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
    await advance(FIRST_MS * 2);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });

  it("10 tried 累计排除 + 续播秒数随每次切源传递", async () => {
    const { onAutoSwitch, rerenderWith } = await renderPlayer();
    mockPlayer.currentTime = 42;
    await emit("timeUpdate", { currentTime: 42, bufferedPosition: 42 });
    await emit("statusChange", { status: "loading" });
    await advance(FIRST_MS);
    expect(switchCalls(onAutoSwitch)[0]).toEqual({ resume: 42, exclude: [API.A] });
    await rerenderWith({ source: "C" });
    mockPlayer.currentTime = 55;
    await emit("timeUpdate", { currentTime: 55, bufferedPosition: 55 });
    await emit("statusChange", { status: "loading" });
    await advance(FIRST_MS);
    const second = switchCalls(onAutoSwitch)[1];
    expect(second.resume).toBe(55);
    expect(second.exclude).toEqual(expect.arrayContaining([API.A, API.C]));
    expect(second.exclude).not.toContain(API.B);
  });

  it("11 卸载后计时器不迟到触发", async () => {
    const { utils, onAutoSwitch } = await renderPlayer();
    await emit("statusChange", { status: "loading" });
    await advance(FIRST_MS - 100);
    await act(async () => {
      utils.unmount();
    });
    await advance(MID_MS * 3);
    expect(onAutoSwitch).not.toHaveBeenCalled();
  });

  it("12a 抽屉打开挂起起播计时，关闭后重计满阈值才切", async () => {
    const { utils, onAutoSwitch } = await renderPlayer();
    await emit("statusChange", { status: "loading" });
    await advance(400);
    await fireEvent.press(utils.getByLabelText("资源"));
    await flushMicrotasks();
    utils.getByText("资源与测速");
    await advance(MID_MS * 2); // 抽屉开着越过起播/中途阈值都不切
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await fireEvent.press(utils.getAllByLabelText("关闭").at(-1)!);
    await flushMicrotasks();
    await advance(FIRST_MS - 1); // 关闭后重计，未满不切
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await advance(1);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });

  it("12b 骨架遮盖（accessibilityHidden）挂起起播计时，露出后重计", async () => {
    const { onAutoSwitch, rerenderWith } = await renderPlayer();
    await emit("statusChange", { status: "loading" });
    await advance(400);
    await rerenderWith({ accessibilityHidden: true });
    await advance(MID_MS * 2);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await rerenderWith({ accessibilityHidden: false });
    await advance(FIRST_MS - 1);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await advance(1);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });

  it("13a 切集：旧 attempt 计时作废，新 attempt 重计", async () => {
    const { onAutoSwitch, rerenderWith } = await renderPlayer();
    await emit("statusChange", { status: "loading" });
    await advance(FIRST_MS - 100);
    await rerenderWith({ ep: 2 });
    await emit("statusChange", { status: "loading" });
    await advance(FIRST_MS - 1); // 旧计时若未作废早已到界
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await advance(1);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });

  it("13b 重 launch（launchTick 递增）：旧计时作废，新 attempt 重计", async () => {
    const { onAutoSwitch, rerenderWith } = await renderPlayer();
    await emit("statusChange", { status: "loading" });
    await advance(FIRST_MS - 100);
    await rerenderWith({ launchTick: 1 });
    await emit("statusChange", { status: "loading" });
    await advance(FIRST_MS - 1);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await advance(1);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });

  it("13c 错误层重试（retryTick 递增）：旧计时作废，新 attempt 重计并回落切源", async () => {
    // 无 onAutoSwitch 且初始无候选：报错不自动切，停错误层手动重试；
    // 重试同 tick 补入候选源，起播超时走探活回落切最快源 C
    const { utils, onSwitchSource, rerenderWith } = await renderPlayer({
      withAutoSwitch: false,
      probes: {},
      videoSources: [SOURCES[0]],
    });
    await emit("statusChange", { status: "loading" });
    await advance(FIRST_MS - 100);
    await emit("statusChange", { status: "error" });
    await flushMicrotasks();
    expect(onSwitchSource).not.toHaveBeenCalled();
    await fireEvent.press(utils.getByLabelText("重试"));
    await rerenderWith({ probes: PROBES, videoSources: SOURCES });
    await emit("statusChange", { status: "loading" });
    await advance(FIRST_MS - 1);
    expect(onSwitchSource).not.toHaveBeenCalled();
    await advance(1);
    expect(onSwitchSource).toHaveBeenCalledTimes(1);
    expect(onSwitchSource.mock.calls[0][0].api).toBe(API.C);
  });

  it("13d M1 首帧闩锁键碰撞：ep1 出画面→ep2 未出画面→切回 ep1，起播计时必须重武装满阈值切 1 次", async () => {
    // attemptKey=playIdentity|ep|launchTick|retryTick|attemptSeq，
    // 切回 ep1 基础键与首次相同：闩锁若不存代次，旧 frameSeen
    // 复活、8s 起播计时不武装（审查 M1）。切回 ep1 是新 attempt，
    // 未出画面满 FIRST_MS 必须切恰好 1 次。
    const { onAutoSwitch, rerenderWith } = await renderPlayer();
    await emit("statusChange", { status: "loading" });
    await emit("statusChange", { status: "readyToPlay" }); // ep1 出画面置位
    await advance(100);
    await rerenderWith({ ep: 2 }); // ep2 未出画面（未满阈值不切）
    await emit("statusChange", { status: "loading" });
    await advance(100);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await rerenderWith({ ep: 1 }); // 切回 ep1：新 attempt，闩锁不得复活
    await emit("statusChange", { status: "loading" });
    await advance(FIRST_MS - 1);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await advance(1); // 满 FIRST_MS 必切
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
    expect(switchCalls(onAutoSwitch)[0].exclude).toEqual([API.A]);
  });

  it("13e autoSwitchPending 闩锁键碰撞：A 起播超时切 1 次→落 B 出画面→手动切回 A 挂死满阈值必须第 2 次切", async () => {
    // pending 闩锁若只存 playIdentity（片|源|流地址）不存 attempt 代次：
    // A 首次超时切源后 pending=A，落 B 出画面再手动切回 A 是新 attempt，
    // 但 playIdentity 与首次 A 相同，旧 pending 复活拦截第 2 次切
    // （残留 Medium）。切回 A 未出画面满 FIRST_MS 必须切恰好第 2 次，
    // 且同 attempt 内不得重复切（pending 本职仍须保留）。
    const { onAutoSwitch, rerenderWith } = await renderPlayer();
    await emit("statusChange", { status: "loading" });
    await advance(FIRST_MS); // A 起播超时，自动切第 1 次
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
    expect(switchCalls(onAutoSwitch)[0].exclude).toEqual([API.A]);
    await rerenderWith({ source: "B" }); // 换源池落定源 B
    await emit("statusChange", { status: "loading" });
    await emit("statusChange", { status: "readyToPlay" }); // B 出画面
    await advance(100);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
    await rerenderWith({ source: "A" }); // 手动切回 A：新 attempt
    await emit("statusChange", { status: "loading" });
    await advance(FIRST_MS - 1); // 未满阈值不切
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
    await advance(1); // 满 FIRST_MS 必须第 2 次切，旧 pending 不得拦截
    expect(onAutoSwitch).toHaveBeenCalledTimes(2);
    expect(switchCalls(onAutoSwitch)[1].exclude).toEqual([API.A]);
    await advance(MID_MS * 2); // 同 attempt 继续挂死不重复切
    expect(onAutoSwitch).toHaveBeenCalledTimes(2);
  });

  it("14 直播永不自动切（起播超时与报错均不切）", async () => {
    const { onAutoSwitch } = await renderPlayer({ live: true });
    await emit("statusChange", { status: "loading" });
    await advance(MID_MS * 3);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await emit("statusChange", { status: "error" });
    await flushMicrotasks();
    expect(onAutoSwitch).not.toHaveBeenCalled();
  });

  it("15a 用户暂停挂起起播计时，恢复后重计满阈值才切", async () => {
    const { utils, onAutoSwitch } = await renderPlayer();
    await emit("statusChange", { status: "loading" });
    await advance(400);
    await fireEvent.press(utils.getByLabelText("暂停")); // 中心钮（底栏暂停已删，全屏唯一）
    await advance(MID_MS * 2);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await fireEvent.press(utils.getByLabelText("播放"));
    await advance(FIRST_MS - 1);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await advance(1);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });

  it("15b playingChange(false) 不复活起播计时误杀：已出画面后只走中途阈值", async () => {
    const { onAutoSwitch } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await emit("playingChange", { isPlaying: false });
    await advance(FIRST_MS * 2);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await emit("playingChange", { isPlaying: true });
    await emit("statusChange", { status: "loading" });
    await advance(FIRST_MS);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await advance(MID_MS - FIRST_MS);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });

  it("16a 边界竞速：首帧在到界前 1ms 到达不切", async () => {
    const { onAutoSwitch } = await renderPlayer();
    await emit("statusChange", { status: "loading" });
    await advance(FIRST_MS - 1);
    await emit("statusChange", { status: "readyToPlay" });
    await advance(1);
    await advance(MID_MS);
    expect(onAutoSwitch).not.toHaveBeenCalled();
  });

  it("16b 边界竞速：先到界切 1 次，首帧随后到达不重复切不回滚", async () => {
    const { onAutoSwitch } = await renderPlayer();
    await emit("statusChange", { status: "loading" });
    await advance(FIRST_MS);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
    await emit("statusChange", { status: "readyToPlay" });
    await emit("playingChange", { isPlaying: true });
    await advance(MID_MS * 2);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });

  it("17a 无 onAutoSwitch 回落探活：起播超时切最快其他源且无 toast", async () => {
    const { onSwitchSource, showToast } = await renderPlayer({ withAutoSwitch: false });
    await emit("statusChange", { status: "loading" });
    await advance(FIRST_MS - 1);
    expect(onSwitchSource).not.toHaveBeenCalled();
    await advance(1);
    expect(onSwitchSource).toHaveBeenCalledTimes(1);
    expect(onSwitchSource.mock.calls[0][0].api).toBe(API.C); // C 最快，不回切当前 A
    // 第二批换源无 toast：源名直接更新（App 层），此处不得弹切换提示
    expect(showToast).not.toHaveBeenCalledWith(expect.stringContaining("自动切换"));
  });

  it("17b 无候选源：起播超时不崩、不成环、落失败页（B3-03）", async () => {
    const { utils, onSwitchSource } = await renderPlayer({
      withAutoSwitch: false,
      probes: {},
      videoSources: [SOURCES[0]],
    });
    await emit("statusChange", { status: "loading" });
    await advance(MID_MS * 3);
    expect(onSwitchSource).not.toHaveBeenCalled();
    utils.getByText("播放失败"); // B3-03 无候选落失败页
    utils.getByText("重试");
    expect(utils.queryByTestId("player-buffering")).toBeNull();
    expect(spinners(utils)).toHaveLength(0);
    expect(getFeedbackLogs().map((e) => e.message).join("\n")).toMatch(/no-candidate/);
  });

  it("18a 日志：起播超时切源 reason=first-frame-timeout", async () => {
    const { onAutoSwitch } = await renderPlayer();
    await emit("statusChange", { status: "loading" });
    await advance(FIRST_MS);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
    const text = getFeedbackLogs().map((e) => e.message).join("\n");
    expect(text).toMatch(/reason=first-frame-timeout/);
  });

  it("18b 日志：首帧判据落日志（readyToPlay 置位可追溯）", async () => {
    const { onAutoSwitch } = await renderPlayer();
    await emit("statusChange", { status: "loading" });
    await advance(100);
    await emit("statusChange", { status: "readyToPlay" });
    await advance(FIRST_MS * 2);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    const text = getFeedbackLogs().map((e) => e.message).join("\n");
    expect(text).toMatch(/readyToPlay/);
    expect(text).not.toMatch(/reason=first-frame-timeout/);
  });

  it("19 注入导出存在；小值注入生效后恢复默认 8000/15000 边界", async () => {
    expect(typeof (PlayerModule as any).__setFirstFrameSwitchMsForTest).toBe("function");
    // 小值注入（beforeEach 已注入 1000/3000）生效
    const first = await renderPlayer();
    await emit("statusChange", { status: "loading" });
    await advance(FIRST_MS);
    expect(first.onAutoSwitch).toHaveBeenCalledTimes(1);
    await resetBetweenRenders();
    // 恢复默认：起播 8000 边界
    setFirstFrameMs(8000);
    __setBufferSwitchMsForTest(15000);
    const second = await renderPlayer();
    await emit("statusChange", { status: "loading" });
    await advance(7999);
    expect(second.onAutoSwitch).not.toHaveBeenCalled();
    await advance(1);
    expect(second.onAutoSwitch).toHaveBeenCalledTimes(1);
    await resetBetweenRenders();
    // 恢复默认：中途 15000 边界（已出画面后 buffering）
    const third = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await emit("statusChange", { status: "loading" });
    await advance(14999);
    expect(third.onAutoSwitch).not.toHaveBeenCalled();
    await advance(1);
    expect(third.onAutoSwitch).toHaveBeenCalledTimes(1);
  }, 30000);
});

// ---------------------------------------------------------------------------
// 属性测试（Lu 2026-12-25 并入）：种子化伪随机时序组合找竞速反例。
// 不引入新依赖：mulberry32 固定种子可复现，失败抛错含种子+事件序列。
// 事件池：loading/readyToPlay/playingChange(true/false)/sourceLoad/error/
// 抽屉开关/暂停恢复/切集/骨架遮盖开关（accessibilityHidden）/源切换
// （A-D 往返，含切回旧源的闩锁碰撞路径）/卸载/时钟推进（随机步长），
// 120 轮×每轮≤30 事件（分 4 个用例×30 轮，原 50 种子区间步进抽样）。不变量（每事件后断言，
// I7 全树查询抽查见下）：
//  I1 自动切源总次数 ≤2
//  I2 同 attempt（源|集|访问代次）不重复切；切走再切回是新 attempt 可再切
//  I3 已出画面（ready/playing 置位）后起播计时不再触发
//     （日志 reason=first-frame-timeout 不得出现在 frameSeen 的 attempt）
//  I4 直播永不切（每 5 轮一轮直播）
//  I5 卸载后不触发
//  I6 tried 只增不减且排除当前源（exclude 超集递增、恒含当前源 api）
//  I7 上限耗尽/无真报错时不伪造 error 层（queryByText 全树查询成本高，
//     抽查：每 5 步 + 每轮末步；精确口径由确定性用例 7/17b 全查覆盖）
//  I8 时钟推进触发的切源不得发生在抽屉打开/骨架遮盖/用户暂停期间
//  I9 活性：未出画面+未挂起（无抽屉/遮盖/暂停/报错、非直播未卸载）
//     连续时钟累计 ≥FIRST_MS 后必须已切（次数较累计起点增加），或已达
//     上限 2 次；同 attempt pending 闩锁已切进行中（切过且未切走）
//     视为已切——pending 按 attempt（源|集|访问代次）记，换源/切集
//     切走即失效，切回旧源/旧集是新 attempt 不得豁免（13e 路径：
//     A 切 1 次→落 B 出画面→切回 A 挂死必须第 2 次切）。
//     挂起/恢复/切集/换源均重计（与实现重武装口径一致）。M1 闩锁碰撞
//     （出画面→切走→切回同键）正是靠 I9 在随机序列里兜底。
// 降成本（L2）：轮次 200→120（种子区间步进抽样保覆盖面、序列深度不变）、
// I7 抽查、抽屉/暂停复用 query
// 结果不二次全树查、属性轮次微任务 flush 10→2 轮
// （advanceTimersByTimeAsync 已逐定时器 flush 微任务，确定性用例仍 10 轮）。
// ---------------------------------------------------------------------------
const mulberry32 = (seed: number) => {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
const PROP_BASE_SEED = 20261225;
const CLOCK_STEPS = [0, 100, 250, 499, 500, 999, 1000, 1500, 3000];

const runPropertyRounds = async (chunk: number, rounds: number) => {
  for (let round = 0; round < rounds; round++) {
    // L2 降轮数保种子覆盖面：每 chunk 原 50 个种子区间内步进抽样
    // 30 轮（offset=floor(round*50/30)，覆盖 0..48 全区间），序列
    // 深度/事件池不变，总轮次 200→120
    const seed = PROP_BASE_SEED + chunk * 1000 + Math.floor((round * 50) / rounds);
    const rand = mulberry32(seed);
    const live = round % 5 === 4;
    const seq: string[] = [];
    await clearFeedbackLogs();
    const { utils, onAutoSwitch, rerenderWith } = await renderPlayer({ live });
    // 模型状态
    let ep = 1;
    let curSource = "A";
    let attemptSeq = 0; // 切集/换源递增：切回旧集/旧源是新 attempt（M1）
    let frameSeen = false;
    let drawerOpen = false;
    let hidden = false; // accessibilityHidden 骨架遮盖
    let userPaused = false;
    let pauseModelValid = false; // playing:true/切集/报错后暂停口径模型失效，I8 只查抽屉
    let errorActive = false;
    let unmounted = false;
    let countAtUnmount = -1;
    const switchedAttempts = new Set<string>();
    let prevExclude: string[] = [];
    let prevCount = 0;
    let logCursor = 0;
    // I9 活性模型：未出画面+未挂起的连续时钟累计；重武装事件清零重计
    let noFrameClock = 0;
    let countAtNoFrameStart = 0;
    // pending 按 attempt 记（源|集|访问代次）：同 attempt 已切进行中
    // 不再切、视为已切；换源/切集切走即失效（见事件处理清除），切回
    // 旧源/旧集代次已递增、键不相等，不得永久豁免（13e）
    let pendingAttempt = "";
    const livenessEligible = () =>
      !live && !unmounted && !frameSeen && !drawerOpen && !hidden && !errorActive && !userPaused;
    const resetLiveness = () => {
      noFrameClock = 0;
      countAtNoFrameStart = onAutoSwitch.mock.calls.length;
    };
    const fail = (msg: string): never => {
      throw new Error(
        `属性不变量违反: ${msg}\nseed=${seed} chunk=${chunk} round=${round} live=${live}\n事件序列=${JSON.stringify(seq)}`,
      );
    };
    const check = (trigger: string, step: number, isLast: boolean) => {
      const calls = switchCalls(onAutoSwitch);
      if (calls.length > 2) fail(`I1 切源次数 ${calls.length} > 2`);
      if (live && calls.length > 0) fail("I4 直播发生自动切源");
      if (unmounted && calls.length !== countAtUnmount) fail("I5 卸载后仍触发切源");
      const increased = calls.length > prevCount;
      const attempt = `${live ? "live" : curSource}|ep${ep}|seq${attemptSeq}`;
      if (increased) {
        if (switchedAttempts.has(attempt)) fail(`I2 同 attempt 重复切 ${attempt}`);
        switchedAttempts.add(attempt);
        if (trigger === "clock" && (drawerOpen || hidden || (userPaused && pauseModelValid)))
          fail(
            `I8 挂起期间（drawer=${drawerOpen} hidden=${hidden} paused=${userPaused && pauseModelValid}）时钟触发切源`,
          );
        const last = calls[calls.length - 1];
        if (!live && !last.exclude.includes(API[curSource]))
          fail(`I6 exclude 未排除当前源 ${curSource}`);
        if (!prevExclude.every((x) => last.exclude.includes(x))) fail("I6 tried 未只增不减");
        prevExclude = last.exclude;
        prevCount = calls.length;
        pendingAttempt = attempt; // pending 绑本次 attempt，非仅源
      }
      // I3：新日志出现 first-frame-timeout（成功或拒绝均含 reason=）时，
      // 当前 attempt 不得已出画面；只扫游标后新日志
      const logs = getFeedbackLogs();
      for (let i = logCursor; i < logs.length; i++) {
        if (/reason=first-frame-timeout/.test(logs[i].message) && frameSeen)
          fail("I3 已出画面后起播计时仍触发");
      }
      logCursor = logs.length;
      // I9 活性：未出画面+未挂起连续累计越界，必须已切或达上限
      // （同 attempt pending 已切进行中除外；切走后 pending 已失效，
      // 切回旧源/旧集不豁免）。挂起/已出画面/已切后清零重计。
      if (
        trigger === "clock" &&
        noFrameClock >= FIRST_MS &&
        calls.length === countAtNoFrameStart &&
        calls.length < 2 &&
        pendingAttempt !== attempt
      )
        fail(
          `I9 活性违反：未出画面未挂起连续 ${noFrameClock}ms ≥ ${FIRST_MS}ms 仍未切源（源=${curSource} ep=${ep} seq=${attemptSeq} 已切=${calls.length}）`,
        );
      if (increased || !livenessEligible() || noFrameClock >= FIRST_MS) resetLiveness();
      // I7 抽查（L2）：queryByText 全树查询每 5 步 + 末步；无真报错时
      // 不得出现 error 层（上限耗尽保持转圈）
      if ((step % 5 === 0 || isLast) && !unmounted && !errorActive && utils.queryByText("播放失败"))
        fail("I7 无真报错却出现 error 层（伪造）");
    };
    const eventCount = 10 + Math.floor(rand() * 21); // 10..30
    for (let step = 0; step < eventCount; step++) {
      const r = rand();
      let trigger = "event";
      // 时钟步：未出画面+未挂起才累计 I9 连续时钟，挂起期间清零重计；
      // 属性轮次 flush 2 轮（L2，确定性用例仍 10 轮）
      const clockStep = async (ms: number, label: string) => {
        trigger = "clock";
        if (livenessEligible()) noFrameClock += ms;
        else resetLiveness();
        seq.push(label);
        await advance(ms, 2);
      };
      if (unmounted) {
        const ms = CLOCK_STEPS[Math.floor(rand() * CLOCK_STEPS.length)];
        await clockStep(ms, `clock:${ms}(after-unmount)`);
      } else if (r < 0.3) {
        const ms = CLOCK_STEPS[Math.floor(rand() * CLOCK_STEPS.length)];
        await clockStep(ms, `clock:${ms}`);
      } else if (r < 0.4) {
        seq.push("loading");
        await emit("statusChange", { status: "loading" });
      } else if (r < 0.49) {
        seq.push("readyToPlay");
        frameSeen = true;
        await emit("statusChange", { status: "readyToPlay" });
      } else if (r < 0.56) {
        seq.push("playing:true");
        frameSeen = true;
        pauseModelValid = false;
        await emit("playingChange", { isPlaying: true });
      } else if (r < 0.61) {
        seq.push("playing:false");
        await emit("playingChange", { isPlaying: false });
      } else if (r < 0.65) {
        seq.push("sourceLoad");
        await emit("sourceLoad", {});
      } else if (r < 0.72) {
        seq.push("error");
        errorActive = true;
        pauseModelValid = false;
        await emit("statusChange", { status: "error" });
        await flushMicrotasks(2);
      } else if (r < 0.77) {
        // 抽屉开关：直播无资源钮/错误层控件隐藏/控制栏已淡出时记 noop；
        // 复用 query 结果按压，不二次全树查（L2）
        if (drawerOpen) {
          const close = utils.queryAllByLabelText("关闭").at(-1);
          if (close) {
            seq.push("drawer:close");
            drawerOpen = false;
            await fireEvent.press(close);
            await flushMicrotasks(2);
            resetLiveness(); // 关闭恢复重计满阈值
          } else seq.push("drawer:noop");
        } else {
          const btn = !live && !errorActive ? utils.queryByLabelText("资源") : null;
          if (btn) {
            seq.push("drawer:open");
            drawerOpen = true;
            await fireEvent.press(btn);
            await flushMicrotasks(2);
            resetLiveness();
          } else seq.push("drawer:noop");
        }
      } else if (r < 0.82) {
        // 暂停恢复：抽屉开/错误层/控制栏淡出时记 noop
        const label = userPaused ? "播放" : "暂停";
        const btn = !drawerOpen && !errorActive ? utils.queryAllByLabelText(label)[0] ?? null : null; // [0]=中心钮（底栏暂停已删，全屏唯一）
        if (btn) {
          seq.push(userPaused ? "resume" : "pause");
          userPaused = !userPaused;
          pauseModelValid = userPaused;
          await fireEvent.press(btn);
          await flushMicrotasks(2);
          resetLiveness(); // 挂起/恢复均重计
        } else seq.push("pause:noop");
      } else if (r < 0.88) {
        const newEp = 1 + Math.floor(rand() * 3);
        seq.push(`episode:${newEp}`);
        const epChanged = newEp !== ep;
        if (epChanged) {
          attemptSeq += 1; // 切回旧集也是新 attempt（M1 代次）
          pendingAttempt = ""; // 切集切走：旧 attempt pending 失效
          userPaused = false; // 新 attempt 清用户暂停挂起
          pauseModelValid = true;
          frameSeen = false; // 新 attempt 首帧闩锁重置（同集重渲染不构成新 attempt）
          errorActive = false; // 切集清错误态
        }
        ep = newEp;
        await rerenderWith({ ep }, 2);
        if (epChanged) resetLiveness();
      } else if (r < 0.92) {
        // 骨架遮盖开关（L1 事件池）：挂起起播计时，露出后重计
        hidden = !hidden;
        seq.push(hidden ? "hidden:on" : "hidden:off");
        await rerenderWith({ accessibilityHidden: hidden }, 2);
        resetLiveness();
      } else if (r < 0.96) {
        // 源切换（L1 事件池）：A-D 往返含切回旧源（闩锁碰撞路径）；
        // 直播轮次记 noop 保 I4 口径
        if (live) {
          seq.push("source:noop(live)");
        } else {
          const newSource = "ABCD"[Math.floor(rand() * 4)];
          seq.push(`source:${newSource}`);
          const changed = newSource !== curSource;
          if (changed) {
            curSource = newSource;
            attemptSeq += 1;
            pendingAttempt = ""; // 换源切走：旧 attempt pending 失效，切回不豁免
            userPaused = false;
            pauseModelValid = true;
            frameSeen = false;
            errorActive = false; // 切源清错误态
          }
          await rerenderWith({ source: curSource }, 2);
          if (changed) resetLiveness();
        }
      } else if (step >= 8) {
        seq.push("unmount");
        unmounted = true;
        countAtUnmount = onAutoSwitch.mock.calls.length;
        await act(async () => {
          utils.unmount();
        });
      } else {
        await clockStep(100, "clock:100");
      }
      check(trigger, step, step === eventCount - 1);
    }
    if (!unmounted) {
      await act(async () => {
        utils.unmount();
      });
    }
    jest.clearAllTimers();
    Object.keys(mockListeners).forEach((k) => delete mockListeners[k]);
    mockPlayer.currentTime = 0;
  }
};

describe("属性测试：缓冲超时/换源竞速状态机（种子化随机时序）", () => {
  it("属性 chunk0：30 轮随机时序不变量（seed 基数 20261225，50 区间抽样）", async () => {
    await runPropertyRounds(0, 30);
  }, 120000);
  it("属性 chunk1：30 轮随机时序不变量（50 种子区间抽样）", async () => {
    await runPropertyRounds(1, 30);
  }, 120000);
  it("属性 chunk2：30 轮随机时序不变量（50 种子区间抽样）", async () => {
    await runPropertyRounds(2, 30);
  }, 120000);
  it("属性 chunk3：30 轮随机时序不变量（50 种子区间抽样）", async () => {
    await runPropertyRounds(3, 30);
  }, 120000);
});
