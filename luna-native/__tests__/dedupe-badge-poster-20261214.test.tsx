// QA 基线（2026-12-14，真机问题1重复卡/问题4徽标口径/问题3继续卡无海报；
// 方案 solution-20261214.md + 三角色对齐 B4/B5）。只 QA 改用例，开发只改业务代码。
//
// 开发约定（断言即验收标准，不得降标）：
// ① 重复卡去重合并：搜索结果本地（历史+最新上映）与源站按
//    「规范化片名+季数判别+年份」合并为一张卡，不得只按 id 去重
//    （本地 id 与源站 cms id 不同正是真机两张卡根因）。季数不同不合并
//    （第一季≠第二季）；年份都存在且不同不合并；一侧年份缺失且源站
//    只有一个同名候选时合并。本地内部（历史 vs 最新上映同片）同样去重。
//    合并卡以源站条目为身份骨架（点开详情走源站条目），结果计数只算
//    合并后张数。心形状态以合并卡 id 为准（本文件不断言心形切换）。
// ② 徽标统一：有源站结果的卡副行一律「N 个源 · 年份」（N 只数源站、
//    本地不计入；N=1 也显「1 个源」，不再只显年份）；无年份显「N 个源」
//    不带尾随分隔符。纯本地卡副行「本地 · 年份」，无年份显「本地」。
//    不得再显源名徽标与「N 个源」两种口径并存。三语言文案齐全
//    （本文件只验简体，繁/英由 i18n 完整性守卫覆盖）。
// ③ 继续海报主动补图：历史 poster 为空且豆瓣/最新无同名时，按片名向
//    启用源主动搜索（wd=片名）补图：同名（规范化+季数）且年份不冲突
//    的首个有效海报回填继续大卡并写回 luna-watch-history（只改 poster，
//    进度/集数不被旧记录覆盖）；年份冲突的候选不得误用。补图失败
//    （无海报/无结果）须记失败标记，同一条目重进 App 不重复请求
//    （24h 内不重试口径，标记存储自定）；成功后重进直接显图不再请求。
// 性能：条件等待终态、无固定 sleep；mock 即时响应，排序不靠延迟差距。
import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App, { __setSearchDebounceMsForTest } from "../App";
import { jsonRes, unwrapProxyUrl } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const vod = (id: number, name: string, extra: any = {}) => ({
  vod_id: id, vod_name: name, vod_pic: "https://img.example.com/p.jpg",
  type_name: "电视剧", vod_year: 2026, vod_hits: 100,
  vod_play_url: "第1集$https://a.com/1.m3u8", ...extra,
});
const hist = (extra: any = {}) => ({
  id: "local-1", title: "两京十五日", poster: "https://img.example.com/local.jpg",
  category: "电视剧", year: "2026", progress: 40, currentEpisode: 2, episodes: 10,
  watchedAt: Date.now(), timeLeft: "剩余10分钟",
  episodeUrls: ["https://a.com/1.m3u8"], ...extra,
});

let requested: string[] = [];
let rule: (u: string) => any = () => jsonRes({ list: [], class: [] });
const mockFetch = jest.fn(async (url: string) => {
  const u = unwrapProxyUrl(url);
  requested.push(u);
  return rule(u);
});
const wdCount = () => requested.filter((u) => u.includes("wd=")).length;

async function seed(opts: { history?: any[]; sources?: number } = {}) {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  const n = opts.sources ?? 1;
  await AsyncStorage.setItem("luna-video-sources", JSON.stringify(
    Array.from({ length: n }, (_, i) => ({
      id: `s${i}`, name: `源${i}`, api: `https://cms${i}.example.com/api`,
      enabled: true, isDefault: i === 0,
    })),
  ));
  if (opts.history) await AsyncStorage.setItem("luna-watch-history", JSON.stringify(opts.history));
}

/** 搜索规则：wd 按源域名分发，首页最新/豆瓣为空（本地只来自历史） */
const searchRule = (byHost: Record<string, any[]>) => (u: string) => {
  if (u.includes("wd=")) {
    const host = Object.keys(byHost).find((h) => u.includes(h));
    return jsonRes({ list: host ? byHost[host] : [] });
  }
  if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
  return jsonRes({ list: [], class: [] });
};

