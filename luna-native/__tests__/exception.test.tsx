import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App, { __setSearchDebounceMsForTest } from "../App";
import { installFetch, makeFetchMock } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// 每测试文件统一的两源备用数据，供 need-item 的用例点开详情
const listItem = { vod_id: 901, vod_name: "可点剧", vod_pic: "", type_name: "电视剧", vod_year: 2024, vod_hits: 10, vod_play_url: "https://a.com/1.m3u8" };

const setSources = (list: any[]) => AsyncStorage.setItem("luna-video-sources", JSON.stringify(list));
const setLiveSources = (list: any[]) => AsyncStorage.setItem("luna-live-sources", JSON.stringify(list));

// 按 URL 分流的 fetch 规则；不命中规则则抛网络错误（模拟离线/请求失败）
let fetchRule: ((u: string) => any) | null = null;
const mockFetch = makeFetchMock(async (u) => {
  if (fetchRule) return fetchRule(u);
  throw new TypeError("Network request failed");
});

beforeEach(async () => {
  __setSearchDebounceMsForTest(0); // 搜索防抖注入 0，免真实等待 500ms
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await setSources([
    { id: "s1", name: "测试源A", api: "https://cms-a.example.com/api", enabled: true, isDefault: true },
    { id: "s2", name: "测试源B", api: "https://cms-b.example.com/api", enabled: true },
  ]);
  fetchRule = null;
  installFetch(mockFetch);
});

afterEach(() => {
  __setSearchDebounceMsForTest(500); // 还原默认防抖
});

const openDataAndConfig = async (utils: any) => {
  await waitFor(() => utils.getByLabelText("我的"));
  await fireEvent.press(utils.getByLabelText("我的"));
  await waitFor(() => utils.getByText("偏好与系统配置"));
  await fireEvent.press(utils.getByLabelText("数据与配置"));
};

describe("异常场景：fetch 直接抛错", () => {
  it("1.1 首页取数抛错：不崩溃，显示重试按钮而非白屏/持续加载", async () => {
    fetchRule = (u) => {
      if ((u.includes("ac=list") || u.includes("ac=videolist"))) throw new TypeError("Network request failed");
      if (u.includes("search_subjects"))
        return { ok: true, status: 200, json: async () => ({ subjects: [{ id: "d1", title: "豆瓣热片一", cover: "", url: "https://movie.douban.com/subject/1" }] }), text: async () => "" };
      throw new TypeError("Network request failed");
    };
    const { getByText, queryByText } = await render(<App />);
    await waitFor(() => getByText("加载失败，点击重试"), { timeout: 6000 });
    expect(queryByText("暂无首页内容")).toBeNull();
  });

  it("1.2 分类取数抛错：不崩溃，分类页显示重试按钮", async () => {
    fetchRule = (u) => {
      if (u.includes("ac=list") || u.includes("ac=videolist")) throw new TypeError("Network request failed");
      return { ok: true, status: 200, json: async () => ({}), text: async () => "" };
    };
    const { getByLabelText, getByText } = await render(<App />);
    await fireEvent.press(getByLabelText("分类"));
    await waitFor(() => getByText("加载失败，点击重试"), { timeout: 6000 });
  });

  it("1.3 搜索取数抛错：全源可重试失败落partial+继续查找，不卡死", async () => {
    fetchRule = (u) => {
      if (u.includes("wd=")) throw new TypeError("Network request failed");
      return { ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" };
    };
    const { getByLabelText, getByText, queryByText } = await render(<App />);
    await fireEvent.press(getByLabelText("搜索"));
    const input = getByLabelText("搜索片名、演员或热播剧...");
    await fireEvent.changeText(input, "任意");
    await waitFor(() => getByText("继续查找"), { timeout: 8000 });
    expect(queryByText(/部分源未查完/)).toBeNull();
    getByText("继续查找");
    expect(queryByText("视频源暂时不可用")).toBeNull(); // 不落死胡同
    expect(queryByText("没有找到匹配结果")).toBeNull();
  });

  it("1.4 详情取数抛错：CMS 详情接口失败不卡死加载态，详情页仍可渲染并返回", async () => {
    fetchRule = (u) => {
      if (u.includes("ids=")) throw new TypeError("Network request failed"); // 详情接口
      if ((u.includes("ac=list") || u.includes("ac=videolist")))
        return { ok: true, status: 200, json: async () => ({ list: [listItem], class: [] }), text: async () => "" };
      return { ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" };
    };
    const { getByLabelText, getByText, getAllByText, queryByText } = await render(<App />);
    await waitFor(() => getByText("可点剧"), { timeout: 6000 });
    await fireEvent.press(getByLabelText("可点剧"));
    // 详情页打开且不持续显示“加载中…”：标题与播放按钮可见即可判定加载态结束
    await waitFor(() => expect(getAllByText("可点剧").length).toBeGreaterThan(0));
    await waitFor(() => getByText("立即播放"));
    expect(queryByText("播放失败")).toBeNull(); // 详情本身未报播放地址错误（仅取数失败）
  });
});

describe("异常场景：首页数据源失败自动切下一个源", () => {
  it("2.1 默认源取数失败/空时自动回落下一个启用源，显示第二个源数据且无切换 toast", async () => {
    fetchRule = (u) => {
      if (u.includes("cms-a.example.com") && (u.includes("ac=list") || u.includes("ac=videolist"))) throw new TypeError("Network request failed");
      if (u.includes("cms-b.example.com") && (u.includes("ac=list") || u.includes("ac=videolist"))) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ list: [{ vod_id: 801, vod_name: "源B片", vod_pic: "", type_name: "电影", vod_year: 2024, vod_hits: 100, vod_play_url: "https://b.com/1.m3u8" }], class: [] }),
          text: async () => "",
        };
      }
      return { ok: true, status: 200, json: async () => ({ subjects: [{ id: "d1", title: "豆瓣热片一", cover: "", url: "https://movie.douban.com/subject/1" }] }), text: async () => "" };
    };
    const { getByText, queryByText } = await render(<App />);
    // 第二批内部状态不上屏：换源无 toast，只以源B数据上屏为据
    await waitFor(() => getByText("源B片"), { timeout: 8000 });
    expect(queryByText(/已切换到|已切换数据源/)).toBeNull();
  });
});

