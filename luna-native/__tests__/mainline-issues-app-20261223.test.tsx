// QA 用例（测试先行，2026-12-23 主线包 5 问题·App 集成层，修前应红）
// 方案 ~/workspace/proactivity/2026-12-23-mainline-issues/architect-scheme.md
// 推荐方案契约（本文件）：
// ①⑤ 各入口（首页/分类/搜索/继续看/追剧/记录）点播双组云播$$$m3u8
//    源，喂播放器的 uri 恒为 m3u8 组对应集，永不喂云播页。
// ①b 换源池预算 8s：池启动后 2s 不落失败、慢赢家（>2s）仍胜出、
//    全挂死池启动后 8s 落三按钮（返回可达、busy 不锁死）；hedge
//    到点不 abort 首波在途 attempt，首波迟到赢家仍胜出（全局槽 8
//    不变，下一波排队取槽后运行，不要求突破槽上限并发扇出）。
// ② keyboardDidHide 不关搜索：收键盘后结果保留；再按硬件返回才关
//    搜索回首页；提交程序收键盘同样不误关（保护基线）。
// ③ 搜索跨源补字段：代表条目 poster/year 取首个非空（先到无海报、
//    后到有海报不丢；年份空缺同名合并补年份不重复卡），播放身份
//    （cmsId/cmsSourceApi）保持首个命中源；区头计数同轮单调不回退
//    （渐进上屏 contributing 只增不减，已上屏海报不被后到无海报
//    代表冲掉；分拣注：原陈旧搜索缓存先显口径属 perf100x 一期，
//    主线不含该行为，用例已改同轮渐进等价覆盖），单源区头右「1 个结果 · 1 个源」
//    不显源名（2026-12-23 Lu 选方案 A 单行合并区头，见 search-head 文件）；
//    年份不一致同名不合并（保护基线）。
// ④ 方案 A（Lu 已确认）：unsupported/circuit 提示行都不显示、
//    内部跳过照常（零请求）；全覆盖见 search-head-20261223.test.tsx。
// 性能：deferred 门控+假时钟推进预算，无固定真实 sleep。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { BackHandler, Keyboard } from "react-native";
import App, { __setSearchDebounceMsForTest } from "../App";
import { setProxyBases, setSourceRoutes } from "../src/data";
import { installFetch, unwrapProxyUrl } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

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
    useVideoPlayer: jest.fn((_src: any, setup?: any) => {
      if (setup) setup(mockPlayer);
      return mockPlayer;
    }),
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

const jsonRes = (body: any, status = 200) => ({
  ok: status >= 200 && status < 300, status,
  json: async () => body, text: async () => JSON.stringify(body),
});
const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
};
const hangUntilAbort = (init?: any) =>
  new Promise((_res, rej) => {
    const sig = init?.signal;
    if (sig?.aborted) rej(Object.assign(new Error("aborted"), { name: "AbortError" }));
    else sig?.addEventListener?.("abort", () =>
      rej(Object.assign(new Error("aborted"), { name: "AbortError" })));
  });
/** 门控响应：放行前挂起，abort 先到则以 AbortError 拒绝（真实 fetch 形态） */
const gated = (gate: ReturnType<typeof deferred<any>>, init?: any) =>
  Promise.race([gate.promise, hangUntilAbort(init)]);

const cloudEps = (host: string, n = 3) =>
  Array.from({ length: n }, (_, i) => `第${i + 1}集$https://${host}/play/ep${i + 1}`).join("#");
const m3u8Eps = (host: string, n = 3) =>
  Array.from({ length: n }, (_, i) => `第${i + 1}集$https://${host}/${i + 1}/index.m3u8`).join("#");
