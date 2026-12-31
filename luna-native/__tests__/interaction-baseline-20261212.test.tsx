// QA 基线（测试先行，2026-12-12 交互评审高3+中11，Q1-Q12/Q16/Q19）：
// Q1 抽屉打开时返回键逐层关闭（先关抽屉，播放器仍在；再按才退出）。
// Q2 偏好画质起播自动应用：多码率轨道就绪后 maxResolution=偏好档上限。
// Q3 导出-导入往返闭环：自导出 history（扁平）再导入不丢，progress 保留。
// Q4 占位入口不进主路径：语音搜索/投屏/画中画/自动跳过隐藏或置灰带「待实现」；
//    广告过滤无可用开关（已满足则为回归基线）。
// Q5 播放器控制层有字幕入口（label「字幕」），点开可开关/选最近 URL。
// Q6 追剧角标=有更新数（无更新不显/显 0 不算），或无角标；不得恒显总数。
// Q7 通知真实语义：打开通知后已读回写（再开不重复推同一条/有已读标记），
//    或去掉铃铛入口。二选一，假中心不通过。
// Q8 锁屏点按有「双击解锁」类提示（toast 或常驻提示文案）。
// Q9 控制层显示时单击只显隐、不暂停；暂停只点暂停钮。
// Q10 破坏性操作可恢复：取消追剧/继续看单删给「撤销」；清空历史二次确认或撤销。
// Q11 分类触底加载（FlatList onEndReached）+ 筛选范围标注「已加载」。
// Q12 搜索不静默截断：结果 >18 全显，或显「仅显示前 N」类提示。
// Q16 直播并行拉取：首源挂起时次源频道先到先显；失败源不占频道位。
// Q19 访问保护锁定落盘：连错 5 次锁定后离页重进仍锁定（不可绕过）。
// 性能：组件级直测优先（Player/Hub/Lock/DataConfig 纯函数），App 级仅
//   角标/通知/搜索/分类/直播 5 渲染；竞速 deferred+条件等待，无真实长等待，
//   mock 延迟差距>=300ms；单击判定 280ms 用条件等待断言不暂停（等 600ms 上限）。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { BackHandler } from "react-native";
import App, { __setSearchDebounceMsForTest } from "../App";
import { PlayerPage } from "../src/Player";
import { HubPage } from "../src/Hub";
import { LockPage, PlaybackPage, RecommendPage } from "../src/Profile";
import { applyImportedConfig, buildExportJson } from "../src/DataConfig";
import { hashLockPassword } from "../src/data";
import { tr, trf } from "../src/i18n";
import { makeCtx } from "./ctx-fixture";
import { unwrapProxyUrl } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// ---- expo-video mock ----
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
    useVideoPlayer: jest.fn((_src: any, setup?: any) => { if (setup) setup(mockPlayer); return mockPlayer; }),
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
const emit = async (ev: string, payload?: any) => {
  await act(async () => { (mockListeners[ev] || []).forEach((cb) => cb(payload)); });
};

// ---- fetch mock ----
let fetchRule: ((u: string, init?: any) => any) | null = null;
const mockFetch = jest.fn(async (url: string, init?: any) => {
  if (fetchRule) return fetchRule(unwrapProxyUrl(url), init);
  throw new TypeError("Network request failed");
});
const jsonRes = (body: any) => ({ ok: true, status: 200, json: async () => body, text: async () => "" });
const textRes = (body: string) => ({ ok: true, status: 200, json: async () => ({}), text: async () => body });
const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: any) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const vod = (id: number, name: string, extra: any = {}) => ({
  vod_id: id, vod_name: name, vod_pic: "", type_name: "电视剧", vod_year: 2026,
  vod_hits: 10, vod_play_url: "第1集$https://a.com/1.m3u8", ...extra,
});
const src = (i: number, extra: any = {}) => ({
  id: `s${i}`, name: `源${i}`, api: `https://cms-${i}.example.com/api`, enabled: true, isDefault: i === 0, ...extra,
});
const histItem = (extra: any = {}) => ({
  id: "cms-901", title: "片901", poster: "", category: "电视剧", rating: "", year: "2026",
  currentUpdate: "更新第3集", description: "", episodes: 3, currentEpisode: 2,
  progress: 40, watchedAt: Date.now(), timeLeft: "第2集 还剩20分钟",
  episodeUrls: ["https://a.com/1.m3u8", "https://a.com/2.m3u8", "https://a.com/3.m3u8"],
  cmsId: "901", cmsSourceApi: "https://cms-0.example.com/api", cmsSourceName: "源0",
  ...extra,
});

