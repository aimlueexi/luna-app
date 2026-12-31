// QA 基线（2026-12-15，B 方案：熔断+竞速+预热；三角色对齐修订版）。
// 只 QA 改用例，开发只改业务代码。断言即验收标准，不得降标：
// ① 熔断跳过：健康 fails>=2（未衰减）的源搜索不发请求且不渲染提示行
//    （2026-12-23 方案 A）；全池熔断时半开探活默认源 1 个，
//    其余仍跳过，禁止直接 0 结果死胡同。
// ② abort/封顶不记健康失败（fails 不递增）；代理/网络类失败与源失败的
//    区分、分钟级退避由开发实现细节保证，本文件锁可观测行为。
// ③ 搜索参数（2026-12-22 搜索批方案A更新）：并发上限 6（且能跑满 6）、
//    单请求超时 8 秒（src/data.ts TIMEOUT_SEARCH=8000，5秒误杀慢源）、
//    总封顶默认 12 秒；封顶后
//    「继续查找」强制包含被熔断跳过的源 + 未查源。
// ④ 分类具体签竞速：并行竞速 3 个健康源同名分类（各按本源 type_id，
//    绝不跨源复用），最快非空胜出，空列表不胜出，第 4 源不参与；
//    竞速输家迟到结果不得覆盖胜出内容；总封顶默认 8 秒出失败态+重试，
//    加载文案与失败文案互斥。
// ⑤ 豆瓣点卡总封顶默认 8 秒，封顶 abort 后落搜索页复用已查结果。
// ⑥ 五态互斥：加载中 / 部分未查完 / 真无结果 / 全源不可用 / 跳过无提示，
//    同一时刻不得叠显矛盾文案；0 结果三区分：查完健康源为空=「没有找到
//    匹配结果」，有熔断跳过未查=部分未查完+继续查找（不得冒充真无结果），
//    全部请求失败=「视频源暂时不可用」。
// 可测接缝（沿用 B6）：__setSearchDeadlineMsForTest /
// __setDoubanDeadlineMsForTest 注入截止；新增 __setCategoryDeadlineMsForTest
// 同义注入分类封顶；三者传 null 还原生产默认。默认值经
// __getSearchDeadlineMsForTest/__getDoubanDeadlineMsForTest/
// __getCategoryDeadlineMsForTest 只读断言（不断言墙钟）。
// 性能：deferred 可控 Promise 逐个放行、条件等待；mock 延迟不作排序依据，
// 排序靠健康种子与默认源确定性；无固定 sleep 猜时序。
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App, { __setSearchDebounceMsForTest } from "../App";
import { TIMEOUT_SEARCH } from "../src/data";
import { jsonRes, unwrapProxyUrl } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const vod = (id: number, name: string) => ({
  vod_id: id, vod_name: name, vod_pic: "", type_name: "电影",
  vod_year: 2024, vod_hits: 100, vod_play_url: "https://a.com/1.m3u8",
});
const api = (n: number) => `https://s${n}.example.com/api`;
const src = (n: number, extra: any = {}) => ({ id: `s${n}`, name: `源${n}`, api: api(n), enabled: true, ...extra });
const circuit = (fails = 2) => ({ fails, lastMs: 8000, lastFailAt: Date.now() });

let requested: string[] = [];
let aborted: string[] = [];
let rule: (u: string, opts?: any) => any = () => jsonRes({ list: [], class: [] });

const mockFetch = jest.fn(async (url: string, opts?: any) => {
  const u = unwrapProxyUrl(url);
  requested.push(u);
  if (opts?.signal) {
    if (opts.signal.aborted) aborted.push(u);
    else opts.signal.addEventListener?.("abort", () => aborted.push(u));
  }
  return rule(u, opts);
});

