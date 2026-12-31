// QA 用例（测试先行，2026-12-21 五问题整批·单元/组件层）
// 变更单 ~/workspace/ops-system/changes/20261221-five-problems.md
// 方案 ~/workspace/proactivity/2026-12-21-five-problems/architect-scheme.md
// Lu 确认：D1 池启动后 2 秒（最坏约 2.6 秒）；D2 重试保留慢源 8 秒；
// D3 父签竞速并发 2+递补；D4/D5 架构师推荐（loading 不另设切换钮、
// 失败原因分粒度）；原型失败态保留顶栏+控制行置灰。
//
// 给 Developer 的可测契约（本文件）：
// P1 fetchDouban(endpoint,type,tag,signal?)：有代理时直连+代理竞速，
//    先行路 800ms 未回/先失败/空 subjects 立即对冲另一路；有路由记忆
//    时记忆路先行但最多独占 800ms；胜出路由记入 luna-source-routes
//    同表（豆瓣键，background 也记）；signal abort 真中止且不记路由；
//    两路都空回 []，两路都网络失败才抛错；无代理直连单路。
// P3 PlaybackFailureActions 受控：props labels/switchDisabled/
//    switchHidden?/busyAction("retry"|"switch"|null)/onAction(action)；
//    组件不自持 busy；busy 中返回永不禁用；busyAction 清零即恢复可点
//    （回调早退/同 tick 落失败/下层错误层均不锁死）。
// P4 sanitizeCmsClasses 规范化输出 {type_id:string,type_name:string,
//    type_pid:string}：数字 id/pid 转字符串，pid 缺失/非法/自指记 ""，
//    多余字段不透传；旧缓存（freshCachedClasses）同口径读入。
// P5 PlayerSkeletonView 播放器同布局 testID：player-skeleton（根，沿用）
//    /player-skeleton-video（16:9 视频区）/player-skeleton-topbar
//    （返回+标题·第N集+音量/画中画）/player-skeleton-controls（进度+
//    控制行）/player-skeleton-below（标题/元信息/源卡/选集）；取址中
//    与失败态顶栏+控制行保留、不可用控件 accessibilityState.disabled
//    置灰不消失，返回真可用；loading 无「切换最快源」钮（D4，池已自动
//    跑）；失败三按钮在视频区内、原因文案分粒度（D5，见 App 层用例）。
// 性能（章程规范7）：假时钟+deferred 门控，条件等待，无固定真实 sleep。
import { act, cleanup, fireEvent, render } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import {
  fetchDouban,
  freshCachedClasses,
  getSourceRoutes,
  sanitizeCmsClasses,
  setProxyBases,
  setSourceRoutes,
} from "../src/data";
import { PlaybackFailureActions, PlayerSkeletonView } from "../src/PlaybackFailure";
import { tr, trf } from "../src/i18n";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const PROXY = "https://proxy.example.com";
const DOUBAN_KEY = "https://movie.douban.com/j/search_subjects";
const jsonRes = (body: any, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => "",
});
const subjects = (title: string) => ({ subjects: [{ id: "d1", title, cover: "", rate: "8.0" }] });
const hangUntilAbort = (init?: any) =>
  new Promise((_res, rej) => {
    const sig = init?.signal;
    if (sig?.aborted) rej(new Error("AbortError"));
    else sig?.addEventListener?.("abort", () => rej(new Error("AbortError")));
  });

type Leg = "direct" | "proxy";
let legCalls: Leg[] = [];
let legRule: (leg: Leg, init?: any) => any = () => jsonRes(subjects("直连片"));
const mockFetch = jest.fn(async (url: string, init?: any) => {
  const raw = String(url);
  const leg: Leg = raw.startsWith(PROXY) ? "proxy" : "direct";
  legCalls.push(leg);
  return legRule(leg, init);
});

/** 排空微任务（假时钟下不推进时间） */
const flushMicro = async (n = 12) => {
  await act(async () => {
    for (let i = 0; i < n; i++) await Promise.resolve();
  });
};

beforeEach(() => {
  legCalls = [];
  legRule = () => jsonRes(subjects("直连片"));
  (globalThis as any).fetch = mockFetch;
  mockFetch.mockClear();
  setProxyBases(PROXY, "");
  setSourceRoutes({});
  jest.useFakeTimers({
    doNotFake: [
      "requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
      "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime",
    ] as any,
  });
});
afterEach(async () => {
  await act(async () => { cleanup(); });
  // 推进到超时上限释放可能挂死的竞速腿/全局槽，防污染下一例
  // （组件例无在途请求时推进为空转，假时钟不耗真实时间）
  await act(async () => { await jest.advanceTimersByTimeAsync(9000); });
  jest.useRealTimers();
  setProxyBases("", "");
  setSourceRoutes({});
});

