// QA 基线（2026-12-25，豆瓣四问题整批，变更单 CR-20261225-douban-four，
// 架构师定案）。只 QA 改用例，开发只改业务代码。断言即验收标准：
// ① 豆瓣加载自动重试：attempt 上限 2、首败保持 loading 不闪失败行、
//    间隔 500ms、二败才落失败行、手动重试开新一轮仍 ≤2、切标签/
//    卸载（abort）不重试、禁 nonce 自环（计数封顶）。
//    2026-12-26 退步4 分类器 isRetryableFetchError：超时/网络/408/
//    429/5xx 才重试；4xx/解析/形状/0条/abort 不重试直接落失败行，
//    双腿任一真故障不重试（D2/D5 已改新口径，细则见 ⑤ R4）。
//    退步5：4 秒有包含落包含、无包含进仅精确迟到窗口至 8 秒，
//    迟到包含丢弃，作废真 abort+新点卡 supersede（C3 已改，见 ⑤ R5）。
//    退步6：剥后查全源、原名只查有效默认源（缺席 ordered[0] 代查），
//    任务序=[剥后×N 按源序, 原名×默认] 共 N+1（T9/Q 已改，见 ⑤ R6）。
// ② 剥季数双查：stripSeasonSuffix 具名导出（第X季中文数字/括号/
//    Season N/S02/S2，只剥尾部；剥后空/<2/不变返回原名不双查）；
//    tier 恒以原标题判定（剥后名命中无后缀条目=tier1 立即进详情；
//    错季条目同 tier1 为已知取舍，显式钉预期）；原名任务恒在查
//    （英文尾数字误剥靠双查兜底）；剥后任务 allowFallback=false。
// ③ 预算保底：单源固定 3000 不切分、listCap=clamp(eff-1000,1500,2000)
//    （eff=3000 时 list 腿 2000、回落腿保底 ≥1000）、启动门 remain<2000
//    不启动计 unchecked（继续查找只查未查源）、任务队列按
//    (srcIdx,查询序) 交错、健康账每源每轮至多一次、settled 双查
//    并集按 id 去重落搜索复用不重查。
// ④ 封顶 4000+独立落态：默认 4000（null 复位 4000）；包含候选 4 秒
//    封顶采用、请求不响应 abort 也落态、迟到结果丢弃不抢页。
// 性能/CI 稳定（章程用例规范7条）：deferred gate 逐个放行、假时钟
// 推进预算/封顶、条件等待；无固定真实 sleep（仅 waitFor 超时上限与
// 健康落盘防抖的条件等待），mock 延迟不作排序依据（健康种子定序）。
// 健康账隔离：点卡类用例让最新上映失败（不记健康 ok），防污染断言。
// 2026-12-30 DNS 抖动容错 supersede：并发 4→6、单源预算 6000/
// list 地板 3500（启动门 remain<3500 gateSkipped 进可重试未知）、
// 轮窗口 8→6 秒、重试总封顶 12→20 秒、部分成功+可重试失败整轮
// 重试（健康账终局轮落账时点后移）。下述 T9/B/Q/F/E/R5c 已按新
// 口径更新，原意图（任务序/预算保底/健康恰一次/不抢页）不变。
// §14 审查整改裁定（2026-12-25）追加口径：全并行交错（排队剥后不
// 等同源原名）、不支持不跳过同源剩余任务、健康账终局合并唯一落账
// （success>unsupported>fail>不落账；证据不全/作废轮不落账；成功
// 清 unsupported 标）、listCap 边缘回落墙钟 [500,1000) 接受、strip
// 分隔符清理/循环剥/SEASON 大写/方括号。旧 H4「剥后不发」预期作废，
// 改 U4 新口径。U1/Q1/F1 对整改前代码为红（修前失败证据）。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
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
let vodSeq = 1000;
const vod = (name: string, extra: any = {}) => ({
  vod_id: extra.vod_id ?? ++vodSeq, vod_name: name, vod_pic: "",
  type_name: "电视剧", vod_year: 2024, vod_hits: 10,
  vod_play_url: "第1集$https://a.com/1.m3u8", ...extra,
});
/** 相关但标题不匹配条目（演员命中保相关性、不触发回落、tier=-1）；
 * 第四批 ac=list 全无图回落补图后须带海报才真不触发回落（无图
 * 回落计数见 T8b），否则任务计数/启动门用例被回落腿污染 */
const related = (wd: string) =>
  vod(`无关条目${++vodSeq}`, { vod_actor: wd, vod_pic: "https://img.example.com/related.jpg" });
const api = (n: number) => `https://s${n}.example.com/api`;
const src = (n: number, extra: any = {}) => ({ id: `s${n}`, name: `源${n}`, api: api(n), enabled: true, ...extra });
const fastHealth = (ns: number[]) =>
  Object.fromEntries(ns.map((n) => [api(n), { fails: 0, lastMs: n * 100, lastOkAt: Date.now() }]));

