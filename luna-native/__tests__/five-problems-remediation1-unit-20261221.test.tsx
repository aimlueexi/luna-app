// QA 整改第1轮（2026-12-21 五问题批·审查 High H1 + UI 验收 72/90）
// H1：同 vod_id（item.id/cmsId 不变）切源后播放器错误层必须清除，
//   新源流 replace 起播，不得残留旧源错误层。
// UI 阻断：骨架控制行元素与播放器/原型齐全（播放/上集/下集/字幕/
//   画质/倍速/选集/资源/全屏/锁屏/音量/画中画/进度行）；取址中置灰
//   不消失，失败态「资源」恢复可点、横屏（全屏）两态可点；下方区
//   选集格可点不截断（当前集必显）、源卡含集数+切换资源、简介展开、
//   元信息含更新；失败态竖屏几何不溢出（渲染树样式断言）；顶栏/控制
//   行底衬、失败遮罩、浅色根底与当前集对比、海报压暗口径同原型。
// 给 Developer 的可测契约（新增可选 props，App 须接线）：
//   onOpenSources?: () => void        // 控制行资源/源卡切换资源
//   onToggleLandscape?: () => void    // 控制行全屏（横屏）
//   onSelectEpisode?: (ep:number)=>void // 下方选集格
// 性能：组件级直测+样式断言，无真实等待。
import { act, cleanup, fireEvent, render } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { Dimensions, StyleSheet } from "react-native";
import * as SafeArea from "react-native-safe-area-context";
import { PlayerSkeletonView } from "../src/PlaybackFailure";
import { PlayerPage } from "../src/Player";
import { ThemeContext, lightTokens } from "../src/theme";
import { tr, trf } from "../src/i18n";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// ---- expo-video mock（H1 错误事件手动 emit）----
const mockListeners: Record<string, Array<(p: any) => void>> = {};
const mockPlayer: any = {
  currentTime: 0, duration: 100, bufferedPosition: 0, volume: 1, muted: false,
  playbackRate: 1, loop: false, maxResolution: null, subtitleTrack: null,
  availableVideoTracks: [], availableSubtitleTracks: [],
  play: jest.fn(), pause: jest.fn(), replace: jest.fn(), replay: jest.fn(),
  seekBy: jest.fn(),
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
    isPictureInPictureSupported: () => true,
  };
});

const mockInsets = (SafeArea as any).useSafeAreaInsets() as any;
const flat = (style: any): any =>
  StyleSheet.flatten(typeof style === "function" ? style({ pressed: false }) : style) ?? {};
const descendants = (node: any, out: any[] = []): any[] => {
  if (!node || typeof node !== "object") return out;
  out.push(node);
  (node.children || []).forEach((c: any) => descendants(c, out));
  return out;
};

beforeEach(() => {
  Dimensions.set({
    window: { width: 390, height: 844, scale: 2, fontScale: 1 },
    screen: { width: 390, height: 844, scale: 2, fontScale: 1 },
  } as any);
  Object.assign(mockInsets, { top: 0, left: 0, bottom: 0, right: 0 });
  Object.keys(mockListeners).forEach((k) => delete mockListeners[k]);
  mockPlayer.replace.mockClear();
  mockPlayer.play.mockClear();
});
afterEach(async () => {
  await act(async () => { cleanup(); });
  Object.assign(mockInsets, { top: 0, left: 0, bottom: 0, right: 0 });
});

