// 主题系统（批次 5）：深/浅两套颜色 token + 系统跟随解析。
// 深色 = 现有品牌参数；浅色 = 方案 A（与 luna-prototype prototype.css 一致）：
// 背景 #F5F5F7、白卡、文字 #1D1D1F/#6E6E73/#AEAEB2、底栏选中品牌紫（无胶囊底）、链接蓝
// #0066CC、紫色保留于 Logo/开关/进度条/播放角标、主按钮品牌紫（RN 无内置
// 渐变，用纯色紫，与批次 1 起的既有做法一致）。
// 语义 token：selected=选中态（深紫/浅近黑）、tabActive=底部导航选中（深 #9D6BFF/浅 #7A3BFF，无胶囊底）、
// link=文字链接、accentText=深蓝/浅紫的强调文字、badge=中性徽标、
// textOnMedia/textOnMedia2=图上/视频上恒白文字（dark-surface 语义，两主题不变）。

import { createContext, useContext, useEffect, useState } from "react";
import { Appearance } from "react-native";

export type ThemeMode = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export type ThemeTokens = {
  bg: string;
  surface: string;
  surface2: string;
  text: string;
  text2: string;
  muted: string;
  purple: string;
  purpleBright: string;
  blue: string;
  red: string;
  green: string;
  amber: string;
  border: string;
  headerBg: string;
  tabBarBg: string;
  selected: string;
  selectedText: string;
  tabActive: string;
  link: string;
  accentText: string;
  badge: string;
  badgeText: string;
  onPurple: string;
  textOnMedia: string;
  textOnMedia2: string;
  shade: string;
  toastBg: string;
  toastText: string;
  switchOff: string;
  playerBg: string;
  mediaSurface: string;
  miniBarBg: string;
  heroShade: string;
  // 网络诊断/禁用态（包C）：成对 token，不用整钮 opacity 表达禁用；
  // 底/字对比度两主题均 ≥4.5，禁用与可用底字至少一处可分
  diagBtnBg: string;
  diagBtnBorder: string;
  diagBtnText: string;
  disabledBg: string;
  disabledBorder: string;
  disabledText: string;
  disabledIcon: string;
  ghostText: string;
  diagSuccess: string;
  diagFail: string;
  dangerBg: string;
  // 语义色收 token（2026-12-23 批1，等值零像素）：toast 三色压深色
  // toast 底、心形粉恒在海报黑底钮上、菜单多彩色板（D1=A 保留原值）、
  // 危险/强调 tint 底；两主题同值（恒定色，不随主题变）
  toastOk: string;
  toastErr: string;
  toastInfo: string;
  favorite: string;
  menuTilePurple: string;
  menuTileMagenta: string;
  menuTileCyan: string;
  menuTileDeepPurple: string;
  menuTileSlate: string;
  menuTileBlue: string;
  dangerTint: string;
  accentTint: string;
  // 首页骨架专用（UI M3）：浅色 surface2/switchOff 对页底/封面
  // 对比不足（1.08/1.29）、白 0.08 扫光压浅封面仅 1.02 等于没
  // 扫光，故骨架三色独立 token 对齐深色量级（封面 vs 页底
  // ~1.29、灰条 vs 封面 ~1.41）；深色等值现行 surface2/
  // switchOff/白 0.08 零变化，不动全局 token 防外溢
  skeletonCover: string;
  skeletonBar: string;
  skeletonShimmer: string;
  mediaBorder: string;
  mediaShade: string;
  mediaTrack: string;
};

export const darkTokens: ThemeTokens = {
  bg: "#0B0F2A",
  surface: "#0F172A",
  surface2: "#1E293B",
  text: "#F1F5F9",
  text2: "#CBD5E1",
  muted: "#94A3B8",
  purple: "#7A3BFF",
  purpleBright: "#9D6BFF",
  blue: "#00C6FF",
  red: "#EF4444",
  green: "#22C55E",
  amber: "#FBBF24",
  border: "rgba(30,41,59,0.8)",
  headerBg: "rgba(11,15,42,0.92)",
  tabBarBg: "#0F172A",
  selected: "#7A3BFF",
  selectedText: "#FFFFFF",
  tabActive: "#9D6BFF",
  link: "#9D6BFF",
  accentText: "#00C6FF",
  badge: "#1E293B",
  badgeText: "#CBD5E1",
  onPurple: "#FFFFFF",
  textOnMedia: "#FFFFFF",
  textOnMedia2: "#CBD5E1",
  shade: "rgba(0,0,0,0.6)",
  toastBg: "rgba(15,23,42,0.95)",
  toastText: "#F1F5F9",
  switchOff: "#334155",
  playerBg: "#000000",
  mediaSurface: "#1E293B",
  miniBarBg: "rgba(15,23,42,0.92)",
  heroShade: "rgba(11,15,42,0.55)",
  diagBtnBg: "#7A3BFF",
  diagBtnBorder: "#7A3BFF",
  diagBtnText: "#FFFFFF",
  disabledBg: "#0F172A",
  disabledBorder: "#334155",
  disabledText: "#94A3B8",
  disabledIcon: "#64748B",
  ghostText: "#CBD5E1",
  diagSuccess: "#22C55E",
  diagFail: "#EF4444",
  dangerBg: "#B91C1C",
  toastOk: "#34D399",
  toastErr: "#F87171",
  toastInfo: "#60A5FA",
  favorite: "#FF4D6D",
  menuTilePurple: "#7A3BFF",
  menuTileMagenta: "#C63BFF",
  menuTileCyan: "#00A3CC",
  menuTileDeepPurple: "#5B21B6",
  menuTileSlate: "#334155",
  menuTileBlue: "#2563EB",
  dangerTint: "rgba(239,68,68,0.12)",
  accentTint: "rgba(122,59,255,0.15)",
  skeletonCover: "#1E293B",
  skeletonBar: "#334155",
  skeletonShimmer: "rgba(255,255,255,0.08)",
  mediaBorder: "rgba(255,255,255,0.55)",
  mediaShade: "rgba(0,0,0,0.55)",
  mediaTrack: "rgba(255,255,255,0.35)",
};

