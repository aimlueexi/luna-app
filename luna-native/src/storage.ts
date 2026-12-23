// 本地持久化：AsyncStorage 适配层（移植自 luna-prototype 的 localStorage 同步接口，
// 改为异步；存储键沿用原型的 luna-* 键名，保证导入导出格式兼容）。

import AsyncStorage from "@react-native-async-storage/async-storage";
import { canBeDefaultSource, type LiveSource, type VideoItem, type VideoSource } from "./data";

// ---------------------------------------------------------------------------
// 本地持久化 key 常量表（与 luna-prototype / Luna TV 一致，全部 luna-* key）
// ---------------------------------------------------------------------------
export const K_ACCESS_LOCK = "luna-access-lock";
export const K_CMS_CLASSES = "luna-cms-classes";
export const K_LATEST_CACHE = "luna-latest-cache";
export const K_SOURCE_HEALTH = "luna-source-health";
export const K_CATEGORY_CACHE = "luna-category-cache";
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
export const K_NETWORK_PROXY_BACKUP = "luna-network-proxy-backup";
export const K_SOURCE_ROUTES = "luna-source-routes";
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

// 安全写入：写失败统一在这里吞掉，避免 effect 里抛错白屏；
// 返回成败供显式保存（如代理）给用户明确提示，不假报成功
export const safeSet = async (key: string, value: string): Promise<boolean> => {
  try {
    await AsyncStorage.setItem(key, value);
    return true;
  } catch {
    if (!storageFailNotified) {
      storageFailNotified = true;
      if (storageFailHandler) storageFailHandler();
    }
    return false;
  }
};

// 代理双键信封（第四轮 Medium）：{v:2, ts, general, hls, auth} 平铺，
// 水合按 ts 判新旧（部分写失败时旧备份不盖新主键、新备份能救旧主键）；
// 旧版无 v/ts 的平铺对象兼容读，ts 视为 0。ts 单调递增防同毫秒乱序。
let lastProxyTs = 0;
export const nextProxyTs = (): number => {
  lastProxyTs = Math.max(Date.now(), lastProxyTs + 1);
  return lastProxyTs;
};
export type StoredNetworkProxy = { general: string; hls: string; auth: boolean; ts: number };
export const serializeNetworkProxy = (p: { general: string; hls: string; auth: boolean; ts?: number }): string =>
  JSON.stringify({ v: 2, ts: typeof p.ts === "number" && p.ts > 0 ? p.ts : 0, general: p.general, hls: p.hls, auth: p.auth === true });
export const parseNetworkProxy = (raw: string | null): StoredNetworkProxy | null => {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw);
    if (!p || typeof p !== "object" || Array.isArray(p)) return null;
    if (typeof p.general !== "string" && typeof p.hls !== "string") return null;
    const ts = typeof p.ts === "number" && Number.isFinite(p.ts) && p.ts > 0 ? p.ts : 0;
    if (ts > lastProxyTs) lastProxyTs = ts;
    return {
      general: typeof p.general === "string" ? p.general : "",
      hls: typeof p.hls === "string" ? p.hls : "",
      auth: p.auth === true,
      ts,
    };
  } catch {
    return null;
  }
};

export const getItem = async (key: string): Promise<string | null> => {
  try {
    return await AsyncStorage.getItem(key);
  } catch {
    return null;
  }
};

