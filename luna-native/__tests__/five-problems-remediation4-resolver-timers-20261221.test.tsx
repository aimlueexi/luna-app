// QA 整改第4轮（2026-12-21 五问题批·残留 Low-1 回归用例，测试先行）
// 缺陷：取址作废后 resolver 定时器未清理。resolvePlayback 的 timers[]
// 是闭包局部数组，invalidateSourceSwitch 只递增代次+abort 控制器、
// 够不着 timers[]；settle 又因代次过期早退、跳过 timers.forEach(
// clearTimeout)。于是对冲 600ms / 池截止（2026-12-23 主线①b 起
// 8000ms，旧 2000ms）/ 重试延长 8000ms
// 定时器在作废后仍存活到自然触发：真机白占唤醒，Jest 里在 teardown
// 后触发（对已卸载组件 settle）致进程 exit 1。
// 验收口径（本文件锁定）：
//  1) 关骨架（loading 态返回）清对冲定时器；
//  2) 新一轮取址顶替旧轮（beginSourceSwitch 作废旧轮）清旧轮定时器，
//     且新轮定时器不受影响（池照常启动）；
//  3) 关播放器链（报错自动切源骨架返回、连旧播放器一并关）清池截止
//     定时器；
//  4) 重试延长轮关骨架同时清池截止+延长封顶两只定时器；
//  5) teardown（卸载）时在途 resolver 定时器被清理——进程干净退出
//     的前提（假时钟下以句柄被 clearTimeout 为证：真时钟同句柄即
//     不再持有事件循环、不会在 teardown 后触发回调）；
//  6) teardown 时池 attempt 还在排队等全局请求槽（候选 >8，排队
//     attempt 取槽后才运行）：卸载后取槽不得扇出搜索。2026-12-23
//     主线①b 起 hedge 不再 abort 在途、startHedge 只作节拍不登记
//     定时器，本条断言面随之改为登记面（无新 600–1000ms 定时器）+
//     行为面（不扇出），锁定卸载作废对排队 attempt 的覆盖不回退。
// 每例同时断言行为面：作废后推进全部预算不启动池搜索、不复活骨架/
// 播放器（代次守卫今天已成立，防修复时弄丢）。
// 性能：deferred/挂死门控+假时钟推进预算，条件等待，无真实 sleep。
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
const hangUntilAbort = (init?: any) =>
  new Promise((_res, rej) => {
    const sig = init?.signal;
    if (sig?.aborted) rej(new Error("AbortError"));
    else sig?.addEventListener?.("abort", () => rej(new Error("AbortError")));
  });

const eps = (host: string, n = 3) =>
  Array.from({ length: n }, (_, i) => `第${i + 1}集$https://${host}/${i + 1}.m3u8`).join("#");
const TITLE = "定时器清理测试剧";
const vod = (id: number, name: string, host: string, extra: any = {}) => ({
  vod_id: id, vod_name: name, vod_pic: `https://img.example.com/${id}.jpg`,
  type_name: "电视剧", vod_year: 2024, vod_actor: "张三", vod_content: "简介",
  vod_play_url: eps(host), ...extra,
});
const vodA = vod(701, TITLE, "a.com");
const vodB = vod(801, TITLE, "b.com");
const homeVod = vod(702, "普通片", "a.com");

// ---- 可变 mock 规则（每例重置）----
let aMode: "hang" | "fail" | "ok" = "hang";
let searchRule: ((host: string, u: string, init?: any) => any) | null = null;
let requested: string[] = [];
const hostOf = (u: string) => /https:\/\/([^/]+)\//.exec(u)?.[1] || "";

