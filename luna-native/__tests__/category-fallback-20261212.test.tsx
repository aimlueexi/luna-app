// QA 基线（2026-12-12，Lu 确认方案A）：分类页单源失败不再整页失败。
// 约定：①「全部」当前源失败→启用源兜底，首个成功源成为分类数据源并同步其分类表；
// ②具体签失败→换源换表，同名签按新源 type_id 查询，绝不跨源复用旧 type_id；
// ③新源无同名签→回「全部」；换源 Toast 文案含「已切换数据源」；
// ④分类表 ac=list 失败同样换源；⑤全失败才失败态+重试；
// ⑥兜底池与首页同口径（成人过滤开时不含成人源）；⑦无启用源不发请求。
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App from "../App";
import { installFetch, jsonRes, makeFetchMock } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const vod = (id: number, name: string) => ({
  vod_id: id, vod_name: name, vod_pic: "", type_name: "电影",
  vod_year: 2024, vod_hits: 100, vod_play_url: "https://a.com/1.m3u8",
});
const A = "https://a.example.com/api";
const B = "https://b.example.com/api";
const C = "https://c.example.com/api";
const D = "https://d.example.com/api";
const classesA = [{ type_id: 6, type_name: "动作片" }, { type_id: 7, type_name: "甲源专属" }];
const classesB = [{ type_id: 66, type_name: "动作片" }, { type_id: 77, type_name: "乙源专属" }];

let scenario = "";
let requested: string[] = [];
let failAll = true;
let nowOffset = 0;
let inCategory = false;
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

