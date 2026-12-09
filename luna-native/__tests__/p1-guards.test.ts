import { describe, expect, it } from "@jest/globals";
declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");
import { I18N } from "../src/i18n";
import { darkTokens, lightTokens } from "../src/theme";

// P1 守卫类：i18n 键齐全性 / 品牌 token / 对比度 / 禁 emoji 图标（纯函数+源码文本断言）
describe("P1：i18n 守卫", () => {
  it("P1-7.1 词典键三语齐全且无空值（zh-CN 为基准）", () => {
    const base = Object.keys(I18N["zh-CN"]).sort();
    expect(base.length).toBeGreaterThan(400);
    for (const lang of ["zh-TW", "en"] as const) {
      expect(Object.keys(I18N[lang]).sort()).toEqual(base);
    }
    for (const lang of ["zh-CN", "zh-TW", "en"] as const) {
      // epSuffix 英文为空是有意（英文集数无后缀字），其余空值视为漏译
      const empty = Object.entries(I18N[lang])
        .filter(([k, v]) => !String(v).trim() && !(lang === "en" && k === "epSuffix"))
        .map(([k]) => k);
      expect(empty).toEqual([]);
    }
  });
});

const luminance = (hex: string) => {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error("not hex: " + hex);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255);
  const f = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const contrast = (a: string, b: string) => {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
};

describe("P1：品牌 token 与色彩守卫", () => {
  it("P1-9.1 品牌色 token 双主题一致，GradientFill 紫→蓝对角渐变", () => {
    for (const tk of [darkTokens, lightTokens]) {
      expect(tk.purple).toBe("#7A3BFF");
      expect(tk.blue).toBe("#00C6FF");
      expect(tk.onPurple).toBe("#FFFFFF");
    }
    expect(darkTokens.bg).toBe("#0B0F2A");
    const grad = fs.readFileSync(path.join(__dirname, "..", "src", "GradientFill.tsx"), "utf8");
    expect(grad).toContain("colors={[C.purple, C.blue]}");
    expect(grad).toContain("start={{ x: 0, y: 0 }}");
    expect(grad).toContain("end={{ x: 1, y: 1 }}");
  });

  it("P1-9.2 正文/次级文字对背景对比度达 WCAG AA（≥4.5），品牌紫上白字 ≥4.5", () => {
    for (const tk of [darkTokens, lightTokens]) {
      expect(contrast(tk.text, tk.bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tk.text, tk.surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tk.onPurple, tk.purple)).toBeGreaterThanOrEqual(4.5);
    }
    // 深色次级文字对深底
    expect(contrast(darkTokens.text2, darkTokens.bg)).toBeGreaterThanOrEqual(4.5);
    // 浅色次级文字对白底
    expect(contrast(lightTokens.text2, lightTokens.surface)).toBeGreaterThanOrEqual(4.5);
  });

  // 已知真实 bug（2026-12-09 守卫发现）：src/Profile.tsx:508 MenuRow icon="🔓"，
  // icon 应为 Feather 名，emoji 残留会导致该行图标空白。修复前预期失败。
  it("P1-9.3 源码无 emoji/字形图标占位（图标统一 Feather，防回潮，已知 bug：Profile 🔓 残留）", () => {
    const root = path.join(__dirname, "..");
    const files = ["App.tsx", ...fs.readdirSync(path.join(root, "src")).filter((f: string) => f.endsWith(".tsx")).map((f: string) => path.join("src", f))];
    // 图标占位类字符（08bc1ce 清掉的那批）；排除注释行与 i18n 词典文案（不在 .tsx 扫描范围）
    const banned = /[▶⏭⏮🔔🗑⭐❤️🔍⚙️📺🎬🔒🔓📥📤✕✓›←→↑↓▦♥♡★☆●○]/u;
    const hits: string[] = [];
    for (const f of files) {
      const lines = fs.readFileSync(path.join(root, f), "utf8").split("\n");
      lines.forEach((line: string, i: number) => {
        const code = line.replace(/\/\/.*$/, "");
        if (banned.test(code)) hits.push(`${f}:${i + 1}: ${line.trim().slice(0, 80)}`);
      });
    }
    expect(hits).toEqual([]);
  });
});
