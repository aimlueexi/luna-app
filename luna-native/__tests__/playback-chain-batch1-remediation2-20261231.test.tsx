// QA 整改轮2（2026-12-31，CR-20261231-playback-chain-batch1
// Reviewer 复审新增 2 Medium + 5 Low 定标）。只改/新增测试，
// 禁止业务代码。每条断言新口径实质，红=待 Developer 整改。
//
// ==== 新口径契约（Developer 实现并接入，签名即契约）====
// M1 playbackResolve.mergeHealthLedgers(stored,inMemory)：
//    字段级合并，不得整条取新。搜索账组
//    {fails,lastMs,lastFailAt,lastOkAt,unsupportedSearch} 与播放账组
//    {playFails,playFailAt,playOkAt,lastPlayAttemptId} 各按本组活动
//    时刻（搜索=max(lastFailAt,lastOkAt)，播放=max(playFailAt,
//    playOkAt)）取较新一侧；某组无活动时刻（水合前新账只有另一组）
//    不得覆盖另一侧该组。存档 playFails=2 熔断 + 水合前搜索成功
//    lastOkAt 新账 => 播放熔断保留、搜索字段取新；反向同理。
// M2 storage.mergeWatchHistory：同集最近条目 progress>0 时
//    progress/lastPositionSeconds 以最近条目成对为准（旧 90%/900s +
//    新 10%/60s => 10%/60s，不取最大、不拼凑；最近缺 position 时
//    也不得拼旧 position）。最近条目无进度证据（progress 与
//    lastPositionSeconds 均缺失/非有限）时取最大成对保留不丢进度。
//    最近显式重看 0/0 不被旧进度复活的整改轮1口径不变。
// Low1 playbackResolve.seekDecision：健康播放（buffering=false 且
//    hasFrame=true）seek 照常落位但 resetAutoSwitchTimer=false，
//    不烧重置额度；仅 buffering 或未出首帧（hasFrame=false）才计
//    重置，且仍受重置>=2 次/持续缓冲>=30s 封顶。
// Low2 playbackResolve.pickPlayableFallback：非 manual 时 playUrl
//    必须由调用方显式传参，未传/空不得猜 winner.episodeUrls 首集
//    或 videoUrl 做 host 排除判定——无 playUrl 的候选不可落定
//    （跳过，全无则 null），要求传参明示。显式 playUrl 为熔断 host
//    时即使首集是健康 host 也排除。manual 不拦口径不变。
// Low3 pickPlayableFallback opts 扩展 pendingCount?:number：
//    半开旁路（全排除仍落唯一候选让播放器实证）仅限
//    fallbacks.length===1 且 pendingCount===0（显式传 0，无在途）；
//    pendingCount>0 或未传（在途未知）不旁路，2 个候选全排除
//    即使无在途也不落坏源（null）。健康候选照常落定不受限。
//    App trySettleFallback 须传真实在途数（池未落定+当前源腿）
//    并删除 pool.length<=1 的旧旁路条件。
// Low4 feedbackLog：isCriticalLog 不把普通日志判关键——message 含
//    errorKind=... / error=0 等字段赋值不算关键（环满时先淘汰它，
//    不挤掉真关键日志）；错误/异常/extractor/「error:」标签仍关键。
//    重复合并支持 primitive data（string/number/boolean）：同
//    message+同 primitive data 第三次起合并计数且不丢 data 值；
//    不同 primitive data 不得误并成一组。
// Low5 probe.verifyPlayableUrl：m3u8 首分片无 Content-Type 且
//    body 为文本错误页（403 Forbidden 等纯文本）判 unplayable，
//    不得凭「非空字节」判 playable；无 CT 但 TS 魔数/二进制分片
//    仍 playable，空体仍 unknown。
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import * as probeMod from "../src/probe";
import * as resolveMod from "../src/playbackResolve";
import * as storageMod from "../src/storage";
import { clearFeedbackLogs, getFeedbackLogs, logFeedback, setFeedbackEnabled } from "../src/feedbackLog";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const P: any = probeMod;
const R: any = resolveMod;
const S: any = storageMod;
const T0 = 1_700_000_000_000;
const bytesOf = (s: string) => new TextEncoder().encode(s);
function resp(opts: { status?: number; ct?: string; body?: string; bytes?: Uint8Array }) {
  const bytes = opts.bytes ?? bytesOf(opts.body ?? "");
  const status = opts.status ?? 200;
  return {
    ok: status >= 200 && status < 300, status,
    headers: { get: (k: string) => (k.toLowerCase() === "content-type" ? (opts.ct ?? null) : null) },
    text: async () => new TextDecoder().decode(bytes),
    json: async () => JSON.parse(new TextDecoder().decode(bytes) || "{}"),
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    body: {
      getReader: () => {
        let sent = false;
        return {
          read: async () => (sent ? { done: true, value: undefined } : ((sent = true), { done: false, value: bytes })),
          cancel: async () => undefined,
        };
      },
    },
  };
}
const TS_SYNC = new Uint8Array([0x47, 0x40, 0x11, 0x10, 0, 0, 0, 0]);

