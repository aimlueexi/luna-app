// QA 用例（2026-12-26 消减小退步三条；方案
// ~/workspace/proactivity/2026-12-26-small-regressions/scheme.md，
// 变更单 CR-20261226-small-regressions）。QA 先行修前红，只改测试。
//
// 契约（Developer 照方案 §1-§3 实现，几何单一事实源
// landscapeLayout，Player/骨架只消费）：
//  ① bottomBarMetrics 新增 progressTouchH（点播44/直播0）、
//     progressHitSlop=12、progressHitPadTop（点播12/直播0）、
//     layoutH=totalH+progressHitPadTop；旧四值不变（竖60/40、
//     横60+ib/40+ib）。Player 底栏 paddingTop12+透明底+背景层
//     (absolute,top12,pointerEvents none)，progressRow 高44+
//     marginTop/Bottom -12（流高20），track 视觉20+hitSlop12/12
//     （名义触摸44）；onLayout 实测扣12 入 geo（72->锚66，禁72
//     直当 barH）。骨架同构镜像但无 hitSlop、progressbar+disabled
//     不变、actionArea 预留 totalH。直播无垫层无进度行。
//  ② playerGeometry：compact=!横&&gapNormalBase<0&&
//     (w<=320?fs有效>1.05:w<=390&&fs有效>=1.15)（metrics 预测、
//     与显隐/cue 无关；CR-20261228 审查 M1：320 档门槛降至
//     fs>1.05，非 320 档门槛不变）；tiny=!横&&w<=320&&compact，
//     字号/行高 tiny 11/14、compact 12/16、否则竖13/横14、行高18（B3-34）；
//     budget=2*ceil(行高*s)+4，s=clamp(0.85,fs有效,1.3)，
//     fs 非有限/<=0 回落1；shift 按旧 compact/normal budget
//     派生不变，tiny 节省量全数转为 gap 余量（320 大字号
//     gap0->4）；baseShift=clamp(0,needed,baseCap)（仅控件显+
//     轨开）；extraShift=clamp(0,-gapBase,headroom)，headroom
//     以顶边守卫竖0/横 topbarH+8 封顶；centerShiftUp=base+extra；
//     返回 subtitleCompact/subtitleTiny/subtitleFontSize/
//     subtitleLineHeight/centerExtraShiftUp/spinnerSize/
//     spinnerShiftUp/spinnerGap。
//     矩阵 320/360/390×fs1/1.3/1.5×横竖×直播点播 gap>=0。
//  ③ 转圈竖 w<=320 尺寸64/translateY(0)，其余尺寸72/
//     translateY(-4) 不变；spinnerGap=gap+2（控件显），控件隐
//     加载竖320 tiny 档 spinnerGap=4；骨架转圈不上移。
// 守护型（修前应绿）用例名带「守护」。
import { act, cleanup, fireEvent, render, within } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import {
  Dimensions,
  Pressable,
  StyleSheet,
  TouchableHighlight,
  TouchableNativeFeedback,
  TouchableOpacity,
  TouchableWithoutFeedback,
} from "react-native";
import * as SafeArea from "react-native-safe-area-context";
import {
  PlayerPage,
  __setBufferSwitchMsForTest,
  __setFirstFrameSwitchMsForTest,
  __setSlowBufferMsForTest,
} from "../src/Player";
import { PlayerSkeletonView } from "../src/PlaybackFailure";
import { bottomBarMetrics, playerGeometry } from "../src/landscapeLayout";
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
const hitSlopOf = (node: any) => {
  const hs = node?.props?.hitSlop;
  if (typeof hs === "number") return { top: hs, bottom: hs, left: hs, right: hs };
  return { top: hs?.top ?? 0, bottom: hs?.bottom ?? 0, left: hs?.left ?? 0, right: hs?.right ?? 0 };
};

