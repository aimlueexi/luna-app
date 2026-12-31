// 资源与测速抽屉内容（详情与播放器共用）：逐源状态 + 重新测速。
// 移植自 luna-prototype renderSourcesSheetBody。

import { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { normalizeUrlKey, orderProbeRows, probeRowDisplay, type VideoSource } from "./data";
import { isProbeFresh, type ProbeResult } from "./probe";
import { useThemeTokens, type ThemeTokens } from "./theme";

export function SourcesSheetBody({
  cur,
  videoSources,
  adultFilter,
  hideAdultSource,
  probes,
  onRetest,
  onPick,
  t,
  tf,
}: {
  cur: any;
  videoSources: VideoSource[];
  adultFilter: boolean;
  hideAdultSource: boolean;
  probes: Record<string, ProbeResult>;
  onRetest: () => void;
  onPick: (src: VideoSource) => void;
  t: (key: string) => string;
  tf: (key: string, vars: Record<string, any>) => string;
}) {
  const C = useThemeTokens();
  const styles = useMemo(() => makeStyles(C), [C]);
  const pool = videoSources.filter((s) => s.enabled && !((adultFilter || hideAdultSource) && s.isAdult));
  // 同源重复行合并（第二批）：同 API 归一键只留一行，优先默认源/当前源
  const byApi = new Map<string, VideoSource>();
  pool.forEach((src) => {
    const key = normalizeUrlKey(src.api) || src.id;
    const prev = byApi.get(key);
    const isCurrent = !!cur && normalizeUrlKey(src.api) === normalizeUrlKey(cur.cmsSourceApi || "");
    const prevCurrent = !!prev && !!cur && normalizeUrlKey(prev.api) === normalizeUrlKey(cur.cmsSourceApi || "");
    if (!prev || (src.isDefault && !prev.isDefault) || (isCurrent && !prevCurrent)) byApi.set(key, src);
  });
  const deduped = [...byApi.values()].sort((a, b) => (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0));
  // 整改 M4 同名误判：当前源以 api 为准——有 cmsSourceApi 时
  // 只认 api 归一相等（同名不同 api 不误判当前/不禁用点选）；
  // 无 api 才回落 sourceId，源名永不单独判当前
  const isCurrentSrc = (s: VideoSource): boolean => {
    if (!cur) return false;
    if (cur.cmsSourceApi) return normalizeUrlKey(s.api) === normalizeUrlKey(cur.cmsSourceApi);
    return !!cur.sourceId && s.id === cur.sourceId;
  };
  // B3-27 排序：在播源置顶、新鲜 ok 按 ms 升序、陈旧/超时沉底
  const currentSrc = deduped.find(isCurrentSrc);
  const ordered = orderProbeRows(
    deduped.map((src) => ({ id: src.id, status: probes[src.id]?.status, ms: probes[src.id]?.ms, probedAt: probes[src.id]?.probedAt, src })),
    currentSrc?.id,
  ).map((r) => r.src);
  const msColor = (ms: number) => (ms < 800 ? C.green : ms < 2000 ? C.amber : C.red);
  return (
    <View>
      <View style={styles.head}>
        <Text style={styles.count}>{tf("srcCount", { v0: ordered.length })}</Text>
        <Pressable onPress={onRetest} accessibilityLabel={t("retest")} style={styles.retestBtn}>
          <Feather name="refresh-cw" size={14} color={C.purpleBright} /><Text style={styles.retestText}>{t("retest")}</Text>
        </Pressable>
      </View>
      {ordered.map((s) => {
        const pr = probes[s.id];
        const isCurrent = isCurrentSrc(s);
        return (
          <Pressable
            key={s.id}
            style={[styles.row, isCurrent ? styles.rowCurrent : null]}
            onPress={() => { if (!isCurrent) onPick(s); }}
            disabled={isCurrent}
            accessibilityRole="button"
            accessibilityState={{ selected: isCurrent, disabled: isCurrent }}
            accessibilityLabel={isCurrent ? `${s.name} · ${t("currentPlaying")}` : s.name}
          >
            <View style={styles.main}>
              <Text style={styles.name} numberOfLines={1}>
                {s.name}
              </Text>
              <Text style={styles.sub} numberOfLines={1}>
                {!pr || pr.status === "probing"
                  ? t("probingText")
                  : probeRowDisplay(pr, Date.now()).kind === "timeout"
                    ? t("srcTimeout")
                    : pr.status === "ok"
                      ? tf("epCount", { v0: pr.episodes || 0 })
                      : pr.status === "notfound"
                        ? t("titleNotAvailable")
                        : pr.status === "streamfail"
                          ? t("streamDead")
                          : t("connectionFailed")}
              </Text>
            </View>
            {isCurrent ? <Feather name="check" size={16} color={C.purpleBright} /> : null}
            {isCurrent ? (
              <View testID="source-current-badge" style={styles.badge}>
                <Text style={styles.badgeText}>{t("currentPlaying")}</Text>
              </View>
            ) : null}
            {/* 陈旧/未来/非有限 probedAt 的 ms 不显（L2）：与选源
                新鲜口径一致，防拿过期耗时误导手动选源；负 ms
                （时钟回拨/数据损坏）同口径不显 */}
            {pr && probeRowDisplay(pr, Date.now()).kind === "ok" && typeof pr.ms === "number" && Number.isFinite(pr.ms) && pr.ms >= 0 && isProbeFresh(pr) ? (
              <Text style={[styles.ms, { color: msColor(pr.ms) }]}>{probeRowDisplay(pr, Date.now()).text}</Text>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

const makeStyles = (C: ThemeTokens) =>
  StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 6 },
  count: { color: C.muted, fontSize: 13 },
  retestBtn: { paddingHorizontal: 8, paddingVertical: 6, minHeight: 44, justifyContent: "center", flexDirection: "row", alignItems: "center", gap: 4 },
  retestText: { color: C.purpleBright, fontSize: 13 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: C.surface2,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 8,
    minHeight: 52,
  },
  rowCurrent: { borderWidth: 1, borderColor: C.purple },
  main: { flex: 1, minWidth: 0 },
  name: { color: C.text, fontSize: 14, fontWeight: "600" },
  sub: { color: C.muted, fontSize: 13, marginTop: 2 },
  badge: { backgroundColor: C.purple, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3, marginRight: 8 },
  badgeText: { color: C.onPurple, fontSize: 11 },
  ms: { fontSize: 13, fontWeight: "600" },
});