type Entry = { u: string; at: number; abortAt?: number };
let requested: Entry[] = [];
let rule: (u: string, init?: any) => any = () => res({ list: [], class: [] });

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: any) => void;
  const promise = new Promise<T>((r, j) => { resolve = r; reject = j; });
  return { promise, resolve, reject };
}
type Gate = ReturnType<typeof deferred<any>> & { key: string; done: boolean };
const gates: Gate[] = [];
const gate = (key: string) => {
  const g = deferred<any>() as Gate;
  g.key = key;
  g.done = false;
  gates.push(g);
  return g.promise;
};
const resolveGate = (g: Gate, v: any) => { if (!g.done) { g.done = true; g.resolve(v); } };
const hangRejecters: Array<(e: any) => void> = [];
const hangUntilAbort = (init?: any) =>
  new Promise((_resolve, reject) => {
    hangRejecters.push(reject); // afterEach 统一拒绝，防挂死请求占全局槽污染下一例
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
  // 健康精确断言隔离：前例 App 实例卸载后异步完成的落账会以 500ms
  // 防抖 persist 写旧健康快照（实测 H3 偶发被前例 ok 账覆盖），
  // 种健康账前先排空该窗口再写种子，防跨例污染
  const healthExtra = extra["luna-source-health"];
  if (healthExtra && Object.values(healthExtra).some((v: any) => v?.lastFailAt)) {
    await new Promise((r) => setTimeout(r, 550));
  }
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-video-sources", JSON.stringify(sources));
  for (const [k, v] of Object.entries(extra)) {
    await AsyncStorage.setItem(k, typeof v === "string" ? v : JSON.stringify(v));
  }
}
const doubanReqs = () => requested.filter((e) => e.u.includes("search_subjects"));
const doubanTagOf = (u: string) => decodeURIComponent(/tag=([^&]+)/.exec(u)?.[1] || "");
const wdEntries = () => requested.filter((e) => e.u.includes("wd="));
const wdOf = (u: string) => decodeURIComponent(/wd=([^&]+)/.exec(u)?.[1] || "");
const wdSourceOf = (u: string) => Number(/s(\d+)\.example/.exec(u)?.[1]);
const wdList = () => wdEntries().map((e) => `${wdSourceOf(e.u)}:${wdOf(e.u)}`);
const healthOf = async (a: string) => {
  const raw = await AsyncStorage.getItem("luna-source-health");
  return raw ? JSON.parse(raw)[a] : undefined;
};
/** §14 健康精确种子：fails=1/lastFailAt 固定，落账与否逐字段可判 */
const healthSeed = (ns: number[], fails = 1) => {
  const lastFailAt = Date.now() - 60000;
  const entry = (n: number) => ({
    fails, lastMs: n * 100, lastFailAt, lastOkAt: lastFailAt - 1000, unsupportedSearch: false,
  });
  return {
    seed: Object.fromEntries(ns.map((n) => [api(n), entry(n)])),
    entry, lastFailAt,
  };
};
/** 按 (源,wd) 找未放行 gate（并行实锤：同源两 wd gate 并存） */
const gateFor = (n: number, wd: string) =>
  gates.find((g) => !g.done && wdSourceOf(g.key) === n && wdOf(g.key) === wd);
const appHooks = () => require("../App") as any;
const FAIL_ROW = "加载失败，点击重试";

/** CMS 非 wd 请求：详情 ids 回一条；最新上映按 latestOk 成/败 */
const cmsBase = (latestOk: boolean) => (u: string) => {
  if (u.includes("ids=")) return res({ list: [vod("详情条目")] });
  if (!latestOk) throw new TypeError("Network request failed");
  return res({ list: [vod("首页最新片")], class: [] });
};
const subjects = (title: string, year = 2024) =>
  res({ subjects: [{ id: "d1", title, cover: "", url: "https://movie.douban.com/subject/1", year }] });

/** 渲染首页并等豆瓣卡上屏（wd 规则由调用方在 rule 里接管） */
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
const actFire = async (fn: () => any) => { await act(async () => { await fn(); }); };
/** 逐轮放行全部 gate（相关条目），直到落搜索页 */
async function drainToSearch(u: any, title: string) {
  for (let i = 0; i < 16; i++) {
    if (u.queryByDisplayValue(title)) return;
    const pending = gates.filter((g) => !g.done);
    if (pending.length === 0) { await act(async () => {}); continue; }
    await act(async () => {
      pending.forEach((g) => resolveGate(g, res({ list: [related(wdOf(g.key) || title)] })));
    });
  }
  await waitFor(() => u.getByDisplayValue(title), { timeout: 4000 });
}

beforeEach(() => {
  __setSearchDebounceMsForTest(0);
  requested = [];
  gates.length = 0;
  rule = (u) => (u.includes("search_subjects") ? res({ subjects: [] }) : cmsBase(true)(u));
  setProxyBases("", "");
  (globalThis as any).fetch = mockFetch;
  mockFetch.mockClear();
});
afterEach(async () => {
  // 先切默认规则再排空：放行 gate 后 worker 会启动后续任务，
  // 新请求须立即落定，防挂死占全局槽污染下一例（跨例槽泄漏实测）
  rule = (u) => (u.includes("search_subjects") ? res({ subjects: [] }) : cmsBase(true)(u));
  for (let i = 0; i < 8; i++) {
    gates.forEach((g) => resolveGate(g, res({ list: [] })));
    hangRejecters.splice(0).forEach((r) => r(Object.assign(new Error("aborted"), { name: "AbortError" })));
    await act(async () => {});
    if (gates.every((g) => g.done) && hangRejecters.length === 0) break;
  }
  jest.useRealTimers();
  __setSearchDebounceMsForTest(500);
  appHooks().__setDoubanDeadlineMsForTest?.(null);
  setProxyBases("", "");
  await act(async () => { cleanup(); });
});

// ================= ① 豆瓣加载自动重试 =================
describe("① 豆瓣加载自动重试（上限2/500ms/首败不闪失败行）", () => {
  it("D1 首败抛错：保持 loading 无失败行，500ms 后自动重试成功上屏，计数=2", async () => {
    await seed([src(1)]);
    let calls = 0;
    rule = (u) => {
      if (u.includes("search_subjects")) {
        calls += 1;
        return calls === 1 ? gate(u) : subjects("重试成功片");
      }
      return cmsBase(true)(u);
    };
    const u = await render(<App />);
    await waitFor(() => expect(doubanReqs()).toHaveLength(1), { timeout: 6000 });
    useFake();
    await act(async () => { resolveGate(gates[0], res({}, 503)); });
    // 首败后：无失败行闪现、未到 500ms 不重试
    expect(u.queryByText(FAIL_ROW)).toBeNull();
    await advance(499);
    expect(doubanReqs()).toHaveLength(1);
    expect(u.queryByText(FAIL_ROW)).toBeNull();
    await advance(1);
    expect(doubanReqs()).toHaveLength(2);
    await act(async () => {});
    expect(u.queryByText("重试成功片")).toBeTruthy();
    expect(u.queryByText(FAIL_ROW)).toBeNull();
  });

  it("D2 首败 0 条：真故障不重试直接落失败行，计数=1（退步4）", async () => {
    await seed([src(1)]);
    let calls = 0;
    rule = (u) => {
      if (u.includes("search_subjects")) {
        calls += 1;
        return calls === 1 ? gate(u) : subjects("零条重试片");
      }
      return cmsBase(true)(u);
    };
    const u = await render(<App />);
    await waitFor(() => expect(doubanReqs()).toHaveLength(1), { timeout: 6000 });
    useFake();
    await act(async () => { resolveGate(gates[0], res({ subjects: [] })); });
    await act(async () => {});
    expect(u.queryByText(FAIL_ROW)).toBeTruthy(); // 直接落失败，不等重试
    await advance(5000);
    expect(doubanReqs()).toHaveLength(1);
    expect(u.queryByText("零条重试片")).toBeNull();
  });

  it("D3 两败才落失败行且计数封顶2（禁 nonce 自环）；手动重试开新一轮仍 ≤2 并成功", async () => {
    await seed([src(1)]);
    let calls = 0;
    rule = (u) => {
      if (u.includes("search_subjects")) {
        calls += 1;
        return calls === 1 ? gate(u) : calls <= 3 ? res({}, 503) : subjects("手动重试片");
      }
      return cmsBase(true)(u);
    };
    const u = await render(<App />);
    await waitFor(() => expect(doubanReqs()).toHaveLength(1), { timeout: 6000 });
    useFake();
    await act(async () => { resolveGate(gates[0], res({}, 503)); });
    await advance(500);
    expect(doubanReqs()).toHaveLength(2);
    await act(async () => {});
    expect(u.queryByText(FAIL_ROW)).toBeTruthy(); // 二败才出现
    await advance(10000);
    expect(doubanReqs()).toHaveLength(2); // 不自环
    await actFire(() => fireEvent.press(u.getByText(FAIL_ROW)));
    await act(async () => {});
    expect(doubanReqs()).toHaveLength(3); // 手动重试新一轮首发
    expect(u.queryByText(FAIL_ROW)).toBeNull(); // 新一轮首败不闪失败行
    await advance(500);
    expect(doubanReqs()).toHaveLength(4);
    await act(async () => {});
    expect(u.queryByText("手动重试片")).toBeTruthy();
  });

  it("D4 首载成功零重试：计数=1，推进 5 秒不增发", async () => {
    await seed([src(1)]);
    rule = (u) => (u.includes("search_subjects") ? subjects("首载成功片") : cmsBase(true)(u));
    const u = await renderHome("首载成功片");
    useFake();
    await advance(5000);
    expect(doubanReqs()).toHaveLength(1);
    expect(u.queryByText("首载成功片")).toBeTruthy();
  });

  it("D5 冷门标签 0 条：不重试计数=1 落失败行，不循环（退步4）", async () => {
    await seed([src(1)]);
    let calls = 0;
    rule = (u) => {
      if (u.includes("search_subjects")) {
        calls += 1;
        return calls === 1 ? gate(u) : res({ subjects: [] });
      }
      return cmsBase(true)(u);
    };
    const u = await render(<App />);
    await waitFor(() => expect(doubanReqs()).toHaveLength(1), { timeout: 6000 });
    useFake();
    await act(async () => { resolveGate(gates[0], res({ subjects: [] })); });
    await act(async () => {});
    expect(u.queryByText(FAIL_ROW)).toBeTruthy();
    await advance(10000);
    expect(doubanReqs()).toHaveLength(1);
  });

  it("D6 重试等待期切类型：旧重试不发、迟到不写，新类型正常加载（B3-30 经设置切换）", async () => {
    // 两类型标签表都含热门：切类型只换 type 不换 tag，避免 type/tag
    // 两段式纠正的中间请求干扰「旧重试作废」判定（中间请求另见报告观察项）
    await seed([src(1)], {
      "luna-douban-movie-tags": ["热门", "最新"],
      "luna-douban-tv-tags": ["热门", "最新"],
    });
    const calls: Record<string, number> = {};
    rule = (u) => {
      if (u.includes("search_subjects")) {
        const key = `${/type=([^&]+)/.exec(u)?.[1]}:${doubanTagOf(u)}`;
        calls[key] = (calls[key] || 0) + 1;
        if (key === "tv:热门") return res({}, 503);
        return subjects("热门标签片");
      }
      return cmsBase(true)(u);
    };
    const u = await renderHome("热门标签片");
    useFake();
    // B3-30 首页标签行已删：经 我的→推荐与过滤 切电视剧
    await actFire(() => fireEvent.press(u.getByLabelText("我的")));
    await actFire(() => fireEvent.press(u.getByText("推荐与过滤")));
    await actFire(() => fireEvent.press(u.getByLabelText("电视剧")));
    await act(async () => {});
    expect(calls["tv:热门"]).toBe(1);
    expect(u.queryByText(FAIL_ROW)).toBeNull(); // 首败保持 loading
    await advance(250); // 重试等待期中途切回电影
    await actFire(() => fireEvent.press(u.getByLabelText("电影")));
    await act(async () => {});
    await advance(2000);
    await actFire(() => fireEvent.press(u.getByLabelText("首页")));
    await act(async () => {});
    expect(calls["tv:热门"]).toBe(1); // 旧重试被作废
    expect(calls["movie:热门"]).toBe(2);
    expect(u.queryByText("热门标签片")).toBeTruthy();
    expect(u.queryByText(FAIL_ROW)).toBeNull();
  });

  it("D7a 重试等待期卸载：旧重试不发、不写状态", async () => {
    await seed([src(1)]);
    let calls = 0;
    rule = (u) => {
      if (u.includes("search_subjects")) {
        calls += 1;
        return calls === 1 ? res({}, 503) : subjects("不应出现片");
      }
      return cmsBase(true)(u);
    };
    const u = await render(<App />);
    await waitFor(() => expect(doubanReqs()).toHaveLength(1), { timeout: 6000 });
    useFake();
    await advance(250);
    expect(u.queryByText(FAIL_ROW)).toBeNull();
    await act(async () => { u.unmount(); });
    await advance(5000);
    expect(doubanReqs()).toHaveLength(1);
  });

  it("D7b 重试等待期关推荐：旧重试不发、失败行不现；重开推荐新一轮正常加载", async () => {
    await seed([src(1)]);
    let calls = 0;
    rule = (u) => {
      if (u.includes("search_subjects")) {
        calls += 1;
        return calls === 1 ? res({}, 503) : subjects("重开推荐片");
      }
      return cmsBase(true)(u);
    };
    const u = await render(<App />);
    await waitFor(() => expect(doubanReqs()).toHaveLength(1), { timeout: 6000 });
    useFake();
    await advance(250); // 重试等待期中途（500ms 未到）
    expect(u.queryByText(FAIL_ROW)).toBeNull();
    // 整 App 导航关推荐：我的 → 推荐与过滤 → 启用豆瓣热门推荐
    await actFire(() => fireEvent.press(u.getByLabelText("我的")));
    await actFire(() => fireEvent.press(u.getByText("推荐与过滤")));
    await actFire(() => fireEvent.press(u.getAllByLabelText("启用豆瓣热门推荐")[0]));
    await advance(5000); // 旧重试窗口早过
    expect(doubanReqs()).toHaveLength(1); // 旧重试被作废，未发
    expect(u.queryByText(FAIL_ROW)).toBeNull();
    // 重开推荐：新一轮正常加载上屏
    await actFire(() => fireEvent.press(u.getAllByLabelText("启用豆瓣热门推荐")[0]));
    await act(async () => {});
    expect(doubanReqs()).toHaveLength(2);
    await actFire(() => fireEvent.press(u.getByLabelText("首页")));
    await act(async () => {});
    expect(u.queryByText("重开推荐片")).toBeTruthy();
    expect(u.queryByText(FAIL_ROW)).toBeNull();
  });
});

// ================= ② stripSeasonSuffix 纯函数 =================
describe("② stripSeasonSuffix 剥季数后缀（只剥尾部/守卫）", () => {
  const strip = () => appHooks().stripSeasonSuffix;
  const cases: Array<[string, string]> = [
    ["家族计划 第二季", "家族计划"],
    ["家族计划第2季", "家族计划"],
    ["某某传 第十二季", "某某传"],
    ["某某传（第二季）", "某某传"],
    ["Family Plan Season 2", "Family Plan"],
    ["Family Plan Season2", "Family Plan"],
    ["家族计划 S02", "家族计划"],
    ["家族计划S2", "家族计划"],
    ["Family Plan S02", "Family Plan"],
    ["某某传", "某某传"], // 无后缀不变
    ["第二季", "第二季"], // 剥后为空→原名
    ["某 第二季", "某 第二季"], // 剥后 <2 字→原名
    ["A Season 2", "A Season 2"], // 剥后 <2 字→原名
    ["某某传 第二季 外传", "某某传 第二季 外传"], // 只剥尾部
    ["某某传S", "某某传S"], // 无数字不剥
    // §14.4 必覆盖：分隔符残留清理（剥后 wd 干净）
    ["某某传 - 第二季", "某某传"],
    ["某某传—第二季", "某某传"],
    ["某某传：第二季", "某某传"],
    ["某某传:第二季", "某某传"],
    ["某某传·第二季", "某某传"],
    ["某某传・第二季", "某某传"],
    ["某某传|第二季", "某某传"],
    ["某某传/第二季", "某某传"],
    // §14.4 必覆盖：重复尾缀循环剥至稳定（每轮 <2 字守卫，剥不动停）
    ["某某传 第二季 第二季", "某某传"],
    ["某某传 第二季 S02", "某某传"],
    ["某 第二季 第二季", "某 第二季"], // 再剥剩 <2 字，停在上一轮
    // §14.4 必覆盖：SEASON 全大写 / 方括号包裹 / 百位中文数字
    ["Family Plan SEASON 2", "Family Plan"],
    ["某某传【第二季】", "某某传"],
    ["某某传[第二季]", "某某传"],
    ["某某传 第一百季", "某某传"],
    // §14.4 明确不覆盖：钉死退化单查（返回原名，不算缺陷）
    ["某某传 第２季", "某某传 第２季"], // 全角数字
    ["某某传 S02E01", "某某传 S02E01"], // 集数尾缀
    ["第二季 某某传", "第二季 某某传"], // 季数前缀
    ["某某传 第二季（上）", "某某传 第二季（上）"],
    ["某某传 第二季 上", "某某传 第二季 上"],
    ["某某传 第二季！", "某某传 第二季！"], // 尾随标点
    ["某某传 第 2 季", "某某传 第 2 季"], // 字间空格
    ["某某传 第两季", "某某传 第两季"],
    ["某某传 第零季", "某某传 第零季"],
    ["FamilyPlanS2", "FamilyPlanS2"], // 英文紧贴防型号误剥
    ["Model S02", "Model"], // 纯英文尾数字型号名误剥已知，原名同查兜底（T7）
  ];
  it("S0 stripSeasonSuffix 具名导出为函数", () => {
    expect(typeof strip()).toBe("function");
  });
  cases.forEach(([input, expected]) => {
    it(`S 剥后缀「${input}」→「${expected}」`, () => {
      expect(typeof strip()).toBe("function");
      expect(strip()(input)).toBe(expected);
    });
  });
});

// ================= ② 双查集成 =================
describe("② 点卡双查（原名+剥后名/tier 原标题判定）", () => {
  it("T1 原名查空、剥后名命中无后缀条目 tier1 进详情；双 wd 都发", async () => {
    await seed([src(1)]);
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects("家族计划 第二季");
      if (u.includes("wd=")) {
        return wdOf(u) === "家族计划"
          ? res({ list: [vod("家族计划")] })
          : res({ list: [related(wdOf(u))] });
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome("家族计划 第二季");
    await fireEvent.press(u.getByLabelText("家族计划 第二季"));
    await waitFor(() => u.getByText("立即播放"), { timeout: 3000 });
    expect(wdList()).toContain("1:家族计划 第二季");
    expect(wdList()).toContain("1:家族计划");
    expect(u.getAllByText("家族计划").length).toBeGreaterThan(0);
  });

  it("T2 错季显式预期：剥后名查回第一季同 tier1 进详情（已知取舍钉死）", async () => {
    await seed([src(1)]);
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects("家族计划 第二季");
      if (u.includes("wd=")) {
        return wdOf(u) === "家族计划"
          ? res({ list: [vod("家族计划第一季")] })
          : res({ list: [related(wdOf(u))] });
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome("家族计划 第二季");
    await fireEvent.press(u.getByLabelText("家族计划 第二季"));
    await waitFor(() => u.getByText("立即播放"), { timeout: 3000 });
    expect(u.getAllByText("家族计划第一季").length).toBeGreaterThan(0);
  });

  it("T3 S02 形态匹配层同步：原名查回「第二季」条目 tier1 进详情", async () => {
    await seed([src(1)]);
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects("家族计划 S02");
      if (u.includes("wd=")) {
        return wdOf(u) === "家族计划 S02"
          ? res({ list: [vod("家族计划第二季")] })
          : res({ list: [related(wdOf(u))] });
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome("家族计划 S02");
    await fireEvent.press(u.getByLabelText("家族计划 S02"));
    await waitFor(() => u.getByText("立即播放"), { timeout: 3000 });
    expect(wdList()).toContain("1:家族计划");
  });

  it("T4 原名 tier0 精确命中不等待剥后任务（剥后 gate 挂死也进详情）", async () => {
    await seed([src(1)]);
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects("家族计划 第二季");
      if (u.includes("wd=")) {
        return wdOf(u) === "家族计划" ? gate(u) : res({ list: [vod("家族计划 第二季")] });
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome("家族计划 第二季");
    await fireEvent.press(u.getByLabelText("家族计划 第二季"));
    await waitFor(() => u.getByText("立即播放"), { timeout: 3000 });
    expect(u.queryByTestId("douban-open-loading")).toBeNull();
  });

  it("T5 无后缀标题退化单查：每源只发原名 1 次", async () => {
    await seed([src(1), src(2)], { "luna-source-health": fastHealth([1, 2]) });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects("某某传");
      if (u.includes("wd=")) return res({ list: [related(wdOf(u))] });
      return cmsBase(false)(u);
    };
    const u = await renderHome("某某传");
    await fireEvent.press(u.getByLabelText("某某传"));
    await waitFor(() => u.getByDisplayValue("某某传"), { timeout: 6000 });
    expect(wdList().sort()).toEqual(["1:某某传", "2:某某传"]);
  });

  it("T6 剥后 <2 字不双查：只发原名", async () => {
    await seed([src(1)]);
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects("某 第二季");
      if (u.includes("wd=")) return res({ list: [related(wdOf(u))] });
      return cmsBase(false)(u);
    };
    const u = await renderHome("某 第二季");
    await fireEvent.press(u.getByLabelText("某 第二季"));
    await waitFor(() => u.getByDisplayValue("某 第二季"), { timeout: 6000 });
    expect(wdList()).toEqual(["1:某 第二季"]);
  });

  it("T7 英文尾数字误剥兜底：原名任务仍在查且 tier0 命中进详情", async () => {
    await seed([src(1)]);
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects("Model S02");
      if (u.includes("wd=")) {
        return wdOf(u) === "Model S02"
          ? res({ list: [vod("Model S02")] })
          : res({ list: [related(wdOf(u))] });
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome("Model S02");
    await fireEvent.press(u.getByLabelText("Model S02"));
    await waitFor(() => u.getByText("立即播放"), { timeout: 3000 });
    expect(wdList()).toContain("1:Model S02");
    expect(wdList()).toContain("1:Model");
  });

  it("T8 剥后任务 allowFallback=false：空 list 不发 videolist；原名任务回落照常", async () => {
    await seed([src(1)]);
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects("家族计划 第二季");
      if (u.includes("wd=")) return res({ list: [] });
      return cmsBase(false)(u);
    };
    const u = await renderHome("家族计划 第二季");
    await fireEvent.press(u.getByLabelText("家族计划 第二季"));
    await waitFor(() => u.getByDisplayValue("家族计划 第二季"), { timeout: 6000 });
    const videolistWd = wdEntries().filter((e) => e.u.includes("ac=videolist")).map((e) => wdOf(e.u));
    expect(videolistWd).toEqual(["家族计划 第二季"]);
    expect(wdList()).toContain("1:家族计划");
  });

  it("T8b 第四批 ac=list 全无图回落补图：原名任务多发1次videolist、剥后不发", async () => {
    await seed([src(1)]);
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects("家族计划 第二季");
      if (u.includes("ac=videolist") && u.includes("wd=")) {
        return res({ list: [vod("无图相关片", { vod_id: 4242, vod_actor: wdOf(u), vod_pic: "https://img.example.com/fill.jpg" })] });
      }
      if (u.includes("wd=")) {
        // ac=list 相关条目全无图（pic/thumb 皆空）
        return res({ list: [vod("无图相关片", { vod_id: 4242, vod_actor: wdOf(u), vod_pic: "" })] });
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome("家族计划 第二季");
    await fireEvent.press(u.getByLabelText("家族计划 第二季"));
    await waitFor(() => u.getByDisplayValue("家族计划 第二季"), { timeout: 6000 });
    // 剥后 ac=list 1 次（allowFallback=false 不补图）+ 原名
    // ac=list 1 次 + 原名 videolist 回落 1 次 = 3 次 wd 请求
    expect(wdEntries()).toHaveLength(3);
    const videolistWd = wdEntries().filter((e) => e.u.includes("ac=videolist")).map((e) => wdOf(e.u));
    expect(videolistWd).toEqual(["家族计划 第二季"]);
  });

  it("T9 任务队列剥后优先：并发6首批5=源1-4剥后+原名ordered[0]（退步6 N+1）", async () => {
    await seed([src(1), src(2), src(3), src(4)], { "luna-source-health": fastHealth([1, 2, 3, 4]) });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects("家族计划 第二季");
      if (u.includes("wd=")) return gate(u);
      return cmsBase(false)(u);
    };
    const u = await renderHome("家族计划 第二季");
    await fireEvent.press(u.getByLabelText("家族计划 第二季"));
    await waitFor(() => expect(wdEntries().length).toBe(5), { timeout: 6000 });
    await act(async () => {});
    // 并发 6：剥后 4 + 原名（仅 ordered[0]=源1）共 N+1=5 同轮启动，
    // 非默认源无原名任务，任务序仍剥后优先、原名排尾
    expect(wdEntries()).toHaveLength(5);
    expect(wdList()).toEqual(["1:家族计划", "2:家族计划", "3:家族计划", "4:家族计划", "1:家族计划 第二季"]);
    expect(u.queryByTestId("douban-open-loading")).toBeTruthy();
    await act(async () => { resolveGate(gates[0], res({ list: [related("家族计划")] })); });
    await act(async () => {});
    expect(wdEntries()).toHaveLength(5); // 放行不增发
  });
});

// ================= ③ 预算保底/启动门/记账 =================
describe("③ 单源预算保底与启动门", () => {
  it("B1 单源6000+list地板3500：list 腿 3499ms 不 abort、3500ms abort，重试耗尽落搜索", async () => {
    await seed([src(1)]);
    rule = (u, init) => {
      if (u.includes("search_subjects")) return subjects("预算保底片");
      if (u.includes("wd=")) return hangUntilAbort(init);
      return cmsBase(false)(u);
    };
    const u = await renderHome("预算保底片");
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText("预算保底片")));
    await act(async () => {});
    expect(wdEntries()).toHaveLength(1);
    const entry = wdEntries()[0];
    await advance(3499);
    expect(entry.abortAt).toBeUndefined();
    await advance(1);
    expect(entry.abortAt).toBeDefined();
    expect(entry.abortAt! - entry.at).toBe(3500); // 地板不被阶段剩余切碎
    await act(async () => {});
    // 超时属可重试失败：间隔 2 秒整轮重试；轮启动 0/5.5/11 秒，
    // 第 3 轮 14.5 秒 abort 后下一轮须留完整 6 秒轮窗口
    // （14.5+2+6>20 总封顶）不得启动，落搜索且零增发
    expect(u.queryByDisplayValue("预算保底片")).toBeNull();
    for (let i = 0; i < 2; i++) {
      await advance(2000); // 重试间隔
      await advance(3500); // 本轮 list 地板 abort
      await act(async () => {});
    }
    expect(u.queryByDisplayValue("预算保底片")).toBeTruthy();
    expect(wdEntries()).toHaveLength(3); // 恰 3 轮
    await advance(10000);
    expect(wdEntries()).toHaveLength(3); // 落态零增发
  });

  it("B2 list 占满近地板3500回落：回落腿预算2501ms≥1000（单源6000不被切分饿死）", async () => {
    await seed([src(1)]);
    rule = (u, init) => {
      if (u.includes("search_subjects")) return subjects("回落保底片");
      if (u.includes("ac=videolist") && u.includes("wd=")) return hangUntilAbort(init);
      if (u.includes("wd=")) return gate(u);
      return cmsBase(false)(u);
    };
    const u = await renderHome("回落保底片");
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText("回落保底片")));
    await act(async () => {});
    await advance(3499); // list 占满近地板
    await act(async () => { resolveGate(gates[0], res({ list: [] })); });
    await act(async () => {});
    const fallback = wdEntries().find((e) => e.u.includes("ac=videolist"));
    expect(fallback).toBeTruthy();
    await advance(2500);
    expect(fallback!.abortAt).toBeUndefined();
    await advance(1); // 单源 6000 预算满 abort
    expect(fallback!.abortAt).toBeDefined();
    expect(fallback!.abortAt! - fallback!.at).toBe(2501);
    expect(fallback!.abortAt! - fallback!.at).toBeGreaterThanOrEqual(1000);
  });

  it("B3 启动门：remain<3500后排源gateSkipped进重试轮真查后落搜索无部分态", async () => {
    await seed([1, 2, 3, 4, 5, 6, 7, 8].map((n) => src(n)), {
      "luna-source-health": fastHealth([1, 2, 3, 4, 5, 6, 7, 8]),
    });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects("启动门片");
      if (u.includes("wd=")) return gate(u);
      return cmsBase(false)(u);
    };
    const u = await renderHome("启动门片");
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText("启动门片")));
    await act(async () => {});
    expect(wdEntries()).toHaveLength(6); // 并发 6，源7/8 排队
    await advance(2501); // 轮窗口 remain=3499<地板3500
    await act(async () => {
      gates.filter((g) => !g.done).forEach((g) => resolveGate(g, res({ list: [related("启动门片")] })));
    });
    await act(async () => {});
    // 启动门：源7/8 本轮零请求（gateSkipped=可重试未知），
    // 不下完整结论、保持转圈等整轮重试，不落搜索
    expect(new Set(wdEntries().map((e) => wdSourceOf(e.u)))).toEqual(new Set([1, 2, 3, 4, 5, 6]));
    expect(u.queryByDisplayValue("启动门片")).toBeNull();
    await advance(2000); // 间隔后重试轮：首波 6 源重查
    expect(wdEntries()).toHaveLength(12);
    await act(async () => {
      gates.filter((g) => !g.done).forEach((g) => resolveGate(g, res({ list: [related("启动门片")] })));
    });
    await act(async () => {});
    // 重试轮 remain 充足：源7/8 被真正发出（不永久丢弃）
    expect(new Set(wdEntries().map((e) => wdSourceOf(e.u)))).toEqual(new Set([1, 2, 3, 4, 5, 6, 7, 8]));
    await act(async () => {
      gates.filter((g) => !g.done).forEach((g) => resolveGate(g, res({ list: [related("启动门片")] })));
    });
    await act(async () => {});
    // 全源真查完落搜索：unchecked=0，无部分态/继续查找
    expect(u.queryByDisplayValue("启动门片")).toBeTruthy();
    expect(u.queryByText(/部分源未查完/)).toBeNull();
    expect(u.queryByText("继续查找")).toBeNull();
  });
});

