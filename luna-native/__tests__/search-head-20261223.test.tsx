// QA 用例（测试先行，2026-12-23 主线④·Lu 选方案 A 单行合并区头，修前应红）
// 原型 ~/workspace/proactivity/2026-12-23-mainline-issues/search-head-prototypes.html 方案 A
// 只 QA 改用例，不改业务代码。断言即验收标准：
// ① 无跳过提示行：unsupported 与 circuit 两类跳过都不渲染
//    「已跳过 N 个…」行；内部跳过照常（被跳过源零 wd 请求、结果照常），
//    且内部计数仍可查——诊断日志须有一条含「跳过」并同时记两类计数
//    （格式不限，例：跳过源 不支持搜索=2 不可用=1；不可用亦可写熔断/circuit）。
// ② 单行区头：左「“关键词”」（无「搜索结果：」前缀），右
//    「N 个结果 · M 个源」只出现一次计数；M=有结果贡献的源数
//    （沿用③区头计数单调口径 searchSourceCount，非源池总数）；
//    不再有第二行「源站结果 · …」区头。
// ③ 搜索中：区头右侧换「已查 N/M 个源…」（M=本轮实际查的源数，
//    已跳过源不计入），进度文案全屏只出现一次（不得与加载行重复），
//    搜索中不显结果计数；落定后右侧换回「N 个结果 · M 个源」。
// ④ 本地/源站同屏靠卡片副行区分：本地卡「本地 · 年份」、
//    源站卡「N 个源 · 年份」，无分区头。
// ⑤ 异常态区头不重复不崩：仅本地右「N 个结果」（无「· 0 个源」）；
//    仅源站同样单行头；空结果/全失败落定右「0 个结果」只一次，
//    空态/失败态文案与按钮照常。搜索中总结果为 0 不显「0 个结果」。
// ⑥ 长关键词：左标题单行截断（numberOfLines=1 且 flex:1/flexShrink:1），
//    右侧计数不被挤压（flexShrink:0），左右同处一行（row）。
// 性能/CI 稳定：deferred 门控逐个放行、条件等待终态，无固定真实 sleep。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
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
const histLocal = {
  id: "local-1", title: "长征本地片", poster: "https://img.example.com/local.jpg",
  category: "电影", year: "2016", progress: 40, currentEpisode: 1, episodes: 1,
  watchedAt: Date.now(), timeLeft: "", episodeUrls: ["https://a.com/1.m3u8"],
};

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
const wdFrom = (h: string) =>
  requested.filter((u) => u.includes(`cms-${h}.example.com`) && u.includes("wd="));

async function seed(opts: { sources?: any[]; history?: any[]; health?: any } = {}) {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-feedback-enabled", "1");
  await AsyncStorage.setItem("luna-video-sources", JSON.stringify(opts.sources ?? [
    src("a", { isDefault: true }), src("b"), src("c"),
  ]));
  if (opts.history) await AsyncStorage.setItem("luna-watch-history", JSON.stringify(opts.history));
  if (opts.health) await AsyncStorage.setItem("luna-source-health", JSON.stringify(opts.health));
}
const unsupported = { fails: 1, lastMs: 100, lastOkAt: Date.now(), unsupportedSearch: true };
const circuit = { fails: 2, lastMs: 8000, lastFailAt: Date.now() };

