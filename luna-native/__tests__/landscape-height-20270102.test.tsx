// QA 定稿（2027-01-02，CR-20270102-landscape-height-overflow，全套道）。
// 只 QA 写用例，禁止改业务代码；本文件 = 验收标准 + 修前红证据。
// 变更单：~/workspace/ops-system/changes/20270102-landscape-height-overflow.md
// 根因：Player 视频区同一 Yoga 节点先竖后横，竖屏 aspectRatio
// 残留未清，横屏宽 837 反推高 471>屏高 388，底栏溢出屏外、
// 中心钮下偏、顶部黑带。A 方案：横屏显式 {width,height,flex:0}
// +maxHeight 兜底、layer overflow hidden、几何日志补 zone 实测、
// 骨架 PlaybackFailure 同口径显式宽高。
//
// ==== 完成条件 -> 用例映射（Developer 实现须满足，写法不限）====
// H1 横屏视频区合并样式显式 width/height=窗口尺寸（数值，非
//    "100%"/flex 撑满）、flex:0、maxHeight=窗口高、合并样式无
//    aspectRatio；外层 layer overflow:"hidden" 兜底裁溢出。
//    竖屏仍 aspectRatio 16/9（守护不误伤），横->竖恢复竖屏口径
//    且不残留横屏显式宽高。
// H2 横屏几何日志含 zone 实测：feedback 日志「横屏几何」行含
//    zone=<实测宽>x<实测高>（onLayout 实测值，非窗口/geo 冒充：
//    本文件先报 onLayout 837x388 再微调窗口触发重记，日志中
//    必须出现 zone=837x388）。
// H3 骨架横屏同口径：player-skeleton-video 合并样式显式
//    width/height=窗口、flex:0、maxHeight=窗口高、无
//    aspectRatio、overflow hidden（loading/failed 两态）。
//
// ==== 异常用例覆盖表（功能×异常×用例）====
// 旋转   竖->横同节点顺序   H1-竖转横（先竖 aspectRatio 再横显式）
// 旋转   横->竖             H1-横转竖（显式不残留、比例恢复）
// 播放   横屏切集           H1-横屏切集后仍显式钉死
// 播放   横屏换源           H1-横屏换源后仍显式钉死
// 失败   横屏失败页         H1-横屏播放失败页显式钉死
// 内容   2.39/16:9/4:3×fit/fill  H1-内容比例矩阵 6 例（contentFit
//        contain/cover 且 zone 恒=窗口，不随内容比例反推）
// 控件   横屏显隐           H1-控件隐藏/唤回 zone 恒显式
// 日志   zone 实测          H2-几何日志含 zone=837x388
// 骨架   横屏 loading       H3-骨架竖转横 loading 显式
// 骨架   横屏 failed        H3-骨架竖转横 failed 显式
// 骨架   短窗横屏           H3-骨架 700x280 显式不高过窗口
// 证据等级：组件行为+样式契约防退步（同 batch5/export-landscape
// 口径），不宣称真机像素；真机验收 zone=837x388、中心钮
// 194±2dp、底栏完整、2.39 黑边对称差<=2dp（G4，INCONCLUSIVE）。
import { act, cleanup, fireEvent, render } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { Dimensions, StyleSheet } from "react-native";
import * as React from "react";
import * as SafeArea from "react-native-safe-area-context";
import * as ScreenOrientation from "expo-screen-orientation";
import {
  PlayerPage,
  __setBufferSwitchMsForTest,
  __setFirstFrameSwitchMsForTest,
  __setSlowBufferMsForTest,
} from "../src/Player";
import { PlayerSkeletonView } from "../src/PlaybackFailure";
import { __resetOrientationControllerForTest } from "../src/orientation";
import { clearFeedbackLogs, getFeedbackLogs, setFeedbackEnabled } from "../src/feedbackLog";
import { tr, trf } from "../src/i18n";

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
const setWindow = async (width: number, height: number) => {
  await act(async () => {
    Dimensions.set({
      window: { width, height, scale: 2, fontScale: 1 },
      screen: { width, height, scale: 2, fontScale: 1 },
    } as any);
  });
  await flush();
};
const emit = async (ev: string, payload?: any) => {
  await act(async () => {
    (mockListeners[ev] || []).forEach((cb) => cb(payload));
  });
  await flush();
};
const flat = (style: any): Record<string, any> =>
  (StyleSheet.flatten(style) as Record<string, any>) ?? {};

const SOURCES = [
  { id: "s1", name: "源A", api: "https://cms-a.example.com/api", enabled: true, isDefault: true },
  { id: "s2", name: "源B", api: "https://cms-b.example.com/api", enabled: true },
];
const itemFor = (src: "A" | "B") => ({
  id: "cms-601", cmsId: "601", title: "播放测试剧", poster: "", category: "电视剧",
  year: "2024", episodes: 3,
  cmsSourceApi: src === "A" ? SOURCES[0].api : SOURCES[1].api,
  cmsSourceName: src === "A" ? "源A" : "源B",
  episodeUrls: [1, 2, 3].map((n) => `https://${src.toLowerCase()}.com/${n}.m3u8`),
});

// 有状态 harness：切集/换源/比例切换按 App 口径回写 props，
// 同一 PlayerPage 节点不重挂（复现先竖后横同节点顺序）
const renderPlayer = async (opts: { aspect?: "fit" | "fill"; probes?: any } = {}) => {
  const spies = { onSwitchSource: jest.fn(), onAutoSwitch: jest.fn() };
  const Harness = () => {
    const [ep, setEp] = React.useState(1);
    const [src, setSrc] = React.useState<"A" | "B">("A");
    const [aspect, setAspect] = React.useState<"fit" | "fill">(opts.aspect ?? "fit");
    return (
      <PlayerPage
        {...({
          item: itemFor(src), launchTick: 0, selectedEpisode: ep, setSelectedEpisode: setEp,
          lang: "zh-CN",
          t: (k: string) => tr("zh-CN" as any, k),
          tf: (k: string, v: any) => trf("zh-CN" as any, k, v),
          prefs: { autoPlay: false, loopSingle: false, quality: "AUTO", speed: 1, subtitles: false, subtitleUrl: "", aspect },
          setQuality: () => {}, setSpeed: () => {}, setAspect,
          videoSources: SOURCES, adultFilter: true, hideAdultSource: false,
          probes: opts.probes ?? { s2: { status: "ok", ms: 10, streamMs: 10, probedAt: Date.now() } },
          probe: jest.fn(), resumePosition: 0, related: [],
          onClose: () => {},
          onSwitchSource: (s: any, ...rest: any[]) => {
            spies.onSwitchSource(s, ...rest);
            setSrc(s.id === "s2" ? "B" : "A");
          },
          onAutoSwitch: spies.onAutoSwitch,
          onProgress: () => {}, onEndedMark: () => {}, onEpisodePlayed: () => {},
          onOpenRelated: () => {}, onGestureHintShown: () => {}, showToast: jest.fn(),
        } as any)}
      />
    );
  };
  const utils: any = await render(<Harness />);
  await flush();
  return { utils, spies };
};

