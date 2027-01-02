// 详情页（全屏层，状态切换）：背景+元信息+评分+实色分类徽标、简介折叠、
// 演员 chips 跳搜索、选集（30/页+倒序+自动定位）、源卡+资源与测速 sheet、
// 相关推荐、追剧切换、播放按钮状态、分享、粘性迷你栏+背景视差。
// 移植自 luna-prototype 详情层。

import { useEffect, useMemo, useRef, useState } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Animated, Pressable, Share, StyleSheet, Text, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { GradientFill } from "./GradientFill";
import { displayTimeLeft, isCurrentSource, normalizeTitle, normalizeUrlKey, playButtonLabel, sourcePickable, stripSeasonSuffix, type VideoItem, type VideoSource } from "./data";
import { belowSectionsForPhase } from "./PlaybackFailure";
import { BelowSection } from "./BelowSection";
import { episodeStatusText } from "./playerMeta";
import { catLabel, type LangCode } from "./i18n";
import { PosterImage } from "./PosterCard";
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
  showToast,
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
  // 禁用面双反馈接缝：宿主 App 传入既有 showToast（可选，缺省只落日志）
  showToast?: (msg: string) => void;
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
  // B3-26 文案口径：电影正片(playNow)/电视剧第1集/综艺第1期；
  // 加载中集数未知不判单集，按类目口径（综艺先行）
  const playNoun = playButtonLabel(item);
  const isVariety = playNoun.key === "playEp1Variety";
  const playLabel =
    histEntry && (histEntry.currentEpisode || 1) > 1
      // 整改 L5：综艺续播用「第N期」不混「第N集」
      ? tf(isVariety ? "resumeEpBtnVariety" : "resumeEpBtn", { v0: histEntry.currentEpisode })
      : isVariety
        ? t("playEp1Variety")
        : singleEp
          ? t("playNow")
          : t(playNoun.key === "playNow" && loading ? "playEp1" : playNoun.key);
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
      const vis = st > 200;
      if (vis !== barVisibleRef.current) {
        barVisibleRef.current = vis;
        setBarVisible(vis);
      }
    },
  });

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

  return (
    <View style={styles.layer} accessibilityLabel={t("detailTitle")}>
      {/* 粘性迷你栏：滚动超过头部区时出现，滚回顶部消失 */}
      {barVisible ? (
        <View style={styles.miniBar}>
          <Pressable style={styles.miniBack} onPress={onClose} accessibilityRole="button" accessibilityLabel={t("close")}>
            <Feather name="arrow-left" size={20} color={C.text} />
          </Pressable>
          <Text style={styles.miniTitle} numberOfLines={1}>
            {item.title}
          </Text>
          <Pressable style={styles.miniPlay} onPress={() => doPlay(histEntry?.currentEpisode || 1)}>
            <Feather name="play" size={14} color={C.onPurple} /><Text style={styles.miniPlayText}>{playLabel}</Text>
          </Pressable>
        </View>
      ) : null}

      <Animated.ScrollView style={styles.flex} showsVerticalScrollIndicator={false} onScroll={onScroll} scrollEventThrottle={16} contentContainerStyle={styles.content}>
        {/* 头图海报左置（第二批）：2:3 海报完整不裁，信息右置 */}
        <View style={styles.header}>
          <Pressable style={styles.backBtn} onPress={onClose} accessibilityRole="button" accessibilityLabel={t("close")}>
            <Feather name="arrow-left" size={21} color={C.text} />
          </Pressable>
          <View style={styles.headerRow}>
            <View testID="detail-header-poster" style={styles.headerPosterWrap}>
              <PosterImage
                uri={item.poster}
                sourceApi={item.cmsSourceApi}
                style={styles.headerPoster}
                fallback={<View style={styles.headerPosterFallback} />}
              />
            </View>
            <View style={styles.headerInfo}>
              <View style={styles.chipRow}>
                <View style={styles.catChip}>
                  <Text style={styles.catChipText}>{catLabel(lang, item.category || "电视剧")}</Text>
                </View>
                {item.rating ? <><Feather name="star" size={12} color={C.amber} /><Text style={styles.rating}>{item.rating}</Text></> : null}
              </View>
              <Text style={styles.title} numberOfLines={3}>{item.title}</Text>
              <Text style={styles.meta}>
                {[item.year, ...((item.genre || []) as string[]), item.director, item.area, item.lang, episodeStatusText(item, lang)].filter(Boolean).join(" · ")}
              </Text>
            </View>
          </View>
        </View>

        <View style={styles.body}>
          {/* 操作栏：播放 / 追剧 / 分享 */}
          <View style={styles.actions}>
            <Pressable style={styles.playBtn} onPress={() => doPlay(histEntry?.currentEpisode || 1)}>
              <GradientFill />
              <Feather name="play" size={16} color={C.onPurple} /><Text style={styles.playBtnText} numberOfLines={1} maxFontSizeMultiplier={1.3}>{playLabel}</Text>
            </Pressable>
            <Pressable style={[styles.sideBtn, inWatchlist ? styles.sideBtnOn : null]} onPress={() => onToggleWatchlist(item.id, item)}>
              <Feather name={inWatchlist ? "check" : "plus"} size={14} color={inWatchlist ? C.onPurple : C.text2} /><Text style={[styles.sideBtnText, inWatchlist ? styles.sideBtnTextOn : null]}>{inWatchlist ? t("inWatchlist") : t("navWatchlist")}</Text>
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

          <BelowSection
            sections={belowSectionsForPhase(failed ? "failed" : "playing")}
            item={item}
            t={t}
            tf={tf}
            showToast={showToast}
            descExpanded={descExpanded}
            onToggleDesc={() => setDescExpanded(!descExpanded)}
            onCastSearch={onCastSearch}
            sourceName={enabledCount >= 1 ? (item.cmsSourceName || videoSources.find((src) => normalizeUrlKey(src.api) === normalizeUrlKey(item.cmsSourceApi || ""))?.name || t("localRecord")) : undefined}
            sourceSub={oks.length > 1 && Number.isFinite(fastestMs) ? tf("srcSummary", { v0: oks.length, v1: fastestMs }) : undefined}
            onSwitchSource={enabledCount > 1 ? () => setSourceSheet(true) : undefined}
            episodes={singleEp && !failed && !loading ? null : {
              total: item.episodes || 1,
              current: histEntry?.currentEpisode,
              loading,
              failed: !!failed,
              onRetry: onRetryDetail,
              onSelect: (n) => doPlay(n),
              desc: episodeDesc,
              onToggleDesc: () => { setEpisodeDesc(!episodeDesc); setEpisodePage(0); },
              page: episodePage,
              onPage: setEpisodePage,
              skeletonTestID: "episode-skeleton",
            }}
            related={related}
            onOpenRelated={onOpenRelated}
            myWatchlist={myWatchlist}
            onToggleWatchlist={onToggleWatchlist}
          />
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
            // 第四批双层守卫：无此资源/当前源不进播放尝试
            if (!sourcePickable(probes[src.id], isCurrentSource(src, item))) return;
            setSourceSheet(false);
            onSwitchSource(src);
          }}
          t={t}
          tf={tf}
          showToast={showToast}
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
  miniTitle: { flex: 1, color: C.text, fontSize: 15, fontWeight: "600" },
  miniPlay: { backgroundColor: C.purple, borderRadius: 999, overflow: "hidden", paddingHorizontal: 14, paddingVertical: 8, minHeight: 44, justifyContent: "center", flexDirection: "row", alignItems: "center", gap: 5 },
  miniPlayText: { color: C.onPurple, fontSize: 13, fontWeight: "600" },
  header: { paddingHorizontal: 16, paddingTop: insets.top + 8, minHeight: insets.top + 221 },
  backBtn: { width: 40, height: 44, alignItems: "flex-start", justifyContent: "center" },
  headerRow: { flexDirection: "row", gap: 14, alignItems: "flex-end", marginTop: 4 },
  headerPosterWrap: { width: 110, aspectRatio: 2 / 3, borderRadius: 14, overflow: "hidden", backgroundColor: C.surface2 },
  headerPoster: { width: "100%", height: "100%" },
  headerPosterFallback: { width: "100%", height: "100%", backgroundColor: C.surface2 },
  headerInfo: { flex: 1, paddingBottom: 6 },
  chipRow: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 6 },
  catChip: { backgroundColor: C.purple, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3 },
  catChipText: { color: C.onPurple, fontSize: 13, fontWeight: "600" },
  rating: { color: C.amber, fontSize: 13, fontWeight: "600" },
  title: { color: C.text, fontSize: 20, fontWeight: "700", lineHeight: 26 },
  meta: { color: C.muted, fontSize: 13, marginTop: 6, lineHeight: 19 },
  body: { paddingHorizontal: 16, paddingTop: 14 },
  actions: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: 14 },
  playBtn: { flex: 1, minWidth: 0, backgroundColor: C.purple, borderRadius: 999, overflow: "hidden", minHeight: 52, alignItems: "center", justifyContent: "center", paddingHorizontal: 12, flexDirection: "row", gap: 6 },
  playBtnText: { color: C.onPurple, fontSize: 15, fontWeight: "700" },
  sideBtn: { backgroundColor: C.surface2, borderRadius: 999, minHeight: 52, justifyContent: "center", paddingHorizontal: 12, flexShrink: 1, flexDirection: "row", alignItems: "center", gap: 5 },
  sideBtnOn: { backgroundColor: C.purple },
  sideBtnText: { color: C.text2, fontSize: 13, fontWeight: "600" },
  sideBtnTextOn: { color: C.onPurple },
  progressRow: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: 14 },
  progressTrack: { flex: 1, height: 4, borderRadius: 2, backgroundColor: C.surface2, overflow: "hidden" },
  progressFill: { height: 4, backgroundColor: C.purple },
  progressText: { color: C.muted, fontSize: 13 },
});