async function openSearch(u: any, q: string) {
  await fireEvent.press(u.getByLabelText("搜索"));
  await fireEvent.changeText(u.getByLabelText(/搜索片名/), q);
}
/** wd 按源域名分发；非 wd（首页/豆瓣）一律空，本地只来自历史种子 */
const wdRule = (byHost: Record<string, any[]>) => (u: string) => {
  if (!u.includes("wd=")) return undefined;
  const host = Object.keys(byHost).find((h) => u.includes(`cms-${h}.example.com`));
  return res({ list: host ? byHost[host] : [] });
};
const waitSettled = async (u: any) => {
  await waitFor(() => expect(u.queryByText(/已查 \d+\/\d+ 个源/)).toBeNull(), { timeout: 6000 });
};
const expectNoSkipLine = (u: any) => {
  expect(u.queryByText(/已跳过/)).toBeNull();
  expect(u.queryByText(/个不支持搜索的源/)).toBeNull();
  expect(u.queryByText(/个不可用源/)).toBeNull();
};
const expectSingleHead = (u: any, q: string, right: string) => {
  expect(u.getAllByText(`“${q}”`)).toHaveLength(1);
  expect(u.queryByText(/搜索结果：/)).toBeNull();
  expect(u.queryByText(/源站结果/)).toBeNull();
  expect(u.getAllByText(right)).toHaveLength(1);
  expect(u.queryAllByText(/个结果/)).toHaveLength(1);
};

