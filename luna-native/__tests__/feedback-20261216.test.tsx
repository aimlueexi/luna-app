// QA 基线（2026-12-16，「帮助与反馈」；业务代码未实现，预期先红）。
// 只 QA 改用例，开发只改业务代码。断言即验收标准，不得降标：
// ① 入口：我的页「系统与维护」组新增「帮助与反馈」，位于「数据与配置」
//    之后、「关于与隐私」之前；点击 onOpenPage("feedback")，
//    ProfilePageId 新增 "feedback"；原有菜单项全保留。
// ② 诊断开关：正式版默认关、__DEV__ 默认开；开关关时不记录任何日志，
//    开时才记录；用户手动切换后以用户选择为准（页面开关与模块状态一致）。
// ③ 环形日志：上限 2000 条（第四批 1000→2000，原 200→1000），写入第 2001 条淘汰最旧（保留最新 2000）；
//    防抖落盘（停止写入后自动持久化，无需手动 flush 亦可，flush 须可等）。
// ④ 脱敏：日志不记密码——password/访问密码/accessPasswordHash/token/pwd
//    等键值、URL 查询参数中的密码，落内存、落盘、进导出包三处均不得
//    出现明文，须以 *** 或 [已脱敏] 等标记替代（或整字段丢弃）。
// ⑤ 描述与编号提示：反馈页有问题描述输入框，提示文案含「编号」
//    （引导用户注明问题/截图编号）；描述原文进入导出包的状态文件。
// ⑥ 导出报告：双通道「保存到下载」（默认）+「分享」（可选，2026-12-31）；
//    本组打包守护走「分享」通道：自动截图 + 当前状态 + 环形日志打包为 zip 并经系统分享导出；包内含截图文件（png/jpg）、状态文件
//    （含描述、App 版本等状态，不含访问密码哈希等秘密）、日志文件
//    （含已记录日志、至多 2000 条）；分享文件名为 .zip。
// ⑦ 导出防重复：导出进行中按钮 disabled（accessibilityState.disabled
//    同步），同 tick 双击与进行中再点都只跑一轮（截图/打包/分享各一次）；
//    导出落定后按钮恢复可点。
// ⑧ 截图失败降级：截图抛错不得阻断导出——仍打包状态+日志并分享，
//    包内无截图文件或注明截图失败，按钮恢复可点，不得卡死在导出中。
// ⑨ 清空：点「清空日志」（如有二次确认，确认后）内存与落盘日志全清、
//    条数显示归零；清空后可继续记录新日志。
// ⑩ 三语：新文案走 i18n，zh-TW 有「幫助與反饋」、en 有 Help & feedback
//    等价文案（不得只加简体）。
// ---- 审查整改补基线（2026-12-16，Critical1/High4/Medium7 + UI 82/90
// Medium2；只 QA 改用例，预期先红，开发按接缝整改业务）----
// ⑪ 生产者接入：操作（App 切 tab 记「操作/tab/切换」+目标）、网络
//    （src/data.ts fetchJson 与 fetchWithTimeout 失败记「网络/fetch」+
//    host/状态，URL 秘密脱敏）、异常（全局异常接缝，见下）三类都须
//    真正写入环形日志；开关关时操作不记录。只在 Feedback 页自记
//    导出成败不算生产者接入。
// ⑫ 水合竞态：水合（loadFeedbackState 读落盘）完成前的生产者写入
//    不得丢弃已落盘的开关选择与旧日志；水合完成前用户手动切换
//    开关以用户选择为准并落盘，不得被旧落盘覆盖。
// ⑬ 脱敏扩形：JSON 形式（{"password":"…"}、{'token':'…'}）、URL
//    userinfo（https://user:…@host）、key/auth/session/apikey/
//    access_key 等键（查询参数、裸键值、data 对象含 sessionId/
//    嵌套 apiKey）均不得明文落内存/落盘；正常字段/host/参数保留。
// ⑭ 恢复出厂清日志：确认恢复出厂后旧日志内存+落盘全清、诊断开关
//    回默认值，之后 flush 不得复活旧日志（至多留恢复后新产生的
//    操作日志）。实现位置 DataPage/App 均可，用例走 App 全流程。
// ⑮ 清空取消与 0 条置灰：二次确认须有「取消」，取消后原日志保留、
//    确认入口消失，且「清空日志」点击与「取消」本身均入日志（计数 +2）；
//    0 条时「清空日志」disabled（accessibilityState
//    同步、置灰）且点按不弹确认；新口径（2027-01-02）禁用点击
//    不静默：落日志 + toast「暂无日志可清空」（计数 0→1），
//    再记一条新日志计数 1→2 且清空恢复可点。
// ---- 复审补基线（2026-12-16，High1 + Medium4；只 QA 改用例，
// 预期先红，开发按接缝整改业务）----
// ⑰ High1 复合键脱敏：access_token/refresh_token/client_secret/
//    private_key/privateKey/accessToken/signing_key/encryptionKey 等
//    复合键（裸键值、JSON、data 对象含嵌套）均不得明文；
//    monkey/author/keyboard 等正常词不得误伤。
// ⑱ High1 编码代理 URL：{代理}/proxy?url=<编码内层地址> 中内层
//    userinfo/access_token/password（单层与双层编码、编码键名）
//    不得明文落日志/落盘；代理 host 与无秘密的编码参数保留。
// ⑲ Medium 超时日志：fetchWithTimeout/fetchJson 自身超时须记
//    「超时/timeout」网络日志（host 可辨、秘密脱敏）；外部主动
//    abort（切页/竞速）仍不记，防刷屏口径不变。
// ⑳ Medium 分享删 zip：shareAsync 落定后不得立即删除缓存 zip
//    （分享目标可能异步读取）；清理须延后（下次导出/启动/延时
//    均可），本用例只断言导出流程内不删分享文件。
// ㉑ Medium 截图脱敏：截图会拍到问题描述输入框明文——导出前
//    须有明确提示（截图包含当前屏幕/描述输入、勿填敏感信息）
//    或截图时隐藏/遮蔽输入框，二者居一即可；包内文本仍脱敏。
// ㉒ Medium unhandled rejection：installFeedbackErrorHandlers
//    须同时接未处理 Promise 拒绝（Hermes tracker /
//    rejection-tracking / unhandledrejection 事件任一），记
//    「异常/unhandled」日志并脱敏，重复 install 不重复记。
// ---- 终审补基线（2026-12-16，High1 + Medium1；只 QA 改用例，
// 预期先红，开发按接缝整改业务）----
// ㉓ High 头凭据脱敏：Authorization 的 Bearer/Basic 方案值（大小写、
//    裸方案、JSON、data 对象、编码分隔符形）与 x-api-key/X-API-KEY
//    （裸键值、JSON、data 对象）均不得明文落内存/落盘；只遮方案名
//    留下凭据后缀不算脱敏，host/无秘密参数/正常词保留。
// ㉔ Medium sign/signature/jwt 与路径 token：sign/signature/jwt
//    本体及复合后缀形（app_sign/requestSignature/auth_jwt、
//    sign_value/tokenValue 等敏感键带后缀）与 URL 路径段中的
//    token/auth/jwt/sign/signature 值、裸 JWT 形路径段均不得明文；
//    编码分隔符形（%2D/%3A/%3D/%5F/%2F 等）同口径，正常路径与
//    designer/assigned 等正常词不得误伤。
// ---- 审查 Medium 补基线（2026-12-16，脱敏残口；只 QA 改用例，
// 预期先红，开发按接缝整改业务）----
// ㉕ Medium 脱敏残口键：sig/authCode/access_code/session_id/pass/
//    hash/salt/verification_code 文本形（查询参数、裸键值冒号/等号、
//    JSON 引号形、编码分隔符形、大小写形，及 auth_code/accessCode/
//    verificationCode/sessionId 驼峰蛇形对应形）与 data 对象形
//    （含嵌套）须一致脱敏，不得一形遮一形漏；status_code/
//    error_code/user_id/signal/passenger/hashtag 等正常键与
//    host/无秘密参数不得误伤（不得以泛化 *_code/*_id 一刀切）。
// ---- 复审补基线（2026-12-16，脱敏三残口；只 QA 改用例，
// 预期先红，开发按接缝整改业务）----
// ㉖ 脱敏三残口：① URL fragment 首参（#sig=/#token=/#password=
//    等紧跟 # 的首个参数，含编码 %23 形与代理编码内层）须与查询
//    参数同口径脱敏，正常 fragment（#section=/#page=/锚点/hash
//    路由/signal/passenger 等）不得误伤；② JSON 数值形
//    （{"password":123456} 等无引号数值，含单引号键、空格、嵌套/
//    数组、编码形、驼峰键）须脱敏，正常数值字段（status_code/
//    page/count/user_id 等文本与 data 形）不得误伤；③ URL 路径
//    段标签八键（/sig/<值>/、/authCode/、/access_code/、
//    /session_id/、/pass/、/hash/、/salt/、/verification_code/
//    及驼峰蛇形对应形、大小写、编码斜杠形）须与既有路径标签
//    同口径脱敏，/signal//passenger//status_code/ 等正常路径
//    段不得误伤。
// ⑯ 浅色红对比度（可测部分）：浅色下清空文案（红字对页底）与
//    确认清空（白字对红底）WCAG 对比度均 ≥4.5 且仍为红系；
//    读渲染树实际颜色，不绑 token 名，改 token 或页内色均可。
// 全局异常接缝（开发按此实现）：src/feedbackLog.ts 另导出
//   handleFeedbackGlobalError(error: unknown, isFatal?: boolean)
//   （记「异常」日志并脱敏）与 installFeedbackErrorHandlers(): void
//   （App 启动调用；install 时读 globalThis.ErrorUtils，存在则链式
//   包装 setGlobalHandler——先记日志再调原 handler 不吞异常；
//   幂等，重复 install 不得重复记录/重复调原 handler）。
// 接缝约定（开发按此实现，用例按此断言）：
// - src/feedbackLog.ts 导出：FEEDBACK_LOG_LIMIT(=2000)、
//   defaultFeedbackEnabled(): boolean（返回 __DEV__ 口径，正式 false）、
//   isFeedbackEnabled(): boolean、setFeedbackEnabled(v: boolean)、
//   logFeedback(message: string, data?: unknown)、
//   getFeedbackLogs(): Array<含 message 文本的条目>、
//   clearFeedbackLogs(): Promise<void> | void、
//   flushFeedbackLogs(): Promise<void>（等防抖落盘完成）。
//   落盘键：luna-feedback-logs（日志）、luna-feedback-enabled（开关）。
//   FeedbackPage 的诊断开关绑定此模块状态（不另存 ctx 字段）。
// - src/Feedback.tsx 导出 FeedbackPage({ ctx })（同其他子页签名）；
//   可见文案/accessibilityLabel：开关含「诊断日志」或「诊断开关」、
//   描述输入 label/placeholder 含「描述」、双通道按钮「保存到下载」+「分享」、
//   清空按钮含「清空」+「日志」、日志条数以「N 条 / 2000」显示。
// - 截图：react-native-view-shot 的 captureScreen 或 captureRef；
//   打包：fflate 的 zipSync + strToU8；写文件：expo-file-system/legacy
//   的 writeAsStringAsync + cacheDirectory；分享：expo-sharing 的
//   shareAsync。以上四处在用例中全 mock（包未装时 virtual mock）。
// 性能：mock 异步延迟 ≥300ms，全部条件等待（waitFor），无固定 sleep
// 断言时序；环形 2001 条为纯内存写入，不渲染列表。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { StyleSheet, Text } from "react-native";
import { Harness } from "./harness";
import App from "../App";
import { ProfileHome } from "../src/Profile";
import { fetchJson, fetchWithTimeout } from "../src/data";
import { I18N } from "../src/i18n";
import { lightTokens } from "../src/theme";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// ---- 外部依赖 mock 注册表：工厂函数调用时才查 globalThis，
// 各用例在 beforeEach 重置行为（延迟/失败/挂起）----
type FbMocks = {
  capture: (...args: any[]) => Promise<any>;
  captureCalls: any[][];
  zipCalls: any[][];
  writeCalls: any[][];
  shareCalls: any[][];
  share: (...args: any[]) => Promise<any>;
  deleteCalls: any[][];
  rejectionHandlers: any[];
};
const fbMocks = (): FbMocks => (globalThis as any).__fbMocks as FbMocks;
const delayed = <T,>(value: T, ms = 350): Promise<T> =>
  new Promise((resolve) => setTimeout(() => resolve(value), ms));
