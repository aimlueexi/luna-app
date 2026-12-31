// QA 阶段 3（测试先行，2026-12-11 Lu 确认基线）：首页去豆瓣主推卡、
// 继续观看分页大卡、去查看全部、YouTube 式顶栏搜索、搜索页历史/语音占位。
// 功能未实现前本文件应失败，失败原因须为功能缺失。
//
// 给 Developer 的可测性约定（实现时按此命名，QA 基线不可擅自改）：
// - 顶栏搜索图标按钮 accessibilityLabel="搜索"；铃铛沿用「提醒」
// - 继续观看横滑容器 testID="continue-pager"（horizontal + pagingEnabled 或 snap）
// - 继续观看卡片容器 testID={`continue-card-${item.id}`}，宽度 < 屏宽（露边）
// - 圆点容器 testID="continue-dots"，单条时不渲染
// - 语音按钮 accessibilityLabel="语音搜索"，点击 Toast 含「待实现」
// - 历史行填充箭头 accessibilityLabel={`将${keyword}填入搜索框`}
// - 清除历史按钮 accessibilityLabel="清除历史"
// - 有历史时推荐区标题「你可能喜欢」；无历史时热门区标题「热门搜索」
import { Dimensions, Text } from "react-native";
import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App, { __setSearchDebounceMsForTest } from "../App";
import { installFetch, makeFetchMock } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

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
  if (u.includes("live.example.com")) return { ok: true, status: 200, json: async () => ({}), text: async () => "#EXTM3U\n#EXTINF:-1,频道一\nhttps://live.example.com/1.m3u8\n" };
  if (u.includes("wd=")) {
    const wd = decodeURIComponent(u.split("wd=")[1].split("&")[0]);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        list: [{ vod_id: 901, vod_name: wd, vod_pic: "", type_name: "电影", vod_year: 2024, vod_hits: 1, vod_play_url: "https://a.com/1.m3u8" }],
      }),
      text: async () => "",
    };
  }
  if (u.includes("ac=list") || u.includes("ac=videolist")) {
    return { ok: true, status: 200, json: async () => ({ list: cmsList, class: [] }), text: async () => "" };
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

const histItem = (id: string, title: string, progress = 40) => ({
  id,
  title,
  poster: "",
  category: "电视剧",
  progress,
  currentEpisode: 2,
  episodes: 10,
  watchedAt: Date.now(),
  timeLeft: "",
  episodeUrls: ["https://a.com/1.m3u8", "https://a.com/2.m3u8"],
});

async function seed(opts: { watch?: any[]; searchHist?: any[]; live?: boolean } = {}) {
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem(
    "luna-video-sources",
    JSON.stringify([{ id: "s1", name: "测试源", api: "https://cms.example.com/api", enabled: true, isDefault: true }]),
  );
  if (opts.watch) await AsyncStorage.setItem("luna-watch-history", JSON.stringify(opts.watch));
  if (opts.searchHist) await AsyncStorage.setItem("luna-search-history", JSON.stringify(opts.searchHist));
  if (opts.live)
    await AsyncStorage.setItem(
      "luna-live-sources",
      JSON.stringify([{ id: "l1", name: "直播源一", m3u: "https://live.example.com/a.m3u", enabled: true }]),
    );
}

/** 全部 Text 文本按渲染顺序（用于分区顺序断言） */
function textOrder(utils: any): string[] {
  // RNTL v14 无 UNSAFE_getAllByType：从 container 递归收集 Text 节点（同 visual-guard 口径）
  const out: string[] = [];
  const walk = (node: any) => {
    if (!node || typeof node !== "object") return;
    const typeName = typeof node.type === "string" ? node.type : node.type?.displayName || node.type?.name || "";
    if (node.type === Text || typeName === "Text") {
      const c = node.props?.children;
      const txt = Array.isArray(c) ? c.filter((x: any) => typeof x === "string").join("") : typeof c === "string" ? c : "";
      if (txt) out.push(txt);
    }
    (node.children || []).forEach(walk);
  };
  walk(utils.container);
  return out;
}

beforeEach(async () => {
  __setSearchDebounceMsForTest(0);
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  installFetch(mockFetch);
});
afterEach(() => __setSearchDebounceMsForTest(500));

describe("首页基线（去主推卡/顺序/去查看全部）", () => {
  it("无豆瓣主推卡：豆瓣第 1 条只出现一次，「豆瓣热门推荐」只作分区标题出现一次", async () => {
    await seed({ watch: [histItem("h1", "历史剧")] });
    const u = await render(<App />);
    await waitFor(() => u.getByText("豆瓣热片一"));
    expect(u.getAllByText("豆瓣热片一")).toHaveLength(1);
    expect(u.getAllByText("豆瓣热门推荐")).toHaveLength(1);
  });

  it("分区顺序：继续观看 → 最新上映 → 豆瓣热门推荐 → 正在直播", async () => {
    await seed({ watch: [histItem("h1", "历史剧")], live: true });
    const u = await render(<App />);
    await waitFor(() => u.getByText("正在直播"));
    const order = textOrder(u);
    const idx = (s: string) => order.indexOf(s);
    expect(idx("继续观看")).toBeGreaterThanOrEqual(0);
    expect(idx("继续观看")).toBeLessThan(idx("最新上映"));
    expect(idx("最新上映")).toBeLessThan(idx("豆瓣热门推荐"));
    expect(idx("豆瓣热门推荐")).toBeLessThan(idx("正在直播"));
  });

  it("首页无任何「查看全部」（继续观看与最新上映均无）", async () => {
    await seed({ watch: [histItem("h1", "历史剧")], live: true });
    const u = await render(<App />);
    await waitFor(() => u.getByText("最新上映"));
    expect(u.queryByText("查看全部")).toBeNull();
    expect(u.queryByLabelText("查看全部")).toBeNull();
  });
});

describe("继续观看分页大卡", () => {
  it("多条：横滑分页容器 + 露边卡宽 + 圆点，单继续播无从头看", async () => {
    await seed({ watch: [histItem("h1", "历史剧"), histItem("h2", "另一部剧", 78)] });
    const u = await render(<App />);
    await waitFor(() => u.getByTestId("continue-pager"));
    const pager = u.getByTestId("continue-pager");
    expect(pager.props.horizontal).toBe(true);
    expect(pager.props.pagingEnabled === true || pager.props.snapToInterval > 0).toBe(true);
    const card = u.getByTestId("continue-card-h1");
    const flat = JSON.stringify(card.props.style);
    const m = flat.match(/"width":\s*([\d.]+)/);
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBeLessThan(Dimensions.get("window").width); // 露边提示可滑
    expect(u.getByTestId("continue-dots")).toBeTruthy();
    expect(u.getAllByLabelText("继续播")).toHaveLength(2);
    expect(u.queryByText("从头看")).toBeNull();
  });

  it("边界：单条继续观看无圆点", async () => {
    await seed({ watch: [histItem("h1", "历史剧")] });
    const u = await render(<App />);
    await waitFor(() => u.getByTestId("continue-pager"));
    expect(u.queryByTestId("continue-dots")).toBeNull();
    expect(u.getAllByLabelText("继续播")).toHaveLength(1);
  });

  it("异常：无继续观看记录整区隐藏（无分页容器/无继续播，最新上映仍在）", async () => {
    await seed({ watch: [] });
    const u = await render(<App />);
    await waitFor(() => u.getByText("最新上映"));
    expect(u.queryByTestId("continue-pager")).toBeNull();
    expect(u.queryByLabelText("继续播")).toBeNull();
    expect(u.queryByText("继续观看")).toBeNull();
  });

  it("异常：已看完（progress=100）不进继续观看区", async () => {
    await seed({ watch: [histItem("h1", "看完的剧", 100)] });
    const u = await render(<App />);
    await waitFor(() => u.getByText("最新上映"));
    expect(u.queryByTestId("continue-pager")).toBeNull();
  });
});

describe("顶栏 YouTube 式搜索入口", () => {
  it("左 Luna TV、右铃铛+搜索图标，无内嵌搜索框", async () => {
    await seed({ watch: [histItem("h1", "历史剧")] });
    const u = await render(<App />);
    await waitFor(() => u.getByText("最新上映"));
    u.getByLabelText("提醒");
    u.getByLabelText("搜索");
    expect(u.queryByText("搜索片名、演员或热播剧...")).toBeNull();
    expect(u.queryByLabelText("搜索片名、演员或热播剧...")).toBeNull();
  });

  it("点搜索图标进搜索页：返回+搜索框（语音占位已隐藏）；返回回首页", async () => {
    await seed({});
    const u = await render(<App />);
    await waitFor(() => u.getByLabelText("搜索"));
    await fireEvent.press(u.getByLabelText("搜索"));
    await waitFor(() => u.getByPlaceholderText("搜索片名、演员或热播剧..."));
    u.getByLabelText("返回");
    expect(u.queryByLabelText("语音搜索")).toBeNull();
    await fireEvent.press(u.getByLabelText("返回"));
    await waitFor(() => u.getByLabelText("搜索"));
    expect(u.queryByPlaceholderText("搜索片名、演员或热播剧...")).toBeNull();
  });

  it("Q4：语音搜索占位入口已隐藏", async () => {
    await seed({});
    const u = await render(<App />);
    await waitFor(() => u.getByLabelText("搜索"));
    await fireEvent.press(u.getByLabelText("搜索"));
    await waitFor(() => u.getByPlaceholderText("搜索片名、演员或热播剧..."));
    expect(u.queryByLabelText("语音搜索")).toBeNull();
  });
});

describe("搜索页历史（YouTube 式）", () => {
  const hist = [
    { keyword: "历史关键词甲", searchedAt: 1765000000 },
    { keyword: "历史关键词乙", searchedAt: 1764900000 },
  ];

  it("有历史：历史行+你可能喜欢，点词直搜出结果", async () => {
    await seed({ searchHist: hist });
    const u = await render(<App />);
    await waitFor(() => u.getByLabelText("搜索"));
    await fireEvent.press(u.getByLabelText("搜索"));
    await waitFor(() => u.getByText("搜索历史"));
    u.getByText("历史关键词甲");
    u.getByText("你可能喜欢");
    await fireEvent.press(u.getByLabelText("历史关键词甲"));
    await waitFor(() => expect(u.getByPlaceholderText("搜索片名、演员或热播剧...").props.value).toBe("历史关键词甲"));
    // 第二批零文案：区头无「N 个结果」，以结果卡上屏+左关键词区头判定直搜出结果
    await waitFor(() => u.getByLabelText("历史关键词甲 · 2024 · 电影"), { timeout: 4000 });
    expect(u.getAllByText("“历史关键词甲”")).toHaveLength(1);
    expect(u.queryAllByText(/个结果/)).toHaveLength(0);
  });

  it("↖ 填充箭头只填入搜索框不搜索（无结果区出现）", async () => {
    await seed({ searchHist: hist });
    const u = await render(<App />);
    await waitFor(() => u.getByLabelText("搜索"));
    await fireEvent.press(u.getByLabelText("搜索"));
    await waitFor(() => u.getByLabelText("将历史关键词乙填入搜索框"));
    const callsBefore = (mockFetch as any).mock.calls.length;
    await fireEvent.press(u.getByLabelText("将历史关键词乙填入搜索框"));
    await waitFor(() => expect(u.getByPlaceholderText("搜索片名、演员或热播剧...").props.value).toBe("历史关键词乙"));
    // 填充不得触发 wd= 搜索请求
    const wdCalls = (mockFetch as any).mock.calls.slice(callsBefore).filter((c: any[]) => String(c[0]).includes("wd="));
    expect(wdCalls).toHaveLength(0);
  });

  it("清除历史：点后历史区消失且落盘清除", async () => {
    await seed({ searchHist: hist });
    const u = await render(<App />);
    await waitFor(() => u.getByLabelText("搜索"));
    await fireEvent.press(u.getByLabelText("搜索"));
    await waitFor(() => u.getByLabelText("清除历史"));
    await fireEvent.press(u.getByLabelText("清除历史"));
    await waitFor(() => expect(u.queryByText("搜索历史")).toBeNull());
    expect(u.queryByText("历史关键词甲")).toBeNull();
    const raw = await AsyncStorage.getItem("luna-search-history");
    expect(raw === null || JSON.parse(raw)).toEqual(raw === null ? null : []);
  });

  it("异常：无历史显示热门推荐（豆瓣热门标题），无搜索历史区", async () => {
    await seed({ searchHist: [] });
    const u = await render(<App />);
    await waitFor(() => u.getByText("豆瓣热片一"));
    await fireEvent.press(u.getByLabelText("搜索"));
    await waitFor(() => u.getByText("热门搜索"));
    u.getByText("豆瓣热片二");
    expect(u.queryByText("搜索历史")).toBeNull();
  });

  it("历史落盘去重置顶：重复搜同词只留一条且在最前", async () => {
    await seed({ searchHist: hist });
    const u = await render(<App />);
    await waitFor(() => u.getByLabelText("搜索"));
    await fireEvent.press(u.getByLabelText("搜索"));
    const input = await waitFor(() => u.getByPlaceholderText("搜索片名、演员或热播剧..."));
    await fireEvent.changeText(input, "历史关键词乙");
    await fireEvent(input, "submitEditing");
    await waitFor(async () => {
      const raw = JSON.parse((await AsyncStorage.getItem("luna-search-history")) || "[]");
      expect(raw.map((x: any) => x.keyword)).toEqual(["历史关键词乙", "历史关键词甲"]);
    });
  });

  it("边界：长关键词历史行不溢出（单行省略）且可点", async () => {
    const long = "这是一个非常非常长的搜索关键词用来验证历史行单行省略不会溢出屏幕宽度啊啊啊";
    await seed({ searchHist: [{ keyword: long, searchedAt: 1765000000 }] });
    const u = await render(<App />);
    await waitFor(() => u.getByLabelText("搜索"));
    await fireEvent.press(u.getByLabelText("搜索"));
    const node = await waitFor(() => u.getByText(long));
    expect(node.props.numberOfLines).toBe(1);
    u.getByLabelText(long);
    u.getByLabelText(`将${long}填入搜索框`);
  });

  it("边界：空关键词提交不写历史", async () => {
    await seed({ searchHist: [] });
    const u = await render(<App />);
    await waitFor(() => u.getByLabelText("搜索"));
    await fireEvent.press(u.getByLabelText("搜索"));
    const input = await waitFor(() => u.getByPlaceholderText("搜索片名、演员或热播剧..."));
    await fireEvent.changeText(input, "   ");
    await fireEvent(input, "submitEditing");
    const raw = await AsyncStorage.getItem("luna-search-history");
    expect(raw === null || JSON.parse(raw).length === 0).toBe(true);
  });

  it("异常 M1：填充态失焦不空白，发现面板仍显示", async () => {
    await seed({ searchHist: hist });
    const u = await render(<App />);
    await waitFor(() => u.getByLabelText("搜索"));
    await fireEvent.press(u.getByLabelText("搜索"));
    await waitFor(() => u.getByLabelText("将历史关键词乙填入搜索框"));
    await fireEvent.press(u.getByLabelText("将历史关键词乙填入搜索框"));
    const input = u.getByPlaceholderText("搜索片名、演员或热播剧...");
    await waitFor(() => expect(input.props.value).toBe("历史关键词乙"));
    await fireEvent(input, "blur");
    // 等失焦 150ms 隐藏定时器触发后，填充态仍应显示发现面板而非空白页
    await new Promise((r) => setTimeout(r, 300));
    expect(u.queryByText("搜索历史")).not.toBeNull();
    expect(u.queryByText("历史关键词甲")).not.toBeNull();
    expect(u.queryByText("你可能喜欢")).not.toBeNull();
    expect(u.getByPlaceholderText("搜索片名、演员或热播剧...").props.value).toBe("历史关键词乙");
  });

  it("异常 L4：填充态失焦不刷新历史（顺序与 searchedAt 不变）", async () => {
    await seed({ searchHist: hist });
    const u = await render(<App />);
    await waitFor(() => u.getByLabelText("搜索"));
    await fireEvent.press(u.getByLabelText("搜索"));
    await waitFor(() => u.getByLabelText("将历史关键词乙填入搜索框"));
    await fireEvent.press(u.getByLabelText("将历史关键词乙填入搜索框"));
    const input = u.getByPlaceholderText("搜索片名、演员或热播剧...");
    await waitFor(() => expect(input.props.value).toBe("历史关键词乙"));
    await fireEvent(input, "blur");
    await new Promise((r) => setTimeout(r, 300));
    const raw = JSON.parse((await AsyncStorage.getItem("luna-search-history")) || "[]");
    expect(raw).toEqual(hist);
  });
});
