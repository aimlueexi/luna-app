import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App from "../App";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// mock：两个源并行搜索，都有「同名片」(2024) → 去重后 1 条、计数 2 个源；
// 豆瓣给 2 条热门标题作真实热搜。
const vod = (id: number, name: string, year: number) => ({
  vod_id: id,
  vod_name: name,
  vod_pic: "",
  type_name: "电影",
  vod_year: year,
  vod_hits: 100,
  vod_play_url: "https://a.com/1.m3u8",
});
const src1Results = [vod(401, "同名片", 2024), vod(402, "独一无二", 2023)];
const src2Results = [vod(501, "同名片", 2024), vod(502, "另一部", 2022)];

let searchMode: "ok" | "fail" | "empty" = "ok";
const mockFetch = jest.fn(async (url: string) => {
  const rawU = String(url);
  const u = rawU.includes("/proxy?url=") ? decodeURIComponent(rawU.split("/proxy?url=")[1]) : rawU;
  if (u.includes("wd=")) {
    if (searchMode === "fail") return { ok: false, status: 500, json: async () => ({}), text: async () => "" };
    if (searchMode === "empty") return { ok: true, status: 200, json: async () => ({ list: [] }), text: async () => "" };
    const list = u.includes("cms1.example.com") ? src1Results : src2Results;
    return { ok: true, status: 200, json: async () => ({ list }), text: async () => "" };
  }
  if ((u.includes("ac=list") || u.includes("ac=videolist"))) {
    return { ok: true, status: 200, json: async () => ({ list: [], class: [] }), text: async () => "" };
  }
  if (u.includes("search_subjects")) {
    return {
      ok: true,
      status: 200,
      json: async () => ({
        subjects: [
          { id: "d1", title: "豆瓣热片一", cover: "", url: "https://movie.douban.com/subject/1" },
          { id: "d2", title: "豆瓣热片二", cover: "", url: "https://movie.douban.com/subject/2" },
        ],
      }),
      text: async () => "",
    };
  }
  return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
});

beforeEach(async () => {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem(
    "luna-video-sources",
    JSON.stringify([
      { id: "s1", name: "源一", api: "https://cms1.example.com/api", enabled: true, isDefault: true },
      { id: "s2", name: "源二", api: "https://cms2.example.com/api", enabled: true },
    ]),
  );
  searchMode = "ok";
  (globalThis as any).fetch = mockFetch;
  mockFetch.mockClear();
});

describe("搜索页（批次 2）", () => {
  it("打开搜索显真实热搜（豆瓣热门标题）", async () => {
    const { getByLabelText, getByText, getAllByText } = await render(<App />);
    await waitFor(() => expect(getAllByText("豆瓣热片一").length).toBeGreaterThan(0));
    await fireEvent.press(getByLabelText("搜索片名、演员或热播剧..."));
    await waitFor(() => expect(getByText("热门搜索")).toBeTruthy());
    expect(getByText("豆瓣热片二")).toBeTruthy();
  });

  it("多源并行搜索去重合并并显「N 个源 · 年份」", async () => {
    const { getByLabelText, getByText, getAllByText } = await render(<App />);
    await fireEvent.press(getByLabelText("搜索片名、演员或热播剧..."));
    const input = getByLabelText("搜索片名、演员或热播剧...");
    await fireEvent.changeText(input, "片");
    await waitFor(() => expect(getByText("同名片")).toBeTruthy(), { timeout: 4000 });
    expect(getAllByText("同名片")).toHaveLength(1);
    expect(getByText("2 个源 · 2024")).toBeTruthy();
    expect(getByText("独一无二")).toBeTruthy();
    expect(getByText("另一部")).toBeTruthy();
  });

  it("搜索历史落盘、重开可见、可删除", async () => {
    const { getByLabelText, getByText, queryByText } = await render(<App />);
    await fireEvent.press(getByLabelText("搜索片名、演员或热播剧..."));
    const input = getByLabelText("搜索片名、演员或热播剧...");
    await fireEvent.changeText(input, "同名片");
    await fireEvent(input, "submitEditing");
    await waitFor(async () => {
      const raw = await AsyncStorage.getItem("luna-search-history");
      expect(raw).toContain("同名片");
    });
    // 返回再重开：历史 chip 可见
    await fireEvent.press(getByLabelText("返回"));
    await fireEvent.press(getByLabelText("搜索片名、演员或热播剧..."));
    await waitFor(() => expect(getByText("搜索历史")).toBeTruthy());
    expect(getByLabelText("同名片")).toBeTruthy();
    // 删除该条
    await fireEvent.press(getByLabelText("删除同名片"));
    await waitFor(() => expect(queryByText("搜索历史")).toBeNull());
  });

  it("全部源失败显「视频源暂时不可用」+ 重新搜索", async () => {
    searchMode = "fail";
    const { getByLabelText, getByText } = await render(<App />);
    await fireEvent.press(getByLabelText("搜索片名、演员或热播剧..."));
    const input = getByLabelText("搜索片名、演员或热播剧...");
    await fireEvent.changeText(input, "片");
    await waitFor(() => expect(getByText("视频源暂时不可用")).toBeTruthy(), { timeout: 4000 });
    expect(getByText("重新搜索")).toBeTruthy();
  });

  it("无结果显「没有找到匹配结果」+ 换个关键词", async () => {
    searchMode = "empty";
    const { getByLabelText, getByText } = await render(<App />);
    await fireEvent.press(getByLabelText("搜索片名、演员或热播剧..."));
    const input = getByLabelText("搜索片名、演员或热播剧...");
    await fireEvent.changeText(input, "不存在的片");
    await waitFor(() => expect(getByText("没有找到匹配结果")).toBeTruthy(), { timeout: 4000 });
    expect(getByText("换个关键词")).toBeTruthy();
  });
});
