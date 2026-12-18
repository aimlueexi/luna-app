// 横屏方向控制器（包B）：方向状态单一事实源。
// 不变量：
// - landscape(UI 沉浸态) 只随 confirmed(物理已确认) 翻转，pending 期间不先闪（L01）；
// - desired 记最后意图，连点只合并、不逐点排队，在途 lock ≤1（L02）；
// - 最终失败回滚到 confirmed 而非取反——进横失败后补发退横再失败时
//   物理从未横屏，UI 必须回竖屏（新增双失败交错条）；
// - 退横最终失败且 confirmed=横屏时 escape 置位，二次返回关闭逃生（L03）；
// - 物理方向事件对账（L05）；owner 代次让旧播放器迟到卸载锁竖失效（L07）；
// - 系统补锁（启动/前台/卸载）失败自动重试一次（L06）。
import * as ScreenOrientation from "expo-screen-orientation";
import { logFeedback } from "./feedbackLog";

export type OrientationSnapshot = {
  landscape: boolean;
  desired: boolean;
  pending: boolean;
  escape: boolean;
  failureSeq: number;
  failureTarget: boolean | null;
};
export type OrientationHooks = {
  onFailure?: (target: boolean, error: unknown) => void;
  onSuccess?: (target: boolean) => void;
  onRequest?: (target: boolean, source: string) => void;
};
export type OrientationController = ReturnType<typeof createOrientationController>;

// expo Orientation 枚举：UNKNOWN=0 PORTRAIT_UP=1 PORTRAIT_DOWN=2
// LANDSCAPE_LEFT=3 LANDSCAPE_RIGHT=4；未知/倒置竖屏不做对账（回 null）
export function isLandscapeOrientation(value: unknown): boolean | null {
  if (value === 3 || value === 4) return true;
  if (value === 1) return false;
  return null;
}

export function createOrientationController(
  lock: (landscape: boolean) => Promise<void>,
  hooks: OrientationHooks = {},
  opts: { timeoutMs?: number } = {},
) {
  const timeoutMs = opts.timeoutMs ?? 3000;
  let confirmed = false;
  let desired = false;
  let inflight: boolean | null = null;
  let escape = false;
  let failureSeq = 0;
  let failureTarget: boolean | null = null;
  let retryArmed = false;
  let ownerSeq = 0;
  let currentOwner = 0;
  let pumpSeq = 0;
  const listeners = new Set<(s: OrientationSnapshot) => void>();
  const snapshot = (): OrientationSnapshot => ({
    landscape: confirmed,
    desired,
    pending: inflight !== null || desired !== confirmed,
    escape,
    failureSeq,
    failureTarget,
  });
  const notify = () => {
    const s = snapshot();
    listeners.forEach((fn) => { try { fn(s); } catch { /* 订阅者异常不拖控制器 */ } });
  };
  const pump = () => {
    if (inflight !== null) return;
    const target = desired;
    inflight = target;
    pumpSeq += 1;
    const seq = pumpSeq;
    notify();
    let settled = false;
    const settle = (ok: boolean, e?: unknown) => {
      if (settled || seq !== pumpSeq) return; // 超时后迟到 settle 失效
      settled = true;
      inflight = null;
      if (ok) {
        confirmed = target;
        escape = false;
        retryArmed = false;
        hooks.onSuccess?.(target);
        notify();
        if (desired !== target) pump();
        return;
      }
      if (desired !== target) {
        notify();
        pump();
        return;
      }
      if (retryArmed) {
        retryArmed = false;
        pump();
        return;
      }
      desired = confirmed;
      escape = confirmed && !target;
      failureSeq += 1;
      failureTarget = target;
      hooks.onFailure?.(target, e);
      notify();
    };
    // lock 永不 settle 不得挂死控制器（pending 遮罩/连点全失效）：超时按失败
    const timer = setTimeout(() => settle(false, new Error("orientation lock timeout")), timeoutMs);
    let result: Promise<void>;
    try {
      result = Promise.resolve(lock(target));
    } catch (e) {
      result = Promise.reject(e);
    }
    result.then(
      () => { clearTimeout(timer); settle(true); },
      (e) => { clearTimeout(timer); settle(false, e); },
    );
  };
  return {
    getSnapshot: snapshot,
    subscribe(fn: (s: OrientationSnapshot) => void) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    request(next: boolean, opts: { retryOnce?: boolean; source?: string } = {}) {
      desired = next;
      escape = false;
      retryArmed = !!opts.retryOnce;
      hooks.onRequest?.(next, opts.source || "user");
      pump();
      notify();
    },
    toggle(source = "user") {
      this.request(!desired, { source });
    },
    // 前台恢复/启动补锁：按当前意图重申，失败重试一次（L06）
    reassert(source = "foreground") {
      this.request(desired, { retryOnce: true, source });
    },
    // 物理方向事件对账（L05）：在途时只更新 confirmed（UI 可提前翻转）；
    // 空闲时外部旋转（折叠屏/外接屏/系统）同步意图与 UI
    reconcile(physicalLandscape: boolean) {
      if (inflight !== null) {
        if (confirmed !== physicalLandscape) {
          confirmed = physicalLandscape;
          notify();
        }
        return;
      }
      confirmed = physicalLandscape;
      desired = physicalLandscape;
      escape = false;
      notify();
    },
    claimOwner(): number {
      ownerSeq += 1;
      currentOwner = ownerSeq;
      return currentOwner;
    },
    releaseOwner(owner: number) {
      if (owner !== currentOwner) return; // 旧 owner 迟到卸载不盖新横屏（L07）
      currentOwner = 0;
      if (!confirmed && !desired && inflight !== true) return; // 从未横屏不发多余锁竖
      this.request(false, { retryOnce: true, source: "unmount" });
    },
    __resetForTest() {
      pumpSeq += 1; // 在途 settle 失效，不污染下一用例
      confirmed = false; desired = false; inflight = null; escape = false;
      failureSeq = 0; failureTarget = null; retryArmed = false;
      currentOwner = 0;
      notify();
    },
  };
}

// 全局单例：App（启动/前台补锁）与 Player（toggle/卸载）共用同一事实源。
// LANDSCAPE 双向传感器锁（左右随握持，安全区 insets 随之适配，L05 对账兜底）。
export const orientationController = createOrientationController(
  (landscape) =>
    ScreenOrientation.lockAsync(
      landscape
        ? ScreenOrientation.OrientationLock.LANDSCAPE
        : ScreenOrientation.OrientationLock.PORTRAIT_UP,
    ),
  {
    onRequest: (target, source) =>
      logFeedback(`操作 播放器 方向锁请求: ${target ? "横屏 LANDSCAPE" : "竖屏 PORTRAIT_UP"} 来源=${source}`),
    onSuccess: (target) =>
      logFeedback(`操作 播放器 方向锁成功: ${target ? "横屏 LANDSCAPE" : "竖屏 PORTRAIT_UP"}`),
    onFailure: (target, e: any) =>
      logFeedback(`异常 播放器 方向锁切换失败: ${target ? "横屏 LANDSCAPE" : "竖屏 PORTRAIT_UP"} ${e?.message || e || ""}`),
  },
);

export const __resetOrientationControllerForTest = () => orientationController.__resetForTest();