async function openSearch(u: any, q: string) {
  await fireEvent.press(u.getByLabelText("搜索"));
  await fireEvent.changeText(u.getByLabelText(/搜索片名/), q);
}

const walkNodes = (root: any, pred: (node: any) => boolean): any[] => {
  const out: any[] = [];
  const walk = (node: any) => {
    if (!node || typeof node !== "object") return;
    if (pred(node)) out.push(node);
    (node.children || []).forEach(walk);
  };
  walk(root);
  return out;
};
const continueCardImageUris = (utils: any, itemId: string): string[] => {
  const card = walkNodes(utils.container, (n) => n.props?.testID === `continue-card-${itemId}`)[0];
  if (!card) return [];
  return walkNodes(card, (n) => typeof n.props?.source?.uri === "string").map((n) => n.props.source.uri);
};

beforeEach(() => {
  __setSearchDebounceMsForTest(0);
  requested = [];
  rule = () => jsonRes({ list: [], class: [] });
  (globalThis as any).fetch = mockFetch;
});
afterEach(() => __setSearchDebounceMsForTest(500));

describe("问题1 重复卡去重合并", () => {
  it("D1 本地历史+源站同片名同年份不同 id 只显一行，零计数", async () => {
    await seed({ history: [hist()] });
    rule = searchRule({ "cms0.example.com": [vod(777, "两京十五日")] });
    const u = await render(<App />);
    await openSearch(u, "两京十五日");
    await waitFor(() => u.getByText("2026 · 电视剧"), { timeout: 4000 });
    expect(u.getAllByText("两京十五日")).toHaveLength(1);
    expect(u.getAllByTestId(/^search-row-/)).toHaveLength(1);
    expect(u.queryByText(/\d+ 个结果/)).toBeNull(); // 零计数
    expect(u.queryByText(/个源/)).toBeNull();
  });

  it("D2 两源+本地合并一张，副行年份·类别无源数", async () => {
    await seed({ history: [hist()], sources: 2 });
    rule = searchRule({
      "cms0.example.com": [vod(777, "两京十五日")],
      "cms1.example.com": [vod(888, "两京十五日")],
    });
    const u = await render(<App />);
    await openSearch(u, "两京十五日");
    await waitFor(() => u.getByText("2026 · 电视剧"), { timeout: 4000 });
    expect(u.getAllByText("两京十五日")).toHaveLength(1);
  });

  it("D3 同名不同年份不合并", async () => {
    await seed({ history: [hist({ year: "2020" })] });
    rule = searchRule({ "cms0.example.com": [vod(777, "两京十五日", { vod_year: 2026 })] });
    const u = await render(<App />);
    await openSearch(u, "两京十五日");
    await waitFor(() => u.getByText("2026 · 电视剧"), { timeout: 4000 });
    expect(u.getAllByText("两京十五日")).toHaveLength(2);
  });

  it("D4 季数不同不合并，第一季本地≠第二季源站", async () => {
    await seed({ history: [hist({ title: "某某传第一季" })] });
    rule = searchRule({ "cms0.example.com": [vod(777, "某某传第二季")] });
    const u = await render(<App />);
    await openSearch(u, "某某传");
    await waitFor(() => u.getByText("某某传第二季"), { timeout: 4000 });
    u.getByText("某某传第一季");
  });

  it("D5 本地年份缺失、源站单候选时合并", async () => {
    await seed({ history: [hist({ year: "" })] });
    rule = searchRule({ "cms0.example.com": [vod(777, "两京十五日")] });
    const u = await render(<App />);
    await openSearch(u, "两京十五日");
    await waitFor(() => u.getByText("2026 · 电视剧"), { timeout: 4000 });
    expect(u.getAllByText("两京十五日")).toHaveLength(1);
  });
});

