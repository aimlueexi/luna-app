// QA 修前红用例（2026-12-26 批A取源 S1-S5；整体方案
// ~/workspace/proactivity/2026-12-26-overall-scheme/scheme.md §3/§6）。
// 只改/新增用例不改业务代码。守护型（修前应绿）用例名带「守护」。
//
// QA 基线口径（方案只给修法要点处，QA 定版、架构师对齐可翻案须同步改本文件）：
// S1 过期主动刷新（方案二选一取刷新）：同片再次 probe() 时，超
//    PROBE_FRESH_MS 的 settled 结果（ok/fail 等）与未来 probedAt
//    必须重探；新鲜期内不重探（防探活风暴）；probing 在途不重复发。
// S2 非有限耗时判不合格：probeCostMs=Infinity 的候选哪怕唯一也不得
//    被 fastestOtherSource 选出（门控/错误层切最快共用此选源）；
//    有限/0 耗时照常可选。换源池竞速兜底不受影响（不在本文件断言）。
// S3 4000 阈值口径统一为流层 streamMs：门控只认有限非负 streamMs
//    与 4000 比较（<4000 fast、>=4000 slow-confirmed）；总 ms 永不
//    替代 streamMs 参与门控——无 streamMs 证据的候选对门控是
//    unknown（不凭 ms<4000 判 fast、不凭 ms>=4000 延期），也不得
//    遮蔽其他有 streamMs 证据的慢候选。选源排序/摘要的 ms 兜底
//    是既有 L3/M1 基线，不在 S3 范围内推翻。
// S4 TypeError 细分：仅已知网络型 TypeError 消息可重试；形状/编程
//    型 TypeError（读属性/map 非函数/Invalid URL/未知消息）为确定性
//    不重试；生产者形状错误须带 __lunaShapeError 哨兵（fetchDouban
//    subjects 元素畸形同 subjects 非数组口径）。
// S5 匹配作废：豆瓣点卡匹配中卸载 App 必须真 abort 在途请求；
//    源池变化（启用集/成人过滤口径变化）必须代次作废在途匹配
//    （UI 路径多被导航作废遮蔽，此项以静态守卫断言接线存在，
//    卸载与切 tab 以行为断言 abort）。
// CI 稳定：假时钟/deferred gate，无真实等待；mock 延迟差 >=300ms。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App from "../App";
import { fetchDouban, isRetryableFetchError, setProxyBases } from "../src/data";
import { tr, trf } from "../src/i18n";
import { PlayerPage, __setFirstFrameSwitchMsForTest } from "../src/Player";
import { fastestOtherSource, PROBE_FRESH_MS, useSourceProbes } from "../src/probe";
import { unwrapProxyUrl } from "./mock-fetch";

declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// Player 夹具（同 residual-fix 批）：expo-video mock
const mockListeners: Record<string, Array<(p: any) => void>> = {};
const mockPlayer: any = {
  currentTime: 0, duration: 100, bufferedPosition: 0, volume: 1, muted: false,
  playbackRate: 1, loop: false, maxResolution: null, subtitleTrack: null,
  availableVideoTracks: [], availableSubtitleTracks: [],
  play: jest.fn(), pause: jest.fn(), replace: jest.fn(), replay: jest.fn(),
  seekBy: jest.fn((s: number) => { mockPlayer.currentTime += s; }),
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
  headers: { get: (_k: string) => null },
  json: async () => body,
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});
let vodSeq = 9000;
const vod = (name: string, extra: any = {}) => ({
  vod_id: extra.vod_id ?? ++vodSeq, vod_name: name, vod_pic: "",
  type_name: "电视剧", vod_year: 2024, vod_hits: 10,
  vod_play_url: "第1集$https://stream.example.com/1.m3u8", ...extra,
});
const api = (n: number) => `https://s${n}.example.com/api`;
const src = (n: number, extra: any = {}) => ({ id: `s${n}`, name: `源${n}`, api: api(n), enabled: true, ...extra });

