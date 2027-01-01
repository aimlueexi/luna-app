// QA 定稿（2027-01-01，第五批几何根治，全套道）。只 QA 写用例，
// 禁止改业务代码；本文件 = 验收标准 + 修前红证据，修后由 QA 判定。
// 变更单：~/workspace/ops-system/changes/20270101-batch5-geometry.md
// 方案：~/workspace/ops-system/schemes/20270101-batch5-geometry-scheme.md
// 根因（方案前提审计）：videoZone 基样式 aspectRatio 16/9 与失败态
// minHeight / 横屏 flex 冲突，Yoga 反推容器宽（失败 516dp>屏宽
// 388dp 双钮右偏切边；横屏宽 690dp 占 82.4% 右侧黑带 17.7%）；
// 几何日志 effect 只依赖 [landscape] 记竖屏快照；布局方向以方向
// 锁状态为事实源，退横窗口未落定即翻竖屏布局（横躺帧）。
//
// ==== 样式/几何契约（Developer 实现须满足，写法不限）====
// 1. 失败态（竖屏 error/failed）合并样式不含 aspectRatio 键：
//    Player videoZone 与骨架 video 两处同口径。aspectRatio:
//    undefined 覆盖不算解除（旧写法正是靠它，Yoga 仍反推），
//    须拆基样式——比例只挂竖屏播放态专属样式（如
//    videoZonePortrait，守卫含 !error/!failed），失败/横屏
//    合并样式里 aspectRatio 键彻底缺席。失败态 minHeight
//    扩高保留（高度只由 minHeight 定）。
// 2. 横屏合并样式不含 aspectRatio 键且尺寸撑满：width/height
//    100%（或窗口尺寸数值），或 flex+alignSelf:"stretch"，或
//    flex 高 + width:"100%"。骨架 videoLandscape 同口径。
// 3. 横屏几何日志 effect 依赖含 windowWidth+windowHeight，
//    且守卫以窗口横屏为准（windowLandscape 或
//    windowWidth>windowHeight），窗口未转横不记竖屏快照。
// 4. 布局方向判定以窗口尺寸为准（windowWidth>windowHeight
//    派生变量，如把 landscape 改绑窗口或新增 layoutLandscape
//    并用于 videoZone 横屏样式与下方区显隐守卫）；方向锁状态
//    只管意图/沉浸。过渡遮罩保持到窗口落定：遮罩条件除
//    pending 外还含窗口方向与目标方向不一致判定。退横滚动
//    恢复等窗口落定（依赖含窗口派生方向或窗口尺寸）。
//    轮2 M1 修订：布局判定须同时考虑意图（窗口横屏为必要
//    条件、意图竖屏时不套横屏布局），分屏宽窗 desired 竖屏
//    下方区不隐藏；复合判定 window&&desired 仍属窗口派生。
//    轮2用例见 batch5-geometry-round2-20270101.test.tsx。
// 5. 回归：竖屏播放态仍 16/9；failureLayout /
//    landscapeVideoGeometry / failedContentHeight 纯函数
//    既有行为不退步。
// 证据等级：本文件只锁样式/接线契约防退步，不宣称证明居中；
// 居中/黑带/横躺以真机像素与日志验收（变更单完成条件①-④）。
import { describe, expect, it, jest } from "@jest/globals";
declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");
import * as geoMod from "../src/landscapeLayout";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const G: any = geoMod;
const root = path.join(__dirname, "..");
const src = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
const playerSrc = src("src/Player.tsx");
const skeletonSrc = src("src/PlaybackFailure.tsx");

// ---------- 源码契约解析工具（只读静态分析，非业务代码） ----------
const stripComments = (s: string) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");

// 命名样式对象表：name -> 对象体文本（同名后定义覆盖，makeStyles 在文件尾）
function styleTable(fileSrc: string): Record<string, string> {
  const clean = stripComments(fileSrc);
  const table: Record<string, string> = {};
  const re = /([A-Za-z_$][\w$]*)\s*:\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(clean)) !== null) {
    const start = clean.indexOf("{", m.index);
    let depth = 0;
    let end = start;
    for (let i = start; i < clean.length; i++) {
      if (clean[i] === "{") depth++;
      else if (clean[i] === "}") {
        depth--;
        if (depth === 0) { end = i; break; }
      }
    }
    table[m[1]] = clean.slice(start + 1, end);
  }
  return table;
}

