// 换源测速（详情与播放器共用）：对每个启用源按片名实测（响应时间 + 是否命中本片 + 集数）。
// 移植自 luna-prototype probeSourcesByTitle，原生端 fetch 直连。

import { useCallback, useRef, useState } from "react";
import { fetchJsonViaProxy, mapCmsVod, type VideoSource } from "./data";

export type ProbeResult = {
  status: "probing" | "ok" | "notfound" | "fail";
  ms?: number;
  episodes?: number;
  hit?: any;
};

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
          .then((d) => {
            const ms = Date.now() - t0;
            const list = Array.isArray(d?.list) ? d.list : [];
            const hit = list.find((v: any) => (v.vod_name || "").trim() === title.trim());
            if (!hit) {
              setProbes((p) => ({ ...p, [s.id]: { status: "notfound", ms } }));
              return;
            }
            const firstGroup = String(hit.vod_play_url || "").split("$$$")[0] || "";
            const episodes = firstGroup ? firstGroup.split("#").filter(Boolean).length : 0;
            setProbes((p) => ({ ...p, [s.id]: { status: "ok", ms, episodes, hit: mapCmsVod(hit, s.name, s.api, s.detailUrl || "") } }));
          })
          .catch(() => setProbes((p) => ({ ...p, [s.id]: { status: "fail", ms: Date.now() - t0 } })));
      });
    },
    [videoSources, adultFilter, hideAdultSource],
  );

  return { probes, probe };
}

// 错误层一键切最快源：探测结果里响应最快且非当前源的那个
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
