// 组件级测试 harness：用 useState 持有全部 AppCtx 字段，setter 回写 state，
// useEffect 按 App.tsx 相同 key/格式 safeSet 落盘，showToast 把文案渲染成 Text
// 供 getByText 断言，requireUnlock 镜像 App 的访问密码验证层。
// 初始值对齐 App useState 默认（adultFilter=true、autoPlay=false、quality=1080P、
// subtitlesOn=true、adFilter=true、豆瓣默认接口/标签、默认广告规则）；
// langSetting 例外取 "zh-CN"——对齐各 suite beforeEach 预置 luna-language=zh-CN
// 后 App 加载完成的状态（App 初值 "system" 经 load 后即 zh-CN）。
// 用法：render(<Harness initial={{...}}>{(ctx) => <RecommendPage ctx={ctx} />}</Harness>)
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import type { AdRule, AppCtx, NetworkProxy, TvboxSub } from "../src/ctx";
import {
  DEFAULT_DOUBAN_ENDPOINT,
  DEFAULT_DOUBAN_MOVIE_TAGS,
  DEFAULT_DOUBAN_TV_TAGS,
  QOS_ZERO,
  hashLockPassword,
  setProxyBases,
  type LiveChannel,
  type LiveSource,
  type QosStats,
  type VideoItem,
  type VideoSource,
} from "../src/data";
import { DEFAULT_FILTER_RULES } from "../src/DataConfig";
import { resolveLang, tr, trf, type LangSetting } from "../src/i18n";
import { Sheet } from "../src/Sheet";
import {
  K_ACCESS_LOCK,
  K_AUTO_SKIP,
  K_DOUBAN_DISPLAY_TYPE,
  K_DOUBAN_ENDPOINT,
  K_DOUBAN_MOVIE_TAGS,
  K_DOUBAN_TV_TAGS,
  K_IMPORTED_ITEMS,
  K_LIVE_FAVORITES,
  K_LIVE_RECENT,
  K_LIVE_SOURCES,
  K_NETWORK_PROXY,
  K_PLAYBACK_SETTINGS,
  K_QOS_ENABLED,
  K_QOS_STATS,
  K_RECENT_SUBTITLE_URLS,
  K_RECOMMEND_SETTINGS,
  K_SUBTITLE_URL,
  K_THEME_MODE,
  K_TVBOX_SUBS,
  K_VIDEO_SOURCES,
  K_WATCH_HISTORY,
  K_WATCHLIST,
  LANG_STORAGE_KEY,
  removeItem,
  safeSet,
} from "../src/storage";
import { getTokens } from "../src/theme";

