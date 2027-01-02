// CR-20261225-startup-player-controls QA 修前红用例（只改测试，不改业务代码）。
// 约定接口（Developer 按此实现）：
// 1) app.json plugins 含 expo-splash-screen，splash 背景 #0B0F2A、图为现有
//    图标资产；package.json dependencies 含 expo-splash-screen。
// 2) JS 品牌门 testID="boot-brand-gate"（含 Luna TV 字标）：存储水合未完成
//    时可见且假空态（暂无首页内容）不出现；水合后有源进首页、真空源显真
//    空态；水合挂起超 3 秒兜底放行品牌门且仍不显假空态。
// 3) data.fetchSourceLatest(sources, adultFilter, hideAdultSource, opts?)
//    opts={targetCount=12, topUpDeadlineMs, onProvisional}：首个非空但
//    <targetCount 的结果先经 onProvisional(resultLike{items,source,...})
//    暂定回调、继续等补齐；任一源 >=targetCount 立即终局胜出；到
//    topUpDeadlineMs 仍全 <targetCount 则取条数最多者终局；全失败行为不变
//    （items=[]/source=null/failures 齐全、不发暂定回调）。
// 4) Player 中心三钮 accessibilityLabel="后退10秒"/播放态"暂停"（暂停态
//    "播放")/"前进10秒"，与控制层同显同隐（底栏播放钮保留，故播放态
//    "暂停" 应有 2 个）；中心钮点击真 seek/toggle；进度条触摸高 >=36 且
//    拖动 seek；duration 未知(=0) 时双击/中心+10 不把 currentTime 钳到 0；
//    锁屏/失败态中心钮不出现；手势/控件操作写诊断日志（logFeedback，
//    经 getFeedbackLogs 可读，文案含播放器+手势/控件/中心/seek 语义）。
// 5) Lu 补充：播放界面全部控件逐个覆盖。已有覆盖引用见文件末清单注释，
//    本文件只补缺口（音量静音/画中画点击/字幕开关/上下集生效/返回生效/
//    简介展开/选集正倒序/长按 2 倍速/进度拖动），不重复堆已有用例。
// 6) 审查整改（Medium3+Low2，文件末第 6 节）：M1 暂定补齐终局不得丢
//    延迟 ac=list 的 classes，满 12 终局须 abort 在途 ac=list；M2 终局
//    条数少于缓存时屏幕不缩水、缓存不降级覆盖；M3 水合挂起 3 秒兜底
//    后追剧页不显假空态（还没有追剧/No watchlist yet）；L2 直播态与进
//    度条同口径隐藏中心 ±10，中心暂停保留。
// 7) 复审残留（Medium1+Low1，文件末第 6 节尾部）：M2 换池（停用源/
//    成人过滤切换改变 poolKey）后新池暂定 3 条须替换旧池 12 条显示，
//    新池终局全失败须显失败态、不串旧池内容、不标 ok；M1 Low 等长
//    后到源带 classes 时终局取带表者（classes 非空），满 12 终局
//    videolist 自带 class 不因 abort 在途 ac=list 而丢失。
// 8) 终审残留（文件末第 7 节）：M1 成人过滤开启换池 interim（新池未
//    暂定/未终局）旧池成人内容不得留在首页；M2 磁盘缓存 12 条读迟到、
//    终局 5 条先到时落盘缓存不降级 <12、屏幕不缩水；M3 水合挂起兜底
//    后视频源管理子页不显假空态；L1 buffering 时中心三钮隐藏（不与
//    缓冲提示同屏，底栏暂停保留）。
// 9) 复审残留（Medium1+Low1，文件末第 8 节）：M3 动作——水合挂起
//    兜底期（ready=false）视频源页「添加视频源/导入」按钮禁用
//    （disabled/accessibilityState.disabled=true，二选一取禁用断言，
//    防兜底期添加/导入在水合完成时被存量覆盖丢失），播放设置开关
//    （自动连播下一集）同理禁用；L1 首帧前——进播放器未 emit
//    loading、hasFrame=false 时缓冲提示在场且中心三钮隐藏（不同时
//    存在，底栏暂停保留），readyToPlay 首帧后中心三钮恢复。
// 10) 第四轮整改后适配（QA 只改测试）：首帧前中心钮隐藏使 openPlayer
//    等中心暂停超时——openPlayer/L2 直播进播放器后先 emit
//    readyToPlay（首帧后）再断言中心钮，终审L1 缓冲前断言即首帧后
//    断言；断言不降（仍须中心+底栏两颗暂停）。
// 11) 终审残留 M1/L1（文件末第 9 节）：M 兜底期（ready=false）搜索
//    提交不覆盖存量历史（recordSearch 早退或输入禁用，二选一均可，
//    只断言存量词仍在落盘中）；通知抽屉开/关不清空存量已读
//    （luna-notice-read 存量 id 仍在）；L 切集后/切源后首帧前中心
//    三钮隐藏（切集/切源复位 hasFrame，缓冲提示在场、底栏保留，
//    首帧后恢复）。
// 12) 终审残留 hasFrame 同根 3 条（文件末第 10 节）：切集后只 emit
//    playingChange(true)（不 emit readyToPlay）转圈须停、中心钮须现
//    （playingChange 是首帧判据，须同步置 hasFrame）；切集后只 emit
//    sourceLoad 中心钮不得提前、转圈不得停（sourceLoad 不算首帧，
//    不得置 hasFrame）；开播 6 秒内切集，旧 6 秒停转圈定时器不得
//    误触发新集 hasFrame（绑 attempt/切集清理或重计均可，只断言
//    旧截止点之后、新集自身 6 秒之前仍首帧前态）。
// 13) 2026-12-26 删底栏暂停批适配（QA 只改测试）：上文「暂停 2 个/
//    中心三钮缓冲期隐藏/底栏保留」口径已被新口径取代——全屏暂停/
//    播放标签恰 1 个（中心唯一）、缓冲/首帧前 ±10 隐藏但中心主钮
//    保留可点、底栏无暂停；本文件断言已按新口径改，细则与新增
//    覆盖见 delete-bottom-pause-20261226.test.tsx。
import { act, fireEvent, render, waitFor, within } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { StyleSheet } from "react-native";
import App from "../App";
import { fetchSourceLatest, setProxyBases } from "../src/data";
import { PlayerPage } from "../src/Player";
import { tr, trf } from "../src/i18n";
import { clearFeedbackLogs, getFeedbackLogs, setFeedbackEnabled } from "../src/feedbackLog";
import { installFetch, jsonRes, makeFetchMock, playableStreamRes, textRes } from "./mock-fetch";

declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const WAIT = { timeout: 10000 };
// 新口径：player-buffering pill/可见缓冲文字已删，转圈=中心外圈 ActivityIndicator
const spinners = (utils: any) => {
  const out: any[] = [];
  const walk = (n: any) => { if (!n || typeof n !== "object") return; out.push(n); (n.children || []).forEach(walk); };
  walk(utils.root);
  return out.filter((n) => (typeof n.type === "string" ? n.type : n.type?.name) === "ActivityIndicator");
};

// ---- expo-video mock（同 player.test.tsx，画中画改为支持以测点击生效）----
const mockListeners: Record<string, Array<(p: any) => void>> = {};
const mockStartPip = jest.fn();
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
        startPictureInPicture: mockStartPip,
        stopPictureInPicture: jest.fn(),
      }));
      return <View {...props} />;
    }),
    isPictureInPictureSupported: () => true,
  };
});

// ---- CMS mock：3 集剧 + 长简介（简介展开用例）----
const eps3 = [1, 2, 3].map((n) => `第${n}集$https://a.com/${n}.m3u8`).join("#");
const longDesc = "简介内容".repeat(30); // 120 字 > 80 截断线
const detail = {
  vod_id: 601,
  vod_name: "播放测试剧",
  vod_pic: "",
  type_name: "电视剧",
  vod_year: 2024,
  vod_actor: "张三",
  vod_content: longDesc,
  vod_play_url: eps3,
};
const appFetch = makeFetchMock(async (u) => {
  if (u.includes("ac=videolist") && u.includes("ids=601")) {
    return jsonRes({ list: [detail] });
  }
  if (u.includes("ac=list") || u.includes("ac=videolist")) {
    return jsonRes({
      list: [{ vod_id: 601, vod_name: "播放测试剧", vod_pic: "", type_name: "电视剧", vod_year: 2024, vod_hits: 10, vod_play_url: eps3 }],
      class: [{ type_id: 2, type_name: "电视剧" }],
      pagecount: 1,
    });
  }
  if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
  // CR-20261231 验可播：a.com 清单+非空分片可达才开播（旧 mock 流 404 判 unplayable 永不进播放器）
  const stream = playableStreamRes(u);
  if (stream) return stream;
  return jsonRes({}, 404);
});

const origGetItem = AsyncStorage.getItem.bind(AsyncStorage);
beforeEach(async () => {
  (AsyncStorage as any).getItem = origGetItem;
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  installFetch(appFetch);
  setProxyBases("", "");
  mockPlayer.currentTime = 0;
  mockPlayer.duration = 100;
  mockPlayer.volume = 1;
  mockPlayer.muted = false;
  mockPlayer.playbackRate = 1;
  mockPlayer.play.mockClear();
  mockPlayer.pause.mockClear();
  mockPlayer.replace.mockClear();
  mockStartPip.mockClear();
  Object.keys(mockListeners).forEach((k) => delete mockListeners[k]);
  setFeedbackEnabled(true);
  await clearFeedbackLogs();
});
afterEach(() => {
  (AsyncStorage as any).getItem = origGetItem;
  jest.useRealTimers();
});

