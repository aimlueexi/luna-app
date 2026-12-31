// QA 修前红用例（2026-12-26 整批残留，规格 architect-spec.md 唯一口径）。
// 本文件：探活口径统一/取消限长（§3.2/3.3）、豆瓣双腿矩阵+Retry-After
// 穿透（§5.2/5.3 数据层部分）、几何纯函数（§1.1 UI10b/B10）。
// 只写测试不改业务代码。守护型（修前应绿）用例名带「守护」。
// CI 稳定：假时钟/条件等待，mock 延迟差 >=300ms，不靠墙钟排序。
import { act, cleanup, render } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { useEffect } from "react";
import { Text } from "react-native";
import {
  fetchDouban,
  isRetryableFetchError,
  setProxyBases,
} from "../src/data";
import { checkStreamAlive, fastestOtherSource, useSourceProbes } from "../src/probe";
import { unwrapProxyUrl } from "./mock-fetch";

const dataMod: any = require("../src/data");
const layoutMod: any = require("../src/landscapeLayout");

const useFake = () =>
  jest.useFakeTimers({
    doNotFake: [
      "requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
      "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime",
    ] as any,
  });
const flush = async (rounds = 8) => {
  for (let i = 0; i < rounds; i++) await act(async () => { await Promise.resolve(); });
};
const advance = async (ms: number) => {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  await flush();
};

const res = (body: any, status = 200, headers: Record<string, string> = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (k: string) => headers[k.toLowerCase()] ?? null },
  json: async () => body,
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});

beforeEach(() => {
  setProxyBases("", "");
});
afterEach(async () => {
  await act(async () => { cleanup(); });
  jest.clearAllTimers();
  jest.useRealTimers();
  setProxyBases("", "");
});