let requested: Array<{ u: string; init?: any }> = [];
let rule: (u: string, init?: any) => any = () => res({ list: [], class: [] });
const mockFetch = jest.fn(async (url: string, init?: any) => {
  const u = unwrapProxyUrl(url);
  requested.push({ u, init });
  return rule(u, init);
});
const wdReqs = () => requested.filter((e) => e.u.includes("wd="));

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: any) => void;
  const promise = new Promise<T>((r, j) => { resolve = r; reject = j; });
  return { promise, resolve, reject };
}
const gates: Array<ReturnType<typeof deferred<any>> & { done: boolean }> = [];
const gate = () => {
  const g = deferred<any>() as any;
  g.done = false;
  gates.push(g);
  return g.promise;
};

const useFake = () =>
  jest.useFakeTimers({
    doNotFake: [
      "requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
      "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime",
    ] as any,
  });
const flush = async (rounds = 12) => {
  for (let i = 0; i < rounds; i++) await act(async () => { await Promise.resolve(); });
};
const advance = async (ms: number) => {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  await flush();
};

const origGetItem = AsyncStorage.getItem.bind(AsyncStorage);
async function seed(sources: any[]) {
  (AsyncStorage as any).getItem = origGetItem;
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-video-sources", JSON.stringify(sources));
}

beforeEach(() => {
  requested = [];
  gates.length = 0;
  rule = () => res({ list: [], class: [] });
  setProxyBases("", "");
  (globalThis as any).fetch = mockFetch;
  mockFetch.mockClear();
});
afterEach(async () => {
  gates.forEach((g) => { if (!g.done) { g.done = true; g.resolve(res({ list: [] })); } });
  await flush();
  jest.clearAllTimers();
  jest.useRealTimers();
  __setFirstFrameSwitchMsForTest(8000);
  setProxyBases("", "");
  (AsyncStorage as any).getItem = origGetItem;
  await act(async () => { cleanup(); });
});

