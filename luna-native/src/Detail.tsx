// 详情页（全屏层，状态切换）：背景+元信息+评分+实色分类徽标、简介折叠、
// 演员 chips 跳搜索、选集（30/页+倒序+自动定位）、源卡+资源与测速 sheet、
// 相关推荐、追剧切换、播放按钮状态、分享、粘性迷你栏+背景视差。
// 移植自 luna-prototype 详情层。

import { useEffect, useMemo, useRef, useState } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Animated, Pressable, ScrollView, Share, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { GradientFill } from "./GradientFill";
import { cleanHtmlText, displayTimeLeft, episodeRangeLabel, getEpisodePage, normalizeTitle, normalizeUrlKey, stripSeasonSuffix, type VideoItem, type VideoSource } from "./data";
import { catLabel, type LangCode } from "./i18n";
import { PosterCard, PosterImage } from "./PosterCard";
import { isProbeFresh, probeCostMs, type ProbeResult } from "./probe";
import { yearCompatible } from "./playbackResolve";
import { Sheet } from "./Sheet";
import { SourcesSheetBody } from "./SourcesSheet";
import { useThemeTokens, type ThemeTokens } from "./theme";

// 历史副行统一口径（与 Hub/data.ts continueTimeLeftLabel 同口径，本地派生）：
// timeLeft 已含集数，不再套 epWithSuffix；progress<=0 显刚刚开始（旧 timeLeft 不可信），
// >=100 显已看完，其余 timeLeft 原样（-- 占位经 displayTimeLeft 归一）。
function continueLabel(
  t: (key: string) => string,
  tf: (key: string, vars: Record<string, any>) => string,
  lang: LangCode,
  item: VideoItem,
): string {
  const progress = typeof item.progress === "number" && Number.isFinite(item.progress) ? item.progress : 0;
  if (progress <= 0)
    return (item.episodes || 1) > 1 ? tf("epJustStarted", { v0: item.currentEpisode || 1 }) : t("justStarted");
  if (progress >= 100) return t("finishedWatching");
  return displayTimeLeft(lang, typeof item.timeLeft === "string" ? item.timeLeft : "");
}

