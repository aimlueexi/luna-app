// 播放取址规划纯函数（五问题 P2）：预算/时序单点定义，App resolver
// 只做编排。D1：auto 当前源 600ms 对冲换源池；池预算 2026-12-23
// 主线①b 由 2 秒放宽到 8 秒（池内 search+detail 两段串行在手机代理
// 路径下物理进不了 2 秒，2 秒误杀全池；manual 单源同理一并 8 秒）；
// D2：retry 池先行、当前源延长到 8 秒。

export const RESOLVE_HEDGE_MS = 600;
export const RESOLVE_POOL_BUDGET_MS = 8000;
export const RESOLVE_RETRY_BUDGET_MS = 8000;
export const RESOLVE_KNOWN_SLOW_MS = 2000;

export type ResolveMode = "auto" | "retry" | "switch-fastest" | "manual-source" | "auto-switch";
export type ResolveOrigin = "browse" | "player" | "player-failed";
export type ResolveFailReason = "no-url" | "timeout" | "no-candidate" | "all-failed";

export type ResolvePlan = {
  // 当前源详情是否参与（switch-fastest/manual 已知条目除外）
  useCurrent: boolean;
  // 换源池启动延迟：0=立即，600=当前源先行对冲，Infinity=不启池
  poolDelayMs: number;
  // 池启动后预算（池不启动时为当前源预算）
  poolBudgetMs: number;
  // 当前源详情总预算
  currentBudgetMs: number;
  // 池无赢家时是否等当前源延长预算（retry 活路）
  extendCurrent: boolean;
};

export function planResolve(opts: {
  mode: ResolveMode;
  hasCurrent: boolean;
  currentKnownSlow: boolean;
  poolSize: number;
}): ResolvePlan {
  const { mode, hasCurrent, currentKnownSlow, poolSize } = opts;
  if (mode === "switch-fastest" || mode === "auto-switch") {
    return { useCurrent: false, poolDelayMs: 0, poolBudgetMs: RESOLVE_POOL_BUDGET_MS, currentBudgetMs: 0, extendCurrent: false };
  }
  if (mode === "manual-source") {
    return { useCurrent: hasCurrent, poolDelayMs: Infinity, poolBudgetMs: 0, currentBudgetMs: RESOLVE_POOL_BUDGET_MS, extendCurrent: false };
  }
  if (mode === "retry") {
    // 池先行（t0 立即）+ 当前源延长 8 秒；无池时当前源独跑延长预算
    return {
      useCurrent: hasCurrent,
      poolDelayMs: poolSize > 0 ? 0 : Infinity,
      poolBudgetMs: RESOLVE_POOL_BUDGET_MS,
      currentBudgetMs: RESOLVE_RETRY_BUDGET_MS,
      extendCurrent: hasCurrent,
    };
  }
  // auto：已知慢/无当前源时池立即启动；否则当前源先行 600ms 对冲。
  // 无池时当前源给满详情预算（唯一源慢仍能播，落失败前不误杀）
  if (!hasCurrent) {
    return { useCurrent: false, poolDelayMs: 0, poolBudgetMs: RESOLVE_POOL_BUDGET_MS, currentBudgetMs: 0, extendCurrent: false };
  }
  if (poolSize === 0) {
    return { useCurrent: true, poolDelayMs: Infinity, poolBudgetMs: 0, currentBudgetMs: RESOLVE_RETRY_BUDGET_MS, extendCurrent: false };
  }
  return {
    useCurrent: true,
    poolDelayMs: currentKnownSlow ? 0 : RESOLVE_HEDGE_MS,
    poolBudgetMs: RESOLVE_POOL_BUDGET_MS,
    currentBudgetMs: RESOLVE_RETRY_BUDGET_MS,
    extendCurrent: false,
  };
}

// 年份兼容：双方都已知且不同才排除（任一未知放行），防切到同名异年
export function yearCompatible(itemYear: any, vodYear: any): boolean {
  const a = String(itemYear ?? "").trim();
  const b = String(vodYear ?? "").trim();
  if (!a || !b || a === "0" || b === "0") return true;
  return a === b;
}