const seedSource = async () => {
  await AsyncStorage.setItem(
    "luna-video-sources",
    JSON.stringify([{ id: "s1", name: "测试源", api: "https://cms.example.com/api", enabled: true, isDefault: true }]),
  );
};
const openPlayer = async (utils: any) => {
  await waitFor(() => utils.getByText("播放测试剧"), WAIT);
  await fireEvent.press(utils.getByLabelText("分类"));
  await waitFor(() => utils.getByText("播放测试剧"), WAIT);
  await fireEvent.press(utils.getByLabelText("播放测试剧"));
  await waitFor(() => utils.getByText(/播放第1集/), WAIT);
  await fireEvent.press(utils.getByText(/播放第1集/));
  // 删底栏暂停后全屏只剩中心一颗暂停；首帧前 ±10 隐藏、中心主钮
  // 保留。先等播放器挂载（底栏在场=事件监听已注册），emit
  // readyToPlay 过首帧后再等 ±10 出现（中心三钮齐全才算进播放器）
  await waitFor(() => utils.getByTestId("player-bottom-bar"), WAIT);
  await emit("statusChange", { status: "readyToPlay" });
  await waitFor(() => utils.getByLabelText("前进10秒"), WAIT);
};
// 手势层 = 带 onResponderGrant 且无 accessibilityLabel 的 View（同 p1-interaction）
const gestureZone = (utils: any) => {
  const hits: any[] = [];
  const walk = (n: any) => {
    if (!n || typeof n !== "object") return;
    if (n.props?.onResponderGrant && n.props?.onResponderMove && !n.props?.accessibilityLabel) hits.push(n);
    (n.children || []).forEach(walk);
  };
  walk(utils.container);
  return hits[0];
};
const touch = async (zone: any, type: string, x: number, y: number) => {
  const ts = Date.now();
  await fireEvent(zone, type, {
    // H1 后进度 track 为 Pressable，Pressability 会调 event.persist()；手势区多此字段无害
    persist: () => {},
    nativeEvent: {
      locationX: x,
      locationY: y,
      pageX: x,
      pageY: y,
      timestamp: ts,
      touches: [{ identifier: 0, locationX: x, locationY: y, pageX: x, pageY: y }],
      changedTouches: [{ identifier: 0, locationX: x, locationY: y, pageX: x, pageY: y }],
    },
    touchHistory: {
      touchBank: [
        {
          touchActive: type !== "responderRelease",
          startPageX: x,
          startPageY: y,
          currentPageX: x,
          currentPageY: y,
          startTimeStamp: ts,
          currentTimeStamp: ts,
        },
      ],
      numberActiveTouches: type === "responderRelease" ? 0 : 1,
      indexOfSingleActiveTouch: 0,
      mostRecentTimeStamp: ts,
    },
  });
};
const tap = async (zone: any, x: number, y = 200) => {
  await touch(zone, "responderGrant", x, y);
  await touch(zone, "responderRelease", x, y);
};

// ================= 1) splash 静态守卫 =================
describe("splash 配置（静态守卫）", () => {
  const root = path.join(__dirname, "..");
  const appJson = JSON.parse(fs.readFileSync(path.join(root, "app.json"), "utf8"));
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const expo = appJson.expo || {};
  const plugins: any[] = Array.isArray(expo.plugins) ? expo.plugins : [];
  const splashPlugin = plugins.find((p) => p === "expo-splash-screen" || (Array.isArray(p) && p[0] === "expo-splash-screen"));
  const pluginOpts = Array.isArray(splashPlugin) ? splashPlugin[1] || {} : {};
  const splashCfg = { ...(expo.splash || {}), ...pluginOpts };

  it("app.json plugins 含 expo-splash-screen 且 package 含该依赖", () => {
    expect(splashPlugin).toBeTruthy();
    expect(pkg.dependencies?.["expo-splash-screen"]).toBeTruthy();
  });

  it("splash 背景 #0B0F2A 且图为现有图标资产（文件存在）", () => {
    expect(String(splashCfg.backgroundColor || "").toUpperCase()).toBe("#0B0F2A");
    const img = splashCfg.image || splashCfg.icon;
    expect(["./assets/luna-app-icon.png", "./assets/adaptive-foreground.png"]).toContain(img);
    expect(fs.existsSync(path.join(root, img))).toBe(true);
  });
});

// ================= 2) 品牌门 / 水合门控 =================
describe("品牌启动门（水合门控）", () => {
  it("存储挂起时品牌门可见（含 Luna TV）、假空态不出现；放行水合后有源进首页", async () => {
    await seedSource();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    (AsyncStorage as any).getItem = (key: string) => gate.then(() => origGetItem(key));
    const utils = await render(<App />);
    const brandGate = utils.getByTestId("boot-brand-gate", { includeHiddenElements: true });
    expect(within(brandGate).queryByText(/Luna/, { includeHiddenElements: true })).toBeTruthy();
    expect(utils.queryByText("暂无首页内容")).toBeNull();
    expect(utils.queryByText("去配置视频源")).toBeNull();
    release();
    await waitFor(() => utils.getByText("最新上映"), WAIT);
    await waitFor(() => utils.getByText("播放测试剧"), WAIT);
    expect(utils.queryByTestId("boot-brand-gate", { includeHiddenElements: true })).toBeNull();
    expect(utils.queryByText("暂无首页内容")).toBeNull();
  });

  it("真空源水合后真空态出现（品牌门退场）", async () => {
    const utils = await render(<App />);
    await waitFor(() => utils.getByText("暂无首页内容"), WAIT);
    utils.getByText("去配置视频源");
    expect(utils.queryByTestId("boot-brand-gate", { includeHiddenElements: true })).toBeNull();
  });

  it("水合挂起超 3 秒兜底放行品牌门，且不显假空态", async () => {
    await seedSource();
    (AsyncStorage as any).getItem = () => new Promise(() => {}); // 永挂起
    const utils = await render(<App />);
    utils.getByTestId("boot-brand-gate", { includeHiddenElements: true });
    expect(utils.queryByText("暂无首页内容")).toBeNull();
    await waitFor(() => expect(utils.queryByTestId("boot-brand-gate", { includeHiddenElements: true })).toBeNull(), { timeout: 6000, interval: 100 });
    expect(utils.queryByText("暂无首页内容")).toBeNull();
    expect(utils.queryByText("去配置视频源")).toBeNull();
  }, 15000);
});

// ================= 3) fetchSourceLatest 暂定补齐 =================
describe("fetchSourceLatest 暂定上屏+后台补齐（opts）", () => {
  const src = (id: string, extra: any = {}) => ({
    id, name: `源${id}`, api: `https://${id}.example.com/api`, enabled: true, ...extra,
  });
  const vods = (prefix: string, n: number) =>
    Array.from({ length: n }, (_, i) => ({
      vod_id: i + 1, vod_name: `${prefix}${i + 1}`, vod_pic: "", vod_play_url: "第1集$https://a.com/1.m3u8",
    }));
  const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const itemsOf = (arg: any) => (Array.isArray(arg) ? arg : arg?.items);

  it("快源 3 条先暂定回调（终局未落定），慢源 12 条终局胜出", async () => {
    installFetch(makeFetchMock(async (u) => {
      if (u.includes("slow.example.com")) { await delay(600); return jsonRes({ list: vods("慢片", 12), class: [] }); }
      return jsonRes({ list: vods("快片", 3), class: [] });
    }));
    const provisional: any[] = [];
    let settled = false;
    let settledAtProvisional: boolean | null = null;
    const p = (fetchSourceLatest as any)(
      [src("fast", { isDefault: true }), src("slow")], true, false,
      {
        targetCount: 12,
        topUpDeadlineMs: 5000,
        onProvisional: (r: any) => { provisional.push(r); settledAtProvisional = settled; },
      },
    ).then((r: any) => { settled = true; return r; });
    await waitFor(() => expect(provisional.length).toBeGreaterThan(0), { timeout: 3000 });
    expect(itemsOf(provisional[0])).toHaveLength(3);
    expect(settledAtProvisional).toBe(false); // 暂定回调时终局尚未落定
    const r: any = await p;
    expect(r.items).toHaveLength(12);
    expect(r.source?.id).toBe("slow");
    expect(r.items[0].title).toBe("慢片1");
  });

  it("快源满 12 条立即终局胜出，不等慢源", async () => {
    let releaseSlow!: () => void;
    const slowGate = new Promise<void>((res) => { releaseSlow = res; });
    installFetch(makeFetchMock(async (u) => {
      if (u.includes("slow.example.com")) { await slowGate; return jsonRes({ list: vods("慢片", 12), class: [] }); }
      return jsonRes({ list: vods("快片", 12), class: [] });
    }));
    let settled: any = null;
    const p = (fetchSourceLatest as any)(
      [src("fast", { isDefault: true }), src("slow")], true, false,
      { targetCount: 12, topUpDeadlineMs: 5000, onProvisional: () => {} },
    ).then((r: any) => { settled = r; return r; });
    try {
      await waitFor(() => expect(settled).toBeTruthy(), { timeout: 3000 });
      expect(settled.source?.id).toBe("fast"); // 慢源仍被门控未返回即已终局
      expect(settled.items).toHaveLength(12);
    } finally {
      releaseSlow();
      await p;
    }
  });

  it("全源 <12：截止时取条数最多者终局，不等更慢源", async () => {
    installFetch(makeFetchMock(async (u) => {
      if (u.includes("mid.example.com")) { await delay(350); return jsonRes({ list: vods("中片", 5), class: [] }); }
      if (u.includes("slow.example.com")) { await delay(1800); return jsonRes({ list: vods("慢片", 12), class: [] }); }
      return jsonRes({ list: vods("快片", 3), class: [] });
    }));
    const provisional: any[] = [];
    const t0 = Date.now();
    const r: any = await (fetchSourceLatest as any)(
      [src("fast", { isDefault: true }), src("mid"), src("slow")], true, false,
      { targetCount: 12, topUpDeadlineMs: 900, onProvisional: (x: any) => provisional.push(x) },
    );
    expect(provisional.length).toBeGreaterThan(0);
    expect(itemsOf(provisional[0])).toHaveLength(3);
    expect(r.source?.id).toBe("mid");
    expect(r.items).toHaveLength(5);
    expect(Date.now() - t0).toBeLessThan(1700); // 截止落定，不等 1800ms 慢源
  });

  it("全失败行为不变：items 空/source null/failures 齐全/无暂定回调", async () => {
    installFetch(makeFetchMock(async (u) => {
      if (u.includes("fast.example.com")) return jsonRes({}, 500);
      if (u.includes("mid.example.com")) return jsonRes({ list: [], class: [] });
      throw new Error("network down");
    }));
    const provisional: any[] = [];
    const r: any = await (fetchSourceLatest as any)(
      [src("fast", { isDefault: true }), src("mid"), src("slow")], true, false,
      { targetCount: 12, topUpDeadlineMs: 900, onProvisional: (x: any) => provisional.push(x) },
    );
    expect(r.items).toEqual([]);
    expect(r.source).toBeNull();
    expect(r.failures.map((x: any) => x.id)).toEqual(["fast", "mid", "slow"]);
    expect(provisional).toEqual([]);
  });
});

