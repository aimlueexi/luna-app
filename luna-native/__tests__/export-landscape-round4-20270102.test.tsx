// QA 定稿 round4（2027-01-02，CR-20270102-export-landscape-fix，复审残留补异常）。
// 只 QA 写用例，禁止改业务代码；本文件 = 播放器/骨架/下方区/资源抽屉
// 禁用面 toast+日志双有验收标准 + 修前红证据。round1-3 已覆盖项不重复。
//
// ==== 复审残留 -> 用例映射（Developer 实现须满足，写法不限）====
// R4-1 电影（单集，非剧集）点底栏「选集」钮：禁用态由
//    accessibilityState.disabled=true 表达，Pressable 本身不得
//    disabled=true 吞点击；点击必须 toast+日志两者都有（说明电影/
//    单集无选集类原因），且不打开选集抽屉、不改当前集。
// R4-2 直播点底栏「资源」钮：同口径，toast+日志双有（说明直播
//    不可切换资源类原因），且不打开资源抽屉、不触发换源。
// R4-3 失败/取址骨架（PlayerSkeletonView loading 态，失败流程同
//    组件）点「倍速」「字幕」「选集」三钮：三钮各自 toast+日志
//    双有（说明骨架/取址期暂不可操作类原因），不得 disabled 吞
//    点击静默；点击不触发重试/换源/返回/开资源/选集回调。
//    接缝（新增可选 prop，QA 按此传参、开发按此实现并由宿主
//    App/Player/Detail 传入既有 showToast）：
//    PlayerSkeletonView showToast?: (msg: string) => void。
// R4-4 BelowSection 禁用行 toast+日志双有（现状只落日志）：
//    (a) 源卡「切换资源」switchDisabled 行；(b) 未更新集
//    （超出可播集数）选集格。两处均 accessibilityState.disabled
//    =true、Pressable disabled 假，点击 toast+日志双有且不
//    切换/不选集。接缝：BelowSection showToast?: (msg) => void，
//    宿主传入既有 showToast。
// R4-5 SourcesSheet 禁用行 toast+日志双有（现状只落日志）：
//    (a) 无此资源（notfound 新鲜）行；(b) 当前源行。两处均
//    accessibilityState.disabled=true、Pressable disabled 假，
//    点击 toast+日志双有且不触发 onPick。接缝：
//    SourcesSheetBody showToast?: (msg) => void，宿主传入。
//
// ==== 异常用例覆盖表（Lu 2027-01-02 硬规则：功能×异常×用例）====
// 底栏选集钮 电影单集禁用点击   R4-电影点选集钮toast加日志
// 底栏资源钮 直播禁用点击       R4-直播点资源钮toast加日志
// 骨架倍速钮 取址期禁用点击     R4-骨架点倍速钮toast加日志
// 骨架字幕钮 取址期禁用点击     R4-骨架点字幕钮toast加日志
// 骨架选集钮 取址期禁用点击     R4-骨架点选集钮toast加日志
// 下方区源卡 切换禁用点击       R4-BelowSection切换资源禁用行toast加日志
// 下方区选集 未更新集禁用点击   R4-BelowSection未更新集禁用格toast加日志
// 资源抽屉行 无此资源禁用点击   R4-SourcesSheet无此资源行toast加日志
// 资源抽屉行 当前源禁用点击     R4-SourcesSheet当前源行toast加日志
// 证据等级：组件行为断言，不宣称真机像素；真机触摸以 G4 验收。
import { act, cleanup, fireEvent, render } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { Dimensions } from "react-native";
import { BelowSection } from "../src/BelowSection";
import { clearFeedbackLogs, getFeedbackLogs, setFeedbackEnabled } from "../src/feedbackLog";
import { tr, trf } from "../src/i18n";
import { PlayerPage, __setFirstFrameSwitchMsForTest, __setSlowBufferMsForTest } from "../src/Player";
import { PlayerSkeletonView } from "../src/PlaybackFailure";
import { SourcesSheetBody } from "../src/SourcesSheet";

const mockPlayer: any = {
  currentTime: 0, duration: 100, bufferedPosition: 0, volume: 1, muted: false,
  playbackRate: 1, loop: false, maxResolution: null, subtitleTrack: null,
  availableVideoTracks: [], availableSubtitleTracks: [],
  play: jest.fn(), pause: jest.fn(), replace: jest.fn(), replay: jest.fn(),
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
        enterFullscreen: jest.fn(), exitFullscreen: jest.fn(),
        startPictureInPicture: jest.fn(), stopPictureInPicture: jest.fn(),
      }));
      return <View {...props} />;
    }),
    isPictureInPictureSupported: () => false,
  };
});