// ================= S1 探活新鲜度：过期主动刷新 =================
describe("S1 探活过期主动刷新（同片再次 probe）", () => {
  const SOURCES = [src(1, { isDefault: true }), src(2)];
  let hookApi: any = null;
  const Harness = () => {
    hookApi = useSourceProbes(SOURCES as any, true, false);
    return null;
  };
  const probeRule = (failS1: () => boolean) => (u: string) => {
    if (u.includes("wd=")) {
      if (failS1() && u.includes("s1.example.com")) throw new TypeError("Network request failed");
      return res({ list: [vod("探活测试剧")] });
    }
    if (u.includes("stream.example.com/1.m3u8")) return res("#EXTM3U\nseg1.ts\n");
    if (u.includes("seg1.ts")) return res("segment-bytes");
    return res({ list: [], class: [] });
  };

  it("S1a 陈旧 ok 过期后再次 probe 真重探并刷新 probedAt", async () => {
    rule = probeRule(() => false);
    useFake();
    await render(<Harness />);
    await act(async () => { hookApi.probe("探活测试剧"); });
    await flush(30);
    expect(hookApi.probes.s1?.status).toBe("ok");
    expect(hookApi.probes.s2?.status).toBe("ok");
    const firstProbedAt = hookApi.probes.s1.probedAt;
    const wdBefore = wdReqs().length;
    expect(wdBefore).toBe(2);
    await advance(PROBE_FRESH_MS + 1000);
    await act(async () => { hookApi.probe("探活测试剧"); });
    await flush(30);
    // 修前红：probe() 见已有结果直接跳过，wd 不再发出、probedAt 不刷新
    expect(wdReqs().length).toBe(wdBefore + 2);
    expect(hookApi.probes.s1.probedAt).toBeGreaterThan(firstProbedAt);
    expect(hookApi.probes.s1.status).toBe("ok");
  });

  it("S1b 新鲜期内再次 probe 不重探（守护，防探活风暴）", async () => {
    rule = probeRule(() => false);
    useFake();
    await render(<Harness />);
    await act(async () => { hookApi.probe("探活测试剧"); });
    await flush(30);
    expect(wdReqs()).toHaveLength(2);
    await advance(60 * 1000);
    await act(async () => { hookApi.probe("探活测试剧"); });
    await flush(30);
    expect(wdReqs()).toHaveLength(2);
  });

  it("S1c 边界：age 恰等于 PROBE_FRESH_MS 仍新鲜不重探，+1ms 过期重探", async () => {
    rule = probeRule(() => false);
    useFake();
    await render(<Harness />);
    await act(async () => { hookApi.probe("探活测试剧"); });
    await flush(30);
    expect(wdReqs()).toHaveLength(2);
    await advance(PROBE_FRESH_MS);
    await act(async () => { hookApi.probe("探活测试剧"); });
    await flush(30);
    expect(wdReqs()).toHaveLength(2); // 恰等于有效期：isProbeFresh 口径 age<=FRESH
    await advance(1);
    await act(async () => { hookApi.probe("探活测试剧"); });
    await flush(30);
    expect(wdReqs()).toHaveLength(4); // 修前红：过期不刷新
  });

  it("S1d 陈旧 fail 过期后重探可恢复 ok（不只 ok 过期）", async () => {
    let fail = true;
    rule = probeRule(() => fail);
    useFake();
    await render(<Harness />);
    await act(async () => { hookApi.probe("探活测试剧"); });
    await flush(30);
    expect(hookApi.probes.s1?.status).toBe("fail");
    fail = false;
    await advance(PROBE_FRESH_MS + 1000);
    await act(async () => { hookApi.probe("探活测试剧"); });
    await flush(30);
    expect(hookApi.probes.s1?.status).toBe("ok"); // 修前红：陈旧 fail 永不重探
  });

  it("S1e probedAt 在未来（时钟回拨/损坏）不算新鲜，再次 probe 重探", async () => {
    rule = probeRule(() => false);
    useFake();
    await render(<Harness />);
    await act(async () => { hookApi.probe("探活测试剧"); });
    await flush(30);
    expect(wdReqs()).toHaveLength(2);
    jest.setSystemTime(Date.now() - 60 * 1000); // probedAt 变未来 60s
    await act(async () => { hookApi.probe("探活测试剧"); });
    await flush(30);
    expect(wdReqs()).toHaveLength(4); // 修前红：已有结果跳过
  });

  it("S1f probing 在途再次 probe 不重复发请求（守护）", async () => {
    rule = (u: string) => (u.includes("wd=") ? gate() : res({ list: [], class: [] }));
    useFake();
    await render(<Harness />);
    await act(async () => { hookApi.probe("探活测试剧"); });
    await flush();
    expect(wdReqs()).toHaveLength(2);
    await act(async () => { hookApi.probe("探活测试剧"); });
    await flush();
    expect(wdReqs()).toHaveLength(2);
    gates.forEach((g) => { g.done = true; g.resolve(res({ list: [vod("探活测试剧")] })); });
    await flush(30);
  });
});

