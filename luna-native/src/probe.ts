// 换源测速（详情与播放器共用）：对每个启用源按片名实测（响应时间 + 是否命中本片 + 集数），
// 命中后再探活到流层：实际请求第 1 集播放地址，确认 m3u8 播放列表可达（200 + #EXTM3U），
// 避免「接口测速最快但流已 404」的源被推荐/自动切过去。原生端 fetch 直连。

import { useCallback, useEffect, useRef, useState } from "react";
import { fetchJsonViaProxy, getHlsProxyBase, mapCmsVod, normalizeTitle, normalizeUrlKey, orderSourcesForData, parseCmsPlayUrl, resolveHlsUrl, sanitizeCmsList, stripSeasonSuffix, TIMEOUT_CMS, type VideoSource } from "./data";
import { yearCompatible } from "./playbackResolve";

export type ProbeResult = {
  status: "probing" | "ok" | "notfound" | "fail" | "streamfail";
  ms?: number;
  // 流层探活耗时（首分片可达）：退步3 候选门控只认此判快慢（S3），总 ms 不替代
  streamMs?: number;
  probedAt?: number;
  episodes?: number;
  hit?: any;
};

// 从 vod_play_url 提取选中线路组第 1 集的播放地址：与 parseCmsPlayUrl
// 共用同一选组（优先 .m3u8 直链组），探活不再测云播页面假阳性
export function firstEpisodeUrl(playUrl: string): string {
  // 首个可播集（Low2：首集空位时取下一可播集，探活不测空位）
  return parseCmsPlayUrl(String(playUrl || "")).find((e) => e.url)?.url || "";
}

// ---- CR-20261231 验可播（三值证据）：赢家标准对齐播放器实际要求 ----
// 金鹰型坏地址（非 m3u8 云播页/错误页 200）旧探活只看状态码判活；
// 现非 m3u8 必须 Content-Type 为视频/流类型或首字节魔数
// (ftyp/EBML/TS sync) 才判 playable，HTML/JSON/文本判 unplayable
// （含 octet-stream 伪装 body 嗅探）；m3u8 验清单 #EXTM3U + 首
// 子资源可达（master→子清单→首分片，子资源明确 HTML/JSON/404
// 判 unplayable）。超时/DNS/网络/502-504/abort/403/空体判
// unknown（无实证，不落播放账、不冒充不可播）；404/410 实证
// unplayable。验证超时 Lu 拍板 2.5 秒。
export const VERIFY_PLAYABLE_TIMEOUT_MS = 2500;

export type PlayableVerdict = "playable" | "unplayable" | "unknown";
export type VerifyPlayableResult = {
  verdict: PlayableVerdict;
  reason: string;
  host: string;
  isM3u8: boolean;
};

const VERIFY_UA =
  "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36";

type LegResult = {
  status: number;
  contentType: string;
  bytes: Uint8Array;
  errorKind: "" | "timeout" | "dns" | "network" | "abort";
  truncated?: boolean;
};

function sniffKind(bytes: Uint8Array): "html" | "json" | "video" | "playlist" | "empty" | "other" {
  if (!bytes || bytes.length === 0) return "empty";
  // 视频魔数：MP4 ftyp（偏移 4）、EBML(WebM/MKV)、TS sync 0x47
  if (
    bytes.length >= 8 &&
    bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70
  ) return "video";
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return "video";
  if (bytes[0] === 0x47 && bytes.length >= 4 && (bytes[1] & 0x40) !== 0) return "video";
  let text = "";
  try {
    text = new TextDecoder().decode(bytes.slice(0, 512));
  } catch {
    return "other";
  }
  const head = text.replace(/^\uFEFF/, "").trimStart();
  if (!head) return "empty";
  if (head.startsWith("#EXTM3U")) return "playlist";
  if (/^<!doctype\s+html/i.test(head) || /^<html[\s>]/i.test(head) || /^<\?xml/i.test(head)) return "html";
  if (head.startsWith("{") || head.startsWith("[")) return "json";
  return "other";
}

// 文本错误页嗅探（整改轮2 Low5）：分片无 Content-Type 且 body
// 为文本错误页（403 Forbidden 等纯文本）不得凭非空字节判
// playable。合法 UTF-8、无控制字符的文本且含错误文案（HTTP
// 状态/Forbidden/Unavailable/error/拒绝/过期等）才判错误页；
// 无错误文案的纯文本不误杀（不凭文本形态单独落账熔断），
// 二进制分片与 TS 魔数在调用处先行放行，WebVTT 豁免。
const TEXT_ERROR_RE =
  /\b(?:400|401|403|404|405|410|429|500|502|503|504)\b|forbidden|unauthorized|not found|service unavailable|bad gateway|gateway timeout|access denied|permission denied|invalid (?:token|signature|request|link|url)|expired|error|failed|failure|unavailable|blocked|denied|not available|does not exist|错误|失败|拒绝|过期|失效|无效|不存在|不可用|被禁止|未授权|访问受限/i;
