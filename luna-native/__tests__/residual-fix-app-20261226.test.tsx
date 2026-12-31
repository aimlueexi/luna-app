// QA 修前红用例（2026-12-26 整批残留，规格 architect-spec.md 唯一口径）。
// 本文件：豆瓣标签 i18n（§2，B3-30 首页标签行已删、设置页保留）、gateSkipped 回队/年份守卫/健康账/
// unchecked（§4）、豆瓣总预算 12s+Retry-After（§5.3 App 层）、
// 水合三态 A1-A3/A5-A8（§6，A4 豆瓣/直播高度预留）。
// 只写测试不改业务代码。守护型（修前应绿）用例名带「守护」。
// CI 稳定：deferred gate/假时钟/条件等待，mock 延迟差 >=300ms。
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Animated, AppState, StyleSheet } from "react-native";
import App, { __setDoubanDeadlineMsForTest, __setSearchDebounceMsForTest } from "../App";
import { setProxyBases } from "../src/data";
import { RecommendPage } from "../src/Profile";
import { Harness } from "./harness";
import { unwrapProxyUrl } from "./mock-fetch";

declare const __dirname: string;
jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const res = (body: any, status = 200, headers: Record<string, string> = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (k: string) => headers[k.toLowerCase()] ?? null },
  json: async () => body,
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});
let vodSeq = 5000;
const vod = (name: string, extra: any = {}) => ({
  vod_id: extra.vod_id ?? ++vodSeq, vod_name: name, vod_pic: "",
  type_name: "电视剧", vod_year: 2024, vod_hits: 10,
  vod_play_url: "第1集$https://a.com/1.m3u8", ...extra,
});
const api = (n: number) => `https://s${n}.example.com/api`;
const src = (n: number, extra: any = {}) => ({ id: `s${n}`, name: `源${n}`, api: api(n), enabled: true, ...extra });
const subjects = (title: string, year: any = 2024) =>
  res({ subjects: [{ id: "d1", title, cover: "", url: "https://movie.douban.com/subject/1", year }] });

