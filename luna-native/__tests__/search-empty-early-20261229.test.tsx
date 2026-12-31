// QA 基线（2026-12-29，批次②搜索空结果慢，变更单
// CR-20261229-douban-tap-retry 追加②）：已查源过半且全空先出空态，
// 剩余源后台继续、有结果再补上屏，不等全部源查完（现等待约 6 秒）。
// 只 QA 改用例，开发只改业务代码。断言即验收标准，不得降标：
// ① 过半全空先出空态：6 源已查 4 源（>半数）全空、余 2 源仍挂起时
//    即显「没有找到匹配结果」+「换个关键词」，不再显「加载中」等待态，
//    不冒充部分态/失败态；恰半数 3/6 全空尚不出空态（过半才出）。
// ② 后台补结果：先出空态后剩余源回结果，结果补上屏、空态消失，
//    且不等最后一个源查完；全部查完结果保留、无空态/部分态残留。
// ③ 全部查完仍空：保持空态+「换个关键词」，无「继续查找」
//    （已查完无 unchecked，继续查找口径不变）、无部分态/失败态/加载中。
// ④ 过半但有结果：不误出空态，结果正常上屏。
// ⑤ 审查追加：空态分母计入熔断跳过 skippedCircuit——有熔断
//    跳过源时不得按 ordered 分母先出空态（6 源 2 熔断、已查
//    3 源全空：3/4 过半误出，计入分母 3/6 恰半数不出）。
// 手法同 search-budget-20261222：deferred 门控逐个放行、假时钟冻结
// 单源/封顶定时器（防挂起源超时被计已查污染「不等全部源」断言）、
// 防抖注入 0。健康序 s1→s6（lastMs 递增），并发 6 全启动；
// 首源 s1 空结果回落 videolist，须一并放行才计已查（同 B11）。
// 区头进度（已查 N/M）先出空态时可保留，本文件不断言其去留；
// 只断言空态替代「加载中」等待行、剩余源后台静默继续。
import { act, cleanup, fireEvent, render } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App, { __setSearchDebounceMsForTest } from "../App";
import { setProxyBases } from "../src/data";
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
const vod = (id: number, name: string) => ({
  vod_id: id, vod_name: name, vod_pic: "https://img.example.com/p.jpg",
  type_name: "电影", vod_year: 2024, vod_hits: 100,
  vod_play_url: "https://a.com/1.m3u8",
});
const api = (n: number) => `https://s${n}.example.com/api`;
const src = (n: number, extra: any = {}) => ({ id: `s${n}`, name: `源${n}`, api: api(n), enabled: true, ...extra });

type Entry = { u: string; at: number };
let requested: Entry[] = [];

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
const gates = new Map<string, ReturnType<typeof deferred<any>>>();
/** 门控挂起（不响应 abort，模拟慢源未回）；同 URL 复用同一门 */
const gateFor = (key: string) => {
  if (!gates.has(key)) gates.set(key, deferred<any>());
  return gates.get(key)!;
};
const resolveAllGates = (v: any) => { [...gates.values()].forEach((g) => g.resolve(v)); };

const defaultRule = (u: string) =>
  u.includes("search_subjects") ? res({ subjects: [] }) : res({ list: [], class: [] });

const mockFetch = jest.fn(async (url: string, _init?: any) => {
  const u = unwrapProxyUrl(url);
  requested.push({ u, at: Date.now() });
  return u.includes("wd=") ? gateFor(u).promise : defaultRule(u);
});

async function seed(circuitNs: number[] = []) {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem(
    "luna-video-sources",
    JSON.stringify(Array.from({ length: 6 }, (_, i) => src(i + 1, i === 5 ? { isDefault: true } : {}))),
  );
  // 健康序 s1→s6：lastMs 递增，纯健康序下 s1 为首源（空回落 videolist）；
  // circuitNs 为熔断源（fails>=2 且冷却期内，partitionSearchPool 跳过）
  await AsyncStorage.setItem(
    "luna-source-health",
    JSON.stringify(Object.fromEntries(
      [1, 2, 3, 4, 5, 6].map((n) => [
        api(n),
        circuitNs.includes(n)
          ? { fails: 2, lastMs: 8000, lastFailAt: Date.now() }
          : { fails: 0, lastMs: n * 100, lastOkAt: Date.now() },
      ]),
    )),
  );
}

