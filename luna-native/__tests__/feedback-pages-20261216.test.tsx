// QA 基线（2026-12-16，补日志：首页/分类/追剧/我的四页所有操作接入
// 诊断日志；业务代码未实现，预期先红）。只 QA 改用例，开发只改业务代码。
// 不动 UI 文案布局。断言即验收标准，不得降标：
// ① 每条操作日志须同条含「页面 + 动作 + 目标/值」（message 或 data 均可），
//    如「操作 首页 点卡: 科幻片A」「操作 分类 筛选 题材=科幻」；只记
//    「操作」二字或只靠 tab 切换日志冒充具体操作不算接入。
// ② 首页：分区加载（最新上映/豆瓣/直播 开始或完成、失败重试）、通知、
//    搜索入口/提交/历史填充·删除·清除/热搜/结果点卡、继续观看点卡·
//    继续播·横滑分页、最新/豆瓣点卡与追剧增删、豆瓣标签、直播分组·
//    频道·全部频道、纵向滚动（onScroll 节流，连续事件不得逐条刷屏）、
//    无源空态去配置。
// ③ 分类：进入加载、分类 chip、筛选展开/题材·年份·地区 chip/清除筛选、
//    点卡、追剧增删、滚动节流、触底分页（onEndReached 与加载更多按钮
//    均须记分页触发+页码）、加载失败重试。
// ④ 追剧：三 tab 切换、追剧卡详情/续播/取消追剧、继续看行点按/续播/
//    删除、历史行详情/续播/删除/清空历史、撤销、空态回首页、滚动节流。
// ⑤ 我的：进 11 个子页与返回、通知；播放与外观/推荐与过滤全部开关、
//    单选、保存类操作；语言切换；访问保护设/改/关（密码明文绝不入日志）；
//    网络代理保存/鉴权开关；关于（GitHub/检查更新/隐私说明）；
//    视频源/直播源/TVBox 增删改启停设默认·收藏·检测·EPG·同步、
//    导入（粘贴/URL/选文件）与导出、网络诊断开始/完成/导出报告；
//    数据导入导出/复制/保存文件/三类清除；反馈诊断开关/导出/清空取消。
// ⑥ 例外（与既有基线一致，不要求持久日志）：清空日志确认后日志为 0、
//    恢复出厂后旧日志全清——这两步的日志会被自身清除动作抹掉；
//    诊断开关由开→关不落日志（关时不记优先），关→开须落一条。
// ⑦ 开关关时四页操作一律不记录（logFeedback 自行拦截亦可，但生产者
//    不得绕过开关直写落盘）。
// 日志须在操作发生处记录（页面/handler/共享控件 SettingSwitch 等），
// 不得只靠 App ctx setter 猜测目标；进子页在 App/ProfileHome 处记。
// 性能：mock 异步延迟 ≥300ms，全部条件等待（waitFor），无固定 sleep
// 断言时序；分组用例一次渲染执行多操作、末尾统一断言缺失清单。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Linking, Share } from "react-native";
import App, { __setSearchDebounceMsForTest } from "../App";
import { Harness } from "./harness";
import { unwrapProxyUrl } from "./mock-fetch";
import {
  AboutPage,
  LanguagePage,
  LockPage,
  NetworkPage,
  PlaybackPage,
  RecommendPage,
} from "../src/Profile";
import { LiveSourcePage, TvboxPage, VideoSourcePage } from "../src/Sources";
import { DataPage } from "../src/DataConfig";
import { FeedbackPage } from "../src/Feedback";
import {
  clearFeedbackLogs,
  getFeedbackLogs,
  isFeedbackEnabled,
  logFeedback,
  setFeedbackEnabled,
} from "../src/feedbackLog";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// ---- 外部依赖 mock（延迟 ≥300ms）----
const delayed = <T,>(value: T, ms = 350): Promise<T> =>
  new Promise((resolve) => setTimeout(() => resolve(value), ms));

const mockPlayer: any = {
  currentTime: 0, duration: 100, bufferedPosition: 0, volume: 1, muted: false,
  playbackRate: 1, loop: false, maxResolution: null, subtitleTrack: null,
  availableVideoTracks: [], availableSubtitleTracks: [],
  play: jest.fn(), pause: jest.fn(), replace: jest.fn(), replay: jest.fn(),
  seekBy: jest.fn(), addListener: jest.fn(() => ({ remove: jest.fn() })),
};
jest.mock("expo-video", () => {
  const React = require("react");
  const { View } = require("react-native");
  return {
    useVideoPlayer: jest.fn((_s: any, setup?: any) => { if (setup) setup(mockPlayer); return mockPlayer; }),
    VideoView: React.forwardRef((props: any, ref: any) => {
      React.useImperativeHandle(ref, () => ({
        enterFullscreen: jest.fn(), exitFullscreen: jest.fn(),
        startPictureInPicture: jest.fn(), stopPictureInPicture: jest.fn(),
      }));
      return <View {...props} />;
    }),
    isPictureInPictureSupported: () => false,
  };
});
jest.mock("react-native-view-shot", () => ({
  captureScreen: () => delayed("QkFTRTY0UE5HREFUQQ=="),
  captureRef: () => delayed("QkFTRTY0UE5HREFUQQ=="),
}), { virtual: true });
jest.mock("fflate", () => ({
  zipSync: () => new Uint8Array([80, 75, 3, 4]),
  strToU8: (s: string) => new TextEncoder().encode(s),
  strFromU8: (u: Uint8Array) => new TextDecoder().decode(u),
}), { virtual: true });
jest.mock("expo-sharing", () => ({
  isAvailableAsync: () => delayed(true),
  shareAsync: () => delayed(undefined),
}), { virtual: true });
const fsMock = () => ({
  cacheDirectory: "file:///cache/",
  documentDirectory: "file:///docs/",
  EncodingType: { UTF8: "utf8", Base64: "base64" },
  writeAsStringAsync: () => delayed(undefined),
  // 选文件导入读回内容由用例经 globalThis.__pickText 控制
  readAsStringAsync: () => delayed((globalThis as any).__pickText ?? "{}"),
  getInfoAsync: () => delayed({ exists: true, size: 1024 }),
  deleteAsync: () => delayed(undefined),
  makeDirectoryAsync: () => delayed(undefined),
});
jest.mock("expo-file-system/legacy", () => fsMock());
jest.mock("expo-file-system", () => fsMock());
jest.mock("expo-document-picker", () => ({
  getDocumentAsync: () => delayed({ canceled: false, assets: [{ uri: "file:///cache/pick.json" }] }),
}));
jest.mock("expo-clipboard", () => ({
  setStringAsync: () => delayed(true),
  getStringAsync: () => delayed(""),
}));

// ---- fetch mock：CMS/豆瓣/直播/导入 URL/诊断探测，延迟 ≥300ms ----
const classes = [
  { type_id: 1, type_name: "电影" },
  { type_id: 2, type_name: "电视剧" },
  { type_id: 6, type_name: "国产剧" },
];
const vod = (id: number, name: string, extra: any = {}) => ({
  vod_id: id, vod_name: name, vod_pic: "", type_name: "电影",
  vod_class: "科幻", vod_year: 2024, vod_area: "中国大陆", vod_hits: 100,
  vod_play_url: "第1集$https://a.com/1.m3u8#第2集$https://a.com/2.m3u8",
  ...extra,
});
const page1 = [
  vod(201, "科幻片A", { vod_class: "科幻", vod_year: 2024, vod_area: "中国大陆" }),
  vod(202, "科幻片B", { vod_class: "科幻", vod_year: 2023, vod_area: "美国" }),
  vod(203, "剧情片C", { vod_class: "剧情", vod_year: 2024, vod_area: "中国大陆" }),
  vod(204, "剧情片D", { vod_class: "剧情", vod_year: 2023, vod_area: "美国" }),
  vod(205, "科幻片E", { vod_class: "科幻", vod_year: 2024, vod_area: "美国" }),
  vod(206, "动作片F", { vod_class: "动作", vod_year: 2022, vod_area: "中国大陆" }),
];
const page2 = [vod(207, "分页片G"), vod(208, "分页片H")];
const movies = [vod(301, "电影甲"), vod(302, "电影乙")];
const M3U =
  "#EXTM3U\n" +
  "#EXTINF:-1 group-title=\"央视\",央视一台\nhttps://live.example.com/c1.m3u8\n" +
  "#EXTINF:-1 group-title=\"卫视\",卫视一台\nhttps://live.example.com/w1.m3u8\n" +
  "#EXTINF:-1 group-title=\"体育\",体育一台\nhttps://live.example.com/s1.m3u8\n";
const EPG_XML =
  "<?xml version=\"1.0\"?><tv><programme start=\"20261216080000 +0800\" stop=\"20261216235900 +0800\" channel=\"c1\"><title>新闻联播</title></programme></tv>";

