// QA 整改轮修前红用例（2026-12-26）：UI 验收 72/90 阻断2+Medium5+Low11，
// 代码审查 H3/M12/L9。规格 architect-spec.md + ui-acceptance/report.md。
// 关键口径定版（本文件即契约，Developer 按此实现）：
//  1) Lu 定版（2026-12-26）删慢态提示条 + 字幕 overlay 取代旧
//     chip/状态行基线（非删弱）：geo 无 chip 字段，字幕锚位控件显
//     barH+6（A1）/ 隐竖 12 横 12+insets.bottom、左右 16+insets。
//  2) 慢因不上屏：无 slow-status-row/dot/可见慢因，只中心转圈 +
//     隐藏播报单通道；源卡切换钮恒在（单源/直播/无源无钮）。
//  3) 字幕锚位避中心区（可行组合几何不交）且渲染序在中心钮之上不被盖。
//  4) 骨架按 live/单源/meta 条件与 Player 同构（含状态行预留）。
//  5) 拖进度 geo 按底栏在场算（controlsVisible 不含 !scrubbing）。
//  6) 审查 H1 partial 按域 settled 放行、H2 旧 attempt 迟到事件不污染、
//     H3 autoPlay 最后一集 ended 重播。
// 只写测试不改业务代码。守护型（修前应绿）用例名带「守护」。
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Dimensions, StyleSheet } from "react-native";
import * as SafeArea from "react-native-safe-area-context";
import * as ScreenOrientation from "expo-screen-orientation";
import App from "../App";
import {
  PlayerPage,
  __setBufferSwitchMsForTest,
  __setFirstFrameSwitchMsForTest,
  __setSlowBufferMsForTest,
} from "../src/Player";
import { PlayerSkeletonView } from "../src/PlaybackFailure";
import { playerGeometry } from "../src/landscapeLayout";
import { __resetOrientationControllerForTest } from "../src/orientation";
import { tr, trf } from "../src/i18n";
import { unwrapProxyUrl } from "./mock-fetch";

declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");
const readSrc = (rel: string) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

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
// 只触发最早注册的监听器 = 旧 attempt 的迟到事件（H2）
const emitStale = async (ev: string, payload?: any) => {
  const cb = (mockListeners[ev] || [])[0];
  await act(async () => { cb?.(payload); });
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
const liveRegionsWith = (utils: any, text: string) =>
  walkAll(utils).filter((n) => n.props?.accessibilityLiveRegion === "polite" &&
    JSON.stringify(n.props?.children ?? "").includes(text));

const SOURCES = [
  { id: "s1", name: "源A", api: "https://cms-a.example.com/api", enabled: true, isDefault: true },
  { id: "s2", name: "源B", api: "https://cms-b.example.com/api", enabled: true },
];
type Opts = {
  ep?: number; episodes?: number; live?: boolean; lang?: string;
  sources?: any[]; autoPlay?: boolean; subtitleUrl?: string; itemExtra?: any;
  title?: string; itemId?: string;
};
const renderPlayer = async (opts: Opts = {}) => {
  const cur: any = {
    ep: 1, episodes: 3, live: false, lang: "zh-CN", sources: SOURCES,
    autoPlay: false, subtitleUrl: "", itemExtra: {}, title: "播放测试剧", itemId: "cms-601",
    ...opts,
  };
  const onAutoSwitch: any = jest.fn();
  const onProgress: any = jest.fn();
  const onEndedMark: any = jest.fn();
  const build = () => {
    const item: any = cur.live
      ? { id: "live-cctv1", title: "CCTV-1 综合", poster: "", category: "直播", episodes: 1, episodeUrls: ["https://live.example.com/cctv1.m3u8"], ...cur.itemExtra }
      : {
          id: cur.itemId, cmsId: "601", title: cur.title, poster: "", category: "电视剧",
          year: "2024", episodes: cur.episodes, cmsSourceApi: SOURCES[0].api, cmsSourceName: "源A",
          episodeUrls: Array.from({ length: cur.episodes }, (_, i) => `https://a.com/${i + 1}.m3u8`),
          ...cur.itemExtra,
        };
    return (
      <PlayerPage
        {...({
          item, launchTick: 0, selectedEpisode: cur.ep,
          setSelectedEpisode: (n: number) => { cur.ep = n; },
          lang: cur.lang,
          t: (k: string) => tr(cur.lang as any, k),
          tf: (k: string, v: any) => trf(cur.lang as any, k, v),
          prefs: { autoPlay: cur.autoPlay, loopSingle: false, quality: "AUTO", speed: 1, subtitles: !!cur.subtitleUrl, subtitleUrl: cur.subtitleUrl },
          setQuality: () => {}, setSpeed: () => {}, setAspect: () => {},
          videoSources: cur.sources, adultFilter: true, hideAdultSource: false,
          probes: { s2: { status: "ok", ms: 10, streamMs: 10, probedAt: Date.now() } },
          probe: jest.fn(), resumePosition: 0, related: [],
          onClose: () => {}, onSwitchSource: () => {}, onAutoSwitch,
          onProgress, onEndedMark, onEpisodePlayed: () => {},
          onOpenRelated: () => {}, onGestureHintShown: () => {}, showToast: jest.fn(),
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
  return { utils, onAutoSwitch, onProgress, onEndedMark, rerenderWith, cur };
};
const renderSkeleton = async (itemExtra: any = {}, propsExtra: any = {}) => {
  const item: any = {
    id: "cms-601", title: "播放测试剧", poster: "", category: "电视剧", year: "2024",
    episodes: 3, cmsSourceName: "源A", episodeUrls: ["https://a.com/1.m3u8"],
    ...itemExtra,
  };
  const utils: any = await render(
    <PlayerSkeletonView
      {...({
        item, ep: 1, status: "loading", phase: "fetch", startedAt: Date.now(),
        switchDisabled: false, enabledCount: 2,
        t: (k: string) => tr("zh-CN" as any, k),
        tf: (k: string, v: any) => trf("zh-CN" as any, k, v),
        onRetry: () => {}, onSwitchFastest: () => {}, onBack: () => {},
        onOpenSources: () => {}, onToggleLandscape: () => {}, onSelectEpisode: () => {},
        related: [], pipSupported: false, ...propsExtra,
      } as any)}
    />,
  );
  await flush();
  return utils;
};

const mockInsets = (SafeArea as any).useSafeAreaInsets() as any;
const setWindow = (w: number, h: number, fontScale = 1) => {
  Dimensions.set({
    window: { width: w, height: h, scale: 2, fontScale },
    screen: { width: w, height: h, scale: 2, fontScale },
  } as any);
};
const enterSlow = async () => {
  await emit("statusChange", { status: "readyToPlay" });
  await emit("statusChange", { status: "loading" });
  await emit("playingChange", { isPlaying: false });
  await advance(1300);
};
// 第五批几何根治 supersede（2027-01-01 整改轮1）：布局方向随窗口
// 尺寸，锁成功须同时旋转窗口、退横恢复竖屏（本文件窗口为用例专属
// 尺寸，旋转=宽高互换保留档位；已同向不重复换）。enterLandscape
// 进横与用例内直按「退出全屏」退横都经此锁 mock 落定窗口。
const lockAsync = (ScreenOrientation as any).lockAsync as jest.Mock<any>;
const rotateWindowForLock = (v: number) => {
  const { width: w, height: h } = Dimensions.get("window");
  if ((v === 5 && w > h) || (v === 3 && w < h)) return;
  setWindow(h, w);
};
const enterLandscape = async (utils: any) => {
  await fireEvent.press(utils.getByLabelText("全屏"));
  await flush();
};

beforeEach(() => {
  setWindow(390, 844);
  lockAsync.mockClear();
  lockAsync.mockImplementation(async (v: number) => { rotateWindowForLock(v); });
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

// ================= 阻断1：删 chip 后几何契约（纯几何） =================
// Lu 定版取代旧 chip 守卫基线：同矩阵改守无 chip + 字幕锚位公式。
describe("阻断1 playerGeometry 无 chip：字幕锚位公式守卫（Lu 定版取代 chip 降级）", () => {
  const geoLand = (h: number, bottomBarHeight: number, isLive = false, insetBottom = 21) =>
    playerGeometry({
      w: Math.round((h * 16) / 9), h, landscape: true,
      insets: { top: 0, left: 47, right: 47, bottom: insetBottom },
      isLive, bottomBarHeight, topbarH: 46,
      controlsVisible: true,
    }) as any;
  it.each([
    [320, 81, false], [320, 61, true], [360, 81, false], [360, 61, true],
    [390, 81, false], [390, 61, true], [430, 81, false], [430, 61, true],
  ])("矩阵 H=%i bar=%i live=%s：无 chip，字幕 bottom=bar+6（A1）不入底栏、左右安全区", (h, bar, live) => {
    const g = geoLand(h, bar, live);
    expect(g.chip).toBeUndefined();
    expect(g.subtitleBottom).toBe(bar + 6);
    expect(g.subtitleBottom).toBeGreaterThan(bar);
    expect(g.subtitleLeft).toBe(16 + 47);
    expect(g.subtitleRight).toBe(16 + 47);
  });
  it("临界值：bar 增减 1 字幕锚位同步增减 1（无 chip 降级跳变）", () => {
    expect(geoLand(390, 81).subtitleBottom).toBe(87);
    expect(geoLand(390, 82).subtitleBottom).toBe(88);
    expect(geoLand(390, 81).chip).toBeUndefined();
    expect(geoLand(390, 82).chip).toBeUndefined();
  });
  it("H320 点播/直播同公式：字幕锚位不降级消失", () => {
    expect(geoLand(320, 81, false).subtitleBottom).toBe(87);
    expect(geoLand(320, 61, true).subtitleBottom).toBe(67);
  });
  it("常规横屏 H430 点播字幕锚位（守护基线）", () => {
    expect(geoLand(430, 81, false).subtitleBottom).toBe(87);
  });
  it("Low11 控制隐藏：无 chip，横屏字幕锚 12+insets.bottom（原型值取代40）", () => {
    const g = playerGeometry({
      w: 844, h: 390, landscape: true,
      insets: { top: 0, left: 47, right: 47, bottom: 21 },
      bottomBarHeight: 81, topbarH: 46,
      controlsVisible: false,
    }) as any;
    expect(g.chip).toBeUndefined();
    expect(g.subtitleBottom).toBe(33); // 12+insets.bottom21
  });
  it("Low9 无 chip 高占画面：几何不返回 chip/height 占位字段", () => {
    const g = geoLand(430, 81);
    expect(g.chip).toBeUndefined();
    expect(Object.keys(g)).not.toContain("chip");
  });
});

// ================= Medium3/Low18：字幕避中心；Low18 按 M新1 新口径 =================
// M新1/R1 定版优先于旧 Low18：矮区字幕顶避顶栏与不入底栏不可兼得时，
// 字幕是内容、底栏不得盖字幕——宁压顶栏/中心，不入底栏
// （subtitleBottom>=底栏高为硬下限）。
describe("Medium3 字幕 overlay 锚位（Lu 定版取代避中心/chip 让位） + Low18 大 inset 按M新1不入底栏", () => {
  const SUB_H = 27; // 15 号字 lineHeight21 + 上下衬 3*2
  it.each([
    // [w, zoneH, bar, landscape, insetBottom]
    [430, 242, 60, false, 34],
    [764, 430, 81, true, 21],
    [693, 390, 81, true, 21],
    [764, 430, 61, true, 21],
  ])("w=%i zoneH=%i bar=%i 横=%s：字幕 bottom=bar+6（A1）不入底栏，横屏带不交中心带", (w, zoneH, bar, landscape, ib) => {
    const g = playerGeometry({
      w, h: zoneH, landscape,
      insets: { top: 0, left: landscape ? 47 : 0, right: landscape ? 47 : 0, bottom: ib },
      bottomBarHeight: bar, topbarH: landscape ? 46 : 50,
      controlsVisible: true,
    }) as any;
    expect(g.chip).toBeUndefined();
    expect(g.subtitleBottom).toBe(bar + 6);
    if (landscape) {
      const subBottomY = zoneH - g.subtitleBottom;
      const subTopY = subBottomY - SUB_H;
      expect(subTopY).toBeGreaterThanOrEqual(zoneH / 2 + 32 + 8);
    }
  });
  it("横屏慢态不挪字幕：slowVisible 开/关锚位全等且无 chip 带", () => {
    const base = {
      w: 764, h: 430, landscape: true,
      insets: { top: 0, left: 47, right: 47, bottom: 21 },
      bottomBarHeight: 81, topbarH: 46, controlsVisible: true,
    };
    const g = playerGeometry({ ...base, slowVisible: true } as any) as any;
    const gOff = playerGeometry({ ...base, slowVisible: false } as any) as any;
    expect(g.chip).toBeUndefined();
    expect(g.subtitleBottom).toBe(87);
    expect(g.subtitleBottom).toBe(gOff.subtitleBottom);
    expect(g.subtitleLeft).toBe(gOff.subtitleLeft);
    expect(g.subtitleRight).toBe(gOff.subtitleRight);
    const subTopY = 430 - g.subtitleBottom - SUB_H;
    expect(subTopY).toBeGreaterThanOrEqual(430 / 2 + 40);
  });
  it("Low18 竖屏 320 大 inset：按M新1字幕不入底栏（subtitleBottom>=底栏高，顶栏避让让位）", () => {
    const g = playerGeometry({
      w: 320, h: 180, landscape: false,
      insets: { top: 47, left: 0, right: 0, bottom: 34 },
      bottomBarHeight: 120, topbarH: 97,
      controlsVisible: true,
    }) as any;
    // 硬下限：字幕带整体在底栏区上方（底边不进底栏），不再断言
    // 字幕顶>=topbarH+4（180 矮区与 120 底栏下几何不可兼得）
    expect(g.subtitleBottom).toBe(126); // 极端实测bar120+6 A1 公式
    expect(180 - g.subtitleBottom).toBeLessThanOrEqual(180 - 120);
  });
  it("Low17 竖屏 320 锁钮与中心行间距>=8 或移位右上", () => {
    const g = playerGeometry({
      w: 320, h: 180, landscape: false,
      insets: { top: 0, left: 0, right: 0, bottom: 0 },
      bottomBarHeight: 120, topbarH: 50, controlsVisible: true,
    }) as any;
    const rowRight = 320 / 2 + (188 + g.centerGap * 2) / 2;
    const lockLeft = 320 - g.lockPlacement.right - g.lockPlacement.size;
    expect(lockLeft - rowRight >= 8 || typeof g.lockPlacement.top === "number").toBe(true);
  });
});

// ================= 阻断2/Medium4：删慢态行（Lu 定版取代状态行预留） =================
// 等价守护：慢/非慢均无慢态行/可见慢因（卡高恒定由零占位保证），
// 慢因只进隐藏播报单通道，切换钮按源数恒在/恒无。
describe("阻断2/Medium4 删慢态行：无慢态渲染、播报单通道、切换钮恒定", () => {
  beforeEach(() => { useFake(); });
  const expectNoSlowRender = (utils: any, visibleHint: string) => {
    expect(utils.queryByTestId("slow-status-row")).toBeNull();
    expect(utils.queryByTestId("slow-status-dot")).toBeNull();
    expect(utils.queryByText(visibleHint)).toBeNull();
  };
  it("英文 320 宽：慢/非慢均无慢态行与可见慢因，英文播报单通道", async () => {
    setWindow(320, 640);
    const { utils } = await renderPlayer({ lang: "en" });
    expectNoSlowRender(utils, "Slow network. Try another source");
    await enterSlow();
    expectNoSlowRender(utils, "Slow network. Try another source");
    expect(liveRegionsWith(utils, "Slow network")).toHaveLength(1);
    await emit("statusChange", { status: "readyToPlay" });
    await flush();
    expectNoSlowRender(utils, "Slow network. Try another source");
  });
  it("中文慢因不上屏同构（守护中英一致）", async () => {
    const { utils } = await renderPlayer();
    await enterSlow();
    expectNoSlowRender(utils, "网络较慢，可尝试换源");
    expect(liveRegionsWith(utils, "网络较慢")).toHaveLength(1);
  });
  it("Medium4 直播慢态：无慢槽/可见慢因、无切换钮、播报保留", async () => {
    const { utils } = await renderPlayer({ live: true });
    expectNoSlowRender(utils, "网络较慢，可尝试换源");
    await enterSlow();
    expectNoSlowRender(utils, "网络较慢，可尝试换源");
    expect(utils.queryAllByText("切换资源")).toHaveLength(0);
    expect(liveRegionsWith(utils, "网络较慢")).toHaveLength(1);
  });
  it("无源（enabledCount=0）慢态：无慢槽/可见慢因、播报保留", async () => {
    const { utils } = await renderPlayer({ sources: SOURCES.map((x) => ({ ...x, enabled: false })) });
    expectNoSlowRender(utils, "网络较慢，可尝试换源");
    await enterSlow();
    expectNoSlowRender(utils, "网络较慢，可尝试换源");
    expect(liveRegionsWith(utils, "网络较慢")).toHaveLength(1);
  });
  it("单源慢态无可见慢因无切换钮（守护）", async () => {
    const { utils } = await renderPlayer({ sources: [SOURCES[0]] });
    await enterSlow();
    expectNoSlowRender(utils, "网络较慢，可尝试换源");
    expect(utils.queryAllByText("切换资源")).toHaveLength(0);
  });
  it("Low8 无 amber 状态点/慢态淡入行：dot 与状态行均不渲染", async () => {
    const { utils } = await renderPlayer();
    await enterSlow();
    expect(utils.queryByTestId("slow-status-dot")).toBeNull();
    expect(utils.queryByTestId("slow-status-row")).toBeNull();
    const src = readSrc("src/Player.tsx");
    expect(src).not.toMatch(/slow-status-row|slow-status-dot/);
  });
  it("Low12 慢因播报单通道：liveRegion 恰一处且为隐藏 announce 节点", async () => {
    const { utils } = await renderPlayer();
    await enterSlow();
    const regions = liveRegionsWith(utils, "网络较慢");
    expect(regions).toHaveLength(1);
    const st = flat(regions[0].props?.style);
    expect(st.opacity === 0 || st.width === 1).toBe(true);
  });
  it("Low13 源卡切换钮 role=button + label", async () => {
    const { utils } = await renderPlayer();
    const btn = utils.getByLabelText("切换资源");
    expect(btn.props.accessibilityRole).toBe("button");
  });
});

// ================= 横屏 chip 渲染降级/Low9/10 =================
describe("横屏 chip 渲染：降级只钮/直播隐藏/居中/字体封顶", () => {
  beforeEach(() => { useFake(); });
  it("H320 点播慢态：删 chip 无慢因文案压中心，源卡切换入口仍在", async () => {
    setWindow(569, 320);
    Object.assign(mockInsets, { left: 47, right: 47, bottom: 21 });
    const { utils } = await renderPlayer();
    await enterLandscape(utils);
    await fireEvent(utils.getByTestId("player-bottom-bar"), "layout",
      { nativeEvent: { layout: { width: 569, height: 93, x: 0, y: 227 } } });
    await enterSlow();
    expect(utils.queryByText("网络较慢，可尝试换源")).toBeNull();
    // 删 chip 后横屏无区内切换钮（定版只转圈）；竖屏源卡入口由 Low13 守护
    expect(utils.queryAllByText("切换资源", { includeHiddenElements: true })).toHaveLength(0);
    // 播报保留（单通道 announce 含慢因）
    expect(liveRegionsWith(utils, "网络较慢").length).toBeGreaterThanOrEqual(1);
  });
  it("H320 直播慢态：无 chip/可见慢因、无切换钮、播报保留", async () => {
    setWindow(569, 320);
    Object.assign(mockInsets, { left: 47, right: 47, bottom: 21 });
    const { utils } = await renderPlayer({ live: true });
    await enterLandscape(utils);
    await fireEvent(utils.getByTestId("player-bottom-bar"), "layout",
      { nativeEvent: { layout: { width: 569, height: 61, x: 0, y: 259 } } });
    await enterSlow();
    expect(utils.queryByText("网络较慢，可尝试换源")).toBeNull();
    expect(utils.queryAllByText("切换资源")).toHaveLength(0);
    expect(liveRegionsWith(utils, "网络较慢").length).toBeGreaterThanOrEqual(1);
  });
  it("Low9/10 H430 删 chip：无慢态容器/可见慢因，切换钮字体封顶 1.3", async () => {
    setWindow(764, 430);
    Object.assign(mockInsets, { left: 47, right: 47, bottom: 21 });
    const { utils } = await renderPlayer();
    await enterLandscape(utils);
    await fireEvent(utils.getByTestId("player-bottom-bar"), "layout",
      { nativeEvent: { layout: { width: 764, height: 93, x: 0, y: 337 } } });
    await enterSlow();
    // Lu 定版：无 chip/pill 容器（高44+圆角999+absolute）、无可见慢因
    expect(utils.queryByText("网络较慢，可尝试换源")).toBeNull();
    expect(utils.queryByTestId("slow-status-row")).toBeNull();
    const chips = walkAll(utils).filter((n) => {
      const st = flat(n.props?.style);
      return st.height === 44 && st.borderRadius === 999 && st.position === "absolute";
    });
    expect(chips).toHaveLength(0);
    expect(liveRegionsWith(utils, "网络较慢").length).toBeGreaterThanOrEqual(1);
    // 退横屏回竖屏：源卡切换钮恢复在场且字体封顶 1.3（入口未删）
    await fireEvent.press(utils.getByLabelText("退出全屏"));
    await flush();
    const btnText = utils.getAllByText("切换资源")[0];
    expect(btnText).toBeTruthy();
    expect(btnText?.props.maxFontSizeMultiplier ?? 1.3).toBeLessThanOrEqual(1.3);
  });
  it("Medium3 字幕渲染序在中心钮之上（不被盖）", async () => {
    const { utils } = await renderPlayer({ subtitleUrl: "https://subs.example.com/a.vtt" });
    await emit("statusChange", { status: "readyToPlay" });
    await emit("timeUpdate", { currentTime: 1, bufferedPosition: 5 });
    await flush();
    const nodes = walkAll(utils);
    const cueIdx = nodes.findIndex((n) => n.props?.children === "字幕标记文本");
    const pauseIdx = nodes.findIndex((n) => n.props?.accessibilityLabel === "暂停");
    expect(cueIdx).toBeGreaterThanOrEqual(0);
    expect(pauseIdx).toBeGreaterThanOrEqual(0);
    expect(cueIdx).toBeGreaterThan(pauseIdx);
  });
  it("Medium7 拖进度 geo 按底栏在场算（静态：playerGeometry 传 controlsVisible 本体）", () => {
    const src = readSrc("src/Player.tsx");
    // 第二批状态栏口径 statusBarHidden({controlsVisible: showUi || error})
    // 是合法传参（竖屏随控件显隐），不与 geo 混判；守卫只盯
    // playerGeometry 调用块内必须传 controlsVisible 本体、不得传 showUi
    // （拖进度 scrubbing 时 showUi=false 会误算底栏不在场）。
    const geoCall = src.match(/playerGeometry\(\{[\s\S]{0,400}?\}\)/);
    expect(geoCall).toBeTruthy();
    expect(geoCall![0]).not.toMatch(/controlsVisible:\s*showUi/);
    expect(geoCall![0]).toMatch(/\bcontrolsVisible\b\s*(?::\s*controlsVisible\b|[,}])/);
  });
});

// ================= Medium5/6 + Low15/16：骨架同构 =================
describe("Medium5/6 骨架按 live/单源/meta 条件同构 Player", () => {
  beforeEach(() => { useFake(); });
  it("直播骨架：无源卡、无切换钮、无慢态行（Lu 定版零空槽）", async () => {
    const utils = await renderSkeleton(
      { id: "live-cctv1", title: "CCTV-1 综合", category: "直播", episodes: 1 },
      { enabledCount: 0 },
    );
    expect(utils.queryAllByText("切换资源")).toHaveLength(0);
    expect(utils.queryByText("源A")).toBeNull();
    expect(utils.queryByTestId("slow-status-row")).toBeNull();
  });
  it("单源骨架：有源卡无切换钮、无慢态行", async () => {
    const utils = await renderSkeleton({}, { enabledCount: 1 });
    // 源名顶栏+下方源卡各一处
    expect(utils.getAllByText("源A").length).toBeGreaterThanOrEqual(2);
    expect(utils.queryAllByText("切换资源")).toHaveLength(0);
    expect(utils.queryByTestId("slow-status-row")).toBeNull();
  });
  it("多源骨架：源卡+切换钮、无慢态行（守护）", async () => {
    const utils = await renderSkeleton({}, { enabledCount: 2 });
    expect(utils.queryAllByText("切换资源").length).toBeGreaterThanOrEqual(1);
    expect(utils.queryByTestId("slow-status-row")).toBeNull();
  });
  it("Medium6 meta 空：骨架恒渲染占位行（minHeight 与 Player 同口径）", async () => {
    const utils = await renderSkeleton({ year: "", category: "", area: "", actors: "" });
    const meta = utils.queryByTestId("player-meta");
    expect(meta).toBeTruthy();
    const s = flat(meta.props?.style);
    expect(typeof s.minHeight).toBe("number");
    expect(meta.props.numberOfLines).toBeUndefined();
  });
  it("Medium6 长 meta：骨架不限行（与 Player 换行口径一致）", async () => {
    const longMeta = { year: "2024", category: "电视剧", area: "中国大陆", actors: "甲".repeat(60) };
    const utils = await renderSkeleton(longMeta);
    const meta = utils.queryByTestId("player-meta") ||
      walkAll(utils).find((n) => typeof n.props?.children === "string" && n.props.children.includes("甲甲"));
    expect(meta).toBeTruthy();
    expect(meta.props.numberOfLines).toBeUndefined();
  });
  it("Low16 骨架简介与 Player 同口径截 80 字（非折叠 3 行）", async () => {
    const desc = "简介".repeat(60); // 120 字
    const utils = await renderSkeleton({ description: desc });
    const node = walkAll(utils).find((n) =>
      typeof n.props?.children === "string" && n.props.children.startsWith("简介简介"));
    expect(node).toBeTruthy();
    expect(node.props.children.length).toBeLessThanOrEqual(81);
    expect(node.props.numberOfLines).toBeUndefined();
  });
  it("Low15 骨架 320 宽无常驻锁钮、更多真入口开抽屉只有比例、顶栏 gap=0", async () => {
    setWindow(320, 640);
    const onToggleAspect = jest.fn();
    const utils = await renderSkeleton({}, { onToggleAspect });
    // 第二批整改口径：骨架 loading 顶栏「更多」真入口同 Player；
    // 抽屉只有可调比例，锁屏/投屏/画中画假项不放，常驻锁钮无
    expect(utils.queryByLabelText("锁定")).toBeNull();
    expect(utils.getAllByLabelText("更多")).toHaveLength(1);
    expect(utils.getByLabelText("更多").props.accessibilityState?.disabled).toBeFalsy();
    expect(utils.queryByTestId("skeleton-more-drawer")).toBeNull();
    await fireEvent.press(utils.getByLabelText("更多"));
    await flush();
    utils.getByTestId("skeleton-more-drawer");
    expect(utils.getAllByLabelText("适应")).toHaveLength(1);
    for (const label of ["锁定", "投屏", "画中画", "音量"]) {
      expect(utils.queryByLabelText(label)).toBeNull();
    }
    await fireEvent.press(utils.getByLabelText("适应"));
    expect(onToggleAspect).toHaveBeenCalledTimes(1);
    const topbar = utils.getByTestId("player-skeleton-topbar");
    expect(flat(topbar.props?.style).gap ?? 0).toBe(0);
  });
  it("Low15/L7 Player 更多抽屉锁屏行触控高>=44，骨架无锁钮", async () => {
    setWindow(320, 640);
    const sk = await renderSkeleton();
    expect(sk.queryByLabelText("锁定")).toBeNull();
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await fireEvent.press(utils.getByLabelText("更多"));
    await flush();
    const lock = within(utils.getByTestId("player-more-drawer")).getByLabelText("锁定");
    expect(flat(lock.props?.style).minHeight).toBeGreaterThanOrEqual(44);
  });
});

// ================= 审查 H3/H2 =================
describe("审查 H3 autoPlay 最后一集 ended 重播 / H2 旧 attempt 迟到事件", () => {
  beforeEach(() => { useFake(); });
  it("H3 autoPlay 开+最后一集播完：ended 重播钮出现且可重播", async () => {
    const { utils, onEndedMark } = await renderPlayer({ ep: 3, episodes: 3, autoPlay: true });
    await emit("statusChange", { status: "readyToPlay" });
    mockPlayer.currentTime = 99;
    mockPlayer.duration = 100;
    await emit("playToEnd");
    await flush();
    const replay = utils.queryByLabelText("重播") || utils.queryByText("重播");
    expect(replay).toBeTruthy();
    expect(onEndedMark).toHaveBeenCalled();
    mockPlayer.play.mockClear();
    await fireEvent.press(replay);
    await flush();
    expect(mockPlayer.play).toHaveBeenCalled();
  });
  it("H3 autoPlay 开+单片播完：重播钮出现", async () => {
    const { utils } = await renderPlayer({ ep: 1, episodes: 1, autoPlay: true });
    await emit("statusChange", { status: "readyToPlay" });
    mockPlayer.currentTime = 99;
    await emit("playToEnd");
    await flush();
    expect(utils.queryByLabelText("重播") || utils.queryByText("重播")).toBeTruthy();
  });
  it("H3 autoPlay 开+有下一集播完：自动跳集不显重播（守护）", async () => {
    const { utils, cur } = await renderPlayer({ ep: 1, episodes: 3, autoPlay: true });
    await emit("statusChange", { status: "readyToPlay" });
    mockPlayer.currentTime = 99;
    await emit("playToEnd");
    await flush();
    expect(cur.ep).toBe(2);
    expect(utils.queryByText("重播")).toBeNull();
  });
  it("H2 旧 attempt 迟到 error 不污染新 attempt（无失败页）", async () => {
    const { utils, rerenderWith } = await renderPlayer({ ep: 1 });
    await emit("statusChange", { status: "readyToPlay" });
    await rerenderWith({ ep: 2 });
    await flush();
    await emitStale("statusChange", { status: "error", error: { message: "stale" } });
    await flush();
    expect(utils.queryByText("播放失败")).toBeNull();
    expect(utils.queryByLabelText("暂停") || utils.queryByLabelText("播放")).toBeTruthy();
  });
  it("H2 旧 attempt 迟到 loading 不置新 attempt 慢态", async () => {
    const { utils, rerenderWith } = await renderPlayer({ ep: 1 });
    await emit("statusChange", { status: "readyToPlay" });
    await rerenderWith({ ep: 2 });
    await emit("statusChange", { status: "readyToPlay" });
    await emitStale("statusChange", { status: "loading" });
    await advance(1600);
    expect(utils.queryByText("网络较慢，可尝试换源")).toBeNull();
  });
  it("H2 旧 attempt 迟到 playToEnd 不标新 attempt 播完/不写历史", async () => {
    const { utils, rerenderWith, onEndedMark } = await renderPlayer({ ep: 1, episodes: 3 });
    await emit("statusChange", { status: "readyToPlay" });
    await rerenderWith({ ep: 2 });
    await emit("statusChange", { status: "readyToPlay" });
    mockPlayer.currentTime = 99;
    await emitStale("playToEnd");
    await flush();
    expect(onEndedMark).not.toHaveBeenCalled();
    expect(utils.queryByText("下一集")).toBeNull();
    expect(utils.queryByText("重播")).toBeNull();
  });
  it("H2 旧 attempt 迟到 timeUpdate 不写新 attempt 进度历史", async () => {
    const { rerenderWith, onProgress } = await renderPlayer({ ep: 1 });
    await emit("statusChange", { status: "readyToPlay" });
    await rerenderWith({ ep: 2 });
    onProgress.mockClear();
    await emitStale("timeUpdate", { currentTime: 50, bufferedPosition: 60 });
    await flush();
    expect(onProgress).not.toHaveBeenCalled();
  });
  it("H2 新 attempt 自身 error 仍落失败页（守护不误杀）", async () => {
    const { utils, rerenderWith } = await renderPlayer({ ep: 1 });
    await emit("statusChange", { status: "readyToPlay" });
    await rerenderWith({ ep: 2 });
    await emit("statusChange", { status: "error", error: { message: "boom" } });
    await flush();
    expect(utils.queryAllByText(/重试|播放失败/).length).toBeGreaterThanOrEqual(1);
  });
});

// ================= 审查 H1 partial 按域放行 + Low14 chips（App） =================
describe("审查 H1 partial 按域 settled 放行 / Low14 chips（豆瓣标签行已删）", () => {
  const origGetItem = AsyncStorage.getItem.bind(AsyncStorage);
  const res = (body: any) => ({
    ok: true, status: 200, headers: { get: () => null },
    json: async () => body, text: async () => JSON.stringify(body),
  });
  const seedApp = async (extra: Record<string, any> = {}) => {
    (AsyncStorage as any).getItem = origGetItem;
    await AsyncStorage.clear();
    await AsyncStorage.setItem("luna-language", "zh-CN");
    await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
    await AsyncStorage.setItem("luna-video-sources",
      JSON.stringify([{ id: "s1", name: "源1", api: "https://s1.example.com/api", enabled: true, isDefault: true }]));
    for (const [k, v] of Object.entries(extra)) {
      await AsyncStorage.setItem(k, typeof v === "string" ? v : JSON.stringify(v));
    }
    (globalThis as any).fetch = jest.fn(async (url: string) => {
      const u = unwrapProxyUrl(url);
      if (u.includes("search_subjects")) {
        return res({ subjects: [{ id: "d1", title: "豆瓣片", cover: "", url: "https://movie.douban.com/subject/1", year: 2024 }] });
      }
      return res({ list: [{ vod_id: 1, vod_name: "首页最新片", vod_pic: "", type_name: "电视剧", vod_year: 2024, vod_play_url: "第1集$https://a.com/1.m3u8" }], class: [] });
    });
  };
  afterEach(() => { (AsyncStorage as any).getItem = origGetItem; });

  it("H1 源域失败：settled 域（我的）可操作，失败域（分类/搜索）不可操作", async () => {
    await seedApp();
    (AsyncStorage as any).getItem = jest.fn(async (k: string) => {
      if (k === "luna-video-sources") throw new Error("read fail");
      return origGetItem(k);
    });
    const u = await render(<App />);
    await waitFor(() => expect(u.queryAllByText(/重试/).length).toBeGreaterThanOrEqual(1), { timeout: 6000 });
    // 失败域入口禁用/pointerEvents none（按域放行，非全放行）
    const cat = u.getByLabelText("分类");
    const chain = [cat, ...ancestors(cat)];
    const blocked = cat.props.accessibilityState?.disabled === true ||
      chain.some((n) => n.props?.pointerEvents === "none");
    expect(blocked).toBe(true);
    await fireEvent.press(cat);
    await flush();
    expect(u.queryByText("全部")).toBeNull(); // 未进分类页下结论
    // settled 域可操作
    await fireEvent.press(u.getByLabelText("我的"));
    await flush();
    expect(u.queryAllByText(/数据与配置|关于/).length).toBeGreaterThanOrEqual(1);
  });
  it("H1 标签域失败：chips 不可点/不显默认，最新域仍可达", async () => {
    await seedApp();
    (AsyncStorage as any).getItem = jest.fn(async (k: string) => {
      if (k === "luna-douban-movie-tags" || k === "luna-douban-tv-tags") throw new Error("read fail");
      return origGetItem(k);
    });
    const u = await render(<App />);
    await waitFor(() => expect(u.queryAllByText(/重试/).length).toBeGreaterThanOrEqual(1), { timeout: 6000 });
    expect(u.queryByText("热门")).toBeNull();
    await waitFor(() => u.getByText("首页最新片"), { timeout: 6000 });
  });
  it("H1 partial 重试只重读 failed 键（settled 键不重读）", async () => {
    await seedApp();
    let failSources = true;
    const reads: string[] = [];
    (AsyncStorage as any).getItem = jest.fn(async (k: string) => {
      reads.push(k);
      if (k === "luna-video-sources" && failSources) throw new Error("read fail");
      return origGetItem(k);
    });
    const u = await render(<App />);
    await waitFor(() => expect(u.queryAllByText(/重试/).length).toBeGreaterThanOrEqual(1), { timeout: 6000 });
    failSources = false;
    reads.length = 0;
    await fireEvent.press(u.queryAllByText(/重试/)[0]);
    await waitFor(() => u.getByText("首页最新片"), { timeout: 6000 });
    expect(reads).toContain("luna-video-sources");
    expect(reads).not.toContain("luna-watch-history");
    expect(reads).not.toContain("luna-language");
  });
  it("Low14 首页无豆瓣 chips（B3-30）；分类 chips 触控高>=44 + 选中态 role/state", async () => {
    await seedApp({ "luna-douban-movie-tags": ["热门", "最新"] });
    (globalThis as any).fetch = jest.fn(async (url: string) => {
      const u = unwrapProxyUrl(url);
      if (u.includes("search_subjects")) {
        return res({ subjects: [{ id: "d1", title: "豆瓣片", cover: "", url: "https://movie.douban.com/subject/1", year: 2024 }] });
      }
      return res({
        list: [{ vod_id: 1, vod_name: "首页最新片", vod_pic: "", type_name: "电视剧", vod_year: 2024, vod_play_url: "第1集$https://a.com/1.m3u8" }],
        class: [{ type_id: 1, type_name: "电影" }, { type_id: 2, type_name: "电视剧" }],
      });
    });
    const u = await render(<App />);
    await waitFor(() => u.getByText("豆瓣片"), { timeout: 6000 });
    expect(u.queryByText("热门")).toBeNull(); // 豆瓣标签行已删
    expect(u.queryByLabelText("热门")).toBeNull();
    // chip 触控高/选中态覆盖转到仍用 styles.chip 的分类 chips
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getAllByText("电影").length > 0, { timeout: 6000 });
    const pressable = ["全部", "电影", "电视剧"]
      .flatMap((label) => u.queryAllByLabelText(label))
      .find((n: any) => n.props?.accessibilityState?.selected === true);
    expect(pressable).toBeTruthy();
    if (!pressable) throw new Error("分类 chips 无选中态 pressable");
    const s = flat(pressable.props?.style);
    const hs = pressable.props.hitSlop || {};
    const effH = (s.minHeight || 0) + (hs.top || 0) + (hs.bottom || 0);
    expect(effH).toBeGreaterThanOrEqual(44);
  });
});

// ================= 审查 L：守卫脚本/armClock/注释矛盾 =================
describe("审查 L 静态守卫（守卫脚本用例/armClock 单一 setTimeout/注释清理）", () => {
  it("L-armClock 单一 setTimeout：无 Animated 轮询双保险", () => {
    const src = readSrc("App.tsx");
    const start = src.indexOf("function armClock");
    expect(start).toBeGreaterThanOrEqual(0);
    const body = src.slice(start, src.indexOf("\n}\n", start));
    expect((body.match(/setTimeout/g) || []).length).toBe(1);
    expect(body).not.toMatch(/Animated\.timing|poll/);
  });
  it("L-守卫自测：历史坏写法样本被守卫正则拦住、现行源码干净", () => {
    const guard = /bottom:\s*94\b|bufferingWrapPortrait|top:\s*["']50%["'][\s\S]{0,80}marginTop:\s*52/;
    // 历史样本（2026-12-25 旧写法）必须被拦
    expect(guard.test("bufferingWrapPortrait: { bottom: 94 }")).toBe(true);
    expect(guard.test('wrap: { top: "50%", marginTop: 52 }')).toBe(true);
    // 现行源码不得命中
    expect(guard.test(readSrc("src/Player.tsx"))).toBe(false);
    expect(guard.test(readSrc("src/PlaybackFailure.tsx"))).toBe(false);
  });
  it("L-注释矛盾清理：Player 无旧 pill/居中/同隐同现矛盾注释", () => {
    const src = readSrc("src/Player.tsx");
    expect(src).not.toMatch(/实底 pill|保持中心主钮下方居中|旧 top50%/);
    expect(src).not.toMatch(/chip[^\n]*随控制层同隐同现[^\n]*不悬空|不悬空[^\n]*同隐同现/);
  });
  it("L-注释矛盾清理：landscapeLayout 无 chip 旧公式，字幕 overlay 公式在场", () => {
    const src = readSrc("src/landscapeLayout.ts");
    // Lu 定版删 chip：只禁 chip 旧字段（旧守卫公式含 chipBottom，一并被拦）；
    // zoneH 现为合法几何变量（视频区高），不再禁
    expect(src).not.toMatch(/chipTop|chipBottom/);
    expect(src).toMatch(/subtitleBottom/);
    expect(src).toMatch(/barH \+ 6/);
  });
  it("L-几何单一事实源：Player/骨架均走 playerGeometry/bottomBarMetrics（守护）", () => {
    expect(readSrc("src/Player.tsx")).toMatch(/playerGeometry\(/);
    expect(readSrc("src/PlaybackFailure.tsx")).toMatch(/bottomBarMetrics\(/);
  });
});