describe("问题4 徽标统一", () => {
  it("D6 纯本地行副行「年份 · 类别 · 本地」，不显源名", async () => {
    await seed({ history: [hist({ cmsSourceName: "暴风" })] });
    rule = searchRule({ "cms0.example.com": [] });
    const u = await render(<App />);
    await openSearch(u, "两京十五日");
    await waitFor(() => u.getByText(/2026 · 电视剧.*本地/), { timeout: 4000 });
    expect(u.getAllByText("两京十五日")).toHaveLength(1);
    expect(u.queryByText("暴风")).toBeNull();
  });

  it("D7 纯本地无年份副行「类别 · 本地」无尾随分隔符；源站无年份只显类别", async () => {
    await seed({ history: [hist({ title: "本地无年片", year: "" })] });
    rule = searchRule({ "cms0.example.com": [vod(779, "源站无年片", { vod_year: "" })] });
    const u = await render(<App />);
    await openSearch(u, "无年片");
    await waitFor(() => u.getByText("源站无年片"), { timeout: 4000 });
    u.getByText("电视剧");
    expect(u.queryByText(/个源/)).toBeNull();
    u.getByText("电视剧 · 10 集 · 本地"); // 年份缺失不留空段
    expect(u.queryByText(/·\s*$/)).toBeNull();
  });
});

describe("问题3 继续海报主动补图", () => {
  it("P1 豆瓣/最新无同名时主动搜索补图并写回历史，进度不丢", async () => {
    await seed({ history: [hist({ poster: "" })] });
    rule = (u: string) => {
      if (u.includes("wd=")) return jsonRes({ list: [vod(777, "两京十五日", { vod_pic: "https://img.example.com/found.jpg" })] });
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      return jsonRes({ list: [], class: [] });
    };
    const u = await render(<App />);
    await waitFor(
      () => expect(continueCardImageUris(u, "local-1")).toContain("https://img.example.com/found.jpg"),
      { timeout: 4000 },
    );
    await waitFor(async () => {
      const saved = JSON.parse((await AsyncStorage.getItem("luna-watch-history")) || "[]");
      expect(saved[0]?.poster).toBe("https://img.example.com/found.jpg");
      expect(saved[0]?.progress).toBe(40);
      expect(saved[0]?.currentEpisode).toBe(2);
    }, { timeout: 4000 });
  });

  it("P2 年份冲突候选海报不得误用", async () => {
    await seed({ history: [hist({ poster: "", year: "2020" })] });
    rule = (u: string) => {
      if (u.includes("wd=")) return jsonRes({ list: [vod(777, "两京十五日", { vod_year: 2026, vod_pic: "https://img.example.com/wrong.jpg" })] });
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      return jsonRes({ list: [], class: [] });
    };
    const u = await render(<App />);
    await waitFor(() => u.getByTestId("continue-card-local-1"), { timeout: 4000 });
    // 等补图请求落定后断言未误用（请求已发或已落定均可，终态不含 wrong.jpg）
    await waitFor(() => expect(wdCount()).toBeGreaterThan(0), { timeout: 4000 });
    expect(continueCardImageUris(u, "local-1")).not.toContain("https://img.example.com/wrong.jpg");
    const saved = JSON.parse((await AsyncStorage.getItem("luna-watch-history")) || "[]");
    expect(saved[0]?.poster || "").not.toBe("https://img.example.com/wrong.jpg");
  });

  it("P3 补图失败记标记，重进不重复请求", async () => {
    await seed({ history: [hist({ poster: "" })] });
    rule = (u: string) => {
      if (u.includes("wd=")) return jsonRes({ list: [] });
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      return jsonRes({ list: [], class: [] });
    };
    const first = await render(<App />);
    await waitFor(() => expect(wdCount()).toBeGreaterThan(0), { timeout: 4000 });
    const afterFirst = wdCount();
    first.unmount();
    const second = await render(<App />);
    await waitFor(() => second.getByTestId("continue-card-local-1"), { timeout: 4000 });
    // 给可能的误请求一个落定机会：等首页请求出现后计数仍不变
    await waitFor(() => expect(requested.length).toBeGreaterThan(afterFirst), { timeout: 4000 });
    expect(wdCount()).toBe(afterFirst);
  });
});
