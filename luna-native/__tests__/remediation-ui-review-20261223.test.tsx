// QA 用例（测试先行，2026-12-23 UI Medium×3 + Review M1 + Low 整改）
// 只 QA 改用例，不改业务代码。断言即验收标准，修前应红、修后转绿
// （守卫类 Low 由 QA 在 ui-tokens-margin-guard 内落地，见文末元断言）：
//
// UI Medium① Player 失败态手势失效：双击 seek / 长按倍速 / 竖滑
//   亮度·音量 / 横滑拖进度在失败态全部无响应（无副作用、无 HUD）。
//   契约在手势处理器层：遮罩 plain View 不阻断父 PanResponder，
//   且手势可能在报错前已开始（长按计时跨报错不得触发 2 倍速），
//   故只靠遮罩吞触摸不算过；重试/顶栏返回仍可点（保护基线）。
// UI Medium② Player 失败层海报压暗背景与骨架一致：
//   testID="player-failure-poster" 内含 item.poster 图 + rgba(0,0,0,0.55)
//   压暗层；无海报时同骨架 fallback（首字+源名）+压暗，不崩不死黑。
// UI Medium③ 骨架转圈 large 白色统一（同 Player 缓冲转圈）：
//   size="large"、color 白（textOnMedia/onPurple 恒 #FFFFFF）。
// Review M1 Profile radiogroup 子项：豆瓣展示类型「电影/电视剧」
//   accessibilityRole="radio" + accessibilityState.checked 随选中态。
// Low：失败播报单通道——骨架失败与 Player 失败各自只走一条通道
//   （announceForAccessibility 恰一次 XOR 标题 accessibilityLiveRegion），
//   不得双通道重复播报；骨架转圈 accessibilityLabel=t("loading")。
// Low：Profile 添加钮 accessibilityRole="button"；选集分页 chip
//   （骨架/Player 下方/Detail 三处同类）role="button"+
//   accessibilityState.selected 随当前页，点按切页照常。
// Low（守卫，QA 落地）：边距守卫锁 gridCell paddingHorizontal=5
//   （11+5=16 公式另一半）+ searchResultsHead=16；token 守卫递归
//   src 子目录（新子目录文件不得逃逸 hex/rgba 扫描）。
import { act, cleanup, fireEvent, render } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { AccessibilityInfo, StyleSheet, Text } from "react-native";
import { PlayerPage } from "../src/Player";
import { PlayerSkeletonView } from "../src/PlaybackFailure";
import { DetailPage } from "../src/Detail";
import { RecommendPage, SubpageShell } from "../src/Profile";
import { tr, trf } from "../src/i18n";
import { darkTokens } from "../src/theme";
import { makeCtx } from "./ctx-fixture";
declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);
const mockSetBrightness = jest.fn(async (_v: number) => {});
jest.mock("expo-brightness", () => ({
  getBrightnessAsync: async () => 0.8,
  setBrightnessAsync: (v: number) => mockSetBrightness(v),
  useSystemBrightnessAsync: async () => {},
}));