describe("③ 健康账每源一次/settled 合并", () => {
  it("H1 双查一成一败：终局只记 ok，fails 恰清零/unsupportedSearch 恰假/lastFailAt 不变", async () => {
    const hs = healthSeed([1]);
    await seed([src(1)], { "luna-source-health": hs.seed });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects("家族计划 第二季");
      if (u.includes("wd=")) {
        return wdOf(u) === "家族计划" ? res({ list: [related("家族计划")] }) : res({}, 500);
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome("家族计划 第二季");
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText("家族计划 第二季")));
    await act(async () => {});
    expect(u.queryByDisplayValue("家族计划 第二季")).toBeTruthy(); // 终局已落搜索
    expect(wdList()).toContain("1:家族计划");
    await advance(600); // 健康落盘防抖 500ms 窗口过后读账
    const h = await healthOf(api(1));
    expect(h.fails).toBe(0);
    expect(h.unsupportedSearch).toBe(false);
    expect(h.lastFailAt).toBe(hs.lastFailAt);
  });

  it("H2 双查双败且他源成功：该源 fails 恰 +1（不双记），他源恰清零", async () => {
    const hs = healthSeed([1, 2]);
    await seed([src(1), src(2)], { "luna-source-health": hs.seed });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects("家族计划 第二季");
      if (u.includes("wd=")) {
        return wdSourceOf(u) === 1 ? res({}, 500) : res({ list: [related(wdOf(u))] });
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome("家族计划 第二季");
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText("家族计划 第二季")));
    await act(async () => {});
    // 部分成功+可重试失败（500）整轮重试：健康账终局轮才落账，
    // 时点后移但恰一次；3 次重试间隔走完才落搜索
    expect(u.queryByDisplayValue("家族计划 第二季")).toBeNull();
    await advance(6000);
    await act(async () => {});
    expect(u.queryByDisplayValue("家族计划 第二季")).toBeTruthy();
    expect(wdList()).toContain("2:家族计划"); // 双查上下文（修前红）
    await advance(600);
    const h1 = await healthOf(api(1));
    expect(h1.fails).toBe(2); // 种子 1 + 恰 1
    expect(h1.unsupportedSearch).toBe(false);
    expect(h1.lastFailAt).toBeGreaterThan(hs.lastFailAt);
    const h2 = await healthOf(api(2));
    expect(h2.fails).toBe(0);
    expect(h2.unsupportedSearch).toBe(false);
    expect(h2.lastFailAt).toBe(hs.lastFailAt);
  });

  it("H3 全源双查全败：不批量熔断，健康账与种子快照逐字段不变", async () => {
    const hs = healthSeed([1, 2]);
    await seed([src(1), src(2)], { "luna-source-health": hs.seed });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects("家族计划 第二季");
      if (u.includes("wd=")) return res({}, 500);
      return cmsBase(false)(u);
    };
    const u = await renderHome("家族计划 第二季");
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText("家族计划 第二季")));
    await act(async () => {});
    // 2026-12-29 自动重试：全源 500 属可重试失败，全败不再立即
    // 落搜索，间隔 2 秒重跑共 4 轮，耗尽才落搜索、落账时点后移；
    // 先走完 3 次重试等终局落搜索页，再等健康落盘防抖窗口读账；
    // 禁以「storage 非空」为等待条件（种子已使其恒真，§14.5）
    expect(u.queryByDisplayValue("家族计划 第二季")).toBeNull();
    await advance(2000);
    await advance(2000);
    await advance(2000);
    await act(async () => {});
    expect(u.queryByDisplayValue("家族计划 第二季")).toBeTruthy();
    expect(wdList()).toContain("1:家族计划");
    expect(wdList()).toContain("2:家族计划");
    await advance(600);
    expect(await healthOf(api(1))).toEqual(hs.entry(1));
    expect(await healthOf(api(2))).toEqual(hs.entry(2));
  });


  it("H5 无命中落搜索复用 settled 双查并集去重：不重查、无部分态", async () => {
    await seed([src(1), src(2)], { "luna-source-health": fastHealth([1, 2]) });
    const dup = vod("并集甲", { vod_id: 555, vod_actor: "家族计划 第二季" });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects("家族计划 第二季");
      if (u.includes("wd=")) {
        if (wdSourceOf(u) === 1 && wdOf(u) === "家族计划 第二季") return res({ list: [dup] });
        if (wdSourceOf(u) === 1) return res({ list: [{ ...dup, vod_actor: "家族计划" }, vod("并集乙", { vod_actor: "家族计划" })] });
        return res({ list: [related(wdOf(u))] });
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome("家族计划 第二季");
    await fireEvent.press(u.getByLabelText("家族计划 第二季"));
    await waitFor(() => u.getByDisplayValue("家族计划 第二季"), { timeout: 6000 });
    await waitFor(() => u.getByText("并集乙"), { timeout: 3000 }); // 剥后任务结果进 settled
    expect(u.getAllByText("并集甲")).toHaveLength(1); // 同源同条目去重
    expect(u.queryByText(/部分源未查完/)).toBeNull(); // unchecked=0
    const count = wdEntries().length;
    await act(async () => {});
    expect(wdEntries()).toHaveLength(count); // 落搜索不重查
  });
});

