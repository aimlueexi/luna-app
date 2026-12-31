// QA 基线（2026-12-30，DNS 抖动容错整批，变更单
// CR-20261230-dns-jitter-tolerance，全套道）。只 QA 改用例，开发只改
// 业务代码；本文件不判定修后结果，只定稿验收标准 + 修前红证据。
// Architect 方案完成条件（断言即验收，不得降标）：
// ① 豆瓣点卡：6 源全 DNS 挂死时每源预算 ≥3500ms（不被阶段剩余切碎）、
//    单轮 ≤6s、轮间隔 2s、总 ≤20s 落态且落态后零增发；第 2 轮恢复
//    精确命中直达详情；部分成功空 + 部分 DNS 失败也要整轮重试；
//    全成功空 / 全 404 不重试直接落搜索。
// ② 继续查找：续查集含 settled 可重试失败源，不含成功空 / 不支持搜索 /
//    404 源；只查续查集，旧 rejected 被新结果替换（续查成功后不再
//    进下一轮续查集）；全源可重试失败落 partial（部分源未查完 +
//    继续查找），不落「视频源暂时不可用」死胡同。豆瓣回落 settled
//    同口径。
// ③ 分类：挂死（响应 abort）与忽略 abort（永不回）都在 8s 落态，
//    迟到结果不覆盖已落态；首屏未完成零分页请求；切签后旧分页不
//    追加、不串页码；失败保留已有 / 过期缓存内容，只有 confirmed
//    空才落空态（部分空 + 部分失败落失败态不冒充空态）；父签聚合
//    5 分钟缓存（期内重进零请求、过期重查），meta（成人过滤口径）
//    变化不复用旧缓存、新口径下重新缓存。
// ④ 海报：双路（直连 + 代理）DNS 失败写诊断日志，含 host / route /
//    error，不含 token、不含完整 URL（只记 host）；同 host 60s 去重、
//    60s 后可再记；3s / 8s 延迟重试恢复上屏；404 不无限重试（至多
//    一轮延迟重试后稳定占位）；卸载 / uri 变化清理定时器，旧重试不
//    复活、不回写。
// 手法同 douban-tap-retry-20261229 / search-empty-early-20261229：
// deferred 门控、假时钟推进、无真实 sleep；请求与 abort 均记假时钟
// 时刻，预算 / 间隔 / 封顶断言只认观测时刻不锁内部常量名。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Text, View } from "react-native";
import App, { __setSearchDebounceMsForTest } from "../App";
import { setProxyBases } from "../src/data";
import { PosterImage } from "../src/PosterCard";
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
let vodSeq = 20000;
const vod = (name: string, extra: any = {}) => ({
  vod_id: extra.vod_id ?? ++vodSeq, vod_name: name, vod_pic: "",
  type_name: "电视剧", vod_year: 2024, vod_hits: 10,
  vod_play_url: "第1集$https://a.com/1.m3u8", ...extra,
});
const api = (n: number) => `https://s${n}.example.com/api`;
const src = (n: number, extra: any = {}) => ({ id: `s${n}`, name: `源${n}`, api: api(n), enabled: true, ...extra });
const fastHealth = (ns: number[]) =>
  Object.fromEntries(ns.map((n) => [api(n), { fails: 0, lastMs: n * 100, lastOkAt: Date.now() }]));

type Entry = { u: string; at: number };
let requested: Entry[] = [];
let aborted: Entry[] = [];
let rule: (u: string, init?: any) => any = () => res({ list: [], class: [] });

