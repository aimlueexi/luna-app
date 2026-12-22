// 播放失败/骨架统一状态机 UI（五问题 P3+P5）：
// - PlaybackFailureActions 受控：busyAction 由 App 状态机持有，组件不
//   自持 busy（旧 onRetry/onSwitchFastest/onBack 签名保留兼容，内部
//   转 onAction；无 onAction 的旧调用方走本地连点禁用兼容路径）。
//   busy 中返回永不禁用（逃生口）；busyAction 清零即恢复可点。
// - 骨架屏为播放器同布局取址态：16:9 视频区（顶栏返回+标题·集数+
//   音量/画中画、右边缘锁屏、中央状态、独立进度行+完整控制行）+
//   下方内容区（标题/元信息含更新/源卡集数+切换资源/简介展开/
//   选集分页正倒序）。取址期不可用控件置灰不消失（原型确认），
//   loading 不另设切换钮（D4，池已自动跑）；失败态控制行「资源」
//   恢复可点、全屏两态可点（onOpenSources/onToggleLandscape/
//   onSelectEpisode 由 App 接线，无回调时置灰不做假控件）；失败
//   三按钮横排在视频区内（44 触摸高）、原因文案分粒度（D5）。
//   整改2 几何：中央内容区按顶栏/控制层实际高真实预留，竖屏失败
//   态视频区扩高容纳两层+失败内容（16:9 塞不下），不重叠不溢出；
//   安全区同 Player（视频贴顶全宽，inset 只垫顶栏/控制层）；下方
//   相关推荐同 Player 网格；360 小屏控制行紧凑档不溢出；画中画
//   仅支持时显示；横屏适应/填充+退出全屏同 Player。几何常量与
//   Player 共用 playerLayout；失败遮罩 .78、海报压暗单层 .55、
//   顶栏/控制行底衬 .35、根底随主题（浅色不整屏黑底）。
import { useEffect, useMemo, useState } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { Feather } from "@expo/vector-icons";
import { isPictureInPictureSupported } from "expo-video";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { episodeRangeLabel, getEpisodePage, type VideoItem } from "./data";
import { PosterCard, PosterImage } from "./PosterCard";
import { lightTokens, useThemeTokens, type ThemeTokens } from "./theme";

// 与 Player.tsx 共用的几何常量（防骨架/播放器布局漂移）
export const playerLayout = {
  videoAspect: 16 / 9,
  topbarMinHeight: 44,
  errorMaxWidth: 420,
  // 失败内容真实高上限（整改3）：标题 20 + 说明 2 行 17×2（中文/
  // 英文超时说明在 390 内容宽 358 内均真实换行 2 行，旧口径恒按
  // 1 行漏算一行）+ 三钮横排 44 + 无其他源提示 16 + 间隔 6×3
  // = 132，另留 8 呼吸 = 140（顶栏/控制层之外预留，见骨架失败
  // 态与 Player 错误层视频区扩高）
  failedContentH: 140,
};

/** 失败内容预留高随系统字体放大：固定段三钮 44+间隔 18=62，
 *  可缩放段标题/2 行说明/提示 70 + 钮文换行增高余量 8；
 *  fontScale=1 时 = playerLayout.failedContentH（140） */
export const failedContentHeight = (fontScale?: number): number =>
  Math.round(62 + 78 * Math.max(1, fontScale || 1));

export type PlaybackFailureLabels = {
  retry: string;
  switchFastest: string;
  back: string;
  noOtherSource: string;
};
export type PlaybackFailureAction = "retry" | "switch" | "back";
export type PlaybackBusyAction = "retry" | "switch" | null;

