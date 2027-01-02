// QA 定稿（2027-01-01，第五批整改轮2，Reviewer Medium 2 + Low 2）。
// 只 QA 写用例，禁止改业务代码；本文件 = 验收标准 + 修前红/绿证据。
// 变更单：~/workspace/ops-system/changes/20270101-batch5-geometry.md
// 轮1契约见 batch5-geometry-20270101.test.ts，本文件补轮2四条：
//
// M2 遮罩 armed + 3 秒安全阀（轮1零行为用例）：行为测试驱动真实
//    PlayerPage + 真实 orientationController，只 mock 方向锁
//    lockAsync（手动 deferred）与窗口尺寸 Dimensions.set。
//    armed 不可直接观测，以其可观测后果判定：pending 后锁确认但
//    窗口未落定仍盖罩 = armed 已置位；窗口落定撤罩；窗口永不
//    落定 3 秒安全阀撤罩（2999ms 仍盖、+1ms 撤）；锁失败回滚
//    后立即撤罩且 armed 清除（随后宽窗 mismatch 不得复盖）。
// M1 分屏宽窗（desired 竖屏、窗口宽>高）：下方区不得被隐藏、
//    不得套横屏 videoZone 样式、不得套 screen 几何。下方区/遮罩
//    行为测试；screen 几何无直接可观测面，用守卫求值契约：
//    把下方区显隐守卫、videoZoneLandscape 守卫、screen 几何
//    候选判定（useScreenDims 或等价布尔定义）抽出，在分屏状态
//    （windowLandscape=true, desired=false, pending=false,
//    armed=false）与真横屏状态（全 true）下求值。布局判定同时
//    考虑窗口与意图、或各守卫分别考虑意图，等价写法均可过；
//    只看窗口（轮1现状）在分屏状态求值为横屏 = 红。退横过渡期
//    （desired 已竖、窗口仍横、armed 在途）遮罩必须覆盖横躺帧，
//    窗口落定竖屏后撤罩且下方区恢复。
// L3 横屏几何日志双记：行为计数——窗口转横后 feedback 日志中
//    「横屏几何」只落一条（单 effect 合并或去重均可，轮1两
//    effect 各记一条 = 红）。日志内容字段不锁，只锁条数。
// L4 骨架横屏 minHeight:320 短窗溢出：行为样式断言——短窗
//    横屏（700x280）骨架 video 合并样式 minHeight 不得超过
//    窗口高（删除下限或 Math.min(320, height) 动态钳制均可）；
//    常规横屏仍撑满防删过头（2027-01-02 骨架横屏显式钉死
//    supersede 旧 flex/100% 口径：显式数值宽高=窗口、flex:0、
//    maxHeight=窗口高、overflow hidden、无 aspectRatio）。
// 证据等级：行为/样式契约防退步，不宣称真机像素；分屏/折叠
// 真机形态以真机验收为准。
import { act, cleanup, fireEvent, render } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { Dimensions, StyleSheet } from "react-native";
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

declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");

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
// 方向锁手动 deferred 队列：每次 lockAsync 调用入队，测试决定落定/失败
let locks: Array<{ resolve: () => void; reject: (e: any) => void }> = [];

const flush = async (rounds = 8) => {
  for (let i = 0; i < rounds; i++) await act(async () => { await Promise.resolve(); });
};
const advance = async (ms: number) => {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  await flush();
};
const setWindow = async (width: number, height: number, screen = { width, height }) => {
  await act(async () => {
    Dimensions.set({
      window: { width, height, scale: 2, fontScale: 1 },
      screen: { width: screen.width, height: screen.height, scale: 2, fontScale: 1 },
    } as any);
  });
  await flush();
};

