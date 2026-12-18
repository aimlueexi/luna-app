// 切换最快源大池规划（包A L2）：候选先按健康序（调用方已排序）截断，
// 再对冲轮转。hedge 下限 600ms（搜索+补详情两步，200ms 系统性误杀），
// 按候选实测 lastMs 中位分档，上限 1000ms 保末波在 2 秒预算内有机会。
import type { VideoSource } from "./data";

export const SWITCH_POOL_MAX = 16;
export const SWITCH_WORKERS = 8;
export const HEDGE_MIN_MS = 600;
export const HEDGE_MAX_MS = 1000;

export type SwitchPoolPlan = {
  candidates: VideoSource[];
  waves: number;
  hedgeMs: number;
  lastWaveStart: number;
};

export function planSwitchPool(
  ordered: VideoSource[],
  lastMsOf: (src: VideoSource) => number | undefined,
): SwitchPoolPlan {
  const candidates = ordered.slice(0, SWITCH_POOL_MAX);
  const waves = Math.ceil(candidates.length / SWITCH_WORKERS);
  let hedgeMs = 0;
  if (waves > 1) {
    const measured = candidates
      .map((s) => lastMsOf(s))
      .filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0)
      .sort((a, b) => a - b);
    const median = measured.length ? measured[Math.floor(measured.length / 2)] : 800;
    hedgeMs = Math.max(HEDGE_MIN_MS, Math.min(HEDGE_MAX_MS, Math.round(median)));
  }
  const lastWaveStart = candidates.length
    ? Math.floor((candidates.length - 1) / SWITCH_WORKERS) * SWITCH_WORKERS
    : 0;
  return { candidates, waves, hedgeMs, lastWaveStart };
}
