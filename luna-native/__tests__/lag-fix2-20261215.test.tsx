// QA 基线（2026-12-15，卡顿修复二期 B 批 + 直连竞速；#28 真机全挂后）。
// 方案：solution-lag-fix2-20261215.md + direct-first-scheme-20261215.md。
// 只 QA 改用例，开发只改业务代码。断言即验收标准，不得降标：
// ① 参数（2026-12-22 搜索批方案A更新）：搜索单请求 8 秒
//    （TIMEOUT_SEARCH=8000）、并发上限 6 且能跑满 6、总封顶 12 秒；
//    搜索用 ac=list 小响应，list 无结果才回落 ac=videolist。
// ② 队列分级：交互请求（搜索/分类/详情/播放解析）优先于后台
//    （海报补图/预热/首页竞速）；排队时间不计入单请求网络超时，
//    只受总封顶约束。接缝：fetchJson/fetchJsonViaProxy 第 5 参
//    priority: "interactive" | "background"（缺省 interactive）。
// ③ 封顶统一 8 秒落定：分类「全部」（非仅具体签）、详情选集、
//    继续播解析，超时出失败态+重试/明确 Toast，加载文案互斥消失，
//    禁止无限「加载中…」。接缝：__setCategoryDeadlineMsForTest 覆盖
//    「全部」路径；新增 __setDetailDeadlineMsForTest /
//    __getDetailDeadlineMsForTest（生产默认 8000，null 还原），
//    继续播解析同享详情封顶注入。
// ④ 代理持久化：读失败/坏数据不得空值覆盖已存代理；备份键
//    luna-network-proxy-backup，保存时同步写备份，主键坏时读备份恢复，
//    且不得把空值写回主键。hydrated 前禁止回写。
// ⑤ 直连竞速：填了代理时每源直连先行，800ms 未回并行发代理请求，
//    先到者胜并取消另一路；胜出路由按源记忆 24h（键
//    luna-source-routes，{ [api]: { route: "direct"|"proxy", at } }），
//    记忆期内只走胜出路，过期重新竞速；两路都失败才算源失败。
// ⑥ 真实延迟分档：14 源延迟按实测分档（300ms 起、档间 ≥300ms），
//    首结果须在全源查完前上屏（渐进显示），不得等最慢源。
// ⑦ 简介 HTML 实体解码：&nbsp; 等不得字面量上屏。
// 性能：deferred/分档延迟、条件等待；mock 间隔 ≥300ms，不靠真实时钟
// 毫秒排序断言（竞速 800ms 用条件等待代理请求出现）。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App, { __setSearchDebounceMsForTest } from "../App";
import { TIMEOUT_SEARCH, fetchJson } from "../src/data";
import { jsonRes, unwrapProxyUrl } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const vod = (id: number, name: string, extra: any = {}) => ({
  vod_id: id, vod_name: name, vod_pic: "", type_name: "电影",
  vod_year: 2024, vod_hits: 100, vod_play_url: "https://a.com/1.m3u8", ...extra,
});
const api = (n: number) => `https://s${n}.example.com/api`;
const src = (n: number, extra: any = {}) => ({ id: `s${n}`, name: `源${n}`, api: api(n), enabled: true, ...extra });
const PROXY = "https://proxy.example.com";

let rawRequested: string[] = [];
let requested: string[] = [];
let abortedRaw: string[] = [];
let rule: (u: string, opts?: any, raw?: string) => any =
  () => jsonRes({ list: [], class: [] });

const mockFetch = jest.fn(async (url: string, opts?: any) => {
  const raw = String(url);
  const u = unwrapProxyUrl(raw);
  rawRequested.push(raw);
  requested.push(u);
  if (opts?.signal) {
    if (opts.signal.aborted) abortedRaw.push(raw);
    else opts.signal.addEventListener?.("abort", () => abortedRaw.push(raw));
  }
  return rule(u, opts, raw);
});

