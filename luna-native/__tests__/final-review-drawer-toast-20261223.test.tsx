// QA 用例（2026-12-23 终审 Low：选集抽屉 Modal 盖住 toast，修前应红）
// 现象：选集抽屉是 Modal（src/Sheet.tsx），App 层 toast 渲染在
//   Modal 之外/之下；抽屉内点空位集被守卫拦下、抽屉保持打开
//   （新 Low①），selectEpisode 只 showToast(noPlayUrl)，提示被
//   抽屉遮罩/卡片盖住，用户看不到任何反馈。
// 契约：抽屉内点空位集，复用既有 noPlayUrl 文案在抽屉内就地
//   可见（不新增文案）；不切集/不写历史、抽屉保持打开；该路径
//   不再发 App 层 toast（防关抽屉后被盖的 toast 迟到弹出、与
//   就地提示重复或在改选成功后误报）。改选可播集/关抽屉后提示
//   清除，重开抽屉无残留。非抽屉路径（下方选集格）无 Modal
//   遮挡，toast 提示口径不变。
// ④（搜索提示行）不落，本文件不碰。
import { act, cleanup, fireEvent, render } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { PlayerPage } from "../src/Player";
import { tr, trf } from "../src/i18n";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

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

const M3U8 = (n: number) => `https://cdn.example.com/${n}/index.m3u8`;
const NO_PLAY = tr("zh-CN", "noPlayUrl");

const renderPlayer = async (over: any = {}) => {
  const spies = {
    setSelectedEpisode: jest.fn(),
    onEpisodePlayed: jest.fn(),
    showToast: jest.fn(),
  };
  const item = {
    id: "cms-702", title: "空位测试剧", poster: "", category: "电视剧",
    rating: "", year: "2026", currentUpdate: "更新第3集", description: "",
    genre: [], cast: [], episodes: 3, currentEpisode: 1, progress: 0,
    episodeUrls: [M3U8(1), "", M3U8(3)],
    episodeNames: ["第1集", "第2集", "第3集"],
    videoUrl: M3U8(1),
    cmsId: "702", cmsSourceApi: "https://cms.example.com/api", cmsSourceName: "测试源",
    ...(over.item || {}),
  };
  const { item: _item, ...rest } = over;
  const utils = await render(
    <PlayerPage
      item={item as any}
      selectedEpisode={1}
      setSelectedEpisode={spies.setSelectedEpisode}
      lang="zh-CN"
      t={(k: string) => tr("zh-CN", k)}
      tf={(k: string, v: any) => trf("zh-CN", k, v)}
      prefs={{ autoPlay: false, loopSingle: false, quality: "720P", speed: 1, subtitles: false, subtitleUrl: "" }}
      setQuality={jest.fn()}
      setSpeed={jest.fn()}
      videoSources={[{ id: "s1", name: "测试源", api: "https://cms.example.com/api", enabled: true, isDefault: true }] as any}
      adultFilter={false}
      hideAdultSource={false}
      probes={{}}
      probe={jest.fn()}
      resumePosition={0}
      related={[]}
      onClose={jest.fn()}
      onSwitchSource={jest.fn()}
      onProgress={jest.fn()}
      onEndedMark={jest.fn()}
      onEpisodePlayed={spies.onEpisodePlayed}
      onOpenRelated={jest.fn()}
      onGestureHintShown={jest.fn()}
      showToast={spies.showToast}
      myWatchlist={[]}
      onToggleWatchlist={jest.fn()}
      {...rest}
    />,
  );
  return { utils, ...spies };
};

// 打开选集抽屉并点抽屉内第 n 集（下方选集格 + 抽屉各一份，
// 抽屉在树后段，取最后一个）
const openDrawerAndPick = async (utils: any, n: number) => {
  await fireEvent.press(utils.getByLabelText("选集"));
  expect(utils.getAllByLabelText(`第${n}集`)).toHaveLength(2);
  await fireEvent.press(utils.getAllByLabelText(`第${n}集`).at(-1)!);
};

beforeEach(() => {
  mockPlayer.currentTime = 0;
  mockPlayer.duration = 100;
  mockPlayer.play.mockClear();
  mockPlayer.pause.mockClear();
  mockPlayer.replace.mockClear();
  Object.keys(mockListeners).forEach((k) => delete mockListeners[k]);
});
afterEach(async () => {
  await act(async () => { cleanup(); });
});

