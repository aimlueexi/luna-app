// QA 第二轮整改用例（2026-12-26，只改测试不改业务代码，修前红）。
// 审查 N1 迟到窗口全落定无精确：4 秒无包含进仅精确迟到窗口后，
//   在途任务全部落定且无精确命中时须立即落搜索，不得等满 8 秒
//   封顶定时器；迟到包含仍丢弃（不进详情），落搜索同样立即。
// 审查 N2 切源池/摘要新鲜度：App 自动切源池排序按探活
//   streamMs（缺失 ms 兜底）而非总 ms，且只认新鲜 ok（陈旧
//   ok 不参与排序、回落健康序）；Detail 测速摘要（N 个源·最快
//   ms）只统计新鲜 ok，陈旧不计入个数与最快值。
// 审查 N3 probedAt 未来时间不算新鲜：未来时刻（哪怕只未来
//   60 秒）的 ok 不作数——fastestOtherSource 跳过、Player 门控
//   不被未来慢候选延期、Detail 摘要不统计。
// UI M1 竖屏缓冲 pill 不压底栏：390 竖屏 16:9 视频区高 219，
//   底栏（进度 36+控件 44+底垫 6=86）顶约 133；缓冲 pill
//   （含慢缓冲行）底边须 <=133（或整 pill 落在视频区下方），
//   底栏本身保留在场（不靠藏底栏过关）。
// UI M2 继续骨架靠上对齐真卡+2 副行+露边：内构 justifyContent
//   靠上（真卡 continueIn 顶对齐，非 flex-end 底对齐）、标题+
//   2 条副行+进度+按钮共 >=5 占位块；横排第二张骨架卡露边
//   （同宽 85%、gap12、左垫 16，第二卡左缘约 360<390 可见）。
// UI M3 浅色骨架对比/shimmer 强度：浅色下封面底 vs 页底对比
//   >=1.20、灰条 vs 封面 >=1.35（对齐深色现行 1.29/1.41 量级，
//   边框达标亦可）、shimmer 高光合成色 vs 封面 >=1.06
//   （现行白 0.08 压浅封面仅 1.02，等于没扫光）。
// UI L1 骨架总高同真卡 208：最新骨架流内总高=208（真卡
//   168+6+16+2+16），shimmer 裁剪 bottom=灰条区高（总高-168），
//   只盖封面不盖灰条。
// UI L2 骨架期不显「已经到底啦」：骨架在场时 feedEnd 不渲染，
//   加载终局后恢复显示（防修复把 feedEnd 永久删掉）。
// UI L7 慢缓冲切换钮高 >=44：有效高（height/minHeight/上下
//   padding+行高取大）须达 44 触摸标准。
// UI L8 继续骨架分页圆点占位：继续骨架期 continue-dots 在场
//   （>=2 点、点 6 高/选中 14 宽、容器 marginTop10 同真卡），
//   填充后不跳高。
// 性能/CI：deferred gate + 假时钟推进真实阈值，条件等待，
// 无固定真实 sleep（水合未知期品牌门为真实 3 秒封顶，沿用
// delete-bottom-pause W1/U5 既有手法）。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Dimensions, StyleSheet } from "react-native";
import App, { __setDoubanDeadlineMsForTest, __setSearchDebounceMsForTest } from "../App";
import { setProxyBases } from "../src/data";
import { DetailPage } from "../src/Detail";
import { fastestOtherSource } from "../src/probe";
import {
  PlayerPage,
  __setBufferSwitchMsForTest,
  __setFirstFrameSwitchMsForTest,
  __setSlowBufferMsForTest,
} from "../src/Player";
import { resolveLang, tr, trf } from "../src/i18n";
import { unwrapProxyUrl } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// ---- expo-video mock（同 review-remediation）----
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
const emit = async (ev: string, payload?: any) => {
  await act(async () => {
    (mockListeners[ev] || []).forEach((cb) => cb(payload));
  });
};

const res = (body: any, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
});
const textRes = (text: string, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => ({}),
  text: async () => text,
});
let vodSeq = 9000;
const vod = (name: string, extra: any = {}) => ({
  vod_id: extra.vod_id ?? ++vodSeq, vod_name: name, vod_pic: "",
  type_name: "电视剧", vod_year: 2024, vod_hits: 10,
  vod_play_url: "第1集$https://a.com/1.m3u8", ...extra,
});
const related = (wd: string) => vod(`无关条目${++vodSeq}`, { vod_actor: wd });
const api = (n: number) => `https://s${n}.example.com/api`;
const src = (n: number, extra: any = {}) => ({ id: `s${n}`, name: `源${n}`, api: api(n), enabled: true, ...extra });
const fastHealth = (ns: number[]) =>
  Object.fromEntries(ns.map((n) => [api(n), { fails: 0, lastMs: n * 100, lastOkAt: Date.now() }]));
const ORIG = "家族计划 第二季";
const STRIP = "家族计划";

