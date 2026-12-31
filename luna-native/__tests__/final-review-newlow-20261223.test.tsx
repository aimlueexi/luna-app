// QA 用例（2026-12-23 终审新 Low 2 条，修前应红）
// ① 选集守卫拦下时 UI 状态回滚：终审 Medium1 守卫已拦空位集
//   （不切集/不写历史），但两处调用方在守卫判定前/外先动了 UI：
//   a) 播完「下一集」大按钮 onPress 先 setEnded(false) 再
//      playNextEpisode()——下一集为空位被拦下时 ended 已清、大按钮
//      消失，用户停在播完集却无入口（预清冗余：selectEpisode 成功
//      路径本就 setEnded(false)，删预清即可，拦下时 ended 原样保留）。
//   b) 选集抽屉 onPick 无条件 setSheet(null)——点空位集被拦下抽屉
//      却已关，用户还得重开抽屉选其他集。契约：仅 selectEpisode
//      成功（返回 true）才关抽屉；拦下时抽屉保持打开、提示照弹，
//      可在同一抽屉改选可播集并正常关闭。
// ② 水合缺失集表不强制 []、保 names-only：sanitizeWatchHistory
//   若对 episodeUrls/episodeNames 缺失/非数组一律强制 [] 并配对
//   处理，names-only 条目（只有集名、无地址，如历史落盘剥 urls
//   后只剩 names）会被当成 urls=[] 配对，names 被冲成 []、集名
//   全丢。契约：缺失（键不存在/undefined/脏类型）保持缺失
//   （undefined，不落 []），names-only 保集名与 episodes；
//   urls-only 不凭空生 names=[]；
//   两者皆缺失不生空集表；两者皆在时空位保位口径不变（Low1）。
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