// ================= ④ 封顶 4000+独立落态 =================
describe("④ 封顶 4000 与独立落态", () => {
  it("C1 默认封顶 4000，注入后 null 复位回 4000", () => {
    const hooks = appHooks();
    expect(hooks.__getDoubanDeadlineMsForTest()).toBe(4000);
    hooks.__setDoubanDeadlineMsForTest(1234);
    expect(hooks.__getDoubanDeadlineMsForTest()).toBe(1234);
    hooks.__setDoubanDeadlineMsForTest(null);
    expect(hooks.__getDoubanDeadlineMsForTest()).toBe(4000);
  });

  it("C2 8 源全慢+包含候选：3999ms 不落、4000ms 封顶采用包含候选进详情", async () => {
    await seed([1, 2, 3, 4, 5, 6, 7, 8].map((n) => src(n)), {
      "luna-source-health": fastHealth([1, 2, 3, 4, 5, 6, 7, 8]),
    });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects("家族计划 第二季");
      if (u.includes("wd=")) {
        // 退步6 任务序=[剥后×8, 原名×默认]，原名排尾第9、并发4
        // 且其余剥后挂死时 4 秒内启动不了；包含候选须由首波剥后
        // 任务返回，场景才成立（旧场景候选挂原名任务永不到达）
        if (wdSourceOf(u) === 1 && wdOf(u) === "家族计划") {
          return res({ list: [vod("家族计划外传", { vod_id: 9101 })] }); // tier2 包含候选
        }
        return gate(u); // 其余挂死（不响应 abort）
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome("家族计划 第二季");
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText("家族计划 第二季")));
    await act(async () => {});
    await advance(3999);
    expect(wdList()).not.toContain("1:家族计划 第二季"); // 原名排尾未启动
    expect(u.queryByText("立即播放")).toBeNull();
    await advance(1);
    await act(async () => {});
    expect(u.queryByText("立即播放")).toBeTruthy();
    // B3-18 元信息锁定首开（豆瓣标题），候选身份以详情 enrich 的 ids 证明采用外传
    expect(u.getAllByText("家族计划 第二季").length).toBeGreaterThan(0);
    expect(u.queryByText("家族计划外传")).toBeNull();
    expect(requested.some((e) => e.u.includes("ids=9101"))).toBe(true);
    expect(u.queryByTestId("douban-open-loading")).toBeNull();
  });

  it("C3 无包含4秒进迟到精确窗口：不落搜索，迟到精确直达详情（退步5）", async () => {
    await seed([src(1), src(2)], { "luna-source-health": fastHealth([1, 2]) });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects("家族计划 第二季");
      if (u.includes("wd=")) {
        if (wdSourceOf(u) === 1) return res({ list: [related(wdOf(u))] });
        return gate(u); // 源2 剥后任务挂死
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome("家族计划 第二季");
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText("家族计划 第二季")));
    await act(async () => {});
    await advance(3999);
    expect(u.queryByDisplayValue("家族计划 第二季")).toBeNull();
    await advance(1); // 4 秒：无包含候选，进仅精确迟到窗口，不落搜索
    await act(async () => {});
    expect(u.queryByDisplayValue("家族计划 第二季")).toBeNull();
    expect(u.queryByText("立即播放")).toBeNull();
    // 窗口内（8 秒前）迟到精确命中直达详情
    await advance(1000);
    await act(async () => {
      gates.forEach((g) => resolveGate(g, res({ list: [vod("家族计划 第二季")] })));
    });
    await act(async () => {});
    expect(u.queryByText("立即播放")).toBeTruthy();
    expect(u.queryByDisplayValue("家族计划 第二季")).toBeNull();
  });

  it("C4 包含候选年份不一致排除（双查同候选也不采用）落搜索", async () => {
    await seed([src(1)]);
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects("家族计划 第二季", 2024);
      if (u.includes("wd=")) return res({ list: [vod("家族计划外传", { vod_year: 2020 })] });
      return cmsBase(false)(u);
    };
    const u = await renderHome("家族计划 第二季");
    await fireEvent.press(u.getByLabelText("家族计划 第二季"));
    await waitFor(() => u.getByDisplayValue("家族计划 第二季"), { timeout: 6000 });
    expect(u.queryByText("立即播放")).toBeNull();
    expect(wdList()).toContain("1:家族计划");
  });

  it("C5 包含候选原名优先于剥后（同源同 tier 不按 lenDiff 抢）", async () => {
    await seed([src(1)]);
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects("家族计划 第二季");
      if (u.includes("wd=")) {
        return wdOf(u) === "家族计划"
          ? res({ list: [vod("家族计划外传", { vod_id: 9101 })] }) // 更短
          : res({ list: [vod("家族计划特别篇", { vod_id: 9102 })] }); // 原名候选
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome("家族计划 第二季");
    await fireEvent.press(u.getByLabelText("家族计划 第二季"));
    await waitFor(() => u.getByText("立即播放"), { timeout: 3000 });
    // B3-18 标题锁定豆瓣首开；原名候选优先以 enrich ids=9102（特别篇）证明，未采用外传 9101
    expect(u.getAllByText("家族计划 第二季").length).toBeGreaterThan(0);
    expect(requested.some((e) => e.u.includes("ids=9102"))).toBe(true);
    expect(requested.some((e) => e.u.includes("ids=9101"))).toBe(false);
    expect(wdList()).toContain("1:家族计划");
  });
});