beforeEach(async () => {
  (globalThis as any).fetch = jest.fn(async () => resp({ ct: "text/plain", body: "" }));
});
afterEach(async () => {
  jest.useRealTimers();
});

// ================= M1 健康账字段级合并 =================
describe("M1 mergeHealthLedgers 字段级合并（搜索账/播放账各取新）", () => {
  const api = "https://cms.example.com/api";
  it("存档 playFails=2 熔断 + 水合前搜索成功新账：熔断保留、搜索字段取新", () => {
    const stored = {
      [api]: { fails: 3, lastFailAt: T0, lastMs: 900, playFails: 2, playFailAt: T0 + 1000 },
      "host:hd.bad.example.com": { fails: 0, playFails: 2, playFailAt: T0 + 1000 },
    };
    // 水合前搜索成功只写搜索账组，无播放字段
    const inMemory = { [api]: { fails: 0, lastMs: 120, lastOkAt: T0 + 60000, unsupportedSearch: false } };
    const out = R.mergeHealthLedgers(stored, inMemory);
    expect(out[api].playFails).toBe(2);
    expect(out[api].playFailAt).toBe(T0 + 1000);
    expect(R.isPlayCircuitOpen(out, { api, now: T0 + 2000 })).toBe(true);
    expect(out[api].fails).toBe(0);
    expect(out[api].lastOkAt).toBe(T0 + 60000);
    expect(out[api].lastMs).toBe(120);
    expect(out["host:hd.bad.example.com"].playFails).toBe(2);
  });
  it("反向：存档搜索旧账 + 内存播放新账，搜索字段保留、播放取新", () => {
    const stored = { [api]: { fails: 2, lastFailAt: T0, lastMs: 800, unsupportedSearch: false } };
    const inMemory = {
      [api]: { fails: 0, playFails: 2, playFailAt: T0 + 60000, lastPlayAttemptId: "a9" },
    };
    const out = R.mergeHealthLedgers(stored, inMemory);
    expect(out[api].fails).toBe(2);
    expect(out[api].lastFailAt).toBe(T0);
    expect(out[api].lastMs).toBe(800);
    expect(out[api].playFails).toBe(2);
    expect(out[api].playFailAt).toBe(T0 + 60000);
    expect(out[api].lastPlayAttemptId).toBe("a9");
  });
  it("两组新旧方向相反：搜索取存档新账、播放取内存 playOk 清账", () => {
    const stored = {
      [api]: { fails: 0, lastOkAt: T0 + 60000, lastMs: 100, playFails: 2, playFailAt: T0 },
    };
    const inMemory = {
      [api]: { fails: 3, lastFailAt: T0 + 10000, lastMs: 900, playFails: 0, playOkAt: T0 + 70000 },
    };
    const out = R.mergeHealthLedgers(stored, inMemory);
    expect(out[api].fails).toBe(0);
    expect(out[api].lastOkAt).toBe(T0 + 60000);
    expect(out[api].lastMs).toBe(100);
    expect(out[api].playFails).toBe(0);
    expect(out[api].playOkAt).toBe(T0 + 70000);
    expect(R.isPlayCircuitOpen(out, { api, now: T0 + 71000 })).toBe(false);
  });
});

