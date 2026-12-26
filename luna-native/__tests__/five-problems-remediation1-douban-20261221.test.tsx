// QA 整改第1轮（2026-12-21 五问题批·审查 Critical C1）
// C1：豆瓣先行路返回空 subjects（isUsable=false）后，对冲路网络失败/
// 超时时竞速必须落定（回空数组落失败态，方案 P1 口径：两路都不可用
// 或一路不可用一路网络失败返回不可用响应），不得挂死并泄漏全局
// 请求槽（竞速只占 1 槽，挂死即永久少 1 槽）。
// 性能：假时钟+微任务排空，settled 标志断言，挂死时快速红不吃超时。
import { act } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fetchDouban, isRetryableFetchError, setProxyBases, setSourceRoutes } from "../src/data";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const PROXY = "https://proxy.example.com";
const ENDPOINT = "https://movie.douban.com/j/search_subjects";
const jsonRes = (body: any, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => "",
});
const hangUntilAbort = (init?: any) =>
  new Promise((_res, rej) => {
    const sig = init?.signal;
    if (sig?.aborted) rej(new Error("AbortError"));
    else sig?.addEventListener?.("abort", () => rej(new Error("AbortError")));
  });

type Leg = "direct" | "proxy";
let legCalls: Leg[] = [];
let legRule: (leg: Leg, init?: any) => any = () => jsonRes({ subjects: [] });
const mockFetch = jest.fn(async (url: string, init?: any) => {
  const leg: Leg = String(url).startsWith(PROXY) ? "proxy" : "direct";
  legCalls.push(leg);
  return legRule(leg, init);
});
const flushMicro = async (n = 16) => {
  await act(async () => {
    for (let i = 0; i < n; i++) await Promise.resolve();
  });
};
/** 落定后 8 路并发须全部立即拿到槽（上限 8）：漏 1 槽则第 8 路排队不落定 */
const expectNoSlotLeak = async () => {
  legRule = () => jsonRes({ subjects: [{ id: "d1", title: "槽位片", cover: "", rate: "8.0" }] });
  const settled: boolean[] = Array(8).fill(false);
  const ps = settled.map((_, i) =>
    fetchDouban(ENDPOINT, "movie", "热门").then(
      () => { settled[i] = true; },
      () => { settled[i] = true; },
    ),
  );
  await flushMicro(24);
  expect(settled).toEqual(Array(8).fill(true));
  await Promise.all(ps);
};

beforeEach(() => {
  legCalls = [];
  legRule = () => jsonRes({ subjects: [] });
  (globalThis as any).fetch = mockFetch;
  mockFetch.mockClear();
  setProxyBases(PROXY, "");
  setSourceRoutes({});
  jest.useFakeTimers({
    doNotFake: [
      "requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
      "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime",
    ] as any,
  });
});
afterEach(async () => {
  await act(async () => { await jest.advanceTimersByTimeAsync(9000); });
  jest.useRealTimers();
  setProxyBases("", "");
  setSourceRoutes({});
});

describe("C1 豆瓣先行空+对冲失败/超时落定不泄漏槽", () => {
  it("先行直连空(E)、对冲代理网络失败(T)：矩阵E+T抛可重试聚合落定且不漏槽", async () => {
    legRule = (leg) => {
      if (leg === "direct") return jsonRes({ subjects: [] });
      throw new TypeError("Network request failed");
    };
    let value: any = "pending";
    void fetchDouban(ENDPOINT, "movie", "热门").then(
      (v) => { value = v; },
      (e) => { value = e; },
    );
    await flushMicro();
    expect(legCalls).toEqual(["direct", "proxy"]);
    // §5.2矩阵 E+T：空腿不吞瞬时性，抛聚合供重试判定（旧口径回空数组已废），
    // 不得 pending 挂死（挂死即全局槽永久泄漏）
    expect(isRetryableFetchError(value)).toBe(true);
    await expectNoSlotLeak();
  });

  it("先行直连空(E)、对冲代理挂死超时(T)：8秒封顶抛可重试聚合且不漏槽", async () => {
    legRule = (leg, init) =>
      leg === "direct" ? jsonRes({ subjects: [] }) : hangUntilAbort(init);
    let value: any = "pending";
    void fetchDouban(ENDPOINT, "movie", "热门").then(
      (v) => { value = v; },
      (e) => { value = e; },
    );
    await flushMicro();
    expect(legCalls).toEqual(["direct", "proxy"]);
    expect(value).toBe("pending");
    await act(async () => { await jest.advanceTimersByTimeAsync(8000); });
    await flushMicro();
    expect(isRetryableFetchError(value)).toBe(true);
    await expectNoSlotLeak();
  });
});