// ================= 4) Player 中心三钮 / 手势 / 进度 =================
describe("播放器中心三钮与手势（新增）", () => {
  beforeEach(seedSource);

  it("控制层可见时中心三钮在场；单击同隐、再单击同显", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    utils.getByLabelText("后退10秒");
    utils.getByLabelText("前进10秒");
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1); // 只剩中心一颗（底栏已删）
    const zone = gestureZone(utils);
    await tap(zone, 280);
    await waitFor(() => expect(utils.queryByLabelText("前进10秒")).toBeNull(), { timeout: 3000 });
    expect(utils.queryByLabelText("后退10秒")).toBeNull();
    expect(utils.queryByTestId("player-bottom-bar")).toBeNull();
    await tap(gestureZone(utils), 280);
    await waitFor(() => utils.getByLabelText("前进10秒"), { timeout: 3000 });
    utils.getByLabelText("后退10秒");
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
    expect(within(utils.getByTestId("player-bottom-bar")).queryByLabelText("暂停")).toBeNull();
  });

  it("中心钮点击生效：前进/后退 seek ±10，中心暂停/播放 toggle", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    mockPlayer.currentTime = 50;
    await fireEvent.press(utils.getByLabelText("前进10秒"));
    await waitFor(() => expect(mockPlayer.currentTime).toBe(60));
    await fireEvent.press(utils.getByLabelText("后退10秒"));
    await waitFor(() => expect(mockPlayer.currentTime).toBe(50));
    const pauseBtns = utils.getAllByLabelText("暂停");
    expect(pauseBtns).toHaveLength(1); // 中心唯一，底栏无暂停
    await fireEvent.press(pauseBtns[0]);
    await waitFor(() => expect(mockPlayer.pause).toHaveBeenCalled());
    const playBtns = utils.getAllByLabelText("播放");
    expect(playBtns).toHaveLength(1); // 中心钮 label 随状态，全屏唯一
    await fireEvent.press(playBtns[0]);
    await waitFor(() => expect(mockPlayer.play).toHaveBeenCalled());
    await waitFor(() => expect(utils.getAllByLabelText("暂停")).toHaveLength(1));
  });

  it("进度条抓取高=20（A1 瘦身登记退步），拖动 seek 到目标位置", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    const track = utils.getByLabelText("播放进度");
    const flat: any = StyleSheet.flatten(track.props.style) || {};
    await fireEvent(track, "layout", { nativeEvent: { layout: { width: 200, height: flat.height || 36, x: 0, y: 0 } } });
    await touch(track, "responderGrant", 100, 10);
    await touch(track, "responderMove", 150, 10);
    await touch(track, "responderRelease", 150, 10);
    await waitFor(() => expect(mockPlayer.currentTime).toBe(75)); // 150/200 * 100s
    expect(flat.height).toBe(20); // A1 progressH=20（旧36，Lu 选 A 登记退步）
  });

  it("duration=0 时双击快进与中心+10 不把 currentTime 钳到 0", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    mockPlayer.duration = 0;
    mockPlayer.currentTime = 50;
    const zone = gestureZone(utils);
    await tap(zone, 280);
    await tap(zone, 280);
    await waitFor(() => expect(mockPlayer.currentTime).toBeGreaterThanOrEqual(50));
    expect(mockPlayer.currentTime).not.toBe(0);
    mockPlayer.currentTime = 50;
    await fireEvent.press(utils.getByLabelText("前进10秒"));
    await waitFor(() => expect(mockPlayer.currentTime).toBeGreaterThanOrEqual(50));
    expect(mockPlayer.currentTime).not.toBe(0);
  });

  it("锁屏时中心钮不出现；双击解锁后恢复", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    utils.getByLabelText("前进10秒"); // 锁前中心钮在场
    await fireEvent.press(utils.getByLabelText("更多"));
    await waitFor(() => utils.getByLabelText("锁定"), WAIT);
    await fireEvent.press(utils.getByLabelText("锁定"));
    await waitFor(() => expect(utils.queryByLabelText("前进10秒")).toBeNull());
    expect(utils.queryByLabelText("后退10秒")).toBeNull();
    expect(utils.queryByTestId("player-bottom-bar")).toBeNull();
    const zone = gestureZone(utils);
    await tap(zone, 280);
    await tap(zone, 280);
    await waitFor(() => utils.getByLabelText("前进10秒"), { timeout: 3000 });
  });

  it("失败态中心钮不出现（只留失败页重试/返回）", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    utils.getByLabelText("前进10秒");
    await emit("statusChange", { status: "error" });
    await waitFor(() => utils.getByText("播放失败"), WAIT);
    expect(utils.queryByLabelText("前进10秒")).toBeNull();
    expect(utils.queryByLabelText("后退10秒")).toBeNull();
    expect(utils.getAllByLabelText("重试")).toHaveLength(1);
  });

  it("手势/控件操作写诊断日志（单击显隐 + 中心快进）", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    await clearFeedbackLogs();
    await tap(gestureZone(utils), 280);
    await waitFor(() => expect(utils.queryByTestId("player-bottom-bar")).toBeNull(), { timeout: 3000 });
    await tap(gestureZone(utils), 280);
    await waitFor(() => utils.getByTestId("player-bottom-bar"), { timeout: 3000 });
    const gestureLogs = getFeedbackLogs().map((e) => e.message);
    expect(gestureLogs.some((m) => /播放器/.test(m) && /(手势|单击|控件|显隐|控制层)/.test(m))).toBe(true);
    await fireEvent.press(utils.getByLabelText("前进10秒"));
    const logs = getFeedbackLogs().map((e) => e.message);
    expect(logs.some((m) => /播放器/.test(m) && /(中心|快进|前进|seek)/i.test(m))).toBe(true);
  });
});

// ================= 5) 全部控件缺口补齐（已有覆盖见末尾清单）=================
describe("播放器控件缺口补齐（点击+生效）", () => {
  beforeEach(seedSource);

  it("无音量假控件、更多抽屉画中画触发 PiP、选集格切集、返回关播放器", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    // 第二批删音量/上下集假控件：音量走手势，PiP 进更多抽屉，切集走选集格
    expect(utils.queryByLabelText("音量")).toBeNull();
    expect(utils.queryByLabelText("上一集")).toBeNull();
    expect(utils.queryByLabelText("下一集")).toBeNull();
    await fireEvent.press(utils.getByLabelText("更多"));
    await waitFor(() => utils.getByLabelText("画中画"), WAIT);
    await fireEvent.press(utils.getByLabelText("画中画"));
    await waitFor(() => expect(mockStartPip).toHaveBeenCalled());
    await fireEvent.press(utils.getByLabelText("第2集"));
    await waitFor(() => utils.getByText(/第2集/), WAIT);
    await fireEvent.press(utils.getByLabelText("第1集"));
    await waitFor(() => utils.getByText(/播放测试剧.*第1集|第1集/), WAIT);
    const backs = utils.getAllByLabelText("返回");
    await fireEvent.press(backs[backs.length - 1]);
    await waitFor(() => expect(utils.queryAllByLabelText("暂停")).toHaveLength(0), WAIT);
  });

  it("字幕抽屉关闭/开启字幕生效（选中态切换，Player 内状态不落盘为现状）", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    const selected = (label: string) => {
      const flat: any = StyleSheet.flatten(utils.getByLabelText(label).props.style) || {};
      return flat.borderWidth === 1; // sheetOptionOn 选中描边
    };
    await fireEvent.press(utils.getByLabelText("字幕"));
    await waitFor(() => utils.getByLabelText("关闭字幕"), WAIT);
    expect(selected("开启字幕")).toBe(true);
    await fireEvent.press(utils.getByLabelText("关闭字幕"));
    await fireEvent.press(utils.getByLabelText("字幕"));
    await waitFor(() => utils.getByLabelText("开启字幕"), WAIT);
    expect(selected("关闭字幕")).toBe(true);
    expect(selected("开启字幕")).toBe(false);
    await fireEvent.press(utils.getByLabelText("开启字幕"));
    await fireEvent.press(utils.getByLabelText("字幕"));
    await waitFor(() => utils.getByLabelText("关闭字幕"), WAIT);
    expect(selected("开启字幕")).toBe(true);
  });

  it("下方区：简介展开/收起、选集正倒序切换", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    const below = within(utils.getByTestId("player-below-scroll"));
    await fireEvent.press(below.getByText("展开"));
    await waitFor(() => below.getByText("收起"), WAIT);
    below.getByText(longDesc);
    await fireEvent.press(below.getByText("收起"));
    await waitFor(() => below.getByText("展开"), WAIT);
    const epLabels = () =>
      below.getAllByLabelText(/第\d集/).map((n: any) => n.props.accessibilityLabel);
    expect(epLabels().slice(0, 3)).toEqual(["第1集", "第2集", "第3集"]);
    await fireEvent.press(below.getByLabelText("倒序"));
    await waitFor(() => expect(epLabels().slice(0, 3)).toEqual(["第3集", "第2集", "第1集"]), WAIT);
    await fireEvent.press(below.getByLabelText("正序"));
    await waitFor(() => expect(epLabels().slice(0, 3)).toEqual(["第1集", "第2集", "第3集"]), WAIT);
  });

  it("长按 2 倍速、松手恢复原速", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    const zone = gestureZone(utils);
    await touch(zone, "responderGrant", 200, 200);
    await waitFor(() => expect(mockPlayer.playbackRate).toBe(2), { timeout: 3000 });
    await touch(zone, "responderRelease", 200, 200);
    await waitFor(() => expect(mockPlayer.playbackRate).toBe(1), { timeout: 3000 });
  });
});

