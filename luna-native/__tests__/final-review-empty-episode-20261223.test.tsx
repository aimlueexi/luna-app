// QA 用例（2026-12-23 终审 Medium1 + Low1，修前应红）
// Medium1：播放器内选空位集（Low2 混合组云播集清地址留空位）
//   现 selectEpisode/playNextEpisode 无守卫：setSelectedEpisode(空位)
//   + onEpisodePlayed(空位) 写历史，streamUrl="" 时 replace effect
//   直接 return，旧流继续播而界面标成空位集——静默错标 + 历史污染。
//   契约：目标集在集表内为空位（空串/纯空白）时不切集、不写历史、
//   不换流，走既有 noPlayUrl 提示（「播放失败」，与 App
//   取址失败同文案，不新增 UI/文案）；可播集选集/下一集行为不变；
//   无集表（单片 videoUrl 回落）不触发守卫，行为不变。
// Low1：历史水合 sanitizeWatchHistory 数组净化 trim 去空把
//   episodeUrls/episodeNames 空位过滤压缩，集号再次错位（Low2 在
//   水合层被撤销）。契约：episodeUrls/episodeNames 豁免去空，
//   空位/非字符串占位保位置往返稳定（落盘 JSON→水合→再水合
//   不变）；genre/cast 等其他数组仍 trim 去空不变。
// ④（搜索提示行）不落，本文件不碰。
import { act, cleanup, fireEvent, render } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { PlayerPage } from "../src/Player";
import { sanitizeWatchHistory } from "../src/storage";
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

beforeEach(() => {
  mockPlayer.currentTime = 0;
  mockPlayer.play.mockClear();
  mockPlayer.pause.mockClear();
  mockPlayer.replace.mockClear();
  Object.keys(mockListeners).forEach((k) => delete mockListeners[k]);
});
afterEach(async () => {
  await act(async () => { cleanup(); });
});

describe("终审 Medium1 播放器内选空位集不静默错标/不写历史", () => {
  it("选集网格点空位第2集：不切集、不写历史、不换流，弹无播放地址提示", async () => {
    const { utils, setSelectedEpisode, onEpisodePlayed, showToast } = await renderPlayer();
    const replaceBefore = mockPlayer.replace.mock.calls.length;
    await fireEvent.press(utils.getByLabelText("第2集"));
    expect(setSelectedEpisode).not.toHaveBeenCalled();
    expect(onEpisodePlayed).not.toHaveBeenCalled();
    expect(mockPlayer.replace.mock.calls.length).toBe(replaceBefore);
    expect(showToast).toHaveBeenCalledWith(NO_PLAY);
  });

  it("选集抽屉进空位第2集：同守卫（上下集钮已删）", async () => {
    const { utils, setSelectedEpisode, onEpisodePlayed, showToast } = await renderPlayer();
    expect(utils.queryByLabelText("下一集")).toBeNull();
    await fireEvent.press(utils.getByLabelText("选集"));
    await fireEvent.press(utils.getAllByLabelText("第2集").at(-1)!);
    expect(setSelectedEpisode).not.toHaveBeenCalled();
    expect(onEpisodePlayed).not.toHaveBeenCalled();
    // 抽屉内空位提示就地可见，不发被 Modal 盖住的 toast，抽屉保持打开
    expect(showToast).not.toHaveBeenCalledWith(NO_PLAY);
    expect(utils.queryByText(NO_PLAY)).not.toBeNull();
    expect(utils.getAllByText("选集").length).toBeGreaterThanOrEqual(3);
  });

  it("下方选集格退入空位第2集（当前第3集）：同守卫（上下集钮已删）", async () => {
    const { utils, setSelectedEpisode, onEpisodePlayed, showToast } = await renderPlayer({
      selectedEpisode: 3,
    });
    expect(utils.queryByLabelText("上一集")).toBeNull();
    await fireEvent.press(utils.getByLabelText("第2集"));
    expect(setSelectedEpisode).not.toHaveBeenCalled();
    expect(onEpisodePlayed).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(NO_PLAY);
  });

  it("纯空白地址同样视为空位", async () => {
    const { utils, setSelectedEpisode, onEpisodePlayed, showToast } = await renderPlayer({
      item: { episodeUrls: [M3U8(1), "   ", M3U8(3)] },
    });
    await fireEvent.press(utils.getByLabelText("第2集"));
    expect(setSelectedEpisode).not.toHaveBeenCalled();
    expect(onEpisodePlayed).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(NO_PLAY);
  });

  it("保护基线：选可播第3集照常切集+写历史，不弹无地址提示", async () => {
    const { utils, setSelectedEpisode, onEpisodePlayed, showToast } = await renderPlayer();
    await fireEvent.press(utils.getByLabelText("第3集"));
    expect(setSelectedEpisode).toHaveBeenCalledWith(3);
    expect(onEpisodePlayed).toHaveBeenCalledWith(3);
    expect(showToast).not.toHaveBeenCalledWith(NO_PLAY);
  });

  it("保护基线：选集格选可播第2集照常推进", async () => {
    const { utils, setSelectedEpisode, onEpisodePlayed, showToast } = await renderPlayer({
      item: { episodeUrls: [M3U8(1), M3U8(2), ""] },
    });
    await fireEvent.press(utils.getByLabelText("第2集"));
    expect(setSelectedEpisode).toHaveBeenCalledWith(2);
    expect(onEpisodePlayed).toHaveBeenCalledWith(2);
    expect(showToast).not.toHaveBeenCalledWith(NO_PLAY);
  });

  it("保护基线：无集表（videoUrl 回落）选集不触发守卫", async () => {
    const { utils, setSelectedEpisode, onEpisodePlayed, showToast } = await renderPlayer({
      item: { episodeUrls: undefined, episodeNames: undefined },
    });
    await fireEvent.press(utils.getByLabelText("第2集"));
    expect(setSelectedEpisode).toHaveBeenCalledWith(2);
    expect(onEpisodePlayed).toHaveBeenCalledWith(2);
    expect(showToast).not.toHaveBeenCalledWith(NO_PLAY);
  });
});