type Entry = { u: string; at: number };
let requested: Entry[] = [];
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
  g.key = key; g.done = false;
  gates.push(g);
  return g.promise;
};
const resolveGate = (g: Gate, v: any) => { if (!g.done) { g.done = true; g.resolve(v); } };
const hangRejecters: Array<(e: any) => void> = [];
const hangUntilAbort = (init?: any) =>
  new Promise((_resolve, reject) => {
    hangRejecters.push(reject);
    const sig = init?.signal;
    if (!sig) return;
    if (sig.aborted) return reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    sig.addEventListener?.("abort", () =>
      reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
  });

const mockFetch = jest.fn(async (url: string, init?: any) => {
  const u = unwrapProxyUrl(url);
  requested.push({ u, at: Date.now() });
  return rule(u, init);
});

const origGetItem = AsyncStorage.getItem.bind(AsyncStorage);
async function seed(sources: any[], extra: Record<string, any> = {}) {
  (AsyncStorage as any).getItem = origGetItem;
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-video-sources", JSON.stringify(sources));
  for (const [k, v] of Object.entries(extra)) {
    await AsyncStorage.setItem(k, typeof v === "string" ? v : JSON.stringify(v));
  }
}
const doubanReqs = () => requested.filter((e) => e.u.includes("search_subjects"));
const doubanTagOf = (u: string) => decodeURIComponent(/tag=([^&]+)/.exec(u)?.[1] || "");
const wdEntries = () => requested.filter((e) => e.u.includes("wd="));
const wdOf = (u: string) => decodeURIComponent(/wd=([^&]+)/.exec(u)?.[1] || "");
const wdSourceOf = (u: string) => Number(/s(\d+)\.example/.exec(u)?.[1]);
const healthOf = async (a: string) => {
  const raw = await AsyncStorage.getItem("luna-source-health");
  return raw ? JSON.parse(raw)[a] : undefined;
};
const cmsBase = (latestOk: boolean) => (u: string) => {
  if (u.includes("ids=")) return res({ list: [vod("详情条目")] });
  if (!latestOk) throw new TypeError("Network request failed");
  return res({ list: [vod("首页最新片")], class: [] });
};
const useFake = () =>
  jest.useFakeTimers({
    doNotFake: [
      "requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
      "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime",
    ] as any,
  });
const advance = async (ms: number) => {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  await act(async () => {});
};
// unknown 只读骨架壳定格：每键 2.5s < 品牌门 3s，推进时钟先落
// partial；捕获品牌门 3000 回调单独触发定格 phase=unknown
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
const flush = async (rounds = 8) => {
  for (let i = 0; i < rounds; i++) await act(async () => { await Promise.resolve(); });
};
const walkAll = (utils: any): any[] => {
  const out: any[] = [];
  const walk = (n: any) => {
    if (!n || typeof n !== "object") return;
    out.push(n);
    (n.children || []).forEach(walk);
  };
  walk(utils.container);
  return out;
};
const flat = (style: any) => StyleSheet.flatten(style) || {};
// 同帧连点直调 press handler：RNTL v14 host 树 props 无 onPress
// （在 fiber memoizedProps 上，fireEvent 亦如此查找），且 fireEvent
// 自带 act 包装、嵌套未 await 报 overlapping act。直调 handler
// 保留同 tick 连点竞态语义，单点仍走 fireEvent。
const pressHandlerOf = (node: any): (() => void) | null => {
  let cur = node;
  while (cur) {
    let fiber = cur.unstable_fiber;
    while (fiber) {
      const h = fiber.memoizedProps?.onPress ?? fiber.memoizedProps?.testOnly_onPress;
      if (typeof h === "function") return h;
      if (!fiber.return || typeof fiber.return.type === "string") break;
      fiber = fiber.return;
    }
    cur = cur.parent;
  }
  return null;
};
const FAIL_ROW = "加载失败，点击重试";

beforeEach(() => {
  __setSearchDebounceMsForTest(0);
  requested = [];
  gates.length = 0;
  rule = (u) => (u.includes("search_subjects") ? res({ subjects: [] }) : cmsBase(true)(u));
  setProxyBases("", "");
  (globalThis as any).fetch = mockFetch;
  mockFetch.mockClear();
});
afterEach(async () => {
  rule = (u) => (u.includes("search_subjects") ? res({ subjects: [] }) : cmsBase(true)(u));
  for (let i = 0; i < 8; i++) {
    gates.forEach((g) => resolveGate(g, res({ list: [] })));
    hangRejecters.splice(0).forEach((r) => r(Object.assign(new Error("aborted"), { name: "AbortError" })));
    await act(async () => {});
    if (gates.every((g) => g.done) && hangRejecters.length === 0) break;
  }
  jest.clearAllTimers();
  jest.useRealTimers();
  __setSearchDebounceMsForTest(500);
  __setDoubanDeadlineMsForTest(null);
  setProxyBases("", "");
  (AsyncStorage as any).getItem = origGetItem;
  await act(async () => { cleanup(); });
});

// ================= §2 豆瓣标签 i18n（B3-30 首页行已删） =================
describe("§2 豆瓣标签 i18n（首页无标签行、请求逻辑值中文、设置页翻译）", () => {
  it("英文界面首页无标签 chips，首标签请求 tag 仍中文原值；设置页标签英文渲染", async () => {
    await seed([src(1)], {
      "luna-language": "en",
      "luna-douban-movie-tags": ["最新", "热门", "豆瓣高分"],
    });
    rule = (u) => (u.includes("search_subjects") ? subjects("Hot Pick Film") : cmsBase(true)(u));
    const u = await render(<App />);
    await waitFor(() => u.getByText("Hot Pick Film"), { timeout: 6000 });
    for (const label of ["Hot", "Latest", "Top-rated on Douban", "热门", "最新"]) {
      expect(u.queryByText(label)).toBeNull();
      expect(u.queryByLabelText(label)).toBeNull();
    }
    // 首标签决定初始 tag，逻辑值中文原值不翻译
    expect(doubanTagOf(doubanReqs()[doubanReqs().length - 1].u)).toBe("最新");
    await cleanup();
    const s2 = await render(
      <Harness initial={{ langSetting: "en" as any, doubanMovieTags: ["热门", "最新", "豆瓣高分"] }}>
        {(ctx) => <RecommendPage ctx={ctx} />}
      </Harness>,
    );
    await flush();
    s2.getByText("Hot");
    s2.getByText("Latest");
    s2.getByText("Top-rated on Douban");
    expect(s2.queryByText("热门")).toBeNull();
  });

  it("繁体界面首页无标签 chips，首标签请求 tag 仍简体原值；设置页繁体渲染", async () => {
    await seed([src(1)], {
      "luna-language": "zh-TW",
      "luna-douban-movie-tags": ["最新", "热门"],
    });
    rule = (u) => (u.includes("search_subjects") ? subjects("繁體片") : cmsBase(true)(u));
    const u = await render(<App />);
    await waitFor(() => u.getByText("繁體片"), { timeout: 6000 });
    expect(u.queryByText("熱門")).toBeNull();
    expect(u.queryByLabelText("熱門")).toBeNull();
    expect(doubanTagOf(doubanReqs()[doubanReqs().length - 1].u)).toBe("最新");
    await cleanup();
    const s2 = await render(
      <Harness initial={{ langSetting: "zh-TW" as any, doubanMovieTags: ["热门", "最新"] }}>
        {(ctx) => <RecommendPage ctx={ctx} />}
      </Harness>,
    );
    await flush();
    s2.getByText("熱門");
  });

  it("自定义标签英文界面首页不显示，首标签请求 tag 原样；设置页原样显示", async () => {
    await seed([src(1)], {
      "luna-language": "en",
      "luna-douban-movie-tags": ["我的私藏片单", "热门"],
    });
    rule = (u) => (u.includes("search_subjects") ? subjects("Custom Film") : cmsBase(true)(u));
    const u = await render(<App />);
    await waitFor(() => u.getByText("Custom Film"), { timeout: 6000 });
    expect(u.queryByText("我的私藏片单")).toBeNull();
    expect(u.queryByLabelText("我的私藏片单")).toBeNull();
    expect(doubanTagOf(doubanReqs()[doubanReqs().length - 1].u)).toBe("我的私藏片单");
    await cleanup();
    const s2 = await render(
      <Harness initial={{ langSetting: "en" as any, doubanMovieTags: ["热门", "我的私藏片单"] }}>
        {(ctx) => <RecommendPage ctx={ctx} />}
      </Harness>,
    );
    await flush();
    s2.getByText("我的私藏片单");
  });

  it("设置页删除 aria 同步翻译：英文 Delete tag Hot（自定义原样）", async () => {
    const u = await render(
      <Harness initial={{ langSetting: "en" as any, doubanMovieTags: ["热门", "我的私藏片单"] }}>
        {(ctx) => <RecommendPage ctx={ctx} />}
      </Harness>,
    );
    await flush();
    expect(u.queryByLabelText(/Hot/)).toBeTruthy();
    const labels = walkAll(u).map((n) => n.props?.accessibilityLabel).filter(Boolean);
    expect(labels.some((l: string) => l.includes("Hot") && !l.includes("热门"))).toBe(true);
    expect(labels.some((l: string) => l.includes("我的私藏片单"))).toBe(true);
    expect(labels.some((l: string) => l.includes("热门"))).toBe(false);
  });

  it("类型选中态按逻辑值判定（守护）：设置页电影 radio 选中、电视剧未选中", async () => {
    const u = await render(
      <Harness initial={{ langSetting: "en" as any, doubanMovieTags: ["热门", "最新"] }}>
        {(ctx) => <RecommendPage ctx={ctx} />}
      </Harness>,
    );
    await flush();
    const movie = u.getByRole("radio", { name: /Movies|电影/ });
    const tv = u.getByRole("radio", { name: /TV|电视剧/ });
    expect(movie.props.accessibilityState?.selected ?? movie.props.accessibilityState?.checked).toBe(true);
    expect(tv.props.accessibilityState?.selected ?? tv.props.accessibilityState?.checked).toBe(false);
  });
});

// ================= §5.3 豆瓣总预算 + Retry-After（App 层） =================
describe("§5.3 豆瓣重试总预算 12s + Retry-After 等待", () => {
  it("双腿超时最坏总时长 <=12s 落失败行（不约 36s）", async () => {
    await seed([src(1)]);
    rule = (u, init) => {
      if (u.includes("search_subjects")) return hangUntilAbort(init);
      return cmsBase(true)(u);
    };
    useFake(); // render 前装假时钟（armClock 单 setTimeout）
    const u = await render(<App />);
    await flush(30);
    expect(doubanReqs()).toHaveLength(1);
    await advance(12300);
    expect(u.queryByText(FAIL_ROW)).toBeTruthy();
    // 总预算内至多 2 次 attempt
    expect(doubanReqs().length).toBeLessThanOrEqual(2);
  });

  it("429 Retry-After:2 等待约 2s 才重试（500ms 时不重试）", async () => {
    await seed([src(1)]);
    let calls = 0;
    rule = (u) => {
      if (u.includes("search_subjects")) {
        calls += 1;
        return calls === 1 ? res({}, 429, { "retry-after": "2" }) : subjects("限流重试片");
      }
      return cmsBase(true)(u);
    };
    useFake(); // render 前装假时钟（armClock 单 setTimeout）
    const u = await render(<App />);
    await flush(30);
    expect(doubanReqs()).toHaveLength(1);
    await flush();
    await advance(1300); // 500ms 旧间隔已过、2s 未到
    expect(doubanReqs()).toHaveLength(1);
    await advance(1000); // 累计 2.3s
    expect(doubanReqs()).toHaveLength(2);
    await flush();
    expect(u.queryByText("限流重试片")).toBeTruthy();
  });

  it("429 Retry-After:60 钳制 3s 等待", async () => {
    await seed([src(1)]);
    let calls = 0;
    rule = (u) => {
      if (u.includes("search_subjects")) {
        calls += 1;
        return calls === 1 ? res({}, 429, { "retry-after": "60" }) : subjects("钳制重试片");
      }
      return cmsBase(true)(u);
    };
    useFake(); // render 前装假时钟（armClock 单 setTimeout）
    const u = await render(<App />);
    await flush(30);
    expect(doubanReqs()).toHaveLength(1);
    await flush();
    await advance(2700);
    expect(doubanReqs()).toHaveLength(1);
    await advance(700); // 累计 3.4s > 钳制 3s
    expect(doubanReqs()).toHaveLength(2);
    await flush();
    expect(u.queryByText("钳制重试片")).toBeTruthy();
  });

  it("remain 不足 2s 不发重试：首载耗近总预算后直接落失败行", async () => {
    await seed([src(1)]);
    rule = (u, init) => {
      if (u.includes("search_subjects")) return hangUntilAbort(init);
      return cmsBase(true)(u);
    };
    useFake(); // render 前装假时钟（armClock 单 setTimeout）
    const u = await render(<App />);
    await flush(30);
    expect(doubanReqs()).toHaveLength(1);
    // 首载单次超时取 min(8s, remain)：12s 总预算下首载至多 8s，
    // 重试 remain 约 4s 仍可发；推进 12.3s 后失败行且请求 <=2，
    // 且 12s 后无新请求发出
    await advance(12300);
    expect(u.queryByText(FAIL_ROW)).toBeTruthy();
    const n = doubanReqs().length;
    await advance(5000);
    expect(doubanReqs()).toHaveLength(n);
  });

  it("手动重试开新轮重置总预算（守护）：失败行点按再发请求", async () => {
    await seed([src(1)]);
    let calls = 0;
    rule = (u) => {
      if (u.includes("search_subjects")) {
        calls += 1;
        return calls <= 2 ? res({}, 503) : subjects("手动重试片");
      }
      return cmsBase(true)(u);
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText(FAIL_ROW), { timeout: 8000 });
    await fireEvent.press(u.getByText(FAIL_ROW));
    await waitFor(() => u.getByText("手动重试片"), { timeout: 6000 });
  });
});

// ================= §4 gateSkipped/年份/健康账/unchecked =================
describe("§4.1 gateSkipped 进可重试未知（整轮重试真查）", () => {
  it("源>6 首波慢：第二波+原名任务本轮gateSkipped零请求，重试轮被真正发出不永久丢弃", async () => {
    __setDoubanDeadlineMsForTest(2000); // scale=1/2：轮窗3000/地板1750
    const health = Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((n) => [api(n), { fails: 0, lastMs: n * 100, lastOkAt: Date.now() }]));
    await seed([1, 2, 3, 4, 5, 6, 7, 8].map((n) => src(n, n === 1 ? { isDefault: true } : {})), { "luna-source-health": health });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects("家族计划第二季", 2025);
      if (u.includes("wd=")) return gate(u);
      return cmsBase(false)(u);
    };
    useFake(); // render 前装假时钟
    const u = await render(<App />);
    await flush(30);
    u.getByText("家族计划第二季");
    await fireEvent.press(u.getByLabelText("家族计划第二季"));
    await flush(30);
    expect(wdEntries()).toHaveLength(6); // 并发 6 首波剥后
    await advance(1500); // remain 1500 < 地板 1750：排队任务拉取被启动门跳过
    const firstWave = gates.filter((g) => !g.done);
    await act(async () => {
      firstWave.forEach((g) => resolveGate(g, res({ list: [vod(`无关${wdSourceOf(g.key)}`, { vod_actor: wdOf(g.key) })] })));
    });
    await flush();
    // 源7/8+原名本轮 gateSkipped 零请求；含可重试未知不下完整
    // 结论，保持转圈等整轮重试（不落搜索、不永久丢弃）
    expect(wdEntries()).toHaveLength(6);
    expect(u.queryByDisplayValue("家族计划第二季")).toBeNull();
    await advance(2000); // 间隔后重试轮首波重查
    expect(wdEntries()).toHaveLength(12);
    const secondWave = gates.filter((g) => !g.done);
    await act(async () => {
      secondWave.forEach((g) => resolveGate(g, res({ list: [vod(`无关${wdSourceOf(g.key)}`, { vod_actor: wdOf(g.key) })] })));
    });
    await flush();
    const wdList = wdEntries().map((e) => `${wdSourceOf(e.u)}:${wdOf(e.u)}`);
    expect(wdList).toContain("7:家族计划");
    expect(wdList).toContain("8:家族计划");
    expect(wdList).toContain("1:家族计划第二季"); // 原名任务不饿死
  });
});

