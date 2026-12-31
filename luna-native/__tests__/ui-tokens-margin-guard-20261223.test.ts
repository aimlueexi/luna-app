// QA 静态守卫（测试先行，2026-12-23 三缺口批1 token 化 + 批2 规范守卫；
// 批3 基线图库不做）。只 QA 改用例，不改业务代码。依据 scheme.md
// §1.2/§1.4/§1.5/§2.4，Lu 已确认：菜单多彩保留原值入 token（D1=A）、
// 顶栏 8 光学例外保留登记（D2）、页面边距 16/卡内 14/chip·输入 12 分层。
//
// ① hex 零容忍：App.tsx + src/*.{ts,tsx} 除 theme.ts 外，剥注释后
//    #[0-9A-Fa-f]{3,8} 字面量为零（#fff→textOnMedia、continueFill→
//    C.blue、Feedback danger→C.diagFail/C.dangerBg 等等值替换）。
// ② rgba allowlist：只放行媒体浮层恒定色 rgba(0,0,0,a) /
//    rgba(255,255,255,a) / rgba(11,15,42,a)；其余（dangerTint
//    rgba(239,68,68,0.12)、accentTint rgba(122,59,255,0.15) 等）
//    必须收 token。新浮层色要么收 token，要么先登记 allowlist 再改本守卫。
// ③ token 等值：新增语义 token 两主题同原值（零像素变化），复用
//    token 原值不漂移。命名按 scheme：toastOk/toastErr/toastInfo/
//    favorite/menuTilePurple/Magenta/Cyan/DeepPurple/Slate/Blue/
//    dangerTint/accentTint。
// ④ 边距白名单 16：页面级样式名 paddingHorizontal（或左右对）=16；
//    网格公式 gridWrap/doubanGrid 11+cell5=16 登记锁定（禁止改 16）；
//    顶栏光学例外 8 登记锁定（searchBarRow/subpageHead/miniBar）。
//    不全仓扫 padding（组件层 12/14 合法，误报逼人绕守卫）。
// ⑤ Low 整改（2026-12-23，QA 落地）：边距守卫补锁 gridCell/
//    relatedCell paddingHorizontal=5（11+5=16 公式另一半，此前只锁
//    11）与 searchResultsHead=16（搜索区头页面边距，此前未入白名单）；
//    token 守卫 sourceFiles 递归 src 子目录（此前只扫顶层，新子目录
//    文件可逃逸 hex/rgba 扫描）。
import { describe, expect, it } from "@jest/globals";
import { darkTokens, lightTokens } from "../src/theme";
declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");

const ROOT = path.join(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const stripComments = (s: string) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
// 递归 src 子目录（Low 整改）：子目录新文件同样进 hex/rgba 扫描；
// 仅 src/theme.ts 本体豁免（token 定义处），子目录同名文件不豁免
const walkSrc = (dir: string, prefix: string, out: string[] = []): string[] => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) walkSrc(path.join(dir, entry.name), rel, out);
    else if (/\.(ts|tsx)$/.test(entry.name) && rel !== "src/theme.ts") out.push(rel);
  }
  return out;
};
const sourceFiles = () => [
  "App.tsx",
  ...walkSrc(path.join(ROOT, "src"), "src"),
].sort();

describe("token 化守卫：theme 外 hex 零容忍 + rgba allowlist", () => {
  it("App.tsx+src/*（除 theme.ts）剥注释后无 hex 字面量", () => {
    const hits: string[] = [];
    for (const f of sourceFiles()) {
      stripComments(read(f)).split("\n").forEach((line, i) => {
        const m = line.match(/#[0-9A-Fa-f]{3,8}\b/g);
        if (m) hits.push(`${f}:${i + 1} ${m.join(",")} ${line.trim().slice(0, 100)}`);
      });
    }
    expect(hits).toEqual([]);
  });

  it("rgba 只放行媒体浮层恒定色 allowlist（黑/白/深蓝底 a 任意）", () => {
    const allowed = /^rgba\(\s*(0,0,0|255,255,255|11,15,42)\s*,\s*[\d.]+\s*\)$/;
    const hits: string[] = [];
    for (const f of sourceFiles()) {
      stripComments(read(f)).split("\n").forEach((line, i) => {
        for (const m of line.match(/rgba?\([^)]*\)/g) || []) {
          if (!allowed.test(m.replace(/\s+/g, " ").replace(/, /g, ","))) {
            hits.push(`${f}:${i + 1} ${m} ${line.trim().slice(0, 100)}`);
          }
        }
      });
    }
    expect(hits).toEqual([]);
  });
});

describe("token 等值（零像素变化）", () => {
  it("新增语义 token 两主题同原值", () => {
    const expected: Record<string, string> = {
      toastOk: "#34D399", toastErr: "#F87171", toastInfo: "#60A5FA",
      favorite: "#FF4D6D",
      menuTilePurple: "#7A3BFF", menuTileMagenta: "#C63BFF",
      menuTileCyan: "#00A3CC", menuTileDeepPurple: "#5B21B6",
      menuTileSlate: "#334155", menuTileBlue: "#2563EB",
      dangerTint: "rgba(239,68,68,0.12)",
      accentTint: "rgba(122,59,255,0.15)",
    };
    for (const [k, v] of Object.entries(expected)) {
      expect((darkTokens as any)[k]).toBe(v);
      expect((lightTokens as any)[k]).toBe(v);
    }
    expect(Object.keys(lightTokens).sort()).toEqual(Object.keys(darkTokens).sort());
  });

  it("复用 token 原值不漂移（continueFill→blue / danger→diagFail·dangerBg / #fff→textOnMedia）", () => {
    expect(darkTokens.blue).toBe("#00C6FF");
    expect(lightTokens.blue).toBe("#00C6FF");
    expect(darkTokens.diagFail).toBe("#EF4444");
    expect(lightTokens.diagFail).toBe("#B91C1C");
    expect(darkTokens.dangerBg).toBe("#B91C1C");
    expect(lightTokens.dangerBg).toBe("#B91C1C");
    expect(darkTokens.textOnMedia).toBe("#FFFFFF");
    expect(lightTokens.textOnMedia).toBe("#FFFFFF");
  });
});

