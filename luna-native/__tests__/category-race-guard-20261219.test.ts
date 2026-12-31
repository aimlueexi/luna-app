// CR-20261219-category-race-default-guard（含 v2）QA 先红用例。
// 约定接口（Developer 按此实现，QA 不改业务代码）：
// - data.isHttpsApi(api): boolean，仅 https 绝对地址为 true。
// - data.canBeDefaultSource(source): boolean，启用 + https + 非成人 + 非测试源才可为默认。
// - data.pickDiagnosticDefault(entries, sources): string | null
//   entries 为诊断条目 {id, api, enabled, isDefault, direct:{status,ms}, proxy:{status,ms}|null}，
//   sources 为源列表（按 id 关联判成人/测试）；返回应切换到的新默认源 id，
//   null = 不换（无可用源，或现默认有效且在迟滞内：现默认耗时 ≤ 最快×1.5 或差 <500ms）。
//   耗时取成功腿（status==="ok"）的 min(直连, 代理)；失败/超时/abort 腿不计。
// ⑤ 分类竞速时序与无代理提示为 App 组件级行为，无纯函数约定且时序断言易 flaky，
//    本文件不测：靠现有 category/category-fallback 套件回归 + 真机录屏/诊断判定（CR 证据计划）。
//
// v3 补充（启动测速最快源胜出/默认兜底/分类表多源缓存）+ 审查 H1/M3/L4：
// - data.fetchSourceLatest 去默认 1.2 秒优先窗口：最快非空立即胜出，默认源
//   仍在竞速池内兜底；结果恒带 elapsedMs:number（胜出源耗时，全失败为整轮耗时），
//   供 App 记健康账 lastMs。畸形 list（[null]/[null,有效]）不得挂死（M3）：
//   坏条目过滤，全坏按空/失败落定并进 failures。
// - data.mergeCmsClassesCache(prev, api, classes, now): Record<api,{classes,savedAt}>
//   纯函数不改 prev；按 api 合并保留多条，上限 12 按 savedAt 淘汰最旧；
//   classes 先净化（同 sanitizeCmsClasses 口径），净化后为空不写入不淘汰。
// - data.freshCachedClasses(entry): any[] 沿用 App.tsx 现有签名（entry 单参，
//   24h TTL），Developer 移/导出到 src/data 供测；过期/旧格式数组/无 savedAt 返回 []。
// - sanitize L4：存量多默认首个为成人/停用/测试 https 时，有效默认胜出；
//   无有效默认时清无效 flag 并补首个可为默认源（同 http 迁移口径）。
// - H1（具体签回落「全部」全失败假空态）为组件级行为，用例在
//   category-fallback-20261212.test.tsx；M3 组件级同文件，数据级在本文件。
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { createElement } from "react";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App from "../App";
import { useSourceProbes } from "../src/probe";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);
import {
  canBeDefaultSource,
  fetchSourceLatest,
  freshCachedClasses,
  isHttpsApi,
  mergeCmsClassesCache,
  orderSourcesForData,
  pickDiagnosticDefault,
} from "../src/data";
import { sanitizeVideoSources } from "../src/storage";
import { applyImportedConfig } from "../src/DataConfig";
import { makeCtx } from "./ctx-fixture";
import { installFetch, jsonRes, makeFetchMock } from "./mock-fetch";

const src = (id: string, extra: any = {}) => ({
  id,
  name: `源${id}`,
  api: `https://${id}.example.com/api`,
  enabled: true,
  ...extra,
});
const httpSrc = (id: string, extra: any = {}) =>
  src(id, { api: `http://${id}.example.com/api`, ...extra });

type Leg = { status: string; ms: number } | null;
const entry = (s: any, direct: Leg, proxy: Leg = null) => ({
  id: s.id,
  api: s.api,
  enabled: s.enabled !== false,
  isDefault: s.isDefault === true,
  direct,
  proxy,
});
const ok = (ms: number) => ({ status: "ok", ms });
const fail = (ms = 10) => ({ status: "fail", ms });
const timeout = (ms = 8000) => ({ status: "timeout", ms });

describe("isHttpsApi", () => {
  it("https 绝对地址为 true（含大写 scheme/首尾空白/端口路径）", () => {
    expect(isHttpsApi("https://a.example.com/api")).toBe(true);
    expect(isHttpsApi("HTTPS://a.example.com:8443/api?x=1")).toBe(true);
    expect(isHttpsApi("  https://a.example.com/api  ")).toBe(true);
  });
  it("http 为 false（Android 明文拦截，不得为默认）", () => {
    expect(isHttpsApi("http://a.example.com/api")).toBe(false);
  });
  it("无 scheme/ftp/空/非字符串/无 host 为 false", () => {
    expect(isHttpsApi("a.example.com/api")).toBe(false);
    expect(isHttpsApi("ftp://a.example.com/api")).toBe(false);
    expect(isHttpsApi("")).toBe(false);
    expect(isHttpsApi(null)).toBe(false);
    expect(isHttpsApi(undefined)).toBe(false);
    expect(isHttpsApi(123 as any)).toBe(false);
    expect(isHttpsApi("https://")).toBe(false);
  });
});

describe("canBeDefaultSource", () => {
  it("启用 https 常规源可为默认", () => {
    expect(canBeDefaultSource(src("a"))).toBe(true);
  });
  it("http 源不可为默认", () => {
    expect(canBeDefaultSource(httpSrc("a"))).toBe(false);
  });
  it("停用源不可为默认", () => {
    expect(canBeDefaultSource(src("a", { enabled: false }))).toBe(false);
  });
  it("成人源不可为默认", () => {
    expect(canBeDefaultSource(src("a", { isAdult: true }))).toBe(false);
  });
  it("测试源不可为默认（名字带 测试/test）", () => {
    expect(canBeDefaultSource(src("a", { name: "CF测试源" }))).toBe(false);
    expect(canBeDefaultSource(src("a", { name: "Test Source" }))).toBe(false);
  });
  it("空对象/null/缺 api 不可为默认", () => {
    expect(canBeDefaultSource(null as any)).toBe(false);
    expect(canBeDefaultSource(undefined as any)).toBe(false);
    expect(canBeDefaultSource({ id: "a", name: "源a", enabled: true } as any)).toBe(false);
  });
});

describe("pickDiagnosticDefault（诊断选默认）", () => {
  it("无现默认时选最快可用源，耗时取 min(直连,代理)", () => {
    const a = src("a");
    const b = src("b");
    // a 直连 900/代理 300 → 300；b 直连 500 → 选 a
    expect(pickDiagnosticDefault([entry(a, ok(900), ok(300)), entry(b, ok(500))], [a, b])).toBe("a");
  });
  it("失败/超时腿的 ms 不计，只看成功腿", () => {
    const a = src("a");
    const b = src("b");
    // a 直连失败(10ms 不算)/代理 700；b 直连 800 → 选 a；若误计失败腿也会选 a，故再验反例
    expect(pickDiagnosticDefault([entry(a, fail(10), ok(700)), entry(b, ok(800))], [a, b])).toBe("a");
    // a 直连超时(8000)/代理失败 → 无成功腿不可选，选 b
    expect(pickDiagnosticDefault([entry(a, timeout(), fail()), entry(b, ok(800))], [a, b])).toBe("b");
  });
  it("未配代理（proxy=null）只看直连", () => {
    const a = src("a");
    const b = src("b");
    expect(pickDiagnosticDefault([entry(a, ok(600), null), entry(b, ok(400), null)], [a, b])).toBe("b");
  });
  it("http 源最快也跳过，选次快 https", () => {
    const h = httpSrc("h");
    const a = src("a");
    expect(pickDiagnosticDefault([entry(h, ok(100)), entry(a, ok(900))], [h, a])).toBe("a");
  });
  it("成人源最快也跳过", () => {
    const adult = src("adult", { isAdult: true });
    const a = src("a");
    expect(pickDiagnosticDefault([entry(adult, ok(100)), entry(a, ok(900))], [adult, a])).toBe("a");
  });
  it("测试源最快也跳过", () => {
    const t = src("t", { name: "CF测试源" });
    const a = src("a");
    expect(pickDiagnosticDefault([entry(t, ok(100)), entry(a, ok(900))], [t, a])).toBe("a");
  });
  it("停用源最快也跳过（诊断测全部源含未启用）", () => {
    const off = src("off", { enabled: false });
    const a = src("a");
    expect(pickDiagnosticDefault([entry(off, ok(100)), entry(a, ok(900))], [off, a])).toBe("a");
  });
  it("全失败/超时/abort 无可用 → 不换（null）", () => {
    const a = src("a");
    const b = src("b");
    const entries = [entry(a, fail(), timeout()), entry(b, { status: "abort", ms: 50 }, null)];
    expect(pickDiagnosticDefault(entries, [a, b])).toBeNull();
  });
  it("空条目/空源列表 → 不换（null）", () => {
    expect(pickDiagnosticDefault([], [])).toBeNull();
    expect(pickDiagnosticDefault([], [src("a")])).toBeNull();
  });
  it("条目 id 不在源列表中跳过（无法判成人/测试）", () => {
    const ghost = src("ghost");
    const a = src("a");
    expect(pickDiagnosticDefault([entry(ghost, ok(50)), entry(a, ok(900))], [a])).toBe("a");
    expect(pickDiagnosticDefault([entry(ghost, ok(50))], [a])).toBeNull();
  });
  it("迟滞：现默认恰为最快 1.5 倍不换", () => {
    const cur = src("cur", { isDefault: true });
    const fast = src("fast");
    expect(pickDiagnosticDefault([entry(cur, ok(1500)), entry(fast, ok(1000))], [cur, fast])).toBeNull();
  });
  it("迟滞：现默认超过最快 1.5 倍且差 ≥500ms 才换", () => {
    const cur = src("cur", { isDefault: true });
    const fast = src("fast");
    expect(pickDiagnosticDefault([entry(cur, ok(1600)), entry(fast, ok(1000))], [cur, fast])).toBe("fast");
  });
  it("迟滞：差 <500ms 不换（即使倍数 >1.5）", () => {
    const cur = src("cur", { isDefault: true });
    const fast = src("fast");
    expect(pickDiagnosticDefault([entry(cur, ok(400)), entry(fast, ok(100))], [cur, fast])).toBeNull();
  });
  it("迟滞边界：差恰 500ms 且倍数 >1.5 换（差<500 才不换）", () => {
    const cur = src("cur", { isDefault: true });
    const fast = src("fast");
    expect(pickDiagnosticDefault([entry(cur, ok(600)), entry(fast, ok(100))], [cur, fast])).toBe("fast");
  });
  it("现默认本身最快 → 不换", () => {
    const cur = src("cur", { isDefault: true });
    const other = src("other");
    expect(pickDiagnosticDefault([entry(cur, ok(300)), entry(other, ok(900))], [cur, other])).toBeNull();
  });
  it("现默认为 http（无效）不享迟滞，耗时接近也换 https", () => {
    const cur = httpSrc("cur", { isDefault: true });
    const fast = src("fast");
    expect(pickDiagnosticDefault([entry(cur, ok(1100)), entry(fast, ok(1000))], [cur, fast])).toBe("fast");
  });
  it("现默认全腿失败 → 换最快可用源", () => {
    const cur = src("cur", { isDefault: true });
    const fast = src("fast");
    expect(pickDiagnosticDefault([entry(cur, fail(), timeout()), entry(fast, ok(2000))], [cur, fast])).toBe("fast");
  });
  it("现默认为成人源（无效）不享迟滞，换常规源", () => {
    const cur = src("cur", { isDefault: true, isAdult: true });
    const fast = src("fast");
    expect(pickDiagnosticDefault([entry(cur, ok(1100)), entry(fast, ok(1000))], [cur, fast])).toBe("fast");
  });
  it("并列最快取条目靠前者（确定性）", () => {
    const a = src("a");
    const b = src("b");
    expect(pickDiagnosticDefault([entry(a, ok(500)), entry(b, ok(500))], [a, b])).toBe("a");
  });
});

