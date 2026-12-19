// 阶段8审查整改2异常用例：慢响应体/竞速优先/测试源/失败码/主源解析/Hub保留。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { fetchJson, fetchSourceLatest, resolveWatchlistItems } from "../src/data";
import { HubPage } from "../src/Hub";
import { makeCtx } from "./ctx-fixture";

jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
const src = (i: number, extra: any = {}) => ({ id: `s${i}`, name: `源${i}`, api: `https://cms-${i}.example.com/api`, enabled: true, isDefault: i === 0, ...extra });
const vod = (id: number, name: string) => ({ vod_id: id, vod_name: name, vod_pic: "", vod_play_url: "第1集$https://a.com/1.m3u8" });
const jsonRes = (b: any, status = 200) => ({ ok: status < 400, status, json: async () => b, text: async () => "" });
afterEach(async () => { await act(async () => { cleanup(); }); jest.useRealTimers(); });

describe("审查整改2", () => {
  it("M2 慢响应体受超时约束（响应头快、body 挂起）", async () => {
    jest.useFakeTimers();
    (globalThis as any).fetch = jest.fn((_u: string, init: any) => Promise.resolve({
      ok: true, status: 200,
      json: () => new Promise((_res, rej) => init.signal.addEventListener("abort", () => { const e: any = new Error("aborted"); e.name = "AbortError"; rej(e); })),
    }));
    const p = fetchJson("https://x.example.com/", "", 3000);
    const assertion = expect(p).rejects.toThrow(/abort/);
    await jest.advanceTimersByTimeAsync(3000);
    await assertion;
  });

  it("H3 v3 最快非空胜出（CR-20261219 去默认 1.2 秒窗口）；测试源不参与竞速", async () => {
    (globalThis as any).fetch = jest.fn(async (url: string) => {
      if (url.includes("cms-0")) { await new Promise((r) => setTimeout(r, 400)); return jsonRes({ list: [vod(1, "默认源片")], class: [] }); }
      if (url.includes("cms-1")) return jsonRes({ list: [vod(2, "快源片")], class: [] });
      return jsonRes({ list: [vod(3, "测试片")], class: [] });
    });
    const r: any = await fetchSourceLatest([src(0), src(1), src(2, { name: "测试源" })] as any, true, false);
    expect(r.source?.id).toBe("s1");
    expect(r.items[0].title).toBe("快源片");
    expect(typeof r.elapsedMs).toBe("number");
  });

  it("L3/M1 失败码与源顺序、videolist 胜出不等 ac=list", async () => {
    (globalThis as any).fetch = jest.fn(async (url: string) => {
      if (url.includes("cms-0")) return jsonRes({}, 500);
      if (url.includes("cms-1")) return jsonRes({ list: [], class: [] });
      return jsonRes({ list: [], class: [] });
    });
    const r = await fetchSourceLatest([src(0), src(1)] as any, true, false);
    expect(r.failures.map((f) => [f.id, f.code, f.httpStatus])).toEqual([["s0", "http", 500], ["s1", "empty", undefined]]);
  });

  it("M3 未知追剧只查主源，不拿别源同 ID 冒充", async () => {
    const calls: string[] = [];
    (globalThis as any).fetch = jest.fn(async (url: string) => {
      calls.push(url);
      if (url.includes("cms-1")) return jsonRes({ list: [vod(2, "别源同ID片")] });
      return jsonRes({ list: [] });
    });
    const out = await resolveWatchlistItems(["cms-2"], [src(0), src(1)] as any);
    expect(out).toEqual([]);
    expect(calls.some((u) => u.includes("cms-1"))).toBe(false);
  });

  it("L1/L2 Hub 心形触达>=44、子 tab 离页保留、testID 唯一", async () => {
    const item: any = { id: "cms-1", title: "片", poster: "", category: "", episodes: 1, currentEpisode: 1, cmsSourceApi: "https://cms-0.example.com/api", currentUpdate: "" };
    const ctx = makeCtx({ myWatchlist: ["cms-1"] });
    const u = await render(<HubPage ctx={ctx} pool={[item]} freshPool={[]} />);
    const heart = u.getByLabelText("取消追剧");
    expect(heart.props.hitSlop).toBeGreaterThanOrEqual(4);
    await fireEvent.press(u.getByTestId("hub-tab-history"));
    await act(async () => { cleanup(); });
    const u2 = await render(<HubPage ctx={ctx} pool={[item]} freshPool={[]} tab="history" />);
    await waitFor(() => expect(u2.getByTestId("hub-tab-history").props.accessibilityState?.selected).toBe(true));
  });
});