// 可变失败开关（重试用例）：置 true 后对应请求失败，测试内自行复位
const failFlags = { latest: false, douban: false, category: false };
const jsonRes = (body: any, status = 200) => ({
  ok: status >= 200 && status < 300, status,
  json: async () => body, text: async () => JSON.stringify(body),
});
const textRes = (text: string, status = 200) => ({
  ok: status >= 200 && status < 300, status,
  json: async () => ({}), text: async () => text,
});
const mockFetch = jest.fn(async (url: any) => {
  const u = unwrapProxyUrl(url);
  await delayed(undefined);
  if (u.includes("api.github.com")) return jsonRes({ tag_name: "v1.0" });
  if (u.includes("search_subjects")) {
    if (failFlags.douban) return jsonRes({}, 503);
    return jsonRes({ subjects: [
      { id: "d1", title: "豆瓣热片一", cover: "", url: "https://movie.douban.com/subject/1", rate: "8.0" },
      { id: "d2", title: "豆瓣热片二", cover: "", url: "https://movie.douban.com/subject/2", rate: "7.5" },
    ] });
  }
  if (u.includes("live.example.com") && u.endsWith(".m3u")) return textRes(M3U);
  if (u.includes("epg.example.com")) return textRes(EPG_XML);
  if (u.includes("imp.example.com/config.json"))
    return textRes(JSON.stringify({ sources: [{ name: "URL导入源", api: "https://urlimp.example.com/api", enabled: true }] }));
  if (u.includes("imp.example.com/tvbox.json"))
    return textRes(JSON.stringify({ sites: [{ name: "TVBoxURL源", api: "https://tvboxurl.example.com/api" }], lives: [] }));
  if (u.includes("wd=")) {
    const wd = decodeURIComponent(u.split("wd=")[1].split("&")[0]);
    return jsonRes({ list: [vod(901, wd)], class: classes, pagecount: 1 });
  }
  if (u.includes("ids=")) return jsonRes({ list: [vod(201, "科幻片A")], class: classes, pagecount: 1 });
  if (u.includes("ac=videolist") && u.includes("t=1")) return jsonRes({ list: movies, class: classes, pagecount: 1 });
  if ((u.includes("ac=list") || u.includes("ac=videolist")) && u.includes("pg=2"))
    return jsonRes({ list: page2, class: classes, pagecount: 2 });
  if (u.includes("ac=list") || u.includes("ac=videolist")) {
    if (failFlags.latest || failFlags.category) return jsonRes({}, 503);
    return jsonRes({ list: page1, class: classes, pagecount: 2 });
  }
  return jsonRes({}, 404);
});

// ---- 种子与渲染 ----
const histItem = (id: string, title: string, extra: any = {}) => ({
  id, title, poster: "", category: "电视剧", progress: 40, currentEpisode: 2,
  episodes: 10, watchedAt: Date.now(), timeLeft: "第2集 还剩20分钟",
  episodeUrls: ["https://a.com/1.m3u8", "https://a.com/2.m3u8"],
  cmsId: "201", cmsSourceApi: "https://cms.example.com/api", cmsSourceName: "测试源",
  ...extra,
});
async function seedApp(opts: {
  sources?: boolean; live?: boolean; history?: any[]; watchlist?: string[];
  searchHist?: any[];
} = {}) {
  if (opts.sources !== false)
    await AsyncStorage.setItem("luna-video-sources", JSON.stringify([
      { id: "s1", name: "测试源", api: "https://cms.example.com/api", enabled: true, isDefault: true },
      { id: "s2", name: "乙源", api: "https://cms2.example.com/api", enabled: true },
    ]));
  if (opts.live)
    await AsyncStorage.setItem("luna-live-sources", JSON.stringify([
      { id: "l1", name: "直播源一", m3u: "https://live.example.com/a.m3u", epg: "https://epg.example.com/epg.xml", enabled: true },
    ]));
  if (opts.history) await AsyncStorage.setItem("luna-watch-history", JSON.stringify(opts.history));
  if (opts.watchlist) await AsyncStorage.setItem("luna-watchlist", JSON.stringify(opts.watchlist));
  if (opts.searchHist) await AsyncStorage.setItem("luna-search-history", JSON.stringify(opts.searchHist));
}
const renderApp = async () => {
  const ui = await render(<App />);
  await waitFor(() => ui.getByTestId("bottom-tab-home"), { timeout: 8000 });
  return ui;
};

// ---- 日志断言：同条含页面+动作+目标，缺失一次列全 ----
type LogExpect = { label: string; all: RegExp[] };
const entryTexts = (): string[] => getFeedbackLogs().map((e) => JSON.stringify(e));
function expectLogs(expects: LogExpect[]) {
  const entries = entryTexts();
  const missing = expects.filter((x) => !entries.some((t) => x.all.every((re) => re.test(t))));
  if (missing.length > 0)
    throw new Error(
      `缺操作日志 ${missing.length}/${expects.length} 条：${missing.map((m) => m.label).join("、")}\n` +
      `现有日志(${entries.length})：\n${entries.join("\n") || "（空）"}`,
    );
}
const scrollLogCount = (page: RegExp): number =>
  entryTexts().filter((t) => page.test(t) && /滚动|scroll/i.test(t)).length;
const clearLogs = async () => {
  await act(async () => { await clearFeedbackLogs(); });
};

// ---- 渲染树查找（滚动容器/FlatList 无 testID 时按 props 定位）----
const walkNodes = (ui: any, pred: (n: any) => boolean): any[] => {
  const out: any[] = [];
  const walk = (n: any) => {
    if (!n || typeof n !== "object") return;
    if (pred(n)) out.push(n);
    (n.children || []).forEach(walk);
  };
  walk(ui.container);
  return out;
};
// 纵向主滚动容器：优先已接 onScroll 的，其次按 contentContainerStyle 形状
const verticalScrollNode = (ui: any): any => {
  const cands = walkNodes(ui, (n) => {
    const p = n.props || {};
    if (p.horizontal) return false;
    if (typeof p.onScroll === "function") return true;
    const cs = p.contentContainerStyle;
    return cs && typeof cs === "object" && cs.paddingBottom === 24;
  });
  expect(cands.length).toBeGreaterThan(0);
  return cands[0];
};
const fireScrollBurst = async (node: any) => {
  await act(async () => {
    for (let i = 0; i < 20; i++) {
      fireEvent(node, "scroll", {
        nativeEvent: {
          contentOffset: { x: 0, y: i * 10 },
          contentSize: { width: 400, height: 2400 },
          layoutMeasurement: { width: 400, height: 800 },
        },
      });
    }
  });
};
const press = async (ui: any, label: string | RegExp) => {
  await fireEvent.press(ui.getByLabelText(label));
};
const pressFirst = async (ui: any, label: string | RegExp) => {
  await fireEvent.press(ui.getAllByLabelText(label)[0]);
};
const closeOverlay = async (ui: any) => {
  // 详情/抽屉「关闭」优先（搜索页「返回」在详情层下仍在树中，不可误点）；
  // 无「关闭」时才点播放器「返回」
  const closes = ui.queryAllByLabelText("关闭");
  if (closes.length > 0) { await fireEvent.press(closes[closes.length - 1]); return; }
  const backs = ui.queryAllByLabelText("返回");
  if (backs.length > 0) await fireEvent.press(backs[backs.length - 1]);
};

beforeEach(async () => {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  failFlags.latest = false; failFlags.douban = false; failFlags.category = false;
  (globalThis as any).__pickText = "{}";
  mockFetch.mockClear();
  (globalThis as any).fetch = mockFetch;
  __setSearchDebounceMsForTest(350);
  jest.spyOn(Share, "share").mockImplementation(() => delayed({ action: "sharedAction" }) as any);
  jest.spyOn(Linking, "openURL").mockImplementation(() => delayed(true) as any);
  setFeedbackEnabled(true);
  await clearFeedbackLogs();
});
afterEach(async () => {
  __setSearchDebounceMsForTest(500);
  setFeedbackEnabled(true);
  await act(async () => { cleanup(); });
  jest.restoreAllMocks();
});

