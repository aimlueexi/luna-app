// 海报卡片（首页/分类/搜索/详情相关推荐/播放器相关推荐共用）：
// 点按开详情；右上角爱心追剧/取消追剧（对齐原型 .poster-heart）；继续观看行带进度条；
// 无海报/加载失败时渐变占位。

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Animated, Image, Pressable, StyleSheet, Text, View, type ImageStyle, type StyleProp } from "react-native";
import { Feather } from "@expo/vector-icons";
import { getGeneralProxyBase, imageHeaders, proxyFetchUrl, type VideoItem } from "./data";
import { useThemeTokens, type ThemeTokens } from "./theme";

// 共享海报图（各页共用，替代各文件自带的 doubanImageHeaders + Image）：
// attempt0 原 uri + Referer（imageHeaders 唯一实现）；失败后 attempt1 已配通用代理时
// 走代理转发，未配时同 uri 换 Referer（源站 origin ↔ 海报 origin，无可换时去 header）；
// 再失败 attempt2 渲染 fallback。归一：// 补 https、http 升级 https，绝不降级 http；
// uri 变化自动重置 attempt。
export function PosterImage({
  uri,
  sourceApi,
  style,
  fallback,
  onLoad,
  onFail,
}: {
  uri?: string | null;
  sourceApi?: string;
  style?: StyleProp<ImageStyle>;
  fallback?: ReactNode;
  onLoad?: () => void;
  onFail?: () => void;
}) {
  const normalized = (uri || "").trim().replace(/^\/\//, "https://").replace(/^http:\/\//i, "https://");
  const [state, setState] = useState<{ uri: string; attempt: number }>({ uri: normalized, attempt: 0 });
  const attempt = state.uri === normalized ? state.attempt : 0;
  if (!normalized || attempt >= 2) return <>{fallback ?? null}</>;
  let sourceUri = normalized;
  let headers = imageHeaders(normalized, sourceApi);
  if (attempt === 1) {
    const proxyBase = getGeneralProxyBase();
    if (proxyBase) {
      sourceUri = proxyFetchUrl(normalized, proxyBase);
    } else {
      // 换 Referer：当前是源站 origin 就换海报 origin，反之换源站 origin；两者相同/无源站时去 header
      let posterOrigin = "";
      let sourceOrigin = "";
      try {
        posterOrigin = new URL(normalized).origin + "/";
      } catch {
        /* uri 不合法时下方 onError 会走 fallback */
      }
      try {
        sourceOrigin = sourceApi ? new URL(sourceApi).origin + "/" : "";
      } catch {
        sourceOrigin = "";
      }
      const current = headers?.Referer || "";
      const alternate = [sourceOrigin, posterOrigin].find((o) => o && o !== current) || "";
      headers = alternate ? { Referer: alternate } : undefined;
    }
  }
  return (
    <Image
      key={attempt}
      source={{ uri: sourceUri, headers }}
      style={style}
      onLoad={onLoad}
      onError={() => {
        if (attempt >= 1 && onFail) onFail();
        setState({ uri: normalized, attempt: attempt + 1 });
      }}
    />
  );
}

export function PosterCard({
  item,
  showProgress,
  subText,
  fluid,
  onPress,
  isWatchlisted,
  onToggleWatchlist,
  toggleLabel,
  onPlayPress,
  playLabel,
  sourceBadge,
}: {
  item: VideoItem;
  showProgress?: boolean;
  subText?: string;
  fluid?: boolean;
  onPress?: () => void;
  isWatchlisted?: boolean;
  onToggleWatchlist?: (id: string, item?: VideoItem) => void;
  toggleLabel?: string;
  onPlayPress?: () => void;
  playLabel?: string;
  sourceBadge?: string;
}) {
  const C = useThemeTokens();
  const styles = useMemo(() => makeStyles(C), [C]);
  const [imgLoaded, setImgLoaded] = useState(false);
  useEffect(() => { setImgLoaded(false); }, [item.poster]);
  const progress = typeof item.progress === "number" ? Math.min(100, Math.max(0, item.progress)) : 0;
  // 图片加载中脉冲骨架（对齐参考版 pulse skeleton）
  const pulse = useRef(new Animated.Value(0.45)).current;
  useEffect(() => {
    if (imgLoaded || !item.poster) return;
    const anim = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 0.9, duration: 650, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0.45, duration: 650, useNativeDriver: true }),
      ]),
    );
    anim.start();
    return () => anim.stop();
  }, [imgLoaded, item.poster, pulse]);
  // 默认副行（对齐参考版）：currentUpdate 按 "/" 截首段，空时回落类型拼接
  const defaultSub =
    (typeof item.currentUpdate === "string" ? item.currentUpdate : "").split("/")[0].trim()
    || (Array.isArray(item.genre) ? item.genre.filter((g: any) => typeof g === "string").join(" · ") : "")
    || (typeof item.year === "string" ? item.year : "");
  return (
    <Pressable style={fluid ? styles.cardFluid : styles.card} onPress={onPress} accessibilityLabel={item.title}>
      <View style={fluid ? styles.posterWrapFluid : styles.posterWrap}>
        {item.poster ? (
          <>
            {!imgLoaded ? <Animated.View style={[styles.poster, styles.posterSkeleton, { opacity: pulse }]} /> : null}
            <PosterImage
              uri={item.poster}
              sourceApi={(item as any).cmsSourceApi}
              style={styles.poster}
              onLoad={() => setImgLoaded(true)}
              onFail={() => setImgLoaded(true)}
              fallback={
                <View style={[styles.poster, styles.posterFallback]}>
                  <Feather name="play" size={22} color={C.muted} />
                </View>
              }
            />
          </>
        ) : (
          <View style={[styles.poster, styles.posterFallback]}>
            <Feather name="play" size={22} color={C.muted} />
          </View>
        )}
        {onToggleWatchlist ? (
          <Pressable
            style={styles.heartBtn}
            hitSlop={8}
            accessibilityLabel={toggleLabel}
            onPress={() => onToggleWatchlist(item.id, item)}
          >
            <Feather name="heart" size={16} color={isWatchlisted ? C.favorite : C.textOnMedia} fill={isWatchlisted ? C.favorite : "none"} />
          </Pressable>
        ) : null}
        {sourceBadge ? (
          <View style={styles.sourceBadge}>
            <Text style={styles.sourceBadgeText} numberOfLines={1}>
              {sourceBadge}
            </Text>
          </View>
        ) : null}
        {onPlayPress ? (
          <Pressable style={styles.playBadge} hitSlop={8} accessibilityLabel={playLabel} onPress={onPlayPress}>
            <Feather name="play" size={14} color={C.textOnMedia} fill={C.textOnMedia} />
          </Pressable>
        ) : null}
        {showProgress && progress > 0 ? (
          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: `${progress}%` }]} />
          </View>
        ) : null}
      </View>
      <Text style={styles.cardTitle} numberOfLines={1}>
        {item.title}
      </Text>
      <Text style={styles.cardSub} numberOfLines={1}>
        {subText !== undefined ? subText : defaultSub}
      </Text>
    </Pressable>
  );
}