// 取 anchor 处 style={[...]} 数组内文本
function styleArrayInner(fileSrc: string, anchor: string, anchorAfter = false): string {
  const clean = stripComments(fileSrc);
  const at = clean.indexOf(anchor);
  expect(at).toBeGreaterThanOrEqual(0);
  const start = anchorAfter
    ? clean.indexOf("style={[", at)
    : clean.lastIndexOf("style={[", at);
  expect(start).toBeGreaterThanOrEqual(0);
  const open = clean.indexOf("[", start);
  let depth = 0;
  for (let i = open; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      const q = ch;
      i++;
      while (i < clean.length && clean[i] !== q) { if (clean[i] === "\\") i++; i++; }
    } else if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) return clean.slice(open + 1, i);
    }
  }
  throw new Error(`style array not closed near ${anchor}`);
}

// 顶层逗号拆样式数组条目
function splitEntries(inner: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      const q = ch;
      cur += ch; i++;
      while (i < inner.length && inner[i] !== q) { cur += inner[i]; if (inner[i] === "\\") { i++; cur += inner[i] || ""; } i++; }
      cur += inner[i] || "";
      continue;
    }
    if ("{[( ".includes(ch) && "{[(".includes(ch)) depth++;
    else if ("}])".includes(ch)) depth--;
    if (ch === "," && depth === 0) { out.push(cur); cur = ""; }
    else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out.map((e) => e.trim()).filter(Boolean);
}

type State = Record<string, boolean>;
// const 定义表（守卫变量展开用）
function constDefs(fileSrc: string): Record<string, string> {
  const defs: Record<string, string> = {};
  const re = /const\s+([A-Za-z_$][\w$]*)\s*=\s*([^;]+);/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(fileSrc)) !== null) defs[m[1]] = m[2].trim();
  return defs;
}

// 窗口派生方向变量：窗口横屏为必要条件（轮2 M1 修订：布局判定
// 须同时考虑意图，layoutLandscape = windowLandscape &&
// desiredLandscape 一类复合判定仍属窗口派生；只看意图
// desiredLandscape 或 window||desired 不算）。语义判定：表达式
// 在窗口竖屏时恒假、窗口横屏时可真（自由变量全枚举），且只含
// 布尔运算（比较/三元/函数调用不认，保守判非派生）。
function directionVars(fileSrc: string): Set<string> {
  const defs = constDefs(fileSrc);
  const derived = new Set<string>(["windowLandscape"]);
  const isWindowNecessary = (expr: string): boolean => {
    const e = expr
      .replace(/orient\.desired/g, "desiredLandscape")
      .replace(/orient\.landscape/g, "landscape")
      .replace(/orient\.pending/g, "pending")
      .replace(/windowWidth\s*>\s*windowHeight/g, "windowLandscape")
      .replace(/(?<![\w.])width\s*>\s*height(?![\w.])/g, "windowLandscape");
    if (!/^[!()&| \w]+$/.test(e)) return false;
    const ids = [...new Set(e.match(/[A-Za-z_$][\w$]*/g) || [])]
      .filter((id) => id !== "true" && id !== "false");
    const free = ids.filter((id) => !derived.has(id));
    if (free.length > 5) return false;
    let canBeTrueWhenWindow = false;
    for (let maskBits = 0; maskBits < (1 << free.length); maskBits++) {
      const assign: State = {};
      free.forEach((id, i) => { assign[id] = !!(maskBits & (1 << i)); });
      const whenPortrait: State = { ...assign };
      const whenLandscape: State = { ...assign };
      derived.forEach((id) => { whenPortrait[id] = false; whenLandscape[id] = true; });
      if (evalCond(e, whenPortrait, {}) !== false) return false;
      if (evalCond(e, whenLandscape, {}) === true) canBeTrueWhenWindow = true;
    }
    return canBeTrueWhenWindow;
  };
  for (let round = 0; round < 4; round++) {
    for (const [name, expr] of Object.entries(defs)) {
      if (!derived.has(name) && isWindowNecessary(expr)) derived.add(name);
    }
  }
  // windowLandscape 本身恒为窗口派生（定义即宽>高时由上式亦可得，
  // 此处预置是为复合判定枚举时作窗口真值锚点）；骨架 landscape
  // = width>height 经上式识别，不受预置影响。
  return derived;
}

