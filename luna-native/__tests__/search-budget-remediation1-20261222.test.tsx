// QA 整改轮1（2026-12-22 搜索预算批·代码审查 M1/M2/M3/L1 + 对冲时机补测）
// 只 QA 改用例，开发只改业务代码。断言即验收标准，不得降标：
// M1 合法 JSON 的条目字段（片名/简介）含「不支持搜索」短语时，
//    结果不丢弃、源不误标 unsupportedSearch（短语判定只认纯文本/
//    明确不支持形状，不认合法 JSON 正文）。
// M2 BOM（\uFEFF）前缀的合法 JSON 正常解析（部分源站/PHP 输出形态），
//    响应体已被 text() 消费、json() 不可用时也不得抛解析错误。
// M3 纯文本「暂不支持搜索」只发 1 个请求：首源（allowFallback=true）
//    也不回落 ac=videolist 再问一遍同一结论。
// L1 全空（全源成功但 0 结果）同词提交=重试开新轮（与全失败同口径），
//    不被去重守卫挡住；有结果不重查仍由 B5 锁定，不在此放宽。
// 对冲 rememberedHedgeMs=1500：有新鲜路由记忆时先行路独占满 1500ms
//    才对冲另一路（800ms 无记忆对冲点不得提前双发），1500ms 到点必发。
// 性能/CI 稳定：假时钟推进对冲时机、waitFor 条件等待（超时仅上限），
// 无固定真实 sleep，不靠 mock 延迟定预算数值。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App, { __setSearchDebounceMsForTest } from "../App";
import { searchCmsByTitle, setProxyBases, setSourceRoutes } from "../src/data";
import { unwrapProxyUrl } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const PROXY = "https://proxy.example.com";
const api = (n: number) => `https://s${n}.example.com/api`;
const src = (n: number, extra: any = {}) => ({ id: `s${n}`, name: `源${n}`, api: api(n), enabled: true, ...extra });
const vod = (id: number, name: string, extra: any = {}) => ({
  vod_id: id, vod_name: name, vod_pic: "https://img.example.com/p.jpg",
  type_name: "电影", vod_year: 2024, vod_hits: 100,
  vod_play_url: "https://a.com/1.m3u8", ...extra,
});
/** 合法 JSON 响应：text() 为 JSON 串，json() 同体（真实 fetch 二选一） */
const jsonTextRes = (body: any) => ({
  ok: true, status: 200,
  json: async () => body,
  text: async () => JSON.stringify(body),
});
/** 原始文本响应：text() 为原文，json() 抛错（响应体已消费/非 JSON） */
const rawTextRes = (text: string) => ({
  ok: true, status: 200,
  json: async () => { throw new SyntaxError("Unexpected token in JSON"); },
  text: async () => text,
});
const hangUntilAbort = (init?: any) =>
  new Promise((_resolve, reject) => {
    const sig = init?.signal;
    if (!sig) return;
    if (sig.aborted) return reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    sig.addEventListener?.("abort", () =>
      reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
  });

type Entry = { raw: string; u: string };
let requested: Entry[] = [];
let rule: (u: string, raw: string, init?: any) => any =
  () => jsonTextRes({ list: [], class: [] });

const mockFetch = jest.fn(async (url: string, init?: any) => {
  const raw = String(url);
  const u = unwrapProxyUrl(raw);
  requested.push({ raw, u });
  return rule(u, raw, init);
});

const wdEntries = () => requested.filter((e) => e.u.includes("wd="));
const wdSourceOf = (u: string) => Number(/s(\d+)\.example/.exec(u)?.[1]);
const wdCountFrom = (n: number) => wdEntries().filter((e) => wdSourceOf(e.u) === n).length;

async function seed(sources: any[]) {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-video-sources", JSON.stringify(sources));
}
const defaultRule = (u: string) =>
  u.includes("search_subjects") ? jsonTextRes({ subjects: [] }) : jsonTextRes({ list: [], class: [] });

beforeEach(() => {
  __setSearchDebounceMsForTest(0); // 防抖注入 0，免真实等待 500ms
  requested = [];
  rule = defaultRule;
  setProxyBases("", "");
  setSourceRoutes({});
  (globalThis as any).fetch = mockFetch;
  mockFetch.mockClear();
});

afterEach(async () => {
  jest.useRealTimers();
  __setSearchDebounceMsForTest(500);
  setProxyBases("", "");
  setSourceRoutes({});
  await act(async () => { cleanup(); });
});

describe("整改轮1 M1：合法 JSON 含不支持搜索短语不丢弃不误标", () => {
  it("M1-data 条目片名/简介含短语：list 原样保留，msg 不合成不支持", async () => {
    const body = {
      code: 1, msg: "ok", total: 1,
      list: [vod(101, "短语片不支持搜索", { vod_content: "本站暂不支持搜索该分类时的替代说明" })],
    };
    rule = (u) => (u.includes("wd=") ? jsonTextRes(body) : defaultRule(u));
    const d = await searchCmsByTitle(api(1), "短语片", 6000);
    expect(d?.list).toHaveLength(1);
    expect(d?.list?.[0]?.vod_name).toBe("短语片不支持搜索");
    expect(String(d?.msg || "")).not.toContain("不支持搜索");
  });

  it("M1-app 结果上屏且健康账不误标 unsupportedSearch", async () => {
    await seed([src(1, { isDefault: true })]);
    rule = (u) => (u.includes("wd=")
      ? jsonTextRes({ code: 1, msg: "ok", list: [vod(101, "短语片不支持搜索")] })
      : defaultRule(u));
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("搜索"));
    const input = u.getByLabelText("搜索片名、演员或热播剧...");
    await fireEvent.changeText(input, "短语片");
    // 落态二选一先等到（结果或空态），再断言必须是结果，红得快且明确
    await waitFor(
      () => expect(u.queryByText("短语片不支持搜索") || u.queryByText("没有找到匹配结果")).toBeTruthy(),
      { timeout: 4000 },
    );
    u.getByText("短语片不支持搜索");
    expect(u.queryByText("没有找到匹配结果")).toBeNull();
    const raw = await AsyncStorage.getItem("luna-source-health");
    const health = raw ? JSON.parse(raw)[api(1)] : undefined;
    expect(health?.unsupportedSearch).not.toBe(true);
  });
});

