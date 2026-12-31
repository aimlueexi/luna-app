// QA 基线（测试先行，2026-12-12 adb 四报告：adb-acceptance-20261212-2201 /
// adb-full-acceptance-20261212 / adb-full2-acceptance-20261212 /
// adb-full3-acceptance-20261212）。真机结论：CMS 整链被 3 秒单请求超时误杀
// （最新/分类/豆瓣匹配/搜索全灭）、根页返回退出 App、搜索返回只收键盘、
// 继续第二卡无海报、心形圆底暗海报不可见、追剧 tab 切换未生效、
// 追剧副行泄漏内部 id。本文件只写用例，不改业务代码；失败应为功能缺失。
//
// Developer 约定（实现须满足，测试只绑行为不绑内部结构，注明处除外）：
// 1 超时分级：详情单请求预算 8 秒，列表（最新/分类）单请求预算 10 秒；
//   总 deadline 不得把单源慢响应再砍回旧值（列表 >=10 秒、
//   fetchCmsDetail 默认总预算 >=8 秒）。慢源 5 秒响应必须成功（详情/列表用
//   假定时器推进到 7.5/9.5 秒验分级上限，不花真实时间）。
//   搜索口径已由搜索预算方案 A（Lu 2026-12-22 确认）取代旧「单请求
//   5 秒内慢源仍成功」：单源固定 6000ms，list 腿上限
//   listCap=clamp(effective-1500,3000,4000)（上限 4000ms）；慢源超
//   listCap 整源失败——单源落失败态（视频源暂时不可用+重新搜索），
//   多源有成功时落部分态，迟到结果不得上屏（见 1a，断言不弱化）。
// 2 默认源先上屏门控（口径变更，Lu 2026-12-29 确认，推翻旧「竞速首成功
//   快源 2 秒内上屏」）：首页最新多源并发（至少默认源与次源同时发出），
//   默认源优先上屏，快次源须等门控截止 4 秒后才上屏；门控后迟到的慢
//   默认源结果不得覆盖已上屏的快源结果。
// 3 缓存兜底：最新上映成功后落盘（键名自定，如 luna-latest-cache，含条目与
//   保存时间）；冷启动全源失败时显上次成功数据，不显「加载失败，点击重试」。
// 4 逐源失败原因：首页最新全源失败/空时，在失败区逐源一行显「源名：原因」
//   （单行文本或无障碍标签含源名+原因），原因分类：abort/超时→「超时」、
//   HTTP 状态→「HTTP <状态码>」、空列表→「空/暂无数据」；保留重试入口。
// 5 根页返回：分类/追剧/我的根页（无子页/抽屉/详情/播放器）按返回回首页并
//   拦截（handler 返回 true），不交系统退出 App；首页根页行为不在本基线内。
// 6 搜索返回（基线更新 2026-12-23 主线②，推翻旧口径）：keyboardDidHide
//   不关搜索页——收键盘按钮与 IME 返回键同发此事件无法区分，旧绑定致
//   收键盘=退搜索、结果消失（Lu 真机问题②）。新口径：收键盘（无论程序
//   主动还是用户点向下箭头）页面与结果保留；关搜索只走 hardwareBackPress
//   分层（IME 先收键盘、再按返回关搜索回首页）。
// 7 继续海报回填：历史条目 poster 为空时，按同名（规范化标题）从豆瓣热门
//   或最新上映回填海报到继续观看大卡（任一来源命中即可），不改历史标题/进度。
// 8 心形描边：PosterCard 与 Hub 追剧卡的心形圆底均带 border（borderWidth>=1
//   且 borderColor 非透明），暗海报上圆底轮廓可辨。
// 9 未知影片不泄漏 id：追剧占位卡标题「未知影片」，副行/无障碍标签不得显
//   内部 id（如 cms-2），副行改显「待同步/暂无信息」类文案或留空。
// 10 追剧 tab：继续看/历史/追剧三签点按切换内容与选中态（accessibilityState
//    .selected），继续看只显未看完，历史显全部（含已看完）并按天分组。
// 性能/规范：条件等待（waitFor 终态）不用固定 sleep；mock 延迟差距 >=300ms
// （竞速快源即时 vs 慢源挂起、超时分级假定时器）；组件/函数级优先
// （详情/列表/心形/未知/tab 直测），App 级仅搜索/竞速/缓存/原因/返回/海报；
// 真实长等待：搜索慢源 4.6 秒（listCap 4000ms 到点落失败态）与默认源
// 门控 4 秒（口径变更 2026-12-29，快源门控截止后上屏，等待超时 >4 秒）。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { BackHandler, Keyboard } from "react-native";
import App, { __setSearchDebounceMsForTest } from "../App";
import { HubPage } from "../src/Hub";
import { PosterCard } from "../src/PosterCard";
import { fetchCmsDetail, fetchSourceLatest } from "../src/data";
import { makeCtx } from "./ctx-fixture";
import { unwrapProxyUrl } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// ---- expo-video mock（同 logic-baseline 形态）----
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
const jsonRes = (body: any, status = 200) => ({
  ok: status >= 200 && status < 300, status, json: async () => body, text: async () => "",
});
const abortError = () => { const e = new Error("AbortError"); e.name = "AbortError"; return e; };
/** 延迟响应（真/假定时器通用）：abort 时按真实 fetch 语义拒绝 */
const delayedRes = (ms: number, body: any, init?: any) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(jsonRes(body)), ms);
    init?.signal?.addEventListener("abort", () => { clearTimeout(timer); reject(abortError()); });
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
  currentEpisode: 1, episodes: 1, watchedAt: Date.now(), timeLeft: "剩余10分钟",
  episodeUrls: ["https://a.com/1.m3u8"], cmsId: "901", cmsSourceApi: "https://cms-0.example.com/api",
  ...extra,
});
const homeRule = (latest: any[], classes: any[] = [{ type_id: 1, type_name: "电影" }]) => (u: string) => {
  if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
  if (u.includes("ac=list")) return jsonRes({ list: latest, class: classes });
  if (u.includes("ac=videolist")) return jsonRes({ list: latest, pagecount: 1 });
  return jsonRes({ subjects: [] });
};

