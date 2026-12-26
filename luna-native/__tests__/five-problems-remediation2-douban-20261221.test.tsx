// QA 整改第2轮（2026-12-21 五问题批·审查 Critical C1 反序）
// C1 反序：对冲路（代理）先回空 subjects、先行路（直连）后回空
// subjects 时竞速必须落定回空数组。整改1 只修了「先行先空、对冲
// 后失败/超时」一序；反序下对冲空响应到达时先行未落定而等待，
// 先行后空时若只查 secondErr（对冲是成功空响应、无错误）便无人
// 落定 → Promise 挂死 + 全局请求槽永久泄漏 1 个。
// 守卫两例（对冲先空+先行后失败 / 先行后有数据）防整改误伤。
// 性能：假时钟+deferred 门控+微任务排空，挂死快速红不吃超时。
// 注意：主例红时槽位泄漏在本进程内无法回收，故主例排最后。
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
const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: any) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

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

/** 直连门控挂起、800ms 对冲代理先回空；返回放行直连的句柄与结果盒 */
const startHedgeEmptyFirst = async () => {
  const directGate = deferred<any>();
  legRule = (leg) =>
    leg === "direct" ? directGate.promise : jsonRes({ subjects: [] });
  const box: { value: any } = { value: "pending" };
  void fetchDouban(ENDPOINT, "movie", "热门").then(
    (v) => { box.value = v; },
    (e) => { box.value = e; },
  );
  await flushMicro();
  expect(legCalls).toEqual(["direct"]); // 800ms 前不惊动对冲路
  await act(async () => { await jest.advanceTimersByTimeAsync(800); });
  await flushMicro();
  expect(legCalls).toEqual(["direct", "proxy"]); // 对冲已发且先回空
  expect(box.value).toBe("pending"); // 先行未落定，此时等待正确
  return { directGate, box };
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

describe("C1 反序守卫：对冲先空、先行后落定", () => {
  it("对冲先空(E)、先行后网络失败(T)：矩阵E+T抛可重试聚合落定且不漏槽", async () => {
    const { directGate, box } = await startHedgeEmptyFirst();
    await act(async () => { directGate.reject(new TypeError("Network request failed")); });
    await flushMicro();
    expect(isRetryableFetchError(box.value)).toBe(true);
    await expectNoSlotLeak();
  });

  it("对冲先空、先行后有数据：先行胜出上屏且不漏槽", async () => {
    const { directGate, box } = await startHedgeEmptyFirst();
    await act(async () => {
      directGate.resolve(jsonRes({ subjects: [{ id: "d9", title: "反序胜出片", cover: "", rate: "9.0" }] }));
    });
    await flushMicro();
    expect(Array.isArray(box.value)).toBe(true);
    expect(box.value.map((x: any) => x.title)).toEqual(["反序胜出片"]);
    await expectNoSlotLeak();
  });

  it("C1 反序主例：对冲先空、先行后空：回空数组落定且不漏槽（不得挂死）", async () => {
    const { directGate, box } = await startHedgeEmptyFirst();
    await act(async () => { directGate.resolve(jsonRes({ subjects: [] })); });
    await flushMicro();
    // 两路都不可用（空 subjects）：按方案回不可用响应→空数组。
    // pending 即挂死：全局槽被永久占用，后续请求少 1 槽。
    expect(box.value).toEqual([]);
    await expectNoSlotLeak();
  });
});