function isTextErrorBody(bytes: Uint8Array): boolean {
  if (!bytes || bytes.length === 0) return false;
  let text = "";
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return false;
  }
  const head = text.replace(/^\uFEFF/, "").trimStart();
  if (!head || head.startsWith("WEBVTT")) return false;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return false;
    if (code === 0x7f) return false;
  }
  return TEXT_ERROR_RE.test(text);
}

export type VerifyPlayableOptions = {
  // 整改 H5：与播放路径一致——源站 Referer（非播放 host origin）
  cmsSourceApi?: string;
  // m3u8 清单/子清单/分片经 HLS 代理改写；未传用 App 注入的
  // 当前 HLS 代理基址（Player loadStream 同口径），传 "" 直连
  hlsProxyBase?: string;
};
export async function verifyPlayableUrl(
  url: string,
  timeoutMs: number = VERIFY_PLAYABLE_TIMEOUT_MS,
  signal?: AbortSignal,
  opts?: VerifyPlayableOptions,
): Promise<VerifyPlayableResult> {
  const isM3u8 = /\.m3u8($|\?)/i.test(String(url || ""));
  let host = "";
  try { host = new URL(String(url)).hostname.toLowerCase(); } catch { host = ""; }
  const done = (verdict: PlayableVerdict, reason: string): VerifyPlayableResult =>
    ({ verdict, reason, host, isM3u8 });
  if (!url || typeof fetch !== "function") return done("unknown", "no-url");
  if (signal?.aborted) return done("unknown", "abort");
  const deadline = Date.now() + Math.max(1, timeoutMs);
  const hlsProxyBase = opts?.hlsProxyBase ?? getHlsProxyBase();
  let cmsReferer = "";
  try { cmsReferer = opts?.cmsSourceApi ? new URL(opts.cmsSourceApi).origin + "/" : ""; } catch { cmsReferer = ""; }

  // 证据足够判定（整改 M1 早停）：魔数/HTML/JSON 嗅探已判、清单
  // 首行+子行已齐、或已读满 Range 8192 时不再读 body
  const evidenceSufficient = (bytes: Uint8Array, kind: "playlist" | "media"): boolean => {
    const sniff = sniffKind(bytes);
    if (kind === "media") {
      return sniff === "video" || sniff === "html" || sniff === "json" || sniff === "playlist"
        || bytes.length >= 8192;
    }
    if (sniff === "html" || sniff === "json" || sniff === "video") return true;
    let text = "";
    try { text = new TextDecoder().decode(bytes); } catch { return false; }
    const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
    // 末段无换行可能是半行，不作早停依据
    const complete = text.endsWith("\n") ? lines : lines.slice(0, -1);
    const nonEmpty = complete.map((x) => x.trim()).filter(Boolean);
    if (nonEmpty.length === 0) return false;
    if (nonEmpty[0] !== "#EXTM3U") return true;
    return nonEmpty.some((x) => !x.startsWith("#"));
  };

  // 单腿：合并外部 signal + 总 deadline；m3u8 链（清单/子清单/
  // 分片）经 HLS 代理、Referer 源站 origin，与播放路径一致（H5）；
  // 非 m3u8 直连（播放路径直连）但 Referer 仍源站 origin
  const leg = async (
    u: string, range: boolean, viaHlsProxy: boolean, kind: "playlist" | "media",
  ): Promise<LegResult> => {
    const remain = deadline - Date.now();
    if (remain <= 0) return { status: 0, contentType: "", bytes: new Uint8Array(), errorKind: "timeout" };
    if (signal?.aborted) return { status: 0, contentType: "", bytes: new Uint8Array(), errorKind: "abort" };
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    let timedOut = false;
    const timer = ctrl ? setTimeout(() => { timedOut = true; ctrl.abort(); }, remain) : null;
    const onAbort = () => ctrl?.abort();
    signal?.addEventListener?.("abort", onAbort);
    const classify = (e: unknown): LegResult["errorKind"] => {
      if (signal?.aborted) return "abort";
      if (timedOut) return "timeout";
      const msg = String((e as { message?: unknown })?.message ?? e ?? "");
      if (/unknownhost|unable to resolve|enotfound|getaddrinfo|dns/i.test(msg)) return "dns";
      if (/abort/i.test(msg) || (e as { name?: unknown })?.name === "AbortError") return "timeout";
      return "network";
    };
    try {
      let referer = cmsReferer;
      if (!referer) {
        try { referer = new URL(u).origin + "/"; } catch { referer = ""; }
      }
      const fetchUrl = viaHlsProxy && hlsProxyBase ? resolveHlsUrl(u, hlsProxyBase) : u;
      const res = await fetch(fetchUrl, {
        ...(ctrl ? { signal: ctrl.signal } : {}),
        headers: {
          "User-Agent": VERIFY_UA,
          ...(referer ? { Referer: referer } : {}),
          ...(range ? { Range: "bytes=0-8191" } : {}),
        },
      } as RequestInit);
      const status = typeof res?.status === "number" ? res.status : 0;
      let contentType = "";
      try {
        contentType = String(res?.headers?.get?.("content-type") ?? "").toLowerCase();
      } catch { contentType = ""; }
      if (status < 200 || status >= 300) {
        try { await res?.body?.cancel?.(); } catch { /* 已断 */ }
        return { status, contentType, bytes: new Uint8Array(), errorKind: "" };
      }
      const abortP = new Promise<never>((_resolve, reject) => {
        const fail = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        if (ctrl?.signal.aborted) fail();
        else ctrl?.signal.addEventListener?.("abort", fail);
      });
      const cap = 1024 * 1024;
      const reader = res?.body?.getReader?.();
      let bytes: Uint8Array = new Uint8Array();
      let truncated = false;
      if (reader) {
        const chunks: Uint8Array[] = [];
        let total = 0;
        const assemble = (): Uint8Array => {
          const out = new Uint8Array(Math.min(total, cap));
          let off = 0;
          for (const c of chunks) {
            const take = Math.min(c.length, out.length - off);
            if (take <= 0) break;
            out.set(c.slice(0, take), off);
            off += take;
          }
          return out;
        };
        for (;;) {
          const chunk = await Promise.race([reader.read(), abortP]);
          if (chunk?.done) break;
          const value: unknown = chunk?.value;
          const arr = value instanceof Uint8Array
            ? value
            : typeof value === "string"
              ? new TextEncoder().encode(value)
              : new Uint8Array();
          chunks.push(arr);
          total += arr.length;
          if (total > cap) {
            truncated = true;
            try { await reader.cancel(); } catch { /* 已断 */ }
            try { ctrl?.abort(); } catch { /* 已断 */ }
            break;
          }
          // M1 早停：证据足够即 cancel reader，不读满 1MB
          if (evidenceSufficient(assemble(), kind)) {
            try { await reader.cancel(); } catch { /* 已断 */ }
            break;
          }
        }
        bytes = assemble();
      } else if (typeof res?.arrayBuffer === "function") {
        const buf = await Promise.race([res.arrayBuffer(), abortP]);
        truncated = buf.byteLength > cap;
        bytes = new Uint8Array(buf).slice(0, cap) as Uint8Array;
      } else if (typeof res?.text === "function") {
        const text = await Promise.race([res.text(), abortP]);
        const encoded = new TextEncoder().encode(String(text ?? ""));
        truncated = encoded.length > cap;
        bytes = encoded.slice(0, cap) as Uint8Array;
      }
      return { status, contentType, bytes, errorKind: "", truncated };
    } catch (e) {
      return { status: 0, contentType: "", bytes: new Uint8Array(), errorKind: classify(e) };
    } finally {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener?.("abort", onAbort);
    }
  };

  const statusVerdict = (status: number): VerifyPlayableResult | null => {
    if (status === 404 || status === 410) return done("unplayable", `http-${status}`);
    if (status >= 400) return done("unknown", `http-${status}`);
    return null;
  };

  try {
    if (!isM3u8) {
      const r = await leg(url, true, false, "media");
      if (r.errorKind) return done("unknown", r.errorKind);
      const sv = statusVerdict(r.status);
      if (sv) return sv;
      const sniff = sniffKind(r.bytes);
      if (sniff === "html" || sniff === "json") return done("unplayable", `body-${sniff}`);
      if (sniff === "video" || sniff === "playlist") return done("playable", `magic-${sniff}`);
      if (sniff === "empty") return done("unknown", "empty-body");
      const ct = r.contentType;
      if (ct.startsWith("video/") || ct.includes("mpegurl") || ct.includes("mp2t")) {
        return done("playable", "content-type-video");
      }
      if (
        ct.startsWith("text/html") || ct.includes("application/json") ||
        ct.startsWith("text/plain") || ct.startsWith("text/xml") || ct.includes("application/xml")
      ) {
        return done("unplayable", "content-type-text");
      }
      if (ct.includes("octet-stream")) {
        return sniff === "other" && r.bytes.length > 0 && r.bytes.every((b) => b < 0x80)
          ? done("unplayable", "octet-text-body")
          : done("unknown", "octet-no-magic");
      }
      return done("unknown", "no-evidence");
    }
    // m3u8：清单 → 首子资源（子清单递归、首分片可达）；深度上限
    // 8（整改 M2，嵌套 6 层不假阴性），超深判 unknown 不落账
    let current = url;
    const visited = new Set<string>();
    for (let depth = 0; depth < 8; depth++) {
      if (visited.has(current)) return done("unplayable", "playlist-loop");
      visited.add(current);
      const r = await leg(current, false, true, "playlist");
      if (r.errorKind) return done("unknown", r.errorKind);
      const sv = statusVerdict(r.status);
      if (sv) return sv;
      if (r.truncated) return done("unknown", "playlist-oversize");
      const sniff = sniffKind(r.bytes);
      if (sniff === "html" || sniff === "json") return done("unplayable", `playlist-body-${sniff}`);
      if (sniff === "empty") return done("unknown", "playlist-empty");
      let text = "";
      try {
        const decoder = new TextDecoder();
        text = decoder.decode(r.bytes, { stream: true }) + decoder.decode();
      } catch { text = ""; }
      const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
      if (lines.length === 0) return done("unknown", "playlist-empty");
      // M2 清单须首个非空行 #EXTM3U，前有垃圾行不冒充清单
      if (lines[0] !== "#EXTM3U") return done("unplayable", "playlist-no-extm3u");
      const childLine = lines.find((x) => !x.startsWith("#"));
      // EXTINF 无子行/无子资源：无证据判 unknown 不落账（非误杀）
      if (!childLine) return done("unknown", "playlist-no-child");
      let child = "";
      try { child = new URL(childLine, current).toString(); } catch { child = ""; }
      if (!child) return done("unplayable", "playlist-bad-child");
      if (/\.m3u8($|\?)/i.test(child)) { current = child; continue; }
      const seg = await leg(child, true, true, "media");
      if (seg.errorKind) return done("unknown", `segment-${seg.errorKind}`);
      const segSv = statusVerdict(seg.status);
      if (segSv) return segSv;
      const segSniff = sniffKind(seg.bytes);
      // 分片空体无证据判 unknown，不冒充 playable（M2 假阳性防线）
      if (segSniff === "empty") return done("unknown", "segment-empty");
      if (segSniff === "html" || segSniff === "json") return done("unplayable", `segment-body-${segSniff}`);
      // 魔数实证优先于 CT：text/plain 误标但 TS 魔数判 playable
      if (segSniff === "video" || segSniff === "playlist") return done("playable", "playlist+segment-magic");
      // 无 CT 纯文本错误页判 unplayable（整改轮2 Low5）：文本
      // body 不是媒体分片，不凭非空字节判 playable；二进制
      // 分片（非纯文本）仍走下方字节实证
      if (!seg.contentType && isTextErrorBody(seg.bytes)) {
        return done("unplayable", "segment-text-body");
      }
      if (
        seg.contentType.startsWith("text/html") || seg.contentType.includes("application/json") ||
        seg.contentType.startsWith("text/plain")
      ) {
        return done("unplayable", "segment-content-type-text");
      }
      if (
        seg.contentType.startsWith("video/") || seg.contentType.includes("mp2t") ||
        seg.contentType.includes("mpegurl") || seg.contentType.includes("octet-stream")
      ) {
        return done("playable", "playlist+segment");
      }
      // 分片非空且非 HTML/JSON/文本 CT：清单+分片字节可达即实证
      // （无 CT 的 CDN 分片不假阴性；空体已在上方判 unknown）
      if (seg.bytes.length > 0) return done("playable", "playlist+segment-bytes");
      return done("unknown", "segment-no-evidence");
    }
    return done("unknown", "playlist-too-deep");
  } catch {
    return done("unknown", "exception");
  }
}