export function PlaybackFailureActions({
  labels,
  switchDisabled,
  switchHidden = false,
  busyAction,
  layout = "column",
  onAction,
  onRetry,
  onSwitchFastest,
  onBack,
}: {
  labels: PlaybackFailureLabels;
  switchDisabled: boolean;
  switchHidden?: boolean;
  busyAction?: PlaybackBusyAction;
  // row：骨架失败态三钮横排（顶栏+控制层保留时竖排塞不进视频区，
  // 横排仍 44 触摸高）；column：播放器错误层原竖排不变
  layout?: "column" | "row";
  onAction?: (action: PlaybackFailureAction) => void;
  onRetry?: () => void;
  onSwitchFastest?: () => void;
  onBack?: () => void;
}) {
  const C = useThemeTokens();
  const styles = useMemo(() => makeStyles(C), [C]);
  // 兼容旧调用方（无 onAction）：本地连点禁用；新受控路径不自持 busy
  const [legacyBusy, setLegacyBusy] = useState(false);
  const controlled = typeof onAction === "function";
  const busy = controlled ? busyAction != null : legacyBusy;
  const act = (action: PlaybackFailureAction) => () => {
    if (controlled) {
      // 连点防护由 App 状态机幂等（attemptId），返回永不被 busy 吞
      if (busy && action !== "back") return;
      onAction!(action);
      return;
    }
    if (legacyBusy) return;
    setLegacyBusy(true);
    if (action === "retry") onRetry?.();
    else if (action === "switch") onSwitchFastest?.();
    else onBack?.();
  };
  const btn = (
    label: string,
    kind: "primary" | "secondary" | "ghost",
    disabled: boolean,
    onPress: () => void,
    // 横排不等分权重（B1）：英文 "Switch to fastest source"
    // 等分 flex:1 时每钮仅约 114 宽、文字被单行截断；切换钮
    // 权重 2.2（390 宽约 179、360 宽约 163），重试/返回各 1
    // （约 81/74，英文短标签与中文均放得下）
    rowFlex = 1,
  ) => (
    <Pressable
      key={label}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.btn,
        layout === "row" ? [styles.btnRow, { flex: rowFlex }] : styles.btnColumn,
        kind === "primary" ? styles.btnPrimary : kind === "secondary" ? styles.btnSecondary : styles.btnGhost,
        disabled ? styles.btnDisabled : null,
        pressed && !disabled ? styles.btnPressed : null,
      ]}
    >
      {/* 允许换行不截断（B1）：最多 2 行，行高 18×2=36 < 触摸高
          44，换行不撑高按钮行、不破坏失败几何预留 */}
      <Text style={[styles.btnText, kind === "ghost" ? styles.btnGhostText : null]} numberOfLines={2}>{label}</Text>
    </Pressable>
  );
  const noOther = !switchHidden && switchDisabled
    ? <Text style={styles.noOther}>{labels.noOtherSource}</Text>
    : null;
  if (layout === "row") {
    return (
      <View style={styles.actionsRowWrap}>
        <View style={styles.actionsRow}>
          {btn(labels.retry, "primary", busy, act("retry"))}
          {switchHidden ? null : btn(labels.switchFastest, "secondary", busy || switchDisabled, act("switch"), 2.2)}
          {/* 受控路径返回永不禁用；旧兼容路径保持原全禁用语义 */}
          {btn(labels.back, "ghost", controlled ? false : busy, act("back"))}
        </View>
        {noOther}
      </View>
    );
  }
  return (
    <View style={styles.actions}>
      {btn(labels.retry, "primary", busy, act("retry"))}
      {switchHidden ? null : btn(labels.switchFastest, "secondary", busy || switchDisabled, act("switch"))}
      {noOther}
      {/* 受控路径返回永不禁用；旧兼容路径保持原全禁用语义 */}
      {btn(labels.back, "ghost", controlled ? false : busy, act("back"))}
    </View>
  );
}

export type SkeletonPhase = "fetch" | "switch";
export type SkeletonFailReason = "timeout" | "no-candidate" | "all-failed" | "no-url";