// ================= §3.3 候选口径统一 =================
describe("§3.3 fastestOtherSource 候选口径（opts 统一身份）", () => {
  const cur = { id: "cur", name: "当前源", api: "https://cur.example.com/api", enabled: true };
  const cand = (extra: any = {}) => ({
    id: "c1", name: "候选源", api: "https://c1.example.com/api", enabled: true, ...extra,
  });
  const okProbe = (extra: any = {}) => ({
    status: "ok", ms: 500, streamMs: 500, probedAt: Date.now(), episodes: 36,
    hit: { title: "家族计划", year: "2025", episodes: 36, episodeUrls: ["https://c1.example.com/1.m3u8"] },
    ...extra,
  });
  const call = (probes: any, sources: any[], currentApi: string, tried: any, opts: any) =>
    (fastestOtherSource as any)(probes, sources, currentApi, tried, opts);
  const baseOpts = { title: "家族计划第二季", year: "2025", targetEpisode: 1, adultFilter: true, hideAdultSource: false };

  it("剥季数命中认得出：查询带第二季、hit 无后缀仍合格（守护方向）", () => {
    const best = call({ c1: okProbe() }, [cur, cand()], cur.api, new Set(), baseOpts);
    expect(best?.src.id).toBe("c1");
  });

  it("同名异年排除：hit.year 与目标年不一致不合格", () => {
    const best = call(
      { c1: okProbe({ hit: { title: "家族计划", year: "2019", episodes: 36, episodeUrls: ["https://c1.example.com/1.m3u8"] } }) },
      [cur, cand()], cur.api, new Set(), baseOpts,
    );
    expect(best).toBeNull();
  });

  it("年份未知放行（守护）：hit 无年份仍合格", () => {
    const best = call(
      { c1: okProbe({ hit: { title: "家族计划", episodes: 36, episodeUrls: ["https://c1.example.com/1.m3u8"] } }) },
      [cur, cand()], cur.api, new Set(), baseOpts,
    );
    expect(best?.src.id).toBe("c1");
  });

  it("目标集空位排除：episodeUrls 目标集为空串不合格", () => {
    const best = call(
      { c1: okProbe({ episodes: 3, hit: { title: "家族计划", year: "2025", episodes: 3, episodeUrls: ["https://c1.example.com/1.m3u8", "", "https://c1.example.com/3.m3u8"] } }) },
      [cur, cand()], cur.api, new Set(), { ...baseOpts, targetEpisode: 2 },
    );
    expect(best).toBeNull();
  });

  // L终1：fastestOtherSource 目标集 trim 判空与 probeHitOk 统一
  // （代码已修、补用例守护）：纯空白哪怕集数计数达标也不合格。
  it("L终1 目标集纯空白排除：集数达标也不合格（守护）", () => {
    const best = call(
      { c1: okProbe({ episodes: 3, hit: { title: "家族计划", year: "2025", episodes: 3, episodeUrls: ["https://c1.example.com/1.m3u8", "   ", "https://c1.example.com/3.m3u8"] } }) },
      [cur, cand()], cur.api, new Set(), { ...baseOpts, targetEpisode: 2 },
    );
    expect(best).toBeNull();
  });

  it("L终1 空白目标集最快源被跳过：改选次快合格源（守护）", () => {
    const c2 = { id: "c2", name: "次快源", api: "https://c2.example.com/api", enabled: true };
    const best = call(
      {
        c1: okProbe({ ms: 100, streamMs: 100, episodes: 3, hit: { title: "家族计划", year: "2025", episodes: 3, episodeUrls: ["https://c1.example.com/1.m3u8", " \t ", "https://c1.example.com/3.m3u8"] } }),
        c2: okProbe({ ms: 900, streamMs: 900, episodes: 3, hit: { title: "家族计划", year: "2025", episodes: 3, episodeUrls: ["https://c2.example.com/1.m3u8", "https://c2.example.com/2.m3u8", "https://c2.example.com/3.m3u8"] } }),
      },
      [cur, cand(), c2], cur.api, new Set(), { ...baseOpts, targetEpisode: 2 },
    );
    expect(best?.src.id).toBe("c2");
  });

  it("集数不足排除：hit.episodes < targetEpisode 不合格", () => {
    const best = call(
      { c1: okProbe({ episodes: 2, hit: { title: "家族计划", year: "2025", episodes: 2, episodeUrls: ["https://c1.example.com/1.m3u8", "https://c1.example.com/2.m3u8"] } }) },
      [cur, cand()], cur.api, new Set(), { ...baseOpts, targetEpisode: 5 },
    );
    expect(best).toBeNull();
  });

  it("成人过滤开启后旧 ok 失效：isAdult 候选在 adultFilter 下不合格", () => {
    const best = call({ c1: okProbe() }, [cur, cand({ isAdult: true })], cur.api, new Set(), baseOpts);
    expect(best).toBeNull();
  });

  it("成人过滤关闭时成人源可合格（守护）：adultFilter=false 且 hideAdultSource=false", () => {
    const best = call(
      { c1: okProbe() }, [cur, cand({ isAdult: true })], cur.api, new Set(),
      { ...baseOpts, adultFilter: false, hideAdultSource: false },
    );
    expect(best?.src.id).toBe("c1");
  });

  it("api 变体同源排除：尾斜杠/大小写/默认端口变体的当前源不得被选", () => {
    const variant = { id: "c1", name: "当前源变体", api: "https://CUR.example.com:443/api/", enabled: true };
    const best = call({ c1: okProbe() }, [cur, variant], cur.api, new Set(), baseOpts);
    expect(best).toBeNull();
  });

  it("已试源按归一排除：tried 含变体 api 时候选不合格", () => {
    const best = call(
      { c1: okProbe() }, [cur, cand()], cur.api,
      new Set(["https://C1.example.com:443/api/"]), baseOpts,
    );
    expect(best).toBeNull();
  });

  it("标题不匹配排除：hit 标题与目标（剥后）不同不合格", () => {
    const best = call(
      { c1: okProbe({ hit: { title: "别的剧", year: "2025", episodes: 36, episodeUrls: ["https://c1.example.com/1.m3u8"] } }) },
      [cur, cand()], cur.api, new Set(), baseOpts,
    );
    expect(best).toBeNull();
  });

  it("不合格快候选不压合格慢候选：选源跳过异年快源取合格源", () => {
    const c2 = { id: "c2", name: "合格源", api: "https://c2.example.com/api", enabled: true };
    const best = call(
      {
        c1: okProbe({ streamMs: 100, hit: { title: "家族计划", year: "2019", episodes: 36, episodeUrls: ["https://c1.example.com/1.m3u8"] } }),
        c2: okProbe({ streamMs: 900 }),
      },
      [cur, cand(), c2], cur.api, new Set(), baseOpts,
    );
    expect(best?.src.id).toBe("c2");
  });

  it("normalizeTitle/stripSeasonSuffix 抽到 data.ts 导出共用（规格 §3.3-3）", () => {
    expect(typeof dataMod.normalizeTitle).toBe("function");
    expect(typeof dataMod.stripSeasonSuffix).toBe("function");
    expect(dataMod.stripSeasonSuffix("家族计划第二季")).toBe("家族计划");
    expect(dataMod.normalizeTitle("家族 计划：第二季")).toBe(dataMod.normalizeTitle("家族计划"));
  });
});

