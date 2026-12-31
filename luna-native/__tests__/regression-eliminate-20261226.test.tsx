// QA 用例（2026-12-26 消除两退步，架构师方案，QA 先行修前红）。
// 退步1：字幕双行压中心三钮——旧写死竖屏上移16/横屏0 不够。
// 退步2：HUD pill 顶边贴/进顶栏——旧公式缺 -8 间距。
//
// 接口约定（Developer 按此实现，QA 定版）：
//  - playerGeometry 入参新增 fontScale?: number、
//    subtitleTrackEnabled?: boolean（缺省 false，骨架等旧调用方
//    不传时 centerShiftUp=0，向后兼容）；topbarH 沿用既有可选
//    入参，缺省横屏46/竖屏 6+insets.top+44。
//  - playerGeometry 返回新增 centerShiftUp、subtitleMaxWidth、
//    subtitleBudgetH、subtitleGap、hudShiftUp（HUD 不另抽
//    hudShiftUpFor，几何单一事实源全在 playerGeometry）。
//  - 公式（架构师定版，clamp(v,lo,hi)）：
//    zoneH=landscape?h:w*9/16；barH=bottomBarHeight>0 实测优先
//    否则 bottomBarMetrics.totalH；subtitleBottom 现行不变
//    （控件显 barH+6、隐横 12+insets.bottom/竖12；锚距/半高/
//    metrics 已按底栏瘦身 A1 同步：progress20/controls36/
//    bottomPad 竖4横4+ib、半高34，见 bottom-slim 套件）；
//    s=clamp(valid fontScale?fontScale:1,0.85,1.3)（valid=
//    有限且>0，异常回落1）；subtitleBudgetH=2*ceil(18*s)+4（B3-34 行高18）；
//    subtitleMaxWidth=max(0,min(w-32-insets.left-insets.right,720))
//    （审查Low：极窄屏+大inset下限0，不得为负）；
//    centerHalf=34；
//    neededShift=subtitleBottom+subtitleBudgetH+8-(zoneH/2-34)；
//    shiftCap=landscape?40:clamp(zoneH/2-42-insets.top,16,40)；
//    centerShiftUp=(controlsVisible&&subtitleTrackEnabled)
//      ?clamp(neededShift,0,shiftCap):0；
//    subtitleGap=(zoneH/2-34+centerShiftUp)
//      -(subtitleBottom+subtitleBudgetH)；
//    hudShiftUp=min(66,zoneH/2-topbarH-8-(7+11*hudFs))，
//    hudFs=valid fontScale?fontScale:1（valid=有限且>0，与字幕
//    路径一致，审查Low：负值回落1；正值不钳制；封顶时 pill 顶边
//    =topbarH+8；横屏常态66不变）。
//  - Player 消费：中心钮用 geo.centerShiftUp（删写死16 与横屏
//    blanket 0）、三处 HUD（手势/拖进度/双击）同用
//    geo.hudShiftUp 派生 padding、字幕 Text 样式 fontSize13
//    不变/lineHeight20/paddingVertical2/maxWidth=
//    geo.subtitleMaxWidth；Player 调用 playerGeometry 须传
//    fontScale 与 subtitleTrackEnabled。
//  - 达标口径：neededShift<=shiftCap 的组合 subtitleGap>=8；
//    竖屏点播等 neededShift>shiftCap 的组合物理上达不到 8，
//    残留 gap=8-(neededShift-shiftCap) 精确登记、防变大
//    （矩阵逐组合公式精确 + 代表组合硬编码登记值双锁）。
// 小退步三条（2026-12-26 scheme.md §1-§3）同步后口径：compact
// 档字幕12/16、budget 按档位行高、extraShift 只补负 gap 到0
// （中心顶边守卫竖0/横 topbarH+8），残留 gap 口径由「精确登记
// 负值」更新为「补到>=0」；纯函数 oracle 与组件硬编码均已同步。
// CR-20261228 再同步：320 档 tiny 11/14（gap0->4）、转圈64/0、
// compact 门槛 w<=320 降 fs>1.05（M1，非320档不变）。
// 只改测试不改业务代码。守护型（修前应绿）用例名带「守护」。
import { act, cleanup, fireEvent, render, within } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { Dimensions, StyleSheet } from "react-native";
import * as SafeArea from "react-native-safe-area-context";

declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");
import {
  PlayerPage,
  __setBufferSwitchMsForTest,
  __setFirstFrameSwitchMsForTest,
  __setSlowBufferMsForTest,
} from "../src/Player";
import { playerGeometry } from "../src/landscapeLayout";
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
// 垂直上移量（正=上移）：translateY / 居中容器 padding 差 /
// marginTop / absolute top-bottom 不对称四种等效实现全认，
// 不绑实现字段名（沿用 subtitle-bar 套件口径）。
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
const DEFAULT_VTT =
  "WEBVTT\n\n00:00.000 --> 00:10.000\n字幕标记文本\n\n00:10.000 --> 00:20.000\n第二条字幕\n";
let vttText = DEFAULT_VTT;

type Opts = { live?: boolean; subtitlesOn?: boolean; subtitleUrl?: string };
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