const wdEntries = () => requested.filter((e) => e.u.includes("wd="));
const spinners = (u: any) => {
  const out: any[] = [];
  const walk = (n: any) => { if (!n || typeof n !== "object") return; out.push(n); (n.children || []).forEach(walk); };
  walk(u.container);
  return out.filter((n) => (typeof n.type === "string" ? n.type : n.type?.name) === "ActivityIndicator");
};
const wdSourceOf = (u: string) => Number(/s(\d+)\.example/.exec(u)?.[1]);
const listEntryOf = (n: number) =>
  wdEntries().find((e) => wdSourceOf(e.u) === n && e.u.includes("ac=list"));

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
const flush = async () => { await advance(0); await advance(0); };
const actFire = async (fn: () => any) => { await act(async () => { await fn(); }); };

/** 开搜索面板、假时钟下提交关键词，断言非熔断源并发全启动（门控挂起） */
async function startSearch(keyword: string, circuitNs: number[] = []) {
  await seed(circuitNs);
  const u = await render(<App />);
  await fireEvent.press(u.getByLabelText("搜索"));
  const input = u.getByLabelText("搜索片名、演员或热播剧...");
  useFake();
  await actFire(() => fireEvent.changeText(input, keyword));
  await flush();
  expect(new Set(wdEntries().map((e) => wdSourceOf(e.u))))
    .toEqual(new Set([1, 2, 3, 4, 5, 6].filter((n) => !circuitNs.includes(n))));
  return u;
}

/** 放行某源 ac=list 门控并 flush 发布链 */
async function resolveList(n: number, body: any) {
  const entry = listEntryOf(n);
  expect(entry).toBeTruthy();
  await act(async () => { gateFor(entry!.u).resolve(body); });
  await flush();
}

/** 放行某源空结果；首源 s1 另放行 videolist 回落，才计已查 */
async function resolveEmpty(n: number) {
  await resolveList(n, res({ list: [] }));
  if (n !== 1) return;
  for (let i = 0; i < 5 && !wdEntries().some((e) => e.u.includes("ac=videolist")); i += 1) {
    await flush();
  }
  const fallback = wdEntries().find((e) => e.u.includes("ac=videolist"));
  expect(fallback).toBeTruthy();
  await act(async () => { gateFor(fallback!.u).resolve(res({ list: [] })); });
  await flush();
}

