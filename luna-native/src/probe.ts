// 换源测速（详情与播放器共用）：对每个启用源按片名实测（响应时间 + 是否命中本片 + 集数），
// 命中后再探活到流层：实际请求第 1 集播放地址，确认 m3u8 播放列表可达（200 + #EXTM3U），
// 避免「接口测速最快但流已 404」的源被推荐/自动切过去。原生端 fetch 直连。

import { useCallback, useEffect, useRef, useState } from "react";
import { fetchJsonViaProxy, mapCmsVod, normalizeTitle, normalizeUrlKey, orderSourcesForData, parseCmsPlayUrl, sanitizeCmsList, stripSeasonSuffix, TIMEOUT_CMS, type VideoSource } from "./data";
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

// 流层探活（深探）：m3u8 需 200 且含 #EXTM3U，并继续验首个子资源可达
// （master 清单 → 子清单 → 首分片；媒体清单 → 首分片，Range 只取头几 KB）。
// 只验播放列表会漏掉「清单活、分片死」的源。直链文件（mp4 等）只看状态码。
export async function checkStreamAlive(url: string, timeoutMs = 6000, signal?: any): Promise<boolean> {
  if (!url || typeof fetch !== "function") return false;
  if (signal?.aborted) return false;
  const deadline = Date.now() + timeoutMs;
  // 每腿合并外部 signal + deadline：fetch 与 body 读取同受 abort 控制
  const leg = async (u: string, range: boolean, readBody: boolean): Promise<{ ok: boolean; text?: string }> => {
    const remain = deadline - Date.now();
    if (remain <= 0 || signal?.aborted) return { ok: false };
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), remain) : null;
    const onAbort = () => ctrl?.abort();
    signal?.addEventListener?.("abort", onAbort);
    try {
      const res = await fetch(u, {
        ...(ctrl ? { signal: ctrl.signal } : {}),
        ...(range ? { headers: { Range: "bytes=0-1023" } } : {}),
      } as any);
      if (!res || res.status < 200 || res.status >= 300) return { ok: false };
      if (!readBody) return { ok: true };
      // body 慢滴：与 abort race，deadline/外部取消真断不无限挂槽
      const abortP = new Promise<never>((_resolve, reject) => {
        const fail = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        if (ctrl?.signal.aborted) fail();
        else ctrl?.signal.addEventListener?.("abort", fail);
      });
      // M10 流层限长真断：有 reader 时逐块读，超 1MB 立即 cancel
      // 真断 body（不把超大 playlist 全读进内存再判）；无 reader
      // 回落 text() + 长度判（mock/旧运行时）
      const reader = res.body?.getReader?.();
      if (reader) {
        const decoder = typeof TextDecoder !== "undefined" ? new TextDecoder() : null;
        let text = "";
        let bytes = 0;
        for (;;) {
          const chunk: any = await Promise.race([reader.read(), abortP]);
          if (chunk?.done) break;
          const value = chunk?.value;
          // L新5 单块/累计超 1MB 真断：先 abort+cancel，不把超限块
          // 整块喂 decoder（旧写法先 decode 再判长，单块 1MB+ 已全
          // 进内存/decoder，cancel 也未 abort fetch）
          const chunkBytes = typeof value === "string" ? value.length : value?.byteLength ?? value?.length ?? 0;
          bytes += chunkBytes;
          if (chunkBytes > 1024 * 1024 || bytes > 1024 * 1024) {
            ctrl?.abort();
            try { await reader.cancel(); } catch { /* 已断 */ }
            return { ok: false };
          }
          text += typeof value === "string" ? value : decoder && value ? decoder.decode(value, { stream: true }) : "";
          if (text.length > 1024 * 1024) {
            ctrl?.abort();
            try { await reader.cancel(); } catch { /* 已断 */ }
            return { ok: false };
          }
        }
        // L新5 reader 读完 flush decoder：尾部多字节残片不丢
        if (decoder) text += decoder.decode();
        return { ok: true, text };
      }
      const text = await Promise.race([res.text(), abortP]);
      if (typeof text !== "string" || text.length > 1024 * 1024) { ctrl?.abort(); return { ok: false }; }
      return { ok: true, text };
    } catch {
      return { ok: false };
    } finally {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener?.("abort", onAbort);
    }
  };
  const firstChild = (playlistUrl: string, text: string): string => {
    const line = text.split(/\r?\n/).map((x) => x.trim()).find((x) => x && !x.startsWith("#"));
    if (!line) return "";
    try { return new URL(line, playlistUrl).toString(); } catch { return ""; }
  };
  try {
    if (!/\.m3u8($|\?)/i.test(url)) return (await leg(url, true, false)).ok;
    // M10 嵌套清单真探分片：master 可多层嵌套，逐层跟到媒体清单
    // 再探首分片；超 4 层/循环引用判 fail，不再深度耗尽假阳性
    let current = url;
    const visited = new Set<string>();
    for (let depth = 0; depth < 4; depth++) {
      if (visited.has(current)) return false;
      visited.add(current);
      const r = await leg(current, false, true);
      if (!r.ok || !r.text || !r.text.includes("#EXTM3U")) return false;
      const child = firstChild(current, r.text);
      if (!child) return depth > 0 && /#EXTINF/.test(r.text);
      if (/\.m3u8($|\?)/i.test(child)) { current = child; continue; }
      return (await leg(child, true, false)).ok;
    }
    return false;
  } catch {
    return false;
  }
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
              ? await checkStreamAlive(streamUrl, streamBudget, signal) : false;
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