// ================= M2 历史最近进度成对 =================
describe("M2 mergeWatchHistory 最近 progress>0 成对为准", () => {
  const hist = (extra: any = {}) => ({
    id: "a-1", title: "同名片", poster: "p.jpg", category: "电影",
    progress: 40, currentEpisode: 1, episodes: 1, watchedAt: 1000,
    lastPositionSeconds: 400, timeLeft: "", year: "2024",
    cmsSourceApi: "https://cms-a.example.com/api", cmsSourceName: "源A",
    episodeUrls: ["https://a.com/1.m3u8"], ...extra,
  });
  it("旧 90%/900s + 新 10%/60s => 10%/60s（最近成对，不取最大）", () => {
    const out = S.mergeWatchHistory([
      hist({ id: "old", progress: 90, lastPositionSeconds: 900, watchedAt: 1000 }),
      hist({ id: "new", progress: 10, lastPositionSeconds: 60, watchedAt: 9000 }),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].progress).toBe(10);
    expect(out[0].lastPositionSeconds).toBe(60);
  });
  it("最近 progress>0 但缺 position：不拼旧 900s", () => {
    const recent = hist({ id: "new", progress: 10, watchedAt: 9000 });
    delete recent.lastPositionSeconds;
    const out = S.mergeWatchHistory([
      hist({ id: "old", progress: 90, lastPositionSeconds: 900, watchedAt: 1000 }),
      recent,
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].progress).toBe(10);
    expect(out[0].lastPositionSeconds ?? 0).not.toBe(900);
  });
  it("最近无进度证据（progress/position 均缺失）：取最大成对保留", () => {
    const recent = hist({ id: "new", watchedAt: 9000 });
    delete recent.progress;
    delete recent.lastPositionSeconds;
    const out = S.mergeWatchHistory([
      hist({ id: "old", progress: 90, lastPositionSeconds: 900, watchedAt: 1000 }),
      recent,
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].progress).toBe(90);
    expect(out[0].lastPositionSeconds).toBe(900);
  });
});

// ================= Low1 健康 seek 不烧重置额度 =================
describe("Low1 seekDecision 健康播放 seek 不烧重置额度", () => {
  it("buffering=false 且 hasFrame=true：照常落位但不重置计时", () => {
    const d = R.seekDecision({
      buffering: false, hasFrame: true, isLive: false, error: false, scrubbing: false,
      autoSwitchResets: 0, bufferingElapsedMs: 0,
    });
    expect(d.action).toBe("apply-now");
    expect(d.resetAutoSwitchTimer).toBe(false);
    const scrub = R.seekDecision({
      buffering: false, hasFrame: true, isLive: false, error: false, scrubbing: true,
      autoSwitchResets: 0,
    });
    expect(scrub.action).toBe("apply-on-release");
    expect(scrub.resetAutoSwitchTimer).toBe(false);
  });
  it("buffering 或未出首帧才计重置，封顶口径不变（守护）", () => {
    expect(R.seekDecision({
      buffering: true, hasFrame: true, isLive: false, error: false, scrubbing: false,
      autoSwitchResets: 0, bufferingElapsedMs: 5000,
    }).resetAutoSwitchTimer).toBe(true);
    expect(R.seekDecision({
      buffering: false, hasFrame: false, isLive: false, error: false, scrubbing: false,
      autoSwitchResets: 1,
    }).resetAutoSwitchTimer).toBe(true);
    expect(R.seekDecision({
      buffering: true, hasFrame: false, isLive: false, error: false, scrubbing: false,
      autoSwitchResets: 2,
    }).resetAutoSwitchTimer).toBe(false);
    expect(R.seekDecision({
      buffering: true, hasFrame: true, isLive: false, error: false, scrubbing: false,
      bufferingElapsedMs: 31000,
    }).resetAutoSwitchTimer).toBe(false);
  });
});

