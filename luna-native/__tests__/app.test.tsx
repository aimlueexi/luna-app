import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App from "../App";
import { installFetch, makeFetchMock } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// mock CMS 最新列表：8 条，hits 递减；新基线最新上映=源数据全量，不再排除热榜前 5
const cmsList = Array.from({ length: 8 }, (_, i) => ({
  vod_id: 101 + i,
  vod_name: `测试片${i + 1}`,
  vod_pic: "",
  type_name: "电影",
  vod_year: 2024,
  vod_hits: 1000 - i * 100,
  vod_play_url: "https://a.com/1.m3u8",
}));

const mockFetch = makeFetchMock(async (u) => {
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
  installFetch(mockFetch);
});

describe("Luna native app 首页（批次 1）", () => {
  it("无视频源时显示空态", async () => {
    await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
    const { getByText } = await render(<App />);
    await waitFor(() => getByText("暂无首页内容"));
    getByText("去配置视频源");
  });

  it("有源时最新上映渲染源数据全量（含热榜前 5），无豆瓣主推卡", async () => {
    await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
    await AsyncStorage.setItem(
      "luna-video-sources",
      JSON.stringify([{ id: "s1", name: "测试源", api: "https://cms.example.com/api", enabled: true, isDefault: true }]),
    );
    const { getByText, getAllByText, queryByText } = await render(<App />);
    await waitFor(() => getByText("最新上映"));
    await waitFor(() => getByText("测试片1"));
    getByText("测试片6");
    getByText("测试片8");
    // 豆瓣第 1 条只在豆瓣行出现一次（主推卡已删，2026-12-11 基线）
    await waitFor(() => expect(getAllByText("豆瓣热片一")).toHaveLength(1));
    // 第四批：「已经到底啦」全站删除，加载终局后亦不渲染
    expect(queryByText("已经到底啦")).toBeNull();
  });

  it("首次启动弹使用声明，同意后消失并落盘", async () => {
    const { getByText, queryByText } = await render(<App />);
    await waitFor(() => getByText("使用声明"));
    await fireEvent.press(getByText("同意并继续"));
    await waitFor(() => expect(queryByText("使用声明")).toBeNull());
    expect(await AsyncStorage.getItem("luna-disclaimer-accepted")).toBe("1");
  });

  it("底部四 tab 与原型一致（首页/分类/追剧/我的）", async () => {
    await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
    const { getByLabelText } = await render(<App />);
    await waitFor(() => getByLabelText("首页"));
    getByLabelText("分类");
    getByLabelText("追剧");
    getByLabelText("我的");
  });
});