describe("orderSourcesForData（取数排序 http 默认降级）", () => {
  it("http 默认不排第一，https 常规源第一，http 源仍保留", () => {
    const h = httpSrc("h", { isDefault: true });
    const a = src("a");
    const out = orderSourcesForData([h, a]);
    expect(out[0].id).toBe("a");
    expect(out.map((s) => s.id)).toContain("h");
    expect(out).toHaveLength(2);
  });
  it("https 默认排第一", () => {
    const a = src("a");
    const d = src("d", { isDefault: true });
    expect(orderSourcesForData([a, d])[0].id).toBe("d");
  });
  it("全 http 时 http 默认仍不排第一且不丢源", () => {
    const h = httpSrc("h", { isDefault: true });
    const other = httpSrc("other");
    const out = orderSourcesForData([h, other]);
    expect(out[0].id).toBe("other");
    expect(out).toHaveLength(2);
  });
  it("不修改入参数组顺序", () => {
    const pool = [httpSrc("h", { isDefault: true }), src("a")];
    orderSourcesForData(pool);
    expect(pool.map((s) => s.id)).toEqual(["h", "a"]);
  });
});

describe("sanitizeVideoSources（存量 http 默认迁移）", () => {
  it("http 默认清 flag 并补首个 https 启用常规源为默认，http 源与未知字段保留", () => {
    const out = sanitizeVideoSources([
      { id: "h", name: "源h", api: "http://h.example.com/api", enabled: true, isDefault: true, customField: "keep" },
      src("a"),
      src("b"),
    ]);
    expect(out.find((s) => s.id === "h")?.isDefault).toBe(false);
    expect((out.find((s) => s.id === "h") as any)?.customField).toBe("keep");
    expect(out.find((s) => s.id === "a")?.isDefault).toBe(true);
    expect(out.find((s) => s.id === "b")?.isDefault).toBe(false);
    expect(out).toHaveLength(3);
  });
  it("http 默认与已有 https 默认并存：清 http，https 默认保留不移位", () => {
    const out = sanitizeVideoSources([
      httpSrc("h", { isDefault: true }),
      src("a"),
      src("d", { isDefault: true }),
    ]);
    expect(out.filter((s) => s.isDefault).map((s) => s.id)).toEqual(["d"]);
  });
  it("http 默认且无可用 https（全停用/只有 http）→ 无默认，不补 http", () => {
    const onlyHttp = sanitizeVideoSources([httpSrc("h", { isDefault: true }), httpSrc("x")]);
    expect(onlyHttp.some((s) => s.isDefault)).toBe(false);
    const httpsOff = sanitizeVideoSources([
      httpSrc("h", { isDefault: true }),
      src("off", { enabled: false }),
    ]);
    expect(httpsOff.some((s) => s.isDefault)).toBe(false);
  });
  it("补默认跳过停用/成人/测试 https，选常规 https", () => {
    const out = sanitizeVideoSources([
      httpSrc("h", { isDefault: true }),
      src("off", { enabled: false }),
      src("adult", { isAdult: true }),
      src("t", { name: "CF测试源" }),
      src("a"),
    ]);
    expect(out.filter((s) => s.isDefault).map((s) => s.id)).toEqual(["a"]);
  });
  it("https 默认正常保留，第二个默认清 flag（既有互斥口径）", () => {
    const out = sanitizeVideoSources([src("a", { isDefault: true }), src("b", { isDefault: true })]);
    expect(out.filter((s) => s.isDefault).map((s) => s.id)).toEqual(["a"]);
  });
});

describe("applyImportedConfig（导入不静默改默认/代理）", () => {
  const lastVideoSources = (ctx: any) => {
    const calls = ctx.setVideoSources.mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    return calls[calls.length - 1][0] as any[];
  };
  const importJson = (sources: any[], settings: any = {}) => ({ version: 2, sources, settings });

  it("已有有效 https 默认时，导入带 isDefault 不改现有默认（导入源降为非默认但保留）", () => {
    const ctx: any = makeCtx({ videoSources: [src("cur", { isDefault: true })] as any });
    applyImportedConfig(ctx, importJson([{ name: "导入源", api: "https://imp.example.com/api", enabled: true, isDefault: true }]));
    const out = lastVideoSources(ctx);
    expect(out.find((s) => s.id === "cur")?.isDefault).toBe(true);
    const imp = out.find((s) => s.api === "https://imp.example.com/api");
    expect(imp).toBeTruthy();
    expect(imp.isDefault).toBe(false);
    expect(out.filter((s) => s.isDefault)).toHaveLength(1);
  });
  it("无现有默认时采纳导入的 https 默认", () => {
    const ctx: any = makeCtx({ videoSources: [src("cur")] as any });
    applyImportedConfig(ctx, importJson([{ name: "导入源", api: "https://imp.example.com/api", enabled: true, isDefault: true }]));
    const out = lastVideoSources(ctx);
    expect(out.find((s) => s.api === "https://imp.example.com/api")?.isDefault).toBe(true);
    expect(out.find((s) => s.id === "cur")?.isDefault).toBeFalsy();
  });
  it("现有默认为 http（无效）时采纳导入 https 默认并清 http flag", () => {
    const ctx: any = makeCtx({ videoSources: [httpSrc("cur", { isDefault: true })] as any });
    applyImportedConfig(ctx, importJson([{ name: "导入源", api: "https://imp.example.com/api", enabled: true, isDefault: true }]));
    const out = lastVideoSources(ctx);
    expect(out.find((s) => s.id === "cur")?.isDefault).toBe(false);
    expect(out.find((s) => s.api === "https://imp.example.com/api")?.isDefault).toBe(true);
  });
  it("无现有默认且导入 http isDefault：http 源拒绝不落账（CR-20261219-import-http-reject），补 https 默认", () => {
    const ctx: any = makeCtx({ videoSources: [src("cur")] as any });
    const r = applyImportedConfig(ctx, importJson([{ name: "导入http源", api: "http://imp.example.com/api", enabled: true, isDefault: true }]));
    expect(r.rejectedHttp).toBe(1);
    const out = lastVideoSources(ctx);
    expect(out.some((s) => s.api === "http://imp.example.com/api")).toBe(false);
    expect(out.filter((s) => s.isDefault).map((s) => s.id)).toEqual(["cur"]);
  });
  it("无现有默认且导入成人 https isDefault：成人不为默认，补现有常规 https", () => {
    const ctx: any = makeCtx({ videoSources: [src("cur")] as any });
    applyImportedConfig(
      ctx,
      importJson([{ name: "导入成人源", api: "https://imp.example.com/api", enabled: true, isDefault: true, isAdult: true }]),
    );
    const out = lastVideoSources(ctx);
    expect(out.find((s) => s.api === "https://imp.example.com/api")?.isDefault).toBe(false);
    expect(out.filter((s) => s.isDefault).map((s) => s.id)).toEqual(["cur"]);
  });
  it("无现有默认且导入停用 https isDefault：停用不为默认，补现有常规 https", () => {
    const ctx: any = makeCtx({ videoSources: [src("cur")] as any });
    applyImportedConfig(
      ctx,
      importJson([{ name: "导入停用源", api: "https://imp.example.com/api", enabled: false, isDefault: true }]),
    );
    const out = lastVideoSources(ctx);
    expect(out.find((s) => s.api === "https://imp.example.com/api")?.isDefault).toBe(false);
    expect(out.filter((s) => s.isDefault).map((s) => s.id)).toEqual(["cur"]);
  });
  it("导入带代理不改现有代理（setNetworkProxy 不调用）", () => {
    const proxy = { general: "https://my-proxy.example.com", hls: "", auth: false };
    const ctx: any = makeCtx({
      videoSources: [src("cur", { isDefault: true })] as any,
      networkProxy: { ...proxy },
    });
    applyImportedConfig(
      ctx,
      importJson(
        [{ name: "导入源", api: "https://imp.example.com/api", enabled: true, isDefault: true }],
        { proxyBaseUrl: "https://other-proxy.example.com", hlsProxyBaseUrl: "https://hls.example.com", proxyAuthEnabled: true },
      ),
    );
    expect(ctx.setNetworkProxy).not.toHaveBeenCalled();
    expect(ctx.networkProxy).toEqual(proxy);
  });
  it("现有无代理时导入带代理也不静默采纳", () => {
    const ctx: any = makeCtx({ videoSources: [src("cur", { isDefault: true })] as any });
    applyImportedConfig(
      ctx,
      importJson(
        [{ name: "导入源", api: "https://imp.example.com/api", enabled: true }],
        { proxyBaseUrl: "https://other-proxy.example.com", proxyAuthEnabled: true },
      ),
    );
    expect(ctx.setNetworkProxy).not.toHaveBeenCalled();
  });
});