const SOURCES = [
  { id: "s1", name: "源A", api: "https://cms-a.example.com/api", enabled: true, isDefault: true },
  { id: "s2", name: "源B", api: "https://cms-b.example.com/api", enabled: true },
];
const renderPlayer = async (opts: { live?: boolean } = {}) => {
  const item: any = opts.live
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
          subtitles: true, subtitleUrl: "https://subs.example.com/a.vtt",
        },
        setQuality: () => {}, setSpeed: () => {}, setAspect: () => {},
        videoSources: SOURCES, adultFilter: true, hideAdultSource: false,
        probes: { s2: { status: "ok", ms: 10, streamMs: 10, probedAt: Date.now() } },
        probe: jest.fn(), resumePosition: 0, related: [],
        onClose: () => {}, onSwitchSource: () => {}, onAutoSwitch: jest.fn(),
        onProgress: () => {}, onEndedMark: () => {}, onEpisodePlayed: () => {},
        onOpenRelated: () => {}, onGestureHintShown: () => {}, showToast: jest.fn(),
      } as any)}
    />,
  );
  await flush();
  return utils;
};
const renderSkeleton = async (opts: { live?: boolean } = {}) => {
  const item: any = opts.live
    ? { id: "live-cctv1", title: "CCTV-1 综合", poster: "", category: "直播", episodes: 1 }
    : {
        id: "cms-601", cmsId: "601", title: "播放测试剧", poster: "",
        category: "电视剧", year: "2024", episodes: 3,
        cmsSourceApi: SOURCES[0].api, cmsSourceName: "源A",
      };
  const utils: any = await render(
    <PlayerSkeletonView
      {...({
        item, ep: 1, status: "loading", phase: "fetch", startedAt: Date.now(),
        switchDisabled: false,
        t: (k: string) => tr("zh-CN" as any, k),
        tf: (k: string, v: any) => trf("zh-CN" as any, k, v),
        onRetry: () => {}, onSwitchFastest: () => {}, onBack: () => {},
        onOpenSources: () => {}, onToggleLandscape: () => {}, onSelectEpisode: () => {},
        onToggleAspect: () => {}, aspect: "fit",
        related: [], pipSupported: false, enabledCount: 2,
      } as any)}
    />,
  );
  await flush();
  return utils;
};
const showCue = async () => {
  await emit("statusChange", { status: "readyToPlay" });
  await emit("timeUpdate", { currentTime: 1, bufferedPosition: 6 });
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
  __resetOrientationControllerForTest();
  __setSlowBufferMsForTest(60000);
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

// ================= 纯函数 oracle（方案 §1-§3 转写）=================
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const oracleMetrics = (landscape: boolean, isLive: boolean, ib: number) => {
  const progressH = isLive ? 0 : 20;
  const controlsH = 36;
  const bottomPad = 4 + (landscape ? Math.max(0, ib || 0) : 0);
  const totalH = progressH + controlsH + bottomPad;
  const progressTouchH = isLive ? 0 : 44;
  const progressHitSlop = 12;
  const progressHitPadTop = isLive ? 0 : 12;
  return {
    progressH, controlsH, bottomPad, totalH,
    progressTouchH, progressHitSlop, progressHitPadTop,
    layoutH: totalH + progressHitPadTop,
  };
};
type GeoIn = {
  w: number; h: number; landscape: boolean;
  insets: { top: number; left: number; right: number; bottom: number };
  isLive?: boolean; bottomBarHeight?: number; topbarH?: number;
  controlsVisible?: boolean; fontScale?: number; subtitleTrackEnabled?: boolean;
};
const oracle = (input: GeoIn) => {
  const { w, h, landscape, insets } = input;
  const zoneH = landscape ? h : (w * 9) / 16;
  const metrics = oracleMetrics(landscape, !!input.isLive, insets.bottom);
  const barH = (input.bottomBarHeight || 0) > 0 ? (input.bottomBarHeight as number) : metrics.totalH;
  const controlsVisible = input.controlsVisible !== false;
  const subtitleBottom = controlsVisible ? barH + 6 : landscape ? 12 + insets.bottom : 12;
  const fsRaw = input.fontScale;
  const fsEff = typeof fsRaw === "number" && Number.isFinite(fsRaw) && fsRaw > 0 ? fsRaw : 1;
  const s = clamp(fsEff, 0.85, 1.3);
  const budgetNormal = 2 * Math.ceil(18 * s) + 4; // B3-34 行高18
  const budgetCompact = 2 * Math.ceil(16 * s) + 4;
  const budgetTiny = 2 * Math.ceil(14 * s) + 4;
  const baseCap = landscape ? 40 : clamp(zoneH / 2 - 42 - insets.top, 16, 40);
  // 档位预测：metrics 栏高+控件显锚+正常档 budget+baseCap，
  // 与当前显隐/cue/实测栏高无关。CR-20261228：w<=320 compact
  // 门槛 fs>1.05（审查 M1），321-390 仍 fs>=1.15 不放宽；
  // tiny 随 compact（仅竖 w<=320）。
  const predAnchor = metrics.totalH + 6;
  const predNeeded = predAnchor + budgetNormal + 8 - (zoneH / 2 - 34);
  const predShift = clamp(predNeeded, 0, baseCap);
  const gapNormalBase = zoneH / 2 - 34 + predShift - (predAnchor + budgetNormal);
  const subtitleCompact = !landscape && gapNormalBase < 0
    && (w <= 320 ? fsEff > 1.05 : w <= 390 && fsEff >= 1.15);
  const subtitleTiny = !landscape && w <= 320 && subtitleCompact;
  const subtitleFontSize = subtitleTiny ? 11 : subtitleCompact ? 12 : landscape ? 14 : 13;
  const subtitleLineHeight = subtitleTiny ? 14 : subtitleCompact ? 16 : 18;
  const subtitleBudgetH = subtitleTiny ? budgetTiny : subtitleCompact ? budgetCompact : budgetNormal;
  // shift 按旧 compact/normal budget 派生（中心钮位置不变），
  // tiny 节省量全数转为 subtitleGap 余量。
  const shiftBudgetH = subtitleCompact ? budgetCompact : budgetNormal;
  const neededShift = subtitleBottom + shiftBudgetH + 8 - (zoneH / 2 - 34);
  const gated = controlsVisible && !!input.subtitleTrackEnabled;
  const baseShift = gated ? clamp(neededShift, 0, baseCap) : 0;
  const gapBase = zoneH / 2 - 34 + baseShift - (subtitleBottom + shiftBudgetH);
  const topbarH = input.topbarH ?? (landscape ? 46 : 6 + insets.top + 44);
  const topGuard = landscape ? topbarH + 8 : 0;
  const headroom = Math.max(0, zoneH / 2 - 34 - baseShift - topGuard);
  const centerExtraShiftUp = gated ? clamp(-gapBase, 0, headroom) : 0;
  const centerShiftUp = baseShift + centerExtraShiftUp;
  const subtitleGap = gapBase + centerExtraShiftUp + (shiftBudgetH - subtitleBudgetH);
  const spinnerSize = !landscape && w <= 320 ? 64 : 72;
  const spinnerShiftUp = spinnerSize === 64 ? 0 : 4;
  const spinnerGap = zoneH / 2 - spinnerSize / 2 + centerShiftUp + spinnerShiftUp - (subtitleBottom + subtitleBudgetH);
  return {
    zoneH, metrics, barH, subtitleBottom, subtitleBudgetH, budgetNormal,
    gapNormalBase, subtitleCompact, subtitleTiny, subtitleFontSize, subtitleLineHeight,
    neededShift, baseCap, baseShift, gapBase, headroom, centerExtraShiftUp,
    centerShiftUp, subtitleGap, spinnerSize, spinnerShiftUp, spinnerGap,
    topEdge: zoneH / 2 - 34 - centerShiftUp,
  };
};
const geo = (input: GeoIn) => (playerGeometry as any)(input);
const close = (got: any, want: number, tag: string, failures: string[]) => {
  if (typeof got !== "number" || Math.abs(got - want) > 1e-9)
    failures.push(`${tag}=${got} want=${want}`);
};
const checkGeo = (input: GeoIn, tag: string, failures: string[]) => {
  const g = geo(input);
  const o = oracle(input);
  close(g.subtitleBottom, o.subtitleBottom, `${tag} subtitleBottom`, failures);
  close(g.centerShiftUp, o.centerShiftUp, `${tag} centerShiftUp`, failures);
  close(g.centerExtraShiftUp, o.centerExtraShiftUp, `${tag} centerExtraShiftUp`, failures);
  close(g.subtitleBudgetH, o.subtitleBudgetH, `${tag} subtitleBudgetH`, failures);
  close(g.subtitleGap, o.subtitleGap, `${tag} subtitleGap`, failures);
  close(g.spinnerGap, o.spinnerGap, `${tag} spinnerGap`, failures);
  close(g.spinnerShiftUp, o.spinnerShiftUp, `${tag} spinnerShiftUp`, failures);
  close(g.spinnerSize, o.spinnerSize, `${tag} spinnerSize`, failures);
  if (g.subtitleCompact !== o.subtitleCompact)
    failures.push(`${tag} subtitleCompact=${g.subtitleCompact} want=${o.subtitleCompact}`);
  if (g.subtitleTiny !== o.subtitleTiny)
    failures.push(`${tag} subtitleTiny=${g.subtitleTiny} want=${o.subtitleTiny}`);
  if (g.subtitleFontSize !== o.subtitleFontSize)
    failures.push(`${tag} subtitleFontSize=${g.subtitleFontSize} want=${o.subtitleFontSize}`);
  if (g.subtitleLineHeight !== o.subtitleLineHeight)
    failures.push(`${tag} subtitleLineHeight=${g.subtitleLineHeight} want=${o.subtitleLineHeight}`);
  return { g, o };
};
const Z = { top: 0, left: 0, right: 0, bottom: 0 };

describe("① metrics 新字段：触摸44/视觉20/垫层12/布局高", () => {
  it("四象限×ib 矩阵八值精确：点播 touch44/pad12/layout=total+12，直播 touch0/pad0/layout=total，旧四值不变", () => {
    const failures: string[] = [];
    let combos = 0;
    for (const landscape of [false, true])
      for (const isLive of [false, true])
        for (const ib of [0, 21, 24, 34, 48]) {
          combos += 1;
          const m: any = bottomBarMetrics({
            landscape, isLive, insets: { ...Z, bottom: ib },
          });
          const want = oracleMetrics(landscape, isLive, ib);
          for (const k of Object.keys(want) as Array<keyof typeof want>)
            if (m[k] !== want[k])
              failures.push(`land${landscape} live${isLive} ib${ib} ${k}=${m[k]} want=${want[k]}`);
          // 名义触摸高=视觉20+hitSlop上下（点播），直播不适用
          if (!isLive && m.progressH + 2 * m.progressHitSlop !== m.progressTouchH)
            failures.push(`land${landscape} ib${ib} 触摸高非20+2*hitSlop`);
          if (m.progressTouchH !== 0 && m.progressTouchH < 44)
            failures.push(`land${landscape} ib${ib} 触摸高${m.progressTouchH}<44`);
        }
    expect(combos).toBe(20);
    expect(failures).toEqual([]);
    // 硬编码锚点
    expect(bottomBarMetrics({ landscape: false, isLive: false, insets: Z })).toEqual({
      progressH: 20, controlsH: 36, bottomPad: 4, totalH: 60,
      progressTouchH: 44, progressHitSlop: 12, progressHitPadTop: 12, layoutH: 72,
    });
    expect(bottomBarMetrics({ landscape: false, isLive: true, insets: { ...Z, bottom: 34 } })).toEqual({
      progressH: 0, controlsH: 36, bottomPad: 4, totalH: 40,
      progressTouchH: 0, progressHitSlop: 12, progressHitPadTop: 0, layoutH: 40,
    });
    expect(bottomBarMetrics({ landscape: true, isLive: false, insets: { ...Z, bottom: 21 } })).toEqual({
      progressH: 20, controlsH: 36, bottomPad: 25, totalH: 81,
      progressTouchH: 44, progressHitSlop: 12, progressHitPadTop: 12, layoutH: 93,
    });
    expect(bottomBarMetrics({ landscape: true, isLive: true, insets: { ...Z, bottom: 21 } })).toEqual({
      progressH: 0, controlsH: 36, bottomPad: 25, totalH: 61,
      progressTouchH: 0, progressHitSlop: 12, progressHitPadTop: 0, layoutH: 61,
    });
  });

  it("异常 ib 负值/缺失：bottomPad 不低于4、新字段不被拖坏（守护）", () => {
    for (const landscape of [false, true]) {
      const neg: any = bottomBarMetrics({ landscape, isLive: false, insets: { ...Z, bottom: -5 } });
      expect(neg.bottomPad).toBe(4);
      expect(neg.layoutH).toBe(neg.totalH + 12);
      const missing: any = bottomBarMetrics({
        landscape, isLive: false, insets: { top: 0, left: 0, right: 0 } as any,
      });
      expect(missing.bottomPad).toBe(4);
      expect(missing.progressTouchH).toBe(44);
    }
  });

  it("playerGeometry.bottomBar 与 bottomBarMetrics 同值含新字段（单一事实源）", () => {
    for (const [landscape, isLive, ib] of [
      [false, false, 34], [false, true, 0], [true, false, 21], [true, true, 48],
    ] as Array<[boolean, boolean, number]>) {
      const insets = { ...Z, bottom: ib };
      const g = geo({
        w: landscape ? 844 : 390, h: landscape ? 390 : 844, landscape, insets,
        isLive, controlsVisible: true, fontScale: 1, subtitleTrackEnabled: true,
      });
      expect(g.bottomBar).toEqual(bottomBarMetrics({ landscape, isLive, insets }));
      expect(g.bottomBar).toEqual(oracleMetrics(landscape, isLive, ib));
    }
  });
});

describe("②③ 几何矩阵：gap>=0、转圈 gap>=0、逐格精确", () => {
  it("CR 矩阵36格（320/360/390×fs1/1.3/1.5×横竖×直播点播，控件显+轨开）逐格 oracle 精确且 gap/spinnerGap 全>=0", () => {
    const failures: string[] = [];
    let combos = 0;
    for (const landscape of [false, true])
      for (const size of [320, 360, 390])
        for (const isLive of [false, true])
          for (const fontScale of [1, 1.3, 1.5]) {
            combos += 1;
            const input: GeoIn = landscape
              ? { w: 844, h: size, landscape, insets: { ...Z, left: 47, right: 47 }, isLive, controlsVisible: true, fontScale, subtitleTrackEnabled: true }
              : { w: size, h: 844, landscape, insets: Z, isLive, controlsVisible: true, fontScale, subtitleTrackEnabled: true };
            const tag = `${landscape ? "横H" : "竖w"}${size} live${isLive} fs${fontScale}`;
            const { g } = checkGeo(input, tag, failures);
            if (!(g.subtitleGap >= -1e-9)) failures.push(`${tag} gap=${g.subtitleGap}<0`);
            if (!(g.spinnerGap >= -1e-9)) failures.push(`${tag} spinnerGap=${g.spinnerGap}<0`);
            // 控件显转圈净空=字幕 gap+2（72/4 与 320 档 64/0 均差2）
            if (Math.abs(g.spinnerGap - (g.subtitleGap + 2)) > 1e-9)
              failures.push(`${tag} spinnerGap 非 gap+2`);
            // 中心顶边不越守卫：竖>=0、横>=topbarH+8=54
            const o = oracle(input);
            if (o.topEdge < (landscape ? 54 : 0) - 1e-9)
              failures.push(`${tag} topEdge=${o.topEdge} 越守卫`);
          }
    expect(combos).toBe(36);
    expect(failures).toEqual([]);
  });

  it("竖屏登记表逐格硬编码（方案§4.2+CR-20261228）：点播/直播 gap、shift、档位精确，320大字号gap=4有余量", () => {
    // [w, isLive, fs, gap, shift, compact, budget]
    const table: Array<[number, boolean, number, number, number, boolean, number]> = [
      [320, false, 1, 0, 50, false, 40],
      [320, false, 1.3, 4, 56, true, 42], // tiny 11/14，gap0->4
      [320, false, 1.5, 4, 56, true, 42],
      [360, false, 1, 1.25, 40, false, 40],
      [360, false, 1.3, 0, 44.75, true, 46],
      [390, false, 1, 8, 38.3125, false, 40],
      [390, false, 1.3, 3.6875, 40, true, 46],
      [320, true, 1, 8, 38, false, 40],
      [320, true, 1.3, 8, 40, true, 42], // tiny，gap4->8
      // 直播非 deficit 格 shift=neededShift（§1 公式：锚46+budget+8
      // -(zoneH/2-34)），gap 恰 8；旧硬编码多加 2~4 与 oracle 矛盾，
      // 按公式更正（360/fs1 needed26.75、390/fs1 18.3125、
      // 390/fs1.3 30.3125），断言口径不变。
      [360, true, 1, 8, 26.75, false, 40],
      [360, true, 1.3, 8, 38.75, false, 52],
      [390, true, 1, 8, 18.3125, false, 40],
      [390, true, 1.3, 8, 30.3125, false, 52],
    ];
    const failures: string[] = [];
    for (const [w, isLive, fontScale, gap, shift, compact, budget] of table) {
      const g = geo({
        w, h: 844, landscape: false, insets: Z, isLive,
        controlsVisible: true, fontScale, subtitleTrackEnabled: true,
      });
      const tag = `w${w} live${isLive} fs${fontScale}`;
      if (Math.abs(g.subtitleGap - gap) > 1e-9) failures.push(`${tag} gap=${g.subtitleGap} want=${gap}`);
      if (Math.abs(g.centerShiftUp - shift) > 1e-9) failures.push(`${tag} shift=${g.centerShiftUp} want=${shift}`);
      if (g.subtitleCompact !== compact) failures.push(`${tag} compact=${g.subtitleCompact} want=${compact}`);
      if (g.subtitleBudgetH !== budget) failures.push(`${tag} budget=${g.subtitleBudgetH} want=${budget}`);
      if (Math.abs(g.spinnerGap - (gap + 2)) > 1e-9) failures.push(`${tag} spinnerGap=${g.spinnerGap} want=${gap + 2}`);
    }
    expect(failures).toEqual([]);
  });

  it("横屏 ib 敏感性：ib24 全格 gap>=8，ib48 仅 H320点播fs1.3/1.5 gap恰0（baseCap40 顶满、extra0，顶边86>=54）", () => {
    const failures: string[] = [];
    for (const ib of [24, 48])
      for (const h of [320, 360, 390])
        for (const isLive of [false, true])
          for (const fontScale of [1, 1.3, 1.5]) {
            const input: GeoIn = {
              w: 844, h, landscape: true,
              insets: { top: 0, left: 47, right: 47, bottom: ib },
              isLive, controlsVisible: true, fontScale, subtitleTrackEnabled: true,
            };
            const tag = `横H${h} ib${ib} live${isLive} fs${fontScale}`;
            const { g } = checkGeo(input, tag, failures);
            if (!(g.subtitleGap >= -1e-9)) failures.push(`${tag} gap=${g.subtitleGap}<0`);
            if (g.subtitleCompact) failures.push(`${tag} 横屏不得降档`);
            const worst = ib === 48 && h === 320 && !isLive && fontScale >= 1.3;
            if (!worst && !(g.subtitleGap >= 8 - 1e-9))
              failures.push(`${tag} gap=${g.subtitleGap} 应>=8`);
            if (worst) {
              if (Math.abs(g.subtitleGap) > 1e-9) failures.push(`${tag} gap=${g.subtitleGap} want=0`);
              if (Math.abs(g.centerExtraShiftUp - 0) > 1e-9)
                failures.push(`${tag} extra=${g.centerExtraShiftUp} want=0`);
              if (Math.abs(g.centerShiftUp - 40) > 1e-9)
                failures.push(`${tag} shift=${g.centerShiftUp} want=40`);
            }
          }
    expect(failures).toEqual([]);
  });

  it("竖 it 敏感性：deficit 格 it24/36/47 最终 shift/gap 与 it0 相同，非 deficit 格 extra 只补到 gap0，顶边不裁切", () => {
    const failures: string[] = [];
    for (const w of [320, 360, 390])
      for (const fontScale of [1, 1.3]) {
        const base = geo({
          w, h: 844, landscape: false, insets: Z,
          controlsVisible: true, fontScale, subtitleTrackEnabled: true,
        });
        for (const top of [24, 36, 47]) {
          const input: GeoIn = {
            w, h: 844, landscape: false, insets: { ...Z, top },
            controlsVisible: true, fontScale, subtitleTrackEnabled: true,
          };
          const tag = `w${w} fs${fontScale} it${top}`;
          const { g, o } = checkGeo(input, tag, failures);
          // deficit 格（it0 extra>0，含 320 tiny gap=4）：extra 等量补 baseCap 损失，
          // 最终 shift/gap 与 it0 相同；非 deficit 格（390）it 大
          // 时 baseCap 跌破下限16、extra 只补到 gap0，shift 小于
          // it0（方案§4.2敏感性表述仅 deficit 格成立，按§1公式）。
          if (base.centerExtraShiftUp > 1e-9) {
            if (Math.abs(g.centerShiftUp - base.centerShiftUp) > 1e-9)
              failures.push(`${tag} deficit格 shift=${g.centerShiftUp} 与 it0=${base.centerShiftUp} 不同`);
            if (Math.abs(g.subtitleGap - base.subtitleGap) > 1e-9)
              failures.push(`${tag} deficit格 gap=${g.subtitleGap} 与 it0=${base.subtitleGap} 不同`);
          } else if (!(g.subtitleGap >= -1e-9) || g.centerShiftUp > base.centerShiftUp + 1e-9) {
            failures.push(`${tag} 非deficit格 gap=${g.subtitleGap} shift=${g.centerShiftUp} 应 gap>=0 且 shift<=it0`);
          }
          if (o.topEdge < -1e-9) failures.push(`${tag} topEdge=${o.topEdge}<0 裁切`);
        }
      }
    expect(failures).toEqual([]);
  });

  it("档位边界：w390进/w391不进、fs1.22不进/fs1.23进（B3-34 budget收紧后390/fs1.15不再deficit）、直播360不降档、横屏不降档、412不降档gap3.875", () => {
    const cases: Array<[GeoIn, boolean, string]> = [
      [{ w: 390, h: 844, landscape: false, insets: Z, controlsVisible: true, fontScale: 1.3, subtitleTrackEnabled: true }, true, "w390/fs1.3"],
      [{ w: 391, h: 844, landscape: false, insets: Z, controlsVisible: true, fontScale: 1.3, subtitleTrackEnabled: true }, false, "w391/fs1.3"],
      [{ w: 390, h: 844, landscape: false, insets: Z, controlsVisible: true, fontScale: 1.15, subtitleTrackEnabled: true }, false, "w390/fs1.15新口径不deficit"],
      [{ w: 390, h: 844, landscape: false, insets: Z, controlsVisible: true, fontScale: 1.22, subtitleTrackEnabled: true }, false, "w390/fs1.22"],
      [{ w: 390, h: 844, landscape: false, insets: Z, controlsVisible: true, fontScale: 1.23, subtitleTrackEnabled: true }, true, "w390/fs1.23"],
      [{ w: 360, h: 844, landscape: false, insets: Z, isLive: true, controlsVisible: true, fontScale: 1.3, subtitleTrackEnabled: true }, false, "直播360/fs1.3无deficit"],
      [{ w: 320, h: 844, landscape: false, insets: Z, isLive: true, controlsVisible: true, fontScale: 1.3, subtitleTrackEnabled: true }, true, "直播320/fs1.3有deficit"],
      [{ w: 844, h: 320, landscape: true, insets: Z, controlsVisible: true, fontScale: 1.3, subtitleTrackEnabled: true }, false, "横H320/fs1.3"],
      [{ w: 412, h: 844, landscape: false, insets: Z, controlsVisible: true, fontScale: 1.3, subtitleTrackEnabled: true }, false, "w412/fs1.3"],
    ];
    const failures: string[] = [];
    for (const [input, want, tag] of cases) {
      const { g } = checkGeo(input, tag, failures);
      if (g.subtitleCompact !== want) failures.push(`${tag} compact=${g.subtitleCompact} want=${want}`);
      if (!(g.subtitleGap >= -1e-9)) failures.push(`${tag} gap=${g.subtitleGap}<0`);
    }
    expect(failures).toEqual([]);
    // 412 格 gap3.875（B3-34 budget52，extra0，字号13）
    const g412 = geo(cases[8][0]);
    expect(g412.subtitleGap).toBeCloseTo(3.875, 9);
    expect(g412.subtitleFontSize).toBe(13);
  });

  it("档位不随显隐/cue 门控跳变：控件隐/无轨时 compact 与字号同控件显，shift/extra 恒0", () => {
    const failures: string[] = [];
    const base: GeoIn = {
      w: 320, h: 844, landscape: false, insets: Z,
      controlsVisible: true, fontScale: 1.3, subtitleTrackEnabled: true,
    };
    for (const [tag, input] of [
      ["控件显+轨开", base],
      ["控件隐+轨开", { ...base, controlsVisible: false }],
      ["控件显+无轨", { ...base, subtitleTrackEnabled: false }],
      ["控件显+轨缺省", { ...base, subtitleTrackEnabled: undefined }],
      ["控件隐+无轨", { ...base, controlsVisible: false, subtitleTrackEnabled: false }],
    ] as Array<[string, GeoIn]>) {
      const { g } = checkGeo(input, tag, failures);
      if (g.subtitleCompact !== true) failures.push(`${tag} compact 应恒 true`);
      if (g.subtitleFontSize !== 11 || g.subtitleLineHeight !== 14)
        failures.push(`${tag} 字号/行高=${g.subtitleFontSize}/${g.subtitleLineHeight} want=11/14`);
      if (tag !== "控件显+轨开" && (g.centerShiftUp !== 0 || g.centerExtraShiftUp !== 0))
        failures.push(`${tag} shift/extra=${g.centerShiftUp}/${g.centerExtraShiftUp} want=0/0`);
    }
    expect(failures).toEqual([]);
  });

  it("控件隐加载转圈：竖320 fs1 spinnerGap=6、fs1.3/1.5 tiny档=4，360/390逐格精确（直播大字号不降档非同值）", () => {
    // 方案 §4.3「360/390>=11、直播同值」与 §3 档位判定矛盾：
    // 直播 360/390 fs1.3 无 deficit 不降档，budget52（非紧凑46），
    // spinnerGap 分别 5.25/13.6875（仍>=0）。
    // 按 §1/§3 公式逐格精确锁定（比 >=11 更严），不删减断言。
    const failures: string[] = [];
    // [w][isLive][fs] 精确 spinnerGap
    const wantGap: Record<number, Record<string, Record<string, number>>> = {
      320: {
        false: { "1": 6, "1.3": 4, "1.5": 4 },
        true: { "1": 6, "1.3": 4, "1.5": 4 },
      },
      360: {
        false: { "1": 17.25, "1.3": 11.25, "1.5": 11.25 },
        true: { "1": 17.25, "1.3": 5.25, "1.5": 5.25 },
      },
      390: {
        false: { "1": 25.6875, "1.3": 19.6875, "1.5": 19.6875 },
        true: { "1": 25.6875, "1.3": 13.6875, "1.5": 13.6875 },
      },
    };
    for (const isLive of [false, true])
      for (const w of [320, 360, 390])
        for (const fontScale of [1, 1.3, 1.5]) {
          const input: GeoIn = {
            w, h: 844, landscape: false, insets: Z, isLive,
            controlsVisible: false, fontScale, subtitleTrackEnabled: true,
          };
          const tag = `隐 w${w} live${isLive} fs${fontScale}`;
          const { g } = checkGeo(input, tag, failures);
          if (!(g.spinnerGap >= -1e-9)) failures.push(`${tag} spinnerGap=${g.spinnerGap}<0`);
          const want = wantGap[w][String(isLive)][String(fontScale)];
          if (Math.abs(g.spinnerGap - want) > 1e-9)
            failures.push(`${tag} spinnerGap=${g.spinnerGap} want=${want}`);
          if (g.centerShiftUp !== 0) failures.push(`${tag} shift=${g.centerShiftUp} want=0`);
          if (g.subtitleBottom !== 12) failures.push(`${tag} anchor=${g.subtitleBottom} want=12`);
        }
    expect(failures).toEqual([]);
  });

  it("异常 fs：0/负/NaN/Inf/缺省回落1（不降档、budget40、几何与 fs1 全等、不 NaN 污染）", () => {
    const baseIn: GeoIn = {
      w: 320, h: 844, landscape: false, insets: Z,
      controlsVisible: true, fontScale: 1, subtitleTrackEnabled: true,
    };
    const base = geo(baseIn);
    for (const bad of [0, -1, NaN, Infinity, -Infinity, undefined]) {
      const g = geo({ ...baseIn, fontScale: bad as any });
      expect(g.subtitleCompact).toBe(false);
      expect(g.subtitleFontSize).toBe(13);
      expect(g.subtitleLineHeight).toBe(18);
      expect(g.subtitleBudgetH).toBe(40);
      expect(g.centerShiftUp).toBeCloseTo(base.centerShiftUp, 9);
      expect(g.centerExtraShiftUp).toBeCloseTo(base.centerExtraShiftUp, 9);
      expect(g.subtitleGap).toBeCloseTo(base.subtitleGap, 9);
      expect(g.spinnerGap).toBeCloseTo(base.spinnerGap, 9);
      for (const v of [g.centerShiftUp, g.subtitleGap, g.spinnerGap, g.hudShiftUp])
        expect(Number.isFinite(v)).toBe(true);
    }
    // fs 超封顶与 fs1.3 同结果（s 与 multiplier 双封顶）
    for (const fs of [1.5, 2, 3]) {
      const g = geo({ ...baseIn, fontScale: fs });
      const g13 = geo({ ...baseIn, fontScale: 1.3 });
      expect(g.subtitleBudgetH).toBe(g13.subtitleBudgetH);
      expect(g.subtitleGap).toBeCloseTo(g13.subtitleGap, 9);
      expect(g.centerShiftUp).toBeCloseTo(g13.centerShiftUp, 9);
    }
  });

  it("矩阵外 w280 饱和登记：顶边恰0不裁切、gap 残留负值精确（fs1.3 tiny 约-18.5、fs1 -16.5，B3-34 改善4），不假称达标", () => {
    const failures: string[] = [];
    for (const [fontScale, wantGap] of [[1.3, -18.5], [1, -16.5]] as Array<[number, number]>) {
      const input: GeoIn = {
        w: 280, h: 844, landscape: false, insets: Z,
        controlsVisible: true, fontScale, subtitleTrackEnabled: true,
      };
      const { g, o } = checkGeo(input, `w280 fs${fontScale}`, failures);
      if (Math.abs(g.subtitleGap - wantGap) > 1e-9)
        failures.push(`w280 fs${fontScale} gap=${g.subtitleGap} want=${wantGap}`);
      if (Math.abs(o.topEdge) > 1e-9)
        failures.push(`w280 fs${fontScale} topEdge=${o.topEdge} want=0（饱和不裁切）`);
    }
    expect(failures).toEqual([]);
  });

  it("实测栏高口径：bottomBarHeight 为扣垫层后视觉高（60->锚66、94->锚100），档位预测不受实测影响", () => {
    const base: GeoIn = {
      w: 390, h: 844, landscape: false, insets: Z,
      controlsVisible: true, fontScale: 1.3, subtitleTrackEnabled: true,
    };
    expect(geo(base).subtitleBottom).toBe(66);
    expect(geo({ ...base, bottomBarHeight: 60 }).subtitleBottom).toBe(66);
    expect(geo({ ...base, bottomBarHeight: 94 }).subtitleBottom).toBe(100);
    expect(geo({ ...base, bottomBarHeight: 0 }).subtitleBottom).toBe(66);
    // 实测异常大/小不改变档位（预测恒 metrics）
    for (const bh of [40, 60, 94, 200])
      expect(geo({ ...base, bottomBarHeight: bh }).subtitleCompact).toBe(true);
    const failures: string[] = [];
    checkGeo({ ...base, bottomBarHeight: 94 }, "实测94", failures);
    expect(failures).toEqual([]);
  });
});

// ================= 组件结构 =================
const bottomOf = (node: any): number => {
  const b = flat(node?.props?.style).bottom;
  if (typeof b === "number") return b;
  if (b && typeof b.__getValue === "function") return b.__getValue();
  return NaN;
};
// 背景层：底栏内 absolute、top=垫层、bottom0、带栏底色、pointerEvents none
const bgLayerOf = (barNode: any) =>
  walkAll({ container: barNode }).find((n) => {
    if (n === barNode) return false;
    const s = flat(n.props?.style);
    return s.position === "absolute" && s.top === 12 && s.bottom === 0
      && typeof s.backgroundColor === "string" && s.backgroundColor !== "transparent"
      && n.props?.pointerEvents === "none";
  });
const barGeometryOf = (barNode: any, scope: any, live: boolean) => {
  const barS = flat(barNode.props.style);
  const track = live ? null : scope.getByLabelText("播放进度");
  const rowS = live ? {} : flat(track.parent?.props?.style);
  const trackS = live ? {} : flat(track.props.style);
  const btnH = flat((scope.queryByLabelText("全屏") ?? scope.getByLabelText("退出全屏")).props.style).height;
  const padTop = barS.paddingTop ?? 0;
  const padBottom = barS.paddingBottom ?? NaN;
  const rowFlow = live ? 0 : (rowS.height ?? NaN) + (rowS.marginTop ?? 0) + (rowS.marginBottom ?? 0);
  return {
    barS, track, rowS, trackS, btnH, padTop, padBottom,
    visualH: rowFlow + btnH + padBottom,
    layoutH: padTop + rowFlow + btnH + padBottom,
  };
};
const touchTrack = async (track: any, type: string, x: number, y: number) => {
  const ts = Date.now();
  await fireEvent(track, type, {
    // H1 后 track 为 Pressable，Pressability 会调 event.persist()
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
      indexOfSingleActiveTouch: 0, mostRecentTimeStamp: ts,
    },
  });
};

