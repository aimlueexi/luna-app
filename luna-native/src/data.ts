// 数据层：移植自 luna-prototype（源自 Luna TV v171）。纯逻辑照抄；
// 浏览器专属部分已改：fetch 原生直连（无 CORS），代理设置项本批只存不用。
// 影片/源对象形状与原型一致（any 为主，导入导出格式兼容）。

import { tr, trf, type LangCode } from "./i18n";

// ---- 类型（与原型对象形状一致，供后续批次收紧） ----
export type VideoSource = {
  id: string;
  name: string;
  api: string;
  detailUrl?: string;
  enabled: boolean;
  isDefault?: boolean;
  isAdult?: boolean;
  [k: string]: any;
};
export type LiveSource = {
  id: string;
  name: string;
  m3u: string;
  epg?: string;
  enabled: boolean;
  channelCount?: number;
  channelState?: string;
  [k: string]: any;
};
export type LiveChannel = { name: string; url: string; tvgId: string; logo: string; group: string };
export type VideoItem = { id: string; title: string; poster: string; [k: string]: any };

// 去重键统一：URL 去尾斜杠/主机小写/默认端口，导入各段共用，重复导入不翻倍
export function normalizeUrlKey(raw: any): string {
  if (typeof raw !== "string") return "";
  let u = raw.trim();
  if (!u) return "";
  if (!/^https?:\/\//i.test(u) && /^[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/.test(u)) u = "https://" + u;
  try {
    const x = new URL(u);
    const port = x.port && !((x.protocol === "http:" && x.port === "80") || (x.protocol === "https:" && x.port === "443")) ? `:${x.port}` : "";
    return `${x.protocol}//${x.hostname.toLowerCase()}${port}${x.pathname.replace(/\/+$/, "")}${x.search}`;
  } catch { return u.replace(/\/+$/, "").toLowerCase(); }
}
export const isHttpUrl = (raw: any): boolean => typeof raw === "string" && /^https?:\/\/\S+$/i.test(raw.trim());
// 画质白名单：非法存量/导入值一律 AUTO，不误落 360P
export const QUALITY_TIERS = ["AUTO", "1080P", "720P", "480P", "360P"] as const;
export const normalizeQuality = (q: any): string => (QUALITY_TIERS as readonly string[]).includes(q) ? q : "AUTO";
export const qualityTierHeight = (q: any): number => { const n = normalizeQuality(q); return n === "1080P" ? 1080 : n === "720P" ? 720 : n === "480P" ? 480 : n === "360P" ? 360 : 0; };
// 追剧更新派生共用（角标与 Hub 同口径）：只认 fresh 池集数 > 历史当前集
export function watchlistUpdateEpisode(id: string, freshPool: any[]): number {
  const fresh = (freshPool || []).find((i: any) => i && i.id === id);
  return parseInt((((fresh && fresh.currentUpdate) || "").match(/第(\d+)集/) || [])[1] || "0", 10);
}
export function hasWatchlistUpdate(id: string, history: any[], freshPool: any[]): boolean {
  const hist = (history || []).find((i: any) => i && i.id === id);
  return !!hist && watchlistUpdateEpisode(id, freshPool) > (hist.currentEpisode || 0);
}
// 撤销恢复：原位置插入，合并现有（不覆盖撤销期间新增）
export function restoreAt<T>(prev: T[], item: T, index: number, key: (x: T) => string): T[] {
  if (prev.some((x) => key(x) === key(item))) return prev;
  const at = Math.max(0, Math.min(index, prev.length));
  return [...prev.slice(0, at), item, ...prev.slice(at)];
}
export function parseImportJson(text: string): any {
  const t = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  return JSON.parse(t);
}

// 从任意 JSON 形状里提取视频源（导入兼容）：
// Luna 数组 / {videoSources} / {sources} / Luna v2 的 live.sources、
// TVBox 的 {api_site: {key: {name, api}}} 字典、名字→地址字典、纯地址数组，
// 以及未知格式（递归找带 api/apiUrl/url + name/title 的对象）。
// 只认 http(s) 地址；无 scheme 的域名/路径补 https://；递归兜底要求同时有
// 名字，避免把普通链接误当成源；detail 等只是站点主页，不当作接口地址。
export function extractVideoSources(parsed: any): Array<{ name: string; api: string; enabled: boolean; isDefault: boolean; isAdult: boolean; detailUrl: string }> {
  const out: Array<{ name: string; api: string; enabled: boolean; isDefault: boolean; isAdult: boolean; detailUrl: string }> = [];
  const seen = new Set<string>();
  const normalizeApi = (raw: string): string => {
    const api = raw.trim();
    if (!api) return "";
    if (/^https?:\/\//i.test(api)) return api;
    if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/.test(api)) return "https://" + api;
    return "";
  };
  const readApi = (it: any): string => {
    if (!it || typeof it !== "object") return "";
    for (const k of ["api", "apiUrl", "api_url", "apiAddress", "url", "endpoint", "endpointUrl", "baseUrl", "base_url", "address", "host"]) {
      if (typeof it[k] === "string" && it[k].trim()) {
        const n = normalizeApi(it[k]);
        if (n) return n;
      }
    }
    return "";
  };
  const readName = (it: any, fallback?: string): string => {
    if (it && typeof it === "object") {
      if (typeof it.name === "string" && it.name.trim()) return it.name.trim();
      if (typeof it.title === "string" && it.title.trim()) return it.title.trim();
    }
    return fallback || "";
  };
  const push = (name: string, api: string, enabled: boolean, extra?: { isDefault?: boolean; isAdult?: boolean; detailUrl?: string }) => {
    const n = normalizeApi(api);
    const k = normalizeUrlKey(n);
    if (!n || seen.has(k)) return;
    seen.add(k);
    out.push({ name: name || n, api: n, enabled, isDefault: extra?.isDefault === true, isAdult: extra?.isAdult === true, detailUrl: typeof extra?.detailUrl === "string" ? extra.detailUrl : "" });
  };
  const readDetailUrl = (it: any): string => {
    if (!it || typeof it !== "object") return "";
    for (const k of ["detailUrl", "detail_url", "detail"]) {
      if (typeof it[k] === "string" && it[k].trim() && /^https?:\/\//i.test(it[k].trim())) return it[k].trim();
    }
    return "";
  };
  const pushOne = (it: any, fallbackName?: string, requireName?: boolean) => {
    const api = readApi(it);
    if (!api) return;
    const name = readName(it, fallbackName);
    if (requireName && !name) return;
    push(name, api, it.enabled !== false, { isDefault: it.isDefault === true, isAdult: it.isAdult === true, detailUrl: readDetailUrl(it) });
  };
  const scanArray = (arr: any[]) => {
    arr.forEach((it) => {
      if (typeof it === "string") {
        push("", it, true);
        return;
      }
      pushOne(it);
    });
  };
  const scanDict = (dict: any) => {
    Object.entries(dict).forEach(([k, v]) => {
      if (typeof v === "string") {
        push(k, v, true);
        return;
      }
      pushOne(v, k);
    });
  };
  if (Array.isArray(parsed)) {
    scanArray(parsed);
    return out;
  }
  if (typeof parsed === "string") {
    push("", parsed, true);
    return out;
  }
  if (!parsed || typeof parsed !== "object") return out;
  const hasTopSources = Array.isArray(parsed.sources);
  for (const key of ["videoSources", "sources", "sites", "list", "vodSources", "apiSources"]) {
    if (Array.isArray(parsed[key])) scanArray(parsed[key]);
    else if (parsed[key] && typeof parsed[key] === "object") scanDict(parsed[key]);
  }
  // 顶层已有 sources 时（外部配置导出），live.sources 是直播源，不当视频源
  if (!hasTopSources && parsed.live && Array.isArray(parsed.live.sources)) scanArray(parsed.live.sources);
  if (parsed.api_site && typeof parsed.api_site === "object") scanDict(parsed.api_site);
  if (out.length === 0) {
    // 递归兜底：名字→地址的字典值只认非元数据键，避免把 detail/主页/图标等链接误当成源；子对象可用父对象的名字
    const metaKeys = new Set(["detail", "homepage", "website", "icon", "logo", "avatar", "cover", "poster", "image", "thumbnail", "thumb", "author", "email", "version", "id", "type", "category", "description", "desc", "note", "comment", "_comment", "api_site", "cache_time", "settings", "live", "favorites", "recent", "name", "title", "api", "url"]);
    const walk = (node: any, ctxName?: string) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        node.forEach((x) => walk(x, ctxName));
        return;
      }
      const name = readName(node, ctxName);
      const before = out.length;
      pushOne(node, name || undefined, true);
      if (out.length > before) return;
      Object.entries(node).forEach(([k, v]) => {
        if (typeof v === "string") {
          if (!metaKeys.has(k)) push(k, v, true);
          return;
        }
        // 顶层已有 sources 时不进 live 分支，避免把直播源当视频源
        if (hasTopSources && k === "live") return;
        // 订阅与设置分支不是视频源（订阅的 url 是配置地址，不是 CMS 接口）
        if (k === "tvboxSubscriptions" || k === "settings") return;
        walk(v, name || ctxName);
      });
    };
    walk(parsed);
  }
  return out;
}