let requested: string[] = [];
let rule: (u: string, init?: any) => any = () => res({ list: [], class: [] });
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: any) => void;
  const promise = new Promise<T>((r, j) => { resolve = r; reject = j; });
  return { promise, resolve, reject };
}
type Gate = ReturnType<typeof deferred<any>> & { key: string; done: boolean };
const gates: Gate[] = [];
const gate = (key: string) => {
  const g = deferred<any>() as Gate;
  g.key = key;
  g.done = false;
  gates.push(g);
  return g.promise;
};
const resolveGate = (g: Gate, v: any) => { if (!g.done) { g.done = true; g.resolve(v); } };
const mockFetch = jest.fn(async (url: string, init?: any) => {
  const u = unwrapProxyUrl(url);
  requested.push(u);
  return rule(u, init);
});

const origGetItem = AsyncStorage.getItem.bind(AsyncStorage);
async function seed(sources: any[], extra: Record<string, any> = {}) {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-video-sources", JSON.stringify(sources));
  await AsyncStorage.setItem(
    "luna-recommend-settings",
    JSON.stringify({ recommendOn: false, adultFilter: true, hideAdultSource: false }),
  );
  for (const [k, v] of Object.entries(extra)) {
    await AsyncStorage.setItem(k, typeof v === "string" ? v : JSON.stringify(v));
  }
}
const wdOf = (u: string) => decodeURIComponent(/wd=([^&]+)/.exec(u)?.[1] || "");
const wdSourceOf = (u: string) => Number(/s(\d+)\.example/.exec(u)?.[1]);
const gateFor = (n: number, wd: string) =>
  gates.find((g) => !g.done && wdSourceOf(g.key) === n && wdOf(g.key) === wd);
const cmsBase = (latestOk: boolean) => (u: string) => {
  if (u.includes("ids=")) return res({ list: [vod("详情条目")] });
  if (!latestOk) throw new TypeError("Network request failed");
  return res({ list: [vod("首页最新片")], class: [] });
};
const subjects = (title: string, year = 2024) =>
  res({ subjects: [{ id: "d1", title, cover: "", url: "https://movie.douban.com/subject/1", year }] });
async function renderHome(title: string) {
  const u = await render(<App />);
  await waitFor(() => u.getByText(title), { timeout: 6000 });
  return u;
}
const useFake = () =>
  jest.useFakeTimers({
    doNotFake: [
      "requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
      "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime",
    ] as any,
  });
const flushMicrotasks = async (rounds = 10) => {
  for (let i = 0; i < rounds; i++) {
    await act(async () => { await Promise.resolve(); });
  }
};
const advance = async (ms: number) => {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  await flushMicrotasks();
};
// unknown 只读骨架壳定格（同 delete-bottom-pause）：每键 2.5s <
// 品牌门 3s，推进时钟先落 partial；捕获品牌门 3000 回调单独触发
const captureBootGate = () => {
  const timers: Array<{ cb: any; ms: number }> = [];
  const fakeSetTimeout = globalThis.setTimeout;
  (globalThis as any).setTimeout = (cb: any, ms: number, ...args: any[]) => {
    timers.push({ cb, ms });
    return (fakeSetTimeout as any)(cb, ms, ...args);
  };
  return {
    fire: async () => {
      (globalThis as any).setTimeout = fakeSetTimeout;
      const boots = timers.filter((t) => t.ms === 3000);
      expect(boots.length).toBeGreaterThanOrEqual(1);
      await act(async () => { boots.forEach((t) => t.cb()); });
    },
  };
};
const actFire = async (fn: () => any) => { await act(async () => { await fn(); }); };

// ---- 样式/树工具（同 delete-bottom-pause UI 验收）----
const flat = (n: any): any => StyleSheet.flatten(n?.props?.style) || {};
const subtree = (root: any): any[] => {
  const out: any[] = [];
  const walk = (n: any) => {
    if (!n || typeof n !== "object") return;
    out.push(n);
    (n.children || []).forEach(walk);
  };
  walk(root);
  return out;
};
const blocksOf = (skel: any) =>
  subtree(skel)
    .slice(1)
    .filter((n) => {
      const s = flat(n);
      return !!s.backgroundColor && typeof s.height === "number" && s.position !== "absolute";
    });
// 流内总高：封面+灰条+margin/gap/padding 逐层求和（绝对定位
// shimmer 裁剪层不计；根写死高不掩盖流内高度，另行断言）
const flowHeight = (n: any): number => {
  const s = flat(n);
  if (s.position === "absolute") return 0;
  const mt = typeof s.marginTop === "number" ? s.marginTop : 0;
  const mb = typeof s.marginBottom === "number" ? s.marginBottom : 0;
  const kids = (n.children || []).filter((c: any) => c && typeof c === "object");
  if (!kids.length) return (typeof s.height === "number" ? s.height : 0) + mt + mb;
  const gap = typeof s.gap === "number" ? s.gap * Math.max(0, kids.length - 1) : 0;
  const pad =
    (typeof s.paddingTop === "number" ? s.paddingTop : typeof s.padding === "number" ? s.padding : 0) +
    (typeof s.paddingBottom === "number" ? s.paddingBottom : typeof s.padding === "number" ? s.padding : 0);
  return kids.reduce((sum: number, c: any) => sum + flowHeight(c), 0) + gap + pad + mt + mb;
};
// 颜色解析/对比度（hex / rgb / rgba，rgba 按底色合成）
const parseColor = (c: string): [number, number, number, number] | null => {
  if (typeof c !== "string") return null;
  const hex = /^#([0-9a-f]{6})$/i.exec(c.trim());
  if (hex) {
    const h = hex[1];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1];
  }
  const m = /^rgba?\(([^)]+)\)$/.exec(c.trim());
  if (m) {
    const p = m[1].split(",").map((x) => parseFloat(x));
    return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
  }
  return null;
};
const luminance = (rgb: [number, number, number]) => {
  const lin = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
};
const contrast = (a: string, b: string): number => {
  const pa = parseColor(a);
  const pb = parseColor(b);
  if (!pa || !pb) return 0;
  const comp = (fg: [number, number, number, number], bg: [number, number, number, number]): [number, number, number] =>
    [0, 1, 2].map((i) => fg[i] * fg[3] + bg[i] * (1 - fg[3])) as [number, number, number];
  const la = luminance(comp(pa, pb));
  const lb = luminance(comp(pb, pa));
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};