describe("① Player 组件：进度触摸44/视觉20、垫层结构、锚位防72入geo", () => {
  it("竖点播390：padTop12+透明底+背景层、row44负margin流高20、track20+hitSlop12/12触摸44、视觉60布局72、锚66", async () => {
    const utils = await renderPlayer();
    await showCue();
    const bar = utils.getByTestId("player-bottom-bar");
    const g = barGeometryOf(bar, within(bar), false);
    expect(g.padTop).toBe(12);
    expect(g.barS.backgroundColor === "transparent" || g.barS.backgroundColor == null).toBe(true);
    expect(bar.props.pointerEvents).toBe("box-none");
    expect(bgLayerOf(bar)).toBeTruthy();
    expect(g.rowS.height).toBe(44);
    expect(g.rowS.marginTop).toBe(-12);
    expect(g.rowS.marginBottom).toBe(-12);
    expect(g.trackS.height).toBe(20);
    const hs = hitSlopOf(g.track);
    expect(hs.top).toBe(12);
    expect(hs.bottom).toBe(12);
    expect(g.trackS.height + hs.top + hs.bottom).toBeGreaterThanOrEqual(44);
    // hitSlop 扩张区落在行界内（行高44=20+12+12，不被父界裁）
    expect(g.rowS.height).toBe(g.trackS.height + hs.top + hs.bottom);
    expect(g.btnH).toBe(36);
    expect(g.padBottom).toBe(4);
    expect(g.visualH).toBe(60);
    expect(g.layoutH).toBe(72);
    expect(bottomOf(utils.getByTestId("player-subtitle-overlay"))).toBe(66);
    // 控制钮触摸44 不让（钮列分区前提；第二批底栏五项，假控件已删）
    for (const label of ["选集", "资源", "倍速", "字幕", "全屏"]) {
      const btn = within(bar).getByLabelText(label);
      const bhs = hitSlopOf(btn);
      expect(flat(btn.props.style).height + bhs.top + bhs.bottom).toBeGreaterThanOrEqual(44);
    }
  });

  it("onLayout 扣垫层：实测72->锚66（禁72直当barH顶高12）、实测106->锚100", async () => {
    const utils = await renderPlayer();
    await showCue();
    const bar = utils.getByTestId("player-bottom-bar");
    await fireEvent(bar, "layout", { nativeEvent: { layout: { width: 390, height: 72, x: 0, y: 147 } } });
    await flush();
    expect(bottomOf(utils.getByTestId("player-subtitle-overlay"))).toBe(66);
    await fireEvent(bar, "layout", { nativeEvent: { layout: { width: 390, height: 106, x: 0, y: 113 } } });
    await flush();
    expect(bottomOf(utils.getByTestId("player-subtitle-overlay"))).toBe(100);
  });

  it("横点播844x390/ib21：同构垫层、视觉81布局93、锚87", async () => {
    setWindow(844, 390);
    Object.assign(mockInsets, { top: 0, left: 47, right: 47, bottom: 21 });
    const utils = await renderPlayer();
    await fireEvent.press(utils.getByLabelText("全屏"));
    await flush();
    await showCue();
    const bar = utils.getByTestId("player-bottom-bar");
    const g = barGeometryOf(bar, within(bar), false);
    expect(g.padTop).toBe(12);
    expect(bgLayerOf(bar)).toBeTruthy();
    expect(g.rowS.height).toBe(44);
    expect(g.trackS.height).toBe(20);
    expect(hitSlopOf(g.track).top).toBe(12);
    expect(g.visualH).toBe(81);
    expect(g.layoutH).toBe(93);
    expect(bottomOf(utils.getByTestId("player-subtitle-overlay"))).toBe(87);
  });

  it("直播无垫层无进度行（守护）：padTop0、视觉=布局=40、锚46、onLayout40不扣", async () => {
    const utils = await renderPlayer({ live: true });
    await showCue();
    const bar = utils.getByTestId("player-bottom-bar");
    expect(within(bar).queryByLabelText("播放进度")).toBeNull();
    const g = barGeometryOf(bar, within(bar), true);
    expect(g.padTop).toBe(0);
    expect(g.visualH).toBe(40);
    expect(g.layoutH).toBe(40);
    expect(bottomOf(utils.getByTestId("player-subtitle-overlay"))).toBe(46);
    await fireEvent(bar, "layout", { nativeEvent: { layout: { width: 390, height: 40, x: 0, y: 179 } } });
    await flush();
    expect(bottomOf(utils.getByTestId("player-subtitle-overlay"))).toBe(46);
  });

  it("顶/底带 seek 落点（守护）：locationY负/超20 仍按 locationX seek（扩张区不影响落点）", async () => {
    const utils = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await flush();
    const track = utils.getByLabelText("播放进度");
    await fireEvent(track, "layout", { nativeEvent: { layout: { width: 200, height: 20, x: 0, y: 0 } } });
    // 顶带（视觉行上方，locationY=-6）
    mockPlayer.currentTime = 0;
    await touchTrack(track, "responderGrant", 100, -6);
    await touchTrack(track, "responderRelease", 100, -6);
    await flush();
    expect(mockPlayer.currentTime).toBe(50);
    // 底带（视觉行下方，locationY=26）
    await touchTrack(track, "responderGrant", 150, 26);
    await touchTrack(track, "responderRelease", 150, 26);
    await flush();
    expect(mockPlayer.currentTime).toBe(75);
  });
});

