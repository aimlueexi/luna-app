// QA 定稿（2027-01-02，第六批播放链路，全套道）。只 QA 写用例，
// 禁止改业务代码；本文件 = 验收标准 + 修前红证据，修后由 QA 判定。
// 方案：~/workspace/ops-system/schemes/20270102-batch6-playback-scheme.md
// 变更单：~/workspace/ops-system/changes/20270102-batch6-playback.md
// Lu 已批准三项：①超时不记搜索熔断账 ②分类缓存自愈删除+可再生键
// 放宽 persistGuard（缓存部分见 batch6-cache-20270102.test.tsx）
// ③探活证据复用窗 120 秒跳过重新验可播。
// Lu 既定参数不动：池预算 8000/验可播 2500/门控 partial 不延期、
// slow +2000/双熔断 2-30 分钟/首帧 8 秒/中途缓冲 15 秒。
//
// ==== 期望新 API（Developer 实现并接入，签名即契约）====
// src/probe.ts（证据表只存内存不落盘）：
//   PROBE_EVIDENCE_REUSE_MS=120000
//   recordProbeEvidence(table,ev):table 不可变更新；ev={api,title,
//     episode,playUrl,verdict:"playable"|"unknown"|"streamfail",
//     probedAt,hit?,poolKey?,adultKey?} 键=规范化api+规范化片名+集号
//   lookupProbeEvidence(table,{api,title,episode,playUrl,now,
//     poolKey?,adultKey?,ledger?})
//     ->{action:"settle"|"fallback-only"|"hit-only"|"none",
//        reason:string,evidence?}
//     新鲜 playable+同集+同地址+池/成人指纹一致+未熔断=settle
//     （不重验，via=probe-evidence）；unknown/streamfail 只
//     fallback-only 不冒充 playable；集号不符/地址变化=hit-only
//     （只复用 hit 集表，目标集重验）；过期/未来时间/指纹变化
//     =none；播放熔断（api/host 任一）优先于证据=none/circuit
//   invalidateProbeEvidence(table,{api?,title?}):table 播放 error
//     落账后失效（api+title 精确失效，不误清他源他片）
// src/playbackResolve.ts:
//   POOL_WORKERS=4 / POOL_NEXT_WAVE_MS=1500 /
//   POOL_PROXY_HEDGE_MS=2000 / OBSERVE_LIST_CAP_MS=2500 /
//   TIMEOUT_STREAK_OBSERVE=3（switchPool.ts 不在允许清单，
//   App 改从 playbackResolve 取 worker/节拍常量）
//   planCurrentLeg({hasEpisodeUrl}):{mode:"parallel"|"serial",
//     verifyNow:boolean,waitDetail:boolean} 有集表并行验、
//     无集表串行不回归
//   parallelVerifyDecision({verdict,addressChanged,generation,
//     currentGeneration}):{action:"settle"|"discard-stale"|
//     "fallback"|"wait-detail"} playable 先落定不等详情；
//     详情回新地址/代次变化（返回/切集）旧验作废；unknown
//     不抢跑等详情/fallback 口径
//   hasViablePending(ledger,apis,now):boolean 在途候选有
//     lastOkAt<=30分钟且非搜索/播放熔断、非不支持搜索=true
//   fallbackSettleDecision 扩展 opts.viablePendingCount?:number
//     =0 立即落定不等宽限（哪怕 pendingCount>0）；>0 等宽限
//     封顶 1500；未传维持旧口径（pendingCount 判定）
//   poolVideolistFallbackDecision({rank,poolRemainMs,listOutcome})
//     :{fallback:boolean,budgetMs:number,reason:string}
//     rank<4（前4名，0基）且 list 超时且池剩余>=2500 才回落，
//     budget=max(1000,池剩余-1500)；第5名/剩余不足/非超时不回落
//   HealthEntry.timeoutStreak?:number
//   recordSearchTimeoutHealth(ledger,api,ms,now):ledger 纯超时
//     只记 slow（lastMs 抬至预算）+timeoutStreak+1，fails/
//     lastFailAt 不动、不触发熔断
//   recordSearchHardFailHealth(ledger,api,{now,unsupported?}):
//     ledger 硬失败 fails+1+lastFailAt（熔断口径不变）
//   recordSearchOkHealth 扩展：接口成功清 timeoutStreak=0
//     （观察档探活成功回主档），播放账仍不清
//   partitionPoolAdmission(sources,ledger,{now,excludeAdult?,
//     knownPlayHosts?,manual?}):{main,observe,deferred,excluded,
//     halfOpen,reasons:Array<{id,name,reason}>}
//     主档=非熔断/非不支持/非成人/timeoutStreak<3；观察档=
//     streak>=3 或搜索熔断中，只在主档<4 时补入 observe，
//     主档>=4 时进 deferred（reason=observe-tier）；播放熔断
//     api/host、不支持、成人硬排除不被观察档绕过；全观察档
//     且全为搜索熔断时半开恰 1；全排除时 halfOpen 恰 1 且
//     只放熔断类（不支持/成人永不半开）；reasons 覆盖
//     excluded+deferred 全量，reason∈search-circuit/
//     unsupported-search/play-circuit-api/play-circuit-host/
//     adult/observe-tier，带源名 name 供日志（不带 api）
//   formatPoolExclusionLog(reasons):string 源名+reason 可归因，
//     不含 api/URL
//   缓冲日志状态机（Player 单一落点调用）：
//   createBufferLogState(attemptId):state
//   bufferLogTransition(state,event):{state,lines:string[]}
//     event={type:"start"|"end",attemptId,at,stage?:"first-frame"|
//     "mid"|"live",positionSec?,bufferedSec?,recovery?:"readyToPlay"|
//     "playing"|"error"|"switch"|"seek"|"pause",title,episode}
//     边沿成对：开始行含阶段/位置/已缓冲/attempt，结束行含
//     时长ms/恢复方式/attempt；恢复<1000ms 再缓冲合并同一次
//     （不重记开始，结束标注闪断=k次，时长含间隔）；单
//     attempt 上限 20 行，超限只记一条汇总行；readyToPlay/
//     playing 结束先挂起闪断窗，flushBufferLog(state,now)
//     在恢复满 1000ms 后落结束行，error/换源/seek/暂停结束
//     立即落行不挂起；旧 attempt
//     迟到事件不记；无开始的结束不记；直播同记不换源
//     （日志行不含完整播放地址/token）
//   sourceSpinnerVisible 扩展 opts.phase?:"fetch"|"switch"|
//     "idle" 与 elapsedMs?:number：fetch 不转、switch 转
//     （超 8000ms 仍转，无定时器假停）、缓冲永不驱动；
//     未传 phase 维持旧口径 switching 判定
// src/data.ts:
//   POOL_PROXY_HEDGE_MS 同值 2000（或 App 传 hedgeMs）；
//   SearchCmsOptions 扩展 {poolRank?,poolRemainMs?,hedgeMs?}：
//   池路径 list 超时且 poolVideolistFallbackDecision 允许时
//   回落 ac=videolist 一次（预算=决策 budgetMs）；第5名/
//   剩余不足不回落、超时原样抛；回落空/形状错误不冒充命中
//   （形状错误带 __lunaShapeError）；池路径代理对冲默认
//   2000ms（路由记忆 1500 不变），直连快速 fail 立即对冲不变
// 接线静态契约：App 取址开始行含证据复用=x/y 与主档=x 观察档=y
//   排除=z、成功 via=probe-evidence、排除行走
//   formatPoolExclusionLog、池候选日志含排队=<queueWaitMs>ms、
//   首帧行含 attempt 与取址到首帧总耗时、worker/节拍走
//   POOL_WORKERS/POOL_NEXT_WAVE_MS 不再 SWITCH_WORKERS；
//   Player 缓冲边沿走 bufferLogTransition、删 switchingSource
//   8 秒定时器清零、源名转圈转换记日志；PlaybackFailure 骨架
//   源名转圈绑 phase 不绑 status==="loading"，占位宽不塌陷。
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");
import * as resolveMod from "../src/playbackResolve";
import * as probeMod from "../src/probe";
import * as dataMod from "../src/data";
import { jsonRes } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const R: any = resolveMod;
const P: any = probeMod;
const D: any = dataMod;
const root = path.join(__dirname, "..");
const src = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
const NOW = 1767225600000;
const MIN = 60 * 1000;
const API = "https://huya.example/api";
const URL1 = "https://cdn.example/ep1.m3u8";
const ev = (o: any = {}) => ({
  api: API, title: "听银", episode: 1, playUrl: URL1,
  verdict: "playable", probedAt: NOW - 30 * 1000,
  hit: { vod_name: "听银", episodeUrls: [URL1] },
  poolKey: "pool-a", adultKey: "adult-on", ...o,
});
const lookup = (table: any, o: any = {}) =>
  P.lookupProbeEvidence(table, {
    api: API, title: "听银", episode: 1, playUrl: URL1, now: NOW,
    poolKey: "pool-a", adultKey: "adult-on", ledger: {}, ...o,
  });

