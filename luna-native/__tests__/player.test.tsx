import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App from "../App";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// expo-video mock：useVideoPlayer 返回可控假对象，事件经 addListener 捕获后手动 emit
const mockListeners: Record<string, Array<(p: any) => void>> = {};
const mockPlayer: any = {
  currentTime: 0,
  duration: 100,
  bufferedPosition: 0,
  volume: 1,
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
const emit = async (ev: string, payload?: any) => {
  await act(async () => {
    (mockListeners[ev] || []).forEach((cb) => cb(payload));
  });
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
        enterFullscreen: jest.fn(),
        exitFullscreen: jest.fn(),
        startPictureInPicture: jest.fn(),
        stopPictureInPicture: jest.fn(),
      }));
      return <View {...props} />;
    }),
    isPictureInPictureSupported: () => false,
  };
});

// mock CMS：3 集剧，详情经 ac=videolist&ids= 返回
const eps3 = [1, 2, 3].map((n) => `第${n}集$https://a.com/${n}.m3u8`).join("#");
const detail = {
  vod_id: 601,
  vod_name: "播放测试剧",
  vod_pic: "",
  type_name: "电视剧",
  vod_year: 2024,
  vod_actor: "张三",
  vod_content: "简介",
  vod_play_url: eps3,
};
const mockFetch = jest.fn(async (url: string) => {
  const rawU = String(url);
  const u = rawU.includes("/proxy?url=") ? decodeURIComponent(rawU.split("/proxy?url=")[1]) : rawU;
  if (u.includes("ac=videolist") && u.includes("ids=601")) {
    return { ok: true, status: 200, json: async () => ({ list: [detail] }), text: async () => "" };
  }
  if ((u.includes("ac=list") || u.includes("ac=videolist"))) {
    return {
      ok: true,
      status: 200,
      json: async () => ({ list: [{ vod_id: 601, vod_name: "播放测试剧", vod_pic: "", type_name: "电视剧", vod_year: 2024, vod_hits: 10, vod_play_url: eps3 }], class: [{ type_id: 2, type_name: "电视剧" }], pagecount: 1 }),
      text: async () => "",
    };
  }
  if (u.includes("search_subjects")) {
    return { ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" };
  }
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
  (globalThis as any).fetch = mockFetch;
  mockFetch.mockClear();
  mockPlayer.currentTime = 0;
  mockPlayer.playbackRate = 1;
  mockPlayer.play.mockClear();
  mockPlayer.pause.mockClear();
  mockPlayer.replace.mockClear();
  Object.keys(mockListeners).forEach((k) => delete mockListeners[k]);
});

const openPlayer = async (utils: any) => {
  await fireEvent.press(utils.getByLabelText("分类"));
  await waitFor(() => expect(utils.getByText("播放测试剧")).toBeTruthy());
  await fireEvent.press(utils.getByLabelText("播放测试剧"));
  await waitFor(() => expect(utils.getByText(/播放第1集/)).toBeTruthy());
  await fireEvent.press(utils.getByText(/播放第1集/));
  await waitFor(() => expect(utils.getByLabelText("暂停")).toBeTruthy());
};

describe("播放器（批次 3）", () => {
  it("控制行渲染：播放暂停/上下集/画质/倍速/选集/资源/全屏/进度条", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    const { getByLabelText } = utils;
    expect(getByLabelText("上一集")).toBeTruthy();
    expect(getByLabelText("下一集")).toBeTruthy();
    expect(getByLabelText("画质")).toBeTruthy();
    expect(getByLabelText("倍速")).toBeTruthy();
    expect(getByLabelText("选集")).toBeTruthy();
    expect(getByLabelText("资源")).toBeTruthy();
    expect(getByLabelText("全屏")).toBeTruthy();
    expect(getByLabelText("播放进度")).toBeTruthy();
    expect(mockPlayer.replace).toHaveBeenCalled();
  });

  it("进度事件写历史（节流后落盘，CMS 条目剥 episodeUrls）", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    await emit("sourceLoad", {});
    await emit("timeUpdate", { currentTime: 50, bufferedPosition: 80 });
    await waitFor(async () => {
      const hist = JSON.parse((await AsyncStorage.getItem("luna-watch-history")) || "[]");
      expect(hist[0]?.progress).toBe(50);
    });
    const hist = JSON.parse((await AsyncStorage.getItem("luna-watch-history")) || "[]");
    expect(hist[0].id).toBe("cms-601");
    expect(hist[0].episodeUrls).toBeUndefined();
    expect(hist[0].lastPositionSeconds).toBe(50);
  });

  it("播完显示下一集大按钮，点按进第 2 集", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    const { getByText } = utils;
    // 模拟真实播到尾：currentTime 接近 duration
    mockPlayer.currentTime = mockPlayer.duration - 1;
    await emit("playToEnd", {});
    await waitFor(() => expect(getByText("下一集")).toBeTruthy());
    await fireEvent.press(getByText("下一集"));
    await waitFor(() => expect(getByText(/第2集/)).toBeTruthy());
  });

  it("缓冲/失败阶段误发 playToEnd 不弹下一集、不标已看完", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    const { queryByText } = utils;
    // duration 异常小（空流/404 时 expo-video 的典型值）+ 未真实播放
    mockPlayer.duration = 1;
    mockPlayer.currentTime = 0;
    await emit("playToEnd", {});
    expect(queryByText("⏭ 下一集")).toBeNull();
    const hist = JSON.parse((await AsyncStorage.getItem("luna-watch-history")) || "[]");
    expect(hist[0]?.progress || 0).toBeLessThan(100);
    mockPlayer.duration = 100;
  });

  it("错误层：播放失败显示重试，点按重试后消失", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    const { getByText, queryByText } = utils;
    await emit("statusChange", { status: "error" });
    await waitFor(() => expect(getByText("播放失败")).toBeTruthy());
    expect(getByText("当前源无法播放，可重试或切换到其他源。")).toBeTruthy();
    await fireEvent.press(getByText("重试"));
    await waitFor(() => expect(queryByText("播放失败")).toBeNull());
  });

  it("画质 sheet 诚实显示单码率，倍速 sheet 切换倍速", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    const { getByLabelText, getByText, getAllByLabelText } = utils;
    await fireEvent.press(getByLabelText("画质"));
    await waitFor(() => expect(getByText("当前源为单码率，画质自动")).toBeTruthy());
    expect(getByLabelText("自动")).toBeTruthy();
    await fireEvent.press(getAllByLabelText("关闭").at(-1)!);
    await fireEvent.press(getByLabelText("倍速"));
    await waitFor(() => expect(getByLabelText("1.5×")).toBeTruthy());
    await fireEvent.press(getByLabelText("1.5×"));
    await waitFor(() => expect(mockPlayer.playbackRate).toBe(1.5));
  });

  it("异常场景：轨道读不到时画质档位灰显不可选，只有自动可选", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    const { getByLabelText } = utils;
    await fireEvent.press(getByLabelText("画质"));
    await waitFor(() => expect(getByLabelText("1080P")).toBeTruthy());
    // mock 播放器无轨道信息（trackHeights 为空）：档位必须 disabled，自动可用
    expect(getByLabelText("1080P").props.accessibilityState?.disabled).toBe(true);
    expect(getByLabelText("720P").props.accessibilityState?.disabled).toBe(true);
    expect(getByLabelText("自动").props.accessibilityState?.disabled).toBeFalsy();
  });

  it("选集 sheet 点按第 3 集切换", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    const { getByLabelText, getByText } = utils;
    await fireEvent.press(getByLabelText("选集"));
    await waitFor(() => expect(utils.getAllByLabelText("第3集").length).toBeGreaterThan(0));
    await fireEvent.press(utils.getAllByLabelText("第3集")[0]);
    await waitFor(() => expect(getByText(/第3集/)).toBeTruthy());
  });

  it("资源 sheet 打开", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    const { getByLabelText, getByText } = utils;
    await fireEvent.press(getByLabelText("资源"));
    await waitFor(() => expect(getByText("资源与测速")).toBeTruthy());
    expect(getByLabelText("重新测速")).toBeTruthy();
  });
});
