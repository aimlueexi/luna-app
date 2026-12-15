// 访问保护失败计数/锁定共用落盘：主校验门与设置页同一份，离页/重启不可绕过。
// 合并口径：count 与 until 各取 max（两处并发写不互相清零）。
import AsyncStorage from "@react-native-async-storage/async-storage";

export type LockFailState = { count: number; until: number };
let cache: LockFailState = { count: 0, until: 0 };
let loaded = false;
let loadReadFailed = false;

// 读失败守卫（第三轮审查）：启动读失败时禁止回写覆盖已存锁定状态，
// 内存计数仍生效；坏 JSON（读成功）允许覆盖自愈
const persist = () => { if (!loadReadFailed) AsyncStorage.setItem("luna-lock-fail", JSON.stringify(cache)).catch(() => {}); };
export const getLockFail = (): LockFailState => ({ ...cache });
export const mergeLockFail = (o: any): LockFailState => {
  if (o && typeof o === "object") {
    cache = {
      count: Math.max(cache.count, typeof o.count === "number" && o.count > 0 ? Math.floor(o.count) : 0),
      until: Math.max(cache.until, typeof o.until === "number" && o.until > 0 ? o.until : 0),
    };
  }
  return getLockFail();
};
export async function loadLockFail(): Promise<LockFailState> {
  if (loaded) return getLockFail();
  let v: string | null = null;
  try {
    v = await AsyncStorage.getItem("luna-lock-fail");
  } catch {
    loadReadFailed = true;
  }
  if (v) {
    try { mergeLockFail(JSON.parse(v)); } catch { /* 坏数据忽略，允许覆盖自愈 */ }
  }
  loaded = true;
  return getLockFail();
}
// 记录一次失败：满 5 次锁 30 秒并清计数。返回新状态与是否刚锁定。
export function recordLockFail(): { state: LockFailState; justLocked: boolean } {
  const n = cache.count + 1;
  if (n >= 5) {
    cache = { count: 0, until: Date.now() + 30000 };
    persist();
    return { state: getLockFail(), justLocked: true };
  }
  cache = { count: n, until: cache.until };
  persist();
  return { state: getLockFail(), justLocked: false };
}
export function resetLockFail(): LockFailState {
  cache = { count: 0, until: 0 };
  persist();
  return getLockFail();
}
export const lockRemainingMs = (): number => Math.max(0, cache.until - Date.now());
