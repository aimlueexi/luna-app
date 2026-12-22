// QA 整改轮2（2026-12-22 搜索预算批·代码审查 Low1/Low2）
// 只 QA 改用例，开发只改业务代码。断言即验收标准，不得降标：
// Low1 合法 JSON 的 msg 含「不支持搜索」但 list 非空（如源站提示
//    「成人分类暂不支持搜索」同时返回结果）：结果不丢弃、源不误标
//    unsupportedSearch、下一轮不被跳过。msg 是上层标定信号通道，
//    list 非空时不得再携带不支持信号（data 契约，与整改轮1 M1 同
//    口径，中央修复可覆盖搜索/豆瓣匹配/取址全部调用方）；真正不
//    支持（纯文本或 list 空）仍由 B8/M3 锁定标定，不在此放宽。
// Low2 空格+BOM 前缀的合法 JSON 可解析：部分源站/PHP 输出带前导
//    空白再跟 BOM（\uFEFF），只剥行首 BOM 不够；解析成功不回落
//    ac=videolist，响应体已被 text() 消费、json() 不可用时也不抛错。
// 性能/CI 稳定：waitFor 条件等待（超时仅上限），无固定真实 sleep。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App, { __setSearchDebounceMsForTest } from "../App";
import { searchCmsByTitle, setProxyBases, setSourceRoutes } from "../src/data";
import { unwrapProxyUrl } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const api = (n: number) => `https://s${n}.example.com/api`;
const src = (n: number, extra: any = {}) => ({ id: `s${n}`, name: `源${n}`, api: api(n), enabled: true, ...extra });
const vod = (id: number, name: string, extra: any = {}) => ({
  vod_id: id, vod_name: name, vod_pic: "https://img.example.com/p.jpg",
  type_name: "电影", vod_year: 2024, vod_hits: 100,
  vod_play_url: "https://a.com/1.m3u8", ...extra,
});
/** 合法 JSON 响应：text() 为 JSON 串，json() 同体（真实 fetch 二选一） */
const jsonTextRes = (body: any) => ({
  ok: true, status: 200,
  json: async () => body,
  text: async () => JSON.stringify(body),
});
/** 原始文本响应：text() 为原文，json() 抛错（响应体已消费/非 JSON） */
const rawTextRes = (text: string) => ({
  ok: true, status: 200,
  json: async () => { throw new SyntaxError("Unexpected token in JSON"); },
  text: async () => text,
});

type Entry = { raw: string; u: string };
let requested: Entry[] = [];
let rule: (u: string, raw: string, init?: any) => any =
  () => jsonTextRes({ list: [], class: [] });

const mockFetch = jest.fn(async (url: string, init?: any) => {
  const raw = String(url);
  const u = unwrapProxyUrl(raw);
  requested.push({ raw, u });
  return rule(u, raw, init);
});

const wdEntries = () => requested.filter((e) => e.u.includes("wd="));

async function seed(sources: any[]) {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-video-sources", JSON.stringify(sources));
}
const defaultRule = (u: string) =>
  u.includes("search_subjects") ? jsonTextRes({ subjects: [] }) : jsonTextRes({ list: [], class: [] });

beforeEach(() => {
  __setSearchDebounceMsForTest(0); // 防抖注入 0，免真实等待 500ms
  requested = [];
  rule = defaultRule;
  setProxyBases("", "");
  setSourceRoutes({});
  (globalThis as any).fetch = mockFetch;
  mockFetch.mockClear();
});

afterEach(async () => {
  jest.useRealTimers();
  __setSearchDebounceMsForTest(500);
  setProxyBases("", "");
  setSourceRoutes({});
  await act(async () => { cleanup(); });
});