const delayedReject = (err: Error, ms = 350): Promise<never> =>
  new Promise((_, reject) => setTimeout(() => reject(err), ms));

jest.mock(
  "react-native-view-shot",
  () => {
    const React = require("react");
    const { View } = require("react-native");
    const capture = (...args: any[]) => {
      const m = (globalThis as any).__fbMocks as FbMocks;
      m.captureCalls.push(args);
      return m.capture(...args);
    };
    const ViewShot = (props: any) => React.createElement(View, props, props?.children);
    return { __esModule: true, default: ViewShot, captureScreen: capture, captureRef: capture };
  },
  { virtual: true },
);
jest.mock(
  "fflate",
  () => ({
    zipSync: (...args: any[]) => {
      const m = (globalThis as any).__fbMocks as FbMocks;
      m.zipCalls.push(args);
      return new Uint8Array([80, 75, 3, 4]); // "PK\x03\x04"
    },
    strToU8: (s: string) => new TextEncoder().encode(s),
    strFromU8: (u: Uint8Array) => new TextDecoder().decode(u),
  }),
  { virtual: true },
);
jest.mock(
  "expo-sharing",
  () => ({
    isAvailableAsync: () => delayed(true),
    shareAsync: (...args: any[]) => {
      const m = (globalThis as any).__fbMocks as FbMocks;
      m.shareCalls.push(args);
      return m.share(...args);
    },
  }),
  { virtual: true },
);
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  documentDirectory: "file:///docs/",
  EncodingType: { UTF8: "utf8", Base64: "base64" },
  writeAsStringAsync: (...args: any[]) => {
    const m = (globalThis as any).__fbMocks as FbMocks;
    m.writeCalls.push(args);
    return delayed(undefined);
  },
  readAsStringAsync: () => delayed("QkFTRTY0UE5HREFUQQ=="),
  getInfoAsync: () => delayed({ exists: true, size: 1024 }),
  deleteAsync: (...args: any[]) => {
    const m = (globalThis as any).__fbMocks as FbMocks;
    m.deleteCalls.push(args);
    return delayed(undefined);
  },
  makeDirectoryAsync: () => delayed(undefined),
}));
jest.mock("expo-file-system", () => ({
  cacheDirectory: "file:///cache/",
  documentDirectory: "file:///docs/",
  EncodingType: { UTF8: "utf8", Base64: "base64" },
  writeAsStringAsync: (...args: any[]) => {
    const m = (globalThis as any).__fbMocks as FbMocks;
    m.writeCalls.push(args);
    return delayed(undefined);
  },
  readAsStringAsync: () => delayed("QkFTRTY0UE5HREFUQQ=="),
  getInfoAsync: () => delayed({ exists: true, size: 1024 }),
  deleteAsync: (...args: any[]) => {
    const m = (globalThis as any).__fbMocks as FbMocks;
    m.deleteCalls.push(args);
    return delayed(undefined);
  },
  makeDirectoryAsync: () => delayed(undefined),
}));

jest.mock(
  "promise/setimmediate/rejection-tracking",
  () => ({
    enable: (opts: any) => {
      const m = (globalThis as any).__fbMocks as FbMocks;
      m.rejectionHandlers.push(opts);
    },
    disable: () => undefined,
  }),
  { virtual: true },
);

// ---- 待实现模块：动态 require，缺失时每条用例独立红（不整文件崩）----
const loadFeedbackLog = (): any => {
  try {
    return require("../src/feedbackLog");
  } catch (e: any) {
    throw new Error(`src/feedbackLog.ts 未实现或导出缺失: ${e?.message ?? e}`);
  }
};
const loadFeedbackPage = (): any => {
  try {
    const mod = require("../src/Feedback");
    const page = mod.FeedbackPage ?? mod.default;
    if (typeof page !== "function") throw new Error("Feedback.tsx 未导出 FeedbackPage");
    return page;
  } catch (e: any) {
    throw new Error(`src/Feedback.tsx 未实现或导出缺失: ${e?.message ?? e}`);
  }
};

// ---- 文本收集（同 diagnose 口径）----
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
const isDisabled = (el: any): boolean =>
  el.props.disabled ?? el.props.accessibilityState?.disabled ?? false;

const renderFeedback = (initial: any = {}) => {
  const FeedbackPage = loadFeedbackPage();
  return render(
    <Harness initial={initial}>{(ctx) => <FeedbackPage ctx={ctx} />}</Harness>,
  );
};
// 诊断开关：SettingSwitch 行与内层 Switch 同 label，取带 checked 的那个
const switchEl = (ui: any): any => {
  const els = ui.getAllByLabelText(/诊断日志|诊断开关|记录诊断/);
  const el =
    els.find((e: any) => e.props.accessibilityState?.checked !== undefined) ??
    els.find((e: any) => e.props.value !== undefined) ??
    els[0];
  expect(el).toBeDefined();
  return el;
};
const switchChecked = (ui: any): boolean => {
  const el = switchEl(ui);
  const v = el.props.accessibilityState?.checked ?? el.props.value;
  expect(typeof v).toBe("boolean");
  return v;
};
// 2026-12-31 双通道：打包/分享守护走可选「分享」通道；默认通道为「保存到下载」
const exportBtn = (ui: any) => ui.getByLabelText("分享");
const saveBtn = (ui: any) => ui.getByLabelText("保存到下载");
const clearBtn = (ui: any) => ui.getByLabelText(/清空.*日志/);
const descInput = (ui: any): any =>
  ui.queryByLabelText(/问题描述|描述/) ?? ui.getByPlaceholderText(/描述/);

const logsText = (mod: any): string => JSON.stringify(mod.getFeedbackLogs());
const storedText = async (): Promise<string> => {
  const keys = await AsyncStorage.getAllKeys();
  const pairs = await AsyncStorage.multiGet(keys);
  return pairs.map(([k, v]) => `${k}=${v ?? ""}`).join("\n");
};
// zipSync 入参归一化：{ 文件名: Uint8Array | string | [数据, 选项] }
const zipEntries = (): Array<{ name: string; content: string }> => {
  const call = fbMocks().zipCalls.at(-1);
  expect(call).toBeDefined();
  const files = call![0] as Record<string, any>;
  expect(files && typeof files === "object").toBe(true);
  return Object.entries(files).map(([name, data]) => {
    const raw = Array.isArray(data) ? data[0] : data;
    let content = "";
    if (typeof raw === "string") content = raw;
    else if (raw instanceof Uint8Array) content = new TextDecoder().decode(raw);
    else content = JSON.stringify(raw ?? "");
    return { name, content };
  });
};
const zipAllContent = () =>
  zipEntries()
    .map((e) => `${e.name}\n${e.content}`)
    .join("\n");