export const lightTokens: ThemeTokens = {
  bg: "#F5F5F7",
  surface: "#FFFFFF",
  surface2: "#ECECF1",
  text: "#1D1D1F",
  text2: "#6E6E73",
  muted: "#6E6E73",
  purple: "#7A3BFF",
  // 浅底上 #9D6BFF 对比不足，强调文字改用品牌紫（原型浅色覆盖同此做法）
  purpleBright: "#7A3BFF",
  blue: "#00C6FF",
  red: "#EF4444",
  green: "#22C55E",
  amber: "#FBBF24",
  border: "#E8E8ED",
  headerBg: "rgba(245,245,247,0.92)",
  tabBarBg: "rgba(245,245,247,0.95)",
  selected: "#1D1D1F",
  selectedText: "#FFFFFF",
  // 底栏选中浅色改品牌紫（Lu 2026-12-11 基线，原近黑）
  tabActive: "#7A3BFF",
  link: "#0066CC",
  accentText: "#7A3BFF",
  badge: "#ECECF1",
  badgeText: "#48484A",
  onPurple: "#FFFFFF",
  textOnMedia: "#FFFFFF",
  textOnMedia2: "#CBD5E1",
  shade: "rgba(0,0,0,0.6)",
  toastBg: "#1D1D1F",
  toastText: "#FFFFFF",
  switchOff: "#D1D1D6",
  playerBg: "#000000",
  mediaSurface: "#1E293B",
  miniBarBg: "rgba(245,245,247,0.92)",
  heroShade: "rgba(11,15,42,0.55)",
  diagBtnBg: "#E6F2F8",
  diagBtnBorder: "#B9D6E8",
  diagBtnText: "#005A8A",
  disabledBg: "#ECECF1",
  disabledBorder: "#D1D1D6",
  disabledText: "#1F4E79",
  disabledIcon: "#8E8E93",
  ghostText: "#48484A",
  diagSuccess: "#15803D",
  diagFail: "#B91C1C",
  dangerBg: "#B91C1C",
  toastOk: "#34D399",
  toastErr: "#F87171",
  toastInfo: "#60A5FA",
  favorite: "#FF4D6D",
  menuTilePurple: "#7A3BFF",
  menuTileMagenta: "#C63BFF",
  menuTileCyan: "#00A3CC",
  menuTileDeepPurple: "#5B21B6",
  menuTileSlate: "#334155",
  menuTileBlue: "#2563EB",
  dangerTint: "rgba(239,68,68,0.12)",
  accentTint: "rgba(122,59,255,0.15)",
  // 浅色骨架（S10 对齐深色量级）：封面 #D6D6DC vs 页底 1.33
  // （深 1.29）、灰条 #B0B0B7 vs 封面 1.49、白 0.65 扫光合成
  // vs 封面 1.28（深 1.28），扫光不再近乎看不见
  skeletonCover: "#D6D6DC",
  skeletonBar: "#B0B0B7",
  skeletonShimmer: "rgba(255,255,255,0.65)",
  mediaBorder: "rgba(255,255,255,0.55)",
  mediaShade: "rgba(0,0,0,0.55)",
  mediaTrack: "rgba(255,255,255,0.35)",
};

// themeMode（存 luna-theme-mode）+ 系统外观 → 实际渲染主题；系统未知时回深色
export function resolveTheme(mode: ThemeMode, systemScheme: string | null | undefined): ResolvedTheme {
  if (mode === "light") return "light";
  if (mode === "dark") return "dark";
  return systemScheme === "light" ? "light" : "dark";
}

export function getTokens(resolved: ResolvedTheme): ThemeTokens {
  return resolved === "light" ? lightTokens : darkTokens;
}

// 系统外观：初值取 Appearance，订阅变化（跟随系统时实时切换）
export function useSystemColorScheme(): string | null {
  const [scheme, setScheme] = useState<string | null>(() => Appearance.getColorScheme());
  useEffect(() => {
    const sub = Appearance.addChangeListener(({ colorScheme }) => setScheme(colorScheme));
    return () => sub.remove();
  }, []);
  return scheme;
}

// 叶子组件（Sheet/PosterCard 等无 ctx 的组件）经 Context 取 token；
// 无 Provider 时回深色（单测直接渲染子组件不崩）
export const ThemeContext = createContext<ThemeTokens>(darkTokens);

export function useThemeTokens(): ThemeTokens {
  return useContext(ThemeContext);
}