const mockFetch = jest.fn(async (url: string, init?: any) => {
  const u = unwrapProxyUrl(url);
  requested.push({ u, at: Date.now() });
  const sig = init?.signal;
  if (sig) {
    if (sig.aborted) aborted.push({ u, at: Date.now() });
    else sig.addEventListener?.("abort", () => aborted.push({ u, at: Date.now() }), { once: true });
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
const wdListEntries = () => requested.filter((e) => e.u.includes("wd=") && e.u.includes("ac=list"));
const wdSourceOf = (u: string) => Number(/s(\d+)\.example/.exec(u)?.[1]);
const wdListCountBySource = (n: number) => wdListEntries().filter((e) => wdSourceOf(e.u) === n).length;
const tOf = (u: string) => /[?&]t=(\d+)/.exec(u)?.[1] ?? null;
const pgOf = (u: string) => Number(/[?&]pg=(\d+)/.exec(u)?.[1] ?? 1);
const catEntries = () => requested.filter((e) => e.u.includes("ac=videolist") && tOf(e.u));

const cmsBase = (u: string) => {
  if (u.includes("ids=")) return res({ list: [vod("详情条目")] });
  throw new TypeError("Network request failed");
};
const subjects = (title: string, year = 2024) =>
  res({ subjects: [{ id: "d1", title, cover: "", url: "https://movie.douban.com/subject/1", year }] });

const unknownHost = (host = "s1.example.com") =>
  new TypeError(`fetch failed: java.net.UnknownHostException: Unable to resolve host "${host}": No address associated with hostname`);
const timeoutErr = () => Object.assign(new Error("timeout"), { __lunaTimeoutMs: 6000 });

const hangUntilAbort = (init?: any) =>
  new Promise((_resolve, reject) => {
    const sig = init?.signal;
    const abortErr = () => Object.assign(new Error("aborted"), { name: "AbortError" });
    if (sig?.aborted) { reject(abortErr()); return; }
    sig?.addEventListener?.("abort", () => reject(abortErr()), { once: true });
  });

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
let gates: Array<ReturnType<typeof deferred<any>>> = [];
const newGate = () => { const g = deferred<any>(); gates.push(g); return g; };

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

async function renderHome(title: string) {
  const u = await render(<App />);
  await waitFor(() => u.getByText(title), { timeout: 6000 });
  return u;
}

/** 渲染树收集（RNTL v14 无 UNSAFE_getAllByType）：分类 FlatList data 标题 */
const categoryTitles = (u: any): string[] => {
  const found: any[] = [];
  const walk = (n: any) => {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n.props?.data) && typeof n.props?.onEndReached === "function") found.push(n);
    (n.children || []).forEach(walk);
  };
  walk(u.container);
  for (const l of found) {
    const data = l.props.data || [];
    if (data.length) return data.map((d: any) => String(d.title));
  }
  return [];
};
/** 触发分类列表触底（首屏未完成 / 切签后旧页码不得分页） */
const fireCategoryEndReached = async (u: any) => {
  const lists: any[] = [];
  const walk = (n: any) => {
    if (!n || typeof n !== "object") return;
    if (typeof n.props?.onEndReached === "function" && Array.isArray(n.props?.data)) lists.push(n);
    (n.children || []).forEach(walk);
  };
  walk(u.container);
  await act(async () => { lists.forEach((l) => l.props.onEndReached()); });
  await act(async () => {});
};

beforeEach(() => {
  __setSearchDebounceMsForTest(0);
  requested = [];
  aborted = [];
  gates = [];
  rule = (u) => (u.includes("search_subjects") ? res({ subjects: [] }) : res({ list: [], class: [] }));
  setProxyBases("", "");
  setFeedbackEnabled(false);
  (globalThis as any).fetch = mockFetch;
  mockFetch.mockClear();
});
afterEach(async () => {
  gates.forEach((g) => g.resolve(res({ list: [], class: [] })));
  rule = (u) => (u.includes("search_subjects") ? res({ subjects: [] }) : res({ list: [], class: [] }));
  jest.useRealTimers();
  __setSearchDebounceMsForTest(500);
  setProxyBases("", "");
  await act(async () => { cleanup(); });
  setFeedbackEnabled(false);
  await clearFeedbackLogs();
});

// ================= ① 豆瓣点卡 =================
describe("① 豆瓣点卡 DNS 挂死预算/轮次/总封顶", () => {
  it("D1 6源全挂死：6源同轮启动、每源预算≥3500ms、轮≤6s、间隔2s、总≤20s落搜索且零增发", async () => {
    const title = "六源挂死片";
    const ns = [1, 2, 3, 4, 5, 6];
    await seed(ns.map((n) => src(n)), { "luna-source-health": fastHealth(ns) });
    rule = (u, init) => {
      if (u.includes("search_subjects")) return subjects(title);
      if (u.includes("wd=")) return hangUntilAbort(init);
      return cmsBase(u);
    };
    const u = await renderHome(title);
    useFake();
    const t0 = Date.now();
    await act(async () => { fireEvent.press(u.getByLabelText(title)); });
    await act(async () => {});
    // 6 源同轮启动（并发 6，不排队切碎预算）
    expect(new Set(wdListEntries().map((e) => wdSourceOf(e.u)))).toEqual(new Set(ns));
    expect(u.queryByTestId("douban-open-loading")).toBeTruthy();
    expect(u.queryByDisplayValue(title)).toBeNull();
    // 步进至落态（上限 20s + 步长余量），落态前只转圈不落搜索
    let landedAt = -1;
    for (let elapsed = 0; elapsed <= 20100; elapsed += 100) {
      if (u.queryByDisplayValue(title)) { landedAt = Date.now(); break; }
      await advance(100);
    }
    expect(landedAt).toBeGreaterThan(0);
    expect(landedAt - t0).toBeLessThanOrEqual(20000);
    expect(u.queryByTestId("douban-open-loading")).toBeNull();
    // 轮次分组：ac=list 启动时刻聚类（间隔 ≥1500ms 为新轮）
    const starts = wdListEntries().filter((e) => e.at >= t0).sort((a, b) => a.at - b.at);
    const rounds: Entry[][] = [];
    for (const e of starts) {
      const cur = rounds[rounds.length - 1];
      if (!cur || e.at - cur[cur.length - 1].at >= 1500) rounds.push([e]);
      else cur.push(e);
    }
    expect(rounds.length).toBeGreaterThanOrEqual(2); // 挂死须整轮重试，不是一轮落态
    const wdAborts = aborted.filter((e) => e.u.includes("wd=") && e.at >= t0);
    rounds.forEach((round, i) => {
      const roundStart = Math.min(...round.map((e) => e.at));
      const nextStart = i + 1 < rounds.length ? Math.min(...rounds[i + 1].map((e) => e.at)) : landedAt;
      // 本轮每源最后一腿 abort（预算耗尽）时刻
      const lastAbortBySource = ns.map((n) => {
        const mine = wdAborts.filter((e) => wdSourceOf(e.u) === n && e.at >= roundStart && e.at <= nextStart);
        return mine.length ? Math.max(...mine.map((e) => e.at)) : -1;
      });
      // 每源预算 ≥3500ms：最后一腿不得在 3500ms 前被切碎 abort
      // （末轮若被总预算截断落态，至少首轮须满足地板预算）
      if (i === 0) lastAbortBySource.forEach((at) => expect(at - roundStart).toBeGreaterThanOrEqual(3500));
      // 单轮 ≤6s：本轮全部落定（最后一腿 abort / 落态）不超 6s
      const roundEnd = Math.max(...lastAbortBySource, roundStart);
      expect(roundEnd - roundStart).toBeLessThanOrEqual(6000);
      // 轮间隔 2s：下一轮启动 = 本轮落定 + 2000ms（步进容差）
      if (i + 1 < rounds.length) {
        const gap = nextStart - roundEnd;
        expect(gap).toBeGreaterThanOrEqual(1900);
        expect(gap).toBeLessThanOrEqual(2200);
      }
    });
    const landedCount = requested.filter((e) => e.u.includes("wd=")).length;
    await advance(10000);
    expect(requested.filter((e) => e.u.includes("wd="))).toHaveLength(landedCount); // 落态零增发
  });

  it("D2 第1轮6源全DNS失败只转圈，间隔2s第2轮恢复精确命中直达详情", async () => {
    const title = "二轮恢复片";
    const ns = [1, 2, 3, 4, 5, 6];
    await seed(ns.map((n) => src(n)), { "luna-source-health": fastHealth(ns) });
    const attempts: Record<number, number> = {};
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(title);
      if (u.includes("wd=") && u.includes("ac=list")) {
        const n = wdSourceOf(u);
        attempts[n] = (attempts[n] || 0) + 1;
        if (attempts[n] === 1) throw unknownHost(`s${n}.example.com`);
        if (n === 1) return res({ list: [vod(title)] });
        throw unknownHost(`s${n}.example.com`);
      }
      if (u.includes("wd=")) return res({ list: [] });
      return cmsBase(u);
    };
    const u = await renderHome(title);
    useFake();
    await act(async () => { fireEvent.press(u.getByLabelText(title)); });
    await act(async () => {});
    expect(wdListEntries()).toHaveLength(6); // 第1轮 6 源全查
    expect(u.queryByTestId("douban-open-loading")).toBeTruthy();
    expect(u.queryByDisplayValue(title)).toBeNull(); // 不落搜索
    await advance(1999);
    expect(wdListEntries()).toHaveLength(6); // 间隔未满不重跑
    await advance(1);
    await act(async () => {});
    expect(u.queryByText("立即播放")).toBeTruthy(); // 第2轮命中直达详情
    expect(u.queryByDisplayValue(title)).toBeNull();
  });

  it("D3 部分成功空+部分DNS失败整轮重试，第2轮命中直达详情（不落搜索）", async () => {
    const title = "部分成功重试片";
    const ns = [1, 2, 3, 4, 5, 6];
    await seed(ns.map((n) => src(n)), { "luna-source-health": fastHealth(ns) });
    const attempts: Record<number, number> = {};
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(title);
      if (u.includes("wd=") && u.includes("ac=list")) {
        const n = wdSourceOf(u);
        attempts[n] = (attempts[n] || 0) + 1;
        if (n <= 3) return res({ list: [] }); // 成功空
        if (attempts[n] === 1) throw unknownHost(`s${n}.example.com`); // DNS 失败
        if (n === 4) return res({ list: [vod(title)] });
        throw unknownHost(`s${n}.example.com`);
      }
      if (u.includes("wd=")) return res({ list: [] }); // 成功空回落 videolist
      return cmsBase(u);
    };
    const u = await renderHome(title);
    useFake();
    await act(async () => { fireEvent.press(u.getByLabelText(title)); });
    await act(async () => {});
    // 有成功空也不能下「没有」结论：DNS 源未查成，须整轮重试，
    // 等待期只转圈不落搜索
    expect(u.queryByTestId("douban-open-loading")).toBeTruthy();
    expect(u.queryByDisplayValue(title)).toBeNull();
    const round1List = wdListEntries().length;
    await advance(1999);
    expect(wdListEntries()).toHaveLength(round1List);
    await advance(1);
    await act(async () => {});
    expect(u.queryByText("立即播放")).toBeTruthy();
    expect(u.queryByDisplayValue(title)).toBeNull();
  });

  it("D4 全成功空不重试直接落搜索，推进10s零增发", async () => {
    const title = "全成功空片";
    await seed([src(1), src(2), src(3)], { "luna-source-health": fastHealth([1, 2, 3]) });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(title);
      if (u.includes("wd=")) return res({ list: [] });
      return cmsBase(u);
    };
    const u = await renderHome(title);
    useFake();
    await act(async () => { fireEvent.press(u.getByLabelText(title)); });
    await act(async () => {});
    expect(u.queryByDisplayValue(title)).toBeTruthy(); // confirmed 空直接落搜索
    const landedCount = wdListEntries().length;
    await advance(10000);
    expect(wdListEntries()).toHaveLength(landedCount);
  });

  it("D5 全404不重试直接落搜索，推进10s零增发", async () => {
    const title = "全四零四片";
    await seed([src(1), src(2), src(3)], { "luna-source-health": fastHealth([1, 2, 3]) });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(title);
      if (u.includes("wd=")) return res({}, 404);
      return cmsBase(u);
    };
    const u = await renderHome(title);
    useFake();
    await act(async () => { fireEvent.press(u.getByLabelText(title)); });
    await act(async () => {});
    expect(u.queryByDisplayValue(title)).toBeTruthy();
    expect(wdListEntries()).toHaveLength(3);
    await advance(10000);
    expect(wdListEntries()).toHaveLength(3);
  });
});