describe("H1 同 vod_id 切源清错误层", () => {
  it("item.id/cmsId/集数不变、仅源与流地址变化：错误层消失并 replace 新源", async () => {
    const base: any = {
      id: "cms-701", cmsId: "701", title: "同号切源剧", poster: "",
      category: "电视剧", year: "2024", episodes: 3,
    };
    const itemA = {
      ...base, cmsSourceApi: "https://cms-a.example.com/api", cmsSourceName: "源A",
      episodeUrls: ["https://a.com/1.m3u8", "https://a.com/2.m3u8", "https://a.com/3.m3u8"],
    };
    const itemB = {
      ...base, cmsSourceApi: "https://cms-b.example.com/api", cmsSourceName: "源B",
      episodeUrls: ["https://b.com/1.m3u8", "https://b.com/2.m3u8", "https://b.com/3.m3u8"],
    };
    const props = (item: any) => ({
      item, selectedEpisode: 2, setSelectedEpisode: () => {},
      lang: "zh-CN" as any,
      t: (k: string) => tr("zh-CN" as any, k),
      tf: (k: string, v: any) => trf("zh-CN" as any, k, v),
      prefs: { autoPlay: false, loopSingle: false, quality: "AUTO", speed: 1, subtitles: true, subtitleUrl: "" },
      setQuality: () => {}, setSpeed: () => {},
      videoSources: [
        { id: "A", name: "源A", api: itemA.cmsSourceApi, enabled: true },
        { id: "B", name: "源B", api: itemB.cmsSourceApi, enabled: true },
      ],
      adultFilter: true, hideAdultSource: false,
      probes: {}, probe: () => {},
      resumePosition: 0, related: [],
      onClose: () => {}, onSwitchSource: () => {},
      onProgress: () => {}, onEndedMark: () => {}, onEpisodePlayed: () => {},
      onOpenRelated: () => {}, onGestureHintShown: () => {},
      showToast: () => {},
    });
    const u = await render(<PlayerPage {...(props(itemA) as any)} />);
    await emit("statusChange", { status: "error" });
    u.getByText("播放失败");
    // 切到源B：vod_id 同为 701（两源 id 段重叠真实存在），集数同为第2集
    await u.rerender(<PlayerPage {...(props(itemB) as any)} />);
    const uris = mockPlayer.replace.mock.calls.map((c: any[]) => String(c[0]?.uri || ""));
    expect(uris.some((x: string) => x.includes("b.com/2.m3u8"))).toBe(true);
    expect(u.queryByText("播放失败")).toBeNull();
    expect(u.queryByLabelText("重试")).toBeNull();
  });
});

// ---- 骨架 UI ----
const skeletonItem: any = {
  id: "cms-701", title: "骨架整改剧", poster: "https://img.example.com/701.jpg",
  category: "电视剧", year: "2024", area: "大陆", lang: "国语",
  genre: ["剧情"], currentUpdate: "更新至第30集",
  description: "这是一段很长的简介".repeat(12),
  episodes: 30, cmsId: "701",
  cmsSourceApi: "https://cms-a.example.com/api", cmsSourceName: "测试源A",
};
const renderSkeleton = (status: "loading" | "failed", extra: any = {}, item: any = skeletonItem, ep = 2) =>
  render(
    <PlayerSkeletonView
      item={item}
      ep={ep}
      status={status}
      phase="fetch"
      startedAt={Date.now()}
      switchDisabled={false}
      t={(k: string) => tr("zh-CN" as any, k)}
      tf={(k: string, v: any) => trf("zh-CN" as any, k, v)}
      onRetry={() => {}}
      onSwitchFastest={() => {}}
      onBack={() => {}}
      {...extra}
    />,
  );

// 第二批：骨架底栏五项与 Player 同序；假控件全删
const CONTROL_LABELS = ["选集", "资源", "倍速", "字幕", "全屏"];
const FAKE_LABELS = ["上一集", "下一集", "画质", "锁定", "音量", "画中画", "投屏"];