describe("§4.2 精确命中年份守卫", () => {
  const setup = async (vodYear: any, itemYear: any = 2024) => {
    await seed([src(1, { isDefault: true })]);
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects("同名片", itemYear);
      if (u.includes("wd=")) return res({ list: [vod("同名片", { vod_year: vodYear })] });
      return cmsBase(false)(u);
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("同名片"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("同名片"));
    return u;
  };

  it("同名异年精确命中不直达详情，落搜索复用", async () => {
    const u = await setup(2019);
    await waitFor(() => u.getByDisplayValue("同名片"), { timeout: 6000 });
    expect(u.queryByText("立即播放")).toBeNull();
  });

  it("同名同年直达详情不变（守护）", async () => {
    const u = await setup(2024);
    await waitFor(() => u.getByText("立即播放"), { timeout: 6000 });
  });

  it("年份未知（vod_year=0）直达不变（守护）", async () => {
    const u = await setup(0);
    await waitFor(() => u.getByText("立即播放"), { timeout: 6000 });
  });
});

describe("§4.3 健康账三误记", () => {
  it("形状错误响应不记 success：list 非数组源 lastOkAt 不更新", async () => {
    const lastOkAt = Date.now() - 60000;
    await seed([src(1, { isDefault: true }), src(2)], {
      "luna-source-health": {
        [api(1)]: { fails: 0, lastMs: 100, lastOkAt },
        [api(2)]: { fails: 0, lastMs: 200, lastOkAt },
      },
    });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects("形状片");
      if (u.includes("wd=")) {
        return wdSourceOf(u) === 1 ? res({ list: "not-an-array" }) : res({ list: [] });
      }
      return cmsBase(false)(u);
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("形状片"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("形状片"));
    await waitFor(() => u.getByDisplayValue("形状片"), { timeout: 6000 });
    // 等合法空 list 的 s2 健康账落盘（防抖 500ms）为条件，再判 s1
    await waitFor(async () => {
      const h2 = await healthOf(api(2));
      expect(h2?.lastOkAt).toBeGreaterThan(lastOkAt);
    }, { timeout: 4000 });
    const h1 = await healthOf(api(1));
    expect(h1?.lastOkAt).toBe(lastOkAt);
  });

  it("合法空 list 记 ok 不变（守护）", async () => {
    const lastOkAt = Date.now() - 60000;
    await seed([src(1, { isDefault: true })], {
      "luna-source-health": { [api(1)]: { fails: 0, lastMs: 100, lastOkAt } },
    });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects("空表片");
      if (u.includes("wd=")) return res({ list: [] });
      return cmsBase(false)(u);
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("空表片"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("空表片"));
    await waitFor(() => u.getByDisplayValue("空表片"), { timeout: 6000 });
    await waitFor(async () => {
      const h = await healthOf(api(1));
      expect(h?.lastOkAt).toBeGreaterThan(lastOkAt);
    }, { timeout: 4000 });
  });

  it("在途超时记 slow 账：lastMs 抬升排后（不只记 fail）", async () => {
    __setDoubanDeadlineMsForTest(4000);
    const lastOkAt = Date.now() - 60000;
    await seed([src(1, { isDefault: true }), src(2)], {
      "luna-source-health": {
        [api(1)]: { fails: 0, lastMs: 100, lastOkAt },
        [api(2)]: { fails: 0, lastMs: 200, lastOkAt },
      },
    });
    rule = (u, init) => {
      if (u.includes("search_subjects")) return subjects("超时片");
      if (u.includes("wd=")) {
        return wdSourceOf(u) === 1 ? hangUntilAbort(init) : res({ list: [] });
      }
      return cmsBase(false)(u);
    };
    useFake(); // render 前装假时钟
    const u = await render(<App />);
    await flush(30);
    u.getByText("超时片");
    await fireEvent.press(u.getByLabelText("超时片"));
    await flush(30);
    expect(wdEntries().length).toBeGreaterThanOrEqual(2);
    await advance(9000); // 两轮 list 地板 abort 后仍在重试，未落搜索
    expect(u.queryByDisplayValue("超时片")).toBeNull();
    await advance(5500); // 第 3 轮 14.5 秒耗尽落搜索（总封顶 20 秒）
    expect(u.queryByDisplayValue("超时片")).toBeTruthy();
    await advance(600); // 健康落盘防抖
    jest.useRealTimers();
    const h1 = await healthOf(api(1));
    expect(h1?.lastMs).toBeGreaterThanOrEqual(1000);
  });

  it("gateSkipped 证据不全不误标 unsupported：剥后不支持+原名未查不落标", async () => {
    __setDoubanDeadlineMsForTest(2000);
    const health = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [api(n), { fails: 0, lastMs: n * 100, lastOkAt: Date.now() - 60000 }]));
    await seed([1, 2, 3, 4, 5].map((n) => src(n, n === 1 ? { isDefault: true } : {})), { "luna-source-health": health });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects("证据片第二季", 2025);
      if (u.includes("wd=")) {
        // 默认源剥后任务回不支持；其余源挂 gate 拖住首波，原名任务排尾被启动门跳过
        if (wdSourceOf(u) === 1 && wdOf(u) === "证据片") return res("暂不支持搜索");
        return gate(u);
      }
      return cmsBase(false)(u);
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("证据片第二季"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("证据片第二季"));
    await waitFor(() => expect(wdEntries().length).toBeGreaterThanOrEqual(4), { timeout: 6000 });
    useFake();
    await advance(1500);
    const pending = gates.filter((g) => !g.done);
    await act(async () => {
      pending.forEach((g) => resolveGate(g, res({ list: [vod(`无关${wdSourceOf(g.key)}`, { vod_actor: wdOf(g.key) })] })));
    });
    await flush();
    await advance(5000); // 迟到窗口耗尽落搜索+健康落盘防抖
    jest.useRealTimers();
    const h1 = await healthOf(api(1));
    expect(h1?.unsupportedSearch).not.toBe(true);
  });
});