// 带成败的读取（审查 M8 水合守卫）：区分「没存过」(ok+null) 与
// 「读失败」(ok=false)，读失败的键禁止默认值回写覆盖已存数据
export type ReadResult = { value: string | null; ok: boolean };
export const readItem = async (key: string): Promise<ReadResult> => {
  try {
    return { value: await AsyncStorage.getItem(key), ok: true };
  } catch {
    return { value: null, ok: false };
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

// 带成败的数组读取：仅存储读失败 ok=false（水合守卫拦默认回写）；
// 坏 JSON/非数组回空且 ok=true，允许默认覆盖坏数据自愈
export const loadJsonArrayResult = async (key: string): Promise<{ value: any[]; ok: boolean }> => {
  let v: string | null;
  try {
    v = await AsyncStorage.getItem(key);
  } catch {
    return { value: [], ok: false };
  }
  if (!v) return { value: [], ok: true };
  try {
    const p = JSON.parse(v);
    return { value: Array.isArray(p) ? p : [], ok: true };
  } catch {
    return { value: [], ok: true };
  }
};

// 播放偏好读取：字段类型校验，坏数据回默认值
export type PlaybackPrefs = {
  autoPlay: boolean;
  subtitles: boolean;
  quality: string;
  loopSingle: boolean;
  speed: number;
  aspect: "fit" | "fill";
};
export const loadPlaybackPrefs = async (): Promise<PlaybackPrefs> => {
  return (await loadPlaybackPrefsResult()).value;
};
export const loadPlaybackPrefsResult = async (): Promise<{ value: PlaybackPrefs; ok: boolean }> => {
  const dflt: PlaybackPrefs = { autoPlay: false, subtitles: true, quality: "1080P", loopSingle: false, speed: 1.0, aspect: "fit" };
  let v: string | null;
  try {
    v = await AsyncStorage.getItem(K_PLAYBACK_SETTINGS);
  } catch {
    return { value: dflt, ok: false };
  }
  try {
    if (!v) return { value: dflt, ok: true };
    const p = JSON.parse(v);
    if (p && typeof p === "object")
      return {
        ok: true,
        value: {
          autoPlay: typeof p.autoPlay === "boolean" ? p.autoPlay : dflt.autoPlay,
          subtitles: typeof p.subtitles === "boolean" ? p.subtitles : dflt.subtitles,
          quality: typeof p.quality === "string" ? p.quality : dflt.quality,
          loopSingle: typeof p.loopSingle === "boolean" ? p.loopSingle : dflt.loopSingle,
          speed: typeof p.speed === "number" && p.speed > 0 ? p.speed : dflt.speed,
          aspect: p.aspect === "fill" ? "fill" : "fit",
        },
      };
    return { value: dflt, ok: true };
  } catch {
    return { value: dflt, ok: true };
  }
};

// ---------------------------------------------------------------------------
// 存量数据净化（纯函数）：启动加载/导入落盘前统一过一遍，坏条目丢弃、字段强制类型，
// 避免旧版本/手改/导入的脏数据让列表渲染与播放逻辑拿到错类型。输入任意形状，
// 非数组一律回空数组；不做 DEMO id 过滤（仍由 App 加载侧负责）。
// ---------------------------------------------------------------------------

const isRecord = (v: any): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
const strField = (v: any): string => (typeof v === "string" ? v.trim() : "");
// 只认 http(s) 绝对地址（trim 后）；无 scheme/相对路径/ftp 等一律无效
const httpUrlField = (v: any): string => {
  const u = strField(v);
  if (!/^https?:\/\/\S+$/i.test(u)) return "";
  try {
    return new URL(u).hostname ? u : "";
  } catch {
    return "";
  }
};
const finiteNum = (v: any): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

// 视频源：api 必须 http(s) 否则丢；按 api 去重（保首条）；id 缺失按 api 生成
// （确定性，重复净化不漂移）；name 缺失回落 api；enabled 仅显式 false 才停用；
// 未知字段保留。默认互斥（CR-20261219 存量迁移+L4）：无效默认（http/
// 成人/停用/测试）清 flag，多默认时有效默认胜出只留一个；无有效默认但
// 有无效默认时补首个可为默认的 https 源，无可用则无默认、不补 http。源不删。
export function sanitizeVideoSources(raw: unknown): VideoSource[] {
  if (!Array.isArray(raw)) return [];
  const seenApi = new Set<string>();
  const seenId = new Set<string>();
  const out: VideoSource[] = [];
  let validDefault: VideoSource | null = null;
  let hadInvalidDefault = false;
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const api = httpUrlField(entry.api);
    if (!api || seenApi.has(api)) continue;
    // L-D：存量重复 id（trim 后同 id、api 不同）去重保首条，后条丢弃，
    // 防 id 键控的探活/选中/默认判定互相串扰
    const id = strField(entry.id) || `video-${api}`;
    if (seenId.has(id)) continue;
    seenApi.add(api);
    seenId.add(id);
    const clean: VideoSource = {
      ...entry,
      id,
      name: strField(entry.name) || api,
      api,
      detailUrl: httpUrlField(entry.detailUrl),
      enabled: entry.enabled !== false,
      isDefault: false,
      isAdult: entry.isAdult === true,
    };
    if (entry.isDefault === true) {
      // L4：多默认时有效默认（启用 https 非成人非测试）胜出，首个无效
      // https 默认（成人/停用/测试）不得压住后面的有效默认
      if (canBeDefaultSource(clean)) {
        if (!validDefault) validDefault = clean;
      } else {
        hadInvalidDefault = true;
      }
    }
    out.push(clean);
  }
  if (validDefault) validDefault.isDefault = true;
  else if (hadInvalidDefault) {
    const pick = out.find((s) => canBeDefaultSource(s));
    if (pick) pick.isDefault = true;
  }
  return out;
}

// 直播源：m3u 必须 http(s) 否则丢；按 m3u 去重（保首条）；id 缺失按 m3u 生成；
// name 缺失回落 m3u；enabled 仅显式 false 才停用；epg 非 http(s) 清空；
// channelCount/channelState 错类型时移除（不留假状态）。
export function sanitizeLiveSources(raw: unknown): LiveSource[] {
  if (!Array.isArray(raw)) return [];
  const seenM3u = new Set<string>();
  const out: LiveSource[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const m3u = httpUrlField(entry.m3u);
    if (!m3u || seenM3u.has(m3u)) continue;
    seenM3u.add(m3u);
    const clean: LiveSource = {
      ...entry,
      id: strField(entry.id) || `live-${m3u}`,
      name: strField(entry.name) || m3u,
      m3u,
      epg: httpUrlField(entry.epg),
      enabled: entry.enabled !== false,
    };
    const count = finiteNum(entry.channelCount);
    if (count !== null && count >= 0) clean.channelCount = Math.floor(count);
    else delete clean.channelCount;
    if (entry.channelState === "loading" || entry.channelState === "ok" || entry.channelState === "fail")
      clean.channelState = entry.channelState;
    else delete clean.channelState;
    out.push(clean);
  }
  return out;
}

// 观看历史：无有效 id 的条目丢弃，按 id 去重（保首条）后封顶 50 条；
// progress 强制数值并 clamp 0–100（错类型/NaN 回 0）；episodes/currentEpisode
// 强制整数且 >=1；watchedAt/lastPositionSeconds 强制非负数值；
// 字符串字段错类型回 ""；数组字段只留 string（trim 后去空，
// episodeUrls/episodeNames 豁免去空保空位集号，见函数内）；
// progress<=0 时清 timeLeft（切集/重播后旧剩余时间不可信，副行按刚刚开始派生）。
export function sanitizeWatchHistory(raw: unknown): VideoItem[] {
  if (!Array.isArray(raw)) return [];
  const seenId = new Set<string>();
  const out: VideoItem[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const id = strField(entry.id);
    if (!id || seenId.has(id)) continue;
    seenId.add(id);
    const progressRaw = finiteNum(entry.progress);
    const progress = progressRaw === null ? 0 : Math.min(100, Math.max(0, progressRaw));
    const epField = (v: any) => {
      const n = finiteNum(v);
      return n === null ? 1 : Math.max(1, Math.floor(n));
    };
    const nonNeg = (v: any) => {
      const n = finiteNum(v);
      return n === null || n < 0 ? 0 : n;
    };
    const clean: VideoItem = { ...entry, id, title: strField(entry.title), poster: strField(entry.poster) };
    // 数组字段只留 string（genre/cast 及未知数组字段 trim 去空）；
    // episodeUrls/episodeNames 豁免去空——空位是集号坐标（Low2，
    // parseCmsPlayUrl 混合组云播集清地址留空位），过滤压缩会使
    // 水合后 ep 索引错位。集表只做逐位净化：string trim、非
    // string 变空位占位，位置不变。终审新 Low②：缺失集表不强制
    // []——缺失/undefined/脏类型一律删键保缺失，names-only 保
    // 集名、urls-only 不凭空生 names=[]。
    for (const [k, v] of Object.entries(clean)) {
      if (k === "episodeUrls" || k === "episodeNames") continue;
      if (Array.isArray(v)) clean[k] = v.filter((x) => typeof x === "string" && x.trim()).map((x: string) => x.trim());
    }
    for (const k of ["episodeUrls", "episodeNames"]) {
      if (Array.isArray(clean[k])) {
        clean[k] = clean[k].map((x: any) => (typeof x === "string" ? x.trim() : ""));
      } else {
        delete clean[k];
      }
    }
    for (const k of ["genre", "cast"]) {
      if (!Array.isArray(clean[k])) clean[k] = [];
    }
    for (const k of [
      "category", "rating", "year", "currentUpdate", "description", "director", "area", "lang",
      "videoUrl", "cmsId", "cmsSourceApi", "cmsSourceName", "cmsDetailUrl",
    ]) {
      if (k in clean) clean[k] = strField(clean[k]);
    }
    clean.progress = progress;
    clean.episodes = epField(entry.episodes);
    clean.currentEpisode = epField(entry.currentEpisode);
    clean.watchedAt = nonNeg(entry.watchedAt);
    clean.lastPositionSeconds = nonNeg(entry.lastPositionSeconds);
    clean.timeLeft = progress <= 0 ? "" : strField(entry.timeLeft);
    out.push(clean);
    if (out.length >= 50) break;
  }
  return out;
}

// 追剧 id 列表：只留非空字符串（兼容旧版对象数组 {id}），trim、去空、去重（保序）。
export function sanitizeWatchlistIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    const id = typeof entry === "string" ? entry.trim() : isRecord(entry) ? strField(entry.id) : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}