describe("终审 Low 选集抽屉内空位集提示就地可见（不被 Modal 盖住）", () => {
  it("抽屉内点空位第2集：noPlayUrl 在抽屉内可见，不切集/不写历史/抽屉保持打开，不发被盖的 toast", async () => {
    const { utils, setSelectedEpisode, onEpisodePlayed, showToast } = await renderPlayer();
    await openDrawerAndPick(utils, 2);
    expect(setSelectedEpisode).not.toHaveBeenCalled();
    expect(onEpisodePlayed).not.toHaveBeenCalled();
    // 抽屉保持打开（新 Low①口径不变）
    expect(utils.getAllByText("选集").length).toBeGreaterThanOrEqual(3); // 底栏+下方区头+抽屉标题
    expect(utils.getAllByLabelText("第2集")).toHaveLength(2);
    // 提示就地出现在抽屉内（修前只有 Modal 下的 toast，树内无此文案）
    expect(utils.queryByText(NO_PLAY)).not.toBeNull();
    // 不再发 App 层 toast：防关抽屉后迟到弹出/重复误报
    expect(showToast).not.toHaveBeenCalledWith(NO_PLAY);
  });

  it("抽屉内连点空位集：就地提示只一份，不叠加", async () => {
    const { utils, showToast } = await renderPlayer();
    await openDrawerAndPick(utils, 2);
    await fireEvent.press(utils.getAllByLabelText("第2集").at(-1)!);
    await fireEvent.press(utils.getAllByLabelText("第2集").at(-1)!);
    expect(utils.getAllByText(NO_PLAY)).toHaveLength(1);
    expect(showToast).not.toHaveBeenCalledWith(NO_PLAY);
  });

  it("纯空白地址空位集：抽屉内同样就地提示", async () => {
    const { utils, setSelectedEpisode, showToast } = await renderPlayer({
      item: { episodeUrls: [M3U8(1), "   ", M3U8(3)] },
    });
    await openDrawerAndPick(utils, 2);
    expect(setSelectedEpisode).not.toHaveBeenCalled();
    expect(utils.queryByText(NO_PLAY)).not.toBeNull();
    expect(showToast).not.toHaveBeenCalledWith(NO_PLAY);
  });

  it("就地提示后改选可播第3集：切集关抽屉，提示清除且重开无残留", async () => {
    const { utils, setSelectedEpisode, onEpisodePlayed } = await renderPlayer();
    await openDrawerAndPick(utils, 2);
    expect(utils.queryByText(NO_PLAY)).not.toBeNull();
    await fireEvent.press(utils.getAllByLabelText("第3集").at(-1)!);
    expect(setSelectedEpisode).toHaveBeenCalledWith(3);
    expect(onEpisodePlayed).toHaveBeenCalledWith(3);
    expect(utils.getAllByText("选集")).toHaveLength(2); // 抽屉已关，只剩底栏+下方区头
    expect(utils.queryByText(NO_PLAY)).toBeNull();
    // 重开抽屉：无上次空位提示残留
    await fireEvent.press(utils.getByLabelText("选集"));
    expect(utils.getAllByText("选集").length).toBeGreaterThanOrEqual(3); // 底栏+下方区头+抽屉标题
    expect(utils.queryByText(NO_PLAY)).toBeNull();
  });

  it("就地提示后关抽屉再重开：提示不残留", async () => {
    const { utils } = await renderPlayer();
    await openDrawerAndPick(utils, 2);
    expect(utils.queryByText(NO_PLAY)).not.toBeNull();
    // 抽屉关闭钮（遮罩 + 关闭钮同 label，取最后一个为关闭钮）
    await fireEvent.press(utils.getAllByLabelText("关闭").at(-1)!);
    expect(utils.getAllByText("选集")).toHaveLength(2); // 抽屉已关，只剩底栏+下方区头
    expect(utils.queryByText(NO_PLAY)).toBeNull();
    await fireEvent.press(utils.getByLabelText("选集"));
    expect(utils.getAllByText("选集").length).toBeGreaterThanOrEqual(3); // 底栏+下方区头+抽屉标题
    expect(utils.queryByText(NO_PLAY)).toBeNull();
  });

  it("保护基线：下方选集格（非抽屉）点空位集仍走 toast，无就地提示", async () => {
    const { utils, setSelectedEpisode, onEpisodePlayed, showToast } = await renderPlayer();
    // 抽屉未开，下方选集格只有一份第2集
    expect(utils.getAllByLabelText("第2集")).toHaveLength(1);
    await fireEvent.press(utils.getByLabelText("第2集"));
    expect(setSelectedEpisode).not.toHaveBeenCalled();
    expect(onEpisodePlayed).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(NO_PLAY);
    expect(utils.queryByText(NO_PLAY)).toBeNull();
  });

  it("保护基线：抽屉内点可播集无提示、直接切集关闭", async () => {
    const { utils, setSelectedEpisode, showToast } = await renderPlayer();
    await openDrawerAndPick(utils, 3);
    expect(setSelectedEpisode).toHaveBeenCalledWith(3);
    expect(utils.getAllByText("选集")).toHaveLength(2); // 抽屉已关，只剩底栏+下方区头
    expect(utils.queryByText(NO_PLAY)).toBeNull();
    expect(showToast).not.toHaveBeenCalledWith(NO_PLAY);
  });
});
