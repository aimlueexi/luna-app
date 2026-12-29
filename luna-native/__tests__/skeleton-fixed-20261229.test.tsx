// QA 修前红用例（2026-12-29 三项整批③，Lu 已确认原型
// your_files/skeleton-prototype-20261229.png）。只写测试不改业务代码。
// 原型口径：最新上映区固定 254dp（标题行 46 + 卡行 208）、豆瓣 chips
// 行 54 先占位（标签未落定显同高骨架 chip、落定原地换真 chip）、
// 默认源先上屏、快源后到原地换卡补齐至 12，补齐全程豆瓣区顶边 Δ0。
// 约定接口（Developer 按此实现）：
// 1) data.fetchSourceLatest(..., {targetCount:12, onProvisional})：
//    默认源慢于快源、快源先回满 12 时，快源不得抢先终局上屏；须等
//    默认源先经 onProvisional 暂定上屏，其后快源满 12 终局替换。
//    默认源空/失败时不得死等：快源满 12 照常终局、无默认暂定回调。
//    审查 High 追加：默认源挂起不落定时门控亦须有界——截止取
//    topUpDeadlineMs，截止前扣住、截止后快源满 12 终局放行，
//    不等默认源自身 TIMEOUT_LIST、无默认暂定。
// 2) 首页最新上映区容器（标题+卡行外层）固定 height 或 minHeight
//    恰 254，骨架态与补齐后真卡态同高（补齐不顶动下方豆瓣区）。
// 3) 豆瓣标签未落定时 chips 骨架行 testID="home-skeleton-douban-chips"
//    先占位：行有效高 54（height/minHeight 54，或 44 + marginBottom
//    10），内含 >=3 个 44 高骨架 pill，不显默认标签文字、不可点。
// mock 手法参考 residual-fix-app-20261226（seed/gate/慢水合定格）与
// startup-player-controls-20261225（fetchSourceLatest 暂定回调）。
import { act, cleanup, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { StyleSheet } from "react-native";
import App from "../App";
import { fetchSourceLatest, setProxyBases } from "../src/data";
import { unwrapProxyUrl } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const res = (body: any, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (_k: string) => null },
  json: async () => body,
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});
let vodSeq = 12000;
const vod = (name: string, extra: any = {}) => ({
  vod_id: extra.vod_id ?? ++vodSeq, vod_name: name, vod_pic: "",
  type_name: "电视剧", vod_year: 2024, vod_hits: 10,
  vod_play_url: "第1集$https://a.com/1.m3u8", ...extra,
});
const vods = (prefix: string, n: number) =>
  Array.from({ length: n }, (_, i) => vod(`${prefix}${i + 1}`));
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Entry = { u: string };
let requested: Entry[] = [];
let rule: (u: string, init?: any) => any = () => res({ list: [], class: [] });

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
type Gate = ReturnType<typeof deferred<any>> & { done: boolean };
const gates: Gate[] = [];
const gate = () => {
  const g = deferred<any>() as Gate;
  g.done = false;
  gates.push(g);
  return g.promise;
};
const resolveGate = (g: Gate, v: any) => { if (!g.done) { g.done = true; g.resolve(v); } };