describe("②③ Player 组件：tiny/紧凑档字幕、中心上移、非320转圈上移4", () => {
  const cueStyleOf = (utils: any) => {
    const overlay = utils.getByTestId("player-subtitle-overlay");
    const cue = within(overlay).getByText(/字幕标记文本/);
    return { overlay, cue, cs: flat(cue.props.style) };
  };

  it("竖320/fs1.3 tiny档：字幕11/14、中心上移56、锚66、maxFontSizeMultiplier1.3/paddingVertical2不变", async () => {
    setWindow(320, 844, 1.3);
    const utils = await renderPlayer();
    await showCue();
    const { overlay, cue, cs } = cueStyleOf(utils);
    expect(cs.fontSize).toBe(11);
    expect(cs.lineHeight).toBe(14);
    expect(cs.paddingVertical).toBe(2);
    expect(cue.props.maxFontSizeMultiplier).toBe(1.3);
    expect(bottomOf(overlay)).toBe(66);
    expect(shiftUpOf(utils.getByLabelText("暂停"))).toBeCloseTo(56, 9);
  });

  it("竖390/fs1 正常档（守护）：字幕13/18、中心上移38.3125、锚66", async () => {
    const utils = await renderPlayer();
    await showCue();
    const { overlay, cs } = cueStyleOf(utils);
    expect(cs.fontSize).toBe(13);
    expect(cs.lineHeight).toBe(18);
    expect(bottomOf(overlay)).toBe(66);
    expect(shiftUpOf(utils.getByLabelText("暂停"))).toBeCloseTo(38.3125, 9);
  });

  it("竖360/fs1 不降档gap1.25：字幕13/18、中心上移40", async () => {
    setWindow(360, 844, 1);
    const utils = await renderPlayer();
    await showCue();
    const { cs } = cueStyleOf(utils);
    expect(cs.fontSize).toBe(13);
    expect(cs.lineHeight).toBe(18);
    expect(shiftUpOf(utils.getByLabelText("暂停"))).toBeCloseTo(40, 9);
  });

  it("竖直播360/fs1.3 无deficit不降档（守护）：字幕13/18、锚46、中心上移38.75", async () => {
    setWindow(360, 844, 1.3);
    const utils = await renderPlayer({ live: true });
    await showCue();
    const { overlay, cs } = cueStyleOf(utils);
    expect(cs.fontSize).toBe(13);
    expect(cs.lineHeight).toBe(18);
    expect(bottomOf(overlay)).toBe(46);
    expect(shiftUpOf(utils.getByLabelText("暂停"))).toBeCloseTo(38.75, 9);
  });

  it("竖390独立转圈右上角（第二批）：small、absolute、pointerEvents none 不挡暂停", async () => {
    const utils = await renderPlayer();
    // 首帧前加载态：独立小转圈在场，不再绕中心暂停钮
    const spinner = utils.getByTestId("player-buffer-spinner");
    expect(spinner.props.size).toBe("small");
    expect(spinner.props.pointerEvents).toBe("none");
    const s = flat(spinner.props.style);
    expect(s.position).toBe("absolute");
    expect(typeof s.top).toBe("number");
    expect(s.right).toBe(16);
    expect(s.transform).toBeUndefined();
    utils.getByLabelText("暂停");
  });
});