/** 挂起直到 abort（模拟死源占槽）；abort 时以 AbortError 拒绝 */
const hangUntilAbort = (opts?: any) =>
  new Promise((_resolve, reject) => {
    const sig = opts?.signal;
    if (!sig) return;
    if (sig.aborted) return reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    sig.addEventListener?.("abort", () =>
      reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
  });

/** 可控 deferred：用例逐个放行，不靠真实时钟排序 */
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

async function seed(sources: any[], extra: Record<string, any> = {}) {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-video-sources", JSON.stringify(sources));
  for (const [k, v] of Object.entries(extra)) {
    await AsyncStorage.setItem(k, typeof v === "string" ? v : JSON.stringify(v));
  }
}

const wdRequests = () => requested.filter((u) => u.includes("wd="));
const wdFrom = (n: number) => wdRequests().filter((x) => x.startsWith(api(n)));
const healthOf = async (a: string) => {
  const raw = await AsyncStorage.getItem("luna-source-health");
  return raw ? JSON.parse(raw)[a] : undefined;
};
const appHooks = () => require("../App") as any;

async function openSearch(u: any, q: string) {
  await fireEvent.press(u.getByLabelText("搜索"));
  await fireEvent.changeText(u.getByLabelText("搜索片名、演员或热播剧..."), q);
}

beforeEach(() => {
  __setSearchDebounceMsForTest(0);
  requested = [];
  aborted = [];
  rule = (u) => (u.includes("search_subjects") ? jsonRes({ subjects: [] }) : jsonRes({ list: [], class: [] }));
  (globalThis as any).fetch = mockFetch;
  mockFetch.mockClear();
});

afterEach(() => {
  __setSearchDebounceMsForTest(500);
  const app = appHooks();
  app.__setSearchDeadlineMsForTest?.(null);
  app.__setDoubanDeadlineMsForTest?.(null);
  app.__setCategoryDeadlineMsForTest?.(null);
});

const spinnersOf = (u: any) => {
  const out: any[] = [];
  const walk = (n: any) => { if (!n || typeof n !== "object") return; out.push(n); (n.children || []).forEach(walk); };
  walk(u.container);
  return out.filter((n) => (typeof n.type === "string" ? n.type : n.type?.name) === "ActivityIndicator");
};
describe("B方案：熔断跳过/半开探活", () => {
  it("C1 fails>=2 熔断源搜索不发请求，不显提示行（方案 A）", async () => {
    await seed([src(1), src(2)], { "luna-source-health": { [api(1)]: circuit(2) } });
    rule = (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("wd=")) return jsonRes({ list: [vod(201, "熔断跳过片")] });
      return jsonRes({ list: [], class: [] });
    };
    const u = await render(<App />);
    await openSearch(u, "熔断跳过片");
    await waitFor(() => u.getByText("熔断跳过片"), { timeout: 4000 });
    expect(wdFrom(1)).toHaveLength(0);
    expect(u.queryByText(/已跳过/)).toBeNull();
    expect(u.queryByText(/不支持搜索/)).toBeNull();
  });

  it("C2 全池熔断半开探活默认源，其余仍跳过", async () => {
    await seed([src(1, { isDefault: true }), src(2), src(3)], {
      "luna-source-health": { [api(1)]: circuit(3), [api(2)]: circuit(2), [api(3)]: circuit(2) },
    });
    rule = (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("wd=")) return jsonRes({ list: [vod(101, "半开探活片")] });
      return jsonRes({ list: [], class: [] });
    };
    const u = await render(<App />);
    await openSearch(u, "半开探活片");
    await waitFor(() => u.getByText("半开探活片"), { timeout: 4000 });
    expect(wdFrom(1).length).toBeGreaterThanOrEqual(1);
    expect(wdFrom(2)).toHaveLength(0);
    expect(wdFrom(3)).toHaveLength(0);
  });

  it("C3 封顶 abort 不记健康失败", async () => {
    const hook = appHooks().__setSearchDeadlineMsForTest;
    expect(typeof hook).toBe("function");
    hook(700);
    await seed([src(1), src(2)]);
    rule = (u, opts) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("wd=") && u.startsWith(api(1))) return jsonRes({ list: [vod(101, "封顶不记片")] });
      if (u.includes("wd=")) return hangUntilAbort(opts);
      return jsonRes({ list: [], class: [] });
    };
    const u = await render(<App />);
    await openSearch(u, "封顶不记片");
    // 落定以封顶 abort 为据（零计数文案不再作同步点）
    await waitFor(() => expect(aborted.some((x) => x.startsWith(api(2)) && x.includes("wd="))).toBe(true), { timeout: 5000 });
    u.getByText("封顶不记片");
    expect(u.queryByText(/\d+ 个结果|\d+ 个源/)).toBeNull();
    expect(u.queryByText(/部分源未查完/)).toBeNull();
    expect(aborted.some((x) => x.startsWith(api(2)) && x.includes("wd="))).toBe(true);
    // 健康落盘防抖 500ms：条件等待落盘窗口后断言 abort 源 fails 未递增
    await waitFor(async () => expect((await healthOf(api(1)))?.lastOkAt).toBeTruthy(), { timeout: 4000 });
    expect((await healthOf(api(2)))?.fails || 0).toBe(0);
  });
});

