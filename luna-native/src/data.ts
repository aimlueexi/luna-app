// 数据层：移植自 luna-prototype（源自 Luna TV v171）。纯逻辑照抄；
// 浏览器专属部分已改：fetch 原生直连（无 CORS），代理设置项本批只存不用。
// 影片/源对象形状与原型一致（any 为主，导入导出格式兼容）。

import { tr, trf, type LangCode } from "./i18n";
import { logFeedback } from "./feedbackLog";
import { isSearchCircuitOpen, orderInitialSources, playHealthTierForSource, poolVideolistFallbackDecision, POOL_PROXY_HEDGE_MS, type HealthLedger } from "./playbackResolve";
export { POOL_PROXY_HEDGE_MS };

// 网络生产者：请求失败写入诊断环形日志（host/状态/脱敏 URL；开关关
// 时 logFeedback 自行不记）。外部主动 abort（切页/竞速落败）不记，
// 防刷屏；自身超时（__lunaTimeoutMs 标记/QueueTimeoutError）须记
// 超时日志——挂死源站正是诊断要定位的问题，不能与主动 abort 混同。
function logNetworkFailure(url: string, err: any): void {
  const timeoutMs =
    typeof err?.__lunaTimeoutMs === "number"
      ? err.__lunaTimeoutMs
      : err?.name === "QueueTimeoutError"
        ? -1
        : null;
  if (err?.name === "AbortError" && timeoutMs === null) return;
  let host = "";
  try {
    host = new URL(url).host;
  } catch {
    /* 非标准 URL 只记原文（脱敏后） */
  }
  if (timeoutMs !== null) {
    const budget = timeoutMs >= 0 ? ` ${timeoutMs}ms` : " queue";
    logFeedback(`网络 fetch 超时 timeout ${host} ${url}${budget}`.trim());
    return;
  }
  logFeedback(`网络 fetch 失败 ${host} ${url} ${err?.message ?? err ?? ""}`.trim());
}