describe("① 骨架同构：视觉高同 Player、无 hitSlop 不虚设触摸", () => {
  it("竖点播骨架：padTop12+背景层、row44负margin、track20无hitSlop、progressbar+disabled、视觉60布局72、预留60、转圈不上移", async () => {
    const sk = await renderSkeleton();
    const controls = sk.getByTestId("player-skeleton-controls");
    const g = barGeometryOf(controls, within(controls), false);
    expect(g.padTop).toBe(12);
    expect(g.barS.backgroundColor === "transparent" || g.barS.backgroundColor == null).toBe(true);
    expect(bgLayerOf(controls)).toBeTruthy();
    expect(g.rowS.height).toBe(44);
    expect(g.rowS.marginTop).toBe(-12);
    expect(g.rowS.marginBottom).toBe(-12);
    expect(g.trackS.height).toBe(20);
    expect(g.track.props.hitSlop).toBeUndefined();
    expect(g.track.props.accessibilityRole).toBe("progressbar");
    expect(g.track.props.accessibilityState?.disabled).toBe(true);
    expect(g.visualH).toBe(60);
    expect(g.layoutH).toBe(72);
    expect(flat(sk.getByTestId("player-skeleton-actions").props.style).bottom).toBe(60);
    // 骨架转圈 size large 居中、不上移（与 Player 转圈非同构件）
    const spinner = sk.getByTestId("player-skeleton-spinner");
    expect(spinner.props.size).toBe("large");
    const ss = flat(spinner.props.style);
    const ty = Array.isArray(ss.transform)
      ? ss.transform.find((t: any) => typeof t?.translateY === "number")?.translateY
      : undefined;
    expect(ty ?? 0).toBe(0);
    // 交接同构：Player 视觉高同骨架（y 差0）
    await act(async () => { cleanup(); });
    const utils = await renderPlayer();
    await showCue();
    const bar = utils.getByTestId("player-bottom-bar");
    const pg = barGeometryOf(bar, within(bar), false);
    expect(pg.visualH).toBe(g.visualH);
    expect(pg.layoutH).toBe(g.layoutH);
    expect(pg.rowS.height).toBe(g.rowS.height);
    expect(pg.trackS.height).toBe(g.trackS.height);
  });

  it("竖直播骨架（守护）：无垫层无进度行、视觉40、预留40", async () => {
    const sk = await renderSkeleton({ live: true });
    const controls = sk.getByTestId("player-skeleton-controls");
    expect(within(controls).queryByLabelText("播放进度")).toBeNull();
    const g = barGeometryOf(controls, within(controls), true);
    expect(g.padTop).toBe(0);
    expect(g.visualH).toBe(40);
    expect(g.layoutH).toBe(40);
    expect(flat(sk.getByTestId("player-skeleton-actions").props.style).bottom).toBe(40);
  });

  it("横点播844x390/ib21 骨架：视觉81布局93、预留81、track无hitSlop", async () => {
    setWindow(844, 390);
    Object.assign(mockInsets, { top: 0, left: 47, right: 47, bottom: 21 });
    const sk = await renderSkeleton();
    const controls = sk.getByTestId("player-skeleton-controls");
    const g = barGeometryOf(controls, within(controls), false);
    expect(g.padTop).toBe(12);
    expect(bgLayerOf(controls)).toBeTruthy();
    expect(g.rowS.height).toBe(44);
    expect(g.track.props.hitSlop).toBeUndefined();
    expect(g.visualH).toBe(81);
    expect(g.layoutH).toBe(93);
    expect(flat(sk.getByTestId("player-skeleton-actions").props.style).bottom).toBe(81);
  });
});

