// QA 基线（包C：网络诊断一致性 Low 1-5,7；先红后绿，用例只 QA 改）
// 1 禁用态成对 token 视觉区分、不用 opacity；2 幽灵按钮对比度≥4.5（含导入）；
// 3 诊断色入 theme token；4 排队/检测中/落定三态；5 detail 错误码枚举+i18n、
// 原始 message 只进日志；7 报告头时间/版本/汇总+逐源默认/停用标记。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Share, Text } from "react-native";
const fs = require("fs");
const path = require("path");
declare const __dirname: string;
import { Harness } from "./harness";
import { VideoSourcePage } from "../src/Sources";
import { setProxyBases } from "../src/data";
import { I18N } from "../src/i18n";
import { darkTokens, lightTokens } from "../src/theme";
import { clearFeedbackLogs, getFeedbackLogs, setFeedbackEnabled } from "../src/feedbackLog";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const okRes = () => ({ ok: true, status: 200, text: async () => JSON.stringify({ list: [] }), json: async () => ({ list: [] }) });
let rule: (url: string, opts?: any) => any = () => okRes();
const realFetch = (globalThis as any).fetch;
const fetchMock = jest.fn((url: string, opts?: any) => {
  try { return Promise.resolve(rule(String(url), opts)); } catch (e) { return Promise.reject(e); }
});
const src = (id: string, name: string, api: string, extra: any = {}) => ({ id, name, api, enabled: true, ...extra });
const renderPage = (sources: any[], extra: any = {}) =>
  render(<Harness initial={{ videoSources: sources, networkProxy: { general: "", hls: "", auth: false }, ...extra }}>{(ctx) => <VideoSourcePage ctx={ctx} />}</Harness>);
const flattenStyle = (s: any): any => Array.isArray(s) ? Object.assign({}, ...s.map(flattenStyle)) : s && typeof s === "object" ? s : {};
const flattenChildren = (c: any): string => c == null || typeof c === "boolean" ? "" : typeof c === "string" || typeof c === "number" ? String(c) : Array.isArray(c) ? c.map(flattenChildren).join("") : c.props?.children !== undefined ? flattenChildren(c.props.children) : Array.isArray(c.children) ? c.children.map(flattenChildren).join("") : "";
const allTexts = (ui: any): string[] => {
  const out: string[] = [];
  const walk = (n: any) => { if (!n || typeof n !== "object") return; const tn = typeof n.type === "string" ? n.type : n.type?.displayName || n.type?.name || ""; if (n.type === Text || tn === "Text") out.push(flattenChildren(n.props?.children)); (n.children || []).forEach(walk); };
  walk(ui.container); return out;
};
const btnStyle = (ui: any, label: any) => flattenStyle(ui.getByLabelText(label).props.style);
const btnTextColor = (ui: any, label: any): string | undefined => {
  const el = ui.getByLabelText(label);
  let color: string | undefined;
  const walk = (n: any) => { if (!n || typeof n !== "object" || color) return; const tn = typeof n.type === "string" ? n.type : n.type?.displayName || n.type?.name || ""; if (n.type === Text || tn === "Text") { color = flattenStyle(n.props?.style).color; return; } const c = typeof n.props?.children === "function" ? n.props.children({ pressed: false }) : n.props?.children; (Array.isArray(c) ? c : [c]).forEach(walk); (n.children || []).forEach(walk); };
  walk(el); return color;
};
function lum(hex: string) { const h = hex.replace("#", ""); const rgb = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)); return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]; }
const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const waitExportReady = async (ui: any) => waitFor(() => expect(ui.getByLabelText("导出诊断报告").props.disabled ?? ui.getByLabelText("导出诊断报告").props.accessibilityState?.disabled).toBe(false), { timeout: 3000 });
const exportReport = async (ui: any): Promise<string> => {
  const spy = jest.spyOn(Share, "share").mockResolvedValue({ action: "sharedAction" } as any);
  await fireEvent.press(ui.getByLabelText("导出诊断报告"));
  await waitFor(() => expect(spy).toHaveBeenCalled());
  return String((spy.mock.calls[0][0] as any).message);
};

beforeEach(async () => { await AsyncStorage.clear(); rule = () => okRes(); fetchMock.mockClear(); (globalThis as any).fetch = fetchMock; setProxyBases("", ""); });
afterEach(async () => { jest.restoreAllMocks(); (globalThis as any).fetch = realFetch; setProxyBases("", ""); await act(async () => { cleanup(); }); });

