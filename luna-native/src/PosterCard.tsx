// 海报卡片（首页/分类/搜索/详情相关推荐/播放器相关推荐共用）：
// 点按开详情；右上角爱心追剧/取消追剧（对齐原型 .poster-heart）；继续观看行带进度条；
// 无海报/加载失败时渐变占位。

import { useEffect, useMemo, useRef, useState } from "react";
import { Animated, Image, Pressable, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import type { VideoItem } from "./data";
import { useThemeTokens, type ThemeTokens } from "./theme";

// 豆瓣图片防盗链：doubanio.com 域名的图片请求带 Referer，其余图片不加 header
function doubanImageHeaders(uri: string) {
  try {
    const host = new URL(uri).hostname;
    return host.includes("doubanio.com") ? { Referer: "https://movie.douban.com/" } : undefined;
  } catch {
    return undefined;
  }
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
  const [imgFail, setImgFail] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);
  const progress = typeof item.progress === "number" ? Math.min(100, Math.max(0, item.progress)) : 0;
  // 图片加载中脉冲骨架（对齐参考版 pulse skeleton）
  const pulse = useRef(new Animated.Value(0.45)).current;
  useEffect(() => {
    if (imgLoaded || imgFail || !item.poster) return;
    const anim = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 0.9, duration: 650, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0.45, duration: 650, useNativeDriver: true }),
      ]),
    );
    anim.start();
    return () => anim.stop();
  }, [imgLoaded, imgFail, item.poster, pulse]);
  // 默认副行（对齐参考版）：currentUpdate 按 "/" 截首段，空时回落类型拼接
  const defaultSub =
    (item.currentUpdate || "").split("/")[0].trim() || (Array.isArray(item.genre) ? item.genre.join(" · ") : "") || item.year || "";
  return (
    <Pressable style={fluid ? styles.cardFluid : styles.card} onPress={onPress} accessibilityLabel={item.title}>
      <View style={fluid ? styles.posterWrapFluid : styles.posterWrap}>
        {item.poster && !imgFail ? (
          <>
            {!imgLoaded ? <Animated.View style={[styles.poster, styles.posterSkeleton, { opacity: pulse }]} /> : null}
            <Image
              source={{ uri: item.poster, headers: doubanImageHeaders(item.poster) }}
              style={styles.poster}
              onLoad={() => setImgLoaded(true)}
              onError={() => setImgFail(true)}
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
            hitSlop={6}
            accessibilityLabel={toggleLabel}
            onPress={() => onToggleWatchlist(item.id, item)}
          >
            <Feather name="heart" size={16} color={isWatchlisted ? "#FF4D6D" : "#fff"} fill={isWatchlisted ? "#FF4D6D" : "none"} />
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
            <Feather name="play" size={14} color="#fff" fill="#fff" />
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
  posterWrap: { width: 112, height: 168, borderRadius: 10, overflow: "hidden", backgroundColor: C.surface2 },
  posterWrapFluid: { width: "100%", aspectRatio: 2 / 3, borderRadius: 10, overflow: "hidden", backgroundColor: C.surface2 },
  poster: { width: "100%", height: "100%" },
  posterFallback: { alignItems: "center", justifyContent: "center", backgroundColor: C.surface2 },
  posterFallbackText: { color: C.purpleBright, fontSize: 24 },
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
  sourceBadgeText: { color: "#fff", fontSize: 10 },
  heartBtn: {
    position: "absolute",
    top: 6,
    right: 6,
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: "rgba(0,0,0,0.5)",
    alignItems: "center",
    justifyContent: "center",
  },
  progressTrack: { position: "absolute", left: 0, right: 0, bottom: 0, height: 3, backgroundColor: "rgba(255,255,255,0.2)" },
  progressFill: { height: 3, backgroundColor: C.purple },
  cardTitle: { color: C.text, fontSize: 13, marginTop: 6 },
  cardSub: { color: C.muted, fontSize: 12, marginTop: 2 },
});