// ================= 6) 审查整改红用例（M1/M2/M3/L2）=================
describe("审查整改 M1/M2/M3/L2（修前红）", () => {
  const src = (id: string, extra: any = {}) => ({
    id, name: `源${id}`, api: `https://${id}.example.com/api`, enabled: true, ...extra,
  });
  const vods = (prefix: string, n: number) =>
    Array.from({ length: n }, (_, i) => ({
      vod_id: i + 1, vod_name: `${prefix}${i + 1}`, vod_pic: "", vod_play_url: "第1集$https://a.com/1.m3u8",
    }));
  const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const classes = [
    { type_id: 2, type_name: "电视剧" },
    { type_id: 6, type_name: "动作片" },
  ];

  it("M1 videolist 先回 3 条暂定、ac=list 延迟带 classes：终局 classes 非空不丢失", async () => {
    installFetch(makeFetchMock(async (u) => {
      if (u.includes("ac=videolist")) return jsonRes({ list: vods("片", 3), class: [] });
      if (u.includes("ac=list")) {
        await delay(500);
        return jsonRes({ list: vods("片", 3), class: classes, pagecount: 1 });
      }
      return jsonRes({}, 404);
    }));
    const provisional: any[] = [];
    const r: any = await (fetchSourceLatest as any)(
      [src("fast", { isDefault: true })], true, false,
      { targetCount: 12, topUpDeadlineMs: 4000, onProvisional: (x: any) => provisional.push(x) },
    );
    expect(provisional.length).toBeGreaterThan(0);
    expect((provisional[0]?.items || provisional[0])).toHaveLength(3);
    expect(r.items).toHaveLength(3);
    expect(r.source?.id).toBe("fast");
    // 终局分类表不得因 videolist 先回而丢失延迟 ac=list 的 classes
    expect(Array.isArray(r.classes)).toBe(true);
    expect(r.classes.length).toBeGreaterThan(0);
    expect(r.classes.map((c: any) => String(c.type_name))).toEqual(
      expect.arrayContaining(["电视剧", "动作片"]),
    );
  }, 15000);

  it("M1 满 12 条终局后在途 ac=list 被 abort（signal 断言）", async () => {
    let releaseList!: () => void;
    const listGate = new Promise<void>((res) => { releaseList = res; });
    const signals: Record<string, any> = {};
    const fetchMock = jest.fn(async (url: string, init?: any) => {
      const u = String(url);
      if (u.includes("ac=videolist")) {
        signals.videolist = init?.signal;
        return jsonRes({ list: vods("满片", 12), class: [] });
      }
      if (u.includes("ac=list")) {
        signals.list = init?.signal;
        await listGate; // 在途挂起，终局后应被 abort 而非等它回来
        return jsonRes({ list: vods("满片", 12), class: classes, pagecount: 1 });
      }
      return jsonRes({}, 404);
    });
    installFetch(fetchMock as any);
    let settled: any = null;
    const p = (fetchSourceLatest as any)(
      [src("fast", { isDefault: true })], true, false,
      { targetCount: 12, topUpDeadlineMs: 4000, onProvisional: () => {} },
    ).then((r: any) => { settled = r; return r; });
    try {
      // 满 12 立即终局，不等在途 ac=list
      await waitFor(() => expect(settled).toBeTruthy(), { timeout: 3000 });
      expect(settled.items).toHaveLength(12);
      expect(signals.list).toBeTruthy();
      await delay(50);
      expect(signals.list.aborted).toBe(true);
    } finally {
      releaseList();
      await p.catch(() => {});
    }
  });

  it("M2 终局 5 条少于缓存 12 条：屏幕不缩水、缓存不降级覆盖", async () => {
    await seedSource();
    const cacheItems = Array.from({ length: 12 }, (_, i) => ({
      id: `cache-${i + 1}`,
      title: `缓存片${i + 1}`,
      poster: "",
      category: "电视剧",
      rating: "",
      year: "2024",
      episodes: 1,
      currentEpisode: 1,
      videoUrl: "",
      cmsSourceApi: "https://cms.example.com/api",
      cmsSourceName: "测试源",
    }));
    // poolKey 为现行格式：启用源 id|api 排序拼接 + adultFilter/hideAdultSource
    await AsyncStorage.setItem(
      "luna-latest-cache",
      JSON.stringify({
        items: cacheItems,
        savedAt: Date.now(),
        poolKey: "s1|https://cms.example.com/api|true|false",
      }),
    );
    let releaseFresh!: () => void;
    const freshGate = new Promise<void>((res) => { releaseFresh = res; });
    installFetch(makeFetchMock(async (u) => {
      if (u.includes("ac=videolist")) {
        await freshGate; // 先让缓存 12 条上屏，再放终局 5 条
        return jsonRes({ list: vods("新片", 5), class: classes, pagecount: 1 });
      }
      if (u.includes("ac=list")) return jsonRes({ list: [], class: classes, pagecount: 1 });
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      return jsonRes({}, 404);
    }));
    const utils = await render(<App />);
    await waitFor(() => utils.getByText("缓存片12"), WAIT);
    releaseFresh();
    // 终局落定信号：诊断日志记 5 条加载完成（与屏幕/缓存断言解耦）
    await waitFor(
      () => expect(getFeedbackLogs().map((e) => e.message).some((m) => /最新上映 加载完成成功: 5条/.test(m))).toBe(true),
      WAIT,
    );
    await act(async () => { await delay(300); }); // 等可能的缓存回写落盘
    // 屏幕不缩水：缓存第 9~12 条仍在（终局 5 条不得把 12 条顶掉）
    for (const n of [9, 10, 11, 12]) {
      expect(utils.queryAllByText(`缓存片${n}`).length).toBeGreaterThan(0);
    }
    // 缓存不降级覆盖：仍保留 12 条量级且含缓存片12
    const stored = JSON.parse((await AsyncStorage.getItem("luna-latest-cache")) || "{}");
    expect(Array.isArray(stored.items)).toBe(true);
    expect(stored.items.length).toBeGreaterThanOrEqual(12);
    expect(stored.items.map((i: any) => i.title)).toContain("缓存片12");
  }, 20000);

  it("M3 水合挂起落partial：追剧页可达、不显假空态、失败行可重试", async () => {
    await seedSource();
    (AsyncStorage as any).getItem = () => new Promise(() => {}); // 永挂起
    const utils = await render(<App />);
    utils.getByTestId("boot-brand-gate", { includeHiddenElements: true });
    await waitFor(() => expect(utils.queryByTestId("boot-brand-gate", { includeHiddenElements: true })).toBeNull(), { timeout: 6000, interval: 100 });
    await fireEvent.press(utils.getByTestId("bottom-tab-watchlist"));
    await act(async () => { await delay(300); });
    // 新口径：partial 期页面可达（不再整层只读壳拦截导航），
    // 清单未知只靠不下空结论+写操作守卫兜底
    expect(utils.getByTestId("bottom-tab-watchlist").props.accessibilityState?.selected).toBe(true);
    expect(utils.getByTestId("bottom-tab-home").props.accessibilityState?.selected).toBe(false);
    expect(utils.getAllByText(/加载失败，点击重试|Failed to load/).length).toBeGreaterThanOrEqual(1); // partial 多域 FailureRow 可并存
    // 追剧清单未知，不得下「还没有追剧」结论
    expect(utils.queryByText("还没有追剧")).toBeNull();
    expect(utils.queryByText("No watchlist yet")).toBeNull();
    expect(utils.queryByText("在影片卡片上点爱心即可加入追剧")).toBeNull();
    expect(utils.queryByText("Tap the heart on a poster to add it")).toBeNull();
  }, 15000);

  it("L2 直播态中心 ±10 隐藏（与进度条同口径）、中心暂停保留", async () => {
    await seedSource();
    await AsyncStorage.setItem(
      "luna-live-sources",
      JSON.stringify([{ id: "live1", name: "直播源一", m3u: "https://live1.example.com/list.m3u", epg: "", enabled: true }]),
    );
    installFetch(makeFetchMock(async (u) => {
      if (u.includes("live1.example.com/list.m3u")) {
        return textRes("#EXTM3U\n#EXTINF:-1,频道一\nhttps://live1.example.com/1.m3u8\n");
      }
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("ac=")) {
        return jsonRes({
          list: [{ vod_id: 601, vod_name: "播放测试剧", vod_pic: "", type_name: "电视剧", vod_year: 2024, vod_hits: 10, vod_play_url: eps3 }],
          class: classes,
          pagecount: 1,
        });
      }
      return jsonRes({}, 404);
    }));
    const utils = await render(<App />);
    await waitFor(() => utils.getByLabelText("频道一"), WAIT);
    await fireEvent.press(utils.getByLabelText("频道一"));
    // 先等底栏挂载，emit readyToPlay 过首帧后再断言中心暂停保留
    // （±10 隐藏为直播口径，首帧后断言更严，不与首帧前 ±10 隐藏混淆）
    await waitFor(() => utils.getByTestId("player-bottom-bar"), WAIT);
    await emit("statusChange", { status: "readyToPlay" });
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
    utils.getByTestId("player-bottom-bar");
    expect(utils.queryByLabelText("播放进度")).toBeNull(); // 直播进度条隐藏（现行口径）
    expect(utils.queryByLabelText("后退10秒")).toBeNull();
    expect(utils.queryByLabelText("前进10秒")).toBeNull();
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1); // 中心暂停保留且唯一（底栏已删）
    expect(within(utils.getByTestId("player-bottom-bar")).queryByLabelText("暂停")).toBeNull();
  }, 20000);

  // ---- 复审残留 M2：换池后旧池显示不得冒充新池 ----
  it("M2残留 停用源换池：新池暂定3条在暂定期即替换旧池12条显示", async () => {
    await AsyncStorage.setItem(
      "luna-video-sources",
      JSON.stringify([
        { id: "s-old", name: "甲源", api: "https://old.example.com/api", enabled: true, isDefault: true },
        { id: "s-new", name: "乙源", api: "https://new.example.com/api", enabled: true },
      ]),
    );
    await AsyncStorage.setItem(
      "luna-recommend-settings",
      JSON.stringify({ recommendOn: false, adultFilter: true, hideAdultSource: false }),
    );
    let phase = 1;
    let releaseList!: () => void;
    const listGate = new Promise<void>((res) => { releaseList = res; });
    installFetch(makeFetchMock(async (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("old.example.com")) {
        return jsonRes({ list: vods("旧池片", 12), class: classes, pagecount: 1 });
      }
      if (u.includes("new.example.com")) {
        if (phase === 1) {
          await delay(200); // 旧池甲源满 12 先终局，乙源不抢暂定
          return jsonRes({ list: vods("乙源片", 3), class: classes, pagecount: 1 });
        }
        if (u.includes("ac=videolist")) return jsonRes({ list: vods("新池片", 3), class: [], pagecount: 1 });
        await listGate; // ac=list 在途挂起：终局未落，停留在暂定期
        return jsonRes({ list: vods("新池片", 3), class: classes, pagecount: 1 });
      }
      return jsonRes({}, 404);
    }));
    const utils = await render(<App />);
    await waitFor(() => utils.getByText("旧池片12"), WAIT); // 旧池 12 条已上屏
    phase = 2;
    await fireEvent.press(utils.getByLabelText("我的"));
    await fireEvent.press(utils.getByText("视频源管理"));
    await waitFor(() => utils.getByLabelText("启用 甲源"), WAIT);
    await fireEvent(utils.getByLabelText("启用 甲源"), "valueChange", false); // 停用甲源 -> poolKey 改变
    try {
      // 新池暂定回调已发生（日志为信号），此时终局尚未落定
      await waitFor(
        () => expect(getFeedbackLogs().map((e) => e.message).some((m) => /最新上映 暂定上屏: 3条/.test(m))).toBe(true),
        WAIT,
      );
      await fireEvent.press(utils.getByLabelText("首页"));
      utils.getByText("最新上映"); // 首页确已渲染，红因不是页面未到
      // 换池后单调下限只认同池：新池暂定 3 条须替换旧池 12 条，不得因条数少被旧池压住
      expect(utils.queryAllByText("新池片1").length).toBeGreaterThan(0);
      expect(utils.queryByText("旧池片12")).toBeNull();
      expect(utils.queryByText("旧池片1")).toBeNull();
    } finally {
      releaseList();
    }
    await waitFor(
      () => expect(getFeedbackLogs().map((e) => e.message).some((m) => /最新上映 加载完成成功: 3条/.test(m))).toBe(true),
      WAIT,
    );
    expect(utils.queryAllByText("新池片1").length).toBeGreaterThan(0);
    expect(utils.queryByText("旧池片12")).toBeNull();
  }, 20000);

  it("M2残留 成人过滤切换换池：新池终局全失败显失败态、不串旧池内容", async () => {
    await AsyncStorage.setItem(
      "luna-video-sources",
      JSON.stringify([
        { id: "s-old", name: "甲源", api: "https://old.example.com/api", enabled: true, isDefault: true },
        { id: "s-adult", name: "成人源", api: "https://adult.example.com/api", enabled: true, isAdult: true },
      ]),
    );
    await AsyncStorage.setItem(
      "luna-recommend-settings",
      JSON.stringify({ recommendOn: false, adultFilter: true, hideAdultSource: false }),
    );
    let phase = 1;
    installFetch(makeFetchMock(async (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (phase === 1 && u.includes("old.example.com")) {
        return jsonRes({ list: vods("旧池片", 12), class: classes, pagecount: 1 });
      }
      if (u.includes("old.example.com")) return jsonRes({}, 500);
      if (u.includes("adult.example.com")) return jsonRes({ list: [], class: [], pagecount: 1 });
      return jsonRes({}, 404);
    }));
    const utils = await render(<App />);
    await waitFor(() => utils.getByText("旧池片12"), WAIT); // 旧池（过滤开，仅甲源）12 条上屏并入缓存
    phase = 2;
    await fireEvent.press(utils.getByLabelText("我的"));
    await fireEvent.press(utils.getByText("推荐与过滤"));
    await waitFor(() => utils.getAllByLabelText("过滤成人内容")[0], WAIT);
    await fireEvent.press(utils.getAllByLabelText("过滤成人内容")[0]); // 关过滤 -> 成人源入池，poolKey 改变
    // 新池终局全失败落定信号（2 源全败）
    await waitFor(
      () => expect(getFeedbackLogs().map((e) => e.message).some((m) => /最新上映 加载失败: 0条 失败源2个/.test(m))).toBe(true),
      WAIT,
    );
    await fireEvent.press(utils.getByLabelText("首页"));
    await act(async () => { await delay(300); });
    utils.getByText("最新上映"); // 首页确已渲染，红因不是页面未到
    // 失败态须显形（state=fail 且无同池内容）；旧池缓存不得串屏冒充 ok
    expect(utils.queryAllByText("加载失败，点击重试").length).toBeGreaterThan(0);
    expect(utils.queryByText("旧池片12")).toBeNull();
    expect(utils.queryByText("旧池片1")).toBeNull();
  }, 20000);

  // ---- 复审残留 M1 Low：classes 不得因等长/满额终局丢失 ----
  it("M1 Low 等长后到源带classes：终局取带表者、classes非空", async () => {
    installFetch(makeFetchMock(async (u) => {
      if (u.includes("notable.example.com")) {
        if (u.includes("ac=videolist")) return jsonRes({ list: vods("无表片", 3), class: [] });
        await delay(700); // ac=list 迟到且无表
        return jsonRes({ list: vods("无表片", 3), class: [], pagecount: 1 });
      }
      if (u.includes("withtable.example.com")) {
        if (u.includes("ac=list")) {
          await delay(100); // 分类表先到
          return jsonRes({ list: vods("带表片", 3), class: classes, pagecount: 1 });
        }
        await delay(250); // videolist 后到、与先到源等长 3 条
        return jsonRes({ list: vods("带表片", 3), class: [] });
      }
      return jsonRes({}, 404);
    }));
    const provisional: any[] = [];
    const r: any = await (fetchSourceLatest as any)(
      [src("notable", { isDefault: true }), src("withtable")], true, false,
      { targetCount: 12, topUpDeadlineMs: 3000, onProvisional: (x: any) => provisional.push(x) },
    );
    expect(provisional.length).toBeGreaterThan(0);
    expect((provisional[0]?.items || provisional[0])).toHaveLength(3);
    expect(r.items).toHaveLength(3);
    // 等长时带表者胜出：终局 classes 非空且源为带表源，不得停在先到无表源
    expect(Array.isArray(r.classes)).toBe(true);
    expect(r.classes.length).toBeGreaterThan(0);
    expect(r.source?.id).toBe("withtable");
    expect(r.classes.map((c: any) => String(c.type_name))).toEqual(
      expect.arrayContaining(["电视剧", "动作片"]),
    );
  }, 15000);

  it("M1 Low 满12终局videolist自带class：abort在途ac=list但自带表不丢", async () => {
    let releaseList!: () => void;
    const listGate = new Promise<void>((res) => { releaseList = res; });
    const signals: Record<string, any> = {};
    const fetchMock = jest.fn(async (url: string, init?: any) => {
      const u = String(url);
      if (u.includes("ac=videolist")) {
        signals.videolist = init?.signal;
        return jsonRes({ list: vods("满片", 12), class: classes }); // videolist 自带分类表
      }
      if (u.includes("ac=list")) {
        signals.list = init?.signal;
        await listGate; // 在途挂起，满 12 终局 abort 它可接受
        return jsonRes({ list: vods("满片", 12), class: classes, pagecount: 1 });
      }
      return jsonRes({}, 404);
    });
    installFetch(fetchMock as any);
    let settled: any = null;
    const p = (fetchSourceLatest as any)(
      [src("fast", { isDefault: true })], true, false,
      { targetCount: 12, topUpDeadlineMs: 4000, onProvisional: () => {} },
    ).then((r: any) => { settled = r; return r; });
    try {
      await waitFor(() => expect(settled).toBeTruthy(), { timeout: 3000 });
      expect(settled.items).toHaveLength(12);
      expect(signals.list).toBeTruthy();
      await delay(50);
      expect(signals.list.aborted).toBe(true);
      // 自带表不丢：终局 classes 取 videolist 的 class，非空
      expect(Array.isArray(settled.classes)).toBe(true);
      expect(settled.classes.length).toBeGreaterThan(0);
      expect(settled.classes.map((c: any) => String(c.type_name))).toEqual(
        expect.arrayContaining(["电视剧", "动作片"]),
      );
    } finally {
      releaseList();
      await p.catch(() => {});
    }
  });
});