describe("§4.4 unchecked 口径一致（计数=集合长，续查只查集合）", () => {
  it("不支持源不计入续查集：落搜索无继续查找、不重查它", async () => {
    await seed([src(1, { isDefault: true }), src(2)], {
      "luna-source-health": {
        [api(1)]: { fails: 0, lastMs: 100, lastOkAt: Date.now() },
        [api(2)]: { fails: 1, lastMs: 200, lastFailAt: Date.now() - 60000, unsupportedSearch: true },
      },
    });
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects("续查片");
      if (u.includes("wd=")) return res({ list: [vod("续查片外传", { vod_actor: "续查片" })] });
      return cmsBase(false)(u);
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("续查片"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("续查片"));
    await waitFor(() => u.getByDisplayValue("续查片"), { timeout: 6000 });
    // 2026-12-30 证据三值：不支持=确定性，不进续查集；已查源
    // 包含候选在搜索结果上屏，无 partial/继续查找，不重查源2
    expect(u.getAllByText("续查片外传").length).toBeGreaterThan(0);
    expect(u.queryByText(/部分源未查完/)).toBeNull();
    expect(u.queryByText(/继续查找/)).toBeNull();
    expect(wdEntries().some((e) => wdSourceOf(e.u) === 2)).toBe(false);
  });

  it("deriveUnchecked 单一派生函数：混合态计数=集合长且归一去重", () => {
    let mod: any = null;
    try { mod = require("../App"); } catch { mod = null; }
    const derive = mod?.deriveUnchecked;
    expect(typeof derive).toBe("function");
    const ordered = [src(1), src(2), src(3)];
    const states = [
      { anySettled: true, taskStates: ["settled"] },
      { anySettled: false, taskStates: ["gateSkipped"] },
      { anySettled: false, taskStates: ["pending"] },
    ];
    const skipped = [src(4), { ...src(4), api: "https://S4.example.com:443/api/" }];
    const out = derive(ordered, states, skipped);
    expect(out.unchecked).toBe(out.uncheckedSources.length);
    // gateSkipped 源 + pending 源 + skipped 去重 1 = 3；
    // 2026-12-30 起 gateSkipped=可重试未知计入续查集
    expect(out.unchecked).toBe(3);
    expect(out.uncheckedSources.map((x: any) => x.id)).toEqual(["s2", "s3", "s4"]);
  });
});

