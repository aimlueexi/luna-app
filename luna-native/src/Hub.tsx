// 追剧页：概览卡 + 三 tab（追剧双列卡 / 继续看 / 历史），取消追剧只支持卡片爱心单个取消。
// 追剧候选池 = 观看历史 + 导入影片 + CMS 最新 + 源站搜索 + 分类 + 豆瓣（按 id 去重）；
// 追剧排序：有更新置顶，其余按最近观看倒序；历史按 watchedAt 相对日期分组。

import { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { GradientFill } from "./GradientFill";
import { displayTimeLeft, hasWatchlistUpdate, restoreAt, watchlistUpdateEpisode, type VideoItem } from "./data";
import { PosterImage } from "./PosterCard";
import type { AppCtx } from "./ctx";
import type { ThemeTokens } from "./theme";
import { logFeedback, logFeedbackThrottled } from "./feedbackLog";

type HubTab = "watchlist" | "continue" | "history";

// 继续/历史副行统一口径（与 data.ts continueTimeLeftLabel 同口径，本地派生）：
// timeLeft 本身已含集数（如「第3集 还剩…」），不再套 epWithSuffix 避免集数重复；
// progress<=0 时 timeLeft 可能是切集前的旧值，改显刚刚开始；>=100 显已看完。
function continueLabel(
  t: (key: string) => string,
  tf: (key: string, vars: Record<string, any>) => string,
  lang: Parameters<typeof displayTimeLeft>[0],
  item: VideoItem,
): string {
  const progress = typeof item.progress === "number" && Number.isFinite(item.progress) ? item.progress : 0;
  if (progress <= 0)
    return (item.episodes || 1) > 1 ? tf("epJustStarted", { v0: item.currentEpisode || 1 }) : t("justStarted");
  if (progress >= 100) return t("finishedWatching");
  return displayTimeLeft(lang, typeof item.timeLeft === "string" ? item.timeLeft : "");
}

export function HubPage({ ctx, pool, freshPool, tab: tabProp, onTabChange }: { ctx: AppCtx; pool: VideoItem[]; freshPool: VideoItem[]; tab?: HubTab; onTabChange?: (t: HubTab) => void }) {
  const C = ctx.theme;
  const styles = useMemo(() => makeStyles(C), [C]);
  const { t, tf, lang, watchHistory, setWatchHistory, myWatchlist, setMyWatchlist, showToast, openCmsDetail, playItemWithDetail, goHome } = ctx;
  // 水合未完成/partial（任一键失败，含追剧单键）时清单未知：
  // 空态/计数不得下假结论（M新2：ctx.ready 在 partial 时为 true，
  // 须以 ctx.hydrated 为准，同 Profile/DataPage）
  const hydrated = (ctx.hydrated ?? ctx.ready) !== false;
  const [hubTabState, setHubTabState] = useState<HubTab>("watchlist");
  const hubTab = tabProp ?? hubTabState;
  const setHubTab = (t: HubTab) => { setHubTabState(t); onTabChange?.(t); };
  const [confirmClear, setConfirmClear] = useState(false);

  const unfinishedWatching = watchHistory.filter((i) => (i.progress || 0) < 100);
  // 追剧清单：候选池命中的条目 + 查不到条目的 ID 占位卡（未知影片，点爱心可删除），
  // 保证清单与角标口径一致、不隐形占位
  const poolById = new Map(pool.map((item) => [item.id, item]));
  const watchlistItems = myWatchlist.map(
    (id) =>
      poolById.get(id) ||
      ({ id, title: t("unknownTitle"), poster: "", category: "", rating: "", year: "", currentUpdate: t("noInfoYet"), description: "", episodes: 1, currentEpisode: 1, videoUrl: "" } as VideoItem),
  );
  const updEpOf = (item: VideoItem) => watchlistUpdateEpisode(item.id, freshPool);
  const sortedWatchlistItems = [...watchlistItems].sort((a, b) => {
    const upd = (it: VideoItem) => {
      const hist = watchHistory.find((i) => i.id === it.id);
      if (!hist) return 0;
      return hasWatchlistUpdate(it.id, watchHistory, freshPool) ? 1 : 0;
    };
    const watched = (it: VideoItem) => watchHistory.find((i) => i.id === it.id)?.watchedAt || 0;
    return upd(b) - upd(a) || watched(b) - watched(a);
  });

  // 历史按 watchedAt 分组（相对日期标签）
  const relDayLabel = (ts: number) => {
    const dayMs = 86400000;
    const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((startOf(new Date()) - startOf(new Date(ts || Date.now()))) / dayMs);
    if (diff <= 0) return t("relToday");
    if (diff === 1) return t("relYesterday");
    return tf("relDaysAgo", { v0: diff });
  };
  const historyGroups: { label: string; items: VideoItem[] }[] = [];
  watchHistory.forEach((item) => {
    const label = relDayLabel(item.watchedAt || 0);
    const g = historyGroups[historyGroups.length - 1];
    if (g && g.label === label) g.items.push(item);
    else historyGroups.push({ label, items: [item] });
  });

  const hubRow = (
    item: VideoItem,
    opts: { subtitle: string; progress: number | null; onRowClick: () => void; showPlay: boolean; highlight?: boolean; resumeEp?: number; onDelete?: () => void; playLabel?: string; finished?: boolean },
  ) => (
    <Pressable key={item.id} style={styles.row} accessibilityLabel={item.title} onPress={() => { logFeedback(`操作 追剧 ${hubTab === "history" ? "历史" : hubTab === "continue" ? "继续看" : "追剧"} 行点按打开: ${item.title}`); opts.onRowClick(); }}>
      <View style={styles.thumb}>
        <PosterImage
          uri={item.poster}
          sourceApi={item.cmsSourceApi}
          style={styles.thumbImg}
          fallback={
            <View style={[styles.thumbImg, styles.thumbFallbackWrap]}>
              <Text style={styles.thumbFallback}>{(item.title || "?").slice(0, 1)}</Text>
            </View>
          }
        />
        {opts.finished ? (
          <View style={styles.doneBadge}>
            <Text style={styles.doneBadgeText}>{t("finishedWatching")}</Text>
          </View>
        ) : null}
      </View>
      <View style={styles.rowMain}>
        <Text style={styles.rowTitle} numberOfLines={1}>
          {item.title}
        </Text>
        <Text style={[styles.rowSub, opts.highlight ? styles.rowSubHl : null]} numberOfLines={1}>
          {opts.subtitle}
        </Text>
        {opts.progress !== null && opts.progress > 0 ? (
          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: `${Math.min(100, opts.progress)}%` }]} />
          </View>
        ) : null}
      </View>
      {opts.onDelete ? (
        <Pressable
          style={styles.iconBtn}
          accessibilityLabel={t("deleteRecord")}
          onPress={(e) => {
            e.stopPropagation();
            logFeedback(`操作 追剧 ${hubTab === "history" ? "历史" : "继续看"} 删除记录: ${item.title}`);
            opts.onDelete?.();
          }}
        >
          <Feather name="trash-2" size={17} color={C.text2} />
        </Pressable>
      ) : null}
      {opts.showPlay ? (
        <Pressable
          style={styles.resumeBtn}
          accessibilityLabel={opts.playLabel || t("resumeBtn")}
          onPress={(e) => {
            e.stopPropagation();
            logFeedback(`操作 追剧 ${hubTab === "history" ? "历史" : "继续看"} ${opts.playLabel || t("resumeBtn")}续播重播: ${item.title} 第${opts.resumeEp || 1}集`);
            playItemWithDetail(item, opts.resumeEp || 1);
          }}
        >
          <GradientFill />
          <Feather name="play" size={14} color={C.onPurple} />
          <Text style={styles.resumeBtnText}>{opts.playLabel || t("resumeBtn")}</Text>
        </Pressable>
      ) : null}
    </Pressable>
  );

  const emptyView = (icon: string, title: string, desc: string, showGoHome = false) => (
    <View style={styles.empty}>
      <View style={styles.emptyIconCircle}><Feather name={icon as any} size={34} color={C.purpleBright} /></View>
      <Text style={styles.emptyTitle}>{title}</Text>
      <Text style={styles.emptyDesc}>{desc}</Text>
      {showGoHome ? (
        <Pressable style={styles.primaryBtn} onPress={() => { logFeedback("操作 追剧 空态 去首页回首页点击"); goHome(); }}><GradientFill />
          <Text style={styles.primaryBtnText}>{t("goHome")}</Text>
        </Pressable>
      ) : null}
    </View>
  );

  const tabs: { id: HubTab; label: string }[] = [
    { id: "watchlist", label: t("tabWatchlist") },
    { id: "continue", label: t("tabContinue") },
    { id: "history", label: t("tabHistory") },
  ];
  const sectionCount = hubTab === "watchlist" ? watchlistItems.length : hubTab === "history" ? watchHistory.length : unfinishedWatching.length;

  return (
    <View style={styles.flex}>
      <View style={styles.head}>
        <Text style={styles.pageTitle}>{t("hubTitle")}</Text>
      </View>
      <View style={styles.overview}>
        <Text style={styles.overviewTitle}>{t("hubOverview")}</Text>
        <Text style={styles.overviewDesc}>{t("hubDesc")}</Text>
      </View>
      <View style={styles.tabs} accessibilityRole="tablist">
        {tabs.map((tb) => (
          <Pressable
            key={tb.id}
            testID={`hub-tab-${tb.id}`}
            style={[styles.tab, hubTab === tb.id ? styles.tabActive : null]}
            accessibilityRole="tab"
            accessibilityState={{ selected: hubTab === tb.id }}
            accessibilityLabel={tb.label}
            onPress={() => {
              logFeedback(`操作 追剧 tab切换: ${tb.label} ${tb.id}`);
              setHubTab(tb.id);
            }}
          >
            <Text style={[styles.tabText, hubTab === tb.id ? styles.tabTextActive : null]} numberOfLines={1}>{tb.label}</Text>
          </Pressable>
        ))}
      </View>
      <View style={styles.sectionHead}>
        <Text style={styles.sectionTitle}>{hubTab === "watchlist" ? t("secWatchlist") : hubTab === "history" ? t("secHistory") : t("secContinue")}</Text>
        <Text style={styles.sectionCount}>{hydrated ? tf("secCount", { v0: sectionCount }) : "…"}</Text>
      </View>

      <ScrollView style={styles.flex} contentContainerStyle={styles.listContent} scrollEventThrottle={16} onScroll={(e) => logFeedbackThrottled("hub", `操作 追剧 滚动: ${hubTab} y=${Math.round(e.nativeEvent.contentOffset.y)}`)}>
        {!hydrated && sectionCount === 0 ? (
          <View style={styles.empty}>
            <Text style={styles.emptyDesc}>{t("loadingText")}</Text>
          </View>
        ) : hubTab === "watchlist" ? (
          sortedWatchlistItems.length === 0 ? (
            emptyView("bookmark", t("watchlistEmpty"), t("watchlistEmptyHint"), true)
          ) : (
            <>
              <View style={styles.grid}>
                {sortedWatchlistItems.map((item) => {
                  const hist = watchHistory.find((i) => i.id === item.id);
                  const updEp = updEpOf(item);
                  const hasUpdate = hasWatchlistUpdate(item.id, watchHistory, freshPool);
                  const playable = !!((item as any).cmsSourceApi || item.videoUrl);
                  const openDetail = () => { logFeedback(`操作 追剧 卡点按打开详情: ${item.title}`); return playable ? openCmsDetail(item) : showToast(t("unknownTitle")); };
                  return (
                    <View key={item.id} style={styles.card}>
                      <Pressable style={styles.cardPoster} accessibilityLabel={item.title} onPress={openDetail}>
                        <PosterImage
                          uri={item.poster}
                          sourceApi={item.cmsSourceApi}
                          style={styles.cardImg}
                          fallback={
                            <View style={[styles.cardImg, styles.cardFallback]}>
                              <Text style={styles.thumbFallback}>{(item.title || "?").slice(0, 1)}</Text>
                            </View>
                          }
                        />
                        <View style={styles.cardBadge}>
                          <Text style={styles.cardBadgeText}>{hasUpdate ? t("badgeHasUpdate") : t("badgeFollowing")}</Text>
                        </View>
                        <Pressable
                          style={styles.cardHeart}
                          hitSlop={8}
                          accessibilityLabel={t("unfollow")}
                          onPress={(e) => {
                            e.stopPropagation();
                            logFeedback(`操作 追剧 取消追剧移除: ${item.title}`);
                            const idx = myWatchlist.indexOf(item.id);
                            setMyWatchlist((prev) => prev.filter((id) => id !== item.id));
                            showToast(tf("unfollowedToast", { v0: 1 }), "info", { label: t("undoAction"), onPress: () => { logFeedback(`操作 追剧 撤销取消追剧 undo: ${item.title}`); setMyWatchlist((prev) => restoreAt(prev, item.id, idx, (x) => x)); } });
                          }}
                        >
                          <Feather name="heart" size={16} color={C.red} fill={C.red} />
                        </Pressable>
                        <Text style={styles.cardTitle} numberOfLines={1}>
                          {item.title}
                        </Text>
                      </Pressable>
                      <View style={styles.cardBody}>
                        <Text style={[styles.cardSub, hasUpdate ? styles.rowSubHl : null]} numberOfLines={1}>
                          {hasUpdate ? tf("hasUpdateTo", { v0: updEp }) : item.currentUpdate || item.category || ""}
                        </Text>
                        {hist && (hist.progress || 0) > 0 ? (
                          <View style={styles.progressTrack}>
                            <View style={[styles.progressFill, { width: `${Math.min(100, hist.progress)}%` }]} />
                          </View>
                        ) : null}
                        <View style={styles.cardBtns}>
                          <Pressable
                            style={[styles.cardPlay, !playable ? styles.btnDisabled : null]}
                            disabled={!playable}
                            accessibilityLabel={t("resumeBtn")}
                            onPress={() => { logFeedback(`操作 追剧 卡续播继续播: ${item.title} 第${hist?.currentEpisode || 1}集`); playItemWithDetail(item, hist?.currentEpisode || 1); }}
                          >
                            <GradientFill />
                            <Feather name="play" size={14} color={C.onPurple} />
                            <Text style={styles.resumeBtnText}>{t("resumeBtn")}</Text>
                          </Pressable>
                          <Pressable style={styles.cardDetail} accessibilityLabel={t("details")} onPress={openDetail}>
                            <Text style={styles.cardDetailText}>{t("details")}</Text>
                          </Pressable>
                        </View>
                      </View>
                    </View>
                  );
                })}
              </View>
            </>
          )
        ) : hubTab === "continue" ? (
          unfinishedWatching.length === 0 ? (
            emptyView("clock", t("noRecordTitle"), t("noRecordHint"))
          ) : (
            unfinishedWatching.map((item) =>
              hubRow(item, {
                subtitle: [continueLabel(t, tf, lang, item), tf("watchedPct", { v0: Math.round(item.progress || 0) })].filter(Boolean).join(" · "),
                progress: item.progress ?? 0,
                onRowClick: () => playItemWithDetail(item, item.currentEpisode || 1),
                showPlay: true,
                resumeEp: item.currentEpisode || 1,
                onDelete: () => {
                  const idx = watchHistory.findIndex((x) => x.id === item.id);
                  setWatchHistory((prev) => prev.filter((x) => x.id !== item.id));
                  showToast(t("historyDeleted"), "info", { label: t("undoAction"), onPress: () => { logFeedback(`操作 追剧 撤销删除记录 undo: ${item.title}`); setWatchHistory((prev) => restoreAt(prev, item, idx, (x) => x.id)); } });
                },
              }),
            )
          )
        ) : watchHistory.length === 0 ? (
          emptyView("rotate-ccw", t("noRecordTitle"), t("noRecordHint"))
        ) : (
          historyGroups.map((g, gi) => (
            <View key={g.label}>
              <View style={styles.groupHead}>
                <Text style={styles.groupLabel}>{g.label}</Text>
                {gi === 0 ? (
                  <Pressable
                    style={styles.clearBtn}
                    accessibilityLabel={t("clearHistory")}
                    onPress={() => {
                      if (!confirmClear) { logFeedback("操作 追剧 历史 清空历史 点击待确认"); setConfirmClear(true); showToast(t("clearHistoryConfirm")); return; }
                      logFeedback(`操作 追剧 历史 清空历史 确认: ${watchHistory.length}条`);
                      const backup = watchHistory;
                      setWatchHistory([]);
                      setConfirmClear(false);
                      showToast(t("historyDeleted"), "info", { label: t("undoAction"), onPress: () => { logFeedback("操作 追剧 历史 撤销清空历史 undo"); setWatchHistory((prev) => { const seen = new Set(prev.map((x) => x.id)); return [...backup.filter((x) => !seen.has(x.id)), ...prev]; }); } });
                    }}
                  >
                    <Text style={styles.clearText}>{confirmClear ? t("confirmClearHistory") : t("clearHistory")}</Text>
                  </Pressable>
                ) : null}
              </View>
              {g.items.map((item) =>
                hubRow(item, {
                  subtitle: [continueLabel(t, tf, lang, item), item.watchedAt ? new Date(item.watchedAt).toTimeString().slice(0, 5) : ""].filter(Boolean).join(" · "),
                  progress: item.progress ?? 0,
                  onRowClick: () => openCmsDetail(item),
                  showPlay: true,
                  playLabel: (item.progress || 0) >= 100 ? t("replayBtn") : t("resumeBtn"),
                  finished: (item.progress || 0) >= 100,
                  resumeEp: item.currentEpisode || 1,
                  onDelete: () => {
                    const idx = watchHistory.findIndex((x) => x.id === item.id);
                    setWatchHistory((prev) => prev.filter((x) => x.id !== item.id));
                    showToast(t("historyDeleted"), "info", { label: t("undoAction"), onPress: () => { logFeedback(`操作 追剧 撤销删除记录 undo: ${item.title}`); setWatchHistory((prev) => restoreAt(prev, item, idx, (x) => x.id)); } });
                  },
                }),
              )}
            </View>
          ))
        )}
      </ScrollView>

    </View>
  );
}