// 流层探活（深探）：与验可播同口径，playable 才算活（unknown 不
// 冒充活、也不冒充死——探活排序只认实证活）
export async function checkStreamAlive(url: string, timeoutMs = 6000, signal?: AbortSignal, opts?: VerifyPlayableOptions): Promise<boolean> {
  if (!url || typeof fetch !== "function") return false;
  if (signal?.aborted) return false;
  const r = await verifyPlayableUrl(url, timeoutMs, signal, opts);
  return r.verdict === "playable";
}


export function useSourceProbes(videoSources: VideoSource[], adultFilter: boolean, hideAdultSource: boolean) {
  const [probes, setProbes] = useState<Record<string, ProbeResult>>({});
  const probesRef = useRef(probes);
  probesRef.current = probes;
  const probeTitleRef = useRef<string>("");
  const probeGenRef = useRef(0);
  const genCtrlRef = useRef<any>(null);
  const activeRef = useRef(0);
  type Waiter = { resolve: () => void; reject: (e: any) => void; signal: any; onAbort: () => void };
  const waitersRef = useRef<Waiter[]>([]);
  const acquire = useCallback((signal?: any): Promise<void> => {
    if (signal?.aborted) return Promise.reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    if (activeRef.current < 4 && waitersRef.current.length === 0) {
      activeRef.current += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        resolve, reject, signal,
        onAbort: () => {
          const i = waitersRef.current.indexOf(waiter);
          if (i >= 0) waitersRef.current.splice(i, 1);
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        },
      };
      waitersRef.current.push(waiter);
      signal?.addEventListener?.("abort", waiter.onAbort);
    });
  }, []);
  const release = useCallback(() => {
    // 槽转移给未取消的等待者；已取消者已自移除不占槽（守恒）
    while (waitersRef.current.length > 0) {
      const next = waitersRef.current.shift() as Waiter;
      next.signal?.removeEventListener?.("abort", next.onAbort);
      if (next.signal?.aborted) { next.reject(Object.assign(new Error("aborted"), { name: "AbortError" })); continue; }
      next.resolve();
      return;
    }
    activeRef.current = Math.max(0, activeRef.current - 1);
  }, []);
  // 卸载取消在途探活（§3.2）
  useEffect(() => () => { genCtrlRef.current?.abort(); }, []);

  const probe = useCallback(
    (title: string, force = false) => {
      if (!title || typeof fetch !== "function") return;
      const titleChanged = probeTitleRef.current !== title;
      if (titleChanged || force) {
        // 换片/force 重探 abort 旧代次（含排队 waiters）
        genCtrlRef.current?.abort();
        genCtrlRef.current = typeof AbortController !== "undefined" ? new AbortController() : null;
        probeGenRef.current += 1;
        if (titleChanged) { probeTitleRef.current = title; setProbes({}); }
        force = true;
      } else if (!genCtrlRef.current) {
        genCtrlRef.current = typeof AbortController !== "undefined" ? new AbortController() : null;
      }
      const gen = probeGenRef.current;
      const signal = genCtrlRef.current?.signal;
      const isCurrent = () => probeGenRef.current === gen && probeTitleRef.current === title && !signal?.aborted;
      const setProbe = (id: string, result: ProbeResult) => {
        if (!isCurrent()) return;
        setProbes((p) => ({ ...p, [id]: result }));
      };
      const pool = videoSources.filter((s) => s.enabled && !((adultFilter || hideAdultSource) && s.isAdult));
      const ordered = orderSourcesForData(pool);
      ordered.forEach((s) => {
        // S1 探活新鲜度：同片再次 probe 时，在途（probing）不重复发、
        // 新鲜期内 settled 结果不重探（防探活风暴）；超
        // PROBE_FRESH_MS 的 settled 结果（ok/fail 等）与未来
        // probedAt（isProbeFresh 判不新鲜）必须重探刷新，不许陈旧
        // 结果永久冒充当前证据
        const existing = probesRef.current[s.id];
        if (!force && existing && (existing.status === "probing" || isProbeFresh(existing))) return;
        setProbe(s.id, { status: "probing" });
        void (async () => {
          let acquired = false;
          let t0 = Date.now();
          try {
            await acquire(signal);
            acquired = true;
            // M新5 排队等待不吃 CMS+流层共享预算：预算/耗时自拿到
            // 并发槽起算（旧写法 t0 在排队前，排队 7 秒的源拿到槽
            // 时预算已被队列吃光，流层无预算误判 streamfail）
            t0 = Date.now();
            if (!isCurrent()) return;
            const stripped = stripSeasonSuffix(title);
            const queryOnce = async (q: string, budget: number) => {
              const d = await fetchJsonViaProxy(
                `${s.api.replace(/\/+$/, "")}/?ac=videolist&wd=${encodeURIComponent(q)}`,
                "", "", Math.max(1, budget), signal, "background",
              );
              const list = sanitizeCmsList(d?.list);
              const want = normalizeTitle(stripSeasonSuffix(title));
              return list.find((v: any) => normalizeTitle(stripSeasonSuffix(String(v.vod_name || ""))) === want) || null;
            };
            let hit = await queryOnce(stripped, TIMEOUT_CMS);
            if (!hit && stripped !== title) {
              const remain = TIMEOUT_CMS - (Date.now() - t0);
              if (remain > 0 && isCurrent()) hit = await queryOnce(title, remain);
            }
            if (!isCurrent()) return;
            if (!hit) {
              setProbe(s.id, { status: "notfound", ms: Date.now() - t0, probedAt: Date.now() });
              return;
            }
            const episodes = parseCmsPlayUrl(String(hit.vod_play_url || "")).length;
            const streamUrl = firstEpisodeUrl(hit.vod_play_url || "");
            // M10 预算不叠加：CMS+流层共享 TIMEOUT_CMS 总预算，
            // CMS 耗尽则流层无预算判 streamfail，不再额外 +1000
            const streamBudget = TIMEOUT_CMS - (Date.now() - t0);
            const streamT0 = Date.now();
            const alive = streamUrl && streamBudget > 0
              ? await checkStreamAlive(streamUrl, streamBudget, signal, { cmsSourceApi: s.api }) : false;
            if (!isCurrent()) return;
            setProbe(s.id, {
              status: alive ? "ok" : "streamfail",
              ms: Date.now() - t0,
              streamMs: Date.now() - streamT0,
              probedAt: Date.now(),
              episodes,
              hit: mapCmsVod(hit, s.name, s.api, s.detailUrl || ""),
            });
          } catch {
            if (isCurrent()) setProbe(s.id, { status: "fail", ms: Date.now() - t0, probedAt: Date.now() });
          } finally {
            if (acquired) release();
          }
        })();
      });
    },
    [videoSources, adultFilter, hideAdultSource, acquire, release],
  );

  return { probes, probe };
}