const settleLock = async () => {
  const l = locks.shift();
  expect(l).toBeDefined();
  await act(async () => { l!.resolve(); });
  await flush();
};
// 真机横屏尺寸（#55 录屏：837x388，溢出高 471）
const LAND_W = 837;
const LAND_H = 388;
const enterLandscape = async (u: any, w = LAND_W, h = LAND_H) => {
  await fireEvent.press(u.getByTestId("player-ctl-fullscreen"));
  await flush();
  await settleLock();
  await setWindow(w, h);
};
const exitLandscape = async (u: any) => {
  await fireEvent.press(u.getByTestId("player-ctl-fullscreen"));
  await flush();
  await settleLock();
  await setWindow(390, 844);
};

const zoneNode = (u: any) => u.getByTestId("player-video-view").parent;
const layerNode = (u: any) => zoneNode(u).parent;
// H1 核心断言：横屏显式钉死（数值宽高=窗口、flex0、maxHeight
// 兜底、无 aspectRatio）+ layer overflow hidden
const expectLandscapeZone = (u: any, w = LAND_W, h = LAND_H) => {
  const zone = flat(zoneNode(u).props.style);
  expect(zone.width).toBe(w);
  expect(zone.height).toBe(h);
  expect(zone.flex).toBe(0);
  expect(zone.maxHeight).toBe(h);
  expect(zone.aspectRatio).toBeUndefined();
  expect(flat(layerNode(u).props.style).overflow).toBe("hidden");
};

const mockInsets = (SafeArea as any).useSafeAreaInsets() as any;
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
  Object.assign(mockInsets, { top: 0, left: 0, bottom: 0, right: 0 });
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

describe("H1 横屏视频区显式钉死（修前红）", () => {
  it("H1-竖转横同节点顺序：竖屏 aspectRatio 在场，转横后显式 837x388+flex0+maxHeight+layer裁溢出、底栏在场", async () => {
    const { utils: u } = await renderPlayer();
    // 先竖：比例样式在场（残留反推的前提，守护）
    expect(flat(zoneNode(u).props.style).aspectRatio).toBeCloseTo(16 / 9, 5);
    await enterLandscape(u);
    expectLandscapeZone(u);
    expect(u.queryByTestId("player-bottom-bar")).not.toBeNull();
    expect(u.queryByTestId("player-below-scroll")).toBeNull();
  });

  it("H1-横转竖：横屏显式钉死，退横恢复 aspectRatio 且不残留显式宽高/maxHeight", async () => {
    const { utils: u } = await renderPlayer();
    await enterLandscape(u);
    expectLandscapeZone(u);
    await exitLandscape(u);
    const zone = flat(zoneNode(u).props.style);
    expect(zone.aspectRatio).toBeCloseTo(16 / 9, 5);
    expect(zone.width).not.toBe(LAND_W);
    expect(zone.height).not.toBe(LAND_H);
    expect(zone.maxHeight).not.toBe(LAND_H);
    expect(u.queryByTestId("player-below-scroll")).not.toBeNull();
  });

  it("H1-横屏切集：选集抽屉切到第2集后 zone 仍显式 837x388 不被新流撑高", async () => {
    const { utils: u } = await renderPlayer();
    await enterLandscape(u);
    await fireEvent.press(u.getByTestId("player-ctl-episodes"));
    await flush();
    await fireEvent.press(u.getByLabelText("第2集"));
    await flush();
    expectLandscapeZone(u);
    expect(u.queryByTestId("player-bottom-bar")).not.toBeNull();
  });

  it("H1-横屏换源：资源抽屉切到源B后 zone 仍显式 837x388", async () => {
    const { utils: u, spies } = await renderPlayer();
    await enterLandscape(u);
    await fireEvent.press(u.getByTestId("player-ctl-sources"));
    await flush();
    await fireEvent.press(u.getByLabelText("源B"));
    await flush();
    expect(spies.onSwitchSource).toHaveBeenCalled();
    expectLandscapeZone(u);
  });

  it("H1-横屏失败页：播放 error 落失败页，zone 仍显式 837x388+layer裁溢出", async () => {
    const { utils: u } = await renderPlayer({ probes: {} });
    await enterLandscape(u);
    await emit("statusChange", { status: "error", error: { message: "boom" } });
    expect(u.queryAllByText("播放失败").length).toBeGreaterThan(0);
    expectLandscapeZone(u);
  });

  // 内容比例矩阵：轨道尺寸报 2.39/16:9/4:3，fit=contain/fill=cover；
  // zone 恒=窗口，不得随内容比例反推高（471 溢出同类）
  const RATIOS: Array<[string, number, number]> = [
    ["2.39:1", 2390, 1000],
    ["16:9", 1920, 1080],
    ["4:3", 1440, 1080],
  ];
  for (const [name, tw, th] of RATIOS) {
    for (const aspect of ["fit", "fill"] as const) {
      it(`H1-内容比例 ${name}×${aspect}：contentFit=${aspect === "fill" ? "cover" : "contain"} 且 zone 显式 837x388`, async () => {
        mockPlayer.availableVideoTracks = [{ size: { width: tw, height: th } }];
        const { utils: u } = await renderPlayer({ aspect });
        await enterLandscape(u);
        await emit("sourceLoad", {});
        expect(u.getByTestId("player-video-view").props.contentFit).toBe(
          aspect === "fill" ? "cover" : "contain",
        );
        expectLandscapeZone(u);
      });
    }
  }

  it("H1-控件显隐：横屏单击隐藏控件、再单击唤回，两态 zone 均显式 837x388", async () => {
    const { utils: u } = await renderPlayer();
    await enterLandscape(u);
    await emit("statusChange", { status: "readyToPlay" });
    expect(u.queryByTestId("player-bottom-bar")).not.toBeNull();
    const tap = async () => {
      const walk = (n: any, out: any[] = []): any[] => {
        if (!n || typeof n !== "object") return out;
        out.push(n);
        (n.children || []).forEach((c: any) => walk(c, out));
        return out;
      };
      const zone = walk(u.container).find(
        (n) => n.props?.onResponderGrant && n.props?.onResponderMove && !n.props?.accessibilityLabel,
      );
      expect(zone).toBeDefined();
      const ts = Date.now();
      const ev = (type: string) => ({
        nativeEvent: {
          locationX: 400, locationY: 194, pageX: 400, pageY: 194, timestamp: ts,
          touches: [{ identifier: 0, locationX: 400, locationY: 194, pageX: 400, pageY: 194 }],
          changedTouches: [{ identifier: 0, locationX: 400, locationY: 194, pageX: 400, pageY: 194 }],
        },
        touchHistory: {
          touchBank: [{
            touchActive: type !== "responderRelease",
            startPageX: 400, startPageY: 194, currentPageX: 400, currentPageY: 194,
            startTimeStamp: ts, currentTimeStamp: ts,
          }],
          numberActiveTouches: type === "responderRelease" ? 0 : 1,
          indexOfSingleActiveTouch: 0,
          mostRecentTimeStamp: ts,
        },
      });
      await fireEvent(zone, "responderGrant", ev("responderGrant"));
      await fireEvent(zone, "responderRelease", ev("responderRelease"));
      await advance(400); // 单击显隐 350ms 落定
    };
    await tap();
    expect(u.queryByTestId("player-bottom-bar")).toBeNull();
    expectLandscapeZone(u);
    await tap();
    expect(u.queryByTestId("player-bottom-bar")).not.toBeNull();
    expectLandscapeZone(u);
  });
});