// ---- 渲染树工具 ----
const flattenStyle = (s: any): any => {
  if (!s) return {};
  if (Array.isArray(s)) return Object.assign({}, ...s.map(flattenStyle));
  return typeof s === "object" ? s : {};
};
const walkNodes = (root: any, pred: (node: any) => boolean): any[] => {
  const out: any[] = [];
  const walk = (node: any) => {
    if (!node || typeof node !== "object") return;
    if (pred(node)) out.push(node);
    (node.children || []).forEach(walk);
  };
  walk(root);
  return out;
};
/** 继续观看大卡子树内的图片 uri（与最新/豆瓣卡的同名海报区分） */
const continueCardImageUris = (utils: any, itemId: string): string[] => {
  const card = walkNodes(utils.container, (n) => n.props?.testID === `continue-card-${itemId}`)[0];
  if (!card) return [];
  return walkNodes(card, (n) => typeof n.props?.source?.uri === "string").map((n) => n.props.source.uri);
};

// ---- 返回键 / 键盘事件捕获 ----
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
const keyboardHandlers = new Map<string, Array<(e?: any) => void>>();
const emitKeyboard = async (ev: string) => {
  await act(async () => { [...(keyboardHandlers.get(ev) || [])].forEach((cb) => cb({})); });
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
  keyboardHandlers.clear();
  jest.spyOn(Keyboard, "addListener").mockImplementation(((ev: string, cb: (e?: any) => void) => {
    const list = keyboardHandlers.get(ev) || [];
    list.push(cb);
    keyboardHandlers.set(ev, list);
    return { remove: () => {
      const l = keyboardHandlers.get(ev) || [];
      const i = l.indexOf(cb);
      if (i >= 0) l.splice(i, 1);
    } };
  }) as any);
});
afterEach(async () => {
  __setSearchDebounceMsForTest(500);
  jest.useRealTimers();
  jest.restoreAllMocks();
  await act(async () => { cleanup(); });
});

