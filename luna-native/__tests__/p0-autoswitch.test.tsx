import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { BackHandler } from "react-native";
import App from "../App";
import { installFetch, makeFetchMock } from "./mock-fetch";
import { __setBufferSwitchMsForTest } from "../src/Player";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// expo-video mock（同 player.test.tsx）：事件经 addListener 捕获后手动 emit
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

// 三源同片（vod_id 各异，与真实多源一致）：A 默认、B 探活慢、C 探活快
const HOSTS: Record<string, { id: number; stream: string; delay: number }> = {
  "cms-a.example.com": { id: 601, stream: "https://a.com/1.m3u8", delay: 0 },
  // B 不用固定延迟：探活耗时用真实时钟测，固定差距在慢 runner 上可被调度抖动翻转
  // （#18/#22 P0-1.1 失败）。改 deferred 门控，且门控须挂流层：选源/池排序
  // 已改 streamMs 口径（首分片耗时优先、总 ms 兜底），旧门控挂 B 的 wd
  // 接口请求只撑大总 ms，B/C 的 streamMs 都是即时 mock 的几毫秒竞速，
  // C 胜 B 不再成立（P0-1.1 切到 B、P0-2.1/2.3 同理）。现挂 B 的 m3u8
  // 流请求，settleProbes 等 B 流层已挂时长超过 C 总 ms 才放行，
  // B 的 streamMs 必然大于 C 的 streamMs（见 settleProbes），与机器速度无关。
  "cms-b.example.com": { id: 602, stream: "https://b.com/1.m3u8", delay: 0 },
  "cms-c.example.com": { id: 603, stream: "https://c.com/1.m3u8", delay: 0 },
};
const vod = (h: { id: number; stream: string }) => ({
  vod_id: h.id,
  vod_name: "播放测试剧",
  vod_pic: "",
  type_name: "电视剧",
  vod_year: 2024,
  vod_hits: 10,
  vod_play_url: [1,2,3].map((n)=>`第${n}集$${h.stream}`).join("#"),
});
let liveM3u = "";
// B 源流层门控：每例重置，settleProbes 在 A/C 落定且 B 流层已挂
// 时长超过 C 总 ms 后放行；afterEach 兜底放行防泄漏到下一例。
// bStreamStartedAt 记 B 首个 m3u8 请求到达时刻（>= 探活 streamT0），
// 放行时刻与它的差是 B streamMs 的下界。
let releaseB: (() => void) | null = null;
let bGate: Promise<void> = Promise.resolve();
let bStreamStartedAt = 0;
const mockFetch = makeFetchMock(async (u) => {
  const host = Object.keys(HOSTS).find((h) => u.includes(h));
  // CR-20261231 验可播：分片非空 TS 字节（空体 unknown 探活不算活）；
  // A 流改可播——旧 a.com 404 在新口径下初始取址即被判 unplayable
  // 换到 C，P0 前提「当前 A 播放中报错/缓冲才切」不成立。自动切
  // 本就排除当前源，A 探活 ok 不影响 C 胜 B 断言。
  if (u.endsWith(".ts")) return { ok: true, status: 206, json: async () => ({}), text: async () => "\x47\x40\x00\x10segment" };
  if (/\.m3u8($|\?)/.test(u) && !u.includes("live.example.com")) {
    // 流层门控：只挂 B 的播放列表请求（探活 checkStreamAlive 首跳），
    // 接口 wd 不挂——streamMs 口径下只有流层耗时决定 C 胜 B
    if (u.includes("b.com")) {
      if (!bStreamStartedAt) bStreamStartedAt = Date.now();
      await bGate;
    }
    return { ok: true, status: 200, json: async () => ({}), text: async () => "#EXTM3U\n#EXTINF:10,\nseg.ts\n" };
  }
  if (u.includes("live.example.com"))
    return { ok: true, status: 200, json: async () => ({}), text: async () => liveM3u };
  if (host) {
    const h = HOSTS[host];
    if (u.includes("wd=") && h.delay) await new Promise((r) => setTimeout(r, h.delay));
    if (u.includes("ids=")) return { ok: true, status: 200, json: async () => ({ list: [vod(h)] }), text: async () => "" };
    return { ok: true, status: 200, json: async () => ({ list: [vod(h)], class: [{ type_id: 2, type_name: "电视剧" }], pagecount: 1 }), text: async () => "" };
  }
  if (u.includes("search_subjects")) return { ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" };
  return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
});

// BackHandler 捕获：记录全部 handler，pressBack 按注册逆序调用（与 RN 行为一致），首个返回 true 即消费
const backHandlers: Array<() => boolean> = [];
const pressBack = async (): Promise<boolean> => {
  let handled = false;
  await act(async () => {
    for (let i = backHandlers.length - 1; i >= 0; i--) {
      if (backHandlers[i]()) {
        handled = true;
        break;
      }
    }
  });
  return handled;
};

beforeEach(async () => {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem(
    "luna-video-sources",
    JSON.stringify([
      { id: "s1", name: "源A", api: "https://cms-a.example.com/api", enabled: true, isDefault: true },
      { id: "s2", name: "源B", api: "https://cms-b.example.com/api", enabled: true },
      { id: "s3", name: "源C", api: "https://cms-c.example.com/api", enabled: true },
    ]),
  );
  liveM3u = "";
  bStreamStartedAt = 0;
  bGate = new Promise<void>((r) => { releaseB = r; });
  installFetch(mockFetch);
  mockPlayer.currentTime = 0;
  mockPlayer.duration = 100;
  mockPlayer.replace.mockClear();
  Object.keys(mockListeners).forEach((k) => delete mockListeners[k]);
  backHandlers.length = 0;
  jest.spyOn(BackHandler, "addEventListener").mockImplementation((_ev: any, cb: any) => {
    backHandlers.push(cb);
    return {
      remove: () => {
        const i = backHandlers.indexOf(cb);
        if (i >= 0) backHandlers.splice(i, 1);
      },
    } as any;
  });
});
// 不显式 unmount：RNTL 自动 cleanup 负责卸载，手动再卸会双重卸载
// （CI 实据：afterEach hook 超时 + Cannot access .container on unmounted test renderer）
const renderApp = async () => render(<App />);
const releaseBGate = () => {
  const r = releaseB;
  releaseB = null;
  r?.();
};
afterEach(() => {
  releaseBGate();
  __setBufferSwitchMsForTest(15000);
  jest.useRealTimers();
  jest.restoreAllMocks();
});
// 缓冲段用假定时器确定性推进（规范7.4）：真实 300/600ms 定时器 + 固定 sleep 在慢 runner
// 上会被调度 stall 越过（2.2 睡 120ms 实际越过 300ms 缓冲阈值先切源；2.1 Toast 2.4s
// 过期被 waitFor 错过，负载下均已复现）。假定时器下 Toast 过期也受控，断言不靠轮询。
// 只假 setTimeout 家族 + Date：默认假定时器连 requestAnimationFrame 一起假，
// advance(15000) 会把海报骨架 Animated.loop 的上千帧动画在假时钟里逐帧执行，
// 慢 runner 上近乎挂死（#24 Run tests 21 分钟未完）。rAF/setImmediate/微任务走真实时钟，
// 推进只触发缓冲/Toast 等 setTimeout，确定性不变、帧数不爆炸。
const useBufferFakeTimers = () =>
  jest.useFakeTimers({
    doNotFake: [
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "setImmediate",
      "clearImmediate",
      "queueMicrotask",
      "nextTick",
      "performance",
      "hrtime",
    ] as any,
  });
const flushMicrotasks = async (rounds = 30) => {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};
const advance = async (ms: number) => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
  await flushMicrotasks();
};
// 切源链含 fetch 详情 + launchPlayer + replace effect，微任务轮数随调度变化：
// 条件循环等持久证据出现，不靠固定轮次（慢 runner 上 30 轮不够，负载下已复现）
const flushUntil = async (cond: () => boolean, label: string, rounds = 500) => {
  for (let i = 0; i < rounds && !cond(); i++) {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });
  }
  if (!cond()) throw new Error(`flushUntil 超时未满足: ${label}（${rounds} 轮）`);
};