describe("异常场景：导入非法 JSON / 空字符串 / 截断 JSON", () => {
  const openImportSheet = async (utils: any) => {
    await openDataAndConfig(utils);
    await waitFor(() => utils.getByLabelText("导入配置"));
    await fireEvent.press(utils.getByLabelText("导入配置"));
    await waitFor(() => utils.getByLabelText("粘贴 JSON 文本"));
  };

  const pasteAndPress = async (utils: any, json: string) => {
    await fireEvent.changeText(utils.getByLabelText("粘贴 JSON 文本"), json);
    await fireEvent.press(utils.getByLabelText("导入 JSON"));
  };

  it("3.1 导入非法 JSON 提示失败且现有视频源不被清空", async () => {
    await setSources([{ id: "keep", name: "保留源", api: "https://keep.example.com/api", enabled: true }]);
    const utils = await render(<App />);
    await openImportSheet(utils);
    await pasteAndPress(utils, "{invalid json");
    utils.getByText(/导入失败：/); // Toast 2.4s 过期：press flush 后同步断言（文案本 it 首次出现）
    await waitFor(async () => {
      const list = JSON.parse((await AsyncStorage.getItem("luna-video-sources")) || "[]");
      expect(list.some((s: any) => s.name === "保留源")).toBe(true);
    });
  });

  it("3.2 导入截断 JSON 提示失败且现有视频源不被清空", async () => {
    await setSources([{ id: "keep", name: "保留源", api: "https://keep.example.com/api", enabled: true }]);
    const utils = await render(<App />);
    await openImportSheet(utils);
    await pasteAndPress(utils, '{"sources":[{"name":"断","api":"');
    utils.getByText(/导入失败：/); // Toast 2.4s 过期：press flush 后同步断言（文案本 it 首次出现）
    await waitFor(async () => {
      const list = JSON.parse((await AsyncStorage.getItem("luna-video-sources")) || "[]");
      expect(list.some((s: any) => s.name === "保留源")).toBe(true);
    });
  });

  it("3.3 导入空字符串提示先粘贴内容，现有源不受影响", async () => {
    await setSources([{ id: "keep", name: "保留源", api: "https://keep.example.com/api", enabled: true }]);
    const utils = await render(<App />);
    await openImportSheet(utils);
    await pasteAndPress(utils, "");
    utils.getByText("请先粘贴 JSON 内容"); // Toast 同步断言（同上）
    await waitFor(async () => {
      const list = JSON.parse((await AsyncStorage.getItem("luna-video-sources")) || "[]");
      expect(list.some((s: any) => s.name === "保留源")).toBe(true);
    });
  });
});

