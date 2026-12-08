// 追剧页（移植自 luna-prototype renderHub）：三 tab（追剧 / 继续看 / 历史）+ 追剧编辑模式。
// 追剧候选池 = 观看历史 + 导入影片 + CMS 最新 + 源站搜索 + 分类 + 豆瓣（按 id 去重）；
// 追剧排序：有更新置顶，其余按最近观看倒序；历史按 watchedAt 相对日期分组。

import { useMemo, useState } from "react";
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { GradientFill } from "./GradientFill";
import { displayTimeLeft, type VideoItem } from "./data";
import { Sheet } from "./Sheet";
import type { AppCtx } from "./ctx";
import type { ThemeTokens } from "./theme";

// 豆瓣图片防盗链：doubanio.com 域名的图片请求带 Referer，其余图片不加 header
function doubanImageHeaders(uri: string) {
  try {
    const host = new URL(uri).hostname;
    return host.includes("doubanio.com") ? { Referer: "https://movie.douban.com/" } : undefined;
  } catch {
    return undefined;
  }
}


type HubTab = "watchlist" | "continue" | "history";

export function HubPage({ ctx, pool, freshPool }: { ctx: AppCtx; pool: VideoItem[]; freshPool: VideoItem[] }) {
  const C = ctx.theme;
  const styles = useMemo(() => makeStyles(C), [C]);
  const { t, tf, lang, watchHistory, setWatchHistory, myWatchlist, setMyWatchlist, showToast, openCmsDetail, playItemWithDetail, goHome } = ctx;
  const [hubTab, setHubTab] = useState<HubTab>("watchlist");
  const [editMode, setEditMode] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [confirmUnfollow, setConfirmUnfollow] = useState(false);

  const unfinishedWatching = watchHistory.filter((i) => (i.progress || 0) < 100);
  // 追剧清单：候选池命中的条目 + 查不到条目的 ID 占位行（未知影片，可在编辑模式删除），
  // 保证清单与角标口径一致、不隐形占位
  const poolById = new Map(pool.map((item) => [item.id, item]));
  const watchlistItems = myWatchlist.map(
    (id) =>
      poolById.get(id) ||
      ({ id, title: t("unknownTitle"), poster: "", category: "", rating: "", year: "", currentUpdate: id, description: "", episodes: 1, currentEpisode: 1, videoUrl: "" } as VideoItem),
  );
  const updEpOf = (item: VideoItem) => {
    const fresh = freshPool.find((i) => i.id === item.id);
    return parseInt((((fresh && fresh.currentUpdate) || item.currentUpdate || "").match(/第(\d+)集/) || [])[1] || "0", 10);
  };
  const sortedWatchlistItems = [...watchlistItems].sort((a, b) => {
    const upd = (it: VideoItem) => {
      const hist = watchHistory.find((i) => i.id === it.id);
      if (!hist) return 0;
      return updEpOf(it) > (hist.currentEpisode || 0) ? 1 : 0;
    };
    const watched = (it: VideoItem) => watchHistory.find((i) => i.id === it.id)?.watchedAt || 0;
    return upd(b) - upd(a) || watched(b) - watched(a);
  });
  const allSelected = sortedWatchlistItems.length > 0 && sortedWatchlistItems.every((i) => selected.includes(i.id));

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
    opts: { subtitle: string; progress: number | null; onRowClick: () => void; showPlay: boolean; highlight?: boolean; resumeEp?: number; onDelete?: () => void },
  ) => (
    <Pressable key={item.id} style={styles.row} accessibilityLabel={item.title} onPress={opts.onRowClick}>
      <View style={styles.thumb}>
        {item.poster ? (
          <Image source={{ uri: item.poster, headers: doubanImageHeaders(item.poster) }} style={styles.thumbImg} />
        ) : (
          <Text style={styles.thumbFallback}>{(item.title || "?").slice(0, 1)}</Text>
        )}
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
            opts.onDelete?.();
          }}
        >
          <Feather name="trash-2" size={18} color={C.text2} />
        </Pressable>
      ) : null}
      {opts.showPlay ? (
        <Pressable
          style={styles.playBtn}
          accessibilityLabel={t("resumePlay")}
          onPress={(e) => {
            e.stopPropagation();
            playItemWithDetail(item, opts.resumeEp || 1);
          }}
        >
          <GradientFill />
          <Feather name="play" size={16} color={C.onPurple} />
        </Pressable>
      ) : null}
    </Pressable>
  );

  const emptyView = (icon: string, title: string, desc: string, showGoHome = false) => (
    <View style={styles.empty}>
      <Feather name={icon as any} size={38} color={C.muted} />
      <Text style={styles.emptyTitle}>{title}</Text>
      <Text style={styles.emptyDesc}>{desc}</Text>
      {showGoHome ? (
        <Pressable style={styles.primaryBtn} onPress={goHome}><GradientFill />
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
        <View style={styles.headRight}>
          <Pressable style={styles.bellBtn} accessibilityLabel={t("notifications")} onPress={ctx.openNotifications}>
            <Feather name="bell" size={20} color={C.text2} />
            {ctx.unreadNotice && ctx.noticeCount > 0 ? <View style={styles.bellDot} /> : null}
          </Pressable>
          {hubTab === "watchlist" && sortedWatchlistItems.length > 0 ? (
          <Pressable
            style={styles.editBtn}
            accessibilityLabel={editMode ? t("doneEditing") : t("edit")}
            onPress={() => {
              setEditMode((v) => !v);
              setSelected([]);
            }}
          >
            <Text style={styles.editBtnText}>{editMode ? t("doneEditing") : t("edit")}</Text>
          </Pressable>
          ) : null}
        </View>
      </View>
      <View style={styles.tabs} accessibilityRole="tablist" accessibilityLabel={t("hubTitle")}>
        {tabs.map((tb) => (
          <Pressable
            key={tb.id}
            style={[styles.tab, hubTab === tb.id ? styles.tabActive : null]}
            accessibilityRole="tab"
            accessibilityState={{ selected: hubTab === tb.id }}
            accessibilityLabel={tb.label}
            onPress={() => {
              setHubTab(tb.id);
              setEditMode(false);
              setSelected([]);
            }}
          >
            <Text style={[styles.tabText, hubTab === tb.id ? styles.tabTextActive : null]} numberOfLines={1}>{tb.label}</Text>
          </Pressable>
        ))}
      </View>
      <View style={styles.sectionHead}>
        <Text style={styles.sectionTitle}>{hubTab === "watchlist" ? t("secWatchlist") : hubTab === "history" ? t("secHistory") : t("secContinue")}</Text>
        <Text style={styles.sectionCount}>{tf("secCount", { v0: sectionCount })}</Text>
      </View>

      <ScrollView style={styles.flex} contentContainerStyle={styles.listContent}>
        {hubTab === "watchlist" ? (
          sortedWatchlistItems.length === 0 ? (
            emptyView("bookmark", t("watchlistEmpty"), t("watchlistEmptyHint"), true)
          ) : editMode ? (
            <>
              {sortedWatchlistItems.map((item) => {
                const checked = selected.includes(item.id);
                return (
                  <Pressable
                    key={item.id}
                    style={styles.row}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked }}
                    accessibilityLabel={item.title}
                    onPress={() => setSelected((prev) => (prev.includes(item.id) ? prev.filter((x) => x !== item.id) : [...prev, item.id]))}
                  >
                    <View style={[styles.check, checked ? styles.checkOn : null]}>{checked ? <Feather name="check" size={14} color={C.onPurple} /> : null}</View>
                    <View style={styles.thumb}>
                      {item.poster ? (
                        <Image source={{ uri: item.poster, headers: doubanImageHeaders(item.poster) }} style={styles.thumbImg} />
                      ) : (
                        <Text style={styles.thumbFallback}>{(item.title || "?").slice(0, 1)}</Text>
                      )}
                    </View>
                    <View style={styles.rowMain}>
                      <Text style={styles.rowTitle} numberOfLines={1}>
                        {item.title}
                      </Text>
                      <Text style={styles.rowSub} numberOfLines={1}>
                        {item.currentUpdate || item.category || ""}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
              <View style={styles.editBar}>
                <Pressable style={styles.selectAllBtn} accessibilityLabel={allSelected ? t("deselectAll") : t("selectAll")} onPress={() => setSelected(allSelected ? [] : sortedWatchlistItems.map((i) => i.id))}>
                  <Text style={styles.selectAllText}>{allSelected ? t("deselectAll") : t("selectAll")}</Text>
                </Pressable>
                <Pressable style={[styles.unfollowBtn, selected.length === 0 ? styles.btnDisabled : null]} disabled={selected.length === 0} accessibilityLabel={t("unfollow")} onPress={() => setConfirmUnfollow(true)}>
                  <Text style={styles.unfollowText}>
                    {t("unfollow")}（{selected.length}）
                  </Text>
                </Pressable>
              </View>
            </>
          ) : (
            <>
              {sortedWatchlistItems.map((item) => {
                const hist = watchHistory.find((i) => i.id === item.id);
                const updEp = updEpOf(item);
                const hasUpdate = !!hist && updEp > (hist.currentEpisode || 0);
                return hubRow(item, {
                  subtitle: hasUpdate ? tf("hasUpdateTo", { v0: updEp }) : item.currentUpdate || item.category || "",
                  progress: hist && (hist.progress || 0) > 0 ? hist.progress : null,
                  // 未知占位行（无源无地址）点按不进空详情，提示可在编辑模式删除
                  onRowClick: () =>
                    (item as any).cmsSourceApi || item.videoUrl ? openCmsDetail(item) : showToast(t("unknownTitle")),
                  showPlay: !!((item as any).cmsSourceApi || item.videoUrl),
                  highlight: hasUpdate,
                  resumeEp: hist?.currentEpisode || 1,
                });
              })}
              {sortedWatchlistItems.length <= 2 ? (
                <Pressable style={styles.discover} accessibilityLabel={t("goDiscover")} onPress={goHome}>
                  <Text style={styles.discoverText}>{t("goDiscover")}</Text><Feather name="chevron-right" size={15} color={C.purpleBright} />
                </Pressable>
              ) : null}
            </>
          )
        ) : hubTab === "continue" ? (
          unfinishedWatching.length === 0 ? (
            emptyView("clock", t("noRecordTitle"), t("noRecordHint"))
          ) : (
            unfinishedWatching.map((item) =>
              hubRow(item, {
                subtitle:
                  (item.currentEpisode || 0) > 0
                    ? tf("epWithSuffix", { v0: item.currentEpisode, v1: displayTimeLeft(lang, item.timeLeft || "") })
                    : displayTimeLeft(lang, item.timeLeft || ""),
                progress: item.progress ?? 0,
                onRowClick: () => playItemWithDetail(item, item.currentEpisode || 1),
                showPlay: false,
              }),
            )
          )
        ) : watchHistory.length === 0 ? (
          emptyView("rotate-ccw", t("noRecordTitle"), t("noRecordHint"))
        ) : (
          historyGroups.map((g) => (
            <View key={g.label}>
              <Text style={styles.groupLabel}>{g.label}</Text>
              {g.items.map((item) =>
                hubRow(item, {
                  subtitle: displayTimeLeft(lang, item.timeLeft || ""),
                  progress: item.progress ?? 0,
                  onRowClick: () => openCmsDetail(item),
                  showPlay: true,
                  resumeEp: item.currentEpisode || 1,
                  onDelete: () => {
                    setWatchHistory((prev) => prev.filter((x) => x.id !== item.id));
                    showToast(t("historyDeleted"));
                  },
                }),
              )}
            </View>
          ))
        )}
      </ScrollView>

      <Sheet visible={confirmUnfollow} title={t("unfollow")} closeLabel={t("close")} onClose={() => setConfirmUnfollow(false)}>
        <Text style={styles.confirmText}>{tf("unfollowConfirmText", { v0: selected.length })}</Text>
        <Pressable
          style={styles.primaryBtn}
          accessibilityLabel={t("confirmUnfollow")}
          onPress={() => {
            setMyWatchlist((prev) => prev.filter((id) => !selected.includes(id)));
            showToast(tf("unfollowedToast", { v0: selected.length }));
            setSelected([]);
            setEditMode(false);
            setConfirmUnfollow(false);
          }}
        >
          <Text style={styles.primaryBtnText}>{t("confirmUnfollow")}</Text>
        </Pressable>
        <Pressable style={styles.ghostBtn} accessibilityLabel={t("thinkAgain")} onPress={() => setConfirmUnfollow(false)}>
          <Text style={styles.ghostBtnText}>{t("thinkAgain")}</Text>
        </Pressable>
      </Sheet>
    </View>
  );
}

const makeStyles = (C: ThemeTokens) =>
  StyleSheet.create({
  flex: { flex: 1 },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, paddingTop: 8, paddingBottom: 4 },
  headRight: { flexDirection: "row", alignItems: "center", gap: 4 },
  bellBtn: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  bellText: { fontSize: 18 },
  bellDot: { position: "absolute", top: 8, right: 8, width: 8, height: 8, borderRadius: 4, backgroundColor: C.red },
  pageTitle: { color: C.text, fontSize: 20, fontWeight: "700" },
  editBtn: { minHeight: 44, justifyContent: "center", paddingHorizontal: 8 },
  editBtnText: { color: C.purpleBright, fontSize: 14 },
  tabs: { flexDirection: "row", paddingHorizontal: 16, gap: 8, marginTop: 6 },
  tab: { backgroundColor: C.surface2, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 10, minHeight: 40, justifyContent: "center", flexShrink: 1 },
  tabActive: { backgroundColor: C.selected },
  tabText: { color: C.text2, fontSize: 13 },
  tabTextActive: { color: C.selectedText },
  sectionHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, marginTop: 14, marginBottom: 6 },
  sectionTitle: { color: C.text, fontSize: 15, fontWeight: "600" },
  sectionCount: { color: C.muted, fontSize: 12 },
  listContent: { paddingHorizontal: 16, paddingBottom: 24 },
  row: { flexDirection: "row", alignItems: "center", backgroundColor: C.surface, borderRadius: 12, padding: 10, marginBottom: 10, gap: 10 },
  thumb: { width: 48, height: 72, borderRadius: 8, overflow: "hidden", backgroundColor: C.surface2, alignItems: "center", justifyContent: "center" },
  thumbImg: { width: "100%", height: "100%" },
  thumbFallback: { color: C.purpleBright, fontSize: 20, fontWeight: "600" },
  rowMain: { flex: 1 },
  rowTitle: { color: C.text, fontSize: 14, fontWeight: "600" },
  rowSub: { color: C.muted, fontSize: 12, marginTop: 4 },
  rowSubHl: { color: C.accentText },
  progressTrack: { height: 3, borderRadius: 2, backgroundColor: C.surface2, marginTop: 8 },
  progressFill: { height: 3, borderRadius: 2, backgroundColor: C.purple },
  iconBtn: { width: 40, height: 44, alignItems: "center", justifyContent: "center" },
  iconBtnText: { fontSize: 15 },
  playBtn: { width: 44, height: 44, borderRadius: 22, backgroundColor: C.purple, alignItems: "center", justifyContent: "center" },
  playBtnText: { color: C.onPurple, fontSize: 15 },
  check: { width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: C.muted, alignItems: "center", justifyContent: "center" },
  checkOn: { backgroundColor: C.purple, borderColor: C.purple },
  checkText: { color: C.onPurple, fontSize: 13, fontWeight: "700" },
  editBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 4 },
  selectAllBtn: { minHeight: 44, justifyContent: "center", paddingHorizontal: 8 },
  selectAllText: { color: C.purpleBright, fontSize: 14 },
  unfollowBtn: { backgroundColor: C.red, borderRadius: 999, paddingHorizontal: 16, paddingVertical: 10, minHeight: 44, justifyContent: "center" },
  unfollowText: { color: C.onPurple, fontSize: 14, fontWeight: "600" },
  btnDisabled: { opacity: 0.4 },
  discover: { alignItems: "center", paddingVertical: 14 },
  discoverText: { color: C.link, fontSize: 14 },
  groupLabel: { color: C.muted, fontSize: 12, marginTop: 10, marginBottom: 8 },
  empty: { alignItems: "center", marginTop: 64, paddingHorizontal: 32 },
  emptyIcon: { fontSize: 36, marginBottom: 12 },
  emptyTitle: { color: C.text, fontSize: 16, fontWeight: "600", textAlign: "center" },
  emptyDesc: { color: C.muted, fontSize: 13, textAlign: "center", marginTop: 8 },
  primaryBtn: { backgroundColor: C.purple, borderRadius: 999, overflow: "hidden", paddingHorizontal: 20, paddingVertical: 12, marginTop: 16, minHeight: 44, justifyContent: "center", alignItems: "center" },
  primaryBtnText: { color: C.onPurple, fontSize: 14, fontWeight: "600" },
  ghostBtn: { backgroundColor: C.surface2, borderRadius: 999, paddingHorizontal: 20, paddingVertical: 12, marginTop: 10, minHeight: 44, justifyContent: "center", alignItems: "center" },
  ghostBtnText: { color: C.text2, fontSize: 14, fontWeight: "600" },
  confirmText: { color: C.text2, fontSize: 14, lineHeight: 20 },
});
