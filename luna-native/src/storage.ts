// 本地持久化：AsyncStorage 适配层（移植自 luna-prototype 的 localStorage 同步接口，
// 改为异步；存储键沿用原型的 luna-* 键名，保证导入导出格式兼容）。

import AsyncStorage from "@react-native-async-storage/async-storage";
import { canBeDefaultSource, parseCmsPlayUrl, type LiveSource, type VideoItem, type VideoSource } from "./data";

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
// 「读失败」(ok=false)，读失败的键禁止默认值回写覆盖已存数据。
// 第六批⑤：失败透出原因原文（name/message 截断 120 字符）+耗时，
// 水合日志先记原因再自愈，不再吞错误无从定因。
export type ReadResult = { value: string | null; ok: boolean; error?: string; ms?: number };
export const readItem = async (key: string): Promise<ReadResult> => {
  const t0 = Date.now();
  try {
    return { value: await AsyncStorage.getItem(key), ok: true, ms: Date.now() - t0 };
  } catch (e) {
    const raw = `${(e as { name?: unknown })?.name ? `${String((e as { name?: unknown }).name)}: ` : ""}${String((e as { message?: unknown })?.message ?? e ?? "")}`.trim();
    return { value: null, ok: false, error: raw.slice(0, 120), ms: Date.now() - t0 };
  }
};