describe("异常场景：本地存储坏数据", () => {
  it("4.1 视频源存损坏 JSON 与非数组对象，启动不白屏回空态正常渲染", async () => {
    await AsyncStorage.setItem("luna-video-sources", "{broken json");
    await AsyncStorage.setItem("luna-watchlist", '{"not":"an array"}');
    await AsyncStorage.setItem("luna-watch-history", "null");
    const { getByText } = await render(<App />);
    await waitFor(() => getByText("暂无首页内容"), { timeout: 6000 });
    await waitFor(() => getByText("去配置视频源"));
    // 读取后回默认空数组，不崩
    await waitFor(async () => expect(JSON.parse((await AsyncStorage.getItem("luna-video-sources")) || "[]")).toEqual([]));
  });
});

describe("异常场景：搜索部分源失败", () => {
  it("5.1 一个源 fetch 抛错、其余正常，结果正常合并且不显示“视频源暂时不可用”", async () => {
    fetchRule = (u) => {
      if (u.includes("wd=")) {
        if (u.includes("cms-a.example.com")) throw new TypeError("Network request failed");
        return {
          ok: true,
          status: 200,
          json: async () => ({ list: [{ vod_id: 701, vod_name: "独一片", vod_pic: "", type_name: "电影", vod_year: 2023, vod_hits: 100, vod_play_url: "https://b.com/1.m3u8" }] }),
          text: async () => "",
        };
      }
      return { ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" };
    };
    const { getByLabelText, getByText, queryByText } = await render(<App />);
    await fireEvent.press(getByLabelText("搜索"));
    const input = getByLabelText("搜索片名、演员或热播剧...");
    await fireEvent.changeText(input, "片");
    await waitFor(() => getByText("独一片"), { timeout: 8000 });
    expect(queryByText("视频源暂时不可用")).toBeNull();
  });
});

describe("异常场景：分类分页第 2 页失败/空页", () => {
  const catVod = (id: number, name: string, year: number, area: string) => ({
    vod_id: id,
    vod_name: name,
    vod_pic: "",
    type_name: "电影",
    vod_class: "剧情",
    vod_year: year,
    vod_area: area,
    vod_hits: 100,
    vod_play_url: "https://a.com/1.m3u8",
  });
  const catPage1 = [
    catVod(201, "科幻片A", 2024, "中国大陆"),
    catVod(202, "科幻片B", 2023, "美国"),
    catVod(203, "剧情片C", 2024, "中国大陆"),
    catVod(204, "剧情片D", 2023, "美国"),
    catVod(205, "科幻片E", 2024, "美国"),
    catVod(206, "动作片F", 2022, "中国大陆"),
  ];

  it("6.1 分类第 2 页抛错：第 1 页保留、不清空、不重复，弹出重试提示", async () => {
    fetchRule = (u) => {
      if (u.includes("pg=2") && (u.includes("ac=list") || u.includes("ac=videolist"))) throw new TypeError("Network request failed");
      if ((u.includes("ac=list") || u.includes("ac=videolist")))
        return { ok: true, status: 200, json: async () => ({ list: catPage1, class: [], pagecount: 2 }), text: async () => "" };
      return { ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" };
    };
    const { getByText, getAllByText, getByLabelText } = await render(<App />);
    await fireEvent.press(getByLabelText("分类"));
    await waitFor(() => getByText("科幻片A"), { timeout: 6000 });
    await fireEvent.press(getByText("加载更多"));
    await waitFor(() => getByText("加载失败，请稍后重试"), { timeout: 6000 });
    getByText("科幻片A");
    expect(getAllByText("科幻片A")).toHaveLength(1);
  });

  it("6.2 分类第 2 页空页：第 1 页保留、不重复、不再出现加载更多", async () => {
    fetchRule = (u) => {
      if (u.includes("pg=2") && (u.includes("ac=list") || u.includes("ac=videolist")))
        return { ok: true, status: 200, json: async () => ({ list: [], class: [], pagecount: 2 }), text: async () => "" };
      if ((u.includes("ac=list") || u.includes("ac=videolist")))
        return { ok: true, status: 200, json: async () => ({ list: catPage1, class: [], pagecount: 2 }), text: async () => "" };
      return { ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" };
    };
    const { getByText, getAllByText, queryByText, getByLabelText } = await render(<App />);
    await fireEvent.press(getByLabelText("分类"));
    await waitFor(() => getByText("科幻片A"), { timeout: 6000 });
    await fireEvent.press(getByText("加载更多"));
    await waitFor(() => expect(queryByText("加载更多")).toBeNull(), { timeout: 6000 });
    getByText("科幻片A");
    expect(getAllByText("科幻片A")).toHaveLength(1);
  });
});

describe("异常场景：直播源 m3u 拉取失败", () => {
  it("8.1 直播源 m3u 取数失败：频道列表显示失败/空态，不崩溃", async () => {
    await setLiveSources([{ id: "lv1", name: "测试直播", m3u: "https://live.example.com/all.m3u", epg: "", enabled: true }]);
    fetchRule = (u) => {
      if (u.includes("live.example.com")) throw new TypeError("Network request failed");
      return { ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" };
    };
    const { getByLabelText, getByText } = await render(<App />);
    await fireEvent.press(getByLabelText("我的"));
    await waitFor(() => getByLabelText("直播源管理"));
    await fireEvent.press(getByLabelText("直播源管理"));
    // 直播源列表仍渲染，且源行显示读取失败（channelState 回退为 fail）
    await waitFor(() => getByText("测试直播"), { timeout: 6000 });
    await waitFor(() => getByText("无法读取"), { timeout: 6000 });
  });
});

describe("异常场景：海报字段（ac=list 不带 vod_pic）", () => {
  it("9.1 最新上映走 videolist 取海报，list 只供分类表", async () => {
    fetchRule = (u) => {
      if (u.includes("ac=videolist"))
        return { ok: true, status: 200, json: async () => ({ list: [{ ...listItem, vod_name: "有海报剧", vod_pic: "https://img.example.com/p.jpg" }] }), text: async () => "" };
      if (u.includes("ac=list"))
        return { ok: true, status: 200, json: async () => ({ list: [{ ...listItem, vod_name: "无海报剧", vod_pic: undefined }], class: [{ type_id: 1, type_name: "电影" }] }), text: async () => "" };
      return { ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" };
    };
    const { getByText, queryByText } = await render(<App />);
    await waitFor(() => getByText("有海报剧"), { timeout: 6000 });
    expect(queryByText("无海报剧")).toBeNull();
  });

  it("9.2 videolist 抛错时回落 list 条目，首页不空", async () => {
    fetchRule = (u) => {
      if (u.includes("ac=videolist")) throw new TypeError("Network request failed");
      if (u.includes("ac=list"))
        return { ok: true, status: 200, json: async () => ({ list: [{ ...listItem, vod_name: "回落剧" }], class: [] }), text: async () => "" };
      return { ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" };
    };
    const { getByText } = await render(<App />);
    await waitFor(() => getByText("回落剧"), { timeout: 6000 });
  });
});

// QA 基线变更（2026-12-21，Lu 选定父签聚合子签，局部推翻 2026-12-12
// 「只查自身」）：有子签的父签聚合自身+子签合并去重；子签/全部/无
// type_pid 源站仍只查自身。详见 five-problems-app-20261221.test.tsx P4。
describe("异常场景：分类签按源站原样（2026-12-21 基线：父签聚合子签，子签只查自身）", () => {
  const classes = [
    { type_id: 20, type_pid: 0, type_name: "电影片" },
    { type_id: 21, type_pid: 20, type_name: "动作片" },
    { type_id: 22, type_pid: 20, type_name: "喜剧片" },
    { type_id: 28, type_pid: 20, type_name: "纪录片" },
  ];
  const mk = (id: number, name: string) => ({ ...listItem, vod_id: id, vod_name: name });

  it("10.1 点电影片父签聚合子签 t=20/21/22/28 合并去重（2026-12-21 新基线）", async () => {
    const requested: string[] = [];
    fetchRule = (u) => {
      if (u.includes("ac=videolist") && u.includes("t=")) {
        requested.push(u);
        const t = /[?&]t=(\d+)/.exec(u)?.[1];
        // 父签自身只有 1 条，子签各 8 条且跨子签重复同一 vod_id
        const list = t === "20"
          ? [mk(1000, "父类片0")]
          : [mk(1000, "父类片0"), ...Array.from({ length: 7 }, (_, i) => mk(Number(t) * 100 + i, `子签${t}片${i}`))];
        return { ok: true, status: 200, json: async () => ({ list, pagecount: 1 }), text: async () => "" };
      }
      if (u.includes("ac=list"))
        return { ok: true, status: 200, json: async () => ({ list: [mk(901, "首页片")], class: classes }), text: async () => "" };
      if (u.includes("ac=videolist"))
        return { ok: true, status: 200, json: async () => ({ list: [mk(901, "首页片")] }), text: async () => "" };
      return { ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" };
    };
    const utils = await render(<App />);
    await waitFor(() => utils.getByText("首页片"), { timeout: 6000 });
    await fireEvent.press(utils.getByLabelText("分类"));
    await waitFor(() => utils.getByLabelText("电影片"));
    await fireEvent.press(utils.getByLabelText("电影片"));
    await waitFor(() => utils.getByText("父类片0"), { timeout: 6000 });
    await waitFor(() => utils.getByText("子签21片0"), { timeout: 6000 });
    const ts = requested.map((r) => /[?&]t=(\d+)/.exec(r)?.[1]);
    // 单源聚合：自身+三个子签各请求一次，不重复扇出
    expect([...new Set(ts)].sort()).toEqual(["20", "21", "22", "28"]);
    expect(utils.getAllByText("父类片0")).toHaveLength(1);
  });

  it("10.2 父签聚合全失败显重试，恢复后子分类签可单独查询", async () => {
    let failAll = true;
    fetchRule = (u) => {
      if (u.includes("ac=videolist") && u.includes("t=") && failAll) throw new TypeError("Network request failed");
      if (u.includes("ac=videolist") && u.includes("t=21"))
        return { ok: true, status: 200, json: async () => ({ list: [mk(2001, "子分类片")], pagecount: 1 }), text: async () => "" };
      if (u.includes("ac=videolist") && u.includes("t="))
        return { ok: true, status: 200, json: async () => ({ list: [], pagecount: 1 }), text: async () => "" };
      if (u.includes("ac=list"))
        return { ok: true, status: 200, json: async () => ({ list: [mk(901, "首页片")], class: classes }), text: async () => "" };
      if (u.includes("ac=videolist"))
        return { ok: true, status: 200, json: async () => ({ list: [mk(901, "首页片")] }), text: async () => "" };
      return { ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" };
    };
    const utils = await render(<App />);
    await waitFor(() => utils.getByText("首页片"), { timeout: 6000 });
    await fireEvent.press(utils.getByLabelText("分类"));
    await waitFor(() => utils.getByLabelText("电影片"));
    await fireEvent.press(utils.getByLabelText("电影片"));
    await waitFor(() => utils.getByText("加载失败，点击重试"), { timeout: 6000 });
    failAll = false;
    await fireEvent.press(utils.getByLabelText("动作片"));
    await waitFor(() => utils.getByText("子分类片"), { timeout: 6000 });
  });
});

describe("异常场景：豆瓣点按直达详情 / 搜索限流", () => {
  const doubanRule = (hit: boolean) => (u: string) => {
    if (u.includes("search_subjects"))
      return { ok: true, status: 200, json: async () => ({ subjects: [{ id: "d1", title: "豆瓣热片一", cover: "", url: "https://movie.douban.com/subject/1" }] }), text: async () => "" };
    if (u.includes("wd="))
      return { ok: true, status: 200, json: async () => ({ list: hit ? [{ ...listItem, vod_id: 777, vod_name: "豆瓣热片一" }] : [] }), text: async () => "" };
    if (u.includes("ac=list") || u.includes("ac=videolist"))
      return { ok: true, status: 200, json: async () => ({ list: [{ ...listItem, vod_name: "首页片" }], class: [] }), text: async () => "" };
    return { ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" };
  };

  it("11.1 豆瓣卡精确匹配到源站影片时直达详情，不进搜索页", async () => {
    fetchRule = doubanRule(true);
    const utils = await render(<App />);
    await waitFor(() => expect(utils.getAllByText("豆瓣热片一").length).toBeGreaterThan(0), { timeout: 6000 });
    await fireEvent.press(utils.getAllByLabelText("豆瓣热片一")[0]);
    await waitFor(() => utils.getByText("立即播放"), { timeout: 6000 });
  });

  it("11.2 豆瓣卡源站无精确匹配时落到搜索页", async () => {
    fetchRule = doubanRule(false);
    const utils = await render(<App />);
    await waitFor(() => expect(utils.getAllByText("豆瓣热片一").length).toBeGreaterThan(0), { timeout: 6000 });
    await fireEvent.press(utils.getAllByLabelText("豆瓣热片一")[0]);
    await waitFor(() => expect(utils.queryByText("立即播放")).toBeNull(), { timeout: 6000 });
    await waitFor(() => utils.getByDisplayValue("豆瓣热片一"), { timeout: 6000 });
  });

  // 方案依据（搜索预算方案 A，Lu 2026-12-22 确认）：搜索并发 4→6，
  // 旧基线峰值 4 已过时；新口径跑满 6 且不超过 6，双向锁死不弱化。
  it("11.3 搜索并发跑满 6 且不超过 6 个源（方案A 并发 4→6）", async () => {
    await setSources(
      Array.from({ length: 8 }, (_, i) => ({ id: `s${i}`, name: `源${i}`, api: `https://cms-${i}.example.com/api`, enabled: true, isDefault: i === 0 })),
    );
    let inflight = 0;
    let maxInflight = 0;
    let wdCount = 0;
    // 闸门挂住首波请求测峰值，不靠固定 sleep 猜启动错峰（CI 慢机稳定）
    let releaseGate!: () => void;
    const gate = new Promise<void>((r) => { releaseGate = r; });
    fetchRule = async (u: string) => {
      if (u.includes("wd=")) {
        wdCount += 1;
        inflight += 1;
        maxInflight = Math.max(maxInflight, inflight);
        await gate;
        inflight -= 1;
        return { ok: true, status: 200, json: async () => ({ list: [{ ...listItem, vod_name: "并发片", vod_pic: "https://img.example.com/p.jpg" }] }), text: async () => "" }; // 第四批带海报不触发首源回落，wdCount=8源首查
      }
      if (u.includes("ac=list") || u.includes("ac=videolist"))
        return { ok: true, status: 200, json: async () => ({ list: [{ ...listItem, vod_name: "首页片" }], class: [] }), text: async () => "" };
      return { ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" };
    };
    const utils = await render(<App />);
    await waitFor(() => utils.getByText("首页片"), { timeout: 6000 });
    await fireEvent.press(utils.getByLabelText("搜索"));
    const input = await waitFor(() => utils.getByPlaceholderText("搜索片名、演员或热播剧..."), { timeout: 6000 });
    await fireEvent.changeText(input, "并发片");
    // 首波须同时在途 6 个（<6 即并发回退，超时红）；第 7/8 源不得提前启动
    await waitFor(() => expect(wdCount).toBe(6), { timeout: 4000 });
    expect(inflight).toBe(6);
    expect(maxInflight).toBe(6);
    releaseGate();
    await waitFor(() => expect(utils.getAllByText("并发片").length).toBeGreaterThan(0), { timeout: 8000 });
    // 等 8 源全部查完再断峰值：跑满 6（<6 红）且不超 6（>6 红），双向锁死
    await waitFor(() => expect(wdCount).toBe(8), { timeout: 8000 });
    expect(maxInflight).toBe(6);
  });
});

describe("通知铃铛入口范围", () => {
  it("12.1 铃铛只在首页和我的显示，分类和追剧不显示", async () => {
    fetchRule = (u) => {
      if (u.includes("ac=list") || u.includes("ac=videolist"))
        return { ok: true, status: 200, json: async () => ({ list: [{ ...listItem, vod_name: "首页片" }], class: [] }), text: async () => "" };
      return { ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" };
    };
    const utils = await render(<App />);
    await waitFor(() => utils.getByText("首页片"), { timeout: 6000 });
    expect(utils.queryByLabelText("提醒")).not.toBeNull(); // 首页有
    await fireEvent.press(utils.getByLabelText("分类"));
    await waitFor(() => expect(utils.queryByLabelText("提醒")).toBeNull(), { timeout: 6000 });
    await fireEvent.press(utils.getAllByLabelText("追剧").at(-1)!);
    await waitFor(() => expect(utils.queryByLabelText("提醒")).toBeNull(), { timeout: 6000 });
    await fireEvent.press(utils.getByLabelText("我的"));
    await waitFor(() => expect(utils.queryByLabelText("提醒")).not.toBeNull(), { timeout: 6000 });
  });
});
