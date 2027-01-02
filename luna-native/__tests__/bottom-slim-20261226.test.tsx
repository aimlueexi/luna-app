// QA 用例（2026-12-26 底栏瘦身 A1，Lu 已选 A；方案
// ~/workspace/proactivity/2026-12-26-bottom-slim/scheme.md，
// 变更单 CR-20261226-bottom-slim）。QA 先行修前红，只改测试。
//
// A1 契约（Developer 照此实现，数值单一事实源 bottomBarMetrics /
// playerGeometry，Player/骨架只消费）：
//  - bottomBarMetrics：progressH 直播0/点播20（横竖一致）；
//    controlsH=36（视觉/布局高）；bottomPad=4+(横屏?max(0,ib):0)
//    （竖屏不再加 insets.bottom）；totalH 竖点播60/竖直播40/
//    横点播60+ib/横直播40+ib。
//  - playerGeometry：控件显 subtitleBottom=barH+6（锚距12->6；
//    控件隐竖12/横12+ib 不变）；中心半高38->34；
//    neededShift=subtitleBottom+budget+8-(zoneH/2-34)；
//    shiftCap 横40/竖 clamp(zoneH/2-42-it,16,40)；
//    subtitleGap=zoneH/2-34+centerShiftUp-(subtitleBottom+budget)。
//    budget 按 B3-34 行高18。390/fs1/it0/ib0 gap=8。
//  - Player：progressRow/track 高20、timeText lineHeight15 +
//    maxFontSizeMultiplier=1.3、ctlBtn/ctlBtnWide/ctlTextBtn 高36
//    且每个底栏 Pressable hitSlop 上下各4（触摸高44）、底栏
//    paddingBottom=4+(横屏?ib:0)。
//  - PlaybackFailure 骨架同构：progressRow 高20（paddingVertical0）、
//    progressTrack 高20、ctrl* 高36、paddingBottom 取 metrics，
//    骨架栏高=Player 栏高=metrics.totalH（交接 y 差0）；骨架可点钮
//    （资源/全屏·退出全屏/横屏适应填充）同 Player hitSlop 上下
//    各4、触摸高44（置灰钮不虚设）；紧凑档判定骨架/Player 一致，
//    横屏窄窗（380）同走紧凑档逐钮同宽（非紧凑合计约392>380）。
//  - 包络内（§4）双行最坏帧 gap>=0；包络外残留逐格登记（§4.1/
//    §4.2 硬编码表 + 矩阵 oracle 精确），残留不得劣于登记、且
//    不得劣于旧基线+Δ（竖点播36/竖直播20/横点播28/横直播20，
//    ib>0 竖屏另加 ib）。
// 守护型（修前应绿）用例名带「守护」。
// 2026-12-26 小退步三条同步（CR-20261226-small-regressions）：
// metrics 新增触摸/垫层字段、几何 compact+extraShift、progressRow
// 44+负margin（流高20）、onLayout 扣垫层；覆盖不减，详见
// small-regressions-20261226.test.tsx。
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

// ================= 纯函数 oracle（A1 公式转写，不调用被测 metrics）=================
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const oracleMetrics = (landscape: boolean, isLive: boolean, ib: number) => {
  const progressH = isLive ? 0 : 20;
  const controlsH = 36;
  const bottomPad = 4 + (landscape ? Math.max(0, ib || 0) : 0);
  const totalH = progressH + controlsH + bottomPad;
  const progressHitPadTop = isLive ? 0 : 12;
  return {
    progressH, controlsH, bottomPad, totalH,
    progressTouchH: isLive ? 0 : 44, progressHitSlop: 12, progressHitPadTop,
    layoutH: totalH + progressHitPadTop,
  };
};
type GeoIn = {
  w: number; h: number; landscape: boolean;
  insets: { top: number; left: number; right: number; bottom: number };
  isLive?: boolean; bottomBarHeight?: number;
  controlsVisible?: boolean; fontScale?: number; subtitleTrackEnabled?: boolean;
};
const oracle = (input: GeoIn) => {
  const { w, h, landscape, insets } = input;
  const zoneH = landscape ? h : (w * 9) / 16;
  const metrics = oracleMetrics(landscape, !!input.isLive, insets.bottom);
  const barH = (input.bottomBarHeight || 0) > 0 ? (input.bottomBarHeight as number) : metrics.totalH;
  const controlsVisible = input.controlsVisible !== false;
  const subtitleBottom = controlsVisible ? barH + 6 : landscape ? 12 + insets.bottom : 12;
  const fs = input.fontScale;
  const fsEff = typeof fs === "number" && Number.isFinite(fs) && fs > 0 ? fs : 1;
  const s = clamp(fsEff, 0.85, 1.3);
  const budgetNormal = 2 * Math.ceil(18 * s) + 4; // B3-34
  const shiftCap = landscape ? 40 : clamp(zoneH / 2 - 42 - insets.top, 16, 40);
  const predAnchor = metrics.totalH + 6;
  const gapNormalBase = zoneH / 2 - 34
    + clamp(predAnchor + budgetNormal + 8 - (zoneH / 2 - 34), 0, shiftCap)
    - (predAnchor + budgetNormal);
  // CR-20261228：w<=320 compact 门槛 fs>1.05（审查 M1），
  // 321-390 仍 fs>=1.15 不放宽；tiny 随 compact（仅竖
  // w<=320）budget 按 14 行高，shift 按旧 compact/normal
  // budget 派生，tiny 节省量全数转为 gap 余量（320 gap0->4）。
  const subtitleCompact = !landscape && gapNormalBase < 0
    && (w <= 320 ? fsEff > 1.05 : w <= 390 && fsEff >= 1.15);
  const subtitleTiny = !landscape && w <= 320 && subtitleCompact;
  const budgetCompact = 2 * Math.ceil(16 * s) + 4;
  const subtitleBudgetH = subtitleTiny
    ? 2 * Math.ceil(14 * s) + 4
    : subtitleCompact ? budgetCompact : budgetNormal;
  const shiftBudgetH = subtitleCompact ? budgetCompact : budgetNormal;
  const neededShift = subtitleBottom + shiftBudgetH + 8 - (zoneH / 2 - 34);
  const gated = controlsVisible && !!input.subtitleTrackEnabled;
  const baseShift = gated ? clamp(neededShift, 0, shiftCap) : 0;
  const gapBase = zoneH / 2 - 34 + baseShift - (subtitleBottom + shiftBudgetH);
  const topGuard = landscape ? 46 + 8 : 0;
  const headroom = Math.max(0, zoneH / 2 - 34 - baseShift - topGuard);
  const centerExtraShiftUp = gated ? clamp(-gapBase, 0, headroom) : 0;
  const centerShiftUp = baseShift + centerExtraShiftUp;
  const subtitleGap = gapBase + centerExtraShiftUp + (shiftBudgetH - subtitleBudgetH);
  return { zoneH, metrics, barH, subtitleBottom, subtitleBudgetH, neededShift, shiftCap, centerShiftUp, subtitleGap };
};
// 旧基线 gap（瘦身前：progress 竖36/横28、controls44、pad6+ib、
// 锚距12、半高38、cap 竖 zoneH/2-46-it），残留改善下限对照。
const oldGap = (input: GeoIn) => {
  const { w, h, landscape, insets } = input;
  const zoneH = landscape ? h : (w * 9) / 16;
  const barH = (input.isLive ? 0 : landscape ? 28 : 36) + 44 + 6 + Math.max(0, insets.bottom || 0);
  const subtitleBottom = barH + 12;
  const fs = input.fontScale;
  const s = clamp(typeof fs === "number" && Number.isFinite(fs) && fs > 0 ? fs : 1, 0.85, 1.3);
  const budget = 2 * Math.ceil(20 * s) + 4;
  const needed = subtitleBottom + budget + 8 - (zoneH / 2 - 38);
  const cap = landscape ? 40 : clamp(zoneH / 2 - 46 - insets.top, 16, 40);
  return zoneH / 2 - 38 + clamp(needed, 0, cap) - (subtitleBottom + budget);
};
const geo = (input: GeoIn) => (playerGeometry as any)(input);
const P390: GeoIn = {
  w: 390, h: 844, landscape: false,
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
  isLive: false, controlsVisible: true, fontScale: 1, subtitleTrackEnabled: true,
};

