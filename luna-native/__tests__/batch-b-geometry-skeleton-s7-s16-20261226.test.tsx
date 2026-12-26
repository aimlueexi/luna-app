// QA 修前红用例（2026-12-26 批B几何/骨架 S7-S11、S14-S16；
// 整体方案 ~/workspace/proactivity/2026-12-26-overall-scheme/
// scheme.md §2 布局几何不变量 + §6 批B；S12/S13/S17 属批C不在
// 本文件）。只新增用例不改业务代码。守护型（修前应绿）用例名
// 带「守护」。
//
// QA 基线口径（方案只给修法要点处，QA 定版、架构师对齐可翻案
// 须同步改本文件）：
// S7 骨架公式同源：真卡标题/副行必须显式 lineHeight（不靠平台
//    默认行高，默认随字体/平台漂移），骨架灰条高=对应 lineHeight、
//    margin 同真卡；继续卡骨架内构总高=真卡内构总高（±1dp），
//    交接时进度条/按钮位置不跳。
// S8 splash hide 重试+交接守卫：hideAsync 失败必须有界重试
//    （现行 catch 吞掉只等 ready/timeout 另一信号翻转才有第二次
//    机会，两信号已齐时失败即永久压屏）；hide 仍只在水合 ready
//    或 3 秒兜底后触发，不得挂载即 hide（守护）。
// S9 水合期锁滚动/锚定：首页 ScrollView 在水合未知期（含品牌门
//    3 秒兜底放行后仍未知）须 scrollEnabled 绑定水合态锁定，或
//    maintainVisibleContentPosition 锚定；落定后恢复可滚（表达
//    式须引用水合态，不得写死 false 永久锁死）。
// S10 浅色骨架对比对齐深色量级（theme.ts 注释自述目标）：浅色
//    封面 vs 页底、扫光合成 vs 封面对比度不低于深色同项量级
//    （深色实测封面/页底≈1.286、扫光≈1.277，门槛取 1.28/1.25
//    留舍入余量）；灰条 vs 封面两主题均 >=1.40（守护，现行
//    深 1.413/浅 1.446 已达标，防修浅色时把灰条改淡）。
// S11 层级表（视频<字幕<控件<抽屉<toast<Modal）：抽屉开时手势
//    HUD/双击指示不得在场压抽屉边缘——渲染条件排除 sheet，或
//    开抽屉时清掉 HUD 状态，二选一均可。
// S14 状态给内容/控件让位：手势/拖进度 HUD pill 不得居中压中心
//    主钮（76 wrap），双击指示不得居中压 ±10 钮（56）；避让方式
//    不限（上移/下移/偏移/中心钮在场时隐藏），pointerEvents=none
//    只解决点按不解决视觉重叠，不算避让。
// S15 toast 锚点入几何：横屏 toast 顶锚须避开播放器顶栏
//    （横屏顶栏高 46，top >= insets.top+46+8），或改底锚落在
//    底栏上方；竖屏底锚 insets.bottom+76 基线不变（守护）。
// S16 锁钮宽 pill 守卫（现行不叠，防未来改宽回归）：几何矩阵
//    下锁钮左缘与中心行右缘间距 >=8 或锁钮移位顶栏下；锁钮
//    实际宽=playerGeometry.lockPlacement.size 且 <=48，
//    hitSlop 补足触控 >=44。改宽 pill 必须同步改几何 size，
//    否则本守卫红。
// 性能/CI：纯函数+静态守卫，无渲染无真实等待。
import { describe, expect, it } from "@jest/globals";
import { playerGeometry, toastLayout } from "../src/landscapeLayout";
import { darkTokens, lightTokens } from "../src/theme";

declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");

const read = (rel: string) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");
const appSrc = read("App.tsx");
const playerSrc = read("src/Player.tsx");
const posterSrc = read("src/PosterCard.tsx");