describe("UI 骨架控制行元素齐全/资源横屏可点", () => {
  it("loading 五项置灰不消失、进度行独立；failed 控件全隐藏只留顶栏返回+重试/切换资源双钮", async () => {
    const onOpenSources = jest.fn();
    const onToggleLandscape = jest.fn();
    const extra = { onOpenSources, onToggleLandscape, onSelectEpisode: jest.fn() };
    const u = await renderSkeleton("loading", extra);
    for (const label of CONTROL_LABELS) u.getByLabelText(label);
    for (const label of FAKE_LABELS) expect(u.queryByLabelText(label)).toBeNull();
    expect(u.queryByLabelText("播放")).toBeNull(); // 骨架无播放钮（交接不跳）
    // 进度行独立不挤控制行；时长未知零文案：骨架时间位空白占位
    // 保几何，无双 00:00/--:--（第二批未知时长只显已播口径）
    u.getByLabelText("播放进度");
    expect(u.queryByText("00:00")).toBeNull();
    expect(u.queryByText("--:--")).toBeNull();
    // 取址中：除全屏/资源（有回调可点）/返回外控制行置灰
    for (const label of CONTROL_LABELS.filter((x) => x !== "全屏" && x !== "资源")) {
      expect(u.getByLabelText(label).props.accessibilityState?.disabled).toBe(true);
    }
    expect(u.getByLabelText("全屏").props.accessibilityState?.disabled).toBeFalsy();
    expect(u.getByLabelText("资源").props.accessibilityState?.disabled).toBeFalsy();
    await fireEvent.press(u.getByLabelText("全屏"));
    expect(onToggleLandscape).toHaveBeenCalledTimes(1);

    const onRetry = jest.fn(); const onBack = jest.fn();
    await u.rerender(
      <PlayerSkeletonView
        item={skeletonItem} ep={2} status="failed" phase="fetch"
        startedAt={Date.now()} switchDisabled={false}
        t={(k: string) => tr("zh-CN" as any, k)}
        tf={(k: string, v: any) => trf("zh-CN" as any, k, v)}
        onRetry={onRetry} onSwitchFastest={() => {}} onBack={onBack}
        {...extra}
      />,
    );
    // 失败态：播放控件全隐藏；只留顶栏返回+图标/标题/副文案+双钮，
    // 下方区去资源区（below-source 不渲染，简介/选集/推荐保留）
    for (const label of [...CONTROL_LABELS, ...FAKE_LABELS]) expect(u.queryByLabelText(label)).toBeNull();
    expect(u.queryByTestId("player-skeleton-controls")).toBeNull();
    expect(u.queryByLabelText("播放进度")).toBeNull();
    expect(u.queryByTestId("below-source")).toBeNull();
    u.getByTestId("below-episodes");
    expect(u.queryByText(/当前源无法播放|没有其他可用源/)).toBeNull();
    u.getByTestId("playback-failure-icon");
    u.getByText("播放失败");
    u.getByText("当前源不可用");
    u.getByTestId("playback-failure-retry");
    u.getByTestId("playback-failure-switch");
    expect(u.getAllByLabelText("返回")).toHaveLength(1);
    expect(u.getByLabelText("返回").props.accessibilityState?.disabled).toBeFalsy();
    expect(u.getAllByLabelText("重试")).toHaveLength(1);
    expect(u.getAllByLabelText("切换资源")).toHaveLength(1);
    await fireEvent.press(u.getByLabelText("切换资源"));
    expect(onOpenSources).toHaveBeenCalledTimes(1); // 打开资源抽屉
    await fireEvent.press(u.getByLabelText("重试"));
    expect(onRetry).toHaveBeenCalledTimes(1);
    await fireEvent.press(u.getByLabelText("返回"));
    expect(onBack).toHaveBeenCalledTimes(1);
    // 失败态横屏控件已隐藏；资源只经切换资源钮触发一次
    expect(onOpenSources).toHaveBeenCalledTimes(1);
    expect(onToggleLandscape).toHaveBeenCalledTimes(1);
  });

  it("下方区：选集可点不截断（当前集25必显）、源卡集数+切换、简介展开、元信息含更新", async () => {
    const onOpenSources = jest.fn();
    const onSelectEpisode = jest.fn();
    const u = await renderSkeleton("loading", { onOpenSources, onToggleLandscape: jest.fn(), onSelectEpisode }, skeletonItem, 25);
    const below = u.getByTestId("player-skeleton-below");
    const belowText = descendants(below)
      .map((n) => (typeof n.props?.children === "string" ? n.props.children : ""))
      .join(" ");
    expect(belowText).toContain("更新至第 30 集"); // 集数只在元信息一处
    expect(belowText).not.toContain("选集 · 共");
    expect(u.getAllByText("选集").length).toBeGreaterThan(0); // 区头只写选集
    expect(u.getAllByText("正序").length).toBeGreaterThan(0);
    // 当前集与末集可达（分页/全量均可，不得只显前12集截断）
    const ep25 = u.getByLabelText("第25集");
    expect(ep25.props.accessibilityState?.disabled).toBeFalsy();
    await fireEvent.press(ep25);
    expect(onSelectEpisode).toHaveBeenCalledWith(25);
    expect(
      u.queryByLabelText("第30集") || u.queryByLabelText(/25.*30|第25-30集|25-30/),
    ).toBeTruthy();
    // 源卡：源名+集数+切换资源可点（非假控件、非无障碍隐藏）
    expect(u.getAllByText(/30\s*集/).length).toBeGreaterThan(0);
    const switchBtn = u.queryByLabelText("切换资源") || u.getByText("切换资源");
    expect(switchBtn.props.accessibilityState?.disabled).toBeFalsy();
    await fireEvent.press(switchBtn);
    expect(onOpenSources).toHaveBeenCalledTimes(1);
    // 简介展开：长简介有展开钮，点后全文不截断
    await fireEvent.press(u.queryByLabelText("展开") || u.getByText("展开"));
    const descNode = descendants(u.getByTestId("player-skeleton-below")).find(
      (n) => n.props?.children === skeletonItem.description,
    );
    expect(descNode).toBeTruthy();
    expect(descNode.props.numberOfLines == null || descNode.props.numberOfLines > 3).toBe(true);
  });

  it("失败态竖屏几何不溢出：视频区容纳顶栏+失败区（图标/标题/副文案/双钮），控件隐藏；loading 控制行总宽不超屏宽", async () => {
    const u = await renderSkeleton("failed", {
      onOpenSources: jest.fn(), onToggleLandscape: jest.fn(), onSelectEpisode: jest.fn(),
    });
    const video = flat(u.getByTestId("player-skeleton-video").props.style);
    const actions = flat(u.getByTestId("player-skeleton-actions").props.style);
    const width = 390;
    const videoH = Math.max(
      typeof video.height === "number" ? video.height : 0,
      typeof video.minHeight === "number" ? video.minHeight : 0,
      video.aspectRatio ? width / video.aspectRatio : 0,
    );
    const top = typeof actions.top === "number" ? actions.top : 0;
    const bottom = typeof actions.bottom === "number" ? actions.bottom : 0;
    const actionMin = typeof actions.minHeight === "number" ? actions.minHeight : 0;
    // 第二批失败内容高 200（图标64+标题20+副文案18+双钮48+间隔/呼吸），
    // 不得被顶栏预留挤出视频区；底部无控制层预留
    expect(actionMin).toBe(200);
    expect(bottom).toBe(0);
    expect(top + bottom + actionMin).toBeLessThanOrEqual(videoH);
    expect(u.queryByTestId("player-skeleton-controls")).toBeNull();
    // 双钮各 min128×48 横排不超屏宽（128+间隔10+128=266≤390-32）
    const retry = flat(u.getByLabelText("重试").props.style);
    const sw = flat(u.getByLabelText("切换资源").props.style);
    expect(retry.minWidth).toBe(128);
    expect(sw.minWidth).toBe(128);
    expect(retry.minHeight).toBe(48);
    expect(sw.minHeight).toBe(48);
    expect(retry.minWidth + 10 + sw.minWidth).toBeLessThanOrEqual(width - 32);
    // loading 控制行按钮总宽（含间距）不超 390 屏宽（播放器同宽口径保留）
    const lu = await renderSkeleton("loading", {
      onOpenSources: jest.fn(), onToggleLandscape: jest.fn(), onSelectEpisode: jest.fn(),
    });
    const controls = lu.getByTestId("player-skeleton-controls");
    const pressables = descendants(controls).filter(
      (n) => n.props?.accessibilityLabel && CONTROL_LABELS.includes(n.props.accessibilityLabel),
    );
    expect(pressables.length).toBe(5); // 控制行五项
    const totalW = pressables.reduce((sum, n) => {
      const st = flat(n.props.style);
      return sum + (st.width ?? st.minWidth ?? 44);
    }, 0);
    expect(totalW).toBeLessThanOrEqual(width);
  });
  it("底衬/纯深色失败/浅色对比/黑底：loading 顶栏控制行半透明底、失败无海报无压暗顶栏透明、根底随主题、当前集白字", async () => {
    Object.assign(mockInsets, { top: 24, left: 20, bottom: 34, right: 20 });
    const u = await render(
      <ThemeContext.Provider value={lightTokens}>
        <PlayerSkeletonView
          item={skeletonItem} ep={2} status="failed" phase="fetch"
          startedAt={Date.now()} switchDisabled={false}
          t={(k: string) => tr("zh-CN" as any, k)}
          tf={(k: string, v: any) => trf("zh-CN" as any, k, v)}
          onRetry={() => {}} onSwitchFastest={() => {}} onBack={() => {}}
          {...({ onOpenSources: jest.fn(), onToggleLandscape: jest.fn(), onSelectEpisode: jest.fn() } as any)}
        />
      </ThemeContext.Provider>,
    );
    // 根底随主题（浅色不整屏黑底），视频区保持黑底
    expect(flat(u.getByTestId("player-skeleton").props.style).backgroundColor).toBe(lightTokens.bg);
    expect(flat(u.getByTestId("player-skeleton-video").props.style).backgroundColor).toBe(lightTokens.playerBg);
    // 第二批失败纯深色：顶栏透明、无控制行、无海报、无压暗/遮罩层
    expect(flat(u.getByTestId("player-skeleton-topbar").props.style).backgroundColor).toBe("transparent");
    expect(u.queryByTestId("player-skeleton-controls")).toBeNull();
    expect(u.queryByTestId("player-skeleton-poster")).toBeNull();
    const videoStyles = descendants(u.getByTestId("player-skeleton-video")).map((n) => flat(n.props?.style));
    expect(videoStyles.some((st) => ["rgba(0,0,0,0.78)", "rgba(0,0,0,0.55)"].includes(st.backgroundColor))).toBe(false);
    u.getByTestId("playback-failure-icon");
    u.getByTestId("playback-failure-retry");
    // loading 顶栏/控制行底衬 mediaShade token 保留，文字压海报可读
    const lu = await render(
      <ThemeContext.Provider value={lightTokens}>
        <PlayerSkeletonView
          item={skeletonItem} ep={2} status="loading" phase="fetch"
          startedAt={Date.now()} switchDisabled={false}
          t={(k: string) => tr("zh-CN" as any, k)}
          tf={(k: string, v: any) => trf("zh-CN" as any, k, v)}
          onRetry={() => {}} onSwitchFastest={() => {}} onBack={() => {}}
          {...({ onOpenSources: jest.fn(), onToggleLandscape: jest.fn(), onSelectEpisode: jest.fn() } as any)}
        />
      </ThemeContext.Provider>,
    );
    expect(flat(lu.getByTestId("player-skeleton-topbar").props.style).backgroundColor).toBe(lightTokens.mediaShade);
    // 小退步①同步（CR-20261226-small-regressions）：控制行容器改
    // 透明底+顶部垫层 12，半透明底衬下移至 absolute 背景层
    // （top=垫层、bottom=0、pointerEvents none，视觉栏高不变）；
    // 断言底衬仍在且只一层，非删弱（同 small-regressions bgLayerOf）。
    const controlsNode = lu.getByTestId("player-skeleton-controls");
    expect(flat(controlsNode.props.style).backgroundColor).toBe("transparent");
    const bgLayers = descendants(controlsNode).filter((n) => {
      if (n === controlsNode) return false;
      const st = flat(n.props?.style);
      return st.position === "absolute" && st.top === 12 && st.bottom === 0
        && st.backgroundColor === lightTokens.mediaShade
        && n.props?.pointerEvents === "none";
    });
    expect(bgLayers).toHaveLength(1);
    // 浅色当前集紫底白字（对比度），非浅色正文色压紫底
    const ep2 = u.getByLabelText("第2集");
    const epText = descendants(ep2).find((n) => String(n.props?.children) === "2");
    expect(epText).toBeTruthy();
    expect(flat(epText.props.style).color).toBe(lightTokens.onPurple);
  });
});
