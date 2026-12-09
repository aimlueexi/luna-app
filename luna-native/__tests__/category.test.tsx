import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App from "../App";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// mock CMS：分类表含固定六个中的两个 + 一个源站自有分类（国产剧）；
// 全部第 1 页 6 条（题材/年份/地区可组合筛选），第 2 页 2 条，pagecount=2；
// 电影（t=1）单独 2 条。
const classes = [
  { type_id: 1, type_name: "电影" },
  { type_id: 2, type_name: "电视剧" },
  { type_id: 6, type_name: "国产剧" },
];
const vod = (id: number, name: string, cls: string, year: number, area: string) => ({
  vod_id: id,
  vod_name: name,
  vod_pic: "",
  type_name: "电影",
  vod_class: cls,
  vod_year: year,
  vod_area: area,
  vod_hits: 100,
  vod_play_url: "https://a.com/1.m3u8",
});
const page1 = [
  vod(201, "科幻片A", "科幻", 2024, "中国大陆"),
  vod(202, "科幻片B", "科幻", 2023, "美国"),
  vod(203, "剧情片C", "剧情", 2024, "中国大陆"),
  vod(204, "剧情片D", "剧情", 2023, "美国"),
  vod(205, "科幻片E", "科幻", 2024, "美国"),
  vod(206, "动作片F", "动作", 2022, "中国大陆"),
];
const page2 = [vod(207, "分页片G", "剧情", 2024, "中国大陆"), vod(208, "分页片H", "动作", 2023, "美国")];
const movies = [vod(301, "电影甲", "剧情", 2024, "中国大陆"), vod(302, "电影乙", "科幻", 2023, "美国")];

const mockFetch = jest.fn(async (url: string) => {
  const rawU = String(url);
  const u = rawU.includes("/proxy?url=") ? decodeURIComponent(rawU.split("/proxy?url=")[1]) : rawU;
  if (u.includes("ac=videolist") && u.includes("t=1")) {
    return { ok: true, status: 200, json: async () => ({ list: movies, pagecount: 1 }), text: async () => "" };
  }
  if ((u.includes("ac=list") || u.includes("ac=videolist")) && u.includes("pg=2")) {
    return { ok: true, status: 200, json: async () => ({ list: page2, class: classes, pagecount: 2 }), text: async () => "" };
  }
  if ((u.includes("ac=list") || u.includes("ac=videolist"))) {
    return { ok: true, status: 200, json: async () => ({ list: page1, class: classes, pagecount: 2 }), text: async () => "" };
  }
  if (u.includes("search_subjects")) {
    return { ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" };
  }
  return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
});

beforeEach(async () => {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem(
    "luna-video-sources",
    JSON.stringify([{ id: "s1", name: "测试源", api: "https://cms.example.com/api", enabled: true, isDefault: true }]),
  );
  (globalThis as any).fetch = mockFetch;
  mockFetch.mockClear();
});

describe("分类页（批次 2）", () => {
  it("源站分类表渲染（固定置顶 + 源站自有）与全部列表", async () => {
    const { getByLabelText, getByText } = await render(<App />);
    await fireEvent.press(getByLabelText("分类"));
    await waitFor(() => expect(getByText("科幻片A")).toBeTruthy());
    expect(getByLabelText("国产剧")).toBeTruthy();
    expect(getByLabelText("电影")).toBeTruthy();
    expect(getByText("动作片F")).toBeTruthy();
  });

  it("切换分类按 t 取数", async () => {
    const { getByLabelText, getByText, queryByText } = await render(<App />);
    await fireEvent.press(getByLabelText("分类"));
    await waitFor(() => expect(getByText("科幻片A")).toBeTruthy());
    await fireEvent.press(getByLabelText("电影"));
    await waitFor(() => expect(getByText("电影甲")).toBeTruthy());
    expect(getByText("电影乙")).toBeTruthy();
    expect(queryByText("科幻片A")).toBeNull();
  });

  it("题材+年份 AND 筛选与筛选范围小字", async () => {
    const { getByLabelText, getByText, queryByText } = await render(<App />);
    await fireEvent.press(getByLabelText("分类"));
    await waitFor(() => expect(getByText("科幻片A")).toBeTruthy());
    await fireEvent.press(getByLabelText("筛选"));
    await waitFor(() => expect(getByText("筛选仅作用于当前列表")).toBeTruthy());
    await fireEvent.press(getByLabelText("科幻"));
    await waitFor(() => expect(queryByText("剧情片C")).toBeNull());
    expect(getByText("科幻片B")).toBeTruthy();
    expect(getByText("科幻片E")).toBeTruthy();
    await fireEvent.press(getByLabelText("2023"));
    await waitFor(() => expect(queryByText("科幻片A")).toBeNull());
    expect(getByText("科幻片B")).toBeTruthy();
    // 筛选生效时副行显「年份 · 地区」
    expect(getByText("2023 · 美国")).toBeTruthy();
  });

  it("筛选无结果显筛选空状态，清除筛选恢复", async () => {
    const { getByLabelText, getByText } = await render(<App />);
    await fireEvent.press(getByLabelText("分类"));
    await waitFor(() => expect(getByText("科幻片A")).toBeTruthy());
    await fireEvent.press(getByLabelText("筛选"));
    await fireEvent.press(getByLabelText("科幻"));
    await fireEvent.press(getByLabelText("2022"));
    await waitFor(() => expect(getByText("当前筛选下暂无内容")).toBeTruthy());
    await fireEvent.press(getByText("清除筛选"));
    await waitFor(() => expect(getByText("科幻片A")).toBeTruthy());
    expect(getByText("动作片F")).toBeTruthy();
  });

  it("分页加载更多追加第 2 页", async () => {
    const { getByLabelText, getByText } = await render(<App />);
    await fireEvent.press(getByLabelText("分类"));
    await waitFor(() => expect(getByText("科幻片A")).toBeTruthy());
    await fireEvent.press(getByText("加载更多"));
    await waitFor(() => expect(getByText("分页片G")).toBeTruthy());
    expect(getByText("分页片H")).toBeTruthy();
    expect(getByText("科幻片A")).toBeTruthy();
  });
});
