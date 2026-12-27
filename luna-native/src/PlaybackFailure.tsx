// 播放失败/骨架统一状态机 UI：
// - 失败页 A（2026-12-23，Lu 确认原型）：海报压暗单层 .55 做背景 +
//   居中图标 + 标题 + 渐变重试单钮（220×48 胶囊）；顶栏只留一个
//   返回（+标题），无切换最快源、无提示词、播放控件全隐藏；
//   busy 时重试禁用、返回永不禁用。PlaybackFailureActions 同口径
//   只渲染重试单钮（播放器错误层共用，返回由播放器顶栏承接）。
// - 换源/取址 loading 只转圈：无取址文案/慢提示/进度文字，换源
//   进度（已查 N/M）进诊断日志（App resolver 记录）。
// - 骨架下方内容区（标题/元信息/源卡/简介/选集/相关推荐）两态
//   保留真实数据与控件；安全区同 Player（视频贴顶全宽，inset 只
//   垫顶栏/控制层）；根底随主题（浅色不整屏黑底）。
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
import { isPictureInPictureSupported } from "expo-video";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { episodeRangeLabel, getEpisodePage, type VideoItem } from "./data";
import { GradientFill } from "./GradientFill";
import { PosterCard, PosterImage } from "./PosterCard";
import { lightTokens, useThemeTokens, type ThemeTokens } from "./theme";
import { bottomBarMetrics, playerGeometry } from "./landscapeLayout";
import { buildPlayerMeta } from "./playerMeta";
export { buildPlayerMeta };

// 与 Player.tsx 共用的几何常量（防骨架/播放器布局漂移）
export const playerLayout = {
  videoAspect: 16 / 9,
  topbarMinHeight: 44,
  errorMaxWidth: 420,
  // 失败页 A 内容高（2026-12-23）：图标 64 + 间隔 14 + 标题 20 +
  // 间隔 14 + 渐变重试钮 48 + 上下呼吸 12 = 172（无提示词/无切换钮，
  // 控件全隐藏，顶栏之外预留）
  failedContentH: 172,
};

/** 失败内容预留高随系统字体放大：固定段图标/钮/间隔 152，
 *  可缩放段标题 20；fontScale=1 时 = playerLayout.failedContentH（172） */
export const failedContentHeight = (fontScale?: number): number =>
  Math.round(152 + 20 * Math.max(1, fontScale || 1));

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
  busyAction,
  onAction,
  onRetry,
}: {
  labels: PlaybackFailureLabels;
  // 失败页 A（2026-12-23）：只渲染渐变重试单钮，无切换最快源/返回/
  // 无其他源提示（返回只留顶栏一个，由骨架/播放器顶栏承接）。
  // switchDisabled/switchHidden/layout/onSwitchFastest/onBack 保留
  // 签名兼容旧调用方，不再渲染对应控件。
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
  // 兼容旧调用方（无 onAction）：本地连点禁用；新受控路径不自持 busy
  const [legacyBusy, setLegacyBusy] = useState(false);
  const controlled = typeof onAction === "function";
  const busy = controlled ? busyAction != null : legacyBusy;
  const pressRetry = () => {
    if (busy) return;
    if (controlled) onAction!("retry");
    else {
      setLegacyBusy(true);
      onRetry?.();
    }
  };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={labels.retry}
      accessibilityState={{ disabled: busy }}
      disabled={busy}
      onPress={pressRetry}
      style={({ pressed }) => [
        styles.retryBtn,
        busy ? styles.btnDisabled : null,
        pressed && !busy ? styles.btnPressed : null,
      ]}
    >
      <View testID="playback-failure-retry-gradient" pointerEvents="none" style={styles.retryGradient}>
        <GradientFill />
      </View>
      <Feather name="refresh-cw" size={17} color={C.onPurple} />
      <Text style={styles.btnText} numberOfLines={1}>{labels.retry}</Text>
    </Pressable>
  );
}

export type SkeletonPhase = "fetch" | "switch";
export type SkeletonFailReason = "timeout" | "no-candidate" | "all-failed" | "no-url";