const mockFetch = jest.fn(async (url: string, init?: any) => {
  const u = unwrapProxyUrl(String(url));
  requested.push(u);
  if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
  if (u.includes("cms-a.example.com") && u.includes("ids=701")) {
    if (aMode === "hang") return hangUntilAbort(init);
    if (aMode === "fail") return jsonRes({ list: [] });
    return jsonRes({ list: [vodA] });
  }
  if (u.includes("wd=")) {
    const host = hostOf(u);
    if (searchRule) return searchRule(host, u, init);
    if (host === "cms-b.example.com") return jsonRes({ list: [vodB] });
    return jsonRes({ list: [] });
  }
  if (u.includes("ids=")) {
    const host = hostOf(u).replace("cms-", "").replace(".example.com", "");
    return jsonRes({ list: [vod(801, TITLE, `${host}.com`)] });
  }
  if (u.includes("ac=list") || u.includes("ac=videolist")) {
    return jsonRes({ list: [homeVod], class: [{ type_id: 2, type_name: "电视剧" }], pagecount: 1 });
  }
  if (u.endsWith(".m3u8")) return { ok: true, status: 200, json: async () => ({}), text: async () => "#EXTM3U\n#EXTINF:10,\nseg1.ts" };
  if (u.endsWith(".ts")) return { ok: true, status: 206, json: async () => ({}), text: async () => "" };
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
async function seed() {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-feedback-enabled", "1");
  await AsyncStorage.setItem(
    "luna-video-sources",
    JSON.stringify([
      src("A", "cms-a.example.com", { isDefault: true }),
      src("B", "cms-b.example.com"),
      src("C", "cms-c.example.com"),
    ]),
  );
  await AsyncStorage.setItem("luna-watch-history", JSON.stringify([histItem]));
}

// ---- 定时器句柄探针：记录 setTimeout 创建（句柄+延迟）与
// clearTimeout 调用。resolver 三只定时器延迟为单点常量
// 600（对冲）/8000（池截止，2026-12-23 起与重试延长封顶同为
// 8000，按延迟不可区分、合并断言全部 8000 句柄被清），按延迟+创建
// 窗口定位句柄，不断言内部变量名。 ----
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
const timerMark = () => createdTimers.length;
const handlesWithDelay = (delay: number, from: number) =>
  createdTimers.slice(from).filter((r) => r.delay === delay).map((r) => r.handle);
const expectAllCleared = (handles: any[], what: string) => {
  expect(handles.length).toBeGreaterThan(0);
  for (const h of handles) {
    if (!clearedTimers.has(h)) {
      throw new Error(`${what}定时器句柄未被 clearTimeout（作废后仍存活到自然触发）`);
    }
  }
};

beforeEach(async () => {
  aMode = "hang";
  searchRule = null;
  requested = [];
  await seed();
  installFetch(mockFetch as any);
  mockPlayer.replace.mockClear();
  mockPlayer.play.mockClear();
  Object.keys(mockListeners).forEach((k) => delete mockListeners[k]);
});
afterEach(async () => {
  if (restoreTimerSpy) restoreTimerSpy();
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
const searchHosts = () =>
  requested.filter((u) => u.includes("wd=")).map(hostOf);

describe("Low-1 resolver 定时器作废清理", () => {
  it("关骨架：loading 态返回清 600ms 对冲定时器，推进全预算不启池不复活", async () => {
    searchRule = (_h, _u, init) => hangUntilAbort(init);
    const u = await renderHome();
    useFake();
    installTimerSpy();
    const mark = timerMark();
    await act(async () => { fireEvent.press(u.getByLabelText("继续播")); });
    u.getByTestId("player-skeleton-spinner");
    const hedge = handlesWithDelay(600, mark);
    expect(hedge.length).toBeGreaterThan(0); // 对冲定时器已创建（前置成立）
    await act(async () => { fireEvent.press(u.getByLabelText("返回")); });
    expect(u.queryByTestId("player-skeleton")).toBeNull();
    // 清理面先验（推进时钟前）：句柄必须在作废时已被 clearTimeout，
    // 不能等自然触发后 settle 自清冒充清理
    expectAllCleared(hedge, "600ms 对冲");
    await advance(10000);
    // 行为面：作废后回调不得启动换源池/复活骨架/进播放器
    expect(searchHosts()).toEqual([]);
    expect(u.queryByTestId("player-skeleton")).toBeNull();
    expect(u.queryByTestId("player-video-view")).toBeNull();
  });

  it("作废旧轮：loading 骨架选集顶替新一轮，清旧轮对冲定时器且新轮池照常启动", async () => {
    searchRule = (_h, _u, init) => hangUntilAbort(init);
    const u = await renderHome();
    useFake();
    installTimerSpy();
    const mark = timerMark();
    await act(async () => { fireEvent.press(u.getByLabelText("继续播")); });
    u.getByTestId("player-skeleton-spinner");
    const oldHedge = handlesWithDelay(600, mark);
    expect(oldHedge.length).toBeGreaterThan(0);
    // 选集格点第3集：无缓存集表，进 resolver 新一轮（beginSourceSwitch
    // 作废旧轮）。旧轮对冲句柄须被清理，新轮自己的对冲须保留。
    await act(async () => { fireEvent.press(u.getByLabelText("第3集")); });
    u.getByTestId("player-skeleton-spinner");
    expectAllCleared(oldHedge, "旧轮 600ms 对冲");
    await advance(600);
    // 新轮未被误清：600ms 到点换源池启动查源
    expect(searchHosts()).toContain("cms-b.example.com");
    // 收尾关骨架，推进全预算不复活
    await act(async () => { fireEvent.press(u.getByLabelText("返回")); });
    await advance(10000);
    expect(u.queryByTestId("player-skeleton")).toBeNull();
    expect(u.queryByTestId("player-video-view")).toBeNull();
  });

  it("关播放器链：报错自动切源骨架返回清 8000ms 池截止定时器，播放器与骨架均不复活", async () => {
    aMode = "ok";
    const u = await renderHome();
    await fireEvent.press(u.getByLabelText("继续播"));
    await waitFor(() => u.getByTestId("player-video-view"), { timeout: 6000 });
    // 池搜索挂死（只挂 ac=list 查源，探活 ac=videolist 不挂）
    searchRule = (_h, url, init) =>
      url.includes("ac=list") ? hangUntilAbort(init) : jsonRes({ list: [] });
    useFake();
    installTimerSpy();
    const mark = timerMark();
    await emit("statusChange", { status: "error" });
    await act(async () => {});
    u.getByTestId("player-skeleton-spinner"); // 自动切源骨架（origin=player-failed）
    const poolDeadline = handlesWithDelay(8000, mark);
    expect(poolDeadline.length).toBeGreaterThan(0); // 池截止定时器已创建（新口径 8000）
    const searchesBefore = searchHosts().length;
    await act(async () => { fireEvent.press(u.getByLabelText("返回")); });
    expect(u.queryByTestId("player-skeleton")).toBeNull();
    expect(u.queryByTestId("player-video-view")).toBeNull(); // 旧播放器一并关
    await act(async () => {}); // 放行 abort 后请求层 finally 自清微任务
    expectAllCleared(poolDeadline, "8000ms 池截止");
    await advance(10000);
    expect(u.queryByTestId("player-skeleton")).toBeNull();
    expect(u.queryByTestId("player-video-view")).toBeNull();
    expect(searchHosts().length).toBe(searchesBefore); // 无迟到回调再扇出
  });

  it("重试延长轮关骨架：8000ms 池截止与 8000ms 延长封顶定时器同时清理", async () => {
    aMode = "fail";
    searchRule = () => jsonRes({ list: [] });
    const u = await renderHome();
    await fireEvent.press(u.getByLabelText("继续播"));
    await waitFor(() => u.getByLabelText("重试"), { timeout: 6000 });
    // 重试轮：当前源与池全挂死，池截止与延长封顶同为 8000（2026-12-23
    // 新口径）两只定时器同时在途，按延迟不可区分——合并断言窗口内
    // 全部 8000 句柄都须被清（请求层自身 8000 超时 abort 后 finally
    // 自清，不在豁免内，断言强度不降）
    aMode = "hang";
    searchRule = (_h, _u, init) => hangUntilAbort(init);
    useFake();
    installTimerSpy();
    const mark = timerMark();
    await act(async () => { fireEvent.press(u.getByLabelText("重试")); });
    u.getByTestId("player-skeleton-spinner");
    const poolDeadline = handlesWithDelay(8000, mark);
    const extendCap = poolDeadline; // 同延迟合并断言（见上注）
    expect(poolDeadline.length).toBeGreaterThan(1); // 池截止+延长封顶至少两只
    await act(async () => { fireEvent.press(u.getByLabelText("返回")); });
    expect(u.queryByTestId("player-skeleton")).toBeNull();
    await act(async () => {}); // 放行 abort 后请求层 finally 自清微任务
    expectAllCleared(poolDeadline, "重试轮 8000ms 池截止+延长封顶");
    expectAllCleared(extendCap, "重试轮 8000ms 延长封顶");
    await advance(12000);
    expect(u.queryByTestId("player-skeleton")).toBeNull();
    expect(u.queryByTestId("player-video-view")).toBeNull();
  });

  it("teardown：池在途时卸载清 8000ms 池截止定时器，推进全预算无回调触发", async () => {
    searchRule = (_h, _u, init) => hangUntilAbort(init);
    const u = await renderHome();
    useFake();
    installTimerSpy();
    const mark = timerMark();
    await act(async () => { fireEvent.press(u.getByLabelText("继续播")); });
    await advance(600); // 对冲到点，池启动，池截止 8000 在途（新口径）
    expect(searchHosts()).toContain("cms-b.example.com");
    const poolDeadline = handlesWithDelay(8000, mark);
    expect(poolDeadline.length).toBeGreaterThan(0);
    const searchesBefore = searchHosts().length;
    await act(async () => { u.unmount(); });
    // 推进时钟前先验清理：等自然触发 settle 自清不算卸载清理
    expectAllCleared(poolDeadline, "卸载时 8000ms 池截止");
    await advance(10000);
    // 卸载后回调不得再扇出搜索（teardown 后触发即 exit1 来源）
    expect(searchHosts().length).toBe(searchesBefore);
  });

  it("teardown 排队取槽：候选>8 首波 attempt 排队中卸载，卸载后取槽不扇出（hedge 不 abort 新口径）", async () => {
    // 当前源 A + 10 个池候选（首波 8 个 attempt）。当前源详情挂死占
    // 1 个全局槽，池首波 7 个搜索占满余下 7 槽，第 8 个首波 attempt
    // 排队等槽。2026-12-23 起 hedge 不 abort 在途、排队取槽后运行，
    // 故卸载作废必须覆盖排队 attempt：卸载若不 abort/不递增代次，
    // 之后任一在途搜索落定释放槽，排队 attempt 取槽仍会扇出搜索
    // （teardown 后触发）——本条锁定此面，断言强度不变。
    const poolSources = Array.from({ length: 10 }, (_, i) =>
      src(`P${i + 1}`, `cms-p${i + 1}.example.com`),
    );
    await AsyncStorage.setItem(
      "luna-video-sources",
      JSON.stringify([src("A", "cms-a.example.com", { isDefault: true }), ...poolSources]),
    );
    const u = await renderHome();
    // 池搜索全挂死门控；releaseOne 放行第一个已发出的搜索（相关命中
    // 但缺目标第 2 集：不回落 videolist、不 settle，只释放槽位）。
    // 门控同时听 abort：卸载正确 abort 时在途搜索直接落定，放行无-op。
    let releaseOne: (() => void) | null = null;
    searchRule = (_h, _u, init) =>
      new Promise((res, rej) => {
        if (!releaseOne) {
          releaseOne = () =>
            res(jsonRes({ list: [vod(901, TITLE, "x.com", { vod_play_url: eps("x.com", 1) })] }));
        }
        init?.signal?.addEventListener?.("abort", () => rej(new Error("AbortError")));
      });
    useFake();
    installTimerSpy();
    const mark = timerMark();
    await act(async () => { fireEvent.press(u.getByLabelText("继续播")); });
    u.getByTestId("player-skeleton-spinner");
    // 前置：当前源详情已发出并占槽（ids=701 挂死）
    expect(requested.some((r) => r.includes("ids=701"))).toBe(true);
    await advance(600); // 对冲到点，池启动
    const issuedBefore = searchHosts();
    // 前置：首波 8 个 attempt 只发出 7 个搜索（1 当前源 + 7 池 = 8 槽满），
    // 第 8 个首波 attempt 确在排队等槽
    expect(new Set(issuedBefore).size).toBe(7);
    expect(releaseOne).not.toBeNull();
    const hedgeRange = (from: number) =>
      createdTimers.slice(from).filter((r) => r.delay >= 600 && r.delay <= 1000).length;
    expect(hedgeRange(mark)).toBeGreaterThan(0); // 600ms 对冲定时器已登记（探针前置成立）
    await act(async () => { u.unmount(); });
    const afterUnmountMark = timerMark();
    const searchesAtUnmount = searchHosts().length;
    // 卸载后放行一个在途搜索释放槽位：排队 attempt 随即取槽
    await act(async () => { releaseOne?.(); });
    await advance(1); // 放行取槽回调微任务链
    const hedgeTimersAfterUnmount = hedgeRange(afterUnmountMark);
    const searchesAfterUnmount = searchHosts().slice(searchesAtUnmount);
    await advance(1500); // 越过旧 hedge 窗口上限 1000：连锁扇出必已发生（若有）
    const searchesAfterHedgeWindow = searchHosts().slice(searchesAtUnmount);
    try {
      // 登记面+行为面一次断言，红时 diff 同时示残留：卸载后不得新
      // 登记 600–1000ms 定时器、不得扇出排队 attempt 的搜索，旧
      // hedge 窗口过后也不得有连锁扇出（第二波 attempt 搜索）
      expect({
        hedgeTimersAfterUnmount,
        searchesAfterUnmount,
        searchesAfterHedgeWindow,
      }).toEqual({
        hedgeTimersAfterUnmount: 0,
        searchesAfterUnmount: [],
        searchesAfterHedgeWindow: [],
      });
    } finally {
      // 排空全部挂死请求/排队超时释放全局槽，防红态泄漏污染后续用例
      await advance(30000);
    }
  });
});