// ================= S2 Infinity 耗时唯一候选不合格 =================
describe("S2 非有限耗时候选判不合格（fastestOtherSource）", () => {
  const S = (id: string) => ({ id, name: `源${id}`, api: `https://cms-${id}.example.com/api`, enabled: true });
  const pick = (probes: any, opts?: any) => {
    const sources = [S("cur"), S("a"), S("b")];
    return fastestOtherSource(probes, sources as any, sources[0].api, undefined, opts)?.src.id ?? null;
  };
  const hit = { title: "播放测试剧", year: "2024", episodes: 3, episodeUrls: ["https://b.com/1.m3u8"] };

  it("S2a 唯一候选耗时 Infinity/NaN/缺失/双负：不胜出（返回 null）", () => {
    const now = Date.now();
    // 修前红：cost=Infinity 的唯一候选仍被选为「最快」
    expect(pick({ a: { status: "ok", ms: Infinity, streamMs: Infinity, probedAt: now } })).toBeNull();
    expect(pick({ a: { status: "ok", ms: NaN, streamMs: NaN, probedAt: now } })).toBeNull();
    expect(pick({ a: { status: "ok", probedAt: now } })).toBeNull();
    expect(pick({ a: { status: "ok", ms: -1, streamMs: -2, probedAt: now } })).toBeNull();
  });

  it("S2b 带身份口径（门控/错误层）唯一 Infinity 候选同样不合格", () => {
    const now = Date.now();
    expect(
      pick(
        { a: { status: "ok", ms: Infinity, streamMs: Infinity, probedAt: now, episodes: 3, hit } },
        { title: "播放测试剧", year: "2024", targetEpisode: 1, adultFilter: true, hideAdultSource: false },
      ),
    ).toBeNull(); // 修前红
  });

  it("S2c 有限/0 耗时唯一候选照常胜出，Infinity 不胜有限候选（守护）", () => {
    const now = Date.now();
    expect(pick({ a: { status: "ok", ms: 500, streamMs: 500, probedAt: now } })).toBe("a");
    expect(pick({ a: { status: "ok", ms: 0, streamMs: 0, probedAt: now } })).toBe("a");
    expect(
      pick({
        a: { status: "ok", ms: Infinity, streamMs: Infinity, probedAt: now },
        b: { status: "ok", ms: 4000, streamMs: 800, probedAt: now },
      }),
    ).toBe("b");
  });
});

// ================= S3 4000 阈值统一 streamMs 口径 =================
describe("S3 门控 4000 只认 streamMs（总 ms 不替代）", () => {
  const PSOURCES = [src(1, { isDefault: true }), src(2), src(3)];
  const okProbe = (extra: any) => ({
    status: "ok", probedAt: Date.now(), episodes: 3,
    hit: { title: "播放测试剧", year: "2024", episodes: 3, episodeUrls: ["https://b.com/1.m3u8"] },
    ...extra,
  });
  const renderPlayer = async (probes: any) => {
    const onAutoSwitch: any = jest.fn();
    const item: any = {
      id: "cms-601", cmsId: "601", title: "播放测试剧", poster: "", category: "电视剧",
      year: "2024", episodes: 3, cmsSourceApi: PSOURCES[0].api, cmsSourceName: "源1",
      episodeUrls: ["https://a.com/1.m3u8", "https://a.com/2.m3u8", "https://a.com/3.m3u8"],
    };
    const utils: any = await render(
      <PlayerPage
        {...({
          item, launchTick: 0, selectedEpisode: 1, setSelectedEpisode: () => {},
          lang: "zh-CN", t: (k: string) => tr("zh-CN" as any, k),
          tf: (k: string, v: any) => trf("zh-CN" as any, k, v),
          prefs: { autoPlay: false, loopSingle: false, quality: "AUTO", speed: 1, subtitles: false, subtitleUrl: "" },
          setQuality: () => {}, setSpeed: () => {}, setAspect: () => {},
          videoSources: PSOURCES, adultFilter: true, hideAdultSource: false,
          probes, probe: jest.fn(), resumePosition: 0, related: [],
          onClose: () => {}, onSwitchSource: () => {}, onAutoSwitch,
          onProgress: () => {}, onEndedMark: () => {}, onEpisodePlayed: () => {},
          onOpenRelated: () => {}, onGestureHintShown: () => {}, showToast: jest.fn(),
        } as any)}
      />,
    );
    await flush();
    return { utils, onAutoSwitch };
  };

  it("S3a streamMs=3999 而总 ms=9000：阈值立切（守护，流层口径）", async () => {
    __setFirstFrameSwitchMsForTest(2000);
    useFake();
    const { onAutoSwitch } = await renderPlayer({ s2: okProbe({ ms: 9000, streamMs: 3999 }) });
    await advance(2300);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });

  it("S3b 边界 streamMs=4000 而总 ms=100：不算 fast，延期至硬上限（守护）", async () => {
    __setFirstFrameSwitchMsForTest(2000);
    useFake();
    const { onAutoSwitch } = await renderPlayer({ s2: okProbe({ ms: 100, streamMs: 4000 }) });
    await advance(2300);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await advance(7000); // 硬上限（阈值+7s 延期段）到点硬切
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });

  it("S3c 唯一候选无 streamMs、总 ms=9000：unknown 不延期，阈值按无信息切", async () => {
    __setFirstFrameSwitchMsForTest(2000);
    useFake();
    const { onAutoSwitch } = await renderPlayer({ s2: okProbe({ ms: 9000 }) });
    await advance(2300);
    // 修前红：ms 兜底 cost=9000>=4000 判 slow-confirmed 延期
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });

  it("S3d 无 streamMs 的 ms=100 候选不遮蔽 streamMs=5000 慢候选：延期", async () => {
    __setFirstFrameSwitchMsForTest(2000);
    useFake();
    const { onAutoSwitch } = await renderPlayer({
      s2: okProbe({ ms: 100 }),
      s3: okProbe({ ms: 5000, streamMs: 5000 }),
    });
    await advance(2300);
    // 修前红：fastestOtherSource 按 ms 兜底选 s2(cost=100) 判 fast 立切，
    // 有流层证据的慢候选 s3 被遮蔽
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await advance(7000);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });

  it("S3e 唯一候选无 streamMs、总 ms=100：阈值切不延期（守护）", async () => {
    __setFirstFrameSwitchMsForTest(2000);
    useFake();
    const { onAutoSwitch } = await renderPlayer({ s2: okProbe({ ms: 100 }) });
    await advance(2300);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });
});