export function PlayerSkeletonView({
  item,
  ep,
  status,
  phase,
  startedAt,
  switchDisabled,
  busyAction = null,
  failReason,
  t,
  tf,
  onRetry,
  onSwitchFastest,
  onBack,
  onAction,
  onOpenSources,
  onToggleLandscape,
  onSelectEpisode,
  related,
  onOpenRelated,
  pipSupported,
  aspect = "fit",
  onToggleAspect,
}: {
  item: VideoItem;
  ep: number;
  status: "loading" | "failed";
  phase: SkeletonPhase;
  startedAt: number;
  switchDisabled: boolean;
  busyAction?: PlaybackBusyAction;
  failReason?: SkeletonFailReason;
  t: (key: string) => string;
  tf: (key: string, vars: Record<string, any>) => string;
  onRetry: () => void;
  onSwitchFastest: () => void;
  onBack: () => void;
  onAction?: (action: PlaybackFailureAction) => void;
  // 整改1 UI 契约：控制行资源/源卡切换、控制行全屏、下方选集格
  onOpenSources?: () => void;
  onToggleLandscape?: () => void;
  onSelectEpisode?: (ep: number) => void;
  // 整改2 UI 契约：下方相关推荐（App 传 relatedFor(item)，与 Player
  // 同源同口径；空数组不渲染不造假）、画中画按设备支持显示（缺省同
  // Player 查 isPictureInPictureSupported，prop 可注入覆盖）、横屏
  // 适应/填充（App 接 prefs.aspect，取址期切换即时生效于起播）
  related?: VideoItem[];
  onOpenRelated?: (item: VideoItem) => void;
  pipSupported?: boolean;
  aspect?: "fit" | "fill";
  onToggleAspect?: () => void;
}) {
  const C = useThemeTokens();
  const insets = useSafeAreaInsets();
  const { width, height, fontScale } = useWindowDimensions();
  const landscape = width > height;
  const styles = useMemo(() => makeStyles(C), [C]);
  // 小屏紧凑档（整改3）：旧档按中文短标签定宽（文字 min40），
  // 英文 "Subtitles" 文字宽撑宽按钮，360 宽 9 钮合计 364.6>360
  // 溢出；390 宽非紧凑档英文合计约 398.6 同样溢出。故紧凑档
  // 图标 36/文字 min36+字号 12+左右衬 1/全屏 40/容器左右衬 6，
  // 英文 360 合计约 350.9≤360（留真实字宽余量），触摸高仍 44；
  // 长标签语言（英文）在 430 宽内也走紧凑档，中文 390 基线不变
  const compact = !landscape && (width < 387 || (width < 430 && t("subtitleLabel").length > 4));
  // 安全区同 Player：视频贴顶全宽，inset 只垫顶栏（竖 6+top/横顶衬
  // 2、左右 6+inset）与控制层（左右 10+inset、底 6+bottom），起播
  // 切 Player 不跳。两层实际高供中央状态区真实预留（不被覆盖）。
  const topbarPadTop = landscape ? 2 : 6 + insets.top;
  const topbarH = topbarPadTop + 44;
  const progressH = (landscape ? 2 : 6) * 2 + 24;
  const controlsH = progressH + 44 + 6 + insets.bottom;
  // 失败内容高随系统字体放大（2 行说明口径，见 failedContentHeight）
  const failedContentH = failedContentHeight(fontScale);
  const pip = pipSupported ?? (() => {
    try {
      return isPictureInPictureSupported();
    } catch {
      return false;
    }
  })();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (status !== "loading") return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [status, startedAt]);
  const elapsed = Math.max(0, Math.floor((now - startedAt) / 1000));
  const failDesc = failReason === "timeout"
    ? t("playFailTimeout")
    : failReason === "all-failed"
      ? t("playFailNoTitle")
      : t("playFailedDesc"); // no-candidate 由按钮下 noOtherSource 提示说明，不重复
  useEffect(() => {
    if (status !== "failed") return;
    try {
      AccessibilityInfo.announceForAccessibility(`${t("noPlayUrl")}。${failDesc}`);
    } catch { /* 播报失败不阻断 */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);
  const sourceName = item.cmsSourceName || t("sourceUnknown");
  const episodesKnown = typeof item.episodes === "number" && item.episodes > 0;
  const totalEps = episodesKnown ? (item.episodes as number) : 0;
  const isDrama = totalEps > 1 || ep > 1;
  const showEp = ep > 1 || !episodesKnown || totalEps > 1;
  const initial = Array.from(String(item.title || "?"))[0] || "?";
  // 元信息同播放器口径并含更新（年份·类型·题材·地区·语言·更新至N集）
  const metaParts = [
    item.year, item.category,
    ...(Array.isArray(item.genre) ? item.genre : []),
    item.area, item.lang, item.currentUpdate,
  ].map((x: any) => String(x || "").trim()).filter(Boolean);
  const meta = [...new Set(metaParts)].join(" · ");
  const [descExpanded, setDescExpanded] = useState(false);
  const [episodeDesc, setEpisodeDesc] = useState(false);
  const [episodePage, setEpisodePage] = useState(() =>
    totalEps > 0 ? Math.floor(Math.max(0, ep - 1) / 30) : 0,
  );
  const epPage = totalEps > 1 ? getEpisodePage(totalEps, episodePage, episodeDesc) : null;
  const description = String(item.description || "");
  const dispatch = (action: PlaybackFailureAction) => {
    if (onAction) onAction(action);
    else if (action === "retry") onRetry();
    else if (action === "switch") onSwitchFastest();
    else onBack();
  };
  const disabledIcon = (label: string, icon: any) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: true }}
      disabled
      style={[styles.topIconBtn, styles.btnDisabled]}
    >
      <Feather name={icon} size={20} color={C.textOnMedia} />
      {landscape ? null : <Text style={styles.topIconLabel} numberOfLines={1}>{label}</Text>}
    </Pressable>
  );
  // 控制行按钮（尺寸同 Player：图标钮 38、文字钮 min44、全屏 44，
  // 总宽不超屏宽）；置灰不消失，资源/全屏按态恢复可点
  const ctrlIcon = (
    label: string,
    icon: any,
    opts: { disabled: boolean; onPress?: () => void; wide?: boolean },
  ) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: opts.disabled }}
      disabled={opts.disabled}
      onPress={opts.onPress}
      style={[
        opts.wide ? styles.ctrlBtnWide : styles.ctrlBtn,
        compact ? (opts.wide ? styles.ctrlBtnWideCompact : styles.ctrlBtnCompact) : null,
        opts.disabled ? styles.btnDisabled : null,
      ]}
    >
      <Feather name={icon} size={20} color={C.textOnMedia} />
    </Pressable>
  );
  const ctrlText = (label: string, text: string) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: true }}
      disabled
      style={[styles.ctrlTextBtn, compact ? styles.ctrlTextBtnCompact : null, styles.btnDisabled]}
    >
      <Text style={[styles.ctrlText, compact ? styles.ctrlTextCompact : null]} numberOfLines={1}>{text}</Text>
    </Pressable>
  );
  const failed = status === "failed";
  return (
    <View testID="player-skeleton" style={styles.root}>
      <ScrollView
        testID="player-skeleton-scroll"
        // 视频贴顶全宽同 Player：滚动容器不垫 top/left/right（旧垫法
        // 使骨架视频下移变窄、起播切换跳动）；inset 只垫顶栏/控制层
        contentContainerStyle={{ paddingBottom: insets.bottom + 16 }}
      >
        <View
          testID="player-skeleton-content"
          style={[styles.content, landscape ? styles.contentRow : styles.contentCol]}
        >
          {/* 视频区：与播放器同几何（16:9/横屏撑满），海报暗化背景 */}
          <View
            testID="player-skeleton-video"
            style={[
              styles.video,
              landscape ? styles.videoLandscape : null,
              // 失败态竖屏真实几何：16:9 高（390→219/360→203）容不下
              // 顶栏+失败内容（标题/说明/三钮横排44/无其他源提示）+
              // 控制层，保留两层前提下视频区扩高到三者之和（下方区
              // 随之下移），三钮不被顶栏/控制层覆盖、不溢出
              failed && !landscape
                ? { minHeight: topbarH + controlsH + failedContentH }
                : null,
            ]}
          >
            <View
              testID="player-skeleton-poster"
              accessible
              accessibilityLabel={`${item.title} ${sourceName}`}
              style={styles.poster}
            >
              <PosterImage
                uri={item.poster}
                sourceApi={item.cmsSourceApi}
                style={styles.posterImg}
                fallback={
                  <View style={styles.posterFallback}>
                    <Text style={styles.posterInitial}>{initial}</Text>
                    <Text style={styles.posterSource} numberOfLines={1}>{sourceName}</Text>
                  </View>
                }
              />
              <View style={styles.posterShade} />
            </View>
            {/* 顶栏保留：返回真可用（失败态三按钮返回为唯一无障碍返回，
                顶栏返回视觉保留但无障碍隐藏防双返回），音量/画中画置灰 */}
            <View
              testID="player-skeleton-topbar"
              style={[
                styles.topbar,
                {
                  paddingTop: topbarPadTop,
                  paddingLeft: 6 + insets.left,
                  paddingRight: 6 + insets.right,
                },
              ]}
            >
              <Pressable
                style={styles.topBtn}
                onPress={() => dispatch("back")}
                accessibilityLabel={status === "loading" ? t("back") : undefined}
                accessibilityElementsHidden={status === "failed"}
                importantForAccessibility={status === "failed" ? "no-hide-descendants" : "auto"}
              >
                <Feather name="arrow-left" size={22} color={C.textOnMedia} />
              </Pressable>
              <Text style={styles.topTitle} numberOfLines={1}>
                {item.title}
                {showEp ? tf("epSuffixDot", { v0: ep }) : ""}
              </Text>
              {disabledIcon(t("volumeLabel"), "volume-2")}
              {/* 画中画仅设备支持时显示（同 Player/原型），取址期置灰 */}
              {pip ? disabledIcon(t("pip"), "picture-in-picture") : null}
            </View>
            {/* 锁屏钮右边缘（同播放器 36%），取址期置灰不消失 */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("lockBtn")}
              accessibilityState={{ disabled: true }}
              disabled
              style={[styles.lockBtn, { right: 8 + insets.right }, styles.btnDisabled]}
            >
              <Feather name="lock" size={17} color={C.textOnMedia} />
            </Pressable>
            {/* 中央状态：loading 转圈+取址文案；failed 同播放器错误层
                （全视频区 .78 遮罩，顶栏/控制行在其上保留） */}
            <View
              testID="player-skeleton-actions"
              // 内容区位于顶栏与控制层之间：上下偏移按两层实际高真实
              // 预留，标题/三钮不被覆盖；失败遮罩仍铺满全视频区
              style={[
                styles.actionArea,
                {
                  top: topbarH,
                  bottom: controlsH,
                  minHeight: failed ? failedContentH : 0,
                },
              ]}
            >
              {failed ? (
                <View
                  pointerEvents="none"
                  style={[styles.failedMask, { top: -topbarH, bottom: -controlsH }]}
                />
              ) : null}
              {status === "loading" ? (
                <View testID="source-switch-loading" style={styles.loadingWrap}>
                  <ActivityIndicator testID="player-skeleton-spinner" color={C.purpleBright} />
                  <Text style={styles.loadingText}>
                    {phase === "switch"
                      ? tf("skeletonLoadingSwitch", { v0: elapsed })
                      : tf("skeletonLoadingFrom", { v0: sourceName, v1: elapsed })}
                  </Text>
                  <Text
                    style={[styles.slowHint, elapsed >= 3 ? null : styles.slowHintHidden]}
                    accessibilityElementsHidden={elapsed < 3}
                    importantForAccessibility={elapsed < 3 ? "no-hide-descendants" : "auto"}
                  >
                    {t("skeletonSlowHint")}
                  </Text>
                </View>
              ) : (
                <View style={styles.failedWrap}>
                  <Text style={styles.failedTitle} accessibilityLiveRegion="polite">{t("noPlayUrl")}</Text>
                  <Text style={styles.failedDesc}>{failDesc}</Text>
                  <PlaybackFailureActions
                    labels={{
                      retry: t("retry"),
                      switchFastest: t("switchFastestSource"),
                      back: t("back"),
                      noOtherSource: t("noOtherSource"),
                    }}
                    switchDisabled={switchDisabled}
                    busyAction={busyAction}
                    layout="row"
                    onAction={dispatch}
                  />
                </View>
              )}
            </View>
            {/* 底部：独立进度行（00:00/进度条/--:--）+ 完整控制行，
                置灰不消失；失败态资源恢复可点、全屏两态可点 */}
            <View
              testID="player-skeleton-controls"
              style={[
                styles.controlsWrap,
                {
                  paddingLeft: (compact ? 6 : 10) + insets.left,
                  paddingRight: (compact ? 6 : 10) + insets.right,
                  paddingBottom: 6 + insets.bottom,
                },
              ]}
            >
              <View style={[styles.progressRow, landscape ? styles.progressRowLandscape : null, styles.btnDisabled]}>
                <Text style={styles.ctrlTime}>00:00</Text>
                <View
                  style={styles.progressTrack}
                  accessibilityLabel={t("playbackProgress")}
                  accessibilityRole="progressbar"
                  accessibilityState={{ disabled: true }}
                >
                  <View style={styles.progressRail} />
                  <View style={styles.progressFill} />
                  <View style={styles.progressThumb} />
                </View>
                <Text style={styles.ctrlTime}>--:--</Text>
              </View>
              <View style={styles.controls}>
                {ctrlIcon(t("play"), "play", { disabled: true })}
                {isDrama ? ctrlIcon(t("prevEp"), "skip-back", { disabled: true }) : null}
                {isDrama ? ctrlIcon(t("nextEp"), "skip-forward", { disabled: true }) : null}
                <View style={styles.ctrlSpacer} />
                {ctrlText(t("subtitleLabel"), t("subtitleLabel"))}
                {ctrlText(t("quality"), t("qualityAuto"))}
                {ctrlText(t("speed"), "1.0×")}
                {isDrama ? ctrlIcon(t("episodes"), "list", { disabled: true }) : null}
                {ctrlIcon(t("sourcesBtn"), "repeat", {
                  disabled: !failed || !onOpenSources,
                  onPress: onOpenSources,
                })}
                {/* 横屏适应/填充（同 Player 横屏控制行）：切换 prefs
                    即时生效于起播，无回调时置灰不做假控件 */}
                {landscape ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${t("aspectFit")}/${t("aspectFill")}: ${aspect === "fill" ? t("aspectFill") : t("aspectFit")}`}
                    accessibilityState={{ disabled: !onToggleAspect, selected: aspect === "fill" }}
                    disabled={!onToggleAspect}
                    onPress={onToggleAspect}
                    style={[styles.ctrlTextBtn, !onToggleAspect ? styles.btnDisabled : null]}
                  >
                    <Text style={styles.ctrlText} numberOfLines={1}>
                      {aspect === "fill" ? t("aspectFill") : t("aspectFit")}
                    </Text>
                  </Pressable>
                ) : null}
                {ctrlIcon(landscape ? t("exitFullscreen") : t("fullscreen"), landscape ? "minimize" : "maximize", {
                  disabled: !onToggleLandscape,
                  onPress: onToggleLandscape,
                  wide: true,
                })}
              </View>
            </View>
          </View>
          {/* 下方内容区：真实已知数据+真实控件，不造假；横屏隐藏同播放器 */}
          {landscape ? (
            <View testID="player-skeleton-below" style={styles.belowHidden} />
          ) : (
            <View testID="player-skeleton-below" style={styles.below}>
              <Text style={styles.belowTitle} numberOfLines={2}>{item.title}</Text>
              {meta ? <Text style={styles.belowMeta} numberOfLines={1}>{meta}</Text> : null}
              <View style={styles.sourceCard}>
                <Feather name="grid" size={17} color={C.purpleBright} />
                <View style={styles.sourceMain}>
                  <Text style={styles.sourceCardText} numberOfLines={1}>{sourceName}</Text>
                  {episodesKnown ? (
                    <Text style={styles.sourceSub}>{tf("epCount", { v0: totalEps })}</Text>
                  ) : null}
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("switchResource")}
                  accessibilityState={{ disabled: !onOpenSources }}
                  disabled={!onOpenSources}
                  onPress={onOpenSources}
                  style={[styles.sourceSwitch, !onOpenSources ? styles.btnDisabled : null]}
                >
                  <Feather name="repeat" size={14} color={C.onPurple} />
                  <Text style={styles.sourceSwitchText}>{t("switchResource")}</Text>
                </Pressable>
              </View>
              {description ? (
                <View style={styles.synopsis}>
                  <Text
                    style={styles.belowDesc}
                    numberOfLines={descExpanded ? undefined : 3}
                  >
                    {description}
                  </Text>
                  {description.length > 80 ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={descExpanded ? t("descLess") : t("descMore")}
                      onPress={() => setDescExpanded(!descExpanded)}
                      style={styles.synopsisToggle}
                    >
                      <Text style={styles.synopsisToggleText}>
                        {descExpanded ? t("descLess") : t("descMore")}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : null}
              {epPage ? (
                <View style={styles.epSection}>
                  <View style={styles.episodesHead}>
                    <Text style={styles.sectionTitle}>{tf("episodesTotal", { v0: totalEps })}</Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={episodeDesc ? t("asc") : t("desc")}
                      onPress={() => { setEpisodeDesc(!episodeDesc); setEpisodePage(0); }}
                      style={styles.epOrderBtn}
                    >
                      <Text style={styles.epOrderText}>{episodeDesc ? t("desc") : t("asc")}</Text>
                    </Pressable>
                  </View>
                  {epPage.pages > 1 ? (
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      contentContainerStyle={styles.rangeRow}
                      accessibilityLabel={t("episodePagination")}
                    >
                      {Array.from({ length: epPage.pages }).map((_, pg) => (
                        <Pressable
                          key={pg}
                          style={[styles.chip, pg === epPage.page ? styles.chipActive : null]}
                          onPress={() => setEpisodePage(pg)}
                          accessibilityLabel={tf("showEps", { v0: episodeRangeLabel(pg, totalEps, episodeDesc) })}
                        >
                          <Text style={[styles.chipText, pg === epPage.page ? styles.chipTextActive : null]}>
                            {episodeRangeLabel(pg, totalEps, episodeDesc)}
                            {t("epSuffix")}
                          </Text>
                        </Pressable>
                      ))}
                    </ScrollView>
                  ) : null}
                  <View style={styles.epRow}>
                    {epPage.list.map((n) => (
                      <Pressable
                        key={n}
                        accessibilityRole="button"
                        accessibilityLabel={tf("epTitle", { v0: n })}
                        accessibilityState={{ disabled: !onSelectEpisode, selected: n === ep }}
                        disabled={!onSelectEpisode}
                        onPress={() => onSelectEpisode?.(n)}
                        style={[styles.epBtn, n === ep ? styles.epBtnCurrent : null]}
                      >
                        <Text style={[styles.epBtnText, n === ep ? styles.epBtnTextCurrent : null]}>{n}</Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
              ) : null}
              {/* 相关推荐海报格（原型/Player 下方区）：related 为空或
                  无回调不渲染，不造假；点卡由 App 关骨架开详情 */}
              {related && related.length > 0 && onOpenRelated ? (
                <View style={styles.relatedSection}>
                  <Text style={styles.relatedTitle}>{t("relatedTitle")}</Text>
                  <View style={styles.relatedGrid}>
                    {related.map((it) => (
                      <View key={`skrel-${it.id}`} style={styles.relatedCell}>
                        <PosterCard item={it} fluid onPress={() => onOpenRelated(it)} />
                      </View>
                    ))}
                  </View>
                </View>
              ) : null}
            </View>
          )}
        </View>
      </ScrollView>
    </View>
  );
}

const makeStyles = (C: ThemeTokens) =>
  StyleSheet.create({
    // 根底随主题：浅色用主题底（不整屏黑底），深色保持黑底同视频区
    root: {
      position: "absolute", left: 0, right: 0, top: 0, bottom: 0, zIndex: 1000,
      backgroundColor: C.bg === lightTokens.bg ? C.bg : C.playerBg,
    },
    content: { width: "100%" },
    contentCol: { flexDirection: "column" },
    contentRow: { flexDirection: "row" },
    video: {
      width: "100%",
      aspectRatio: playerLayout.videoAspect,
      backgroundColor: C.playerBg,
      position: "relative",
      overflow: "hidden",
    },
    videoLandscape: { flex: 1, aspectRatio: undefined, minHeight: 320 },
    poster: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0, aspectRatio: playerLayout.videoAspect },
    posterImg: { width: "100%", height: "100%" },
    posterFallback: { width: "100%", height: "100%", alignItems: "center", justifyContent: "center", gap: 6, paddingHorizontal: 8 },
    posterInitial: { color: C.textOnMedia, fontSize: 34, fontWeight: "700" },
    posterSource: { color: C.textOnMedia2, fontSize: 12, textAlign: "center" },
    // 海报压暗单层 .55（原型 dim），不与图片透明度双层叠暗
    posterShade: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.55)" },
    topbar: {
      position: "absolute", left: 0, right: 0, top: 0, zIndex: 3,
      minHeight: playerLayout.topbarMinHeight,
      flexDirection: "row", alignItems: "center", gap: 2,
      backgroundColor: "rgba(0,0,0,0.35)",
    },
    topBtn: { width: 40, height: 44, alignItems: "center", justifyContent: "center" },
    topTitle: { flex: 1, color: C.textOnMedia, fontSize: 15, fontWeight: "600" },
    topIconBtn: { minWidth: 48, height: 44, alignItems: "center", justifyContent: "center", paddingHorizontal: 2 },
    topIconLabel: { color: C.textOnMedia, fontSize: 11, marginTop: 1 },
    lockBtn: {
      position: "absolute", top: "36%", zIndex: 3,
      width: 40, height: 40, borderRadius: 20,
      backgroundColor: "rgba(0,0,0,0.5)",
      alignItems: "center", justifyContent: "center",
    },
    // 中央状态区在顶栏与控制层之间（top/bottom 按两层实际高动态
    // 预留，见渲染处）；失败遮罩负偏移铺满全视频区同播放器错误层
    actionArea: {
      position: "absolute", left: 0, right: 0, zIndex: 2,
      alignItems: "center", justifyContent: "center", paddingHorizontal: 16,
    },
    failedMask: {
      position: "absolute", left: 0, right: 0,
      backgroundColor: "rgba(0,0,0,0.78)",
    },
    loadingWrap: { alignItems: "center", gap: 10 },
    loadingText: { color: C.textOnMedia, fontSize: 14, textAlign: "center" },
    slowHint: { color: C.textOnMedia2, fontSize: 13, textAlign: "center" },
    slowHintHidden: { opacity: 0 },
    failedWrap: { alignItems: "center", width: "100%", maxWidth: playerLayout.errorMaxWidth, gap: 6 },
    failedTitle: { color: C.textOnMedia, fontSize: 17, lineHeight: 20, fontWeight: "700", textAlign: "center" },
    failedDesc: { color: C.textOnMedia2, fontSize: 13, lineHeight: 17, textAlign: "center" },
    actions: { flexDirection: "column", alignSelf: "stretch", width: "100%", gap: 8, marginTop: 4 },
    actionsRowWrap: { alignSelf: "stretch", width: "100%", gap: 6 },
    actionsRow: { flexDirection: "row", alignSelf: "stretch", width: "100%", gap: 8 },
    btn: {
      minHeight: 44, alignSelf: "stretch",
      alignItems: "center", justifyContent: "center",
      borderRadius: 8, paddingHorizontal: 12,
    },
    btnColumn: { width: "100%" },
    btnRow: { flex: 1, paddingHorizontal: 8 },
    btnPrimary: { backgroundColor: C.purple },
    btnSecondary: { backgroundColor: C.mediaSurface },
    btnGhost: { borderWidth: 1, borderColor: C.textOnMedia2 },
    btnDisabled: { opacity: 0.45 },
    btnPressed: { opacity: 0.72 },
    btnText: { color: C.onPurple, fontSize: 14, lineHeight: 18, fontWeight: "600", textAlign: "center" },
    btnGhostText: { color: C.textOnMedia },
    noOther: { color: C.textOnMedia2, fontSize: 12, lineHeight: 16, textAlign: "center" },
    controlsWrap: {
      position: "absolute", left: 0, right: 0, bottom: 0, zIndex: 3,
      backgroundColor: "rgba(0,0,0,0.35)",
    },
    progressRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 6 },
    progressRowLandscape: { paddingVertical: 2 },
    progressTrack: {
      flex: 1, height: 24, justifyContent: "center",
    },
    progressRail: {
      position: "absolute", left: 0, right: 0, height: 4, borderRadius: 2,
      backgroundColor: "rgba(255,255,255,0.45)",
    },
    progressFill: { width: "0%", height: 4, borderRadius: 2, backgroundColor: C.purple },
    progressThumb: {
      position: "absolute", left: 0, width: 14, height: 14, borderRadius: 7,
      backgroundColor: C.textOnMedia, marginLeft: -7,
    },
    controls: { flexDirection: "row", alignItems: "center" },
    ctrlBtn: { width: 38, height: 44, alignItems: "center", justifyContent: "center" },
    ctrlBtnWide: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
    ctrlTextBtn: { minWidth: 44, height: 44, alignItems: "center", justifyContent: "center", paddingHorizontal: 4 },
    // 小屏/长标签紧凑档：图标 36×5+文字 min36×2+"Subtitles"
    // 约 46.9（12 号字+左右衬 1×2）+全屏 40+容器左右衬 12
    // ≈350.9≤360，触摸高仍 44（同 Player 紧凑档）
    ctrlBtnCompact: { width: 36 },
    ctrlBtnWideCompact: { width: 40 },
    ctrlTextBtnCompact: { minWidth: 36, paddingHorizontal: 1 },
    ctrlTime: { color: C.textOnMedia, fontSize: 13, minWidth: 40, textAlign: "center" },
    ctrlSpacer: { flex: 1 },
    ctrlText: { color: C.textOnMedia, fontSize: 13, fontWeight: "600" },
    ctrlTextCompact: { fontSize: 12 },
    below: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 32, backgroundColor: C.bg },
    belowHidden: { width: 0, height: 0 },
    belowTitle: { color: C.text, fontSize: 17, fontWeight: "700" },
    belowMeta: { color: C.muted, fontSize: 13, marginTop: 5 },
    sourceCard: {
      flexDirection: "row", alignItems: "center", gap: 10,
      backgroundColor: C.surface, borderRadius: 14,
      paddingHorizontal: 12, paddingVertical: 10, marginTop: 14,
    },
    sourceMain: { flex: 1 },
    sourceCardText: { color: C.text, fontSize: 14, fontWeight: "600" },
    sourceSub: { color: C.muted, fontSize: 13, marginTop: 2 },
    sourceSwitch: {
      backgroundColor: C.purple, borderRadius: 999,
      paddingHorizontal: 12, paddingVertical: 8, minHeight: 44,
      flexDirection: "row", alignItems: "center", gap: 5,
    },
    sourceSwitchText: { color: C.onPurple, fontSize: 13, fontWeight: "600" },
    synopsis: { marginTop: 14 },
    belowDesc: { color: C.text2, fontSize: 14, lineHeight: 21 },
    synopsisToggle: { alignSelf: "flex-start", minHeight: 44, justifyContent: "center" },
    synopsisToggleText: { color: C.purpleBright, fontSize: 13 },
    epSection: { marginTop: 18 },
    episodesHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
    sectionTitle: { color: C.text, fontSize: 15, fontWeight: "600", marginBottom: 10 },
    epOrderBtn: { paddingHorizontal: 8, paddingVertical: 6, minHeight: 44, justifyContent: "center" },
    epOrderText: { color: C.purpleBright, fontSize: 13 },
    rangeRow: { gap: 8, flexDirection: "row", marginBottom: 10 },
    chip: { backgroundColor: C.surface2, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
    chipActive: { backgroundColor: C.selected },
    chipText: { color: C.text2, fontSize: 13 },
    chipTextActive: { color: C.selectedText },
    epRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    epBtn: {
      width: 52, height: 44, alignItems: "center", justifyContent: "center",
      borderRadius: 14, backgroundColor: C.surface2,
    },
    epBtnCurrent: { backgroundColor: C.purple },
    epBtnText: { color: C.text2, fontSize: 14 },
    // 当前集紫底白字（浅色对比度），不拿正文色压紫底
    epBtnTextCurrent: { color: C.onPurple, fontWeight: "700" },
    // 相关推荐网格同 Player（3 列海报格）
    relatedSection: { marginTop: 18 },
    relatedTitle: { color: C.text, fontSize: 15, fontWeight: "600", marginBottom: 10 },
    relatedGrid: { flexDirection: "row", flexWrap: "wrap", marginHorizontal: -5 },
    relatedCell: { width: "33.333%", paddingHorizontal: 5, marginBottom: 14 },
  });