// 探活结果有效期：超龄 ok 不作数（源站状态早已变化），选源/门控
// 当无候选信息处理；无 probedAt 的存量结果照常可用（旧数据兼容）。
// probedAt 在未来（时钟回拨/数据损坏）同样不算新鲜（N3），哪怕
// 只未来几秒也不作数，防未来慢候选延期门控/污染排序与摘要
export const PROBE_FRESH_MS = 10 * 60 * 1000;

export function isProbeFresh(pr: ProbeResult | undefined | null, now = Date.now()): boolean {
  if (!pr) return false;
  // 无 probedAt 的存量结果照常可用；显式非有限值（NaN/±Infinity，
  // 数据损坏）不算新鲜，不得靠比较恒假蒙混过关（L3）
  if (pr.probedAt === undefined) return true;
  if (typeof pr.probedAt !== "number" || !Number.isFinite(pr.probedAt)) return false;
  const age = now - pr.probedAt;
  return age >= 0 && age <= PROBE_FRESH_MS;
}

// 探活耗时统一口径（选源/池排序/摘要共用；门控另走 S3 流层口径）：有限非负
// streamMs 优先，非有限/缺失/负以有限非负 ms 兜底，双无效为
// Infinity 不胜有限候选（L3/L4 防 NaN 锁死排序；负耗时为时钟
// 回拨/数据损坏，恒胜一切有限候选，须同非有限口径排除）
export function probeCostMs(pr: ProbeResult | undefined | null): number {
  if (!pr) return Number.POSITIVE_INFINITY;
  if (typeof pr.streamMs === "number" && Number.isFinite(pr.streamMs) && pr.streamMs >= 0) return pr.streamMs;
  if (typeof pr.ms === "number" && Number.isFinite(pr.ms) && pr.ms >= 0) return pr.ms;
  return Number.POSITIVE_INFINITY;
}

