// QA 用例先行（2026-12-26，UI 终验 M1 残留 + 审查 Low5，只改
// 测试不改业务代码，修前红）。
// M1 竖屏慢缓冲 pill 横压中心暂停钮：竖屏慢态 pill 只留「切换
//   资源」钮，去掉「正在缓冲…/网络较慢，可尝试换源」文字（横屏
//   可保留，不在此断言）；切换钮加 accessibilityRole=button +
//   accessibilityLabel=切换资源；pill 不压中心钮区（估算右缘在
//   中心钮左缘左侧，或整体落在中心钮上下之外）；中心暂停仍可点、
//   切换钮点按打开资源抽屉。
// L1 switch-fastest/retry 池也按新鲜 streamMs 排（现行仅
//   auto-switch 排序）：retry 池行为面断言请求发出序；
//   switch-fastest 失败页 A 已无入口（UI 不可达），以池排序门控
//   静态守卫断言（门控须含 switch-fastest 或无 mode 门控无条件
//   排序，抽 helper 无条件调用亦可过）。
// L2 陈旧 hit 不复用手动换源、抽屉不显陈旧 ms：探活超 10 分钟
//   后手动选源须重新 wd 搜索该源，不得拿陈旧 hit 直接 ids 取
//   详情；SourcesSheetBody 陈旧/未来 probedAt 不显 ms，新鲜照显。
// L3 非有限 probedAt/streamMs：probedAt=NaN/±Infinity 不新鲜
//   （无 probedAt 存量兼容仍新鲜）；streamMs 非有限 cost 兜底
//   ms，ms 亦非有限则不胜有限候选。
// L4 Detail 摘要最快用 streamMs 口径（缺失/非有限以 ms 兜底），
//   不再用总 ms 最小值。
// L5 worker 非 fetch 异常不提前落态：豆瓣查源 worker 后处理
//   （mapCmsVod 读畸形字段）抛错时，不得 Promise.all 先 reject
//   就落搜索，须等其余在途源落定，迟到精确命中仍进详情。
// 性能/CI：deferred gate + 假时钟，条件等待，无固定真实 sleep。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Dimensions, StyleSheet } from "react-native";
import App, { __setDoubanDeadlineMsForTest, __setSearchDebounceMsForTest } from "../App";
import { setProxyBases } from "../src/data";
import { DetailPage } from "../src/Detail";
import { fastestOtherSource, isProbeFresh } from "../src/probe";
import { SourcesSheetBody } from "../src/SourcesSheet";
import {
  PlayerPage,
  __setBufferSwitchMsForTest,
  __setFirstFrameSwitchMsForTest,
  __setSlowBufferMsForTest,
} from "../src/Player";
import { resolveLang, tr, trf } from "../src/i18n";
import { unwrapProxyUrl } from "./mock-fetch";

// 无 @types/node：fs/path/__dirname 用 declare+require（同既有套件先例），
// 不为单个静态守卫用例引入 Node 类型依赖
declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// ---- expo-video mock（同 review-remediation2）----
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
const emit = async (ev: string, payload?: any) => {
  await act(async () => {
    (mockListeners[ev] || []).forEach((cb) => cb(payload));
  });
};

const res = (body: any, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
});
const textRes = (text: string, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => ({}),
  text: async () => text,
});
let vodSeq = 12000;
const vod = (name: string, extra: any = {}) => ({
  vod_id: extra.vod_id ?? ++vodSeq, vod_name: name, vod_pic: "",
  type_name: "电视剧", vod_year: 2024, vod_hits: 10,
  vod_play_url: "第1集$https://a.com/1.m3u8", ...extra,
});
const related = (wd: string) => vod(`无关条目${++vodSeq}`, { vod_actor: wd });
const api = (n: number) => `https://s${n}.example.com/api`;
const src = (n: number, extra: any = {}) => ({ id: `s${n}`, name: `源${n}`, api: api(n), enabled: true, ...extra });
const ORIG = "家族计划 第二季";
const STRIP = "家族计划";