// ================= 7) 终审残留 M1/M2/M3/L1（修前红）=================
describe("终审残留 M1/M2/M3/L1（修前红）", () => {
  const vods = (prefix: string, n: number) =>
    Array.from({ length: n }, (_, i) => ({
      vod_id: i + 1, vod_name: `${prefix}${i + 1}`, vod_pic: "", vod_play_url: "第1集$https://a.com/1.m3u8",
    }));
  const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const classes = [
    { type_id: 2, type_name: "电视剧" },
    { type_id: 6, type_name: "动作片" },
  ];

  it("终审M1 成人过滤开启换池interim：新池未落定前旧池成人内容不在首页", async () => {
    await AsyncStorage.setItem(
      "luna-video-sources",
      JSON.stringify([
        { id: "s-normal", name: "普通源", api: "https://normal.example.com/api", enabled: true },
        { id: "s-adult", name: "成人源", api: "https://adult.example.com/api", enabled: true, isDefault: true, isAdult: true },
      ]),
    );
    await AsyncStorage.setItem(
      "luna-recommend-settings",
      JSON.stringify({ recommendOn: false, adultFilter: false, hideAdultSource: false }),
    );
    let phase = 1;
    let releaseNormal!: () => void;
    const normalGate = new Promise<void>((res) => { releaseNormal = res; });
    installFetch(makeFetchMock(async (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("adult.example.com")) {
        return jsonRes({ list: vods("成人片", 12), class: classes, pagecount: 1 });
      }
      if (u.includes("normal.example.com")) {
        if (phase === 1) {
          await delay(200); // 成人源满 12 先终局上屏，普通源不抢暂定
          return jsonRes({ list: vods("普通片", 3), class: classes, pagecount: 1 });
        }
        await normalGate; // 新池在途挂起：无暂定、无终局，停留在 interim
        return jsonRes({ list: vods("普通片", 3), class: classes, pagecount: 1 });
      }
      return jsonRes({}, 404);
    }));
    const utils = await render(<App />);
    // 过滤关时旧池成人内容已上屏；第二批增量合并：普通源暂定 3 条保留原位，
    // 成人满额 winner 补尾截 12，成人片只到第 9 条（第 12 条被截断，非消失）
    await waitFor(() => utils.getByText("成人片9"), WAIT);
    phase = 2;
    await fireEvent.press(utils.getByLabelText("我的"));
    await fireEvent.press(utils.getByText("推荐与过滤"));
    await waitFor(() => utils.getAllByLabelText("过滤成人内容")[0], WAIT);
    await fireEvent.press(utils.getAllByLabelText("过滤成人内容")[0]); // 开过滤 -> 成人源出池，poolKey 改变
    try {
      await fireEvent.press(utils.getByLabelText("首页"));
      await act(async () => { await delay(300); }); // interim 落定一拍，新池仍被门控未返回
      utils.getByText("最新上映"); // 首页确已渲染，红因不是页面未到
      // 过滤已开启：新池未落定前也不得继续展示旧池成人内容（宁可空/加载态）
      expect(utils.queryByText("成人片1")).toBeNull();
      expect(utils.queryByText("成人片12")).toBeNull();
    } finally {
      releaseNormal();
    }
    await act(async () => { await delay(100); });
  }, 20000);

  it("终审M2 磁盘缓存12条读迟到、终局5条先到：落盘不降级<12、屏幕不缩水", async () => {
    await seedSource();
    await AsyncStorage.setItem(
      "luna-recommend-settings",
      JSON.stringify({ recommendOn: false, adultFilter: true, hideAdultSource: false }),
    );
    const cacheItems = Array.from({ length: 12 }, (_, i) => ({
      id: `cache-${i + 1}`,
      title: `缓存片${i + 1}`,
      poster: "",
      category: "电视剧",
      rating: "",
      year: "2024",
      episodes: 1,
      currentEpisode: 1,
      videoUrl: "",
      cmsSourceApi: "https://cms.example.com/api",
      cmsSourceName: "测试源",
    }));
    await AsyncStorage.setItem(
      "luna-latest-cache",
      JSON.stringify({
        items: cacheItems,
        savedAt: Date.now(),
        poolKey: "s1|https://cms.example.com/api|true|false",
      }),
    );
    // 水合期对该键的探读放行（否则 ready 永假、最新上映 effect 不跑）；
    // 其后最新上映 effect 的缓存读门控迟到，终局 5 条先到。
    let cacheReads = 0;
    let releaseCache!: () => void;
    const cacheGate = new Promise<void>((res) => { releaseCache = res; });
    (AsyncStorage as any).getItem = (key: string) => {
      if (key === "luna-latest-cache") {
        cacheReads += 1;
        if (cacheReads > 1) return cacheGate.then(() => origGetItem(key));
      }
      return origGetItem(key);
    };
    installFetch(makeFetchMock(async (u) => {
      if (u.includes("ac=videolist")) return jsonRes({ list: vods("新片", 5), class: classes, pagecount: 1 });
      if (u.includes("ac=list")) return jsonRes({ list: [], class: classes, pagecount: 1 });
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      return jsonRes({}, 404);
    }));
    const utils = await render(<App />);
    const finalLogged = () =>
      getFeedbackLogs().map((e) => e.message).some((m) => /最新上映 加载完成成功: 5条/.test(m));
    // 终局先到则直接放行迟到缓存；若实现改为等缓存读再落终局，
    // 2.5 秒未见终局也放行，避免把正确实现误判为死锁红。
    await waitFor(() => expect(finalLogged()).toBe(true), { timeout: 2500, interval: 50 }).catch(() => {});
    releaseCache();
    await waitFor(() => expect(finalLogged()).toBe(true), WAIT);
    await act(async () => { await delay(300); }); // 等迟到缓存处理与可能的回写落盘
    utils.getByText("最新上映"); // 首页确已渲染，红因不是页面未到
    // 屏幕不缩水：缓存 12 条量级保留，终局 5 条不得把第 9~12 条顶掉
    for (const n of [9, 10, 11, 12]) {
      expect(utils.queryAllByText(`缓存片${n}`).length).toBeGreaterThan(0);
    }
    // 落盘缓存不降级：仍 >=12 条且含缓存片12（不得被终局 5 条覆盖）
    const stored = JSON.parse((await origGetItem("luna-latest-cache")) || "{}");
    expect(Array.isArray(stored.items)).toBe(true);
    expect(stored.items.length).toBeGreaterThanOrEqual(12);
    expect(stored.items.map((i: any) => i.title)).toContain("缓存片12");
  }, 20000);

  it("终审M3 水合挂起落partial：我的页/视频源子页可达、写操作守卫、不显假空态", async () => {
    await seedSource(); // 真实存有视频源，只是水合读挂起、清单未知
    (AsyncStorage as any).getItem = () => new Promise(() => {}); // 永挂起
    const utils = await render(<App />);
    utils.getByTestId("boot-brand-gate", { includeHiddenElements: true });
    await waitFor(() => expect(utils.queryByTestId("boot-brand-gate", { includeHiddenElements: true })).toBeNull(), { timeout: 6000, interval: 100 });
    await fireEvent.press(utils.getByTestId("bottom-tab-profile"));
    await act(async () => { await delay(300); });
    // 新口径：我的页可达、子页入口在场且可进入；清单未知不下
    // 空结论，添加/导入等写操作禁用守卫
    expect(utils.getByTestId("bottom-tab-profile").props.accessibilityState?.selected).toBe(true);
    await fireEvent.press(utils.getByLabelText(/^(视频源管理|視頻源管理|Video sources)$/));
    await act(async () => { await delay(300); });
    expect(utils.getByLabelText(/^(添加视频源|添加視頻源|Add video source)$/).props.accessibilityState?.disabled).toBe(true);
    expect(utils.getByLabelText(/^(导入|導入|Import)$/).props.accessibilityState?.disabled).toBe(true);
    expect(utils.getAllByText(/加载失败，点击重试|Failed to load/).length).toBeGreaterThanOrEqual(1); // partial 多域 FailureRow 可并存
    expect(utils.queryByText("暂无视频源")).toBeNull();
    expect(utils.queryByText("No video sources yet")).toBeNull();
    expect(utils.queryByText(/视频源是一个名称/)).toBeNull();
    expect(utils.queryByText(/A video source is a name/)).toBeNull();
  }, 15000);

  it("终审L1 buffering时±10常显、中心暂停保留与缓冲提示同屏（底栏无暂停）", async () => {
    await seedSource();
    const utils = await render(<App />);
    await openPlayer(utils); // openPlayer 已 emit readyToPlay（首帧后）
    utils.getByLabelText("后退10秒"); // 首帧后、缓冲前中心三钮在场
    utils.getByLabelText("前进10秒");
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
    await emit("statusChange", { status: "loading" });
    await waitFor(() => expect(spinners(utils).length).toBeGreaterThanOrEqual(1), WAIT);
    expect(utils.queryByText("正在缓冲…")).toBeNull(); // 可见缓冲文字已删，只转圈
    utils.getByLabelText("后退10秒"); // ±10 常显（第二批）
    utils.getByLabelText("前进10秒");
    // 中心暂停保留（转圈绕外圈），全屏唯一；底栏无暂停
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
    expect(within(utils.getByTestId("player-bottom-bar")).queryByLabelText("暂停")).toBeNull();
  }, 20000);
});