// 渲染树遍历（长关键词样式断言）：扁平文本 + 父节点 + 合并样式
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
const findNodes = (u: any, text: string) => {
  const out: Array<{ node: any; parent: any }> = [];
  const walk = (node: any, parent: any) => {
    if (!node || typeof node !== "object") return;
    if (flatText(node) === text) out.push({ node, parent });
    (node.children || []).forEach((c: any) => walk(c, node));
  };
  walk(u.container, null);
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

describe("① 无跳过提示行（unsupported / circuit 都不显示，内部照常）", () => {
  it("unsupported 源被跳过：无提示行、零请求、结果与单行头照常", async () => {
    await seed({ health: { [api("b")]: unsupported } });
    rule = wdRule({ a: [vod(701, "长征大会师")] });
    const u = await render(<App />);
    await openSearch(u, "长征");
    await waitFor(() => u.getByText("长征大会师"), { timeout: 6000 });
    await waitSettled(u);
    u.getByText("1 个结果 · 1 个源");
    expectNoSkipLine(u);
    expect(wdFrom("b")).toEqual([]);
  });

  it("circuit 源被跳过：无提示行、零请求、结果与单行头照常", async () => {
    await seed({ health: { [api("b")]: circuit } });
    rule = wdRule({ a: [vod(701, "长征大会师")] });
    const u = await render(<App />);
    await openSearch(u, "长征");
    await waitFor(() => u.getByText("长征大会师"), { timeout: 6000 });
    await waitSettled(u);
    u.getByText("1 个结果 · 1 个源");
    expectNoSkipLine(u);
    expect(wdFrom("b")).toEqual([]);
  });

  it("两类同轮跳过：无提示行、被跳过源全零请求、诊断日志记两类计数", async () => {
    await seed({
      sources: [src("a", { isDefault: true }), src("b"), src("c"), src("d"), src("e")],
      health: { [api("b")]: unsupported, [api("c")]: unsupported, [api("d")]: circuit },
    });
    rule = wdRule({ a: [vod(701, "长征大会师")] });
    const u = await render(<App />);
    await openSearch(u, "长征");
    await waitFor(() => u.getByText("长征大会师"), { timeout: 6000 });
    await waitSettled(u);
    u.getByText("1 个结果 · 1 个源");
    expectNoSkipLine(u);
    expect(wdFrom("b")).toEqual([]);
    expect(wdFrom("c")).toEqual([]);
    expect(wdFrom("d")).toEqual([]);
    // 内部计数仍可查：一条日志含「跳过」+ unsupported=2 + circuit=1
    const skipLog = getFeedbackLogs().map((e) => e.message).find((m) => m.includes("跳过"));
    expect(skipLog).toBeTruthy();
    expect(skipLog!).toMatch(/(不支持搜索|unsupported)\D{0,4}2/i);
    expect(skipLog!).toMatch(/(不可用|熔断|circuit)\D{0,4}1/i);
  });
});

describe("②④ 单行区头 + 本地/源站副行区分", () => {
  it("本地+源站同屏：左关键词右总数·贡献源数只报一次，副行区分", async () => {
    await seed({ history: [histLocal] });
    rule = wdRule({
      a: [vod(701, "长征大会师", 2016), vod(702, "长征路", 2023)],
      b: [vod(801, "长征大会师", 2016)],
    });
    const u = await render(<App />);
    await openSearch(u, "长征");
    // 本地 1 + 源站合并后 2 = 3 个结果；贡献源 a/b = 2 个源
    await waitFor(() => u.getByText("1 个源 · 2023"), { timeout: 6000 });
    await waitSettled(u);
    u.getByText("3 个结果 · 2 个源");
    expectSingleHead(u, "长征", "3 个结果 · 2 个源");
    u.getByText("长征本地片");
    u.getByText("本地 · 2016");
    u.getByText("长征大会师");
    u.getByText("2 个源 · 2016");
    u.getByText("长征路");
    u.getByText("1 个源 · 2023");
    expectNoSkipLine(u);
  });

  it("仅源站：同样单行头（旧实现抑制首头只剩源站头的分支消失）", async () => {
    rule = wdRule({
      a: [vod(701, "长征大会师", 2016), vod(702, "长征路", 2023)],
      b: [vod(801, "长征大会师", 2016)],
    });
    const u = await render(<App />);
    await openSearch(u, "长征");
    await waitFor(() => u.getByText("长征路"), { timeout: 6000 });
    await waitSettled(u);
    expectSingleHead(u, "长征", "2 个结果 · 2 个源");
    expect(u.queryByText(/本地 ·/)).toBeNull();
  });

  it("仅本地：右「1 个结果」无「· 0 个源」，副行本地·年份", async () => {
    await seed({ history: [histLocal] });
    rule = wdRule({});
    const u = await render(<App />);
    await openSearch(u, "长征");
    await waitFor(() => u.getByText("1 个结果"), { timeout: 6000 });
    // 等源站轮落定（进度消失）再断终态，防搜索中右值冒充
    await waitFor(() => expect(u.queryByText(/已查 \d+\/\d+ 个源/)).toBeNull(), { timeout: 6000 });
    expectSingleHead(u, "长征", "1 个结果");
    expect(u.queryByText(/0 个源/)).toBeNull();
    u.getByText("本地 · 2016");
  });
});

describe("③ 搜索中右侧已查 N/M 个源…", () => {
  it("先回结果上屏时右显已查 1/3…只一次不显计数，落定换回总数·源数", async () => {
    const bGate = deferred<any>();
    const cGate = deferred<any>();
    rule = (u, init) => {
      if (!u.includes("wd=")) return undefined;
      if (u.includes("cms-a")) return res({ list: [vod(701, "长征大会师")] });
      if (u.includes("cms-b")) return gated(bGate, init);
      return gated(cGate, init);
    };
    const u = await render(<App />);
    await openSearch(u, "长征");
    await waitFor(() => u.getByText("长征大会师"), { timeout: 6000 });
    await act(async () => {});
    expect(u.queryAllByText(/已查 1\/3 个源…/)).toHaveLength(1);
    expect(u.getAllByText("“长征”")).toHaveLength(1);
    expect(u.queryByText(/搜索结果：/)).toBeNull();
    expect(u.queryByText(/源站结果/)).toBeNull();
    expect(u.queryAllByText(/个结果/)).toHaveLength(0);
    await act(async () => {
      bGate.resolve(res({ list: [vod(801, "长征路", 2023)] }));
      cGate.resolve(res({ list: [] }));
    });
    await waitFor(() => u.getByText("2 个结果 · 2 个源"), { timeout: 6000 });
    expect(u.queryByText(/已查 \d+\/\d+ 个源/)).toBeNull();
    expectSingleHead(u, "长征", "2 个结果 · 2 个源");
  });

  it("搜索中 0 结果：右显已查 1/3…只一次，不显 0 个结果", async () => {
    const bGate = deferred<any>();
    const cGate = deferred<any>();
    rule = (u, init) => {
      if (!u.includes("wd=")) return undefined;
      if (u.includes("cms-a")) return res({ list: [] });
      if (u.includes("cms-b")) return gated(bGate, init);
      return gated(cGate, init);
    };
    const u = await render(<App />);
    await openSearch(u, "长征");
    // 先等进度出现（新旧格式都含已查 1/3），再断方案 A 格式只一次
    await waitFor(() => u.getByText(/已查 1\/3 个源/), { timeout: 6000 });
    expect(u.queryAllByText(/已查 1\/3 个源…/)).toHaveLength(1);
    expect(u.getAllByText("“长征”")).toHaveLength(1);
    expect(u.queryByText(/0 个结果/)).toBeNull();
    expect(u.queryByText("没有找到匹配结果")).toBeNull();
    await act(async () => {
      bGate.resolve(res({ list: [] }));
      cGate.resolve(res({ list: [] }));
    });
    await waitFor(() => u.getByText("没有找到匹配结果"), { timeout: 6000 });
  });
});

describe("⑤ 空结果 / 全失败异常态区头不重复不崩", () => {
  it("空结果落定：单行头右「0 个结果」只一次，空态文案照常", async () => {
    rule = wdRule({});
    const u = await render(<App />);
    await openSearch(u, "长征");
    await waitFor(() => u.getByText("没有找到匹配结果"), { timeout: 6000 });
    expectSingleHead(u, "长征", "0 个结果");
    u.getByText("换个关键词");
    expect(u.queryByText(/已查 \d+\/\d+ 个源/)).toBeNull();
    expectNoSkipLine(u);
  });

  it("全源可重试失败落定：单行头右「0 个结果」只一次，partial态照常", async () => {
    rule = (u) => {
      if (u.includes("wd=")) throw new TypeError("Network request failed");
      return undefined;
    };
    const u = await render(<App />);
    await openSearch(u, "长征");
    await waitFor(() => u.getByText(/部分源未查完/), { timeout: 6000 });
    expectSingleHead(u, "长征", "0 个结果");
    u.getByText("继续查找");
    expect(u.queryByText("视频源暂时不可用")).toBeNull();
    expect(u.queryByText(/已查 \d+\/\d+ 个源/)).toBeNull();
    expectNoSkipLine(u);
  });
});

describe("⑥ 长关键词截断不挤压右侧", () => {
  it("超长关键词：左单行截断可收缩，右计数 flexShrink 0，同行 row", async () => {
    const q = "这是一个非常非常长的搜索关键词用来验证区头截断不会挤压右侧计数文字";
    rule = wdRule({ a: [vod(701, `${q}片`)] });
    const u = await render(<App />);
    await openSearch(u, q);
    await waitFor(() => u.getByText(`${q}片`), { timeout: 6000 });
    await waitSettled(u);
    u.getByText("1 个结果 · 1 个源");
    const lefts = findNodes(u, `“${q}”`);
    const left = lefts.find(({ node }) => node.props?.numberOfLines === 1);
    expect(left).toBeTruthy();
    const leftStyle = flatStyle(left!.node);
    expect(leftStyle.flex === 1 || leftStyle.flexShrink === 1).toBe(true);
    const rights = findNodes(u, "1 个结果 · 1 个源");
    const right = rights.find(({ node }) => flatStyle(node).flexShrink === 0);
    expect(right).toBeTruthy();
    // 左右同处一行：共同父节点为 row，且直接包含左右两子节点
    const row = [left!.parent, right!.parent].find((p) =>
      p && flatStyle(p).flexDirection === "row" &&
      (p.children || []).some((c: any) => flatText(c) === `“${q}”`) &&
      (p.children || []).some((c: any) => flatText(c) === "1 个结果 · 1 个源"));
    expect(row).toBeTruthy();
  });
});
