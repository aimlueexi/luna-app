// QA 代码审查整改用例（2026-12-26，只改测试不改业务代码，修前红）。
// C1 双腿聚合自引用：data.ts fail() 以 secondErr 为 aggErr 又把
//   [firstErr, secondErr] 挂到 aggErr.__lunaLegErrors，聚合错误
//   自引用自身；isRetryableFetchError 递归 legs 时无限递归爆栈。
//   契约：分类器对自引用聚合不抛错（不爆栈）且判定正确——
//   双 5xx 可重试=true；网络+403 / 403+网络任一真故障=false。
// M1 探活门控选源：fastestOtherSource 按 streamMs 选（streamMs
//   缺失时 ms 兜底，与 candidateSlow 同口径），排除停用源与已试源
//   （第 4 参排除 api 集合 Set<string>，Player 传 tried 集）。
//   Player 门控面：停用慢流源不得压过启用快流源致延期不切。
// M3 陈旧探活：probedAt 超龄（本例 24 小时前，远超任何合理探活
//   有效期）的 ok 结果不作数——选源跳过、全陈旧返回 null、
//   Player 门控无新鲜候选时维持原阈值切（不被陈旧慢候选延期）；
//   新鲜探活照常作数（防修复把探活全忽略）。
// M2 启动门（2026-12-30 supersede）：轮窗口 6 秒、list 地板
//   3500，迟到窗口内 remain<地板排队任务 gateSkipped 进可重试
//   未知，整轮重试真查后精确直达详情，不永久丢弃。
// L2 作废清理迟到定时器：迟到窗口内作废（切 tab）须 clearTimeout
//   迟到窗口定时器句柄，不得存活到自然触发再 spawn/落态；
//   行为面作废后不落搜索不进详情（代次守卫防回退）。
// 性能/CI：deferred gate + 假时钟推进真实阈值，条件等待，
// 无固定真实 sleep；健康种子定序不靠 mock 延迟。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App, { __setDoubanDeadlineMsForTest, __setSearchDebounceMsForTest } from "../App";
import { isRetryableFetchError, setProxyBases } from "../src/data";
import { fastestOtherSource } from "../src/probe";
import { PlayerPage, __setBufferSwitchMsForTest, __setFirstFrameSwitchMsForTest } from "../src/Player";
import { tr, trf } from "../src/i18n";
import { unwrapProxyUrl } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// ---- expo-video mock（同 delete-bottom-pause）----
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

const res = (body: any, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
});
let vodSeq = 5000;
const vod = (name: string, extra: any = {}) => ({
  vod_id: extra.vod_id ?? ++vodSeq, vod_name: name, vod_pic: "",
  type_name: "电视剧", vod_year: 2024, vod_hits: 10,
  vod_play_url: "第1集$https://a.com/1.m3u8", ...extra,
});
const related = (wd: string) => vod(`无关条目${++vodSeq}`, { vod_actor: wd });
const api = (n: number) => `https://s${n}.example.com/api`;
const src = (n: number, extra: any = {}) => ({ id: `s${n}`, name: `源${n}`, api: api(n), enabled: true, ...extra });
const fastHealth = (ns: number[]) =>
  Object.fromEntries(ns.map((n) => [api(n), { fails: 0, lastMs: n * 100, lastOkAt: Date.now() }]));
const ORIG = "家族计划 第二季";
const STRIP = "家族计划";

type Entry = { u: string; at: number; abortAt?: number };
let requested: Entry[] = [];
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
  const entry: Entry = { u, at: Date.now() };
  requested.push(entry);
  const sig = init?.signal;
  if (sig) {
    if (sig.aborted) entry.abortAt = Date.now();
    else sig.addEventListener?.("abort", () => { entry.abortAt = Date.now(); });
  }
  return rule(u, init);
});

