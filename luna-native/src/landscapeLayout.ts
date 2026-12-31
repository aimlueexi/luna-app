// 横屏布局纯函数（包B L15/L16）：抽屉/Toast 按窗口方向适配，纯函数可测。
import { darkTokens } from "./theme";

export type Insets = { top: number; left: number; right: number; bottom: number };

// L15 抽屉：横屏短高提高 maxHeight 至 92%，宽屏 maxWidth 640 居中不拉满；
// 竖屏保持 75% 全宽（既有基线不变）。
export function sheetLayout(width: number, height: number) {
  const landscape = width > height;
  return {
    landscape,
    maxHeight: (landscape ? "92%" : "75%") as "92%" | "75%",
    maxWidth: landscape ? 640 : undefined,
  };
}

// L16 Toast：横屏改顶部居中（不压控制栏/字幕），左右垫刘海/挖孔 inset；
// S15 顶锚避开横屏播放器顶栏（高 46）再留 8 间距，不压顶栏按钮区；
// 竖屏保持底部 insets.bottom+76（既有基线不变）。
export function toastLayout(width: number, height: number, insets: Insets) {
  if (width > height) {
    return {
      top: insets.top + 46 + 8,
      bottom: undefined as number | undefined,
      left: 24 + insets.left,
      right: 24 + insets.right,
    };
  }
  return {
    top: undefined as number | undefined,
    bottom: insets.bottom + 76,
    left: 24 + insets.left,
    right: 24 + insets.right,
  };
}

