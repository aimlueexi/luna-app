// CR-20261219-import-http-reject QA 先红用例。
// 约定接口（Developer 按此实现，QA 不改业务代码）：
// - data.isHttpApi(api): boolean，http 前缀判定（含畸形/非标准写法，大小写/空白安全）。
// - applyImportedConfig 返回 ImportResult 新增 rejectedHttp:number（被拒 http 视频源个数）；
//   http 视频源不落账、不设默认、不覆盖存量；https/无 scheme 补 https 照常导入；
//   存量 http 源原样保留（不删）；TVBox 段 http 视频源同样拒绝。
import { describe, expect, it, jest } from "@jest/globals";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);
import { isHttpApi } from "../src/data";
import { applyImportedConfig } from "../src/DataConfig";
import { makeCtx } from "./ctx-fixture";

const src = (id: string, extra: any = {}) => ({
  id,
  name: `源${id}`,
  api: `https://${id}.example.com/api`,
  enabled: true,
  ...extra,
});
const lastVideoSources = (ctx: any) => {
  const calls = ctx.setVideoSources.mock.calls;
  return calls.length > 0 ? (calls[calls.length - 1][0] as any[]) : null;
};
const importJson = (sources: any[], settings: any = {}) => ({ version: 2, sources, settings });

describe("isHttpApi", () => {
  it("http 绝对地址为 true（含大写 scheme/首尾空白/端口）", () => {
    expect(isHttpApi("http://a.example.com/api")).toBe(true);
    expect(isHttpApi("HTTP://a.example.com:8080/api")).toBe(true);
    expect(isHttpApi("  http://a.example.com/api  ")).toBe(true);
  });
  it("https/无 scheme/非法/非字符串为 false", () => {
    expect(isHttpApi("https://a.example.com/api")).toBe(false);
    expect(isHttpApi("a.example.com/api")).toBe(false);
    expect(isHttpApi("ftp://a.example.com/api")).toBe(false);
    expect(isHttpApi("")).toBe(false);
    expect(isHttpApi(null)).toBe(false);
    expect(isHttpApi(42)).toBe(false);
  });
});