// ================= §6 A1-A3 水合三态 =================
describe("A1 水合 partial/失败重试/每键超时", () => {
  const failKeys = (keys: string[]) => {
    (AsyncStorage as any).getItem = jest.fn(async (k: string) => {
      if (keys.includes(k)) throw new Error("storage read fail");
      return origGetItem(k);
    });
  };
  const hangKeys = (keys: string[]) => {
    (AsyncStorage as any).getItem = jest.fn(async (k: string) => {
      if (keys.includes(k)) return new Promise(() => {});
      return origGetItem(k);
    });
  };

  it("单键读失败（视频源）：partial 失败行+重试，其他域可用，重试成功恢复", async () => {
    await seed([src(1, { isDefault: true })]);
    rule = (u) => (u.includes("search_subjects") ? subjects("水合恢复片") : cmsBase(true)(u));
    failKeys(["luna-video-sources"]);
    const u = await render(<App />);
    // 失败域显失败行而非无源空态结论
    await waitFor(() => expect(u.queryAllByText(/重试/).length).toBeGreaterThanOrEqual(1), { timeout: 6000 });
    expect(u.queryByText("暂无首页内容")).toBeNull();
    // 其他域可用：底部导航可点
    u.getByLabelText("我的");
    // 修复存储后点重试恢复
    (AsyncStorage as any).getItem = origGetItem;
    const retryBtns = u.queryAllByText(/重试/);
    await fireEvent.press(retryBtns[0]);
    await waitFor(() => u.getByText("首页最新片"), { timeout: 6000 });
  });

  it("单键挂死 2.5s 落 failed 不卡品牌门：失败行出现", async () => {
    await seed([src(1, { isDefault: true })]);
    hangKeys(["luna-theme-mode"]);
    useFake(); // render 前装假时钟
    const u = await render(<App />);
    await advance(3300);
    expect(u.queryAllByText(/重试/).length).toBeGreaterThanOrEqual(1);
    expect(u.queryByText("暂无首页内容")).toBeNull();
  });

  it("全键读失败：partial 全域失败行可重试，不白屏不假空态不弹声明", async () => {
    await seed([src(1)]);
    (AsyncStorage as any).getItem = jest.fn(async () => { throw new Error("all fail"); });
    const u = await render(<App />);
    await waitFor(() => expect(u.queryAllByText(/重试/).length).toBeGreaterThanOrEqual(1), { timeout: 6000 });
    expect(u.queryByText("暂无首页内容")).toBeNull();
    expect(u.queryByText("使用声明")).toBeNull();
  });

  it("failed 键存量不被默认值覆盖（守护）：源键读失败后落盘仍为存量", async () => {
    const stored = JSON.stringify([src(1, { isDefault: true })]);
    await seed([src(1, { isDefault: true })]);
    failKeys(["luna-video-sources"]);
    const u = await render(<App />);
    await waitFor(() => expect(u.queryAllByText(/重试/).length).toBeGreaterThanOrEqual(1), { timeout: 6000 });
    (AsyncStorage as any).getItem = origGetItem;
    expect(await AsyncStorage.getItem("luna-video-sources")).toBe(stored);
  });
});