// ---- v3：启动测速最快源胜出（去默认 1.2 秒窗口）、默认兜底、elapsedMs ----
describe("fetchSourceLatest v3（最快非空胜出/默认兜底/elapsedMs）", () => {
  const vod = (id: number, name: string) => ({
    vod_id: id, vod_name: name, vod_pic: "", vod_play_url: "第1集$https://a.com/1.m3u8",
  });
  const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
  afterEach(() => { jest.useRealTimers(); });
  // deferred 定序（CR-20261220）：原 delay 120/150/500 + 墙钟 wall<400
  // 在全量负载下抖动可翻序/超界。改门控控制到达顺序 + 假时钟定 elapsedMs
  // 量级，语义断言不弱化：不等默认=默认未放行时已落定（强于 wall<400），
  // 兜底/空不胜出=门控未放行时未落定。
  const gate = () => {
    let release!: () => void;
    const promise = new Promise<void>((r) => { release = r; });
    return { promise, release: () => release() };
  };
  const flushRounds = async (rounds = 60) => {
    for (let i = 0; i < rounds; i++) await Promise.resolve();
  };

  it("最快非空立即胜出不等默认（默认门控未放行已落定，快源即时回）且带 elapsedMs", async () => {
    jest.useFakeTimers();
    const dGate = gate();
    installFetch(makeFetchMock(async (u) => {
      if (u.includes("d.example.com")) { await dGate.promise; return jsonRes({ list: [vod(1, "默认源片")], class: [] }); }
      return jsonRes({ list: [vod(2, "快源片")], class: [] });
    }));
    let settled: any = null;
    const p = fetchSourceLatest(
      [src("d", { isDefault: true }), src("f")] as any, true, false,
    ).then((r) => { settled = r; return r; });
    // 假时钟下推进微任务/小步定时器让快源链落定（累计推进 <400ms）
    for (let i = 0; i < 60 && !settled; i++) await jest.advanceTimersByTimeAsync(1);
    try {
      // 默认源仍被门控未返回，结果已落定 = 不等默认（原 wall<400 语义）
      expect(settled?.source?.id).toBe("f");
      expect(settled.items[0].title).toBe("快源片");
      expect(typeof settled.elapsedMs).toBe("number");
      expect(settled.elapsedMs).toBeGreaterThanOrEqual(0);
      expect(settled.elapsedMs).toBeLessThan(400);
    } finally {
      dGate.release();
      await p;
    }
  });

  it("快源空/失败时默认源兜底胜出（默认仍在竞速池内）", async () => {
    jest.useFakeTimers();
    const dGate = gate();
    installFetch(makeFetchMock(async (u) => {
      if (u.includes("d.example.com")) { await dGate.promise; return jsonRes({ list: [vod(1, "默认兜底片")], class: [] }); }
      if (u.includes("f.example.com")) return jsonRes({ list: [], class: [] });
      return jsonRes({}, 500);
    }));
    let settled: any = null;
    const p = fetchSourceLatest(
      [src("d", { isDefault: true }), src("f"), src("x")] as any, true, false,
    ).then((r) => { settled = r; return r; });
    await flushRounds(); // 快源空/失败链先落定
    // 默认未放行时不得落定（空/失败不抢先结束，默认仍在池内兜底）
    expect(settled).toBeNull();
    await jest.advanceTimersByTimeAsync(150); // 假时钟定 elapsedMs 量级
    dGate.release();
    const r: any = await p;
    expect(r.source?.id).toBe("d");
    expect(r.items[0].title).toBe("默认兜底片");
    expect(typeof r.elapsedMs).toBe("number");
    expect(r.elapsedMs).toBeGreaterThanOrEqual(100);
  });

  it("空不胜出：即时空源不抢慢的非空源", async () => {
    const dGate = gate();
    installFetch(makeFetchMock(async (u) => {
      if (u.includes("f.example.com")) return jsonRes({ list: [], class: [] });
      await dGate.promise;
      return jsonRes({ list: [vod(3, "慢非空片")], class: [] });
    }));
    let settled: any = null;
    const p = fetchSourceLatest(
      [src("d", { isDefault: true }), src("f")] as any, true, false,
    ).then((r) => { settled = r; return r; });
    await flushRounds(); // 即时空源链先落定
    // 非空源未放行时不得以空落定
    expect(settled).toBeNull();
    dGate.release();
    const r: any = await p;
    // d 慢非空（f 即时空）：胜者必须是 d，不得以空落定
    expect(r.source?.id).toBe("d");
    expect(r.items).toHaveLength(1);
  });

  it("全失败：默认源在池内且进失败清单，逐源清单齐全带 elapsedMs", async () => {
    installFetch(makeFetchMock(async (u) => {
      if (u.includes("d.example.com")) return jsonRes({}, 500);
      if (u.includes("f.example.com")) return jsonRes({ list: [], class: [] });
      throw new Error("network down");
    }));
    const r: any = await fetchSourceLatest(
      [src("d", { isDefault: true }), src("f"), src("x")] as any, true, false,
    );
    expect(r.items).toEqual([]);
    expect(r.source).toBeNull();
    expect(r.failures.map((x: any) => x.id)).toEqual(["d", "f", "x"]);
    expect(r.failures.find((x: any) => x.id === "d")).toMatchObject({ code: "http", httpStatus: 500 });
    expect(typeof r.elapsedMs).toBe("number");
    expect(r.elapsedMs).toBeGreaterThanOrEqual(0);
  });

  it("M3 畸形 list:[null] 不挂死：按空/失败落定进 failures", async () => {
    installFetch(makeFetchMock(async () => jsonRes({ list: [null], class: [] })));
    const r: any = await Promise.race([
      fetchSourceLatest([src("d", { isDefault: true })] as any, true, false),
      delay(1500).then(() => "TIMEOUT"),
    ]);
    expect(r).not.toBe("TIMEOUT");
    expect(r.items).toEqual([]);
    expect(r.source).toBeNull();
    expect(r.failures.map((x: any) => x.id)).toEqual(["d"]);
  });

  it("M3 畸形 list:[null,有效] 过滤坏条目，有效条目胜出不挂死", async () => {
    installFetch(makeFetchMock(async () => jsonRes({ list: [null, vod(9, "有效片"), "junk", 42], class: [] })));
    const r: any = await Promise.race([
      fetchSourceLatest([src("d", { isDefault: true })] as any, true, false),
      delay(1500).then(() => "TIMEOUT"),
    ]);
    expect(r).not.toBe("TIMEOUT");
    expect(r.source?.id).toBe("d");
    expect(r.items.map((i: any) => i.title)).toEqual(["有效片"]);
  });
});