// ================= ② 继续查找 =================
describe("② 继续查找续查集（settled 可重试失败）", () => {
  async function startSearch(keyword: string, sources: any[]) {
    await seed(sources, { "luna-source-health": fastHealth(sources.map((s) => Number(s.id.slice(1)))) });
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("搜索"));
    const input = u.getByLabelText("搜索片名、演员或热播剧...");
    useFake();
    await act(async () => { fireEvent.changeText(input, keyword); });
    await flush();
    return u;
  }

  it("S1 续查集含DNS/超时settled失败，不含成功空/不支持/404；只查续查集且旧rejected被替换", async () => {
    const keyword = "续查片";
    const attempts: Record<number, number> = {};
    rule = (u) => {
      if (u.includes("search_subjects")) return res({ subjects: [] });
      if (u.includes("wd=") && u.includes("ac=list")) {
        const n = wdSourceOf(u);
        attempts[n] = (attempts[n] || 0) + 1;
        if (n === 1) return res({ list: [] }); // 成功空
        if (n === 2) return res({ list: [], msg: "不支持搜索" }); // 不支持
        if (n === 3) return res({}, 404); // 确定性失败
        if (n === 4) {
          if (attempts[n] <= 2) throw unknownHost("s4.example.com"); // DNS settled 失败（首查+首续查）
          return res({ list: [vod(keyword)] }); // 二续查命中（旧 rejected 被替换）
        }
        if (n === 5) {
          if (attempts[n] <= 2) throw timeoutErr(); // 超时 settled 失败（首查+首续查）
          return res({ list: [] }); // 二续查成功空
        }
        return res({ list: [] }); // s6 成功空（首轮 total=0 才保留继续查找钮）
      }
      if (u.includes("wd=")) return res({ list: [] });
      return res({ list: [], class: [] });
    };
    const u = await startSearch(keyword, [src(1), src(2), src(3), src(4), src(5), src(6)]);
    // 有 settled 可重试失败（s4/s5）未查成：落 partial 可继续查找，
    // 不下完整结论（零文案只留钮）
    expect(u.queryByText(/部分源未查完/)).toBeNull();
    u.getByText("继续查找");
    expect(attempts).toEqual({ 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1 });
    // 第一次继续查找：只查 s4/s5（仍失败，total 仍 0 钮保留）
    await act(async () => { fireEvent.press(u.getByText("继续查找")); });
    await flush();
    expect(attempts[4]).toBe(2);
    expect(attempts[5]).toBe(2);
    expect(attempts[1]).toBe(1); // 成功空不重查
    expect(attempts[2]).toBe(1); // 不支持不重查
    expect(attempts[3]).toBe(1); // 404 不重查
    expect(attempts[6]).toBe(1); // 成功空不重查
    expect(u.queryByText(/部分源未查完/)).toBeNull();
    u.getByText("继续查找");
    // 第二次继续查找：s4 命中替换旧 rejected、s5 成功空，续查集清空
    await act(async () => { fireEvent.press(u.getByText("继续查找")); });
    await flush();
    expect(attempts[5]).toBe(3);
    expect(attempts[4]).toBe(3);
    expect(attempts[1]).toBe(1);
    expect(attempts[2]).toBe(1);
    expect(attempts[3]).toBe(1);
    expect(attempts[6]).toBe(1);
    // 续查集清空：partial 消失，结果保留
    expect(u.queryByText(/部分源未查完/)).toBeNull();
    expect(u.queryByText("继续查找")).toBeNull();
    expect(u.queryByText(/加载中/)).toBeNull();
  });

  it("S2 全源可重试失败（DNS/503/超时）落partial+继续查找，续查成功空落空态", async () => {
    const keyword = "全可重试失败片";
    let recovered = false;
    rule = (u) => {
      if (u.includes("search_subjects")) return res({ subjects: [] });
      if (u.includes("wd=") && u.includes("ac=list")) {
        if (recovered) return res({ list: [] });
        const n = wdSourceOf(u);
        if (n === 1) throw unknownHost("s1.example.com");
        if (n === 2) return res({}, 503);
        throw timeoutErr();
      }
      if (u.includes("wd=")) return res({ list: [] });
      return res({ list: [], class: [] });
    };
    const u = await startSearch(keyword, [src(1), src(2), src(3)]);
    // 全是瞬时失败：落 partial 给继续查找，不落不可用死胡同、
    // 不冒充「没有找到」
    expect(u.queryByText(/部分源未查完/)).toBeNull(); // 零文案只留继续查找钮
    u.getByText("继续查找");
    expect(u.queryByText("视频源暂时不可用")).toBeNull();
    expect(u.queryByText("没有找到匹配结果")).toBeNull();
    recovered = true;
    await act(async () => { fireEvent.press(u.getByText("继续查找")); });
    await flush();
    expect(u.queryByText(/部分源未查完/)).toBeNull();
    expect(u.queryByText("继续查找")).toBeNull();
    u.getByText("没有找到匹配结果"); // 续查 confirmed 空才落空态
  });

  it("S3 豆瓣回落settled可重试失败进续查集：落搜索partial，继续查找只查失败源", async () => {
    const title = "回落续查片";
    await seed([src(1), src(2)], { "luna-source-health": fastHealth([1, 2]) });
    let recovered = false;
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(title);
      if (u.includes("wd=") && u.includes("ac=list")) {
        const n = wdSourceOf(u);
        if (n === 1) return res({ list: [] }); // 成功空
        if (!recovered) throw unknownHost("s2.example.com"); // DNS settled 失败
        return res({ list: [vod(title)] });
      }
      if (u.includes("wd=")) return res({ list: [] });
      return cmsBase(u);
    };
    const u = await renderHome(title);
    useFake();
    const t0 = Date.now();
    await act(async () => { fireEvent.press(u.getByLabelText(title)); });
    await act(async () => {});
    let landedAt = -1;
    for (let elapsed = 0; elapsed <= 20100; elapsed += 250) {
      if (u.queryByDisplayValue(title)) { landedAt = Date.now(); break; }
      await advance(250);
    }
    expect(landedAt).toBeGreaterThan(0);
    expect(landedAt - t0).toBeLessThanOrEqual(20000);
    // s2 settled DNS 失败未查成：落 partial + 继续查找
    expect(u.queryByText(/部分源未查完/)).toBeNull(); // 零文案只留继续查找钮
    u.getByText("继续查找");
    const s1Before = wdListCountBySource(1);
    const s2Before = wdListCountBySource(2);
    recovered = true;
    await act(async () => { fireEvent.press(u.getByText("继续查找")); });
    await flush();
    expect(wdListCountBySource(2)).toBe(s2Before + 1); // 只查失败源
    expect(wdListCountBySource(1)).toBe(s1Before); // 成功空不重查
    expect(u.queryByText(/部分源未查完/)).toBeNull();
    expect(u.queryByText("继续查找")).toBeNull();
  });
});

// ================= ③ 分类 =================
const leafClasses = [
  { type_id: 1, type_name: "电影" },
  { type_id: 2, type_name: "电视剧" },
];
const parentClasses = [
  { type_id: 20, type_name: "电影", type_pid: 0 },
  { type_id: 21, type_name: "动作片", type_pid: 20 },
  { type_id: 22, type_name: "喜剧片", type_pid: 20 },
];
/** 分类规则：classes 表 + t/pg 处理器；全部页与首页片固定 */
function categoryRule(classes: any[], onCat: (u: string, init?: any) => any, allPage?: (u: string) => any) {
  return (u: string, init?: any) => {
    if (u.includes("search_subjects")) return res({ subjects: [] });
    if (u.includes("ac=videolist") && tOf(u)) return onCat(u, init);
    if (u.includes("ac=list") && !u.includes("wd=")) return res({ list: [vod("首页片")], class: classes });
    if (u.includes("ac=videolist")) return allPage ? allPage(u) : res({ list: [vod("全部片")], pagecount: 1 });
    return res({ list: [], class: [] });
  };
}
async function openCategory(chip: string) {
  const u = await render(<App />);
  await waitFor(() => u.getByLabelText("分类"), { timeout: 6000 });
  await fireEvent.press(u.getByLabelText("分类"));
  await waitFor(() => u.getByLabelText(chip), { timeout: 6000 });
  return u;
}

