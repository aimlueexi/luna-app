// QA 基线（2026-12-22，搜索预算与落态·方案 A，Lu 已确认：封顶 12s、
// 并发 6、同词有结果不重查/全失败可重试、查全部源、不动 UI）。
// 方案：~/workspace/proactivity/2026-12-22-search-budget/architect-scheme.md §7。
// 只 QA 改用例，开发只改业务代码。断言即验收标准，不得降标：
// ① 预算下限（第二批 §2.13）：list 腿帽 clamp(effective-1500,2500,3000)，
//    effective=6000 时 3000；首波 remain<4000 不启动，封顶内剩余>=2500
//    自动续查一波未查源（waveMin 2500），永不出现 400ms 级腿预算。
// ② 落态保证：fetch 永不落定（不响应 abort）时封顶 12s+0.5s 内落部分态
//    +继续查找、loading 结束；迟到结果不回写。默认封顶 12000ms。
// ③ 去重：历史点按+提交、填充+提交同词每源只查 1 次且结果不被清；
//    全失败后提交=重试开新轮；继续查找只查 unchecked+熔断源。
// ④ 不支持标定：纯文本「暂不支持搜索」首轮标定、第二轮跳过零请求
//    且不显提示行（2026-12-23 方案 A，内部计数查日志见 search-head）；
//    data 层合成 {msg,list:[]}；分类/详情/豆瓣正常 JSON 回归不受影响。
// ⑤ 纯健康序+并发 6：健康序前 6 先启动，慢默认源不占首槽，在途 ≤6；
//    先回先显、搜索零文案（无已查进度/部分横幅，有结果 partial 无续查钮）。
// ⑥ 异常：全失败落失败态、全空落空态、源池空零请求+去配置、换词作废旧轮。
// 性能/CI 稳定：deferred 门控逐个放行、假时钟推进预算、条件等待；
// 无固定真实 sleep（仅 waitFor 超时上限），不靠 mock 延迟定预算数值。
// mock 响应同时给 json() 与 text()=JSON 串，兼容 text-first 解析改造。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App, { __getSearchDeadlineMsForTest, __setSearchDebounceMsForTest } from "../App";
import { fetchJsonViaProxy, searchCmsByTitle, setProxyBases } from "../src/data";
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
/** 纯文本响应（天涯/闪电/鸭鸭实测形态）：json() 抛错，text() 为原文 */
const plainTextRes = (text: string) => ({
  ok: true,
  status: 200,
  json: async () => { throw new SyntaxError("Unexpected token in JSON"); },
  text: async () => text,
});
const vod = (id: number, name: string) => ({
  vod_id: id, vod_name: name, vod_pic: "https://img.example.com/p.jpg",
  type_name: "电影", vod_year: 2024, vod_hits: 100,
  vod_play_url: "https://a.com/1.m3u8",
});
const api = (n: number) => `https://s${n}.example.com/api`;
const src = (n: number, extra: any = {}) => ({ id: `s${n}`, name: `源${n}`, api: api(n), enabled: true, ...extra });
const healthSeed = (entries: Record<number, any>) =>
  Object.fromEntries(Object.entries(entries).map(([n, h]) => [api(Number(n)), h]));
const fastHealth = (ns: number[]) =>
  healthSeed(Object.fromEntries(ns.map((n) => [n, { fails: 0, lastMs: n * 100, lastOkAt: Date.now() }])));

