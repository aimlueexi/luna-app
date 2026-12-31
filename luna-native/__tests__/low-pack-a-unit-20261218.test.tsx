// QA 单元契约（包A）：switchPool 截断（2026-12-23 Low1：waves/hedgeMs/
// lastWaveStart 未用字段已删，plan 只回 candidates，用例同步）、
// PlaybackFailureActions 连点禁用、
// data onSlotAcquired（hedge计时从拿槽起）、i18n 新键三语。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { planSwitchPool, SWITCH_POOL_MAX } from "../src/switchPool";
import { PlaybackFailureActions, PlayerSkeletonView } from "../src/PlaybackFailure";
import { StyleSheet } from "react-native";
import { tr, trf } from "../src/i18n";
import { fetchJson, searchCmsByTitle } from "../src/data";

afterEach(async () => { await act(async () => { cleanup(); }); });

describe("L2 planSwitchPool", () => {
  const src = (i: number) => ({ id: `s${i}`, name: `源${i}`, api: `https://s${i}.example.com/api`, enabled: true } as any);
  it("大池按健康序截断16，顺序保留", () => {
    const pool = Array.from({ length: 62 }, (_, i) => src(i));
    const plan = planSwitchPool(pool);
    expect(SWITCH_POOL_MAX).toBe(16);
    expect(plan.candidates).toHaveLength(16);
    expect(plan.candidates[0].id).toBe("s0");
    expect(plan.candidates[15].id).toBe("s15");
  });
  it("小池原样、空池安全", () => {
    expect(planSwitchPool([src(1)]).candidates.map((c: any) => c.id)).toEqual(["s1"]);
    expect(planSwitchPool([]).candidates).toHaveLength(0);
  });
});

describe("L1/L6/L7/L8 PlaybackFailureActions 组件契约（2026-12-23 失败页 A 新口径）", () => {
  const labels = { retry: "重试", switchFastest: "切换最快源", back: "返回", noOtherSource: "没有其他可用源可切换" };
  it("重试+切换双钮role=button，无返回钮，连点重试只触发一次且禁用", async () => {
    const onRetry = jest.fn(); const onSwitch = jest.fn(); const onBack = jest.fn();
    const utils = await render(
      <PlaybackFailureActions labels={labels} switchDisabled={false} onRetry={onRetry} onSwitchFastest={onSwitch} onBack={onBack} />,
    );
    const retry = utils.getByLabelText("重试");
    expect(utils.getAllByLabelText("重试")).toHaveLength(1);
    expect(retry.props.accessibilityRole).toBe("button");
    expect(utils.getByLabelText("切换最快源").props.accessibilityRole).toBe("button");
    expect(utils.queryByLabelText("返回")).toBeNull();
    expect(utils.queryByText("没有其他可用源可切换")).toBeNull();
    expect(utils.getByTestId("playback-failure-retry")).toBeTruthy();
    expect(utils.getByTestId("playback-failure-switch")).toBeTruthy();
    await fireEvent.press(retry);
    await fireEvent.press(utils.getByLabelText("重试"));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onSwitch).not.toHaveBeenCalled();
    expect(onBack).not.toHaveBeenCalled();
    expect(utils.getByLabelText("重试").props.accessibilityState?.disabled).toBe(true);
  });
  it("池空（switchDisabled）：重试可点、切换钮禁用不可点、无其他源提示", async () => {
    const onRetry = jest.fn();
    const utils = await render(
      <PlaybackFailureActions labels={labels} switchDisabled onRetry={onRetry} onSwitchFastest={jest.fn()} onBack={jest.fn()} />,
    );
    expect(utils.getByLabelText("切换最快源").props.accessibilityState?.disabled).toBe(true);
    expect(utils.queryByText("没有其他可用源可切换")).toBeNull();
    expect(utils.getAllByLabelText("重试")).toHaveLength(1);
    expect(utils.getByLabelText("重试").props.accessibilityState?.disabled).toBeFalsy();
    await fireEvent.press(utils.getByLabelText("重试"));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe("L2 data onSlotAcquired：排队中不回调，拿槽后回调", () => {
  it("8槽占满时搜索排队不回调，释放一槽后回调", async () => {
    const ctrls: AbortController[] = [];
    const hangFetch = jest.fn((_url: string, init?: any) => new Promise((_res, rej) => {
      init?.signal?.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })));
    }));
    const origFetch = (globalThis as any).fetch;
    (globalThis as any).fetch = hangFetch;
    try {
      for (let i = 0; i < 8; i++) {
        const c = new AbortController(); ctrls.push(c);
        void fetchJson(`https://slot${i}.example.com/?ac=list`, "", 60000, c.signal).catch(() => {});
      }
      const onSlot = jest.fn();
      const searchCtrl = new AbortController();
      const p = searchCmsByTitle("https://target.example.com/api", "片名", 60000, searchCtrl.signal, "interactive", true, onSlot).catch(() => {});
      // 条件等待：8 槽已占满（8 个挂死请求已发出），排队搜索未拿槽
      await waitFor(() => expect(hangFetch).toHaveBeenCalledTimes(8), { timeout: 3000 });
      await act(async () => {}); // 排空排队判定微任务
      expect(onSlot).not.toHaveBeenCalled();
      ctrls[0].abort();
      // 条件等待：释放一槽后排队搜索拿槽回调恰 1 次
      await waitFor(() => expect(onSlot).toHaveBeenCalledTimes(1), { timeout: 3000 });
      searchCtrl.abort();
      ctrls.forEach((c) => c.abort());
      await p;
    } finally {
      ctrls.forEach((c) => c.abort());
      (globalThis as any).fetch = origFetch;
    }
  });
});

