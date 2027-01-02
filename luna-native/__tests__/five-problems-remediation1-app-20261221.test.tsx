// QA 整改第1轮（2026-12-21 五问题批·审查 Medium M1–M4，App 集成层）
// M1 播放器报错自动切源须走 resolver 换源池（排除当前源、池内竞速），
//   不得只靠探活选单个最快源：探活流层全失败时池仍须按名查源胜出。
// M2 健康账口径统一（与搜索/豆瓣查源一致）：接口请求成功即记 ok
//   （无此片/目标集缺失是内容缺失，不记源失败、不清不掉 fails）；
//   当前源详情成功但无目标集、池内搜索成功无命中同口径。
// M3 父签聚合：无子签候选（平铺表、父签仅直挂 1–2 条）不得抢胜
//   有子签候选的聚合结果；有子签候选落定后以聚合页上屏。
// M4 缓存地址缺目标集（episodeUrls 只有第1集、续播第2集）须进
//   resolver 取址，不得直开播放器拿第1集 videoUrl 冒充/空流。
// 性能：deferred 门控+假时钟，条件等待，无固定真实 sleep。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App from "../App";
import { setProxyBases, setSourceRoutes } from "../src/data";
import { installFetch, unwrapProxyUrl } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const mockListeners: Record<string, Array<(p: any) => void>> = {};
const mockPlayer: any = {
  currentTime: 0, duration: 100, bufferedPosition: 0, volume: 1, muted: false,
  playbackRate: 1, loop: false, maxResolution: null, subtitleTrack: null,
  availableVideoTracks: [], availableSubtitleTracks: [],
  play: jest.fn(), pause: jest.fn(), replace: jest.fn(), replay: jest.fn(),
  seekBy: jest.fn(),
  addListener: jest.fn((ev: string, cb: (p: any) => void) => {
    (mockListeners[ev] ||= []).push(cb);
    return { remove: jest.fn() };
  }),
};
const emit = async (ev: string, payload?: any) => {
  await act(async () => { (mockListeners[ev] || []).forEach((cb) => cb(payload)); });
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
  json: async () => body, text: async () => "",
});
const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: any) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const eps = (host: string, n = 3) =>
  Array.from({ length: n }, (_, i) => `第${i + 1}集$https://${host}/${i + 1}.m3u8`).join("#");
const TITLE = "整改测试剧";
const vod = (id: number, name: string, host: string, extra: any = {}) => ({
  vod_id: id, vod_name: name, vod_pic: `https://img.example.com/${id}.jpg`,
  type_name: "电视剧", vod_year: 2024, vod_actor: "张三", vod_content: "简介",
  vod_play_url: eps(host), ...extra,
});
const vodA = vod(701, TITLE, "a.com");
const vodB = vod(801, TITLE, "b.com");
const vodC = vod(901, TITLE, "c.com");
const homeVod = vod(702, "普通片", "a.com");
const parentClasses = [
  { type_id: 20, type_name: "电影", type_pid: 0 },
  { type_id: 21, type_name: "动作片", type_pid: 20 },
  { type_id: 22, type_name: "喜剧片", type_pid: 20 },
  { type_id: 30, type_name: "电视剧", type_pid: 0 },
];

let aMode: "gate" | "fail" | "ok" = "ok";
let aGate = deferred<any>();
let searchRule: ((host: string, u: string, init?: any) => any) | null = null;
let categoryRule: ((u: string, init?: any) => any) | null = null;
let requested: string[] = [];
const hostOf = (u: string) => /https:\/\/([^/]+)\//.exec(u)?.[1] || "";

const mockFetch = jest.fn(async (url: string, init?: any) => {
  const u = unwrapProxyUrl(String(url));
  requested.push(u);
  if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
  if (categoryRule) {
    const r = categoryRule(u, init);
    if (r !== undefined) return r;
  }
  // 2026-12-31 验可播：A（初始）/C（池赢家）清单可达判可播，B 流 404 实证不可播
  if (u.endsWith(".m3u8")) return u.includes("b.com/")
    ? { ok: false, status: 404, json: async () => ({}), text: async () => "" }
    : { ok: true, status: 200, headers: { get: () => "application/vnd.apple.mpegurl" }, json: async () => ({}), text: async () => "#EXTM3U\n#EXTINF:6,\nseg1.ts\n" };
  if (u.endsWith(".ts")) return { ok: true, status: 206, json: async () => ({}), text: async () => "" };
  if (u.includes("cms-a.example.com") && u.includes("ids=701")) {
    if (aMode === "gate") return aGate.promise;
    if (aMode === "fail") return jsonRes({ list: [] });
    return jsonRes({ list: [vodA] });
  }
  if (u.includes("wd=")) {
    const host = hostOf(u);
    if (searchRule) return searchRule(host, u, init);
    if (host === "cms-b.example.com") return jsonRes({ list: [vodB] });
    if (host === "cms-c.example.com") return jsonRes({ list: [vodC] });
    return jsonRes({ list: [vodA] });
  }
  if (u.includes("ids=")) {
    const host = hostOf(u).replace("cms-", "").replace(".example.com", "");
    return jsonRes({ list: [vod(801, TITLE, `${host}.com`)] });
  }
  if (u.includes("ac=list") || u.includes("ac=videolist")) {
    return jsonRes({ list: [homeVod], class: parentClasses, pagecount: 1 });
  }
  return jsonRes({}, 404);
});