describe("A2 未知期默认值不冒充设置", () => {
  it("慢水合 chips 不可点不闪中文默认标签（tags/lang 未 settled 显骨架）", async () => {
    await seed([src(1)], { "luna-language": "en", "luna-douban-movie-tags": ["热门", "最新"] });
    (AsyncStorage as any).getItem = jest.fn(async (k: string) => {
      if (k === "luna-douban-movie-tags" || k === "luna-language") return new Promise(() => {});
      return origGetItem(k);
    });
    useFake(); // render 前装假时钟
    const bootGate = captureBootGate();
    const u = await render(<App />);
    await bootGate.fire(); // unknown 骨架壳定格
    expect(u.queryByText("热门", { includeHiddenElements: true })).toBeNull();
    expect(u.queryByText("Hot", { includeHiddenElements: true })).toBeNull();
    expect(u.queryAllByTestId(/home-skeleton/, { includeHiddenElements: true }).length).toBeGreaterThanOrEqual(1);
  });

  it("声明键读失败走失败行不弹 Modal 突压", async () => {
    await seed([src(1)]);
    (AsyncStorage as any).getItem = jest.fn(async (k: string) => {
      if (k === "luna-disclaimer-accepted") throw new Error("read fail");
      return origGetItem(k);
    });
    const u = await render(<App />);
    await waitFor(() => expect(u.queryAllByText(/重试/).length).toBeGreaterThanOrEqual(1), { timeout: 6000 });
    expect(u.queryByText("使用声明")).toBeNull();
  });

  it("声明已接受用户冷启动不见 Modal 闪现（守护）", async () => {
    await seed([src(1)]);
    const u = await render(<App />);
    await waitFor(() => u.getByText("首页最新片"), { timeout: 6000 });
    expect(u.queryByText("使用声明")).toBeNull();
  });

  it("theme 读失败显失败行不迟到翻色（失败域可重试）", async () => {
    await seed([src(1)], { "luna-theme-mode": "dark" });
    rule = (u) => (u.includes("search_subjects") ? subjects("主题片") : cmsBase(true)(u));
    (AsyncStorage as any).getItem = jest.fn(async (k: string) => {
      if (k === "luna-theme-mode") throw new Error("read fail");
      return origGetItem(k);
    });
    const u = await render(<App />);
    await waitFor(() => expect(u.queryAllByText(/重试/).length).toBeGreaterThanOrEqual(1), { timeout: 6000 });
  });
});

describe("A3 未知期只读壳", () => {
  it("未知期点按底部导航无导航：主内容+导航 pointerEvents none 且读屏隐藏", async () => {
    await seed([src(1)]);
    (AsyncStorage as any).getItem = jest.fn(async () => new Promise(() => {}));
    useFake(); // render 前装假时钟
    const bootGate = captureBootGate();
    const u = await render(<App />);
    await bootGate.fire(); // unknown 只读壳定格
    const nodes = walkAll(u);
    const nav = nodes.find((n) => n.props?.accessibilityLabel === "分类");
    expect(nav).toBeTruthy();
    const chain = [nav, ...((() => { const out: any[] = []; let c = nav.parent; while (c) { out.push(c); c = c.parent; } return out; })())];
    expect(chain.some((n) => n.props?.pointerEvents === "none")).toBe(true);
    await fireEvent.press(nav);
    await flush();
    // 未导航到分类页（无分类签「全部」结论），仍骨架壳
    expect(u.queryAllByTestId(/home-skeleton/, { includeHiddenElements: true }).length).toBeGreaterThanOrEqual(1);
  });

  it("partial 期 settled 域可操作：源失败时仍可进「我的」", async () => {
    await seed([src(1)]);
    (AsyncStorage as any).getItem = jest.fn(async (k: string) => {
      if (k === "luna-video-sources") throw new Error("read fail");
      return origGetItem(k);
    });
    const u = await render(<App />);
    await waitFor(() => expect(u.queryAllByText(/重试/).length).toBeGreaterThanOrEqual(1), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("我的"));
    await flush();
    expect(u.queryAllByText(/数据与配置|关于/).length).toBeGreaterThanOrEqual(1);
  });
});