const DUAL = `${cloudEps("yun.example.com")}$$$${m3u8Eps("cdn.example.com")}`;
const TITLE = "主线测试剧";
const dualVod = (id = 701, extra: any = {}) => ({
  vod_id: id, vod_name: TITLE, vod_pic: "https://img.example.com/p.jpg",
  type_name: "电视剧", vod_year: 2024, vod_actor: "张三", vod_content: "简介",
  vod_play_from: "hyyun$$$hym3u8", vod_play_url: DUAL, ...extra,
});
const m3u8Vod = (id: number, host: string, extra: any = {}) => ({
  vod_id: id, vod_name: TITLE, vod_pic: "https://img.example.com/p.jpg",
  type_name: "电视剧", vod_year: 2024, vod_actor: "张三", vod_content: "简介",
  vod_play_url: m3u8Eps(host), ...extra,
});

type Entry = { u: string; aborted: boolean };
let requested: Entry[] = [];
let rule: ((u: string, init?: any) => any) | null = null;
const hostOf = (u: string) => /https:\/\/([^/]+)\//.exec(u)?.[1] || "";
const mockFetch = jest.fn(async (url: string, init?: any) => {
  const u = unwrapProxyUrl(String(url));
  const entry: Entry = { u, aborted: false };
  requested.push(entry);
  const sig = init?.signal;
  if (sig?.aborted) entry.aborted = true;
  else sig?.addEventListener?.("abort", () => { entry.aborted = true; });
  if (rule) {
    const r = rule(u, init);
    if (r !== undefined) return r;
  }
  if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
  if (u.includes("wd=")) return jsonRes({ list: [] });
  if (u.includes("ids=")) return jsonRes({ list: [dualVod()] });
  if (u.includes("ac=list") || u.includes("ac=videolist")) {
    return jsonRes({ list: [dualVod()], class: [{ type_id: 2, type_name: "电视剧" }], pagecount: 1 });
  }
  if (u.endsWith(".m3u8")) return { ok: true, status: 200, json: async () => ({}), text: async () => "#EXTM3U\n#EXTINF:10,\nseg1.ts" };
  if (u.endsWith(".ts")) return { ok: true, status: 206, json: async () => ({}), text: async () => "\x47\x40\x00\x10segment" }; // CR-20261231 验可播：分片须非空 TS 字节，空体判 unknown
  return jsonRes({}, 404);
});

const src = (id: string, host: string, extra: any = {}) => ({
  id, name: `源${id}`, api: `https://${host}/api`, enabled: true, ...extra,
});
const histItem = {
  id: "cms-701", title: TITLE, poster: "https://img.example.com/p.jpg",
  category: "电视剧", progress: 40, currentEpisode: 2, episodes: 3, year: "2024",
  watchedAt: Date.now(), timeLeft: "", cmsId: "701",
  cmsSourceApi: "https://cms-a.example.com/api", cmsSourceName: "源A",
};
async function seed(opts: {
  sources?: any[]; history?: any[]; health?: any; extra?: Record<string, any>;
} = {}) {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-video-sources", JSON.stringify(opts.sources ?? [
    src("A", "cms-a.example.com", { isDefault: true }),
    src("B", "cms-b.example.com"),
    src("C", "cms-c.example.com"),
  ]));
  await AsyncStorage.setItem("luna-watch-history", JSON.stringify(opts.history ?? [histItem]));
  if (opts.health) await AsyncStorage.setItem("luna-source-health", JSON.stringify(opts.health));
  for (const [k, v] of Object.entries(opts.extra ?? {})) {
    await AsyncStorage.setItem(k, typeof v === "string" ? v : JSON.stringify(v));
  }
}

const backHandlers: Array<() => boolean> = [];
const keyboardHandlers = new Map<string, Array<(e?: any) => void>>();
const emitKeyboard = async (ev: string) => {
  await act(async () => { [...(keyboardHandlers.get(ev) || [])].forEach((cb) => cb({})); });
};
const pressBack = async () => {
  await act(async () => {
    for (let i = backHandlers.length - 1; i >= 0; i--) if (backHandlers[i]()) break;
  });
};