const openPlayer = async (utils: any) => {
  await fireEvent.press(utils.getByLabelText("分类"));
  await waitFor(() => utils.getByText("播放测试剧"), { timeout: 15000 });
  await fireEvent.press(utils.getByLabelText("播放测试剧"));
  await waitFor(() => utils.getByText(/播放第1集/), { timeout: 15000 });
  await fireEvent.press(utils.getByText(/播放第1集/));
  // 新口径 ±10 仅非加载态可见（rawLoading 时隐藏）：先等底栏证明
  // 播放器已挂载，再 emit readyToPlay 出画面，±10 才上屏；旧 helper
  // 直接等「前进10秒」会等满超时（无人 emit 出画面事件）
  await waitFor(() => utils.getByTestId("player-bottom-bar"), { timeout: 15000 });
  await emit("statusChange", { status: "readyToPlay" });
  await waitFor(() => utils.getByLabelText("前进10秒"), { timeout: 15000 });
};
const replacedUris = () => mockPlayer.replace.mock.calls.map((c: any[]) => String(c[0]?.uri || ""));

// 等三源探活全部落定再触发报错：自动切 effect 在 probes 每次变化时按「已到达的最快」切，
// 探活未落定时切谁取决于到达顺序竞速。B 源流层门控挂起，先等 A/C 两行 ms 落定
// （树序 A、B、C，B 探活中无 ms 行，故两行依次为 A、C），再条件等待 B 流层
// 已挂时长超过 C 的总 ms（+20ms 余量）才放行：C 的 streamMs 不超过其总 ms，
// B 放行后的 streamMs 不小于已挂时长，故 B streamMs 必然大于 C streamMs，
// streamMs 口径下 C 胜 B 与机器速度/调度抖动无关（通常开抽屉等待期间已挂够，
// 条件等待立即满足，不额外拖慢）。三行齐后关抽屉并条件等待抽屉消失（sheet
// 非空时自动切 effect 不抢，关抽屉未落定就 emit 报错会错过切换，#22）。
// 落定后 emit 报错同步切源+Toast。
const settleProbes = async (utils: any) => {
  await fireEvent.press(utils.getByLabelText("资源"));
  await waitFor(() => utils.getByText("资源与测速"), { timeout: 15000 });
  await waitFor(() => expect(utils.getAllByText(/\d+ms/).length).toBe(2), { timeout: 15000 });
  const cMs = parseInt(String(utils.getAllByText(/\d+ms/)[1].props.children), 10);
  expect(Number.isFinite(cMs)).toBe(true);
  await waitFor(
    () => {
      expect(bStreamStartedAt).toBeGreaterThan(0);
      expect(Date.now() - bStreamStartedAt).toBeGreaterThan(cMs + 20);
    },
    { timeout: 15000 },
  );
  releaseBGate();
  await waitFor(() => expect(utils.getAllByText(/\d+ms/).length).toBe(3), { timeout: 15000 });
  await fireEvent.press(utils.getAllByLabelText("关闭").at(-1)!);
  await waitFor(() => expect(utils.queryByText("资源与测速")).toBeNull(), { timeout: 15000 });
};
// 第二批换源无 toast：报错后源名直接更新为胜出源，且无自动切换文案
const emitErrorExpectSource = async (utils: any, sourceName: string) => {
  await emit("statusChange", { status: "error" });
  expect(utils.queryByText(/已自动切换/)).toBeNull();
  expect(utils.getAllByText(sourceName).length).toBeGreaterThanOrEqual(1);
};