// ================= 8) 复审残留 M3动作/L1首帧前（修前红）=================
describe("复审残留 M3动作/L1首帧前（修前红）", () => {
  const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
  // 水合永挂起 -> 品牌门 3 秒兜底放行，ready 仍为 false（兜底期）；
  // 语言键同样挂起、界面语言未知，标签按中/英双语锚定匹配（同终审M3）
  const renderHydrationFallback = async () => {
    await seedSource(); // 真实存有视频源，只是水合读挂起、清单未知
    (AsyncStorage as any).getItem = () => new Promise(() => {}); // 永挂起
    const utils = await render(<App />);
    utils.getByTestId("boot-brand-gate", { includeHiddenElements: true });
    await waitFor(() => expect(utils.queryByTestId("boot-brand-gate", { includeHiddenElements: true })).toBeNull(), { timeout: 6000, interval: 100 });
    await fireEvent.press(utils.getByTestId("bottom-tab-profile"));
    return utils;
  };

  it("复审M3动作 水合挂起partial：视频源页可达，添加/导入写操作守卫不触发", async () => {
    const utils = await renderHydrationFallback();
    await act(async () => { await delay(300); });
    // 新口径：我的页/子页可达，写钮在场但禁用，点按不打开表单
    expect(utils.getByTestId("bottom-tab-profile").props.accessibilityState?.selected).toBe(true);
    await fireEvent.press(utils.getByLabelText(/^(视频源管理|視頻源管理|Video sources)$/));
    await act(async () => { await delay(300); });
    const addBtn = utils.getByLabelText(/^(添加视频源|添加視頻源|Add video source)$/);
    const importBtn = utils.getByLabelText(/^(导入|導入|Import)$/);
    expect(addBtn.props.accessibilityState?.disabled).toBe(true);
    expect(importBtn.props.accessibilityState?.disabled).toBe(true);
    await fireEvent.press(addBtn);
    await fireEvent.press(importBtn);
    await act(async () => { await delay(300); });
    // 守卫拦截：添加表单/导入面板均未打开
    expect(utils.queryByLabelText(/^(源名称|源名稱|Source name)$/)).toBeNull();
    expect(utils.queryByLabelText(/^(选择文件导入|選擇文件導入|Choose a file to import)$/)).toBeNull();
    expect(utils.queryByLabelText(/^(粘贴 JSON 文本|粘貼 JSON 文本|Paste JSON text)$/)).toBeNull();
    expect(utils.getAllByText(/加载失败，点击重试|Failed to load/).length).toBeGreaterThanOrEqual(1); // partial 多域 FailureRow 可并存
  }, 15000);

  it("复审M3动作 水合挂起partial：播放设置可达，开关写操作守卫拨不动", async () => {
    const utils = await renderHydrationFallback();
    await act(async () => { await delay(300); });
    // 新口径：我的页/子页可达，开关在场但禁用，点按状态不变
    expect(utils.getByTestId("bottom-tab-profile").props.accessibilityState?.selected).toBe(true);
    await fireEvent.press(utils.getByLabelText(/^(播放与外观|播放與外觀|Playback & appearance)$/));
    await act(async () => { await delay(300); });
    const autoplaySwitch = utils.getByLabelText(/^(自动连播下一集|自動連播下一集|Autoplay next episode)$/);
    expect(autoplaySwitch.props.accessibilityState?.disabled).toBe(true);
    const checkedBefore = autoplaySwitch.props.accessibilityState?.checked;
    await fireEvent.press(autoplaySwitch);
    await act(async () => { await delay(300); });
    expect(
      utils.getByLabelText(/^(自动连播下一集|自動連播下一集|Autoplay next episode)$/)
        .props.accessibilityState?.checked,
    ).toBe(checkedBefore);
    expect(utils.getAllByText(/加载失败，点击重试|Failed to load/).length).toBeGreaterThanOrEqual(1); // partial 多域 FailureRow 可并存
  }, 15000);

  it("复审L1首帧前 未emit loading时±10常显、中心暂停保留与缓冲提示同屏", async () => {
    await seedSource();
    const utils = await render(<App />);
    // 不用 openPlayer：其 emit readyToPlay 过首帧；此处须停在首帧前，
    // 改等缓冲提示本身作为进播放器信号
    await waitFor(() => utils.getByText("播放测试剧"), WAIT);
    await fireEvent.press(utils.getByLabelText("分类"));
    await waitFor(() => utils.getByText("播放测试剧"), WAIT);
    await fireEvent.press(utils.getByLabelText("播放测试剧"));
    await waitFor(() => utils.getByText(/播放第1集/), WAIT);
    await fireEvent.press(utils.getByText(/播放第1集/));
    // 未 emit 任何 statusChange：buffering=false，但 hasFrame=false 且
    // isPlaying=true，缓冲提示（player-buffering）已在场
    await waitFor(() => expect(spinners(utils).length).toBeGreaterThanOrEqual(1), WAIT);
    expect(utils.queryByText("正在缓冲…")).toBeNull(); // 可见缓冲文字已删，只转圈
    utils.getByTestId("player-bottom-bar"); // 控制层可见，红因不是控制层已隐
    // 首帧前 ±10 常显、中心暂停保留（唯一），底栏无暂停
    utils.getByLabelText("后退10秒"); // ±10 常显（第二批）
    utils.getByLabelText("前进10秒");
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
    expect(within(utils.getByTestId("player-bottom-bar")).queryByLabelText("暂停")).toBeNull();
    // 首帧到达后中心三钮恢复（防 ±10 永久隐藏的误修）
    await emit("statusChange", { status: "readyToPlay" });
    if (!utils.queryByTestId("player-bottom-bar")) {
      await tap(gestureZone(utils), 280); // 控制层已自动隐藏则单击唤回
    }
    await waitFor(() => utils.getByLabelText("后退10秒"), WAIT);
    utils.getByLabelText("前进10秒");
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
  }, 20000);
});