describe("P1 豆瓣直连+代理竞速", () => {
  it("直连快、代理挂死：直连胜出且不发代理路（不等 800ms）", async () => {
    legRule = (leg, init) => (leg === "direct" ? jsonRes(subjects("直连片")) : hangUntilAbort(init));
    let value: any = null;
    void fetchDouban("https://movie.douban.com/j/search_subjects", "movie", "热门")
      .then((v) => { value = v; }, () => { value = "rejected"; });
    await flushMicro();
    // settled 断言而非 await resolves：修前挂死时快速失败不吃 30 秒超时
    expect(value).toMatchObject([{ title: "直连片" }]);
    expect(legCalls).toEqual(["direct"]);
    // background 优先级也记路由，下次记忆路先行
    expect(getSourceRoutes()[DOUBAN_KEY]?.route).toBe("direct");
  });

  it("直连空 subjects（反爬/空响应）立即对冲代理，代理有数据胜出", async () => {
    legRule = (leg) => (leg === "direct" ? jsonRes({ subjects: [] }) : jsonRes(subjects("代理片")));
    const p = fetchDouban("https://movie.douban.com/j/search_subjects", "movie", "热门");
    await flushMicro();
    await expect(p).resolves.toMatchObject([{ title: "代理片" }]);
    expect(legCalls).toEqual(["direct", "proxy"]);
    expect(getSourceRoutes()[DOUBAN_KEY]?.route).toBe("proxy");
  });

  it("直连 403 立即对冲代理，不等 800ms", async () => {
    legRule = (leg) => (leg === "direct" ? jsonRes({}, 403) : jsonRes(subjects("代理片")));
    const p = fetchDouban("https://movie.douban.com/j/search_subjects", "movie", "热门");
    await flushMicro();
    await expect(p).resolves.toMatchObject([{ title: "代理片" }]);
    expect(legCalls).toEqual(["direct", "proxy"]);
  });

  it("有代理路由记忆且代理慢：记忆路最多独占 800ms 就对冲直连（不独占 4.8 秒）", async () => {
    setSourceRoutes({ [DOUBAN_KEY]: { route: "proxy", at: Date.now() } });
    legRule = (leg, init) => (leg === "proxy" ? hangUntilAbort(init) : jsonRes(subjects("直连片")));
    let value: any = null;
    void fetchDouban("https://movie.douban.com/j/search_subjects", "movie", "热门")
      .then((v) => { value = v; }, () => { value = "rejected"; });
    await flushMicro();
    expect(legCalls).toEqual(["proxy"]);
    await act(async () => { await jest.advanceTimersByTimeAsync(799); });
    expect(legCalls).toEqual(["proxy"]);
    expect(value).toBeNull();
    await act(async () => { await jest.advanceTimersByTimeAsync(1); });
    await flushMicro();
    expect(value).toMatchObject([{ title: "直连片" }]);
    expect(legCalls).toEqual(["proxy", "direct"]);
    expect(getSourceRoutes()[DOUBAN_KEY]?.route).toBe("direct");
  });

  it("两路都空 subjects：回空数组落失败态（不抛错、不误判单路胜出）", async () => {
    legRule = () => jsonRes({ subjects: [] });
    const p = fetchDouban("https://movie.douban.com/j/search_subjects", "movie", "冷门");
    await flushMicro();
    await expect(p).resolves.toEqual([]);
    expect(legCalls).toEqual(["direct", "proxy"]);
  });

  it("两路都网络失败才抛错，且清掉旧路由记忆下次重新竞速", async () => {
    setSourceRoutes({ [DOUBAN_KEY]: { route: "proxy", at: Date.now() } });
    legRule = () => { throw new TypeError("Network request failed"); };
    const p = fetchDouban("https://movie.douban.com/j/search_subjects", "movie", "热门");
    const assertion = expect(p).rejects.toThrow();
    await flushMicro();
    await assertion;
    expect(legCalls).toEqual(["proxy", "direct"]);
    expect(getSourceRoutes()[DOUBAN_KEY]).toBeUndefined();
  });

  it("signal abort 真中止在途竞速且不记路由（切标签不占槽跑满）", async () => {
    legRule = (_leg, init) => hangUntilAbort(init);
    const ctrl = new AbortController();
    let settled = false;
    const p = (fetchDouban as any)(
      "https://movie.douban.com/j/search_subjects", "movie", "热门", ctrl.signal,
    ).then(
      () => { settled = true; return "resolved"; },
      () => { settled = true; return "rejected"; },
    );
    await flushMicro();
    expect(legCalls).toContain("direct");
    ctrl.abort();
    await flushMicro();
    expect(settled).toBe(true);
    await expect(p).resolves.toBe("rejected");
    expect(getSourceRoutes()[DOUBAN_KEY]).toBeUndefined();
  });

  it("无代理：直连单路（现状保护，不双发）", async () => {
    setProxyBases("", "");
    legRule = () => jsonRes(subjects("直连片"));
    const p = fetchDouban("https://movie.douban.com/j/search_subjects", "movie", "热门");
    await flushMicro();
    await expect(p).resolves.toMatchObject([{ title: "直连片" }]);
    expect(legCalls).toEqual(["direct"]);
  });
});