// ---- PlayerPage 组件级渲染（同 review-remediation）----
const renderPlayer = async (opts: { sources?: any[]; probes?: any } = {}) => {
  const sources = opts.sources || [
    { id: "s1", name: "源A", api: "https://cms-a.example.com/api", enabled: true, isDefault: true },
    { id: "s2", name: "源B", api: "https://cms-b.example.com/api", enabled: true },
  ];
  const onAutoSwitch: any = jest.fn();
  const showToast: any = jest.fn();
  const probe: any = jest.fn();
  const item = {
    id: "cms-601", cmsId: "601", title: "播放测试剧", poster: "",
    category: "电视剧", year: "2024", episodes: 3,
    cmsSourceApi: sources[0].api, cmsSourceName: sources[0].name,
    episodeUrls: [1, 2, 3].map((n) => `https://a.com/${n}.m3u8`),
  };
  const utils: any = await render(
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
        setAspect: () => {},
        videoSources: sources,
        adultFilter: true,
        hideAdultSource: false,
        probes: opts.probes || { s2: { status: "ok", ms: 10, streamMs: 10, probedAt: Date.now() } },
        probe,
        resumePosition: 0,
        related: [],
        onClose: () => {},
        onSwitchSource: () => {},
        onAutoSwitch,
        onProgress: () => {},
        onEndedMark: () => {},
        onEpisodePlayed: () => {},
        onOpenRelated: () => {},
        onGestureHintShown: () => {},
        showToast,
      } as any)}
    />,
  );
  await flushMicrotasks();
  return { utils, onAutoSwitch, showToast, probe };
};

beforeEach(() => {
  Dimensions.set({
    window: { width: 390, height: 844, scale: 2, fontScale: 1 },
    screen: { width: 390, height: 844, scale: 2, fontScale: 1 },
  } as any);
  __setSearchDebounceMsForTest(0);
  requested = [];
  gates.length = 0;
  rule = (u) => (u.includes("search_subjects") ? res({ subjects: [] }) : cmsBase(true)(u));
  setProxyBases("", "");
  (globalThis as any).fetch = mockFetch;
  mockFetch.mockClear();
  Object.keys(mockListeners).forEach((k) => delete mockListeners[k]);
  mockPlayer.currentTime = 0;
  mockPlayer.duration = 100;
});
afterEach(async () => {
  (AsyncStorage as any).getItem = origGetItem;
  rule = (u) => (u.includes("search_subjects") ? res({ subjects: [] }) : cmsBase(true)(u));
  for (let i = 0; i < 8; i++) {
    gates.forEach((g) => resolveGate(g, res({ list: [] })));
    await act(async () => {});
    if (gates.every((g) => g.done)) break;
  }
  await act(async () => { cleanup(); });
  jest.clearAllTimers();
  jest.useRealTimers();
  __setSearchDebounceMsForTest(500);
  __setDoubanDeadlineMsForTest(null);
  __setFirstFrameSwitchMsForTest(8000);
  __setBufferSwitchMsForTest(15000);
  __setSlowBufferMsForTest(8000);
  setProxyBases("", "");
});

// ================= N1 迟到窗口全落定无精确立即落搜索 =================
describe("N1 迟到窗口全落定无精确立即落搜索不等8秒", () => {
  const setupLate = async (lateList: (wd: string) => any[]) => {
    await seed([src(1), src(2)], {
      "luna-source-health": fastHealth([1, 2]),
      "luna-recommend-settings": { recommendOn: true, adultFilter: true, hideAdultSource: false },
    });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects(ORIG);
      if (u.includes("wd=")) {
        if (wdSourceOf(u) === 1) return res({ list: [related(wdOf(u))] });
        return gate(u); // 源2挂死保持在途，无包含进迟到窗口
      }
      return cmsBase(false)(u);
    };
    const u = await renderHome(ORIG);
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText(ORIG)));
    await act(async () => {});
    await advance(4000); // 无包含进仅精确迟到窗口（至 8 秒）
    await act(async () => {});
    expect(u.queryByDisplayValue(ORIG)).toBeNull(); // 窗口成立未落搜索（前置）
    const g2 = gateFor(2, STRIP);
    expect(g2).toBeTruthy();
    await act(async () => { resolveGate(g2!, res({ list: lateList(STRIP) })); });
    await act(async () => {});
    await flushMicrotasks();
    return u;
  };

  it("N1a 迟到窗口内最后一源落定无精确：立即落搜索（t≈4s，不等8秒）", async () => {
    const u = await setupLate((wd) => [related(wd)]);
    // 全部任务已落定、无精确无包含：立即落搜索复用结果
    expect(u.queryByDisplayValue(ORIG)).toBeTruthy();
    expect(u.queryByText("立即播放")).toBeNull();
  });

  it("N1b 迟到包含丢弃且全落定：立即落搜索不进详情（不等8秒）", async () => {
    const u = await setupLate(() => [vod("家族计划外传", { vod_year: 2024 })]);
    expect(u.queryByDisplayValue(ORIG)).toBeTruthy(); // 落搜索
    expect(u.queryByText("立即播放")).toBeNull(); // 迟到包含不进详情
  });
});