// 样式块解析：取 `name: { ... }` 首个块（样式对象无嵌套花括号
// 的既有写法；数值表达式如 8 + rightInset 只取字面量部分时
// 调用方须知——本文件只解析纯数值样式）
const styleBlock = (src: string, name: string): string => {
  const m = src.match(new RegExp(`\\b${name}:\\s*\\{([^}]*)\\}`));
  return m ? m[1] : "";
};
const numProp = (block: string, prop: string): number | undefined => {
  const m = block.match(new RegExp(`\\b${prop}:\\s*(-?\\d+(?:\\.\\d+)?)\\b`));
  return m ? Number(m[1]) : undefined;
};
const strProp = (block: string, prop: string): string | undefined => {
  const m = block.match(new RegExp(`\\b${prop}:\\s*"([^"]*)"`));
  return m ? m[1] : undefined;
};

// ================= S7 骨架字号/行高同源 =================
describe("S7 骨架与真卡行高同源（修前红）", () => {
  it("S7a 最新/豆瓣真卡显式lineHeight且骨架灰条高/margin与之相等", () => {
    const title = styleBlock(posterSrc, "cardTitle");
    const sub = styleBlock(posterSrc, "cardSub");
    const barTitle = styleBlock(appSrc, "homeSkeletonBarTitle");
    const barSub = styleBlock(appSrc, "homeSkeletonBarSub");
    // 现行真卡 fontSize13 无 lineHeight，灰条写死 16 靠注释宣称
    // 「行高 16」——平台默认行高漂移即交接跳字
    expect(numProp(title, "lineHeight")).toBeDefined();
    expect(numProp(sub, "lineHeight")).toBeDefined();
    expect(numProp(barTitle, "height")).toBe(numProp(title, "lineHeight"));
    expect(numProp(barSub, "height")).toBe(numProp(sub, "lineHeight"));
    expect(numProp(barTitle, "marginTop")).toBe(numProp(title, "marginTop"));
    expect(numProp(barSub, "marginTop")).toBe(numProp(sub, "marginTop"));
  });

  it("S7b 继续卡标题显式lineHeight且骨架内构总高=真卡内构总高", () => {
    const title = styleBlock(appSrc, "continueTitle");
    const sub = styleBlock(appSrc, "continueSub");
    const track = styleBlock(appSrc, "continueTrack");
    const btn = styleBlock(appSrc, "continueBtn");
    const skTitle = styleBlock(appSrc, "continueSkeletonTitle");
    const skSub = styleBlock(appSrc, "continueSkeletonSub");
    const skSub2 = styleBlock(appSrc, "continueSkeletonSub2");
    const skTrack = styleBlock(appSrc, "continueSkeletonTrack");
    const skBtn = styleBlock(appSrc, "continueSkeletonBtn");
    // 现行 continueTitle fontSize26 无 lineHeight，骨架标题条 28
    // 是猜的默认行高
    expect(numProp(title, "lineHeight")).toBeDefined();
    const trueH =
      (numProp(title, "marginTop") || 0) +
      (numProp(title, "lineHeight") || 0) +
      (numProp(title, "marginBottom") || 0) +
      (numProp(sub, "lineHeight") || 0) * 2 + // 进度副行+观看时间副行
      (numProp(track, "marginTop") || 0) +
      (numProp(track, "height") || 0) +
      (numProp(track, "marginBottom") || 0) +
      (numProp(btn, "minHeight") || 0);
    const skelH = [skTitle, skSub, skSub2, skTrack, skBtn].reduce(
      (sum, b) => sum + (numProp(b, "marginTop") || 0) + (numProp(b, "height") || 0),
      0,
    );
    expect(Math.abs(skelH - trueH)).toBeLessThanOrEqual(1);
  });
});