describe("终审 Low1 历史水合保空位往返", () => {
  const hist = (extra: any = {}) => ({
    id: "cms-702", title: "空位测试剧", poster: "", episodes: 3,
    currentEpisode: 3, progress: 40, watchedAt: 1700000000000,
    episodeUrls: [M3U8(1), "", M3U8(3)],
    episodeNames: ["第1集", "第2集", "第3集"],
    ...extra,
  });

  it("中间空位：urls/names 等长保位，episodes/currentEpisode 不错位", () => {
    const out = sanitizeWatchHistory([hist()]);
    expect(out).toHaveLength(1);
    expect(out[0].episodeUrls).toEqual([M3U8(1), "", M3U8(3)]);
    expect(out[0].episodeNames).toEqual(["第1集", "第2集", "第3集"]);
    expect(out[0].episodes).toBe(3);
    expect(out[0].currentEpisode).toBe(3);
    // 续播 ep=3 取址必须是第3集，不得因压缩取到空/错集
    expect(out[0].episodeUrls![3 - 1]).toBe(M3U8(3));
  });

  it("首/尾空位与空集名同样保位", () => {
    const out = sanitizeWatchHistory([hist({
      episodeUrls: ["", M3U8(2), ""],
      episodeNames: ["", "第2集", ""],
    })]);
    expect(out[0].episodeUrls).toEqual(["", M3U8(2), ""]);
    expect(out[0].episodeNames).toEqual(["", "第2集", ""]);
    expect(out[0].episodes).toBe(3);
  });

  it("往返稳定：JSON 落盘→水合→再水合不变", () => {
    const once = sanitizeWatchHistory([hist()]);
    const revived = sanitizeWatchHistory(JSON.parse(JSON.stringify(once)));
    expect(revived[0].episodeUrls).toEqual([M3U8(1), "", M3U8(3)]);
    expect(revived[0].episodeNames).toEqual(["第1集", "第2集", "第3集"]);
    const twice = sanitizeWatchHistory(revived);
    expect(twice[0].episodeUrls).toEqual(once[0].episodeUrls);
    expect(twice[0].episodeNames).toEqual(once[0].episodeNames);
  });

  it("非字符串集条目变空位占位，不压缩后续集", () => {
    const out = sanitizeWatchHistory([hist({
      episodes: 4, currentEpisode: 4,
      episodeUrls: [M3U8(1), 3, null, M3U8(4)],
      episodeNames: ["第1集", 2, "", "第4集"],
    })]);
    expect(out[0].episodeUrls).toEqual([M3U8(1), "", "", M3U8(4)]);
    expect(out[0].episodeNames).toEqual(["第1集", "", "", "第4集"]);
    expect(out[0].episodes).toBe(4);
  });

  it("保护基线：genre/cast 等其他数组仍 trim 去空去脏", () => {
    const out = sanitizeWatchHistory([hist({
      genre: [" 动作 ", "", 3, "剧情"],
      cast: ["", " 张三 ", null],
    })]);
    expect(out[0].genre).toEqual(["动作", "剧情"]);
    expect(out[0].cast).toEqual(["张三"]);
  });
});