// ================= 代次作废/防重入 =================
describe("代次作废与防重入（双查迟到不抢页）", () => {
  it("G1 匹配中切 tab：双查迟到精确命中不打开详情", async () => {
    await seed([src(1)]);
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects("家族计划 第二季");
      if (u.includes("wd=")) return gate(u);
      return cmsBase(false)(u);
    };
    const u = await renderHome("家族计划 第二季");
    await fireEvent.press(u.getByLabelText("家族计划 第二季"));
    await waitFor(() => expect(wdEntries()).toHaveLength(2), { timeout: 3000 });
    await fireEvent.press(u.getByLabelText("分类"));
    await act(async () => {
      gates.forEach((g) => resolveGate(g, res({ list: [vod("家族计划 第二季")] })));
    });
    await act(async () => {});
    expect(u.queryByText("立即播放")).toBeNull();
  });

  it("G2 重复点卡防重入：双查只发一轮（原+剥各 1 次）", async () => {
    await seed([src(1)]);
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects("家族计划 第二季");
      if (u.includes("wd=")) return gate(u);
      return cmsBase(false)(u);
    };
    const u = await renderHome("家族计划 第二季");
    await fireEvent.press(u.getByLabelText("家族计划 第二季"));
    await waitFor(() => expect(wdEntries()).toHaveLength(2), { timeout: 3000 });
    // 匹配中卡片仍在首页且可点（§14.5：缺失即失败，禁条件跳过），
    // 连点不得重入，请求数恰为一轮
    const again = u.queryByLabelText("家族计划 第二季");
    expect(again).toBeTruthy();
    await fireEvent.press(again!);
    await fireEvent.press(again!);
    await act(async () => {});
    expect(wdEntries()).toHaveLength(2);
    await act(async () => {
      gates.forEach((g) => resolveGate(g, res({ list: [vod("家族计划")] })));
    });
    await waitFor(() => u.getByText("立即播放"), { timeout: 3000 });
  });
});

// ================= §14.1/14.2 首波不支持（U） =================
const ORIG = "家族计划 第二季";
const STRIP = "家族计划";
const UNSUPPORTED = () => res({ msg: "暂不支持搜索", list: [] });

describe("§14 U 首波/排队不支持与清标（不支持不跳过同源剩余任务）", () => {
  it("U1 首波原名 unsupported、剥后在途成功：落搜索含结果，健康 ok 清标 fails 恰0", async () => {
    const hs = healthSeed([1]);
    await seed([src(1)], { "luna-source-health": hs.seed });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(ORIG);
      if (u.includes("wd=")) {
        return wdOf(u) === ORIG ? UNSUPPORTED() : gate(u);
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome(ORIG);
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText(ORIG)));
    await act(async () => {});
    // 原名已回不支持，剥后仍在途（两 wd 都已发，未落态）
    expect(wdList()).toEqual([`1:${STRIP}`, `1:${ORIG}`]); // 退步6：剥后在前、原名排尾
    expect(u.queryByTestId("douban-open-loading")).toBeTruthy();
    const g = gateFor(1, STRIP);
    expect(g).toBeTruthy();
    await act(async () => {
      resolveGate(g!, res({ list: [vod("剥后成功条目", { vod_actor: STRIP, vod_pic: "https://img.example.com/ok.jpg" })] }));
    });
    await act(async () => {});
    expect(u.queryByDisplayValue(ORIG)).toBeTruthy();
    expect(u.queryByText("剥后成功条目")).toBeTruthy(); // settled reason 被成功并集覆盖
    await advance(600);
    const h = await healthOf(api(1));
    expect(h.fails).toBe(0);
    expect(h.unsupportedSearch).toBe(false); // 成功清标（整改前红：即时标定不清除）
    expect(h.lastFailAt).toBe(hs.lastFailAt);
  });

  it("U2 反序：剥后 unsupported、原名在途成功，同断言清标", async () => {
    const hs = healthSeed([1]);
    await seed([src(1)], { "luna-source-health": hs.seed });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(ORIG);
      if (u.includes("wd=")) {
        return wdOf(u) === STRIP ? UNSUPPORTED() : gate(u);
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome(ORIG);
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText(ORIG)));
    await act(async () => {});
    expect(wdList()).toEqual([`1:${STRIP}`, `1:${ORIG}`]); // 退步6：剥后在前、原名排尾
    const g = gateFor(1, ORIG);
    expect(g).toBeTruthy();
    await act(async () => {
      resolveGate(g!, res({ list: [vod("原名成功条目", { vod_actor: ORIG, vod_pic: "https://img.example.com/ok.jpg" })] }));
    });
    await act(async () => {});
    expect(u.queryByDisplayValue(ORIG)).toBeTruthy();
    expect(u.queryByText("原名成功条目")).toBeTruthy();
    await advance(600);
    const h = await healthOf(api(1));
    expect(h.fails).toBe(0);
    expect(h.unsupportedSearch).toBe(false);
    expect(h.lastFailAt).toBe(hs.lastFailAt);
  });

  it("U3 双 unsupported：两任务都发，只标定一次 fails 恰 +1", async () => {
    const hs = healthSeed([1]);
    await seed([src(1)], { "luna-source-health": hs.seed });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(ORIG);
      if (u.includes("wd=")) return UNSUPPORTED();
      return cmsBase(false)(u);
    };
    const u = await renderHome(ORIG);
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText(ORIG)));
    await act(async () => {});
    expect(u.queryByDisplayValue(ORIG)).toBeTruthy();
    expect(wdList()).toEqual([`1:${STRIP}`, `1:${ORIG}`]); // 退步6：剥后在前、原名排尾
    await advance(600);
    const h = await healthOf(api(1));
    expect(h.fails).toBe(2); // 种子 1 + 恰 1
    expect(h.unsupportedSearch).toBe(true);
  });

  it("U4 默认源剥后 unsupported：排尾原名任务照常发出（退步6），双不支持终局标定一次", async () => {
    const hs = healthSeed([1, 2, 3, 4]);
    // 退步6 非默认源无原名任务：双任务源只能是默认源。设源4 为
    // 默认，任务序=[剥后1-4, 原名4排尾]；源4 剥后首波 unsupported
    // 落定后，排尾原名任务仍须发出（不支持不跳过同源剩余任务）
    await seed([src(1), src(2), src(3), src(4, { isDefault: true })], { "luna-source-health": hs.seed });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(ORIG);
      if (u.includes("wd=")) {
        if (wdSourceOf(u) === 4) return UNSUPPORTED();
        return gate(u);
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome(ORIG);
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText(ORIG)));
    await act(async () => {});
    // 剥后 unsupported 已落定，原名任务照常发出且同回不支持，未落态
    expect(wdEntries().filter((e) => wdSourceOf(e.u) === 4).map((e) => wdOf(e.u)))
      .toEqual([STRIP, ORIG]);
    expect(u.queryByTestId("douban-open-loading")).toBeTruthy();
    for (let i = 0; i < 16 && !u.queryByDisplayValue(ORIG); i++) {
      const pending = gates.filter((g) => !g.done);
      await act(async () => {
        pending.forEach((g) => resolveGate(g, res({ list: [related(wdOf(g.key) || ORIG)] })));
      });
    }
    expect(u.queryByDisplayValue(ORIG)).toBeTruthy();
    const s4 = wdEntries().filter((e) => wdSourceOf(e.u) === 4);
    expect(s4.map((e) => wdOf(e.u))).toEqual([STRIP, ORIG]); // 原名照常发出
    expect(wdList()).toContain(`1:${STRIP}`);
    await advance(600);
    const h4 = await healthOf(api(4));
    expect(h4.fails).toBe(2); // 种子 1 + 恰 1
    expect(h4.unsupportedSearch).toBe(true);
    const h1 = await healthOf(api(1));
    expect(h1.fails).toBe(0);
    expect(h1.unsupportedSearch).toBe(false);
  });
});

// ================= §14.1 排队交错并行（Q） =================
describe("§14 Q 排队交错并行（剥后不等同源原名落定）", () => {
  const rel = async (n: number, wd: string) => {
    const g = gateFor(n, wd);
    expect(g).toBeTruthy();
    await act(async () => { resolveGate(g!, res({ list: [related(wd)] })); });
    await act(async () => {});
  };

  it("Q1 并发6首波5=源1-4剥后+原名仅ordered[0]排尾（退步6）", async () => {
    await seed([src(1), src(2), src(3), src(4)], { "luna-source-health": fastHealth([1, 2, 3, 4]) });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(ORIG);
      if (u.includes("wd=")) return gate(u);
      return cmsBase(false)(u);
    };
    const u = await renderHome(ORIG);
    await fireEvent.press(u.getByLabelText(ORIG));
    await waitFor(() => expect(wdEntries()).toHaveLength(5), { timeout: 6000 });
    // 并发 6：剥后 4 + 原名（仅源1）同轮启动，总任务 N+1=5，
    // 非默认源无原名任务
    expect(wdList()).toEqual([`1:${STRIP}`, `2:${STRIP}`, `3:${STRIP}`, `4:${STRIP}`, `1:${ORIG}`]);
    await rel(1, STRIP);
    expect(wdEntries()).toHaveLength(5);
    expect(gateFor(2, ORIG)).toBeFalsy();
    expect(gateFor(3, ORIG)).toBeFalsy();
    await drainToSearch(u, ORIG);
  });

  it("Q2 第3源剥后首波命中 tier1 进详情，不等原名任务", async () => {
    await seed([src(1), src(2), src(3), src(4)], { "luna-source-health": fastHealth([1, 2, 3, 4]) });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(ORIG);
      if (u.includes("wd=")) return gate(u);
      return cmsBase(false)(u);
    };
    const u = await renderHome(ORIG);
    await fireEvent.press(u.getByLabelText(ORIG));
    await waitFor(() => expect(wdEntries()).toHaveLength(5), { timeout: 6000 });
    const gStrip = gateFor(3, STRIP);
    expect(gStrip).toBeTruthy(); // 第3源剥后首波已发出
    await act(async () => { resolveGate(gStrip!, res({ list: [vod(STRIP)] })); });
    await waitFor(() => u.getByText("立即播放"), { timeout: 3000 });
  });

  it("Q3 8源任务N+1=9：剥后8+原名1全启动，无unchecked部分态（退步6）", async () => {
    await seed([1, 2, 3, 4, 5, 6, 7, 8].map((n) => src(n)), {
      "luna-source-health": fastHealth([1, 2, 3, 4, 5, 6, 7, 8]),
    });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(ORIG);
      if (u.includes("wd=")) return gate(u);
      return cmsBase(false)(u);
    };
    const stripExp = (ns: number[]) => ns.map((n) => `${n}:${STRIP}`);
    const resolvePending = async () => {
      const pending = gates.filter((g) => !g.done);
      await act(async () => {
        pending.forEach((g) => resolveGate(g, res({ list: [related(wdOf(g.key) || ORIG)] })));
      });
      await act(async () => {});
    };
    const u = await renderHome(ORIG);
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText(ORIG)));
    await act(async () => {});
    expect(wdList()).toEqual(stripExp([1, 2, 3, 4, 5, 6])); // 并发 6，剥后优先
    await advance(1000);
    await resolvePending(); // t=1000 remain5000≥地板 → 源7/8 剥后+原名启动
    expect(wdList()).toEqual([...stripExp([1, 2, 3, 4, 5, 6, 7, 8]), `1:${ORIG}`]);
    await resolvePending();
    await act(async () => {});
    expect(u.queryByDisplayValue(ORIG)).toBeTruthy(); // 全查完落搜索
    expect(u.queryByText("部分源未查完，其余响应较慢")).toBeNull();
  });
});

