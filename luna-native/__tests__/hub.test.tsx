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

describe("追剧页布局优化（概览卡/单列行卡/统一续播钮）", () => {
  it("概览卡无统计丸（与 tab 重复已删），分区计数在标题行，点 tab 切换", async () => {
    const { getByLabelText, getByText, queryByLabelText } = await renderHub();
    getByText("片单与记录");
    // 新基线：统计丸已删，不再有「N 追剧」组合标签；计数只在分区标题行「共 1 部」
    expect(queryByLabelText("1 追剧")).toBeNull();
    expect(queryByLabelText("1 历史")).toBeNull();
    expect(queryByLabelText("1 继续看")).toBeNull();
    // Lu 要求去掉「去首页发现更多」入口（追剧 ≤2 部时原会显示）
    expect(queryByLabelText("去首页发现更多")).toBeNull();
    getByText("共 1 部");
    await fireEvent.press(getByLabelText("历史"));
    await waitFor(() => getByText("观看历史"));
    getByText("共 1 部");
  });

  it("追剧单列行卡（原型屏8）：副行集数 + 继续播第N集钮，点取消钮取消追剧", async () => {
    // 带原源（加入快照口径）才可播；无源条目续播钮禁用不在本条冒充可播
    const { getByLabelText, getByText, getByTestId, queryByText, queryByLabelText } =
      await renderHub([{ ...histItem, cmsSourceApi: "https://cms.example.com/api" }]);
    getByText("历史剧");
    getByTestId("watchlist-row-h1"); // 整行点按进详情，无独立「详情」钮
    getByText("更新至第 10 集 · 看到第 2 集"); // 无更新不打角标，副行更新至/看到（第二批）
    expect(queryByText("追剧中")).toBeNull();
    expect(queryByText("有更新")).toBeNull();
    expect(queryByLabelText("续播")).toBeNull();
    expect(queryByLabelText("详情")).toBeNull();
    expect(getByLabelText("继续播第 2 集").props.accessibilityState?.disabled).toBeFalsy();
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
    await fireEvent.press(getByLabelText("清空观看历史"));
    await waitFor(() => expect(queryByText("看完剧")).toBeNull());
  });
});

describe("继续看单个清理", () => {
  it("继续看行有删除钮，删除后只移出继续看、历史保留（第四批拆分）", async () => {
    const { getByLabelText, getByText, queryByText } = await renderHub();
    getByText("片单与记录");
    await fireEvent.press(getByLabelText("继续看"));
    await waitFor(() => getByText("历史剧"));
    await fireEvent.press(getByLabelText("删除记录"));
    await waitFor(() => expect(queryByText("历史剧")).toBeNull());
    await fireEvent.press(getByLabelText("历史"));
    // 第四批：删继续只移出继续区，历史条目保留
    await waitFor(() => getByText("历史剧"));
  });
});

describe("首页继续观看大卡", () => {
  it("大卡无继续观看徽标（与分区名重复已删），有继续播按钮，无爱心、无从头看", async () => {
    await AsyncStorage.setItem("luna-video-sources", JSON.stringify([{ id: "s1", name: "测试源", api: "https://cms.example.com/api", enabled: true, isDefault: true }]));
    const { getAllByText, getByLabelText, queryByText, queryByLabelText } = await render(<App />);
    // 新基线：卡内徽标已删，「继续观看」只剩分区标题一处
    await waitFor(() => expect(getAllByText("继续观看")).toHaveLength(1), { timeout: 8000 });
    getByLabelText("继续播");
    expect(queryByText("从头看")).toBeNull();
    expect(queryByLabelText("取消追剧")).toBeNull();
  });
});