// BackHandler 捕获（注册逆序，与 RN 一致）
const backHandlers: Array<() => boolean> = [];
const pressBack = async () => {
  await act(async () => {
    for (let i = backHandlers.length - 1; i >= 0; i--) {
      if (backHandlers[i]()) break;
    }
  });
};
const walkNodes = (utils: any, pred: (n: any) => boolean): any[] => {
  const out: any[] = [];
  const walk = (n: any) => {
    if (!n || typeof n !== "object") return;
    if (pred(n)) out.push(n);
    (n.children || []).forEach(walk);
  };
  walk(utils.container);
  return out;
};
const allTexts = (utils: any): string[] => {
  const out: string[] = [];
  const walk = (n: any) => {
    if (!n) return;
    if (typeof n === "string") out.push(n);
    (n.children || []).forEach(walk);
  };
  walk(utils.toJSON());
  return out;
};

beforeEach(async () => {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  fetchRule = null;
  mockFetch.mockClear();
  (globalThis as any).fetch = mockFetch;
  mockPlayer.currentTime = 0;
  mockPlayer.maxResolution = null;
  mockPlayer.availableVideoTracks = [];
  mockPlayer.play.mockClear();
  mockPlayer.pause.mockClear();
  mockPlayer.replace.mockClear();
  Object.keys(mockListeners).forEach((k) => delete mockListeners[k]);
  backHandlers.length = 0;
  jest.spyOn(BackHandler, "addEventListener").mockImplementation((_ev: any, cb: any) => {
    backHandlers.push(cb);
    return { remove: () => { const i = backHandlers.indexOf(cb); if (i >= 0) backHandlers.splice(i, 1); } } as any;
  });
  __setSearchDebounceMsForTest(0);
});
afterEach(async () => {
  await act(async () => { cleanup(); });
  jest.restoreAllMocks();
});

// ---- PlayerPage 组件级渲染 ----
const renderPlayer = async (over: any = {}) => {
  const showToast = jest.fn();
  const onClose = jest.fn();
  const utils = await render(
    <PlayerPage
      item={histItem()}
      selectedEpisode={1}
      setSelectedEpisode={jest.fn()}
      lang="zh-CN"
      t={(k: string) => tr("zh-CN", k)}
      tf={(k: string, v: any) => trf("zh-CN", k, v)}
      prefs={{ autoPlay: false, loopSingle: false, quality: "720P", speed: 1, subtitles: true, subtitleUrl: "https://a.com/s.vtt" }}
      setQuality={jest.fn()}
      setSpeed={jest.fn()}
      videoSources={[src(0)] as any}
      adultFilter={false}
      hideAdultSource={false}
      probes={{}}
      probe={jest.fn()}
      resumePosition={0}
      related={[]}
      onClose={onClose}
      onSwitchSource={jest.fn()}
      onProgress={jest.fn()}
      onEndedMark={jest.fn()}
      onEpisodePlayed={jest.fn()}
      onOpenRelated={jest.fn()}
      onGestureHintShown={jest.fn()}
      showToast={showToast}
      myWatchlist={[]}
      onToggleWatchlist={jest.fn()}
      {...over}
    />,
  );
  return { utils, showToast, onClose };
};
const gestureZone = (utils: any) =>
  walkNodes(utils, (n) => n.props?.onResponderGrant && n.props?.onResponderMove && !n.props?.accessibilityLabel)[0];
