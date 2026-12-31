import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Share } from "react-native";
import App from "../App";
import { flushAsync, installFetch, makeFetchMock, playableStreamRes } from "./mock-fetch";
import { checkStreamAlive } from "../src/probe";
import { fetchWithTimeout } from "../src/data";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);
// 等待预算与横屏套件对齐（CR-20261220）：全量负载下 waitFor 默认 ~1s
// 不够（同款 openPlayer 链 5s 已在 CI 复发超时），helper 统一 10s。
const WAIT = { timeout: 10000 };
const mockSetBrightness = jest.fn(async (_v: number) => {});
jest.mock("expo-brightness", () => ({
  getBrightnessAsync: async () => 0.8,
  setBrightnessAsync: (v: number) => mockSetBrightness(v),
  useSystemBrightnessAsync: async () => {},
}));

// expo-video mock（同 player.test.tsx）
const mockListeners: Record<string, Array<(p: any) => void>> = {};
const mockPlayer: any = {
  currentTime: 0,
  duration: 100,
  bufferedPosition: 0,
  volume: 0.5,
  muted: false,
  playbackRate: 1,
  loop: false,
  maxResolution: null,
  subtitleTrack: null,
  availableVideoTracks: [],
  availableSubtitleTracks: [],
  play: jest.fn(),
  pause: jest.fn(),
  replace: jest.fn(),
  replay: jest.fn(),
  seekBy: jest.fn((s: number) => {
    mockPlayer.currentTime += s;
  }),
  addListener: jest.fn((ev: string, cb: (p: any) => void) => {
    (mockListeners[ev] ||= []).push(cb);
    return { remove: jest.fn() };
  }),
};
jest.mock("expo-video", () => {
  const React = require("react");
  const { View: V } = require("react-native");
  return {
    useVideoPlayer: jest.fn((_src: any, setup?: any) => {
      if (setup) setup(mockPlayer);
      return mockPlayer;
    }),
    VideoView: React.forwardRef((props: any, ref: any) => {
      React.useImperativeHandle(ref, () => ({
        enterFullscreen: jest.fn(),
        exitFullscreen: jest.fn(),
        startPictureInPicture: jest.fn(),
        stopPictureInPicture: jest.fn(),
      }));
      return <V {...props} />;
    }),
    isPictureInPictureSupported: () => false,
  };
});