// ================= A4 高度预留 =================
describe("A4 豆瓣/直播高度预留（区高不塌）", () => {
  const minHeights = (u: any) =>
    walkAll(u).map((n) => flat(n.props?.style).minHeight).filter((v) => typeof v === "number" && v > 200);

  it("豆瓣 loading/ok 不足 6 条共用同一 minHeight 预留254（标题46+卡行208，B3-25/30）", async () => {
    await seed([src(1)]);
    let mode: "gate" | "ok3" | "fail" = "gate";
    rule = (u) => {
      if (u.includes("search_subjects")) {
        if (mode === "gate") return gate(u);
        if (mode === "fail") return res({}, 403);
        return res({ subjects: [1, 2, 3].map((i) => ({ id: `d${i}`, title: `豆瓣片${i}`, cover: "", year: 2024 })) });
      }
      return cmsBase(true)(u);
    };
    const u = await render(<App />);
    // B3-24/25 豆瓣骨架 12 张 testID 识别；区预留 minHeight=标题46+卡行208=254
    // （最新区同为 254，故断言 254 出现 >=2 次区分两区都在场）
    const doubanSkeletons = () => u.queryAllByTestId(/^home-skeleton-douban-\d+$/, { includeHiddenElements: true });
    await waitFor(() => expect(doubanSkeletons()).toHaveLength(12), { timeout: 6000 });
    const count254 = () => minHeights(u).filter((v) => v === 254).length;
    expect(count254()).toBeGreaterThanOrEqual(2);
    const reserved = 254;
    mode = "ok3";
    await act(async () => { gates.forEach((g) => resolveGate(g, res({ subjects: [1, 2, 3].map((i) => ({ id: `d${i}`, title: `豆瓣片${i}`, cover: "", year: 2024 })) }))); });
    await waitFor(() => u.getByText("豆瓣片1"), { timeout: 6000 });
    expect(minHeights(u).filter((v) => v === reserved).length).toBeGreaterThanOrEqual(2);
    expect(flat(u.getByTestId("douban-row").props.style).height).toBe(208);
  });

  it("直播 pending 预留区（标题+高度），有频道填充区高差 0 的预留证据", async () => {
    await seed([src(1)], {
      "luna-live-sources": [{ id: "live1", name: "直播源", m3u: "https://live.example.com/list.m3u", enabled: true }],
    });
    rule = (u) => {
      if (u.includes("list.m3u")) return gate(u);
      if (u.includes("search_subjects")) return subjects("直播预留片");
      return cmsBase(true)(u);
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("首页最新片"), { timeout: 6000 });
    await flush();
    expect(u.queryByText("正在直播")).toBeTruthy();
    expect(minHeights(u).length).toBeGreaterThanOrEqual(1);
    const reserved = Math.max(...minHeights(u));
    await act(async () => {
      gates.forEach((g) => resolveGate(g, res("#EXTM3U\n#EXTINF:-1 group-title=\"央视\",CCTV-1\nhttps://live.example.com/cctv1.m3u8\n")));
    });
    await waitFor(() => u.getByText("CCTV-1"), { timeout: 6000 });
    expect(minHeights(u)).toContain(reserved);
  });
});

// ================= A5 源池真空态 =================
describe("A5 源池状态派生与真空态文案", () => {
  it("sourcePoolState 五态纯函数", () => {
    const appMod: any = require("../App");
    const dataMod: any = require("../src/data");
    const fn = appMod.sourcePoolState ?? dataMod.sourcePoolState;
    expect(typeof fn).toBe("function");
    expect(fn(null, true, false)).toBe("unknown");
    expect(fn([], true, false)).toBe("none");
    expect(fn([{ ...src(1), enabled: false }], true, false)).toBe("all-disabled");
    expect(fn([{ ...src(1), isAdult: true }], true, true)).toBe("all-filtered");
    expect(fn([src(1)], true, false)).toBe("usable");
  });

  it("全停用首页显「源已全部停用」+去启用入口，不显假加载", async () => {
    await seed([{ ...src(1), enabled: false }]);
    const u = await render(<App />);
    await waitFor(() => u.getByText(/源已全部停用/), { timeout: 6000 });
    expect(u.queryAllByText(/去启用|启用/).length).toBeGreaterThanOrEqual(1);
    expect(u.queryAllByTestId("home-skeleton-latest", { includeHiddenElements: true })).toHaveLength(0);
  });

  it("全被过滤首页显「源被过滤设置隐藏」+去设置入口", async () => {
    await seed([{ ...src(1), isAdult: true }], {
      "luna-recommend-settings": { recommendOn: true, adultFilter: true, hideAdultSource: true },
    });
    const u = await render(<App />);
    await waitFor(() => u.getByText(/源被过滤/), { timeout: 6000 });
    expect(u.queryAllByText(/去设置|设置/).length).toBeGreaterThanOrEqual(1);
  });
});

// ================= A6 FailureRow / A7 骨架无障碍 / A8 shimmer =================
describe("A6 共享 FailureRow（触摸/无障碍/陈旧明细/busy）", () => {
  it("FailureRow 组件文件存在且 App 接入（静态契约）", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require("fs");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require("path");
    expect(fs.existsSync(path.join(__dirname, "..", "src", "FailureRow.tsx"))).toBe(true);
    const app = fs.readFileSync(path.join(__dirname, "..", "App.tsx"), "utf8");
    expect(app).toMatch(/FailureRow/);
  });

  it("最新上映失败行整行可点 minHeight>=44、role=button、label 含重试、liveRegion", async () => {
    await seed([src(1)]);
    rule = (u) => (u.includes("search_subjects") ? subjects("失败行片") : cmsBase(false)(u));
    const u = await render(<App />);
    await waitFor(() => u.getByText(FAIL_ROW), { timeout: 6000 });
    // FailureRow 单按钮契约：整行恰 1 个 role=button（label=失败行
    // 文案），内文不另设按钮；Pressable 宿主节点不保留 onPress
    // prop，按 role/label 查整行本身
    const buttons = u.getAllByRole("button", { name: FAIL_ROW });
    expect(buttons).toHaveLength(1);
    const pressable: any = buttons[0];
    expect(flat(pressable.props.style).minHeight ?? 0).toBeGreaterThanOrEqual(44);
    expect(pressable.props.accessibilityRole).toBe("button");
    expect(String(pressable.props.accessibilityLabel || "")).toMatch(/重试/);
    const chain: any[] = [pressable];
    let c = pressable.parent;
    while (c) { chain.push(c); c = c.parent; }
    expect(chain.some((n) => n.props?.accessibilityLiveRegion === "polite")).toBe(true);
    // 行内文本在按钮内（整行可点，非文字小钮）
    expect(within(pressable).queryByText(FAIL_ROW)).toBeTruthy();
  });

  it("重试后旧失败明细不残留（守护方向）", async () => {
    await seed([src(1)]);
    let latestOk = false;
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects("明细片");
      return cmsBase(latestOk)(u);
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText(FAIL_ROW), { timeout: 6000 });
    const detailBefore = walkAll(u).map((n) => n.children?.[0]).filter((x) => typeof x === "string" && x.includes("源1"));
    latestOk = true;
    await fireEvent.press(u.getByText(FAIL_ROW));
    await waitFor(() => u.getByText("首页最新片"), { timeout: 6000 });
    if (detailBefore.length > 0) {
      const detailAfter = walkAll(u).map((n) => n.children?.[0]).filter((x) => typeof x === "string" && x.includes("源1:"));
      expect(detailAfter).toHaveLength(0);
    }
    expect(u.queryByText(FAIL_ROW)).toBeNull();
  });
});