describe("包C-1/2/3 禁用态与诊断色 token", () => {
  it("两主题 token 成对且对比度≥4.5（诊断钮/禁用/幽灵/成功/失败）", () => {
    for (const C of [lightTokens, darkTokens] as any[]) {
      for (const k of ["diagBtnBg", "diagBtnBorder", "diagBtnText", "disabledBg", "disabledBorder", "disabledText", "ghostText", "diagSuccess", "diagFail"]) expect(typeof C[k]).toBe("string");
      expect(contrast(C.diagBtnText, C.diagBtnBg)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(C.disabledText, C.disabledBg)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(C.ghostText, C.surface2)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(C.diagSuccess, C.surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(C.diagFail, C.surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(C.onPurple, C.dangerBg)).toBeGreaterThanOrEqual(4.5);
      // 禁用与可用视觉可分：底色或字色至少一处不同
      expect(C.disabledBg !== C.diagBtnBg || C.disabledText !== C.diagBtnText).toBe(true);
      expect(C.disabledBg !== C.surface2 || C.disabledText !== C.ghostText).toBe(true);
    }
  });
  it("Sources.tsx 诊断区无硬编码诊断色", () => {
    const code = fs.readFileSync(path.join(__dirname, "../src/Sources.tsx"), "utf8");
    for (const hex of ["#15803D", "#B91C1C", "#E6F2F8", "#B9D6E8", "#005A8A"]) expect(code).not.toContain(hex);
  });
  it("浅色空源：诊断钮禁用态与可用态底色不同、无 opacity、对比度≥4.5；导出禁用同口径", async () => {
    const empty = await renderPage([], { themeMode: "light" });
    const dis = btnStyle(empty, "网络诊断");
    expect(dis.opacity ?? 1).toBe(1);
    expect(contrast(btnTextColor(empty, "网络诊断")!, dis.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    const expDis = btnStyle(empty, "导出诊断报告");
    expect(expDis.opacity ?? 1).toBe(1);
    expect(contrast(btnTextColor(empty, "导出诊断报告")!, expDis.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    await act(async () => { cleanup(); });
    const full = await renderPage([src("v1", "甲源", "https://a.example.com/api")], { themeMode: "light" });
    const en = btnStyle(full, "网络诊断");
    expect(en.backgroundColor).not.toBe(dis.backgroundColor);
    // 幽灵按钮（导入/导出）可用态对比度
    for (const label of ["导入", "导出"]) {
      const st = btnStyle(full, label);
      expect(st.opacity ?? 1).toBe(1);
      expect(contrast(btnTextColor(full, label)!, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }
  });
  it("诊断中：添加/导入/编辑/删除禁用不用 opacity", async () => {
    const pending: Array<(v: any) => void> = [];
    rule = (_u, opts) => new Promise((res, rej) => { pending.push(res); opts?.signal?.addEventListener?.("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" }))); });
    const ui = await renderPage([src("v1", "甲源", "https://a.example.com/api")], { themeMode: "light" });
    await fireEvent.press(ui.getByLabelText("网络诊断"));
    await waitFor(() => expect(allTexts(ui).join(" ")).toContain("检测中"));
    for (const label of ["添加视频源", "导入", "编辑视频源", "删除视频源"]) {
      const el = ui.getByLabelText(label);
      expect(el.props.disabled ?? el.props.accessibilityState?.disabled).toBe(true);
      expect(flattenStyle(el.props.style).opacity ?? 1).toBe(1);
    }
    pending.splice(0).forEach((r) => r(okRes()));
    await waitExportReady(ui);
  });
});

describe("包C-4 行状态三态", () => {
  it("6 源并发 4：4 行检测中、2 行等待中，落定后无等待/检测残留", async () => {
    const pending: Array<(v: any) => void> = [];
    rule = (_u, opts) => new Promise((res, rej) => { pending.push(res); opts?.signal?.addEventListener?.("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" }))); });
    const ui = await renderPage([1, 2, 3, 4, 5, 6].map((n) => src(`v${n}`, `源${n}`, `https://s${n}.example.com/api`)));
    await fireEvent.press(ui.getByLabelText("网络诊断"));
    await waitFor(() => expect(pending).toHaveLength(4));
    const texts = allTexts(ui);
    expect(texts.filter((t) => t.includes("检测中") && !t.includes("网络诊断中"))).toHaveLength(4);
    expect(texts.filter((t) => t.includes("等待中"))).toHaveLength(2);
    for (let i = 0; i < 10 && pending.length; i++) { pending.splice(0).forEach((r) => r(okRes())); await act(async () => {}); }
    await waitExportReady(ui);
    const done = allTexts(ui).join("\n");
    expect(done).not.toContain("等待中");
    expect(done).not.toContain("检测中");
  });
});

describe("包C-5 detail 错误码枚举", () => {
  it("地址无效/网络错误/HTTP/响应无效分开，原始 message 不上屏不上报告、只进日志", async () => {
    setFeedbackEnabled(true); await clearFeedbackLogs();
    rule = (url) => {
      if (url.includes("net.example.com")) throw new Error("Network request failed XYZRAW");
      if (url.includes("http.example.com")) return { ok: false, status: 503, text: async () => "err", json: async () => ({}) };
      if (url.includes("bad.example.com")) return { ok: true, status: 200, text: async () => "<html>parked</html>", json: async () => { throw new Error("JSON Parse error XYZRAW"); } };
      return okRes();
    };
    const ui = await renderPage([
      src("v1", "坏址源", "not-a-url"),
      src("v2", "断网源", "https://net.example.com/api"),
      src("v3", "状态源", "https://http.example.com/api"),
      src("v4", "假页源", "https://bad.example.com/api"),
    ]);
    await fireEvent.press(ui.getByLabelText("网络诊断"));
    await waitExportReady(ui);
    const uiText = allTexts(ui).join("\n");
    for (const s of ["地址无效", "网络错误", "HTTP 503", "响应无效"]) expect(uiText).toContain(s);
    expect(uiText).not.toContain("XYZRAW");
    expect(uiText).not.toContain("Network request failed");
    const report = await exportReport(ui);
    for (const s of ["地址无效", "网络错误", "HTTP 503", "响应无效"]) expect(report).toContain(s);
    expect(report).not.toContain("XYZRAW");
    const logs = getFeedbackLogs().map((l) => `${l.message} ${JSON.stringify(l.data ?? "")}`).join("\n");
    expect(logs).toContain("XYZRAW");
  });
  it("新 i18n 键三语齐全且非空", () => {
    const keys = ["diagWaiting", "diagErrQueueTimeout", "diagErrInvalidUrl", "diagErrNetwork", "diagErrInvalidResponse", "diagErrHttp", "diagReportSummary"];
    for (const lang of ["zh-CN", "zh-TW", "en"] as const) for (const k of keys) { expect(typeof I18N[lang][k]).toBe("string"); expect(I18N[lang][k].length).toBeGreaterThan(0); }
    expect(I18N["zh-CN"].diagErrHttp).toContain("{v0}");
  });
});

describe("包C 审查整改：异常响应形状", () => {
  it("非 ok 响应缺 status 时 detail 不显 undefined", async () => {
    rule = () => ({ ok: false, text: async () => "e", json: async () => ({}) });
    const ui = await renderPage([src("v1", "甲源", "https://a.example.com/api")]);
    await fireEvent.press(ui.getByLabelText("网络诊断"));
    await waitExportReady(ui);
    const txt = allTexts(ui).join("\n");
    expect(txt).toContain("HTTP 0");
    expect(txt).not.toContain("undefined");
  });
});

describe("包C-7 报告上下文", () => {
  it("报告头含时间/版本/汇总，逐源标默认与已停用", async () => {
    rule = (url) => url.includes("b.example.com") ? { ok: false, status: 500, text: async () => "e", json: async () => ({}) } : okRes();
    const ui = await renderPage([
      src("v1", "甲源", "https://a.example.com/api", { isDefault: true }),
      src("v2", "乙源", "https://b.example.com/api", { enabled: false }),
    ]);
    await fireEvent.press(ui.getByLabelText("网络诊断"));
    await waitExportReady(ui);
    const report = await exportReport(ui);
    expect(report).toMatch(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/);
    expect(report).toMatch(/版本[^\n]*1\.0/);
    expect(report).toMatch(/共\s*2\s*个源|2\s*个源/);
    expect(report).toMatch(/成功\s*1/);
    expect(report).toMatch(/失败\s*1/);
    expect(report).toMatch(/超时\s*0/);
    expect(report).toMatch(/甲源[^\n]*默认/);
    expect(report).toMatch(/乙源[^\n]*已停用/);
  });
});