let requested: string[] = [];
let rule: (u: string, init?: any) => any = () => res({ list: [], class: [] });
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: any) => void;
  const promise = new Promise<T>((r, j) => { resolve = r; reject = j; });
  return { promise, resolve, reject };
}
type Gate = ReturnType<typeof deferred<any>> & { key: string; done: boolean };
const gates: Gate[] = [];
const gate = (key: string) => {
  const g = deferred<any>() as Gate;
  g.key = key;
  g.done = false;
  gates.push(g);
  return g.promise;
};
const resolveGate = (g: Gate, v: any) => { if (!g.done) { g.done = true; g.resolve(v); } };
const mockFetch = jest.fn(async (url: string, init?: any) => {
  const u = unwrapProxyUrl(url);
  requested.push(u);
  return rule(u, init);
});

const origGetItem = AsyncStorage.getItem.bind(AsyncStorage);
async function seed(sources: any[], extra: Record<string, any> = {}) {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-video-sources", JSON.stringify(sources));
  await AsyncStorage.setItem(
    "luna-recommend-settings",
    JSON.stringify({ recommendOn: false, adultFilter: true, hideAdultSource: false }),
  );
  for (const [k, v] of Object.entries(extra)) {
    await AsyncStorage.setItem(k, typeof v === "string" ? v : JSON.stringify(v));
  }
}
const wdOf = (u: string) => decodeURIComponent(/wd=([^&]+)/.exec(u)?.[1] || "");
const wdSourceOf = (u: string) => Number(/s(\d+)\.example/.exec(u)?.[1]);
const gateFor = (n: number, wd: string) =>
  gates.find((g) => !g.done && wdSourceOf(g.key) === n && wdOf(g.key) === wd);
const cmsBase = (latestOk: boolean) => (u: string) => {
  if (u.includes("ids=")) return res({ list: [vod("详情条目")] });
  if (!latestOk) throw new TypeError("Network request failed");
  return res({ list: [vod("首页最新片")], class: [] });
};
const subjects = (title: string, year = 2024) =>
  res({ subjects: [{ id: "d1", title, cover: "", url: "https://movie.douban.com/subject/1", year }] });
async function renderHome(title: string) {
  const u = await render(<App />);
  await waitFor(() => u.getByText(title), { timeout: 6000 });
  return u;
}
const useFake = () =>
  jest.useFakeTimers({
    doNotFake: [
      "requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
      "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime",
    ] as any,
  });
const flushMicrotasks = async (rounds = 10) => {
  for (let i = 0; i < rounds; i++) {
    await act(async () => { await Promise.resolve(); });
  }
};
const advance = async (ms: number) => {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  await flushMicrotasks();
};
const actFire = async (fn: () => any) => { await act(async () => { await fn(); }); };

const flat = (n: any): any => StyleSheet.flatten(n?.props?.style) || {};
const subtree = (root: any): any[] => {
  const out: any[] = [];
  const walk = (n: any) => {
    if (!n || typeof n !== "object") return;
    out.push(n);
    (n.children || []).forEach(walk);
  };
  walk(root);
  return out;
};

// ---- PlayerPage 组件级渲染（同 review-remediation2）----
const renderPlayer = async (opts: { sources?: any[]; probes?: any } = {}) => {
  const sources = opts.sources || [
    { id: "s1", name: "源A", api: "https://cms-a.example.com/api", enabled: true, isDefault: true },
    { id: "s2", name: "源B", api: "https://cms-b.example.com/api", enabled: true },
  ];
  const onAutoSwitch: any = jest.fn();
  const showToast: any = jest.fn();
  const probe: any = jest.fn();
  const item = {
    id: "cms-601", cmsId: "601", title: "播放测试剧", poster: "",
    category: "电视剧", year: "2024", episodes: 3,
    cmsSourceApi: sources[0].api, cmsSourceName: sources[0].name,
    episodeUrls: [1, 2, 3].map((n) => `https://a.com/${n}.m3u8`),
  };
  const utils: any = await render(
    <PlayerPage
      {...({
        item,
        launchTick: 0,
        selectedEpisode: 1,
        setSelectedEpisode: () => {},
        lang: "zh-CN",
        t: (k: string) => tr("zh-CN" as any, k),
        tf: (k: string, v: any) => trf("zh-CN" as any, k, v),
        prefs: { autoPlay: false, loopSingle: false, quality: "AUTO", speed: 1, subtitles: false, subtitleUrl: "" },
        setQuality: () => {},
        setSpeed: () => {},
        setAspect: () => {},
        videoSources: sources,
        adultFilter: true,
        hideAdultSource: false,
        probes: opts.probes || { s2: { status: "ok", ms: 10, streamMs: 10, probedAt: Date.now() } },
        probe,
        resumePosition: 0,
        related: [],
        onClose: () => {},
        onSwitchSource: () => {},
        onAutoSwitch,
        onProgress: () => {},
        onEndedMark: () => {},
        onEpisodePlayed: () => {},
        onOpenRelated: () => {},
        onGestureHintShown: () => {},
        showToast,
      } as any)}
    />,
  );
  await flushMicrotasks();
  return { utils, onAutoSwitch, showToast, probe };
};