describe("首页操作日志", () => {
  it("分区加载（最新/豆瓣/直播）+ 纵向滚动节流 + 通知打开", async () => {
    await seedApp({ live: true, history: [histItem("h1", "历史剧"), histItem("h2", "另一部剧")] });
    const ui = await renderApp();
    await waitFor(() => ui.getByText("科幻片A"), { timeout: 8000 });
    await waitFor(() => ui.getByText("豆瓣热片一"), { timeout: 8000 });
    await waitFor(() => ui.getByText("央视一台"), { timeout: 8000 });
    expectLogs([
      { label: "首页最新上映加载", all: [/首页/, /最新上映/, /加载|完成|成功|条/] },
      { label: "首页豆瓣加载", all: [/首页/, /豆瓣/, /加载|完成|成功|条/] },
      { label: "首页直播加载", all: [/首页/, /直播/, /加载|完成|成功|频道|条/] },
    ]);
    const before = scrollLogCount(/首页/);
    await fireScrollBurst(verticalScrollNode(ui));
    const added = scrollLogCount(/首页/) - before;
    expect(added).toBeGreaterThanOrEqual(1);
    expect(added).toBeLessThanOrEqual(3); // 20 次连续滚动事件节流，不得逐条刷屏
    await press(ui, "提醒");
    await waitFor(() => ui.getByText(/通知|提醒/), { timeout: 5000 });
    expectLogs([{ label: "首页通知打开", all: [/首页|操作/, /通知|提醒/, /打开|点击|查看/] }]);
    await closeOverlay(ui);
  });

  it("继续观看：横滑分页 + 点卡开详情 + 继续播", async () => {
    await seedApp({ history: [histItem("h1", "历史剧"), histItem("h2", "另一部剧")] });
    const ui = await renderApp();
    await waitFor(() => ui.getByTestId("continue-pager"), { timeout: 8000 });
    await waitFor(() => ui.getByText("科幻片A"), { timeout: 8000 });
    await clearLogs();
    await act(async () => {
      fireEvent(ui.getByTestId("continue-pager"), "momentumScrollEnd", {
        nativeEvent: { contentOffset: { x: 400, y: 0 } },
      });
    });
    await pressFirst(ui, "历史剧");
    await waitFor(() => ui.queryAllByLabelText("关闭").length > 0, { timeout: 5000 });
    await closeOverlay(ui);
    await waitFor(() => ui.getAllByLabelText("继续播").length > 0, { timeout: 5000 });
    await pressFirst(ui, "继续播");
    await waitFor(() => ui.queryAllByLabelText("返回").length > 0, { timeout: 5000 });
    await closeOverlay(ui);
    expectLogs([
      { label: "首页继续观看横滑分页", all: [/首页/, /继续观看|继续/, /滚动|分页|滑动|翻页/] },
      { label: "首页继续观看点卡", all: [/首页/, /继续观看|点卡|打开详情/, /历史剧/] },
      { label: "首页继续播", all: [/首页/, /继续播|续播/, /历史剧/] },
    ]);
  });

  it("最新/豆瓣：点卡、追剧增删、无豆瓣标签行（B3-30）", async () => {
    await seedApp({});
    const ui = await renderApp();
    await waitFor(() => ui.getByText("科幻片A"), { timeout: 8000 });
    await waitFor(() => ui.getByText("豆瓣热片一"), { timeout: 8000 });
    await clearLogs();
    // 心形全删（第二批）：点卡进详情，详情追剧钮加→再点取消
    await pressFirst(ui, "科幻片A");
    await waitFor(() => ui.queryAllByLabelText("关闭").length > 0, { timeout: 5000 });
    await fireEvent.press(ui.getAllByText("追剧").at(-1)!);
    await waitFor(() => ui.getByText("已追剧"), { timeout: 5000 });
    await fireEvent.press(ui.getByText("已追剧"));
    await waitFor(() => expect(ui.queryByText("已追剧")).toBeNull(), { timeout: 5000 });
    await closeOverlay(ui);
    // B3-30 首页豆瓣标签行已删：无标签 chip 可点
    expect(ui.queryByText("热门")).toBeNull();
    expect(ui.queryByLabelText("热门")).toBeNull();
    await waitFor(() => ui.getByText("豆瓣热片一"), { timeout: 8000 });
    // 最新点卡开详情
    await pressFirst(ui, "科幻片A");
    await waitFor(() => ui.queryAllByLabelText("关闭").length > 0, { timeout: 5000 });
    await closeOverlay(ui);
    // 豆瓣点卡（匹配源站后开详情）
    await pressFirst(ui, "豆瓣热片一");
    await waitFor(() => ui.queryAllByLabelText("关闭").length > 0, { timeout: 8000 });
    await closeOverlay(ui);
    expectLogs([
      { label: "首页加入追剧", all: [/首页|操作/, /加入追剧|添加追剧|追剧.*添加|收藏/] },
      { label: "首页取消追剧", all: [/首页|操作/, /取消追剧|移除追剧|追剧.*移除|取消收藏/] },
      { label: "首页最新点卡", all: [/首页/, /点卡|打开详情|最新/, /科幻片A/] },
      { label: "首页豆瓣点卡", all: [/首页/, /豆瓣|点卡|打开详情/, /豆瓣热片一/] },
    ]);
    // 标签行已删，不得再有标签切换日志
    expect(entryTexts().some((t) => /豆瓣/.test(t) && /标签切换/.test(t))).toBe(false);
  });

  it("直播：分组切换 + 频道点按 + 全部频道", async () => {
    await seedApp({ live: true });
    const ui = await renderApp();
    await waitFor(() => ui.getByText("央视一台"), { timeout: 8000 });
    await clearLogs();
    await fireEvent.press(ui.getAllByText("卫视")[0]); // 分组 chip 无 accessibilityLabel，按文案点（首个为 chip，卡片副行亦显分组）
    await waitFor(() => ui.getByText("卫视一台"), { timeout: 5000 });
    await press(ui, "卫视一台");
    await waitFor(() => ui.queryAllByLabelText("返回").length > 0, { timeout: 5000 });
    await closeOverlay(ui);
    await waitFor(() => ui.getByLabelText("全部频道"), { timeout: 5000 });
    await press(ui, "全部频道");
    expectLogs([
      { label: "首页直播分组切换", all: [/首页/, /直播/, /分组|切换/, /卫视/] },
      { label: "首页直播频道点按", all: [/首页/, /直播|频道/, /卫视一台/] },
      { label: "首页全部频道", all: [/首页/, /全部频道|直播/, /点击|打开|查看|切换/] },
    ]);
  });

  it("搜索：入口打开/提交/结果点卡/清除/关闭", async () => {
    await seedApp({});
    const ui = await renderApp();
    await waitFor(() => ui.getByText("科幻片A"), { timeout: 8000 });
    await clearLogs();
    await press(ui, "搜索");
    const input = await waitFor(() => ui.getByLabelText(/搜索片名/), { timeout: 5000 });
    await fireEvent.changeText(input, "长征");
    await act(async () => { fireEvent(input, "submitEditing"); });
    // 搜索行复合标签，以 search-row 锚定结果点卡
    await waitFor(() => ui.getByTestId(/^search-row-/), { timeout: 8000 });
    await fireEvent.press(ui.getAllByTestId(/^search-row-/)[0]);
    await waitFor(() => ui.queryAllByLabelText("关闭").length > 0, { timeout: 5000 });
    await closeOverlay(ui);
    const clearBtn = ui.queryByLabelText("清除搜索");
    if (clearBtn) await fireEvent.press(clearBtn);
    await press(ui, "返回");
    await waitFor(() => ui.getByLabelText("搜索"), { timeout: 5000 });
    expectLogs([
      { label: "搜索入口打开", all: [/搜索/, /打开|入口|点击|进入/] },
      { label: "搜索提交关键词", all: [/搜索/, /提交|查询|关键词/, /长征/] },
      { label: "搜索结果点卡", all: [/搜索/, /点卡|打开详情|结果/, /长征/] },
      { label: "搜索清除", all: [/搜索/, /清除|清空/] },
      { label: "搜索关闭返回", all: [/搜索/, /关闭|返回|退出/] },
    ]);
  });

  it("搜索历史：填充/单条删除/清除历史/热搜点按", async () => {
    await seedApp({ searchHist: [
      { keyword: "历史词甲", searchedAt: 1700000000 },
      { keyword: "历史词乙", searchedAt: 1700000100 },
    ] });
    const ui = await renderApp();
    await waitFor(() => ui.getByText("豆瓣热片一"), { timeout: 8000 });
    await clearLogs();
    await press(ui, "搜索");
    await waitFor(() => ui.getByLabelText("将历史词甲填入搜索框"), { timeout: 5000 });
    await press(ui, "将历史词甲填入搜索框");
    await press(ui, "清除搜索");
    await waitFor(() => ui.getByLabelText("删除历史词乙"), { timeout: 5000 });
    await press(ui, "删除历史词乙");
    await waitFor(() => ui.getByLabelText("清除历史"), { timeout: 5000 });
    await press(ui, "清除历史");
    // 热搜/推荐 chip（豆瓣标题）
    await waitFor(() => ui.getAllByLabelText("豆瓣热片二").length > 0, { timeout: 5000 });
    await pressFirst(ui, "豆瓣热片二");
    await waitFor(() => ui.getByTestId(/^search-row-/), { timeout: 8000 });
    expectLogs([
      { label: "搜索历史填充", all: [/搜索/, /填充|填入/, /历史词甲/] },
      { label: "搜索历史单条删除", all: [/搜索/, /删除/, /历史词乙/] },
      { label: "搜索历史清除", all: [/搜索/, /清除历史|清空历史/] },
      { label: "搜索热搜点按", all: [/搜索/, /热搜|推荐|热门/, /豆瓣热片二/] },
    ]);
  });

  it("加载失败重试（最新/豆瓣）+ 无源空态去配置", async () => {
    failFlags.latest = true; failFlags.douban = true;
    await seedApp({});
    const ui = await renderApp();
    await waitFor(() => expect(ui.getAllByText("加载失败，点击重试").length).toBeGreaterThanOrEqual(2), { timeout: 8000 });
    failFlags.latest = false; failFlags.douban = false;
    await clearLogs();
    for (const btn of ui.getAllByText("加载失败，点击重试")) {
      await fireEvent.press(btn);
    }
    await waitFor(() => ui.getByText("科幻片A"), { timeout: 8000 });
    expectLogs([
      { label: "首页最新重试", all: [/首页/, /最新|加载/, /重试/] },
      { label: "首页豆瓣重试", all: [/首页/, /豆瓣/, /重试/] },
    ]);
    await act(async () => { cleanup(); });
    // 无源空态
    await AsyncStorage.clear();
    await AsyncStorage.setItem("luna-language", "zh-CN");
    await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
    await clearLogs();
    const ui2 = await renderApp();
    await waitFor(() => ui2.getByText("去配置视频源"), { timeout: 8000 });
    await fireEvent.press(ui2.getByText("去配置视频源"));
    await waitFor(() => expect(ui2.getAllByText("数据与配置").length).toBeGreaterThan(0), { timeout: 5000 });
    expectLogs([
      { label: "首页无源去配置", all: [/首页|空态|无源/, /去配置|配置视频源|数据与配置/] },
    ]);
  });
});