// ---- v3：分类表多源缓存纯函数 ----
describe("mergeCmsClassesCache / freshCachedClasses（分类表多源缓存）", () => {
  const cls = (id: number, name = `类${id}`) => ({ type_id: id, type_name: name });
  // 基线更新（2026-12-21 五问题批推翻旧形状）：分类表规范化后 type_id 转
  // 字符串、缺失 type_pid 记 ""（方案问题4.1）；输入仍用数字形验旧缓存兼容，
  // 期望用规范化形 ncls，断言强度不变（仍全等比对）。
  const ncls = (id: number, name = `类${id}`) => ({ type_id: String(id), type_name: name, type_pid: "" });
  const entry = (savedAt: number, classes: any[] = [cls(1)]) => ({ classes, savedAt });

  it("多条保留：合并新 api 不丢旧条目", () => {
    const prev = { "https://a.example.com/api": entry(1000) };
    const out = mergeCmsClassesCache(prev, "https://b.example.com/api", [cls(2)], 2000);
    expect(Object.keys(out).sort()).toEqual([
      "https://a.example.com/api", "https://b.example.com/api",
    ]);
    expect(out["https://a.example.com/api"].savedAt).toBe(1000);
    expect(out["https://b.example.com/api"]).toEqual({ classes: [ncls(2)], savedAt: 2000 });
  });

  it("同 api 更新：替换 classes 并刷新 savedAt，不增条数", () => {
    const prev = { "https://a.example.com/api": entry(1000, [cls(1)]) };
    const out = mergeCmsClassesCache(prev, "https://a.example.com/api", [cls(5), cls(6)], 3000);
    expect(Object.keys(out)).toEqual(["https://a.example.com/api"]);
    expect(out["https://a.example.com/api"]).toEqual({ classes: [ncls(5), ncls(6)], savedAt: 3000 });
  });

  it("上限 12 条：新增第 13 条淘汰 savedAt 最旧", () => {
    const prev: Record<string, any> = {};
    for (let i = 1; i <= 12; i++) prev[`https://s${i}.example.com/api`] = entry(i * 1000);
    const out = mergeCmsClassesCache(prev, "https://new.example.com/api", [cls(9)], 999000);
    expect(Object.keys(out)).toHaveLength(12);
    expect(out["https://s1.example.com/api"]).toBeUndefined();
    expect(out["https://s2.example.com/api"]).toBeTruthy();
    expect(out["https://new.example.com/api"].savedAt).toBe(999000);
  });

  it("满 12 条时更新最旧条目：刷新 savedAt 后不淘汰任何条目", () => {
    const prev: Record<string, any> = {};
    for (let i = 1; i <= 12; i++) prev[`https://s${i}.example.com/api`] = entry(i * 1000);
    const out = mergeCmsClassesCache(prev, "https://s1.example.com/api", [cls(7)], 999000);
    expect(Object.keys(out)).toHaveLength(12);
    expect(out["https://s1.example.com/api"].savedAt).toBe(999000);
    expect(out["https://s2.example.com/api"]).toBeTruthy();
  });

  it("纯函数不改 prev；空/全坏 classes 不写入不淘汰", () => {
    const prev = { "https://a.example.com/api": entry(1000) };
    const snapshot = JSON.parse(JSON.stringify(prev));
    const out = mergeCmsClassesCache(prev, "https://b.example.com/api", [cls(2)], 2000);
    expect(prev).toEqual(snapshot);
    expect(out).not.toBe(prev);
    expect(mergeCmsClassesCache(prev, "https://b.example.com/api", [], 2000)).toEqual(prev);
    expect(mergeCmsClassesCache(prev, "https://b.example.com/api", [null, {}, { type_id: 0, type_name: "" }], 2000)).toEqual(prev);
    expect(mergeCmsClassesCache(null as any, "https://b.example.com/api", [cls(2)], 2000))
      .toEqual({ "https://b.example.com/api": { classes: [ncls(2)], savedAt: 2000 } });
  });

  it("写入净化：坏元素过滤、type_id 去重，只留有效分类", () => {
    const out = mergeCmsClassesCache({}, "https://a.example.com/api",
      [cls(1), null, { type_id: 1, type_name: "重复" }, { type_id: "x", type_name: "" }, cls(2)], 5000);
    expect(out["https://a.example.com/api"].classes).toEqual([ncls(1), ncls(2)]);
  });

  it("freshCachedClasses：未过期返回净化后分类表", () => {
    // 旧缓存数字 pid 同口径规范化为字符串（2026-12-21 基线更新，见上 ncls 注）
    const e = { classes: [cls(1), null, { ...cls(2), type_pid: 1 }], savedAt: Date.now() - 60 * 1000 };
    expect(freshCachedClasses(e)).toEqual([ncls(1), { ...ncls(2), type_pid: "1" }]);
  });

  it("freshCachedClasses：过期（>24h）不用，返回空表", () => {
    const e = { classes: [cls(1)], savedAt: Date.now() - 24 * 3600 * 1000 - 1000 };
    expect(freshCachedClasses(e)).toEqual([]);
  });

  it("freshCachedClasses：旧格式数组/无 savedAt/null/坏 classes 返回空表", () => {
    expect(freshCachedClasses([cls(1)])).toEqual([]);
    expect(freshCachedClasses({ classes: [cls(1)] })).toEqual([]);
    expect(freshCachedClasses(null)).toEqual([]);
    expect(freshCachedClasses(undefined)).toEqual([]);
    expect(freshCachedClasses({ classes: "junk", savedAt: Date.now() })).toEqual([]);
  });
});

// ---- 审查 L4：存量多默认首个无效 https 压有效默认 ----
describe("sanitizeVideoSources L4（多默认首个无效 https）", () => {
  it("首个成人 https 默认 + 有效默认：有效默认胜出，成人清 flag，只留一个默认", () => {
    const out = sanitizeVideoSources([
      src("adult", { isDefault: true, isAdult: true }),
      src("d", { isDefault: true }),
    ]);
    expect(out.filter((s) => s.isDefault).map((s) => s.id)).toEqual(["d"]);
  });

  it("首个停用 https 默认 + 有效默认：有效默认胜出", () => {
    const out = sanitizeVideoSources([
      src("off", { isDefault: true, enabled: false }),
      src("d", { isDefault: true }),
    ]);
    expect(out.filter((s) => s.isDefault).map((s) => s.id)).toEqual(["d"]);
  });

  it("首个测试 https 默认 + 有效默认：有效默认胜出", () => {
    const out = sanitizeVideoSources([
      src("t", { name: "CF测试源", isDefault: true }),
      src("d", { isDefault: true }),
    ]);
    expect(out.filter((s) => s.isDefault).map((s) => s.id)).toEqual(["d"]);
  });

  it("仅成人 https 默认（无有效默认）：清 flag 并补首个常规 https", () => {
    const out = sanitizeVideoSources([
      src("adult", { isDefault: true, isAdult: true }),
      src("a"),
    ]);
    expect(out.filter((s) => s.isDefault).map((s) => s.id)).toEqual(["a"]);
  });

  it("仅停用 https 默认（无有效默认）：清 flag 并补首个常规 https", () => {
    const out = sanitizeVideoSources([
      src("off", { isDefault: true, enabled: false }),
      src("a"),
    ]);
    expect(out.filter((s) => s.isDefault).map((s) => s.id)).toEqual(["a"]);
  });
});

// ---- 复审新发现（M-A/M-B/L-B/L-D/L-E/L-F）QA 先红用例 ----
// 约定：
// - L-E freshCachedClasses：savedAt 在未来（时钟回拨/手改）视为无效返回 []，
//   不得因 Date.now()-savedAt 为负永不过期。
// - L-D sanitizeVideoSources：存量重复 id（api 不同）去重保首条，后条丢弃。
// - M-A 补表串行换源（owner≠竞速赢家）后数据源切到 owner，内容与分页必须
//   同属 owner：重取 owner 第1页上屏，赢家旧内容清除，分页只追加 owner 第2页。
// - M-B 分类竞速 4 槽按健康序（lastMs）取，慢的默认源不得凭默认优先占槽
//   把快源挤出竞速（当前源置首不变）。
// - L-B 无 meta 旧分类缓存不得绕成人过滤：过滤开时不信任无 meta 缓存
//   （无法证明其写入时过滤口径），不先显、网络失败落失败态不保留旧缓存。
// - L-F probe 排序不得裸 isDefault 优先：http/测试默认源不得抢并发槽，
//   首波 4 槽给 https 常规源（同 orderSourcesForData 口径）。
describe("复审 L-E：freshCachedClasses 未来 savedAt", () => {
  const cls = [{ type_id: 1, type_name: "电影" }];
  it("savedAt 在未来 1 分钟返回空表", () => {
    expect(freshCachedClasses({ classes: cls, savedAt: Date.now() + 60 * 1000 })).toEqual([]);
  });
  it("savedAt 在未来 7 天返回空表（不得永不过期）", () => {
    expect(freshCachedClasses({ classes: cls, savedAt: Date.now() + 7 * 24 * 3600 * 1000 })).toEqual([]);
  });
});

