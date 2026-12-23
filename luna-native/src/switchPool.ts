// 切换最快源大池规划（包A L2）：候选先按健康序（调用方已排序）截断。
// hedge 语义（2026-12-23 审查 H1）：hedge 窗口（600–1000ms）内不
// abort 首波、也不扇出下一波，给首波迟到赢家机会；窗口后由
// SWITCH_NEXT_WAVE_MS 节拍启动下一波（不 abort 首波，下一波走槽位
// 旁路真正发出请求，池启动后 3s 内必达），池预算 8 秒不变。
// Low1（2026-12-23）：waves/hedgeMs/lastWaveStart 计算后无人消费
// （下一波由 SWITCH_NEXT_WAVE_MS 固定节拍驱动），已删，只回 candidates。
import type { VideoSource } from "./data";

export const SWITCH_POOL_MAX = 16;
export const SWITCH_WORKERS = 8;
// 下一波启动节拍：hedge 窗口后给首波留迟到赢家宽限，2s 启动、
// 池启动后 3s 内发出请求（首波搜索实测中位 1–2s 量级）
export const SWITCH_NEXT_WAVE_MS = 2000;

export type SwitchPoolPlan = {
  candidates: VideoSource[];
};

export function planSwitchPool(ordered: VideoSource[]): SwitchPoolPlan {
  return { candidates: ordered.slice(0, SWITCH_POOL_MAX) };
}