// ================= H1 track 触摸高 44（2026-12-31 口径更新） =================
// 原契约要求 Pressable/Touchable（误判普通 View hitSlop 不扩张）。
// RN 0.88 原生证据：Android ReactViewGroup 实现 ReactHitSlopView、
// TouchTargetHelper 对普通 View 用 hitSlopRect 扩张；iOS RCTView
// hitTestInsets 同理。CR-20261231 改 PanResponder View 直挂（Pressable
// onPressOut 延迟/拖出区 release 不发，松手落位不可靠）。
// 新契约守本体：视觉高 20 + hitSlop 12/12（挂 track 宿主自身）
// = 触摸高 44，responder 处理器齐全；组件名不再绑定。落点行为另由上方
// 顶/底带 seek 守护用例覆盖）。骨架 track 无 hitSlop 不在此列。
const TOUCHABLE_COMPONENTS: any[] = [
  Pressable,
  TouchableHighlight,
  TouchableNativeFeedback,
  TouchableOpacity,
  TouchableWithoutFeedback,
];
const TOUCHABLE_NAMES = new Set([
  "Pressable",
  "TouchableHighlight",
  "TouchableNativeFeedback",
  "TouchableOpacity",
  "TouchableWithoutFeedback",
]);
const typeNameOf = (t: any): string =>
  typeof t === "string" ? t : t?.displayName || t?.name || "";