// ================= 9) 终审残留 M1/L1（修前红）=================
describe("终审残留 M1/L1 兜底期落盘/切集切源首帧（修前红）", () => {
  const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
  // 水合永挂起 -> 品牌门 3 秒兜底放行，ready 仍为 false（兜底期）；
  // 存量数据真实在盘上，只是清单未知，语言未知故标签中/英双语锚定
  const renderHydrationFallback = async () => {
    await seedSource();
    (AsyncStorage as any).getItem = () => new Promise(() => {}); // 永挂起
    const utils = await render(<App />);
    utils.getByTestId("boot-brand-gate", { includeHiddenElements: true });
    await waitFor(() => expect(utils.queryByTestId("boot-brand-gate", { includeHiddenElements: true })).toBeNull(), { timeout: 6000, interval: 100 });
    return utils;
  };

  it("终审M1 只读壳期搜索不可达、不覆盖存量历史", async () => {
    await AsyncStorage.setItem(
      "luna-search-history",
      JSON.stringify([
        { keyword: "存量词一", searchedAt: 1700000000 },
        { keyword: "存量词二", searchedAt: 1699990000 },
      ]),
    );
    const utils = await renderHydrationFallback();
    await fireEvent.press(utils.getByLabelText(/^(搜索|搜尋|Search)$/));
    await act(async () => { await delay(300); });
    // 新口径A3：只读壳搜索意图不执行，无输入框可提交
    expect(utils.queryByPlaceholderText(/搜索片名|Search titles/)).toBeNull();
    expect(utils.getAllByText(/加载失败，点击重试|Failed to load/).length).toBeGreaterThanOrEqual(1); // partial 多域 FailureRow 可并存
    const stored = JSON.parse((await origGetItem("luna-search-history")) || "[]");
    const keywords = stored.map((x: any) => (typeof x === "string" ? x : x?.keyword));
    expect(keywords).toEqual(expect.arrayContaining(["存量词一", "存量词二"]));
  }, 15000);

  it("终审M1 只读壳期通知抽屉不可达、不清空存量已读", async () => {
    await AsyncStorage.setItem(
      "luna-notice-read",
      JSON.stringify(["存量已读一", "存量已读二"]),
    );
    const utils = await renderHydrationFallback();
    await fireEvent.press(utils.getByLabelText(/^(提醒|Reminders)$/));
    await act(async () => { await delay(300); });
    // 只读壳：抽屉不打开，存量已读不动
    expect(utils.queryByText(/^(通知|Notifications)$/)).toBeNull();
    expect(utils.getAllByText(/加载失败，点击重试|Failed to load/).length).toBeGreaterThanOrEqual(1); // partial 多域 FailureRow 可并存
    expect(JSON.parse((await origGetItem("luna-notice-read")) || "[]")).toEqual(
      expect.arrayContaining(["存量已读一", "存量已读二"]),
    );
  }, 15000);

  it("终审L1 切集后首帧前±10常显中心暂停保留（缓冲提示在场）", async () => {
    await seedSource();
    const utils = await render(<App />);
    await openPlayer(utils); // 已 emit readyToPlay：第 1 集首帧已到
    utils.getByLabelText("后退10秒"); // 切集前中心三钮在场
    utils.getByLabelText("前进10秒");
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
    await fireEvent.press(utils.getByLabelText("第2集"));
    await waitFor(() => utils.getByText(/第2集/), WAIT); // 确已切到第 2 集
    // 不 emit loading/readyToPlay：第 2 集首帧未到，hasFrame 须已
    // 复位——缓冲提示在场、±10 常显、中心暂停保留唯一
    await waitFor(() => expect(spinners(utils).length).toBeGreaterThanOrEqual(1), WAIT);
    expect(utils.queryByText("正在缓冲…")).toBeNull(); // 可见缓冲文字已删，只转圈
    utils.getByTestId("player-bottom-bar");
    utils.getByLabelText("后退10秒"); // ±10 常显（第二批）
    utils.getByLabelText("前进10秒");
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
    expect(within(utils.getByTestId("player-bottom-bar")).queryByLabelText("暂停")).toBeNull();
    // 第 2 集首帧到达后中心三钮恢复（防永久隐藏的误修）
    await emit("statusChange", { status: "readyToPlay" });
    if (!utils.queryByTestId("player-bottom-bar")) {
      await tap(gestureZone(utils), 280); // 控制层已自动隐藏则单击唤回
    }
    await waitFor(() => utils.getByLabelText("后退10秒"), WAIT);
    utils.getByLabelText("前进10秒");
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
  }, 20000);

  it("终审L1 切源后首帧前±10常显中心暂停保留（同 id 换源不重挂）", async () => {
    // PlayerPage 直渲：App 切源经骨架可能重挂掩盖 hasFrame 残留，
    // 此处同 item.id 仅换 cmsSourceApi+流地址 rerender 不重挂，
    // 钉住切源复位 hasFrame 本身（与切集同一复位口径）
    const itemFor = (api: string, host: string) => ({
      id: "cms-601",
      cmsId: "601",
      title: "播放测试剧",
      poster: "",
      category: "电视剧",
      year: "2024",
      episodes: 3,
      cmsSourceApi: api,
      cmsSourceName: "测试源",
      episodeUrls: [1, 2, 3].map((n) => `https://${host}/${n}.m3u8`),
    });
    const build = (item: any) => (
      <PlayerPage
        {...({
          item,
          launchTick: 0,
          selectedEpisode: 1,
          setSelectedEpisode: () => {},
          lang: "zh-CN",
          t: (k: string) => tr("zh-CN" as any, k),
          tf: (k: string, v: any) => trf("zh-CN" as any, k, v),
          prefs: { autoPlay: false, loopSingle: false, quality: "AUTO", speed: 1, subtitles: false, subtitleUrl: "" },
          setQuality: () => {},
          setSpeed: () => {},
          videoSources: [
            { id: "s1", name: "测试源", api: "https://cms.example.com/api", enabled: true, isDefault: true },
            { id: "s2", name: "备用源", api: "https://other.example.com/api", enabled: true },
          ],
          adultFilter: true,
          hideAdultSource: false,
          probes: {},
          probe: () => {},
          resumePosition: 0,
          related: [],
          onClose: () => {},
          onSwitchSource: () => {},
          onProgress: () => {},
          onEndedMark: () => {},
          onEpisodePlayed: () => {},
          onOpenRelated: () => {},
          onGestureHintShown: () => {},
          showToast: () => {},
        } as any)}
      />
    );
    const utils = await render(build(itemFor("https://cms.example.com/api", "a.com")));
    await waitFor(() => utils.getByTestId("player-bottom-bar"), WAIT);
    await emit("statusChange", { status: "readyToPlay" }); // 旧源首帧已到
    await waitFor(() => utils.getByLabelText("后退10秒"), WAIT);
    utils.getByLabelText("前进10秒");
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
    // 切源落定：同 id、新源 api+新流地址，不 emit 任何 statusChange
    await utils.rerender(build(itemFor("https://other.example.com/api", "b.com")));
    await waitFor(() => expect(spinners(utils).length).toBeGreaterThanOrEqual(1), WAIT);
    expect(utils.queryByText("正在缓冲…")).toBeNull(); // 可见缓冲文字已删，只转圈
    utils.getByTestId("player-bottom-bar");
    utils.getByLabelText("后退10秒"); // ±10 常显（第二批）
    utils.getByLabelText("前进10秒");
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
    // 新源首帧到达后中心三钮恢复
    await emit("statusChange", { status: "readyToPlay" });
    if (!utils.queryByTestId("player-bottom-bar")) {
      await tap(gestureZone(utils), 280);
    }
    await waitFor(() => utils.getByLabelText("后退10秒"), WAIT);
    utils.getByLabelText("前进10秒");
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
  }, 20000);
});