describe("A1 metrics 三值：progress20/controls36/bottomPad竖4横4+ib", () => {
  it("四象限×ib矩阵三值+totalH精确：竖60/40（ib不入）、横60+ib/40+ib", () => {
    const failures: string[] = [];
    let combos = 0;
    for (const landscape of [false, true])
      for (const isLive of [false, true])
        for (const ib of [0, 21, 24, 34, 48]) {
          combos += 1;
          const m = bottomBarMetrics({
            landscape, isLive,
            insets: { top: 0, left: 0, right: 0, bottom: ib },
          });
          const want = oracleMetrics(landscape, isLive, ib);
          const tag = `land${landscape} live${isLive} ib${ib}`;
          if (m.progressH !== want.progressH) failures.push(`${tag} progressH=${m.progressH} want=${want.progressH}`);
          if (m.controlsH !== want.controlsH) failures.push(`${tag} controlsH=${m.controlsH} want=${want.controlsH}`);
          if (m.bottomPad !== want.bottomPad) failures.push(`${tag} bottomPad=${m.bottomPad} want=${want.bottomPad}`);
          if (m.totalH !== want.totalH) failures.push(`${tag} totalH=${m.totalH} want=${want.totalH}`);
          if (m.totalH !== m.progressH + m.controlsH + m.bottomPad)
            failures.push(`${tag} totalH 非分段和`);
        }
    expect(combos).toBe(20);
    expect(failures).toEqual([]);
    // 硬编码锚点（方案 §2.1）
    const z = { top: 0, left: 0, right: 0, bottom: 0 };
    expect(bottomBarMetrics({ landscape: false, isLive: false, insets: z }))
      .toEqual({ progressH: 20, controlsH: 36, bottomPad: 4, totalH: 60, progressTouchH: 44, progressHitSlop: 12, progressHitPadTop: 12, layoutH: 72 });
    expect(bottomBarMetrics({ landscape: false, isLive: true, insets: { ...z, bottom: 34 } }))
      .toEqual({ progressH: 0, controlsH: 36, bottomPad: 4, totalH: 40, progressTouchH: 0, progressHitSlop: 12, progressHitPadTop: 0, layoutH: 40 });
    expect(bottomBarMetrics({ landscape: true, isLive: false, insets: { ...z, bottom: 21 } }))
      .toEqual({ progressH: 20, controlsH: 36, bottomPad: 25, totalH: 81, progressTouchH: 44, progressHitSlop: 12, progressHitPadTop: 12, layoutH: 93 });
    expect(bottomBarMetrics({ landscape: true, isLive: true, insets: { ...z, bottom: 21 } }))
      .toEqual({ progressH: 0, controlsH: 36, bottomPad: 25, totalH: 61, progressTouchH: 0, progressHitSlop: 12, progressHitPadTop: 0, layoutH: 61 });
  });

  it("异常 ib：负值/缺失不把 bottomPad 拖到 4 以下（既有 max(0,ib) 守卫不删弱）", () => {
    for (const landscape of [false, true]) {
      expect(bottomBarMetrics({
        landscape, isLive: false,
        insets: { top: 0, left: 0, right: 0, bottom: -5 },
      }).bottomPad).toBe(4);
      expect(bottomBarMetrics({
        landscape, isLive: false,
        insets: { top: 0, left: 0, right: 0 } as any,
      }).bottomPad).toBe(4);
    }
  });

  it("playerGeometry.bottomBar 与 bottomBarMetrics 同值（单一事实源）", () => {
    for (const [landscape, isLive, ib] of [
      [false, false, 34], [false, true, 0], [true, false, 21], [true, true, 48],
    ] as Array<[boolean, boolean, number]>) {
      const insets = { top: 0, left: 0, right: 0, bottom: ib };
      const g = geo({
        w: landscape ? 844 : 390, h: landscape ? 390 : 844, landscape, insets,
        isLive, controlsVisible: true, fontScale: 1, subtitleTrackEnabled: true,
      });
      expect(g.bottomBar).toEqual(bottomBarMetrics({ landscape, isLive, insets }));
      expect(g.bottomBar).toEqual(oracleMetrics(landscape, isLive, ib));
    }
  });
});

