// QA 定稿（2027-01-02，第六批盲验整改：1 Critical+2 High+
// 5 Medium+触及 Low）。只 QA 写用例，业务代码 Developer 改。
// 期望新契约：
//  C1 probe.findProbeEvidenceHit(table,{api,title,year?,episode})
//     按规范化片名+年份兼容直取 hit（同 api 他片/年份不符不取），
//     App 三处证据 hit 复用全走此函数，禁按 api find 首个 hit。
//  H1 Player 缓冲日志 attemptId 用脱敏 bufferAttemptId
//     （resolveAttemptId+attempt 序号），禁 attemptKey/playIdentity
//     （含完整 streamUrl+api）进日志；首帧行 fallback 同口径。
//  H2 HealthEntry.lastTimeoutAt 活动时刻：recordSearchTimeout
//     Health 写 now；prune/merge/准入衰减以它为锚（24h 过期清
//     streak、合并取新不丢）；inFlightTimeoutSlowMs(startedAt,
//     now,budgetMs) 在途未达自身预算不记 streak；池/手动形状
//     错误不记 Ok（isShapeBrokenList 守卫）；详情空回不记 Ok。
//  M1 poolFirstWaveCount({mainCount,candidateCount})：有主档时
//     首波只跑主档（观察档下一波），无主档首波照常 4；搜索
//     熔断冷却过期回主档（不再 30 分钟观察塌到半开 1）。
//  M2 骨架失败返回播放器（accessibilityHidden 由真变假且
//     attempt 未换）清源名转圈。
//  M3 hasViablePending(ledger,apis,now,{evidenceSettleApis})
//     证据赢家算 viable；池候选落定后复核 fallback viable
//     消失即落定（recheckFallbackViable 接线）。
//  M4 并行验 unplayable/excluded 立即启池不等详情
//     （raced 早退接线）；fetchCmsDetail 空回/形状错误不触发
//     onInterfaceOk，命中才触发。
//  M5 变更单允许清单补 7 个存量用例文件+本文件。
//  L1 非体积错误二次失败不删键（hydrationSelfHealDecision
//     retryFailed 非 blob 仍 partial）；L2 fitCategoryCacheTable
//     返回 memoryTable 保留 >128KB 入口（磁盘 table 仍剔除）、
//     slim epCount 与 parseCmsPlayUrl 选组集数一致（非最大组）；
//     L4 pendingEnd 后 error/switch 归因不被 readyToPlay 吞；
//     L5 recordProbeEvidence 上限 64 淘汰最旧、
//     recordPlayOkHealth 清 timeoutStreak（赢家回主档）。
import { describe, expect, it, jest } from "@jest/globals";
declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");
import * as resolveMod from "../src/playbackResolve";
import * as probeMod from "../src/probe";
import * as dataMod from "../src/data";
import * as storageMod from "../src/storage";
import { jsonRes } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const R: any = resolveMod;
const P: any = probeMod;
const D: any = dataMod;
const S: any = storageMod;
const root = path.join(__dirname, "..");
const src = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
const NOW = 1767225600000;
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const API = "https://huya.example/api";
const ev = (o: any = {}) => ({
  api: API, title: "听银", episode: 1,
  playUrl: "https://cdn.example/tingyin1.m3u8",
  verdict: "playable", probedAt: NOW - 30 * 1000,
  hit: {
    title: "听银", year: "2026", cmsSourceApi: API,
    episodeUrls: ["https://cdn.example/tingyin1.m3u8", "https://cdn.example/tingyin2.m3u8"],
  },
  ...o,
});