describe("复审 L-D：sanitizeVideoSources 存量重复 id", () => {
  it("重复 id 不同 api：去重保首条（name/api 以首条为准），后条丢弃", () => {
    const out = sanitizeVideoSources([
      { id: "dup", name: "首条源", api: "https://first.example.com/api", enabled: true },
      { id: "dup", name: "后条源", api: "https://second.example.com/api", enabled: true },
      src("other"),
    ]);
    expect(out.map((s) => s.id)).toEqual(["dup", "other"]);
    expect(out[0].name).toBe("首条源");
    expect(out[0].api).toBe("https://first.example.com/api");
  });
  it("重复 id 首条为默认：默认保留在首条，只留一条", () => {
    const out = sanitizeVideoSources([
      src("dup", { isDefault: true }),
      { id: "dup", name: "后条源", api: "https://second.example.com/api", enabled: true },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].isDefault).toBe(true);
    expect(out[0].api).toBe("https://dup.example.com/api");
  });
  it("id 首尾空白视为同一 id 去重保首条", () => {
    const out = sanitizeVideoSources([
      { id: " dup ", name: "首条源", api: "https://first.example.com/api", enabled: true },
      { id: "dup", name: "后条源", api: "https://second.example.com/api", enabled: true },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe("dup");
    expect(out[0].name).toBe("首条源");
  });
});

// 组件级共用：种子化 App（.ts 无 JSX，用 createElement）
const compVod = (id: number, name: string) => ({
  vod_id: id, vod_name: name, vod_pic: "", type_name: "电影",
  vod_year: 2024, vod_hits: 100, vod_play_url: "https://a.com/1.m3u8",
});
async function seedApp(sources: any[], extra: Record<string, any> = {}) {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-video-sources", JSON.stringify(sources));
  for (const [k, v] of Object.entries(extra)) {
    await AsyncStorage.setItem(k, typeof v === "string" ? v : JSON.stringify(v));
  }
}

describe("复审 M-A：补表换源后内容/分页不跨源混拼（组件级）", () => {
  it("全部竞速乙胜、补表串行换甲：内容换甲第1页，分页只追加甲第2页", async () => {
    const A = "https://a.example.com/api";
    const B = "https://b.example.com/api";
    const C = "https://c.example.com/api";
    const classesA = [{ type_id: 6, type_name: "动作片" }, { type_id: 7, type_name: "甲源专属" }];
    const requested: string[] = [];
    let inCat = false;
    let aPgAllowed = false; // 甲 pg 竞速轮恒失败，补表换甲后才放行重取
    // 门控 mock：甲补表 ac=list 与换源重取 pg1 各设一道延迟门，逐段放行。
    // 无门控时乙胜出→补表换甲→重取甲第1页全在微任务内落定，「乙全部片」
    // 瞬态不可观察（waitFor 轮询到时已被甲内容替换）；门控使每段中间态
    // 稳定可断言，断言口径不弱化（终态/分页断言全保留，另加段间断言）。
    let releaseAList!: () => void;
    const aListGate = new Promise<void>((r) => { releaseAList = r; });
    let releaseAPg1!: () => void;
    const aPg1Gate = new Promise<void>((r) => { releaseAPg1 = r; });
    let aPg1GateUsed = false;
    installFetch(makeFetchMock(async (u) => {
      requested.push(u);
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      const isA = u.startsWith(A), isB = u.startsWith(B), isC = u.startsWith(C);
      if (u.includes("ac=list")) {
        if (inCat && isB) { aPgAllowed = true; throw new Error("down"); } // 赢家乙补表失败，串行换甲
        if (inCat && isA) await aListGate; // 门1：甲补表未放行前乙内容稳定上屏
        if (isA) return jsonRes({ class: classesA });
        if (isB) return jsonRes({ class: [{ type_id: 66, type_name: "乙源专属" }] });
        return jsonRes({ class: [{ type_id: 99, type_name: "丙源专属" }] });
      }
      if (u.includes("pg=")) {
        const pg = /[?&]pg=(\d+)/.exec(u)?.[1];
        if (isA) {
          if (!aPgAllowed) throw new Error("down"); // 竞速轮甲失败，换源重取须成功
          if (pg === "1" && !aPg1GateUsed) { aPg1GateUsed = true; await aPg1Gate; } // 门2：重取第1页未放行前甲内容不得上屏
          return pg === "2"
            ? jsonRes({ list: [compVod(102, "甲第二页片")], pagecount: 2 })
            : jsonRes({ list: [compVod(101, "甲全部片")], pagecount: 2 });
        }
        if (isB) return jsonRes({ list: [compVod(200, pg === "2" ? "乙第二页片" : "乙全部片")], pagecount: 3 });
        if (isC) throw new Error("down");
      }
      if (u.includes("ac=videolist")) {
        if (isA) return jsonRes({ list: [compVod(100, "甲最新")], class: classesA, pagecount: 1 });
        return jsonRes({ list: [], class: [], pagecount: 1 }); // 空不胜出，甲为当前源
      }
      return jsonRes({}, 404);
    }));
    await seedApp([
      { id: "s1", name: "甲源", api: A, enabled: true, isDefault: true },
      { id: "s2", name: "乙源", api: B, enabled: true },
      { id: "s3", name: "丙源", api: C, enabled: true },
    ], {
      // 第四批首页为你推荐取数隔离：继续区非空不取分类热门，
      // 防推荐 pg=1 抢占门控/污染分类 pg 计数（本例只验分类链）
      "luna-watch-history": [{
        id: "cms-900", title: "继续隔离片", poster: "https://img.example.com/p.jpg",
        category: "电影", progress: 40, currentEpisode: 1, episodes: 3,
        watchedAt: Date.now(), timeLeft: "", cmsId: "900",
        cmsSourceApi: "https://a.example.com/api", cmsSourceName: "甲源",
      }],
    });
    const u = await render(createElement(App));
    await waitFor(() => u.getByText("甲最新"), { timeout: 8000 });
    const aListBefore = requested.filter((x) => x.startsWith(A) && x.includes("ac=list")).length;
    inCat = true;
    try {
      await fireEvent.press(u.getByLabelText("分类"));
      // 段1（门1未放行）：乙竞速胜出内容稳定上屏，甲补表已发出但未落定，
      // 甲内容不得提前上屏
      await waitFor(() => u.getByText("乙全部片"), { timeout: 8000 });
      await waitFor(
        () => expect(requested.filter((x) => x.startsWith(A) && x.includes("ac=list")).length)
          .toBeGreaterThan(aListBefore),
        { timeout: 8000 },
      );
      u.getByText("乙全部片");
      expect(u.queryByText("甲全部片")).toBeNull();
      // 竞速轮甲 pg1 次数不定（effect 重跑可多轮），以门1段末为基线：
      // 放行后新增的甲 pg1 只能是换源重取，恰 +1
      const aPg1AtGate = requested.filter((x) => x.startsWith(A) && x.includes("pg=1")).length;
      // 放行门1：补表串行换甲，须以 owner 甲单源重取第1页（pg1 请求数+1）
      await act(async () => { releaseAList(); });
      await waitFor(
        () => expect(requested.filter((x) => x.startsWith(A) && x.includes("pg=1")).length)
          .toBe(aPg1AtGate + 1),
        { timeout: 8000 },
      );
      // 段2（门2未放行）：重取已发出但甲内容未上屏，不得拿乙内容冒充落定
      expect(u.queryByText("甲全部片")).toBeNull();
      // 放行门2：补表换甲完成（甲分类表上屏）后，内容必须同属甲，不得留乙内容
      await act(async () => { releaseAPg1(); });
      await waitFor(() => u.getByLabelText("甲源专属"), { timeout: 8000 });
      await waitFor(() => u.getByText("甲全部片"), { timeout: 3000 });
      expect(u.queryByText("乙全部片")).toBeNull();
      // 分页：甲第2页追加到甲第1页，不向乙取页、不混乙条目
      await fireEvent.press(u.getByText("加载更多"));
      await waitFor(() => u.getByText("甲第二页片"), { timeout: 8000 });
      expect(u.queryByText("乙第二页片")).toBeNull();
      expect(u.queryByText("乙全部片")).toBeNull();
      expect(requested.some((x) => x.startsWith(B) && x.includes("pg=2"))).toBe(false);
    } finally {
      // 断言失败也放行两门，防挂起请求占全局 fetch 槽污染后续用例
      releaseAList();
      releaseAPg1();
    }
  });
});

describe("复审 M-B：分类竞速健康序不被默认优先覆盖（组件级）", () => {
  it("慢默认（lastMs 7000）不占 4 槽，快源3 进竞速、快源4 槽外", async () => {
    const A = "https://a.example.com/api";
    const D = "https://d.example.com/api";
    const F = (n: number) => `https://f${n}.example.com/api`;
    const classesA = [{ type_id: 6, type_name: "动作片" }];
    const requested: string[] = [];
    installFetch(makeFetchMock(async (u) => {
      requested.push(u);
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("ac=list")) return jsonRes({ class: classesA });
      if (u.includes("pg=")) return jsonRes({ list: [compVod(300, "分类片")], pagecount: 1 });
      if (u.includes("ac=videolist")) {
        if (u.startsWith(A)) return jsonRes({ list: [compVod(100, "甲最新")], class: classesA, pagecount: 1 });
        return jsonRes({ list: [], class: [], pagecount: 1 }); // 空不胜出，甲为当前源
      }
      return jsonRes({}, 404);
    }));
    const now = Date.now();
    const health: any = { [D]: { fails: 0, lastMs: 7000, lastOkAt: now }, [A]: { fails: 0, lastMs: 200, lastOkAt: now } };
    [1, 2, 3, 4].forEach((n) => { health[F(n)] = { fails: 0, lastMs: n * 100, lastOkAt: now }; });
    await seedApp(
      [
        { id: "s1", name: "甲源", api: A, enabled: true },
        { id: "sd", name: "慢默认源", api: D, enabled: true, isDefault: true },
        ...[1, 2, 3, 4].map((n) => ({ id: `f${n}`, name: `快源${n}`, api: F(n), enabled: true })),
      ],
      { "luna-source-health": health },
    );
    const u = await render(createElement(App));
    await waitFor(() => u.getByText("甲最新"), { timeout: 8000 });
    requested.length = 0;
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(
      () => expect(requested.filter((x) => x.includes("pg=")).length).toBeGreaterThanOrEqual(4),
      { timeout: 8000 },
    );
    const pgHosts = requested.filter((x) => x.includes("pg="));
    expect(pgHosts.some((x) => x.startsWith(F(3)))).toBe(true);
    expect(pgHosts.some((x) => x.startsWith(D))).toBe(false);
    expect(pgHosts.some((x) => x.startsWith(F(4)))).toBe(false);
  });
});

describe("复审 L-B：无 meta 旧分类缓存不绕成人过滤（组件级）", () => {
  it("成人过滤开 + 无 meta 缓存：不先显旧缓存，网络失败落失败态", async () => {
    const A = "https://a.example.com/api";
    const classesA = [{ type_id: 6, type_name: "动作片" }];
    installFetch(makeFetchMock(async (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("ac=list")) return jsonRes({ class: classesA });
      if (u.includes("pg=")) throw new Error("down");
      if (u.includes("ac=videolist")) return jsonRes({ list: [compVod(100, "甲最新")], class: classesA, pagecount: 1 });
      return jsonRes({}, 404);
    }));
    await seedApp(
      [{ id: "s1", name: "甲源", api: A, enabled: true, isDefault: true }],
      {
        "luna-category-cache": {
          // 旧格式无 meta：无法证明写入时成人过滤口径，过滤开时不得信任
          [`${A}|全部`]: { list: [compVod(601, "旧缓存片")], pagecount: 1, savedAt: Date.now() },
        },
      },
    );
    const u = await render(createElement(App));
    await waitFor(() => u.getByText("甲最新"), { timeout: 8000 });
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByText(/加载失败/), { timeout: 3000 });
    expect(u.queryByText("旧缓存片")).toBeNull();
  });
});

