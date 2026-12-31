// QA 基线（2026-12-29，豆瓣点卡网络抖动自动重试，变更单
// CR-20261229-douban-tap-retry，快速道）。只 QA 改用例，开发只改
// 业务代码。断言即验收标准：
// ① isRetryableFetchError 认 DNS 解析失败为瞬时可重试：RN/Hermes
//    真机形态 TypeError('fetch failed: java.net.UnknownHostException:
//    Unable to resolve host "x"') 及 ENOTFOUND/DNS 类 Error/TypeError
//    均返回 true（修前 TypeError 只认精确网络消息，长消息判确定性
//    → 本文件 ①②④⑥ 修前应红）。
// ② 确定性错误不重试防退步：HTTP 404/403、形状 TypeError（读属性，
//    含 reading 'host' 防 DNS 正则过宽误判）、SyntaxError、外部
//    abort、形状哨兵均返回 false。
// ③ 豆瓣点卡全源可重试失败：界面只转圈不落搜索，间隔 2 秒自动
//    重跑整轮，首轮+3 次重试共 4 轮（总等待约 6 秒，Lu 2026-12-29
//    口径裁定）；任一轮精确命中直达详情；4 轮耗尽才落搜索且不再
//    增发；全源确定性失败不重试直接落搜索。
// ④⑤ 2026-12-30 supersede：重试总预算 12→20 秒（含 2 秒间隔，
//    下一轮须留完整 6 秒轮窗口）、list 地板 2→3.5 秒、并发 6；
//    挂死轮启动 0/5.5/11 秒、第 3 轮 14.5 秒耗尽落搜索，
//    落态后不再增发。⑦⑧ 已按新口径更新。
// mock 手法参考 douban-four-20261225.test.tsx：deferred 不需要，
// wd 规则按轮次抛错/命中，假时钟推进 2 秒间隔，无真实 sleep。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App, { __setSearchDebounceMsForTest } from "../App";
import { isRetryableFetchError, setProxyBases } from "../src/data";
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
let vodSeq = 9000;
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
let rule: (u: string, init?: any) => any = () => res({ list: [], class: [] });

