// QA 基线（包D：帮助与反馈诚实语义 Low 1-6,8-11；先红后绿，只 QA 改用例）
// 1 入口徽标开关+条数订阅刷新；2 关日志先记后关单条；3 开关单聚焦；
// 4 描述 maxLength2000+计数；5 草稿离页保留、导出后清；6 截图明示反馈页
//   +来源轨迹+质量0.8；8 脱敏只替换秘密段、普通%编码保真；9 文件名毫秒
//   +随机唯一；10 确认行同禁用口径+自动收起；11 后补catch不误记异常。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Switch, Text } from "react-native";
import { Harness } from "./harness";
import { FeedbackPage } from "../src/Feedback";
import { ProfileHome } from "../src/Profile";
import { I18N } from "../src/i18n";
import {
  clearFeedbackLogs,
  getFeedbackLogs,
  logFeedback,
  redactFeedbackText,
  resetFeedbackState,
  setFeedbackEnabled,
} from "../src/feedbackLog";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

type Mocks = {
  shareCalls: any[][];
  share: (...a: any[]) => Promise<any>;
  captureCalls: any[][];
  zipFiles: Record<string, Uint8Array>[];
  deleteCalls: any[][];
};
const mocks = (): Mocks => (globalThis as any).__packDMocks as Mocks;
jest.mock("react-native-view-shot", () => ({
  __esModule: true,
  default: () => null,
  captureScreen: async (...a: any[]) => {
    ((globalThis as any).__packDMocks as Mocks).captureCalls.push(a);
    return "QkFTRTY0UE5HREFUQQ==";
  },
  captureRef: async () => "QkFTRTY0UE5HREFUQQ==",
}), { virtual: true });
jest.mock("fflate", () => ({
  zipSync: (files: Record<string, Uint8Array>) => {
    ((globalThis as any).__packDMocks as Mocks).zipFiles.push(files);
    return new Uint8Array([80, 75, 3, 4]);
  },
  strToU8: (s: string) => new TextEncoder().encode(s),
  strFromU8: (u: Uint8Array) => new TextDecoder().decode(u),
}), { virtual: true });
jest.mock("expo-sharing", () => ({
  isAvailableAsync: async () => true,
  shareAsync: (...a: any[]) => {
    const m = (globalThis as any).__packDMocks as Mocks;
    m.shareCalls.push(a);
    return m.share(...a);
  },
}), { virtual: true });
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  documentDirectory: "file:///docs/",
  EncodingType: { UTF8: "utf8", Base64: "base64" },
  writeAsStringAsync: async () => undefined,
  readAsStringAsync: async () => "QkFTRTY0UE5HREFUQQ==",
  getInfoAsync: async () => ({ exists: true, size: 1024 }),
  deleteAsync: async (...a: any[]) => {
    ((globalThis as any).__packDMocks as Mocks).deleteCalls.push(a);
  },
  makeDirectoryAsync: async () => undefined,
}));

const renderFeedback = async () => render(<Harness>{(ctx) => <FeedbackPage ctx={ctx} />}</Harness>);
const allTexts = (ui: any): string[] => {
  const out: string[] = [];
  const walk = (n: any) => {
    if (!n || typeof n !== "object") return;
    const tn = typeof n.type === "string" ? n.type : n.type?.displayName || n.type?.name || "";
    if (n.type === Text || tn === "Text") {
      const flat = (c: any): string =>
        c == null || typeof c === "boolean" ? "" : typeof c === "string" || typeof c === "number" ? String(c)
        : Array.isArray(c) ? c.map(flat).join("") : "";
      out.push(flat(n.props?.children));
    }
    (n.children || []).forEach(walk);
  };
  walk(ui.container);
  return out;
};
const stateJson = () => JSON.parse(new TextDecoder().decode(mocks().zipFiles.at(-1)!["state.json"]));

beforeEach(async () => {
  await AsyncStorage.clear();
  (globalThis as any).__packDMocks = {
    shareCalls: [], share: async () => undefined, captureCalls: [], zipFiles: [], deleteCalls: [],
  } satisfies Mocks;
  setFeedbackEnabled(true);
  await clearFeedbackLogs();
});
afterEach(async () => {
  jest.restoreAllMocks();
  delete (globalThis as any).HermesInternal;
  await act(async () => { cleanup(); });
});

describe("包D-1 入口徽标", () => {
  it("我的页帮助与反馈徽标显开关+条数并随日志订阅刷新", async () => {
    setFeedbackEnabled(false);
    const ui = await render(<Harness>{(ctx) => <ProfileHome ctx={ctx} onOpenPage={() => {}} />}</Harness>);
    expect(allTexts(ui).join(" ")).toMatch(/未开启\s*·\s*0\s*条/);
    await act(async () => {
      setFeedbackEnabled(true);
      await clearFeedbackLogs();
      logFeedback("操作 测试甲");
      logFeedback("操作 测试乙");
    });
    await waitFor(() => expect(allTexts(ui).join(" ")).toMatch(/已开启\s*·\s*2\s*条/));
  });
  it("新 i18n 键三语齐全", () => {
    for (const lang of ["zh-CN", "zh-TW", "en"] as const) {
      expect(typeof I18N[lang].feedbackBadge).toBe("string");
      expect(I18N[lang].feedbackBadge).toContain("{v0}");
      expect(I18N[lang].feedbackBadge).toContain("{v1}");
    }
  });
});