describe("③ 分类 8s 落态/分页守卫/缓存保留", () => {
  it("C1 分类挂死（响应abort）8s落失败态：7999ms仍加载、8000ms失败重试", async () => {
    await seed([src(1, { isDefault: true })], { "luna-source-health": fastHealth([1]) });
    rule = categoryRule(leafClasses, (_u, init) => hangUntilAbort(init));
    const u = await openCategory("电影");
    await waitFor(() => u.getByText("全部片"), { timeout: 6000 });
    useFake();
    await act(async () => { fireEvent.press(u.getByLabelText("电影")); });
    await act(async () => {});
    await advance(7999);
    expect(u.queryByText("加载失败，点击重试")).toBeNull();
    await advance(1);
    await flush();
    u.getByText("加载失败，点击重试");
    expect(aborted.some((e) => tOf(e.u) === "1")).toBe(true);
  });

  it("C2 分类忽略abort永不回：8s独立落失败态，迟到结果不覆盖", async () => {
    await seed([src(1, { isDefault: true })], { "luna-source-health": fastHealth([1]) });
    const gate = newGate();
    rule = categoryRule(leafClasses, () => gate.promise); // 忽略 abort，永不回直到放行
    const u = await openCategory("电影");
    await waitFor(() => u.getByText("全部片"), { timeout: 6000 });
    useFake();
    await act(async () => { fireEvent.press(u.getByLabelText("电影")); });
    await act(async () => {});
    await advance(7999);
    expect(u.queryByText("加载失败，点击重试")).toBeNull();
    await advance(1);
    await flush();
    // 独立落态定时器到点落失败，不依赖 fetch 响应 abort
    u.getByText("加载失败，点击重试");
    // 迟到结果丢弃，不覆盖已落失败态
    await act(async () => { gate.resolve(res({ list: [vod("迟到片")], pagecount: 1 })); });
    await flush();
    expect(u.queryByText("迟到片")).toBeNull();
    u.getByText("加载失败，点击重试");
  });

  it("C3 首屏未完成零分页：缓存上屏刷新中触底不发pg2，完成后分页正常", async () => {
    await seed([src(1, { isDefault: true })], {
      "luna-source-health": fastHealth([1]),
      "luna-category-cache": {
        [`${api(1)}|t:1`]: {
          list: [vod("缓存电影片")], pagecount: 3, savedAt: Date.now(),
          meta: { adultFilter: true, hideAdultSource: false, proxy: "" },
        },
      },
    });
    const gate = newGate();
    rule = categoryRule(leafClasses, (u) =>
      pgOf(u) === 2 ? res({ list: [vod("电影第二页")], pagecount: 2 }) : gate.promise);
    const u = await openCategory("电影");
    await fireEvent.press(u.getByLabelText("电影"));
    await waitFor(() => u.getByText("缓存电影片"), { timeout: 6000 });
    // 首屏刷新未完成：触底多次零分页请求、无加载更多按钮
    await fireCategoryEndReached(u);
    await fireCategoryEndReached(u);
    expect(catEntries().filter((e) => pgOf(e.u) >= 2)).toHaveLength(0);
    expect(u.queryByText("加载更多")).toBeNull();
    // 首屏完成后分页恢复：第 2 页正常追加
    await act(async () => { gate.resolve(res({ list: [vod("电影一页")], pagecount: 2 })); });
    await waitFor(() => u.getByText("电影一页"), { timeout: 6000 });
    await fireEvent.press(u.getByText("加载更多"));
    await waitFor(() => u.getByText("电影第二页"), { timeout: 6000 });
    expect(catEntries().filter((e) => tOf(e.u) === "1" && pgOf(e.u) === 2)).toHaveLength(1);
  });

  it("C4 切签旧分页不追加不串页码：旧pg2迟到丢弃，新签分页从pg2起", async () => {
    await seed([src(1, { isDefault: true })], { "luna-source-health": fastHealth([1]) });
    const gate = newGate();
    rule = categoryRule(
      leafClasses,
      (u) => (pgOf(u) === 2 ? res({ list: [vod("电影第二页")], pagecount: 2 }) : res({ list: [vod("电影一页")], pagecount: 2 })),
      (u) => {
        if (pgOf(u) === 2) return gate.promise; // 全部第2页挂起
        return res({ list: [vod("全部一页")], pagecount: 3 });
      },
    );
    const u = await openCategory("电影");
    await waitFor(() => u.getByText("全部一页"), { timeout: 6000 });
    await fireEvent.press(u.getByText("加载更多")); // 全部 pg2 在途
    await fireEvent.press(u.getByLabelText("电影")); // 切签
    await waitFor(() => u.getByText("电影一页"), { timeout: 6000 });
    await fireCategoryEndReached(u); // 旧分页在途时触底不串发
    expect(requested.filter((e) => pgOf(e.u) >= 3)).toHaveLength(0);
    // 旧 pg2 迟到：不追加到新签、不改新签页码
    await act(async () => { gate.resolve(res({ list: [vod("旧分页片")], pagecount: 3 })); });
    await act(async () => {});
    expect(u.queryByText("旧分页片")).toBeNull();
    u.getByText("电影一页");
    await waitFor(() => u.getByText("加载更多"), { timeout: 6000 });
    await fireEvent.press(u.getByText("加载更多"));
    await waitFor(() => u.getByText("电影第二页"), { timeout: 6000 });
    expect(catEntries().filter((e) => tOf(e.u) === "1" && pgOf(e.u) === 2)).toHaveLength(1);
    expect(requested.filter((e) => pgOf(e.u) >= 3)).toHaveLength(0); // 旧页码不串
  });

  it("C5 失败保留过期缓存：31分钟前缓存+DNS失败保留内容，不落失败/空态", async () => {
    await seed([src(1, { isDefault: true })], {
      "luna-source-health": fastHealth([1]),
      "luna-category-cache": {
        [`${api(1)}|t:1`]: {
          list: [vod("过期缓存片")], pagecount: 1, savedAt: Date.now() - 31 * 60 * 1000,
          meta: { adultFilter: true, hideAdultSource: false, proxy: "" },
        },
      },
    });
    rule = categoryRule(leafClasses, () => { throw unknownHost("s1.example.com"); });
    const u = await openCategory("电影");
    await fireEvent.press(u.getByLabelText("电影"));
    await waitFor(() => expect(catEntries().length).toBeGreaterThanOrEqual(1), { timeout: 6000 });
    await act(async () => {});
    await act(async () => {});
    // DNS 抖动失败保留过期缓存内容，不整页失败、不假空态
    u.getByText("过期缓存片");
    expect(u.queryByText("加载失败，点击重试")).toBeNull();
    expect(u.queryByText("该分类下暂无内容")).toBeNull();
  });

  it("C6 confirmed空才落空态：过期缓存+全源确切空清缓存显空态", async () => {
    await seed([src(1, { isDefault: true })], {
      "luna-source-health": fastHealth([1]),
      "luna-category-cache": {
        [`${api(1)}|t:1`]: {
          list: [vod("过期缓存片")], pagecount: 1, savedAt: Date.now() - 31 * 60 * 1000,
          meta: { adultFilter: true, hideAdultSource: false, proxy: "" },
        },
      },
    });
    rule = categoryRule(leafClasses, () => res({ list: [], pagecount: 1 }));
    const u = await openCategory("电影");
    await fireEvent.press(u.getByLabelText("电影"));
    await waitFor(() => u.getByText("该分类下暂无内容"), { timeout: 6000 });
    expect(u.queryByText("过期缓存片")).toBeNull(); // confirmed 空不保留旧内容冒充
  });

  it("C7 部分confirmed空+部分DNS失败落失败态，不冒充空态", async () => {
    await seed([src(1, { isDefault: true }), src(2)], { "luna-source-health": fastHealth([1, 2]) });
    rule = categoryRule(leafClasses, (u) => {
      if (u.startsWith(api(2))) throw unknownHost("s2.example.com");
      return res({ list: [], pagecount: 1 }); // s1 confirmed 空
    });
    const u = await openCategory("电影");
    await fireEvent.press(u.getByLabelText("电影"));
    await waitFor(() => u.getByText("加载失败，点击重试"), { timeout: 6000 });
    expect(u.queryByText("该分类下暂无内容")).toBeNull();
  });

  const aggregateRule = () =>
    categoryRule(parentClasses, (u) => {
      const t = tOf(u);
      if (t === "20") return res({ list: [vod("父签直挂片")], pagecount: 1 });
      if (t === "21") return res({ list: Array.from({ length: 12 }, (_, i) => vod(`动作聚合片${i}`)), pagecount: 1 });
      return res({ list: Array.from({ length: 12 }, (_, i) => vod(`喜剧聚合片${i}`)), pagecount: 1 });
    });

  it("C8 父签聚合5分钟缓存：期内重进零请求，过期重查", async () => {
    await seed([src(1, { isDefault: true })], { "luna-source-health": fastHealth([1]) });
    rule = aggregateRule();
    const u = await openCategory("电影");
    await fireEvent.press(u.getByLabelText("电影"));
    await waitFor(() => expect(categoryTitles(u).length).toBeGreaterThanOrEqual(20), { timeout: 6000 });
    const firstCount = catEntries().length;
    expect(firstCount).toBeGreaterThanOrEqual(2); // 聚合确实扇出子签
    // 切走再回来（5 分钟内）：聚合缓存命中，零新增分类请求
    await fireEvent.press(u.getByLabelText("全部"));
    await waitFor(() => u.getByText("全部片"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("电影"));
    await act(async () => {});
    expect(categoryTitles(u).length).toBeGreaterThanOrEqual(20);
    expect(catEntries()).toHaveLength(firstCount);
    // 超过 5 分钟：缓存过期，重进重新聚合请求
    useFake();
    await advance(5 * 60 * 1000 + 1000);
    await act(async () => { fireEvent.press(u.getByLabelText("全部")); });
    await flush();
    await act(async () => { fireEvent.press(u.getByLabelText("电影")); });
    await flush();
    expect(catEntries().length).toBeGreaterThan(firstCount);
    expect(categoryTitles(u).length).toBeGreaterThanOrEqual(20);
  });

  it("C9 父签聚合缓存meta变化不复用：关成人过滤后重查，新口径下再缓存", async () => {
    await seed([src(1, { isDefault: true })], { "luna-source-health": fastHealth([1]) });
    rule = aggregateRule();
    const u = await openCategory("电影");
    await fireEvent.press(u.getByLabelText("电影"));
    await waitFor(() => expect(categoryTitles(u).length).toBeGreaterThanOrEqual(20), { timeout: 6000 });
    const firstCount = catEntries().length;
    // 改 meta：我的 → 推荐与过滤 → 关「过滤成人内容」
    await fireEvent.press(u.getByLabelText("我的"));
    await fireEvent.press(u.getByText("推荐与过滤"));
    await fireEvent.press(u.getAllByLabelText("过滤成人内容")[0]);
    await act(async () => {});
    // 回分类（选中签仍为父签）：meta 已变不得复用旧聚合缓存，须重查
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => expect(categoryTitles(u).length).toBeGreaterThanOrEqual(20), { timeout: 6000 });
    expect(catEntries().length).toBeGreaterThan(firstCount);
    const secondCount = catEntries().length;
    // 新口径下已重新缓存：切走再回来零新增请求
    await fireEvent.press(u.getByLabelText("全部"));
    await waitFor(() => u.getByText("全部片"), { timeout: 6000 });
    await fireEvent.press(u.getAllByLabelText("电影")[0]); // chip 在列表头，首个即分类签
    await act(async () => {});
    expect(categoryTitles(u).length).toBeGreaterThanOrEqual(20);
    expect(catEntries()).toHaveLength(secondCount);
  });
});