describe("B方案：搜索参数/继续查找", () => {
  it("C4a 参数默认值：单请求8秒、搜索封顶12秒、豆瓣4秒、分类8秒", () => {
    expect(TIMEOUT_SEARCH).toBe(8000);
    const app = appHooks();
    expect(app.__getSearchDeadlineMsForTest?.()).toBe(12000);
    expect(app.__getDoubanDeadlineMsForTest?.()).toBe(4000);
    expect(app.__getCategoryDeadlineMsForTest?.()).toBe(8000);
  });

  it("C4b 搜索并发跑满6且不超过6", async () => {
    await seed([src(1), src(2), src(3), src(4), src(5), src(6), src(7), src(8)]);
    const gates = new Map<number, ReturnType<typeof deferred<any>>>();
    let active = 0;
    let maxActive = 0;
    rule = (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("wd=")) {
        const n = Number(/s(\d+)\.example/.exec(u)?.[1]);
        active += 1;
        maxActive = Math.max(maxActive, active);
        const g = deferred<any>();
        gates.set(n, g);
        return g.promise.then((v) => { active -= 1; return v; });
      }
      return jsonRes({ list: [], class: [] });
    };
    const u = await render(<App />);
    await openSearch(u, "并发片");
    // 按源计数（ac=list 空结果会回落 videolist，单源可发 2 次 wd 请求，
    // 请求总数不再等于源数）：首批须恰好 6 个源在查
    const wdSources = () => new Set(wdRequests().map((x) => /s(\d+)\.example/.exec(x)?.[1])).size;
    // 条件等待首批 6 个源全部发出（并发回退到 <6 会在此超时红，
    // 并发 >6 则源数/峰值断言红：双向锁死新基线 6）
    await waitFor(() => expect(wdSources()).toBe(6), { timeout: 4000 });
    await act(async () => {});
    expect(wdSources()).toBe(6);
    expect(maxActive).toBe(6);
    // 逐轮放行（含 list→videolist 回落轮次），直到 8 源查完落空态
    for (let i = 0; i < 12 && !u.queryByText("没有找到匹配结果"); i += 1) {
      await act(async () => {
        [...gates.values()].forEach((g) => g.resolve(jsonRes({ list: [] })));
      });
    }
    await waitFor(() => u.getByText("没有找到匹配结果"), { timeout: 4000 });
    expect(wdSources()).toBe(8);
    expect(maxActive).toBe(6);
  });

  it("C4c 封顶后继续查找强制包含熔断源与未查源", async () => {
    const hook = appHooks().__setSearchDeadlineMsForTest;
    expect(typeof hook).toBe("function");
    hook(700);
    await seed(
      [src(1), src(2), src(3), src(4), src(5), src(6), src(7), src(8)],
      { "luna-source-health": { [api(1)]: circuit(2) } },
    );
    rule = (u, opts) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("wd=") && u.startsWith(api(1))) return jsonRes({ list: [vod(102, "续查片二")] });
      // 首轮无结果（total=0）才保留继续查找钮（第二批零文案）；s2 挂起进未查集
      if (u.includes("wd=")) return hangUntilAbort(opts);
      return jsonRes({ list: [], class: [] });
    };
    const u = await render(<App />);
    await openSearch(u, "续查片");
    await waitFor(() => u.getByText("继续查找"), { timeout: 5000 });
    expect(u.queryByText(/部分源未查完/)).toBeNull();
    expect(wdFrom(1)).toHaveLength(0); // 首轮熔断跳过
    await fireEvent.press(u.getByText("继续查找"));
    // 继续查找必须查熔断源（否则其结果永远查不到），结果合并上屏
    await waitFor(() => u.getByText("续查片二"), { timeout: 5000 });
    expect(wdFrom(1).length).toBeGreaterThanOrEqual(1);
  });
});