describe("A1 几何矩阵：gap 逐格/包络>=0/残留登记", () => {
  it("390/fs1 目标格：bar60、锚66、shift38.3125、gap=8（旧-30.3125）", () => {
    const g = geo(P390);
    expect(g.bottomBar.totalH).toBe(60);
    expect(g.subtitleBottom).toBe(66);
    expect(g.centerShiftUp).toBeCloseTo(38.3125, 9);
    expect(g.subtitleGap).toBeCloseTo(8, 9);
    expect(g.subtitleGap).toBeGreaterThanOrEqual(0);
    // ib 任意竖屏同值（ib 退出竖屏公式）
    for (const ib of [21, 34, 48]) {
      const gi = geo({ ...P390, insets: { top: 0, left: 0, right: 0, bottom: ib } });
      expect(gi.subtitleBottom).toBe(66);
      expect(gi.subtitleGap).toBeCloseTo(8, 9);
    }
  });

  it("§4.1 竖屏登记表逐格硬编码（it0，fs0.85/1/1.15/1.3）：点播+直播 gap 精确、残留不劣于登记", () => {
    // [w, 点播四格, 直播四格]（方案 §4.1 精确值）
    // 小退步三条后登记（compact+extraShift）：矩阵内全>=0；
    // CR-20261228 tiny 同步：320 点播 fs1.15/1.3 gap0->4、
    // B3-34 budget收紧后全表按新公式登记，gap 无一劣于旧表。
    const table: Array<[number, number[], number[]]> = [
      [320, [0, 0, 4, 4], [8, 8, 4, 8]],
      [360, [5.25, 1.25, 0, 0], [8, 8, 8, 8]],
      [390, [8, 8, 3.6875, 3.6875], [8, 8, 8, 8]],
      [412, [8, 8, 8, 3.875], [8, 8, 8, 8]],
      [430, [8, 8, 8, 8], [8, 8, 8, 8]],
    ];
    const failures: string[] = [];
    let cells = 0;
    for (const [w, vod, live] of table)
      for (const [isLive, row] of [[false, vod], [true, live]] as Array<[boolean, number[]]>)
        [0.85, 1, 1.15, 1.3].forEach((fontScale, i) => {
          cells += 1;
          const g = geo({
            w, h: 844, landscape: false,
            insets: { top: 0, left: 0, right: 0, bottom: 0 },
            isLive, controlsVisible: true, fontScale, subtitleTrackEnabled: true,
          });
          const tag = `w${w} live${isLive} fs${fontScale}`;
          if (Math.abs(g.subtitleGap - row[i]) > 1e-9)
            failures.push(`${tag} gap=${g.subtitleGap} 登记=${row[i]}`);
          if (g.subtitleGap < row[i] - 1e-9)
            failures.push(`${tag} gap=${g.subtitleGap} 劣于登记=${row[i]}`);
        });
    expect(cells).toBe(40);
    expect(failures).toEqual([]);
  });

  it("§4.2 it 敏感性登记（竖点播 fs1/fs1.3 × it0/24/36/44 × w360/390/430）逐格精确", () => {
    // [it, [360 fs1,fs1.3], [390 ...], [430 ...]]
    // 小退步三条后登记：extraShift 补负 gap 到0（非 deficit 格
    // it 大时只补到0，不恢复 it0 的正 gap）
    const table: Array<[number, number[][]]> = [
      [0, [[1.25, 0], [8, 3.6875], [8, 8]]],
      [24, [[0, 0], [8, 3.6875], [8, 8]]],
      [36, [[0, 0], [1.375, 0], [8, 8]]],
      [44, [[0, 0], [0, 0], [8, 3.875]]],
    ];
    const failures: string[] = [];
    for (const [it, rows] of table)
      [360, 390, 430].forEach((w, wi) =>
        [1, 1.3].forEach((fontScale, fi) => {
          const g = geo({
            w, h: 844, landscape: false,
            insets: { top: it, left: 0, right: 0, bottom: 0 },
            isLive: false, controlsVisible: true, fontScale, subtitleTrackEnabled: true,
          });
          if (Math.abs(g.subtitleGap - rows[wi][fi]) > 1e-9)
            failures.push(`it${it} w${w} fs${fontScale} gap=${g.subtitleGap} 登记=${rows[wi][fi]}`);
        }),
      );
    expect(failures).toEqual([]);
  });

  it("全矩阵810组合 gap/shift/锚位逐格 oracle 精确，包络342格 gap>=0，残留0格（小退步三条后全矩阵 gap>=0）", () => {
    const failures: string[] = [];
    let combos = 0, envelope = 0, residual = 0, saturated = 0;
    const inEnvelope = (
      landscape: boolean, w: number, it: number, ib: number, isLive: boolean, fs: number,
    ) => {
      if (landscape) return ib <= 24; // §4.3 H>=320/ib<=24 全 fs 清零
      if (it !== 0) return false; // 竖包络以 it0 登记，it 敏感性另表
      if (isLive) return w >= 360 || fs <= 1.15;
      return w >= 430 || (w >= 412 && fs <= 1.15) || (w >= 390 && fs <= 1) || (w >= 360 && fs <= 0.85);
    };
    const check = (input: GeoIn, tag: string) => {
      combos += 1;
      const g = geo(input);
      const o = oracle(input);
      if (Math.abs(g.subtitleGap - o.subtitleGap) > 1e-9)
        failures.push(`${tag} gap=${g.subtitleGap} want=${o.subtitleGap}`);
      if (Math.abs(g.centerShiftUp - o.centerShiftUp) > 1e-9)
        failures.push(`${tag} shift=${g.centerShiftUp} want=${o.centerShiftUp}`);
      if (g.subtitleBottom !== o.subtitleBottom)
        failures.push(`${tag} subtitleBottom=${g.subtitleBottom} want=${o.subtitleBottom}`);
      if (g.bottomBar?.totalH !== o.metrics.totalH)
        failures.push(`${tag} totalH=${g.bottomBar?.totalH} want=${o.metrics.totalH}`);
      const w = input.landscape ? input.h : input.w;
      if (inEnvelope(input.landscape, w, input.insets.top, input.insets.bottom, !!input.isLive, input.fontScale || 1)) {
        envelope += 1;
        if (!(g.subtitleGap >= -1e-9)) failures.push(`${tag} 包络内 gap=${g.subtitleGap}<0`);
      }
      if (o.subtitleGap < 0) {
        residual += 1;
        // 残留不劣于登记（oracle 即登记值）且比旧基线改善至少 Δ：
        // 竖点播36/竖直播20/横点播28/横直播20，竖 ib>0 再加 ib。
        const delta = input.landscape
          ? (input.isLive ? 20 : 28)
          : (input.isLive ? 20 : 36) + Math.max(0, input.insets.bottom || 0);
        if (g.subtitleGap < o.subtitleGap - 1e-9)
          failures.push(`${tag} 残留 gap=${g.subtitleGap} 劣于登记=${o.subtitleGap}`);
        if (g.subtitleGap < oldGap(input) + delta - 1e-9)
          failures.push(`${tag} 残留 gap=${g.subtitleGap} 改善不足 Δ${delta}（旧=${oldGap(input)}）`);
      }
      if (Math.abs(o.subtitleGap - 8) <= 1e-9) saturated += 1;
    };
    for (const w of [320, 360, 390, 412, 430])
      for (const isLive of [false, true])
        for (const fontScale of [0.85, 1, 1.15, 1.3, 2])
          for (const top of [0, 24, 36])
            for (const bottom of [0, 24, 48])
              check(
                {
                  w, h: 844, landscape: false,
                  insets: { top, left: 0, right: 0, bottom },
                  isLive, controlsVisible: true, fontScale, subtitleTrackEnabled: true,
                },
                `竖w${w} live${isLive} fs${fontScale} it${top} ib${bottom}`,
              );
    for (const h of [320, 360, 390, 430])
      for (const isLive of [false, true])
        for (const fontScale of [0.85, 1, 1.15, 1.3, 2])
          for (const top of [0, 24, 36])
            for (const bottom of [0, 24, 48])
              check(
                {
                  w: Math.round((h * 16) / 9), h, landscape: true,
                  insets: { top, left: 47, right: 47, bottom },
                  isLive, controlsVisible: true, fontScale, subtitleTrackEnabled: true,
                },
                `横H${h} live${isLive} fs${fontScale} it${top} ib${bottom}`,
              );
    expect(combos).toBe(810);
    expect(envelope).toBe(342);
    expect(residual).toBe(0);
    expect(saturated).toBe(345); // B3-34 budget收紧后 gap恰8 格数
    expect(failures).toEqual([]);
  });

  it("锚距6与控件隐口径：显=barH+6（实测优先）、隐竖12/横12+ib 不变（守护隐口径）", () => {
    expect(geo(P390).subtitleBottom).toBe(66); // 60+6
    expect(geo({ ...P390, isLive: true }).subtitleBottom).toBe(46); // 40+6
    expect(geo({ ...P390, bottomBarHeight: 94 }).subtitleBottom).toBe(100); // 实测94+6
    expect(geo({ ...P390, bottomBarHeight: 0 }).subtitleBottom).toBe(66); // 回落 metrics
    expect(geo({ ...P390, controlsVisible: false }).subtitleBottom).toBe(12);
    const land: GeoIn = {
      w: 844, h: 390, landscape: true,
      insets: { top: 0, left: 47, right: 47, bottom: 21 },
      isLive: false, controlsVisible: true, fontScale: 1, subtitleTrackEnabled: true,
    };
    expect(geo(land).subtitleBottom).toBe(87); // 81+6
    expect(geo({ ...land, isLive: true }).subtitleBottom).toBe(67); // 61+6
    expect(geo({ ...land, controlsVisible: false }).subtitleBottom).toBe(33); // 12+21
  });

  it("shiftCap+extraShift：竖 baseCap clamp(zoneH/2-42-it,16,40)，extra 补 gap 到0（390/it47 shift30.3125、320大it shift56顶边0、430/fs1.3 shift39.0625）", () => {
    expect(geo({ ...P390, insets: { top: 47, left: 0, right: 0, bottom: 34 } }).centerShiftUp)
      .toBeCloseTo(30.3125, 9);
    expect(geo({
      w: 320, h: 844, landscape: false,
      insets: { top: 47, left: 0, right: 0, bottom: 34 },
      controlsVisible: true, fontScale: 1.3, subtitleTrackEnabled: true,
    }).centerShiftUp).toBe(56);
    expect(geo({ ...P390, w: 430, fontScale: 1.3 }).centerShiftUp).toBeCloseTo(39.0625, 9);
    // 无轨/控件隐 shift 恒0（守护）
    expect(geo({ ...P390, subtitleTrackEnabled: false }).centerShiftUp).toBe(0);
    expect(geo({ ...P390, controlsVisible: false }).centerShiftUp).toBe(0);
  });
});