const t = (k: string) => tr("zh-CN" as any, k);
const tf = (k: string, v: any) => trf("zh-CN" as any, k, v);
const flush = async (rounds = 10) => {
  for (let i = 0; i < rounds; i++) await act(async () => { await Promise.resolve(); });
};
const logCountMatching = (re: RegExp) =>
  getFeedbackLogs().filter((l: any) => re.test(l.message)).length;
const a11yDisabled = (el: any): boolean => el.props.accessibilityState?.disabled === true;

// 禁用点击双反馈：toast 新增一条且文案说明原因，日志新增一条同口径
const expectToastAndLog = (
  showToast: any, toastBaseline: number, logBaseline: number,
  toastRe: RegExp, logRe: RegExp,
) => {
  expect(showToast.mock.calls.length).toBeGreaterThan(toastBaseline);
  expect(String(showToast.mock.calls.at(-1)?.[0] ?? "")).toMatch(toastRe);
  expect(logCountMatching(logRe)).toBeGreaterThan(logBaseline);
};
const expectDisabledNotSwallowing = (el: any) => {
  expect(a11yDisabled(el)).toBe(true);
  expect(el.props.disabled).toBeFalsy();
};

beforeEach(async () => {
  jest.useFakeTimers({
    doNotFake: ["requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
      "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime"] as any,
  });
  Dimensions.set({
    window: { width: 390, height: 844, scale: 2, fontScale: 1 },
    screen: { width: 390, height: 844, scale: 2, fontScale: 1 },
  } as any);
  await clearFeedbackLogs();
  setFeedbackEnabled(true);
  __setSlowBufferMsForTest(60000);
  __setFirstFrameSwitchMsForTest(60000);
});
afterEach(async () => {
  await act(async () => { cleanup(); });
  jest.clearAllTimers();
  jest.useRealTimers();
});

const SOURCES = [
  { id: "s1", name: "源A", api: "https://cms-a.example.com/api", enabled: true, isDefault: true },
  { id: "s2", name: "源B", api: "https://cms-b.example.com/api", enabled: true },
];
const renderPlayer = async (item: any, showToast: any, extra: Record<string, any> = {}) => {
  const ui: any = await render(
    <PlayerPage
      {...({
        item, launchTick: 0, selectedEpisode: 1, setSelectedEpisode: jest.fn(),
        lang: "zh-CN", t, tf,
        prefs: { autoPlay: false, loopSingle: false, quality: "AUTO", speed: 1, subtitles: false, subtitleUrl: "" },
        setQuality: () => {}, setSpeed: () => {}, setAspect: () => {},
        videoSources: SOURCES, adultFilter: true, hideAdultSource: false,
        probes: { s2: { status: "ok", ms: 10, streamMs: 10, probedAt: Date.now() } },
        probe: jest.fn(), resumePosition: 0, related: [],
        onClose: () => {}, onSwitchSource: jest.fn(), onAutoSwitch: jest.fn(),
        onProgress: () => {}, onEndedMark: () => {}, onEpisodePlayed: () => {},
        onOpenRelated: () => {}, onGestureHintShown: () => {}, showToast,
        ...extra,
      } as any)}
    />,
  );
  await flush();
  return ui;
};