beforeEach(() => {
  __setSearchDebounceMsForTest(0); // 防抖注入 0，免真实等待 500ms
  requested = [];
  gates.clear();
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

describe("批次②：搜索空结果先出空态", () => {
  it("E1 已查过半全空先出空态，不等全部源；恰半数尚不出", async () => {
    const u = await startSearch("早空片");
    // 已查 3/6（恰半数）全空：未过半，不出空态，仍在查
    await resolveEmpty(2);
    await resolveEmpty(3);
    await resolveEmpty(4);
    expect(u.queryByText(/已查/)).toBeNull(); // 零文案
    expect(spinners(u).length).toBeGreaterThan(0); // 只转圈
    expect(u.queryByText("没有找到匹配结果")).toBeNull();
    // 已查 4/6（过半）全空，s1/s6 仍挂起：先出空态，不等全部源
    await resolveEmpty(5);
    u.getByText("没有找到匹配结果");
    u.getByText("换个关键词");
    expect(u.queryByText(/加载中/)).toBeNull(); // 空态替代等待行
    expect(u.queryByText(/部分源未查完/)).toBeNull(); // 不冒充部分态
    expect(u.queryByText("继续查找")).toBeNull();
    expect(u.queryByText("视频源暂时不可用")).toBeNull(); // 不冒充失败态
    // 剩余源仍在后台查：请求未被取消/重发，源集合不变
    expect(new Set(wdEntries().map((e) => wdSourceOf(e.u)))).toEqual(new Set([1, 2, 3, 4, 5, 6]));
  });

  it("E2 先出空态后剩余源后台出结果，补上屏且空态消失", async () => {
    const u = await startSearch("补回片");
    await resolveEmpty(2);
    await resolveEmpty(3);
    await resolveEmpty(4);
    await resolveEmpty(5);
    u.getByText("没有找到匹配结果"); // 先出空态（s1/s6 仍挂起）
    // 剩余源 s6 后台回结果：不等 s1 查完即补上屏，空态消失
    await resolveList(6, res({ list: [vod(601, "补回片")] }));
    u.getByText("补回片");
    expect(u.queryByText("没有找到匹配结果")).toBeNull();
    expect(u.queryByText("换个关键词")).toBeNull();
    // 最后一个源 s1 查完仍空：结果保留，无空态/部分态/继续查找残留
    await resolveEmpty(1);
    u.getByText("补回片");
    expect(u.queryByText("没有找到匹配结果")).toBeNull();
    expect(u.queryByText(/部分源未查完/)).toBeNull();
    expect(u.queryByText("继续查找")).toBeNull();
    expect(u.queryByText(/加载中/)).toBeNull();
  });

  it("E3 全部查完仍空保持空态，无继续查找（口径不变）", async () => {
    const u = await startSearch("全空片");
    await resolveEmpty(2);
    await resolveEmpty(3);
    await resolveEmpty(4);
    await resolveEmpty(5);
    await resolveEmpty(6);
    await resolveEmpty(1);
    u.getByText("没有找到匹配结果");
    u.getByText("换个关键词");
    // 已查完无 unchecked：不显继续查找/部分态，不冒充失败态，加载结束
    expect(u.queryByText("继续查找")).toBeNull();
    expect(u.queryByText(/部分源未查完/)).toBeNull();
    expect(u.queryByText("视频源暂时不可用")).toBeNull();
    expect(u.queryByText(/加载中/)).toBeNull();
  });

  it("E4 已查过半但有结果，不误出空态", async () => {
    const u = await startSearch("有果片");
    await resolveEmpty(2);
    await resolveEmpty(3);
    await resolveEmpty(4);
    // 第 4 源（过半）回结果，s1/s6 仍挂起：结果上屏，无空态
    await resolveList(5, res({ list: [vod(501, "有果片")] }));
    u.getByText("有果片");
    expect(u.queryByText("没有找到匹配结果")).toBeNull();
    expect(u.queryByText("换个关键词")).toBeNull();
    expect(u.queryByText(/部分源未查完/)).toBeNull();
    // 剩余源查完仍空：结果保留，不回落空态
    await resolveEmpty(6);
    await resolveEmpty(1);
    u.getByText("有果片");
    expect(u.queryByText("没有找到匹配结果")).toBeNull();
    expect(u.queryByText(/加载中/)).toBeNull();
  });

  it("E5 审查：有熔断跳过时空态分母计入 skippedCircuit，不先出空态", async () => {
    // 6 源中 s5/s6 熔断跳过（零请求），实际查 s1-s4；
    // 已查 3 源全空：按 ordered 分母 3/4 过半会先出空态，
    // 分母计入 skippedCircuit 后 3/6 恰半数，不得先出空态
    const u = await startSearch("熔断分母片", [5, 6]);
    await resolveEmpty(2);
    await resolveEmpty(3);
    await resolveEmpty(4);
    expect(u.queryByText("没有找到匹配结果")).toBeNull();
    expect(u.queryByText("换个关键词")).toBeNull();
    expect(u.queryByText(/加载中/)).toBeNull(); // 零文案
    expect(spinners(u).length).toBeGreaterThan(0); // 仍在查（s1 挂起）只转圈
    expect(u.queryByText("继续查找")).toBeNull();
    // 熔断源全程零 wd 请求
    expect(new Set(wdEntries().map((e) => wdSourceOf(e.u)))).toEqual(new Set([1, 2, 3, 4]));
    // 剩余 ordered 源查完仍空：有 skippedCircuit 落部分态可继续
    // 查找，不下「没有找到」完整结论
    await resolveEmpty(1);
    expect(u.queryByText("没有找到匹配结果")).toBeNull();
    expect(u.queryByText(/部分源未查完/)).toBeNull(); // 零文案只留钮
    u.getByText("继续查找");
    expect(new Set(wdEntries().map((e) => wdSourceOf(e.u)))).toEqual(new Set([1, 2, 3, 4]));
  });
});