const mockFetch = jest.fn(async (url: string, init?: any) => {
  const u = unwrapProxyUrl(url);
  requested.push({ u });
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
const subjects = (title: string) =>
  res({ subjects: [{ id: "d1", title, cover: "", url: "https://movie.douban.com/subject/1", year: 2024 }] });

const descendants = (node: any): any[] => {
  const out: any[] = [];
  const walk = (n: any) => {
    if (!n || typeof n !== "object") return;
    out.push(n);
    (n.children || []).forEach(walk);
  };
  walk(node);
  return out;
};
const ancestorsOf = (node: any): any[] => {
  const out: any[] = [];
  let cur = node;
  while (cur) { out.push(cur); cur = cur.parent; }
  return out;
};
const flat = (style: any): any => StyleSheet.flatten(style) || {};
const flush = async (rounds = 8) => {
  for (let i = 0; i < rounds; i++) await act(async () => { await Promise.resolve(); });
};
const useFake = () =>
  jest.useFakeTimers({
    doNotFake: [
      "requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
      "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime",
    ] as any,
  });
// unknown 只读骨架壳定格（同 residual-fix-app）：捕获品牌门 3000 回调单独触发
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

beforeEach(() => {
  requested = [];
  gates.length = 0;
  rule = (u) => (u.includes("search_subjects") ? res({ subjects: [] }) : res({ list: [], class: [] }));
  setProxyBases("", "");
  (globalThis as any).fetch = mockFetch;
  mockFetch.mockClear();
});
afterEach(async () => {
  rule = (u) => (u.includes("search_subjects") ? res({ subjects: [] }) : res({ list: [], class: [] }));
  for (let i = 0; i < 8; i++) {
    gates.forEach((g) => resolveGate(g, res({ list: [], class: [] })));
    await act(async () => {});
    if (gates.every((g) => g.done)) break;
  }
  jest.clearAllTimers();
  jest.useRealTimers();
  setProxyBases("", "");
  (AsyncStorage as any).getItem = origGetItem;
  await act(async () => { cleanup(); });
});

// ================= ① 默认源先上屏、快源后换 =================
describe("① fetchSourceLatest 默认源先暂定上屏、快源满12后替换", () => {
  const src = (id: string, extra: any = {}) => ({
    id, name: `源${id}`, api: `https://${id}.example.com/api`, enabled: true, ...extra,
  });

  it("默认源慢于快源满12：快源先到不得抢先终局，默认暂定在先、快源终局在后", async () => {
    // 默认源 videolist 被门控（慢），快源立即回满 12
    rule = (u) => {
      if (u.includes("default.example.com")) {
        if (u.includes("ac=videolist")) return gate();
        return res({ list: [], class: [] });
      }
      if (u.includes("ac=videolist")) return res({ list: vods("快片", 12), class: [] });
      return res({ list: [], class: [] });
    };
    const events: string[] = [];
    let settled = false;
    const p = (fetchSourceLatest as any)(
      [src("default", { isDefault: true }), src("fast")], true, false,
      {
        targetCount: 12,
        topUpDeadlineMs: 5000,
        onProvisional: (r: any) => events.push(`provisional:${r.source?.id}:${r.items.length}`),
      },
    ).then((r: any) => {
      settled = true;
      events.push(`final:${r.source?.id}:${r.items.length}`);
      return r;
    });
    try {
      // 快源满 12 已有充分时间到达（门控默认源仍未回）：不得已终局、
      // 不得先发快源暂定——默认源先上屏
      await delay(300);
      expect(settled).toBe(false);
      expect(events).toEqual([]);
      // 放行默认源回 5 条：先暂定上屏，随后快源满 12 终局替换
      gates.forEach((g) => resolveGate(g, res({ list: vods("默认片", 5), class: [] })));
      const r: any = await p;
      expect(events).toEqual(["provisional:default:5", "final:fast:12"]);
      expect(r.source?.id).toBe("fast");
      expect(r.items).toHaveLength(12);
      expect(r.items[0].title).toBe("快片1");
    } finally {
      gates.forEach((g) => resolveGate(g, res({ list: vods("默认片", 5), class: [] })));
      await p.catch(() => {});
    }
  }, 15000);

  it("审查High：默认源挂起不落定，快源满12在门控截止300ms后终局且无默认暂定", async () => {
    // 默认源 videolist 门控挂起（不落定），快源立即回满 12；
    // 门控截止 topUpDeadlineMs=300：截止前扣住不终局，截止后
    // 须放行快源终局，不得等默认源 TIMEOUT_LIST（10 秒）才落定
    rule = (u) => {
      if (u.includes("default.example.com")) {
        if (u.includes("ac=videolist")) return gate();
        return res({ list: [], class: [] });
      }
      if (u.includes("ac=videolist")) return res({ list: vods("快片", 12), class: [] });
      return res({ list: [], class: [] });
    };
    useFake();
    const events: string[] = [];
    let settled = false;
    const p = (fetchSourceLatest as any)(
      [src("default", { isDefault: true }), src("fast")], true, false,
      {
        targetCount: 12,
        topUpDeadlineMs: 300,
        onProvisional: (r: any) => events.push(`provisional:${r.source?.id}:${r.items.length}`),
      },
    ).then((r: any) => {
      settled = true;
      events.push(`final:${r.source?.id}:${r.items.length}`);
      return r;
    });
    try {
      // 快源满 12 已到达、未到截止 300：仍扣住，无暂定无终局
      await jest.advanceTimersByTimeAsync(150);
      expect(settled).toBe(false);
      expect(events).toEqual([]);
      // 越过截止（推进至 1000，远小于默认源 10 秒超时）：已终局
      await jest.advanceTimersByTimeAsync(850);
      expect(settled).toBe(true);
      const r: any = await p;
      expect(r.source?.id).toBe("fast");
      expect(r.items).toHaveLength(12);
      expect(r.items[0].title).toBe("快片1");
      // 无默认暂定：事件只有快源终局
      expect(events).toEqual(["final:fast:12"]);
      expect(events.filter((e) => e.startsWith("provisional:default"))).toEqual([]);
    } finally {
      gates.forEach((g) => resolveGate(g, res({ list: vods("默认片", 5), class: [] })));
      await p.catch(() => {});
    }
  }, 15000);

  it("守护：默认源空时不死等，快源满12照常终局且无默认暂定", async () => {
    rule = (u) => {
      if (u.includes("default.example.com")) return res({ list: [], class: [] });
      if (u.includes("ac=videolist")) return res({ list: vods("快片", 12), class: [] });
      return res({ list: [], class: [] });
    };
    const provisional: any[] = [];
    const r: any = await (fetchSourceLatest as any)(
      [src("default", { isDefault: true }), src("fast")], true, false,
      { targetCount: 12, topUpDeadlineMs: 5000, onProvisional: (x: any) => provisional.push(x) },
    );
    expect(r.source?.id).toBe("fast");
    expect(r.items).toHaveLength(12);
    expect(provisional.filter((x) => x.source?.id === "default")).toEqual([]);
  }, 15000);

  it("守护：默认源失败时不死等，快源满12照常终局且无默认暂定", async () => {
    rule = (u) => {
      if (u.includes("default.example.com")) throw new TypeError("Network request failed");
      if (u.includes("ac=videolist")) return res({ list: vods("快片", 12), class: [] });
      return res({ list: [], class: [] });
    };
    const provisional: any[] = [];
    const r: any = await (fetchSourceLatest as any)(
      [src("default", { isDefault: true }), src("fast")], true, false,
      { targetCount: 12, topUpDeadlineMs: 5000, onProvisional: (x: any) => provisional.push(x) },
    );
    expect(r.source?.id).toBe("fast");
    expect(r.items).toHaveLength(12);
    expect(provisional.filter((x) => x.source?.id === "default")).toEqual([]);
  }, 15000);
});

// ================= ② 最新区容器固定 254 =================
describe("② 首页最新上映区容器固定254dp（骨架/补齐同高不顶动）", () => {
  const latestSectionHeights = (u: any) => {
    const title = u.getByText("最新上映");
    return ancestorsOf(title).map((n) => {
      const s = flat(n.props?.style);
      return s.height === 254 || s.minHeight === 254;
    });
  };

  it("骨架态与补齐12条后，最新区容器均有 height/minHeight 恰254", async () => {
    await seed([{ id: "s1", name: "源1", api: "https://s1.example.com/api", enabled: true, isDefault: true }]);
    rule = (u) => {
      if (u.includes("search_subjects")) return subjects("豆瓣片");
      return gate(); // CMS 最新上映挂起：骨架态
    };
    const u = await render(<App />);
    await waitFor(
      () => expect(u.queryAllByTestId("home-skeleton-latest", { includeHiddenElements: true }).length)
        .toBeGreaterThanOrEqual(1),
      { timeout: 6000 },
    );
    // 骨架态：标题祖先链含固定 254 容器（标题行46+卡行208）
    expect(latestSectionHeights(u)).toContain(true);
    // 补齐：放行 CMS 回满 12，真卡上屏后容器仍恰 254（豆瓣区不被顶动）
    await act(async () => {
      gates.forEach((g) => resolveGate(g, res({ list: vods("最新片", 12), class: [] })));
    });
    await waitFor(() => u.getByText("最新片1"), { timeout: 6000 });
    await flush();
    expect(latestSectionHeights(u)).toContain(true);
  }, 15000);
});

// ================= ③ 豆瓣 chips 骨架占位 =================
describe("③ 豆瓣标签未落定 chips骨架行54先占位", () => {
  it("慢水合标签未落定：chips骨架行54占位、>=3骨架pill、不显默认标签不可点", async () => {
    await seed(
      [{ id: "s1", name: "源1", api: "https://s1.example.com/api", enabled: true, isDefault: true }],
      { "luna-language": "en", "luna-douban-movie-tags": ["热门", "最新", "豆瓣高分"] },
    );
    (AsyncStorage as any).getItem = jest.fn(async (k: string) => {
      if (k === "luna-douban-movie-tags" || k === "luna-language") return new Promise(() => {});
      return origGetItem(k);
    });
    useFake(); // render 前装假时钟
    const bootGate = captureBootGate();
    const u = await render(<App />);
    await bootGate.fire(); // unknown 骨架壳定格，标签仍未落定
    // 真 chips 不得冒充：默认标签文字/可点标签均不在场
    expect(u.queryByText("热门", { includeHiddenElements: true })).toBeNull();
    expect(u.queryByText("Hot", { includeHiddenElements: true })).toBeNull();
    expect(u.queryByLabelText("热门", { includeHiddenElements: true })).toBeNull();
    // chips 骨架行先占位 54（同真 chips 行 44+10，网格不下移）
    const row: any = u.queryByTestId("home-skeleton-douban-chips", { includeHiddenElements: true });
    expect(row).toBeTruthy();
    const s = flat(row.props?.style);
    const effH = s.height === 54 || s.minHeight === 54
      ? 54
      : Math.max(s.height || 0, s.minHeight || 0) + (s.marginBottom || 0);
    expect(effH).toBe(54);
    // 行内 >=3 个 44 高骨架 pill（同真 chip 高），且无文字节点
    const nodes = descendants(row);
    const pills = nodes.filter((n) => {
      const ns = flat(n.props?.style);
      return ns.height === 44 || ns.minHeight === 44;
    });
    expect(pills.length).toBeGreaterThanOrEqual(3);
    const texts = nodes
      .flatMap((n) => (Array.isArray(n.children) ? n.children : []))
      .filter((c: any) => typeof c === "string" && c.trim() !== "");
    expect(texts).toEqual([]);
  }, 15000);
});