// ================= §14.2 健康终局合并（F） =================
describe("§14 F 健康终局合并（证据不全不落账/作废零落账）", () => {
  it("F1 原名 fail、剥后在途时他源精确命中：该源 fails 不递增（pendingFail 不提前）", async () => {
    const hs = healthSeed([1, 2]);
    await seed([src(1), src(2)], { "luna-source-health": hs.seed });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(ORIG);
      if (u.includes("wd=")) {
        if (wdSourceOf(u) === 1 && wdOf(u) === ORIG) return res({}, 500);
        // 退步6 源2 无原名任务：精确命中由源2 剥后任务返回原名
        // 条目（tier 恒以原标题判定，仍 tier0 立即进详情）
        if (wdSourceOf(u) === 2 && wdOf(u) === STRIP) return res({ list: [vod(ORIG)] });
        return gate(u); // 源1 剥后在途
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome(ORIG);
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText(ORIG)));
    await act(async () => {});
    expect(u.queryByText("立即播放")).toBeTruthy(); // 他源精确命中进详情
    expect(gateFor(1, STRIP)).toBeTruthy(); // 命中时源1 剥后仍在途
    await advance(600);
    expect(await healthOf(api(1))).toEqual(hs.entry(1)); // 整改前红：pendingFail 提前落账
    const h2 = await healthOf(api(2));
    expect(h2.fails).toBe(0);
    expect(h2.unsupportedSearch).toBe(false);
  });

  it("F2 原名 fail、剥后在途时轮窗6秒+重试耗尽落态：fails 不递增（退步5）", async () => {
    const hs = healthSeed([1, 2]);
    await seed([src(1), src(2)], { "luna-source-health": hs.seed });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(ORIG);
      if (u.includes("wd=")) {
        if (wdSourceOf(u) === 1 && wdOf(u) === ORIG) return res({}, 500);
        if (wdSourceOf(u) === 1) return gate(u);
        return res({ list: [related(wdOf(u))] });
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome(ORIG);
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText(ORIG)));
    await act(async () => {});
    await advance(3999);
    expect(u.queryByDisplayValue(ORIG)).toBeNull();
    await advance(1); // 4 秒无包含候选进迟到窗口，不落搜索（退步5）
    await act(async () => {});
    expect(u.queryByDisplayValue(ORIG)).toBeNull();
    await advance(1999); // 5999ms 仍在迟到窗口（轮窗 6 秒）
    expect(u.queryByDisplayValue(ORIG)).toBeNull();
    await advance(1); // 6 秒轮终：剥后在途=可重试未知，整轮重试不落搜索
    await act(async () => {});
    expect(u.queryByDisplayValue(ORIG)).toBeNull();
    await advance(2000); // 间隔后第 2 轮
    await advance(6000); // 第 2 轮轮窗耗尽，下一轮越 20 秒总封顶落搜索
    await act(async () => {});
    expect(u.queryByDisplayValue(ORIG)).toBeTruthy();
    await advance(600);
    expect(await healthOf(api(1))).toEqual(hs.entry(1)); // 证据不全不落账
    expect((await healthOf(api(2))).fails).toBe(0);
  });

  it("F3 unsupported 已落定、剥后在途时轮窗6秒+重试耗尽落态：不标定（退步5）", async () => {
    const hs = healthSeed([1, 2]);
    await seed([src(1), src(2)], { "luna-source-health": hs.seed });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(ORIG);
      if (u.includes("wd=")) {
        if (wdSourceOf(u) === 1 && wdOf(u) === ORIG) return UNSUPPORTED();
        if (wdSourceOf(u) === 1) return gate(u);
        return res({ list: [related(wdOf(u))] });
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome(ORIG);
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText(ORIG)));
    await act(async () => {});
    await advance(4000); // 无包含进迟到窗口，不落搜索（退步5）
    await act(async () => {});
    expect(u.queryByDisplayValue(ORIG)).toBeNull();
    await advance(1999);
    expect(u.queryByDisplayValue(ORIG)).toBeNull();
    await advance(1); // 6 秒轮终：剥后在途=可重试未知，整轮重试不落搜索
    await act(async () => {});
    expect(u.queryByDisplayValue(ORIG)).toBeNull();
    await advance(2000); // 间隔后第 2 轮
    await advance(6000); // 第 2 轮耗尽落搜索（总封顶 20 秒）
    await act(async () => {});
    expect(u.queryByDisplayValue(ORIG)).toBeTruthy();
    await advance(600);
    expect(await healthOf(api(1))).toEqual(hs.entry(1)); // 未标定、fails 不变
  });

  it("F4 双 fail + 他源 success：fails 恰 +1", async () => {
    const hs = healthSeed([1, 2]);
    await seed([src(1), src(2)], { "luna-source-health": hs.seed });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(ORIG);
      if (u.includes("wd=")) {
        return wdSourceOf(u) === 1 ? res({}, 500) : res({ list: [related(wdOf(u))] });
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome(ORIG);
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText(ORIG)));
    await act(async () => {});
    // 部分成功+可重试失败整轮重试，健康账终局轮恰落一次
    expect(u.queryByDisplayValue(ORIG)).toBeNull();
    await advance(6000); // 3 次重试间隔
    await act(async () => {});
    expect(u.queryByDisplayValue(ORIG)).toBeTruthy();
    await advance(600);
    const h1 = await healthOf(api(1));
    expect(h1.fails).toBe(2);
    expect(h1.unsupportedSearch).toBe(false);
    expect(h1.lastFailAt).toBeGreaterThan(hs.lastFailAt);
  });

  it("F5a fail + proxyFail(503) + 他源 success：fails 恰 +1", async () => {
    const hs = healthSeed([1, 2]);
    await seed([src(1), src(2)], { "luna-source-health": hs.seed });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(ORIG);
      if (u.includes("wd=")) {
        if (wdSourceOf(u) === 1) return wdOf(u) === ORIG ? res({}, 500) : res({}, 503);
        return res({ list: [related(wdOf(u))] });
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome(ORIG);
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText(ORIG)));
    await act(async () => {});
    expect(u.queryByDisplayValue(ORIG)).toBeNull(); // 整轮重试中
    await advance(6000);
    await act(async () => {});
    expect(u.queryByDisplayValue(ORIG)).toBeTruthy();
    await advance(600);
    expect((await healthOf(api(1))).fails).toBe(2);
    expect((await healthOf(api(1))).unsupportedSearch).toBe(false);
  });

  it("F5b 双 proxyFail(503) + 他源 success：fails 不递增", async () => {
    const hs = healthSeed([1, 2]);
    await seed([src(1), src(2)], { "luna-source-health": hs.seed });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(ORIG);
      if (u.includes("wd=")) {
        return wdSourceOf(u) === 1 ? res({}, 503) : res({ list: [related(wdOf(u))] });
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome(ORIG);
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText(ORIG)));
    await act(async () => {});
    expect(u.queryByDisplayValue(ORIG)).toBeNull(); // 整轮重试中
    await advance(6000);
    await act(async () => {});
    expect(u.queryByDisplayValue(ORIG)).toBeTruthy();
    await advance(600);
    expect(await healthOf(api(1))).toEqual(hs.entry(1)); // proxyFail 不落 fail 账
  });

  it("F6 roundOk=0 双 unsupported：照常标定；同轮双 fail 源不落账", async () => {
    const hs = healthSeed([1, 2]);
    await seed([src(1), src(2)], { "luna-source-health": hs.seed });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(ORIG);
      if (u.includes("wd=")) {
        return wdSourceOf(u) === 1 ? UNSUPPORTED() : res({}, 500);
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome(ORIG);
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText(ORIG)));
    await act(async () => {});
    // 2026-12-29 自动重试：同轮含可重试失败（源2 500）时全败
    // 不再立即落搜索，间隔 2 秒重跑共 4 轮，耗尽才落搜索；
    // 落账时点后移但原意图不变：unsupported 照常标定恰 +1、
    // 双 fail 源（roundOk=0）不落账，中间轮不得重复落账
    expect(u.queryByDisplayValue(ORIG)).toBeNull();
    await advance(2000);
    await advance(2000);
    await advance(2000);
    await act(async () => {});
    expect(u.queryByDisplayValue(ORIG)).toBeTruthy();
    await advance(600);
    const h1 = await healthOf(api(1));
    expect(h1.fails).toBe(2);
    expect(h1.unsupportedSearch).toBe(true);
    expect(await healthOf(api(2))).toEqual(hs.entry(2));
  });

  it("F7 作废轮迟到 unsupported+success：健康账零变化、不抢页", async () => {
    const hs = healthSeed([1]);
    await seed([src(1)], { "luna-source-health": hs.seed });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(ORIG);
      if (u.includes("wd=")) return gate(u);
      return cmsBase(false)(u);
    };
    const u = await renderHome(ORIG);
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText(ORIG)));
    await act(async () => {});
    expect(wdEntries()).toHaveLength(2);
    await actFire(() => fireEvent.press(u.getByLabelText("分类"))); // 作废本轮
    const gOrig = gateFor(1, ORIG);
    const gStrip = gateFor(1, STRIP);
    expect(gOrig).toBeTruthy();
    expect(gStrip).toBeTruthy();
    await act(async () => { resolveGate(gOrig!, UNSUPPORTED()); });
    await act(async () => {
      resolveGate(gStrip!, res({ list: [related(STRIP)] }));
    });
    await act(async () => {});
    await advance(600);
    expect(u.queryByText("立即播放")).toBeNull();
    expect(await healthOf(api(1))).toEqual(hs.entry(1));
  });
});