describe("P0：播放失败自动切源", () => {
  it("P0-1.1 播放报错后探活选最快其他源自动切、源名更新无 toast（C 快于 B，不回切当前 A）", async () => {
    const utils = await renderApp();
    await openPlayer(utils);
    await settleProbes(utils);
    expect(replacedUris().some((u: string) => u.includes("a.com"))).toBe(true);
    await emitErrorExpectSource(utils, "源C");
    await waitFor(() => expect(replacedUris().some((u: string) => u.includes("c.com"))).toBe(true), { timeout: 15000 });
    expect(replacedUris().some((u: string) => u.includes("b.com"))).toBe(false);
  }, 40000);

  it("P0-1.2 切过的源不再回切：第二次报错切到剩余源 B", async () => {
    const utils = await renderApp();
    await openPlayer(utils);
    await settleProbes(utils);
    await emitErrorExpectSource(utils, "源C");
    await waitFor(() => expect(replacedUris().some((u: string) => u.includes("c.com"))).toBe(true), { timeout: 15000 });
    await emitErrorExpectSource(utils, "源B");
    await waitFor(() => expect(replacedUris().some((u: string) => u.includes("b.com"))).toBe(true), { timeout: 15000 });
  }, 40000);

  it("P0-1.3 自动切满 2 次后停在错误层手动处理，不再自动切", async () => {
    const utils = await renderApp();
    await openPlayer(utils);
    await settleProbes(utils);
    await emit("statusChange", { status: "error" });
    await waitFor(() => expect(replacedUris().some((u: string) => u.includes("c.com"))).toBe(true), { timeout: 15000 });
    await emit("statusChange", { status: "error" });
    await waitFor(() => expect(replacedUris().some((u: string) => u.includes("b.com"))).toBe(true), { timeout: 15000 });
    const before = replacedUris().length;
    await emit("statusChange", { status: "error" });
    await waitFor(() => utils.getByText("播放失败"), { timeout: 15000 });
    // 自动切 effect 在 error/probes 变化时同步判定，探活已落定、次数已满 2，
    // 错误层出现即判定已完成，不用固定 sleep 猜时序（规范7.4）
    await flushMicrotasks();
    expect(replacedUris().length).toBe(before);
    utils.getByText("重试");
  }, 40000);
});