beforeEach(() => {
  Dimensions.set({
    window: { width: 390, height: 844, scale: 2, fontScale: 1 },
    screen: { width: 390, height: 844, scale: 2, fontScale: 1 },
  } as any);
  __setSearchDebounceMsForTest(0);
  requested = [];
  gates.length = 0;
  rule = (u) => (u.includes("search_subjects") ? res({ subjects: [] }) : cmsBase(true)(u));
  setProxyBases("", "");
  (globalThis as any).fetch = mockFetch;
  mockFetch.mockClear();
  mockPlayer.pause.mockClear();
  mockPlayer.play.mockClear();
  Object.keys(mockListeners).forEach((k) => delete mockListeners[k]);
  mockPlayer.currentTime = 0;
  mockPlayer.duration = 100;
});
afterEach(async () => {
  (AsyncStorage as any).getItem = origGetItem;
  rule = (u) => (u.includes("search_subjects") ? res({ subjects: [] }) : cmsBase(true)(u));
  for (let i = 0; i < 8; i++) {
    gates.forEach((g) => resolveGate(g, res({ list: [] })));
    await act(async () => {});
    if (gates.every((g) => g.done)) break;
  }
  await act(async () => { cleanup(); });
  jest.clearAllTimers();
  jest.useRealTimers();
  __setSearchDebounceMsForTest(500);
  __setDoubanDeadlineMsForTest(null);
  __setFirstFrameSwitchMsForTest(8000);
  __setBufferSwitchMsForTest(15000);
  __setSlowBufferMsForTest(8000);
  setProxyBases("", "");
});