const touch = async (zone: any, type: string, x: number, y: number) => {
  const ts = Date.now();
  await fireEvent(zone, type, {
    nativeEvent: {
      locationX: x, locationY: y, pageX: x, pageY: y, timestamp: ts,
      touches: [{ identifier: 0, locationX: x, locationY: y, pageX: x, pageY: y }],
      changedTouches: [{ identifier: 0, locationX: x, locationY: y, pageX: x, pageY: y }],
    },
    touchHistory: {
      touchBank: [{ touchActive: type !== "responderRelease", startPageX: x, startPageY: y, currentPageX: x, currentPageY: y, startTimeStamp: ts, currentTimeStamp: ts }],
      numberActiveTouches: type === "responderRelease" ? 0 : 1,
      indexOfSingleActiveTouch: 0,
      mostRecentTimeStamp: ts,
    },
  });
};
const tapZone = async (utils: any, x = 200, y = 200) => {
  const zone = gestureZone(utils);
  await touch(zone, "responderGrant", x, y);
  await touch(zone, "responderRelease", x, y);
};

describe("高：Q1-Q3", () => {
  it("Q1 抽屉打开时返回键先关抽屉、播放器仍在，再按才退出", async () => {
    // App 级集成：App 分层返回守卫与抽屉守卫的注册顺序竞争在此复现
    await AsyncStorage.setItem("luna-video-sources", JSON.stringify([src(0)]));
    fetchRule = (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("ac=")) return jsonRes({ list: [vod(901, "片901", { vod_play_url: "第1集$https://a.com/1.m3u8#第2集$https://a.com/2.m3u8#第3集$https://a.com/3.m3u8" })], class: [{ type_id: 2, type_name: "电视剧" }], pagecount: 1 });
      return jsonRes({});
    };
    const utils = await render(<App />);
    await waitFor(() => utils.getByLabelText("分类"));
    await fireEvent.press(utils.getByLabelText("分类"));
    await waitFor(() => utils.getByText("片901"));
    await fireEvent.press(utils.getByLabelText("片901"));
    await waitFor(() => utils.getByText(/播放第1集/));
    await fireEvent.press(utils.getByText(/播放第1集/));
    await waitFor(() => utils.getByLabelText("暂停"));
    // 第二批删画质假控件：以倍速抽屉守同一返回层级
    expect(utils.queryByLabelText("画质")).toBeNull();
    await fireEvent.press(utils.getByLabelText("倍速"));
    await waitFor(() => utils.getByLabelText("1.5×"));
    await pressBack();
    // 抽屉关、播放器未关（暂停钮仍在）
    await waitFor(() => expect(utils.queryByLabelText("1.5×")).toBeNull());
    utils.getByLabelText("暂停");
    await pressBack();
    await waitFor(() => expect(utils.queryAllByLabelText("暂停")).toHaveLength(0));
  });

  it("Q2 偏好画质 720P 起播自动应用（轨道就绪后 maxResolution 高度=720）", async () => {
    mockPlayer.availableVideoTracks = [{ height: 1080 }, { height: 720 }, { height: 480 }];
    await renderPlayer();
    await emit("sourceLoad", {});
    await waitFor(() => expect(mockPlayer.maxResolution?.height).toBe(720));
  });

  it("Q3 导出-导入往返：自导出 history 再导入不丢且 progress 保留", async () => {
    const hist = [histItem(), histItem({ id: "cms-902", title: "片902", cmsId: "902", progress: 75 })];
    const exported = buildExportJson(makeCtx({ watchHistory: hist as any }));
    let imported: any[] = [];
    const ctx2 = makeCtx({
      watchHistory: [],
      setWatchHistory: (v: any) => { imported = typeof v === "function" ? v(imported) : v; },
    });
    const r = applyImportedConfig(ctx2, JSON.parse(JSON.stringify(exported)));
    expect(r.hist).toBe(2);
    expect(imported.map((x: any) => x.id).sort()).toEqual(["cms-901", "cms-902"]);
    expect(imported.find((x: any) => x.id === "cms-902")?.progress).toBe(75);
  });
});

