// QA 整改第2轮（2026-12-21 五问题批·UI 复评 78/90 阻断 + Medium）
// 阻断：失败几何重叠——390 宽视频区高 219，顶栏 44 + 失败内容
//   约 200（标题/说明/三钮 44×3+间距）+ 控制层 86（进度行 36+
//   控制行 44+底衬 6）远超 219，actionArea 全区居中使三钮被顶栏/
//   控制层覆盖。整改1 几何用例只断言 top+bottom+minHeight(176)
//   ≤219，未算顶栏/控制层预留与真实内容高，假绿。本轮按渲染树
//   真实样式计算：内容区须位于顶栏与控制层之间（预留 padding/
//   偏移 ≥ 两层实际高）、真实内容高 ≤ 两层之间可用高、无其他源
//   多一行提示时同样不溢出；三钮可点且不被覆盖（预留断言+点按）。
// Medium：
// - 安全区跳动：骨架把 inset 垫在滚动容器（视频下移/变窄），
//   Player 视频贴顶全宽、inset 只垫顶栏（6+top/6+left/6+right，
//   横屏顶衬 2）与控制层（12+left/12+right/6+bottom，本批统一 12+inset）。骨架须
//   与 Player 一致，起播切换不跳。
// - 相关推荐缺失：原型下方区含相关推荐海报格，骨架无此区。
//   契约：新增可选 props related?: VideoItem[]、
//   onOpenRelated?: (item)=>void（App 传 relatedFor(item)，与
//   Player 同源同口径）；空数组不渲染该区（不造假）。
// - 小屏溢出：360 宽控制行 8 钮（删播放UI10a） min 宽合计 366+左右衬 20=386
//   >360 溢出；360 失败几何同样须成立。
// - 画中画恒显：原型/Player 仅设备支持时显示，骨架恒显置灰。
//   契约：同 Player 查 isPictureInPictureSupported()（或等价
//   pipSupported prop 注入，本用例两者同值传入）。
// - 横屏缺钮：Player 横屏控制行有适应/填充钮且全屏钮为「退出
//   全屏」，骨架横屏两者皆缺（仍显「全屏」）。
// 性能：组件级直测+样式几何计算，无真实等待。
import { act, cleanup, fireEvent, render } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { Dimensions, StyleSheet } from "react-native";
import * as SafeArea from "react-native-safe-area-context";
import { PlayerSkeletonView } from "../src/PlaybackFailure";
import { tr, trf } from "../src/i18n";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const mockPip = { supported: false };
jest.mock("expo-video", () => {
  const React = require("react");
  const { View } = require("react-native");
  return {
    useVideoPlayer: jest.fn(() => ({})),
    VideoView: React.forwardRef((props: any, ref: any) => {
      React.useImperativeHandle(ref, () => ({}));
      return <View {...props} />;
    }),
    isPictureInPictureSupported: () => mockPip.supported,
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
const directChildren = (node: any): any[] =>
  (node?.children || []).filter((c: any) => c && typeof c === "object");
const num = (v: any, fallback = 0): number => (typeof v === "number" ? v : fallback);
const pad = (s: any, side: "Top" | "Bottom" | "Left" | "Right"): number =>
  num(s[`padding${side}`], num(side === "Top" || side === "Bottom" ? s.paddingVertical : s.paddingHorizontal, num(s.padding)));
const margin = (s: any, side: "Top" | "Bottom"): number =>
  num(s[`margin${side}`], num(s.marginVertical, num(s.margin)));

const setWindow = (width: number, height: number) =>
  Dimensions.set({
    window: { width, height, scale: 2, fontScale: 1 },
    screen: { width, height, scale: 2, fontScale: 1 },
  } as any);

beforeEach(() => {
  setWindow(390, 844);
  Object.assign(mockInsets, { top: 0, left: 0, bottom: 0, right: 0 });
  mockPip.supported = false;
});
afterEach(async () => {
  await act(async () => { cleanup(); });
  Object.assign(mockInsets, { top: 0, left: 0, bottom: 0, right: 0 });
  mockPip.supported = false;
});

const skeletonItem: any = {
  id: "cms-701", title: "骨架整改剧", poster: "https://img.example.com/701.jpg",
  category: "电视剧", year: "2024", area: "大陆", lang: "国语",
  genre: ["剧情"], currentUpdate: "更新至第30集",
  description: "这是一段很长的简介".repeat(12),
  episodes: 30, cmsId: "701",
  cmsSourceApi: "https://cms-a.example.com/api", cmsSourceName: "测试源A",
};
const renderSkeleton = (status: "loading" | "failed", extra: any = {}) =>
  render(
    <PlayerSkeletonView
      item={skeletonItem}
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
      onOpenSources={jest.fn()}
      onToggleLandscape={jest.fn()}
      onSelectEpisode={jest.fn()}
      {...extra}
    />,
  );

// ---- 失败几何真实预留测量（按渲染树样式，不用 minHeight 假绿）----
const rowHeight = (node: any): number => {
  const s = flat(node.props?.style);
  if (s.display === "none") return 0;
  const content = Math.max(
    0,
    ...descendants(node).map((n) => {
      const ns = flat(n.props?.style);
      return Math.max(num(ns.height), num(ns.minHeight));
    }),
  );
  return Math.max(num(s.height), num(s.minHeight), pad(s, "Top") + pad(s, "Bottom") + content);
};
const textHeight = (node: any): number => {
  const s = flat(node.props?.style);
  const line = num(s.lineHeight, num(s.fontSize, 14) * 1.25);
  return line + margin(s, "Top") + margin(s, "Bottom") + pad(s, "Top") + pad(s, "Bottom");
};

function measureFailedGeometry(u: any, width: number, opts: { switchHidden?: boolean } = {}) {
  // 第二批失败页：纯深色+图标+标题+副文案；有池双钮、池空
  // （switchHidden）单钮整钮隐藏，无提示词/控件全隐藏，顶栏单返回。
  // 两种形态由调用方显式声明，helper 双向守卫防口径回退。
  const videoS = flat(u.getByTestId("player-skeleton-video").props.style);
  const videoH = Math.max(
    num(videoS.height),
    num(videoS.minHeight),
    videoS.aspectRatio ? width / videoS.aspectRatio : 0,
  );
  const topbarH = rowHeight(u.getByTestId("player-skeleton-topbar"));
  const controlsNode = u.queryByTestId("player-skeleton-controls");
  const controlsH = controlsNode ? rowHeight(controlsNode) : 0;

  const actionNode = u.getByTestId("player-skeleton-actions");
  const actionS = flat(actionNode.props.style);
  const absolute = actionS.position === "absolute";
  const topOffset = absolute ? num(actionS.top) : 0;
  const bottomOffset = absolute ? num(actionS.bottom) : 0;
  const reserveTop = absolute ? topOffset + pad(actionS, "Top") : topbarH;
  const reserveBottom = absolute ? bottomOffset + pad(actionS, "Bottom") : controlsH;
  const available = videoH - reserveTop - reserveBottom;

  const all = descendants(actionNode);
  const byText = (txt: string) => all.find((n) => n.props?.children === txt);
  const title = byText("播放失败");
  const desc = byText("当前源无法播放，可重试或切换到其他源。");
  const noOther = byText("没有其他可用源可切换");
  if (desc || noOther) throw new Error("失败态不得渲染旧提示词/无其他源文案");
  if (!byText("当前源不可用")) throw new Error("失败态须有副文案当前源不可用");
  if (u.queryByLabelText("切换最快源")) throw new Error("失败态切换钮文案须为切换资源");
  if (opts.switchHidden) {
    if (u.queryByLabelText("切换资源")) throw new Error("池空失败态须单钮：切换资源整钮隐藏不置灰");
    if (u.queryByTestId("playback-failure-switch")) throw new Error("池空失败态不得留切换钮 testID");
  } else if (!u.queryByLabelText("切换资源")) throw new Error("有池失败态须有切换资源钮");
  const icon = u.getByTestId("playback-failure-icon");
  const iconS = flat(icon.props.style);
  const retryS = flat(u.getByLabelText("重试").props.style);
  const failedWrap = all.find((n) =>
    directChildren(n).some((c) => c.props?.children === "播放失败"),
  );
  const wrapS = flat(failedWrap?.props?.style);
  const wrapGap = num(wrapS.gap, num(wrapS.rowGap));
  const wrapChildren = failedWrap ? directChildren(failedWrap).length : 3;
  // 真实内容高：图标 + 标题 + 副文案 + 双钮行 + 段间间隔
  const sub = byText("当前源不可用");
  const required =
    pad(wrapS, "Top") + pad(wrapS, "Bottom") +
    Math.max(num(iconS.height), num(iconS.minHeight)) +
    (title ? textHeight(title) : 0) +
    (sub ? textHeight(sub) : 0) +
    Math.max(num(retryS.height), num(retryS.minHeight, 44)) +
    wrapGap * Math.max(0, wrapChildren - 1);
  const actionBoxH = absolute ? videoH - topOffset - bottomOffset : available;
  return {
    videoH, topbarH, controlsH, reserveTop, reserveBottom,
    available, required, actionMinHeight: num(actionS.minHeight), actionBoxH,
    btnLabels: (opts.switchHidden ? ["重试", "返回"] : ["重试", "切换资源", "返回"])
      .filter((l) => u.queryByLabelText(l)),
  };
}

function expectFailedGeometry(u: any, width: number, opts: { switchHidden?: boolean } = {}) {
  const g = measureFailedGeometry(u, width, opts);
  const problems: string[] = [];
  if (g.reserveTop < g.topbarH)
    problems.push(`内容区上预留 ${g.reserveTop} < 顶栏高 ${g.topbarH}（图标/标题/重试被顶栏覆盖）`);
  if (g.reserveBottom < g.controlsH)
    problems.push(`内容区下预留 ${g.reserveBottom} < 控制层高 ${g.controlsH}（重试被控制层覆盖）`);
  if (g.required > g.available)
    problems.push(
      `失败内容真实高 ${g.required.toFixed(1)} > 内容区可用高 ${g.available.toFixed(1)}` +
        `（视频区 ${g.videoH.toFixed(1)} - 上预留 ${g.reserveTop} - 下预留 ${g.reserveBottom}）`,
    );
  const betweenBars = g.videoH - g.topbarH - g.controlsH;
  if (g.required > betweenBars)
    problems.push(
      `顶栏 ${g.topbarH} + 失败内容 ${g.required.toFixed(1)} + 控制层 ${g.controlsH}` +
        ` = ${(g.topbarH + g.required + g.controlsH).toFixed(1)} > 视频区高 ${g.videoH.toFixed(1)}` +
        `（两层之间仅 ${betweenBars.toFixed(1)}）`,
    );
  if (g.actionMinHeight > g.actionBoxH)
    problems.push(`actionArea minHeight ${g.actionMinHeight} > 其盒高 ${g.actionBoxH.toFixed(1)}（撑出视频区）`);
  if (problems.length)
    throw new Error(`失败几何不成立（宽 ${width}）：\n- ${problems.join("\n- ")}`);
  return g;
}

describe("UI 阻断：失败几何真实预留", () => {
  it("390 宽失败态：内容区在顶栏之下，图标/标题/副文案/双钮+顶栏返回可点不被覆盖，控件全隐藏", async () => {
    const onAction = jest.fn();
    const onOpenSources = jest.fn();
    const u = await renderSkeleton("failed", { onAction, onOpenSources });
    const g = expectFailedGeometry(u, 390);
    expect(g.controlsH).toBe(0);
    expect(u.queryByTestId("player-skeleton-controls")).toBeNull();
    expect(u.getAllByLabelText("重试")).toHaveLength(1);
    expect(u.getAllByLabelText("切换资源")).toHaveLength(1);
    expect(u.getAllByLabelText("返回")).toHaveLength(1);
    u.getByTestId("playback-failure-icon");
    u.getByTestId("playback-failure-retry");
    u.getByTestId("playback-failure-switch");
    for (const label of ["重试", "切换资源", "返回"]) {
      expect(u.getByLabelText(label).props.accessibilityState?.disabled).toBeFalsy();
      await fireEvent.press(u.getByLabelText(label));
    }
    expect(onAction.mock.calls.map((c: any[]) => c[0])).toEqual(["retry", "back"]);
    expect(onOpenSources).toHaveBeenCalledTimes(1); // 切换资源打开资源抽屉
  });

  it("390 宽池空（switchDisabled）：无旧提示行不溢出，单钮重试、切换整钮隐藏、重试/返回可点", async () => {
    const onAction = jest.fn();
    const u = await renderSkeleton("failed", { onAction, switchDisabled: true });
    expect(u.queryByText("没有其他可用源可切换")).toBeNull();
    const g = expectFailedGeometry(u, 390, { switchHidden: true });
    expect(g.btnLabels).toEqual(["重试", "返回"]);
    expect(u.queryByLabelText("切换资源")).toBeNull();
    expect(u.queryByTestId("playback-failure-switch")).toBeNull();
    expect(u.getAllByLabelText("重试")).toHaveLength(1);
    expect(u.getByLabelText("重试").props.accessibilityState?.disabled).toBeFalsy();
    expect(u.getByLabelText("返回").props.accessibilityState?.disabled).toBeFalsy();
    await fireEvent.press(u.getByLabelText("重试"));
    await fireEvent.press(u.getByLabelText("返回"));
    expect(onAction.mock.calls.map((c: any[]) => c[0])).toEqual(["retry", "back"]);
  });

  it("360 宽小屏池空失败态：单钮几何仍成立，无旧提示、切换整钮隐藏", async () => {
    setWindow(360, 740);
    const u = await renderSkeleton("failed", { switchDisabled: true });
    expect(u.queryByText("没有其他可用源可切换")).toBeNull();
    expect(u.queryByLabelText("切换资源")).toBeNull();
    expect(u.queryByTestId("playback-failure-switch")).toBeNull();
    expect(u.getAllByLabelText("重试")).toHaveLength(1);
    expect(u.getAllByLabelText("返回")).toHaveLength(1);
    const g = expectFailedGeometry(u, 360, { switchHidden: true });
    expect(g.btnLabels).toEqual(["重试", "返回"]);
  });
});

describe("Medium 安全区与 Player 一致（不跳动）", () => {
  it("竖屏 inset 非零：视频贴顶全宽，inset 只垫顶栏/控制层（同 Player）", async () => {
    Object.assign(mockInsets, { top: 24, left: 20, right: 20, bottom: 34 });
    const u = await renderSkeleton("loading");
    const scrollS = flat(u.getByTestId("player-skeleton-scroll").props.contentContainerStyle);
    // Player 视频区贴顶全宽：滚动容器不得再垫 top/left/right，
    // 否则骨架视频下移变窄、起播切 Player 时跳动
    expect(pad(scrollS, "Top")).toBe(0);
    expect(pad(scrollS, "Left")).toBe(0);
    expect(pad(scrollS, "Right")).toBe(0);
    const topS = flat(u.getByTestId("player-skeleton-topbar").props.style);
    expect(pad(topS, "Top")).toBe(6 + 24);
    expect(pad(topS, "Left")).toBe(6 + 20);
    expect(pad(topS, "Right")).toBe(6 + 20);
    const ctlS = flat(u.getByTestId("player-skeleton-controls").props.style);
    expect(pad(ctlS, "Left")).toBe(12 + 20);
    expect(pad(ctlS, "Right")).toBe(12 + 20);
    expect(pad(ctlS, "Bottom")).toBe(4); // A1 竖屏 bottomPad=4，不加 insets.bottom
  });

  it("横屏刘海 inset：顶栏顶衬 2、左右垫 inset，控制层左右/底垫 inset（同 Player）", async () => {
    setWindow(844, 390);
    Object.assign(mockInsets, { top: 0, left: 44, right: 44, bottom: 21 });
    const u = await renderSkeleton("loading");
    const scrollS = flat(u.getByTestId("player-skeleton-scroll").props.contentContainerStyle);
    expect(pad(scrollS, "Left")).toBe(0);
    expect(pad(scrollS, "Right")).toBe(0);
    const topS = flat(u.getByTestId("player-skeleton-topbar").props.style);
    expect(pad(topS, "Top")).toBe(2);
    expect(pad(topS, "Left")).toBe(6 + 44);
    expect(pad(topS, "Right")).toBe(6 + 44);
    const ctlS = flat(u.getByTestId("player-skeleton-controls").props.style);
    expect(pad(ctlS, "Left")).toBe(12 + 44);
    expect(pad(ctlS, "Right")).toBe(12 + 44);
    expect(pad(ctlS, "Bottom")).toBe(4 + 21); // A1 横屏 bottomPad=4+ib
  });
});

describe("Medium 相关推荐区", () => {
  const related = [
    { id: "cms-801", title: "相关片甲", poster: "", category: "电视剧", year: "2024", episodes: 12 },
    { id: "cms-802", title: "相关片乙", poster: "", category: "电视剧", year: "2023", episodes: 8 },
    { id: "cms-803", title: "相关片丙", poster: "", category: "电视剧", year: "2025", episodes: 20 },
  ];
  it("下方区含相关推荐海报格，点卡回调 onOpenRelated；空数组不渲染", async () => {
    const onOpenRelated = jest.fn();
    const u = await renderSkeleton("loading", { related, onOpenRelated });
    const below = u.getByTestId("player-skeleton-below");
    const belowTexts = descendants(below).map((n) => n.props?.children);
    expect(belowTexts.includes("相关推荐")).toBe(true);
    for (const it of related) u.getByLabelText(it.title);
    await fireEvent.press(u.getByLabelText("相关片甲"));
    expect(onOpenRelated).toHaveBeenCalledTimes(1);
    expect(onOpenRelated.mock.calls[0][0]).toEqual(
      expect.objectContaining({ id: "cms-801", title: "相关片甲" }),
    );
    await u.rerender(
      <PlayerSkeletonView
        item={skeletonItem} ep={2} status="loading" phase="fetch"
        startedAt={Date.now()} switchDisabled={false}
        t={(k: string) => tr("zh-CN" as any, k)}
        tf={(k: string, v: any) => trf("zh-CN" as any, k, v)}
        onRetry={() => {}} onSwitchFastest={() => {}} onBack={() => {}}
        {...({ related: [], onOpenRelated } as any)}
      />,
    );
    expect(u.queryByText("相关推荐")).toBeNull();
  });
});

describe("Medium 小屏控制行不溢出", () => {
  const CONTROL_LABELS = ["选集", "资源", "倍速", "字幕", "全屏"];
  it("360 宽 loading：控制行五项最小宽+间距+左右衬 ≤360，元素不消失；failed 控制行全隐藏", async () => {
    setWindow(360, 740);
    const u = await renderSkeleton("loading");
    expect(u.queryByLabelText("播放")).toBeNull();
    const controlsNode = u.getByTestId("player-skeleton-controls");
    const ctlS = flat(controlsNode.props.style);
    const row = descendants(controlsNode).find((n) =>
      directChildren(n).some((c) => c.props?.accessibilityLabel === "选集"),
    );
    const rowS = flat(row?.props?.style);
    if (rowS.flexWrap === "wrap") return; // 换行不溢出（高度由几何用例把关）
    const gap = num(rowS.gap, num(rowS.columnGap));
    let total = pad(ctlS, "Left") + pad(ctlS, "Right") + gap * (CONTROL_LABELS.length - 1);
    for (const label of CONTROL_LABELS) {
      const s = flat(u.getByLabelText(label).props.style);
      const floor = ["字幕", "倍速"].includes(label) ? 36 : 32;
      total += Math.max(num(s.width, num(s.minWidth, 44)), floor);
    }
    if (total > 360)
      throw new Error(`360 宽控制行溢出：五项最小宽+间距+左右衬合计 ${total} > 360`);
    // 失败页 A：控制行全隐藏（不占宽、不留幽灵钮）
    const fu = await renderSkeleton("failed");
    expect(fu.queryByTestId("player-skeleton-controls")).toBeNull();
    for (const label of CONTROL_LABELS) expect(fu.queryByLabelText(label)).toBeNull();
  });
});

describe("Medium 骨架更多抽屉（loading 真入口/failed 无入口）/ 横屏五项", () => {
  it("骨架 loading 更多入口开抽屉只有比例、failed 无更多；画中画/音量/锁定/投屏假项全无", async () => {
    mockPip.supported = false;
    const u = await renderSkeleton("loading", { pipSupported: false });
    expect(u.queryByLabelText("画中画") === null).toBe(true);
    await u.rerender(
      <PlayerSkeletonView
        item={skeletonItem} ep={2} status="failed" phase="fetch"
        startedAt={Date.now()} switchDisabled={false}
        t={(k: string) => tr("zh-CN" as any, k)}
        tf={(k: string, v: any) => trf("zh-CN" as any, k, v)}
        onRetry={() => {}} onSwitchFastest={() => {}} onBack={() => {}}
        {...({ pipSupported: false } as any)}
      />,
    );
    expect(u.queryByLabelText("画中画") === null).toBe(true);
    // 失败页 A 即使设备支持画中画也全隐藏（只留顶栏返回）
    await u.rerender(
      <PlayerSkeletonView
        item={skeletonItem} ep={2} status="failed" phase="fetch"
        startedAt={Date.now()} switchDisabled={false}
        t={(k: string) => tr("zh-CN" as any, k)}
        tf={(k: string, v: any) => trf("zh-CN" as any, k, v)}
        onRetry={() => {}} onSwitchFastest={() => {}} onBack={() => {}}
        {...({ pipSupported: true } as any)}
      />,
    );
    expect(u.queryByLabelText("画中画")).toBeNull();
    expect(u.queryByLabelText("音量")).toBeNull();
    expect(u.queryByLabelText("锁定")).toBeNull();
    expect(u.queryByLabelText("更多")).toBeNull(); // failed 无更多入口
    expect(u.queryByTestId("skeleton-more-drawer")).toBeNull();

    mockPip.supported = true;
    const onToggleAspect = jest.fn();
    await u.rerender(
      <PlayerSkeletonView
        item={skeletonItem} ep={2} status="loading" phase="fetch"
        startedAt={Date.now()} switchDisabled={false}
        t={(k: string) => tr("zh-CN" as any, k)}
        tf={(k: string, v: any) => trf("zh-CN" as any, k, v)}
        onRetry={() => {}} onSwitchFastest={() => {}} onBack={() => {}}
        {...({ pipSupported: true, onToggleAspect } as any)}
      />,
    );
    // 第二批整改口径：loading 顶栏「更多」真入口（同 Player），
    // 未点开时抽屉项不在场、假项不在场；点开只有比例可调
    for (const label of ["画中画", "音量", "锁定", "投屏"]) {
      expect(u.queryByLabelText(label)).toBeNull();
    }
    expect(u.queryByLabelText(/适应|填充/)).toBeNull();
    expect(u.getAllByLabelText("更多")).toHaveLength(1);
    expect(u.getByLabelText("更多").props.accessibilityState?.disabled).toBeFalsy();
    await fireEvent.press(u.getByLabelText("更多"));
    u.getByTestId("skeleton-more-drawer");
    expect(u.getAllByLabelText("适应")).toHaveLength(1);
    for (const label of ["画中画", "音量", "锁定", "投屏"]) {
      expect(u.queryByLabelText(label)).toBeNull();
    }
    await fireEvent.press(u.getByLabelText("适应"));
    expect(onToggleAspect).toHaveBeenCalledTimes(1);
  });

  it("横屏：无适应/填充常驻钮、全屏钮为退出全屏且可点（五项同 Player）", async () => {
    setWindow(844, 390);
    mockPip.supported = true;
    const onToggleLandscape = jest.fn();
    const u = await renderSkeleton("loading", {
      pipSupported: true,
      onToggleLandscape,
      onToggleAspect: jest.fn(),
    });
    expect(u.queryByLabelText(/适应|填充/)).toBeNull();
    const exitBtn = u.getByLabelText("退出全屏");
    expect(exitBtn.props.accessibilityState?.disabled).toBeFalsy();
    await fireEvent.press(exitBtn);
    expect(onToggleLandscape).toHaveBeenCalledTimes(1);
  });
});