async function seed(sources: any[], extra: Record<string, any> = {}) {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-video-sources", JSON.stringify(sources));
  for (const [k, v] of Object.entries(extra)) {
    await AsyncStorage.setItem(k, typeof v === "string" ? v : JSON.stringify(v));
  }
}
const wdEntries = () => requested.filter((e) => e.u.includes("wd="));
const wdOf = (u: string) => decodeURIComponent(/wd=([^&]+)/.exec(u)?.[1] || "");
const wdSourceOf = (u: string) => Number(/s(\d+)\.example/.exec(u)?.[1]);
const wdList = () => wdEntries().map((e) => `${wdSourceOf(e.u)}:${wdOf(e.u)}`);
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

// ---- 定时器句柄探针（同 remediation4）：记录 setTimeout 创建与
// clearTimeout 调用，按延迟+创建窗口定位句柄，不断言内部变量名 ----
type TimerRec = { handle: any; delay: number };
let createdTimers: TimerRec[] = [];
let clearedTimers = new Set<any>();
let restoreTimerSpy: (() => void) | null = null;
const installTimerSpy = () => {
  createdTimers = [];
  clearedTimers = new Set();
  const origSet = globalThis.setTimeout;
  const origClear = globalThis.clearTimeout;
  globalThis.setTimeout = ((fn: any, ms?: any, ...args: any[]) => {
    const handle = (origSet as any)(fn, ms, ...args);
    createdTimers.push({ handle, delay: Number(ms ?? 0) });
    return handle;
  }) as any;
  globalThis.clearTimeout = ((handle: any) => {
    if (handle !== undefined && handle !== null) clearedTimers.add(handle);
    return (origClear as any)(handle);
  }) as any;
  restoreTimerSpy = () => {
    globalThis.setTimeout = origSet;
    globalThis.clearTimeout = origClear;
    restoreTimerSpy = null;
  };
};

// ---- PlayerPage 组件级渲染（同 delete-bottom-pause，源表可注入）----
const renderPlayer = async (opts: { sources: any[]; probes: any }) => {
  const onAutoSwitch: any = jest.fn();
  const showToast: any = jest.fn();
  const probe: any = jest.fn();
  const item = {
    id: "cms-601", cmsId: "601", title: "播放测试剧", poster: "",
    category: "电视剧", year: "2024", episodes: 3,
    cmsSourceApi: opts.sources[0].api, cmsSourceName: opts.sources[0].name,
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
        videoSources: opts.sources,
        adultFilter: true,
        hideAdultSource: false,
        probes: opts.probes,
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
  __setSearchDebounceMsForTest(0);
  requested = [];
  gates.length = 0;
  rule = (u) => (u.includes("search_subjects") ? res({ subjects: [] }) : cmsBase(true)(u));
  setProxyBases("", "");
  (globalThis as any).fetch = mockFetch;
  mockFetch.mockClear();
  Object.keys(mockListeners).forEach((k) => delete mockListeners[k]);
  mockPlayer.currentTime = 0;
  mockPlayer.duration = 100;
});
afterEach(async () => {
  if (restoreTimerSpy) restoreTimerSpy();
  // 先切默认规则再排空 gate，防挂死请求占全局槽污染下一例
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
  setProxyBases("", "");
});

// ================= C1 双腿聚合自引用 =================
describe("C1 双腿聚合自引用 isRetryableFetchError 不爆栈且判定正确", () => {
  // 新口径（§5.2 双腿矩阵）：生产聚合体为新 Error、legs 保留双腿；
  // 另把聚合体自身塞进 legs 复刻存量自引用形状，防环不得爆栈、
  // 也不得吞掉任一腿分类（T+D 任一瞬时即可重试）
  const aggregate = (first: any, second: any) => {
    const agg: any = new Error(second?.message || "agg");
    agg.__lunaLegErrors = [first, second, agg];
    return agg;
  };

  it("C1a 双5xx自引用聚合：不爆栈且可重试=true", () => {
    const agg = aggregate(new Error("HTTP 500"), new Error("HTTP 503"));
    let out: boolean | undefined;
    expect(() => { out = isRetryableFetchError(agg); }).not.toThrow();
    expect(out).toBe(true);
  });

  it("C1b 网络(T)+403(D)自引用聚合：不爆栈且任一瞬时可重试=true（§5.2矩阵）", () => {
    const agg = aggregate(new TypeError("Network request failed"), new Error("HTTP 403"));
    let out: boolean | undefined;
    expect(() => { out = isRetryableFetchError(agg); }).not.toThrow();
    expect(out).toBe(true);
  });

  it("C1c 403(D)+网络(T)自引用聚合：不爆栈且任一瞬时可重试=true（§5.2矩阵）", () => {
    const agg = aggregate(new Error("HTTP 403"), new TypeError("Network request failed"));
    let out: boolean | undefined;
    expect(() => { out = isRetryableFetchError(agg); }).not.toThrow();
    expect(out).toBe(true);
  });
});

