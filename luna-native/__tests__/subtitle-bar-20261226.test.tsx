// QA 用例（2026-12-26 Lu 定版：字幕移回播放界面内，撤销方案 A strip；
// 架构师方案 ~/workspace/proactivity/2026-12-26-subtitle-overlay/architect-scheme.md，
// 原型 prototype.html）。本文件按 Lu 定版重写旧 strip 断言为 overlay
// 基线（定版取代旧基线，非删弱：旧 20 条 -> 本文件条数见报告，矩阵扩大）。
// 契约（Developer 按此实现）：
//  - playerGeometry 不再返回 subtitlePlacement/subtitleStripH，新增
//    subtitleLeft/subtitleRight=16+insets.left/right；subtitleBottom
//    控件显=barH+6（底栏瘦身 A1 同步：竖66/直播46/横66+ib）、
//    控件隐竖=12/横=12+insets.bottom（UI 阻断新基线 2026-12-26：
//    原型值 12 取代旧 40，直播隐同 12、横显 90 不变）。
//  - 字幕恒视频区内 absolute overlay，testID="player-subtitle-overlay"，
//    pill 15/20 rgba(0,0,0,0.55) maxFontSizeMultiplier=1.3
//    pointerEvents=none；无 cue 不渲染零占位，内容不下移 54；
//    失败不显、锁屏照显、直播同公式无空槽。
//  - 中心三钮避让（UI 阻断新基线）：竖屏+字幕轨启用+控件显整体
//    上移 40（translateY(-40) 或等效 paddingBottom 80，按轨启用判定
//    不按 cue 有无，防 cue 切换跳动）；无轨/轨关/横屏不上移（守护）。
//  - HUD 避顶栏（UI 阻断新基线）：手势/拖进度 HUD 与双击指示上移
//    随区高封顶——竖屏矮区 pill 顶边不进顶栏（topbarH），仍保持
//    上移不贴中心；横屏区高充裕上移 66 不变（守护）。
//  - 慢态提示条整条删除（Lu 追加，取代架构师 §3 chip 让位）：
//    横屏 chip/竖屏源卡慢态行/直播慢态行/骨架慢态行全删，只中心
//    转圈；慢因只进隐藏播报与诊断日志，字幕锚位不受慢态影响。
// 只改测试不改业务代码。守护型（修前应绿）用例名带「守护」。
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
import { bottomBarMetrics, playerGeometry } from "../src/landscapeLayout";
import { __resetOrientationControllerForTest } from "../src/orientation";
import { tr, trf } from "../src/i18n";
import { PlayerSkeletonView } from "../src/PlaybackFailure";
import { clearFeedbackLogs, getFeedbackLogs, setFeedbackEnabled } from "../src/feedbackLog";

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
// overlay 锚位判定（2026-12-26 收紧）：真锚位 bottom 恒 >0（竖隐
// 12/横隐 12+insets.bottom 起，见下方纯函数基线）；根 layer（accessibilityLabel
// "播放器"，absolute 四边 0 的全屏层）bottom=0 不是锚位，显式排除，
// 防祖先链把根 layer 误报成 strip 态仍有区内 overlay。
const isOverlayAnchor = (n: any): boolean => {
  if (n?.props?.accessibilityLabel === "播放器") return false;
  const s = flat(n?.props?.style);
  const fullBleed = s.top === 0 && s.left === 0 && s.right === 0 && s.bottom === 0;
  return s.position === "absolute" && typeof s.bottom === "number" && s.bottom > 0 && !fullBleed;
};

const SOURCES = [
  { id: "s1", name: "源A", api: "https://cms-a.example.com/api", enabled: true, isDefault: true },
  { id: "s2", name: "源B", api: "https://cms-b.example.com/api", enabled: true },
];
const DEFAULT_VTT =
  "WEBVTT\n\n00:00.000 --> 00:10.000\n字幕标记文本\n\n00:10.000 --> 00:20.000\n第二条字幕\n";
let vttText = DEFAULT_VTT;

