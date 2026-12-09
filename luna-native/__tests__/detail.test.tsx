import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App from "../App";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// mock CMS：源 A 有《测试剧》65 集（详情含演员/评分/长简介），源 B 同名 10 集（测速命中）
const epsUrl = (n: number, host: string) => Array.from({ length: n }, (_, i) => `第${i + 1}集$https://${host}/${i + 1}.m3u8`).join("#");
const longDesc = "这是一段超过八十个字的简介，用来验证详情页简介折叠与展开的交互是否正常工作，继续补充一些文字凑满长度，确保超过八十个字阈值后出现展开按钮，折叠状态下只显示前四行，点击展开后显示完整简介内容，再点击收起恢复折叠状态。";
const detailA = {
  vod_id: 501,
  vod_name: "测试剧",
  vod_pic: "",
  type_name: "电视剧",
  vod_class: "剧情",
  vod_year: 2024,
  vod_area: "中国大陆",
  vod_actor: "张三，李四",
  vod_director: "王导",
  vod_score: 8.5,
  vod_content: longDesc,
  vod_play_url: epsUrl(65, "a.com"),
};
const detailB = { ...detailA, vod_id: 502, vod_play_url: epsUrl(10, "b.com") };
const listItem = { vod_id: 501, vod_name: "测试剧", vod_pic: "", type_name: "电视剧", vod_year: 2024, vod_hits: 10, vod_score: 8.5, vod_play_url: epsUrl(65, "a.com") };

const mockFetch = jest.fn(async (url: string) => {
  const rawU = String(url);
  const u = rawU.includes("/proxy?url=") ? decodeURIComponent(rawU.split("/proxy?url=")[1]) : rawU;
  if (u.includes("ac=videolist") && u.includes("ids=501")) {
    return { ok: true, status: 200, json: async () => ({ list: [detailA] }), text: async () => "" };
  }
  if (u.includes("ac=videolist") && u.includes("ids=502")) {
    return { ok: true, status: 200, json: async () => ({ list: [detailB] }), text: async () => "" };
  }
  if (u.includes("ac=videolist") && u.includes("wd=")) {
    // 测速/换源搜索：B 源回 10 集条目，A 源回 65 集条目
    const hit = u.includes("cms-b.example.com") ? detailB : detailA;
    return { ok: true, status: 200, json: async () => ({ list: [hit] }), text: async () => "" };
  }
  if ((u.includes("ac=list") || u.includes("ac=videolist"))) {
    return { ok: true, status: 200, json: async () => ({ list: [listItem], class: [{ type_id: 2, type_name: "电视剧" }], pagecount: 1 }), text: async () => "" };
  }
  if (u.includes("search_subjects")) {
    return { ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" };
  }
  if (u.endsWith(".m3u8")) {
    // 流层深探：播放列表可达
    return { ok: true, status: 200, json: async () => ({}), text: async () => "#EXTM3U\n#EXTINF:10,\nseg1.ts" };
  }
  if (u.endsWith(".ts")) {
    // 流层深探：首分片可达
    return { ok: true, status: 206, json: async () => ({}), text: async () => "" };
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
      { id: "s1", name: "测试源A", api: "https://cms-a.example.com/api", enabled: true, isDefault: true },
      { id: "s2", name: "测试源B", api: "https://cms-b.example.com/api", enabled: true },
    ]),
  );
  (globalThis as any).fetch = mockFetch;
  mockFetch.mockClear();
});

const openDetail = async (utils: any) => {
  await fireEvent.press(utils.getByLabelText("分类"));
  await waitFor(() => expect(utils.getByText("测试剧")).toBeTruthy());
  await fireEvent.press(utils.getByLabelText("测试剧"));
  await waitFor(() => expect(utils.getByText("选集 · 共 65 集")).toBeTruthy());
};

