// 资源与测速抽屉内容（详情与播放器共用）：逐源状态 + 重新测速。
// 移植自 luna-prototype renderSourcesSheetBody。

import { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { isCurrentSource, normalizeUrlKey, orderProbeRows, probeDisplayCostMs, probeRowDisplay, probeSummary, sourcePickable, type VideoSource } from "./data";
import { isProbeFresh, type ProbeResult } from "./probe";
import { useThemeTokens, type ThemeTokens } from "./theme";
import { logFeedback } from "./feedbackLog";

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
  showToast,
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
  // 禁用面双反馈接缝：宿主传入既有 showToast（可选，缺省只落日志）
  showToast?: (msg: string) => void;
}) {
  const C = useThemeTokens();
  const styles = useMemo(() => makeStyles(C), [C]);
  const pool = videoSources.filter((s) => s.enabled && !((adultFilter || hideAdultSource) && s.isAdult));
  // 同源重复行合并（第二批）：同 API 归一键只留一行，优先默认源/当前源
  const byApi = new Map<string, VideoSource>();
  pool.forEach((src) => {
    const key = normalizeUrlKey(src.api) || src.id;
    const prev = byApi.get(key);
    const isCurrent = isCurrentSource(src, cur);
    const prevCurrent = !!prev && isCurrentSource(prev, cur);
    if (!prev || (src.isDefault && !prev.isDefault) || (isCurrent && !prevCurrent)) byApi.set(key, src);
  });
  const deduped = [...byApi.values()].sort((a, b) => (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0));
  // 审查 L4：当前源判定走 data.isCurrentSource 唯一口径，
  // 与 Detail/Player/App onPick 双层守卫一致
  const isCurrentSrc = (s: VideoSource): boolean => isCurrentSource(s, cur);
  // B3-27 排序：在播源置顶、新鲜 ok 按 streamMs 口径升序、陈旧/超时沉底
  const currentSrc = deduped.find(isCurrentSrc);
  const ordered = orderProbeRows(
    deduped.map((src) => ({ id: src.id, status: probes[src.id]?.status, ms: probes[src.id]?.ms, streamMs: probes[src.id]?.streamMs, probedAt: probes[src.id]?.probedAt, src })),
    currentSrc?.id,
  ).map((r) => r.src);
  // 审查 L1：测速颜色/显示/排序统一 streamMs 口径（probeDisplayCostMs）判
  // 快慢，<1200 绿、<3000 黄、其余红，不再按总 ms 800/2000
  const msColor = (ms: number) => (ms < 1200 ? C.green : ms < 3000 ? C.amber : C.red);
  // 摘要只算当前行源（陈旧 probes 残留不串结论），未测行计测速中
  const summary = probeSummary(
    Object.fromEntries(ordered.map((s) => [s.id, probes[s.id]])),
    ordered.length,
  );
  return (
    <View>
      <View style={styles.head}>
        <Text style={styles.count}>{tf("srcCount", { v0: ordered.length })}</Text>
        <Pressable onPress={onRetest} accessibilityLabel={t("retest")} style={styles.retestBtn}>
          <Feather name="refresh-cw" size={14} color={C.purpleBright} /><Text style={styles.retestText}>{t("retest")}</Text>
        </Pressable>
      </View>
      {summary.state === "all-unavailable" || summary.state === "probing" ? (
        <Text testID="probe-summary" style={styles.summary}>
          {summary.state === "all-unavailable"
            ? t("probeAllUnavailable")
            : `${t("probingText")} ${summary.ok + summary.unavailable}/${summary.total}`}
        </Text>
      ) : null}
      {ordered.map((s) => {
        const pr = probes[s.id];
        const isCurrent = isCurrentSrc(s);
        // 第四批：无此资源行 disabled 点按不进播放尝试（与当前源同守卫）
        const pickable = sourcePickable(pr, isCurrent);
        return (
          <Pressable
            key={s.id}
            style={[styles.row, isCurrent ? styles.rowCurrent : null, !pickable && !isCurrent ? styles.rowDisabled : null]}
            onPress={() => {
              if (pickable) { onPick(s); return; }
              // 无此资源/当前源行禁止 disabled 吞点击静默：toast+日志双有不进播放尝试
              logFeedback(isCurrent
                ? `操作 资源抽屉 当前源行点击: ${s.name} 已是当前播放源`
                : `操作 资源抽屉 无此资源行禁用点击: ${s.name} 该源无此资源暂不可选`);
              showToast?.(isCurrent
                ? t("alreadyCurrentSource")
                : t(pr?.status === "notfound" ? "titleNotAvailable" : "sourceUnavailable"));
            }}
            accessibilityRole="button"
            accessibilityState={{ selected: isCurrent, disabled: !pickable }}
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
            {pr && probeRowDisplay(pr, Date.now()).kind === "ok" && Number.isFinite(probeDisplayCostMs(pr)) && isProbeFresh(pr) ? (
              <Text style={[styles.ms, { color: msColor(probeDisplayCostMs(pr)) }]}>{probeRowDisplay(pr, Date.now()).text}</Text>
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
  rowDisabled: { opacity: 0.55 },
  summary: { color: C.muted, fontSize: 13, marginBottom: 8 },
  main: { flex: 1, minWidth: 0 },
  name: { color: C.text, fontSize: 14, fontWeight: "600" },
  sub: { color: C.muted, fontSize: 13, marginTop: 2 },
  badge: { backgroundColor: C.purple, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3, marginRight: 8 },
  badgeText: { color: C.onPurple, fontSize: 11 },
  ms: { fontSize: 13, fontWeight: "600" },
});
