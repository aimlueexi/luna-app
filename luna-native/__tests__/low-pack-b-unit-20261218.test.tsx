// QA 先行（包B 横屏方向控制器）：控制器状态机/手势校准/横屏布局纯函数/i18n。
// 覆盖 L01/L04-L07/L13-L17 + 新增「泵双失败交错 UI 与物理不一致」+ L19。
import { waitFor } from "@testing-library/react-native";
import { describe, expect, it, jest } from "@jest/globals";
import { createOrientationController, isLandscapeOrientation } from "../src/orientation";
import { scrubDeltaSeconds, verticalGestureDelta } from "../src/playerGesture";
import { sheetLayout, toastLayout } from "../src/landscapeLayout";
import { I18N } from "../src/i18n";

const deferred = () => {
  let resolve!: () => void; let reject!: (e: any) => void;
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };

describe("包B 方向控制器状态机", () => {
  it("新增双失败交错：进横失败+补发退横再失败，UI 回 confirmed 竖屏不假横屏", async () => {
    const calls: boolean[] = []; const gates: any[] = [];
    const failures: boolean[] = [];
    const c = createOrientationController((l) => { calls.push(l); const d = deferred(); gates.push(d); return d.promise; },
      { onFailure: (t) => failures.push(t) });
    c.request(true);
    expect(c.getSnapshot()).toMatchObject({ landscape: false, desired: true, pending: true });
    c.request(false); // 连点改意图
    gates[0].reject(new Error("enter fail")); await flush();
    expect(calls).toEqual([true, false]); // 补发最后意图
    gates[1].reject(new Error("exit fail")); await flush();
    // 物理从未横屏：UI 必须竖屏、desired 竖屏、无逃生标记
    expect(c.getSnapshot()).toMatchObject({ landscape: false, desired: false, pending: false, escape: false });
    expect(failures).toEqual([false]);
  });

  it("L01 成功才翻沉浸态；失败不翻（无双闪）", async () => {
    const gates: any[] = [];
    const c = createOrientationController(() => { const d = deferred(); gates.push(d); return d.promise; });
    c.request(true);
    expect(c.getSnapshot().landscape).toBe(false);
    gates[0].resolve(); await flush();
    expect(c.getSnapshot()).toMatchObject({ landscape: true, pending: false });
    c.request(false);
    expect(c.getSnapshot().landscape).toBe(true); // 退横落定前仍横屏布局
    gates[1].reject(new Error("x")); await flush();
    expect(c.getSnapshot()).toMatchObject({ landscape: true, desired: true, escape: true }); // L03 保留
  });

  it("L02 连点合并最后意图，单飞在途≤1", async () => {
    const calls: boolean[] = []; const gates: any[] = [];
    const c = createOrientationController((l) => { calls.push(l); const d = deferred(); gates.push(d); return d.promise; });
    c.toggle(); c.toggle(); c.toggle(); c.toggle(); // 最后意图竖屏
    expect(calls).toEqual([true]);
    gates[0].resolve(); await flush();
    expect(calls).toEqual([true, false]);
    gates[1].resolve(); await flush();
    expect(c.getSnapshot()).toMatchObject({ landscape: false, pending: false });
  });

  it("L05 物理方向事件对账：外部旋转同步 UI；未知方向不乱翻", async () => {
    const c = createOrientationController(async () => {});
    c.reconcile(true);
    expect(c.getSnapshot()).toMatchObject({ landscape: true, desired: true });
    c.reconcile(false);
    expect(c.getSnapshot()).toMatchObject({ landscape: false, desired: false });
    expect(isLandscapeOrientation(3)).toBe(true);  // LANDSCAPE_LEFT
    expect(isLandscapeOrientation(4)).toBe(true);  // LANDSCAPE_RIGHT
    expect(isLandscapeOrientation(1)).toBe(false); // PORTRAIT_UP
    expect(isLandscapeOrientation(0)).toBeNull();  // UNKNOWN
    expect(isLandscapeOrientation(2)).toBeNull();  // PORTRAIT_DOWN 不当横屏
  });

  it("L06/L07 系统补锁失败自动重试一次；旧 owner 卸载不盖新 owner 横屏", async () => {
    const calls: boolean[] = []; let failFirst = true;
    const c = createOrientationController(async (l) => {
      calls.push(l);
      if (failFirst) { failFirst = false; throw new Error("boot"); }
    });
    c.request(false, { retryOnce: true });
    await flush(); await flush();
    expect(calls).toEqual([false, false]);
    expect(c.getSnapshot().pending).toBe(false);
    // owner 代次：旧播放器卸载迟到，新播放器已 claim 并进横屏
    const oldOwner = c.claimOwner();
    const newOwner = c.claimOwner();
    c.request(true); await flush();
    expect(c.getSnapshot().landscape).toBe(true);
    calls.length = 0;
    c.releaseOwner(oldOwner);
    await flush();
    expect(calls).toEqual([]); // 迟到锁竖被失效
    expect(c.getSnapshot().landscape).toBe(true);
    c.releaseOwner(newOwner); await flush();
    expect(calls).toEqual([false]); // 当前 owner 卸载才锁竖
  });

  it("L07 从未横屏卸载不发多余锁竖", async () => {
    const calls: boolean[] = [];
    const c = createOrientationController(async (l) => { calls.push(l); });
    const owner = c.claimOwner();
    c.releaseOwner(owner); await flush();
    expect(calls).toEqual([]);
  });

  it("L06 前台 reassert 按当前意图补锁（横屏补横、竖屏补竖）", async () => {
    const calls: boolean[] = [];
    const c = createOrientationController(async (l) => { calls.push(l); });
    c.reassert(); await flush();
    c.request(true); await flush();
    c.reassert(); await flush();
    expect(calls).toEqual([false, true, true]);
  });
});