// ---------- ①A 探活证据复用 ----------
describe("B6-01 证据复用正常与失效", () => {
  it("复用窗常量 120 秒", () => {
    expect(P.PROBE_EVIDENCE_REUSE_MS).toBe(120000);
  });
  it("新鲜 playable 证据同集同地址直接落定不重验", () => {
    const t = P.recordProbeEvidence({}, ev());
    const out = lookup(t);
    expect(out.action).toBe("settle");
    expect(out.evidence.playUrl).toBe(URL1);
  });
  it("恰 120 秒边界仍可复用，120 秒+1ms 过期不复用", () => {
    const t = P.recordProbeEvidence({}, ev({ probedAt: NOW - 120000 }));
    expect(lookup(t).action).toBe("settle");
    const t2 = P.recordProbeEvidence({}, ev({ probedAt: NOW - 120001 }));
    expect(lookup(t2).action).toBe("none");
    expect(lookup(t2).reason).toMatch(/expired|过期/);
  });
  it("未来 probedAt（时钟回拨）不冒充新鲜证据", () => {
    const t = P.recordProbeEvidence({}, ev({ probedAt: NOW + 5000 }));
    expect(lookup(t).action).toBe("none");
  });
  it("集号不符只复用 hit 集表、目标集重验（hit-only 不落定）", () => {
    const t = P.recordProbeEvidence({}, ev());
    const out = lookup(t, { episode: 2, playUrl: "https://cdn.example/ep2.m3u8" });
    expect(out.action).toBe("hit-only");
  });
  it("同集地址变化不落定（hit-only 重验新地址）", () => {
    const t = P.recordProbeEvidence({}, ev());
    expect(lookup(t, { playUrl: "https://cdn2.example/ep1.m3u8" }).action).toBe("hit-only");
  });
  it("unknown 证据不冒充 playable（只作 fallback 资格）", () => {
    const t = P.recordProbeEvidence({}, ev({ verdict: "unknown" }));
    expect(lookup(t).action).toBe("fallback-only");
  });
  it("streamfail 证据不落定", () => {
    const t = P.recordProbeEvidence({}, ev({ verdict: "streamfail" }));
    expect(lookup(t).action).not.toBe("settle");
  });
  it("源池指纹变化证据失效", () => {
    const t = P.recordProbeEvidence({}, ev());
    expect(lookup(t, { poolKey: "pool-b" }).action).toBe("none");
  });
  it("成人过滤口径变化证据失效", () => {
    const t = P.recordProbeEvidence({}, ev());
    expect(lookup(t, { adultKey: "adult-off" }).action).toBe("none");
  });
  it("熔断优先：api 播放熔断时 playable 证据也不落定", () => {
    const t = P.recordProbeEvidence({}, ev());
    const ledger = { [API]: { fails: 0, playFails: 2, playFailAt: NOW - MIN } };
    const out = lookup(t, { ledger });
    expect(out.action).toBe("none");
    expect(out.reason).toMatch(/circuit|熔断/);
  });
  it("熔断优先：播放 host 熔断（换壳同 host）证据不落定", () => {
    const t = P.recordProbeEvidence({}, ev());
    const ledger = { "host:cdn.example": { fails: 0, playFails: 3, playFailAt: NOW - MIN } };
    expect(lookup(t, { ledger }).action).toBe("none");
  });
  it("播放 error 后失效：invalidate 精确失效不误清他源他片", () => {
    let t = P.recordProbeEvidence({}, ev());
    t = P.recordProbeEvidence(t, ev({ api: "https://other.example/api" }));
    t = P.recordProbeEvidence(t, ev({ title: "另一部" }));
    const t2 = P.invalidateProbeEvidence(t, { api: API, title: "听银" });
    expect(lookup(t2).action).toBe("none");
    expect(lookup(t2, { api: "https://other.example/api" }).action).toBe("settle");
    expect(lookup(t2, { title: "另一部" }).action).toBe("settle");
  });
  it("证据表不可变更新且 api 规范化（尾斜杠/大小写同键）", () => {
    const t0 = {};
    const t = P.recordProbeEvidence(t0, ev({ api: "https://HUYA.example/api/" }));
    expect(t0).toEqual({});
    expect(lookup(t).action).toBe("settle");
  });
  it("无证据 none 不抛错", () => {
    expect(lookup({}).action).toBe("none");
    expect(lookup(undefined).action).toBe("none");
  });
});