describe("P0：出画面后 15 秒中途缓冲超时切源", () => {
  it("P0-2.1 出画面后中途持续缓冲满 15 秒自动切最快源（14.9 秒不切、15 秒切）", async () => {
    const utils = await renderApp();
    await openPlayer(utils);
    // 缓冲超时回调读 probesRef 快照，探活未落定时 best 为空、永不切源
    await settleProbes(utils);
    // 播放到 42 秒后开始缓冲
    mockPlayer.currentTime = 42;
    await emit("timeUpdate", { currentTime: 42, bufferedPosition: 42 });
    // B+ 双阶段：本例测中途缓冲，须先出画面（readyToPlay 置 frameSeen 闩锁）
    // 再 loading，否则属未出画面起播阶段、8 秒即切，与 15 秒预期冲突；
    // 且在切假定时器前 emit，清掉已锚定的起播计时，中途计时自 loading 起算
    await emit("statusChange", { status: "readyToPlay" });
    // 探活已落定才切假定时器：只驱动缓冲计时与 Toast 过期，不冻住探活链
    useBufferFakeTimers();
    await emit("statusChange", { status: "loading" });
    await advance(14900);
    expect(replacedUris().some((u: string) => u.includes("c.com"))).toBe(false);
    expect(utils.queryByText(/已自动切换/)).toBeNull();
    expect(utils.queryAllByText("源C")).toHaveLength(0);
    await advance(200);
    await flushUntil(() => replacedUris().some((u: string) => u.includes("c.com")), "replace 到 c.com");
    // 无 toast，源名直接更新；replace 为持久证据
    expect(utils.queryByText(/已自动切换/)).toBeNull();
    expect(utils.getAllByText("源C").length).toBeGreaterThanOrEqual(1);
    expect(replacedUris().some((u: string) => u.includes("c.com"))).toBe(true);
  }, 40000);

  // sourceLoad 经 stateRef 读最新 resumePosition，切源后 resumeOverride 续播位置须应用
  it("P0-2.3 出画面后中途缓冲切源后续播位置应用", async () => {
    const utils = await renderApp();
    await openPlayer(utils);
    await settleProbes(utils);
    mockPlayer.currentTime = 42;
    await emit("timeUpdate", { currentTime: 42, bufferedPosition: 42 });
    // B+ 双阶段：同 P0-2.1，先 readyToPlay 出画面再 loading，
    // 本例测中途缓冲 15 秒切源（未出画面则 8 秒起播超时切，续播语义不成立）
    await emit("statusChange", { status: "readyToPlay" });
    useBufferFakeTimers();
    await emit("statusChange", { status: "loading" });
    await advance(15000);
    await flushUntil(() => replacedUris().some((u: string) => u.includes("c.com")), "replace 到 c.com");
    expect(replacedUris().some((u: string) => u.includes("c.com"))).toBe(true);
    mockPlayer.currentTime = 0;
    await emit("sourceLoad", {});
    expect(mockPlayer.currentTime).toBe(42);
  }, 40000);

  it("P0-2.2 出画面后中途缓冲在 15 秒内恢复则不切源", async () => {
    const utils = await renderApp();
    await openPlayer(utils);
    // B+ 双阶段：同 P0-2.1/2.3，先 readyToPlay 出画面再 loading 转中途场景；
    // 未出画面属起播阶段、8 秒即切，推进 12 秒恢复不切是假覆盖。
    // 且在切假定时器前 emit，清掉已锚定的起播计时，中途计时自 loading 起算，
    // 12 秒恢复点仍在 15 秒阈值内
    await emit("statusChange", { status: "readyToPlay" });
    useBufferFakeTimers();
    await emit("statusChange", { status: "loading" });
    await advance(12000);
    await emit("statusChange", { status: "readyToPlay" });
    // 越过 15s 缓冲阈值仍不切：恢复已清除缓冲计时
    await advance(10000);
    expect(replacedUris().some((u: string) => u.includes("c.com") || u.includes("b.com"))).toBe(false);
    expect(utils.queryByText(/已自动切换/)).toBeNull();
  }, 40000);
});