// ---------- C1 证据 hit 按片名+年份直取 ----------
describe("C1 证据 hit 不得按 api 取他片", () => {
  it("同 api 只有他片证据时不取 hit（防播错片）", () => {
    const t = P.recordProbeEvidence({}, ev({
      title: "另一部片",
      hit: { title: "另一部片", year: "2026", episodeUrls: ["https://cdn.example/other1.m3u8"] },
      playUrl: "https://cdn.example/other1.m3u8",
    }));
    expect(P.findProbeEvidenceHit(t, { api: API, title: "听银", year: "2026", episode: 1 })).toBeUndefined();
  });
  it("同名异年不取，年份未知放行，规范化片名（季后缀/标点）可取", () => {
    const t = P.recordProbeEvidence({}, ev());
    expect(P.findProbeEvidenceHit(t, { api: API, title: "听银", year: "2020", episode: 1 })).toBeUndefined();
    expect(P.findProbeEvidenceHit(t, { api: API, title: "听银", year: "", episode: 1 })?.title).toBe("听银");
    expect(P.findProbeEvidenceHit(t, { api: API, title: "听银 第二季", year: "2026", episode: 2 })?.title).toBe("听银");
  });
  it("同 api 多片证据取本片 hit 不取首个", () => {
    let t = P.recordProbeEvidence({}, ev({
      title: "另一部片",
      hit: { title: "另一部片", year: "2026", episodeUrls: ["https://cdn.example/other1.m3u8"] },
      playUrl: "https://cdn.example/other1.m3u8",
    }));
    t = P.recordProbeEvidence(t, ev());
    const hit = P.findProbeEvidenceHit(t, { api: API, title: "听银", year: "2026", episode: 1 });
    expect(hit?.episodeUrls?.[0]).toContain("tingyin1");
  });
  it("App 三处证据 hit 复用走 findProbeEvidenceHit，禁按 api find", () => {
    const app = src("App.tsx");
    expect(app).not.toMatch(/Object\.values\(probeEvidenceRef\.current\)\s*\.find\(\(ev\) => ev\.api ===/);
    expect((app.match(/findProbeEvidenceHit\(/g) || []).length).toBeGreaterThanOrEqual(3);
  });
});

// ---------- H1 缓冲日志 attempt 脱敏 ----------
describe("H1 缓冲日志 attempt 不含 streamUrl/api", () => {
  it("Player 缓冲事件 attemptId 走 bufferAttemptId，禁 attemptKey 进日志", () => {
    const player = src("src/Player.tsx");
    expect(player).toContain("bufferAttemptId");
    expect(player).not.toMatch(/attemptId:\s*(st\.attemptKey|stateRef\.current\.attemptKey|capturedKey|attemptKey)[,\s}]/);
    expect(player).not.toMatch(/attempt=\$\{s\.resolveAttemptId \|\| key\}/);
  });
});

// ---------- H2 timeoutStreak 活动时刻与四处口径 ----------
describe("H2 streak 活动时刻累积/衰减/合并", () => {
  it("recordSearchTimeoutHealth 写 lastTimeoutAt 且 streak 累积", () => {
    let l: any = {};
    l = R.recordSearchTimeoutHealth(l, API, 6000, NOW);
    l = R.recordSearchTimeoutHealth(l, API, 6000, NOW + MIN);
    expect(l[API].timeoutStreak).toBe(2);
    expect(l[API].lastTimeoutAt).toBe(NOW + MIN);
    expect(l[API].fails).toBe(0);
  });
  it("prune：lastTimeoutAt 24h 内 streak 保留（旧 lastOkAt 不误清），超 24h 清", () => {
    const fresh = { [API]: { fails: 0, timeoutStreak: 3, lastMs: 6000, lastOkAt: NOW - 48 * HOUR, lastTimeoutAt: NOW - HOUR } };
    expect(R.pruneHealthLedger(fresh, NOW)[API]?.timeoutStreak).toBe(3);
    const stale = { [API]: { fails: 0, timeoutStreak: 3, lastMs: 6000, lastTimeoutAt: NOW - 25 * HOUR } };
    expect(R.pruneHealthLedger(stale, NOW)[API]?.timeoutStreak ?? 0).toBe(0);
    const noAnchor = { [API]: { fails: 0, timeoutStreak: 3, lastMs: 6000 } };
    // 无活动锚的旧账不得永不衰减占观察档：prune 清 streak
    expect(R.pruneHealthLedger(noAnchor, NOW)[API]?.timeoutStreak ?? 0).toBe(0);
  });
  it("merge：超时活动较新一侧胜出，streak 不被旧存档吞", () => {
    const stored = { [API]: { fails: 0, timeoutStreak: 0, lastOkAt: NOW - 2 * HOUR, lastMs: 900 } };
    const memory = { [API]: { fails: 0, timeoutStreak: 3, lastTimeoutAt: NOW - MIN, lastMs: 6000 } };
    const merged = R.mergeHealthLedgers(stored, memory);
    expect(merged[API].timeoutStreak).toBe(3);
    expect(merged[API].lastTimeoutAt).toBe(NOW - MIN);
  });
  it("准入：streak 锚过期（>24h）回主档，新鲜 streak 观察档", () => {
    const s = (id: string) => ({ id, name: `源${id}`, api: `https://${id}.example/api` });
    const pool = [s("a"), s("b")];
    const stale = { "https://b.example/api": { fails: 0, timeoutStreak: 5, lastTimeoutAt: NOW - 25 * HOUR } };
    expect(R.partitionPoolAdmission(pool, stale, { now: NOW }).main.map((x: any) => x.id)).toContain("b");
    const fresh = { "https://b.example/api": { fails: 0, timeoutStreak: 5, lastTimeoutAt: NOW - MIN } };
    expect(R.partitionPoolAdmission(pool, fresh, { now: NOW }).observe.map((x: any) => x.id)).toContain("b");
  });
  it("在途未达自身预算不记 streak，达预算才记实测耗时", () => {
    expect(R.inFlightTimeoutSlowMs(NOW - 1000, NOW, 6000)).toBe(0);
    expect(R.inFlightTimeoutSlowMs(NOW - 5999, NOW, 6000)).toBe(0);
    expect(R.inFlightTimeoutSlowMs(NOW - 6500, NOW, 6000)).toBe(6500);
    const app = src("App.tsx");
    expect((app.match(/inFlightTimeoutSlowMs\(/g) || []).length).toBeGreaterThanOrEqual(2);
  });
  it("池/手动搜索形状错误不记 Ok（形状守卫接线）", () => {
    const app = src("App.tsx");
    // 豆瓣/搜索页已有 2 处，池+手动选源补齐后至少 4 处形状守卫
    expect((app.match(/isShapeBrokenList\(d\) \|\| d\?\.__lunaShapeError/g) || []).length).toBeGreaterThanOrEqual(4);
  });
});

// ---------- M1 观察档波次与冷却过期 ----------
describe("M1 观察档下一波/冷却过期回主档", () => {
  it("poolFirstWaveCount：主档 2+观察 5 首波只跑 2 主档", () => {
    expect(R.poolFirstWaveCount({ mainCount: 2, candidateCount: 7 })).toBe(2);
    expect(R.poolFirstWaveCount({ mainCount: 6, candidateCount: 6 })).toBe(4);
    expect(R.poolFirstWaveCount({ mainCount: 0, candidateCount: 5 })).toBe(4);
    expect(R.poolFirstWaveCount({ mainCount: 1, candidateCount: 1 })).toBe(1);
    expect(src("App.tsx")).toContain("poolFirstWaveCount(");
  });
  it("搜索熔断冷却过期（fails=2、3 分钟前）回主档，池不塌到 1", () => {
    const s = (id: string) => ({ id, name: `源${id}`, api: `https://${id}.example/api` });
    const pool = [s("a"), s("b"), s("c")];
    const l = Object.fromEntries(pool.map((x) => [x.api, { fails: 2, lastFailAt: NOW - 3 * MIN }]));
    const out = R.partitionPoolAdmission(pool, l, { now: NOW });
    expect(out.main.map((x: any) => x.id)).toEqual(["a", "b", "c"]);
    expect(out.halfOpen ?? null).toBeNull();
  });
  it("搜索熔断冷却内仍观察档（不回退）", () => {
    const s = (id: string) => ({ id, name: `源${id}`, api: `https://${id}.example/api` });
    const pool = [s("a"), s("b")];
    const l = { "https://b.example/api": { fails: 2, lastFailAt: NOW - MIN } };
    expect(R.partitionPoolAdmission(pool, l, { now: NOW }).observe.map((x: any) => x.id)).toContain("b");
  });
});

// ---------- M2 骨架失败返回清转圈 ----------
describe("M2 骨架失败返回播放器源名转圈清零", () => {
  it("Player accessibilityHidden 返回时清 switchingSource 接线", () => {
    const player = src("src/Player.tsx");
    expect(player).toMatch(/accessibilityHidden[\s\S]{0,600}setSwitchingSourceLogged\(false/);
  });
});

// ---------- M3 fallback viable 复核/证据赢家 ----------
describe("M3 fallback viable", () => {
  it("证据赢家（evidenceSettleApis）算 viable，哪怕 lastOkAt 陈旧", () => {
    const ledger = { [API]: { fails: 0, lastOkAt: NOW - 2 * HOUR } };
    expect(R.hasViablePending(ledger, [API], NOW)).toBe(false);
    expect(R.hasViablePending(ledger, [API], NOW, { evidenceSettleApis: [API] })).toBe(true);
  });
  it("App viable 判定带证据赢家且池落定复核 fallback", () => {
    const app = src("App.tsx");
    expect(app).toContain("evidenceSettleApis");
    expect(app).toContain("recheckFallbackViable");
  });
});

// ---------- M4 并行验/详情空回 ----------
describe("M4 并行验 unplayable 不等详情/详情空回不记 Ok", () => {
  it("App raced unplayable/excluded 早退接线", () => {
    const app = src("App.tsx");
    expect(app).toMatch(/raced === "unplayable" \|\| raced === "excluded"/);
  });
  it("fetchCmsDetail 两腿空回不触发 onInterfaceOk", async () => {
    const calls: string[] = [];
    (globalThis as any).fetch = jest.fn(async () => jsonRes({ list: [] }));
    const out = await D.fetchCmsDetail(
      { cmsSourceApi: API, cmsId: "1" }, 4000, undefined, undefined,
      () => calls.push("ok"),
    );
    expect(out).toBeNull();
    expect(calls).toEqual([]);
  });
  it("fetchCmsDetail 形状错误不触发 onInterfaceOk，命中触发", async () => {
    const calls: string[] = [];
    (globalThis as any).fetch = jest.fn(async () => jsonRes({ list: "broken" }));
    await D.fetchCmsDetail({ cmsSourceApi: API, cmsId: "1" }, 4000, undefined, undefined, () => calls.push("ok"));
    expect(calls).toEqual([]);
    (globalThis as any).fetch = jest.fn(async () => jsonRes({ list: [{ vod_id: 1, vod_name: "听银" }] }));
    const hit = await D.fetchCmsDetail({ cmsSourceApi: API, cmsId: "1" }, 4000, undefined, undefined, () => calls.push("ok"));
    expect(hit?.vod_name).toBe("听银");
    expect(calls).toEqual(["ok"]);
  });
});

// ---------- M5 变更单允许清单 ----------
describe("M5 变更单补存量用例文件", () => {
  it("允许清单含 7 个存量用例文件+整改用例", () => {
    const cr = fs.readFileSync(
      path.join(root, "..", "..", "ops-system", "changes", "20270102-batch6-playback.md"), "utf8",
    );
    for (const f of [
      "ui-m1-low5-20261226.test.tsx", "review-remediation2-20261226.test.tsx",
      "branch-gaps.test.tsx", "five-problems-app-20261221.test.tsx",
      "switch-progress-20261223.test.tsx", "mainline-issues-review-20261223.test.tsx",
      "five-problems-remediation4-resolver-timers-20261221.test.tsx",
      "batch6-remediation-20270102.test.tsx",
    ]) expect(cr).toContain(f);
  });
});

// ---------- Low ----------
describe("L1 非体积错误二次失败不删键", () => {
  it("retryFailed 非 blob 仍 partial 不删，blob 才删", () => {
    const nonBlob = S.hydrationSelfHealDecision({
      key: "luna-category-cache", error: "Error: disk io", retryFailed: true, removeOk: true,
    });
    expect(nonBlob.action).toBe("partial");
    expect(nonBlob.countAsFailed).toBe(true);
    const blob = S.hydrationSelfHealDecision({
      key: "luna-category-cache", error: "SQLiteBlobTooBigException", retryFailed: false, removeOk: true,
    });
    expect(blob.action).toBe("delete-and-continue");
  });
});

describe("L2 单入口超限内存保留/epCount 选组", () => {
  it("fit 后磁盘剔除 >128KB 入口，memoryTable 保留", () => {
    const bigList = Array.from({ length: 3000 }, (_, i) => ({
      vod_id: i, vod_name: `片${i}`, vod_pic: `https://img.example/${"x".repeat(60)}${i}.jpg`,
    }));
    const out = S.fitCategoryCacheTable({
      big: { list: bigList, savedAt: NOW, pagecount: 1 },
      small: { list: [{ vod_id: 1, vod_name: "听银" }], savedAt: NOW, pagecount: 1 },
    });
    expect(out.droppedOversizeKeys).toContain("big");
    expect(out.table.big).toBeUndefined();
    expect(out.memoryTable.big.list.length).toBe(3000);
    expect(out.memoryTable.small).toBeTruthy();
  });
  it("epCount 与 parseCmsPlayUrl 选组一致（云播大组不冒充集数）", () => {
    const cloud = Array.from({ length: 40 }, (_, i) => `第${i + 1}集$https://cloud.example/play/${i + 1}`).join("#");
    const m3u8 = Array.from({ length: 12 }, (_, i) => `第${i + 1}集$https://cdn.example/${i + 1}.m3u8`).join("#");
    const raw = `${cloud}$$$${m3u8}`;
    expect(D.parseCmsPlayUrl(raw).length).toBe(12);
    expect(S.slimCategoryCacheItem({ vod_id: 1, vod_name: "听银", vod_play_url: raw }).epCount).toBe(12);
  });
});

describe("L4 缓冲 pendingEnd 归因", () => {
  it("readyToPlay 挂起后 switch 结束归因换源不被吞", () => {
    let st = R.createBufferLogState("att-1");
    let out = R.bufferLogTransition(st, {
      type: "start", attemptId: "att-1", at: NOW, stage: "mid", title: "听银", episode: 1,
    });
    st = out.state;
    out = R.bufferLogTransition(st, {
      type: "end", attemptId: "att-1", at: NOW + 2000, recovery: "readyToPlay", title: "听银", episode: 1,
    });
    st = out.state;
    expect(out.lines).toEqual([]);
    out = R.bufferLogTransition(st, {
      type: "end", attemptId: "att-1", at: NOW + 2300, recovery: "switch", title: "听银", episode: 1,
    });
    expect(out.lines.join("\n")).toContain("恢复=换源");
    expect(out.lines.join("\n")).toContain("时长=2000ms");
  });
});

describe("L5 证据表上限/赢家清 streak", () => {
  it("recordProbeEvidence 上限 64 淘汰最旧", () => {
    let t: any = {};
    for (let i = 0; i < 80; i++) {
      t = P.recordProbeEvidence(t, ev({
        title: `片${i}`, probedAt: NOW + i * 1000,
        hit: { title: `片${i}`, episodeUrls: [`https://cdn.example/${i}.m3u8`] },
        playUrl: `https://cdn.example/${i}.m3u8`,
      }));
    }
    expect(Object.keys(t).length).toBeLessThanOrEqual(64);
    expect(P.findProbeEvidenceHit(t, { api: API, title: "片79", episode: 1 })).toBeTruthy();
    expect(P.findProbeEvidenceHit(t, { api: API, title: "片0", episode: 1 })).toBeUndefined();
  });
  it("recordPlayOkHealth 清 timeoutStreak 回主档", () => {
    const ledger = { [API]: { fails: 0, timeoutStreak: 5, lastTimeoutAt: NOW - MIN, playFails: 0 } };
    const out = R.recordPlayOkHealth(ledger, { api: API, playUrl: "https://cdn.example/1.m3u8", now: NOW });
    expect(out[API].timeoutStreak).toBe(0);
  });
});