type Entry = { u: string; at: number; abortAt?: number };
let requested: Entry[] = [];
let rule: (u: string, init?: any) => any = () => res({ list: [], class: [] });

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
const gates = new Map<string, ReturnType<typeof deferred<any>>>();
/** 门控挂起（不响应 abort，模拟响应体挂死/迟到）；同 URL 复用同一门 */
const gateFor = (key: string) => {
  if (!gates.has(key)) gates.set(key, deferred<any>());
  return gates.get(key)!;
};
const resolveAllGates = (v: any) => { [...gates.values()].forEach((g) => g.resolve(v)); };
/** 挂起直到 abort（真实 fetch 行为）；abort 时以 AbortError 拒绝 */
const hangUntilAbort = (init?: any) =>
  new Promise((_resolve, reject) => {
    const sig = init?.signal;
    if (!sig) return;
    if (sig.aborted) return reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    sig.addEventListener?.("abort", () =>
      reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
  });

const mockFetch = jest.fn(async (url: string, init?: any) => {
  const u = unwrapProxyUrl(url);
  const entry: Entry = { u, at: Date.now() };
  requested.push(entry);
  const sig = init?.signal;
  if (sig) {
    if (sig.aborted) entry.abortAt = Date.now();
    else sig.addEventListener?.("abort", () => { entry.abortAt = Date.now(); });
  }
  return rule(u, init);
});

async function seed(sources: any[], extra: Record<string, any> = {}) {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-video-sources", JSON.stringify(sources));
  for (const [k, v] of Object.entries(extra)) {
    await AsyncStorage.setItem(k, typeof v === "string" ? v : JSON.stringify(v));
  }
}

const wdEntries = () => requested.filter((e) => e.u.includes("wd="));
const wdSourceOf = (u: string) => Number(/s(\d+)\.example/.exec(u)?.[1]);
const wdSources = () => new Set(wdEntries().map((e) => wdSourceOf(e.u)));
const wdCountFrom = (n: number) => wdEntries().filter((e) => wdSourceOf(e.u) === n).length;
const wdOf = (u: string) => decodeURIComponent(/wd=([^&]+)/.exec(u)?.[1] || "");

const defaultRule = (u: string) =>
  u.includes("search_subjects") ? res({ subjects: [] }) : res({ list: [], class: [] });

async function openPanel(u: any) {
  await fireEvent.press(u.getByLabelText("搜索"));
  return u.getByLabelText("搜索片名、演员或热播剧...");
}
const useFake = () =>
  jest.useFakeTimers({
    doNotFake: [
      "requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
      "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime",
    ] as any,
  });
const advance = async (ms: number) => {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  await act(async () => {});
};
const actFire = async (fn: () => any) => { await act(async () => { await fn(); }); };

beforeEach(() => {
  __setSearchDebounceMsForTest(0); // 防抖注入 0，免真实等待 500ms
  requested = [];
  gates.clear();
  rule = defaultRule;
  setProxyBases("", "");
  (globalThis as any).fetch = mockFetch;
  mockFetch.mockClear();
});

afterEach(async () => {
  resolveAllGates(res({ list: [] })); // 放行门控，防挂死请求占全局槽污染下一例
  jest.useRealTimers();
  __setSearchDebounceMsForTest(500);
  setProxyBases("", "");
  await act(async () => { cleanup(); });
});

describe("方案A：封顶与预算下限", () => {
  it("B1 默认搜索封顶 12000ms", () => {
    expect(__getSearchDeadlineMsForTest()).toBe(12000);
  });

  it("B2 单源 list 腿帽 ∈[2500,3000]ms：2500 前不 abort、3000 内超时落态", async () => {
    await seed([src(1, { isDefault: true })]);
    rule = (u, init) => (u.includes("wd=") ? hangUntilAbort(init) : defaultRule(u));
    const u = await render(<App />);
    const input = await openPanel(u);
    useFake();
    await actFire(() => fireEvent.changeText(input, "长征片"));
    await advance(0);
    expect(wdEntries()).toHaveLength(1);
    const entry = wdEntries()[0];
    await advance(2499);
    expect(entry.abortAt).toBeUndefined(); // list 腿帽下限 2500，未被切小
    await advance(501);
    expect(entry.abortAt).toBeDefined();
    expect(entry.abortAt! - entry.at).toBeGreaterThanOrEqual(2500);
    expect(entry.abortAt! - entry.at).toBeLessThanOrEqual(3000);
    // 超时即落态：零文案，只留继续查找钮，不再转圈等满封顶
    u.getByText("继续查找");
    expect(u.queryByText(/部分源未查完|已查|加载中/)).toBeNull();
  });

  it("B3 13 源首波晚落定自动续查第二波，剩余源进 unchecked、腿预算全部 ≥2500", async () => {
    const sources = Array.from({ length: 13 }, (_, i) => src(i + 1, i === 12 ? { isDefault: true } : {}));
    await seed(sources, {
      "luna-source-health": {
        ...fastHealth([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]),
        ...healthSeed({ 13: { fails: 0, lastMs: 9000, lastOkAt: Date.now() } }),
      },
    });
    rule = (u) => (u.includes("wd=") ? gateFor(u).promise : defaultRule(u));
    const u = await render(<App />);
    const input = await openPanel(u);
    useFake();
    await actFire(() => fireEvent.changeText(input, "预算片"));
    await advance(0);
    const started = wdSources();
    expect(started.size).toBeGreaterThanOrEqual(4);
    // 首波在 t=8500 才落定（迟到响应）：remain=12000-8500=3500<4000
    await advance(8500);
    await act(async () => {
      wdEntries().forEach((e) => gateFor(e.u).resolve(res({ list: [vod(wdSourceOf(e.u), "预算片")] })));
    });
    await advance(0);
    // 首波 remain=3500<4000 不在首波启动后排；首轮落定后剩余>=2500
    // 自动续查第二波 6 源（7-12），第 13 源仍 unchecked
    expect(started).toEqual(new Set([1, 2, 3, 4, 5, 6]));
    expect(wdSources()).toEqual(new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]));
    await advance(4000); // 越过封顶+0.5s，第二波在途被封顶 abort
    expect(wdSources()).toEqual(new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]));
    // 有结果 partial 零文案、无继续查找钮（方案取舍，见 QA 报告）
    u.getByText("预算片");
    expect(u.queryByText(/部分源未查完|已查|加载中/)).toBeNull();
    expect(u.queryByText("继续查找")).toBeNull();
    // 已启动源 abort 时刻距启动全部 ≥2500（无 400ms 级腿）
    wdEntries().forEach((e) => {
      expect(e.abortAt).toBeDefined();
      expect(e.abortAt! - e.at).toBeGreaterThanOrEqual(2500);
    });
  });
});