// ================= §14.3/14.5 启动门边缘（E） =================
describe("§14 E 启动门边缘与 list 地板边缘", () => {
  const TITLE = "启动门边缘片";
  // 2026-12-30 新口径：并发 6、轮窗口 6 秒、list 地板 3500；
  // 8 源使源7/8 排队，启动门边缘 remain=3500 恰启动、3499
  // gateSkipped 进可重试未知（整轮重试真查，不永久丢弃）
  const setup8 = async (listRule: (u: string, init?: any) => any) => {
    await seed([1, 2, 3, 4, 5, 6, 7, 8].map((n) => src(n)), {
      "luna-source-health": fastHealth([1, 2, 3, 4, 5, 6, 7, 8]),
    });
    rule = (u, init) => {
      if (u.includes("search_subjects")) return subjects(TITLE);
      if (u.includes("wd=")) return listRule(u, init);
      return cmsBase(false)(u);
    };
    const u = await renderHome(TITLE);
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText(TITLE)));
    await act(async () => {});
    expect(wdEntries()).toHaveLength(6); // 并发 6，源7/8 排队
    return u;
  };
  const relGate = async (n: number, wd: string, body?: any) => {
    const g = gateFor(n, wd);
    expect(g).toBeTruthy();
    await act(async () => { resolveGate(g!, body ?? res({ list: [related(wd)] })); });
    await act(async () => {});
  };
  const relAllPending = async () => {
    await act(async () => {
      gates.filter((g) => !g.done).forEach((g) => resolveGate(g, res({ list: [related(TITLE)] })));
    });
    await act(async () => {});
  };

  it("E1a remain 恰 3500：排队任务启动", async () => {
    const u = await setup8((u) => gate(u));
    await advance(2500); // 轮窗口 remain=3500=地板
    await relGate(1, TITLE);
    expect(wdList()).toEqual([1, 2, 3, 4, 5, 6, 7].map((n) => `${n}:${TITLE}`));
    expect(u.queryByTestId("douban-open-loading")).toBeTruthy();
  });

  it("E1b remain 3499：排队任务gateSkipped零请求，整轮重试真查后落搜索无部分态", async () => {
    const u = await setup8((u) => gate(u));
    await advance(2501); // remain=3499<地板
    await relGate(1, TITLE);
    expect(wdEntries()).toHaveLength(6); // 源7 不启动
    await relAllPending();
    expect(wdEntries()).toHaveLength(6); // 源7/8 本轮零请求、不落终态
    expect(u.queryByDisplayValue(TITLE)).toBeNull(); // 等整轮重试
    await advance(2000); // 间隔后重试轮首波 6 源重查
    expect(wdEntries()).toHaveLength(12);
    await relAllPending(); // remain 充足，源7/8 真查
    expect(new Set(wdEntries().map((e) => wdSourceOf(e.u)))).toEqual(new Set([1, 2, 3, 4, 5, 6, 7, 8]));
    await relAllPending();
    expect(u.queryByDisplayValue(TITLE)).toBeTruthy();
    expect(u.queryByText("部分源未查完，其余响应较慢")).toBeNull();
  });

  it("E2a 排队源remain恰3500启动：list 地板恰3500（3499 不 abort、3500 abort）", async () => {
    await setup8((u, init) => (wdSourceOf(u) === 7 ? hangUntilAbort(init) : gate(u)));
    await advance(2500);
    await relGate(1, TITLE); // 源7 于 remain3500 启动
    const entry = wdEntries().find((e) => wdSourceOf(e.u) === 7);
    expect(entry).toBeTruthy();
    await advance(3499);
    expect(entry!.abortAt).toBeUndefined();
    await advance(1);
    expect(entry!.abortAt).toBeDefined();
    expect(entry!.abortAt! - entry!.at).toBe(3500);
  });

  it("E2b 首波list占满近地板回落墙钟2501≥1000（单源6000预算余量）", async () => {
    await setup8((u, init) => {
      if (u.includes("ac=videolist") && u.includes("wd=")) return hangUntilAbort(init);
      return gate(u);
    });
    await advance(3499); // 源1 list 占 3499（地板 3500 留 1ms 分辨）
    await relGate(1, TITLE, res({ list: [] })); // 空 list 触发回落
    const fallback = wdEntries().find((e) => e.u.includes("ac=videolist"));
    expect(fallback).toBeTruthy();
    await advance(501); // t=4000 进迟到窗口：回落不被阶段封顶截断
    expect(fallback!.abortAt).toBeUndefined();
    await advance(1999); // t=5999，单源 6000 预算未满
    expect(fallback!.abortAt).toBeUndefined();
    await advance(1); // t=6000 预算满 abort，回落墙钟 2501ms
    expect(fallback!.abortAt).toBeDefined();
    expect(fallback!.abortAt! - fallback!.at).toBe(2501);
    expect(fallback!.abortAt! - fallback!.at).toBeGreaterThanOrEqual(1000);
  });

  it("E2c 排队源list占满近地板回落墙钟1501≥1000（轮窗6秒不截断至地板内）", async () => {
    await setup8((u, init) => {
      if (u.includes("ac=videolist") && u.includes("wd=")) return hangUntilAbort(init);
      return gate(u);
    });
    await advance(1000); // remain=5000
    await relGate(1, TITLE); // 源7 启动
    await advance(3499); // 源7 list 占 3499，t=4499
    await relGate(7, TITLE, res({ list: [] })); // 空 list 触发回落
    const fallback = wdEntries().find((e) => e.u.includes("ac=videolist"));
    expect(fallback).toBeTruthy();
    await advance(1500); // t=5999 回落仍在途
    expect(fallback!.abortAt).toBeUndefined();
    await advance(1); // t=6000 轮窗终 abort，回落墙钟 1501ms
    expect(fallback!.abortAt).toBeDefined();
    expect(fallback!.abortAt! - fallback!.at).toBe(1501);
    expect(fallback!.abortAt! - fallback!.at).toBeGreaterThanOrEqual(1000);
  });

  it("E3 小封顶注入地板等比缩小：封顶1000 不整轮零启动，remain恰875排队启动", async () => {
    await seed([1, 2, 3, 4, 5, 6, 7, 8].map((n) => src(n)), {
      "luna-source-health": fastHealth([1, 2, 3, 4, 5, 6, 7, 8]),
    });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(TITLE);
      if (u.includes("wd=")) return gate(u);
      return cmsBase(false)(u);
    };
    const u = await renderHome(TITLE);
    appHooks().__setDoubanDeadlineMsForTest(1000); // scale=1/4：轮窗1500/地板875
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText(TITLE)));
    await act(async () => {});
    expect(wdEntries()).toHaveLength(6); // 并发 6，未整轮零启动
    await advance(625); // remain=875=等比地板
    await relGate(1, TITLE);
    expect(wdList()).toEqual([1, 2, 3, 4, 5, 6, 7].map((n) => `${n}:${TITLE}`));
  });
});

// ================= ⑤ 退步4/5/6（2026-12-26 零退步，修前红）=================
describe("⑤ 退步4 豆瓣重试分类器 isRetryableFetchError", () => {
  it("R4a 分类表：超时/网络/408/429/5xx重试，4xx/解析/abort不重试", () => {
    const fn = (require("../src/data") as any).isRetryableFetchError;
    expect(typeof fn).toBe("function");
    const timeoutErr = Object.assign(new Error("aborted"), { name: "AbortError", __lunaTimeoutMs: 8000 });
    expect(fn(timeoutErr)).toBe(true);
    expect(fn(new TypeError("Network request failed"))).toBe(true);
    for (const st of [408, 429, 500, 502, 503]) {
      expect(fn(new Error(`HTTP ${st}`))).toBe(true);
    }
    for (const st of [400, 401, 403, 404, 422]) {
      expect(fn(new Error(`HTTP ${st}`))).toBe(false);
    }
    expect(fn(new SyntaxError("Unexpected token"))).toBe(false);
    expect(fn(Object.assign(new Error("aborted"), { name: "AbortError" }))).toBe(false);
  });

  it("R4b 403真故障：不重试直接失败行，计数=1", async () => {
    await seed([src(1)]);
    rule = (u) => (u.includes("search_subjects") ? res({}, 403) : cmsBase(true)(u));
    const u = await render(<App />);
    await waitFor(() => u.getByText(FAIL_ROW), { timeout: 6000 });
    useFake();
    await advance(5000);
    expect(doubanReqs()).toHaveLength(1);
  });

  it("R4c 429抖动：重试一次成功，计数=2", async () => {
    await seed([src(1)]);
    let calls = 0;
    rule = (u) => {
      if (u.includes("search_subjects")) {
        calls += 1;
        return calls === 1 ? gate(u) : subjects("限流重试片");
      }
      return cmsBase(true)(u);
    };
    const u = await render(<App />);
    await waitFor(() => expect(doubanReqs()).toHaveLength(1), { timeout: 6000 });
    useFake();
    await act(async () => { resolveGate(gates[0], res({}, 429)); });
    await advance(500);
    await act(async () => {});
    expect(doubanReqs()).toHaveLength(2);
    expect(u.queryByText("限流重试片")).toBeTruthy();
  });

  it("R4d 网络抛错：重试一次成功，计数=2", async () => {
    await seed([src(1)]);
    let calls = 0;
    rule = (u) => {
      if (u.includes("search_subjects")) {
        calls += 1;
        return calls === 1 ? gate(u) : subjects("网络重试片");
      }
      return cmsBase(true)(u);
    };
    const u = await render(<App />);
    await waitFor(() => expect(doubanReqs()).toHaveLength(1), { timeout: 6000 });
    useFake();
    await act(async () => { gates[0].done = true; gates[0].reject(new TypeError("Network request failed")); });
    await advance(500);
    await act(async () => {});
    expect(doubanReqs()).toHaveLength(2);
    expect(u.queryByText("网络重试片")).toBeTruthy();
  });

  it("R4e 解析失败/形状错误：不重试直接失败行，计数=1", async () => {
    await seed([src(1)]);
    rule = (u) => {
      if (u.includes("search_subjects")) {
        return {
          ok: true,
          status: 200,
          json: async () => { throw new SyntaxError("Unexpected token <"); },
          text: async () => "<html>blocked</html>",
        };
      }
      return cmsBase(true)(u);
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText(FAIL_ROW), { timeout: 6000 });
    useFake();
    await advance(5000);
    expect(doubanReqs()).toHaveLength(1);
  });

  it("R4f 形状错误 subjects非数组：不重试直接失败行，计数=1", async () => {
    await seed([src(1)]);
    rule = (u) => (u.includes("search_subjects") ? res({ subjects: "bad" }) : cmsBase(true)(u));
    const u = await render(<App />);
    await waitFor(() => u.getByText(FAIL_ROW), { timeout: 6000 });
    useFake();
    await advance(5000);
    expect(doubanReqs()).toHaveLength(1);
  });

  it("R4g 双腿矩阵D+T：直连403+代理网络错任一瞬时重试一次，计数=2后失败行", async () => {
    await seed([src(1)], {
      "luna-network-proxy": { general: "https://proxy.example.com", hls: "", auth: false, ts: Date.now() },
    });
    let directDouban = 0;
    let proxyDouban = 0;
    (globalThis as any).fetch = jest.fn(async (url: string) => {
      const raw = String(url);
      const isProxy = raw.startsWith("https://proxy.example.com/proxy?url=");
      const u = unwrapProxyUrl(raw);
      if (u.includes("search_subjects")) {
        if (isProxy) {
          proxyDouban += 1;
          throw new TypeError("Network request failed");
        }
        directDouban += 1;
        return res({}, 403);
      }
      return cmsBase(true)(u);
    });
    const u = await render(<App />);
    await waitFor(() => u.getByText(FAIL_ROW), { timeout: 8000 });
    useFake();
    await advance(5000);
    // §5.2矩阵 D(403)+T(网络) 重试：首轮+重试共2轮，不再重试
    expect(directDouban).toBe(2);
    expect(proxyDouban).toBeLessThanOrEqual(2);
    expect(proxyDouban).toBeGreaterThanOrEqual(1);
  });
});