describe("复审 L-F：probe 排序不裸 isDefault 优先（hook 级）", () => {
  const ProbeHarness = ({ sources, onReady }: any) => {
    const { probe } = useSourceProbes(sources, true, false);
    onReady(probe);
    return null;
  };
  const firstWave = async (sources: any[]) => {
    const requested: string[] = [];
    const releasers: Array<() => void> = [];
    installFetch(makeFetchMock((u) => {
      requested.push(u);
      return new Promise((resolve) => releasers.push(() => resolve(jsonRes({ list: [] }))));
    }));
    let probeFn: any = null;
    const u = await render(createElement(ProbeHarness, { sources, onReady: (p: any) => { probeFn = p; } }));
    await act(async () => { probeFn("目标片"); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const wave = [...requested];
    // 放行挂起请求释放全局 fetch 槽，避免污染后续用例
    await act(async () => { releasers.forEach((r) => r()); await Promise.resolve(); });
    u.unmount();
    return wave;
  };

  it("http 默认源不抢首波槽：首波 4 请求全为 https 常规源", async () => {
    const wave = await firstWave([
      httpSrc("h", { isDefault: true }),
      src("r1"), src("r2"), src("r3"), src("r4"),
    ]);
    expect(wave).toHaveLength(4);
    expect(wave.some((x) => x.startsWith("http://h.example.com"))).toBe(false);
    ["r1", "r2", "r3", "r4"].forEach((id) =>
      expect(wave.some((x) => x.startsWith(`https://${id}.example.com`))).toBe(true));
  });

  it("测试默认源不抢首波槽：首波 4 请求全为 https 常规源", async () => {
    const wave = await firstWave([
      src("t", { name: "CF测试源", isDefault: true }),
      src("r1"), src("r2"), src("r3"), src("r4"),
    ]);
    expect(wave).toHaveLength(4);
    expect(wave.some((x) => x.startsWith("https://t.example.com"))).toBe(false);
    ["r1", "r2", "r3", "r4"].forEach((id) =>
      expect(wave.some((x) => x.startsWith(`https://${id}.example.com`))).toBe(true));
  });
});

// ---- 终审 Medium-1：缓存表 videolist 空后 ac=list 刷新失败被吞记 empty 致假空态 ----
// 约定：候选缓存表命中（跳 ac=list 按缓存 id 取 videolist）返回空时，须回源
// ac=list 刷新确认 id 未失效；刷新失败 = 未能确认真空，记失败落失败态，
// 不得按 empty 落空态（当前源真空也不能掩盖候选的未确认）。
describe("终审 Medium-1：缓存表空后刷新 ac=list 失败落失败态（组件级）", () => {
  it("甲真空（刷新同 id 确认）+ 乙缓存表命中 videolist 空、刷新 ac=list 失败 → 失败态非空态", async () => {
    const A = "https://a.example.com/api";
    const B = "https://b.example.com/api";
    const classesA = [{ type_id: 6, type_name: "动作片" }];
    const requested: string[] = [];
    let inSpecific = false;
    installFetch(makeFetchMock(async (u) => {
      requested.push(u);
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      const isA = u.startsWith(A);
      if (u.includes("ac=list")) {
        // 甲表恒可取（首页分类表 + 具体签空后刷新同 id=6 确认真空）；
        // 乙 ac=list 恒失败：具体签只能靠缓存表命中，空后刷新必失败
        if (isA) return jsonRes({ class: classesA });
        throw new Error("down");
      }
      if (u.includes("pg=")) {
        if (inSpecific) return jsonRes({ list: [], pagecount: 1 }); // 甲 t=6 / 乙 t=66 均空
        if (isA) return jsonRes({ list: [compVod(100, "甲全部片")], pagecount: 1 });
        return jsonRes({ list: [], pagecount: 1 });
      }
      if (u.includes("ac=videolist")) {
        if (isA) return jsonRes({ list: [compVod(100, "甲最新")], class: classesA, pagecount: 1 });
        return jsonRes({ list: [], class: [], pagecount: 1 }); // 乙空不胜出，甲为当前源
      }
      return jsonRes({}, 404);
    }));
    await seedApp(
      [
        { id: "s1", name: "甲源", api: A, enabled: true, isDefault: true },
        { id: "s2", name: "乙源", api: B, enabled: true },
      ],
      {
        // 乙未过期缓存表：动作片 t=66（与甲 t=6 不同，证明按乙本源缓存 id 取数）
        "luna-cms-classes": {
          [B]: { classes: [{ type_id: 66, type_name: "动作片" }], savedAt: Date.now() },
        },
      },
    );
    const u = await render(createElement(App));
    await waitFor(() => u.getByText("甲最新"), { timeout: 8000 });
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByText("甲全部片"), { timeout: 8000 });
    await waitFor(() => u.getByLabelText("动作片"), { timeout: 8000 });
    requested.length = 0;
    inSpecific = true;
    await fireEvent.press(u.getByLabelText("动作片"));
    // 路径实锤：乙跳 ac=list 按缓存 t=66 取 videolist（空）→ 回源 ac=list 刷新（失败）；
    // 甲 t=6 空 → 刷新同 id 确认真空。乙未确认真空须落失败态，不得假空态。
    await waitFor(
      () => {
        expect(requested.some((x) => x.startsWith(B) && x.includes("t=66"))).toBe(true);
        expect(requested.some((x) => x.startsWith(B) && x.includes("ac=list"))).toBe(true);
        expect(requested.some((x) => x.startsWith(A) && x.includes("t=6"))).toBe(true);
        expect(u.queryByText("该分类下暂无内容")).toBeNull();
        expect(u.queryByText(/加载失败/)).not.toBeNull();
      },
      { timeout: 5000 },
    );
  });
});

// ---- 第4轮清 Low1/Low2（架构师方案）QA 先红用例 ----
// Low1 videolist 空封顶假空态：空分级 confirmed/unknown——resolvedAt<deadline
//   且未 abort 才 confirmed；缓存 id 空未刷新确认记 fail/unknown；聚合
//   unknown>0 落失败态；「全部」竞速同构。门控 fetch 不认 abort signal，
//   封顶后放行空响应 = 响应与封顶 abort 竞速落定（resolvedAt>=deadline），
//   不得记 confirmed 空。7.9s（deadline 前）放行真空仍须 ok 空态。
// Low2 离页补表 ownerOnly：会话 generation 守卫——补表过期（离页后迟到）
//   只缓存落盘，不设 ownerOnly/不切 active/无 Toast；重进 4 源竞速；
//   离页重进新轮旧补表不劫持新轮；同会话 M-A ownerOnly 单源保留。
// 性能：假时钟推进封顶 + 门控/条件等待，禁真实等待（规范 7.4）。
const r4FakeTimers = () =>
  jest.useFakeTimers({
    doNotFake: [
      "requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
      "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime",
    ] as any,
  });
const r4FlushUntil = async (cond: () => boolean, label: string, rounds = 500) => {
  for (let i = 0; i < rounds && !cond(); i++) {
    await act(async () => { await Promise.resolve(); });
  }
  if (!cond()) throw new Error(`r4FlushUntil 超时未满足: ${label}`);
};
const r4FlushRounds = async (rounds = 60) => {
  for (let i = 0; i < rounds; i++) await act(async () => { await Promise.resolve(); });
};
const r4Advance = async (ms: number) => {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  await r4FlushRounds(20);
};
const r4Gate = () => {
  let release!: () => void;
  const promise = new Promise<void>((r) => { release = r; });
  return { promise, release: () => release() };
};
const R4A = "https://a.example.com/api";
const R4B = "https://b.example.com/api";
const R4C = "https://c.example.com/api";
const R4D = "https://d.example.com/api";
const r4ClassesA = [{ type_id: 6, type_name: "动作片" }];
// 空态与失败态都带「加载失败，点击重试」条，区分只看空态文案有无；
// 无代理 Toast 文案也含「加载失败」可与失败条并存，故失败判定用 queryAllByText 长度
const r4Settled = (u: any) =>
  !!u.queryByText("该分类下暂无内容") || u.queryAllByText(/加载失败/).length > 0;
const r4ExpectFail = (u: any) => {
  expect(u.queryByText("该分类下暂无内容")).toBeNull();
  expect(u.queryAllByText(/加载失败/).length).toBeGreaterThan(0);
};
const r4ExpectEmptyOk = (u: any) => {
  expect(u.queryByText("该分类下暂无内容")).not.toBeNull();
};

describe("第4轮 Low1：videolist 空封顶分级 confirmed/unknown（组件级）", () => {
  afterEach(() => { jest.useRealTimers(); });

  it("单候选空封顶无刷新→fail（当前源表 id 空在封顶后落定不记 confirmed）", async () => {
    const gate = r4Gate();
    const requested: string[] = [];
    installFetch(makeFetchMock(async (u) => {
      requested.push(u);
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("ac=list")) return jsonRes({ class: r4ClassesA });
      if (u.includes("t=6")) { await gate.promise; return jsonRes({ list: [], pagecount: 1 }); }
      if (u.includes("pg=")) return jsonRes({ list: [compVod(100, "甲全部片")], pagecount: 1 });
      if (u.includes("ac=videolist")) return jsonRes({ list: [compVod(100, "甲最新")], class: r4ClassesA, pagecount: 1 });
      return jsonRes({}, 404);
    }));
    await seedApp([{ id: "s1", name: "甲源", api: R4A, enabled: true, isDefault: true }]);
    const u = await render(createElement(App));
    await waitFor(() => u.getByText("甲最新"), { timeout: 8000 });
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByText("甲全部片"), { timeout: 8000 });
    await waitFor(() => u.getByLabelText("动作片"), { timeout: 8000 });
    const listBefore = requested.filter((x) => x.includes("ac=list")).length;
    try {
      r4FakeTimers();
      await fireEvent.press(u.getByLabelText("动作片"));
      await r4FlushUntil(() => requested.some((x) => x.includes("t=6")), "具体签 videolist 已发出");
      await r4Advance(8000); // 封顶 abort 后才放行空响应
      gate.release();
      await r4FlushUntil(() => r4Settled(u), "具体签落定");
      // 封顶后无刷新确认（ac=list 不新增），unknown>0 须落失败态非假空态
      expect(requested.filter((x) => x.includes("ac=list")).length).toBe(listBefore);
      r4ExpectFail(u);
    } finally {
      gate.release();
      jest.useRealTimers();
    }
  });

  it("唯一缓存候选空封顶无刷新→fail（甲 confirmed 真空不掩盖乙 unknown）", async () => {
    const gate = r4Gate();
    const requested: string[] = [];
    installFetch(makeFetchMock(async (u) => {
      requested.push(u);
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      const isA = u.startsWith(R4A);
      if (u.includes("ac=list")) {
        if (isA) return jsonRes({ class: r4ClassesA });
        return jsonRes({ class: [{ type_id: 66, type_name: "动作片" }] });
      }
      if (u.includes("t=66")) { await gate.promise; return jsonRes({ list: [], pagecount: 1 }); }
      if (u.includes("t=6")) return jsonRes({ list: [], pagecount: 1 }); // 甲空后刷新同 id 确认真空
      if (u.includes("pg=")) {
        return isA
          ? jsonRes({ list: [compVod(100, "甲全部片")], pagecount: 1 })
          : jsonRes({ list: [], pagecount: 1 });
      }
      if (u.includes("ac=videolist")) {
        return isA
          ? jsonRes({ list: [compVod(100, "甲最新")], class: r4ClassesA, pagecount: 1 })
          : jsonRes({ list: [], class: [], pagecount: 1 });
      }
      return jsonRes({}, 404);
    }));
    await seedApp(
      [
        { id: "s1", name: "甲源", api: R4A, enabled: true, isDefault: true },
        { id: "s2", name: "乙源", api: R4B, enabled: true },
      ],
      { "luna-cms-classes": { [R4B]: { classes: [{ type_id: 66, type_name: "动作片" }], savedAt: Date.now() } } },
    );
    const u = await render(createElement(App));
    await waitFor(() => u.getByText("甲最新"), { timeout: 8000 });
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByText("甲全部片"), { timeout: 8000 });
    await waitFor(() => u.getByLabelText("动作片"), { timeout: 8000 });
    requested.length = 0;
    try {
      r4FakeTimers();
      await fireEvent.press(u.getByLabelText("动作片"));
      // 乙跳 ac=list 按缓存 t=66 取数（门控），甲 t=6 空后刷新同 id 确认
      await r4FlushUntil(
        () => requested.some((x) => x.startsWith(R4B) && x.includes("t=66"))
          && requested.some((x) => x.startsWith(R4A) && x.includes("ac=list")),
        "乙缓存 id 取数已发出且甲已刷新确认",
      );
      await r4Advance(8000);
      gate.release();
      await r4FlushUntil(() => r4Settled(u), "具体签落定");
      // 乙缓存 id 空封顶未刷新确认 = unknown，聚合 unknown>0 落失败态
      expect(requested.some((x) => x.startsWith(R4B) && x.includes("ac=list"))).toBe(false);
      r4ExpectFail(u);
    } finally {
      gate.release();
      jest.useRealTimers();
    }
  });

  it("7.9s 真空→ok 空态（resolvedAt<deadline 且未 abort 为 confirmed）", async () => {
    const gate = r4Gate();
    const requested: string[] = [];
    installFetch(makeFetchMock(async (u) => {
      requested.push(u);
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("ac=list")) return jsonRes({ class: r4ClassesA });
      if (u.includes("t=6")) { await gate.promise; return jsonRes({ list: [], pagecount: 1 }); }
      if (u.includes("pg=")) return jsonRes({ list: [compVod(100, "甲全部片")], pagecount: 1 });
      if (u.includes("ac=videolist")) return jsonRes({ list: [compVod(100, "甲最新")], class: r4ClassesA, pagecount: 1 });
      return jsonRes({}, 404);
    }));
    await seedApp([{ id: "s1", name: "甲源", api: R4A, enabled: true, isDefault: true }]);
    const u = await render(createElement(App));
    await waitFor(() => u.getByText("甲最新"), { timeout: 8000 });
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByText("甲全部片"), { timeout: 8000 });
    await waitFor(() => u.getByLabelText("动作片"), { timeout: 8000 });
    try {
      r4FakeTimers();
      await fireEvent.press(u.getByLabelText("动作片"));
      await r4FlushUntil(() => requested.some((x) => x.includes("t=6")), "具体签 videolist 已发出");
      await r4Advance(7900); // deadline 前 100ms 放行真空，刷新同 id 确认
      gate.release();
      await r4FlushUntil(() => !!u.queryByText("该分类下暂无内容"), "真空空态上屏");
      r4ExpectEmptyOk(u);
    } finally {
      gate.release();
      jest.useRealTimers();
    }
  });

  it("多候选 1 空其余封顶 abort→fail（abort 腿记 unknown，聚合不落空态）", async () => {
    const gateB = r4Gate();
    const gateC = r4Gate();
    const requested: string[] = [];
    installFetch(makeFetchMock(async (u) => {
      requested.push(u);
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      const isA = u.startsWith(R4A), isB = u.startsWith(R4B);
      if (u.includes("ac=list")) {
        if (isA) return jsonRes({ class: r4ClassesA });
        if (isB) return jsonRes({ class: [{ type_id: 66, type_name: "动作片" }] });
        return jsonRes({ class: [{ type_id: 77, type_name: "动作片" }] });
      }
      if (u.includes("t=66")) { await gateB.promise; return jsonRes({ list: [], pagecount: 1 }); }
      if (u.includes("t=77")) { await gateC.promise; return jsonRes({ list: [], pagecount: 1 }); }
      if (u.includes("t=6")) return jsonRes({ list: [], pagecount: 1 }); // 甲 confirmed 真空
      if (u.includes("pg=")) {
        return isA
          ? jsonRes({ list: [compVod(100, "甲全部片")], pagecount: 1 })
          : jsonRes({ list: [], pagecount: 1 });
      }
      if (u.includes("ac=videolist")) {
        return isA
          ? jsonRes({ list: [compVod(100, "甲最新")], class: r4ClassesA, pagecount: 1 })
          : jsonRes({ list: [], class: [], pagecount: 1 });
      }
      return jsonRes({}, 404);
    }));
    await seedApp([
      { id: "s1", name: "甲源", api: R4A, enabled: true, isDefault: true },
      { id: "s2", name: "乙源", api: R4B, enabled: true },
      { id: "s3", name: "丙源", api: R4C, enabled: true },
    ]);
    const u = await render(createElement(App));
    await waitFor(() => u.getByText("甲最新"), { timeout: 8000 });
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByText("甲全部片"), { timeout: 8000 });
    await waitFor(() => u.getByLabelText("动作片"), { timeout: 8000 });
    requested.length = 0;
    try {
      r4FakeTimers();
      await fireEvent.press(u.getByLabelText("动作片"));
      await r4FlushUntil(
        () => requested.some((x) => x.includes("t=66")) && requested.some((x) => x.includes("t=77")),
        "乙丙 videolist 已发出",
      );
      await r4Advance(8000); // 乙丙被封顶 abort，空响应迟到落定记 unknown
      gateB.release();
      gateC.release();
      await r4FlushUntil(() => r4Settled(u), "具体签落定");
      r4ExpectFail(u);
    } finally {
      gateB.release();
      gateC.release();
      jest.useRealTimers();
    }
  });

  it("全部竞速同构：空封顶后落定→fail（不记 confirmed）", async () => {
    const gate = r4Gate();
    const requested: string[] = [];
    let inCat = false;
    installFetch(makeFetchMock(async (u) => {
      requested.push(u);
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("ac=list")) return jsonRes({ class: r4ClassesA });
      if (inCat && u.includes("pg=")) { await gate.promise; return jsonRes({ list: [], pagecount: 1 }); }
      if (u.includes("ac=videolist")) return jsonRes({ list: [compVod(100, "甲最新")], class: r4ClassesA, pagecount: 1 });
      return jsonRes({}, 404);
    }));
    await seedApp([{ id: "s1", name: "甲源", api: R4A, enabled: true, isDefault: true }]);
    const u = await render(createElement(App));
    await waitFor(() => u.getByText("甲最新"), { timeout: 8000 });
    inCat = true;
    try {
      r4FakeTimers();
      await fireEvent.press(u.getByLabelText("分类"));
      await r4FlushUntil(() => requested.some((x) => x.includes("pg=1")), "全部竞速已发出");
      await r4Advance(8000);
      gate.release();
      await r4FlushUntil(() => r4Settled(u), "全部落定");
      r4ExpectFail(u);
    } finally {
      gate.release();
      jest.useRealTimers();
    }
  });

  it("全部竞速同构：7.9s 真空→ok 空态", async () => {
    const gate = r4Gate();
    const requested: string[] = [];
    let inCat = false;
    installFetch(makeFetchMock(async (u) => {
      requested.push(u);
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("ac=list")) return jsonRes({ class: r4ClassesA });
      if (inCat && u.includes("pg=")) { await gate.promise; return jsonRes({ list: [], pagecount: 1 }); }
      if (u.includes("ac=videolist")) return jsonRes({ list: [compVod(100, "甲最新")], class: r4ClassesA, pagecount: 1 });
      return jsonRes({}, 404);
    }));
    await seedApp([{ id: "s1", name: "甲源", api: R4A, enabled: true, isDefault: true }]);
    const u = await render(createElement(App));
    await waitFor(() => u.getByText("甲最新"), { timeout: 8000 });
    inCat = true;
    try {
      r4FakeTimers();
      await fireEvent.press(u.getByLabelText("分类"));
      await r4FlushUntil(() => requested.some((x) => x.includes("pg=1")), "全部竞速已发出");
      await r4Advance(7900);
      gate.release();
      await r4FlushUntil(() => !!u.queryByText("该分类下暂无内容"), "全部真空空态上屏");
      r4ExpectEmptyOk(u);
    } finally {
      gate.release();
      jest.useRealTimers();
    }
  });

  it("刷新确认同 id 空→ok（缓存候选空后 ac=list 同 id 确认记 confirmed）", async () => {
    const requested: string[] = [];
    let inSpecific = false;
    installFetch(makeFetchMock(async (u) => {
      requested.push(u);
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      const isA = u.startsWith(R4A);
      if (u.includes("ac=list")) {
        if (isA) return jsonRes({ class: r4ClassesA });
        return jsonRes({ class: [{ type_id: 66, type_name: "动作片" }] }); // 刷新同 id=66
      }
      if (inSpecific && (u.includes("t=6") || u.includes("t=66"))) {
        return jsonRes({ list: [], pagecount: 1 });
      }
      if (u.includes("pg=")) {
        return isA
          ? jsonRes({ list: [compVod(100, "甲全部片")], pagecount: 1 })
          : jsonRes({ list: [], pagecount: 1 });
      }
      if (u.includes("ac=videolist")) {
        return isA
          ? jsonRes({ list: [compVod(100, "甲最新")], class: r4ClassesA, pagecount: 1 })
          : jsonRes({ list: [], class: [], pagecount: 1 });
      }
      return jsonRes({}, 404);
    }));
    await seedApp(
      [
        { id: "s1", name: "甲源", api: R4A, enabled: true, isDefault: true },
        { id: "s2", name: "乙源", api: R4B, enabled: true },
      ],
      { "luna-cms-classes": { [R4B]: { classes: [{ type_id: 66, type_name: "动作片" }], savedAt: Date.now() } } },
    );
    const u = await render(createElement(App));
    await waitFor(() => u.getByText("甲最新"), { timeout: 8000 });
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByText("甲全部片"), { timeout: 8000 });
    await waitFor(() => u.getByLabelText("动作片"), { timeout: 8000 });
    requested.length = 0;
    inSpecific = true;
    await fireEvent.press(u.getByLabelText("动作片"));
    await waitFor(() => u.getByText("该分类下暂无内容"), { timeout: 8000 });
    // 路径实锤：乙按缓存 t=66 空 → ac=list 刷新同 id 确认，不再重试 videolist
    expect(requested.filter((x) => x.startsWith(R4B) && x.includes("t=66"))).toHaveLength(1);
    expect(requested.filter((x) => x.startsWith(R4B) && x.includes("ac=list"))).toHaveLength(1);
    r4ExpectEmptyOk(u);
  });
});