// 真实播到尾（duration>60、位置贴尾）触发 playToEnd，autoPlay 关
// 时进 ended 态并显「下一集」大按钮
const firePlayToEnd = async () => {
  mockPlayer.duration = 100;
  mockPlayer.currentTime = 99;
  await act(async () => {
    (mockListeners["playToEnd"] || []).forEach((cb) => cb({}));
  });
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

describe("终审新 Low① 选集守卫拦下 UI 状态回滚", () => {
  it("播完大按钮点进空位下一集：ended 不预清，大按钮保留可重试", async () => {
    const { utils, setSelectedEpisode, onEpisodePlayed, showToast } = await renderPlayer();
    await firePlayToEnd();
    // ended 态大按钮出现（文案「下一集」，控制行按钮只有图标+label）
    const bigBtn = utils.getByText("下一集");
    await fireEvent.press(bigBtn);
    expect(setSelectedEpisode).not.toHaveBeenCalled();
    expect(onEpisodePlayed).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(NO_PLAY);
    // 守卫拦下 => ended 原样保留，大按钮仍在（修前预清导致消失）
    expect(utils.queryByText("下一集")).not.toBeNull();
  });

  it("保护基线：播完大按钮点进可播下一集照常推进且大按钮消失", async () => {
    const { utils, setSelectedEpisode, onEpisodePlayed, showToast } = await renderPlayer({
      item: { episodeUrls: [M3U8(1), M3U8(2), ""] },
    });
    await firePlayToEnd();
    await fireEvent.press(utils.getByText("下一集"));
    expect(setSelectedEpisode).toHaveBeenCalledWith(2);
    expect(onEpisodePlayed).toHaveBeenCalledWith(2);
    expect(showToast).not.toHaveBeenCalledWith(NO_PLAY);
    expect(utils.queryByText("下一集")).toBeNull();
  });

  it("选集抽屉点空位集：抽屉保持打开，可在同一抽屉改选可播集后关闭", async () => {
    const { utils, setSelectedEpisode, onEpisodePlayed, showToast } = await renderPlayer();
    await fireEvent.press(utils.getByLabelText("选集"));
    // 下方选集格 + 抽屉各一份第2集；抽屉在树后段，取最后一个
    expect(utils.getAllByLabelText("第2集")).toHaveLength(2);
    await fireEvent.press(utils.getAllByLabelText("第2集").at(-1)!);
    expect(setSelectedEpisode).not.toHaveBeenCalled();
    expect(onEpisodePlayed).not.toHaveBeenCalled();
    // 终审 Low（抽屉 Modal 盖 toast）后口径更新：抽屉内空位提示
    // 改抽屉内就地可见、不再发被盖的 toast，详见
    // final-review-drawer-toast-20261223.test.tsx
    expect(showToast).not.toHaveBeenCalledWith(NO_PLAY);
    expect(utils.queryByText(NO_PLAY)).not.toBeNull();
    // 守卫拦下 => 抽屉不关（标题「选集」+ 抽屉内集格仍在）
    expect(utils.getAllByText("选集").length).toBeGreaterThanOrEqual(3); // 底栏+下方区头+抽屉标题
    expect(utils.getAllByLabelText("第2集")).toHaveLength(2);
    // 同一抽屉改选可播第3集：切集成功且抽屉关闭
    await fireEvent.press(utils.getAllByLabelText("第3集").at(-1)!);
    expect(setSelectedEpisode).toHaveBeenCalledWith(3);
    expect(onEpisodePlayed).toHaveBeenCalledWith(3);
    expect(utils.getAllByText("选集")).toHaveLength(2); // 抽屉已关，只剩底栏+下方区头
    expect(utils.getAllByLabelText("第3集")).toHaveLength(1);
  });

  it("保护基线：选集抽屉点可播集直接切集并关闭", async () => {
    const { utils, setSelectedEpisode } = await renderPlayer();
    await fireEvent.press(utils.getByLabelText("选集"));
    await fireEvent.press(utils.getAllByLabelText("第3集").at(-1)!);
    expect(setSelectedEpisode).toHaveBeenCalledWith(3);
    expect(utils.getAllByText("选集")).toHaveLength(2); // 抽屉已关，只剩底栏+下方区头
  });
});

describe("终审新 Low② 水合缺失集表不强制 [] 保 names-only", () => {
  const hist = (extra: any = {}) => ({
    id: "cms-702", title: "空位测试剧", poster: "", episodes: 3,
    currentEpisode: 2, progress: 40, watchedAt: 1700000000000,
    ...extra,
  });

  it("names-only（无 episodeUrls 键）：集名保留，urls 不落 []，episodes 不丢", () => {
    const out = sanitizeWatchHistory([hist({
      episodeNames: ["第1集", "第2集", "第3集"],
    })]);
    expect(out).toHaveLength(1);
    expect(out[0].episodeNames).toEqual(["第1集", "第2集", "第3集"]);
    expect(out[0].episodeUrls).toBeUndefined();
    expect(out[0].episodes).toBe(3);
    expect(out[0].currentEpisode).toBe(2);
  });

  it("names-only 含空集名/非字符串占位：保位不截断后续集名", () => {
    const out = sanitizeWatchHistory([hist({
      episodeNames: ["第1集", 2, "第3集"],
    })]);
    expect(out[0].episodeNames).toEqual(["第1集", "", "第3集"]);
    expect(out[0].episodeUrls).toBeUndefined();
  });

  it("episodeUrls 显式 undefined + names：同 names-only", () => {
    const out = sanitizeWatchHistory([hist({
      episodeUrls: undefined,
      episodeNames: ["上集", "下集"],
      episodes: 2,
    })]);
    expect(out[0].episodeNames).toEqual(["上集", "下集"]);
    expect(out[0].episodeUrls).toBeUndefined();
    expect(out[0].episodes).toBe(2);
  });

  it("episodeUrls 脏类型（非数组）+ names：脏值视为缺失，不冲集名", () => {
    const out = sanitizeWatchHistory([hist({
      episodeUrls: "junk",
      episodeNames: ["第1集", "第2集", "第3集"],
    })]);
    expect(out[0].episodeNames).toEqual(["第1集", "第2集", "第3集"]);
    expect(out[0].episodeUrls).toBeUndefined();
  });

  it("urls-only（无 episodeNames 键）：不凭空生 names=[]", () => {
    const out = sanitizeWatchHistory([hist({
      episodeUrls: [M3U8(1), "", M3U8(3)],
    })]);
    expect(out[0].episodeUrls).toEqual([M3U8(1), "", M3U8(3)]);
    expect(out[0].episodeNames).toBeUndefined();
    expect(out[0].episodes).toBe(3);
  });

  it("两者皆缺失：不生空集表，episodes 已知集数保留", () => {
    const out = sanitizeWatchHistory([hist()]);
    expect(out[0].episodeUrls).toBeUndefined();
    expect(out[0].episodeNames).toBeUndefined();
    expect(out[0].episodes).toBe(3);
  });

  it("names-only 往返稳定：JSON 落盘→水合→再水合集名不变", () => {
    const once = sanitizeWatchHistory([hist({
      episodeNames: ["第1集", "第2集", "第3集"],
    })]);
    const revived = sanitizeWatchHistory(JSON.parse(JSON.stringify(once)));
    expect(revived[0].episodeNames).toEqual(["第1集", "第2集", "第3集"]);
    expect(revived[0].episodeUrls).toBeUndefined();
    const twice = sanitizeWatchHistory(revived);
    expect(twice[0].episodeNames).toEqual(once[0].episodeNames);
    expect(twice[0].episodeUrls).toBeUndefined();
  });

  it("保护基线：两者皆在空位保位不变（Low1）", () => {
    const out = sanitizeWatchHistory([hist({
      episodeUrls: [M3U8(1), "", M3U8(3)],
      episodeNames: ["第1集", "第2集", "第3集"],
    })]);
    expect(out[0].episodeUrls).toEqual([M3U8(1), "", M3U8(3)]);
    expect(out[0].episodeNames).toEqual(["第1集", "第2集", "第3集"]);
    expect(out[0].episodes).toBe(3);
  });
});