// ================= 10) 终审残留 hasFrame 同根 3 条（修前红）=================
describe("终审残留 hasFrame 同根（修前红）", () => {
  // App 真实切集：第 1 集首帧已到 -> 下一集 -> 第 2 集首帧前态
  // （缓冲提示在场、±10 常显、中心暂停保留唯一）作为共同前置，
  // 证明红因是后续事件的 hasFrame 口径、不是切集复位未生效
  const switchToEp2PreFrame = async () => {
    await seedSource();
    const utils = await render(<App />);
    await openPlayer(utils); // 已 emit readyToPlay：第 1 集首帧已到
    utils.getByLabelText("后退10秒");
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
    await fireEvent.press(utils.getByLabelText("第2集"));
    await waitFor(() => utils.getByText(/第2集/), WAIT); // 确已切到第 2 集
    await waitFor(() => expect(spinners(utils).length).toBeGreaterThanOrEqual(1), WAIT);
    expect(utils.queryByText("正在缓冲…")).toBeNull(); // 可见缓冲文字已删，只转圈
    utils.getByTestId("player-bottom-bar");
    utils.getByLabelText("后退10秒"); // ±10 常显（第二批）
    utils.getByLabelText("前进10秒");
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
    expect(within(utils.getByTestId("player-bottom-bar")).queryByLabelText("暂停")).toBeNull();
    return utils;
  };
  const wakeControlsIfHidden = async (utils: any) => {
    if (!utils.queryByTestId("player-bottom-bar")) {
      await tap(gestureZone(utils), 280); // 控制层已自动隐藏则单击唤回
      await waitFor(() => utils.getByTestId("player-bottom-bar"), WAIT);
    }
  };

  it("终审hasFrame1 切集后只emit playingChange(true)不emit readyToPlay：转圈停、中心钮现", async () => {
    const utils = await switchToEp2PreFrame();
    // 只 emit playingChange(true)，不 emit readyToPlay/sourceLoad：
    // playingChange(true) 已是首帧判据（frameSeen），停转圈用的
    // hasFrame 须同口径置位，否则转圈不停、中心钮永不出现
    await emit("playingChange", { isPlaying: true });
    expect(spinners(utils)).toHaveLength(0);
    expect(utils.queryByText("正在缓冲…")).toBeNull();
    await wakeControlsIfHidden(utils);
    await waitFor(() => utils.getByLabelText("后退10秒"), WAIT);
    utils.getByLabelText("前进10秒");
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
  }, 20000);

  it("终审hasFrame2 切集后只emit sourceLoad：中心三钮常显、转圈不停（首帧前）", async () => {
    const utils = await switchToEp2PreFrame();
    // 只 emit sourceLoad，不 emit readyToPlay/playingChange：
    // sourceLoad 不算首帧（首帧判据注释明示），不得置 hasFrame——
    // 首帧前转圈须继续、±10 常显、中心暂停保留唯一
    await emit("sourceLoad", {});
    expect(spinners(utils).length).toBeGreaterThanOrEqual(1);
    expect(utils.queryByText("正在缓冲…")).toBeNull(); // 可见缓冲文字已删，只转圈
    utils.getByTestId("player-bottom-bar"); // 控制层可见，红因不是控制层已隐
    utils.getByLabelText("后退10秒"); // ±10 常显（第二批）
    utils.getByLabelText("前进10秒");
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
    // 真首帧到达后转圈停、中心钮恢复（防永久转圈的误修）
    await emit("statusChange", { status: "readyToPlay" });
    expect(spinners(utils)).toHaveLength(0);
    await wakeControlsIfHidden(utils);
    await waitFor(() => utils.getByLabelText("后退10秒"), WAIT);
    utils.getByLabelText("前进10秒");
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
  }, 20000);

  it("终审hasFrame3 开播6秒内切集：旧6秒定时器不误触发新集hasFrame", async () => {
    // PlayerPage 直渲 + 假时钟确定性复现（真时钟切集耗时不可控，
    // 旧定时器可能切集前已触发而假绿）；只假 setTimeout 家族+Date，
    // rAF/setImmediate/微任务走真实时钟（同 buffer-timeout 口径）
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
    const flushMicrotasks = async (rounds = 10) => {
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
    const item = {
      id: "cms-601",
      cmsId: "601",
      title: "播放测试剧",
      poster: "",
      category: "电视剧",
      year: "2024",
      episodes: 3,
      cmsSourceApi: "https://cms.example.com/api",
      cmsSourceName: "测试源",
      episodeUrls: [1, 2, 3].map((n) => `https://a.com/${n}.m3u8`),
    };
    const build = (ep: number) => (
      <PlayerPage
        {...({
          item,
          launchTick: 0,
          selectedEpisode: ep,
          setSelectedEpisode: () => {},
          lang: "zh-CN",
          t: (k: string) => tr("zh-CN" as any, k),
          tf: (k: string, v: any) => trf("zh-CN" as any, k, v),
          prefs: { autoPlay: false, loopSingle: false, quality: "AUTO", speed: 1, subtitles: false, subtitleUrl: "" },
          setQuality: () => {},
          setSpeed: () => {},
          videoSources: [
            { id: "s1", name: "测试源", api: "https://cms.example.com/api", enabled: true, isDefault: true },
          ],
          adultFilter: true,
          hideAdultSource: false,
          probes: {},
          probe: () => {},
          resumePosition: 0,
          related: [],
          onClose: () => {},
          onSwitchSource: () => {},
          onProgress: () => {},
          onEndedMark: () => {},
          onEpisodePlayed: () => {},
          onOpenRelated: () => {},
          onGestureHintShown: () => {},
          showToast: () => {},
        } as any)}
      />
    );
    const utils = await render(build(1));
    await flushMicrotasks();
    // 第 1 集开播首帧前：转圈在场（6 秒停转圈定时器已启动）
    expect(spinners(utils).length).toBeGreaterThanOrEqual(1);
    utils.getByTestId("player-bottom-bar");
    await advance(1000); // 开播 1 秒（6 秒内）切集
    await utils.rerender(build(2));
    await flushMicrotasks();
    expect(utils.getAllByText(/第2集/).length).toBeGreaterThan(0); // 确已切到第 2 集
    expect(spinners(utils).length).toBeGreaterThanOrEqual(1); // 新集首帧前转圈在场
    // 推进到开播后 6.2 秒：旧 6 秒截止点已过，但新集自身仅 5.2 秒
    // （未到新集 6 秒、更未到 8 秒自动切源）；不 emit 任何首帧事件，
    // 旧定时器不得把新集 hasFrame 置位——转圈须继续
    await advance(5200);
    expect(spinners(utils).length).toBeGreaterThanOrEqual(1);
    expect(utils.queryByText("正在缓冲…")).toBeNull(); // 可见缓冲文字已删，只转圈
    // 唤回控制层（播放中 3 秒自动隐藏）后 ±10 常显
    if (!utils.queryByTestId("player-bottom-bar")) {
      await tap(gestureZone(utils), 280);
      await advance(400); // 单击显隐 350ms 落定；新集此时 5.6 秒 <6 秒
    }
    utils.getByTestId("player-bottom-bar");
    utils.getByLabelText("后退10秒"); // ±10 常显（第二批）
    utils.getByLabelText("前进10秒");
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
    // 新集真首帧到达后转圈停、中心钮恢复（防永久转圈的误修）
    await emit("statusChange", { status: "readyToPlay" });
    await flushMicrotasks();
    expect(spinners(utils)).toHaveLength(0);
    utils.getByLabelText("后退10秒");
    utils.getByLabelText("前进10秒");
    expect(utils.getAllByLabelText("暂停")).toHaveLength(1);
  }, 20000);
});

// ---- 播放器全部控件覆盖清单（盘点 Player.tsx，2026-12-25）----
// 已有（引用，不重复）：
//  中心播放/暂停点击 toggle（底栏已删）: buffer-timeout-switch-20261225
//  上下集渲染+空位守卫: player / final-review-empty-episode
//  画质抽屉+档位灰显、倍速抽屉切换、选集抽屉点集、资源抽屉打开: player
//  全屏/退出全屏横屏 toggle+硬件返回+安全区: player-landscape-20261218
//  适应/填充点击: low-pack-b-20261218（横屏内）
//  锁屏点击+双击解锁提示: interaction-baseline Q8；单击只显隐不暂停: Q9
//  双击±10、亮度/音量纵滑、横滑拖进度: p1-interaction P1-8.1~8.5
//  播完下一集大钮、失败重试单钮: player / failure-page-a-20261223
//  换源抽屉选源/测速: player（打开）+ branch-sources/detail（选源链）
// 新增（本文件）：中心三钮显隐/seek/toggle、进度条拖动+触摸高、
//  duration=0 seek 守卫、锁屏/失败中心钮缺席、手势控件诊断日志、
//  音量静音、画中画点击、上下集生效、返回生效、字幕开关落盘、
//  简介展开收起、选集正倒序、长按 2 倍速。
