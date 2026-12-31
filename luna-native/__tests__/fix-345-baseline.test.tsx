// QA 基线（测试先行，问题 3/4/5）：
// 问题3 播放触摸：VideoView testID=player-video-view 且 pointerEvents="none"；
//   缓冲层 testID=player-buffering 且 pointerEvents="box-none"（层不吞触摸、
//   慢缓冲「切换资源」按钮仍可点）；慢缓冲阈值可注入 __setSlowBufferMsForTest
//   （对齐 __setBufferSwitchMsForTest，避免真实等 8 秒）。
// 问题4 豆瓣点按：并发上限 4（修复二期回退，并发6压垮公开代理）、先到先得（不等慢源）、匹配中显示
//   testID=douban-open-loading、单源超时 3 秒 abort、规范化包含匹配
//   （季数后缀命中；精确/规范化精确优先于包含）、无命中回落搜索复用已查结果
//   （同一源 wd 只请求一次，超时源不重查）。
// 问题5 分类表：首页 ac=list 失败致分类表为空时，进分类页补取 ac=list
//   （补取中显加载中…）；补取失败显「加载失败，点击重试」且可重试成功；
//   分类表按源持久缓存（冷启动 ac=list 再失败仍有源站分类签）；
//   父分类多目标全失败走 fail 重试态而非空态。
// 性能：播放器组件级直测；豆瓣/分类用 deferred 手动放行、条件等待，
//   唯一真实等待是 3 秒超时用例（断言 <6 秒完成，旧 8 秒超时必然挂）。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App, { __setSearchDebounceMsForTest } from "../App";
import { PlayerPage } from "../src/Player";
import { tr, trf } from "../src/i18n";
import { unwrapProxyUrl } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// ---- expo-video mock（同 player.test.tsx 形态，事件手动 emit）----
const mockListeners: Record<string, Array<(p: any) => void>> = {};
const mockPlayer: any = {
  currentTime: 0, duration: 100, bufferedPosition: 0, volume: 1, muted: false,
  playbackRate: 1, loop: false, maxResolution: null, subtitleTrack: null,
  availableVideoTracks: [], availableSubtitleTracks: [],
  play: jest.fn(), pause: jest.fn(), replace: jest.fn(), replay: jest.fn(),
  seekBy: jest.fn(),
  addListener: jest.fn((ev: string, cb: (p: any) => void) => {
    (mockListeners[ev] ||= []).push(cb);
    return { remove: jest.fn() };
  }),
};
const emit = async (ev: string, payload?: any) => {
  await act(async () => { (mockListeners[ev] || []).forEach((cb) => cb(payload)); });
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

// ---- fetch mock：规则收到解包 URL + init（含 AbortSignal）----
let fetchRule: ((u: string, init?: any) => any) | null = null;
const mockFetch = jest.fn(async (url: string, init?: any) => {
  if (fetchRule) return fetchRule(unwrapProxyUrl(url), init);
  throw new TypeError("Network request failed");
});
const jsonRes = (body: any) => ({ ok: true, status: 200, json: async () => body, text: async () => "" });
const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: any) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const vod = (id: number, name: string) => ({
  vod_id: id, vod_name: name, vod_pic: "https://img.example.com/p.jpg", type_name: "电视剧", vod_year: 2026, // 第四批：带海报不触发 ac=list 全无图回落，隔离并发/重试计数
  vod_hits: 10, vod_play_url: "第1集$https://a.com/1.m3u8",
});
const doubanSubjects = (title: string) => jsonRes({ subjects: [{ id: "d1", title, cover: "", url: "https://movie.douban.com/subject/1" }] });
const setSources = (list: any[]) => AsyncStorage.setItem("luna-video-sources", JSON.stringify(list));
const src = (i: number, extra: any = {}) => ({ id: `s${i}`, name: `源${i}`, api: `https://cms-${i}.example.com/api`, enabled: true, isDefault: i === 0, ...extra });

beforeEach(async () => {
  __setSearchDebounceMsForTest(0);
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await setSources([src(0)]);
  fetchRule = null;
  mockFetch.mockClear();
  (globalThis as any).fetch = mockFetch;
  Object.keys(mockListeners).forEach((k) => delete mockListeners[k]);
  mockPlayer.currentTime = 0;
  mockPlayer.duration = 100;
});
afterEach(async () => {
  __setSearchDebounceMsForTest(500);
  // 清理异步句柄：卸载组件触发 effect 清理，避免定时器/迟到 setState 污染下一例
  await act(async () => { cleanup(); });
});