// ================= S8 splash hide 重试 =================
describe("S8 splash hide重试与交接守卫", () => {
  it("S8a hideAsync失败有界重试（非catch吞掉只等另一信号）", () => {
    // 任一 hide 调用点上下文含重试机制，或存在 retry 命名的
    // hide helper 并被调用；现行仅 `hideAsync().catch(()=>{})`
    const contexts: string[] = [];
    let idx = appSrc.indexOf("hideAsync");
    while (idx >= 0) {
      contexts.push(appSrc.slice(Math.max(0, idx - 600), idx + 600));
      idx = appSrc.indexOf("hideAsync", idx + 1);
    }
    expect(contexts.length).toBeGreaterThanOrEqual(1);
    const hasRetry =
      contexts.some((c) => /retry|attempt|setTimeout|for\s*\(|while\s*\(/.test(c)) ||
      /hide\w*[Rr]etry|[Rr]etry\w*[Hh]ide/.test(appSrc);
    expect(hasRetry).toBe(true);
  });

  it("S8b 守护：hide只在ready或3秒兜底后触发，不挂载即hide", () => {
    const idx = appSrc.indexOf("hideAsync");
    expect(idx).toBeGreaterThanOrEqual(0);
    const around = appSrc.slice(Math.max(0, idx - 600), idx + 300);
    expect(/ready|bootGateTimedOut/.test(around)).toBe(true);
  });
});

// ================= S9 骨架滚动锚定 =================
describe("S9 水合期滚动锁定/锚定（修前红）", () => {
  it("S9a 首页ScrollView水合未知期锁滚动或锚定，落定恢复", () => {
    const contentIdx = appSrc.indexOf("homeContent");
    expect(contentIdx).toBeGreaterThanOrEqual(0);
    const tagStart = appSrc.lastIndexOf("<ScrollView", contentIdx);
    const tagEnd = appSrc.indexOf(">", contentIdx);
    expect(tagStart).toBeGreaterThanOrEqual(0);
    expect(tagEnd).toBeGreaterThan(tagStart);
    const tag = appSrc.slice(tagStart, tagEnd);
    // 现行无 scrollEnabled/锚定：品牌门 3 秒兜底放行后水合仍
    // 未知时可滚，区段落定填充后滚动位置跳回/内容窜位
    const anchored = tag.includes("maintainVisibleContentPosition");
    const lockedByHydration =
      /scrollEnabled=\{[^}]*\}/.test(tag) &&
      /hydration|ready|phase/.test(tag) &&
      !/scrollEnabled=\{\s*false\s*\}/.test(tag);
    expect(anchored || lockedByHydration).toBe(true);
  });
});

// ================= S10 浅色骨架对比 =================
const lum = (hex: string): number => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const lin = c.map((x) => (x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4)));
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
};
const ratio = (a: string, b: string): number => {
  const [hi, lo] = [Math.max(lum(a), lum(b)), Math.min(lum(a), lum(b))];
  return (hi + 0.05) / (lo + 0.05);
};
// rgba 白扫光压在封面上的合成色
const compositeWhite = (hex: string, alpha: number): string => {
  const parts = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16);
    return Math.round(255 * alpha + v * (1 - alpha))
      .toString(16)
      .padStart(2, "0");
  });
  return `#${parts.join("")}`;
};
const shimmerAlpha = (rgba: string): number => {
  const m = rgba.match(/rgba\(\s*255\s*,\s*255\s*,\s*255\s*,\s*([\d.]+)\s*\)/);
  return m ? Number(m[1]) : 0;
};

describe("S10 浅色骨架对比对齐深色量级", () => {
  it("S10a 浅色封面vs页底与扫光合成vs封面不低于深色量级", () => {
    const darkCoverBg = ratio(darkTokens.skeletonCover, darkTokens.bg);
    const darkShimmer = ratio(
      compositeWhite(darkTokens.skeletonCover, shimmerAlpha(darkTokens.skeletonShimmer)),
      darkTokens.skeletonCover,
    );
    const lightCoverBg = ratio(lightTokens.skeletonCover, lightTokens.bg);
    const lightShimmer = ratio(
      compositeWhite(lightTokens.skeletonCover, shimmerAlpha(lightTokens.skeletonShimmer)),
      lightTokens.skeletonCover,
    );
    // 现行实测：深封面/页底≈1.286、深扫光≈1.277；
    // 浅封面/页底≈1.254、浅扫光≈1.117（扫光近乎看不见）
    expect(lightCoverBg).toBeGreaterThanOrEqual(Math.min(1.28, darkCoverBg));
    expect(lightShimmer).toBeGreaterThanOrEqual(Math.min(1.25, darkShimmer));
  });

  it("S10b 守护：灰条vs封面两主题均>=1.40", () => {
    expect(ratio(darkTokens.skeletonBar, darkTokens.skeletonCover)).toBeGreaterThanOrEqual(1.4);
    expect(ratio(lightTokens.skeletonBar, lightTokens.skeletonCover)).toBeGreaterThanOrEqual(1.4);
  });
});