describe("H2 横屏几何日志含 zone 实测（修前红）", () => {
  it("H2-几何日志含zone=837x388：onLayout 实测进日志，非只记窗口/geo", async () => {
    const { utils: u } = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    // 报 zone 实测布局（真机 Yoga 落定值），再微调窗口宽触发
    // 几何日志重记：无论实现把 zone 记在 onLayout 还是几何
    // effect，日志中都必须出现实测 zone=837x388
    await fireEvent(zoneNode(u), "layout", {
      nativeEvent: { layout: { x: 0, y: 0, width: LAND_W, height: LAND_H } },
    });
    await flush();
    await setWindow(LAND_W - 1, LAND_H);
    await flush();
    const geoLogs = getFeedbackLogs()
      .map((e: any) => String(e.message))
      .filter((m) => m.includes("横屏几何"));
    expect(geoLogs.length).toBeGreaterThanOrEqual(1);
    expect(geoLogs.some((m) => m.includes(`zone=${LAND_W}x${LAND_H}`))).toBe(true);
  });
});

describe("H3 骨架横屏同口径显式宽高（修前红）", () => {
  const renderSkeleton = async (status: "loading" | "failed") => {
    const item: any = {
      id: "cms-701", title: "骨架测试剧", poster: "", category: "电视剧",
      episodes: 30, cmsId: "701",
      cmsSourceApi: "https://cms-a.example.com/api", cmsSourceName: "测试源A",
    };
    const u: any = await render(
      <PlayerSkeletonView
        item={item}
        ep={2}
        status={status}
        phase="fetch"
        startedAt={Date.now()}
        switchDisabled={false}
        t={(k: string) => tr("zh-CN" as any, k)}
        tf={(k: string, v: any) => trf("zh-CN" as any, k, v)}
        onRetry={() => {}}
        onSwitchFastest={() => {}}
        onBack={() => {}}
      />,
    );
    await flush();
    return u;
  };
  const expectSkeletonLandscape = (u: any, w: number, h: number) => {
    const s = flat(u.getByTestId("player-skeleton-video").props.style);
    expect(s.width).toBe(w);
    expect(s.height).toBe(h);
    expect(s.flex).toBe(0);
    expect(s.maxHeight).toBe(h);
    expect(s.aspectRatio).toBeUndefined();
    expect(s.overflow).toBe("hidden");
  };

  it("H3-骨架竖转横loading：竖屏 aspectRatio 在场，转横显式 837x388+flex0+maxHeight", async () => {
    const u = await renderSkeleton("loading");
    expect(flat(u.getByTestId("player-skeleton-video").props.style).aspectRatio)
      .toBeCloseTo(16 / 9, 5);
    await setWindow(LAND_W, LAND_H);
    expectSkeletonLandscape(u, LAND_W, LAND_H);
  });

  it("H3-骨架竖转横failed：失败态转横显式 837x388，不靠 minHeight/比例反推", async () => {
    const u = await renderSkeleton("failed");
    await setWindow(LAND_W, LAND_H);
    expectSkeletonLandscape(u, LAND_W, LAND_H);
  });

  it("H3-骨架短窗横屏700x280：显式 700x280+maxHeight=280 不溢出窗口", async () => {
    await setWindow(700, 280);
    const u = await renderSkeleton("loading");
    expectSkeletonLandscape(u, 700, 280);
  });
});

// =====================================================================
// Round2 盲验整改（2027-01-02，High2+Medium1，只 QA 追加用例）
// R2-H1 geo>窗口：window 700x320/screen 837x388 时 useScreenDims
//   守卫（窗口>=screen 80%）仍取 geo=screen，显式 zone 837x388
//   溢出窗口。验收：screen≠window 时 zone 数值宽高<=窗口、
//   maxWidth=窗口宽、maxHeight=窗口高、flex:0、无 aspectRatio；
//   宽/高单边溢出同样（700x388、837x320）；骨架同口径 max 钉死。
// R2-H2 退横残留同型：横屏显式 height/maxHeight 键在竖屏缺席，
//   同一 Yoga 节点残留值不保证清除（与 aspectRatio 残留同机制）。
//   验收：竖屏非失败态显式 height=maxHeight≈winW*9/16、flex:0
//   （初入竖屏与横转竖均须，换窗宽按公式变防硬编码）；失败态
//   除外（变更单必须保护：失败页 minHeight 居中，不得用 9/16
//   高/maxHeight 封顶失败内容）。
// R2-M1 几何日志守卫/去重/末行一致：zone 已测但与当前窗口不
//   一致（旋转前竖屏实测、窗口已变 zone 未落定）不得记落定行
//   冒充当前几何；末行须与末态窗口+zone 一致；同一落定几何
//   重复触发/中间态后回到原几何不得重复记同一行。zone 未测
//   口径保留（兼容 batch5-round2 L3 窗口转横恰一条），本轮只
//   拦已测不一致与重复落定行。
// =====================================================================
describe("R2-H1 geo大于窗口时zone不溢出窗口（修前红）", () => {
  const setWindowScreen = async (
    winW: number, winH: number, scrW: number, scrH: number,
  ) => {
    await act(async () => {
      Dimensions.set({
        window: { width: winW, height: winH, scale: 2, fontScale: 1 },
        screen: { width: scrW, height: scrH, scale: 2, fontScale: 1 },
      } as any);
    });
    await flush();
  };
  const enterLandscapeDims = async (
    u: any, winW: number, winH: number, scrW: number, scrH: number,
  ) => {
    await fireEvent.press(u.getByTestId("player-ctl-fullscreen"));
    await flush();
    await settleLock();
    await setWindowScreen(winW, winH, scrW, scrH);
  };
  const expectZoneWithinWindow = (u: any, winW: number, winH: number) => {
    const zone = flat(zoneNode(u).props.style);
    expect(typeof zone.width).toBe("number");
    expect(typeof zone.height).toBe("number");
    expect(zone.width).toBeLessThanOrEqual(winW);
    expect(zone.height).toBeLessThanOrEqual(winH);
    expect(zone.maxWidth).toBe(winW);
    expect(zone.maxHeight).toBe(winH);
    expect(zone.flex).toBe(0);
    expect(zone.aspectRatio).toBeUndefined();
    expect(flat(layerNode(u).props.style).overflow).toBe("hidden");
  };

  it("R2-H1-窗口700x320/screen837x388：zone宽高<=窗口且maxWidth/maxHeight=窗口，不套geo溢出", async () => {
    const { utils: u } = await renderPlayer();
    await enterLandscapeDims(u, 700, 320, LAND_W, LAND_H);
    expectZoneWithinWindow(u, 700, 320);
    expect(u.queryByTestId("player-bottom-bar")).not.toBeNull();
  });

  it("R2-H1-宽单边溢出700x388/screen837x388：zone宽<=700且maxWidth=700", async () => {
    const { utils: u } = await renderPlayer();
    await enterLandscapeDims(u, 700, LAND_H, LAND_W, LAND_H);
    expectZoneWithinWindow(u, 700, LAND_H);
  });

  it("R2-H1-高单边溢出837x320/screen837x388：zone高<=320且maxHeight=320", async () => {
    const { utils: u } = await renderPlayer();
    await enterLandscapeDims(u, LAND_W, 320, LAND_W, LAND_H);
    expectZoneWithinWindow(u, LAND_W, 320);
  });

  it("R2-H1-骨架窗口700x320/screen837x388：骨架video宽高<=窗口且maxWidth/maxHeight=窗口", async () => {
    await setWindowScreen(700, 320, LAND_W, LAND_H);
    const item: any = {
      id: "cms-701", title: "骨架测试剧", poster: "", category: "电视剧",
      episodes: 30, cmsId: "701",
      cmsSourceApi: "https://cms-a.example.com/api", cmsSourceName: "测试源A",
    };
    const u: any = await render(
      <PlayerSkeletonView
        item={item}
        ep={2}
        status="loading"
        phase="fetch"
        startedAt={Date.now()}
        switchDisabled={false}
        t={(k: string) => tr("zh-CN" as any, k)}
        tf={(k: string, v: any) => trf("zh-CN" as any, k, v)}
        onRetry={() => {}}
        onSwitchFastest={() => {}}
        onBack={() => {}}
      />,
    );
    await flush();
    const s = flat(u.getByTestId("player-skeleton-video").props.style);
    expect(typeof s.width).toBe("number");
    expect(typeof s.height).toBe("number");
    expect(s.width).toBeLessThanOrEqual(700);
    expect(s.height).toBeLessThanOrEqual(320);
    expect(s.maxWidth).toBe(700);
    expect(s.maxHeight).toBe(320);
    expect(s.flex).toBe(0);
    expect(s.aspectRatio).toBeUndefined();
  });
});

