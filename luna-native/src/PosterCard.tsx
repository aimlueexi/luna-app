// 海报卡片（首页/分类/搜索/详情相关推荐/播放器相关推荐共用）：
// 点按开详情；心形全删（第二批），已追只留小标记、未追不显，
// 追剧操作在详情页（长按卡片作补充入口）；继续观看行带进度条。

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Animated, Image, Pressable, StyleSheet, Text, View, type ImageStyle, type StyleProp } from "react-native";
import { Feather } from "@expo/vector-icons";
import { getGeneralProxyBase, imageHeaders, proxyFetchUrl, type VideoItem } from "./data";
import { logFeedback } from "./feedbackLog";
import { useThemeTokens, type ThemeTokens } from "./theme";

// 海报失败诊断（2026-12-30 DNS 抖动容错）：只记 host+route+error 类别，
// 绝不记完整 URL/路径/query/token；同 host+route 60s 去重防刷屏。
const posterLogAt = new Map<string, number>();
function posterHostOf(uri: string): string {
  try { return new URL(uri).host || "unknown-host"; } catch { return "unknown-host"; }
}
function posterErrorText(e: unknown): string {
  const obj = (e && typeof e === "object") ? e as { nativeEvent?: { error?: unknown }; message?: unknown } : null;
  const raw = obj?.nativeEvent?.error ?? obj?.message ?? e ?? "";
  if (typeof raw === "string") return raw;
  const msg = (raw && typeof raw === "object") ? (raw as { message?: unknown }).message : undefined;
  return String(msg ?? raw);
}
function isHttpGonePosterError(msg: string): boolean {
  return /(?:status(?:\s*code)?|http|code)\D{0,4}(?:404|410)\b/i.test(msg)
    || /\b(?:404|410)\s+(?:not found|gone)\b/i.test(msg);
}
function isDeterministicPosterError(msg: string): boolean {
  // 解码/格式错误恒确定性；404/410 见 onError：首轮给一轮延迟
  // 重试（代理 404 可能是代理误路由/瞬时未命中），再败才确定性
  return /decode|invalid image|unsupported[^.]{0,24}(?:image|format)|corrupt/i.test(msg);
}
// 海报日志类别词白名单（终审 Low）：纯字母 6-23 位默认按短 token
// 剥离，仅下列错误类别词保留（小写比对）；其余纯英文串不进日志
const POSTER_ERROR_CATEGORY_WORDS = new Set([
  "aborted", "access", "address", "attempt", "attempting", "blocked",
  "broken", "cancelled", "canceled", "certificate", "client", "closed",
  "connection", "corrupt", "deadline", "decode", "denied", "details",
  "disconnect", "disconnected", "download", "error", "errors", "exceeded",
  "exception", "expired", "external", "failed", "failure", "fetching",
  "forbidden", "format", "gateway", "handshake", "hostname", "image",
  "interrupted", "internal", "internet", "invalid", "loading", "lookup",
  "message", "network", "offline", "online", "permission", "proxy",
  "reason", "refused", "request", "reset", "resolution", "resource",
  "response", "retries", "secure", "security", "server", "socket",
  "status", "stream", "terminated", "timeout", "trusted", "unauthorized",
  "unavailable", "unknown", "unreachable", "unsupported", "upstream",
  "verification",
]);
function sanitizePosterError(msg: string, host: string): string {
  if (/unknownhost|unable to resolve host|dns|enotfound|eai_again|getaddrinfo/i.test(msg)) {
    return `DNS UnknownHostException Unable to resolve host ${host}`;
  }
  const http = /(?:status(?:\s*code)?|http|code)\D{0,4}(\d{3})\b/i.exec(msg) || /\b(\d{3})\s+(?:not found|gone|forbidden|unauthorized)\b/i.exec(msg);
  if (http) return `HTTP ${http[1]}`;
  if (/decode|invalid image|unsupported|corrupt/i.test(msg)) return "decode error";
  if (/timeout|timed out/i.test(msg)) return "timeout";
  // 其余：剥 URL/路径/query/文件名/长串凭据，只留类别词
  const cleaned = msg
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\S*[/?#]\S*/g, " ")
    .replace(/\S+\.(?:jpe?g|png|webp|gif|avif)\b/gi, " ")
    // 二轮 Low+终审 Low：短 token 同样剥离——凭据键值对、字母
    // 数字混合串（≥6，如 abc12345）、纯字母 6-23 位（类别词
    // 白名单除外，如 network/failed 保留）、纯数字 ≥4 位短
    // token（3 位状态码保留）与 ≥24 长串一律不进日志
    .replace(/\b(?:token|secret|auth|password|passwd|bearer|session|cookie|sign|key)\b\s*[:=]?\s*\S+/gi, " ")
    .replace(/\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{6,}\b/g, " ")
    .replace(/\b[A-Za-z]{6,23}\b/g, (w) => (POSTER_ERROR_CATEGORY_WORDS.has(w.toLowerCase()) ? w : " "))
    .replace(/\b\d{4,}\b/g, " ")
    .replace(/\b[A-Za-z0-9_-]{24,}\b/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return cleaned || "network error";
}
function logPosterFailure(host: string, route: string, msg: string) {
  const now = Date.now();
  const key = `${host}|${route}`;
  const last = posterLogAt.get(key);
  if (last !== undefined && now - last < 60000) return;
  // 日志表硬上限（整改 Low7）：先清过期，仍超限按插入序淘汰最旧，
  // 全新鲜时也不无限增长；delete+set 刷新插入序使淘汰真按新旧
  posterLogAt.delete(key);
  posterLogAt.set(key, now);
  if (posterLogAt.size > 200) {
    posterLogAt.forEach((at, k) => { if (now - at >= 60000) posterLogAt.delete(k); });
    while (posterLogAt.size > 200) {
      const oldest = posterLogAt.keys().next().value;
      if (oldest === undefined) break;
      posterLogAt.delete(oldest);
    }
  }
  logFeedback(`海报加载失败 host=${host} route=${route} error=${sanitizePosterError(msg, host)}`);
}
// 延迟重试错峰抖动（整改 Low7）：同批多海报双路失败时齐步重试
// 会同刻打爆 DNS/代理；首个待重试不延迟（单海报 3s/8s 口径不变），
// 其余按待重试序错峰 +200ms/个（上限 +1.4s），触发/清理即释放名额
let posterRetryPending = 0;
function posterRetryJitterMs(): number {
  const slot = posterRetryPending;
  posterRetryPending += 1;
  return Math.min(slot, 7) * 200;
}
function posterRetryRelease(): void {
  posterRetryPending = Math.max(0, posterRetryPending - 1);
}

// 共享海报图（各页共用，替代各文件自带的 doubanImageHeaders + Image）：
// attempt0 原 uri + Referer（imageHeaders 唯一实现）；失败后 attempt1 已配通用代理时
// 走代理转发，未配时同 uri 换 Referer（源站 origin ↔ 海报 origin，无可换时去 header）；
// 双路失败先 fallback 占位，DNS/网络类延迟重试（3s 后一轮、再败 8s 后一轮，
// 总尝试 ≤6 次即 3 轮双路）；404/410 首轮给一轮延迟重试、重试轮再败
// 才确定性停，解码失败恒确定性不延迟重试；卸载/换 uri
// 清理定时器旧重试不复活。归一：// 补 https；http 直连腿升级 https
// 避 cleartext，代理腿传原始 http scheme（第四批调查：仅 http 图床
// 升级后代理也取不到）；uri 变化自动重置 attempt/cycle。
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
  const original = (uri || "").trim().replace(/^\/\//, "https://");
  const normalized = original.replace(/^http:\/\//i, "https://");
  const [state, setState] = useState<{ uri: string; attempt: number; cycle: number; deterministic: boolean }>(
    { uri: normalized, attempt: 0, cycle: 0, deterministic: false },
  );
  const cur = state.uri === normalized ? state : { uri: normalized, attempt: 0, cycle: 0, deterministic: false };
  const attempt = cur.attempt;
  // uri 变化真重置（整改 Low6）：派生 cur 只遮一帧，state 仍留旧
  // uri 终态时 A-B-A 回到 A 会复活旧 deterministic/attempt；effect
  // 把重置落进 state，回到 A 是新一轮尝试。
  useEffect(() => {
    setState((prev) => (prev.uri === normalized
      ? prev
      : { uri: normalized, attempt: 0, cycle: 0, deterministic: false }));
  }, [normalized]);
  // 双路失败延迟重试：cycle0 败后 3s、cycle1 败后 8s，cycle2 败后停
  // （总 ≤6 次）；确定性失败不停留定时器。effect cleanup 覆盖卸载与
  // uri 变化（normalized 入依赖），旧定时器不回写新 uri。
  useEffect(() => {
    if (!normalized || cur.attempt < 2 || cur.deterministic || cur.cycle >= 2) return;
    const delay = (cur.cycle === 0 ? 3000 : 8000) + posterRetryJitterMs();
    let released = false;
    const release = () => { if (!released) { released = true; posterRetryRelease(); } };
    const timer = setTimeout(() => {
      release();
      setState((prev) => (prev.uri === normalized && prev.attempt >= 2 && !prev.deterministic
        ? { uri: normalized, attempt: 0, cycle: prev.cycle + 1, deterministic: false }
        : prev));
    }, delay);
    return () => { clearTimeout(timer); release(); };
  }, [normalized, cur.attempt, cur.cycle, cur.deterministic]);
  if (!normalized || attempt >= 2) return <>{fallback ?? null}</>;
  let sourceUri = normalized;
  let headers = imageHeaders(normalized, sourceApi);
  if (attempt === 1) {
    const proxyBase = getGeneralProxyBase();
    if (proxyBase) {
      // 代理腿传原始 scheme（http 不升级），代理按原地址取图
      sourceUri = proxyFetchUrl(original, proxyBase);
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
  const route = attempt === 0 ? "direct" : getGeneralProxyBase() ? "proxy" : "direct-alt";
  return (
    <Image
      key={`${cur.cycle}-${attempt}`}
      source={{ uri: sourceUri, headers }}
      style={style}
      onLoad={onLoad}
      onError={(e: unknown) => {
        const msg = posterErrorText(e);
        logPosterFailure(posterHostOf(normalized), route, msg);
        if (attempt >= 1 && onFail) onFail();
        setState({
          uri: normalized,
          attempt: attempt + 1,
          cycle: cur.cycle,
          // 第二路解码失败恒确定性不重试；404/410 首轮给一轮延迟
          // 重试（整改 Low7：代理 404 可能是误路由/瞬时未命中），
          // 重试轮再双路 404 才确定性停（至多一轮，P4 口径）
          deterministic: attempt >= 1 && (isDeterministicPosterError(msg)
            || (cur.cycle >= 1 && isHttpGonePosterError(msg))),
        });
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
  compact,
  showRating,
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
  compact?: boolean;
  showRating?: boolean;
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
    <Pressable
      style={compact ? styles.cardCompact : fluid ? styles.cardFluid : styles.card}
      onPress={onPress}
      onLongPress={onToggleWatchlist ? () => onToggleWatchlist(item.id, item) : undefined}
      accessibilityRole="button"
      accessibilityLabel={item.title}
      accessibilityState={{ selected: !!isWatchlisted }}
      accessibilityHint={toggleLabel}
    >
      <View style={compact ? styles.posterWrapCompact : fluid ? styles.posterWrapFluid : styles.posterWrap}>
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
        {isWatchlisted ? (
          <View testID="watchlist-marker" pointerEvents="none" style={styles.watchlistMarker} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <Feather name="check" size={11} color={C.textOnMedia} />
          </View>
        ) : null}
        {showRating && item.rating ? (
          <View pointerEvents="none" style={[styles.ratingBadge, isWatchlisted ? styles.ratingBadgeBelowMarker : null]}>
            <Text style={styles.ratingBadgeText} numberOfLines={1}>{String(item.rating)}</Text>
          </View>
        ) : null}
        {sourceBadge ? (
          <View style={styles.sourceBadge}>
            <Text style={styles.sourceBadgeText} numberOfLines={1}>
              {sourceBadge}
            </Text>
          </View>
        ) : null}
        {onPlayPress ? (
          <Pressable style={styles.playBadge} hitSlop={8} accessibilityRole="button" accessibilityLabel={playLabel} onPress={onPlayPress}>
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
      {compact ? null : (
        <Text style={styles.cardSub} numberOfLines={1}>
          {subText !== undefined ? subText : defaultSub}
        </Text>
      )}
    </Pressable>
  );
}

const makeStyles = (C: ThemeTokens) =>
  StyleSheet.create({
  card: { width: 112 },
  cardCompact: { width: 80 },
  cardFluid: { flex: 1 },
  posterWrap: { width: 112, height: 168, borderRadius: 14, overflow: "hidden", backgroundColor: C.surface2 },
  posterWrapFluid: { width: "100%", aspectRatio: 2 / 3, borderRadius: 14, overflow: "hidden", backgroundColor: C.surface2 },
  posterWrapCompact: { width: 80, height: 114, borderRadius: 14, overflow: "hidden", backgroundColor: C.surface2 },
  poster: { width: "100%", height: "100%" },
  posterFallback: { alignItems: "center", justifyContent: "center", backgroundColor: C.surface2 },
  posterSkeleton: { position: "absolute", left: 0, top: 0, backgroundColor: C.surface2 },
  playBadge: {
    position: "absolute",
    left: 6,
    bottom: 8,
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: C.mediaShade,
    alignItems: "center",
    justifyContent: "center",
  },
  sourceBadge: {
    position: "absolute",
    left: 6,
    top: 6,
    maxWidth: "60%",
    backgroundColor: C.mediaShade,
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  sourceBadgeText: { color: C.textOnMedia, fontSize: 11 },
  watchlistMarker: {
    position: "absolute", top: 6, right: 6, width: 20, height: 20, borderRadius: 10,
    backgroundColor: C.shade, alignItems: "center", justifyContent: "center",
  },
  ratingBadge: {
    position: "absolute", top: 6, right: 6,
    backgroundColor: C.shade, borderRadius: 999, paddingHorizontal: 7, paddingVertical: 2,
  },
  ratingBadgeBelowMarker: { top: 30 },
  ratingBadgeText: { color: C.amber, fontSize: 11, fontWeight: "700" },
  progressTrack: { position: "absolute", left: 0, right: 0, bottom: 0, height: 3, backgroundColor: C.mediaTrack },
  progressFill: { height: 3, backgroundColor: C.purple },
  // S7 行高同源：显式 lineHeight 16 与首页骨架灰条高/margin
  // 一致（homeSkeletonBarTitle/Sub），不靠平台默认行高漂移
  cardTitle: { color: C.text, fontSize: 13, lineHeight: 16, marginTop: 6 },
  cardSub: { color: C.muted, fontSize: 13, lineHeight: 16, marginTop: 2 },
});