// track 宿主节点向上至父宿主（progressRow）之间找可触摸组件
// fiber；普通 View 时父宿主即 progressRow，链上无组件层。
const touchableFiberOf = (host: any): any => {
  let fiber = host?.unstable_fiber?.return;
  while (fiber && typeof fiber.type !== "string") {
    if (
      TOUCHABLE_COMPONENTS.includes(fiber.type) ||
      TOUCHABLE_NAMES.has(typeNameOf(fiber.type))
    )
      return fiber;
    fiber = fiber.return;
  }
  return null;
};
const styleHeightOf = (props: any): number | undefined => {
  const style =
    typeof props?.style === "function"
      ? props.style({ pressed: false })
      : props?.style;
  const h = flat(style).height;
  return typeof h === "number" ? h : undefined;
};
const checkTrackTouchable = (track: any, tag: string): string[] => {
  const failures: string[] = [];
  const hostH = styleHeightOf(track.props);
  if (hostH !== 20)
    failures.push(`${tag} track 视觉高=${hostH} want=20`);
  const fiber = touchableFiberOf(track);
  if (!fiber) {
    // PanResponder View 直挂（2026-12-31）：hitSlop 须挂宿主自身，
    // RN 原生层据此扩张触摸区；缺失/数值不对即触摸高不达 44
    const hs = hitSlopOf(track);
    if (hs.top !== 12 || hs.bottom !== 12)
      failures.push(
        `${tag} track hitSlop 上/下=${hs.top}/${hs.bottom} want=12/12` +
          `（视觉${hostH}+hitSlop 触摸高须达44）`,
      );
  } else {
    const hs = hitSlopOf({ props: fiber.memoizedProps });
    if (hs.top !== 12 || hs.bottom !== 12)
      failures.push(
        `${tag} ${typeNameOf(fiber.type)} hitSlop 上/下=${hs.top}/${hs.bottom}` +
          ` want=12/12（须挂可触摸组件自身，内层 View 名义值不算）`,
      );
    // TouchableWithoutFeedback 无 style、视觉高在子宿主上，回落宿主高
    const visualH = styleHeightOf(fiber.memoizedProps) ?? hostH;
    if (visualH !== 20)
      failures.push(`${tag} track 视觉高=${visualH} want=20`);
    if (typeof visualH === "number" && visualH + hs.top + hs.bottom < 44)
      failures.push(
        `${tag} track 触摸高=${visualH}+${hs.top}+${hs.bottom}<44`,
      );
  }
  for (const k of ["onResponderGrant", "onResponderMove", "onResponderRelease"])
    if (typeof track.props[k] !== "function")
      failures.push(`${tag} track 缺 ${k}（拖动 seek 手势不得丢失）`);
  return failures;
};

