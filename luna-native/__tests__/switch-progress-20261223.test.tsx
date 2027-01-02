// QA 用例（2026-12-23 口径改版，Lu 已确认失败页 A：换源只转圈、
// 进度进日志；原「已查 N/M 个源」进度 UI 口径废止，本文件 4 红预期
// 即按新口径改写，修前应红、修后转绿）。只 QA 改用例，不改业务代码。
// 断言即验收标准：
// ① 换源进行中只转圈：spinner 在，界面无「已查 N/M 个源」、无
//    「正在切换到最快源…已等X秒」、无慢提示文字；
// ② 进度进诊断日志：池启动记 0/M、候选逐个落定记 1/M、2/M…
//    （日志文本含「已查 N/M」或「进度…N/M」），M=本轮换源池候选数
//    （排除当前源、排除 unsupported/circuit 被跳过源），N=已落定数；
// ③ 返回全程可点并取消本轮，迟到赢家不打开播放器、不落失败态；
// ④ 8 秒封顶落失败页 A：渐变重试单钮+顶栏单返回，无切换最快源、
//    无提示词，转圈消失，返回可达退出、busy 不锁死。
// 性能/CI 稳定：deferred 门控逐个放行候选、假时钟推进 hedge/封顶，
// 无固定真实 sleep。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App, { __setSearchDebounceMsForTest } from "../App";
import { setProxyBases, setSourceRoutes } from "../src/data";
import { getFeedbackLogs, resetFeedbackState } from "../src/feedbackLog";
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

const res = (body: any, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
});
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
const hangUntilAbort = (init?: any) =>
  new Promise((_res, rej) => {
    const sig = init?.signal;
    if (sig?.aborted) rej(Object.assign(new Error("aborted"), { name: "AbortError" }));
    else sig?.addEventListener?.("abort", () =>
      rej(Object.assign(new Error("aborted"), { name: "AbortError" })));
  });
const gated = (gate: ReturnType<typeof deferred<any>>, init?: any) =>
  Promise.race([gate.promise, hangUntilAbort(init)]);

const TITLE = "换源进度剧";
const winnerVod = (id: number, host: string) => ({
  vod_id: id, vod_name: TITLE, vod_pic: "https://img.example.com/p.jpg",
  type_name: "电视剧", vod_year: 2024, vod_actor: "张三", vod_content: "简介",
  vod_play_url: [1, 2, 3].map((n) => `第${n}集$https://${host}/${n}/index.m3u8`).join("#"),
});
const api = (h: string) => `https://cms-${h}.example.com/api`;
const src = (h: string, extra: any = {}) => ({
  id: h, name: `源${h.toUpperCase()}`, api: api(h), enabled: true, ...extra,
});
const histItem = {
  id: "cms-701", title: TITLE, poster: "https://img.example.com/p.jpg",
  category: "电视剧", progress: 40, currentEpisode: 2, episodes: 3, year: "2024",
  watchedAt: Date.now(), timeLeft: "", cmsId: "701",
  cmsSourceApi: api("a"), cmsSourceName: "源A",
};

type Entry = { u: string; aborted: boolean };
let requested: Entry[] = [];
let rule: ((u: string, init?: any) => any) | null = null;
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
  if (u.includes("search_subjects")) return res({ subjects: [] });
  // 2026-12-31 验可播：池赢家 d.com 清单+分片可达才开播（旧 mock 流落空期望开播已废）
  if (u.includes("d.com/") && u.endsWith(".m3u8")) return { ok: true, status: 200, headers: { get: () => "application/vnd.apple.mpegurl" }, json: async () => ({}), text: async () => "#EXTM3U\n#EXTINF:6,\nseg1.ts\n" };
  if (u.includes("d.com/") && u.endsWith(".ts")) return { ok: true, status: 206, headers: { get: () => "video/mp2t" }, json: async () => ({}), text: async () => "\x47\x40\x00\x10segment" }; // CR-20261231 分片非空（空体 unknown 不落赢家）
  return res({ list: [], class: [] });
});
const wdFrom = (h: string) =>
  requested.filter((e) => e.u.includes(`cms-${h}.example.com`) && e.u.includes("wd="));

async function seed(opts: { sources?: any[]; health?: any } = {}) {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-video-sources", JSON.stringify(opts.sources ?? [
    src("a", { isDefault: true }), src("b"), src("c"), src("d"),
  ]));
  await AsyncStorage.setItem("luna-watch-history", JSON.stringify([histItem]));
  if (opts.health) await AsyncStorage.setItem("luna-source-health", JSON.stringify(opts.health));
}