// ================= Low2 fallback 不猜首集 =================
describe("Low2 pickPlayableFallback 未传 playUrl 不猜首集", () => {
  const ledger = { "host:hd.bad.example.com": { fails: 0, playFails: 2, playFailAt: T0 } };
  it("未传 playUrl（首集健康也不猜）：跳过该候选选显式传参的健康者", () => {
    const guessed = {
      winner: { cmsSourceApi: "https://cms-a.example.com/api", episodeUrls: ["https://cdn.good.example.com/1.m3u8"] },
      via: "pool", api: "https://cms-a.example.com/api",
    };
    const explicit = {
      winner: { cmsSourceApi: "https://cms-b.example.com/api", episodeUrls: ["https://cdn.good.example.com/1.m3u8"] },
      via: "pool", api: "https://cms-b.example.com/api", playUrl: "https://cdn.good.example.com/3.m3u8",
    };
    const picked = R.pickPlayableFallback([guessed, explicit], ledger, { now: T0 + 1000, pendingCount: 0 });
    expect(picked?.api).toBe("https://cms-b.example.com/api");
    expect(R.pickPlayableFallback([guessed], ledger, { now: T0 + 1000, pendingCount: 0 })).toBeNull();
  });
  it("显式 playUrl 为熔断 host：即使首集健康也排除；videoUrl 不作猜测来源", () => {
    const badTarget = {
      winner: { cmsSourceApi: "https://cms-a.example.com/api", episodeUrls: ["https://cdn.good.example.com/1.m3u8"] },
      via: "pool", api: "https://cms-a.example.com/api", playUrl: "https://hd.bad.example.com/3.m3u8",
    };
    expect(R.pickPlayableFallback([badTarget], ledger, { now: T0 + 1000, pendingCount: 0 })).toBeNull();
    const videoOnly = {
      winner: { cmsSourceApi: "https://cms-a.example.com/api", videoUrl: "https://cdn.good.example.com/1.mp4" },
      via: "pool", api: "https://cms-a.example.com/api", playUrl: "",
    };
    expect(R.pickPlayableFallback([videoOnly], ledger, { now: T0 + 1000, pendingCount: 0 })).toBeNull();
  });
  it("manual 未传 playUrl 不拦（用户显式意图守护）", () => {
    const manual = {
      winner: { cmsSourceApi: "https://cms-a.example.com/api", episodeUrls: ["https://hd.bad.example.com/1.m3u8"] },
      via: "manual", api: "https://cms-a.example.com/api",
    };
    expect(R.pickPlayableFallback([manual], ledger, { now: T0 + 1000, manual: true })).toBeTruthy();
  });
});

// ================= Low3 半开旁路限唯一+无在途 =================
describe("Low3 半开旁路限 fallbacks=1 且无在途", () => {
  const ledger = { "host:hd.bad.example.com": { fails: 0, playFails: 2, playFailAt: T0 } };
  const bad = (api: string, url: string) => ({
    winner: { cmsSourceApi: api, episodeUrls: [url] }, via: "pool", api, playUrl: url,
  });
  const badA = bad("https://cms-a.example.com/api", "https://hd.bad.example.com/1.m3u8");
  const badB = bad("https://cms-b.example.com/api", "https://hd.bad.example.com/2.m3u8");
  it("唯一候选全排除且 pendingCount=0：半开落它（不死胡同守护）", () => {
    const picked = R.pickPlayableFallback([badA], ledger, { now: T0 + 1000, pendingCount: 0 });
    expect(picked?.api).toBe("https://cms-a.example.com/api");
  });
  it("唯一候选但有在途/未传 pendingCount：不旁路，等在途", () => {
    expect(R.pickPlayableFallback([badA], ledger, { now: T0 + 1000, pendingCount: 1 })).toBeNull();
    expect(R.pickPlayableFallback([badA], ledger, { now: T0 + 1000 })).toBeNull();
  });
  it("2 候选全排除即使无在途也不落坏源；健康候选有在途照常落", () => {
    expect(R.pickPlayableFallback([badA, badB], ledger, { now: T0 + 1000, pendingCount: 0 })).toBeNull();
    const good = bad("https://cms-c.example.com/api", "https://cdn.good.example.com/1.m3u8");
    expect(R.pickPlayableFallback([badA, good], ledger, { now: T0 + 1000, pendingCount: 2 })?.api)
      .toBe("https://cms-c.example.com/api");
  });
});

