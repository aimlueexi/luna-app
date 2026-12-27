// QA 修前红用例（2026-12-27）：Player 卸载回写进度闭包 bug。
// 变更单 ops-system/changes/20261227-player-progress-closure.md。
// 背景：App onPlayerProgress useCallback 依赖 activePlayerItem.id，
// PlayerPage 无 key，相关推荐切条目不重挂载；Player 卸载 effect
// deps=[] 闭包捕获挂载时 onProgress，退出最终进度写首个条目。
// 中途 timeUpdate 节流写随 attemptKey 重订阅，不受影响（守护用例）。
// 完成条件：①切条目后卸载只调新 onProgress、旧零调用（核心，修前红）
// ②同条目卸载回写不退步；直播/无时长不回写（守护，修前绿）
// ③同条目同 attempt 仅 onProgress 身份变（模拟语言变，App useCallback
//   依赖 tf）：timeUpdate 节流写与卸载回写都走新回调、旧零调用。
// 只写测试不改业务代码。守护型用例名带「守护」。
import { act, cleanup, render } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { Dimensions } from "react-native";
import * as SafeArea from "react-native-safe-area-context";
import {
  PlayerPage,
  __setBufferSwitchMsForTest,
  __setFirstFrameSwitchMsForTest,
  __setSlowBufferMsForTest,
} from "../src/Player";
import { __resetOrientationControllerForTest } from "../src/orientation";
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
    // remove 真注销：从监听表删除该回调（整改轮2 L3）。旧 no-op 时
    // 旧 attempt 监听残留、靠 attemptKeyRef 守卫才不串写，守护用例
    // 判别力被守卫掩盖；真注销后 emit 只达当前 attempt 监听，且可
    // 断言监听表长度=1 实锤业务 cleanup 真调了 remove。
    return {
      remove: jest.fn(() => {
        const arr = mockListeners[ev];
        if (!arr) return;
        const i = arr.indexOf(cb);
        if (i >= 0) arr.splice(i, 1);
      }),
    };
  }),
};
// 旧 attempt 监听器在 attempt 切换/卸载时经 remove 真注销（见上），
// 全量 emit 只达当前 attempt；attemptKeyRef 守卫仍是迟到事件的
// 第二道防线，但不再是本 harness 隔离旧监听的唯一机制。
const emit = async (ev: string, payload?: any) => {
  await act(async () => { (mockListeners[ev] || []).forEach((cb) => cb(payload)); });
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

const useFake = () =>
  jest.useFakeTimers({
    doNotFake: [
      "requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
      "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime",
    ] as any,
  });
const flush = async (rounds = 8) => {
  for (let i = 0; i < rounds; i++) await act(async () => { await Promise.resolve(); });
};

const SOURCES = [
  { id: "s1", name: "源A", api: "https://cms-a.example.com/api", enabled: true, isDefault: true },
  { id: "s2", name: "源B", api: "https://cms-b.example.com/api", enabled: true },
];
type Opts = { live?: boolean; itemId?: string; title?: string; onProgress?: any };
const renderPlayer = async (opts: Opts = {}) => {
  const cur: any = {
    live: false, itemId: "cms-601", title: "条目A", onProgress: jest.fn(),
    ...opts,
  };
  const build = () => {
    const item: any = cur.live
      ? { id: "live-cctv1", title: "CCTV-1 综合", poster: "", category: "直播", episodes: 1, episodeUrls: ["https://live.example.com/cctv1.m3u8"] }
      : {
          id: cur.itemId, cmsId: cur.itemId.replace("cms-", ""), title: cur.title,
          poster: "", category: "电视剧", year: "2024", episodes: 3,
          cmsSourceApi: SOURCES[0].api, cmsSourceName: "源A",
          episodeUrls: [1, 2, 3].map((n) => `https://a.com/${cur.itemId}/${n}.m3u8`),
        };
    return (
      <PlayerPage
        {...({
          item, launchTick: 0, selectedEpisode: 1,
          setSelectedEpisode: () => {},
          lang: "zh-CN",
          t: (k: string) => tr("zh-CN" as any, k),
          tf: (k: string, v: any) => trf("zh-CN" as any, k, v),
          prefs: { autoPlay: false, loopSingle: false, quality: "AUTO", speed: 1, subtitles: false, subtitleUrl: "" },
          setQuality: () => {}, setSpeed: () => {}, setAspect: () => {},
          videoSources: SOURCES, adultFilter: true, hideAdultSource: false,
          probes: { s2: { status: "ok", ms: 10, streamMs: 10, probedAt: Date.now() } },
          probe: jest.fn(), resumePosition: 0, related: [],
          onClose: () => {}, onSwitchSource: () => {}, onAutoSwitch: jest.fn(),
          onProgress: cur.onProgress, onEndedMark: jest.fn(), onEpisodePlayed: () => {},
          onOpenRelated: () => {}, onGestureHintShown: () => {}, showToast: jest.fn(),
        } as any)}
      />
    );
  };
  const utils: any = await render(build());
  await flush();
  // 同一元素类型、无 key rerender = 切条目不重挂载（复现 App 现状）
  const rerenderWith = async (patch: Opts) => {
    Object.assign(cur, patch);
    await utils.rerender(build());
    await flush();
  };
  return { utils, rerenderWith, cur };
};

// 驱动进度进 stateRef：sourceLoad 以 player.duration 置 duration，
// timeUpdate 置 currentTime/duration（并触发一次节流 onProgress，
// 断言卸载回写前须 mockClear 隔离）。
const driveProgress = async (current: number, duration: number) => {
  mockPlayer.currentTime = current;
  mockPlayer.duration = duration;
  await emit("sourceLoad");
  await emit("timeUpdate", { currentTime: current, bufferedPosition: current });
  await flush();
};
const unmount = async (utils: any) => {
  await act(async () => { utils.unmount(); });
  await flush();
};

const mockInsets = (SafeArea as any).useSafeAreaInsets() as any;
beforeEach(() => {
  useFake();
  Dimensions.set({
    window: { width: 390, height: 844, scale: 2, fontScale: 1 },
    screen: { width: 390, height: 844, scale: 2, fontScale: 1 },
  } as any);
  Object.assign(mockInsets, { top: 0, left: 0, bottom: 0, right: 0 });
  Object.keys(mockListeners).forEach((k) => delete mockListeners[k]);
  mockPlayer.currentTime = 0;
  mockPlayer.duration = 100;
  mockPlayer.play.mockClear(); mockPlayer.pause.mockClear(); mockPlayer.replace.mockClear();
  __resetOrientationControllerForTest();
  __setSlowBufferMsForTest(1000);
  __setFirstFrameSwitchMsForTest(60000);
  __setBufferSwitchMsForTest(60000);
  (globalThis as any).fetch = jest.fn(async () => ({
    ok: true, status: 200, json: async () => ({}), text: async () => "",
  }));
});
afterEach(async () => {
  await act(async () => { cleanup(); });
  jest.clearAllTimers();
  jest.useRealTimers();
  __setSlowBufferMsForTest(8000);
  __setFirstFrameSwitchMsForTest(8000);
  __setBufferSwitchMsForTest(15000);
  __resetOrientationControllerForTest();
});

describe("Player 卸载回写进度闭包（CR-20261227）", () => {
  it("核心：切条目 A→B 后卸载，最终进度只调新 onProgress(B)、旧(A)零调用", async () => {
    const onA: any = jest.fn();
    const onB: any = jest.fn();
    const { utils, rerenderWith } = await renderPlayer({ itemId: "cms-601", title: "条目A", onProgress: onA });
    await driveProgress(50, 200);
    // 切条目：item.id 变重置 currentTime/duration，onProgress 身份变
    await rerenderWith({ itemId: "cms-602", title: "条目B", onProgress: onB });
    await driveProgress(90, 300);
    onA.mockClear(); onB.mockClear();
    await unmount(utils);
    // B 进度 90/300：pct=30，minutesLeft=round(210/60)=4
    expect(onA).not.toHaveBeenCalled();
    expect(onB).toHaveBeenCalledTimes(1);
    expect(onB).toHaveBeenCalledWith(30, 90, 4);
  });

  it("核心：多次切条目 A→B→C 后卸载，只调最新 onProgress(C)、A/B 零调用", async () => {
    const onA: any = jest.fn();
    const onB: any = jest.fn();
    const onC: any = jest.fn();
    const { utils, rerenderWith } = await renderPlayer({ itemId: "cms-601", title: "条目A", onProgress: onA });
    await driveProgress(50, 200);
    await rerenderWith({ itemId: "cms-602", title: "条目B", onProgress: onB });
    await driveProgress(90, 300);
    await rerenderWith({ itemId: "cms-603", title: "条目C", onProgress: onC });
    await driveProgress(40, 160);
    onA.mockClear(); onB.mockClear(); onC.mockClear();
    await unmount(utils);
    // C 进度 40/160：pct=25，minutesLeft=round(120/60)=2
    expect(onA).not.toHaveBeenCalled();
    expect(onB).not.toHaveBeenCalled();
    expect(onC).toHaveBeenCalledTimes(1);
    expect(onC).toHaveBeenCalledWith(25, 40, 2);
  });

  it("守护：同条目卸载回写不退步（值与节流写同口径）", async () => {
    const onA: any = jest.fn();
    const { utils } = await renderPlayer({ itemId: "cms-601", title: "条目A", onProgress: onA });
    await driveProgress(50, 200);
    onA.mockClear();
    await unmount(utils);
    // 50/200：pct=25，minutesLeft=round(150/60)=3
    expect(onA).toHaveBeenCalledTimes(1);
    expect(onA).toHaveBeenCalledWith(25, 50, 3);
  });

  it("守护：直播卸载不回写进度", async () => {
    const onLive: any = jest.fn();
    const { utils } = await renderPlayer({ live: true, onProgress: onLive });
    await driveProgress(50, 100);
    onLive.mockClear();
    await unmount(utils);
    expect(onLive).not.toHaveBeenCalled();
  });

  it("守护：无时长（duration=0）卸载不回写进度", async () => {
    const onA: any = jest.fn();
    const { utils } = await renderPlayer({ itemId: "cms-601", title: "条目A", onProgress: onA });
    await driveProgress(50, 0);
    onA.mockClear();
    await unmount(utils);
    expect(onA).not.toHaveBeenCalled();
  });

  it("守护：切条目后新条目尚无进度即卸载，新旧回调都不写（不串旧进度）", async () => {
    const onA: any = jest.fn();
    const onB: any = jest.fn();
    const { utils, rerenderWith } = await renderPlayer({ itemId: "cms-601", title: "条目A", onProgress: onA });
    await driveProgress(50, 200);
    await rerenderWith({ itemId: "cms-602", title: "条目B", onProgress: onB });
    onA.mockClear(); onB.mockClear();
    await unmount(utils);
    expect(onA).not.toHaveBeenCalled();
    expect(onB).not.toHaveBeenCalled();
  });

  it("守护：切条目后中途 timeUpdate 节流写走新 onProgress(B)、不写旧(A)", async () => {
    const onA: any = jest.fn();
    const onB: any = jest.fn();
    const { rerenderWith } = await renderPlayer({ itemId: "cms-601", title: "条目A", onProgress: onA });
    await driveProgress(50, 200);
    expect(mockListeners["timeUpdate"]).toHaveLength(1);
    await rerenderWith({ itemId: "cms-602", title: "条目B", onProgress: onB });
    // 判别力实锤（L3）：切 attempt 后旧监听已被 remove 真注销，
    // 表中只剩新 attempt 一条。若业务 cleanup 漏调 remove（或
    // harness remove 退回 no-op），此处长度=2 直接红，不靠
    // attemptKeyRef 守卫掩盖；下方恰一次调用同理。
    expect(mockListeners["timeUpdate"]).toHaveLength(1);
    onA.mockClear(); onB.mockClear();
    await driveProgress(90, 300);
    expect(onA).not.toHaveBeenCalled();
    expect(onB).toHaveBeenCalledTimes(1);
    expect(onB).toHaveBeenCalledWith(30, 90, 4);
  });

  it("核心：同条目同 attempt 仅 onProgress 身份变（模拟语言变），节流写与卸载回写都走新回调", async () => {
    const onOld: any = jest.fn();
    const onNew: any = jest.fn();
    const { utils, rerenderWith } = await renderPlayer({ itemId: "cms-601", title: "条目A", onProgress: onOld });
    // 先写一次：50/200 pct=25，historyWriteRef={pct:25}
    await driveProgress(50, 200);
    expect(mockListeners["timeUpdate"]).toHaveLength(1);
    // 仅换 onProgress 身份（条目/集/源不变=同 attempt，不重订阅）：
    // 监听表仍一条，证明走的是「不换 attempt 读最新回调」路径，
    // 而非靠重订阅新监听捕获新回调。
    await rerenderWith({ onProgress: onNew });
    expect(mockListeners["timeUpdate"]).toHaveLength(1);
    onOld.mockClear(); onNew.mockClear();
    // 节流可写：60/200 pct=30，与上次 pct 差 5≥2（不靠 10 秒时间窗）
    await driveProgress(60, 200);
    expect(onOld).not.toHaveBeenCalled();
    expect(onNew).toHaveBeenCalledTimes(1);
    // 60/200：pct=30，minutesLeft=round(140/60)=2
    expect(onNew).toHaveBeenCalledWith(30, 60, 2);
    // 卸载回写同走新回调、旧零调用
    onOld.mockClear(); onNew.mockClear();
    await unmount(utils);
    expect(onOld).not.toHaveBeenCalled();
    expect(onNew).toHaveBeenCalledTimes(1);
    expect(onNew).toHaveBeenCalledWith(30, 60, 2);
    // 卸载后监听全注销（remove 真注销的另一实锤）
    expect(mockListeners["timeUpdate"] ?? []).toHaveLength(0);
  });
});