const makeStyles = (C: ThemeTokens) =>
  StyleSheet.create({
  flex: { flex: 1 },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, paddingTop: 8, paddingBottom: 4 },
  headRight: { flexDirection: "row", alignItems: "center", gap: 4 },
  bellBtn: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  bellText: { fontSize: 17 },
  pageTitle: { color: C.text, fontSize: 20, fontWeight: "700" },
  editBtn: { minHeight: 44, justifyContent: "center", paddingHorizontal: 8 },
  editBtnText: { color: C.purpleBright, fontSize: 14 },
  tabs: { flexDirection: "row", paddingHorizontal: 16, gap: 8, marginTop: 6 },
  tab: { backgroundColor: C.surface2, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 10, minHeight: 44, justifyContent: "center", flexShrink: 1 },
  tabActive: { backgroundColor: C.selected },
  tabText: { color: C.text2, fontSize: 13 },
  tabTextActive: { color: C.selectedText },
  sectionHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, marginTop: 14, marginBottom: 6 },
  sectionTitle: { color: C.text, fontSize: 15, fontWeight: "600" },
  sectionCount: { color: C.muted, fontSize: 13 },
  listContent: { paddingHorizontal: 16, paddingBottom: 24 },
  row: { flexDirection: "row", alignItems: "center", backgroundColor: C.surface, borderRadius: 14, padding: 10, marginBottom: 10, gap: 10 },
  thumb: { width: 48, height: 72, borderRadius: 8, overflow: "hidden", backgroundColor: C.surface2, alignItems: "center", justifyContent: "center" },
  thumbImg: { width: "100%", height: "100%" },
  thumbFallback: { color: C.purpleBright, fontSize: 20, fontWeight: "600" },
  thumbFallbackWrap: { alignItems: "center", justifyContent: "center" },
  rowMain: { flex: 1 },
  rowTitle: { color: C.text, fontSize: 14, fontWeight: "600" },
  rowSub: { color: C.muted, fontSize: 13, marginTop: 4 },
  rowSubHl: { color: C.accentText },
  progressTrack: { height: 3, borderRadius: 2, backgroundColor: C.surface2, marginTop: 8 },
  progressFill: { height: 3, borderRadius: 2, backgroundColor: C.purple },
  iconBtn: { width: 40, height: 44, alignItems: "center", justifyContent: "center" },
  iconBtnText: { fontSize: 15 },
  playBtn: { width: 44, height: 44, borderRadius: 22, backgroundColor: C.purple, alignItems: "center", justifyContent: "center" },
  playBtnText: { color: C.onPurple, fontSize: 15 },
  check: { width: 24, height: 24, borderRadius: 14, borderWidth: 2, borderColor: C.muted, alignItems: "center", justifyContent: "center" },
  checkOn: { backgroundColor: C.purple, borderColor: C.purple },
  checkText: { color: C.onPurple, fontSize: 13, fontWeight: "700" },
  editBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 4 },
  selectAllBtn: { minHeight: 44, justifyContent: "center", paddingHorizontal: 8 },
  selectAllText: { color: C.purpleBright, fontSize: 14 },
  unfollowBtn: { backgroundColor: C.red, borderRadius: 999, paddingHorizontal: 16, paddingVertical: 10, minHeight: 44, justifyContent: "center" },
  unfollowText: { color: C.onPurple, fontSize: 14, fontWeight: "600" },
  btnDisabled: { opacity: 0.4 },
  groupLabel: { color: C.muted, fontSize: 13, marginTop: 10, marginBottom: 8 },
  groupHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  clearBtn: { minHeight: 44, justifyContent: "center", paddingHorizontal: 4 },
  clearText: { color: C.muted, fontSize: 13 },
  overview: { marginHorizontal: 16, marginTop: 8, backgroundColor: C.surface, borderWidth: 1, borderColor: C.border, borderRadius: 18, padding: 16 },
  overviewTitle: { color: C.text, fontSize: 17, fontWeight: "700" },
  overviewDesc: { color: C.muted, fontSize: 13, lineHeight: 19, marginTop: 6, marginBottom: 12 },
  pills: { flexDirection: "row", gap: 10 },
  pill: { flexDirection: "row", alignItems: "center", gap: 6, borderWidth: 1, borderColor: C.border, borderRadius: 999, paddingHorizontal: 14, minHeight: 44, justifyContent: "center" },
  pillOn: { borderColor: C.purple, backgroundColor: C.selected },
  pillCount: { color: C.text, fontSize: 15, fontWeight: "700" },
  pillLabel: { color: C.text2, fontSize: 13 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  card: { width: "48%", backgroundColor: C.surface, borderRadius: 16, overflow: "hidden", marginBottom: 12 },
  cardPoster: { height: 190 },
  cardImg: { width: "100%", height: "100%" },
  cardFallback: { backgroundColor: C.surface2, alignItems: "center", justifyContent: "center" },
  cardBadge: { position: "absolute", top: 10, left: 10, backgroundColor: "rgba(11,15,42,0.72)", borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  cardBadgeText: { color: C.textOnMedia, fontSize: 11 },
  cardHeart: { position: "absolute", top: 8, right: 8, width: 36, height: 36, borderRadius: 18, backgroundColor: "rgba(0,0,0,0.72)", borderWidth: 1, borderColor: "rgba(255,255,255,0.65)", alignItems: "center", justifyContent: "center" },
  cardTitle: { position: "absolute", left: 12, right: 12, bottom: 10, color: C.textOnMedia, fontSize: 15, fontWeight: "700", textShadowColor: "rgba(0,0,0,0.6)", textShadowRadius: 6 },
  cardBody: { padding: 12 },
  cardSub: { color: C.muted, fontSize: 13, marginBottom: 10 },
  cardBtns: { flexDirection: "row", gap: 8, marginTop: 10 },
  cardPlay: { flex: 1.2, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4, backgroundColor: C.purple, borderRadius: 14, overflow: "hidden", minHeight: 44 },
  cardDetail: { flex: 1, borderWidth: 1, borderColor: C.border, borderRadius: 14, alignItems: "center", justifyContent: "center", minHeight: 44 },
  cardDetailText: { color: C.text2, fontSize: 14 },
  resumeBtn: { flexDirection: "row", alignItems: "center", gap: 4, backgroundColor: C.purple, borderRadius: 999, overflow: "hidden", paddingHorizontal: 14, minHeight: 44, justifyContent: "center" },
  resumeBtnText: { color: C.onPurple, fontSize: 13, fontWeight: "700" },
  doneBadge: { position: "absolute", left: 0, right: 0, bottom: 0, backgroundColor: "rgba(11,15,42,0.78)", alignItems: "center", paddingVertical: 2 },
  doneBadgeText: { color: C.textOnMedia, fontSize: 11 },
  empty: { alignItems: "center", marginTop: 64, paddingHorizontal: 32 },
  emptyIconCircle: { width: 76, height: 76, borderRadius: 38, backgroundColor: C.surface2, alignItems: "center", justifyContent: "center", marginBottom: 14 },
  emptyIcon: { fontSize: 36, marginBottom: 12 },
  emptyTitle: { color: C.text, fontSize: 15, fontWeight: "600", textAlign: "center" },
  emptyDesc: { color: C.muted, fontSize: 13, textAlign: "center", marginTop: 8 },
  primaryBtn: { backgroundColor: C.purple, borderRadius: 999, overflow: "hidden", paddingHorizontal: 20, paddingVertical: 12, marginTop: 16, minHeight: 44, justifyContent: "center", alignItems: "center" },
  primaryBtnText: { color: C.onPurple, fontSize: 14, fontWeight: "600" },
  ghostBtn: { backgroundColor: C.surface2, borderRadius: 999, paddingHorizontal: 20, paddingVertical: 12, marginTop: 10, minHeight: 44, justifyContent: "center", alignItems: "center" },
  ghostBtnText: { color: C.text2, fontSize: 14, fontWeight: "600" },
  confirmText: { color: C.text2, fontSize: 14, lineHeight: 20 },
});