// ================= N3 probedAt 未来时间不算新鲜 =================
describe("N3 probedAt 未来时间不算新鲜", () => {
  const S = (id: string, extra: any = {}) => ({
    id, name: `源${id}`, api: `https://cms-${id}.example.com/api`, enabled: true, ...extra,
  });

  it("N3a 未来60秒/24小时的ok跳过选新鲜次快；全未来返回null", () => {
    const sources = [S("cur"), S("future"), S("fresh")];
    const probes: any = {
      future: { status: "ok", ms: 10, streamMs: 10, probedAt: Date.now() + 60 * 1000 },
      fresh: { status: "ok", ms: 900, streamMs: 900, probedAt: Date.now() },
    };
    expect(fastestOtherSource(probes, sources as any, sources[0].api)?.src.id).toBe("fresh");
    const allFuture: any = {
      future: { status: "ok", ms: 10, streamMs: 10, probedAt: Date.now() + 24 * 3600 * 1000 },
      fresh: { status: "ok", ms: 900, streamMs: 900, probedAt: Date.now() + 60 * 1000 },
    };
    expect(fastestOtherSource(allFuture, sources as any, sources[0].api)).toBeNull();
  });

  it("N3b Player门控面：仅未来慢候选不延期，8秒维持原阈值切", async () => {
    useFake();
    __setFirstFrameSwitchMsForTest(8000);
    const probes = {
      s2: { status: "ok", ms: 5000, streamMs: 5000, probedAt: Date.now() + 24 * 3600 * 1000 },
    };
    const { onAutoSwitch } = await renderPlayer({ probes });
    await advance(7999);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await advance(1); // 未来候选不作数=无候选信息，原阈值切
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });
});

// ================= N2/N3 Detail 测速摘要新鲜度 =================
describe("N2/N3 Detail测速摘要只统计新鲜ok", () => {
  const renderDetail = async (probes: any) => {
    const sources = [src(1), src(2), src(3), src(4)];
    const item: any = {
      id: "cms-601", cmsId: "601", title: "摘要测试剧", poster: "",
      category: "电视剧", year: "2024", episodes: 3,
      cmsSourceApi: sources[0].api, cmsSourceName: sources[0].name,
    };
    // M1 命中证据夹具：ok 探活须带 hit（标题/年份/集数），无证据不计摘要
    probes = Object.fromEntries(Object.entries(probes).map(([id, pr]: any) => [id,
      pr && pr.status === "ok" && !pr.hit
        ? { ...pr, hit: { title: item.title, year: item.year, episodes: item.episodes, episodeUrls: ["https://a.com/1.m3u8", "https://a.com/2.m3u8", "https://a.com/3.m3u8"] } }
        : pr]));
    return render(
      <DetailPage
        {...({
          item,
          loading: false,
          lang: "zh-CN",
          t: (k: string) => tr("zh-CN" as any, k),
          tf: (k: string, v: any) => trf("zh-CN" as any, k, v),
          histEntry: null,
          myWatchlist: [],
          onToggleWatchlist: () => {},
          videoSources: sources,
          adultFilter: true,
          hideAdultSource: false,
          probes,
          probe: () => {},
          related: [],
          onClose: () => {},
          onPlay: () => {},
          onCastSearch: () => {},
          onSwitchSource: () => {},
          onOpenRelated: () => {},
        } as any)}
      />,
    );
  };
  const STALE = () => Date.now() - 24 * 3600 * 1000;
  const FUTURE = () => Date.now() + 24 * 3600 * 1000;

  it("N2c 陈旧ok不计入摘要个数与最快值（2新鲜+1陈旧最快）", async () => {
    const u = await renderDetail({
      s2: { status: "ok", ms: 800, streamMs: 800, probedAt: Date.now() },
      s3: { status: "ok", ms: 1200, streamMs: 1200, probedAt: Date.now() },
      s4: { status: "ok", ms: 10, streamMs: 10, probedAt: STALE() },
    });
    expect(u.queryByText("2 个源 · 最快 800ms")).toBeTruthy();
    expect(u.queryByText(/3 个源/)).toBeNull();
    expect(u.queryByText(/最快 10ms/)).toBeNull();
  });

  it("N2d 仅1新鲜+2陈旧：新鲜ok不足2不显摘要", async () => {
    const u = await renderDetail({
      s2: { status: "ok", ms: 800, streamMs: 800, probedAt: Date.now() },
      s3: { status: "ok", ms: 10, streamMs: 10, probedAt: STALE() },
      s4: { status: "ok", ms: 20, streamMs: 20, probedAt: STALE() },
    });
    expect(u.queryByText(/个源 · 最快/)).toBeNull();
  });

  it("N3c 未来ok不计入摘要（2新鲜+1未来最快）", async () => {
    const u = await renderDetail({
      s2: { status: "ok", ms: 800, streamMs: 800, probedAt: Date.now() },
      s3: { status: "ok", ms: 1200, streamMs: 1200, probedAt: Date.now() },
      s4: { status: "ok", ms: 10, streamMs: 10, probedAt: FUTURE() },
    });
    expect(u.queryByText("2 个源 · 最快 800ms")).toBeTruthy();
    expect(u.queryByText(/最快 10ms/)).toBeNull();
  });

  it("N2e 新鲜ok摘要照常（防修复把摘要全隐藏）", async () => {
    const u = await renderDetail({
      s2: { status: "ok", ms: 800, streamMs: 800, probedAt: Date.now() },
      s3: { status: "ok", ms: 300, streamMs: 300, probedAt: Date.now() },
    });
    expect(u.queryByText("2 个源 · 最快 300ms")).toBeTruthy();
  });
});