const mockFetch = makeFetchMock(async (u) => {
  requested.push(u);
  if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
  const isA = u.startsWith(A), isB = u.startsWith(B), isC = u.startsWith(C), isD = u.startsWith(D);
  const isList = u.includes("ac=list");
  const isCatPage = u.includes("ac=videolist") && u.includes("pg=");
  const t = /(?:^|[?&])t=(\d+)(?:&|$)/.exec(u)?.[1];

  if (scenario === "classes-deadline") {
    // 补取每源模拟耗 4.3 秒（推进 Date.now 偏移，不真实等待）：一源未超 8 秒总时限、
    // 两源累计 8.6 秒超限，后续源不再查（双向锁 8 秒基线，距边界 ≥300ms）
    if (inCategory && isList && (isA || isB)) { nowOffset += 4300; throw new Error("down"); }
    if (isList) return jsonRes({ class: inCategory ? classesB : [] });
    if (u.includes("ac=videolist")) return jsonRes({ list: [vod(100, "甲最新")], class: [], pagecount: 1 });
  }
  if (scenario === "remap") {
    if (isA && isCatPage && t === "6") return jsonRes({ list: [vod(601, "甲动作")], pagecount: 1 });
    if (isA) throw new Error("down");
    if (isB && isList) throw new Error("down");
    if (isB && isCatPage) return jsonRes({ list: [vod(200, "乙全部")], pagecount: 1 });
    if (isB && u.includes("ac=videolist")) { await delay(600); return jsonRes({ list: [vod(201, "乙最新")], class: [], pagecount: 1 }); }
    if (isC && isList) return jsonRes({ class: classesB });
    if (isC && isCatPage && t === "66") return jsonRes({ list: [vod(6601, "丙动作")], pagecount: 1 });
    if (isC && isCatPage) return jsonRes({ list: [vod(300, "丙全部")], pagecount: 1 });
    if (isC) throw new Error("down");
  }
  if (scenario === "test-excluded") {
    if (isA && isList) return jsonRes({ class: classesA });
    if (isB && isList) return jsonRes({ class: classesB });
    if (isC && isList) return jsonRes({ class: [{ type_id: 99, type_name: "测试专属" }] });
    if ((isA || isB) && isCatPage) throw new Error("down");
    if (isC && isCatPage) return jsonRes({ list: [vod(300, "测试全部")], pagecount: 1 });
    if (u.includes("ac=videolist")) return jsonRes({ list: [vod(100, "甲最新")], class: classesA, pagecount: 1 });
  }
  if (scenario === "classes-fail") {
    if (isA && isList) throw new Error("down");
    if (isB && isList) return jsonRes({ class: classesB });
    if (isB && u.includes("ac=videolist") && !isCatPage) throw new Error("down");
    if (isA && isCatPage) return jsonRes({ list: [vod(101, "甲全部")], pagecount: 1 });
    if (isA && u.includes("ac=videolist")) return jsonRes({ list: [vod(100, "甲最新")], pagecount: 1 });
  }
  if (scenario === "all-fail") {
    if (isCatPage && failAll) throw new Error("down");
    if (isCatPage) return jsonRes({ list: [vod(201, "恢复甲")], pagecount: 1 });
    if (isList) return jsonRes({ class: classesA });
    if (u.includes("ac=videolist")) return jsonRes({ list: [vod(100, "甲最新")], class: classesA, pagecount: 1 });
  }
  if (scenario === "h1-fallback-all-fail") {
    // H1：甲具体签确切空、乙无同名签回落「全部」又失败 -> 必须失败态，
    // 不得把回落失败吞成空态（假空态）
    if (isA && isList) return jsonRes({ class: classesA });
    if (isB && isList) return jsonRes({ class: [{ type_id: 88, type_name: "喜剧片" }] });
    if (isA && isCatPage && t === "6") return jsonRes({ list: [], pagecount: 1 });
    if (isA && isCatPage) return jsonRes({ list: [vod(101, "甲全部")], pagecount: 1 });
    if (isB && isCatPage) throw new Error("down");
    if (isB && u.includes("ac=videolist")) { await delay(600); return jsonRes({ list: [], class: [], pagecount: 1 }); }
    if (u.includes("ac=videolist")) return jsonRes({ list: [vod(100, "甲最新")], class: classesA, pagecount: 1 });
  }
  if (scenario === "m3-null-list") {
    // M3：甲分类 list:[null] 畸形不得永久 loading，须落失败/换乙源上屏
    if (isA && isList) return jsonRes({ class: classesA });
    if (isB && isList) return jsonRes({ class: classesB });
    if (isA && isCatPage) return jsonRes({ list: [null], pagecount: 1 });
    if (isB && isCatPage) return jsonRes({ list: [vod(200, "乙全部")], pagecount: 1 });
    if (u.includes("ac=videolist")) return jsonRes({ list: [vod(100, "甲最新")], class: classesA, pagecount: 1 });
  }
  if (scenario === "empty-first") {
    if (isA && isList) return jsonRes({ class: classesA });
    if (isB && isList) return jsonRes({ class: classesB });
    if (isA && isCatPage) return jsonRes({ list: [], pagecount: 1 });
    if (isB && isCatPage) return jsonRes({ list: [vod(200, "乙全部")], pagecount: 1 });
    if (u.includes("ac=videolist")) return jsonRes({ list: [vod(100, "甲最新")], class: classesA, pagecount: 1 });
  }
  // 通用：甲源首页成功（胜出为当前源），分类请求失败；乙源分类成功
  if (isA && isList) return jsonRes({ class: classesA });
  if (isB && isList) return jsonRes({ class: scenario === "no-same" ? [{ type_id: 88, type_name: "喜剧片" }] : classesB });
  if (isC && isList) return jsonRes({ class: [{ type_id: 99, type_name: "丙源专属" }] });
  // no-same 隔离具体签路径：甲源「全部」成功（否则进页即兜底换乙源、甲签消失），具体签失败
  if (scenario === "no-same" && isA && isCatPage && !t) return jsonRes({ list: [vod(101, "甲全部")], pagecount: 1 });
  if (isA && isCatPage) throw new Error("down");
  if (isB && isCatPage && t === "66") return jsonRes({ list: [vod(6601, "乙动作")], pagecount: 1 });
  if (isB && isCatPage && !t) return jsonRes({ list: [vod(200, "乙全部")], pagecount: 1 });
  if (isC && isCatPage) return jsonRes({ list: [vod(300, "丙全部")], pagecount: 1 });
  if (u.includes("ac=videolist")) return jsonRes({ list: [vod(100, "甲最新")], class: classesA, pagecount: 1 });
  return jsonRes({}, 404);
});