const makeStyles = (C: ThemeTokens) =>
  StyleSheet.create({
  card: { width: 112 },
  cardFluid: { flex: 1 },
  posterWrap: { width: 112, height: 168, borderRadius: 14, overflow: "hidden", backgroundColor: C.surface2 },
  posterWrapFluid: { width: "100%", aspectRatio: 2 / 3, borderRadius: 14, overflow: "hidden", backgroundColor: C.surface2 },
  poster: { width: "100%", height: "100%" },
  posterFallback: { alignItems: "center", justifyContent: "center", backgroundColor: C.surface2 },
  posterFallbackText: { color: C.purpleBright, fontSize: 20 },
  posterSkeleton: { position: "absolute", left: 0, top: 0, backgroundColor: C.surface2 },
  playBadge: {
    position: "absolute",
    left: 6,
    bottom: 8,
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: "rgba(0,0,0,0.55)",
    alignItems: "center",
    justifyContent: "center",
  },
  sourceBadge: {
    position: "absolute",
    left: 6,
    top: 6,
    maxWidth: "60%",
    backgroundColor: "rgba(0,0,0,0.55)",
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  sourceBadgeText: { color: C.textOnMedia, fontSize: 11 },
  heartBtn: {
    position: "absolute",
    top: 6,
    right: 6,
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: "rgba(0,0,0,0.72)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.65)",
    alignItems: "center",
    justifyContent: "center",
  },
  progressTrack: { position: "absolute", left: 0, right: 0, bottom: 0, height: 3, backgroundColor: "rgba(255,255,255,0.2)" },
  progressFill: { height: 3, backgroundColor: C.purple },
  // S7 行高同源：显式 lineHeight 16 与首页骨架灰条高/margin
  // 一致（homeSkeletonBarTitle/Sub），不靠平台默认行高漂移
  cardTitle: { color: C.text, fontSize: 13, lineHeight: 16, marginTop: 6 },
  cardSub: { color: C.muted, fontSize: 13, lineHeight: 16, marginTop: 2 },
});