// ================= N2 App 自动切源池排序 streamMs+新鲜度 =================
// 行为面：详情预探测真实造探活时序（gate+假时钟），播放无首帧
// 8 秒自动切源，池内 wd 请求发出顺序即池排序。
// N2a A 接口慢(4s)+流快(≈0)：ms≈4000/streamMs≈0；
//     B 接口快+流慢(2s)：ms≈2000/streamMs≈2000。
//     按 ms 排 B 先（现行），按 streamMs 排 A 先（契约）。
// N2b A 全快、B 慢，健康序 B 先 A 后；探活后停留详情 11 分钟
//     使探活陈旧（>10 分钟有效期），切源池须回落健康序 B 先，
//     不得按陈旧探活把 A 排前（现行忽略新鲜度 A 先）。
describe("N2 App自动切源池排序按streamMs+新鲜度", () => {
  const TITLE = "切源测试剧";
  const hit = (streamHost: string) =>
    vod(TITLE, {
      vod_pic: "https://img.example.com/p.jpg",
      vod_play_url: [1, 2, 3]
        .map((n) => `第${n}集$https://${streamHost}.example.com/${n}.m3u8`)
        .join("#"),
    });

  const setupPool = async (opts: { health: Record<string, any> }) => {
    await seed([src(1, { isDefault: true }), src(2), src(3)], {
      "luna-source-health": opts.health,
    });
    let phase: "probe" | "pool" = "probe";
    const poolOrder: number[] = [];
    rule = (u) => {
      if (u.includes("search_subjects")) return res({ subjects: [] });
      if (u.includes("stream-")) {
        // 流层探活：B 流 gate 挂起造 streamMs，A/当前流即时通
        if (u.includes("stream-b.example.com") && u.endsWith("/1.m3u8") && phase === "probe") return gate(u);
        if (u.endsWith("/1.m3u8")) return textRes("#EXTM3U\nseg1.ts\n");
        return textRes("segment-bytes");
      }
      if (u.includes("wd=")) {
        const n = wdSourceOf(u);
        if (phase === "pool") {
          poolOrder.push(n);
          return res({ list: [] }); // 池查无命中，只看发出顺序
        }
        if (n === 2) return gate(u); // A 接口 gate 挂起造 ms
        return res({ list: [hit(n === 3 ? "stream-b" : "stream-cur")] });
      }
      if (u.includes("ids=")) return res({ list: [hit("stream-cur")] });
      // 首页最新：仅当前源有数据胜出，A/B 空
      if (wdSourceOf(u) === 1 || u.includes("s1.example.com")) {
        return res({ list: [hit("stream-cur")], class: [] });
      }
      return res({ list: [], class: [] });
    };
    const u = await renderHome(TITLE);
    useFake();
    await actFire(() => fireEvent.press(u.getByLabelText(TITLE)));
    await act(async () => {});
    await flushMicrotasks();
    return {
      u,
      poolOrder,
      setPoolPhase: () => { phase = "pool"; },
      releaseGate: async (pred: (g: Gate) => boolean, v: any) => {
        const g = gates.find((x) => !x.done && pred(x));
        expect(g).toBeTruthy();
        await act(async () => { resolveGate(g!, v); });
        await flushMicrotasks();
      },
    };
  };
  const playAndAutoSwitch = async (ctx: any) => {
    ctx.setPoolPhase();
    await actFire(() => fireEvent.press(ctx.u.getByText("播放第1集")));
    await act(async () => {});
    await flushMicrotasks();
    await advance(7999);
    ctx.poolOrder.length = 0; // 只看自动切源池请求，隔离播放期其他查源
    await advance(1); // 无首帧 8 秒决策自动切源，池请求发出
    await flushMicrotasks();
    // 每候选搜索含双腿 wd 请求，按首次出现去重得池序
    ctx.poolOrder.splice(0, ctx.poolOrder.length, ...[...new Set(ctx.poolOrder)]);
  };

  it("N2a 池按streamMs排：接口慢流快A先于接口快流慢B", async () => {
    const ctx = await setupPool({ health: fastHealth([1, 2, 3]) });
    // t=0 探活：当前即时 ok；A 接口挂起；B 接口即时、流挂起
    await advance(2000);
    await ctx.releaseGate((g) => g.key.includes("stream-b"), textRes("#EXTM3U\nseg1.ts\n"));
    // B: ms≈2000 streamMs≈2000 落定
    await advance(2000);
    await ctx.releaseGate((g) => wdSourceOf(g.key) === 2, res({ list: [hit("stream-a")] }));
    // A: ms≈4000 streamMs≈0 落定
    await playAndAutoSwitch(ctx);
    expect(ctx.poolOrder.length).toBeGreaterThanOrEqual(2);
    expect(ctx.poolOrder[0]).toBe(2); // A 流最快先行
    expect(ctx.poolOrder[1]).toBe(3);
  });

  it("N2b 探活陈旧池回落健康序：健康B先于陈旧全快A", async () => {
    const health = {
      [api(1)]: { fails: 0, lastMs: 100, lastOkAt: Date.now() },
      [api(2)]: { fails: 0, lastMs: 9000, lastOkAt: Date.now() },
      [api(3)]: { fails: 0, lastMs: 100, lastOkAt: Date.now() },
    };
    const ctx = await setupPool({ health });
    // A 接口/流全即时（ms≈0），B 流挂 1 秒（ms≈1000）：新鲜时 A 恒先
    await ctx.releaseGate((g) => wdSourceOf(g.key) === 2, res({ list: [hit("stream-a")] }));
    await advance(1000);
    await ctx.releaseGate((g) => g.key.includes("stream-b"), textRes("#EXTM3U\nseg1.ts\n"));
    // 停留详情 11 分钟：探活超 10 分钟有效期变陈旧
    await advance(11 * 60 * 1000);
    await playAndAutoSwitch(ctx);
    expect(ctx.poolOrder.length).toBeGreaterThanOrEqual(2);
    expect(ctx.poolOrder[0]).toBe(3); // 陈旧探活不参与排序，健康序 B 先
    expect(ctx.poolOrder[1]).toBe(2);
  });
});