// 合格候选集（选源/门控共用同一合格判定，身份归一不变量）：
// 探测结果里流层探活通过（ok）、新鲜、启用、非当前源、非已试源
// （第 4 参 api 集合），带 opts 时再核成人过滤/标题/年份/目标集证据
export type FastestOpts = {
  title?: string; year?: any; targetEpisode?: number;
  adultFilter?: boolean; hideAdultSource?: boolean;
};
function eligibleProbeCandidates(
  probes: Record<string, ProbeResult>,
  videoSources: VideoSource[],
  currentApi: string | undefined,
  triedApis?: Set<string>,
  opts?: FastestOpts,
): Array<{ src: VideoSource; pr: ProbeResult }> {
  const curKey = currentApi ? normalizeUrlKey(currentApi) : "";
  const triedKeys = new Set([...(triedApis || [])].map((a) => normalizeUrlKey(a)));
  const out: Array<{ src: VideoSource; pr: ProbeResult }> = [];
  Object.entries(probes).forEach(([id, pr]) => {
    if (!pr || pr.status !== "ok") return;
    if (!isProbeFresh(pr)) return;
    const src = videoSources.find((s) => s.id === id);
    if (!src || !src.enabled) return;
    const key = normalizeUrlKey(src.api);
    if (curKey && key === curKey) return;
    if (triedKeys.has(key)) return;
    if (opts) {
      if ((opts.adultFilter || opts.hideAdultSource) && src.isAdult) return;
      // M1 无证据候选不合格：带身份口径（title/year/target）时
      // hit 必须在场且标题可核；集数证据（episodes 或目标集地址）
      // 缺失不得靠未知放行参与门控/选源
      const hit = pr.hit;
      if ((opts.title || opts.year !== undefined || opts.targetEpisode) && !hit) return;
      if (opts.title) {
        if (!hit?.title) return;
        if (normalizeTitle(stripSeasonSuffix(String(hit.title))) !== normalizeTitle(stripSeasonSuffix(opts.title))) return;
      }
      if (opts.year !== undefined && hit && !yearCompatible(opts.year, hit.year)) return;
      const target = opts.targetEpisode && opts.targetEpisode > 0 ? opts.targetEpisode : 1;
      const eps = typeof hit?.episodes === "number" ? hit.episodes : pr.episodes;
      const targetUrl = Array.isArray(hit?.episodeUrls) ? hit.episodeUrls[target - 1] : undefined;
      // L终1 目标集 trim 判空与 probeHitOk 统一：集表在场时目标集
      // 地址须为非空白串，空串/纯空白/非串哪怕集数计数达标也不合格
      const targetUrlOk = typeof targetUrl === "string" && targetUrl.trim().length > 0;
      if (opts.targetEpisode) {
        const hasEpEvidence = (typeof eps === "number" && eps >= target) || targetUrlOk;
        if (!hasEpEvidence) return;
      }
      if (typeof eps === "number" && eps > 0 && eps < target) return;
      if (Array.isArray(hit?.episodeUrls) && hit.episodeUrls.length > 0 && !targetUrlOk) return;
    }
    out.push({ src, pr });
  });
  return out;
}