describe("P0：安卓返回键层级顺序", () => {
  it("P0-3.1 抽屉打开时返回键先关抽屉，不关播放器", async () => {
    const utils = await renderApp();
    await openPlayer(utils);
    await fireEvent.press(utils.getByLabelText("资源"));
    await waitFor(() => utils.getByText("资源与测速"), { timeout: 15000 });
    expect(await pressBack()).toBe(true);
    await waitFor(() => expect(utils.queryByText("资源与测速")).toBeNull(), { timeout: 15000 });
    utils.getByLabelText("前进10秒");
  });

  it("P0-3.2 详情打开时返回键关详情回列表；搜索打开时关搜索", async () => {
    const utils = await renderApp();
    await fireEvent.press(utils.getByLabelText("分类"));
    await waitFor(() => utils.getByText("播放测试剧"), { timeout: 15000 });
    await fireEvent.press(utils.getByLabelText("播放测试剧"));
    await waitFor(() => utils.getByText(/播放第1集/), { timeout: 15000 });
    expect(await pressBack()).toBe(true);
    await waitFor(() => expect(utils.queryByText(/播放第1集/)).toBeNull(), { timeout: 15000 });
    utils.getByText("播放测试剧");
    // 搜索层
    await fireEvent.press(utils.getByLabelText("首页"));
    await fireEvent.press(utils.getByLabelText("搜索"));
    await waitFor(() => utils.getByLabelText("返回"), { timeout: 15000 });
    expect(await pressBack()).toBe(true);
    await waitFor(() => expect(utils.queryByLabelText("返回")).toBeNull(), { timeout: 15000 });
  });

  it("P0-3.3 设置子页返回键回「我的」；首页无层时返回键不消费（交系统）", async () => {
    const utils = await renderApp();
    await waitFor(() => utils.getByLabelText("我的"), { timeout: 15000 });
    expect(await pressBack()).toBe(false);
    await fireEvent.press(utils.getByLabelText("我的"));
    await waitFor(() => utils.getByText("偏好与系统配置"), { timeout: 15000 });
    await fireEvent.press(utils.getByLabelText("网络与代理"));
    await waitFor(() => utils.getByText("保存代理设置"), { timeout: 15000 });
    expect(await pressBack()).toBe(true);
    await waitFor(() => expect(utils.queryByText("保存代理设置")).toBeNull(), { timeout: 15000 });
    utils.getByText("偏好与系统配置");
  });
});