// ---- 审查整改补基线共用 helper ----
// App 级渲染：声明已接受 + 简体；fetch 全 mock（延迟 ≥300ms，回空数据，
// 不让真实网络/失败日志干扰操作与恢复出厂断言）
const realFetch = (globalThis as any).fetch;
const installEmptyFetch = (): void => {
  (globalThis as any).fetch = jest.fn(async (url: any): Promise<any> => {
    const u = String(url);
    await delayed(undefined);
    if (u.includes("search_subjects")) {
      return { ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ list: [], class: [] }),
      text: async () => "",
    };
  });
};
const renderAppSeeded = async () => {
  installEmptyFetch();
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-language", "zh-CN");
  const ui = await render(<App />);
  await waitFor(() => ui.getByTestId("bottom-tab-home"), { timeout: 5000 });
  return ui;
};
// WCAG 对比度（同 diagnose 口径）：解析 hex/rgb(a)，alpha 叠底后计算
type RGB = [number, number, number];
const parseColor = (c: string): { rgb: RGB; alpha: number } => {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(c).trim());
  if (hex) {
    const h = hex[1].length === 3 ? hex[1].split("").map((x) => x + x).join("") : hex[1];
    return { rgb: [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB, alpha: 1 };
  }
  const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/]\s*([\d.]+%?))?\s*\)$/i.exec(
    String(c).trim(),
  );
  if (m) {
    const a =
      m[4] === undefined ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    return { rgb: [Number(m[1]), Number(m[2]), Number(m[3])], alpha: a };
  }
  throw new Error(`无法解析颜色: ${c}`);
};
const luminanceRgb = (rgb: RGB) => {
  const f = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
};
const contrastOf = (fg: string, bg: string): number => {
  const f = parseColor(fg);
  const b = parseColor(bg).rgb;
  const effFg = f.rgb.map((v, i) => f.alpha * v + (1 - f.alpha) * b[i]) as RGB;
  const [l1, l2] = [luminanceRgb(effFg), luminanceRgb(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
};
const flattenStyle = (style: any): Record<string, any> =>
  (StyleSheet.flatten(style) as Record<string, any>) ?? {};
// 渲染树中指定文案的 Text 节点（取实际渲染颜色）
const textNodeByContent = (ui: any, content: string): any => {
  let found: any = null;
  const walk = (node: any) => {
    if (!node || typeof node !== "object" || found) return;
    const typeName =
      typeof node.type === "string" ? node.type : node.type?.displayName || node.type?.name || "";
    if (
      (node.type === Text || typeName === "Text") &&
      flattenChildren(node.props?.children).trim() === content
    ) {
      found = node;
      return;
    }
    (node.children || []).forEach(walk);
  };
  walk(ui.container);
  expect(found).not.toBeNull();
  return found;
};
const nodeByLabel = (ui: any, label: string): any => {
  let found: any = null;
  const walk = (node: any) => {
    if (!node || typeof node !== "object" || found) return;
    if (node.props?.accessibilityLabel === label) {
      found = node;
      return;
    }
    (node.children || []).forEach(walk);
  };
  walk(ui.container);
  expect(found).not.toBeNull();
  return found;
};

beforeEach(async () => {
  await AsyncStorage.clear();
  (globalThis as any).__DEV__ = true;
  (globalThis as any).__fbMocks = {
    capture: () => delayed("QkFTRTY0UE5HREFUQQ=="),
    captureCalls: [],
    zipCalls: [],
    writeCalls: [],
    shareCalls: [],
    share: () => delayed(undefined),
    deleteCalls: [],
    rejectionHandlers: [],
  } satisfies FbMocks;
  // 模块已实现时重置其状态，避免用例间泄漏；未实现时各用例自行红
  try {
    const mod = loadFeedbackLog();
    await mod.clearFeedbackLogs?.();
    mod.setFeedbackEnabled?.(true);
    await mod.flushFeedbackLogs?.();
    await AsyncStorage.clear();
  } catch {
    /* 未实现：忽略 */
  }
});
afterEach(async () => {
  jest.restoreAllMocks();
  (globalThis as any).fetch = realFetch;
  delete (globalThis as any).ErrorUtils;
  delete (globalThis as any).HermesInternal;
  delete (globalThis as any).onunhandledrejection;
  (globalThis as any).__DEV__ = true;
  await act(async () => {
    cleanup();
  });
});

describe("① 入口位置（我的页系统与维护组）", () => {
  it("「帮助与反馈」在数据与配置之后、关于与隐私之前，点击打开 feedback 页", async () => {
    const onOpenPage = jest.fn();
    const ui = await render(
      <Harness>{(ctx) => <ProfileHome ctx={ctx} onOpenPage={onOpenPage} />}</Harness>,
    );
    const texts = allTexts(ui);
    const idx = (label: string) => {
      const i = texts.findIndex((t) => t.trim() === label);
      expect(i).toBeGreaterThanOrEqual(0);
      return i;
    };
    // 原有菜单全保留
    for (const label of [
      "播放与外观", "推荐与过滤", "语言", "直播源管理", "视频源管理",
      "TVBox 配置订阅", "访问保护", "网络与代理", "数据与配置", "关于与隐私",
    ]) {
      idx(label);
    }
    expect(idx("系统与维护")).toBeLessThan(idx("帮助与反馈"));
    expect(idx("数据与配置")).toBeLessThan(idx("帮助与反馈"));
    expect(idx("帮助与反馈")).toBeLessThan(idx("关于与隐私"));
    await fireEvent.press(ui.getByLabelText("帮助与反馈"));
    expect(onOpenPage).toHaveBeenCalledWith("feedback");
  });

  it("⑩ 三语齐全：繁体「幫助與反饋」、英文 Help & feedback 等价文案存在", () => {
    const values = (lang: string) => Object.values((I18N as any)[lang] ?? {}).join("\n");
    expect(values("zh-CN")).toMatch(/帮助与反馈/);
    expect(values("zh-TW")).toMatch(/幫助與反饋/);
    expect(values("en")).toMatch(/Help\s*&\s*feedback/i);
  });
});

describe("② 诊断开关默认与启停", () => {
  it("正式版默认关、__DEV__ 默认开（defaultFeedbackEnabled 随 __DEV__）", () => {
    const mod = loadFeedbackLog();
    expect(mod.FEEDBACK_LOG_LIMIT).toBe(2000);
    (globalThis as any).__DEV__ = false;
    expect(mod.defaultFeedbackEnabled()).toBe(false);
    (globalThis as any).__DEV__ = true;
    expect(mod.defaultFeedbackEnabled()).toBe(true);
  });

  it("开关关不记录、开才记录；页面开关与模块状态一致且可切换", async () => {
    const mod = loadFeedbackLog();
    mod.setFeedbackEnabled(false);
    mod.logFeedback("开关关时不应记录-marker-off");
    expect(logsText(mod)).not.toContain("marker-off");
    const ui = await renderFeedback();
    await waitFor(() => expect(switchChecked(ui)).toBe(false));
    await fireEvent.press(switchEl(ui));
    await waitFor(() => expect(switchChecked(ui)).toBe(true));
    expect(mod.isFeedbackEnabled()).toBe(true);
    mod.logFeedback("开关开后记录-marker-on");
    expect(logsText(mod)).toContain("marker-on");
    await fireEvent.press(switchEl(ui));
    await waitFor(() => expect(switchChecked(ui)).toBe(false));
    expect(mod.isFeedbackEnabled()).toBe(false);
  });
});

describe("③ 环形日志 2000 上限与防抖落盘（第四批）", () => {
  it("写入 2001 条淘汰最旧一条，保留最新 2000 并自动落盘", async () => {
    const mod = loadFeedbackLog();
    mod.setFeedbackEnabled(true);
    for (let i = 1; i <= 2001; i++) {
      mod.logFeedback(`seq-${String(i).padStart(4, "0")}`);
    }
    const logs = mod.getFeedbackLogs();
    expect(logs).toHaveLength(2000);
    const text = logsText(mod);
    expect(text).not.toContain("seq-0001");
    expect(text).toContain("seq-0002");
    expect(text).toContain("seq-2001");
    // 防抖落盘：不手动 flush，停止写入后自动持久化（条件等待）
    await waitFor(
      async () => {
        const stored = await storedText();
        expect(stored).toContain("seq-2001");
        expect(stored).not.toContain("seq-0001");
      },
      { timeout: 5000 },
    );
    await mod.flushFeedbackLogs();
  });
});

describe("④ 密码脱敏（内存/落盘/导出包三处无明文）", () => {
  const SECRETS = ["hunter2secret", "654321pin", "hashvalue-abcdef", "tokenvalue-xyz"];
  const seedSecrets = (mod: any) => {
    mod.setFeedbackEnabled(true);
    mod.logFeedback("登录失败 password=hunter2secret 重试");
    mod.logFeedback("访问密码：654321pin 校验未通过");
    mod.logFeedback("配置快照", {
      accessPasswordHash: "hashvalue-abcdef",
      token: "tokenvalue-xyz",
      note: "正常字段保留-marker-note",
    });
    mod.logFeedback("请求 https://example.com/api?pwd=hunter2secret&ac=list");
  };

  it("logFeedback 写入即脱敏，正常内容保留", async () => {
    const mod = loadFeedbackLog();
    seedSecrets(mod);
    const text = logsText(mod);
    for (const s of SECRETS) expect(text).not.toContain(s);
    expect(text).toMatch(/\*\*\*|已脱敏|redacted/i);
    expect(text).toContain("marker-note");
    await mod.flushFeedbackLogs();
    const stored = await storedText();
    for (const s of SECRETS) expect(stored).not.toContain(s);
  });
});

describe("⑤ 描述编号提示与条数显示", () => {
  it("有描述输入框与含「编号」的提示；日志条数可见", async () => {
    const mod = loadFeedbackLog();
    mod.setFeedbackEnabled(true);
    mod.logFeedback("条数显示一");
    mod.logFeedback("条数显示二");
    mod.logFeedback("条数显示三");
    const ui = await renderFeedback();
    const input = descInput(ui);
    expect(input).toBeDefined();
    expect(joinedText(ui)).toMatch(/编号/);
    await waitFor(() => expect(joinedText(ui)).toMatch(/3\s*条\s*\/\s*2000/));
    await fireEvent.changeText(input, "编号 2 的问题：分类页打不开");
    expect(descInput(ui).props.value).toContain("编号 2");
  });
});

describe("⑥ 导出报告打包（截图+状态+日志）", () => {
  it("自动截图、状态含描述与版本、日志入包，zip 经分享导出且不含秘密", async () => {
    const mod = loadFeedbackLog();
    mod.setFeedbackEnabled(true);
    mod.logFeedback("导出日志-marker-export password=hunter2secret");
    const ui = await renderFeedback({
      videoSources: [
        { id: "v1", name: "甲源", api: "https://a.example.com/api", enabled: true },
        { id: "v2", name: "乙源", api: "https://b.example.com/api", enabled: false },
      ],
      lockHash: "hashvalue-abcdef",
    });
    await fireEvent.changeText(descInput(ui), "编号 1：首页最新上映空白");
    await fireEvent.press(exportBtn(ui));
    await waitFor(() => expect(fbMocks().shareCalls).toHaveLength(1), { timeout: 5000 });
    // 自动截图 + 打包 + 写文件 + 分享 .zip
    expect(fbMocks().captureCalls.length).toBeGreaterThanOrEqual(1);
    expect(fbMocks().zipCalls).toHaveLength(1);
    expect(fbMocks().writeCalls.length).toBeGreaterThanOrEqual(1);
    expect(String(fbMocks().shareCalls[0][0])).toMatch(/\.zip($|\?)/);
    const entries = zipEntries();
    const names = entries.map((e) => e.name.toLowerCase());
    expect(names.some((n) => /\.(png|jpe?g)$/.test(n))).toBe(true);
    const all = zipAllContent();
    expect(all).toContain("编号 1：首页最新上映空白");
    expect(all).toMatch(/版本|version/i);
    expect(all).toContain("marker-export");
    // 状态/日志均不得带秘密
    expect(all).not.toContain("hunter2secret");
    expect(all).not.toContain("hashvalue-abcdef");
    // 日志文件至多 2000 条口径：包内日志不得超过上限
    expect(mod.getFeedbackLogs().length).toBeLessThanOrEqual(2000);
    // 双通道都在且落定后同恢复：默认「保存到下载」+ 可选「分享」（本条走分享）
    await waitFor(() => expect(isDisabled(exportBtn(ui))).toBe(false));
    expect(isDisabled(saveBtn(ui))).toBe(false);
  });
});

describe("⑦ 导出防重复", () => {
  it("同 tick 双击与导出中再点只跑一轮；进行中按钮 disabled，落定恢复", async () => {
    const mod = loadFeedbackLog();
    mod.setFeedbackEnabled(true);
    mod.logFeedback("防重复-marker");
    let releaseCapture!: (v: string) => void;
    fbMocks().capture = () =>
      new Promise<string>((resolve) => {
        releaseCapture = resolve;
        // mock 延迟 ≥300ms：即使不手动放行也会在 350ms 后落定
        setTimeout(() => resolve("QkFTRTY0UE5HREFUQQ=="), 350);
      });
    const ui = await renderFeedback();
    const btn = exportBtn(ui);
    await act(async () => {
      fireEvent.press(btn);
      fireEvent.press(btn);
    });
    await waitFor(() => expect(fbMocks().captureCalls).toHaveLength(1));
    expect(isDisabled(exportBtn(ui))).toBe(true);
    expect(isDisabled(saveBtn(ui))).toBe(true); // 双通道导出中同禁用，防跨通道重复
    await fireEvent.press(exportBtn(ui));
    expect(fbMocks().captureCalls).toHaveLength(1);
    releaseCapture("QkFTRTY0UE5HREFUQQ==");
    await waitFor(() => expect(fbMocks().shareCalls).toHaveLength(1), { timeout: 5000 });
    expect(fbMocks().zipCalls).toHaveLength(1);
    await waitFor(() => expect(isDisabled(exportBtn(ui))).toBe(false));
  });
});

describe("⑧ 截图失败降级", () => {
  it("截图抛错仍打包状态+日志并分享，包内无截图或注明失败，按钮恢复", async () => {
    const mod = loadFeedbackLog();
    mod.setFeedbackEnabled(true);
    mod.logFeedback("降级日志-marker-degrade");
    fbMocks().capture = () => delayedReject(new Error("capture failed"));
    const ui = await renderFeedback();
    await fireEvent.changeText(descInput(ui), "编号 3：播放器黑屏");
    await fireEvent.press(exportBtn(ui));
    await waitFor(() => expect(fbMocks().shareCalls).toHaveLength(1), { timeout: 5000 });
    expect(fbMocks().zipCalls).toHaveLength(1);
    const entries = zipEntries();
    const hasShot = entries.some((e) => /\.(png|jpe?g)$/i.test(e.name));
    const all = zipAllContent();
    expect(hasShot === false || /截图失败|screenshot.*fail/i.test(all)).toBe(true);
    expect(all).toContain("编号 3：播放器黑屏");
    expect(all).toContain("marker-degrade");
    await waitFor(() => expect(isDisabled(exportBtn(ui))).toBe(false));
  });
});

describe("⑨ 清空日志", () => {
  it("清空后内存与落盘全清、条数归零，之后可继续记录", async () => {
    const mod = loadFeedbackLog();
    mod.setFeedbackEnabled(true);
    mod.logFeedback("待清空-marker-clear");
    await mod.flushFeedbackLogs();
    expect(await storedText()).toContain("marker-clear");
    const ui = await renderFeedback();
    await waitFor(() => expect(joinedText(ui)).toMatch(/1\s*条\s*\/\s*2000/));
    await fireEvent.press(clearBtn(ui));
    // 如有二次确认弹窗，点确认；无弹窗则直接已清
    const confirm = ui.queryByLabelText(/确认清空|确认删除|^确认$/);
    if (confirm) await fireEvent.press(confirm);
    await waitFor(() => expect(mod.getFeedbackLogs()).toHaveLength(0));
    await waitFor(() => expect(joinedText(ui)).toMatch(/0\s*条\s*\/\s*2000/));
    await mod.flushFeedbackLogs();
    expect(await storedText()).not.toContain("marker-clear");
    mod.logFeedback("清空后新日志-marker-after");
    expect(logsText(mod)).toContain("marker-after");
  });
});

describe("⑪ 生产者接入（操作/网络/异常）", () => {
  it("操作：切 tab 写入操作日志（目标可辨）；开关关时切 tab 不记录", async () => {
    const mod = loadFeedbackLog();
    mod.setFeedbackEnabled(true);
    const ui = await renderAppSeeded();
    await act(async () => {
      await mod.clearFeedbackLogs();
    });
    await fireEvent.press(ui.getByTestId("bottom-tab-category"));
    await waitFor(() => {
      const text = logsText(mod);
      expect(text).toMatch(/操作|tab|切换|导航/i);
      expect(text).toMatch(/category|分类/);
    });
    // 开关关：生产者同样不得记录
    await act(async () => {
      mod.setFeedbackEnabled(false);
      await mod.clearFeedbackLogs();
    });
    await fireEvent.press(ui.getByTestId("bottom-tab-home"));
    // 条件等待首页落定（分类页已离开），再断言无操作日志
    await waitFor(() =>
      expect(ui.getByTestId("bottom-tab-home").props.accessibilityState?.selected).toBe(true),
    );
    expect(logsText(mod)).not.toMatch(/操作|切换.*tab|tab.*切换/i);
  });

  it("网络：fetchJson HTTP 失败与 fetchWithTimeout 拒绝都写入网络日志且脱敏", async () => {
    const mod = loadFeedbackLog();
    mod.setFeedbackEnabled(true);
    await mod.clearFeedbackLogs();
    (globalThis as any).fetch = jest.fn(async (url: any) => {
      const u = String(url);
      if (u.includes("fail500.example.com")) {
        await delayed(undefined);
        return { ok: false, status: 503, json: async () => ({}), text: async () => "" };
      }
      return delayedReject(new Error("network unreachable"));
    });
    await expect(
      fetchJson("https://fail500.example.com/api?token=netsecret-1&ac=list", "", 8000),
    ).rejects.toThrow(/503/);
    await expect(
      fetchWithTimeout(
        "https://alice:netsecret-2@reject.example.com/api?session=netsecret-3",
        undefined,
        8000,
      ),
    ).rejects.toThrow();
    await waitFor(() => {
      const text = logsText(mod);
      expect(text).toMatch(/网络|fetch/i);
      expect(text).toContain("fail500.example.com");
      expect(text).toContain("503");
      expect(text).toContain("reject.example.com");
    });
    const text = logsText(mod);
    for (const s of ["netsecret-1", "netsecret-2", "netsecret-3"]) {
      expect(text).not.toContain(s);
    }
  });

  it("异常：全局异常接缝存在，install 链式包装不吞异常且幂等，日志脱敏", async () => {
    const mod = loadFeedbackLog();
    expect(typeof mod.handleFeedbackGlobalError).toBe("function");
    expect(typeof mod.installFeedbackErrorHandlers).toBe("function");
    mod.setFeedbackEnabled(true);
    await mod.clearFeedbackLogs();
    // 直接接缝：记异常 + 脱敏
    mod.handleFeedbackGlobalError(new Error("global-direct-marker password=globalsecret-1"), false);
    expect(logsText(mod)).toMatch(/异常|error/i);
    expect(logsText(mod)).toContain("global-direct-marker");
    expect(logsText(mod)).not.toContain("globalsecret-1");
    // install 链式包装：注入假 ErrorUtils（install 时读取），重复 install 幂等
    const origHandler = jest.fn();
    let installed: any = null;
    (globalThis as any).ErrorUtils = {
      getGlobalHandler: () => installed ?? origHandler,
      setGlobalHandler: (h: any) => {
        installed = h;
      },
    };
    try {
      mod.installFeedbackErrorHandlers();
      mod.installFeedbackErrorHandlers();
      expect(typeof installed).toBe("function");
      const err = new Error("global-installed-marker token=globalsecret-2");
      installed(err, false);
      // 原 handler 仍被调用（不吞异常），且只调一次
      expect(origHandler).toHaveBeenCalledTimes(1);
      expect(origHandler).toHaveBeenCalledWith(err, false);
      const text = logsText(mod);
      expect(text).toContain("global-installed-marker");
      expect(text).not.toContain("globalsecret-2");
      // 幂等：同一异常只记一条
      expect(text.split("global-installed-marker")).toHaveLength(2);
    } finally {
      delete (globalThis as any).ErrorUtils;
    }
  });
});

describe("⑫ 水合竞态开关选择不丢", () => {
  // 全新模块实例 + 延迟 multiGet（≥300ms）模拟启动水合窗口；
  // actEarly 在水合完成前同步执行（生产者写入/用户切换）
  const freshHydration = async (
    storedEnabled: "0" | "1",
    storedLogs: Array<{ ts: string; message: string }>,
    actEarly: (mod: any) => void,
  ) => {
    let result: { enabled: boolean; logsText: string; persistedEnabled: string | null } | null =
      null;
    await jest.isolateModulesAsync(async () => {
      const asMod = require("@react-native-async-storage/async-storage");
      const AS = asMod.default ?? asMod;
      await AS.clear();
      await AS.setItem("luna-feedback-enabled", storedEnabled);
      await AS.setItem("luna-feedback-logs", JSON.stringify(storedLogs));
      const origMultiGet = AS.multiGet;
      AS.multiGet = async (keys: string[]) => {
        await delayed(undefined);
        return keys.map((k: string) => [
          k,
          k === "luna-feedback-enabled" ? storedEnabled : JSON.stringify(storedLogs),
        ]);
      };
      try {
        const mod = require("../src/feedbackLog");
        actEarly(mod);
        await mod.loadFeedbackState();
        await mod.flushFeedbackLogs();
        // 先恢复 multiGet 再读落盘值：mock 的 getItem 内部走 multiGet，
        // 不恢复会读到包装的种子值而非真实落盘
        AS.multiGet = origMultiGet;
        result = {
          enabled: mod.isFeedbackEnabled(),
          logsText: JSON.stringify(mod.getFeedbackLogs()),
          persistedEnabled: await AS.getItem("luna-feedback-enabled"),
        };
      } finally {
        AS.multiGet = origMultiGet;
      }
    });
    expect(result).not.toBeNull();
    return result!;
  };

  it("水合前生产者写入不得丢弃已落盘的关选择与旧日志", async () => {
    const r = await freshHydration(
      "0",
      [{ ts: "2026-12-16T00:00:00.000Z", message: "stored-marker" }],
      (mod) => mod.logFeedback("early-producer-marker"),
    );
    // 用户此前明确关掉诊断：水合后仍须关（不得回默认开）
    expect(r.enabled).toBe(false);
    // 已落盘旧日志不得因竞态整批丢失
    expect(r.logsText).toContain("stored-marker");
  });

  it("水合前用户手动切换以用户选择为准并落盘，不被旧落盘覆盖", async () => {
    const r = await freshHydration("0", [], (mod) => mod.setFeedbackEnabled(true));
    expect(r.enabled).toBe(true);
    expect(r.persistedEnabled).toBe("1");
  });
});

describe("⑬ 脱敏扩形（JSON/userinfo/key/auth/session）", () => {
  it("各形态秘密均不落内存/落盘，正常字段与 host 保留", async () => {
    const mod = loadFeedbackLog();
    mod.setFeedbackEnabled(true);
    await mod.clearFeedbackLogs();
    mod.logFeedback('配置快照 {"password":"jsonpwd-secret","note":"keep-json"}');
    mod.logFeedback("单引号 {'token': 'jsontoken-secret'}");
    mod.logFeedback("请求 https://alice:userinfo-secret@api.example.com/list?ac=list");
    mod.logFeedback(
      "请求 https://api.example.com/?key=querykey-secret&auth=queryauth-secret&session=querysession-secret&ac=list",
    );
    mod.logFeedback(
      "裸键值 session: baresession-secret auth=bareauth-secret apikey=bareapikey-secret access_key=accesskey-secret",
    );
    mod.logFeedback("对象快照", {
      key: "objkey-secret",
      auth: "objauth-secret",
      session: "objsession-secret",
      sessionId: "objsessionid-secret",
      nested: { apiKey: "nestedkey-secret" },
      note: "keep-obj",
    });
    const secrets = [
      "jsonpwd-secret",
      "jsontoken-secret",
      "userinfo-secret",
      "querykey-secret",
      "queryauth-secret",
      "querysession-secret",
      "baresession-secret",
      "bareauth-secret",
      "bareapikey-secret",
      "accesskey-secret",
      "objkey-secret",
      "objauth-secret",
      "objsession-secret",
      "objsessionid-secret",
      "nestedkey-secret",
    ];
    const text = logsText(mod);
    for (const s of secrets) expect(text).not.toContain(s);
    expect(text).toMatch(/\*\*\*|已脱敏|redacted/i);
    expect(text).toContain("keep-json");
    expect(text).toContain("keep-obj");
    expect(text).toContain("api.example.com");
    expect(text).toContain("ac=list");
    await mod.flushFeedbackLogs();
    const stored = await storedText();
    for (const s of secrets) expect(stored).not.toContain(s);
  });
});

describe("⑭ 恢复出厂清日志", () => {
  it("App 全流程恢复出厂：旧日志内存+落盘全清、开关回默认、flush 不复活", async () => {
    const mod = loadFeedbackLog();
    mod.setFeedbackEnabled(true);
    mod.logFeedback("恢复出厂前-marker-factory");
    await mod.flushFeedbackLogs();
    // 用户关掉诊断（非默认），恢复出厂后须回默认值
    mod.setFeedbackEnabled(false);
    await mod.flushFeedbackLogs();
    expect(await storedText()).toContain("marker-factory");
    const ui = await renderAppSeeded();
    await fireEvent.press(ui.getByTestId("bottom-tab-profile"));
    await waitFor(() => ui.getByLabelText("数据与配置"), { timeout: 5000 });
    await fireEvent.press(ui.getByLabelText("数据与配置"));
    await waitFor(() => ui.getByLabelText("恢复出厂设置"), { timeout: 5000 });
    await fireEvent.press(ui.getByLabelText("恢复出厂设置"));
    await waitFor(() => ui.getByLabelText("确认恢复出厂"), { timeout: 5000 });
    await fireEvent.press(ui.getByLabelText("确认恢复出厂"));
    // 回到首次启动（使用声明再现）即恢复落定；语言同时回跟随系统
    // （测试环境系统语言英文，声明标题为 Terms of Use）
    await waitFor(() => ui.getByText(/使用声明|Terms of Use/), { timeout: 5000 });
    expect(logsText(mod)).not.toContain("marker-factory");
    expect(mod.isFeedbackEnabled()).toBe(mod.defaultFeedbackEnabled());
    await mod.flushFeedbackLogs();
    expect(await storedText()).not.toContain("marker-factory");
    expect(logsText(mod)).not.toContain("marker-factory");
  });
});

describe("⑮ 清空取消与 0 条置灰", () => {
  it("二次确认有取消：取消后原日志保留、确认入口消失，清空点击与取消入日志（1→3 条）", async () => {
    const mod = loadFeedbackLog();
    mod.setFeedbackEnabled(true);
    mod.logFeedback("取消保留-marker-cancel");
    const ui = await renderFeedback();
    await waitFor(() => expect(joinedText(ui)).toMatch(/1\s*条\s*\/\s*2000/));
    await fireEvent.press(ui.getByLabelText("清空日志"));
    await waitFor(() => ui.getByLabelText(/确认清空/));
    const cancel = ui.queryByLabelText(/取消/);
    expect(cancel).not.toBeNull();
    await fireEvent.press(cancel!);
    await waitFor(() => expect(ui.queryByLabelText(/确认清空/)).toBeNull());
    // 新口径：原日志保留，且「清空日志」点击 +「取消」各入一条日志
    expect(logsText(mod)).toContain("marker-cancel");
    expect(logsText(mod)).toMatch(/清空/);
    expect(logsText(mod)).toMatch(/取消/);
    await waitFor(() => expect(joinedText(ui)).toMatch(/3\s*条\s*\/\s*2000/));
  });

  it("0 条时清空置灰 disabled 且点按不弹确认、落日志+toast（0→1）；有日志后恢复可点（1→2）", async () => {
    const mod = loadFeedbackLog();
    mod.setFeedbackEnabled(true);
    await mod.clearFeedbackLogs();
    const ui = await renderFeedback();
    await waitFor(() => expect(joinedText(ui)).toMatch(/0\s*条\s*\/\s*2000/));
    const btn = ui.getByLabelText("清空日志");
    expect(isDisabled(btn)).toBe(true);
    await fireEvent.press(btn);
    expect(ui.queryByLabelText(/确认清空/)).toBeNull();
    // 新口径：禁用点击禁止静默——toast 在屏且点击本身落一条日志
    await waitFor(() => expect(joinedText(ui)).toMatch(/暂无日志可清空/));
    expect(logsText(mod)).toMatch(/清空[^\n"]*(暂无|没有|空|禁用|不可|0)/);
    await waitFor(() => expect(joinedText(ui)).toMatch(/1\s*条\s*\/\s*2000/));
    await act(async () => {
      mod.logFeedback("置灰恢复-marker-enable");
    });
    await waitFor(() => expect(isDisabled(ui.getByLabelText("清空日志"))).toBe(false));
    await waitFor(() => expect(joinedText(ui)).toMatch(/2\s*条\s*\/\s*2000/));
  });
});

describe("⑯ 浅色红对比度（可测部分）", () => {
  it("浅色：清空红字对页底、确认白字对红底对比度均 ≥4.5 且仍红系", async () => {
    const mod = loadFeedbackLog();
    mod.setFeedbackEnabled(true);
    mod.logFeedback("对比度-marker-contrast");
    const ui = await renderFeedback({ themeMode: "light" });
    await waitFor(() => expect(joinedText(ui)).toMatch(/1\s*条\s*\/\s*2000/));
    const clearColor = flattenStyle(textNodeByContent(ui, "清空日志").props?.style).color;
    expect(typeof clearColor).toBe("string");
    const [r, g, b] = parseColor(clearColor).rgb;
    expect(r).toBeGreaterThan(g);
    expect(r).toBeGreaterThan(b);
    expect(contrastOf(clearColor, lightTokens.bg)).toBeGreaterThanOrEqual(4.5);
    await fireEvent.press(ui.getByLabelText("清空日志"));
    await waitFor(() => ui.getByLabelText(/确认清空/));
    const confirmLabel = ui.getByLabelText(/确认清空/).props.accessibilityLabel as string;
    const confirmBg = flattenStyle(nodeByLabel(ui, confirmLabel).props?.style).backgroundColor;
    const confirmColor = flattenStyle(
      textNodeByContent(ui, confirmLabel).props?.style,
    ).color;
    expect(typeof confirmBg).toBe("string");
    expect(typeof confirmColor).toBe("string");
    const [br, bgc, bb] = parseColor(confirmBg).rgb;
    expect(br).toBeGreaterThan(bgc);
    expect(br).toBeGreaterThan(bb);
    expect(contrastOf(confirmColor, confirmBg)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("⑰ High1 复合键脱敏（access_token/privateKey 等）", () => {
  it("复合键裸键值/JSON/data 对象均不落明文，正常词不误伤", async () => {
    const mod = loadFeedbackLog();
    mod.setFeedbackEnabled(true);
    await mod.clearFeedbackLogs();
    mod.logFeedback(
      "复合键 access_token=at-secret-1 refresh_token=rt-secret-2 client_secret=cs-secret-3 private_key=pk-secret-4",
    );
    mod.logFeedback(
      "驼峰 privateKey=pkcamel-secret-5 accessToken=atcamel-secret-6 signing_key=sk-secret-7 encryptionKey: ek-secret-8",
    );
    mod.logFeedback(
      'JSON {"access_token":"jsonat-secret-9","privateKey":"jsonpk-secret-10","client_secret":"jsoncs-secret-11"}',
    );
    mod.logFeedback("对象复合键", {
      access_token: "objat-secret-12",
      refreshToken: "objrt-secret-13",
      privateKey: "objpk-secret-14",
      signingKey: "objsk-secret-15",
      nested: { encryption_key: "objek-secret-16", masterKey: "objmk-secret-17" },
      monkey: "keep-monkey",
      author: "keep-author",
      keyboard: "keep-keyboard",
      note: "keep-note-17",
    });
    mod.logFeedback("正常词 monkey=keep-monkey-text author=keep-author-text");
    const secrets = [
      "at-secret-1", "rt-secret-2", "cs-secret-3", "pk-secret-4",
      "pkcamel-secret-5", "atcamel-secret-6", "sk-secret-7", "ek-secret-8",
      "jsonat-secret-9", "jsonpk-secret-10", "jsoncs-secret-11",
      "objat-secret-12", "objrt-secret-13", "objpk-secret-14",
      "objsk-secret-15", "objek-secret-16", "objmk-secret-17",
    ];
    const text = logsText(mod);
    for (const s of secrets) expect(text).not.toContain(s);
    expect(text).toMatch(/\*\*\*|已脱敏|redacted/i);
    for (const keep of [
      "keep-monkey", "keep-author", "keep-keyboard", "keep-note-17",
      "keep-monkey-text", "keep-author-text",
    ]) {
      expect(text).toContain(keep);
    }
    await mod.flushFeedbackLogs();
    const stored = await storedText();
    for (const s of secrets) expect(stored).not.toContain(s);
  });
});

describe("⑱ High1 编码代理 URL 脱敏", () => {
  it("proxy?url= 编码内层 userinfo/token/password 不落明文，host 与无秘密参数保留", async () => {
    const mod = loadFeedbackLog();
    mod.setFeedbackEnabled(true);
    await mod.clearFeedbackLogs();
    const inner =
      "https://alice:encuserinfo-secret@api.example.com/list?access_token=enctoken-secret&password=encpwd-secret&ac=list";
    mod.logFeedback(
      `网络 fetch 失败 proxy.example.com https://proxy.example.com/proxy?url=${encodeURIComponent(inner)}`,
    );
    // 双层编码（代理套代理/已编码地址再编码）：秘密子串仍可读，同样不得留
    const doubleInner = encodeURIComponent(
      "https://api.example.com/list?access_token=doubleenc-secret&ac=list",
    );
    mod.logFeedback(
      `请求 https://proxy.example.com/proxy?url=${encodeURIComponent(doubleInner)}`,
    );
    // 编码键名：access%5Ftoken（%5F 为下划线）
    mod.logFeedback("请求 https://api.example.com/?access%5Ftoken=enckey-secret&ac=list");
    // 无秘密的编码参数保留（不得整段 url= 一刀切丢诊断信息）
    mod.logFeedback(
      `请求 https://proxy.example.com/proxy?url=${encodeURIComponent(
        "https://api.example.com/list?ac=list&wd=keepword-18",
      )}`,
    );
    // 网络生产者真实路径：经代理地址请求失败入日志同样脱敏
    (globalThis as any).fetch = jest.fn(() =>
      delayedReject(new Error("proxy unreachable")),
    );
    await expect(
      fetchWithTimeout(
        `https://proxy.example.com/proxy?url=${encodeURIComponent(inner)}`,
        undefined,
        8000,
      ),
    ).rejects.toThrow();
    const secrets = [
      "encuserinfo-secret", "enctoken-secret", "encpwd-secret",
      "doubleenc-secret", "enckey-secret",
    ];
    const text = logsText(mod);
    for (const s of secrets) expect(text).not.toContain(s);
    expect(text).toContain("proxy.example.com");
    expect(text).toContain("keepword-18");
    await mod.flushFeedbackLogs();
    const stored = await storedText();
    for (const s of secrets) expect(stored).not.toContain(s);
  });
});

describe("⑲ Medium 超时日志", () => {
  it("自身超时记超时日志（脱敏）；外部主动 abort 不记", async () => {
    const mod = loadFeedbackLog();
    mod.setFeedbackEnabled(true);
    await mod.clearFeedbackLogs();
    // 挂起 fetch：只随 signal abort 拒绝（mock 延迟口径由超时 350ms 保证）
    (globalThis as any).fetch = jest.fn(
      (_url: any, init: any) =>
        new Promise((_resolve, reject) => {
          const signal = init?.signal;
          const onAbort = () =>
            reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          if (signal?.aborted) onAbort();
          else signal?.addEventListener?.("abort", onAbort);
        }),
    );
    await expect(
      fetchWithTimeout(
        "https://timeout-a.example.com/api?access_token=timeoutsecret-1",
        undefined,
        350,
      ),
    ).rejects.toThrow();
    await expect(
      fetchJson("https://timeout-b.example.com/api?ac=list", "", 350),
    ).rejects.toThrow();
    await waitFor(() => {
      const text = logsText(mod);
      expect(text).toMatch(/超时|timeout/i);
      expect(text).toContain("timeout-a.example.com");
      expect(text).toContain("timeout-b.example.com");
    });
    expect(logsText(mod)).not.toContain("timeoutsecret-1");
    // 外部主动 abort（切页/竞速落败）仍不记，防刷屏
    const ctrl = new AbortController();
    const pending = fetchWithTimeout(
      "https://external-abort.example.com/api?ac=list",
      { signal: ctrl.signal },
      8000,
    );
    const assertion = expect(pending).rejects.toThrow();
    await delayed(undefined);
    ctrl.abort();
    await assertion;
    expect(logsText(mod)).not.toContain("external-abort.example.com");
  });
});

describe("⑳ Medium 分享后不立即删 zip", () => {
  it("shareAsync 落定、导出流程结束后分享文件仍在（清理延后）", async () => {
    const mod = loadFeedbackLog();
    mod.setFeedbackEnabled(true);
    mod.logFeedback("分享保留-marker-sharekeep");
    const ui = await renderFeedback();
    await fireEvent.press(exportBtn(ui));
    await waitFor(() => expect(fbMocks().shareCalls).toHaveLength(1), { timeout: 5000 });
    await waitFor(() => expect(isDisabled(exportBtn(ui))).toBe(false));
    const sharedUri = String(fbMocks().shareCalls[0][0]);
    expect(sharedUri).toMatch(/\.zip($|\?)/);
    // 分享目标可能在分享面板关闭后才异步读取文件：导出流程内
    // 不得删除刚分享的 zip（延后清理下次导出/启动/延时均可）
    const deletedUris = fbMocks().deleteCalls.map((c) => String(c[0]));
    expect(deletedUris).not.toContain(sharedUri);
  });
});

describe("㉑ Medium 截图脱敏提示或隐藏输入", () => {
  it("导出前有截图含描述/屏幕的敏感提示，或截图时输入框被隐藏/遮蔽", async () => {
    const mod = loadFeedbackLog();
    mod.setFeedbackEnabled(true);
    mod.logFeedback("截图提示-marker-shotwarn");
    let uiRef: any = null;
    let shotInputVisible = true;
    fbMocks().capture = async () => {
      // 截图瞬间检查描述输入框是否仍以明文可见
      const input = uiRef ? descInput(uiRef) : null;
      if (!input) {
        shotInputVisible = false;
      } else {
        const style = flattenStyle(input.props?.style);
        const masked =
          input.props?.secureTextEntry === true ||
          style.opacity === 0 ||
          style.display === "none";
        shotInputVisible =
          !masked && String(input.props?.value ?? "").includes("shotsecret-1");
      }
      return delayed("QkFTRTY0UE5HREFUQQ==");
    };
    const ui = await renderFeedback();
    uiRef = ui;
    await fireEvent.changeText(
      descInput(ui),
      "编号 9 password=shotsecret-1 分类页打不开",
    );
    // 明确提示：截图会包含当前屏幕/问题描述输入，勿填密码等敏感信息
    const warned =
      /截图[^。\n]*(描述|输入|屏幕|可见|敏感|密码)/.test(joinedText(ui)) ||
      /(描述|输入)[^。\n]*截图/.test(joinedText(ui)) ||
      /screenshot[^.\n]*(description|input|screen|sensitive|password)/i.test(joinedText(ui));
    await fireEvent.press(exportBtn(ui));
    await waitFor(() => expect(fbMocks().shareCalls).toHaveLength(1), { timeout: 5000 });
    expect(warned || !shotInputVisible).toBe(true);
    // 包内文本（状态/日志）仍须脱敏
    expect(zipAllContent()).not.toContain("shotsecret-1");
  });
});

describe("㉒ Medium unhandled rejection 记录", () => {
  it("install 接未处理拒绝（任一机制），记异常日志并脱敏、幂等不重复", async () => {
    let result: { mechanisms: number; logsText: string } | null = null;
    const hermesOpts: any[] = [];
    const listenerFns: any[] = [];
    const origAddEventListener = (globalThis as any).addEventListener;
    (globalThis as any).HermesInternal = {
      enablePromiseRejectionTracker: (opts: any) => hermesOpts.push(opts),
    };
    (globalThis as any).addEventListener = (type: string, fn: any) => {
      if (type === "unhandledrejection") listenerFns.push(fn);
      else if (typeof origAddEventListener === "function") {
        origAddEventListener.call(globalThis, type, fn);
      }
    };
    try {
      await jest.isolateModulesAsync(async () => {
        const mod = require("../src/feedbackLog");
        mod.setFeedbackEnabled(true);
        await mod.clearFeedbackLogs();
        mod.installFeedbackErrorHandlers();
        mod.installFeedbackErrorHandlers();
        const err = new Error("unhandled-marker token=unhandledsecret-1");
        // 只触发最先命中的一种机制（真实运行时也只走一条链）
        let mechanisms = 0;
        const trackerOpts = hermesOpts.at(-1) ?? fbMocks().rejectionHandlers.at(-1);
        if (trackerOpts && typeof trackerOpts.onUnhandled === "function") {
          mechanisms += 1;
          trackerOpts.onUnhandled(1, err);
        } else if (listenerFns.length > 0) {
          mechanisms += 1;
          listenerFns.at(-1)({ reason: err, preventDefault: () => undefined });
        } else if (typeof (globalThis as any).onunhandledrejection === "function") {
          mechanisms += 1;
          (globalThis as any).onunhandledrejection({
            reason: err,
            preventDefault: () => undefined,
          });
        }
        result = { mechanisms, logsText: JSON.stringify(mod.getFeedbackLogs()) };
      });
    } finally {
      if (typeof origAddEventListener === "function") {
        (globalThis as any).addEventListener = origAddEventListener;
      } else {
        delete (globalThis as any).addEventListener;
      }
    }
    expect(result).not.toBeNull();
    // 须至少接通一种 unhandled rejection 机制
    expect(result!.mechanisms).toBeGreaterThan(0);
    expect(result!.logsText).toMatch(/异常|unhandled|未处理/i);
    expect(result!.logsText).toContain("unhandled-marker");
    expect(result!.logsText).not.toContain("unhandledsecret-1");
    // 重复 install 不重复记：同一拒绝只一条
    expect(result!.logsText.split("unhandled-marker")).toHaveLength(2);
  });
});

describe("㉓ High Authorization Bearer/Basic 与 x-api-key 脱敏", () => {
  it("头凭据各形态均不落内存/落盘，只遮方案名留后缀不算脱敏", async () => {
    const mod = loadFeedbackLog();
    mod.setFeedbackEnabled(true);
    await mod.clearFeedbackLogs();
    // Authorization 方案值：冒号/等号、大小写、tab 分隔、凭据含
    // 点/下划线/连字符/波浪后缀与 Basic 的 base64 填充后缀
    mod.logFeedback("请求头 Authorization: Bearer bearertok-23a.def_ghi-jkl~bearersuffix-23b");
    mod.logFeedback("请求头 authorization: basic dXNlcjpwYXNz-basicsecret-23c==");
    mod.logFeedback("请求头 Authorization=Bearer bearereq-secret-23d");
    mod.logFeedback("请求头 Authorization:\tBasic basic-tab-secret-23e==");
    // 无 Authorization 前缀的裸方案（异常/网络日志常见截断形态）
    mod.logFeedback("上游回包 bearer lowerbearer-secret-23f BEARER upperbearer-secret-23g");
    mod.logFeedback("上游回包 Basic barebasic-secret-23h==");
    // x-api-key 裸键值（冒号/等号/大小写）
    mod.logFeedback("请求头 x-api-key: xapicolon-secret-23i");
    mod.logFeedback("请求头 X-API-KEY=xapieq-secret-23j");
    // JSON 形
    mod.logFeedback(
      '头快照 {"Authorization":"Bearer jsonbearer-secret-23k","x-api-key":"jsonxapi-secret-23l","note":"keep-json-23"}',
    );
    mod.logFeedback("头快照 {'Authorization': 'Basic jsonbasic-secret-23m=='}");
    // data 对象（含嵌套 headers）
    mod.logFeedback("对象头快照", {
      Authorization: "Bearer objbearer-secret-23n",
      "x-api-key": "objxapi-secret-23o",
      headers: { authorization: "Basic objbasic-secret-23p==" },
      note: "keep-obj-23",
    });
    // 编码分隔符形：%3A 冒号、%20 空格、%2D 连字符（键名内）
    mod.logFeedback("编码头 Authorization%3A%20Bearer%20encbearer-secret-23q");
    mod.logFeedback("编码头 Authorization%3ABasic%20encbasic-secret-23r==");
    mod.logFeedback("编码头 x%2Dapi%2Dkey%3A%20encxapi-secret-23s");
    // 正常内容保留：host、无秘密参数、正常词不误伤
    mod.logFeedback(
      "正常请求 https://api.example.com/list?ac=list&wd=keepword-23 monkey=keep-monkey-23 author=keep-author-23 keyboard=keep-keyboard-23",
    );
    const secrets = [
      "bearertok-23a", "bearersuffix-23b", "basicsecret-23c",
      "bearereq-secret-23d", "basic-tab-secret-23e",
      "lowerbearer-secret-23f", "upperbearer-secret-23g",
      "barebasic-secret-23h", "xapicolon-secret-23i",
      "xapieq-secret-23j", "jsonbearer-secret-23k",
      "jsonxapi-secret-23l", "jsonbasic-secret-23m",
      "objbearer-secret-23n", "objxapi-secret-23o",
      "objbasic-secret-23p", "encbearer-secret-23q",
      "encbasic-secret-23r", "encxapi-secret-23s",
    ];
    const text = logsText(mod);
    for (const s of secrets) expect(text).not.toContain(s);
    expect(text).toMatch(/\*\*\*|已脱敏|redacted/i);
    for (const keep of [
      "keep-json-23", "keep-obj-23", "api.example.com", "ac=list",
      "keepword-23", "keep-monkey-23", "keep-author-23",
      "keep-keyboard-23",
    ]) {
      expect(text).toContain(keep);
    }
    await mod.flushFeedbackLogs();
    const stored = await storedText();
    for (const s of secrets) expect(stored).not.toContain(s);
  });
});

describe("㉔ Medium sign/signature/jwt、路径 token 与编码分隔符后缀", () => {
  it("sign/signature/jwt 本体与复合后缀形均不落明文，正常词保留", async () => {
    const mod = loadFeedbackLog();
    mod.setFeedbackEnabled(true);
    await mod.clearFeedbackLogs();
    // 查询参数本体
    mod.logFeedback(
      "请求 https://api.example.com/list?sign=querysign-secret-24a&signature=querysig-secret-24b&jwt=queryjwt-secret-24c&ac=list",
    );
    // 裸键值本体（冒号/等号）
    mod.logFeedback(
      "裸键值 sign: baresign-secret-24d signature=baresig-secret-24e jwt: barejwt-secret-24f",
    );
    // 复合后缀形：敏感词作后缀（snake/camel/全大写 JWT）
    mod.logFeedback(
      "复合键 app_sign=appsign-secret-24g request_signature=reqsig-secret-24h auth_jwt=authjwt-secret-24i",
    );
    mod.logFeedback(
      "驼峰 appSign: appsigncamel-secret-24j requestSignature: reqsigcamel-secret-24k userJwt: userjwt-secret-24l userJWT: userjwtcaps-secret-24m",
    );
    // 敏感键带后缀：sign_value/tokenValue 等不得因后缀绕过
    mod.logFeedback(
      "后缀键 sign_value=signvalue-secret-24n signature_value=sigvalue-secret-24o jwt_value=jwtvalue-secret-24p token_value=tokenvalue-secret-24q secret_value=secretvalue-secret-24r",
    );
    mod.logFeedback(
      "驼峰后缀 signValue: signvaluecamel-secret-24s tokenValue: tokenvaluecamel-secret-24t",
    );
    // JSON 与 data 对象（含嵌套、复合与后缀键）
    mod.logFeedback(
      'JSON {"sign":"jsonsign-secret-24u","signature":"jsonsig-secret-24v","jwt":"jsonjwt-secret-24w"}',
    );
    mod.logFeedback("对象签名快照", {
      sign: "objsign-secret-24x",
      signature: "objsig-secret-24y",
      jwt: "objjwt-secret-24z",
      appSign: "objappsign-secret-24aa",
      nested: { request_signature: "objreqsig-secret-24ab", token_value: "objtokenvalue-secret-24ac" },
      designer: "keep-designer-24",
      assigned: "keep-assigned-24",
      note: "keep-obj-24",
    });
    // 编码分隔符形：%3D 等号、%3A 冒号、%5F 下划线（复合/后缀键内）、
    // %2D 连字符（access-token 键内）
    mod.logFeedback(
      "编码键 sign%3Dencsign-secret-24ad signature%3Aencsig-secret-24ae jwt%3Dencjwt-secret-24af",
    );
    mod.logFeedback(
      "编码复合 app%5Fsign=encappsign-secret-24ag token%5Fvalue=enctokenvalue-secret-24ah access%2Dtoken=encaccesstoken-secret-24ai",
    );
    // 正常词不误伤（designer/assigned 含 sign 子串但非敏感键）
    mod.logFeedback("正常词 designer=keep-designer-text-24 assigned=keep-assigned-text-24");
    const secrets = [
      "querysign-secret-24a", "querysig-secret-24b", "queryjwt-secret-24c",
      "baresign-secret-24d", "baresig-secret-24e", "barejwt-secret-24f",
      "appsign-secret-24g", "reqsig-secret-24h", "authjwt-secret-24i",
      "appsigncamel-secret-24j", "reqsigcamel-secret-24k",
      "userjwt-secret-24l", "userjwtcaps-secret-24m",
      "signvalue-secret-24n", "sigvalue-secret-24o", "jwtvalue-secret-24p",
      "tokenvalue-secret-24q", "secretvalue-secret-24r",
      "signvaluecamel-secret-24s", "tokenvaluecamel-secret-24t",
      "jsonsign-secret-24u", "jsonsig-secret-24v", "jsonjwt-secret-24w",
      "objsign-secret-24x", "objsig-secret-24y", "objjwt-secret-24z",
      "objappsign-secret-24aa", "objreqsig-secret-24ab",
      "objtokenvalue-secret-24ac", "encsign-secret-24ad",
      "encsig-secret-24ae", "encjwt-secret-24af",
      "encappsign-secret-24ag", "enctokenvalue-secret-24ah",
      "encaccesstoken-secret-24ai",
    ];
    const text = logsText(mod);
    for (const s of secrets) expect(text).not.toContain(s);
    expect(text).toMatch(/\*\*\*|已脱敏|redacted/i);
    for (const keep of [
      "api.example.com", "ac=list", "keep-designer-24",
      "keep-assigned-24", "keep-obj-24", "keep-designer-text-24",
      "keep-assigned-text-24",
    ]) {
      expect(text).toContain(keep);
    }
    await mod.flushFeedbackLogs();
    const stored = await storedText();
    for (const s of secrets) expect(stored).not.toContain(s);
  });

  it("URL 路径段 token 与裸 JWT 路径段不落明文，正常路径保留", async () => {
    const mod = loadFeedbackLog();
    mod.setFeedbackEnabled(true);
    await mod.clearFeedbackLogs();
    // 带标签的路径段：/token/<值>/、/auth/<值> 等，值后跟正常段
    mod.logFeedback("请求 https://api.example.com/token/pathtoken-secret-25a/list?ac=list");
    mod.logFeedback("请求 https://api.example.com/auth/pathauth-secret-25b/list");
    mod.logFeedback("请求 https://api.example.com/access-token/pathaccesstoken-secret-25c/list");
    mod.logFeedback("请求 https://api.example.com/jwt/pathjwt-secret-25d/list");
    mod.logFeedback("请求 https://api.example.com/sign/pathsign-secret-25e/list");
    mod.logFeedback("请求 https://api.example.com/signature/pathsig-secret-25f/list");
    // 裸 JWT 形路径段（无标签，三段式）
    mod.logFeedback(
      "请求 https://api.example.com/callback/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJwYXRoand0c2VjcmV0MjVnIn0.pathjwtsig-secret-25h/list",
    );
    // 编码分隔符形：%2F 编码斜杠的路径段、proxy?url= 编码内层路径 token
    mod.logFeedback("请求 https://api.example.com%2Ftoken%2Fencpathtoken-secret-25i%2Flist");
    mod.logFeedback(
      `请求 https://proxy.example.com/proxy?url=${encodeURIComponent(
        "https://api.example.com/token/proxypathtoken-secret-25j/list?ac=list",
      )}`,
    );
    // 正常路径与参数保留（不得整段 URL 一刀切丢诊断信息）
    mod.logFeedback("正常请求 https://api.example.com/list/keep-path-25?ac=list&wd=keepword-25");
    const secrets = [
      "pathtoken-secret-25a", "pathauth-secret-25b",
      "pathaccesstoken-secret-25c", "pathjwt-secret-25d",
      "pathsign-secret-25e", "pathsig-secret-25f",
      "wYXRoand0c2VjcmV0MjVn", "pathjwtsig-secret-25h",
      "encpathtoken-secret-25i", "proxypathtoken-secret-25j",
    ];
    const text = logsText(mod);
    for (const s of secrets) expect(text).not.toContain(s);
    expect(text).toMatch(/\*\*\*|已脱敏|redacted/i);
    for (const keep of [
      "api.example.com", "proxy.example.com", "ac=list",
      "keep-path-25", "keepword-25",
    ]) {
      expect(text).toContain(keep);
    }
    await mod.flushFeedbackLogs();
    const stored = await storedText();
    for (const s of secrets) expect(stored).not.toContain(s);
  });
});

describe("㉕ Medium 脱敏残口 sig/authCode/access_code/session_id/pass/hash/salt/verification_code", () => {
  it("文本形：查询/裸键值/JSON/编码分隔符/大小写与驼峰蛇形对应形均不落内存/落盘，正常键保留", async () => {
    const mod = loadFeedbackLog();
    mod.setFeedbackEnabled(true);
    await mod.clearFeedbackLogs();
    // 查询参数形（审查残口八键原样）
    mod.logFeedback(
      "请求 https://api.example.com/list?sig=querysig-secret-26a&authCode=queryauthcode-secret-26b&access_code=queryaccesscode-secret-26c&session_id=querysessionid-secret-26d&pass=querypass-secret-26e&hash=queryhash-secret-26f&salt=querysalt-secret-26g&verification_code=queryverifycode-secret-26h&ac=list",
    );
    // 裸键值形（冒号/等号混排）
    mod.logFeedback(
      "裸键值 sig: baresig-secret-26i authCode=bareauthcode-secret-26j access_code: bareaccesscode-secret-26k session_id=bearsessionid-secret-26l",
    );
    mod.logFeedback(
      "裸键值 pass: barepass-secret-26m hash=barehash-secret-26n salt: baresalt-secret-26o verification_code=bareverifycode-secret-26p",
    );
    // 驼峰/蛇形对应形（同一秘密键的另一写法不得绕过）
    mod.logFeedback(
      "对应形 auth_code=snakeauthcode-secret-26q accessCode: camelaccesscode-secret-26r verificationCode=camelverifycode-secret-26s sessionId: camelsessionid-secret-26t",
    );
    // 大小写形
    mod.logFeedback(
      "大写形 SIG=uppersig-secret-26u AUTHCODE=upperauthcode-secret-26v ACCESS_CODE=upperaccesscode-secret-26w SESSION_ID=uppersessionid-secret-26x PASS=upperpass-secret-26y HASH=upperhash-secret-26z SALT=uppersalt-secret-26aa VERIFICATION_CODE=upperverifycode-secret-26ab",
    );
    // JSON 引号形（双引号与单引号）
    mod.logFeedback(
      'JSON {"sig":"jsonsig-secret-26ac","authCode":"jsonauthcode-secret-26ad","access_code":"jsonaccesscode-secret-26ae","session_id":"jsonsessionid-secret-26af","note":"keep-json-26"}',
    );
    mod.logFeedback(
      "JSON {'pass': 'jsonpass-secret-26ag', 'hash': 'jsonhash-secret-26ah', 'salt': 'jsonsalt-secret-26ai', 'verification_code': 'jsonverifycode-secret-26aj'}",
    );
    // 编码分隔符形：%3D 等号、%3A 冒号、%5F 下划线（键名内）
    mod.logFeedback(
      "编码键 sig%3Dencsig-secret-26ak authCode%3Aencauthcode-secret-26al access%5Fcode=encaccesscode-secret-26am session%5Fid%3Dencsessionid-secret-26an",
    );
    mod.logFeedback(
      "编码键 pass%3Dencpass-secret-26ao hash%3Aenchash-secret-26ap salt%3Dencsalt-secret-26aq verification%5Fcode%3Dencverifycode-secret-26ar",
    );
    // 正常键不误伤：泛化 *_code/*_id 与含敏感子串的正常词均保留
    mod.logFeedback(
      "正常请求 https://api.example.com/list?ac=list&status_code=keep-statuscode-26&error_code=keep-errorcode-26&user_id=keep-userid-26&video_id=keep-videoid-26 signal=keep-signal-26 passenger=keep-passenger-26 hashtag=keep-hashtag-26 salted=keep-salted-26 author=keep-author-26 verification_status=keep-verifystatus-26",
    );
    const secrets = [
      "querysig-secret-26a", "queryauthcode-secret-26b",
      "queryaccesscode-secret-26c", "querysessionid-secret-26d",
      "querypass-secret-26e", "queryhash-secret-26f",
      "querysalt-secret-26g", "queryverifycode-secret-26h",
      "baresig-secret-26i", "bareauthcode-secret-26j",
      "bareaccesscode-secret-26k", "bearsessionid-secret-26l",
      "barepass-secret-26m", "barehash-secret-26n",
      "baresalt-secret-26o", "bareverifycode-secret-26p",
      "snakeauthcode-secret-26q", "camelaccesscode-secret-26r",
      "camelverifycode-secret-26s", "camelsessionid-secret-26t",
      "uppersig-secret-26u", "upperauthcode-secret-26v",
      "upperaccesscode-secret-26w", "uppersessionid-secret-26x",
      "upperpass-secret-26y", "upperhash-secret-26z",
      "uppersalt-secret-26aa", "upperverifycode-secret-26ab",
      "jsonsig-secret-26ac", "jsonauthcode-secret-26ad",
      "jsonaccesscode-secret-26ae", "jsonsessionid-secret-26af",
      "jsonpass-secret-26ag", "jsonhash-secret-26ah",
      "jsonsalt-secret-26ai", "jsonverifycode-secret-26aj",
      "encsig-secret-26ak", "encauthcode-secret-26al",
      "encaccesscode-secret-26am", "encsessionid-secret-26an",
      "encpass-secret-26ao", "enchash-secret-26ap",
      "encsalt-secret-26aq", "encverifycode-secret-26ar",
    ];
    const text = logsText(mod);
    for (const s of secrets) expect(text).not.toContain(s);
    expect(text).toMatch(/\*\*\*|已脱敏|redacted/i);
    for (const keep of [
      "api.example.com", "ac=list", "keep-json-26",
      "keep-statuscode-26", "keep-errorcode-26", "keep-userid-26",
      "keep-videoid-26", "keep-signal-26", "keep-passenger-26",
      "keep-hashtag-26", "keep-salted-26", "keep-author-26",
      "keep-verifystatus-26",
    ]) {
      expect(text).toContain(keep);
    }
    await mod.flushFeedbackLogs();
    const stored = await storedText();
    for (const s of secrets) expect(stored).not.toContain(s);
  });

  it("data 形与文本形一致：八键及对应形（含嵌套）均不落内存/落盘，正常字段保留", async () => {
    const mod = loadFeedbackLog();
    mod.setFeedbackEnabled(true);
    await mod.clearFeedbackLogs();
    // data 对象八键原样
    mod.logFeedback("对象快照", {
      sig: "objsig-secret-26ba",
      authCode: "objauthcode-secret-26bb",
      access_code: "objaccesscode-secret-26bc",
      session_id: "objsessionid-secret-26bd",
      pass: "objpass-secret-26be",
      hash: "objhash-secret-26bf",
      salt: "objsalt-secret-26bg",
      verification_code: "objverifycode-secret-26bh",
      note: "keep-obj-26",
    });
    // 驼峰/蛇形对应形 + 嵌套对象
    mod.logFeedback("嵌套对象快照", {
      auth_code: "objsnakeauthcode-secret-26bi",
      accessCode: "objcamelaccesscode-secret-26bj",
      verificationCode: "objcamelverifycode-secret-26bk",
      sessionId: "objcamelsessionid-secret-26bl",
      nested: {
        sig: "objnestedsig-secret-26bm",
        pass: "objnestedpass-secret-26bn",
        hash: "objnestedhash-secret-26bo",
        salt: "objnestedsalt-secret-26bp",
      },
      // 正常字段不误伤（泛化 *_code/*_id 与含敏感子串的正常词）
      status_code: "keep-obj-statuscode-26",
      error_code: "keep-obj-errorcode-26",
      user_id: "keep-obj-userid-26",
      signal: "keep-obj-signal-26",
      passenger: "keep-obj-passenger-26",
      hashtag: "keep-obj-hashtag-26",
      salted: "keep-obj-salted-26",
      verification_status: "keep-obj-verifystatus-26",
    });
    const secrets = [
      "objsig-secret-26ba", "objauthcode-secret-26bb",
      "objaccesscode-secret-26bc", "objsessionid-secret-26bd",
      "objpass-secret-26be", "objhash-secret-26bf",
      "objsalt-secret-26bg", "objverifycode-secret-26bh",
      "objsnakeauthcode-secret-26bi", "objcamelaccesscode-secret-26bj",
      "objcamelverifycode-secret-26bk", "objcamelsessionid-secret-26bl",
      "objnestedsig-secret-26bm", "objnestedpass-secret-26bn",
      "objnestedhash-secret-26bo", "objnestedsalt-secret-26bp",
    ];
    const text = logsText(mod);
    for (const s of secrets) expect(text).not.toContain(s);
    expect(text).toMatch(/\*\*\*|已脱敏|redacted/i);
    for (const keep of [
      "keep-obj-26", "keep-obj-statuscode-26",
      "keep-obj-errorcode-26", "keep-obj-userid-26",
      "keep-obj-signal-26", "keep-obj-passenger-26",
      "keep-obj-hashtag-26", "keep-obj-salted-26",
      "keep-obj-verifystatus-26",
    ]) {
      expect(text).toContain(keep);
    }
    await mod.flushFeedbackLogs();
    const stored = await storedText();
    for (const s of secrets) expect(stored).not.toContain(s);
  });
});

describe("㉖ 脱敏三残口 fragment首参/JSON数值形/路径段标签八键", () => {
  it("fragment 首参：#sig=/#token=/#password= 等紧跟 # 的首参不落内存/落盘，正常 fragment 保留", async () => {
    const mod = loadFeedbackLog();
    mod.setFeedbackEnabled(true);
    await mod.clearFeedbackLogs();
    // 每条 URL 的秘密均为 fragment 首参（紧跟 #，无前置 &/? 边界）；
    // 首参后跟正常参数，正常参数须保留
    mod.logFeedback("请求 https://api.example.com/list#sig=fragsig-secret-27a&tab=keep-fragtab-27");
    mod.logFeedback("请求 https://api.example.com/list#token=fragtoken-secret-27b&tab=keep-fragtab-27");
    mod.logFeedback("请求 https://api.example.com/list#password=fragpassword-secret-27c");
    mod.logFeedback("请求 https://api.example.com/list?ac=list#authCode=fragauthcode-secret-27d");
    mod.logFeedback("请求 https://api.example.com/list#access_code=fragaccesscode-secret-27e");
    mod.logFeedback("请求 https://api.example.com/list#session_id=fragsessionid-secret-27f");
    mod.logFeedback("请求 https://api.example.com/list#pass=fragpass-secret-27g");
    mod.logFeedback("请求 https://api.example.com/list#hash=fraghash-secret-27h");
    mod.logFeedback("请求 https://api.example.com/list#salt=fragsalt-secret-27i");
    mod.logFeedback("请求 https://api.example.com/list#verification_code=fragverifycode-secret-27j");
    mod.logFeedback("请求 https://api.example.com/list#access_token=fragaccesstoken-secret-27k");
    mod.logFeedback("请求 https://api.example.com/list#auth=fragauth-secret-27l");
    mod.logFeedback("请求 https://api.example.com/list#key=fragkey-secret-27m");
    mod.logFeedback("请求 https://api.example.com/list#session=fragsession-secret-27n");
    mod.logFeedback("请求 https://api.example.com/list#sign=fragsign-secret-27o");
    mod.logFeedback("请求 https://api.example.com/list#jwt=fragjwt-secret-27p");
    // 大小写形
    mod.logFeedback("请求 https://api.example.com/list#SIG=fraguppersig-secret-27q");
    mod.logFeedback("请求 https://api.example.com/list#TOKEN=fraguppertoken-secret-27r");
    // 编码分隔符形：%23 为编码后的 #、%3D 为编码后的 =
    mod.logFeedback("请求 https://api.example.com/list%23sig%3Dencfragsig-secret-27s");
    mod.logFeedback("请求 https://api.example.com/list%23token%3Dencfragtoken-secret-27t");
    // 代理编码内层地址的 fragment 首参
    mod.logFeedback(
      `请求 https://proxy.example.com/proxy?url=${encodeURIComponent(
        "https://api.example.com/list#password=proxyfragpassword-secret-27u",
      )}`,
    );
    // 正常 fragment 不误伤：普通参数、含敏感子串的正常词、纯锚点、hash 路由
    mod.logFeedback(
      "正常请求 https://api.example.com/list#section=keep-section-27&page=keep-page-27&chapter=keep-chapter-27",
    );
    mod.logFeedback(
      "正常请求 https://api.example.com/list#signal=keep-signal-27&passenger=keep-passenger-27&hashtag=keep-hashtag-27&status_code=keep-statuscode-27&author=keep-author-27",
    );
    mod.logFeedback("正常请求 https://api.example.com/list#keep-anchor-27");
    mod.logFeedback("正常请求 https://api.example.com/#/list/keep-route-27");
    const secrets = [
      "fragsig-secret-27a", "fragtoken-secret-27b",
      "fragpassword-secret-27c", "fragauthcode-secret-27d",
      "fragaccesscode-secret-27e", "fragsessionid-secret-27f",
      "fragpass-secret-27g", "fraghash-secret-27h",
      "fragsalt-secret-27i", "fragverifycode-secret-27j",
      "fragaccesstoken-secret-27k", "fragauth-secret-27l",
      "fragkey-secret-27m", "fragsession-secret-27n",
      "fragsign-secret-27o", "fragjwt-secret-27p",
      "fraguppersig-secret-27q", "fraguppertoken-secret-27r",
      "encfragsig-secret-27s", "encfragtoken-secret-27t",
      "proxyfragpassword-secret-27u",
    ];
    const text = logsText(mod);
    for (const s of secrets) expect(text).not.toContain(s);
    expect(text).toMatch(/\*\*\*|已脱敏|redacted/i);
    for (const keep of [
      "api.example.com", "proxy.example.com", "ac=list",
      "tab=keep-fragtab-27", "section=keep-section-27",
      "page=keep-page-27", "chapter=keep-chapter-27",
      "signal=keep-signal-27", "passenger=keep-passenger-27",
      "hashtag=keep-hashtag-27", "status_code=keep-statuscode-27",
      "author=keep-author-27", "keep-anchor-27", "keep-route-27",
    ]) {
      expect(text).toContain(keep);
    }
    await mod.flushFeedbackLogs();
    const stored = await storedText();
    for (const s of secrets) expect(stored).not.toContain(s);
  });

  it("JSON 数值形：{\"password\":123456} 等无引号数值不落内存/落盘，正常数值保留", async () => {
    const mod = loadFeedbackLog();
    mod.setFeedbackEnabled(true);
    await mod.clearFeedbackLogs();
    // 双引号 JSON 数值形（秘密为纯数字、无引号包裹）
    mod.logFeedback('响应 {"password":987271001,"note":"keep-jsonnum-27"}');
    mod.logFeedback('响应 {"token":987271002,"sig":987271003,"authCode":987271004}');
    mod.logFeedback('响应 {"access_code":987271005,"session_id":987271006,"pass":987271007}');
    mod.logFeedback('响应 {"hash":987271008,"salt":987271009,"verification_code":987271010}');
    mod.logFeedback('响应 {"access_token":987271011,"privateKey":987271012,"sessionId":987271013}');
    // 单引号键、冒号两侧空格、小数形
    mod.logFeedback("响应 {'token': 987271014, 'password' : 987271015}");
    mod.logFeedback('响应 {"verification_code":987271016.5}');
    // 嵌套对象与数组内的 JSON 数值形
    mod.logFeedback('响应 {"outer":{"password":987271017},"list":[{"token":987271018}]}');
    // 编码分隔符形：%7B/%22/%3A/%7D 解码后为 {"password":数值}
    mod.logFeedback("响应 %7B%22password%22%3A987271019%7D");
    // data 对象数值形与文本形一致（敏感键数值同样遮蔽）
    mod.logFeedback("对象快照", {
      password: 987271020,
      nested: { token: 987271021, sig: 987271022 },
      note: "keep-objnum-27",
    });
    // 正常数值不误伤：文本 JSON 与 data 形的普通数值字段原样保留
    mod.logFeedback(
      '正常响应 {"status_code":200271,"error_code":404271,"user_id":882710,"page":271,"count":123271}',
    );
    mod.logFeedback("正常对象快照", {
      status_code: 200272,
      error_code: 404272,
      user_id: 882711,
      page: 272,
      count: 123272,
      duration_ms: 345272,
    });
    const secrets = [
      "987271001", "987271002", "987271003", "987271004",
      "987271005", "987271006", "987271007", "987271008",
      "987271009", "987271010", "987271011", "987271012",
      "987271013", "987271014", "987271015", "987271016",
      "987271017", "987271018", "987271019", "987271020",
      "987271021", "987271022",
    ];
    const text = logsText(mod);
    for (const s of secrets) expect(text).not.toContain(s);
    expect(text).toMatch(/\*\*\*|已脱敏|redacted/i);
    for (const keep of [
      "keep-jsonnum-27", "keep-objnum-27",
      "200271", "404271", "882710", "123271",
      "200272", "404272", "882711", "123272", "345272",
    ]) {
      expect(text).toContain(keep);
    }
    await mod.flushFeedbackLogs();
    const stored = await storedText();
    for (const s of secrets) expect(stored).not.toContain(s);
  });

  it("路径段标签八键：/sig/<值>/ 等不落内存/落盘，正常路径段保留", async () => {
    const mod = loadFeedbackLog();
    mod.setFeedbackEnabled(true);
    await mod.clearFeedbackLogs();
    // 残口八键作路径段标签：/标签/<值>/，值后跟正常段须保留
    mod.logFeedback("请求 https://api.example.com/sig/pathsig-secret-27a/list?ac=list");
    mod.logFeedback("请求 https://api.example.com/authCode/pathauthcode-secret-27b/list");
    mod.logFeedback("请求 https://api.example.com/access_code/pathaccesscode-secret-27c/list");
    mod.logFeedback("请求 https://api.example.com/session_id/pathsessionid-secret-27d/list");
    mod.logFeedback("请求 https://api.example.com/pass/pathpass-secret-27e/list");
    mod.logFeedback("请求 https://api.example.com/hash/pathhash-secret-27f/list");
    mod.logFeedback("请求 https://api.example.com/salt/pathsalt-secret-27g/list");
    mod.logFeedback("请求 https://api.example.com/verification_code/pathverifycode-secret-27h/list");
    // 驼峰/蛇形对应形作路径段标签
    mod.logFeedback("请求 https://api.example.com/auth_code/pathsnakeauthcode-secret-27i/list");
    mod.logFeedback("请求 https://api.example.com/accessCode/pathcamelaccesscode-secret-27j/list");
    mod.logFeedback("请求 https://api.example.com/verificationCode/pathcamelverifycode-secret-27k/list");
    mod.logFeedback("请求 https://api.example.com/sessionId/pathcamelsessionid-secret-27l/list");
    // 大小写形（值在路径末尾、无后续段）
    mod.logFeedback("请求 https://api.example.com/SIG/pathuppersig-secret-27m");
    mod.logFeedback("请求 https://api.example.com/PASS/pathupperpass-secret-27n");
    // 编码分隔符形：%2F 编码斜杠的路径段、代理编码内层路径标签
    mod.logFeedback("请求 https://api.example.com%2Fsig%2Fencpathsig-secret-27o%2Flist");
    mod.logFeedback(
      `请求 https://proxy.example.com/proxy?url=${encodeURIComponent(
        "https://api.example.com/verification_code/proxypathverifycode-secret-27p/list?ac=list",
      )}`,
    );
    // 正常路径段不误伤：含敏感子串的正常词、泛化 *_code/*_id、普通路径
    mod.logFeedback("正常请求 https://api.example.com/signal/keep-signalpath-27/list");
    mod.logFeedback("正常请求 https://api.example.com/passenger/keep-passengerpath-27/list");
    mod.logFeedback("正常请求 https://api.example.com/hashtag/keep-hashtagpath-27/list");
    mod.logFeedback("正常请求 https://api.example.com/salted/keep-saltedpath-27/list");
    mod.logFeedback("正常请求 https://api.example.com/status_code/keep-statuscodepath-27/list");
    mod.logFeedback("正常请求 https://api.example.com/error_code/keep-errorcodepath-27/list");
    mod.logFeedback("正常请求 https://api.example.com/user_id/keep-useridpath-27/list");
    mod.logFeedback("正常请求 https://api.example.com/verification_status/keep-verifystatuspath-27/list");
    mod.logFeedback("正常请求 https://api.example.com/list/keep-path-27?ac=list&wd=keepword-27");
    const secrets = [
      "pathsig-secret-27a", "pathauthcode-secret-27b",
      "pathaccesscode-secret-27c", "pathsessionid-secret-27d",
      "pathpass-secret-27e", "pathhash-secret-27f",
      "pathsalt-secret-27g", "pathverifycode-secret-27h",
      "pathsnakeauthcode-secret-27i", "pathcamelaccesscode-secret-27j",
      "pathcamelverifycode-secret-27k", "pathcamelsessionid-secret-27l",
      "pathuppersig-secret-27m", "pathupperpass-secret-27n",
      "encpathsig-secret-27o", "proxypathverifycode-secret-27p",
    ];
    const text = logsText(mod);
    for (const s of secrets) expect(text).not.toContain(s);
    expect(text).toMatch(/\*\*\*|已脱敏|redacted/i);
    for (const keep of [
      "api.example.com", "proxy.example.com", "ac=list",
      "keep-signalpath-27", "keep-passengerpath-27",
      "keep-hashtagpath-27", "keep-saltedpath-27",
      "keep-statuscodepath-27", "keep-errorcodepath-27",
      "keep-useridpath-27", "keep-verifystatuspath-27",
      "keep-path-27", "keepword-27",
    ]) {
      expect(text).toContain(keep);
    }
    await mod.flushFeedbackLogs();
    const stored = await storedText();
    for (const s of secrets) expect(stored).not.toContain(s);
  });
});