// 错误层一键切最快源 / 门控切源共用选源：合格候选中按
// probeCostMs（streamMs 优先、缺失以 ms 兜底）最快的那个。
// S2 非有限耗时判不合格：probeCostMs=Infinity（双耗时非有限/
// 缺失/负）的候选哪怕唯一也不得被选为「最快」——无耗时证据
// 不许冒充最快证据（换源池竞速兜底不受此影响）
export function fastestOtherSource(
  probes: Record<string, ProbeResult>,
  videoSources: VideoSource[],
  currentApi: string | undefined,
  triedApis?: Set<string>,
  opts?: FastestOpts,
): { src: VideoSource; pr: ProbeResult } | null {
  let best: { src: VideoSource; pr: ProbeResult } | null = null;
  eligibleProbeCandidates(probes, videoSources, currentApi, triedApis, opts).forEach((cand) => {
    const cost = probeCostMs(cand.pr);
    if (!Number.isFinite(cost)) return;
    if (!best || cost < probeCostMs(best.pr)) best = cand;
  });
  return best;
}

// S3 门控 4000 阈值统一流层口径：只认合格候选中有限非负
// streamMs 的最小值；总 ms 永不替代 streamMs 参与门控——
// 无 streamMs 证据的候选对门控是 unknown（不凭 ms<4000 判
// fast、不凭 ms>=4000 延期），也不得遮蔽其他有 streamMs
// 证据的慢候选。无任一 streamMs 证据返回 null（unknown）。
// 选源排序/摘要的 ms 兜底（probeCostMs）不在此口径内推翻
export function candidateGateStreamMs(
  probes: Record<string, ProbeResult>,
  videoSources: VideoSource[],
  currentApi: string | undefined,
  triedApis?: Set<string>,
  opts?: FastestOpts,
): number | null {
  let best: number | null = null;
  eligibleProbeCandidates(probes, videoSources, currentApi, triedApis, opts).forEach(({ pr }) => {
    if (typeof pr.streamMs !== "number" || !Number.isFinite(pr.streamMs) || pr.streamMs < 0) return;
    if (best === null || pr.streamMs < best) best = pr.streamMs;
  });
  return best;
}