describe("方案A：落态保证", () => {
  it("B4 fetch 永不落定：封顶+0.5s 内落态零文案，迟到结果不回写", async () => {
    await seed([src(1, { isDefault: true }), src(2), src(3)]);
    rule = (u) => {
      if (!u.includes("wd=")) return defaultRule(u);
      if (wdSourceOf(u) === 1) return res({ list: [vod(101, "落态片")] });
      return gateFor(u).promise; // 不响应 abort，永不落定
    };
    const u = await render(<App />);
    const input = await openPanel(u);
    useFake();
    await actFire(() => fireEvent.changeText(input, "落态片"));
    await advance(0);
    await advance(0);
    u.getByText("落态片"); // 先回结果已上屏
    await advance(12500); // 封顶 12000 + 0.5s
    // 有结果 partial：零文案、无继续查找钮、loading 结束
    expect(u.queryByText(/部分源未查完|已查|加载中/)).toBeNull();
    expect(u.queryByText("继续查找")).toBeNull();
    expect(u.queryByText(/\d+ 个结果|\d+ 个源/)).toBeNull(); // 零计数文案
    u.getByText("落态片");
    // 迟到 resolve 不回写界面
    await act(async () => { resolveAllGates(res({ list: [vod(202, "落态片迟到")] })); });
    await advance(100);
    expect(u.queryByText("落态片迟到")).toBeNull();
    u.getByText("落态片");
  });
});

