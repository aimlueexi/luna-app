// 横屏布局纯函数（包B L15/L16）：抽屉/Toast 按窗口方向适配，纯函数可测。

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
// 竖屏保持底部 insets.bottom+76（既有基线不变）。
export function toastLayout(width: number, height: number, insets: Insets) {
  if (width > height) {
    return {
      top: insets.top + 16,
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