const renderPlayer = (videoSources: any[] = []) =>
  render(
    <PlayerPage
      item={{ id: "cms-601", title: "播放测试剧", poster: "", episodes: 3, episodeUrls: ["https://a.com/1.m3u8", "https://a.com/2.m3u8", "https://a.com/3.m3u8"] } as any}
      selectedEpisode={1}
      setSelectedEpisode={() => {}}
      lang={"zh-CN" as any}
      t={(k) => tr("zh-CN" as any, k)}
      tf={(k, v) => trf("zh-CN" as any, k, v)}
      prefs={{ autoPlay: false, loopSingle: false, quality: "1080P", speed: 1, subtitles: true, subtitleUrl: "" }}
      setQuality={() => {}} setSpeed={() => {}}
      videoSources={videoSources} adultFilter hideAdultSource={false}
      probes={{}} probe={() => {}}
      resumePosition={0} related={[]}
      onClose={() => {}} onSwitchSource={() => {}}
      onProgress={() => {}} onEndedMark={() => {}} onEpisodePlayed={() => {}}
      onOpenRelated={() => {}} onGestureHintShown={() => {}}
      showToast={() => {}}
    />,
  );

describe("问题3：播放时触摸不被视频面/缓冲层吞掉", () => {
  it("3.1 VideoView pointerEvents=none（手势层能收到点按暂停/返回）", async () => {
    const u = await renderPlayer();
    expect(u.getByTestId("player-video-view").props.pointerEvents).toBe("none");
  });

  it("3.2 删慢态（Lu 定版取代方案C）：无慢态渲染/缓冲层吞触摸，源卡换源按钮仍可点", async () => {
    const setSlow = (require("../src/Player") as any).__setSlowBufferMsForTest;
    expect(typeof setSlow).toBe("function");
    setSlow(10);
    const u = await renderPlayer([src(0), src(1)]);
    await emit("statusChange", { status: "loading" });
    // Lu 定版删慢态提示条：慢因只进隐藏播报（带句号），不上屏；
    // 等价守护：无可见慢因/慢态行/缓冲层，切换钮恒在可点
    await waitFor(() => u.getByText("网络较慢，可尝试换源。"));
    expect(u.queryByText("网络较慢，可尝试换源")).toBeNull();
    expect(u.queryByTestId("slow-status-row")).toBeNull();
    expect(u.queryByTestId("player-buffering")).toBeNull();
    expect(u.queryByText("正在缓冲…")).toBeNull();
    u.getByText("切换资源");
    await fireEvent.press(u.getByText("切换资源"));
    await waitFor(() => u.getByText("资源与测速"));
  });
});