// ================= ④ 海报 =================
type PosterNode = { uri: string; onError: (e: any) => void; onLoad?: (e: any) => void };
const posterNodes = (u: any): PosterNode[] => {
  const out: PosterNode[] = [];
  const seen = new Set<any>();
  const walk = (n: any) => {
    if (!n || typeof n !== "object") return;
    if (typeof n.props?.source?.uri === "string" && typeof n.props?.onError === "function" && !seen.has(n.props.onError)) {
      seen.add(n.props.onError);
      out.push({ uri: n.props.source.uri, onError: n.props.onError, onLoad: n.props.onLoad });
    }
    (n.children || []).forEach(walk);
  };
  walk(u.container);
  return out;
};
const firePosterError = async (u: any, message: string, match?: string) => {
  const nodes = posterNodes(u).filter((n) => !match || n.uri.includes(match) || decodeURIComponent(n.uri).includes(match));
  expect(nodes.length).toBeGreaterThan(0);
  await act(async () => { nodes[0].onError({ nativeEvent: { error: message } }); });
  await act(async () => {});
};
const dnsPosterError = (host: string) =>
  `fetch failed: java.net.UnknownHostException: Unable to resolve host "${host}"`;
const hostLogEntries = (host: string) =>
  getFeedbackLogs().map((e) => e.message).filter((m) => m.includes(host));

describe("④ 海报双路失败日志/延迟重试/去重/清理", () => {
  it("P1 双路DNS失败日志含host/route/error无token无完整URL，3s延迟重试恢复", async () => {
    const host = "img-p1.example.com";
    const uri = `https://${host}/poster/abc.jpg?sign=SECRETSIGN456`;
    setProxyBases("https://proxy.example.com/token/SECRETTOKEN123", "");
    setFeedbackEnabled(true);
    await clearFeedbackLogs();
    const onLoad = jest.fn();
    useFake();
    const u = await render(
      <PosterImage uri={uri} onLoad={onLoad} fallback={<Text>海报占位</Text>} />,
    );
    expect(posterNodes(u)[0].uri).toBe(uri); // attempt0 直连
    await firePosterError(u, dnsPosterError(host));
    expect(posterNodes(u)[0].uri).toContain("proxy.example.com"); // attempt1 代理
    await firePosterError(u, dnsPosterError("proxy.example.com"));
    u.getByText("海报占位"); // 双路失败先占位
    // 日志：host + 双 route + error；无 token / sign / 完整 URL / 路径
    const logs = hostLogEntries(host);
    const joined = logs.join("\n");
    expect(joined).toMatch(/direct|直连/i);
    expect(joined).toMatch(/proxy|代理/i);
    expect(joined).toMatch(/UnknownHost|Unable to resolve host|DNS/i);
    expect(joined).not.toContain("SECRETTOKEN123");
    expect(joined).not.toContain("SECRETSIGN456");
    expect(joined).not.toContain(uri);
    expect(joined).not.toContain(encodeURIComponent(uri));
    expect(joined).not.toContain("abc.jpg");
    // 3s 延迟重试：2999ms 不复活，满 3s 重试上屏并可恢复
    await advance(2999);
    expect(posterNodes(u)).toHaveLength(0);
    await advance(1);
    expect(posterNodes(u).length).toBeGreaterThan(0);
    await act(async () => { posterNodes(u)[0].onLoad?.({}); });
    expect(onLoad).toHaveBeenCalled();
    expect(u.queryByText("海报占位")).toBeNull();
  });

  it("P2 3s重试再双路DNS失败，下一轮8s延迟重试恢复（不提前）", async () => {
    const host = "img-p2.example.com";
    const uri = `https://${host}/p.jpg`;
    setProxyBases("https://proxy.example.com/token/SECRETTOKEN123", "");
    useFake();
    const u = await render(<PosterImage uri={uri} fallback={<Text>海报占位</Text>} />);
    await firePosterError(u, dnsPosterError(host));
    await firePosterError(u, dnsPosterError("proxy.example.com"));
    u.getByText("海报占位");
    await advance(3000); // 第一轮延迟重试
    expect(posterNodes(u).length).toBeGreaterThan(0);
    await firePosterError(u, dnsPosterError(host));
    await firePosterError(u, dnsPosterError("proxy.example.com"));
    u.getByText("海报占位");
    await advance(7999); // 第二轮须等满 8s
    expect(posterNodes(u)).toHaveLength(0);
    await advance(1);
    expect(posterNodes(u).length).toBeGreaterThan(0);
    await act(async () => { posterNodes(u)[0].onLoad?.({}); });
    expect(u.queryByText("海报占位")).toBeNull();
  });

  it("P3 同host日志60s去重：3张同host双路失败≤2条，60s后新失败再记", async () => {
    const host = "img-p3.example.com";
    setProxyBases("https://proxy.example.com/token/SECRETTOKEN123", "");
    setFeedbackEnabled(true);
    await clearFeedbackLogs();
    useFake();
    const tree = (paths: string[]) => (
      <View>
        {paths.map((p) => (
          <PosterImage key={p} uri={`https://${host}/${p}`} fallback={<Text>海报占位</Text>} />
        ))}
      </View>
    );
    const u = await render(tree(["a.jpg", "b.jpg", "c.jpg"]));
    for (let i = 0; i < 10 && posterNodes(u).length > 0; i += 1) {
      await firePosterError(u, dnsPosterError(host));
    }
    expect(u.getAllByText("海报占位")).toHaveLength(3);
    const before = hostLogEntries(host).length;
    expect(before).toBeGreaterThanOrEqual(1);
    expect(before).toBeLessThanOrEqual(2); // 同 host 同 route 60s 只记一条（直连+代理各一）
    // 60s 后同 host 新海报双路失败：重新记录
    await advance(60001);
    await act(async () => { u.rerender(tree(["a.jpg", "b.jpg", "c.jpg", "d.jpg"])); });
    await act(async () => {});
    await firePosterError(u, dnsPosterError(host), "d.jpg");
    await firePosterError(u, dnsPosterError("proxy.example.com"), "d.jpg");
    expect(hostLogEntries(host).length).toBeGreaterThan(before);
  });

  it("P4 404双路失败不无限重试：至多一轮延迟重试后稳定占位", async () => {
    const host = "img-p4.example.com";
    setProxyBases("https://proxy.example.com/token/SECRETTOKEN123", "");
    useFake();
    const u = await render(
      <PosterImage uri={`https://${host}/gone.jpg`} fallback={<Text>海报占位</Text>} />,
    );
    await firePosterError(u, "Request failed with status code 404");
    await firePosterError(u, "Request failed with status code 404");
    u.getByText("海报占位");
    let retryCycles = 0;
    for (let i = 0; i < 4; i += 1) {
      await advance(30000);
      if (posterNodes(u).length === 0) break;
      retryCycles += 1;
      await firePosterError(u, "Request failed with status code 404");
      if (posterNodes(u).length > 0) await firePosterError(u, "Request failed with status code 404");
    }
    expect(retryCycles).toBeLessThanOrEqual(1);
    await advance(60000);
    expect(posterNodes(u)).toHaveLength(0); // 稳定占位，不再复活
    u.getByText("海报占位");
  });

  it("P5 卸载/uri变化清理延迟重试：旧重试不复活不回写", async () => {
    const host = "img-p5.example.com";
    setProxyBases("https://proxy.example.com/token/SECRETTOKEN123", "");
    const onFail = jest.fn();
    const errSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      useFake();
      const u = await render(
        <PosterImage uri={`https://${host}/a.jpg`} onFail={onFail} fallback={<Text>海报占位</Text>} />,
      );
      await firePosterError(u, dnsPosterError(host));
      await firePosterError(u, dnsPosterError("proxy.example.com"));
      u.getByText("海报占位");
      const failCalls = onFail.mock.calls.length;
      await act(async () => { u.unmount(); });
      await advance(30000); // 卸载后定时器已清理：不回写、不报错
      expect(onFail.mock.calls.length).toBe(failCalls);
      expect(errSpy.mock.calls.flat().join(" ")).not.toMatch(/unmounted|not wrapped in act/i);
      // uri 变化：旧 uri 的延迟重试不得覆盖新 uri
      const u2 = await render(
        <PosterImage uri={`https://${host}/old.jpg`} fallback={<Text>海报占位</Text>} />,
      );
      await firePosterError(u2, dnsPosterError(host));
      await firePosterError(u2, dnsPosterError("proxy.example.com"));
      u2.getByText("海报占位");
      await act(async () => {
        u2.rerender(<PosterImage uri={`https://${host}/new.jpg`} fallback={<Text>海报占位</Text>} />);
      });
      await act(async () => {});
      expect(posterNodes(u2).some((n) => n.uri.includes("new.jpg"))).toBe(true);
      await advance(10000);
      expect(posterNodes(u2).every((n) => !n.uri.includes("old.jpg"))).toBe(true);
      expect(posterNodes(u2).some((n) => n.uri.includes("new.jpg"))).toBe(true);
    } finally {
      errSpy.mockRestore();
    }
  });
});