export function Harness({
  initial = {},
  children,
}: {
  initial?: Partial<AppCtx>;
  children: (ctx: AppCtx) => ReactNode;
}) {
  const [langSetting, setLangSetting] = useState<LangSetting>(initial.langSetting ?? "zh-CN");
  const lang = resolveLang(langSetting);
  const t = useCallback((key: string) => tr(lang, key), [lang]);
  const tf = useCallback((key: string, vars: Record<string, any>) => trf(lang, key, vars), [lang]);

  const [videoSources, setVideoSources] = useState<VideoSource[]>(initial.videoSources ?? []);
  const [liveSources, setLiveSources] = useState<LiveSource[]>(initial.liveSources ?? []);
  const [liveChannels, setLiveChannels] = useState<Record<string, LiveChannel[]>>(initial.liveChannels ?? {});
  const [watchHistory, setWatchHistory] = useState<VideoItem[]>(initial.watchHistory ?? []);
  const [myWatchlist, setMyWatchlist] = useState<string[]>(initial.myWatchlist ?? []);
  const [importedItems, setImportedItems] = useState<any[]>(initial.importedItems ?? []);
  const [searchHistory, setSearchHistory] = useState<{ keyword: string; searchedAt: number }[]>(initial.searchHistory ?? []);
  const [liveFavorites, setLiveFavorites] = useState<any[]>(initial.liveFavorites ?? []);
  const [liveRecent, setLiveRecent] = useState<any[]>(initial.liveRecent ?? []);

  const [autoPlay, setAutoPlay] = useState(initial.autoPlay ?? false);
  const [loopSingle, setLoopSingle] = useState(initial.loopSingle ?? false);
  const [quality, setQuality] = useState(initial.quality ?? "1080P");
  const [speed, setSpeed] = useState(initial.speed ?? 1.0);
  const [subtitlesOn, setSubtitlesOn] = useState(initial.subtitlesOn ?? true);
  const [subtitleUrl, setSubtitleUrl] = useState(initial.subtitleUrl ?? "");
  const [recentSubtitleUrls, setRecentSubtitleUrls] = useState<string[]>(initial.recentSubtitleUrls ?? []);
  const [themeMode, setThemeMode] = useState<"system" | "light" | "dark">(initial.themeMode ?? "system");
  // system 在 harness 里按深色解析（与 ctx-fixture 一致）；light/dark 可控
  const resolvedTheme = themeMode === "light" ? "light" : "dark";
  const theme = getTokens(resolvedTheme);
  const [autoSkip, setAutoSkip] = useState(initial.autoSkip ?? true);

  const [recommendOn, setRecommendOn] = useState(initial.recommendOn ?? true);
  const [adultFilter, setAdultFilter] = useState(initial.adultFilter ?? true);
  const [hideAdultSource, setHideAdultSource] = useState(initial.hideAdultSource ?? false);
  const [adFilter, setAdFilter] = useState(initial.adFilter ?? true);
  const [filterRules, setFilterRules] = useState<AdRule[]>(initial.filterRules ?? DEFAULT_FILTER_RULES);
  const [doubanEndpoint, setDoubanEndpoint] = useState(initial.doubanEndpoint ?? DEFAULT_DOUBAN_ENDPOINT);
  const [doubanDisplayType, setDoubanDisplayType] = useState<"movie" | "tv">(initial.doubanDisplayType ?? "movie");
  const [doubanMovieTags, setDoubanMovieTags] = useState<string[]>(initial.doubanMovieTags ?? DEFAULT_DOUBAN_MOVIE_TAGS);
  const [doubanTvTags, setDoubanTvTags] = useState<string[]>(initial.doubanTvTags ?? DEFAULT_DOUBAN_TV_TAGS);

  const [networkProxy, setNetworkProxy] = useState<NetworkProxy>(initial.networkProxy ?? { general: "", hls: "", auth: false });
  const [lockHash, setLockHash] = useState<string | null>(initial.lockHash ?? null);
  const [qosEnabled, setQosEnabled] = useState(initial.qosEnabled ?? false);
  const [qosStats, setQosStats] = useState<QosStats>(initial.qosStats ?? QOS_ZERO);
  const [tvboxSubs, setTvboxSubs] = useState<TvboxSub[]>(initial.tvboxSubs ?? []);
  const [unreadNotice, setUnreadNotice] = useState(initial.unreadNotice ?? true);

  const [toast, setToast] = useState("");
  const showToast = useCallback((msg: string) => setToast(msg), []);

  // 访问保护校验门（镜像 App requireUnlock + 验证层）：无密码直接执行，
  // 有密码先弹验证层，哈希比对通过才执行暂存动作
  const lockVerifyRef = useRef<(() => void) | null>(null);
  const [lockVerifyOpen, setLockVerifyOpen] = useState(false);
  const [lockVerifyInput, setLockVerifyInput] = useState("");
  const requireUnlock = useCallback(
    (action: () => void) => {
      if (!lockHash) {
        action();
        return;
      }
      lockVerifyRef.current = action;
      setLockVerifyInput("");
      setLockVerifyOpen(true);
    },
    [lockHash],
  );
  const confirmLockVerify = useCallback(() => {
    if (hashLockPassword(lockVerifyInput) !== lockHash) {
      showToast(t("pwdWrong"));
      return;
    }
    setLockVerifyOpen(false);
    const act = lockVerifyRef.current;
    lockVerifyRef.current = null;
    if (act) act();
  }, [lockVerifyInput, lockHash, showToast, t]);

  // ---- 落盘 effects：与 App.tsx 727-841 行相同 key/格式（harness 无 ready 门，挂载即写）----
  useEffect(() => {
    void safeSet(
      K_WATCH_HISTORY,
      JSON.stringify(
        watchHistory.map((it: any) => {
          if (!it || !it.cmsSourceApi) return it;
          const { episodeUrls, episodeNames, ...rest } = it;
          return rest;
        }),
      ),
    );
  }, [watchHistory]);
  useEffect(() => {
    void safeSet(K_WATCHLIST, JSON.stringify(myWatchlist));
  }, [myWatchlist]);
  useEffect(() => {
    void safeSet(K_PLAYBACK_SETTINGS, JSON.stringify({ autoPlay, subtitles: subtitlesOn, quality, loopSingle, speed }));
  }, [autoPlay, subtitlesOn, quality, loopSingle, speed]);
  useEffect(() => {
    void safeSet(K_VIDEO_SOURCES, JSON.stringify(videoSources));
  }, [videoSources]);
  useEffect(() => {
    void safeSet(K_LIVE_SOURCES, JSON.stringify(liveSources));
  }, [liveSources]);
  useEffect(() => {
    void safeSet(LANG_STORAGE_KEY, langSetting);
  }, [langSetting]);
  useEffect(() => {
    void safeSet(K_SUBTITLE_URL, subtitleUrl);
  }, [subtitleUrl]);
  useEffect(() => {
    void safeSet(K_RECENT_SUBTITLE_URLS, JSON.stringify(recentSubtitleUrls));
  }, [recentSubtitleUrls]);
  useEffect(() => {
    void safeSet(K_THEME_MODE, themeMode);
  }, [themeMode]);
  useEffect(() => {
    void safeSet(K_AUTO_SKIP, autoSkip ? "1" : "0");
  }, [autoSkip]);
  useEffect(() => {
    void safeSet(K_DOUBAN_ENDPOINT, doubanEndpoint);
  }, [doubanEndpoint]);
  useEffect(() => {
    void safeSet(K_DOUBAN_DISPLAY_TYPE, doubanDisplayType);
  }, [doubanDisplayType]);
  useEffect(() => {
    void safeSet(K_DOUBAN_MOVIE_TAGS, JSON.stringify(doubanMovieTags));
  }, [doubanMovieTags]);
  useEffect(() => {
    void safeSet(K_DOUBAN_TV_TAGS, JSON.stringify(doubanTvTags));
  }, [doubanTvTags]);
  useEffect(() => {
    void safeSet(
      K_RECOMMEND_SETTINGS,
      JSON.stringify({ doubanHotEnabled: recommendOn, recommendOn, adultFilterEnabled: adultFilter, adultFilter, hideAdultSource, adFilter, adFilterEnabled: adFilter, filterRules, adRules: filterRules }),
    );
  }, [recommendOn, adultFilter, hideAdultSource, adFilter, filterRules]);
  useEffect(() => {
    void safeSet(K_NETWORK_PROXY, JSON.stringify(networkProxy));
  }, [networkProxy]);
  useEffect(() => {
    setProxyBases(networkProxy.general, networkProxy.hls);
  }, [networkProxy]);
  useEffect(() => {
    if (lockHash) void safeSet(K_ACCESS_LOCK, lockHash);
    else void removeItem(K_ACCESS_LOCK);
  }, [lockHash]);
  useEffect(() => {
    void safeSet(K_QOS_ENABLED, qosEnabled ? "1" : "0");
  }, [qosEnabled]);
  useEffect(() => {
    void safeSet(K_QOS_STATS, JSON.stringify(qosStats));
  }, [qosStats]);
  useEffect(() => {
    void safeSet(K_LIVE_FAVORITES, JSON.stringify(liveFavorites));
  }, [liveFavorites]);
  useEffect(() => {
    void safeSet(K_LIVE_RECENT, JSON.stringify(liveRecent));
  }, [liveRecent]);
  useEffect(() => {
    void safeSet(K_IMPORTED_ITEMS, JSON.stringify(importedItems));
  }, [importedItems]);
  useEffect(() => {
    void safeSet(K_TVBOX_SUBS, JSON.stringify(tvboxSubs));
  }, [tvboxSubs]);

  const ctx: AppCtx = {
    lang,
    t,
    tf,
    showToast,
    openNotifications: () => setUnreadNotice(false),
    unreadNotice,
    noticeCount: initial.noticeCount ?? 0,
    videoSources,
    setVideoSources,
    liveSources,
    setLiveSources,
    liveChannels,
    setLiveChannels,
    watchHistory,
    setWatchHistory,
    myWatchlist,
    setMyWatchlist,
    importedItems,
    setImportedItems,
    searchHistory,
    setSearchHistory,
    liveFavorites,
    setLiveFavorites,
    liveRecent,
    setLiveRecent,
    autoPlay,
    setAutoPlay,
    loopSingle,
    setLoopSingle,
    quality,
    setQuality,
    speed,
    setSpeed,
    subtitlesOn,
    setSubtitlesOn,
    subtitleUrl,
    setSubtitleUrl,
    recentSubtitleUrls,
    setRecentSubtitleUrls,
    themeMode,
    setThemeMode,
    resolvedTheme,
    theme,
    autoSkip,
    setAutoSkip,
    recommendOn,
    setRecommendOn,
    adultFilter,
    setAdultFilter,
    hideAdultSource,
    setHideAdultSource,
    adFilter,
    setAdFilter,
    filterRules,
    setFilterRules,
    doubanEndpoint,
    setDoubanEndpoint,
    doubanDisplayType,
    setDoubanDisplayType,
    doubanMovieTags,
    setDoubanMovieTags,
    doubanTvTags,
    setDoubanTvTags,
    networkProxy,
    setNetworkProxy,
    lockHash,
    setLockHash,
    requireUnlock,
    qosEnabled,
    setQosEnabled,
    qosStats,
    setQosStats,
    tvboxSubs,
    setTvboxSubs,
    langSetting,
    setLangSetting,
    openCmsDetail: initial.openCmsDetail ?? (() => {}),
    playItemWithDetail: initial.playItemWithDetail ?? (() => {}),
    playLiveChannel: initial.playLiveChannel ?? (() => {}),
    playLiveSource: initial.playLiveSource ?? (() => {}),
    goHome: initial.goHome ?? (() => {}),
  };

  return (
    <View>
      {children(ctx)}
      {toast ? <Text>{toast}</Text> : null}
      <Sheet visible={lockVerifyOpen} title={t("verifyAccessPwd")} closeLabel={t("close")} onClose={() => setLockVerifyOpen(false)}>
        <TextInput
          value={lockVerifyInput}
          onChangeText={setLockVerifyInput}
          placeholder={t("accessPwd")}
          accessibilityLabel={t("accessPwd")}
          secureTextEntry
        />
        <Pressable accessibilityLabel={t("verifyAndContinue")} onPress={confirmLockVerify}>
          <Text>{t("verifyAndContinue")}</Text>
        </Pressable>
      </Sheet>
    </View>
  );
}