describe("分类页操作日志", () => {
  const enterCategory = async (ui: any) => {
    await fireEvent.press(ui.getByTestId("bottom-tab-category"));
    await waitFor(() => ui.getByText("科幻片A"), { timeout: 8000 });
  };

  it("进入加载 + 分类 chip 切换 + 点卡 + 追剧增删", async () => {
    await seedApp({});
    const ui = await renderApp();
    await waitFor(() => ui.getByText("科幻片A"), { timeout: 8000 });
    await clearLogs();
    await enterCategory(ui);
    await press(ui, "电影");
    await waitFor(() => ui.getByText("电影甲"), { timeout: 8000 });
    // 心形全删：点卡进详情追剧增删，再关详情
    await pressFirst(ui, "电影甲");
    await waitFor(() => ui.queryAllByLabelText("关闭").length > 0, { timeout: 5000 });
    await fireEvent.press(ui.getAllByText("追剧").at(-1)!);
    await waitFor(() => ui.getByText("已追剧"), { timeout: 5000 });
    await fireEvent.press(ui.getByText("已追剧"));
    await waitFor(() => expect(ui.queryByText("已追剧")).toBeNull(), { timeout: 5000 });
    await closeOverlay(ui);
    await pressFirst(ui, "电影甲");
    await waitFor(() => ui.queryAllByLabelText("关闭").length > 0, { timeout: 5000 });
    await closeOverlay(ui);
    expectLogs([
      { label: "分类进入加载", all: [/分类/, /加载|进入|完成|条/] },
      { label: "分类chip切换", all: [/分类/, /切换|chip|选择/, /电影/] },
      { label: "分类加入追剧", all: [/分类|操作/, /加入追剧|添加追剧|收藏/] },
      { label: "分类取消追剧", all: [/分类|操作/, /取消追剧|移除追剧|取消收藏/] },
      { label: "分类点卡", all: [/分类/, /点卡|打开详情/, /电影甲/] },
    ]);
  });

  it("筛选展开/题材·年份·地区 chip/清除筛选", async () => {
    await seedApp({});
    const ui = await renderApp();
    await waitFor(() => ui.getByText("科幻片A"), { timeout: 8000 });
    await enterCategory(ui);
    await clearLogs();
    await press(ui, "筛选");
    await waitFor(() => ui.getByLabelText("科幻"), { timeout: 5000 });
    await press(ui, "科幻");
    await waitFor(() => expect(ui.queryByText("剧情片C")).toBeNull(), { timeout: 5000 });
    await press(ui, "2023");
    await waitFor(() => ui.getByText("科幻片B"), { timeout: 5000 });
    await press(ui, "美国");
    await waitFor(() => ui.getByText("科幻片B"), { timeout: 5000 });
    // 清除筛选：筛选组合无结果时出现，或逐个点「全部」复位
    const clearBtn = ui.queryByText("清除筛选");
    if (clearBtn) await fireEvent.press(clearBtn);
    else {
      for (const all of ui.getAllByLabelText("全部")) await fireEvent.press(all);
    }
    await waitFor(() => ui.getByText("科幻片A"), { timeout: 5000 });
    expectLogs([
      { label: "分类筛选展开", all: [/分类/, /筛选/, /展开|打开|点击/] },
      { label: "分类题材筛选", all: [/分类/, /筛选|题材/, /科幻/] },
      { label: "分类年份筛选", all: [/分类/, /筛选|年份/, /2023/] },
      { label: "分类地区筛选", all: [/分类/, /筛选|地区/, /美国/] },
      { label: "分类清除筛选", all: [/分类/, /清除筛选|重置筛选|筛选.*全部|全部.*筛选/] },
    ]);
  });

  it("滚动节流 + 触底分页（onEndReached）+ 加载更多按钮分页", async () => {
    await seedApp({});
    const ui = await renderApp();
    await waitFor(() => ui.getByText("科幻片A"), { timeout: 8000 });
    await enterCategory(ui);
    await clearLogs();
    const lists = walkNodes(ui, (n) => typeof n.props?.onEndReached === "function");
    expect(lists.length).toBeGreaterThan(0);
    const list = lists[0];
    const before = scrollLogCount(/分类/);
    await fireScrollBurst(list);
    const added = scrollLogCount(/分类/) - before;
    expect(added).toBeGreaterThanOrEqual(1);
    expect(added).toBeLessThanOrEqual(3);
    await act(async () => { list.props.onEndReached(); });
    await waitFor(() => ui.getByText("分页片G"), { timeout: 8000 });
    expectLogs([
      { label: "分类触底分页", all: [/分类/, /分页|加载更多|触底|下一页/, /2|第/] },
    ]);
  });

  it("加载更多按钮触发分页（独立渲染，避免与触底互相掩盖）", async () => {
    await seedApp({});
    const ui = await renderApp();
    await waitFor(() => ui.getByText("科幻片A"), { timeout: 8000 });
    await enterCategory(ui);
    await clearLogs();
    await fireEvent.press(ui.getByText("加载更多"));
    await waitFor(() => ui.getByText("分页片G"), { timeout: 8000 });
    expectLogs([
      { label: "分类加载更多按钮分页", all: [/分类/, /加载更多|分页/, /2|第|按钮|点击/] },
    ]);
  });

  it("分类加载失败重试", async () => {
    await seedApp({});
    const ui = await renderApp();
    await waitFor(() => ui.getByText("科幻片A"), { timeout: 8000 });
    failFlags.category = true;
    await fireEvent.press(ui.getByTestId("bottom-tab-category"));
    // 分类失败态重试条（或分类表失败重试条）
    await waitFor(
      () => expect(ui.queryAllByText("加载失败，点击重试").length).toBeGreaterThan(0),
      { timeout: 8000 },
    );
    failFlags.category = false;
    await clearLogs();
    await fireEvent.press(ui.getAllByText("加载失败，点击重试")[0]);
    await waitFor(() => ui.getByText("科幻片A"), { timeout: 8000 });
    expectLogs([
      { label: "分类失败重试", all: [/分类/, /重试/] },
    ]);
  });
});