// ---------- ①B 当前源并行验 ----------
describe("B6-02 当前源腿并行化", () => {
  it("有集表地址：验可播与详情并行、playable 先落定不等详情", () => {
    expect(R.planCurrentLeg({ hasEpisodeUrl: true })).toMatchObject({
      mode: "parallel", verifyNow: true, waitDetail: false,
    });
    expect(R.parallelVerifyDecision({
      verdict: "playable", addressChanged: false, generation: 3, currentGeneration: 3,
    }).action).toBe("settle");
  });
  it("无集表走串行不回归（无地址可验）", () => {
    expect(R.planCurrentLeg({ hasEpisodeUrl: false })).toMatchObject({
      mode: "serial", verifyNow: false,
    });
  });
  it("详情回新地址作废旧验（代次丢弃不落旧地址）", () => {
    expect(R.parallelVerifyDecision({
      verdict: "playable", addressChanged: true, generation: 3, currentGeneration: 3,
    }).action).toBe("discard-stale");
  });
  it("并行期用户返回/切集代次变化旧验作废", () => {
    expect(R.parallelVerifyDecision({
      verdict: "playable", addressChanged: false, generation: 3, currentGeneration: 4,
    }).action).toBe("discard-stale");
  });
  it("验 unknown 不抢跑（等详情/fallback 口径）", () => {
    const out = R.parallelVerifyDecision({
      verdict: "unknown", addressChanged: false, generation: 3, currentGeneration: 3,
    });
    expect(out.action).not.toBe("settle");
    expect(["wait-detail", "fallback"]).toContain(out.action);
  });
  it("验 unplayable 不落定走 fallback/换源", () => {
    expect(R.parallelVerifyDecision({
      verdict: "unplayable", addressChanged: false, generation: 3, currentGeneration: 3,
    }).action).toBe("fallback");
  });
});