// DNS 解析失败判定（终审 Low 合并唯一实现）：isRetryableFetchError
// 与 App.tsx isProxyNetworkError 共用，防两处正则口径漂移。真机
// UnknownHost 长消息形态 TypeError('fetch failed: java.net.UnknownHost
// Exception: Unable to resolve host "x"') 须命中；收紧防形状误判
// （审查 L1）：dns 与 failed/failure/error 间须有分隔符（reading
// 'dnsError' 驼峰标识符不命中），且 reading '...' 读属性形状消息
// 整体排除（reading 'unknownHost'/'host' 不误判）。
export function isDnsFailureMessage(msg: string): boolean {
  return !/\breading\s+'[^']*'/i.test(msg)
    && /\bunknownhost(?:exception)?\b|\bunable to resolve host\b|\bdns resolution failed\b|\bdns(?:[\s_-]+(?:resolution|lookup|resolve))?[\s_-]+(?:failed|failure|error)\b|\benotfound\b|\beai_again\b|\bgetaddrinfo\b|\bno address associated with hostname\b/i.test(msg);
}
// CMS 响应形状错误（整改 M5+二轮 M1，终审 Low 合并唯一实现）：
// list 非数组（含顶层 null/字符串/数组等非对象）不是成功空，
// 搜索/豆瓣记 deterministic、分类不 confirmed 空不清缓存、聚合
// 不推进游标、分页不冒充空页。App.tsx 与本文件共用。
export function isShapeBrokenList(d: unknown): boolean {
  return !(d && typeof d === "object" && Array.isArray((d as { list?: unknown }).list));
}
// 退步4 豆瓣自动重试分类：仅超时/网络抖动/408/429/5xx 可重试；
// 4xx 真故障、解析/形状错误、外部 abort 不重试直接落失败。
// C1 防环：存量自引用聚合（聚合体本身也在 legs 里）不得无限递归
// 爆栈——已访问过的错误按自身叶子分类判定，不再展开其 legs。
export function isRetryableFetchError(err: any): boolean {
  // 双腿矩阵（§5.2）：含外部 abort(A) 永不重试；任一瞬时(T) 且无 A
  // 可重试；无 T（双确定性 D/空 E）不重试。C1 防环：已访问聚合不展开。
  const leaves: any[] = [];
  const seen = new Set<any>();
  const visit = (e: any) => {
    if (!e || typeof e !== "object" || seen.has(e)) return;
    seen.add(e);
    const legs = e.__lunaLegErrors;
    if (Array.isArray(legs) && legs.length > 0) {
      const before = leaves.length;
      legs.forEach(visit);
      // L6 自引用聚合（legs 只含自己/已访问）：无叶子时按聚合体
      // 自身标记分类，不因防环把超时误判确定性
      if (leaves.length === before) leaves.push(e);
      return;
    }
    leaves.push(e);
  };
  visit(err);
  const classify = (e: any): "T" | "D" | "E" | "A" => {
    if (e.__lunaEmptyLeg) return "E";
    if (typeof e.__lunaTimeoutMs === "number") return "T";
    if (e.name === "QueueTimeoutError") return "T";
    if (e.name === "AbortError") return "A";
    if (e.name === "SyntaxError" || e.__lunaShapeError) return "D";
    const msg = String(e.message || e || "");
    const http = /^HTTP\s+(\d{3})\b/.exec(msg);
    if (http) {
      const st = Number(http[1]);
      return st === 408 || st === 429 || (st >= 500 && st <= 599) ? "T" : "D";
    }
    // DNS 解析失败为瞬时抖动可重试；须在下方 TypeError 精确消息
    // 判定之前。判定口径见 isDnsFailureMessage（与 App.tsx
    // isProxyNetworkError 共用，审查 M2）
    if (isDnsFailureMessage(msg)) return "T";
    // S4 TypeError 细分：仅已知网络型消息可重试（RN/Hermes
    // "Network request failed"、浏览器 "Failed to fetch"/"Load
    // failed"、Node undici "fetch failed"、Firefox
    // "NetworkError when attempting to fetch resource"）；形状/
    // 编程型（读属性、map 非函数、Invalid URL）与未知消息均为
    // 确定性不重试——TypeError 名字本身不制造可重试性，且须在
    // 下方宽松网络正则之前判定，防 "reading 'connection'" 类
    // 形状消息被正则误判瞬时
    if (e.name === "TypeError") {
      return /^(network request failed|failed to fetch|fetch failed|load failed|networkerror when attempting to fetch resource\.?)$/i.test(msg.trim()) ? "T" : "D";
    }
    if (/network|fetch failed|connection|socket|ECONN|ETIMEDOUT|ENOTFOUND/i.test(msg)) return "T";
    return "D";
  };
  const kinds = leaves.map(classify);
  if (kinds.includes("A")) return false;
  return kinds.includes("T");
}
// Retry-After 解析（§5.3）：秒 / HTTP-date 两种格式 -> 毫秒
export function parseRetryAfterMs(res: any): number | undefined {
  try {
    const raw = res?.headers?.get?.("retry-after") ?? res?.headers?.get?.("Retry-After");
    if (raw == null || raw === "") return undefined;
    const str = String(raw).trim();
    if (/^\d+(\.\d+)?$/.test(str)) return Math.round(Number(str) * 1000);
    const t = Date.parse(str);
    if (Number.isFinite(t)) return Math.max(0, t - Date.now());
  } catch { /* 头不可读不阻断 */ }
  return undefined;
}
function httpError(res: any): any {
  const e: any = new Error("HTTP " + res.status);
  const ra = parseRetryAfterMs(res);
  if (typeof ra === "number") e.__lunaRetryAfterMs = ra;
  return e;
}
// 标题规范化/剥季数（§3.3-3 自 App 抽出共用，行为不变）
export function normalizeTitle(s: string): string {
  return String(s || "")
    .toLowerCase()
    .replace(/[\s·・:：\-—_.,，。!！?？'"“”‘’()（）[\]【】]/g, "")
    .replace(/第[0-9一二三四五六七八九十]+季$/, "")
    .replace(/season\d+$/, "");
}
export function stripSeasonSuffix(title: string): string {
  const original = String(title || "");
  const t = original.trim();
  if (!t) return original;
  const seasonCore = "(?:第[0-9一二三四五六七八九十百]+季|season\\s*\\d{1,2}|s0?\\d{1,2})";
  const stripOnce = (cur: string): string => {
    let stripped = cur
      .replace(new RegExp(`\\s*(?:（\\s*${seasonCore}\\s*）|\\(\\s*${seasonCore}\\s*\\)|【\\s*${seasonCore}\\s*】|\\[\\s*${seasonCore}\\s*\\])\\s*$`, "i"), "")
      .replace(/\s*第[0-9一二三四五六七八九十百]+季\s*$/, "")
      .replace(/\s*season\s*\d{1,2}\s*$/i, "");
    if (stripped === cur) {
      const m = /[Ss]0?\d{1,2}\s*$/.exec(cur);
      if (m && m.index > 0) {
        const before = cur[m.index - 1];
        if (/\s/.test(before) || /[\u4e00-\u9fff]/.test(before)) stripped = cur.slice(0, m.index);
      }
    }
    if (stripped === cur) return cur;
    return stripped.trim().replace(/[\s\-—:：·・|/]+$/, "").trim();
  };
  let current = t;
  for (;;) {
    const next = stripOnce(current);
    if (next === current || next.length < 2) break;
    current = next;
  }
  return current === t ? original : current;
}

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
    // 非标准 http 写法（http:host）也收录，交导入层拒绝计数，不静默丢弃
    if (/^http:/i.test(api)) return api;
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
        if (k === "tvboxSubscriptions" || k === "settings" || k === "lives") return;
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
// 超时分级（修复二期 2026-12-15：代理单源实测 2.4-4.4 秒，5 秒误杀整批，
// 搜索单请求回 8 秒；详情 8 秒、列表 10 秒）
export const TIMEOUT_SEARCH = 8000;
export const TIMEOUT_DETAIL = 8000;
export const TIMEOUT_LIST = 10000;
export const TIMEOUT_CMS = TIMEOUT_DETAIL; // CMS 通用（豆瓣/测速）8 秒，不随搜索 5 秒收紧
// 请求超时：第三方源站挂死时按 ms abort，避免列表无限 loading；离线时快速失败
// expectedStatuses：调用方预期的正常状态（如检查更新无 release 的
// 404=已是最新），不记网络失败日志，免误导诊断；其余 !ok 照常记
export async function fetchWithTimeout(
  url: string,
  init?: any,
  ms = 8000,
  opts?: { expectedStatuses?: readonly number[] },
): Promise<any> {
  if (typeof fetch !== "function") throw new Error("fetch 不可用");
  if (typeof AbortController === "undefined") return fetch(url, init);
  const ctrl = new AbortController();
  // 首个 abort 原因定性：自身定时器先到=超时（记日志），外部 signal
  // 先到=主动取消（不记）；两者竞态只认先到者
  let abortCause: "timeout" | "external" | null = null;
  const timer = setTimeout(() => {
    if (!abortCause) abortCause = "timeout";
    ctrl.abort();
  }, ms);
  const ext = init?.signal;
  const onAbort = () => {
    if (!abortCause) abortCause = "external";
    ctrl.abort();
  };
  if (ext?.aborted) onAbort();
  else ext?.addEventListener?.("abort", onAbort);
  try {
    const res = await fetch(url, { ...(init || {}), signal: ctrl.signal });
    if (res && res.ok === false && !opts?.expectedStatuses?.includes(res.status))
      logNetworkFailure(url, new Error("HTTP " + res.status));
    return res;
  } catch (e: any) {
    if (abortCause === "timeout" && e && typeof e === "object") e.__lunaTimeoutMs = ms;
    logNetworkFailure(url, e);
    throw e;
  } finally {
    clearTimeout(timer);
    ext?.removeEventListener?.("abort", onAbort);
  }
}
// 全局请求预算：所有 JSON 请求共享信号量上限 8，防搜索+分类+首页竞速
// 叠加压垮公开代理。队列分级（修复二期）：交互请求（搜索/分类/详情/
// 播放解析）优先于后台（海报补图/预热/首页竞速）；排队时间不计入单请求
// 网络超时，只受调用方总封顶（signal）约束；排队中被 abort 直接拒绝不占槽。
export type FetchPriority = "interactive" | "background";
const FETCH_CONCURRENCY_LIMIT = 8;
let fetchActive = 0;
type FetchWaiter = { priority: FetchPriority; enqueuedAt: number; wake: () => void };
const fetchWaiters: FetchWaiter[] = [];
// 队列老化（审查 M6）：后台请求排队超过该时长后提升到交互同级（按入队
// 先后），防交互流持续插队把后台无限饿死；阈值大于典型交互突发窗口。
const FETCH_AGING_MS = 2000;
// 排队超时（复审 M5）：无 signal 请求也不能无限排队；排队超限抛
// QueueTimeoutError 让调用方落失败态，槽位不被僵尸等待者占用。
// 排队上限与网络超时独立（排队不计网络预算，见 F4）。
const FETCH_QUEUE_TIMEOUT_MS = 10000;
// 槽位快照（整改 M3）：启动门据此判预计排队——槽满/有等待者时
// 不启动注定被排队吃掉墙钟地板的请求，等槽释放后重新过门，
// 窗口耗尽仍未启动记可重试未知（gateSkipped/unchecked）。
export function fetchSlotState(): { active: number; waiters: number; limit: number } {
  return { active: fetchActive, waiters: fetchWaiters.length, limit: FETCH_CONCURRENCY_LIMIT };
}
async function acquireFetchSlot(signal: any, priority: FetchPriority = "interactive"): Promise<number> {
  if (signal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
  // 无等待者时直接占槽；有等待者时交互请求也不插队占空槽（防后台饿死反转），
  // 统一入队由 release 按优先级放行
  if (fetchActive < FETCH_CONCURRENCY_LIMIT && fetchWaiters.length === 0) { fetchActive += 1; return 0; }
  const t0 = Date.now();
  await new Promise<void>((resolve, reject) => {
    let queueTimer: any = null;
    const waiter: FetchWaiter = {
      priority,
      enqueuedAt: t0,
      wake: () => { cleanup(); resolve(); },
    };
    const cleanup = () => {
      if (queueTimer) clearTimeout(queueTimer);
      signal?.removeEventListener?.("abort", onAbort);
    };
    const removeWaiter = () => {
      const i = fetchWaiters.indexOf(waiter);
      if (i >= 0) fetchWaiters.splice(i, 1);
    };
    const onAbort = () => {
      removeWaiter();
      cleanup();
      reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    };
    queueTimer = setTimeout(() => {
      removeWaiter();
      cleanup();
      reject(Object.assign(new Error("queue timeout"), { name: "QueueTimeoutError" }));
    }, FETCH_QUEUE_TIMEOUT_MS);
    fetchWaiters.push(waiter);
    signal?.addEventListener?.("abort", onAbort);
  });
  return Date.now() - t0;
}
function releaseFetchSlot() {
  if (fetchWaiters.length === 0) {
    fetchActive = Math.max(0, fetchActive - 1);
    return;
  }
  // 槽位转移：交互优先、后台老化（排队 >FETCH_AGING_MS）升同级，
  // 同级严格按入队先后 FIFO（第三轮审查）：老化后台不得越过比它更早
  // 入队的交互请求，交互也不得越过更早入队的老化后台；active 不变，
  // 防新请求在等待者恢复前抢槽超限。
  const now = Date.now();
  let idx = -1;
  let earliest = Infinity;
  fetchWaiters.forEach((w, i) => {
    const eligible = w.priority === "interactive" || now - w.enqueuedAt >= FETCH_AGING_MS;
    if (eligible && w.enqueuedAt < earliest) { earliest = w.enqueuedAt; idx = i; }
  });
  if (idx < 0) idx = 0;
  const [next] = fetchWaiters.splice(idx, 1);
  next.wake();
}
// 占用一个全局请求槽执行 fn（网络诊断等强制单路由探测用）：只占预算，
// 不走竞速、不读不写路由记忆/熔断账。fn 内部须自带超时 race 落定，
// 落定即释放槽——挂死的 body 被 race 抛弃后也不漏槽。排队受 signal
// abort 与排队超时约束，排队时间不计入 fn 的单请求预算。
export async function withFetchSlot<T>(signal: any, priority: FetchPriority, fn: () => Promise<T>): Promise<T> {
  await acquireFetchSlot(signal, priority);
  try {
    return await fn();
  } finally {
    releaseFetchSlot();
  }
}
export async function fetchJson(rawUrl: string, authToken = "", timeoutMs?: number, signal?: any, priority: FetchPriority = "interactive", onQueueWait?: (ms: number) => void, opts?: { bypassSlot?: boolean }): Promise<any> {
  if (typeof fetch !== "function") throw new Error("fetch 不可用");
  // bypassSlot（审查 H1）：换源池下一波 attempt 专用——首波挂死占满
  // 全局槽时下一波仍须真正发出请求且不 abort 首波，故不占槽；
  // 并发上界由池候选截断（≤16）约束，普通路径不得传此项
  const bypass = !!opts?.bypassSlot;
  let queueWaitMs = 0;
  if (!bypass) {
    try {
      queueWaitMs = await acquireFetchSlot(signal, priority);
    } catch (e) {
      // 排队超时同样记超时日志；排队中被外部 abort 不记
      if (priority === "interactive") logNetworkFailure(rawUrl, e);
      throw e;
    }
  } else if (signal?.aborted) {
    throw Object.assign(new Error("aborted"), { name: "AbortError" });
  }
  if (onQueueWait) onQueueWait(queueWaitMs);
  try {
    return await fetchJsonInner(rawUrl, authToken, timeoutMs ?? 8000, signal);
  } catch (e) {
    // 后台预热/探活失败不记，防刷满环形日志挤掉用户路径问题
    if (priority === "interactive") logNetworkFailure(rawUrl, e);
    throw e;
  } finally {
    if (!bypass) releaseFetchSlot();
  }
}
// text-first 解析（搜索预算批，整改轮1 M1/M2、整改轮2 Low1/Low2）：
// 部分源不支持搜索时返回纯文本「暂不支持搜索」，res.json() 直接抛错
// 被当普通失败、永远标不上 unsupportedSearch。先剥前导空白+BOM 混排
// （部分源站/PHP 输出形态，如空格后跟 BOM，只剥行首 BOM 不够）尝试
// JSON.parse：成功返回——合法 JSON 条目字段含「不支持搜索」短语不得
// 丢弃结果/误标源；msg 是上层标定信号通道，list 非空时清掉 msg 中
// 的不支持信号（源站提示某分类不支持但同时返回结果，不得误标跳过），
// list 原样保留；仅解析失败的纯文本含该短语才合成 {msg,list:[]}，
// 上层现有 msg 检查自动标定跳过（list 空的合法 JSON 信号同样保留）。
// 文本为空/不可解析时回落 res.json()（兼容只给 json() 的响应形态；
// 真实 fetch 响应体已消费时 json() 会抛错，此时抛原始解析错误不掩盖）。
function clearUnsupportedSignalIfListNonEmpty(parsed: any): any {
  if (
    parsed && typeof parsed === "object" &&
    Array.isArray(parsed.list) && parsed.list.length > 0 &&
    typeof parsed.msg === "string" && parsed.msg.includes("不支持搜索")
  ) {
    return { ...parsed, msg: parsed.msg.replace(/不支持搜索/g, "") };
  }
  return parsed;
}
async function parseJsonResponse(res: any): Promise<any> {
  if (typeof res?.text !== "function") return clearUnsupportedSignalIfListNonEmpty(await res.json());
  const raw = await res.text();
  if (typeof raw === "string") {
    const text = raw.replace(/^[\s\uFEFF]+/, "");
    if (text.trim()) {
      try {
        return clearUnsupportedSignalIfListNonEmpty(JSON.parse(text));
      } catch (e) {
        if (text.includes("不支持搜索")) {
          return { msg: "暂不支持搜索", list: [] };
        }
        if (typeof res.json === "function") {
          try { return clearUnsupportedSignalIfListNonEmpty(await res.json()); } catch { /* 抛原始解析错误 */ }
        }
        throw e;
      }
    }
  }
  return clearUnsupportedSignalIfListNonEmpty(await res.json());
}
async function fetchJsonInner(rawUrl: string, authToken = "", timeoutMs?: number, signal?: any): Promise<any> {
  const ms = timeoutMs ?? 8000;
  if (typeof AbortController === "undefined") {
    const res0 = await fetch(rawUrl, authToken ? { headers: { Authorization: "Bearer " + authToken } } : undefined);
    if (!res0.ok) throw httpError(res0);
    return parseJsonResponse(res0);
  }
  const ctrl = new AbortController();
  // 首个 abort 原因定性（同 fetchWithTimeout）：自身超时给错误打
  // __lunaTimeoutMs 标记供上层记超时日志，外部/竞速 abort 不打
  let abortCause: "timeout" | "external" | null = null;
  const timer = setTimeout(() => {
    if (!abortCause) abortCause = "timeout";
    ctrl.abort();
  }, ms);
  const onAbort = () => {
    if (!abortCause) abortCause = "external";
    ctrl.abort();
  };
  if (signal?.aborted) onAbort();
  else signal?.addEventListener?.("abort", onAbort);
  try {
    const res = await fetch(rawUrl, { ...(authToken ? { headers: { Authorization: "Bearer " + authToken } } : {}), signal: ctrl.signal });
    if (!res.ok) throw httpError(res);
    return await parseJsonResponse(res); // 定时器保持到响应体消费完，慢 body 同样受超时约束
  } catch (e: any) {
    if (abortCause === "timeout" && e && typeof e === "object") e.__lunaTimeoutMs = ms;
    throw e;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.("abort", onAbort);
  }
}
// 直连竞速 + 路由记忆（修复二期）：填了代理时 CMS 请求先行路（有记忆
// 走记忆路、无记忆直连）800ms 未回对冲另一路，先到者胜并取消另一路；
// 胜出路由按源记忆 24h，两路都失败才算源失败并清记忆。竞速只占 1 槽。
// 路由表由 App 启动时从 luna-source-routes 注入，变化经回调落盘。
export type SourceRoute = { route: "direct" | "proxy"; at: number };
let sourceRoutes: Record<string, SourceRoute> = {};
let sourceRoutesPersist: ((routes: Record<string, SourceRoute>) => any) | null = null;
// 路由落盘串行链（审查 M7）：并发 record 的异步写按序执行，旧快照
// 不得后完成覆盖新快照
let sourceRoutesPersistChain: Promise<any> = Promise.resolve();
let sourceRoutesInjected = false;
export function setSourceRoutes(routes: Record<string, SourceRoute>, persist?: (routes: Record<string, SourceRoute>) => any) {
  const injected = routes && typeof routes === "object" ? { ...routes } : {};
  // 首次注入合并（审查 M7）：水合前已竞速记下的较新路由不被注入旧表
  // 覆盖；之后注入以存储为准（过期记忆须能被重新竞速）
  if (!sourceRoutesInjected) {
    for (const [k, v] of Object.entries(sourceRoutes)) {
      if (!injected[k] || v.at >= injected[k].at) injected[k] = v;
    }
  }
  sourceRoutesInjected = true;
  sourceRoutes = injected;
  sourceRoutesPersist = persist || null;
}
export function getSourceRoutes(): Record<string, SourceRoute> {
  return { ...sourceRoutes };
}
const ROUTE_MEMORY_MS = 24 * 3600 * 1000;
const ROUTE_RACE_DELAY_MS = 800;
function sourceRouteKey(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    return (u.origin + u.pathname).replace(/\/+$/, "");
  } catch {
    return rawUrl.split("?")[0].replace(/\/+$/, "");
  }
}
function recordSourceRoute(key: string, route: "direct" | "proxy" | null) {
  if (route) sourceRoutes[key] = { route, at: Date.now() };
  else delete sourceRoutes[key];
  if (sourceRoutesPersist) {
    const persist = sourceRoutesPersist;
    const snapshot = { ...sourceRoutes };
    sourceRoutesPersistChain = sourceRoutesPersistChain
      .then(() => persist(snapshot))
      .catch(() => { /* 落盘失败不阻断请求 */ });
  }
}

// 竞速选项（五问题 P1）：是否竞速由调用方显式声明，不再只靠 URL 猜测；
// 默认保持现状（带 ac= 的 CMS 请求竞速、interactive 才记路由、记忆路
// 独占 60% 预算）。豆瓣显式 race+hedgeMs 上限+recordRoute+isUsable。
export type RouteLegInfo = {
  route: "direct" | "proxy";
  ms: number;
  // aborted：竞速落败在途腿被胜者取消，不记 fail（整改 M7）
  outcome: "win" | "fail" | "timeout" | "aborted";
  errorKind?: string;
  // searchCmsByTitle 两段标记：list / fallback（整改 M7 累计回报）
  stage?: string;
};
export type RouteInfo = { route: "direct" | "proxy"; ms: number; legs: RouteLegInfo[] };
// 腿错误分类（脱敏短码）：dns/timeout/http-<码>/network/abort
export function routeLegErrorKind(e: unknown): string {
  const err = e as { name?: unknown; message?: unknown; __lunaTimeoutMs?: unknown } | null;
  const msg = String(err?.message ?? e ?? "");
  if (isDnsFailureMessage(msg)) return "dns";
  if (typeof err?.__lunaTimeoutMs === "number" || err?.name === "QueueTimeoutError") return "timeout";
  const m = msg.match(/HTTP\s*(\d+)/);
  if (m) return `http-${m[1]}`;
  if (err?.name === "AbortError") return "abort";
  return "network";
}
export type FetchJsonOptions = {
  race?: boolean;
  hedgeMs?: number;
  // 搜索路径（方案 A）：有路由记忆时先行路拿满腿预算、不再二次切 60%，
  // rememberedHedgeMs 未回才对冲另一路；无记忆维持 800ms 对冲。
  // 与豆瓣 hedgeMs（有无记忆都封顶独占时长）语义独立，互不影响。
  rememberedHedgeMs?: number;
  recordRoute?: boolean;
  isUsable?: (d: any) => boolean;
  // CR-20261231：onRoute 附双腿耗时/结果/错误类（脱敏：legs 只带
  // route/ms/outcome/errorKind，不含 URL/token），池 attempt 日志
  // 据此分因（源站不可达/路由/预算），不再「原因未知全超时」
  onRoute?: (info: RouteInfo) => void;
  // 换源池下一波专用槽位旁路（审查 H1，见 fetchJson 注释）
  bypassSlot?: boolean;
  // 腿阶段标记（searchCmsByTitle list/fallback），写入 legs.stage
  stage?: string;
};

// 经通用代理转发（proxyBase 为空时用 App 注入的当前通用代理；都为空则直连）。
export async function fetchJsonViaProxy(rawUrl: string, proxyBase = "", authToken = "", timeoutMs?: number, signal?: any, priority: FetchPriority = "interactive", onQueueWait?: (ms: number) => void, opts?: FetchJsonOptions): Promise<any> {
  const proxy = (proxyBase || currentGeneralProxy || "").trim();
  const raceEnabled = opts?.race ?? /[?&]ac=/.test(rawUrl);
  if (!proxy || !raceEnabled) {
    if (!opts?.onRoute) {
      return fetchJson(proxyFetchUrl(rawUrl, proxy), authToken, timeoutMs, signal, priority, onQueueWait, { bypassSlot: opts?.bypassSlot });
    }
    const route: "direct" | "proxy" = proxy ? "proxy" : "direct";
    const t0 = Date.now();
    try {
      const d = await fetchJson(proxyFetchUrl(rawUrl, proxy), authToken, timeoutMs, signal, priority, onQueueWait, { bypassSlot: opts?.bypassSlot });
      const ms = Date.now() - t0;
      opts.onRoute({ route, ms, legs: [{ route, ms, outcome: "win", ...(opts.stage ? { stage: opts.stage } : {}) }] });
      return d;
    } catch (e) {
      const ms = Date.now() - t0;
      const errorKind = routeLegErrorKind(e);
      opts.onRoute({
        route, ms,
        legs: [{
          route, ms,
          outcome: errorKind === "timeout" ? "timeout" : errorKind === "abort" ? "aborted" : "fail",
          errorKind, ...(opts.stage ? { stage: opts.stage } : {}),
        }],
      });
      throw e;
    }
  }
  const key = sourceRouteKey(rawUrl);
  const remembered = sourceRoutes[key];
  const fresh = remembered && Date.now() - remembered.at < ROUTE_MEMORY_MS ? remembered.route : null;
  // 竞速只占 1 个全局槽（审查 H1）：外层 acquire 一次，双腿走 inner
  // 不再各自占槽；搜索并发 4 源竞速不再吃满 8 槽饿死其他请求。
  // 记忆路单发（复审 H2）：有新鲜记忆只发记忆路，失败才对冲另一路，
  // 不再 800ms 双发压代理；记忆路预算分段（60%）给对冲路留时间。
  // 无记忆才直连先行、800ms 未回对冲代理。
  // 后台请求不记不清路由（复审 M4）：后台胜负不锁死/清掉交互路由。
  const bypass = !!opts?.bypassSlot;
  let queueWaitMs = 0;
  if (!bypass) {
    try {
      queueWaitMs = await acquireFetchSlot(signal, priority);
    } catch (e) {
      if (priority === "interactive") logNetworkFailure(rawUrl, e);
      throw e;
    }
  } else if (signal?.aborted) {
    throw Object.assign(new Error("aborted"), { name: "AbortError" });
  }
  if (onQueueWait) onQueueWait(queueWaitMs);
  try {
    const t0 = Date.now();
    const budget = timeoutMs ?? 8000;
    const first: "direct" | "proxy" = fresh || "direct";
    const second: "direct" | "proxy" = first === "proxy" ? "direct" : "proxy";
    const runLeg = (route: "direct" | "proxy", legSignal: any, legMs: number) =>
      fetchJsonInner(route === "proxy" ? proxyFetchUrl(rawUrl, proxy) : rawUrl, authToken, Math.max(1, legMs), legSignal);
    return await new Promise<any>((resolve, reject) => {
      let done = false;
      let firstErr: any = null;
      let secondErr: any = null;
      let secondStarted = false;
      // isUsable 为假的成功响应（豆瓣空 subjects/反爬）：不判胜、立即
      // 对冲另一路；两路都不可用（或一路不可用一路网络失败）返回最后
      // 一份不可用响应落空态，只有两路都网络失败才抛错
      let firstDone = false;
      let secondDone = false;
      let unusableData: any = undefined;
      let hasUnusable = false;
      const recordRoute = opts?.recordRoute ?? priority === "interactive";
      // 双腿记录（CR-20261231）：每腿启动时刻/落定结果，win/fail 时
      // 经 onRoute 回报（在途落败腿记 fail/abort，耗时至落定时刻）
      const legStart: Partial<Record<"direct" | "proxy", number>> = {};
      const legDone: Partial<Record<"direct" | "proxy", RouteLegInfo>> = {};
      const markLeg = (route: "direct" | "proxy", outcome: RouteLegInfo["outcome"], errorKind?: string) => {
        if (legDone[route]) return;
        legDone[route] = {
          route,
          ms: Math.max(0, Date.now() - (legStart[route] ?? t0)),
          outcome,
          ...(errorKind ? { errorKind } : {}),
          ...(opts?.stage ? { stage: opts.stage } : {}),
        };
      };
      const emitRoute = (route: "direct" | "proxy") => {
        if (!opts?.onRoute) return;
        (["direct", "proxy"] as const).forEach((r) => {
          if (legStart[r] !== undefined && !legDone[r]) markLeg(r, "aborted", "abort");
        });
        opts.onRoute({
          route,
          ms: Date.now() - t0,
          legs: (["direct", "proxy"] as const)
            .filter((r) => legDone[r])
            .map((r) => legDone[r] as RouteLegInfo),
        });
      };
      const firstCtrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      const secondCtrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      const onOuterAbort = () => { firstCtrl?.abort(); secondCtrl?.abort(); };
      if (signal?.aborted) onOuterAbort();
      else signal?.addEventListener?.("abort", onOuterAbort);
      const cleanup = () => {
        if (raceTimer) clearTimeout(raceTimer);
        signal?.removeEventListener?.("abort", onOuterAbort);
      };
      const win = (route: "direct" | "proxy", d: any) => {
        if (done) return;
        done = true;
        cleanup();
        (route === first ? secondCtrl : firstCtrl)?.abort();
        if (!signal?.aborted && recordRoute) recordSourceRoute(key, route);
        markLeg(route, "win");
        emitRoute(route);
        resolve(d);
      };
      const fail = () => {
        if (done) return;
        done = true;
        cleanup();
        // §5.2 空腿不吞瞬时性：空(E)+瞬时(T) 抛聚合供重试判定；
        // 空+确定性/空 resolve 空落失败行；外部 abort 不 resolve
        if (hasUnusable && !signal?.aborted) {
          const errs = [firstErr, secondErr].filter(Boolean);
          if (!errs.some((e: any) => isRetryableFetchError(e))) { emitRoute(first); resolve(unusableData); return; }
        }
        // 两路都失败才算源失败；清记忆下次重新竞速（后台不清，复审 M4）
        if (!signal?.aborted && recordRoute) recordSourceRoute(key, null);
        // 双腿聚合（退步4）：保留两腿错误供重试分类（§5.2 矩阵）。
        // C1：聚合体用新 Error，不复用任一腿错误——复用会让聚合体
        // 自引用自身（__lunaLegErrors 含自己）且污染原错误对象；
        // 名称/超时/形状标记从代表腿复制，消息口径不变
        const legErrors = [firstErr, secondErr].filter(Boolean);
        if (hasUnusable) legErrors.push(Object.assign(new Error("empty"), { __lunaEmptyLeg: true }));
        const repErr: any = secondErr || firstErr || null;
        const aggErr: any = new Error(repErr?.message || "连接失败");
        if (repErr && typeof repErr === "object") {
          if (repErr.name) aggErr.name = repErr.name;
          if (typeof repErr.__lunaTimeoutMs === "number") aggErr.__lunaTimeoutMs = repErr.__lunaTimeoutMs;
          if (repErr.__lunaShapeError) aggErr.__lunaShapeError = repErr.__lunaShapeError;
        }
        // L5 Retry-After 只取瞬时(T)腿：确定性腿（如 403）的
        // Retry-After 不得拖长重试等待
        const raVals = legErrors
          .filter((e: any) => isRetryableFetchError(e))
          .map((e: any) => e?.__lunaRetryAfterMs)
          .filter((v: any) => typeof v === "number");
        if (raVals.length) aggErr.__lunaRetryAfterMs = Math.max(...raVals);
        if (legErrors.length > 1) aggErr.__lunaLegErrors = legErrors;
        emitRoute(first);
        reject(aggErr);
      };
      const onUnusable = (d: any, isFirst: boolean) => {
        if (done) return;
        unusableData = d;
        hasUnusable = true;
        if (signal?.aborted) { fail(); return; }
        if (isFirst) {
          startSecond();
          // C1 反序：对冲路先回不可用（secondDone 且无 secondErr）、
          // 先行路后回不可用时两路均已落定，须回不可用响应落定，
          // 只查 secondErr 会无人落定挂死并泄漏全局槽
          if (secondErr || secondDone) fail();
        } else if (firstErr || firstDone) fail();
        // 第二路不可用而第一路仍在途：等第一路落定（胜/不可用/失败）
      };
      const startSecond = () => {
        if (done || secondStarted) return;
        secondStarted = true;
        const remain = budget - (Date.now() - t0);
        // C1：先行路不可用（空响应）也算已落定，预算耗尽须回不可用
        // 响应落定，不得只等 firstErr 而悬挂泄漏全局槽
        if (remain <= 0) { if (firstErr || hasUnusable) fail(); return; }
        legStart[second] = Date.now();
        runLeg(second, secondCtrl?.signal, remain)
          .then((d) => {
            secondDone = true;
            if (opts?.isUsable && !opts.isUsable(d)) { markLeg(second, "fail", "unusable"); onUnusable(d, false); return; }
            win(second, d);
          })
          .catch((e) => {
            secondDone = true;
            secondErr = e;
            const kind = routeLegErrorKind(e);
            markLeg(second, kind === "timeout" ? "timeout" : kind === "abort" ? "aborted" : "fail", kind);
            // C1：先行路已回不可用响应时对冲路失败/超时即落定（回
            // 不可用响应）；先行路仍在途时等其胜负，不提前失败
            if (firstErr || hasUnusable || signal?.aborted) fail();
          });
      };
      // 有记忆且调用方给了 hedgeMs 上限（豆瓣）：记忆路最多独占
      // hedgeMs 就对冲，不再独占 60% 预算（代理慢时不卡 4.8 秒）。
      // 搜索路径 rememberedHedgeMs：有记忆先行路拿满腿预算，
      // rememberedHedgeMs 未回才对冲（对冲路拿剩余预算）；
      // 无记忆维持 800ms 对冲，不受 rememberedHedgeMs 影响。
      const hedgeCap = typeof opts?.hedgeMs === "number" && opts.hedgeMs > 0 ? opts.hedgeMs : null;
      const rememberedHedge = fresh && typeof opts?.rememberedHedgeMs === "number" && opts.rememberedHedgeMs > 0
        ? opts.rememberedHedgeMs : null;
      const raceTimer = fresh && hedgeCap === null && rememberedHedge === null
        ? null
        : setTimeout(startSecond, Math.min(rememberedHedge ?? hedgeCap ?? ROUTE_RACE_DELAY_MS, Math.max(1, budget - 1)));
      const firstBudget = fresh && hedgeCap === null && rememberedHedge === null ? Math.max(1, Math.ceil(budget * 0.6)) : budget;
      legStart[first] = Date.now();
      runLeg(first, firstCtrl?.signal, firstBudget)
        .then((d) => {
          firstDone = true;
          if (opts?.isUsable && !opts.isUsable(d)) { markLeg(first, "fail", "unusable"); onUnusable(d, true); return; }
          win(first, d);
        })
        .catch((e) => {
          firstDone = true;
          firstErr = e;
          const kind = routeLegErrorKind(e);
          markLeg(first, kind === "timeout" ? "timeout" : kind === "abort" ? "aborted" : "fail", kind);
          if (done) return;
          if (signal?.aborted) { fail(); return; }
          // 先行路先失败不等 800ms，立即对冲另一路
          startSecond();
          if (secondErr || hasUnusable) fail();
        });
    });
  } catch (e) {
    // 竞速两路终败才记一条（单腿落败不记）；后台不记防刷屏
    if (priority === "interactive") logNetworkFailure(rawUrl, e);
    throw e;
  } finally {
    if (!bypass) releaseFetchSlot();
  }
}

// 按片名搜源：ac=list 小响应优先（实测 1.9KB vs videolist 6.9KB）。
// 回落 ac=videolist 的条件（审查 H2，第四轮收窄）：list 空、list 无
// 标题相关条目（假阴性/源忽略 wd 返回无关列表）、相关条目全缺字段
// （每条 vod_pic 与 vod_year 皆空）或首条字段缺失（undefined/null）。
// 第四批：相关条目全无图（vod_pic/vod_pic_thumb 皆空）亦回落补图，
// 不终局占位；vod_year:0 年份未知单字段为空不触发，非首条个别缺
// 字段也不回落。两段共享 timeoutMs
// 预算，list 段固定地板 4000ms（CR-20261231，不再 60% 切分）；回落结果按 vod_id/片名合并
// 补字段，不丢 list 已有条目。
export type SearchCmsOptions = {
  // 搜索路径（方案 A）：list 腿上限由调用方按有效预算公式给定
  // listCap=clamp(effective-1500,3000,4000)，不再按总预算 60% 切分；
  // 整改 M7：池路径（reserveMs 在场）默认固定地板 4000ms（旧
  // 60% 切分使池候选恒约 4.8s 被帽截断）；非池默认 60% 腿帽。
  // 显式值优先。
  listCapMs?: number;
  // 池路径不传默认 1500（记忆路 1.5s 未回即对冲）；非池不套
  // 1500，记忆路 60% 独占后对冲（整改 M7）；显式值优先
  rememberedHedgeMs?: number;
  // 胜出路由+双腿耗时/结果（脱敏），池 attempt 日志分因用
  onRoute?: (info: RouteInfo) => void;
  // 换源池下一波专用槽位旁路（审查 H1），list/回落两腿同口径
  bypassSlot?: boolean;
  // 搜索段预留（审查 H1 后半）：回落腿不得吃满 timeoutMs，须给
  // 调用方后续详情段留 reserveMs；list 腿不受此限（无命中时详情
  // 无从谈起，list 慢赢家不提前误杀）
  reserveMs?: number;
  // 第六批①D 池路径：健康序名次（0 基）+池剩余，list 超时且
  // 前 4 名/剩余>=2500 回落 videolist 一次；hedgeMs 池代理
  // 对冲延迟（池默认 2000，非池不外溢、显式传参才生效）
  poolRank?: number;
  poolRemainMs?: number;
  hedgeMs?: number;
};
export async function searchCmsByTitle(api: string, title: string, timeoutMs: number, signal?: any, priority: FetchPriority = "interactive", allowFallback = true, onSlotAcquired?: (queueWaitMs: number) => void, opts?: SearchCmsOptions): Promise<any> {
  const base = `${api.replace(/\/+$/, "")}/`;
  const wd = encodeURIComponent(title);
  const t0 = Date.now();
  let queueWaitMs = 0;
  // 整改 M7 默认口径只属池路径：opts.reserveMs 在场（换源池）才
  // list 地板 4000 + rememberedHedge 1500；非池默认回旧口径
  // list 腿 60% 腿帽、记忆路 60% 独占后对冲，不外溢搜索/详情
  // 等非池调用方。显式 listCapMs/rememberedHedgeMs 仍优先。
  const isPoolPath = !!opts && opts.reserveMs !== undefined;
  const listMs = typeof opts?.listCapMs === "number" && opts.listCapMs > 0
    ? Math.max(1, Math.min(timeoutMs, Math.ceil(opts.listCapMs)))
    : isPoolPath
      ? Math.max(1, Math.min(timeoutMs, 4000))
      : Math.max(1, Math.min(timeoutMs, Math.ceil(timeoutMs * 0.6)));
  // onRoute 累计 list+回落两段 legs（leg 带 stage），末次回报含
  // 全程双腿，不只记末腿（整改 M7）
  const routeLegs: RouteLegInfo[] = [];
  const cumulativeOnRoute = opts?.onRoute
    ? (info: RouteInfo) => {
        routeLegs.push(...info.legs);
        opts.onRoute?.({ route: info.route, ms: info.ms, legs: [...routeLegs] });
      }
    : undefined;
  const fetchOptsFor = (stage: string): FetchJsonOptions => ({
    // 第六批①D：池路径代理对冲 800→2000（路由记忆 1500 不变）；
    // 直连快速 fail 立即对冲不变（fetchJsonViaProxy 先行腿失败
    // 即 startSecond）；非池不传 hedgeMs 口径不外溢
    hedgeMs: typeof opts?.hedgeMs === "number" && opts.hedgeMs > 0
      ? opts.hedgeMs
      : isPoolPath ? POOL_PROXY_HEDGE_MS : undefined,
    rememberedHedgeMs: typeof opts?.rememberedHedgeMs === "number" && opts.rememberedHedgeMs > 0
      ? opts.rememberedHedgeMs
      : isPoolPath ? 1500 : undefined,
    bypassSlot: opts?.bypassSlot,
    onRoute: cumulativeOnRoute,
    stage,
  });
  // L-A：每腿取槽后回调本腿排队等待，调用方记健康耗时时扣除
  let d: { list?: unknown; total?: unknown; msg?: unknown } | null | undefined;
  try {
    d = await fetchJsonViaProxy(`${base}?ac=list&wd=${wd}`, "", "", listMs, signal, priority, (ms) => { queueWaitMs = ms; onSlotAcquired?.(ms); }, fetchOptsFor("list"));
  } catch (err) {
    const e = err as { __lunaTimeoutMs?: unknown; name?: unknown } | null;
    // 第六批①D：池路径 list 超时不再直接判死——前 4 名且池
    // 剩余>=2500 回落 ac=videolist 一次（自带集表免补详情，
    // 预算=剩余-1500 下限 1000）；第 5 名/剩余不足/非超时
    // 原样抛。回落空不冒充命中，形状错误带标记不洗成功空。
    const timedOut = !signal?.aborted
      && (typeof e?.__lunaTimeoutMs === "number" || e?.name === "QueueTimeoutError"
        || (e?.name === "AbortError" && Date.now() - t0 >= listMs - 5));
    const decision = poolVideolistFallbackDecision({
      rank: typeof opts?.poolRank === "number" ? opts.poolRank : -1,
      poolRemainMs: typeof opts?.poolRemainMs === "number"
        ? opts.poolRemainMs - Math.max(0, Date.now() - t0 - queueWaitMs) : 0,
      listOutcome: timedOut ? "timeout" : "error",
    });
    if (!decision.fallback) throw e;
    const d2 = await fetchJsonViaProxy(
      `${base}?ac=videolist&wd=${wd}`, "", "", decision.budgetMs, signal, priority,
      (ms) => onSlotAcquired?.(ms), fetchOptsFor("fallback"),
    );
    if (isShapeBrokenList(d2)) {
      const obj = d2 && typeof d2 === "object" && !Array.isArray(d2) ? d2 : null;
      return obj ? { ...obj, __lunaShapeError: true } : { list: [], __lunaShapeError: true };
    }
    return d2;
  }
  const list = sanitizeCmsList(d?.list);
  const norm = (x: unknown) => String(x || "").toLowerCase().replace(/[\s·・:：\-—_()（）【】\[\]]/g, "");
  const q = norm(title);
  const relevant = list.filter((v: any) => {
    const name = norm(v?.vod_name);
    if (!!name && !!q && (name.includes(q) || q.includes(name))) return true;
    // 演员/导演命中也算相关（搜索相关性过滤口径），不误判假阴性回落
    return !!q && (norm(v?.vod_actor).includes(q) || norm(v?.vod_director).includes(q));
  });
  const emptyField = (x: any) => x === undefined || x === null || x === "" || x === 0;
  const lacksAllFields = (v: any) => emptyField(v?.vod_pic) && emptyField(v?.vod_year);
  const firstFieldAbsent = relevant.length > 0 && (relevant[0]?.vod_pic == null || relevant[0]?.vod_year == null);
  // 第四批调查：ac=list 相关条目全无图（vod_pic 与 vod_pic_thumb 皆空）
  // 不终局——回落 videolist 补图，不让占位海报成最终态；任一条有图不回落
  const lacksPoster = (v: any) => emptyField(v?.vod_pic) && emptyField(v?.vod_pic_thumb);
  const noPosterAtAll = relevant.length > 0 && relevant.every(lacksPoster);
  // 复审残留：allowFallback=false 时字段缺失的全部形态（全缺
  // pic+year、首条字段缺失、年份未知/0/空、全无图）一律禁
  // videolist 回落，不为补字段双倍请求；allowFallback=true
  // 时口径不变（任一缺字段形态都回落补齐）
  const missingFields = allowFallback && relevant.length > 0
    && (relevant.every(lacksAllFields) || firstFieldAbsent || noPosterAtAll);
  // 相关 0 防双倍大响应（复审 M3）：源忽略 wd 时 list 已是整页无关
  // 条目（total 巨大/满页），再发 videolist 只会再拉一份 91KB 级
  // 无关列表；仅小列表相关 0（疑似假阴性）才回落。
  const total = Number(d?.total) || 0;
  const wdIgnored = relevant.length === 0 && list.length > 0 && (total > 50 || list.length >= 20);
  // 空结果/缺字段回落受 allowFallback 控制（搜索仅首源，防真无结果
  // 全池双倍请求）；假阴性（相关 0 小列表）回落不受限。msg 已明确不支持
  // 搜索（整改轮1 M3）不回落 videolist 再问一遍同一结论，只发 1 请求
  const unsupportedSearch = String(d?.msg || "").includes("不支持搜索");
  // 形状错误（整改 M5）：list 非数组不是成功空。回落 videolist
  // 能救出真结果才算成功；回落仍空/失败时带 __lunaShapeError
  // 标记返回，上层记 deterministic 证据，不冒充成功空/没找到。
  const shapeBroken = !unsupportedSearch && isShapeBrokenList(d);
  // 二轮 M1：形状错误所有出口统一打标记（含顶层 null/字符串/数组
  // 非对象与无回落资格/预算耗尽/回落失败），上层一律记
  // deterministic，不洗成成功空；回落救出真结果才不带标记
  const markShape = (x: unknown): unknown => {
    // 本腿或回落腿任一形状错误（list 非数组/顶层非对象）都打
    // 标记；明确不支持搜索（msg）不算形状错误、原样返回
    const obj = x && typeof x === "object" && !Array.isArray(x)
      ? x as { list?: unknown; msg?: unknown } : null;
    const broken = shapeBroken || isShapeBrokenList(x);
    if (!broken || String(obj?.msg || "").includes("不支持搜索")) return x;
    return obj ? { ...obj, __lunaShapeError: true } : { list: [], __lunaShapeError: true };
  };
  const needsFallback = !unsupportedSearch && ((list.length === 0 && allowFallback) || (list.length > 0 && ((relevant.length === 0 && !wdIgnored) || missingFields)));
  if (!needsFallback) return markShape(d);
  // 回落预算不被排队吃（复审 M6）：墙钟扣除 list 段排队等待，
  // 只按实际网络耗时扣预算；reserveMs 为后续详情段预留（H1）
  const reserveMs = typeof opts?.reserveMs === "number" && opts.reserveMs > 0 ? opts.reserveMs : 0;
  const remain = timeoutMs - reserveMs - Math.max(0, Date.now() - t0 - queueWaitMs);
  if (remain <= 0) return markShape(d);
  let d2: any;
  try {
    d2 = await fetchJsonViaProxy(`${base}?ac=videolist&wd=${wd}`, "", "", remain, signal, priority, (ms) => onSlotAcquired?.(ms), fetchOptsFor("fallback"));
  } catch (e) {
    if (signal?.aborted) throw e;
    return markShape(d); // 回落失败保留 list 结果（形状错误带标记），不把已有结果变失败
  }
  const list2 = sanitizeCmsList(d2?.list);
  if (list2.length === 0) {
    // videolist 也无结果时保留 list 响应（含不支持搜索 msg 供健康记账）；
    // list 腿形状错误且回落未救出结果：标记形状错误供上层记
    // deterministic（回落空不能把形状错误洗成成功空）
    const out = String(d?.msg || "").includes("不支持搜索") ? d : (list.length > 0 ? d : d2);
    return markShape(out);
  }
  if (list.length === 0 || relevant.length === 0) return d2;
  // 合并补字段：videolist 条目按 vod_id 优先、片名次之匹配 list 条目，
  // 只补 list 缺失字段，保留 list 顺序与已有值
  // 空键不入表（Low）：vod_id 缺失/0、片名为空的条目互相误匹配补错字段
  const idKey = (v: any) => {
    const id = String(v?.vod_id ?? "").trim();
    return id && id !== "0" ? id : "";
  };
  const byId = new Map(list2.filter((v: any) => idKey(v)).map((v: any) => [idKey(v), v]));
  const byName = new Map(list2.filter((v: any) => norm(v?.vod_name)).map((v: any) => [norm(v?.vod_name), v]));
  const merged = list.map((v: any) => {
    const full: any = (idKey(v) ? byId.get(idKey(v)) : undefined) || (norm(v?.vod_name) ? byName.get(norm(v?.vod_name)) : undefined);
    if (!full) return v;
    const out: any = { ...full, ...v };
    for (const k of ["vod_pic", "vod_pic_thumb", "vod_year", "vod_remarks", "type_name", "vod_actor", "vod_director", "vod_content", "vod_play_url"]) {
      if (out[k] === undefined || out[k] === "" || out[k] === 0) out[k] = full[k];
    }
    return out;
  });
  return { ...d, list: merged };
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
// 只认路径后缀（审查 L2）：query/fragment 里含 .m3u8 的云播页
// （?file=ep1.m3u8）不得误判直链；路径真 .m3u8 带 query/fragment 仍是
export const isM3u8Url = (u: string) => /\.m3u8$/i.test(String(u || "").trim().split(/[?#]/)[0]);
export function resolveHlsUrl(rawUrl: string, proxyBase: string): string {
  const base = (proxyBase || "").trim().replace(/\/+$/, "");
  if (!base || !/^https?:\/\//i.test(rawUrl)) return rawUrl;
  return base + "/proxy?url=" + encodeURIComponent(rawUrl);
}
// CMS 播放地址：$$$ 分隔多线路组、组内 name$url 以 # 分隔（2026-12-23
// 主线①a）：解析全部组，优先选 .m3u8 直链组——多线路源第一组常是云播
// 页面（hyyun/jsyun/hnyun），喂播放器必然 error。选组口径：m3u8 集数
// 最多者胜（混合组按 m3u8 集数计），并列时纯 m3u8 组胜混合组、再比
// 总集数、再取第一组；全组无 m3u8 回落第一组（旧口径）。选中组为
// 混合组时云播集清地址留空位（审查 L1 不喂播放器 + Low2 保集号：
// 集号=组内原始位置，压缩会使跨源续播 ep 索引错位，空位集名保留、
// url="" 表示该集在该源不可播）；全云播回落不丢集。集数=原组集数，
// parse 与 probe.firstEpisodeUrl 共用。
export function parseCmsPlayUrl(raw: string): Array<{ name: string; url: string }> {
  if (!raw || typeof raw !== "string") return [];
  const groups = raw.split("$$$").map((group) => {
    const eps: Array<{ name: string; url: string }> = [];
    group.split("#").forEach((part) => {
      const i = part.lastIndexOf("$");
      if (i > 0 && part.slice(i + 1).trim()) eps.push({ name: part.slice(0, i) || `第${eps.length + 1}集`, url: part.slice(i + 1).trim() });
      // 部分源 vod_play_url 是裸 URL、无「名字$」前缀，按单集处理
      else if (/^https?:\/\//i.test(part.trim())) eps.push({ name: `第${eps.length + 1}集`, url: part.trim() });
    });
    return eps;
  }).filter((eps) => eps.length > 0);
  if (groups.length === 0) return [];
  const score = (eps: Array<{ name: string; url: string }>) => {
    const m3u8Count = eps.filter((e) => isM3u8Url(e.url)).length;
    return [m3u8Count, m3u8Count === eps.length ? 1 : 0, eps.length];
  };
  let best = groups[0];
  let bestScore = score(best);
  if (bestScore[0] === 0 && groups.every((g) => score(g)[0] === 0)) return best;
  for (const g of groups.slice(1)) {
    const sc = score(g);
    if (sc[0] > bestScore[0]
      || (sc[0] === bestScore[0] && sc[0] > 0 && (sc[1] > bestScore[1]
        || (sc[1] === bestScore[1] && sc[2] > bestScore[2])))) {
      best = g;
      bestScore = sc;
    }
  }
  // 混合组云播集清地址留空位（L1+Low2）；此处 best 必含 m3u8
  return best.map((e) => (isM3u8Url(e.url) ? e : { name: e.name, url: "" }));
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
// 海报/台标地址归一与校验：// 补 https、http 保原 scheme 不升级（第四批调查：
// 升级 https 会让仅 http 的图床在代理腿也取不到；直连腿由 PosterImage 升级
// https 避 cleartext，代理腿传原始 http）；相对路径（/ 开头、含 / 的路径、
// 或带图片扩展名的裸文件名）按 base 的 origin 补全；其余（裸词、非 http(s) scheme、
// 带空白/尖括号的垃圾串、无 base 的相对路径）一律丢弃回 ""，避免把垃圾当图片地址渲染。
export function validPosterUrl(raw: any, base?: string): string {
  if (typeof raw !== "string") return "";
  const u = raw.trim();
  if (!u || /[\s<>"'`]/.test(u)) return "";
  const hostOk = (host: string) => host.includes(".") && !host.startsWith(".") && !host.endsWith(".");
  if (/^\/\//.test(u) || /^https?:\/\//i.test(u)) {
    const abs = u.replace(/^\/\//, "https://");
    try {
      const parsed = new URL(abs);
      return (parsed.protocol === "https:" || parsed.protocol === "http:") && hostOk(parsed.hostname) ? abs : "";
    } catch {
      return "";
    }
  }
  // 其它 scheme（javascript:/data:/ftp: 等）不是海报地址
  if (/^[a-z][a-z0-9+.-]*:/i.test(u)) return "";
  const looksLikePath = u.startsWith("/") || u.includes("/") || /\.(?:jpe?g|png|webp|gif|avif|svg)(?:[?#].*)?$/i.test(u);
  if (!looksLikePath || !base) return "";
  try {
    const baseUrl = new URL(String(base).trim().replace(/^\/\//, "https://"));
    const resolved = new URL(u, baseUrl.origin + "/");
    // 相对路径保 base 原 scheme（http 源站的相对海报仍 http，代理腿可取）
    return (resolved.protocol === "https:" || resolved.protocol === "http:") && hostOk(resolved.hostname) ? resolved.toString() : "";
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
// HTML 实体解码：简介常带 &nbsp; 等实体，strip 标签后必须解码再上屏
export function decodeHtmlEntities(text: string): string {
  return String(text || "")
    .replace(/&nbsp;?/gi, " ")
    .replace(/&#(\d+);?/g, (_m, n) => { try { return String.fromCodePoint(Number(n)); } catch { return ""; } })
    .replace(/&#x([0-9a-f]+);?/gi, (_m, n) => { try { return String.fromCodePoint(parseInt(n, 16)); } catch { return ""; } })
    .replace(/&quot;?/gi, '"')
    .replace(/&apos;?/gi, "'")
    .replace(/&lt;?/gi, "<")
    .replace(/&gt;?/gi, ">")
    .replace(/&amp;?/gi, "&");
}
export const cleanHtmlText = (text: string): string =>
  decodeHtmlEntities(String(text || "").replace(/<[^>]+>/g, "")).replace(/[ \t]+/g, " ").trim();
// CMS 列表净化（M3）：只留带有效片名的对象条目，null/字符串/数字/空对象
// 等畸形条目过滤，净化后为空按空列表落定，绝不让 mapCmsVod 抛错挂死竞速。
export function sanitizeCmsList(raw: any): any[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((v: any) => !!v && typeof v === "object" && !Array.isArray(v)
    && typeof v.vod_name === "string" && v.vod_name.trim().length > 0);
}
export function mapCmsVod(v0: any, sourceName: string, sourceApi: string, sourceDetailUrl = ""): any {
  const v = v0 && typeof v0 === "object" ? v0 : {};
  const pic = validPosterUrl(v.vod_pic, sourceApi || sourceDetailUrl)
    || validPosterUrl(v.vod_pic_thumb, sourceApi || sourceDetailUrl);
  const desc = typeof v.vod_blurb === "string" ? cleanHtmlText(v.vod_blurb) : "";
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
    // 第六批⑤：分类缓存瘦身条目无 vod_play_url，集数认 epCount
    episodes: eps.length > 0 ? eps.length
      : typeof v.epCount === "number" && v.epCount > 0 ? Math.floor(v.epCount) : 1,
    episodeUrls: eps.length > 0 ? eps.map((e) => e.url) : undefined,
    episodeNames: eps.length > 0 ? eps.map((e) => e.name) : undefined,
    currentEpisode: 1,
    hits: typeof v.vod_hits === "number" ? v.vod_hits : parseInt(String(v.vod_hits), 10) || 0,
    videoUrl: eps.find((e) => e.url)?.url || "",
  };
}
export function enrichCmsVod(item: any, detail: any, lang: string = "zh-CN"): any {
  const eps = parseCmsPlayUrl(detail.vod_play_url || "");
  // 整改 L4：界面语言透传简介优选，不再写死 zh-CN
  const desc = pickSynopsis([
    typeof detail.vod_content === "string" ? cleanHtmlText(detail.vod_content) : "",
    typeof detail.vod_blurb === "string" ? cleanHtmlText(detail.vod_blurb) : "",
    item.description,
  ], lang);
  return {
    ...item,
    poster: validPosterUrl(detail.vod_pic, item.cmsSourceApi || item.cmsDetailUrl) || validPosterUrl(detail.vod_pic_thumb, item.cmsSourceApi || item.cmsDetailUrl) || validPosterUrl(item.poster, item.cmsSourceApi || item.cmsDetailUrl) || "",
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
    videoUrl: eps.find((e) => e.url)?.url || "",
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
  // 空位保集号（Low2）：空串/脏值占位不压缩，集号=原始位置，
  // 与 parseCmsPlayUrl 混合组空位口径一致
  const keptUrls = Array.isArray(v.episodeUrls)
    ? v.episodeUrls.map((u: any) => (typeof u === "string" ? u : "")) : [];
  const keptNames = Array.isArray(v.episodeNames)
    ? v.episodeNames.map((u: any) => (typeof u === "string" ? u : "")) : [];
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
    description: typeof v.description === "string" ? cleanHtmlText(v.description) : "",
    genre: Array.isArray(v.genre) ? v.genre.filter((x: any) => typeof x === "string") : [],
    cast: Array.isArray(v.cast) ? v.cast.filter((x: any) => typeof x === "string").slice(0, 8) : typeof v.actor === "string" && v.actor ? v.actor.split(/[,，、]/).map((x: string) => x.trim()).filter(Boolean).slice(0, 8) : [],
    director: typeof v.director === "string" ? v.director : "",
    area: typeof v.area === "string" ? v.area : "",
    lang: typeof v.lang === "string" ? v.lang : "",
    episodes: eps.length > 0 ? eps.length : keptUrls.length > 0 ? keptUrls.length : typeof v.episodes === "number" && v.episodes > 0 ? v.episodes : 1,
    currentEpisode: typeof v.currentEpisode === "number" && v.currentEpisode > 0 ? v.currentEpisode : currentEpisode,
    episodeUrls: eps.length > 0 ? eps.map((e) => e.url) : keptUrls,
    episodeNames: eps.length > 0 ? eps.map((e) => e.name) : keptNames,
    videoUrl: eps.length > 0 ? eps.find((e) => e.url)?.url || "" : typeof v.videoUrl === "string" && v.videoUrl ? v.videoUrl : typeof v.url === "string" ? v.url : "",
    cmsId: v.cmsId, cmsSourceApi: v.cmsSourceApi, cmsSourceName: v.cmsSourceName, cmsDetailUrl: v.cmsDetailUrl,
  };
}
export function mapDoubanSubject(s: any, displayType: "movie" | "tv" = "movie"): any {
  return {
    id: `douban-${s.id}`,
    title: s.title || "",
    poster: typeof s.cover === "string" ? s.cover.replace(/^http:\/\//, "https://").replace(/(https?:)\/\/img\d+\.doubanio\.com/, "$1//img2.doubanio.com") : "",
    rating: s.rate != null && String(s.rate).trim() && Number(s.rate) > 0 ? String(s.rate) : "",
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
  return /测试|test/i.test(s?.name || "");
}

// https 绝对地址判定（CR-20261219）：仅 https 且有 host 为 true；
// http 源会被 Android 明文策略拦截，永不为默认源。
export function isHttpsApi(api: any): boolean {
  if (typeof api !== "string") return false;
  const u = api.trim();
  if (!u) return false;
  try {
    const parsed = new URL(u);
    return parsed.protocol === "https:" && !!parsed.hostname;
  } catch {
    return false;
  }
}

// http 绝对地址判定（CR-20261219-import-http-reject）：导入视频源时 http 打头
// 逐源拒绝（Android 明文拦截直连必失败）；URL 解析判 protocol，大小写/空白安全。
export function isHttpApi(api: any): boolean {
  // 前缀判定（含畸形 http://、http:写法）：导入层一律拒绝，不给绕过口
  return typeof api === "string" && /^http:/i.test(api.trim());
}

// 可为默认源：启用 + https + 非成人 + 非测试源（自动/诊断/导入采纳共用口径）
export function canBeDefaultSource(s: any): boolean {
  return !!s && typeof s === "object" && s.enabled !== false && !s.isAdult && !isTestSource(s) && isHttpsApi(s.api);
}

// 诊断选默认（CR-20261219 v2）：只选启用 https 非成人非测试、至少一腿
// 成功的最快源，耗时取成功腿 min(直连,代理)，失败/超时/abort 腿不计；
// 现默认有效且在迟滞内（耗时 ≤ 最快×1.5 或差 <500ms）不换，返回 null；
// 无可用源不换。条目 id 不在源列表中跳过（无法判成人/测试）。
export function pickDiagnosticDefault(entries: any[], sources: VideoSource[]): string | null {
  if (!Array.isArray(entries) || !Array.isArray(sources)) return null;
  const byId = new Map<string, VideoSource>();
  sources.forEach((s) => {
    if (s && typeof s.id === "string" && !byId.has(s.id)) byId.set(s.id, s);
  });
  const legMs = (leg: any): number | null =>
    leg && leg.status === "ok" && typeof leg.ms === "number" && Number.isFinite(leg.ms) && leg.ms >= 0 ? leg.ms : null;
  const candidates: Array<{ id: string; ms: number; isDefault: boolean }> = [];
  for (const e of entries) {
    if (!e || typeof e.id !== "string" || e.enabled === false) continue;
    const src = byId.get(e.id);
    if (!src || !canBeDefaultSource(src)) continue;
    const legs = [legMs(e.direct), legMs(e.proxy)].filter((x): x is number => x !== null);
    if (legs.length === 0) continue;
    candidates.push({ id: e.id, ms: Math.min(...legs), isDefault: e.isDefault === true });
  }
  if (candidates.length === 0) return null;
  // 并列最快取条目靠前者（确定性）
  let fastest = candidates[0];
  for (const c of candidates) if (c.ms < fastest.ms) fastest = c;
  const current = candidates.find((c) => c.isDefault);
  if (current) {
    if (current.id === fastest.id) return null;
    if (current.ms <= fastest.ms * 1.5 || current.ms - fastest.ms < 500) return null;
  }
  return fastest.id;
}

// 默认源归一/补位（导入、停用/删除默认后共用）：已有有效默认只清其余
// flag；无有效默认时清无效 flag 并补首个可为默认的源。normalizeInvalid
// 为 false 时保留既有无效默认（成人/测试等手动选择不被无关导入静默改掉），
// 仅无任何默认时补位。原地改 list 条目，返回是否改动。
export function ensureDefaultSource(list: VideoSource[], normalizeInvalid = true): boolean {
  if (!Array.isArray(list) || list.length === 0) return false;
  const valid = list.find((s) => s.isDefault && canBeDefaultSource(s));
  if (valid) {
    let changed = false;
    list.forEach((s) => {
      if (s !== valid && s.isDefault) { s.isDefault = false; changed = true; }
    });
    return changed;
  }
  const claimed = list.some((s) => s.isDefault);
  if (claimed && !normalizeInvalid) return false;
  let changed = false;
  list.forEach((s) => {
    if (s.isDefault) { s.isDefault = false; changed = true; }
  });
  const pick = list.find((s) => canBeDefaultSource(s));
  if (pick) { pick.isDefault = true; changed = true; }
  return changed;
}

// 浏览取数排序（CR-20261219）：有效 https 默认 > https 常规 > https 测试
// > http；无效默认（成人/停用 https、http）降级不优先，http 默认排最后，
// 源不丢弃；同档保原序（稳定排序），不改入参。
export function orderSourcesForData(pool: VideoSource[]): VideoSource[] {
  const rank = (s: VideoSource) => {
    if (!isHttpsApi(s.api)) return s.isDefault ? 5 : 4;
    if (s.isDefault && canBeDefaultSource(s)) return 0;
    if (!isTestSource(s)) return s.isDefault ? 2 : 1;
    return 3;
  };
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
  // 胜出源 videolist 段耗时（全失败为整轮耗时），供 App 记健康账 lastMs
  elapsedMs: number;
};

// 逐源失败原因分类：abort/超时、HTTP 状态、空列表、其余连接失败
export function sourceFailureReason(e: any): string {
  if (!e) return "暂无数据";
  if (e.name === "AbortError" || /abort|timeout/i.test(String(e.message || ""))) return "超时";
  const m = String(e.message || "").match(/HTTP\s*(\d+)/);
  if (m) return `HTTP ${m[1]}`;
  return "连接失败";
}

// 分类表规范化（五问题 P4）：输出 {type_id,type_name,type_pid} 全字符串，
// 保留父子关系 type_pid 供父签聚合；pid 缺失/非法/自指记 ""（未知，
// 不当父签也不当子签），pid="0" 为源站顶层标记原样保留；多余字段不
// 透传。旧缓存（数字 id/pid、无 pid）经同一函数读入即规范化兼容。
export type CmsClass = { type_id: string; type_name: string; type_pid: string };
export function sanitizeCmsClasses(raw: any): CmsClass[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: CmsClass[] = [];
  for (const c of raw) {
    if (!c || typeof c !== "object" || Array.isArray(c)) continue;
    const id = String(c.type_id ?? "").trim();
    const name = typeof c.type_name === "string" ? c.type_name.trim() : "";
    if (!id || id === "0" || !name || seen.has(id)) continue;
    seen.add(id);
    const pidRaw = String(c.type_pid ?? "").trim();
    const pid = /^\d+$/.test(pidRaw) && pidRaw !== id ? pidRaw : "";
    out.push({ type_id: id, type_name: name, type_pid: pid });
  }
  return out;
}
export const CMS_CLASSES_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const CMS_CLASSES_CACHE_MAX = 12;
export type CmsClassesCacheEntry = { classes: any[]; savedAt: number };
// 缓存条目兼容旧格式（api -> 数组，无时间戳视为过期）；过期/无效返回空表
export function freshCachedClasses(entry: any): any[] {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
  // L-E：savedAt 在未来（时钟回拨/手改）视为无效，防负 age 永不过期
  const age = typeof entry.savedAt === "number" ? Date.now() - entry.savedAt : NaN;
  if (!Number.isFinite(age) || age < 0 || age > CMS_CLASSES_CACHE_TTL_MS) return [];
  return sanitizeCmsClasses(entry.classes);
}
// 分类表多源缓存合并（v3）：按 api 合并保留多条，上限 12 按 savedAt 淘汰
// 最旧；纯函数不改 prev；classes 净化后为空不写入不淘汰。只按本源 api
// 使用，不跨源套用（调用方以 cand.api 查表）。
export function mergeCmsClassesCache(
  prev: Record<string, CmsClassesCacheEntry> | null | undefined,
  api: string,
  classes: any[],
  now: number,
): Record<string, CmsClassesCacheEntry> {
  const base: Record<string, CmsClassesCacheEntry> =
    prev && typeof prev === "object" && !Array.isArray(prev) ? prev : {};
  const valid = sanitizeCmsClasses(classes);
  if (!api || valid.length === 0) return { ...base };
  const out: Record<string, CmsClassesCacheEntry> = { ...base, [api]: { classes: valid, savedAt: now } };
  const keys = Object.keys(out);
  if (keys.length > CMS_CLASSES_CACHE_MAX) {
    keys
      .sort((a, b) => (out[a]?.savedAt || 0) - (out[b]?.savedAt || 0))
      .slice(0, keys.length - CMS_CLASSES_CACHE_MAX)
      .forEach((k) => delete out[k]);
  }
  return out;
}

export type SourceLatestOptions = {
  targetCount?: number;
  topUpDeadlineMs?: number;
  onProvisional?: (r: SourceLatestResult) => void;
  // 整改 M3：首页竞速接 orderInitialSources 健康排序（熔断/近期
  // 播放失败沉底、lastMs 升序），不再默认源固定占首波/门控
  healthLedger?: HealthLedger;
  // 轮3 M3：内存新学 api->播放host 映射（账内 playHost 之外），
  // 排序纳入 known playHost 熔断
  knownPlayHosts?: Record<string, string>;
};

// 最新上映=启动测速竞速（v3，并发 4）：去默认源 1.2 秒优先窗口，最快
// 非空源立即胜出成为 active 数据源；默认源经 orderSourcesForData 排竞速
// 首位进首波并发，快源空/失败时默认及其余源兜底，全失败落失败态+逐源
// 清单。胜出不改用户默认 flag。测试源有常规源时不参与竞速；videolist
// 净化后非空即胜出不等 ac=list，净化后空不胜出继续等 ac=list/其余源；
// 胜出 abort 其余，迟到不覆盖。elapsedMs=胜出源 videolist 段耗时
// （ac=list 列表回落胜出时为该源总耗时），全失败为整轮耗时。
// 传 opts 时进暂定补齐：首个非空但 <targetCount（默认 12）先经
// onProvisional 暂定回调（只供上屏）并继续竞速，后续条数更多者再暂定
// 回调；等长后到源带 classes 且 best 无表时取带表者为 best（不重复暂定
// 回调，终局替换上屏），防分类表因等长停在先到无表源而丢失；任一源
// >=targetCount 立即终局并 abort 全部在途请求（含胜出源
// 自己的 ac=list，ctrl 不提前移出集合）；暂定后 topUpDeadlineMs（默认
// 4000）内仍无满额源，或全源落定，取条数最多者终局。暂定胜出源的
// ac=list 迟到到达时回填 best.classes（仅当它仍是 best），终局取已
// 到达的分类表；截止先到则 abort 在途 ac=list、取当时已到达者。
// 默认源先上屏（2026-12-29 原型，轮3 M3 收窄）：传 opts 且池内
// 有健康且健康序首位的有效默认源时，默认源未落定前非默认源的
// 暂定/满额终局扣住不发；慢/不健康默认源不设门控，非默认结果
// 先上屏不拖 4 秒。门控内默认源非空
// <targetCount 先经 onProvisional 暂定上屏，其后扣住的满额源终局
// 替换（无满额则扣住的条数更多者再暂定、继续补齐）；默认源满额
// 直接终局；默认源空/失败（含超时）立即放行扣住结果，不死等、
// 不发默认暂定。审查整改：门控截止=topUpDeadlineMs（自竞速起算），
// 默认源挂起不落定时到期放行扣住的满额终局/best 暂定，不等默认源
// 自身 TIMEOUT_LIST；到期后已有内容上屏时默认源迟到不抢屏（不发
// 暂定、不满额终局、不取代 best），无内容上屏时迟到默认源照常
// 暂定/终局。
// 不传 opts 保持最快非空立即胜出。
export async function fetchSourceLatest(
  videoSources: VideoSource[],
  adultFilter: boolean,
  hideAdultSource: boolean,
  opts?: SourceLatestOptions,
): Promise<SourceLatestResult> {
  const pool0 = videoSources.filter((x) => x.enabled && !((adultFilter || hideAdultSource) && x.isAdult));
  const nonTest = pool0.filter((x) => !isTestSource(x));
  const basePool = nonTest.length > 0 ? nonTest : pool0;
  // 整改轮2：搜索熔断源不进首页竞速（有可用源时硬排除，与分类
  // 竞速/换源池同口径）——否则陈旧快 lastMs 排首波胜出清账，
  // 熔断源随即进换源池被搜索；全池熔断半开恰 1 个（失败最早）
  // 不死胡同。不支持搜索源可正常列片，不排除（标定由 App
  // recordHealthOk 非搜索成功不清标守护）。
  const racePool = (() => {
    if (!opts?.healthLedger) return basePool;
    const now = Date.now();
    const usable = basePool.filter((s) => !isSearchCircuitOpen(opts.healthLedger as HealthLedger, s.api, now));
    if (usable.length > 0) return usable;
    if (basePool.length === 0) return basePool;
    const failAt = (s: VideoSource) => {
      const at = opts.healthLedger?.[s.api]?.lastFailAt;
      return typeof at === "number" && Number.isFinite(at) && at > 0 ? at : 0;
    };
    return [[...basePool].sort((a, b) => failAt(a) - failAt(b))[0]];
  })();
  const dataOrdered = orderSourcesForData(racePool);
  // M3：有健康账时 https 池内按 orderInitialSources 排竞速序
  // （http 池仍沉底不凭快 ms 抢首波）；无账保持原 data 序
  const ordered = opts?.healthLedger
    ? [
      ...orderInitialSources(dataOrdered.filter((s) => isHttpsApi(s.api)), opts.healthLedger, Date.now(), opts.knownPlayHosts),
      ...orderInitialSources(dataOrdered.filter((s) => !isHttpsApi(s.api)), opts.healthLedger, Date.now(), opts.knownPlayHosts),
    ]
    : dataOrdered;
  const failures: SourceFailure[] = [];
  if (ordered.length === 0) return { items: [], classes: [], source: null, fellBack: false, failures, elapsedMs: 0 };
  const raceT0 = Date.now();
  const topUp = !!opts;
  const targetCount = Math.max(1, Math.floor(opts?.targetCount ?? 12) || 12);
  const topUpDeadlineMs = Math.max(0, opts?.topUpDeadlineMs ?? 4000);
  return new Promise<SourceLatestResult>((resolve) => {
    let done = false;
    let settled = 0;
    let cursor = 0;
    let best: SourceLatestResult | null = null;
    // 默认源先上屏门控：有效默认源未落定前扣住非默认暂定/满额终局。
    // 轮3 M3：门控只留给健康且健康序首位的默认源——默认源播放
    // 不健康（熔断/近期失败，含 known playHost 账）或已被更快/
    // 更健康源排到前面（慢默认源）时不再扣住，非默认结果先上屏，
    // 不拖满 topUpDeadlineMs(4s) 门控截止。无健康证据时默认源
    // 仍居 data 序首位，门控口径不变（Lu 2026-12-29 原型）。
    const rawDefault = topUp ? ordered.find((s) => s.isDefault && canBeDefaultSource(s)) : undefined;
    const defaultGateWorthy = !!rawDefault && ordered[0] === rawDefault
      && !(opts?.healthLedger
        && playHealthTierForSource(opts.healthLedger, rawDefault.api, Date.now(), opts.knownPlayHosts) > 0);
    const defaultSrc = defaultGateWorthy ? rawDefault : undefined;
    let defaultPending = !!defaultSrc && ordered.length > 1;
    let heldFull: SourceLatestResult | null = null;
    let provisionalEmitted = false;
    let topUpTimer: ReturnType<typeof setTimeout> | null = null;
    // 门控截止定时器（审查整改）：topUpDeadlineMs 到期放行扣住结果；
    // gateExpired 后已有暂定上屏时默认源迟到不抢屏（见 worker）
    let gateTimer: ReturnType<typeof setTimeout> | null = null;
    let gateExpired = false;
    const ctrls = new Set<AbortController>();
    const finish = (r: SourceLatestResult) => {
      if (done) return;
      done = true;
      if (topUpTimer) { clearTimeout(topUpTimer); topUpTimer = null; }
      if (gateTimer) { clearTimeout(gateTimer); gateTimer = null; }
      // 全 abort（含胜出源在途 ac=list）：ctrl 只在终局后移出集合
      ctrls.forEach((c) => { try { c.abort(); } catch {} });
      ctrls.clear();
      failures.sort((a, b) => a.idx - b.idx);
      resolve({ ...r, failures });
    };
    const finishBestOrFail = () => {
      if (best) finish(best);
      else finish({ items: [], classes: [], source: null, fellBack: false, failures, elapsedMs: Date.now() - raceT0 });
    };
    // 暂定回调唯一出口：首发时起补齐截止定时（扣住期不计时，
    // 默认源落定放行后才开始 topUpDeadlineMs 窗口）
    const emitProvisional = (result: SourceLatestResult) => {
      const first = !provisionalEmitted;
      provisionalEmitted = true;
      try { opts?.onProvisional?.({ ...result, failures: [...failures] }); } catch { /* 暂定回调异常不中断竞速 */ }
      if (first && !done) topUpTimer = setTimeout(finishBestOrFail, topUpDeadlineMs);
    };
    // 默认源落定放行：非空先暂定上屏，再放扣住的满额终局替换；
    // 无满额时扣住的条数更多者随后暂定；空/失败（null）直接放行
    // 扣住结果（满额终局或 best 暂定），不发默认暂定、不死等
    const releaseDefaultGate = (defaultResult: SourceLatestResult | null) => {
      if (!defaultPending) return;
      defaultPending = false;
      if (gateTimer) { clearTimeout(gateTimer); gateTimer = null; }
      if (done) return;
      if (heldFull) {
        if (defaultResult) emitProvisional(defaultResult);
        const full = heldFull;
        heldFull = null;
        finish(full);
        return;
      }
      if (defaultResult) {
        emitProvisional(defaultResult);
        if (best && best !== defaultResult && best.items.length > defaultResult.items.length) {
          emitProvisional(best);
        }
      } else if (best) {
        emitProvisional(best);
      }
    };
    // 门控到期放行（审查整改）：默认源挂起超过 topUpDeadlineMs 时
    // 不再扣住——满额扣住者终局、无满额 best 暂定上屏继续补齐、
    // 两者皆无则解除门控后续结果照常上屏；不发默认暂定。到期后
    // 默认源迟到且已有暂定上屏时不抢屏（worker 内 gateExpired 守卫）
    const expireDefaultGate = () => {
      gateTimer = null;
      if (!defaultPending || done) return;
      defaultPending = false;
      gateExpired = true;
      if (heldFull) {
        const full = heldFull;
        heldFull = null;
        finish(full);
      } else if (best) {
        emitProvisional(best);
      }
    };
    if (defaultPending) gateTimer = setTimeout(expireDefaultGate, topUpDeadlineMs);
    // best 的 ac=list 是否已落定（回填完成）：全源 settled 后终局等它，
    // 但不占 worker；截止定时器先到则直接终局取已到达分类表
    let bestListWait: Promise<void> | null = null;
    let bestListDone = true;
    const maybeFinish = () => {
      if (done || settled < ordered.length) return;
      if (best && !bestListDone && bestListWait) {
        void bestListWait.then(maybeFinish);
        return;
      }
      finishBestOrFail();
    };
    const worker = async () => {
      while (cursor < ordered.length && !done) {
        const idx = cursor++;
        const src = ordered[idx];
        const attemptT0 = Date.now();
        const base = `${src.api.replace(/\/+$/, "")}/`;
        const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
        if (ctrl) ctrls.add(ctrl);
        let dv: any = null, dl: any = null, errV: any = null, errL: any = null;
        // L-A：elapsedMs 记健康账须扣除全局槽排队等待，只算实际网络耗时
        let queueWaitV = 0, queueWaitL = 0;
        const pV = fetchJsonViaProxy(`${base}?ac=videolist`, "", "", TIMEOUT_LIST, ctrl?.signal, "background", (ms) => { queueWaitV = ms; }).then((d) => { dv = d; }).catch((e) => { errV = e; });
        const pL = fetchJsonViaProxy(`${base}?ac=list`, "", "", TIMEOUT_LIST, ctrl?.signal, "background", (ms) => { queueWaitL = ms; }).then((d) => { dl = d; }).catch((e) => { errL = e; });
        await pV;
        if (done) return;
        const videolistMs = Math.max(0, Date.now() - attemptT0 - queueWaitV);
        const listV = sanitizeCmsList(dv?.list);
        // videolist 净化后非空即胜出/暂定，分类表不等（dl 已回则带上，
        // 未回暂空、暂定终局前回填，见下）；畸形全坏按空继续等 ac=list
        if (listV.length === 0) await pL;
        if (done) return;
        const list = listV.length > 0 ? listV : sanitizeCmsList(dl?.list);
        if (list.length > 0) {
          const classOf = (d: any) => (Array.isArray(d?.class) && d.class.length > 0 ? d.class : null);
          const result: SourceLatestResult = {
            items: list.slice(0, topUp ? targetCount : 12).map((v: any) => mapCmsVod(v, src.name, src.api, src.detailUrl || "")),
            classes: classOf(dl) ?? classOf(dv) ?? [],
            source: src,
            fellBack: idx > 0,
            failures,
            // 双腿并行排队重叠，扣较大一腿等待，不重复扣
            elapsedMs: listV.length > 0 ? videolistMs : Math.max(0, Date.now() - attemptT0 - Math.max(queueWaitV, queueWaitL)),
          };
          // 门控到期后默认源迟到不抢屏（审查整改）：已有暂定上屏
          // 时迟到默认结果不发暂定、不满额终局、不取代 best，仅计
          // 落定；无内容上屏（provisionalEmitted=false）时照常走
          // 下方暂定/终局，不浪费首个到达结果
          if (gateExpired && provisionalEmitted && src === defaultSrc) {
            settled += 1;
            maybeFinish();
            continue;
          }
          if (!topUp || list.length >= targetCount) {
            // 默认源未落定：非默认满额先扣住不终局，默认暂定上屏
            // 后再放行替换；扣住期 ac=list 迟到回填其分类表
            if (topUp && defaultPending && src !== defaultSrc) {
              if (!heldFull) {
                heldFull = result;
                void pL.then(() => {
                  const lateClasses = classOf(dl);
                  if (heldFull === result && lateClasses) heldFull.classes = lateClasses;
                });
              }
              settled += 1;
              maybeFinish();
              continue;
            }
            // ctrl 仍在集合内，finish 全 abort 含本源在途 ac=list
            finish(result);
            return;
          }
          // 条数更多者胜；等长时带 classes 者胜无表 best（分类表不丢，
          // 源与表同源不串套）；等长同有/同无表保留先到者
          const equalSwap = !!best && result.items.length === best.items.length && result.classes.length > 0 && best.classes.length === 0;
          const becameBest = !best || result.items.length > best.items.length || equalSwap;
          if (becameBest) {
            best = result;
            // ac=list 迟到回填：仅当它仍是 best（被条数更多者取代则
            // 不回填，防别源分类表套用）；worker 不等它、照常取下一源
            bestListDone = false;
            bestListWait = pL.then(() => {
              const lateClasses = classOf(dl);
              if (best === result) {
                if (lateClasses) best.classes = lateClasses;
                bestListDone = true;
              }
            });
          }
          if (defaultPending && src === defaultSrc) {
            // 默认源先暂定上屏（哪怕扣住的 best 条数更多），再放行
            releaseDefaultGate(result);
          } else if (!defaultPending && becameBest && !equalSwap) {
            // 等长换带表者不重复暂定（条数未增，终局替换上屏即可）；
            // 默认源未落定时非默认暂定扣住不发，放行时统一发
            emitProvisional(result);
          }
          settled += 1;
          maybeFinish();
          continue;
        }
        settled += 1;
        const err = errV || errL;
        const reason = err ? sourceFailureReason(err) : "暂无数据";
        const code = !err ? "empty" : reason === "超时" ? "timeout" : reason.startsWith("HTTP") ? "http" : "conn";
        failures.push({ id: src.id, name: src.name, api: src.api, reason, code: code as any, httpStatus: code === "http" ? Number(reason.replace(/\D/g, "")) : undefined, idx });
        // 默认源空/失败不死等：立即放行扣住的满额/best（失败已入账）
        if (defaultPending && src === defaultSrc) releaseDefaultGate(null);
        maybeFinish();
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
  signal?: any,
  onRoute?: (info: { route: "direct" | "proxy"; ms: number }) => void,
  timeoutMs?: number,
): Promise<VideoItem[]> {
  const ep = (endpoint || "").trim().replace(/\/+$/, "") || DEFAULT_DOUBAN_ENDPOINT;
  // P1：豆瓣显式直连+代理竞速（先行路 800ms 对冲、空 subjects 立即
  // 对冲、background 也记路由）；signal 切标签真中止不占槽
  const d = await fetchJsonViaProxy(
    `${ep}?type=${displayType}&tag=${encodeURIComponent(tag || "热门")}&sort=recommend&page_limit=12&page_start=0`,
    "",
    "",
    typeof timeoutMs === "number" && timeoutMs > 0 ? timeoutMs : TIMEOUT_CMS,
    signal,
    "background",
    undefined,
    {
      race: true,
      hedgeMs: 800,
      recordRoute: true,
      isUsable: (x: any) => Array.isArray(x?.subjects) && x.subjects.length > 0,
      onRoute,
    },
  );
  // 形状错误（subjects 非数组/元素畸形）：真故障不重试，抛带
  // __lunaShapeError 哨兵的形状错误由上层分类落失败行，不让
  // mapDoubanSubject 读 null 元素抛裸 TypeError（S4 生产者哨兵）；
  // subjects=[] 是合法 0 条，返回空由上层落失败
  if (!Array.isArray(d?.subjects)) {
    throw Object.assign(new Error("豆瓣响应形状错误: subjects 非数组"), { __lunaShapeError: true });
  }
  if (d.subjects.some((s: any) => !s || typeof s !== "object" || Array.isArray(s))) {
    throw Object.assign(new Error("豆瓣响应形状错误: subjects 元素畸形"), { __lunaShapeError: true });
  }
  return d.subjects.map((s: any) => mapDoubanSubject(s, displayType));
}

// 取 CMS 详情（集数/播放地址）：先 ac=videolist&ids=，无结果时回落 ac=detail&ids=。
// 总封顶 totalMs（默认详情封顶 8 秒，修复二期）：两腿共享预算，deadline
// signal 截断在途请求（含直连竞速腿），剩余不足不再发第二腿，禁止无限加载。
export async function fetchCmsDetail(item: any, totalMs = TIMEOUT_DETAIL, externalSignal?: any, onSlotAcquired?: () => void, onInterfaceOk?: () => void, priority: FetchPriority = "interactive", opts?: { bypassSlot?: boolean }): Promise<any | null> {
  const base = `${(item.cmsDetailUrl || item.cmsSourceApi).replace(/\/+$/, "")}/`;
  const id = encodeURIComponent(item.cmsId);
  const t0 = Date.now();
  const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), totalMs) : null;
  const onExternalAbort = () => { ctrl?.abort(); };
  try {
    if (externalSignal) {
      if (externalSignal.aborted) ctrl?.abort();
      else externalSignal.addEventListener?.("abort", onExternalAbort);
    }
    try {
      // 首腿预算分段（复审 M7）：首腿最多占总预算 60%，挂死快速失败
      // 给 detail 回落留 40%，不再首腿吃满 8 秒无回落时间
      const firstMs = Math.max(1, Math.ceil(totalMs * 0.6));
      const d = await fetchJsonViaProxy(`${base}?ac=videolist&ids=${id}`, "", "", firstMs, ctrl?.signal, priority, () => onSlotAcquired?.(), { bypassSlot: opts?.bypassSlot });
      const v = Array.isArray(d?.list) && d.list[0];
      // 整改 M4：详情命中才记接口成功；空回/形状错误不记 Ok
      // （不清 fails/streak、不冒充源健康）
      if (v) { onInterfaceOk?.(); return v; }
    } catch {
      /* 回落 detail（封顶已到则下方直接返回 null） */
    }
    const remain = totalMs - (Date.now() - t0);
    if (remain <= 0) return null;
    const d2 = await fetchJsonViaProxy(`${base}?ac=detail&ids=${id}`, "", "", remain, ctrl?.signal, priority, undefined, { bypassSlot: opts?.bypassSlot });
    const v2 = (Array.isArray(d2?.list) && d2.list[0]) || null;
    if (v2) onInterfaceOk?.();
    return v2;
  } finally {
    if (timer) clearTimeout(timer);
    externalSignal?.removeEventListener?.("abort", onExternalAbort);
  }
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

// ---------------------------------------------------------------------------
// 第二批体验界面（CR-20261231-experience-batch2）纯函数层：相关相似度、
// 首页跨区去重、最新增量合并、继续观看过滤、搜索历史、分类保旧去重、
// 豆瓣横滚、追剧查集。身份键=片名归一（去空格标点、保留季数）+年份，
// 全仓统一，不新增第二套归一；异年同名不误去重，年份未知与已知兼容
// 时只在同名唯一已知年份时合并（防未知桥梁误合异年版，同历史合并口径）。
// ---------------------------------------------------------------------------
type LooseItem = { [k: string]: unknown };
export function identityTitleKey(title: unknown): string {
  return String(title ?? "").toLowerCase().replace(/[\s·・:：\-—_.,，。!！?？'"“”‘’()（）[\]【】]/g, "");
}
export function normalizeIdentityYear(raw: unknown): string {
  const m = /(?:19|20)\d{2}/.exec(String(raw ?? ""));
  return m ? m[0] : "";
}
const identityYearOf = (item: LooseItem | null | undefined): string =>
  normalizeIdentityYear(item?.year);
// 未知年份防桥梁误杀：同名存在多个已知年份时，未知年份条目自成一组，
// 不得把异年版桥接合并；只有一个已知年份时才与该组兼容合并。
export function identityGroupKeys(items: LooseItem[]): string[] {
  const yearsByTitle = new Map<string, Set<string>>();
  for (const it of items) {
    const k = identityTitleKey(it?.title);
    const y = identityYearOf(it);
    if (!k || !y) continue;
    if (!yearsByTitle.has(k)) yearsByTitle.set(k, new Set());
    yearsByTitle.get(k)!.add(y);
  }
  return items.map((it) => {
    const k = identityTitleKey(it?.title);
    if (!k) return "";
    const y = identityYearOf(it);
    if (y) return `${k}|${y}`;
    const years = yearsByTitle.get(k);
    return years && years.size === 1 ? `${k}|${[...years][0]}` : `${k}|?`;
  });
}
// 审查 L2：补图身份须片名归一相同且双方年份已知并相等；任一
// 年份未知不补（sameIdentity 的未知通配会把异年版海报串过来，
// 占位优于串图）。mergeLatestIncremental 补图同此口径。
function samePosterIdentity(a: LooseItem | null | undefined, b: LooseItem | null | undefined): boolean {
  const ka = identityTitleKey(a?.title);
  if (!ka || ka !== identityTitleKey(b?.title)) return false;
  const ya = identityYearOf(a);
  const yb = identityYearOf(b);
  return !!ya && ya === yb;
}

// 海报有效口径（去重/补图共用）：http(s)/协议相对地址与相对路径
// （/ 开头、含 / 的路径、带图片扩展名的裸文件名，如 a.jpg）都算
// 有效海报保留——相对路径后续按源站 base 补全（validPosterUrl
// 同款 looksLikePath），不得按脏值误杀；空、裸词（not-a-url）、
// 非 http(s) scheme、带空白/尖括号的垃圾串仍为脏值可被 donor 替换。
function hasUsablePoster(poster: unknown): poster is string {
  if (typeof poster !== "string") return false;
  const u = poster.trim();
  if (!u || /[\s<>"'`]/.test(u)) return false;
  if (/^https?:\/\//i.test(u) || /^\/\//.test(u)) return true;
  if (/^[a-z][a-z0-9+.-]*:/i.test(u)) return false;
  return u.startsWith("/") || u.includes("/")
    || /\.(?:jpe?g|png|webp|gif|avif|svg)(?:[?#].*)?$/i.test(u);
}

function dedupeByIdentity(items: LooseItem[], preferPoster = false): VideoItem[] {
  const list = (Array.isArray(items) ? items : []).filter((x) => x && typeof x === "object");
  const keys = identityGroupKeys(list);
  const out: VideoItem[] = [];
  const atByKey = new Map<string, number>();
  list.forEach((item, i) => {
    const k = keys[i];
    if (!k) { out.push(item as VideoItem); return; }
    const at = atByKey.get(k);
    if (at === undefined) { atByKey.set(k, out.length); out.push(item as VideoItem); return; }
    // 审查 M2：preferPoster 只补 poster，保首条 id/源/年份等原字段，
    // 不整条替换（整条替换会把条目身份悄悄换成后到源的条目）
    // Low：已有海报为空或脏值时，后到同身份条目的有效海报
    // （含相对路径）替换之；已有有效海报不覆盖，脏 donor 不入
    if (preferPoster
      && !hasUsablePoster(out[at].poster)
      && hasUsablePoster(item.poster)
      && samePosterIdentity(out[at], item)) {
      out[at] = { ...out[at], poster: item.poster };
    }
  });
  return out;
}
// 同片判定：片名归一相同且年份兼容（任一未知或相等）
export function sameIdentity(a: LooseItem | null | undefined, b: LooseItem | null | undefined): boolean {
  const ka = identityTitleKey(a?.title);
  if (!ka || ka !== identityTitleKey(b?.title)) return false;
  const ya = identityYearOf(a);
  const yb = identityYearOf(b);
  return !ya || !yb || ya === yb;
}
export function splitGenreList(raw: unknown): string[] {
  const parts = (Array.isArray(raw) ? raw : raw ? [raw] : [])
    .filter((g: unknown): g is string => typeof g === "string")
    .flatMap((g) => g.split(/[,，/、|·・\s]+/))
    .map((g) => g.trim())
    .filter(Boolean);
  return [...new Set(parts)];
}
const genreList = (item: LooseItem | null | undefined): string[] => splitGenreList(item?.genre);
const AREA_ALIASES: Record<string, string> = {
  中国大陆: "大陆", 内地: "大陆", 中国内地: "大陆", 大陆: "大陆",
  中国香港: "香港", 香港: "香港", 中国台湾: "台湾", 台湾: "台湾",
  美国: "美国", 美利坚: "美国", 英国: "英国", 韩国: "韩国", 日本: "日本",
};
export function normalizeAreaList(raw: unknown): string[] {
  return [...new Set(String(raw ?? "").split(/[,，/、|·・\s]+/).map((x) => x.trim()).filter(Boolean)
    .map((x) => AREA_ALIASES[x] || x))];
}
const normalizeCategory = (raw: unknown): string => {
  const c = String(raw ?? "").trim();
  if (/电视剧|剧集|连续剧/.test(c)) return "电视剧";
  if (/电影|影片/.test(c)) return "电影";
  if (/动漫|动画/.test(c)) return "动漫";
  if (/综艺/.test(c)) return "综艺";
  return c;
};
const yearNum = (item: LooseItem | null | undefined): number => {
  const n = parseInt(String(item?.year ?? ""), 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

// 相关推荐真相似：同题材>同地区>同年份段(±2)>同大类（词典序），
// 入选只认同题材/同地区，年份段与同大类只作排序不单独入选
// （整改轮4：同年份海量新片不算真相似）；凑不满少显、0 条返回 []
// 整区不渲染；排除当前片与已看完。
export function relatedBySimilarity(current: LooseItem | null | undefined, pool: LooseItem[], limit = 6): VideoItem[] {
  if (!current || typeof current !== "object" || !Array.isArray(pool)) return [];
  const curGenres = new Set(genreList(current));
  const curYear = yearNum(current);
  const scored: Array<{ item: LooseItem; key: [number, number, number, number]; idx: number }> = [];
  pool.forEach((item, idx) => {
    if (!item || typeof item !== "object") return;
    if (current.id && item.id && item.id === current.id) return;
    if (sameIdentity(current, item)) return;
    if (typeof item.progress === "number" && item.progress >= 100) return;
    const genreHits = genreList(item).filter((g) => curGenres.has(g)).length;
    const curAreas = new Set(normalizeAreaList(current.area));
    const areaHit = normalizeAreaList(item.area).some((a) => curAreas.has(a)) ? 1 : 0;
    const y = yearNum(item);
    const yearHit = curYear > 0 && y > 0 && Math.abs(y - curYear) <= 2 ? 1 : 0;
    const catHit = normalizeCategory(current.category) && normalizeCategory(current.category) === normalizeCategory(item.category) ? 1 : 0;
    // 年份段/同大类只作排序加分，不单独入选
    if (genreHits + areaHit === 0) return;
    scored.push({ item, key: [genreHits, areaHit, yearHit, catHit], idx });
  });
  scored.sort((a, b) => {
    for (let i = 0; i < 4; i++) if (b.key[i] !== a.key[i]) return b.key[i] - a.key[i];
    return a.idx - b.idx;
  });
  return dedupeByIdentity(scored.map((x) => x.item)).slice(0, Math.max(0, limit));
}

// 首页三区跨区去重：优先级继续>豆瓣>最新，同片只出现一次（区内亦去重）。
// 未知年份在三区口径下作通配收敛（整改轮4）：已入选的未知年份条目
// 挡后续同名（继续区未知年份挡豆瓣/最新同名，不再三区同现）；后续
// 未知年份条目与任一已入选同名相撞亦剔除。已知异年仍不误杀。
// 注：通配只限首页三区，identityGroupKeys 的防桥梁口径（历史合并等）不变。
export function dedupeHomeSections(sections: {
  continueItems?: LooseItem[]; doubanItems?: LooseItem[]; latestItems?: LooseItem[];
}): { continueItems: VideoItem[]; doubanItems: VideoItem[]; latestItems: VideoItem[] } {
  const groups = [sections?.continueItems, sections?.doubanItems, sections?.latestItems]
    .map((g) => (Array.isArray(g) ? g.filter((x) => x && typeof x === "object") : []));
  const keys = identityGroupKeys(groups.flat());
  const seen = new Set<string>();
  const seenTitles = new Set<string>();
  const unknownYearTitles = new Set<string>();
  let offset = 0;
  const take = (items: LooseItem[]): VideoItem[] => {
    const out: VideoItem[] = [];
    items.forEach((item, i) => {
      const k = keys[offset + i];
      const titleKey = identityTitleKey(item?.title);
      if (k && seen.has(k)) return;
      if (titleKey && unknownYearTitles.has(titleKey)) return;
      if (titleKey && !identityYearOf(item) && seenTitles.has(titleKey)) return;
      if (k) seen.add(k);
      if (titleKey) {
        seenTitles.add(titleKey);
        if (!identityYearOf(item)) unknownYearTitles.add(titleKey);
      }
      out.push(item as VideoItem);
    });
    offset += items.length;
    return out;
  };
  return {
    continueItems: take(groups[0]),
    doubanItems: take(groups[1]),
    latestItems: take(groups[2]),
  };
}

// 最新上映增量合并：已显条目保留原位，新条目按 winner 顺序补尾，
// 去重截 limit；暂定为空时 winner 整组上屏（同此函数自然成立）。
// 第四批：已显空海报、winner 同片（片名+年份身份）有海报时只补
// 海报保原位/原条目（preferPoster），不整组替换；已显有图不覆盖、
// 异年/未知年份不串图（samePosterIdentity 严格年份口径，L2）。
export function mergeLatestIncremental(shown: LooseItem[], winner: LooseItem[], limit = 12): VideoItem[] {
  const shownList = Array.isArray(shown) ? shown : [];
  const winnerList = Array.isArray(winner) ? winner : [];
  const patched = shownList.map((item) => {
    if (!item || typeof item !== "object" || hasUsablePoster(item.poster)) return item;
    const donor = winnerList.find((w) => w && typeof w === "object"
      && hasUsablePoster(w.poster) && samePosterIdentity(item, w));
    return donor ? { ...item, poster: donor.poster } : item;
  });
  return dedupeByIdentity([...patched, ...winnerList], true).slice(0, Math.max(0, limit));
}

// 第四批跨池补图：海报为空/脏值的条目从 pool（豆瓣/分类/
// 历史）同身份条目补海报；已有有效海报（含相对路径）不覆盖；
// 异年不串；保序保条数，pool 无同片/无图原样保留。
export function backfillItemPosters(items: LooseItem[] | null | undefined, pool: LooseItem[] | null | undefined): VideoItem[] {
  const list = Array.isArray(items) ? items : [];
  const donors = (Array.isArray(pool) ? pool : []).filter((x) => x && typeof x === "object"
    && hasUsablePoster(x.poster));
  return list.map((item) => {
    if (!item || typeof item !== "object") return item as VideoItem;
    if (hasUsablePoster(item.poster)) return item as VideoItem;
    const donor = donors.find((d) => samePosterIdentity(item, d));
    return (donor ? { ...item, poster: donor.poster } : item) as VideoItem;
  });
}

// 继续观看展示过滤：只显 progress>0||lastPositionSeconds>0 且未看完，
// watchedAt 距 now 超 30 天移出（历史保留不删）；缺 watchedAt 不误杀。
export const CONTINUE_WATCHING_MAX_AGE_MS = 30 * 24 * 3600 * 1000;
export function continueWatchingItems(history: LooseItem[] | null | undefined, now: number = Date.now()): VideoItem[] {
  if (!Array.isArray(history)) return [];
  return history.filter((item): item is VideoItem => {
    if (!item || typeof item !== "object") return false;
    const progress = typeof item.progress === "number" && Number.isFinite(item.progress) ? item.progress : 0;
    const pos = typeof item.lastPositionSeconds === "number" && Number.isFinite(item.lastPositionSeconds)
      ? item.lastPositionSeconds : 0;
    if (progress >= 100) return false;
    if (!(progress > 0 || pos > 0)) return false;
    // 第四批：移出继续区标记——removedAt>0 且移出后未再观看
    // （watchedAt<=removedAt）不进继续区；重新观看 watchedAt
    // 更新后自动回继续区；历史条目本身不删
    const removedAt = typeof item.continueRemovedAt === "number" && Number.isFinite(item.continueRemovedAt)
      ? item.continueRemovedAt : 0;
    const watchedRaw = typeof item.watchedAt === "number" && Number.isFinite(item.watchedAt) ? item.watchedAt : 0;
    if (removedAt > 0 && watchedRaw <= removedAt) return false;
    const watchedAt = typeof item.watchedAt === "number" && Number.isFinite(item.watchedAt) && item.watchedAt > 0
      ? item.watchedAt : 0;
    // 未来时间戳：7 天内按时钟偏差保留，远未来视为脏数据不进继续区
    if (watchedAt > now + 7 * 24 * 3600 * 1000) return false;
    if (watchedAt > 0 && now - watchedAt > CONTINUE_WATCHING_MAX_AGE_MS) return false;
    return true;
  });
}

// 第四批继续看与历史拆开：删继续只打 continueRemovedAt 标记移出
// 继续区，条目/进度/集数全保留在历史；未知 id 原样返回不误删。
export function removeFromContinue(history: LooseItem[] | null | undefined, id: string, now: number = Date.now()): VideoItem[] {
  const list = Array.isArray(history) ? history : [];
  return list.map((item) => (item && typeof item === "object" && item.id === id
    ? { ...item, continueRemovedAt: now }
    : item)) as VideoItem[];
}
// 撤销移出：清 continueRemovedAt，条目重新进继续区；未知 id 原样。
export function restoreToContinue(history: LooseItem[] | null | undefined, id: string): VideoItem[] {
  const list = Array.isArray(history) ? history : [];
  return list.map((item) => {
    if (!item || typeof item !== "object" || item.id !== id) return item;
    const next: LooseItem = { ...item };
    delete next.continueRemovedAt;
    return next;
  }) as VideoItem[];
}

// 第四批保存成功提示带路径：SAF content:// uri 解码出
// Download/<fileName>（不显 %3A/%2F 编码串）；file:// 显真实
// 路径；uri 空/脏值回落 base+fileName；恒含 base 与 fileName。
export function feedbackSavedToastText(base: string, savedUri: unknown, fileName: string): string {
  const head = String(base ?? "").trim();
  const name = String(fileName ?? "").trim();
  const uri = typeof savedUri === "string" ? savedUri.trim() : "";
  let where = "";
  if (/^file:\/\//i.test(uri)) {
    try { where = decodeURIComponent(uri.replace(/^file:\/\//i, "")); } catch { where = uri.replace(/^file:\/\//i, ""); }
  } else if (/^content:\/\/com\.android\.externalstorage\.documents\//i.test(uri)) {
    // 审查 L3：仅 externalstorage 文档能解出可读相对路径；其他
    // provider（downloads/media 等）document id 不是路径，回落
    // base+fileName，不把 id 拼成假路径误导用户找文件
    let decoded = uri;
    try { decoded = decodeURIComponent(uri); } catch { /* 脏编码回落原文再提取 */ }
    // document/primary:Download/<file> 或 tree-only
    // tree/primary:Download（无 document 段，Low：须先剥到
    // tree/ 后再找冒号，否则首个冒号在 content:// 里，
    // rel 含 :// 被整段丢弃只剩文件名）
    const docAt = decoded.lastIndexOf("document/");
    const treeAt = decoded.lastIndexOf("tree/");
    const tail = docAt >= 0 ? decoded.slice(docAt + "document/".length)
      : treeAt >= 0 ? decoded.slice(treeAt + "tree/".length) : "";
    const colonAt = tail.indexOf(":");
    const rel = (colonAt >= 0 ? tail.slice(colonAt + 1) : tail).replace(/^\/+/, "");
    if (rel && !rel.includes("://")) where = rel;
  }
  // 审查 L3 改名：同名已存在时 SAF 自动改名（如 "x (1).zip"），
  // uri 尾段已是实际文件名（与 fileName 同扩展名）时原样显示，
  // 不再拼 /fileName 成假路径；尾段是目录才拼 fileName
  const extAt = name.lastIndexOf(".");
  const ext = extAt > 0 ? name.slice(extAt).toLowerCase() : "";
  const tailSeg = where.split("/").pop() || "";
  const tailIsFile = !!ext && tailSeg.toLowerCase().endsWith(ext);
  if (where && name && !where.endsWith(name) && !tailIsFile) where = `${where.replace(/\/+$/, "")}/${name}`;
  if (!where) where = name;
  return [head, where].filter(Boolean).join(" ");
}

// 第四批首页为你推荐：继续区非空返回 []（不并存）；继续空取分类
// 热门清洗去重（垃圾过滤）、剔除与最新/豆瓣同身份条目、封顶
// limit 保序；分类热门为空返回 []（整区不渲染，不拿最新冒充）。
export function homeRecommendItems(opts: {
  continueItems?: LooseItem[]; categoryHotItems?: LooseItem[];
  latestItems?: LooseItem[]; doubanItems?: LooseItem[]; limit?: number;
} | null | undefined): VideoItem[] {
  const o = opts && typeof opts === "object" ? opts : {};
  if (Array.isArray(o.continueItems) && o.continueItems.length > 0) return [];
  const hot = cleanDisplayItems(Array.isArray(o.categoryHotItems) ? o.categoryHotItems : []);
  if (hot.length === 0) return [];
  const blockers = [
    ...(Array.isArray(o.latestItems) ? o.latestItems : []),
    ...(Array.isArray(o.doubanItems) ? o.doubanItems : []),
  ].filter((x) => x && typeof x === "object");
  const limit = typeof o.limit === "number" && Number.isFinite(o.limit) ? Math.max(0, Math.floor(o.limit)) : 12;
  return hot.filter((item) => !blockers.some((b) => sameIdentity(item, b))).slice(0, limit);
}

export const PROBE_ROW_FRESH_MS = 10 * 60 * 1000;
// 审查 M3：测速新鲜度统一口径（同 probe.isProbeFresh /
// orderProbeRows）：无 probedAt 存量结果照常新鲜；非有限/未来/
// 超 10 分钟不新鲜。陈旧结论不禁用点选、不宣称全不可用。
export function isProbeResultFresh(
  pr: { probedAt?: number } | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!pr) return false;
  if (pr.probedAt === undefined) return true;
  if (typeof pr.probedAt !== "number" || !Number.isFinite(pr.probedAt)) return false;
  const age = now - pr.probedAt;
  return age >= 0 && age <= PROBE_ROW_FRESH_MS;
}

// 审查 L4：当前源判定唯一口径（抽屉渲染与各 onPick 双层守卫
// 共用）：有 cmsSourceApi 只认 api 归一相等（同名不同 api 不
// 误判、空 api 不互等）；无 api 才回落 sourceId；源名永不判当前。
export function isCurrentSource(
  src: { id?: string; api?: string } | null | undefined,
  cur: { cmsSourceApi?: string; sourceId?: string; [k: string]: unknown } | null | undefined,
): boolean {
  if (!src || !cur) return false;
  const curApiKey = normalizeUrlKey(cur.cmsSourceApi || "");
  if (curApiKey) {
    const srcKey = normalizeUrlKey(src.api || "");
    return !!srcKey && srcKey === curApiKey;
  }
  return !!cur.sourceId && !!src.id && src.id === cur.sourceId;
}

// 第四批选源可点性：无此资源(notfound)/当前源不可点选（不进播放
// 尝试）；ok/probing/fail/未知可点选（手动尝试口径不变）。
// 审查 M3：notfound 已陈旧（probedAt 超 10 分钟/未来/非有限）
// 不再禁用——源站可能已上架，允许手动重试，不拿旧结论锁死。
export function sourcePickable(
  pr: { status?: string; probedAt?: number } | null | undefined,
  isCurrent: boolean,
  now: number = Date.now(),
): boolean {
  if (isCurrent) return false;
  if (String(pr?.status || "") !== "notfound") return true;
  return !isProbeResultFresh(pr, now);
}

// 第四批测速摘要：全落定且 ok=0 且 total>0 -> all-unavailable
// （全红有结论）；仍有 probing/未落定 -> probing（不提前宣称全
// 不可用）；任一 ok -> has-ok；total=0 -> idle。
// 审查 M3：陈旧落定结果（超 10 分钟/未来/非有限 probedAt）按
// 未落定计（probing），不宣称全不可用、也不凭陈旧 ok 宣称可用。
export function probeSummary(
  probes: Record<string, { status?: string; probedAt?: number } | null | undefined> | null | undefined,
  total: number,
  now: number = Date.now(),
): { state: "idle" | "probing" | "all-unavailable" | "has-ok"; ok: number; probing: number; unavailable: number; total: number } {
  const tot = typeof total === "number" && Number.isFinite(total) && total > 0 ? Math.floor(total) : 0;
  const values = probes && typeof probes === "object" ? Object.values(probes) : [];
  let ok = 0; let probing = 0; let unavailable = 0; let settled = 0;
  for (const pr of values) {
    const st = String(pr?.status || "");
    if (!st || st === "probing" || !isProbeResultFresh(pr, now)) probing += 1;
    else if (st === "ok") { ok += 1; settled += 1; }
    else { unavailable += 1; settled += 1; }
  }
  if (tot === 0) return { state: "idle", ok, probing, unavailable, total: 0 };
  if (ok > 0) return { state: "has-ok", ok, probing, unavailable, total: tot };
  if (probing > 0 || settled < tot) return { state: "probing", ok, probing, unavailable, total: tot };
  return { state: "all-unavailable", ok, probing, unavailable, total: tot };
}

// 搜索历史：无结果不记；同词归一（空格/标点/大小写）合并最近在前；封顶 20
export const SEARCH_HISTORY_LIMIT = 20;
export type SearchHistoryEntry = { keyword: string; searchedAt: number };
export function sanitizeSearchHistory(raw: unknown): SearchHistoryEntry[] {
  const list = Array.isArray(raw) ? raw : [];
  const seen = new Set<string>();
  const out: SearchHistoryEntry[] = [];
  for (const x of list) {
    const rec = x && typeof x === "object" ? x as Record<string, unknown> : null;
    const kw = typeof x === "string" ? x.trim()
      : rec && typeof rec.keyword === "string" ? rec.keyword.trim() : "";
    const key = identityTitleKey(kw);
    if (!kw || !key || seen.has(key)) continue;
    seen.add(key);
    const at = rec && typeof rec.searchedAt === "number" && Number.isFinite(rec.searchedAt)
      ? rec.searchedAt : 0;
    out.push({ keyword: kw, searchedAt: at });
    if (out.length >= SEARCH_HISTORY_LIMIT) break;
  }
  return out;
}
export function nextSearchHistory(
  list: SearchHistoryEntry[],
  keyword: string,
  opts: { hasResult: boolean; now?: number },
): SearchHistoryEntry[] {
  const base = sanitizeSearchHistory(list);
  const kw = String(keyword ?? "").trim();
  if (!kw || !opts?.hasResult) return base;
  const key = identityTitleKey(kw);
  if (!key) return base;
  const rest = base.filter((x) => x && identityTitleKey(x.keyword) !== key);
  return [{ keyword: kw, searchedAt: typeof opts.now === "number" ? opts.now : Date.now() }, ...rest]
    .slice(0, SEARCH_HISTORY_LIMIT);
}

// 分类单签/聚合统一去重：身份键去重，保留首条位置、海报非空条胜出
export function dedupeCategoryItems(items: LooseItem[]): VideoItem[] {
  return dedupeByIdentity(Array.isArray(items) ? items : [], true);
}

// 分类切换保旧：loading/failed 且有旧内容时显旧内容不空白（SWR 口径）
export type CategoryDisplayIdentity = {
  categoryKey?: string; sourceApi?: string; adultFilter?: boolean; hideAdultSource?: boolean;
};
export function categoryDisplayItems(opts: {
  previous?: LooseItem[]; items?: LooseItem[]; loading?: boolean; failed?: boolean;
  previousIdentity?: CategoryDisplayIdentity; currentIdentity?: CategoryDisplayIdentity;
}): VideoItem[] {
  const previous = Array.isArray(opts?.previous) ? opts.previous : [];
  const items = Array.isArray(opts?.items) ? opts.items : [];
  if (!(opts?.loading || opts?.failed) || previous.length === 0 || items.length > 0) return items as VideoItem[];
  const prev = opts.previousIdentity;
  const cur = opts.currentIdentity;
  if (prev && cur) {
    // 源/成人过滤口径变化：旧内容一律不保留，防成人/跨源串内容
    if ((prev.sourceApi || "") !== (cur.sourceApi || "")) return items as VideoItem[];
    if (!!prev.adultFilter !== !!cur.adultFilter) return items as VideoItem[];
    if (!!prev.hideAdultSource !== !!cur.hideAdultSource) return items as VideoItem[];
    // 切换中可显上一类（原型），失败落态只保留同分类旧内容不串类
    if (opts.failed && !opts.loading && (prev.categoryKey || "") !== (cur.categoryKey || "")) return items as VideoItem[];
  }
  return previous as VideoItem[];
}

// 豆瓣横滚：12 条全显，卡宽与最新上映一致 112（B3-30），
// 行高固定含标题行与最新区卡行同高 208（封面168+标题/副行）
export const DOUBAN_ROW_HEIGHT = 208;
export function doubanRowItems(items: LooseItem[]): VideoItem[] {
  return (Array.isArray(items) ? items : []).slice(0, 12) as VideoItem[];
}

// 追剧有新集判定：基准=max(加入快照,看到集数)；快照未知(0)首次查集
// 只建基准不报（整改轮4：看到集数>0 也建基准，存量条目加入时集数
// 未知、现集数高于看到集数不算新集证据）；查失败保留上次状态。
export type WatchlistEntryLike = {
  id: string; title?: string; year?: string; snapshotEpisodes?: number; addedAt?: number;
  sourceApi?: string; lastKnownEpisodes?: number; lastHasUpdate?: boolean;
};
export function watchlistUpdateState(
  entry: WatchlistEntryLike,
  opts: { currentEpisodes: number; historyEpisode?: number; checkOk: boolean },
): { hasUpdate: boolean; baseline: number; currentEpisodes: number } {
  const snapshot = Math.max(0, Math.floor(entry?.snapshotEpisodes || 0));
  const seen = Math.max(0, Math.floor(opts?.historyEpisode || 0));
  const baseline = Math.max(snapshot, seen);
  if (!opts?.checkOk) {
    return {
      hasUpdate: entry?.lastHasUpdate === true,
      baseline,
      currentEpisodes: Math.max(0, Math.floor(entry?.lastKnownEpisodes || 0)),
    };
  }
  const current = Math.max(0, Math.floor(opts.currentEpisodes || 0));
  // 存量快照未知：首次查集只建基准（baseline=current）不报假更新，
  // seen>0 同样建基准（调用方把 baseline 落为快照后次轮才比新集）
  if (snapshot === 0) return { hasUpdate: false, baseline: current, currentEpisodes: current };
  return { hasUpdate: current > baseline, baseline, currentEpisodes: current };
}

// 追剧副行：集数单一口径（更新至/全N集）+看到第几集/还没开始看；
// 电影（总集数<=1）不写集数，调用方回落年份/类型副行
export function watchlistSubtitle(opts: {
  currentEpisodes?: number; totalEpisodes?: number; finished?: boolean; historyEpisode?: number;
  lang?: LangCode;
}): string {
  const lang = opts?.lang || "zh-CN";
  const current = Math.max(0, Math.floor(opts?.currentEpisodes || 0));
  const total = Math.max(0, Math.floor(opts?.totalEpisodes || 0));
  const seen = Math.max(0, Math.floor(opts?.historyEpisode || 0));
  if (total === 1 || (current <= 1 && total <= 1)) return "";
  const head = opts?.finished && total > 1
    ? trf(lang, "epTotalAll", { v0: total })
    : current > 1 ? trf(lang, "epUpdatedTo", { v0: current }) : "";
  const tail = seen > 0 ? trf(lang, "watchlistSeenEp", { v0: seen }) : tr(lang, "watchlistNotStarted");
  return head ? `${head} · ${tail}` : tail;
}

// 季数归一（整改轮4）：第二季/第2季/Season 2/Season Two/S02 同季。
// 中文数字（一..九十九等）、英文数字词（one..ninety-nine）、阿拉伯
// 数字统一成「第N季」后再比片名，防查集因季数写法不同误判无匹配/跨季。
const CN_DIGITS: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5,
  六: 6, 七: 7, 八: 8, 九: 9,
};
function parseCnNumeral(raw: string): number {
  let total = 0;
  let digit = 0;
  let seen = false;
  for (const ch of raw) {
    if (ch in CN_DIGITS) { digit = CN_DIGITS[ch]; seen = true; continue; }
    const unit = ch === "十" ? 10 : ch === "百" ? 100 : ch === "千" ? 1000 : 0;
    if (!unit) return 0;
    total += (digit || 1) * unit;
    digit = 0;
    seen = true;
  }
  return seen ? total + digit : 0;
}
const EN_NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
function parseSeasonNumber(raw: string): number {
  const s = String(raw || "").trim().toLowerCase();
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  if (/^[零〇一二两三四五六七八九十百千]+$/.test(s)) return parseCnNumeral(s);
  const parts = s.split(/[-\s]+/).filter(Boolean);
  if (parts.length === 1) return EN_NUMBERS[parts[0]] || 0;
  if (parts.length === 2 && EN_NUMBERS[parts[0]] >= 20 && EN_NUMBERS[parts[1]] < 10) {
    return EN_NUMBERS[parts[0]] + (EN_NUMBERS[parts[1]] || 0);
  }
  return 0;
}
const EN_NUMBER_WORDS = Object.keys(EN_NUMBERS).join("|");
export function normalizeTitleSeason(title: unknown): string {
  return String(title ?? "")
    .replace(/第\s*([0-9]+|[零〇一二两三四五六七八九十百千]+)\s*季/g, (m, n: string) => {
      const v = parseSeasonNumber(n);
      return v > 0 ? `第${v}季` : m;
    })
    .replace(new RegExp(`\\bseason\\s*[-#]?\\s*([0-9]+|(?:${EN_NUMBER_WORDS})(?:[-\\s](?:${EN_NUMBER_WORDS}))?)\\b`, "gi"), (m, n: string) => {
      const v = parseSeasonNumber(n);
      return v > 0 ? `第${v}季` : m;
    })
    .replace(/\bs\s*0*([0-9]+)\b/gi, (m, n: string) => {
      const v = parseInt(n, 10);
      return v > 0 ? `第${v}季` : m;
    });
}
export function seasonNormalizedTitleKey(title: unknown): string {
  return identityTitleKey(normalizeTitleSeason(title));
}
function seasonNumberOf(title: unknown): string {
  const m = /第([0-9]+)季/.exec(normalizeTitleSeason(title));
  return m ? m[1] : "";
}
function titleKeyWithoutSeason(title: unknown): string {
  return identityTitleKey(normalizeTitleSeason(title).replace(/第[0-9]+季/g, ""));
}

// 追剧逐部主动查集：原源 detail 优先，失败/无原源按标题搜索兜底
// （精确>归一精确>包含）；并发封顶 4；单部失败保留旧集数并分因。
export type WatchlistCheckResult = { id: string; checkOk: boolean; currentEpisodes: number; reason?: string };
export const WATCHLIST_CHECK_DETAIL_TIMEOUT_MS = 4000;
export const WATCHLIST_CHECK_SEARCH_TIMEOUT_MS = 3000;
export const WATCHLIST_CHECK_SEARCH_MAX_SOURCES = 3;
export const WATCHLIST_CHECK_ENTRY_TIMEOUT_MS = 9000;
// 整改 M8：整轮查集总预算 15 秒封顶停转（多部追剧不再逐部
// 9 秒串行转圈数分钟）；到期未查/在途一律保留旧状态
export const WATCHLIST_CHECK_TOTAL_TIMEOUT_MS = 15000;
export async function checkWatchlistEpisodes(
  entries: WatchlistEntryLike[],
  deps: {
    fetchDetail: (entry: WatchlistEntryLike) => Promise<LooseItem | null>;
    searchByTitle: (title: string, entry: WatchlistEntryLike) => Promise<LooseItem[]>;
    concurrency?: number;
    entryTimeoutMs?: number;
    totalTimeoutMs?: number;
    validSourceApis?: string[];
  },
): Promise<WatchlistCheckResult[]> {
  const list = Array.isArray(entries) ? entries : [];
  const out: WatchlistCheckResult[] = new Array(list.length);
  const episodesOf = (x: LooseItem | null | undefined): number => {
    const n = typeof x?.episodes === "number" ? x.episodes
      : Array.isArray(x?.episodeUrls) ? x.episodeUrls.filter(Boolean).length : 0;
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  };
  const pickByTitle = (title: string, hits: LooseItem[], entry?: WatchlistEntryLike): LooseItem | null => {
    const pool = (Array.isArray(hits) ? hits : []).filter((x) => x && typeof x === "object" && x.title);
    const wantSeason = seasonNumberOf(title);
    const exact = pool.filter((x) =>
      String(x.title).trim() === title.trim()
      || seasonNormalizedTitleKey(x.title) === seasonNormalizedTitleKey(title));
    // 搜索兜底只认精确/归一精确（季数中英文数字归一后比），
    // 包含匹配不采信（防外传/跨季误配）
    const seasonOk = exact.filter((x) => !wantSeason || seasonNumberOf(x.title) === wantSeason);
    const entryYear = normalizeIdentityYear(entry?.year);
    const yearOk = seasonOk.filter((x) => {
      const y = normalizeIdentityYear(x.year);
      return !entryYear || !y || y === entryYear;
    });
    return yearOk[0] || null;
  };
  const withTimeout = async <T,>(p: Promise<T>, ms: number): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        p,
        new Promise<T>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error("watchlist-check-timeout")), ms);
        }),
      ]);
    } finally { if (timer) clearTimeout(timer); }
  };
  const totalDeadline = Date.now()
    + Math.max(1000, deps.totalTimeoutMs || WATCHLIST_CHECK_TOTAL_TIMEOUT_MS);
  let cursor = 0;
  const worker = async () => {
    while (cursor < list.length) {
      const idx = cursor++;
      const entry = list[idx];
      const old = Math.max(0, Math.floor(entry?.lastKnownEpisodes || 0));
      // M8：总预算到期不再开新查，保留旧状态直接落结果
      if (Date.now() >= totalDeadline) {
        out[idx] = { id: entry.id, checkOk: false, currentEpisodes: old, reason: "total-timeout" };
        continue;
      }
      let reason = "no-source";
      const entryDeadline = Math.min(
        totalDeadline,
        Date.now() + Math.max(1000, deps.entryTimeoutMs || WATCHLIST_CHECK_ENTRY_TIMEOUT_MS),
      );
      const remainMs = () => Math.max(0, entryDeadline - Date.now());
      try {
        const sourceValid = !deps.validSourceApis
          || (!!entry?.sourceApi && deps.validSourceApis.some((a) => a === entry.sourceApi));
        if (entry?.sourceApi && sourceValid) {
          try {
            const detail = await withTimeout(deps.fetchDetail(entry), Math.min(WATCHLIST_CHECK_DETAIL_TIMEOUT_MS, remainMs() || 1));
            // 回验（整改轮4）：条目源与 entry 原源不一致、或详情片名
            // 与 entry 片名不符（季数归一后比；一侧无季数时基名同可
            // 接受，两侧季数不同不接受）、或年份双已知不一致时，
            // 不采信该详情集数（同 cmsId 跨源串条目防线），落搜索兜底。
            // 详情未带源/片名（旧调用方）不因此拒绝。
            const detailSource = String(detail?.cmsSourceApi || detail?.sourceApi || "");
            const sourceMismatch = !!detailSource && detailSource !== entry.sourceApi;
            let titleMismatch = false;
            if (detail?.title && entry?.title) {
              const sameFull = seasonNormalizedTitleKey(detail.title) === seasonNormalizedTitleKey(entry.title);
              const sameBase = titleKeyWithoutSeason(detail.title) === titleKeyWithoutSeason(entry.title)
                && (!seasonNumberOf(detail.title) || !seasonNumberOf(entry.title));
              const detailYear = normalizeIdentityYear(detail.year);
              const entryYear = normalizeIdentityYear(entry.year);
              titleMismatch = !(sameFull || sameBase)
                || (!!detailYear && !!entryYear && detailYear !== entryYear);
            }
            const eps = episodesOf(detail);
            if (!sourceMismatch && !titleMismatch && eps > 0) {
              out[idx] = { id: entry.id, checkOk: true, currentEpisodes: eps }; continue;
            }
            reason = sourceMismatch || titleMismatch ? "detail-mismatch" : "detail-empty";
          } catch { reason = "detail-failed"; }
        } else if (entry?.sourceApi && !sourceValid) reason = "source-invalid";
        const title = String(entry?.title || "").trim();
        if (title && remainMs() > 0) {
          try {
            const hit = pickByTitle(title, await withTimeout(deps.searchByTitle(title, entry), remainMs()), entry);
            const eps = hit ? episodesOf(hit) : 0;
            if (eps > 0) { out[idx] = { id: entry.id, checkOk: true, currentEpisodes: eps }; continue; }
            reason = hit ? "search-empty" : "no-match";
          } catch { reason = "search-failed"; }
        }
      } catch { reason = "check-failed"; }
      out[idx] = { id: entry.id, checkOk: false, currentEpisodes: old, reason };
    }
  };
  const conc = Math.max(1, Math.min(4, Math.floor(deps?.concurrency || 4)));
  await Promise.all(Array.from({ length: Math.min(conc, list.length) }, () => worker()));
  return out;
}

// 搜索首轮覆盖调度（方案§2.13，参数不变单源6s/封顶12s/并发6）：
// list 腿帽收紧 clamp(effective-1500,2500,3000)，慢源不占满槽；
// 帽不得超过有效预算本身（整改轮4：effective<2500 时帽=effective，
// 地板 2500 不得把帽抬过预算；effective<=0/非法返回 0）。
// 封顶内有未查源且剩余预算>=2500 时首轮自动续查一轮。
export function searchListCapMs(effectiveMs: number): number {
  const eff = typeof effectiveMs === "number" && Number.isFinite(effectiveMs) ? effectiveMs : 0;
  if (eff <= 0) return 0;
  return Math.min(3000, Math.max(2500, eff - 1500), eff);
}
export function shouldAutoContinueSearch(opts: {
  uncheckedCount: number; remainMs: number; checkedCount?: number;
}): boolean {
  return (opts?.uncheckedCount || 0) > 0 && (opts?.remainMs || 0) >= 2500;
}

// 追剧列表展示排序：有更新置顶，组内最近观看倒序（缺失排后），不改入参
export function sortWatchlistForDisplay<T extends { hasUpdate?: boolean; watchedAt?: number }>(items: T[]): T[] {
  if (!Array.isArray(items)) return [];
  return items
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => {
      const ua = a.item?.hasUpdate ? 1 : 0;
      const ub = b.item?.hasUpdate ? 1 : 0;
      if (ub !== ua) return ub - ua;
      const wa = typeof a.item?.watchedAt === "number" && Number.isFinite(a.item.watchedAt) ? a.item.watchedAt : -1;
      const wb = typeof b.item?.watchedAt === "number" && Number.isFinite(b.item.watchedAt) ? b.item.watchedAt : -1;
      return wb - wa || a.idx - b.idx;
    })
    .map(({ item }) => item);
}
// 底栏追剧角标数=有新集部数
export function watchlistUpdateCount(states: Array<{ hasUpdate?: boolean } | null | undefined> | null | undefined): number {
  if (!Array.isArray(states)) return 0;
  return states.filter((x) => x && x.hasUpdate === true).length;
}

// ---- 第三批（2026-12-31）纯函数层 ----
// B3-17 垃圾条目：标题特征精确匹配（整串/前缀），不误杀含同词真片
const GARBAGE_TITLE_RE = /^(同步图片|图片同步|同步中|图片同步中|占位|占位图|占位条目|测试条目|测试数据|同步图片中|正在同步|同步占位)([\s:：\-—_·.。…]*\d*)?$/;
export function isGarbageItem(item: LooseItem | null | undefined): boolean {
  if (!item || typeof item !== "object") return true;
  const title = String(item.title ?? "").trim();
  if (!title) return true;
  return GARBAGE_TITLE_RE.test(title);
}
// 分类/搜索/首页共用：过滤垃圾+标题年份去重（异年保留、保序、
// 海报非空者胜出同 dedupeCategoryItems 口径）
export function cleanDisplayItems(items: LooseItem[] | null | undefined): VideoItem[] {
  if (!Array.isArray(items)) return [];
  return dedupeByIdentity(items.filter((x) => x && typeof x === "object" && !isGarbageItem(x)), true);
}
// B3-18 元信息锁定首开：title/year/genre/director/cast/description/
// rating/area/lang 取 first 非空，播放字段取 next，换源不换元信息
const META_FIELDS = ["title", "year", "genre", "director", "cast", "description", "rating", "area", "lang", "poster", "category"] as const;
const metaNonEmpty = (v: unknown): boolean =>
  Array.isArray(v) ? v.length > 0 : typeof v === "string" ? v.trim().length > 0 : v !== undefined && v !== null && v !== "";
export function lockDetailMeta(first: LooseItem | null | undefined, next: LooseItem | null | undefined, lang: string = "zh-CN"): VideoItem {
  const f = (first && typeof first === "object" ? first : {}) as LooseItem;
  const n = (next && typeof next === "object" ? next : {}) as LooseItem;
  const out: LooseItem = { ...f, ...n };
  for (const k of META_FIELDS) {
    if (metaNonEmpty(f[k])) out[k] = f[k];
  }
  // 简介双候选中文优先（B3-31）：首开英文+新源中文时取中文，
  // 两者皆中文/皆非中文保持首开锁定口径
  const fDesc = typeof f.description === "string" ? f.description : "";
  const nDesc = typeof n.description === "string" ? n.description : "";
  if (fDesc && nDesc) out.description = pickSynopsis([fDesc, nDesc], lang) === nDesc && pickSynopsis([fDesc], lang) !== pickSynopsis([fDesc, nDesc], lang) ? nDesc : fDesc;
  return out as VideoItem;
}
// B3-25 分类切换：切不同类目 loading/failed 即清旧不滞留；
// 同类目刷新保旧（batch2 口径）；已有新 items 直接显新
export function categorySwitchDisplay(opts: {
  prevCategory?: string; nextCategory?: string;
  previous?: LooseItem[]; items?: LooseItem[];
  loading?: boolean; failed?: boolean;
}): VideoItem[] {
  const previous = Array.isArray(opts?.previous) ? opts.previous : [];
  const items = Array.isArray(opts?.items) ? opts.items : [];
  if (items.length > 0) return items as VideoItem[];
  if (!(opts?.loading || opts?.failed)) return items as VideoItem[];
  if (String(opts?.prevCategory ?? "") !== String(opts?.nextCategory ?? "")) return [];
  return previous as VideoItem[];
}
// B3-26 播放文案口径：电影/单集正片、电视剧第1集、综艺第1期
export function playButtonLabel(item: LooseItem | null | undefined): { key: string; episodeNoun: string } {
  const cat = String(item?.category ?? "");
  const eps = typeof item?.episodes === "number" ? item.episodes : 0;
  if (/综艺|真人秀/.test(cat)) return { key: "playEp1Variety", episodeNoun: "第1期" };
  if (eps <= 1 || /电影|影片/.test(cat)) return { key: "playNow", episodeNoun: "正片" };
  return { key: "playEp1", episodeNoun: "第1集" };
}
// 审查 L1：测速耗时统一 streamMs 口径（同 probe.probeCostMs：
// 有限非负 streamMs 优先、缺失/非有限/负以 ms 兜底、双无效
// Infinity）。颜色（SourcesSheet msColor）、显示（probeRowDisplay）、
// 排序（orderProbeRows）三处同此口径，不再颜色按 streamMs、
// 显示/排序按总 ms 互相矛盾。
export function probeDisplayCostMs(
  pr: { ms?: number; streamMs?: number } | null | undefined,
): number {
  if (typeof pr?.streamMs === "number" && Number.isFinite(pr.streamMs) && pr.streamMs >= 0) return pr.streamMs;
  if (typeof pr?.ms === "number" && Number.isFinite(pr.ms) && pr.ms >= 0) return pr.ms;
  return Number.POSITIVE_INFINITY;
}
// B3-27 测速行：超时显「超时」不显封顶毫秒；ok 显 streamMs 口径耗时（L1）
export function probeRowDisplay(
  pr: { status?: string; ms?: number; streamMs?: number; probedAt?: number } | null | undefined,
  now: number = Date.now(),
): { text: string; kind: "ok" | "timeout" | "probing" | "failed" | "notfound" } {
  void now;
  const status = String(pr?.status || "");
  const ms = typeof pr?.ms === "number" && Number.isFinite(pr.ms) && pr.ms >= 0 ? pr.ms : null;
  if (status === "timeout" || (status === "fail" && ms !== null && ms >= TIMEOUT_CMS)) {
    return { text: "超时", kind: "timeout" };
  }
  if (status === "ok") {
    const cost = probeDisplayCostMs(pr);
    return { text: Number.isFinite(cost) ? `${Math.round(cost)}ms` : "", kind: "ok" };
  }
  if (status === "probing" || !status) return { text: "测速中", kind: "probing" };
  if (status === "notfound") return { text: "未找到", kind: "notfound" };
  return { text: "连接失败", kind: "failed" };
}
// 在播源置顶，其余新鲜 ok 按 streamMs 口径升序（L1），probing 次之，陈旧 ok
// （整改 M5：probedAt 超 10 分钟/未来/非有限，ms 不显也不参与
// 排序，沉到 probing 后）、超时/失败/未找到沉底。无 probedAt
// 存量结果照常新鲜（同 probe.isProbeFresh 口径）
// PROBE_ROW_FRESH_MS 定义见 sourcePickable 上方（M3 前移）
export function orderProbeRows<T extends { id: string; status?: string; ms?: number; streamMs?: number; probedAt?: number }>(
  rows: T[],
  currentId?: string,
  now: number = Date.now(),
): T[] {
  const fresh = (r: T): boolean => isProbeResultFresh(r, now);
  const rank = (r: T): number => {
    if (currentId && r.id === currentId) return 0;
    const kind = probeRowDisplay(r, now).kind;
    if (kind === "ok") return fresh(r) ? 1 : 3;
    return kind === "probing" ? 2 : 4;
  };
  return (Array.isArray(rows) ? rows : [])
    .map((r, idx) => ({ r, idx }))
    .sort((a, b) => {
      const ra = rank(a.r); const rb = rank(b.r);
      if (ra !== rb) return ra - rb;
      if (ra === 1) {
        const ma = probeDisplayCostMs(a.r);
        const mb = probeDisplayCostMs(b.r);
        if (ma !== mb) return ma - mb;
      }
      return a.idx - b.idx;
    })
    .map(({ r }) => r);
}
// B3-31 简介本地化：中文界面有中文简介优先，无中文回落首个非空
export function pickSynopsis(candidates: unknown, lang?: string): string {
  const list = (Array.isArray(candidates) ? candidates : [candidates])
    .map((c) => (typeof c === "string" ? c.trim()
      : c && typeof c === "object" && typeof (c as LooseItem).description === "string"
        ? String((c as LooseItem).description).trim() : ""))
    .filter(Boolean);
  if (list.length === 0) return "";
  if (!lang || /^zh/i.test(lang)) {
    const zh = list.find((s) => /[\u4e00-\u9fff]/.test(s));
    if (zh) return zh;
  } else {
    // L4：非中文界面优先非中文简介，无则回落首个非空
    const nonZh = list.find((s) => !/[\u4e00-\u9fff]/.test(s));
    if (nonZh) return nonZh;
  }
  return list[0];
}
// B3-30 豆瓣卡宽与最新上映卡宽一致（PosterCard card 112）
export const LATEST_CARD_WIDTH = 112;
export const DOUBAN_CARD_WIDTH = LATEST_CARD_WIDTH;
