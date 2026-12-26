// QA 用例先行（2026-12-26 Lu 定 S6 继续区骨架，只改测试不改业务代码）。
// 契约（Developer 按此实现）：骨架期（水合未落定/品牌门超时未知期）
// 先读本地继续观看记录（luna-watch-history）决定继续区显隐，不等
// 其余水合键落定：
//  - 有未看完记录（progress<100）-> 继续区占位（区头+
//    home-skeleton-continue 骨架卡），落定后真卡替换不跳版；
//  - 无记录/空数组/全部看完 -> 无继续区头、无骨架占位，落定后
//    仍无（全程不出现、不跳版）；
//  - 读失败（getItem reject）兜底 = 不占骨架 + 现口径 FailureRow
//    「加载失败，点击重试」（断言明确，不二选一）；
//  - 坏 JSON/非数组按现口径回空 ok -> 无占位、无失败行。
// 其余区（最新 12 骨架）不受继续区决策影响。
import { act, cleanup, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Dimensions } from "react-native";
import * as SafeArea from "react-native-safe-area-context";
import App from "../App";
import { setProxyBases } from "../src/data";
import { installFetch, jsonRes, makeFetchMock } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);
jest.mock("expo-video", () => {
  const React = require("react");
  const { View } = require("react-native");
  return {
    useVideoPlayer: jest.fn(() => ({
      currentTime: 0, duration: 100, bufferedPosition: 0, volume: 1, muted: false,
      playbackRate: 1, loop: false, maxResolution: null, subtitleTrack: null,
      availableVideoTracks: [], availableSubtitleTracks: [],
      play: jest.fn(), pause: jest.fn(), replace: jest.fn(), replay: jest.fn(),
      seekBy: jest.fn(),
      addListener: jest.fn(() => ({ remove: jest.fn() })),
    })),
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

const WAIT = { timeout: 10000 };
const origGetItem = AsyncStorage.getItem.bind(AsyncStorage);
const FAST = { id: "s-fast", name: "快源", api: "https://fast.example.com/api", enabled: true, isDefault: true };
const vods = (prefix: string, n: number, base = 100) =>
  Array.from({ length: n }, (_, i) => ({
    vod_id: base + i + 1, vod_name: `${prefix}${i + 1}`, vod_pic: "",
    type_name: "电视剧", vod_year: 2024, vod_play_url: "第1集$https://a.com/1.m3u8",
  }));
const CLASSES = [{ type_id: 2, type_name: "电视剧" }];
const HIST = [{
  id: "cms-701", title: "继续片", poster: "https://img.example.com/p701.jpg",
  category: "电视剧", progress: 40, currentEpisode: 2, episodes: 3,
  watchedAt: Date.now(), timeLeft: "", cmsId: "701",
  cmsSourceApi: FAST.api, cmsSourceName: "快源",
}];
const seedHome = async (historyRaw: string | null) => {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-video-sources", JSON.stringify([FAST]));
  await AsyncStorage.setItem(
    "luna-recommend-settings",
    JSON.stringify({ recommendOn: false, adultFilter: true, hideAdultSource: false }),
  );
  if (historyRaw !== null) await AsyncStorage.setItem("luna-watch-history", historyRaw);
  setProxyBases("", "");
};
const fetchLatest = () =>
  installFetch(makeFetchMock(async () =>
    jsonRes({ list: vods("快片", 12, 100), class: CLASSES, pagecount: 1 })));
const skelOf = (utils: any, kind: "continue" | "latest") =>
  utils.queryAllByTestId(`home-skeleton-${kind}`, { includeHiddenElements: true });
const flush = async (rounds = 12) => {
  for (let i = 0; i < rounds; i++) await act(async () => { await Promise.resolve(); });
};
// 品牌门定格：捕获 3000ms 定时器单独触发，进 unknown 骨架壳
const captureBootGate = () => {
  const timers: Array<{ cb: any; ms: number }> = [];
  const fakeSetTimeout = globalThis.setTimeout;
  (globalThis as any).setTimeout = (cb: any, ms: number, ...args: any[]) => {
    timers.push({ cb, ms });
    return (fakeSetTimeout as any)(cb, ms, ...args);
  };
  return {
    fire: async () => {
      (globalThis as any).setTimeout = fakeSetTimeout;
      const boots = timers.filter((t) => t.ms === 3000);
      expect(boots.length).toBeGreaterThanOrEqual(1);
      await act(async () => { boots.forEach((t) => t.cb()); });
      await flush();
    },
  };
};
const useFake = () =>
  jest.useFakeTimers({
    doNotFake: ["requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
      "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime"] as any,
  });
// 历史键先行返回、其余键门控挂起：模拟骨架期先读本地记录
const gateOthers = () => {
  let release!: () => void;
  const promise = new Promise<void>((res) => { release = res; });
  (AsyncStorage as any).getItem = async (key: string) => {
    if (key !== "luna-watch-history") await promise;
    return origGetItem(key);
  };
  return { release: async () => { release(); await flush(); } };
};

const mockInsets = (SafeArea as any).useSafeAreaInsets() as any;
beforeEach(async () => {
  Dimensions.set({
    window: { width: 390, height: 844, scale: 2, fontScale: 1 },
    screen: { width: 390, height: 844, scale: 2, fontScale: 1 },
  } as any);
  Object.assign(mockInsets, { top: 0, left: 0, bottom: 0, right: 0 });
  (AsyncStorage as any).getItem = origGetItem;
});
afterEach(async () => {
  await act(async () => { cleanup(); });
  (AsyncStorage as any).getItem = origGetItem;
  jest.clearAllTimers();
  jest.useRealTimers();
});

describe("S6 继续区骨架：先读本地记录决定显隐（修前红）", () => {
  it("S6a 有未看完记录：骨架期继续区占位（区头+骨架卡），落定真卡替换、最新骨架不受影响", async () => {
    await seedHome(JSON.stringify(HIST));
    fetchLatest();
    const gate = gateOthers();
    useFake();
    const boot = captureBootGate();
    const utils: any = await render(<App />);
    await boot.fire();
    // 骨架期：继续区占位在场（先读记录决定），最新 12 骨架照常
    utils.getByText("继续观看", { includeHiddenElements: true });
    expect(skelOf(utils, "continue").length).toBeGreaterThanOrEqual(1);
    expect(skelOf(utils, "latest")).toHaveLength(12);
    jest.useRealTimers();
    await gate.release();
    await waitFor(() => utils.getByText("继续片"), WAIT);
    expect(skelOf(utils, "continue")).toHaveLength(0);
    utils.getByText("继续观看"); // 区头全程在场，不跳版
  }, 20000);

  it("S6b 无记录（空数组）：骨架期无继续区头无占位，落定后仍无（全程不跳版）", async () => {
    await seedHome(JSON.stringify([]));
    fetchLatest();
    const gate = gateOthers();
    useFake();
    const boot = captureBootGate();
    const utils: any = await render(<App />);
    await boot.fire();
    expect(utils.queryByText("继续观看", { includeHiddenElements: true })).toBeNull();
    expect(skelOf(utils, "continue")).toHaveLength(0);
    expect(skelOf(utils, "latest")).toHaveLength(12);
    jest.useRealTimers();
    await gate.release();
    await waitFor(() => utils.getByText("快片12"), WAIT);
    expect(utils.queryByText("继续观看")).toBeNull();
    expect(skelOf(utils, "continue")).toHaveLength(0);
  }, 20000);

  it("S6c 无记录键（从未存过）：同无占位，落定后无继续区", async () => {
    await seedHome(null);
    fetchLatest();
    const gate = gateOthers();
    useFake();
    const boot = captureBootGate();
    const utils: any = await render(<App />);
    await boot.fire();
    expect(utils.queryByText("继续观看", { includeHiddenElements: true })).toBeNull();
    expect(skelOf(utils, "continue")).toHaveLength(0);
    jest.useRealTimers();
    await gate.release();
    await waitFor(() => utils.getByText("快片12"), WAIT);
    expect(utils.queryByText("继续观看")).toBeNull();
  }, 20000);

  it("S6d 全部看完（progress=100）：无占位无区头（边界）", async () => {
    await seedHome(JSON.stringify([{ ...HIST[0], progress: 100 }]));
    fetchLatest();
    const gate = gateOthers();
    useFake();
    const boot = captureBootGate();
    const utils: any = await render(<App />);
    await boot.fire();
    expect(utils.queryByText("继续观看", { includeHiddenElements: true })).toBeNull();
    expect(skelOf(utils, "continue")).toHaveLength(0);
    jest.useRealTimers();
    await gate.release();
    await waitFor(() => utils.getByText("快片12"), WAIT);
    expect(utils.queryByText("继续观看")).toBeNull();
  }, 20000);

  it("S6e 混合记录（1看完+1未看完）：占位在场，落定只显未看完真卡", async () => {
    await seedHome(JSON.stringify([
      { ...HIST[0], id: "cms-702", title: "看完片", progress: 100 },
      HIST[0],
    ]));
    fetchLatest();
    const gate = gateOthers();
    useFake();
    const boot = captureBootGate();
    const utils: any = await render(<App />);
    await boot.fire();
    expect(skelOf(utils, "continue").length).toBeGreaterThanOrEqual(1);
    jest.useRealTimers();
    await gate.release();
    await waitFor(() => utils.getByText("继续片"), WAIT);
    expect(utils.queryByText("看完片")).toBeNull();
    expect(skelOf(utils, "continue")).toHaveLength(0);
  }, 20000);

  it("S6f 读失败兜底：不占骨架 + FailureRow 现口径，不永久骨架不白屏", async () => {
    await seedHome(JSON.stringify(HIST));
    fetchLatest();
    (AsyncStorage as any).getItem = async (key: string) => {
      if (key === "luna-watch-history") throw new Error("storage read fail");
      return origGetItem(key);
    };
    const utils: any = await render(<App />);
    await waitFor(
      () => expect(utils.queryAllByText("加载失败，点击重试").length).toBeGreaterThanOrEqual(1),
      WAIT,
    );
    expect(skelOf(utils, "continue")).toHaveLength(0);
    expect(utils.queryByText("继续片")).toBeNull();
    await waitFor(() => utils.getByText("快片12"), WAIT); // 其余区正常落定
  }, 20000);

  it("S6g 坏 JSON 兜底：无占位无失败行，首页正常（现口径回空自愈）", async () => {
    await seedHome("{bad json");
    fetchLatest();
    const gate = gateOthers();
    useFake();
    const boot = captureBootGate();
    const utils: any = await render(<App />);
    await boot.fire();
    expect(skelOf(utils, "continue")).toHaveLength(0);
    expect(utils.queryByText("继续观看", { includeHiddenElements: true })).toBeNull();
    jest.useRealTimers();
    await gate.release();
    await waitFor(() => utils.getByText("快片12"), WAIT);
    expect(utils.queryByText("加载失败，点击重试")).toBeNull();
    expect(utils.queryByText("继续观看")).toBeNull();
  }, 20000);

  it("S6h 非数组 JSON（对象）兜底：无占位，落定无继续区", async () => {
    await seedHome(JSON.stringify({ title: "继续片", progress: 40 }));
    fetchLatest();
    const gate = gateOthers();
    useFake();
    const boot = captureBootGate();
    const utils: any = await render(<App />);
    await boot.fire();
    expect(skelOf(utils, "continue")).toHaveLength(0);
    jest.useRealTimers();
    await gate.release();
    await waitFor(() => utils.getByText("快片12"), WAIT);
    expect(utils.queryByText("继续观看")).toBeNull();
  }, 20000);
});