// ---------- ①C fallback 自适应宽限 ----------
describe("B6-03 fallback 自适应宽限", () => {
  const ledger = {
    "https://ok.example/api": { fails: 0, lastOkAt: NOW - 10 * MIN },
    "https://edge.example/api": { fails: 0, lastOkAt: NOW - 30 * MIN },
    "https://stale.example/api": { fails: 0, lastOkAt: NOW - 30 * MIN - 1 },
    "https://circuit.example/api": { fails: 2, lastFailAt: NOW - MIN, lastOkAt: NOW - MIN },
    "https://unsup.example/api": { fails: 1, lastFailAt: NOW - MIN, unsupportedSearch: true, lastOkAt: NOW - MIN },
    "https://playcircuit.example/api": { fails: 0, playFails: 2, playFailAt: NOW - MIN, lastOkAt: NOW - MIN },
  };
  it("viable 判定：30 分钟内接口成功过且非熔断/不支持", () => {
    expect(R.hasViablePending(ledger, ["https://ok.example/api"], NOW)).toBe(true);
    expect(R.hasViablePending(ledger, ["https://edge.example/api"], NOW)).toBe(true);
    expect(R.hasViablePending(ledger, ["https://stale.example/api"], NOW)).toBe(false);
  });
  it("viable 边界：熔断中/不支持/播放熔断即使近期成功也不算 viable", () => {
    expect(R.hasViablePending(ledger, ["https://circuit.example/api"], NOW)).toBe(false);
    expect(R.hasViablePending(ledger, ["https://unsup.example/api"], NOW)).toBe(false);
    expect(R.hasViablePending(ledger, ["https://playcircuit.example/api"], NOW)).toBe(false);
    expect(R.hasViablePending(ledger, [], NOW)).toBe(false);
  });
  it("无 viable 在途立即落定不等 1.5 秒宽限（听银形态省 1.5 秒）", () => {
    expect(R.fallbackSettleDecision({
      fallbackAt: NOW, now: NOW + 100, pendingCount: 5, viablePendingCount: 0,
    })).toEqual({ action: "settle", waitMs: 0 });
  });
  it("有 viable 在途等宽限且封顶 1500ms", () => {
    expect(R.fallbackSettleDecision({
      fallbackAt: NOW, now: NOW + 100, pendingCount: 2, viablePendingCount: 1,
    })).toEqual({ action: "wait", waitMs: 1400 });
    expect(R.fallbackSettleDecision({
      fallbackAt: NOW, now: NOW + 1500, pendingCount: 2, viablePendingCount: 1,
    }).action).toBe("settle");
  });
  it("守卫：未传 viablePendingCount 维持旧口径", () => {
    expect(R.fallbackSettleDecision({ fallbackAt: NOW, now: NOW, pendingCount: 0 }).action).toBe("settle");
    expect(R.fallbackSettleDecision({ fallbackAt: NOW, now: NOW, pendingCount: 3 }).action).toBe("wait");
  });
  it("守卫：fallback 落定熔断复核不回退（pickPlayableFallback 拦坏 host）", () => {
    const bad = { winner: { cmsSourceApi: API, episodeUrls: ["https://hd.kuktxu.com/x.m3u8"] }, via: "pool:verify-unknown", api: API, playUrl: "https://hd.kuktxu.com/x.m3u8" };
    const good = { winner: { cmsSourceApi: "https://good.example/api", episodeUrls: [URL1] }, via: "pool:verify-unknown", api: "https://good.example/api", playUrl: URL1 };
    const led = { "host:hd.kuktxu.com": { fails: 0, playFails: 3, playFailAt: NOW - MIN } };
    expect(R.pickPlayableFallback([bad, good], led, { now: NOW, pendingCount: 0 })).toBe(good);
  });
});

// ---------- ①D 池回落 videolist / worker / 对冲 ----------
describe("B6-04 池回落决策与常量", () => {
  it("worker 4 / 下一波 1500 / 代理对冲 2000 / 观察腿帽 2500", () => {
    expect(R.POOL_WORKERS).toBe(4);
    expect(R.POOL_NEXT_WAVE_MS).toBe(1500);
    expect(R.POOL_PROXY_HEDGE_MS).toBe(2000);
    expect(R.OBSERVE_LIST_CAP_MS).toBe(2500);
    expect(R.TIMEOUT_STREAK_OBSERVE).toBe(3);
  });
  it("前 4 名 list 超时且池剩余充足回落，预算=剩余-1500", () => {
    for (const rank of [0, 1, 2, 3]) {
      expect(R.poolVideolistFallbackDecision({ rank, poolRemainMs: 6000, listOutcome: "timeout" }))
        .toMatchObject({ fallback: true, budgetMs: 4500 });
    }
  });
  it("第 5 名超时不回落（防全池双倍请求）", () => {
    expect(R.poolVideolistFallbackDecision({ rank: 4, poolRemainMs: 6000, listOutcome: "timeout" }).fallback).toBe(false);
  });
  it("池剩余 <2500 不回落；恰 2500 回落预算下限 1000", () => {
    expect(R.poolVideolistFallbackDecision({ rank: 0, poolRemainMs: 2499, listOutcome: "timeout" }).fallback).toBe(false);
    expect(R.poolVideolistFallbackDecision({ rank: 0, poolRemainMs: 2500, listOutcome: "timeout" }))
      .toMatchObject({ fallback: true, budgetMs: 1000 });
  });
  it("非超时（空/硬失败/不支持）不走超时回落通道", () => {
    for (const listOutcome of ["empty", "http-error", "unsupported", "aborted"]) {
      expect(R.poolVideolistFallbackDecision({ rank: 0, poolRemainMs: 6000, listOutcome }).fallback).toBe(false);
    }
  });
});

