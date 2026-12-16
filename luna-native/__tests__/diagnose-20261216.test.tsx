// QA 基线（2026-12-16，视频源管理页「网络诊断」；业务代码未实现，预期先红）。
// 只 QA 改用例，开发只改业务代码。断言即验收标准，不得降标：
// ① 入口：VideoSourcePage 新增「网络诊断」按钮（文案无括号、无计数后缀），
//    与「导出诊断报告」按钮并存；诊断全程无取消/停止按钮。
// ② 范围：测全部源，含未启用源、成人源（不受启停/成人过滤影响）。
// ③ 并发与串行：同时诊断的源 ≤4 且能跑满 4；同一源直连→代理串行，
//    直连成功也必须再测代理（强制单路由探测，两腿都测）；一个源占槽
//    直到两腿都落定，下一个源才进槽。
// ④ 单请求超时 8 秒：直连挂死满 8 秒才转代理腿，代理腿再挂 8 秒才落定
//    并显示超时/失败（假定时器验证，不靠真实等待）。
// ⑤ 结果：每源结果显示在其行下方文本中，含「直连」「代理」及各自
//    成功/失败/超时与耗时；单源失败不阻断其他源。
// ⑥ 导出：未诊断时「导出诊断报告」置灰（disabled）；诊断落定后可用，
//    经 Share 导出纯文本报告（非 JSON），含源名、完整 API 地址（不脱敏、
//    不截断）、直连/代理结果。未配代理时只测直连，报告注明代理未配置。
// ⑦ 原功能保留：添加/导入/导出/启停/编辑/删除/默认星标/默认与成人徽标。
// ⑧ 不污染：诊断不得写路由记忆（getSourceRoutes 不变、persist 不被调用、
//    luna-source-routes 不变），不得写熔断健康账（luna-source-health 不变）。
//    即不得走 fetchJsonViaProxy 竞速/记忆路径，必须强制单路由直发。
// ⑨ 不持久化：结果不写回源对象、不落盘（无诊断相关存储键）；重进页面
//    结果消失、导出重新置灰。
// 整改契约（2026-12-16 审查/UI验收，H1/M1/M2/M4/UI）：
// ⑩ H1 成功判定：200 不等于成功，必须读 body 且为 CMS 形状才算成功
//    （code=1 的 CMS 响应，或含 list/class 数组的响应；空 list/class
//    仍是合法 CMS 形状）。停放页/WAF 挑战页 HTML、错误 JSON
//    （如 code=0）、无关 JSON、空 body 一律判失败，UI 与导出报告同口径。
// ⑪ M1 单飞：同 tick 双击只跑一轮（不能只靠 disabled 属性，同 tick
//    第二击在重渲染前到达，须有 ref/全局守卫）；卸载重进后新一轮不得
//    与旧轮叠加突破并发 4（卸载 abort 旧轮、或全局单飞排队/拒绝均可，
//    但旧轮落定后必须能再跑一轮并导出）。
// ⑫ M2 诊断期间增删改源：二选一——(a) 入口禁用（disabled/
//    accessibilityState.disabled 落属性，含添加/编辑/删除，导入同理）；
//    或 (b) 允许变更但本轮结果整体作废（结果行消失、导出重新置灰，
//    不得把旧结果挂到新列表/新地址上、报告不得含已删源或缺新增源），
//    作废后可对新列表重新诊断。不得出现结果错位。
// ⑬ M4 异常不卡死：api 缺失/非字符串/非法 URL、body 读取挂死或抛错，
//    该腿落失败/超时、其他源照常、诊断最终落定（按钮恢复、导出可用、
//    不停留在「检测中」）。body 读取须纳入单腿 8 秒预算。
// ⑭ UI 状态：诊断中「网络诊断」按钮 disabled 且可见文案显示检测中/
//    诊断中（accessibilityLabel 须同步进度文案，见 ⑱），
//    落定后恢复可点与原文案；空源时诊断按钮 disabled（非死按钮）；
//    结果状态色：成功用主题绿（C.green #22C55E）、失败用主题红
//    （C.red #EF4444），两腿须可分别着色（拆行/嵌套 Text 均可）。
// ⑮ 复审残留 Medium（排队超时误判）：诊断腿在全局请求槽队列里排满
//    10 秒（QueueTimeoutError，请求根本未发出）时，结果 detail 必须含
//    「排队超时」、ms 必须为实际排队时长（约 10000），不得映射成
//    「超时 0ms」误导为源站超时；UI 结果行与导出报告同口径。
// UI 整改契约（2026-12-16，浅色对比度 + 诊断进度，先红）：
// ⑯ 浅色对比度 ≥4.5（WCAG AA，Lu 确认原型）：浅色下「网络诊断」按钮
//    文字为深蓝系（#005A8A 系：蓝通道最高、绿次之、红通道低），结果行
//    成功绿/失败红加粗（fontWeight ≥600，嵌套继承亦可）；结果行落在白卡
//    （lightTokens.surface #FFFFFF）上，成功/失败腿文字与结果行基色对
//    白卡对比度均须 ≥4.5——
//    现 C.green #22C55E 对白仅 2.28、C.red #EF4444 仅 3.76，浅色须用
//    更深的绿/红变体（深色仍守 ⑭ 的 #22C55E/#EF4444 精确值）；
//    「网络诊断」按钮文字对按钮底色有效对比度 ≥4.5，空闲与诊断中均然——
//    现诊断中整钮 opacity 0.5，白字/紫底（#FFFFFF/#7A3BFF，空闲 5.39）
//    叠到浅色页底 #F5F5F7 后有效对比度仅约 2.26，须改（去透明度/加深
//    底色/深色文字均可，只断言有效对比度，不断言具体色值）。可测口径：
//    读渲染树 Pressable 的 backgroundColor+opacity 与其 Text color，
//    按 opacity 叠到 lightTokens.bg 后算 WCAG 对比度（同 p1-guards 公式；
//    LinearGradient 被 jest mock 剥掉 colors，按钮底色以 Pressable 的
//    backgroundColor token 为准，同 p1-guards「品牌紫上白字」口径）。
// ⑰ 诊断中按钮显示 N/M 进度：可见文案含检测中/诊断中语义与「已完成源数/
//    总源数」（如「网络诊断中… 2/14」，等价文案可），N 随逐源落定递增
//    （0/M 起、每落定一源 +1），落定后恢复「网络诊断」且不再带 N/M；
//    进度文案走三语 i18n 键（同一 diag* 键三语齐全、含两个占位符，
//    zh-CN/zh-TW/en 渲染均显 N/M，不得把占位符字面量渲染出来）。
// ⑱ 代码审查 Medium M1（读屏进度，须修）：诊断中按钮 accessibilityLabel
//    须与可见进度文案同步（含 N/M、随逐源落定更新），不得恒为
//    「网络诊断」让读屏听不到进度；未诊断/完成后 label 恢复「网络诊断」。
// 接缝约定（开发按此实现，用例按此断言）：
// - 按钮 accessibilityLabel 与可见文案同为「网络诊断」/「导出诊断报告」
//   （诊断中同为进度文案，见 ⑱）。
// - 探测 URL 以源 api 为基址（api 本身或 api + CMS 查询参数均可）；
//   代理腿走既有形态 {通用代理}/proxy?url=<encodeURIComponent(探测URL)>，
//   通用代理取当前 networkProxy.general（harness 经 setProxyBases 注入）。
// - 置灰用 Pressable disabled 属性（accessibilityState.disabled 同步）。
// 性能：deferred 手工落定 + 条件等待，无固定 sleep；超时用假定时器。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Share, Text } from "react-native";
import { Harness } from "./harness";
import { VideoSourcePage } from "../src/Sources";
import { getSourceRoutes, setProxyBases, setSourceRoutes, withFetchSlot } from "../src/data";
import { I18N } from "../src/i18n";
import { lightTokens } from "../src/theme";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const PROXY = "https://proxy.example.com";
const realFetch = (globalThis as any).fetch;

const okRes = () => ({
  ok: true,
  status: 200,
  json: async () => ({ list: [], class: [] }),
  text: async () => JSON.stringify({ list: [], class: [] }),
});
const failRes = (status = 500) => ({
  ok: false,
  status,
  json: async () => ({}),
  text: async () => "error",
});
// 任意 body 的响应：json() 与真实 fetch 一致，非 JSON body 时抛错
const bodyRes = (body: string, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => JSON.parse(body),
  text: async () => body,
});
const cmsRes = (obj: any) => bodyRes(JSON.stringify(obj));