// 第六批⑤：删除成败透出（自愈删键失败不得假报成功）
export const removeItem = async (key: string): Promise<boolean> => {
  try {
    await AsyncStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
};

// ---- 第六批⑤ 分类缓存瘦身/字节上限/自愈（纯函数）----
// 根因：原始 CMS 条目整表落盘无字节上限，单值涨过 Android
// CursorWindow 2MB 后读取恒抛 SQLiteBlobTooBigException，
// persistGuard 又拦截自动回写成死锁。瘦身只存展示/点卡字段，
// 整表 ≤512KB（2MB 四分之一）、单入口 ≤128KB；可再生缓存键
// 字节守卫过后放宽守卫破死锁，用户数据键口径不动。
export const CATEGORY_CACHE_MAX_BYTES = 512 * 1024;
export const CATEGORY_CACHE_ENTRY_MAX_BYTES = 128 * 1024;
export const REGENERABLE_CACHE_KEYS: ReadonlySet<string> = new Set([
  K_CATEGORY_CACHE, K_LATEST_CACHE, K_CMS_CLASSES,
]);
export function isRegenerableCacheKey(key: string): boolean {
  return REGENERABLE_CACHE_KEYS.has(key);
}
export function byteLengthUtf8(str: string): number {
  const s = String(str ?? "");
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) { n += 4; i += 1; }
    else n += 3;
  }
  return n;
}
const errorText = (e: unknown): string => {
  const o = (e && typeof e === "object") ? e as { name?: unknown; message?: unknown } : null;
  return `${o?.name ? `${String(o.name)}: ` : ""}${String(o?.message ?? e ?? "")}`.trim();
};
const CATEGORY_SLIM_FIELDS = [
  "vod_id", "vod_name", "vod_pic", "vod_pic_thumb", "vod_year",
  "vod_remarks", "type_name", "vod_score", "vod_class", "vod_actor",
  "vod_director", "vod_area", "vod_lang", "vod_hits",
] as const;
export function slimCategoryCacheItem(item: unknown): Record<string, unknown> {
  if (!item || typeof item !== "object" || Array.isArray(item)) return {};
  const src = item as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of CATEGORY_SLIM_FIELDS) {
    if (src[k] !== undefined) out[k] = src[k];
  }
  // epCount：由 vod_play_url 集数派生（# 分隔集、$ 分隔名/址）；
  // 无集表=0 不冒充集数；已瘦身条目 epCount 原样保留（幂等）
  const playUrl = typeof src.vod_play_url === "string" ? src.vod_play_url.trim() : "";
  if (playUrl) {
    // 整改 L2：epCount 与 parseCmsPlayUrl 选组集数一致（云播
    // 大组不冒充集数，详情打开集数不跳变）
    out.epCount = parseCmsPlayUrl(playUrl).length;
  } else if (typeof src.epCount === "number" && Number.isFinite(src.epCount) && src.epCount > 0) {
    out.epCount = Math.floor(src.epCount);
  } else {
    out.epCount = 0;
  }
  return out;
}
export function slimCategoryCacheTable(table: unknown): Record<string, Record<string, unknown>> {
  if (!table || typeof table !== "object" || Array.isArray(table)) return {};
  const out: Record<string, Record<string, unknown>> = {};
  for (const [key, entry] of Object.entries(table as Record<string, unknown>)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const e = entry as Record<string, unknown>;
    out[key] = {
      ...e,
      list: Array.isArray(e.list) ? e.list.map(slimCategoryCacheItem) : [],
    };
  }
  return out;
}
export function fitCategoryCacheTable(table: unknown): {
  table: Record<string, Record<string, unknown>>;
  // 整改 L2：内存表保留 >128KB 入口（只不落盘），分类页
  // 本会话仍可先显，不因落盘帽丢内存缓存
  memoryTable: Record<string, Record<string, unknown>>;
  bytes: number; evictedKeys: string[]; droppedOversizeKeys: string[];
} {
  const slim = slimCategoryCacheTable(table);
  const memoryTable: Record<string, Record<string, unknown>> = { ...slim };
  const droppedOversizeKeys: string[] = [];
  for (const [key, entry] of Object.entries(slim)) {
    if (byteLengthUtf8(JSON.stringify(entry)) > CATEGORY_CACHE_ENTRY_MAX_BYTES) {
      delete slim[key];
      droppedOversizeKeys.push(key);
    }
  }
  const evictedKeys: string[] = [];
  let bytes = byteLengthUtf8(JSON.stringify(slim));
  if (bytes > CATEGORY_CACHE_MAX_BYTES) {
    const byAge = Object.entries(slim)
      .sort((a, b) => (Number(a[1]?.savedAt) || 0) - (Number(b[1]?.savedAt) || 0));
    for (const [key] of byAge) {
      if (bytes <= CATEGORY_CACHE_MAX_BYTES) break;
      delete slim[key];
      evictedKeys.push(key);
      bytes = byteLengthUtf8(JSON.stringify(slim));
    }
  }
  // 年龄淘汰入口内存同步淘汰（防内存无界），仅超限入口保留
  evictedKeys.forEach((k) => { delete memoryTable[k]; });
  return { table: slim, memoryTable, bytes, evictedKeys, droppedOversizeKeys };
}
export function guardCacheWrite(key: string, raw: string, maxBytes: number = CATEGORY_CACHE_MAX_BYTES): {
  ok: boolean; bytes: number; reason: string;
} {
  void key;
  const bytes = byteLengthUtf8(String(raw ?? ""));
  const ok = bytes <= maxBytes;
  return { ok, bytes, reason: ok ? "within-limit" : "over-limit" };
}
export function isBlobTooBigError(errorLike: unknown): boolean {
  const msg = typeof errorLike === "string" ? errorLike : errorText(errorLike);
  return /blob\s*too\s*big|sqliteblobtoobig|cursorwindow|row too big/i.test(msg);
}
export function hydrationSelfHealDecision(opts: {
  key: string; error?: unknown; retryFailed?: boolean; removeOk?: boolean;
}): { action: "delete-and-continue" | "partial"; countAsFailed: boolean; logLine: string } {
  const reason = (typeof opts.error === "string" ? opts.error : errorText(opts.error)).slice(0, 120);
  // 整改 L1：只有 blob-too-big 体积类错误删键自愈；非体积
  // 错误二次失败（磁盘/权限等）删键治标且丢缓存，落 partial
  void opts.retryFailed;
  const eligible = opts.key === K_CATEGORY_CACHE
    && isBlobTooBigError(opts.error);
  if (eligible && opts.removeOk) {
    return {
      action: "delete-and-continue", countAsFailed: false,
      logLine: `水合自愈: 删除不可读分类缓存 原因=${reason}`,
    };
  }
  return {
    action: "partial", countAsFailed: true,
    logLine: eligible
      ? `水合自愈失败: 删除不可读分类缓存未成功 原因=${reason}`
      : `水合加载失败: 键=${opts.key} 原因=${reason}`,
  };
}
// persistGuard 纯决策：pending 在途恒拦；可再生缓存键 failed 时
// 字节守卫过放行（破死锁）、不过仍拦；用户数据键 failed 非
// explicit 拦、explicit 放行；watchlist/search-history explicit
// 也不放行（现行口径）；未失败照常放行。
export function persistGuardDecision(opts: {
  key: string; pending: boolean; failed: boolean; explicit: boolean; bytesOk: boolean;
}): boolean {
  if (opts.pending) return false;
  if (!opts.failed) return true;
  if (opts.key === K_WATCHLIST || opts.key === K_SEARCH_HISTORY) return false;
  if (isRegenerableCacheKey(opts.key)) return !!opts.bytesOk;
  return !!opts.explicit;
}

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
export const loadJsonArrayResult = async (key: string): Promise<{ value: any[]; ok: boolean; error?: string; ms?: number }> => {
  let v: string | null;
  const t0 = Date.now();
  try {
    v = await AsyncStorage.getItem(key);
  } catch (e) {
    const raw = `${(e as { name?: unknown })?.name ? `${String((e as { name?: unknown }).name)}: ` : ""}${String((e as { message?: unknown })?.message ?? e ?? "")}`.trim();
    return { value: [], ok: false, error: raw.slice(0, 120), ms: Date.now() - t0 };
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
export const loadPlaybackPrefsResult = async (): Promise<{ value: PlaybackPrefs; ok: boolean; error?: string; ms?: number }> => {
  const dflt: PlaybackPrefs = { autoPlay: false, subtitles: true, quality: "1080P", loopSingle: false, speed: 1.0, aspect: "fit" };
  let v: string | null;
  const t0 = Date.now();
  try {
    v = await AsyncStorage.getItem(K_PLAYBACK_SETTINGS);
  } catch (e) {
    const raw = `${(e as { name?: unknown })?.name ? `${String((e as { name?: unknown }).name)}: ` : ""}${String((e as { message?: unknown })?.message ?? e ?? "")}`.trim();
    return { value: dflt, ok: false, error: raw.slice(0, 120), ms: Date.now() - t0 };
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

// 历史重复合并（CR-20261231）：同片不同源/入口（豆瓣/搜索/继续
// 观看）按规范化片名+年份兼容合并为一条。规范化只去空格标点、
// 保留季数（第一季/第二季不合并）；异年不合并（防误并同名异片），
// 年份未知与已知兼容。基条=最近 watchedAt（源/入口身份以最近
// 为准）；最近条目集数更新时以最近集为准（旧集大进度不污染
// 新集）。同集进度口径（整改轮2 M2 与原 QA 最大进度口径调和）：
// 同源同集的旧条目是同一播放谱系的过期快照，最近条目
// progress>0 时 progress/lastPositionSeconds 以最近成对为准
// （用户回拖/重看后旧 90% 不复活、缺 position 不拼旧值）；
// 不同源旧条目可能是换源前未同步的 furthest 进度，仍参与
// 最大成对比较不丢进度（原 QA 同片不同源保留最大进度）。
const historyTitleKey = (t: unknown): string =>
  String(t ?? "").toLowerCase().replace(/[\s·・:：\-—_.,，。!！?？'"“”‘’()（）[\]【】]/g, "");
const historyYearOf = (e: unknown): string => {
  const y = String((e as { year?: unknown } | null)?.year ?? "").trim();
  return y && y !== "0" ? y : "";
};
export function mergeWatchHistory(entries: VideoItem[]): VideoItem[] {
  if (!Array.isArray(entries)) return [];
  const num = (v: unknown): number =>
    typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
  type Group = { key: string; year: string; items: VideoItem[]; firstIdx: number };
  const groups: Group[] = [];
  const knownGroup = (key: string, year: string, idx: number): Group => {
    let g = groups.find((x) => x.key === key && x.year === year);
    if (!g) { g = { key, year, items: [], firstIdx: idx }; groups.push(g); }
    return g;
  };
  const valid = entries
    .map((entry, idx) => ({ entry, idx }))
    .filter(({ entry }) => !!entry && typeof entry === "object");
  // 第一遍只建已知年份组：未知年份不作桥梁（整改 M4），2024/未知/
  // 2019 不得因未知与两边都兼容而全并成一条误合异年版
  for (const { entry, idx } of valid) {
    const key = historyTitleKey(entry.title);
    const year = historyYearOf(entry);
    if (key && year) knownGroup(key, year, idx).items.push(entry);
  }
  for (const { entry, idx } of valid) {
    const key = historyTitleKey(entry.title);
    const year = historyYearOf(entry);
    if (key && year) continue;
    if (!key) { groups.push({ key, year, items: [entry], firstIdx: idx }); continue; }
    const candidates = groups.filter((g) => g.key === key && g.year);
    if (candidates.length === 0) { knownGroup(key, "", idx).items.push(entry); continue; }
    if (candidates.length === 1) { candidates[0].items.push(entry); continue; }
    // 多个异年版：未知条目只归入 watchedAt 最近的一版，不桥梁合并
    const at = num(entry.watchedAt);
    const dist = (g: Group) => Math.min(...g.items.map((e) => Math.abs(num(e.watchedAt) - at)));
    const pick = [...candidates].sort((a, b) =>
      dist(a) - dist(b)
      || Math.max(...b.items.map((e) => num(e.watchedAt))) - Math.max(...a.items.map((e) => num(e.watchedAt))))[0];
    pick.items.push(entry);
  }
  const merged = groups
    .sort((a, b) => a.firstIdx - b.firstIdx)
    .map(({ items, year }) => {
      if (items.length === 1) return items[0];
      const base = items.reduce((a, b) => (num(b.watchedAt) >= num(a.watchedAt) ? b : a));
      const baseEp = Math.max(1, Math.floor(num(base.currentEpisode) || 1));
      const sameEp = items.filter((e) => Math.max(1, Math.floor(num(e.currentEpisode) || 1)) === baseEp);
      const out: VideoItem = { ...base };
      out.watchedAt = Math.max(...items.map((e) => num(e.watchedAt)));
      out.currentEpisode = baseEp;
      if (year) out.year = year;
      // 最近条目显式重看（progress/position 均显式 0 且最新）不被
      // 旧进度复活（整改 M4）；最近无进度证据（progress 与
      // lastPositionSeconds 均缺失/非有限）取最大成对保留不丢
      // 进度（整改轮2 M2）；其余同源旧条目不参与比较（最近成对
      // 为准），不同源旧条目参与最大成对比较。成对取同一条目，
      // 不拼凑 90%+900s 假进度，最近缺 position 也不拼旧值。
      const finiteOrNull = (v: unknown): number | null =>
        typeof v === "number" && Number.isFinite(v) ? v : null;
      const baseProgress = finiteOrNull(base.progress);
      const basePosition = finiteOrNull(base.lastPositionSeconds);
      if (baseProgress === 0 && basePosition === 0) {
        out.progress = 0;
        out.lastPositionSeconds = 0;
      } else {
        const normApi = (v: unknown) => String(v ?? "").trim().replace(/\/+$/, "").toLowerCase();
        const baseApi = normApi(base.cmsSourceApi);
        const candidates = baseProgress === null && basePosition === null
          ? sameEp
          : sameEp.filter((e) => e === base || normApi(e.cmsSourceApi) !== baseApi);
        const progressEntry = candidates.reduce((a, b) =>
          num(b.progress) > num(a.progress)
          || (num(b.progress) === num(a.progress) && num(b.lastPositionSeconds) > num(a.lastPositionSeconds))
            ? b : a);
        out.progress = num(progressEntry.progress);
        out.lastPositionSeconds = num(progressEntry.lastPositionSeconds);
        if (typeof progressEntry.timeLeft === "string" && progressEntry.timeLeft) {
          out.timeLeft = progressEntry.timeLeft;
        }
      }
      out.episodes = Math.max(...items.map((e) => Math.max(1, Math.floor(num(e.episodes) || 1))));
      if (!out.poster) {
        const withPoster = items.find((e) => typeof e.poster === "string" && e.poster);
        if (withPoster) out.poster = withPoster.poster;
      }
      if (!Array.isArray(out.episodeUrls) || out.episodeUrls.length === 0) {
        const withUrls = items
          .filter((e) => Array.isArray(e.episodeUrls) && e.episodeUrls.length > 0)
          .sort((a, b) => (b.episodeUrls as string[]).length - (a.episodeUrls as string[]).length)[0];
        if (withUrls) out.episodeUrls = withUrls.episodeUrls;
      }
      return out;
    });
  // 按 watchedAt 新近排序（稳定排序，封顶 50 时留最新；同刻保原序）
  return merged
    .map((entry, idx) => ({ entry, idx }))
    .sort((a, b) => num(b.entry.watchedAt) - num(a.entry.watchedAt) || a.idx - b.idx)
    .map(({ entry }) => entry);
}

// 历史身份查找（整改 Low）：id 精确优先；其次同名+年份兼容中同源
// 优先、再最近 watchedAt；目标年份未知且同名多版异年、无同源证据
// 返回 null 不猜第一条（防续播串到异年版）。
export function findHistoryEntryIn(
  history: VideoItem[],
  target: { id?: string; title?: string; year?: string | number | null; cmsSourceApi?: string },
): VideoItem | null {
  if (!Array.isArray(history) || !target) return null;
  if (target.id) {
    const byId = history.find((x) => x && x.id === target.id);
    if (byId) return byId;
  }
  const key = historyTitleKey(target.title);
  if (!key) return null;
  const sameTitle = history.filter((x) => x && historyTitleKey(x.title) === key);
  if (sameTitle.length === 0) return null;
  const targetYear = historyYearOf(target);
  const normApi = (v: unknown) => String(v ?? "").trim().replace(/\/+$/, "").toLowerCase();
  const targetApi = normApi(target.cmsSourceApi);
  const sameSource = (x: VideoItem) => !!targetApi && normApi(x.cmsSourceApi) === targetApi;
  const watched = (x: VideoItem) =>
    typeof x.watchedAt === "number" && Number.isFinite(x.watchedAt) ? x.watchedAt : 0;
  const pick = (pool: VideoItem[]): VideoItem | null => {
    if (pool.length === 0) return null;
    const sourced = pool.filter(sameSource);
    const from = sourced.length > 0 ? sourced : pool;
    return [...from].sort((a, b) => watched(b) - watched(a))[0];
  };
  if (targetYear) {
    const exact = sameTitle.filter((x) => historyYearOf(x) === targetYear);
    if (exact.length > 0) return pick(exact);
    return pick(sameTitle.filter((x) => !historyYearOf(x)));
  }
  const distinctYears = new Set(sameTitle.map((x) => historyYearOf(x)).filter(Boolean));
  if (distinctYears.size > 1) {
    const sourced = sameTitle.filter(sameSource);
    return sourced.length > 0 ? pick(sourced) : null;
  }
  return pick(sameTitle);
}

// 观看历史：无有效 id 的条目丢弃，按 id 去重（保首条）后同片合并封顶 50 条；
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
    // 第四批：移出继续区标记落盘往返保留数值；脏类型删键不保留
    // 为字符串（移出状态不复活、也不被脏值误移出）
    const removedAt = finiteNum(entry.continueRemovedAt);
    if (removedAt !== null && removedAt > 0) clean.continueRemovedAt = removedAt;
    else delete clean.continueRemovedAt;
    clean.lastPositionSeconds = nonNeg(entry.lastPositionSeconds);
    clean.timeLeft = progress <= 0 ? "" : strField(entry.timeLeft);
    out.push(clean);
    // 先收集再合并封顶：旧数据同片多条合并后不占 50 名额、不丢
    // 最大进度；原始收集上限防脏数据无界（合并后封顶 50）
    if (out.length >= 200) break;
  }
  // 封顶 50 按 watchedAt 新近（merge 已按新近排序，整改 M4）
  return mergeWatchHistory(out).slice(0, 50);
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

// 追剧条目（第二批）：加入时记集数快照+原源，旧 id 字符串数组兼容
// 迁移（快照未知记 0、首次查集只建基准不报更新）；对象数组保字段；
// 去重去脏；迁移结果仍可被 sanitizeWatchlistIds 读出 id（回滚不丢清单）。
export type WatchlistEntry = {
  id: string;
  snapshotEpisodes: number;
  addedAt: number;
  sourceApi?: string;
  lastKnownEpisodes?: number;
  lastHasUpdate?: boolean;
};
export function sanitizeWatchlistEntries(raw: unknown): WatchlistEntry[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: WatchlistEntry[] = [];
  const nonNegInt = (v: unknown): number => {
    const n = finiteNum(v);
    return n === null || n < 0 ? 0 : Math.floor(n);
  };
  for (const entry of raw) {
    if (typeof entry === "string") {
      const id = entry.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, snapshotEpisodes: 0, addedAt: 0 });
      continue;
    }
    if (!isRecord(entry)) continue;
    const id = strField(entry.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const clean: WatchlistEntry = {
      id,
      snapshotEpisodes: nonNegInt(entry.snapshotEpisodes),
      addedAt: nonNegInt(entry.addedAt),
    };
    const sourceApi = strField(entry.sourceApi);
    if (sourceApi) clean.sourceApi = sourceApi;
    if (finiteNum(entry.lastKnownEpisodes) !== null) clean.lastKnownEpisodes = nonNegInt(entry.lastKnownEpisodes);
    if (typeof entry.lastHasUpdate === "boolean") clean.lastHasUpdate = entry.lastHasUpdate;
    out.push(clean);
  }
  return out;
}
