// QA 用例（测试先行，2026-12-23 失败页 A，Lu 已确认界面）
// 只 QA 改用例，不改业务代码。断言即验收标准（原型
// failure-page-prototypes.html 方案 A / all-interfaces.html ①）：
// ① 海报压暗做背景（poster + rgba(0,0,0,0.55) 压暗层保留）+ 居中
//    图标（新 testID="playback-failure-icon"）+ 标题「无法获取播放地址」；
// ② 只留渐变重试单钮：重试恰 1 个、内含渐变填充（新
//    testID="playback-failure-retry-gradient"，复用 GradientFill 时
//    给其外层/本身挂此 testID 即可），无「切换最快源」钮；
// ③ 顶栏单返回：全屏「返回」恰 1 个（顶栏），可点退出，busy 时不禁用；
// ④ 无提示词：失败说明三变体（playFailedDesc/playFailTimeout/
//    playFailNoTitle）与「没有其他可用源可切换」均不渲染；
// ⑤ 失败时隐藏全部播放控件（控制行/锁屏/音量/画中画），只留顶栏返回；
// ⑥ PlaybackFailureActions 本体同口径（播放器错误层共用）：只渲染
//    重试单钮，无切换/返回/无其他源提示；
// ⑦ 换源 loading 只转圈：spinner 在，无取址文案/慢提示/已查进度文字
//    （进度进日志，见 switch-progress-20261223）。
import { cleanup, fireEvent, render } from "@testing-library/react-native";
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { StyleSheet } from "react-native";
import { PlaybackFailureActions, PlayerSkeletonView } from "../src/PlaybackFailure";
import { tr, trf } from "../src/i18n";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);
jest.mock("expo-video", () => ({
  isPictureInPictureSupported: () => true,
}));

const item: any = {
  id: "cms-701", title: "失败页A剧", poster: "https://img.example.com/701.jpg",
  category: "电视剧", year: "2024", episodes: 3, cmsId: "701",
  cmsSourceApi: "https://cms-a.example.com/api", cmsSourceName: "源A",
};
const renderSkeleton = (extra: any = {}) =>
  render(
    <PlayerSkeletonView
      item={item} ep={2} status="failed" phase="switch"
      startedAt={Date.now()} switchDisabled={false}
      t={(k: string) => tr("zh-CN" as any, k)}
      tf={(k: string, v: any) => trf("zh-CN" as any, k, v)}
      onRetry={() => {}} onSwitchFastest={() => {}} onBack={() => {}}
      onOpenSources={() => {}} onToggleLandscape={() => {}}
      onSelectEpisode={() => {}}
      {...extra}
    />,
  );
const descendants = (node: any, out: any[] = []): any[] => {
  if (!node || typeof node !== "object") return out;
  out.push(node);
  (node.children || []).forEach((c: any) => descendants(c, out));
  return out;
};
const DESC_TEXTS = [
  "当前源无法播放，可重试或切换到其他源。",
  "源站响应超时或较慢，未能及时获取播放地址，可重试或切换到其他源。",
  "所有源均未找到此片，可重试或返回。",
  "没有其他可用源可切换",
];
const CONTROL_LABELS = ["播放", "上一集", "下一集", "字幕", "画质", "倍速", "选集", "资源", "全屏", "锁屏", "音量", "画中画"];

afterEach(async () => { await cleanup(); });