// Low2 共用场景：全部竞速乙胜、补表串行乙失败→甲 ac=list 门控挂起。
// 甲补表返回带「甲补表专属」的新表（与首页旧表区分，验缓存落盘）。
async function r4SetupLow2() {
  const requested: string[] = [];
  const gates: Array<() => void> = [];
  let inCat = false;
  let aPgAllowed = false;
  const classesA2 = [
    { type_id: 6, type_name: "动作片" },
    { type_id: 7, type_name: "甲补表专属" },
  ];
  installFetch(makeFetchMock(async (u) => {
    requested.push(u);
    if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
    const isA = u.startsWith(R4A), isB = u.startsWith(R4B);
    if (u.includes("ac=list")) {
      if (inCat && isB) throw new Error("down"); // 赢家乙补表失败，串行换甲
      if (inCat && isA) {
        await new Promise<void>((r) => { gates.push(r); });
        return jsonRes({ class: classesA2 });
      }
      if (isA) return jsonRes({ class: r4ClassesA });
      if (isB) return jsonRes({ class: [{ type_id: 66, type_name: "乙源专属" }] });
      return jsonRes({ class: [{ type_id: 99, type_name: "其他专属" }] });
    }
    if (u.includes("pg=")) {
      if (isA) {
        if (!aPgAllowed) throw new Error("down");
        return jsonRes({ list: [compVod(101, "甲全部片")], pagecount: 1 });
      }
      if (isB) return jsonRes({ list: [compVod(200, "乙全部片")], pagecount: 1 });
      throw new Error("down");
    }
    if (u.includes("ac=videolist")) {
      if (isA) return jsonRes({ list: [compVod(100, "甲最新")], class: r4ClassesA, pagecount: 1 });
      return jsonRes({ list: [], class: [], pagecount: 1 }); // 空不胜出，甲为当前源
    }
    return jsonRes({}, 404);
  }));
  await seedApp([
    { id: "s1", name: "甲源", api: R4A, enabled: true, isDefault: true },
    { id: "s2", name: "乙源", api: R4B, enabled: true },
    { id: "s3", name: "丙源", api: R4C, enabled: true },
    { id: "s4", name: "丁源", api: R4D, enabled: true },
  ], {
      // 第四批首页为你推荐取数隔离：继续区非空不取分类热门，
      // 防推荐 pg=1 抢占门控/污染分类 pg 计数（本例只验分类链）
      "luna-watch-history": [{
        id: "cms-900", title: "继续隔离片", poster: "https://img.example.com/p.jpg",
        category: "电影", progress: 40, currentEpisode: 1, episodes: 3,
        watchedAt: Date.now(), timeLeft: "", cmsId: "900",
        cmsSourceApi: "https://a.example.com/api", cmsSourceName: "甲源",
      }],
    });
  const u = await render(createElement(App));
  await waitFor(() => u.getByText("甲最新"), { timeout: 8000 });
  inCat = true;
  await fireEvent.press(u.getByLabelText("分类"));
  await waitFor(() => u.getByText("乙全部片"), { timeout: 8000 });
  await waitFor(() => expect(gates.length).toBeGreaterThanOrEqual(1), { timeout: 8000 });
  return {
    u, requested, gates,
    setAPgAllowed: (v: boolean) => { aPgAllowed = v; },
    releaseAll: () => gates.forEach((r) => r()),
    pgHostsSince: (mark: number) =>
      requested.slice(mark).filter((x) => x.includes("pg="))
        .map((x) => [R4A, R4B, R4C, R4D].find((h) => x.startsWith(h)) || x),
  };
}
const r4WaitClassesPersisted = async () => {
  for (let i = 0; i < 200; i++) {
    const raw = await AsyncStorage.getItem("luna-cms-classes");
    if (raw && raw.includes("甲补表专属")) return;
    await act(async () => { await Promise.resolve(); });
  }
  throw new Error("甲补表未落盘 luna-cms-classes");
};