const src = (id: string, name: string, api: string, extra: any = {}) => ({
  id, name, api, enabled: true, ...extra,
});

// ---- fetch 记录层：原始 URL 全量记录，在途数统计，规则由各用例注入 ----
let rawCalls: string[] = [];
let inFlight = 0;
let maxInFlight = 0;
let rule: (raw: string, opts?: any) => any = () => okRes();

const fetchMock = jest.fn((url: string, opts?: any) => {
  const raw = String(url);
  rawCalls.push(raw);
  inFlight += 1;
  maxInFlight = Math.max(maxInFlight, inFlight);
  let result: any;
  try {
    result = rule(raw, opts);
  } catch (e) {
    result = Promise.reject(e);
  }
  const p = Promise.resolve(result);
  const dec = () => { inFlight -= 1; };
  p.then(dec, dec);
  return p;
});

const isProxyCall = (raw: string) => raw.startsWith(`${PROXY}/proxy?url=`);
const targetOf = (raw: string) =>
  isProxyCall(raw) ? decodeURIComponent(raw.split("/proxy?url=")[1]) : raw;
const callsFor = (api: string, viaProxy?: boolean) =>
  rawCalls.filter(
    (r) => targetOf(r).startsWith(api) && (viaProxy === undefined || isProxyCall(r) === viaProxy),
  );

// deferred：手工落定，竞速/并发断言不靠真实时钟；尊重 abort 信号
function deferred(opts?: any) {
  let resolve!: (v: any) => void;
  let reject!: (e: any) => void;
  const promise = new Promise<any>((res, rej) => { resolve = res; reject = rej; });
  if (opts?.signal) {
    const onAbort = () =>
      reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    if (opts.signal.aborted) onAbort();
    else opts.signal.addEventListener?.("abort", onAbort);
  }
  return { promise, resolve, reject };
}

// RNTL v14 无 UNSAFE_getAllByType：从 container 递归收集 Text 节点
// （同 home-search-baseline / visual-guard 口径），每节点一行、
// children 递归拼平（字符串/数字/嵌套元素），保持原逐 Text 语义
const flattenChildren = (c: any): string => {
  if (c === null || c === undefined || typeof c === "boolean") return "";
  if (typeof c === "string" || typeof c === "number") return String(c);
  if (Array.isArray(c)) return c.map(flattenChildren).join("");
  if (typeof c === "object") {
    if (c.props?.children !== undefined) return flattenChildren(c.props.children);
    if (Array.isArray(c.children)) return c.children.map(flattenChildren).join("");
  }
  return "";
};
const allTexts = (ui: any): string[] => {
  const out: string[] = [];
  const walk = (node: any) => {
    if (!node || typeof node !== "object") return;
    const typeName =
      typeof node.type === "string" ? node.type : node.type?.displayName || node.type?.name || "";
    if (node.type === Text || typeName === "Text") {
      out.push(flattenChildren(node.props?.children));
    }
    (node.children || []).forEach(walk);
  };
  walk(ui.container);
  return out;
};
const joinedText = (ui: any) => allTexts(ui).join("\n");

// Text 节点 + 展平后 style（状态色/字重断言用）；嵌套 Text 的
// color/fontWeight 按 RN 继承口径取有效值（外层结果行设字重、内层
// 腿 span 只设颜色的写法同样算加粗）
const flattenStyle = (s: any): any =>
  Array.isArray(s)
    ? Object.assign({}, ...s.map(flattenStyle))
    : s && typeof s === "object"
      ? s
      : {};
type TextNodeInfo = { text: string; color?: string; fontWeight?: string | number };
const allTextNodes = (ui: any): TextNodeInfo[] => {
  const out: TextNodeInfo[] = [];
  const walk = (node: any, inherited: { color?: string; fontWeight?: string | number }) => {
    if (!node || typeof node !== "object") return;
    const typeName =
      typeof node.type === "string" ? node.type : node.type?.displayName || node.type?.name || "";
    const isText = node.type === Text || typeName === "Text";
    const style = isText ? flattenStyle(node.props?.style) : {};
    const effective = isText
      ? {
          color: style.color ?? inherited.color,
          fontWeight: style.fontWeight ?? inherited.fontWeight,
        }
      : {};
    if (isText) {
      out.push({ text: flattenChildren(node.props?.children), ...effective });
    }
    (node.children || []).forEach((c: any) => walk(c, effective));
  };
  walk(ui.container, {});
  return out;
};
const isBoldWeight = (w: string | number | undefined): boolean =>
  w === "bold" || (w !== undefined && Number(w) >= 600);
// 单源时 UI 上某腿的判定（多源逐源判定走导出报告 sectionOutcome，避免行序耦合）
const legOutcome = (ui: any, leg: string) =>
  allTexts(ui)
    .join(" ")
    .match(new RegExp(`${leg}[^·]{0,24}?(成功|失败|超时)`))?.[1];
// 导出报告中某源某腿的判定：从源名处截取，先出现的该腿判定即其结果
const sectionOutcome = (message: string, name: string, leg: string) => {
  const start = message.indexOf(name);
  expect(start).toBeGreaterThanOrEqual(0);
  return message
    .slice(start + name.length)
    .match(new RegExp(`${leg}[^\\n]{0,24}?(成功|失败|超时)`))?.[1];
};
const isDisabled = (el: any): boolean =>
  el.props.disabled ?? el.props.accessibilityState?.disabled ?? false;

const exportBtn = (ui: any) => ui.getByLabelText("导出诊断报告");
const exportDisabled = (ui: any): boolean => {
  const el = exportBtn(ui);
  const d = el.props.disabled ?? el.props.accessibilityState?.disabled;
  expect(typeof d).toBe("boolean");
  return d;
};
const pressDiagnose = async (ui: any) => {
  await fireEvent.press(ui.getByLabelText("网络诊断"));
};
// 诊断按钮：accessibilityLabel 可保留「网络诊断」或同步为检测中/诊断中
// （含 ⑰ 进度后缀「… N/M」与三语等价文案，故只锚定词首）
const diagnoseBtn = (ui: any) =>
  ui.getByLabelText(
    /^(网络诊断|網絡診斷|Network diagnostics|检测中|檢測中|诊断中|診斷中|Testing|Diagnosing)/,
  );
const diagnoseDisabled = (ui: any): boolean => {
  const d = diagnoseBtn(ui).props.disabled ?? diagnoseBtn(ui).props.accessibilityState?.disabled;
  expect(typeof d).toBe("boolean");
  return d;
};
const btnText = (el: any): string => {
  const c = typeof el.props.children === "function"
    ? el.props.children({ pressed: false })
    : el.props.children;
  return flattenChildren(c);
};
// 排空 deferred 在途请求（逐腿落定会新增代理腿，循环至无在途）
const drainPending = async (pending: Array<{ resolve: (v: any) => void }>) => {
  for (let i = 0; i < 40; i++) {
    if (pending.length === 0) {
      await act(async () => {});
      if (pending.length === 0) break;
    }
    pending.splice(0).forEach((p) => p.resolve(okRes()));
    await act(async () => {});
  }
};
// 诊断落定 = 导出按钮由置灰变可用（条件等待，不固定 sleep）
const waitDiagnosed = async (ui: any) => {
  await waitFor(() => expect(exportDisabled(ui)).toBe(false), { timeout: 3000 });
};

const renderPage = (sources: any[], proxy: string = PROXY, extra: any = {}) =>
  render(
    <Harness
      initial={{
        videoSources: sources,
        networkProxy: { general: proxy, hls: "", auth: false },
        ...extra,
      }}
    >
      {(ctx) => <VideoSourcePage ctx={ctx} />}
    </Harness>,
  );

// ---- ⑯ 对比度工具（WCAG 公式同 p1-guards）：解析 hex/rgb(a)，
// opacity 叠到页底后算有效对比度 ----
type RGB = [number, number, number];
const parseColor = (c: string): { rgb: RGB; alpha: number } => {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c.trim());
  if (hex) {
    const h = hex[1].length === 3 ? hex[1].split("").map((x) => x + x).join("") : hex[1];
    return {
      rgb: [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB,
      alpha: 1,
    };
  }
  const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/]\s*([\d.]+%?))?\s*\)$/i.exec(c.trim());
  if (m) {
    const a = m[4] === undefined ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    return { rgb: [Number(m[1]), Number(m[2]), Number(m[3])], alpha: a };
  }
  throw new Error(`无法解析颜色: ${c}`);
};
const blendOver = (fg: RGB, alpha: number, bg: RGB): RGB =>
  fg.map((v, i) => alpha * v + (1 - alpha) * bg[i]) as RGB;