/** 取样式块文本：name: { ... }（一层花括号内无嵌套对象字面量） */
const styleBlock = (file: string, name: string): string => {
  const full = stripComments(read(file));
  // 只在最后一个 StyleSheet.create 之后找，防同名变量/类型对象误命中
  const s = full.slice(full.lastIndexOf("StyleSheet.create"));
  const m = s.match(new RegExp(`\\b${name}:\\s*\\{([^}]*)\\}`));
  if (!m) throw new Error(`${file} 未找到样式 ${name}（改名须同步本白名单）`);
  return m[1];
};
const numProp = (block: string, prop: string): number | null => {
  const m = block.match(new RegExp(`\\b${prop}:\\s*(-?\\d+(?:\\.\\d+)?)`));
  return m ? Number(m[1]) : null;
};

describe("边距白名单守卫：页面 16 / 网格 11+5 / 顶栏光学 8", () => {
  // [文件, 样式名, 期望 paddingHorizontal]
  const PAGE16: [string, string][] = [
    ["App.tsx", "header"], ["App.tsx", "sectionHead"], ["App.tsx", "rowContent"],
    ["App.tsx", "continuePagerContent"], ["App.tsx", "chipRow"],
    ["App.tsx", "categoryHead"], ["App.tsx", "gridRow"], ["App.tsx", "searchPanel"],
    ["App.tsx", "searchResultsHead"],
    ["src/Detail.tsx", "body"],
    ["src/Hub.tsx", "head"], ["src/Hub.tsx", "tabs"],
    ["src/Hub.tsx", "sectionHead"], ["src/Hub.tsx", "listContent"],
    ["src/Profile.tsx", "profileContent"], ["src/Profile.tsx", "subpageContent"],
    ["src/PlaybackFailure.tsx", "below"],
    ["src/Player.tsx", "content"],
  ];
  it("页面级样式 paddingHorizontal 恒 16", () => {
    for (const [f, name] of PAGE16) {
      expect([f, name, numProp(styleBlock(f, name), "paddingHorizontal")])
        .toEqual([f, name, 16]);
    }
  });

  it("左右对页面边距 16：filterRow 左 16 / Detail 左置头图 header 左右 16 / Sheet body 16+inset", () => {
    expect(numProp(styleBlock("App.tsx", "filterRow"), "paddingLeft")).toBe(16);
    // 第二批详情头图海报左置：backdropInfo 已删，header paddingHorizontal=16
    const info = styleBlock("src/Detail.tsx", "header");
    expect(numProp(info, "paddingHorizontal")).toBe(16);
    const sheetBody = styleBlock("src/Sheet.tsx", "body");
    expect(sheetBody).toMatch(/paddingLeft:\s*16\s*\+/);
    expect(sheetBody).toMatch(/paddingRight:\s*16\s*\+/);
  });

  it("网格边距：分类骨架 11+5=16，豆瓣横滚/搜索行/分类行恒 16", () => {
    // 第二批豆瓣改横滚（rowContent 16）、搜索改行列表（searchRow 16）、
    // 分类改 FlatList（gridRow 16，PAGE16 已锁）；11 只剩分类骨架格
    expect(numProp(styleBlock("App.tsx", "categorySkeletonGrid"), "paddingHorizontal")).toBe(11);
    expect(numProp(styleBlock("App.tsx", "rowContent"), "paddingHorizontal")).toBe(16);
    expect(numProp(styleBlock("App.tsx", "searchRow"), "paddingHorizontal")).toBe(16);
    const app = stripComments(read("App.tsx"));
    expect(app).not.toMatch(/\bdoubanGrid:/);
    expect(app).not.toMatch(/\bgridWrap:/);
  });

  it("网格 cell 锁定 paddingHorizontal=5（11+5=16 公式另一半）", () => {
    // gridCell 只剩 BelowSection 相关推荐格（详情/Player/骨架共用）；
    // App 搜索已改行列表无 gridCell（searchRow 16 见上）
    const CELLS: [string, string][] = [
      ["src/BelowSection.tsx", "gridCell"],
    ];
    for (const [f, name] of CELLS) {
      expect([f, name, numProp(styleBlock(f, name), "paddingHorizontal")])
        .toEqual([f, name, 5]);
    }
  });

  it("顶栏光学例外登记锁定 8（D2 保留，改 16 须先原型确认并改本守卫）", () => {
    expect(numProp(styleBlock("App.tsx", "searchBarRow"), "paddingHorizontal")).toBe(8);
    expect(numProp(styleBlock("src/Profile.tsx", "subpageHead"), "paddingHorizontal")).toBe(8);
    expect(numProp(styleBlock("src/Detail.tsx", "miniBar"), "paddingHorizontal")).toBe(8);
  });
});