const hangUntilAbort = (opts?: any) =>
  new Promise((_resolve, reject) => {
    const sig = opts?.signal;
    if (!sig) return;
    if (sig.aborted) return reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    sig.addEventListener?.("abort", () =>
      reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
  });

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

const delay = (ms: number, v: any) => new Promise((r) => setTimeout(() => r(v), ms));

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
const appHooks = () => require("../App") as any;

async function openSearch(u: any, q: string) {
  await fireEvent.press(u.getByLabelText("搜索"));
  await fireEvent.changeText(u.getByLabelText("搜索片名、演员或热播剧..."), q);
}

beforeEach(() => {
  __setSearchDebounceMsForTest(0);
  rawRequested = [];
  requested = [];
  abortedRaw = [];
  rule = (u) => (u.includes("search_subjects") ? jsonRes({ subjects: [] }) : jsonRes({ list: [], class: [] }));
  (globalThis as any).fetch = mockFetch;
  mockFetch.mockClear();
});

afterEach(async () => {
  __setSearchDebounceMsForTest(500);
  const app = appHooks();
  app.__setSearchDeadlineMsForTest?.(null);
  app.__setCategoryDeadlineMsForTest?.(null);
  app.__setDetailDeadlineMsForTest?.(null);
  await act(async () => { cleanup(); });
});

describe("修复二期：参数回退/ac=list", () => {
  it("F1 参数默认值：单请求8秒、搜索封顶12秒、分类8秒、详情8秒", () => {
    expect(TIMEOUT_SEARCH).toBe(8000);
    const app = appHooks();
    expect(app.__getSearchDeadlineMsForTest?.()).toBe(12000);
    expect(app.__getCategoryDeadlineMsForTest?.()).toBe(8000);
    expect(app.__getDetailDeadlineMsForTest?.()).toBe(8000);
  });

  it("F2 搜索并发跑满6且不超过6", async () => {
    await seed([1, 2, 3, 4, 5, 6, 7, 8].map((n) => src(n)));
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
    await openSearch(u, "并发回退片");
    await waitFor(() => expect(wdRequests()).toHaveLength(6), { timeout: 4000 });
    await act(async () => {});
    expect(wdRequests()).toHaveLength(6);
    expect(maxActive).toBe(6);
    for (let round = 0; round < 12 && !u.queryByText("没有找到匹配结果"); round += 1) {
      await act(async () => { [...gates.values()].forEach((g) => g.resolve(jsonRes({ list: [] }))); });
      await act(async () => {});
    }
    await waitFor(() => u.getByText("没有找到匹配结果"), { timeout: 4000 });
    expect(maxActive).toBe(6);
  });

  it("F3a 搜索用 ac=list 小响应出结果，不发 ac=videolist", async () => {
    await seed([src(1)]);
    rule = (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("wd=") && u.includes("ac=list")) return jsonRes({ list: [vod(101, "小响应片", { vod_pic: "https://img.example.com/101.jpg", vod_year: 2026 })] });
      if (u.includes("wd=")) return jsonRes({ list: [vod(102, "大响应片")] });
      return jsonRes({ list: [], class: [] });
    };
    const u = await render(<App />);
    await openSearch(u, "小响应片");
    await waitFor(() => u.getByText("小响应片"), { timeout: 4000 });
    expect(wdRequests().every((x) => x.includes("ac=list"))).toBe(true);
    expect(wdRequests().some((x) => x.includes("ac=videolist"))).toBe(false);
  });

  it("F3b ac=list 无结果回落 ac=videolist", async () => {
    await seed([src(1)]);
    rule = (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("wd=") && u.includes("ac=list")) return jsonRes({ list: [] });
      if (u.includes("wd=") && u.includes("ac=videolist")) return jsonRes({ list: [vod(103, "回落片")] });
      return jsonRes({ list: [], class: [] });
    };
    const u = await render(<App />);
    await openSearch(u, "回落片");
    await waitFor(() => u.getByText("回落片"), { timeout: 5000 });
    expect(wdRequests().some((x) => x.includes("ac=videolist"))).toBe(true);
  });

  it("F3c ac=list 海报/年份为空回落 ac=videolist 补字段", async () => {
    await seed([src(1)]);
    rule = (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("wd=") && u.includes("ac=list")) return jsonRes({ list: [vod(104, "空字段片", { vod_pic: "", vod_year: "" })] });
      if (u.includes("wd=") && u.includes("ac=videolist")) return jsonRes({ list: [vod(104, "空字段片", { vod_pic: "https://img.example.com/104.jpg", vod_year: 2026 })] });
      return jsonRes({ list: [], class: [] });
    };
    const u = await render(<App />);
    await openSearch(u, "空字段片");
    await waitFor(() => u.getByText("空字段片"), { timeout: 5000 });
    await waitFor(() => expect(wdRequests().some((x) => x.includes("ac=videolist"))).toBe(true), { timeout: 5000 });
  });
});