// ================= 纯函数 oracle（架构师公式转写）=================
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
type GeoIn = {
  w: number; h: number; landscape: boolean;
  insets: { top: number; left: number; right: number; bottom: number };
  isLive?: boolean; bottomBarHeight?: number; topbarH?: number;
  controlsVisible?: boolean; fontScale?: number; subtitleTrackEnabled?: boolean;
};
const oracle = (input: GeoIn) => {
  const { w, h, landscape, insets } = input;
  const zoneH = landscape ? h : (w * 9) / 16;
  // A1 metrics 独立转写（不调用被测 bottomBarMetrics，防 oracle 跟随旧值）
  const metrics = {
    progressH: input.isLive ? 0 : 20, controlsH: 36,
    bottomPad: 4 + (landscape ? Math.max(0, insets.bottom || 0) : 0),
  };
  const barH = (input.bottomBarHeight || 0) > 0
    ? (input.bottomBarHeight as number)
    : metrics.progressH + metrics.controlsH + metrics.bottomPad;
  const controlsVisible = input.controlsVisible !== false;
  const subtitleBottom = controlsVisible ? barH + 6 : landscape ? 12 + insets.bottom : 12;
  const fs = input.fontScale;
  const fsEff = typeof fs === "number" && Number.isFinite(fs) && fs > 0 ? fs : 1;
  const s = clamp(fsEff, 0.85, 1.3);
  const budgetNormal = 2 * Math.ceil(18 * s) + 4; // B3-34
  const subtitleMaxWidth = Math.max(0, Math.min(w - 32 - insets.left - insets.right, 720));
  const shiftCap = landscape ? 40 : clamp(zoneH / 2 - 42 - insets.top, 16, 40);
  // 小退步三条同步：compact 档位（metrics 预测）+extraShift 补 gap 到0；
  // CR-20261228：w<=320 compact 门槛 fs>1.05（审查 M1），321-390
  // 仍 fs>=1.15 不放宽；tiny 随 compact（仅竖 w<=320）11/14，
  // shift 按旧 compact/normal budget 派生，tiny 节省量转 gap 余量。
  const predAnchor = metrics.progressH + metrics.controlsH + metrics.bottomPad + 6;
  const gapNormalBase = zoneH / 2 - 34
    + clamp(predAnchor + budgetNormal + 8 - (zoneH / 2 - 34), 0, shiftCap)
    - (predAnchor + budgetNormal);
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
  const topbarForGuard = input.topbarH ?? (landscape ? 46 : 6 + insets.top + 44);
  const headroom = Math.max(0, zoneH / 2 - 34 - baseShift - (landscape ? topbarForGuard + 8 : 0));
  const centerExtraShiftUp = gated ? clamp(-gapBase, 0, headroom) : 0;
  const centerShiftUp = baseShift + centerExtraShiftUp;
  const subtitleGap = gapBase + centerExtraShiftUp + (shiftBudgetH - subtitleBudgetH);
  const topbarH = input.topbarH ?? (landscape ? 46 : 6 + insets.top + 44);
  const hudFs = typeof fs === "number" && Number.isFinite(fs) && fs > 0 ? fs : 1;
  const hudShiftUp = Math.min(66, zoneH / 2 - topbarH - 8 - (7 + 11 * hudFs));
  return {
    zoneH, barH, subtitleBottom, subtitleBudgetH, subtitleMaxWidth,
    neededShift, shiftCap, centerShiftUp, subtitleGap, topbarH, hudShiftUp,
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
  close(g.subtitleMaxWidth, o.subtitleMaxWidth, `${tag} subtitleMaxWidth`, failures);
  close(g.subtitleBudgetH, o.subtitleBudgetH, `${tag} subtitleBudgetH`, failures);
  close(g.subtitleGap, o.subtitleGap, `${tag} subtitleGap`, failures);
  close(g.hudShiftUp, o.hudShiftUp, `${tag} hudShiftUp`, failures);
  return { g, o };
};
const P390: GeoIn = {
  w: 390, h: 844, landscape: false,
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
  isLive: false, controlsVisible: true, fontScale: 1, subtitleTrackEnabled: true,
};

describe("退步1纯函数：playerGeometry 中心上移/字幕预算/间隙公式", () => {
  it("代表组合硬编码登记值：竖点播残留/竖直播达标/横屏达标与残留，gap 不得比登记更小", () => {
    // [input, centerShiftUp, subtitleGap, subtitleBudgetH, subtitleMaxWidth]
    const cases: Array<[GeoIn, number, number, number, number]> = [
      // 竖点播 390 常态（B3-34 budget40）：needed38.3125<=cap40，gap恰8
      [P390, 38.3125, 8, 40, 358],
      // 竖点播大 inset（top47/bottom34）：baseCap20.6875+extra9.625，
      // gap 补到0（小退步三条；竖 ib 不入 barH，bar 恒60）
      [{ ...P390, insets: { top: 47, left: 0, right: 0, bottom: 34 } }, 30.3125, 0, 40, 358],
      // 竖点播窄屏大字体大 inset 最差：320/top47/bottom34/fs1.3
      // tiny budget42，shift56 顶边恰0、gap=4（CR-20261228）
      [{
        w: 320, h: 844, landscape: false,
        insets: { top: 47, left: 0, right: 0, bottom: 34 },
        controlsVisible: true, fontScale: 1.3, subtitleTrackEnabled: true,
      }, 56, 4, 42, 288],
      // 竖直播 390 fs0.85 达标：needed14.3125<=cap40，gap 恰 8
      [{ ...P390, isLive: true, fontScale: 0.85 }, 14.3125, 8, 36, 358],
      // 竖直播 430 fs0.85 达标：shift3.0625，gap 恰 8
      [{ ...P390, w: 430, isLive: true, fontScale: 0.85 }, 3.0625, 8, 36, 398],
      // 竖直播 430 fs1.3 达标：needed19.0625，gap 恰 8
      [{ ...P390, w: 430, isLive: true, fontScale: 1.3 }, 19.0625, 8, 52, 398],
      // 横屏常态 844x390/bottom21 达标：不需上移 shift0，gap34
      [{
        w: 844, h: 390, landscape: true,
        insets: { top: 0, left: 47, right: 47, bottom: 21 },
        controlsVisible: true, fontScale: 1, subtitleTrackEnabled: true,
      }, 0, 34, 40, 718],
      // 横屏无 inset 844x390 不需上移：shift0，gap55
      [{
        w: 844, h: 390, landscape: true,
        insets: { top: 0, left: 0, right: 0, bottom: 0 },
        controlsVisible: true, fontScale: 1, subtitleTrackEnabled: true,
      }, 0, 55, 40, 720],
      // 横屏矮区 h320/bottom21 点播 fs1/fs1.3 均达标 gap 恰 8
      [{
        w: 568, h: 320, landscape: true,
        insets: { top: 0, left: 47, right: 47, bottom: 21 },
        controlsVisible: true, fontScale: 1, subtitleTrackEnabled: true,
      }, 9, 8, 40, 442],
      [{
        w: 568, h: 320, landscape: true,
        insets: { top: 0, left: 47, right: 47, bottom: 21 },
        controlsVisible: true, fontScale: 1.3, subtitleTrackEnabled: true,
      }, 21, 8, 52, 442],
    ];
    for (const [input, shift, gap, budget, maxW] of cases) {
      const g = geo(input);
      expect(g.centerShiftUp).toBeCloseTo(shift, 9);
      expect(g.subtitleGap).toBeCloseTo(gap, 9);
      expect(g.subtitleGap).toBeGreaterThanOrEqual(gap - 1e-9); // 残留防变大
      expect(g.subtitleBudgetH).toBe(budget);
      expect(g.subtitleMaxWidth).toBe(maxW);
    }
  });

  it("竖屏矩阵192组合公式精确：达标92组合gap>=8、残留100组合靠extraShift补到gap>=0（B3-34 budget收紧）", () => {
    const failures: string[] = [];
    let combos = 0, ok = 0, residual = 0;
    for (const w of [320, 360, 390, 430])
      for (const top of [0, 24, 36, 47])
        for (const bottom of [0, 34])
          for (const isLive of [false, true])
            for (const fontScale of [0.85, 1, 1.3]) {
              combos += 1;
              const input: GeoIn = {
                w, h: 844, landscape: false,
                insets: { top, left: 0, right: 0, bottom },
                isLive, controlsVisible: true, fontScale, subtitleTrackEnabled: true,
              };
              const tag = `w${w} top${top} bot${bottom} live${isLive} fs${fontScale}`;
              const { g, o } = checkGeo(input, tag, failures);
              if (o.neededShift <= o.shiftCap) {
                ok += 1;
                if (!(g.subtitleGap >= 8 - 1e-9)) failures.push(`${tag} 达标组合 gap=${g.subtitleGap}<8`);
              } else {
                residual += 1;
                // 小退步三条：extraShift 补负 gap 到0，中心顶边>=0
                if (!(g.subtitleGap >= -1e-9))
                  failures.push(`${tag} 残留 gap=${g.subtitleGap}<0 未补齐`);
                if (o.zoneH / 2 - 34 - g.centerShiftUp < -1e-9)
                  failures.push(`${tag} 中心顶边越0裁切`);
              }
            }
    expect(combos).toBe(192);
    expect(ok).toBe(92);
    expect(residual).toBe(100);
    expect(failures).toEqual([]);
  });

  it("横屏矩阵48组合公式精确：达标48组合gap>=8、残留0组合", () => {
    const failures: string[] = [];
    let combos = 0, ok = 0, residual = 0;
    for (const h of [320, 360, 390, 430])
      for (const bottom of [0, 21])
        for (const isLive of [false, true])
          for (const fontScale of [0.85, 1, 1.3]) {
            combos += 1;
            const input: GeoIn = {
              w: Math.round((h * 16) / 9), h, landscape: true,
              insets: { top: 0, left: 47, right: 47, bottom },
              isLive, controlsVisible: true, fontScale, subtitleTrackEnabled: true,
            };
            const tag = `H${h} bot${bottom} live${isLive} fs${fontScale}`;
            const { g, o } = checkGeo(input, tag, failures);
            if (o.neededShift <= o.shiftCap) {
              ok += 1;
              if (!(g.subtitleGap >= 8 - 1e-9)) failures.push(`${tag} 达标组合 gap=${g.subtitleGap}<8`);
            } else {
              residual += 1;
              if (g.subtitleGap < 8 - (o.neededShift - o.shiftCap) - 1e-9)
                failures.push(`${tag} 残留 gap=${g.subtitleGap} 比登记更小`);
            }
          }
    expect(combos).toBe(48);
    expect(ok).toBe(48);
    expect(residual).toBe(0);
    expect(failures).toEqual([]);
  });

  it("无轨/轨关/控件隐/锁屏口径：centerShiftUp恒0，预算与maxWidth照常返回，gap按shift0计", () => {
    const failures: string[] = [];
    const variants: Array<[string, GeoIn]> = [
      ["竖无轨", { ...P390, subtitleTrackEnabled: false }],
      ["竖轨缺省", { ...P390, subtitleTrackEnabled: undefined }],
      ["竖控件隐", { ...P390, controlsVisible: false }],
      ["竖控件隐+无轨", { ...P390, controlsVisible: false, subtitleTrackEnabled: false }],
      ["竖直播无轨", { ...P390, isLive: true, subtitleTrackEnabled: false }],
      ["竖直播控件隐", { ...P390, isLive: true, controlsVisible: false }],
      ["横无轨", {
        w: 844, h: 390, landscape: true,
        insets: { top: 0, left: 47, right: 47, bottom: 21 },
        controlsVisible: true, fontScale: 1.3, subtitleTrackEnabled: false,
      }],
      ["横控件隐", {
        w: 844, h: 390, landscape: true,
        insets: { top: 0, left: 47, right: 47, bottom: 21 },
        controlsVisible: false, fontScale: 1.3, subtitleTrackEnabled: true,
      }],
    ];
    for (const [tag, input] of variants) {
      const { g } = checkGeo(input, tag, failures);
      if (g.centerShiftUp !== 0) failures.push(`${tag} shift=${g.centerShiftUp} want=0`);
    }
    expect(failures).toEqual([]);
    // 控件缺省视为显（既有口径 controlsVisible!==false）
    expect(geo({ ...P390, controlsVisible: undefined }).centerShiftUp).toBeCloseTo(38.3125, 9);
  });

  it("fontScale钳制与异常回落（390点播）：0.5->36/0.85->36/1->40/1.01->42/1.3->46紧凑档/2->46，0/负/NaN/Inf/缺省->40", () => {
    const budgetOf = (fontScale: any) => geo({ ...P390, fontScale }).subtitleBudgetH;
    expect(budgetOf(0.5)).toBe(36);
    expect(budgetOf(0.85)).toBe(36);
    expect(budgetOf(1)).toBe(40);
    expect(budgetOf(1.01)).toBe(42);
    expect(budgetOf(1.3)).toBe(46); // 390/fs1.3 进紧凑档 12/16
    expect(budgetOf(2)).toBe(46);
    for (const bad of [0, -1, NaN, Infinity, -Infinity, undefined])
      expect(budgetOf(bad)).toBe(40);
    // 异常 fs 下 shift/gap 与 fs=1 全等（不 NaN 污染几何）
    const base = geo(P390);
    for (const bad of [0, -1, NaN, Infinity, undefined]) {
      const g = geo({ ...P390, fontScale: bad });
      expect(g.centerShiftUp).toBeCloseTo(base.centerShiftUp, 9);
      expect(g.subtitleGap).toBeCloseTo(base.subtitleGap, 9);
      expect(Number.isFinite(g.hudShiftUp)).toBe(true);
    }
  });

  it("subtitleMaxWidth：w-32-insets左右、720封顶、窄屏大inset精确", () => {
    const maxW = (w: number, left: number, right: number, landscape = false, h = 844) =>
      geo({
        w, h, landscape,
        insets: { top: 0, left, right, bottom: 0 },
        controlsVisible: true, fontScale: 1, subtitleTrackEnabled: true,
      }).subtitleMaxWidth;
    expect(maxW(390, 0, 0)).toBe(358);
    expect(maxW(320, 0, 0)).toBe(288);
    expect(maxW(320, 47, 47)).toBe(194);
    expect(maxW(390, 10, 12)).toBe(336);
    expect(maxW(844, 47, 47, true, 390)).toBe(718);
    expect(maxW(844, 0, 0, true, 390)).toBe(720); // 812 封顶
    expect(maxW(1024, 0, 0, true, 600)).toBe(720);
    expect(maxW(752, 0, 0, true, 430)).toBe(720); // 恰达上限
    expect(maxW(751, 0, 0, true, 430)).toBe(719);
  });

  it("审查Low：subtitleMaxWidth下限0，w=100/insets左右47为0不为负（边界126为0、127为1）", () => {
    const maxW = (w: number, left: number, right: number) =>
      geo({
        w, h: 844, landscape: false,
        insets: { top: 0, left, right, bottom: 0 },
        controlsVisible: true, fontScale: 1, subtitleTrackEnabled: true,
      }).subtitleMaxWidth;
    // 100-32-47-47=-26，下限钳到 0（负 maxWidth 无意义）
    expect(maxW(100, 47, 47)).toBe(0);
    expect(maxW(100, 47, 47)).toBeGreaterThanOrEqual(0);
    expect(maxW(126, 47, 47)).toBe(0); // 恰达下限边界
    expect(maxW(127, 47, 47)).toBe(1); // 边界上方照常精确
  });

  it("barH实测优先：bottomBarHeight>0改subtitleBottom/shift/gap，0/负/缺省回落metrics", () => {
    const failures: string[] = [];
    checkGeo({ ...P390, bottomBarHeight: 100 }, "实测100", failures);
    checkGeo({ ...P390, bottomBarHeight: 60 }, "实测60", failures);
    checkGeo({ ...P390, isLive: true, bottomBarHeight: 30 }, "直播实测30", failures);
    checkGeo({
      w: 844, h: 390, landscape: true,
      insets: { top: 0, left: 47, right: 47, bottom: 21 },
      controlsVisible: true, fontScale: 1, subtitleTrackEnabled: true, bottomBarHeight: 120,
    }, "横实测120", failures);
    expect(failures).toEqual([]);
    expect(geo({ ...P390, bottomBarHeight: 100 }).subtitleBottom).toBe(106);
    for (const bad of [0, -5, undefined])
      expect(geo({ ...P390, bottomBarHeight: bad }).subtitleBottom).toBe(66);
  });
});

describe("退步2纯函数：hudShiftUp 公式与 pill 顶边封顶", () => {
  it("竖屏矩阵公式精确：封顶时pill顶边=topbarH+8（旧公式贴顶栏差8），大inset允许为负下移", () => {
    const failures: string[] = [];
    let combos = 0;
    for (const w of [320, 360, 390, 430])
      for (const top of [0, 24, 36, 47])
        for (const fontScale of [0.85, 1, 1.3, 2]) {
          combos += 1;
          const input: GeoIn = {
            w, h: 844, landscape: false,
            insets: { top, left: 0, right: 0, bottom: 0 },
            controlsVisible: true, fontScale, subtitleTrackEnabled: true,
          };
          const { g, o } = checkGeo(input, `w${w} top${top} fs${fontScale}`, failures);
          // pill 半高 = 7+11*fs，顶边 = 区心 - hudShiftUp - 半高
          const pillTop = o.zoneH / 2 - g.hudShiftUp - (7 + 11 * fontScale);
          if (g.hudShiftUp < 66 && Math.abs(pillTop - (o.topbarH + 8)) > 1e-9)
            failures.push(`w${w} top${top} fs${fontScale} pillTop=${pillTop} want=${o.topbarH + 8}`);
          if (pillTop < o.topbarH + 8 - 1e-9)
            failures.push(`w${w} top${top} fs${fontScale} pillTop=${pillTop} 进顶栏+8`);
        }
    expect(combos).toBe(64);
    expect(failures).toEqual([]);
    // 硬编码锚点：390/top0/fs1 -> 33.6875（旧 41.6875 差 8）
    expect(geo(P390).hudShiftUp).toBeCloseTo(33.6875, 9);
    // 320/top47/fs1 -> -33（下移避顶栏，pill 顶 105=97+8）
    expect(geo({ ...P390, w: 320, insets: { top: 47, left: 0, right: 0, bottom: 0 } }).hudShiftUp)
      .toBeCloseTo(-33, 9);
    // 大字体 fs1.3 不钳制：390 -> 30.3875；fs2 -> 22.6875
    expect(geo({ ...P390, fontScale: 1.3 }).hudShiftUp).toBeCloseTo(30.3875, 9);
    expect(geo({ ...P390, fontScale: 2 }).hudShiftUp).toBeCloseTo(22.6875, 9);
  });

  it("横屏常态66不变（守护）：h320/360/390/430×fs0.85/1/1.3恒66，矮区h240按公式封顶48", () => {
    for (const h of [320, 360, 390, 430])
      for (const fontScale of [0.85, 1, 1.3])
        expect(geo({
          w: Math.round((h * 16) / 9), h, landscape: true,
          insets: { top: 0, left: 47, right: 47, bottom: 21 },
          controlsVisible: true, fontScale, subtitleTrackEnabled: true,
        }).hudShiftUp).toBe(66);
    expect(geo({
      w: 427, h: 240, landscape: true,
      insets: { top: 0, left: 0, right: 0, bottom: 0 },
      controlsVisible: true, fontScale: 1, subtitleTrackEnabled: true,
    }).hudShiftUp).toBeCloseTo(48, 9);
  });

  it("HUD与轨/控件/直播无关同值，fs异常||1回落，topbarH缺省与显式覆盖", () => {
    const base = geo(P390).hudShiftUp;
    expect(geo({ ...P390, subtitleTrackEnabled: false }).hudShiftUp).toBeCloseTo(base, 9);
    expect(geo({ ...P390, controlsVisible: false }).hudShiftUp).toBeCloseTo(base, 9);
    expect(geo({ ...P390, isLive: true }).hudShiftUp).toBeCloseTo(base, 9);
    for (const bad of [0, NaN, undefined])
      expect(geo({ ...P390, fontScale: bad }).hudShiftUp).toBeCloseTo(base, 9);
    // topbarH 缺省竖 6+top+44 / 横46；显式传入以传入为准
    expect(geo({ ...P390, insets: { top: 24, left: 0, right: 0, bottom: 0 } }).hudShiftUp)
      .toBeCloseTo(109.6875 - 74 - 8 - 18, 9);
    expect(geo({ ...P390, topbarH: 50 }).hudShiftUp).toBeCloseTo(base, 9);
    expect(geo({ ...P390, topbarH: 90 }).hudShiftUp).toBeCloseTo(109.6875 - 90 - 8 - 18, 9);
  });

  it("审查Low：负fontScale时hudShiftUp回落fs=1口径（与字幕路径一致），不按负值放大上移", () => {
    const base = geo(P390).hudShiftUp;
    expect(base).toBeCloseTo(33.6875, 9);
    for (const bad of [-1, -0.5, -2.5]) {
      const g = geo({ ...P390, fontScale: bad });
      expect(g.hudShiftUp).toBeCloseTo(base, 9);
      // 与字幕路径同一回落口径：预算同 fs=1 的 40
      expect(g.subtitleBudgetH).toBe(40);
    }
    // 大 inset 下移场景同样回落：320/top47 负 fs 仍 -33，不被负值抬回
    expect(geo({
      ...P390, w: 320, fontScale: -1,
      insets: { top: 47, left: 0, right: 0, bottom: 0 },
    }).hudShiftUp).toBeCloseTo(-33, 9);
  });
});

// ================= 组件消费 =================
const overlayOf = (utils: any) => utils.queryByTestId("player-subtitle-overlay");
const bottomOf = (node: any): number => {
  const b = flat(node?.props?.style).bottom;
  if (typeof b === "number") return b;
  if (b && typeof b.__getValue === "function") return b.__getValue();
  return NaN;
};
const centerShift = (utils: any) => shiftUpOf(utils.getByLabelText("暂停"));
// 小退步三条+CR-20261228 同步：tiny 档（竖 w<=320/compact）
// 字号11/14、紧凑档12/16、其余竖13/18横14/18（B3-34）；调用方按档位
// 传值，其余样式断言不删减。
const expectSubtitleStyle = (
  utils: any, maxWidth: number, fontSize = 13, lineHeight = 18,
) => {
  const overlay = utils.getByTestId("player-subtitle-overlay");
  const cue = within(overlay).getByText(/字幕标记文本|第二条字幕|非常长的字幕/);
  const cs = flat(cue.props.style);
  expect(cs.fontSize).toBe(fontSize);
  expect(cs.lineHeight).toBe(lineHeight);
  expect(cs.paddingVertical).toBe(2);
  expect(cs.backgroundColor).toBe("rgba(0,0,0,0.55)");
  expect(cue.props.maxFontSizeMultiplier).toBe(1.3);
  // maxWidth 消费 geo：落在字幕 Text 或其 overlay 容器均可，值须精确
  const mw = cs.maxWidth ?? flat(overlay.props.style).maxWidth;
  expect(mw).toBe(maxWidth);
  return { overlay, cue };
};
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
const volumeHudShift = async (utils: any, x: number) => {
  const zone = gestureZone(utils);
  await touch(zone, "responderGrant", x, 300);
  await touch(zone, "responderMove", x, 210);
  await flush();
  const shift = shiftUpOf(utils.getByText(/音量 \d+%/));
  await touch(zone, "responderRelease", x, 210);
  await flush();
  return shift;
};

describe("退步1组件：中心钮消费 geo.centerShiftUp、字幕样式消费 geo", () => {
  it("竖点播390字幕轨控件显：中心上移38.3125，cue有/无不跳动，字幕样式13/18/2/maxWidth358、bottom66（A1 bar60+6）", async () => {
    const { utils } = await renderPlayer();
    await showCue(1);
    expect(centerShift(utils)).toBeCloseTo(38.3125, 9);
    expect(bottomOf(utils.getByTestId("player-subtitle-overlay"))).toBe(66);
    expectSubtitleStyle(utils, 358);
    await emit("timeUpdate", { currentTime: 25, bufferedPosition: 30 });
    await flush();
    expect(overlayOf(utils)).toBeNull();
    expect(centerShift(utils)).toBeCloseTo(38.3125, 9); // 按轨判定不按 cue
  });

  it("竖直播390字幕轨控件显：中心上移18.3125、字幕bottom46（A1 bar40+6）、样式maxWidth358", async () => {
    const { utils } = await renderPlayer({ live: true });
    await showCue(1);
    expect(centerShift(utils)).toBeCloseTo(18.3125, 9);
    expect(bottomOf(utils.getByTestId("player-subtitle-overlay"))).toBe(46);
    expectSubtitleStyle(utils, 358);
  });

  it("横屏844x390/bottom21字幕轨：中心不上移（A1），字幕bottom87（bar81+6）、maxWidth718", async () => {
    setWindow(844, 390);
    Object.assign(mockInsets, { top: 0, left: 47, right: 47, bottom: 21 });
    const { utils } = await renderPlayer();
    await fireEvent.press(utils.getByLabelText("全屏"));
    await flush();
    await showCue(1);
    expect(centerShift(utils)).toBe(0);
    const overlay = utils.getByTestId("player-subtitle-overlay");
    expect(bottomOf(overlay)).toBe(87);
    expect(flat(overlay.props.style).left).toBe(63);
    expect(flat(overlay.props.style).right).toBe(63);
    expectSubtitleStyle(utils, 718, 14, 18);
  });

  it("横屏无inset字幕轨中心不上移、bottom66（A1 bar60+6）", async () => {
    setWindow(844, 390);
    const { utils } = await renderPlayer();
    await fireEvent.press(utils.getByLabelText("全屏"));
    await flush();
    await showCue(1);
    expect(centerShift(utils)).toBe(0);
    expect(bottomOf(utils.getByTestId("player-subtitle-overlay"))).toBe(66);
  });

  it("横屏矮区大字体568x320/bottom21/fs1.3：中心上移21（A1 gap恰8达标）", async () => {
    setWindow(568, 320, 1.3);
    Object.assign(mockInsets, { top: 0, left: 47, right: 47, bottom: 21 });
    const { utils } = await renderPlayer();
    await fireEvent.press(utils.getByLabelText("全屏"));
    await flush();
    await showCue(1);
    expect(centerShift(utils)).toBeCloseTo(21, 9);
    expectSubtitleStyle(utils, 442, 14, 18);
  });

  it("竖无轨/轨关中心正中不上移（守护）", async () => {
    const off = await renderPlayer({ subtitlesOn: false });
    await showCue(1);
    expect(centerShift(off.utils)).toBe(0);
    await act(async () => { cleanup(); });
    const noUrl = await renderPlayer({ subtitleUrl: "" });
    await showCue(1);
    expect(centerShift(noUrl.utils)).toBe(0);
  });

  it("竖大inset390/top47/bottom34：中心上移30.3125精确（baseCap20.6875+extra9.625补gap到0），字幕bottom66（竖ib不入bar）", async () => {
    Object.assign(mockInsets, { top: 47, left: 0, right: 0, bottom: 34 });
    const { utils } = await renderPlayer();
    await showCue(1);
    expect(centerShift(utils)).toBeCloseTo(30.3125, 9);
    expect(bottomOf(utils.getByTestId("player-subtitle-overlay"))).toBe(66);
  });

  it("竖窄屏320：中心上移50（base40+extra10补gap到0）、字幕maxWidth288、bottom66", async () => {
    setWindow(320, 844);
    const { utils } = await renderPlayer();
    await showCue(1);
    expect(centerShift(utils)).toBeCloseTo(50, 9);
    expect(bottomOf(utils.getByTestId("player-subtitle-overlay"))).toBe(66);
    expectSubtitleStyle(utils, 288);
  });

  it("竖大字体fs1.3：中心上移40、字幕紧凑档12/16/2/maxWidth358（预算46走纯函数）", async () => {
    setWindow(390, 844, 1.3);
    const { utils } = await renderPlayer();
    await showCue(1);
    expect(centerShift(utils)).toBeCloseTo(40, 9);
    expectSubtitleStyle(utils, 358, 12, 16);
  });

  it("控件自动隐藏：中心钮卸载、字幕落bottom12照显且样式新基线（shift纯函数0）", async () => {
    const { utils } = await renderPlayer();
    await showCue(1);
    expect(centerShift(utils)).toBeCloseTo(38.3125, 9);
    await advance(3300);
    expect(utils.queryByTestId("player-bottom-bar")).toBeNull();
    expect(utils.queryByLabelText("暂停")).toBeNull();
    await advance(300);
    expect(bottomOf(utils.getByTestId("player-subtitle-overlay"))).toBe(12);
    expectSubtitleStyle(utils, 358);
  });

  it("锁屏：中心钮隐藏、字幕照显bottom12且样式新基线", async () => {
    const { utils } = await renderPlayer();
    await showCue(1);
    await fireEvent.press(utils.getByLabelText("更多"));
    await flush();
    await fireEvent.press(utils.getByLabelText("锁定"));
    await flush();
    await emit("timeUpdate", { currentTime: 12, bufferedPosition: 17 });
    await flush();
    expect(utils.queryByLabelText("暂停")).toBeNull();
    await advance(300);
    expect(bottomOf(utils.getByTestId("player-subtitle-overlay"))).toBe(12);
    expectSubtitleStyle(utils, 358);
  });

  it("超长cue三行不截断：全文在场、不限行数、无maxHeight、样式13/18/2/maxWidth358", async () => {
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
    expect(flat(cue.props.style).maxHeight).toBeUndefined();
    expectSubtitleStyle(utils, 358);
    expect(bottomOf(overlay)).toBe(66);
  });
});

describe("退步2组件：三处HUD同用 geo.hudShiftUp、pill顶边=topbarH+8", () => {
  it("竖390手势HUD上移33.6875精确（旧41.6875），pill顶边58=topbar50+8", async () => {
    const { utils } = await renderPlayer();
    await showCue(1);
    const shift = await volumeHudShift(utils, 350);
    expect(shift).toBeCloseTo(33.6875, 9);
    const pillTop = (390 * 9) / 16 / 2 - shift - (7 + 11 * 1);
    expect(pillTop).toBeCloseTo(58, 9);
  });

  it("竖390双击指示HUD与手势HUD同值33.6875", async () => {
    const { utils } = await renderPlayer();
    await showCue(1);
    const gestureShift = await volumeHudShift(utils, 350);
    await tapZone(utils, 280);
    await tapZone(utils, 280);
    await flush();
    const seekShift = shiftUpOf(utils.getByText(/\+10秒/));
    expect(seekShift).toBeCloseTo(33.6875, 9);
    expect(seekShift).toBeCloseTo(gestureShift, 9);
  });

  it("竖320/top47手势HUD下移-33，pill顶边105=topbar97+8不进顶栏", async () => {
    setWindow(320, 844);
    Object.assign(mockInsets, { top: 47, left: 0, right: 0, bottom: 0 });
    const { utils } = await renderPlayer();
    await showCue(1);
    const shift = await volumeHudShift(utils, 280);
    expect(shift).toBeCloseTo(-33, 9);
    expect(90 - shift - 18).toBeCloseTo(105, 9);
  });

  it("竖390大字体fs1.3手势HUD上移30.3875，pill顶边58", async () => {
    setWindow(390, 844, 1.3);
    const { utils } = await renderPlayer();
    await showCue(1);
    const shift = await volumeHudShift(utils, 350);
    expect(shift).toBeCloseTo(30.3875, 9);
    expect((390 * 9) / 16 / 2 - shift - (7 + 11 * 1.3)).toBeCloseTo(58, 9);
  });

  it("横屏844x390手势HUD上移66不变（守护）", async () => {
    setWindow(844, 390);
    const { utils } = await renderPlayer();
    await fireEvent.press(utils.getByLabelText("全屏"));
    await flush();
    await showCue(1);
    expect(await volumeHudShift(utils, 700)).toBe(66);
  });

  it("源码几何守卫：Player传fontScale/subtitleTrackEnabled并消费geo三字段，删写死16与旧HUD公式，三处HUD同源", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "src", "Player.tsx"), "utf8");
    // 调用 playerGeometry 须传新入参（同一调用块内）
    const call = src.match(/playerGeometry\(\{[\s\S]{0,500}?\}\)/);
    expect(call).not.toBeNull();
    expect(call![0]).toMatch(/fontScale/);
    expect(call![0]).toMatch(/subtitleTrackEnabled/);
    // 消费 geo 派生值
    expect(src).toMatch(/geo\.centerShiftUp/);
    expect(src).toMatch(/geo\.hudShiftUp/);
    expect(src).toMatch(/geo\.subtitleMaxWidth/);
    // 旧写死/旧公式删除：竖屏16 blanket、HUD缺-8公式
    expect(src).not.toMatch(/controlsVisible && subtitleTrackEnabled \? 16 : 0/);
    expect(src).not.toMatch(/zoneH \/ 2 - topbarH - \(7 \+ 11/);
    // 三处 HUD（手势/拖进度/双击）同源：共享 hudPadding 变量
    // （定义1+使用>=3）或三处直用 geo.hudShiftUp，二者居其一
    const sharedPadding = (src.match(/hudPaddingBottom/g) || []).length >= 4;
    const directGeo = (src.match(/geo\.hudShiftUp/g) || []).length >= 3;
    expect(sharedPadding || directGeo).toBe(true);
    // 字幕样式基线已迁 geo 派生（正常竖13/18横14/18、紧凑12/16、tiny
    // 11/14）：静态样式只留 paddingVertical2，不得再写死
    // fontSize/lineHeight 覆盖 geo；Player 使用处须消费
    // geo.subtitleFontSize/subtitleLineHeight，且 landscapeLayout
    // 三档派生表达式仍锁 tiny11/14、紧凑12/16、正常横14/竖13、行高18。
    const styleBlock = src.match(/subtitleText:\s*\{[\s\S]{0,400}?\}/);
    expect(styleBlock).not.toBeNull();
    expect(styleBlock![0]).not.toMatch(/fontSize:/);
    expect(styleBlock![0]).not.toMatch(/lineHeight:/);
    expect(styleBlock![0]).toMatch(/paddingVertical:\s*2/);
    expect(src).toMatch(/fontSize:\s*geo\.subtitleFontSize/);
    expect(src).toMatch(/lineHeight:\s*geo\.subtitleLineHeight/);
    const geoSrc = fs.readFileSync(path.join(__dirname, "..", "src", "landscapeLayout.ts"), "utf8");
    expect(geoSrc).toMatch(/subtitleFontSize\s*=\s*subtitleTiny\s*\?\s*11\s*:\s*subtitleCompact\s*\?\s*12\s*:\s*input\.landscape\s*\?\s*14\s*:\s*13/);
    expect(geoSrc).toMatch(/subtitleLineHeight\s*=\s*subtitleTiny\s*\?\s*14\s*:\s*subtitleCompact\s*\?\s*16\s*:\s*18/);
  });
});