describe("applyImportedConfig http 视频源拒绝", () => {
  it("纯 http 导入：全部拒绝、不落账、rejectedHttp 计数", () => {
    const ctx: any = makeCtx({ videoSources: [src("cur", { isDefault: true })] as any });
    const r = applyImportedConfig(ctx, importJson([
      { name: "电影天堂", api: "http://caiji.dyttzyapi.com/api.php/provide/vod", enabled: true, isDefault: true },
    ]));
    expect(r.rejectedHttp).toBe(1);
    expect(r.video).toBe(0);
    const out = lastVideoSources(ctx);
    if (out) {
      expect(out.some((s) => s.api.startsWith("http://"))).toBe(false);
      expect(out.find((s) => s.id === "cur")?.isDefault).toBe(true);
    }
  });
  it("混合导入：https 照常导入，http 拒绝计数，默认不被 http 抢", () => {
    const ctx: any = makeCtx({ videoSources: [src("cur")] as any });
    const r = applyImportedConfig(ctx, importJson([
      { name: "好源", api: "https://good.example.com/api", enabled: true, isDefault: true },
      { name: "坏源", api: "http://bad.example.com/api", enabled: true, isDefault: true },
      { name: "坏源2", api: "HTTP://bad2.example.com/api", enabled: true },
    ]));
    expect(r.rejectedHttp).toBe(2);
    expect(r.video).toBe(1);
    const out = lastVideoSources(ctx)!;
    expect(out.some((s) => /^http:\/\//i.test(s.api))).toBe(false);
    expect(out.find((s) => s.api === "https://good.example.com/api")?.isDefault).toBe(true);
  });
  it("无 scheme 域名补 https 照常导入，不计拒绝", () => {
    const ctx: any = makeCtx({ videoSources: [src("cur", { isDefault: true })] as any });
    const r = applyImportedConfig(ctx, importJson([{ name: "裸域名", api: "bare.example.com/api", enabled: true }]));
    expect(r.rejectedHttp).toBe(0);
    expect(r.video).toBe(1);
    expect(lastVideoSources(ctx)!.some((s) => s.api === "https://bare.example.com/api")).toBe(true);
  });
  it("存量 http 源原样保留，重复导入同址 http 计拒绝且不重复落账", () => {
    const legacy = { id: "old", name: "存量http", api: "http://old.example.com/api", enabled: true };
    const ctx: any = makeCtx({ videoSources: [src("cur", { isDefault: true }), legacy] as any });
    const r = applyImportedConfig(ctx, importJson([
      { name: "存量http", api: "http://old.example.com/api", enabled: true },
      { name: "新源", api: "https://new.example.com/api", enabled: true },
    ]));
    expect(r.rejectedHttp).toBe(1);
    const out = lastVideoSources(ctx)!;
    expect(out.filter((s) => s.api === "http://old.example.com/api")).toHaveLength(1);
    expect(out.find((s) => s.id === "old")).toBeTruthy();
  });
  it("TVBox 段 http 视频源同样拒绝，https 照常", () => {
    const ctx: any = makeCtx({ videoSources: [src("cur", { isDefault: true })] as any });
    const r = applyImportedConfig(ctx, {
      sites: [
        { name: "盒好源", api: "https://box.example.com/api" },
        { name: "盒坏源", api: "http://boxbad.example.com/api" },
      ],
      lives: [{ name: "直播", url: "https://live.example.com/tv.m3u" }],
    });
    expect(r.rejectedHttp).toBe(1);
    const out = lastVideoSources(ctx)!;
    expect(out.some((s) => s.api === "http://boxbad.example.com/api")).toBe(false);
    expect(out.some((s) => s.api === "https://box.example.com/api")).toBe(true);
  });
  it("无 http 时 rejectedHttp 为 0（形状恒定）", () => {
    const ctx: any = makeCtx({ videoSources: [] as any });
    const r = applyImportedConfig(ctx, importJson([{ name: "源", api: "https://a.example.com/api", enabled: true }]));
    expect(r).toMatchObject({ ok: true, video: 1, rejectedHttp: 0 });
    expect(applyImportedConfig(makeCtx(), null)).toEqual({ ok: false, video: 0, live: 0, fav: 0, hist: 0, rejectedHttp: 0 });
  });
});

describe("审查整改（M1/L1/L4）", () => {
  it("畸形 http 地址（无 host/解析失败）同样拒绝不落账", () => {
    for (const api of ["http://", "http://?x=1", "http:// /api", "http:a.example.com/api"]) {
      expect(isHttpApi(api)).toBe(true);
      const ctx: any = makeCtx({ videoSources: [src("cur", { isDefault: true })] as any });
      const r = applyImportedConfig(ctx, importJson([{ name: "畸形", api, enabled: true }]));
      expect(r.rejectedHttp).toBe(1);
      expect(r.video).toBe(0);
      const out = lastVideoSources(ctx);
      if (out) expect(out.some((x) => /^http:/i.test(x.api))).toBe(false);
    }
  });
  it("live.sources 的 http 条目作直播源导入时不双重计拒绝", () => {
    const ctx: any = makeCtx({ videoSources: [src("cur", { isDefault: true })] as any });
    const r = applyImportedConfig(ctx, { live: { sources: [{ name: "直播", url: "http://x.example.com/api" }] } });
    expect(r.live).toBe(1);
    expect(r.rejectedHttp).toBe(0);
    expect(r.video).toBe(0);
  });
});

describe("复审残留 Low 整改", () => {
  it("lives[]-only http 直播不双重计拒绝", () => {
    const ctx: any = makeCtx({ videoSources: [src("cur", { isDefault: true })] as any });
    const r = applyImportedConfig(ctx, { lives: [{ name: "直播", url: "http://x.example.com/tv.m3u" }] });
    expect(r.live).toBe(1);
    expect(r.rejectedHttp).toBe(0);
  });
  it("sources 与 live.sources 同址 http：视频拒绝计数、直播照常", () => {
    const ctx: any = makeCtx({ videoSources: [src("cur", { isDefault: true })] as any });
    const r = applyImportedConfig(ctx, {
      sources: [{ name: "坏源", api: "http://x.example.com/api", enabled: true }],
      live: { sources: [{ name: "直播", url: "http://x.example.com/api" }] },
    });
    expect(r.rejectedHttp).toBe(1);
    expect(r.live).toBe(1);
    expect(r.video).toBe(0);
  });
  it("异形 http 无可识别源时 ok=false（不报成功）", () => {
    const ctx: any = makeCtx({ videoSources: [src("cur", { isDefault: true })] as any });
    const r = applyImportedConfig(ctx, { sources: [{ name: "异形", api: "httpx://a.example.com/api", enabled: true }] });
    expect(r.ok).toBe(false);
    expect(r.video).toBe(0);
  });
});

describe("终审残留 Low：非 sources 显式容器同址不抑制", () => {
  it.each([
    ["videoSources", { videoSources: [{ name: "坏源", api: "http://x.example.com/api" }] }],
    ["sites", { sites: [{ name: "坏源", api: "http://x.example.com/api" }] }],
    ["sources字典", { sources: { "坏源": "http://x.example.com/api" } }],
    ["api_site", { api_site: { k: { name: "坏源", api: "http://x.example.com/api" } } }],
  ])("%s + live.sources 同址 http 计拒绝", (_label, extra) => {
    const ctx: any = makeCtx({ videoSources: [src("cur", { isDefault: true })] as any });
    const r = applyImportedConfig(ctx, { ...extra, live: { sources: [{ name: "直播", url: "http://x.example.com/api" }] } });
    expect(r.rejectedHttp).toBe(1);
    expect(r.live).toBe(1);
    expect(r.video).toBe(0);
  });
});