// ================= M1 竖屏慢缓冲 pill 只留切换钮 =================
describe("M1 竖屏慢态移源卡不压中心暂停（方案C新口径）", () => {
  const renderSlowPortrait = async () => {
    useFake();
    __setFirstFrameSwitchMsForTest(8000);
    __setSlowBufferMsForTest(1000);
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await emit("statusChange", { status: "loading" });
    await emit("playingChange", { isPlaying: false });
    await advance(1000); // 慢缓冲态
    await flushMicrotasks();
    return utils;
  };

  it("M1a 删慢态（Lu 定版取代方案C）：无pill/无可见慢因，播报单通道、切换钮可点", async () => {
    const utils = await renderSlowPortrait();
    // Lu 定版删慢态提示条：区内只转圈，慢因只进隐藏播报不上屏
    expect(utils.queryByTestId("player-buffering")).toBeNull();
    expect(utils.queryByText("正在缓冲…")).toBeNull(); // 可见缓冲文字删除
    // B6 单节点慢因口径：慢态播报只走隐藏 announce 单节点且文案
    // 已升级为慢因（不再停留在「正在缓冲」），全树 liveRegion 恰一、
    // 可见慢因不另挂 liveRegion 防双播报
    expect(utils.queryAllByText("正在缓冲")).toHaveLength(0);
    const liveNodes = subtree(utils.container)
      .filter((n) => n.props?.accessibilityLiveRegion === "polite");
    expect(liveNodes).toHaveLength(1);
    expect(liveNodes[0].props.children).toBe("网络较慢，可尝试换源。");
    expect(flat(liveNodes[0]).opacity).toBe(0);
    const below = utils.getByTestId("player-below-scroll");
    const belowTexts = subtree(below).map((n) => n.props?.children).filter((c) => typeof c === "string");
    // 等价守护：下方区无可见慢因/慢态行，源卡切换钮恒在恰一
    expect(belowTexts.filter((c) => c === "网络较慢，可尝试换源")).toHaveLength(0);
    expect(utils.queryByTestId("slow-status-row")).toBeNull();
    expect(belowTexts.filter((c) => c === "切换资源")).toHaveLength(1);
    // 切换钮为可点 Pressable（源卡恒在，不因慢态卸载）、有效高>=44
    // host 树不保留 onPress：以切换文字祖先链的 minHeight 钮样式为证，
    // 可点性由 M1b 点按打开抽屉实证
    let btn: any = utils.getByText("切换资源");
    while (btn && !(flat(btn).minHeight >= 44)) btn = btn.parent;
    expect(btn).toBeTruthy();
    expect(flat(btn).minHeight).toBeGreaterThanOrEqual(44);
  });

  it("M1b 删慢态不压中心钮，中心暂停与源卡切换钮均可点", async () => {
    const utils = await renderSlowPortrait();
    // 无慢态元素即不压中心钮区；切换只在下方源卡，慢因不上屏
    expect(utils.queryByTestId("player-buffering")).toBeNull();
    expect(utils.queryByTestId("slow-status-row")).toBeNull();
    const belowTexts = subtree(utils.getByTestId("player-below-scroll"))
      .map((n) => n.props?.children).filter((c) => typeof c === "string");
    expect(belowTexts).not.toContain("网络较慢，可尝试换源");
    expect(belowTexts).toContain("切换资源");
    const pauseBtn = utils.getByLabelText("暂停");
    expect(pauseBtn.props.accessibilityRole).toBe("button");
    // 切换钮可点打开资源抽屉
    await actFire(() => fireEvent.press(utils.getByText("切换资源")));
    await flushMicrotasks();
    expect(utils.queryByText("资源与测速")).toBeTruthy();
  });

  it("M1c 中心暂停点按真暂停（pill在场不拦截）", async () => {
    const utils = await renderSlowPortrait();
    utils.getByText("切换资源");
    await actFire(() => fireEvent.press(utils.getByLabelText("暂停")));
    await flushMicrotasks();
    expect(mockPlayer.pause).toHaveBeenCalled();
  });
});

// ================= L3 非有限 probedAt/streamMs =================
describe("L3 非有限probedAt不新鲜/streamMs cost兜底", () => {
  const S = (id: string) => ({ id, name: `源${id}`, api: `https://cms-${id}.example.com/api`, enabled: true });

  it("L3a probedAt=NaN/±Infinity不新鲜，无probedAt存量仍新鲜", () => {
    const now = Date.now();
    expect(isProbeFresh({ status: "ok", probedAt: NaN } as any, now)).toBe(false);
    expect(isProbeFresh({ status: "ok", probedAt: Infinity } as any, now)).toBe(false);
    expect(isProbeFresh({ status: "ok", probedAt: -Infinity } as any, now)).toBe(false);
    expect(isProbeFresh({ status: "ok" } as any, now)).toBe(true); // 存量兼容不退步
    expect(isProbeFresh({ status: "ok", probedAt: now } as any, now)).toBe(true);
  });

  it("L3b streamMs非有限以ms兜底选源，ms亦非有限不胜有限候选", () => {
    const sources = [S("cur"), S("a"), S("b")];
    const now = Date.now();
    // a streamMs=NaN/ms=500，b streamMs=800：兜底后 a 更快
    expect(
      fastestOtherSource(
        {
          a: { status: "ok", ms: 500, streamMs: NaN, probedAt: now },
          b: { status: "ok", ms: 4000, streamMs: 800, probedAt: now },
        } as any,
        sources as any,
        sources[0].api,
      )?.src.id,
    ).toBe("a");
    // a streamMs=Infinity/ms=500，b streamMs=800：同上
    expect(
      fastestOtherSource(
        {
          a: { status: "ok", ms: 500, streamMs: Infinity, probedAt: now },
          b: { status: "ok", ms: 4000, streamMs: 800, probedAt: now },
        } as any,
        sources as any,
        sources[0].api,
      )?.src.id,
    ).toBe("a");
    // a 双非有限，b 有限 800：b 胜（NaN cost 不得靠比较假胜/假负锁死）
    expect(
      fastestOtherSource(
        {
          a: { status: "ok", ms: NaN, streamMs: NaN, probedAt: now },
          b: { status: "ok", ms: 4000, streamMs: 800, probedAt: now },
        } as any,
        sources as any,
        sources[0].api,
      )?.src.id,
    ).toBe("b");
    // probedAt 非有限的 ok 不参与选源
    expect(
      fastestOtherSource(
        {
          a: { status: "ok", ms: 10, streamMs: 10, probedAt: NaN },
          b: { status: "ok", ms: 900, streamMs: 900, probedAt: now },
        } as any,
        sources as any,
        sources[0].api,
      )?.src.id,
    ).toBe("b");
  });
});