// ================= M1 探活门控选源 =================
describe("M1 探活门控选源按 streamMs 且排除停用/已试源", () => {
  const S = (id: string, extra: any = {}) => ({
    id, name: `源${id}`, api: `https://cms-${id}.example.com/api`, enabled: true, ...extra,
  });
  const now = () => Date.now();

  it("M1a 按streamMs选：ms小但流慢者不胜，ms大但流快者胜", () => {
    const sources = [S("cur"), S("a"), S("b")];
    const probes: any = {
      a: { status: "ok", ms: 100, streamMs: 5000, probedAt: now() },
      b: { status: "ok", ms: 9000, streamMs: 500, probedAt: now() },
    };
    const best = fastestOtherSource(probes, sources as any, sources[0].api);
    expect(best?.src.id).toBe("b");
  });

  it("M1b streamMs缺失以ms兜底参与比较", () => {
    const sources = [S("cur"), S("a"), S("b")];
    const probes: any = {
      a: { status: "ok", ms: 300, probedAt: now() },
      b: { status: "ok", ms: 100, streamMs: 400, probedAt: now() },
    };
    const best = fastestOtherSource(probes, sources as any, sources[0].api);
    expect(best?.src.id).toBe("a");
  });

  it("M1c 排除停用源：停用最快不选，选启用次快；全停用返回null", () => {
    const sources = [S("cur"), S("off", { enabled: false }), S("on")];
    const probes: any = {
      off: { status: "ok", ms: 10, streamMs: 10, probedAt: now() },
      on: { status: "ok", ms: 900, streamMs: 900, probedAt: now() },
    };
    expect(fastestOtherSource(probes, sources as any, sources[0].api)?.src.id).toBe("on");
    const allOff = [S("cur"), S("off", { enabled: false })];
    expect(fastestOtherSource(probes, allOff as any, allOff[0].api)).toBeNull();
  });

  it("M1d 排除已试源：第4参tried集合内最快不选，选未试次快；全已试返回null", () => {
    const sources = [S("cur"), S("tried"), S("fresh")];
    const probes: any = {
      tried: { status: "ok", ms: 10, streamMs: 10, probedAt: now() },
      fresh: { status: "ok", ms: 900, streamMs: 900, probedAt: now() },
    };
    const tried = new Set([sources[1].api]);
    const best = (fastestOtherSource as any)(probes, sources, sources[0].api, tried);
    expect(best?.src.id).toBe("fresh");
    const allTried = new Set([sources[1].api, sources[2].api]);
    expect((fastestOtherSource as any)(probes, sources, sources[0].api, allTried)).toBeNull();
  });

  it("M1e Player门控面：停用慢流源不压启用快流源，8秒照常切且无 toast", async () => {
    useFake();
    __setFirstFrameSwitchMsForTest(8000);
    const sources = [
      { id: "s1", name: "源A", api: "https://cms-a.example.com/api", enabled: true, isDefault: true },
      { id: "s2", name: "源B", api: "https://cms-b.example.com/api", enabled: false },
      { id: "s3", name: "源C", api: "https://cms-c.example.com/api", enabled: true },
    ];
    const probes = { // M1 命中证据夹具
      s2: { status: "ok", ms: 10, streamMs: 5000, probedAt: Date.now(), hit: { title: "播放测试剧", year: "2024", episodes: 3, episodeUrls: ["https://b.com/1.m3u8", "https://b.com/2.m3u8", "https://b.com/3.m3u8"] } },
      s3: { status: "ok", ms: 9000, streamMs: 500, probedAt: Date.now(), hit: { title: "播放测试剧", year: "2024", episodes: 3, episodeUrls: ["https://b.com/1.m3u8", "https://b.com/2.m3u8", "https://b.com/3.m3u8"] } },
    };
    const { onAutoSwitch, showToast } = await renderPlayer({ sources, probes });
    await advance(7999);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await advance(1); // 8 秒决策：候选应为启用快流源C，不延期
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
    // 第二批换源无 toast：不得以自动切换文案报源名（源名由 App 层直接更新）
    expect(showToast.mock.calls.map((c: any[]) => String(c[0])).join("|")).not.toMatch(/已自动切换|源C/);
  });
});

