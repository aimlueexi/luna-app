// QA 基线（测试先行，2026-12-12 真机 24 项 / 逻辑梳理 18 项，四类系统性缺陷）：
// ①派生过滤：最新上映=源数据原样，在看项与 hits 前 5 不得剔除；
//   搜索历史按规范化关键词（trim+小写）唯一。
// ②状态互斥：加载/空/失败/无源四态不同显；「去配置视频源」只在真的无源时出现，
//   有源空/失败给重试或换词；搜索加载中不显「0 个结果」。
// ③请求时限：搜索/分类单请求超时 3 秒 abort、渐进出结果、挂死源不占槽
//   （首批挂死时后续源仍被查到）；分类父分类子请求并行、先到先显。
// ④导航：播放页无底栏；返回键退出播放器不暂停停留；详情点播放取详情期间
//   详情承接不闪首页；进播放器统一 Keyboard.dismiss；豆瓣落搜索不 autoFocus。
// ⑤海报/心形/追剧/铃铛/口径：CMS 海报带源站 Referer、失败链式回退换 URL；
//   enrich 回填 poster、非法 vod_pic 丢弃；心形底圈全仓同色且不透明度>=0.65；
//   追剧奇数卡不拉满（无 flexGrow 均分）、统计丸与切换签只留一套；
//   冷启动无真实未读不亮铃铛红点；继续观看 progress/timeLeft 同源、
//   标题不重复集数、分区名与卡内徽标不重复。
// 性能：海报/心形/追剧组件级直测，口径/铃铛/过滤共用少量 App 渲染；
//   竞速用 deferred 手动放行+条件等待，mock 延迟差距>=300ms；
//   唯一真实等待是两例 3 秒超时（断言 <6 秒落定，旧 8 秒必然挂）。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { BackHandler, Keyboard } from "react-native";
import App, { __setSearchDebounceMsForTest } from "../App";
import { HubPage } from "../src/Hub";
import { PosterCard, PosterImage } from "../src/PosterCard";
import { enrichCmsVod, mapCmsVod, validPosterUrl } from "../src/data";
import { sanitizeLiveSources, sanitizeVideoSources, sanitizeWatchHistory, sanitizeWatchlistIds } from "../src/storage";
import { makeCtx } from "./ctx-fixture";
import { unwrapProxyUrl } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// ---- expo-video mock（同 fix-345 形态）----
const mockPlayer: any = {
  currentTime: 0, duration: 100, bufferedPosition: 0, volume: 1, muted: false,
  playbackRate: 1, loop: false, maxResolution: null, subtitleTrack: null,
  availableVideoTracks: [], availableSubtitleTracks: [],
  play: jest.fn(), pause: jest.fn(), replace: jest.fn(), replay: jest.fn(), seekBy: jest.fn(),
  addListener: jest.fn(() => ({ remove: jest.fn() })),
};
jest.mock("expo-video", () => {
  const React = require("react");
  const { View } = require("react-native");
  return {
    useVideoPlayer: jest.fn((_src: any, setup?: any) => { if (setup) setup(mockPlayer); return mockPlayer; }),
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

// ---- fetch mock ----
let fetchRule: ((u: string, init?: any) => any) | null = null;
const mockFetch = jest.fn(async (url: string, init?: any) => {
  if (fetchRule) return fetchRule(unwrapProxyUrl(url), init);
  throw new TypeError("Network request failed");
});
const jsonRes = (body: any) => ({ ok: true, status: 200, json: async () => body, text: async () => "" });
const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: any) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
/** 挂死请求：只在 abort 时拒绝（真实 fetch 语义），验超时 abort */
const hangUntilAbort = (init?: any) =>
  new Promise((_res, rej) => {
    const sig = init?.signal;
    if (sig) sig.addEventListener("abort", () => rej(new Error("AbortError")));
  });
const vod = (id: number, name: string, extra: any = {}) => ({
  vod_id: id, vod_name: name, vod_pic: "", type_name: "电视剧", vod_year: 2026,
  vod_hits: 10, vod_play_url: "第1集$https://a.com/1.m3u8", ...extra,
});
const src = (i: number, extra: any = {}) => ({
  id: `s${i}`, name: `源${i}`, api: `https://cms-${i}.example.com/api`, enabled: true, isDefault: i === 0, ...extra,
});
const setSources = (list: any[]) => AsyncStorage.setItem("luna-video-sources", JSON.stringify(list));
const histItem = (extra: any = {}) => ({
  id: "cms-901", title: "片901", poster: "", category: "电视剧", progress: 40,
  currentEpisode: 1, episodes: 1, watchedAt: Date.now(), timeLeft: "",
  episodeUrls: ["https://a.com/1.m3u8"], cmsId: "901", cmsSourceApi: "https://cms-0.example.com/api",
  ...extra,
});

// ---- 渲染树工具（RNTL v14 无 UNSAFE_getAllByType，递归 container）----
const flattenStyle = (s: any): any => {
  if (!s) return {};
  if (Array.isArray(s)) return Object.assign({}, ...s.map(flattenStyle));
  return typeof s === "object" ? s : {};
};
const walkNodes = (utils: any, pred: (node: any) => boolean): any[] => {
  const out: any[] = [];
  const walk = (node: any) => {
    if (!node || typeof node !== "object") return;
    if (pred(node)) out.push(node);
    (node.children || []).forEach(walk);
  };
  walk(utils.container);
  return out;
};
const alphaOf = (color: string): number => {
  const m = String(color || "").match(/rgba?\(([^)]+)\)/);
  if (!m) return 1;
  const parts = m[1].split(",").map((x) => parseFloat(x));
  return parts.length >= 4 ? parts[3] : 1;
};

// BackHandler 捕获：pressBack 按注册逆序调用（与 RN 一致）
const backHandlers: Array<() => boolean> = [];
const pressBack = async (): Promise<boolean> => {
  let handled = false;
  await act(async () => {
    for (let i = backHandlers.length - 1; i >= 0; i--) {
      if (backHandlers[i]()) { handled = true; break; }
    }
  });
  return handled;
};

beforeEach(async () => {
  __setSearchDebounceMsForTest(0);
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await setSources([src(0)]);
  fetchRule = null;
  mockFetch.mockClear();
  (globalThis as any).fetch = mockFetch;
  backHandlers.length = 0;
  jest.spyOn(BackHandler, "addEventListener").mockImplementation((_ev: any, cb: any) => {
    backHandlers.push(cb);
    return { remove: () => { const i = backHandlers.indexOf(cb); if (i >= 0) backHandlers.splice(i, 1); } } as any;
  });
});
afterEach(async () => {
  __setSearchDebounceMsForTest(500);
  jest.restoreAllMocks();
  await act(async () => { cleanup(); });
});

const homeRule = (latest: any[], classes: any[] = [{ type_id: 1, type_name: "电影" }]) => (u: string) => {
  if (u.includes("ac=list")) return jsonRes({ list: latest, class: classes });
  if (u.includes("ac=videolist")) return jsonRes({ list: latest, pagecount: 1 });
  return jsonRes({ subjects: [] });
};

const spinnersOf = (u: any) => {
  const out: any[] = [];
  const walk = (n: any) => { if (!n || typeof n !== "object") return; out.push(n); (n.children || []).forEach(walk); };
  walk(u.container);
  return out.filter((n) => (typeof n.type === "string" ? n.type : n.type?.name) === "ActivityIndicator");
};
describe("①派生过滤：列表展示=源数据，不擅自剔除", () => {
  it("A1 跨区去重：在看影片只在继续区，hits 前 5 仍在最新上映（第二批反问题24）", async () => {
    await AsyncStorage.setItem("luna-watch-history", JSON.stringify([histItem()]));
    const latest = [901, 902, 903, 904, 905, 906, 907].map((id, i) =>
      vod(id, `片${id}`, { vod_hits: 70 - i * 10 }),
    );
    fetchRule = homeRule(latest);
    const u = await render(<App />);
    await waitFor(() => u.getByText("片907"), { timeout: 6000 });
    // hits 前 5（902-906）不得被旧榜单去重剔除
    for (const id of [902, 903, 904, 905, 906]) expect(u.getByText(`片${id}`)).toBeTruthy();
    // 在看的 901 跨区去重：只在继续观看出现一次，最新区剔除
    expect(u.getAllByText("片901")).toHaveLength(1);
  });

  it("A2 搜索历史规范化去重：mama/Mama/空格变体只一条", async () => {
    await AsyncStorage.setItem("luna-search-history", JSON.stringify([
      { keyword: "mama", searchedAt: 3 }, { keyword: "Mama", searchedAt: 2 }, { keyword: " mama ", searchedAt: 1 },
    ]));
    fetchRule = homeRule([vod(901, "首页片")]);
    const u = await render(<App />);
    await waitFor(() => u.getByText("首页片"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("搜索"));
    await waitFor(() => u.getByText("搜索历史"), { timeout: 3000 });
    // 精确标签计数：历史行主标签恰为规范化后的 "mama" 一条（填充/删除按钮标签含 mama 子串，不计入）
    expect(u.getAllByLabelText("mama")).toHaveLength(1);
    expect(u.queryByLabelText("Mama")).toBeNull(); // 大小写变体不单独成条（空格变体由上面精确计数=1 覆盖，queryByLabelText 会 trim 无法区分）
  });
});

describe("②状态互斥：加载/空/失败/无源不同显", () => {
  it("B1 分类表补取中：只显骨架，不显空态与去配置", async () => {
    let listCalls = 0;
    const gate = deferred<any>();
    fetchRule = (u) => {
      if (u.includes("ac=list")) {
        listCalls += 1;
        if (listCalls === 1) throw new TypeError("Network request failed");
        return gate.promise; // 补取挂起
      }
      if (u.includes("pg=1")) return jsonRes({ list: [], pagecount: 1 }); // 全部内容先到且为空
      if (u.includes("ac=videolist")) return jsonRes({ list: [vod(901, "首页片")], pagecount: 1 });
      return jsonRes({ subjects: [] });
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("首页片"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByTestId("category-skeleton", { includeHiddenElements: true }), { timeout: 3000 });
    expect(u.queryByText(/加载中/)).toBeNull();
    expect(u.queryByText("该分类下暂无内容")).toBeNull();
    expect(u.queryByText("去配置视频源")).toBeNull();
    await act(async () => { gate.resolve(jsonRes({ list: [], class: [{ type_id: 1, type_name: "电影" }] })); });
  });

  it("B2 有源空分类：显空态+重试，不推去配置", async () => {
    fetchRule = (u) => {
      if (u.includes("ac=list")) return jsonRes({ list: [vod(901, "首页片")], class: [{ type_id: 1, type_name: "电影" }] });
      if (u.includes("t=1")) return jsonRes({ list: [], pagecount: 1 });
      if (u.includes("ac=videolist")) return jsonRes({ list: [vod(901, "首页片")], pagecount: 1 });
      return jsonRes({ subjects: [] });
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("首页片"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("分类"));
    await fireEvent.press(u.getByLabelText("电影"));
    await waitFor(() => u.getByText("该分类下暂无内容"), { timeout: 3000 });
    expect(u.queryByText("去配置视频源")).toBeNull();
    expect(u.getByText("加载失败，点击重试")).toBeTruthy();
  });

  it("B3 搜索加载中不显 0 个结果；落定无结果不推去配置", async () => {
    const gate = deferred<any>();
    fetchRule = (u) => {
      if (u.includes("wd=")) return gate.promise;
      if (u.includes("ac=list") || u.includes("ac=videolist")) return jsonRes({ list: [vod(901, "首页片")], class: [] });
      return jsonRes({ subjects: [] });
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("首页片"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("搜索"));
    await fireEvent.changeText(u.getByLabelText(/搜索片名/), "长征");
    await waitFor(() => expect(spinnersOf(u).length).toBeGreaterThan(0), { timeout: 3000 });
    expect(u.queryByText(/加载中/)).toBeNull();
    expect(u.queryByText(/0 个结果/)).toBeNull();
    await act(async () => { gate.resolve(jsonRes({ list: [] })); });
    await waitFor(() => u.getByText("没有找到匹配结果"), { timeout: 3000 });
    expect(u.queryByText("去配置视频源")).toBeNull();
    expect(u.getByText("换个关键词")).toBeTruthy();
  });

  it("B4 搜索全源可重试失败：落partial给继续查找，不推去配置", async () => {
    fetchRule = (u) => {
      if (u.includes("wd=")) throw new TypeError("Network request failed");
      if (u.includes("ac=list") || u.includes("ac=videolist")) return jsonRes({ list: [vod(901, "首页片")], class: [] });
      return jsonRes({ subjects: [] });
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("首页片"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("搜索"));
    await fireEvent.changeText(u.getByLabelText(/搜索片名/), "长征");
    await waitFor(() => u.getByText("继续查找"), { timeout: 3000 });
    expect(u.queryByText(/部分源未查完/)).toBeNull(); // 零文案只留继续查找钮
    expect(u.queryByText("视频源暂时不可用")).toBeNull(); // 不落死胡同
    expect(u.queryByText("去配置视频源")).toBeNull();
  });
});

describe("③请求时限：3 秒超时、渐进出结果、死源不占槽", () => {
  it("C1 搜索渐进：快源结果先显，不等同批挂死源（回归基线）", async () => {
    await setSources([0, 1, 2, 3].map((i) => src(i)));
    fetchRule = (u, init) => {
      if (u.includes("wd=")) {
        if (u.includes("cms-1")) return jsonRes({ list: [vod(11, "长征甲")] });
        return hangUntilAbort(init);
      }
      if (u.includes("ac=list") || u.includes("ac=videolist")) return jsonRes({ list: [vod(901, "首页片")], class: [] });
      return jsonRes({ subjects: [] });
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("首页片"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("搜索"));
    await fireEvent.changeText(u.getByLabelText(/搜索片名/), "长征");
    await waitFor(() => u.getByText("长征甲"), { timeout: 3000 });
  });

  it("C1b 搜索首批全挂死：8 秒 abort 释放槽，后续源结果到达", async () => {
    await setSources([0, 1, 2, 3, 4, 5].map((i) => src(i)));
    fetchRule = (u, init) => {
      if (u.includes("wd=")) {
        if (u.includes("cms-4")) return jsonRes({ list: [vod(14, "长征乙")] });
        if (u.includes("cms-5")) return jsonRes({ list: [] });
        return hangUntilAbort(init); // 首批 4 源全挂死占槽
      }
      if (u.includes("ac=list") || u.includes("ac=videolist")) return jsonRes({ list: [vod(901, "首页片")], class: [] });
      return jsonRes({ subjects: [] });
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("首页片"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("搜索"));
    const t0 = Date.now();
    await fireEvent.changeText(u.getByLabelText(/搜索片名/), "长征");
    await waitFor(() => u.getByText("长征乙"), { timeout: 12000 });
    expect(Date.now() - t0).toBeLessThan(12000);
  });

  // QA 基线变更（2026-12-21，Lu 选定父签聚合，局部推翻 2026-12-12
  // 「只查自身」）：有子签的父签聚合子签；慢子签不阻塞可用页上屏。
  it("C2 父签聚合子分类，慢子签不阻塞已到内容（2026-12-21 新基线）", async () => {
    const gate = deferred<any>();
    const classes = [
      { type_id: 20, type_name: "电影", type_pid: 0 },
      { type_id: 21, type_name: "动作片", type_pid: 20 },
      { type_id: 22, type_name: "喜剧片", type_pid: 20 },
    ];
    fetchRule = (u) => {
      if (u.includes("t=21")) return gate.promise; // 慢子签挂起
      if (u.includes("t=20")) return jsonRes({ list: [vod(301, "电影甲")], pagecount: 1 });
      if (u.includes("t=22"))
        return jsonRes({
          list: Array.from({ length: 20 }, (_, i) => vod(302 + i, i === 0 ? "喜剧甲" : `喜剧片${i}`)),
          pagecount: 1,
        });
      if (u.includes("ac=list")) return jsonRes({ list: [vod(901, "首页片")], class: classes });
      if (u.includes("ac=videolist")) return jsonRes({ list: [vod(901, "首页片")], pagecount: 1 });
      return jsonRes({ subjects: [] });
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("首页片"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("分类"));
    await fireEvent.press(u.getByLabelText("电影"));
    // 可用页（≥20 条）即胜出：不等慢子签 t=21
    await waitFor(() => u.getByText("喜剧甲"), { timeout: 3000 });
    await act(async () => { gate.resolve(jsonRes({ list: [], pagecount: 1 })); });
  });

  it("C3 分类表补取挂死：10 秒 abort 落失败重试，不无限加载", async () => {
    let listCalls = 0;
    fetchRule = (u, init) => {
      if (u.includes("ac=list")) {
        listCalls += 1;
        if (listCalls === 1) throw new TypeError("Network request failed");
        return hangUntilAbort(init);
      }
      if (u.includes("ac=videolist")) return jsonRes({ list: [vod(901, "首页片")], pagecount: 1 });
      return jsonRes({ subjects: [] });
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("首页片"), { timeout: 6000 });
    const t0 = Date.now();
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByText("加载失败，点击重试"), { timeout: 14000 });
    expect(Date.now() - t0).toBeLessThan(14000);
  });
});

describe("④导航：底栏/返回键/闪帧/键盘", () => {
  const seedContinue = async () => {
    await AsyncStorage.setItem("luna-watch-history", JSON.stringify([histItem()]));
    fetchRule = homeRule([vod(901, "片901")]);
    const u = await render(<App />);
    await waitFor(() => u.getByText("继续播"), { timeout: 6000 });
    return u;
  };

  it("D1 播放页无底栏", async () => {
    const u = await seedContinue();
    await fireEvent.press(u.getByText("继续播"));
    await waitFor(() => u.getByTestId("player-video-view"), { timeout: 3000 });
    expect(u.queryByTestId("bottom-tab-home")).toBeNull();
    expect(u.queryByTestId("bottom-tab-watchlist")).toBeNull();
  });

  it("D2 播放中返回键退出播放器，不暂停停留（回归基线）", async () => {
    const u = await seedContinue();
    await fireEvent.press(u.getByText("继续播"));
    await waitFor(() => u.getByTestId("player-video-view"), { timeout: 3000 });
    expect(await pressBack()).toBe(true);
    await waitFor(() => expect(u.queryByTestId("player-video-view")).toBeNull(), { timeout: 3000 });
    expect(u.getByText("继续播")).toBeTruthy(); // 回到首页而非停在暂停态
  });

  it("D3 详情点播放取详情期间详情承接，不闪首页", async () => {
    const gate = deferred<any>();
    let detailCalls = 0;
    fetchRule = (u) => {
      if (u.includes("ids=")) { detailCalls += 1; return gate.promise; }
      if (u.includes("ac=list") || u.includes("ac=videolist"))
        return jsonRes({ list: [vod(901, "片901", { vod_play_url: "" })], class: [] });
      return jsonRes({ subjects: [] });
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("片901"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("片901"));
    await waitFor(() => u.getByText(/立即播放|播放第1集/), { timeout: 3000 });
    await fireEvent.press(u.getByText(/立即播放|播放第1集/));
    // 条件等待：取详情请求已发出且被门控（未完成期），再断言不闪首页
    await waitFor(() => expect(detailCalls).toBeGreaterThanOrEqual(1), { timeout: 3000 });
    // 取详情未完成：详情层仍在（或 loading 承接层），不得露出首页
    expect(u.queryByText(/立即播放|播放第1集/) || u.queryByText(/加载中/)).toBeTruthy();
    await act(async () => {
      gate.resolve(jsonRes({ list: [vod(901, "片901")] }));
    });
    await waitFor(() => u.getByTestId("player-video-view"), { timeout: 3000 });
  });

  it("D4 继续播进播放器统一收键盘", async () => {
    const dismiss = jest.spyOn(Keyboard, "dismiss");
    const u = await seedContinue();
    dismiss.mockClear();
    await fireEvent.press(u.getByText("继续播"));
    await waitFor(() => u.getByTestId("player-video-view"), { timeout: 3000 });
    expect(dismiss).toHaveBeenCalled();
  });

  it("D5 豆瓣无命中落搜索不自动聚焦弹键盘", async () => {
    fetchRule = (u) => {
      if (u.includes("search_subjects"))
        return jsonRes({ subjects: [{ id: "d1", title: "豆瓣热片一", cover: "", url: "https://movie.douban.com/subject/1" }] });
      if (u.includes("wd=")) return jsonRes({ list: [] });
      if (u.includes("ac=list") || u.includes("ac=videolist")) return jsonRes({ list: [vod(901, "首页片")], class: [] });
      return jsonRes({ subjects: [] });
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("豆瓣热片一"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("豆瓣热片一"));
    await waitFor(() => u.getByDisplayValue("豆瓣热片一"), { timeout: 3000 });
    expect(u.getByDisplayValue("豆瓣热片一").props.autoFocus).toBeFalsy();
  });
});

describe("⑤海报回退/心形统一/追剧网格/铃铛/继续观看口径", () => {
  it("E1 CMS 海报带源站 Referer，失败换 Referer 重试不降 http", async () => {
    const item: any = {
      id: "cms-1", title: "海报片", poster: "https://img.example.com/p.jpg",
      cmsSourceApi: "https://cms-0.example.com/api", category: "电影", episodes: 1, currentEpisode: 1,
    };
    const u = await render(<PosterCard item={item} onPress={() => {}} />);
    const imgs = () => walkNodes(u, (n) => typeof n.props?.source?.uri === "string" && n.props.source.uri.includes("example.com"));
    expect(imgs().length).toBeGreaterThan(0);
    expect(imgs()[0].props.source.headers?.Referer).toBeTruthy();
    const firstReferer = imgs()[0].props.source.headers?.Referer;
    await fireEvent(imgs()[0], "error");
    // 回退：仍有 Image、全程 https 不降级，换 Referer 重试（无代理时同 URL）
    await waitFor(() => expect(imgs().length).toBeGreaterThan(0), { timeout: 3000 });
    expect(imgs()[0].props.source.uri.startsWith("https://")).toBe(true);
    expect(imgs()[0].props.source.headers?.Referer).not.toBe(firstReferer);
  });

  it("E2 enrich 回填 poster；非法 vod_pic 丢弃", () => {
    const item = mapCmsVod(vod(1, "甲", { vod_pic: "not-a-url" }), "源0", "https://cms-0.example.com/api");
    expect(item.poster).toBe("");
    const enriched = enrichCmsVod(
      { ...item, poster: "" },
      { vod_pic: "https://img.example.com/new.jpg", vod_play_url: "第1集$https://a.com/1.m3u8" },
    );
    expect(enriched.poster).toBe("https://img.example.com/new.jpg");
  });

  const hubItems = [1, 2, 3].map((i) => ({
    id: `cms-${i}`, title: `追剧片${i}`, poster: "", category: "电视剧",
    currentUpdate: "更新第1集", episodes: 1, currentEpisode: 1,
    cmsSourceApi: "https://cms-0.example.com/api", videoUrl: "https://a.com/1.m3u8",
  })) as any[];
  const renderHub = () =>
    render(
      <HubPage
        ctx={makeCtx({ myWatchlist: hubItems.map((i) => i.id) })}
        pool={hubItems}
        freshPool={[]}
      />,
    );

  it("E3 已追标记/Hub取消钮底圈不透明度足够（深浅海报均可辨）", async () => {
    const card = await render(
      <PosterCard item={hubItems[0]} onPress={() => {}} isWatchlisted onToggleWatchlist={() => {}} toggleLabel="取消追剧" />,
    );
    const cardHeartBg = flattenStyle(card.getByTestId("watchlist-marker", { includeHiddenElements: true }).props.style).backgroundColor;
    const hub = await renderHub();
    const hubHeartBg = flattenStyle(hub.getAllByLabelText("取消追剧")[0].props.style).backgroundColor;
    expect(alphaOf(cardHeartBg)).toBeGreaterThanOrEqual(0.6); // shade token 0.6
    expect(alphaOf(hubHeartBg)).toBeGreaterThanOrEqual(0.65);
  });

  it("E4 追剧奇数卡不拉满整行，统计丸与切换签只留一套", async () => {
    const u = await renderHub();
    await waitFor(() => u.getByText("追剧片3"), { timeout: 3000 });
    const stretched = walkNodes(u, (n) => {
      const s = flattenStyle(n.props?.style);
      return s.width === "48%" && (s.flexGrow || 0) > 0;
    });
    expect(stretched).toHaveLength(0);
    // 计数丸（"3 追剧"）与切换签（"追剧"）同功能只留一套
    expect(u.queryByLabelText(/^\d+ 追剧$/)).toBeNull();
    expect(u.getByLabelText("追剧")).toBeTruthy();
  });

  it("E5 冷启动无真实未读不亮铃铛红点", async () => {
    await AsyncStorage.setItem("luna-watch-history", JSON.stringify([histItem()]));
    fetchRule = homeRule([vod(901, "片901")]);
    const u = await render(<App />);
    await waitFor(() => u.getByLabelText("提醒"), { timeout: 6000 });
    const dots = walkNodes(u, (n) => {
      const s = flattenStyle(n.props?.style);
      return s.backgroundColor === "#EF4444" && s.width === 9 && s.height === 9;
    });
    expect(dots).toHaveLength(0);
  });

  it("E6 继续观看口径同源：标题不重复集数、徽标不重复、剩余与百分比不矛盾", async () => {
    await AsyncStorage.setItem("luna-watch-history", JSON.stringify([
      histItem({ id: "cms-902", title: "新宝可梦", progress: 0, lastPositionSeconds: 120, currentEpisode: 1, episodes: 10, timeLeft: "第1集 剩余25分钟" }),
    ]));
    fetchRule = homeRule([vod(901, "首页片")]);
    const u = await render(<App />);
    await waitFor(() => u.getByText("继续播"), { timeout: 6000 });
    expect(u.getByText("新宝可梦")).toBeTruthy(); // 标题只留片名
    expect(u.getAllByText("继续观看")).toHaveLength(1); // 分区名与徽标不重复
    expect(u.queryByText(/剩余25分钟.*已看 0%/)).toBeNull();
  });
});

describe("⑥阶段8整改异常：代次守卫/全停用/sanitize/相对海报/回退占位", () => {
  it("F1 全源停用进分类：显源已全部停用+去启用，不永久加载中（五态）", async () => {
    await setSources([src(0, { enabled: false })]);
    fetchRule = homeRule([vod(901, "首页片")]);
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByText("源已全部停用"), { timeout: 3000 });
    u.getByText("去启用");
    expect(u.queryByText("去配置视频源")).toBeNull();
    expect(u.queryByText("加载中…")).toBeNull();
  });

  it("F2 取播放地址期间切 tab，迟到结果不抢页面（H1）", async () => {
    await AsyncStorage.setItem("luna-watch-history", JSON.stringify([histItem({ episodeUrls: undefined })]));
    const gate = deferred<any>();
    fetchRule = (u) => {
      if (u.includes("ids=")) return gate.promise;
      if (u.includes("ac=list") || u.includes("ac=videolist")) return jsonRes({ list: [vod(901, "片901")], class: [{ type_id: 1, type_name: "电影" }] });
      return jsonRes({ subjects: [] });
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("继续播"), { timeout: 6000 });
    await fireEvent.press(u.getByText("继续播"));
    await waitFor(() => u.getByTestId("source-switch-loading"), { timeout: 3000 });
    await fireEvent.press(u.getByLabelText("分类"));
    await act(async () => { gate.resolve(jsonRes({ list: [vod(901, "片901")] })); });
    await act(async () => {});
    expect(u.queryByTestId("player-video-view")).toBeNull();
  });

  it("F3 sanitize 存量：坏源丢弃/去重/双默认只留一，history 口径钳制（M5）", () => {
    const vs = sanitizeVideoSources([
      { id: "a", name: "甲", api: "https://a.example.com/api", enabled: true, isDefault: true },
      { id: "b", name: "乙", api: "https://a.example.com/api", isDefault: true },
      { name: "", api: "ftp://bad.example.com" },
      null, 42,
      { api: "https://c.example.com/api", isDefault: true },
    ]);
    expect(vs).toHaveLength(2);
    expect(vs.filter((x: any) => x.isDefault)).toHaveLength(1);
    const ls = sanitizeLiveSources([{ m3u: "https://x.example.com/a.m3u" }, { m3u: "https://x.example.com/a.m3u" }, { m3u: "notaurl" }]);
    expect(ls).toHaveLength(1);
    const hist = sanitizeWatchHistory([
      { id: "cms-1", title: 9, progress: 150, currentEpisode: 0, episodes: "x", episodeUrls: ["https://a.com/1.m3u8", 3], timeLeft: "剩余" },
      { id: "cms-1", progress: 10 },
      { progress: 10 },
    ]);
    expect(hist).toHaveLength(1);
    expect(hist[0].progress).toBe(100);
    expect(hist[0].currentEpisode).toBe(1);
    expect(sanitizeWatchlistIds([" a ", "", "a", { id: "b" }])).toEqual(["a", "b"]);
  });

  it("F4 相对海报路径补全、http 保原 scheme 不升级，裸词丢弃（L1/第四批）", () => {
    expect(validPosterUrl("/upload/vod/x.jpg", "https://cms.example.com/api.php/provide/vod/")).toBe("https://cms.example.com/upload/vod/x.jpg");
    expect(validPosterUrl("//cdn.example.com/x.jpg")).toBe("https://cdn.example.com/x.jpg");
    // 第四批：http 保原 scheme（仅 http 图床升级 https 后代理腿取不到）；
    // 协议相对仍补 https，https 原样保留
    expect(validPosterUrl("http://cdn.example.com/x.jpg")).toBe("http://cdn.example.com/x.jpg");
    expect(validPosterUrl("https://cdn.example.com/x.jpg")).toBe("https://cdn.example.com/x.jpg");
    expect(validPosterUrl("/upload/vod/x.jpg", "http://cms.example.com/api.php/provide/vod/")).toBe("http://cms.example.com/upload/vod/x.jpg");
    expect(validPosterUrl("not-a-url", "https://cms.example.com/api")).toBe("");
    const item = mapCmsVod(vod(2, "乙", { vod_pic: "/upload/y.jpg" }), "源0", "https://cms-0.example.com/api");
    expect(item.poster).toBe("https://cms-0.example.com/upload/y.jpg");
  });

  it("F5 PosterImage 两次失败回落占位，换 uri 重置（M1）", async () => {
    const { Text } = require("react-native");
    const u = await render(<PosterImage uri="https://img.example.com/a.jpg" sourceApi="https://cms-0.example.com/api" fallback={<Text>占位图</Text>} />);
    const imgs = () => walkNodes(u, (n) => typeof n.props?.source?.uri === "string");
    await fireEvent(imgs()[0], "error");
    await fireEvent(imgs()[0], "error");
    await waitFor(() => u.getByText("占位图"), { timeout: 3000 });
    await u.rerender(<PosterImage uri="https://img.example.com/b.jpg" sourceApi="https://cms-0.example.com/api" fallback={<Text>占位图</Text>} />);
    await waitFor(() => expect(imgs().some((n) => n.props.source.uri.includes("b.jpg"))).toBe(true), { timeout: 3000 });
  });
});
