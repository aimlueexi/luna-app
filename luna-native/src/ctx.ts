// App 与追剧/设置各页共享的上下文（状态 + setter + 回调）。
// 字段与 luna-prototype 的组件内 state 一一对应，存储键不变。

import type { LangCode, LangSetting } from "./i18n";
import type { LiveChannel, LiveSource, QosStats, VideoItem, VideoSource } from "./data";
import type { ResolvedTheme, ThemeTokens } from "./theme";

// ts：双键（主键/备份）版本时间戳，水合时新者胜；旧版无 ts 视为 0
export type NetworkProxy = { general: string; hls: string; auth: boolean; ts?: number };
export type TvboxSub = { id: string; url: string; name: string; addedAt: string };
export type AdRule = { content: string; type: string; enabled: boolean };

export type AppCtx = {
  // 存储水合是否完成；false（品牌门 3 秒兜底放行后）时各页不得下
  // 无数据/计数为零等假结论。未传视为已水合（组件夹具/独立渲染）。
  ready?: boolean;
  hydrated?: boolean;
  lang: LangCode;
  t: (key: string) => string;
  tf: (key: string, vars: Record<string, any>) => string;
  showToast: (msg: string, kind?: "success" | "error" | "info", action?: { label: string; onPress: () => void }) => void;
  // 通知铃铛（所有 Tab 页眉显示，对齐参考版）
  openNotifications: () => void;
  noticeCount: number;

  // 源
  videoSources: VideoSource[];
  setVideoSources: (v: VideoSource[] | ((p: VideoSource[]) => VideoSource[])) => void;
  liveSources: LiveSource[];
  setLiveSources: (v: LiveSource[] | ((p: LiveSource[]) => LiveSource[])) => void;
  liveChannels: Record<string, LiveChannel[]>;
  setLiveChannels: (v: Record<string, LiveChannel[]> | ((p: Record<string, LiveChannel[]>) => Record<string, LiveChannel[]>)) => void;

  // 用户数据
  watchHistory: VideoItem[];
  setWatchHistory: (v: VideoItem[] | ((p: VideoItem[]) => VideoItem[])) => void;
  myWatchlist: string[];
  setMyWatchlist: (v: string[] | ((p: string[]) => string[])) => void;
  // 第二批追剧主动查集（可选：夹具/旧调用方不传时 Hub 回落 freshPool 口径）
  watchlistEntries?: { id: string; snapshotEpisodes: number; addedAt: number; sourceApi?: string; lastKnownEpisodes?: number; lastHasUpdate?: boolean }[];
  setWatchlistEntries?: (v: { id: string; snapshotEpisodes: number; addedAt: number; sourceApi?: string; lastKnownEpisodes?: number; lastHasUpdate?: boolean }[] | ((p: { id: string; snapshotEpisodes: number; addedAt: number; sourceApi?: string; lastKnownEpisodes?: number; lastHasUpdate?: boolean }[]) => { id: string; snapshotEpisodes: number; addedAt: number; sourceApi?: string; lastKnownEpisodes?: number; lastHasUpdate?: boolean }[])) => void;
  watchlistChecking?: boolean;
  watchlistStates?: Record<string, { hasUpdate: boolean; currentEpisodes: number }>;
  onCheckWatchlist?: () => void;
  importedItems: any[];
  setImportedItems: (v: any[] | ((p: any[]) => any[])) => void;
  searchHistory: { keyword: string; searchedAt: number }[];
  setSearchHistory: (v: { keyword: string; searchedAt: number }[] | ((p: { keyword: string; searchedAt: number }[]) => { keyword: string; searchedAt: number }[])) => void;
  liveFavorites: any[];
  setLiveFavorites: (v: any[] | ((p: any[]) => any[])) => void;
  liveRecent: any[];
  setLiveRecent: (v: any[] | ((p: any[]) => any[])) => void;

  // 播放偏好
  autoPlay: boolean;
  setAutoPlay: (v: boolean) => void;
  loopSingle: boolean;
  setLoopSingle: (v: boolean) => void;
  quality: string;
  setQuality: (v: string) => void;
  speed: number;
  setSpeed: (v: number) => void;
  subtitlesOn: boolean;
  setSubtitlesOn: (v: boolean) => void;
  subtitleUrl: string;
  setSubtitleUrl: (v: string) => void;
  recentSubtitleUrls: string[];
  setRecentSubtitleUrls: (v: string[] | ((p: string[]) => string[])) => void;
  themeMode: "system" | "light" | "dark";
  setThemeMode: (v: "system" | "light" | "dark") => void;
  // 批次 5：解析后的实际主题 + token（页面经 ctx 取色，叶子组件经 ThemeContext）
  resolvedTheme: ResolvedTheme;
  theme: ThemeTokens;
  autoSkip: boolean;
  setAutoSkip: (v: boolean) => void;

  // 推荐与过滤（adFilter/filterRules 原生端只存数据不设开关，导入导出保留兼容）
  recommendOn: boolean;
  setRecommendOn: (v: boolean) => void;
  adultFilter: boolean;
  setAdultFilter: (v: boolean) => void;
  hideAdultSource: boolean;
  setHideAdultSource: (v: boolean) => void;
  adFilter: boolean;
  setAdFilter: (v: boolean) => void;
  filterRules: AdRule[];
  setFilterRules: (v: AdRule[] | ((p: AdRule[]) => AdRule[])) => void;
  doubanEndpoint: string;
  setDoubanEndpoint: (v: string) => void;
  doubanDisplayType: "movie" | "tv";
  setDoubanDisplayType: (v: "movie" | "tv") => void;
  doubanMovieTags: string[];
  setDoubanMovieTags: (v: string[] | ((p: string[]) => string[])) => void;
  doubanTvTags: string[];
  setDoubanTvTags: (v: string[] | ((p: string[]) => string[])) => void;

  // 网络与代理
  networkProxy: NetworkProxy;
  setNetworkProxy: (v: NetworkProxy) => void;

  // 访问保护
  lockHash: string | null;
  setLockHash: (v: string | null) => void;
  requireUnlock: (action: () => void) => void;

  // QoS
  qosEnabled: boolean;
  setQosEnabled: (v: boolean) => void;
  qosStats: QosStats;
  setQosStats: (v: QosStats | ((p: QosStats) => QosStats)) => void;

  // TVBox 订阅
  tvboxSubs: TvboxSub[];
  setTvboxSubs: (v: TvboxSub[] | ((p: TvboxSub[]) => TvboxSub[])) => void;

  // 语言
  langSetting: LangSetting;
  setLangSetting: (v: LangSetting) => void;

  // 跳转/播放回调
  openCmsDetail: (item: VideoItem) => void;
  playItemWithDetail: (item: VideoItem, ep: number) => void;
  playLiveChannel: (ch: LiveChannel & { sourceId?: string; sourceName?: string }) => void;
  playLiveSource: (s: LiveSource) => void;
  goHome: () => void;
};