describe("R2-H2 竖屏显式钉死高防退横残留（修前红，失败态除外守护）", () => {
  const expectPortraitPin = (style: Record<string, any>, winW: number) => {
    const pin = (winW * 9) / 16;
    expect(typeof style.height).toBe("number");
    expect(style.height).toBeCloseTo(pin, 1);
    expect(typeof style.maxHeight).toBe("number");
    expect(style.maxHeight).toBeCloseTo(pin, 1);
    expect(style.flex).toBe(0);
  };
  const expectFailureNotPinned = (style: Record<string, any>, winW: number) => {
    const pin = (winW * 9) / 16;
    // 变更单必须保护失败页 minHeight 居中：minHeight 高于 9/16
    // 视频高，且不得被 9/16 的 height/maxHeight 封顶截断
    expect(typeof style.minHeight).toBe("number");
    expect(style.minHeight).toBeGreaterThan(pin);
    if (typeof style.height === "number") {
      expect(Math.abs(style.height - pin)).toBeGreaterThan(1);
    }
    if (typeof style.maxHeight === "number") {
      expect(style.maxHeight).toBeGreaterThan(pin);
    }
    expect(style.aspectRatio).toBeUndefined();
  };
  const renderSkeletonR2 = async (status: "loading" | "failed") => {
    const item: any = {
      id: "cms-701", title: "骨架测试剧", poster: "", category: "电视剧",
      episodes: 30, cmsId: "701",
      cmsSourceApi: "https://cms-a.example.com/api", cmsSourceName: "测试源A",
    };
    const u: any = await render(
      <PlayerSkeletonView
        item={item}
        ep={2}
        status={status}
        phase="fetch"
        startedAt={Date.now()}
        switchDisabled={false}
        t={(k: string) => tr("zh-CN" as any, k)}
        tf={(k: string, v: any) => trf("zh-CN" as any, k, v)}
        onRetry={() => {}}
        onSwitchFastest={() => {}}
        onBack={() => {}}
      />,
    );
    await flush();
    return u;
  };

  it("R2-H2-播放器横转竖：初入竖屏与退横后均显式height/maxHeight≈winW*9/16+flex0，换窗宽按公式", async () => {
    const { utils: u } = await renderPlayer();
    expectPortraitPin(flat(zoneNode(u).props.style), 390);
    await enterLandscape(u);
    expectLandscapeZone(u);
    // 退横到 360 宽（非初入 390）：钉死高须随 winW 公式变，
    // 且横屏 height=388/maxHeight=388 键不得缺席残留
    await fireEvent.press(u.getByTestId("player-ctl-fullscreen"));
    await flush();
    await settleLock();
    await setWindow(360, 800);
    expectPortraitPin(flat(zoneNode(u).props.style), 360);
    expect(u.queryByTestId("player-below-scroll")).not.toBeNull();
  });

  it("R2-H2-播放器失败态除外守护：横屏失败退横后minHeight居中不被9/16封顶", async () => {
    const { utils: u } = await renderPlayer({ probes: {} });
    await enterLandscape(u);
    await emit("statusChange", { status: "error", error: { message: "boom" } });
    expect(u.queryAllByText("播放失败").length).toBeGreaterThan(0);
    // 横屏失败态底栏/全屏钮不渲染，以窗口转竖模拟退横落定
    // （同一节点 height/maxHeight 键缺席的残留场景）
    await setWindow(390, 844);
    expectFailureNotPinned(flat(zoneNode(u).props.style), 390);
  });

  it("R2-H2-骨架退横loading：初入竖屏与横转竖后均显式height/maxHeight≈winW*9/16+flex0", async () => {
    const u = await renderSkeletonR2("loading");
    expectPortraitPin(flat(u.getByTestId("player-skeleton-video").props.style), 390);
    await setWindow(LAND_W, LAND_H);
    const land = flat(u.getByTestId("player-skeleton-video").props.style);
    expect(land.width).toBe(LAND_W);
    expect(land.height).toBe(LAND_H);
    await setWindow(360, 800);
    expectPortraitPin(flat(u.getByTestId("player-skeleton-video").props.style), 360);
  });

  it("R2-H2-骨架失败态除外守护：横转竖failed后minHeight居中不被9/16封顶", async () => {
    const u = await renderSkeletonR2("failed");
    await setWindow(LAND_W, LAND_H);
    await setWindow(390, 844);
    expectFailureNotPinned(flat(u.getByTestId("player-skeleton-video").props.style), 390);
  });
});