// ================= ⑤ Reviewer 补用例（修前红） =================
// H1 lastGood 须带 meta/源身份：开成人过滤或换源后旧内容不得保留；
// M1 剥后成功不得掩盖原名 gateSkipped 的任务级未知；M2 >6 源尾部
// gateSkipped 在重试轮优先真发请求；M4 父签 retained 过期缓存无
// 聚合游标不得普通分页串页；M5 形状错误搜索记 deterministic（不进
// 续查、不冒充成功空）、分类形状错误不 confirmed 空不清缓存；
// Low6 海报 A-B-A 回到 A 恢复重试；Low1 重试回调迟到越 20s 封顶
// 须复查预算、零增发并落搜索。
describe("⑤ Reviewer 补用例 H1/M1/M2/M4/M5/Low6/Low1", () => {
  const wdOf = (u: string) => {
    const m = /[?&]wd=([^&]+)/.exec(u);
    return m ? decodeURIComponent(m[1]) : "";
  };
  function rejectableGate() {
    let reject!: (e: any) => void;
    let resolve!: (v: any) => void;
    const promise = new Promise<any>((res2, rej) => { resolve = res2; reject = rej; });
    gates.push({ promise, resolve } as any);
    return { promise, resolve, reject };
  }

  it("H1a 开成人过滤后lastGood不保留旧口径内容：刷新DNS失败落失败态", async () => {
    await seed([src(1, { isDefault: true })], {
      "luna-source-health": fastHealth([1]),
      "luna-recommend-settings": { adultFilter: false, hideAdultSource: false },
    });
    let failCat = false;
    rule = categoryRule(leafClasses, () => {
      if (failCat) throw unknownHost("s1.example.com");
      return res({ list: [vod("旧口径电影片")], pagecount: 1 });
    });
    const u = await openCategory("电影");
    await fireEvent.press(u.getByLabelText("电影"));
    await waitFor(() => u.getByText("旧口径电影片"), { timeout: 6000 });
    // 开成人过滤（meta 变化）后回分类，刷新失败
    failCat = true;
    await fireEvent.press(u.getByLabelText("我的"));
    await fireEvent.press(u.getByText("推荐与过滤"));
    await fireEvent.press(u.getAllByLabelText("过滤成人内容")[0]);
    await act(async () => {});
    const catBefore = catEntries().length;
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => expect(catEntries().length).toBeGreaterThan(catBefore), { timeout: 6000 });
    await act(async () => {});
    await act(async () => {});
    expect(u.queryByText("旧口径电影片")).toBeNull(); // 旧口径内容不得泄漏保留
    u.getByText("加载失败，点击重试");
  });

  it("H1b 换源后lastGood不保留旧源内容：新源刷新DNS失败落失败态", async () => {
    await seed([src(1, { isDefault: true }), src(2)], {
      "luna-source-health": fastHealth([1, 2]),
    });
    let failS2 = false;
    rule = categoryRule(leafClasses, (u) => {
      if (u.startsWith(api(2))) {
        if (failS2) throw unknownHost("s2.example.com");
        return res({ list: [vod("源二电影片")], pagecount: 1 });
      }
      return res({ list: [vod("源一电影片")], pagecount: 1 });
    }, (u) => {
      // 「全部」同失败，防全部成功覆盖 lastGood 掩盖跨源保留
      if (failS2 && u.startsWith(api(2))) throw unknownHost("s2.example.com");
      return res({ list: [vod("全部片")], pagecount: 1 });
    });
    const u = await openCategory("电影");
    await fireEvent.press(u.getByLabelText("电影"));
    await waitFor(() => u.getByText("源一电影片"), { timeout: 6000 });
    // 停用源1 换到源2，源2 分类刷新失败
    failS2 = true;
    await fireEvent.press(u.getByLabelText("我的"));
    await fireEvent.press(u.getByText("视频源管理"));
    await waitFor(() => u.getByLabelText("启用 源1"), { timeout: 6000 });
    await fireEvent(u.getByLabelText("启用 源1"), "valueChange", false);
    await act(async () => {});
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getAllByLabelText("电影").length > 0, { timeout: 6000 });
    await fireEvent.press(u.getAllByLabelText("电影")[0]);
    await act(async () => {});
    await act(async () => {});
    expect(u.queryByText("源一电影片")).toBeNull(); // 旧源内容不得跨源保留
    u.getByText("加载失败，点击重试");
  });

  it("M1 剥后成功空+原名gateSkipped：任务级未知整轮重试，原名命中直达详情", async () => {
    const title = "任务未知片第二季";
    const stripped = "任务未知片";
    const ns = [1, 2, 3, 4, 5, 6];
    await seed(ns.map((n) => src(n, n === 1 ? { isDefault: true } : {})), {
      "luna-source-health": fastHealth(ns),
    });
    const stripGates: Array<ReturnType<typeof rejectableGate>> = [];
    let stripRound = 0;
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(title);
      if (u.includes("wd=") && u.includes("ac=list")) {
        if (wdOf(u) === stripped) {
          if (stripRound === 0) {
            const g = rejectableGate();
            stripGates.push(g);
            return g.promise; // 剥后任务占满 6 槽，原名排尾
          }
          return res({ list: [] });
        }
        // 原名（默认源）：真发即精确命中
        return res({ list: [vod(title)] });
      }
      if (u.includes("wd=")) return res({ list: [] });
      return cmsBase(u);
    };
    const u = await renderHome(title);
    useFake();
    await act(async () => { fireEvent.press(u.getByLabelText(title)); });
    await act(async () => {});
    expect(wdListEntries().filter((e) => wdOf(e.u) === stripped)).toHaveLength(6);
    expect(wdListEntries().filter((e) => wdOf(e.u) === title)).toHaveLength(0);
    // 剥后在 t=3000 成功空落定：原名被拉起时轮窗口只剩 3000<3500
    // 地板 gateSkipped——剥后成功不得掩盖原名未查的任务级未知
    await advance(3000);
    stripRound = 1;
    await act(async () => { stripGates.forEach((g) => g.resolve(res({ list: [] }))); });
    await act(async () => {});
    expect(u.queryByDisplayValue(title)).toBeNull(); // 不得落搜索下完整结论
    expect(u.queryByTestId("douban-open-loading")).toBeTruthy(); // 等重试
    await advance(2000); // 间隔 2s 整轮重试，原名真发命中
    await act(async () => {});
    expect(wdListEntries().filter((e) => wdOf(e.u) === title).length).toBeGreaterThanOrEqual(1);
    expect(u.queryByText("立即播放")).toBeTruthy();
    expect(u.queryByDisplayValue(title)).toBeNull();
  });

  it("M2 8源尾部gateSkipped：重试轮优先真发尾部请求并命中", async () => {
    const title = "尾部优先片";
    const ns = [1, 2, 3, 4, 5, 6, 7, 8];
    await seed(ns.map((n) => src(n)), { "luna-source-health": fastHealth(ns) });
    const headGates: Array<ReturnType<typeof rejectableGate>> = [];
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(title);
      if (u.includes("wd=") && u.includes("ac=list")) {
        const n = wdSourceOf(u);
        if (n === 7) return res({ list: [vod(title)] }); // 尾部真发即命中
        if (n === 8) return res({ list: [] });
        const g = rejectableGate();
        headGates.push(g);
        return g.promise; // 头部每轮占槽至 +3000 才失败，尾部恒被饿
      }
      if (u.includes("wd=")) return res({ list: [] });
      return cmsBase(u);
    };
    const u = await renderHome(title);
    useFake();
    await act(async () => { fireEvent.press(u.getByLabelText(title)); });
    await act(async () => {});
    expect(new Set(wdListEntries().map((e) => wdSourceOf(e.u)))).toEqual(new Set([1, 2, 3, 4, 5, 6]));
    // 头部 t=3000 全 DNS 失败：尾部 7/8 被拉起时剩余 3000<3500
    // gateSkipped（零请求），整轮可重试未知等 2s 重试
    await advance(3000);
    await act(async () => {
      headGates.splice(0).forEach((g, i) => g.reject(unknownHost(`s${i + 1}.example.com`)));
    });
    await act(async () => {});
    expect(wdListCountBySource(7)).toBe(0);
    expect(wdListCountBySource(8)).toBe(0);
    expect(u.queryByDisplayValue(title)).toBeNull();
    // 重试轮：尾部 gateSkipped 优先真发（不得再被头部占槽饿死）
    await advance(2000);
    await act(async () => {});
    expect(wdListCountBySource(7)).toBeGreaterThanOrEqual(1);
    expect(wdListCountBySource(8)).toBeGreaterThanOrEqual(1);
    expect(u.queryByText("立即播放")).toBeTruthy();
  });

  it("M4 父签retained过期缓存无游标不串页分页：触底零pg2请求", async () => {
    const retained = Array.from({ length: 20 }, (_, i) => vod(`保留聚合片${i}`));
    await seed([src(1, { isDefault: true })], {
      "luna-source-health": fastHealth([1]),
      "luna-category-cache": {
        [`${api(1)}|t:20`]: {
          list: retained, pagecount: 2, savedAt: Date.now() - 6 * 60 * 1000,
          meta: { adultFilter: true, hideAdultSource: false, proxy: "" },
        },
      },
    });
    rule = categoryRule(parentClasses, () => { throw unknownHost("s1.example.com"); });
    const u = await openCategory("电影");
    await fireEvent.press(u.getByLabelText("电影"));
    await waitFor(() => expect(categoryTitles(u)).toHaveLength(20), { timeout: 6000 });
    await act(async () => {});
    await act(async () => {}); // 后台刷新失败，retained 保留
    expect(categoryTitles(u)).toHaveLength(20);
    const before = catEntries().length;
    await fireCategoryEndReached(u);
    if (u.queryByText("加载更多")) await fireEvent.press(u.getByText("加载更多"));
    await act(async () => {});
    // 无聚合游标不得走普通 t:20 pg2 串页
    expect(catEntries().filter((e) => pgOf(e.u) >= 2)).toHaveLength(0);
    expect(catEntries()).toHaveLength(before);
    expect(categoryTitles(u)).toHaveLength(20);
  });

  async function startSearch2(keyword: string, sources: any[]) {
    await seed(sources, { "luna-source-health": fastHealth(sources.map((s) => Number(s.id.slice(1)))) });
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("搜索"));
    const input = u.getByLabelText("搜索片名、演员或热播剧...");
    useFake();
    await act(async () => { fireEvent.changeText(input, keyword); });
    await flush();
    return u;
  }

  it("M5a 搜索形状错误记deterministic：全形状落不可用不冒充没找到", async () => {
    const keyword = "形状错误片";
    rule = (u) => {
      if (u.includes("search_subjects")) return res({ subjects: [] });
      if (u.includes("wd=")) return res({ list: "not-an-array", total: 3 });
      return res({ list: [], class: [] });
    };
    const u = await startSearch2(keyword, [src(1), src(2)]);
    expect(u.queryByText("没有找到匹配结果")).toBeNull(); // 一源未查成不得下没找到结论
    u.getByText("视频源暂时不可用");
    expect(u.queryByText("继续查找")).toBeNull(); // deterministic 不进续查集
  });

  it("M5b 搜索形状+DNS混合：续查只查DNS源，形状源不进续查集", async () => {
    const keyword = "形状混合片";
    let recovered = false;
    const attempts: Record<number, number> = {};
    rule = (u) => {
      if (u.includes("search_subjects")) return res({ subjects: [] });
      if (u.includes("wd=") && u.includes("ac=list")) {
        const n = wdSourceOf(u);
        attempts[n] = (attempts[n] || 0) + 1;
        if (n === 1) return res({ list: { broken: true } }); // 形状错误 deterministic
        if (!recovered) throw unknownHost("s2.example.com");
        return res({ list: [] });
      }
      if (u.includes("wd=")) return res({ list: [] });
      return res({ list: [], class: [] });
    };
    const u = await startSearch2(keyword, [src(1), src(2)]);
    expect(u.queryByText(/部分源未查完/)).toBeNull(); // 零文案只留继续查找钮
    recovered = true;
    await act(async () => { fireEvent.press(u.getByText("继续查找")); });
    await flush();
    expect(attempts[2]).toBe(2); // DNS 源续查
    expect(attempts[1]).toBe(1); // 形状 deterministic 不续查
    expect(u.queryByText(/部分源未查完/)).toBeNull();
  });

  it("M5c 分类形状错误不confirmed空不清缓存：保留过期缓存不落空态", async () => {
    await seed([src(1, { isDefault: true })], {
      "luna-source-health": fastHealth([1]),
      "luna-category-cache": {
        [`${api(1)}|t:1`]: {
          list: [vod("形状保留片")], pagecount: 1, savedAt: Date.now() - 31 * 60 * 1000,
          meta: { adultFilter: true, hideAdultSource: false, proxy: "" },
        },
      },
    });
    rule = categoryRule(leafClasses, () => res({ list: "not-an-array", pagecount: 1 }));
    const u = await openCategory("电影");
    await fireEvent.press(u.getByLabelText("电影"));
    await waitFor(() => expect(catEntries().length).toBeGreaterThanOrEqual(1), { timeout: 6000 });
    await act(async () => {});
    await act(async () => {});
    u.getByText("形状保留片"); // 形状错误未确认真空，旧内容保留
    expect(u.queryByText("该分类下暂无内容")).toBeNull();
    const raw = await AsyncStorage.getItem("luna-category-cache");
    expect(raw || "").toContain("形状保留片"); // 缓存未被 confirmed 空清掉
  });

  it("Low6 海报A-B-A回到A恢复重试：404确定性不跨uri残留", async () => {
    const host = "img-low6.example.com";
    const uriA = `https://${host}/a.jpg`;
    const uriB = `https://${host}/b.jpg`;
    setProxyBases("https://proxy.example.com/token/SECRETTOKEN123", "");
    useFake();
    const u = await render(<PosterImage uri={uriA} fallback={<Text>海报占位</Text>} />);
    await firePosterError(u, "Request failed with status code 404");
    await firePosterError(u, "Request failed with status code 404");
    u.getByText("海报占位");
    await act(async () => {
      u.rerender(<PosterImage uri={uriB} fallback={<Text>海报占位</Text>} />);
    });
    await act(async () => {});
    expect(posterNodes(u).some((n) => n.uri.includes("b.jpg"))).toBe(true);
    await act(async () => {
      u.rerender(<PosterImage uri={uriA} fallback={<Text>海报占位</Text>} />);
    });
    await act(async () => {});
    // 回到 A 是新一轮尝试：真发请求节点恢复，可加载上屏
    const back = posterNodes(u).filter((n) => n.uri.includes("a.jpg"));
    expect(back.length).toBeGreaterThan(0);
    await act(async () => { back[0].onLoad?.({}); });
    expect(u.queryByText("海报占位")).toBeNull();
  });

  it("Low1 重试回调迟到越20s封顶复查：零增发并落搜索不悬转圈", async () => {
    const title = "回调复查片";
    const ns = [1, 2, 3];
    await seed(ns.map((n) => src(n)), { "luna-source-health": fastHealth(ns) });
    let recovered = false;
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(title);
      if (u.includes("wd=") && u.includes("ac=list")) {
        if (!recovered) throw unknownHost(`s${wdSourceOf(u)}.example.com`);
        return res({ list: [vod(title)] });
      }
      if (u.includes("wd=")) return res({ list: [] });
      return cmsBase(u);
    };
    const u = await renderHome(title);
    useFake();
    const t0 = Date.now();
    await act(async () => { fireEvent.press(u.getByLabelText(title)); });
    await act(async () => {});
    expect(wdListEntries()).toHaveLength(3); // 第1轮全 DNS 失败，2s 后重试已排
    expect(u.queryByTestId("douban-open-loading")).toBeTruthy();
    recovered = true;
    // 模拟回调被系统延迟：墙钟跳过 20s 总封顶后重试定时器才触发
    jest.setSystemTime(t0 + 21000);
    await advance(2000);
    await act(async () => {});
    expect(wdListEntries()).toHaveLength(3); // 复查封顶：零增发
    expect(u.queryByDisplayValue(title)).toBeTruthy(); // 落搜索
    expect(u.queryByTestId("douban-open-loading")).toBeNull(); // 不悬转圈
  });
});

