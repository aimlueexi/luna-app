// 资源与测速抽屉内容（详情与播放器共用）：逐源状态 + 重新测速。
// 移植自 luna-prototype renderSourcesSheetBody。

import { Pressable, StyleSheet, Text, View } from "react-native";
import type { VideoSource } from "./data";
import type { ProbeResult } from "./probe";
import { SHEET_C } from "./Sheet";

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
  const pool = videoSources.filter((s) => s.enabled && !((adultFilter || hideAdultSource) && s.isAdult));
  const ordered = [...pool].sort((a, b) => (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0));
  const msColor = (ms: number) => (ms < 800 ? SHEET_C.green : ms < 2000 ? SHEET_C.amber : SHEET_C.red);
  return (
    <View>
      <View style={styles.head}>
        <Text style={styles.count}>{tf("srcCount", { v0: ordered.length })}</Text>
        <Pressable onPress={onRetest} accessibilityLabel={t("retest")} style={styles.retestBtn}>
          <Text style={styles.retestText}>↻ {t("retest")}</Text>
        </Pressable>
      </View>
      {ordered.map((s) => {
        const pr = probes[s.id];
        const isCurrent = !!cur && s.api === cur.cmsSourceApi;
        return (
          <Pressable
            key={s.id}
            style={[styles.row, isCurrent ? styles.rowCurrent : null]}
            onPress={() => onPick(s)}
            accessibilityLabel={s.name}
          >
            <View style={styles.main}>
              <Text style={styles.name} numberOfLines={1}>
                {s.name}
              </Text>
              <Text style={styles.sub}>
                {!pr || pr.status === "probing"
                  ? t("probingText")
                  : pr.status === "ok"
                    ? tf("epCount", { v0: pr.episodes || 0 })
                    : pr.status === "notfound"
                      ? t("titleNotFound")
                      : t("connectionFailed")}
              </Text>
            </View>
            {isCurrent ? (
              <View style={styles.badge}>
                <Text style={styles.badgeText}>{t("currentPlaying")}</Text>
              </View>
            ) : null}
            {pr && pr.status !== "probing" && typeof pr.ms === "number" ? (
              <Text style={[styles.ms, { color: msColor(pr.ms) }]}>{pr.ms}ms</Text>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 6 },
  count: { color: SHEET_C.muted, fontSize: 13 },
  retestBtn: { paddingHorizontal: 8, paddingVertical: 6, minHeight: 32, justifyContent: "center" },
  retestText: { color: SHEET_C.purpleBright, fontSize: 13 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: SHEET_C.surface2,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 8,
    minHeight: 52,
  },
  rowCurrent: { borderWidth: 1, borderColor: SHEET_C.purple },
  main: { flex: 1 },
  name: { color: SHEET_C.text, fontSize: 14, fontWeight: "600" },
  sub: { color: SHEET_C.muted, fontSize: 12, marginTop: 2 },
  badge: { backgroundColor: SHEET_C.purple, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3, marginRight: 8 },
  badgeText: { color: "#FFFFFF", fontSize: 11 },
  ms: { fontSize: 13, fontWeight: "600" },
});
