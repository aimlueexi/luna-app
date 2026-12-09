import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App from "../App";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// mock CMS 最新列表：8 条，hits 递减；最新上映排除热榜前 5 后应剩第 6-8 条
const cmsList = Array.from({ length: 8 }, (_, i) => ({
  vod_id: 101 + i,
  vod_name: `测试片${i + 1}`,
  vod_pic: "",
  type_name: "电影",
  vod_year: 2024,
  vod_hits: 1000 - i * 100,
  vod_play_url: "https://a.com/1.m3u8",
}));

const mockFetch = jest.fn(async (url: string) => {
  const rawU = String(url);
  const u = rawU.includes("/proxy?url=") ? decodeURIComponent(rawU.split("/proxy?url=")[1]) : rawU;
  if ((u.includes("ac=list") || u.includes("ac=videolist"))) {
    return { ok: true, status: 200, json: async () => ({ list: cmsList, class: [] }), text: async () => "" };
  }
  if (u.includes("search_subjects")) {
    return {
      ok: true,
      status: 200,
      json: async () => ({ subjects: [{ id: "d1", title: "豆瓣热片一", cover: "", url: "https://movie.douban.com/subject/1" }] }),
      text: async () => "",
    };
  }
  return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
});

beforeEach(async () => {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  (globalThis as any).fetch = mockFetch;
  mockFetch.mockClear();
});

describe("Luna native app 首页（批次 1）", () => {
  it("无视频源时显示空态", async () => {
    await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
    const { getByText } = await render(<App />);
    await waitFor(() => expect(getByText("暂无首页内容")).toBeTruthy());
    expect(getByText("去配置视频源")).toBeTruthy();
  });

  it("有源时最新上映渲染（排除热榜前 5）+ 豆瓣主推卡", async () => {
    await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
    await AsyncStorage.setItem(
      "luna-video-sources",
      JSON.stringify([{ id: "s1", name: "测试源", api: "https://cms.example.com/api", enabled: true, isDefault: true }]),
    );
    const { getByText, getAllByText, queryByText } = await render(<App />);
    await waitFor(() => expect(getByText("最新上映")).toBeTruthy());
    await waitFor(() => expect(getByText("测试片6")).toBeTruthy());
    expect(queryByText("测试片1")).toBeNull();
    // 豆瓣第 1 条同时出现在主推卡与豆瓣行
    await waitFor(() => expect(getAllByText("豆瓣热片一")).toHaveLength(2));
    expect(getByText("已经到底啦")).toBeTruthy();
  });

  it("首次启动弹使用声明，同意后消失并落盘", async () => {
    const { getByText, queryByText } = await render(<App />);
    await waitFor(() => expect(getByText("使用声明")).toBeTruthy());
    await fireEvent.press(getByText("同意并继续"));
    await waitFor(() => expect(queryByText("使用声明")).toBeNull());
    expect(await AsyncStorage.getItem("luna-disclaimer-accepted")).toBe("1");
  });

  it("底部四 tab 与原型一致（首页/分类/追剧/我的）", async () => {
    await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
    const { getByLabelText } = await render(<App />);
    await waitFor(() => expect(getByLabelText("首页")).toBeTruthy());
    expect(getByLabelText("分类")).toBeTruthy();
    expect(getByLabelText("追剧")).toBeTruthy();
    expect(getByLabelText("我的")).toBeTruthy();
  });
});
