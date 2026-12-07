// 换源测速（详情与播放器共用）：对每个启用源按片名实测（响应时间 + 是否命中本片 + 集数），
// 命中后再探活到流层：实际请求第 1 集播放地址，确认 m3u8 播放列表可达（200 + #EXTM3U），
// 避免「接口测速最快但流已 404」的源被推荐/自动切过去。原生端 fetch 直连。

import { useCallback, useRef, useState } from "react";
import { fetchJsonViaProxy, mapCmsVod, type VideoSource } from "./data";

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

// 流层探活：m3u8 需 200 且正文含 #EXTM3U；直链文件（mp4 等）只看状态码，拿到响应头即断开不下载正文
export async function checkStreamAlive(url: string, timeoutMs = 5000): Promise<boolean> {
  if (!url || typeof fetch !== "function") return false;
  const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetch(url, ctrl ? { signal: ctrl.signal } : undefined);
    if (!res || res.status < 200 || res.status >= 300) return false;
    if (/\.m3u8($|\?)/i.test(url)) {
      const text = await res.text();
      return text.includes("#EXTM3U");
    }
    try {
      ctrl?.abort();
    } catch {
      /* 已拿到状态码，断开失败不影响判定 */
    }
    return true;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function useSourceProbes(videoSources: VideoSource[], adultFilter: boolean, hideAdultSource: boolean) {
  const [probes, setProbes] = useState<Record<string, ProbeResult>>({});
  const probesRef = useRef(probes);
  probesRef.current = probes;
  const probeTitleRef = useRef<string>("");

  const probe = useCallback(
    (title: string, force = false) => {
      if (!title || typeof fetch !== "function") return;
      if (probeTitleRef.current !== title) {
        probeTitleRef.current = title;
        setProbes({});
        force = true;
      }
      const pool = videoSources.filter((s) => s.enabled && !((adultFilter || hideAdultSource) && s.isAdult));
      const ordered = [...pool].sort((a, b) => (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0));
      ordered.forEach((s) => {
        if (!force && probesRef.current[s.id] && probesRef.current[s.id].status !== "probing") return;
        setProbes((p) => ({ ...p, [s.id]: { status: "probing" } }));
        const t0 = Date.now();
        fetchJsonViaProxy(`${s.api.replace(/\/+$/, "")}/?ac=videolist&wd=${encodeURIComponent(title)}`)
          .then(async (d) => {
            const list = Array.isArray(d?.list) ? d.list : [];
            const hit = list.find((v: any) => (v.vod_name || "").trim() === title.trim());
            if (!hit) {
              setProbes((p) => ({ ...p, [s.id]: { status: "notfound", ms: Date.now() - t0 } }));
              return;
            }
            const firstGroup = String(hit.vod_play_url || "").split("$$$")[0] || "";
            const episodes = firstGroup ? firstGroup.split("#").filter(Boolean).length : 0;
            const streamUrl = firstEpisodeUrl(hit.vod_play_url || "");
            const alive = streamUrl ? await checkStreamAlive(streamUrl) : false;
            setProbes((p) => ({
              ...p,
              [s.id]: {
                status: alive ? "ok" : "streamfail",
                ms: Date.now() - t0,
                episodes,
                hit: mapCmsVod(hit, s.name, s.api, s.detailUrl || ""),
              },
            }));
          })
          .catch(() => setProbes((p) => ({ ...p, [s.id]: { status: "fail", ms: Date.now() - t0 } })));
      });
    },
    [videoSources, adultFilter, hideAdultSource],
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