const eps3 = [1, 2, 3].map((n) => `第${n}集$https://a.com/${n}.m3u8`).join("#");
const mockFetch = makeFetchMock(async (u) => {
  if (u.includes("ids="))
    return { ok: true, status: 200, json: async () => ({ list: [{ vod_id: 601, vod_name: "播放测试剧", vod_pic: "", type_name: "电视剧", vod_year: 2024, vod_play_url: eps3 }] }), text: async () => "" };
  if ((u.includes("ac=list") || u.includes("ac=videolist")))
    return { ok: true, status: 200, json: async () => ({ list: [{ vod_id: 601, vod_name: "播放测试剧", vod_pic: "", type_name: "电视剧", vod_year: 2024, vod_hits: 10, vod_play_url: eps3 }], class: [{ type_id: 2, type_name: "电视剧" }], pagecount: 1 }), text: async () => "" };
  if (u.includes("search_subjects")) return { ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" };
  // CR-20261231 验可播：清单+非空分片（旧 mock 流 404 永不进播放器）
  const stream = playableStreamRes(u);
  if (stream) return stream;
  return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
});

beforeEach(async () => {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem(
    "luna-video-sources",
    JSON.stringify([{ id: "s1", name: "测试源", api: "https://cms.example.com/api", enabled: true, isDefault: true }]),
  );
  installFetch(mockFetch);
  mockSetBrightness.mockClear();
  mockSetBrightness.mockImplementation(async () => {});
  mockPlayer.currentTime = 0;
  mockPlayer.volume = 0.5;
  mockPlayer.seekBy.mockClear();
  Object.keys(mockListeners).forEach((k) => delete mockListeners[k]);
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const openPlayer = async (utils: any) => {
  // 先等挂载竞速落定（首页卡上屏）再点分类，不与挂载期取源抢跑
  await waitFor(() => utils.getByText("播放测试剧"), WAIT);
  await fireEvent.press(utils.getByLabelText("分类"));
  await waitFor(() => utils.getByText("播放测试剧"), WAIT);
  await fireEvent.press(utils.getByLabelText("播放测试剧"));
  await waitFor(() => utils.getByText(/播放第1集/), WAIT);
  await fireEvent.press(utils.getByText(/播放第1集/));
  await waitFor(() => utils.getByLabelText("暂停"), WAIT);
};
// 手势层 = 带 onResponderGrant 且非进度条（无 accessibilityLabel）的 View
const gestureZone = (utils: any) => {
  const hits: any[] = [];
  const walk = (n: any) => {
    if (!n || typeof n !== "object") return;
    if (n.props?.onResponderGrant && n.props?.onResponderMove && !n.props?.accessibilityLabel) hits.push(n);
    (n.children || []).forEach(walk);
  };
  walk(utils.container);
  return hits[0];
};
const touch = async (zone: any, type: string, x: number, y: number) => {
  const ts = Date.now();
  await fireEvent(zone, type, {
    nativeEvent: {
      locationX: x,
      locationY: y,
      pageX: x,
      pageY: y,
      timestamp: ts,
      touches: [{ identifier: 0, locationX: x, locationY: y, pageX: x, pageY: y }],
      changedTouches: [{ identifier: 0, locationX: x, locationY: y, pageX: x, pageY: y }],
    },
    touchHistory: {
      touchBank: [
        {
          touchActive: type !== "responderRelease",
          startPageX: x,
          startPageY: y,
          currentPageX: x,
          currentPageY: y,
          startTimeStamp: ts,
          currentTimeStamp: ts,
        },
      ],
      numberActiveTouches: type === "responderRelease" ? 0 : 1,
      indexOfSingleActiveTouch: 0,
      mostRecentTimeStamp: ts,
    },
  });
};
// S12 同步（2026-12-26）：缓冲期 seek 排队、出画面后落位；本文件
// 手势 seek 三条改先 ready（非缓冲）再手势，断言不补 ready 即立即
// 落位，保留非缓冲立即守护（排队路径由 batch-c S12a-h 覆盖）。
const emitReady = async () => {
  await act(async () => {
    (mockListeners["statusChange"] || []).forEach((cb) => cb({ status: "readyToPlay" }));
    (mockListeners["playingChange"] || []).forEach((cb) => cb({ isPlaying: true }));
  });
  await flushAsync();
};
const tap = async (zone: any, x: number, y = 200) => {
  await touch(zone, "responderGrant", x, y);
  await touch(zone, "responderRelease", x, y);
};

describe("P1：i18n 切换与深层页", () => {
  it("P1-7.2 切繁体中文即时生效并落盘", async () => {
    const utils = await render(<App />);
    await waitFor(() => utils.getByLabelText("我的"));
    await fireEvent.press(utils.getByLabelText("我的"));
    await waitFor(() => utils.getByLabelText("语言"));
    await fireEvent.press(utils.getByLabelText("语言"));
    await waitFor(() => utils.getByLabelText("繁体中文"));
    await fireEvent.press(utils.getByLabelText("繁体中文"));
    await waitFor(async () => expect(await AsyncStorage.getItem("luna-language")).toBe("zh-TW"));
    await waitFor(() => utils.getByLabelText("播放與外觀"));
  });

  it("P1-7.3 英文深层页（播放与外观）无中文残留", async () => {
    await AsyncStorage.setItem("luna-language", "en");
    const utils = await render(<App />);
    await waitFor(() => utils.getByLabelText("Me"));
    await fireEvent.press(utils.getByLabelText("Me"));
    await waitFor(() => utils.getByLabelText("Playback & appearance"));
    await fireEvent.press(utils.getByLabelText("Playback & appearance"));
    await waitFor(() => utils.getByText("Autoplay next episode"));
    const texts: string[] = [];
    const walk = (n: any) => {
      if (!n) return;
      if (typeof n === "string") texts.push(n);
      (n.children || []).forEach(walk);
    };
    walk(utils.toJSON());
    const cjk = texts.filter((t) => /[一-鿿]/.test(t));
    expect(cjk).toEqual([]);
  });
});

describe("P1：播放器手势（PanResponder 模拟）", () => {
  it("P1-8.1 双击右半屏快进 10 秒（S12 同步：先 ready 非缓冲立即守护）", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    await emitReady();
    const zone = gestureZone(utils);
    await tap(zone, 280);
    await tap(zone, 280);
    await flushAsync();
    expect(mockPlayer.currentTime).toBe(10); // 不补 ready：非缓冲须立即落位
  });

  it("P1-8.2 双击左半屏快退 10 秒（S12 同步：先 ready 非缓冲立即守护）", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    await emitReady();
    mockPlayer.currentTime = 50;
    const zone = gestureZone(utils);
    await tap(zone, 40);
    await tap(zone, 40);
    await flushAsync();
    expect(mockPlayer.currentTime).toBe(40);
  });

  it("P1-8.3 左半屏上滑调亮度（系统亮度钳制 ≤1，HUD 显示）", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    const zone = gestureZone(utils);
    await touch(zone, "responderGrant", 40, 300);
    await touch(zone, "responderMove", 40, 150);
    await waitFor(() => expect(mockSetBrightness).toHaveBeenCalled());
    const v = mockSetBrightness.mock.calls.at(-1)![0];
    expect(v).toBeGreaterThan(0.05);
    expect(v).toBeLessThanOrEqual(1);
    await waitFor(() => utils.getByText(/亮度 \d+%/));
    await touch(zone, "responderRelease", 40, 150);
  });

  it("P1-8.4 右半屏上滑调音量", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    const zone = gestureZone(utils);
    await touch(zone, "responderGrant", 280, 300);
    await touch(zone, "responderMove", 280, 210);
    await waitFor(() => expect(mockPlayer.volume).toBeCloseTo(0.8, 5));
    await waitFor(() => utils.getByText(/音量 \d+%/));
    await touch(zone, "responderRelease", 280, 210);
  });

  it("P1-8.5 横滑拖进度松手跳转到目标时间（S12 同步：先 ready 非缓冲立即守护）", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    await emitReady();
    const zone = gestureZone(utils);
    // zoneWidth 未布局时回落 300；dx=150 → 时长 100 的一半 → 50 秒
    await touch(zone, "responderGrant", 40, 200);
    await touch(zone, "responderMove", 190, 200);
    await touch(zone, "responderRelease", 190, 200);
    await flushAsync();
    expect(mockPlayer.currentTime).toBe(50);
  });
});