describe("1 超时分级：搜索 listCap 上限 4000ms（方案A）、详情 8 秒、列表 10 秒", () => {
  // 方案依据（搜索预算方案 A，Lu 2026-12-22 确认）：list 腿上限
  // listCap=clamp(effective-1500,3000,4000)，首源 effective=6000 时
  // listCap=4000ms。4.6 秒慢源超 cap 整源失败，不再等它出结果（旧
  // B 方案「5 秒内仍成功」口径作废）；2026-12-30 起全源可重试
  // 失败落 partial+继续查找，不落不可用死胡同、更非空态；
  // 迟到响应不得上屏。断言强度不弱于旧基线：partial 三件套全断。
  it("1a 搜索慢源 4.6 秒超 listCap（收紧至≤3000ms）：可重试失败落partial，迟到结果不上屏", async () => {
    fetchRule = (u, init) => {
      if (u.includes("wd=")) return delayedRes(4600, { list: [vod(11, "长征慢源片")] }, init);
      return homeRule([vod(901, "首页片")])(u);
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("首页片"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("搜索"));
    await fireEvent.changeText(u.getByLabelText(/搜索片名/), "长征");
    // 终态等待：失败态或（错误地）出结果任一落定即断言，红得快且明确
    await waitFor(
      () => expect(u.queryByText("长征慢源片") || u.queryByText("继续查找")).toBeTruthy(),
      { timeout: 9000 },
    );
    expect(u.queryByText(/部分源未查完/)).toBeNull(); // 零文案
    expect(u.getByText("继续查找")).toBeTruthy(); // partial 保留续查入口
    expect(u.queryByText("视频源暂时不可用")).toBeNull(); // 不落死胡同
    expect(u.queryByText("长征慢源片")).toBeNull(); // 超 cap 迟到结果不上屏
    expect(u.queryByText("没有找到匹配结果")).toBeNull(); // 失败态≠空态
  });

  it("1b 详情总预算 8 秒分段：首腿占60%挂死后 detail 回落仍取到详情（假定时器）", async () => {
    fetchRule = (u, init) => {
      // 首腿 videolist 7.5 秒慢响应须在 4.8 秒（60%）被截断，
      // 回落 detail 在剩余 3.2 秒预算内 2.5 秒响应，总耗时约 7.3 秒 <8 秒
      if (u.includes("ac=videolist") && u.includes("ids=")) return delayedRes(7500, { list: [vod(901, "首腿慢片")] }, init);
      if (u.includes("ac=detail") && u.includes("ids=")) return delayedRes(2500, { list: [vod(901, "详情慢源片")] }, init);
      return jsonRes({ list: [] });
    };
    jest.useFakeTimers();
    try {
      const p = fetchCmsDetail({ cmsSourceApi: "https://cms-0.example.com/api", cmsId: "901" });
      const assertion = expect(p).resolves.toMatchObject({ vod_name: "详情慢源片" });
      await jest.advanceTimersByTimeAsync(7500);
      await assertion;
    } finally {
      jest.useRealTimers();
    }
  });

  it("1c 列表单请求预算 10 秒：最新 9.5 秒响应仍成功（假定时器）", async () => {
    fetchRule = (u, init) => {
      if (u.includes("ac=videolist")) return delayedRes(9500, { list: [vod(902, "列表慢源片")], pagecount: 1 }, init);
      if (u.includes("ac=list")) return delayedRes(9500, { list: [vod(902, "列表慢源片")], class: [{ type_id: 1, type_name: "电影" }] }, init);
      return jsonRes({ subjects: [] });
    };
    jest.useFakeTimers();
    try {
      const p = fetchSourceLatest([src(0) as any], true, false);
      await jest.advanceTimersByTimeAsync(9500);
      const r = await p;
      expect(r.items.map((i) => i.title)).toContain("列表慢源片");
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("2 默认源先上屏门控：首页最新多源并发（口径变更 2026-12-29）", () => {
  it("慢默认源挂起时快源在门控截止 4 秒后上屏，迟到慢默认源不覆盖", async () => {
    await setSources([src(0), src(1)]);
    const resolvers: Array<() => void> = [];
    fetchRule = (u, init) => {
      if (u.includes("cms-0")) {
        return new Promise((resolve, reject) => {
          resolvers.push(() => resolve(jsonRes({ list: [vod(1, "慢源片")], class: [] })));
          init?.signal?.addEventListener("abort", () => reject(abortError()));
        });
      }
      if (u.includes("cms-1")) return jsonRes({ list: [vod(2, "快源片")], class: [], pagecount: 1 });
      return jsonRes({ subjects: [] });
    };
    const u = await render(<App />);
    try {
      // 新口径（Lu 2026-12-29）：默认源先上屏门控截止 4 秒，快源在门控
      // 截止后才上屏（旧口径快源 2 秒内上屏已推翻）；等待超时放宽至 >4 秒
      await waitFor(() => u.getByText("快源片"), { timeout: 8000 });
    } catch (e) {
      await act(async () => { resolvers.forEach((r) => r()); });
      throw e;
    }
    await act(async () => { resolvers.forEach((r) => r()); });
    await act(async () => {});
    expect(u.getByText("快源片")).toBeTruthy();
    // 第四批为你推荐行取分类热门：迟到慢源片可出现在推荐行，
    // 但不得覆盖最新上映行（推荐行外零出现）
    const recommendSection = walkNodes(u.container, (n) => n.props?.testID === "home-recommend-section")[0];
    const inRecommend = recommendSection
      ? walkNodes(recommendSection, (n) => n.props?.children === "慢源片").length
      : 0;
    const everywhere = walkNodes(u.container, (n) => n.props?.children === "慢源片").length;
    expect(everywhere - inRecommend).toBe(0);
  });
});

describe("3 缓存兜底：最新成功落盘，冷启动全失败显缓存", () => {
  it("上次成功最新数据在全源失败冷启动时上屏，不显加载失败", async () => {
    fetchRule = homeRule([vod(903, "缓存片")]);
    const first = await render(<App />);
    await waitFor(() => first.getByText("缓存片"), { timeout: 6000 });
    await act(async () => { cleanup(); });
    // 冷启动：同一 AsyncStorage，全部视频源失败（豆瓣给一条成功以隔离最新区，
    // 避免豆瓣区也显「加载失败」与最新区同文案多元素）
    fetchRule = (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [{ id: "d1", title: "豆瓣片", cover: "", url: "https://movie.douban.com/subject/1" }] });
      throw new TypeError("Network request failed");
    };
    const u = await render(<App />);
    await waitFor(
      () => expect(u.queryByText("缓存片") || u.queryAllByText("加载失败，点击重试")[0]).toBeTruthy(),
      { timeout: 6000 },
    );
    expect(u.getByText("缓存片")).toBeTruthy();
    expect(u.queryByText("加载失败，点击重试")).toBeNull();
  });
});

describe("4 逐源失败原因：全失败显每源超时/HTTP/空", () => {
  it("三源分别超时、HTTP 500、空列表，失败区逐源一行说明", async () => {
    await setSources([
      src(0, { name: "源甲" }), src(1, { name: "源乙" }), src(2, { name: "源丙" }),
    ]);
    fetchRule = (u) => {
      // 豆瓣给一条成功，隔离最新区失败文案（同文案多元素会让 queryByText 抛错）
      if (u.includes("search_subjects")) return jsonRes({ subjects: [{ id: "d1", title: "豆瓣片", cover: "", url: "https://movie.douban.com/subject/1" }] });
      if (u.includes("cms-0")) throw abortError();
      if (u.includes("cms-1")) return jsonRes({}, 500);
      if (u.includes("cms-2")) return jsonRes({ list: [], class: [], pagecount: 1 });
      return jsonRes({ subjects: [] });
    };
    const u = await render(<App />);
    await waitFor(
      () => expect(u.queryByText(/源甲/) || u.queryAllByText("加载失败，点击重试")[0]).toBeTruthy(),
      { timeout: 6000 },
    );
    expect(u.getByText(/源甲[^\n]*超时/)).toBeTruthy();
    expect(u.getByText(/源乙[^\n]*HTTP\s*500/)).toBeTruthy();
    expect(u.getByText(/源丙[^\n]*(空|暂无数据|无数据)/)).toBeTruthy();
    expect(u.getByText("加载失败，点击重试")).toBeTruthy();
  });
});

describe("5 根页返回不退 App：分类/追剧/我的回首页", () => {
  it("三根页返回均被拦截并回首页（不交系统）", async () => {
    fetchRule = homeRule([vod(901, "首页片")]);
    const u = await render(<App />);
    await waitFor(() => u.getByText("首页片"), { timeout: 6000 });
    const results: Array<[string, boolean, boolean]> = [];
    for (const tab of ["category", "watchlist", "profile"]) {
      await fireEvent.press(u.getByTestId(`bottom-tab-${tab}`));
      const handled = await pressBack();
      const homeSelected = !!u.getByTestId("bottom-tab-home").props.accessibilityState?.selected;
      results.push([tab, handled, homeSelected]);
    }
    expect(results).toEqual([
      ["category", true, true],
      ["watchlist", true, true],
      ["profile", true, true],
    ]);
  });
});

describe("6 搜索返回关页：keyboardDidHide 不关搜索，硬件返回才关（2026-12-23 新口径）", () => {
  it("提交收键盘与用户收键盘均不关搜索；再按硬件返回关搜索回首页", async () => {
    fetchRule = homeRule([vod(901, "首页片")]);
    const u = await render(<App />);
    await waitFor(() => u.getByText("首页片"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("搜索"));
    await waitFor(() => u.getByLabelText(/搜索片名/), { timeout: 3000 });
    await emitKeyboard("keyboardDidShow");
    // 程序主动收键盘（提交搜索）：不得误关搜索页
    await fireEvent(u.getByLabelText(/搜索片名/), "submitEditing");
    await emitKeyboard("keyboardDidHide");
    expect(u.queryByLabelText(/搜索片名/)).toBeTruthy();
    // 键盘再次打开后用户点收键盘（向下箭头）：同发 keyboardDidHide，
    // 新口径不得关搜索页（旧口径在此关页=问题②，断言反转非放宽：
    // 页面保留与下行硬件返回关页两面都锁）
    await emitKeyboard("keyboardDidShow");
    await emitKeyboard("keyboardDidHide");
    expect(u.queryByLabelText(/搜索片名/)).toBeTruthy();
    // 再按硬件返回：关搜索回首页（分层第二段）
    await pressBack();
    await waitFor(() => expect(u.queryByLabelText(/搜索片名/)).toBeNull(), { timeout: 1500 });
    expect(u.getByTestId("bottom-tab-home").props.accessibilityState?.selected).toBe(true);
  });
});

describe("7 继续海报回填：历史无 poster 同名豆瓣/最新回填", () => {
  it("两京十五日历史无海报，继续大卡回填同名海报", async () => {
    await AsyncStorage.setItem("luna-watch-history", JSON.stringify([
      histItem({ id: "cms-777", title: "两京十五日", poster: "", cmsId: "777" }),
    ]));
    fetchRule = (u) => {
      if (u.includes("search_subjects")) {
        return jsonRes({ subjects: [{ id: "d1", title: "两京十五日", cover: "https://img.example.com/douban.jpg", url: "https://movie.douban.com/subject/1" }] });
      }
      if (u.includes("ac=list")) return jsonRes({ list: [vod(888, "两京十五日", { vod_pic: "https://img.example.com/latest.jpg" })], class: [{ type_id: 1, type_name: "电影" }] });
      if (u.includes("ac=videolist")) return jsonRes({ list: [vod(888, "两京十五日", { vod_pic: "https://img.example.com/latest.jpg" })], pagecount: 1 });
      return jsonRes({ subjects: [] });
    };
    const u = await render(<App />);
    // 跨区去重（第二批）：同名只在继续区出现一次；回填仍取豆瓣/最新池
    await waitFor(
      () => expect(continueCardImageUris(u, "cms-777").some((uri) => /(douban|latest)\.jpg/.test(uri))).toBe(true),
      { timeout: 6000 },
    );
    expect(u.getAllByText("两京十五日")).toHaveLength(1);
  });
});

describe("8 已追标记/Hub取消钮可见性", () => {
  it("PosterCard 已追标记在场不可点，Hub 取消钮行内图标触控达标", async () => {
    const item: any = {
      id: "cms-1", title: "暗海报片", poster: "https://img.example.com/dark.jpg",
      category: "电影", episodes: 1, currentEpisode: 1,
      cmsSourceApi: "https://cms-0.example.com/api", currentUpdate: "更新第1集",
    };
    const card = await render(
      <PosterCard item={item} onPress={() => {}} isWatchlisted onToggleWatchlist={() => {}} toggleLabel="取消追剧" />,
    );
    const marker = card.getByTestId("watchlist-marker", { includeHiddenElements: true }); // 装饰标记对读屏隐藏，卡 selected 态表意
    expect(marker.props.pointerEvents).toBe("none");
    const cardHeart = flattenStyle(marker.props.style);
    const hub = await render(
      <HubPage ctx={makeCtx({ myWatchlist: ["cms-1"] })} pool={[item]} freshPool={[]} />,
    );
    const hubHeart = flattenStyle(hub.getByLabelText("取消追剧").props.style);
    expect(cardHeart.backgroundColor).toBeTruthy(); // 标记有底色可辨
    // 第二批 Hub 改行列表：取消钮不在海报上，无圆底描边，
    // 以 40x44 触控区（+hitSlop4）守可点性
    expect(hubHeart.width).toBeGreaterThanOrEqual(40);
    expect(hubHeart.height).toBeGreaterThanOrEqual(44);
  });
});

describe("9 未知影片不泄漏 id", () => {
  it("占位卡副行与标签不显 cms-2", async () => {
    const u = await render(
      <HubPage ctx={makeCtx({ myWatchlist: ["cms-2"] })} pool={[]} freshPool={[]} />,
    );
    await waitFor(() => u.getByText("未知影片"), { timeout: 3000 });
    expect(u.queryByText(/cms-2/)).toBeNull();
    expect(u.queryByLabelText(/cms-2/)).toBeNull();
  });
});

describe("10 追剧 tab 切换：继续看/历史点按切换内容", () => {
  it("三签切换内容与选中态，继续看只显未看完、历史显全部", async () => {
    const watchItem: any = {
      id: "w1", title: "追剧中片", poster: "", category: "电视剧", episodes: 10,
      currentEpisode: 2, currentUpdate: "更新第2集", cmsSourceApi: "https://cms-0.example.com/api",
    };
    const unfinished: any = { ...histItem({ id: "h1", title: "未看完片", progress: 40 }) };
    const finished: any = { ...histItem({ id: "h2", title: "已看完片", progress: 100 }) };
    const u = await render(
      <HubPage
        ctx={makeCtx({ myWatchlist: ["w1"], watchHistory: [unfinished, finished] })}
        pool={[watchItem]}
        freshPool={[]}
      />,
    );
    await waitFor(() => u.getByText("追剧中片"), { timeout: 3000 });
    expect(u.getByLabelText("追剧").props.accessibilityState?.selected).toBe(true);

    await fireEvent.press(u.getByLabelText("继续看"));
    await waitFor(() => u.getByText("未看完片"), { timeout: 3000 });
    expect(u.queryByText("已看完片")).toBeNull();
    expect(u.getByLabelText("继续看").props.accessibilityState?.selected).toBe(true);
    expect(u.getByLabelText("追剧").props.accessibilityState?.selected).toBe(false);

    await fireEvent.press(u.getByLabelText("历史"));
    await waitFor(() => u.getByText("已看完片"), { timeout: 3000 });
    expect(u.getByText("未看完片")).toBeTruthy();
    expect(u.getByLabelText("历史").props.accessibilityState?.selected).toBe(true);

    await fireEvent.press(u.getByLabelText("追剧"));
    await waitFor(() => u.getByText("追剧中片"), { timeout: 3000 });
    expect(u.getByLabelText("追剧").props.accessibilityState?.selected).toBe(true);
  });
});