describe("第4轮 Low2：离页补表 generation 守卫（组件级）", () => {
  it("补表离页迟到无 Toast 且缓存落盘（不切 active/ownerOnly 见重进用例）", async () => {
    const s = await r4SetupLow2();
    try {
      await fireEvent.press(s.u.getByLabelText("首页"));
      await waitFor(() => s.u.getByText("甲最新"), { timeout: 8000 });
      await act(async () => { s.gates[0](); });
      await r4WaitClassesPersisted(); // 过期补表只缓存落盘
      await r4FlushRounds(60); // 给误切 active/Toast 的实现留落定轮次
      expect(s.u.queryByText("已切换数据源：甲源")).toBeNull();
      s.u.getByText("甲最新"); // 仍在首页，未被迟到补表劫持
    } finally {
      s.releaseAll();
      await r4FlushRounds(20);
    }
  });

  it("离页迟到后重进 4 源竞速（ownerOnly 未残留、active 未被切走）", async () => {
    const s = await r4SetupLow2();
    try {
      await fireEvent.press(s.u.getByLabelText("首页"));
      await waitFor(() => s.u.getByText("甲最新"), { timeout: 8000 });
      await act(async () => { s.gates[0](); });
      await r4WaitClassesPersisted();
      await r4FlushRounds(60);
      const lateToastShown = !!s.u.queryByText("已切换数据源：甲源"); // 先捕获布尔，后断言（元素引用会被后续 Toast 复用改文案）
      const mark = s.requested.length;
      await fireEvent.press(s.u.getByLabelText("分类"));
      await r4FlushUntil(
        () => new Set(s.pgHostsSince(mark)).size >= 4 || !!s.u.queryByText(/加载失败/),
        "重进竞速发出或落失败态",
      );
      await r4FlushRounds(40);
      // 重进须 4 源竞速且 active 仍为乙（乙置首）：不得被迟到补表锁甲单源/切 active 到甲
      expect(new Set(s.pgHostsSince(mark))).toEqual(new Set([R4A, R4B, R4C, R4D]));
      expect(s.pgHostsSince(mark)[0]).toBe(R4B);
      expect(lateToastShown).toBe(false);
    } finally {
      s.releaseAll();
      await r4FlushRounds(20);
    }
  });

  it("离页重进新轮旧补表不劫持（新轮补表仍可同会话换源）", async () => {
    const s = await r4SetupLow2();
    try {
      await fireEvent.press(s.u.getByLabelText("首页"));
      await waitFor(() => s.u.getByText("甲最新"), { timeout: 8000 });
      await fireEvent.press(s.u.getByLabelText("分类"));
      // 新轮：乙再胜、新轮补表甲 ac=list 再次门控（gates 增至 ≥2）
      await waitFor(() => expect(s.gates.length).toBeGreaterThanOrEqual(2), { timeout: 8000 });
      await waitFor(() => s.u.getByText("乙全部片"), { timeout: 8000 });
      expect(s.u.queryByText("已切换数据源：甲源")).toBeNull();
      // 放行旧轮补表：generation 过期，不得切 active/Toast/上甲表
      await act(async () => { s.gates[0](); });
      await r4WaitClassesPersisted();
      await r4FlushRounds(60);
      // 先捕获旧轮劫持证据、后断言：新轮段先红阶段也要跑到
      const oldToastShown = !!s.u.queryByText("已切换数据源：甲源");
      const oldChipShown = !!s.u.queryByLabelText("甲补表专属");
      const oldContentShown = !!s.u.queryByText("甲全部片");
      const keptWinnerShown = !!s.u.queryByText("乙全部片");
      // 放行新轮补表：同会话 M-A 保留，换甲并单源重取内容
      s.setAPgAllowed(true);
      await act(async () => { s.gates.slice(1).forEach((r) => r()); });
      await r4FlushRounds(200); // 条件等待微任务落定，禁 waitFor 真实超时
      const newContentShown = !!s.u.queryByText("甲全部片");
      const newChipShown = !!s.u.queryByLabelText("甲补表专属");
      expect(oldToastShown).toBe(false);
      expect(oldChipShown).toBe(false);
      expect(oldContentShown).toBe(false);
      expect(keptWinnerShown).toBe(true);
      expect(newContentShown).toBe(true);
      expect(newChipShown).toBe(true);
    } finally {
      s.releaseAll();
      await r4FlushRounds(20);
    }
  });

  it("同会话 ownerOnly 生效（补表换甲后只查甲单源重取第1页）", async () => {
    const s = await r4SetupLow2();
    try {
      const mark = s.requested.length;
      s.setAPgAllowed(true);
      await act(async () => { s.gates[0](); });
      await waitFor(() => s.u.getByLabelText("甲补表专属"), { timeout: 8000 });
      await waitFor(() => s.u.getByText("甲全部片"), { timeout: 8000 });
      expect(s.u.queryByText("乙全部片")).toBeNull();
      // ownerOnly：换源重取只发甲 pg=1 一次，不再 4 源竞速
      // （继续区非空已隔离首页推荐取数，计数精确）
      expect(s.pgHostsSince(mark)).toEqual([R4A]);
    } finally {
      s.releaseAll();
      await r4FlushRounds(20);
    }
  });
});