describe("B6-05 searchCmsByTitle 池超时回落真行为", () => {
  const hangUntilAbort = (init: any) => new Promise((_res, rej) => {
    const sig = init?.signal;
    const fail = () => rej(Object.assign(new Error("aborted"), { name: "AbortError" }));
    if (sig?.aborted) fail();
    else sig?.addEventListener?.("abort", fail);
  });
  let calls: string[] = [];
  const install = (rule: (u: string, init: any) => any) => {
    calls = [];
    const mock = jest.fn(async (url: string, init: any) => {
      const u = String(url).includes("/proxy?url=")
        ? decodeURIComponent(String(url).split("/proxy?url=")[1]) : String(url);
      calls.push(u);
      return rule(u, init);
    });
    (globalThis as any).fetch = mock;
    return mock;
  };
  beforeEach(() => { D.setProxyBases("", ""); });
  afterEach(() => { D.setProxyBases("", ""); });

  it("前4名 list 超时回落 videolist 命中（含集表）胜出", async () => {
    install((u, init) => {
      if (u.includes("ac=videolist")) return jsonRes({ list: [{ vod_id: 1, vod_name: "听银", vod_pic: "p.jpg", vod_year: 2026, vod_play_url: `第1集$${URL1}` }] });
      return hangUntilAbort(init);
    });
    const d = await D.searchCmsByTitle(API, "听银", 8000, undefined, "interactive", true, undefined,
      { reserveMs: 3000, listCapMs: 60, poolRank: 0, poolRemainMs: 6000 });
    expect(d.list[0].vod_name).toBe("听银");
    expect(calls.some((u) => u.includes("ac=videolist"))).toBe(true);
  });
  it("第5名 list 超时不回落、超时原样抛且不发 videolist", async () => {
    install((_u, init) => hangUntilAbort(init));
    await expect(D.searchCmsByTitle(API, "听银", 8000, undefined, "interactive", true, undefined,
      { reserveMs: 3000, listCapMs: 60, poolRank: 4, poolRemainMs: 6000 })).rejects.toBeTruthy();
    expect(calls.some((u) => u.includes("ac=videolist"))).toBe(false);
  });
  it("池剩余不足 2500 不回落", async () => {
    install((_u, init) => hangUntilAbort(init));
    await expect(D.searchCmsByTitle(API, "听银", 8000, undefined, "interactive", true, undefined,
      { reserveMs: 3000, listCapMs: 60, poolRank: 0, poolRemainMs: 2000 })).rejects.toBeTruthy();
    expect(calls.some((u) => u.includes("ac=videolist"))).toBe(false);
  });
  it("回落 videolist 空结果不冒充命中", async () => {
    install((u, init) => u.includes("ac=videolist") ? jsonRes({ list: [] }) : hangUntilAbort(init));
    const d = await D.searchCmsByTitle(API, "听银", 8000, undefined, "interactive", true, undefined,
      { reserveMs: 3000, listCapMs: 60, poolRank: 1, poolRemainMs: 6000 }).catch((e: any) => e);
    expect(calls.some((u) => u.includes("ac=videolist"))).toBe(true);
    const list = d?.list;
    expect(Array.isArray(list) ? list.length : 0).toBe(0);
  });
  it("回落 videolist 形状错误带标记不洗成成功空", async () => {
    install((u, init) => u.includes("ac=videolist") ? jsonRes({ list: "bad" }) : hangUntilAbort(init));
    const d = await D.searchCmsByTitle(API, "听银", 8000, undefined, "interactive", true, undefined,
      { reserveMs: 3000, listCapMs: 60, poolRank: 1, poolRemainMs: 6000 }).catch((e: any) => e);
    expect(d?.__lunaShapeError).toBe(true);
  });
  it("直连快速 fail 立即对冲代理（不被 2000ms 对冲延迟拖住）", async () => {
    D.setProxyBases("https://proxy.example", "");
    const t0 = Date.now();
    install((u) => {
      if (u.includes("ac=list")) return jsonRes({ list: [{ vod_id: 1, vod_name: "听银", vod_pic: "p.jpg", vod_year: 2026 }] });
      throw new Error("network connection failed");
    });
    // 直连 URL 不含 proxy 包装：makeFetchMock 解包后同形，改用原始 url 判定
    const mock = jest.fn(async (url: string) => {
      const raw = String(url);
      calls.push(raw);
      if (raw.includes("/proxy?url=")) return jsonRes({ list: [{ vod_id: 1, vod_name: "听银", vod_pic: "p.jpg", vod_year: 2026 }] });
      throw new Error("network connection failed");
    });
    (globalThis as any).fetch = mock;
    const d = await D.searchCmsByTitle(API, "听银", 8000, undefined, "interactive", true, undefined,
      { reserveMs: 3000, poolRank: 0, poolRemainMs: 6000 });
    expect(d.list[0].vod_name).toBe("听银");
    expect(Date.now() - t0).toBeLessThan(1500);
  });
});

// ---------- ② 超时账与准入分级 ----------
describe("B6-06 超时记 slow 不熔断", () => {
  it("纯超时只记 slow+streak，fails/lastFailAt 不动", () => {
    let l = R.recordSearchTimeoutHealth({}, API, 4000, NOW);
    l = R.recordSearchTimeoutHealth(l, API, 4000, NOW + MIN);
    expect(l[API].timeoutStreak).toBe(2);
    expect(l[API].fails || 0).toBe(0);
    expect(l[API].lastFailAt).toBeUndefined();
    expect(l[API].lastMs).toBeGreaterThanOrEqual(4000);
    expect(R.isSearchCircuitOpen(l, API, NOW + MIN)).toBe(false);
  });
  it("连续超时 5 次仍不进搜索熔断（慢不是死）", () => {
    let l: any = {};
    for (let i = 0; i < 5; i++) l = R.recordSearchTimeoutHealth(l, API, 4000, NOW + i * MIN);
    expect(l[API].timeoutStreak).toBe(5);
    expect(R.isSearchCircuitOpen(l, API, NOW + 5 * MIN)).toBe(false);
  });
  it("硬失败仍记 fails 熔断（HTTP/非JSON 口径不变）", () => {
    let l = R.recordSearchHardFailHealth({}, API, { now: NOW });
    l = R.recordSearchHardFailHealth(l, API, { now: NOW + MIN });
    expect(l[API].fails).toBe(2);
    expect(R.isSearchCircuitOpen(l, API, NOW + MIN)).toBe(true);
  });
  it("接口成功清 timeoutStreak 回主档且不清播放账", () => {
    let l = R.recordSearchTimeoutHealth({}, API, 4000, NOW);
    l = { ...l, [API]: { ...l[API], playFails: 1, playFailAt: NOW } };
    l = R.recordSearchOkHealth(l, API, 800, NOW + MIN);
    expect(l[API].timeoutStreak || 0).toBe(0);
    expect(l[API].playFails).toBe(1);
    expect(l[API].lastOkAt).toBe(NOW + MIN);
  });
  it("超时不清除不支持搜索标定", () => {
    const l0 = { [API]: { fails: 1, lastFailAt: NOW - MIN, unsupportedSearch: true } };
    const l = R.recordSearchTimeoutHealth(l0, API, 4000, NOW);
    expect(R.isUnsupportedSearch(l, API, NOW)).toBe(true);
  });
});