// ================= M3 陈旧探活 =================
describe("M3 陈旧探活 probedAt 超龄不作数", () => {
  const S = (id: string, extra: any = {}) => ({
    id, name: `源${id}`, api: `https://cms-${id}.example.com/api`, enabled: true, ...extra,
  });
  const STALE = () => Date.now() - 24 * 3600 * 1000;

  it("M3a 陈旧最快跳过选新鲜次快；全陈旧返回null", () => {
    const sources = [S("cur"), S("stale"), S("fresh")];
    const probes: any = {
      stale: { status: "ok", ms: 10, streamMs: 10, probedAt: STALE() },
      fresh: { status: "ok", ms: 900, streamMs: 900, probedAt: Date.now() },
    };
    expect(fastestOtherSource(probes, sources as any, sources[0].api)?.src.id).toBe("fresh");
    const allStale: any = {
      stale: { status: "ok", ms: 10, streamMs: 10, probedAt: STALE() },
      fresh: { status: "ok", ms: 900, streamMs: 900, probedAt: STALE() },
    };
    expect(fastestOtherSource(allStale, sources as any, sources[0].api)).toBeNull();
  });

  it("M3b 新鲜慢探活照常作数（防把探活全忽略）", () => {
    const sources = [S("cur"), S("slow")];
    const probes: any = {
      slow: { status: "ok", ms: 5000, streamMs: 5000, probedAt: Date.now() },
    };
    expect(fastestOtherSource(probes, sources as any, sources[0].api)?.src.id).toBe("slow");
  });

  it("M3c Player门控面：仅陈旧慢候选不延期，8秒维持原阈值切", async () => {
    useFake();
    __setFirstFrameSwitchMsForTest(8000);
    const sources = [
      { id: "s1", name: "源A", api: "https://cms-a.example.com/api", enabled: true, isDefault: true },
      { id: "s2", name: "源B", api: "https://cms-b.example.com/api", enabled: true },
    ];
    const probes = {
      s2: { status: "ok", ms: 5000, streamMs: 5000, probedAt: STALE() },
    };
    const { onAutoSwitch } = await renderPlayer({ sources, probes });
    await advance(7999);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await advance(1); // 陈旧候选不作数=无候选信息，原阈值切
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });
});