const mockListeners: Record<string, Array<(p: any) => void>> = {};
const mockPlayer: any = {
  currentTime: 50, duration: 100, bufferedPosition: 0, volume: 0.5,
  muted: false, playbackRate: 1, loop: false, maxResolution: null,
  subtitleTrack: null, availableVideoTracks: [], availableSubtitleTracks: [],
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

const POSTER = "https://img.example.com/702.jpg";
const M3U8 = (n: number) => `https://cdn.example.com/${n}/index.m3u8`;
const baseItem: any = {
  id: "cms-702", title: "整改测试剧", poster: POSTER, category: "电视剧",
  rating: "", year: "2026", currentUpdate: "更新第3集", description: "",
  genre: [], cast: [], episodes: 3, currentEpisode: 1, progress: 0,
  episodeUrls: [M3U8(1), M3U8(2), M3U8(3)],
  episodeNames: ["第1集", "第2集", "第3集"], videoUrl: M3U8(1),
  cmsId: "702", cmsSourceApi: "https://cms.example.com/api", cmsSourceName: "测试源",
};
const renderPlayer = async (over: any = {}) => {
  const spies = { onClose: jest.fn(), showToast: jest.fn() };
  const item = { ...baseItem, ...(over.item || {}) };
  const { item: _i, ...rest } = over;
  const utils = await render(
    <PlayerPage
      item={item} selectedEpisode={1} setSelectedEpisode={jest.fn()}
      lang="zh-CN"
      t={(k: string) => tr("zh-CN", k)} tf={(k: string, v: any) => trf("zh-CN", k, v)}
      prefs={{ autoPlay: false, loopSingle: false, quality: "720P", speed: 1, subtitles: false, subtitleUrl: "" }}
      setQuality={jest.fn()} setSpeed={jest.fn()}
      videoSources={[{ id: "s1", name: "测试源", api: "https://cms.example.com/api", enabled: true, isDefault: true }] as any}
      adultFilter={false} hideAdultSource={false} probes={{}} probe={jest.fn()}
      resumePosition={0} related={[]} onClose={spies.onClose}
      onSwitchSource={jest.fn()} onProgress={jest.fn()} onEndedMark={jest.fn()}
      onEpisodePlayed={jest.fn()} onOpenRelated={jest.fn()}
      onGestureHintShown={jest.fn()} showToast={spies.showToast}
      myWatchlist={[]} onToggleWatchlist={jest.fn()}
      {...rest}
    />,
  );
  return { utils, ...spies };
};
const emitError = async () => {
  await act(async () => {
    (mockListeners["statusChange"] || []).forEach((cb) => cb({ status: "error" }));
  });
};
// 手势层 = 带 onResponderGrant 且非进度条（无 accessibilityLabel）的 View
// （同 p1-interaction）；失败态若开发摘除 panHandlers 则为 undefined，
// 视为手势已失效、只断言无副作用。
const gestureZone = (utils: any) => {
  const hits: any[] = [];
  const walk = (n: any) => {
    if (!n || typeof n !== "object") return;
    if (n.props?.onResponderGrant && n.props?.onResponderMove && !n.props?.accessibilityLabel) hits.push(n);
    (n.children || []).forEach(walk);
  };
  walk(utils.container);
  return hits[0];
};
const touch = async (zone: any, type: string, x: number, y: number) => {
  if (!zone) return;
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
const tap = async (zone: any, x: number, y = 200) => {
  await touch(zone, "responderGrant", x, y);
  await touch(zone, "responderRelease", x, y);
};
const descendants = (node: any, out: any[] = []): any[] => {
  if (!node || typeof node !== "object") return out;
  out.push(node);
  (node.children || []).forEach((c: any) => descendants(c, out));
  return out;
};
const renderSkeleton = (extra: any = {}) =>
  render(
    <PlayerSkeletonView
      item={baseItem} ep={1} status="failed" phase="switch"
      startedAt={Date.now()} switchDisabled={false}
      t={(k: string) => tr("zh-CN" as any, k)}
      tf={(k: string, v: any) => trf("zh-CN" as any, k, v)}
      onRetry={() => {}} onSwitchFastest={() => {}} onBack={() => {}}
      onOpenSources={() => {}} onToggleLandscape={() => {}}
      onSelectEpisode={() => {}}
      {...extra}
    />,
  );

beforeEach(() => {
  mockPlayer.currentTime = 50;
  mockPlayer.duration = 100;
  mockPlayer.volume = 0.5;
  mockPlayer.playbackRate = 1;
  mockSetBrightness.mockClear();
  Object.keys(mockListeners).forEach((k) => delete mockListeners[k]);
});
afterEach(async () => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  await act(async () => { cleanup(); });
});

describe("UI Medium① Player 失败态手势失效", () => {
  it("双击右半屏不 seek、无快进指示；重试/返回仍可点", async () => {
    const { utils, onClose } = await renderPlayer();
    await emitError();
    utils.getByText("播放失败");
    const zone = gestureZone(utils);
    await tap(zone, 280);
    await tap(zone, 280);
    expect(mockPlayer.currentTime).toBe(50);
    expect(utils.queryByText("+10秒")).toBeNull();
    expect(utils.queryByText("−10秒")).toBeNull();
    // 保护基线：失败层重试与顶栏返回不被手势失效误伤
    await fireEvent.press(utils.getByLabelText("返回"));
    expect(onClose).toHaveBeenCalled();
  });

  it("双击左半屏不快退", async () => {
    const { utils } = await renderPlayer();
    await emitError();
    const zone = gestureZone(utils);
    await tap(zone, 40);
    await tap(zone, 40);
    expect(mockPlayer.currentTime).toBe(50);
    expect(utils.queryByText("−10秒")).toBeNull();
  });

  it("长按不触发 2 倍速", async () => {
    const { utils } = await renderPlayer();
    await emitError();
    const zone = gestureZone(utils);
    jest.useFakeTimers({
      doNotFake: ["requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
        "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime"] as any,
    });
    await touch(zone, "responderGrant", 200, 200);
    await act(async () => { await jest.advanceTimersByTimeAsync(700); });
    expect(mockPlayer.playbackRate).toBe(1);
    await touch(zone, "responderRelease", 200, 200);
    jest.useRealTimers();
  });

  it("异常：长按在报错前开始、计时跨报错不得触发 2 倍速", async () => {
    const { utils } = await renderPlayer();
    const zone = gestureZone(utils);
    jest.useFakeTimers({
      doNotFake: ["requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
        "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime"] as any,
    });
    await touch(zone, "responderGrant", 200, 200);
    await emitError();
    utils.getByText("播放失败");
    await act(async () => { await jest.advanceTimersByTimeAsync(700); });
    expect(mockPlayer.playbackRate).toBe(1);
    await touch(zone, "responderRelease", 200, 200);
    jest.useRealTimers();
  });

  it("竖滑左半屏不调亮度、无亮度 HUD", async () => {
    const { utils } = await renderPlayer();
    await emitError();
    const zone = gestureZone(utils);
    await touch(zone, "responderGrant", 40, 300);
    await touch(zone, "responderMove", 40, 150);
    expect(mockSetBrightness).not.toHaveBeenCalled();
    expect(utils.queryByText(/亮度 \d+%/)).toBeNull();
    await touch(zone, "responderRelease", 40, 150);
  });

  it("竖滑右半屏不调音量、无音量 HUD", async () => {
    const { utils } = await renderPlayer();
    await emitError();
    const zone = gestureZone(utils);
    await touch(zone, "responderGrant", 280, 300);
    await touch(zone, "responderMove", 280, 210);
    expect(mockPlayer.volume).toBe(0.5);
    expect(utils.queryByText(/音量 \d+%/)).toBeNull();
    await touch(zone, "responderRelease", 280, 210);
  });

  it("横滑不拖进度、松手不跳转、无拖进度 HUD", async () => {
    const { utils } = await renderPlayer();
    await emitError();
    const zone = gestureZone(utils);
    await touch(zone, "responderGrant", 40, 200);
    await touch(zone, "responderMove", 190, 200);
    expect(utils.queryByText(/\+50|00:01:40|01:40/)).toBeNull();
    await touch(zone, "responderRelease", 190, 200);
    expect(mockPlayer.currentTime).toBe(50);
  });
});

describe("UI Medium② Player 失败层海报压暗背景（与骨架一致）", () => {
  it("失败层含海报图 + rgba(0,0,0,0.55) 压暗层", async () => {
    const { utils } = await renderPlayer();
    await emitError();
    const poster = utils.getByTestId("player-failure-poster");
    const nodes = descendants(poster);
    const imgs = nodes.filter((n) => n.props?.source?.uri === POSTER);
    expect(imgs.length).toBeGreaterThanOrEqual(1);
    const shades = nodes.map((n) => StyleSheet.flatten(n.props?.style) as any)
      .filter((s) => s?.backgroundColor === "rgba(0,0,0,0.55)");
    expect(shades.length).toBeGreaterThanOrEqual(1);
    // 失败页 A 结构不回退：图标+标题+重试单钮+顶栏单返回
    utils.getByTestId("playback-failure-icon");
    utils.getByText("播放失败");
    expect(utils.getAllByLabelText("重试")).toHaveLength(1);
    expect(utils.getAllByLabelText("返回")).toHaveLength(1);
  });

  it("异常：无海报时 fallback 首字+源名+压暗层，不崩", async () => {
    const { utils } = await renderPlayer({ item: { poster: "" } });
    await emitError();
    const poster = utils.getByTestId("player-failure-poster");
    const shades = descendants(poster).map((n) => StyleSheet.flatten(n.props?.style) as any)
      .filter((s) => s?.backgroundColor === "rgba(0,0,0,0.55)");
    expect(shades.length).toBeGreaterThanOrEqual(1);
    expect(descendants(poster).some((n) => n.children?.includes("整"))).toBe(true);
    expect(descendants(poster).some((n) => n.children?.includes("测试源"))).toBe(true);
  });
});

describe("UI Medium③ + Low 骨架转圈 large 白色 + accessibilityLabel", () => {
  it("loading 转圈 size=large、color 白、label=正在加载…", async () => {
    const u = await renderSkeleton({ status: "loading", phase: "switch" });
    const spinner = u.getByTestId("player-skeleton-spinner");
    expect(spinner.props.size).toBe("large");
    expect(spinner.props.color).toBe(darkTokens.textOnMedia);
    expect(spinner.props.accessibilityLabel).toBe(tr("zh-CN", "loading"));
  });
});

describe("Low 失败播报单通道", () => {
  it("骨架失败：announce 恰一次 XOR 标题 liveRegion，不双播", async () => {
    const announce = jest.spyOn(AccessibilityInfo, "announceForAccessibility")
      .mockImplementation(() => {});
    const u = await renderSkeleton();
    const title = u.getByText("无法获取播放地址");
    const channels = (announce.mock.calls.length > 0 ? 1 : 0)
      + (title.props.accessibilityLiveRegion ? 1 : 0);
    expect(channels).toBe(1);
    if (announce.mock.calls.length > 0) {
      expect(announce.mock.calls).toEqual([["无法获取播放地址"]]);
    }
  });

  it("Player 失败：announce 恰一次 XOR 标题 liveRegion，不双播", async () => {
    const announce = jest.spyOn(AccessibilityInfo, "announceForAccessibility")
      .mockImplementation(() => {});
    const { utils } = await renderPlayer();
    await emitError();
    const title = utils.getByText("播放失败");
    const channels = (announce.mock.calls.length > 0 ? 1 : 0)
      + (title.props.accessibilityLiveRegion ? 1 : 0);
    expect(channels).toBe(1);
    if (announce.mock.calls.length > 0) {
      expect(announce.mock.calls).toEqual([["播放失败"]]);
    }
  });
});

describe("Review M1 Profile radiogroup 子项 radio role+checked", () => {
  it("movie 选中：电影 radio checked=true、电视剧 checked=false，点按照常切换", async () => {
    const setDoubanDisplayType = jest.fn();
    const u = await render(
      <RecommendPage ctx={makeCtx({ doubanDisplayType: "movie", setDoubanDisplayType })} />,
    );
    const movie = u.getByLabelText("电影");
    const tv = u.getByLabelText("电视剧");
    expect(movie.props.accessibilityRole).toBe("radio");
    expect(movie.props.accessibilityState?.checked).toBe(true);
    expect(tv.props.accessibilityRole).toBe("radio");
    expect(tv.props.accessibilityState?.checked).toBe(false);
    await fireEvent.press(tv);
    expect(setDoubanDisplayType).toHaveBeenCalledWith("tv");
  });

  it("异常/另一态：tv 选中时 checked 翻转", async () => {
    const u = await render(
      <RecommendPage ctx={makeCtx({ doubanDisplayType: "tv" })} />,
    );
    expect(u.getByLabelText("电影").props.accessibilityState?.checked).toBe(false);
    expect(u.getByLabelText("电视剧").props.accessibilityState?.checked).toBe(true);
    expect(u.getByLabelText("电视剧").props.accessibilityRole).toBe("radio");
  });
});

describe("Low Profile 添加钮 / 选集分页 chip role", () => {
  it("SubpageShell 添加钮 role=button 且点按回调；无 onAdd 不渲染添加钮", async () => {
    const onAdd = jest.fn();
    const u = await render(
      <SubpageShell title="视频源" backLabel="返回" onBack={() => {}}
        onAdd={onAdd} addLabel="添加视频源">
        <Text>内容</Text>
      </SubpageShell>,
    );
    const add = u.getByLabelText("添加视频源");
    expect(add.props.accessibilityRole).toBe("button");
    await fireEvent.press(add);
    expect(onAdd).toHaveBeenCalledTimes(1);
    await cleanup();
    const u2 = await render(
      <SubpageShell title="视频源" backLabel="返回" onBack={() => {}}>
        <Text>内容</Text>
      </SubpageShell>,
    );
    expect(u2.queryByLabelText("添加视频源")).toBeNull();
  });

  const expectChips = (u: any) => {
    const first = u.getByLabelText("显示 1-30 集");
    const second = u.getByLabelText("显示 31-60 集");
    expect(first.props.accessibilityRole).toBe("button");
    expect(first.props.accessibilityState?.selected).toBe(true);
    expect(second.props.accessibilityRole).toBe("button");
    expect(second.props.accessibilityState?.selected).toBe(false);
    return { first, second };
  };
  const drama65 = {
    episodes: 65,
    episodeUrls: Array.from({ length: 65 }, (_, i) => M3U8(i + 1)),
    episodeNames: Array.from({ length: 65 }, (_, i) => `第${i + 1}集`),
  };

  it("骨架选集分页 chip role+selected，点按切页后 selected 翻转", async () => {
    const u = await renderSkeleton({ item: { ...baseItem, ...drama65 } });
    const { second } = expectChips(u);
    await fireEvent.press(second);
    expect(u.getByLabelText("显示 31-60 集").props.accessibilityState?.selected).toBe(true);
    expect(u.getByLabelText("显示 1-30 集").props.accessibilityState?.selected).toBe(false);
  });

  it("Player 下方选集分页 chip role+selected", async () => {
    const { utils } = await renderPlayer({ item: drama65 });
    expectChips(utils);
  });

  it("Detail 选集分页 chip role+selected", async () => {
    const u = await render(
      <DetailPage
        item={{ ...baseItem, ...drama65 }} loading={false} lang="zh-CN"
        t={(k: string) => tr("zh-CN", k)} tf={(k: string, v: any) => trf("zh-CN", k, v)}
        histEntry={null} myWatchlist={[]} onToggleWatchlist={jest.fn()}
        videoSources={[]} adultFilter={false} hideAdultSource={false}
        probes={{}} probe={jest.fn()} related={[]} onClose={jest.fn()}
        onPlay={jest.fn()} onCastSearch={jest.fn()} onSwitchSource={jest.fn()}
        onOpenRelated={jest.fn()}
      />,
    );
    expectChips(u);
  });
});

describe("Low 守卫元断言（QA 在 ui-tokens-margin-guard 落地）", () => {
  const guard = () =>
    fs.readFileSync(path.join(__dirname, "ui-tokens-margin-guard-20261223.test.ts"), "utf8");

  it("边距守卫锁 searchResultsHead=16 与 gridCell=5", () => {
    const src = guard();
    expect(src).toContain("searchResultsHead");
    // gridCell 锁定断言须真实存在（样式名 + 期望 5 同现于守卫用例）
    expect(/gridCell[\s\S]{0,200}?\b5\b/.test(src)).toBe(true);
  });

  it("token 守卫递归 src 子目录（withFileTypes 递归遍历，非仅顶层 readdir）", () => {
    const src = guard();
    expect(src).toContain("withFileTypes");
    expect(/isDirectory\(\)/.test(src)).toBe(true);
  });
});