describe("P1：异常补充（超时/存储/平台拒绝）", () => {
  it("P1-10.1 fetch 挂起：探活与 fetchWithTimeout 都超时返回不永等", async () => {
    const hangFetch = jest.fn(
      (_url: string, init?: any) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener?.("abort", () => reject(new Error("aborted")));
        }),
    );
    (globalThis as any).fetch = hangFetch;
    const t0 = Date.now();
    await expect(checkStreamAlive("https://x.example.com/1.m3u8", 300)).resolves.toBe(false);
    expect(Date.now() - t0).toBeLessThan(3000);
    await expect(fetchWithTimeout("https://x.example.com/api", undefined, 300)).rejects.toThrow();
  });

  it("P1-10.2 AsyncStorage 写失败不崩，界面仍可操作", async () => {
    const utils = await render(<App />);
    await waitFor(() => utils.getByLabelText("我的"));
    const origSetItem = AsyncStorage.setItem;
    (AsyncStorage as any).setItem = jest.fn(async () => {
      throw new Error("disk full");
    });
    await fireEvent.press(utils.getByLabelText("我的"));
    await waitFor(() => utils.getByText("偏好与系统配置"));
    await fireEvent.press(utils.getByLabelText("推荐与过滤"));
    await waitFor(() => utils.getByText("启用豆瓣热门推荐"));
    await fireEvent.press(utils.getAllByLabelText("过滤成人内容")[0]);
    await flushAsync();
    utils.getByText("启用豆瓣热门推荐");
    (AsyncStorage as any).setItem = origSetItem;
  });

  it("P1-10.3 亮度设置 reject 不崩（手势仍有 HUD）", async () => {
    mockSetBrightness.mockImplementation(async () => {
      throw new Error("brightness denied");
    });
    const utils = await render(<App />);
    await openPlayer(utils);
    const zone = gestureZone(utils);
    await touch(zone, "responderGrant", 40, 300);
    await touch(zone, "responderMove", 40, 150);
    await waitFor(() => utils.getByText(/亮度 \d+%/));
    await touch(zone, "responderRelease", 40, 150);
    utils.getByLabelText("暂停");
  });

  it("P1-10.4 分享 reject 不崩，详情页仍在", async () => {
    jest.spyOn(Share, "share").mockRejectedValue(new Error("share cancelled"));
    const utils = await render(<App />);
    await waitFor(() => utils.getByLabelText("分类"));
    await fireEvent.press(utils.getByLabelText("分类"));
    await waitFor(() => utils.getByText("播放测试剧"), { timeout: 8000 });
    await fireEvent.press(utils.getByLabelText("播放测试剧"));
    await waitFor(() => utils.getByLabelText("分享"), { timeout: 8000 });
    await fireEvent.press(utils.getByLabelText("分享"));
    await flushAsync();
    utils.getByText(/播放第1集/);
  });
});