async function seed(sources: any[]) {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-video-sources", JSON.stringify(sources));
  installFetch(mockFetch);
}
const srcAB = [
  { id: "s1", name: "甲源", api: A, enabled: true, isDefault: true },
  { id: "s2", name: "乙源", api: B, enabled: true },
];

beforeEach(() => { scenario = ""; requested = []; failAll = true; nowOffset = 0; inCategory = false; });

describe("分类兜底方案A（2026-12-12）", () => {
  it("全部：当前源失败→乙源兜底上屏且分类签换乙源表", async () => {
    await seed(srcAB);
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByText("乙全部"), { timeout: 8000 });
    await waitFor(() => u.getByLabelText("乙源专属"));
    expect(u.queryByLabelText("甲源专属")).toBeNull();
  });

  it("具体签：失败换源同名匹配，按新源 t=66 查、不复用旧 t=6", async () => {
    await seed(srcAB);
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("分类"));
    // Toast 2.4s 过期（CR-20261220 整改第2轮 Low1）：进页「全部」甲源失败、
    // 乙源兜底已切 active 到乙源并发「已切换数据源：乙源」；点具体签后赢家
    // 仍乙源、不再发新 Toast，点签后再等 Toast 命中的是陈旧 Toast，
    // CI 间隔 >2.4s 过期必超时。故进页后立即新鲜捕获 Toast（2.4s 窗口内，
    // 证明进页兜底切换到乙源），再点具体签；具体签换源由「乙动作」+
    // t=66 + 无 t=6 证明，断言不弱化（Toast 还收紧到乙源）。
    await waitFor(() => expect(u.queryByText(/已切换数据源：乙源/)).not.toBeNull(), { timeout: 8000 });
    await waitFor(() => u.getByLabelText("动作片"));
    requested = [];
    await fireEvent.press(u.getByLabelText("动作片"));
    await waitFor(() => u.getByText("乙动作"), { timeout: 8000 });
    expect(requested.some((x) => x.startsWith(B) && /[?&]t=6(?:&|$)/.test(x))).toBe(false);
    expect(requested.some((x) => x.startsWith(B) && x.includes("t=66"))).toBe(true);
  });

  it("具体签：新源无同名签→回全部并提示", async () => {
    scenario = "no-same";
    await seed(srcAB);
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByLabelText("动作片"));
    await fireEvent.press(u.getByLabelText("动作片"));
    // Toast 同上：先单独捕获 Toast，再等列表/分类签稳定标记
    await waitFor(() => expect(u.queryByText(/已切换数据源/)).not.toBeNull(), { timeout: 8000 });
    await waitFor(() => {
      u.getByText("乙全部");
      u.getByLabelText("喜剧片");
    }, { timeout: 8000 });
  });

  it("分类表 ac=list 失败→换源取表", async () => {
    scenario = "classes-fail";
    await seed(srcAB);
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByLabelText("乙源专属"), { timeout: 8000 });
  });

  it("全部启用源失败→失败态，重试成功恢复", async () => {
    scenario = "all-fail";
    await seed(srcAB);
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByText(/加载失败/), { timeout: 8000 });
    failAll = false;
    await fireEvent.press(u.getByText(/加载失败/));
    await waitFor(() => u.getByText("恢复甲"), { timeout: 8000 });
  });

  it("成人过滤开：兜底池不含成人源", async () => {
    await seed([...srcAB, { id: "s3", name: "丙源", api: C, enabled: true, isAdult: true }]);
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByText("乙全部"), { timeout: 8000 });
    expect(requested.some((x) => x.startsWith(C) && x.includes("pg="))).toBe(false);
  });

  it("当前源空列表→继续兜底乙源（异常）", async () => {
    scenario = "empty-first";
    await seed(srcAB);
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByText("乙全部"), { timeout: 8000 });
  });

  it("分类表补取总时限8秒：两慢源耗尽后不再查后续源（异常）", async () => {
    scenario = "classes-deadline";
    const realNow = Date.now;
    const spy = jest.spyOn(Date, "now").mockImplementation(() => realNow() + nowOffset);
    try {
      await seed([...srcAB,
        { id: "s3", name: "丙源", api: C, enabled: true },
        { id: "s4", name: "丁源", api: D, enabled: true }]);
      const u = await render(<App />);
      await waitFor(() => u.getByText("甲最新"), { timeout: 8000 });
      requested = [];
      inCategory = true;
      await fireEvent.press(u.getByLabelText("分类"));
      await waitFor(() => expect(requested.some((x) => x.startsWith(B) && x.includes("ac=list"))).toBe(true), { timeout: 8000 });
      await act(async () => {});
      expect(requested.some((x) => (x.startsWith(C) || x.startsWith(D)) && x.includes("ac=list"))).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it("表兜底换源 remap 选中签：同名签按新源 t=66 查、不复用旧 t=6（异常）", async () => {
    scenario = "remap";
    await seed([...srcAB, { id: "s3", name: "丙源", api: C, enabled: true }]);
    await AsyncStorage.setItem("luna-cms-classes", JSON.stringify({ [A]: { classes: classesA, savedAt: Date.now() } }));
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByLabelText("动作片"), { timeout: 8000 });
    await fireEvent.press(u.getByLabelText("动作片"));
    await waitFor(() => u.getByText("丙动作"), { timeout: 8000 });
    expect(requested.some((x) => x.startsWith(C) && /[?&]t=6(?:&|$)/.test(x))).toBe(false);
    expect(requested.some((x) => x.startsWith(C) && x.includes("t=66"))).toBe(true);
  });

  it("兜底池有常规源时排除测试源：常规全失败也不落测试源（异常）", async () => {
    scenario = "test-excluded";
    await seed([...srcAB, { id: "s3", name: "CF测试源", api: C, enabled: true }]);
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByText(/加载失败/), { timeout: 8000 });
    expect(requested.some((x) => x.startsWith(C) && x.includes("pg="))).toBe(false);
    expect(u.queryByText("测试全部")).toBeNull();
  });

  it("H1 具体签回落全部全失败→失败态非假空态（审查待修）", async () => {
    scenario = "h1-fallback-all-fail";
    await seed(srcAB);
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByText("甲全部"), { timeout: 8000 });
    await waitFor(() => u.getByLabelText("动作片"));
    requested = [];
    await fireEvent.press(u.getByLabelText("动作片"));
    // 回落乙源「全部」请求确已发出且失败后：失败态（重试在、空态文案不在）
    await waitFor(
      () => {
        expect(requested.some((x) => x.startsWith(B) && x.includes("pg=") && !/[?&]t=/.test(x))).toBe(true);
        expect(u.queryByText("该分类下暂无内容")).toBeNull();
        expect(u.queryByText(/加载失败/)).not.toBeNull();
      },
      { timeout: 5000 },
    );
  });

  it("M3 分类 list:[null] 畸形不永久 loading，换乙源上屏（审查待修）", async () => {
    scenario = "m3-null-list";
    await seed(srcAB);
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByText("乙全部"), { timeout: 5000 });
  });

  it("无启用源：空态不发分类请求（回归）", async () => {
    await seed([{ id: "s1", name: "甲源", api: A, enabled: false, isDefault: true }]);
    const u = await render(<App />);
    await act(async () => {});
    await fireEvent.press(u.getByLabelText("分类"));
    await act(async () => {});
    expect(requested.filter((x) => x.includes("pg="))).toHaveLength(0);
  });
});