beforeEach(async () => {
  __setSearchDebounceMsForTest(0);
  requested = [];
  rule = null;
  await seed();
  installFetch(mockFetch as any);
  mockPlayer.replace.mockClear();
  backHandlers.length = 0;
  keyboardHandlers.clear();
  jest.spyOn(BackHandler, "addEventListener").mockImplementation((_ev: any, cb: any) => {
    backHandlers.push(cb);
    return { remove: () => { const i = backHandlers.indexOf(cb); if (i >= 0) backHandlers.splice(i, 1); } } as any;
  });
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
  setProxyBases("", "");
  setSourceRoutes({});
  jest.useRealTimers();
  jest.restoreAllMocks();
  await act(async () => { cleanup(); });
});

const useFake = () =>
  jest.useFakeTimers({
    doNotFake: ["requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
      "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime"] as any,
  });
const advance = async (ms: number) => {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  await act(async () => {});
};
const playedUri = (): string[] =>
  mockPlayer.replace.mock.calls.map((c: any[]) => String(c[0]?.uri || c[0] || ""));
const expectPlayedM3u8 = (ep: number) => {
  expect(playedUri().some((x) => x.includes(`cdn.example.com/${ep}/index.m3u8`))).toBe(true);
  expect(playedUri().some((x) => x.includes("yun.example.com"))).toBe(false);
};
const openSearch = async (u: any) => {
  await fireEvent.press(u.getByLabelText("搜索"));
  return u.getByLabelText(/搜索片名/);
};
// RNTL v14 无 UNSAFE_getAllByType：递归 container 收集 Image uri
const imageUris = (u: any): string[] => {
  const out: string[] = [];
  const walk = (node: any) => {
    if (!node || typeof node !== "object") return;
    if (typeof node.props?.source?.uri === "string") out.push(node.props.source.uri);
    (node.children || []).forEach(walk);
  };
  walk(u.container);
  return out;
};