describe("R2-M1 几何日志守卫/去重/末行一致（修前红）", () => {
  const geoLogs = () =>
    getFeedbackLogs()
      .map((e: any) => String(e.message))
      .filter((m) => m.includes("横屏几何"));
  const fireZoneLayout = async (u: any, w: number, h: number) => {
    await fireEvent(zoneNode(u), "layout", {
      nativeEvent: { layout: { x: 0, y: 0, width: w, height: h } },
    });
    await flush();
  };

  it("R2-M1-守卫旧实测：竖屏zone实测390x219不得记进横屏几何行，落定后末行窗口与zone一致", async () => {
    const { utils: u } = await renderPlayer();
    await clearFeedbackLogs();
    await fireZoneLayout(u, 390, 219);
    await enterLandscape(u);
    expect(geoLogs().some((m) => m.includes("zone=390x219"))).toBe(false);
    await fireZoneLayout(u, LAND_W, LAND_H);
    const logs = geoLogs();
    expect(logs.length).toBeGreaterThanOrEqual(1);
    expect(logs[logs.length - 1]).toContain(`窗口=${LAND_W}x${LAND_H}`);
    expect(logs[logs.length - 1]).toContain(`zone=${LAND_W}x${LAND_H}`);
    expect(logs.some((m) => m.includes("zone=390x219"))).toBe(false);
  });

  it("R2-M1-末行一致：窗口变700x320而zone未落定时不记不一致行，zone落定后末行=700x320", async () => {
    const { utils: u } = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, LAND_W, LAND_H);
    const settled = geoLogs();
    expect(settled[settled.length - 1]).toContain(`zone=${LAND_W}x${LAND_H}`);
    // 窗口先变、zone onLayout 未落定：不得新增窗口700/zone837
    // 的不一致行，末行仍是上一落定态
    await setWindow(700, 320);
    const mid = geoLogs();
    expect(mid[mid.length - 1]).toContain(`窗口=${LAND_W}x${LAND_H}`);
    expect(mid[mid.length - 1]).toContain(`zone=${LAND_W}x${LAND_H}`);
    expect(
      mid.some((m) => m.includes("窗口=700x320") && m.includes(`zone=${LAND_W}x${LAND_H}`)),
    ).toBe(false);
    await fireZoneLayout(u, 700, 320);
    const logs = geoLogs();
    expect(logs[logs.length - 1]).toContain("窗口=700x320");
    expect(logs[logs.length - 1]).toContain("zone=700x320");
  });

  it("R2-M1-去重：同一落定几何重复触发与中间态后回原几何不重复记同一行", async () => {
    const { utils: u } = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, LAND_W, LAND_H);
    const settledLine = geoLogs().find((m) => m.includes(`zone=${LAND_W}x${LAND_H}`));
    expect(settledLine).toBeDefined();
    // 同尺寸重复 onLayout/窗口事件不新增
    await fireZoneLayout(u, LAND_W, LAND_H);
    await setWindow(LAND_W, LAND_H);
    // 中间态 zone 与窗口不一致（守卫不记），回原几何与已记
    // 落定行完全相同（去重不重记）
    await fireZoneLayout(u, 700, 320);
    await fireZoneLayout(u, LAND_W, LAND_H);
    const logs = geoLogs();
    expect(logs.filter((m) => m === settledLine).length).toBe(1);
    expect(logs.some((m) => m.includes("zone=700x320"))).toBe(false);
    expect(logs[logs.length - 1]).toContain(`zone=${LAND_W}x${LAND_H}`);
  });
});

// =====================================================================
// Round3 盲验整改（2027-01-02，新 High1，只 QA 追加用例）
// R3-H1 失败态键缺席残留封顶：R2-H2 给竖屏播放/骨架 loading
//   钉了 height=maxHeight=winW*9/16，但转失败态后样式只剩
//   minHeight、height/maxHeight 键缺席——同一 Yoga 节点键缺席
//   不保证清除残留（与 aspectRatio/退横残留同机制），残留
//   maxHeight=219.375（390 宽）< 失败 minHeight（≈250）会
//   封顶/截断失败区。R2 失败态守护只在键为数值时查不封顶，
//   漏了键缺席这一支，本轮收紧：失败态必须显式给出数值
//   height 与 maxHeight 覆盖残留，且 maxHeight>=minHeight
//   （失败区不被上一态钉高封顶；仍不得用 9/16 封顶，R2
//   守护继续有效）。三条同节点转换路径：
//   ①播放器竖屏播放（已钉 maxHeight）-> 播放 error 失败态
//   ②骨架竖屏 loading（已钉 maxHeight）-> failed 态
//   ③播放器横屏失败（height/maxHeight=388）-> 退横竖屏失败态
// =====================================================================
describe("R3-H1 失败态显式height/maxHeight覆盖残留不封顶（修前红）", () => {
  const expectFailureExplicitNotCapped = (style: Record<string, any>) => {
    // minHeight 在场（失败区居中口径的前提）
    expect(typeof style.minHeight).toBe("number");
    // 键缺席即红：必须显式数值覆盖上一态残留 height/maxHeight
    expect(typeof style.height).toBe("number");
    expect(typeof style.maxHeight).toBe("number");
    // 显式 maxHeight 不得小于失败 minHeight（不封顶失败区）
    expect(style.maxHeight).toBeGreaterThanOrEqual(style.minHeight);
  };
  const PORTRAIT_PIN = (390 * 9) / 16;

  it("R3-H1-播放器竖屏播放转失败：钉死maxHeight后error落失败态，显式height/maxHeight数值且maxHeight>=minHeight", async () => {
    const { utils: u } = await renderPlayer({ probes: {} });
    // 前提：竖屏播放态已钉 height=maxHeight=390*9/16（残留源）
    const playing = flat(zoneNode(u).props.style);
    expect(playing.height).toBeCloseTo(PORTRAIT_PIN, 1);
    expect(playing.maxHeight).toBeCloseTo(PORTRAIT_PIN, 1);
    // 同一节点转失败态
    await emit("statusChange", { status: "error", error: { message: "boom" } });
    expect(u.queryAllByText("播放失败").length).toBeGreaterThan(0);
    const failed = flat(zoneNode(u).props.style);
    expectFailureExplicitNotCapped(failed);
    // 残留钉高 219.375 小于失败 minHeight，不得继续封顶
    expect(failed.maxHeight).toBeGreaterThan(PORTRAIT_PIN);
  });

  it("R3-H1-骨架loading转failed：钉死maxHeight后转失败态，显式height/maxHeight数值且maxHeight>=minHeight", async () => {
    const item: any = {
      id: "cms-701", title: "骨架测试剧", poster: "", category: "电视剧",
      episodes: 30, cmsId: "701",
      cmsSourceApi: "https://cms-a.example.com/api", cmsSourceName: "测试源A",
    };
    const skeletonEl = (status: "loading" | "failed") => (
      <PlayerSkeletonView
        item={item}
        ep={2}
        status={status}
        phase="fetch"
        startedAt={Date.now()}
        switchDisabled={false}
        t={(k: string) => tr("zh-CN" as any, k)}
        tf={(k: string, v: any) => trf("zh-CN" as any, k, v)}
        onRetry={() => {}}
        onSwitchFastest={() => {}}
        onBack={() => {}}
      />
    );
    const u: any = await render(skeletonEl("loading"));
    await flush();
    // 前提：竖屏 loading 已钉 height=maxHeight=390*9/16（残留源）
    const loading = flat(u.getByTestId("player-skeleton-video").props.style);
    expect(loading.height).toBeCloseTo(PORTRAIT_PIN, 1);
    expect(loading.maxHeight).toBeCloseTo(PORTRAIT_PIN, 1);
    // 同一节点转 failed（rerender 不重挂，Yoga 节点残留场景）
    await u.rerender(skeletonEl("failed"));
    await flush();
    expect(u.queryAllByText("播放失败").length).toBeGreaterThan(0);
    const failed = flat(u.getByTestId("player-skeleton-video").props.style);
    expectFailureExplicitNotCapped(failed);
    expect(failed.maxHeight).toBeGreaterThan(PORTRAIT_PIN);
  });

  it("R3-H1-横屏失败退横：横屏失败钉死388后退竖屏，失败态显式height/maxHeight数值且maxHeight>=minHeight", async () => {
    const { utils: u } = await renderPlayer({ probes: {} });
    await enterLandscape(u);
    await emit("statusChange", { status: "error", error: { message: "boom" } });
    expect(u.queryAllByText("播放失败").length).toBeGreaterThan(0);
    // 前提：横屏失败态 height/maxHeight=388 钉死在场（残留源）
    expectLandscapeZone(u);
    // 横屏失败态底栏/全屏钮不渲染，以窗口转竖模拟退横落定
    // （同 R2-H2 失败守护口径；同一节点键缺席残留场景）
    await setWindow(390, 844);
    expect(u.queryAllByText("播放失败").length).toBeGreaterThan(0);
    expectFailureExplicitNotCapped(flat(zoneNode(u).props.style));
  });
});

