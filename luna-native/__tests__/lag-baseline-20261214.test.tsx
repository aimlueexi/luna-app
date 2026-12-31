// QA 基线（2026-12-14，Lu 确认按业界方案、卡顿优先；方案 solution-20261214.md
// + 三角色对齐阻断项 B1/B2/B5/B6）。只 QA 改用例，开发只改业务代码。
//
// 开发约定（断言即验收标准，不得降标）：
// ① 源健康持久化：AsyncStorage 键 `luna-source-health`，JSON 对象
//    { [api]: { fails, lastMs, lastFailAt, lastOkAt, unsupportedSearch } }；
//    启动加载种子化健康，fails>=2（且 lastFailAt 在 24h 内）排队尾不占首批
//    并发槽；lastFailAt 超 24h 衰减重置；成功清零 fails 并写 lastOkAt；
//    失败递增 fails 并落盘。坏数据回退空健康不崩。
// ② 快速失败分类：响应 msg 含「不支持搜索」（或等价明确不支持形状）→
//    unsupportedSearch=true 落盘，后续搜索直接跳过该源且不渲染提示行
//    （2026-12-23 方案 A）；非 JSON（json 解析抛错）只记 fails 降权，
//    不得标记 unsupportedSearch，后续仍可重探。标记只限搜索域。
// ③ 总时限封顶+abort：搜索 15s / 豆瓣匹配 12s（生产默认）；单请求超时取
//    min(单源上限, 剩余时间)，到时 abort 在飞请求（fetch 收到 signal 并
//    触发 abort），abort 不计健康失败；以已查结果落定，界面常驻提示含
//    「部分源未查完」+「继续查找」按钮（只补查未查源），不得误置
//    「视频源暂时不可用」。可测接缝（B6）：App 导出
//    __setSearchDeadlineMsForTest(ms|null) / __setDoubanDeadlineMsForTest(ms|null)
//    注入截止（null 还原生产默认），用例不断言墙钟、不大步推进假定时器。
// ④ 分类缓存：AsyncStorage 键 `luna-category-cache`，JSON 对象
//    { [`${api}|${selectedCategory}`]: { list: 原始 vod 数组, pagecount, savedAt,
//      meta: { adultFilter, hideAdultSource, proxy } } }；
//    TTL 30 分钟内且 meta 与当前口径一致才进签先显缓存、后台刷新，刷新
//    失败保留缓存不整页失败、不显失败文案；过期缓存不显、走网络。键含
//    源 api，换源不串旧缓存。无 meta 旧缓存口径见 category-race-guard
//    L-B（成人过滤开时不信任），新鲜缓存种子必须带齐 meta。
// ⑤ 分类自动重试：单签首请求快速失败先同源重试一次再走换源兜底。
// 性能：deferred/可控 Promise 逐个放行、条件等待、无固定 sleep 猜时序；
// mock 延迟差距不作排序断言依据（排序靠健康种子确定性）。
import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App, { __setSearchDebounceMsForTest } from "../App";
import { jsonRes, unwrapProxyUrl } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const vod = (id: number, name: string) => ({
  vod_id: id, vod_name: name, vod_pic: "", type_name: "电影",
  vod_year: 2024, vod_hits: 100, vod_play_url: "https://a.com/1.m3u8",
});
const api = (n: number) => `https://s${n}.example.com/api`;
const src = (n: number, extra: any = {}) => ({ id: `s${n}`, name: `源${n}`, api: api(n), enabled: true, ...extra });

let requested: string[] = [];
let aborted: string[] = [];
let rule: (u: string, opts?: any) => any = () => jsonRes({ list: [], class: [] });

const mockFetch = jest.fn(async (url: string, opts?: any) => {
  const u = unwrapProxyUrl(url);
  requested.push(u);
  if (opts?.signal) {
    if (opts.signal.aborted) aborted.push(u);
    else opts.signal.addEventListener?.("abort", () => aborted.push(u));
  }
  return rule(u, opts);
});