const useFake = () =>
  jest.useFakeTimers({
    doNotFake: ["requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
      "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime"] as any,
  });
const advance = async (ms: number) => {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  await act(async () => {});
};
/** 只转圈：spinner 在，界面无任何进度/取址文字 */
const expectSpinnerOnly = (u: any) => {
  expect(u.queryByTestId("player-skeleton-spinner")).toBeTruthy();
  expect(u.queryByText(/已查 \d+\/\d+ 个源/)).toBeNull();
  expect(u.queryByText(/正在切换到最快源/)).toBeNull();
  expect(u.queryByText(/正在从.+取播放地址/)).toBeNull();
  expect(u.queryByText(/源站较慢/)).toBeNull();
};
/** 进度进日志：某条日志含「已查 N/M」或「进度…N/M」 */
const expectLogProgress = (done: number, total: number) => {
  const msgs = getFeedbackLogs().map((e) => e.message);
  expect(msgs.some((m) => new RegExp(`(已查|进度)[^\\n]*\\b${done}/${total}\\b`).test(m)))
    .toBe(true);
};
const expectBackEnabled = (u: any) => {
  const back = u.getByLabelText("返回");
  expect(back.props.accessibilityState?.disabled).not.toBe(true);
  expect(back.props.disabled).not.toBe(true);
  return back;
};
/** 继续播进骨架并推进到 hedge 启池（当前源 ids 须由 rule 门控挂起） */
const startAutoSwitch = async (u: any) => {
  await waitFor(() => u.getByLabelText("继续播"), { timeout: 6000 });
  useFake();
  await act(async () => { fireEvent.press(u.getByLabelText("继续播")); });
  await advance(600); // hedge 到点，换源池启动
  await advance(0);
};

beforeEach(async () => {
  __setSearchDebounceMsForTest(0);
  requested = [];
  rule = null;
  await seed();
  await resetFeedbackState();
  installFetch(mockFetch as any);
  mockPlayer.replace.mockClear();
});
afterEach(async () => {
  __setSearchDebounceMsForTest(500);
  setProxyBases("", "");
  setSourceRoutes({});
  jest.useRealTimers();
  await act(async () => { cleanup(); });
});

describe("换源只转圈、进度进日志（随落定更新）", () => {
  it("自动换源：池启动日志 0/3，候选逐个落定日志 1/3→2/3，界面只转圈，赢家开播后转圈消失", async () => {
    const aGate = deferred<any>();
    const bGate = deferred<any>();
    const cGate = deferred<any>();
    const dGate = deferred<any>();
    rule = (u, init) => {
      if (u.includes("cms-a") && u.includes("ids=")) return gated(aGate, init);
      if (u.includes("wd=") && u.includes("cms-b")) return gated(bGate, init);
      if (u.includes("wd=") && u.includes("cms-c")) return gated(cGate, init);
      if (u.includes("wd=") && u.includes("cms-d")) return gated(dGate, init);
      if (u.includes("cms-d") && u.includes("ids=")) return res({ list: [winnerVod(801, "d.com")] });
      return undefined;
    };
    const u = await render(<App />);
    await startAutoSwitch(u);
    expectSpinnerOnly(u);
    expectLogProgress(0, 3);
    expectBackEnabled(u);
    await act(async () => { bGate.resolve(res({ list: [] })); });
    await advance(0);
    expectSpinnerOnly(u);
    expectLogProgress(1, 3);
    expectBackEnabled(u);
    await act(async () => { cGate.resolve(res({ list: [] })); });
    await advance(0);
    expectSpinnerOnly(u);
    expectLogProgress(2, 3);
    await act(async () => { dGate.resolve(res({ list: [winnerVod(801, "d.com")] })); });
    await advance(50);
    expect(u.queryByTestId("player-video-view")).toBeTruthy();
    expect(u.queryByText(/已查 \d+\/\d+ 个源/)).toBeNull();
    aGate.resolve(res({ list: [] }));
  });

  it("异常：unsupported 硬排除不计入 M，搜索熔断进观察档计入 M，日志进度 0/3→1/3", async () => {
    await seed({
      sources: [src("a", { isDefault: true }), src("b"), src("c"), src("d"), src("e")],
      health: {
        [api("b")]: { fails: 1, lastMs: 100, lastOkAt: Date.now(), unsupportedSearch: true },
        [api("c")]: { fails: 2, lastMs: 8000, lastFailAt: Date.now() },
      },
    });
    const aGate = deferred<any>();
    const cGate = deferred<any>();
    const dGate = deferred<any>();
    const eGate = deferred<any>();
    rule = (u, init) => {
      if (u.includes("cms-a") && u.includes("ids=")) return gated(aGate, init);
      if (u.includes("wd=") && u.includes("cms-c")) return gated(cGate, init);
      if (u.includes("wd=") && u.includes("cms-d")) return gated(dGate, init);
      if (u.includes("wd=") && u.includes("cms-e")) return gated(eGate, init);
      return undefined;
    };
    const u = await render(<App />);
    await startAutoSwitch(u);
    expectSpinnerOnly(u);
    // 第六批：c 搜索熔断进观察档（主档 d/e<4 补入）计入 M=3；
    // b 不支持搜索仍硬排除、零请求、不计入
    expectLogProgress(0, 3);
    expect(wdFrom("b")).toEqual([]);
    await act(async () => { dGate.resolve(res({ list: [] })); });
    await advance(0);
    expectSpinnerOnly(u);
    expectLogProgress(1, 3);
    await act(async () => { fireEvent.press(expectBackEnabled(u)); });
    expect(u.queryByTestId("player-skeleton")).toBeNull();
    aGate.resolve(res({ list: [] }));
    cGate.resolve(res({ list: [] }));
    eGate.resolve(res({ list: [] }));
  });
});