// 源数据客户端（CMS / 豆瓣）：浏览器直连源站会被 CORS 拦下；已配置通用代理时
// 走 {代理}/proxy?url=<编码地址>，对方回 Access-Control-Allow-Origin: *（已实测
// m3u8-proxy.mutse.top）。未配代理时直连（原生端可用，浏览器里一般失败）。
export function proxyFetchUrl(rawUrl: string, proxyBase: string): string {
  const base = (proxyBase || "").trim().replace(/\/+$/, "");
  if (!base) return rawUrl;
  return base + "/proxy?url=" + encodeURIComponent(rawUrl);
}

// 当前代理基址（App 在 networkProxy 变化时注入）：通用代理转发 CMS/豆瓣/直播/EPG/字幕，
// HLS 代理转发播放清单（未配时用通用代理），对齐参考版代理行为
let currentGeneralProxy = "";
let currentHlsProxy = "";
export function setProxyBases(general: string, hls: string) {
  currentGeneralProxy = (general || "").trim();
  currentHlsProxy = (hls || "").trim();
}
export function getGeneralProxyBase(): string {
  return currentGeneralProxy;
}
export function getHlsProxyBase(): string {
  return currentHlsProxy;
}
// 超时分级（B方案 2026-12-15：搜索单请求 5 秒快速失败死源，健康熔断跳过
// 避免误杀慢而可用源；详情 8 秒、列表 10 秒不变）
export const TIMEOUT_SEARCH = 5000;
export const TIMEOUT_DETAIL = 8000;
export const TIMEOUT_LIST = 10000;
export const TIMEOUT_CMS = TIMEOUT_DETAIL; // CMS 通用（豆瓣/测速）8 秒，不随搜索 5 秒收紧
// 请求超时：第三方源站挂死时按 ms abort，避免列表无限 loading；离线时快速失败
export async function fetchWithTimeout(url: string, init?: any, ms = 8000): Promise<any> {
  if (typeof fetch !== "function") throw new Error("fetch 不可用");
  if (typeof AbortController === "undefined") return fetch(url, init);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  const ext = init?.signal;
  const onAbort = () => ctrl.abort();
  if (ext?.aborted) ctrl.abort();
  else ext?.addEventListener?.("abort", onAbort);
  try {
    return await fetch(url, { ...(init || {}), signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
    ext?.removeEventListener?.("abort", onAbort);
  }
}
// 全局请求预算：所有经代理/直连 JSON 请求共享信号量上限 8，防搜索+分类+
// 首页竞速叠加压垮公开代理；排队中被 abort 直接拒绝不占槽
const FETCH_CONCURRENCY_LIMIT = 8;
let fetchActive = 0;
const fetchWaiters: Array<() => void> = [];
// 槽位转移语义：release 时直接把槽位交给队首等待者（active 不减），
// 防新请求在等待者恢复前抢槽导致超限竞态；排队时长计入 timeoutMs 预算，
// 无 signal 的请求排队也有上限（预算耗尽抛 QueueTimeout，不占槽）
async function acquireFetchSlot(signal: any, budgetMs: number): Promise<number> {
  if (signal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
  if (fetchActive < FETCH_CONCURRENCY_LIMIT && fetchWaiters.length === 0) { fetchActive += 1; return budgetMs; }
  const t0 = Date.now();
  await new Promise<void>((resolve, reject) => {
    let timer: any = null;
    const cleanup = () => { if (timer) clearTimeout(timer); signal?.removeEventListener?.("abort", onAbort); };
    const onAbort = () => {
      const i = fetchWaiters.indexOf(waiter);
      if (i >= 0) fetchWaiters.splice(i, 1);
      cleanup();
      reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    };
    const waiter = () => { cleanup(); resolve(); };
    fetchWaiters.push(waiter);
    signal?.addEventListener?.("abort", onAbort);
    timer = setTimeout(() => {
      const i = fetchWaiters.indexOf(waiter);
      if (i >= 0) fetchWaiters.splice(i, 1);
      cleanup();
      reject(Object.assign(new Error("queue timeout"), { name: "QueueTimeoutError" }));
    }, Math.max(1, budgetMs));
  });
  return Math.max(1, budgetMs - (Date.now() - t0));
}
function releaseFetchSlot() {
  const next = fetchWaiters.shift();
  if (next) { next(); return; } // 槽位转移，active 不变
  fetchActive = Math.max(0, fetchActive - 1);
}
export async function fetchJson(rawUrl: string, authToken = "", timeoutMs?: number, signal?: any): Promise<any> {
  if (typeof fetch !== "function") throw new Error("fetch 不可用");
  const remainMs = await acquireFetchSlot(signal, timeoutMs ?? 8000);
  try {
    return await fetchJsonInner(rawUrl, authToken, remainMs, signal);
  } finally {
    releaseFetchSlot();
  }
}
async function fetchJsonInner(rawUrl: string, authToken = "", timeoutMs?: number, signal?: any): Promise<any> {
  const ms = timeoutMs ?? 8000;
  if (typeof AbortController === "undefined") {
    const res0 = await fetch(rawUrl, authToken ? { headers: { Authorization: "Bearer " + authToken } } : undefined);
    if (!res0.ok) throw new Error("HTTP " + res0.status);
    return res0.json();
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  const onAbort = () => ctrl.abort();
  if (signal?.aborted) ctrl.abort();
  else signal?.addEventListener?.("abort", onAbort);
  try {
    const res = await fetch(rawUrl, { ...(authToken ? { headers: { Authorization: "Bearer " + authToken } } : {}), signal: ctrl.signal });
    if (!res.ok) throw new Error("HTTP " + res.status);
    return await res.json(); // 定时器保持到响应体消费完，慢 body 同样受超时约束
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.("abort", onAbort);
  }
}
// 经通用代理转发（proxyBase 为空时用 App 注入的当前通用代理；都为空则直连）
export async function fetchJsonViaProxy(rawUrl: string, proxyBase = "", authToken = "", timeoutMs?: number, signal?: any): Promise<any> {
  return fetchJson(proxyFetchUrl(rawUrl, proxyBase || currentGeneralProxy), authToken, timeoutMs, signal);
}
// 旧记录里的剩余时间“--”占位在显示时替换为“刚刚开始”
export const displayTimeLeft = (lang: LangCode, t: string) => (t && t.includes("--") ? tr(lang, "justStarted") : t);
// 搜索历史时间（秒）：今天/昨天/N天前（30 天内），更早显示月/日；0（旧数据迁移）不显示
export const formatHistTime = (lang: LangCode, sec: number) => {
  if (!sec) return "";
  const d = new Date(sec * 1000);
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startThat = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startToday - startThat) / 86400000);
  if (diffDays <= 0) return tr(lang, "relToday");
  if (diffDays === 1) return tr(lang, "relYesterday");
  if (diffDays <= 30) return trf(lang, "relDaysAgo", { v0: diffDays });
  return `${d.getMonth() + 1}/${d.getDate()}`;
};
// HLS 播放地址：已配 HLS 代理（未配时用通用代理）就把每个请求地址都改写进代理
export const isM3u8Url = (u: string) => /\.m3u8(\?|#|$)/i.test(u || "");
export function resolveHlsUrl(rawUrl: string, proxyBase: string): string {
  const base = (proxyBase || "").trim().replace(/\/+$/, "");
  if (!base || !/^https?:\/\//i.test(rawUrl)) return rawUrl;
  return base + "/proxy?url=" + encodeURIComponent(rawUrl);
}
// CMS 播放地址：第一组（$$$ 分隔多线路）内 name$url 以 # 分隔
export function parseCmsPlayUrl(raw: string): Array<{ name: string; url: string }> {
  const eps: Array<{ name: string; url: string }> = [];
  if (!raw || typeof raw !== "string") return eps;
  const first = raw.split("$$$")[0];
  first.split("#").forEach((part) => {
    const i = part.lastIndexOf("$");
    if (i > 0 && part.slice(i + 1).trim()) eps.push({ name: part.slice(0, i) || `第${eps.length + 1}集`, url: part.slice(i + 1).trim() });
    // 部分源 vod_play_url 是裸 URL、无「名字$」前缀，按单集处理
    else if (/^https?:\/\//i.test(part.trim())) eps.push({ name: `第${eps.length + 1}集`, url: part.trim() });
  });
  return eps;
}
// M3U 频道列表解析：#EXTINF 行取 tvg-id/tvg-logo/group-title 与逗号后的频道名，
// 紧跟的非 # 行即播放地址；每源最多 200 个频道。不是频道列表（单路媒体清单）时返回 []，
// 调用方把源本身当作一个频道（旧行为）。
export function parseM3u(text: string): Array<{ name: string; url: string; tvgId: string; logo: string; group: string }> {
  const channels: Array<{ name: string; url: string; tvgId: string; logo: string; group: string }> = [];
  if (!text || typeof text !== "string") return channels;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line.startsWith("#EXTINF")) continue;
    // 频道名是第一个不在引号内的逗号之后的内容（属性值里可能含逗号）
    let comma = -1;
    let inQuotes = false;
    for (let k = 0; k < line.length; k++) {
      if (line[k] === '"') inQuotes = !inQuotes;
      else if (line[k] === "," && !inQuotes) {
        comma = k;
        break;
      }
    }
    const name = comma >= 0 ? line.slice(comma + 1).trim() : "";
    // 媒体清单的分片行（#EXTINF:10, 后面什么都没有）不是频道，跳过；
    // 频道行要么是 -1、要么带属性、要么逗号后有频道名
    const head = comma >= 0 ? line.slice(0, comma) : line;
    if (/^#EXTINF:\d+(\.\d+)?\s*$/.test(head) && !name) continue;
    const attr = (key: string) => {
      const m = line.match(new RegExp(key + '="([^"]*)"'));
      return m ? m[1] : "";
    };
    let url = "";
    for (let j = i + 1; j < lines.length; j++) {
      const t = lines[j].trim();
      if (!t) continue;
      if (t.startsWith("#")) break;
      url = t;
      break;
    }
    if (!url || !/^https?:\/\//i.test(url)) continue;
    channels.push({ name: name || url, url, tvgId: attr("tvg-id"), logo: attr("tvg-logo"), group: attr("group-title") });
    if (channels.length >= 200) break;
  }
  return channels;
}
// SRT → WebVTT：浏览器只原生渲染 .vtt，.srt 需转码后以 Blob URL 喂给 <track>。
// 容错：去 BOM、\r\n 归一、时间行坐标后缀（X1:.. 等）剥掉、非法块跳过；无有效 cue 返回 ""
export function srtToVtt(raw: string): string {
  if (!raw || typeof raw !== "string") return "";
  const text = raw.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  // 时间行：HH:MM:SS,mmm --> HH:MM:SS,mmm（小时可缺省，毫秒 1-3 位，坐标后缀不匹配）
  const timeRe = /(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[,.](\d{1,3})\s*-->\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[,.](\d{1,3})/;
  const fmt = (h: string | undefined, m: string, s: string, ms: string) =>
    `${(h ?? "0").padStart(2, "0")}:${m.padStart(2, "0")}:${s}.${ms.padEnd(3, "0")}`;
  const cues: string[] = [];
  for (const block of text.split(/\n[ \t]*\n/)) {
    const lines = block.split("\n");
    const ti = lines.findIndex((l) => l.includes("-->"));
    if (ti < 0) continue;
    const m = lines[ti].match(timeRe);
    if (!m) continue;
    const body = lines
      .slice(ti + 1)
      .map((l) => l.trimEnd())
      .join("\n")
      .trim();
    if (!body) continue;
    cues.push(`${fmt(m[1], m[2], m[3], m[4])} --> ${fmt(m[5], m[6], m[7], m[8])}\n${body}`);
  }
  return cues.length ? "WEBVTT\n\n" + cues.join("\n\n") + "\n" : "";
}
// 海报/台标地址归一与校验：// 补 https、http 升级 https；相对路径（/ 开头、含 / 的路径、
// 或带图片扩展名的裸文件名）按 base 的 origin 补全；其余（裸词、非 http(s) scheme、
// 带空白/尖括号的垃圾串、无 base 的相对路径）一律丢弃回 ""，避免把垃圾当图片地址渲染。
export function validPosterUrl(raw: any, base?: string): string {
  if (typeof raw !== "string") return "";
  const u = raw.trim();
  if (!u || /[\s<>"'`]/.test(u)) return "";
  const hostOk = (host: string) => host.includes(".") && !host.startsWith(".") && !host.endsWith(".");
  if (/^\/\//.test(u) || /^https?:\/\//i.test(u)) {
    const abs = u.replace(/^\/\//, "https://").replace(/^http:\/\//i, "https://");
    try {
      const parsed = new URL(abs);
      return parsed.protocol === "https:" && hostOk(parsed.hostname) ? abs : "";
    } catch {
      return "";
    }
  }
  // 其它 scheme（javascript:/data:/ftp: 等）不是海报地址
  if (/^[a-z][a-z0-9+.-]*:/i.test(u)) return "";
  const looksLikePath = u.startsWith("/") || u.includes("/") || /\.(?:jpe?g|png|webp|gif|avif|svg)(?:[?#].*)?$/i.test(u);
  if (!looksLikePath || !base) return "";
  try {
    const baseUrl = new URL(String(base).trim().replace(/^\/\//, "https://").replace(/^http:\/\//i, "https://"));
    const resolved = new URL(u, baseUrl.origin + "/");
    resolved.protocol = "https:";
    return hostOk(resolved.hostname) ? resolved.toString() : "";
  } catch {
    return "";
  }
}
// 图片请求头（唯一实现，各页共用）：豆瓣图床带 movie.douban.com Referer 防盗链；
// 其余优先源站 origin（CMS 海报常按源站 Referer 放行），无源站时用海报自身 origin。
export function imageHeaders(uri: string, sourceApi?: string): { Referer: string } | undefined {
  try {
    const u = new URL(String(uri || "").trim().replace(/^\/\//, "https://").replace(/^http:\/\//i, "https://"));
    const host = u.hostname.toLowerCase();
    if (host === "doubanio.com" || host.endsWith(".doubanio.com")) return { Referer: "https://movie.douban.com/" };
    if (sourceApi) {
      try {
        return { Referer: new URL(String(sourceApi).trim().replace(/^\/\//, "https://")).origin + "/" };
      } catch {
        /* 源地址不合法时回落海报 origin */
      }
    }
    return { Referer: u.origin + "/" };
  } catch {
    return undefined;
  }
}
export function mapCmsVod(v: any, sourceName: string, sourceApi: string, sourceDetailUrl = ""): any {
  const pic = validPosterUrl(v.vod_pic, sourceApi || sourceDetailUrl);
  const desc = typeof v.vod_blurb === "string" ? v.vod_blurb.replace(/<[^>]+>/g, "").trim() : "";
  // videolist 响应带 vod_play_url 时直接解析集数/地址（与详情 enrich 一致），详情打开即显示真实集数
  const eps = parseCmsPlayUrl(typeof v.vod_play_url === "string" ? v.vod_play_url : "");
  const splitNames = (s: any) => (typeof s === "string" && s ? s.split(/[,，、\/|]/).map((x) => x.trim()).filter(Boolean) : []);
  return {
    id: `cms-${v.vod_id}`,
    cmsId: String(v.vod_id),
    cmsSourceApi: sourceApi,
    cmsDetailUrl: sourceDetailUrl,
    cmsSourceName: sourceName,
    title: v.vod_name || "",
    poster: pic,
    category: v.type_name || "影视",
    rating: typeof v.vod_score === "number" && v.vod_score > 0 ? String(v.vod_score) : "",
    year: v.vod_year ? String(v.vod_year) : "",
    currentUpdate: v.vod_remarks || "",
    description: desc,
    genre: splitNames(v.vod_class),
    // 别名（vod_sub/vod_en）供搜索相关性匹配，源站常按别名命中
    alias: [v.vod_sub, v.vod_en].filter((x: any) => typeof x === "string" && x.trim()).map((x: string) => x.trim()),
    cast: splitNames(v.vod_actor).slice(0, 8),
    castAll: splitNames(v.vod_actor),
    director: v.vod_director || "",
    area: v.vod_area || "",
    lang: v.vod_lang || "",
    episodes: eps.length > 0 ? eps.length : 1,
    episodeUrls: eps.length > 0 ? eps.map((e) => e.url) : undefined,
    episodeNames: eps.length > 0 ? eps.map((e) => e.name) : undefined,
    currentEpisode: 1,
    hits: typeof v.vod_hits === "number" ? v.vod_hits : parseInt(String(v.vod_hits), 10) || 0,
    videoUrl: eps.length > 0 ? eps[0].url : "",
  };
}
export function enrichCmsVod(item: any, detail: any): any {
  const eps = parseCmsPlayUrl(detail.vod_play_url || "");
  const desc = typeof detail.vod_content === "string" ? detail.vod_content.replace(/<[^>]+>/g, "").trim() : item.description;
  return {
    ...item,
    poster: validPosterUrl(detail.vod_pic, item.cmsSourceApi || item.cmsDetailUrl) || validPosterUrl(item.poster, item.cmsSourceApi || item.cmsDetailUrl) || "",
    description: desc || item.description,
    cast: typeof detail.vod_actor === "string" && detail.vod_actor ? detail.vod_actor.split(/[,，、\/|]/).map((x: string) => x.trim()).filter(Boolean).slice(0, 8) : item.cast,
    director: detail.vod_director || item.director,
    area: detail.vod_area || item.area || "",
    lang: detail.vod_lang || item.lang || "",
    year: detail.vod_year ? String(detail.vod_year) : item.year,
    currentUpdate: detail.vod_remarks || item.currentUpdate,
    episodes: eps.length > 0 ? eps.length : 1,
    episodeUrls: eps.map((e) => e.url),
    episodeNames: eps.map((e) => e.name),
    videoUrl: eps.length > 0 ? eps[0].url : "",
  };
}
// 外部配置顶层 favorites / history 里的影片对象 → Luna 影片记录（与 mapCmsVod 同形）。
// id 归一：外部配置的 vod_id 就是 CMS 的 vod_id，数字 id 统一成 `cms-${vod_id}`，
// 与 mapCmsVod 一致；history 的 video.id 形如 `19967::episode::391`，先去掉 ::episode::N 后缀再归一。
// 不写 cmsId：导入的片不走当前源站取详情，直接用文件里的真实地址。
export function importedVideoId(raw: any): string {
  const base = String(raw || "").trim().split("::")[0].trim();
  if (/^\d+$/.test(base)) return `cms-${base}`;
  if (/^(cms-|douban-|imported-)/.test(base)) return base;
  return base ? `imported-${base}` : "";
}
export function mapImportedVideo(v: any): any | null {
  if (!v || typeof v !== "object" || typeof v.title !== "string" || !v.title.trim()) return null;
  const id = importedVideoId(v.id);
  if (!id) return null;
  const eps = parseCmsPlayUrl(typeof v.vodPlayUrl === "string" ? v.vodPlayUrl : "");
  const keptUrls = Array.isArray(v.episodeUrls) ? v.episodeUrls.filter((u: any) => typeof u === "string" && u) : [];
  const keptNames = Array.isArray(v.episodeNames) ? v.episodeNames.filter((u: any) => typeof u === "string") : [];
  const title = v.title.trim();
  const epFromTitle = title.match(/第(\d+)集$/);
  const epFromId = String(v.id || "").match(/::episode::(\d+)$/);
  // 集数优先从标题取（“炼气十万年 第391集”的 id 后缀是 391，按 id+1 会错成 392）
  const currentEpisode = epFromTitle ? parseInt(epFromTitle[1], 10) : epFromId ? parseInt(epFromId[1], 10) + 1 : 1;
  return {
    id,
    title: epFromTitle ? title.slice(0, epFromTitle.index).trim() : title,
    poster: validPosterUrl(v.poster),
    category: typeof v.category === "string" && v.category.trim() ? v.category.trim() : typeof v.typeName === "string" && v.typeName.trim() ? v.typeName.trim() : "影视",
    rating: v.rating != null ? String(v.rating) : "",
    year: v.year ? String(v.year) : "",
    currentUpdate: typeof v.currentUpdate === "string" ? v.currentUpdate : typeof v.remarks === "string" ? v.remarks.trim() : "",
    description: typeof v.description === "string" ? v.description.replace(/<[^>]+>/g, "").trim() : "",
    genre: Array.isArray(v.genre) ? v.genre.filter((x: any) => typeof x === "string") : [],
    cast: Array.isArray(v.cast) ? v.cast.filter((x: any) => typeof x === "string").slice(0, 8) : typeof v.actor === "string" && v.actor ? v.actor.split(/[,，、]/).map((x: string) => x.trim()).filter(Boolean).slice(0, 8) : [],
    director: typeof v.director === "string" ? v.director : "",
    area: typeof v.area === "string" ? v.area : "",
    lang: typeof v.lang === "string" ? v.lang : "",
    episodes: eps.length > 0 ? eps.length : keptUrls.length > 0 ? keptUrls.length : typeof v.episodes === "number" && v.episodes > 0 ? v.episodes : 1,
    currentEpisode: typeof v.currentEpisode === "number" && v.currentEpisode > 0 ? v.currentEpisode : currentEpisode,
    episodeUrls: eps.length > 0 ? eps.map((e) => e.url) : keptUrls,
    episodeNames: eps.length > 0 ? eps.map((e) => e.name) : keptNames,
    videoUrl: eps.length > 0 ? eps[0].url : typeof v.videoUrl === "string" && v.videoUrl ? v.videoUrl : typeof v.url === "string" ? v.url : "",
    cmsId: v.cmsId, cmsSourceApi: v.cmsSourceApi, cmsSourceName: v.cmsSourceName, cmsDetailUrl: v.cmsDetailUrl,
  };
}
export function mapDoubanSubject(s: any, displayType: "movie" | "tv" = "movie"): any {
  return {
    id: `douban-${s.id}`,
    title: s.title || "",
    poster: typeof s.cover === "string" ? s.cover.replace(/^http:\/\//, "https://").replace(/(https?:)\/\/img\d+\.doubanio\.com/, "$1//img2.doubanio.com") : "",
    rating: "",
    year: s.year ? String(s.year) : "",
    category: displayType === "tv" ? "电视剧" : "电影",
    description: "",
    episodes: 1,
    currentEpisode: 1,
    videoUrl: "",
    doubanUrl: s.url || "",
  };
}
// 豆瓣热门标签（作为 Luna 豆瓣行的默认标签集）
export const DEFAULT_DOUBAN_ENDPOINT = "https://movie.douban.com/j/search_subjects";
export const DEFAULT_DOUBAN_MOVIE_TAGS = ["热门", "最新", "经典", "豆瓣高分", "冷门佳片", "华语", "欧美", "韩国", "日本", "动作", "喜剧", "日综", "爱情", "科幻", "悬疑", "恐怖", "治愈"];
export const DEFAULT_DOUBAN_TV_TAGS = ["热门", "美剧", "英剧", "韩剧", "日剧", "国产剧", "港剧", "日本动画", "综艺", "纪录片"];

// 直播卡片渐变（无台标时的底色轮换）
export const LIVE_CARD_GRADIENTS = ["live-grad-1", "live-grad-2", "live-grad-3", "live-grad-4"];
// 通用代理默认值（与 Luna TV 用户配置一致：mutse 公共代理）
export const DEFAULT_GENERAL_PROXY = "https://m3u8-proxy.mutse.top";

// TVBox 配置提取（批次 4）：sites[] → 视频源（复用 extractVideoSources 并排除 .m3u 地址），
// lives[] / live.sources[] → 直播源（按 m3u 去重，保留启停状态）
export function extractTvboxSources(parsed: any): { video: Array<{ name: string; api: string; enabled: boolean }>; live: Array<{ name: string; m3u: string; epg: string; enabled: boolean }> } {
  const live: Array<{ name: string; m3u: string; epg: string; enabled: boolean }> = [];
  const seenLive = new Set<string>();
  const pushLive = (name: string, url: string, epg: string, enabled: boolean) => {
    const m3u = typeof url === "string" ? url.trim() : "";
    const k = normalizeUrlKey(m3u);
    if (!m3u || !/^https?:\/\//i.test(m3u) || seenLive.has(k)) return;
    seenLive.add(k);
    live.push({ name: name && name.trim() ? name.trim() : m3u, m3u, epg: typeof epg === "string" ? epg.trim() : "", enabled });
  };
  if (parsed && typeof parsed === "object") {
    if (Array.isArray(parsed.lives)) {
      parsed.lives.forEach((it: any) => {
        if (it && typeof it === "object") pushLive(it.name, it.url || it.m3u, it.epg, it.enabled !== false);
      });
    }
    if (parsed.live && Array.isArray(parsed.live.sources)) {
      parsed.live.sources.forEach((it: any) => {
        if (it && typeof it === "object") pushLive(it.name, it.url || it.m3u, it.epg, it.enabled !== false);
      });
    }
  }
  const video = extractVideoSources(parsed).filter((s) => !/\.m3u(\?|#|$)/i.test(s.api));
  return { video, live };
}

// 同步哈希（cyrb53）：访问密码本地校验用，只存哈希、绝不明文，不可逆推明文
export function hashLockPassword(value: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < value.length; i++) {
    const ch = value.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}


// ---------------------------------------------------------------------------
// 取数（原生直连版，逻辑对应原型的组件内 effect）
// ---------------------------------------------------------------------------

// 测试源识别：名字带「测试/test」的源通常只有几部演示数据，不该被当作浏览取数源
export function isTestSource(s: VideoSource): boolean {
  return /测试|test/i.test(s.name || "");
}

// 浏览取数排序：默认源 > 第一个启用的常规源（跳过测试源）> 第一个启用源
export function orderSourcesForData(pool: VideoSource[]): VideoSource[] {
  const rank = (s: VideoSource) => (s.isDefault ? 0 : isTestSource(s) ? 2 : 1);
  return [...pool].sort((a, b) => rank(a) - rank(b));
}

// 取数用的默认源：默认源优先，否则第一个启用的常规源（跳过测试源）；成人过滤开时排除成人源
export function getDataSource(
  videoSources: VideoSource[],
  adultFilter: boolean,
  hideAdultSource: boolean,
): VideoSource | null {
  const pool = videoSources.filter((s) => s.enabled && !((adultFilter || hideAdultSource) && s.isAdult));
  return orderSourcesForData(pool)[0] || null;
}

export type SourceFailure = { id: string; name: string; api: string; reason: string; code: "timeout" | "http" | "empty" | "conn"; httpStatus?: number; idx: number };
export type SourceLatestResult = {
  items: VideoItem[];
  classes: any[];
  source: VideoSource | null;
  fellBack: boolean;
  failures: SourceFailure[];
};

// 逐源失败原因分类：abort/超时、HTTP 状态、空列表、其余连接失败
export function sourceFailureReason(e: any): string {
  if (!e) return "暂无数据";
  if (e.name === "AbortError" || /abort|timeout/i.test(String(e.message || ""))) return "超时";
  const m = String(e.message || "").match(/HTTP\s*(\d+)/);
  if (m) return `HTTP ${m[1]}`;
  return "连接失败";
}

// 最新上映：多源竞速首成功（并发 4）；默认源 1.2 秒优先窗口防快源抢占全局数据源，
// 测试源有常规源时不参与竞速；videolist 非空即胜出不等 ac=list；胜出 abort 其余。
export async function fetchSourceLatest(
  videoSources: VideoSource[],
  adultFilter: boolean,
  hideAdultSource: boolean,
): Promise<SourceLatestResult> {
  const pool0 = videoSources.filter((x) => x.enabled && !((adultFilter || hideAdultSource) && x.isAdult));
  const nonTest = pool0.filter((x) => !isTestSource(x));
  const ordered = orderSourcesForData(nonTest.length > 0 ? nonTest : pool0);
  const failures: SourceFailure[] = [];
  if (ordered.length === 0) return { items: [], classes: [], source: null, fellBack: false, failures };
  return new Promise<SourceLatestResult>((resolve) => {
    let done = false;
    let settled = 0;
    let cursor = 0;
    let defaultSettled = ordered[0].isDefault ? false : true;
    let pendingWinner: SourceLatestResult | null = null;
    let graceTimer: any = null;
    const ctrls = new Set<AbortController>();
    const finish = (r: SourceLatestResult) => {
      if (done) return;
      done = true;
      if (graceTimer) clearTimeout(graceTimer);
      ctrls.forEach((c) => { try { c.abort(); } catch {} });
      failures.sort((a, b) => a.idx - b.idx);
      resolve({ ...r, failures });
    };
    const win = (r: SourceLatestResult, idx: number) => {
      if (done) return;
      if (idx > 0 && !defaultSettled && !pendingWinner) {
        pendingWinner = r;
        graceTimer = setTimeout(() => { if (pendingWinner) finish(pendingWinner); }, 1200);
        return;
      }
      finish(r);
    };
    const worker = async () => {
      while (cursor < ordered.length && !done) {
        const idx = cursor++;
        const src = ordered[idx];
        const base = `${src.api.replace(/\/+$/, "")}/`;
        const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
        if (ctrl) ctrls.add(ctrl);
        let dv: any = null, dl: any = null, errV: any = null, errL: any = null;
        const pV = fetchJsonViaProxy(`${base}?ac=videolist`, "", "", TIMEOUT_LIST, ctrl?.signal).then((d) => { dv = d; }).catch((e) => { errV = e; });
        const pL = fetchJsonViaProxy(`${base}?ac=list`, "", "", TIMEOUT_LIST, ctrl?.signal).then((d) => { dl = d; }).catch((e) => { errL = e; });
        await pV;
        const listV0 = Array.isArray(dv?.list) ? dv.list : [];
        if (listV0.length === 0) await pL; // videolist 非空即胜出，分类表不等
        if (ctrl) ctrls.delete(ctrl);
        settled += 1;
        if (idx === 0) {
          defaultSettled = true;
          if (pendingWinner && listV0.length === 0 && !(Array.isArray(dl?.list) && dl.list.length > 0)) {
            finish(pendingWinner);
            return;
          }
        }
        if (done) return;
        const listL = Array.isArray(dl?.list) ? dl.list : [];
        const list = listV0.length > 0 ? listV0 : listL;
        if (list.length > 0) {
          win({
            items: list.slice(0, 12).map((v: any) => mapCmsVod(v, src.name, src.api, src.detailUrl || "")),
            classes: Array.isArray(dl?.class) ? dl.class : [],
            source: src,
            fellBack: idx > 0,
            failures,
          }, idx);
          return;
        }
        const err = errV || errL;
        const reason = err ? sourceFailureReason(err) : "暂无数据";
        const code = !err ? "empty" : reason === "超时" ? "timeout" : reason.startsWith("HTTP") ? "http" : "conn";
        failures.push({ id: src.id, name: src.name, api: src.api, reason, code: code as any, httpStatus: code === "http" ? Number(reason.replace(/\D/g, "")) : undefined, idx });
        if (settled >= ordered.length && !pendingWinner) finish({ items: [], classes: [], source: null, fellBack: false, failures });
        else if (settled >= ordered.length && pendingWinner) finish(pendingWinner);
      }
    };
    const n = Math.min(4, ordered.length);
    for (let i = 0; i < n; i++) void worker();
  });
}

// 豆瓣热门推荐：按展示类型 + 标签向豆瓣接口取数
export async function fetchDouban(
  endpoint: string,
  displayType: "movie" | "tv",
  tag: string,
): Promise<VideoItem[]> {
  const ep = (endpoint || "").trim().replace(/\/+$/, "") || DEFAULT_DOUBAN_ENDPOINT;
  const d = await fetchJsonViaProxy(
    `${ep}?type=${displayType}&tag=${encodeURIComponent(tag || "热门")}&sort=recommend&page_limit=12&page_start=0`,
    "",
    "",
    TIMEOUT_CMS,
  );
  const subs = Array.isArray(d?.subjects) ? d.subjects : [];
  return subs.map((s: any) => mapDoubanSubject(s, displayType));
}

// 取 CMS 详情（集数/播放地址）：先 ac=videolist&ids=，无结果时回落 ac=detail&ids=（两种都是苹果 CMS 标准）。
// 两腿共享总预算 totalMs（默认 16 秒）：第一腿最多 TIMEOUT_DETAIL(8 秒)，第二腿用剩余预算。
export async function fetchCmsDetail(item: any, totalMs = 16000): Promise<any | null> {
  const base = `${(item.cmsDetailUrl || item.cmsSourceApi).replace(/\/+$/, "")}/`;
  const id = encodeURIComponent(item.cmsId);
  const t0 = Date.now();
  try {
    const d = await fetchJsonViaProxy(`${base}?ac=videolist&ids=${id}`, "", "", Math.min(TIMEOUT_DETAIL, totalMs));
    const v = Array.isArray(d?.list) && d.list[0];
    if (v) return v;
  } catch {
    /* 回落 detail */
  }
  const secondMs = Math.max(1000, totalMs - (Date.now() - t0));
  const d2 = await fetchJsonViaProxy(`${base}?ac=detail&ids=${id}`, "", "", secondMs);
  return (Array.isArray(d2?.list) && d2.list[0]) || null;
}

// 字符串追剧 ID 补条目：CMS ID 各源命名空间独立，只查主源（默认/首个常规）防同 ID 误配；
// ID 间并发 4，单 ID 总预算 8 秒。
export async function resolveWatchlistItems(ids: string[], sources: VideoSource[]): Promise<any[]> {
  const ordered = orderSourcesForData(sources.filter((x) => x.enabled && !x.isAdult));
  const primary = ordered[0];
  if (!primary) return [];
  const valid = ids.filter((id) => /^cms-\d+$/.test(id)).slice(0, 50);
  const out: any[] = [];
  let cursor = 0;
  const worker = async () => {
    while (cursor < valid.length) {
      const id = valid[cursor++];
      try {
        const v = await fetchCmsDetail({ cmsSourceApi: primary.api, cmsDetailUrl: primary.detailUrl || "", cmsId: id.slice(4) }, TIMEOUT_DETAIL);
        if (v && v.vod_name) out.push(mapCmsVod(v, primary.name, primary.api, primary.detailUrl || ""));
      } catch { /* 主源查不到保持未知，不拿别源同 ID 冒充 */ }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, valid.length) }, () => worker()));
  return out;
}

// 选集分页：每页 30 集，支持倒序；页码超出范围时自动钳制
export function getEpisodePage(total: number, page: number, desc: boolean): { list: number[]; pages: number; page: number } {
  const pages = Math.max(1, Math.ceil(total / 30));
  const p = Math.min(Math.max(0, page), pages - 1);
  const ordered = Array.from({ length: total }, (_, i) => i + 1);
  if (desc) ordered.reverse();
  return { list: ordered.slice(p * 30, p * 30 + 30), pages, page: p };
}
export function episodeRangeLabel(p: number, total: number, desc: boolean): string {
  const ordered = Array.from({ length: total }, (_, i) => i + 1);
  if (desc) ordered.reverse();
  const slice = ordered.slice(p * 30, p * 30 + 30);
  if (!slice.length) return "";
  return `${Math.min(...slice)}-${Math.max(...slice)}`;
}

// 播放器时间/倍速文案
export function formatPlayerTime(s: number): string {
  if (!isFinite(s) || s <= 0) return "00:00";
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}
export const formatSpeedLabel = (v: number) => (Number.isInteger(v) ? `${v}.0×` : `${v}×`);

// WebVTT 字幕解析（原生端自渲染字幕覆盖层用）：返回 [{start,end,text}]（秒）
export type SubtitleCue = { start: number; end: number; text: string };
export function parseVttCues(vtt: string): SubtitleCue[] {
  if (!vtt || typeof vtt !== "string") return [];
  const parseTime = (s: string): number => {
    const m = s.trim().match(/(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/);
    if (!m) return -1;
    return (m[1] ? parseInt(m[1], 10) : 0) * 3600 + parseInt(m[2], 10) * 60 + parseInt(m[3], 10) + parseInt(m[4].padEnd(3, "0"), 10) / 1000;
  };
  const cues: SubtitleCue[] = [];
  for (const block of vtt.replace(/^﻿/, "").replace(/\r\n?/g, "\n").split(/\n[ \t]*\n/)) {
    const lines = block.split("\n");
    const ti = lines.findIndex((l) => l.includes("-->"));
    if (ti < 0) continue;
    const [a, b] = lines[ti].split("-->");
    const start = parseTime(a || "");
    const end = parseTime(b || "");
    if (start < 0 || end < 0) continue;
    const text = lines
      .slice(ti + 1)
      .join("\n")
      .replace(/<[^>]+>/g, "")
      .trim();
    if (text) cues.push({ start, end, text });
  }
  return cues;
}

// 取一个直播订阅并解析频道：返回频道数组（单路媒体清单时返回源本身一个频道）；读不到抛错
export async function fetchLiveChannels(s: LiveSource): Promise<LiveChannel[]> {
  const res = await fetchWithTimeout(proxyFetchUrl(s.m3u, currentGeneralProxy), undefined, 3000);
  if (!res.ok) throw new Error("HTTP " + res.status);
  const parsed = parseM3u(await res.text());
  // 台标常是相对路径/协议相对/http，按订阅地址补全归一，垃圾值丢弃
  const channels = parsed.map((ch) => ({ ...ch, logo: validPosterUrl(ch.logo, s.m3u) }));
  return channels;
}

// QoS 统计（key: luna-qos-stats）：会话数、首帧启动耗时、缓冲次数/时长、错误数
export type QosStats = { sessions: number; startTotalMs: number; startCount: number; bufferCount: number; bufferTotalMs: number; errors: number };
export const QOS_ZERO: QosStats = { sessions: 0, startTotalMs: 0, startCount: 0, bufferCount: 0, bufferTotalMs: 0, errors: 0 };
export function parseQosStats(raw: string | null): QosStats {
  if (!raw) return { ...QOS_ZERO };
  try {
    const p = JSON.parse(raw);
    return {
      sessions: p.sessions || 0,
      startTotalMs: p.startTotalMs || 0,
      startCount: p.startCount || 0,
      bufferCount: p.bufferCount || 0,
      bufferTotalMs: p.bufferTotalMs || 0,
      errors: p.errors || 0,
    };
  } catch {
    return { ...QOS_ZERO };
  }
}

// EPG 节目单（XMLTV）解析：RN 无 DOMParser，用正则提取 channel/programme；
// 列出从现在起（容忍 1 小时内刚结束）的节目，最多 30 条，按开始时间排序
export type EpgProgram = { channel: string; title: string; start: number; stop: number };
export function parseEpgXml(xml: string, now: number = Date.now()): EpgProgram[] {
  if (!xml || typeof xml !== "string") return [];
  const channels: Record<string, string> = {};
  const decode = (s: string) =>
    s
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, "&")
      .trim();
  const chanRe = /<channel[^>]*\bid="([^"]*)"[^>]*>([\s\S]*?)<\/channel>/g;
  let m: RegExpExecArray | null;
  while ((m = chanRe.exec(xml)) !== null) {
    const nameM = /<display-name[^>]*>([\s\S]*?)<\/display-name>/.exec(m[2]);
    if (m[1]) channels[m[1]] = nameM ? decode(nameM[1]) : m[1];
  }
  const parseT = (tv: string) => {
    const mm = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(tv || "");
    if (!mm) return 0;
    return Date.UTC(+mm[1], +mm[2] - 1, +mm[3], +mm[4], +mm[5], +mm[6]);
  };
  const attr = (tag: string, key: string) => {
    const mm = new RegExp(key + '="([^"]*)"').exec(tag);
    return mm ? mm[1] : "";
  };
  const programs: EpgProgram[] = [];
  const progRe = /<programme\b([^>]*)>([\s\S]*?)<\/programme>/g;
  while ((m = progRe.exec(xml)) !== null) {
    const start = parseT(attr(m[1], "start"));
    const stop = parseT(attr(m[1], "stop"));
    if (!start || stop < now - 3600 * 1000) continue;
    const titleM = /<title[^>]*>([\s\S]*?)<\/title>/.exec(m[2]);
    const chanId = attr(m[1], "channel");
    programs.push({ channel: channels[chanId] || chanId, title: titleM ? decode(titleM[1]) : "", start, stop });
  }
  programs.sort((a, b) => a.start - b.start);
  return programs.slice(0, 30);
}