// ================= ⑥ 复审 3 Medium 补用例（修前红） =================
// M-1 顶层 null/字符串形状响应（非对象）同 M5 形状错误口径：搜索
// 记 deterministic（不冒充成功空/没找到、不进续查），分类不
// confirmed 空、不清缓存、不假空。M-2 父签分页后切走、5 分钟
// 缓存重进回首屏时游标须与已显条目对齐，继续分页不得跳条/重复
// （禁分页、恢复已显、重对齐游标均可，唯序列须为完整前缀）。
// M-3 豆瓣重试轮终局落账后，旧轮刷账登记不得再重复记账（终局
// 后导航作废/卸载触发刷账，fails 只记一次）。
describe("⑥ 复审 M-1/M-2/M-3", () => {
  async function startSearch3(keyword: string, sources: any[]) {
    await seed(sources, { "luna-source-health": fastHealth(sources.map((s) => Number(s.id.slice(1)))) });
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("搜索"));
    const input = u.getByLabelText("搜索片名、演员或热播剧...");
    useFake();
    await act(async () => { fireEvent.changeText(input, keyword); });
    await flush();
    return u;
  }

  it("M-1a 搜索null/字符串形状记deterministic：落不可用不冒充没找到不续查", async () => {
    const keyword = "顶层形状片";
    rule = (u) => {
      if (u.includes("search_subjects")) return res({ subjects: [] });
      if (u.includes("wd=")) {
        // 两腿同形状：首源回落 videolist 仍 null、次源无回落资格
        // 直接返回字符串，均不得洗成成功空
        return wdSourceOf(u) === 1 ? res(null) : res("broken-string");
      }
      return res({ list: [], class: [] });
    };
    const u = await startSearch3(keyword, [src(1), src(2)]);
    expect(u.queryByText("没有找到匹配结果")).toBeNull(); // 一源未查成不得下没找到结论
    u.getByText("视频源暂时不可用");
    expect(u.queryByText("继续查找")).toBeNull(); // deterministic 不进续查集
  });

  it("M-1b 分类null/字符串形状不清缓存不假空：保留过期缓存", async () => {
    await seed([src(1, { isDefault: true }), src(2)], {
      "luna-source-health": fastHealth([1, 2]),
      "luna-category-cache": {
        [`${api(1)}|t:1`]: {
          list: [vod("顶层形状保留片")], pagecount: 1, savedAt: Date.now() - 31 * 60 * 1000,
          meta: { adultFilter: true, hideAdultSource: false, proxy: "" },
        },
      },
    });
    rule = categoryRule(leafClasses, (u) => (u.startsWith(api(2)) ? res("broken-string") : res(null)));
    const u = await openCategory("电影");
    await fireEvent.press(u.getByLabelText("电影"));
    await waitFor(() => expect(catEntries().length).toBeGreaterThanOrEqual(1), { timeout: 6000 });
    await act(async () => {});
    await act(async () => {});
    u.getByText("顶层形状保留片"); // 形状错误未确认真空，旧内容保留
    expect(u.queryByText("该分类下暂无内容")).toBeNull();
    const raw = await AsyncStorage.getItem("luna-category-cache");
    expect(raw || "").toContain("顶层形状保留片"); // 缓存未被 confirmed 空清掉
  });

  it("M-2 父签分页后缓存重进游标对齐：继续分页不跳条不重复", async () => {
    await seed([src(1, { isDefault: true })], { "luna-source-health": fastHealth([1]) });
    const childPage = (prefix: string, pg: number) =>
      Array.from({ length: 15 }, (_, i) => vod(`${prefix}${(pg - 1) * 15 + i}`));
    rule = categoryRule(parentClasses, (u) => {
      const t = tOf(u);
      if (t === "20") return res({ list: [], pagecount: 1 });
      if (t === "21") return res({ list: childPage("甲", pgOf(u)), pagecount: 2 });
      return res({ list: childPage("乙", pgOf(u)), pagecount: 2 });
    });
    // 聚合完整序列：子签第1页轮转 30 条 + 第2页轮转 30 条
    const expected: string[] = [];
    for (let pg = 0; pg < 2; pg++) {
      for (let i = 0; i < 15; i++) expected.push(`甲${pg * 15 + i}`, `乙${pg * 15 + i}`);
    }
    const u = await openCategory("电影");
    await fireEvent.press(u.getByLabelText("电影"));
    await waitFor(() => expect(categoryTitles(u)).toHaveLength(20), { timeout: 6000 });
    expect(categoryTitles(u)).toEqual(expected.slice(0, 20));
    // 分页推进游标：buffer 余 10 条全上屏（已显 30，游标已越过
    // 甲10-14/乙10-14）
    await fireEvent.press(u.getByText("加载更多"));
    await waitFor(() => expect(categoryTitles(u)).toHaveLength(30), { timeout: 6000 });
    expect(categoryTitles(u)).toEqual(expected.slice(0, 30));
    // 切走再重进（5 分钟聚合缓存期内零请求）：已显条目与游标
    // 必须对齐，不得回首屏 20 条却保留已推进游标
    await fireEvent.press(u.getByLabelText("全部"));
    await waitFor(() => u.getByText("全部片"), { timeout: 6000 });
    const catBefore = catEntries().length;
    await fireEvent.press(u.getByLabelText("电影"));
    await act(async () => {});
    await act(async () => {});
    expect(catEntries()).toHaveLength(catBefore);
    const reentered = categoryTitles(u);
    expect(reentered.length).toBeGreaterThanOrEqual(20);
    expect(reentered).toEqual(expected.slice(0, reentered.length));
    // 继续分页（若仍提供）：追加的必须是紧随已显的下一段，
    // 序列恒为完整前缀——不跳甲10-14/乙10-14、不重复
    if (u.queryByText("加载更多")) {
      await fireEvent.press(u.getByText("加载更多"));
      await act(async () => {});
      await act(async () => {});
    }
    const titles = categoryTitles(u);
    expect(new Set(titles).size).toBe(titles.length);
    expect(titles).toEqual(expected.slice(0, titles.length));
  });

  it("M-3 健康账终局后旧轮刷账不重复记账：作废刷账fails只记一次", async () => {
    const title = "刷账去重片";
    const ns = [1, 2, 3];
    await seed(ns.map((n) => src(n)), { "luna-source-health": fastHealth(ns) });
    const attempts: Record<number, number> = {};
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(title);
      if (u.includes("wd=") && u.includes("ac=list")) {
        const n = wdSourceOf(u);
        attempts[n] = (attempts[n] || 0) + 1;
        if (n === 1) return res({ list: [] }); // 成功空（roundOk>0，失败账可落）
        if (n === 2) return res({}, 404); // 确定性失败，终局记 fails+1
        // s3 首轮 DNS 可重试未知触发整轮重试（登记旧轮刷账），
        // 第 2 轮恢复成功空落终局
        if (attempts[n] === 1) throw unknownHost("s3.example.com");
        return res({ list: [] });
      }
      if (u.includes("wd=")) return res({ list: [] });
      return cmsBase(u);
    };
    const u = await renderHome(title);
    useFake();
    await act(async () => { fireEvent.press(u.getByLabelText(title)); });
    await act(async () => {});
    expect(u.queryByTestId("douban-open-loading")).toBeTruthy(); // 首轮未终局，等重试
    await advance(2000); // 第 2 轮终局落搜索，健康账在此落账
    await act(async () => {});
    expect(u.queryByDisplayValue(title)).toBeTruthy();
    expect(attempts).toEqual({ 1: 2, 2: 2, 3: 2 });
    await advance(600); // 健康账落盘防抖
    const healthOf = async () => JSON.parse((await AsyncStorage.getItem("luna-source-health")) || "{}");
    expect((await healthOf())[api(2)]?.fails).toBe(1); // 终局只记一次
    // 终局后卸载作废触发刷账：旧轮登记不得把同一失败再记一遍
    await act(async () => { u.unmount(); });
    await advance(600);
    const health = await healthOf();
    expect(health[api(2)]?.fails).toBe(1);
    expect(health[api(1)]?.fails ?? 0).toBe(0);
    expect(health[api(3)]?.fails ?? 0).toBe(0);
  });
});