const mockFetch = jest.fn(async (url: string, init?: any) => {
  const u = unwrapProxyUrl(url);
  requested.push({ u, at: Date.now() });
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
const wdCountBySource = (n: number) => wdEntries().filter((e) => wdSourceOf(e.u) === n).length;

/** CMS 非 wd 请求：详情 ids 回一条；最新上映失败隔离健康账 */
const cmsBase = (u: string) => {
  if (u.includes("ids=")) return res({ list: [vod("详情条目")] });
  throw new TypeError("Network request failed");
};
const subjects = (title: string, year = 2024) =>
  res({ subjects: [{ id: "d1", title, cover: "", url: "https://movie.douban.com/subject/1", year }] });

async function renderHome(title: string) {
  const u = await render(<App />);
  await waitFor(() => u.getByText(title), { timeout: 6000 });
  return u;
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

/** 真机 DNS 抖动形态（2026-12-29 反馈日志） */
const unknownHost = (host = "s1.example.com") =>
  new TypeError(`fetch failed: java.net.UnknownHostException: Unable to resolve host "${host}": No address associated with hostname`);

/** 全源挂死：请求永不回、只响应 abort（真机 fetch 超时形态，
 *  fetchJsonInner 超时 abort 后打 __lunaTimeoutMs 标记为可重试） */
const hangUntilAbort = (init?: any) =>
  new Promise((_resolve, reject) => {
    const sig = init?.signal;
    const abortErr = () => Object.assign(new Error("aborted"), { name: "AbortError" });
    if (sig?.aborted) { reject(abortErr()); return; }
    sig?.addEventListener?.("abort", () => reject(abortErr()), { once: true });
  });

beforeEach(() => {
  __setSearchDebounceMsForTest(0);
  requested = [];
  rule = (u) => (u.includes("search_subjects") ? res({ subjects: [] }) : cmsBase(u));
  setProxyBases("", "");
  (globalThis as any).fetch = mockFetch;
  mockFetch.mockClear();
});
afterEach(async () => {
  rule = (u) => (u.includes("search_subjects") ? res({ subjects: [] }) : cmsBase(u));
  jest.useRealTimers();
  __setSearchDebounceMsForTest(500);
  setProxyBases("", "");
  await act(async () => { cleanup(); });
});

// ================= ①② 分类器：DNS 类可重试 =================
describe("① isRetryableFetchError 认 UnknownHost 真机形态", () => {
  it("TypeError('fetch failed: java.net.UnknownHostException: Unable to resolve host \"x\"') 返回 true", () => {
    expect(
      isRetryableFetchError(
        new TypeError('fetch failed: java.net.UnknownHostException: Unable to resolve host "x"'),
      ),
    ).toBe(true);
  });

  it("带完整后缀的真机长消息与不同 host 均返回 true", () => {
    expect(isRetryableFetchError(unknownHost())).toBe(true);
    expect(isRetryableFetchError(unknownHost("cdn.example.net"))).toBe(true);
  });

  it("双腿聚合含 UnknownHost 腿（另一腿确定性）仍可重试", () => {
    const agg: any = new Error("HTTP 403");
    agg.__lunaLegErrors = [unknownHost(), new Error("HTTP 403")];
    expect(isRetryableFetchError(agg)).toBe(true);
  });
});

describe("② isRetryableFetchError 认 DNS/ENOTFOUND 类", () => {
  it("ENOTFOUND 类 Error/TypeError 返回 true", () => {
    expect(isRetryableFetchError(new Error("getaddrinfo ENOTFOUND s1.example.com"))).toBe(true);
    expect(isRetryableFetchError(new TypeError("getaddrinfo ENOTFOUND s1.example.com"))).toBe(true);
    expect(isRetryableFetchError(new TypeError("fetch failed: ENOTFOUND s1.example.com"))).toBe(true);
  });

  it("Unable to resolve host / DNS 解析失败类返回 true", () => {
    expect(isRetryableFetchError(new Error('Unable to resolve host "s1.example.com"'))).toBe(true);
    expect(isRetryableFetchError(new TypeError('Unable to resolve host "s1.example.com"'))).toBe(true);
    expect(isRetryableFetchError(new TypeError("DNS resolution failed"))).toBe(true);
    expect(isRetryableFetchError(new Error("java.net.UnknownHostException"))).toBe(true);
  });
});

// ================= ③ 分类器：确定性不重试防退步 =================
describe("③ isRetryableFetchError 确定性错误返回 false（防退步）", () => {
  it("HTTP 404/403 等 4xx 真故障不重试", () => {
    for (const st of [400, 401, 403, 404, 422]) {
      expect(isRetryableFetchError(new Error(`HTTP ${st}`))).toBe(false);
    }
  });

  it("形状 TypeError（读属性/map 非函数/Invalid URL）不重试，含 reading 'host' 防 DNS 正则过宽", () => {
    expect(isRetryableFetchError(new TypeError("Cannot read properties of undefined (reading 'map')"))).toBe(false);
    expect(isRetryableFetchError(new TypeError("Cannot read properties of null (reading 'subjects')"))).toBe(false);
    expect(isRetryableFetchError(new TypeError("Cannot read properties of undefined (reading 'host')"))).toBe(false);
    expect(isRetryableFetchError(new TypeError("d.subjects.map is not a function"))).toBe(false);
    expect(isRetryableFetchError(new TypeError("Invalid URL"))).toBe(false);
    expect(isRetryableFetchError(new TypeError("something broke"))).toBe(false);
  });

  it("SyntaxError/外部 abort/形状哨兵不重试；既有网络型 TypeError 仍重试", () => {
    expect(isRetryableFetchError(new SyntaxError("Unexpected token"))).toBe(false);
    expect(isRetryableFetchError(Object.assign(new Error("aborted"), { name: "AbortError" }))).toBe(false);
    expect(
      isRetryableFetchError(Object.assign(new Error("shape"), { __lunaShapeError: true })),
    ).toBe(false);
    expect(isRetryableFetchError(new TypeError("Network request failed"))).toBe(true);
    expect(isRetryableFetchError(new TypeError("fetch failed"))).toBe(true);
  });
});

// ================= ④⑤⑥ 点卡整轮自动重试 =================
describe("④ 豆瓣点卡全源 DNS 抖动自动重试（间隔2s首轮+3次重试共4轮）", () => {
  it("前3轮全源 UnknownHost 只转圈不落搜索，第4轮命中直达详情", async () => {
    const title = "抖动命中片";
    await seed([src(1), src(2)], { "luna-source-health": fastHealth([1, 2]) });
    const attempts: Record<number, number> = {};
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(title);
      if (u.includes("wd=")) {
        const n = wdSourceOf(u);
        attempts[n] = (attempts[n] || 0) + 1;
        // 第 1、2、3 轮全源 DNS 抖动；第 4 轮源1 精确命中
        if (attempts[n] <= 3) throw unknownHost(`s${n}.example.com`);
        if (n === 1) return res({ list: [vod(title, { vod_pic: "https://img.example.com/p.jpg" })] }); // 第四批带海报不触发回落，wd计数=4轮+探活
        throw unknownHost(`s${n}.example.com`);
      }
      return cmsBase(u);
    };
    const u = await renderHome(title);
    useFake();
    await act(async () => { fireEvent.press(u.getByLabelText(title)); });
    await act(async () => {});
    // 第 1 轮全败：只转圈，不落搜索、不进详情，未满 2 秒不重跑
    expect(wdEntries()).toHaveLength(2);
    expect(u.queryByTestId("douban-open-loading")).toBeTruthy();
    expect(u.queryByDisplayValue(title)).toBeNull();
    expect(u.queryByText("立即播放")).toBeNull();
    await advance(1999);
    expect(wdEntries()).toHaveLength(2);
    // 满 2 秒第 2 轮：仍全败，继续转圈不落搜索
    await advance(1);
    expect(wdEntries()).toHaveLength(4);
    expect(u.queryByTestId("douban-open-loading")).toBeTruthy();
    expect(u.queryByDisplayValue(title)).toBeNull();
    await advance(1999);
    expect(wdEntries()).toHaveLength(4);
    // 再满 2 秒第 3 轮（第 2 次重试）：仍全败，继续转圈不落搜索
    await advance(1);
    expect(wdEntries()).toHaveLength(6);
    expect(u.queryByTestId("douban-open-loading")).toBeTruthy();
    expect(u.queryByDisplayValue(title)).toBeNull();
    expect(u.queryByText("立即播放")).toBeNull();
    await advance(1999);
    expect(wdEntries()).toHaveLength(6);
    // 再满 2 秒第 4 轮（第 3 次重试）：源1 精确命中直达详情
    await advance(1);
    await act(async () => {});
    // 源1 共 5 次 wd：点卡 4 轮（首轮+3 次重试）+ 进详情后既有
    // probeSourcesByTitle 探活 1 次（App 详情打开预探测，非多一轮重试）
    expect(wdCountBySource(1)).toBe(5);
    expect(u.queryByText("立即播放")).toBeTruthy();
    expect(u.queryByDisplayValue(title)).toBeNull();
  });

  it("⑤ 全源确定性失败（HTTP 404）不重试，直接落搜索且推进10秒不增发", async () => {
    const title = "确定性失败片";
    await seed([src(1), src(2)], { "luna-source-health": fastHealth([1, 2]) });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(title);
      if (u.includes("wd=")) return res({}, 404);
      return cmsBase(u);
    };
    const u = await renderHome(title);
    useFake();
    await act(async () => { fireEvent.press(u.getByLabelText(title)); });
    await act(async () => {});
    expect(wdEntries()).toHaveLength(2);
    expect(u.queryByDisplayValue(title)).toBeTruthy(); // 直接落搜索
    await advance(10000);
    expect(wdEntries()).toHaveLength(2); // 无自动重试增发
  });

  it("⑥ 全源可重试失败4轮耗尽才落搜索，之后不增发（首轮+3次重试共4轮封顶）", async () => {
    const title = "抖动耗尽片";
    await seed([src(1), src(2)], { "luna-source-health": fastHealth([1, 2]) });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(title);
      if (u.includes("wd=")) throw unknownHost(`s${wdSourceOf(u)}.example.com`);
      return cmsBase(u);
    };
    const u = await renderHome(title);
    useFake();
    await act(async () => { fireEvent.press(u.getByLabelText(title)); });
    await act(async () => {});
    expect(wdEntries()).toHaveLength(2); // 第1轮
    expect(u.queryByDisplayValue(title)).toBeNull();
    await advance(2000);
    expect(wdEntries()).toHaveLength(4); // 第2轮
    expect(u.queryByDisplayValue(title)).toBeNull();
    await advance(2000);
    expect(wdEntries()).toHaveLength(6); // 第3轮（第2次重试）仍未耗尽
    expect(u.queryByDisplayValue(title)).toBeNull();
    await advance(2000);
    await act(async () => {});
    expect(wdEntries()).toHaveLength(8); // 第4轮（第3次重试）耗尽
    expect(u.queryByDisplayValue(title)).toBeTruthy(); // 落搜索
    await advance(10000);
    expect(wdEntries()).toHaveLength(8); // 封顶不再增发
  });

  it("⑦ 审查：全源超时挂死重试总预算20秒封顶（含间隔），超预算不再重试落搜索", async () => {
    const title = "全源挂死预算片";
    await seed([src(1), src(2)], { "luna-source-health": fastHealth([1, 2]) });
    rule = (u, init) => {
      if (u.includes("search_subjects")) return subjects(title);
      if (u.includes("wd=")) return hangUntilAbort(init); // 全源挂死，只等超时 abort
      return cmsBase(u);
    };
    const u = await renderHome(title);
    useFake();
    await act(async () => { fireEvent.press(u.getByLabelText(title)); });
    await act(async () => {});
    // 单轮 list 地板 3.5 秒 abort + 重试间隔 2 秒：轮次启动于
    // 0/5.5/11 秒，第 3 轮 14.5 秒落定；下一轮须留完整 6 秒
    // 轮窗口（14.5+2+6>20 总封顶）不得启动，落搜索（有界）
    expect(wdEntries()).toHaveLength(2); // 第1轮启动（t=0）
    expect(u.queryByTestId("douban-open-loading")).toBeTruthy();
    expect(u.queryByDisplayValue(title)).toBeNull();
    await advance(3500); // t=3.5 第1轮地板 abort，进入重试间隔
    expect(wdEntries()).toHaveLength(2);
    expect(u.queryByDisplayValue(title)).toBeNull();
    await advance(2000); // t=5.5 第2轮启动
    expect(wdEntries()).toHaveLength(4);
    expect(u.queryByDisplayValue(title)).toBeNull();
    await advance(3500); // t=9 第2轮 abort，进入重试间隔
    expect(wdEntries()).toHaveLength(4);
    await advance(2000); // t=11 第3轮启动
    expect(wdEntries()).toHaveLength(6);
    expect(u.queryByDisplayValue(title)).toBeNull();
    await advance(3500); // t=14.5 第3轮 abort：超预算决策点落搜索
    await act(async () => {});
    expect(wdEntries()).toHaveLength(6); // 恰 3 轮，第 4 轮未启动
    expect(u.queryByDisplayValue(title)).toBeTruthy();
    expect(u.queryByTestId("douban-open-loading")).toBeNull();
    await advance(10000);
    expect(wdEntries()).toHaveLength(6); // 超预算后不再增发
  });

  it("⑧ 审查：13源全超时挂死总等待20秒封顶，20秒内落搜索且之后不增发", async () => {
    const title = "十三源挂死预算片";
    const ns = Array.from({ length: 13 }, (_, i) => i + 1);
    await seed(ns.map((n) => src(n)), { "luna-source-health": fastHealth(ns) });
    rule = (u, init) => {
      if (u.includes("search_subjects")) return subjects(title);
      if (u.includes("wd=")) return hangUntilAbort(init); // 13 源全挂死，只等超时 abort
      return cmsBase(u);
    };
    const u = await renderHome(title);
    useFake();
    const wdBefore = wdEntries().length;
    const t0 = Date.now();
    await act(async () => { fireEvent.press(u.getByLabelText(title)); });
    await act(async () => {});
    // 点卡已进入等待（只转圈未瞬间落搜索）：挂死须等超时判定
    expect(wdEntries().length).toBeGreaterThan(wdBefore);
    expect(u.queryByTestId("douban-open-loading")).toBeTruthy();
    expect(u.queryByDisplayValue(title)).toBeNull();
    // 并发 6 + list 地板 3.5 秒：首波 6 源 3.5 秒 abort，排队
    // 7 源 remain<地板 gateSkipped 进可重试未知；轮启动
    // 0/5.5/11 秒，第 3 轮 14.5 秒耗尽落搜索。验收认总封顶：
    // 12 秒时仍在重试（旧 12 秒口径作废），20 秒内必须落搜索。
    for (let i = 0; i < 6; i++) await advance(2000); // 累计 t=12 秒
    expect(u.queryByDisplayValue(title)).toBeNull(); // 仍在第 3 轮
    await advance(2500); // t=14.5 秒第 3 轮耗尽
    expect(Date.now() - t0).toBeLessThanOrEqual(20000);
    expect(u.queryByDisplayValue(title)).toBeTruthy(); // 20 秒内已落搜索
    expect(u.queryByTestId("douban-open-loading")).toBeNull();
    const landedWd = wdEntries().length;
    await advance(10000);
    expect(wdEntries()).toHaveLength(landedWd); // 落态后不再增发重试
    expect(u.queryByDisplayValue(title)).toBeTruthy();
  });
});