// ---- 第六批①A 探活证据复用（只存内存不落盘）----
// 详情探活 hit+流层判定落证据表，取址复用窗 120 秒内 playable
// 实证直接落定不重验；unknown/streamfail 只作 fallback 资格；
// 集号不符/地址变化只复用 hit 集表目标集重验；过期/未来时间/
// 池或成人指纹变化失效；播放熔断（api/host）优先于证据。
export const PROBE_EVIDENCE_REUSE_MS = 120000;
export type ProbeEvidence = {
  api: string; title: string; episode: number; playUrl: string;
  verdict: "playable" | "unknown" | "streamfail";
  probedAt: number; hit?: any; poolKey?: string; adultKey?: string;
};
export type ProbeEvidenceTable = Record<string, ProbeEvidence>;
const evidenceApiKey = (api: string): string =>
  String(api || "").trim().toLowerCase().replace(/\/+$/, "");
const evidenceTitleKey = (title: string): string =>
  normalizeTitle(stripSeasonSuffix(String(title || "")));
const evidenceKey = (api: string, title: string, episode: number): string =>
  `${evidenceApiKey(api)}|${evidenceTitleKey(title)}|${episode}`;
// 整改 L5：证据表有界（只存内存但 hit 带集表，长会话不无限涨），
// 超上限按 probedAt 淘汰最旧
export const PROBE_EVIDENCE_MAX = 64;
export function recordProbeEvidence(
  table: ProbeEvidenceTable | undefined | null, ev: ProbeEvidence,
): ProbeEvidenceTable {
  const next: ProbeEvidenceTable = { ...(table || {}) };
  if (!ev || !ev.api || !ev.title) return next;
  next[evidenceKey(ev.api, ev.title, ev.episode)] = { ...ev };
  const keys = Object.keys(next);
  if (keys.length > PROBE_EVIDENCE_MAX) {
    keys
      .sort((a, b) => (next[a]?.probedAt || 0) - (next[b]?.probedAt || 0))
      .slice(0, keys.length - PROBE_EVIDENCE_MAX)
      .forEach((k) => { delete next[k]; });
  }
  return next;
}
// 整改 C1：证据 hit 按规范化片名+年份兼容直取（同 api 他片
// hit 不得复用播错片）；优先目标集 key，次同片任一集 hit。
export function findProbeEvidenceHit(
  table: ProbeEvidenceTable | undefined | null,
  opts: { api: string; title: string; year?: unknown; episode?: number },
): any | undefined {
  if (!table || typeof table !== "object" || !opts.api || !opts.title) return undefined;
  const prefix = `${evidenceApiKey(opts.api)}|${evidenceTitleKey(opts.title)}|`;
  const exact = opts.episode !== undefined
    ? table[evidenceKey(opts.api, opts.title, opts.episode)] : undefined;
  const candidates = [
    ...(exact ? [exact] : []),
    ...Object.entries(table)
      .filter(([k, ev]) => k.startsWith(prefix) && ev !== exact)
      .map(([, ev]) => ev),
  ];
  for (const ev of candidates) {
    if (!ev?.hit) continue;
    // hit 自身片名再核（证据 title 与 hit 不一致时不冒充本片）
    const hitTitle = String(ev.hit.title || ev.hit.vod_name || "");
    if (hitTitle && evidenceTitleKey(hitTitle) !== evidenceTitleKey(opts.title)) continue;
    if (!yearCompatible(opts.year, ev.hit.year ?? ev.hit.vod_year)) continue;
    return ev.hit;
  }
  return undefined;
}
export function lookupProbeEvidence(
  table: ProbeEvidenceTable | undefined | null,
  opts: {
    api: string; title: string; episode: number; playUrl: string; now: number;
    poolKey?: string; adultKey?: string;
    ledger?: Record<string, { playFails?: number; playFailAt?: number }>;
  },
): { action: "settle" | "fallback-only" | "hit-only" | "none"; reason: string; evidence?: ProbeEvidence } {
  if (!table || typeof table !== "object") return { action: "none", reason: "no-evidence" };
  // 同 api+title 任一集证据（集号不符时 hit-only）
  const prefix = `${evidenceApiKey(opts.api)}|${evidenceTitleKey(opts.title)}|`;
  const exact = table[evidenceKey(opts.api, opts.title, opts.episode)];
  const anyEp = exact || Object.entries(table)
    .find(([k]) => k.startsWith(prefix))?.[1];
  const ev = anyEp;
  if (!ev) return { action: "none", reason: "no-evidence" };
  const age = opts.now - ev.probedAt;
  if (!(age >= 0) || age > PROBE_EVIDENCE_REUSE_MS) {
    return { action: "none", reason: age < 0 ? "future" : "expired", evidence: ev };
  }
  if (opts.poolKey !== undefined && ev.poolKey !== undefined && ev.poolKey !== opts.poolKey) {
    return { action: "none", reason: "pool-changed", evidence: ev };
  }
  if (opts.adultKey !== undefined && ev.adultKey !== undefined && ev.adultKey !== opts.adultKey) {
    return { action: "none", reason: "adult-changed", evidence: ev };
  }
  // 熔断优先：api 或播放 host 任一播放熔断，证据不落定
  const ledger = opts.ledger || {};
  const circuitOpen = (entry?: { playFails?: number; playFailAt?: number }): boolean => {
    const fails = typeof entry?.playFails === "number" ? entry.playFails : 0;
    if (fails < 2) return false;
    const at = typeof entry?.playFailAt === "number" ? entry.playFailAt : 0;
    if (!at || opts.now - at > 24 * 3600 * 1000) return false;
    const cooldown = Math.min(30 * 60 * 1000, 2 * 60 * 1000 * Math.pow(2, fails - 2));
    return opts.now - at < cooldown;
  };
  let host = "";
  try { host = new URL(String(opts.playUrl || ev.playUrl || "")).hostname.toLowerCase(); } catch { host = ""; }
  // ledger 键为源 api 原样：规范化比对找 api 条目
  const apiEntry = Object.entries(ledger)
    .find(([k]) => evidenceApiKey(k) === evidenceApiKey(opts.api))?.[1];
  if (circuitOpen(apiEntry) || (host && circuitOpen(ledger[`host:${host}`]))) {
    return { action: "none", reason: "circuit", evidence: ev };
  }
  if (ev.episode !== opts.episode || ev.playUrl !== opts.playUrl) {
    return { action: "hit-only", reason: ev.episode !== opts.episode ? "episode-mismatch" : "address-changed", evidence: ev };
  }
  if (ev.verdict === "playable") return { action: "settle", reason: "probe-evidence", evidence: ev };
  return { action: "fallback-only", reason: ev.verdict, evidence: ev };
}
export function invalidateProbeEvidence(
  table: ProbeEvidenceTable | undefined | null,
  opts: { api?: string; title?: string },
): ProbeEvidenceTable {
  const next: ProbeEvidenceTable = { ...(table || {}) };
  const apiKey = opts.api ? evidenceApiKey(opts.api) : "";
  const titleKey = opts.title ? evidenceTitleKey(opts.title) : "";
  for (const [key, ev] of Object.entries(next)) {
    const apiMatch = !apiKey || evidenceApiKey(ev.api) === apiKey;
    const titleMatch = !titleKey || evidenceTitleKey(ev.title) === titleKey;
    if (apiMatch && titleMatch && (apiKey || titleKey)) delete next[key];
  }
  return next;
}