describe("B方案：分类竞速/封顶", () => {
  const classesOf = (id: number) => [{ type_id: id, type_name: "动作片" }];
  const typeIdOf = (u: string) => /(?:^|[?&])t=(\d+)(?:&|$)/.exec(u)?.[1];

  it("C5 具体签并行竞速4源（CR-20261219 v2）：最快非空胜出、空不胜出、第5源不参与、输家迟到不覆盖", async () => {
    await seed([src(1, { isDefault: true }), src(2), src(3), src(4), src(5)]);
    const gateA = deferred<any>();
    rule = (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("ac=list")) {
        if (u.startsWith(api(1))) return jsonRes({ class: classesOf(6) });
        if (u.startsWith(api(2))) return jsonRes({ class: classesOf(66) });
        if (u.startsWith(api(3))) return jsonRes({ class: classesOf(76) });
        if (u.startsWith(api(4))) return jsonRes({ class: classesOf(86) });
        return jsonRes({ class: classesOf(96) });
      }
      const t = typeIdOf(u);
      if (t === "6") return gateA.promise; // 甲源挂起（竞速输家）
      if (t === "66") return jsonRes({ list: [], pagecount: 1 }); // 乙源空，不胜出
      if (t === "76") return jsonRes({ list: [vod(7601, "丙动作")], pagecount: 1 });
      if (t === "86") return jsonRes({ list: [], pagecount: 1 }); // 丁源（第4源）参与竞速但空，不胜出
      if (t === "96") return jsonRes({ list: [vod(9601, "戊动作")], pagecount: 1 }); // 第5源不参与
      if (u.includes("pg=")) return jsonRes({ list: [vod(101, "甲全部")], pagecount: 1 });
      return jsonRes({ list: [vod(100, "甲最新")], class: classesOf(6), pagecount: 1 });
    };
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByLabelText("动作片"), { timeout: 4000 });
    requested = [];
    await fireEvent.press(u.getByLabelText("动作片"));
    // 并行证据：甲未返回时乙、丙同名签请求已发出（串行实现会在此超时红）
    await waitFor(() => u.getByText("丙动作"), { timeout: 4000 });
    const tReq = requested.filter((x) => typeIdOf(x));
    expect(tReq.some((x) => x.startsWith(api(1)) && typeIdOf(x) === "6")).toBe(true);
    expect(tReq.some((x) => x.startsWith(api(2)) && typeIdOf(x) === "66")).toBe(true);
    expect(tReq.some((x) => x.startsWith(api(3)) && typeIdOf(x) === "76")).toBe(true);
    expect(tReq.some((x) => x.startsWith(api(4)) && typeIdOf(x) === "86")).toBe(true); // 第4源参与
    expect(tReq.some((x) => x.startsWith(api(5)))).toBe(false); // 竞速池封顶4源
    // 输家迟到返回不得覆盖胜出内容
    await act(async () => { gateA.resolve(jsonRes({ list: [vod(601, "甲动作")], pagecount: 1 })); });
    await act(async () => {});
    u.getByText("丙动作");
    expect(u.queryByText("甲动作")).toBeNull();
  });

  it("C5b 分类竞速全挂起：封顶出失败态+重试，加载文案互斥消失", async () => {
    const hook = appHooks().__setCategoryDeadlineMsForTest;
    expect(typeof hook).toBe("function"); // 分类封顶可测接缝，生产默认8秒
    hook(700);
    await seed([src(1, { isDefault: true }), src(2), src(3), src(4)]);
    rule = (u, opts) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("ac=list")) {
        if (u.startsWith(api(1))) return jsonRes({ class: classesOf(6) });
        if (u.startsWith(api(2))) return jsonRes({ class: classesOf(66) });
        if (u.startsWith(api(3))) return jsonRes({ class: classesOf(76) });
        return jsonRes({ class: classesOf(86) });
      }
      if (typeIdOf(u)) return hangUntilAbort(opts);
      if (u.includes("pg=")) return jsonRes({ list: [vod(101, "甲全部")], pagecount: 1 });
      return jsonRes({ list: [vod(100, "甲最新")], class: classesOf(6), pagecount: 1 });
    };
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByLabelText("动作片"), { timeout: 4000 });
    await fireEvent.press(u.getByLabelText("动作片"));
    await waitFor(() => u.getByText(/加载失败/), { timeout: 5000 });
    expect(u.queryByText(/加载中/)).toBeNull();
    expect(aborted.some((x) => typeIdOf(x))).toBe(true);
  });
});