// ================= UI M1/L7 竖屏缓冲 pill 与慢缓冲钮 =================
describe("UI M1/L7 竖屏慢态移源卡不压底栏+切换钮高>=44（方案C）", () => {
  const ZONE_H = (390 * 9) / 16; // 219.375
  const BOTTOM_BAR_TOP = ZONE_H - 86; // 进度36+控件44+底垫6
  const effBtnH = (btn: any) => {
    const s = flat(btn);
    const text = subtree(btn).find((n) => typeof n.props?.children === "string");
    const ts = flat(text);
    const line = typeof ts.lineHeight === "number" ? ts.lineHeight : (ts.fontSize || 13) * 1.3;
    const pad = (s.paddingVertical || 0) * 2 + (s.paddingTop || 0) + (s.paddingBottom || 0);
    return Math.max(s.height || 0, s.minHeight || 0, pad + line);
  };
  const findSlowBtn = (wrap: any) => {
    const textNode = subtree(wrap).find((n) => n.props?.children === "切换资源");
    let btn = textNode?.parent;
    if (btn && flat(btn).paddingVertical === undefined && flat(btn).minHeight === undefined && flat(btn).height === undefined) {
      btn = btn.parent;
    }
    return btn;
  };
  const pillHeight = (wrap: any) => {
    const s = flat(wrap);
    const pad = (s.paddingVertical || 0) * 2 + (s.paddingTop || 0) + (s.paddingBottom || 0);
    const textNode = subtree(wrap).find(
      (n) => typeof n.props?.children === "string" && n.props.children.includes("正在缓冲"),
    );
    const ts = flat(textNode);
    let h = pad + (typeof ts.lineHeight === "number" ? ts.lineHeight : (ts.fontSize || 13) * 1.3);
    const slowBtn = findSlowBtn(wrap);
    if (slowBtn) h += (typeof s.gap === "number" ? s.gap : 8) + effBtnH(slowBtn);
    return h;
  };
  // pill 底边在视频区坐标系的位置；落在视频区下方（top>=区高
  // 或非绝对定位流内）视为不压底栏，返回 -1
  const pillBottom = (wrap: any): number => {
    const s = flat(wrap);
    if (s.position !== "absolute") return -1;
    const ty = Array.isArray(s.transform)
      ? s.transform.reduce((acc: number, t: any) => acc + (typeof t?.translateY === "number" ? t.translateY : 0), 0)
      : 0;
    if (typeof s.bottom === "number") return ZONE_H - s.bottom + ty;
    const top =
      typeof s.top === "number"
        ? s.top
        : typeof s.top === "string" && s.top.endsWith("%")
          ? (parseFloat(s.top) / 100) * ZONE_H
          : NaN;
    if (!Number.isFinite(top)) return NaN;
    const topEdge = top + (typeof s.marginTop === "number" ? s.marginTop : 0) + ty;
    if (topEdge >= ZONE_H) return -1; // 视频区下方
    return topEdge + pillHeight(wrap);
  };
  const renderBuffering = async (slow: boolean) => {
    useFake();
    __setFirstFrameSwitchMsForTest(8000);
    __setSlowBufferMsForTest(1000);
    const { utils } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await emit("statusChange", { status: "loading" });
    await emit("playingChange", { isPlaying: false });
    if (slow) await advance(1000); // 慢缓冲行出现
    await flushMicrotasks();
    return utils;
  };

  it("M1a 竖屏非慢缓冲：区内无pill/无可见文字，底栏保留在场只转圈", async () => {
    const utils = await renderBuffering(false);
    expect(utils.queryByTestId("player-bottom-bar")).toBeTruthy();
    expect(utils.queryByTestId("player-buffering")).toBeNull();
    expect(utils.queryByText("正在缓冲…")).toBeNull();
    expect(utils.queryByText("网络较慢，可尝试换源")).toBeNull(); // 未满慢阈值无慢因
  });

  it("M1b 删慢态（Lu 定版取代方案C）：无慢态渲染不压底栏，切换钮恒在源卡", async () => {
    const utils = await renderBuffering(true);
    expect(utils.queryByTestId("player-bottom-bar")).toBeTruthy();
    expect(utils.queryByTestId("player-buffering")).toBeNull();
    expect(utils.queryByTestId("slow-status-row")).toBeNull();
    const belowTexts = subtree(utils.getByTestId("player-below-scroll"))
      .map((n) => n.props?.children).filter((c) => typeof c === "string");
    // 等价守护：可见慢因零渲染（只进隐藏播报），切换钮恰一
    expect(belowTexts.filter((c) => c === "网络较慢，可尝试换源")).toHaveLength(0);
    expect(belowTexts.filter((c) => c === "切换资源")).toHaveLength(1);
  });

  it("L7 源卡切换钮有效高>=44", async () => {
    const utils = await renderBuffering(true);
    const btn = findSlowBtn(utils.getByTestId("player-below-scroll"));
    expect(btn).toBeTruthy();
    expect(effBtnH(btn)).toBeGreaterThanOrEqual(44);
  });
});