// ================= §3.2 探活取消/限长 =================
describe("§3.2 checkStreamAlive 取消通道与限长", () => {
  it("慢滴 playlist body：deadline 到期真断落 false，不无限挂", async () => {
    useFake();
    let bodyAborted = false;
    (globalThis as any).fetch = jest.fn(async (_u: string, init?: any) => {
      const sig = init?.signal;
      return {
        ok: true, status: 200,
        text: () => new Promise<string>((_resolve, reject) => {
          sig?.addEventListener?.("abort", () => {
            bodyAborted = true;
            reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          });
        }),
      };
    });
    let settled: boolean | null = null;
    const p = checkStreamAlive("https://cdn.example.com/a.m3u8", 1000).then((v) => { settled = v; });
    await flush();
    await advance(999);
    expect(settled).toBeNull();
    await advance(400); // 差距 >=300ms 判到期
    void p;
    expect(settled).toBe(false);
    expect(bodyAborted).toBe(true);
  });

  it("外部 signal abort 立即断流层请求（第三参 signal）", async () => {
    useFake();
    let seenSignal: any = null;
    (globalThis as any).fetch = jest.fn(async (_u: string, init?: any) => {
      seenSignal = init?.signal;
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener?.("abort", () =>
          reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      });
    });
    const ctrl = new AbortController();
    let settled: boolean | null = null;
    const p = (checkStreamAlive as any)("https://cdn.example.com/a.m3u8", 60000, ctrl.signal)
      .then((v: boolean) => { settled = v; });
    await flush();
    ctrl.abort();
    await flush();
    void p;
    expect(settled).toBe(false);
    expect(seenSignal?.aborted).toBe(true);
  });

  it("超大 playlist（>1MB 字符）判 streamfail，不继续解析子资源", async () => {
    const huge = "#EXTM3U\n" + "x".repeat(1024 * 1024 + 16) + "\nseg.ts\n";
    const fetchMock = jest.fn(async () => res(huge));
    (globalThis as any).fetch = fetchMock;
    await expect(checkStreamAlive("https://cdn.example.com/a.m3u8", 6000)).resolves.toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1); // 不再请求分片
  });

  it("正常 playlist+分片可达仍 true（守护）", async () => {
    (globalThis as any).fetch = jest.fn(async (u: string) =>
      String(u).endsWith(".ts") ? res("\x47\x40\x00\x10segment", 200) : res("#EXTM3U\n#EXTINF:10,\nseg.ts\n")); // CR-20261231 分片非空
    await expect(checkStreamAlive("https://cdn.example.com/a.m3u8", 6000)).resolves.toBe(true);
  });

  it("分片 Range 段同受外部 signal：abort 后落 false", async () => {
    useFake();
    (globalThis as any).fetch = jest.fn(async (u: string, init?: any) => {
      if (String(u).endsWith(".m3u8")) return res("#EXTM3U\n#EXTINF:10,\nseg.ts\n");
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener?.("abort", () =>
          reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      });
    });
    const ctrl = new AbortController();
    let settled: boolean | null = null;
    const p = (checkStreamAlive as any)("https://cdn.example.com/a.m3u8", 60000, ctrl.signal)
      .then((v: boolean) => { settled = v; });
    await flush();
    ctrl.abort();
    await flush();
    void p;
    expect(settled).toBe(false);
  });
});

