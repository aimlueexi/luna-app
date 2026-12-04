// Luna TV 原生 App（批次 1：数据层 + 首页）
// 逻辑移植自 luna-prototype（源自 Luna TV v171）：导航保持状态切换，存储用
// AsyncStorage，fetch 原生直连。分类/搜索、详情/播放器、追剧/设置在后续批次。

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Image,
  Modal,
  Pressable,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  DEFAULT_DOUBAN_ENDPOINT,
  DEFAULT_DOUBAN_MOVIE_TAGS,
  fetchDouban,
  fetchLiveChannels,
  fetchSourceLatest,
  type LiveChannel,
  type LiveSource,
  type VideoItem,
  type VideoSource,
} from "./src/data";
import { resolveLang, tr, trf, type LangCode, type LangSetting } from "./src/i18n";
import {
  DEMO_IDS,
  K_DISCLAIMER,
  K_DOUBAN_DISPLAY_TYPE,
  K_DOUBAN_ENDPOINT,
  K_DOUBAN_MOVIE_TAGS,
  K_LIVE_SOURCES,
  K_RECOMMEND_SETTINGS,
  K_VIDEO_SOURCES,
  K_WATCH_HISTORY,
  LANG_STORAGE_KEY,
  getItem,
  loadJsonArray,
  safeSet,
  setStorageFailHandler,
} from "./src/storage";

// 品牌色（与 luna-prototype prototype.css 深色参数一致）
const C = {
  bg: "#0B0F2A",
  surface: "#0F172A",
  surface2: "#1E293B",
  text: "#F1F5F9",
  text2: "#CBD5E1",
  muted: "#94A3B8",
  purple: "#7A3BFF",
  purpleBright: "#9D6BFF",
  blue: "#00C6FF",
  red: "#EF4444",
  amber: "#FBBF24",
  border: "rgba(30,41,59,0.8)",
};

type TabId = "home" | "category" | "watchlist" | "profile";

function PosterCard({
  item,
  showProgress,
  onPress,
}: {
  item: VideoItem;
  showProgress?: boolean;
  onPress?: () => void;
}) {
  const [imgFail, setImgFail] = useState(false);
  const progress = typeof item.progress === "number" ? Math.min(100, Math.max(0, item.progress)) : 0;
  return (
    <Pressable style={styles.card} onPress={onPress} accessibilityLabel={item.title}>
      <View style={styles.posterWrap}>
        {item.poster && !imgFail ? (
          <Image source={{ uri: item.poster }} style={styles.poster} onError={() => setImgFail(true)} />
        ) : (
          <View style={[styles.poster, styles.posterFallback]}>
            <Text style={styles.posterFallbackText}>▶</Text>
          </View>
        )}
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
        {item.currentUpdate || item.year || ""}
      </Text>
    </Pressable>
  );
}

function SectionTitle({ title, color }: { title: string; color?: string }) {
  return (
    <View style={styles.sectionHead}>
      <View style={[styles.sectionBar, color ? { backgroundColor: color } : null]} />
      <Text style={styles.sectionTitle}>{title}</Text>
    </View>
  );
}