describe("方案A：提交去重", () => {
  it("B5 历史点按+提交、填充+提交同词每源只查 1 次且结果保留", async () => {
    await seed([src(1, { isDefault: true }), src(2)], {
      "luna-search-history": [{ keyword: "去重片", searchedAt: Math.floor(Date.now() / 1000) }],
    });
    rule = (u) => (u.includes("wd=") ? res({ list: [vod(101, "去重片")] }) : defaultRule(u));
    const u = await render(<App />);
    await openPanel(u);
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText("去重片"))); // 历史点按
    await advance(0);
    await advance(0);
    u.getByText("去重片");
    expect(wdCountFrom(1)).toBe(1);
    expect(wdCountFrom(2)).toBe(1);
    // 立即提交同词：有结果不重查
    await actFire(() => fireEvent(u.getByLabelText("搜索片名、演员或热播剧..."), "submitEditing"));
    await advance(500);
    expect(wdCountFrom(1)).toBe(1);
    expect(wdCountFrom(2)).toBe(1);
    // 清除→填充(↖)→提交：依赖变化也不重开一轮，结果不清
    await actFire(() => fireEvent.press(u.getByLabelText("清除搜索")));
    await advance(0);
    await actFire(() => fireEvent.press(u.getByLabelText("将去重片填入搜索框")));
    await advance(0);
    await actFire(() => fireEvent(u.getByLabelText("搜索片名、演员或热播剧..."), "submitEditing"));
    await advance(500);
    expect(wdCountFrom(1)).toBe(1);
    expect(wdCountFrom(2)).toBe(1);
    u.getByText("去重片");
  });

  it("B6 全可重试失败落partial，继续查找开新轮只查续查集", async () => {
    await seed([src(1, { isDefault: true }), src(2)]);
    rule = (u) => (u.includes("wd=") ? res({}, 500) : defaultRule(u));
    const u = await render(<App />);
    const input = await openPanel(u);
    await fireEvent.changeText(input, "失败片");
    await waitFor(() => u.getByText("继续查找"), { timeout: 4000 });
    expect(u.queryByText(/部分源未查完|已查/)).toBeNull();
    expect(u.queryByText("视频源暂时不可用")).toBeNull(); // 不落死胡同
    expect(u.queryByText("没有找到匹配结果")).toBeNull();
    expect(wdCountFrom(1)).toBe(1);
    expect(wdCountFrom(2)).toBe(1);
    await fireEvent.press(u.getByText("继续查找")); // 续查集=两可重试失败源
    await waitFor(() => expect(wdCountFrom(1)).toBe(2), { timeout: 4000 });
    await waitFor(() => expect(wdCountFrom(2)).toBe(2), { timeout: 4000 });
    await waitFor(() => u.getByText("继续查找"), { timeout: 4000 });
  });

  it("B7 继续查找只查 unchecked+熔断源，已查源不重查", async () => {
    await seed(Array.from({ length: 8 }, (_, i) => src(i + 1)), {
      "luna-source-health": {
        ...fastHealth([1, 2, 3, 4, 5, 6, 7]),
        ...healthSeed({ 8: { fails: 2, lastMs: 8000, lastFailAt: Date.now() } }),
      },
    });
    rule = (u) => (u.includes("wd=") ? gateFor(u).promise : defaultRule(u));
    const u = await render(<App />);
    const input = await openPanel(u);
    useFake();
    await actFire(() => fireEvent.changeText(input, "续查片"));
    await advance(0);
    const started = wdSources();
    expect(started.has(8)).toBe(false); // 熔断源首轮跳过
    await advance(8500); // 首波迟到落定（成功空），remain=3500
    await act(async () => {
      wdEntries().forEach((e) => gateFor(e.u).resolve(res({ list: [] })));
    });
    await advance(0);
    // 自动续查第二波只启动 unchecked 源7（熔断源8 不在自动波内）
    expect(wdSources()).toEqual(new Set([...started, 7]));
    expect(wdCountFrom(8)).toBe(0);
    await advance(4000); // 源7 在途被封顶 abort，total=0 partial 只留继续查找钮
    u.getByText("继续查找");
    expect(u.queryByText(/部分源未查完|已查|加载中/)).toBeNull();
    const before = new Map([...started].map((n) => [n, wdCountFrom(n)]));
    await actFire(() => fireEvent.press(u.getByText("继续查找")));
    await advance(0);
    // 手动继续查找只查可重试未知(7 在途超时)+熔断(8)，成功空已查源不重查
    expect(wdSources()).toEqual(new Set([...started, 7, 8]));
    expect(wdCountFrom(7)).toBe(2);
    expect(wdCountFrom(8)).toBe(1);
    before.forEach((c, n) => expect(wdCountFrom(n)).toBe(c));
    await act(async () => {
      wdEntries()
        .filter((e) => [7, 8].includes(wdSourceOf(e.u)))
        .forEach((e) => gateFor(e.u).resolve(res({ list: [vod(wdSourceOf(e.u) * 100, `续查片${wdSourceOf(e.u) === 7 ? "七" : "八"}`)] })));
    });
    await advance(0);
    await advance(0);
    u.getByText("续查片七");
    u.getByText("续查片八");
    expect(u.queryByText(/部分源未查完|已查/)).toBeNull();
    expect(u.queryByText("继续查找")).toBeNull();
  });
});