describe("§3.2 useSourceProbes 换片取消与槽守恒", () => {
  const sources = Array.from({ length: 6 }, (_, i) => ({
    id: `s${i + 1}`, name: `源${i + 1}`, api: `https://s${i + 1}.example.com/api`, enabled: true,
  }));

  function ProbeHarness({ expose }: { title: string; expose: (api: any) => void }) {
    const api = useSourceProbes(sources as any, true, false);
    useEffect(() => { expose(api); });
    return <Text>{JSON.stringify(api.probes)}</Text>;
  }

  it("换片 abort 旧代次在途请求；waiters 取消不漏槽，后续探活可进", async () => {
    useFake();
    const signals: any[] = [];
    const hangRejecters: Array<(e: any) => void> = [];
    let mode: "hang" | "ok" = "hang";
    (globalThis as any).fetch = jest.fn(async (url: string, init?: any) => {
      const u = unwrapProxyUrl(url);
      if (init?.signal) signals.push(init.signal);
      if (mode === "hang") {
        return new Promise((_resolve, reject) => {
          hangRejecters.push(reject);
          init?.signal?.addEventListener?.("abort", () =>
            reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
        });
      }
      if (u.includes("ac=videolist")) {
        return res({ list: [{ vod_id: 1, vod_name: "新片", vod_play_url: "第1集$https://cdn.example.com/1.m3u8" }] });
      }
      return res("#EXTM3U\n#EXTINF:10,\nseg.ts\n");
    });
    let api: any = null;
    const u = await render(<ProbeHarness title="旧片" expose={(a) => { api = a; }} />);
    await act(async () => { api.probe("旧片"); });
    await flush();
    const oldSignals = [...signals];
    expect(oldSignals.length).toBeGreaterThanOrEqual(4); // 并发池 4 在途
    // 换片：旧代次全部 abort（含排队 waiters 不占槽）
    mode = "ok";
    await u.rerender(<ProbeHarness title="新片" expose={(a) => { api = a; }} />);
    await act(async () => { api.probe("新片"); });
    await flush(20);
    expect(oldSignals.every((s) => s.aborted)).toBe(true);
    // 槽守恒：新片 6 源全部落定 ok（waiters 泄漏会卡住后 2 源）
    await advance(1000);
    const probes = api.probes;
    const okCount = Object.values(probes).filter((p: any) => p.status === "ok").length;
    // 清理挂死请求释放全局槽，防污染后续用例（断言已完成，不影响红绿）
    hangRejecters.forEach((r) => r(Object.assign(new Error("aborted"), { name: "AbortError" })));
    await flush(20);
    expect(okCount).toBe(6);
  });

  it("卸载取消在途探活：unmount 后旧请求 signal abort", async () => {
    const signals: any[] = [];
    const hangRejecters: Array<(e: any) => void> = [];
    (globalThis as any).fetch = jest.fn(async (_url: string, init?: any) => {
      if (init?.signal) signals.push(init.signal);
      return new Promise((_resolve, reject) => {
        hangRejecters.push(reject);
        init?.signal?.addEventListener?.("abort", () =>
          reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      });
    });
    let api: any = null;
    const u = await render(<ProbeHarness title="卸载片" expose={(a) => { api = a; }} />);
    await act(async () => { api.probe("卸载片"); });
    await flush();
    expect(signals.length).toBeGreaterThanOrEqual(1);
    await act(async () => { u.unmount(); });
    await flush();
    const aborted = signals.every((sig) => sig.aborted);
    hangRejecters.forEach((r) => r(Object.assign(new Error("aborted"), { name: "AbortError" })));
    await flush();
    expect(aborted).toBe(true);
  });

  it("探活剥后名先查：标题带季数时 wd=剥后名，无命中才回落原名（串行）", async () => {
    const wds: string[] = [];
    (globalThis as any).fetch = jest.fn(async (url: string) => {
      const u = unwrapProxyUrl(url);
      if (u.includes("ac=videolist")) {
        wds.push(decodeURIComponent(/wd=([^&]+)/.exec(u)?.[1] || ""));
        return res({ list: [{ vod_id: 1, vod_name: "家族计划", vod_year: 2025, vod_play_url: "第1集$https://cdn.example.com/1.m3u8" }] });
      }
      return res("#EXTM3U\n#EXTINF:10,\nseg.ts\n");
    });
    let api: any = null;
    await render(<ProbeHarness title="家族计划第二季" expose={(a) => { api = a; }} />);
    await act(async () => { api.probe("家族计划第二季"); });
    await flush(20);
    expect(wds.length).toBeGreaterThan(0);
    expect(wds.every((w) => w === "家族计划")).toBe(true);
    const okCount = Object.values(api.probes).filter((p: any) => p.status === "ok").length;
    expect(okCount).toBeGreaterThan(0);
  });
});

// ================= §5.2 豆瓣双腿矩阵 16 格 =================
describe("§5.2 isRetryableFetchError 双腿矩阵（T/D/E/A）", () => {
  const T = () => Object.assign(new Error("timeout"), { __lunaTimeoutMs: 8000 });
  const D = () => new Error("HTTP 403");
  const E = () => Object.assign(new Error("empty"), { __lunaEmptyLeg: true });
  const A = () => Object.assign(new Error("aborted"), { name: "AbortError" });
  const agg = (a: any, b: any) => Object.assign(new Error("agg"), { __lunaLegErrors: [a, b] });
  // 规格矩阵：任一 T 且无 A -> 重试；含 A 永不；无 T 不重试
  const cases: Array<[string, () => any, () => any, boolean]> = [
    ["T×T", T, T, true], ["T×D", T, D, true], ["T×E", T, E, true], ["T×A", T, A, false],
    ["D×T", D, T, true], ["D×D", D, D, false], ["D×E", D, E, false], ["D×A", D, A, false],
    ["E×T", E, T, true], ["E×D", E, D, false], ["E×E", E, E, false], ["E×A", E, A, false],
    ["A×T", A, T, false], ["A×D", A, D, false], ["A×E", A, E, false], ["A×A", A, A, false],
  ];
  it.each(cases.map(([name, mkA, mkB, expected]) => ({ name, mkA, mkB, expected })))(
    "矩阵 $name",
    ({ mkA, mkB, expected }) => {
      expect(isRetryableFetchError(agg(mkA(), mkB()))).toBe(expected);
    },
  );

  it("单腿分类（守护）：T 重试 / D·E·A 不重试", () => {
    expect(isRetryableFetchError(T())).toBe(true);
    expect(isRetryableFetchError(new Error("HTTP 429"))).toBe(true);
    expect(isRetryableFetchError(new Error("HTTP 503"))).toBe(true);
    expect(isRetryableFetchError(D())).toBe(false);
    expect(isRetryableFetchError(E())).toBe(false);
    expect(isRetryableFetchError(A())).toBe(false);
    expect(isRetryableFetchError(Object.assign(new Error("shape"), { __lunaShapeError: true }))).toBe(false);
  });

  it("自引用聚合防环（守护 C1）：不爆栈且按叶子判定", () => {
    const self: any = Object.assign(new Error("HTTP 503"), {});
    self.__lunaLegErrors = [self, T()];
    expect(() => isRetryableFetchError(self)).not.toThrow();
    expect(isRetryableFetchError(self)).toBe(true);
  });
});

describe("§5.2/5.3 fetchDouban 双腿聚合与 Retry-After 穿透", () => {
  const EP = "https://movie.douban.com/j/search_subjects";
  const PROXY = "https://proxy.example.com/token/x";

  it("直连空 subjects + 代理超时：抛聚合错误且可重试（空不吞瞬时性）", async () => {
    useFake();
    setProxyBases(PROXY, "");
    (globalThis as any).fetch = jest.fn(async (url: string, init?: any) => {
      const raw = String(url);
      if (raw.includes("/proxy?url=")) {
        // 代理腿挂死至超时 abort
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener?.("abort", () =>
            reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
        });
      }
      return res({ subjects: [] });
    });
    let err: any = null;
    let done = false;
    const p = fetchDouban(EP, "movie", "热门").then(
      () => { done = true; },
      (e) => { err = e; done = true; },
    );
    await flush();
    await advance(9000);
    await p;
    expect(done).toBe(true);
    expect(err).toBeTruthy();
    expect(isRetryableFetchError(err)).toBe(true);
  });

  it("直连 403 + 代理超时：聚合可重试（现行 every 不重试，改）", async () => {
    useFake();
    setProxyBases(PROXY, "");
    (globalThis as any).fetch = jest.fn(async (url: string, init?: any) => {
      const raw = String(url);
      if (raw.includes("/proxy?url=")) {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener?.("abort", () =>
            reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
        });
      }
      return res({}, 403);
    });
    let err: any = null;
    const p = fetchDouban(EP, "movie", "热门").catch((e) => { err = e; });
    await flush();
    await advance(9000);
    await p;
    expect(err).toBeTruthy();
    expect(isRetryableFetchError(err)).toBe(true);
  });

  it("双空 subjects：resolve 空数组不抛（守护，0 条落失败行）", async () => {
    setProxyBases(PROXY, "");
    (globalThis as any).fetch = jest.fn(async () => res({ subjects: [] }));
    await expect(fetchDouban(EP, "movie", "热门")).resolves.toEqual([]);
  });

  it("429 Retry-After 穿透聚合：__lunaRetryAfterMs=2000（秒格式）", async () => {
    (globalThis as any).fetch = jest.fn(async () => res({}, 429, { "retry-after": "2" }));
    let err: any = null;
    await fetchDouban(EP, "movie", "热门").catch((e) => { err = e; });
    expect(err).toBeTruthy();
    expect(isRetryableFetchError(err)).toBe(true);
    expect(err.__lunaRetryAfterMs).toBe(2000);
  });

  it("429 Retry-After HTTP-date 格式解析为毫秒", async () => {
    const date = new Date(Date.now() + 2000).toUTCString();
    (globalThis as any).fetch = jest.fn(async () => res({}, 429, { "retry-after": date }));
    let err: any = null;
    await fetchDouban(EP, "movie", "热门").catch((e) => { err = e; });
    expect(err?.__lunaRetryAfterMs).toBeGreaterThanOrEqual(1000);
    expect(err?.__lunaRetryAfterMs).toBeLessThanOrEqual(2500);
  });

  it("fetchDouban 可选 timeoutMs 参数：传入小预算按小预算超时", async () => {
    useFake();
    (globalThis as any).fetch = jest.fn(async (_url: string, init?: any) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener?.("abort", () =>
          reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      }));
    let err: any = null;
    let done = false;
    const p = (fetchDouban as any)(EP, "movie", "热门", undefined, undefined, 1000)
      .catch((e: any) => { err = e; })
      .finally(() => { done = true; });
    await flush();
    await advance(700);
    expect(done).toBe(false);
    await advance(700); // 累计 1400 > 1000+300 差距
    expect(done).toBe(true);
    expect(err?.__lunaTimeoutMs).toBe(1000);
    await advance(8000); // 清理在途请求（修前按 8s 超时落定）
    void p;
  });
});