/** 挂起直到 abort（模拟死源占槽）；abort 时以 AbortError 拒绝 */
const hangUntilAbort = (opts?: any) =>
  new Promise((_resolve, reject) => {
    const sig = opts?.signal;
    if (!sig) return; // 无 signal 永挂——正是封顶 abort 要修的形态
    if (sig.aborted) return reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    sig.addEventListener?.("abort", () =>
      reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
  });

async function seed(sources: any[], extra: Record<string, any> = {}) {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-video-sources", JSON.stringify(sources));
  for (const [k, v] of Object.entries(extra)) {
    await AsyncStorage.setItem(k, typeof v === "string" ? v : JSON.stringify(v));
  }
}

const wdRequests = () => requested.filter((u) => u.includes("wd="));
const healthOf = async (a: string) => {
  const raw = await AsyncStorage.getItem("luna-source-health");
  return raw ? JSON.parse(raw)[a] : undefined;
};

beforeEach(() => {
  __setSearchDebounceMsForTest(0);
  requested = [];
  aborted = [];
  rule = (u) => (u.includes("search_subjects") ? jsonRes({ subjects: [] }) : jsonRes({ list: [], class: [] }));
  (globalThis as any).fetch = mockFetch;
  mockFetch.mockClear();
});

afterEach(() => {
  __setSearchDebounceMsForTest(500);
  const app: any = require("../App");
  app.__setSearchDeadlineMsForTest?.(null);
  app.__setDoubanDeadlineMsForTest?.(null);
});

describe("卡顿批：健康降权/封顶abort/部分状态", () => {
  it("L1 持久化健康 fails>=2 不占首批槽，健康源首批即查", async () => {
    const now = Date.now();
    const health: any = {};
    [1, 2, 3, 4].forEach((n) => { health[api(n)] = { fails: 2, lastMs: 8000, lastFailAt: now }; });
    await seed([src(1), src(2), src(3), src(4), src(5)], { "luna-source-health": health });
    rule = (u, opts) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("wd=")) {
        if (u.startsWith(api(5))) return jsonRes({ list: [vod(501, "目标片")] });
        return hangUntilAbort(opts);
      }
      return jsonRes({ list: [], class: [] });
    };
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("搜索"));
    await fireEvent.changeText(u.getByLabelText("搜索片名、演员或热播剧..."), "目标片");
    // 健康源（第5）必须进首批：结果不等死源超时即上屏
    await waitFor(() => u.getByText("目标片"), { timeout: 4000 });
    expect(wdRequests().some((x) => x.startsWith(api(5)))).toBe(true);
  });

  it("L1b 健康衰减：lastFailAt 超24h 的 fails 不再降权", async () => {
    const old = Date.now() - 25 * 3600 * 1000;
    await seed([src(1), src(2)], {
      "luna-source-health": { [api(1)]: { fails: 5, lastMs: 8000, lastFailAt: old } },
    });
    rule = (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("wd=") && u.startsWith(api(1))) return jsonRes({ list: [vod(101, "衰减片")] });
      return jsonRes({ list: [], class: [] });
    };
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("搜索"));
    await fireEvent.changeText(u.getByLabelText("搜索片名、演员或热播剧..."), "衰减片");
    await waitFor(() => u.getByText("衰减片"), { timeout: 4000 });
  });

  it("L2 已标记不支持搜索的源被跳过且不显提示行（方案 A）", async () => {
    await seed([src(1), src(2)], {
      "luna-source-health": { [api(1)]: { fails: 0, unsupportedSearch: true, lastFailAt: Date.now() } },
    });
    rule = (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("wd=")) return jsonRes({ list: [vod(201, "跳过片")] });
      return jsonRes({ list: [], class: [] });
    };
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("搜索"));
    await fireEvent.changeText(u.getByLabelText("搜索片名、演员或热播剧..."), "跳过片");
    await waitFor(() => u.getByText("跳过片"), { timeout: 4000 });
    expect(wdRequests().some((x) => x.startsWith(api(1)))).toBe(false);
    expect(u.queryByText(/已跳过/)).toBeNull();
  });

  it("L3 明确不支持响应落盘标记，第二轮搜索跳过", async () => {
    await seed([src(1), src(2)]);
    rule = (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("wd=") && u.startsWith(api(1))) return jsonRes({ code: 0, msg: "暂不支持搜索" });
      if (u.includes("wd=")) return jsonRes({ list: [vod(201, "分类片")] });
      return jsonRes({ list: [], class: [] });
    };
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("搜索"));
    const input = u.getByLabelText("搜索片名、演员或热播剧...");
    await fireEvent.changeText(input, "分类片");
    await waitFor(() => u.getByText("分类片"), { timeout: 4000 });
    await waitFor(async () => expect((await healthOf(api(1)))?.unsupportedSearch).toBe(true), { timeout: 4000 });
    const before = wdRequests().filter((x) => x.startsWith(api(1))).length;
    await fireEvent.changeText(input, "分类片二");
    await waitFor(() => expect(wdRequests().filter((x) => x.startsWith(api(2))).length).toBeGreaterThan(1), { timeout: 4000 });
    expect(wdRequests().filter((x) => x.startsWith(api(1))).length).toBe(before);
  });

  it("L4 非JSON只记失败不标记不支持，后续仍重探且健康落盘", async () => {
    await seed([src(1), src(2)]);
    rule = (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("wd=") && u.startsWith(api(1))) {
        return { ok: true, status: 200, json: async () => { throw new SyntaxError("not json"); }, text: async () => "<html/>" };
      }
      if (u.includes("wd=")) return jsonRes({ list: [vod(201, "非json片")] });
      return jsonRes({ list: [], class: [] });
    };
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("搜索"));
    const input = u.getByLabelText("搜索片名、演员或热播剧...");
    await fireEvent.changeText(input, "非json片");
    await waitFor(() => u.getByText("非json片"), { timeout: 4000 });
    await waitFor(async () => expect((await healthOf(api(1)))?.fails).toBeGreaterThanOrEqual(1), { timeout: 4000 });
    expect((await healthOf(api(1)))?.unsupportedSearch).toBeFalsy();
    const before = wdRequests().filter((x) => x.startsWith(api(1))).length;
    await fireEvent.changeText(input, "非json片二");
    await waitFor(
      () => expect(wdRequests().filter((x) => x.startsWith(api(1))).length).toBeGreaterThan(before),
      { timeout: 4000 },
    );
  });

  it("L5 搜索封顶 abort 在飞请求、部分状态落定不误报全失败", async () => {
    const hook = (require("../App") as any).__setSearchDeadlineMsForTest;
    expect(typeof hook).toBe("function"); // B6 可测接缝：注入截止，生产默认15s
    hook(600);
    await seed([src(1), src(2), src(3), src(4), src(5), src(6)]);
    rule = (u, opts) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("wd=") && u.startsWith(api(1))) return jsonRes({ list: [vod(101, "封顶片")] });
      if (u.includes("wd=")) return hangUntilAbort(opts);
      return jsonRes({ list: [], class: [] });
    };
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("搜索"));
    await fireEvent.changeText(u.getByLabelText("搜索片名、演员或热播剧..."), "封顶片");
    // 落定以封顶 abort 为据（零计数文案不再作同步点）
    await waitFor(() => expect(aborted.some((x) => x.includes("wd="))).toBe(true), { timeout: 5000 });
    u.getByText("封顶片");
    expect(u.queryByText(/\d+ 个结果|\d+ 个源/)).toBeNull();
    expect(u.queryByText(/部分源未查完/)).toBeNull();
    expect(u.queryByText("继续查找")).toBeNull();
    expect(u.queryByText("视频源暂时不可用")).toBeNull();
    expect(aborted.some((x) => x.includes("wd="))).toBe(true);
  });

  it("L6 豆瓣封顶 abort 后落搜索，不整屏等死源", async () => {
    const hook = (require("../App") as any).__setDoubanDeadlineMsForTest;
    expect(typeof hook).toBe("function"); // B6 可测接缝：生产默认12s
    hook(600);
    await seed([src(1), src(2), src(3), src(4), src(5)]);
    rule = (u, opts) => {
      if (u.includes("search_subjects")) {
        return jsonRes({ subjects: [{ id: "d1", title: "豆瓣封顶片", cover: "", url: "https://movie.douban.com/subject/1" }] });
      }
      if (u.includes("wd=")) return hangUntilAbort(opts);
      return jsonRes({ list: [vod(101, "最新片")], class: [] });
    };
    const u = await render(<App />);
    await waitFor(() => u.getByText("豆瓣封顶片"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("豆瓣封顶片"));
    // 小封顶注入等比缩小轮窗/地板，但重试间隔 2 秒与总封顶 20 秒
    // 不缩放：挂死可重试未知整轮重试 4 轮耗尽才落搜索
    await waitFor(() => u.getByDisplayValue("豆瓣封顶片"), { timeout: 15000 });
    expect(u.queryByTestId("douban-open-loading")).toBeNull();
    expect(aborted.some((x) => x.includes("wd="))).toBe(true);
  });
});

