// QA 用例（测试先行，2026-12-23 Low：换源日志 M 口径一致）
// 只 QA 改用例，不改业务代码。修前应红、修后转绿。
// 现状不一致：池候选超过上限 16（planSwitchPool 截断）时，
//   「播放取址 开始 候选池=19个」「换源池启动 候选=19个」记未截断
//   pool.length，而「换源进度 已查 0/16 个源」记截断后 candidates.length，
//   同一轮日志三个 M 两个口径，诊断时对不上账。
// 契约：同一轮换源所有日志的 M 统一为实际参与本轮的候选数
//   （排除当前源/unsupported/circuit 跳过、截断 16 后），即进度日志
//   的 M；开始/池启动日志不得再报未截断数。
// 性能/CI 稳定：候选请求挂起门控 + 假时钟推进 hedge，无真实 sleep。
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

const res = (body: any) => ({
  ok: true, status: 200,
  json: async () => body, text: async () => JSON.stringify(body),
});
const hangUntilAbort = (init?: any) =>
  new Promise((_res, rej) => {
    const sig = init?.signal;
    if (sig?.aborted) rej(Object.assign(new Error("aborted"), { name: "AbortError" }));
    else sig?.addEventListener?.("abort", () =>
      rej(Object.assign(new Error("aborted"), { name: "AbortError" })));
  });

const TITLE = "换源日志口径剧";
const api = (i: number) => `https://cms-${i}.example.com/api`;
// 当前源 0 + 候选 19 个（>上限 16，截断后实际参与 16）
const sources = Array.from({ length: 20 }, (_, i) => ({
  id: `s${i}`, name: `源${i}`, api: api(i), enabled: true,
  ...(i === 0 ? { isDefault: true } : {}),
}));
const histItem = {
  id: "cms-701", title: TITLE, poster: "https://img.example.com/p.jpg",
  category: "电视剧", progress: 40, currentEpisode: 2, episodes: 3, year: "2024",
  watchedAt: Date.now(), timeLeft: "", cmsId: "701",
  cmsSourceApi: api(0), cmsSourceName: "源0",
};
const mockFetch = jest.fn(async (url: string, init?: any) => {
  const u = unwrapProxyUrl(String(url));
  if (u.includes("ids=") || u.includes("wd=")) return hangUntilAbort(init);
  if (u.includes("search_subjects")) return res({ subjects: [] });
  return res({ list: [], class: [] });
});

beforeEach(async () => {
  __setSearchDebounceMsForTest(0);
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-video-sources", JSON.stringify(sources));
  await AsyncStorage.setItem("luna-watch-history", JSON.stringify([histItem]));
  await resetFeedbackState();
  installFetch(mockFetch as any);
});
afterEach(async () => {
  __setSearchDebounceMsForTest(500);
  setProxyBases("", "");
  setSourceRoutes({});
  jest.useRealTimers();
  await act(async () => { cleanup(); });
});

describe("Low 换源日志 M 口径一致（候选超上限截断时）", () => {
  it("开始/池启动/进度三处日志 M 同为截断后实际候选数 16", async () => {
    const u = await render(<App />);
    await waitFor(() => u.getByLabelText("继续播"), { timeout: 6000 });
    jest.useFakeTimers({
      doNotFake: ["requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
        "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime"] as any,
    });
    await act(async () => { fireEvent.press(u.getByLabelText("继续播")); });
    await act(async () => { await jest.advanceTimersByTimeAsync(600); });
    await act(async () => {});

    const msgs = getFeedbackLogs().map((e) => e.message);
    const start = msgs.find((m) => m.includes("播放取址 开始"));
    const poolStart = msgs.find((m) => m.includes("换源池启动"));
    const progress = msgs.find((m) => m.includes("换源进度"));
    // 三处日志都须存在（进度进日志口径不回退）
    expect(start).toBeTruthy();
    expect(poolStart).toBeTruthy();
    expect(progress).toBeTruthy();
    // M 统一 = 16（19 候选截断上限），不得出现未截断 19
    expect(progress).toContain("已查 0/16 个源");
    expect(start).toContain("候选池=16个");
    expect(poolStart).toContain("候选=16个");
    expect(msgs.some((m) => /候选池=19个|候选=19个/.test(m))).toBe(false);
    // 界面仍只转圈（保护基线）
    expect(u.queryByTestId("player-skeleton-spinner")).toBeTruthy();
    expect(u.queryByText(/已查 \d+\/\d+ 个源/)).toBeNull();
  });
});
