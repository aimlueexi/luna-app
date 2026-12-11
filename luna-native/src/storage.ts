// 本地持久化：AsyncStorage 适配层（移植自 luna-prototype 的 localStorage 同步接口，
// 改为异步；存储键沿用原型的 luna-* 键名，保证导入导出格式兼容）。

import AsyncStorage from "@react-native-async-storage/async-storage";

// ---------------------------------------------------------------------------
// 本地持久化 key 常量表（与 luna-prototype / Luna TV 一致，全部 luna-* key）
// ---------------------------------------------------------------------------
export const K_ACCESS_LOCK = "luna-access-lock";
export const K_CMS_CLASSES = "luna-cms-classes";
export const K_AUTO_SKIP = "luna-auto-skip-segments";
export const K_DISCLAIMER = "luna-disclaimer-accepted";
export const K_DOUBAN_DISPLAY_TYPE = "luna-douban-display-type";
export const K_DOUBAN_ENDPOINT = "luna-douban-endpoint";
export const K_DOUBAN_MOVIE_TAGS = "luna-douban-movie-tags";
export const K_DOUBAN_TV_TAGS = "luna-douban-tv-tags";
export const K_GESTURE_HINT_COUNT = "luna-gesture-hint-count";
export const K_IMPORTED_ITEMS = "luna-imported-items";
export const K_LIVE_FAVORITES = "luna-live-favorites";
export const K_LIVE_RECENT = "luna-live-recent";
export const K_LIVE_SOURCES = "luna-live-sources";
export const K_NETWORK_PROXY = "luna-network-proxy";
export const K_QOS_ENABLED = "luna-qos-enabled";
export const K_QOS_STATS = "luna-qos-stats";
export const K_RECENT_SUBTITLE_URLS = "luna-recent-subtitle-urls";
export const K_RECOMMEND_SETTINGS = "luna-recommend-settings";
export const K_SEARCH_HISTORY = "luna-search-history";
export const K_TVBOX_SUBS = "luna-tvbox-subs";
export const K_VIDEO_SOURCES = "luna-video-sources";
export const K_WATCH_HISTORY = "luna-watch-history";
export const K_WATCHLIST = "luna-watchlist";
export const K_PLAYBACK_SETTINGS = "luna-playback-settings";
export const K_THEME_MODE = "luna-theme-mode";
export const K_SUBTITLE_URL = "luna-subtitle-url";
export const LANG_STORAGE_KEY = "luna-language";
export const APP_VERSION = "1.0";

// 旧版本预置演示条目的 id 集合（历史/追剧 loader 共用过滤）
export const DEMO_IDS = new Set([
  "hero-1", "hero-2", "hero-3", "hero-4", "hero-5", "hero-6",
  "cw-1", "cw-2", "cw-3",
  "tr-1", "tr-2", "tr-3", "tr-4", "tr-5", "tr-6", "tr-7", "tr-8", "tr-9", "tr-10",
]);

// 存储写失败提示：首次失败时经 handler 弹一次 Toast，避免静默丢数据
let storageFailHandler: (() => void) | null = null;
let storageFailNotified = false;
export const setStorageFailHandler = (fn: (() => void) | null) => {
  storageFailHandler = fn;
};

// 安全写入：写失败统一在这里吞掉，避免 effect 里抛错白屏
export const safeSet = async (key: string, value: string): Promise<void> => {
  try {
    await AsyncStorage.setItem(key, value);
  } catch {
    if (!storageFailNotified) {
      storageFailNotified = true;
      if (storageFailHandler) storageFailHandler();
    }
  }
};

export const getItem = async (key: string): Promise<string | null> => {
  try {
    return await AsyncStorage.getItem(key);
  } catch {
    return null;
  }
};

export const removeItem = async (key: string): Promise<void> => {
  try {
    await AsyncStorage.removeItem(key);
  } catch {
    /* 删除失败时静默 */
  }
};

// 读取 JSON 数组：try/catch + Array.isArray 校验，坏数据回空数组
export const loadJsonArray = async (key: string): Promise<any[]> => {
  try {
    const v = await AsyncStorage.getItem(key);
    if (v) {
      const p = JSON.parse(v);
      if (Array.isArray(p)) return p;
    }
  } catch {
    /* 读取失败时静默 */
  }
  return [];
};

// 播放偏好读取：字段类型校验，坏数据回默认值
export type PlaybackPrefs = {
  autoPlay: boolean;
  subtitles: boolean;
  quality: string;
  loopSingle: boolean;
  speed: number;
};
export const loadPlaybackPrefs = async (): Promise<PlaybackPrefs> => {
  const dflt: PlaybackPrefs = { autoPlay: false, subtitles: true, quality: "1080P", loopSingle: false, speed: 1.0 };
  try {
    const v = await AsyncStorage.getItem(K_PLAYBACK_SETTINGS);
    if (v) {
      const p = JSON.parse(v);
      if (p && typeof p === "object")
        return {
          autoPlay: typeof p.autoPlay === "boolean" ? p.autoPlay : dflt.autoPlay,
          subtitles: typeof p.subtitles === "boolean" ? p.subtitles : dflt.subtitles,
          quality: typeof p.quality === "string" ? p.quality : dflt.quality,
          loopSingle: typeof p.loopSingle === "boolean" ? p.loopSingle : dflt.loopSingle,
          speed: typeof p.speed === "number" && p.speed > 0 ? p.speed : dflt.speed,
        };
    }
  } catch {
    /* 读取失败时静默 */
  }
  return dflt;
};
