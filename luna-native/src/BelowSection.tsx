// 下方区共享组件（第二批）：详情/播放器/骨架三处同构同序
// 简介→演员→源卡→选集→相关推荐；失败态由宿主传 sections 去掉
// source（下方资源整区不显示，简介/选集/相关保留）。集数状态只在
// 元信息行出现一次，选集区头只写「选集」；选集加载显骨架格无文案；
// 未更新集（totalEpisodes 超出可播集数）置灰不可点。
import { useMemo, type ReactNode } from "react";
import { Pressable, ScrollView, Share, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { cleanHtmlText, episodeRangeLabel, getEpisodePage, type VideoItem } from "./data";
import { PosterCard } from "./PosterCard";
import { clampEpisodeHighlight, episodeCellDisabled } from "./playerMeta";
import { useThemeTokens, type ThemeTokens } from "./theme";
import { logFeedback } from "./feedbackLog";

export const MAX_FUTURE_EPISODES = 12;
export type BelowSectionKind = "intro" | "source" | "episodes" | "related";

export type BelowEpisodes = {
  total: number;
  current?: number;
  loading?: boolean;
  failed?: boolean;
  onRetry?: () => void;
  onSelect?: (ep: number) => void;
  desc: boolean;
  onToggleDesc: () => void;
  page: number;
  onPage: (page: number) => void;
  selectDisabled?: boolean;
  skeletonTestID?: string;
};

export function BelowSection({
  item,
  t,
  tf,
  sections = ["intro", "source", "episodes", "related"],
  header,
  descExpanded,
  onToggleDesc,
  onCastSearch,
  sourceName,
  sourceSub,
  onSwitchSource,
  switchDisabled,
  episodes,
  related,
  onOpenRelated,
  myWatchlist,
  onToggleWatchlist,
  showWatchlistShare,
  nowPlayingLabel,
  showToast,
}: {
  item: VideoItem;
  t: (key: string) => string;
  tf: (key: string, vars: Record<string, unknown>) => string;
  sections?: BelowSectionKind[];
  header?: ReactNode;
  descExpanded: boolean;
  onToggleDesc: () => void;
  onCastSearch?: (name: string) => void;
  sourceName?: string;
  sourceSub?: string;
  onSwitchSource?: () => void;
  switchDisabled?: boolean;
  episodes?: BelowEpisodes | null;
  related?: VideoItem[];
  onOpenRelated?: (item: VideoItem) => void;
  myWatchlist?: string[];
  onToggleWatchlist?: (id: string, item?: VideoItem) => void;
  // 播放器/骨架下方区追剧+分享行（详情自有操作栏不重复渲染）
  showWatchlistShare?: boolean;
  nowPlayingLabel?: string;
  // 禁用面双反馈接缝：宿主传入既有 showToast（可选，缺省只落日志）
  showToast?: (msg: string) => void;
}) {
  const C = useThemeTokens();
  const styles = useMemo(() => makeStyles(C), [C]);
  const { width: winW } = useWindowDimensions();
  // 整改 L6 相关推荐等高：按 3 列 fluid 真卡高预留 2 行
  // （上限 6 条），条数 3->6/换条目不跳版。cell 内宽=
  // (屏宽-左右padding32+grid负margin10)/3-左右padding10，
  // 行高=封面(内宽*1.5)+标题22+副行18+下margin14
  const relCellInner = Math.max(0, (winW - 32 + 10) / 3 - 10);
  const relatedMinH = Math.ceil(2 * (relCellInner * 1.5 + 22 + 18 + 14));
  const description = cleanHtmlText(item.description || "");
  const cast = Array.isArray(item.cast) ? (item.cast as string[]) : [];
  const totalEps = episodes?.total || 0;
  const totalKnown = typeof item.totalEpisodes === "number" && item.totalEpisodes > totalEps
    ? Math.floor(item.totalEpisodes) : totalEps;
  const displayTotal = Math.max(totalEps, Math.min(totalKnown, totalEps + MAX_FUTURE_EPISODES));
  const epPage = episodes && displayTotal > 1 ? getEpisodePage(displayTotal, episodes.page, episodes.desc) : null;
  const highlight = episodes ? clampEpisodeHighlight(episodes.current, totalEps) : null;
  const show = (kind: BelowSectionKind) => sections.includes(kind);

  return (
    <View>
      {header}
      {showWatchlistShare && onToggleWatchlist ? (
        <View style={styles.actionsRow}>
          {nowPlayingLabel ? (
            <View testID="below-now-playing" style={styles.nowPlayingBtn} accessibilityRole="button" accessibilityState={{ disabled: true, selected: true }} accessibilityLabel={nowPlayingLabel}>
              <Feather name="play" size={14} color={C.onPurple} />
              <Text style={styles.nowPlayingText} numberOfLines={1} maxFontSizeMultiplier={1.3}>{nowPlayingLabel}</Text>
            </View>
          ) : null}
          <Pressable
            testID="below-watchlist"
            style={[styles.actionBtn, (myWatchlist || []).includes(item.id) ? styles.actionBtnOn : null]}
            onPress={() => onToggleWatchlist(item.id, item)}
            accessibilityRole="button"
            accessibilityLabel={(myWatchlist || []).includes(item.id) ? t("inWatchlist") : t("navWatchlist")}
          >
            <Feather name={(myWatchlist || []).includes(item.id) ? "check" : "plus"} size={14} color={(myWatchlist || []).includes(item.id) ? C.onPurple : C.text2} />
            <Text style={[styles.actionBtnText, (myWatchlist || []).includes(item.id) ? styles.actionBtnTextOn : null]}>
              {(myWatchlist || []).includes(item.id) ? t("inWatchlist") : t("navWatchlist")}
            </Text>
          </Pressable>
          <Pressable
            testID="below-share"
            style={styles.actionBtn}
            accessibilityRole="button"
            accessibilityLabel={t("share")}
            onPress={() => { Share.share({ title: item.title, message: `${item.title} - Luna TV` }).catch(() => {}); }}
          >
            <Feather name="share-2" size={14} color={C.text2} />
            <Text style={styles.actionBtnText}>{t("share")}</Text>
          </Pressable>
        </View>
      ) : null}
      {show("intro") && description.length > 0 ? (
        <View testID="below-intro" style={styles.synopsis}>
          <Text style={styles.synopsisText}>
            {descExpanded || description.length <= 80 ? description : `${description.slice(0, 80)}…`}
          </Text>
          {description.length > 80 ? (
            <Pressable
              style={styles.synopsisToggle}
              onPress={onToggleDesc}
              accessibilityRole="button"
              accessibilityLabel={descExpanded ? t("descLess") : t("descMore")}
            >
              <Text style={styles.synopsisToggleText}>{descExpanded ? t("descLess") : t("descMore")}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {show("intro") && cast.length > 0 && onCastSearch ? (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{t("castLabel")}</Text>
          <View style={styles.castWrap}>
            {cast.map((name) => (
              <Pressable key={name} style={styles.castChip} onPress={() => onCastSearch(name)} accessibilityLabel={name}>
                <Text style={styles.castChipText} numberOfLines={1}>{name}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}

      {show("source") && sourceName ? (
        <View testID="below-source" style={styles.sourceCard}>
          <Feather name="grid" size={17} color={C.purpleBright} />
          <View style={styles.sourceMain}>
            <Text style={styles.sourceName} numberOfLines={1}>{sourceName}</Text>
            {sourceSub ? <Text style={styles.sourceSub} numberOfLines={1}>{sourceSub}</Text> : null}
          </View>
          {onSwitchSource ? (
            <Pressable
              style={[styles.sourceSwitch, switchDisabled ? styles.btnDisabled : null]}
              onPress={() => {
                // 无资源/切换禁用行禁止 disabled 吞点击静默：toast+日志双有不切换
                if (switchDisabled) {
                  logFeedback(`操作 下方区 切换资源禁用点击: ${item.title} 当前源=${sourceName} 无可切换资源或暂不可操作`);
                  showToast?.(t("switchResourceUnavailable"));
                  return;
                }
                onSwitchSource();
              }}
              accessibilityRole="button"
              accessibilityLabel={t("switchResource")}
              accessibilityState={{ disabled: !!switchDisabled }}
            >
              <Feather name="repeat" size={14} color={C.text2} />
              <Text style={styles.sourceSwitchText} maxFontSizeMultiplier={1.3}>{t("switchResource")}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {show("episodes") && episodes && (episodes.loading || episodes.failed || totalEps > 1) ? (
        <View testID="below-episodes" style={styles.section}>
          <View style={styles.episodesHead}>
            <Text style={styles.sectionTitle}>{t("episodes")}</Text>
            {!episodes.loading && !episodes.failed ? (
              <Pressable
                onPress={episodes.onToggleDesc}
                accessibilityLabel={episodes.desc ? t("asc") : t("desc")}
                style={styles.epOrderBtn}
              >
                <Text style={styles.epOrderText}>{episodes.desc ? t("desc") : t("asc")}</Text>
              </Pressable>
            ) : null}
          </View>
          {episodes.loading ? (
            <View testID={episodes.skeletonTestID || "episode-skeleton"} style={styles.epGrid} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
              {Array.from({ length: 10 }).map((_, i) => (
                <View key={i} style={[styles.epBtn, styles.epSkeleton]}><Text style={styles.epSkeletonText}>{i + 1}</Text></View>
              ))}
            </View>
          ) : episodes.failed ? (
            <Pressable onPress={episodes.onRetry} accessibilityLabel={t("loadFailRetry")} style={styles.epOrderBtn}>
              <Text style={styles.failedText}>{t("loadFailRetry")}</Text>
            </Pressable>
          ) : epPage ? (
            <>
              {epPage.pages > 1 ? (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.rangeRow} accessibilityLabel={t("episodePagination")}>
                  {Array.from({ length: epPage.pages }).map((_, p) => (
                    <Pressable
                      key={p}
                      style={[styles.chip, p === epPage.page ? styles.chipActive : null]}
                      onPress={() => episodes.onPage(p)}
                      accessibilityRole="button"
                      accessibilityState={{ selected: p === epPage.page }}
                      accessibilityLabel={tf("showEps", { v0: episodeRangeLabel(p, displayTotal, episodes.desc) })}
                    >
                      <Text style={[styles.chipText, p === epPage.page ? styles.chipTextActive : null]}>
                        {episodeRangeLabel(p, displayTotal, episodes.desc)}
                        {t("epSuffix")}
                      </Text>
                    </Pressable>
                  ))}
                </ScrollView>
              ) : null}
              <View style={styles.epGrid}>
                {epPage.list.map((n) => {
                  const unavailable = episodeCellDisabled(n, totalEps);
                  const disabled = unavailable || !episodes.onSelect || !!episodes.selectDisabled;
                  return (
                    <Pressable
                      key={n}
                      style={[
                        styles.epBtn,
                        highlight === n ? styles.epBtnCurrent : null,
                        unavailable ? styles.epBtnUnavailable : null,
                      ]}
                      onPress={() => {
                        // 未更新集（无资源）/选集禁用格禁止静默：toast+日志双有不选集
                        if (disabled) {
                          logFeedback(`操作 下方区 选集禁用点击: ${item.title} 第${n}集${unavailable ? "未更新无资源" : "暂不可操作"}`);
                          showToast?.(t(unavailable ? "epNotUpdated" : "selectUnavailable"));
                          return;
                        }
                        episodes.onSelect?.(n);
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={tf("epTitle", { v0: n })}
                      accessibilityState={{ disabled, selected: highlight === n }}
                    >
                      <Text style={[styles.epBtnText, highlight === n ? styles.epBtnTextCurrent : null]}>{n}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </>
          ) : null}
        </View>
      ) : null}

      {show("related") && related && related.length > 0 && onOpenRelated ? (
        <View testID="below-related" style={styles.section}>
          <Text style={styles.relatedTitle}>{t("relatedTitle")}</Text>
          <View style={[styles.gridWrap, { minHeight: relatedMinH }]}>
            {related.map((it) => (
              <View key={`rel-${it.id}`} style={styles.gridCell}>
                <PosterCard
                  item={it}
                  fluid
                  onPress={() => onOpenRelated(it)}
                  isWatchlisted={(myWatchlist || []).includes(it.id)}
                  onToggleWatchlist={onToggleWatchlist}
                  toggleLabel={t((myWatchlist || []).includes(it.id) ? "unfollow" : "navWatchlist")}
                />
              </View>
            ))}
          </View>
        </View>
      ) : null}
    </View>
  );
}

const makeStyles = (C: ThemeTokens) =>
  StyleSheet.create({
    actionsRow: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: 14 },
    nowPlayingBtn: { flex: 1, minWidth: 0, backgroundColor: C.purple, borderRadius: 999, minHeight: 52, justifyContent: "center", paddingHorizontal: 12, flexDirection: "row", alignItems: "center", gap: 5 },
    nowPlayingText: { color: C.onPurple, fontSize: 14, fontWeight: "700", flexShrink: 1 },
    actionBtn: { backgroundColor: C.surface2, borderRadius: 999, minHeight: 52, flexShrink: 1, justifyContent: "center", paddingHorizontal: 14, flexDirection: "row", alignItems: "center", gap: 5 },
    actionBtnOn: { backgroundColor: C.purple },
    actionBtnText: { color: C.text2, fontSize: 13, fontWeight: "600" },
    actionBtnTextOn: { color: C.onPurple },
    synopsis: { marginTop: 14 },
    synopsisText: { color: C.text2, fontSize: 14, lineHeight: 21 },
    synopsisToggle: { alignSelf: "flex-start", minHeight: 44, justifyContent: "center" },
    synopsisToggleText: { color: C.purpleBright, fontSize: 13 },
    section: { marginTop: 18 },
    sectionTitle: { color: C.text, fontSize: 15, fontWeight: "600", marginBottom: 10, minHeight: 18 },
    castWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    castChip: { backgroundColor: C.surface2, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 10, minHeight: 44, justifyContent: "center", maxWidth: 160 },
    castChipText: { color: C.text2, fontSize: 13 },
    sourceCard: {
      flexDirection: "row", alignItems: "center", backgroundColor: C.surface,
      borderRadius: 14, paddingHorizontal: 12, paddingVertical: 10, marginTop: 18, gap: 10,
    },
    sourceMain: { flex: 1, minWidth: 0 },
    sourceName: { color: C.text, fontSize: 14, fontWeight: "600" },
    sourceSub: { color: C.muted, fontSize: 13, marginTop: 2 },
    // 渐变只留详情播放钮：切换资源改描边实色
    sourceSwitch: {
      flexShrink: 0,
      borderWidth: 1, borderColor: C.border, borderRadius: 999,
      paddingHorizontal: 12, paddingVertical: 8, minHeight: 44,
      justifyContent: "center", flexDirection: "row", alignItems: "center", gap: 5,
    },
    sourceSwitchText: { color: C.text2, fontSize: 13, fontWeight: "600" },
    btnDisabled: { opacity: 0.45 },
    episodesHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
    epOrderBtn: { paddingHorizontal: 8, paddingVertical: 6, minHeight: 44, justifyContent: "center" },
    epOrderText: { color: C.purpleBright, fontSize: 13 },
    failedText: { color: C.muted, fontSize: 14 },
    rangeRow: { gap: 8, flexDirection: "row", marginBottom: 10 },
    chip: { backgroundColor: C.surface2, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
    chipActive: { backgroundColor: C.selected },
    chipText: { color: C.text2, fontSize: 13 },
    chipTextActive: { color: C.selectedText },
    epGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    epBtn: {
      width: 52, height: 44, borderRadius: 14, backgroundColor: C.surface2,
      alignItems: "center", justifyContent: "center",
    },
    epSkeleton: { backgroundColor: C.skeletonCover },
    epSkeletonText: { color: C.muted, fontSize: 14 },
    epBtnCurrent: { backgroundColor: C.purple },
    epBtnUnavailable: { opacity: 0.4 },
    epBtnText: { color: C.text2, fontSize: 14 },
    epBtnTextCurrent: { color: C.onPurple, fontWeight: "700" },
    relatedTitle: { color: C.text, fontSize: 15, fontWeight: "600", marginBottom: 10 },
    gridWrap: { flexDirection: "row", flexWrap: "wrap", marginHorizontal: -5, minHeight: 160 },
    gridCell: { width: "33.333%", paddingHorizontal: 5, marginBottom: 14 },
  });