export function PlayerSkeletonView({
  item,
  ep,
  status,
  phase: _phase,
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
  const failedContentH = failedContentHeight(fontScale);
  const pip = pipSupported ?? (() => {
    try {
      return isPictureInPictureSupported();
    } catch {
      return false;
    }
  })();
  // 失败页 A 无提示词：failReason 只进诊断日志（App 侧），界面不渲染
  void failReason;
  // 失败播报单通道（整改 Low）：只走失败标题 accessibilityLiveRegion，
  // 不再 announceForAccessibility 双通道重复播报（同 Player 失败）
  const sourceName = isLive ? "" : item.cmsSourceName || t("localRecord");
  const geo = playerGeometry({ w: width, h: height, landscape, insets, isLive, bottomBarHeight: controlsH, topbarH, controlsVisible: true });
  const episodesKnown = typeof item.episodes === "number" && item.episodes > 0;
  const totalEps = episodesKnown ? (item.episodes as number) : 0;
  const isDrama = totalEps > 1 || ep > 1;
  const showEp = ep > 1 || !episodesKnown || totalEps > 1;
  const initial = Array.from(String(item.title || "?"))[0] || "?";
  const meta = buildPlayerMeta(item);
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
      hitSlop={opts.disabled ? undefined : { top: 4, bottom: 4 }}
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
                ? { minHeight: topbarH + failedContentH }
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
                    </View>
                }
              />
              <View style={styles.posterShade} />
            </View>
            {/* 顶栏：返回+标题两态保留（失败页 A 唯一返回）；音量/画中画
                只在取址期置灰，失败态隐藏 */}
            <View
              testID="player-skeleton-topbar"
              style={[
                styles.topbar,
                failed ? styles.topbarFailed : null,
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
                accessibilityRole="button"
                accessibilityLabel={t("back")}
              >
                <Feather name="arrow-left" size={22} color={C.textOnMedia} />
              </Pressable>
              <Text style={styles.topTitle} numberOfLines={1}>
                {item.title}
                {showEp ? tf("epSuffixDot", { v0: ep }) : ""}
              </Text>
              {/* 失败页 A 控件全隐藏：音量/画中画只在取址期置灰保留 */}
              {failed ? null : disabledIcon(t("volumeLabel"), "volume-2")}
              {failed ? null : pip ? disabledIcon(t("pip"), "picture-in-picture") : null}
            </View>
            {/* 锁屏钮右边缘（同播放器 36%），取址期置灰；失败页 A 隐藏 */}
            {failed ? null : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("lockBtn")}
              accessibilityState={{ disabled: true }}
              disabled
              hitSlop={{ top: 2, bottom: 2, left: 2, right: 2 }}
              style={[styles.lockBtn, { right: geo.lockPlacement.right, top: geo.lockPlacement.top as any }, styles.btnDisabled]}
            >
              <Feather name="lock" size={17} color={C.textOnMedia} />
            </Pressable>
            )}
            {/* 中央状态：loading 只转圈；failed 图标+标题+渐变重试单钮
                （海报压暗 .55 单层，无额外遮罩） */}
            <View
              testID="player-skeleton-actions"
              // 内容区位于顶栏之下（loading 再避控制层）：上下偏移按
              // 实际高真实预留，图标/标题/重试钮不被覆盖
              style={[
                styles.actionArea,
                {
                  top: topbarH,
                  bottom: failed ? 0 : controlsH,
                  minHeight: failed ? failedContentH : 0,
                },
              ]}
            >
              {status === "loading" ? (
                // 换源/取址只转圈：无取址文案/慢提示/进度文字（进度进诊断日志）
                <View testID="source-switch-loading" style={styles.loadingWrap}>
                  <ActivityIndicator testID="player-skeleton-spinner" size="large" color={C.textOnMedia} accessibilityLabel={t("loading")} />
                </View>
              ) : (
                <View style={styles.failedWrap}>
                  <View testID="playback-failure-icon" style={styles.failedIcon}>
                    <Feather name="alert-circle" size={30} color={C.textOnMedia} />
                  </View>
                  <Text style={styles.failedTitle} accessibilityLiveRegion="polite">{t("noPlayUrl")}</Text>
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
            {/* 底部控制层只在取址期置灰保留；失败页 A 全隐藏 */}
            {failed ? null : (
            <View
              testID="player-skeleton-controls"
              style={[
                styles.controlsWrap,
                {
                  paddingTop: barMetrics.progressHitPadTop,
                  paddingLeft: (compact ? 6 : 10) + insets.left,
                  paddingRight: (compact ? 6 : 10) + insets.right,
                  paddingBottom: barMetrics.bottomPad,
                },
              ]}
            >
              {/* 骨架同构：顶部透明垫层+背景层下移保
                  视觉栏高同 Player，进度置灰不加 hitSlop 不虚设触摸 */}
              <View pointerEvents="none" style={[styles.controlsBg, { top: barMetrics.progressHitPadTop }]} />
              {isLive ? null : (
              <View style={[styles.progressRow, styles.btnDisabled]} pointerEvents="box-none">
                <Text style={styles.ctrlTime} pointerEvents="none" maxFontSizeMultiplier={1.3}>00:00</Text>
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
                <Text style={styles.ctrlTime} pointerEvents="none" maxFontSizeMultiplier={1.3}>--:--</Text>
              </View>
              )}
              <View style={styles.controls}>
                {isDrama ? ctrlIcon(t("prevEp"), "skip-back", { disabled: true }) : null}
                {isDrama ? ctrlIcon(t("nextEp"), "skip-forward", { disabled: true }) : null}
                <View style={styles.ctrlSpacer} pointerEvents="none" />
                {ctrlText(t("subtitleLabel"), t("subtitleLabel"))}
                {ctrlText(t("quality"), t("qualityAuto"))}
                {ctrlText(t("speed"), "1.0×")}
                {isDrama ? ctrlIcon(t("episodes"), "list", { disabled: true }) : null}
                {isLive ? null : ctrlIcon(t("sourcesBtn"), "repeat", {
                  disabled: !onOpenSources,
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
                    hitSlop={!onToggleAspect ? undefined : { top: 4, bottom: 4 }}
                    onPress={onToggleAspect}
                    style={[styles.ctrlTextBtn, compact ? styles.ctrlTextBtnCompact : null, !onToggleAspect ? styles.btnDisabled : null]}
                  >
                    <Text style={[styles.ctrlText, compact ? styles.ctrlTextCompact : null]} numberOfLines={1}>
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
            )}
          </View>
          {/* 下方内容区：真实已知数据+真实控件，不造假；横屏隐藏同播放器 */}
          {landscape ? (
            <View testID="player-skeleton-below" style={styles.belowHidden} />
          ) : (
            <View testID="player-skeleton-below" style={styles.below}>
              <Text style={styles.belowTitle} numberOfLines={2}>{item.title}</Text>
              <Text testID="player-meta" style={styles.belowMeta}>{meta}</Text>
              {isLive || enabledCount === 0 ? null : (
                <View style={styles.sourceCard}>
                  <View style={styles.sourceCardTop}>
                    <Feather name="grid" size={17} color={C.purpleBright} />
                    <View style={styles.sourceMain}>
                      <Text style={styles.sourceCardText} numberOfLines={1}>{sourceName}</Text>
                    </View>
                    {enabledCount > 1 ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t("switchResource")}
                        accessibilityState={{ disabled: !onOpenSources }}
                        disabled={!onOpenSources}
                        onPress={onOpenSources}
                        style={[styles.sourceSwitch, !onOpenSources ? styles.btnDisabled : null]}
                      >
                        <Feather name="repeat" size={14} color={C.onPurple} />
                        <Text style={styles.sourceSwitchText} maxFontSizeMultiplier={1.3}>{t("switchResource")}</Text>
                      </Pressable>
                    ) : null}
                  </View>
                </View>
              )}
              {description ? (
                <View style={styles.synopsis}>
                  <Text style={styles.belowDesc}>
                    {descExpanded || description.length <= 80 ? description : `${description.slice(0, 80)}…`}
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
                    <View style={styles.sectionTitleRow} accessible accessibilityLabel={tf("episodesTotal", { v0: totalEps })}>
                      <Text style={styles.sectionTitle}>{tf("episodesTotal", { v0: totalEps }).split(String(totalEps))[0]}</Text>
                      <Text style={styles.sectionTitle}>{totalEps}</Text>
                      <Text style={styles.sectionTitle}>{tf("episodesTotal", { v0: totalEps }).split(String(totalEps)).slice(1).join(String(totalEps))}</Text>
                    </View>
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
                          accessibilityRole="button"
                          accessibilityState={{ selected: pg === epPage.page }}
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
    // 海报压暗单层 .55（原型 dim），不与图片透明度双层叠暗
    posterShade: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.55)" },
    topbar: {
      position: "absolute", left: 0, right: 0, top: 0, zIndex: 3,
      minHeight: playerLayout.topbarMinHeight,
      flexDirection: "row", alignItems: "center", gap: 0,
      backgroundColor: "rgba(0,0,0,0.35)",
    },
    // 失败页 A 顶栏透明（海报压暗单层 .55，不叠顶栏底衬）
    topbarFailed: { backgroundColor: "transparent" },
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
    loadingWrap: { alignItems: "center", gap: 10 },
    failedWrap: { alignItems: "center", width: "100%", maxWidth: playerLayout.errorMaxWidth, gap: 14 },
    failedIcon: {
      width: 64, height: 64, borderRadius: 32,
      backgroundColor: "rgba(255,255,255,0.1)",
      borderWidth: 1, borderColor: "rgba(255,255,255,0.18)",
      alignItems: "center", justifyContent: "center",
    },
    failedTitle: { color: C.textOnMedia, fontSize: 17, lineHeight: 20, fontWeight: "700", textAlign: "center" },
    // 渐变重试单钮（原型 A）：220×48 胶囊，GradientFill 铺满裁圆角
    retryBtn: {
      width: 220, maxWidth: "100%", minHeight: 48, borderRadius: 999,
      overflow: "hidden", backgroundColor: C.purple,
      flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8,
      paddingHorizontal: 20,
    },
    retryGradient: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0 },
    btnDisabled: { opacity: 0.45 },
    btnPressed: { opacity: 0.72 },
    btnText: { color: C.onPurple, fontSize: 15, lineHeight: 18, fontWeight: "600", textAlign: "center" },
    controlsWrap: {
      position: "absolute", left: 0, right: 0, bottom: 0, zIndex: 3,
      backgroundColor: "transparent",
    },
    controlsBg: {
      position: "absolute", left: 0, right: 0, bottom: 0,
      backgroundColor: "rgba(0,0,0,0.35)",
    },
    // 骨架同构：track 视觉高 20 横竖一致，
    // ctrl* 高 36（可点钮 hitSlop 上下各 4 补触摸高 44 同 Player，
    // 置灰钮不虚设），bottomPad 取 metrics，骨架视觉栏高=Player
    // 视觉栏高=totalH 交接 y 差 0。progressRow
    // 高 44+上下负 margin -12（流高仍 20）同 Player 结构。
    progressRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 0, height: 44, marginTop: -12, marginBottom: -12 },
    progressTrack: {
      flex: 1, height: 20, justifyContent: "center",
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
    sourceCard: {
      flexDirection: "column", alignItems: "stretch", gap: 10, // M新3：同 Player 源卡 gap，交接不跳高
      backgroundColor: C.surface, borderRadius: 14,
      paddingHorizontal: 12, paddingVertical: 10, marginTop: 14,
    },
    sourceCardTop: { flexDirection: "row", alignItems: "center", gap: 10 },
    sourceMain: { flex: 1 },
    sectionTitleRow: { flexDirection: "row", alignItems: "center" },
    sourceCardText: { color: C.text, fontSize: 14, fontWeight: "600" },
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
    sectionTitle: { color: C.text, fontSize: 15, fontWeight: "600", marginBottom: 10, minHeight: 18 },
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