// ================= 组件：段高构成与逐钮触摸 =================
const hitSlopOf = (node: any) => {
  const hs = node?.props?.hitSlop;
  if (typeof hs === "number") return { top: hs, bottom: hs, left: hs, right: hs };
  return { top: hs?.top ?? 0, bottom: hs?.bottom ?? 0, left: hs?.left ?? 0, right: hs?.right ?? 0 };
};
// RNTL 无布局引擎：实测栏高以渲染段高构成求和断言
// （progressRow 高 + 控制钮高 + paddingBottom），逐段对 metrics。
const barSegments = (barNode: any, scope: any, labels: Array<string | RegExp>, live: boolean) => {
  const pad = flat(barNode.props.style).paddingBottom;
  const track = live ? null : scope.getByLabelText("播放进度");
  const rowH = live ? 0 : flat(track.parent?.props?.style).height;
  const trackH = live ? 0 : flat(track.props.style).height;
  const buttons = labels.map((label) => scope.getByLabelText(label));
  const btnHeights = buttons.map((b: any) => flat(b.props.style).height);
  const timeTexts = walkAll({ container: barNode }).filter((n) => {
    const s = flat(n.props?.style);
    return s.fontSize === 13 && s.minWidth === 40;
  });
  // 小退步三条：progressRow 高44+上下负margin-12，流高20；
  // total 为视觉栏高（垫层12 不计，布局高=total+12 点播）
  const rowS = live ? {} : flat(track.parent?.props?.style);
  const rowFlow = live ? 0 : (rowH ?? NaN) + (rowS.marginTop ?? 0) + (rowS.marginBottom ?? 0);
  return {
    pad, rowH, trackH, buttons, btnHeights, timeTexts,
    total: (pad ?? NaN) + rowFlow + Math.max(...btnHeights),
  };
};
const expectButtonsTouch44 = (buttons: any[], labels: Array<string | RegExp>) => {
  const failures: string[] = [];
  buttons.forEach((btn, i) => {
    const h = flat(btn.props.style).height;
    const hs = hitSlopOf(btn);
    if (h !== 36) failures.push(`钮${String(labels[i])} 视觉高=${h} want=36`);
    if (hs.top !== 4 || hs.bottom !== 4)
      failures.push(`钮${String(labels[i])} hitSlop上/下=${hs.top}/${hs.bottom} want=4/4`);
    if ((h ?? 0) + hs.top + hs.bottom < 44)
      failures.push(`钮${String(labels[i])} 触摸高=${(h ?? 0) + hs.top + hs.bottom}<44`);
  });
  expect(failures).toEqual([]);
};
// 骨架可点钮（资源/全屏·退出全屏/适应填充）：先锚定确为可点
// （防回调未接时断言真空），再逐钮视觉36+hitSlop4/4=触摸44。
const expectClickableTouch44 = (scope: any, labels: Array<string | RegExp>) => {
  const buttons = labels.map((label) => scope.getByLabelText(label));
  buttons.forEach((btn: any) => {
    const disabled = btn.props.disabled ?? btn.props.accessibilityState?.disabled;
    expect(disabled).toBeFalsy();
  });
  expectButtonsTouch44(buttons, labels);
};
// 第二批底栏五项：选集/资源/倍速/字幕/全屏（直播 Player/骨架
// 五项恒定同构，选集/资源 disabled 置灰不隐藏，整改轮1已补齐）
const VOD_LABELS = ["选集", "资源", "倍速", "字幕", "全屏"];
const LIVE_LABELS = ["选集", "资源", "倍速", "字幕", "全屏"];
const LIVE_SKELETON_LABELS = ["选集", "资源", "倍速", "字幕", "全屏"];
const LAND_LABELS: Array<string | RegExp> = ["选集", "资源", "倍速", "字幕", "退出全屏"];
const bottomOf = (node: any): number => {
  const b = flat(node?.props?.style).bottom;
  if (typeof b === "number") return b;
  if (b && typeof b.__getValue === "function") return b.__getValue();
  return NaN;
};