describe("方案A：不支持搜索标定", () => {
  it("B8 纯文本「暂不支持搜索」首轮标定，第二轮跳过零请求无提示行", async () => {
    await seed([src(1), src(2, { isDefault: true })]);
    rule = (u) => {
      if (!u.includes("wd=")) return defaultRule(u);
      if (wdSourceOf(u) === 1) return plainTextRes("暂不支持搜索");
      return res({ list: [vod(201, wdOf(u))] });
    };
    const u = await render(<App />);
    const input = await openPanel(u);
    await fireEvent.changeText(input, "标定片");
    await waitFor(() => u.getByText("标定片"), { timeout: 4000 });
    // 标定落盘（健康账 unsupportedSearch）
    await waitFor(async () => {
      const raw = await AsyncStorage.getItem("luna-source-health");
      expect(raw && JSON.parse(raw)[api(1)]?.unsupportedSearch).toBe(true);
    }, { timeout: 3000 });
    const s1AfterRound1 = wdCountFrom(1);
    expect(s1AfterRound1).toBeGreaterThanOrEqual(1);
    await fireEvent.changeText(input, "标定片二");
    await waitFor(() => u.getByText("标定片二"), { timeout: 4000 });
    expect(u.queryByText(/已跳过/)).toBeNull();
    expect(wdCountFrom(1)).toBe(s1AfterRound1); // 第二轮零请求
  });

  it("B9 data 层：纯文本合成不支持返回；分类/详情/豆瓣正常 JSON 不受影响", async () => {
    rule = (u) => {
      if (u.includes("wd=")) return plainTextRes("暂不支持搜索");
      if (u.includes("search_subjects")) return res({ subjects: [{ id: "d1", title: "豆瓣片" }] });
      if (u.includes("ids=")) return res({ list: [vod(101, "详情片")] });
      return res({ list: [vod(102, "分类片")], class: [{ type_id: 6, type_name: "动作片" }] });
    };
    const d = await searchCmsByTitle(api(1), "标定片", 6000);
    expect(String(d?.msg || "")).toContain("不支持搜索");
    expect(d?.list).toEqual([]);
    await expect(fetchJsonViaProxy(`${api(1)}/?ac=list`)).resolves.toMatchObject({
      class: [{ type_id: 6, type_name: "动作片" }],
    });
    await expect(fetchJsonViaProxy(`${api(1)}/?ac=videolist&ids=101`)).resolves.toMatchObject({
      list: [expect.objectContaining({ vod_name: "详情片" })],
    });
    await expect(
      fetchJsonViaProxy("https://movie.douban.com/j/search_subjects?type=movie&tag=x"),
    ).resolves.toMatchObject({ subjects: [{ id: "d1", title: "豆瓣片" }] });
  });
});