export function DetailPage({
  item,
  loading,
  failed,
  onRetryDetail,
  lang,
  t,
  tf,
  histEntry,
  myWatchlist,
  onToggleWatchlist,
  videoSources,
  adultFilter,
  hideAdultSource,
  probes,
  probe,
  related,
  onClose,
  onPlay,
  onCastSearch,
  onSwitchSource,
  onOpenRelated,
}: {
  item: VideoItem;
  loading: boolean;
  failed?: boolean;
  onRetryDetail?: () => void;
  lang: LangCode;
  t: (key: string) => string;
  tf: (key: string, vars: Record<string, any>) => string;
  histEntry: VideoItem | null;
  myWatchlist: string[];
  onToggleWatchlist: (id: string, item?: VideoItem) => void;
  videoSources: VideoSource[];
  adultFilter: boolean;
  hideAdultSource: boolean;
  probes: Record<string, ProbeResult>;
  probe: (title: string, force?: boolean) => void;
  related: VideoItem[];
  onClose: () => void;
  onPlay: (item: VideoItem, ep: number) => void;
  onCastSearch: (name: string) => void;
  onSwitchSource: (src: VideoSource) => void;
  onOpenRelated: (item: VideoItem) => void;
}) {
  const C = useThemeTokens();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => makeStyles(C, insets), [C, insets]);
  const [descExpanded, setDescExpanded] = useState(false);
  const [sourceSheet, setSourceSheet] = useState(false);
  const [episodePage, setEpisodePage] = useState(0);
  const [episodeDesc, setEpisodeDesc] = useState(false);
  const [barVisible, setBarVisible] = useState(false);
  const barVisibleRef = useRef(false);
  const scrollY = useRef(new Animated.Value(0)).current;

  // 单集（电影/短片）判定：集数 ≤1 且详情 enrich 已结束（加载中不算，避免剧集先闪成单集）
  const singleEp = (item.episodes || 1) <= 1 && !loading;
  const inWatchlist = myWatchlist.includes(item.id);
  const playLabel =
    histEntry && (histEntry.currentEpisode || 1) > 1
      ? tf("resumeEpBtn", { v0: histEntry.currentEpisode })
      : singleEp
        ? t("playNow")
        : t("playEp1");
  const doPlay = (ep: number) => {
    // 不先关详情：取详情期间详情承接，播放器就绪后由 App 关闭（不闪首页）
    onPlay(item, ep);
  };

  // 打开详情时简介收起、选集页码定位到当前集所在页、迷你栏与视差重置
  useEffect(() => {
    setDescExpanded(false);
    setSourceSheet(false);
    barVisibleRef.current = false;
    setBarVisible(false);
    scrollY.setValue(0);
    const ep = histEntry?.currentEpisode || 1;
    const total = item.episodes || 1;
    const idx = episodeDesc ? Math.max(0, total - ep) : ep - 1;
    setEpisodePage(Math.floor(idx / 30));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只随 item.id 换片时重置简介/抽屉/滚动/选集页；episodeDesc 是用户倒序切换、histEntry.currentEpisode 与 item.episodes 会在详情打开期间随进度/enrich 变化，补入会在用户操作或数据回填时把滚动与展开态打回初始；恒定引用 scrollY 已补入
  }, [item.id, scrollY]);

  // 打开资源抽屉时测速
  useEffect(() => {
    if (sourceSheet && item.title) probe(item.title);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在资源抽屉打开（sourceSheet 变 true）时测速一次；item.title enrich 变化或 probe 随源池换引用时补入会在抽屉开着期间重复测速，片名取打开时刻快照
  }, [sourceSheet]);

  const onScroll = Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], {
    useNativeDriver: false,
    listener: (e: any) => {
      const st = e.nativeEvent.contentOffset.y;
      const vis = st > 170;
      if (vis !== barVisibleRef.current) {
        barVisibleRef.current = vis;
        setBarVisible(vis);
      }
    },
  });
  const backdropTranslate = scrollY.interpolate({ inputRange: [0, 200], outputRange: [0, 60], extrapolate: "clamp" });

  const enabledCount = videoSources.filter((s) => s.enabled).length;
  // 测速摘要只统计新鲜 ok（N2/N3）：陈旧/未来 probedAt 不计入
  // 个数与最快值，新鲜不足 2 个不显摘要（下方 oks.length>1 门控）
  // M1 摘要 oks 与选源同口径过滤：源启用/成人过滤/命中证据
  // （标题剥季数匹配+年份兼容+集数证据），无证据不计入摘要
  const oks = Object.entries(probes)
    .filter(([id, pr]) => {
      if (!pr || pr.status !== "ok" || !isProbeFresh(pr)) return false;
      const src = videoSources.find((x) => x.id === id);
      if (!src || !src.enabled) return false;
      if ((adultFilter || hideAdultSource) && src.isAdult) return false;
      const hit = pr.hit;
      if (!hit?.title) return false;
      if (normalizeTitle(stripSeasonSuffix(String(hit.title))) !== normalizeTitle(stripSeasonSuffix(item.title))) return false;
      if (!yearCompatible(item.year, hit.year)) return false;
      const eps = typeof hit.episodes === "number" ? hit.episodes : pr.episodes;
      const hasEp = (typeof eps === "number" && eps >= 1) ||
        (Array.isArray(hit.episodeUrls) && hit.episodeUrls.some((u: any) => !!u));
      return hasEp;
    })
    .map(([, pr]) => pr);
  // 摘要最快与选源同口径（L4）：streamMs 优先、缺失/非有限以 ms
  // 兜底；全非有限无最快值不显摘要（防 NaN/Infinity 上屏）
  const fastestMs = oks.length > 1 ? Math.min(...oks.map((pr) => probeCostMs(pr))) : Number.POSITIVE_INFINITY;
  const ep = getEpisodePage(item.episodes || 1, episodePage, episodeDesc);
  const description = cleanHtmlText(item.description || "");

  return (
    <View style={styles.layer} accessibilityLabel={t("detailTitle")}>
      {/* 粘性迷你栏：滚动超过背景区（>170）时出现，滚回顶部消失 */}
      {barVisible ? (
        <View style={styles.miniBar}>
          <Pressable style={styles.miniBack} onPress={onClose} accessibilityRole="button" accessibilityLabel={t("close")}>
            <Feather name="arrow-left" size={20} color={C.text} />
          </Pressable>
          <Text style={styles.miniTitle} numberOfLines={1}>
            {item.title}
          </Text>
          <Pressable style={styles.miniPlay} onPress={() => doPlay(histEntry?.currentEpisode || 1)}>
            <GradientFill />
            <Feather name="play" size={14} color={C.onPurple} /><Text style={styles.miniPlayText}>{playLabel}</Text>
          </Pressable>
        </View>
      ) : null}

      <Animated.ScrollView style={styles.flex} onScroll={onScroll} scrollEventThrottle={16} contentContainerStyle={styles.content}>
        {/* 16:9 背景图（视差） + 底部信息 */}
        <View style={styles.backdrop}>
          <Animated.View style={[styles.backdropImg, { transform: [{ translateY: backdropTranslate }] }]}>
            <PosterImage
              uri={item.poster}
              sourceApi={item.cmsSourceApi}
              style={styles.backdropPoster}
              fallback={<View style={styles.backdropFallback} />}
            />
          </Animated.View>
          <View style={styles.backdropShade} />
          <Pressable style={styles.backBtn} onPress={onClose} accessibilityRole="button" accessibilityLabel={t("close")}>
            <Feather name="arrow-left" size={21} color={C.textOnMedia} />
          </Pressable>
          <View style={styles.backdropInfo}>
            <View style={styles.chipRow}>
              <View style={styles.catChip}>
                <Text style={styles.catChipText}>{catLabel(lang, item.category || "电视剧")}</Text>
              </View>
              {item.rating ? <><Feather name="star" size={12} color={C.amber} /><Text style={styles.rating}>{item.rating}</Text></> : null}
            </View>
            <Text style={styles.title} numberOfLines={2}>{item.title}</Text>
            <Text style={styles.meta}>
              {[item.year, ...((item.genre || []) as string[]), item.director, item.area, item.lang].filter(Boolean).join(" · ")}
            </Text>
            {item.currentUpdate ? <Text style={styles.meta}>{item.currentUpdate}</Text> : null}
          </View>
        </View>

        <View style={styles.body}>
          {/* 简介（折叠/展开） */}
          {description.length > 0 ? (
            <View style={styles.synopsis}>
              <Text style={styles.synopsisText}>{descExpanded || description.length <= 80 ? description : `${description.slice(0, 80)}…`}</Text>
              {description.length > 80 ? (
                <Pressable style={styles.synopsisToggle} onPress={() => setDescExpanded(!descExpanded)}>
                  <Text style={styles.synopsisToggleText}>{descExpanded ? t("descLess") : t("descMore")}</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}

          {/* 操作栏：播放 / 追剧 / 分享 */}
          <View style={styles.actions}>
            <Pressable style={styles.playBtn} onPress={() => doPlay(histEntry?.currentEpisode || 1)}>
              <GradientFill />
              <Feather name="play" size={16} color={C.onPurple} /><Text style={styles.playBtnText}>{playLabel}</Text>
            </Pressable>
            <Pressable style={[styles.sideBtn, inWatchlist ? styles.sideBtnOn : null]} onPress={() => onToggleWatchlist(item.id, item)}>
              <Feather name={inWatchlist ? "check" : "plus"} size={14} color={inWatchlist ? C.purpleBright : C.text2} /><Text style={[styles.sideBtnText, inWatchlist ? styles.sideBtnTextOn : null]}>{inWatchlist ? t("inWatchlist") : t("navWatchlist")}</Text>
            </Pressable>
            <Pressable
              style={styles.sideBtn}
              accessibilityLabel={t("share")}
              onPress={() => {
                Share.share({ title: item.title, message: `${item.title} - Luna TV` }).catch(() => {
                  /* 用户取消分享 */
                });
              }}
            >
              <Feather name="share-2" size={14} color={C.text2} /><Text style={styles.sideBtnText}>{t("share")}</Text>
            </Pressable>
          </View>

          {/* 历史进度条 */}
          {histEntry ? (
            <View style={styles.progressRow}>
              <View style={styles.progressTrack}>
                <View style={[styles.progressFill, { width: `${Math.min(100, Math.max(0, histEntry.progress || 0))}%` }]} />
              </View>
              <Text style={styles.progressText}>{continueLabel(t, tf, lang, histEntry)}</Text>
            </View>
          ) : null}

          {/* 演员（点按跳搜索该演员） */}
          {(item.cast || []).length > 0 ? (
            <View style={styles.section}>
              <Text style={styles.sectionTitle}>{t("castLabel")}</Text>
              <View style={styles.castWrap}>
                {(item.cast as string[]).map((name) => (
                  <Pressable key={name} style={styles.castChip} onPress={() => onCastSearch(name)} accessibilityLabel={name}>
                    <Text style={styles.castChipText} numberOfLines={1}>{name}</Text>
                  </Pressable>
                ))}
              </View>
            </View>
          ) : null}

          {/* 源卡：当前源 + 测速摘要 + 切换资源 */}
          {enabledCount >= 1 ? (
            <View style={styles.sourceCard}>
              <Feather name="grid" size={17} color={C.purpleBright} />
              <View style={styles.sourceMain}>
                <Text style={styles.sourceName} numberOfLines={1}>
                  {item.cmsSourceName || videoSources.find((s) => normalizeUrlKey(s.api) === normalizeUrlKey(item.cmsSourceApi || ""))?.name || t("localRecord")}
                </Text>
                {oks.length > 1 && Number.isFinite(fastestMs) ? (
                  <Text style={styles.sourceSub}>{tf("srcSummary", { v0: oks.length, v1: fastestMs })}</Text>
                ) : null}
              </View>
              {enabledCount > 1 ? (
                <Pressable style={styles.sourceSwitch} onPress={() => setSourceSheet(true)} accessibilityRole="button" accessibilityLabel={t("switchResource")}>
                  <GradientFill />
                  <Feather name="repeat" size={14} color={C.onPurple} /><Text style={styles.sourceSwitchText}>{t("switchResource")}</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}

          {/* 选集：单集不显示；详情加载中先占位 */}
          {!singleEp || failed ? (
            <View style={styles.section}>
              <View style={styles.episodesHead}>
                <Text style={styles.sectionTitle}>{loading ? t("episodes") : tf("episodesTotal", { v0: item.episodes || 1 })}</Text>
                {!loading ? (
                  <Pressable
                    onPress={() => {
                      setEpisodeDesc(!episodeDesc);
                      setEpisodePage(0);
                    }}
                    accessibilityLabel={episodeDesc ? t("asc") : t("desc")}
                    style={styles.epOrderBtn}
                  >
                    <Text style={styles.epOrderText}>{episodeDesc ? t("desc") : t("asc")}</Text>
                  </Pressable>
                ) : null}
              </View>
              {loading ? (
                <Text style={styles.loadingText}>{t("loadingText")}</Text>
              ) : failed ? (
                <Pressable onPress={onRetryDetail} accessibilityLabel={t("loadFailRetry")} style={styles.epOrderBtn}>
                  <Text style={styles.loadingText}>{t("loadFailRetry")}</Text>
                </Pressable>
              ) : (
                <>
                  {ep.pages > 1 ? (
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.rangeRow} accessibilityLabel={t("episodePagination")}>
                      {Array.from({ length: ep.pages }).map((_, p) => (
                        <Pressable
                          key={p}
                          style={[styles.chip, p === ep.page ? styles.chipActive : null]}
                          onPress={() => setEpisodePage(p)}
                          accessibilityRole="button"
                          accessibilityState={{ selected: p === ep.page }}
                          accessibilityLabel={tf("showEps", { v0: episodeRangeLabel(p, item.episodes || 1, episodeDesc) })}
                        >
                          <Text style={[styles.chipText, p === ep.page ? styles.chipTextActive : null]}>
                            {episodeRangeLabel(p, item.episodes || 1, episodeDesc)}
                            {t("epSuffix")}
                          </Text>
                        </Pressable>
                      ))}
                    </ScrollView>
                  ) : null}
                  <View style={styles.epGrid}>
                    {ep.list.map((n) => (
                      <Pressable
                        key={n}
                        style={[styles.epBtn, histEntry && histEntry.currentEpisode === n ? styles.epBtnCurrent : null]}
                        onPress={() => doPlay(n)}
                        accessibilityLabel={tf("epTitle", { v0: n })}
                      >
                        <Text style={[styles.epBtnText, histEntry && histEntry.currentEpisode === n ? styles.epBtnTextCurrent : null]}>{n}</Text>
                      </Pressable>
                    ))}
                  </View>
                </>
              )}
            </View>
          ) : null}

          {/* 相关推荐 */}
          {related.length > 0 ? (
            <View style={styles.section}>
              <Text style={styles.relatedTitle}>{t("relatedTitle")}</Text>
              <View style={styles.gridWrap}>
                {related.map((it) => (
                  <View key={`rel-${it.id}`} style={styles.gridCell}>
                    <PosterCard item={it} fluid onPress={() => onOpenRelated(it)} isWatchlisted={myWatchlist.includes(it.id)} onToggleWatchlist={onToggleWatchlist} toggleLabel={t(myWatchlist.includes(it.id) ? "unfollow" : "navWatchlist")} />
                  </View>
                ))}
              </View>
            </View>
          ) : null}
        </View>
      </Animated.ScrollView>

      <Sheet visible={sourceSheet} title={t("sourceSheetTitle")} closeLabel={t("close")} onClose={() => setSourceSheet(false)}>
        <SourcesSheetBody
          cur={item}
          videoSources={videoSources}
          adultFilter={adultFilter}
          hideAdultSource={hideAdultSource}
          probes={probes}
          onRetest={() => item.title && probe(item.title, true)}
          onPick={(src) => {
            setSourceSheet(false);
            onSwitchSource(src);
          }}
          t={t}
          tf={tf}
        />
      </Sheet>
    </View>
  );
}

const makeStyles = (C: ThemeTokens, insets: { top: number }) =>
  StyleSheet.create({
  layer: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: C.bg, zIndex: 20 },
  flex: { flex: 1 },
  content: { paddingBottom: 32 },
  miniBar: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 5,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: C.miniBarBg,
    paddingHorizontal: 8,
    paddingTop: insets.top + 6,
    paddingBottom: 6,
  },
  miniBack: { width: 40, height: 40, alignItems: "center", justifyContent: "center" },
  miniBackText: { color: C.text, fontSize: 20 },
  miniTitle: { flex: 1, color: C.text, fontSize: 15, fontWeight: "600" },
  miniPlay: { backgroundColor: C.purple, borderRadius: 999, overflow: "hidden", paddingHorizontal: 14, paddingVertical: 8, minHeight: 44, justifyContent: "center", flexDirection: "row", alignItems: "center", gap: 5 },
  miniPlayText: { color: C.onPurple, fontSize: 13, fontWeight: "600" },
  backdrop: { width: "100%", aspectRatio: 16 / 9, backgroundColor: C.surface2, overflow: "hidden" },
  backdropImg: { position: "absolute", top: -60, left: 0, right: 0, bottom: 0 },
  backdropPoster: { width: "100%", height: "100%" },
  backdropFallback: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: C.surface2 },
  backdropShade: { position: "absolute", left: 0, right: 0, bottom: 0, top: 0, backgroundColor: "rgba(11,15,42,0.35)" },
  backBtn: {
    position: "absolute",
    top: insets.top + 8,
    left: 8,
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "rgba(11,15,42,0.55)",
    alignItems: "center",
    justifyContent: "center",
  },
  backBtnText: { color: C.textOnMedia, fontSize: 20 },
  backdropInfo: { position: "absolute", left: 16, right: 16, bottom: 12 },
  chipRow: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 6 },
  catChip: { backgroundColor: C.purple, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3 },
  catChipText: { color: C.onPurple, fontSize: 13, fontWeight: "600" },
  rating: { color: C.amber, fontSize: 13, fontWeight: "600" },
  title: { color: C.textOnMedia, fontSize: 20, fontWeight: "700" },
  meta: { color: C.textOnMedia2, fontSize: 13, marginTop: 4 },
  body: { paddingHorizontal: 16, paddingTop: 14 },
  synopsis: { borderTopWidth: 1, borderTopColor: C.border, paddingTop: 12 },
  synopsisText: { color: C.text2, fontSize: 14, lineHeight: 21 },
  synopsisToggle: { alignSelf: "flex-start", minHeight: 44, justifyContent: "center" },
  synopsisToggleText: { color: C.purpleBright, fontSize: 13 },
  actions: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: 14 },
  playBtn: { flex: 1, backgroundColor: C.purple, borderRadius: 999, overflow: "hidden", minHeight: 52, alignItems: "center", justifyContent: "center", paddingHorizontal: 12, flexDirection: "row", gap: 6 },
  playBtnText: { color: C.onPurple, fontSize: 15, fontWeight: "700" },
  sideBtn: { backgroundColor: C.surface2, borderRadius: 999, minHeight: 52, justifyContent: "center", paddingHorizontal: 14, flexDirection: "row", alignItems: "center", gap: 5 },
  sideBtnOn: { backgroundColor: C.purple },
  sideBtnText: { color: C.text2, fontSize: 13, fontWeight: "600" },
  sideBtnTextOn: { color: C.onPurple },
  progressRow: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: 14 },
  progressTrack: { flex: 1, height: 4, borderRadius: 2, backgroundColor: C.surface2, overflow: "hidden" },
  progressFill: { height: 4, backgroundColor: C.purple },
  progressText: { color: C.muted, fontSize: 13 },
  section: { marginTop: 18 },
  sectionTitle: { color: C.text, fontSize: 15, fontWeight: "600", marginBottom: 10 },
  castWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  castChip: { backgroundColor: C.surface2, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 10, minHeight: 44, justifyContent: "center", maxWidth: 160 },
  castChipText: { color: C.text2, fontSize: 13 },
  sourceCard: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: C.surface,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginTop: 18,
    gap: 10,
  },
  sourceMain: { flex: 1 },
  sourceName: { color: C.text, fontSize: 14, fontWeight: "600" },
  sourceSub: { color: C.muted, fontSize: 13, marginTop: 2 },
  sourceSwitch: { backgroundColor: C.purple, borderRadius: 999, overflow: "hidden", paddingHorizontal: 12, paddingVertical: 8, minHeight: 44, justifyContent: "center", flexDirection: "row", alignItems: "center", gap: 5 },
  sourceSwitchText: { color: C.onPurple, fontSize: 13, fontWeight: "600" },
  episodesHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  epOrderBtn: { paddingHorizontal: 8, paddingVertical: 6, minHeight: 44, justifyContent: "center" },
  epOrderText: { color: C.purpleBright, fontSize: 13 },
  loadingText: { color: C.muted, fontSize: 14, marginTop: 8 },
  rangeRow: { gap: 8, flexDirection: "row", marginBottom: 10 },
  chip: { backgroundColor: C.surface2, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
  chipActive: { backgroundColor: C.selected },
  chipText: { color: C.text2, fontSize: 13 },
  chipTextActive: { color: C.selectedText },
  epGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  epBtn: {
    width: 52,
    height: 44,
    borderRadius: 14,
    backgroundColor: C.surface2,
    alignItems: "center",
    justifyContent: "center",
  },
  epBtnCurrent: { backgroundColor: C.purple },
  epBtnText: { color: C.text2, fontSize: 14 },
  epBtnTextCurrent: { color: C.onPurple, fontWeight: "700" },
  relatedTitle: { color: C.text, fontSize: 15, fontWeight: "600", marginBottom: 10, borderTopWidth: 1, borderTopColor: C.border, paddingTop: 14 },
  gridWrap: { flexDirection: "row", flexWrap: "wrap", marginHorizontal: -5 },
  gridCell: { width: "33.333%", paddingHorizontal: 5, marginBottom: 14 },
});