// =====================================================================
// Round4 终审整改（2027-01-02，Medium1，只 QA 追加用例）
// R4-M1 失败态 minHeight 残留撑高恢复后竖屏区：R3 给失败态
//   显式 height=minHeight（>9/16 钉高），但恢复播放/loading
//   条目只有 height/maxHeight=winW*9/16、minHeight 键缺席——
//   同一 Yoga 节点键缺席不保证清除残留（与 aspectRatio/退横
//   height/maxHeight 残留同机制），残留 minHeight>钉高会把
//   恢复后的竖屏视频区撑高到失败区高。验收：
//   ①播放器竖屏失败->点重试恢复播放，播放条目 minHeight 显式 0
//     （且 9/16 钉高不退步）；
//   ②横屏条目 minHeight 显式 0（播放器横屏播放/失败两态、
//     骨架竖屏 failed 转横屏，同类条目一并覆盖）；
//   ③骨架 failed->loading，loading 条目 minHeight 显式 0；
//   ④骨架横转竖 content 容器 height 显式覆盖：横屏 content
//     {height:窗口高} 转竖后键缺席残留 388 会钉死内容容器高，
//     竖屏须显式给出 height 覆盖（undefined/auto 清除口径，
//     不得残留横屏数值、不得数值钉死竖屏内容高）。
// =====================================================================
describe("R4-M1 失败minHeight残留撑高恢复区显式清零（修前红）", () => {
  const PORTRAIT_PIN = (390 * 9) / 16;
  const skeletonEl = (status: "loading" | "failed") => (
    <PlayerSkeletonView
      item={{
        id: "cms-701", title: "骨架测试剧", poster: "", category: "电视剧",
        episodes: 30, cmsId: "701",
        cmsSourceApi: "https://cms-a.example.com/api", cmsSourceName: "测试源A",
      } as any}
      ep={2}
      status={status}
      phase="fetch"
      startedAt={Date.now()}
      switchDisabled={false}
      t={(k: string) => tr("zh-CN" as any, k)}
      tf={(k: string, v: any) => trf("zh-CN" as any, k, v)}
      onRetry={() => {}}
      onSwitchFastest={() => {}}
      onBack={() => {}}
    />
  );
  const skeletonVideo = (u: any) =>
    flat(u.getByTestId("player-skeleton-video").props.style);

  it("R4-M1-播放器竖屏失败重试恢复：失败minHeight>钉高，点重试恢复播放后播放条目minHeight显式0", async () => {
    const { utils: u } = await renderPlayer({ probes: {} });
    await emit("statusChange", { status: "error", error: { message: "boom" } });
    expect(u.queryAllByText("播放失败").length).toBeGreaterThan(0);
    // 前提：竖屏失败态 minHeight 在场且高于 9/16 钉高（残留源，
    // 残留即把恢复后视频区撑高到失败区高）
    const failed = flat(zoneNode(u).props.style);
    expect(typeof failed.minHeight).toBe("number");
    expect(failed.minHeight).toBeGreaterThan(PORTRAIT_PIN);
    // 真实重试路径恢复播放（同一节点不重挂）
    await fireEvent.press(u.getByTestId("playback-failure-retry"));
    await flush();
    expect(u.queryAllByText("播放失败").length).toBe(0);
    const recovered = flat(zoneNode(u).props.style);
    // 键缺席即红：播放条目必须显式 minHeight:0 覆盖失败残留
    expect(recovered.minHeight).toBe(0);
    // 守护：恢复后仍 9/16 钉高口径不退步
    expect(recovered.height).toBeCloseTo(PORTRAIT_PIN, 1);
    expect(recovered.maxHeight).toBeCloseTo(PORTRAIT_PIN, 1);
    expect(recovered.flex).toBe(0);
  });

  it("R4-M1-播放器横屏条目：横屏播放与横屏失败两态minHeight均显式0", async () => {
    const { utils: u } = await renderPlayer({ probes: {} });
    await enterLandscape(u);
    expectLandscapeZone(u);
    expect(flat(zoneNode(u).props.style).minHeight).toBe(0);
    await emit("statusChange", { status: "error", error: { message: "boom" } });
    expect(u.queryAllByText("播放失败").length).toBeGreaterThan(0);
    expectLandscapeZone(u);
    expect(flat(zoneNode(u).props.style).minHeight).toBe(0);
  });

  it("R4-M1-骨架failed转loading：失败minHeight>钉高，转loading后条目minHeight显式0", async () => {
    const u: any = await render(skeletonEl("failed"));
    await flush();
    // 前提：竖屏 failed minHeight 在场且高于 9/16 钉高（残留源）
    const failed = skeletonVideo(u);
    expect(typeof failed.minHeight).toBe("number");
    expect(failed.minHeight).toBeGreaterThan(PORTRAIT_PIN);
    // 同一节点转 loading（rerender 不重挂，Yoga 节点残留场景）
    await u.rerender(skeletonEl("loading"));
    await flush();
    expect(u.queryAllByText("播放失败").length).toBe(0);
    const loading = skeletonVideo(u);
    expect(loading.minHeight).toBe(0);
    // 守护：loading 仍 9/16 钉高口径不退步
    expect(loading.height).toBeCloseTo(PORTRAIT_PIN, 1);
    expect(loading.maxHeight).toBeCloseTo(PORTRAIT_PIN, 1);
    expect(loading.flex).toBe(0);
  });

  it("R4-M1-骨架横屏条目：竖屏failed转横屏后minHeight显式0且显式837x388", async () => {
    const u: any = await render(skeletonEl("failed"));
    await flush();
    expect(skeletonVideo(u).minHeight).toBeGreaterThan(PORTRAIT_PIN);
    await setWindow(LAND_W, LAND_H);
    const land = skeletonVideo(u);
    expect(land.width).toBe(LAND_W);
    expect(land.height).toBe(LAND_H);
    expect(land.maxWidth).toBe(LAND_W);
    expect(land.maxHeight).toBe(LAND_H);
    expect(land.flex).toBe(0);
    expect(land.minHeight).toBe(0);
  });

  it("R4-M1-骨架横转竖content容器：横屏height=388在场，转竖height显式覆盖不残留388", async () => {
    const u: any = await render(skeletonEl("loading"));
    await flush();
    await setWindow(LAND_W, LAND_H);
    // 前提：横屏 content 容器 height=窗口高在场（残留源）
    const landContent = flat(u.getByTestId("player-skeleton-content").props.style);
    expect(landContent.height).toBe(LAND_H);
    expect(landContent.flexDirection).toBe("row");
    // 横转竖（换 360 宽防硬编码口径）：同一 content 节点
    await setWindow(360, 800);
    const rawStyle = u.getByTestId("player-skeleton-content").props.style;
    const portrait = flat(rawStyle);
    expect(portrait.flexDirection).toBe("column");
    // 不得残留横屏数值高，也不得数值钉死竖屏内容高（下方区
    // 随内容滚动）；须显式 height 覆盖：合并样式 height 为
    // "auto"，或样式条目显式带 height 键（undefined 清除口径，
    // flatten 可能丢弃 undefined 值故同时查原始条目）
    expect(portrait.height).not.toBe(LAND_H);
    expect(typeof portrait.height).not.toBe("number");
    const rawEntries = (Array.isArray(rawStyle) ? rawStyle : [rawStyle])
      .filter((e: any) => e && typeof e === "object");
    const explicitOverride =
      portrait.height === "auto" ||
      Object.prototype.hasOwnProperty.call(portrait, "height") ||
      rawEntries.some((e: any) =>
        Object.prototype.hasOwnProperty.call(e, "height") &&
        (e.height === undefined || e.height === "auto"));
    expect(explicitOverride).toBe(true);
  });
});