describe("B方案：豆瓣封顶/五态互斥/0结果三区分", () => {
  it("C6 豆瓣点卡封顶 abort 后落搜索页，不与首页重叠等死源", async () => {
    const hook = appHooks().__setDoubanDeadlineMsForTest;
    expect(typeof hook).toBe("function");
    hook(700);
    await seed([src(1), src(2), src(3)]);
    rule = (u, opts) => {
      if (u.includes("search_subjects")) {
        return jsonRes({ subjects: [{ id: "d1", title: "豆瓣熔断片", cover: "", url: "https://movie.douban.com/subject/1" }] });
      }
      if (u.includes("wd=")) return hangUntilAbort(opts);
      return jsonRes({ list: [vod(101, "最新片")], class: [] });
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("豆瓣熔断片"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("豆瓣熔断片"));
    // 小封顶注入等比缩小轮窗/地板，重试间隔 2 秒不缩放：
    // 挂死可重试未知整轮重试耗尽才落搜索
    await waitFor(() => u.getByDisplayValue("豆瓣熔断片"), { timeout: 15000 });
    expect(u.queryByTestId("douban-open-loading")).toBeNull();
    expect(aborted.some((x) => x.includes("wd="))).toBe(true);
  });

  it("C7a 加载态互斥：只转圈不叠显空态/失败/部分文案", async () => {
    await seed([src(1)]);
    rule = (u, opts) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("wd=")) return hangUntilAbort(opts);
      return jsonRes({ list: [], class: [] });
    };
    const u = await render(<App />);
    await openSearch(u, "加载态片");
    await waitFor(() => expect(spinnersOf(u).length).toBeGreaterThan(0), { timeout: 4000 }); // 只转圈零文案
    expect(u.queryByText(/加载中/)).toBeNull();
    expect(u.queryByText("没有找到匹配结果")).toBeNull();
    expect(u.queryByText("视频源暂时不可用")).toBeNull();
    expect(u.queryByText(/部分源未查完/)).toBeNull();
  });

  it("C7b 真无结果：健康源查完为空显没有找到，不叠部分/不可用", async () => {
    await seed([src(1), src(2)]);
    rule = (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      return jsonRes({ list: [], class: [] });
    };
    const u = await render(<App />);
    await openSearch(u, "真无结果片");
    await waitFor(() => u.getByText("没有找到匹配结果"), { timeout: 4000 });
    expect(u.queryByText(/部分源未查完/)).toBeNull();
    expect(u.queryByText("视频源暂时不可用")).toBeNull();
    expect(u.queryByText(/已跳过/)).toBeNull();
  });

  it("C7c 全源不可用：全部请求失败显视频源暂时不可用，不冒充真无结果", async () => {
    await seed([src(1), src(2)]);
    rule = (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("wd=")) throw new Error("down");
      return jsonRes({ list: [], class: [] });
    };
    const u = await render(<App />);
    await openSearch(u, "全失败片");
    await waitFor(() => u.getByText("视频源暂时不可用"), { timeout: 4000 });
    expect(u.queryByText("没有找到匹配结果")).toBeNull();
    expect(u.queryByText(/部分源未查完/)).toBeNull();
  });

  it("C7d 有熔断跳过且健康源为空：继续查找钮，不得冒充真无结果", async () => {
    await seed([src(1), src(2)], { "luna-source-health": { [api(1)]: circuit(2) } });
    rule = (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      return jsonRes({ list: [], class: [] });
    };
    const u = await render(<App />);
    await openSearch(u, "跳过空态片");
    await waitFor(() => u.getByText("继续查找"), { timeout: 4000 });
    expect(u.queryByText(/部分源未查完/)).toBeNull();
    expect(u.queryByText("没有找到匹配结果")).toBeNull();
    expect(wdFrom(1)).toHaveLength(0);
  });
});