// ================= L4 Detail 摘要 streamMs 口径 =================
describe("L4 Detail摘要最快用streamMs口径", () => {
  const renderDetail = async (probes: any) => {
    const sources = [src(1), src(2), src(3), src(4)];
    const item: any = {
      id: "cms-601", cmsId: "601", title: "摘要测试剧", poster: "",
      category: "电视剧", year: "2024", episodes: 3,
      cmsSourceApi: sources[0].api, cmsSourceName: sources[0].name,
    };
    // M1 命中证据夹具：ok 探活须带 hit（标题/年份/集数），无证据不计摘要
    probes = Object.fromEntries(Object.entries(probes).map(([id, pr]: any) => [id,
      pr && pr.status === "ok" && !pr.hit
        ? { ...pr, hit: { title: item.title, year: item.year, episodes: item.episodes, episodeUrls: ["https://a.com/1.m3u8", "https://a.com/2.m3u8", "https://a.com/3.m3u8"] } }
        : pr]));
    return render(
      <DetailPage
        {...({
          item, loading: false, lang: "zh-CN",
          t: (k: string) => tr("zh-CN" as any, k),
          tf: (k: string, v: any) => trf("zh-CN" as any, k, v),
          histEntry: null, myWatchlist: [], onToggleWatchlist: () => {},
          videoSources: sources, adultFilter: true, hideAdultSource: false,
          probes, probe: () => {}, related: [], onClose: () => {},
          onPlay: () => {}, onCastSearch: () => {}, onSwitchSource: () => {},
          onOpenRelated: () => {},
        } as any)}
      />,
    );
  };

  it("L4a 接口慢流快者为最快（streamMs=100而非总ms最小2000）", async () => {
    const u = await renderDetail({
      s2: { status: "ok", ms: 4000, streamMs: 100, probedAt: Date.now() },
      s3: { status: "ok", ms: 2000, streamMs: 2000, probedAt: Date.now() },
    });
    expect(u.queryByText("2 个源 · 最快 100ms")).toBeTruthy();
    expect(u.queryByText(/最快 2000ms/)).toBeNull();
  });

  it("L4b streamMs缺失/非有限以ms兜底计最快", async () => {
    const u = await renderDetail({
      s2: { status: "ok", ms: 3000, probedAt: Date.now() },
      s3: { status: "ok", ms: 2000, streamMs: 900, probedAt: Date.now() },
    });
    expect(u.queryByText("2 个源 · 最快 900ms")).toBeTruthy();
    const u2 = await renderDetail({
      s2: { status: "ok", ms: 4000, streamMs: NaN, probedAt: Date.now() },
      s3: { status: "ok", ms: 2000, streamMs: 900, probedAt: Date.now() },
    });
    expect(u2.queryByText("2 个源 · 最快 900ms")).toBeTruthy();
    expect(u2.queryByText(/NaN/)).toBeNull();
  });
});

