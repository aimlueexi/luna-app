// QA 用例（测试先行，2026-12-23 搜索区头批 UI 验收 84/90 M1 + 代码审查
// M1/Low1-Low4，修前应红）。只 QA 改用例，不改业务代码。断言即验收标准：
// UI-M1 本地+源站双网格断行：本地卡与源站卡须同处一个连续网格
//   （单个 flexWrap 容器、直属 cell 依次为本地→源站），本地 1 张时
//   源站卡须紧跟补满同一行，不得另起一网格断行；仅本地/仅源站照常。
// 审查-M1 全源不支持搜索：搜索中不得显「已查 0/0 个源」；落定不得
//   误报「没有找到匹配结果」，须显源不可用态（复用 searchUnavailable
//   文案）+「重新搜索」重试入口；被跳过源首轮零 wd 请求。点重试后
//   须真正重开一轮（再记跳过日志或探活发请求上屏结果），且仍不得
//   误报没找到/0/0。有本地结果时同样须给不可用提示+重试（与 Low3 同类）。
// Low1 跳过日志防抖前逐键：防抖窗口内逐键输入不得逐键记「跳过源」
//   日志；落定后只记一条，且关键词为最终词、两类计数正确。
// Low2 英文双空格/单复数：区头与卡片副行英文须单空格且单复数正确
//   （1 result / 1 source / Checked 0/1 source…；2 results /
//   2 sources / 0 results），不得「1  results」「1 sources」。
// Low3 仅本地+源站全失败：本地卡照常上屏的同时须有持久的源不可用
//   提示+「重新搜索」重试（不能只有一闪而过的 Toast）；重试成功后
//   源站结果上屏、提示消失、区头计数更新。
// Low4 死状态/死键：_searchSkipped 状态（只写不读）与
//   searchSkippedUnsupported/searchSkippedCircuit 两键（三语）及
//   round.skipped 死字段须删除（静态断言，开发删后 grep 复核同口径）。
// 性能/CI 稳定：deferred 门控、条件等待终态，无固定真实 sleep
// （Low1 防抖窗用测试接缝放大到 1500ms 防 CI 抖动误判）。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");
import App, { __setSearchDebounceMsForTest } from "../App";
import { clearFeedbackLogs, getFeedbackLogs, setFeedbackEnabled } from "../src/feedbackLog";
import { unwrapProxyUrl } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const res = (body: any, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
});
const vod = (id: number, name: string, year = 2016) => ({
  vod_id: id, vod_name: name, vod_pic: "https://img.example.com/p.jpg",
  type_name: "电影", vod_year: year, vod_hits: 100,
  vod_play_url: "第1集$https://a.com/1.m3u8",
});
const api = (h: string) => `https://cms-${h}.example.com/api`;
const src = (h: string, extra: any = {}) => ({
  id: h, name: `源${h.toUpperCase()}`, api: api(h), enabled: true, ...extra,
});
const histLocal = (id: string, title: string) => ({
  id, title, poster: "https://img.example.com/local.jpg",
  category: "电影", year: "2016", progress: 40, currentEpisode: 1, episodes: 1,
  watchedAt: Date.now(), timeLeft: "", episodeUrls: ["https://a.com/1.m3u8"],
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
const hangUntilAbort = (init?: any) =>
  new Promise((_res, rej) => {
    const sig = init?.signal;
    if (sig?.aborted) rej(Object.assign(new Error("aborted"), { name: "AbortError" }));
    else sig?.addEventListener?.("abort", () =>
      rej(Object.assign(new Error("aborted"), { name: "AbortError" })));
  });
const gated = (gate: ReturnType<typeof deferred<any>>, init?: any) =>
  Promise.race([gate.promise, hangUntilAbort(init)]);

let requested: string[] = [];
let rule: ((u: string, init?: any) => any) | null = null;
const mockFetch = jest.fn(async (url: string, init?: any) => {
  const u = unwrapProxyUrl(String(url));
  requested.push(u);
  if (rule) {
    const r = rule(u, init);
    if (r !== undefined) return r;
  }
  if (u.includes("search_subjects")) return res({ subjects: [] });
  return res({ list: [], class: [] });
});
const wdReqs = () => requested.filter((u) => u.includes("wd="));

async function seed(opts: { sources?: any[]; history?: any[]; health?: any; lang?: string } = {}) {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", opts.lang ?? "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-feedback-enabled", "1");
  await AsyncStorage.setItem("luna-video-sources", JSON.stringify(opts.sources ?? [
    src("a", { isDefault: true }), src("b"), src("c"),
  ]));
  if (opts.history) await AsyncStorage.setItem("luna-watch-history", JSON.stringify(opts.history));
  if (opts.health) await AsyncStorage.setItem("luna-source-health", JSON.stringify(opts.health));
}
const unsupported = { fails: 1, lastMs: 100, lastOkAt: Date.now(), lastFailAt: Date.now(), unsupportedSearch: true };

async function openSearch(u: any, q: string) {
  await fireEvent.press(u.getByLabelText("搜索"));
  await fireEvent.changeText(u.getByLabelText(/搜索片名/), q);
}
const wdRule = (byHost: Record<string, any[]>) => (u: string) => {
  if (!u.includes("wd=")) return undefined;
  const host = Object.keys(byHost).find((h) => u.includes(`cms-${h}.example.com`));
  return res({ list: host ? byHost[host] : [] });
};
const skipLogs = () =>
  getFeedbackLogs().map((e) => e.message).filter((m) => m.includes("搜索") && m.includes("跳过"));

// 渲染树遍历（网格结构断言）
const flatText = (node: any): string => {
  if (node === null || node === undefined) return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  return (node.children || []).map(flatText).join("");
};
const flatStyle = (node: any): Record<string, any> => {
  const s = node?.props?.style;
  if (Array.isArray(s)) return Object.assign({}, ...s.filter(Boolean));
  return s && typeof s === "object" ? s : {};
};
// 原文文本（RNTL getByText 会归一化空白、查不出双空格，Low2 须走渲染树原文）
const rawTexts = (u: any): string[] => {
  const out: string[] = [];
  const walk = (node: any) => {
    if (!node || typeof node !== "object") return;
    const kids = node.children || [];
    if (kids.length > 0 && kids.every((c: any) => typeof c === "string" || typeof c === "number")) {
      out.push(kids.join(""));
    }
    kids.forEach(walk);
  };
  walk(u.container);
  return out;
};
const expectRaw = (u: any, text: string) => expect(rawTexts(u)).toContain(text);
const expectNoRawMatch = (u: any, re: RegExp) =>
  expect(rawTexts(u).filter((t) => re.test(t))).toEqual([]);

const wrapContainersWith = (u: any, titles: string[]) => {
  const out: any[] = [];
  const walk = (node: any) => {
    if (!node || typeof node !== "object") return;
    const text = flatText(node);
    if (flatStyle(node).flexWrap === "wrap" && titles.some((t) => text.includes(t))) out.push(node);
    (node.children || []).forEach(walk);
  };
  walk(u.container);
  return out;
};

beforeEach(async () => {
  __setSearchDebounceMsForTest(0);
  requested = [];
  rule = null;
  await seed();
  (globalThis as any).fetch = mockFetch;
  mockFetch.mockClear();
  setFeedbackEnabled(true);
  await clearFeedbackLogs();
});
afterEach(async () => {
  __setSearchDebounceMsForTest(500);
  await act(async () => { cleanup(); });
});

describe("UI-M1 本地+源站单连续网格（不得双网格断行）", () => {
  it("本地1+源站3：单个 wrap 网格、cell 依次本地→源站补满首行", async () => {
    await seed({ history: [histLocal("local-1", "长征本地片")] });
    rule = wdRule({
      a: [vod(701, "长征甲", 2016), vod(702, "长征乙", 2023)],
      b: [vod(801, "长征丙", 2020)],
    });
    const u = await render(<App />);
    await openSearch(u, "长征");
    await waitFor(() => u.getByText("4 个结果 · 2 个源"), { timeout: 6000 });
    const titles = ["长征本地片", "长征甲", "长征乙", "长征丙"];
    titles.forEach((t) => u.getByText(t));
    const grids = wrapContainersWith(u, titles);
    // 双网格（本地一格+源站一格）时此处为 2，修后须为 1
    expect(grids).toHaveLength(1);
    const cells = (grids[0].children || []).filter((c: any) => c && typeof c === "object");
    expect(cells).toHaveLength(4);
    cells.forEach((cell: any, i: number) => {
      expect(flatText(cell)).toContain(titles[i]);
      titles.forEach((t, j) => { if (j !== i) expect(flatText(cell)).not.toContain(t); });
      expect(flatStyle(cell).width).toBe("33.333%");
    });
    // 副行区分照常（方案 A 不回退）
    u.getByText("本地 · 2016");
    u.getByText("1 个源 · 2023");
  });

  it("仅本地2张：单网格照常（回归守卫）", async () => {
    await seed({ history: [histLocal("local-1", "长征本地甲"), histLocal("local-2", "长征本地乙")] });
    rule = wdRule({});
    const u = await render(<App />);
    await openSearch(u, "长征");
    await waitFor(() => u.getByText("2 个结果"), { timeout: 6000 });
    const grids = wrapContainersWith(u, ["长征本地甲", "长征本地乙"]);
    expect(grids).toHaveLength(1);
    expect((grids[0].children || []).filter((c: any) => c && typeof c === "object")).toHaveLength(2);
  });
});

describe("审查-M1 全源不支持搜索（不得 0/0、不得误报没找到、无重试）", () => {
  it("3源全不支持：搜索中无0/0，落定不可用态+重试，首轮零请求，重试真重开一轮", async () => {
    await seed({ health: { [api("a")]: unsupported, [api("b")]: unsupported, [api("c")]: unsupported } });
    // 若重试选择探活不支持源，请求须能拿到结果上屏（见文件头口径）
    rule = wdRule({ a: [vod(701, "长征大会师")] });
    __setSearchDebounceMsForTest(300);
    const u = await render(<App />);
    await openSearch(u, "长征");
    // 防抖/搜索中：不得出现已查 0/0
    expect(u.queryByText(/已查 0\/0/)).toBeNull();
    expect(u.queryByText("没有找到匹配结果")).toBeNull();
    await waitFor(() => u.getByText("0 个结果"), { timeout: 6000 });
    expect(u.queryByText(/已查 0\/0/)).toBeNull();
    expect(u.queryByText("没有找到匹配结果")).toBeNull();
    u.getByText("视频源暂时不可用");
    u.getByText("重新搜索");
    expect(wdReqs()).toEqual([]);
    const skipBefore = skipLogs().length;
    await fireEvent.press(u.getByText("重新搜索"));
    // 重试须真重开一轮：再记一条跳过日志，或探活发请求并上屏结果
    await waitFor(
      () => expect(skipLogs().length > skipBefore || !!u.queryByText("长征大会师")).toBe(true),
      { timeout: 6000 },
    );
    await waitFor(
      () => expect(!!u.queryByText("长征大会师") || !!u.queryByText("视频源暂时不可用")).toBe(true),
      { timeout: 6000 },
    );
    expect(u.queryByText("没有找到匹配结果")).toBeNull();
    expect(u.queryByText(/已查 0\/0/)).toBeNull();
  });

  it("全不支持+有本地结果：本地上屏且给不可用提示+重试（不静默）", async () => {
    await seed({
      history: [histLocal("local-1", "长征本地片")],
      health: { [api("a")]: unsupported, [api("b")]: unsupported, [api("c")]: unsupported },
    });
    rule = wdRule({});
    const u = await render(<App />);
    await openSearch(u, "长征");
    await waitFor(() => u.getByText("1 个结果"), { timeout: 6000 });
    u.getByText("长征本地片");
    expect(u.queryByText(/已查 0\/0/)).toBeNull();
    expect(u.queryByText("没有找到匹配结果")).toBeNull();
    expect(u.queryByText(/视频源暂时不可用/)).not.toBeNull();
    expect(u.queryByText("重新搜索")).not.toBeNull();
    expect(wdReqs()).toEqual([]);
  });
});

describe("Low1 跳过日志不得防抖前逐键记", () => {
  it("逐键输入3次：防抖窗内零跳过日志，落定后只一条且为最终词", async () => {
    await seed({ health: { [api("b")]: unsupported } });
    rule = wdRule({ a: [vod(701, "长征大会师")] });
    __setSearchDebounceMsForTest(1500);
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("搜索"));
    const input = u.getByLabelText(/搜索片名/);
    await fireEvent.changeText(input, "长");
    await fireEvent.changeText(input, "长征");
    await fireEvent.changeText(input, "长征大");
    // 防抖未到期：一条跳过日志都不许有（修前逐键 3 条）
    expect(skipLogs()).toEqual([]);
    await waitFor(() => u.getByText("长征大会师"), { timeout: 8000 });
    await waitFor(() => expect(u.queryByText(/已查 \d+\/\d+ 个源/)).toBeNull(), { timeout: 6000 });
    const logs = skipLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("长征大");
    expect(logs[0]).toMatch(/(不支持搜索|unsupported)\D{0,4}1/i);
    // 中间词零 wd 请求，只查最终词
    const wds = wdReqs().map((x) => decodeURIComponent(x));
    expect(wds.length).toBeGreaterThan(0);
    wds.forEach((x) => expect(x).toContain("wd=长征大"));
  });
});

describe("Low2 英文区头/副行单空格与单复数", () => {
  const openSearchEn = async (u: any, q: string) => {
    await fireEvent.press(u.getByLabelText("Search"));
    await fireEvent.changeText(u.getByLabelText(/Search titles/), q);
  };

  it("1结果1源：1 result · 1 source，副行 1 source · 年份，无双空格", async () => {
    await seed({ lang: "en", sources: [src("a", { isDefault: true })] });
    rule = wdRule({ a: [vod(701, "Alpha One", 2016)] });
    const u = await render(<App />);
    await openSearchEn(u, "Alpha");
    await waitFor(() => u.getByText("Alpha One"), { timeout: 6000 });
    await waitFor(() => expect(u.queryByText(/Checked \d+\/\d+/)).toBeNull(), { timeout: 6000 });
    expectRaw(u, "1 result · 1 source");
    expectRaw(u, "1 source · 2016");
    expectNoRawMatch(u, /\d {2}(results?|sources?)/);
    expectNoRawMatch(u, /\b1 (results|sources)\b/);
  });

  it("2结果2源：2 results · 2 sources，合并卡副行 2 sources · 年份", async () => {
    await seed({ lang: "en", sources: [src("a", { isDefault: true }), src("b")] });
    rule = wdRule({
      a: [vod(701, "Alpha One", 2016), vod(702, "Alpha Two", 2023)],
      b: [vod(801, "Alpha One", 2016)],
    });
    const u = await render(<App />);
    await openSearchEn(u, "Alpha");
    await waitFor(() => u.getByText("Alpha Two"), { timeout: 6000 });
    await waitFor(() => expect(u.queryByText(/Checked \d+\/\d+/)).toBeNull(), { timeout: 6000 });
    expectRaw(u, "2 results · 2 sources");
    expectRaw(u, "2 sources · 2016");
    expectRaw(u, "1 source · 2023");
    expectNoRawMatch(u, /\d {2}(results?|sources?)/);
    expectNoRawMatch(u, /\b1 (results|sources)\b/);
  });

  it("仅本地1张：1 result（无 · 0 sources），副行 Local · 年份", async () => {
    await seed({ lang: "en", history: [histLocal("local-1", "Alpha Local")] });
    rule = wdRule({});
    const u = await render(<App />);
    await openSearchEn(u, "Alpha");
    await waitFor(() => u.getByText("Alpha Local"), { timeout: 6000 });
    await waitFor(() => expect(u.queryByText(/Checked \d+\/\d+/)).toBeNull(), { timeout: 6000 });
    expectRaw(u, "1 result");
    expectRaw(u, "Local · 2016");
    expectNoRawMatch(u, /0 sources/);
    expectNoRawMatch(u, /\d {2}(results?|sources?)/);
  });

  it("搜索中1源+空结果：Checked 0/1 source… 单数，落定 0 results 单空格", async () => {
    await seed({ lang: "en", sources: [src("a", { isDefault: true })] });
    const gate = deferred<any>();
    rule = (u, init) => (u.includes("wd=") ? gated(gate, init) : undefined);
    const u = await render(<App />);
    await openSearchEn(u, "Alpha");
    await waitFor(() => u.getByText(/Checked 0\/1/), { timeout: 6000 });
    expect(u.queryAllByText("Checked 0/1 source…")).toHaveLength(1);
    expect(u.queryByText(/Checked 0\/1 sources/)).toBeNull();
    await act(async () => { gate.resolve(res({ list: [] })); });
    await waitFor(() => u.getByText("No matching results found"), { timeout: 6000 });
    expectRaw(u, "0 results");
    expectNoRawMatch(u, /\d {2}(results?|sources?)/);
  });
});

describe("Low3 仅本地+源站全可重试失败须partial提示+续查", () => {
  it("本地上屏+partial提示+继续查找；续查成功源站上屏提示消失", async () => {
    await seed({ history: [histLocal("local-1", "长征本地片")] });
    let fail = true;
    rule = (u) => {
      if (!u.includes("wd=")) return undefined;
      if (fail) throw new TypeError("Network request failed");
      return u.includes("cms-a") ? res({ list: [vod(701, "长征大会师")] }) : res({ list: [] });
    };
    const u = await render(<App />);
    await openSearch(u, "长征");
    await waitFor(() => u.getByText("1 个结果"), { timeout: 6000 });
    u.getByText("长征本地片");
    u.getByText("本地 · 2016");
    // 持久 partial 提示+续查入口（全可重试失败不落不可用死胡同）
    expect(u.queryByText(/部分源未查完/)).not.toBeNull();
    expect(u.queryByText("继续查找")).not.toBeNull();
    expect(u.queryByText(/视频源暂时不可用/)).toBeNull();
    fail = false;
    await fireEvent.press(u.getByText("继续查找"));
    await waitFor(() => u.getByText("长征大会师"), { timeout: 6000 });
    await waitFor(() => u.getByText("2 个结果 · 1 个源"), { timeout: 6000 });
    expect(u.queryByText(/部分源未查完/)).toBeNull();
    expect(u.queryByText(/视频源暂时不可用/)).toBeNull();
    u.getByText("长征本地片");
  });
});

describe("Low4 死状态/死键删除（静态断言）", () => {
  it("App 无 _searchSkipped/setSearchSkipped/round.skipped 死字段，i18n 无跳过提示死键", () => {
    const root = path.join(__dirname, "..");
    const appSrc = fs.readFileSync(path.join(root, "App.tsx"), "utf8");
    const i18nSrc = fs.readFileSync(path.join(root, "src", "i18n.ts"), "utf8");
    expect(appSrc).not.toMatch(/_searchSkipped|setSearchSkipped/);
    expect(appSrc).not.toMatch(/prevRound\.skipped/);
    expect(appSrc).not.toMatch(/skipped:\s*\{\s*circuit/);
    expect(i18nSrc).not.toMatch(/searchSkippedUnsupported|searchSkippedCircuit/);
  });
});