describe("P4 分类表规范化保留 type_pid", () => {
  it("数字 id/pid 转字符串，多余字段不透传", () => {
    expect(
      sanitizeCmsClasses([
        { type_id: 20, type_name: "电影", type_pid: 0, extra: "x" },
        { type_id: 21, type_name: "动作片", type_pid: 20 },
      ]),
    ).toEqual([
      { type_id: "20", type_name: "电影", type_pid: "0" },
      { type_id: "21", type_name: "动作片", type_pid: "20" },
    ]);
  });

  it("pid 缺失/非法/自指记空串（不当父签也不当子签），坏元素与重 id 丢弃", () => {
    expect(
      sanitizeCmsClasses([
        { type_id: "1", type_name: "电影" },
        { type_id: "2", type_name: "电视剧", type_pid: "abc" },
        { type_id: "3", type_name: "动漫", type_pid: "3" },
        { type_id: "3", type_name: "重复", type_pid: "1" },
        { type_id: "0", type_name: "无效", type_pid: "1" },
        null,
        { type_id: "4", type_name: " 综艺 ", type_pid: " 1 " },
      ]),
    ).toEqual([
      { type_id: "1", type_name: "电影", type_pid: "" },
      { type_id: "2", type_name: "电视剧", type_pid: "" },
      { type_id: "3", type_name: "动漫", type_pid: "" },
      { type_id: "4", type_name: "综艺", type_pid: "1" },
    ]);
  });

  it("旧缓存表（数字 pid/无 pid）经 freshCachedClasses 同口径规范化", () => {
    const entry = {
      savedAt: Date.now(),
      classes: [
        { type_id: 20, type_name: "电影", type_pid: 0 },
        { type_id: 21, type_name: "动作片", type_pid: 20 },
        { type_id: 6, type_name: "纪录片" },
      ],
    };
    expect(freshCachedClasses(entry)).toEqual([
      { type_id: "20", type_name: "电影", type_pid: "0" },
      { type_id: "21", type_name: "动作片", type_pid: "20" },
      { type_id: "6", type_name: "纪录片", type_pid: "" },
    ]);
  });
});

const labels = { retry: "重试", switchFastest: "切换资源", back: "返回", noOtherSource: "没有其他可用源可切换" };