describe("换源中返回全程可点并取消本轮", () => {
  it("已落定 1/3 时点返回：骨架退出，迟到赢家不打开播放器、不落失败态", async () => {
    const aGate = deferred<any>();
    const bGate = deferred<any>();
    const cGate = deferred<any>();
    const dGate = deferred<any>();
    rule = (u, init) => {
      if (u.includes("cms-a") && u.includes("ids=")) return gated(aGate, init);
      if (u.includes("wd=") && u.includes("cms-b")) return gated(bGate, init);
      if (u.includes("wd=") && u.includes("cms-c")) return gated(cGate, init);
      if (u.includes("wd=") && u.includes("cms-d")) return gated(dGate, init);
      if (u.includes("cms-d") && u.includes("ids=")) return res({ list: [winnerVod(801, "d.com")] });
      return undefined;
    };
    const u = await render(<App />);
    await startAutoSwitch(u);
    await act(async () => { bGate.resolve(res({ list: [] })); });
    await advance(0);
    expectSpinnerOnly(u);
    expectLogProgress(1, 3);
    await act(async () => { fireEvent.press(expectBackEnabled(u)); });
    await advance(0);
    expect(u.queryByTestId("player-skeleton")).toBeNull();
    expect(u.queryByLabelText("继续播")).toBeTruthy();
    // 取消后迟到赢家/其余候选落定不得复活骨架或打开播放器
    await act(async () => {
      cGate.resolve(res({ list: [] }));
      dGate.resolve(res({ list: [winnerVod(801, "d.com")] }));
      aGate.resolve(res({ list: [winnerVod(701, "a.com")] }));
    });
    await advance(100);
    expect(u.queryByTestId("player-video-view")).toBeNull();
    expect(u.queryByTestId("player-skeleton")).toBeNull();
    expect(u.queryByLabelText("切换最快源")).toBeNull();
    expect(u.queryByLabelText("重试")).toBeNull();
  });
});

describe("换源 8 秒封顶落失败页 A（重试单钮+顶栏单返回）", () => {
  it("池启动后 7999ms 仍只转圈且返回可点，8000ms 落失败页A、转圈消失、返回退出", async () => {
    rule = (u, init) => {
      if (u.includes("ids=") || u.includes("wd=")) return hangUntilAbort(init);
      return undefined;
    };
    const u = await render(<App />);
    await startAutoSwitch(u);
    await advance(7999);
    expectSpinnerOnly(u);
    expectLogProgress(0, 3);
    expect(u.queryByLabelText("切换最快源")).toBeNull();
    expect(u.queryByLabelText("重试")).toBeNull();
    expectBackEnabled(u);
    await advance(2);
    expect(u.getAllByLabelText("重试")).toHaveLength(1);
    expect(u.getAllByLabelText("返回")).toHaveLength(1);
    expect(u.queryByLabelText("切换最快源")).toBeNull();
    expect(u.queryByText(/当前源无法播放|源站响应超时|所有源均未找到|没有其他可用源/)).toBeNull();
    expect(u.queryByTestId("player-skeleton-spinner")).toBeNull();
    expect(u.queryByText(/已查 \d+\/\d+ 个源/)).toBeNull();
    await act(async () => { fireEvent.press(u.getByLabelText("返回")); });
    await advance(0);
    expect(u.queryByTestId("player-skeleton")).toBeNull();
  });
});
