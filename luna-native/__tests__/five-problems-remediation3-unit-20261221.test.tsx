// QA 整改第3轮（封顶轮，2026-12-21 五问题批）新增几何用例：
// - 超时说明 2 行：failReason="timeout" 说明文案长于通用说明，
//   390 宽内容区（358）内中文 32 字×13px=416、英文约 391px，
//   均真实换行 2 行；旧几何 helper（整改2）说明恒按 1 行计高，
//   漏算一行（17px）。本轮按估算文字宽算真实行数计高，无其他源
//   提示同现（switchDisabled 与 failReason 独立接线，可同现）为
//   最坏情形：标题+2 行说明+三钮+提示+间隔须 ≤ 顶栏/控制层之间
//   可用高，且说明不得 numberOfLines=1 截断躲溢出。
// - 英文说明几何：通用英文说明同口径验（不只超时文案）。
// - 360 英文控制行：紧凑档按中文短标签定宽（文字钮 min40），
//   英文 "Subtitles" 文字宽约 49px+左右衬 4 > min40，按钮被
//   文字撑宽，9 钮+左右衬合计超 360。按实际样式（宽/min宽/
//   内衬/字号）+估算文字宽算总宽，元素不消失、视觉高36+可点钮
//   hitSlop 上下各≥4 触摸高≥44（底栏瘦身 A1 口径，不删弱）、
//   不靠单行截断/换行躲溢出（控制行单行同 Player）。
// 文字宽估算取保守下限（CJK 1em、大写 0.62em、小写 0.5em、
// 窄字母 0.28em、数字 0.556em、空格/标点 0.25em，均不高于
// Roboto 实际字宽）：估算已超界即真实必超界，不误报。
// 性能：组件级直测+样式几何计算，无真实等待。
import { act, cleanup, render } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { Dimensions, StyleSheet } from "react-native";
import * as SafeArea from "react-native-safe-area-context";
import { PlayerSkeletonView } from "../src/PlaybackFailure";
import { tr, trf, type LangCode } from "../src/i18n";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);
jest.mock("expo-video", () => {
  const React = require("react");
  const { View } = require("react-native");
  return {
    useVideoPlayer: jest.fn(() => ({})),
    VideoView: React.forwardRef((props: any, ref: any) => {
      React.useImperativeHandle(ref, () => ({}));
      return <View {...props} />;
    }),
    isPictureInPictureSupported: () => false,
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

const setWindow = (width: number, height: number) =>
  Dimensions.set({
    window: { width, height, scale: 2, fontScale: 1 },
    screen: { width, height, scale: 2, fontScale: 1 },
  } as any);

beforeEach(() => {
  setWindow(390, 844);
  Object.assign(mockInsets, { top: 0, left: 0, bottom: 0, right: 0 });
});
afterEach(async () => {
  await act(async () => { cleanup(); });
  Object.assign(mockInsets, { top: 0, left: 0, bottom: 0, right: 0 });
});

const skeletonItem: any = {
  id: "cms-701", title: "骨架整改剧", poster: "https://img.example.com/701.jpg",
  category: "电视剧", year: "2024", episodes: 30, cmsId: "701",
  cmsSourceApi: "https://cms-a.example.com/api", cmsSourceName: "测试源A",
};
const renderSkeleton = (lang: LangCode, extra: any = {}, status: "loading" | "failed" = "failed") =>
  render(
    <PlayerSkeletonView
      item={skeletonItem}
      ep={2}
      status={status}
      phase="fetch"
      startedAt={Date.now()}
      switchDisabled={false}
      t={(k: string) => tr(lang, k)}
      tf={(k: string, v: any) => trf(lang, k, v)}
      onRetry={() => {}}
      onSwitchFastest={() => {}}
      onBack={() => {}}
      onOpenSources={jest.fn()}
      onToggleLandscape={jest.fn()}
      onSelectEpisode={jest.fn()}
      {...extra}
    />,
  );

// ---- 保守文字宽估算与真实换行行数 ----
const charEm = (ch: string): number => {
  if (ch === " ") return 0.25;
  if (/[\u2e80-\uffff]/.test(ch)) return 1; // CJK/全角标点
  if (/[A-Z]/.test(ch)) return 0.62;
  if ("iljtf".includes(ch)) return 0.28;
  if (ch === "r") return 0.33;
  if (/[a-z]/.test(ch)) return 0.5;
  if (/[0-9]/.test(ch)) return 0.556;
  if (".,'".includes(ch)) return 0.25;
  return 0.5;
};
const estimateTextWidth = (text: string, fontSize: number): number =>
  Array.from(text).reduce((sum, ch) => sum + charEm(ch) * fontSize, 0);
/** 贪心换行行数：拉丁按词、CJK 按字；超宽单词按字断行 */
const wrappedLines = (text: string, fontSize: number, availWidth: number): number => {
  const tokens = text.match(/[\u2e80-\uffff]|[^\s\u2e80-\uffff]+|\s+/g) || [];
  let lines = 1;
  let lineW = 0;
  for (const tok of tokens) {
    const w = estimateTextWidth(tok, fontSize);
    if (/^\s+$/.test(tok)) {
      if (lineW > 0 && lineW + w <= availWidth) lineW += w;
      continue;
    }
    if (w > availWidth) {
      // 单 token 超宽：占满当前行后按整行数断行
      if (lineW > 0) lines += 1;
      lines += Math.ceil(w / availWidth) - 1;
      lineW = w % availWidth || availWidth;
      continue;
    }
    if (lineW + w > availWidth) {
      lines += 1;
      lineW = w;
    } else {
      lineW += w;
    }
  }
  return lines;
};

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

/** 失败几何（2026-12-23 失败页 A）：图标+标题（真实换行）+渐变重试
 * 单钮计高；无提示词（desc 三变体/noOther 均不得渲染）、无切换钮、
 * 控件全隐藏（无控制层），顶栏单返回。 */
function measureFailedGeometry(u: any, lang: LangCode, width: number) {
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
  const reserveTop = num(actionS.top) + pad(actionS, "Top");
  const reserveBottom = num(actionS.bottom) + pad(actionS, "Bottom");
  const available = videoH - reserveTop - reserveBottom;

  const all = descendants(actionNode);
  const byText = (txt: string) => all.find((n) => n.props?.children === txt);
  const title = byText(tr(lang, "noPlayUrl"));
  expect(title).toBeTruthy();
  // 无提示词：失败说明三变体与无其他源提示均不渲染（failReason 只进日志）
  for (const key of ["playFailedDesc", "playFailTimeout", "playFailNoTitle", "noOtherSource"]) {
    expect(byText(tr(lang, key))).toBeUndefined();
    expect(u.queryByText(tr(lang, key))).toBeNull();
  }
  expect(u.queryByLabelText(tr(lang, "switchFastestSource"))).toBeNull();
  expect(u.getAllByLabelText(tr(lang, "retry"))).toHaveLength(1);
  expect(u.getAllByLabelText(tr(lang, "back"))).toHaveLength(1);
  u.getByTestId("playback-failure-icon");
  u.getByTestId("playback-failure-retry-gradient");

  const failedWrap = all.find((n) =>
    directChildren(n).some((c) => c.props?.children === tr(lang, "noPlayUrl")),
  );
  const wrapS = flat(failedWrap?.props?.style);
  const wrapGap = num(wrapS.gap, num(wrapS.rowGap));
  const wrapChildren = failedWrap ? directChildren(failedWrap).length : 3;
  const contentWidth =
    Math.min(
      width - pad(actionS, "Left") - pad(actionS, "Right"),
      num(wrapS.maxWidth, width),
    ) - pad(wrapS, "Left") - pad(wrapS, "Right");

  const textBlock = (node: any) => {
    const st = flat(node.props?.style);
    const fontSize = num(st.fontSize, 14);
    const lines = wrappedLines(String(node.props.children), fontSize, contentWidth);
    const lineH = num(st.lineHeight, fontSize * 1.25);
    return { lines, height: lines * lineH, numberOfLines: node.props?.numberOfLines };
  };
  const titleB = textBlock(title);
  const iconS = flat(u.getByTestId("playback-failure-icon").props.style);
  const retryS = flat(u.getByLabelText(tr(lang, "retry")).props.style);
  const retryH = Math.max(num(retryS.height), num(retryS.minHeight, 44));
  const retryW = num(retryS.width);
  const required =
    pad(wrapS, "Top") + pad(wrapS, "Bottom") +
    Math.max(num(iconS.height), num(iconS.minHeight)) +
    titleB.height + retryH +
    wrapGap * Math.max(0, wrapChildren - 1);
  return {
    videoH, topbarH, controlsH, reserveTop, reserveBottom, available, required,
    contentWidth, titleB, retryW, retryH,
  };
}

function expectFailedGeometry(u: any, lang: LangCode, width: number) {
  const g = measureFailedGeometry(u, lang, width);
  const problems: string[] = [];
  if (g.reserveTop < g.topbarH)
    problems.push(`内容区上预留 ${g.reserveTop} < 顶栏高 ${g.topbarH}`);
  if (g.reserveBottom < g.controlsH)
    problems.push(`内容区下预留 ${g.reserveBottom} < 控制层高 ${g.controlsH}`);
  if (g.controlsH !== 0)
    problems.push(`失败页 A 控件须全隐藏，控制层高 ${g.controlsH} ≠ 0`);
  if (g.retryW > g.contentWidth)
    problems.push(`重试单钮宽 ${g.retryW} > 内容宽 ${g.contentWidth}`);
  if (g.required > g.available)
    problems.push(
      `失败内容真实高 ${g.required.toFixed(1)} > 内容区可用高 ${g.available.toFixed(1)}` +
        `（视频区 ${g.videoH.toFixed(1)} - 上预留 ${g.reserveTop} - 下预留 ${g.reserveBottom}；` +
        `标题 ${g.titleB.lines} 行，内容宽 ${g.contentWidth}）`,
    );
  if (problems.length)
    throw new Error(`失败几何不成立（${lang}，宽 ${width}）：\n- ${problems.join("\n- ")}`);
  return g;
}

describe("整改3：失败页 A 无提示词几何不溢出（中/英）", () => {
  it("中文超时 failReason+无其他源：无提示词，390 宽几何成立", async () => {
    const u = await renderSkeleton("zh-CN", {
      failReason: "timeout",
      switchDisabled: true,
    });
    expect(u.queryByText(tr("zh-CN", "playFailTimeout"))).toBeNull();
    expect(u.queryByText(tr("zh-CN", "noOtherSource"))).toBeNull();
    const g = measureFailedGeometry(u, "zh-CN", 390);
    expect(g.titleB.lines).toBe(1);
    expect(g.retryW).toBe(220);
    expect(g.retryH).toBe(48);
    expectFailedGeometry(u, "zh-CN", 390);
  });

  it("英文超时 failReason+无其他源：无提示词，390 宽几何成立", async () => {
    const u = await renderSkeleton("en", {
      failReason: "timeout",
      switchDisabled: true,
    });
    expect(u.queryByText(tr("en", "playFailTimeout"))).toBeNull();
    expect(u.queryByText(tr("en", "noOtherSource"))).toBeNull();
    const g = measureFailedGeometry(u, "en", 390);
    expect(g.titleB.lines).toBe(1);
    expectFailedGeometry(u, "en", 390);
  });

  it("英文通用失败+无其他源：无提示词，390 宽几何成立", async () => {
    const u = await renderSkeleton("en", { switchDisabled: true });
    expect(u.queryByText(tr("en", "playFailedDesc"))).toBeNull();
    expect(u.queryByText(tr("en", "noOtherSource"))).toBeNull();
    expectFailedGeometry(u, "en", 390);
  });
});

describe("整改3：360 英文控制行不溢出", () => {
  it("360 宽英文 loading：控制行 8 钮（删播放UI10a）实际宽+左右衬 ≤360，视觉高36+可点钮hitSlop触摸≥44；failed 控制行全隐藏", async () => {
    setWindow(360, 740);
    const u = await renderSkeleton("en", { switchDisabled: true }, "loading");
    const controlsNode = u.getByTestId("player-skeleton-controls");
    const ctlS = flat(controlsNode.props.style);
    expect(u.queryByLabelText(tr("en", "play"))).toBeNull(); // 骨架删播放钮UI10a
    const labels = [
      "prevEp", "nextEp", "subtitleLabel", "quality",
      "speed", "episodes", "sourcesBtn", "fullscreen",
    ].map((k) => tr("en", k));
    const row = descendants(controlsNode).find((n) =>
      directChildren(n).some((c) => c.props?.accessibilityLabel === labels[0]),
    );
    expect(row).toBeTruthy();
    const rowS = flat(row.props?.style);
    const gap = num(rowS.gap, num(rowS.columnGap));
    let total = pad(ctlS, "Left") + pad(ctlS, "Right") + gap * (labels.length - 1);
    const detail: string[] = [];
    const clickable: string[] = [];
    for (const label of labels) {
      const btn = u.getByLabelText(label);
      const s = flat(btn.props.style);
      // 底栏瘦身 A1：视觉/布局高恒 36（全钮断言，不许回涨撑栏高）；
      // 触摸高不删弱——可点钮须 hitSlop 上下各≥4 补足
      // 36+上+下≥44（同 Player 4/4）；置灰不可点钮无触摸功能，
      // 不虚设 hitSlop（可点范围另在下方锚定防真空）。
      const visualH = Math.max(num(s.height), num(s.minHeight));
      expect(visualH).toBe(36);
      const disabled = btn.props.disabled ?? btn.props.accessibilityState?.disabled;
      if (!disabled) {
        clickable.push(label);
        const hs = btn.props.hitSlop;
        const hsTop = typeof hs === "number" ? hs : num(hs?.top);
        const hsBottom = typeof hs === "number" ? hs : num(hs?.bottom);
        expect(hsTop).toBeGreaterThanOrEqual(4);
        expect(hsBottom).toBeGreaterThanOrEqual(4);
        expect(visualH + hsTop + hsBottom).toBeGreaterThanOrEqual(44);
      }
      // 文字钮被文字撑宽：实际宽 = max(定宽, min宽, 文字宽+左右衬)；
      // flexShrink+单行截断不算防溢出，仍按完整文字宽计
      const textNode = descendants(btn).find(
        (n) => typeof n.props?.children === "string" && n.props.children.length > 0,
      );
      let textW = 0;
      if (textNode) {
        const ts = flat(textNode.props?.style);
        textW =
          estimateTextWidth(String(textNode.props.children), num(ts.fontSize, 13)) +
          pad(s, "Left") + pad(s, "Right");
      }
      const w = Math.max(num(s.width), num(s.minWidth), textW);
      total += w;
      detail.push(`${label}=${w.toFixed(1)}`);
    }
    // 可点范围锚定：资源/全屏取址期可点，触摸44 断言不得真空
    expect(clickable).toEqual(
      expect.arrayContaining([tr("en", "sourcesBtn"), tr("en", "fullscreen")]),
    );
    if (rowS.flexWrap === "wrap" || rowS.flexWrap === "wrap-reverse")
      throw new Error(`360 英文控制行靠换行躲溢出（控制行须单行同 Player）：${detail.join(" ")}`);
    if (total > 360)
      throw new Error(
        `360 英文控制行溢出：8 钮实际宽+左右衬合计 ${total.toFixed(1)} > 360（${detail.join(" ")}，左右衬 ${pad(ctlS, "Left")}+${pad(ctlS, "Right")}）`,
      );
    // 失败页 A：控制行全隐藏，只留顶栏单返回+重试单钮
    const fu = await renderSkeleton("en", { switchDisabled: true });
    expect(fu.queryByTestId("player-skeleton-controls")).toBeNull();
    for (const label of labels) expect(fu.queryByLabelText(label)).toBeNull();
    expect(fu.getAllByLabelText(tr("en", "retry"))).toHaveLength(1);
    expect(fu.getAllByLabelText(tr("en", "back"))).toHaveLength(1);
  });
});