describe("整改轮2 Low1：合法 JSON msg 含不支持搜索但 list 非空不丢弃不误标", () => {
  const body = {
    code: 1, msg: "提示：成人分类暂不支持搜索", total: 1,
    list: [vod(101, "消息片")],
  };

  it("Low1-data list 原样保留，msg 不再携带不支持信号，不回落", async () => {
    rule = (u) => (u.includes("wd=") ? jsonTextRes(body) : defaultRule(u));
    const d = await searchCmsByTitle(api(1), "消息片", 6000);
    expect(d?.list).toHaveLength(1);
    expect(d?.list?.[0]?.vod_name).toBe("消息片");
    // 上层以 msg 含短语标定 unsupportedSearch 并丢弃结果；list 非空
    // 时信号必须清除，否则搜索/豆瓣匹配/取址调用方全误判
    expect(String(d?.msg || "")).not.toContain("不支持搜索");
    expect(wdEntries()).toHaveLength(1); // 有相关结果不触发 videolist 回落
  });

  it("Low1-app 结果上屏、健康账不误标、下一轮不被跳过", async () => {
    await seed([src(1, { isDefault: true })]);
    rule = (u) => (u.includes("wd=") ? jsonTextRes(body) : defaultRule(u));
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("搜索"));
    const input = u.getByLabelText("搜索片名、演员或热播剧...");
    await fireEvent.changeText(input, "消息片");
    // 落态三选一先等到（结果/空态/失败态），再断言必须是结果
    await waitFor(
      () => expect(
        u.queryByText("消息片") || u.queryByText("没有找到匹配结果") || u.queryByText("视频源暂时不可用"),
      ).toBeTruthy(),
      { timeout: 4000 },
    );
    u.getByText("消息片");
    expect(u.queryByText("没有找到匹配结果")).toBeNull();
    expect(u.queryByText("视频源暂时不可用")).toBeNull();
    // 健康账落盘（防抖 500ms）后断言：条目存在且未误标 unsupported
    await waitFor(async () => {
      const raw = await AsyncStorage.getItem("luna-source-health");
      const health = raw ? JSON.parse(raw)[api(1)] : undefined;
      expect(health).toBeTruthy();
      expect(health?.unsupportedSearch).not.toBe(true);
    }, { timeout: 4000 });
    // 下一轮换词：源未被标定跳过，必须再发请求且无跳过计数行
    const before = wdEntries().length;
    await fireEvent.changeText(input, "消息片二");
    await waitFor(() => expect(wdEntries().length).toBeGreaterThan(before), { timeout: 4000 });
    await waitFor(() => u.getByText("消息片"), { timeout: 4000 });
    expect(u.queryByText(/已跳过 \d+ 个不支持搜索的源/)).toBeNull();
  });
});

describe("整改轮2 Low2：空格+BOM 前缀 JSON 可解析", () => {
  it("Low2a 前导空格+BOM：解析出 list，不抛错不回落", async () => {
    const body = { code: 1, msg: "ok", list: [vod(101, "空格BOM片")] };
    rule = (u) => (u.includes("wd=")
      ? rawTextRes("  \uFEFF" + JSON.stringify(body))
      : defaultRule(u));
    const d = await searchCmsByTitle(api(1), "空格BOM片", 6000);
    expect(d?.list).toHaveLength(1);
    expect(d?.list?.[0]?.vod_name).toBe("空格BOM片");
    expect(wdEntries()).toHaveLength(1); // 解析成功不触发 videolist 回落
  });

  it("Low2b 空白混排+BOM+空格：解析出 list，不抛错不回落", async () => {
    const body = { code: 1, msg: "ok", list: [vod(102, "混排BOM片")] };
    rule = (u) => (u.includes("wd=")
      ? rawTextRes("\t\r\n \uFEFF " + JSON.stringify(body))
      : defaultRule(u));
    const d = await searchCmsByTitle(api(1), "混排BOM片", 6000);
    expect(d?.list).toHaveLength(1);
    expect(d?.list?.[0]?.vod_name).toBe("混排BOM片");
    expect(wdEntries()).toHaveLength(1);
  });
});