describe("P0：直播链路", () => {
beforeEach(async () => {
    liveM3u =
      '#EXTM3U\n#EXTINF:-1 tvg-id="cctv1" group-title="央视",CCTV-1 综合\nhttps://live.example.com/cctv1.m3u8\n#EXTINF:-1 group-title="卫视",湖南卫视\nhttps://live.example.com/hunan.m3u8\n';
    await AsyncStorage.setItem(
      "luna-live-sources",
      JSON.stringify([{ id: "lv1", name: "测试直播", m3u: "https://live.example.com/all.m3u", epg: "", enabled: true }]),
    );
  });

  it("P0-4.1 首页正在直播行渲染解析出的频道", async () => {
    const utils = await renderApp();
    await waitFor(() => utils.getByText("正在直播"), { timeout: 15000 });
    await waitFor(() => utils.getByText("CCTV-1 综合"), { timeout: 15000 });
    utils.getByText("湖南卫视");
  });

  it("P0-4.2 点频道进入直播播放（选集/资源置灰、replace 频道流、记最近）", async () => {
    const utils = await renderApp();
    await waitFor(() => utils.getByText("CCTV-1 综合"), { timeout: 15000 });
    await fireEvent.press(utils.getByLabelText("CCTV-1 综合"));
    await waitFor(() => utils.getByLabelText("暂停"), { timeout: 15000 });
    expect(replacedUris().some((u: string) => u.includes("cctv1.m3u8"))).toBe(true);
    // 五项恒定版式：直播选集/资源在场但 disabled，不可点
    expect(utils.getByLabelText("选集").props.accessibilityState?.disabled).toBe(true);
    expect(utils.getByLabelText("资源").props.accessibilityState?.disabled).toBe(true);
    await waitFor(async () => {
      const recent = JSON.parse((await AsyncStorage.getItem("luna-live-recent")) || "[]");
      expect(recent.some((r: any) => r.name === "CCTV-1 综合")).toBe(true);
    });
  });
});

describe("P0：通知抽屉", () => {
  const seedHistory = (n: number) =>
    AsyncStorage.setItem(
      "luna-watch-history",
      JSON.stringify(
        Array.from({ length: n }, (_, i) => ({
          id: `cms-90${i}`,
          title: `历史剧${i}`,
          poster: "",
          category: "电视剧",
          genre: [],
          progress: 30,
          currentUpdate: "更新至第5集",
          timeLeft: "还剩30分钟",
          watchedAt: Date.now(),
          currentEpisode: 1,
          lastPositionSeconds: 60,
        })),
      ),
    );

  it("P0-5.1 有未看完时铃铛无假红点，打开抽屉列通知", async () => {
    await seedHistory(3);
    const utils = await renderApp();
    await waitFor(() => utils.getByLabelText("提醒"), { timeout: 15000 });
    // 新基线：无真实未读通知不显红点（铃铛只有图标一个子节点），未看完不冒充未读
    expect(utils.getByLabelText("提醒").children.length).toBe(1);
    await fireEvent.press(utils.getByLabelText("提醒"));
    await waitFor(() => utils.getByText("通知"), { timeout: 15000 });
    expect(utils.getAllByText("历史剧2").length).toBeGreaterThan(0);
    expect(utils.getAllByText("更新至第5集").length).toBeGreaterThan(0);
    expect(utils.getAllByText("继续观看").length).toBeGreaterThan(0);
    await fireEvent.press(utils.getAllByLabelText("关闭").at(-1)!);
    await waitFor(() => expect(utils.getByLabelText("提醒").children.length).toBe(1), { timeout: 15000 });
  });

  it("P0-5.2 无未看完时无红点，抽屉显示暂无新通知", async () => {
    const utils = await renderApp();
    await waitFor(() => utils.getByLabelText("提醒"), { timeout: 15000 });
    expect(utils.getByLabelText("提醒").children.length).toBe(1);
    await fireEvent.press(utils.getByLabelText("提醒"));
    await waitFor(() => utils.getByText("暂无新通知"), { timeout: 15000 });
  });
});