describe("包D-2/3 诊断开关", () => {
  it("关闭先记后关：关/开各单条落日志", async () => {
    const ui = await renderFeedback();
    const row = () => ui.getAllByLabelText("诊断日志").find((n: any) => n.props.accessibilityRole === "switch")!;
    await fireEvent.press(row());
    const offLogs = getFeedbackLogs().map((l) => l.message).filter((m) => m.includes("诊断日志="));
    expect(offLogs).toEqual([expect.stringContaining("诊断日志=关")]);
    await fireEvent.press(row());
    const all = getFeedbackLogs().map((l) => l.message).filter((m) => m.includes("诊断日志="));
    expect(all).toHaveLength(2);
    expect(all[1]).toContain("诊断日志=开");
  });
  it("单聚焦：同 label 只有一个 switch，内层 Switch 对读屏隐藏且无 label", async () => {
    const ui = await renderFeedback();
    const labelled = ui.getAllByLabelText("诊断日志");
    expect(labelled).toHaveLength(1);
    expect(labelled[0].props.accessibilityRole).toBe("switch");
    const switches: any[] = [];
    const walkSw = (n: any) => { if (!n || typeof n !== "object") return; if (n.type === Switch || n.type === "RCTSwitch") switches.push(n); (n.children || []).forEach(walkSw); };
    walkSw(ui.container);
    expect(switches.length).toBeGreaterThan(0);
    for (const s of switches) {
      expect(s.props.accessibilityLabel).toBeUndefined();
      expect(
        s.props.accessibilityElementsHidden === true ||
        s.props.importantForAccessibility === "no-hide-descendants",
      ).toBe(true);
    }
  });
});

describe("包D-4/5 描述上限计数与草稿", () => {
  it("maxLength=2000 且计数随输入更新", async () => {
    const ui = await renderFeedback();
    const input = ui.getByLabelText("问题描述");
    expect(input.props.maxLength).toBe(2000);
    await fireEvent.changeText(input, "abc编号1");
    expect(allTexts(ui).join(" ")).toContain("6/2000");
    await fireEvent.changeText(input, "");
  });
  it("草稿离页保留，导出分享关闭后清除", async () => {
    const first = await renderFeedback();
    await fireEvent.changeText(first.getByLabelText("问题描述"), "编号2 草稿内容");
    await act(async () => { cleanup(); });
    const second = await renderFeedback();
    expect(second.getByLabelText("问题描述").props.value).toBe("编号2 草稿内容");
    await fireEvent.press(second.getByLabelText("导出反馈报告"));
    await waitFor(() => expect(mocks().shareCalls).toHaveLength(1));
    await waitFor(() => expect(second.getByLabelText("问题描述").props.value).toBe(""));
    await act(async () => { cleanup(); });
    const third = await renderFeedback();
    expect(third.getByLabelText("问题描述").props.value).toBe("");
  });
});

describe("包D-5b 草稿与恢复出厂", () => {
  it("恢复出厂清草稿（不残留敏感描述）", async () => {
    const first = await renderFeedback();
    await fireEvent.changeText(first.getByLabelText("问题描述"), "恢复出厂应清草稿");
    await act(async () => { cleanup(); });
    await resetFeedbackState();
    setFeedbackEnabled(true);
    const second = await renderFeedback();
    expect(second.getByLabelText("问题描述").props.value).toBe("");
    await act(async () => { cleanup(); });
  });
});

describe("包D-6/9 截图语义与文件名", () => {
  it("截图质量0.8、state 标明反馈页+最近操作轨迹、提示文案明示非故障页", async () => {
    logFeedback("操作 首页 打开点击");
    logFeedback("操作 搜索 提交: 长征");
    const ui = await renderFeedback();
    expect(allTexts(ui).join(" ")).toMatch(/帮助与反馈页/);
    expect(allTexts(ui).join(" ")).toMatch(/非故障|不是故障|并非故障/);
    await fireEvent.press(ui.getByLabelText("导出反馈报告"));
    await waitFor(() => expect(mocks().shareCalls).toHaveLength(1));
    expect(mocks().captureCalls[0][0]).toMatchObject({ format: "jpg", quality: 0.8 });
    const st = stateJson();
    expect(String(st.screenshotPage)).toMatch(/帮助与反馈|feedback/i);
    expect(JSON.stringify(st.recentActions)).toContain("搜索");
    expect(st.descriptionTruncated).toBe(false);
  });
  it("同秒两次导出文件名唯一（毫秒+随机后缀）", async () => {
    const ui = await renderFeedback();
    await fireEvent.press(ui.getByLabelText("导出反馈报告"));
    await waitFor(() => expect(mocks().shareCalls).toHaveLength(1));
    await fireEvent.press(ui.getByLabelText("导出反馈报告"));
    await waitFor(() => expect(mocks().shareCalls).toHaveLength(2));
    const [a, b] = mocks().shareCalls.map((c) => String(c[0]));
    expect(a).toMatch(/luna-feedback-\d{14}-\d{3}-[a-z0-9]+\.zip$/);
    expect(b).toMatch(/luna-feedback-\d{14}-\d{3}-[a-z0-9]+\.zip$/);
    expect(a).not.toBe(b);
  });
});

