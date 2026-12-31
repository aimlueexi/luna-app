// QA 修前红用例（2026-12-26 整批残留；Lu 定版删慢态提示条 +
// 字幕 overlay 取代 C1 状态槽/chip 基线，非删弱：无慢态渲染、
// 慢因只进隐藏播报、字幕锚位 barH+6（A1）不随慢态移位；
// B1 锁屏会话级：切集/切源不解锁、换片解锁）。
// 本文件：UI1-9/UI10a-c、探活门控复核两路径（§3.1）、B1-B6/B8-B10。
// 只写测试不改业务代码。守护型（修前应绿）用例名带「守护」。
// CI 稳定：假时钟推进、条件等待，mock 延迟差 >=300ms。
import { act, cleanup, fireEvent, render, within } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { Dimensions, StyleSheet } from "react-native";
import * as SafeArea from "react-native-safe-area-context";
import {
  PlayerPage,
  __setBufferSwitchMsForTest,
  __setFirstFrameSwitchMsForTest,
  __setSlowBufferMsForTest,
} from "../src/Player";
import { PlayerSkeletonView } from "../src/PlaybackFailure";
import { __resetOrientationControllerForTest } from "../src/orientation";
import { tr, trf } from "../src/i18n";

declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");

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
// 同帧连点直调 press handler：RNTL v14 host 树 props 无 onPress
// （在 fiber memoizedProps 上，fireEvent 亦如此查找），且 fireEvent
// 自带 act 包装、嵌套未 await 报 overlapping act。直调 handler
// 保留同 tick 连点竞态语义，单点仍走 fireEvent。
const pressHandlerOf = (node: any): (() => void) | null => {
  let cur = node;
  while (cur) {
    let fiber = cur.unstable_fiber;
    while (fiber) {
      const h = fiber.memoizedProps?.onPress ?? fiber.memoizedProps?.testOnly_onPress;
      if (typeof h === "function") return h;
      if (!fiber.return || typeof fiber.return.type === "string") break;
      fiber = fiber.return;
    }
    cur = cur.parent;
  }
  return null;
};
const spinners = (utils: any) =>
  walkAll(utils).filter((n) => (typeof n.type === "string" ? n.type : n.type?.name) === "ActivityIndicator");
const liveRegions = (utils: any, text?: string) =>
  walkAll(utils).filter((n) => n.props?.accessibilityLiveRegion === "polite" &&
    (text === undefined || JSON.stringify(n.props?.children ?? "").includes(text) ||
      (n.children || []).some((c: any) => c === text)));
// 第二批：锁屏入口迁入顶栏「更多」抽屉，常驻栏无锁钮。
const lockViaMore = async (utils: any) => {
  await fireEvent.press(utils.getByLabelText("更多"));
  await flush();
  await fireEvent.press(utils.getByLabelText("锁定"));
  await flush();
};