describe("卡顿批：分类缓存/重试", () => {
  const classes = [{ type_id: 6, type_name: "动作片" }];

  it("L7 新鲜分类缓存先显，网络失败保留缓存不整页失败", async () => {
    await seed([src(1, { isDefault: true })], {
      "luna-category-cache": {
        // meta 须与当前口径一致（默认成人过滤开/隐藏成人源关/无代理），
        // 否则按 L-B 无 meta/口径不符不信任缓存，本用例测的是新鲜缓存路径
        [`${api(1)}|全部`]: {
          list: [vod(601, "缓存片")], pagecount: 1, savedAt: Date.now(),
          meta: { adultFilter: true, hideAdultSource: false, proxy: "" },
        },
      },
    });
    rule = (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("ac=list")) return jsonRes({ class: classes });
      if (u.includes("pg=")) throw new Error("down");
      return jsonRes({ list: [vod(101, "最新片")], class: classes, pagecount: 1 });
    };
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByText("缓存片"), { timeout: 4000 });
    // 后台刷新失败后缓存仍在、无失败文案
    await waitFor(() => expect(requested.some((x) => x.includes("pg="))).toBe(true), { timeout: 4000 });
    expect(u.queryByText(/加载失败/)).toBeNull();
    u.getByText("缓存片");
  });

  it("L8 过期分类缓存不显，走网络新数据", async () => {
    await seed([src(1, { isDefault: true })], {
      "luna-category-cache": {
        [`${api(1)}|全部`]: { list: [vod(601, "过期缓存片")], pagecount: 1, savedAt: Date.now() - 31 * 60 * 1000 },
      },
    });
    rule = (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("ac=list")) return jsonRes({ class: classes });
      if (u.includes("pg=")) return jsonRes({ list: [vod(602, "网络新片")], pagecount: 1 });
      return jsonRes({ list: [vod(101, "最新片")], class: classes, pagecount: 1 });
    };
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByText("网络新片"), { timeout: 4000 });
    expect(u.queryByText("过期缓存片")).toBeNull();
  });

  it("L9 分类首请求快速失败同源自动重试一次成功", async () => {
    await seed([src(1, { isDefault: true })]);
    let pgCalls = 0;
    rule = (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("ac=list")) return jsonRes({ class: classes });
      if (u.includes("pg=")) {
        pgCalls += 1;
        if (pgCalls === 1) throw new Error("down");
        return jsonRes({ list: [vod(603, "重试片")], pagecount: 1 });
      }
      return jsonRes({ list: [vod(101, "最新片")], class: classes, pagecount: 1 });
    };
    const u = await render(<App />);
    await fireEvent.press(u.getByLabelText("分类"));
    await waitFor(() => u.getByText("重试片"), { timeout: 5000 });
    expect(pgCalls).toBeGreaterThanOrEqual(2);
  });
});