const src = (id: string, host: string, extra: any = {}) => ({
  id, name: `源${id}`, api: `https://${host}/api`, enabled: true, ...extra,
});
const histItem = {
  id: "cms-701", title: TITLE, poster: "https://img.example.com/701.jpg",
  category: "电视剧", progress: 40, currentEpisode: 2, episodes: 3, year: "2024",
  watchedAt: Date.now(), timeLeft: "", cmsId: "701",
  cmsSourceApi: "https://cms-a.example.com/api", cmsSourceName: "源A",
};
async function seed(opts: { sources?: any[]; history?: any[]; health?: any } = {}) {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-feedback-enabled", "1");
  await AsyncStorage.setItem(
    "luna-video-sources",
    JSON.stringify(opts.sources ?? [
      src("A", "cms-a.example.com", { isDefault: true }),
      src("B", "cms-b.example.com"),
      src("C", "cms-c.example.com"),
    ]),
  );
  await AsyncStorage.setItem("luna-watch-history", JSON.stringify(opts.history ?? [histItem]));
  if (opts.health) await AsyncStorage.setItem("luna-source-health", JSON.stringify(opts.health));
}

beforeEach(async () => {
  aMode = "ok";
  aGate = deferred<any>();
  searchRule = null;
  categoryRule = null;
  requested = [];
  await seed();
  installFetch(mockFetch as any);
  mockPlayer.replace.mockClear();
  mockPlayer.play.mockClear();
  Object.keys(mockListeners).forEach((k) => delete mockListeners[k]);
});
afterEach(async () => {
  try { aGate.resolve(jsonRes({ list: [] })); } catch {}
  setProxyBases("", "");
  setSourceRoutes({});
  jest.useRealTimers();
  await act(async () => { cleanup(); });
});

const renderHome = async () => {
  const u = await render(<App />);
  await waitFor(() => u.getByLabelText("继续播"), { timeout: 6000 });
  return u;
};
const playedUri = (): string[] =>
  mockPlayer.replace.mock.calls.map((c: any[]) => String(c[0]?.uri || c[0] || ""));
const useFake = () =>
  jest.useFakeTimers({
    doNotFake: [
      "requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
      "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime",
    ] as any,
  });
const advance = async (ms: number) => {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  await act(async () => {});
};

describe("M1 自动切源走换源池", () => {
  it("播放报错且探活流层全失败：池按名查 B/C 两源，C 胜出续播第2集", async () => {
    // 探活 B 命中但流 404 → streamfail；C 流可播。池搜索仍须按名查 B/C（验可播不替代池竞速）；
    // 池搜索（ac=list&wd）B 无此片、C 有此片。只靠探活选单源则永不切。
    searchRule = (host, u) => {
      if (u.includes("ac=list")) {
        return host === "cms-c.example.com" ? jsonRes({ list: [vodC] }) : jsonRes({ list: [] });
      }
      if (host === "cms-b.example.com") return jsonRes({ list: [vodB] });
      if (host === "cms-c.example.com") return jsonRes({ list: [vodC] });
      return jsonRes({ list: [vodA] });
    };
    const u = await renderHome();
    await fireEvent.press(u.getByLabelText("继续播"));
    await waitFor(() => u.getByTestId("player-video-view"), { timeout: 6000 });
    expect(playedUri().some((x) => x.includes("a.com/2.m3u8"))).toBe(true);
    requested = [];
    await emit("statusChange", { status: "error" });
    await waitFor(
      () => expect(playedUri().some((x) => x.includes("c.com/2.m3u8"))).toBe(true),
      { timeout: 4000 },
    );
    const poolHosts = requested
      .filter((x) => x.includes("ac=list") && x.includes("wd="))
      .map(hostOf);
    expect(poolHosts).toContain("cms-b.example.com");
    expect(poolHosts).toContain("cms-c.example.com");
    expect(poolHosts).not.toContain("cms-a.example.com");
  });
});

describe("M2 健康账口径统一", () => {
  it("搜索接口成功无命中记 ok 清 fails；详情空回不记 Ok（整改 M4）", async () => {
    const now = Date.now();
    const stale = { fails: 1, lastMs: 100, lastFailAt: now, lastOkAt: 1 };
    await seed({
      health: {
        "https://cms-a.example.com/api": { ...stale },
        "https://cms-b.example.com/api": { ...stale },
        "https://cms-c.example.com/api": { ...stale },
      },
    });
    aMode = "fail"; // 当前源详情接口成功、list 为空（无目标集）
    searchRule = (host) => {
      if (host === "cms-b.example.com") return jsonRes({ list: [] }); // 搜索成功无命中
      if (host === "cms-c.example.com")
        return jsonRes({ list: [vod(901, TITLE, "c.com", { vod_play_url: eps("c.com", 1) })] }); // 有片缺第2集
      return jsonRes({ list: [] });
    };
    const u = await renderHome();
    useFake();
    await act(async () => { fireEvent.press(u.getByLabelText("继续播")); });
    await advance(200);
    u.getByLabelText("重试"); // 全池无可播落失败三按钮
    await advance(1000); // 健康账落盘防抖
    const health = JSON.parse((await AsyncStorage.getItem("luna-source-health")) || "{}");
    // 整改 M4：当前源详情空回不记接口成功清 fails（lastOkAt
    // 可由首页竞速更新，只认 fails 未被详情空回清零）
    expect(health["https://cms-a.example.com/api"]?.fails).toBe(1);
    for (const api of [
      "https://cms-b.example.com/api",
      "https://cms-c.example.com/api",
    ]) {
      expect(health[api]?.fails).toBe(0);
      expect(health[api]?.lastOkAt).toBeGreaterThan(1);
    }
  });
});