describe("方案A：纯健康序/并发/先回先显", () => {
  it("B10 并发跑满 6 且 ≤6，健康序前 6 先启动、慢默认不占首槽", async () => {
    await seed(
      Array.from({ length: 8 }, (_, i) => src(i + 1, i === 7 ? { isDefault: true } : {})),
      {
        "luna-source-health": {
          ...fastHealth([1, 2, 3, 4, 5, 6, 7]),
          ...healthSeed({ 8: { fails: 0, lastMs: 9000, lastOkAt: Date.now() } }),
        },
      },
    );
    let active = 0;
    let maxActive = 0;
    rule = (u) => {
      if (!u.includes("wd=")) return defaultRule(u);
      active += 1;
      maxActive = Math.max(maxActive, active);
      return gateFor(u).promise.then((v) => { active -= 1; return v; });
    };
    const u = await render(<App />);
    const input = await openPanel(u);
    await fireEvent.changeText(input, "并发片");
    await waitFor(() => expect(wdSources().size).toBeGreaterThanOrEqual(4), { timeout: 4000 });
    await act(async () => {});
    expect(wdSources()).toEqual(new Set([1, 2, 3, 4, 5, 6])); // 慢默认(8)与第 7 源未启动
    expect(maxActive).toBe(6);
    for (let i = 0; i < 8 && !u.queryByText("没有找到匹配结果"); i += 1) {
      await act(async () => { resolveAllGates(res({ list: [] })); });
    }
    await waitFor(() => u.getByText("没有找到匹配结果"), { timeout: 4000 });
    expect(wdSources().size).toBe(8); // 查全部源
    expect(maxActive).toBe(6);
  });

  it("B11 先回先显零文案：首结果不等其余源即上屏，无已查进度", async () => {
    await seed([src(1, { isDefault: true }), src(2), src(3)]);
    rule = (u) => (u.includes("wd=") ? gateFor(u).promise : defaultRule(u));
    const u = await render(<App />);
    const input = await openPanel(u);
    await fireEvent.changeText(input, "先回片");
    await waitFor(() => expect(wdSources().size).toBe(3), { timeout: 4000 });
    const entryOf = (n: number) => wdEntries().find((e) => wdSourceOf(e.u) === n && e.u.includes("ac=list"))!;
    await act(async () => { gateFor(entryOf(1).u).resolve(res({ list: [] })); });
    // s1 空结果回落 videolist（首源）同样放行空，进度才计 1
    await waitFor(() => expect(wdEntries().some((e) => e.u.includes("ac=videolist"))).toBe(true), { timeout: 4000 });
    await act(async () => {
      wdEntries().filter((e) => e.u.includes("ac=videolist")).forEach((e) => gateFor(e.u).resolve(res({ list: [] })));
    });
    // s1 已落定但零文案：无已查进度、无结果冒充落态
    await act(async () => {});
    expect(u.queryByText(/已查|部分源未查完|加载中/)).toBeNull();
    expect(u.queryByText("先回片")).toBeNull();
    await act(async () => { gateFor(entryOf(2).u).resolve(res({ list: [vod(201, "先回片")] })); });
    await waitFor(() => u.getByText("先回片"), { timeout: 4000 });
    // s3 仍挂起：结果已上屏，无部分态/失败态冒充落态
    expect(u.queryByText(/部分源未查完/)).toBeNull();
    expect(u.queryByText("视频源暂时不可用")).toBeNull();
    await act(async () => { resolveAllGates(res({ list: [] })); });
    await waitFor(() => expect(u.queryByText(/加载中/)).toBeNull(), { timeout: 4000 });
    u.getByText("先回片");
  });
});

describe("方案A：异常场景", () => {
  it("B12 全空落空态，不冒充失败态/部分态", async () => {
    await seed([src(1, { isDefault: true }), src(2)]);
    rule = (u) => (u.includes("wd=") ? res({ list: [] }) : defaultRule(u));
    const u = await render(<App />);
    const input = await openPanel(u);
    await fireEvent.changeText(input, "空片");
    await waitFor(() => u.getByText("没有找到匹配结果"), { timeout: 4000 });
    u.getByText("换个关键词");
    expect(u.queryByText("视频源暂时不可用")).toBeNull();
    expect(u.queryByText(/部分源未查完/)).toBeNull();
  });

  it("B13 源池全停用（五态all-disabled）零搜索请求，落空态+源已全部停用/去启用", async () => {
    await seed([src(1, { enabled: false, isDefault: true })]);
    const u = await render(<App />);
    const input = await openPanel(u);
    await fireEvent.changeText(input, "无源片");
    await waitFor(() => u.getByText("没有找到匹配结果"), { timeout: 4000 });
    u.getByText("源已全部停用");
    u.getByText("去启用");
    expect(u.queryByText("去配置视频源")).toBeNull();
    expect(wdEntries()).toHaveLength(0);
  });

  it("B14 换词作废旧轮：旧词迟到结果不覆盖新词", async () => {
    await seed([src(1, { isDefault: true })]);
    rule = (u) => {
      if (!u.includes("wd=")) return defaultRule(u);
      if (wdOf(u) === "旧词片") return gateFor(u).promise;
      return res({ list: [vod(201, "新词片")] });
    };
    const u = await render(<App />);
    const input = await openPanel(u);
    await fireEvent.changeText(input, "旧词片");
    await waitFor(() => expect(wdEntries()).toHaveLength(1), { timeout: 4000 });
    await fireEvent.changeText(input, "新词片");
    await waitFor(() => u.getByText("新词片"), { timeout: 4000 });
    await act(async () => { resolveAllGates(res({ list: [vod(101, "旧词片")] })); });
    await act(async () => {});
    expect(u.queryByText("旧词片")).toBeNull();
    u.getByText("新词片");
  });
});