type Opts = { live?: boolean; subtitlesOn?: boolean; subtitleUrl?: string; sources?: any[] };
const renderPlayer = async (opts: Opts = {}) => {
  const cur = {
    live: false, subtitlesOn: true,
    subtitleUrl: "https://subs.example.com/a.vtt", ...opts,
  };
  const item: any = cur.live
    ? { id: "live-cctv1", title: "CCTV-1 综合", poster: "", category: "直播", episodes: 1, episodeUrls: ["https://live.example.com/cctv1.m3u8"] }
    : {
        id: "cms-601", cmsId: "601", title: "播放测试剧", poster: "",
        category: "电视剧", year: "2024", episodes: 3,
        cmsSourceApi: SOURCES[0].api, cmsSourceName: "源A",
        episodeUrls: [1, 2, 3].map((i) => `https://a.com/${i}.m3u8`),
      };
  const utils: any = await render(
    <PlayerPage
      {...({
        item, launchTick: 0, selectedEpisode: 1, setSelectedEpisode: () => {},
        lang: "zh-CN",
        t: (k: string) => tr("zh-CN" as any, k),
        tf: (k: string, v: any) => trf("zh-CN" as any, k, v),
        prefs: {
          autoPlay: false, loopSingle: false, quality: "AUTO", speed: 1,
          subtitles: cur.subtitlesOn, subtitleUrl: cur.subtitleUrl,
        },
        setQuality: () => {}, setSpeed: () => {}, setAspect: () => {},
        videoSources: cur.sources || SOURCES, adultFilter: true, hideAdultSource: false,
        probes: { s2: { status: "ok", ms: 10, streamMs: 10, probedAt: Date.now() } },
        probe: jest.fn(), resumePosition: 0, related: [],
        onClose: () => {}, onSwitchSource: () => {}, onAutoSwitch: jest.fn(),
        onProgress: () => {}, onEndedMark: () => {}, onEpisodePlayed: () => {},
        onOpenRelated: () => {}, onGestureHintShown: () => {}, showToast: jest.fn(),
      } as any)}
    />,
  );
  await flush();
  return { utils };
};
const showCue = async (at = 1) => {
  await emit("statusChange", { status: "readyToPlay" });
  await emit("timeUpdate", { currentTime: at, bufferedPosition: at + 5 });
  await flush();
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
  vttText = DEFAULT_VTT;
  __resetOrientationControllerForTest();
  __setSlowBufferMsForTest(60000);
  __setFirstFrameSwitchMsForTest(60000);
  __setBufferSwitchMsForTest(60000);
  (globalThis as any).fetch = jest.fn(async () => ({
    ok: true, status: 200, json: async () => ({}), text: async () => vttText,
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


// ================= 纯函数：overlay 几何（架构师公式）=================
const geo = (extra: any = {}) =>
  (playerGeometry as any)({
    w: 390, h: 844, landscape: false,
    insets: { top: 0, left: 0, right: 0, bottom: 34 },
    fontScale: 1, isLive: false, bottomBarHeight: 120, zoneH: 219,
    topbarH: 50, controlsVisible: true, slowVisible: false,
    subtitleEnabled: true, ...extra,
  });

describe("字幕 overlay 纯函数（撤销 strip，Lu 定版取代旧基线）", () => {
  it("四象限无 strip 字段：竖/横×字幕开/关均不返回 placement/stripH", () => {
    for (const extra of [
      {}, { subtitleEnabled: false },
      { landscape: true, w: 844, h: 390, zoneH: 390, topbarH: 46 },
      { landscape: true, w: 844, h: 390, zoneH: 390, topbarH: 46, subtitleEnabled: false },
      { isLive: true }, { isLive: true, landscape: true, w: 844, h: 390, zoneH: 390 },
    ]) {
      const g = geo(extra);
      expect(g.subtitlePlacement).toBeUndefined();
      expect(g.subtitleStripH).toBeUndefined();
      expect(typeof g.subtitleBottom).toBe("number");
    }
  });

  it("竖屏公式：控件显 bottom=barH+6（A1 锚距；实测bar120->126/直播84->90），隐=12（不加 insets.bottom，直播隐同12）", () => {
    expect(geo().subtitleBottom).toBe(126); // bar120+6
    expect(geo({ controlsVisible: false }).subtitleBottom).toBe(12);
    expect(geo({ isLive: true, bottomBarHeight: 84 }).subtitleBottom).toBe(90);
    expect(geo({ isLive: true, bottomBarHeight: 84, controlsVisible: false }).subtitleBottom).toBe(12);
    // 字幕轨开/关不改变位置（cue 出现不跳位）
    expect(geo({ subtitleEnabled: false }).subtitleBottom).toBe(126);
    expect(geo({ subtitleEnabled: false, controlsVisible: false }).subtitleBottom).toBe(12);
  });

  it("横屏公式：显=barH+6（A1；实测bar99->105/直播71->77），隐=12+insets.bottom=33", () => {
    const base = {
      landscape: true, w: 844, h: 390, zoneH: 390, topbarH: 46,
      insets: { top: 0, left: 47, right: 47, bottom: 21 },
    };
    expect(geo({ ...base, bottomBarHeight: 99 }).subtitleBottom).toBe(105);
    expect(geo({ ...base, bottomBarHeight: 99, controlsVisible: false }).subtitleBottom).toBe(33);
    expect(geo({ ...base, isLive: true, bottomBarHeight: 71 }).subtitleBottom).toBe(77);
    expect(geo({ ...base, isLive: true, bottomBarHeight: 71, controlsVisible: false }).subtitleBottom).toBe(33);
  });

  it("竖屏矩阵 96 组合：显恒 barH+6、隐恒 12、左右=16+insets、无 strip", () => {
    const failures: string[] = [];
    let combos = 0;
    for (const w of [320, 360, 390, 430])
      for (const top of [0, 24, 47])
        for (const bottom of [0, 34])
          for (const isLive of [false, true])
            for (const cv of [true, false]) {
              combos += 1;
              const insets = { top, left: 3, right: 5, bottom };
              const bar = bottomBarMetrics({ landscape: false, isLive, insets });
              const g = geo({
                w, insets, isLive, bottomBarHeight: bar.totalH,
                zoneH: Math.round((w * 9) / 16), topbarH: 6 + top + 44,
                controlsVisible: cv,
              });
              const tag = `w${w} top${top} bot${bottom} live${isLive} cv${cv}`;
              const want = cv ? bar.totalH + 6 : 12;
              if (g.subtitleBottom !== want) failures.push(`${tag} bottom=${g.subtitleBottom} want=${want}`);
              if (g.subtitleLeft !== 19) failures.push(`${tag} left=${g.subtitleLeft}`);
              if (g.subtitleRight !== 21) failures.push(`${tag} right=${g.subtitleRight}`);
              if (g.subtitlePlacement !== undefined || g.subtitleStripH !== undefined) failures.push(`${tag} strip字段残留`);
            }
    expect(combos).toBe(96);
    expect(failures).toEqual([]);
  });

  it("横屏矩阵 64 组合：显恒 barH+6、隐恒 12+insets.bottom、左右安全区", () => {
    const failures: string[] = [];
    let combos = 0;
    for (const h of [320, 360, 390, 430])
      for (const bottom of [0, 21])
        for (const isLive of [false, true])
          for (const cv of [true, false])
            for (const slowVisible of [false, true]) {
              combos += 1;
              const w = Math.round((h * 16) / 9);
              const insets = { top: 0, left: 47, right: 47, bottom };
              const bar = bottomBarMetrics({ landscape: true, isLive, insets });
              const g = geo({
                w, h, landscape: true, insets, isLive,
                bottomBarHeight: bar.totalH, zoneH: h, topbarH: 46,
                controlsVisible: cv, slowVisible,
              });
              const tag = `H${h} bot${bottom} live${isLive} cv${cv} slow${slowVisible}`;
              const want = cv ? bar.totalH + 6 : 12 + bottom;
              if (g.subtitleBottom !== want) failures.push(`${tag} bottom=${g.subtitleBottom} want=${want}`);
              if (g.subtitleLeft !== 63) failures.push(`${tag} left=${g.subtitleLeft}`);
              if (g.subtitleRight !== 63) failures.push(`${tag} right=${g.subtitleRight}`);
            }
    expect(combos).toBe(64);
    expect(failures).toEqual([]);
  });

  it("慢态不挪字幕：slowVisible 开/关 bottom/left/right 全等（chip 已删，无让位/抬升）", () => {
    for (const extra of [
      {}, { controlsVisible: false },
      { landscape: true, w: 844, h: 390, zoneH: 390, topbarH: 46, bottomBarHeight: 99 },
      { isLive: true, bottomBarHeight: 84 },
    ]) {
      const off = geo({ ...extra, slowVisible: false });
      const on = geo({ ...extra, slowVisible: true });
      expect(on.subtitleBottom).toBe(off.subtitleBottom);
      expect(on.subtitleLeft).toBe(off.subtitleLeft);
      expect(on.subtitleRight).toBe(off.subtitleRight);
    }
  });

  it("fontScale 矩阵 0.85/1/1.3/2 与异常值：bottom 不随字号变（双行向上长、锚底不变）", () => {
    for (const fontScale of [0.85, 1, 1.3, 2, 0, -1, NaN, undefined]) {
      expect(geo({ fontScale }).subtitleBottom).toBe(126);
      expect(geo({ fontScale, controlsVisible: false }).subtitleBottom).toBe(12);
    }
  });

  it("bottomBarHeight=0/缺失回落 metrics：竖点播(inset34)=66、竖直播=46、横点播(inset21)=87（A1）", () => {
    expect(geo({ bottomBarHeight: 0 }).subtitleBottom).toBe(66);
    expect(geo({ bottomBarHeight: undefined }).subtitleBottom).toBe(66);
    expect(geo({ bottomBarHeight: 0, isLive: true }).subtitleBottom).toBe(46);
    expect(geo({
      landscape: true, w: 844, h: 390, zoneH: 390, topbarH: 46, bottomBarHeight: 0,
      insets: { top: 0, left: 47, right: 47, bottom: 21 },
    }).subtitleBottom).toBe(87);
  });
});

// ================= 组件：区内 overlay =================
const overlayOf = (utils: any) => utils.queryByTestId("player-subtitle-overlay");
const bottomOf = (node: any): number => {
  const b = flat(node?.props?.style).bottom;
  if (typeof b === "number") return b;
  if (b && typeof b.__getValue === "function") return b.__getValue();
  return NaN;
};
const expectNoStripNoSlowRow = (utils: any) => {
  expect(utils.queryByTestId("player-subtitle-strip")).toBeNull();
  expect(utils.queryByTestId("slow-status-row")).toBeNull();
  expect(utils.queryByTestId("slow-status-dot")).toBeNull();
};
const visibleSlowTexts = (utils: any) =>
  walkAll(utils).filter(
    (n) => n.props?.children === "网络较慢，可尝试换源" && !n.props?.accessibilityLiveRegion,
  );
const spinners = (utils: any) =>
  walkAll(utils).filter(
    (n) => (typeof n.type === "string" ? n.type : n.type?.name) === "ActivityIndicator",
  );
const enterSlow = async () => {
  __setSlowBufferMsForTest(1000);
  await emit("statusChange", { status: "loading" });
  await emit("playingChange", { isPlaying: false });
  await advance(1300);
};

describe("字幕移回播放界面内：竖屏 overlay（撤销 strip）", () => {
  it("竖屏控件显：overlay 区内 bottom=66（A1 bar60+6）、黑 pill、pointerEvents none、无 strip、cue 恰一处不在下方区", async () => {
    const { utils } = await renderPlayer();
    await showCue(1);
    const overlay = utils.getByTestId("player-subtitle-overlay");
    const cue = within(overlay).getByText("字幕标记文本");
    expect(utils.getAllByText("字幕标记文本")).toHaveLength(1);
    const s = flat(overlay.props.style);
    expect(s.position).toBe("absolute");
    expect(bottomOf(overlay)).toBe(66);
    expect(s.left).toBe(16);
    expect(s.right).toBe(16);
    expect(overlay.props.pointerEvents).toBe("none");
    expect(overlay.props.accessibilityLiveRegion).toBeUndefined();
    expect(cue.props.numberOfLines).toBeUndefined();
    expect(cue.props.maxFontSizeMultiplier).toBe(1.3);
    const cueStyle = flat(cue.props.style);
    expect(cueStyle.fontSize).toBe(15);
    expect(cueStyle.lineHeight).toBe(20);
    expect(cueStyle.backgroundColor).toBe("rgba(0,0,0,0.55)");
    expectNoStripNoSlowRow(utils);
    const below = utils.getByTestId("player-below-scroll");
    expect(within(below).queryByText("字幕标记文本")).toBeNull();
    // overlay 在下方区之前（视频区内），且为 absolute 不占流
    const all = walkAll(utils);
    expect(all.indexOf(overlay)).toBeLessThan(all.indexOf(below));
  });

  it("内容不下移 54：cue 有/无/轨加载前后下方区恒在、无 54/68 预留节点、overlay 不占流", async () => {
    const { utils } = await renderPlayer();
    await showCue(25); // 无 cue
    expect(overlayOf(utils)).toBeNull();
    expectNoStripNoSlowRow(utils);
    utils.getByTestId("player-below-scroll");
    await emit("timeUpdate", { currentTime: 12, bufferedPosition: 17 });
    await flush();
    const overlay = utils.getByTestId("player-subtitle-overlay");
    within(overlay).getByText("第二条字幕");
    expect(flat(overlay.props.style).position).toBe("absolute");
    const reserved = walkAll(utils).filter((n) => {
      const st = flat(n.props?.style);
      return (st.minHeight === 54 || st.minHeight === 68) && st.position !== "absolute";
    });
    expect(reserved).toHaveLength(0);
    await emit("timeUpdate", { currentTime: 25, bufferedPosition: 30 });
    await flush();
    expect(overlayOf(utils)).toBeNull(); // 无 cue 零占位，不常驻空条
    utils.getByTestId("player-below-scroll");
    expectNoStripNoSlowRow(utils);
  });

  it("控件自动隐藏字幕落 bottom=12（原型值取代40），cue 照显不丢", async () => {
    const { utils } = await renderPlayer();
    await showCue(1);
    expect(bottomOf(utils.getByTestId("player-subtitle-overlay"))).toBe(66);
    utils.getByTestId("player-bottom-bar");
    await advance(3300);
    expect(utils.queryByTestId("player-bottom-bar")).toBeNull();
    const overlay = utils.getByTestId("player-subtitle-overlay");
    within(overlay).getByText("字幕标记文本");
    await advance(300); // 滑移动画落定（终态断言）
    expect(bottomOf(utils.getByTestId("player-subtitle-overlay"))).toBe(12);
  });

  it("暂停控件常驻读字幕：bottom=66、中心暂停钮在场可点（字幕不挡触摸）", async () => {
    const { utils } = await renderPlayer();
    await showCue(1);
    await fireEvent.press(utils.getByLabelText("暂停"));
    await advance(4000);
    utils.getByTestId("player-bottom-bar");
    const overlay = utils.getByTestId("player-subtitle-overlay");
    within(overlay).getByText("字幕标记文本");
    expect(bottomOf(overlay)).toBe(66);
    expect(overlay.props.pointerEvents).toBe("none");
    await fireEvent.press(utils.getByLabelText("播放"));
    await flush();
    utils.getByText("字幕标记文本");
  });

  it("超长 cue 不截断：全文在 overlay、不限行数、无 maxHeight", async () => {
    const longCue =
      "这是一条非常长的字幕文本用来验证三行以上内容完整显示不被截断" +
      "This is a very long English subtitle cue that must wrap fully without truncation";
    vttText = `WEBVTT\n\n00:00.000 --> 00:10.000\n${longCue}\n`;
    const { utils } = await renderPlayer();
    await showCue(1);
    const overlay = utils.getByTestId("player-subtitle-overlay");
    const cue = within(overlay).getByText(longCue);
    expect(cue.props.numberOfLines).toBeUndefined();
    expect(cue.props.ellipsizeMode).toBeUndefined();
    expect(flat(overlay.props.style).maxHeight).toBeUndefined();
    expect(bottomOf(overlay)).toBe(66);
  });

  it("fontScale1.3 + insets：left/right=16+insets、bottom 仍 66、字号封顶 1.3", async () => {
    setWindow(390, 844, 1.3);
    Object.assign(mockInsets, { top: 0, left: 10, right: 12, bottom: 0 });
    const { utils } = await renderPlayer();
    await showCue(1);
    const overlay = utils.getByTestId("player-subtitle-overlay");
    const s = flat(overlay.props.style);
    expect(s.left).toBe(26);
    expect(s.right).toBe(28);
    expect(bottomOf(overlay)).toBe(66);
    expect(within(overlay).getByText("字幕标记文本").props.maxFontSizeMultiplier).toBe(1.3);
    expectNoStripNoSlowRow(utils);
  });

  it("字幕关（偏好关+有URL）无 overlay 无 strip 无 cue（守护）", async () => {
    const { utils } = await renderPlayer({ subtitlesOn: false });
    await showCue(1);
    expect(overlayOf(utils)).toBeNull();
    expectNoStripNoSlowRow(utils);
    expect(utils.queryByText("字幕标记文本")).toBeNull();
  });

  it("抽屉关轨 overlay 消失，再开轨 overlay 回来", async () => {
    const { utils } = await renderPlayer();
    await showCue(1);
    utils.getByTestId("player-subtitle-overlay");
    await fireEvent.press(utils.getByLabelText("暂停"));
    await fireEvent.press(utils.getByLabelText("字幕"));
    await flush();
    await fireEvent.press(utils.getByLabelText("关闭字幕"));
    await flush();
    expect(overlayOf(utils)).toBeNull();
    expect(utils.queryByText("字幕标记文本")).toBeNull();
    await fireEvent.press(utils.getByLabelText("字幕"));
    await flush();
    await fireEvent.press(utils.getByLabelText("开启字幕"));
    await flush();
    within(utils.getByTestId("player-subtitle-overlay")).getByText("字幕标记文本");
    expectNoStripNoSlowRow(utils);
  });

  it("失败态不显字幕：无 overlay/strip，失败页干净（守护）", async () => {
    const { utils } = await renderPlayer();
    await showCue(1);
    await fireEvent.press(utils.getByLabelText("暂停"));
    await emit("statusChange", { status: "error" });
    await flush();
    utils.getByText("播放失败");
    expect(overlayOf(utils)).toBeNull();
    expectNoStripNoSlowRow(utils);
    expect(utils.queryByText("字幕标记文本")).toBeNull();
  });

  it("锁屏照显：cue 推进 overlay 在场、bottom 走控件隐 12", async () => {
    const { utils } = await renderPlayer();
    await showCue(1);
    await fireEvent.press(utils.getByLabelText("锁定"));
    await flush();
    await emit("timeUpdate", { currentTime: 12, bufferedPosition: 17 });
    await flush();
    const overlay = utils.getByTestId("player-subtitle-overlay");
    within(overlay).getByText("第二条字幕");
    await advance(300);
    expect(bottomOf(utils.getByTestId("player-subtitle-overlay"))).toBe(12);
    expectNoStripNoSlowRow(utils);
  });

  it("直播竖屏控件显：overlay bottom=46（A1 bar40+6）、无空槽慢态行、内容紧贴（守护）", async () => {
    const { utils } = await renderPlayer({ live: true });
    await showCue(1);
    const overlay = utils.getByTestId("player-subtitle-overlay");
    within(overlay).getByText("字幕标记文本");
    expect(bottomOf(overlay)).toBe(46);
    expectNoStripNoSlowRow(utils);
    utils.getByTestId("player-below-scroll");
  });

  it("直播竖屏控件隐：overlay bottom=12（显46、隐12），cue 照显", async () => {
    const { utils } = await renderPlayer({ live: true });
    await showCue(1);
    expect(bottomOf(utils.getByTestId("player-subtitle-overlay"))).toBe(46);
    await advance(3300);
    expect(utils.queryByTestId("player-bottom-bar")).toBeNull();
    await advance(300); // 滑移动画落定（终态断言）
    const overlay = utils.getByTestId("player-subtitle-overlay");
    within(overlay).getByText("字幕标记文本");
    expect(bottomOf(overlay)).toBe(12);
  });

  it("直播无字幕轨：无 overlay/strip/慢态空槽（零空槽守护）", async () => {
    const { utils } = await renderPlayer({ live: true, subtitlesOn: false, subtitleUrl: "" });
    await showCue(1);
    expect(overlayOf(utils)).toBeNull();
    expectNoStripNoSlowRow(utils);
    expect(utils.queryByText("字幕标记文本")).toBeNull();
  });

  it("横屏控件显 overlay bottom=66（A1 bar60+6）无 strip", async () => {
    setWindow(844, 390);
    const { utils } = await renderPlayer();
    await fireEvent.press(utils.getByLabelText("全屏"));
    await flush();
    await showCue(1);
    expectNoStripNoSlowRow(utils);
    const overlay = utils.getByTestId("player-subtitle-overlay");
    within(overlay).getByText("字幕标记文本");
    expect(bottomOf(overlay)).toBe(66);
  });

  it("旋转竖->横->竖 overlay 恒在区内，bottom 66->66->66，cue 不丢", async () => {
    const { utils } = await renderPlayer();
    await showCue(1);
    expect(bottomOf(utils.getByTestId("player-subtitle-overlay"))).toBe(66);
    await act(async () => { setWindow(844, 390); });
    await fireEvent.press(utils.getByLabelText("全屏"));
    await flush();
    expectNoStripNoSlowRow(utils);
    within(utils.getByTestId("player-subtitle-overlay")).getByText("字幕标记文本");
    expect(bottomOf(utils.getByTestId("player-subtitle-overlay"))).toBe(66);
    await act(async () => { setWindow(390, 844); });
    await fireEvent.press(utils.getByLabelText("退出全屏"));
    await flush();
    within(utils.getByTestId("player-subtitle-overlay")).getByText("字幕标记文本");
    expect(bottomOf(utils.getByTestId("player-subtitle-overlay"))).toBe(66);
    expectNoStripNoSlowRow(utils);
  });
});

// ================= 慢态提示条整条删除：只转圈 =================
describe("慢态提示条删除（Lu 追加）：无 chip/pill/慢态行，只转圈", () => {
  it("竖屏点播慢态：无慢态行/可见慢因、转圈在、字幕 bottom 不变、切换资源钮恒在、播报+日志留慢因", async () => {
    setFeedbackEnabled(true);
    await clearFeedbackLogs();
    const { utils } = await renderPlayer();
    await showCue(1);
    expectNoStripNoSlowRow(utils); // 非慢态亦无集数/慢态行（源卡只剩一行）
    await enterSlow();
    expectNoStripNoSlowRow(utils);
    expect(visibleSlowTexts(utils)).toHaveLength(0);
    expect(utils.queryByText("正在缓冲…")).toBeNull();
    expect(spinners(utils).length).toBeGreaterThanOrEqual(1);
    const overlay = utils.getByTestId("player-subtitle-overlay");
    within(overlay).getByText("字幕标记文本");
    expect(bottomOf(overlay)).toBe(66); // 慢态不挪字幕
    expect(within(utils.getByTestId("player-below-scroll")).queryAllByText("切换资源").length).toBeGreaterThanOrEqual(1);
    // 慢因只进隐藏播报 + 日志，不上屏
    const announce = walkAll(utils).filter(
      (n) => n.props?.accessibilityLiveRegion === "polite" && String(n.props?.children || "").includes("网络较慢"),
    );
    expect(announce.length).toBeGreaterThanOrEqual(1);
    const logs = getFeedbackLogs().map((e: any) => String(e?.message ?? e?.text ?? e)).join("\n");
    expect(logs).toMatch(/慢|slow/i);
    // 退出慢态：仍无慢态行/慢因
    await emit("statusChange", { status: "readyToPlay" });
    await flush();
    expectNoStripNoSlowRow(utils);
    expect(visibleSlowTexts(utils)).toHaveLength(0);
    setFeedbackEnabled(false);
  });

  it("横屏慢态：无 chip/pill/可见慢因与 chip 内切换钮、只转圈、字幕 bottom=66（A1）", async () => {
    setWindow(844, 390);
    const { utils } = await renderPlayer();
    await fireEvent.press(utils.getByLabelText("全屏"));
    await flush();
    await showCue(1);
    await enterSlow();
    expectNoStripNoSlowRow(utils);
    expect(visibleSlowTexts(utils)).toHaveLength(0);
    expect(spinners(utils).length).toBeGreaterThanOrEqual(1);
    const overlay = utils.getByTestId("player-subtitle-overlay");
    within(overlay).getByText("字幕标记文本");
    expect(bottomOf(overlay)).toBe(66);
    // 无高度 44 的慢态 chip 容器（圆角 999 pill）
    const chips = walkAll(utils).filter((n) => {
      const st = flat(n.props?.style);
      return st.height === 44 && st.borderRadius === 999 && st.position === "absolute";
    });
    expect(chips).toHaveLength(0);
  });

  it("直播慢态：无慢态行/空槽/可见慢因，只转圈", async () => {
    const { utils } = await renderPlayer({ live: true });
    await showCue(1);
    await enterSlow();
    expectNoStripNoSlowRow(utils);
    expect(visibleSlowTexts(utils)).toHaveLength(0);
    expect(spinners(utils).length).toBeGreaterThanOrEqual(1);
  });

  it("单源慢态：无慢态行/可见慢因，只转圈（无切换钮不造假）", async () => {
    const { utils } = await renderPlayer({ sources: [SOURCES[0]] } as any);
    await showCue(1);
    await enterSlow();
    expectNoStripNoSlowRow(utils);
    expect(visibleSlowTexts(utils)).toHaveLength(0);
    expect(spinners(utils).length).toBeGreaterThanOrEqual(1);
  });

  it("骨架交接无慢态行：点播/直播骨架均无 slow-status-row 与集数行", async () => {
    const baseItem: any = {
      id: "cms-601", cmsId: "601", title: "播放测试剧", poster: "", category: "电视剧",
      year: "2024", episodes: 3, cmsSourceApi: SOURCES[0].api, cmsSourceName: "源A",
    };
    const renderSkeleton = (item: any) =>
      render(
        <PlayerSkeletonView
          {...({
            item, ep: 1, status: "loading", phase: "fetch", startedAt: Date.now(),
            switchDisabled: false,
            t: (k: string) => tr("zh-CN" as any, k),
            tf: (k: string, v: any) => trf("zh-CN" as any, k, v),
            onRetry: () => {}, onSwitchFastest: () => {}, onBack: () => {},
            onOpenSources: () => {}, onToggleLandscape: () => {}, onSelectEpisode: () => {},
            related: [], pipSupported: false, enabledCount: 2,
          } as any)}
        />,
      );
    const vod: any = await renderSkeleton(baseItem);
    expect(vod.queryByTestId("slow-status-row")).toBeNull();
    await act(async () => { cleanup(); });
    const live: any = await renderSkeleton({
      id: "live-cctv1", title: "CCTV-1 综合", poster: "", category: "直播", episodes: 1,
    });
    expect(live.queryByTestId("slow-status-row")).toBeNull();
  });
});

// ================= UI 阻断新基线：中心三钮上移40 + HUD 封顶不进顶栏 =================
describe("UI阻断新基线：竖屏字幕轨中心三钮上移40、HUD随区高封顶", () => {
  // 垂直上移量（正=上移）：汇总祖先链 translateY、居中容器
  // paddingBottom/paddingTop 差、marginTop、absolute top/bottom
  // 不对称四种等效实现，不绑实现字段名。
  const shiftUpOf = (node: any): number => {
    let shift = 0;
    for (const n of [node, ...ancestors(node)]) {
      const s = flat(n?.props?.style);
      if (Array.isArray(s.transform))
        for (const t of s.transform)
          if (typeof t?.translateY === "number") shift -= t.translateY;
      if (s.justifyContent === "center") {
        const padB = s.paddingBottom ?? s.paddingVertical ?? 0;
        const padT = s.paddingTop ?? s.paddingVertical ?? 0;
        if (typeof padB === "number" && typeof padT === "number") shift += (padB - padT) / 2;
      }
      if (typeof s.marginTop === "number") shift -= s.marginTop;
      if (s.position === "absolute" && typeof s.top === "number" && typeof s.bottom === "number")
        shift += (s.bottom - s.top) / 2;
    }
    return shift;
  };
  const centerShift = (utils: any) => shiftUpOf(utils.getByLabelText("暂停"));
  const gestureZone = (utils: any) =>
    walkAll(utils).find(
      (n) => n.props?.onResponderGrant && n.props?.onResponderMove && !n.props?.accessibilityLabel,
    );
  const touch = async (zone: any, type: string, x: number, y: number) => {
    const ts = Date.now();
    await fireEvent(zone, type, {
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
        indexOfSingleActiveTouch: 0, mostRecentTimeStamp: ts,
      },
    });
  };
  const tapZone = async (utils: any, x: number) => {
    const zone = gestureZone(utils);
    await touch(zone, "responderGrant", x, 200);
    await touch(zone, "responderRelease", x, 200);
  };
  // HUD pill 顶边（区坐标）：区心 - 上移 - pill高/2；pill高由
  // 实际样式 paddingVertical + 字号行高估算。
  const hudTopEdge = (utils: any, textRe: RegExp, zoneH: number) => {
    const text = utils.getByText(textRe);
    const pill = flat(text.parent?.props?.style);
    const ts = flat(text.props?.style);
    const pillH =
      (pill.paddingVertical || 0) * 2 +
      (typeof ts.lineHeight === "number" ? ts.lineHeight : (ts.fontSize || 14) * 1.3);
    const shift = shiftUpOf(text);
    return { shift, pillH, top: zoneH / 2 - shift - pillH / 2 };
  };

  it("竖屏字幕轨+控件显：中心三钮整体上移40，cue 有/无不跳动（按轨判定）", async () => {
    const { utils } = await renderPlayer();
    await showCue(1);
    utils.getByLabelText("后退10秒");
    utils.getByLabelText("前进10秒");
    expect(centerShift(utils)).toBe(40);
    // cue 消失（轨仍启用）中心钮不得回落正中，防 cue 切换跳动
    await emit("timeUpdate", { currentTime: 25, bufferedPosition: 30 });
    await flush();
    expect(overlayOf(utils)).toBeNull();
    expect(centerShift(utils)).toBe(40);
  });

  it("竖屏无字幕轨/轨关控件显：中心三钮正中不上移（守护）", async () => {
    const off = await renderPlayer({ subtitlesOn: false });
    await showCue(1);
    expect(centerShift(off.utils)).toBe(0);
    await act(async () => { cleanup(); });
    const noUrl = await renderPlayer({ subtitleUrl: "" });
    await showCue(1);
    expect(centerShift(noUrl.utils)).toBe(0);
  });

  it("横屏字幕轨+控件显：中心三钮正中不上移、字幕显66（A1）", async () => {
    setWindow(844, 390);
    const { utils } = await renderPlayer();
    await fireEvent.press(utils.getByLabelText("全屏"));
    await flush();
    await showCue(1);
    expect(centerShift(utils)).toBe(0);
    expect(bottomOf(utils.getByTestId("player-subtitle-overlay"))).toBe(66);
  });

  it("竖屏手势HUD上移随区高封顶：矩阵宽320/360/390/430 pill顶不进顶栏50且仍上移", async () => {
    for (const w of [320, 360, 390, 430]) {
      setWindow(w, 844);
      const { utils } = await renderPlayer();
      await showCue(1);
      const zone = gestureZone(utils);
      await touch(zone, "responderGrant", w - 40, 300);
      await touch(zone, "responderMove", w - 40, 210);
      await flush();
      const zoneH = (w * 9) / 16;
      const { shift, top } = hudTopEdge(utils, /音量 \d+%/, zoneH);
      // 旧固定上移66：390宽中心y43.5落顶栏0-50内（UI阻断）；
      // 新基线封顶后顶边>=顶栏高50，且保留上移（不贴中心压钮）
      expect(top).toBeGreaterThanOrEqual(50);
      expect(shift).toBeGreaterThan(0);
      expect(shift).toBeLessThan(66);
      await touch(zone, "responderRelease", w - 40, 210);
      await act(async () => { cleanup(); });
    }
  });

  // inset 组合矩阵（QA 补，2026-12-26）：顶栏底 = paddingTop
  // (6+insets.top) + 钮高 44 = 50+insets.top。inset.top=36/47 时
  // 顶栏底 86/97，矮区（320 宽区高 180）区心 90 已在顶栏底附近/
  // 之上，封顶下限钳 0（只上移不下移）时 pill 顶必然进顶栏；
  // 新基线允许下移（shift 可为负），只断言 pill 顶不进顶栏底、
  // pill 底不出视频区，不再要求 shift>0。
  it("竖屏手势HUD封顶inset矩阵：宽320/360/390×inset.top36/47 pill顶不进顶栏底（允许下移）", async () => {
    const failures: string[] = [];
    for (const w of [320, 360, 390]) {
      for (const insetTop of [36, 47]) {
        setWindow(w, 844);
        Object.assign(mockInsets, { top: insetTop, left: 0, bottom: 0, right: 0 });
        const { utils } = await renderPlayer();
        await showCue(1);
        const zone = gestureZone(utils);
        await touch(zone, "responderGrant", w - 40, 300);
        await touch(zone, "responderMove", w - 40, 210);
        await flush();
        const zoneH = (w * 9) / 16;
        const topbarBottom = 50 + insetTop;
        const { shift, pillH, top } = hudTopEdge(utils, /音量 \d+%/, zoneH);
        if (top < topbarBottom)
          failures.push(
            `宽${w} inset.top=${insetTop}：pill顶 ${top.toFixed(1)} 进顶栏底 ${topbarBottom}（shift=${shift.toFixed(1)}）`,
          );
        expect(top + pillH).toBeLessThanOrEqual(zoneH);
        expect(shift).toBeLessThan(66);
        await touch(zone, "responderRelease", w - 40, 210);
        await act(async () => { cleanup(); });
      }
    }
    expect(failures).toEqual([]);
  });

  it("竖屏双击指示HUD封顶inset矩阵：宽320/360/390×inset.top36/47 pill顶不进顶栏底（允许下移）", async () => {
    const failures: string[] = [];
    for (const w of [320, 360, 390]) {
      for (const insetTop of [36, 47]) {
        setWindow(w, 844);
        Object.assign(mockInsets, { top: insetTop, left: 0, bottom: 0, right: 0 });
        const { utils } = await renderPlayer();
        await showCue(1);
        await tapZone(utils, w - 40);
        await tapZone(utils, w - 40);
        await flush();
        const zoneH = (w * 9) / 16;
        const topbarBottom = 50 + insetTop;
        const { shift, pillH, top } = hudTopEdge(utils, /\+10秒/, zoneH);
        if (top < topbarBottom)
          failures.push(
            `宽${w} inset.top=${insetTop}：双击pill顶 ${top.toFixed(1)} 进顶栏底 ${topbarBottom}（shift=${shift.toFixed(1)}）`,
          );
        expect(top + pillH).toBeLessThanOrEqual(zoneH);
        expect(shift).toBeLessThan(66);
        await act(async () => { cleanup(); });
      }
    }
    expect(failures).toEqual([]);
  });

  it("竖屏双击指示HUD同封顶：+10秒 pill顶不进顶栏50", async () => {
    const { utils } = await renderPlayer();
    await showCue(1);
    await tapZone(utils, 280);
    await tapZone(utils, 280);
    await flush();
    const { shift, top } = hudTopEdge(utils, /\+10秒/, (390 * 9) / 16);
    expect(top).toBeGreaterThanOrEqual(50);
    expect(shift).toBeGreaterThan(0);
    expect(shift).toBeLessThan(66);
  });

  it("横屏HUD上移66不变：区高390 pill顶远离顶栏46（守护，不 blanket 缩小）", async () => {
    setWindow(844, 390);
    const { utils } = await renderPlayer();
    await fireEvent.press(utils.getByLabelText("全屏"));
    await flush();
    await showCue(1);
    const zone = gestureZone(utils);
    await touch(zone, "responderGrant", 700, 300);
    await touch(zone, "responderMove", 700, 210);
    await flush();
    const { shift, top } = hudTopEdge(utils, /音量 \d+%/, 390);
    expect(shift).toBe(66);
    expect(top).toBeGreaterThanOrEqual(46);
    await touch(zone, "responderRelease", 700, 210);
  });
});
