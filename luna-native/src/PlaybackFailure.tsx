// 播放失败/骨架统一状态机 UI（包A L1,L5-L10,L12）：
// 骨架失败态与 Player 错误层共用 PlaybackFailureActions（同一三按钮、
// 同一主次/按压/无障碍/连点禁用语义）；返回统一退出播放链（调用方实现）。
// 骨架为播放器形态衔接：黑底（playerBg）+ 16:9 舞台 + 两态等高操作区。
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
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { VideoItem } from "./data";
import { PosterImage } from "./PosterCard";
import { useThemeTokens, type ThemeTokens } from "./theme";

export type PlaybackFailureLabels = {
  retry: string;
  switchFastest: string;
  back: string;
  noOtherSource: string;
};

export function PlaybackFailureActions({
  labels,
  switchDisabled,
  switchHidden = false,
  onRetry,
  onSwitchFastest,
  onBack,
}: {
  labels: PlaybackFailureLabels;
  switchDisabled: boolean;
  switchHidden?: boolean;
  onRetry: () => void;
  onSwitchFastest: () => void;
  onBack: () => void;
}) {
  const C = useThemeTokens();
  const styles = useMemo(() => makeStyles(C), [C]);
  // L8 连点禁用：任一动作点按后三按钮全禁用至本组件卸载（状态切换）
  const [busy, setBusy] = useState(false);
  const act = (fn: () => void) => () => {
    if (busy) return;
    setBusy(true);
    fn();
  };
  const btn = (
    label: string,
    kind: "primary" | "secondary" | "ghost",
    disabled: boolean,
    onPress: () => void,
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
        kind === "primary" ? styles.btnPrimary : kind === "secondary" ? styles.btnSecondary : styles.btnGhost,
        disabled ? styles.btnDisabled : null,
        pressed && !disabled ? styles.btnPressed : null,
      ]}
    >
      <Text style={[styles.btnText, kind === "ghost" ? styles.btnGhostText : null]}>{label}</Text>
    </Pressable>
  );
  return (
    <View style={styles.actions}>
      {btn(labels.retry, "primary", busy, act(onRetry))}
      {switchHidden ? null : btn(labels.switchFastest, "secondary", busy || switchDisabled, act(onSwitchFastest))}
      {!switchHidden && switchDisabled ? <Text style={styles.noOther}>{labels.noOtherSource}</Text> : null}
      {btn(labels.back, "ghost", busy, act(onBack))}
    </View>
  );
}

export type SkeletonPhase = "fetch" | "switch";