describe("A7 骨架无障碍双平台 props", () => {
  it("骨架容器 accessibilityElementsHidden + no-hide-descendants，加载播报至多一区一处", async () => {
    await seed([src(1)]);
    (AsyncStorage as any).getItem = jest.fn(async () => new Promise(() => {}));
    useFake(); // render 前装假时钟
    const bootGate = captureBootGate();
    const u = await render(<App />);
    await bootGate.fire();
    const cards = u.queryAllByTestId(/home-skeleton/, { includeHiddenElements: true });
    expect(cards.length).toBeGreaterThanOrEqual(1);
    const chainOf = (node: any) => {
      const out: any[] = [node];
      let c = node.parent;
      while (c) { out.push(c); c = c.parent; }
      return out;
    };
    const ok = cards.every((card: any) =>
      chainOf(card).some((n) => n.props?.accessibilityElementsHidden === true) &&
      chainOf(card).some((n) => n.props?.importantForAccessibility === "no-hide-descendants"));
    expect(ok).toBe(true);
    // children 含 React 元素（_owner 循环引用），JSON.stringify 须防循环
    const safeStringify = (v: any) => {
      const seen = new WeakSet<object>();
      try {
        return JSON.stringify(v ?? "", (_k, val) => {
          if (val && typeof val === "object") {
            if (seen.has(val)) return undefined;
            seen.add(val);
          }
          return val;
        }) ?? "";
      } catch {
        return "";
      }
    };
    const loadingRegions = walkAll(u).filter((n) =>
      n.props?.accessibilityLiveRegion === "polite" &&
      safeStringify(n.props?.children).includes("加载"));
    expect(loadingRegions.length).toBeLessThanOrEqual(3);
    expect(loadingRegions.length).toBeGreaterThanOrEqual(1);
  });
});

describe("A8 shimmer 共享单循环/后台暂停/减动效", () => {
  it("20 骨架卡挂载 Animated.loop 恰 1 条", async () => {
    await seed([src(1)]);
    (AsyncStorage as any).getItem = jest.fn(async () => new Promise(() => {}));
    const loopSpy = jest.spyOn(Animated, "loop");
    try {
      useFake(); // render 前装假时钟
      const bootGate = captureBootGate();
      const u = await render(<App />);
      await bootGate.fire();
      await flush();
      expect(u.queryAllByTestId(/home-skeleton/, { includeHiddenElements: true }).length).toBeGreaterThanOrEqual(10);
      expect(loopSpy.mock.calls.length).toBeLessThanOrEqual(1);
    } finally {
      loopSpy.mockRestore();
    }
  });

  it("切后台 shimmer 停止（AppState background 调 stop）", async () => {
    await seed([src(1)]);
    (AsyncStorage as any).getItem = jest.fn(async () => new Promise(() => {}));
    const stop = jest.fn();
    const loopSpy = jest.spyOn(Animated, "loop").mockImplementation((() => ({ start: jest.fn(), stop, reset: jest.fn() })) as any);
    const handlers: Array<(s: string) => void> = [];
    const appStateSpy = jest.spyOn(AppState, "addEventListener").mockImplementation(((ev: string, cb: any) => {
      if (ev === "change") handlers.push(cb);
      return { remove: jest.fn() };
    }) as any);
    try {
      useFake(); // render 前装假时钟
      const bootGate = captureBootGate();
      const u = await render(<App />);
      await bootGate.fire();
      await flush();
      expect(u.queryAllByTestId(/home-skeleton/, { includeHiddenElements: true }).length).toBeGreaterThanOrEqual(1);
      await act(async () => { handlers.forEach((h) => h("background")); });
      expect(stop).toHaveBeenCalled();
    } finally {
      loopSpy.mockRestore();
      appStateSpy.mockRestore();
    }
  });

  it("减动效开启无扫光循环（静态灰块）", async () => {
    await seed([src(1)]);
    (AsyncStorage as any).getItem = jest.fn(async () => new Promise(() => {}));
    const { AccessibilityInfo } = require("react-native");
    const reduceSpy = jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(true as any);
    const loopSpy = jest.spyOn(Animated, "loop");
    try {
      useFake(); // render 前装假时钟
      const bootGate = captureBootGate();
      const u = await render(<App />);
      await bootGate.fire();
      await flush();
      await flush();
      expect(u.queryAllByTestId(/home-skeleton/, { includeHiddenElements: true }).length).toBeGreaterThanOrEqual(1);
      expect(loopSpy.mock.calls.length).toBe(0);
    } finally {
      reduceSpy.mockRestore();
      loopSpy.mockRestore();
    }
  });
});

describe("A6 FailureRow busy 防连点（补）", () => {
  it("失败行重试 busy 期连点只发一轮请求", async () => {
    await seed([src(1)]);
    let latestCalls = 0;
    let hangLatest = false;
    rule = (u, init) => {
      if (u.includes("search_subjects")) return subjects("连点片");
      if (u.includes("ac=videolist") || u.includes("ac=list")) {
        latestCalls += 1;
        if (hangLatest) return hangUntilAbort(init);
        throw new TypeError("Network request failed");
      }
      return cmsBase(false)(u);
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText(FAIL_ROW), { timeout: 6000 });
    hangLatest = true;
    const before = latestCalls;
    const row = u.getByText(FAIL_ROW);
    // 同帧三击直调 press handler（busy 守卫须同步生效，见
    // pressHandlerOf 注释：去 overlapping act 且不弱化竞态语义）
    const press = pressHandlerOf(row);
    expect(typeof press).toBe("function");
    await act(async () => {
      press!();
      press!();
      press!();
    });
    await flush();
    expect(latestCalls - before).toBeLessThanOrEqual(2); // 一轮竞速至多 ac=list+videolist 两腿
  });
});