const SOURCES = [
  { id: "s1", name: "源A", api: "https://cms-a.example.com/api", enabled: true, isDefault: true },
  { id: "s2", name: "源B", api: "https://cms-b.example.com/api", enabled: true },
];
type Opts = {
  ep?: number; episodes?: number; live?: boolean; probes?: any; lang?: string;
  sources?: any[]; autoPlay?: boolean; subtitleUrl?: string; itemExtra?: any;
  launchTick?: number; title?: string; itemId?: string; sourceApi?: string;
};
const renderPlayer = async (opts: Opts = {}) => {
  const cur: any = {
    ep: 1, episodes: 3, live: false, lang: "zh-CN", sources: SOURCES,
    probes: { s2: { status: "ok", ms: 10, streamMs: 10, probedAt: Date.now() } },
    autoPlay: false, subtitleUrl: "", itemExtra: {}, launchTick: 0,
    title: "播放测试剧", itemId: "cms-601", sourceApi: SOURCES[0].api,
    ...opts,
  };
  const onAutoSwitch: any = jest.fn();
  const probe: any = jest.fn();
  const showToast: any = jest.fn();
  const build = () => {
    const item: any = cur.live
      ? { id: "live-cctv1", title: "CCTV-1 综合", poster: "", category: "直播", episodes: 1, episodeUrls: ["https://live.example.com/cctv1.m3u8"], ...cur.itemExtra }
      : {
          id: cur.itemId, cmsId: "601", title: cur.title, poster: "", category: "电视剧",
          year: "2024", episodes: cur.episodes, cmsSourceApi: cur.sourceApi,
          cmsSourceName: "源A",
          episodeUrls: Array.from({ length: cur.episodes }, (_, i) => `https://a.com/${i + 1}.m3u8`),
          ...cur.itemExtra,
        };
    return (
      <PlayerPage
        {...({
          item, launchTick: cur.launchTick, selectedEpisode: cur.ep,
          setSelectedEpisode: (n: number) => { cur.ep = n; },
          lang: cur.lang,
          t: (k: string) => tr(cur.lang as any, k),
          tf: (k: string, v: any) => trf(cur.lang as any, k, v),
          prefs: { autoPlay: cur.autoPlay, loopSingle: false, quality: "AUTO", speed: 1, subtitles: !!cur.subtitleUrl, subtitleUrl: cur.subtitleUrl },
          setQuality: () => {}, setSpeed: () => {}, setAspect: () => {},
          videoSources: cur.sources, adultFilter: true, hideAdultSource: false,
          probes: cur.probes, probe, resumePosition: 0, related: [],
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
  return { utils, onAutoSwitch, rerenderWith, probe, showToast, cur };
};

const mockInsets = (SafeArea as any).useSafeAreaInsets() as any;
const setWindow = (w: number, h: number, fontScale = 1) => {
  Dimensions.set({
    window: { width: w, height: h, scale: 2, fontScale },
    screen: { width: w, height: h, scale: 2, fontScale },
  } as any);
};
beforeEach(async () => {
  useFake();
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
  (globalThis as any).fetch = jest.fn(async () => ({
    ok: true, status: 200, json: async () => ({}),
    text: async () => "WEBVTT\n\n00:00.000 --> 00:10.000\n字幕标记文本\n",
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

const enterSlow = async () => {
  await emit("statusChange", { status: "readyToPlay" });
  await emit("statusChange", { status: "loading" });
  await emit("playingChange", { isPlaying: false });
  await advance(1300); // slowBufferMs=1000 + 300 差距
};
const enterLandscape = async (utils: any) => {
  await fireEvent.press(utils.getByLabelText("全屏"));
  await flush();
};

// ================= UI1-9 删慢态（Lu 定版取代 C1 状态槽） =================
describe("UI1-9 竖屏删慢态：区内只转圈、无慢态渲染、切换钮恒在", () => {
  const belowTextsOf = (utils: any) =>
    walkAll({ container: utils.getByTestId("player-below-scroll") })
      .map((n) => n.props?.children).filter((c) => typeof c === "string");
  it("UI1/UI3/UI5/UI9 慢态：无 pill/缓冲文字/可见慢因/慢态行，源卡恒在、播报保留", async () => {
    const { utils } = await renderPlayer();
    const below = () => within(utils.getByTestId("player-below-scroll"));
    expect(utils.queryByTestId("slow-status-row")).toBeNull();
    expect(utils.queryByText("网络较慢，可尝试换源")).toBeNull();
    below().getByText("源A");
    await enterSlow();
    expect(utils.queryByTestId("player-buffering")).toBeNull();
    expect(utils.queryByText("正在缓冲…")).toBeNull();
    expect(spinners(utils).length).toBeGreaterThanOrEqual(1);
    // 等价守护：慢因零上屏（下方区亦无），只进隐藏播报
    expect(belowTextsOf(utils)).not.toContain("网络较慢，可尝试换源");
    expect(utils.queryByTestId("slow-status-row")).toBeNull();
    expect(below().queryAllByText("切换资源").length).toBeGreaterThanOrEqual(1);
    expect(liveRegions(utils, "网络较慢").length).toBeGreaterThanOrEqual(1);
    await emit("statusChange", { status: "readyToPlay" });
    await flush();
    expect(utils.queryByText("网络较慢，可尝试换源")).toBeNull();
    expect(utils.queryByTestId("slow-status-row")).toBeNull();
    expect(below().queryAllByText("切换资源").length).toBeGreaterThanOrEqual(1);
  });

  it("UI5/UI9 零占位恒高：慢/非慢下方区文本集全等（无状态槽增删）", async () => {
    const { utils } = await renderPlayer();
    const before = belowTextsOf(utils);
    await enterSlow();
    expect(belowTextsOf(utils)).toEqual(before);
    await emit("statusChange", { status: "readyToPlay" });
    await flush();
    expect(belowTextsOf(utils)).toEqual(before);
  });

  it("UI3 英文慢因不上屏只播报（UI6 字体封顶归字幕/切换钮）", async () => {
    const { utils } = await renderPlayer({ lang: "en" });
    await enterSlow();
    expect(utils.queryByText("Slow network. Try another source")).toBeNull();
    expect(utils.queryByTestId("slow-status-row")).toBeNull();
    expect(liveRegions(utils, "Slow network").length).toBeGreaterThanOrEqual(1);
    expect(utils.queryByText("Buffering…")).toBeNull();
    expect(utils.queryByTestId("player-buffering")).toBeNull();
  });

  it("单源慢态：无可见慢因、无切换钮（enabledCount=1）", async () => {
    const { utils } = await renderPlayer({ sources: [SOURCES[0]] });
    await enterSlow();
    const below = within(utils.getByTestId("player-below-scroll"));
    expect(belowTextsOf(utils)).not.toContain("网络较慢，可尝试换源");
    expect(utils.queryByTestId("slow-status-row")).toBeNull();
    expect(below.queryAllByText("切换资源")).toHaveLength(0);
    expect(liveRegions(utils, "网络较慢").length).toBeGreaterThanOrEqual(1);
  });

  it("无源卡（enabledCount=0）慢态：无慢态行/可见慢因，播报恰一通道", async () => {
    const { utils } = await renderPlayer({ sources: SOURCES.map((x) => ({ ...x, enabled: false })) });
    await enterSlow();
    expect(utils.queryByText("网络较慢，可尝试换源")).toBeNull();
    expect(utils.queryByTestId("slow-status-row")).toBeNull();
    expect(utils.queryByTestId("player-buffering")).toBeNull();
    expect(liveRegions(utils, "网络较慢")).toHaveLength(1);
  });

  it("非慢态缓冲文字删除（守护界面干净）：loading 未满慢阈值只有转圈无文字", async () => {
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await emit("statusChange", { status: "loading" });
    await emit("playingChange", { isPlaying: false });
    await advance(400);
    expect(utils.queryByText("正在缓冲…")).toBeNull();
    expect(utils.queryByTestId("player-buffering")).toBeNull();
    expect(utils.queryByTestId("slow-status-row")).toBeNull();
    expect(spinners(utils).length).toBeGreaterThanOrEqual(1);
  });

  it("UI2 静态守卫：Player 无 bottom:94/top:50%+52 字面量锚定与 bufferingWrapPortrait", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "src", "Player.tsx"), "utf8");
    expect(src).not.toMatch(/bufferingWrapPortrait/);
    expect(src).not.toMatch(/bottom:\s*94\b/);
    expect(src).not.toMatch(/marginTop:\s*52\b/);
    // 字幕兜底 108 字面量一并清零（改实测/公式）
    expect(src).not.toMatch(/\?\s*108\s*:/);
  });
});

// ================= UI4/UI6/UI7/UI8 横屏删 chip + 字幕 overlay =================
describe("UI4/6/7/8 横屏无 chip，字幕 overlay 锚位不随慢态移位", () => {
  const cueBottom = (utils: any) => {
    const node = utils.queryByText("字幕标记文本");
    if (!node) return null;
    const st = ancestors(node).map((n) => flat(n.props?.style)).find((x) => typeof x.bottom === "number");
    return st?.bottom ?? null;
  };
  it("横屏慢态无 chip/pill/可见慢因，只转圈、播报保留", async () => {
    setWindow(844, 390);
    const { utils } = await renderPlayer();
    await enterLandscape(utils);
    await enterSlow();
    expect(utils.queryByText("网络较慢，可尝试换源")).toBeNull();
    expect(utils.queryByTestId("slow-status-row")).toBeNull();
    const chips = walkAll(utils).filter((n) => {
      const st = flat(n.props?.style);
      return st.height === 44 && st.borderRadius === 999 && st.position === "absolute";
    });
    expect(chips).toHaveLength(0);
    expect(utils.queryByText("正在缓冲…")).toBeNull();
    expect(spinners(utils).length).toBeGreaterThanOrEqual(1);
    expect(liveRegions(utils, "网络较慢").length).toBeGreaterThanOrEqual(1);
  });

  it("横屏字幕锚随底栏实测高：onLayout 注入布局高106（扣垫层12）后 overlay bottom=100", async () => {
    setWindow(844, 390);
    const { utils } = await renderPlayer({ subtitleUrl: "https://subs.example.com/a.vtt" });
    await enterLandscape(utils);
    const bar = utils.getByTestId("player-bottom-bar");
    await fireEvent(bar, "layout", { nativeEvent: { layout: { width: 844, height: 106, x: 0, y: 284 } } });
    await emit("statusChange", { status: "readyToPlay" });
    await emit("timeUpdate", { currentTime: 1, bufferedPosition: 5 });
    await flush();
    expect(cueBottom(utils)).toBe(100); // (106-12)+6
  });

  it("UI8 横屏慢态不挪字幕：慢态前后 overlay bottom 全等（注入布局高72扣垫层+6=66）", async () => {
    setWindow(844, 390);
    const { utils } = await renderPlayer({ subtitleUrl: "https://subs.example.com/a.vtt" });
    await enterLandscape(utils);
    await fireEvent(utils.getByTestId("player-bottom-bar"), "layout", { nativeEvent: { layout: { width: 844, height: 72, x: 0, y: 318 } } });
    await emit("statusChange", { status: "readyToPlay" });
    await emit("timeUpdate", { currentTime: 1, bufferedPosition: 5 });
    await flush();
    const before = cueBottom(utils);
    expect(before).toBe(66);
    await emit("statusChange", { status: "loading" });
    await emit("playingChange", { isPlaying: false });
    await advance(1300);
    expect(utils.queryByText("网络较慢，可尝试换源")).toBeNull();
    expect(cueBottom(utils)).toBe(before);
    await emit("statusChange", { status: "readyToPlay" });
    await flush();
    expect(cueBottom(utils)).toBe(before);
  });

  it("UI8 竖屏字幕 overlay 不被慢态覆盖：cue 在场、锚位 66（A1）、下方区无慢因", async () => {
    const { utils } = await renderPlayer({ subtitleUrl: "https://subs.example.com/a.vtt" });
    await emit("statusChange", { status: "readyToPlay" });
    await emit("timeUpdate", { currentTime: 1, bufferedPosition: 5 });
    await flush();
    expect(cueBottom(utils)).toBe(66);
    await emit("statusChange", { status: "loading" });
    await emit("playingChange", { isPlaying: false });
    await advance(1300);
    utils.getByText("字幕标记文本");
    expect(cueBottom(utils)).toBe(66);
    const below = within(utils.getByTestId("player-below-scroll"));
    expect(below.queryAllByText("网络较慢，可尝试换源")).toHaveLength(0);
    expect(utils.queryByTestId("slow-status-row")).toBeNull();
  });
});

// ================= UI10a-c 骨架交接 =================
describe("UI10a-c 骨架与 Player 交接同构", () => {
  const skeletonItem: any = {
    id: "cms-601", cmsId: "601", title: "播放测试剧", poster: "", category: "电视剧",
    genre: ["剧情"], year: "2024", area: "中国大陆", lang: "国语",
    currentUpdate: "更新至第3集", episodes: 3, cmsSourceApi: SOURCES[0].api, cmsSourceName: "源A",
  };
  const renderSkeleton = async (item: any = skeletonItem) =>
    render(
      <PlayerSkeletonView
        {...({
          item, ep: 1, status: "loading", phase: "fetch", startedAt: Date.now(),
          switchDisabled: false,
          t: (k: string) => tr("zh-CN" as any, k),
          tf: (k: string, v: any) => trf("zh-CN" as any, k, v),
          onRetry: () => {}, onSwitchFastest: () => {}, onBack: () => {},
          onOpenSources: () => {}, onToggleLandscape: () => {}, onSelectEpisode: () => {},
          related: [], pipSupported: false,
        } as any)}
      />,
    );

  it("UI10a 骨架与 Player 底栏同为五项、无播放钮与假控件", async () => {
    const five = ["选集", "资源", "倍速", "字幕", "全屏"];
    const fake = ["播放", "暂停", "上一集", "下一集", "画质", "音量", "锁定", "投屏", "画中画"];
    const sk: any = await renderSkeleton();
    const controls = within(sk.getByTestId("player-skeleton-controls"));
    for (const label of five) controls.getByLabelText(label);
    for (const label of fake) expect(controls.queryByLabelText(label)).toBeNull();
    await act(async () => { cleanup(); });
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    const bar = within(utils.getByTestId("player-bottom-bar"));
    for (const label of five) bar.getByLabelText(label);
    for (const label of fake) expect(bar.queryByLabelText(label)).toBeNull();
  });

  it("UI10c meta 同口径：骨架与 Player meta 文本一致（字段并集去重）", async () => {
    const sk: any = await renderSkeleton();
    const skBelow = within(sk.getByTestId("player-skeleton-below"));
    const skMeta = walkAll(sk).map((n) => n.children?.[0]).filter((c) => typeof c === "string" && c.includes("2024"));
    await act(async () => { cleanup(); });
    const { utils } = await renderPlayer({
      itemExtra: { genre: ["剧情"], area: "中国大陆", lang: "国语", currentUpdate: "更新至第3集" },
    });
    const pMeta = walkAll(utils).map((n) => n.children?.[0]).filter((c) => typeof c === "string" && c.includes("2024"));
    expect(skMeta.length).toBeGreaterThanOrEqual(1);
    expect(pMeta).toContain(skMeta[0]);
     // Lu 定版删慢态行：骨架下方区无 slow-status-row（零空槽交接）
     expect(skBelow.queryByTestId("slow-status-row")).toBeNull();
  });

  it("UI10c buildPlayerMeta 共享函数：缺字段不造假、重复字段去重", () => {
    let mod: any = null;
    try { mod = require("../src/playerMeta"); } catch { mod = null; }
    const build = mod?.buildPlayerMeta ?? require("../src/PlaybackFailure").buildPlayerMeta;
    expect(typeof build).toBe("function");
    expect(build({ year: "2024", category: "电视剧", genre: ["剧情", "剧情"], area: "", currentUpdate: "更新至第3集" }))
      .toBe("2024 · 电视剧 · 剧情 · 更新至第3集");
    expect(build({})).toBe("");
    expect(build({ year: "2024" })).toBe("2024");
  });

  it("UI10b 骨架/Player 底栏构成同源：两文件共用 bottomBarMetrics（静态守卫）", () => {
    const pf = fs.readFileSync(path.join(__dirname, "..", "src", "PlaybackFailure.tsx"), "utf8");
    const pl = fs.readFileSync(path.join(__dirname, "..", "src", "Player.tsx"), "utf8");
    expect(pf).toMatch(/bottomBarMetrics/);
    expect(pl).toMatch(/bottomBarMetrics|playerGeometry/);
  });
});

// ================= §3.1 探活门控（2026-12-31：partial 不延期、slow 硬上限+2s） =================
describe("§3.1 候选门控 partial 不延期（两路径同构）", () => {
  const slowProbe = { s2: { status: "ok", ms: 6000, streamMs: 6000, probedAt: Date.now(), episodes: 3, hit: { title: "播放测试剧", year: "2024", episodes: 3, episodeUrls: ["https://b.com/1.m3u8"] } } };
  const probingProbe = { s2: { status: "probing" } };
  const fastProbe = { s2: { status: "ok", ms: 500, streamMs: 500, probedAt: Date.now(), episodes: 3, hit: { title: "播放测试剧", year: "2024", episodes: 3, episodeUrls: ["https://b.com/1.m3u8"] } } };

  it("首帧路径：阈值时 partial（probing）到点即切不延期", async () => {
    __setFirstFrameSwitchMsForTest(2000);
    const { onAutoSwitch } = await renderPlayer({ probes: probingProbe });
    await advance(1999);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await advance(1); // 阈值到点：证据迟到不拖用户，partial 立切
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
    await advance(5000);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1); // 不重复切
  });

  it("缓冲路径：阈值时 partial 到点即切不延期", async () => {
    __setBufferSwitchMsForTest(2000);
    const { onAutoSwitch } = await renderPlayer({ probes: probingProbe });
    await emit("statusChange", { status: "readyToPlay" });
    await emit("statusChange", { status: "loading" });
    await emit("playingChange", { isPlaying: false });
    await advance(1999);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await advance(1);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });

  it("候选全落定慢（slow-confirmed）：延期到硬上限才切，延期不烧上限", async () => {
    __setFirstFrameSwitchMsForTest(2000);
    const { onAutoSwitch } = await renderPlayer({ probes: slowProbe });
    await advance(3999); // 阈值2s + slow 硬上限2s = 4s，未到不切
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await advance(1);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });

  it("延期期出画面得救：不切（守护）", async () => {
    __setFirstFrameSwitchMsForTest(2000);
    const { onAutoSwitch } = await renderPlayer({ probes: slowProbe });
    await advance(2300);
    await emit("statusChange", { status: "readyToPlay" });
    await advance(10000);
    expect(onAutoSwitch).not.toHaveBeenCalled();
  });

  it("延期期用户暂停挂起：复核 tick 不切（守护）", async () => {
    __setBufferSwitchMsForTest(2000);
    const { utils, onAutoSwitch } = await renderPlayer({ probes: slowProbe });
    await emit("statusChange", { status: "readyToPlay" });
    await emit("statusChange", { status: "loading" });
    await emit("playingChange", { isPlaying: false });
    await advance(2300);
    await fireEvent.press(utils.getByLabelText("暂停"));
    await advance(10000);
    expect(onAutoSwitch).not.toHaveBeenCalled();
  });

  it("attempt 切换清复核表：旧 attempt 延期表不触发新 attempt 切源", async () => {
    __setFirstFrameSwitchMsForTest(2000);
    const { onAutoSwitch, rerenderWith } = await renderPlayer({ probes: probingProbe });
    await advance(2000);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1); // partial 到点即切（旧 attempt 恰一次）
    await rerenderWith({ ep: 2, probes: fastProbe });
    await emit("statusChange", { status: "readyToPlay" });
    await advance(5000);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1); // 旧复核表不触发新 attempt 再切
  });
});

// ================= B1 attempt keyed / 锁屏会话级 =================
describe("B1 首帧不继承旧态 + 锁屏会话级（切集/切源不解锁、换片解锁）", () => {
  it("切集首帧无旧暂停图标（守护行为）：暂停中切集（自动连播口径）新 attempt 显暂停钮非播放", async () => {
    const { utils, rerenderWith } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await fireEvent.press(utils.getByLabelText("暂停"));
    expect(utils.getAllByLabelText("播放")).toHaveLength(1);
    await rerenderWith({ ep: 2 });
    // 首帧（不靠 effect 后擦除）：新 attempt 默认播放意图
    expect(utils.queryAllByLabelText("播放")).toHaveLength(0);
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
  });

  it("切源首帧无旧错误层/缓冲慢态（守护行为）", async () => {
    const { utils, rerenderWith } = await renderPlayer();
    await enterSlow();
    await emit("statusChange", { status: "error" });
    await flush();
    utils.getByText("播放失败");
    await rerenderWith({ sourceApi: SOURCES[1].api });
    expect(utils.queryByText("播放失败")).toBeNull();
    expect(utils.queryByText("网络较慢，可尝试换源")).toBeNull();
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
  });

  it("旧 attempt 迟到 error 不污染新 attempt（切集后旧错误事件）", async () => {
    const { utils, rerenderWith } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await rerenderWith({ ep: 2 });
    await emit("statusChange", { status: "readyToPlay" });
    await flush();
    expect(utils.queryByText("播放失败")).toBeNull();
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
  });

  it("锁屏会话级：锁屏后切集不解锁（守护）", async () => {
    const { utils, rerenderWith } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await lockViaMore(utils);
    await flush();
    expect(utils.queryByLabelText("锁定")).toBeNull();
    await rerenderWith({ ep: 2 });
    await flush();
    // 仍锁屏：无中心暂停/底栏，锁屏徽标在
    expect(utils.queryAllByLabelText("暂停")).toHaveLength(0);
    expect(utils.queryByTestId("player-bottom-bar")).toBeNull();
  });

  it("锁屏会话级：锁屏后切源不解锁，换片解锁（守护）", async () => {
    const { utils, rerenderWith } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await lockViaMore(utils);
    await flush();
    await rerenderWith({ sourceApi: SOURCES[1].api });
    await flush();
    expect(utils.queryAllByLabelText("暂停")).toHaveLength(0);
    await rerenderWith({ itemId: "cms-999", title: "另一部剧", launchTick: 1 });
    await flush();
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
    // 换片已解锁：更多抽屉内锁屏入口重新可达（常驻栏无锁钮）
    await fireEvent.press(utils.getByLabelText("更多"));
    await flush();
    utils.getByTestId("player-more-drawer");
    utils.getByLabelText("锁定");
    await fireEvent.press(utils.getAllByLabelText("关闭").at(-1)!);
    await flush();
  });

  it("B1 keyed 派生静态守卫：无 effect 事后擦除 userPaused/ended/error", () => {
    const srcText = fs.readFileSync(path.join(__dirname, "..", "src", "Player.tsx"), "utf8");
    expect(srcText).not.toMatch(/useEffect\(\(\) => \{ setUserPaused\(false\); \}, \[attemptKey\]\)/);
    expect(srcText).toMatch(/attemptKey/);
  });

  it("暂停中手动切集携带暂停意图（startPaused）：新 attempt 保持暂停", async () => {
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await fireEvent.press(utils.getByLabelText("暂停"));
    expect(utils.getAllByLabelText("播放")).toHaveLength(1);
    // 经选集网格手动切第 2 集
    const below = within(utils.getByTestId("player-below-scroll"));
    await fireEvent.press(below.getByLabelText("第2集"));
    await flush();
    expect(utils.getAllByLabelText("播放")).toHaveLength(1);
    expect(utils.queryAllByLabelText("暂停")).toHaveLength(0);
  });
});

// ================= B2 togglePlay =================
describe("B2 togglePlay 同帧连点/异常回滚/ended 重播/守卫", () => {
  it("同帧双击终态与奇偶一致：暂停->播放，pause/play 各 1", async () => {
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    mockPlayer.play.mockClear(); mockPlayer.pause.mockClear();
    const btn = utils.getByLabelText("暂停");
    const press = pressHandlerOf(btn);
    expect(typeof press).toBe("function");
    await act(async () => {
      press!();
      press!();
    });
    await flush();
    expect(mockPlayer.pause).toHaveBeenCalledTimes(1);
    expect(mockPlayer.play).toHaveBeenCalledTimes(1);
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
  });

  it("同帧三击终态暂停：pause 2 play 1", async () => {
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    mockPlayer.play.mockClear(); mockPlayer.pause.mockClear();
    const btn = utils.getByLabelText("暂停");
    const press = pressHandlerOf(btn);
    expect(typeof press).toBe("function");
    await act(async () => {
      press!();
      press!();
      press!();
    });
    await flush();
    expect(mockPlayer.pause).toHaveBeenCalledTimes(2);
    expect(mockPlayer.play).toHaveBeenCalledTimes(1);
    expect(utils.getAllByLabelText("播放")).toHaveLength(1);
  });

  it("player.pause 抛错回滚：UI 仍暂停钮且可再点成功", async () => {
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    mockPlayer.pause.mockImplementationOnce(() => { throw new Error("native fail"); });
    await fireEvent.press(utils.getByLabelText("暂停"));
    await flush();
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
    expect(utils.queryAllByLabelText("播放")).toHaveLength(0);
    await fireEvent.press(utils.getByLabelText("暂停"));
    await flush();
    expect(utils.getAllByLabelText("播放")).toHaveLength(1);
  });

  it("error 态 toggle 无操作（守卫）：中心钮不存在、play/pause 不增", async () => {
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await emit("statusChange", { status: "error" });
    await flush();
    mockPlayer.play.mockClear(); mockPlayer.pause.mockClear();
    expect(utils.queryAllByLabelText("暂停")).toHaveLength(0);
    expect(utils.queryAllByLabelText("播放")).toHaveLength(0);
    expect(mockPlayer.play).not.toHaveBeenCalled();
    expect(mockPlayer.pause).not.toHaveBeenCalled();
  });
});

// ================= B3 暂停/锁屏报错不自动切 =================
describe("B3 报错自动切源无视暂停/锁屏修复（D4 口径）", () => {
  it("暂停中报错：停失败页、不自动切、不烧上限；手动重试可播", async () => {
    const { utils, onAutoSwitch } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await fireEvent.press(utils.getByLabelText("暂停"));
    await emit("statusChange", { status: "error" });
    await flush();
    utils.getByText("播放失败");
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await fireEvent.press(utils.getByLabelText("重试"));
    await flush();
    expect(utils.queryByText("播放失败")).toBeNull();
  });

  it("锁屏中报错：不自动切；解锁后不追溯自动切", async () => {
    const { utils, onAutoSwitch } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await lockViaMore(utils);
    await flush();
    await emit("statusChange", { status: "error" });
    await flush();
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await advance(3000);
    expect(onAutoSwitch).not.toHaveBeenCalled();
  });

  it("未暂停报错自动切行为不变（守护回归）", async () => {
    const { onAutoSwitch } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await emit("statusChange", { status: "error" });
    await flush();
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });
});

// ================= B4 慢缓冲定时器 =================
describe("B4 慢缓冲定时器跨态清理", () => {
  it("暂停后满慢阈值不出慢态", async () => {
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await emit("statusChange", { status: "loading" });
    await emit("playingChange", { isPlaying: false });
    await fireEvent.press(utils.getByLabelText("暂停"));
    await advance(2000);
    expect(utils.queryByText("网络较慢，可尝试换源")).toBeNull();
    // 恢复播放后旧表不得立即置慢态（暂停已清表，慢态重新计时）
    await fireEvent.press(utils.getByLabelText("播放"));
    await advance(400);
    expect(utils.queryByText("网络较慢，可尝试换源")).toBeNull();
    expect(utils.queryByTestId("player-buffering")).toBeNull();
  });

  it("报错后无慢态渲染（删慢态等价守护）", async () => {
    const { utils } = await renderPlayer();
    await enterSlow();
    expect(utils.queryByText("网络较慢，可尝试换源")).toBeNull();
    expect(liveRegions(utils, "网络较慢").length).toBeGreaterThanOrEqual(1);
    await emit("statusChange", { status: "error" });
    await flush();
    expect(utils.queryByText("网络较慢，可尝试换源")).toBeNull();
    expect(utils.queryByTestId("slow-status-row")).toBeNull();
    utils.getByText("播放失败");
  });

  it("切集后旧慢表不置新集慢态：新集未满阈值无慢因", async () => {
    const { utils, rerenderWith } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await emit("statusChange", { status: "loading" });
    await emit("playingChange", { isPlaying: false });
    await advance(700); // 旧表 1000ms 未到
    await rerenderWith({ ep: 2 });
    await emit("statusChange", { status: "loading" });
    await emit("playingChange", { isPlaying: false });
    await advance(700); // 旧截止点已过、新集自身 1000ms 未满
    expect(utils.queryByText("网络较慢，可尝试换源")).toBeNull();
    expect(utils.queryByTestId("player-buffering")).toBeNull();
  });

  it("锁屏后无慢态渲染且满阈值不复现", async () => {
    const { utils } = await renderPlayer();
    await enterSlow();
    expect(utils.queryByText("网络较慢，可尝试换源")).toBeNull();
    // 慢态下控制层在场可锁屏
    await lockViaMore(utils);
    await flush();
    await advance(2000);
    expect(utils.queryByText("网络较慢，可尝试换源")).toBeNull();
    expect(utils.queryByTestId("slow-status-row")).toBeNull();
  });
});

// ================= B5 播完变体 =================
describe("B5 播完死区消除（最后一集/单片重播、播完+缓冲、连播口径）", () => {
  const playToEnd = async () => {
    mockPlayer.duration = 100;
    mockPlayer.currentTime = 99;
    await emit("timeUpdate", { currentTime: 99, bufferedPosition: 100 });
    await emit("playToEnd");
    await flush();
  };

  it("最后一集播完见重播钮且可播（seek 0 + play）", async () => {
    const { utils } = await renderPlayer({ ep: 3 });
    await emit("statusChange", { status: "readyToPlay" });
    await playToEnd();
    const replay = utils.getByLabelText("重播");
    mockPlayer.play.mockClear();
    await fireEvent.press(replay);
    await flush();
    expect(mockPlayer.play).toHaveBeenCalled();
    expect(mockPlayer.currentTime).toBe(0);
  });

  it("单片播完见重播钮", async () => {
    const { utils } = await renderPlayer({ episodes: 1, ep: 1 });
    await emit("statusChange", { status: "readyToPlay" });
    await playToEnd();
    utils.getByLabelText("重播");
  });

  it("有下一集播完显下一集大钮（守护）且无重播死区", async () => {
    const { utils } = await renderPlayer({ ep: 1 });
    await emit("statusChange", { status: "readyToPlay" });
    await playToEnd();
    expect(utils.queryAllByText("下一集").length).toBeGreaterThanOrEqual(1);
  });

  it("播完+缓冲并存：ended 优先重播在场、转圈停、±10 隐藏", async () => {
    const { utils } = await renderPlayer({ ep: 3 });
    await emit("statusChange", { status: "readyToPlay" });
    await playToEnd();
    await emit("statusChange", { status: "loading" });
    await flush();
    utils.getByLabelText("重播");
    expect(spinners(utils)).toHaveLength(0);
    expect(utils.queryByLabelText("前进10秒")).toBeNull();
    expect(utils.queryByLabelText("后退10秒")).toBeNull();
  });

  it("自动连播开且有下一集：自动跳集不显钮（守护）", async () => {
    const { utils, cur } = await renderPlayer({ ep: 1, autoPlay: true });
    await emit("statusChange", { status: "readyToPlay" });
    await playToEnd();
    expect(cur.ep).toBe(2);
    expect(utils.queryByLabelText("重播")).toBeNull();
  });

  it("ended 态 toggle=重播：中心播放钮点按 seek0+play 清 ended", async () => {
    const { utils } = await renderPlayer({ ep: 3 });
    await emit("statusChange", { status: "readyToPlay" });
    await playToEnd();
    mockPlayer.play.mockClear();
    const btn = utils.queryByLabelText("重播") || utils.getByLabelText("播放");
    await fireEvent.press(btn);
    await flush();
    expect(mockPlayer.currentTime).toBe(0);
    expect(mockPlayer.play).toHaveBeenCalled();
  });
});

// ================= B6 读屏动作与播报 =================
describe("B6 控制隐藏读屏暂停入口 + 状态播报", () => {
  it("视频区容器 accessibilityActions 含暂停/播放且 onAccessibilityAction 生效", async () => {
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    const zone = walkAll(utils).find((n) =>
      Array.isArray(n.props?.accessibilityActions) &&
      n.props.accessibilityActions.some((a: any) => /pause|暂停/.test(`${a.name} ${a.label || ""}`)));
    expect(zone).toBeTruthy();
    mockPlayer.pause.mockClear();
    const action = zone.props.accessibilityActions.find((a: any) => /pause|暂停/.test(`${a.name} ${a.label || ""}`));
    await act(async () => {
      zone.props.onAccessibilityAction({ nativeEvent: { actionName: action.name } });
    });
    await flush();
    expect(mockPlayer.pause).toHaveBeenCalledTimes(1);
    expect(utils.getAllByLabelText("播放")).toHaveLength(1);
  });

  it("缓冲/慢态进入各有 polite 播报节点（恰一 liveRegion 承载）", async () => {
    const { utils } = await renderPlayer();
    await enterSlow();
    const regions = liveRegions(utils);
    expect(regions.length).toBeGreaterThanOrEqual(1);
    const texts = regions.map((n) => JSON.stringify(n.props?.children ?? ""));
    expect(texts.some((s) => s.includes("网络较慢") || s.includes("缓冲"))).toBe(true);
  });

  it("锁屏期读屏只留解锁动作（无暂停 action）", async () => {
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await lockViaMore(utils);
    await flush();
    const zones = walkAll(utils).filter((n) => Array.isArray(n.props?.accessibilityActions));
    const allActions = zones.flatMap((n) => n.props.accessibilityActions.map((a: any) => `${a.name} ${a.label || ""}`));
    expect(allActions.some((s: string) => /unlock|解锁/.test(s))).toBe(true);
    expect(allActions.some((s: string) => /pause|暂停/.test(s))).toBe(false);
  });
});

// ================= B8 6 秒转圈窗口 / B9 直播慢态 =================
describe("B8 spinner 与 hasFrame 拆分（6-8s 窗口）", () => {
  it("6s 未出画面转圈仍在、±10 常显；出画面转圈停", async () => {
    const { utils } = await renderPlayer();
    await advance(6300);
    expect(spinners(utils).length).toBeGreaterThanOrEqual(1);
    utils.getByLabelText("前进10秒"); // ±10 首帧前常显（第二批）
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
    await emit("statusChange", { status: "readyToPlay" });
    await flush();
    expect(spinners(utils)).toHaveLength(0);
    utils.getByLabelText("前进10秒");
  });

  it("8s 慢态只转圈（首帧前无慢态渲染，播报保留）", async () => {
    __setSlowBufferMsForTest(8000);
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "loading" });
    await advance(8300);
    expect(spinners(utils).length).toBeGreaterThanOrEqual(1);
    const below = within(utils.getByTestId("player-below-scroll"));
    expect(below.queryAllByText("网络较慢，可尝试换源")).toHaveLength(0);
    expect(utils.queryByTestId("slow-status-row")).toBeNull();
    expect(liveRegions(utils, "网络较慢").length).toBeGreaterThanOrEqual(1);
  });
});

describe("B9 直播删慢态：无慢态渲染不给切换资源", () => {
  it("直播竖屏慢态：无可见慢因/慢态行、无切换资源钮、区内无 pill", async () => {
    const { utils } = await renderPlayer({ live: true });
    await enterSlow();
    expect(utils.queryByText("网络较慢，可尝试换源")).toBeNull();
    expect(utils.queryByTestId("slow-status-row")).toBeNull();
    expect(utils.queryAllByText("切换资源")).toHaveLength(0);
    expect(utils.queryByTestId("player-buffering")).toBeNull();
    expect(liveRegions(utils, "网络较慢").length).toBeGreaterThanOrEqual(1);
  });

  it("直播横屏慢态无 chip/可见慢因无钮，只转圈播报", async () => {
    setWindow(844, 390);
    const { utils } = await renderPlayer({ live: true });
    await enterLandscape(utils);
    await enterSlow();
    expect(utils.queryByText("网络较慢，可尝试换源")).toBeNull();
    expect(utils.queryByTestId("slow-status-row")).toBeNull();
    expect(utils.queryAllByText("切换资源")).toHaveLength(0);
    expect(spinners(utils).length).toBeGreaterThanOrEqual(1);
    expect(liveRegions(utils, "网络较慢").length).toBeGreaterThanOrEqual(1);
  });

  it("直播慢态不自动切源（守护）", async () => {
    __setFirstFrameSwitchMsForTest(2000);
    __setBufferSwitchMsForTest(2000);
    const { onAutoSwitch } = await renderPlayer({ live: true });
    await enterSlow();
    await advance(10000);
    expect(onAutoSwitch).not.toHaveBeenCalled();
  });
});

// ================= B10 窄屏几何（组件层） =================
describe("B10 窄屏中心钮/锁钮几何（组件层）", () => {
  it.each([320, 360, 390, 430])("宽 %s 中心行 gap 按公式（320->12/360->26/390->40/430->40）", async (w) => {
    setWindow(w, 844);
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    const expected = w === 320 ? 12 : w === 360 ? 26 : 40;
    const gaps = walkAll(utils).map((n) => flat(n.props?.style).gap).filter((g) => typeof g === "number");
    expect(gaps).toContain(expected);
  });

  it("320 更多抽屉锁屏行触控高 >=44，常驻栏无锁钮", async () => {
    setWindow(320, 700);
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    expect(utils.queryByLabelText("锁定")).toBeNull();
    await fireEvent.press(utils.getByLabelText("更多"));
    await flush();
    const lock = within(utils.getByTestId("player-more-drawer")).getByLabelText("锁定");
    const s = flat(lock.props.style);
    expect(s.minHeight).toBeGreaterThanOrEqual(44);
    expect(s.paddingVertical).toBeGreaterThanOrEqual(12);
  });
});

describe("B6 暂停/恢复播报（补）", () => {
  it("暂停与恢复经 liveRegion 播报", async () => {
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await fireEvent.press(utils.getByLabelText("暂停"));
    await flush();
    const texts1 = liveRegions(utils).map((n) => JSON.stringify(n.props?.children ?? ""));
    expect(texts1.some((x) => x.includes("暂停"))).toBe(true);
    await fireEvent.press(utils.getByLabelText("播放"));
    await flush();
    const texts2 = liveRegions(utils).map((n) => JSON.stringify(n.props?.children ?? ""));
    expect(texts2.some((x) => x.includes("播放") || x.includes("恢复"))).toBe(true);
  });
});