describe("L5 i18n 新键三语齐全互不相同", () => {
  it("skeletonLoadingFrom/switch/slowHint", () => {
    for (const key of ["skeletonLoadingFrom", "skeletonLoadingSwitch", "skeletonSlowHint"]) {
      const vals = (["zh-CN", "zh-TW", "en"] as const).map((l) => tr(l as any, key));
      vals.forEach((v) => { expect(typeof v).toBe("string"); expect(v.length).toBeGreaterThan(0); expect(v).not.toBe(key); });
      expect(new Set(vals).size).toBe(3);
    }
  });
});

describe("L8/L10 组件级：pressed反馈与集数口径", () => {
  it("pressIn 后按钮 opacity<1", async () => {
    const utils = await render(
      <PlaybackFailureActions labels={{ retry: "重试", switchFastest: "切换最快源", back: "返回", noOtherSource: "无" }} switchDisabled={false} onRetry={jest.fn()} onSwitchFastest={jest.fn()} onBack={jest.fn()} />,
    );
    const retry = utils.getByLabelText("重试");
    const ts = Date.now();
    await fireEvent(retry, "responderGrant", { persist: () => {},
      nativeEvent: { locationX: 10, locationY: 10, pageX: 10, pageY: 10, timestamp: ts,
        touches: [{ identifier: 0, locationX: 10, locationY: 10, pageX: 10, pageY: 10 }],
        changedTouches: [{ identifier: 0, locationX: 10, locationY: 10, pageX: 10, pageY: 10 }] },
      touchHistory: { touchBank: [{ touchActive: true, startPageX: 10, startPageY: 10, currentPageX: 10, currentPageY: 10, startTimeStamp: ts, currentTimeStamp: ts }],
        numberActiveTouches: 1, indexOfSingleActiveTouch: 0, mostRecentTimeStamp: ts },
    });
    const st: any = StyleSheet.flatten(utils.getByLabelText("重试").props.style) ?? {};
    expect(st.opacity).toBeLessThan(1);
  });
  it("episodes未知显第1集，单集已知不显", async () => {
    const base: any = { id: "x", title: "片", poster: "", cmsSourceName: "源A" };
    const t = (k: string) => tr("zh-CN" as any, k);
    const tf = (k: string, v: any) => trf("zh-CN" as any, k, v);
    const u1 = await render(<PlayerSkeletonView item={base} ep={1} status="loading" phase="fetch" startedAt={Date.now()} switchDisabled={false} t={t} tf={tf} onRetry={jest.fn()} onSwitchFastest={jest.fn()} onBack={jest.fn()} />);
    expect(u1.getByText(/第1集/)).toBeTruthy();
    await act(async () => { cleanup(); });
    const u2 = await render(<PlayerSkeletonView item={{ ...base, episodes: 1 }} ep={1} status="loading" phase="fetch" startedAt={Date.now()} switchDisabled={false} t={t} tf={tf} onRetry={jest.fn()} onSwitchFastest={jest.fn()} onBack={jest.fn()} />);
    expect(u2.queryByText(/第1集/)).toBeNull();
  });
});