// =====================================================================
// Round5 终审整改（2027-01-02，Medium1，只 QA 追加用例）
// R5-M1 几何日志守卫吞真溢出证据：R2-M1 守卫把已测 zone 与
//   窗口不一致的行一律拦截——真机真溢出 zone=837x471（窗口
//   837x388、宽合高溢 83dp）也永远不进日志，诊断包里查不到
//   溢出实测证据，守卫从防旧实测冒充变成吞证据。验收分三支：
//   ①持续不一致落定：横屏内 zone 实测 837x471 持续不纠正，
//     落定后（延迟约 600ms 或等价确认机制）必须记一行含
//     窗口=837x388 + zone=837x471 + zoneMismatch=1，且同一
//     落定几何重复实测/重复触发去重只记一条；
//   ②瞬时旧实测仍不记（R2 兼容）：不一致实测在落定前被正确
//     实测纠正（旋转旧值、窗口先变 zone 后落定两种），不得
//     记 mismatch 行，末行仍为一致落定几何；
//   ③fit/fill 切换重记几何：aspect 已入日志行与去重元组，
//     横屏内切 fit->fill->fit 须各重记一行对应 aspect，不得
//     因窗口/zone 未变被守卫/去重吞掉。
// R5-M2 竖屏 maxWidth 显式覆盖：横屏条目 maxWidth=窗口宽，
//   竖屏播放/失败、骨架 loading/failed 四条目 maxWidth 键
//   缺席——同一 Yoga 节点键缺席不保证清除残留（与 R3/R4
//   height/maxHeight/minHeight 残留同机制），横屏窄窗（如
//   分屏 500 宽）maxWidth 残留会封顶退横后更宽竖屏的视频区
//   宽。验收：四竖屏条目 maxWidth 显式=当前窗口宽（换窗宽
//   按窗口变防硬编码，横屏 maxWidth 在场为残留前提）。
// =====================================================================
describe("R5-M1 持续不一致落定记mismatch/瞬时不记/fit-fill重记（修前红）", () => {
  const geoLogs = () =>
    getFeedbackLogs()
      .map((e: any) => String(e.message))
      .filter((m) => m.includes("横屏几何"));
  const fireZoneLayout = async (u: any, w: number, h: number) => {
    await fireEvent(zoneNode(u), "layout", {
      nativeEvent: { layout: { x: 0, y: 0, width: w, height: h } },
    });
    await flush();
  };

  it("R5-M1-持续真溢出落定：zone=837x471持续不纠正，落定后记zoneMismatch=1恰一条且重复实测去重", async () => {
    const { utils: u } = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    // 真溢出实测：宽与窗口合、高 471 溢出窗口 388 共 83dp
    await fireZoneLayout(u, LAND_W, 471);
    // 落定前不记（瞬时值不冒充落定几何，R2 口径）
    expect(geoLogs().some((m) => m.includes("zone=837x471"))).toBe(false);
    // 持续不一致落定：延迟约 600ms（或等价确认机制，如同值
    // 二次实测确认）后必须留证，不得被守卫永久吞掉
    await advance(650);
    await fireZoneLayout(u, LAND_W, 471);
    await advance(650);
    const mismatch = geoLogs().filter(
      (m) => m.includes("zone=837x471") && m.includes("zoneMismatch=1"),
    );
    expect(mismatch.length).toBe(1);
    expect(mismatch[0]).toContain(`窗口=${LAND_W}x${LAND_H}`);
    // 去重：同落定几何重复实测/同窗口重复触发不重记
    await fireZoneLayout(u, LAND_W, 471);
    await setWindow(LAND_W, LAND_H);
    await advance(1000);
    expect(
      geoLogs().filter(
        (m) => m.includes("zone=837x471") && m.includes("zoneMismatch=1"),
      ).length,
    ).toBe(1);
  });

  it("R5-M1-瞬时旧实测不记：不一致实测落定前被正确实测纠正，不记mismatch行末行一致", async () => {
    const { utils: u } = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    // 旋转瞬间旧实测（竖屏值）短暂在场，落定前纠正为横屏值
    await fireZoneLayout(u, 390, 219);
    await advance(100);
    await fireZoneLayout(u, LAND_W, LAND_H);
    await advance(1000);
    const logs = geoLogs();
    expect(logs.some((m) => m.includes("zone=390x219"))).toBe(false);
    expect(logs.some((m) => m.includes("zoneMismatch=1"))).toBe(false);
    expect(logs[logs.length - 1]).toContain(`窗口=${LAND_W}x${LAND_H}`);
    expect(logs[logs.length - 1]).toContain(`zone=${LAND_W}x${LAND_H}`);
  });

  it("R5-M1-瞬时窗口先变不记：窗口变700x320后zone落定前纠正，不记不一致行末行=700x320", async () => {
    const { utils: u } = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, LAND_W, LAND_H);
    // 窗口先变、zone 旧实测短暂不一致，落定前 zone 纠正
    await setWindow(700, 320);
    await advance(100);
    await fireZoneLayout(u, 700, 320);
    await advance(1000);
    const logs = geoLogs();
    expect(logs.some((m) => m.includes("zoneMismatch=1"))).toBe(false);
    expect(
      logs.some((m) => m.includes("窗口=700x320") && m.includes(`zone=${LAND_W}x${LAND_H}`)),
    ).toBe(false);
    expect(logs[logs.length - 1]).toContain("窗口=700x320");
    expect(logs[logs.length - 1]).toContain("zone=700x320");
  });

  it("R5-M1-fit/fill切换重记：横屏fit落定后切fill再切回fit，各重记一行对应aspect", async () => {
    const { utils: u } = await renderPlayer();
    await clearFeedbackLogs();
    await enterLandscape(u);
    await fireZoneLayout(u, LAND_W, LAND_H);
    const fitSettled = geoLogs().filter(
      (m) => m.includes(`zone=${LAND_W}x${LAND_H}`) && m.includes("aspect=fit"),
    );
    expect(fitSettled.length).toBe(1);
    const before = geoLogs().length;
    // 真实路径：更多抽屉内适应/填充切换（窗口/zone 不变，
    // 仅 aspect 变，几何日志须重记不得被去重吞掉）
    await fireEvent.press(u.getByLabelText("更多"));
    await flush();
    await fireEvent.press(u.getByLabelText("适应"));
    await flush();
    expect(u.getByTestId("player-video-view").props.contentFit).toBe("cover");
    let logs = geoLogs();
    expect(logs.length).toBe(before + 1);
    expect(logs[logs.length - 1]).toContain(`zone=${LAND_W}x${LAND_H}`);
    expect(logs[logs.length - 1]).toContain("aspect=fill");
    await fireEvent.press(u.getByLabelText("填充"));
    await flush();
    expect(u.getByTestId("player-video-view").props.contentFit).toBe("contain");
    logs = geoLogs();
    expect(logs.length).toBe(before + 2);
    expect(logs[logs.length - 1]).toContain(`zone=${LAND_W}x${LAND_H}`);
    expect(logs[logs.length - 1]).toContain("aspect=fit");
  });
});

