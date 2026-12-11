import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App from "../App";
import { installFetch, makeFetchMock } from "./mock-fetch";
import { makeCtx } from "./ctx-fixture";
import { HubPage } from "../src/Hub";
import { useState } from "react";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// expo-video mock（与 player.test.tsx 同款）：继续看点按进播放器时断言 replace 被调用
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
  seekBy: jest.fn(),
  addListener: jest.fn(() => ({ remove: jest.fn() })),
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

const mockFetch = makeFetchMock(async (u) => {
  if (u.includes("search_subjects")) {
    return { ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" };
  }
  return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
});

const histItem = {
  id: "h1",
  title: "历史剧",
  poster: "",
  category: "电视剧",
  progress: 40,
  currentEpisode: 2,
  episodes: 10,
  watchedAt: Date.now(),
  timeLeft: "",
  episodeUrls: ["https://a.com/1.m3u8", "https://a.com/2.m3u8"],
};

// 组件级 harness：只挂 HubPage，watchHistory/myWatchlist 用 useState 回写，
// 验证布局/交互语义；落盘与进播放器仍由下方全 App 用例覆盖。
function HubHarness({ history, watchlist }: { history: any[]; watchlist: string[] }) {
  const [watchHistory, setWatchHistory] = useState<any[]>(history);
  const [myWatchlist, setMyWatchlist] = useState<string[]>(watchlist);
  const ctx = makeCtx({ watchHistory, setWatchHistory: setWatchHistory as any, myWatchlist, setMyWatchlist: setMyWatchlist as any });
  return <HubPage ctx={ctx} pool={history} freshPool={[]} />;
}
const renderHub = (history: any[] = [histItem], watchlist: string[] = ["h1"]) =>
  render(<HubHarness history={history} watchlist={watchlist} />);

beforeEach(async () => {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-watch-history", JSON.stringify([histItem]));
  await AsyncStorage.setItem("luna-watchlist", JSON.stringify(["h1"]));
  installFetch(mockFetch);
  mockPlayer.replace.mockClear();
});

describe("追剧 hub（批次 4）", () => {
  it("追剧 tab 无编辑按钮，点卡片爱心单个取消后消失并落盘", async () => {
    const { getByLabelText, getByText, queryByText, queryByLabelText } = await render(<App />);
    await waitFor(() => getByLabelText("追剧"));
    await fireEvent.press(getByLabelText("追剧"));
    await waitFor(() => getByText("历史剧"));
    expect(queryByLabelText("编辑")).toBeNull();
    await fireEvent.press(getByLabelText("取消追剧"));
    await waitFor(() => expect(queryByText("历史剧")).toBeNull());
    await waitFor(async () => expect(JSON.parse((await AsyncStorage.getItem("luna-watchlist")) || "[]")).toEqual([]));
  });

  it("查不到条目的追剧 ID 渲染未知占位行（不隐形）", async () => {
    const { getByText } = await renderHub([histItem], ["h1", "cms-999999"]);
    getByText("历史剧");
    getByText("未知影片");
    getByText("共 2 部");
  });

  it("继续看 tab 点按条目进播放器续播", async () => {
    const { getByLabelText, getByText } = await render(<App />);
    await waitFor(() => getByLabelText("追剧"));
    await fireEvent.press(getByLabelText("追剧"));
    await waitFor(() => getByText("历史剧"));
    await fireEvent.press(getByLabelText("继续看"));
    await waitFor(() => getByText("历史剧"));
    await fireEvent.press(getByLabelText("历史剧"));
    await waitFor(() => expect(mockPlayer.replace).toHaveBeenCalled());
  });

  it("历史 tab 按天分组，单条删除后消失", async () => {
    const { getByLabelText, getByText, queryByText } = await render(<App />);
    await waitFor(() => getByLabelText("追剧"));
    await fireEvent.press(getByLabelText("追剧"));
    await waitFor(() => getByText("历史剧"));
    await fireEvent.press(getByLabelText("历史"));
    await waitFor(() => getByText("今天"));
    await fireEvent.press(getByLabelText("删除记录"));
    await waitFor(() => expect(queryByText("历史剧")).toBeNull());
    await waitFor(async () => expect(JSON.parse((await AsyncStorage.getItem("luna-watch-history")) || "[]")).toEqual([]));
  });
});

describe("追剧页布局优化（概览卡/双列卡/统一续播钮）", () => {
  it("概览卡显示三计数，点胶囊跳对应 tab", async () => {
    const { getByLabelText, getByText } = await renderHub();
    getByText("片单与记录");
    getByLabelText("1 追剧");
    getByLabelText("1 历史");
    getByLabelText("1 继续看");
    await fireEvent.press(getByLabelText("1 历史"));
    await waitFor(() => getByText("观看历史"));
  });

  it("追剧双列卡：状态角标 + 续播/详情按钮，点爱心取消追剧", async () => {
    const { getByLabelText, getByText, queryByText } = await renderHub();
    getByText("历史剧");
    getByText("追剧中");
    getByLabelText("续播");
    getByLabelText("详情");
    await fireEvent.press(getByLabelText("取消追剧"));
    await waitFor(() => expect(queryByText("历史剧")).toBeNull());
  });

  it("继续看与历史统一续播钮；历史已看完显示重播并可清空", async () => {
    const { getByLabelText, getAllByLabelText, getByText, queryByText } = await renderHub([
      histItem,
      { ...histItem, id: "h2", title: "看完剧", progress: 100 },
    ]);
    getByText("片单与记录");
    await fireEvent.press(getByLabelText("继续看"));
    await waitFor(() => expect(getAllByLabelText("续播")).toHaveLength(1));
    getByText(/已看 40%/);
    await fireEvent.press(getByLabelText("历史"));
    await waitFor(() => getByText("看完剧"));
    getByLabelText("重播");
    expect(getAllByLabelText("续播")).toHaveLength(1);
    await fireEvent.press(getByLabelText("清空观看历史"));
    await waitFor(() => expect(queryByText("看完剧")).toBeNull());
  });
});

describe("继续看单个清理", () => {
  it("继续看行有删除钮，删除后继续看与历史同时消失", async () => {
    const { getByLabelText, getByText, queryByText } = await renderHub();
    getByText("片单与记录");
    await fireEvent.press(getByLabelText("继续看"));
    await waitFor(() => getByText("历史剧"));
    await fireEvent.press(getByLabelText("删除记录"));
    await waitFor(() => expect(queryByText("历史剧")).toBeNull());
    await fireEvent.press(getByLabelText("历史"));
    await waitFor(() => expect(queryByText("历史剧")).toBeNull());
  });
});

describe("首页继续观看大卡", () => {
  it("大卡显示继续观看角标与继续播按钮，无爱心、无从头看", async () => {
    await AsyncStorage.setItem("luna-video-sources", JSON.stringify([{ id: "s1", name: "测试源", api: "https://cms.example.com/api", enabled: true, isDefault: true }]));
    const { getAllByText, getByLabelText, queryByText, queryByLabelText } = await render(<App />);
    // 分区标题 + 卡内角标各一处「继续观看」（2026-12-11 基线）
    await waitFor(() => expect(getAllByText("继续观看")).toHaveLength(2), { timeout: 8000 });
    getByLabelText("继续播");
    expect(queryByText("从头看")).toBeNull();
    expect(queryByLabelText("取消追剧")).toBeNull();
  });
});