// ================= UI 骨架（最新/继续）=================
const HIST = [
  {
    id: "cms-701", title: "继续片", poster: "https://img.example.com/p701.jpg",
    category: "电视剧", progress: 40, currentEpisode: 2, episodes: 3,
    watchedAt: Date.now(), timeLeft: "", cmsId: "701",
    cmsSourceApi: api(1), cmsSourceName: "源1",
  },
];
const renderLatestSkeleton = async (extra: Record<string, any> = {}) => {
  await seed([src(1, { isDefault: true })], extra);
  rule = (u) => {
    if (u.includes("search_subjects")) return res({ subjects: [] });
    return gate(u); // 最新上映挂起，骨架在场
  };
  const u = await render(<App />);
  await waitFor(() => expect(u.queryAllByTestId("home-skeleton-latest", { includeHiddenElements: true }).length).toBeGreaterThan(0), {
    timeout: 6000,
  });
  return u;
};
const releaseAllGates = async (v: any) => {
  for (let i = 0; i < 6; i++) {
    gates.forEach((g) => resolveGate(g, v));
    await act(async () => {});
    if (gates.every((g) => g.done)) break;
  }
};

describe("UI L1/L2/M3 最新骨架总高/feedEnd/浅色对比", () => {
  it("L1 最新骨架流内总高=208同真卡，shimmer裁剪只盖封面", async () => {
    const u = await renderLatestSkeleton();
    const skel = u.queryAllByTestId("home-skeleton-latest", { includeHiddenElements: true })[0];
    const root = flat(skel);
    if (typeof root.height === "number") expect(root.height).toBe(208);
    expect(flowHeight(skel)).toBeGreaterThanOrEqual(207);
    expect(flowHeight(skel)).toBeLessThanOrEqual(209);
    // shimmer 裁剪层 bottom=灰条区高（总高-封面168=40），不盖灰条
    const clip = subtree(skel)
      .slice(1)
      .find((n) => {
        const s = flat(n);
        return s.position === "absolute" && s.overflow === "hidden" && typeof s.bottom === "number";
      });
    expect(clip).toBeTruthy();
    expect(flat(clip).bottom).toBeGreaterThanOrEqual(38);
    expect(flat(clip).bottom).toBeLessThanOrEqual(42);
  });

  it("L2 骨架期不显已经到底啦，加载终局后恢复", async () => {
    const u = await renderLatestSkeleton();
    expect(u.queryAllByTestId("home-skeleton-latest", { includeHiddenElements: true }).length).toBeGreaterThan(0);
    expect(u.queryByText("已经到底啦")).toBeNull();
    await releaseAllGates(
      res({
        list: Array.from({ length: 12 }, (_, i) => vod(`最新片${i + 1}`)),
        class: [],
      }),
    );
    await waitFor(() => u.getByText("最新片12"), { timeout: 6000 });
    await waitFor(() => expect(u.queryAllByTestId("home-skeleton-latest", { includeHiddenElements: true })).toHaveLength(0), {
      timeout: 6000,
    });
    expect(u.queryByText("已经到底啦")).toBeTruthy();
  });

  it("M3 浅色骨架封面/灰条对比与shimmer强度达标", async () => {
    const { lightTokens } = require("../src/theme");
    const u = await renderLatestSkeleton({ "luna-theme-mode": "light" });
    const skel = u.queryAllByTestId("home-skeleton-latest", { includeHiddenElements: true })[0];
    const blocks = blocksOf(skel);
    const cover = blocks.find((n) => flat(n).height === 168) || blocks[0];
    const bar = blocks.find((n) => n !== cover && flat(n).height >= 6 && flat(n).height <= 20);
    expect(cover).toBeTruthy();
    expect(bar).toBeTruthy();
    const coverBg = flat(cover).backgroundColor;
    const barBg = flat(bar).backgroundColor;
    // 封面 vs 页底：底色对比达标，或边框对比达标
    const coverBorder =
      (flat(cover).borderWidth || 0) >= 1 && flat(cover).borderColor
        ? contrast(flat(cover).borderColor, lightTokens.bg)
        : 0;
    expect(Math.max(contrast(coverBg, lightTokens.bg), coverBorder)).toBeGreaterThanOrEqual(1.2);
    // 灰条 vs 封面
    expect(contrast(barBg, coverBg)).toBeGreaterThanOrEqual(1.35);
    // shimmer：高光条合成色 vs 封面；无高光条时须有 Animated
    // 脉冲（opacity 动画）替代且强度不靠静态低透明
    const shimmerBar = subtree(skel)
      .slice(1)
      .find((n) => {
        const s = flat(n);
        return !!s.backgroundColor && Array.isArray(s.transform);
      });
    if (shimmerBar) {
      expect(contrast(flat(shimmerBar).backgroundColor, coverBg)).toBeGreaterThanOrEqual(1.06);
    } else {
      const hasPulse = subtree(skel).some((n) => {
        const o = flat(n).opacity;
        return o && typeof o === "object";
      });
      expect(hasPulse).toBe(true);
    }
  });
});