describe("H1 track 触摸高：hitSlop12/12 真扩张、视觉20、触摸44", () => {
  it("竖点播390：track hitSlop12/12、视觉20、触摸44、responder齐全", async () => {
    const utils = await renderPlayer();
    await showCue();
    const track = within(utils.getByTestId("player-bottom-bar")).getByLabelText("播放进度");
    expect(checkTrackTouchable(track, "竖390")).toEqual([]);
  });

  it("竖窄屏320：track hitSlop12/12、视觉20、触摸44、responder齐全", async () => {
    setWindow(320, 844);
    const utils = await renderPlayer();
    await showCue();
    const track = within(utils.getByTestId("player-bottom-bar")).getByLabelText("播放进度");
    expect(checkTrackTouchable(track, "竖320")).toEqual([]);
  });

  it("横点播844x390/ib21：track hitSlop12/12、视觉20、触摸44、responder齐全", async () => {
    setWindow(844, 390);
    Object.assign(mockInsets, { top: 0, left: 47, right: 47, bottom: 21 });
    const utils = await renderPlayer();
    await fireEvent.press(utils.getByLabelText("全屏"));
    await flush();
    await showCue();
    const track = within(utils.getByTestId("player-bottom-bar")).getByLabelText("播放进度");
    expect(checkTrackTouchable(track, "横844")).toEqual([]);
  });
});