// ---- 残留整批：几何单一事实源（B10/UI10b）----
export type BottomBarMetrics = {
  progressH: number; controlsH: number; bottomPad: number; totalH: number;
  progressTouchH: number; progressHitSlop: number; progressHitPadTop: number; layoutH: number;
};
export function bottomBarMetrics(input: { landscape: boolean; isLive: boolean; insets: Insets }): BottomBarMetrics {
  // progressH 点播 20 横竖一致
  // （直播 0）；controlsH 36 为视觉/布局高，触摸高靠 Player 逐钮
  // hitSlop 上下各 4 补回 44；bottomPad 竖 4（底栏在视频区底边、
  // 下方是内容区，insets.bottom 无避让对象）、横 4+ib（贴屏幕底
  // 保留 Home 条避让）。totalH 竖点播 60/竖直播 40/横 60+ib/40+ib。
  // 进度视觉 20 不变、触摸扩 44——
  // track hitSlop 上下各 12，须靠底栏顶部 12 透明垫层+progressRow
  // 高 44 负 margin 使扩张区落在行界内（RN hitSlop 不越父界）；
  // layoutH=totalH+垫层为容器布局高，totalH 仍为视觉栏高（字幕
  // 锚/onLayout 扣垫层口径）。直播无进度行：touch/pad 0。
  const progressH = input.isLive ? 0 : 20;
  const controlsH = 36;
  const bottomPad = 4 + (input.landscape ? Math.max(0, input.insets?.bottom || 0) : 0);
  const totalH = progressH + controlsH + bottomPad;
  const progressTouchH = input.isLive ? 0 : 44;
  const progressHitSlop = 12;
  const progressHitPadTop = input.isLive ? 0 : 12;
  return {
    progressH, controlsH, bottomPad, totalH,
    progressTouchH, progressHitSlop, progressHitPadTop,
    layoutH: totalH + progressHitPadTop,
  };
}
export type PlayerGeometryInput = {
  w: number; h: number; landscape: boolean; insets: Insets;
  isLive?: boolean; bottomBarHeight?: number; topbarH?: number;
  controlsVisible?: boolean;
  fontScale?: number; subtitleTrackEnabled?: boolean;
};
export function playerGeometry(input: PlayerGeometryInput) {
  const insets = input.insets || { top: 0, left: 0, right: 0, bottom: 0 };
  const clamp = (lo: number, v: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const topbarH = input.topbarH ?? (input.landscape ? 46 : 6 + (insets.top || 0) + 44);
  const centerGap = input.landscape
    ? clamp(24, Math.floor((input.w - 24 - 188 - 96) / 2), 72)
    : clamp(12, Math.floor((input.w - 24 - 188 - 96) / 2), 40);
  const rowRight = input.w / 2 + (188 + centerGap * 2) / 2;
  const lockRight = 8 + insets.right;
  const lockLeft = input.w - lockRight - 40;
  const lockPlacement = {
    size: 40,
    right: lockRight,
    top: (lockLeft < rowRight + 8 ? topbarH + 8 : "36%") as number | string,
  };
  const controlsVisible = input.controlsVisible !== false;
  const metrics = bottomBarMetrics({ landscape: input.landscape, isLive: !!input.isLive, insets });
  // 字幕区内 overlay（Lu 2026-12-26 定版，撤销方案 A strip；慢态
  // 提示条整条删除，字幕锚位不受慢态影响）：横竖屏一致视频区内
  // 底部叠加、底锚向上生长，内容不下移。控件显 bottom=barH+6
  // （锚距 6，底栏顶边上方 6，永不入底栏区）；
  // 控件隐横=12+insets.bottom
  // （Home 条避让）、竖=12（区下方是内容区，不加 insets.bottom；
  // UI 阻断新基线 2026-12-26 原型值 12 取代旧 40）。
  // 左右恒 16+insets.left/right（刘海/挖孔避让）。字幕轨开/关、
  // cue 有无、字号均不改变锚位（cue 出现不跳位、双行向上长高）。
  const barH = (input.bottomBarHeight || 0) > 0 ? (input.bottomBarHeight as number) : metrics.totalH;
  const subtitleBottom = controlsVisible
    ? barH + 6
    : input.landscape
      ? 12 + (insets.bottom || 0)
      : 12;
  const subtitleLeft = 16 + (insets.left || 0);
  const subtitleRight = 16 + (insets.right || 0);
  // 退步消除（2026-12-26 架构师定版）：字幕双行预算与中心三钮
  // 上移、HUD pill 顶边封顶全在此派生，Player 只消费不重算。
  // zoneH 竖屏为 16:9 视频区高、横屏为整屏高；中心半高 34
  // （A1 校准：主钮 64 半高 32 + 2 余量，wrap 76 为布局盒非视觉体）。
  const zoneH = input.landscape ? input.h : (input.w * 9) / 16;
  const fs = input.fontScale;
  const fsEff = typeof fs === "number" && Number.isFinite(fs) && fs > 0 ? fs : 1;
  const s = clamp(0.85, fsEff, 1.3);
  const budgetNormal = 2 * Math.ceil(18 * s) + 4;
  const budgetCompact = 2 * Math.ceil(16 * s) + 4;
  const budgetTiny = 2 * Math.ceil(14 * s) + 4;
  // baseCap 竖 clamp(16, zoneH/2-42-it, 40)、横恒 40：竖屏未触
  // 下限 16 时，baseShift 单独作用使中心钮顶边 >= it+8；触下限
  // 或横屏不作此保证，额外上移（下）另以顶边守卫封顶。
  const baseCap = input.landscape
    ? 40
    : clamp(16, zoneH / 2 - 42 - (insets.top || 0), 40);
  // 紧凑档判定以 metrics 栏高+控件显
  // 锚+正常档 budget+baseCap 预测 gapNormalBase，与当前显隐/cue/
  // 实测栏高无关，档位不随显隐跳变。竖 w<=390 且预测 deficit
  // 才降一档 15/20->12/16，fs 门槛 w<=320 为 >1.05、其余
  // w<=390 为 >=1.15（CR-20261228 整改轮1 M1：320 档 fs1.06/
  // 1.10/1.14 同样 deficit，须降档保 gap 余量）；横屏不降档。
  const predAnchor = metrics.totalH + 6;
  const predNeeded = predAnchor + budgetNormal + 8 - (zoneH / 2 - 34);
  const predShift = clamp(0, predNeeded, baseCap);
  const gapNormalBase = zoneH / 2 - 34 + predShift - (predAnchor + budgetNormal);
  const subtitleCompact = !input.landscape && input.w <= 390 && (input.w <= 320 ? fsEff > 1.05 : fsEff >= 1.15) && gapNormalBase < 0;
  // 登记退步消除①（CR-20261228，f61ffea 知情登记：竖屏 320
  // 大字号双行字幕 gap 恰 0 零余量）：该档再降一档 tiny
  // 11/14，budget 按 budgetTiny。tiny 随 compact（w<=320 且
  // compact 即 tiny，不再另设 fs 门槛）。控件隐/字幕轨关时
  // 照常派生（档位不随显隐跳变，与 compact 同口径）。
  const subtitleTiny = !input.landscape && input.w <= 320 && subtitleCompact;
  // B3-34 字幕字号下调：竖屏常态 13/18、横屏常态 14/18
  // （旧 15/20 过大压画面）；compact/tiny 档不变
  const subtitleFontSize = subtitleTiny ? 11 : subtitleCompact ? 12 : input.landscape ? 14 : 13;
  const subtitleLineHeight = subtitleTiny ? 14 : subtitleCompact ? 16 : 18;
  const subtitleBudgetH = subtitleTiny ? budgetTiny : subtitleCompact ? budgetCompact : budgetNormal;
  const subtitleMaxWidth = Math.max(0, Math.min(input.w - 32 - (insets.left || 0) - (insets.right || 0), 720));
  // 中心上移仍按旧 compact/normal budget 派生（中心三钮位置
  // 零变化），tiny 省下的 budget 全数转为 subtitleGap 正余量
  // （fs1.15/1.3 均 +4，gap 0->4）；非 tiny 档差值为 0，
  // 几何输出与改前逐值不变。
  const shiftBudgetH = subtitleCompact ? budgetCompact : budgetNormal;
  const neededShift = subtitleBottom + shiftBudgetH + 8 - (zoneH / 2 - 34);
  const gated = controlsVisible && !!input.subtitleTrackEnabled;
  const baseShift = gated ? clamp(0, neededShift, baseCap) : 0;
  const gapBase = zoneH / 2 - 34 + baseShift - (subtitleBottom + shiftBudgetH);
  // 额外上移只补负 gap 到 0（不补设计余量 8，最小位移），顶边
  // 守卫竖 0/横 topbarH+8 封顶不裁切中心钮。
  const topGuard = input.landscape ? topbarH + 8 : 0;
  const headroom = Math.max(0, zoneH / 2 - 34 - baseShift - topGuard);
  const centerExtraShiftUp = gated ? clamp(0, -gapBase, headroom) : 0;
  const centerShiftUp = baseShift + centerExtraShiftUp;
  const subtitleGap = gapBase + centerExtraShiftUp + (shiftBudgetH - subtitleBudgetH);
  // 登记退步消除②（CR-20261228，f61ffea 知情登记：320 竖屏
  // 转圈 72 直径顶弧越界 6）：竖屏 w<=320 转圈缩至 64（与
  // 主钮同径）且不上移，顶边回到区内、下弧与双行字幕顶
  // gap>=2；其余档 72/上移 4 不变（半高 36 比中心半高 34
  // 多 2，净 spinnerGap=subtitleGap+2，控件显）。spinnerGap
  // 按实际半高 spinnerSize/2 与实际字幕 budget 计算。
  const spinnerSize = !input.landscape && input.w <= 320 ? 64 : 72;
  const spinnerShiftUp = spinnerSize === 64 ? 0 : 4;
  const spinnerGap = zoneH / 2 - spinnerSize / 2 + centerShiftUp + spinnerShiftUp - (subtitleBottom + subtitleBudgetH);
  // HUD fontScale 不钳制（只 ||1 回落，另挡非有限值防 NaN/Inf
  // 污染几何）；封顶时 pill 顶边 = topbarH + 8，横屏常态 66。
  const hudFs = typeof fs === "number" && Number.isFinite(fs) && fs > 0 ? fs : 1;
  const hudShiftUp = Math.min(66, zoneH / 2 - topbarH - 8 - (7 + 11 * hudFs));
  return {
    centerGap, lockPlacement, subtitleBottom, subtitleLeft, subtitleRight,
    bottomBar: metrics, centerShiftUp, centerExtraShiftUp, subtitleMaxWidth, subtitleBudgetH,
    subtitleGap, hudShiftUp,
    subtitleCompact, subtitleTiny, subtitleFontSize, subtitleLineHeight,
    spinnerSize, spinnerShiftUp, spinnerGap,
  };
}

// ---- CR-20261231 横屏几何：fit 纯黑对称 / fill 无黑边（Lu 拍板）----
// 视频区以窗口尺寸为单一事实源，insets 只垫控件不吃视频区（挖孔
// 单侧 inset 不得造成单侧黑边）；fit 按视频比例 contain 居中，
// 左右/上下黑边对称且纯黑（不再深蓝带）；fill cover 撑满黑边 0。
export function landscapeVideoGeometry(input: {
  w: number;
  h: number;
  videoAspect?: number;
  aspect: "fit" | "fill";
  insets: Insets;
}): {
  contentFit: "contain" | "cover";
  videoW: number;
  videoH: number;
  leftBar: number;
  rightBar: number;
  topBar: number;
  bottomBar: number;
  barColor: string;
  // 整改 M8：实测比例或 null + 是否假设 16:9（日志明示不冒充实测）
  videoAspect: number | null;
  aspectAssumed: boolean;
} {
  void input.insets; // insets 不吃视频区，仅控件避让（Player 顶/底栏）
  const w = Math.max(0, input.w || 0);
  const h = Math.max(0, input.h || 0);
  const measured =
    typeof input.videoAspect === "number" && Number.isFinite(input.videoAspect) && input.videoAspect > 0
      ? input.videoAspect
      : null;
  const va = measured ?? 16 / 9;
  if (input.aspect === "fill") {
    return {
      contentFit: "cover",
      videoW: w,
      videoH: h,
      leftBar: 0,
      rightBar: 0,
      topBar: 0,
      bottomBar: 0,
      barColor: darkTokens.playerBg,
      videoAspect: measured,
      aspectAssumed: measured === null,
    };
  }
  // contain：宽高比更宽则高贴满、左右柱边；更窄则宽贴满、上下边
  let videoW = w;
  let videoH = w / va;
  if (videoH > h) {
    videoH = h;
    videoW = h * va;
  }
  const sideBar = Math.max(0, (w - videoW) / 2);
  const vertBar = Math.max(0, (h - videoH) / 2);
  return {
    contentFit: "contain",
    videoW,
    videoH,
    leftBar: sideBar,
    rightBar: sideBar,
    topBar: vertBar,
    bottomBar: vertBar,
    barColor: darkTokens.playerBg,
    videoAspect: measured,
    aspectAssumed: measured === null,
  };
}