describe("A1 Player 组件：实测栏高=metrics、逐钮 hitSlop 触摸44", () => {
  it("竖点播390/ib34：段高20+36+4=60=metrics、5钮逐钮36+hitSlop4/4=44、字幕锚66、中心上移38.3125", async () => {
    Object.assign(mockInsets, { top: 0, left: 0, bottom: 34, right: 0 });
    const utils = await renderPlayer();
    await showCue();
    const bar = utils.getByTestId("player-bottom-bar");
    const seg = barSegments(bar, within(bar), VOD_LABELS, false);
    const metrics = bottomBarMetrics({
      landscape: false, isLive: false,
      insets: { top: 0, left: 0, right: 0, bottom: 34 },
    });
    expect(seg.rowH).toBe(44); // 行界44=视觉20+hitSlop上下12
    expect(seg.trackH).toBe(20);
    expect(seg.pad).toBe(metrics.bottomPad);
    expect(seg.total).toBe(metrics.totalH);
    expect(seg.total).toBe(60);
    expectButtonsTouch44(seg.buttons, VOD_LABELS);
    expect(bottomOf(utils.getByTestId("player-subtitle-overlay"))).toBe(66);
    expect(shiftUpOf(utils.getByLabelText("暂停"))).toBeCloseTo(38.3125, 9);
  });

  it("竖直播390：无进度行、段高36+4=40=metrics、5钮逐钮触摸44、字幕锚46、中心上移18.3125", async () => {
    const utils = await renderPlayer({ live: true });
    await showCue();
    const bar = utils.getByTestId("player-bottom-bar");
    expect(within(bar).queryByLabelText("播放进度")).toBeNull();
    const seg = barSegments(bar, within(bar), LIVE_LABELS, true);
    expect(seg.pad).toBe(4);
    expect(seg.total).toBe(40);
    expectButtonsTouch44(seg.buttons, LIVE_LABELS);
    expect(bottomOf(utils.getByTestId("player-subtitle-overlay"))).toBe(46);
    expect(shiftUpOf(utils.getByLabelText("暂停"))).toBeCloseTo(18.3125, 9);
  });

  it("横点播844x390/ib21：段高20+36+25=81=metrics、5钮逐钮触摸44、字幕锚87、中心不上移", async () => {
    setWindow(844, 390);
    Object.assign(mockInsets, { top: 0, left: 47, right: 47, bottom: 21 });
    const utils = await renderPlayer();
    await fireEvent.press(utils.getByLabelText("全屏"));
    await flush();
    await showCue();
    const bar = utils.getByTestId("player-bottom-bar");
    const seg = barSegments(bar, within(bar), LAND_LABELS, false);
    expect(seg.rowH).toBe(44);
    expect(seg.trackH).toBe(20);
    expect(seg.pad).toBe(25);
    expect(seg.total).toBe(81);
    expectButtonsTouch44(seg.buttons, LAND_LABELS);
    expect(bottomOf(utils.getByTestId("player-subtitle-overlay"))).toBe(87);
    expect(shiftUpOf(utils.getByLabelText("暂停"))).toBe(0);
  });

  it("竖窄屏320紧凑档：5钮视觉高36+hitSlop4/4触摸44不因紧凑档缩水、段高60", async () => {
    setWindow(320, 844);
    const utils = await renderPlayer();
    await showCue();
    const bar = utils.getByTestId("player-bottom-bar");
    const seg = barSegments(bar, within(bar), VOD_LABELS, false);
    expect(seg.total).toBe(60);
    expectButtonsTouch44(seg.buttons, VOD_LABELS);
  });

  it("fs1.3 时间字不撑高：timeText lineHeight15+maxFontSizeMultiplier1.3、progressRow流高恒20、段高60", async () => {
    setWindow(390, 844, 1.3);
    const utils = await renderPlayer();
    await showCue();
    const bar = utils.getByTestId("player-bottom-bar");
    const seg = barSegments(bar, within(bar), VOD_LABELS, false);
    expect(seg.rowH).toBe(44);
    expect(seg.total).toBe(60);
    expect(seg.timeTexts.length).toBeGreaterThanOrEqual(2);
    for (const t of seg.timeTexts) {
      expect(flat(t.props.style).lineHeight).toBe(15);
      expect(t.props.maxFontSizeMultiplier).toBe(1.3);
    }
  });

  it("实测栏高回注：onLayout 注入布局高72（扣垫层12）字幕锚66，注入106 锚100", async () => {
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
});

describe("A1 骨架同构：骨架栏高=Player 栏高=metrics", () => {
  const skeletonSegments = (utils: any, labels: Array<string | RegExp>, live: boolean) => {
    const controls = utils.getByTestId("player-skeleton-controls");
    return { controls, seg: barSegments(controls, within(controls), labels, live) };
  };

  it("竖点播/ib34 骨架：段高20+36+4=60、钮高36、可点钮资源/全屏hitSlop触摸44、中央区下预留60，与 Player 同高", async () => {
    Object.assign(mockInsets, { top: 0, left: 0, bottom: 34, right: 0 });
    const sk = await renderSkeleton();
    const { controls, seg } = skeletonSegments(sk, VOD_LABELS, false);
    expectClickableTouch44(within(controls), ["资源", "全屏"]);
    expect(seg.rowH).toBe(44);
    expect(seg.trackH).toBe(20);
    expect(seg.pad).toBe(4);
    expect(seg.btnHeights).toEqual(VOD_LABELS.map(() => 36));
    expect(seg.total).toBe(60);
    expect(flat(sk.getByTestId("player-skeleton-actions").props.style).bottom).toBe(60);
    await act(async () => { cleanup(); });
    const utils = await renderPlayer();
    await showCue();
    const bar = utils.getByTestId("player-bottom-bar");
    expect(barSegments(bar, within(bar), VOD_LABELS, false).total).toBe(seg.total);
  });

  it("竖直播骨架：无进度行、五项同构资源在场置灰、段高36+4=40、可点钮全屏hitSlop触摸44、中央区下预留40", async () => {
    const sk = await renderSkeleton({ live: true });
    const { controls, seg } = skeletonSegments(sk, LIVE_SKELETON_LABELS, true);
    expectClickableTouch44(within(controls), ["全屏"]);
    // 直播资源钮在场置灰不隐藏（同 Player），防五项缺位交接跳动
    const liveSources = within(controls).getByLabelText("资源");
    expect(liveSources.props.accessibilityState?.disabled).toBe(true);
    expect(seg.pad).toBe(4);
    expect(seg.btnHeights).toEqual(LIVE_SKELETON_LABELS.map(() => 36));
    expect(seg.total).toBe(40);
    expect(flat(sk.getByTestId("player-skeleton-actions").props.style).bottom).toBe(40);
  });

  it("横点播844x390/ib21 骨架：段高20+36+25=81、5钮高36、可点钮资源/退出全屏hitSlop触摸44、中央区下预留81", async () => {
    setWindow(844, 390);
    Object.assign(mockInsets, { top: 0, left: 47, right: 47, bottom: 21 });
    const sk = await renderSkeleton();
    const { controls, seg } = skeletonSegments(sk, LAND_LABELS.map((l) =>
      l === "退出全屏" ? "退出全屏" : l), false);
    expectClickableTouch44(within(controls), ["资源", "退出全屏"]);
    expect(seg.rowH).toBe(44);
    expect(seg.trackH).toBe(20);
    expect(seg.pad).toBe(25);
    expect(seg.btnHeights).toEqual(LAND_LABELS.map(() => 36));
    expect(seg.total).toBe(81);
    expect(flat(sk.getByTestId("player-skeleton-actions").props.style).bottom).toBe(81);
  });

  it("紧凑档横屏窄窗380x320：骨架/Player 同走紧凑档逐钮同几何（宽/min宽/高/衬/字号+容器左右衬），交接不跳不溢出", async () => {
    // Player 紧凑档判定 width<387（无横屏豁免）；骨架若横屏不走
    // 紧凑档，9 钮非紧凑合计约392>380 必溢出且与 Player 逐钮错位。
    setWindow(380, 320);
    Object.assign(mockInsets, { top: 0, left: 0, bottom: 0, right: 0 });
    const geometryOf = (barNode: any, scope: any) => {
      const barS = flat(barNode.props.style);
      const buttons: Record<string, any> = {};
      for (const label of LAND_LABELS) {
        const btn = scope.getByLabelText(label);
        const s = flat(btn.props.style);
        const textNode = walkAll({ container: btn }).find(
          (n) => typeof flat(n.props?.style).fontSize === "number",
        );
        buttons[String(label)] = {
          width: s.width ?? null,
          minWidth: s.minWidth ?? null,
          height: s.height ?? null,
          paddingHorizontal: s.paddingHorizontal ?? null,
          fontSize: textNode ? flat(textNode.props.style).fontSize : null,
        };
      }
      return {
        paddingLeft: barS.paddingLeft ?? null,
        paddingRight: barS.paddingRight ?? null,
        buttons,
      };
    };
    const sk = await renderSkeleton();
    const skControls = sk.getByTestId("player-skeleton-controls");
    const skGeo = geometryOf(skControls, within(skControls));
    await act(async () => { cleanup(); });
    const utils = await renderPlayer();
    await fireEvent.press(utils.getByLabelText("全屏"));
    await flush();
    const bar = utils.getByTestId("player-bottom-bar");
    const playerGeo = geometryOf(bar, within(bar));
    // 一致性：骨架图标钮/Player 文字钮形态不同，逐钮有效宽
    // （width ?? minWidth）与高须一致，交接不横跳；容器衬一致。
    expect(skGeo.paddingLeft).toBe(playerGeo.paddingLeft);
    expect(skGeo.paddingRight).toBe(playerGeo.paddingRight);
    for (const label of LAND_LABELS) {
      const a = skGeo.buttons[String(label)], b = playerGeo.buttons[String(label)];
      expect(a.width ?? a.minWidth).toBe(b.width ?? b.minWidth);
      expect(a.height).toBe(b.height);
    }
    // 紧凑档锚点：防两侧同退非紧凑档（380 窄窗必溢出）假绿。
    // 新口径容器衬 = inset + 12（本例 inset 左右均为 0）；骨架须与
    // Player 同几何，骨架仍为 6 即实现不一致，不得改断言迁就。
    for (const geo of [skGeo, playerGeo]) {
      expect(geo.paddingLeft).toBe(12);
      expect(geo.paddingRight).toBe(12);
      expect(geo.buttons["退出全屏"].width).toBe(40);
      for (const label of ["选集", "资源", "倍速", "字幕"]) {
        expect(geo.buttons[label].width ?? geo.buttons[label].minWidth).toBe(36);
      }
      for (const label of LAND_LABELS)
        expect(geo.buttons[String(label)].height).toBe(36);
    }
    // Player 文字钮紧凑锚点：min36+衬1+字12（骨架选集/资源为图标钮）
    for (const label of ["选集", "资源", "倍速", "字幕"]) {
      expect(playerGeo.buttons[label].minWidth).toBe(36);
      expect(playerGeo.buttons[label].paddingHorizontal).toBe(1);
      expect(playerGeo.buttons[label].fontSize).toBe(12);
    }
    for (const label of ["倍速", "字幕"]) {
      expect(skGeo.buttons[label].minWidth).toBe(36);
      expect(skGeo.buttons[label].paddingHorizontal).toBe(1);
      expect(skGeo.buttons[label].fontSize).toBe(12);
    }
  });

  it("骨架时间字同 Player：lineHeight15+maxFontSizeMultiplier1.3 不撑高（fs1.3）", async () => {
    setWindow(390, 844, 1.3);
    const sk = await renderSkeleton();
    const { seg } = skeletonSegments(sk, VOD_LABELS, false);
    expect(seg.rowH).toBe(44);
    expect(seg.total).toBe(60);
    expect(seg.timeTexts.length).toBeGreaterThanOrEqual(2);
    for (const t of seg.timeTexts) {
      expect(flat(t.props.style).lineHeight).toBe(15);
      expect(t.props.maxFontSizeMultiplier).toBe(1.3);
    }
  });
});

// ================= 审查残留：底栏非交互节点截获触摸 =================
// progressRow/timeText/ctlSpacer 为纯布局/展示节点，默认
// pointerEvents=auto 会截获本应穿透到底层手势区的点按（底栏容器
// 与 controls 行已 box-none，行内空白/时间字/弹性间隔仍吞触摸）；
// track 三子 View（buffered/played/thumb）同理，thumb 截获时
// locationX 以 thumb 为原点而非 track，seek 落点偏移。
// 契约：progressRow=box-none（自身不吞、子 track 仍可触），
// timeText/ctlSpacer/trackBuffered/trackPlayed/trackThumb=none；
// 骨架同构（ctrlTime/ctrlSpacer/progressRail/progressFill/
// progressThumb 对应同值）。pointerEvents 写 prop 或 style 均算
// 生效（取有效值断言），缺失即默认 auto 判红。
describe("审查残留 pointerEvents：progressRow box-none、展示/间隔/track 子层 none、骨架同构", () => {
  const peOf = (node: any) =>
    node?.props?.pointerEvents ?? flat(node?.props?.style).pointerEvents;
  const checkPe = (
    failures: string[], tag: string, nodes: any[], want: string, wantCount: number,
  ) => {
    if (nodes.length !== wantCount) {
      failures.push(`${tag} 节点数=${nodes.length} want=${wantCount}（锚定失效，防真空）`);
      return;
    }
    nodes.forEach((n, i) => {
      const pe = peOf(n);
      if (pe !== want)
        failures.push(
          `${tag}${wantCount > 1 ? `[${i}]` : ""} pointerEvents=${pe ?? "auto(默认)"} want=${want}`,
        );
    });
  };
  // 底栏内唯一纯弹性间隔：flex1、无宽高、无子节点（track 同 flex1
  // 但高20 排除）；父行须为横向 controls 行，防误锚其它 flex1。
  const spacerOf = (barNode: any) =>
    walkAll({ container: barNode }).filter((n) => {
      const s = flat(n.props?.style);
      return (
        s.flex === 1 && s.height === undefined && s.width === undefined &&
        (n.children || []).length === 0 &&
        flat(n.parent?.props?.style).flexDirection === "row"
      );
    });
  const timeTextsOf = (row: any) =>
    walkAll({ container: row }).filter((n) => {
      const s = flat(n.props?.style);
      return s.fontSize === 13 && s.minWidth === 40 && s.lineHeight === 15;
    });
  const progressParts = (_barNode: any, scope: any) => {
    const track = scope.getByLabelText("播放进度");
    const row = track.parent;
    const rowS = flat(row?.props?.style);
    // 身份锚：progressRow 高44+上下负 margin-12，锚错节点先红
    expect([rowS.height, rowS.marginTop, rowS.marginBottom]).toEqual([44, -12, -12]);
    const kids = (track.children || []).filter((c: any) => c && typeof c === "object");
    const byStyle = (pred: (s: any) => boolean) =>
      kids.filter((c: any) => pred(flat(c.props?.style)));
    return { track, row, kids, byStyle };
  };

  it("Player 竖点播：progressRow=box-none、timeText×2/ctlSpacer/trackBuffered/trackPlayed/trackThumb=none", async () => {
    const utils = await renderPlayer();
    await showCue();
    const bar = utils.getByTestId("player-bottom-bar");
    const { row, kids, byStyle } = progressParts(bar, within(bar));
    expect(kids.length).toBe(3);
    const failures: string[] = [];
    checkPe(failures, "Player progressRow", [row], "box-none", 1);
    checkPe(failures, "Player timeText", timeTextsOf(row), "none", 2);
    checkPe(failures, "Player ctlSpacer", spacerOf(bar), "none", 1);
    checkPe(failures, "Player trackBuffered",
      byStyle((s) => s.position === "absolute" && s.height === 4 &&
        s.backgroundColor === "rgba(255,255,255,0.35)"), "none", 1); // mediaTrack token
    checkPe(failures, "Player trackPlayed",
      byStyle((s) => s.position === "absolute" && s.height === 4 &&
        s.backgroundColor !== "rgba(255,255,255,0.35)"), "none", 1);
    checkPe(failures, "Player trackThumb",
      byStyle((s) => s.position === "absolute" && s.width === 14 &&
        s.height === 14 && s.marginLeft === -7), "none", 1);
    expect(failures).toEqual([]);
  });

  it("骨架竖点播同构：progressRow=box-none、ctrlTime×2/ctrlSpacer/progressRail/progressFill/progressThumb=none", async () => {
    const sk = await renderSkeleton();
    const controls = sk.getByTestId("player-skeleton-controls");
    const { row, kids, byStyle } = progressParts(controls, within(controls));
    expect(kids.length).toBe(3);
    const failures: string[] = [];
    checkPe(failures, "骨架 progressRow", [row], "box-none", 1);
    checkPe(failures, "骨架 ctrlTime", timeTextsOf(row), "none", 2);
    checkPe(failures, "骨架 ctrlSpacer", spacerOf(controls), "none", 1);
    checkPe(failures, "骨架 progressRail",
      byStyle((s) => s.position === "absolute" && s.height === 4 && s.right === 0),
      "none", 1);
    checkPe(failures, "骨架 progressFill",
      byStyle((s) => s.position !== "absolute" && s.height === 4), "none", 1);
    checkPe(failures, "骨架 progressThumb",
      byStyle((s) => s.position === "absolute" && s.width === 14 &&
        s.height === 14 && s.marginLeft === -7), "none", 1);
    expect(failures).toEqual([]);
  });

  it("直播无进度行（守护）：Player/骨架均无 track，ctlSpacer/ctrlSpacer 仍=none", async () => {
    const utils = await renderPlayer({ live: true });
    await showCue();
    const bar = utils.getByTestId("player-bottom-bar");
    expect(within(bar).queryByLabelText("播放进度")).toBeNull();
    const failures: string[] = [];
    checkPe(failures, "Player直播 ctlSpacer", spacerOf(bar), "none", 1);
    await act(async () => { cleanup(); });
    const sk = await renderSkeleton({ live: true });
    const controls = sk.getByTestId("player-skeleton-controls");
    expect(within(controls).queryByLabelText("播放进度")).toBeNull();
    checkPe(failures, "骨架直播 ctrlSpacer", spacerOf(controls), "none", 1);
    expect(failures).toEqual([]);
  });
});