describe("包D-8 脱敏保真", () => {
  it("普通百分号编码不改写", () => {
    expect(redactFeedbackText("搜索 a%20b 片名%2F续集 路径%3Fq")).toBe("搜索 a%20b 片名%2F续集 路径%3Fq");
    expect(redactFeedbackText("wd=keep%20word&ac=list")).toBe("wd=keep%20word&ac=list");
  });
  it("编码秘密仍遮且其余原文保真（代理/头/键）", () => {
    const inner = "https://alice:encuserinfo-secret@api.example.com/list?access_token=tokval18x&ac=list&wd=keepword-18";
    const out = redactFeedbackText(`请求 https://proxy.example.com/proxy?url=${encodeURIComponent(inner)}`);
    expect(out).not.toContain("encuserinfo-secret");
    expect(out).not.toContain("tokval18x");
    expect(out).toContain("proxy.example.com");
    expect(out).toContain("keepword-18");
    expect(out).toContain("%3A%2F%2F"); // 未命中段编码原样保留
    const head = redactFeedbackText("编码头 Authorization%3A%20Bearer%20encbearer-secret");
    expect(head).not.toContain("encbearer-secret");
    expect(head).toContain("Authorization%3A%20Bearer%20***");
    const key = redactFeedbackText("编码键 sign%3Dencsign-secret 正常 a%20b");
    expect(key).not.toContain("encsign-secret");
    expect(key).toContain("sign%3D***");
    expect(key).toContain("a%20b");
  });
});

describe("包D-10 确认清空口径", () => {
  it("导出中确认行禁用并自动收起，导出中途不能清日志", async () => {
    logFeedback("操作 待清日志");
    let releaseShare: () => void = () => {};
    mocks().share = () => new Promise<void>((res) => { releaseShare = res; });
    const ui = await renderFeedback();
    await fireEvent.press(ui.getByLabelText("清空日志"));
    expect(ui.getByLabelText("确认清空日志")).toBeTruthy();
    await fireEvent.press(ui.getByLabelText("导出反馈报告"));
    await waitFor(() => expect(mocks().shareCalls).toHaveLength(1));
    const confirm = ui.queryByLabelText("确认清空日志");
    if (confirm) {
      expect(confirm.props.disabled ?? confirm.props.accessibilityState?.disabled).toBe(true);
      await fireEvent.press(confirm);
      expect(getFeedbackLogs().length).toBeGreaterThan(0);
    }
    await act(async () => { releaseShare(); });
  });
  it("条数归零确认行自动收起", async () => {
    logFeedback("操作 待清日志2");
    const ui = await renderFeedback();
    await fireEvent.press(ui.getByLabelText("清空日志"));
    expect(ui.getByLabelText("确认清空日志")).toBeTruthy();
    await act(async () => { await clearFeedbackLogs(); });
    await waitFor(() => expect(ui.queryByLabelText("确认清空日志")).toBeNull());
  });
});

describe("包D-11 后补 catch", () => {
  it("onHandled 后对应异常条目撤销；真未处理保留；清空后不复活", async () => {
    const hermesOpts: any[] = [];
    (globalThis as any).HermesInternal = {
      enablePromiseRejectionTracker: (opts: any) => hermesOpts.push(opts),
    };
    await jest.isolateModulesAsync(async () => {
      const mod = require("../src/feedbackLog");
      mod.setFeedbackEnabled(true);
      await mod.clearFeedbackLogs();
      mod.installFeedbackErrorHandlers();
      const opts = hermesOpts.at(-1);
      expect(typeof opts.onHandled).toBe("function");
      opts.onUnhandled(7, new Error("late-caught-marker"));
      opts.onHandled(7);
      expect(JSON.stringify(mod.getFeedbackLogs())).not.toContain("late-caught-marker");
      opts.onUnhandled(8, new Error("true-unhandled-marker"));
      expect(JSON.stringify(mod.getFeedbackLogs())).toContain("true-unhandled-marker");
      await mod.clearFeedbackLogs();
      opts.onHandled(8);
      expect(mod.getFeedbackLogs()).toHaveLength(0);
    });
  });
});