describe("追剧页操作日志", () => {
  const enterHub = async (ui: any) => {
    await fireEvent.press(ui.getByTestId("bottom-tab-watchlist"));
    await waitFor(() => ui.getByText("历史剧"), { timeout: 8000 });
  };

  it("三 tab 切换 + 追剧卡续播/详情/取消追剧 + 撤销", async () => {
    await seedApp({
      // 已看第1集、源站共2集：查集后未追平，续播钮恒「继续播第 1 集」
      // （已看2集会被新查集判已追平禁用，续播日志无从触发）
      history: [histItem("h1", "历史剧", { currentEpisode: 1 }), histItem("h2", "另一部剧")],
      watchlist: ["h1"],
    });
    const ui = await renderApp();
    await waitFor(() => ui.getByText("科幻片A"), { timeout: 8000 });
    await clearLogs();
    await enterHub(ui);
    await press(ui, "继续看");
    await waitFor(() => ui.getByText("历史剧"), { timeout: 5000 });
    await press(ui, "历史");
    await waitFor(() => ui.getByText("观看历史"), { timeout: 5000 });
    await fireEvent.press(ui.getByTestId("hub-tab-watchlist"));
    await waitFor(() => ui.getByLabelText("继续播第 1 集"), { timeout: 5000 });
    await press(ui, "继续播第 1 集");
    await waitFor(() => ui.queryAllByLabelText("返回").length > 0, { timeout: 5000 });
    await closeOverlay(ui);
    // 第二批追剧行整行点按开详情（无独立「详情」钮）
    await waitFor(() => ui.getByTestId("watchlist-row-h1"), { timeout: 5000 });
    await fireEvent.press(ui.getByTestId("watchlist-row-h1"));
    await waitFor(() => ui.queryAllByLabelText("关闭").length > 0, { timeout: 5000 });
    await closeOverlay(ui);
    await waitFor(() => ui.getByLabelText("取消追剧"), { timeout: 5000 });
    await press(ui, "取消追剧");
    await waitFor(() => ui.getByLabelText("撤销"), { timeout: 5000 });
    await press(ui, "撤销");
    await waitFor(() => ui.getByText("历史剧"), { timeout: 5000 });
    expectLogs([
      { label: "追剧tab切换继续看", all: [/追剧/, /tab|切换/, /继续看|continue/] },
      { label: "追剧tab切换历史", all: [/追剧/, /tab|切换/, /历史|history/] },
      { label: "追剧tab切换追剧", all: [/追剧/, /tab|切换/, /追剧|watchlist/] },
      { label: "追剧卡续播", all: [/追剧/, /续播|继续播/, /历史剧/] },
      { label: "追剧卡详情", all: [/追剧/, /详情/, /历史剧/] },
      { label: "追剧取消", all: [/追剧/, /取消追剧|移除/, /历史剧/] },
      { label: "追剧撤销", all: [/追剧|操作/, /撤销|undo/i] },
    ]);
  });

  it("继续看行点按/续播钮/删除记录；历史行详情/续播/删除/清空", async () => {
    await seedApp({
      history: [
        histItem("h1", "历史剧"),
        histItem("h2", "看完剧", { progress: 100 }),
      ],
      watchlist: ["h1"],
    });
    const ui = await renderApp();
    await waitFor(() => ui.getByText("科幻片A"), { timeout: 8000 });
    await enterHub(ui);
    await clearLogs();
    await press(ui, "继续看");
    await waitFor(() => ui.getByLabelText("续播"), { timeout: 5000 });
    await press(ui, "续播");
    await waitFor(() => ui.queryAllByLabelText("返回").length > 0, { timeout: 5000 });
    await closeOverlay(ui);
    await waitFor(() => ui.getAllByLabelText("删除记录").length > 0, { timeout: 5000 });
    await pressFirst(ui, "删除记录");
    await waitFor(() => expect(ui.queryByText("历史剧")).toBeNull(), { timeout: 5000 });
    // 历史 tab：看完剧重播 + 行点按详情 + 清空历史（二次确认）
    await press(ui, "历史");
    await waitFor(() => ui.getByText("看完剧"), { timeout: 5000 });
    await press(ui, "重播");
    await waitFor(() => ui.queryAllByLabelText("返回").length > 0, { timeout: 5000 });
    await closeOverlay(ui);
    await waitFor(() => ui.getByLabelText("清空观看历史"), { timeout: 5000 });
    await press(ui, "清空观看历史");
    await waitFor(() => ui.getByText(/确认清空|清空观看历史/), { timeout: 5000 });
    await press(ui, "清空观看历史");
    await waitFor(() => expect(ui.queryByText("看完剧")).toBeNull(), { timeout: 5000 });
    expectLogs([
      { label: "继续看续播", all: [/追剧|继续看/, /续播|继续播/, /历史剧/] },
      { label: "继续看删除记录", all: [/追剧|继续看/, /删除/, /历史剧/] },
      { label: "历史重播", all: [/追剧|历史/, /重播|续播/, /看完剧/] },
      { label: "历史清空", all: [/追剧|历史/, /清空.*历史|历史.*清空/] },
    ]);
  });

  it("历史行点按开详情 + 追剧滚动节流 + 空态回首页", async () => {
    await seedApp({ history: [histItem("h1", "历史剧")], watchlist: ["h1"] });
    const ui = await renderApp();
    await waitFor(() => ui.getByText("科幻片A"), { timeout: 8000 });
    await enterHub(ui);
    await clearLogs();
    const before = scrollLogCount(/追剧/);
    await fireScrollBurst(verticalScrollNode(ui));
    const added = scrollLogCount(/追剧/) - before;
    expect(added).toBeGreaterThanOrEqual(1);
    expect(added).toBeLessThanOrEqual(3);
    await press(ui, "历史");
    await waitFor(() => ui.getByText("历史剧"), { timeout: 5000 });
    await pressFirst(ui, "历史剧");
    await waitFor(() => ui.queryAllByLabelText("关闭").length > 0, { timeout: 5000 });
    await closeOverlay(ui);
    expectLogs([
      { label: "历史行点按详情", all: [/追剧|历史/, /详情|点按|打开/, /历史剧/] },
    ]);
    await act(async () => { cleanup(); });
    // 空态回首页（无追剧/无历史）
    await AsyncStorage.clear();
    await AsyncStorage.setItem("luna-language", "zh-CN");
    await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
    await seedApp({});
    await clearLogs();
    const ui2 = await renderApp();
    await waitFor(() => ui2.getByText("科幻片A"), { timeout: 8000 });
    await fireEvent.press(ui2.getByTestId("bottom-tab-watchlist"));
    await waitFor(() => ui2.getByText("去首页看看"), { timeout: 8000 });
    await fireEvent.press(ui2.getByText("去首页看看"));
    await waitFor(
      () => expect(ui2.getByTestId("bottom-tab-home").props.accessibilityState?.selected).toBe(true),
      { timeout: 5000 },
    );
    expectLogs([
      { label: "追剧空态回首页", all: [/追剧/, /空态|去首页|回首页/] },
    ]);
  });
});