// ================= L2 抽屉不显陈旧 ms =================
describe("L2 抽屉不显陈旧ms", () => {
  it("L2a 陈旧/未来probedAt不显ms，新鲜照显", async () => {
    const sources = [src(1), src(2), src(3), src(4)];
    const u = await render(
      <SourcesSheetBody
        {...({
          cur: { cmsSourceApi: sources[0].api },
          videoSources: sources,
          adultFilter: true,
          hideAdultSource: false,
          probes: {
            s2: { status: "ok", ms: 123, streamMs: 123, probedAt: Date.now() - 24 * 3600 * 1000, episodes: 3 },
            s3: { status: "ok", ms: 456, streamMs: 456, probedAt: Date.now(), episodes: 3 },
            s4: { status: "ok", ms: 789, streamMs: 789, probedAt: Date.now() + 24 * 3600 * 1000, episodes: 3 },
          },
          onRetest: () => {},
          onPick: () => {},
          t: (k: string) => tr("zh-CN" as any, k),
          tf: (k: string, v: any) => trf("zh-CN" as any, k, v),
        } as any)}
      />,
    );
    expect(u.queryByText("123ms")).toBeNull();
    expect(u.queryByText("789ms")).toBeNull();
    expect(u.queryByText("456ms")).toBeTruthy();
  });
});