describe("失败页 A 结构（海报压暗+图标+标题+渐变重试单钮+顶栏单返回）", () => {
  it("单返回/单重试/无切换最快源/无提示词/图标标题海报压暗齐全", async () => {
    const u = await renderSkeleton();
    expect(u.getAllByLabelText("返回")).toHaveLength(1);
    expect(u.getAllByLabelText("重试")).toHaveLength(1);
    expect(u.queryByLabelText("切换最快源")).toBeNull();
    expect(u.queryByText("切换最快源")).toBeNull();
    for (const s of DESC_TEXTS) expect(u.queryByText(s)).toBeNull();
    u.getByText("无法获取播放地址");
    u.getByTestId("playback-failure-icon");
    // 海报 + 压暗层（.55 单层，不死黑）
    const poster = u.getByTestId("player-skeleton-poster");
    const shades = descendants(poster).map((n) => StyleSheet.flatten(n.props?.style) as any)
      .filter((s) => s?.backgroundColor === "rgba(0,0,0,0.55)");
    expect(shades.length).toBeGreaterThanOrEqual(1);
    // 渐变重试：渐变填充在重试钮子树内
    const retry = u.getByLabelText("重试");
    const grads = descendants(retry).filter((n) => n.props?.testID === "playback-failure-retry-gradient");
    expect(grads).toHaveLength(1);
    // 播放控件全隐藏
    for (const label of CONTROL_LABELS) expect(u.queryByLabelText(label)).toBeNull();
    expect(u.queryByTestId("player-skeleton-spinner")).toBeNull();
  });

  it("异常变体：timeout/all-failed/no-candidate+switchDisabled 均无提示词、仍单钮单返回", async () => {
    for (const extra of [
      { failReason: "timeout" },
      { failReason: "all-failed" },
      { failReason: "no-candidate", switchDisabled: true },
      { failReason: "no-url", switchDisabled: true },
    ]) {
      const u = await renderSkeleton(extra);
      for (const s of DESC_TEXTS) expect(u.queryByText(s)).toBeNull();
      expect(u.getAllByLabelText("返回")).toHaveLength(1);
      expect(u.getAllByLabelText("重试")).toHaveLength(1);
      expect(u.queryByLabelText("切换最快源")).toBeNull();
      await cleanup();
    }
  });

  it("重试/返回可点回调；busy 时重试禁用、返回永不禁用", async () => {
    const onAction = jest.fn();
    const u = await renderSkeleton({ onAction });
    await fireEvent.press(u.getByLabelText("重试"));
    expect(onAction).toHaveBeenCalledWith("retry");
    await fireEvent.press(u.getByLabelText("返回"));
    expect(onAction).toHaveBeenCalledWith("back");
    await cleanup();
    const busy = await renderSkeleton({ onAction, busyAction: "retry" });
    expect(busy.getByLabelText("重试").props.accessibilityState?.disabled).toBe(true);
    const back = busy.getByLabelText("返回");
    expect(back.props.accessibilityState?.disabled).not.toBe(true);
    expect(back.props.disabled).not.toBe(true);
  });

  it("PlaybackFailureActions 本体只渲染重试单钮（播放器错误层同口径）", async () => {
    const onAction = jest.fn();
    const u = await render(
      <PlaybackFailureActions
        labels={{ retry: "重试", switchFastest: "切换最快源", back: "返回", noOtherSource: "没有其他可用源可切换" }}
        switchDisabled
        busyAction={null}
        onAction={onAction}
      />,
    );
    expect(u.getAllByLabelText("重试")).toHaveLength(1);
    expect(u.queryByLabelText("切换最快源")).toBeNull();
    expect(u.queryByLabelText("返回")).toBeNull();
    expect(u.queryByText("没有其他可用源可切换")).toBeNull();
    const grads = descendants(u.getByLabelText("重试"))
      .filter((n) => n.props?.testID === "playback-failure-retry-gradient");
    expect(grads).toHaveLength(1);
    await fireEvent.press(u.getByLabelText("重试"));
    expect(onAction).toHaveBeenCalledWith("retry");
  });
});

describe("换源 loading 只转圈（无进度/取址文字）", () => {
  it("phase=switch：spinner 在，无已查 N/M、无正在切换文案、无慢提示", async () => {
    const u = await renderSkeleton({ status: "loading", phase: "switch" });
    expect(u.getByTestId("player-skeleton-spinner")).toBeTruthy();
    expect(u.queryByText(/已查 \d+\/\d+ 个源/)).toBeNull();
    expect(u.queryByText(/正在切换到最快源/)).toBeNull();
    expect(u.queryByText(/源站较慢/)).toBeNull();
    expect(u.getAllByLabelText("返回")).toHaveLength(1);
  });
});