describe("我的页操作日志", () => {
  it("进 11 个子页与返回 + 通知铃铛", async () => {
    await seedApp({ live: true });
    const ui = await renderApp();
    await waitFor(() => ui.getByText("科幻片A"), { timeout: 8000 });
    await fireEvent.press(ui.getByTestId("bottom-tab-profile"));
    await waitFor(() => ui.getByLabelText("播放与外观"), { timeout: 8000 });
    await clearLogs();
    await press(ui, "提醒");
    await closeOverlay(ui);
    const pages = [
      "播放与外观", "推荐与过滤", "语言", "直播源管理", "视频源管理",
      "TVBox 配置订阅", "访问保护", "网络与代理", "数据与配置",
      "帮助与反馈", "关于与隐私",
    ];
    for (const page of pages) {
      await waitFor(() => ui.getByLabelText(page), { timeout: 5000 });
      await press(ui, page);
      await waitFor(() => ui.getByLabelText("返回"), { timeout: 5000 });
      await press(ui, "返回");
      await waitFor(() => ui.getByLabelText("播放与外观"), { timeout: 5000 });
    }
    expectLogs([
      { label: "我的通知打开", all: [/我的|操作/, /通知|提醒/, /打开|点击|查看/] },
      ...pages.map((p) => ({
        label: `我的进子页:${p}`,
        all: [/我的|子页|设置/, /打开|进入|点击/, new RegExp(p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))],
      })),
      { label: "我的子页返回", all: [/我的|子页|设置/, /返回/] },
    ]);
  });

  it("播放与外观：三开关/主题单选/字幕保存与最近项", async () => {
    const ui = await render(
      <Harness initial={{ recentSubtitleUrls: ["https://x.com/old.vtt"] }}>
        {(ctx) => <PlaybackPage ctx={ctx} />}
      </Harness>,
    );
    await waitFor(() => ui.getByText("自动连播下一集"), { timeout: 5000 });
    await clearLogs();
    await pressFirst(ui, "自动连播下一集");
    await pressFirst(ui, "单集循环");
    await pressFirst(ui, "字幕");
    await press(ui, "浅色");
    await press(ui, "深色");
    await fireEvent.changeText(ui.getByLabelText("默认字幕 URL"), "https://x.com/new.vtt");
    await press(ui, "保存");
    // Toast 2.4s 过期：同步断言（原 5s 轮询预算大于 Toast 寿命无意义）
    ui.getByText("字幕地址已保存");
    await press(ui, "https://x.com/old.vtt");
    expectLogs([
      { label: "连播开关", all: [/播放与外观|设置|开关/, /自动连播/, /开|关|切换|true|false/] },
      { label: "单集循环开关", all: [/播放与外观|设置|开关/, /单集循环/, /开|关|切换|true|false/] },
      { label: "字幕开关", all: [/播放与外观|设置|开关/, /字幕/, /开|关|切换|true|false/] },
      { label: "主题浅色", all: [/播放与外观|设置|主题/, /浅色|light/] },
      { label: "主题深色", all: [/播放与外观|设置|主题/, /深色|dark/] },
      { label: "字幕URL保存", all: [/播放与外观|设置/, /字幕/, /保存/, /new\.vtt/] },
      { label: "字幕最近项", all: [/播放与外观|设置/, /字幕/, /最近|old\.vtt/] },
    ]);
  });

  it("推荐与过滤：四开关/接口保存/展示类型/标签增删/QoS重置", async () => {
    const ui = await render(<Harness>{(ctx) => <RecommendPage ctx={ctx} />}</Harness>);
    await waitFor(() => ui.getByText("启用豆瓣热门推荐"), { timeout: 5000 });
    await clearLogs();
    await pressFirst(ui, "启用豆瓣热门推荐");
    await pressFirst(ui, "过滤成人内容");
    await pressFirst(ui, "隐藏成人源");
    await pressFirst(ui, "启用 QoS 统计");
    await fireEvent.changeText(ui.getByLabelText(/豆瓣接口|接口地址/), "https://douban.example.com");
    await press(ui, "保存");
    await press(ui, "电视剧");
    await press(ui, "电影");
    await fireEvent.changeText(ui.getByLabelText("新标签"), "悬疑佳作");
    await press(ui, "添加");
    await waitFor(() => ui.getByText("悬疑佳作"), { timeout: 5000 });
    await press(ui, "删除标签 悬疑佳作");
    await press(ui, "重置统计");
    expectLogs([
      { label: "豆瓣推荐开关", all: [/推荐与过滤|设置|开关/, /豆瓣/, /开|关|切换|true|false/] },
      { label: "成人过滤开关", all: [/推荐与过滤|设置|开关/, /过滤成人|成人过滤/, /开|关|切换|true|false/] },
      { label: "隐藏成人源开关", all: [/推荐与过滤|设置|开关/, /隐藏成人源/, /开|关|切换|true|false/] },
      { label: "QoS开关", all: [/推荐与过滤|设置|开关/, /QoS/, /开|关|切换|true|false/] },
      { label: "豆瓣接口保存", all: [/推荐与过滤|设置/, /豆瓣接口|接口地址/, /保存/, /douban\.example\.com/] },
      { label: "豆瓣展示类型电视剧", all: [/推荐与过滤|设置/, /展示类型|豆瓣/, /电视剧|tv/] },
      { label: "豆瓣展示类型电影", all: [/推荐与过滤|设置/, /展示类型|豆瓣/, /电影|movie/] },
      { label: "豆瓣标签添加", all: [/推荐与过滤|设置/, /标签/, /添加/, /悬疑佳作/] },
      { label: "豆瓣标签删除", all: [/推荐与过滤|设置/, /标签/, /删除/, /悬疑佳作/] },
      { label: "QoS重置", all: [/推荐与过滤|设置/, /QoS|统计/, /重置/] },
    ]);
  });

  it("语言切换 + 访问保护设/改/关（密码不入日志）+ 网络代理保存/鉴权 + 关于三操作", async () => {
    // 语言（组件级：切繁体后标签变化，只断言日志）
    const langUi = await render(<Harness>{(ctx) => <LanguagePage ctx={ctx} />}</Harness>);
    await waitFor(() => langUi.getByText("切换界面语言"), { timeout: 5000 });
    await clearLogs();
    await press(langUi, "繁体中文");
    expectLogs([{ label: "语言切换繁体", all: [/语言|设置/, /切换|选择/, /繁体|zh-TW/] }]);
    await act(async () => { cleanup(); });

    // 访问保护全流程
    const lockUi = await render(<Harness>{(ctx) => <LockPage ctx={ctx} />}</Harness>);
    await waitFor(() => lockUi.getByLabelText("设置访问密码"), { timeout: 5000 });
    await clearLogs();
    await press(lockUi, "设置访问密码");
    await fireEvent.changeText(lockUi.getByLabelText("新密码"), "97531");
    await fireEvent.changeText(lockUi.getByLabelText("确认新密码"), "97531");
    await press(lockUi, "保存");
    await waitFor(() => lockUi.getByLabelText("修改密码"), { timeout: 5000 });
    await press(lockUi, "修改密码");
    await fireEvent.changeText(lockUi.getByLabelText("当前密码"), "97531");
    await fireEvent.changeText(lockUi.getByLabelText("新密码"), "86420");
    await fireEvent.changeText(lockUi.getByLabelText("确认新密码"), "86420");
    await press(lockUi, "保存");
    await waitFor(() => lockUi.getByLabelText("关闭访问保护"), { timeout: 5000 });
    await press(lockUi, "关闭访问保护");
    await fireEvent.changeText(lockUi.getByLabelText("当前密码"), "86420");
    await press(lockUi, "确认关闭");
    await waitFor(() => lockUi.getByLabelText("设置访问密码"), { timeout: 5000 });
    expectLogs([
      { label: "设置访问密码", all: [/访问保护|设置/, /设置.*密码|密码.*设置/] },
      { label: "修改访问密码", all: [/访问保护|设置/, /修改.*密码|密码.*修改|变更/] },
      { label: "关闭访问保护", all: [/访问保护|设置/, /关闭.*保护|保护.*关闭|关闭.*密码/] },
    ]);
    expect(entryTexts().join("\n")).not.toContain("97531");
    expect(entryTexts().join("\n")).not.toContain("86420");
    await act(async () => { cleanup(); });

    // 网络与代理（带 lockHash 使鉴权开关可点）
    const netUi = await render(
      <Harness initial={{ lockHash: "dummy-hash" }}>{(ctx) => <NetworkPage ctx={ctx} />}</Harness>,
    );
    await waitFor(() => netUi.getByLabelText("保存代理设置"), { timeout: 5000 });
    await clearLogs();
    await fireEvent.changeText(netUi.getByLabelText("通用代理"), "https://proxy.example.com");
    await fireEvent.changeText(netUi.getByLabelText("HLS 代理"), "https://hls.example.com");
    await press(netUi, "保存代理设置");
    await pressFirst(netUi, /代理鉴权|鉴权/);
    expectLogs([
      { label: "代理保存", all: [/网络与代理|网络|设置/, /代理/, /保存/, /proxy\.example\.com/] },
      { label: "代理鉴权开关", all: [/网络与代理|网络|设置|开关/, /鉴权/, /开|关|切换|true|false/] },
    ]);
    await act(async () => { cleanup(); });

    // 关于与隐私
    const aboutUi = await render(<Harness>{(ctx) => <AboutPage ctx={ctx} />}</Harness>);
    await waitFor(() => aboutUi.getByLabelText("检查更新"), { timeout: 5000 });
    await clearLogs();
    await press(aboutUi, /GitHub/);
    await press(aboutUi, "检查更新");
    await waitFor(() => aboutUi.getByLabelText("检查更新"), { timeout: 8000 });
    await press(aboutUi, /隐私|服务说明|使用声明/);
    await waitFor(() => aboutUi.queryAllByLabelText("关闭").length > 0, { timeout: 5000 });
    await closeOverlay(aboutUi);
    expectLogs([
      { label: "关于GitHub", all: [/关于|设置/, /GitHub/, /打开|点击|查看/] },
      { label: "关于检查更新", all: [/关于|设置/, /检查更新/, /点击|开始|完成|最新/] },
      { label: "关于隐私说明", all: [/关于|设置/, /隐私|服务说明|使用声明/, /打开|查看|点击/] },
    ]);
  });
});