describe("修复二期：队列分级", () => {
  it("F4 交互优先于后台、排队不计网络超时", async () => {
    // 后台请求占满槽位后，交互请求应抢先于排队中的后台请求拿到槽；
    // 且排队等待（≥400ms）不吃掉其网络超时预算（预算 300ms 仍成功）。
    const gates: Array<ReturnType<typeof deferred<any>>> = [];
    const started: string[] = [];
    rule = (u) => {
      started.push(u);
      const g = deferred<any>();
      gates.push(g);
      return g.promise;
    };
    const bg = Array.from({ length: 8 }, (_, i) =>
      (fetchJson as any)(`https://bg${i}.example.com/x`, "", 8000, undefined, "background"));
    const bgQueued = (fetchJson as any)("https://bgq.example.com/x", "", 8000, undefined, "background");
    const interactive = (fetchJson as any)("https://ui.example.com/x", "", 300, undefined, "interactive");
    await waitFor(() => expect(started.length).toBeGreaterThanOrEqual(4), { timeout: 4000 });
    // 排队等待超过交互预算 300ms：若排队计入超时，交互请求已必死
    await act(async () => { await delay(450, null); });
    await act(async () => { gates.forEach((g) => g.resolve(jsonRes({ list: [] }))); });
    await waitFor(() => expect(started).toContain("https://ui.example.com/x"), { timeout: 4000 });
    // 交互先于排队后台启动
    const uiIdx = started.indexOf("https://ui.example.com/x");
    const bgqIdx = started.indexOf("https://bgq.example.com/x");
    expect(bgqIdx === -1 || uiIdx < bgqIdx).toBe(true);
    await act(async () => { gates.forEach((g) => g.resolve(jsonRes({ list: [] }))); });
    await expect(interactive).resolves.toBeTruthy();
    await Promise.allSettled([...bg, bgQueued]);
  });
});

describe("修复二期：封顶统一8秒落定", () => {
  it("F5 分类「全部」全挂起：封顶失败态+重试，加载互斥消失", async () => {
    const hook = appHooks().__setCategoryDeadlineMsForTest;
    expect(typeof hook).toBe("function");
    hook(700);
    await seed([src(1, { isDefault: true }), src(2)]);
    rule = (u, opts) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("ac=list") && !u.includes("pg=")) {
        return jsonRes({ list: [vod(100, "甲最新")], class: [{ type_id: 1, type_name: "电影" }] });
      }
      return hangUntilAbort(opts); // 分类全部内容请求全挂起
    };
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByText(/加载失败/), { timeout: 6000 });
    expect(u.queryByText(/加载中/)).toBeNull();
    expect(u.getByText(/重试/)).toBeTruthy();
  });

  it("F6 详情选集挂起：封顶落失败态，不无限加载中", async () => {
    const hook = appHooks().__setDetailDeadlineMsForTest;
    expect(typeof hook).toBe("function"); // 详情封顶接缝，生产默认8秒
    hook(700);
    await seed([src(1, { isDefault: true })]);
    rule = (u, opts) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("ids=")) return hangUntilAbort(opts);
      return jsonRes({ list: [vod(501, "详情挂起片", { vod_play_url: "" })], class: [{ type_id: 1, type_name: "电影" }] });
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("详情挂起片"), { timeout: 4000 });
    await fireEvent.press(u.getByLabelText("详情挂起片"));
    await waitFor(() => u.getByText(/加载失败|无法获取/), { timeout: 6000 });
    expect(u.queryByText("加载中...")).toBeNull();
  });

  it("F7 继续播解析挂起：封顶明确失败，按钮恢复可点", async () => {
    const hook = appHooks().__setDetailDeadlineMsForTest;
    expect(typeof hook).toBe("function");
    hook(700);
    await seed([src(1, { isDefault: true })], {
      "luna-watch-history": [{
        id: "cms-777", title: "继续挂起片", poster: "", category: "电影",
        progress: 0.2, currentEpisode: 1, episodes: 10,
        watchedAt: Date.now(), timeLeft: "", cmsId: "777",
        cmsSourceApi: api(1), episodeUrls: [],
      }],
    });
    rule = (u, opts) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("wd=") || u.includes("ids=")) return hangUntilAbort(opts);
      return jsonRes({ list: [vod(100, "最新片")], class: [] });
    };
    const u = await render(<App />);
    await waitFor(() => u.getByLabelText("继续播"), { timeout: 4000 });
    await fireEvent.press(u.getByLabelText("继续播"));
    await waitFor(() => u.getByText(/无法获取播放地址|加载失败/), { timeout: 6000 });
    expect(u.getByLabelText("继续播")).toBeTruthy();
  });
});