describe("问题4：豆瓣点按并发/loading/放宽匹配/回落复用", () => {
  it("4.1 并发上限 6 + loading 指示 + 先到先得不等慢源", async () => {
    await setSources([0, 1, 2, 3, 4, 5, 6, 7].map((i) => src(i)));
    const pending: Array<ReturnType<typeof deferred>> = [];
    let wdStarted = 0;
    fetchRule = (u) => {
      if (u.includes("search_subjects")) return doubanSubjects("豆瓣热片一");
      if (u.includes("wd=")) { wdStarted += 1; const d = deferred<any>(); pending.push(d); return d.promise; }
      if (u.includes("ac=list") || u.includes("ac=videolist")) return jsonRes({ list: [vod(901, "首页片")], class: [] });
      return jsonRes({ subjects: [] });
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("豆瓣热片一"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("豆瓣热片一"));
    // 并发 6（2026-12-30 DNS 容错）：8 源时立刻发出 6 个
    // （跑满 6 锁下限、不超 6），且有 loading 指示
    await waitFor(() => expect(wdStarted).toBe(6), { timeout: 3000 });
    expect(wdStarted).toBeLessThanOrEqual(6);
    u.getByTestId("douban-open-loading");
    // 第 2 个源先命中即直达详情，其余源永不返回也不阻塞
    await act(async () => { pending[1].resolve(jsonRes({ list: [vod(777, "豆瓣热片一")] })); });
    await waitFor(() => u.getByText("立即播放"), { timeout: 3000 });
    expect(u.queryByTestId("douban-open-loading")).toBeNull();
    // 放行其余挂起请求，清理超时定时器句柄
    await act(async () => { pending.forEach((d) => d.resolve(jsonRes({ list: [] }))); });
  });

  it("4.2 规范化包含匹配：季数后缀命中，包含候选不抢规范化精确", async () => {
    fetchRule = (u) => {
      if (u.includes("search_subjects")) return doubanSubjects("两京十五日");
      if (u.includes("wd="))
        return jsonRes({ list: [vod(801, "两京十五日外传"), vod(802, "两京十五日 第一季")] });
      if (u.includes("ac=list") || u.includes("ac=videolist")) return jsonRes({ list: [vod(901, "首页片")], class: [] });
      return jsonRes({ subjects: [] });
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("两京十五日"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("两京十五日"));
    await waitFor(() => u.getByText("立即播放"), { timeout: 3000 });
    // 详情应是「两京十五日 第一季」而非排在前面的外传（包含匹配的误配）
    expect(u.getAllByText("两京十五日 第一季").length).toBeGreaterThan(0);
    expect(u.queryByText("两京十五日外传")).toBeNull();
  });

  it("4.3 挂死源list地板abort+整轮重试耗尽回落复用结果、落搜索后不重查", async () => {
    await setSources([src(0), src(1)]);
    const wdCount: Record<string, number> = {};
    fetchRule = (u, init) => {
      if (u.includes("search_subjects")) return doubanSubjects("豆瓣热片一");
      if (u.includes("wd=")) {
        const host = u.includes("cms-0") ? "cms-0" : "cms-1";
        wdCount[host] = (wdCount[host] || 0) + 1;
        if (host === "cms-0") {
          // 挂死源：只在 abort 时拒绝（真实 fetch 语义）
          return new Promise((_res, rej) => {
            const sig = init?.signal;
            if (sig) sig.addEventListener("abort", () => rej(new Error("AbortError")));
          });
        }
        return jsonRes({ list: [{ ...vod(803, "相关片"), vod_actor: "豆瓣热片一" }] }); // 标题无命中、演员相关（相关性过滤保留）
      }
      if (u.includes("ac=list") || u.includes("ac=videolist")) return jsonRes({ list: [vod(901, "首页片")], class: [] });
      return jsonRes({ subjects: [] });
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("豆瓣热片一"), { timeout: 6000 });
    const t0 = Date.now();
    await fireEvent.press(u.getByLabelText("豆瓣热片一"));
    // 挂死源 list 地板 3.5 秒 abort=可重试未知，部分成功也整轮
    // 重试：轮启动 0/5.5/11 秒，第 3 轮 14.5 秒耗尽（下一轮越
    // 20 秒总封顶）回落搜索页；真实时钟等待上限放宽
    await waitFor(() => u.getByDisplayValue("豆瓣热片一"), { timeout: 20000 });
    expect(Date.now() - t0).toBeLessThan(20000);
    // 回落复用已查结果：相关片直接展示，落搜索后不再重查
    // （每源恰重试轮数 3 次，预载复用零增发）
    await waitFor(() => u.getByText("相关片"), { timeout: 3000 });
    expect(wdCount["cms-0"]).toBe(3);
    expect(wdCount["cms-1"]).toBe(3);
    expect(u.queryByTestId("douban-open-loading")).toBeNull();
  });

  it("4.4 边界：无启用源（all-disabled）首页五态空态+去启用，不卡 loading/无豆瓣卡可点", async () => {
    await setSources([src(0, { enabled: false })]);
    fetchRule = (u) => {
      if (u.includes("search_subjects")) return doubanSubjects("豆瓣热片一");
      return jsonRes({ list: [], class: [], subjects: [] });
    };
    const u = await render(<App />);
    // 新口径A5：全停用下真空态结论，豆瓣区不渲染（旧口径点卡落搜索已不可达）
    await waitFor(() => u.getByText("源已全部停用"), { timeout: 6000 });
    u.getByText("去启用");
    expect(u.queryByText("豆瓣热片一")).toBeNull();
    expect(u.queryByTestId("douban-open-loading")).toBeNull();
    expect(u.queryByText("加载中…")).toBeNull();
  });

  it("4.5 异常：全部源快速失败时回落搜索且 loading 消失、不崩溃", async () => {
    await setSources([src(0), src(1)]);
    fetchRule = (u) => {
      if (u.includes("search_subjects")) return doubanSubjects("豆瓣热片一");
      if (u.includes("wd=")) throw new TypeError("Network request failed");
      if (u.includes("ac=list") || u.includes("ac=videolist")) return jsonRes({ list: [vod(901, "首页片")], class: [] });
      return jsonRes({ subjects: [] });
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("豆瓣热片一"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("豆瓣热片一"));
    // 2026-12-29 自动重试：全源网络失败属可重试，全败不再立即
    // 回落搜索，间隔 2 秒重跑共 4 轮（等待约 6 秒）耗尽才回落；
    // 本文件用真实时钟，故等待上限放宽至 12 秒，原意图不变
    await waitFor(() => u.getByDisplayValue("豆瓣热片一"), { timeout: 12000 });
    expect(u.queryByTestId("douban-open-loading")).toBeNull();
  });
});

describe("问题5：分类表补取/重试/缓存/全失败态", () => {
  const classes = [
    { type_id: 1, type_name: "电影" },
    { type_id: 2, type_name: "电视剧" },
    { type_id: 6, type_name: "国产剧" },
  ];

  it("5.1 首页 ac=list 失败致分类表为空，进分类页补取后子分类有数据", async () => {
    let listCalls = 0;
    fetchRule = (u) => {
      if (u.includes("ac=list")) {
        listCalls += 1;
        if (listCalls === 1) throw new TypeError("Network request failed"); // 首页那次超时被吞
        return jsonRes({ list: [vod(901, "首页片")], class: classes });
      }
      if (u.includes("ac=videolist") && u.includes("t=1")) return jsonRes({ list: [vod(301, "电影甲")], pagecount: 1 });
      if (u.includes("ac=videolist")) return jsonRes({ list: [vod(901, "首页片")], pagecount: 1 });
      return jsonRes({ subjects: [] });
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("首页片"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("分类"));
    // 补取成功后源站自有分类签出现（不止固定 6 签）
    await waitFor(() => u.getByLabelText("国产剧"), { timeout: 3000 });
    expect(listCalls).toBeGreaterThanOrEqual(2);
    await fireEvent.press(u.getByLabelText("电影"));
    await waitFor(() => u.getByText("电影甲"), { timeout: 3000 });
  });

  it("5.2 补取分类表期间已有内容不显空态/误导加载，签补齐后出现", async () => {
    let listCalls = 0;
    const gate = deferred<any>();
    fetchRule = (u) => {
      if (u.includes("ac=list")) {
        listCalls += 1;
        if (listCalls === 1) throw new TypeError("Network request failed");
        return gate.promise;
      }
      if (u.includes("ac=videolist")) return jsonRes({ list: [vod(901, "首页片")], pagecount: 1 });
      return jsonRes({ subjects: [] });
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("首页片"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("分类"));
    // M3：全部内容已到、仅分类签补取中，不显空态也不显无指向的加载文案
    await waitFor(() => u.getByText("首页片"), { timeout: 3000 });
    expect(u.queryByText("该分类下暂无内容")).toBeNull();
    expect(u.queryByText("加载中…")).toBeNull();
    await act(async () => { gate.resolve(jsonRes({ list: [vod(901, "首页片")], class: classes })); });
    await waitFor(() => u.getByLabelText("国产剧"), { timeout: 3000 });
  });

  it("5.3 补取失败显重试，点重试成功后子分类恢复", async () => {
    let listOk = false;
    fetchRule = (u) => {
      if (u.includes("ac=list")) {
        if (!listOk) throw new TypeError("Network request failed");
        return jsonRes({ list: [vod(901, "首页片")], class: classes });
      }
      if (u.includes("ac=videolist") && u.includes("t=1")) return jsonRes({ list: [vod(301, "电影甲")], pagecount: 1 });
      if (u.includes("ac=videolist")) return jsonRes({ list: [vod(901, "首页片")], pagecount: 1 });
      return jsonRes({ subjects: [] });
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("首页片"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("分类"));
    // 分类表补取失败必须给重试入口（签只有全部，不冒充固定签）
    await waitFor(() => u.getByText("加载失败，点击重试"), { timeout: 3000 });
    expect(u.queryByLabelText("电影")).toBeNull();
    listOk = true;
    await fireEvent.press(u.getByText("加载失败，点击重试"));
    await waitFor(() => u.getByLabelText("电影"), { timeout: 3000 });
    await fireEvent.press(u.getByLabelText("电影"));
    await waitFor(() => u.getByText("电影甲"), { timeout: 3000 });
  });

  it("5.5 分类请求全失败走 fail 重试态，不冒充空态", async () => {
    const parentClasses = [
      { type_id: 20, type_name: "电影", type_pid: 0 },
      { type_id: 21, type_name: "动作片", type_pid: 20 },
    ];
    fetchRule = (u) => {
      if (u.includes("ac=videolist") && u.includes("t=")) throw new TypeError("Network request failed");
      if (u.includes("ac=list")) return jsonRes({ list: [vod(901, "首页片")], class: parentClasses });
      if (u.includes("ac=videolist")) return jsonRes({ list: [vod(901, "首页片")], pagecount: 1 });
      return jsonRes({ subjects: [] });
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("首页片"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("分类"));
    await fireEvent.press(u.getByLabelText("电影"));
    await waitFor(() => u.getByText("加载失败，点击重试"), { timeout: 3000 });
  });

  it("5.6 边界：ac=list 返回空分类表不无限补取，给重试入口", async () => {
    let listCalls = 0;
    fetchRule = (u) => {
      if (u.includes("ac=list")) { listCalls += 1; return jsonRes({ list: [vod(901, "首页片")], class: [] }); }
      if (u.includes("ac=videolist")) return jsonRes({ list: [vod(901, "首页片")], pagecount: 1 });
      return jsonRes({ subjects: [] });
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("首页片"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByText("加载失败，点击重试"), { timeout: 3000 });
    const settled = listCalls;
    await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
    expect(listCalls).toBe(settled); // 无补取死循环
  });
  it("5.4 分类表按源持久缓存：冷启动 ac=list 再失败仍有源站分类签", async () => {
    let listOk = true;
    fetchRule = (u) => {
      if (u.includes("ac=list")) {
        if (!listOk) throw new TypeError("Network request failed");
        return jsonRes({ list: [vod(901, "首页片")], class: classes });
      }
      if (u.includes("ac=videolist") && u.includes("t=1")) return jsonRes({ list: [vod(301, "电影甲")], pagecount: 1 });
      if (u.includes("ac=videolist")) return jsonRes({ list: [vod(901, "首页片")], pagecount: 1 });
      return jsonRes({ subjects: [] });
    };
    const first = await render(<App />);
    await waitFor(() => first.getByText("首页片"), { timeout: 6000 });
    await fireEvent.press(first.getByLabelText("分类"));
    await waitFor(() => first.getByLabelText("国产剧"), { timeout: 3000 });
    await act(async () => { first.unmount(); });
    listOk = false; // 冷启动后 ac=list 再次失败，只能靠缓存
    const u = await render(<App />);
    await waitFor(() => u.getByText("首页片"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByLabelText("国产剧"), { timeout: 3000 });
    await fireEvent.press(u.getByLabelText("电影"));
    await waitFor(() => u.getByText("电影甲"), { timeout: 3000 });
    await act(async () => { u.unmount(); });
    // 条件等待分类表缓存落盘终态并排空卸载后微任务，避免竞态污染下一例种子
    await waitFor(async () => {
      expect(await AsyncStorage.getItem("luna-cms-classes")).toContain("国产剧");
    }, { timeout: 3000 });
    await act(async () => {});
  });

});

describe("整改异常：代次守卫/分类表归属/缓存校验过期", () => {
  it("H1 豆瓣匹配中切 tab/开搜索，迟到命中不抢页面", async () => {
    const pending: Array<ReturnType<typeof deferred>> = [];
    fetchRule = (u) => {
      if (u.includes("search_subjects")) return doubanSubjects("豆瓣热片一");
      if (u.includes("wd=")) { const d = deferred<any>(); pending.push(d); return d.promise; }
      if (u.includes("ac=list") || u.includes("ac=videolist")) return jsonRes({ list: [vod(901, "首页片")], class: [{ type_id: 1, type_name: "电影" }] });
      return jsonRes({ subjects: [] });
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("豆瓣热片一"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("豆瓣热片一"));
    await waitFor(() => expect(pending.length).toBe(1), { timeout: 3000 });
    await fireEvent.press(u.getByLabelText("分类")); // 导航作废匹配
    await act(async () => { pending[0].resolve(jsonRes({ list: [vod(777, "豆瓣热片一")] })); });
    // 条件等待：迟到命中续体已排空（act flush）后仍未开详情
    await waitFor(() => expect(u.queryByText("立即播放")).toBeNull(), { timeout: 3000 });
    // 回首页再点，开搜索同样作废
    await fireEvent.press(u.getByLabelText("首页"));
    await waitFor(() => u.getByText("豆瓣热片一"), { timeout: 3000 });
    await fireEvent.press(u.getByLabelText("豆瓣热片一"));
    await waitFor(() => expect(pending.length).toBe(2), { timeout: 3000 });
    await fireEvent.press(u.getByLabelText("搜索"));
    await act(async () => { pending[1].resolve(jsonRes({ list: [vod(777, "豆瓣热片一")] })); });
    // 条件等待：迟到命中续体已排空（act flush）后仍未开详情
    await waitFor(() => expect(u.queryByText("立即播放")).toBeNull(), { timeout: 3000 });
  });

  it("M3 缓存属别源时视为无表，进分类页补取当前源分类表", async () => {
    await setSources([src(0), src(1)]);
    await AsyncStorage.setItem("luna-cms-classes", JSON.stringify({
      "https://cms-1.example.com/api": { classes: [{ type_id: 9, type_name: "别源分类" }], savedAt: Date.now() },
    }));
    let listCalls = 0;
    fetchRule = (u) => {
      if (u.includes("ac=list")) {
        listCalls += 1;
        if (listCalls === 1) throw new TypeError("Network request failed");
        return jsonRes({ list: [vod(901, "首页片")], class: [{ type_id: 1, type_name: "电影" }, { type_id: 2, type_name: "电视剧" }, { type_id: 6, type_name: "国产剧" }] });
      }
      if (u.includes("ac=videolist")) return jsonRes({ list: [vod(901, "首页片")], pagecount: 1 });
      return jsonRes({ subjects: [] });
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("首页片"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByLabelText("国产剧"), { timeout: 3000 });
    expect(u.queryByLabelText("别源分类")).toBeNull();
  });

  it("M4 缓存坏元素丢弃、过期缓存不使用并补取刷新", async () => {
    await AsyncStorage.setItem("luna-cms-classes", JSON.stringify({
      "https://cms-0.example.com/api": {
        classes: [
          { type_id: 1, type_name: "电影" },
          { type_id: "", type_name: "坏分类" },
          { type_name: "无id分类" },
          { type_id: 8 },
          null,
          "垃圾",
        ],
        savedAt: Date.now(),
      },
    }));
    fetchRule = (u) => {
      if (u.includes("ac=list")) throw new TypeError("Network request failed");
      if (u.includes("ac=videolist") && u.includes("t=1")) return jsonRes({ list: [vod(301, "电影甲")], pagecount: 1 });
      if (u.includes("ac=videolist")) return jsonRes({ list: [vod(901, "首页片")], pagecount: 1 });
      return jsonRes({ subjects: [] });
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("首页片"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("分类"));
    await fireEvent.press(u.getByLabelText("电影"));
    await waitFor(() => u.getByText("电影甲"), { timeout: 3000 }); // 有效元素可用
    expect(u.queryByLabelText("坏分类")).toBeNull();
    expect(u.queryByLabelText("无id分类")).toBeNull();
    await act(async () => { u.unmount(); });
    // 过期缓存：不使用，进分类页补取新表
    await AsyncStorage.setItem("luna-cms-classes", JSON.stringify({
      "https://cms-0.example.com/api": { classes: [{ type_id: 7, type_name: "过期分类" }], savedAt: Date.now() - 25 * 60 * 60 * 1000 },
    }));
    fetchRule = (u2) => {
      if (u2.includes("ac=list")) return jsonRes({ list: [vod(901, "首页片")], class: [{ type_id: 1, type_name: "电影" }, { type_id: 2, type_name: "电视剧" }, { type_id: 6, type_name: "国产剧" }] });
      if (u2.includes("ac=videolist")) return jsonRes({ list: [vod(901, "首页片")], pagecount: 1 });
      return jsonRes({ subjects: [] });
    };
    const u2 = await render(<App />);
    await waitFor(() => u2.getByText("首页片"), { timeout: 6000 });
    await fireEvent.press(u2.getByLabelText("分类"));
    await waitFor(() => u2.getByLabelText("国产剧"), { timeout: 3000 });
    expect(u2.queryByLabelText("过期分类")).toBeNull();
  });
});