// ================= S11 抽屉/HUD 叠层 =================
describe("S11 抽屉开时HUD不在场（修前红）", () => {
  const hiddenWhenSheet = (state: string, setter: string): boolean =>
    new RegExp(`${state}\\s*&&\\s*!sheet|!sheet\\s*&&\\s*${state}`).test(playerSrc) ||
    new RegExp(`if\\s*\\(sheet[^)]*\\)\\s*\\{[^}]*${setter}\\(null\\)`).test(playerSrc) ||
    new RegExp(`sheet[^;\\n]*${setter}\\(null\\)`).test(playerSrc);

  it("S11a 手势HUD抽屉开时隐藏或开抽屉清状态", () => {
    // 现行 {gestureHud ? ...} 无 sheet 门控，抽屉（Modal）开时
    // HUD pill 仍在视频层居中，压抽屉上缘/透遮罩可见
    expect(hiddenWhenSheet("gestureHud", "setGestureHud")).toBe(true);
  });

  it("S11b 双击指示抽屉开时隐藏或开抽屉清状态", () => {
    expect(hiddenWhenSheet("seekIndicator", "setSeekIndicator")).toBe(true);
  });
});

// ================= S14 HUD 压中心钮 =================
describe("S14 HUD避让中心钮（修前红）", () => {
  it("S14a 手势/拖进度HUD不居中压中心主钮", () => {
    const wrap = styleBlock(playerSrc, "hudWrap");
    const centered =
      strProp(wrap, "justifyContent") === "center" &&
      strProp(wrap, "alignItems") === "center" &&
      (numProp(wrap, "paddingBottom") || 0) < 100 &&
      (numProp(wrap, "paddingTop") || 0) < 100;
    // 避让替代实现：渲染条件排除中心钮在场，或 hudWrap 使用处
    // 内联偏移（paddingBottom/translateY 数值）
    const hiddenWithCenter = /gestureHud\s*&&\s*!centerVisible|!centerVisible\s*&&\s*gestureHud/.test(playerSrc);
    const inlineOffset = /styles\.hudWrap,\s*\{[^}]*(paddingBottom|paddingTop|translateY)/.test(playerSrc);
    expect(!centered || hiddenWithCenter || inlineOffset).toBe(true);
  });

  it("S14b 双击指示不居中压±10钮", () => {
    const ind = styleBlock(playerSrc, "seekInd");
    const centered =
      strProp(ind, "justifyContent") === "center" &&
      strProp(ind, "alignItems") === "center" &&
      (numProp(ind, "paddingBottom") || 0) < 100 &&
      (numProp(ind, "paddingTop") || 0) < 100;
    const hiddenWithCenter = /seekIndicator\s*&&\s*!centerVisible|!centerVisible\s*&&\s*seekIndicator/.test(playerSrc);
    const inlineOffset = /styles\.seekInd[^]]*(paddingBottom|paddingTop|translateY)/.test(playerSrc);
    // 现行 seekInd 占半屏宽居中，pill 落在 25%/75% 宽正压 ±10
    expect(!centered || hiddenWithCenter || inlineOffset).toBe(true);
  });
});