describe("修复二期：代理持久化", () => {
  it("F8 主键坏数据读备份恢复，且不空覆盖主键", async () => {
    await seed([src(1)], {
      "luna-network-proxy": "{broken",
      "luna-network-proxy-backup": { general: PROXY, hls: "", auth: false },
    });
    const u = await render(<App />);
    await waitFor(() => u.getByLabelText("我的"), { timeout: 4000 });
    await fireEvent.press(u.getByLabelText("我的"));
    await waitFor(() => u.getByLabelText("网络与代理"), { timeout: 4000 });
    await fireEvent.press(u.getByLabelText("网络与代理"));
    await waitFor(() => u.getByLabelText("通用代理"), { timeout: 4000 });
    await waitFor(() => expect(u.getByLabelText("通用代理").props.value).toBe(PROXY), { timeout: 4000 });
    const main = JSON.parse((await AsyncStorage.getItem("luna-network-proxy")) || "null");
    expect(main?.general).toBe(PROXY); // 恢复值落盘，禁止空覆盖
  });

  it("F9 保存代理同步写备份键", async () => {
    await seed([src(1)]);
    const u = await render(<App />);
    await waitFor(() => u.getByLabelText("我的"), { timeout: 4000 });
    await fireEvent.press(u.getByLabelText("我的"));
    await waitFor(() => u.getByLabelText("网络与代理"), { timeout: 4000 });
    await fireEvent.press(u.getByLabelText("网络与代理"));
    await waitFor(() => u.getByLabelText("通用代理"), { timeout: 4000 });
    await fireEvent.changeText(u.getByLabelText("通用代理"), PROXY);
    await fireEvent.press(u.getByLabelText("保存代理设置"));
    await waitFor(async () => {
      const b = JSON.parse((await AsyncStorage.getItem("luna-network-proxy-backup")) || "null");
      expect(b?.general).toBe(PROXY);
    }, { timeout: 4000 });
  });
});