// ================= S4 TypeError 形状误重试 =================
describe("S4 TypeError 细分：形状确定性不重试、网络瞬时重试", () => {
  it("S4a 形状/编程型 TypeError 不可重试", () => {
    // 修前红：name=TypeError 一律判 T 可重试
    expect(isRetryableFetchError(new TypeError("Cannot read properties of undefined (reading 'map')"))).toBe(false);
    expect(isRetryableFetchError(new TypeError("Cannot read properties of null (reading 'subjects')"))).toBe(false);
    expect(isRetryableFetchError(new TypeError("d.subjects.map is not a function"))).toBe(false);
    expect(isRetryableFetchError(new TypeError("Invalid URL"))).toBe(false);
    expect(isRetryableFetchError(new TypeError("something broke"))).toBe(false);
  });

  it("S4b 已知网络型 TypeError 可重试（守护）", () => {
    expect(isRetryableFetchError(new TypeError("Network request failed"))).toBe(true);
    expect(isRetryableFetchError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isRetryableFetchError(new TypeError("fetch failed"))).toBe(true);
    expect(isRetryableFetchError(new TypeError("Load failed"))).toBe(true);
  });

  it("S4c 哨兵与双腿聚合：形状腿不制造可重试性", () => {
    const tagged: any = new TypeError("Cannot read properties of null (reading 'id')");
    tagged.__lunaShapeError = true;
    expect(isRetryableFetchError(tagged)).toBe(false); // 守护：哨兵已生效
    const shapeLeg = new TypeError("Cannot read properties of undefined (reading 'map')");
    // 修前红：形状 TypeError(T)+403(D) 聚合判可重试
    expect(isRetryableFetchError({ __lunaLegErrors: [shapeLeg, new Error("HTTP 403")] })).toBe(false);
    expect(
      isRetryableFetchError({ __lunaLegErrors: [shapeLeg, new TypeError("Network request failed")] }),
    ).toBe(true); // 守护：另一腿真瞬时仍重试
  });

  it("S4d fetchDouban subjects 元素畸形抛形状哨兵且不可重试", async () => {
    rule = (u: string) => {
      if (u.includes("search_subjects")) return res({ subjects: [null] });
      return res({ list: [], class: [] });
    };
    let caught: any = null;
    try {
      await fetchDouban("", "movie", "热门");
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeTruthy();
    // 修前红：mapDoubanSubject 读 null.id 抛裸 TypeError，无哨兵且可重试
    expect(caught.__lunaShapeError).toBe(true);
    expect(isRetryableFetchError(caught)).toBe(false);
  });

  it("S4e fetchDouban subjects 非数组形状哨兵不变（守护）", async () => {
    rule = (u: string) => {
      if (u.includes("search_subjects")) return res({ subjects: "not-an-array" });
      return res({ list: [], class: [] });
    };
    let caught: any = null;
    try {
      await fetchDouban("", "movie", "热门");
    } catch (e) {
      caught = e;
    }
    expect(caught?.__lunaShapeError).toBe(true);
    expect(isRetryableFetchError(caught)).toBe(false);
  });
});

// ================= S5 点卡匹配作废：卸载/源池变化 =================
describe("S5 豆瓣点卡匹配代次作废（卸载/源池变化）", () => {
  const setupMatching = async () => {
    await seed([src(1, { isDefault: true })]);
    let wdSignal: any = null;
    rule = (u: string, init?: any) => {
      if (u.includes("search_subjects")) {
        return res({ subjects: [{ id: "d1", title: "作废测试片", cover: "", url: "https://movie.douban.com/subject/1", year: 2024 }] });
      }
      if (u.includes("wd=")) {
        wdSignal = init?.signal ?? null;
        return gate();
      }
      if (u.includes("ids=")) return res({ list: [vod("作废测试片")] });
      return res({ list: [vod("首页最新片")], class: [] });
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("作废测试片"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("作废测试片"));
    await waitFor(() => expect(wdReqs().length).toBeGreaterThanOrEqual(1), { timeout: 6000 });
    await flush();
    return { u, signal: () => wdSignal };
  };

  it("S5a 匹配中卸载 App：在途 wd 请求被真 abort", async () => {
    const { u, signal } = await setupMatching();
    expect(signal()).toBeTruthy();
    expect(signal().aborted).toBe(false);
    await act(async () => { u.unmount(); });
    await flush();
    // 修前红：无卸载清理，匹配请求不 abort、定时器存活到封顶
    expect(signal().aborted).toBe(true);
  });

  it("S5b 源池变化作废接线存在（静态守卫：effect 监听池口径并作废匹配）", () => {
    const appSrc = fs.readFileSync(path.join(__dirname, "..", "App.tsx"), "utf8");
    // 取每个 useEffect 块（至下一个 useEffect 或 2000 字符），须有一块
    // 同时引用源池口径（videoSources/adultFilter/hideAdultSource）
    // 与 invalidateDoubanMatch——池变化时真作废，而非只靠导航作废遮蔽
    const chunks = appSrc.split("useEffect(").slice(1).map((c: string) => c.slice(0, 2000));
    const wired = chunks.some(
      (c: string) =>
        c.includes("invalidateDoubanMatch") &&
        (c.includes("videoSources") || c.includes("adultFilter") || c.includes("hideAdultSource")),
    );
    expect(wired).toBe(true); // 修前红：无池变化作废 effect
  });

  it("S5c 匹配中切 tab 作废不变（守护）", async () => {
    const { u, signal } = await setupMatching();
    expect(signal().aborted).toBe(false);
    await fireEvent.press(u.getByLabelText("我的"));
    await flush();
    expect(signal().aborted).toBe(true);
  });
});
