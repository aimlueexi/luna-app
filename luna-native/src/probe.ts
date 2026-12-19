// 换源测速（详情与播放器共用）：对每个启用源按片名实测（响应时间 + 是否命中本片 + 集数），
// 命中后再探活到流层：实际请求第 1 集播放地址，确认 m3u8 播放列表可达（200 + #EXTM3U），
// 避免「接口测速最快但流已 404」的源被推荐/自动切过去。原生端 fetch 直连。

import { useCallback, useRef, useState } from "react";
import { fetchJsonViaProxy, mapCmsVod, orderSourcesForData, sanitizeCmsList, TIMEOUT_CMS, type VideoSource } from "./data";

export type ProbeResult = {
  status: "probing" | "ok" | "notfound" | "fail" | "streamfail";
  ms?: number;
  episodes?: number;
  hit?: any;
};

// 从 vod_play_url 提取第一组第 1 集的播放地址
export function firstEpisodeUrl(playUrl: string): string {
  const firstGroup = String(playUrl || "").split("$$$")[0] || "";
  const firstEp = firstGroup.split("#").filter(Boolean)[0] || "";
  const dollar = firstEp.indexOf("$");
  return dollar >= 0 ? firstEp.slice(dollar + 1).trim() : firstEp.trim();
}

// 流层探活（深探）：m3u8 需 200 且含 #EXTM3U，并继续验首个子资源可达
// （master 清单 → 子清单 → 首分片；媒体清单 → 首分片，Range 只取头几 KB）。
// 只验播放列表会漏掉「清单活、分片死」的源。直链文件（mp4 等）只看状态码。
export async function checkStreamAlive(url: string, timeoutMs = 6000): Promise<boolean> {
  if (!url || typeof fetch !== "function") return false;
  const deadline = Date.now() + timeoutMs;
  const fetchHead = async (u: string, range = false): Promise<any | null> => {
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const remain = deadline - Date.now();
    if (remain <= 0) return null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), remain) : null;
    try {
      const res = await fetch(u, {
        ...(ctrl ? { signal: ctrl.signal } : {}),
        ...(range ? { headers: { Range: "bytes=0-1023" } } : {}),
      } as any);
      return res && res.status >= 200 && res.status < 300 ? res : null;
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  const firstChild = (playlistUrl: string, text: string): string => {
    const line = text
      .split(/\r?\n/)
      .map((x) => x.trim())
      .find((x) => x && !x.startsWith("#"));
    if (!line) return "";
    try {
      return new URL(line, playlistUrl).toString();
    } catch {
      return "";
    }
  };
  try {
    if (!/\.m3u8($|\?)/i.test(url)) {
      return (await fetchHead(url, true)) !== null;
    }
    let current = url;
    for (let depth = 0; depth < 2; depth++) {
      const res = await fetchHead(current);
      if (!res) return false;
      const text = await res.text();
      if (!text.includes("#EXTM3U")) return false;
      const child = firstChild(current, text);
      if (!child) return depth > 0;
      if (/\.m3u8($|\?)/i.test(child)) {
        current = child;
        continue;
      }
      // 首分片可达才算流活
      return (await fetchHead(child, true)) !== null;
    }
    return true;
  } catch {
    return false;
  }
}

export function useSourceProbes(videoSources: VideoSource[], adultFilter: boolean, hideAdultSource: boolean) {
  const [probes, setProbes] = useState<Record<string, ProbeResult>>({});
  const probesRef = useRef(probes);
  probesRef.current = probes;
  const probeTitleRef = useRef<string>("");
  // title 代次：换片后旧片的在途探测结果一律丢弃，不覆盖新片的 probes
  const probeGenRef = useRef(0);
  // 并发池（上限 4，跨多次 probe 调用共享）：源多时不一窝蜂打满连接
  const activeRef = useRef(0);
  const waitersRef = useRef<Array<() => void>>([]);
  const acquire = useCallback((): Promise<void> => {
    if (activeRef.current < 4) {
      activeRef.current += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => waitersRef.current.push(resolve));
  }, []);
  const release = useCallback(() => {
    const next = waitersRef.current.shift();
    if (next) next();
    else activeRef.current = Math.max(0, activeRef.current - 1);
  }, []);

  const probe = useCallback(
    (title: string, force = false) => {
      if (!title || typeof fetch !== "function") return;
      if (probeTitleRef.current !== title) {
        probeTitleRef.current = title;
        probeGenRef.current += 1;
        setProbes({});
        force = true;
      }
      const gen = probeGenRef.current;
      const isCurrent = () => probeGenRef.current === gen && probeTitleRef.current === title;
      const setProbe = (id: string, result: ProbeResult) => {
        if (!isCurrent()) return;
        setProbes((p) => ({ ...p, [id]: result }));
      };
      const pool = videoSources.filter((s) => s.enabled && !((adultFilter || hideAdultSource) && s.isAdult));
      // L-F：同 orderSourcesForData 口径（canBeDefaultSource），http/测试/
      // 成人/停用默认不裸 isDefault 优先抢首波并发槽
      const ordered = orderSourcesForData(pool);
      ordered.forEach((s) => {
        // 已有结果（含 probing 中）不重复探：报错时 probe() 再调用若重探，
        // 会把已落定的 ok 覆盖回 probing 并以新 ms 重排，最快源判定被竞速翻转
        if (!force && probesRef.current[s.id]) return;
        setProbe(s.id, { status: "probing" });
        void (async () => {
          await acquire();
          const t0 = Date.now();
          try {
            if (!isCurrent()) return;
            const d = await fetchJsonViaProxy(
              `${s.api.replace(/\/+$/, "")}/?ac=videolist&wd=${encodeURIComponent(title)}`,
              "",
              "",
              TIMEOUT_CMS,
              undefined,
              "background",
            );
            const list = sanitizeCmsList(d?.list);
            const hit = list.find((v: any) => (v.vod_name || "").trim() === title.trim());
            if (!hit) {
              setProbe(s.id, { status: "notfound", ms: Date.now() - t0 });
              return;
            }
            const firstGroup = String(hit.vod_play_url || "").split("$$$")[0] || "";
            const episodes = firstGroup ? firstGroup.split("#").filter(Boolean).length : 0;
            const streamUrl = firstEpisodeUrl(hit.vod_play_url || "");
            const alive = streamUrl ? await checkStreamAlive(streamUrl, TIMEOUT_CMS) : false;
            setProbe(s.id, {
              status: alive ? "ok" : "streamfail",
              ms: Date.now() - t0,
              episodes,
              hit: mapCmsVod(hit, s.name, s.api, s.detailUrl || ""),
            });
          } catch {
            setProbe(s.id, { status: "fail", ms: Date.now() - t0 });
          } finally {
            release();
          }
        })();
      });
    },
    [videoSources, adultFilter, hideAdultSource, acquire, release],
  );

  return { probes, probe };
}

// 错误层一键切最快源：探测结果里流层探活通过（ok）且响应最快、非当前源的那个
export function fastestOtherSource(
  probes: Record<string, ProbeResult>,
  videoSources: VideoSource[],
  currentApi: string | undefined,
): { src: VideoSource; pr: ProbeResult } | null {
  let best: { src: VideoSource; pr: ProbeResult } | null = null;
  Object.entries(probes).forEach(([id, pr]) => {
    if (!pr || pr.status !== "ok") return;
    const src = videoSources.find((s) => s.id === id);
    if (!src || src.api === currentApi) return;
    if (!best || (pr.ms || 0) < (best.pr.ms || 0)) best = { src, pr };
  });
  return best;
}