describe("P3 失败双钮受控 busy（不锁死，第二批）", () => {
  it("点击回调 onAction 动作名；busyAction 清零后同组件恢复可点（早退不锁死）", async () => {
    const onAction = jest.fn();
    const u = await render(
      <PlaybackFailureActions {...({ labels, switchDisabled: false, busyAction: null, onAction } as any)} />,
    );
    // 第二批双钮：重试+切换资源，无返回/无其他源提示
    expect(u.getAllByLabelText("重试")).toHaveLength(1);
    expect(u.getAllByLabelText("切换资源")).toHaveLength(1);
    expect(u.queryByLabelText("返回")).toBeNull();
    expect(u.queryByText("没有其他可用源可切换")).toBeNull();
    u.getByTestId("playback-failure-retry");
    u.getByTestId("playback-failure-switch");
    await fireEvent.press(u.getByLabelText("切换资源"));
    expect(onAction).toHaveBeenCalledWith("switch");
    await fireEvent.press(u.getByLabelText("重试"));
    expect(onAction).toHaveBeenCalledTimes(2);
    expect(onAction).toHaveBeenLastCalledWith("retry");
    // App 受理置 busy → 落定清零；组件不卸载也必须恢复（旧实现 busy 永不复位）
    await u.rerender(
      <PlaybackFailureActions {...({ labels, switchDisabled: false, busyAction: "retry", onAction } as any)} />,
    );
    expect(u.getByLabelText("重试").props.accessibilityState?.disabled).toBe(true);
    expect(u.getByLabelText("切换资源").props.accessibilityState?.disabled).toBe(true);
    await u.rerender(
      <PlaybackFailureActions {...({ labels, switchDisabled: false, busyAction: null, onAction } as any)} />,
    );
    expect(u.getByLabelText("重试").props.accessibilityState?.disabled).toBeFalsy();
    await fireEvent.press(u.getByLabelText("重试"));
    expect(onAction).toHaveBeenCalledTimes(3);
    expect(onAction).toHaveBeenLastCalledWith("retry");
  });

  it("busy 中双钮禁用（busyAction=switch 同样锁重试），清零恢复；返回逃生口在骨架顶栏", async () => {
    const onAction = jest.fn();
    const u = await render(
      <PlaybackFailureActions {...({ labels, switchDisabled: false, busyAction: "switch", onAction } as any)} />,
    );
    expect(u.getByLabelText("重试").props.accessibilityState?.disabled).toBe(true);
    expect(u.getByLabelText("切换资源").props.accessibilityState?.disabled).toBe(true);
    await fireEvent.press(u.getByLabelText("重试"));
    await fireEvent.press(u.getByLabelText("切换资源"));
    expect(onAction).not.toHaveBeenCalled();
    expect(u.queryByLabelText("返回")).toBeNull();
  });

  it("无其他源（switchDisabled）：切换钮置灰不隐藏、无提示文案，重试仍可用；switchHidden 才隐藏", async () => {
    const onAction = jest.fn();
    const u = await render(
      <PlaybackFailureActions {...({ labels, switchDisabled: true, busyAction: null, onAction } as any)} />,
    );
    expect(u.getByLabelText("切换资源").props.accessibilityState?.disabled).toBe(true);
    expect(u.queryByText("没有其他可用源可切换")).toBeNull();
    expect(u.queryByLabelText("返回")).toBeNull();
    expect(u.getAllByLabelText("重试")).toHaveLength(1);
    expect(u.getByLabelText("重试").props.accessibilityState?.disabled).toBeFalsy();
    await fireEvent.press(u.getByLabelText("切换资源"));
    expect(onAction).not.toHaveBeenCalled();
    await fireEvent.press(u.getByLabelText("重试"));
    expect(onAction).toHaveBeenCalledWith("retry");
    // Player 单源 switchHidden：切换钮整钮隐藏
    await u.rerender(
      <PlaybackFailureActions {...({ labels, switchDisabled: true, switchHidden: true, busyAction: null, onAction } as any)} />,
    );
    expect(u.queryByLabelText("切换资源")).toBeNull();
  });
});

const skeletonItem: any = {
  id: "cms-701", title: "骨架测试剧", poster: "", category: "电视剧",
  year: "2024", episodes: 3, cmsId: "701",
  cmsSourceApi: "https://cms-a.example.com/api", cmsSourceName: "测试源A",
};
const renderSkeleton = (status: "loading" | "failed", extra: any = {}) =>
  render(
    <PlayerSkeletonView
      item={skeletonItem}
      ep={2}
      status={status}
      phase="fetch"
      startedAt={Date.now()}
      switchDisabled={false}
      t={(k: string) => tr("zh-CN", k)}
      tf={(k: string, v: any) => trf("zh-CN", k, v)}
      onRetry={() => {}}
      onSwitchFastest={() => {}}
      onBack={() => {}}
      {...extra}
    />,
  );

