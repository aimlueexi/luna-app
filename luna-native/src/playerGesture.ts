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