// ================= L1/L2 App 池排序与陈旧 hit =================
// 探活造时序（同 N2）：A(源2) 接口慢 4s/流快≈0，B(源3) 接口
// 快/流慢 2s；健康序 B 先 A 后（A lastMs 9000），按新鲜
// streamMs 排应 A 先。
describe("L1/L2 App池排序与陈旧hit", () => {
  const TITLE = "切源测试剧";
  const hit = (streamHost: string) =>
    vod(TITLE, {
      vod_pic: "https://img.example.com/p.jpg",
      vod_play_url: [1, 2, 3]
        .map((n) => `第${n}集$https://${streamHost}.example.com/${n}.m3u8`)
        .join("#"),
    });

  const setupPool = async () => {
    await seed([src(1, { isDefault: true }), src(2), src(3)], {
      "luna-source-health": {
        [api(1)]: { fails: 0, lastMs: 100, lastOkAt: Date.now() },
        [api(2)]: { fails: 0, lastMs: 9000, lastOkAt: Date.now() },
        [api(3)]: { fails: 0, lastMs: 100, lastOkAt: Date.now() },
      },
    });
    let phase: "probe" | "pool" | "manual" = "probe";
    // 批A S1 同步：开抽屉 probe() 会重探陈旧结果，重探成功则
    // hit 变新鲜、手动选源复用合法；验「陈旧不复用」须让抽屉
    // 重探源2 失败（wd 空表 notfound），旧 hit 不得被拿去 ids 直取
    let drawerReprobeFail = false;
    const poolOrder: number[] = [];
    const manualReqs: string[] = [];
    rule = (u) => {
      if (u.includes("search_subjects")) return res({ subjects: [] });
      if (u.includes("stream-")) {
        if (u.includes("stream-b.example.com") && u.endsWith("/1.m3u8") && phase === "probe") return gate(u);
        if (u.endsWith("/1.m3u8")) return textRes("#EXTM3U\nseg1.ts\n");
        return textRes("segment-bytes");
      }
      if (u.includes("wd=")) {
        const n = wdSourceOf(u);
        if (phase === "pool") {
          poolOrder.push(n);
          return res({ list: [] });
        }
        if (phase === "manual") {
          manualReqs.push(u);
          if (drawerReprobeFail && n === 2) return res({ list: [] });
          return res({ list: [hit("stream-a")] });
        }
        if (n === 2) return gate(u);
        return res({ list: [hit(n === 3 ? "stream-b" : "stream-cur")] });
      }
      if (u.includes("ids=")) {
        if (phase === "manual") { manualReqs.push(u); return res({ list: [hit("stream-cur")] }); }
        if (phase === "pool") return res({ list: [] }); // 当前源详情失败落骨架
        // 详情条目不带集表，播放必走 resolver（不直开播放器）
        return res({ list: [vod(TITLE, { vod_play_url: "" })] });
      }
      if (u.includes("s1.example.com")) return res({ list: [vod(TITLE, { vod_play_url: "" })], class: [] });
      return res({ list: [], class: [] });
    };
    const u = await renderHome(TITLE);
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText(TITLE)));
    await act(async () => {});
    await flushMicrotasks();
    // t=0 探活：当前即时 ok；A 接口挂起；B 接口即时、流挂起
    await advance(2000);
    const gB = gates.find((g) => !g.done && g.key.includes("stream-b"));
    expect(gB).toBeTruthy();
    await act(async () => { resolveGate(gB!, textRes("#EXTM3U\nseg1.ts\n")); });
    await flushMicrotasks();
    await advance(2000);
    const gA = gates.find((g) => !g.done && wdSourceOf(g.key) === 2);
    expect(gA).toBeTruthy();
    await act(async () => { resolveGate(gA!, res({ list: [hit("stream-a")] })); });
    await flushMicrotasks();
    // A: ms≈4000/streamMs≈0；B: ms≈2000/streamMs≈2000，均新鲜
    return {
      u, poolOrder, manualReqs,
      setPhase: (p: "probe" | "pool" | "manual") => { phase = p; },
      setDrawerReprobeFail: (v: boolean) => { drawerReprobeFail = v; },
    };
  };

  it("L1a retry池按新鲜streamMs排：流快A先于健康序B", async () => {
    const ctx = await setupPool();
    ctx.setPhase("pool");
    await actFire(() => fireEvent.press(ctx.u.getByText(/立即播放|播放第1集/)));
    await act(async () => {});
    await flushMicrotasks();
    await advance(1000);
    await flushMicrotasks();
    // 当前源详情空 + 池无命中落失败骨架，重试钮在场（前置）
    const retryBtn = ctx.u.getByLabelText("重试");
    ctx.poolOrder.length = 0;
    await actFire(() => fireEvent.press(retryBtn));
    await act(async () => {});
    await flushMicrotasks();
    await advance(100);
    await flushMicrotasks();
    const order = [...new Set(ctx.poolOrder)];
    expect(order.length).toBeGreaterThanOrEqual(2);
    expect(order[0]).toBe(2); // A streamMs≈0 先行（现行 retry 不排序健康序 B 先，红）
    expect(order[1]).toBe(3);
  });

  it("L1b switch-fastest池排序门控含该mode或无条件排序（静态守卫）", () => {
    const appSrc = fs.readFileSync(path.join(__dirname, "..", "App.tsx"), "utf8");
    const segStart = appSrc.indexOf("const basePool");
    const segEnd = appSrc.indexOf("const curHealth", segStart);
    expect(segStart).toBeGreaterThanOrEqual(0);
    expect(segEnd).toBeGreaterThan(segStart);
    const seg = appSrc.slice(segStart, segEnd);
    // 门控只认 auto-switch 即红；含 switch-fastest（及 retry）或
    // 无 mode 门控（无条件/helper 排序）为绿
    const gatedOnlyAutoSwitch =
      /mode\s*===\s*"auto-switch"\s*\?/.test(seg) && !seg.includes("switch-fastest");
    expect(gatedOnlyAutoSwitch).toBe(false);
    expect(seg.includes("switch-fastest") || seg.includes("retry") || !/mode\s*===/.test(seg)).toBe(true);
  });

  it("L2b 陈旧hit不复用手动换源：抽屉重探失败后重新wd搜索该源而非ids直取", async () => {
    const ctx = await setupPool();
    // 停留详情 11 分钟探活变陈旧（>10 分钟有效期）
    await advance(11 * 60 * 1000);
    ctx.setPhase("manual");
    await actFire(() => fireEvent.press(ctx.u.getByText(/立即播放|播放第1集/)));
    await act(async () => {});
    await flushMicrotasks();
    await advance(100);
    await flushMicrotasks();
    // 播放器已开；批A S1 后开抽屉先重探陈旧结果——夹具让源2
    // 重探失败（wd 空表），重探成功刷新 hit 时复用属合法不在此验
    ctx.setDrawerReprobeFail(true);
    ctx.manualReqs.length = 0;
    await actFire(() => fireEvent.press(ctx.u.getByLabelText("资源")));
    await flushMicrotasks();
    await advance(100);
    await flushMicrotasks();
    expect(ctx.u.queryByText("资源与测速")).toBeTruthy();
    // 前置证据：抽屉确已重探源2（S1），且重探拿到空表失败
    const reprobeWd = ctx.manualReqs.filter((u) => u.includes("wd=") && wdSourceOf(u) === 2);
    expect(reprobeWd.length).toBeGreaterThanOrEqual(1);
    // 重探失败后恢复源站正常，手动选 A（源2）
    ctx.setDrawerReprobeFail(false);
    ctx.manualReqs.length = 0;
    await actFire(() => fireEvent.press(ctx.u.getByLabelText("源2")));
    await act(async () => {});
    await flushMicrotasks();
    await advance(100);
    await flushMicrotasks();
    // 陈旧 hit 不复用：须重新 wd 搜索源2，不得拿旧 hit 的 id
    // 直接 ids 取详情（复用陈旧 hit 时只有 ids、无 wd）
    const wdToA = ctx.manualReqs.filter((u) => u.includes("wd=") && wdSourceOf(u) === 2);
    expect(wdToA.length).toBeGreaterThanOrEqual(1);
    // ids 取详情只能出现在 wd 重搜之后（resolver 正常链），
    // 不得是首个请求（那是拿陈旧 hit id 直取）
    const firstWdIdx = ctx.manualReqs.findIndex((u) => u.includes("wd=") && wdSourceOf(u) === 2);
    const firstIdsIdx = ctx.manualReqs.findIndex((u) => u.includes("ids=") && u.includes("s2.example.com"));
    expect(firstIdsIdx === -1 || firstWdIdx < firstIdsIdx).toBe(true);
  });
});