// 布尔守卫求值：已知原子代入，未知标识符先按 const 定义展开一层；
// 仍无法判定返回 null（调用方保守处理）
function evalCond(cond: string, state: State, defs: Record<string, string>, depth = 0): boolean | null {
  let e = cond
    .replace(/windowWidth\s*>\s*windowHeight/g, String(!!state.landscape))
    .replace(/\bwidth\s*>\s*height\b/g, String(!!state.landscape))
    .replace(/orient\.landscape/g, String(!!state.landscape))
    .replace(/orient\.desired/g, String(!!state.desired))
    .replace(/orient\.pending/g, String(!!state.pending));
  const ids = e.match(/[A-Za-z_$][\w$]*/g) || [];
  for (const id of ids) {
    if (id === "true" || id === "false") continue;
    if (id in state) {
      e = e.replace(new RegExp(`\\b${id}\\b`, "g"), String(state[id]));
    } else if (depth < 2 && defs[id] && /^[!()&| \w.]+$/.test(defs[id])) {
      const v = evalCond(defs[id], state, defs, depth + 1);
      if (v === null) return null;
      e = e.replace(new RegExp(`\\b${id}\\b`, "g"), String(v));
    } else {
      return null;
    }
  }
  if (!/^[!()&| \t\ntruefals]+$/.test(e)) return null;
  // 递归下降：|| < && < ! < 原子
  const tokens = e.match(/true|false|&&|\|\||!|\(|\)/g) || [];
  let pos = 0;
  const parseOr = (): boolean => {
    let v = parseAnd();
    while (tokens[pos] === "||") { pos++; const r = parseAnd(); v = v || r; }
    return v;
  };
  const parseAnd = (): boolean => {
    let v = parseUnary();
    while (tokens[pos] === "&&") { pos++; const r = parseUnary(); v = v && r; }
    return v;
  };
  const parseUnary = (): boolean => {
    if (tokens[pos] === "!") { pos++; return !parseUnary(); }
    if (tokens[pos] === "(") { pos++; const v = parseOr(); pos++; return v; }
    return tokens[pos++] === "true";
  };
  const v = parseOr();
  return pos === tokens.length ? v : null;
}

