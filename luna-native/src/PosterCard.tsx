// 海报卡片（首页/分类/搜索/详情相关推荐/播放器相关推荐共用）：
// 点按开详情；右上角爱心追剧/取消追剧（对齐原型 .poster-heart）；继续观看行带进度条；
// 无海报/加载失败时渐变占位。

import { useMemo, useState } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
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
}: {
  item: VideoItem;
  showProgress?: boolean;
  subText?: string;
  fluid?: boolean;
  onPress?: () => void;
  isWatchlisted?: boolean;
  onToggleWatchlist?: (id: string) => void;
  toggleLabel?: string;
}) {
  const C = useThemeTokens();
  const styles = useMemo(() => makeStyles(C), [C]);
  const [imgFail, setImgFail] = useState(false);
  const progress = typeof item.progress === "number" ? Math.min(100, Math.max(0, item.progress)) : 0;
  return (
    <Pressable style={fluid ? styles.cardFluid : styles.card} onPress={onPress} accessibilityLabel={item.title}>
      <View style={fluid ? styles.posterWrapFluid : styles.posterWrap}>
        {item.poster && !imgFail ? (
          <Image
            source={{ uri: item.poster, headers: doubanImageHeaders(item.poster) }}
            style={styles.poster}
            onError={() => setImgFail(true)}
          />
        ) : (
          <View style={[styles.poster, styles.posterFallback]}>
            <Text style={styles.posterFallbackText}>▶</Text>
          </View>
        )}
        {onToggleWatchlist ? (
          <Pressable
            style={styles.heartBtn}
            hitSlop={6}
            accessibilityLabel={toggleLabel}
            onPress={() => onToggleWatchlist(item.id)}
          >
            <Ionicons name={isWatchlisted ? "heart" : "heart-outline"} size={16} color="#fff" />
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
        {subText !== undefined ? subText : item.currentUpdate || item.year || ""}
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