describe("①⑤ 各入口取址一致：双组源喂播放器恒为 m3u8 组", () => {
  it("继续看：历史条目续播第2集取详情双组→m3u8 第2集", async () => {
    const u = await render(<App />);
    await waitFor(() => u.getByLabelText("继续播"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("继续播"));
    await waitFor(() => u.getByTestId("player-video-view"), { timeout: 6000 });
    expectPlayedM3u8(2);
  });

  it("首页：最新上映卡→详情→播放第1集→m3u8", async () => {
    await seed({ history: [] });
    const u = await render(<App />);
    await waitFor(() => u.getByLabelText(TITLE), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText(TITLE));
    await waitFor(() => u.getByText(/播放第1集/), { timeout: 6000 });
    await fireEvent.press(u.getByText(/播放第1集/));
    await waitFor(() => u.getByTestId("player-video-view"), { timeout: 6000 });
    expectPlayedM3u8(1);
  });

  it("分类：分类卡→详情→播放第1集→m3u8", async () => {
    await seed({ history: [] });
    const u = await render(<App />);
    await waitFor(() => u.getByLabelText("分类"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByLabelText(TITLE), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText(TITLE));
    await waitFor(() => u.getByText(/播放第1集/), { timeout: 6000 });
    await fireEvent.press(u.getByText(/播放第1集/));
    await waitFor(() => u.getByTestId("player-video-view"), { timeout: 6000 });
    expectPlayedM3u8(1);
  });

  it("搜索：结果卡→详情→播放第1集→m3u8", async () => {
    await seed({ history: [] });
    rule = (u) => (u.includes("wd=")
      ? jsonRes({ list: u.includes("cms-a") ? [dualVod()] : [] })
      : undefined);
    const u = await render(<App />);
    const input = await openSearch(u);
    await fireEvent.changeText(input, TITLE);
    // 搜索行标签为复合「片名 · 年份 · 类别…」，以 search-row 锚定
    await waitFor(() => u.getByTestId(/^search-row-/), { timeout: 6000 });
    await fireEvent.press(u.getByTestId(/^search-row-/));
    await waitFor(() => u.getByText(/播放第1集/), { timeout: 6000 });
    await fireEvent.press(u.getByText(/播放第1集/));
    await waitFor(() => u.getByTestId("player-video-view"), { timeout: 6000 });
    expectPlayedM3u8(1);
  });

  it("追剧：追剧卡有新集续播第3集→m3u8 第3集", async () => {
    // 第二批口径：快照未知首次查集只建基准不报更新；本例前提是真有新集，
    // 种子须带加入快照（加入时2集、现3集）才构成 hasUpdate
    await seed({ extra: { "luna-watchlist": [{ id: "cms-701", snapshotEpisodes: 2, addedAt: 1, sourceApi: "https://cms-a.example.com/api" }] } });
    const u = await render(<App />);
    await waitFor(() => u.getByTestId("bottom-tab-watchlist"), { timeout: 6000 });
    await fireEvent.press(u.getByTestId("bottom-tab-watchlist"));
    // 追剧行按钮具体化：已看第2集+有新集（共3集）→继续播第3集
    await waitFor(() => u.getByLabelText("继续播第 3 集"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("继续播第 3 集"));
    await waitFor(() => u.getByTestId("player-video-view"), { timeout: 6000 });
    expectPlayedM3u8(3);
  });

  it("记录：历史行续播第2集→m3u8 第2集", async () => {
    const u = await render(<App />);
    await waitFor(() => u.getByTestId("bottom-tab-watchlist"), { timeout: 6000 });
    await fireEvent.press(u.getByTestId("bottom-tab-watchlist"));
    await waitFor(() => u.getByTestId("hub-tab-history"), { timeout: 6000 });
    await fireEvent.press(u.getByTestId("hub-tab-history"));
    await waitFor(() => u.getByLabelText("续播"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("续播"));
    await waitFor(() => u.getByTestId("player-video-view"), { timeout: 6000 });
    expectPlayedM3u8(2);
  });
});

describe("①b 换源池预算 8s / hedge 不 abort 在途", () => {
  it("慢赢家：池启动 2s 后仍在取址，3.5s 回来的候选胜出开播", async () => {
    const aGate = deferred<any>();
    const bGate = deferred<any>();
    rule = (u, init) => {
      if (u.includes("cms-a") && u.includes("ids=")) return gated(aGate, init);
      if (u.includes("wd=")) {
        return u.includes("cms-b") ? gated(bGate, init) : jsonRes({ list: [] });
      }
      return undefined;
    };
    const u = await render(<App />);
    await waitFor(() => u.getByLabelText("继续播"), { timeout: 6000 });
    useFake();
    await act(async () => { fireEvent.press(u.getByLabelText("继续播")); });
    await advance(600); // 对冲到点，池启动
    await advance(2000); // 旧预算在此落失败
    expect(u.queryByTestId("player-skeleton-spinner")).toBeTruthy();
    expect(u.queryByLabelText("切换最快源")).toBeNull();
    await advance(1500); // 池已跑 3.5s
    await act(async () => { bGate.resolve(jsonRes({ list: [m3u8Vod(801, "b.com")] })); });
    await advance(50);
    expect(u.queryByTestId("player-video-view")).toBeTruthy();
    expect(playedUri().some((x) => x.includes("b.com/2/index.m3u8"))).toBe(true);
    aGate.resolve(jsonRes({ list: [] }));
  });

  it("全挂死：池启动后 8s 才落失败页 A（重试单钮+顶栏单返回），返回可达、busy 不锁死", async () => {
    rule = (u, init) => {
      if (u.includes("ids=") || u.includes("wd=")) return hangUntilAbort(init);
      return undefined;
    };
    const u = await render(<App />);
    await waitFor(() => u.getByLabelText("继续播"), { timeout: 6000 });
    useFake();
    await act(async () => { fireEvent.press(u.getByLabelText("继续播")); });
    await advance(600);
    await advance(7999);
    // loading 只转圈：无进度/取址文字、无失败钮
    expect(u.queryByTestId("player-skeleton-spinner")).toBeTruthy();
    expect(u.queryByText(/已查 \d+\/\d+ 个源|正在切换|正在从|源站较慢/)).toBeNull();
    expect(u.queryByLabelText("切换最快源")).toBeNull();
    expect(u.queryByLabelText("重试")).toBeNull();
    await advance(2);
    // 失败页 A：渐变重试单钮+顶栏单返回，无切换钮/提示词，控件全隐藏
    expect(u.getAllByLabelText("重试")).toHaveLength(1);
    expect(u.getAllByLabelText("返回")).toHaveLength(1);
    expect(u.queryByLabelText("切换最快源")).toBeNull();
    expect(u.queryByText(/当前源无法播放|源站响应超时|所有源均未找到|没有其他可用源/)).toBeNull();
    u.getByTestId("playback-failure-icon");
    u.getByTestId("playback-failure-retry");
    expect(u.queryByTestId("player-skeleton-controls")).toBeNull();
    expect(u.queryByTestId("player-skeleton-spinner")).toBeNull();
    await act(async () => { fireEvent.press(u.getByLabelText("返回")); });
    expect(u.queryByTestId("player-skeleton")).toBeNull();
  });

  it("hedge 到点不 abort 首波在途，首波迟到赢家仍胜出", async () => {
    const sources = [src("A", "cms-a.example.com", { isDefault: true }),
      ...Array.from({ length: 9 }, (_, i) => src(`P${i}`, `cms-p${i}.example.com`))];
    await seed({ sources });
    const aGate = deferred<any>();
    const poolGates = new Map<string, ReturnType<typeof deferred<any>>>();
    const gateFor = (h: string) => {
      if (!poolGates.has(h)) poolGates.set(h, deferred<any>());
      return poolGates.get(h)!;
    };
    rule = (u, init) => {
      if (u.includes("cms-a") && u.includes("ids=")) return gated(aGate, init);
      if (u.includes("wd=")) return gated(gateFor(hostOf(u)), init);
      return undefined;
    };
    const u = await render(<App />);
    await waitFor(() => u.getByLabelText("继续播"), { timeout: 6000 });
    requested = [];
    useFake();
    await act(async () => { fireEvent.press(u.getByLabelText("继续播")); });
    await advance(600); // 池启动，首波 8 个 attempt 在途
    const firstWave = requested.filter((e) => e.u.includes("wd="));
    expect(firstWave.length).toBeGreaterThan(0);
    await advance(1100); // 越过 hedge 上限 1000ms
    // hedge 只作下一波节拍，不得 abort 首波在途 attempt
    expect(firstWave.filter((e) => e.aborted)).toEqual([]);
    expect(u.queryByTestId("player-skeleton-spinner")).toBeTruthy();
    // 首波候选迟到命中仍胜出（未被 hedge 误杀）
    const winnerHost = hostOf(firstWave[0].u);
    await act(async () => {
      gateFor(winnerHost).resolve(jsonRes({ list: [m3u8Vod(801, "win.com")] }));
    });
    await advance(50);
    expect(u.queryByTestId("player-video-view")).toBeTruthy();
    expect(playedUri().some((x) => x.includes("win.com/2/index.m3u8"))).toBe(true);
    aGate.resolve(jsonRes({ list: [] }));
    poolGates.forEach((g) => g.resolve(jsonRes({ list: [] })));
  });

  it("异常：池候选全空结果快速落失败页 A 不转圈（保护基线）", async () => {
    rule = (u) => {
      if (u.includes("ids=")) return jsonRes({ list: [] });
      if (u.includes("wd=")) return jsonRes({ list: [] });
      return undefined;
    };
    const u = await render(<App />);
    await waitFor(() => u.getByLabelText("继续播"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("继续播"));
    await waitFor(() => u.getByLabelText("重试"), { timeout: 6000 });
    expect(u.queryByTestId("player-skeleton-spinner")).toBeNull();
    expect(u.getAllByLabelText("重试")).toHaveLength(1);
    expect(u.getAllByLabelText("返回")).toHaveLength(1);
    expect(u.queryByLabelText("切换最快源")).toBeNull();
    expect(u.queryByText(/当前源无法播放|源站响应超时|所有源均未找到|没有其他可用源/)).toBeNull();
    u.getByTestId("playback-failure-icon");
    expect(u.queryByTestId("player-skeleton-controls")).toBeNull();
  });
});

describe("② 收键盘不退搜索", () => {
  const searchWithResult = async () => {
    await seed({ history: [] });
    rule = (u) => (u.includes("wd=")
      ? jsonRes({ list: u.includes("cms-a") ? [dualVod()] : [] })
      : undefined);
    const u = await render(<App />);
    const input = await openSearch(u);
    await fireEvent.changeText(input, TITLE);
    await waitFor(() => u.getByTestId(/^search-row-/), { timeout: 6000 });
    return u;
  };

  it("出结果后 keyboardDidHide（收键盘按钮）：页面与结果保留", async () => {
    const u = await searchWithResult();
    await emitKeyboard("keyboardDidShow");
    await emitKeyboard("keyboardDidHide");
    expect(u.queryByLabelText(/搜索片名/)).toBeTruthy();
    expect(u.queryByTestId(/^search-row-/)).toBeTruthy(); // 结果行保留
  });

  it("收键盘后再按硬件返回：关搜索回首页（分层保护基线）", async () => {
    const u = await searchWithResult();
    await emitKeyboard("keyboardDidShow");
    await emitKeyboard("keyboardDidHide");
    expect(u.queryByLabelText(/搜索片名/)).toBeTruthy();
    await pressBack();
    await waitFor(() => expect(u.queryByLabelText(/搜索片名/)).toBeNull(), { timeout: 3000 });
    expect(u.getByTestId("bottom-tab-home").props.accessibilityState?.selected).toBe(true);
  });

  it("提交搜索程序收键盘不误关（保护基线）", async () => {
    const u = await searchWithResult();
    await emitKeyboard("keyboardDidShow");
    await fireEvent(u.getByLabelText(/搜索片名/), "submitEditing");
    await emitKeyboard("keyboardDidHide");
    expect(u.queryByLabelText(/搜索片名/)).toBeTruthy();
    expect(u.queryByTestId(/^search-row-/)).toBeTruthy(); // 结果行保留
  });
});

describe("③ 搜索跨源补字段 / 合并单行零计数", () => {
  it("先到源无海报无年份、后到源有海报有年份：合并补全不重复卡", async () => {
    await seed({ history: [] });
    const bGate = deferred<any>();
    rule = (u, init) => {
      if (!u.includes("wd=")) return undefined;
      if (u.includes("cms-a")) {
        return jsonRes({ list: [dualVod(701, { vod_pic: "", vod_year: 0 })] });
      }
      if (u.includes("cms-b")) return gated(bGate, init);
      return jsonRes({ list: [] });
    };
    const u = await render(<App />);
    const input = await openSearch(u);
    await fireEvent.changeText(input, TITLE);
    // 先到无年份代表上屏（容忍同名多卡过渡）；合并补年份后单卡
    await waitFor(() => expect(u.getAllByTestId(/^search-row-/).length).toBeGreaterThan(0),
      { timeout: 6000 });
    await act(async () => {
      bGate.resolve(jsonRes({ list: [dualVod(801, { vod_pic: "https://img.example.com/b-poster.jpg" })] }));
    });
    await waitFor(() => expect(imageUris(u).some((x) => x.includes("b-poster.jpg"))).toBe(true),
      { timeout: 6000 });
    // 同名合并为一行、年份补全；零计数，副行年份·类别
    expect(u.getAllByTestId(/^search-row-/)).toHaveLength(1);
    expect(u.getByText(/2024 ·/)).toBeTruthy();
    expect(u.queryByText(/\d+ 个结果/)).toBeNull();
    expect(u.queryByText(/个源/)).toBeNull();
    expect(u.queryByText(/源站结果/)).toBeNull();
  });

  it("单源命中零计数不显源名/源数", async () => {
    await seed({ history: [] });
    rule = (u) => (u.includes("wd=")
      ? jsonRes({ list: u.includes("cms-a") ? [dualVod()] : [] })
      : undefined);
    const u = await render(<App />);
    const input = await openSearch(u);
    await fireEvent.changeText(input, TITLE);
    await waitFor(() => u.getByTestId(/^search-row-/), { timeout: 6000 });
    expect(u.queryByText(/\d+ 个结果|个源/)).toBeNull();
    expect(u.queryByText(/源站结果/)).toBeNull();
  });

  it("先到源有海报、后到源无海报同名合并：已上屏海报不丢", async () => {
    // 分拣注（2026-12-23 主线/perf 分离）：原用例靠 perf100x 搜索
    // 陈旧缓存先显（luna-search-cache）造「已上屏 2 源+海报、刷新
    // 1 源无海报」；主线无搜索缓存，③的等价可观测面是同轮渐进：
    // 先到代表的海报不得被后到无海报代表冲掉，区头 contributing
    // 只增不减、落定不回退不跳源名。
    await seed({ history: [] });
    const bGate = deferred<any>();
    rule = (u, init) => {
      if (!u.includes("wd=")) return undefined;
      if (u.includes("cms-a")) {
        return jsonRes({ list: [dualVod(701, { vod_pic: "https://img.example.com/a-poster.jpg" })] });
      }
      if (u.includes("cms-b")) return gated(bGate, init);
      return jsonRes({ list: [] });
    };
    const u = await render(<App />);
    const input = await openSearch(u);
    await fireEvent.changeText(input, TITLE);
    // A 先到上屏：海报在位（B 被门控，计数尚未含 B）
    await waitFor(() => expect(imageUris(u).some((x) => x.includes("a-poster.jpg"))).toBe(true),
      { timeout: 6000 });
    await act(async () => {
      bGate.resolve(jsonRes({ list: [dualVod(801, { vod_pic: "" })] }));
    });
    // B 无海报后到合并：单行、海报不丢、零计数
    await act(async () => {});
    await waitFor(() => expect(u.getAllByTestId(/^search-row-/)).toHaveLength(1), { timeout: 6000 });
    expect(u.queryByText(/\d+ 个结果/)).toBeNull();
    expect(imageUris(u).some((x) => x.includes("a-poster.jpg"))).toBe(true);
    expect(u.getByText(/2024 ·/)).toBeTruthy();
    expect(u.queryByText(/个源/)).toBeNull();
  });

  it("异常：年份不一致同名不合并（两行，保护基线）", async () => {
    await seed({ history: [] });
    rule = (u) => {
      if (!u.includes("wd=")) return undefined;
      if (u.includes("cms-a")) return jsonRes({ list: [dualVod(701)] });
      if (u.includes("cms-b")) return jsonRes({ list: [dualVod(801, { vod_year: 1999 })] });
      return jsonRes({ list: [] });
    };
    const u = await render(<App />);
    const input = await openSearch(u);
    await fireEvent.changeText(input, TITLE);
    await waitFor(() => expect(u.getAllByTestId(/^search-row-/)).toHaveLength(2), { timeout: 6000 });
    expect(u.queryByText(/\d+ 个结果/)).toBeNull(); // 零计数
    expect(u.queryByText(/个源/)).toBeNull();
  });
});

describe("④ 方案 A：unsupported 提示行不显示", () => {
  it("已标定不支持搜索源被跳过且零请求，提示行不渲染，结果照常", async () => {
    await seed({
      history: [],
      health: {
        "https://cms-b.example.com/api": {
          fails: 1, lastMs: 100, lastOkAt: Date.now(), unsupportedSearch: true,
        },
      },
    });
    rule = (u) => (u.includes("wd=")
      ? jsonRes({ list: u.includes("cms-a") ? [dualVod()] : [] })
      : undefined);
    const u = await render(<App />);
    const input = await openSearch(u);
    requested = [];
    await fireEvent.changeText(input, TITLE);
    await waitFor(() => u.getByTestId(/^search-row-/), { timeout: 6000 });
    expect(u.queryByText(/已跳过 \d+ 个不支持搜索的源/)).toBeNull();
    // 内部跳过照常：不支持源零搜索请求
    expect(requested.filter((e) => e.u.includes("cms-b") && e.u.includes("wd="))).toEqual([]);
  });
});