describe("我的页源管理/导入导出/诊断日志", () => {
  const videoSeed = [
    { id: "s1", name: "甲源", api: "https://a.example.com/api", enabled: true, isDefault: true },
    { id: "s2", name: "乙源", api: "https://b.example.com/api", enabled: false },
  ];

  it("视频源：增/改/启停/设默认/删（含取消）/展开地址", async () => {
    const ui = await render(
      <Harness initial={{ videoSources: videoSeed as any }}>{(ctx) => <VideoSourcePage ctx={ctx} />}</Harness>,
    );
    await waitFor(() => ui.getByLabelText("添加视频源"), { timeout: 5000 });
    await clearLogs();
    // 新增
    await press(ui, "添加视频源");
    await fireEvent.changeText(ui.getByLabelText("源名称"), "丙源");
    await fireEvent.changeText(ui.getByLabelText("API 地址"), "https://c.example.com/api");
    await press(ui, "保存");
    await waitFor(() => ui.getByText("丙源"), { timeout: 5000 });
    // 编辑甲源改名
    await pressFirst(ui, "编辑视频源");
    await fireEvent.changeText(ui.getByLabelText("源名称"), "甲源改");
    await press(ui, "保存");
    await waitFor(() => ui.getByText("甲源改"), { timeout: 5000 });
    // 启停乙源（Switch valueChange）
    await act(async () => { fireEvent(ui.getByLabelText("启用 乙源"), "valueChange", true); });
    // 设默认（乙源行）
    await fireEvent.press(ui.getAllByLabelText("设为默认")[1]);
    // 展开地址
    await press(ui, "https://b.example.com/api");
    // 删除丙源：先取消再确认
    const delBtns = ui.getAllByLabelText("删除视频源");
    await fireEvent.press(delBtns[delBtns.length - 1]);
    await waitFor(() => ui.getByLabelText("取消"), { timeout: 5000 });
    await press(ui, "取消");
    const delBtns2 = ui.getAllByLabelText("删除视频源");
    await fireEvent.press(delBtns2[delBtns2.length - 1]);
    await waitFor(() => ui.getByLabelText("确认删除"), { timeout: 5000 });
    await press(ui, "确认删除");
    await waitFor(() => expect(ui.queryByText("丙源")).toBeNull(), { timeout: 5000 });
    expectLogs([
      { label: "视频源新增", all: [/视频源/, /新增|添加/, /丙源/] },
      { label: "视频源编辑", all: [/视频源/, /编辑|修改/, /甲源/] },
      { label: "视频源启停", all: [/视频源/, /启用|停用|启停/, /乙源/] },
      { label: "视频源设默认", all: [/视频源/, /默认/, /乙源/] },
      { label: "视频源展开地址", all: [/视频源/, /展开|地址/, /b\.example\.com/] },
      { label: "视频源删除取消", all: [/视频源/, /删除/, /取消/] },
      { label: "视频源删除确认", all: [/视频源/, /删除/, /丙源/] },
    ]);
  });

  it("视频源：导入粘贴/URL/选文件 + 导出 + 网络诊断开始完成/导出报告", async () => {
    const ui = await render(
      <Harness initial={{ videoSources: videoSeed as any }}>{(ctx) => <VideoSourcePage ctx={ctx} />}</Harness>,
    );
    await waitFor(() => ui.getByLabelText("导入"), { timeout: 5000 });
    await clearLogs();
    // 粘贴导入
    await press(ui, "导入");
    await fireEvent.changeText(
      ui.getByLabelText("粘贴 JSON 文本"),
      JSON.stringify([{ name: "粘贴源", api: "https://paste.example.com/api" }]),
    );
    await press(ui, "导入 JSON");
    await waitFor(() => ui.getByText("粘贴源"), { timeout: 5000 });
    // URL 导入
    await press(ui, "导入");
    await fireEvent.changeText(ui.getByLabelText("配置 URL"), "https://imp.example.com/config.json");
    await press(ui, "从 URL 导入");
    await waitFor(() => ui.getByText("URL导入源"), { timeout: 8000 });
    // 选文件导入
    (globalThis as any).__pickText = JSON.stringify([{ name: "文件源", api: "https://file.example.com/api" }]);
    await press(ui, "导入");
    await press(ui, "选择文件导入");
    await waitFor(() => ui.getByText("文件源"), { timeout: 8000 });
    // 导出
    await press(ui, "导出");
    // 网络诊断 + 导出诊断报告
    await press(ui, "网络诊断");
    await waitFor(
      () => expect(ui.getByLabelText("导出诊断报告").props.accessibilityState?.disabled ?? ui.getByLabelText("导出诊断报告").props.disabled).toBeFalsy(),
      { timeout: 15000 },
    );
    await press(ui, "导出诊断报告");
    expectLogs([
      { label: "视频源粘贴导入", all: [/视频源/, /导入/, /粘贴/] },
      { label: "视频源URL导入", all: [/视频源/, /导入/, /URL|链接|imp\.example\.com/] },
      { label: "视频源选文件导入", all: [/视频源/, /导入/, /文件/] },
      { label: "视频源导出", all: [/视频源/, /导出/] },
      { label: "网络诊断开始", all: [/网络诊断|诊断/, /开始|启动|点击/] },
      { label: "网络诊断完成", all: [/网络诊断|诊断/, /完成|结束|结果/] },
      { label: "导出诊断报告", all: [/诊断/, /导出.*报告|报告.*导出/] },
    ]);
  });

  it("直播源：增/启停/收藏/检测/EPG/播放/删/导入粘贴·URL·文件/导出/收藏与最近行", async () => {
    const ui = await render(
      <Harness
        initial={{
          liveSources: [
            { id: "l1", name: "直播源一", m3u: "https://live.example.com/a.m3u", epg: "https://epg.example.com/epg.xml", enabled: true },
          ] as any,
          liveFavorites: [{ name: "收藏频道", m3u: "https://live.example.com/f.m3u", logo: "", group: "央视" }],
          liveRecent: [{ name: "最近频道", m3u: "https://live.example.com/r.m3u", logo: "", group: "卫视" }],
        }}
      >
        {(ctx) => <LiveSourcePage ctx={ctx} />}
      </Harness>,
    );
    await waitFor(() => ui.getByLabelText("添加直播源"), { timeout: 5000 });
    await clearLogs();
    await press(ui, "收藏频道");
    await press(ui, "最近频道");
    await pressFirst(ui, "播放");
    await pressFirst(ui, "检测");
    await waitFor(() => ui.getByText(/个频道|检测/), { timeout: 8000 });
    await pressFirst(ui, "收藏");
    await pressFirst(ui, "节目单");
    await waitFor(() => ui.queryAllByLabelText("关闭").length > 0, { timeout: 8000 });
    await closeOverlay(ui);
    await act(async () => { fireEvent(ui.getByLabelText("启用 直播源一"), "valueChange", false); });
    await act(async () => { fireEvent(ui.getByLabelText("启用 直播源一"), "valueChange", true); });
    // 新增
    await press(ui, "添加直播源");
    await fireEvent.changeText(ui.getByLabelText("源名称"), "直播源二");
    await fireEvent.changeText(ui.getByLabelText("M3U 订阅地址"), "https://live2.example.com/b.m3u");
    await press(ui, "保存");
    await waitFor(() => ui.getByText("直播源二"), { timeout: 5000 });
    // 粘贴导入（M3U 文本）
    await press(ui, "导入");
    await fireEvent.changeText(ui.getByLabelText(/粘贴.*M3U|粘贴.*JSON/), M3U);
    // 顶部「导入」与弹窗提交同 label，提交取最后一个
    await fireEvent.press(ui.getAllByLabelText("导入").at(-1)!);
    // 精确 label 等待：正则 /粘贴.*M3U/ 会误匹配导入后源名「粘贴的 M3U」的启用开关
    await waitFor(() => expect(ui.queryByLabelText("粘贴 M3U 或 JSON 文本")).toBeNull(), { timeout: 5000 });
    // URL 添加订阅
    await press(ui, "导入");
    await fireEvent.changeText(ui.getByLabelText("M3U 订阅链接"), "https://live3.example.com/c.m3u");
    await press(ui, "添加");
    await waitFor(() => ui.getByText("live3.example.com"), { timeout: 5000 });
    // 选文件导入
    (globalThis as any).__pickText = JSON.stringify({ lives: [{ name: "文件直播源", url: "https://live4.example.com/d.m3u" }] });
    await press(ui, "导入");
    await press(ui, "选择文件导入");
    await waitFor(() => ui.getByText("文件直播源"), { timeout: 8000 });
    // 导出
    await press(ui, "导出");
    // 删除直播源二
    const delBtns = ui.getAllByLabelText("删除直播源");
    await fireEvent.press(delBtns[1]);
    await waitFor(() => ui.getByLabelText("确认删除"), { timeout: 5000 });
    await press(ui, "确认删除");
    await waitFor(() => expect(ui.queryByText("直播源二")).toBeNull(), { timeout: 5000 });
    expectLogs([
      { label: "直播收藏行播放", all: [/直播/, /收藏/, /收藏频道/] },
      { label: "直播最近行播放", all: [/直播/, /最近/, /最近频道/] },
      { label: "直播源播放", all: [/直播/, /播放/, /直播源一/] },
      { label: "直播源检测", all: [/直播/, /检测/, /直播源一/] },
      { label: "直播源收藏", all: [/直播/, /收藏/, /直播源一/] },
      { label: "直播EPG", all: [/直播/, /节目单|EPG/, /直播源一/] },
      { label: "直播源启停", all: [/直播/, /启用|停用|启停/, /直播源一/] },
      { label: "直播源新增", all: [/直播/, /新增|添加/, /直播源二/] },
      { label: "直播粘贴导入", all: [/直播/, /导入/, /粘贴|M3U/] },
      { label: "直播URL导入", all: [/直播/, /导入|添加订阅|订阅/, /live3\.example\.com|URL/] },
      { label: "直播选文件导入", all: [/直播/, /导入/, /文件/] },
      { label: "直播源导出", all: [/直播/, /导出/] },
      { label: "直播源删除", all: [/直播/, /删除/, /直播源二/] },
    ]);
  });

  it("TVBox：粘贴/URL/选文件导入 + 同步 + 删除订阅 + 展开", async () => {
    const ui = await render(
      <Harness
        initial={{
          tvboxSubs: [{ id: "sub1", url: "https://imp.example.com/tvbox.json", name: "imp.example.com", addedAt: "2026-12-16T00:00:00.000Z" }],
        }}
      >
        {(ctx) => <TvboxPage ctx={ctx} />}
      </Harness>,
    );
    await waitFor(() => ui.getByLabelText("导入 TVBox 配置"), { timeout: 5000 });
    await clearLogs();
    await press(ui, "https://imp.example.com/tvbox.json");
    await press(ui, "同步订阅");
    await waitFor(() => ui.getByText(/已同步|已是最新/), { timeout: 8000 });
    // 粘贴导入
    await press(ui, "导入 TVBox 配置");
    await fireEvent.changeText(
      ui.getByLabelText("粘贴 JSON 文本"),
      JSON.stringify({ sites: [{ name: "TVBox粘贴源", api: "https://tvpaste.example.com/api" }], lives: [] }),
    );
    await press(ui, "导入 JSON");
    await waitFor(() => expect(ui.queryByLabelText("粘贴 JSON 文本")).toBeNull(), { timeout: 5000 });
    // URL 导入（新订阅）
    await press(ui, "导入 TVBox 配置");
    await fireEvent.changeText(ui.getByLabelText("配置 URL"), "https://imp.example.com/tvbox.json");
    await press(ui, "从 URL 导入");
    await waitFor(() => expect(ui.queryByLabelText("粘贴 JSON 文本")).toBeNull(), { timeout: 8000 });
    // 选文件导入
    (globalThis as any).__pickText = JSON.stringify({ sites: [{ name: "TVBox文件源", api: "https://tvfile.example.com/api" }], lives: [] });
    await press(ui, "导入 TVBox 配置");
    await press(ui, "选择 TVBox 配置文件");
    await waitFor(() => expect(ui.queryByLabelText("粘贴 JSON 文本")).toBeNull(), { timeout: 8000 });
    // 删除订阅
    await pressFirst(ui, "删除订阅");
    await waitFor(() => ui.getByLabelText("确认删除"), { timeout: 5000 });
    await press(ui, "确认删除");
    expectLogs([
      { label: "TVBox展开地址", all: [/TVBox/i, /展开|地址/, /imp\.example\.com/] },
      { label: "TVBox同步", all: [/TVBox/i, /同步/, /imp\.example\.com/] },
      { label: "TVBox粘贴导入", all: [/TVBox/i, /导入/, /粘贴/] },
      { label: "TVBox URL导入", all: [/TVBox/i, /导入/, /URL|链接|imp\.example\.com/] },
      { label: "TVBox选文件导入", all: [/TVBox/i, /导入/, /文件/] },
      { label: "TVBox删除订阅", all: [/TVBox/i, /删除.*订阅|订阅.*删除/] },
    ]);
  });

  it("数据与配置：导入粘贴/URL/文件、导出复制/保存文件、三类清除", async () => {
    const ui = await render(
      <Harness
        initial={{
          watchHistory: [histItem("h1", "历史剧")] as any,
          myWatchlist: ["h1"],
          searchHistory: [{ keyword: "历史词甲", searchedAt: 1700000000 }],
        }}
      >
        {(ctx) => <DataPage ctx={ctx} onFactoryReset={() => {}} />}
      </Harness>,
    );
    await waitFor(() => ui.getByLabelText("导入配置"), { timeout: 5000 });
    await clearLogs();
    // 粘贴导入
    await press(ui, "导入配置");
    await fireEvent.changeText(
      ui.getByLabelText("粘贴 JSON 文本"),
      JSON.stringify({ sources: [{ name: "数据粘贴源", api: "https://datapaste.example.com/api", enabled: true }] }),
    );
    await press(ui, "导入 JSON");
    await waitFor(() => expect(ui.queryByLabelText("粘贴 JSON 文本")).toBeNull(), { timeout: 5000 });
    // URL 导入
    await press(ui, "导入配置");
    await fireEvent.changeText(ui.getByLabelText("配置 URL"), "https://imp.example.com/config.json");
    await press(ui, "从 URL 导入");
    await waitFor(() => expect(ui.queryByLabelText("粘贴 JSON 文本")).toBeNull(), { timeout: 8000 });
    // 选文件导入
    (globalThis as any).__pickText = JSON.stringify({ sources: [{ name: "数据文件源", api: "https://datafile.example.com/api", enabled: true }] });
    await press(ui, "导入配置");
    await press(ui, "选择文件导入");
    await waitFor(() => expect(ui.queryByLabelText("粘贴 JSON 文本")).toBeNull(), { timeout: 8000 });
    // 导出：复制 + 保存文件
    await press(ui, "导出配置");
    await waitFor(() => ui.getByLabelText("复制 JSON"), { timeout: 5000 });
    await press(ui, "复制 JSON");
    await press(ui, "保存文件");
    await waitFor(() => ui.getByLabelText("导入配置"), { timeout: 5000 });
    // 三类清除（确认）
    for (const label of ["清除观看记录", "清除追剧", "清除搜索历史"]) {
      await press(ui, label);
      await waitFor(() => ui.getByLabelText(/确认清除/), { timeout: 5000 });
      await pressFirst(ui, /确认清除/);
    }
    expectLogs([
      { label: "数据粘贴导入", all: [/数据与配置|数据|配置/, /导入/, /粘贴/] },
      { label: "数据URL导入", all: [/数据与配置|数据|配置/, /导入/, /URL|链接|imp\.example\.com/] },
      { label: "数据选文件导入", all: [/数据与配置|数据|配置/, /导入/, /文件/] },
      { label: "数据导出复制", all: [/数据与配置|数据|配置/, /导出|复制/, /复制|JSON/] },
      { label: "数据导出保存文件", all: [/数据与配置|数据|配置/, /导出|保存/, /文件/] },
      { label: "清除观看记录", all: [/数据与配置|数据/, /清除.*观看记录|观看记录.*清除/] },
      { label: "清除追剧", all: [/数据与配置|数据/, /清除追剧/] },
      { label: "清除搜索历史", all: [/数据与配置|数据/, /清除.*搜索历史|搜索历史.*清除/] },
    ]);
  });

  it("反馈页：诊断开关关→开落日志、导出、清空取消、清空确认后为零", async () => {
    setFeedbackEnabled(false);
    const ui = await render(<Harness>{(ctx) => <FeedbackPage ctx={ctx} />}</Harness>);
    await waitFor(() => ui.getAllByLabelText(/诊断日志/).length > 0, { timeout: 5000 });
    await pressFirst(ui, /诊断日志/);
    await waitFor(() => expect(isFeedbackEnabled()).toBe(true), { timeout: 5000 });
    expectLogs([
      { label: "诊断开关开启", all: [/反馈|诊断/, /开关|开启|启用/, /诊断|日志/] },
    ]);
    logFeedback("反馈导出前标记-marker");
    await press(ui, "分享"); // 2026-12-31 双通道：本条走可选分享通道（默认保存到下载）
    await waitFor(
      () => expect(entryTexts().join("\n")).toMatch(/导出反馈报告分享面板已关闭/),
      { timeout: 8000 },
    );
    // 清空取消：日志保留且取消动作入日志
    await press(ui, "清空日志");
    await waitFor(() => ui.getByLabelText("取消"), { timeout: 5000 });
    await press(ui, "取消");
    expect(getFeedbackLogs().length).toBeGreaterThan(0);
    expectLogs([
      { label: "清空日志取消", all: [/反馈|日志/, /清空/, /取消/] },
    ]);
    // 清空确认：日志为零（自身清除例外）
    await press(ui, "清空日志");
    await waitFor(() => ui.getByLabelText(/确认清空/), { timeout: 5000 });
    await pressFirst(ui, /确认清空/);
    await waitFor(() => expect(getFeedbackLogs()).toHaveLength(0), { timeout: 5000 });
  });
});