export function PlayerSkeletonView({
  item,
  ep,
  status,
  phase,
  startedAt,
  switchDisabled,
  t,
  tf,
  onRetry,
  onSwitchFastest,
  onBack,
}: {
  item: VideoItem;
  ep: number;
  status: "loading" | "failed";
  phase: SkeletonPhase;
  startedAt: number;
  switchDisabled: boolean;
  t: (key: string) => string;
  tf: (key: string, vars: Record<string, any>) => string;
  onRetry: () => void;
  onSwitchFastest: () => void;
  onBack: () => void;
}) {
  const C = useThemeTokens();
  const insets = useSafeAreaInsets();
  const { width, height, fontScale } = useWindowDimensions();
  const landscape = width > height;
  const styles = useMemo(() => makeStyles(C), [C]);
  // L5 已等秒数：loading 期间 500ms tick，卸载/落失败即停
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (status !== "loading") return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [status, startedAt]);
  const elapsed = Math.max(0, Math.floor((now - startedAt) / 1000));
  // L7 失败播报（iOS announce + Android liveRegion 双通道）
  useEffect(() => {
    if (status !== "failed") return;
    try {
      AccessibilityInfo.announceForAccessibility(`${t("noPlayUrl")}。${t("playFailedDesc")}`);
    } catch { /* 播报失败不阻断 */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);
  const sourceName = item.cmsSourceName || t("sourceUnknown");
  const episodesKnown = typeof item.episodes === "number" && item.episodes > 0;
  const showEp = ep > 1 || !episodesKnown || (item.episodes || 1) > 1;
  const initial = Array.from(String(item.title || "?"))[0] || "?";
  return (
    <View testID="player-skeleton" style={styles.root}>
      <ScrollView
        testID="player-skeleton-scroll"
        contentContainerStyle={[
          styles.scrollContent,
          {
            paddingTop: insets.top + 24,
            paddingBottom: insets.bottom + 24,
            paddingLeft: insets.left + 24,
            paddingRight: insets.right + 24,
          },
        ]}
      >
        <View
          testID="player-skeleton-content"
          style={[styles.content, landscape ? styles.contentRow : styles.contentCol]}
        >
          <View
            testID="player-skeleton-poster"
            accessible
            accessibilityLabel={`${item.title} ${sourceName}`}
            style={[
              styles.stage,
              landscape ? styles.stageLandscape : fontScale > 1.3 ? styles.stageLargeFont : styles.stagePortrait,
            ]}
          >
            <View style={styles.posterThumb}>
              <PosterImage
                uri={item.poster}
                sourceApi={item.cmsSourceApi}
                style={styles.posterImg}
                fallback={
                  <View style={styles.posterFallback}>
                    <Text style={styles.posterInitial}>{initial}</Text>
                    <Feather name="play" size={20} color={C.textOnMedia2} />
                    <Text style={styles.posterSource} numberOfLines={1}>{sourceName}</Text>
                  </View>
                }
              />
            </View>
          </View>
          <View style={[styles.side, landscape ? styles.sideLandscape : null]}>
            <View style={styles.titleRow}>
              <Text style={styles.title} numberOfLines={2}>{item.title}</Text>
              {showEp ? <Text style={styles.titleEp}>{tf("epSuffixDot", { v0: ep })}</Text> : null}
            </View>
            {/* L12 两态等高操作区：loading/failed 切换不跳动 */}
            <View testID="player-skeleton-actions" style={styles.actionArea}>
              {status === "loading" ? (
                <View testID="source-switch-loading" style={styles.loadingWrap}>
                  <ActivityIndicator testID="player-skeleton-spinner" color={C.purpleBright} />
                  <Text style={styles.loadingText}>
                    {phase === "switch"
                      ? tf("skeletonLoadingSwitch", { v0: elapsed })
                      : tf("skeletonLoadingFrom", { v0: sourceName, v1: elapsed })}
                  </Text>
                  <Text style={[styles.slowHint, elapsed >= 3 ? null : styles.slowHintHidden]} accessibilityElementsHidden={elapsed < 3} importantForAccessibility={elapsed < 3 ? "no-hide-descendants" : "auto"}>
                    {t("skeletonSlowHint")}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t("back")}
                    onPress={onBack}
                    style={({ pressed }) => [styles.btn, styles.btnGhost, pressed ? styles.btnPressed : null]}
                  >
                    <Text style={[styles.btnText, styles.btnGhostText]}>{t("back")}</Text>
                  </Pressable>
                </View>
              ) : (
                <View style={styles.failedWrap}>
                  <Text style={styles.failedTitle} accessibilityLiveRegion="polite">{t("noPlayUrl")}</Text>
                  <Text style={styles.failedDesc}>{t("playFailedDesc")}</Text>
                  <PlaybackFailureActions
                    labels={{
                      retry: t("retry"),
                      switchFastest: t("switchFastestSource"),
                      back: t("back"),
                      noOtherSource: t("noOtherSource"),
                    }}
                    switchDisabled={switchDisabled}
                    onRetry={onRetry}
                    onSwitchFastest={onSwitchFastest}
                    onBack={onBack}
                  />
                </View>
              )}
            </View>
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

const makeStyles = (C: ThemeTokens) =>
  StyleSheet.create({
    root: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0, zIndex: 1000, backgroundColor: C.playerBg },
    scrollContent: { flexGrow: 1, alignItems: "center", justifyContent: "center" },
    content: { width: "100%", maxWidth: 960, alignItems: "center", gap: 16 },
    contentCol: { flexDirection: "column", maxWidth: 560 },
    contentRow: { flexDirection: "row" },
    stage: {
      aspectRatio: 16 / 9,
      backgroundColor: C.mediaSurface,
      borderRadius: 14,
      overflow: "hidden",
      alignItems: "center",
      justifyContent: "center",
    },
    stagePortrait: { width: "100%" },
    stageLargeFont: { width: "78%" },
    stageLandscape: { flex: 1.2 },
    posterThumb: { height: "88%", aspectRatio: 11 / 15, borderRadius: 10, overflow: "hidden", backgroundColor: C.playerBg },
    posterImg: { width: "100%", height: "100%" },
    posterFallback: { width: "100%", height: "100%", alignItems: "center", justifyContent: "center", gap: 6, paddingHorizontal: 8 },
    posterInitial: { color: C.textOnMedia, fontSize: 34, fontWeight: "700" },
    posterSource: { color: C.textOnMedia2, fontSize: 12, textAlign: "center" },
    side: { width: "100%", alignItems: "center", gap: 12 },
    sideLandscape: { flex: 1, width: undefined },
    titleRow: { flexDirection: "row", alignItems: "center", justifyContent: "center", maxWidth: "100%" },
    title: { color: C.textOnMedia, fontSize: 16, fontWeight: "600", textAlign: "center", flexShrink: 1 },
    titleEp: { color: C.textOnMedia, fontSize: 16, fontWeight: "600", flexShrink: 0 },
    actionArea: { minHeight: 216, width: "100%", alignSelf: "stretch", justifyContent: "center" },
    loadingWrap: { alignItems: "center", alignSelf: "stretch", width: "100%", gap: 10 },
    loadingText: { color: C.textOnMedia, fontSize: 14, textAlign: "center" },
    slowHint: { color: C.textOnMedia2, fontSize: 13, textAlign: "center" },
    slowHintHidden: { opacity: 0 },
    failedWrap: { alignItems: "center", alignSelf: "stretch", width: "100%", gap: 8 },
    failedTitle: { color: C.textOnMedia, fontSize: 15, fontWeight: "600", textAlign: "center" },
    failedDesc: { color: C.textOnMedia2, fontSize: 13, textAlign: "center" },
    actions: { flexDirection: "column", alignSelf: "stretch", width: "100%", gap: 10, marginTop: 8 },
    btn: {
      minHeight: 44,
      width: "100%",
      alignSelf: "stretch",
      alignItems: "center",
      justifyContent: "center",
      borderRadius: 8,
      paddingHorizontal: 12,
    },
    btnPrimary: { backgroundColor: C.purple },
    btnSecondary: { backgroundColor: C.mediaSurface },
    btnGhost: { borderWidth: 1, borderColor: C.textOnMedia2 },
    btnDisabled: { opacity: 0.45 },
    btnPressed: { opacity: 0.72 },
    btnText: { color: C.onPurple, fontSize: 14, fontWeight: "600", textAlign: "center" },
    btnGhostText: { color: C.textOnMedia },
    noOther: { color: C.textOnMedia2, fontSize: 13, textAlign: "center" },
  });