// ================= Low4 日志关键判定/primitive 合并 =================
describe("Low4 isCriticalLog 字段赋值不判关键 + primitive data 合并不丢", () => {
  beforeEach(async () => {
    setFeedbackEnabled(true);
    await clearFeedbackLogs();
  });
  it("环满淘汰先选 errorKind=/error=0 普通日志，不挤掉真关键日志", () => {
    for (let i = 0; i < 1999; i++) logFeedback(`错误 extractor 事件${i}`); // 第四批环上限2000
    logFeedback("操作 池候选 errorKind=timeout error=0 标记普通");
    logFeedback("操作 最新普通事件");
    const logs = getFeedbackLogs();
    expect(logs).toHaveLength(2000);
    expect(logs.some((l) => l.message.includes("最新普通事件"))).toBe(true);
    expect(logs.some((l) => l.message.includes("标记普通"))).toBe(false);
    expect(logs.some((l) => l.message === "错误 extractor 事件0")).toBe(true);
    expect(logs.filter((l) => l.message.startsWith("错误 extractor")).length).toBe(1999);
  });
  it("真关键日志（错误/error: 标签）环满时被保留（守护）", () => {
    logFeedback("操作 播放器 error: 某片 第1集 host=hd.bad.example.com");
    for (let i = 0; i < 1999; i++) logFeedback(`操作 普通事件${i}`); // 第四批环上限2000
    logFeedback("操作 最新普通事件");
    const logs = getFeedbackLogs();
    expect(logs).toHaveLength(2000);
    expect(logs.some((l) => l.message.includes("error: 某片"))).toBe(true);
    expect(logs.some((l) => l.message.includes("最新普通事件"))).toBe(true);
    expect(logs.some((l) => l.message === "操作 普通事件0")).toBe(false);
  });
  it("primitive data 重复合并计数且不丢值（string/number）", () => {
    for (let i = 0; i < 5; i++) logFeedback("操作 池候选落定", "timeout");
    for (let i = 0; i < 4; i++) logFeedback("操作 换源进度", 42);
    const logs = getFeedbackLogs();
    const a = logs.filter((l) => l.message.startsWith("操作 池候选落定"));
    const b = logs.filter((l) => l.message.startsWith("操作 换源进度"));
    expect(a.length).toBeLessThanOrEqual(2);
    expect(b.length).toBeLessThanOrEqual(2);
    expect(a.some((l) => JSON.stringify(l.data ?? "").includes("timeout"))).toBe(true);
    expect(b.some((l) => JSON.stringify(l.data ?? "").includes("42"))).toBe(true);
    expect(a.some((l) => /重复合并/.test(l.message))).toBe(true);
  });
  it("不同 primitive data 不误并成一组", () => {
    for (let i = 0; i < 3; i++) logFeedback("操作 池候选结果", "alpha");
    for (let i = 0; i < 3; i++) logFeedback("操作 池候选结果", "beta");
    const logs = getFeedbackLogs().filter((l) => l.message.startsWith("操作 池候选结果"));
    expect(logs.length).toBeLessThanOrEqual(4);
    expect(logs.some((l) => JSON.stringify(l.data ?? "").includes("alpha"))).toBe(true);
    expect(logs.some((l) => JSON.stringify(l.data ?? "").includes("beta"))).toBe(true);
  });
});

// ================= Low5 分片无 CT 文本错误页 =================
describe("Low5 分片无 Content-Type 文本错误页不判 playable", () => {
  const playlistFetch = (seg: any) =>
    jest.fn(async (u: string) =>
      String(u).endsWith(".m3u8")
        ? resp({ ct: "application/vnd.apple.mpegurl", body: "#EXTM3U\n#EXTINF:6,\nseg1.ts\n" })
        : seg);
  it("无 CT + 纯文本错误页判 unplayable（多种错误文案）", async () => {
    for (const body of ["403 Forbidden", "Service Unavailable: stream not found", "error: invalid token"]) {
      (globalThis as any).fetch = playlistFetch(resp({ body }));
      const r = await P.verifyPlayableUrl("https://cdn.example.com/1.m3u8", 2500);
      expect(r.verdict).toBe("unplayable");
    }
  });
  it("无 CT + TS 魔数仍 playable（守护，不假阴性）", async () => {
    (globalThis as any).fetch = playlistFetch(resp({ bytes: TS_SYNC }));
    const r = await P.verifyPlayableUrl("https://cdn.example.com/1.m3u8", 2500);
    expect(r.verdict).toBe("playable");
  });
  it("无 CT + 二进制分片仍 playable、空体仍 unknown（守护）", async () => {
    const binary = new Uint8Array([0, 0, 0, 24, 0x73, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0xff, 0xfe, 0x80, 0x81]);
    (globalThis as any).fetch = playlistFetch(resp({ bytes: binary }));
    expect((await P.verifyPlayableUrl("https://cdn.example.com/1.m3u8", 2500)).verdict).toBe("playable");
    (globalThis as any).fetch = playlistFetch(resp({ body: "" }));
    expect((await P.verifyPlayableUrl("https://cdn.example.com/1.m3u8", 2500)).verdict).toBe("unknown");
  });
});