describe("诊断开关关时四页操作不记录", () => {
  it("关时首页点卡/分类筛选/追剧取消/我的开关均不落日志（含落盘）", async () => {
    await seedApp({
      history: [histItem("h1", "历史剧")],
      watchlist: ["h1"],
    });
    const ui = await renderApp();
    await waitFor(() => ui.getByText("科幻片A"), { timeout: 8000 });
    setFeedbackEnabled(false);
    await clearFeedbackLogs();
    // 首页点卡 + 搜索入口
    await pressFirst(ui, "科幻片A");
    await waitFor(() => ui.queryAllByLabelText("关闭").length > 0, { timeout: 5000 });
    await closeOverlay(ui);
    await press(ui, "搜索");
    await waitFor(() => ui.getByLabelText(/搜索片名/), { timeout: 5000 });
    await press(ui, "返回");
    // 分类筛选
    await fireEvent.press(ui.getByTestId("bottom-tab-category"));
    await waitFor(() => ui.getByText("科幻片A"), { timeout: 8000 });
    await press(ui, "电影");
    await waitFor(() => ui.getByText("电影甲"), { timeout: 8000 });
    // 追剧取消
    await fireEvent.press(ui.getByTestId("bottom-tab-watchlist"));
    await waitFor(() => ui.getByLabelText("取消追剧"), { timeout: 8000 });
    await press(ui, "取消追剧");
    // 我的进子页 + 开关
    await fireEvent.press(ui.getByTestId("bottom-tab-profile"));
    await waitFor(() => ui.getByLabelText("播放与外观"), { timeout: 8000 });
    await press(ui, "播放与外观");
    await waitFor(() => ui.getAllByLabelText("自动连播下一集").length > 0, { timeout: 5000 });
    await pressFirst(ui, "自动连播下一集");
    expect(getFeedbackLogs()).toHaveLength(0);
    const stored = await AsyncStorage.getItem("luna-feedback-logs");
    expect(stored === null || stored === "[]" || !/科幻片A|电影|追剧|连播/.test(stored)).toBe(true);
    setFeedbackEnabled(true);
  });
});
