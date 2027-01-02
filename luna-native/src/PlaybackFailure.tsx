// 播放失败/骨架统一状态机 UI（第二批极简）：
// - 失败态纯深色底无海报、细线图标、标题+一行副文案、双钮
//   重试（实色）+切换资源（描边，打开资源抽屉）；顶栏只留返回+片名，
//   播放控件全隐藏；busy 时双钮禁用、返回永不禁用。
// - 换源/取址 loading 只转圈：无取址文案/慢提示/进度文字。
// - 下方区 BelowSection 三处同构；失败态下方资源整区不显示，
//   简介/选集/相关推荐保留（belowSectionsForPhase）。
import { useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { Feather } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { type VideoItem } from "./data";
import { BelowSection, type BelowSectionKind } from "./BelowSection";
import { Sheet } from "./Sheet";
import { lightTokens, useThemeTokens, type ThemeTokens } from "./theme";
import { bottomBarMetrics } from "./landscapeLayout";
import { buildPlayerMeta } from "./playerMeta";
import { logFeedback } from "./feedbackLog";
import { sourceSpinnerVisible } from "./playbackResolve";
export { buildPlayerMeta };

// 与 Player.tsx 共用的几何常量（防骨架/播放器布局漂移）
export const playerLayout = {
  videoAspect: 16 / 9,
  topbarMinHeight: 44,
  errorMaxWidth: 420,
  // 失败内容高（第二批双钮横排）：图标 64 + 间隔 14 + 标题 20 +
  // 间隔 8 + 副文案 18 + 间隔 14 + 双钮 48 + 上下呼吸 14 = 200
  failedContentH: 200,
};

/** 失败内容预留高随系统字体放大：固定段图标/钮/间隔 162，
 *  可缩放段标题 20+副文案 18；fontScale=1 时 = failedContentH（200） */
export const failedContentHeight = (fontScale?: number, width?: number): number => {
  const fs = Math.max(1, fontScale || 1);
  // 320 大字体双钮换行：两钮横排装不下时按双行高预留
  const wraps = (width === undefined || width <= 340) && fs >= 1.3;
  return Math.round(162 + 38 * fs + (wraps ? 58 : 0));
};

// B3-14 失败页居中布局：内容宽不超屏宽-32（左右各16），
// 按钮最大宽不超内容宽不切边，320/388 两档同口径；
// fontScale 大时按钮可换行但仍居中不右偏
export function failureLayout(width: number, fontScale?: number): {
  contentWidth: number; buttonMaxWidth: number; centered: true;
} {
  void fontScale;
  const w = typeof width === "number" && Number.isFinite(width) && width > 0 ? width : 388;
  const contentWidth = Math.max(0, Math.min(playerLayout.errorMaxWidth, w - 32));
  return { contentWidth, buttonMaxWidth: contentWidth, centered: true };
}

// 失败态下方分区：资源整区不显示，简介/选集/相关保留；
// 播放/取址态含源卡（同屏切换资源只在失败区出现一次）
export function belowSectionsForPhase(phase: string): BelowSectionKind[] {
  return phase === "failed"
    ? ["intro", "episodes", "related"]
    : ["intro", "source", "episodes", "related"];
}

export type PlaybackFailureLabels = {
  retry: string;
  switchFastest: string;
  back: string;
  noOtherSource: string;
  failedSub?: string;
};
export type PlaybackFailureAction = "retry" | "switch" | "back";
export type PlaybackBusyAction = "retry" | "switch" | null;

export function PlaybackFailureActions({
  labels,
  busyAction,
  switchDisabled,
  switchHidden,
  onAction,
  onRetry,
  onSwitchFastest,
}: {
  labels: PlaybackFailureLabels;
  switchDisabled: boolean;
  switchHidden?: boolean;
  busyAction?: PlaybackBusyAction;
  layout?: "column" | "row";
  onAction?: (action: PlaybackFailureAction) => void;
  onRetry?: () => void;
  onSwitchFastest?: () => void;
  onBack?: () => void;
}) {
  const C = useThemeTokens();
  const styles = useMemo(() => makeStyles(C), [C]);
  const [legacyBusy, setLegacyBusy] = useState(false);
  const controlled = typeof onAction === "function";
  const busy = controlled ? busyAction != null : legacyBusy;
  const press = (action: "retry" | "switch") => {
    if (busy) return;
    if (action === "switch" && switchDisabled) return;
    if (controlled) onAction!(action);
    else if (action === "retry") { setLegacyBusy(true); onRetry?.(); }
    else onSwitchFastest?.();
  };
  return (
    <View style={styles.failureActions}>
      <Pressable
        testID="playback-failure-retry"
        accessibilityRole="button"
        accessibilityLabel={labels.retry}
        accessibilityState={{ disabled: busy }}
        disabled={busy}
        onPress={() => press("retry")}
        style={({ pressed }) => [styles.retryBtn, busy ? styles.btnDisabled : null, pressed && !busy ? styles.btnPressed : null]}
      >
        <Feather name="refresh-cw" size={16} color={C.onPurple} />
        <Text style={styles.btnText} numberOfLines={1} maxFontSizeMultiplier={1.3}>{labels.retry}</Text>
      </Pressable>
      {switchHidden ? null : (
        <Pressable
          testID="playback-failure-switch"
          accessibilityRole="button"
          accessibilityLabel={labels.switchFastest}
          accessibilityState={{ disabled: busy || switchDisabled }}
          disabled={busy || switchDisabled}
          onPress={() => press("switch")}
          style={({ pressed }) => [styles.switchBtn, busy || switchDisabled ? styles.btnDisabled : null, pressed && !busy ? styles.btnPressed : null]}
        >
          <Feather name="repeat" size={16} color={C.textOnMedia} />
          <Text style={styles.switchBtnText} numberOfLines={1} maxFontSizeMultiplier={1.3}>{labels.switchFastest}</Text>
        </Pressable>
      )}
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
  startedAt: _startedAt,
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
  enabledCount = 2,
  aspect = "fit",
  onToggleAspect,
  myWatchlist,
  onToggleWatchlist,
  showToast,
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
  // 启用源数（与 Player enabledCount 同口径）：直播/0 无源卡、
  // 单源有卡无切换钮、多源卡+切换钮（交接同构）
  enabledCount?: number;
  aspect?: "fit" | "fill";
  onToggleAspect?: () => void;
  myWatchlist?: string[];
  onToggleWatchlist?: (id: string, item?: VideoItem) => void;
  // 禁用面双反馈接缝：宿主 App 传入既有 showToast（可选，缺省只落日志）
  showToast?: (msg: string) => void;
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
  // 英文 360 合计约 350.9≤360（留真实字宽余量），钮高 36 同 Player；
  // 长标签语言（英文）在 430 宽内也走紧凑档，中文 390 基线不变；
  // 与 Player 同口径无横屏豁免（横屏窄窗 380 非紧凑合计约 392
  // 必溢出且与 Player 逐钮错位，交接跳动）
  const compact = width < 387 || (width < 430 && t("subtitleLabel").length > 4);
  // 安全区同 Player：视频贴顶全宽，inset 只垫顶栏（竖 6+top/横顶衬
  // 2、左右 6+inset）与控制层（左右 10+inset、底取 metrics.bottomPad），起播
  // 切 Player 不跳。两层实际高供中央状态区真实预留（不被覆盖）。
  const topbarPadTop = landscape ? 2 : 6 + insets.top;
  const topbarH = topbarPadTop + 44;
  const isLive = String(item.id || "").startsWith("live-") || item.category === "直播";
  const barMetrics = bottomBarMetrics({ landscape, isLive, insets });
  const progressH = barMetrics.progressH;
  const controlsH = barMetrics.totalH;
  void progressH;
  // 失败内容高随系统字体放大（2 行说明口径，见 failedContentHeight）
  const failedContentH = failedContentHeight(fontScale, width);
  void pipSupported; // 骨架无视频画面，画中画不适用（更多抽屉只放比例）
  // 失败页 A 无提示词：failReason 只进诊断日志（App 侧），界面不渲染
  void failReason;
  // 失败播报单通道（整改 Low）：只走失败标题 accessibilityLiveRegion，
  // 不再 announceForAccessibility 双通道重复播报（同 Player 失败）
  const sourceName = isLive ? "" : item.cmsSourceName || t("localRecord");
  const episodesKnown = typeof item.episodes === "number" && item.episodes > 0;
  const totalEps = episodesKnown ? (item.episodes as number) : 0;
  const isDrama = totalEps > 1 || ep > 1;
  const showEp = ep > 1 || !episodesKnown || totalEps > 1;
  const meta = buildPlayerMeta(item);
  const [descExpanded, setDescExpanded] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [episodeDesc, setEpisodeDesc] = useState(false);
  const [episodePage, setEpisodePage] = useState(() =>
    totalEps > 0 ? Math.floor(Math.max(0, ep - 1) / 30) : 0,
  );
  const dispatch = (action: PlaybackFailureAction) => {
    // 切换资源打开资源抽屉选源（第二批）；无抽屉回调回落最快源
    if (action === "switch" && onOpenSources) { onOpenSources(); return; }
    if (onAction) onAction(action);
    else if (action === "retry") onRetry();
    else if (action === "switch") onSwitchFastest();
    else onBack();
  };
  // 骨架底栏禁用钮双反馈：禁用态只由 a11y 表达、Pressable 不得
  // 真 disabled 吞点击静默；点击 toast+日志双有说明取址期暂不可操作
  const disabledCtlPress = (label: string, reason?: string) => {
    logFeedback(`操作 骨架 ${label}禁用点击: ${item.title} ${reason || "取址/加载期暂不可操作"}`);
    showToast?.(tf("ctlUnavailableLoading", { v0: label }));
  };
  // 控制行按钮（尺寸同 Player：文字钮 min44、全屏图标钮 44，
  // 总宽不超屏宽）；置灰不消失，资源/全屏按态恢复可点
  const ctrlIcon = (
    label: string,
    icon: any,
    opts: { disabled: boolean; onPress?: () => void; wide?: boolean; testID?: string },
  ) => (
    <Pressable
      testID={opts.testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: opts.disabled }}
      hitSlop={{ top: 4, bottom: 4 }}
      onPress={opts.disabled ? () => disabledCtlPress(label) : opts.onPress}
      style={[
        opts.wide ? styles.ctrlBtnWide : styles.ctrlBtn,
        compact ? (opts.wide ? styles.ctrlBtnWideCompact : styles.ctrlBtnCompact) : null,
        opts.disabled ? styles.btnDisabled : null,
      ]}
    >
      <Feather name={icon} size={20} color={C.textOnMedia} />
    </Pressable>
  );
  // 底栏文字钮同 Player ctlTextBtn（min44/紧凑36、高36、衬4/1、
  // 字13/12）；不可用置灰（Player 禁用文字 opacity .35 同口径，
  // 此处整钮 .45 为骨架既有置灰量级），资源钮可点开抽屉
  const ctrlText = (
    label: string,
    text: string,
    testID?: string,
    opts?: { disabled: boolean; onPress?: () => void; onDisabledPress?: () => void },
  ) => {
    const disabled = opts?.disabled ?? true;
    return (
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled }}
        hitSlop={{ top: 4, bottom: 4 }}
        onPress={disabled
          ? () => (opts?.onDisabledPress ? opts.onDisabledPress() : disabledCtlPress(label))
          : opts?.onPress}
        style={[styles.ctrlTextBtn, compact ? styles.ctrlTextBtnCompact : null, disabled ? styles.btnDisabled : null]}
      >
        <Text style={[styles.ctrlText, compact ? styles.ctrlTextCompact : null]} numberOfLines={1}>{text}</Text>
      </Pressable>
    );
  };
  const failed = status === "failed";
  return (
    <View testID="player-skeleton" style={styles.root}>
      <ScrollView
        testID="player-skeleton-scroll"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: insets.bottom + 16 }}
      >
        <View
          testID="player-skeleton-content"
          style={[
            styles.content,
            landscape ? styles.contentRow : styles.contentCol,
            // 横屏内容行高=窗口高，视频区 height:100% 才真撑满
            // （ScrollView 内容高不定，百分比无锚会塌到 minHeight，
            // 与 Player 横屏撑满交接跳动）。整改轮4 R4-M1：竖屏
            // 显式 height:"auto" 覆盖横屏 height 残留（键缺席不
            // 保证清除同一节点残留，横转竖 content 会残留窗口高
            // 撑高竖屏内容区；auto=随内容高，不数值钉死）
            landscape ? { height } : { height: "auto" as const },
          ]}
        >
          <View
            testID="player-skeleton-video"
            style={[
              styles.video,
              // CR-20270101 同 Player 拆基样式：16/9 只挂竖屏非
              // 失败态，失败 minHeight/横屏 flex 不与比例共存反推
              // 容器宽（失败双钮右偏、横屏单侧黑带同根）
              !landscape && !failed ? styles.videoPortrait : null,
              landscape ? styles.videoLandscape : null,
              // CR-20270102 骨架横屏同 Player 口径显式钉死：同一
              // 节点先竖后横 aspectRatio 残留会反推高溢出窗口，
              // 内联显式数值宽高=窗口+flex:0+overflow hidden 裁
              // 溢出（骨架无 geo/screen 口径，不套 screen 尺寸，
              // 窗口尺寸即封顶口径）。整改轮 H1 同 Player 封顶：
              // maxWidth/maxHeight=窗口，宽高恒不溢出窗口
              // （screen 大于窗口时亦然）
              landscape
                ? {
                  width, height, flex: 0,
                  // 整改轮4 R4-M1 同 Player：横屏条目显式
                  // minHeight:0 覆盖竖屏 failed minHeight 残留
                  minHeight: 0,
                  maxWidth: width, maxHeight: height,
                  overflow: "hidden" as const,
                }
                : null,
              // CR-20270102 整改轮 H2 骨架竖屏 loading 显式钉高
              // 同 Player：横屏 height/maxHeight 键缺席不保证清
              // 除同一节点残留，竖屏非失败态显式
              // height=maxHeight=窗口宽*9/16+flex:0 覆盖；失败态
              // 除外（下方 minHeight 居中口径不封顶）
              !landscape && !failed
                ? {
                  height: (width * 9) / 16,
                  // 整改轮4 R4-M1 同 Player：竖屏 loading 条目
                  // 显式 minHeight:0 覆盖 failed minHeight 残留
                  // （failed 转 loading 同一节点，残留>钉高撑高）
                  minHeight: 0,
                  // 整改轮5 R5-M2 同 Player：显式 maxWidth=窗口
                  // 宽覆盖横屏 maxWidth 残留（键缺席不保证清除，
                  // 窄窗横屏残留会封顶退横后更宽竖屏视频区宽）
                  maxWidth: width,
                  maxHeight: (width * 9) / 16, flex: 0,
                }
                : null,
              // 整改轮3 R3-H1 同 Player 口径：failed 态 height/
              // maxHeight 键缺席不保证清除同一节点 loading 钉高
              // （9/16）/横屏残留，残留 maxHeight 小于失败
              // minHeight 会封顶失败区。显式 height=minHeight、
              // maxHeight=窗口高、flex:0 覆盖残留（height 为
              // 失败内容高非 9/16 钉高，R2 守护口径不变）
              failed && !landscape
                ? {
                  minHeight: topbarH + failedContentH,
                  height: topbarH + failedContentH,
                  // 整改轮5 R5-M2 同竖屏 loading：maxWidth 显式
                  // =窗口宽覆盖横屏残留
                  maxWidth: width,
                  maxHeight: height, flex: 0,
                }
                : null,
            ]}
          >
            <View
              testID="player-skeleton-topbar"
              style={[
                styles.topbar,
                failed ? styles.topbarFailed : null,
                { paddingTop: topbarPadTop, paddingLeft: 6 + insets.left, paddingRight: 6 + insets.right },
              ]}
            >
              <Pressable
                style={styles.topBtn}
                onPress={() => dispatch("back")}
                accessibilityRole="button"
                accessibilityLabel={t("back")}
              >
                <Feather name="arrow-left" size={22} color={C.textOnMedia} />
              </Pressable>
              <Text style={styles.topTitle} numberOfLines={1}>
                {item.title}
                {showEp ? tf("epSuffixDot", { v0: ep }) : ""}
              </Text>
              {!isLive && !failed && sourceName ? (
                <View style={styles.topSourceWrap}>
                  {/* 第六批④：源名转圈只绑 switch phase，fetch
                      初始取址不转；占位等宽不塌陷（隐藏时留
                      20 宽空位，源名不跳位） */}
                  <View style={styles.sourceSpinnerSlot}>
                    {sourceSpinnerVisible({ switching: status === "loading", buffering: false, phase }) ? (
                      <ActivityIndicator testID="source-switch-spinner" size="small" color={C.textOnMedia} />
                    ) : null}
                  </View>
                  <Text style={styles.topSource} numberOfLines={1}>{sourceName}</Text>
                </View>
              ) : null}
              {!failed ? (
                <Pressable
                  style={styles.topBtn}
                  accessibilityRole="button"
                  accessibilityLabel={t("moreOptions")}
                  accessibilityState={{ disabled: !onToggleAspect }}
                  disabled={!onToggleAspect}
                  onPress={() => setMoreOpen(true)}
                >
                  <Feather name="more-horizontal" size={20} color={C.textOnMedia} />
                </Pressable>
              ) : null}
            </View>
            <View
              testID="player-skeleton-actions"
              style={[
                styles.actionArea,
                { top: topbarH, bottom: failed ? 0 : controlsH, minHeight: failed ? failedContentH : 0 },
              ]}
            >
              {status === "loading" ? (
                <View testID="source-switch-loading" style={styles.loadingWrap}>
                  <ActivityIndicator testID="player-skeleton-spinner" size="large" color={C.textOnMedia} accessibilityLabel={t("loading")} />
                </View>
              ) : (
                <View style={[styles.failedWrap, { width: "100%", maxWidth: failureLayout(width, fontScale).contentWidth, alignSelf: "center" }]}>
                  <View testID="playback-failure-icon" style={styles.failedIcon}>
                    <Feather name="play-circle" size={40} color={C.muted} />
                  </View>
                  <Text style={styles.failedTitle} accessibilityLiveRegion="polite">{t("playbackFailed")}</Text>
                  <Text style={styles.failedSub}>{t("playbackFailedSub")}</Text>
                  <PlaybackFailureActions
                    labels={{
                      retry: t("retry"),
                      switchFastest: t("switchResource"),
                      back: t("back"),
                      noOtherSource: t("noOtherSource"),
                    }}
                    switchDisabled={switchDisabled}
                    // 池空/单源隐藏切换钮，同 Player enabledCount<=1
                    // 隐藏口径（此前骨架池空只置灰不隐藏）
                    switchHidden={switchDisabled || enabledCount <= 1}
                    busyAction={busyAction}
                    layout="row"
                    onAction={dispatch}
                  />
                </View>
              )}
            </View>
            {failed ? null : (
            <View
              testID="player-skeleton-controls"
              style={[
                styles.controlsWrap,
                {
                  paddingTop: barMetrics.progressHitPadTop,
                  paddingLeft: 12 + insets.left,
                  paddingRight: 12 + insets.right,
                  paddingBottom: barMetrics.bottomPad,
                },
              ]}
            >
              <View pointerEvents="none" style={[styles.controlsBg, { top: barMetrics.progressHitPadTop }]} />
              {isLive ? null : (
              <View style={[styles.progressRow, styles.btnDisabled]} pointerEvents="box-none">
                <Text style={styles.ctrlTime} pointerEvents="none" maxFontSizeMultiplier={1.3}>{" "}</Text>
                <View
                  style={styles.progressTrack}
                  accessibilityLabel={t("playbackProgress")}
                  accessibilityRole="progressbar"
                  accessibilityState={{ disabled: true }}
                >
                  <View style={styles.progressRail} pointerEvents="none" />
                  <View style={styles.progressFill} pointerEvents="none" />
                  <View style={styles.progressThumb} pointerEvents="none" />
                </View>
                <Text style={styles.ctrlTime} pointerEvents="none" maxFontSizeMultiplier={1.3}>{" "}</Text>
              </View>
              )}
              <View style={styles.controls}>
                {/* 底栏五项同 Player：选集/资源/倍速/字幕文字钮+
                    全屏图标钮；直播资源钮在场置灰不隐藏（同
                    Player isLive 禁用口径），选集/倍速/字幕骨架期
                    无抽屉置灰，资源可点开资源抽屉 */}
                {ctrlText(t("episodes"), t("episodes"), "player-ctl-episodes")}
                {ctrlText(t("sourcesBtn"), t("sourcesBtn"), "player-ctl-sources", {
                  disabled: isLive || !onOpenSources, onPress: onOpenSources,
                  onDisabledPress: isLive
                    ? () => {
                        logFeedback(`操作 骨架 资源禁用点击: ${item.title} 直播不可切换资源`);
                        showToast?.(t("liveNoSwitchSource"));
                      }
                    : undefined,
                })}
                {ctrlText(t("speed"), t("speed"), "player-ctl-speed")}
                {ctrlText(t("subtitleLabel"), t("subtitleLabel"), "player-ctl-subtitles")}
                <View style={styles.ctrlSpacer} pointerEvents="none" />
                {ctrlIcon(landscape ? t("exitFullscreen") : t("fullscreen"), landscape ? "minimize" : "maximize", {
                  disabled: !onToggleLandscape, onPress: onToggleLandscape, wide: true, testID: "player-ctl-fullscreen",
                })}
              </View>
            </View>
            )}
          </View>
          {landscape ? (
            <View testID="player-skeleton-below" style={styles.belowHidden} />
          ) : (
            <View testID="player-skeleton-below" style={styles.below}>
              <Text style={styles.belowTitle} numberOfLines={2}>{item.title}</Text>
              <Text testID="player-meta" style={styles.belowMeta}>{meta}</Text>
              <BelowSection
                item={item}
                t={t}
                tf={tf}
                showToast={showToast}
                sections={belowSectionsForPhase(failed ? "failed" : "playing")}
                descExpanded={descExpanded}
                onToggleDesc={() => setDescExpanded(!descExpanded)}
                sourceName={!isLive && enabledCount > 0 ? sourceName : undefined}
                onSwitchSource={enabledCount > 1 ? onOpenSources : undefined}
                switchDisabled={!onOpenSources}
                episodes={isDrama ? {
                  total: totalEps,
                  current: ep,
                  onSelect: onSelectEpisode,
                  desc: episodeDesc,
                  onToggleDesc: () => { setEpisodeDesc(!episodeDesc); setEpisodePage(0); },
                  page: episodePage,
                  onPage: setEpisodePage,
                  selectDisabled: !onSelectEpisode,
                } : null}
                related={related}
                onOpenRelated={onOpenRelated}
                showWatchlistShare={!isLive}
                nowPlayingLabel={!isLive && !failed ? tf("nowPlayingEp", { v0: ep }) : undefined}
                myWatchlist={myWatchlist}
                onToggleWatchlist={onToggleWatchlist}
              />
            </View>
          )}
        </View>
      </ScrollView>
      {/* 更多抽屉（同 Player 入口/标题）：骨架期只有比例可调
          （取址期切换起播生效），投屏/锁屏/画中画无画面不放假项；
          条件挂载防关闭态 Modal 子树标签污染页面查询 */}
      {moreOpen ? (
        <Sheet visible title={t("moreOptions")} closeLabel={t("close")} onClose={() => setMoreOpen(false)}>
          <View testID="skeleton-more-drawer">
            <Pressable
              style={styles.sheetOption}
              accessibilityRole="button"
              accessibilityLabel={aspect === "fill" ? t("aspectFill") : t("aspectFit")}
              accessibilityState={{ selected: aspect === "fill", disabled: !onToggleAspect }}
              disabled={!onToggleAspect}
              onPress={onToggleAspect}
            >
              <Feather name="maximize-2" size={17} color={C.text2} />
              <Text style={styles.sheetOptionText}>{aspect === "fill" ? t("aspectFill") : t("aspectFit")}</Text>
              {aspect === "fill" ? <Feather name="check" size={17} color={C.purpleBright} /> : null}
            </Pressable>
          </View>
        </Sheet>
      ) : null}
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
    // 基样式不带 aspectRatio（CR-20270101 同 Player）：比例只挂
    // 竖屏非失败专属样式，失败/横屏合并样式无 aspectRatio 键
    video: {
      width: "100%",
      backgroundColor: C.playerBg,
      position: "relative",
      overflow: "hidden",
    },
    videoPortrait: { aspectRatio: playerLayout.videoAspect },
    // 整改轮2 L4：删 minHeight:320 下限——短窗横屏（高<320）下限
    // 溢出窗口。实际宽高由渲染处内联显式数值钉死覆盖此处
    // flex/百分比（CR-20270102 同 Player，防比例残留反推高），
    // 此处保留 alignSelf 与撑满兜底口径
    videoLandscape: { flex: 1, width: "100%", height: "100%", alignSelf: "stretch" },
    topbar: {
      position: "absolute", left: 0, right: 0, top: 0, zIndex: 3,
      minHeight: playerLayout.topbarMinHeight,
      flexDirection: "row", alignItems: "center", gap: 0,
      backgroundColor: C.mediaShade,
    },
    // 失败页 A 顶栏透明（海报压暗单层 .55，不叠顶栏底衬）
    topbarFailed: { backgroundColor: "transparent" },
    topBtn: { width: 40, height: 44, alignItems: "center", justifyContent: "center" },
    topTitle: { flex: 1, color: C.textOnMedia, fontSize: 15, fontWeight: "600" },
    // 中央状态区在顶栏与控制层之间（top/bottom 按两层实际高动态
    // 预留，见渲染处）；失败遮罩负偏移铺满全视频区同播放器错误层
    actionArea: {
      position: "absolute", left: 0, right: 0, zIndex: 2,
      alignItems: "center", justifyContent: "center", paddingHorizontal: 16,
    },
    loadingWrap: { alignItems: "center", gap: 10 },
    failedWrap: { alignItems: "center", width: "100%", maxWidth: playerLayout.errorMaxWidth, gap: 14 },
    failedIcon: {
      width: 64, height: 64, alignItems: "center", justifyContent: "center",
    },
    failedTitle: { color: C.textOnMedia, fontSize: 17, lineHeight: 20, fontWeight: "700", textAlign: "center" },
    failureActions: { flexDirection: "row", gap: 10, alignItems: "center", justifyContent: "center", flexWrap: "wrap" },
    retryBtn: {
      minWidth: 128, minHeight: 48, borderRadius: 999, backgroundColor: C.purple, flexShrink: 1,
      flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8,
      paddingHorizontal: 22,
    },
    switchBtn: {
      minWidth: 128, minHeight: 48, borderRadius: 999,
      borderWidth: 1, borderColor: C.mediaBorder,
      flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8,
      paddingHorizontal: 18, flexShrink: 1,
    },
    switchBtnText: { color: C.textOnMedia, fontSize: 15, lineHeight: 18, fontWeight: "600" },
    failedSub: { color: C.textOnMedia2, fontSize: 13, lineHeight: 18, textAlign: "center" },
    topSourceWrap: { flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "38%" },
    sourceSpinnerSlot: { width: 20, height: 20, alignItems: "center", justifyContent: "center" },
  topSource: { color: C.textOnMedia2, fontSize: 13, flexShrink: 1 },
    btnDisabled: { opacity: 0.45 },
    btnPressed: { opacity: 0.72 },
    btnText: { color: C.onPurple, fontSize: 15, lineHeight: 18, fontWeight: "600", textAlign: "center" },
    controlsWrap: {
      position: "absolute", left: 0, right: 0, bottom: 0, zIndex: 3,
      backgroundColor: "transparent",
    },
    controlsBg: {
      position: "absolute", left: 0, right: 0, bottom: 0,
      backgroundColor: C.mediaShade,
    },
    // 骨架同构：track 视觉高 20 横竖一致，
    // ctrl* 高 36（hitSlop 上下各 4 补触摸高 44 同 Player，禁用钮
    // 可点双反馈同口径），bottomPad 取 metrics，骨架视觉栏高=Player
    // 视觉栏高=totalH 交接 y 差 0。progressRow
    // 高 44+上下负 margin -12（流高仍 20）同 Player 结构。
    progressRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 0, height: 44, marginTop: -12, marginBottom: -12 },
    progressTrack: {
      flex: 1, height: 20, justifyContent: "center",
    },
    progressRail: {
      position: "absolute", left: 0, right: 0, height: 4, borderRadius: 2,
      backgroundColor: C.mediaTrack,
    },
    progressFill: { width: "0%", height: 4, borderRadius: 2, backgroundColor: C.purple },
    progressThumb: {
      position: "absolute", left: 0, width: 14, height: 14, borderRadius: 7,
      backgroundColor: C.textOnMedia, marginLeft: -7,
    },
    controls: { flexDirection: "row", alignItems: "center" },
    ctrlBtn: { width: 38, height: 36, alignItems: "center", justifyContent: "center" },
    ctrlBtnWide: { width: 44, height: 36, alignItems: "center", justifyContent: "center" },
    ctrlTextBtn: { minWidth: 44, height: 36, alignItems: "center", justifyContent: "center", paddingHorizontal: 4 },
    // 小屏/长标签紧凑档：图标 36×5+文字 min36×2+"Subtitles"
    // 约 46.9（12 号字+左右衬 1×2）+全屏 40+容器左右衬 12
    // ≈350.9≤360（宽同 Player 紧凑档，高 36 同构）
    ctrlBtnCompact: { width: 36 },
    ctrlBtnWideCompact: { width: 40 },
    ctrlTextBtnCompact: { minWidth: 36, paddingHorizontal: 1 },
    ctrlTime: { color: C.textOnMedia, fontSize: 13, lineHeight: 15, minWidth: 40, textAlign: "center" },
    ctrlSpacer: { flex: 1 },
    ctrlText: { color: C.textOnMedia, fontSize: 13, fontWeight: "600" },
    ctrlTextCompact: { fontSize: 12 },
    below: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 32, backgroundColor: C.bg },
    belowHidden: { width: 0, height: 0 },
    belowTitle: { color: C.text, fontSize: 17, fontWeight: "700" },
    belowMeta: { color: C.muted, fontSize: 13, marginTop: 5, minHeight: 18 },
    sheetOption: {
      flexDirection: "row", alignItems: "center", justifyContent: "space-between",
      backgroundColor: C.surface2, borderRadius: 14,
      paddingHorizontal: 14, paddingVertical: 13, marginBottom: 8, minHeight: 52,
    },
    sheetOptionText: { color: C.text, fontSize: 14 },
  });