const luminanceRgb = (rgb: RGB) => {
  const f = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
};
const contrastRgb = (a: RGB, b: RGB) => {
  const [l1, l2] = [luminanceRgb(a), luminanceRgb(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
};
// 文字色对底色的对比度（无透明度叠加；结果行对白卡用）
const contrastOf = (fg: string, bg: string) => {
  const f = parseColor(fg);
  const b = parseColor(bg).rgb;
  return contrastRgb(blendOver(f.rgb, f.alpha, b), b);
};
// 诊断按钮节点与其可见文案 Text（浅色文字色/对比度断言用）
const diagnoseBtnNode = (ui: any): any => {
  let btn: any = null;
  const findBtn = (node: any) => {
    if (!node || typeof node !== "object" || btn) return;
    if (/^(网络诊断|網絡診斷|Network diagnostics|检测中|檢測中|诊断中|診斷中|Testing|Diagnosing)/.test(
      String(node.props?.accessibilityLabel ?? ""),
    )) {
      btn = node;
      return;
    }
    (node.children || []).forEach(findBtn);
  };
  findBtn(ui.container);
  expect(btn).not.toBeNull();
  return btn;
};
const diagnoseBtnLabel = (ui: any): TextNodeInfo => {
  const texts: TextNodeInfo[] = [];
  const collect = (node: any) => {
    if (!node || typeof node !== "object") return;
    const typeName =
      typeof node.type === "string" ? node.type : node.type?.displayName || node.type?.name || "";
    if (node.type === Text || typeName === "Text") {
      const style = flattenStyle(node.props?.style);
      texts.push({
        text: flattenChildren(node.props?.children),
        color: style.color,
        fontWeight: style.fontWeight,
      });
    }
    (node.children || []).forEach(collect);
  };
  collect(diagnoseBtnNode(ui));
  const label = texts.find((t) => t.text.trim().length > 0);
  expect(label).toBeDefined();
  return label!;
};
// 诊断按钮有效对比度：读渲染树中按钮节点的 backgroundColor/opacity
// 与其内 Text 的 color，整钮 opacity 叠到浅色页底后计算
const diagnoseBtnContrast = (ui: any): number => {
  const btn = diagnoseBtnNode(ui);
  const style = flattenStyle(btn.props?.style);
  const opacity = typeof style.opacity === "number" ? style.opacity : 1;
  const label = diagnoseBtnLabel(ui);
  const pageBg = parseColor(lightTokens.bg).rgb;
  const bgParsed = parseColor(style.backgroundColor ?? lightTokens.bg);
  const effBg = blendOver(bgParsed.rgb, opacity * bgParsed.alpha, pageBg);
  const fgParsed = parseColor(label!.color ?? "#000000");
  const effFg = blendOver(fgParsed.rgb, opacity * fgParsed.alpha, pageBg);
  return contrastRgb(effFg, effBg);
};

beforeEach(async () => {
  await AsyncStorage.clear();
  rawCalls = [];
  inFlight = 0;
  maxInFlight = 0;
  rule = () => okRes();
  fetchMock.mockClear();
  (globalThis as any).fetch = fetchMock;
  setProxyBases(PROXY, "");
});
afterEach(async () => {
  jest.restoreAllMocks();
  jest.useRealTimers();
  (globalThis as any).fetch = realFetch;
  setProxyBases("", "");
  setSourceRoutes({}, undefined);
  // 显式卸载全部挂载树（同 logic/interaction-baseline 口径）：不等
  // auto-cleanup 时序，避免上一例 Harness 的 persist effect 在
  // 下一例 AsyncStorage.clear() 之后回写造成状态泄漏
  await act(async () => { cleanup(); });
});

describe("网络诊断入口与导出置灰", () => {
  it("「网络诊断」按钮存在且文案无括号；未诊断时导出置灰；无取消按钮", async () => {
    const ui = await renderPage([
      src("v1", "甲源", "https://a.example.com/api", { isDefault: true }),
      src("v2", "乙源", "https://b.example.com/api", { enabled: false }),
    ]);
    ui.getByLabelText("网络诊断");
    ui.getByText("网络诊断");
    // 无括号文案：不得出现「网络诊断（…）」/「网络诊断(…)」形态
    expect(joinedText(ui)).not.toMatch(/网络诊断\s*[（(]/);
    expect(diagnoseDisabled(ui)).toBe(false);
    expect(exportDisabled(ui)).toBe(true);
    expect(ui.queryByText(/取消诊断|停止诊断/)).toBeNull();
    expect(ui.queryByLabelText(/取消诊断|停止诊断/)).toBeNull();
    // 未点诊断前不得发任何探测请求
    expect(rawCalls).toHaveLength(0);
  });

  it("空源列表：诊断按钮 disabled（非死按钮），不发请求，导出保持置灰", async () => {
    const ui = await renderPage([]);
    ui.getByText("暂无视频源");
    expect(diagnoseDisabled(ui)).toBe(true);
    await pressDiagnose(ui);
    expect(rawCalls).toHaveLength(0);
    expect(exportDisabled(ui)).toBe(true);
  });
});

describe("诊断范围与结果显示", () => {
  it("全部源被测：含未启用与成人源；每源直连+代理各一次；结果行显示成败", async () => {
    const a = src("v1", "甲源", "https://a.example.com/api", { isDefault: true });
    const b = src("v2", "乙源", "https://b.example.com/api", { enabled: false });
    const c = src("v3", "丙源", "https://c.example.com/api", { isAdult: true });
    // 乙源直连失败、代理成功；其余两腿都成功
    rule = (raw) => {
      if (!isProxyCall(raw) && targetOf(raw).startsWith(b.api)) throw new Error("offline");
      return okRes();
    };
    const ui = await renderPage([a, b, c]);
    await pressDiagnose(ui);
    await waitDiagnosed(ui);
    for (const s of [a, b, c]) {
      expect(callsFor(s.api, false)).toHaveLength(1);
      expect(callsFor(s.api, true)).toHaveLength(1);
      ui.getByText(s.name);
    }
    expect(rawCalls).toHaveLength(6);
    const text = joinedText(ui);
    // 每源结果文本含直连/代理与成败（行下方显示）
    expect(text).toMatch(/直连/);
    expect(text).toMatch(/代理/);
    expect(text).toMatch(/成功/);
    expect(text).toMatch(/失败|超时/);
    const resultLines = allTexts(ui).filter((t) => /直连|代理/.test(t));
    expect(resultLines.length).toBeGreaterThanOrEqual(3);
  });

  it("单源两腿全失败不阻断其他源；导出仍可用", async () => {
    const bad = src("v1", "坏源", "https://bad.example.com/api");
    const good = src("v2", "好源", "https://good.example.com/api");
    rule = (raw) => (targetOf(raw).startsWith(bad.api) ? failRes(503) : okRes());
    const ui = await renderPage([bad, good]);
    await pressDiagnose(ui);
    await waitDiagnosed(ui);
    expect(callsFor(bad.api)).toHaveLength(2);
    expect(callsFor(good.api)).toHaveLength(2);
    const text = joinedText(ui);
    expect(text).toMatch(/失败|超时|503/);
    expect(text).toMatch(/成功/);
  });

  it("未配代理：只测直连，不发代理请求，报告注明代理未配置", async () => {
    const share = jest.spyOn(Share, "share").mockResolvedValue({ action: "sharedAction" } as any);
    const a = src("v1", "甲源", "https://a.example.com/api");
    const ui = await renderPage([a], "");
    setProxyBases("", "");
    await pressDiagnose(ui);
    await waitDiagnosed(ui);
    expect(callsFor(a.api, false)).toHaveLength(1);
    expect(rawCalls.some((r) => r.includes("/proxy?url="))).toBe(false);
    expect(rawCalls.some((r) => r.includes("undefined"))).toBe(false);
    await fireEvent.press(exportBtn(ui));
    await waitFor(() => expect(share).toHaveBeenCalled());
    const message = (share.mock.calls.at(-1) as any)[0].message as string;
    expect(message).toMatch(/代理.*(未配置|未设置|无代理|未启用)/);
  });
});

describe("并发与串行", () => {
  it("并发上限 4 且跑满 4；源占槽至两腿落定才放行下一源；全程无取消按钮", async () => {
    const sources = [1, 2, 3, 4, 5, 6].map((n) =>
      src(`v${n}`, `源${n}`, `https://s${n}.example.com/api`),
    );
    const pending: Array<{ raw: string; resolve: (v: any) => void }> = [];
    rule = (raw, opts) => {
      const d = deferred(opts);
      pending.push({ raw, resolve: d.resolve });
      return d.promise;
    };
    const ui = await renderPage(sources);
    await pressDiagnose(ui);
    // 先行恰好 4 个源的直连腿
    await waitFor(() => expect(rawCalls).toHaveLength(4));
    expect(rawCalls.every((r) => !isProxyCall(r))).toBe(true);
    expect(new Set(rawCalls.map((r) => targetOf(r).split("/api")[0])).size).toBe(4);
    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(ui.queryByText(/取消诊断|停止诊断/)).toBeNull();
    expect(exportDisabled(ui)).toBe(true);
    // 放行第一个源的直连：应转入它自己的代理腿，源5 不得提前进槽
    const firstApi = sources.find((s) => targetOf(pending[0].raw).startsWith(s.api))!;
    pending[0].resolve(okRes());
    await waitFor(() => expect(callsFor(firstApi.api, true)).toHaveLength(1));
    expect(rawCalls).toHaveLength(5);
    expect(callsFor(sources[4].api)).toHaveLength(0);
    expect(callsFor(sources[5].api)).toHaveLength(0);
    // 放行其代理腿：槽位释放，源5 直连进槽
    const proxyPending = pending.find((p) => isProxyCall(p.raw))!;
    proxyPending.resolve(okRes());
    await waitFor(() => expect(callsFor(sources[4].api, false)).toHaveLength(1));
    // 排空其余在途请求直至诊断落定
    for (let i = 0; i < 30 && exportDisabled(ui); i++) {
      pending.splice(0).forEach((p) => p.resolve(okRes()));
      await act(async () => {});
    }
    await waitDiagnosed(ui);
    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(rawCalls).toHaveLength(12);
    for (const s of sources) {
      expect(callsFor(s.api, false)).toHaveLength(1);
      expect(callsFor(s.api, true)).toHaveLength(1);
    }
  });

  it("同源直连→代理串行：直连未落定不发代理；直连成功仍测代理", async () => {
    const a = src("v1", "甲源", "https://a.example.com/api");
    const legs: Array<ReturnType<typeof deferred>> = [];
    rule = (_raw, opts) => {
      const d = deferred(opts);
      legs.push(d);
      return d.promise;
    };
    const ui = await renderPage([a]);
    await pressDiagnose(ui);
    await waitFor(() => expect(rawCalls).toHaveLength(1));
    expect(isProxyCall(rawCalls[0])).toBe(false);
    // 直连落定前代理腿不得出现（串行，非竞速双发）
    await act(async () => {});
    expect(rawCalls).toHaveLength(1);
    legs[0].resolve(okRes());
    await waitFor(() => expect(rawCalls).toHaveLength(2));
    expect(isProxyCall(rawCalls[1])).toBe(true);
    expect(targetOf(rawCalls[1]).startsWith(a.api)).toBe(true);
    legs[1].reject(new Error("proxy down"));
    await waitDiagnosed(ui);
    const text = joinedText(ui);
    expect(text).toMatch(/直连/);
    expect(text).toMatch(/代理/);
    expect(text).toMatch(/成功/);
    expect(text).toMatch(/失败|超时/);
  });

  it("单请求 8 秒超时：直连满 8 秒转代理，代理再满 8 秒落定显示超时", async () => {
    const a = src("v1", "甲源", "https://a.example.com/api");
    rule = (_raw, opts) => deferred(opts).promise; // 两腿都挂死，靠超时 abort
    const ui = await renderPage([a]);
    jest.useFakeTimers();
    try {
      await act(async () => {
        fireEvent.press(ui.getByLabelText("网络诊断"));
      });
      await act(async () => {});
      expect(rawCalls).toHaveLength(1);
      expect(isProxyCall(rawCalls[0])).toBe(false);
      // 7.999 秒：直连腿未超时，代理腿不得提前
      await jest.advanceTimersByTimeAsync(7999);
      expect(rawCalls).toHaveLength(1);
      // 满 8 秒：直连超时，转代理腿
      await jest.advanceTimersByTimeAsync(1);
      expect(rawCalls).toHaveLength(2);
      expect(isProxyCall(rawCalls[1])).toBe(true);
      expect(exportDisabled(ui)).toBe(true);
      // 代理腿再挂 7.999 秒仍未落定
      await jest.advanceTimersByTimeAsync(7999);
      expect(exportDisabled(ui)).toBe(true);
      // 满 8 秒：落定，显示超时/失败，导出可用
      await jest.advanceTimersByTimeAsync(1);
      await act(async () => {});
      expect(exportDisabled(ui)).toBe(false);
      expect(joinedText(ui)).toMatch(/超时|失败/);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("导出诊断报告", () => {
  it("置灰→诊断后可用；纯文本报告含完整地址不脱敏与两腿结果", async () => {
    const share = jest.spyOn(Share, "share").mockResolvedValue({ action: "sharedAction" } as any);
    const longApi = "https://very-long-host.example.com/api.php/provide/vod/from/long/path";
    const a = src("v1", "甲源", longApi, { isDefault: true });
    const b = src("v2", "乙源", "https://b.example.com/api", { enabled: false });
    rule = (raw) => {
      if (!isProxyCall(raw) && targetOf(raw).startsWith(b.api)) throw new Error("offline");
      return okRes();
    };
    const ui = await renderPage([a, b]);
    expect(exportDisabled(ui)).toBe(true);
    await pressDiagnose(ui);
    await waitDiagnosed(ui);
    await fireEvent.press(exportBtn(ui));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    const message = (share.mock.calls.at(-1) as any)[0].message as string;
    expect(typeof message).toBe("string");
    // 纯文本而非 JSON
    expect(message.trim().startsWith("{")).toBe(false);
    expect(message.trim().startsWith("[")).toBe(false);
    // 完整地址不脱敏：长地址全文出现（行内短显的截断形态不算）
    expect(message).toContain(longApi);
    expect(message).toContain(b.api);
    expect(message).toContain("甲源");
    expect(message).toContain("乙源");
    expect(message).toMatch(/直连/);
    expect(message).toMatch(/代理/);
    expect(message).toMatch(/成功/);
    expect(message).toMatch(/失败|超时/);
  });
});

describe("不污染路由记忆/熔断与不持久化", () => {
  it("诊断失败不改路由记忆、不调用 persist、不写熔断健康账", async () => {
    const a = src("v1", "甲源", "https://a.example.com/api");
    const b = src("v2", "乙源", "https://b.example.com/api");
    const seedRoutes = {
      "https://a.example.com/api": { route: "proxy" as const, at: Date.now() },
    };
    const persist = jest.fn(async () => {});
    setSourceRoutes(seedRoutes, persist);
    const healthSeed = JSON.stringify({
      [a.api]: { fails: 1, lastFailAt: Date.now() - 60000 },
    });
    const routesSeed = JSON.stringify(seedRoutes);
    await AsyncStorage.setItem("luna-source-health", healthSeed);
    await AsyncStorage.setItem("luna-source-routes", routesSeed);
    // 甲源代理腿失败、乙源两腿全失败：正常路径下会清记忆/记熔断，诊断不得
    rule = (raw) => {
      if (targetOf(raw).startsWith(b.api)) throw new Error("offline");
      if (isProxyCall(raw)) throw new Error("proxy down");
      return okRes();
    };
    const ui = await renderPage([a, b]);
    await pressDiagnose(ui);
    await waitDiagnosed(ui);
    expect(getSourceRoutes()).toEqual(seedRoutes);
    expect(persist).not.toHaveBeenCalled();
    expect(await AsyncStorage.getItem("luna-source-health")).toBe(healthSeed);
    expect(await AsyncStorage.getItem("luna-source-routes")).toBe(routesSeed);
  });

  it("结果不写回源对象、不落盘；重进页面结果消失且导出重新置灰", async () => {
    const a = src("v1", "甲源", "https://a.example.com/api", { isDefault: true });
    const ui = await renderPage([a]);
    await pressDiagnose(ui);
    await waitDiagnosed(ui);
    expect(joinedText(ui)).toMatch(/直连/);
    // 落盘的源列表与原对象完全一致，无诊断字段
    await waitFor(async () => {
      const saved = JSON.parse((await AsyncStorage.getItem("luna-video-sources")) || "[]");
      expect(saved).toEqual([a]);
    });
    const keys = await AsyncStorage.getAllKeys();
    expect(keys.some((k) => /diagnos|诊断/i.test(k))).toBe(false);
    // 重进页面（全新挂载）：结果不恢复
    // RNTL v14 unmount 是 async：必须 await，否则 pending act 泄漏到
    // 下一用例、其 render 不 flush（「默认」徽标找不到，单独跑却过）
    await ui.unmount();
    const ui2 = await renderPage([a]);
    expect(exportDisabled(ui2)).toBe(true);
    expect(joinedText(ui2)).not.toMatch(/直连.*(成功|失败|超时)/);
  });
});

describe("原有功能保留", () => {
  it("添加/导入/导出/启停/编辑/删除/默认星标/徽标全保留且可操作", async () => {
    const share = jest.spyOn(Share, "share").mockResolvedValue({ action: "sharedAction" } as any);
    const ui = await renderPage([
      src("v1", "甲源", "https://a.example.com/api", { isDefault: true, isAdult: true }),
      src("v2", "乙源", "https://b.example.com/api", { enabled: false }),
    ]);
    // 徽标
    ui.getByText("默认");
    ui.getByText("成人");
    // 操作入口齐全
    ui.getByLabelText("添加视频源");
    ui.getByLabelText("导入");
    ui.getByLabelText("导出");
    expect(ui.getAllByLabelText("设为默认")).toHaveLength(2);
    expect(ui.getAllByLabelText("编辑视频源")).toHaveLength(2);
    expect(ui.getAllByLabelText("删除视频源")).toHaveLength(2);
    ui.getByLabelText("启用 甲源");
    ui.getByLabelText("启用 乙源");
    // 导出（源 JSON，非诊断报告）
    await fireEvent.press(ui.getByLabelText("导出"));
    await waitFor(() =>
      expect(share).toHaveBeenCalledWith({
        message: expect.stringContaining("甲源"),
      }),
    );
    // 默认星标：乙源设为默认
    await fireEvent.press(ui.getAllByLabelText("设为默认")[1]);
    ui.getByText("已设为默认源");
    expect(ui.getAllByText("默认")).toHaveLength(1);
    // 启停：启用乙源
    await fireEvent(ui.getByLabelText("启用 乙源"), "valueChange", true);
    // 编辑：打开甲源编辑弹窗后关闭
    await fireEvent.press(ui.getAllByLabelText("编辑视频源")[0]);
    ui.getByLabelText("源名称");
    await fireEvent.press(ui.getAllByLabelText("关闭").at(-1)!);
    // 删除：打开确认后取消，源保留
    await fireEvent.press(ui.getAllByLabelText("删除视频源")[1]);
    await fireEvent.press(ui.getByLabelText("取消"));
    ui.getByText("乙源");
    // 添加：打开弹窗后关闭
    await fireEvent.press(ui.getByLabelText("添加视频源"));
    ui.getByLabelText("源名称");
    await fireEvent.press(ui.getAllByLabelText("关闭").at(-1)!);
    // 导入：打开弹窗后关闭
    await fireEvent.press(ui.getByLabelText("导入"));
    ui.getByLabelText("导入 JSON");
    await fireEvent.press(ui.getAllByLabelText("关闭").at(-1)!);
  });
});

describe("整改 H1：200 必须读 body 且为 CMS 形状才算成功", () => {
  it("停放页/WAF HTML、错误 JSON、无关 JSON、空 body 判失败（UI 与报告同口径）", async () => {
    const share = jest.spyOn(Share, "share").mockResolvedValue({ action: "sharedAction" } as any);
    const a = src("v1", "甲源", "https://a.example.com/api");
    const b = src("v2", "乙源", "https://b.example.com/api");
    const c = src("v3", "丙源", "https://c.example.com/api");
    const parked = "<!doctype html><html><title>Domain for sale</title><body>parked</body></html>";
    const waf = "<html><head><title>Just a moment...</title></head><body>Checking your browser</body></html>";
    rule = (raw) => {
      const target = targetOf(raw);
      const via = isProxyCall(raw);
      if (target.startsWith(a.api)) return via ? cmsRes({ code: 1, list: [], class: [] }) : bodyRes(parked);
      if (target.startsWith(b.api)) return via ? bodyRes("") : cmsRes({ code: 0, msg: "接口不存在" });
      return via ? bodyRes(waf) : cmsRes({ hello: "world" });
    };
    const ui = await renderPage([a, b, c]);
    await pressDiagnose(ui);
    await waitDiagnosed(ui);
    expect(rawCalls).toHaveLength(6);
    expect(joinedText(ui)).toMatch(/失败/);
    await fireEvent.press(exportBtn(ui));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    const message = (share.mock.calls.at(-1) as any)[0].message as string;
    // 只有甲源代理腿是真 CMS，其余五腿 200 也必须判失败，不得误报成功
    expect(sectionOutcome(message, "甲源", "直连")).toBe("失败");
    expect(sectionOutcome(message, "甲源", "代理")).toBe("成功");
    expect(sectionOutcome(message, "乙源", "直连")).toBe("失败");
    expect(sectionOutcome(message, "乙源", "代理")).toBe("失败");
    expect(sectionOutcome(message, "丙源", "直连")).toBe("失败");
    expect(sectionOutcome(message, "丙源", "代理")).toBe("失败");
  });

  it("CMS 形状判成功：code=1 带 list/class、空 list/class 均成功", async () => {
    const share = jest.spyOn(Share, "share").mockResolvedValue({ action: "sharedAction" } as any);
    const a = src("v1", "甲源", "https://a.example.com/api");
    const b = src("v2", "乙源", "https://b.example.com/api");
    const c = src("v3", "丙源", "https://c.example.com/api");
    rule = (raw) => {
      const target = targetOf(raw);
      if (target.startsWith(a.api)) {
        return cmsRes({
          code: 1, msg: "数据列表", page: 1, pagecount: 1, total: 1,
          list: [{ vod_id: 1, vod_name: "示例片" }],
          class: [{ type_id: 1, type_name: "电影" }],
        });
      }
      if (target.startsWith(b.api)) return cmsRes({ list: [], class: [] });
      return cmsRes({ code: 1, list: [], class: [{ type_id: 2, type_name: "电视剧" }] });
    };
    const ui = await renderPage([a, b, c]);
    await pressDiagnose(ui);
    await waitDiagnosed(ui);
    await fireEvent.press(exportBtn(ui));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    const message = (share.mock.calls.at(-1) as any)[0].message as string;
    for (const name of ["甲源", "乙源", "丙源"]) {
      expect(sectionOutcome(message, name, "直连")).toBe("成功");
      expect(sectionOutcome(message, name, "代理")).toBe("成功");
    }
    expect(joinedText(ui)).not.toMatch(/失败/);
  });
});

describe("整改 M1：单飞（双击/卸载重进不叠跑）", () => {
  it("同 tick 双击只跑一轮：并发不突破 4，总请求恰一轮", async () => {
    const sources = [1, 2, 3, 4, 5, 6].map((n) =>
      src(`v${n}`, `源${n}`, `https://s${n}.example.com/api`),
    );
    const pending: Array<{ resolve: (v: any) => void }> = [];
    rule = (_raw, opts) => {
      const d = deferred(opts);
      pending.push({ resolve: d.resolve });
      return d.promise;
    };
    const ui = await renderPage(sources);
    const btn = diagnoseBtn(ui);
    // 同 tick 连击：第二击在重渲染/disabled 生效前到达，守卫必须挡住
    await act(async () => {
      fireEvent.press(btn);
      fireEvent.press(btn);
    });
    await waitFor(() => expect(rawCalls.length).toBeGreaterThanOrEqual(4));
    expect(rawCalls).toHaveLength(4);
    expect(maxInFlight).toBeLessThanOrEqual(4);
    await drainPending(pending);
    await waitDiagnosed(ui);
    expect(rawCalls).toHaveLength(12);
    expect(maxInFlight).toBeLessThanOrEqual(4);
  });

  it("诊断中卸载重进再点：不与旧轮叠加突破并发 4，旧轮落定后可完成一轮", async () => {
    const sources = [1, 2, 3, 4, 5, 6].map((n) =>
      src(`v${n}`, `源${n}`, `https://s${n}.example.com/api`),
    );
    const pending: Array<{ resolve: (v: any) => void }> = [];
    rule = (_raw, opts) => {
      const d = deferred(opts);
      pending.push({ resolve: d.resolve });
      return d.promise;
    };
    const ui = await renderPage(sources);
    await pressDiagnose(ui);
    await waitFor(() => expect(rawCalls).toHaveLength(4));
    await ui.unmount();
    const ui2 = await renderPage(sources);
    // 全局单飞时按钮应 disabled；未 disabled 则点它也不得叠跑
    if (!isDisabled(diagnoseBtn(ui2))) await pressDiagnose(ui2);
    await act(async () => {});
    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(inFlight).toBeLessThanOrEqual(4);
    await drainPending(pending);
    await act(async () => {});
    // 旧轮被 abort/拒绝新轮时，落定后必须能再跑一轮（单飞名额已释放）
    if (exportDisabled(ui2)) {
      await pressDiagnose(ui2);
      await drainPending(pending);
    }
    await waitDiagnosed(ui2);
    expect(maxInFlight).toBeLessThanOrEqual(4);
  });
});

describe("整改 M2：诊断期间增删改源（禁用或结果作废，二选一）", () => {
  const startDeferred = async (sources: any[]) => {
    const pending: Array<{ resolve: (v: any) => void }> = [];
    rule = (_raw, opts) => {
      const d = deferred(opts);
      pending.push({ resolve: d.resolve });
      return d.promise;
    };
    const ui = await renderPage(sources);
    await pressDiagnose(ui);
    await waitFor(() => expect(rawCalls.length).toBeGreaterThanOrEqual(1));
    return { ui, pending };
  };
  // 作废口径的共同断言：无结果行、导出置灰、重新诊断对新列表可用
  const expectInvalidatedThenRediagnose = async (ui: any) => {
    await act(async () => {});
    expect(exportDisabled(ui)).toBe(true);
    expect(joinedText(ui)).not.toMatch(/直连\s*(成功|失败|超时)/);
    rule = () => okRes();
    await pressDiagnose(ui);
    await waitDiagnosed(ui);
  };

  it("删源：入口禁用则源保留且结果对应；允许删则结果作废、报告不含已删源", async () => {
    const share = jest.spyOn(Share, "share").mockResolvedValue({ action: "sharedAction" } as any);
    const a = src("v1", "甲源", "https://a.example.com/api");
    const b = src("v2", "乙源", "https://b.example.com/api");
    const { ui, pending } = await startDeferred([a, b]);
    const delBtn = ui.getAllByLabelText("删除视频源")[0];
    if (isDisabled(delBtn)) {
      ui.getByText("甲源");
      await drainPending(pending);
      await waitDiagnosed(ui);
      return;
    }
    await fireEvent.press(delBtn);
    await fireEvent.press(ui.getByLabelText("确认删除"));
    expect(ui.queryByText("甲源")).toBeNull();
    await drainPending(pending);
    await expectInvalidatedThenRediagnose(ui);
    await fireEvent.press(exportBtn(ui));
    await waitFor(() => expect(share).toHaveBeenCalled());
    const message = (share.mock.calls.at(-1) as any)[0].message as string;
    expect(message).toContain("乙源");
    expect(message).not.toContain("甲源");
    expect(message).not.toContain(a.api);
  });

  it("增源：入口禁用则不新增；允许增则结果作废、重诊报告含新增源", async () => {
    const share = jest.spyOn(Share, "share").mockResolvedValue({ action: "sharedAction" } as any);
    const a = src("v1", "甲源", "https://a.example.com/api");
    const { ui, pending } = await startDeferred([a]);
    const addBtn = ui.getByLabelText("添加视频源");
    if (isDisabled(addBtn)) {
      await drainPending(pending);
      await waitDiagnosed(ui);
      expect(ui.queryByText("丙源")).toBeNull();
      return;
    }
    await fireEvent.press(addBtn);
    await fireEvent.changeText(ui.getByLabelText("源名称"), "丙源");
    await fireEvent.changeText(ui.getByLabelText("API 地址"), "https://c.example.com/api");
    await fireEvent.press(ui.getByLabelText("保存"));
    ui.getByText("丙源");
    await drainPending(pending);
    await expectInvalidatedThenRediagnose(ui);
    await fireEvent.press(exportBtn(ui));
    await waitFor(() => expect(share).toHaveBeenCalled());
    const message = (share.mock.calls.at(-1) as any)[0].message as string;
    expect(message).toContain("甲源");
    expect(message).toContain("丙源");
    expect(message).toContain("https://c.example.com/api");
  });

  it("改源地址：入口禁用则地址不变；允许改则结果作废、重诊测新地址", async () => {
    const share = jest.spyOn(Share, "share").mockResolvedValue({ action: "sharedAction" } as any);
    const a = src("v1", "甲源", "https://a.example.com/api");
    const { ui, pending } = await startDeferred([a]);
    const editBtn = ui.getAllByLabelText("编辑视频源")[0];
    if (isDisabled(editBtn)) {
      await drainPending(pending);
      await waitDiagnosed(ui);
      expect(callsFor(a.api)).toHaveLength(2);
      return;
    }
    await fireEvent.press(editBtn);
    await fireEvent.changeText(ui.getByLabelText("API 地址"), "https://new.example.com/api");
    await fireEvent.press(ui.getByLabelText("保存"));
    await drainPending(pending);
    const callsBefore = rawCalls.length;
    await expectInvalidatedThenRediagnose(ui);
    // 重诊必须测新地址，不得把旧地址结果挂到新地址上
    expect(rawCalls.slice(callsBefore).some((r) => targetOf(r).startsWith("https://new.example.com/api"))).toBe(true);
    await fireEvent.press(exportBtn(ui));
    await waitFor(() => expect(share).toHaveBeenCalled());
    const message = (share.mock.calls.at(-1) as any)[0].message as string;
    expect(message).toContain("https://new.example.com/api");
    expect(message).not.toContain(a.api);
  });
});

describe("整改 M4：异常 api/body 不卡死检测中", () => {
  it("api 缺失/非字符串/非法 URL：该源判失败、好源照常、导出恢复可用", async () => {
    const share = jest.spyOn(Share, "share").mockResolvedValue({ action: "sharedAction" } as any);
    const good = src("v9", "好源", "https://good.example.com/api");
    const sources: any[] = [
      { id: "v1", name: "无址源", api: undefined, enabled: true },
      { id: "v2", name: "数字源", api: 123, enabled: true },
      { id: "v3", name: "坏址源", api: "ht tp://bad url", enabled: true },
      good,
    ];
    rule = (raw) => {
      // 真实 fetch 对非法 URL 抛 TypeError
      if (!/^https?:\/\//.test(targetOf(raw))) throw new TypeError("Invalid URL");
      return okRes();
    };
    const ui = await renderPage(sources);
    await pressDiagnose(ui);
    await waitDiagnosed(ui);
    expect(diagnoseDisabled(ui)).toBe(false);
    expect(btnText(diagnoseBtn(ui))).toContain("网络诊断");
    expect(joinedText(ui)).toMatch(/失败/);
    expect(joinedText(ui)).not.toMatch(/检测中/);
    await fireEvent.press(exportBtn(ui));
    await waitFor(() => expect(share).toHaveBeenCalled());
    const message = (share.mock.calls.at(-1) as any)[0].message as string;
    expect(sectionOutcome(message, "好源", "直连")).toBe("成功");
    expect(message).toMatch(/失败/);
  });

  it("body 读取挂死：纳入单腿 8 秒预算，超时转代理腿并落定", async () => {
    const a = src("v1", "甲源", "https://a.example.com/api");
    rule = (raw) =>
      isProxyCall(raw)
        ? okRes()
        : {
            ok: true,
            status: 200,
            json: () => new Promise(() => {}),
            text: () => new Promise(() => {}),
          };
    const ui = await renderPage([a]);
    jest.useFakeTimers();
    try {
      await act(async () => {
        fireEvent.press(ui.getByLabelText("网络诊断"));
      });
      await act(async () => {});
      expect(rawCalls).toHaveLength(1);
      await jest.advanceTimersByTimeAsync(7999);
      expect(rawCalls).toHaveLength(1);
      expect(exportDisabled(ui)).toBe(true);
      // 满 8 秒：直连腿（含 body 读取）超时/失败，转代理腿并落定
      await jest.advanceTimersByTimeAsync(1);
      await act(async () => {});
      expect(rawCalls).toHaveLength(2);
      expect(isProxyCall(rawCalls[1])).toBe(true);
      expect(exportDisabled(ui)).toBe(false);
      expect(legOutcome(ui, "直连")).toMatch(/失败|超时/);
      expect(legOutcome(ui, "代理")).toBe("成功");
      expect(diagnoseDisabled(ui)).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("整改 UI：诊断中按钮状态与结果状态色", () => {
  it("诊断中按钮 disabled 且文案显示检测中；落定后恢复可点与原文案", async () => {
    const a = src("v1", "甲源", "https://a.example.com/api");
    const pending: Array<{ resolve: (v: any) => void }> = [];
    rule = (_raw, opts) => {
      const d = deferred(opts);
      pending.push({ resolve: d.resolve });
      return d.promise;
    };
    const ui = await renderPage([a]);
    expect(diagnoseDisabled(ui)).toBe(false);
    expect(btnText(diagnoseBtn(ui))).toContain("网络诊断");
    await pressDiagnose(ui);
    await waitFor(() => expect(rawCalls).toHaveLength(1));
    expect(diagnoseDisabled(ui)).toBe(true);
    expect(btnText(diagnoseBtn(ui))).toMatch(/检测中|诊断中/);
    expect(exportDisabled(ui)).toBe(true);
    await drainPending(pending);
    await waitDiagnosed(ui);
    expect(diagnoseDisabled(ui)).toBe(false);
    expect(btnText(diagnoseBtn(ui))).toContain("网络诊断");
  });

  it("结果状态色：成功绿、失败红，两腿分别着色", async () => {
    const a = src("v1", "甲源", "https://a.example.com/api");
    rule = (raw) => {
      if (!isProxyCall(raw)) throw new Error("offline");
      return okRes();
    };
    const ui = await renderPage([a]);
    await pressDiagnose(ui);
    await waitDiagnosed(ui);
    const nodes = allTextNodes(ui);
    expect(
      nodes.some((n) => /成功/.test(n.text) && n.color === "#22C55E"),
    ).toBe(true);
    expect(
      nodes.some((n) => /失败/.test(n.text) && n.color === "#EF4444"),
    ).toBe(true);
  });
});

describe("复审残留 Medium：诊断腿排队超时不得误判源站超时", () => {
  it("全局槽占满排队满 10 秒：detail 含排队超时、ms 为实际排队时长而非 0（UI 与报告同口径）", async () => {
    const share = jest.spyOn(Share, "share").mockResolvedValue({ action: "sharedAction" } as any);
    const a = src("v1", "甲源", "https://a.example.com/api");
    // 未配代理只测直连一腿，隔离排队超时这一条腿
    const ui = await renderPage([a], "");
    setProxyBases("", "");
    // 占满全局请求槽（上限 8）：8 个 withFetchSlot 的 fn 都已启动才算占满，
    // 诊断腿（background）只能在队列里等，请求根本发不出去
    const gates: Array<{ resolve: (v: any) => void }> = [];
    let occupiersStarted = 0;
    jest.useFakeTimers();
    const occupiers = Array.from({ length: 8 }, () =>
      withFetchSlot(undefined, "background", () => {
        occupiersStarted += 1;
        return new Promise<any>((resolve) => gates.push({ resolve }));
      }),
    );
    try {
      await act(async () => {});
      expect(occupiersStarted).toBe(8);
      await act(async () => {
        fireEvent.press(ui.getByLabelText("网络诊断"));
      });
      await act(async () => {});
      // 排队中：探测请求未发出、诊断未落定
      expect(rawCalls).toHaveLength(0);
      expect(exportDisabled(ui)).toBe(true);
      // 排队 9.999 秒：未满排队上限，不得提前落定
      await jest.advanceTimersByTimeAsync(9999);
      expect(rawCalls).toHaveLength(0);
      expect(exportDisabled(ui)).toBe(true);
      // 排满 10 秒：QueueTimeoutError 落定，请求始终未发出（非源站超时）
      await jest.advanceTimersByTimeAsync(1);
      await act(async () => {});
      expect(rawCalls).toHaveLength(0);
      expect(exportDisabled(ui)).toBe(false);
      expect(diagnoseDisabled(ui)).toBe(false);
      // UI 结果行：detail 含「排队超时」，ms 为实际排队时长（约 10000），不是 0
      const uiLeg = joinedText(ui).match(/直连[^\n]*?超时[^\n]*?(\d+)ms[^\n]*?排队超时/);
      expect(uiLeg).not.toBeNull();
      expect(Number(uiLeg![1])).toBeGreaterThanOrEqual(9000);
      expect(Number(uiLeg![1])).toBeLessThanOrEqual(11000);
      expect(joinedText(ui)).not.toMatch(/超时\s*0ms/);
      // 导出报告同口径：同一腿 detail 含「排队超时」、ms 约 10000
      await act(async () => {
        fireEvent.press(exportBtn(ui));
      });
      expect(share).toHaveBeenCalledTimes(1);
      const message = (share.mock.calls.at(-1) as any)[0].message as string;
      const reportLeg = message.match(/直连[^\n]*?超时[^\n]*?(\d+)ms[^\n]*?排队超时/);
      expect(reportLeg).not.toBeNull();
      expect(Number(reportLeg![1])).toBeGreaterThanOrEqual(9000);
      expect(Number(reportLeg![1])).toBeLessThanOrEqual(11000);
      expect(message).not.toMatch(/超时\s*0ms/);
    } finally {
      // 无论红绿都释放全部槽位，不泄漏给后续用例
      gates.splice(0).forEach((g) => g.resolve(null));
      await Promise.allSettled(occupiers);
      jest.useRealTimers();
    }
  });
});

describe("UI 残留：浅色深蓝按钮/结果加粗与诊断进度 N/M", () => {
  // 深蓝系（#005A8A 系）口径：蓝通道最高、绿次之、红通道低；
  // 不锁死单一色值，但白字/紫字/浅蓝字都不得蒙混
  const expectDarkBlue = (color: string | undefined) => {
    expect(color).toBeDefined();
    const [r, g, b] = parseColor(color!).rgb;
    expect(b).toBeGreaterThan(g);
    expect(g).toBeGreaterThan(r);
    expect(b - r).toBeGreaterThanOrEqual(60);
    expect(r).toBeLessThanOrEqual(80);
  };

  it("浅色：诊断按钮文字深蓝系，空闲与诊断中有效对比度均 ≥4.5", async () => {
    const a = src("v1", "甲源", "https://a.example.com/api");
    const pending: Array<{ resolve: (v: any) => void }> = [];
    rule = (_raw, opts) => {
      const d = deferred(opts);
      pending.push({ resolve: d.resolve });
      return d.promise;
    };
    const ui = await renderPage([a], PROXY, { themeMode: "light" });
    // 空闲：深蓝文字 + 有效对比度（现白字/紫底空闲虽够对比，色系不对）
    expectDarkBlue(diagnoseBtnLabel(ui).color);
    expect(diagnoseBtnContrast(ui)).toBeGreaterThanOrEqual(4.5);
    await pressDiagnose(ui);
    await waitFor(() => expect(rawCalls).toHaveLength(1));
    // 诊断中：仍深蓝，且整钮 opacity 不得把有效对比度拖到 4.5 以下
    expectDarkBlue(diagnoseBtnLabel(ui).color);
    expect(diagnoseBtnContrast(ui)).toBeGreaterThanOrEqual(4.5);
    await drainPending(pending);
    await waitDiagnosed(ui);
    expectDarkBlue(diagnoseBtnLabel(ui).color);
    expect(diagnoseBtnContrast(ui)).toBeGreaterThanOrEqual(4.5);
  });

  it("浅色：结果行成功绿/失败红加粗，对白卡对比度均 ≥4.5（基色亦然）", async () => {
    const a = src("v1", "甲源", "https://a.example.com/api");
    rule = (raw) => {
      if (!isProxyCall(raw)) throw new Error("offline");
      return okRes();
    };
    const ui = await renderPage([a], PROXY, { themeMode: "light" });
    await pressDiagnose(ui);
    await waitDiagnosed(ui);
    const nodes = allTextNodes(ui);
    // 腿 span：只含一腿判定（外层整行同时含成功与失败，单独断基色）
    const okLeg = nodes.find((n) => /成功/.test(n.text) && !/失败|超时/.test(n.text));
    const failLeg = nodes.find((n) => /失败/.test(n.text) && !/成功/.test(n.text));
    expect(okLeg).toBeDefined();
    expect(failLeg).toBeDefined();
    // 成功=绿系、失败=红系（现 #22C55E/#EF4444 色系对但对白对比不足）
    const [or, og, ob] = parseColor(okLeg!.color!).rgb;
    expect(og).toBeGreaterThan(or);
    expect(og).toBeGreaterThan(ob);
    const [fr, fg, fb] = parseColor(failLeg!.color!).rgb;
    expect(fr).toBeGreaterThan(fg);
    expect(fr).toBeGreaterThan(fb);
    // 对白卡对比度 ≥4.5 且加粗（字重可由外层结果行继承）
    expect(contrastOf(okLeg!.color!, lightTokens.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastOf(failLeg!.color!, lightTokens.surface)).toBeGreaterThanOrEqual(4.5);
    expect(isBoldWeight(okLeg!.fontWeight)).toBe(true);
    expect(isBoldWeight(failLeg!.fontWeight)).toBe(true);
    // 结果行基色（直连/代理标签与分隔符）对白卡同样 ≥4.5
    const baseRow = nodes.find((n) => /直连/.test(n.text) && /成功/.test(n.text) && /失败/.test(n.text));
    expect(baseRow).toBeDefined();
    expect(baseRow!.color).toBeDefined();
    expect(contrastOf(baseRow!.color!, lightTokens.surface)).toBeGreaterThanOrEqual(4.5);
  });

  it("进度 N/M：未诊断不显，诊断中 0/M 起逐源递增（非逐腿），完成恢复原文案", async () => {
    const sources = [1, 2, 3].map((n) =>
      src(`v${n}`, `源${n}`, `https://s${n}.example.com/api`),
    );
    const pending: Array<{ raw: string; resolve: (v: any) => void; done: boolean }> = [];
    rule = (raw, opts) => {
      const d = deferred(opts);
      pending.push({ raw, resolve: d.resolve, done: false });
      return d.promise;
    };
    const takePending = (pred: (raw: string) => boolean) => {
      const p = pending.find((x) => !x.done && pred(x.raw));
      expect(p).toBeDefined();
      p!.done = true;
      return p!;
    };
    const btnLabel = () => btnText(diagnoseBtn(ui)).trim();
    const ui = await renderPage(sources);
    // 未诊断：原文案、无 N/M
    expect(btnLabel()).toBe("网络诊断");
    expect(btnLabel()).not.toMatch(/\d+\s*\/\s*\d+/);
    await pressDiagnose(ui);
    // 3 源并发直连已发出、均未落定：0/3
    await waitFor(() => expect(rawCalls).toHaveLength(3));
    expect(btnLabel()).toMatch(/网络诊断中|诊断中|检测中/);
    expect(btnLabel()).toContain("0/3");
    // 逐源落定：直连落定转代理腿时进度不得先涨（按源计，非按腿计），
    // 两腿都落定才 +1
    for (let done = 0; done < sources.length; done++) {
      const api = sources[done].api;
      takePending((raw) => !isProxyCall(raw) && targetOf(raw).startsWith(api)).resolve(okRes());
      await waitFor(() => expect(callsFor(api, true)).toHaveLength(1));
      expect(btnLabel()).toContain(`${done}/3`);
      takePending((raw) => isProxyCall(raw) && targetOf(raw).startsWith(api)).resolve(okRes());
      if (done < sources.length - 1) {
        await waitFor(() => expect(btnLabel()).toContain(`${done + 1}/3`));
        expect(btnLabel()).toMatch(/网络诊断中|诊断中|检测中/);
        expect(exportDisabled(ui)).toBe(true);
      }
    }
    // 全部完成：恢复「网络诊断」、不再带 N/M、导出可用
    await waitDiagnosed(ui);
    expect(btnLabel()).toBe("网络诊断");
    expect(btnLabel()).not.toMatch(/\d+\s*\/\s*\d+/);
    expect(diagnoseDisabled(ui)).toBe(false);
  });

  it("进度文案三语：同一 diag* 键含两占位符，繁体/英文渲染均显 N/M 无占位符字面量", async () => {
    // 词典口径：至少一个 diag* 键三语齐全且含 {v0}/{v1} 两占位符
    const progressKeys = Object.keys(I18N["zh-CN"]).filter(
      (k) => k.startsWith("diag") && I18N["zh-CN"][k].includes("{v0}") && I18N["zh-CN"][k].includes("{v1}"),
    );
    expect(
      progressKeys.some(
        (k) =>
          I18N["zh-TW"][k]?.includes("{v0}") &&
          I18N["zh-TW"][k]?.includes("{v1}") &&
          I18N.en[k]?.includes("{v0}") &&
          I18N.en[k]?.includes("{v1}"),
      ),
    ).toBe(true);
    // 渲染口径：繁体/英文诊断中按钮均显 0/1 且不漏占位符
    for (const langSetting of ["zh-TW", "en"] as const) {
      const pending: Array<{ resolve: (v: any) => void }> = [];
      rule = (_raw, opts) => {
        const d = deferred(opts);
        pending.push({ resolve: d.resolve });
        return d.promise;
      };
      const ui = await renderPage(
        [src("v1", "甲源", "https://a.example.com/api")],
        PROXY,
        { langSetting },
      );
      await fireEvent.press(diagnoseBtn(ui));
      await waitFor(() => expect(rawCalls.length).toBeGreaterThanOrEqual(1));
      const label = btnText(diagnoseBtn(ui));
      expect(label).toContain("0/1");
      expect(label).not.toMatch(/\{v\d+\}/);
      await drainPending(pending);
      await ui.unmount();
      rawCalls = [];
    }
  });
});

describe("代码审查 Medium M1：诊断中 accessibilityLabel 同步进度（读屏）", () => {
  it("未诊断 label 为「网络诊断」；诊断中同步 N/M 并随落定更新；完成恢复", async () => {
    const sources = [1, 2].map((n) =>
      src(`v${n}`, `源${n}`, `https://s${n}.example.com/api`),
    );
    const pending: Array<{ raw: string; resolve: (v: any) => void; done: boolean }> = [];
    rule = (raw, opts) => {
      const d = deferred(opts);
      pending.push({ raw, resolve: d.resolve, done: false });
      return d.promise;
    };
    const takePending = (pred: (raw: string) => boolean) => {
      const p = pending.find((x) => !x.done && pred(x.raw));
      expect(p).toBeDefined();
      p!.done = true;
      return p!;
    };
    const ui = await renderPage(sources);
    const a11yLabel = () => diagnoseBtn(ui).props.accessibilityLabel as string;
    const visibleText = () => btnText(diagnoseBtn(ui)).trim();
    // 未诊断：label 与可见文案同为「网络诊断」、无 N/M
    expect(a11yLabel()).toBe("网络诊断");
    expect(visibleText()).toBe("网络诊断");
    await pressDiagnose(ui);
    // 两源直连已发出、均未落定：label 须同步进度文案 0/2（不得恒为「网络诊断」）
    await waitFor(() => expect(rawCalls).toHaveLength(2));
    await waitFor(() => expect(a11yLabel()).toContain("0/2"));
    expect(a11yLabel()).toMatch(/网络诊断中|诊断中|检测中/);
    expect(a11yLabel()).toBe(visibleText());
    // 源1 直连落定转代理腿：按源计进度，label 仍 0/2
    takePending(
      (raw) => !isProxyCall(raw) && targetOf(raw).startsWith(sources[0].api),
    ).resolve(okRes());
    await waitFor(() => expect(callsFor(sources[0].api, true)).toHaveLength(1));
    expect(a11yLabel()).toContain("0/2");
    // 源1 两腿落定：label 随落定更新为 1/2 且仍与可见文案同步
    takePending(
      (raw) => isProxyCall(raw) && targetOf(raw).startsWith(sources[0].api),
    ).resolve(okRes());
    await waitFor(() => expect(a11yLabel()).toContain("1/2"));
    expect(a11yLabel()).toMatch(/网络诊断中|诊断中|检测中/);
    expect(a11yLabel()).toBe(visibleText());
    expect(exportDisabled(ui)).toBe(true);
    // 全部完成：label 恢复「网络诊断」、不再带 N/M
    // 传 pending 本体：排空中新生的代理腿会 push 回同一数组，循环才排得完
    // （已落定项重复 resolve 无害）
    await drainPending(pending);
    await waitDiagnosed(ui);
    expect(a11yLabel()).toBe("网络诊断");
    expect(a11yLabel()).not.toMatch(/\d+\s*\/\s*\d+/);
    expect(visibleText()).toBe("网络诊断");
  });
});