describe("B6-07 准入分级主档/观察档/排除全日志", () => {
  const s = (id: string, o: any = {}) => ({ id, name: `源${id}`, api: `https://${id}.example/api`, ...o });
  const led = (entries: Record<string, any>) =>
    Object.fromEntries(Object.entries(entries).map(([id, h]) => [`https://${id}.example/api`, h]));
  it("streak 边界：2 进主档、3 进观察档", () => {
    const pool = [s("a"), s("b"), s("c"), s("d"), s("e")];
    const l = led({ a: { fails: 0, timeoutStreak: 2, lastTimeoutAt: NOW - MIN }, b: { fails: 0, timeoutStreak: 3, lastTimeoutAt: NOW - MIN } });
    const out = R.partitionPoolAdmission(pool, l, { now: NOW });
    expect(out.main.map((x: any) => x.id)).toContain("a");
    expect(out.main.map((x: any) => x.id)).not.toContain("b");
    // 主档 a/c/d/e=4 满，观察档 b 不补入进 deferred
    expect(out.observe.map((x: any) => x.id)).not.toContain("b");
    expect(out.deferred.map((x: any) => x.id)).toContain("b");
    expect(out.reasons).toContainEqual(expect.objectContaining({ id: "b", reason: "observe-tier" }));
  });
  it("主档 <4 时观察档补入（池深恢复纵深）", () => {
    const pool = [s("a"), s("b"), s("c"), s("d"), s("e"), s("f")];
    const l = led({
      d: { fails: 0, timeoutStreak: 4, lastTimeoutAt: NOW - MIN }, e: { fails: 0, timeoutStreak: 5, lastTimeoutAt: NOW - MIN },
      f: { fails: 2, lastFailAt: NOW - MIN },
    });
    const out = R.partitionPoolAdmission(pool, l, { now: NOW });
    expect(out.main.map((x: any) => x.id)).toEqual(["a", "b", "c"]);
    expect(out.observe.map((x: any) => x.id)).toEqual(expect.arrayContaining(["d", "e", "f"]));
  });
  it("主档 >=4 观察档不进池（首波只跑最有希望的）", () => {
    const pool = [s("a"), s("b"), s("c"), s("d"), s("e")];
    const l = led({ e: { fails: 0, timeoutStreak: 9, lastTimeoutAt: NOW - MIN } });
    const out = R.partitionPoolAdmission(pool, l, { now: NOW });
    expect(out.observe).toEqual([]);
    expect(out.deferred.map((x: any) => x.id)).toEqual(["e"]);
  });
  it("播放熔断硬排除不被观察档绕过（api 与 host 双账）", () => {
    const pool = [s("a"), s("b"), s("c")];
    const l = {
      ...led({ a: { fails: 0, playFails: 2, playFailAt: NOW - MIN, timeoutStreak: 5 } }),
      "host:bad.example": { fails: 0, playFails: 2, playFailAt: NOW - MIN },
    };
    const out = R.partitionPoolAdmission(pool, l, {
      now: NOW, knownPlayHosts: { "https://b.example/api": "bad.example" },
    });
    expect([...out.main, ...out.observe].map((x: any) => x.id)).toEqual(["c"]);
    expect(out.reasons).toContainEqual(expect.objectContaining({ id: "a", reason: "play-circuit-api" }));
    expect(out.reasons).toContainEqual(expect.objectContaining({ id: "b", reason: "play-circuit-host" }));
  });
  it("不支持搜索/成人硬排除且 reason 齐全带源名", () => {
    const pool = [s("a"), s("b", { isAdult: true }), s("c")];
    const l = led({ a: { fails: 1, lastFailAt: NOW - MIN, unsupportedSearch: true } });
    const out = R.partitionPoolAdmission(pool, l, { now: NOW, excludeAdult: true });
    expect(out.reasons).toContainEqual(expect.objectContaining({ id: "a", name: "源a", reason: "unsupported-search" }));
    expect(out.reasons).toContainEqual(expect.objectContaining({ id: "b", name: "源b", reason: "adult" }));
    expect([...out.main, ...out.observe].map((x: any) => x.id)).toEqual(["c"]);
  });
  it("搜索熔断进观察档探活（非硬排除），reason 可归因", () => {
    const pool = [s("a"), s("b")];
    const l = led({ b: { fails: 2, lastFailAt: NOW - MIN } });
    const out = R.partitionPoolAdmission(pool, l, { now: NOW });
    expect(out.observe.map((x: any) => x.id)).toContain("b");
  });
  it("全观察档且全搜索熔断半开恰 1", () => {
    const pool = [s("a"), s("b"), s("c")];
    // 整改 M1：冷却过期回主档，故全观察样本须全在冷却内
    const l = led({
      a: { fails: 3, lastFailAt: NOW - 3 * MIN },
      b: { fails: 2, lastFailAt: NOW - MIN },
      c: { fails: 3, lastFailAt: NOW - 2 * MIN },
    });
    const out = R.partitionPoolAdmission(pool, l, { now: NOW });
    expect(out.main).toEqual([]);
    expect(out.observe.length + (out.halfOpen ? 1 : 0)).toBe(1);
  });
  it("全排除半开恰 1 且只放熔断类，不支持/成人永不半开", () => {
    const pool = [s("a"), s("b", { isAdult: true }), s("c")];
    const l = led({
      a: { fails: 1, lastFailAt: NOW - MIN, unsupportedSearch: true },
      c: { fails: 0, playFails: 2, playFailAt: NOW - MIN },
    });
    const out = R.partitionPoolAdmission(pool, l, { now: NOW, excludeAdult: true });
    expect(out.halfOpen?.id).toBe("c");
    const pool2 = [s("a"), s("b", { isAdult: true })];
    const out2 = R.partitionPoolAdmission(pool2, l, { now: NOW, excludeAdult: true });
    expect(out2.halfOpen ?? null).toBeNull();
    expect(out2.main).toEqual([]);
    expect(out2.observe).toEqual([]);
  });
  it("排除日志源名+reason 全量可归因且不含 api/URL", () => {
    const line = R.formatPoolExclusionLog([
      { id: "a", name: "如意", reason: "search-circuit" },
      { id: "b", name: "金鹰", reason: "play-circuit-host" },
      { id: "c", name: "量子", reason: "observe-tier" },
    ]);
    for (const frag of ["如意", "search-circuit", "金鹰", "play-circuit-host", "量子", "observe-tier"]) {
      expect(line).toContain(frag);
    }
    expect(line).not.toMatch(/https?:\/\//);
  });
  it("manual 不拦（用户显式意图优先）", () => {
    const pool = [s("a"), s("b", { isAdult: true })];
    const l = led({ a: { fails: 0, playFails: 2, playFailAt: NOW - MIN } });
    const out = R.partitionPoolAdmission(pool, l, { now: NOW, manual: true });
    expect(out.main.map((x: any) => x.id)).toEqual(["a", "b"]);
    expect(out.excluded).toEqual([]);
  });
});

// ---------- ③ 缓冲事件日志 ----------
describe("B6-08 缓冲日志边沿/闪断合并/上限", () => {
  const start = (o: any = {}) => ({
    type: "start", attemptId: "att-1", at: NOW, stage: "mid",
    positionSec: 120, bufferedSec: 125, title: "听银", episode: 1, ...o,
  });
  const end = (o: any = {}) => ({
    type: "end", attemptId: "att-1", at: NOW + 3000, recovery: "readyToPlay",
    title: "听银", episode: 1, ...o,
  });
  it("开始/结束成对：阶段/位置/已缓冲/时长/恢复/attempt 齐全", () => {
    let st = R.createBufferLogState("att-1");
    let out = R.bufferLogTransition(st, start());
    expect(out.lines).toHaveLength(1);
    expect(out.lines[0]).toContain("缓冲开始");
    expect(out.lines[0]).toContain("阶段=中途");
    expect(out.lines[0]).toContain("attempt=att-1");
    st = out.state;
    out = R.bufferLogTransition(st, end());
    out = R.flushBufferLog(out.state, NOW + 4500);
    expect(out.lines).toHaveLength(1);
    expect(out.lines[0]).toContain("缓冲结束");
    expect(out.lines[0]).toContain("时长=3000ms");
    expect(out.lines[0]).toContain("恢复=readyToPlay");
    expect(out.lines[0]).not.toMatch(/https?:\/\//);
  });
  it("首帧前与直播阶段同记", () => {
    let st = R.createBufferLogState("att-1");
    let out = R.bufferLogTransition(st, start({ stage: "first-frame", positionSec: 0 }));
    expect(out.lines[0]).toContain("阶段=首帧前");
    st = R.createBufferLogState("att-2");
    out = R.bufferLogTransition(st, start({ attemptId: "att-2", stage: "live" }));
    expect(out.lines[0]).toContain("阶段=直播");
  });
  it("重复 start 边沿不重复记（状态机单一落点）", () => {
    let st = R.createBufferLogState("att-1");
    st = R.bufferLogTransition(st, start()).state;
    const out = R.bufferLogTransition(st, start({ at: NOW + 500 }));
    expect(out.lines).toEqual([]);
  });
  it("闪断 <1 秒合并：不重记开始，结束标注闪断次数且时长含间隔", () => {
    let st = R.createBufferLogState("att-1");
    st = R.bufferLogTransition(st, start()).state;
    let out = R.bufferLogTransition(st, end({ at: NOW + 2000 }));
    // 结束行延迟落定等待闪断窗口或合并后统一记：此处只断言
    // 全程开始行恰 1、最终结束行含闪断=1 与总时长
    const lines = [...out.lines];
    st = out.state;
    out = R.bufferLogTransition(st, start({ at: NOW + 2500 }));
    lines.push(...out.lines);
    st = out.state;
    out = R.bufferLogTransition(st, end({ at: NOW + 6000, recovery: "playing" }));
    lines.push(...out.lines);
    out = R.flushBufferLog(out.state, NOW + 8000);
    lines.push(...out.lines);
    expect(lines.filter((l: string) => l.includes("缓冲开始"))).toHaveLength(0);
    const endLines = lines.filter((l: string) => l.includes("缓冲结束"));
    expect(endLines.length).toBeGreaterThanOrEqual(1);
    expect(endLines[endLines.length - 1]).toContain("闪断=1次");
    expect(endLines[endLines.length - 1]).toContain("时长=6000ms");
  });
  it("恢复 >=1 秒再缓冲是新一次（开始行再记）", () => {
    let st = R.createBufferLogState("att-1");
    st = R.bufferLogTransition(st, start()).state;
    let out = R.bufferLogTransition(st, end({ at: NOW + 2000 }));
    st = out.state;
    st = R.flushBufferLog(st, NOW + 3500).state;
    out = R.bufferLogTransition(st, start({ at: NOW + 4000 }));
    expect(out.lines.filter((l: string) => l.includes("缓冲开始"))).toHaveLength(1);
  });
  it("error/换源/seek/暂停结束归因各自标注", () => {
    for (const recovery of ["error", "switch", "seek", "pause"]) {
      let st = R.createBufferLogState("att-1");
      st = R.bufferLogTransition(st, start()).state;
      const out = R.bufferLogTransition(st, end({ recovery }));
      const lines = [...out.lines];
      lines.push(...R.flushBufferLog(out.state, NOW + 9000).lines);
      expect(lines.join("\n")).toContain(`恢复=${recovery === "switch" ? "换源" : recovery === "pause" ? "暂停" : recovery}`);
    }
  });
  it("单 attempt 上限 20 行超限只记一条汇总", () => {
    let st = R.createBufferLogState("att-1");
    const lines: string[] = [];
    for (let i = 0; i < 30; i++) {
      let out = R.bufferLogTransition(st, start({ at: NOW + i * 10000 }));
      lines.push(...out.lines); st = out.state;
      out = R.bufferLogTransition(st, end({ at: NOW + i * 10000 + 3000 }));
      lines.push(...out.lines); st = out.state;
      out = R.flushBufferLog(st, NOW + i * 10000 + 5000);
      lines.push(...out.lines); st = out.state;
    }
    expect(lines.length).toBeLessThanOrEqual(21);
    expect(lines.some((l: string) => l.includes("汇总"))).toBe(true);
  });
  it("旧 attempt 迟到事件不记、无开始的结束不记", () => {
    const st = R.createBufferLogState("att-2");
    expect(R.bufferLogTransition(st, start({ attemptId: "att-1" })).lines).toEqual([]);
    expect(R.bufferLogTransition(st, end({ attemptId: "att-2" })).lines).toEqual([]);
  });
});

// ---------- ④ 源名转圈拆分 ----------
describe("B6-09 源名转圈 fetch 不转 switch 转", () => {
  it("fetch 阶段（初始取址）源名不转，中心转圈另行", () => {
    expect(R.sourceSpinnerVisible({ switching: false, buffering: false, phase: "fetch" })).toBe(false);
    expect(R.sourceSpinnerVisible({ switching: true, buffering: false, phase: "fetch" })).toBe(false);
  });
  it("switch 阶段转，超 8 秒仍转（无定时器假停）", () => {
    expect(R.sourceSpinnerVisible({ switching: true, buffering: false, phase: "switch", elapsedMs: 1000 })).toBe(true);
    expect(R.sourceSpinnerVisible({ switching: true, buffering: true, phase: "switch", elapsedMs: 20000 })).toBe(true);
    expect(R.sourceSpinnerVisible({ switching: true, buffering: false, phase: "idle", elapsedMs: 20000 })).toBe(false);
  });
  it("缓冲中不转（缓冲只驱动中心转圈）", () => {
    expect(R.sourceSpinnerVisible({ switching: false, buffering: true, phase: "idle" })).toBe(false);
    expect(R.sourceSpinnerVisible({ switching: false, buffering: true })).toBe(false);
  });
  it("守卫：未传 phase 维持旧口径", () => {
    expect(R.sourceSpinnerVisible({ switching: true, buffering: false })).toBe(true);
    expect(R.sourceSpinnerVisible({ switching: false, buffering: false })).toBe(false);
  });
});

// ---------- 接线静态契约 ----------
describe("B6-10 接线：日志口径与单一事实源", () => {
  const app = src("App.tsx");
  const player = src("src/Player.tsx");
  const failure = src("src/PlaybackFailure.tsx");
  const probe = src("src/probe.ts");
  const data = src("src/data.ts");
  it("App 证据复用接线：lookup/record + via=probe-evidence + 证据复用计数行", () => {
    expect(app).toContain("lookupProbeEvidence");
    expect(app).toContain("probe-evidence");
    expect(app).toContain("证据复用=");
    expect(probe).toContain("recordProbeEvidence");
  });
  it("App 准入分级接线：主档/观察档/排除计数 + 排除全日志", () => {
    expect(app).toContain("partitionPoolAdmission");
    expect(app).toContain("主档=");
    expect(app).toContain("观察档=");
    expect(app).toContain("formatPoolExclusionLog");
  });
  it("App worker/节拍走新常量不再 SWITCH_WORKERS，候选日志含排队", () => {
    expect(app).toContain("POOL_WORKERS");
    expect(app).toContain("POOL_NEXT_WAVE_MS");
    expect(app).not.toContain("SWITCH_WORKERS");
    expect(app).toContain("排队=");
  });
  it("App 超时账接线：纯超时走 recordSearchTimeoutHealth 不记 fails", () => {
    expect(app).toContain("recordSearchTimeoutHealth");
  });
  it("首帧行带 attempt 与取址到首帧总耗时", () => {
    expect(app + player).toContain("取址到首帧");
  });
  it("Player 缓冲边沿走状态机记日志", () => {
    expect(player).toContain("bufferLogTransition");
  });
  it("Player 删 switchingSource 8 秒定时器假停、转换记日志", () => {
    expect(player).not.toMatch(/setSwitchingSource\(false\),\s*8000/);
    expect(player).toContain("源名转圈");
  });
  it("骨架源名转圈绑 phase 不绑 status loading，占位不塌陷", () => {
    expect(failure).not.toMatch(/status === "loading" \? <ActivityIndicator testID="source-switch-spinner"/);
    expect(failure).toMatch(/phase|sourceSpinnerVisible/);
    expect(failure).toContain("source-switch-spinner");
  });
  it("data 池对冲 2000 接线（非池口径不外溢由 hedgeMs 显式传参）", () => {
    expect(data).toMatch(/hedgeMs|POOL_PROXY_HEDGE_MS/);
    expect(data).toContain("poolRank");
  });
  it("日志不含完整播放地址：缓冲/排除日志函数不拼 playUrl", () => {
    const rr = src("src/playbackResolve.ts");
    expect(rr).toContain("bufferLogTransition");
    const bufSection = rr.slice(rr.indexOf("bufferLogTransition"));
    expect(bufSection.slice(0, 4000)).not.toContain("playUrl");
  });
});