export default function App() {
  const [tab, setTab] = useState<TabId>("home");
  const [langSetting, setLangSetting] = useState<LangSetting>("system");
  const lang: LangCode = resolveLang(langSetting);
  const t = useCallback((key: string) => tr(lang, key), [lang]);
  const tf = useCallback((key: string, vars: Record<string, any>) => trf(lang, key, vars), [lang]);

  const [ready, setReady] = useState(false);
  const [disclaimerAccepted, setDisclaimerAccepted] = useState(true);
  const [disclaimerExited, setDisclaimerExited] = useState(false);
  const [videoSources, setVideoSources] = useState<VideoSource[]>([]);
  const [liveSources, setLiveSources] = useState<LiveSource[]>([]);
  const [watchHistory, setWatchHistory] = useState<VideoItem[]>([]);
  const [recommendOn, setRecommendOn] = useState(true);
  const [adultFilter, setAdultFilter] = useState(true);
  const [hideAdultSource, setHideAdultSource] = useState(false);
  const [doubanEndpoint, setDoubanEndpoint] = useState(DEFAULT_DOUBAN_ENDPOINT);
  const [doubanDisplayType, setDoubanDisplayType] = useState<"movie" | "tv">("movie");
  const [doubanTag, setDoubanTag] = useState("热门");
  const [toast, setToast] = useState("");
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 2600);
  }, []);

  // 启动加载：声明、语言、源、历史、豆瓣与推荐设置
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setStorageFailHandler(() => showToast(tr(resolveLang("system"), "storageFullToast")));
      const [disc, langV, vs, ls, hist, rec, ep, dt, tags] = await Promise.all([
        getItem(K_DISCLAIMER),
        getItem(LANG_STORAGE_KEY),
        loadJsonArray(K_VIDEO_SOURCES),
        loadJsonArray(K_LIVE_SOURCES),
        loadJsonArray(K_WATCH_HISTORY),
        getItem(K_RECOMMEND_SETTINGS),
        getItem(K_DOUBAN_ENDPOINT),
        getItem(K_DOUBAN_DISPLAY_TYPE),
        loadJsonArray(K_DOUBAN_MOVIE_TAGS),
      ]);
      if (cancelled) return;
      setDisclaimerAccepted(disc === "1");
      if (langV === "zh-CN" || langV === "zh-TW" || langV === "en" || langV === "system") setLangSetting(langV);
      setVideoSources(vs);
      setLiveSources(ls);
      setWatchHistory(
        hist.filter(
          (it: any) => it && typeof it === "object" && typeof it.id === "string" && (!DEMO_IDS.has(it.id) || typeof it.watchedAt === "number"),
        ),
      );
      if (rec) {
        try {
          const p = JSON.parse(rec);
          if (typeof p?.recommendOn === "boolean") setRecommendOn(p.recommendOn);
          if (typeof p?.adultFilter === "boolean") setAdultFilter(p.adultFilter);
          if (typeof p?.hideAdultSource === "boolean") setHideAdultSource(p.hideAdultSource);
        } catch {
          /* 坏数据用默认 */
        }
      }
      if (ep) setDoubanEndpoint(ep);
      if (dt === "tv" || dt === "movie") setDoubanDisplayType(dt);
      const tagList = tags.filter((x: any) => typeof x === "string");
      setDoubanTag(tagList[0] || DEFAULT_DOUBAN_MOVIE_TAGS[0]);
      setReady(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [showToast]);

  const acceptDisclaimer = useCallback(() => {
    setDisclaimerAccepted(true);
    void safeSet(K_DISCLAIMER, "1");
  }, []);

  // ---- 最新上映（默认源优先，失败自动回退） ----
  const [sourceLatest, setSourceLatest] = useState<VideoItem[]>([]);
  const [sourceLatestState, setSourceLatestState] = useState<"idle" | "loading" | "ok" | "fail">("idle");
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    setSourceLatestState("loading");
    fetchSourceLatest(videoSources, adultFilter, hideAdultSource)
      .then((r) => {
        if (cancelled) return;
        setSourceLatest(r.items);
        setSourceLatestState(r.items.length > 0 ? "ok" : "fail");
        if (r.fellBack && r.source) showToast(tf("srcFallback", { v0: r.source.name }));
      })
      .catch(() => {
        if (!cancelled) setSourceLatestState("fail");
      });
    return () => {
      cancelled = true;
    };
  }, [ready, videoSources, adultFilter, hideAdultSource, showToast, tf]);

  // ---- 豆瓣热门 ----
  const [doubanItems, setDoubanItems] = useState<VideoItem[]>([]);
  const [doubanState, setDoubanState] = useState<"idle" | "loading" | "ok" | "fail">("idle");
  const [doubanRetryNonce, setDoubanRetryNonce] = useState(0);
  useEffect(() => {
    if (!ready || !recommendOn) return;
    let cancelled = false;
    setDoubanState("loading");
    fetchDouban(doubanEndpoint, doubanDisplayType, doubanTag)
      .then((items) => {
        if (cancelled) return;
        setDoubanItems(items);
        setDoubanState(items.length > 0 ? "ok" : "fail");
      })
      .catch(() => {
        if (!cancelled) {
          setDoubanItems([]);
          setDoubanState("fail");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [ready, recommendOn, doubanEndpoint, doubanDisplayType, doubanTag, doubanRetryNonce]);

  // ---- 直播频道（内存缓存，不持久化） ----
  const [liveChannels, setLiveChannels] = useState<Record<string, LiveChannel[]>>({});
  const [liveGroup, setLiveGroup] = useState("全部");
  const enabledLiveSources = liveSources.filter((s) => s.enabled);
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    (async () => {
      for (const s of enabledLiveSources) {
        if (cancelled) return;
        try {
          const chans = await fetchLiveChannels(s);
          if (cancelled) return;
          setLiveChannels((prev) => ({ ...prev, [s.id]: chans }));
        } catch {
          /* 单源失败静默，首页用源本身兜底 */
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, liveSources]);

  // ---- 首页派生数据 ----
  const unfinishedWatching = watchHistory.filter((i) => (i.progress || 0) > 0 && (i.progress || 0) < 100);
  const latestRowItems = (() => {
    const cwIds = new Set(unfinishedWatching.map((i) => i.id));
    const topIds = new Set([...sourceLatest].sort((a, b) => (b.hits || 0) - (a.hits || 0)).slice(0, 5).map((i) => i.id));
    const rest = sourceLatest.filter((item) => !topIds.has(item.id) && !cwIds.has(item.id));
    return rest.length > 0 ? rest : sourceLatest;
  })();
  const liveAllChannels = enabledLiveSources.flatMap((s) => {
    const chans = liveChannels[s.id];
    if (chans && chans.length > 0) return chans.map((ch) => ({ ...ch, sourceId: s.id, sourceName: s.name }));
    return [{ name: s.name, url: s.m3u, tvgId: "", logo: "", group: "", sourceId: s.id, sourceName: s.name }];
  });
  const liveGroups = ["全部", ...Array.from(new Set(liveAllChannels.map((ch) => (ch.group || "").trim()).filter(Boolean)))];
  const effectiveLiveGroup = liveGroups.includes(liveGroup) ? liveGroup : "全部";
  const liveRowChannels = (effectiveLiveGroup === "全部"
    ? liveAllChannels
    : liveAllChannels.filter((ch) => (ch.group || "").trim() === effectiveLiveGroup)
  ).slice(0, 20);

  const heroItem = recommendOn && doubanItems.length > 0 ? doubanItems[0] : null;

  const renderHome = () => {
    if (videoSources.length === 0) {
      return (
        <View style={styles.emptyWrap}>
          <View style={styles.emptyMark}>
            <Text style={styles.emptyMarkText}>▶</Text>
          </View>
          <Text style={styles.emptyTitle}>{t("emptyTitle")}</Text>
          <Text style={styles.emptyDesc}>{t("emptyDesc")}</Text>
          <Pressable style={styles.primaryBtn} onPress={() => setTab("profile")}>
            <Text style={styles.primaryBtnText}>{t("emptyBtn")}</Text>
          </Pressable>
        </View>
      );
    }
    return (
      <ScrollView style={styles.flex} contentContainerStyle={styles.homeContent}>
        {unfinishedWatching.length > 0 ? (
          <View>
            <SectionTitle title={t("homeContinue")} color={C.blue} />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.rowContent}>
              {unfinishedWatching.map((item) => (
                <PosterCard key={item.id} item={item} showProgress />
              ))}
            </ScrollView>
          </View>
        ) : null}

        {heroItem ? (
          <View>
            <Pressable style={styles.heroCard} accessibilityLabel={heroItem.title}>
              {heroItem.poster ? <Image source={{ uri: heroItem.poster }} style={styles.heroImg} /> : <View style={[styles.heroImg, styles.posterFallback]} />}
              <View style={styles.heroShade}>
                <Text style={styles.heroLabel}>{t("doubanHeroLabel")}</Text>
                <Text style={styles.heroTitle} numberOfLines={1}>
                  {heroItem.title}
                </Text>
              </View>
            </Pressable>
          </View>
        ) : null}

        <View>
          <SectionTitle title={t("cmsLatest")} color={C.purple} />
          {sourceLatestState === "loading" && sourceLatest.length === 0 ? (
            <View style={styles.rowContent}>
              {[0, 1, 2].map((i) => (
                <View key={i} style={[styles.card, styles.skeleton]} />
              ))}
            </View>
          ) : (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.rowContent}>
              {latestRowItems.map((item) => (
                <PosterCard key={item.id} item={item} />
              ))}
            </ScrollView>
          )}
        </View>

        {recommendOn ? (
          <View>
            <SectionTitle title={t("homeDouban")} color={C.amber} />
            {doubanState === "fail" ? (
              <Pressable onPress={() => setDoubanRetryNonce((n) => n + 1)}>
                <Text style={styles.retryText}>{t("loadFailRetry")}</Text>
              </Pressable>
            ) : (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.rowContent}>
                {doubanItems.map((item) => (
                  <PosterCard key={item.id} item={item} />
                ))}
              </ScrollView>
            )}
          </View>
        ) : null}

        {enabledLiveSources.length > 0 ? (
          <View>
            <SectionTitle title={t("liveNow")} color={C.red} />
            {liveGroups.length > 1 ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
                {liveGroups.map((g) => (
                  <Pressable
                    key={g}
                    style={[styles.chip, effectiveLiveGroup === g ? styles.chipActive : null]}
                    onPress={() => setLiveGroup(g)}
                  >
                    <Text style={[styles.chipText, effectiveLiveGroup === g ? styles.chipTextActive : null]}>{g}</Text>
                  </Pressable>
                ))}
              </ScrollView>
            ) : null}
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.rowContent}>
              {liveRowChannels.map((ch, i) => (
                <Pressable key={`${ch.sourceId}-${i}`} style={styles.liveCard} accessibilityLabel={ch.name}>
                  {ch.logo ? (
                    <Image source={{ uri: ch.logo }} style={styles.liveLogo} />
                  ) : (
                    <Text style={styles.liveName} numberOfLines={2}>
                      {ch.name}
                    </Text>
                  )}
                  <View style={styles.liveDotRow}>
                    <View style={styles.liveDot} />
                    <Text style={styles.liveSub} numberOfLines={1}>
                      {ch.name}
                    </Text>
                  </View>
                </Pressable>
              ))}
            </ScrollView>
          </View>
        ) : null}

        <Text style={styles.feedEnd}>{t("feedEnd")}</Text>
      </ScrollView>
    );
  };

  const tabs: Array<{ id: TabId; label: string; icon: string }> = [
    { id: "home", label: t("navHome"), icon: "⌂" },
    { id: "category", label: t("navCategory"), icon: "▦" },
    { id: "watchlist", label: t("navWatchlist"), icon: "♥" },
    { id: "profile", label: t("navProfile"), icon: "◉" },
  ];

  if (disclaimerExited) {
    return (
      <SafeAreaView style={styles.root}>
        <StatusBar barStyle="light-content" />
        <View style={styles.emptyWrap}>
          <Text style={styles.emptyTitle}>{t("exitTitle")}</Text>
          <Text style={styles.emptyDesc}>{t("exitDesc")}</Text>
          <Pressable style={styles.primaryBtn} onPress={() => setDisclaimerExited(false)}>
            <Text style={styles.primaryBtnText}>{t("reEnter")}</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.root}>
      <StatusBar barStyle="light-content" />
      {tab === "home" ? (
        <>
          <View style={styles.header}>
            <Text style={styles.logo}>
              Luna <Text style={{ color: C.blue }}>TV</Text>
            </Text>
            <Pressable style={styles.bellBtn} accessibilityLabel={t("notifications")}>
              <Text style={styles.bellText}>🔔</Text>
            </Pressable>
          </View>
          <Pressable style={styles.searchEntry} accessibilityLabel={t("searchPlaceholder")}>
            <Text style={styles.searchEntryText}>⌕ {t("searchPlaceholder")}</Text>
          </Pressable>
          {renderHome()}
        </>
      ) : (
        <View style={[styles.flex, styles.placeholderWrap]}>
          <Text style={styles.placeholderText}>{tabs.find((x) => x.id === tab)?.label}</Text>
        </View>
      )}

      <View style={styles.tabBar}>
        {tabs.map((x) => (
          <Pressable key={x.id} style={styles.tabItem} onPress={() => setTab(x.id)} accessibilityLabel={x.label}>
            <Text style={[styles.tabIcon, tab === x.id ? styles.tabActive : null]}>{x.icon}</Text>
            <Text style={[styles.tabLabel, tab === x.id ? styles.tabActive : null]}>{x.label}</Text>
          </Pressable>
        ))}
      </View>

      {toast ? (
        <View style={styles.toast}>
          <Text style={styles.toastText}>{toast}</Text>
        </View>
      ) : null}

      <Modal visible={ready && !disclaimerAccepted} transparent animationType="fade">
        <View style={styles.modalShade}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>{t("disclaimerTitle")}</Text>
            <ScrollView style={styles.modalBody}>
              <Text style={styles.modalText}>{t("disclaimerIntro")}</Text>
              <Text style={styles.modalText}>{t("disclaimerB1")}</Text>
              <Text style={styles.modalText}>{t("disclaimerB2")}</Text>
              <Text style={styles.modalText}>{t("disclaimerB3")}</Text>
              <Text style={styles.modalText}>{t("disclaimerB4")}</Text>
            </ScrollView>
            <View style={styles.modalActions}>
              <Pressable onPress={() => setDisclaimerExited(true)}>
                <Text style={styles.modalExit}>{t("exitApp")}</Text>
              </Pressable>
              <Pressable style={styles.primaryBtn} onPress={acceptDisclaimer}>
                <Text style={styles.primaryBtnText}>{t("agreeContinue")}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg },
  flex: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 4,
  },
  logo: { color: C.text, fontSize: 20, fontWeight: "700" },
  bellBtn: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  bellText: { fontSize: 18 },
  searchEntry: {
    marginHorizontal: 16,
    marginVertical: 8,
    backgroundColor: C.surface2,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  searchEntryText: { color: C.muted, fontSize: 14 },
  homeContent: { paddingBottom: 24 },
  sectionHead: { flexDirection: "row", alignItems: "center", paddingHorizontal: 16, marginTop: 18, marginBottom: 10 },
  sectionBar: { width: 3, height: 14, borderRadius: 2, backgroundColor: C.purple, marginRight: 8 },
  sectionTitle: { color: C.text, fontSize: 16, fontWeight: "600" },
  rowContent: { paddingHorizontal: 16, gap: 10, flexDirection: "row" },
  card: { width: 112 },
  posterWrap: { width: 112, height: 168, borderRadius: 10, overflow: "hidden", backgroundColor: C.surface2 },
  poster: { width: "100%", height: "100%" },
  posterFallback: { alignItems: "center", justifyContent: "center", backgroundColor: C.surface2 },
  posterFallbackText: { color: C.purpleBright, fontSize: 24 },
  progressTrack: { position: "absolute", left: 0, right: 0, bottom: 0, height: 3, backgroundColor: "rgba(255,255,255,0.2)" },
  progressFill: { height: 3, backgroundColor: C.purple },
  cardTitle: { color: C.text, fontSize: 13, marginTop: 6 },
  cardSub: { color: C.muted, fontSize: 12, marginTop: 2 },
  skeleton: { height: 168, borderRadius: 10, backgroundColor: C.surface2, opacity: 0.6 },
  heroCard: { marginHorizontal: 16, borderRadius: 14, overflow: "hidden", backgroundColor: C.surface2 },
  heroImg: { width: "100%", aspectRatio: 16 / 9 },
  heroShade: { position: "absolute", left: 0, right: 0, bottom: 0, padding: 12, backgroundColor: "rgba(11,15,42,0.55)" },
  heroLabel: { color: C.blue, fontSize: 12 },
  heroTitle: { color: "#FFFFFF", fontSize: 16, fontWeight: "600", marginTop: 2 },
  retryText: { color: C.muted, fontSize: 13, paddingHorizontal: 16 },
  chipRow: { paddingHorizontal: 16, gap: 8, flexDirection: "row", marginBottom: 10 },
  chip: { backgroundColor: C.surface2, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
  chipActive: { backgroundColor: C.purple },
  chipText: { color: C.text2, fontSize: 13 },
  chipTextActive: { color: "#FFFFFF" },
  liveCard: { width: 112, height: 84, borderRadius: 10, backgroundColor: C.surface2, padding: 8, justifyContent: "space-between" },
  liveLogo: { width: "100%", height: 44, resizeMode: "contain" },
  liveName: { color: C.text, fontSize: 14, fontWeight: "600" },
  liveDotRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  liveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: C.red },
  liveSub: { color: C.muted, fontSize: 11, flex: 1 },
  feedEnd: { color: C.muted, fontSize: 12, textAlign: "center", marginTop: 24 },
  emptyWrap: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 32 },
  emptyMark: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: C.purple,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 16,
  },
  emptyMarkText: { color: "#FFFFFF", fontSize: 28 },
  emptyTitle: { color: C.text, fontSize: 17, fontWeight: "600", textAlign: "center" },
  emptyDesc: { color: C.muted, fontSize: 13, textAlign: "center", marginTop: 8 },
  primaryBtn: { backgroundColor: C.purple, borderRadius: 999, paddingHorizontal: 20, paddingVertical: 12, marginTop: 16, minHeight: 44, justifyContent: "center" },
  primaryBtnText: { color: "#FFFFFF", fontSize: 14, fontWeight: "600" },
  tabBar: {
    flexDirection: "row",
    borderTopWidth: 1,
    borderTopColor: C.border,
    backgroundColor: C.surface,
    paddingBottom: 4,
  },
  tabItem: { flex: 1, alignItems: "center", paddingVertical: 6, minHeight: 44 },
  tabIcon: { color: C.muted, fontSize: 18 },
  tabLabel: { color: C.muted, fontSize: 11, marginTop: 2 },
  tabActive: { color: C.purpleBright },
  placeholderWrap: { alignItems: "center", justifyContent: "center" },
  placeholderText: { color: C.muted, fontSize: 16 },
  toast: {
    position: "absolute",
    left: 24,
    right: 24,
    bottom: 80,
    backgroundColor: "rgba(15,23,42,0.95)",
    borderRadius: 10,
    padding: 12,
    alignItems: "center",
  },
  toastText: { color: C.text, fontSize: 13 },
  modalShade: { flex: 1, backgroundColor: "rgba(0,0,0,0.6)", alignItems: "center", justifyContent: "center", padding: 24 },
  modalCard: { width: "100%", maxHeight: "80%", backgroundColor: C.surface, borderRadius: 16, padding: 20 },
  modalTitle: { color: C.text, fontSize: 17, fontWeight: "700", marginBottom: 12 },
  modalBody: { marginBottom: 8 },
  modalText: { color: C.text2, fontSize: 13, lineHeight: 20, marginBottom: 8 },
  modalActions: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 8 },
  modalExit: { color: C.muted, fontSize: 14, padding: 8 },
});