describe("R5-M2 竖屏maxWidth显式覆盖横屏残留（修前红）", () => {
  const skeletonEl = (status: "loading" | "failed") => (
    <PlayerSkeletonView
      item={{
        id: "cms-701", title: "骨架测试剧", poster: "", category: "电视剧",
        episodes: 30, cmsId: "701",
        cmsSourceApi: "https://cms-a.example.com/api", cmsSourceName: "测试源A",
      } as any}
      ep={2}
      status={status}
      phase="fetch"
      startedAt={Date.now()}
      switchDisabled={false}
      t={(k: string) => tr("zh-CN" as any, k)}
      tf={(k: string, v: any) => trf("zh-CN" as any, k, v)}
      onRetry={() => {}}
      onSwitchFastest={() => {}}
      onBack={() => {}}
    />
  );

  it("R5-M2-播放器竖屏播放/失败：初入竖屏与横转竖(360宽)播放、失败两态maxWidth显式=窗口宽", async () => {
    const { utils: u } = await renderPlayer({ probes: {} });
    // 初入竖屏播放条目
    expect(flat(zoneNode(u).props.style).maxWidth).toBe(390);
    await enterLandscape(u);
    // 前提：横屏 maxWidth=837 在场（退横残留源）
    expect(flat(zoneNode(u).props.style).maxWidth).toBe(LAND_W);
    // 退横到 360 宽（非初入 390，防硬编码）：播放条目显式覆盖
    await fireEvent.press(u.getByTestId("player-ctl-fullscreen"));
    await flush();
    await settleLock();
    await setWindow(360, 800);
    const playing = flat(zoneNode(u).props.style);
    expect(playing.maxWidth).toBe(360);
    // 守护：竖屏钉高口径不退步
    expect(playing.height).toBeCloseTo((360 * 9) / 16, 1);
    expect(playing.minHeight).toBe(0);
    // 同一节点转竖屏失败：失败条目同样显式 maxWidth=窗口宽
    await emit("statusChange", { status: "error", error: { message: "boom" } });
    expect(u.queryAllByText("播放失败").length).toBeGreaterThan(0);
    const failed = flat(zoneNode(u).props.style);
    expect(failed.maxWidth).toBe(360);
    expect(failed.maxHeight).toBeGreaterThanOrEqual(failed.minHeight);
  });

  it("R5-M2-骨架竖屏loading/failed：横转竖(360宽)loading与failed两态maxWidth显式=窗口宽", async () => {
    const u: any = await render(skeletonEl("loading"));
    await flush();
    // 初入竖屏 loading 条目
    expect(flat(u.getByTestId("player-skeleton-video").props.style).maxWidth).toBe(390);
    await setWindow(LAND_W, LAND_H);
    // 前提：横屏 maxWidth=837 在场（退横残留源）
    expect(flat(u.getByTestId("player-skeleton-video").props.style).maxWidth).toBe(LAND_W);
    await setWindow(360, 800);
    const loading = flat(u.getByTestId("player-skeleton-video").props.style);
    expect(loading.maxWidth).toBe(360);
    expect(loading.height).toBeCloseTo((360 * 9) / 16, 1);
    expect(loading.minHeight).toBe(0);
    // 同一节点转 failed：失败条目同样显式 maxWidth=窗口宽
    await u.rerender(skeletonEl("failed"));
    await flush();
    expect(u.queryAllByText("播放失败").length).toBeGreaterThan(0);
    const failed = flat(u.getByTestId("player-skeleton-video").props.style);
    expect(failed.maxWidth).toBe(360);
    expect(failed.maxHeight).toBeGreaterThanOrEqual(failed.minHeight);
  });
});