describe("⑤ 退步5 两阶段封顶：4秒包含落定/无包含迟到精确窗口至轮窗6秒", () => {
  it("R5a 4秒有包含候选落包含，迟到精确不抢页", async () => {
    await seed([src(1), src(2)], { "luna-source-health": fastHealth([1, 2]) });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(ORIG);
      if (u.includes("wd=")) {
        if (wdSourceOf(u) === 1 && wdOf(u) === STRIP) return res({ list: [vod("家族计划外传", { vod_id: 9101 })] });
        return gate(u);
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome(ORIG);
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText(ORIG)));
    await act(async () => {});
    await advance(4000);
    await act(async () => {});
    expect(u.queryByText("立即播放")).toBeTruthy();
    // B3-18 标题锁定豆瓣首开；包含候选采用以 enrich ids=9101 证明
    expect(u.getAllByText(ORIG).length).toBeGreaterThan(0);
    expect(requested.some((e) => e.u.includes("ids=9101"))).toBe(true);
    await act(async () => {
      gates.forEach((g) => resolveGate(g, res({ list: [vod(ORIG)] })));
    });
    await advance(1000);
    // 迟到精确不抢页：仍停在包含候选详情（标题锁定不变、立即播放在场）
    expect(u.queryByText("立即播放")).toBeTruthy();
    expect(u.getAllByText(ORIG).length).toBeGreaterThan(0);
  });

  it("R5b 迟到窗口内包含候选丢弃，全落定立即落搜索不等8秒（N1）", async () => {
    await seed([src(1), src(2)], { "luna-source-health": fastHealth([1, 2]) });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(ORIG);
      if (u.includes("wd=")) {
        if (wdSourceOf(u) === 1) return res({ list: [related(wdOf(u))] });
        return gate(u);
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome(ORIG);
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText(ORIG)));
    await act(async () => {});
    await advance(4000); // 进迟到窗口
    await act(async () => {});
    expect(u.queryByDisplayValue(ORIG)).toBeNull(); // 窗口成立未落搜索（前置）
    expect(u.queryByText("立即播放")).toBeNull();
    await act(async () => {
      gates.forEach((g) => resolveGate(g, res({ list: [vod("家族计划外传")] }))); // 迟到包含
    });
    await act(async () => {});
    // N1 新契约：放行后全部任务落定，无精确命中立即落搜索，
    // 不等满 8 秒封顶（旧预期等满 8 秒作废）；迟到包含仍丢弃
    expect(u.queryByDisplayValue(ORIG)).toBeTruthy(); // t≈4s 已落搜索
    expect(u.queryByText("立即播放")).toBeNull(); // 包含被丢弃，不进详情
    await advance(4000); // 过 8 秒封顶仍停搜索，迟到包含不抢页
    await act(async () => {});
    expect(u.queryByDisplayValue(ORIG)).toBeTruthy();
    expect(u.queryByText("立即播放")).toBeNull();
  });

  it("R5c 轮窗6秒+重试耗尽落搜索后迟到精确丢弃不抢页", async () => {
    await seed([src(1), src(2)], { "luna-source-health": fastHealth([1, 2]) });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(ORIG);
      if (u.includes("wd=")) {
        if (wdSourceOf(u) === 1) return res({ list: [related(wdOf(u))] });
        return gate(u);
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome(ORIG);
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText(ORIG)));
    await act(async () => {});
    await advance(6000); // 轮窗终：源2 在途=可重试未知，整轮重试
    await act(async () => {});
    expect(u.queryByDisplayValue(ORIG)).toBeNull();
    await advance(2000); // 间隔后第 2 轮
    await advance(6000); // 第 2 轮耗尽落搜索（总封顶 20 秒）
    await act(async () => {});
    expect(u.queryByDisplayValue(ORIG)).toBeTruthy();
    await act(async () => {
      gates.forEach((g) => resolveGate(g, res({ list: [vod(ORIG)] })));
    });
    await advance(1000);
    expect(u.queryByText("立即播放")).toBeNull();
    expect(u.queryByDisplayValue(ORIG)).toBeTruthy();
  });

  it("R5d 迟到窗口作废真abort：切tab后在途请求被abort、迟到精确不抢页", async () => {
    await seed([src(1), src(2)], { "luna-source-health": fastHealth([1, 2]) });
    rule = (u, init) => {
      if (u.includes("search_subjects")) return subjects(ORIG);
      if (u.includes("wd=")) {
        if (wdSourceOf(u) === 1) return res({ list: [related(wdOf(u))] });
        return hangUntilAbort(init);
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome(ORIG);
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText(ORIG)));
    await act(async () => {});
    await advance(4000); // 进迟到窗口
    const pending = wdEntries().filter((e) => wdSourceOf(e.u) === 2);
    expect(pending.length).toBeGreaterThan(0);
    await actFire(() => fireEvent.press(u.getByLabelText("分类")));
    await act(async () => {});
    expect(pending.some((e) => e.abortAt !== undefined)).toBe(true); // 真 abort
    await advance(5000);
    expect(u.queryByText("立即播放")).toBeNull();
  });

  it("R5e 新点卡supersede旧轮：旧请求abort、新卡精确进详情", async () => {
    // 多源使迟到窗口成立：单源双任务 hangUntilAbort 会被单源
    // 超时 abort 落定、整轮 4 秒前已落搜索，迟到窗口不存在。
    // 源1 回相关条目落定，源2 剥后 gate 挂死（不响应 abort）
    // 保持在途，无包含候选，4 秒进仅精确迟到窗口仍停首页
    await seed([src(1), src(2)], { "luna-source-health": fastHealth([1, 2]) });
    rule = (u) => {
      if (u.includes("search_subjects")) {
        return res({
          subjects: [
            { id: "d1", title: ORIG, cover: "", url: "https://movie.douban.com/subject/1", year: 2024 },
            { id: "d2", title: "新卡片", cover: "", url: "https://movie.douban.com/subject/2", year: 2024 },
          ],
        });
      }
      if (u.includes("wd=")) {
        if (wdOf(u) === "新卡片") return res({ list: [vod("新卡片")] });
        if (wdSourceOf(u) === 2) return gate(u); // 旧轮在途挂死
        return res({ list: [related(wdOf(u))] });
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome(ORIG);
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText(ORIG)));
    await act(async () => {});
    await advance(4000); // 旧轮进迟到窗口
    await act(async () => {});
    expect(u.queryByDisplayValue(ORIG)).toBeNull(); // 未落搜索，窗口成立
    expect(u.queryByTestId("douban-open-loading")).toBeTruthy();
    const oldPending = wdEntries().filter((e) => wdSourceOf(e.u) === 2);
    expect(oldPending.length).toBeGreaterThan(0);
    await actFire(() => fireEvent.press(u.getByLabelText("新卡片")));
    await act(async () => {});
    expect(oldPending.some((e) => e.abortAt !== undefined)).toBe(true); // supersede 真 abort
    expect(u.queryByText("立即播放")).toBeTruthy();
    expect(u.getAllByText("新卡片").length).toBeGreaterThan(0);
    // 旧轮迟到精确不抢页：放行旧 gate 回原名精确，详情仍是新卡
    await act(async () => {
      gates.forEach((g) => resolveGate(g, res({ list: [vod(ORIG)] })));
    });
    await advance(1000);
    expect(u.getAllByText("新卡片").length).toBeGreaterThan(0);
    expect(u.queryByDisplayValue(ORIG)).toBeNull();
  });
});

describe("⑤ 退步6 剥后查全源、原名只查有效默认源（N+1）", () => {
  it("R6a 默认源为源2：剥后查1/2/3源，原名只查源2，总任务4", async () => {
    await seed([src(1), src(2, { isDefault: true }), src(3)], {
      "luna-source-health": fastHealth([1, 2, 3]),
    });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(ORIG);
      if (u.includes("wd=")) return res({ list: [related(wdOf(u))] });
      return cmsBase(false)(u);
    };
    const u = await renderHome(ORIG);
    await fireEvent.press(u.getByLabelText(ORIG));
    await waitFor(() => u.getByDisplayValue(ORIG), { timeout: 6000 });
    expect(wdList().sort()).toEqual([`1:${STRIP}`, `2:${ORIG}`, `2:${STRIP}`, `3:${STRIP}`].sort());
  });

  it("R6b 无默认源：原名由ordered[0]代查，总任务N+1", async () => {
    await seed([src(1), src(2), src(3)], { "luna-source-health": fastHealth([1, 2, 3]) });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(ORIG);
      if (u.includes("wd=")) return res({ list: [related(wdOf(u))] });
      return cmsBase(false)(u);
    };
    const u = await renderHome(ORIG);
    await fireEvent.press(u.getByLabelText(ORIG));
    await waitFor(() => u.getByDisplayValue(ORIG), { timeout: 6000 });
    expect(wdList().sort()).toEqual([`1:${ORIG}`, `1:${STRIP}`, `2:${STRIP}`, `3:${STRIP}`].sort());
  });

  it("R6c 默认源被停用：原名由有效ordered[0]代查，停用源零请求", async () => {
    await seed([src(1, { isDefault: true, enabled: false }), src(2), src(3)], {
      "luna-source-health": fastHealth([2, 3]),
    });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(ORIG);
      if (u.includes("wd=")) return res({ list: [related(wdOf(u))] });
      return cmsBase(false)(u);
    };
    const u = await renderHome(ORIG);
    await fireEvent.press(u.getByLabelText(ORIG));
    await waitFor(() => u.getByDisplayValue(ORIG), { timeout: 6000 });
    expect(wdList().sort()).toEqual([`2:${ORIG}`, `2:${STRIP}`, `3:${STRIP}`].sort());
  });

  it("R6d 非默认源原名精确条目不再被查到：剥后无命中落搜索（预算取舍钉死）", async () => {
    await seed([src(1, { isDefault: true }), src(2)], { "luna-source-health": fastHealth([1, 2]) });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(ORIG);
      if (u.includes("wd=")) {
        // 仅源2原名查询能命中精确条目；新口径源2只查剥后名
        if (wdSourceOf(u) === 2 && wdOf(u) === ORIG) return res({ list: [vod(ORIG)] });
        return res({ list: [related(wdOf(u))] });
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome(ORIG);
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText(ORIG)));
    await act(async () => {});
    await advance(8000); // 两阶段封顶走完
    await act(async () => {});
    expect(u.queryByText("立即播放")).toBeNull();
    expect(u.queryByDisplayValue(ORIG)).toBeTruthy();
    expect(wdList()).not.toContain(`2:${ORIG}`);
  });
});