describe("包B 审查整改 lock 挂死超时", () => {
  it("lock 永不 settle：超时按失败回 confirmed，后续请求可再发，迟到 resolve 不翻转", async () => {
    const gates: any[] = []; const failures: boolean[] = [];
    const c = createOrientationController(() => { const d = deferred(); gates.push(d); return d.promise; },
      { onFailure: (t) => failures.push(t) }, { timeoutMs: 20 });
    c.request(true);
    // 条件等待：lock 超时（20ms）失败回调到达终态，不固定 sleep
    await waitFor(() => expect(failures).toEqual([true]), { timeout: 3000 });
    expect(c.getSnapshot()).toMatchObject({ landscape: false, desired: false, pending: false });
    gates[0].resolve(); await flush();
    expect(c.getSnapshot().landscape).toBe(false); // 迟到成功失效
    c.request(true);
    expect(gates).toHaveLength(2);
    gates[1].resolve(); await flush();
    expect(c.getSnapshot().landscape).toBe(true);
  });
});

describe("包B L14 手势校准", () => {
  it("横滑整宽封顶±120秒，长片不一滑跨大半部", () => {
    expect(scrubDeltaSeconds(800, 800, 7200)).toBe(120);
    expect(scrubDeltaSeconds(-400, 800, 7200)).toBe(-60);
    expect(scrubDeltaSeconds(400, 400, 60)).toBe(60); // 短片整宽=全长
    expect(scrubDeltaSeconds(100, 0, 7200)).toBe(0); // 异常宽度安全
  });
  it("竖滑按视频区高度校准，横屏短高也能调满", () => {
    expect(verticalGestureDelta(160, 200)).toBeGreaterThanOrEqual(1);
    expect(verticalGestureDelta(300, 800)).toBe(1);
    expect(verticalGestureDelta(-150, 800)).toBe(-0.5);
    expect(verticalGestureDelta(100, 0)).toBeCloseTo(100 / 300);
  });
});

describe("包B L15/L16 横屏布局", () => {
  it("抽屉横屏 maxHeight 92% + maxWidth 居中，竖屏不变", () => {
    expect(sheetLayout(800, 360)).toMatchObject({ landscape: true, maxHeight: "92%", maxWidth: 640 });
    expect(sheetLayout(390, 844)).toMatchObject({ landscape: false, maxHeight: "75%" });
    expect(sheetLayout(390, 844).maxWidth).toBeUndefined();
  });
  it("Toast 横屏顶部居中避安全区，竖屏底部不变", () => {
    const ins = { top: 0, left: 44, right: 34, bottom: 21 };
    const land = toastLayout(800, 360, ins);
    expect(land.top).toBe(54); // S15 toast 锚点入几何：insets.top(0)+顶栏46+间距8，避横屏顶栏
    expect(land.bottom).toBeUndefined();
    expect(land.left).toBeGreaterThanOrEqual(44 + 24);
    expect(land.right).toBeGreaterThanOrEqual(34 + 24);
    const port = toastLayout(390, 844, { top: 47, left: 0, right: 0, bottom: 34 });
    expect(port.bottom).toBe(34 + 76);
    expect(port.top).toBeUndefined();
  });
});

describe("包B i18n 新键三语", () => {
  it.each(["exitFullscreen", "landscapeEnterFailed", "landscapeExitFailed", "aspectFit", "aspectFill"])(
    "%s 三语齐全互异", (key) => {
      const vals = ["zh-CN", "zh-TW", "en"].map((l) => (I18N as any)[l][key]);
      vals.forEach((v) => { expect(typeof v).toBe("string"); expect(v.trim().length).toBeGreaterThan(0); expect(v).not.toBe(key); });
      expect(new Set(vals).size).toBe(3);
    });
  it("进/退失败文案不同且不误报环境不支持", () => {
    expect((I18N as any)["zh-CN"].landscapeEnterFailed).not.toBe((I18N as any)["zh-CN"].landscapeExitFailed);
    expect((I18N as any)["zh-CN"].landscapeEnterFailed).not.toMatch(/不支持/);
  });
});