describe("UI M2/L8 继续骨架靠上对齐+2副行+露边+圆点占位", () => {
  const renderContinueSkeleton = async () => {
    await seed([src(1, { isDefault: true }), src(2)], {
      "luna-recommend-settings": { recommendOn: true, adultFilter: true, hideAdultSource: false },
      "luna-watch-history": HIST,
    });
    // S6 契约（Lu 定版）：历史键先行放行决定继续区显隐，其余键挂起
    (AsyncStorage as any).getItem = (key: string) =>
      key === "luna-watch-history" ? origGetItem(key) : new Promise(() => {});
    rule = (u) => gate(u);
    useFake(); // render 前装假时钟（armClock 单 setTimeout）
    const bootGate = captureBootGate();
    const u = await render(<App />);
    await bootGate.fire(); // 品牌门退场、unknown 骨架壳
    expect(u.queryByTestId("boot-brand-gate", { includeHiddenElements: true })).toBeNull();
    expect(u.queryAllByTestId("home-skeleton-continue", { includeHiddenElements: true }).length).toBeGreaterThanOrEqual(1);
    return u;
  };

  it("M2 继续骨架内构靠上对齐真卡+2副行+第二卡露边", async () => {
    const u = await renderContinueSkeleton();
    const cards = u.queryAllByTestId("home-skeleton-continue", { includeHiddenElements: true });
    // 露边：第二张同宽骨架卡在场
    expect(cards.length).toBeGreaterThanOrEqual(2);
    const first = cards[0];
    expect(flat(first).width).toBe(Math.round(390 * 0.85));
    expect(flat(cards[1]).width).toBe(Math.round(390 * 0.85));
    // 横排容器：row + gap12 + 左垫16，第二卡左缘 16+332+12=360<390 露边
    const parent = first.parent;
    const ps = flat(parent);
    const gap = typeof ps.gap === "number" ? ps.gap : flat(cards[1]).marginLeft;
    expect(ps.flexDirection).toBe("row");
    expect(gap).toBe(12);
    expect(ps.paddingHorizontal ?? ps.paddingLeft).toBe(16);
    // 内构靠上：内层 justifyContent 非 flex-end/center（真卡顶对齐）
    const inner = subtree(first)
      .slice(1)
      .find((n) => (n.children || []).filter((c: any) => c && typeof c === "object").length >= 4);
    expect(inner).toBeTruthy();
    const is = flat(inner);
    expect(is.justifyContent === undefined || is.justifyContent === "flex-start").toBe(true);
    // 标题+2副行+进度+按钮 >=5 块；副行 2 条（高12-24、宽<=60%）
    const blocks = blocksOf(first);
    expect(blocks.length).toBeGreaterThanOrEqual(5);
    const subs = blocks.filter((n) => {
      const s = flat(n);
      const w = typeof s.width === "string" && s.width.endsWith("%") ? parseFloat(s.width) : 100;
      return s.height >= 12 && s.height <= 24 && w <= 60;
    });
    expect(subs.length).toBeGreaterThanOrEqual(2);
    expect(blocks.some((n) => flat(n).height >= 44)).toBe(true); // 继续播按钮占位
    expect(blocks.some((n) => flat(n).height <= 8)).toBe(true); // 进度条占位
  });

  it("L8 继续骨架期分页圆点占位在场（>=2点同真卡尺寸）", async () => {
    const u = await renderContinueSkeleton();
    const dots = u.queryByTestId("continue-dots", { includeHiddenElements: true });
    expect(dots).toBeTruthy();
    const ds = flat(dots);
    expect(ds.marginTop).toBe(10);
    const dotNodes = (dots!.children || []).filter((c: any) => c && typeof c === "object");
    expect(dotNodes.length).toBeGreaterThanOrEqual(2);
    for (const d of dotNodes) {
      const s = flat(d);
      expect(s.height).toBe(6);
      expect([6, 14]).toContain(s.width);
    }
    expect(dotNodes.some((d: any) => flat(d).width === 14)).toBe(true); // 选中点
  });
});