// ================= M2 迟到窗口启动门 =================
describe("M2 启动门 gateSkipped 进重试轮（轮窗6秒/地板3500）", () => {
  it("M2a 首波挂死至迟到窗口释放worker排队源gateSkipped，重试轮启动精确直达详情", async () => {
    await seed([1, 2, 3, 4, 5, 6, 7, 8].map((n) => src(n)), {
      "luna-source-health": fastHealth([1, 2, 3, 4, 5, 6, 7, 8]),
    });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(ORIG);
      if (u.includes("wd=")) {
        // 源7为排队任务（并发6首波=源1-6剥后），启动即回精确
        if (wdSourceOf(u) === 7) return res({ list: [vod(ORIG)] });
        return gate(u); // 首波挂死保持在途，无包含进迟到窗口
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome(ORIG);
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText(ORIG)));
    await act(async () => {});
    // 前置：首波恰源1-6剥后在途，源7/8+原名排队未启动
    expect(wdList().sort()).toEqual([1, 2, 3, 4, 5, 6].map((n) => `${n}:${STRIP}`).sort());
    await advance(4000); // 无包含进仅精确迟到窗口（轮窗至 6 秒）
    await act(async () => {});
    expect(u.queryByDisplayValue(ORIG)).toBeNull(); // 未落搜索，窗口成立
    await advance(500); // t=4.5s remain1500<地板3500
    const g1 = gateFor(1, STRIP);
    expect(g1).toBeTruthy();
    await act(async () => { resolveGate(g1!, res({ list: [related(STRIP)] })); });
    await act(async () => {});
    // 释放的 worker 拉排队任务被启动门跳过：本轮源7零请求，
    // gateSkipped=可重试未知，不下完整结论
    expect(wdList()).not.toContain(`7:${STRIP}`);
    expect(u.queryByText("立即播放")).toBeNull();
    // 放行其余首波后整轮重试，源7在重试轮被真正发出
    await act(async () => {
      gates.filter((g) => !g.done).forEach((g) => resolveGate(g, res({ list: [related(STRIP)] })));
    });
    await act(async () => {});
    expect(u.queryByDisplayValue(ORIG)).toBeNull(); // 等重试间隔
    await advance(2000); // 重试轮首波重查
    const g1b = gateFor(1, STRIP);
    expect(g1b).toBeTruthy();
    await act(async () => { resolveGate(g1b!, res({ list: [related(STRIP)] })); });
    await act(async () => {});
    expect(wdList()).toContain(`7:${STRIP}`);
    // 重试轮精确直达详情，不落搜索
    expect(u.queryByText("立即播放")).toBeTruthy();
    expect(u.queryByDisplayValue(ORIG)).toBeNull();
  });
});

// ================= L2 作废清理迟到定时器 =================
describe("L2 作废清理迟到定时器", () => {
  it("L2a 迟到窗口内切tab作废：迟到定时器句柄被clearTimeout且不落搜索不进详情", async () => {
    await seed([src(1), src(2)], { "luna-source-health": fastHealth([1, 2]) });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(ORIG);
      if (u.includes("wd=")) {
        if (wdSourceOf(u) === 1) return res({ list: [related(wdOf(u))] });
        return gate(u); // 源2挂死保持在途，无包含进迟到窗口
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome(ORIG);
    useFake();
    installTimerSpy();
    await actFire(() => fireEvent.press(u.getByLabelText(ORIG)));
    await act(async () => {});
    await advance(3999);
    const mark = createdTimers.length;
    await advance(1); // t=4s 进迟到窗口，迟到定时器（轮窗剩余2000ms）在此创建
    await act(async () => {});
    expect(u.queryByDisplayValue(ORIG)).toBeNull(); // 窗口成立未落搜索
    const lateHandles = createdTimers.slice(mark).filter((r) => r.delay === 2000).map((r) => r.handle);
    expect(lateHandles.length).toBeGreaterThan(0); // 迟到定时器已创建（前置成立）
    await actFire(() => fireEvent.press(u.getByLabelText("分类"))); // 作废本轮
    await act(async () => {});
    // 清理面先验（推进时钟前）：句柄须在作废时已被 clearTimeout，
    // 不能等自然触发后自清冒充清理
    for (const h of lateHandles) {
      if (!clearedTimers.has(h)) {
        throw new Error("迟到窗口定时器句柄未被 clearTimeout（作废后仍存活到自然触发）");
      }
    }
    await advance(5000);
    expect(u.queryByText("立即播放")).toBeNull();
    expect(u.queryByDisplayValue(ORIG)).toBeNull();
  });
});
