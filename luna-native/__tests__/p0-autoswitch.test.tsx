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
  // B 不用固定延迟：探活 ms 用真实时钟测，固定差距在慢 runner 上可被调度抖动翻转
  // （#18/#22 P0-1.1 失败）。改 deferred 门控：B 的 wd 请求挂起，C 落定后才放行，
  // B 的 ms 必然大于 C，最快源判定与机器速度无关。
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
// B 源门控：每例重置，settleProbes 在 A/C 落定后放行；afterEach 兜底放行防泄漏到下一例
let releaseB: (() => void) | null = null;
let bGate: Promise<void> = Promise.resolve();
const mockFetch = makeFetchMock(async (u) => {
  const host = Object.keys(HOSTS).find((h) => u.includes(h));
  if (u.endsWith(".ts")) return { ok: true, status: 206, json: async () => ({}), text: async () => "" };
  if (u.includes("a.com")) return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
  if (/\.m3u8($|\?)/.test(u) && !u.includes("live.example.com"))
    return { ok: true, status: 200, json: async () => ({}), text: async () => "#EXTM3U\n#EXTINF:10,\nseg.ts\n" };
  if (u.includes("live.example.com"))
    return { ok: true, status: 200, json: async () => ({}), text: async () => liveM3u };
  if (host) {
    const h = HOSTS[host];
    if (u.includes("wd=") && host === "cms-b.example.com") await bGate;
    else if (u.includes("wd=") && h.delay) await new Promise((r) => setTimeout(r, h.delay));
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
afterEach(() => {
  releaseB?.();
  __setBufferSwitchMsForTest(15000);
  jest.restoreAllMocks();
});

const openPlayer = async (utils: any) => {
  await fireEvent.press(utils.getByLabelText("分类"));
  await waitFor(() => utils.getByText("播放测试剧"), { timeout: 8000 });
  await fireEvent.press(utils.getByLabelText("播放测试剧"));
  await waitFor(() => utils.getByText(/播放第1集/), { timeout: 8000 });
  await fireEvent.press(utils.getByText(/播放第1集/));
  await waitFor(() => utils.getByLabelText("暂停"), { timeout: 8000 });
};
const replacedUris = () => mockPlayer.replace.mock.calls.map((c: any[]) => String(c[0]?.uri || ""));

// 等三源探活全部落定再触发报错：自动切 effect 在 probes 每次变化时按「已到达的最快」切，
// 探活未落定时切谁取决于到达顺序竞速。B 源门控挂起，先等 A/C 两行 ms 落定再放行 B，
// B 的 ms 必然大于 C；三行齐后关抽屉并条件等待抽屉消失（sheet 非空时自动切 effect 不抢，
// 关抽屉未落定就 emit 报错会错过切换，#22）。落定后 emit 报错同步切源+Toast。
const settleProbes = async (utils: any) => {
  await fireEvent.press(utils.getByLabelText("资源"));
  await waitFor(() => utils.getByText("资源与测速"), { timeout: 8000 });
  await waitFor(() => expect(utils.getAllByText(/\d+ms/).length).toBe(2), { timeout: 8000 });
  releaseB?.();
  await waitFor(() => expect(utils.getAllByText(/\d+ms/).length).toBe(3), { timeout: 8000 });
  await fireEvent.press(utils.getAllByLabelText("关闭").at(-1)!);
  await waitFor(() => expect(utils.queryByText("资源与测速")).toBeNull(), { timeout: 8000 });
};
// Toast 2.4s 过期：报错 emit 经 act 同步 flush 后立即断言，不用 waitFor 轮询碰运气（规范7.3）
const emitErrorExpectToast = async (utils: any, toast: string) => {
  await emit("statusChange", { status: "error" });
  utils.getByText(toast);
};

describe("P0：播放失败自动切源", () => {
  it("P0-1.1 播放报错后探活选最快其他源自动切并 Toast（C 快于 B，不回切当前 A）", async () => {
    const utils = await renderApp();
    await openPlayer(utils);
    await settleProbes(utils);
    expect(replacedUris().some((u: string) => u.includes("a.com"))).toBe(true);
    await emitErrorExpectToast(utils, "播放失败，已自动切换到源C");
    await waitFor(() => expect(replacedUris().some((u: string) => u.includes("c.com"))).toBe(true), { timeout: 8000 });
    expect(replacedUris().some((u: string) => u.includes("b.com"))).toBe(false);
  }, 20000);

  it("P0-1.2 切过的源不再回切：第二次报错切到剩余源 B", async () => {
    const utils = await renderApp();
    await openPlayer(utils);
    await settleProbes(utils);
    await emitErrorExpectToast(utils, "播放失败，已自动切换到源C");
    await waitFor(() => expect(replacedUris().some((u: string) => u.includes("c.com"))).toBe(true), { timeout: 8000 });
    await emitErrorExpectToast(utils, "播放失败，已自动切换到源B");
    await waitFor(() => expect(replacedUris().some((u: string) => u.includes("b.com"))).toBe(true), { timeout: 8000 });
  }, 20000);

  it("P0-1.3 自动切满 2 次后停在错误层手动处理，不再自动切", async () => {
    const utils = await renderApp();
    await openPlayer(utils);
    await settleProbes(utils);
    await emit("statusChange", { status: "error" });
    await waitFor(() => expect(replacedUris().some((u: string) => u.includes("c.com"))).toBe(true), { timeout: 8000 });
    await emit("statusChange", { status: "error" });
    await waitFor(() => expect(replacedUris().some((u: string) => u.includes("b.com"))).toBe(true), { timeout: 8000 });
    const before = replacedUris().length;
    await emit("statusChange", { status: "error" });
    await waitFor(() => utils.getByText("播放失败"), { timeout: 8000 });
    // 给探活/自动切留足时间，确认没有第三次切换
    await act(async () => { await new Promise((r) => setTimeout(r, 250)); });
    expect(replacedUris().length).toBe(before);
    utils.getByText("重试");
  }, 20000);
});

describe("P0：15 秒缓冲超时切源", () => {
  it("P0-2.1 持续缓冲满 15 秒自动切最快源（14.9 秒不切、15 秒切）", async () => {
    const utils = await renderApp();
    await openPlayer(utils);
    // 缓冲超时回调读 probesRef 快照，探活未落定时 best 为空、永不切源
    await settleProbes(utils);
    // 播放到 42 秒后开始缓冲
    mockPlayer.currentTime = 42;
    await emit("timeUpdate", { currentTime: 42, bufferedPosition: 42 });
    // 注入短缓冲超时（默认 15s 不变）用真实定时器：假定时器与真实探活在 CI 互相冻住
    __setBufferSwitchMsForTest(600);
    await emit("statusChange", { status: "loading" });
    await act(async () => { await new Promise((r) => setTimeout(r, 250)); });
    expect(replacedUris().some((u: string) => u.includes("c.com"))).toBe(false);
    await waitFor(() => utils.getByText("播放失败，已自动切换到源C"), { timeout: 8000 });
    await waitFor(() => expect(replacedUris().some((u: string) => u.includes("c.com"))).toBe(true), { timeout: 8000 });
  }, 20000);

  // 已知真实 bug（2026-12-09 补测发现）：Player 事件订阅 effect 依赖仅 [player]，
  // sourceLoad 闭包捕获的是首次渲染的 resumePosition（0），切源后 resumeOverride
  // 传来的续播位置永不应用。本用例断言正确行为，修复前预期失败。
  it("P0-2.3 缓冲切源后续播位置应用（已知 bug：闭包捕获初始 resumePosition）", async () => {
    const utils = await renderApp();
    await openPlayer(utils);
    await settleProbes(utils);
    mockPlayer.currentTime = 42;
    await emit("timeUpdate", { currentTime: 42, bufferedPosition: 42 });
    __setBufferSwitchMsForTest(300);
    await emit("statusChange", { status: "loading" });
    await waitFor(() => expect(replacedUris().some((u: string) => u.includes("c.com"))).toBe(true), { timeout: 8000 });
    mockPlayer.currentTime = 0;
    await emit("sourceLoad", {});
    await waitFor(() => expect(mockPlayer.currentTime).toBe(42), { timeout: 8000 });
  }, 20000);

  it("P0-2.2 缓冲在 15 秒内恢复则不切源", async () => {
    const utils = await renderApp();
    await openPlayer(utils);
    __setBufferSwitchMsForTest(300);
    await emit("statusChange", { status: "loading" });
    await act(async () => { await new Promise((r) => setTimeout(r, 120)); });
    await emit("statusChange", { status: "readyToPlay" });
    await act(async () => { await new Promise((r) => setTimeout(r, 450)); });
    expect(replacedUris().some((u: string) => u.includes("c.com") || u.includes("b.com"))).toBe(false);
    expect(utils.queryByText(/已自动切换/)).toBeNull();
  });
});

describe("P0：安卓返回键层级顺序", () => {
  it("P0-3.1 抽屉打开时返回键先关抽屉，不关播放器", async () => {
    const utils = await renderApp();
    await openPlayer(utils);
    await fireEvent.press(utils.getByLabelText("资源"));
    await waitFor(() => utils.getByText("资源与测速"), { timeout: 8000 });
    expect(await pressBack()).toBe(true);
    await waitFor(() => expect(utils.queryByText("资源与测速")).toBeNull(), { timeout: 8000 });
    utils.getByLabelText("暂停");
  });

  it("P0-3.2 详情打开时返回键关详情回列表；搜索打开时关搜索", async () => {
    const utils = await renderApp();
    await fireEvent.press(utils.getByLabelText("分类"));
    await waitFor(() => utils.getByText("播放测试剧"), { timeout: 8000 });
    await fireEvent.press(utils.getByLabelText("播放测试剧"));
    await waitFor(() => utils.getByText(/播放第1集/), { timeout: 8000 });
    expect(await pressBack()).toBe(true);
    await waitFor(() => expect(utils.queryByText(/播放第1集/)).toBeNull(), { timeout: 8000 });
    utils.getByText("播放测试剧");
    // 搜索层
    await fireEvent.press(utils.getByLabelText("首页"));
    await fireEvent.press(utils.getByLabelText("搜索"));
    await waitFor(() => utils.getByLabelText("返回"), { timeout: 8000 });
    expect(await pressBack()).toBe(true);
    await waitFor(() => expect(utils.queryByLabelText("返回")).toBeNull(), { timeout: 8000 });
  });

  it("P0-3.3 设置子页返回键回「我的」；首页无层时返回键不消费（交系统）", async () => {
    const utils = await renderApp();
    await waitFor(() => utils.getByLabelText("我的"), { timeout: 8000 });
    expect(await pressBack()).toBe(false);
    await fireEvent.press(utils.getByLabelText("我的"));
    await waitFor(() => utils.getByText("偏好与系统配置"), { timeout: 8000 });
    await fireEvent.press(utils.getByLabelText("网络与代理"));
    await waitFor(() => utils.getByText("保存代理设置"), { timeout: 8000 });
    expect(await pressBack()).toBe(true);
    await waitFor(() => expect(utils.queryByText("保存代理设置")).toBeNull(), { timeout: 8000 });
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
    await waitFor(() => utils.getByText("正在直播"), { timeout: 8000 });
    await waitFor(() => utils.getByText("CCTV-1 综合"), { timeout: 8000 });
    utils.getByText("湖南卫视");
  });

  it("P0-4.2 点频道进入直播播放（隐藏选集、replace 频道流、记最近）", async () => {
    const utils = await renderApp();
    await waitFor(() => utils.getByText("CCTV-1 综合"), { timeout: 8000 });
    await fireEvent.press(utils.getByLabelText("CCTV-1 综合"));
    await waitFor(() => utils.getByLabelText("暂停"), { timeout: 8000 });
    expect(replacedUris().some((u: string) => u.includes("cctv1.m3u8"))).toBe(true);
    expect(utils.queryByLabelText("选集")).toBeNull();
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
    await waitFor(() => utils.getByLabelText("提醒"), { timeout: 8000 });
    // 新基线：无真实未读通知不显红点（铃铛只有图标一个子节点），未看完不冒充未读
    expect(utils.getByLabelText("提醒").children.length).toBe(1);
    await fireEvent.press(utils.getByLabelText("提醒"));
    await waitFor(() => utils.getByText("通知"), { timeout: 8000 });
    expect(utils.getAllByText("历史剧2").length).toBeGreaterThan(0);
    expect(utils.getAllByText("更新至第5集").length).toBeGreaterThan(0);
    expect(utils.getAllByText("继续观看").length).toBeGreaterThan(0);
    await fireEvent.press(utils.getAllByLabelText("关闭").at(-1)!);
    await waitFor(() => expect(utils.getByLabelText("提醒").children.length).toBe(1), { timeout: 8000 });
  });

  it("P0-5.2 无未看完时无红点，抽屉显示暂无新通知", async () => {
    const utils = await renderApp();
    await waitFor(() => utils.getByLabelText("提醒"), { timeout: 8000 });
    expect(utils.getByLabelText("提醒").children.length).toBe(1);
    await fireEvent.press(utils.getByLabelText("提醒"));
    await waitFor(() => utils.getByText("暂无新通知"), { timeout: 8000 });
  });
});
