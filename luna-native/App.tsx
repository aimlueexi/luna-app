// Luna TV 原生 App（批次 1：数据层 + 首页；批次 2：分类 + 搜索；批次 3：详情 + 播放器）
// 逻辑移植自 luna-prototype（源自 Luna TV v171）：导航保持状态切换，存储用
// AsyncStorage，fetch 原生直连。追剧/设置在后续批次。

import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  AppState,
  BackHandler,
  FlatList,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from "react-native";
import { Feather, Ionicons } from "@expo/vector-icons";
import * as SplashScreen from "expo-splash-screen";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import { orientationController } from "./src/orientation";
import { toastLayout } from "./src/landscapeLayout";
import {
  DEFAULT_DOUBAN_ENDPOINT,
  DEFAULT_DOUBAN_MOVIE_TAGS,
  DEFAULT_DOUBAN_TV_TAGS,
  QOS_ZERO,
  TIMEOUT_LIST,
  TIMEOUT_SEARCH,
  canBeDefaultSource,
  type SourceFailure,
  displayTimeLeft,
  enrichCmsVod,
  fetchCmsDetail,
  fetchDouban,
  fetchJsonViaProxy,
  fetchLiveChannels,
  fetchSlotState,
  fetchSourceLatest,
  freshCachedClasses,
  mergeCmsClassesCache,
  sanitizeCmsClasses,
  sanitizeCmsList,
  type CmsClassesCacheEntry,
  formatHistTime,
  getDataSource,
  isDnsFailureMessage,
  isRetryableFetchError,
  isShapeBrokenList,
  isTestSource,
  orderSourcesForData,
  resolveWatchlistItems,
  hashLockPassword,
  mapCmsVod,
  parseQosStats,
  searchCmsByTitle,
  setProxyBases,
  setSourceRoutes,
  type LiveChannel,
  type LiveSource,
  type QosStats,
  type VideoItem,
  hasWatchlistUpdate,
  relatedBySimilarity,
  dedupeHomeSections,
  mergeLatestIncremental,
  backfillItemPosters,
  homeRecommendItems,
  isCurrentSource,
  sourcePickable,
  continueWatchingItems,
  nextSearchHistory,
  categoryDisplayItems,
  categorySwitchDisplay,
  cleanDisplayItems,
  lockDetailMeta,
  DOUBAN_ROW_HEIGHT,
  doubanRowItems,
  watchlistUpdateState,
  checkWatchlistEpisodes,
  searchListCapMs,
  shouldAutoContinueSearch,
  watchlistUpdateCount,
  sanitizeSearchHistory,
  seasonNormalizedTitleKey,
  normalizeIdentityYear,
  WATCHLIST_CHECK_ENTRY_TIMEOUT_MS,
  WATCHLIST_CHECK_TOTAL_TIMEOUT_MS,
  WATCHLIST_CHECK_DETAIL_TIMEOUT_MS,
  WATCHLIST_CHECK_SEARCH_TIMEOUT_MS,
  WATCHLIST_CHECK_SEARCH_MAX_SOURCES,
  normalizeQuality,
  normalizeTitle,
  normalizeUrlKey,
  stripSeasonSuffix,
  restoreAt,
  type RouteInfo,
  type VideoSource,
} from "./src/data";
import { DetailPage } from "./src/Detail";
import { PlayerSkeletonView, type PlaybackBusyAction, type PlaybackFailureAction, type SkeletonFailReason, type SkeletonPhase } from "./src/PlaybackFailure";
import {
  factoryResetHealthState, fallbackSettleDecision, formatPoolExclusionLog, hasViablePending,
  inFlightTimeoutSlowMs, poolFirstWaveCount, poolFirstWaveIndexLimit,
  isPlayCircuitOpen, isWinnerPlayExcluded,
  dispatchForegroundState, mergeHealthLedgers, OBSERVE_LIST_CAP_MS, orderInitialSources,
  partitionPoolAdmission, pickPlayableFallback, planCurrentLeg,
  planDirectOpen, planResolve, parallelVerifyDecision, POOL_NEXT_WAVE_MS, POOL_WORKERS,
  knownPlayHostsFromLedger, playHealthTierForSource, playHostOf, pruneHealthLedger,
  recordPlayFailureHealth, recordPlayOkHealth, recordSearchHardFailHealth,
  recordSearchTimeoutHealth, yearCompatible,
  RESOLVE_KNOWN_SLOW_MS, type HealthEntry, type ResolveFailReason,
  type ResolveMode, type ResolveOrigin,
} from "./src/playbackResolve";
import { AGGREGATE_CHILD_CONCURRENCY, AGGREGATE_PAGE_SIZE, AGGREGATE_RACE_CONCURRENCY, aggregateDedupeKey, aggregateHasMore, childrenOf, takeAggregatePage, type AggregateCursor, type AggregateState } from "./src/categoryAggregate";
import { planSwitchPool } from "./src/switchPool";
import { PlayerPage } from "./src/Player";
import { SourcesSheetBody } from "./src/SourcesSheet";
import { PosterCard, PosterImage } from "./src/PosterCard";
import { findProbeEvidenceHit, invalidateProbeEvidence, isProbeFresh, lookupProbeEvidence, probeCostMs, recordProbeEvidence, useSourceProbes, verifyPlayableUrl, VERIFY_PLAYABLE_TIMEOUT_MS, type ProbeEvidenceTable } from "./src/probe";
import { HubPage } from "./src/Hub";
import {
  AboutPage,
  LanguagePage,
  LockPage,
  NetworkPage,
  PlaybackPage,
  ProfileHome,
  RecommendPage,
  SubpageShell,
  type ProfilePageId,
} from "./src/Profile";
import { LiveSourcePage, TvboxPage, VideoSourcePage } from "./src/Sources";
import { FeedbackPage } from "./src/Feedback";
import { installFeedbackErrorHandlers, logFeedback, logFeedbackThrottled, resetFeedbackState } from "./src/feedbackLog";

// 注意 ES import 提升：下方 import 与上方 import 一并先求值，本段
// 语句在全部 import 求值后才执行，并非「启动第一时间」——其它模块
// 副作用可能先于此发生。故 preventAutoHideAsync 只是模块求值后尽早
// 保持原生 splash 到 JS 品牌门接管（水合 ready 或 3 秒兜底时 hide），
// 不能保证 splash 在此之前不被系统自动隐藏；品牌门与 splash 同底色
// 同图标尺寸（128）使交接无跳变。异常处理器同理为求值后链式包装
// ErrorUtils（记诊断日志不吞异常），import 期异常不在其覆盖内。
installFeedbackErrorHandlers();
try {
  void SplashScreen.preventAutoHideAsync().catch(() => {});
} catch { /* splash 不可用不阻断启动 */ }
import { DEFAULT_FILTER_RULES, DataPage } from "./src/DataConfig";
import { Sheet, backGuardOpen, landscapeBackGuardOpen } from "./src/Sheet";
import { loadLockFail, lockRemainingMs, recordLockFail, resetLockFail } from "./src/lockFail";
import { ThemeContext, darkTokens, getTokens, resolveTheme, useSystemColorScheme, useThemeTokens, type ThemeTokens } from "./src/theme";
import type { AdRule, AppCtx, NetworkProxy, TvboxSub } from "./src/ctx";
import { catLabel, resolveLang, tr, trf, type LangCode, type LangSetting } from "./src/i18n";
import { FailureRow } from "./src/FailureRow";
export { stripSeasonSuffix } from "./src/data";
import {
  DEMO_IDS,
  K_ACCESS_LOCK,
  K_AUTO_SKIP,
  K_CATEGORY_CACHE,
  K_CMS_CLASSES,
  K_DISCLAIMER,
  K_DOUBAN_DISPLAY_TYPE,
  K_DOUBAN_ENDPOINT,
  K_DOUBAN_MOVIE_TAGS,
  K_DOUBAN_TV_TAGS,
  K_GESTURE_HINT_COUNT,
  K_IMPORTED_ITEMS,
  K_LIVE_FAVORITES,
  K_LIVE_RECENT,
  K_LIVE_SOURCES,
  K_LATEST_CACHE,
  K_NETWORK_PROXY,
  K_NETWORK_PROXY_BACKUP,
  K_PLAYBACK_SETTINGS,
  K_QOS_ENABLED,
  K_QOS_STATS,
  K_RECENT_SUBTITLE_URLS,
  K_RECOMMEND_SETTINGS,
  K_SEARCH_HISTORY,
  K_SOURCE_HEALTH,
  K_SOURCE_ROUTES,
  K_SUBTITLE_URL,
  K_THEME_MODE,
  K_TVBOX_SUBS,
  K_VIDEO_SOURCES,
  K_WATCH_HISTORY,
  K_WATCHLIST,
  LANG_STORAGE_KEY,
  getItem,
  loadJsonArrayResult,
  loadPlaybackPrefsResult,
  nextProxyTs,
  parseNetworkProxy,
  readItem,
  serializeNetworkProxy,
  removeItem,
  safeSet,
  sanitizeLiveSources,
  sanitizeVideoSources,
  findHistoryEntryIn,
  mergeWatchHistory,
  sanitizeWatchHistory,
  sanitizeWatchlistIds,
  sanitizeWatchlistEntries,
  slimCategoryCacheTable,
  fitCategoryCacheTable,
  guardCacheWrite,
  hydrationSelfHealDecision,
  persistGuardDecision,
  isRegenerableCacheKey,
  byteLengthUtf8,
  isBlobTooBigError,
  type WatchlistEntry,
  setStorageFailHandler,
} from "./src/storage";

// 品牌色 token 见 src/theme.ts（批次 5：深/浅两套，组件内 const C = theme）

type TabId = "home" | "category" | "watchlist" | "profile";

// CR-20270102 水合失败域人话名（常驻条 detail 显示域而非只显键名；
// 键名进诊断日志）。未映射键回落「设置」。
const HYDRATION_DOMAIN_ZH: Record<string, string> = {
  "luna-video-sources": "视频源",
  "luna-live-sources": "直播源",
  "luna-watch-history": "历史",
  "luna-watchlist": "追剧",
  "luna-search-history": "搜索历史",
  "luna-theme-mode": "主题外观",
  "luna-language": "语言",
  "luna-disclaimer-accepted": "设置",
  "luna-recommend-settings": "推荐设置",
  "luna-douban-endpoint": "豆瓣设置",
  "luna-douban-display-type": "豆瓣设置",
  "luna-douban-movie-tags": "豆瓣设置",
  "luna-douban-tv-tags": "豆瓣设置",
  "luna-playback-settings": "播放设置",
  "luna-subtitle-url": "字幕设置",
  "luna-recent-subtitle-urls": "字幕设置",
  "luna-gesture-hint-count": "设置",
  "luna-auto-skip-segments": "播放设置",
  "luna-network-proxy": "网络代理",
  "luna-network-proxy-backup": "网络代理",
  "luna-source-routes": "视频源",
  "luna-source-health": "视频源",
  "luna-access-lock": "访问保护",
  "luna-qos-enabled": "设置",
  "luna-qos-stats": "设置",
  "luna-live-favorites": "直播",
  "luna-live-recent": "直播",
  "luna-imported-items": "导入内容",
  "luna-tvbox-subs": "TVBox订阅",
  "luna-cms-classes": "分类缓存",
  "luna-category-cache": "分类缓存",
  "luna-latest-cache": "最新缓存",
  "luna-poster-backfill-fail": "海报缓存",
  "luna-notice-read": "通知",
};
const hydrationDomainOf = (key: string): string => HYDRATION_DOMAIN_ZH[key] ?? "设置";
// 常驻条 detail 本地化：域人话名三语（zh-CN 输出与旧口径逐字一致）
const HYDRATION_DOMAIN_TW: Record<string, string> = {
  "视频源": "視頻源", "直播源": "直播源", "历史": "歷史", "追剧": "追劇",
  "搜索历史": "搜尋歷史", "主题外观": "主題外觀", "语言": "語言", "设置": "設定",
  "推荐设置": "推薦設定", "豆瓣设置": "豆瓣設定", "播放设置": "播放設定",
  "字幕设置": "字幕設定", "网络代理": "網路代理", "访问保护": "存取保護",
  "直播": "直播", "导入内容": "匯入內容", "TVBox订阅": "TVBox訂閱",
  "分类缓存": "分類快取", "最新缓存": "最新快取", "海报缓存": "海報快取", "通知": "通知",
};
const HYDRATION_DOMAIN_EN: Record<string, string> = {
  "视频源": "Video sources", "直播源": "Live sources", "历史": "History", "追剧": "Watchlist",
  "搜索历史": "Search history", "主题外观": "Theme", "语言": "Language", "设置": "Settings",
  "推荐设置": "Recommendations", "豆瓣设置": "Douban settings", "播放设置": "Playback settings",
  "字幕设置": "Subtitle settings", "网络代理": "Network proxy", "访问保护": "Access lock",
  "直播": "Live", "导入内容": "Imported content", "TVBox订阅": "TVBox subscriptions",
  "分类缓存": "Category cache", "最新缓存": "Latest cache", "海报缓存": "Poster cache", "通知": "Notifications",
};
const hydrationFailureDetail = (failedKeys: string[], lang: string = "zh-CN"): string => {
  const map = lang === "en" ? HYDRATION_DOMAIN_EN : lang === "zh-TW" ? HYDRATION_DOMAIN_TW : null;
  const domains = [...new Set(failedKeys.map((k) => {
    const zh = hydrationDomainOf(k);
    return map ? map[zh] ?? zh : zh;
  }))];
  if (domains.length === 0) return "";
  if (lang === "en") {
    const shown = domains.slice(0, 3).join(", ");
    return `${shown}${domains.length > 3 ? ` and ${domains.length - 3} more` : ""} failed to load`;
  }
  const shown = domains.slice(0, 3).join("、");
  if (lang === "zh-TW") return `${shown}${domains.length > 3 ? `等${domains.length}項` : ""}載入失敗`;
  return `${shown}${domains.length > 3 ? `等${domains.length}项` : ""}加载失败`;
};

// 源站搜索防抖毫秒数（默认 500）；仅测试可注入改小，避免用例真实等待防抖窗口
let searchDebounceMs = 500;
export const __setSearchDebounceMsForTest = (ms: number) => {
  searchDebounceMs = ms;
};
// 搜索封顶（方案 A，Lu 确认）：12 秒含防抖、从接受查询起算；
// 独立落态定时器保证封顶必落态，不依赖 fetch 响应 abort
let searchDeadlineMs = 12000;
// 豆瓣点卡封顶（四问题批④）：包含候选等待 8→4 秒，独立落态定时器
// 保证封顶必落态，不依赖在途请求响应 abort；迟到结果丢弃
let doubanDeadlineMs = 4000;
let categoryDeadlineMs = 8000;
let detailDeadlineMs = 8000;
export const __setSearchDeadlineMsForTest = (ms: number | null) => { searchDeadlineMs = ms ?? 12000; };
// 单源固定预算（方案 A）：不再按封顶剩余时间切分；有效预算
// effective=min(6000,remain)，effective<4000 不启动进 unchecked，
// list 腿上限 listCap=clamp(effective-1500,3000,4000) 永不切到 400ms 级
const SEARCH_PER_SOURCE_MS = 6000;
const SEARCH_MIN_EFFECTIVE_MS = 4000;
const SEARCH_CONCURRENCY = 6;
// 豆瓣点卡单源预算地板（2026-12-30 DNS 抖动容错）：并发 6，单源
// 总预算 6000、list 腿地板 3500，均不被阶段剩余切分——启动门要求
// 轮窗口剩余 ≥3500 才启动（不足 gateSkipped 进可重试未知/续查集），
// 已启动任务 list 腿恒拿满 3500。轮窗口 6 秒：包含候选 4 秒落态、
// 无包含仅精确迟到至 6 秒，精确命中立即进详情。
const DOUBAN_PER_SOURCE_MS = 6000;
const DOUBAN_LIST_FLOOR_MS = 3500;
const DOUBAN_ROUND_WINDOW_MS = 6000;
// 豆瓣点卡自动重试：证据三值化（success/确定性/可重试未知），含
// 可重试未知（settled DNS/超时/5xx、deadline abort 在途、
// gateSkipped）且无包含候选时，间隔 2 秒整轮重跑、最多重试 3 次；
// 成功空/不支持/确定性不阻断也不单独触发。总封顶 20 秒，下一轮
// 须留完整 6 秒轮窗口（now+间隔+6s≤点卡+20s）才启动。
const DOUBAN_RETRY_INTERVAL_MS = 2000;
const DOUBAN_RETRY_BUDGET_MS = 20000;
// 源证据三值（豆瓣点卡/搜索继续查找共用）：success=成功应答（含空）；
// deterministic=确定性失败/不支持搜索（不续查）；retryable=可重试
// 未知（settled 瞬时失败/deadline 在途/gateSkipped/熔断跳过，续查）。
type SourceEvidence = "success" | "deterministic" | "retryable";
// 分类缓存 meta 代理口径（整改 Low4）：只存哈希不存原始代理 URL
// （含 token，落盘即泄漏面）；空代理存空串。旧存量原始值水合时
// 迁移为哈希并回写落盘（见分类缓存水合），迁移后与当前代理
// 哈希一致即复用缓存（终审 Low 注释对齐实现）；比对只认哈希，
// 原始 URL 本身不参与比对。
// 二轮 Low 哈希加长：双路 32 位 FNV（正序/逆序异种子）拼
// 64 位十六进制，旧短哈希不匹配自然失效重查、不再被接受。
function proxyMetaValue(proxy: string): string {
  const p = (proxy || "").trim();
  if (!p) return "";
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < p.length; i++) {
    h1 ^= p.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= p.charCodeAt(p.length - 1 - i);
    h2 = Math.imul(h2, 0x811c9dc5) >>> 0;
  }
  return `h:${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}
function proxyMetaMatches(stored: string | undefined, current: string): boolean {
  if (stored === undefined) return false;
  return stored === proxyMetaValue(current);
}
export const __setDoubanDeadlineMsForTest = (ms: number | null) => { doubanDeadlineMs = ms ?? 4000; };
export const __setCategoryDeadlineMsForTest = (ms: number | null) => { categoryDeadlineMs = ms ?? 8000; };
export const __setDetailDeadlineMsForTest = (ms: number | null) => { detailDeadlineMs = ms ?? 8000; };
export const __getSearchDeadlineMsForTest = () => searchDeadlineMs;
export const __getDoubanDeadlineMsForTest = () => doubanDeadlineMs;
export const __getCategoryDeadlineMsForTest = () => categoryDeadlineMs;
export const __getDetailDeadlineMsForTest = () => detailDeadlineMs;
// 目标集可播判断（P1）：有分集表时只认目标集地址，目标集缺失即不可播，不得拿第 1 集冒充；
// 无分集表的单片/直播只认 videoUrl，且仅第 1 集可认。
const hasTargetEpisodeUrl = (item: VideoItem | null | undefined, ep: number): boolean => {
  const urls = (item && item.episodeUrls) || [];
  if (urls[ep - 1]) return true;
  return urls.length === 0 && ep === 1 && !!(item && item.videoUrl);
};
const targetEpisodeUrl = (item: VideoItem | null | undefined, ep: number): string => {
  const urls = (item && item.episodeUrls) || [];
  if (urls[ep - 1]) return urls[ep - 1];
  return urls.length === 0 && ep === 1 ? item?.videoUrl || "" : "";
};
// 健康账（CR-20261231 播放账与搜索账分离）：fails/lastFailAt 为
// 搜索账，playFails/playFailAt 为播放账（key 另有 host:<host>），
// 搜索成功只清搜索账不清播放账；旧 JSON 无播放字段缺省兼容
type SourceHealth = HealthEntry;
// 健康账 lastMs 净化（终审 Low-3）：非有限/负数/非数字丢弃，
// 防坏账（NaN/Infinity/负值）毒化健康序比较器与竞速选槽
const sanitizeLastMs = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;
const healthDecayed = (h?: SourceHealth): SourceHealth | undefined => {
  if (!h) return h;
  const now = Date.now();
  const searchStale = !!h.lastFailAt && now - h.lastFailAt > 24 * 3600 * 1000;
  const playStale = !!h.playFailAt && now - h.playFailAt > 24 * 3600 * 1000;
  if (!searchStale && !playStale) return h;
  return {
    ...h,
    ...(searchStale ? { fails: 0, unsupportedSearch: false } : {}),
    ...(playStale ? { playFails: 0 } : {}),
  };
};
// 熔断（B方案）：连续失败>=2 且在冷却期内跳过不发请求；冷却分钟级指数退避
// （2 分钟起、每次翻倍、上限 30 分钟），到期半开探活，成功清零、失败续熔断
const circuitCooldownMs = (fails: number) => Math.min(30 * 60 * 1000, 2 * 60 * 1000 * Math.pow(2, Math.max(0, fails - 2)));
const isCircuitOpen = (h?: SourceHealth): boolean => {
  const d = healthDecayed(h);
  return !!(d && d.fails >= 2 && d.lastFailAt && Date.now() - d.lastFailAt < circuitCooldownMs(d.fails));
};
// 第六批①A 探活证据指纹：源池（启用集 id/api/成人标记）+成人
// 过滤口径，变化后旧证据 lookup 失效不复用
const probePoolKeyOf = (sources: VideoSource[]): string =>
  sources.filter((x) => x.enabled)
    .map((x) => `${x.id}|${x.api}|${x.isAdult ? "adult" : ""}`).sort().join(",");
const probeAdultKeyOf = (adultFilter: boolean, hideAdultSource: boolean): string =>
  `${adultFilter ? "adultFilter" : ""}|${hideAdultSource ? "hideAdult" : ""}`;
// 纯超时判定（第六批②）：自身超时标记/排队超时；外部 abort 不算
const isPureTimeoutError = (e: any): boolean =>
  !!e && (typeof e.__lunaTimeoutMs === "number" || e.name === "QueueTimeoutError");

// 分类签（2026-12-12 Lu 确认）：「全部」+ 当前源站分类表原样，不设固定父签、
// 不做别名/关键词/父子展开；点签只按该分类自身 type_id 查询。
// selectedCategory 取值："全部" 或 "t:<type_id>"（重名分类靠 type_id 区分）。
type CategoryChip = { key: string; label: string };

// 豆瓣标题匹配分级：0 精确（trim 相等）> 1 规范化精确（去空格标点、去季数后缀后相等）
// > 2 规范化包含（如外传/续集类）；-1 不匹配。包含候选只作兜底，不抢精确命中
function dedupeTitleKey(s: string): string {
  return String(s || "").toLowerCase().replace(/[\s·・:：\-—_.,，。!！?？'"“”‘’()（）[\]【】]/g, "");
}
function doubanMatchTier(name: string, title: string): number {
  const n = String(name || "").trim();
  const t = String(title || "").trim();
  if (!n || !t) return -1;
  if (n === t) return 0;
  // tier 恒以原标题判定；双方先剥季数后缀再规范化，使 S02 形态
  // 与无后缀/第X季收录同为 tier1（不改 normalizeTitle 本体防外溢）
  const nn = normalizeTitle(stripSeasonSuffix(n));
  const nt = normalizeTitle(stripSeasonSuffix(t));
  if (!nn || !nt) return -1;
  if (nn === nt) return 1;
  if (nn.includes(nt)) return 2;
  return -1;
}

// 成人分类签：成人过滤开时不展示（源站分类表常含伦理/福利等签）
const ADULT_CLASS_KEYWORDS = ["伦理", "成人", "福利", "三级", "情色", "艳情", "午夜", "18禁", "av", "写真", "美女写真"];
function isAdultClassName(name: string): boolean {
  const n = String(name || "").trim().toLowerCase();
  return ADULT_CLASS_KEYWORDS.some((k) => n.includes(k));
}
function visibleCmsClasses(classes: any[], adultFilter: boolean, hideAdultSource: boolean): any[] {
  if (!adultFilter && !hideAdultSource) return classes;
  return classes.filter((c: any) => !isAdultClassName(String(c?.type_name || "")));
}

function SectionTitle({
  title,
  color,
  t,
  action,
  actionLabel,
}: {
  title: string;
  color?: string;
  t?: (key: string) => string;
  action?: () => void;
  actionLabel?: string;
}) {
  const C = useThemeTokens();
  const styles = useMemo(() => makeStyles(C), [C]);
  return (
    <View style={styles.sectionHead}>
      <View style={[styles.sectionBar, color ? { backgroundColor: color } : null]} />
      <Text style={styles.sectionTitle}>{title}</Text>
      {action && t ? (
        <Pressable onPress={action} accessibilityLabel={actionLabel || t("viewAll")} style={styles.viewAllBtn}>
          <Text style={styles.viewAllText}>{actionLabel || t("viewAll")}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

// 首页骨架 shimmer 扫光：斜切高光条横扫封面（旧静态 opacity 0.6
// 过淡且无动效），根不设低透明；卸载停动画不泄漏
// §A8 shimmer 共享单循环：模块级单一 Animated.Value + 引用计数，
// 首个骨架挂载启动、末个卸载停止；后台暂停、减动效静态无扫光
const shimmerSweep = new Animated.Value(0);
let shimmerRefs = 0;
let shimmerAnim: { start: () => void; stop: () => void } | null = null;
let shimmerAppStateSub: { remove: () => void } | null = null;
let shimmerReduceSub: { remove: () => void } | null = null;
let shimmerReduceMotion: boolean | null = null;
let shimmerForeground = true;
let shimmerTabActive = true;
function setShimmerTabActive(active: boolean) {
  if (shimmerTabActive === active) return;
  shimmerTabActive = active;
  if (active) shimmerStartLoop();
  else shimmerStopLoop();
}
function shimmerStartLoop() {
  if (shimmerAnim || shimmerRefs === 0 || shimmerReduceMotion !== false || !shimmerForeground || !shimmerTabActive) return;
  shimmerAnim = Animated.loop(
    Animated.timing(shimmerSweep, { toValue: 1, duration: 1400, useNativeDriver: true }),
  );
  shimmerAnim.start();
}
function shimmerStopLoop() {
  if (shimmerAnim) { shimmerAnim.stop(); shimmerAnim = null; }
}
function shimmerAcquire() {
  shimmerRefs += 1;
  if (shimmerRefs > 1) { shimmerStartLoop(); return; }
  shimmerForeground = AppState.currentState !== "background" && AppState.currentState !== "inactive";
  shimmerAppStateSub = AppState.addEventListener("change", (state) => {
    shimmerForeground = state === "active";
    if (shimmerForeground) shimmerStartLoop();
    else shimmerStopLoop();
  });
  try {
    shimmerReduceSub = AccessibilityInfo.addEventListener("reduceMotionChanged", (enabled: boolean) => {
      shimmerReduceMotion = !!enabled;
      if (shimmerReduceMotion) shimmerStopLoop();
      else shimmerStartLoop();
    }) as any;
  } catch { /* 监听不可用不阻断 */ }
  // 减动效未确认前不启动 loop（确认 false 才启动）
  Promise.resolve()
    .then(() => AccessibilityInfo.isReduceMotionEnabled())
    .then((enabled) => {
      if (shimmerRefs === 0) return;
      shimmerReduceMotion = !!enabled;
      shimmerStartLoop();
    })
    .catch(() => {
      if (shimmerRefs === 0) return;
      shimmerReduceMotion = false;
      shimmerStartLoop();
    });
}
function shimmerRelease() {
  shimmerRefs = Math.max(0, shimmerRefs - 1);
  if (shimmerRefs > 0) return;
  shimmerStopLoop();
  try { shimmerAppStateSub?.remove(); } catch { /* 忽略 */ }
  try { shimmerReduceSub?.remove(); } catch { /* 忽略 */ }
  shimmerAppStateSub = null;
  shimmerReduceSub = null;
  shimmerReduceMotion = null;
}
function SkeletonShimmer({ clipStyle, styles }: { clipStyle: any; styles: ReturnType<typeof makeStyles> }) {
  useEffect(() => {
    shimmerAcquire();
    return () => shimmerRelease();
  }, []);
  const translateX = shimmerSweep.interpolate({ inputRange: [0, 1], outputRange: [-120, 360] });
  return (
    <View pointerEvents="none" style={clipStyle}>
      <Animated.View style={[styles.skeletonShimmerWrap, { transform: [{ translateX }] }]}>
        <View style={styles.skeletonShimmerBar} />
      </Animated.View>
    </View>
  );
}

// 首页骨架卡与真卡同构（阻断2）：封面 + 标题/副行两灰条在封面下方
// 流内，填充不跳高。最新固定 112 宽、封面 168、总高 208 同真卡
// （168+6+16+2+16，L1）；豆瓣 fluid 宽、封面 aspectRatio 2/3、
// 总高自适应。不可点、无障碍不读
function HomeSkeletonCard({ kind, styles }: { kind: "latest" | "douban"; styles: ReturnType<typeof makeStyles> }) {
  return (
    <View
      testID={`home-skeleton-${kind}`}
      style={kind === "latest" ? styles.homeSkeletonLatest : styles.homeSkeletonDouban}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <View style={kind === "latest" ? styles.homeSkeletonCover : styles.homeSkeletonCoverFluid} />
      <View style={styles.homeSkeletonBarTitle} />
      <View style={styles.homeSkeletonBarSub} />
      <SkeletonShimmer
        clipStyle={kind === "latest" ? styles.homeSkeletonShimmerClip : styles.homeSkeletonShimmerClipFluid}
        styles={styles}
      />
    </View>
  );
}

// 继续观看骨架内构（整改轮3同步第二批真卡）：外高 134=真卡
// （padding12+内构110），内构靠上对齐 continueIn，标题+1 副行
// （第二批删观看时间行）+进度+继续播按钮占位齐全；内构总高
// 110=真卡（标题22+marginBottom4、副行18、轨 marginTop8+高4+
// marginBottom10、钮44），灰条高/margin 与真卡逐项同源，填充不跳高
function ContinueSkeletonCard({ width, styles }: { width: number; styles: ReturnType<typeof makeStyles> }) {
  return (
    <View
      testID="home-skeleton-continue"
      style={[styles.continueSkeleton, { width }]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <View style={styles.continueSkeletonIn}>
        <View style={styles.continueSkeletonTitle} />
        <View style={styles.continueSkeletonSub} />
        <View style={styles.continueSkeletonTrack} />
        <View style={styles.continueSkeletonBtn} />
      </View>
      <SkeletonShimmer clipStyle={styles.continueSkeletonShimmerClip} styles={styles} />
    </View>
  );
}

// §4.4 unchecked 唯一派生（2026-12-30 证据三值化）：续查集=可重试
// 未知源（settled 瞬时失败/deadline 在途 pending/gateSkipped）+
// skipped（熔断跳过）按 api 归一去重；success（含成功空）与
// deterministic（404/形状/不支持搜索）不进续查集。srcStates 带
// evidence 时以证据为准；无 evidence 时按 taskStates 派生
// （pending/gateSkipped=未知，settled=已查）。
export function deriveUnchecked(
  ordered: VideoSource[],
  srcStates: Array<{ anySettled?: boolean; taskStates?: string[]; evidence?: SourceEvidence }>,
  skipped: VideoSource[],
): { unchecked: number; uncheckedSources: VideoSource[] } {
  const seen = new Set<string>();
  const uncheckedSources: VideoSource[] = [];
  const push = (src: VideoSource) => {
    const k = normalizeUrlKey(src.api);
    if (seen.has(k)) return;
    seen.add(k);
    uncheckedSources.push(src);
  };
  ordered.forEach((src, i) => {
    const st = srcStates[i];
    if (st?.evidence) {
      if (st.evidence === "retryable") push(src);
      return;
    }
    const states = st?.taskStates || [];
    if (states.some((x) => x === "pending" || x === "gateSkipped")) push(src);
    else if (!st?.anySettled && !states.includes("settled")) push(src);
  });
  (skipped || []).forEach(push);
  return { unchecked: uncheckedSources.length, uncheckedSources };
}

// §A5 源池五态唯一派生（首页/分类/搜索共用）
export function sourcePoolState(
  sources: VideoSource[] | null | undefined,
  adultFilter: boolean,
  hideAdultSource: boolean,
): "unknown" | "none" | "all-disabled" | "all-filtered" | "usable" {
  if (!sources) return "unknown";
  if (sources.length === 0) return "none";
  const enabled = sources.filter((x) => !!x.enabled);
  if (enabled.length === 0) return "all-disabled";
  const usable = enabled.filter((x) => !((adultFilter || hideAdultSource) && x.isAdult));
  if (usable.length === 0) return "all-filtered";
  return "usable";
}

// M1 探活 hit 复用核验（详情换源/播放器手动选源/骨架选源共用）：
// 标题剥季数匹配 + 年份兼容 + 集数证据达目标集，无证据不复用
export function probeHitOk(cur: { title: string; year?: any; episodes?: number }, hit: any, targetEp?: number): boolean {
  if (!hit?.title || !cur?.title) return false;
  if (normalizeTitle(stripSeasonSuffix(String(hit.title))) !== normalizeTitle(stripSeasonSuffix(cur.title))) return false;
  if (!yearCompatible(cur.year, hit.year)) return false;
  // 集数核验只核目标集可播（详情换源无目标集时核至少 1 集证据），
  // 不要求候选总集数 >= 当前源总集数（少集源手动换源合法）
  const needEps = Math.max(1, targetEp || 1);
  // M新4 目标集空位不复用：集表在场时目标集地址须为非空白串，
  // 空串/纯空白/缺位哪怕集数计数达标也不复用（复用会把空位集
  // 当可播切过去）；无集表时才以集数计数为证据
  if (Array.isArray(hit.episodeUrls) && hit.episodeUrls.length > 0) {
    const target = hit.episodeUrls[needEps - 1];
    return typeof target === "string" && target.trim().length > 0;
  }
  const eps = typeof hit.episodes === "number" ? hit.episodes : 0;
  return eps >= needEps;
}

// 时钟：单一 setTimeout 落定，stop 真清理（M7 删双保险轮询）
function armClock(ms: number, cb: () => void): { stop: () => void } {
  let done = false;
  const timer: any = setTimeout(() => {
    if (done) return;
    done = true;
    cb();
  }, ms);
  return { stop: () => { done = true; clearTimeout(timer); } };
}

function AppContent() {
  // 全局锁竖兜底：app.json orientation=default 放行横屏后，非播放页（首页等）仍锁竖；
  // 仅播放器全屏钮手动切横屏，退出/卸载恢复 PORTRAIT_UP。失败记诊断日志不崩溃。
  useEffect(() => {
    orientationController.request(false, { retryOnce: true, source: "app-start" });
  }, []);
  // 继续观看分页大卡宽：约 85% 屏宽，下一张露边提示可横滑（组件内计算，旋转/分屏时随窗口变化）
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const continueCardWidth = Math.round(windowWidth * 0.85);
  const [tab, setTab] = useState<TabId>("home");
  const [hubTab, setHubTab] = useState<"watchlist" | "continue" | "history">("watchlist");
  const [langSetting, setLangSetting] = useState<LangSetting>("zh-CN"); // 水合落定前中文兜底，落定后按存量（含 system）切换
  const lang: LangCode = resolveLang(langSetting);
  const t = useCallback((key: string) => tr(lang, key), [lang]);
  const tf = useCallback((key: string, vars: Record<string, any>) => trf(lang, key, vars), [lang]);

  // §A1 水合三态：unknown（未落定）/partial（有键失败）/ready；
  // ready 派生兼容既有 effect 门控，落盘仍走 failed 键守卫
  const [phase, setPhase] = useState<"unknown" | "partial" | "ready">("unknown");
  // ready = 全部键落定（partial 或 ready）才 true，保持原 ready
  // 门控语义；phase 可因单键失败先 partial（失败行/只读壳/导出
  // 解禁不等大键），但 sections 应用与 ready 仍等全部落定。
  const [ready, setReady] = useState(false);
  const [keyStates, setKeyStates] = useState<Record<string, "pending" | "ok" | "failed">>({});
  // 常驻条关闭仅本会话隐藏（不持久化）：重开 App 同键仍失败再出现。
  // M3 关闭只隐藏「当前失败集合」快照（签名）：关闭后新键失败或
  // 重试落定仍失败（landEntry 清除签名）条重新出现，不永久失明
  const [hydrationBarDismissedFor, setHydrationBarDismissedFor] = useState<string | null>(null);
  const [hydrationBusy, setHydrationBusy] = useState(false);
  // Low2 重试在途键：重试期 keyStates 仍 failed（失败域保留），另记
  // 在途集合并入导出 pendingKeys，防「重试中」误读为无在途
  const [retryPendingKeys, setRetryPendingKeys] = useState<string[]>([]);
  const hydrationRetryRef = useRef<(() => void) | null>(null);
  // 前台恢复补锁；phase 变化重注册（骨架 shimmer 监听之后）
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") orientationController.reassert("app-foreground");
      // B3-12 前台恢复续播经同一监听分发给播放器（不另注册监听）
      dispatchForegroundState(state);
    });
    return () => { try { sub.remove(); } catch { /* 忽略 */ } };
  }, [phase]);
  // 品牌启动门：水合未完成恒深底品牌屏，ready 或 3 秒兜底放行；
  // 兜底放行后 ready 仍为 false，首页/分类/搜索禁无源/无内容结论
  const [bootGateTimedOut, setBootGateTimedOut] = useState(false);
  useEffect(() => {
    const clock = armClock(3000, () => setBootGateTimedOut(true));
    return () => clock.stop();
  }, []);
  useEffect(() => {
    if (!ready && !bootGateTimedOut) return;
    // S8 hide 有界重试：两信号已齐时失败若只吞掉即永久压屏，
    // 失败后退避重试至多 3 次（共 4 次尝试），成功即停；
    // effect 清理（信号翻转/卸载）取消未发出的重试
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const attemptHide = (attempt: number) => {
      const scheduleRetry = () => {
        if (cancelled || attempt >= 3) return;
        retryTimer = setTimeout(() => attemptHide(attempt + 1), 300 * (attempt + 1));
      };
      try {
        void SplashScreen.hideAsync().catch(scheduleRetry);
      } catch { scheduleRetry(); }
    };
    attemptHide(0);
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [ready, bootGateTimedOut]);
  // S6 继续区骨架先行决策（Lu 2026-12-26）：骨架期先单独读本地
  // 继续观看记录决定继续区占位，不等其余水合键落定。有未看完
  // 记录才占位（区头+骨架卡，落定真卡替换不跳版）；无记录/空/
  // 全部看完/坏 JSON/非数组（现口径回空 ok）不占位不显区头；
  // 读失败不占骨架，水合落定后走现口径 FailureRow。本探针只读
  // 不写、不改水合落盘守卫；判定口径与 applySections 历史净化
  // 一致（sanitize + DEMO 过滤 + progress<100）。
  const [continueProbe, setContinueProbe] = useState<"pending" | "has" | "none" | "failed">("pending");
  useEffect(() => {
    let cancelled = false;
    loadJsonArrayResult(K_WATCH_HISTORY)
      .then(({ value, ok }) => {
        if (cancelled) return;
        if (!ok) {
          setContinueProbe("failed");
          return;
        }
        const cleaned = sanitizeWatchHistory(Array.isArray(value) ? value : [])
          .filter((it: any) => !DEMO_IDS.has(it.id) || typeof it.watchedAt === "number");
        setContinueProbe(cleaned.some((it) => (it.progress || 0) < 100) ? "has" : "none");
      })
      .catch(() => {
        if (!cancelled) setContinueProbe("failed");
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const [disclaimerAccepted, setDisclaimerAccepted] = useState(true);
  const [disclaimerExited, setDisclaimerExited] = useState(false);
  const [videoSources, setVideoSources] = useState<VideoSource[]>([]);
  const [liveSources, setLiveSources] = useState<LiveSource[]>([]);
  const [watchHistory, setWatchHistory] = useState<VideoItem[]>([]);
  const [, setWatchlist] = useState<VideoItem[]>([]);
  // 追剧 id 列表（原型格式：luna-watchlist 存 id 字符串数组）
  const [myWatchlist, setMyWatchlist] = useState<string[]>([]);
  // 追剧条目对象（加入快照/原源/上次查集状态），与 id 列表同步落盘
  const [watchlistEntries, setWatchlistEntries] = useState<WatchlistEntry[]>([]);
  const [watchlistChecking, setWatchlistChecking] = useState(false);
  const watchlistCheckRef = useRef<((force?: boolean) => void) | null>(null);
  const [watchlistStates, setWatchlistStates] = useState<Record<string, { hasUpdate: boolean; currentEpisodes: number }>>({});
  // 播放偏好（key: luna-playback-settings / luna-subtitle-url / luna-gesture-hint-count）
  const [autoPlay, setAutoPlay] = useState(false);
  const [loopSingle, setLoopSingle] = useState(false);
  const [quality, setQuality] = useState("1080P");
  const [speed, setSpeed] = useState(1.0);
  const [aspect, setAspect] = useState<"fit" | "fill">("fit");
  const [subtitlesOn, setSubtitlesOn] = useState(true);
  const [subtitleUrl, setSubtitleUrl] = useState("");
  const [, setGestureHintCount] = useState(0);
  // 详情/播放器层状态
  const [activeDetailItem, setActiveDetailItem] = useState<VideoItem | null>(null);
  const [detailLoadingId, setDetailLoadingId] = useState<string | null>(null);
  const [detailFailedId, setDetailFailedId] = useState<string | null>(null);
  const [activePlayerItem, setActivePlayerItem] = useState<VideoItem | null>(null);
  // 每次 launchPlayer 递增（整改 M5 同类）：骨架重试赢家与当前播放
  // 同源同地址时 streamUrl/playIdentity 不变，Player 靠此 tick
  // 强制 replace 重播并清错误态，否则重试成功却停在错误层
  const [playerLaunchTick, setPlayerLaunchTick] = useState(0);
  // 第六批①E：resolver 取址开始/attempt 透传 Player 首帧日志
  const [playerResolveMeta, setPlayerResolveMeta] = useState<{ startedAt: number; attemptId: number } | null>(null);
  // 豆瓣卡点按匹配中指示 + 防重复点按；回落搜索时复用已查结果（每源 wd 只请求一次）
  const [doubanOpening, setDoubanOpening] = useState(false);
  const [doubanOpeningId, setDoubanOpeningId] = useState("");
  const doubanOpeningRef = useRef(false);
  const doubanOpeningKeyRef = useRef("");
  const doubanMatchCtrlRef = useRef<AbortController | null>(null);
  // 豆瓣匹配封顶/迟到窗口定时器清理登记（L2）：定时器句柄在匹配
  // 闭包内且迟到窗口会换新句柄，作废时经此登记真 clearTimeout，
  // 不存活到自然触发再落态
  const doubanMatchTimerCleanupRef = useRef<(() => void) | null>(null);
  // 已完成轮次健康账刷账登记（整改 Low10）：整轮落定进重试等待时
  // 登记该轮 finalizeHealth，等待期导航作废前先刷账，不丢已完成
  // 轮次证据；终局轮自行落账（幂等），刷账重复调用无副作用。
  // 二轮 M3+终审 Low：登记带代次——只在终局落账时清登记，新轮
  // 启动不清（重试轮在途作废仍刷上一已完成轮次，不丢证据）；
  // 旧轮刷账不得在终局后重复记账，作废只刷当前代次登记
  const doubanHealthFlushRef = useRef<{ gen: number; flush: () => void } | null>(null);
  // 豆瓣匹配代次：用户其他导航（开详情/开搜索/切 tab）递增作废，迟到结果不得抢页面；
  // 作废真 abort 在途请求（退步5）并清封顶/迟到定时器，不只靠代次丢弃
  const doubanMatchGen = useRef(0);
  const invalidateDoubanMatch = useCallback(() => {
    // Low10：作废前先落已完成轮次账（代次递增后 finalizeHealth
    // 的 isCurrent 守卫会拒落）；在途未完成轮本身不落账，登记
    // 指向上一已完成轮次时刷该轮（终审 Low）
    if (doubanHealthFlushRef.current?.gen === doubanMatchGen.current) {
      doubanHealthFlushRef.current.flush();
    }
    doubanHealthFlushRef.current = null;
    doubanMatchGen.current += 1;
    doubanMatchTimerCleanupRef.current?.();
    doubanMatchTimerCleanupRef.current = null;
    doubanMatchCtrlRef.current?.abort();
    doubanMatchCtrlRef.current = null;
    doubanOpeningRef.current = false;
    doubanOpeningKeyRef.current = "";
    setDoubanOpening(false);
    setDoubanOpeningId("");
  }, []);
  // S5 匹配中卸载 App：真 abort 在途匹配请求并清封顶/迟到定时器，
  // 不存活到封顶自然触发（代次作废与导航作废同一清理口径）
  useEffect(() => () => { invalidateDoubanMatch(); }, [invalidateDoubanMatch]);
  // 播放/换源代次：异步取详情/搜目标源期间用户导航（切 tab/开搜索/开新详情/关播放器）
  // 即作废，迟到结果不得抢页面；换源/取播放地址期间显 loading 防重复点按误判无反应
  const sourceSwitchGenRef = useRef(0);
  const sourceSwitchControllersRef = useRef<Set<AbortController>>(new Set());
  const [sourceSwitching, setSourceSwitching] = useState(false);
  // 播放器骨架：播放意图点按后立即展示，不等取址完成；loading/failed 两态
  // origin 区分返回目标（包A L1）：player=健康播放器手动换源，返回回旧播放器
  // 继续播；player-failed=错误层/自动切源，返回退出播放链不回落失败旧播放器；
  // browse 返回回详情/首页
  const [playerSkeleton, setPlayerSkeleton] = useState<{
    item: VideoItem; ep: number; resumeSeconds: number;
    status: "loading" | "failed"; origin: "browse" | "player" | "player-failed";
    phase: SkeletonPhase; startedAt: number;
    attemptId: number; busyAction: PlaybackBusyAction; failReason?: SkeletonFailReason;
  } | null>(null);
  const [skeletonSourcesOpen, setSkeletonSourcesOpen] = useState(false);
  const resolveAttemptRef = useRef(0);
  const resolveBusyAttemptRef = useRef(0);
  // resolver 定时器登记表（整改4 Low-1）：对冲/池截止/重试延长等定时器
  // 按代次登记在此，作废/新轮顶替/关骨架/关播放器/卸载统一 clearTimeout。
  // 原 timers[] 是 resolvePlayback 闭包局部，invalidate 够不着、settle
  // 代次过期早退又跳过清理，定时器存活到自然触发（teardown 后回调）。
  const resolverTimersRef = useRef<Map<number, Set<ReturnType<typeof setTimeout>>>>(new Map());
  const registerResolverTimer = useCallback((gen: number, handle: ReturnType<typeof setTimeout>) => {
    let handles = resolverTimersRef.current.get(gen);
    if (!handles) {
      handles = new Set();
      resolverTimersRef.current.set(gen, handles);
    }
    handles.add(handle);
  }, []);
  const unregisterResolverTimer = useCallback((gen: number, handle: ReturnType<typeof setTimeout>) => {
    const handles = resolverTimersRef.current.get(gen);
    if (!handles) return;
    handles.delete(handle);
    if (handles.size === 0) resolverTimersRef.current.delete(gen);
  }, []);
  // 传 gen 只清该轮（settle/过期早退用，不误清新轮）；不传清全部在途轮
  // （作废/新轮开始前/卸载用，此时登记的只可能是旧轮）
  const clearResolverTimers = useCallback((gen?: number) => {
    if (gen !== undefined) {
      resolverTimersRef.current.get(gen)?.forEach(clearTimeout);
      resolverTimersRef.current.delete(gen);
      return;
    }
    resolverTimersRef.current.forEach((handles) => handles.forEach(clearTimeout));
    resolverTimersRef.current.clear();
  }, []);
  // 作废全部在途换源请求：导航/关播放器/关骨架统一走此入口，迟到结果不抢页面
  const abortSourceSwitchControllers = useCallback(() => {
    sourceSwitchControllersRef.current.forEach((c) => {
      try {
        c.abort();
      } catch {}
    });
    sourceSwitchControllersRef.current.clear();
  }, []);
  // 卸载作废在途 resolver：同步递增代次（排队 attempt 取槽后
  // isCurrent 已为 false，不再登记 hedge/扇出）+ abort 全部控制器
  // （含排队等槽的 attempt，其 hedge 尚未登记、clear 清不到），
  // 再清已登记定时器，不在 teardown 后触发回调
  useEffect(() => () => {
    sourceSwitchGenRef.current += 1;
    abortSourceSwitchControllers();
    clearResolverTimers();
  }, [abortSourceSwitchControllers, clearResolverTimers]);
  const invalidateSourceSwitch = useCallback(() => {
    sourceSwitchGenRef.current += 1;
    abortSourceSwitchControllers();
    clearResolverTimers();
    setSourceSwitching(false);
    // 导航/关播放器作废在途取址并清骨架，迟到结果不抢页面
    setPlayerSkeleton(null);
  }, [abortSourceSwitchControllers, clearResolverTimers]);
  // 关骨架并作废在途取址：loading/failed 态返回、硬件返回都走这里；
  // origin=player-failed 时连旧播放器一并关（与 Player 错误层返回同语义）
  const closeSkeleton = useCallback(() => {
    const fromPlayer = playerSkeleton?.origin === "player-failed";
    const backToPlayer = playerSkeleton?.origin === "player";
    setSkeletonSourcesOpen(false);
    setPlayerSkeleton(null);
    invalidateSourceSwitch();
    if (fromPlayer) setActivePlayerItem(null);
    // 骨架全屏钮切的横屏：不回播放器时恢复竖屏，不残留到首页/详情
    if (!backToPlayer && orientationController.getSnapshot().desired) {
      orientationController.request(false, { retryOnce: true, source: "skeleton-close" });
    }
  }, [invalidateSourceSwitch, playerSkeleton]);
  // 新换源/取址操作统一入口（包A L3）：递增代次并 abort 上一轮全部在途，
  // 所有路径（详情/播放器换源、骨架取址、切换最快源）共用，不留僵尸请求
  const beginSourceSwitch = useCallback(() => {
    // 新轮开始前清旧轮定时器（此刻登记的只可能是旧轮，新轮随后登记不受影响）
    clearResolverTimers();
    sourceSwitchGenRef.current += 1;
    abortSourceSwitchControllers();
    return sourceSwitchGenRef.current;
  }, [abortSourceSwitchControllers, clearResolverTimers]);
  // 回落搜索复用结果带时间戳+源池指纹，过期/源池变化丢弃重查
  const hydrationFailedKeysRef = useRef<Set<string>>(new Set());
  // CR-20270102 渐进落定：任一键失败即 partial（ready 放行），但
  // 仍在途的大键默认值不得落盘覆盖存量——pending 键 persistGuard
  // 一律拦截，落定后移除（失败键再走下方 failed 守卫口径）。
  const hydrationPendingKeysRef = useRef<Set<string>>(new Set());
  // 显式修改标记（第三轮审查）：读失败键只有用户显式操作（ctx setter/
  // 明确的用户动作/恢复出厂）才解除守卫；自动变化（进度、海报补图、
  // 直播频道状态、QoS 统计、健康/路由/缓存写入等）值再变也不得解除，
  // 否则默认值+自动小改会覆盖读失败的已存数据。
  const hydrationExplicitKeysRef = useRef<Set<string>>(new Set());
  const markPersistExplicit = useCallback((...keys: string[]) => {
    keys.forEach((k) => hydrationExplicitKeysRef.current.add(k));
  }, []);
  const persistGuard = useCallback((key: string, rawValue?: string): boolean => {
    // 第六批⑤：纯决策 persistGuardDecision——pending 恒拦；
    // 可再生缓存键 failed 时字节守卫过放行破死锁（无 raw 无法
    // 证明字节守卫、按不过拦）；用户数据键口径一字不动，
    // watchlist/search-history explicit 也不放行。
    const failed = hydrationFailedKeysRef.current.has(key);
    const explicit = hydrationExplicitKeysRef.current.has(key);
    const bytesOk = rawValue !== undefined
      ? guardCacheWrite(key, rawValue).ok
      : !isRegenerableCacheKey(key);
    const allowed = persistGuardDecision({
      key,
      pending: hydrationPendingKeysRef.current.has(key),
      failed, explicit, bytesOk,
    });
    if (allowed && failed && explicit && !isRegenerableCacheKey(key)) {
      hydrationFailedKeysRef.current.delete(key);
      hydrationExplicitKeysRef.current.delete(key);
    }
    return allowed;
  }, []);
  const guardedSafeSet = useCallback((key: string, rawValue: string) => {
    if (persistGuard(key, rawValue)) void safeSet(key, rawValue);
  }, [persistGuard]);
  // ctx setter 包装：经共享上下文的修改视为用户显式操作并解除对应键守卫；
  // App 内部自动 setX 不走包装，继续受守卫拦截
  const explicitSetter = useCallback(<T,>(key: string, setter: Dispatch<SetStateAction<T>>) =>
    (v: SetStateAction<T>) => { markPersistExplicit(key); setter(v); },
  [markPersistExplicit]);
  // 源健康记忆（落盘持久化）：失败>=2 熔断跳过（冷却+半开探活）、成功清零；
  // 明确不支持搜索恒跳过。落盘防抖合并，避免每请求全量写 AsyncStorage
  const sourceHealthRef = useRef(new Map<string, SourceHealth>());
  const healthPersistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const persistHealth = useCallback(() => {
    if (healthPersistTimerRef.current) clearTimeout(healthPersistTimerRef.current);
    healthPersistTimerRef.current = setTimeout(() => {
      healthPersistTimerRef.current = null;
      // 健康账衰减/有界（整改 M3）：落盘前 prune 24h 旧账+host 封顶
      sourceHealthRef.current = new Map(Object.entries(
        pruneHealthLedger(Object.fromEntries(sourceHealthRef.current), Date.now()),
      ));
      guardedSafeSet(K_SOURCE_HEALTH, JSON.stringify(Object.fromEntries(sourceHealthRef.current)));
    }, 500);
  }, [guardedSafeSet]);
  useEffect(() => () => {
    if (healthPersistTimerRef.current) {
      clearTimeout(healthPersistTimerRef.current);
      guardedSafeSet(K_SOURCE_HEALTH, JSON.stringify(Object.fromEntries(sourceHealthRef.current)));
    }
  }, [guardedSafeSet]);
  // searchOk=true 仅搜索接口实证成功（搜索页/豆瓣查源/换源池
  // 搜索/手动选源搜索腿）才清 unsupportedSearch 标；首页/分类/
  // 详情列片成功不证明支持搜索，清标会让不支持源被发 wd 请求
  // （整改轮2 mainline ④）。fails/lastMs/lastOkAt 照常清/记。
  const recordHealthOk = useCallback((api: string, ms: number, searchOk = false) => {
    const h = sourceHealthRef.current.get(api);
    // lastMs 指数平滑（新样本权重 0.3）：单次快响应不抹掉慢源历史，
    // 健康序不被偶然样本翻转；持续变快/变慢仍逐步修正排序
    const prevMs = sanitizeLastMs(h?.lastMs);
    const sample = sanitizeLastMs(ms);
    const lastMs = sample !== undefined && sample > 0
      ? (prevMs !== undefined && prevMs > 0 ? Math.round(prevMs * 0.7 + sample * 0.3) : sample)
      : prevMs;
    sourceHealthRef.current.set(api, {
      ...h, fails: 0, timeoutStreak: 0, lastMs, lastOkAt: Date.now(),
      ...(searchOk ? { unsupportedSearch: false } : {}),
    });
    persistHealth();
  }, [persistHealth]);
  // 代理/网络层失败不计熔断：连接失败、代理 502/503/504、排队超时多为
  // 公开代理或本机网络抖动，批量误杀会清空源池；源自身 HTTP 4xx/非 JSON 才计
  const isProxyNetworkError = useCallback((e: any): boolean => {
    if (!e) return false;
    if (e.name === "QueueTimeoutError") return true;
    const msg = String(e.message || e);
    if (/network|failed to fetch|connection|econn|enotfound|etimedout/i.test(msg)) return true;
    // DNS 解析失败与 data.ts isRetryableFetchError 共用
    // isDnsFailureMessage（审查 M2/终审 Low 合并）：本机 DNS
    // 抖动不计源熔断
    if (isDnsFailureMessage(msg)) return true;
    const m = msg.match(/HTTP\s*(\d+)/);
    return !!m && [502, 503, 504].includes(Number(m[1]));
  }, []);
  const recordHealthFail = useCallback((api: string, unsupported = false) => {
    // 第六批②：硬失败走 recordSearchHardFailHealth 单一账本
    const h = healthDecayed(sourceHealthRef.current.get(api));
    const next = recordSearchHardFailHealth(
      h ? { [api]: h } : {}, api, { now: Date.now(), unsupported },
    );
    sourceHealthRef.current.set(api, next[api]);
    persistHealth();
  }, [persistHealth]);
  // 超时降健康序（方案 A）：整轮无成功时不批量记失败账防代理故障
  // 误杀，但超时源 lastMs 抬到本次有效预算，下一轮排到快源后面；
  // 代理整体故障时所有源同等降序、相对顺序不变。不改持久化结构，
  // 复用 lastMs 字段，不动 fails/lastFailAt（不触发熔断/衰减）。
  const recordHealthSlow = useCallback((api: string, ms: number) => {
    // 第六批②：纯超时记 slow+timeoutStreak 不记 fails 不熔断
    // （recordSearchTimeoutHealth 单一账本）；lastMs 抬至预算
    // 沉底，接口成功清 streak 回主档。
    const sample = sanitizeLastMs(ms);
    if (sample === undefined) return;
    const ledger = Object.fromEntries(sourceHealthRef.current);
    const next = recordSearchTimeoutHealth(ledger, api, sample, Date.now());
    sourceHealthRef.current = new Map(Object.entries(next));
    persistHealth();
  }, [persistHealth]);
  // 会话已试标记集合（整改 H3 后不再作排除依据，排除只认 >=2
  // 熔断账；保留供半开清账/恢复出厂清理兼容）
  const sessionFailedApisRef = useRef(new Set<string>());
  const sessionFailedHostsRef = useRef(new Set<string>());
  // B3-01 已知播放 host（api->host）：播放失败/成功实证学习，
  // 候选池按 host 账硬排除换壳同 host 源
  const knownPlayHostsRef = useRef<Record<string, string>>({});
  // 第六批①A 探活证据表（只存内存）：探活 settled 同步入表，
  // 播放 error 落账失效；同步签名防池/口径变化后旧探活被
  // 以新指纹重记冒充新鲜证据
  const probeEvidenceRef = useRef<ProbeEvidenceTable>({});
  const probeEvidenceSyncedRef = useRef<Map<string, string>>(new Map());
  const learnPlayHost = useCallback((api: string | undefined, playUrl: string) => {
    const host = playHostOf(playUrl);
    if (!api || !host) return;
    knownPlayHostsRef.current = { ...knownPlayHostsRef.current, [api]: host };
    // 整改 M2：映射写进健康账 playHost 随账持久化，重启恢复；
    // 恢复出厂随账+内存映射一并清空（handleFactoryReset）
    const prev = sourceHealthRef.current.get(api);
    if (prev?.playHost !== host) {
      sourceHealthRef.current.set(api, { ...prev, fails: prev?.fails || 0, playHost: host });
      persistHealth();
    }
  }, [persistHealth]);
  const recordPlayFailure = useCallback((info: {
    api?: string; playUrl: string; errorKind: string;
    attemptId?: string; scope?: "episode" | "source";
  }) => {
    // 整改 H3/H6：episode 单集不连带整源；unknown 类不落账；
    // 同 attempt 双报账本去重；单次失败不再入会话排除集（排除
    // 只认 >=2 熔断账，会话集仅保留作已试标记兼容清账路径）
    if (info.scope === "episode" || info.errorKind === "episode") return;
    if (!["extractor", "http", "unplayable"].includes(info.errorKind)) return;
    learnPlayHost(info.api, info.playUrl);
    // 第六批①A：播放 error 落账即失效该源该片探活证据
    if (info.api) {
      probeEvidenceRef.current = invalidateProbeEvidence(probeEvidenceRef.current, { api: info.api });
    }
    const ledger = Object.fromEntries(sourceHealthRef.current);
    const next = recordPlayFailureHealth(ledger, { ...info, now: Date.now() });
    if (next === ledger) return;
    sourceHealthRef.current = new Map(Object.entries(next));
    const host = playHostOf(info.playUrl);
    persistHealth();
    logFeedback(`操作 播放账 落账: host=${host} kind=${info.errorKind} playFails=${info.api ? next[info.api]?.playFails ?? 0 : 0}`);
  }, [persistHealth, learnPlayHost]);
  const recordPlayOk = useCallback((info: { api?: string; playUrl: string }) => {
    learnPlayHost(info.api, info.playUrl);
    const host = playHostOf(info.playUrl);
    const hadSession = (!!info.api && sessionFailedApisRef.current.has(info.api))
      || (!!host && sessionFailedHostsRef.current.has(host));
    const ledger = Object.fromEntries(sourceHealthRef.current);
    const hadLedger = (!!info.api && ((ledger[info.api]?.playFails ?? 0) > 0
        || (ledger[info.api]?.timeoutStreak ?? 0) > 0))
      || (!!host && (ledger[`host:${host}`]?.playFails ?? 0) > 0);
    if (!hadSession && !hadLedger) return;
    if (info.api) sessionFailedApisRef.current.delete(info.api);
    if (host) sessionFailedHostsRef.current.delete(host);
    sourceHealthRef.current = new Map(Object.entries(
      recordPlayOkHealth(ledger, { ...info, now: Date.now() }),
    ));
    persistHealth();
    logFeedback(`操作 播放账 半开清账: host=${host}`);
  }, [persistHealth, learnPlayHost]);
  const sortByHealth = useCallback((pool: VideoSource[], defaultFirst = true) => [...pool].sort((a, b) => {
    // B3-02 播放健康档优先于默认：熔断沉底、近期播放失败次沉底，
    // 默认源近期播不出不再固定先选
    const nowMs = Date.now();
    // 整改 M3 冷却口径统一：与 orderInitialSources 共用播放档
    // （熔断退避 2–30min，非固定 30min）；轮3 纳入 known
    // playHost 账，换壳同坏 host 同档沉底
    const sortLedger = Object.fromEntries(sourceHealthRef.current);
    const sortKnownHosts = { ...knownPlayHostsFromLedger(sortLedger), ...knownPlayHostsRef.current };
    const playTier = (x: VideoSource) => playHealthTierForSource(sortLedger, x.api, nowMs, sortKnownHosts);
    const pa = playTier(a); const pb = playTier(b);
    if (pa !== pb) return pa - pb;
    // 只有有效默认（启用 https 非成人非测试）优先，http/无效默认不抢健康序；
    // M-B：分类竞速传 defaultFirst=false 纯健康序（熔断档+lastMs），
    // 慢默认不得凭默认优先占竞速槽把快源挤出
    if (defaultFirst) {
      const aDef = !!(a.isDefault && canBeDefaultSource(a));
      const bDef = !!(b.isDefault && canBeDefaultSource(b));
      if (bDef !== aDef) return bDef ? 1 : -1;
    }
    const ha = healthDecayed(sourceHealthRef.current.get(a.api));
    const hb = healthDecayed(sourceHealthRef.current.get(b.api));
    const da = ha && ha.fails >= 2 ? 1 : 0;
    const db = hb && hb.fails >= 2 ? 1 : 0;
    if (da !== db) return da - db;
    return (sanitizeLastMs(ha?.lastMs) ?? 1500) - (sanitizeLastMs(hb?.lastMs) ?? 1500);
  }), []);
  // 源池分区：不支持搜索恒跳过；熔断源跳过（force 时强制包含，如继续查找）；
  // 全池熔断时半开探活默认源 1 个，禁止 0 结果死胡同
  const partitionSearchPool = useCallback((pool: VideoSource[], forceCircuit = false, defaultFirst = true) => {
    // 继续查找（forceCircuit）用户显式补查：熔断与不支持搜索源
    // 都真正查询（§4.4 unchecked 集合续查），不再次跳过
    const unsupported = forceCircuit ? [] : pool.filter((x) => healthDecayed(sourceHealthRef.current.get(x.api))?.unsupportedSearch);
    const rest = forceCircuit ? pool : pool.filter((x) => !unsupported.includes(x));
    const circuitSkipped = forceCircuit ? [] : rest.filter((x) => isCircuitOpen(sourceHealthRef.current.get(x.api)));
    let ordered = sortByHealth(rest.filter((x) => !circuitSkipped.includes(x)), defaultFirst);
    let skippedCircuit = circuitSkipped;
    if (ordered.length === 0 && circuitSkipped.length > 0) {
      const probe = circuitSkipped.find((x) => x.isDefault && canBeDefaultSource(x)) || sortByHealth(circuitSkipped, defaultFirst)[0];
      ordered = [probe];
      skippedCircuit = circuitSkipped.filter((x) => x !== probe);
    }
    if (forceCircuit) {
      // 继续查找：被熔断源排最前，确保进并发槽不被慢源挤出封顶
      const circuitFirst = rest.filter((x) => isCircuitOpen(sourceHealthRef.current.get(x.api)));
      ordered = [...circuitFirst, ...ordered.filter((x) => !circuitFirst.includes(x))];
    }
    return { ordered, skipped: [...unsupported, ...skippedCircuit], skippedCircuit, skippedUnsupported: unsupported };
  }, [sortByHealth]);
  const preloadedSearchRef = useRef<{ query: string; settled: PromiseSettledResult<any[]>[]; settledApis?: string[]; evidence?: Record<string, SourceEvidence>; at: number; poolKey: string; unchecked?: number; uncheckedSources?: VideoSource[] } | null>(null);
  const searchSettledRef = useRef<PromiseSettledResult<any[]>[]>([]);
  // 搜索证据三值 + settled 按 api 索引：继续查找只查可重试未知源，
  // 续查新结果替换旧 rejected（不残留进下一轮续查集/全失败判定）
  const searchEvidenceRef = useRef<Map<string, SourceEvidence>>(new Map());
  const searchSettledIndexRef = useRef<Map<string, number>>(new Map());
  // 区头计数单调（2026-12-23 主线③）：同轮 seq 内已上屏计数只增不减
  const searchCountShownRef = useRef<{ seq: number; count: number }>({ seq: -1, count: 0 });
  const searchCtrlRef = useRef<AbortController | null>(null);
  const posterBackfillTriedRef = useRef<Set<string>>(new Set());
  const dismissKeyboardProgrammatic = useCallback(() => {
    Keyboard.dismiss();
  }, []);
  const [selectedEpisode, setSelectedEpisode] = useState(1);
  // 切源续播位置覆盖：自动/手动切源时带当前进度，新源条目 id 不同、历史里查不到
  const [resumeOverride, setResumeOverride] = useState<{ itemId: string; ep: number; seconds: number } | null>(null);
  const [recommendOn, setRecommendOn] = useState(true);
  const [adultFilter, setAdultFilter] = useState(true);
  const [hideAdultSource, setHideAdultSource] = useState(false);
  // S5 源池变化作废在途豆瓣点卡匹配：启用集（id/api/成人标记）
  // 或成人过滤口径（adultFilter/hideAdultSource）变化后，旧池
  // 匹配结果不再算数，代次作废+真 abort，不只靠导航作废遮蔽。
  // 首挂只登记基线不作废（水合落定前的池变化无在途匹配可作废，
  // 后续变化才作废）；池口径未变的 videoSources 引用变化不误杀
  const doubanPoolKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const poolKey = [
      adultFilter ? "adultFilter" : "",
      hideAdultSource ? "hideAdultSource" : "",
      ...videoSources.filter((s) => s.enabled).map((s) => `${s.id}|${s.api}|${s.isAdult ? "adult" : ""}`),
    ].join("\n");
    if (doubanPoolKeyRef.current === null) {
      doubanPoolKeyRef.current = poolKey;
      return;
    }
    if (doubanPoolKeyRef.current !== poolKey) {
      doubanPoolKeyRef.current = poolKey;
      invalidateDoubanMatch();
    }
  }, [videoSources, adultFilter, hideAdultSource, invalidateDoubanMatch]);
  const [doubanEndpoint, setDoubanEndpoint] = useState(DEFAULT_DOUBAN_ENDPOINT);
  const [doubanDisplayType, setDoubanDisplayType] = useState<"movie" | "tv">("movie");
  const [doubanTag, setDoubanTag] = useState("热门");
  // 批次 4 状态：主题/自动跳过/字幕最近/豆瓣标签全表/代理/访问锁/QoS/直播收藏最近/导入影片/TVBox 订阅/广告过滤数据
  const [themeMode, setThemeMode] = useState<"system" | "light" | "dark">("system");
  // 批次 5：主题解析（跟随系统时监听 Appearance）+ 按主题生成样式
  const systemScheme = useSystemColorScheme();
  const resolvedTheme = resolveTheme(themeMode, systemScheme);
  const theme = getTokens(resolvedTheme);
  const C = theme;
  const styles = useMemo(() => makeStyles(C), [C]);
  const [autoSkip, setAutoSkip] = useState(true);
  const [recentSubtitleUrls, setRecentSubtitleUrls] = useState<string[]>([]);
  const [doubanMovieTags, setDoubanMovieTags] = useState<string[]>(DEFAULT_DOUBAN_MOVIE_TAGS);
  const [doubanTvTags, setDoubanTvTags] = useState<string[]>(DEFAULT_DOUBAN_TV_TAGS);
  // 整改 M1 豆瓣 type+tag 原子：切类型同 tick 同步切到该类型
  // 首标签（React 批处理一帧落定），不出现 tv+电影标签的中间
  // 态发错请求；取数另以 doubanTagEff 派生兜底标签表编辑
  const setDoubanDisplayTypeAtomic = useCallback((v: SetStateAction<"movie" | "tv">) => {
    const next = typeof v === "function" ? (v as (p: "movie" | "tv") => "movie" | "tv")(doubanDisplayType) : v;
    setDoubanDisplayType(next);
    const list = next === "movie" ? doubanMovieTags : doubanTvTags;
    if (list.length > 0) setDoubanTag(list[0]);
  }, [doubanDisplayType, doubanMovieTags, doubanTvTags]);
  const [networkProxy, setNetworkProxy] = useState<NetworkProxy>({ general: "", hls: "", auth: false });
  // 代理水合守卫（修复二期）：主键/备份任一成功读出才允许回写；读失败/坏数据
  // 且无备份时禁止空值覆盖已存代理，用户显式保存（dirty）才落盘并同步备份键
  const proxyHydratedRef = useRef(false);
  const proxyDirtyRef = useRef(false);
  // 全设置水合守卫（审查 M8/复审 H1）：启动读失败/坏数据的键持续
  // 禁止回写（防默认值覆盖已存数据），不能只拦首次——后续自动状态
  // 变化同样会覆盖。以 ready 后首次落盘值为基线：值未变一直拦，
  // 值被修改（用户显式操作）后才解除守卫并放行此后回写。
  const setNetworkProxyUser = useCallback((v: NetworkProxy) => {
    proxyDirtyRef.current = true;
    // 用户显式变更盖新时间戳，双键水合时新者胜（含显式清空盖旧备份）
    setNetworkProxy({ ...v, ts: nextProxyTs() });
  }, []);
  const [lockHash, setLockHash] = useState<string | null>(null);
  const [qosEnabled, setQosEnabled] = useState(false);
  const [qosStats, setQosStats] = useState<QosStats>(QOS_ZERO);
  const [liveFavorites, setLiveFavorites] = useState<any[]>([]);
  const [liveRecent, setLiveRecent] = useState<any[]>([]);
  const [importedItems, setImportedItems] = useState<any[]>([]);
  const [tvboxSubs, setTvboxSubs] = useState<TvboxSub[]>([]);
  const [adFilter, setAdFilter] = useState(true);
  const [filterRules, setFilterRules] = useState<AdRule[]>(DEFAULT_FILTER_RULES);
  const [profilePage, setProfilePage] = useState<ProfilePageId | null>(null);
  const [notifyDrawerOpen, setNotifyDrawerOpen] = useState(false);
  const [noticeReadIds, setNoticeReadIds] = useState<string[]>([]);
  // 通知已读随启动水合统一加载（守卫跟踪读失败，见 loadEntries）
  const [searchAutoFocus, setSearchAutoFocus] = useState(false);
  const lockVerifyRef = useRef<(() => void) | null>(null);
  const [lockVerifyOpen, setLockVerifyOpen] = useState(false);
  const [lockVerifyInput, setLockVerifyInput] = useState("");
  const [toast, setToast] = useState("");
  const [toastKind, setToastKind] = useState<"success" | "error" | "info">("info");
  const [toastAction, setToastAction] = useState<{ label: string; onPress: () => void } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const insets = useSafeAreaInsets();

  // Toast 分色（对齐参考版：kind 圆点 + 2400ms）
  const showToast = useCallback((msg: string, kind: "success" | "error" | "info" = "info", action?: { label: string; onPress: () => void }) => {
    setToast(msg);
    setToastKind(kind);
    setToastAction(action || null);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => { setToast(""); setToastAction(null); }, action ? 5000 : 2400);
  }, []);
  useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);

  useEffect(() => { void loadLockFail(); }, []);
  // 访问保护校验门：与设置页共用失败计数/锁定落盘（H2），锁定期间不执行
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
    const remain = lockRemainingMs();
    if (remain > 0) {
      showToast(tf("lockTooMany", { v0: Math.ceil(remain / 1000) }));
      return;
    }
    if (hashLockPassword(lockVerifyInput) !== lockHash) {
      logFeedback("操作 访问保护 验证失败");
      const { justLocked } = recordLockFail();
      showToast(justLocked ? t("tooManyAttempts") : t("pwdWrong"));
      return;
    }
    resetLockFail();
    logFeedback("操作 访问保护 验证成功");
    setLockVerifyOpen(false);
    const act = lockVerifyRef.current;
    lockVerifyRef.current = null;
    if (act) act();
  }, [lockVerifyInput, lockHash, showToast, t, tf]);

  // QoS 事件（播放器上报：起播耗时/缓冲/错误）
  const onQosEvent = useCallback((kind: "start" | "buffer" | "error", ms?: number) => {
    setQosStats((prev) => {
      if (kind === "start") return { ...prev, startCount: prev.startCount + 1, startTotalMs: prev.startTotalMs + (ms || 0) };
      if (kind === "buffer") return { ...prev, bufferCount: prev.bufferCount + 1, bufferTotalMs: prev.bufferTotalMs + (ms || 0) };
      return { ...prev, errors: prev.errors + 1 };
    });
  }, []);

  // 换源测速（详情与播放器共用）
  const { probes: sourceProbes, probe: probeSourcesByTitle } = useSourceProbes(videoSources, adultFilter, hideAdultSource);
  // 第六批①A：探活 settled（ok/streamfail 带 hit）同步进证据表
  useEffect(() => {
    const poolKey = probePoolKeyOf(videoSources);
    const adultKey = probeAdultKeyOf(adultFilter, hideAdultSource);
    for (const src of videoSources) {
      const pr = sourceProbes[src.id];
      if (!pr || !pr.hit || typeof pr.probedAt !== "number") continue;
      if (pr.status !== "ok" && pr.status !== "streamfail") continue;
      const sig = `${pr.probedAt}|${pr.status}|${pr.hit.title || ""}`;
      if (probeEvidenceSyncedRef.current.get(src.id) === sig) continue;
      const urls: string[] = Array.isArray(pr.hit.episodeUrls) ? pr.hit.episodeUrls : [];
      const epIdx = urls.findIndex((u) => typeof u === "string" && u.trim());
      if (epIdx < 0 || !pr.hit.title) continue;
      probeEvidenceSyncedRef.current.set(src.id, sig);
      probeEvidenceRef.current = recordProbeEvidence(probeEvidenceRef.current, {
        api: src.api, title: pr.hit.title, episode: epIdx + 1,
        playUrl: urls[epIdx],
        verdict: pr.status === "ok" ? "playable" : "streamfail",
        probedAt: pr.probedAt, hit: pr.hit, poolKey, adultKey,
      });
    }
  }, [sourceProbes, videoSources, adultFilter, hideAdultSource]);

  // 卡片点按入口：豆瓣条目无播放源，先按片名在源站找精确匹配直达详情（与最新上映一致），
  // 找不到才落到搜索页；其余条目直接开详情
  const openItem = useCallback(
    (item: VideoItem) => {
      dismissKeyboardProgrammatic();
      if (String(item.id || "").startsWith("douban-")) {
        // 同卡连点防重入；新卡 supersede 旧轮（退步5）：作废真 abort
        // 旧请求后开新一轮，不被旧轮迟到窗口锁死
        const openingKey = `${item.id}|${item.title}`;
        if (doubanOpeningRef.current && doubanOpeningKeyRef.current === openingKey) return;
        if (doubanOpeningRef.current) invalidateDoubanMatch();
        const seenApi = new Set<string>();
      const pool = videoSources.filter((x) => {
        if (!x.enabled || ((adultFilter || hideAdultSource) && x.isAdult)) return false;
        const k = normalizeUrlKey(x.api);
        if (seenApi.has(k)) return false;
        seenApi.add(k);
        return true;
      });
        const { ordered, skipped, skippedCircuit, skippedUnsupported } = partitionSearchPool(pool);
        if (ordered.length === 0) {
          setSearchQuery(item.title);
          setSearchAutoFocus(false);
          setShowSearch(true);
          return;
        }
        const gen = ++doubanMatchGen.current;
        const isCurrent = () => gen === doubanMatchGen.current;
        const poolKey = pool.map((x) => x.api).sort().join("|");
        doubanOpeningRef.current = true;
        doubanOpeningKeyRef.current = openingKey;
        setDoubanOpening(true);
        setDoubanOpeningId(item.id);
        // 整轮可重跑（2026-12-30 证据三值化）：attempt 0=首轮，含
        // 可重试未知且无包含候选时 land 内等 2 秒以 attempt+1 重跑，
        // 最多重试 3 次，等待期保持转圈不落搜索；总封顶 20 秒自
        // 点卡起算含间隔，下一轮须留完整轮窗口才启动。
        const retryBudgetT0 = Date.now();
        // priorityKeys（整改 M2）：上一轮 gateSkipped 任务键
        // （srcIdx|queryIdx），重试轮排队首优先真发，防尾部任务
        // 每轮被头部占槽饿死、永远查不到
        const runRound = (attempt: number, priorityKeys?: Set<string>) => {
          // 终审 Low：新轮启动不清旧轮刷账登记——本轮在途作废时
          // 仍刷上一已完成轮次；本轮终局落账（finalizeHealth）才
          // 清登记，防终局后重复记账（等待期/在途作废才刷旧轮）
          // 任务队列（退步6）：剥后名查全源+原名只查默认源排尾，
          // 无后缀退化单查。并发 6；精确/tier1 立即进详情，包含
          // 候选 4 秒落态取最优（srcIdx→查询序→lenDiff，年份不
          // 一致排除），无包含进仅精确迟到窗口至轮窗口 6 秒，
          // 无命中落搜索复用。
          const strippedTitle = stripSeasonSuffix(item.title);
          const queries = strippedTitle !== item.title ? [item.title, strippedTitle] : [item.title];
          type DoubanTask = { src: VideoSource; srcIdx: number; query: string; queryIdx: number };
          // 退步6 任务序：剥后名查全源（按源序）、原名只查有效默认源
          // （缺席 ordered[0] 代查）排尾，共 N+1；无后缀单查全源。
          // queryIdx 语义不变：0=原名（回落照常）、1=剥后（不回落）
          const defaultSrc = ordered.find((x) => x.isDefault && canBeDefaultSource(x)) || ordered[0];
          const tasks: DoubanTask[] = [];
          if (queries.length > 1) {
            ordered.forEach((src, srcIdx) => tasks.push({ src, srcIdx, query: strippedTitle, queryIdx: 1 }));
            tasks.push({ src: defaultSrc, srcIdx: ordered.indexOf(defaultSrc), query: item.title, queryIdx: 0 });
          } else {
            ordered.forEach((src, srcIdx) => tasks.push({ src, srcIdx, query: item.title, queryIdx: 0 }));
          }
          const concurrency = Math.min(6, tasks.length);
          // 轮窗口 6 秒不被总预算剩余切分：重试启动决策已保证
          // 间隔后留完整窗口，轮内预算地板恒定。测试注入小封顶
          // 时各值等比缩小（生产 doubanDeadlineMs=4000 为原值）。
          const scale = Math.min(1, doubanDeadlineMs / 4000);
          const stage1Ms = doubanDeadlineMs;
          const roundWindowMs = Math.round(DOUBAN_ROUND_WINDOW_MS * scale);
          const stage2Ms = Math.max(0, roundWindowMs - stage1Ms);
          const listFloorMs = Math.max(1, Math.round(DOUBAN_LIST_FLOOR_MS * scale));
          const perSourceMs = Math.max(listFloorMs, Math.round(DOUBAN_PER_SOURCE_MS * scale));
          // 启动门：轮窗口剩余 < 地板不启动（gateSkipped=可重试
          // 未知进续查集），已启动任务 list 腿恒拿满地板不切分
          const deadline = Date.now() + roundWindowMs;
          const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
          doubanMatchCtrlRef.current = ctrl;
          // 每源证据（worker 只记证据不落账）：健康账终局合并唯一
          // 落账点 finalizeHealth，优先级 success>unsupported>fail；
          // settled 按源合并双查并集去重
          type SrcState = {
            anySuccess: boolean; successMs?: number;
            anyUnsupported: boolean; anyFail: boolean; anySettled: boolean;
            anyRetryableFail: boolean;
            // 二轮 Low：后处理异常未知标记——anySuccess 已置后
            // 后处理抛错，证据仍 retryable，不被成功空掩盖
            anyUnknownFail: boolean;
            anySlowMs?: number; anyStartedAt?: number;
            taskStates: Array<"pending" | "settled" | "gateSkipped">;
          };
          const srcStates: SrcState[] = ordered.map((src) => ({
            anySuccess: false, anyUnsupported: false, anyFail: false,
            anySettled: false, anyRetryableFail: false, anyUnknownFail: false,
            // 非默认源无原名任务：该槽 gateSkipped 不算证据不全
            taskStates: queries.length > 1
              ? [src === defaultSrc ? "pending" as const : "settled" as const, "pending" as const]
              : ["pending" as const],
          }));
          const settledBySrc = new Map<number, { items: Array<{ item: any; queryIdx: number; seq: number }>; keys: Set<string>; reason?: any }>();
          let settledSeq = 0;
          const contains: Array<{ hit: any; src: VideoSource; srcIdx: number; queryIdx: number; lenDiff: number }> = [];
          const containsKeys = new Map<string, number>();
          let done = false;
          let landed = false;
          let lateExactOnly = false;
          // §4.1 任务队列：启动门跳过回队尾等迟到窗口延长 deadline
          // 后重拉，不落终态；迟到窗口内 remain 仍不足才终局
          const queue: DoubanTask[] = priorityKeys && priorityKeys.size > 0
            ? [
                ...tasks.filter((tk) => priorityKeys.has(`${tk.srcIdx}|${tk.queryIdx}`)),
                ...tasks.filter((tk) => !priorityKeys.has(`${tk.srcIdx}|${tk.queryIdx}`)),
              ]
            : [...tasks];
          let inFlight = 0;
          const workWaiters: Array<() => void> = [];
          const notifyWork = () => { workWaiters.splice(0).forEach((w) => w()); };
          const waitForWork = () => new Promise<void>((resolve) => {
            const timer = setTimeout(() => {
              const i = workWaiters.indexOf(wake);
              if (i >= 0) workWaiters.splice(i, 1);
              resolve();
            }, 250);
            const wake = () => { clearTimeout(timer); resolve(); };
            workWaiters.push(wake);
          });
          // 封顶时钟用 Animated（rAF+Date.now），假时钟推进可落定
          let deadlineAnim: { stop: () => void } | null = null;
          const clearDeadline = () => { if (deadlineAnim) { deadlineAnim.stop(); deadlineAnim = null; } };
          const armDeadline = (ms: number, cb: () => void) => {
            clearDeadline();
            deadlineAnim = armClock(ms, cb);
          };
          doubanMatchTimerCleanupRef.current = () => { clearDeadline(); notifyWork(); };
          const finish = () => {
            if (!isCurrent()) return;
            doubanOpeningRef.current = false;
            doubanOpeningKeyRef.current = "";
            setDoubanOpeningId("");
            if (doubanMatchCtrlRef.current === ctrl) doubanMatchCtrlRef.current = null;
            setDoubanOpening(false);
          };
          // 健康账唯一落账点（幂等、作废轮零落账）：success 恒落 ok
          // 并清 unsupported 标；unsupported/fail 须同源全部任务已
          // 落定或启动门跳过才落，证据不全（在途/未拉取）不落账；
          // fail 另须本轮有源成功（全败不批量熔断），unsupported 不受此限
          let healthFinalized = false;
          const finalizeHealth = () => {
            if (healthFinalized || !isCurrent()) return;
            healthFinalized = true;
            // 二轮 M3：终局落账即清本代次刷账登记（登记可能指向
            // 旧轮），终局后作废/卸载不得再刷旧轮重复记账
            if (doubanHealthFlushRef.current?.gen === gen) doubanHealthFlushRef.current = null;
            const roundOk = srcStates.filter((x) => x.anySuccess).length;
            ordered.forEach((src, i) => {
              const st = srcStates[i];
              if (st.anySuccess) { recordHealthOk(src.api, st.successMs ?? 0, true); return; }
              // §4.3 在途超时实证记 slow 账（抬 lastMs 降健康序）
              // M9 slow 账记实测耗时（在途=now-启动时刻），不记预算
              // 整改 H2：在途未达单源预算不记 streak（封顶刚启动
              // 的源不是超时源），达预算才记实测耗时
              const slowMs = st.anySlowMs || (!st.anySettled && st.taskStates.some((x) => x === "pending") && st.anyStartedAt
                ? inFlightTimeoutSlowMs(st.anyStartedAt, Date.now(), perSourceMs) || undefined : undefined);
              if (slowMs) recordHealthSlow(src.api, slowMs);
              // 证据不全（在途 pending / 终局 gateSkipped 无实证）不落
              // unsupported/fail 账，防误标不支持搜索
              if (st.taskStates.some((x) => x === "pending" || x === "gateSkipped")) return;
              if (st.anyUnsupported) { recordHealthFail(src.api, true); return; }
              if (st.anyFail && roundOk > 0) recordHealthFail(src.api);
            });
          };
          const buildSettled = (): PromiseSettledResult<any[]>[] =>
            [...settledBySrc.entries()]
              .sort((a, b) => a[0] - b[0])
              .map(([, entry]) => entry.items.length > 0 || entry.reason === undefined
                ? {
                    status: "fulfilled" as const,
                    value: [...entry.items]
                      .sort((a, b) => a.queryIdx - b.queryIdx || a.seq - b.seq)
                      .map((x) => x.item),
                  }
                : { status: "rejected" as const, reason: entry.reason });
          const buildSettledApis = (): string[] =>
            [...settledBySrc.entries()].sort((a, b) => a[0] - b[0]).map(([i]) => ordered[i].api);
          // 证据任务级派生（整改 M1）：任一查询任务未查未知
          // （deadline 在途 pending/gateSkipped）且未精确命中
          // （精确命中已在 worker 直达详情、不经 land）不得判
          // success——剥后成功空掩盖原名未查会下假完整结论，未知
          // 进整轮重试/续查集。settled 可重试失败是已查失败：
          // 同源另一查询已成功应答时以成功为准（双查一成一败
          // 终局只记 ok 口径不变），无成功才 retryable。
          const evidenceOf = (st: SrcState): SourceEvidence => {
            if (st.taskStates.some((x) => x === "pending" || x === "gateSkipped")) return "retryable";
            if (st.anyUnknownFail) return "retryable";
            if (st.anySuccess) return "success";
            if (st.anyRetryableFail) return "retryable";
            return "deterministic";
          };
          // 独立落态：封顶定时器与 worker 全部落定竞速，先到者
          // 落态；封顶到即 abort 在途并按已收集快照落态，迟到结果
          // 以 landed 标志丢弃、不回写已发布 settled/健康账
          const land = (byDeadline: boolean) => {
            if (landed || done) return;
            landed = true;
            notifyWork();
            clearDeadline();
            if (byDeadline) ctrl?.abort();
            if (!isCurrent()) return;
            // 证据三值自动重试：无包含候选且含可重试未知时等 2 秒
            // 整轮重跑（成功空不阻断，确定性/不支持不单独触发），
            // 最多重试 3 次；下一轮须留完整轮窗口且总封顶 20 秒。
            // 等待期不 finish 保持转圈；等待定时器登记作废清理槽。
            const evidences = srcStates.map(evidenceOf);
            if (
              attempt < 3 &&
              contains.length === 0 &&
              evidences.some((e) => e === "retryable") &&
              Date.now() + DOUBAN_RETRY_INTERVAL_MS + roundWindowMs <= retryBudgetT0 + DOUBAN_RETRY_BUDGET_MS
            ) {
              // Low10：本轮已完成、进重试等待，登记刷账——等待期
              // 导航作废也落本轮账，不丢已完成轮次证据
              doubanHealthFlushRef.current = { gen, flush: finalizeHealth };
              // M2：本轮 gateSkipped 任务重试轮优先真发
              const priorityKeys = new Set<string>();
              srcStates.forEach((st, srcIdx) => {
                st.taskStates.forEach((ts, queryIdx) => {
                  if (ts === "gateSkipped") priorityKeys.add(`${srcIdx}|${queryIdx}`);
                });
              });
              const retryTimer = setTimeout(() => {
                if (!isCurrent()) return;
                // Low1：回调被系统延迟越过 20s 总封顶时复查预算，
                // 不再增发新轮，改走终局落搜索（不悬转圈）
                if (Date.now() + roundWindowMs > retryBudgetT0 + DOUBAN_RETRY_BUDGET_MS) {
                  landTerminal(evidences);
                  return;
                }
                runRound(attempt + 1, priorityKeys);
              }, DOUBAN_RETRY_INTERVAL_MS);
              doubanMatchTimerCleanupRef.current = () => clearTimeout(retryTimer);
              return;
            }
            landTerminal(evidences);
          };
          const landTerminal = (evidences: SourceEvidence[]) => {
            // 健康账仅终局轮落账（不重试/重试耗尽/包含命中经
            // land 落态）：重试轮不落，防 unsupported 等确定性
            // 证据随每轮重试重复记账。精确命中路径在 worker 内
            // 单独 finalizeHealth，deadline 终局经此落账不丢
            finalizeHealth();
            finish();
            // D3 部分证据不下完整结论：有 skipped（熔断/不支持）源
            // 未查时包含候选不直达详情，落搜索 partial 可续查集合
            if (contains.length > 0 && skipped.length === 0) {
              contains.sort((a, b) => a.srcIdx - b.srcIdx || a.queryIdx - b.queryIdx || a.lenDiff - b.lenDiff);
              const { hit, src } = contains[0];
              openCmsDetail(lockDetailMeta(item, mapCmsVod(hit, src.name, src.api, src.detailUrl || ""), lang));
              return;
            }
            // 续查集：可重试未知 + 熔断跳过；排除成功空/不支持/
            // 确定性。证据表随预载进搜索，继续查找同口径续查。
            const { unchecked, uncheckedSources } = deriveUnchecked(
              ordered,
              srcStates.map((st, i) => ({ ...st, evidence: evidences[i] })),
              skippedCircuit,
            );
            const evidence: Record<string, SourceEvidence> = {};
            ordered.forEach((src, i) => { evidence[src.api] = evidences[i]; });
            skippedCircuit.forEach((src) => { evidence[src.api] = "retryable"; });
            skippedUnsupported.forEach((src) => { evidence[src.api] = "deterministic"; });
            preloadedSearchRef.current = {
              query: item.title,
              settled: buildSettled(),
              settledApis: buildSettledApis(),
              evidence,
              at: Date.now(),
              poolKey,
              unchecked,
              uncheckedSources,
            };
            setSearchQuery(item.title);
            setSearchAutoFocus(false);
            setShowSearch(true);
          };
          // 两阶段：stage1（4 秒）有包含候选落包含；无包含进仅
          // 精确迟到窗口至轮窗口 6 秒（迟到包含丢弃、迟到精确
          // 直达），到期落态（重试判定/落搜索）。
          armDeadline(stage1Ms, () => {
            if (landed || done) return;
            if (contains.length > 0 || stage2Ms <= 0) { land(true); return; }
            lateExactOnly = true;
            notifyWork();
            armDeadline(Math.max(0, deadline - Date.now()), () => land(true));
          });
          const worker = async () => {
            while (!done && !landed && isCurrent()) {
              if (queue.length === 0) {
                if (inFlight === 0) break;
                await waitForWork();
                continue;
              }
              const task = queue.shift()!;
              const { src, srcIdx, query, queryIdx } = task;
              const state = srcStates[srcIdx];
              inFlight++;
              try {
              try {
                // 全并行交错：同源原名/剥后名可并行在途，不等同源
                // 任务落定；不支持搜索不跳过同源剩余任务
                const remain = deadline - Date.now();
                // 启动门：轮窗口剩余 < 地板不启动（不发注定被切碎
                // 预算的请求），gateSkipped=可重试未知进续查集
                if (remain < listFloorMs) {
                  state.taskStates[queryIdx] = "gateSkipped";
                  continue;
                }
                // M3 排队计入门控：全局槽满/已有等待者时不启动
                // （排队等待会吃掉墙钟地板、轮窗口 abort 切碎预算），
                // 回队首等槽释放后重新过门；窗口耗尽仍未启动由
                // 上方地板门记 gateSkipped 未知，不假查
                const slots = fetchSlotState();
                if (slots.active >= slots.limit || slots.waiters > 0) {
                  queue.unshift(task);
                  await waitForWork();
                  continue;
                }
                if (!state.anyStartedAt) state.anyStartedAt = Date.now();
                const t0 = Date.now();
                let queueWaitMs = 0;
                let d: any;
                try {
                  // 单源预算地板不被阶段剩余切分：总预算 perSourceMs、
                  // list 腿恒 listFloorMs，墙钟由轮窗口 abort 兜底；
                  // 原名任务回落照常，剥后任务空 list 不回落防双倍
                  d = await searchCmsByTitle(src.api, query, perSourceMs, ctrl?.signal, "interactive", queryIdx === 0, (ms) => { queueWaitMs += ms; }, { listCapMs: listFloorMs, rememberedHedgeMs: 1500 });
                } catch (e: any) {
                  if (landed || done || ctrl?.signal.aborted) return;
                  // 单源自身超时（外层未 abort）与普通失败同记证据；
                  // 代理网络错不记 fail 证据（终局不落账）
                  state.anySettled = true;
                  state.taskStates[queryIdx] = "settled";
                  // 第六批②：纯超时只记 slow+streak 不记 fail 熔断账
                  const pureTimeout = isPureTimeoutError(e);
                  if (!pureTimeout && !isProxyNetworkError(e)) state.anyFail = true;
                  if (isRetryableFetchError(e)) state.anyRetryableFail = true;
                  // §4.3 单源在途超时记 slow 实证（终局落 slow 账）
                  if (pureTimeout) {
                    state.anySlowMs = Math.max(state.anySlowMs || 0, Math.max(0, Date.now() - t0 - queueWaitMs));
                  }
                  if (isCurrent() && !settledBySrc.has(srcIdx)) {
                    settledBySrc.set(srcIdx, { items: [], keys: new Set(), reason: e });
                  }
                  continue;
                }
                if (landed || done) return;
                state.anySettled = true;
                state.taskStates[queryIdx] = "settled";
                if (String(d?.msg || "").includes("不支持搜索")) {
                  state.anyUnsupported = true;
                  if (isCurrent() && !settledBySrc.has(srcIdx)) {
                    settledBySrc.set(srcIdx, { items: [], keys: new Set(), reason: new Error("不支持搜索") });
                  }
                  continue;
                }
                // §4.3 形状错误（list 非数组/回落未救出的形状标记）
                // 不记 success、不更新 lastOkAt，记 deterministic；
                // 合法空 list 仍记 ok
                if (isShapeBrokenList(d) || d?.__lunaShapeError) {
                  state.anyFail = true;
                  if (isCurrent() && !settledBySrc.has(srcIdx)) {
                    settledBySrc.set(srcIdx, { items: [], keys: new Set(), reason: new Error("响应形状错误") });
                  }
                  continue;
                }
                if (!state.anySuccess) {
                  state.anySuccess = true;
                  state.successMs = Math.max(0, Date.now() - t0 - queueWaitMs);
                }
                if (!isCurrent()) continue;
                const list = sanitizeCmsList(d?.list);
                let entry = settledBySrc.get(srcIdx);
                if (!entry) {
                  entry = { items: [], keys: new Set() };
                  settledBySrc.set(srcIdx, entry);
                }
                entry.reason = undefined;
                for (const v of list) {
                  const mapped = mapCmsVod(v, src.name, src.api, src.detailUrl || "");
                  const cmsId = String(mapped.cmsId || "");
                  const key = cmsId && cmsId !== "0" && cmsId !== "undefined"
                    ? `id:${cmsId}`
                    : `t:${mapped.title}|${mapped.year}`;
                  if (!entry.keys.has(key)) {
                    entry.keys.add(key);
                    entry.items.push({ item: mapped, queryIdx, seq: settledSeq++ });
                  }
                }
                let best: any = null;
                let bestTier = 99;
                for (const v of list) {
                  const tier = doubanMatchTier(String(v?.vod_name || ""), item.title);
                  // §4.2 精确命中年份守卫：同名异年不直达详情，
                  // 只记 settled 供回落搜索复用（年份未知放行）
                  if (tier >= 0 && tier <= 1 && tier < bestTier && yearCompatible((item as any).year, v?.vod_year)) {
                    best = v;
                    bestTier = tier;
                  } else if (tier === 2 && !lateExactOnly) {
                    const itemYear = String((item as any).year || "").trim();
                    const vodYear = String(v?.vod_year || "").trim();
                    if (itemYear && vodYear && itemYear !== vodYear) continue;
                    const cand = {
                      hit: v,
                      src,
                      srcIdx,
                      queryIdx,
                      lenDiff: Math.abs(
                        normalizeTitle(stripSeasonSuffix(String(v?.vod_name || ""))).length -
                        normalizeTitle(stripSeasonSuffix(item.title)).length,
                      ),
                    };
                    const cKey = `${srcIdx}|${String(v?.vod_id ?? "")}|${String(v?.vod_name || "")}`;
                    const prevIdx = containsKeys.get(cKey);
                    if (prevIdx === undefined) {
                      containsKeys.set(cKey, contains.length);
                      contains.push(cand);
                    } else if (contains[prevIdx].queryIdx > queryIdx) {
                      contains[prevIdx] = cand;
                    }
                  }
                }
                if (best && !done && !landed && isCurrent()) {
                  // 先映射后落 done（L5）：畸形字段抛错走外层 catch
                  // 只落本任务，不把整轮锁死在已 done 未开详情
                  const mappedBest = mapCmsVod(best, src.name, src.api, src.detailUrl || "");
                  done = true;
                  landed = true;
                  notifyWork();
                  clearDeadline();
                  ctrl?.abort();
                  finalizeHealth();
                  finish();
                  openCmsDetail(mappedBest);
                  return;
                }
              } catch (e: any) {
                // L5：后处理等非 fetch 异常只落本任务证据、worker
                // 继续拉下一任务，不得整轮提前落态抢在途源之前。
                // Low3：外层 catch 证据记 retryable 未知（后处理异常
                // 不证明源无此片），进重试/续查，不冒充确定性结论
                if (landed || done || ctrl?.signal.aborted) return;
                state.anySettled = true;
                state.taskStates[queryIdx] = "settled";
                state.anyRetryableFail = true;
                state.anyUnknownFail = true;
                if (!isProxyNetworkError(e)) state.anyFail = true;
                if (isCurrent() && !settledBySrc.has(srcIdx)) {
                  settledBySrc.set(srcIdx, { items: [], keys: new Set(), reason: e });
                }
                continue;
              }
              } finally {
                inFlight--;
                notifyWork();
              }
            }
          };
          // N1+L5：全部 worker 落定即落态，迟到窗口内亦然——无
          // 精确命中立即落态，不等满轮窗口封顶定时器；
          // 迟到包含已在收集段丢弃（lateExactOnly 不入 contains），
          // 落搜索不进详情。allSettled 等全部落定：单个 worker
          // 异常不得先 reject 就提前落态抢在途源。精确命中已
          // done/landed 时 land 幂等无操作
          void Promise.allSettled(Array.from({ length: concurrency }, () => worker()))
            .then(() => land(false));
        };
        runRound(0);
        return;
      }
      invalidateDoubanMatch();
      openCmsDetail(item);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- openCmsDetail 在本 useCallback 之后才声明（const TDZ），写进依赖数组会在渲染期引用未初始化绑定抛错；其余稳定回调已补入依赖
    [videoSources, adultFilter, hideAdultSource, invalidateDoubanMatch, partitionSearchPool, dismissKeyboardProgrammatic, isProxyNetworkError, recordHealthFail, recordHealthOk, recordHealthSlow],
  );

  // CMS 影片：先开详情页，再异步取详情（集数/播放地址）回填；无 cmsSourceApi 的历史/导入条目直接用本地数据开详情
  const openCmsDetail = useCallback((item: VideoItem) => {
    invalidateDoubanMatch();
    invalidateSourceSwitch();
    dismissKeyboardProgrammatic();
    setActiveDetailItem(item);
    setDetailFailedId(null);
    if (!item.cmsId || !item.cmsSourceApi || typeof fetch !== "function") return;
    setDetailLoadingId(item.id);
    // 详情总封顶 detailDeadlineMs（默认 8 秒）：超时落失败态+重试，不无限加载
    fetchCmsDetail(item, detailDeadlineMs)
      .then((v) => {
        setDetailLoadingId((prev) => (prev === item.id ? null : prev));
        if (!v) {
          setDetailFailedId(item.id);
          return;
        }
        // B3-18 元信息锁定首开：enrich 只补空缺/播放字段，不换元信息
        setActiveDetailItem((prev) => (prev && prev.id === item.id ? lockDetailMeta(prev, enrichCmsVod(prev, v, lang), lang) : prev));
      })
      .catch(() => {
        setDetailLoadingId((prev) => (prev === item.id ? null : prev));
        setDetailFailedId(item.id);
      });
  }, [invalidateDoubanMatch, invalidateSourceSwitch, dismissKeyboardProgrammatic, lang]);

  // 详情换源：优先用新鲜测速命中的条目（陈旧 hit 不复用 L2），
  // 否则去目标源按片名重新搜索，命中后用该源数据重开详情
  const switchDetailSource = useCallback(
    (src: VideoSource) => {
      const cur = activeDetailItem;
      if (!cur || !cur.title) return;
      if (isCurrentSource(src, cur)) return;
      const probeHit = sourceProbes[src.id];
      // M1 探活 hit 复用前核标题（剥季数）/年份/集数，无证据或
      // 不符不直达，落下方按名重搜核验
      const hitOk = (hit: any) => probeHitOk(cur, hit);
      if (probeHit && probeHit.status === "ok" && probeHit.hit && isProbeFresh(probeHit) && hitOk(probeHit.hit)) {
        openCmsDetail(lockDetailMeta(cur, probeHit.hit, lang));
        return;
      }
      if (typeof fetch !== "function") {
        showToast(t("sourceTitleNotFound"));
        return;
      }
      const gen = beginSourceSwitch();
      setSourceSwitching(true);
      const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      if (ctrl) sourceSwitchControllersRef.current.add(ctrl);
      searchCmsByTitle(src.api, cur.title, TIMEOUT_SEARCH, ctrl?.signal)
        .then((d) => {
          if (gen !== sourceSwitchGenRef.current) return;
          setSourceSwitching(false);
          const list = sanitizeCmsList(d?.list);
          // M1 重搜命中同样核标题/年份/集数（map 后口径与 hitOk 同）
          const hit = list.find((v: any) => hitOk(mapCmsVod(v, src.name, src.api, src.detailUrl || "")));
          if (!hit) {
            showToast(t("sourceTitleNotFound"));
            return;
          }
          openCmsDetail(lockDetailMeta(cur, mapCmsVod(hit, src.name, src.api, src.detailUrl || ""), lang));
        })
        .catch(() => {
          if (gen !== sourceSwitchGenRef.current) return;
          setSourceSwitching(false);
          showToast(t("sourceTitleNotFound"));
        })
        .finally(() => {
          if (ctrl) sourceSwitchControllersRef.current.delete(ctrl);
        });
    },
    [activeDetailItem, sourceProbes, openCmsDetail, showToast, t, beginSourceSwitch, lang],
  );

  // ---- 启动播放 ----
  const launchPlayer = useCallback(
    (item: VideoItem, episodeNum = 1, resumeSeconds = 0, resolveMeta?: { startedAt: number; attemptId: number }) => {
      invalidateSourceSwitch();
      dismissKeyboardProgrammatic();
      // 无播放地址不开播放器：提示后直接返回（P1：目标集不存在不得拿第 1 集冒充）
      if (!hasTargetEpisodeUrl(item, episodeNum)) {
        showToast(t("noPlayUrl"));
        return;
      }
      setSelectedEpisode(episodeNum);
      // 位置意图无条件保留（含 <=5 秒）：首次打开 >5 门槛由 Player
      // positionToApply 判定，换源无条件应用
      setResumeOverride(resumeSeconds > 0 ? { itemId: item.id, ep: episodeNum, seconds: resumeSeconds } : null);
      setPlayerLaunchTick((v) => v + 1);
      setPlayerResolveMeta(resolveMeta ?? null);
      setActivePlayerItem(item);
      // QoS：每次启动播放计一次会话（起播/缓冲/错误由播放器事件补）
      if (qosEnabled) setQosStats((prev) => ({ ...prev, sessions: prev.sessions + 1 }));
      // 直播不写入观看历史
      if (!item || String(item.id || "").startsWith("live-") || item.category === "直播") return;
      markPersistExplicit(K_WATCH_HISTORY);
      setWatchHistory((prev) => {
        const exists = prev.find((i) => i.id === item.id);
        const now = Date.now();
        const base = exists
          ? {
              ...exists,
              // 换集播放清旧集进度口径，同集续播保持
              ...(episodeNum !== (exists.currentEpisode || 1)
                ? { progress: 0, lastPositionSeconds: 0, timeLeft: (item.episodes || exists.episodes || 1) > 1 ? tf("epJustStarted", { v0: episodeNum }) : t("justStarted") }
                : null),
              currentEpisode: episodeNum,
              watchedAt: now,
              cmsSourceApi: exists.cmsSourceApi || item.cmsSourceApi,
              cmsSourceName: exists.cmsSourceName || item.cmsSourceName,
              cmsId: exists.cmsId || item.cmsId,
              cmsDetailUrl: exists.cmsDetailUrl || item.cmsDetailUrl,
              episodeUrls: item.episodeUrls || exists.episodeUrls,
              episodeNames: item.episodeNames || exists.episodeNames,
            }
          : {
              ...item,
              progress: 0,
              lastPositionSeconds: 0,
              currentEpisode: episodeNum,
              watchedAt: now,
              timeLeft: (item.episodes || 1) > 1 ? tf("epJustStarted", { v0: episodeNum }) : t("justStarted"),
            };
        // 同片不同源/入口合并（保留最大进度/最近条目），不堆重复
        return mergeWatchHistory([base, ...prev.filter((i) => i.id !== item.id)]).slice(0, 50);
      });
    },
    [showToast, t, tf, qosEnabled, invalidateSourceSwitch, dismissKeyboardProgrammatic, markPersistExplicit],
  );
  // 切换最快源共享池判定（L11）：骨架失败态禁用判定与 resolver 实际
  // 换源共用同一份。其余启用源（排除当前/已试源规范化 api、成人过滤）
  // 按规范化 api 去重、健康序后经第六批②准入分级
  // partitionPoolAdmission（主档/观察档/硬排除/半开恰 1），
  // 排除全日志源名+reason。
  const fastestSourcePoolInfo = useCallback(
    (item: VideoItem, excludeApis: string[] = []): {
      pool: VideoSource[]; mainCount: number; observeCount: number;
      excludedCount: number; observeApis: Set<string>;
    } => {
      const excluded = new Set(excludeApis.map((a) => normalizeUrlKey(a || "")));
      const pool = videoSources.filter((s) => {
        if (!s.enabled) return false;
        const k = normalizeUrlKey(s.api || "");
        if (k === normalizeUrlKey(item.cmsSourceApi || "")) return false;
        if (excluded.has(k)) return false;
        if ((adultFilter || hideAdultSource) && s.isAdult) return false;
        return true;
      });
      const seenApi = new Set<string>();
      const deduped: VideoSource[] = [];
      for (const s of pool) {
        const k = normalizeUrlKey(s.api || "");
        if (seenApi.has(k)) continue;
        seenApi.add(k);
        deduped.push(s);
      }
      // B3-02 初始源按播放健康账排序（熔断/近期失败沉底、lastMs
      // 升序、默认只作同速 tiebreak），不再固定先选默认/虎牙
      const ledger = Object.fromEntries(sourceHealthRef.current);
      const initialOrdered = orderInitialSources(deduped, ledger, Date.now(),
        { ...knownPlayHostsFromLedger(ledger), ...knownPlayHostsRef.current });
      // 第六批②准入分级：播放熔断/不支持/成人硬排除，搜索熔断/
      // timeoutStreak>=3 进观察档（主档<4 补入），排除全日志
      const admission = partitionPoolAdmission(initialOrdered, ledger, {
        now: Date.now(),
        knownPlayHosts: { ...knownPlayHostsFromLedger(ledger), ...knownPlayHostsRef.current },
        excludeAdult: adultFilter || hideAdultSource,
      });
      if (admission.reasons.length > 0) {
        const skippedReasons = admission.reasons;
      logFeedback(`操作 播放取址 候选池排除: ${formatPoolExclusionLog(skippedReasons)}`);
      }
      const poolOut = [
        ...admission.main, ...admission.observe,
        ...(admission.halfOpen ? [admission.halfOpen] : []),
      ];
      return {
        pool: poolOut,
        mainCount: admission.main.length,
        observeCount: admission.observe.length + (admission.halfOpen ? 1 : 0),
        excludedCount: admission.excluded.length + admission.deferred.length,
        observeApis: new Set([
          ...admission.observe.map((x) => x.api),
          ...(admission.halfOpen ? [admission.halfOpen.api] : []),
        ]),
      };
    },
    [videoSources, adultFilter, hideAdultSource],
  );
  const fastestSourcePool = useCallback(
    (item: VideoItem, excludeApis: string[] = []): VideoSource[] =>
      fastestSourcePoolInfo(item, excludeApis).pool,
    [fastestSourcePoolInfo],
  );

  // ---- 统一播放取址 resolver（五问题 P2+P3）----
  // 所有播放入口（继续观看/追剧/详情/骨架失败动作/播放器手动选源/
  // 报错自动切源）只构造 intent；预算见 playbackResolve.planResolve：
  // auto 当前源 600ms 对冲池、池预算 8 秒硬截止（D1）；retry 池先行+
  // 当前源延长 8 秒（D2）；switch/manual/auto-switch 均 8 秒。同一时刻
  // 只有一个 attempt 在途，迟到结果按代次丢弃；所有出口经 settle
  // 统一清 busyAction，失败按钮不锁死（P3）。自动换源不改默认 flag。
  type PlaybackIntent = {
    item: VideoItem; ep: number; resumeSeconds: number;
    origin: ResolveOrigin; mode: ResolveMode;
    manualSource?: VideoSource; manualHit?: VideoItem;
    excludeApis?: string[]; busyAction?: PlaybackBusyAction;
  };
  const resolvePlayback = useCallback(
    (intent: PlaybackIntent) => {
      const { item, ep, resumeSeconds, origin, mode } = intent;
      const hasCurrent = !!(item.cmsId && item.cmsSourceApi) || !!intent.manualHit;
      if (mode !== "switch-fastest" && mode !== "auto-switch" && !hasCurrent && !intent.manualSource) {
        logFeedback(`操作 播放失败 点击被拒绝: 动作=${mode} 原因=条目无效 ${item.title}`);
        showToast(t("sourceNoPlayUrl"));
        return;
      }
      const gen = beginSourceSwitch();
      const attemptId = ++resolveAttemptRef.current;
      const startedAt = Date.now();
      const poolInfo = mode === "manual-source"
        ? { pool: [] as VideoSource[], mainCount: 0, observeCount: 0, excludedCount: 0, observeApis: new Set<string>() }
        : fastestSourcePoolInfo(item, intent.excludeApis);
      const basePool = poolInfo.pool;
      // M1+N2+L1：换源池按探活结果排序（auto-switch/retry/
      // switch-fastest 同口径，初播 auto 与手动选源不排）——只认
      // 新鲜 ok（陈旧/未来/非有限 probedAt 不参与排序、回落健康
      // 序，稳定排序保序），按 probeCostMs（streamMs 优先、缺失/
      // 非有限以 ms 兜底）小者先行；探活全失败/全陈旧时保持纯
      // 健康序，池内按名竞速仍可胜出
      // 第六批②：探活成本排序只在准入分级内（主档段/观察段
      // 各自排），观察档不因探活便宜抢进首波
      const pool = mode === "auto-switch" || mode === "retry" || mode === "switch-fastest"
        ? (() => {
            const byCost = (arr: VideoSource[]) => [...arr].sort((a, b) => {
              const cost = (pr: typeof sourceProbes[string] | undefined) =>
                pr?.status === "ok" && isProbeFresh(pr) ? probeCostMs(pr) : Number.POSITIVE_INFINITY;
              const ca = cost(sourceProbes[a.id]);
              const cb = cost(sourceProbes[b.id]);
              return ca === cb ? 0 : ca - cb;
            });
            return [
              ...byCost(basePool.slice(0, poolInfo.mainCount)),
              ...byCost(basePool.slice(poolInfo.mainCount)),
            ];
          })()
        : basePool;
      const curHealth = item.cmsSourceApi ? healthDecayed(sourceHealthRef.current.get(item.cmsSourceApi)) : undefined;
      const currentKnownSlow = !!item.cmsSourceApi
        && ((sanitizeLastMs(curHealth?.lastMs) ?? 0) >= RESOLVE_KNOWN_SLOW_MS
          || isCircuitOpen(sourceHealthRef.current.get(item.cmsSourceApi)));
      // 播放熔断的当前源不回头（retry 池立即启动只跑池；
      // auto 有池时跳过当前源腿；无池时半开当前源不死胡同）
      // 只认 >=2 熔断（整改 H3 单次会话失败不排除当前源）
      const currentPlayCircuitOpen = mode !== "manual-source" && !!item.cmsSourceApi && (
        isPlayCircuitOpen(Object.fromEntries(sourceHealthRef.current), {
          api: item.cmsSourceApi, playUrl: targetEpisodeUrl(item, ep), now: Date.now(),
        })
      );
      const plan = planResolve({
        mode,
        hasCurrent: currentPlayCircuitOpen && pool.length > 0 && mode !== "retry" ? false : hasCurrent,
        currentKnownSlow: currentKnownSlow || currentPlayCircuitOpen,
        poolSize: pool.length,
        currentPlayCircuitOpen: currentPlayCircuitOpen && pool.length > 0,
      });
      const skeletonItem = intent.manualHit || item;
      const setSkeleton = (status: "loading" | "failed", phase: SkeletonPhase, failReason?: SkeletonFailReason) =>
        setPlayerSkeleton({
          item: skeletonItem, ep, resumeSeconds, status, origin, phase, startedAt,
          attemptId, busyAction: status === "failed" ? null : intent.busyAction ?? null, failReason,
        });
      // 播放意图立即进播放器形态骨架，不等取址完成（I1）
      setSkeleton("loading", mode === "switch-fastest" || mode === "auto-switch" || mode === "manual-source" ? "switch" : "fetch");
      setSourceSwitching(true);
      // 第六批①A/②：取址开始行带证据复用计数与准入分级计数
      const evidencePoolKey = probePoolKeyOf(videoSources);
      const evidenceAdultKey = probeAdultKeyOf(adultFilter, hideAdultSource);
      const evidenceLookupFor = (api: string, playUrl: string) => lookupProbeEvidence(
        probeEvidenceRef.current,
        {
          api, title: item.title, episode: ep, playUrl, now: Date.now(),
          poolKey: evidencePoolKey, adultKey: evidenceAdultKey,
          ledger: Object.fromEntries(sourceHealthRef.current),
        },
      );
      const evidenceCandidates: Array<{ api: string; playUrl: string }> = [];
      if (item.cmsSourceApi) {
        evidenceCandidates.push({ api: item.cmsSourceApi, playUrl: targetEpisodeUrl(item, ep) });
      }
      pool.forEach((src) => {
        // 整改 C1：按规范化片名+年份直取本片 hit，禁按 api 取首个
        const hit = findProbeEvidenceHit(probeEvidenceRef.current, {
          api: src.api, title: item.title, year: item.year, episode: ep,
        });
        evidenceCandidates.push({
          api: src.api,
          playUrl: hit && Array.isArray(hit.episodeUrls) ? hit.episodeUrls[ep - 1] || "" : "",
        });
      });
      const evidenceSettleCount = evidenceCandidates
        .filter((c) => c.playUrl && evidenceLookupFor(c.api, c.playUrl).action === "settle").length;
      logFeedback(`操作 播放取址 开始: mode=${mode} origin=${origin} ${item.title} 第${ep}集 当前源=${item.cmsSourceName || ""} 候选池=${planSwitchPool(pool).candidates.length}个 主档=${poolInfo.mainCount} 观察档=${poolInfo.observeCount} 排除=${poolInfo.excludedCount} 证据复用=${evidenceSettleCount}/${evidenceCandidates.length} attempt=${attemptId}`);

      let settled = false;
      let currentDone = !plan.useCurrent;
      let poolStarted = false;
      let poolDone = false;
      let roundOk = 0;
      const pendingFails: string[] = [];
      // 第六批②：纯超时单独记 slow+streak，不进 pendingFails 熔断账
      const pendingTimeouts: Array<{ api: string; ms: number }> = [];
      const poolInFlightApis = new Set<string>();
      const poolCandidateApis: string[] = [];
      const poolSettledApis = new Set<string>();
      const poolCtrls = new Set<AbortController>();
      // 定时器登记到 ref 注册表（按代次），作废/关骨架/关播放器/卸载
      // 统一清理；触发后自摘登记，不留已触发句柄
      const later = (fn: () => void, ms: number) => {
        const handle = setTimeout(() => {
          unregisterResolverTimer(gen, handle);
          fn();
        }, ms);
        registerResolverTimer(gen, handle);
      };
      const isCurrent = () => !settled && gen === sourceSwitchGenRef.current;

      const settle = (outcome: { kind: "play"; winner: VideoItem; via: string } | { kind: "failed"; reason: ResolveFailReason }) => {
        // 代次过期/已落定早退也清本轮定时器（只清 gen，不误清新轮）
        if (!isCurrent()) { clearResolverTimers(gen); return; }
        settled = true;
        clearResolverTimers(gen);
        // 整轮有成功才落失败账（防代理故障误杀全池）；赢家不记失败
        if (roundOk > 0 || outcome.kind === "play") {
          [...new Set(pendingFails)].forEach((api) => {
            if (outcome.kind !== "play" || normalizeUrlKey(api) !== normalizeUrlKey(outcome.winner.cmsSourceApi || "")) recordHealthFail(api);
          });
        }
        // 纯超时记 slow+timeoutStreak（赢家源不记，成功已清 streak）
        const timeoutByApi = new Map<string, number>();
        pendingTimeouts.forEach(({ api, ms }) => {
          if (outcome.kind === "play" && normalizeUrlKey(api) === normalizeUrlKey(outcome.winner.cmsSourceApi || "")) return;
          timeoutByApi.set(api, Math.max(timeoutByApi.get(api) || 0, ms));
        });
        timeoutByApi.forEach((ms, api) => recordHealthSlow(api, ms));
        if (outcome.kind === "play") {
          logFeedback(`操作 播放取址 成功: ${item.title} 第${ep}集 源=${outcome.winner.cmsSourceName || ""} via=${outcome.via} 耗时=${Date.now() - startedAt}ms attempt=${attemptId}`);
          setPlayerSkeleton(null);
          setSourceSwitching(false);
          // B3-18 换源赢家元信息锁定首开条目，播放字段取赢家
          launchPlayer(lockDetailMeta(item, outcome.winner, lang), ep, resumeSeconds, { startedAt, attemptId });
        } else {
          logFeedback(`操作 播放取址 失败: ${item.title} 第${ep}集 reason=${outcome.reason} 耗时=${Date.now() - startedAt}ms attempt=${attemptId}`);
          abortSourceSwitchControllers();
          setSkeleton("failed", mode === "switch-fastest" || mode === "auto-switch" ? "switch" : "fetch", outcome.reason);
          setSourceSwitching(false);
        }
      };
      // 验可播 unknown 的候选留作 fallback 列表：宽限 1.5s 内等
      // 验过赢家，宽限到落 fallback 不等满池 8s（整改 H4）；落定
      // 时逐个复核熔断（整改 H1，同 host 后来落账也拦），全排除
      // 不落坏源。unknown 不落账不误杀慢源，播放器实证兜底。
      type FallbackEntry = { winner: VideoItem; via: string; api?: string; playUrl: string; at: number };
      const fallbacks: FallbackEntry[] = [];
      let poolCandidateTotal = 0;
      let poolSettledTotal = 0;
      // 真实在途数：池未落定候选 + 当前源腿（整改轮2 Low3，
      // 半开旁路只认唯一 fallback 且在途为 0，旧 pool.length<=1
      // 旁路已删）
      const fallbackPendingCount = (): number =>
        (poolDone ? 0
          : poolStarted ? Math.max(0, poolCandidateTotal - poolSettledTotal)
          : plan.poolDelayMs !== Infinity ? pool.length : 0)
        + (currentDone ? 0 : 1);
      const trySettleFallback = (reason: string): boolean => {
        if (!isCurrent() || fallbacks.length === 0) return false;
        const picked = pickPlayableFallback(fallbacks, Object.fromEntries(sourceHealthRef.current), {
          now: Date.now(), manual: mode === "manual-source",
          pendingCount: fallbackPendingCount(),
        });
        if (!picked) {
          logFeedback(`操作 播放取址 fallback全排除: ${item.title} 原因=${reason} 候选=${fallbacks.length}个 attempt=${attemptId}`);
          return false;
        }
        settle({ kind: "play", winner: picked.winner, via: `${picked.via}:verify-unknown` });
        return true;
      };
      // 第六批①C：viable 在途判定——在途候选近期接口成功过
      // 才值得等宽限；无 viable 立即落定省 1.5 秒（听银形态）
      const viablePendingCount = (): number => {
        // 在途+排队未落定候选都算竞争者（池未启动时整池）
        const apis = poolStarted
          ? poolCandidateApis.filter((api) => !poolSettledApis.has(api))
          : plan.poolDelayMs !== Infinity ? pool.map((src) => src.api) : [];
        if (!currentDone && item.cmsSourceApi) apis.push(item.cmsSourceApi);
        // fallback 自身源不算竞争者
        const fallbackApis = new Set(fallbacks.map((f) => f.api).filter(Boolean));
        const rivals = apis.filter((api) => !fallbackApis.has(api));
        // 整改 M3：证据赢家在途算 viable（不重验直接落定），
        // fallback 不得抢在证据赢家前落定
        const evidenceSettleApis = rivals.filter((api) => {
          const hit = findProbeEvidenceHit(probeEvidenceRef.current, {
            api, title: item.title, year: item.year, episode: ep,
          });
          const playUrl = hit && Array.isArray(hit.episodeUrls) ? hit.episodeUrls[ep - 1] || "" : "";
          return !!playUrl && evidenceLookupFor(api, playUrl).action === "settle";
        });
        return hasViablePending(
          Object.fromEntries(sourceHealthRef.current), rivals, Date.now(),
          { evidenceSettleApis },
        ) ? 1 : 0;
      };
      const addFallback = (candidate: VideoItem, via: string, playUrl: string) => {
        if (fallbacks.some((f) => f.api === candidate.cmsSourceApi && f.playUrl === playUrl)) return;
        const entry: FallbackEntry = {
          winner: candidate, via, api: candidate.cmsSourceApi, playUrl, at: Date.now(),
        };
        fallbacks.push(entry);
        scheduleFallbackGrace(entry.at);
      };
      const scheduleFallbackGrace = (fallbackAt: number, delayMs?: number) => {
        if (delayMs === undefined) {
          const decision = fallbackSettleDecision({
            fallbackAt, now: Date.now(),
            pendingCount: fallbackPendingCount(),
            viablePendingCount: viablePendingCount(),
          });
          if (decision.action === "settle") {
            if (trySettleFallback("grace-adaptive")) return;
            // 全排除时仍排宽限复核（在途落定后半开旁路/复核）
            delayMs = 1500;
          } else {
            delayMs = decision.waitMs;
          }
        }
        later(() => {
          if (!isCurrent()) return;
          const decision = fallbackSettleDecision({
            fallbackAt, now: Date.now(),
            pendingCount: fallbackPendingCount(),
            viablePendingCount: viablePendingCount(),
          });
          if (decision.action === "wait") { scheduleFallbackGrace(fallbackAt, decision.waitMs); return; }
          if (!trySettleFallback("grace")) checkAllDone();
        }, delayMs);
      };
      // 整改 M3：viable 竞争者落定消失时立即复核 fallback，
      // 不等宽限定时器（池候选落定/当前源落定后调用）
      const recheckFallbackViable = () => {
        if (!isCurrent() || fallbacks.length === 0) return;
        if (viablePendingCount() === 0) trySettleFallback("viable-gone");
      };
      const checkAllDone = () => {
        if (!isCurrent()) return;
        if (poolStarted && poolDone && currentDone) {
          if (trySettleFallback("all-done")) return;
          settle({ kind: "failed", reason: pool.length === 0 ? "no-candidate" : "all-failed" });
        }
      };
      // 赢家验可播（CR-20261231）：落定前快速验证目标集地址，与池
      // 竞速并行（各 attempt 内验证，首个命中+验过者胜）；unplayable
      // 落播放账继续等其他候选，unknown 留 fallback；手动选源不拦
      // 不验（用户显式意图，失败由播放器 error 落账）
      const trySettleVerified = async (
        candidate: VideoItem, via: string, budgetMs: number, signal?: AbortSignal,
        opts?: { deferFallback?: boolean; isStale?: () => boolean },
      ): Promise<"settled" | "unplayable" | "unknown" | "excluded"> => {
        if (!isCurrent()) return "excluded";
        const playUrl = targetEpisodeUrl(candidate, ep);
        if (mode === "manual-source") {
          settle({ kind: "play", winner: candidate, via });
          return "settled";
        }
        // 半开：无其他候选时（当前源无池/池只剩半开 1 个）不排除，
        // 验可播实证决定，避免零候选死胡同骨架卡死
        const halfOpen = (via === "current" && pool.length === 0)
          || (via === "pool" && pool.length === 1);
        if (!halfOpen && isWinnerPlayExcluded(Object.fromEntries(sourceHealthRef.current), {
          api: candidate.cmsSourceApi, playUrl, now: Date.now(),
          sessionFailedApis: sessionFailedApisRef.current,
          sessionFailedHosts: sessionFailedHostsRef.current,
        })) {
          logFeedback(`操作 播放取址 赢家排除: 源=${candidate.cmsSourceName || ""} host=${playHostOf(playUrl)} 原因=播放熔断 attempt=${attemptId}`);
          return "excluded";
        }
        // 第六批①A 探活证据复用：120 秒内 playable 实证同集
        // 同地址直接落定不重验（via=probe-evidence）；unknown
        // 证据只作 fallback 资格不烧验可播；熔断优先已由
        // lookup+上方赢家排除双守。
        if (candidate.cmsSourceApi && playUrl) {
          const ev = evidenceLookupFor(candidate.cmsSourceApi, playUrl);
          if (ev.action === "settle") {
            if (opts?.isStale?.()) return "excluded";
            logFeedback(`操作 播放取址 证据复用落定: 源=${candidate.cmsSourceName || ""} via=probe-evidence attempt=${attemptId}`);
            recordPlayOk({ api: candidate.cmsSourceApi, playUrl });
            settle({ kind: "play", winner: candidate, via: "probe-evidence" });
            return "settled";
          }
          if (ev.action === "fallback-only" && ev.evidence?.verdict === "unknown") {
            if (!opts?.deferFallback) addFallback(candidate, via, playUrl);
            return "unknown";
          }
        }
        const verifyMs = Math.max(1, Math.min(VERIFY_PLAYABLE_TIMEOUT_MS, budgetMs));
        const t0 = Date.now();
        // 验可播与播放路径一致（整改 H5）：HLS 代理+源站 Referer
        const r = await verifyPlayableUrl(playUrl, verifyMs, signal, {
          cmsSourceApi: candidate.cmsSourceApi, hlsProxyBase: networkProxy.hls,
        });
        if (!isCurrent()) return "excluded";
        // 并行验：详情已回新地址时旧验作废不落旧地址
        if (opts?.isStale?.()) return "excluded";
        logFeedback(`操作 播放取址 验可播: 源=${candidate.cmsSourceName || ""} host=${r.host} m3u8=${r.isM3u8 ? 1 : 0} verdict=${r.verdict} reason=${r.reason} 耗时=${Date.now() - t0}ms attempt=${attemptId}`);
        if (r.verdict === "playable") {
          recordPlayOk({ api: candidate.cmsSourceApi, playUrl });
          settle({ kind: "play", winner: candidate, via });
          return "settled";
        }
        if (r.verdict === "unplayable") {
          recordPlayFailure({
            api: candidate.cmsSourceApi, playUrl, errorKind: "unplayable",
            attemptId: `resolve-${attemptId}`,
          });
          return "unplayable";
        }
        if (!opts?.deferFallback) addFallback(candidate, via, playUrl);
        return "unknown";
      };

      // ---- 换源池 ----
      const startPool = () => {
        if (!isCurrent() || poolStarted) return;
        poolStarted = true;
        // 换源进度只进诊断日志（界面只转圈）：M=本轮池候选数
        // （已排除当前源与 unsupported/circuit 跳过源、截断 16），
        // 池启动记 0/M，候选逐个落定记 N/M
        const planPool = planSwitchPool(pool);
        const candidates = planPool.candidates;
        poolCandidateTotal = candidates.length;
        candidates.forEach((c) => poolCandidateApis.push(c.api));
        let poolSettled = 0;
        logFeedback(`操作 播放取址 换源进度: 已查 0/${candidates.length} 个源 ${item.title} attempt=${attemptId}`);
        if (pool.length === 0) { poolDone = true; checkAllDone(); return; }
        logFeedback(`操作 播放取址 换源池启动: ${item.title} 候选=${candidates.length}个 attempt=${attemptId}`);
        setPlayerSkeleton((prev) => (prev && prev.attemptId === attemptId && prev.status === "loading" ? { ...prev, phase: "switch" } : prev));
        const poolDeadlineAt = Date.now() + plan.poolBudgetMs;
        later(() => {
          if (!isCurrent()) return;
          if (plan.extendCurrent && !currentDone) {
            // D2：池预算内无赢家不落失败，等当前源延长预算
            poolDone = true;
            poolCtrls.forEach((c) => { try { c.abort(); } catch {} });
            logFeedback(`操作 播放取址 池无赢家延长当前源: ${item.title} attempt=${attemptId}`);
            setPlayerSkeleton((prev) => (prev && prev.attemptId === attemptId && prev.status === "loading" ? { ...prev, phase: "fetch" } : prev));
            return;
          }
          if (trySettleFallback("pool-deadline")) return;
          settle({ kind: "failed", reason: fallbacks.length > 0 ? "all-failed" : "timeout" });
        }, plan.poolBudgetMs);
        let cursor = 0;
        let activeAttempts = 0;
        // bypassSlot：下一波 worker 专用（审查 H1）——首波挂死占满
        // 全局槽时下一波仍真正发出请求，且不 abort 首波；首波 worker
        // 自然取到的后排候选走普通槽。attempt 取消只来自池预算
        // 落定/整轮作废（poolCtrls）
        const attempt = async (src: VideoSource, bypassSlot: boolean, rank: number): Promise<void> => {
          poolInFlightApis.add(src.api);
          const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
          if (ctrl) { poolCtrls.add(ctrl); sourceSwitchControllersRef.current.add(ctrl); }
          const t0 = Date.now();
          let queueWaitMs = 0;
          let interfaceOk = false;
          let attemptStage = "search";
          let attemptOutcome = "no-hit";
          const routeBox: { current: RouteInfo | null } = { current: null };
          try {
            // 第六批①A：探活证据 hit 集表复用——新鲜证据带目标
            // 集地址时不重搜，playable 直接落定、unknown 作
            // fallback、hit-only 重验目标集（trySettleVerified 内）
            const evHit = findProbeEvidenceHit(probeEvidenceRef.current, {
              api: src.api, title: item.title, year: item.year, episode: ep,
            }) as VideoItem | undefined;
            if (evHit && hasTargetEpisodeUrl(evHit, ep) && yearCompatible(item.year, evHit.year)) {
              const ev = evidenceLookupFor(src.api, targetEpisodeUrl(evHit, ep));
              if (ev.action !== "none") {
                interfaceOk = true;
                roundOk += 1;
                const verdict = await trySettleVerified(
                  { ...evHit, cmsSourceApi: src.api, cmsSourceName: src.name },
                  "pool", poolDeadlineAt - Date.now(), ctrl?.signal,
                );
                attemptOutcome = verdict === "settled" ? "winner" : `verify-${verdict}`;
                return;
              }
            }
            // 搜索段不吃满池预算（审查 H1 后半）：timeout 以池截止
            // 为界，list 腿维持 60% 腿帽（挂死候选及时耗尽、不拖满
            // 池预算），回落腿封顶给详情段预留 reserve（池预算 8s
            // 时预留 3s，list 命中后回落挂死详情仍有时间胜出）
            const searchMs = Math.max(1, Math.min(TIMEOUT_SEARCH, poolDeadlineAt - Date.now()));
            const detailReserveMs = Math.min(3000, Math.floor(searchMs * 0.375));
            const d = await searchCmsByTitle(src.api, item.title, searchMs, ctrl?.signal, "interactive", true, (ms) => { queueWaitMs += ms; }, {
              reserveMs: detailReserveMs, bypassSlot,
              // 第六批①D/②：前 4 名 list 超时回落 videolist；
              // 观察档 list 腿帽 2500 探活式准入
              poolRank: rank,
              poolRemainMs: poolDeadlineAt - Date.now(),
              ...(poolInfo.observeApis.has(src.api) ? { listCapMs: OBSERVE_LIST_CAP_MS } : {}),
              onRoute: (info) => { routeBox.current = info; },
            });
            if (!isCurrent()) { attemptOutcome = "superseded"; return; }
            if (String(d?.msg || "").includes("不支持搜索")) { attemptOutcome = "unsupported"; recordHealthFail(src.api, true); return; }
            // 整改 H2：形状错误不记 Ok（与搜索/豆瓣口径统一），
            // 记硬失败候选（整轮有成功才落账，settle 统一处理）
            if (isShapeBrokenList(d) || d?.__lunaShapeError) {
              attemptOutcome = "shape-error";
              pendingFails.push(src.api);
              return;
            }
            // M2：搜索接口成功即记 ok 清 fails（无命中/缺目标集是
            // 内容缺失，不记源失败），与搜索/豆瓣查源口径统一
            interfaceOk = true;
            roundOk += 1;
            recordHealthOk(src.api, Math.max(0, Date.now() - t0 - queueWaitMs), true);
            const hits = sanitizeCmsList(d?.list).filter((v: any) => {
              const name = String(v?.vod_name || "").trim();
              const exact = name === item.title.trim() || normalizeTitle(name) === normalizeTitle(item.title);
              return exact && yearCompatible(item.year, v?.vod_year);
            });
            for (const hit of hits) {
              if (!isCurrent()) return;
              // 日志段按当前命中重置（审查 L4）：前一命中详情失败后
              // 本命中搜索胜出不得误记 detail/winner
              attemptStage = "search";
              const candidate = mapCmsVod(hit, src.name, src.api, src.detailUrl || "");
              if (hasTargetEpisodeUrl(candidate, ep)) {
                const verdict = await trySettleVerified(candidate, "pool", poolDeadlineAt - Date.now(), ctrl?.signal);
                attemptOutcome = verdict === "settled" ? "winner" : `verify-${verdict}`;
                if (verdict === "settled" || !isCurrent()) return;
                continue;
              }
              // 已知集表缺目标集即内容缺失，不补查详情冒充/空耗预算；
              // 集表未知（无地址）才补查详情确认目标集
              if ((candidate.episodeUrls || []).length > 0) continue;
              attemptStage = "detail";
              const remain = poolDeadlineAt - Date.now();
              if (remain <= 0) { attemptOutcome = "budget-exhausted"; return; }
              const detail = await fetchCmsDetail(candidate, remain, ctrl?.signal, undefined, () => { interfaceOk = true; }, "interactive", { bypassSlot });
              if (!isCurrent() || !detail) continue;
              const enriched = enrichCmsVod(candidate, detail, lang);
              if (hasTargetEpisodeUrl(enriched, ep)) {
                const verdict = await trySettleVerified(enriched, "pool", poolDeadlineAt - Date.now(), ctrl?.signal);
                attemptOutcome = verdict === "settled" ? "winner" : `verify-${verdict}`;
                if (verdict === "settled" || !isCurrent()) return;
              }
            }
          } catch (e: any) {
            attemptOutcome = e?.name === "AbortError" && !isPureTimeoutError(e) ? "aborted" : "fail";
            if (!isCurrent() || (e?.name === "AbortError" && !isPureTimeoutError(e))) return;
            // M2：接口已成功过（搜索/详情任一）不再记源失败；
            // 第六批②纯超时记 slow+streak，硬失败才进熔断账
            if (!interfaceOk && isPureTimeoutError(e)) {
              pendingTimeouts.push({ api: src.api, ms: Math.max(0, Date.now() - t0 - queueWaitMs) });
            } else if (!interfaceOk && !isProxyNetworkError(e)) pendingFails.push(src.api);
          } finally {
            poolInFlightApis.delete(src.api);
            poolSettledApis.add(src.api);
            // 池 attempt 脱敏日志（方案 §3.6）：只记源名/段/耗时/结果，
            // 不记接口地址与播放地址（可能含 token）
            const routeInfo = routeBox.current;
            const legsText = routeInfo
              ? ` 路由=${routeInfo.route} 腿=${routeInfo.legs.map((l) => `${l.stage ? `${l.stage}:` : ""}${l.route}:${Math.round(l.ms)}ms/${l.outcome}${l.errorKind ? `/${l.errorKind}` : ""}`).join(",")}`
              : " 路由=unknown";
            logFeedback(`操作 播放取址 池候选: 源=${src.name} 段=${attemptStage} 结果=${attemptOutcome} 耗时=${Date.now() - t0}ms 排队=${Math.round(queueWaitMs)}ms${legsText} attempt=${attemptId}`);
            // 落定计数（赢家已 settle/返回取消后迟到不计数、不复活）
            if (isCurrent()) {
              poolSettled += 1;
              poolSettledTotal = poolSettled;
              logFeedback(`操作 播放取址 换源进度: 已查 ${poolSettled}/${candidates.length} 个源 attempt=${attemptId}`);
              recheckFallbackViable();
            }
            if (ctrl) { poolCtrls.delete(ctrl); sourceSwitchControllersRef.current.delete(ctrl); }
          }
        };
        // 整改 M1：首波只跑主档（观察档下一波节拍启动，不
        // 补满首波陪跑）；worker 以 indexLimit 守波次边界，
        // 首波 worker 落定后不自然滑入观察档。整改轮2
        // Medium-1：worker 数与 indexLimit 分离——主档>4 时
        // 边界=主档末，worker 空闲立即补位后排主档不闲等
        // 下一波；观察档仍在边界外
        const firstWaveWorkers = poolFirstWaveCount({
          mainCount: poolInfo.mainCount, candidateCount: candidates.length,
        });
        const firstWaveIndexLimit = poolFirstWaveIndexLimit({
          mainCount: poolInfo.mainCount, candidateCount: candidates.length,
        });
        const worker = async (bypassSlot: boolean, indexLimit: number = candidates.length) => {
          while (cursor < Math.min(indexLimit, candidates.length) && isCurrent()) {
            const startIndex = cursor++;
            activeAttempts += 1;
            try {
              await attempt(candidates[startIndex], bypassSlot, startIndex);
            } finally {
              activeAttempts -= 1;
            }
          }
          // 全部候选已启动且无在途 attempt 才算池落定（含下一波
          // worker 在途时首波 worker 先退出不得误报 poolDone）
          if (isCurrent() && cursor >= candidates.length && activeAttempts === 0) {
            poolDone = true;
            checkAllDone();
          }
        };
        // 第六批①D：worker 8→4；整改 M1 首波只跑主档
        for (let i = 0; i < firstWaveWorkers; i++) void worker(false, firstWaveIndexLimit);
        // 下一波启动（审查 H1）：hedge 窗口内不 abort 首波也不扇出；
        // 节拍到点后额外 worker 走槽位旁路启动剩余候选（观察档/
        // 首波全忙时的后排主档），池启动后 3s 内真正发出请求。
        // 定时器登记 later，落定/作废统一清理；补位已排空时
        // remaining<=0 显式返回不空转 spawn（整改轮2 Low-1）
        if (candidates.length > firstWaveWorkers) {
          later(() => {
            if (!isCurrent()) return;
            const remaining = candidates.length - cursor;
            if (remaining <= 0) return;
            for (let i = 0; i < Math.min(POOL_WORKERS, remaining); i++) void worker(true);
          }, POOL_NEXT_WAVE_MS);
        }
      };

      // ---- 当前源 / 手动选源腿 ----
      const runCurrent = async () => {
        const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
        if (ctrl) sourceSwitchControllersRef.current.add(ctrl);
        const t0 = Date.now();
        // M2：接口成功（搜索/详情任一腿回 JSON）即记 ok 一次，内容
        // 缺失（无此片/缺目标集）不记失败；全腿网络失败才记失败账
        let interfaceOk = false;
        let healthOkRecorded = false;
        const healthApi = mode === "manual-source" && intent.manualSource && !intent.manualHit
          ? intent.manualSource.api
          : (intent.manualHit || item).cmsSourceApi;
        const markInterfaceOk = (searchOk = false) => {
          interfaceOk = true;
          if (!healthOkRecorded && healthApi) {
            healthOkRecorded = true;
            recordHealthOk(healthApi, Math.max(0, Date.now() - t0), searchOk);
            roundOk += 1;
          }
        };
        try {
          let winner: VideoItem | null = null;
          // 第六批①B 并行验预落定结果（winner 流复用不重验）
          let preVerdict: "settled" | "unplayable" | "unknown" | "excluded" | null = null;
          if (mode === "manual-source" && intent.manualSource && !intent.manualHit) {
            const src = intent.manualSource;
            const d = await searchCmsByTitle(src.api, item.title, plan.currentBudgetMs, ctrl?.signal);
            if (!isCurrent()) return;
            if (String(d?.msg || "").includes("不支持搜索")) { recordHealthFail(src.api, true); interfaceOk = true; }
            // 整改 H2：形状错误不记 Ok（四处口径统一）
            else if (isShapeBrokenList(d) || d?.__lunaShapeError) { pendingFails.push(src.api); }
            else markInterfaceOk(true);
            const hit = sanitizeCmsList(d?.list).find((v: any) => {
              const name = String(v?.vod_name || "").trim();
              return (name === item.title.trim() || normalizeTitle(name) === normalizeTitle(item.title))
                && yearCompatible(item.year, v?.vod_year);
            });
            if (hit) {
              const candidate = mapCmsVod(hit, src.name, src.api, src.detailUrl || "");
              // 手动选源补详情 enrich（简介/集数元信息，旧行为）；详情
              // 为空即取址失败落失败态，不拿搜索结果地址冒充成功
              const remain = plan.currentBudgetMs - (Date.now() - t0);
              const detail = remain > 0 ? await fetchCmsDetail(candidate, remain, ctrl?.signal, undefined, markInterfaceOk) : null;
              if (detail) {
                const enriched = enrichCmsVod(candidate, detail, lang);
                if (hasTargetEpisodeUrl(enriched, ep)) winner = enriched;
              }
            }
          } else {
            const target = intent.manualHit || item;
            const budget = mode === "manual-source" ? plan.currentBudgetMs : detailDeadlineMs;
            // 第六批①A：条目集表被剥（历史）但探活证据 hit 有
            // 目标集且 playable 实证——直接落定不取详情
            if (mode !== "manual-source" && !hasTargetEpisodeUrl(target, ep) && target.cmsSourceApi) {
              const evHit = findProbeEvidenceHit(probeEvidenceRef.current, {
                api: target.cmsSourceApi, title: item.title, year: item.year, episode: ep,
              }) as VideoItem | undefined;
              if (evHit && hasTargetEpisodeUrl(evHit, ep)
                && evidenceLookupFor(target.cmsSourceApi, targetEpisodeUrl(evHit, ep)).action === "settle") {
                const verdict = await trySettleVerified(
                  { ...evHit, cmsSourceApi: target.cmsSourceApi, cmsSourceName: target.cmsSourceName },
                  "current", budget, ctrl?.signal,
                );
                if (verdict === "settled" || !isCurrent()) { currentDone = true; return; }
              }
            }
            const legPlan = mode === "manual-source"
              ? { mode: "serial" as const, verifyNow: false, waitDetail: true }
              : planCurrentLeg({ hasEpisodeUrl: hasTargetEpisodeUrl(target, ep) });
            if (!legPlan.verifyNow) {
              // 无集表串行不回归：详情回集表再验
              const v = await fetchCmsDetail(target, budget, ctrl?.signal, undefined, markInterfaceOk);
              if (!isCurrent()) return;
              if (v) {
                const enriched = enrichCmsVod(target, v, lang);
                if (hasTargetEpisodeUrl(enriched, ep)) winner = enriched;
              }
            } else {
              // 第六批①B 并行验：验可播与详情刷新并行，playable
              // 先落定不等详情；详情回新地址旧验作废验新地址；
              // unknown 等详情同地址才进 fallback（不抢跑）
              let staleVerify = false;
              const detailP = fetchCmsDetail(target, budget, ctrl?.signal, undefined, () => { if (!staleVerify) markInterfaceOk(); })
                .then((v) => ({ v, error: null as any }), (error) => ({ v: null, error }));
              const verifyP = trySettleVerified(
                target, "current", Math.max(300, budget - (Date.now() - t0)), ctrl?.signal,
                { deferFallback: true, isStale: () => staleVerify },
              );
              const raced = await Promise.race([verifyP, detailP.then(() => null)]);
              if (raced === "settled" || !isCurrent()) { currentDone = true; return; }
              // 整改 M4：并行验 unplayable/excluded 立即启池，
              // 不等详情刷新（详情新地址机会让给池竞速，旧地址
              // 已实证不可播/熔断，罚站等详情拖慢换源）
              if (raced === "unplayable" || raced === "excluded") {
                staleVerify = true;
                currentDone = true;
                if (!poolStarted && plan.poolDelayMs !== Infinity) startPool();
                if (pool.length === 0) {
                  if (!trySettleFallback("current-leg")) {
                    settle({ kind: "failed", reason: "all-failed" });
                  }
                  return;
                }
                recheckFallbackViable();
                checkAllDone();
                return;
              }
              const detailRes = await detailP;
              if (!isCurrent()) return;
              if (detailRes.error) {
                const vr = raced ?? await verifyP;
                if (vr === "settled" || !isCurrent()) { currentDone = true; return; }
                if (vr === "unknown") addFallback(target, "current", targetEpisodeUrl(target, ep));
                throw detailRes.error;
              }
              const enriched = detailRes.v ? enrichCmsVod(target, detailRes.v, lang) : null;
              if (enriched && hasTargetEpisodeUrl(enriched, ep)) {
                const addressChanged = targetEpisodeUrl(enriched, ep) !== targetEpisodeUrl(target, ep);
                if (addressChanged) {
                  staleVerify = true;
                  const decision = parallelVerifyDecision({
                    verdict: "playable", addressChanged: true,
                    generation: gen, currentGeneration: sourceSwitchGenRef.current,
                  });
                  logFeedback(`操作 播放取址 并行验作废: 原因=详情新地址 decision=${decision.action} attempt=${attemptId}`);
                  winner = enriched;
                } else {
                  winner = enriched;
                  const vr = raced ?? await verifyP;
                  if (vr === "settled" || !isCurrent()) { currentDone = true; return; }
                  preVerdict = vr;
                  if (vr === "unknown") addFallback(enriched, "current", targetEpisodeUrl(enriched, ep));
                }
              } else {
                const vr = raced ?? await verifyP;
                if (vr === "settled" || !isCurrent()) { currentDone = true; return; }
                if (vr === "unknown") {
                  winner = target;
                  preVerdict = "unknown";
                  addFallback(target, "current", targetEpisodeUrl(target, ep));
                }
              }
            }
          }
          if (!isCurrent()) return;
          if (winner) {
            markInterfaceOk();
            // 当前源腿同样验可播（初始源罚站主因）；unknown 留
            // fallback 等池验过赢家，unplayable/排除立即启池
            const verdict = preVerdict ?? await trySettleVerified(
              winner, mode === "manual-source" ? "manual" : "current",
              Math.max(300, detailDeadlineMs - (Date.now() - t0)), ctrl?.signal,
            );
            if (verdict === "settled" || !isCurrent()) { currentDone = true; return; }
            currentDone = true;
            if (!poolStarted && plan.poolDelayMs !== Infinity) startPool();
            if (mode === "manual-source" || pool.length === 0) {
              if (!trySettleFallback("current-leg")) {
                settle({ kind: "failed", reason: "all-failed" });
              }
              return;
            }
            checkAllDone();
            return;
          }
          currentDone = true;
          // M2：接口成功但无目标集已记 ok，不进失败账
          if (!interfaceOk && healthApi) pendingFails.push(healthApi);
          if (pool.length === 0 && mode !== "manual-source") { settle({ kind: "failed", reason: "no-candidate" }); return; }
          // 当前源先失败不等对冲延迟，立即启动换源池
          if (!poolStarted && plan.poolDelayMs !== Infinity) startPool();
          if (mode === "manual-source") { settle({ kind: "failed", reason: "all-failed" }); return; }
          checkAllDone();
        } catch (e: any) {
          if (!isCurrent() || (e?.name === "AbortError" && !isPureTimeoutError(e))) return;
          currentDone = true;
          // M2：任一腿接口成功过已记 ok；手动选源失败记手动源不记当前源
          // 第六批②：纯超时记 slow+streak，硬失败才进熔断账
          if (!interfaceOk && healthApi && isPureTimeoutError(e)) {
            pendingTimeouts.push({ api: healthApi, ms: Math.max(0, Date.now() - t0) });
          } else if (!interfaceOk && healthApi && !isProxyNetworkError(e)) pendingFails.push(healthApi);
          if (pool.length === 0 && mode !== "manual-source") {
            if (!trySettleFallback("current-leg-error")) settle({ kind: "failed", reason: "no-candidate" });
            return;
          }
          if (!poolStarted && plan.poolDelayMs !== Infinity) startPool();
          if (mode === "manual-source") {
            if (!trySettleFallback("current-leg-error")) settle({ kind: "failed", reason: "all-failed" });
            return;
          }
          checkAllDone();
        } finally {
          if (ctrl) sourceSwitchControllersRef.current.delete(ctrl);
        }
      };

      if (mode === "manual-source") {
        later(() => settle({ kind: "failed", reason: "timeout" }), plan.currentBudgetMs);
        void runCurrent();
        return;
      }
      if (plan.useCurrent) void runCurrent();
      if (plan.poolDelayMs === 0) startPool();
      else if (plan.poolDelayMs !== Infinity) later(startPool, plan.poolDelayMs);
      else if (!plan.useCurrent) settle({ kind: "failed", reason: "no-candidate" });
      // retry 延长总封顶：当前源预算到仍未落定落超时失败态
      if (plan.extendCurrent) {
        later(() => {
          if (!trySettleFallback("extend-deadline")) {
            settle({ kind: "failed", reason: fallbacks.length > 0 ? "all-failed" : "timeout" });
          }
        }, detailDeadlineMs);
      }
    },
    [beginSourceSwitch, fastestSourcePoolInfo, launchPlayer, recordHealthFail, recordHealthOk, recordHealthSlow, recordPlayFailure, recordPlayOk, isProxyNetworkError, abortSourceSwitchControllers, registerResolverTimer, unregisterResolverTimer, clearResolverTimers, showToast, t, sourceProbes, networkProxy.hls, lang, videoSources, adultFilter, hideAdultSource],
  );

  // CMS 条目播放（auto）：当前源先行、慢/失败自动换源池
  const playCmsItem = useCallback(
    (item: VideoItem, ep = 1, resumeSeconds = 0, origin: ResolveOrigin = "browse", mode: ResolveMode = "auto", busyAction?: PlaybackBusyAction) => {
      resolvePlayback({ item, ep, resumeSeconds, origin, mode, busyAction });
    },
    [resolvePlayback],
  );
  const playItemWithDetail = useCallback(
    (item: VideoItem, ep: number) => {
      // 整改 H2：CMS 条目（详情缓存集表/继续观看等）一律走
      // resolver（当前源腿验可播+熔断复核+池兜底），健康源也
      // 不直开绕过验可播；仅非 CMS 条目（直播/导入直链）直开
      if (item && item.cmsId && item.cmsSourceApi) {
        const plan = planDirectOpen({
          api: item.cmsSourceApi, playUrl: targetEpisodeUrl(item, ep),
          ledger: Object.fromEntries(sourceHealthRef.current), now: Date.now(),
        });
        if (plan.action === "resolve") {
          playCmsItem(item, ep);
          return;
        }
      }
      launchPlayer(item, ep);
    },
    [playCmsItem, launchPlayer],
  );
  // 切换最快源（失败页手动/播放器错误层）：池排除当前源立即启动，池预算 8 秒截止
  const switchFastestSource = useCallback(
    (item: VideoItem, ep: number, resumeSeconds: number, origin: ResolveOrigin = "browse", busyAction?: PlaybackBusyAction) => {
      resolvePlayback({ item, ep, resumeSeconds, origin, mode: "switch-fastest", busyAction });
    },
    [resolvePlayback],
  );

  // 骨架失败动作统一受理（P3）：点击先记日志再判定；受理置 busy 进
  // loading，拒绝不置 busy 给可见落态+拒绝日志；连点同 attempt 只
  // 受理一次；返回永可达。
  const onSkeletonAction = useCallback(
    (action: PlaybackFailureAction) => {
      const sk = playerSkeleton;
      if (!sk) return;
      const label = action === "retry" ? "重试点击" : action === "switch" ? "切换最快源点击" : "返回点击";
      if (sk.status === "failed") {
        const poolSize = action === "switch" ? planSwitchPool(fastestSourcePool(sk.item)).candidates.length : undefined;
        logFeedback(`操作 播放失败 ${label}: ${sk.item.title} 第${sk.ep}集 origin=${sk.origin} attempt=${sk.attemptId}${poolSize !== undefined ? ` 候选池=${poolSize}个` : ""}`);
      } else {
        logFeedback(`操作 播放取址 ${label}: ${sk.item.title} 第${sk.ep}集 origin=${sk.origin} attempt=${sk.attemptId}`);
      }
      if (action === "back") { closeSkeleton(); return; }
      if (sk.status !== "failed") {
        logFeedback(`操作 播放失败 点击被拒绝: 动作=${action} 原因=取址中 attempt=${sk.attemptId}`);
        return;
      }
      if (resolveBusyAttemptRef.current === sk.attemptId) {
        logFeedback(`操作 播放失败 点击被拒绝: 动作=${action} 原因=连点 attempt=${sk.attemptId}`);
        return;
      }
      if (action === "switch" && fastestSourcePool(sk.item).length === 0) {
        logFeedback(`操作 播放失败 点击被拒绝: 动作=切换 原因=无其他可用源 attempt=${sk.attemptId}`);
        showToast(t("noOtherSource"));
        return;
      }
      if (action === "retry" && (!sk.item.cmsId || !sk.item.cmsSourceApi)) {
        logFeedback(`操作 播放失败 点击被拒绝: 动作=重试 原因=条目无效 attempt=${sk.attemptId}`);
        showToast(t("sourceNoPlayUrl"));
        return;
      }
      resolveBusyAttemptRef.current = sk.attemptId;
      if (action === "retry") playCmsItem(sk.item, sk.ep, sk.resumeSeconds, sk.origin, "retry", "retry");
      else switchFastestSource(sk.item, sk.ep, sk.resumeSeconds, sk.origin, "switch");
    },
    [playerSkeleton, fastestSourcePool, closeSkeleton, playCmsItem, switchFastestSource, showToast, t],
  );
  const closePlayer = useCallback(() => {
    invalidateSourceSwitch();
    setActivePlayerItem(null);
  }, [invalidateSourceSwitch]);
  // 播放器就绪后才关详情（取详情期间详情承接，不闪首页）
  const activePlayerId = activePlayerItem?.id;
  useEffect(() => {
    if (activePlayerId) setActiveDetailItem(null);
  }, [activePlayerId]);
  // 直播频道点按：以直播模式开播放器（隐藏选集/上下集，不写历史）
  const launchLivePlayer = useCallback(
    (ch: LiveChannel & { sourceId?: string; sourceName?: string }) => {
      launchPlayer(
        {
          id: `live-${ch.sourceId || "src"}-${ch.url}`,
          title: ch.name,
          poster: ch.logo || "",
          category: "直播",
          rating: "",
          year: "",
          currentUpdate: ch.group || "",
          description: "",
          episodes: 1,
          currentEpisode: 1,
          videoUrl: ch.url,
          cmsSourceName: ch.sourceName || "",
        } as VideoItem,
        1,
      );
    },
    [launchPlayer],
  );
  // 直播最近记录（按 m3u 去重，封顶 14 条）
  const recordLiveRecent = useCallback((ch: LiveChannel) => {
    markPersistExplicit(K_LIVE_RECENT);
    setLiveRecent((prev) => [{ name: ch.name, m3u: ch.url, logo: ch.logo || "", group: ch.group || "" }, ...prev.filter((x: any) => x.m3u !== ch.url)].slice(0, 14));
  }, [markPersistExplicit]);
  // 直播频道点按：记最近 + 开播放器（首页直播行与源管理页共用）
  const playLiveChannel = useCallback(
    (ch: LiveChannel & { sourceId?: string; sourceName?: string }) => {
      recordLiveRecent(ch);
      launchLivePlayer(ch);
    },
    [recordLiveRecent, launchLivePlayer],
  );
  // 播放器内换源（手动选源/报错自动切源）：统一走 resolver
  // manual-source 模式，立即进骨架、8 秒截止、失败落失败态；
  // origin=player 返回回旧播放器，player-failed 返回退出播放链
  const switchPlayerSource = useCallback(
    (src: VideoSource, resumeSeconds = 0, fromFailed = false) => {
      const cur = activePlayerItem;
      if (!cur) return;
      if (isCurrentSource(src, cur)) return;
      const probeHit = sourceProbes[src.id];
      resolvePlayback({
        item: cur, ep: selectedEpisode, resumeSeconds,
        origin: fromFailed ? "player-failed" : "player",
        mode: "manual-source", manualSource: src,
        manualHit: probeHit && probeHit.status === "ok" && probeHit.hit && isProbeFresh(probeHit) && probeHitOk(cur, probeHit.hit, selectedEpisode) ? probeHit.hit : undefined,
      });
    },
    [activePlayerItem, sourceProbes, selectedEpisode, resolvePlayback],
  );
  // 骨架三回调接线（整改1 UI 契约）：资源抽屉手动选源、全屏横竖
  // 切换、下方选集格取址；均记点击日志，不做假控件
  const openSkeletonSources = useCallback(() => {
    const sk = playerSkeleton;
    if (!sk) return;
    logFeedback(`操作 播放骨架 资源点击: ${sk.item.title} 第${sk.ep}集 status=${sk.status} attempt=${sk.attemptId}`);
    if (sk.item.title) probeSourcesByTitle(sk.item.title);
    setSkeletonSourcesOpen(true);
  }, [playerSkeleton, probeSourcesByTitle]);
  const pickSkeletonSource = useCallback(
    (src: VideoSource) => {
      const sk = playerSkeleton;
      // 第四批双层守卫：无此资源/当前源不进播放尝试（抽屉已 disabled）
      if (!sourcePickable(sourceProbes[src.id], !!sk && isCurrentSource(src, sk.item))) return;
      setSkeletonSourcesOpen(false);
      if (!sk) return;
      logFeedback(`操作 播放骨架 手动选源: ${sk.item.title} 第${sk.ep}集 源=${src.name} attempt=${sk.attemptId}`);
      const probeHit = sourceProbes[src.id];
      resolvePlayback({
        item: sk.item, ep: sk.ep, resumeSeconds: sk.resumeSeconds,
        origin: sk.origin, mode: "manual-source", manualSource: src,
        manualHit: probeHit && probeHit.status === "ok" && probeHit.hit && isProbeFresh(probeHit) && probeHitOk(sk.item, probeHit.hit, sk.ep) ? probeHit.hit : undefined,
      });
    },
    [playerSkeleton, sourceProbes, resolvePlayback],
  );
  const toggleSkeletonLandscape = useCallback(() => {
    const sk = playerSkeleton;
    logFeedback(`操作 播放骨架 全屏点击: ${sk?.item.title || ""} attempt=${sk?.attemptId ?? 0}`);
    orientationController.toggle("skeleton-toggle");
  }, [playerSkeleton]);
  const selectSkeletonEpisode = useCallback(
    (ep: number) => {
      const sk = playerSkeleton;
      if (!sk) return;
      logFeedback(`操作 播放骨架 选集点击: ${sk.item.title} 第${ep}集 attempt=${sk.attemptId}`);
      const resume = ep === sk.ep ? sk.resumeSeconds : 0;
      // 整改 H2：骨架选集 CMS 条目同样走 resolve 验可播/熔断复核，
      // 缓存集表有目标集也不直开；非 CMS 直开
      if (hasTargetEpisodeUrl(sk.item, ep) && !(sk.item.cmsId && sk.item.cmsSourceApi)) {
        setSkeletonSourcesOpen(false);
        launchPlayer(sk.item, ep, resume);
        return;
      }
      resolvePlayback({ item: sk.item, ep, resumeSeconds: resume, origin: sk.origin, mode: "auto" });
    },
    [playerSkeleton, launchPlayer, resolvePlayback],
  );
  // 骨架相关推荐点卡（整改2）：同 Player 相关推荐语义——关骨架/旧
  // 播放器并作废在途取址，再开该片详情（迟到取址不抢页面）
  const openSkeletonRelated = useCallback(
    (it: VideoItem) => {
      const sk = playerSkeleton;
      logFeedback(`操作 播放骨架 相关推荐点击: ${it.title} from=${sk?.item.title || ""} attempt=${sk?.attemptId ?? 0}`);
      closeSkeleton();
      setActivePlayerItem(null);
      openCmsDetail(it);
    },
    [playerSkeleton, closeSkeleton, openCmsDetail],
  );
  // 骨架横屏适应/填充（整改2）：同 Player setAspect 落盘口径，
  // 取址期切换起播即生效
  const toggleSkeletonAspect = useCallback(() => {
    const next = aspect === "fill" ? "fit" : "fill";
    logFeedback(`操作 播放骨架 适应填充点击: ${aspect}->${next} attempt=${playerSkeleton?.attemptId ?? 0}`);
    explicitSetter(K_PLAYBACK_SETTINGS, setAspect)(next);
  }, [aspect, playerSkeleton, explicitSetter]);

  // 追剧切换（id 列表落盘，与原型格式一致）。添加时把条目本体存入本地条目库，
  // 保证只点爱心、从未播放的追剧导出时也有全量条目，不再只剩字符串 ID。
  const toggleWatchlist = useCallback(
    (id: string, item?: VideoItem) => {
      markPersistExplicit(K_WATCHLIST, K_IMPORTED_ITEMS);
      const idx = myWatchlist.indexOf(id);
      const adding = idx < 0;
      // 中央反馈日志（整改轮1）：详情/播放器/骨架等直传 toggleWatchlist
      // 的入口此前无日志，长按入口的页面日志已收敛到此处防双记
      logFeedback(`操作 ${adding ? "加入追剧添加" : "取消追剧移除"}: ${item?.title || id}`);
      if (adding && item && item.id === id) {
        setImportedItems((items) => {
          const byId = new Map(items.map((x: any) => [x.id, x]));
          byId.set(id, item);
          return [...byId.values()].slice(-200);
        });
      }
      setMyWatchlist((prev) => (adding ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter((x) => x !== id)));
      if (adding) {
        // 加入记集数快照+原源（没看过也能报更新的基准）
        setWatchlistEntries((prev) => prev.some((e) => e.id === id) ? prev : [...prev, {
          id,
          snapshotEpisodes: typeof item?.episodes === "number" && item.episodes >= 1 ? Math.floor(item.episodes) : 0,
          addedAt: Date.now(),
          ...(item?.cmsSourceApi ? { sourceApi: item.cmsSourceApi } : {}),
        }]);
        showToast(t("addedWatchlist"));
      } else {
        const removedEntry = watchlistEntries.find((e) => e.id === id);
        setWatchlistEntries((prev) => prev.filter((e) => e.id !== id));
        showToast(t("removedWatchlist"), "info", { label: t("undoAction"), onPress: () => {
          logFeedback(`操作 撤销取消追剧 undo: ${item?.title || id}`);
          setMyWatchlist((prev) => restoreAt(prev, id, idx, (x) => x));
          if (removedEntry) setWatchlistEntries((prev) => prev.some((e) => e.id === id) ? prev : [...prev, removedEntry]);
        } });
      }
    },
    [showToast, t, myWatchlist, watchlistEntries, markPersistExplicit],
  );

  // 历史身份查找：合并后条目 id 以最近源为准，旧源条目 id 查不到时
  // 按规范化片名+年份兼容回落（同片不同入口续播不丢）
  const findHistoryEntry = useCallback((target: VideoItem) => {
    // 整改 Low：同名多版同源优先、异年无证据不猜（storage 纯函数）
    return findHistoryEntryIn(watchHistory, target);
  }, [watchHistory]);

  // 播放器历史回调：进度（Player 内已节流）/ 播完标记 / 换集
  const onPlayerProgress = useCallback(
    (pct: number, current: number, minutesLeft: number) => {
      const pid = activePlayerItem?.id;
      if (!pid) return;
      const now = Date.now();
      setWatchHistory((prev) => {
        const entry = prev.find((i) => i.id === pid);
        if (!entry) return prev;
        const next = {
          ...entry,
          progress: pct,
          lastPositionSeconds: current,
          watchedAt: now,
          timeLeft: (entry.episodes || 1) > 1 ? tf("epMinutesLeft", { v0: entry.currentEpisode || 1, v1: minutesLeft }) : tf("minutesLeft", { v0: minutesLeft }),
        };
        return prev.map((i) => (i.id === pid ? next : i));
      });
    },
    [activePlayerItem?.id, tf],
  );
  const onPlayerEndedMark = useCallback(() => {
    const pid = activePlayerItem?.id;
    if (!pid) return;
    setWatchHistory((prev) => prev.map((i) => (i.id === pid ? { ...i, progress: 100, timeLeft: t("finishedWatching") } : i)));
  }, [activePlayerItem?.id, t]);
  const onPlayerEpisodePlayed = useCallback(
    (ep: number) => {
      const pid = activePlayerItem?.id;
      if (!pid) return;
      setWatchHistory((prev) =>
        prev.map((i) =>
          i.id === pid
            ? { ...i, currentEpisode: ep, progress: 0, lastPositionSeconds: 0, watchedAt: Date.now(), timeLeft: (i.episodes || 1) > 1 ? tf("epJustStarted", { v0: ep }) : t("justStarted") }
            : i,
        ),
      );
    },
    [activePlayerItem?.id, t, tf],
  );

  // 打开详情时预探测（多源时），源卡摘要与抽屉直接用
  useEffect(() => {
    if (activeDetailItem && activeDetailItem.title && videoSources.filter((x) => x.enabled).length > 1) probeSourcesByTitle(activeDetailItem.title);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只随详情条目 id 变化预探测一次；activeDetailItem 同 id enrich 回填、videoSources 增删或 probeSourcesByTitle 随源池/过滤口径换引用时补入都会在详情打开期间重复探活，标题与启用源数取打开时刻快照
  }, [activeDetailItem?.id]);



  // 启动加载：声明、语言、源、历史、豆瓣与推荐设置
  // §A1 每键独立超时落定（settled-ok/failed），迟到结果丢弃不
  // 覆盖；全部落定后有 failed 为 partial 否则 ready。
  // CR-20270102 分级超时：大键（历史/源/缓存等数组与大 JSON）
  // 8 秒有界、小键 2.5 秒不变——34 键并发读时大键易被 2.5 秒
  // 误杀落 partial；渐进落定任一失败即 partial，pending 大键
  // 落盘守卫护存量。失败键名落定即进诊断日志。
  // 初载与失败重试共用 applySections 按键合并，防两套赋值漂移
  useEffect(() => {
    let cancelled = false;
    let retryBusy = false;
    setStorageFailHandler(() => showToast(tr(resolveLang("system"), "storageFullToast")));
    type LoadEntry = { key: string; read: () => Promise<{ value: any; ok: boolean; error?: string; ms?: number }>; fallback: any };
    type LoadResult = { value: any; ok: boolean; error?: string; ms?: number };
    const prefsFallback = { autoPlay: false, subtitles: true, quality: "1080P", loopSingle: false, speed: 1.0, aspect: "fit" };
    const loadEntries: LoadEntry[] = [
      { key: K_DISCLAIMER, read: () => readItem(K_DISCLAIMER), fallback: null },
      { key: LANG_STORAGE_KEY, read: () => readItem(LANG_STORAGE_KEY), fallback: null },
      { key: K_VIDEO_SOURCES, read: () => loadJsonArrayResult(K_VIDEO_SOURCES), fallback: [] },
      { key: K_LIVE_SOURCES, read: () => loadJsonArrayResult(K_LIVE_SOURCES), fallback: [] },
      { key: K_WATCH_HISTORY, read: () => loadJsonArrayResult(K_WATCH_HISTORY), fallback: [] },
      { key: K_WATCHLIST, read: () => loadJsonArrayResult(K_WATCHLIST), fallback: [] },
      { key: K_SEARCH_HISTORY, read: () => loadJsonArrayResult(K_SEARCH_HISTORY), fallback: [] },
      { key: K_RECOMMEND_SETTINGS, read: () => readItem(K_RECOMMEND_SETTINGS), fallback: null },
      { key: K_DOUBAN_ENDPOINT, read: () => readItem(K_DOUBAN_ENDPOINT), fallback: null },
      { key: K_DOUBAN_DISPLAY_TYPE, read: () => readItem(K_DOUBAN_DISPLAY_TYPE), fallback: null },
      { key: K_DOUBAN_MOVIE_TAGS, read: () => loadJsonArrayResult(K_DOUBAN_MOVIE_TAGS), fallback: [] },
      { key: K_DOUBAN_TV_TAGS, read: () => loadJsonArrayResult(K_DOUBAN_TV_TAGS), fallback: [] },
      { key: K_PLAYBACK_SETTINGS, read: () => loadPlaybackPrefsResult(), fallback: prefsFallback },
      { key: K_SUBTITLE_URL, read: () => readItem(K_SUBTITLE_URL), fallback: null },
      { key: K_GESTURE_HINT_COUNT, read: () => readItem(K_GESTURE_HINT_COUNT), fallback: null },
      { key: K_THEME_MODE, read: () => readItem(K_THEME_MODE), fallback: null },
      { key: K_AUTO_SKIP, read: () => readItem(K_AUTO_SKIP), fallback: null },
      { key: K_RECENT_SUBTITLE_URLS, read: () => loadJsonArrayResult(K_RECENT_SUBTITLE_URLS), fallback: [] },
      { key: K_NETWORK_PROXY, read: () => readItem(K_NETWORK_PROXY), fallback: null },
      { key: K_NETWORK_PROXY_BACKUP, read: () => readItem(K_NETWORK_PROXY_BACKUP), fallback: null },
      { key: K_SOURCE_ROUTES, read: () => readItem(K_SOURCE_ROUTES), fallback: null },
      { key: K_ACCESS_LOCK, read: () => readItem(K_ACCESS_LOCK), fallback: null },
      { key: K_QOS_ENABLED, read: () => readItem(K_QOS_ENABLED), fallback: null },
      { key: K_QOS_STATS, read: () => readItem(K_QOS_STATS), fallback: null },
      { key: K_LIVE_FAVORITES, read: () => loadJsonArrayResult(K_LIVE_FAVORITES), fallback: [] },
      { key: K_LIVE_RECENT, read: () => loadJsonArrayResult(K_LIVE_RECENT), fallback: [] },
      { key: K_IMPORTED_ITEMS, read: () => loadJsonArrayResult(K_IMPORTED_ITEMS), fallback: [] },
      { key: K_TVBOX_SUBS, read: () => loadJsonArrayResult(K_TVBOX_SUBS), fallback: [] },
      { key: K_CMS_CLASSES, read: () => readItem(K_CMS_CLASSES), fallback: null },
      { key: K_SOURCE_HEALTH, read: () => readItem(K_SOURCE_HEALTH), fallback: null },
      { key: K_CATEGORY_CACHE, read: () => readItem(K_CATEGORY_CACHE), fallback: null },
      { key: K_LATEST_CACHE, read: () => readItem(K_LATEST_CACHE), fallback: null },
      { key: "luna-poster-backfill-fail", read: () => readItem("luna-poster-backfill-fail"), fallback: null },
      { key: "luna-notice-read", read: () => loadJsonArrayResult("luna-notice-read"), fallback: [] },
    ];
    const values = new Map<string, any>();
    const okMap = new Map<string, boolean>();
    // 大键集：数组/大 JSON 键（历史/视频源/直播源/追剧/搜索历史/
    // 导入/订阅/分类与最新缓存/健康账/路由/QoS 统计/直播收藏最近）
    const LARGE_HYDRATION_KEYS = new Set([
      K_VIDEO_SOURCES, K_LIVE_SOURCES, K_WATCH_HISTORY, K_WATCHLIST,
      K_SEARCH_HISTORY, K_IMPORTED_ITEMS, K_TVBOX_SUBS, K_CMS_CLASSES,
      K_CATEGORY_CACHE, K_LATEST_CACHE, K_SOURCE_HEALTH, K_SOURCE_ROUTES,
      K_QOS_STATS, K_LIVE_FAVORITES, K_LIVE_RECENT, K_RECENT_SUBTITLE_URLS,
      "luna-notice-read",
    ]);
    const hydrationTimeoutMs = (key: string) => (LARGE_HYDRATION_KEYS.has(key) ? 8000 : 2500);
    // 第六批⑤：读失败保留原因原文+耗时（此前只记键名定不了因）
    const readWithTimeout = (entry: LoadEntry): Promise<LoadResult> => {
      const t0 = Date.now();
      return Promise.race([
        entry.read()
          .then((r) => ({ ...r, ms: r.ms ?? Date.now() - t0 }))
          .catch((e: any) => ({
            value: entry.fallback, ok: false,
            error: `${e?.name ? `${e.name}: ` : ""}${String(e?.message ?? e ?? "")}`.trim().slice(0, 120),
            ms: Date.now() - t0,
          })),
        new Promise<LoadResult>((resolve) => {
          armClock(hydrationTimeoutMs(entry.key), () => resolve({
            value: entry.fallback, ok: false, error: "timeout", ms: Date.now() - t0,
          }));
        }),
      ]);
    };
    const applySections = (keys: Set<string>) => {
      const v = (k: string) => values.get(k);
      const vs = Array.isArray(v(K_VIDEO_SOURCES)) ? v(K_VIDEO_SOURCES) : [];
      if (keys.has(K_CMS_CLASSES) || keys.has(K_VIDEO_SOURCES)) {
        try {
          const parsed = v(K_CMS_CLASSES) ? JSON.parse(v(K_CMS_CLASSES)) : null;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            const kept: Record<string, CmsClassesCacheEntry> = { ...cmsClassesCacheRef.current };
            for (const [api, entry] of Object.entries<any>(parsed)) {
              const cached = freshCachedClasses(entry);
              if (cached.length > 0 && !kept[api]) kept[api] = { classes: cached, savedAt: entry.savedAt };
            }
            const keptKeys = Object.keys(kept);
            if (keptKeys.length > 12) {
              keptKeys.sort((a, b) => kept[a].savedAt - kept[b].savedAt)
                .slice(0, keptKeys.length - 12).forEach((k) => delete kept[k]);
            }
            cmsClassesCacheRef.current = kept;
            const cacheSrc = vs.find((x: any) => x && x.enabled && x.isDefault) || vs.find((x: any) => x && x.enabled);
            const cached = cacheSrc ? freshCachedClasses(kept[cacheSrc.api]) : [];
            if (cacheSrc && cached.length > 0) {
              setCmsClasses(cached);
              setCmsClassesApi(cacheSrc.api);
            }
          }
        } catch { /* 坏缓存忽略 */ }
      }
      if (keys.has(K_SOURCE_HEALTH)) {
        try {
          const hp = v(K_SOURCE_HEALTH) ? JSON.parse(v(K_SOURCE_HEALTH)) : null;
          if (hp && typeof hp === "object" && !Array.isArray(hp)) {
            const stored: Record<string, SourceHealth> = {};
            for (const [k, hv] of Object.entries<any>(hp)) {
              if (hv && typeof hv === "object") {
                stored[k] = {
                  fails: Number(hv.fails) || 0, lastMs: sanitizeLastMs(hv.lastMs),
                  lastFailAt: hv.lastFailAt, lastOkAt: hv.lastOkAt,
                  unsupportedSearch: hv.unsupportedSearch === true,
                  // 第六批② timeoutStreak 水合兼容（旧账无字段不注入）
                  ...(Number(hv.timeoutStreak) > 0 ? { timeoutStreak: Math.floor(Number(hv.timeoutStreak)) } : {}),
                  // 整改 H2：超时活动锚水合恢复（衰减/合并以此判）
                  ...(typeof hv.lastTimeoutAt === "number" ? { lastTimeoutAt: hv.lastTimeoutAt } : {}),
                  // 播放账旧 JSON 缺省兼容（无字段不注入，保持旧形态）
                  ...(Number(hv.playFails) > 0 ? { playFails: Number(hv.playFails) } : {}),
                  ...(typeof hv.playFailAt === "number" ? { playFailAt: hv.playFailAt } : {}),
                  ...(typeof hv.playOkAt === "number" ? { playOkAt: hv.playOkAt } : {}),
                  ...(typeof hv.lastPlayAttemptId === "string" ? { lastPlayAttemptId: hv.lastPlayAttemptId } : {}),
                  // M2：api->播放host 映射水合恢复（仅合法 hostname）
                  ...(typeof hv.playHost === "string" && /^[a-z0-9.-]+$/i.test(hv.playHost) ? { playHost: hv.playHost.toLowerCase() } : {}),
                };
              }
            }
            // 水合竞态合并（整改 M3）：同键取活动较新者，内存新账
            // 不被旧存档覆盖、异键并集；合并后 prune 衰减/有界
            sourceHealthRef.current = new Map(Object.entries(pruneHealthLedger(
              mergeHealthLedgers(stored, Object.fromEntries(sourceHealthRef.current)),
              Date.now(),
            )));
            // M2：持久化 host 映射恢复进内存（内存新学优先）
            knownPlayHostsRef.current = {
              ...knownPlayHostsFromLedger(Object.fromEntries(sourceHealthRef.current)),
              ...knownPlayHostsRef.current,
            };
          }
        } catch { /* 坏健康数据回退空 */ }
      }
      if (keys.has(K_CATEGORY_CACHE)) {
        try {
          const cp = v(K_CATEGORY_CACHE) ? JSON.parse(v(K_CATEGORY_CACHE)) : null;
          if (cp && typeof cp === "object" && !Array.isArray(cp)) {
            // Low4 存量迁移：meta.proxy 原始 URL（含 token）改存哈希，
            // 迁移后立即回写落盘，不让原始值继续躺在存储里
            let migrated = false;
            for (const entry of Object.values(cp as Record<string, { meta?: { proxy?: unknown } }>)) {
              const raw = entry?.meta?.proxy;
              if (typeof raw === "string" && raw && !raw.startsWith("h:")) {
                entry.meta = { ...entry.meta, proxy: proxyMetaValue(raw) };
                migrated = true;
              }
            }
            // 第六批⑤：存量大表读入即瘦身+512KB 拟合，内存与
            // 磁盘同口径；瘦身/淘汰/迁移任一发生回写小表
            const merged = { ...cp, ...categoryCacheRef.current };
            const fitted = fitCategoryCacheTable(slimCategoryCacheTable(merged));
            // 整改 L2：内存保留超限入口，磁盘只写拟合表
            categoryCacheRef.current = fitted.memoryTable;
            const raw = JSON.stringify(fitted.table);
            if ((migrated || fitted.evictedKeys.length > 0 || fitted.droppedOversizeKeys.length > 0
              || fitted.bytes !== byteLengthUtf8(v(K_CATEGORY_CACHE) || ""))
              && persistGuard(K_CATEGORY_CACHE, raw)) {
              logFeedback(`操作 分类缓存瘦身回写: 字节=${fitted.bytes} 入口=${Object.keys(fitted.table).length} 淘汰=${fitted.evictedKeys.length} 超限入口=${fitted.droppedOversizeKeys.length}`);
              void safeSet(K_CATEGORY_CACHE, raw);
            }
          }
        } catch { /* 坏缓存忽略 */ }
      }
      if (keys.has(K_DISCLAIMER)) setDisclaimerAccepted(v(K_DISCLAIMER) === "1");
      if (keys.has(LANG_STORAGE_KEY)) {
        const langV = v(LANG_STORAGE_KEY);
        if (langV === "zh-CN" || langV === "zh-TW" || langV === "en" || langV === "system") setLangSetting(langV);
      }
      if (keys.has(K_VIDEO_SOURCES)) setVideoSources(sanitizeVideoSources(vs));
      if (keys.has(K_LIVE_SOURCES)) setLiveSources(sanitizeLiveSources(Array.isArray(v(K_LIVE_SOURCES)) ? v(K_LIVE_SOURCES) : []));
      if (keys.has(K_WATCH_HISTORY)) {
        setWatchHistory(sanitizeWatchHistory(Array.isArray(v(K_WATCH_HISTORY)) ? v(K_WATCH_HISTORY) : [])
          .filter((it: any) => !DEMO_IDS.has(it.id) || typeof it.watchedAt === "number"));
      }
      if (keys.has(K_WATCHLIST)) {
        const wl = Array.isArray(v(K_WATCHLIST)) ? v(K_WATCHLIST) : [];
        setWatchlist(wl.filter((it: any) => it && typeof it === "object" && typeof it.id === "string" && !DEMO_IDS.has(it.id)));
        const storedIds = sanitizeWatchlistIds(wl).filter((id: string) => !DEMO_IDS.has(id));
        const storedEntries = sanitizeWatchlistEntries(wl).filter((e) => !DEMO_IDS.has(e.id));
        // partial 期内存新增不被重试读到的存量覆盖：并集，存量序在前
        setMyWatchlist((prev) => [...storedIds, ...prev.filter((id) => !storedIds.includes(id))]);
        setWatchlistEntries((prev) => {
          const byId = new Map(storedEntries.map((e) => [e.id, e]));
          prev.forEach((e) => { if (!byId.has(e.id)) byId.set(e.id, e); });
          return [...byId.values()];
        });
      }
      if (keys.has(K_PLAYBACK_SETTINGS)) {
        const prefs = v(K_PLAYBACK_SETTINGS) || prefsFallback;
        setAutoPlay(prefs.autoPlay);
        setLoopSingle(prefs.loopSingle);
        setQuality(normalizeQuality(prefs.quality));
        setSpeed(prefs.speed);
        setAspect(prefs.aspect);
        setSubtitlesOn(prefs.subtitles);
      }
      if (keys.has(K_SUBTITLE_URL) && v(K_SUBTITLE_URL)) setSubtitleUrl(v(K_SUBTITLE_URL));
      if (keys.has(K_GESTURE_HINT_COUNT)) setGestureHintCount(parseInt(v(K_GESTURE_HINT_COUNT) || "0", 10) || 0);
      if (keys.has(K_SEARCH_HISTORY)) {
        const stored = sanitizeSearchHistory(v(K_SEARCH_HISTORY));
        setSearchHistory((prev) => sanitizeSearchHistory(
          [...prev, ...stored].sort((a, b) => b.searchedAt - a.searchedAt),
        ));
      }
      if (keys.has(K_RECOMMEND_SETTINGS) && v(K_RECOMMEND_SETTINGS)) {
        try {
          const p = JSON.parse(v(K_RECOMMEND_SETTINGS));
          if (typeof p?.recommendOn === "boolean") setRecommendOn(p.recommendOn);
          if (typeof p?.doubanHotEnabled === "boolean") setRecommendOn(p.doubanHotEnabled);
          if (typeof p?.adultFilter === "boolean") setAdultFilter(p.adultFilter);
          if (typeof p?.adultFilterEnabled === "boolean") setAdultFilter(p.adultFilterEnabled);
          if (typeof p?.hideAdultSource === "boolean") setHideAdultSource(p.hideAdultSource);
          if (typeof p?.adFilter === "boolean") setAdFilter(p.adFilter);
          else if (typeof p?.adFilterEnabled === "boolean") setAdFilter(p.adFilterEnabled);
          const rulesRaw = Array.isArray(p?.filterRules) && p.filterRules.length > 0 ? p.filterRules : Array.isArray(p?.adRules) && p.adRules.length > 0 ? p.adRules : null;
          if (rulesRaw) {
            const rules = rulesRaw
              .map((r: any) => (r && typeof r.content === "string" && r.content ? { content: r.content, type: typeof r.type === "string" && r.type ? r.type : "域名", enabled: r.enabled !== false } : null))
              .filter(Boolean);
            if (rules.length > 0) setFilterRules(rules);
          }
        } catch { /* 坏数据用默认 */ }
      }
      if (keys.has(K_DOUBAN_ENDPOINT) && v(K_DOUBAN_ENDPOINT)) setDoubanEndpoint(v(K_DOUBAN_ENDPOINT));
      if (keys.has(K_DOUBAN_DISPLAY_TYPE)) {
        const dt = v(K_DOUBAN_DISPLAY_TYPE);
        if (dt === "tv" || dt === "movie") setDoubanDisplayType(dt);
      }
      if (keys.has(K_DOUBAN_MOVIE_TAGS)) {
        const tagList = (Array.isArray(v(K_DOUBAN_MOVIE_TAGS)) ? v(K_DOUBAN_MOVIE_TAGS) : []).filter((x: any) => typeof x === "string");
        if (tagList.length > 0) setDoubanMovieTags(tagList);
        const firstDoubanTag = tagList[0] || DEFAULT_DOUBAN_MOVIE_TAGS[0];
        setDoubanTag(firstDoubanTag);
      }
      if (keys.has(K_DOUBAN_TV_TAGS)) {
        const tvTagList = (Array.isArray(v(K_DOUBAN_TV_TAGS)) ? v(K_DOUBAN_TV_TAGS) : []).filter((x: any) => typeof x === "string");
        if (tvTagList.length > 0) setDoubanTvTags(tvTagList);
      }
      if (keys.has(K_THEME_MODE)) {
        const themeV = v(K_THEME_MODE);
        if (themeV === "system" || themeV === "light" || themeV === "dark") setThemeMode(themeV);
      }
      if (keys.has(K_AUTO_SKIP) && v(K_AUTO_SKIP) !== null) setAutoSkip(v(K_AUTO_SKIP) !== "0");
      if (keys.has(K_RECENT_SUBTITLE_URLS)) {
        setRecentSubtitleUrls((Array.isArray(v(K_RECENT_SUBTITLE_URLS)) ? v(K_RECENT_SUBTITLE_URLS) : []).filter((x: any) => typeof x === "string").slice(0, 8));
      }
      if (keys.has(K_NETWORK_PROXY) || keys.has(K_NETWORK_PROXY_BACKUP)) {
        const primaryProxy = parseNetworkProxy(v(K_NETWORK_PROXY));
        const backupProxy = parseNetworkProxy(v(K_NETWORK_PROXY_BACKUP));
        const isEmptyProxy = (p: NetworkProxy | null) => !p || (!p.general && !p.hls);
        const hydratedProxy = primaryProxy && backupProxy
          ? primaryProxy.ts !== backupProxy.ts
            ? (primaryProxy.ts > backupProxy.ts ? primaryProxy : backupProxy)
            : !isEmptyProxy(primaryProxy) ? primaryProxy : backupProxy
          : primaryProxy || backupProxy;
        const proxyReadFailed = !okMap.get(K_NETWORK_PROXY) || !okMap.get(K_NETWORK_PROXY_BACKUP);
        if (hydratedProxy && !(isEmptyProxy(hydratedProxy) && proxyReadFailed) && !proxyDirtyRef.current) {
          proxyHydratedRef.current = true;
          setNetworkProxy(hydratedProxy);
          setProxyBases(hydratedProxy.general, hydratedProxy.hls);
        }
      }
      if (keys.has(K_SOURCE_ROUTES)) {
        try {
          const rp = v(K_SOURCE_ROUTES) ? JSON.parse(v(K_SOURCE_ROUTES)) : null;
          const cleanRoutes: Record<string, { route: "direct" | "proxy"; at: number }> = {};
          if (rp && typeof rp === "object" && !Array.isArray(rp)) {
            for (const [k, rv] of Object.entries<any>(rp)) {
              if (rv && (rv.route === "direct" || rv.route === "proxy") && typeof rv.at === "number") cleanRoutes[k] = { route: rv.route, at: rv.at };
            }
          }
          setSourceRoutes(cleanRoutes, (routes) => { if (persistGuard(K_SOURCE_ROUTES)) void safeSet(K_SOURCE_ROUTES, JSON.stringify(routes)); });
        } catch {
          setSourceRoutes({}, (routes) => { if (persistGuard(K_SOURCE_ROUTES)) void safeSet(K_SOURCE_ROUTES, JSON.stringify(routes)); });
        }
      }
      if (keys.has(K_ACCESS_LOCK) && v(K_ACCESS_LOCK)) setLockHash(v(K_ACCESS_LOCK));
      if (keys.has(K_QOS_ENABLED)) setQosEnabled(v(K_QOS_ENABLED) === "1");
      if (keys.has(K_QOS_STATS)) setQosStats(parseQosStats(v(K_QOS_STATS)));
      if (keys.has(K_LIVE_FAVORITES)) setLiveFavorites((Array.isArray(v(K_LIVE_FAVORITES)) ? v(K_LIVE_FAVORITES) : []).filter((x: any) => x && typeof x.m3u === "string").slice(0, 50));
      if (keys.has(K_LIVE_RECENT)) setLiveRecent((Array.isArray(v(K_LIVE_RECENT)) ? v(K_LIVE_RECENT) : []).filter((x: any) => x && typeof x.m3u === "string").slice(0, 14));
      if (keys.has(K_IMPORTED_ITEMS)) setImportedItems((Array.isArray(v(K_IMPORTED_ITEMS)) ? v(K_IMPORTED_ITEMS) : []).filter((x: any) => x && typeof x.id === "string").slice(-200));
      if (keys.has(K_TVBOX_SUBS)) setTvboxSubs((Array.isArray(v(K_TVBOX_SUBS)) ? v(K_TVBOX_SUBS) : []).filter((x: any) => x && typeof x.url === "string" && x.url));
      if (keys.has("luna-notice-read")) {
        const noticeReadV = v("luna-notice-read");
        setNoticeReadIds((Array.isArray(noticeReadV) ? noticeReadV : []).filter((x: any) => typeof x === "string").slice(-50));
      }
    };
    // CR-20270102 渐进落定：单键落定即更新 keyStates/记失败键名
    // 日志；任一失败 phase 立即 partial（不等大键 8 秒，只读壳/
    // 失败行口径不变），全部落定且无失败才 phase=ready；phase
    // 单调（partial 不回 unknown）。sections 应用与 ready 仍等
    // 全部落定（骨架/落盘/取源门控原语义），pending 键落盘另由
    // persistGuard 拦截，默认值不覆盖存量。
    const unappliedOkKeys = new Set<string>();
    const landEntry = (entry: LoadEntry, result: LoadResult, loggedThisRound: Set<string>) => {
      values.set(entry.key, result.value);
      okMap.set(entry.key, result.ok);
      hydrationPendingKeysRef.current.delete(entry.key);
      setRetryPendingKeys((prev) => (prev.includes(entry.key) ? prev.filter((k) => k !== entry.key) : prev));
      if (result.ok) {
        hydrationFailedKeysRef.current.delete(entry.key);
        unappliedOkKeys.add(entry.key);
      } else {
        hydrationFailedKeysRef.current.add(entry.key);
        // M3 新失败落定（含重试仍失败）：作废关闭快照，常驻条重现
        setHydrationBarDismissedFor(null);
        if (!loggedThisRound.has(entry.key)) {
          loggedThisRound.add(entry.key);
          // 第六批⑤：失败记原因原文+耗时（timeout 单独可辨）
          logFeedback(result.error === "timeout"
            ? `操作 水合加载失败 phase=partial 失败键=${entry.key} 失败域=${hydrationDomainOf(entry.key)} 原因=timeout 耗时=${result.ms ?? hydrationTimeoutMs(entry.key)}ms`
            : `操作 水合加载失败 phase=partial 失败键=${entry.key} 失败域=${hydrationDomainOf(entry.key)} 原因=${result.error || "unknown"} 耗时=${result.ms ?? 0}ms`);
        }
      }
      setKeyStates((prev) => ({ ...prev, [entry.key]: result.ok ? "ok" : "failed" }));
      if (hydrationPendingKeysRef.current.size === 0) {
        applySections(new Set(unappliedOkKeys));
        unappliedOkKeys.clear();
        setReady(true);
      }
      setPhase((prev) => {
        if (hydrationFailedKeysRef.current.size > 0) return "partial";
        if (hydrationPendingKeysRef.current.size === 0) return "ready";
        return prev === "partial" ? "partial" : "unknown";
      });
    };
    const trackEntry = (entry: LoadEntry, loggedThisRound: Set<string>, isRetry = false) => {
      hydrationPendingKeysRef.current.add(entry.key);
      return (async (): Promise<LoadResult> => {
        let result = await readWithTimeout(entry);
        // 第六批⑤ 自愈（Lu 拍板②）：分类缓存 blob-too-big 类
        // 错误或重试仍失败→删除不可读可再生缓存继续水合，
        // 不落 partial；非体积类首次失败先重试一次不删；
        // 用户数据键永不自愈删键
        if (!result.ok && entry.key === K_CATEGORY_CACHE && !cancelled) {
          // 整改 L1：非体积错误重试一次确认，二次失败落
          // partial 不删键；只有 blob-too-big 删键自愈
          let retryFailed = isRetry;
          if (!isRetry && result.error !== "timeout" && !isBlobTooBigError(result.error)) {
            const second = await readWithTimeout(entry);
            if (second.ok) result = second;
            else { result = second; retryFailed = true; }
          }
          if (!result.ok && isBlobTooBigError(result.error)) {
            const removeOk = await removeItem(K_CATEGORY_CACHE);
            const decision = hydrationSelfHealDecision({
              key: entry.key, error: result.error, retryFailed, removeOk,
            });
            // 水合自愈：删除不可读分类缓存（logLine 含原因原文）
            logFeedback(`操作 ${decision.logLine} 耗时=${result.ms ?? 0}ms`);
            if (decision.action === "delete-and-continue" && !decision.countAsFailed) {
              result = { value: null, ok: true, ms: result.ms };
            }
          }
        }
        if (!cancelled) landEntry(entry, result, loggedThisRound);
        return result;
      })();
    };
    hydrationRetryRef.current = () => {
      if (retryBusy || cancelled) return;
      const failedEntries = loadEntries.filter((e) => hydrationFailedKeysRef.current.has(e.key));
      if (failedEntries.length === 0) return;
      retryBusy = true;
      setHydrationBusy(true);
      setRetryPendingKeys(failedEntries.map((e) => e.key));
      const loggedThisRound = new Set<string>();
      void Promise.all(failedEntries.map((e) => trackEntry(e, loggedThisRound, true))).then(() => {
        retryBusy = false;
        setHydrationBusy(false);
      });
    };
    const initialLogged = new Set<string>();
    // M4 keyStates 全键先置 pending：在途键可派生标注（early
    // partial 导出 pendingKeys），落定逐键改 ok/failed；重试不重置
    // 已失败键（trackEntry 不写 pending，失败域在重试期保留）
    setKeyStates(Object.fromEntries(loadEntries.map((e) => [e.key, "pending" as const])));
    void Promise.all(loadEntries.map((e) => trackEntry(e, initialLogged)));
    return () => {
      cancelled = true;
      hydrationRetryRef.current = null;
    };
  }, [showToast, persistGuard]);

  const acceptDisclaimer = useCallback(() => {
    markPersistExplicit(K_DISCLAIMER);
    setDisclaimerAccepted(true);
    guardedSafeSet(K_DISCLAIMER, "1");
  }, [markPersistExplicit, guardedSafeSet]);

  // 历史持久化：CMS 条目落盘时剥掉 episodeUrls/episodeNames（地址可能失效，重播时按 cmsId 重新取详情回填）
  useEffect(() => {
    if (!ready) return;
    const raw = JSON.stringify(
      watchHistory.map((it: any) => {
        if (!it || !it.cmsSourceApi) return it;
        const { episodeUrls, episodeNames, ...rest } = it;
        return rest;
      }),
    );
    if (!persistGuard(K_WATCH_HISTORY, raw)) return;
    void safeSet(K_WATCH_HISTORY, raw);
  }, [ready, watchHistory, persistGuard]);
  // 追剧条目持久化（对象数组含快照；旧版 sanitizeWatchlistIds 可读 id 回滚不丢）
  useEffect(() => {
    if (!ready) return;
    const byId = new Map(watchlistEntries.map((e) => [e.id, e]));
    const raw = JSON.stringify(myWatchlist.map((id) => byId.get(id) || { id, snapshotEpisodes: 0, addedAt: 0 }));
    if (!persistGuard(K_WATCHLIST, raw)) return;
    void safeSet(K_WATCHLIST, raw);
  }, [ready, myWatchlist, watchlistEntries, persistGuard]);
  // 删除/清空/导入同步 entry：清单外 entry 删除（撤销窗口内暂存可恢复），
  // 清单内缺 entry 补占位；任何入口改 myWatchlist 都不留孤儿快照
  const removedEntriesRef = useRef<Map<string, WatchlistEntry>>(new Map());
  useEffect(() => {
    if (!ready) return;
    setWatchlistEntries((prev) => {
      const ids = new Set(myWatchlist);
      const byId = new Map(prev.map((e) => [e.id, e]));
      let changed = prev.length !== myWatchlist.length;
      prev.forEach((e) => { if (!ids.has(e.id)) removedEntriesRef.current.set(e.id, e); });
      const next = myWatchlist.map((id) => {
        const cur = byId.get(id);
        if (cur) return cur;
        changed = true;
        return removedEntriesRef.current.get(id) || { id, snapshotEpisodes: 0, addedAt: 0 };
      });
      if (!changed && next.every((e, i) => e === prev[i])) return prev;
      return next;
    });
  }, [ready, myWatchlist]);
  // 播放偏好持久化
  useEffect(() => {
    if (!ready) return;
    const raw = JSON.stringify({ autoPlay, subtitles: subtitlesOn, quality, loopSingle, speed, aspect });
    if (!persistGuard(K_PLAYBACK_SETTINGS, raw)) return;
    void safeSet(K_PLAYBACK_SETTINGS, raw);
  }, [ready, autoPlay, subtitlesOn, quality, loopSingle, speed, aspect, persistGuard]);
  // 批次 4 持久化（键名与原型一致）
  useEffect(() => {
    if (!ready) return;
    const raw = JSON.stringify(videoSources);
    if (!persistGuard(K_VIDEO_SOURCES, raw)) return;
    void safeSet(K_VIDEO_SOURCES, raw);
  }, [ready, videoSources, persistGuard]);
  useEffect(() => {
    if (!ready) return;
    const raw = JSON.stringify(liveSources);
    if (!persistGuard(K_LIVE_SOURCES, raw)) return;
    void safeSet(K_LIVE_SOURCES, raw);
  }, [ready, liveSources, persistGuard]);
  useEffect(() => {
    if (!ready) return;
    const raw = langSetting;
    if (!persistGuard(LANG_STORAGE_KEY, raw)) return;
    void safeSet(LANG_STORAGE_KEY, raw);
  }, [ready, langSetting, persistGuard]);
  useEffect(() => {
    if (!ready) return;
    const raw = subtitleUrl;
    if (!persistGuard(K_SUBTITLE_URL, raw)) return;
    void safeSet(K_SUBTITLE_URL, raw);
  }, [ready, subtitleUrl, persistGuard]);
  useEffect(() => {
    if (!ready) return;
    const raw = JSON.stringify(recentSubtitleUrls);
    if (!persistGuard(K_RECENT_SUBTITLE_URLS, raw)) return;
    void safeSet(K_RECENT_SUBTITLE_URLS, raw);
  }, [ready, recentSubtitleUrls, persistGuard]);
  useEffect(() => {
    if (!ready) return;
    const raw = themeMode;
    if (!persistGuard(K_THEME_MODE, raw)) return;
    void safeSet(K_THEME_MODE, raw);
  }, [ready, themeMode, persistGuard]);
  useEffect(() => {
    if (!ready) return;
    const raw = autoSkip ? "1" : "0";
    if (!persistGuard(K_AUTO_SKIP, raw)) return;
    void safeSet(K_AUTO_SKIP, raw);
  }, [ready, autoSkip, persistGuard]);
  useEffect(() => {
    if (!ready) return;
    const raw = doubanEndpoint;
    if (!persistGuard(K_DOUBAN_ENDPOINT, raw)) return;
    void safeSet(K_DOUBAN_ENDPOINT, raw);
  }, [ready, doubanEndpoint, persistGuard]);
  useEffect(() => {
    if (!ready) return;
    const raw = doubanDisplayType;
    if (!persistGuard(K_DOUBAN_DISPLAY_TYPE, raw)) return;
    void safeSet(K_DOUBAN_DISPLAY_TYPE, raw);
  }, [ready, doubanDisplayType, persistGuard]);
  useEffect(() => {
    if (!ready) return;
    const raw = JSON.stringify(doubanMovieTags);
    if (!persistGuard(K_DOUBAN_MOVIE_TAGS, raw)) return;
    void safeSet(K_DOUBAN_MOVIE_TAGS, raw);
  }, [ready, doubanMovieTags, persistGuard]);
  useEffect(() => {
    if (!ready) return;
    const raw = JSON.stringify(doubanTvTags);
    if (!persistGuard(K_DOUBAN_TV_TAGS, raw)) return;
    void safeSet(K_DOUBAN_TV_TAGS, raw);
  }, [ready, doubanTvTags, persistGuard]);
  useEffect(() => {
    if (!ready) return;
    const raw = JSON.stringify({ doubanHotEnabled: recommendOn, recommendOn, adultFilterEnabled: adultFilter, adultFilter, hideAdultSource, adFilter, adFilterEnabled: adFilter, filterRules, adRules: filterRules });
    if (!persistGuard(K_RECOMMEND_SETTINGS, raw)) return;
    void safeSet(K_RECOMMEND_SETTINGS, raw);
  }, [ready, recommendOn, adultFilter, hideAdultSource, adFilter, filterRules, persistGuard]);
  useEffect(() => {
    if (!ready) return;
    // 水合前禁止回写；用户显式保存后主键+备份同步写
    if (!proxyHydratedRef.current && !proxyDirtyRef.current) return;
    const raw = serializeNetworkProxy(networkProxy);
    void safeSet(K_NETWORK_PROXY, raw);
    void safeSet(K_NETWORK_PROXY_BACKUP, raw);
  }, [ready, networkProxy]);
  // 代理基址注入数据层：通用代理转发 CMS/豆瓣/直播/EPG/字幕，HLS 代理转发播放清单
  useEffect(() => {
    setProxyBases(networkProxy.general, networkProxy.hls);
  }, [networkProxy]);
  useEffect(() => {
    if (!ready) return;
    if (!persistGuard(K_ACCESS_LOCK, lockHash || "")) return;
    if (lockHash) void safeSet(K_ACCESS_LOCK, lockHash);
    else void removeItem(K_ACCESS_LOCK);
  }, [ready, lockHash, persistGuard]);
  useEffect(() => {
    if (!ready) return;
    const raw = qosEnabled ? "1" : "0";
    if (!persistGuard(K_QOS_ENABLED, raw)) return;
    void safeSet(K_QOS_ENABLED, raw);
  }, [ready, qosEnabled, persistGuard]);
  useEffect(() => {
    if (!ready) return;
    const raw = JSON.stringify(qosStats);
    if (!persistGuard(K_QOS_STATS, raw)) return;
    void safeSet(K_QOS_STATS, raw);
  }, [ready, qosStats, persistGuard]);
  useEffect(() => {
    if (!ready) return;
    const raw = JSON.stringify(liveFavorites);
    if (!persistGuard(K_LIVE_FAVORITES, raw)) return;
    void safeSet(K_LIVE_FAVORITES, raw);
  }, [ready, liveFavorites, persistGuard]);
  useEffect(() => {
    if (!ready) return;
    const raw = JSON.stringify(liveRecent);
    if (!persistGuard(K_LIVE_RECENT, raw)) return;
    void safeSet(K_LIVE_RECENT, raw);
  }, [ready, liveRecent, persistGuard]);
  useEffect(() => {
    if (!ready) return;
    const raw = JSON.stringify(importedItems);
    if (!persistGuard(K_IMPORTED_ITEMS, raw)) return;
    void safeSet(K_IMPORTED_ITEMS, raw);
  }, [ready, importedItems, persistGuard]);
  useEffect(() => {
    if (!ready) return;
    const raw = JSON.stringify(tvboxSubs);
    if (!persistGuard(K_TVBOX_SUBS, raw)) return;
    void safeSet(K_TVBOX_SUBS, raw);
  }, [ready, tvboxSubs, persistGuard]);
  // 豆瓣当前标签不在当前类型标签表里时回落到第一个
  useEffect(() => {
    const list = doubanDisplayType === "movie" ? doubanMovieTags : doubanTvTags;
    if (list.length > 0 && !list.includes(doubanTag)) setDoubanTag(list[0]);
  }, [doubanDisplayType, doubanMovieTags, doubanTvTags, doubanTag]);

  // ---- 最新上映（默认源优先，失败自动回退）；同时记录实际数据源与分类表供分类页共用 ----
  const [sourceLatest, setSourceLatest] = useState<VideoItem[]>([]);
  const [sourceLatestState, setSourceLatestState] = useState<"idle" | "loading" | "ok" | "fail">("idle");
  // 最新上映补齐中（暂定/缓存不足 12 条后台补齐）：尾骨架补至 12，
  // 终局（ok/fail）清零，骨架随之消失
  const [latestToppingUp, setLatestToppingUp] = useState(false);
  const [latestRetryNonce, setLatestRetryNonce] = useState(0);
  const latestRetryGuardRef = useRef(false);
  useEffect(() => {
    if (sourceLatestState === "fail" || sourceLatestState === "ok") latestRetryGuardRef.current = false;
  }, [sourceLatestState]);
  const [latestFailures, setLatestFailures] = useState<SourceFailure[]>([]);
  // 内存缓存同样带源池指纹：换池清零，终局全失败只认同池缓存兜底，
  // 旧池缓存不得串屏冒充新池 ok
  const latestCacheRef = useRef<{ items: VideoItem[]; poolKey: string }>({ items: [], poolKey: "" });
  // 已显示最新上映的出处（源池指纹）：终局单调守卫只认同池已显示，
  // 换源池时旧池显示不作下限，终局照常替换（源切换语义不破）
  const latestShownRef = useRef<{ items: VideoItem[]; poolKey: string }>({ items: [], poolKey: "" });
  const latestGenRef = useRef(0);
  const [activeDataSourceId, setActiveDataSourceId] = useState<string | null>(null);
  const [cmsClasses, setCmsClasses] = useState<any[]>([]);
  // 分类表所属源 api：与当前数据源不一致视为无表，补取刷新（不拿别源的表套当前源）
  const [cmsClassesApi, setCmsClassesApi] = useState<string | null>(null);
  // 分类表持久缓存多源保留（v3）：api -> {classes, savedAt}，合并保留
  // 上限 12 条按 savedAt 淘汰最旧，不再只留当前源一条
  const cmsClassesCacheRef = useRef<Record<string, CmsClassesCacheEntry>>({});
  // 第六批⑤：可再生缓存写前字节守卫，超限不写并记日志不静默
  const guardedCacheSafeSet = useCallback((key: string, raw: string) => {
    const guard = guardCacheWrite(key, raw);
    if (!guard.ok) {
      logFeedback(`操作 缓存写入超限跳过: 键=${key} 字节=${guard.bytes} 原因=${guard.reason}`);
      return;
    }
    guardedSafeSet(key, raw);
  }, [guardedSafeSet]);
  const persistCmsClasses = useCallback((api: string, classes: any[]) => {
    const valid = sanitizeCmsClasses(classes);
    if (!api || valid.length === 0) return;
    cmsClassesCacheRef.current = mergeCmsClassesCache(cmsClassesCacheRef.current, api, valid, Date.now());
    guardedCacheSafeSet(K_CMS_CLASSES, JSON.stringify(cmsClassesCacheRef.current));
  }, [guardedCacheSafeSet]);
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    const gen = ++latestGenRef.current;
    logFeedback("操作 首页 最新上映 加载开始");
    setLatestFailures([]);
    setSourceLatestState("loading");
    setLatestToppingUp(true);
    const poolKey = videoSources.filter((x) => x.enabled && !((adultFilter || hideAdultSource) && x.isAdult)).map((x) => `${x.id}|${x.api}`).sort().join(",") + `|${adultFilter}|${hideAdultSource}`;
    // 换池清零内存缓存（同池重试保留作失败兜底）
    if (latestCacheRef.current.poolKey !== poolKey) latestCacheRef.current = { items: [], poolKey: "" };
    // 换池 interim 立即清旧池显示：新池未暂定/未终局前也不得留旧池
    // 内容在首页（如开启成人过滤后旧池成人内容）；同池重试 poolKey
    // 不变，已显示保留不缩水
    if (latestShownRef.current.poolKey !== poolKey && latestShownRef.current.items.length > 0) {
      latestShownRef.current = { items: [], poolKey };
      setSourceLatest([]);
    }
    let freshResolved = false;
    let provisionalShown = false;
    // 磁盘缓存读落定追踪：终局落账等它（封顶防死锁），超时后迟到
    // 缓存并入 floor 并执行延后回写，防终局少条覆盖多条缓存降级
    let cacheSettled = false;
    let deferredCacheWrite: (() => void) | null = null;
    // 单调下限：同池已显示/缓存/暂定三者条数最多者。终局少于下限时
    // 屏幕不缩水、缓存不降级覆盖（健康/active/分类表/日志照常落账）；
    // 换池时下限不含旧池已显示，终局替换语义不变。重试同池同理。
    let floorItems: VideoItem[] =
      latestShownRef.current.poolKey === poolKey ? latestShownRef.current.items : [];
    // 缓存兜底：绑定源池指纹+过滤状态、24h TTL、条目净化；只作暂定
    // 显示（<12 更不作终局），竞速照常跑。迟到缓存（暂定/终局之后才
    // 读回）同样并入 floor：条数多于已显示时恢复显示，阻止终局少条
    // 缩水/降级回写；暂定期不顶掉已上屏的暂定新数据，只抬 floor
    const cachePromise = getItem(K_LATEST_CACHE).then((raw) => {
      if (!raw) return;
      try {
        const parsed = JSON.parse(raw);
        if (parsed?.poolKey !== poolKey || !parsed?.savedAt || Date.now() - parsed.savedAt > 24 * 3600 * 1000) return;
        const poolApis = new Set(videoSources.filter((x) => x.enabled).map((x) => x.api));
        const items = (Array.isArray(parsed?.items) ? parsed.items : []).filter((i: any) =>
          i && typeof i.id === "string" && typeof i.title === "string" && i.title &&
          (!i.cmsSourceApi || poolApis.has(i.cmsSourceApi)),
        ).map((i: any) => ({ ...i, poster: typeof i.poster === "string" && /^https?:\/\//.test(i.poster) ? i.poster : "" }));
        if (items.length === 0) return;
        if (latestCacheRef.current.poolKey !== poolKey || items.length > latestCacheRef.current.items.length) {
          latestCacheRef.current = { items, poolKey };
        }
        if (items.length > floorItems.length) floorItems = items;
        if (cancelled || gen !== latestGenRef.current) return;
        const shown = latestShownRef.current;
        if (
          (!freshResolved && !provisionalShown && (shown.poolKey !== poolKey || shown.items.length === 0)) ||
          (freshResolved && shown.poolKey === poolKey && shown.items.length < items.length)
        ) {
          latestShownRef.current = { items, poolKey };
          setSourceLatest(items);
          if (freshResolved) setSourceLatestState("ok");
        }
      } catch { /* 坏缓存忽略 */ }
    }).catch(() => { /* 读失败按无缓存 */ }).finally(() => {
      cacheSettled = true;
      if (deferredCacheWrite && !cancelled && gen === latestGenRef.current) deferredCacheWrite();
      deferredCacheWrite = null;
    });
    fetchSourceLatest(videoSources, adultFilter, hideAdultSource, {
      targetCount: 12,
      topUpDeadlineMs: 4000,
      // 整改 M3：首页竞速接健康排序（orderInitialSources，含
      // known playHost 熔断；慢默认源门控不拖 4s 非默认先上屏）
      healthLedger: Object.fromEntries(sourceHealthRef.current),
      knownPlayHosts: { ...knownPlayHostsFromLedger(Object.fromEntries(sourceHealthRef.current)), ...knownPlayHostsRef.current },
      // 暂定只上屏：不写缓存/健康/active 源/分类表，终局才落账
      onProvisional: (r) => {
        if (cancelled || gen !== latestGenRef.current || r.items.length === 0) return;
        provisionalShown = true;
        if (r.items.length > floorItems.length) floorItems = r.items;
        // 单调守卫只认同池已显示：换池暂定直接替换旧池显示（条数少也换），
        // 同池才比条数不缩水
        if (latestShownRef.current.poolKey !== poolKey || latestShownRef.current.items.length <= r.items.length) {
          // 增量合并：已显条目保留原位，新条目补尾不整组替换
          const merged = latestShownRef.current.poolKey === poolKey
            ? mergeLatestIncremental(latestShownRef.current.items, r.items) : r.items;
          latestShownRef.current = { items: merged, poolKey };
          setSourceLatest(merged);
        }
        setSourceLatestState("ok");
        logFeedback(`操作 首页 最新上映 暂定上屏: ${r.items.length}条 源=${r.source?.name || ""} 后台补齐中`);
      },
    })
      .then(async (r) => {
        // 终局落账等磁盘缓存读落定再判 floor，防缓存 12 条迟到时
        // 终局 5 条先落账缩水+降级覆盖；封顶 3 秒防存储挂起死锁，
        // 超时先落账、磁盘回写延后到缓存读落定后按 floor 裁决
        if (!cacheSettled) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 3000);
            void cachePromise.then(() => { clearTimeout(timer); resolve(); });
          });
        }
        if (cancelled || gen !== latestGenRef.current) return;
        freshResolved = true;
        setLatestToppingUp(false);
        if (r.items.length > 0) {
          if (r.source) recordHealthOk(r.source.api, Math.max(1, r.elapsedMs));
          setLatestFailures([]);
          if (r.items.length < floorItems.length) {
            // 终局少于已显示/缓存：屏幕保留下限持有者（同池已显示已
            // 达下限则不动，避免旧池显示冒充时换成同池缓存），缓存
            // 不降级覆盖；下限持有者作后续失败兜底
            if (!(latestShownRef.current.poolKey === poolKey && latestShownRef.current.items.length >= floorItems.length)) {
              latestShownRef.current = { items: floorItems, poolKey };
              setSourceLatest(floorItems);
            }
            latestCacheRef.current = { items: floorItems, poolKey };
          } else {
            const merged = latestShownRef.current.poolKey === poolKey
              ? mergeLatestIncremental(latestShownRef.current.items, r.items) : r.items;
            latestShownRef.current = { items: merged, poolKey };
            setSourceLatest(merged);
            latestCacheRef.current = { items: merged, poolKey };
            if (cacheSettled) {
              guardedCacheSafeSet(K_LATEST_CACHE, JSON.stringify({ items: r.items, savedAt: Date.now(), poolKey }));
            } else {
              // 缓存读超时未落定：回写延后，迟到缓存并入 floor 后
              // 若 floor 更长则落 floor 不降级，否则落终局条目
              deferredCacheWrite = () => {
                const winner = floorItems.length > r.items.length ? floorItems : r.items;
                latestCacheRef.current = { items: winner, poolKey };
                guardedCacheSafeSet(K_LATEST_CACHE, JSON.stringify({ items: winner, savedAt: Date.now(), poolKey }));
              };
            }
          }
        } else {
          setLatestFailures(r.failures || []);
          // 全失败只认同池缓存兜底；换池无同池缓存则清空旧池显示落失败态
          const samePoolCache = latestCacheRef.current.poolKey === poolKey ? latestCacheRef.current.items : [];
          latestShownRef.current = { items: samePoolCache, poolKey };
          setSourceLatest(samePoolCache);
        }
        // ac=list 失败致分类表为空时回落该源未过期缓存表，不让分类页只剩固定签
        const freshClasses = sanitizeCmsClasses(r.classes);
        const cachedClasses = r.source ? freshCachedClasses(cmsClassesCacheRef.current[r.source.api]) : [];
        const effectiveClasses = freshClasses.length > 0 ? freshClasses : cachedClasses;
        setCmsClasses(effectiveClasses);
        setCmsClassesApi(r.source && effectiveClasses.length > 0 ? r.source.api : null);
        if (r.source && freshClasses.length > 0) persistCmsClasses(r.source.api, freshClasses);
        setActiveDataSourceId(r.source ? r.source.id : null);
        logFeedback(r.items.length > 0 ? `操作 首页 最新上映 加载完成成功: ${r.items.length}条 源=${r.source?.name || ""}${r.items.length < floorItems.length ? ` 终局少于已显示/缓存保留${floorItems.length}条不缩水` : ""}` : `操作 首页 最新上映 加载失败: 0条 失败源${(r.failures || []).length}个`);
        setSourceLatestState(r.items.length > 0 || (latestCacheRef.current.poolKey === poolKey && latestCacheRef.current.items.length > 0) ? "ok" : "fail");
        if (r.fellBack && r.source) logFeedback(`首页最新上映默认源失败已切换: ${r.source.name}`);
      })
      .catch(() => {
        if (!cancelled && gen === latestGenRef.current) { logFeedback("操作 首页 最新上映 加载失败"); setLatestToppingUp(false); setSourceLatestState("fail"); }
      });
    return () => {
      cancelled = true;
    };
  }, [ready, videoSources, adultFilter, hideAdultSource, showToast, tf, latestRetryNonce, persistCmsClasses, recordHealthOk, guardedCacheSafeSet]);

  // 相关推荐真相似（第二批）：同题材>同地区>同年份段，同大类只排序；
  // 池=最新+豆瓣+分类+追剧/历史+导入（零新请求，ref 汇集后声明的池）
  const relatedPoolRef = useRef<VideoItem[]>([]);
  const relatedFor = useCallback(
    (cur: VideoItem | null) => {
      if (!cur) return [];
      return relatedBySimilarity(cur, relatedPoolRef.current);
    },
    [],
  );

  // ---- 豆瓣热门 ----
  const [doubanItems, setDoubanItems] = useState<VideoItem[]>([]);
  const [doubanState, setDoubanState] = useState<"idle" | "loading" | "ok" | "fail">("idle");
  const [doubanRetryNonce, setDoubanRetryNonce] = useState(0);
  const doubanRetryGuardRef = useRef(false);
  useEffect(() => {
    if (doubanState === "fail" || doubanState === "ok") doubanRetryGuardRef.current = false;
  }, [doubanState]);
  // M4 门控对应键：当前类型标签+推荐+接口+显示类型全 settled-ok
  // 才发请求；布尔派生进 deps，无关键落定不重跑 effect、不重置
  // 12 秒总预算/attempt（预算只随标签/类型/手动重试开新轮）
  // M1 有效标签原子派生：当前标签不在当前类型表内（切类型/
  // 删标签中间态）直接以该类型首标签取数，不等纠正 effect
  const doubanTagList = doubanDisplayType === "movie" ? doubanMovieTags : doubanTvTags;
  const doubanTagEff = doubanTagList.includes(doubanTag) ? doubanTag : (doubanTagList[0] || doubanTag);
  const doubanGateOk =
    keyStates[doubanDisplayType === "movie" ? K_DOUBAN_MOVIE_TAGS : K_DOUBAN_TV_TAGS] === "ok" &&
    keyStates[K_RECOMMEND_SETTINGS] === "ok" &&
    keyStates[K_DOUBAN_ENDPOINT] === "ok" &&
    keyStates[K_DOUBAN_DISPLAY_TYPE] === "ok";
  useEffect(() => {
    if (!ready) return;
    if (!doubanGateOk) return;
    if (!recommendOn) {
      // 关推荐时清空豆瓣数据（对齐参考版：热搜连带消失）
      setDoubanItems([]);
      setDoubanState("idle");
      return;
    }
    let cancelled = false;
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    let wakeRetry: (() => void) | null = null;
    // 自动重试间隔 500ms 可取消：切标签/关推荐/卸载清理时唤醒等待
    // 并以 cancelled 作废，旧重试不发、迟到结果不写状态
    let retryAnim: { stop: () => void } | null = null;
    const waitRetry = (ms: number) => new Promise<void>((resolve) => {
      wakeRetry = resolve;
      retryAnim = armClock(ms, () => {
        retryAnim = null;
        wakeRetry = null;
        resolve();
      });
    });
    // §5.3 一轮总预算 12 秒（首载+等待+重试共享），手动重试/切
    // 标签开新轮重置；remain<2 秒不发重试直接落失败行
    const roundDeadline = Date.now() + 12000;
    let watchdogAnim: { stop: () => void } | null = null;
    const stopWatchdog = () => { if (watchdogAnim) { watchdogAnim.stop(); watchdogAnim = null; } };
    watchdogAnim = armClock(12000, () => {
      watchdogAnim = null;
      if (cancelled) return;
      ctrl?.abort();
      setDoubanItems([]);
      setDoubanState("fail");
    });
    logFeedback(`操作 首页 豆瓣 加载开始: 标签=${doubanTagEff} 类型=${doubanDisplayType}`);
    setDoubanState("loading");
    // attempt 上限 2（首载+自动重试 1 次，局部计数禁 nonce 自环）：
    // 首败仅可重试类（超时/网络/408/429/5xx）保持 loading 间隔重试，
    // 真故障/0 条直接落失败行；二败落失败行+手动重试，手动/切标签开新轮 ≤2。
    void (async () => {
      for (let attempt = 1; attempt <= 2; attempt++) {
        if (cancelled) return;
        let routeInfo: { route: "direct" | "proxy"; ms: number } | null = null;
        let items: VideoItem[];
        try {
          const remainMs = Math.max(0, roundDeadline - Date.now());
          items = await fetchDouban(doubanEndpoint, doubanDisplayType, doubanTagEff, ctrl?.signal, (info) => { routeInfo = info; }, Math.min(8000, remainMs));
        } catch (e: any) {
          if (cancelled || ctrl?.signal.aborted) return;
          // 退步4：仅超时/网络抖动/408/429/5xx 自动重试，真故障直接落失败
          if (attempt < 2 && isRetryableFetchError(e) && roundDeadline - Date.now() >= 2000) {
            logFeedback(`操作 首页 豆瓣 加载失败自动重试: 标签=${doubanTagEff} 第${attempt}次失败`);
            const ra = typeof e?.__lunaRetryAfterMs === "number" ? e.__lunaRetryAfterMs : 500;
            await waitRetry(Math.min(3000, Math.max(500, ra)));
            if (roundDeadline - Date.now() < 2000) {
              setDoubanItems([]);
              stopWatchdog(); setDoubanState("fail");
              return;
            }
            continue;
          }
          logFeedback(`操作 首页 豆瓣 加载失败: 标签=${doubanTagEff}`);
          setDoubanItems([]);
          stopWatchdog(); setDoubanState("fail");
          return;
        }
        if (cancelled || ctrl?.signal.aborted) return;
        const route = routeInfo as { route: "direct" | "proxy"; ms: number } | null;
        const routeText = route ? ` 路由=${route.route === "direct" ? "直连" : "代理"} 耗时=${route.ms}ms` : "";
        if (items.length > 0) {
          setDoubanItems(items);
          logFeedback(`操作 首页 豆瓣 加载完成成功: ${items.length}条 标签=${doubanTagEff}${routeText} 第${attempt}次`);
          stopWatchdog(); setDoubanState("ok");
          return;
        }
        // 退步4：0 条不重试，直接落失败行
        setDoubanItems(items);
        logFeedback(`操作 首页 豆瓣 加载失败: 0条 标签=${doubanTagEff}${routeText}`);
        stopWatchdog(); setDoubanState("fail");
        return;
      }
    })();
    return () => {
      cancelled = true;
      if (retryAnim) { retryAnim.stop(); retryAnim = null; }
      if (watchdogAnim) { watchdogAnim.stop(); watchdogAnim = null; }
      if (wakeRetry) { const wake = wakeRetry; wakeRetry = null; wake(); }
      ctrl?.abort();
    };
  }, [ready, recommendOn, doubanEndpoint, doubanDisplayType, doubanTagEff, doubanRetryNonce, doubanGateOk]);

  // ---- 直播频道（内存缓存，不持久化） ----
  const [liveChannels, setLiveChannels] = useState<Record<string, LiveChannel[]>>({});
  const [liveGroup, setLiveGroup] = useState("全部");
  const enabledLiveSources = liveSources.filter((s) => s.enabled);
  // 已尝试过的直播源（成功或失败都不重复自动拉取，对齐参考版 fail 不重试）
  const liveTriedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!ready) return;
    // Q16/H1：并行拉取先到先显；不因 liveSources 变化取消在途请求，两源先后都显示
    enabledLiveSources.forEach((s) => {
      if (liveTriedRef.current.has(s.id) || liveChannels[s.id]) return;
      liveTriedRef.current.add(s.id);
      logFeedback(`操作 首页 直播 加载开始: ${s.name}`);
      fetchLiveChannels(s).then((chans) => {
        logFeedback(`操作 首页 直播 加载完成成功: ${s.name} ${chans.length}个频道`);
        setLiveChannels((prev) => ({ ...prev, [s.id]: chans }));
        setLiveSources((prev) => prev.map((x) => (x.id === s.id && (x.channelCount !== chans.length || x.channelState !== "ok") ? { ...x, channelCount: chans.length, channelState: "ok" } : x)));
      }).catch(() => {
        logFeedback(`操作 首页 直播 加载失败: ${s.name}`);
        setLiveSources((prev) => prev.map((x) => (x.id === s.id && x.channelState !== "fail" ? { ...x, channelState: "fail" } : x)));
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- enabledLiveSources 是每渲染由 liveSources 现算的新数组，补入会每渲染重跑；liveChannels 只作已拉取快照检查（真防重拉是 liveTriedRef），补入会在每源频道落定后重跑，触发键 ready/liveSources 已在依赖
  }, [ready, liveSources]);
  // 直播源行点按播放：优先播该源已解析的第一个频道，否则把源本身当频道
  const playLiveSource = useCallback(
    (s: LiveSource) => {
      const chans = liveChannels[s.id];
      if (chans && chans.length > 0) playLiveChannel({ ...chans[0], sourceId: s.id, sourceName: s.name });
      else playLiveChannel({ name: s.name, url: s.m3u, logo: "", group: "", tvgId: "", sourceId: s.id, sourceName: s.name });
    },
    [liveChannels, playLiveChannel],
  );

  // ---- 分类页：按分类向 CMS 取数（?ac=videolist&t=，全部用 ?ac=videolist）；数据源与首页共用
  // activeDataSource（首页取数成功后记录的源，含失败自动回退后的实际源），无匹配的分类名直接空态，不猜 id。
  const [selectedCategory, setSelectedCategory] = useState("全部");
  const [categoryItems, setCategoryItems] = useState<VideoItem[]>([]);
  const [categoryState, setCategoryState] = useState<"idle" | "loading" | "ok" | "fail">("idle");
  const [categoryRetryNonce, setCategoryRetryNonce] = useState(0);
  const [categoryPage, setCategoryPage] = useState(1);
  const [categoryPageCount, setCategoryPageCount] = useState(1);
  const [categoryPagingMore, setCategoryLoadingMore] = useState(false);
  const [categoryFetching, setCategoryFetching] = useState(false);
  const categoryReqKeyRef = useRef("");
  const categoryCacheRef = useRef<Record<string, any>>({});
  // ref 门控（2026-12-30）：首屏未完成禁分页、切签同步重置，不靠
  // state 闭包时序；代次丢弃旧分页/迟到首屏结果
  const categoryFetchingRef = useRef(false);
  const categoryPageRef = useRef(1);
  const categoryPageCountRef = useRef(1);
  const categoryGenRef = useRef(0);
  const categoryPagingMoreGenRef = useRef(0);
  // 二轮 Low：分页门控唯一 token 序——同代次分页封顶落态后新
  // 分页启动，旧分页 finally 只清自己 token，不清新分页门控
  const categoryPagingMoreSeqRef = useRef(0);
  // lastGood 身份键（整改 H1）：key（选中签）+api（源）+meta
  // （成人过滤/隐藏成人源/代理哈希）三者全符才可保留，成人过滤
  // 口径变化或换源后旧内容不得跨口径/跨源泄漏保留
  type CategoryLastGood = {
    key: string; api: string;
    meta: { adultFilter: boolean; hideAdultSource: boolean; proxy: string };
    items: VideoItem[]; pageCount: number;
  };
  const categoryLastGoodRef = useRef<CategoryLastGood | null>(null);
  useEffect(() => { categoryPageRef.current = categoryPage; }, [categoryPage]);
  useEffect(() => { categoryPageCountRef.current = categoryPageCount; }, [categoryPageCount]);
  useEffect(() => { categoryFetchingRef.current = categoryFetching; }, [categoryFetching]);
  // 父签聚合虚拟分页状态（内存，键 api|t:父id；切签/换源键不符
  // 即失效）。二轮 M2：游标带展示页码 shownPage——缓存重进回
  // 首屏而游标已推进时页码不对齐，压 pageCount=1 禁分页，
  // 不得跳条/重复；新聚合胜出重置 shownPage=1
  const aggregateStateRef = useRef<{ key: string; state: AggregateState; shownPage: number } | null>(null);
  // 第4轮 Low2：分类会话代次——离页/每轮竞速递增（进入分类首轮竞速即递增），
  // 全部竞速赢家补表捕获代次，过期补表只缓存落盘不做副作用（见 applyClasses）
  const categorySessionGenRef = useRef(0);
  const tabRef = useRef(tab);
  tabRef.current = tab;
  // 当前数据源 id 的 ref 镜像（异步回调读最新值）
  const activeDataSourceIdRef = useRef(activeDataSourceId);
  activeDataSourceIdRef.current = activeDataSourceId;
  // 无代理提示每轮一次（roundKey=请求键/分类轮次键）
  const categoryNoProxyToastKeyRef = useRef("");
  const maybeCategoryNoProxyToast = useCallback((roundKey: string, hasFreshCache: boolean) => {
    if (hasFreshCache || (networkProxy.general || "").trim()) return;
    if (categoryNoProxyToastKeyRef.current === roundKey) return;
    categoryNoProxyToastKeyRef.current = roundKey;
    logFeedback("操作 分类 失败无代理提示配置代理");
    logFeedback("分类 无代理提示已抑制（第二批零文案）");
  }, [networkProxy.general]);
  // L1：离页/换签后无代理提示可再弹（同 roundKey 不永久抑制）
  useEffect(() => {
    categoryNoProxyToastKeyRef.current = "";
  }, [tab, selectedCategory]);
  // L5/L-B：分类缓存新鲜度统一口径——meta（成人过滤/隐藏成人源/代理）须
  // 与当前一致、30 分钟内、净化后列表非空才算新鲜；无 meta 旧缓存无法
  // 证明写入时过滤口径，成人过滤/隐藏成人源开时不信任（不先显、失败不
  // 保留）；失败提示抑制与缓存上屏共用，meta 不符不得抑制无代理提示
  type CategoryCacheEntry = {
    list?: unknown; pagecount?: number; savedAt?: number;
    meta?: { adultFilter?: boolean; hideAdultSource?: boolean; proxy?: string };
  };
  const categoryCacheMetaOk = (entry: CategoryCacheEntry | null | undefined): boolean => {
    if (!entry || typeof entry !== "object") return false;
    return entry.meta === undefined
      ? !(adultFilter || hideAdultSource)
      : (entry.meta?.adultFilter === adultFilter
        && entry.meta?.hideAdultSource === hideAdultSource
        && proxyMetaMatches(entry.meta?.proxy, networkProxy.general));
  };
  const categoryCacheAge = (entry: CategoryCacheEntry | null | undefined): number =>
    typeof entry?.savedAt === "number" ? Date.now() - entry.savedAt : NaN;
  const isFreshCategoryCache = (entry: CategoryCacheEntry | null | undefined): boolean => {
    const age = categoryCacheAge(entry);
    return categoryCacheMetaOk(entry) && sanitizeCmsList(entry?.list).length > 0
      && Number.isFinite(age) && age >= 0 && age <= 30 * 60 * 1000;
  };
  // last-good 保留口径（Low9 口径对齐：保留无年龄上限，变更单
  // 后续改）：meta 隔离 + 非空即可先显/失败保留（含任意过期
  // 缓存，DNS 抖动不整页失败），只有 confirmed 空才清；无 meta 且
  // 成人过滤开仍不信任（L-B 不回退）。新鲜口径（30 分钟/聚合
  // 5 分钟）只决定零请求先显，不决定保留资格。
  const isRetainedCategoryCache = (entry: CategoryCacheEntry | null | undefined): boolean => {
    const age = categoryCacheAge(entry);
    return categoryCacheMetaOk(entry) && sanitizeCmsList(entry?.list).length > 0
      && Number.isFinite(age) && age >= 0;
  };
  // 父签聚合缓存 5 分钟新鲜：期内先显且零请求，meta 变化不复用
  const isFreshAggregateCache = (entry: CategoryCacheEntry | null | undefined): boolean => {
    const age = categoryCacheAge(entry);
    return categoryCacheMetaOk(entry) && sanitizeCmsList(entry?.list).length > 0
      && Number.isFinite(age) && age >= 0 && age <= 5 * 60 * 1000;
  };
  const categoryCacheLogBytesRef = useRef(0);
  // 第六批⑤ 分类缓存统一写入：瘦身（剥 vod_play_url 等大字段
  // 留 epCount）+40 条上限+512KB 表帽/128KB 单入口帽，内存与
  // 磁盘同口径；字节日志节流（变化>10% 或淘汰/超限才记）
  const persistCategoryCache = useCallback(() => {
    const fitted = fitCategoryCacheTable(slimCategoryCacheTable(categoryCacheRef.current));
    // 整改 L2：>128KB 入口只不落盘，内存保留本会话先显
    categoryCacheRef.current = fitted.memoryTable;
    const lastBytes = categoryCacheLogBytesRef.current;
    if (fitted.evictedKeys.length > 0 || fitted.droppedOversizeKeys.length > 0
      || lastBytes === 0 || Math.abs(fitted.bytes - lastBytes) > lastBytes * 0.1) {
      categoryCacheLogBytesRef.current = fitted.bytes;
      logFeedback(`操作 分类缓存写入: 字节=${fitted.bytes} 入口=${Object.keys(fitted.table).length} 淘汰=${fitted.evictedKeys.length} 超限入口=${fitted.droppedOversizeKeys.length}`);
    }
    guardedCacheSafeSet(K_CATEGORY_CACHE, JSON.stringify(fitted.table));
  }, [guardedCacheSafeSet]);
  const writeCategoryCache = useCallback((key: string, list: any[], pagecount: number, meta: any) => {
    categoryCacheRef.current[key] = { list, pagecount, savedAt: Date.now(), meta };
    const entries = Object.entries(categoryCacheRef.current);
    if (entries.length > 40) {
      entries.sort((a: any, b: any) => (a[1]?.savedAt || 0) - (b[1]?.savedAt || 0))
        .slice(0, entries.length - 40)
        .forEach(([k]) => delete categoryCacheRef.current[k]);
    }
    persistCategoryCache();
  }, [persistCategoryCache]);
  // confirmed 空清缓存：旧内容不得在下次进入时冒充现存内容
  const evictCategoryCache = useCallback((key: string) => {
    if (!(key in categoryCacheRef.current)) return;
    delete categoryCacheRef.current[key];
    persistCategoryCache();
  }, [persistCategoryCache]);
  const categoryPagingMoreRef = useRef(false);

  const categorySource = useCallback(
    () => {
      const cur = videoSources.find((x) => x.id === activeDataSourceId);
      // 首页选中源后来被停用/成人过滤隐藏时不得继续用，与首页池口径一致
      if (cur && cur.enabled && !((adultFilter || hideAdultSource) && cur.isAdult)) return cur;
      return getDataSource(videoSources, adultFilter, hideAdultSource);
    },
    [videoSources, activeDataSourceId, adultFilter, hideAdultSource],
  );
  const categorySourceApiRef = useRef<string | null>(null);
  // 兜底换源时已按新源分类表算好选中签，api 变化 effect 不得再重置为「全部」
  const categoryFallbackApiRef = useRef<string | null>(null);
  // M-A：补表串行换源后下一轮分类取数只查 owner 单源重取第1页，
  // 防原赢家再次竞速胜出与补表换源来回循环、内容跨源混拼
  const categoryOwnerOnlyApiRef = useRef<string | null>(null);
  useEffect(() => {
    const api = categorySource()?.api ?? null;
    if (categorySourceApiRef.current !== null && normalizeUrlKey(api || "") !== normalizeUrlKey(categorySourceApiRef.current)) {
      if (normalizeUrlKey(api || "") !== normalizeUrlKey(categoryFallbackApiRef.current || "")) setSelectedCategory("全部");
      categoryFallbackApiRef.current = null;
    }
    categorySourceApiRef.current = api;
  }, [categorySource]);
  // 兜底池与首页同口径：启用源、成人过滤开时不含成人源；有常规源时排除测试源
  // （与首页竞速一致，测试源只有演示数据）；当前源优先，其余默认源优先
  const categoryPool = useCallback(
    (first?: VideoSource | null): VideoSource[] => {
      const seenApi = new Set<string>();
      const pool0 = videoSources.filter((x) => {
        if (!x.enabled || ((adultFilter || hideAdultSource) && x.isAdult)) return false;
        const k = normalizeUrlKey(x.api);
        if (seenApi.has(k)) return false;
        seenApi.add(k);
        return true;
      });
      const nonTest = pool0.filter((x) => !isTestSource(x));
      const pool = nonTest.length > 0 ? nonTest : pool0;
      const ordered = orderSourcesForData(pool);
      if (!first || !pool.some((x) => x.id === first.id)) return ordered;
      return [first, ...ordered.filter((x) => x.id !== first.id)];
    },
    [videoSources, adultFilter, hideAdultSource],
  );
  // 分类表兜底 remap 用最新选中签/旧表（不进 effect deps，避免选中变化取消在途补取）
  const selectedCategoryRef = useRef(selectedCategory);
  selectedCategoryRef.current = selectedCategory;
  const cmsClassesRef = useRef(cmsClasses);
  cmsClassesRef.current = cmsClasses;
  // M1：换源后选中签同名重映射——旧 type_id 绝不跨源复用，按旧表签名字
  // 在新源表找同名签换新 id，无同名/旧表无此签回「全部」
  const remapSelectedCategory = useCallback((cls: any[], selOverride?: string) => {
    const sel = selOverride ?? selectedCategoryRef.current;
    if (sel === "全部") return;
    const oldName = String(cmsClassesRef.current.find((c: any) => `t:${String(c.type_id)}` === sel)?.type_name || "").trim();
    const visible = visibleCmsClasses(cls, adultFilter, hideAdultSource);
    const same = oldName ? visible.find((c: any) => String(c.type_name || "").trim() === oldName) : null;
    setSelectedCategory(same ? `t:${String(same.type_id)}` : "全部");
  }, [adultFilter, hideAdultSource]);
  // 切签同步重置（ref 门控）：同 tick 内禁分页、页码归 1、代次递增
  // 丢弃旧分页迟到追加，不等 effect/state 闭包更新
  const selectCategory = useCallback((key: string) => {
    if (selectedCategoryRef.current === key) return;
    selectedCategoryRef.current = key;
    categoryGenRef.current += 1;
    categoryFetchingRef.current = true;
    // 旧分页在途门控不清：首屏完成后也不得与旧分页并行串发，
    // 旧分页落定（finally/独立落态）才释放 loadingMore
    categoryPageRef.current = 1;
    categoryPageCountRef.current = 1;
    setCategoryPage(1);
    setCategoryPageCount(1);
    // 整改 M6 切签同步清旧：同 tick 清旧列表+置 loading，
    // 不等 effect 才清（旧类目内容不滞留一帧/数秒）
    setCategoryItems([]);
    setCategoryState("loading");
    setSelectedCategory(key);
  }, []);
  const fetchCategoryPage = useCallback(
    async (src: VideoSource, cat: string, pg: number, timeoutMs: number = TIMEOUT_LIST, signal?: any, onQueueWait?: (ms: number) => void): Promise<any> => {
      const base = `${src.api.replace(/\/+$/, "")}/`;
      if (cat === "全部") return fetchJsonViaProxy(`${base}?ac=videolist&pg=${pg}`, "", "", timeoutMs, signal, "interactive", onQueueWait);
      const typeId = cat.startsWith("t:") ? cat.slice(2) : "";
      if (!typeId) return null;
      return fetchJsonViaProxy(`${base}?ac=videolist&t=${encodeURIComponent(typeId)}&pg=${pg}`, "", "", timeoutMs, signal, "interactive", onQueueWait);
    },
    [],
  );
  // 第四批首页为你推荐取数：继续区为空时用分类热门（videolist
  // 全部前两页、hits 降序）填充，未访分类页也要能取——独立向
  // 分类数据源（失败顺池换源至多 3 个）后台取数，不依赖
  // categoryItems；同源池只取一轮，继续非空不取。
  const [categoryHotItems, setCategoryHotItems] = useState<VideoItem[]>([]);
  // 复审残留①：条目绑定取数时的池指纹（候选 api+成人过滤口径），
  // 渲染时与当前池指纹比对，不认账即不渲染——成人源被删/取消
  // 标记/改 api 后，旧池条目不再靠当前 isAdult 名单过滤（源已
  // 不在名单里时旧过滤失效），也不等 effect 门控放行才清
  const [categoryHotPoolKey, setCategoryHotPoolKey] = useState("");
  const categoryHotFetchedKeyRef = useRef("");
  useEffect(() => {
    if (!ready) return;
    if (keyStates[K_WATCH_HISTORY] !== "ok" || keyStates[K_VIDEO_SOURCES] !== "ok") return;
    // 等最新上映落定数据源再取（避免先按默认源取一轮、赢家源
    // 落定又取一轮）；最新失败同样放行走池内候选
    if (!activeDataSourceId && sourceLatestState !== "ok" && sourceLatestState !== "fail") return;
    if (continueWatchingItems(watchHistory, Date.now()).length > 0) return;
    const candidates = categoryPool(categorySource()).slice(0, 3);
    if (candidates.length === 0) {
      // 审查 M1：候选池空清旧推荐数据，不留上一轮源池的条目
      if (categoryHotFetchedKeyRef.current !== "") {
        categoryHotFetchedKeyRef.current = "";
        setCategoryHotItems([]); setCategoryHotPoolKey("");
      }
      return;
    }
    const fetchKey = candidates.map((c) => c.api).join(",") + `|${adultFilter}|${hideAdultSource}`;
    if (categoryHotFetchedKeyRef.current === fetchKey) return;
    categoryHotFetchedKeyRef.current = fetchKey;
    // 终审 M1：fetchKey 变化（成人过滤/源池换池）即清旧池，新池
    // 未落定 interim 不得经为你推荐浮出旧池（成人）内容；新池
    // 结果落账后再上屏，失败清占键整区不渲染（见下）
    setCategoryHotItems([]); setCategoryHotPoolKey("");
    // 不随 deps 变化取消在途取数（keyStates/watchHistory 频繁变
    // 化会误杀且占键不释放）；源池变化时 fetchKey 被新一轮覆盖，
    // 旧结果落账前核对占键丢弃
    void (async () => {
      for (const cand of candidates) {
        if (categoryHotFetchedKeyRef.current !== fetchKey) return;
        try {
          const base = `${cand.api.replace(/\/+$/, "")}/`;
          const pages = await Promise.all([1, 2].map((pg) =>
            fetchJsonViaProxy(`${base}?ac=videolist&pg=${pg}`, "", "", TIMEOUT_LIST, undefined, "background")
              .catch(() => null),
          ));
          if (categoryHotFetchedKeyRef.current !== fetchKey) return;
          const items = pages.flatMap((d) => sanitizeCmsList(d?.list)
            .map((v: any) => mapCmsVod(v, cand.name, cand.api, cand.detailUrl || "")));
          if (items.length === 0) continue;
          const hot = items
            .map((item, idx) => ({ item, idx }))
            .sort((a, b) => (Number(b.item.hits) || 0) - (Number(a.item.hits) || 0) || a.idx - b.idx)
            .map(({ item }) => item);
          // 审查 M1：首候选全垃圾/全与最新豆瓣同片时清洗后为
          // 空，不占位收工，继续换下一候选源
          const usable = homeRecommendItems({
            continueItems: [],
            categoryHotItems: hot,
            latestItems: sourceLatest,
            doubanItems,
          });
          if (usable.length === 0) {
            logFeedback(`操作 首页 为你推荐 候选无可用条目换源: 源=${cand.name} 原始${hot.length}条`);
            continue;
          }
          setCategoryHotPoolKey(fetchKey);
          setCategoryHotItems(hot);
          logFeedback(`操作 首页 为你推荐 分类热门加载完成: ${hot.length}条 源=${cand.name}`);
          return;
        } catch { /* 下一候选源 */ }
      }
      // 审查 M1：全候选失败/无可用条目清旧推荐数据（不留上一
      // 轮条目冒充本轮结果）+清占键允许源池/过滤变化后重试，
      // 整区不渲染
      if (categoryHotFetchedKeyRef.current === fetchKey) {
        categoryHotFetchedKeyRef.current = "";
        setCategoryHotItems([]); setCategoryHotPoolKey("");
      }
    })();
  }, [ready, watchHistory, keyStates, categoryPool, categorySource, adultFilter, hideAdultSource, activeDataSourceId, sourceLatestState, sourceLatest, doubanItems]);
  const categoryPageCountOf = (d: any, list: any[], pg: number) => {
    const pc = typeof d?.pagecount === "number" ? d.pagecount : parseInt(String(d?.pagecount), 10);
    if (pc > 0) return pc;
    // 响应没给 pagecount 时：满页（CMS 默认 20 条/页）假定还有下一页，取到空页时自然停
    return list.length >= 20 ? pg + 1 : pg;
  };
  // 分类表补取：首页 ac=list 失败/超时致分类表为空时，进分类页向数据源补取一次
  // （同源同重试轮次只补一次，失败/空表给重试入口，不无限补取；离页后重进可再补）
  const [classesFetchState, setClassesFetchState] = useState<"idle" | "loading" | "ok" | "fail">("idle");
  const classesAttemptRef = useRef("");
  // 第4轮 Low2：attempt 键归属代次（补表占键时记 raceGen，补取 effect 占键记 -1），
  // 过期补表清理 attempt/loading 只动自己占的键，不误清新一轮
  const classesAttemptGenRef = useRef(-1);
  useEffect(() => {
    if (tab !== "category") {
      classesAttemptRef.current = "";
      classesAttemptGenRef.current = -1;
      return;
    }
    const src = categorySource();
    if (!src) {
      classesAttemptRef.current = "";
      classesAttemptGenRef.current = -1;
      setClassesFetchState("idle");
      return;
    }
    if (cmsClasses.length > 0 && cmsClassesApi === src.api) {
      classesAttemptRef.current = "";
      classesAttemptGenRef.current = -1;
      setClassesFetchState("ok");
      return;
    }
    // 补表与内容不并行抢槽：全部内容首屏未落定时补表延后，
    // 内容 fetching 落定后 effect 以 categoryFetching 变化重跑再补；
    // 具体签无本源表时内容不发请求，补表立即进行
    if (selectedCategory === "全部") {
      const contentReqKey = `${src.api}|${selectedCategory}|${categoryRetryNonce}|${adultFilter ? 1 : 0}${hideAdultSource ? 1 : 0}|${networkProxy.general}`;
      if (categoryFetchingRef.current || categoryReqKeyRef.current !== contentReqKey) return;
    }
    const key = `${src.api}|${categoryRetryNonce}`;
    if (classesAttemptRef.current === key) return;
    classesAttemptRef.current = key;
    classesAttemptGenRef.current = -1;
    let cancelled = false;
    let landed = false;
    // 独立落态定时器：整轮补取 categoryDeadlineMs（默认 8 秒）到点
    // abort 并落失败态，不依赖 fetch 响应 abort；迟到结果以
    // landed/cancelled 丢弃。离页/换签 cleanup 同样 abort。
    const classesCtrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const classesDeadlineTimer = setTimeout(() => {
      if (cancelled || landed) return;
      landed = true;
      classesCtrl?.abort();
      if (classesAttemptRef.current === key && classesAttemptGenRef.current === -1) {
        classesAttemptRef.current = "";
        setClassesFetchState("fail");
      }
    }, categoryDeadlineMs);
    setClassesFetchState("loading");
    // 方案A④：分类表 ac=list 失败同样换源，首个取到表的源成为分类数据源；
    // 整轮补取总时限 categoryDeadlineMs（单源仍 ≤TIMEOUT_LIST），慢源串行不无限拖
    void (async () => {
      const deadline = Date.now() + categoryDeadlineMs;
      for (const cand of categoryPool(src)) {
        const remain = deadline - Date.now();
        if (remain <= 0) break;
        try {
          const d = await fetchJsonViaProxy(`${cand.api.replace(/\/+$/, "")}/?ac=list`, "", "", Math.min(TIMEOUT_LIST, remain), classesCtrl?.signal);
          if (cancelled || landed) return;
          const cls = sanitizeCmsClasses(d?.class);
          if (cls.length === 0) continue;
          setCmsClasses(cls);
          setCmsClassesApi(cand.api);
          persistCmsClasses(cand.api, cls);
          setClassesFetchState("ok");
          if (cand.id !== src.id) {
            remapSelectedCategory(cls);
            categoryFallbackApiRef.current = cand.api;
            setActiveDataSourceId(cand.id);
          }
          landed = true;
          clearTimeout(classesDeadlineTimer);
          return;
        } catch {
          if (cancelled || landed) return;
        }
      }
      clearTimeout(classesDeadlineTimer);
      if (!cancelled && !landed) { landed = true; setClassesFetchState("fail"); }
    })();
    return () => {
      cancelled = true;
      clearTimeout(classesDeadlineTimer);
      classesCtrl?.abort();
      // 补取被 deps 变化/离页取消后必须清 attempt 键：否则同 key 重进 effect
      // 被守卫挡住、classesFetchState 永久停在 loading。成功后 cleanup 同样
      // 清键无害——重跑会因分类表已就绪走 ok 早退，不会重复补取。
      // Low2：只清补取自己占的键（gen=-1），补表已占同名键时不动补表的键
      if (classesAttemptRef.current === key && classesAttemptGenRef.current === -1) classesAttemptRef.current = "";
    };
  }, [tab, cmsClasses, cmsClassesApi, categoryRetryNonce, categorySource, categoryPool, persistCmsClasses, showToast, tf, remapSelectedCategory, selectedCategory, categoryFetching, adultFilter, hideAdultSource, networkProxy.general]);

  useEffect(() => {
    if (tab !== "category") {
      // 第4轮 Low2：离页递增会话代次，在途补表自此过期（只落盘不做副作用）
      categorySessionGenRef.current += 1;
      categoryReqKeyRef.current = "";
      // 终审 Low-2：ownerOnly 单源标记离页清，防残留到重进时误锁单源
      // （或 src 已变永不匹配而长期残留）
      categoryOwnerOnlyApiRef.current = null;
      categoryFetchingRef.current = false;
      setCategoryFetching(false);
      setCategoryItems([]);
      setCategoryState("idle");
      return;
    }
    const src = categorySource();
    if (!src) {
      categoryFetchingRef.current = false;
      setCategoryFetching(false);
      setCategoryItems([]);
      setCategoryState("idle");
      return;
    }
    const effectiveClasses = cmsClassesApi === src.api ? visibleCmsClasses(cmsClasses, adultFilter, hideAdultSource) : [];
    if (selectedCategory !== "全部" && !effectiveClasses.some((c: any) => `t:${String(c.type_id)}` === selectedCategory)) {
      categoryFetchingRef.current = false;
      setCategoryFetching(false);
      setCategoryItems([]);
      // 本源分类表非空但源站无此分类：空态；无本源表：补取中显加载、补取失败显重试
      if (effectiveClasses.length > 0) setCategoryState("ok");
      else if (classesFetchState === "fail") {
        setCategoryState("fail");
        const freshEarly = isFreshCategoryCache(categoryCacheRef.current[`${src.api}|${selectedCategory}`]);
        maybeCategoryNoProxyToast(`${src.api}|${selectedCategory}|${categoryRetryNonce}`, freshEarly);
      } else setCategoryState("loading");
      return;
    }
    // 请求键守卫：effect 因 classes 状态/源引用变化重跑时同键不重发
    const reqKey = `${src.api}|${selectedCategory}|${categoryRetryNonce}|${adultFilter ? 1 : 0}${hideAdultSource ? 1 : 0}|${networkProxy.general}`;
    if (categoryReqKeyRef.current === reqKey) return;
    categoryReqKeyRef.current = reqKey;
    // 第4轮 Low2：每轮竞速递增会话代次并捕获（进入分类首轮同此），
    // 本轮全部竞速赢家补表以此代次判过期；同键 effect 重跑不递增
    categorySessionGenRef.current += 1;
    const raceGen = categorySessionGenRef.current;
    logFeedback(`操作 分类 进入加载开始: ${selectedCategory === "全部" ? "全部" : String(effectiveClasses.find((c: any) => `t:${String(c.type_id)}` === selectedCategory)?.type_name || selectedCategory)} 第1页 源=${src.name}`);
    let cancelled = false;
    let settledReq = false;
    let landed = false;
    let contentWon = false;
    categoryGenRef.current += 1;
    // H1 lastGood 身份快照：本轮 meta 口径，写入/保留判定共用
    const lastGoodMeta = { adultFilter, hideAdultSource, proxy: proxyMetaValue(networkProxy.general) };
    const cacheKey = `${src.api}|${selectedCategory}`;
    const cached = categoryCacheRef.current[cacheKey];
    const isParentCategory = selectedCategory !== "全部"
      && childrenOf(effectiveClasses as any, selectedCategory.slice(2)).length > 0;
    // 父签聚合缓存 5 分钟新鲜先显且零请求；meta 变化不复用，
    // 过期聚合缓存走 retained 先显+后台刷新
    if (isParentCategory && isFreshAggregateCache(cached)) {
      const items = sanitizeCmsList(cached.list).map((v) => mapCmsVod(v, src.name, src.api, src.detailUrl || ""));
      // 无聚合游标（重启后缓存命中）禁分页，防普通 t:父签 pg2 串页；
      // 同会话切走回来游标仍在且展示页码对齐首屏（shownPage=1）
      // 才保留聚合分页，游标已推进（shownPage>1）不对齐压 1
      const aggPageCount = aggregateStateRef.current?.key === cacheKey
        && aggregateStateRef.current.shownPage === 1 ? (cached.pagecount || 1) : 1;
      categoryLastGoodRef.current = { key: selectedCategory, api: src.api, meta: lastGoodMeta, items, pageCount: aggPageCount };
      setCategoryItems(items);
      setCategoryPage(1);
      categoryPageRef.current = 1;
      setCategoryPageCount(aggPageCount);
      categoryPageCountRef.current = aggPageCount;
      setCategoryState("ok");
      categoryFetchingRef.current = false;
      setCategoryFetching(false);
      return;
    }
    // 缓存隔离 meta 口径：口径变化不复用旧缓存，防关过滤时缓存的
    // 成人内容在开过滤后泄漏。retained（含过期）先显+后台刷新，
    // 失败保留 last-good，只有 confirmed 空才清。
    const hasRetainedCache = isRetainedCategoryCache(cached);
    // H1：lastGood 须 key+api+meta 全符才保留（成人过滤/换源不保留）
    const lg = categoryLastGoodRef.current;
    const lastGood = lg && lg.key === selectedCategory && lg.api === src.api
      && lg.meta?.adultFilter === adultFilter
      && lg.meta?.hideAdultSource === hideAdultSource
      && proxyMetaMatches(lg.meta?.proxy, networkProxy.general)
      ? lg : null;
    const retainedItems = hasRetainedCache
      ? sanitizeCmsList(cached.list).map((v: any) => mapCmsVod(v, src.name, src.api, src.detailUrl || ""))
      : (lastGood?.items || []);
    // M4+二轮 M2：父签 retained 无聚合游标或游标展示页码与
    // 回首屏不对齐（shownPage≠1）时 pageCount 压 1，防普通
    // t:父签 pg2 串页/聚合跳条；对齐才保留分页（后台刷新胜出
    // 会重置游标与页码）
    const retainedPageCount = isParentCategory
      && (aggregateStateRef.current?.key !== cacheKey || aggregateStateRef.current.shownPage !== 1)
      ? 1
      : (hasRetainedCache ? (cached.pagecount || 1) : (lastGood?.pageCount || 1));
    const hasRetained = retainedItems.length > 0;
    if (hasRetained) {
      categoryLastGoodRef.current = { key: selectedCategory, api: src.api, meta: lastGoodMeta, items: retainedItems, pageCount: retainedPageCount };
      setCategoryItems(retainedItems);
      setCategoryPageCount(retainedPageCount);
      categoryPageCountRef.current = retainedPageCount;
      setCategoryState("ok");
    } else setCategoryState("loading");
    setCategoryPage(1);
    categoryPageRef.current = 1;
    if (!hasRetained) { setCategoryPageCount(1); categoryPageCountRef.current = 1; }
    categoryFetchingRef.current = true;
    setCategoryFetching(true);
    // 独立落态定时器 8 秒：到点 abort 并落态（失败保留 last-good，
    // 无保留落失败态），不依赖 fetch 响应 abort；代次/请求键不符
    // 或已胜出只释放 fetching 门控，迟到结果以 cancelled 丢弃。
    const deadline = Date.now() + categoryDeadlineMs;
    const raceCtrl: AbortController | null = typeof AbortController !== "undefined" ? new AbortController() : null;
    const deadlineTimer = setTimeout(() => {
      if (cancelled || landed) return;
      if (categorySessionGenRef.current !== raceGen || tabRef.current !== "category") return;
      landed = true;
      settledReq = true;
      cancelled = true;
      raceCtrl?.abort();
      categoryFetchingRef.current = false;
      setCategoryFetching(false);
      if (contentWon) return;
      if (hasRetained) {
        setCategoryItems(retainedItems);
        setCategoryPageCount(retainedPageCount);
        categoryPageCountRef.current = retainedPageCount;
        setCategoryState("ok");
      } else {
        setCategoryItems([]);
        setCategoryState("fail");
        maybeCategoryNoProxyToast(reqKey, false);
      }
    }, categoryDeadlineMs);
    // M5：当前源若已被池排除（如有常规源时的测试源），不得凭 src 身份
    // 绕过池排除强行进竞速候选；src 在池内才置首，其余按健康序
    const pickRaceCandidates = (pool: VideoSource[]): VideoSource[] => {
      if (categoryOwnerOnlyApiRef.current === src.api) {
        categoryOwnerOnlyApiRef.current = null;
        return [src];
      }
      return (pool.some((x) => x.id === src.id)
        ? [src, ...sortByHealth(pool.filter((x) => x.id !== src.id), false)]
        : sortByHealth(pool, false)).slice(0, 4);
    };
    void (async () => {
      // 分类竞速（CR-20261219 v2）：具体签并行竞速 4 个健康源同名分类（各按本源 type_id，
      // 绝不跨源复用），最快非空胜出、空不胜出、输家 abort 且迟到不覆盖；
      // 总封顶 categoryDeadlineMs（默认 8 秒）出失败态+重试
      if (selectedCategory !== "全部") {
        const curName = String(effectiveClasses.find((c: any) => `t:${String(c.type_id)}` === selectedCategory)?.type_name || "").trim();
        const racePool = categoryPool(src).filter((x) => x.id === src.id || !isCircuitOpen(sourceHealthRef.current.get(x.api)));
        const candidates = pickRaceCandidates(racePool);
        const raceDeadline = deadline;
        const ctrl = raceCtrl;
        const timer = deadlineTimer;
        let won = false;
        let sawRaceEmpty = false;
        let sawRaceFail = false;
        let emptyCount = 0;
        // 第4轮 Low1：空分级 confirmed/unknown——videolist 在封顶前落定且
        // 未 abort 才 confirmed empty；封顶后/abort 落定、缓存 id 空未刷新
        // 确认均记 unknown，聚合 unknown>0 落失败态不落假空态
        let unknownCount = 0;
        const markUnknown = () => { unknownCount += 1; sawRaceFail = true; };
        const noSameName: Array<{ cand: VideoSource; cls: any[]; fromCache: boolean }> = [];
        const attempt = async (cand: VideoSource): Promise<void> => {
          try {
            let typeId = cand.id === src.id ? selectedCategory.slice(2) : "";
            let cls: any[] = [];
            let clsFromCache = false;
            if (!typeId) {
              // v3：候选有未过期缓存表跳 ac=list 直接取 videolist（2 RTT→1 RTT），
              // 无缓存才取表；缓存表只按本源 api 使用不跨源套用
              const cachedCls = freshCachedClasses(cmsClassesCacheRef.current[cand.api]);
              if (cachedCls.length > 0) {
                cls = cachedCls;
                clsFromCache = true;
              } else {
                const remain0 = raceDeadline - Date.now();
                if (remain0 <= 0) { if (!won && !cancelled) markUnknown(); return; }
                const ld = await fetchJsonViaProxy(`${cand.api.replace(/\/+$/, "")}/?ac=list`, "", "", Math.min(TIMEOUT_LIST, remain0), ctrl?.signal);
                cls = sanitizeCmsClasses(ld?.class);
                // Low1：新鲜表封顶后/abort 才落定，无同名不记 confirmed 空
                if (Date.now() >= raceDeadline || ctrl?.signal.aborted) {
                  const vis0 = visibleCmsClasses(cls, adultFilter, hideAdultSource);
                  if (!curName || !vis0.some((c: any) => String(c.type_name || "").trim() === curName)) {
                    if (!won && !cancelled) markUnknown();
                    return;
                  }
                }
              }
              const visible = visibleCmsClasses(cls, adultFilter, hideAdultSource);
              const same = curName ? visible.find((c: any) => String(c.type_name || "").trim() === curName) : null;
              if (!same) { sawRaceEmpty = true; noSameName.push({ cand, cls, fromCache: clsFromCache }); return; }
              typeId = String(same.type_id);
            }
            // L-C：缓存表 type_id 可能已失效（源站改分类 id），videolist
            // 空/失败时回源 ac=list 刷新分类表、同名 id 变化再试一次；
            // 当前源的签来自既有分类表（可能为缓存）同口径。刷新表立即
            // 入缓存防下次再用失效 id；同 id 确认无误则空为真空不重试。
            let refreshed = false;
            let d: any = null;
            let list: any[] = [];
            let videolistMs = 0;
            for (;;) {
              if (won || cancelled) return;
              const remain = raceDeadline - Date.now();
              if (remain <= 0) { markUnknown(); return; }
              // L3/L-A：健康耗时记 videolist 段并扣除排队等待
              const videolistT0 = Date.now();
              let queueWaitMs = 0;
              let pageErr: any = null;
              try {
                d = await fetchCategoryPage(cand, `t:${typeId}`, 1, Math.min(TIMEOUT_LIST, remain), ctrl?.signal, (ms) => { queueWaitMs = ms; });
              } catch (e) { pageErr = e; }
              const resolvedAt = Date.now();
              videolistMs = Math.max(0, resolvedAt - videolistT0 - queueWaitMs);
              if (won || cancelled) return;
              list = pageErr ? [] : sanitizeCmsList(d?.list);
              if (list.length > 0) break;
              // M5：形状错误记失败不记 confirmed 空（不清缓存、
              // 不落假空态），其余候选继续竞速
              if (!pageErr && isShapeBrokenList(d)) { sawRaceFail = true; return; }
              // Low1：空仅在封顶前落定且未 abort 时 confirmed；封顶后/abort
              // 落定的空是 unknown（响应与封顶竞速，未能确认真空）
              const emptyConfirmed = resolvedAt < raceDeadline && !ctrl?.signal.aborted;
              const mayRefresh = !refreshed && (clsFromCache || cand.id === src.id)
                && emptyConfirmed && pageErr?.name !== "AbortError";
              if (!mayRefresh) {
                if (pageErr) throw pageErr;
                if (!emptyConfirmed) { markUnknown(); return; }
                // M3：畸形 list 净化后空不胜出，继续等其余源竞速
                sawRaceEmpty = true; emptyCount += 1; return;
              }
              refreshed = true;
              const remain1 = raceDeadline - Date.now();
              if (remain1 <= 0) {
                // Low1：缓存/当前源 id 空无时间刷新确认 = unknown，与
                // Medium-1 刷新失败统一记 fail，不记 confirmed 空
                if (pageErr) throw pageErr;
                markUnknown(); return;
              }
              let freshCls: any[] = [];
              try {
                const ld = await fetchJsonViaProxy(`${cand.api.replace(/\/+$/, "")}/?ac=list`, "", "", Math.min(TIMEOUT_LIST, remain1), ctrl?.signal);
                freshCls = sanitizeCmsClasses(ld?.class);
              } catch { /* 刷新失败见下：未能确认真空 */ }
              const refreshResolvedAt = Date.now();
              if (won || cancelled) return;
              if (freshCls.length === 0) {
                // 终审 Medium-1 + Low1：缓存表空后 ac=list 刷新失败/空表/
                // 刷新 abort = 未能确认 id 未失效与真空，记 unknown 落
                // 失败态，不得记 empty 冒充真空（当前源真空也不能掩盖
                // 候选未确认）
                markUnknown();
                return;
              }
              if (refreshResolvedAt >= raceDeadline || ctrl?.signal.aborted) {
                // Low1：刷新封顶后/abort 才落定，确认不成立记 unknown；
                // 新表本身有效仍入缓存，防下次再用失效 id
                persistCmsClasses(cand.api, freshCls);
                markUnknown();
                return;
              }
              cls = freshCls;
              clsFromCache = false;
              persistCmsClasses(cand.api, freshCls);
              const visible = visibleCmsClasses(freshCls, adultFilter, hideAdultSource);
              const same = curName ? visible.find((c: any) => String(c.type_name || "").trim() === curName) : null;
              if (!same) { sawRaceEmpty = true; noSameName.push({ cand, cls: freshCls, fromCache: false }); return; }
              if (String(same.type_id) === typeId) {
                if (pageErr) throw pageErr;
                sawRaceEmpty = true; emptyCount += 1; return;
              }
              typeId = String(same.type_id);
            }
            won = true;
            contentWon = true;
            ctrl?.abort();
            const winKey = `${cand.api}|t:${typeId}`;
            writeCategoryCache(winKey, list, categoryPageCountOf(d, list, 1), { adultFilter, hideAdultSource, proxy: proxyMetaValue(networkProxy.general) });
            recordHealthOk(cand.api, videolistMs);
            categoryReqKeyRef.current = `${cand.api}|t:${typeId}|${categoryRetryNonce}|${adultFilter ? 1 : 0}${hideAdultSource ? 1 : 0}|${networkProxy.general}`;
            if (cand.id !== src.id) categoryFallbackApiRef.current = cand.api;
            const winItems = list.map((v: any) => mapCmsVod(v, cand.name, cand.api, cand.detailUrl || ""));
            categoryLastGoodRef.current = { key: `t:${typeId}`, api: cand.api, meta: lastGoodMeta, items: winItems, pageCount: categoryPageCountOf(d, list, 1) };
            setCategoryItems(winItems);
            setCategoryPageCount(categoryPageCountOf(d, list, 1));
            categoryPageCountRef.current = categoryPageCountOf(d, list, 1);
            setCategoryState("ok");
            if (cls.length > 0) {
              setCmsClasses(cls);
              setCmsClassesApi(cand.api);
              // 赢家新取的表入多源缓存；缓存表胜出不刷新 savedAt 防永不过期
              if (!clsFromCache) persistCmsClasses(cand.api, cls);
              setClassesFetchState("ok");
            }
            // L-C：当前源刷新后 id 变化也要同步选中签，防旧签不在新表被清屏
            if (selectedCategory !== `t:${typeId}`) setSelectedCategory(`t:${typeId}`);
            if (cand.id !== src.id) {
              setActiveDataSourceId(cand.id);
            }
          } catch (e: any) {
            // abort/封顶/单源失败不记健康失败，竞速继续等其余源；
            // 非 abort 失败标记，防全失败被空列表冒充假空态；
            // Low1：封顶 abort 腿记 unknown（赢家 abort/离页取消不记，
            // won/cancelled 时聚合不落定）
            if (!ctrl?.signal.aborted && e?.name !== "AbortError") sawRaceFail = true;
            else if (!won && !cancelled) markUnknown();
          }
        };
        // ---- 父签聚合（P4，D3）：有可见子签的父签聚合子签合并去重；
        // 候选竞速并发 2+递补（上限 4），单候选内子签并发 4，可用页
        // （合并≥20 或全部落定>0）即胜出不等慢子签；聚合页写
        // K_CATEGORY_CACHE（5 分钟新鲜先显，meta 隔离）
        const parentChildren = childrenOf(effectiveClasses as any, selectedCategory.slice(2));
        // M3：无子签候选（平铺表父签仅直挂 1-2 条）不得抢胜有子签
        // 候选的聚合结果——其结果只作回落暂存，不置 won、不 abort
        // 其他候选；全部候选落定仍无聚合胜者才以回落页上屏
        type AggregateWin = {
          cand: VideoSource; cls: any[]; clsFromCache: boolean; parentId: string;
          pageItems: any[]; state: AggregateState; failedChildren: number; attemptT0: number;
        };
        let aggregateFallback: AggregateWin | null = null;
        const applyAggregateWin = (w: AggregateWin) => {
          const { cand, cls, clsFromCache, parentId, pageItems, state, failedChildren, attemptT0 } = w;
          won = true;
          contentWon = true;
          ctrl?.abort();
          // B3-16 虚拟分页页数不封顶：hasMore 时页数=已显页+1，
          // 翻页后继续 +1 直到子签 exhausted（loadMore 同口径）
          const aggShownPage = 1;
          const aggPageCount = aggregateHasMore(state) ? aggShownPage + 1 : aggShownPage;
          writeCategoryCache(`${cand.api}|t:${parentId}`, pageItems, aggPageCount, { adultFilter, hideAdultSource, proxy: proxyMetaValue(networkProxy.general) });
          recordHealthOk(cand.api, Math.max(0, Date.now() - attemptT0));
          aggregateStateRef.current = { key: `${cand.api}|t:${parentId}`, state, shownPage: 1 };
          categoryReqKeyRef.current = `${cand.api}|t:${parentId}|${categoryRetryNonce}|${adultFilter ? 1 : 0}${hideAdultSource ? 1 : 0}|${networkProxy.general}`;
          if (cand.id !== src.id) categoryFallbackApiRef.current = cand.api;
          logFeedback(`操作 分类 父签聚合完成: ${curName} 合并${pageItems.length}条 部分失败${failedChildren}个子签 源=${cand.name}`);
          const aggItems = pageItems.map((v: any) => mapCmsVod(v, cand.name, cand.api, cand.detailUrl || ""));
          categoryLastGoodRef.current = { key: `t:${parentId}`, api: cand.api, meta: lastGoodMeta, items: aggItems, pageCount: aggPageCount };
          setCategoryItems(aggItems);
          setCategoryPageCount(aggPageCount);
          categoryPageCountRef.current = aggPageCount;
          setCategoryState("ok");
          if (cls.length > 0) {
            setCmsClasses(cls);
            setCmsClassesApi(cand.api);
            if (!clsFromCache) persistCmsClasses(cand.api, cls);
            setClassesFetchState("ok");
          }
          if (selectedCategory !== `t:${parentId}`) setSelectedCategory(`t:${parentId}`);
          if (cand.id !== src.id) {
            setActiveDataSourceId(cand.id);
          }
        };
        const attemptAggregate = async (cand: VideoSource): Promise<void> => {
          const attemptT0 = Date.now();
          let refreshed = false;
          for (;;) {
            if (won || cancelled) return;
            // 解析候选本源分类表（当前源用既有表、其余缓存表优先/取表，
            // 同名父签按本源 id，绝不跨源复用）
            let cls: any[] = [];
            let clsFromCache = false;
            let parentId = "";
            if (cand.id === src.id && !refreshed) {
              cls = cmsClasses;
              parentId = selectedCategory.slice(2);
            } else {
              const cachedCls = !refreshed ? freshCachedClasses(cmsClassesCacheRef.current[cand.api]) : [];
              if (cachedCls.length > 0) {
                cls = cachedCls;
                clsFromCache = true;
              } else {
                const remain0 = raceDeadline - Date.now();
                if (remain0 <= 0) { if (!won && !cancelled) markUnknown(); return; }
                try {
                  const ld = await fetchJsonViaProxy(`${cand.api.replace(/\/+$/, "")}/?ac=list`, "", "", Math.min(TIMEOUT_LIST, remain0), ctrl?.signal);
                  cls = sanitizeCmsClasses(ld?.class);
                  if (cls.length > 0) persistCmsClasses(cand.api, cls);
                } catch (e: any) {
                  if (!won && !cancelled) {
                    if (ctrl?.signal.aborted || e?.name === "AbortError") markUnknown();
                    else sawRaceFail = true;
                  }
                  return;
                }
              }
              const visible0 = visibleCmsClasses(cls, adultFilter, hideAdultSource);
              const same = curName ? visible0.find((c: any) => String(c.type_name || "").trim() === curName) : null;
              if (!same) { sawRaceEmpty = true; noSameName.push({ cand, cls, fromCache: clsFromCache }); return; }
              parentId = String(same.type_id);
            }
            const visible = visibleCmsClasses(cls, adultFilter, hideAdultSource);
            const children = childrenOf(visible as any, parentId);
            logFeedback(`操作 分类 父签聚合开始: ${curName} 子签=${children.length}个 源=${cand.name}`);
            const state: AggregateState = {
              api: cand.api, parentId, parentName: curName,
              cursors: children.map((c) => ({ typeId: String(c.type_id), nextPg: 1, exhausted: false, buffer: [] as any[] })),
              shownKeys: new Set<string>(), parentItems: [],
            };
            let failedChildren = 0;
            let settledTasks = 0;
            let decided = false;
            const tasks: Array<{ typeId: string; cursor?: AggregateCursor }> = [
              { typeId: parentId },
              ...state.cursors.map((cursor) => ({ typeId: cursor.typeId, cursor })),
            ];
            await new Promise<void>((resolveAll) => {
              let cursorIdx = 0;
              const uniqueCount = () => {
                const keys = new Set<string>();
                // 空键（无片名无 id）逐条计数不误合并为一条，同
                // takeAggregatePage 空键绕过去重口径
                let keyless = 0;
                const addKey = (v: unknown) => {
                  const k = aggregateDedupeKey(v);
                  if (k) keys.add(k);
                  else keyless += 1;
                };
                state.parentItems.forEach(addKey);
                state.cursors.forEach((c) => c.buffer.forEach(addKey));
                return keys.size + keyless;
              };
              const check = () => {
                if (decided) return;
                // 内层 Promise 补 resolve：胜出/取消/落态后 worker
                // 早退也必须 resolve，聚合竞速不得悬挂占 fetching
                if (won || cancelled || uniqueCount() >= AGGREGATE_PAGE_SIZE || settledTasks >= tasks.length) {
                  decided = true;
                  resolveAll();
                }
              };
              const worker = async () => {
               try {
                while (cursorIdx < tasks.length && !decided && !won && !cancelled) {
                  const task = tasks[cursorIdx++];
                  const remain = raceDeadline - Date.now();
                  if (remain <= 0) {
                    if (task.cursor) failedChildren += 1;
                    settledTasks += 1;
                    check();
                    continue;
                  }
                  try {
                    const d = await fetchCategoryPage(cand, `t:${task.typeId}`, 1, Math.min(TIMEOUT_LIST, remain), ctrl?.signal);
                    if (decided || won || cancelled) return;
                    // M5：子签形状错误记失败子签（游标不推进），
                    // 不冒充 confirmed 空聚合
                    if (isShapeBrokenList(d)) throw new Error("响应形状错误");
                    const list = sanitizeCmsList(d?.list);
                    if (task.cursor) {
                      task.cursor.buffer = list;
                      task.cursor.nextPg = 2;
                      task.cursor.exhausted = categoryPageCountOf(d, list, 1) <= 1;
                    } else {
                      state.parentItems = list;
                    }
                  } catch (e: any) {
                    if (decided || won || cancelled) return;
                    // 子签失败游标不推进（nextPg 保持 1），分页时重试
                    failedChildren += 1;
                    if (task.cursor) { task.cursor.nextPg = 1; task.cursor.exhausted = false; task.cursor.buffer = []; }
                  }
                  settledTasks += 1;
                  check();
                }
               } finally {
                check();
               }
              };
              const n = Math.min(AGGREGATE_CHILD_CONCURRENCY, tasks.length);
              for (let i = 0; i < n; i++) void worker();
              if (tasks.length === 0) resolveAll();
            });
            if (won || cancelled) return;
            const pageItems = takeAggregatePage(state, AGGREGATE_PAGE_SIZE);
            if (pageItems.length > 0) {
              const winData: AggregateWin = {
                cand, cls, clsFromCache, parentId, pageItems, state, failedChildren, attemptT0,
              };
              if (children.length === 0) {
                // M3：无子签不抢胜，暂存回落等有子签候选落定
                if (!aggregateFallback) aggregateFallback = winData;
                logFeedback(`操作 分类 父签无子签候选暂存回落: ${curName} ${pageItems.length}条 源=${cand.name}`);
                return;
              }
              applyAggregateWin(winData);
              return;
            }
            // 合并为空：缓存/当前源表可能失效，刷新分类表重试一次（L-C 同口径）
            const mayRefresh = !refreshed && failedChildren === 0 && (clsFromCache || cand.id === src.id)
              && Date.now() < raceDeadline && !ctrl?.signal.aborted;
            if (mayRefresh) { refreshed = true; continue; }
            if (failedChildren > 0 || Date.now() >= raceDeadline || ctrl?.signal.aborted) {
              if (!won && !cancelled) markUnknown();
            } else {
              sawRaceEmpty = true;
              emptyCount += 1;
            }
            return;
          }
        };
        if (parentChildren.length > 0) {
          // D3：并发 2 候选，一候选落定失败/空才递补下一候选（上限 4）
          let raceCursor = 0;
          const raceWorker = async () => {
            while (raceCursor < candidates.length && !won && !cancelled) {
              const cand = candidates[raceCursor++];
              await attemptAggregate(cand);
            }
          };
          await Promise.all(Array.from({ length: Math.min(AGGREGATE_RACE_CONCURRENCY, candidates.length) }, () => raceWorker()));
          // M3：有子签候选全落定无胜者，才以无子签回落页上屏
          if (!won && !cancelled && aggregateFallback) applyAggregateWin(aggregateFallback);
        } else {
          await Promise.all(candidates.map((cand) => attempt(cand)));
        }
        // 竞速无胜出且有源无同名签：回落该源「全部」并换其分类表（方案A③）
        if (!won && !cancelled) {
          for (const { cand, cls, fromCache } of noSameName) {
            const remain = raceDeadline - Date.now();
            // H1：回落「全部」因封顶未查成也是失败，不得落假空态
            if (remain <= 0) { sawRaceFail = true; break; }
            const fallbackT0 = Date.now();
            let fallbackQueueWaitMs = 0;
            try {
              const d = await fetchCategoryPage(cand, "全部", 1, Math.min(TIMEOUT_LIST, remain), ctrl?.signal, (ms) => { fallbackQueueWaitMs = ms; });
              const fallbackResolvedAt = Date.now();
              if (cancelled) break;
              const list = sanitizeCmsList(d?.list);
              if (list.length === 0) {
                // M5：形状错误记失败，不 confirmed 空不清缓存
                if (isShapeBrokenList(d)) { sawRaceFail = true; continue; }
                // Low1：回落「全部」空封顶后/abort 落定记 unknown，
                // 不以无同名计数冒充 confirmed 空
                if (fallbackResolvedAt >= raceDeadline || ctrl?.signal.aborted) markUnknown();
                continue;
              }
              won = true;
              contentWon = true;
              recordHealthOk(cand.api, Math.max(0, Date.now() - fallbackT0 - fallbackQueueWaitMs));
              writeCategoryCache(`${cand.api}|全部`, list, categoryPageCountOf(d, list, 1), { adultFilter, hideAdultSource, proxy: proxyMetaValue(networkProxy.general) });
              categoryReqKeyRef.current = `${cand.api}|全部|${categoryRetryNonce}|${adultFilter ? 1 : 0}${hideAdultSource ? 1 : 0}|${networkProxy.general}`;
              categoryFallbackApiRef.current = cand.api;
              const fbItems = list.map((v: any) => mapCmsVod(v, cand.name, cand.api, cand.detailUrl || ""));
              categoryLastGoodRef.current = { key: "全部", api: cand.api, meta: lastGoodMeta, items: fbItems, pageCount: categoryPageCountOf(d, list, 1) };
              setCategoryItems(fbItems);
              setCategoryPageCount(categoryPageCountOf(d, list, 1));
              categoryPageCountRef.current = categoryPageCountOf(d, list, 1);
              setCategoryState("ok");
              if (cls.length > 0) {
                setCmsClasses(cls);
                setCmsClassesApi(cand.api);
                if (!fromCache) persistCmsClasses(cand.api, cls);
                setClassesFetchState("ok");
              }
              setActiveDataSourceId(cand.id);
              setSelectedCategory("全部");
              break;
            } catch (e: any) {
              // H1：回落「全部」失败记 sawRaceFail 落失败态+无代理提示，
              // 不吞成空态；继续试下一无同名源
              if (!cancelled) sawRaceFail = true;
            }
          }
        }
        clearTimeout(timer);
        if (!won && !cancelled) {
          // 假空态防护：有任一源失败/超时/unknown 即失败；竞速池
          // 全部 confirmed 空/无同名才 confirmed 空（清缓存/旧内容），
          // 失败保留 last-good（含过期缓存）不整页失败
          const confirmedEmpty = sawRaceEmpty && !sawRaceFail && unknownCount === 0 && noSameName.length + emptyCount >= candidates.length;
          if (confirmedEmpty) {
            setCategoryItems([]);
            evictCategoryCache(cacheKey);
            if (categoryLastGoodRef.current?.key === selectedCategory) categoryLastGoodRef.current = null;
            setCategoryState("ok");
          } else if (hasRetained) {
            setCategoryItems(retainedItems);
            setCategoryState("ok");
          } else {
            setCategoryItems([]);
            setCategoryState("fail");
            maybeCategoryNoProxyToast(reqKey, false);
          }
        }
        return;
      }
      // 「全部」并行竞速（CR-20261219 v2）：当前源+健康序共 4 源（熔断过滤），
      // 最快非空胜、空不胜、输家 abort 迟到不覆盖；赢家切 active+异步补分类表
      // +reqKey 预置+缓存，胜出记真实耗时；总封顶 categoryDeadlineMs 不变。
      // 假空态：竞速池全部确切返回空才 ok，任一失败/超时/未查完即 fail。
      const allRacePool = categoryPool(src).filter((x) => x.id === src.id || !isCircuitOpen(sourceHealthRef.current.get(x.api)));
      const allCandidates = pickRaceCandidates(allRacePool);
      let allWon = false;
      let allSawEmpty = false;
      let allSawFail = false;
      let allEmptyCount = 0;
      // 第4轮 Low1：「全部」竞速空分级与具体签同构——封顶前落定且未
      // abort 才 confirmed empty，封顶后/abort 落定记 unknown 落失败态
      let allUnknownCount = 0;
      const markAllUnknown = () => { allUnknownCount += 1; allSawFail = true; };
      const allAttempt = async (cand: VideoSource): Promise<void> => {
        const attemptT0 = Date.now();
        let queueWaitMs = 0;
        try {
          const remain = deadline - Date.now();
          if (remain <= 0) { if (!allWon && !cancelled) markAllUnknown(); return; }
          const d = await fetchCategoryPage(cand, "全部", 1, Math.min(TIMEOUT_LIST, remain), raceCtrl?.signal, (ms) => { queueWaitMs = ms; });
          const resolvedAt = Date.now();
          if (allWon || cancelled) return;
          const list = sanitizeCmsList(d?.list);
          if (list.length === 0) {
            // M5：形状错误记失败，不 confirmed 空不清缓存
            if (isShapeBrokenList(d)) { allSawFail = true; return; }
            if (resolvedAt < deadline && !raceCtrl?.signal.aborted) { allSawEmpty = true; allEmptyCount += 1; }
            else markAllUnknown();
            return;
          }
          allWon = true;
          contentWon = true;
          raceCtrl?.abort();
          writeCategoryCache(`${cand.api}|全部`, list, categoryPageCountOf(d, list, 1), { adultFilter, hideAdultSource, proxy: proxyMetaValue(networkProxy.general) });
          recordHealthOk(cand.api, Math.max(0, Date.now() - attemptT0 - queueWaitMs));
          const winReqKey = `${cand.api}|全部|${categoryRetryNonce}|${adultFilter ? 1 : 0}${hideAdultSource ? 1 : 0}|${networkProxy.general}`;
          categoryReqKeyRef.current = winReqKey;
          if (cand.id !== src.id) categoryFallbackApiRef.current = cand.api;
          const allItems = list.map((v: any) => mapCmsVod(v, cand.name, cand.api, cand.detailUrl || ""));
          categoryLastGoodRef.current = { key: "全部", api: cand.api, meta: lastGoodMeta, items: allItems, pageCount: categoryPageCountOf(d, list, 1) };
          setCategoryItems(allItems);
          setCategoryPageCount(categoryPageCountOf(d, list, 1));
          categoryPageCountRef.current = categoryPageCountOf(d, list, 1);
          setCategoryState("ok");
          if (cand.id !== src.id) {
            setActiveDataSourceId(cand.id);
            // M1：换源后旧 type_id 不跨源复用——先回「全部」防中间态按旧签
            // 查新源，补到新表后按同名重映射选中签，无同名保持「全部」
            const selAtWin = selectedCategoryRef.current;
            if (selAtWin !== "全部") setSelectedCategory("全部");
            // 异步补赢家分类表：占补取 attempt 键防分类表 effect 重复发请求；
            // 独立后台请求不随竞速 abort。第4轮 Low2：补表捕获本轮代次
            // raceGen，副作用仅当代次当前 + 仍在分类页 + reqKey 仍为
            // winReqKey（与逻辑）时执行；离页/新一轮后迟到过期只缓存
            // 落盘，不设 ownerOnly/不切 active/无 Toast/不重映射。
            // L2：整轮补表受 categoryDeadlineMs（默认 8 秒）deadline signal 封顶；
            // M2：赢家补表失败/空表自动串行换源取表，不依赖 effect 重跑。
            const classesAttemptKey = `${cand.api}|${categoryRetryNonce}`;
            classesAttemptRef.current = classesAttemptKey;
            classesAttemptGenRef.current = raceGen;
            setClassesFetchState("loading");
            const isCurrentSession = () =>
              categorySessionGenRef.current === raceGen
              && tabRef.current === "category"
              && categoryReqKeyRef.current === winReqKey;
            // 终审 Low-2 + 第4轮 Low2：补表过期早退须清自己占的 attempt
            // 键与 loading 态，防键残留挡同轮补取、loading 永挂；键归属
            // 已被新一轮/补取接管（gen 不符）则不动对方状态
            const abandonClassesAttempt = () => {
              if (classesAttemptRef.current !== classesAttemptKey) return;
              if (classesAttemptGenRef.current !== raceGen) return;
              classesAttemptRef.current = "";
              classesAttemptGenRef.current = -1;
              setClassesFetchState((s) => (s === "loading" ? "idle" : s));
            };
            const applyClasses = (owner: VideoSource, cls: any[]) => {
              // 过期补表只缓存落盘；当前会话才执行其余副作用
              persistCmsClasses(owner.api, cls);
              if (!isCurrentSession()) return;
              setCmsClasses(cls);
              setCmsClassesApi(owner.api);
              setClassesFetchState("ok");
              const remapApplicable = selectedCategoryRef.current === "全部" || selectedCategoryRef.current === selAtWin;
              if (remapApplicable) remapSelectedCategory(cls, selAtWin);
              if (owner.id === cand.id) return;
              // M-A：串行换源取到表后 owner 成为数据源，赢家旧内容作废：
              // 清请求键让分类 effect 以 owner 重映射后选中签重取第1页
              // （单源，见 categoryOwnerOnlyApiRef），内容/分页/表同源
              categoryFallbackApiRef.current = owner.api;
              categoryOwnerOnlyApiRef.current = owner.api;
              categoryReqKeyRef.current = "";
              setActiveDataSourceId(owner.id);
            };
            void (async () => {
              const classesCtrl = typeof AbortController !== "undefined" ? new AbortController() : null;
              let classesLanded = false;
              // 补表独立落态：到点 abort+落失败/清占键，忽略 abort
              // 的迟到表以 classesLanded 丢弃不回写
              const classesTimer = setTimeout(() => {
                if (classesLanded) return;
                classesLanded = true;
                classesCtrl?.abort();
                if (isCurrentSession()) {
                  if (classesAttemptRef.current === classesAttemptKey && classesAttemptGenRef.current === raceGen) {
                    classesAttemptRef.current = "";
                    classesAttemptGenRef.current = -1;
                  }
                  setClassesFetchState("fail");
                } else abandonClassesAttempt();
              }, categoryDeadlineMs);
              const classesDeadline = Date.now() + categoryDeadlineMs;
              try {
                // 终审 Low-1：补表串行纯健康序，慢默认不得凭默认优先插队
                const serialPool = [cand, ...sortByHealth(categoryPool(cand).filter((x) => x.id !== cand.id), false)];
                for (const owner of serialPool) {
                  // Low2：已过期不再串行新发补表请求；在途请求落定后
                  // applyClasses 只落盘（见下，不提前 abandon 丢表）
                  if (!isCurrentSession()) { abandonClassesAttempt(); return; }
                  const remain = classesDeadline - Date.now();
                  if (remain <= 0) break;
                  try {
                    // 补表走新鲜 ac=list 验证源存活（缓存表跳表只用于具体签
                    // 候选竞速）；赢家新表入多源缓存
                    const ld = await fetchJsonViaProxy(`${owner.api.replace(/\/+$/, "")}/?ac=list`, "", "", Math.min(TIMEOUT_LIST, remain), classesCtrl?.signal, "background");
                    if (classesLanded) return;
                    const cls = sanitizeCmsClasses(ld?.class);
                    if (cls.length === 0) {
                      if (!isCurrentSession()) { abandonClassesAttempt(); return; }
                      continue;
                    }
                    // 当前会话：全副作用（同会话 M-A ownerOnly 保留）；
                    // 过期：applyClasses 内只 persistCmsClasses 落盘
                    classesLanded = true;
                    const wasCurrent = isCurrentSession();
                    applyClasses(owner, cls);
                    // L-G：补表成功后清除自己占的 attempt 键，不留占位
                    // 挡后续同轮补取；过期且键仍归自己时连 loading 一并清
                    if (classesAttemptRef.current === classesAttemptKey && classesAttemptGenRef.current === raceGen) {
                      classesAttemptRef.current = "";
                      classesAttemptGenRef.current = -1;
                      if (!wasCurrent) setClassesFetchState((s) => (s === "loading" ? "idle" : s));
                    }
                    return;
                  } catch {
                    if (!isCurrentSession()) { abandonClassesAttempt(); return; }
                    // 本源补表失败：串行下一源（deadline 内）
                  }
                }
                if (classesLanded) return;
                classesLanded = true;
                if (isCurrentSession()) {
                  if (classesAttemptRef.current === classesAttemptKey && classesAttemptGenRef.current === raceGen) {
                    classesAttemptRef.current = "";
                    classesAttemptGenRef.current = -1;
                  }
                  setClassesFetchState("fail");
                } else abandonClassesAttempt();
              } finally {
                clearTimeout(classesTimer);
              }
            })();
          }
        } catch (e: any) {
          // Low1：封顶 abort 腿记 unknown（赢家 abort/离页取消不记）
          if (!raceCtrl?.signal.aborted && e?.name !== "AbortError") allSawFail = true;
          else if (!allWon && !cancelled) markAllUnknown();
        }
      };
      await Promise.all(allCandidates.map((cand) => allAttempt(cand)));
      clearTimeout(deadlineTimer);
      if (!allWon && !cancelled) {
        const confirmedEmpty = allSawEmpty && !allSawFail && allUnknownCount === 0 && allEmptyCount >= allCandidates.length;
        if (confirmedEmpty) {
          setCategoryItems([]);
          evictCategoryCache(cacheKey);
          if (categoryLastGoodRef.current?.key === selectedCategory) categoryLastGoodRef.current = null;
          setCategoryState("ok");
        } else if (hasRetained) {
          setCategoryItems(retainedItems);
          setCategoryState("ok");
        } else {
          setCategoryItems([]);
          setCategoryState("fail");
          maybeCategoryNoProxyToast(reqKey, false);
        }
      }
    })().finally(() => {
      settledReq = true;
      clearTimeout(deadlineTimer);
      // 代次守卫：迟到 finally 不清新一轮首屏 fetching 门控
      if (!cancelled && categorySessionGenRef.current === raceGen) {
        categoryFetchingRef.current = false;
        setCategoryFetching(false);
      }
    });
    return () => {
      cancelled = true;
      clearTimeout(deadlineTimer);
      raceCtrl?.abort();
      // 未落定就被 deps 变化取消：清键允许下一轮重发，避免守卫误杀首发
      if (!settledReq && categoryReqKeyRef.current === reqKey) categoryReqKeyRef.current = "";
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- isFreshCategoryCache 是普通函数每渲染新引用、tf 与 maybeCategoryNoProxyToast 随语言换引用，补入会每渲染/切语言重跑分类竞速并取消在途请求；触发键（tab/选中签/源池/过滤/分类表/重试/代理）已全在依赖，稳定 helper 已补入，Toast 文案取触发时刻语言快照
  }, [tab, selectedCategory, videoSources, adultFilter, hideAdultSource, cmsClasses, cmsClassesApi, categoryRetryNonce, activeDataSourceId, classesFetchState, networkProxy.general, categoryPool, categorySource, fetchCategoryPage, persistCmsClasses, recordHealthOk, remapSelectedCategory, showToast, sortByHealth, writeCategoryCache, evictCategoryCache]);
  // 分类分页加载：取下一页追加（按 id 去重，避免源站翻页重复）
  const loadMoreCategory = useCallback((trigger = "触底") => {
    const src = categorySource();
    // ref 门控：首屏未完成（fetching ref）禁分页，切签同步重置后
    // 旧页码/旧代次不得串发；不靠 state 闭包时序
    if (categoryPagingMoreRef.current) {
      // Low1 分页在途重复触发落日志、不重复发下一页请求
      logFeedback(`操作 分类 加载更多 busy重复点击: 分页在途加载中不重复请求（${trigger}）`);
      return;
    }
    if (!src || categoryFetchingRef.current
      || categoryPageRef.current >= categoryPageCountRef.current) return;
    const selected = selectedCategoryRef.current;
    const nextPage = categoryPageRef.current + 1;
    const gen = categoryGenRef.current;
    // 二轮 M2 分页前对齐校验：聚合游标展示页码与当前页不对齐
    // （缓存重进回首屏、游标已推进）压 pageCount=当前页禁分页，
    // 不跳条不重复；新聚合胜出重置后恢复
    const aggEntry = aggregateStateRef.current;
    if (aggEntry && aggEntry.key === `${src.api}|${selected}` && aggEntry.shownPage !== categoryPageRef.current) {
      setCategoryPageCount(categoryPageRef.current);
      categoryPageCountRef.current = categoryPageRef.current;
      return;
    }
    logFeedback(`操作 分类 ${trigger}分页加载更多触发: 第${nextPage}页`);
    const baseKey = categoryReqKeyRef.current;
    categoryPagingMoreRef.current = true;
    const moreToken = ++categoryPagingMoreSeqRef.current;
    categoryPagingMoreGenRef.current = moreToken;
    setCategoryLoadingMore(true);
    // 分页独立落态 8 秒：到点 abort+清 loading+提示，不依赖 fetch
    // 响应 abort；迟到追加以 landed/代次丢弃
    const moreCtrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    let moreLanded = false;
    const moreDeadlineTimer = setTimeout(() => {
      if (moreLanded) return;
      moreLanded = true;
      moreCtrl?.abort();
      if (categoryPagingMoreGenRef.current === moreToken) {
        categoryPagingMoreRef.current = false;
        setCategoryLoadingMore(false);
      }
      // Low5：离页/切签/换源后分页落态不误报 Toast（代次+请求键
      // +仍在分类页三者全符才提示）
      if (categoryGenRef.current === gen && categoryReqKeyRef.current === baseKey && tabRef.current === "category") {
        logFeedback(`操作 分类 分页加载失败: 第${nextPage}页`);
        showToast(t("loadFailedRetryLater"));
      }
    }, categoryDeadlineMs);
    const isStaleMore = () => moreLanded || categoryGenRef.current !== gen || categoryReqKeyRef.current !== baseKey;
    // 父签聚合虚拟分页（P4）：先取各子签 buffer 轮转补页，buffer 全空
    // 才并发取未耗尽子签下一页（失败子签游标不推进，下次分页重试）；
    // 无重复无跳条，全部耗尽停。键不符（切签/换源）走普通分页。
    const agg = aggregateStateRef.current;
    if (agg && agg.key === `${src.api}|${selected}`) {
      void (async () => {
        try {
          const state = agg.state;
          const buffered = state.parentItems.length + state.cursors.reduce((n, c) => n + c.buffer.length, 0);
          if (buffered === 0) {
            const deadlineAt = Date.now() + categoryDeadlineMs;
            const pending = state.cursors.filter((c) => !c.exhausted);
            let idx = 0;
            const worker = async () => {
              while (idx < pending.length) {
                const cursor = pending[idx++];
                const remain = deadlineAt - Date.now();
                if (remain <= 0) return;
                try {
                  const d = await fetchCategoryPage(src, `t:${cursor.typeId}`, cursor.nextPg, Math.min(TIMEOUT_LIST, remain), moreCtrl?.signal);
                  if (isStaleMore()) return;
                  // M5：分页形状错误记失败，游标不推进不串页
                  if (isShapeBrokenList(d)) throw new Error("响应形状错误");
                  const list = sanitizeCmsList(d?.list);
                  cursor.buffer.push(...list);
                  cursor.exhausted = categoryPageCountOf(d, list, cursor.nextPg) <= cursor.nextPg;
                  cursor.nextPg += 1;
                } catch {
                  // 失败游标不推进，保留下次分页重试
                }
              }
            };
            await Promise.all(Array.from({ length: Math.min(AGGREGATE_CHILD_CONCURRENCY, pending.length) }, () => worker()));
          }
          if (isStaleMore()) return;
          const taken = takeAggregatePage(state, AGGREGATE_PAGE_SIZE);
          if (taken.length === 0) {
            if (!aggregateHasMore(state)) { setCategoryPageCount(nextPage - 1); categoryPageCountRef.current = nextPage - 1; }
            else if (tabRef.current === "category") { logFeedback(`操作 分类 分页加载失败: 第${nextPage}页`); showToast(t("loadFailedRetryLater")); }
            return;
          }
          const mapped = taken.map((v: any) => mapCmsVod(v, src.name, src.api, src.detailUrl || ""));
          agg.shownPage = nextPage;
          setCategoryItems((prev) => [...prev, ...mapped]);
          logFeedback(`操作 分类 父签聚合分页完成: 第${nextPage}页 ${taken.length}条`);
          setCategoryPage(nextPage);
          categoryPageRef.current = nextPage;
          setCategoryPageCount(aggregateHasMore(state) ? nextPage + 1 : nextPage);
          categoryPageCountRef.current = aggregateHasMore(state) ? nextPage + 1 : nextPage;
        } finally {
          clearTimeout(moreDeadlineTimer);
          if (categoryPagingMoreGenRef.current === moreToken) {
            categoryPagingMoreRef.current = false;
            setCategoryLoadingMore(false);
          }
        }
      })();
      return;
    }
    fetchCategoryPage(src, selected, nextPage, Math.min(TIMEOUT_LIST, categoryDeadlineMs), moreCtrl?.signal)
      .then((d) => {
        if (isStaleMore()) return;
        // M5：分页形状错误记失败不推进页码（不冒充空页收尾）
        if (isShapeBrokenList(d)) {
          if (tabRef.current === "category") { logFeedback(`操作 分类 分页加载失败: 第${nextPage}页`); showToast(t("loadFailedRetryLater")); }
          return;
        }
        const list = sanitizeCmsList(d?.list);
        const mapped = list.map((v: any) => mapCmsVod(v, src.name, src.api, src.detailUrl || ""));
        setCategoryItems((prev) => {
          const seen = new Set(prev.map((i) => i.id));
          return [...prev, ...mapped.filter((i: any) => !seen.has(i.id))];
        });
        logFeedback(`操作 分类 分页加载完成: 第${nextPage}页 ${list.length}条`);
        setCategoryPage(nextPage);
        categoryPageRef.current = nextPage;
        setCategoryPageCount(categoryPageCountOf(d, list, nextPage));
        categoryPageCountRef.current = categoryPageCountOf(d, list, nextPage);
      })
      .catch(() => {
        // 已切签/换源/离页/独立落态的迟到失败不弹提示（Low5）
        if (!isStaleMore() && tabRef.current === "category") { logFeedback(`操作 分类 分页加载失败: 第${nextPage}页`); showToast(t("loadFailedRetryLater")); }
      })
      .finally(() => {
        clearTimeout(moreDeadlineTimer);
        if (categoryPagingMoreGenRef.current === moreToken) {
          categoryPagingMoreRef.current = false;
          setCategoryLoadingMore(false);
        }
      });
  }, [categorySource, fetchCategoryPage, showToast, t]);

  // ---- 搜索（批次 2） ----
  const [showSearch, setShowSearch] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [continuePage, setContinuePage] = useState(0);
  const [sourceSearchResults, setSourceSearchResults] = useState<VideoItem[]>([]);
  const [, setSearchSourceCount] = useState(0);
  const [searchAllFailed, setSearchAllFailed] = useState(false);
  const [searchPartial, setSearchPartial] = useState(false);
  const searchUncheckedRef = useRef<VideoSource[]>([]);
  const searchContinueRef = useRef(false);
  const [searchRetryNonce, setSearchRetryNonce] = useState(0);
  // 提交去重轮次登记（方案 A）：key=规范化关键词+源池指纹，nonce 未变
  // 且 state 为 loading/done-ok（或 partial 且已有结果）时重复触发
  // （历史点按/提交/依赖引用变化）不重开一轮；继续查找/重新搜索
  // bump nonce、源池指纹变化、换词才开新轮；全失败提交 bump nonce 重试。
  const lastSearchRoundRef = useRef<{
    key: string;
    nonce: number;
    seq: number;
    state: "loading" | "done-ok" | "done-failed" | "partial";
    hasResults: boolean;
    progress: { done: number; total: number; skippedCircuit: number };
    cancel?: () => void;
  } | null>(null);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 卸载时取消在途轮次（effect 本身不设 cleanup：依赖变化先经去重
  // 守卫判定，守卫命中不得 abort 在途轮次，见搜索 effect）
  useEffect(() => () => {
    lastSearchRoundRef.current?.cancel?.();
    searchCtrlRef.current?.abort();
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
  }, []);
  const [searchLoading, setSearchLoading] = useState(false);
  // total=本轮实际查的源数（区头已查 N/M 口径不变）；skippedCircuit
  // 单独计熔断跳过数，只供空态先出分母（审查整改，见 searchEarlyEmpty）
  const [searchProgress, setSearchProgress] = useState({ done: 0, total: 0, skippedCircuit: 0 });
  // 本轮已有源成功应答（空/无关亦算）：空态先出守卫，已查全是
  // 失败时不得先出「没有找到」再翻失败态（批次②，2026-12-29）
  const [searchCheckedOk, setSearchCheckedOk] = useState(false);
  const searchSeqRef = useRef(0);
  const [searchHistory, setSearchHistory] = useState<{ keyword: string; searchedAt: number }[]>([]);
  // ↖ 填充箭头只把词填入搜索框、不触发搜索（YouTube 式）；提交/改字后解除
  const [filledQuery, setFilledQuery] = useState<string | null>(null);

  // 搜索历史（第二批）：无结果不记、同词归一合并、封顶 20；
  // 只在搜索落定有结果时记（提交/失焦不记，乱码词不污染）
  const recordSearch = useCallback((q: string, hasResult = false) => {
    if (!ready || !hasResult) return;
    markPersistExplicit(K_SEARCH_HISTORY);
    setSearchHistory((prev) => {
      const next = nextSearchHistory(prev, q, { hasResult, now: Math.floor(Date.now() / 1000) });
      if (next !== prev) guardedSafeSet(K_SEARCH_HISTORY, JSON.stringify(next));
      return next;
    });
  }, [ready, markPersistExplicit, guardedSafeSet]);
  // 同词提交语义（方案 A D3，Lu 确认；整改轮1 L1 补全空）：有结果
  // 不重查（去重守卫挡住），全失败/全空（done-ok 无结果）/部分态无
  // 结果提交=重试——filledQuery 已为 null 时 effect 不会因提交重跑，
  // 须显式 bump nonce 开新轮（nonce 变化绕过去重守卫）。
  const maybeRetryFailedSearch = useCallback((keyword: string) => {
    const q = keyword.trim();
    const round = lastSearchRoundRef.current;
    if (!q || !round) return;
    if (round.state !== "done-failed" && !((round.state === "partial" || round.state === "done-ok") && !round.hasResults)) return;
    const poolKey = videoSources
      .filter((s) => s.enabled && !((adultFilter || hideAdultSource) && s.isAdult))
      .map((x) => x.api).sort().join("|");
    if (round.key !== `${q.toLowerCase()}|${poolKey}`) return;
    setSearchRetryNonce((n) => n + 1);
  }, [videoSources, adultFilter, hideAdultSource]);
  const deleteSearchHistoryItem = useCallback((keyword: string) => {
    logFeedback(`操作 搜索 历史删除: ${keyword}`);
    markPersistExplicit(K_SEARCH_HISTORY);
    const idx = searchHistory.findIndex((x) => x.keyword === keyword);
    const removed = searchHistory[idx];
    setSearchHistory((prev) => {
      const next = prev.filter((x) => x.keyword !== keyword);
      guardedSafeSet(K_SEARCH_HISTORY, JSON.stringify(next));
      return next;
    });
    if (removed) showToast(t("historyDeleted"), "info", { label: t("undoAction"), onPress: () => { logFeedback(`操作 搜索 撤销删除历史 undo: ${keyword}`); setSearchHistory((prev) => { const next = restoreAt(prev, removed, idx, (x) => x.keyword.trim().toLowerCase()); guardedSafeSet(K_SEARCH_HISTORY, JSON.stringify(next)); return next; }); } });
  }, [searchHistory, showToast, t, markPersistExplicit, guardedSafeSet]);
  const clearSearchHistory = useCallback(() => {
    logFeedback(`操作 搜索 清除历史清空历史: ${searchHistory.length}条`);
    markPersistExplicit(K_SEARCH_HISTORY);
    const backup = searchHistory;
    setSearchHistory([]);
    guardedSafeSet(K_SEARCH_HISTORY, "[]");
    if (backup.length > 0) showToast(t("searchHistCleared"), "info", { label: t("undoAction"), onPress: () => { logFeedback("操作 搜索 撤销清除历史 undo"); setSearchHistory((prev) => { const seen = new Set(prev.map((x) => x.keyword.trim().toLowerCase())); const next = [...backup.filter((x) => !seen.has(x.keyword.trim().toLowerCase())), ...prev].slice(0, 20); guardedSafeSet(K_SEARCH_HISTORY, JSON.stringify(next)); return next; }); } });
  }, [searchHistory, showToast, t, markPersistExplicit, guardedSafeSet]);

  const openSearch = useCallback(() => {
    logFeedback("操作 搜索 入口打开点击进入");
    invalidateDoubanMatch();
    invalidateSourceSwitch();
    setSearchAutoFocus(true);
    setShowSearch(true);
    setSearchFocused(true);
  }, [invalidateDoubanMatch, invalidateSourceSwitch]);
  // 切 tab 作废进行中的豆瓣匹配，迟到结果不抢页面
  const switchTab = useCallback(
    (id: TabId) => {
      invalidateDoubanMatch();
      invalidateSourceSwitch();
      setShowSearch(false);
      setTab(id);
      // 操作生产者：切 tab 记诊断日志（开关关时自动不记）
      logFeedback(`操作 tab切换页面: ${id === "home" ? "首页" : id === "category" ? "分类" : id === "watchlist" ? "追剧" : "我的"} ${id}`);
    },
    [invalidateDoubanMatch, invalidateSourceSwitch],
  );
  const closeSearch = useCallback(() => {
    logFeedback("操作 搜索 关闭返回退出");
    dismissKeyboardProgrammatic();
    setShowSearch(false);
    setSearchQuery("");
    setFilledQuery(null);
  }, [dismissKeyboardProgrammatic]);

  // 安卓返回键分层关闭：播放器 → 详情 → 搜索层 → 设置子页（对齐参考版顺序；抽屉/锁屏由各自守卫先行拦截）
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (phase === "unknown") return true; // §A3 未知期返回不退出
      if (backGuardOpen()) return false; // 抽屉/锁屏先关，不依赖注册顺序
      // 骨架存在时先关骨架（优先于详情；播放器在骨架下时也先回播放器）
      if (playerSkeleton) {
        closeSkeleton();
        return true;
      }
      // 横屏播放器先退横屏（守卫让行，不依赖注册顺序：换源/骨架关闭后
      // 本处理重注册也不抢先关播放器）；骨架在上时已先关骨架回播放器
      if (landscapeBackGuardOpen()) return false;
      if (activePlayerItem) {
        closePlayer();
        return true;
      }
      if (activeDetailItem) {
        invalidateSourceSwitch();
        setActiveDetailItem(null);
        return true;
      }
      if (showSearch) {
        closeSearch();
        return true;
      }
      if (profilePage) {
        setProfilePage(null);
        return true;
      }
      if (tab !== "home") {
        switchTab("home");
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [activePlayerItem, activeDetailItem, profilePage, showSearch, closePlayer, closeSearch, tab, switchTab, playerSkeleton, closeSkeleton, phase, invalidateSourceSwitch]);

  // 搜索键盘（2026-12-23 主线②）：keyboardDidHide 不绑关搜索页——
  // 收键盘按钮与 IME 返回键发同一事件、无法区分，旧绑定使收键盘=
  // 退搜索丢结果。Android 标准：收键盘留在页面，硬件返回走既有
  // BackHandler 分层关搜索。（Low1：原只写不读的键盘可见态
  // searchKeyboardVisibleRef 及监听已删。）

  // 搜索结果合并发布：相关性过滤（部分源忽略 wd 返回最新列表，无关条目不得上屏；
  // 相关=规范化片名/演员/导演与查询词双向包含，长查询时字段被包含亦可、字段长度须≥2）
  // + 按片名+年份去重、
  // 源计数、相关性排序（精确 > 前缀 > 其余）。
  // 正常搜索渐进发布与豆瓣回落复用已查结果共用同一口径
  const publishSearchSettled = useCallback((settled: PromiseSettledResult<any[]>[], q: string, seq: number) => {
    if (seq !== searchSeqRef.current) return;
    const qKey = normalizeTitle(q);
    // 多词查询（如「演员 片名」）逐词匹配；纯标点/纯季数查询规范化为空，不得放行全部
    const tokens = q.split(/[\s,，、/|]+/).map((x) => normalizeTitle(x)).filter(Boolean);
    const fieldsOf = (it: any) => [
      normalizeTitle(it.title || ""),
      ...(Array.isArray(it.alias) ? it.alias.map((a: any) => normalizeTitle(String(a || ""))) : []),
      ...(Array.isArray(it.castAll) ? it.castAll : Array.isArray(it.cast) ? it.cast : []).map((a: any) => normalizeTitle(String(a || ""))),
      normalizeTitle(it.director || ""),
    ].filter(Boolean);
    // 长查询双向包含：查询比字段长（带年份/后缀，如「我的有罪之人2026」）时
    // 字段被查询包含也算相关；字段长度须≥2，单字片名不得被任意长查询误放行
    const fieldMatch = (f: string, key: string) => f.includes(key) || (f.length >= 2 && key.includes(f));
    const isRelevant = (it: any) => {
      if (!qKey || tokens.length === 0) return false;
      const fields = fieldsOf(it);
      if (fields.some((f) => fieldMatch(f, qKey))) return true;
      return tokens.every((tk) => fields.some((f) => fieldMatch(f, tk)));
    };
    const seenIds = new Set<string>();
    const merged: any[] = [];
    // 按不同源计数（审查 M1）：同源多条同片名+年份重复只算 1 源；
    // 源身份以 cmsSourceApi 为准（缺失回落源名），contributing 同口径
    const sourceKeyOf = (it: any) => String(it?.cmsSourceApi || it?.cmsSourceName || "");
    const contributingKeys = new Set<string>();
    const repSrcKeys = new Map<any, Set<string>>();
    // 跨源补字段（2026-12-23 主线③）：同片名+年份兼容（任一为空或
    // 相等；年份不一致不合并）多源命中合并为一张卡，代表条目播放
    // 身份（id/cmsId/cmsSourceApi）保持首个命中源，展示字段
    // poster/year/rating/currentUpdate 取首个非空，后到源只补空缺
    // 不整条替换——先到有海报不被后到无海报源冲成占位图。
    // 年份 "0" 是源站缺年份占位（vod_year=0），按空处理
    const yearOf = (x: any) => {
      const y = String(x?.year || "").trim();
      return y === "0" ? "" : y;
    };
    const fillDisplayFields = (rep: any, it: any) => {
      for (const k of ["poster", "rating", "currentUpdate"]) {
        if (!String(rep[k] || "").trim() && String(it[k] || "").trim()) rep[k] = it[k];
      }
      if (!yearOf(rep) && yearOf(it)) rep.year = yearOf(it);
    };
    settled.forEach((r, settledIdx) => {
      if (r.status !== "fulfilled" || r.value.length === 0) return;
      const relevant = r.value.filter(isRelevant);
      if (relevant.length === 0) return;
      relevant.forEach((raw: any) => {
        const it = { ...raw };
        const t2 = normalizeTitle(it.title || "");
        const y = yearOf(it);
        if (!t2) return;
        const srcKey = sourceKeyOf(it) || `settled-${settledIdx}`;
        contributingKeys.add(srcKey);
        const rep = merged.find((m: any) => {
          if (normalizeTitle(m.title || "") !== t2) return false;
          const my = yearOf(m);
          return !my || !y || my === y;
        });
        if (rep) {
          const keys = repSrcKeys.get(rep) || new Set<string>();
          keys.add(srcKey);
          repSrcKeys.set(rep, keys);
          void keys;
          fillDisplayFields(rep, it);
          return;
        }
        repSrcKeys.set(it, new Set([srcKey]));
        if (seenIds.has(it.id)) it.id = `${it.id}@${it.cmsSourceName || ""}`;
        seenIds.add(it.id);
        merged.push(it);
      });
    });
    const contributing = contributingKeys.size;
    const relTier = (it: any) => {
      const x = normalizeTitle(it.title || "");
      if (x === qKey) return 0;
      if (x.startsWith(qKey)) return 1;
      if (x.includes(qKey)) return 2;
      if (x.length >= 2 && qKey.includes(x)) return 2;
      return 3;
    };
    merged.sort((a: any, b: any) => relTier(a) - relTier(b));
    // 区头计数单调（2026-12-23 主线③）：同轮取已上屏计数与本轮
    // contributing 的最大值，不回退、不在「N 个源」与源名之间跳变
    const shown = searchCountShownRef.current;
    const displayCount = Math.max(contributing, shown.seq === seq ? shown.count : 0);
    // B3-17 搜索结果过滤垃圾条目+标题年份去重
    setSourceSearchResults(cleanDisplayItems(merged));
    setSearchSourceCount(displayCount);
    searchCountShownRef.current = { seq, count: displayCount };
  }, []);

  // 源站搜索（方案 A 2026-12-22，Lu 确认：封顶 12s、并发 6、同词有
  // 结果不重查/全失败可重试、查全部源、不动 UI）：输入后防抖 500ms，
  // 向所有启用源并行发 ac=list&wd=，按片名+年份去重合并，相关性排序
  // 精确 > 前缀 > 其余，先回先显。单源固定 6000ms 不按剩余时间切分，
  // effective<4000 不启动进 unchecked；独立落态定时器封顶必落态、
  // 迟到丢弃；同词同源池去重守卫只查一轮。竞态守卫 searchSeqRef。
  // 本 effect 不设 cleanup：依赖变化时先经去重守卫判定，命中不得
  // abort 在途轮次/清防抖定时器；真正开新轮/清空时才取消旧轮。
  useEffect(() => {
    const q = searchQuery.trim();
    const continuePending = searchContinueRef.current;
    const cancelPrevRound = () => {
      lastSearchRoundRef.current?.cancel?.();
      searchCtrlRef.current?.abort();
      if (searchTimerRef.current) { clearTimeout(searchTimerRef.current); searchTimerRef.current = null; }
    };
    if (!q || q === filledQuery) {
      ++searchSeqRef.current;
      cancelPrevRound();
      searchContinueRef.current = false;
      setSearchAllFailed(false);
      setSearchPartial(false);
      setSourceSearchResults([]);
      setSearchSourceCount(0);
      setSearchLoading(false);
      return;
    }
    const pool = videoSources.filter((s) => s.enabled && !((adultFilter || hideAdultSource) && s.isAdult));
    if (pool.length === 0) {
      ++searchSeqRef.current;
      cancelPrevRound();
      searchContinueRef.current = false;
      setSearchAllFailed(false);
      setSearchPartial(false);
      setSourceSearchResults([]);
      setSearchSourceCount(0);
      setSearchLoading(false);
      return;
    }
    const poolKey = pool.map((x) => x.api).sort().join("|");
    const roundKey = `${q.toLowerCase()}|${poolKey}`;
    // 去重守卫：同词同源池、nonce 未变、非继续查找，且上一轮在查/
    // 已查完有结果（或部分态已有结果）→ 不重开一轮、不发请求、
    // 不重置进度。loading 命中且轮次仍为当前 seq 时原样返回（在途
    // worker 继续发布）；已落态命中则恢复发布已查结果（清除/填充
    // 曾清屏时结果不丢）。loading 但 seq 已被清空/填充作废的，
    // 落到下面开新轮（旧 worker 已被 abort/seq 守卫丢弃）。
    const prevRound = lastSearchRoundRef.current;
    if (
      !continuePending && prevRound && prevRound.key === roundKey &&
      prevRound.nonce === searchRetryNonce &&
      (prevRound.state === "loading" || prevRound.state === "done-ok" ||
        (prevRound.state === "partial" && prevRound.hasResults))
    ) {
      if (prevRound.state === "loading") {
        if (searchSeqRef.current === prevRound.seq) return;
      } else {
        const seq = ++searchSeqRef.current;
        prevRound.seq = seq;
        setSearchAllFailed(false);
        setSearchPartial(prevRound.state === "partial");
        setSearchProgress(prevRound.progress);
        publishSearchSettled(searchSettledRef.current, q, seq);
        setSearchLoading(false);
        return;
      }
    }
    const seq = ++searchSeqRef.current;
    cancelPrevRound();
    searchContinueRef.current = false;
    const continueOnly = continuePending;
    setSearchAllFailed(false);
    setSearchPartial(false);
    // 豆瓣回落复用：同关键词已查结果直接发布，不重复请求（超时源不重查）；
    // 超过 30 秒或源池指纹变化（源增删/启停/成人过滤）则丢弃重查
    const preloaded = preloadedSearchRef.current;
    if (preloaded && preloaded.query.trim() === q && Date.now() - preloaded.at <= 30000 && preloaded.poolKey === poolKey) {
      preloadedSearchRef.current = null;
      // 证据三值随预载：续查集=可重试未知（含 settled 瞬时失败/
      // gateSkipped/熔断），排除成功空/不支持/确定性；全可重试
      // 失败落 partial 不落不可用死胡同
      const evidenceMap = new Map<string, SourceEvidence>(Object.entries(preloaded.evidence || {}));
      const continueSources = preloaded.evidence
        ? pool.filter((x) => evidenceMap.get(x.api) === "retryable")
        : (preloaded.uncheckedSources || []);
      const uncheckedCount = continueSources.length;
      const allFailed = uncheckedCount === 0 && preloaded.settled.length > 0 &&
        preloaded.settled.every((r) => r.status === "rejected");
      searchSettledRef.current = preloaded.settled;
      searchEvidenceRef.current = evidenceMap;
      searchSettledIndexRef.current = new Map((preloaded.settledApis || []).map((api, i) => [api, i]));
      setSearchCheckedOk([...evidenceMap.values()].some((e) => e === "success"));
      setSearchProgress({ done: pool.length, total: pool.length, skippedCircuit: 0 });
      searchUncheckedRef.current = continueSources;
      if (uncheckedCount > 0) setSearchPartial(true);
      else if (allFailed) {
        setSearchAllFailed(true);
        showToast(t("searchFailed"));
      }
      lastSearchRoundRef.current = {
        key: roundKey, nonce: searchRetryNonce, seq,
        state: uncheckedCount > 0 ? "partial" : allFailed ? "done-failed" : "done-ok",
        hasResults: preloaded.settled.some((r) => r.status === "fulfilled" && r.value.length > 0),
        progress: { done: pool.length, total: pool.length, skippedCircuit: 0 },
      };
      publishSearchSettled(preloaded.settled, q, seq);
      setSearchLoading(false);
      return;
    }
    if (preloaded && preloaded.query.trim() === q) preloadedSearchRef.current = null;
    // 继续查找只查续查集（可重试未知源）；无存量时不重查全池
    const basePool = continueOnly ? searchUncheckedRef.current : pool;
    if (continueOnly && basePool.length === 0) {
      setSearchPartial(false);
      setSearchLoading(false);
      lastSearchRoundRef.current = {
        key: roundKey, nonce: searchRetryNonce, seq, state: "done-ok",
        hasResults: searchSettledRef.current.some((r) => r.status === "fulfilled" && r.value.length > 0),
        progress: { done: pool.length, total: pool.length, skippedCircuit: 0 },
      };
      return;
    }
    // 纯健康序（与分类竞速 M-B 口径一致）：慢默认源不占首槽，
    // 结果合并口径不变，默认源结果照样上屏
    const { ordered, skippedCircuit, skippedUnsupported } = partitionSearchPool(basePool, continueOnly, false);
    // 方案 A：跳过不渲染提示行（内部跳过照常、零请求），两类计数
    // 只记一条诊断日志供排查；日志移防抖后（Low1，防逐键刷屏），
    // 见下方 searchTimer 回调，恰一条且为最终词
    const skipped = { circuit: skippedCircuit.length, unsupported: skippedUnsupported.length };
    // 防闪：防抖窗口内也算加载中，避免先闪一帧「没有找到匹配结果」再出结果
    setSearchLoading(true);
    setSearchProgress({ done: 0, total: ordered.length, skippedCircuit: skippedCircuit.length });
    // 新轮重置成功应答守卫；继续查找沿用旧轮已查结果的应答事实
    if (!continueOnly) setSearchCheckedOk(false);
    const round: NonNullable<typeof lastSearchRoundRef.current> = {
      key: roundKey, nonce: searchRetryNonce, seq, state: "loading",
      hasResults: false, progress: { done: 0, total: ordered.length, skippedCircuit: skippedCircuit.length },
    };
    lastSearchRoundRef.current = round;
    // 封顶从接受查询起算（含防抖）：deadline 与独立落态定时器在此登记，
    // 不等防抖结束；落态不依赖 fetch 是否响应 abort，迟到结果丢弃
    const deadline = Date.now() + searchDeadlineMs;
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    searchCtrlRef.current = ctrl;
    const settled: PromiseSettledResult<any[]>[] = continueOnly ? [...searchSettledRef.current] : [];
    // 证据三值：续查沿用旧轮证据，新轮重置；settled 按 api 索引，
    // 续查新结果替换旧 rejected，不残留进下一轮判定
    const evidenceMap = continueOnly ? new Map(searchEvidenceRef.current) : new Map<string, SourceEvidence>();
    const settledIndex = continueOnly ? new Map(searchSettledIndexRef.current) : new Map<string, number>();
    const putSettled = (api: string, r: (typeof settled)[number]) => {
      const i = settledIndex.get(api);
      if (i !== undefined && i < settled.length) settled[i] = r;
      else { settledIndex.set(api, settled.length); settled.push(r); }
    };
    const publish = () => {
      searchSettledRef.current = settled;
      searchEvidenceRef.current = evidenceMap;
      searchSettledIndexRef.current = settledIndex;
      publishSearchSettled(settled, q, seq);
    };
    const checkedApis = new Set<string>();
    const startedAtByApi = new Map<string, number>();
    const pendingFails: string[] = [];
    const slowRecords = new Map<string, number>();
    let roundOk = 0;
    let landed = false;
    let deadlineTimer: ReturnType<typeof setTimeout> | null = null;
    const finishRound = (byDeadline: boolean) => {
      if (landed) return;
      landed = true;
      if (deadlineTimer) { clearTimeout(deadlineTimer); deadlineTimer = null; }
      if (searchTimerRef.current) { clearTimeout(searchTimerRef.current); searchTimerRef.current = null; }
      if (byDeadline) ctrl?.abort();
      // 全轮无成功多为代理/网络故障，不批量熔断；有成功才落失败账。
      // 超时源（含封顶时仍在途的已启动源）降健康序，下一轮排后
      if (roundOk > 0) pendingFails.forEach((api) => recordHealthFail(api));
      if (byDeadline) {
        // 整改 H2：封顶在途未达单源预算不记 streak（刚启动
        // 的源不是超时源），达预算才记实测耗时
        startedAtByApi.forEach((startedAt, api) => {
          if (checkedApis.has(api)) return;
          const slowMs = inFlightTimeoutSlowMs(startedAt, Date.now(), SEARCH_PER_SOURCE_MS);
          if (slowMs > 0) slowRecords.set(api, Math.max(slowRecords.get(api) || 0, slowMs));
        });
      }
      slowRecords.forEach((ms, api) => recordHealthSlow(api, ms));
      if (seq !== searchSeqRef.current) return;
      // 证据补全：deadline 在途/gate 未启动=可重试未知，熔断跳过
      // =可重试未知，不支持跳过=确定性；续查集只含可重试未知，
      // 排除成功空/不支持/确定性。全源可重试失败落 partial。
      ordered.forEach((x) => { if (!checkedApis.has(x.api)) evidenceMap.set(x.api, "retryable"); });
      skippedCircuit.forEach((x) => evidenceMap.set(x.api, "retryable"));
      skippedUnsupported.forEach((x) => evidenceMap.set(x.api, "deterministic"));
      const continueSources = pool.filter((x) => evidenceMap.get(x.api) === "retryable" || !evidenceMap.has(x.api));
      searchUncheckedRef.current = continueSources;
      searchEvidenceRef.current = evidenceMap;
      searchSettledIndexRef.current = settledIndex;
      const partial = continueSources.length > 0;
      // 全源被跳过（ordered=0，如全不支持搜索）：一源未查不得冒充
      // 「没有找到」，落源不可用态+重新搜索（审查 M1）；continue 轮
      // settled 含旧轮时，有旧成功结果不算全失败
      const noQueryable = ordered.length === 0 && skipped.unsupported + skipped.circuit > 0
        && !settled.some((r) => r.status === "fulfilled" && r.value.length > 0);
      const allFailed = !partial && (noQueryable
        || (settled.length > 0 && settled.every((r) => r.status === "rejected")));
      setSearchPartial(partial);
      setSearchAllFailed(allFailed);
      if (allFailed) showToast(t("searchFailed"));
      // 进度定格真实落定数，不伪造查完
      const progress = { done: checkedApis.size, total: ordered.length, skippedCircuit: skippedCircuit.length };
      setSearchProgress(progress);
      publish();
      if (lastSearchRoundRef.current === round) {
        round.state = partial ? "partial" : allFailed ? "done-failed" : "done-ok";
        round.hasResults = settled.some((r) => r.status === "fulfilled" && r.value.length > 0);
        round.progress = progress;
      }
      logFeedback(`操作 搜索 查询加载完成: 关键词=${q} 已查${checkedApis.size}/${ordered.length}个源`);
      if (settled.some((r) => r.status === "fulfilled" && r.value.length > 0)) recordSearch(q, true);
      setSearchLoading(false);
    };
    round.cancel = () => {
      landed = true;
      if (deadlineTimer) { clearTimeout(deadlineTimer); deadlineTimer = null; }
      if (searchTimerRef.current) { clearTimeout(searchTimerRef.current); searchTimerRef.current = null; }
    };
    deadlineTimer = setTimeout(() => finishRound(true), searchDeadlineMs);
    searchTimerRef.current = setTimeout(() => {
      searchTimerRef.current = null;
      if (landed || seq !== searchSeqRef.current) return;
      if (skipped.unsupported > 0 || skipped.circuit > 0) {
        logFeedback(`操作 搜索 跳过源: 关键词=${q} 不支持搜索=${skipped.unsupported} 不可用=${skipped.circuit}`);
      }
      logFeedback(`操作 搜索 查询加载开始: 关键词=${q} ${ordered.length}个源`);
      setSearchLoading(true);
      setSearchProgress({ done: 0, total: ordered.length, skippedCircuit: skippedCircuit.length });
      if (ordered.length === 0) { finishRound(false); return; }
      // 并发 6（Lu 确认）+ 渐进出结果：哪个源先回来先合并显示。
      // 单源固定 6000ms、effective=min(6000,remain)，effective<4000
      // 不启动进 unchecked（不发注定超时的请求）；list 腿上限
      // searchListCapMs 收紧 clamp(effective-1500,2500,3000)，竞速腿
      // 1500 不再二次切 60%。ac=list 空回落 videolist 仅首源
      // （防全池双倍请求），假阴性/缺字段回落任一源，两段共享预算。
      let cursor = 0;
      let wave = ordered;
      let waveMinEffectiveMs = Math.min(SEARCH_MIN_EFFECTIVE_MS, Math.ceil(searchDeadlineMs / 3));
      // 启动下限=封顶最后三分之一不启动新源：生产封顶 12000 时
      // 下限 4000；测试接缝把封顶注入到 700ms 模拟封顶落态时
      // 下限等比缩小，否则整轮零启动、封顶语义无法被旧用例验证
      const worker = async () => {
        while (cursor < wave.length) {
          if (landed || seq !== searchSeqRef.current) return;
          // M3 排队计入门控：全局槽满/已有等待者时不启动（排队
          // 吃墙钟地板），等槽释放后按剩余窗口重新过启动门；
          // effective 跌破下限仍未启动的源留 unchecked 未知
          const slots = fetchSlotState();
          if (slots.active >= slots.limit || slots.waiters > 0) {
            await new Promise<void>((resolve) => { setTimeout(resolve, 50); });
            continue;
          }
          const remain = deadline - Date.now();
          const effective = Math.min(SEARCH_PER_SOURCE_MS, remain);
          if (effective < waveMinEffectiveMs) return;
          const srcIdx = cursor++;
          const src = wave[srcIdx];
          startedAtByApi.set(src.api, Date.now());
          const listCap = searchListCapMs(effective);
          const t0 = Date.now();
          let queueWaitMs = 0;
          try {
            // 单源总预算固定 6000 不切分；effective 只定启动下限与
            // listCap，墙钟由封顶落态定时器 abort 兜底（在途源进
            // unchecked 落部分态，与旧封顶 abort 语义一致）
            const d = await searchCmsByTitle(src.api, q, SEARCH_PER_SOURCE_MS, ctrl?.signal, "interactive", srcIdx === 0, (ms) => { queueWaitMs += ms; }, { listCapMs: listCap, rememberedHedgeMs: 1500 });
            if (landed || seq !== searchSeqRef.current) return; // 迟到丢弃，不回写不改进度
            if (String(d?.msg || "").includes("不支持搜索")) {
              recordHealthFail(src.api, true);
              evidenceMap.set(src.api, "deterministic");
              putSettled(src.api, { status: "fulfilled", value: [] });
              setSearchCheckedOk(true);
            } else if (isShapeBrokenList(d) || d?.__lunaShapeError) {
              // M5：形状错误记 deterministic（不进续查、不冒充
              // 成功空/没找到、不计成功应答）；健康失败账随
              // pendingFails 在有他源成功时落（全形状不批量熔断）
              pendingFails.push(src.api);
              evidenceMap.set(src.api, "deterministic");
              putSettled(src.api, { status: "rejected", reason: new Error("响应形状错误") });
            } else {
              recordHealthOk(src.api, Math.max(0, Date.now() - t0 - queueWaitMs), true);
              roundOk += 1;
              evidenceMap.set(src.api, "success");
              const items = sanitizeCmsList(d?.list).map((v: any) => mapCmsVod(v, src.name, src.api, src.detailUrl || ""));
              putSettled(src.api, { status: "fulfilled", value: items });
              setSearchCheckedOk(true);
            }
            checkedApis.add(src.api);
          } catch (e: any) {
            if (landed || seq !== searchSeqRef.current) return; // 迟到/作废丢弃
            // 外部 abort（封顶落态已由 finishRound 处理/换词作废）不计查；
            // 单源自身超时（AbortError 但外层未 abort）计已查+降健康序
            if (ctrl?.signal.aborted) return;
            const timedOut = e?.__lunaTimeoutMs !== undefined || e?.name === "AbortError";
            if (timedOut) slowRecords.set(src.api, Math.max(slowRecords.get(src.api) || 0, Math.max(0, Date.now() - t0 - queueWaitMs)));
            // 第六批②：纯超时只记 slow+streak，不进 pendingFails 熔断账
            if (!timedOut && !isProxyNetworkError(e)) pendingFails.push(src.api);
            // settled 可重试失败（DNS/超时/503）进续查集，确定性
            // 失败（404/形状）不进；旧 rejected 由 putSettled 替换
            evidenceMap.set(src.api, isRetryableFetchError(e) ? "retryable" : "deterministic");
            checkedApis.add(src.api);
            putSettled(src.api, { status: "rejected", reason: e });
          }
          if (!landed && seq === searchSeqRef.current) {
            setSearchProgress((pr) => ({ ...pr, done: pr.done + 1 }));
            publish();
          }
        }
      };
      Promise.all(Array.from({ length: Math.min(SEARCH_CONCURRENCY, ordered.length) }, () => worker()))
        .then(async () => {
          // 首轮自动续查一轮（第二批）：封顶内有未查源且剩余预算
          // >=2500 时第二波只查未查源，不等用户点继续查找。已查
          // settled 可重试失败不自动重查（整改轮3：误含 retryable
          // 会重复请求已失败源、拖延落态、进度 done 虚增），仍进
          // 手动继续查找续查集（finishRound 证据口径不变）
          const unchecked = ordered.filter((x) => !checkedApis.has(x.api));
          if (!landed && seq === searchSeqRef.current
            && shouldAutoContinueSearch({ uncheckedCount: unchecked.length, remainMs: deadline - Date.now(), checkedCount: checkedApis.size })) {
            logFeedback(`操作 搜索 首轮自动续查: 关键词=${q} 未查${unchecked.length}个源 剩余${Math.max(0, deadline - Date.now())}ms`);
            wave = unchecked;
            cursor = 0;
            waveMinEffectiveMs = Math.min(waveMinEffectiveMs, 2500);
            await Promise.all(Array.from({ length: Math.min(SEARCH_CONCURRENCY, wave.length) }, () => worker()));
          }
          finishRound(false);
        })
        .catch(() => {
          if (landed || seq !== searchSeqRef.current) return;
          landed = true;
          if (deadlineTimer) { clearTimeout(deadlineTimer); deadlineTimer = null; }
          logFeedback(`操作 搜索 查询加载失败: 关键词=${q}`);
          setSourceSearchResults([]);
          setSearchSourceCount(0);
          setSearchLoading(false);
        });
    }, searchDebounceMs);
  }, [searchQuery, filledQuery, videoSources, adultFilter, hideAdultSource, searchRetryNonce, showToast, t, publishSearchSettled, partitionSearchPool, isProxyNetworkError, recordHealthFail, recordHealthOk, recordHealthSlow, recordSearch]);

  // 搜索页本地结果：已在本地的数据（观看历史 + 最新上映）里按标题匹配（对齐参考版口径，不含追剧池），
  // 与源站结果按 id 去重后单独成行展示
  const searchLocalResults = (() => {
    const q = normalizeTitle(searchQuery.trim());
    if (!q) return [];
    const seen = new Set<string>();
    // 轮3：本地结果同过 cleanDisplayItems（垃圾/重复条目不进搜索页）
    return cleanDisplayItems([...watchHistory, ...sourceLatest].filter((item) => {
      if (!item || typeof item.id !== "string") return false;
      const titleKey = normalizeTitle(item.title || "");
      if (!(titleKey.includes(q) || (titleKey.length >= 2 && q.includes(titleKey)))) return false;
      const dk = dedupeTitleKey(item.title || "");
      const y = normalizeIdentityYear((item as any).year);
      const localKey = `${dk}|${y}`;
      if (seen.has(localKey)) return false;
      seen.add(localKey);
      const remoteSame = sourceSearchResults.filter((r) => dedupeTitleKey(r.title || "") === dk);
      if (remoteSame.length === 0) return true;
      if (y) return !remoteSame.some((r) => normalizeIdentityYear((r as any).year) === y);
      return remoteSame.length !== 1;
    }));
  })();

  // ---- 首页派生数据 ----
  const unfinishedWatching = continueWatchingItems(watchHistory, Date.now()).map((item) => {
    if (item.poster) return item;
    const key = normalizeTitle(item.title || "");
    if (!key) return item;
    const hit = [...doubanItems, ...sourceLatest].find((x) => {
      if (!x.poster || normalizeTitle(x.title || "") !== key) return false;
      const y1 = String((item as any).year || "").trim();
      const y2 = String((x as any).year || "").trim();
      return !y1 || !y2 || y1 === y2;
    });
    return hit ? { ...item, poster: hit.poster, cmsSourceApi: (hit as any).cmsSourceApi || "" } : item;
  });
  // 继续海报主动补图：无同名豆瓣/最新时按片名搜启用源，失败记24h标记
  useEffect(() => {
    if (!ready) return;
    const targets = watchHistory.filter((it: any) => it && !it.poster && it.title && (it.progress || 0) < 100 && !posterBackfillTriedRef.current.has(it.id));
    if (targets.length === 0) return;
    let cancelled = false;
    (async () => {
      let marks: Record<string, number> = {};
      try { marks = JSON.parse((await getItem("luna-poster-backfill-fail")) || "{}") || {}; } catch { marks = {}; }
      for (const item of targets) {
        if (cancelled) return;
        posterBackfillTriedRef.current.add(item.id);
        if (marks[item.id] && Date.now() - marks[item.id] < 24 * 3600 * 1000) continue;
        const dk = dedupeTitleKey(item.title || "");
        const hitLocal = [...doubanItems, ...sourceLatest].some((x: any) => x.poster && dedupeTitleKey(x.title || "") === dk);
        if (hitLocal) continue;
        let found = "";
        for (const src of videoSources.filter((x) => x.enabled && !((adultFilter || hideAdultSource) && x.isAdult))) {
          try {
            const d = await searchCmsByTitle(src.api, item.title, TIMEOUT_SEARCH, undefined, "background");
            const cand = sanitizeCmsList(d?.list).map((v: any) => mapCmsVod(v, src.name, src.api, src.detailUrl || ""))
              .find((c: any) => c.poster && dedupeTitleKey(c.title || "") === dk && (!item.year || !c.year || String(item.year).trim() === String(c.year).trim()));
            if (cand) { found = cand.poster; break; }
          } catch { /* 下一源 */ }
        }
        if (cancelled) return;
        if (found) {
          setWatchHistory((prev) => prev.map((x: any) => (x.id === item.id && !x.poster ? { ...x, poster: found } : x)));
        } else {
          marks[item.id] = Date.now();
          guardedSafeSet("luna-poster-backfill-fail", JSON.stringify(marks));
        }
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只随 ready/历史/源池变化补海报；doubanItems/sourceLatest 只作本地已有海报快照检查，补入会在豆瓣/最新落定后 cleanup 取消在途补图（已标记 tried 的条目不再重试）；adultFilter/hideAdultSource 只过滤本轮候选源快照，切换过滤不应中断已开始的补图，稳定 guardedSafeSet 已补入
  }, [ready, watchHistory, videoSources, guardedSafeSet]);
  // 首页三区跨区去重（继续>豆瓣>最新），同片只出现一次
  // B3-17 首页豆瓣/最新过滤垃圾条目+去重后再跨区去重
  const homeSections = dedupeHomeSections({
    continueItems: unfinishedWatching,
    doubanItems: doubanRowItems(cleanDisplayItems(doubanItems)),
    latestItems: cleanDisplayItems(sourceLatest),
  });
  // 复审残留①渲染认池指纹：当前候选池指纹与条目取数指纹一致
  // 才渲染旧条目；成人源删/取消标记/改 api、过滤开关变化都会
  // 使指纹不一致，同帧整区不显，不等 effect 清理
  const currentHotPoolKey = categoryPool(categorySource()).slice(0, 3)
    .map((c) => c.api).join(",") + `|${adultFilter}|${hideAdultSource}`;
  const visibleCategoryHotItems = categoryHotPoolKey !== "" && categoryHotPoolKey === currentHotPoolKey
    ? categoryHotItems : [];
  // 成人过滤开启时按当前启用非成人源白名单过滤（Low 最新补图池
  // 成人过滤同此口径）：条目 api 不在白名单（成人源/已删源/改
  // api 前的旧 api）一律剔除，不靠 isAdult 黑名单（源被删后
  // 黑名单查不到、旧条目会漏出）；无 api 条目（豆瓣）放行
  const adultGuard = adultFilter || hideAdultSource;
  const allowedApiKeys = adultGuard
    ? new Set(videoSources.filter((x) => x.enabled && !x.isAdult)
      .map((x) => normalizeUrlKey(x.api || "")).filter(Boolean))
    : null;
  const passesAdultGuard = (item: VideoItem) => {
    if (!allowedApiKeys) return true;
    const k = normalizeUrlKey(item.cmsSourceApi || "");
    return !k || allowedApiKeys.has(k);
  };
  // 第四批最新行跨池补图：空/脏海报从豆瓣/分类/历史同片补
  // （池经指纹认账+成人白名单过滤，成人/旧池海报不补入最新行）
  const latestRowItems = backfillItemPosters(homeSections.latestItems, [
    ...doubanItems, ...visibleCategoryHotItems, ...categoryItems, ...watchHistory,
  ].filter(passesAdultGuard));
  const doubanRow = homeSections.doubanItems;
  // 第四批为你推荐：继续空时分类热门（已访分类数据并入池）hits
  // 降序填充，剔最新/豆瓣同片；继续非空/热门空整区不渲染
  const recommendRow = homeRecommendItems({
    continueItems: unfinishedWatching,
    categoryHotItems: [...visibleCategoryHotItems, ...categoryItems]
      .filter(passesAdultGuard)
      .map((item, idx) => ({ item, idx }))
      .sort((a, b) => (Number(b.item.hits) || 0) - (Number(a.item.hits) || 0) || a.idx - b.idx)
      .map(({ item }) => item),
    latestItems: latestRowItems,
    doubanItems: doubanRow,
  });
  const liveAllChannels = enabledLiveSources.flatMap((s) => {
    const chans = liveChannels[s.id];
    if (chans && chans.length > 0) return chans.map((ch) => ({ ...ch, sourceId: s.id, sourceName: s.name }));
    return []; // M6：0 频道/未拉取不占位
  });
  const liveGroups = ["全部", ...Array.from(new Set(liveAllChannels.map((ch) => (ch.group || "").trim()).filter(Boolean)))];
  const effectiveLiveGroup = liveGroups.includes(liveGroup) ? liveGroup : "全部";
  const liveRowChannels = (effectiveLiveGroup === "全部"
    ? liveAllChannels
    : liveAllChannels.filter((ch) => (ch.group || "").trim() === effectiveLiveGroup)
  ).slice(0, 20);

  // CR-20270102 水合失败键派生：settle 后以 keyStates 为准，未落定
  // 期用早失败表；detail 显示失败域、关闭仅本会话隐藏。
  const hydrationFailedKeys = Object.keys(keyStates).filter((k) => keyStates[k] === "failed");
  const hydrationPendingKeys = [...new Set([
    ...Object.keys(keyStates).filter((k) => keyStates[k] === "pending"),
    ...retryPendingKeys,
  ])];
  const hydrationFailureDetailText = hydrationFailureDetail(hydrationFailedKeys, lang);
  const hydrationBarDismissed =
    hydrationBarDismissedFor !== null &&
    hydrationBarDismissedFor === [...hydrationFailedKeys].sort().join(",");
  const closeHydrationBar = () => {
    logFeedback(`操作 水合失败常驻条 关闭仅本会话隐藏 失败键=${hydrationFailedKeys.join(",") || "未知"}`);
    setHydrationBarDismissedFor([...hydrationFailedKeys].sort().join(","));
  };
  const renderHome = () => {
    // 整页骨架派生状态：水合超时未知期（品牌门退场后 ready 仍 false）
    // 三区骨架占位，不下无源/无内容结论；无转圈无提示文案
    const hydrationUnknown = phase === "unknown";
    const sourcesSettled = keyStates[K_VIDEO_SOURCES] === "ok";
    const poolState = sourcePoolState(sourcesSettled ? videoSources : null, adultFilter, hideAdultSource);
    const tagsSettled = keyStates[doubanDisplayType === "movie" ? K_DOUBAN_MOVIE_TAGS : K_DOUBAN_TV_TAGS] === "ok";
    // M5 失败域落 FailureRow（不永转骨架）：源/标签/历史键 failed
    const sourcesFailed = keyStates[K_VIDEO_SOURCES] === "failed";
    const tagsFailed = keyStates[doubanDisplayType === "movie" ? K_DOUBAN_MOVIE_TAGS : K_DOUBAN_TV_TAGS] === "failed" ||
      keyStates[K_RECOMMEND_SETTINGS] === "failed";
    const historyFailed = keyStates[K_WATCH_HISTORY] === "failed";
    // L新7 partial 重试行恰 1 行：水合失败域行（历史/源/标签）同为
    // 同一重试动作，多域同时失败也只显首个域行，其余域留等高占位；
    // 全局行在首页域行在场时抑制（见 homeHydrationRetryVisible）
    const hydrationRetrySlot = hydrationBarDismissed ? null
      : historyFailed && unfinishedWatching.length === 0 ? "history"
      : sourcesFailed ? "sources"
      : tagsFailed ? "tags" : null;
    const latestSkeletonCount =
      hydrationUnknown || (!sourcesSettled && !sourcesFailed) || ((sourceLatestState === "idle" || sourceLatestState === "loading") && sourceLatest.length === 0)
        ? 12
        : latestToppingUp
          ? Math.max(0, 12 - sourceLatest.length)
          : 0;
    const doubanSkeletonCount =
      recommendOn && !tagsFailed && doubanItems.length === 0 && (hydrationUnknown || !tagsSettled || doubanState === "idle" || doubanState === "loading") ? 12 : 0;
    // S6：继续骨架只由先行探针决定——探针证有未看完记录、历史键
    // 尚未落定应用、未失败且真卡未到时才占位；无记录/全看完/坏
    // 数据/读失败全程不占位（读失败落 FailureRow，见下）。
    const continueSkeleton =
      continueProbe === "has" &&
      // CR-20270102 渐进落定：历史键可先 ok 但 sections 未应用，
      // 以 ready（全部落定应用）为准保骨架不提前消失
      !ready &&
      !historyFailed &&
      unfinishedWatching.length === 0;
    // §A4/L7 豆瓣区高度预留按真实构成：标题行46（marginTop18+
    // 行高18+marginBottom10）+ chips行54（触控44+marginBottom10）
    // + 网格2行（卡宽=(屏宽-22)/3-10、封面1.5倍、标题/副行40、
    // 行距14），loading/ok/fail 三态共用同一 minHeight 不塌
    // B3-30 豆瓣标签行删除、卡宽与最新上映一致：预留=标题46+
    // 横滚行高 DOUBAN_ROW_HEIGHT（208，同最新卡行），不跳动
    const doubanReservedH = 46 + DOUBAN_ROW_HEIGHT;
    // §A4/L新3 直播区预留含标题动作钮：标题行 18(marginTop)+44
    // (全部频道钮高)+10(marginBottom)+chips恒预留54+卡行84=210；
    // 全部落定 0 频道整区塌陷（真空结论）
    const liveSettled = enabledLiveSources.length > 0 && enabledLiveSources.every((x) => liveChannels[x.id] !== undefined || x.channelState === "fail" || x.channelState === "ok");
    const liveReservedH = 18 + 44 + 10 + 54 + 84;
    const showLiveSection = enabledLiveSources.length > 0 && (liveRowChannels.length > 0 || !liveSettled);
    const homeSkeletonCard = (kind: "latest" | "douban", key: number) => (
      <HomeSkeletonCard key={`${kind}-${key}`} kind={kind} styles={styles} />
    );
    if (ready && (poolState === "none" || poolState === "all-disabled" || poolState === "all-filtered")) {
      return (
        <View style={styles.emptyWrap}>
          <View style={styles.emptyMark}>
            <Feather name="play" size={30} color={C.onPurple} />
          </View>
          <Text style={styles.emptyTitle}>{poolState === "all-disabled" ? t("sourceAllDisabled") : poolState === "all-filtered" ? t("sourceAllFiltered") : t("emptyTitle")}</Text>
          <Text style={styles.emptyDesc}>{t("emptyDesc")}</Text>
          <Pressable
            style={styles.primaryBtn}
            onPress={() => {
              logFeedback("操作 首页 无源空态 去配置视频源 点击 数据与配置");
              switchTab("profile");
              setProfilePage(poolState === "all-disabled" ? "videoSource" : poolState === "all-filtered" ? "recommend" : "data");
            }}
          >
                        <Text style={styles.primaryBtnText}>{poolState === "all-disabled" ? t("goEnableSource") : poolState === "all-filtered" ? t("goSettings") : t("emptyBtn")}</Text>
          </Pressable>
        </View>
      );
    }
    // S9 水合未知期锁滚动：品牌门 3 秒兜底放行后仍未知时区段
    // 落定填充会窜位，落定（partial/ready）恢复可滚
    return (
      <ScrollView style={styles.flex} contentContainerStyle={styles.homeContent} scrollEnabled={!hydrationUnknown} scrollEventThrottle={16} onScroll={(e) => logFeedbackThrottled("home", `操作 首页 滚动: y=${Math.round(e.nativeEvent.contentOffset.y)}`, 10000)}>
        {unfinishedWatching.length > 0 || continueSkeleton || (historyFailed && !hydrationBarDismissed) ? (
          <View testID="continue-section" style={styles.continueSection}>
            <SectionTitle title={t("homeContinue")} color={C.purple} />
            {historyFailed && unfinishedWatching.length === 0 ? (
              <View style={{ paddingHorizontal: 16 }}>
                <FailureRow label={t("loadFailRetry")} detail={hydrationFailureDetailText} busy={hydrationBusy} onPress={() => hydrationRetryRef.current?.()} onClose={closeHydrationBar} closeLabel={t("close")} />
              </View>
            ) : continueSkeleton ? (
              // M2：骨架横排 2 卡，第二卡露边提示可横滑（同宽
              // 85%、gap12、左垫 16 同真卡 pager，overflow 裁剪
              // 只露边不撑宽页面）；真卡填充后换 pager 横滑
              <View style={styles.continueSkeletonRow} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                {[0, 1].map((i) => (
                  <ContinueSkeletonCard key={`continue-skel-${i}`} width={continueCardWidth} styles={styles} />
                ))}
              </View>
            ) : (
            <ScrollView
              testID="continue-pager"
              horizontal
              snapToInterval={continueCardWidth + 12}
              decelerationRate="fast"
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.continuePagerContent}
              onMomentumScrollEnd={(e) => {
                const pg = Math.round(e.nativeEvent.contentOffset.x / (continueCardWidth + 12));
                logFeedback(`操作 首页 继续观看 横滑滚动分页: 第${pg + 1}页`);
                setContinuePage(pg);
              }}
            >
              {unfinishedWatching.map((item) => (
                <View key={item.id} testID={`continue-card-${item.id}`} style={[styles.continuePage, { width: continueCardWidth }]}>
                  <Pressable style={styles.continueCard} accessibilityLabel={item.title} onPress={() => { logFeedback(`操作 首页 继续观看 点卡打开详情: ${item.title}`); openItem(item); }}>
                    <PosterImage uri={item.poster} sourceApi={item.cmsSourceApi} style={styles.continueImg} fallback={<View style={[styles.continueImg, styles.posterFallback]} />} />
                    <View style={styles.continueShade} />
                    <View style={styles.continueIn}>
                      <Text style={styles.continueTitle} numberOfLines={1}>
                        {item.title}
                      </Text>
                      <Text style={styles.continueSub} numberOfLines={1}>
                        {(item.progress || 0) <= 0
                          ? (item.episodes || 1) > 1
                            ? tf("epJustStarted", { v0: item.currentEpisode || 1 })
                            : t("justStarted")
                          : displayTimeLeft(lang, item.timeLeft || "")}
                        {(item.progress || 0) > 0 ? ` · ${tf("watchedPct", { v0: Math.max(1, Math.round(item.progress || 0)) })}` : ""}
                      </Text>
                      <View style={styles.continueTrack}>
                        <View style={[styles.continueFill, { width: `${Math.min(100, Math.max(0, item.progress || 0))}%` }]} />
                      </View>
                      <Pressable
                        style={styles.continueBtn}
                        accessibilityLabel={t("continuePlayBtn")}
                        onPress={(e) => {
                          e.stopPropagation();
                          logFeedback(`操作 首页 继续观看 继续播续播: ${item.title} 第${item.currentEpisode || 1}集`);
                          playItemWithDetail(item, item.currentEpisode || 1);
                        }}
                      >
                        <Feather name="play" size={16} color={C.text} />
                        <Text style={styles.continueBtnText}>{t("continuePlayBtn")}</Text>
                      </Pressable>
                    </View>
                  </Pressable>
                </View>
              ))}
            </ScrollView>
            )}
            {continueSkeleton ? (
              // L8：骨架期分页圆点占位（2 点同真卡尺寸/间距），
              // 填充后不跳高；真卡单条仍不显圆点（下方分支）
              <View testID="continue-dots" style={styles.dots}>
                <View style={[styles.dot, styles.dotOn]} />
                <View style={styles.dot} />
              </View>
            ) : unfinishedWatching.length > 1 ? (
              <View testID="continue-dots" style={styles.dots}>
                {unfinishedWatching.map((item, i) => (
                  <View key={item.id} style={[styles.dot, i === continuePage ? styles.dotOn : null]} />
                ))}
              </View>
            ) : null}
          </View>
        ) : null}

        {recommendRow.length > 0 && !continueSkeleton && !historyFailed ? (
          <View testID="home-recommend-section">
            <SectionTitle title={t("homeRecommend")} color={C.purple} />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.rowContent}>
              {recommendRow.map((item) => (
                <PosterCard key={item.id} item={item} onPress={() => { logFeedback(`操作 首页 为你推荐 点卡打开详情: ${item.title}`); openItem(item); }} isWatchlisted={myWatchlist.includes(item.id)} onToggleWatchlist={toggleWatchlist} toggleLabel={t(myWatchlist.includes(item.id) ? "unfollow" : "navWatchlist")} />
              ))}
            </ScrollView>
          </View>
        ) : null}

        {/* 最新区固定 254（标题行46+卡行208）：骨架/暂定/补齐同高，
            补齐不顶动豆瓣区；失败清单可超高故 minHeight 不裁剪 */}
        <View style={[styles.latestSection, sourcesFailed && hydrationBarDismissed ? { minHeight: 0 } : null]}>
          <SectionTitle title={t("cmsLatest")} color={C.purple} />
          {sourcesFailed ? (
            hydrationRetrySlot === "sources" ? (
              <View style={{ paddingHorizontal: 16 }}>
                <FailureRow label={t("loadFailRetry")} detail={hydrationFailureDetailText} busy={hydrationBusy} onPress={() => hydrationRetryRef.current?.()} onClose={closeHydrationBar} closeLabel={t("close")} />
              </View>
            ) : hydrationBarDismissed ? null : (
              // L1 关条回收 56dp 占位：关闭后不留空白行
              <View style={{ minHeight: 56 }} />
            )
          ) : sourceLatestState === "fail" && sourceLatest.length === 0 && !hydrationUnknown && sourcesSettled ? (
            <View>
              <FailureRow
                label={t("loadFailRetry")}
                busy={latestRetryGuardRef.current}
                onPress={() => {
                  if (latestRetryGuardRef.current) return;
                  latestRetryGuardRef.current = true;
                  logFeedback("操作 首页 最新上映 加载失败重试点击");
                  setLatestFailures([]);
                  setLatestRetryNonce((n) => n + 1);
                }}
              />
              {latestFailures.map((f) => (
                <Text key={f.id || f.api} style={styles.retryText}>{`${f.name}: ${f.code === "http" ? `HTTP ${f.httpStatus ?? ""}` : t(f.code === "timeout" ? "srcTimeout" : f.code === "empty" ? "srcEmpty" : "srcConnFail")}`}</Text>
              ))}
            </View>
          ) : (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.rowContent}>
              {latestRowItems.map((item) => (
                <PosterCard key={item.id} item={item} onPress={() => { logFeedback(`操作 首页 最新上映 点卡打开详情: ${item.title}`); openItem(item); }} isWatchlisted={myWatchlist.includes(item.id)} onToggleWatchlist={toggleWatchlist} toggleLabel={t(myWatchlist.includes(item.id) ? "unfollow" : "navWatchlist")} />
              ))}
              {latestSkeletonCount > 0 ? (
                <View style={{ flexDirection: "row" }}>
                  {Array.from({ length: latestSkeletonCount }).map((_, i) => homeSkeletonCard("latest", i))}
                </View>
              ) : null}
            </ScrollView>
          )}
        </View>

        {(recommendOn || tagsFailed) && (doubanItems.length > 0 || doubanState === "fail" || doubanSkeletonCount > 0 || tagsFailed) ? (
          <View style={{ minHeight: tagsFailed && hydrationBarDismissed ? 0 : doubanReservedH }}>
            <SectionTitle title={t("homeDouban")} color={C.amber} />
            {/* B3-30 豆瓣标签行已删除（Lu 定），只留横滚卡行 */}
            {tagsFailed ? (
              hydrationRetrySlot === "tags" ? (
                <View style={{ paddingHorizontal: 16 }}>
                  <FailureRow label={t("loadFailRetry")} detail={hydrationFailureDetailText} busy={hydrationBusy} onPress={() => hydrationRetryRef.current?.()} onClose={closeHydrationBar} closeLabel={t("close")} />
                </View>
              ) : hydrationBarDismissed ? null : (
                <View style={{ minHeight: 56 }} />
              )
            ) : doubanState === "fail" && tagsSettled ? (
              <FailureRow
                label={t("loadFailRetry")}
                busy={doubanRetryGuardRef.current}
                onPress={() => {
                  if (doubanRetryGuardRef.current) return;
                  doubanRetryGuardRef.current = true;
                  logFeedback("操作 首页 豆瓣 加载失败重试点击");
                  setDoubanRetryNonce((n) => n + 1);
                }}
              />
            ) : doubanSkeletonCount > 0 ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.rowContent} style={{ height: DOUBAN_ROW_HEIGHT }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                {Array.from({ length: doubanSkeletonCount }).map((_, i) => (
                  // 同构真卡（B3-30 卡宽112）：封面112x168+标题/
                  // 副行两灰条（高16 marginTop6/2 同 cardTitle/
                  // cardSub），总高208=DOUBAN_ROW_HEIGHT 不跳高
                  <View key={`douban-skel-${i}`} testID={`home-skeleton-douban-${i}`} style={styles.doubanSkeletonWrap}>
                    <View style={styles.doubanSkeletonCard} />
                    <View testID={`douban-skeleton-title-${i}`} style={styles.homeSkeletonBarTitle} />
                    <View testID={`douban-skeleton-sub-${i}`} style={styles.homeSkeletonBarSub} />
                  </View>
                ))}
              </ScrollView>
            ) : (
              <ScrollView testID="douban-row" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.rowContent} style={{ height: DOUBAN_ROW_HEIGHT }}>
                {doubanRow.map((item) => (
                  <View key={item.id} style={styles.doubanCardWrap}>
                    <PosterCard item={item} showRating={!!item.rating} onPress={() => { logFeedback(`操作 首页 豆瓣 点卡打开详情: ${item.title}`); openItem(item); }} isWatchlisted={myWatchlist.includes(item.id)} onToggleWatchlist={toggleWatchlist} toggleLabel={t(myWatchlist.includes(item.id) ? "unfollow" : "navWatchlist")} />
                    {doubanOpening && doubanOpeningId === item.id ? (
                      <View testID="douban-open-loading" pointerEvents="none" style={styles.doubanTapSpinnerWrap}>
                        <ActivityIndicator testID={`douban-tap-spinner-${item.id}`} color={C.purpleBright} />
                      </View>
                    ) : null}
                  </View>
                ))}
              </ScrollView>
            )}
          </View>
        ) : null}

        {showLiveSection ? (
          <View style={{ minHeight: liveReservedH }}>
            <SectionTitle title={t("secLive")} color={C.red} t={t} actionLabel={t("allChannels")} action={() => { logFeedback("操作 首页 直播 全部频道 打开点击查看"); switchTab("profile"); }} />
            {liveGroups.length > 2 ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
                {liveGroups.map((g) => (
                  <Pressable
                    key={g}
                    style={[styles.chip, effectiveLiveGroup === g ? styles.chipActive : null]}
                    accessibilityRole="button"
                    accessibilityState={{ selected: effectiveLiveGroup === g }}
                    accessibilityLabel={g}
                    onPress={() => { logFeedback(`操作 首页 直播 分组切换: ${g}`); setLiveGroup(g); }}
                  >
                    <Text style={[styles.chipText, effectiveLiveGroup === g ? styles.chipTextActive : null]}>{g}</Text>
                  </Pressable>
                ))}
              </ScrollView>
            ) : null}
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.rowContent}>
              {liveRowChannels.map((ch, i) => (
                <Pressable key={`${ch.sourceId}-${i}`} style={styles.liveCard} accessibilityLabel={ch.name} onPress={() => { logFeedback(`操作 首页 直播 频道点按播放: ${ch.name} 分组=${ch.group || ""}`); playLiveChannel(ch); }}>
                  <PosterImage uri={ch.logo} style={styles.liveLogo} fallback={<Text style={styles.liveName} numberOfLines={2}>{ch.name}</Text>} />
                  <View style={styles.liveBadge}>
                    <View style={styles.liveDot} />
                    <Text style={styles.liveBadgeText}>LIVE</Text>
                  </View>
                  <View style={styles.liveDotRow}>
                    <Text style={styles.liveSub} numberOfLines={1}>
                      {ch.group || t("liveNow")}
                    </Text>
                  </View>
                </Pressable>
              ))}
            </ScrollView>
          </View>
        ) : null}

      </ScrollView>
    );
  };

  const renderCategory = () => {
    const catSrc = categorySource();
    const effectiveClasses = catSrc && cmsClassesApi === catSrc.api ? visibleCmsClasses(cmsClasses, adultFilter, hideAdultSource) : [];
    // B3-25 类目去重：同 key 只留一签；同名不同 type_id 是源站
    // 原样 distinct 分类（按自身 t 查询），不得按名合并
    const seenChipKeys = new Set<string>();
    const categoryList: CategoryChip[] = [
      { key: "全部", label: "全部" },
      ...effectiveClasses.map((c: any) => ({ key: `t:${String(c.type_id)}`, label: String(c.type_name || "").trim() })),
    ].filter((chip) => {
      if (!chip.label || seenChipKeys.has(chip.key)) return false;
      seenChipKeys.add(chip.key);
      return true;
    });
    return (
      <CategoryBody
        lang={lang}
        t={t}
        categoryList={categoryList}
        selectedCategory={selectedCategory}
        setSelectedCategory={selectCategory}
        items={categoryItems}
        state={categoryState}
        classesLoading={classesFetchState === "loading" && !(cmsClasses.length > 0 && cmsClassesApi === categorySource()?.api)}
        classesFailed={classesFetchState === "fail" && !(cmsClasses.length > 0 && cmsClassesApi === categorySource()?.api)}
        hasSources={!!categorySource()}
        poolState={sourcePoolState(keyStates[K_VIDEO_SOURCES] === "ok" ? videoSources : null, adultFilter, hideAdultSource)}
        ready={ready}
        onRetry={() => setCategoryRetryNonce((n) => n + 1)}
        onGoConfig={() => {
          const ps = sourcePoolState(keyStates[K_VIDEO_SOURCES] === "ok" ? videoSources : null, adultFilter, hideAdultSource);
          logFeedback("操作 分类 无源空态 去配置视频源 点击 数据与配置");
          switchTab("profile");
          setProfilePage(ps === "all-disabled" ? "videoSource" : ps === "all-filtered" ? "recommend" : "data");
        }}
        sourceApi={catSrc?.api || ""}
        adultFilter={adultFilter}
        hideAdultSource={hideAdultSource}
        fetching={categoryFetching}
        hasMore={!categoryFetching && categoryPage < categoryPageCount}
        loadingMore={categoryPagingMore}
        onLoadMore={loadMoreCategory}
        onOpen={(item) => { logFeedback(`操作 分类 点卡打开详情: ${item.title}`); openItem(item); }}
        myWatchlist={myWatchlist}
        onToggleWatchlist={toggleWatchlist}
      />
    );
  };

  const renderSearch = () => {
    const q = searchQuery.trim();
    if (!ready && q !== "") {
      return (
        <View style={[styles.flex, styles.searchSpinnerWrap]}>
          <ActivityIndicator size="small" color={C.purple} />
        </View>
      );
    }
    // 零文案（第二批）：加载只转圈，不显「加载中」/已查进度
    const loadingLine = (
      <View style={styles.searchSpinnerWrap}>
        <ActivityIndicator size="small" color={C.purple} />
      </View>
    );
    if (q === "" || q === filledQuery) {
      // 发现面板（YouTube 式）：搜索历史行（点词直搜、↖ 填充不搜索、单条删除、清除历史）
      // + 推荐区（有历史「你可能喜欢」/ 无历史「热门搜索」，豆瓣热门标题，无数据回落最新上映）
      // 填充态（↖ 填入未提交）失焦后仍显示发现面板，避免空白页；空查询失焦才隐藏
      if (!searchFocused && !(q !== "" && q === filledQuery)) return <View style={styles.flex} />;
      const histWords = new Set(searchHistory.map((h) => h.keyword.trim().toLowerCase()));
      const recommendItems = (doubanItems.length > 0 ? doubanItems : sourceLatest)
        .filter((it) => !histWords.has(String(it.title || "").trim().toLowerCase()))
        .slice(0, 8);
      if (searchHistory.length === 0 && recommendItems.length === 0) return <View style={styles.flex} />;
      return (
        <ScrollView style={styles.flex} contentContainerStyle={styles.searchPanel} keyboardShouldPersistTaps="handled">
          {searchHistory.length > 0 ? (
            <View style={styles.searchPanelSection}>
              <View style={styles.searchPanelHead}>
                <Text style={styles.searchPanelTitle}>{t("searchHistory")}</Text>
                <Pressable onPress={clearSearchHistory} accessibilityLabel={t("clearSearchHistAction")} style={styles.searchClearHit}>
                  <Text style={styles.searchClearBtn}>{t("clearSearchHistAction")}</Text>
                </Pressable>
              </View>
              {searchHistory.map((h) => (
                <View key={h.keyword} style={styles.searchHistRow}>
                  <Feather name="clock" size={16} color={C.muted} />
                  <Pressable
                    style={styles.searchHistMain}
                    accessibilityLabel={h.keyword}
                    onPress={() => {
                      logFeedback(`操作 搜索 历史点按提交查询关键词: ${h.keyword}`);
                      setFilledQuery(null);
                      setSearchQuery(h.keyword);
                      maybeRetryFailedSearch(h.keyword);
                    }}
                  >
                    <Text style={styles.searchHistText} numberOfLines={1}>
                      {h.keyword}
                    </Text>
                    {formatHistTime(lang, h.searchedAt) ? <Text style={styles.searchChipTime}>{formatHistTime(lang, h.searchedAt)}</Text> : null}
                  </Pressable>
                  <Pressable
                    onPress={() => deleteSearchHistoryItem(h.keyword)}
                    accessibilityLabel={tf("ariaDelete", { v0: h.keyword })}
                    style={styles.searchHistIconBtn}
                  >
                    <Feather name="trash-2" size={16} color={C.muted} />
                  </Pressable>
                  <Pressable
                    onPress={() => {
                      logFeedback(`操作 搜索 历史填充填入: ${h.keyword}`);
                      setSearchQuery(h.keyword);
                      setFilledQuery(h.keyword.trim());
                    }}
                    accessibilityLabel={tf("fillSearchBox", { v0: h.keyword })}
                    style={styles.searchHistIconBtn}
                  >
                    <Feather name="arrow-up-left" size={16} color={C.muted} />
                  </Pressable>
                </View>
              ))}
            </View>
          ) : null}
          {recommendItems.length > 0 ? (
            <View style={styles.searchPanelSection}>
              <Text style={styles.searchPanelTitle}>{searchHistory.length > 0 ? t("youMayLike") : t("hotSearch")}</Text>
              <View style={styles.searchChipWrap}>
                {recommendItems.map((it) => (
                  <Pressable
                    key={it.id}
                    style={styles.searchChip}
                    accessibilityLabel={it.title}
                    onPress={() => {
                      logFeedback(`操作 搜索 热搜推荐热门 点按提交查询关键词: ${it.title}`);
                      setFilledQuery(null);
                      setSearchQuery(it.title);
                      maybeRetryFailedSearch(it.title);
                    }}
                  >
                    <Text style={styles.searchChipText} numberOfLines={1}>
                      {it.title}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>
          ) : null}
        </ScrollView>
      );
    }
    const total = searchLocalResults.length + sourceSearchResults.length;
    // 空态先出（批次② 2026-12-29）：已查严格过半、全空且已有源
    // 成功应答时先出空态替代加载行，不等剩余源（约 6 秒）；剩余源
    // 后台继续，结果回来 total>0 自动补上屏、空态消失。恰半数不
    // 出；全部查完/部分态/失败态口径不变（落态后 loading=false）。
    // 审查整改：分母计入熔断跳过 skippedCircuit（未查源不算已查
    // 覆盖，有熔断跳过时不得按 ordered 分母误判过半先出空态）；
    // 区头已查 N/M 仍按实际查源数 total，不含熔断跳过
    const searchEarlyEmptyDenominator = searchProgress.total + searchProgress.skippedCircuit;
    const searchEarlyEmpty = searchLoading && searchCheckedOk &&
      searchEarlyEmptyDenominator > 0 && searchProgress.done * 2 > searchEarlyEmptyDenominator;
    // 方案 A 单行区头右侧只报一次：搜索中显已查进度（不显计数）；
    // 落定显总数，有源站结果才带贡献源数（searchSourceCount 单调
    // 口径），仅本地/空/全失败只显「N 个结果」不带「· 0 个源」
    const searchHeadRight = null;
    return (
      <ScrollView style={styles.flex} contentContainerStyle={styles.searchResultsContent} keyboardShouldPersistTaps="handled">
        <View style={styles.searchResultsHead}>
          <Text style={[styles.searchResultsTitle, styles.searchResultsQuery]} numberOfLines={1}>{`“${q}”`}</Text>
          {searchLoading ? <ActivityIndicator testID="search-loading-spinner" size="small" color={C.purple} /> : searchHeadRight}
        </View>

        {/* B3-28 空态自动续查优先：自动波次/预算耗尽后才显手动
            继续查找钮（autoContinueExhausted），有结果不显 */}
        {(() => { const autoContinueExhausted = searchPartial && !searchLoading; return autoContinueExhausted && total === 0; })() ? (
          <View style={styles.searchContinueWrap}>
            <Pressable style={styles.secondaryBtn} onPress={() => { logFeedback(`操作 搜索 继续查找重试: 关键词=${searchQuery.trim()}`); searchContinueRef.current = true; setSearchRetryNonce((n) => n + 1); }}>
              <Text style={styles.secondaryBtnText}>{t("continueSearch")}</Text>
            </Pressable>
          </View>
        ) : null}
        {total === 0 ? (
          (searchLoading && !searchEarlyEmpty) || searchPartial ? (
            searchLoading ? loadingLine : null
          ) : (
            <View style={styles.searchEmpty}>
              <View style={styles.searchEmptyMark}>
                <Feather name="search" size={34} color={C.muted} />
              </View>
              <Text style={styles.searchEmptyTitle}>{searchAllFailed ? t("searchUnavailable") : t("noResults")}</Text>
              <Text style={styles.searchEmptyDesc}>{searchAllFailed ? t("searchUnavailableHint") : t("tryAnotherKeyword")}</Text>
              {searchAllFailed ? (
                <Pressable style={styles.primaryBtnSolid} onPress={() => { logFeedback(`操作 搜索 重新搜索重试: 关键词=${searchQuery.trim()}`); setSearchRetryNonce((n) => n + 1); }}>
                  <Text style={styles.primaryBtnText}>{t("retrySearch")}</Text>
                </Pressable>
              ) : (
                <Pressable style={styles.secondaryBtn} onPress={() => { logFeedback("操作 搜索 清除清空换个关键词 点击"); setSearchQuery(""); }}>
                  <Text style={styles.secondaryBtnText}>{t("changeKeyword")}</Text>
                </Pressable>
              )}
              {ready && sourcePoolState(keyStates[K_VIDEO_SOURCES] === "ok" ? videoSources : null, adultFilter, hideAdultSource) !== "usable" && sourcePoolState(keyStates[K_VIDEO_SOURCES] === "ok" ? videoSources : null, adultFilter, hideAdultSource) !== "unknown" ? (
                <View>
                  <Text style={styles.searchEmptyDesc}>{sourcePoolState(videoSources, adultFilter, hideAdultSource) === "all-disabled" ? t("sourceAllDisabled") : sourcePoolState(videoSources, adultFilter, hideAdultSource) === "all-filtered" ? t("sourceAllFiltered") : t("emptyTitle")}</Text>
                  <Pressable
                    style={styles.primaryBtnSolid}
                    onPress={() => {
                      logFeedback("操作 搜索 无源空态 去配置视频源 点击 数据与配置");
                      closeSearch();
                      switchTab("profile");
                      setProfilePage(sourcePoolState(videoSources, adultFilter, hideAdultSource) === "all-disabled" ? "videoSource" : sourcePoolState(videoSources, adultFilter, hideAdultSource) === "all-filtered" ? "recommend" : "data");
                    }}
                  >
                    <Text style={styles.primaryBtnText}>{sourcePoolState(videoSources, adultFilter, hideAdultSource) === "all-disabled" ? t("goEnableSource") : sourcePoolState(videoSources, adultFilter, hideAdultSource) === "all-filtered" ? t("goSettings") : t("emptyBtn")}</Text>
                  </Pressable>
                </View>
              ) : null}
            </View>
          )
        ) : (
          <>
            {/* Low3/审查M1：仅本地上屏但源站全失败/全跳过时，持久
                不可用提示+重新搜索（不只靠一闪而过的 Toast） */}
            {searchAllFailed && !searchLoading ? (
              <View style={styles.searchFailBanner}>
                <Text style={styles.searchFailBannerText}>{t("searchUnavailable")}</Text>
                <Pressable style={styles.secondaryBtn} onPress={() => { logFeedback(`操作 搜索 重新搜索重试: 关键词=${searchQuery.trim()}`); setSearchRetryNonce((n) => n + 1); }}>
                  <Text style={styles.secondaryBtnText}>{t("retrySearch")}</Text>
                </Pressable>
              </View>
            ) : null}
            {/* UI-M1：本地+源站同一连续网格（本地在前、源站紧跟补满
                同行），无分区头，靠卡片副行区分（方案 A） */}
            <View>
              {[...searchLocalResults.map((item) => ({ item, local: true })), ...sourceSearchResults.map((item) => ({ item, local: false }))].map(({ item, local }) => {
                const sub = [item.year, item.category, item.episodes > 1 ? tf("epCount", { v0: item.episodes }) : "", local ? tf("localBadge", { v0: "" }).trim() : ""].filter(Boolean).join(" · ");
                return (
                  <Pressable key={`${local ? "local" : "src"}:${item.id}`} testID={`search-row-${item.id}`} style={styles.searchRow} accessibilityRole="button" accessibilityLabel={[item.title, sub].filter(Boolean).join(" · ")} onPress={() => { logFeedback(`操作 搜索 结果点卡打开详情: ${item.title}`); openItem(item); }}>
                    <View style={styles.searchThumb}>
                      <PosterImage uri={item.poster} sourceApi={item.cmsSourceApi} style={styles.searchThumbImg} fallback={<View style={[styles.searchThumbImg, styles.searchThumbFallback]}><Text style={styles.searchThumbFallbackText}>{(item.title || "?").slice(0, 1)}</Text></View>} />
                    </View>
                    <View style={styles.searchRowMain}>
                      <Text style={styles.searchRowTitle} numberOfLines={1}>{item.title}</Text>
                      <Text style={styles.searchRowSub} numberOfLines={1}>{sub}</Text>
                    </View>
                    {myWatchlist.includes(item.id) ? <Feather name="bookmark" size={16} color={C.purpleBright} /> : null}
                  </Pressable>
                );
              })}
            </View>
            {searchLoading && sourceSearchResults.length === 0 ? loadingLine : null}
          </>
        )}
      </ScrollView>
    );
  };

  // ---- 批次 4：共享上下文 / 通知列表 / 追剧候选池 / 恢复出厂 ----
  const ctx: AppCtx = {
    ready,
    hydrated: phase === "ready",
    lang,
    t,
    tf,
    showToast,
    openNotifications: () => {
      setNotifyDrawerOpen(true);
    },
    noticeCount: (unfinishedWatching[2] ? 1 : 0) + (unfinishedWatching[0] ? 1 : 0),
    videoSources,
    setVideoSources: explicitSetter(K_VIDEO_SOURCES, setVideoSources),
    liveSources,
    setLiveSources: explicitSetter(K_LIVE_SOURCES, setLiveSources),
    liveChannels,
    setLiveChannels,
    watchHistory,
    setWatchHistory: explicitSetter(K_WATCH_HISTORY, setWatchHistory),
    myWatchlist,
    setMyWatchlist: explicitSetter(K_WATCHLIST, setMyWatchlist),
    watchlistEntries,
    setWatchlistEntries: explicitSetter(K_WATCHLIST, setWatchlistEntries),
    watchlistChecking,
    watchlistStates,
    onCheckWatchlist: () => watchlistCheckRef.current?.(true),
    importedItems,
    setImportedItems: explicitSetter(K_IMPORTED_ITEMS, setImportedItems),
    searchHistory,
    setSearchHistory: explicitSetter(K_SEARCH_HISTORY, setSearchHistory),
    liveFavorites,
    setLiveFavorites: explicitSetter(K_LIVE_FAVORITES, setLiveFavorites),
    liveRecent,
    setLiveRecent: explicitSetter(K_LIVE_RECENT, setLiveRecent),
    autoPlay,
    setAutoPlay: explicitSetter(K_PLAYBACK_SETTINGS, setAutoPlay),
    loopSingle,
    setLoopSingle: explicitSetter(K_PLAYBACK_SETTINGS, setLoopSingle),
    quality,
    setQuality: explicitSetter(K_PLAYBACK_SETTINGS, setQuality),
    speed,
    setSpeed: explicitSetter(K_PLAYBACK_SETTINGS, setSpeed),
    subtitlesOn,
    setSubtitlesOn: explicitSetter(K_PLAYBACK_SETTINGS, setSubtitlesOn),
    subtitleUrl,
    setSubtitleUrl: explicitSetter(K_SUBTITLE_URL, setSubtitleUrl),
    recentSubtitleUrls,
    setRecentSubtitleUrls: explicitSetter(K_RECENT_SUBTITLE_URLS, setRecentSubtitleUrls),
    themeMode,
    setThemeMode: explicitSetter(K_THEME_MODE, setThemeMode),
    resolvedTheme,
    theme,
    autoSkip,
    setAutoSkip: explicitSetter(K_AUTO_SKIP, setAutoSkip),
    recommendOn,
    setRecommendOn: explicitSetter(K_RECOMMEND_SETTINGS, setRecommendOn),
    adultFilter,
    setAdultFilter: explicitSetter(K_RECOMMEND_SETTINGS, setAdultFilter),
    hideAdultSource,
    setHideAdultSource: explicitSetter(K_RECOMMEND_SETTINGS, setHideAdultSource),
    adFilter,
    setAdFilter: explicitSetter(K_RECOMMEND_SETTINGS, setAdFilter),
    filterRules,
    setFilterRules: explicitSetter(K_RECOMMEND_SETTINGS, setFilterRules),
    doubanEndpoint,
    setDoubanEndpoint: explicitSetter(K_DOUBAN_ENDPOINT, setDoubanEndpoint),
    doubanDisplayType,
    setDoubanDisplayType: explicitSetter(K_DOUBAN_DISPLAY_TYPE, setDoubanDisplayTypeAtomic),
    doubanMovieTags,
    setDoubanMovieTags: explicitSetter(K_DOUBAN_MOVIE_TAGS, setDoubanMovieTags),
    doubanTvTags,
    setDoubanTvTags: explicitSetter(K_DOUBAN_TV_TAGS, setDoubanTvTags),
    networkProxy,
    setNetworkProxy: setNetworkProxyUser,
    lockHash,
    setLockHash: explicitSetter(K_ACCESS_LOCK, setLockHash),
    requireUnlock,
    qosEnabled,
    setQosEnabled: explicitSetter(K_QOS_ENABLED, setQosEnabled),
    qosStats,
    setQosStats: explicitSetter(K_QOS_STATS, setQosStats),
    tvboxSubs,
    setTvboxSubs: explicitSetter(K_TVBOX_SUBS, setTvboxSubs),
    langSetting,
    setLangSetting: explicitSetter(LANG_STORAGE_KEY, setLangSetting),
    openCmsDetail,
    playItemWithDetail,
    playLiveChannel,
    playLiveSource,
    goHome: () => switchTab("home"),
  };
  // CR-20270102 接缝：水合阶段+失败键供 Feedback partial 导出标注
  // （ctx.ts 不在本批允许清单，经 any 写入；Feedback 同口径读取）
  const ctxExt = ctx as unknown as { hydrationPhase?: string; hydrationFailedKeys?: string[]; hydrationPendingKeys?: string[] };
  ctxExt.hydrationPhase = phase;
  ctxExt.hydrationFailedKeys = hydrationFailedKeys;
  ctxExt.hydrationPendingKeys = hydrationPendingKeys;

  // 通知列表：由未看完列表生成（与原型一致：标题+正文两行；第 3 条更新提醒 + 第 1 条继续观看）
  const noticeKey = (h: VideoItem) => `${h.id}|${h.currentUpdate || ""}|${h.currentEpisode || 0}`;
  const noticeList: { item: VideoItem; title: string; body: string; key: string }[] = [];
  if (unfinishedWatching[2]) {
    const h = unfinishedWatching[2];
    noticeList.push({ item: h, title: h.title, body: h.currentUpdate || "", key: noticeKey(h) });
  }
  if (unfinishedWatching[0]) {
    const h = unfinishedWatching[0];
    noticeList.push({ item: h, title: t("homeContinue"), body: displayTimeLeft(lang, h.timeLeft || ""), key: noticeKey(h) });
  }
  const markNoticeRead = (keys: string[]) => {
    // 兜底期（ready=false）存量已读未知，落盘会清空存量，早退
    if (!ready) return;
    markPersistExplicit("luna-notice-read");
    const ids = [...new Set([...noticeReadIds, ...keys])].slice(-50);
    setNoticeReadIds(ids);
    guardedSafeSet("luna-notice-read", JSON.stringify(ids));
  };

  // 追剧候选池：历史 + 导入影片 + 最新 + 搜索 + 分类 + 豆瓣（按 id 去重）
  relatedPoolRef.current = [...sourceLatest, ...doubanItems, ...categoryItems, ...watchHistory, ...importedItems];
  const hubPool = (() => {
    const seen = new Set<string>();
    return [...watchHistory, ...importedItems, ...sourceLatest, ...sourceSearchResults, ...categoryItems, ...doubanItems].filter((it: any) => {
      if (!it || typeof it.id !== "string" || seen.has(it.id)) return false;
      seen.add(it.id);
      return true;
    });
  })();
  const freshPool = [...sourceLatest, ...categoryItems, ...sourceSearchResults];
  // 进追剧页时重试解析未补条目的字符串追剧 ID（源可能在导入追剧之后才添加）
  useEffect(() => {
    if (tab !== "watchlist") return;
    const known = new Set([...importedItems.map((x: any) => x.id), ...watchHistory.map((x: any) => x.id)]);
    const missing = myWatchlist.filter((id) => /^cms-\d+$/.test(id) && !known.has(id));
    if (missing.length === 0) return;
    let cancelled = false;
    void resolveWatchlistItems(missing, videoSources).then((resolved) => {
      if (cancelled || resolved.length === 0) return;
      setImportedItems((prev) => {
        const byId = new Map(prev.map((x: any) => [x.id, x]));
        resolved.forEach((v) => byId.set(v.id, v));
        return [...byId.values()].slice(-200);
      });
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- importedItems/watchHistory 只作已知条目快照算 missing，补入会让本 effect 自己 setImportedItems 及播放进度写历史时在追剧页反复重解析未补 ID 发网络请求；只随进追剧页/追剧列表/源池变化重试
  }, [tab, myWatchlist, videoSources]);

  // 底部角标=主动查集有更新数；未查时用上次落盘 lastHasUpdate
  const watchlistRenderCount = watchlistUpdateCount(
    myWatchlist.map((id) => watchlistStates[id] || { hasUpdate: !!watchlistEntries.find((e) => e.id === id)?.lastHasUpdate }),
  );
  void hasWatchlistUpdate;
  void freshPool;

  // 追剧主动查集（第二批）：进追剧页查原源详情、失败按片名回落，
  // 并发<=4，失败保留旧状态不弹 toast；无推送
  const watchlistCheckKeyRef = useRef("");
  const watchlistCheckGenRef = useRef(0);
  const watchlistCheckAtRef = useRef(0);
  const myWatchlistRef = useRef(myWatchlist);
  myWatchlistRef.current = myWatchlist;
  const checkWatchlistNow = useCallback((force = false) => {
    if (!ready || myWatchlist.length === 0) return;
    const poolById = new Map(hubPool.map((it) => [it.id, it]));
    const entries = myWatchlist.map((id) => {
      const e = watchlistEntries.find((x) => x.id === id);
      const item = poolById.get(id);
      return {
        id,
        title: item?.title || "",
        year: item?.year || "",
        snapshotEpisodes: e?.snapshotEpisodes || 0,
        addedAt: e?.addedAt || 0,
        sourceApi: e?.sourceApi || item?.cmsSourceApi || undefined,
        lastKnownEpisodes: e?.lastKnownEpisodes,
        lastHasUpdate: e?.lastHasUpdate,
      };
    });
    const key = entries.map((e) => `${e.id}|${e.sourceApi || ""}`).join(",");
    const now = Date.now();
    // 每次进页可查：force（进页/切回追剧 tab）或超 30 秒时间窗或清单变化；
    // 同键在途不重复发
    if (watchlistCheckKeyRef.current === key && now - watchlistCheckAtRef.current < 30000 && !force) return;
    if (watchlistChecking && watchlistCheckKeyRef.current === key && now - watchlistCheckAtRef.current < 10000) return;
    watchlistCheckKeyRef.current = key;
    watchlistCheckAtRef.current = now;
    const gen = ++watchlistCheckGenRef.current;
    setWatchlistChecking(true);
    const enabled = videoSources.filter((src) => src.enabled && !((adultFilter || hideAdultSource) && src.isAdult));
    void checkWatchlistEpisodes(entries, {
      concurrency: 4,
      // B3-20 单部查集封顶 9 秒，超时停转保留旧状态（finally 清 checking）
      entryTimeoutMs: WATCHLIST_CHECK_ENTRY_TIMEOUT_MS,
      // 整改 M8：整轮总预算 15 秒封顶停转保留旧状态
      totalTimeoutMs: WATCHLIST_CHECK_TOTAL_TIMEOUT_MS,
      validSourceApis: enabled.map((src) => src.api),
      fetchDetail: async (entry) => {
        const item = poolById.get(entry.id);
        // 条目源与 entry 原源不一致时，条目的 cmsId/detailUrl 属另一
        // 源命名空间不得借用（整改轮4）：只用 id 派生 cmsId 向原源
        // 取详情，详情片名/源由 checkWatchlistEpisodes 回验，不符
        // 落搜索兜底
        const itemMatchesSource = !item?.cmsSourceApi || item.cmsSourceApi === entry.sourceApi;
        const cmsId = (itemMatchesSource ? item?.cmsId : "")
          || (/^cms-(\d+)$/.test(entry.id) ? entry.id.slice(4) : "");
        if (!entry.sourceApi || !cmsId) return null;
        if (!enabled.some((src) => src.api === entry.sourceApi)) return null;
        const detailUrl = itemMatchesSource ? item?.cmsDetailUrl || "" : "";
        const v = await fetchCmsDetail(
          { cmsSourceApi: entry.sourceApi, cmsDetailUrl: detailUrl, cmsId },
          WATCHLIST_CHECK_DETAIL_TIMEOUT_MS, undefined, undefined, undefined, "background",
        );
        if (!v) return null;
        const mapped = mapCmsVod(v, itemMatchesSource ? item?.cmsSourceName || "" : "", entry.sourceApi, detailUrl);
        return {
          episodes: mapped.episodes || 0, totalEpisodes: mapped.totalEpisodes,
          title: mapped.title || "", year: mapped.year || "", cmsSourceApi: entry.sourceApi,
        };
      },
      searchByTitle: async (title, entry) => {
        const ordered = [...enabled].sort((a, b) => (b.api === entry.sourceApi ? 1 : 0) - (a.api === entry.sourceApi ? 1 : 0))
          .slice(0, WATCHLIST_CHECK_SEARCH_MAX_SOURCES);
        const out: VideoItem[] = [];
        for (const src of ordered) {
          try {
            const d = await searchCmsByTitle(src.api, title, WATCHLIST_CHECK_SEARCH_TIMEOUT_MS, undefined, "background", false);
            const mapped = sanitizeCmsList(d?.list).map((v) => mapCmsVod(v, src.name, src.api, src.detailUrl || ""));
            out.push(...mapped);
            // 精确匹配才停（季数中英文数字归一后比），包含/外传结果
            // 继续查下一源（限源限时）
            if (mapped.some((x) => seasonNormalizedTitleKey(x.title) === seasonNormalizedTitleKey(title))) break;
          } catch { /* 单源失败继续下一源 */ }
        }
        return out;
      },
    }).then((results) => {
      if (gen !== watchlistCheckGenRef.current) return;
      const currentIds = new Set(myWatchlistRef.current);
      const nextStates: Record<string, { hasUpdate: boolean; currentEpisodes: number }> = {};
      setWatchlistEntries((prev) => {
        const byId = new Map(prev.map((e) => [e.id, e]));
        results.forEach((r) => {
          if (!currentIds.has(r.id)) return;
          const entry = entries.find((e) => e.id === r.id);
          if (!entry) return;
          const hist = watchHistory.find((h) => h.id === r.id);
          const seen = hist && ((hist.progress || 0) > 0 || (hist.lastPositionSeconds || 0) > 0 || (hist.currentEpisode || 1) > 1) ? hist.currentEpisode || 0 : 0;
          const st = watchlistUpdateState(entry, { currentEpisodes: r.currentEpisodes, historyEpisode: seen, checkOk: r.checkOk });
          nextStates[r.id] = { hasUpdate: st.hasUpdate, currentEpisodes: st.currentEpisodes };
          if (!r.checkOk) {
            logFeedback(`追剧查集失败保留旧状态: ${entry.title || r.id} ${r.reason || ""}`);
            return;
          }
          const old = byId.get(r.id) || { id: r.id, snapshotEpisodes: entry.snapshotEpisodes, addedAt: entry.addedAt, sourceApi: entry.sourceApi };
          byId.set(r.id, {
            ...old,
            snapshotEpisodes: old.snapshotEpisodes > 0 ? old.snapshotEpisodes : st.baseline,
            lastKnownEpisodes: st.currentEpisodes,
            lastHasUpdate: st.hasUpdate,
          });
        });
        return myWatchlistRef.current.map((id) => byId.get(id) || { id, snapshotEpisodes: 0, addedAt: 0 });
      });
      setWatchlistStates((prev) => {
        const next = { ...prev, ...nextStates };
        Object.keys(next).forEach((id) => { if (!currentIds.has(id)) delete next[id]; });
        return next;
      });
    }).catch((e) => {
      if (gen === watchlistCheckGenRef.current) logFeedback(`追剧查集异常: ${String((e as Error)?.message || e)}`);
    }).finally(() => { if (gen === watchlistCheckGenRef.current) setWatchlistChecking(false); });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- hubPool/watchHistory 为快照，代次+时间窗守卫防重复查
  }, [ready, myWatchlist, watchlistEntries, videoSources, adultFilter, hideAdultSource, watchlistChecking]);
  watchlistCheckRef.current = checkWatchlistNow;
  const prevTabRef = useRef(tab);
  useEffect(() => {
    const entered = tab === "watchlist" && prevTabRef.current !== "watchlist";
    prevTabRef.current = tab;
    if (tab === "watchlist") checkWatchlistNow(entered);
  }, [tab, checkWatchlistNow]);

  // 恢复出厂：内存状态全部回默认（存储清理由 DataPage 先行执行，声明回到未接受）
  const handleFactoryReset = useCallback(() => {
    // 诊断日志内存+落盘全清、开关回默认（防防抖写复活旧日志）
    void resetFeedbackState();
    // 恢复出厂是显式清除：解除全部水合守卫，默认空值允许落盘
    hydrationFailedKeysRef.current.clear();
    hydrationExplicitKeysRef.current.clear();
    setHydrationBarDismissedFor(null);
    // 恢复出厂清熔断账+会话集并落盘空账（整改 Low）
    const healthReset = factoryResetHealthState();
    sourceHealthRef.current = new Map(Object.entries(healthReset.ledger));
    sessionFailedApisRef.current = new Set(healthReset.sessionFailedApis);
    sessionFailedHostsRef.current = new Set(healthReset.sessionFailedHosts);
    // M2 出厂清：host 映射内存+账内一并清空不残留
    knownPlayHostsRef.current = {};
    guardedSafeSet(K_SOURCE_HEALTH, JSON.stringify(healthReset.ledger));
    setVideoSources([]);
    setLiveSources([]);
    setLiveChannels({});
    setWatchHistory([]);
    setWatchlist([]);
    setMyWatchlist([]);
    setWatchlistEntries([]);
    setWatchlistStates({});
    setWatchlistChecking(false);
    watchlistCheckKeyRef.current = "";
    watchlistCheckGenRef.current += 1;
    watchlistCheckAtRef.current = 0;
    setImportedItems([]);
    setSearchHistory([]);
    setAutoPlay(false);
    setLoopSingle(false);
    setQuality("1080P");
    setSpeed(1.0);
    setAspect("fit");
    setSubtitlesOn(true);
    setSubtitleUrl("");
    setRecentSubtitleUrls([]);
    setGestureHintCount(0);
    setThemeMode("system");
    setLangSetting("system");
    setAutoSkip(true);
    setRecommendOn(true);
    setAdultFilter(true);
    setHideAdultSource(false);
    setAdFilter(true);
    setFilterRules(DEFAULT_FILTER_RULES);
    setDoubanEndpoint(DEFAULT_DOUBAN_ENDPOINT);
    setDoubanDisplayType("movie");
    setDoubanMovieTags(DEFAULT_DOUBAN_MOVIE_TAGS);
    setDoubanTvTags(DEFAULT_DOUBAN_TV_TAGS);
    setDoubanTag(DEFAULT_DOUBAN_MOVIE_TAGS[0]);
    proxyDirtyRef.current = true;
    setNetworkProxy({ general: "", hls: "", auth: false, ts: nextProxyTs() });
    setLockHash(null);
    setQosEnabled(false);
    setQosStats(QOS_ZERO);
    setLiveFavorites([]);
    setLiveRecent([]);
    setTvboxSubs([]);
    setDisclaimerAccepted(false);
    setNoticeReadIds([]);
    setProfilePage(null);
    setActiveDetailItem(null);
    setActivePlayerItem(null);
    switchTab("home");
  }, [switchTab, guardedSafeSet]);

  // 底栏 YouTube 式：选中 Ionicons 填充、未选中 outline（Lu 2026-12-11 基线，无按压效果）
  const tabs: Array<{ id: TabId; label: string; icon: keyof typeof Ionicons.glyphMap; iconOutline: keyof typeof Ionicons.glyphMap }> = [
    { id: "home", label: t("navHome"), icon: "home", iconOutline: "home-outline" },
    { id: "category", label: t("navCategory"), icon: "compass", iconOutline: "compass-outline" },
    { id: "watchlist", label: t("navWatchlist"), icon: "bookmark", iconOutline: "bookmark-outline" },
    { id: "profile", label: t("navProfile"), icon: "person", iconOutline: "person-outline" },
  ];

  // L8/L新6 shimmer 非当前 tab/搜索/子页/覆盖层（通知抽屉/详情/
  // 播放器/骨架/密码验证/骨架资源抽屉）盖住首页时暂停，离屏零
  // 动画帧；覆盖层关闭后恢复
  useEffect(() => {
    setShimmerTabActive(
      tab === "home" && !showSearch && !profilePage && !notifyDrawerOpen &&
      !activeDetailItem && !activePlayerItem && !playerSkeleton &&
      !lockVerifyOpen && !skeletonSourcesOpen,
    );
  }, [tab, showSearch, profilePage, notifyDrawerOpen, activeDetailItem, activePlayerItem, playerSkeleton, lockVerifyOpen, skeletonSourcesOpen]);
  // H1 partial 按域放行：源域失败分类/搜索不可操作，settled 域
  // （我的/首页）可操作；追剧域键失败同理禁用
  const sourcesDomainFailed = keyStates[K_VIDEO_SOURCES] === "failed";
  const watchDomainFailed = keyStates[K_WATCH_HISTORY] === "failed" && keyStates[K_WATCHLIST] === "failed";
  const tabBlocked = (id: TabId) =>
    (id === "category" && sourcesDomainFailed) || (id === "watchlist" && watchDomainFailed);
  // H1 全键失败 partial：内容区可锁定，但底栏与「我的」页必须可达
  // （诊断导出通道不能关死）；unknown 期仍整层锁定（旧口径）
  const partialAllFailed =
    phase === "partial" && !Object.values(keyStates).some((x) => x === "ok");
  const contentLocked = partialAllFailed && tab !== "profile";
  // M1 被拦 tab/搜索钮禁用点击禁止静默：toast+日志、不切换
  const onBlockedTabPress = (id: TabId) => {
    if (id === "category") {
      logFeedback("操作 底栏 分类 tab 禁用点击被拦：视频源加载失败（partial）暂不可操作");
      showToast(lang === "en" ? "Video sources failed to load; Category is unavailable" : lang === "zh-TW" ? "視頻源載入失敗，分類暫不可用" : "视频源加载失败，分类暂不可用");
    } else if (id === "watchlist") {
      logFeedback("操作 底栏 追剧 tab 禁用点击被拦：追剧/历史加载失败（partial）暂不可操作");
      showToast(lang === "en" ? "Watchlist/history failed to load; Watchlist is unavailable" : lang === "zh-TW" ? "追劇/歷史載入失敗，追劇暫不可用" : "追剧/历史加载失败，追剧暂不可用");
    }
  };
  const onSearchPress = () => {
    if (sourcesDomainFailed) {
      logFeedback("操作 搜索 入口禁用点击被拦：视频源加载失败（partial）暂不可操作");
      showToast(lang === "en" ? "Video sources failed to load; Search is unavailable" : lang === "zh-TW" ? "視頻源載入失敗，搜尋暫不可用" : "视频源加载失败，搜索暂不可用");
      return;
    }
    openSearch();
  };
  // L新7 首页水合域重试行在场时抑制全局行（同动作不重复）；非首页/
  // 搜索/子页/覆盖层下域行不在场，全局行照常保证重试可达。首页
  // 无源空态早退（域行不渲染）时不抑制
  const homeHydrationRetryVisible = (() => {
    if (tab !== "home" || showSearch || profilePage || activeDetailItem || activePlayerItem || playerSkeleton || notifyDrawerOpen || lockVerifyOpen || skeletonSourcesOpen) return false;
    const pool = sourcePoolState(keyStates[K_VIDEO_SOURCES] === "ok" ? videoSources : null, adultFilter, hideAdultSource);
    if (ready && (pool === "none" || pool === "all-disabled" || pool === "all-filtered")) return false;
    const tagsFailedHome =
      keyStates[doubanDisplayType === "movie" ? K_DOUBAN_MOVIE_TAGS : K_DOUBAN_TV_TAGS] === "failed" ||
      keyStates[K_RECOMMEND_SETTINGS] === "failed";
    return (
      (keyStates[K_WATCH_HISTORY] === "failed" && unfinishedWatching.length === 0) ||
      sourcesDomainFailed || tagsFailedHome
    );
  })();

  if (!ready && !bootGateTimedOut) {
    return (
      <ThemeContext.Provider value={theme}>
        <View testID="boot-brand-gate" style={styles.bootGate} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <StatusBar barStyle="light-content" />
          <Image source={require("./assets/luna-app-icon.png")} style={styles.bootIcon} resizeMode="contain" />
          <View style={styles.bootBelow}>
            <Text style={styles.bootLogo}>
              Luna <Text style={styles.bootLogoTv}>TV</Text>
            </Text>
            <ActivityIndicator size="small" color={darkTokens.purpleBright} />
          </View>
        </View>
      </ThemeContext.Provider>
    );
  }

  if (disclaimerExited) {
    return (
      <ThemeContext.Provider value={theme}>
        <View testID="app-root" style={[styles.root, { paddingTop: insets.top }]}>
          <StatusBar barStyle={resolvedTheme === "light" ? "dark-content" : "light-content"} />
          <View style={styles.emptyWrap}>
            <Text style={styles.emptyTitle}>{t("exitTitle")}</Text>
            <Text style={styles.emptyDesc}>{t("exitDesc")}</Text>
            <Pressable style={styles.primaryBtn} onPress={() => setDisclaimerExited(false)}><Text style={styles.primaryBtnText}>{t("reEnter")}</Text>
            </Pressable>
          </View>
        </View>
      </ThemeContext.Provider>
    );
  }

  return (
    <ThemeContext.Provider value={theme}>
    <View testID="app-root" style={[styles.root, { paddingTop: insets.top }]}>
      <StatusBar barStyle={resolvedTheme === "light" ? "dark-content" : "light-content"} />
      {phase !== "ready" ? (
        <Text accessibilityLiveRegion="polite" style={{ height: 0, opacity: 0 }}>{t("loadingText")}</Text>
      ) : null}
      {phase === "partial" && !hydrationBarDismissed && !homeHydrationRetryVisible ? (
        <View style={{ paddingHorizontal: 16 }}>
          <FailureRow
            label={t("loadFailRetry")}
            detail={hydrationFailureDetailText}
            busy={hydrationBusy}
            onPress={() => hydrationRetryRef.current?.()}
            onClose={closeHydrationBar}
            closeLabel={t("close")}
          />
        </View>
      ) : null}
      <View
        style={styles.flex}
        pointerEvents={phase === "unknown" ? "none" : undefined}
        accessibilityElementsHidden={phase === "unknown"}
        importantForAccessibility={phase === "unknown" ? "no-hide-descendants" : undefined}
      >
      <View style={styles.flex} pointerEvents={contentLocked ? "none" : undefined}>
      {showSearch ? (
        <KeyboardAvoidingView testID="search-page" style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : "height"}>
          <View style={styles.searchBarRow}>
            <Pressable style={styles.searchBack} onPress={closeSearch} accessibilityRole="button" accessibilityLabel={t("back")}>
              <Feather name="arrow-left" size={22} color={C.text} />
            </Pressable>
            <View style={styles.searchField}>
              <Feather name="search" size={16} color={C.muted} />
              <TextInput
                style={styles.searchInput}
                value={searchQuery}
                onChangeText={(v) => {
                  setFilledQuery(null);
                  setSearchQuery(v);
                }}
                onFocus={() => setSearchFocused(true)}
                onBlur={() => {
                  // 失焦 150ms 后隐藏发现面板（对齐参考版，留出点按热搜/历史的时间）
                  setTimeout(() => setSearchFocused(false), 150);
                }}
                onSubmitEditing={() => {
                  if (searchQuery.trim()) logFeedback(`操作 搜索 提交查询关键词: ${searchQuery.trim()}`);
                  setFilledQuery(null);
                  Keyboard.dismiss();
                  maybeRetryFailedSearch(searchQuery);
                }}
                placeholder={t("searchPlaceholder")}
                placeholderTextColor={C.muted}
                accessibilityLabel={t("searchPlaceholder")}
                autoFocus={searchAutoFocus}
                returnKeyType="search"
              />
              {searchQuery ? (
                <Pressable
                  onPress={() => {
                    logFeedback(`操作 搜索 清除清空关键词: ${searchQuery.trim()}`);
                    setSearchQuery("");
                    setFilledQuery(null);
                  }}
                  accessibilityLabel={t("clearSearch")}
                  style={styles.searchClearX}
                >
                  <Feather name="x" size={16} color={C.muted} />
                </Pressable>
              ) : null}
            </View>
          </View>
          {renderSearch()}
        </KeyboardAvoidingView>
      ) : tab === "home" || tab === "category" ? (
        <>
          <View style={styles.header}>
            <Text style={styles.logo}>
              Luna <Text style={{ color: C.blue }}>TV</Text>
            </Text>
            <View style={styles.headerActions}>
              {tab === "home" ? (
                <Pressable
                  style={styles.bellBtn}
                  accessibilityLabel={t("notifications")}
                  onPress={() => {
                    logFeedback("操作 首页 通知提醒 打开点击查看");
                    setNotifyDrawerOpen(true);
                  }}
                >
                  <Feather name="bell" size={20} color={C.text2} />
                </Pressable>
              ) : null}
              <Pressable style={styles.bellBtn} accessibilityLabel={t("searchAction")} accessibilityRole="button" accessibilityState={{ disabled: sourcesDomainFailed }} onPress={onSearchPress}>
                <Feather name="search" size={20} color={C.text2} />
              </Pressable>
            </View>
          </View>
          {tab === "home" ? renderHome() : renderCategory()}
        </>
      ) : tab === "watchlist" ? (
        <HubPage ctx={ctx} pool={hubPool} freshPool={freshPool} tab={hubTab} onTabChange={setHubTab} />
      ) : (
        <ProfileHome ctx={ctx} onOpenPage={setProfilePage} />
      )}
      </View>

      {!activePlayerItem ? (
      <View style={[styles.tabBar, { paddingBottom: insets.bottom + 4 }]}>
        {tabs.map((x) => (
          <Pressable
            key={x.id}
            testID={`bottom-tab-${x.id}`}
            style={styles.tabItem}
            onPress={() => { if (tabBlocked(x.id)) { onBlockedTabPress(x.id); return; } switchTab(x.id); }}
            accessibilityLabel={x.label}
            accessibilityRole="button"
            accessibilityState={{ selected: tab === x.id && !showSearch, disabled: tabBlocked(x.id) }}
          >
            <View style={styles.tabIconWrap}>
              <Ionicons
                testID={`bottom-tab-icon-${x.id}`}
                name={tab === x.id && !showSearch ? x.icon : x.iconOutline}
                size={24}
                color={tab === x.id && !showSearch ? C.tabActive : C.muted}
              />
              {x.id === "watchlist" && watchlistRenderCount > 0 ? (
                <View style={styles.tabBadge}>
                  <Text style={styles.tabBadgeText}>{watchlistRenderCount > 99 ? "99+" : watchlistRenderCount}</Text>
                </View>
              ) : null}
            </View>
            <Text style={[styles.tabLabel, tab === x.id && !showSearch ? styles.tabLabelActive : null]}>{x.label}</Text>
          </Pressable>
        ))}
      </View>
      ) : null}
      </View>

      {/* 设置子页层 */}
      {profilePage ? (
        <SubpageShell
          title={
            profilePage === "playback"
              ? t("menuPlayback")
              : profilePage === "recommend"
                ? t("menuRecommend")
                : profilePage === "language"
                  ? t("menuLanguage")
                  : profilePage === "liveSource"
                    ? t("menuLive")
                    : profilePage === "videoSource"
                      ? t("menuVideo")
                      : profilePage === "tvbox"
                        ? t("menuTvbox")
                        : profilePage === "lock"
                          ? t("menuLock")
                          : profilePage === "network"
                            ? t("menuNetwork")
                            : profilePage === "data"
                              ? t("menuData")
                              : profilePage === "feedback"
                                ? t("menuFeedback")
                                : t("menuAbout")
          }
          backLabel={t("back")}
          onBack={() => setProfilePage(null)}
        >
          {profilePage === "playback" ? (
            <PlaybackPage ctx={ctx} />
          ) : profilePage === "recommend" ? (
            <RecommendPage ctx={ctx} />
          ) : profilePage === "language" ? (
            <LanguagePage ctx={ctx} />
          ) : profilePage === "liveSource" ? (
            <LiveSourcePage ctx={ctx} />
          ) : profilePage === "videoSource" ? (
            <VideoSourcePage ctx={ctx} />
          ) : profilePage === "tvbox" ? (
            <TvboxPage ctx={ctx} />
          ) : profilePage === "lock" ? (
            <LockPage ctx={ctx} />
          ) : profilePage === "network" ? (
            <NetworkPage ctx={ctx} />
          ) : profilePage === "data" ? (
            <DataPage ctx={ctx} onFactoryReset={handleFactoryReset} />
          ) : profilePage === "feedback" ? (
            <FeedbackPage ctx={ctx} />
          ) : (
            <AboutPage ctx={ctx} />
          )}
        </SubpageShell>
      ) : null}

      {/* 详情层 */}
      {activeDetailItem ? (
        <DetailPage
          item={activeDetailItem}
          loading={detailLoadingId === activeDetailItem.id}
          failed={detailFailedId === activeDetailItem.id}
          onRetryDetail={() => openCmsDetail(activeDetailItem)}
          lang={lang}
          t={t}
          tf={tf}
          histEntry={findHistoryEntry(activeDetailItem)}
          myWatchlist={myWatchlist}
          onToggleWatchlist={toggleWatchlist}
          videoSources={videoSources}
          adultFilter={adultFilter}
          hideAdultSource={hideAdultSource}
          probes={sourceProbes}
          probe={probeSourcesByTitle}
          related={relatedFor(activeDetailItem)}
          onClose={() => { invalidateSourceSwitch(); setActiveDetailItem(null); }}
          onPlay={playItemWithDetail}
          onCastSearch={(name) => {
            setActiveDetailItem(null);
            setSearchQuery(name);
            openSearch();
          }}
          onSwitchSource={switchDetailSource}
          onOpenRelated={openCmsDetail}
          showToast={showToast}
        />
      ) : null}

      {/* 播放器层 */}
      {activePlayerItem ? (
        <PlayerPage
          item={activePlayerItem}
          launchTick={playerLaunchTick}
          resolveStartedAt={playerResolveMeta?.startedAt}
          resolveAttemptId={playerResolveMeta?.attemptId}
          selectedEpisode={selectedEpisode}
          setSelectedEpisode={setSelectedEpisode}
          lang={lang}
          t={t}
          tf={tf}
          prefs={{ autoPlay, loopSingle, quality, speed, subtitles: subtitlesOn, subtitleUrl, aspect }}
          setQuality={explicitSetter(K_PLAYBACK_SETTINGS, setQuality)}
          setSpeed={explicitSetter(K_PLAYBACK_SETTINGS, setSpeed)}
          setAspect={explicitSetter(K_PLAYBACK_SETTINGS, setAspect)}
          videoSources={videoSources}
          adultFilter={adultFilter}
          hideAdultSource={hideAdultSource}
          getHealthLedger={() => Object.fromEntries(sourceHealthRef.current)}
          probes={sourceProbes}
          probe={probeSourcesByTitle}
          resumePosition={(() => {
            if (resumeOverride && resumeOverride.itemId === activePlayerItem.id && resumeOverride.ep === selectedEpisode) {
              return resumeOverride.seconds;
            }
            const entry = findHistoryEntry(activePlayerItem);
            return entry && typeof entry.lastPositionSeconds === "number" && entry.lastPositionSeconds > 0 && entry.currentEpisode === selectedEpisode
              ? entry.lastPositionSeconds
              : 0;
          })()}
          related={relatedFor(activePlayerItem)}
          myWatchlist={myWatchlist}
          onToggleWatchlist={toggleWatchlist}
          onClose={closePlayer}
          onSwitchSource={switchPlayerSource}
          onSwitchFastest={(resumeSeconds) => switchFastestSource(activePlayerItem, selectedEpisode, resumeSeconds, "player-failed")}
          onAutoSwitch={(resumeSeconds, excludeApis) => resolvePlayback({
            item: activePlayerItem, ep: selectedEpisode, resumeSeconds,
            origin: "player-failed", mode: "auto-switch", excludeApis,
          })}
          onPlaybackError={recordPlayFailure}
          onPlaybackOk={recordPlayOk}
          switchFastestDisabled={fastestSourcePool(activePlayerItem).length === 0}
          switchFastestHidden={String(activePlayerItem.id || "").startsWith("live-") || activePlayerItem.category === "直播"}
          accessibilityHidden={!!playerSkeleton}
          onProgress={onPlayerProgress}
          onEndedMark={onPlayerEndedMark}
          onEpisodePlayed={onPlayerEpisodePlayed}
          onOpenRelated={openCmsDetail}
          onGestureHintShown={() => {
            setGestureHintCount((c) => {
              const next = c + 1;
              guardedSafeSet(K_GESTURE_HINT_COUNT, String(next));
              return next;
            });
          }}
          qosEnabled={qosEnabled}
          onQosEvent={onQosEvent}
          showToast={showToast}
        />
      ) : null}

      {/* 播放器骨架屏（全屏绝对定位，盖住首页/详情/播放器，zIndex 置顶）：
          播放意图点按后立即展示，不等取址完成；loading/failed 两态 */}
      {playerSkeleton ? (
        <PlayerSkeletonView
          key={playerSkeleton.attemptId}
          item={playerSkeleton.item}
          ep={playerSkeleton.ep}
          status={playerSkeleton.status}
          phase={playerSkeleton.phase}
          startedAt={playerSkeleton.startedAt}
          switchDisabled={fastestSourcePool(playerSkeleton.item).length === 0}
          enabledCount={videoSources.filter((x) => x.enabled).length}
          busyAction={playerSkeleton.busyAction}
          failReason={playerSkeleton.failReason}
          t={t}
          tf={tf}
          onRetry={() => onSkeletonAction("retry")}
          onSwitchFastest={() => onSkeletonAction("switch")}
          onBack={() => onSkeletonAction("back")}
          onAction={onSkeletonAction}
          onOpenSources={openSkeletonSources}
          onToggleLandscape={toggleSkeletonLandscape}
          onSelectEpisode={selectSkeletonEpisode}
          related={relatedFor(playerSkeleton.item)}
          onOpenRelated={openSkeletonRelated}
          aspect={aspect}
          onToggleAspect={toggleSkeletonAspect}
          myWatchlist={myWatchlist}
          onToggleWatchlist={toggleWatchlist}
          showToast={showToast}
        />
      ) : null}
      {/* 骨架资源抽屉：失败态控制行资源/源卡切换资源打开，手动选源
          走 resolver manual-source（与播放器资源抽屉同口径） */}
      <Sheet
        visible={skeletonSourcesOpen && !!playerSkeleton}
        title={t("sourceSheetTitle")}
        closeLabel={t("close")}
        onClose={() => setSkeletonSourcesOpen(false)}
      >
        {playerSkeleton ? (
          <SourcesSheetBody
            cur={playerSkeleton.item}
            videoSources={videoSources}
            adultFilter={adultFilter}
            hideAdultSource={hideAdultSource}
            probes={sourceProbes}
            onRetest={() => playerSkeleton.item.title && probeSourcesByTitle(playerSkeleton.item.title, true)}
            onPick={pickSkeletonSource}
            t={t}
            tf={tf}
            showToast={showToast}
          />
        ) : null}
      </Sheet>


      {/* 访问密码验证层 */}
      <Sheet visible={lockVerifyOpen} title={t("verifyAccessPwd")} closeLabel={t("close")} onClose={() => setLockVerifyOpen(false)}>
        <TextInput
          style={styles.textInputFull}
          value={lockVerifyInput}
          onChangeText={setLockVerifyInput}
          placeholder={t("accessPwd")}
          placeholderTextColor={C.muted}
          accessibilityLabel={t("accessPwd")}
          secureTextEntry
        />
        <Pressable style={styles.primaryBtn} accessibilityLabel={t("verifyAndContinue")} onPress={confirmLockVerify}><Text style={styles.primaryBtnText}>{t("verifyAndContinue")}</Text>
        </Pressable>
      </Sheet>

      {/* 通知抽屉 */}
      <Sheet visible={notifyDrawerOpen} title={t("notifyTitle")} closeLabel={t("close")} onClose={() => {
        setNotifyDrawerOpen(false);
        markNoticeRead(noticeList.map((n) => n.key));
      }}>
        {noticeList.length === 0 ? (
          <Text style={styles.noticeEmpty}>{t("notifyEmpty")}</Text>
        ) : (
          noticeList.map((n, i) => (
            <Pressable
              key={`${n.item.id}-${i}`}
              style={styles.noticeRow}
              accessibilityLabel={n.title}
              onPress={() => {
                logFeedback(`操作 通知提醒 点按打开详情: ${n.item.title}`);
                markNoticeRead([n.key]);
                setNotifyDrawerOpen(false);
                openCmsDetail(n.item);
              }}
            >
              <View style={styles.noticeMain}>
                <Text style={styles.noticeText} numberOfLines={1}>
                  {n.title}
                </Text>
                {n.body ? (
                  <Text style={styles.noticeBody} numberOfLines={1}>
                    {n.body}
                  </Text>
                ) : null}
              </View>
              {noticeReadIds.includes(n.key) ? <Text style={styles.noticeBody}>{t("noticeRead")}</Text> : null}
              <Feather name="chevron-right" size={16} color={C.muted} />
            </Pressable>
          ))
        )}
      </Sheet>

      {/* 旧 source-switch-loading 小浮层仅保留给非骨架路径的源切换（详情换源/播放器换源搜索阶段），
          与全屏骨架互斥，避免双转圈；testID 保留。骨架 loading 态的转圈同上方 player-skeleton
          内的 source-switch-loading View */}
      {/* 加载只转圈无文案（整改轮4）：源切换/豆瓣点卡浮层删「加载中」 */}
      {sourceSwitching && !playerSkeleton ? (
        <View testID="source-switch-loading" pointerEvents="none" style={styles.doubanOpening}>
          <ActivityIndicator color={C.purpleBright} />
        </View>
      ) : null}

      {toast ? (
        <View style={[styles.toast, toastLayout(windowWidth, windowHeight, insets)]}>
          <View style={[styles.toastDot, toastKind === "success" ? styles.toastDotOk : toastKind === "error" ? styles.toastDotErr : styles.toastDotInfo]} />
          <Text style={styles.toastText}>{toast}</Text>
          {toastAction ? (
            <Pressable accessibilityLabel={toastAction.label} onPress={() => { toastAction.onPress(); setToast(""); setToastAction(null); }}>
              <Text style={styles.toastActionText}>{toastAction.label}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      <Modal visible={keyStates[K_DISCLAIMER] === "ok" && !disclaimerAccepted} transparent animationType="fade" supportedOrientations={["portrait", "landscape"]}>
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
              <Pressable style={styles.primaryBtn} onPress={acceptDisclaimer}><Text style={styles.primaryBtnText}>{t("agreeContinue")}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
    </ThemeContext.Provider>
  );
}

export default function App() {
  return <SafeAreaProvider><AppContent /></SafeAreaProvider>;
}

// ---------------------------------------------------------------------------
// 分类页：chips = 「全部」+ 当前源站分类表原样（2026-12-12 Lu 确认，去固定父签）；
// 题材/年份/地区筛选从当前列表聚合、本地 AND 组合（苹果 CMS 标准无筛选参数）；
// 筛选空状态与分类空状态区分；卡片副行：无筛选时集数或年份，有筛选时「年份 · 地区」。
// ---------------------------------------------------------------------------
function CategoryBody({
  lang,
  t,
  categoryList,
  selectedCategory,
  setSelectedCategory,
  items: cmsItems,
  state: cmsState,
  classesLoading,
  classesFailed,
  hasSources,
  poolState,
  ready,
  onRetry,
  onGoConfig,
  hasMore,
  loadingMore,
  onLoadMore,
  onOpen,
  myWatchlist,
  onToggleWatchlist,
  sourceApi,
  adultFilter,
  hideAdultSource,
  fetching,
}: {
  lang: LangCode;
  t: (key: string) => string;
  categoryList: CategoryChip[];
  selectedCategory: string;
  setSelectedCategory: (c: string) => void;
  items: VideoItem[];
  state: "idle" | "loading" | "ok" | "fail";
  classesLoading?: boolean;
  classesFailed?: boolean;
  hasSources?: boolean;
  poolState?: string;
  ready?: boolean;
  onRetry: () => void;
  onGoConfig: () => void;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: (trigger?: string) => void;
  onOpen: (item: VideoItem) => void;
  myWatchlist: string[];
  onToggleWatchlist: (id: string, item?: VideoItem) => void;
  sourceApi?: string;
  adultFilter?: boolean;
  hideAdultSource?: boolean;
  fetching?: boolean;
}) {
  const C = useThemeTokens();
  const styles = useMemo(() => makeStyles(C), [C]);
  const [yearFilter, setYearFilter] = useState("");
  const [areaFilter, setAreaFilter] = useState("");
  const [genreFilter, setGenreFilter] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const currentIdentity = { categoryKey: selectedCategory, sourceApi: sourceApi || "", adultFilter: !!adultFilter, hideAdultSource: !!hideAdultSource };
  const prevRef = useRef<{ items: VideoItem[]; identity: typeof currentIdentity }>({ items: [], identity: currentIdentity });
  // 整改 M6：切签后旧 items 引用未变而类目已变时是陈旧内容，
  // 不得把 prevRef 身份刷成新类目冒充新内容；同步清旧显示
  const staleSwitch = (cmsItems || []).length > 0
    && cmsItems === prevRef.current.items
    && prevRef.current.identity.categoryKey !== selectedCategory;
  if ((cmsItems || []).length > 0 && cmsState === "ok" && !staleSwitch) prevRef.current = { items: cmsItems, identity: currentIdentity };
  const categoryBusy = cmsState === "loading" || !!classesLoading || !!fetching || staleSwitch;
  const displayBase = categoryDisplayItems({
    previous: prevRef.current.items,
    items: staleSwitch ? [] : cmsItems || [],
    loading: categoryBusy,
    failed: cmsState === "fail",
    previousIdentity: prevRef.current.identity,
    currentIdentity,
  });
  // B3-25 切不同类目清旧内容不滞留（同类目保旧）+ B3-17 垃圾过滤去重
  const displayItemsRaw = cleanDisplayItems(categorySwitchDisplay({
    prevCategory: prevRef.current.identity.categoryKey,
    nextCategory: selectedCategory,
    previous: displayBase,
    items: staleSwitch ? [] : cmsItems || [],
    loading: categoryBusy,
    failed: cmsState === "fail",
  }));
  const filterYears = [...new Set(displayItemsRaw.map((i) => String(i.year || "").trim()).filter(Boolean))].sort().reverse();
  const filterAreas = [...new Set(displayItemsRaw.map((i) => String(i.area || "").trim()).filter(Boolean))].sort();
  const filterGenres = [...new Set(displayItemsRaw.flatMap((i) => (Array.isArray(i.genre) ? i.genre : [])))].sort();
  const effYear = filterYears.includes(yearFilter) ? yearFilter : "";
  const effArea = filterAreas.includes(areaFilter) ? areaFilter : "";
  const effGenre = filterGenres.includes(genreFilter) ? genreFilter : "";
  const activeFilterCount = (effYear ? 1 : 0) + (effArea ? 1 : 0) + (effGenre ? 1 : 0);
  const hasAnyFilter = activeFilterCount > 0;
  const showFilterRows = filtersOpen || hasAnyFilter;
  const hasFilterOptions = filterYears.length >= 2 || filterAreas.length >= 2 || filterGenres.length >= 2;

  const displayItems = displayItemsRaw;
  let items = displayItems;
  if (effYear) items = items.filter((i) => String(i.year || "") === effYear);
  if (effArea) items = items.filter((i) => String(i.area || "") === effArea);
  if (effGenre) items = items.filter((i) => (Array.isArray(i.genre) ? i.genre : []).includes(effGenre));

  const filterRow = (label: string, values: string[], eff: string, set: (v: string) => void) => (
    <View style={styles.filterRow}>
      <Text style={styles.filterRowLabel}>{label}</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRowInner}>
        {["", ...values].map((v) => (
          <Pressable
            key={v || "all"}
            style={[styles.chip, eff === v ? styles.chipActive : null]}
            onPress={() => { logFeedback(`操作 分类 筛选${label}: ${v || "全部"}`); set(v); }}
            accessibilityLabel={v || catLabel(lang, "全部")}
          >
            <Text style={[styles.chipText, eff === v ? styles.chipTextActive : null]}>{v || catLabel(lang, "全部")}</Text>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );

  const header = (
    <View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
        {categoryList.map((chip) => (
          <Pressable
            key={chip.key}
            style={[styles.chip, selectedCategory === chip.key ? styles.chipActive : null]}
            accessibilityState={{ selected: selectedCategory === chip.key }}
            onPress={() => { logFeedback(`操作 分类 chip切换选择: ${chip.label}`); setSelectedCategory(chip.key); }}
            accessibilityLabel={chip.key === "全部" ? catLabel(lang, "全部") : chip.label}
          >
            <Text style={[styles.chipText, selectedCategory === chip.key ? styles.chipTextActive : null]}>{chip.key === "全部" ? catLabel(lang, "全部") : chip.label}</Text>
          </Pressable>
        ))}
      </ScrollView>
      {cmsState === "fail" && displayItems.length > 0 ? (
        <Pressable style={styles.retryBar} onPress={() => { logFeedback("操作 分类 加载失败重试点击"); onRetry(); }}>
          <Feather name="refresh-cw" size={14} color={C.purpleBright} /><Text style={styles.retryBarText}>{t("loadFailRetry")}</Text>
        </Pressable>
      ) : null}
      {classesFailed && cmsState === "ok" ? (
        <Pressable style={styles.retryBar} onPress={() => { logFeedback("操作 分类 加载失败重试点击"); onRetry(); }}>
          <Feather name="refresh-cw" size={14} color={C.purpleBright} /><Text style={styles.retryBarText}>{t("loadFailRetry")}</Text>
        </Pressable>
      ) : null}
      <View style={styles.categoryHead}>
        {cmsState === "loading" || classesLoading || fetching ? (
          <ActivityIndicator testID="category-switch-spinner" size="small" color={C.purple} />
        ) : null}
        {cmsState === "ok" && hasFilterOptions ? (
          <Pressable
            style={[styles.filterToggle, filtersOpen || hasAnyFilter ? styles.filterToggleActive : null]}
            onPress={() => { logFeedback(`操作 分类 筛选 ${filtersOpen ? "收起" : "展开打开"}点击`); setFiltersOpen((v) => !v); }}
            accessibilityLabel={t("filterToggle")}
            accessibilityState={{ expanded: filtersOpen }}
          >
            <Text style={styles.filterToggleText}>
              {t("filterToggle")}
              {activeFilterCount > 0 ? ` · ${activeFilterCount}` : ""}
            </Text>
          </Pressable>
        ) : null}
      </View>
      {cmsState === "ok" && showFilterRows && filterGenres.length >= 2 ? filterRow(t("filterGenre"), filterGenres, effGenre, setGenreFilter) : null}
      {cmsState === "ok" && showFilterRows && filterYears.length >= 2 ? filterRow(t("filterYear"), filterYears, effYear, setYearFilter) : null}
      {cmsState === "ok" && showFilterRows && filterAreas.length >= 2 ? filterRow(t("filterArea"), filterAreas, effArea, setAreaFilter) : null}
      {cmsState === "ok" && filtersOpen && hasFilterOptions ? <Text style={styles.filterScopeNote}>{t("filterScopeNote")}</Text> : null}
    </View>
  );

  const skeletonGrid = (
    <View testID="category-skeleton" style={styles.categorySkeletonGrid} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {Array.from({ length: 12 }).map((_, i) => (
        <View key={`cat-skel-${i}`} style={styles.categorySkeletonCell} />
      ))}
    </View>
  );
  const emptyView =
    ready === false || poolState === "unknown" ? (
      skeletonGrid
    ) : poolState === "all-disabled" || poolState === "all-filtered" ? (
      <View style={styles.categoryEmpty}>
        <Feather name="grid" size={36} color={C.muted} />
        <Text style={styles.categoryEmptyText}>{poolState === "all-disabled" ? t("sourceAllDisabled") : t("sourceAllFiltered")}</Text>
        <Pressable style={styles.primaryBtnSolid} onPress={onGoConfig}>
          <Text style={styles.primaryBtnText}>{poolState === "all-disabled" ? t("goEnableSource") : t("goSettings")}</Text>
        </Pressable>
      </View>
    ) : cmsState === "fail" ? (
      <FailureRow label={t("loadFailRetry")} onPress={() => { logFeedback("操作 分类 加载失败重试点击"); onRetry(); }} />
    ) : classesLoading || cmsState === "loading" || (cmsState === "idle" && hasSources) ? (
      skeletonGrid
    ) : hasAnyFilter ? (
      <View style={styles.categoryEmpty}>
        <Feather name="grid" size={36} color={C.muted} />
        <Text style={styles.categoryEmptyText}>{t("filterEmpty")}</Text>
        <Pressable
          style={styles.primaryBtnSolid}
          onPress={() => {
            logFeedback("操作 分类 清除筛选重置筛选 点击");
            setYearFilter("");
            setAreaFilter("");
            setGenreFilter("");
          }}
        >
          <Text style={styles.primaryBtnText}>{t("clearFilters")}</Text>
        </Pressable>
      </View>
    ) : (
      <View style={styles.categoryEmpty}>
        <Feather name="grid" size={36} color={C.muted} />
        <Text style={styles.categoryEmptyText}>{t("emptyCategory")}</Text>
        {hasSources ? (
          <Pressable style={styles.retryBar} onPress={() => { logFeedback("操作 分类 加载失败重试点击"); onRetry(); }}>
            <Feather name="refresh-cw" size={14} color={C.purpleBright} /><Text style={styles.retryBarText}>{t("loadFailRetry")}</Text>
          </Pressable>
        ) : (
          <Pressable style={styles.primaryBtnSolid} onPress={onGoConfig}>
            <Text style={styles.primaryBtnText}>{t("emptyBtn")}</Text>
          </Pressable>
        )}
      </View>
    );

  return (
    <FlatList
      style={styles.flex}
      data={items}
      keyExtractor={(item) => `cat-${item.id}`}
      numColumns={3}
      columnWrapperStyle={styles.gridRow}
      contentContainerStyle={styles.categoryContent}
      scrollEventThrottle={16}
      onScroll={(e) => logFeedbackThrottled("category", `操作 分类 滚动: y=${Math.round(e.nativeEvent.contentOffset.y)}`, 10000)}
      onEndReached={() => { if (hasMore && !loadingMore) onLoadMore("触底"); }}
      onEndReachedThreshold={0.5}
      ListHeaderComponent={header}
      ListEmptyComponent={emptyView}
      ListFooterComponent={
        cmsState === "ok" && items.length > 0 && hasMore ? (
          <Pressable style={styles.loadMoreBtn} onPress={() => onLoadMore("加载更多按钮点击")} accessibilityRole="button" accessibilityLabel={t("loadMore")} accessibilityState={{ disabled: loadingMore, busy: loadingMore }}>
            {loadingMore ? <ActivityIndicator size="small" color={C.purple} /> : <Text style={styles.loadMoreText}>{t("loadMore")}</Text>}
          </Pressable>
        ) : undefined
      }
      renderItem={({ item }) => (
        <PosterCard
          item={item}
          fluid
          subText={
            hasAnyFilter
              ? [item.year, item.area].filter(Boolean).join(" · ") || item.currentUpdate || ""
              : (item.currentUpdate || "").includes("集")
                ? item.currentUpdate
                : item.year || item.currentUpdate || ""
          }
          onPress={() => onOpen(item)}
          isWatchlisted={myWatchlist.includes(item.id)}
          onToggleWatchlist={onToggleWatchlist}
          toggleLabel={t(myWatchlist.includes(item.id) ? "unfollow" : "navWatchlist")}
        />
      )}
    />
  );
}

const makeStyles = (C: ThemeTokens) =>
  StyleSheet.create({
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
  bootGate: { flex: 1, backgroundColor: darkTokens.bg },
  bootBelow: { position: "absolute", top: "58%", left: 0, right: 0, alignItems: "center", gap: 18 },
  bootIcon: { position: "absolute", top: "50%", left: "50%", width: 128, height: 128, marginTop: -64, marginLeft: -64, borderRadius: 20 },
  bootLogo: { color: darkTokens.textOnMedia, fontSize: 28, fontWeight: "700" },
  bootLogoTv: { color: darkTokens.blue },
  bellBtn: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  headerActions: { flexDirection: "row", alignItems: "center" },
  textInputFull: { backgroundColor: C.surface2, borderRadius: 14, color: C.text, fontSize: 14, paddingHorizontal: 12, paddingVertical: 10, marginTop: 10, minHeight: 44 },
  noticeRow: { flexDirection: "row", alignItems: "center", paddingVertical: 12, gap: 8 },
  noticeText: { color: C.text2, fontSize: 14, flex: 1 },
  noticeMain: { flex: 1 },
  noticeBody: { color: C.muted, fontSize: 13, marginTop: 2 },
  noticeEmpty: { color: C.muted, fontSize: 14, textAlign: "center", paddingVertical: 24 },
  homeContent: { paddingBottom: 24 },
  sectionHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    marginTop: 18,
    marginBottom: 10,
  },
  sectionBar: { width: 3, height: 14, borderRadius: 2, backgroundColor: C.purple, marginRight: 8 },
  sectionTitle: { flex: 1, color: C.text, fontSize: 15, fontWeight: "600" },
  rowContent: { paddingHorizontal: 16, gap: 10, flexDirection: "row" },
  poster: { width: "100%", height: "100%" },
  posterFallback: { alignItems: "center", justifyContent: "center", backgroundColor: C.surface2 },
  // 首页骨架同构真卡（阻断2+Medium+L1）：封面+标题/副行两灰条，
  // 总高最新 168+6+16+2+16=208 同真卡（灰条高=真卡行高 16、
  // margin 同真卡 cardTitle/cardSub）不跳高，豆瓣 fluid+2/3
  // 自适应；扫光 shimmer 横扫封面，根无静态 0.6 过淡。骨架三色
  // 走 skeleton token（M3 浅色对比达标，深色等值现行）
  // 最新区固定高 254=标题行46（marginTop18+行高18+marginBottom10）
  // +卡行208，骨架/真卡同高不顶动下方豆瓣区
  latestSection: { minHeight: 254 },
  // 豆瓣 chips 骨架行：高44+marginBottom10=54 同真 chips 行，
  // pill 高44 同真 chip 触控高，左垫16/gap8 同 chipRow
  homeSkeletonChipsRow: { flexDirection: "row", paddingHorizontal: 16, gap: 8, height: 44, marginBottom: 10 },
  homeSkeletonChip: { height: 44, borderRadius: 999, backgroundColor: C.skeletonCover },
  homeSkeletonLatest: { width: 112 },
  homeSkeletonDouban: { width: "100%" },
  homeSkeletonCover: { width: 112, height: 168, borderRadius: 14, backgroundColor: C.skeletonCover },
  homeSkeletonCoverFluid: { width: "100%", aspectRatio: 2 / 3, borderRadius: 14, backgroundColor: C.skeletonCover },
  homeSkeletonBarTitle: { height: 16, borderRadius: 8, backgroundColor: C.skeletonBar, marginTop: 6, marginRight: 24 },
  homeSkeletonBarSub: { height: 16, borderRadius: 8, backgroundColor: C.skeletonBar, marginTop: 2, marginRight: 48 },
  // 扫光裁剪层只盖封面区（最新 bottom=两灰条区 40=总高208-168，
  // 豆瓣同封面比例），不盖灰条
  homeSkeletonShimmerClip: { position: "absolute", top: 0, left: 0, right: 0, bottom: 40, borderRadius: 14, overflow: "hidden" },
  homeSkeletonShimmerClipFluid: { position: "absolute", top: 0, left: 0, right: 0, aspectRatio: 2 / 3, borderRadius: 14, overflow: "hidden" },
  continueSkeletonShimmerClip: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, borderRadius: 22, overflow: "hidden" },
  skeletonShimmerWrap: { position: "absolute", top: 0, bottom: 0, left: 0, width: 60 },
  // 斜切高光条：skewX -20° 的变换矩阵（列主序 m[4]=tan(-20°)）；
  // 强度走 skeletonShimmer token（S10 浅色白 0.65 对齐深色量级）
  skeletonShimmerBar: { flex: 1, backgroundColor: C.skeletonShimmer, transform: [{ matrix: [1, 0, 0, 0, -0.364, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }] },
  continueSkeleton: { height: 134, borderRadius: 18, backgroundColor: C.skeletonCover, overflow: "hidden" },
  // 内构靠上对齐真卡 continueIn（padding12 同真卡 continueCard）
  continueSkeletonIn: { flex: 1, padding: 12 },
  continueSkeletonTitle: { height: 22, width: "70%", borderRadius: 8, backgroundColor: C.skeletonBar },
  continueSkeletonSub: { height: 18, width: "50%", borderRadius: 7, backgroundColor: C.skeletonBar, marginTop: 4 },
  continueSkeletonTrack: { height: 4, borderRadius: 2, backgroundColor: C.skeletonBar, marginTop: 8 },
  continueSkeletonBtn: { height: 44, width: 106, borderRadius: 999, backgroundColor: C.skeletonBar, marginTop: 10 },
  continuePagerContent: { flexDirection: "row", paddingHorizontal: 16, gap: 12 },
  continueSkeletonRow: { flexDirection: "row", paddingHorizontal: 16, gap: 12, overflow: "hidden" },
  continuePage: {},
  continueCard: { borderRadius: 18, overflow: "hidden", backgroundColor: C.surface2, minHeight: 132, flexDirection: "row", padding: 12, gap: 12 },
  continueImg: { width: 72, height: 108, borderRadius: 10 },
  continueShade: { display: "none" },
  continueIn: { flex: 1, minWidth: 0, justifyContent: "center" },
  // S7 显式 lineHeight 与继续骨架灰条高同源，内构总高
  // 真卡=骨架=110（标题22+4+副行18+轨8+4+10+钮44），
  // 交接时进度条/按钮位置不跳
  continueTitle: { color: C.text, fontSize: 17, lineHeight: 22, fontWeight: "700", marginBottom: 4 },
  continueSub: { color: C.text2, fontSize: 13, lineHeight: 18 },
  continueTrack: { height: 4, backgroundColor: C.surface, borderRadius: 2, marginTop: 8, marginBottom: 10 },
  continueFill: { height: 6, backgroundColor: C.blue, borderRadius: 3 },
  continueBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, backgroundColor: C.surface, borderRadius: 999, minHeight: 44, alignSelf: "flex-start", paddingHorizontal: 14 },
  continueBtnText: { color: C.text, fontSize: 14, fontWeight: "600" },
  dots: { flexDirection: "row", justifyContent: "center", gap: 6, marginTop: 10 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: C.muted },
  dotOn: { backgroundColor: C.blue, width: 14 },
  retryText: { color: C.muted, fontSize: 13, paddingHorizontal: 16 },
  chipRow: { paddingHorizontal: 16, gap: 8, flexDirection: "row", marginBottom: 10 },
  chipRowInner: { gap: 8, flexDirection: "row", paddingRight: 16 },
  chip: { backgroundColor: C.surface2, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6, minHeight: 44, justifyContent: "center" },
  chipActive: { backgroundColor: C.selected },
  chipText: { color: C.text2, fontSize: 13 },
  chipTextActive: { color: C.selectedText },
  liveCard: { width: 112, height: 84, borderRadius: 14, backgroundColor: C.surface2, padding: 8, justifyContent: "space-between", overflow: "hidden" },
  liveLogo: { width: "100%", height: 44, resizeMode: "contain" },
  liveName: { color: C.text, fontSize: 14, fontWeight: "600" },
  liveDotRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  liveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: C.textOnMedia },
  liveBadge: {
    position: "absolute",
    top: 6,
    right: 6,
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    backgroundColor: C.red,
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 2,
  },
  liveBadgeText: { color: C.textOnMedia, fontSize: 11, fontWeight: "700" },
  liveSub: { color: C.muted, fontSize: 11, flex: 1 },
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
  emptyTitle: { color: C.text, fontSize: 17, fontWeight: "600", textAlign: "center" },
  emptyDesc: { color: C.muted, fontSize: 13, textAlign: "center", marginTop: 8 },
  primaryBtn: { backgroundColor: C.purple, borderRadius: 999, overflow: "hidden", paddingHorizontal: 20, paddingVertical: 12, marginTop: 16, minHeight: 44, justifyContent: "center" },
  primaryBtnText: { color: C.onPurple, fontSize: 14, fontWeight: "600" },
  secondaryBtn: { backgroundColor: C.surface2, borderRadius: 999, paddingHorizontal: 20, paddingVertical: 12, marginTop: 16, minHeight: 44, justifyContent: "center" },
  secondaryBtnText: { color: C.text2, fontSize: 14, fontWeight: "600" },
  tabBar: {
    flexDirection: "row",
    borderTopWidth: 1,
    borderTopColor: C.border,
    backgroundColor: C.tabBarBg,
    paddingBottom: 4,
  },
  tabItem: { flex: 1, alignItems: "center", paddingVertical: 6, minHeight: 44 },
  tabIconWrap: { position: "relative" },
  tabBadge: {
    position: "absolute",
    top: -4,
    right: -10,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: C.red,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 4,
  },
  tabBadgeText: { color: C.textOnMedia, fontSize: 11, fontWeight: "700" },
  tabLabel: { color: C.muted, fontSize: 11, marginTop: 2 },
  tabLabelActive: { color: C.tabActive },
  viewAllBtn: { paddingHorizontal: 8, minHeight: 44, justifyContent: "center" },
  viewAllText: { color: C.muted, fontSize: 13 },
  toast: {
    position: "absolute",
    left: 24,
    right: 24,
    bottom: 80,
    backgroundColor: C.toastBg,
    borderRadius: 999,
    paddingVertical: 10,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  toastText: { color: C.toastText, fontSize: 13, flexShrink: 1 },
  toastActionText: { color: C.purpleBright, fontSize: 14, fontWeight: "700", paddingHorizontal: 8 },
  doubanOpening: {
    position: "absolute",
    top: "45%",
    alignSelf: "center",
    backgroundColor: C.toastBg,
    borderRadius: 999,
    paddingVertical: 10,
    paddingHorizontal: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  toastDot: { width: 8, height: 8, borderRadius: 4 },
  toastDotOk: { backgroundColor: C.toastOk },
  toastDotErr: { backgroundColor: C.toastErr },
  toastDotInfo: { backgroundColor: C.toastInfo },
  modalShade: { flex: 1, backgroundColor: C.shade, alignItems: "center", justifyContent: "center", padding: 24 },
  modalCard: { width: "100%", maxWidth: 560, maxHeight: "92%", backgroundColor: C.surface, borderRadius: 16, padding: 20 },
  modalTitle: { color: C.text, fontSize: 17, fontWeight: "700", marginBottom: 12 },
  modalBody: { marginBottom: 8 },
  modalText: { color: C.text2, fontSize: 13, lineHeight: 20, marginBottom: 8 },
  modalActions: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 8 },
  modalExit: { color: C.muted, fontSize: 14, paddingHorizontal: 12, paddingVertical: 14 },
  // ---- 分类页 ----
  categoryContent: { paddingBottom: 24 },
  // B3-25 筛选钮位置固定：头区恒高 44，loading 转圈/筛选钮不跳位
  categoryHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    marginTop: 6,
    marginBottom: 10,
    minHeight: 44,
  },
  filterToggle: { backgroundColor: C.surface2, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
  filterToggleActive: { backgroundColor: C.selected },
  filterToggleText: { color: C.text2, fontSize: 13 },
  filterRow: { flexDirection: "row", alignItems: "center", paddingLeft: 16, marginBottom: 8 },
  filterRowLabel: { color: C.muted, fontSize: 13, marginRight: 8 },
  filterScopeNote: { color: C.muted, fontSize: 13, paddingHorizontal: 16, marginBottom: 8 },
  gridRow: { paddingHorizontal: 16, gap: 10, marginBottom: 14 },
  categorySkeletonGrid: { flexDirection: "row", flexWrap: "wrap", paddingHorizontal: 11 },
  categorySkeletonCell: { width: "31%", aspectRatio: 2 / 3, borderRadius: 14, backgroundColor: C.skeletonCover, marginHorizontal: "1%", marginBottom: 14 },
  retryBar: {
    marginHorizontal: 16,
    marginTop: 48,
    backgroundColor: C.surface2,
    borderRadius: 14,
    paddingVertical: 12,
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "center",
    gap: 6,
  },
  retryBarText: { color: C.text2, fontSize: 14 },
  categoryEmpty: { alignItems: "center", marginTop: 64, paddingHorizontal: 32 },
  categoryEmptyText: { color: C.muted, fontSize: 14, textAlign: "center" },
  loadMoreBtn: {
    marginHorizontal: 16,
    marginTop: 4,
    backgroundColor: C.surface2,
    borderRadius: 999,
    paddingVertical: 12,
    alignItems: "center",
    minHeight: 44,
    justifyContent: "center",
  },
  loadMoreText: { color: C.text2, fontSize: 14 },
  // ---- 搜索页 ----
  searchBarRow: { flexDirection: "row", alignItems: "center", paddingHorizontal: 8, paddingTop: 8, paddingBottom: 4 },
  searchBack: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  searchField: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: C.surface2,
    borderRadius: 999,
    paddingHorizontal: 12,
    marginRight: 8,
  },
  searchInput: { flex: 1, color: C.text, fontSize: 15, paddingVertical: 10 },
  searchClearX: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  searchPanel: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 24 },
  searchPanelSection: { marginBottom: 20 },
  searchPanelHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  searchPanelTitle: { color: C.text, fontSize: 15, fontWeight: "600", marginBottom: 10 },
  searchClearBtn: { color: C.muted, fontSize: 13, paddingVertical: 12, paddingHorizontal: 8 },
  searchChipWrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  searchChip: { backgroundColor: C.surface2, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 10, maxWidth: "88%", minHeight: 44, justifyContent: "center" },
  searchChipText: { color: C.text2, fontSize: 13 },
  searchChipTime: { color: C.muted, fontSize: 11 },
  searchClearHit: { minHeight: 44, justifyContent: "center" },
  searchHistRow: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 48 },
  searchHistMain: { flex: 1, minHeight: 44, justifyContent: "center" },
  searchHistText: { color: C.text, fontSize: 14 },
  searchHistIconBtn: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  searchResultsContent: { paddingBottom: 24 },
  searchRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 8, minHeight: 97 },
  searchThumb: { width: 54, height: 81, borderRadius: 8, overflow: "hidden", backgroundColor: C.surface2 },
  searchThumbImg: { width: 54, height: 81 },
  searchThumbFallback: { alignItems: "center", justifyContent: "center", backgroundColor: C.surface2 },
  searchThumbFallbackText: { color: C.purpleBright, fontSize: 18 },
  searchRowMain: { flex: 1, minWidth: 0 },
  searchRowTitle: { color: C.text, fontSize: 16, fontWeight: "600" },
  searchRowSub: { color: C.text2, fontSize: 13, marginTop: 4 },
  searchResultsHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    marginTop: 14,
    marginBottom: 10,
  },
  // 长关键词左单行截断可收缩，右侧计数不被挤压
  searchResultsTitle: { color: C.text, fontSize: 17, fontWeight: "700", flex: 1, flexShrink: 1 },
  searchResultsQuery: { color: C.text },
  searchSpinnerWrap: { alignItems: "center", paddingVertical: 16 },
  searchContinueWrap: { alignItems: "center", paddingVertical: 8 },
  primaryBtnSolid: { backgroundColor: C.purple, borderRadius: 999, paddingHorizontal: 20, paddingVertical: 12, alignItems: "center", marginTop: 16 },
  searchFailBanner: { alignItems: "center", paddingHorizontal: 16, marginBottom: 12 },
  searchFailBannerText: { color: C.muted, fontSize: 13, textAlign: "center" },
  searchEmpty: { alignItems: "center", marginTop: 64, paddingHorizontal: 32 },
  searchEmptyMark: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: C.surface2,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 16,
  },
  searchEmptyTitle: { color: C.text, fontSize: 15, fontWeight: "600", textAlign: "center" },
  searchEmptyDesc: { color: C.muted, fontSize: 13, textAlign: "center", marginTop: 8 },
  doubanSkeletonWrap: { width: 112 },
  doubanSkeletonCard: { width: 112, height: 168, borderRadius: 14, backgroundColor: C.skeletonCover },
  doubanCardWrap: { position: "relative" },
  doubanTapSpinnerWrap: { position: "absolute", left: 0, right: 0, top: 0, height: 168, alignItems: "center", justifyContent: "center" },
  continueSection: { paddingTop: 4 },
});