// ================= R4-1/R4-2：Player 底栏禁用钮 =================
describe("R4 Player 底栏禁用钮 toast+日志双有（修前红）", () => {
  it("R4-电影点选集钮toast加日志：单集选集钮禁用态可点双反馈、不开抽屉不改集", async () => {
    const showToast = jest.fn();
    const setSelectedEpisode = jest.fn();
    const item: any = {
      id: "cms-901", cmsId: "901", title: "单集电影", poster: "",
      category: "电影", year: "2024", episodes: 1,
      cmsSourceApi: SOURCES[0].api, cmsSourceName: "源A",
      episodeUrls: ["https://a.com/movie.m3u8"],
    };
    const ui = await renderPlayer(item, showToast, { setSelectedEpisode });
    const btn = ui.getByTestId("player-ctl-episodes");
    expectDisabledNotSwallowing(btn);
    const toastBaseline = showToast.mock.calls.length;
    const logRe = /选集[^\n"]*(禁用|不可|电影|单集|无.*集|暂)/;
    const logBaseline = logCountMatching(logRe);
    await fireEvent.press(btn);
    await flush();
    expectToastAndLog(showToast, toastBaseline, logBaseline,
      /(选集|电影|单集|集)/, logRe);
    // 不打开选集抽屉（抽屉内集格标签不出现）、不改当前集
    expect(ui.queryByLabelText("第1集")).toBeNull();
    expect(setSelectedEpisode).not.toHaveBeenCalled();
  });

  it("R4-直播点资源钮toast加日志：直播资源钮禁用态可点双反馈、不开抽屉不换源", async () => {
    const showToast = jest.fn();
    const onSwitchSource = jest.fn();
    const item: any = {
      id: "live-cctv1", title: "CCTV-1 综合", poster: "", category: "直播",
      episodes: 1, episodeUrls: ["https://live.example.com/cctv1.m3u8"],
    };
    const ui = await renderPlayer(item, showToast, { onSwitchSource });
    const btn = ui.getByTestId("player-ctl-sources");
    expectDisabledNotSwallowing(btn);
    const toastBaseline = showToast.mock.calls.length;
    const logRe = /资源[^\n"]*(禁用|不可|直播|暂)/;
    const logBaseline = logCountMatching(logRe);
    await fireEvent.press(btn);
    await flush();
    expectToastAndLog(showToast, toastBaseline, logBaseline,
      /(资源|直播|切换)/, logRe);
    // 不打开资源抽屉（抽屉头重新测速不出现）、不触发换源
    expect(ui.queryByLabelText("重新测速")).toBeNull();
    expect(onSwitchSource).not.toHaveBeenCalled();
  });
});

// ================= R4-3：骨架三钮 =================
describe("R4 骨架倍速/字幕/选集钮 toast+日志双有（修前红）", () => {
  const renderSkeleton = async (showToast: any) => {
    const callbacks = {
      onRetry: jest.fn(), onSwitchFastest: jest.fn(), onBack: jest.fn(),
      onOpenSources: jest.fn(), onSelectEpisode: jest.fn(),
    };
    const item: any = {
      id: "cms-601", cmsId: "601", title: "骨架测试剧", poster: "",
      category: "电视剧", year: "2024", episodes: 3,
      cmsSourceApi: SOURCES[0].api, cmsSourceName: "源A",
    };
    const ui: any = await render(
      <PlayerSkeletonView
        {...({
          item, ep: 1, status: "loading", phase: "fetch", startedAt: Date.now(),
          switchDisabled: false, t, tf, showToast,
          ...callbacks,
          onToggleLandscape: () => {}, onToggleAspect: () => {}, aspect: "fit",
          related: [], pipSupported: false, enabledCount: 2,
        } as any)}
      />,
    );
    await flush();
    return { ui, callbacks };
  };
  const pressSkeletonBtn = async (
    testID: string, nameRe: string, toastRe: RegExp,
  ) => {
    const showToast = jest.fn();
    const { ui, callbacks } = await renderSkeleton(showToast);
    const btn = ui.getByTestId(testID);
    expectDisabledNotSwallowing(btn);
    const toastBaseline = showToast.mock.calls.length;
    const logRe = new RegExp(`${nameRe}[^\\n"]*(禁用|不可|骨架|取址|加载|失败|暂)`);
    const logBaseline = logCountMatching(logRe);
    await fireEvent.press(btn);
    await flush();
    expectToastAndLog(showToast, toastBaseline, logBaseline, toastRe, logRe);
    // 禁用点击不得误触发任何骨架动作回调
    expect(callbacks.onRetry).not.toHaveBeenCalled();
    expect(callbacks.onSwitchFastest).not.toHaveBeenCalled();
    expect(callbacks.onBack).not.toHaveBeenCalled();
    expect(callbacks.onOpenSources).not.toHaveBeenCalled();
    expect(callbacks.onSelectEpisode).not.toHaveBeenCalled();
  };

  it("R4-骨架点倍速钮toast加日志：取址期倍速钮禁用态可点双反馈、不触发回调", async () => {
    await pressSkeletonBtn("player-ctl-speed", "倍速", /(倍速|加载|取址|暂|不可)/);
  });

  it("R4-骨架点字幕钮toast加日志：取址期字幕钮禁用态可点双反馈、不触发回调", async () => {
    await pressSkeletonBtn("player-ctl-subtitles", "字幕", /(字幕|加载|取址|暂|不可)/);
  });

  it("R4-骨架点选集钮toast加日志：取址期选集钮禁用态可点双反馈、不触发回调", async () => {
    await pressSkeletonBtn("player-ctl-episodes", "选集", /(选集|加载|取址|暂|不可)/);
  });
});

// ================= R4-4：BelowSection 禁用行 =================
describe("R4 BelowSection 禁用行 toast+日志双有（修前红）", () => {
  const belowItem: any = {
    id: "cms-601", title: "下方区测试剧", poster: "", category: "电视剧",
    year: "2024", episodes: 3, totalEpisodes: 5, description: "简介文本",
  };
  const renderBelow = async (showToast: any, extra: Record<string, any> = {}) => {
    const ui: any = await render(
      <BelowSection
        {...({
          item: belowItem, t, tf, showToast,
          descExpanded: false, onToggleDesc: () => {},
          ...extra,
        } as any)}
      />,
    );
    await flush();
    return ui;
  };

  it("R4-BelowSection切换资源禁用行toast加日志：switchDisabled 点击双反馈、不切换", async () => {
    const showToast = jest.fn();
    const onSwitchSource = jest.fn();
    const ui = await renderBelow(showToast, {
      sourceName: "源A", onSwitchSource, switchDisabled: true, episodes: null,
    });
    const row = ui.getByLabelText("切换资源");
    expectDisabledNotSwallowing(row);
    const toastBaseline = showToast.mock.calls.length;
    const logRe = /(切换资源|下方区)[^\n"]*(禁用|不可|无可切换|暂)/;
    const logBaseline = logCountMatching(logRe);
    await fireEvent.press(row);
    await flush();
    expectToastAndLog(showToast, toastBaseline, logBaseline,
      /(切换资源|资源|不可|暂)/, logRe);
    expect(onSwitchSource).not.toHaveBeenCalled();
  });

  it("R4-BelowSection未更新集禁用格toast加日志：第5集未更新点击双反馈、不选集", async () => {
    const showToast = jest.fn();
    const onSelect = jest.fn();
    const ui = await renderBelow(showToast, {
      episodes: {
        total: 3, current: 1, onSelect, desc: false,
        onToggleDesc: () => {}, page: 0, onPage: () => {},
      },
    });
    const cell = ui.getByLabelText("第5集");
    expectDisabledNotSwallowing(cell);
    const toastBaseline = showToast.mock.calls.length;
    const logRe = /选集[^\n"]*(禁用|不可|未更新|无资源|暂)/;
    const logBaseline = logCountMatching(logRe);
    await fireEvent.press(cell);
    await flush();
    expectToastAndLog(showToast, toastBaseline, logBaseline,
      /(未更新|集|资源|不可|暂)/, logRe);
    expect(onSelect).not.toHaveBeenCalled();
  });
});

// ================= R4-5：SourcesSheet 禁用行 =================
describe("R4 SourcesSheet 禁用行 toast+日志双有（修前红）", () => {
  const renderSheet = async (showToast: any, onPick: any) => {
    const ui: any = await render(
      <SourcesSheetBody
        {...({
          cur: { id: "cms-601", title: "资源抽屉测试剧", cmsSourceApi: SOURCES[0].api, cmsSourceName: "源A" },
          videoSources: SOURCES, adultFilter: true, hideAdultSource: false,
          probes: {
            s1: { status: "ok", ms: 10, streamMs: 10, episodes: 3, probedAt: Date.now() },
            s2: { status: "notfound", ms: 10, probedAt: Date.now() },
          },
          onRetest: jest.fn(), onPick, t, tf, showToast,
        } as any)}
      />,
    );
    await flush();
    return ui;
  };

  it("R4-SourcesSheet无此资源行toast加日志：notfound 行禁用态可点双反馈、不触发 onPick", async () => {
    const showToast = jest.fn();
    const onPick = jest.fn();
    const ui = await renderSheet(showToast, onPick);
    const row = ui.getByLabelText("源B");
    expectDisabledNotSwallowing(row);
    const toastBaseline = showToast.mock.calls.length;
    const logRe = /(无此资源|资源抽屉)[^\n"]*(禁用|不可|暂|无此资源)/;
    const logBaseline = logCountMatching(logRe);
    await fireEvent.press(row);
    await flush();
    expectToastAndLog(showToast, toastBaseline, logBaseline,
      /(无此资源|资源|不可|暂)/, logRe);
    expect(onPick).not.toHaveBeenCalled();
  });

  it("R4-SourcesSheet当前源行toast加日志：当前源行禁用态可点双反馈、不触发 onPick", async () => {
    const showToast = jest.fn();
    const onPick = jest.fn();
    const ui = await renderSheet(showToast, onPick);
    const row = ui.getByLabelText(/源A · 当前播放/);
    expectDisabledNotSwallowing(row);
    const toastBaseline = showToast.mock.calls.length;
    const logRe = /当前源[^\n"]*(点击|已是|禁用|不可|暂)/;
    const logBaseline = logCountMatching(logRe);
    await fireEvent.press(row);
    await flush();
    expectToastAndLog(showToast, toastBaseline, logBaseline,
      /(当前|已是|正在播放|源)/, logRe);
    expect(onPick).not.toHaveBeenCalled();
  });
});