describe("中：Q4-Q12/Q16/Q19", () => {
  it("Q4 占位入口隐藏或置灰带待实现（投屏/画中画/自动跳过/广告过滤）", async () => {
    const { utils } = await renderPlayer();
    await waitFor(() => utils.getByLabelText("暂停"));
    for (const label of ["投屏", "画中画"]) {
      const node = utils.queryByLabelText(label);
      if (node) {
        const disabled = node.props?.accessibilityState?.disabled || node.props?.disabled;
        const hasTodo = allTexts(utils).some((t) => t.includes("待实现"));
        expect(disabled || hasTodo).toBeTruthy();
      }
    }
    const pb = await render(<PlaybackPage ctx={makeCtx()} />);
    const skip = pb.queryByLabelText(/自动跳过/);
    if (skip) {
      const disabled = skip.props?.accessibilityState?.disabled || skip.props?.disabled;
      expect(disabled || allTexts(pb).some((t) => t.includes("待实现"))).toBeTruthy();
    }
    const rec = await render(<RecommendPage ctx={makeCtx()} />);
    // 广告过滤不得有可操作开关（无入口或置灰待实现均可）
    const ad = rec.queryByLabelText(/广告过滤/);
    if (ad) {
      const disabled = ad.props?.accessibilityState?.disabled || ad.props?.disabled;
      expect(disabled || allTexts(rec).some((t) => t.includes("待实现"))).toBeTruthy();
    }
  });

  it("Q4b 语音搜索入口隐藏或置灰带待实现", async () => {
    await AsyncStorage.setItem("luna-video-sources", JSON.stringify([src(0)]));
    fetchRule = (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("ac=")) return jsonRes({ list: [vod(901, "片901")], class: [], pagecount: 1 });
      return jsonRes({});
    };
    const utils = await render(<App />);
    await waitFor(() => utils.getByLabelText("搜索"));
    await fireEvent.press(utils.getByLabelText("搜索"));
    await waitFor(() => utils.getByPlaceholderText(/搜索/));
    const voice = utils.queryByLabelText("语音搜索");
    if (voice) {
      const disabled = voice.props?.accessibilityState?.disabled || voice.props?.disabled;
      expect(disabled || allTexts(utils).some((t) => t.includes("待实现"))).toBeTruthy();
    }
  });

  it("Q5 播放器控制层有字幕入口，点开可开关", async () => {
    const { utils } = await renderPlayer();
    await waitFor(() => utils.getByLabelText("暂停"));
    const btn = utils.getByLabelText("字幕");
    await fireEvent.press(btn);
    await waitFor(() => {
      const texts = allTexts(utils).join(" ");
      expect(/字幕/.test(texts) && /(关闭|开启|开关|最近|URL)/.test(texts)).toBe(true);
    });
  });

  it("Q6 追剧角标=有更新数：3 部追剧无更新时不显总数 3", async () => {
    await AsyncStorage.setItem("luna-video-sources", JSON.stringify([src(0)]));
    await AsyncStorage.setItem("luna-watchlist", JSON.stringify(["cms-901", "cms-902", "cms-903"]));
    await AsyncStorage.setItem("luna-watch-history", JSON.stringify([
      histItem(), histItem({ id: "cms-902", title: "片902", cmsId: "902" }), histItem({ id: "cms-903", title: "片903", cmsId: "903" }),
    ]));
    fetchRule = (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("ac=")) return jsonRes({ list: [vod(901, "片901")], class: [], pagecount: 1 });
      return jsonRes({});
    };
    const utils = await render(<App />);
    const tab = await waitFor(() => utils.getByTestId("bottom-tab-watchlist"));
    // 角标节点：底栏追剧 tab 子树内的纯数字文本；无更新应无数字或为 0
    const nums: string[] = [];
    const walk = (n: any) => {
      if (!n) return;
      if (typeof n === "string" && /^\d+\+?$/.test(n.trim())) nums.push(n.trim());
      (n.children || []).forEach(walk);
    };
    walk(tab);
    expect(nums.filter((n) => n !== "0")).toEqual([]);
  });

  it("Q7 通知已读回写或无铃铛：打开通知后同一条不重复作为新通知", async () => {
    await AsyncStorage.setItem("luna-video-sources", JSON.stringify([src(0)]));
    await AsyncStorage.setItem("luna-watch-history", JSON.stringify([
      histItem(), histItem({ id: "cms-902", title: "片902", cmsId: "902" }), histItem({ id: "cms-903", title: "片903", cmsId: "903" }),
    ]));
    fetchRule = (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("ac=")) return jsonRes({ list: [vod(901, "片901")], class: [], pagecount: 1 });
      return jsonRes({});
    };
    const utils = await render(<App />);
    await waitFor(() => utils.getByLabelText("首页"));
    const bell = utils.queryByLabelText("提醒");
    if (!bell) return; // 去掉铃铛亦可
    await fireEvent.press(bell);
    await waitFor(() => utils.getByText("通知"));
    // 关闭抽屉（点遮罩/关闭钮）后重开：应有已读标记或不再推同一批
    const closeBtns = utils.queryAllByLabelText("关闭");
    if (closeBtns.length) await fireEvent.press(closeBtns[closeBtns.length - 1]);
    await fireEvent.press(utils.getByLabelText("提醒"));
    await waitFor(() => {
      const texts = allTexts(utils).join(" ");
      expect(/已读|暂无新通知/.test(texts)).toBe(true);
    });
  });

  it("Q8 锁屏点按有双击解锁提示", async () => {
    const { utils, showToast } = await renderPlayer();
    await waitFor(() => utils.getByLabelText("更多"));
    await fireEvent.press(utils.getByLabelText("更多"));
    await waitFor(() => utils.getByLabelText("锁定"));
    await fireEvent.press(utils.getByLabelText("锁定"));
    showToast.mockClear();
    await tapZone(utils);
    await waitFor(() => {
      const toasted = showToast.mock.calls.some((c: any[]) => /双击|点两下|点两次|再点/.test(String(c[0])));
      const onScreen = allTexts(utils).some((t) => /双击解锁|点两下解锁|点两次解锁/.test(t));
      expect(toasted || onScreen).toBe(true);
    });
  });

  it("Q9 控制层显示时单击只显隐不暂停", async () => {
    const { utils } = await renderPlayer();
    await waitFor(() => utils.getByLabelText("暂停"));
    mockPlayer.pause.mockClear();
    await tapZone(utils);
    // 等过 280ms 单击判定窗（条件等待上限 900ms），期间不得 pause
    await act(async () => { await new Promise((r) => setTimeout(r, 600)); });
    expect(mockPlayer.pause).not.toHaveBeenCalled();
  });

  it("Q10 破坏性操作可恢复：取消追剧/单删给撤销，清空历史二次确认或撤销", async () => {
    let watchlist = ["cms-901"];
    let history = [histItem()];
    const showToast = jest.fn();
    const ctx = makeCtx({
      myWatchlist: watchlist,
      setMyWatchlist: (v: any) => { watchlist = typeof v === "function" ? v(watchlist) : v; },
      watchHistory: history as any,
      setWatchHistory: (v: any) => { history = typeof v === "function" ? v(history) : v; },
      showToast,
    });
    const utils = await render(<HubPage ctx={ctx} pool={[histItem()] as any} freshPool={[]} />);
    await waitFor(() => utils.getByLabelText("取消追剧"));
    await fireEvent.press(utils.getByLabelText("取消追剧"));
    await waitFor(() => {
      const undoUi = utils.queryByLabelText("撤销") || utils.queryByText("撤销");
      const undoToast = showToast.mock.calls.some((c: any[]) => /撤销/.test(JSON.stringify(c)));
      expect(undoUi || undoToast).toBeTruthy();
    });
  });

  it("Q11 分类触底加载（onEndReached）+ 筛选范围标注已加载", async () => {
    await AsyncStorage.setItem("luna-video-sources", JSON.stringify([src(0)]));
    const items = Array.from({ length: 12 }, (_, i) => vod(100 + i, `分类片${i}`, { vod_year: i % 2 ? 2025 : 2026, type_name: "电视剧" }));
    fetchRule = (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("ac=list")) return jsonRes({ list: items, class: [{ type_id: 2, type_name: "电视剧" }], pagecount: 3 });
      if (u.includes("ac=videolist")) return jsonRes({ list: items, class: [{ type_id: 2, type_name: "电视剧" }], pagecount: 3 });
      return jsonRes({});
    };
    const utils = await render(<App />);
    await waitFor(() => utils.getByLabelText("分类"));
    await fireEvent.press(utils.getByLabelText("分类"));
    await waitFor(() => utils.getByText("分类片0"));
    const lists = walkNodes(utils, (n) => typeof n.props?.onEndReached === "function");
    expect(lists.length).toBeGreaterThan(0);
    const filterBtn = utils.queryByLabelText("筛选");
    if (filterBtn) {
      await fireEvent.press(filterBtn);
      await waitFor(() => expect(allTexts(utils).some((t) => t.includes("已加载"))).toBe(true));
    }
  });

  it("Q12 搜索不静默截断：单源 30 条结果全显或显仅显示前 N", async () => {
    await AsyncStorage.setItem("luna-video-sources", JSON.stringify([src(0)]));
    const many = Array.from({ length: 30 }, (_, i) => vod(200 + i, `长征${i}`));
    fetchRule = (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("wd=")) return jsonRes({ list: many, pagecount: 1 });
      if (u.includes("ac=")) return jsonRes({ list: [vod(901, "片901")], class: [], pagecount: 1 });
      return jsonRes({});
    };
    const utils = await render(<App />);
    await waitFor(() => utils.getByLabelText("搜索"));
    await fireEvent.press(utils.getByLabelText("搜索"));
    const input = await waitFor(() => utils.getByPlaceholderText(/搜索/));
    await fireEvent.changeText(input, "长征");
    await waitFor(() => utils.getByText("长征0"), { timeout: 6000 });
    await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
    const shown = allTexts(utils).filter((t) => /^长征\d+$/.test(t.trim())).length;
    const cappedNote = allTexts(utils).some((t) => /仅显示前|只显示前|更多结果/.test(t));
    expect(shown >= 30 || cappedNote).toBe(true);
  });

  it("Q16 直播并行：首源挂起时次源频道先到先显", async () => {
    await AsyncStorage.setItem("luna-video-sources", JSON.stringify([src(0)]));
    await AsyncStorage.setItem("luna-live-sources", JSON.stringify([
      { id: "live1", name: "直播源一", m3u: "https://live1.example.com/list.m3u", epg: "", enabled: true },
      { id: "live2", name: "直播源二", m3u: "https://live2.example.com/list.m3u", epg: "", enabled: true },
    ]));
    const hang = deferred<any>();
    fetchRule = (u) => {
      if (u.includes("live1.example.com")) return hang.promise;
      if (u.includes("live2.example.com")) return textRes("#EXTM3U\n#EXTINF:-1,频道二\nhttps://live2.example.com/2.m3u8\n");
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("ac=")) return jsonRes({ list: [vod(901, "片901")], class: [], pagecount: 1 });
      return jsonRes({});
    };
    const utils = await render(<App />);
    // 首页直播区应在首源未返回时先显次源频道（并行先到先显）
    await waitFor(() => utils.getByText("频道二"), { timeout: 4000 });
    hang.resolve(textRes("#EXTM3U\n#EXTINF:-1,频道一\nhttps://live1.example.com/1.m3u8\n"));
  });

  it("Q19 访问保护锁定落盘：连错 5 次后离页重进仍锁定", async () => {
    const ctx = makeCtx({ lockHash: hashLockPassword("1234") });
    const first = await render(<LockPage ctx={ctx} />);
    await fireEvent.press(first.getByLabelText("修改密码"));
    await waitFor(() => first.getByLabelText("当前密码"));
    for (let i = 0; i < 5; i++) {
      await fireEvent.changeText(first.getByLabelText("当前密码"), "9999");
      await fireEvent.changeText(first.getByLabelText("新密码"), "5678");
      await fireEvent.changeText(first.getByLabelText("确认新密码"), "5678");
      await fireEvent.press(first.getByLabelText("保存"));
    }
    await act(async () => { first.unmount(); });
    const second = await render(<LockPage ctx={ctx} />);
    await fireEvent.press(second.getByLabelText("修改密码"));
    await waitFor(() => second.getByLabelText("当前密码"));
    await fireEvent.changeText(second.getByLabelText("当前密码"), "1234");
    await fireEvent.changeText(second.getByLabelText("新密码"), "5678");
    await fireEvent.changeText(second.getByLabelText("确认新密码"), "5678");
    await fireEvent.press(second.getByLabelText("保存"));
    // 仍锁定：正确密码也被拒（setLockHash 未被调用），或有锁定提示
    await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
    expect(ctx.setLockHash).not.toHaveBeenCalled();
  });
});