describe("整改轮1 M2：BOM 前缀 JSON 正常解析", () => {
  it("M2 \\uFEFF 前缀合法 JSON：解析出 list，不抛错不回落", async () => {
    const body = { code: 1, msg: "ok", list: [vod(101, "BOM片")] };
    rule = (u) => (u.includes("wd=")
      ? rawTextRes("\uFEFF" + JSON.stringify(body))
      : defaultRule(u));
    const d = await searchCmsByTitle(api(1), "BOM片", 6000);
    expect(d?.list).toHaveLength(1);
    expect(d?.list?.[0]?.vod_name).toBe("BOM片");
    expect(wdEntries()).toHaveLength(1); // 解析成功不触发 videolist 回落
  });
});

describe("整改轮1 M3：纯文本不支持搜索只发 1 请求不回落", () => {
  it("M3 首源 allowFallback=true 也不发 ac=videolist 第二问", async () => {
    rule = (u) => (u.includes("wd=") ? rawTextRes("暂不支持搜索") : defaultRule(u));
    const d = await searchCmsByTitle(api(1), "标定片", 6000, undefined, "interactive", true);
    expect(String(d?.msg || "")).toContain("不支持搜索");
    expect(d?.list).toEqual([]);
    expect(wdEntries()).toHaveLength(1);
    expect(wdEntries()[0].u).toContain("ac=list");
  });
});

describe("整改轮1 L1：全空同词提交重试开新轮", () => {
  it("L1 全源成功 0 结果落空态后，提交同词每源再查一轮", async () => {
    await seed([src(1, { isDefault: true }), src(2)]);
    rule = (u) => (u.includes("wd=") ? jsonTextRes({ list: [] }) : defaultRule(u));
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("搜索"));
    const input = u.getByLabelText("搜索片名、演员或热播剧...");
    await fireEvent.changeText(input, "全空片");
    await waitFor(() => u.getByText("没有找到匹配结果"), { timeout: 4000 });
    const before1 = wdCountFrom(1);
    const before2 = wdCountFrom(2);
    expect(before1).toBeGreaterThanOrEqual(1);
    expect(before2).toBeGreaterThanOrEqual(1);
    await fireEvent(input, "submitEditing"); // 全空提交=重试（与全失败同口径）
    await waitFor(() => expect(wdCountFrom(2)).toBe(before2 + 1), { timeout: 4000 });
    await waitFor(() => expect(wdCountFrom(1)).toBeGreaterThan(before1), { timeout: 4000 });
    await waitFor(() => u.getByText("没有找到匹配结果"), { timeout: 4000 });
  });
});

describe("补测：rememberedHedgeMs 有记忆 1500ms 对冲时机", () => {
  it("H1 有新鲜记忆：800/1499ms 不对冲，1500ms 到点对冲另一路并胜出", async () => {
    setProxyBases(PROXY, "");
    // 路由记忆键 = origin+pathname（去尾斜杠），记忆路为直连
    setSourceRoutes({ [api(1)]: { route: "direct", at: Date.now() } });
    rule = (_u, raw, init) => (raw.startsWith(PROXY)
      ? jsonTextRes({ code: 1, msg: "ok", list: [vod(101, "对冲片")] })
      : hangUntilAbort(init));
    jest.useFakeTimers({
      doNotFake: [
        "requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
        "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime",
      ] as any,
    });
    let value: any = "pending";
    void searchCmsByTitle(api(1), "对冲片", 6000, undefined, "interactive", false, undefined,
      { listCapMs: 4000, rememberedHedgeMs: 1500 })
      .then((v) => { value = v; }, (e) => { value = `rejected:${e?.message || e}`; });
    const advance = async (ms: number) => {
      await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
      await act(async () => {});
    };
    await advance(0);
    expect(requested.map((e) => e.raw.startsWith(PROXY))).toEqual([false]); // 只发记忆路（直连）
    await advance(800); // 无记忆对冲点：有记忆不得提前双发
    expect(requested).toHaveLength(1);
    await advance(699); // 累计 1499ms
    expect(requested).toHaveLength(1);
    expect(value).toBe("pending");
    await advance(1); // 累计 1500ms：对冲路（代理）必须已发出
    expect(requested).toHaveLength(2);
    expect(requested[1].raw.startsWith(PROXY)).toBe(true);
    await advance(0);
    expect(value?.list?.[0]?.vod_name).toBe("对冲片"); // 对冲路胜出落定
  });
});