// ================= B10/UI10b 几何纯函数 =================
describe("B10 playerGeometry / UI10b bottomBarMetrics 纯函数", () => {
  const insets0 = { top: 0, left: 0, right: 0, bottom: 0 };
  const geo = (input: any) => layoutMod.playerGeometry(input);

  it("playerGeometry 已导出（landscapeLayout 单一事实源）", () => {
    expect(typeof layoutMod.playerGeometry).toBe("function");
    expect(typeof layoutMod.bottomBarMetrics).toBe("function");
  });

  it.each([
    [320, 12], [360, 26], [390, 40], [430, 40],
  ])("竖屏中心钮 gap：宽 %s -> %s（公式钳制，390 基线不变）", (w, gap) => {
    expect(geo({ w, h: 844, landscape: false, insets: insets0, fontScale: 1, isLive: false, bottomBarHeight: 86, zoneH: Math.round(w * 9 / 16), topbarH: 50 }).centerGap).toBe(gap);
  });

  it("横屏中心钮 gap 钳制 [24,72]", () => {
    const small = geo({ w: 640, h: 360, landscape: true, insets: insets0, fontScale: 1, isLive: false, bottomBarHeight: 86, zoneH: 360, topbarH: 46 });
    const big = geo({ w: 844, h: 390, landscape: true, insets: insets0, fontScale: 1, isLive: false, bottomBarHeight: 86, zoneH: 390, topbarH: 46 });
    expect(small.centerGap).toBeGreaterThanOrEqual(24);
    expect(small.centerGap).toBeLessThanOrEqual(72);
    expect(big.centerGap).toBe(72);
  });

  it("320 竖屏锁钮不压 +10：锁钮左缘 >= 中心行右缘+6 或移位右上", () => {
    const g = geo({ w: 320, h: 700, landscape: false, insets: insets0, fontScale: 1, isLive: false, bottomBarHeight: 86, zoneH: 180, topbarH: 50 });
    const rowRight = 320 / 2 + (188 + g.centerGap * 2) / 2;
    const lockLeft = 320 - 8 - 40;
    const ok = lockLeft >= rowRight + 6 || g.lockPlacement?.top !== "36%";
    expect(ok).toBe(true);
    expect(g.lockPlacement?.size ?? 40).toBe(40);
  });

  // Lu 定版（2026-12-26）删慢态 chip + 字幕 overlay 取代旧 chip
  // 几何基线（非删弱）：等价守护改为无 chip 字段、字幕锚位公式
  // 控件显 barH+6（A1）/ 隐横 12+insets.bottom、左右 16+insets，
  // 且锚位不随区高/直播/慢态降级消失。
  it("横屏无 chip，字幕锚实测底栏：bottom=bottomBarHeight+6（A1），左右扣 inset", () => {
    const g = geo({ w: 844, h: 390, landscape: true, insets: { top: 0, left: 44, right: 34, bottom: 21 }, isLive: false, bottomBarHeight: 94, topbarH: 46, controlsVisible: true });
    expect(g.chip).toBeUndefined();
    expect(g.subtitleBottom).toBe(100);
    expect(g.subtitleLeft).toBe(16 + 44);
    expect(g.subtitleRight).toBe(16 + 34);
  });

  it("横屏矮屏无 chip 三态降级：字幕锚位不随区高消失/移位（不压底栏）", () => {
    for (const h of [320, 200, 180]) {
      const g = geo({ w: 640, h, landscape: true, insets: insets0, isLive: false, bottomBarHeight: 86, topbarH: 46, controlsVisible: true });
      expect(g.chip).toBeUndefined();
      expect(g.subtitleBottom).toBe(92); // 实测86+6，恒在底栏顶上方
      expect(g.subtitleLeft).toBe(16);
      expect(g.subtitleRight).toBe(16);
    }
    // 直播同公式不降级隐藏
    const live = geo({ w: 640, h: 320, landscape: true, insets: insets0, isLive: true, bottomBarHeight: 71, topbarH: 46, controlsVisible: true });
    expect(live.chip).toBeUndefined();
    expect(live.subtitleBottom).toBe(77);
  });

  it("控制隐藏横屏字幕锚 12+insets.bottom（原型值取代40、不悬空、无 chip）", () => {
    const g = geo({ w: 844, h: 390, landscape: true, insets: { top: 0, left: 0, right: 0, bottom: 21 }, isLive: false, bottomBarHeight: 0, topbarH: 46, controlsVisible: false });
    expect(g.chip).toBeUndefined();
    expect(g.subtitleBottom).toBe(33); // 12+insets.bottom21
  });

  it("字幕 bottom 独立公式：慢态不挪字幕（slowVisible 开/关全等）", () => {
    const base = { w: 1024, h: 600, landscape: true, insets: insets0, isLive: false, bottomBarHeight: 86, topbarH: 46, controlsVisible: true };
    const g = geo({ ...base, slowVisible: true });
    const gOff = geo({ ...base, slowVisible: false });
    expect(g.chip).toBeUndefined();
    expect(g.subtitleBottom).toBe(92);
    expect(g.subtitleBottom).toBe(gOff.subtitleBottom);
    expect(g.subtitleLeft).toBe(gOff.subtitleLeft);
    expect(g.subtitleRight).toBe(gOff.subtitleRight);
    // 矮区同锚：不被慢态顶进中心带
    const g2 = geo({ w: 844, h: 390, landscape: true, insets: insets0, isLive: false, bottomBarHeight: 86, topbarH: 46, controlsVisible: true, slowVisible: true });
    expect(g2.subtitleBottom).toBe(92);
  });

  it.each([
    [false, false], [false, true], [true, false], [true, true],
  ])("bottomBarMetrics 四组合 landscape=%s live=%s：A1 三值精确（progress20/0、controls36视觉、bottomPad竖4横25）", (landscape, isLive) => {
    const m = layoutMod.bottomBarMetrics({ landscape, isLive, insets: { top: 0, left: 0, right: 0, bottom: 21 } });
    expect(m.progressH).toBe(isLive ? 0 : 20);
    // controlsH=36 为视觉高，触摸44 由 hitSlop 上下各4 补足
    // （逐钮断言见 bottom-slim 套件），不再断言布局高>=44
    expect(m.controlsH).toBe(36);
    expect(m.bottomPad).toBe(landscape ? 25 : 4);
    expect(m.totalH).toBe(m.progressH + m.controlsH + m.bottomPad);
    expect(m.totalH).toBe((isLive ? 40 : 60) + (landscape ? 21 : 0));
  });

  it("bottomBarMetrics inset 变体：横屏 ib 只进底衬、竖屏 ib 不入栏高（A1）", () => {
    const a = layoutMod.bottomBarMetrics({ landscape: true, isLive: false, insets: insets0 });
    const b = layoutMod.bottomBarMetrics({ landscape: true, isLive: false, insets: { ...insets0, bottom: 21 } });
    expect(b.progressH).toBe(a.progressH);
    expect(b.controlsH).toBe(a.controlsH);
    expect(b.totalH - a.totalH).toBe(21);
    const va = layoutMod.bottomBarMetrics({ landscape: false, isLive: false, insets: insets0 });
    const vb = layoutMod.bottomBarMetrics({ landscape: false, isLive: false, insets: { ...insets0, bottom: 34 } });
    expect(vb).toEqual(va);
    expect(vb.totalH).toBe(60);
  });
});