describe("P5 骨架统一播放器界面（原型：顶栏+控制行保留置灰）", () => {
  it("loading：视频区/顶栏/五项控制行/下方区齐全，假控件全删、更多为真入口、返回可用", async () => {
    const onToggleAspect = jest.fn();
    const u = await renderSkeleton("loading", { onToggleAspect });
    u.getByTestId("player-skeleton");
    u.getByTestId("player-skeleton-video");
    u.getByTestId("player-skeleton-topbar");
    u.getByTestId("player-skeleton-controls");
    u.getByTestId("player-skeleton-below");
    u.getByTestId("player-skeleton-spinner");
    // 顶栏标题·集数与下方真实数据（不造假）
    expect(u.getAllByText(/骨架测试剧/).length).toBeGreaterThan(0);
    expect(u.getAllByText(/第2集/).length).toBeGreaterThan(0);
    expect(u.getAllByText(/测试源A/).length).toBeGreaterThan(0);
    // 返回真可用；五项中选集/倍速/字幕取址期置灰，假控件全删
    expect(u.getByLabelText("返回").props.accessibilityState?.disabled).toBeFalsy();
    for (const label of ["选集", "倍速", "字幕"]) {
      expect(u.getByLabelText(label).props.accessibilityState?.disabled).toBe(true);
    }
    for (const label of ["上一集", "下一集", "画质", "音量", "锁定", "画中画", "投屏"]) {
      expect(u.queryByLabelText(label)).toBeNull();
    }
    // 第二批整改口径：「更多」非假控件——顶栏真入口，点开抽屉
    // 只有可调的画面比例，无投屏/锁屏/画中画假项，点比例真回调
    expect(u.getAllByLabelText("更多")).toHaveLength(1);
    expect(u.getByLabelText("更多").props.accessibilityState?.disabled).toBeFalsy();
    expect(u.queryByTestId("skeleton-more-drawer")).toBeNull();
    await fireEvent.press(u.getByLabelText("更多"));
    u.getByTestId("skeleton-more-drawer");
    expect(u.getAllByLabelText("适应")).toHaveLength(1);
    for (const label of ["音量", "锁定", "画中画", "投屏"]) {
      expect(u.queryByLabelText(label)).toBeNull();
    }
    await fireEvent.press(u.getByLabelText("适应"));
    expect(onToggleAspect).toHaveBeenCalledTimes(1);
    expect(u.queryByLabelText("切换最快源")).toBeNull();
    expect(u.queryByLabelText("重试")).toBeNull();
    // 2026-12-23 新口径：loading 只转圈，无取址/慢提示/进度文字
    expect(u.queryByText(/正在从|正在切换|源站较慢|已查 \d+\/\d+/)).toBeNull();
  });

  it("failed：顶栏返回+图标标题副文案+双钮，控件全隐藏、无旧提示词，busy 返回永不禁用", async () => {
    const onRetry = jest.fn();
    const onSwitchFastest = jest.fn();
    const onBack = jest.fn();
    const u = await renderSkeleton("failed", { onRetry, onSwitchFastest, onBack });
    u.getByTestId("player-skeleton-video");
    u.getByTestId("player-skeleton-topbar");
    u.getByTestId("player-skeleton-below");
    expect(u.queryByTestId("player-skeleton-controls")).toBeNull();
    expect(u.queryByTestId("player-skeleton-spinner")).toBeNull();
    u.getByText("播放失败");
    u.getByTestId("playback-failure-icon");
    u.getByTestId("playback-failure-retry");
    // 播放控件全隐藏（控制行/锁屏/音量/画中画），只留顶栏返回
    for (const label of ["播放", "上一集", "下一集", "字幕", "画质", "倍速", "选集", "资源", "全屏", "锁定", "音量", "画中画"]) {
      expect(u.queryByLabelText(label)).toBeNull();
    }
    expect(u.queryByLabelText("切换最快源")).toBeNull();
    u.getByText("当前源不可用");
    expect(u.getAllByLabelText("切换资源")).toHaveLength(1);
    for (const txt of ["当前源无法播放，可重试或切换到其他源。", "没有其他可用源可切换"]) {
      expect(u.queryByText(txt)).toBeNull();
    }
    // 顶栏唯一返回真可用且回调 onBack；重试回调 onRetry
    expect(u.getAllByLabelText("返回")).toHaveLength(1);
    expect(u.getAllByLabelText("重试")).toHaveLength(1);
    await fireEvent.press(u.getByLabelText("重试"));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onSwitchFastest).not.toHaveBeenCalled();
    await fireEvent.press(u.getByLabelText("返回"));
    expect(onBack).toHaveBeenCalledTimes(1);
    // busy 时重试禁用、顶栏返回永不禁用（逃生口）且照常回调
    const busy = await renderSkeleton("failed", { onRetry, onSwitchFastest, onBack, busyAction: "retry" });
    expect(busy.getByLabelText("重试").props.accessibilityState?.disabled).toBe(true);
    expect(busy.getByLabelText("切换资源").props.accessibilityState?.disabled).toBe(true);
    expect(busy.getAllByLabelText("返回")).toHaveLength(1);
    expect(busy.getByLabelText("返回").props.accessibilityState?.disabled).toBeFalsy();
    await fireEvent.press(busy.getByLabelText("返回"));
    expect(onBack).toHaveBeenCalledTimes(2);
  });
});