describe("M3 无子签候选不抢胜", () => {
  it("平铺源父签直挂2条先回、有子签源聚合后回：最终聚合页上屏", async () => {
    const childGate = deferred<any>();
    const flatClasses = [
      { type_id: 20, type_name: "电影", type_pid: 0 },
      { type_id: 30, type_name: "电视剧", type_pid: 0 },
    ];
    const catVod = (id: number, name: string) => vod(id, name, "a.com", { type_name: "电影" });
    const tOf = (u: string) => /[?&]t=(\d+)/.exec(u)?.[1] ?? null;
    await seed({
      sources: [
        src("A", "cms-a.example.com", { isDefault: true }),
        src("B", "cms-b.example.com"),
      ],
      history: [],
    });
    categoryRule = (u) => {
      const host = hostOf(u);
      if (u.includes("ac=list") && !u.includes("wd=")) {
        return jsonRes({
          list: [homeVod],
          class: host === "cms-b.example.com" ? flatClasses : parentClasses,
          pagecount: 1,
        });
      }
      if (u.includes("ac=videolist") && tOf(u)) {
        if (host === "cms-b.example.com" && tOf(u) === "20")
          return jsonRes({ list: [catVod(2001, "平铺父签片1"), catVod(2002, "平铺父签片2")], pagecount: 1 });
        if (host === "cms-a.example.com" && tOf(u) === "21")
          return childGate.promise.then(() =>
            jsonRes({ list: Array.from({ length: 12 }, (_, i) => catVod(2100 + i, `动作片${i}`)), pagecount: 1 }));
        if (host === "cms-a.example.com" && tOf(u) === "22")
          return childGate.promise.then(() =>
            jsonRes({ list: Array.from({ length: 12 }, (_, i) => catVod(2200 + i, `喜剧片${i}`)), pagecount: 1 }));
        return jsonRes({ list: [], pagecount: 1 });
      }
      if (u.includes("ac=videolist")) return jsonRes({ list: [homeVod], pagecount: 1 });
      return undefined;
    };
    const u = await render(<App />);
    await waitFor(() => u.getByLabelText("分类"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByLabelText("电影"), { timeout: 6000 });
    requested = [];
    await fireEvent.press(u.getByLabelText("电影"));
    // 平铺源先回 2 条（抢胜即 abort 有子签源），再放行聚合子签
    await waitFor(
      () => expect(requested.some((x) => x.includes("cms-b.example.com") && tOf(x) === "20")).toBe(true),
      { timeout: 6000 },
    );
    await act(async () => {});
    await act(async () => { childGate.resolve(null); });
    const titles = (): string[] => {
      const found: any[] = [];
      const walk = (n: any) => {
        if (!n || typeof n !== "object") return;
        if (Array.isArray(n.props?.data) && typeof n.props?.onEndReached === "function") found.push(n);
        (n.children || []).forEach(walk);
      };
      walk(u.container);
      for (const l of found) {
        const data = l.props.data || [];
        if (data.length && data.some((d: any) => /片/.test(String(d.title || ""))))
          return data.map((d: any) => String(d.title));
      }
      return [];
    };
    await waitFor(() => expect(titles().length).toBeGreaterThanOrEqual(20), { timeout: 4000 });
    expect(titles()).toContain("动作片0");
    expect(titles()).not.toContain("平铺父签片1");
  });
});

describe("M4 缓存缺集进 resolver", () => {
  it("episodeUrls 只有第1集、续播第2集：取详情补址播第2集，不拿第1集冒充", async () => {
    await seed({
      history: [{
        ...histItem,
        episodeUrls: ["https://a.com/1.m3u8"],
        videoUrl: "https://a.com/1.m3u8",
      }],
    });
    aMode = "ok";
    const u = await renderHome();
    requested = [];
    await fireEvent.press(u.getByLabelText("继续播"));
    await waitFor(
      () => expect(playedUri().some((x) => x.includes("a.com/2.m3u8"))).toBe(true),
      { timeout: 4000 },
    );
    expect(requested.some((x) => x.includes("cms-a.example.com") && x.includes("ids=701"))).toBe(true);
    expect(playedUri().some((x) => x.includes("a.com/1.m3u8"))).toBe(false);
  });
});
