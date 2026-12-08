// 主 CTA 品牌渐变填充（紫 #7A3BFF → 蓝 #00C6FF，对齐参考版）
// 用法：放在 primaryBtn 等 Pressable 的第一个子元素，父样式需 overflow:"hidden"
import { StyleSheet } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useThemeTokens } from "./theme";

export function GradientFill() {
  const C = useThemeTokens();
  return (
    <LinearGradient
      colors={[C.purple, C.blue]}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={StyleSheet.absoluteFill}
      pointerEvents="none"
    />
  );
}