// ================= L5 worker 非 fetch 异常不提前落态 =================
describe("L5 豆瓣worker非fetch异常不提前落态", () => {
  it("L5a 后处理抛错不等同全落定：在途源精确命中仍进详情", async () => {
    await seed([src(1), src(2, { isDefault: true })], {
      "luna-source-health": {
        [api(1)]: { fails: 0, lastMs: 100, lastOkAt: Date.now() },
        [api(2)]: { fails: 0, lastMs: 100, lastOkAt: Date.now() },
      },
      "luna-recommend-settings": { recommendOn: true, adultFilter: true, hideAdultSource: false },
    });
    // 畸形条目：片名相关（搜索相关性短路不读 actor），worker
    // 后处理 mapCmsVod 读 vod_actor 时抛错（非 fetch 异常）
    const evil = vod("家族计划外传");
    Object.defineProperty(evil, "vod_actor", {
      enumerable: true,
      get() { throw new Error("malformed vod_actor"); },
    });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(ORIG);
      if (u.includes("wd=")) {
        // text 空走 json() 回落，getter 畸形对象直达 worker 后处理
        if (wdSourceOf(u) === 1) return { ok: true, status: 200, text: async () => "", json: async () => ({ list: [evil] }) };
        return gate(u); // 源2 在途，稍后回精确命中
      }
      if (u.includes("ids=")) return res({ list: [vod(ORIG)] });
      return cmsBase(false)(u);
    };
    const u = await renderHome(ORIG);
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText(ORIG)));
    await act(async () => {});
    await flushMicrotasks();
    await advance(100);
    await flushMicrotasks();
    // 源1 worker 已抛错、源2 仍在途：不得提前落搜索
    expect(u.queryByDisplayValue(ORIG)).toBeNull();
    // 放行源2 精确命中：进详情而非搜索
    const pending = gates.filter((g) => !g.done);
    expect(pending.length).toBeGreaterThanOrEqual(1);
    for (const g of pending) {
      await act(async () => { resolveGate(g, res({ list: [vod(ORIG)] })); });
    }
    await act(async () => {});
    await flushMicrotasks();
    await advance(100);
    await flushMicrotasks();
    expect(u.queryByText(/立即播放|播放第1集/)).toBeTruthy();
    expect(u.queryByDisplayValue(ORIG)).toBeNull();
  });
});
