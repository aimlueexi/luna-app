// 播放器手势校准（包B L14）：横屏宽/短高下灵敏度按尺寸封顶，纯函数可测。

// 横滑拖进度：整宽映射封顶 ±120 秒（长片不一滑跨大半部）；
// 短片（<120 秒）整宽仍映射全长；异常宽度/时长回 0 不跳变。
export function scrubDeltaSeconds(dx: number, zoneWidth: number, duration: number): number {
  if (!Number.isFinite(dx) || !(zoneWidth > 0) || !(duration > 0)) return 0;
  return (dx / zoneWidth) * Math.min(duration, 120);
}

// 竖滑亮度/音量：分母按视频区高度 80% 校准，钳 [160,300]——
// 横屏可用高约 200dp 时滑 160dp 即调满，竖屏大区仍 300dp 细腻。
export function verticalGestureDelta(dy: number, zoneHeight: number): number {
  if (!Number.isFinite(dy)) return 0;
  const denom = zoneHeight > 0 ? Math.max(160, Math.min(300, zoneHeight * 0.8)) : 300;
  return dy / denom;
}

// 手势分区仲裁（第二批，保留既有 PanResponder 单一仲裁）：位移未过
// 24dp 阈值判 tap；水平占优判 seek；垂直占优按手势起点半屏分
// 左亮度/右音量（滑动中跨中线不切换对象，一次手势只取一类）。
export function classifyGesture(opts: {
  dx: number; dy: number; startX: number; zoneW: number;
}): "seek" | "brightness" | "volume" | "tap" {
  const dx = Number.isFinite(opts?.dx) ? opts.dx : 0;
  const dy = Number.isFinite(opts?.dy) ? opts.dy : 0;
  if (Math.max(Math.abs(dx), Math.abs(dy)) < 24) return "tap";
  if (Math.abs(dx) > Math.abs(dy)) return "seek";
  const zoneW = opts?.zoneW > 0 ? opts.zoneW : 0;
  const startX = Number.isFinite(opts?.startX) ? opts.startX : 0;
  return zoneW > 0 && startX >= zoneW / 2 ? "volume" : "brightness";
}