describe("详情页（批次 3）", () => {
  it("详情渲染：评分/演员/选集分页与倒序", async () => {
    const utils = await render(<App />);
    await openDetail(utils);
    const { getByText, getByLabelText, queryByLabelText } = utils;
    expect(getByText("8.5")).toBeTruthy();
    expect(getByText("张三")).toBeTruthy();
    expect(getByText(/播放第1集/)).toBeTruthy();
    // 第 1 页 30 集
    expect(getByLabelText("第1集")).toBeTruthy();
    expect(getByLabelText("第30集")).toBeTruthy();
    expect(queryByLabelText("第31集")).toBeNull();
    // 切到第 2 页
    await fireEvent.press(getByLabelText("显示 31-60 集"));
    await waitFor(() => expect(getByLabelText("第31集")).toBeTruthy());
    expect(queryByLabelText("第1集")).toBeNull();
    // 倒序后第一页从第 65 集开始
    await fireEvent.press(getByLabelText("倒序"));
    await waitFor(() => expect(getByLabelText("第65集")).toBeTruthy());
    expect(getByLabelText("第36集")).toBeTruthy();
  });

  it("详情页点追剧：条目本体存入本地条目库（导出不再只剩 ID）", async () => {
    const utils = await render(<App />);
    await openDetail(utils);
    await fireEvent.press(utils.getAllByText("追剧").at(-1)!);
    await waitFor(async () => {
      const items = JSON.parse((await AsyncStorage.getItem("luna-imported-items")) || "[]");
      expect(items.some((x: any) => x.title === "测试剧")).toBe(true);
    });
    const wl = JSON.parse((await AsyncStorage.getItem("luna-watchlist")) || "[]");
    expect(wl.length).toBe(1);
  });

  it("简介折叠/展开", async () => {
    const utils = await render(<App />);
    await openDetail(utils);
    const { getByText, queryByText } = utils;
    await waitFor(() => expect(getByText("展开")).toBeTruthy());
    await fireEvent.press(getByText("展开"));
    await waitFor(() => expect(getByText("收起")).toBeTruthy());
    expect(queryByText("展开")).toBeNull();
  });

  it("资源与测速 sheet：探测结果与换源重开详情", async () => {
    const utils = await render(<App />);
    await openDetail(utils);
    const { getByText, getByLabelText, queryByText } = utils;
    expect(getByText("测试源A")).toBeTruthy();
    await fireEvent.press(getByText("切换资源"));
    await waitFor(() => expect(getByText("资源与测速")).toBeTruthy());
    // B 源探测命中 10 集，A 源为当前播放
    await waitFor(() => expect(getByText("10 集")).toBeTruthy());
    expect(getByText("当前播放")).toBeTruthy();
    expect(getByLabelText("重新测速")).toBeTruthy();
    // 点 B 源换源：详情在 B 源重开，集数变 10
    await fireEvent.press(getByLabelText("测试源B"));
    await waitFor(() => expect(getByText("选集 · 共 10 集")).toBeTruthy());
    expect(queryByText("资源与测速")).toBeNull();
  });

  it("追剧切换落盘 id 列表", async () => {
    const utils = await render(<App />);
    await openDetail(utils);
    const { getAllByText, getByText } = utils;
    await fireEvent.press(getAllByText("追剧").at(-1)!);
    await waitFor(() => expect(getByText("已加入追剧")).toBeTruthy());
    const stored = JSON.parse((await AsyncStorage.getItem("luna-watchlist")) || "[]");
    expect(stored).toContain("cms-501");
  });

  it("演员 chips 点按跳搜索", async () => {
    const utils = await render(<App />);
    await openDetail(utils);
    const { getByLabelText, getByDisplayValue, queryByText } = utils;
    await fireEvent.press(getByLabelText("张三"));
    await waitFor(() => expect(getByDisplayValue("张三")).toBeTruthy());
    expect(queryByText("选集 · 共 65 集")).toBeNull();
  });
});