describe("直连竞速+路由记忆", () => {
  const proxySeed = { "luna-network-proxy": { general: PROXY, hls: "", auth: false } };
  const isProxyRaw = (r: string) => r.includes("/proxy?url=");

  it("F10 直连挂起800ms后并行代理，代理胜出取消直连", async () => {
    await seed([src(1)], proxySeed);
    rule = (u, opts, raw) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("wd=") && isProxyRaw(raw || "")) return jsonRes({ list: [vod(101, "竞速片")] });
      if (u.includes("wd=")) return hangUntilAbort(opts); // 直连挂起
      return jsonRes({ list: [], class: [] });
    };
    const u = await render(<App />);
    await openSearch(u, "竞速片");
    // 条件等待代理路被并行发出（800ms 竞速窗口后）
    await waitFor(
      () => expect(rawRequested.some((r) => isProxyRaw(r) && unwrapProxyUrl(r).includes("wd="))).toBe(true),
      { timeout: 5000 },
    );
    await waitFor(() => u.getByText("竞速片"), { timeout: 4000 });
    // 直连路被取消
    await waitFor(
      () => expect(abortedRaw.some((r) => !isProxyRaw(r) && r.includes("wd="))).toBe(true),
      { timeout: 4000 },
    );
    // 路由记忆落盘为 proxy
    await waitFor(async () => {
      const routes = JSON.parse((await AsyncStorage.getItem("luna-source-routes")) || "{}");
      expect(routes[api(1)]?.route).toBe("proxy");
    }, { timeout: 4000 });
  });

  it("F11 路由记忆期内只走胜出路（proxy），不发直连", async () => {
    await seed([src(1)], {
      ...proxySeed,
      "luna-source-routes": { [api(1)]: { route: "proxy", at: Date.now() } },
    });
    rule = (u, _opts, raw) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("wd=") && isProxyRaw(raw || "")) return jsonRes({ list: [vod(101, "记忆片")] });
      if (u.includes("wd=")) return jsonRes({ list: [vod(102, "直连片")] });
      return jsonRes({ list: [], class: [] });
    };
    const u = await render(<App />);
    await openSearch(u, "记忆片");
    await waitFor(() => u.getByText("记忆片"), { timeout: 4000 });
    const wdRaw = rawRequested.filter((r) => unwrapProxyUrl(r).includes("wd="));
    expect(wdRaw.length).toBeGreaterThanOrEqual(1);
    expect(wdRaw.every(isProxyRaw)).toBe(true);
  });

  it("F12 路由记忆过期（>24h）重新竞速：直连先行", async () => {
    await seed([src(1)], {
      ...proxySeed,
      "luna-source-routes": { [api(1)]: { route: "proxy", at: Date.now() - 25 * 3600 * 1000 } },
    });
    rule = (u, _opts, raw) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("wd=") && !isProxyRaw(raw || "")) return jsonRes({ list: [vod(101, "重竞速片")] });
      if (u.includes("wd=")) return jsonRes({ list: [vod(102, "代理片")] });
      return jsonRes({ list: [], class: [] });
    };
    const u = await render(<App />);
    await openSearch(u, "重竞速片");
    await waitFor(() => u.getByText("重竞速片"), { timeout: 4000 });
    const wdRaw = rawRequested.filter((r) => unwrapProxyUrl(r).includes("wd="));
    expect(wdRaw.some((r) => !isProxyRaw(r))).toBe(true);
  });
});

describe("真实延迟分档/实体解码", () => {
  it("F13 14源分档延迟：首结果渐进上屏，不等最慢源", async () => {
    await seed(Array.from({ length: 14 }, (_, i) => src(i + 1)));
    // 分档延迟：300ms 起、档间 300ms（实测 1/3/5/8 秒档的等比缩影，
    // 排序靠分档确定性，不断言墙钟毫秒）
    rule = (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("wd=")) {
        const n = Number(/s(\d+)\.example/.exec(u)?.[1] || 14);
        const title = n === 1 ? "首结果片" : `分档片${n}`;
        return delay(300 * n, jsonRes({ list: [vod(100 + n, title)] }));
      }
      return jsonRes({ list: [], class: [] });
    };
    const u = await render(<App />);
    await openSearch(u, "首结果片");
    await waitFor(() => u.getByText("首结果片"), { timeout: 5000 });
    // 首结果上屏时最慢档尚未返回，证明渐进显示不等全源
    expect(u.queryByText("分档片14")).toBeNull();
  });

  it("F14 简介 &nbsp; 实体解码，不字面量上屏", async () => {
    await seed([src(1, { isDefault: true })]);
    const detail = vod(501, "实体片", {
      vod_content: "&nbsp;&nbsp;&nbsp;&nbsp;实体简介正文",
      vod_play_url: "第1集$https://a.com/1.m3u8",
    });
    rule = (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("ids=")) return jsonRes({ list: [detail] });
      return jsonRes({ list: [detail], class: [{ type_id: 1, type_name: "电影" }] });
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("实体片"), { timeout: 4000 });
    await fireEvent.press(u.getByLabelText("实体片"));
    await waitFor(() => u.getByText(/实体简介正文/), { timeout: 4000 });
    expect(u.queryByText(/&nbsp;/)).toBeNull();
  });
});