const SOURCES = [
  { id: "s1", name: "源A", api: "https://cms-a.example.com/api", enabled: true, isDefault: true },
  { id: "s2", name: "源B", api: "https://cms-b.example.com/api", enabled: true },
];
const renderPlayer = async () => {
  const item: any = {
    id: "cms-601", cmsId: "601", title: "播放测试剧", poster: "", category: "电视剧",
    year: "2024", episodes: 3, cmsSourceApi: SOURCES[0].api, cmsSourceName: "源A",
    episodeUrls: [1, 2, 3].map((n) => `https://a.com/${n}.m3u8`),
  };
  const utils: any = await render(
    <PlayerPage
      {...({
        item, launchTick: 0, selectedEpisode: 1, setSelectedEpisode: () => {},
        lang: "zh-CN",
        t: (k: string) => tr("zh-CN" as any, k),
        tf: (k: string, v: any) => trf("zh-CN" as any, k, v),
        prefs: { autoPlay: false, loopSingle: false, quality: "AUTO", speed: 1, subtitles: false, subtitleUrl: "" },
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
const mask = (u: any) => u.queryByTestId("orientation-transition");
const below = (u: any) => u.queryByTestId("player-below-scroll");
const pressFullscreen = async (u: any) => {
  await fireEvent.press(u.getByTestId("player-ctl-fullscreen"));
  await flush();
};
const settleLock = async (ok: boolean) => {
  const l = locks.shift();
  expect(l).toBeDefined();
  await act(async () => { if (ok) l!.resolve(); else l!.reject(new Error("lock failed")); });
  await flush();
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

// ---------- M2 armed / 落定清除 / 安全阀 / 回滚 ----------
describe("B5R2-M2 过渡遮罩armed置位、落定清除、3秒安全阀、锁失败回滚", () => {
  it("M2a pending置位armed：锁确认但窗口未落定仍盖罩，窗口落定横屏即撤罩", async () => {
    const u = await renderPlayer();
    expect(mask(u)).toBeNull();
    expect(below(u)).not.toBeNull();
    await pressFullscreen(u); // desired=横，lock 在途 pending
    expect(mask(u)).not.toBeNull();
    await settleLock(true); // 锁确认，pending 结束，窗口仍竖屏未落定
    // pending 已结束仍盖罩 => armed 已在 pending 期置位且未被误清
    expect(mask(u)).not.toBeNull();
    await setWindow(844, 390); // 窗口落定与目标一致
    expect(mask(u)).toBeNull();
    expect(below(u)).toBeNull(); // 真横屏下方区隐藏（守护）
  });

  it("M2b 窗口永不落定：3秒安全阀撤罩（2999ms仍盖、满3秒撤）", async () => {
    const u = await renderPlayer();
    await pressFullscreen(u);
    await settleLock(true); // desired=横，窗口仍竖，armed 在途
    expect(mask(u)).not.toBeNull();
    await advance(2999);
    expect(mask(u)).not.toBeNull(); // 安全阀未提前触发
    await advance(1);
    expect(mask(u)).toBeNull(); // 满 3 秒撤罩，不永久盖住画面
    // 撤罩后布局随窗口（竖屏）同向，下方区在场不横躺
    expect(below(u)).not.toBeNull();
  });

  it("M2c 锁失败回滚清armed：立即撤罩，随后宽窗mismatch不复盖", async () => {
    const u = await renderPlayer();
    await pressFullscreen(u);
    expect(mask(u)).not.toBeNull();
    await settleLock(false); // 回滚 desired=竖=窗口竖
    expect(mask(u)).toBeNull(); // 立即撤，不等安全阀
    // armed 若残留，宽窗（desired竖、窗口宽>高 mismatch）会复盖
    await setWindow(700, 400);
    expect(mask(u)).toBeNull();
  });
});

// ---------- M1 分屏宽窗 + 退横过渡 ----------
describe("B5R2-M1 分屏宽窗desired竖屏下方区不隐藏、退横遮罩覆盖", () => {
  it("M1a 分屏宽窗（desired竖、窗口700x400、screen横屏近全屏）下方区在场且无遮罩", async () => {
    // screen 横屏近全屏：轮1 useScreenDims 校验（窗口>=screen 80%）
    // 在此形态下成立，正是「可能套 screen 几何」的触发面
    await setWindow(700, 400, { width: 844, height: 390 });
    const u = await renderPlayer();
    expect(mask(u)).toBeNull(); // 非过渡期不误盖（守护）
    expect(below(u)).not.toBeNull(); // desired 竖屏下方区不得被隐藏
  });

  it("M1b 退横过渡期遮罩覆盖横躺帧，窗口落定竖屏撤罩且下方区恢复", async () => {
    const u = await renderPlayer();
    await pressFullscreen(u);
    await settleLock(true);
    await setWindow(844, 390);
    expect(mask(u)).toBeNull();
    expect(below(u)).toBeNull();
    await pressFullscreen(u); // 退横 desired=竖，lock 在途
    expect(mask(u)).not.toBeNull();
    await settleLock(true); // 锁确认竖，窗口仍横未落定
    // 布局可能已随意图翻竖（横躺帧），遮罩必须仍覆盖
    expect(mask(u)).not.toBeNull();
    await setWindow(390, 844); // 窗口落定竖屏
    expect(mask(u)).toBeNull();
    expect(below(u)).not.toBeNull();
  });
});

// ---------- M1 守卫求值契约（screen 几何无可观测面） ----------
describe("B5R2-M1c 布局守卫同时考虑意图（下方区/videoZone/screen几何求值契约）", () => {
  const playerSrc: string = fs.readFileSync(
    path.join(__dirname, "..", "src/Player.tsx"), "utf8",
  );
  const clean = playerSrc
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  const defs: Record<string, string> = {};
  for (const m of clean.matchAll(/const\s+([A-Za-z_$][\w$]*)\s*=\s*([^;]+);/g)) {
    defs[m[1]] = m[2].trim();
  }
  type State = Record<string, boolean>;
  // 布尔守卫求值：数值比较按场景前提代入（分屏/真横屏下 screen
  // 横屏、窗口近全屏均成立，取 true）；未知标识符展开 const 定义；
  // 仍无法判定返回 null（断言处按不满足处理并暴露表达式）
  const evalBool = (expr: string, state: State, depth = 0): boolean | null => {
    let e = expr
      .replace(/\bNumber\.isFinite\([^)]*\)/g, "true")
      .replace(/orient\.desired/g, "desiredLandscape")
      .replace(/orient\.landscape/g, "landscape")
      .replace(/orient\.pending/g, "pending")
      .replace(/windowWidth\s*>\s*windowHeight/g, "windowLandscape")
      .replace(/(?<![\w.])width\s*>\s*height(?![\w.])/g, "windowLandscape")
      .replace(/[\w.]+(?:\s*\*\s*[\d.]+)?\s*(?:>=|<=)\s*[\w.]+(?:\s*\*\s*[\d.]+)?/g, "true")
      .replace(/[\w]+\.[\w]+\s*>\s*[\w]+\.[\w]+/g, "true");
    // 标识符 === / !== 标识符 先算
    e = e.replace(
      /(!?[A-Za-z_$][\w$]*)\s*(===|!==)\s*(!?[A-Za-z_$][\w$]*)/g,
      (whole, a, op, b) => {
        const va = evalBool(a, state, depth + 1);
        const vb = evalBool(b, state, depth + 1);
        if (va === null || vb === null) return whole;
        return String(op === "===" ? va === vb : va !== vb);
      },
    );
    const ids = e.match(/[A-Za-z_$][\w$]*/g) || [];
    for (const id of ids) {
      if (id === "true" || id === "false") continue;
      if (id in state) {
        e = e.replace(new RegExp(`\\b${id}\\b`, "g"), String(state[id]));
      } else if (depth < 3 && defs[id] && /^[!()&| \w.]+$/.test(defs[id])) {
        const v = evalBool(defs[id], state, depth + 1);
        if (v === null) return null;
        e = e.replace(new RegExp(`\\b${id}\\b`, "g"), String(v));
      } else {
        return null;
      }
    }
    if (!/^[!()&| \t\ntruefals]+$/.test(e)) return null;
    const tokens = e.match(/true|false|&&|\|\||!|\(|\)/g) || [];
    let pos = 0;
    const parseOr = (): boolean => {
      let v = parseAnd();
      while (tokens[pos] === "||") { pos++; const r = parseAnd(); v = v || r; }
      return v;
    };
    const parseAnd = (): boolean => {
      let v = parseUnary();
      while (tokens[pos] === "&&") { pos++; const r = parseUnary(); v = v && r; }
      return v;
    };
    const parseUnary = (): boolean => {
      if (tokens[pos] === "!") { pos++; return !parseUnary(); }
      if (tokens[pos] === "(") { pos++; const v = parseOr(); pos++; return v; }
      return tokens[pos++] === "true";
    };
    const v = parseOr();
    return pos === tokens.length ? v : null;
  };
  const withLayout = (base: State): State => {
    const v = defs.layoutLandscape
      ? evalBool(defs.layoutLandscape, base)
      : null;
    return { ...base, layoutLandscape: v ?? base.windowLandscape };
  };
  const SPLIT = withLayout({
    windowLandscape: true, desiredLandscape: false, desired: false,
    landscape: false, pending: false, transitionMaskArmed: false,
    armed: false, error: false, failed: false,
  });
  const TRUE_LANDSCAPE = withLayout({
    windowLandscape: true, desiredLandscape: true, desired: true,
    landscape: true, pending: false, transitionMaskArmed: false,
    armed: false, error: false, failed: false,
  });
  const belowCond = (): string => {
    const at = clean.indexOf('testID="player-below-scroll"');
    expect(at).toBeGreaterThanOrEqual(0);
    const guards = [...clean.slice(0, at).matchAll(/\{([^{}]*?)\?\s*\(/g)];
    expect(guards.length).toBeGreaterThanOrEqual(1);
    return guards[guards.length - 1][1];
  };
  const videoLandscapeGuard = (): string => {
    const guards = [...clean.matchAll(/([^,{}]*?)\?\s*styles\.videoZoneLandscape/g)];
    expect(guards.length).toBeGreaterThanOrEqual(1);
    return guards[guards.length - 1][1].replace(/^[\s[]+/, "");
  };
  const screenGeoCond = (): string => {
    // useScreenDims 或等价命名：含 screenDims 且为布尔合取的定义
    const candidates = Object.entries(defs).filter(
      ([, expr]) => expr.includes("screenDims") && expr.includes("&&") && !expr.includes("?"),
    );
    expect(candidates.length).toBeGreaterThanOrEqual(1);
    return candidates[0][1];
  };

  it("分屏宽窗desired竖：下方区守卫为真、横屏样式守卫为假、screen几何判定为假", () => {
    expect(evalBool(belowCond(), SPLIT)).toBe(true);
    expect(evalBool(videoLandscapeGuard(), SPLIT)).toBe(false);
    expect(evalBool(screenGeoCond(), SPLIT)).toBe(false);
  });
  it("真横屏desired横：下方区守卫为假、横屏样式守卫为真、screen几何判定为真（防一刀切竖屏）", () => {
    expect(evalBool(belowCond(), TRUE_LANDSCAPE)).toBe(false);
    expect(evalBool(videoLandscapeGuard(), TRUE_LANDSCAPE)).toBe(true);
    expect(evalBool(screenGeoCond(), TRUE_LANDSCAPE)).toBe(true);
  });
});

// ---------- L3 几何日志只记一处 ----------
describe("B5R2-L3 横屏几何日志只记一条", () => {
  it("窗口转横后feedback日志「横屏几何」恰一条（单effect或去重）", async () => {
    const u = await renderPlayer();
    void u;
    await clearFeedbackLogs();
    await setWindow(844, 390);
    const geoLogs = getFeedbackLogs().filter((e: any) =>
      String(e.message).includes("横屏几何"),
    );
    expect(geoLogs.length).toBe(1);
  });
});

// ---------- L4 骨架横屏短窗不溢出 ----------
describe("B5R2-L4 骨架横屏minHeight短窗不溢出", () => {
  const renderSkeleton = async () => {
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
    return u;
  };
  it("短窗横屏700x280骨架video合并样式minHeight不超过窗口高", async () => {
    await setWindow(700, 280);
    const u = await renderSkeleton();
    const flat: any = StyleSheet.flatten(
      u.getByTestId("player-skeleton-video").props.style,
    );
    expect(flat.minHeight ?? 0).toBeLessThanOrEqual(280);
  });
  it("常规横屏844x390骨架video仍显式钉死撑满（数值宽高=窗口+flex0+maxHeight，防删过头）", async () => {
    await setWindow(844, 390);
    const u = await renderSkeleton();
    const flat: any = StyleSheet.flatten(
      u.getByTestId("player-skeleton-video").props.style,
    );
    // 2027-01-02 显式钉死契约（supersede 旧 flex/100% 撑满口径）：
    // 骨架无 geo/screen 口径，显式数值宽高=窗口 844x390 钉死全屏、
    // flex:0、maxHeight 同高兜底、overflow hidden 裁溢出、无
    // aspectRatio 残留反推（旧口径 flex:1/100% 与新实现互斥）。
    expect(flat.width).toBe(844);
    expect(flat.height).toBe(390);
    expect(flat.flex).toBe(0);
    expect(flat.maxHeight).toBe(390);
    expect(flat.overflow).toBe("hidden");
    expect(flat.aspectRatio).toBeUndefined();
  });
});