// 条目在给定状态下是否生效（null=无法判定，保守视为生效）
function entryApplies(entry: string, state: State, defs: Record<string, string>): boolean {
  // 找三元 ?（排除 ?. 与 ??）
  let q = -1;
  let depth = 0;
  for (let i = 0; i < entry.length; i++) {
    const ch = entry[i];
    if ("{[( ".includes(ch) && "{[(".includes(ch)) depth++;
    else if ("}])".includes(ch)) depth--;
    else if (ch === "?" && depth === 0 && entry[i + 1] !== "." && entry[i + 1] !== "?") { q = i; break; }
  }
  if (q < 0) return true;
  const cond = entry.slice(0, q);
  // 匹配三元冒号
  let colon = -1;
  let nest = 0;
  depth = 0;
  for (let i = q + 1; i < entry.length; i++) {
    const ch = entry[i];
    if ("{[(".includes(ch)) depth++;
    else if ("}])".includes(ch)) depth--;
    else if (depth === 0 && ch === "?") nest++;
    else if (depth === 0 && ch === ":") {
      if (nest === 0) { colon = i; break; }
      nest--;
    }
  }
  if (colon < 0) return true;
  const trueBranch = entry.slice(q + 1, colon);
  const falseBranch = entry.slice(colon + 1);
  const hasStyle = (s: string) => /styles\.\w+|\{/.test(s) && !/^\s*null\s*$/.test(s);
  const condVal = evalCond(cond, state, defs);
  if (condVal === null) return hasStyle(trueBranch) || hasStyle(falseBranch);
  return hasStyle(condVal ? trueBranch : falseBranch);
}

// 给定状态下样式数组的合并文本（生效条目的样式体 + 内联对象）
function mergedStyleText(
  fileSrc: string, anchor: string, state: State, anchorAfter = false,
): string {
  const table = styleTable(fileSrc);
  const defs = constDefs(fileSrc);
  const entries = splitEntries(styleArrayInner(fileSrc, anchor, anchorAfter));
  const parts: string[] = [];
  for (const entry of entries) {
    if (!entryApplies(entry, state, defs)) continue;
    const refs = entry.match(/styles\.(\w+)/g) || [];
    for (const r of refs) {
      const name = r.slice("styles.".length);
      if (table[name] !== undefined) parts.push(table[name]);
    }
    // 内联对象部分（守卫文本本身不含样式键，aspectRatio 只可能来自内联）
    const inline = entry.match(/\{[^{}]*\}/g) || [];
    parts.push(...inline);
  }
  return parts.join("\n");
}

const FAILED_PORTRAIT: State = {
  error: true, failed: true, landscape: false,
  windowLandscape: false, layoutLandscape: false, desired: false, pending: false,
};
const LANDSCAPE: State = {
  error: false, failed: false, landscape: true,
  windowLandscape: true, layoutLandscape: true, desired: true, pending: false,
};
const PLAYING_PORTRAIT: State = {
  error: false, failed: false, landscape: false,
  windowLandscape: false, layoutLandscape: false, desired: false, pending: false,
};

const hasAspectKey = (merged: string) => /aspectRatio\s*:/.test(merged);
const fillsScreen = (merged: string) => {
  const widthFull = /width\s*:\s*["']100%["']/.test(merged) || /width\s*:\s*(windowWidth|width)\b/.test(merged);
  const heightFull = /height\s*:\s*["']100%["']/.test(merged) || /height\s*:\s*(windowHeight|height)\b/.test(merged);
  const flexGrow = /flex\s*:\s*1(?![\d.])/.test(merged) || /flexGrow\s*:\s*1(?![\d.])/.test(merged);
  const stretch = /alignSelf\s*:\s*["']stretch["']/.test(merged);
  return (widthFull && heightFull) || (flexGrow && stretch) || (flexGrow && widthFull);
};

// ---------- 1 失败态去比例 ----------
describe("B5-01 失败态videoZone不含aspectRatio（Player+骨架）", () => {
  it("Player失败竖屏合并样式无aspectRatio键（undefined覆盖不算解除）", () => {
    const merged = mergedStyleText(playerSrc, "styles.videoZone", FAILED_PORTRAIT);
    expect(hasAspectKey(merged)).toBe(false);
  });
  it("骨架失败竖屏合并样式无aspectRatio键", () => {
    const merged = mergedStyleText(
      skeletonSrc, 'testID="player-skeleton-video"', FAILED_PORTRAIT, true,
    );
    expect(hasAspectKey(merged)).toBe(false);
  });
});

// ---------- 2 横屏去比例+撑满 ----------
describe("B5-02 横屏videoZone不含aspectRatio且撑满（Player+骨架）", () => {
  it("Player横屏合并样式无aspectRatio键且尺寸撑满（拦flex:1+aspectRatio:undefined继承基比例）", () => {
    const merged = mergedStyleText(playerSrc, "styles.videoZone", LANDSCAPE);
    expect(hasAspectKey(merged)).toBe(false);
    expect(fillsScreen(merged)).toBe(true);
  });
  it("骨架横屏合并样式无aspectRatio键且尺寸撑满", () => {
    const merged = mergedStyleText(
      skeletonSrc, 'testID="player-skeleton-video"', LANDSCAPE, true,
    );
    expect(hasAspectKey(merged)).toBe(false);
    expect(fillsScreen(merged)).toBe(true);
  });
});

// ---------- 3 几何日志落定后记 ----------
describe("B5-03 横屏几何日志依赖窗口尺寸且仅窗口横屏时记", () => {
  const logEffects = () => {
    const clean = stripComments(playerSrc);
    const starts = new Set<number>();
    let idx = clean.indexOf("横屏几何");
    expect(idx).toBeGreaterThanOrEqual(0);
    const effects: { body: string; deps: string }[] = [];
    while (idx >= 0) {
      const start = clean.lastIndexOf("useEffect", idx);
      if (start >= 0 && !starts.has(start)) {
        starts.add(start);
        const depsMatch = /\},\s*\[([^\]]*)\]\s*\)/.exec(clean.slice(idx));
        const end = depsMatch ? idx + depsMatch.index + depsMatch[0].length : idx;
        effects.push({
          body: clean.slice(start, end),
          deps: depsMatch ? depsMatch[1] : "",
        });
      }
      idx = clean.indexOf("横屏几何", idx + 1);
    }
    return effects;
  };
  it("每个横屏几何日志effect依赖含windowWidth+windowHeight（窗口落定后重记）", () => {
    const effects = logEffects();
    expect(effects.length).toBeGreaterThanOrEqual(1);
    for (const e of effects) {
      expect(e.deps).toContain("windowWidth");
      expect(e.deps).toContain("windowHeight");
    }
  });
  it("每个横屏几何日志effect守卫以窗口横屏为准（不记竖屏快照）", () => {
    for (const e of logEffects()) {
      const beforeLog = e.body.slice(0, e.body.indexOf("logFeedback"));
      const guards = (beforeLog.match(/if\s*\([\s\S]*?\)\s*return/g) || []).join("\n");
      expect(/windowLandscape|windowWidth\s*>\s*windowHeight/.test(guards)).toBe(true);
    }
  });
});

// ---------- 4 布局方向以窗口为准+遮罩保持到落定 ----------
describe("B5-04 布局方向以窗口尺寸为准、遮罩保持到窗口落定", () => {
  it("Player渲染守卫（videoZone横屏样式+下方区显隐）用窗口派生方向变量", () => {
    const derived = directionVars(playerSrc);
    // videoZone 样式数组中横屏专属条目的守卫变量
    const entries = splitEntries(styleArrayInner(playerSrc, "styles.videoZone"));
    const defs = constDefs(playerSrc);
    const landscapeEntries = entries.filter(
      (e) => entryApplies(e, LANDSCAPE, defs) && !entryApplies(e, PLAYING_PORTRAIT, defs),
    );
    expect(landscapeEntries.length).toBeGreaterThanOrEqual(1);
    for (const e of landscapeEntries) {
      const guardVars = e.slice(0, e.indexOf("?")).match(/[A-Za-z_$][\w$]*/g) || [];
      expect(guardVars.some((v) => derived.has(v))).toBe(true);
    }
    // 下方区显隐守卫 {!X ? ( ... player-below-scroll
    const clean = stripComments(playerSrc);
    const belowAt = clean.indexOf('testID="player-below-scroll"');
    expect(belowAt).toBeGreaterThanOrEqual(0);
    const guards = [...clean.slice(0, belowAt).matchAll(/\{!(\w+)\s*\?\s*\(/g)];
    expect(guards.length).toBeGreaterThanOrEqual(1);
    expect(derived.has(guards[guards.length - 1][1])).toBe(true);
  });
  it("过渡遮罩条件除pending外含窗口未落定判定（窗口方向与目标不一致仍盖）", () => {
    const clean = stripComments(playerSrc);
    const at = clean.indexOf('testID="orientation-transition"');
    expect(at).toBeGreaterThanOrEqual(0);
    const before = clean.slice(Math.max(0, at - 800), at);
    const condMatch = /\{([^{}]*)\?\s*\(\s*$/.exec(before) ||
      /\{([^{}]*)\?\s*\(/.exec(before.slice(before.lastIndexOf("{")));
    expect(condMatch).not.toBeNull();
    let cond = (condMatch as RegExpExecArray)[1];
    // 条件是单个变量时展开其 const 定义
    const defs = constDefs(playerSrc);
    const single = cond.trim().match(/^([A-Za-z_$][\w$]*)$/);
    if (single && defs[single[1]]) cond = defs[single[1]];
    expect(/pending/.test(cond)).toBe(true);
    const derived = directionVars(playerSrc);
    const condVars = cond.match(/[A-Za-z_$][\w$]*/g) || [];
    const windowAware =
      condVars.some((v) => derived.has(v)) ||
      /windowWidth|windowHeight/.test(cond);
    expect(windowAware).toBe(true);
    expect(/!==|===/.test(cond)).toBe(true);
  });
  it("退横滚动恢复等窗口落定（依赖含窗口派生方向或窗口尺寸）", () => {
    const clean = stripComments(playerSrc);
    const at = clean.indexOf("belowScrollRef.current?.scrollTo");
    expect(at).toBeGreaterThanOrEqual(0);
    const depsMatch = /\},\s*\[([^\]]*)\]\s*\)/.exec(clean.slice(at));
    expect(depsMatch).not.toBeNull();
    const deps = (depsMatch as RegExpExecArray)[1];
    const derived = directionVars(playerSrc);
    const depVars = deps.match(/[A-Za-z_$][\w$]*/g) || [];
    expect(
      depVars.some((v) => derived.has(v)) ||
      /windowWidth|windowHeight/.test(deps),
    ).toBe(true);
  });
  it("回归：骨架布局方向已以窗口尺寸为准（width>height）", () => {
    expect(directionVars(skeletonSrc).has("landscape")).toBe(true);
  });
});

// ---------- 5 回归 ----------
describe("B5-05 回归：竖屏播放16/9与纯函数既有行为", () => {
  it("竖屏播放态Player与骨架仍16/9比例", () => {
    const F: any = require("../src/PlaybackFailure");
    expect(F.playerLayout.videoAspect).toBeCloseTo(16 / 9, 10);
    const playerMerged = mergedStyleText(playerSrc, "styles.videoZone", PLAYING_PORTRAIT);
    expect(playerMerged).toMatch(/aspectRatio\s*:\s*(playerLayout\.videoAspect|16\s*\/\s*9)/);
    const skeletonMerged = mergedStyleText(
      skeletonSrc, 'testID="player-skeleton-video"', PLAYING_PORTRAIT, true,
    );
    expect(skeletonMerged).toMatch(/aspectRatio\s*:\s*(playerLayout\.videoAspect|16\s*\/\s*9)/);
  });
  it("失败态minHeight扩高保留（Player+骨架，高度只由minHeight定）", () => {
    expect(mergedStyleText(playerSrc, "styles.videoZone", FAILED_PORTRAIT))
      .toContain("minHeight");
    expect(mergedStyleText(
      skeletonSrc, 'testID="player-skeleton-video"', FAILED_PORTRAIT, true,
    )).toContain("minHeight");
  });
  it("failureLayout两档/封顶/脏宽度既有行为", () => {
    const F: any = require("../src/PlaybackFailure");
    for (const w of [320, 388]) {
      const l = F.failureLayout(w, 1);
      expect(l.centered).toBe(true);
      expect(l.contentWidth).toBeLessThanOrEqual(w - 32);
      expect(l.buttonMaxWidth).toBeLessThanOrEqual(l.contentWidth);
    }
    expect(F.failureLayout(1000, 1).contentWidth).toBe(420);
    expect(F.failureLayout(0, 1).contentWidth).toBe(356);
    expect(F.failedContentHeight(1, 388)).toBe(200);
    expect(F.failedContentHeight(1.3, 320)).toBeGreaterThan(200);
  });
  it("landscapeVideoGeometry fit对称/fill零黑边既有行为", () => {
    const insets = { top: 0, left: 30, right: 0, bottom: 20 };
    const fit = G.landscapeVideoGeometry({ w: 837, h: 388, aspect: "fit", insets });
    expect(fit.contentFit).toBe("contain");
    expect(fit.leftBar).toBeCloseTo(fit.rightBar, 5);
    expect(fit.leftBar).toBeGreaterThan(0);
    expect(fit.videoW).toBeCloseTo(388 * 16 / 9, 5);
    const fill = G.landscapeVideoGeometry({ w: 837, h: 388, aspect: "fill", insets });
    expect(fill.contentFit).toBe("cover");
    expect(fill.leftBar + fill.rightBar + fill.topBar + fill.bottomBar).toBe(0);
  });
  it("landscapeVideoGeometry实测比例与窄窗既有行为", () => {
    const insets = { top: 0, left: 0, right: 0, bottom: 0 };
    const measured = G.landscapeVideoGeometry({
      w: 837, h: 388, videoAspect: 4 / 3, aspect: "fit", insets,
    });
    expect(measured.videoAspect).toBeCloseTo(4 / 3, 10);
    expect(measured.aspectAssumed).toBe(false);
    expect(measured.leftBar).toBeCloseTo(measured.rightBar, 5);
    const narrow = G.landscapeVideoGeometry({ w: 388, h: 837, aspect: "fit", insets });
    expect(narrow.videoW).toBe(388);
    expect(narrow.leftBar).toBe(0);
    expect(narrow.topBar).toBeCloseTo(narrow.bottomBar, 5);
  });
});