// ================= S15 横屏 toast 压顶栏 =================
describe("S15 横屏toast避顶栏", () => {
  it("S15a 横屏toast顶锚避开46高顶栏或改底锚（矩阵）", () => {
    const cases = [
      { w: 844, h: 390, insets: { top: 0, left: 47, right: 47, bottom: 21 } },
      { w: 740, h: 360, insets: { top: 0, left: 0, right: 0, bottom: 0 } },
      { w: 932, h: 430, insets: { top: 0, left: 59, right: 59, bottom: 21 } },
    ];
    for (const c of cases) {
      const layout: any = toastLayout(c.w, c.h, c.insets);
      // 现行 top=insets.top+16，压顶栏按钮区（顶栏高 46）
      const topAvoids = typeof layout.top === "number" && layout.top >= c.insets.top + 46 + 8;
      const bottomAnchored = typeof layout.bottom === "number" && layout.bottom >= c.insets.bottom + 44;
      expect(topAvoids || bottomAnchored).toBe(true);
    }
  });

  it("S15b 守护：竖屏toast底锚基线不变", () => {
    const layout: any = toastLayout(390, 844, { top: 47, left: 0, right: 0, bottom: 34 });
    expect(layout.bottom).toBe(34 + 76);
    expect(layout.top).toBeUndefined();
  });
});

// ================= S16 锁钮宽 pill 守卫 =================
describe("S16 锁钮几何守卫（守护，现行不叠）", () => {
  it("S16a 守护：几何矩阵锁钮不压中心行（间距>=8或移位顶栏下）", () => {
    const widths = [320, 360, 390, 430];
    const landscapes = [740, 844, 932];
    const insetSets = [
      { top: 0, left: 0, right: 0, bottom: 0 },
      { top: 47, left: 47, right: 47, bottom: 21 },
    ];
    for (const insets of insetSets) {
      for (const w of widths) {
        const geo = playerGeometry({ w, h: 844, landscape: false, insets });
        const rowRight = w / 2 + (188 + geo.centerGap * 2) / 2;
        const lockLeft = w - geo.lockPlacement.right - geo.lockPlacement.size;
        const relocated = typeof geo.lockPlacement.top === "number" && geo.lockPlacement.top >= 50 + 8;
        expect(lockLeft >= rowRight + 8 || relocated).toBe(true);
      }
      for (const w of landscapes) {
        const geo = playerGeometry({ w, h: 390, landscape: true, insets, topbarH: 46 });
        const rowRight = w / 2 + (188 + geo.centerGap * 2) / 2;
        const lockLeft = w - geo.lockPlacement.right - geo.lockPlacement.size;
        const relocated = typeof geo.lockPlacement.top === "number" && geo.lockPlacement.top >= 46 + 8;
        expect(lockLeft >= rowRight + 8 || relocated).toBe(true);
      }
    }
  });

  it("S16b 守护：锁钮实际宽=几何size且<=48，hitSlop补触控>=44", () => {
    const lock = styleBlock(playerSrc, "lockBtn");
    const width = numProp(lock, "width");
    const height = numProp(lock, "height");
    const geo = playerGeometry({
      w: 390, h: 844, landscape: false,
      insets: { top: 0, left: 0, right: 0, bottom: 0 },
    });
    // 改宽 pill 不同步几何 size 时此守卫红（几何按旧宽算不叠、
    // 实际渲染已压中心行）
    expect(width).toBe(geo.lockPlacement.size);
    expect(width).toBeLessThanOrEqual(48);
    expect(height).toBeGreaterThanOrEqual(40);
    const hit = playerSrc.match(/lockBtn[\s\S]{0,200}?hitSlop=\{\{\s*top:\s*(\d+),\s*bottom:\s*(\d+),\s*left:\s*(\d+),\s*right:\s*(\d+)/);
    expect(hit).toBeTruthy();
    if (hit && width && height) {
      expect(width + Number(hit[3]) + Number(hit[4])).toBeGreaterThanOrEqual(44);
      expect(height + Number(hit[1]) + Number(hit[2])).toBeGreaterThanOrEqual(44);
    }
  });
});
