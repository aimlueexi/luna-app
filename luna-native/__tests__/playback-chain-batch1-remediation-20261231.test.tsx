// QA 整改轮（2026-12-31，CR-20261231-playback-chain-batch1 Reviewer
// 静态审查 High/Medium/Low 定标）。只改/新增测试，禁止业务代码。
// 每条断言新口径实质；纯函数优先，Player/Feedback 组件级实证。
//
// ==== 新口径契约（Developer 实现并接入，签名即契约）====
// playbackResolve.ts 新增/扩展：
//  pickPlayableFallback(fallbacks,ledger,opts):candidate|null
//    // H1 fallback 落定时逐个复核熔断/会话排除（同 host 后来
//    // unplayable 落账也拦），全排除返回 null 不得落坏源；App 三处
//    // fallback settle（checkAllDone/池截止/当前源腿）全走此复核。
//  planDirectOpen({api,playUrl,ledger,now,manual?,isLive?}):
//    {action:"open"|"resolve",reason:string}
//    // H2 详情 onPlay 缓存集表/骨架选集等 CMS 直开一律 resolve
//    // （当前源腿验可播+熔断复核+池兜底）；仅 manual/live 直开。
//  FALLBACK_UNKNOWN_GRACE_MS=1500
//  fallbackSettleDecision({fallbackAt,now,pendingCount}):
//    {action:"settle"|"wait",waitMs:number}
//    // H4 unknown fallback 宽限 1.5s 内等验过赢家，宽限到即落
//    // fallback，不等满池 8s；无在途候选立即落。
//  recordPlayFailureHealth opts 扩展 attemptId?/scope?:
//    // H3 scope:"episode"（单集 404）不落源/host 账；H6 同
//    // attemptId 重复落账（验可播+error 双报）只记一次。
//  partitionPlayCandidates/isWinnerPlayExcluded：
//    // H3 单次失败的会话集合不再整进程排除（强于 >=2 熔断口径
//    // 废止）；排除只认 >=2 熔断账，session 集合仅作同轮已试标记
//    // 不得单独拦候选/赢家。App recordPlayFailure 不再无条件入
//    // 会话排除集（或入集但分区/复核不以其单独排除）。
//  classifyPlayErrorKind(message):PlayErrorKind
//    // H6 403/429/5xx/SSL/abort/DNS/超时/网络=unknown 类不落账；
//    // 404/410="episode" 不落源账；仅明确 extractor/no playable
//    // source 才 extractor。Player error 落账走此分类且同 attempt
//    // 只报一次 onPlaybackError。
//  freezePositionIntent opts 扩展 intentExplicit?:
//    // H7 显式 seek 意图不取 max（后退 seek 不被旧位置覆盖）。
//  seekDecision opts 扩展 autoSwitchResets?/bufferingElapsedMs?:
//    // M6 seek 重置换源计时封顶（重置 >=2 次或持续缓冲 >=30s
//    // 不再重置，防无限 seek 永不换源）；buffering 闪断（<1s）
//    // 不重排满阈值（Player 组件级断言累计计时）。
//  pruneHealthLedger(ledger,now):HealthLedger
//    // M3 24h 衰减清账（搜索/播放）、host 键封顶 200（按
//    // playFailAt 新近保留）、空账条目删除，账本有界。
//  mergeHealthLedgers(stored,inMemory):HealthLedger
//    // M3 水合竞态：同键取活动时间较新者（内存新账不被旧存档
//    // 覆盖），异键并集不丢。
//  factoryResetHealthState():{ledger:{},sessionFailedApis:[],sessionFailedHosts:[]}
//    // Low 恢复出厂清熔断账+会话集，App handleFactoryReset 接入
//    // 并落盘空账。
// probe.ts：
//  verifyPlayableUrl(url,timeoutMs?,signal?,opts?{cmsSourceApi?,
//    hlsProxyBase?}) // H5 与播放路径一致：m3u8 经 HLS 代理改写、
//    // Referer=源站 origin（非播放 host origin），子清单/分片同口径；
//    // App trySettleVerified 传入候选 cmsSourceApi+HLS 代理基址。
//  // M1 证据足够即早停读 body（魔数/清单子行已判定时 cancel
//  // reader，不读满 1MB）；M2 清单须首个非空行 #EXTM3U、分片
//  // 空体判 unknown 不冒充 playable、分片 text/plain 但魔数实证
//  // 判 playable、深度上限 >=8、EXTINF 无子行/超深判 unknown
//  // 不落账（非 unplayable）。
// data.ts：
//  // M7 默认口径只属池路径：opts.reserveMs 在场（池）才 list
//  // 地板 4000+rememberedHedge 1500；非池默认回 60% 腿帽、记忆
//  // 路 60% 独占后对冲，不外溢搜索/详情等非池调用方。
//  // onRoute 累计 list+回落两段 legs（leg 带 stage），末次回报
//  // 含全程双腿；竞速落败在途腿 outcome="aborted" 不记 fail。
// storage.ts：
//  // M4 mergeWatchHistory：未知年份不作桥梁误合异年版；
//  // progress/lastPositionSeconds 同条目成对不拼凑；最近条目
//  // 显式重看（progress/position=0 且 watchedAt 最新）不被旧
//  // 进度复活；sanitizeWatchHistory 封顶 50 按 watchedAt 新近。
//  findHistoryEntryIn(history,target):entry|null
//    // Low 同名多版：id 精确优先，其次同名+年份兼容中同源优先、
//    // 再最近 watchedAt；年份未知且多版异年无同源证据返回 null
//    // 不猜第一条。App findHistoryEntry 走此纯函数。
// feedbackLog.ts：
//  // M5 合并保首条 ts 与原顺序（不移末尾不改时）、>50 类交替
//  // 高频仍合并计数、环形满时最新日志（含普通）必入环淘汰最旧。
// landscapeLayout.ts：
//  // M8 landscapeVideoGeometry 返回 videoAspect（实测值或 null）
//  // +aspectAssumed；无实测比例时 aspectAssumed=true，Player
//  // 几何日志明示假设 16:9 不冒充实测黑边。
// Feedback.tsx：
//  // M9 SAF createFile 成功但 write 失败须删除残文件（SAF
//  // deleteAsync 或等效），不留 0 字节假包、不假报成功。
// Player.tsx：
//  // H7 后退 seek 后旧 timeUpdate 不覆盖意图、error 自动切源
//  // resume=seek 目标；手动重试保留 seek 位置（sourceLoad 应用
//  // 意图，不只靠 resumePosition prop）；Low 进度条
//  // accessibilityValue{min,max,now}、seek 超 duration 钳制、
//  // positionToApply switch 0 秒照常应用（显式回起点）。
import { act, cleanup, fireEvent, render } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { Dimensions } from "react-native";
import * as SafeArea from "react-native-safe-area-context";
import * as probeMod from "../src/probe";
import * as resolveMod from "../src/playbackResolve";
import * as landscapeMod from "../src/landscapeLayout";
import * as storageMod from "../src/storage";
import { searchCmsByTitle, setProxyBases, setSourceRoutes } from "../src/data";
import { PlayerPage, __setBufferSwitchMsForTest, __setFirstFrameSwitchMsForTest, __setSlowBufferMsForTest } from "../src/Player";
import { FeedbackPage } from "../src/Feedback";
import { Harness } from "./harness";
import { tr, trf } from "../src/i18n";
import { __resetOrientationControllerForTest } from "../src/orientation";
import { clearFeedbackLogs, getFeedbackLogs, logFeedback, setFeedbackEnabled } from "../src/feedbackLog";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);
const mockListeners: Record<string, Array<(p: any) => void>> = {};
const mockPlayer: any = {
  currentTime: 0, duration: 3600, bufferedPosition: 0, volume: 1, muted: false,
  playbackRate: 1, loop: false, maxResolution: null, subtitleTrack: null,
  availableVideoTracks: [], availableSubtitleTracks: [],
  play: jest.fn(), pause: jest.fn(), replace: jest.fn(), replay: jest.fn(),
  seekBy: jest.fn((s: number) => { mockPlayer.currentTime += s; }),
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
    useVideoPlayer: jest.fn((_s: any, setup?: any) => { if (setup) setup(mockPlayer); return mockPlayer; }),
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
jest.mock("react-native-view-shot", () => ({
  captureScreen: async () => "QkFTRTY0UE5HREFUQQ==",
  captureRef: async () => "QkFTRTY0UE5HREFUQQ==",
}), { virtual: true });
const mockShareAsync = jest.fn(async (..._a: any[]) => undefined);
jest.mock("expo-sharing", () => ({
  isAvailableAsync: async () => true,
  shareAsync: (...a: any[]) => mockShareAsync(...a),
}), { virtual: true });
const mockSafDelete = jest.fn(async (..._a: any[]) => undefined);
const mockFsDelete = jest.fn(async (..._a: any[]) => undefined);
const mockSaf = {
  requestDirectoryPermissionsAsync: jest.fn(async () => ({ granted: true, directoryUri: "content://downloads" })),
  createFileAsync: jest.fn(async (..._a: any[]) => "content://downloads/luna-feedback.zip"),
  writeAsStringAsync: jest.fn(async (..._a: any[]) => undefined),
  readDirectoryAsync: jest.fn(async () => []),
  deleteAsync: mockSafDelete,
};
function mockFs() { return ({
  cacheDirectory: "file:///cache/", documentDirectory: "file:///docs/",
  EncodingType: { UTF8: "utf8", Base64: "base64" },
  writeAsStringAsync: jest.fn(async (..._a: any[]) => undefined),
  readAsStringAsync: jest.fn(async () => "{}"),
  getInfoAsync: jest.fn(async () => ({ exists: true, size: 1024 })),
  deleteAsync: mockFsDelete,
  makeDirectoryAsync: jest.fn(async () => undefined),
  StorageAccessFramework: mockSaf,
}); }
jest.mock("expo-file-system/legacy", () => mockFs());
jest.mock("expo-file-system", () => mockFs());

const P: any = probeMod;
const R: any = resolveMod;
const L: any = landscapeMod;
const S: any = storageMod;
const flush = async (rounds = 8) => {
  for (let i = 0; i < rounds; i++) await act(async () => { await Promise.resolve(); });
};
const useFake = () => jest.useFakeTimers({
  doNotFake: ["requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
    "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime"] as any,
});
const advance = async (ms: number) => {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  await flush();
};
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
const FTYP = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]);
const TS_SYNC = new Uint8Array([0x47, 0x40, 0x11, 0x10, 0, 0, 0, 0]);
const T0 = 1_700_000_000_000;

beforeEach(async () => {
  setProxyBases("", "");
  (globalThis as any).fetch = jest.fn(async () => resp({ ct: "text/plain", body: "" }));
});
afterEach(async () => {
  await act(async () => { cleanup(); });
  jest.clearAllTimers();
  jest.useRealTimers();
  setProxyBases("", "");
  try { setSourceRoutes({}); } catch { /* ignore */ }
});

// ================= H1 fallback 落定复核 =================
describe("H1 unknown fallback 落定时复核排除", () => {
  const fb = (api: string, url: string) => ({ winner: { cmsSourceApi: api, episodeUrls: [url] }, via: "pool", api, playUrl: url });
  it("同 host 后来 unplayable 落账（>=2 熔断）后 fallback 跳过它选健康者", () => {
    const ledger = { "host:hd.bad.example.com": { fails: 0, playFails: 2, playFailAt: T0 } };
    const picked = R.pickPlayableFallback([
      fb("https://cms-a.example.com/api", "https://hd.bad.example.com/1.m3u8"),
      fb("https://cms-b.example.com/api", "https://cdn.good.example.com/1.m3u8"),
    ], ledger, { now: T0 + 1000 });
    expect(picked?.api ?? picked?.winner?.cmsSourceApi).toBe("https://cms-b.example.com/api");
  });
  it("fallback 全被排除返回 null（不得落坏源冒充成功）", () => {
    const ledger = { "host:hd.bad.example.com": { fails: 0, playFails: 3, playFailAt: T0 } };
    const picked = R.pickPlayableFallback([
      fb("https://cms-a.example.com/api", "https://hd.bad.example.com/1.m3u8"),
      fb("https://cms-c.example.com/api", "https://hd.bad.example.com/9.m3u8"),
    ], ledger, { now: T0 + 1000 });
    expect(picked).toBeNull();
  });
  it("健康 fallback 照常落定（守护）；手动不拦", () => {
    const ledger = { "host:hd.bad.example.com": { fails: 0, playFails: 2, playFailAt: T0 } };
    const good = fb("https://cms-b.example.com/api", "https://cdn.good.example.com/1.m3u8");
    expect(R.pickPlayableFallback([good], ledger, { now: T0 + 1000 })).toBeTruthy();
    const bad = fb("https://cms-a.example.com/api", "https://hd.bad.example.com/1.m3u8");
    expect(R.pickPlayableFallback([bad], ledger, { now: T0 + 1000, manual: true })).toBeTruthy();
  });
});

// ================= H2 直开路径 =================
describe("H2 直开路径不绕过熔断/验可播", () => {
  it("详情缓存集表健康源也走 resolve 验可播（不直开）", () => {
    const d = R.planDirectOpen({
      api: "https://cms-a.example.com/api", playUrl: "https://cdn.example.com/1.m3u8",
      ledger: {}, now: T0,
    });
    expect(d.action).toBe("resolve");
  });
  it("熔断源缓存集表走 resolve 且 reason 明示熔断/验可播", () => {
    const d = R.planDirectOpen({
      api: "https://cms-a.example.com/api", playUrl: "https://hd.bad.example.com/1.m3u8",
      ledger: { "host:hd.bad.example.com": { fails: 0, playFails: 2, playFailAt: T0 } },
      now: T0 + 1000,
    });
    expect(d.action).toBe("resolve");
    expect(String(d.reason)).toMatch(/circuit|熔断|verify|验/);
  });
  it("手动选源/直播直开不拦（守护）", () => {
    expect(R.planDirectOpen({ api: "https://a.example.com/api", playUrl: "https://x.example.com/1.m3u8", ledger: {}, now: T0, manual: true }).action).toBe("open");
    expect(R.planDirectOpen({ api: "", playUrl: "https://x.example.com/live.m3u8", ledger: {}, now: T0, isLive: true }).action).toBe("open");
  });
});

// ================= H3 单次失败不整进程排除 =================
describe("H3 单次失败不强于 >=2 熔断口径", () => {
  const srcs = [1, 2].map((n) => ({ id: `s${n}`, name: `源${n}`, api: `https://cms${n}.example.com/api`, enabled: true }));
  it("会话集含单次失败源（账 playFails=1）分区仍保留该源", () => {
    const ledger = { [srcs[0].api]: { fails: 0, playFails: 1, playFailAt: T0 } };
    const { ordered } = R.partitionPlayCandidates(srcs, ledger, {
      now: T0 + 1000, sessionFailedApis: [srcs[0].api],
      sessionFailedHosts: ["hd.bad.example.com"],
    });
    expect(ordered.map((s: any) => s.id)).toContain("s1");
  });
  it("单次失败 host 不单独排除赢家；>=2 熔断仍排除（守护）", () => {
    const one = { "host:hd.bad.example.com": { fails: 0, playFails: 1, playFailAt: T0 } };
    expect(R.isWinnerPlayExcluded(one, {
      api: srcs[0].api, playUrl: "https://hd.bad.example.com/1", now: T0 + 1000,
      sessionFailedApis: [srcs[0].api], sessionFailedHosts: ["hd.bad.example.com"],
    })).toBe(false);
    const two = { "host:hd.bad.example.com": { fails: 0, playFails: 2, playFailAt: T0 } };
    expect(R.isWinnerPlayExcluded(two, {
      api: srcs[0].api, playUrl: "https://hd.bad.example.com/1", now: T0 + 1000,
    })).toBe(true);
  });
  it("单集 404（scope=episode）不连带整源/host 落账", () => {
    const l = R.recordPlayFailureHealth({}, {
      api: srcs[0].api, playUrl: "https://cdn.example.com/ep9.m3u8",
      errorKind: "http", scope: "episode", now: T0,
    });
    expect(l[srcs[0].api]?.playFails ?? 0).toBe(0);
    expect(l["host:cdn.example.com"]?.playFails ?? 0).toBe(0);
  });
});

// ================= H4 fallback 不等满池 =================
describe("H4 unknown fallback 宽限落定不等满池 8s", () => {
  it("宽限常量 1500ms；宽限内 wait、到点 settle、无在途立即 settle", () => {
    expect(R.FALLBACK_UNKNOWN_GRACE_MS).toBe(1500);
    expect(R.fallbackSettleDecision({ fallbackAt: T0, now: T0 + 500, pendingCount: 3 }).action).toBe("wait");
    expect(R.fallbackSettleDecision({ fallbackAt: T0, now: T0 + 1500, pendingCount: 3 }).action).toBe("settle");
    expect(R.fallbackSettleDecision({ fallbackAt: T0, now: T0 + 100, pendingCount: 0 }).action).toBe("settle");
  });
  it("waitMs 不超过宽限剩余（健康源不被拖满池预算）", () => {
    const d = R.fallbackSettleDecision({ fallbackAt: T0, now: T0 + 500, pendingCount: 3 });
    expect(d.waitMs).toBeLessThanOrEqual(1000);
    expect(d.waitMs).toBeGreaterThan(0);
  });
});

// ================= H5 验可播与播放路径一致 =================
describe("H5 验可播走 HLS 代理+源站 Referer", () => {
  it("m3u8 经 HLS 代理改写、Referer 为源站 origin、子分片同代理", async () => {
    const calls: Array<{ u: string; headers: any }> = [];
    (globalThis as any).fetch = jest.fn(async (u: string, init?: any) => {
      calls.push({ u: String(u), headers: init?.headers ?? {} });
      const decoded = decodeURIComponent(String(u));
      if (decoded.includes("seg1.ts")) return resp({ ct: "video/mp2t", bytes: TS_SYNC });
      return resp({ ct: "application/vnd.apple.mpegurl", body: "#EXTM3U\n#EXTINF:6,\nseg1.ts\n" });
    });
    const r = await P.verifyPlayableUrl("https://cdn.example.com/v/1.m3u8", 2500, undefined, {
      cmsSourceApi: "https://cms-a.example.com/api",
      hlsProxyBase: "https://hls-proxy.example.com",
    });
    expect(r.verdict).toBe("playable");
    expect(calls.length).toBeGreaterThanOrEqual(2);
    for (const c of calls) {
      expect(c.u.startsWith("https://hls-proxy.example.com/proxy?url=")).toBe(true);
      expect(c.headers.Referer).toBe("https://cms-a.example.com/");
    }
  });
  it("非 m3u8 直连（播放路径直连）但 Referer 仍源站 origin", async () => {
    const calls: Array<{ u: string; headers: any }> = [];
    (globalThis as any).fetch = jest.fn(async (u: string, init?: any) => {
      calls.push({ u: String(u), headers: init?.headers ?? {} });
      return resp({ ct: "video/mp4", bytes: FTYP });
    });
    const r = await P.verifyPlayableUrl("https://cdn.example.com/v/1.mp4", 2500, undefined, {
      cmsSourceApi: "https://cms-a.example.com/api",
      hlsProxyBase: "https://hls-proxy.example.com",
    });
    expect(r.verdict).toBe("playable");
    expect(calls[0].u).toBe("https://cdn.example.com/v/1.mp4");
    expect(calls[0].headers.Referer).toBe("https://cms-a.example.com/");
  });
});

// ================= H6 error 分类/去重 =================
describe("H6 error 落账分类收窄+attempt 去重", () => {
  it("403/429/500/SSL/abort/DNS/超时不判 extractor（不落账类）", () => {
    for (const msg of [
      "HTTP 403 Forbidden", "HTTP 429 Too Many Requests", "HTTP 500",
      "SSL handshake failed", "The operation was aborted",
      "Unable to resolve host x", "Connection timed out",
    ]) {
      expect(["unknown", "network", "timeout", "dns"]).toContain(R.classifyPlayErrorKind(msg));
    }
  });
  it("404/410 判 episode（单集问题不落源账）；明确 extractor 才 extractor", () => {
    expect(R.classifyPlayErrorKind("HTTP 404 Not Found")).toBe("episode");
    expect(R.classifyPlayErrorKind("HTTP 410 Gone")).toBe("episode");
    expect(R.classifyPlayErrorKind("Extractor error: no playable source")).toBe("extractor");
  });
  it("同 attempt 验可播+error 双报只落账一次；不同 attempt 累计熔断", () => {
    const api = "https://cms-a.example.com/api";
    const url = "https://hd.bad.example.com/1";
    let l = R.recordPlayFailureHealth({}, { api, playUrl: url, errorKind: "unplayable", attemptId: "a1", now: T0 });
    l = R.recordPlayFailureHealth(l, { api, playUrl: url, errorKind: "extractor", attemptId: "a1", now: T0 + 100 });
    expect(l[api].playFails).toBe(1);
    expect(l["host:hd.bad.example.com"].playFails).toBe(1);
    l = R.recordPlayFailureHealth(l, { api, playUrl: url, errorKind: "extractor", attemptId: "a2", now: T0 + 200 });
    expect(l[api].playFails).toBe(2);
  });
});

// ================= M1 验可播早停 =================
describe("M1 验可播证据足够早停不读满 1MB", () => {
  const chunkedResp = (ct: string, chunks: Uint8Array[], counter: { reads: number; cancels: number }) => ({
    ok: true, status: 200,
    headers: { get: (k: string) => (k.toLowerCase() === "content-type" ? ct : null) },
    text: async () => "",
    arrayBuffer: async () => new ArrayBuffer(0),
    body: {
      getReader: () => {
        let i = 0;
        return {
          read: async () => {
            counter.reads += 1;
            return i < chunks.length ? { done: false, value: chunks[i++] } : { done: true, value: undefined };
          },
          cancel: async () => { counter.cancels += 1; },
        };
      },
    },
  });
  it("mp4 魔数首块已判 playable：只读首块并 cancel，不读后续 100 块", async () => {
    const counter = { reads: 0, cancels: 0 };
    const chunks = [FTYP, ...Array.from({ length: 100 }, () => new Uint8Array(65536))];
    (globalThis as any).fetch = jest.fn(async () => chunkedResp("application/octet-stream", chunks, counter));
    const r = await P.verifyPlayableUrl("https://cdn.example.com/1.mp4", 2500);
    expect(r.verdict).toBe("playable");
    expect(counter.reads).toBeLessThanOrEqual(2);
    expect(counter.cancels).toBeGreaterThanOrEqual(1);
  });
  it("m3u8 清单首块含子行已足够：清单只读首块即去验分片", async () => {
    const counter = { reads: 0, cancels: 0 };
    const head = bytesOf("#EXTM3U\n#EXTINF:6,\nseg1.ts\n");
    const chunks = [head, ...Array.from({ length: 100 }, () => bytesOf("#EXTINF:6,\nsegX.ts\n"))];
    (globalThis as any).fetch = jest.fn(async (u: string) =>
      String(u).endsWith(".m3u8")
        ? chunkedResp("application/vnd.apple.mpegurl", chunks, counter)
        : resp({ ct: "video/mp2t", bytes: TS_SYNC }));
    const r = await P.verifyPlayableUrl("https://cdn.example.com/1.m3u8", 2500);
    expect(r.verdict).toBe("playable");
    expect(counter.reads).toBeLessThanOrEqual(2);
  });
});

// ================= M2 验可播假阳/假阴 =================
describe("M2 验可播假阳性/假阴性收窄", () => {
  const playlistFetch = (playlist: string, seg: any) =>
    jest.fn(async (u: string) =>
      String(u).endsWith(".m3u8")
        ? resp({ ct: "application/vnd.apple.mpegurl", body: playlist })
        : seg);
  it("清单非首行 #EXTM3U（前有垃圾行）判 unplayable 不冒充清单", async () => {
    (globalThis as any).fetch = playlistFetch("garbage\n#EXTM3U\n#EXTINF:6,\nseg1.ts\n",
      resp({ ct: "video/mp2t", bytes: TS_SYNC }));
    const r = await P.verifyPlayableUrl("https://cdn.example.com/1.m3u8", 2500);
    expect(r.verdict).toBe("unplayable");
  });
  it("分片空 body 判 unknown（无证据不冒充 playable）", async () => {
    (globalThis as any).fetch = playlistFetch("#EXTM3U\n#EXTINF:6,\nseg1.ts\n",
      resp({ ct: "video/mp2t", body: "" }));
    const r = await P.verifyPlayableUrl("https://cdn.example.com/1.m3u8", 2500);
    expect(r.verdict).toBe("unknown");
  });
  it("分片 404 判 unplayable（清单不验分片假阳性防线，守护）", async () => {
    (globalThis as any).fetch = playlistFetch("#EXTM3U\n#EXTINF:6,\nseg1.ts\n",
      resp({ status: 404, ct: "text/html", body: "nf" }));
    const r = await P.verifyPlayableUrl("https://cdn.example.com/1.m3u8", 2500);
    expect(r.verdict).toBe("unplayable");
  });
  it("分片 text/plain 但 TS 魔数实证判 playable（CT 误标不假阴性）", async () => {
    (globalThis as any).fetch = playlistFetch("#EXTM3U\n#EXTINF:6,\nseg1.ts\n",
      resp({ ct: "text/plain", bytes: TS_SYNC }));
    const r = await P.verifyPlayableUrl("https://cdn.example.com/1.m3u8", 2500);
    expect(r.verdict).toBe("playable");
  });
  it("嵌套子清单深度 6 仍验到分片判 playable（深度>4 不假阴性）", async () => {
    (globalThis as any).fetch = jest.fn(async (u: string) => {
      const s = String(u);
      const m = s.match(/l(\d)\.m3u8/);
      if (m && Number(m[1]) < 6) {
        return resp({ ct: "application/vnd.apple.mpegurl", body: `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nl${Number(m[1]) + 1}.m3u8\n` });
      }
      if (s.endsWith(".m3u8")) return resp({ ct: "application/vnd.apple.mpegurl", body: "#EXTM3U\n#EXTINF:6,\nseg1.ts\n" });
      return resp({ ct: "video/mp2t", bytes: TS_SYNC });
    });
    const r = await P.verifyPlayableUrl("https://cdn.example.com/l0.m3u8", 2500);
    expect(r.verdict).toBe("playable");
  });
  it("EXTINF 无子行判 unknown 不落账（非 unplayable 误杀）", async () => {
    (globalThis as any).fetch = playlistFetch("#EXTM3U\n#EXTINF:6,\n",
      resp({ ct: "video/mp2t", bytes: TS_SYNC }));
    const r = await P.verifyPlayableUrl("https://cdn.example.com/1.m3u8", 2500);
    expect(r.verdict).toBe("unknown");
  });
  it("空清单 body 判 unknown（守护）", async () => {
    (globalThis as any).fetch = playlistFetch("", resp({ ct: "video/mp2t", bytes: TS_SYNC }));
    const r = await P.verifyPlayableUrl("https://cdn.example.com/1.m3u8", 2500);
    expect(r.verdict).toBe("unknown");
  });
});

// ================= M3 健康账衰减/有界/水合 =================
describe("M3 健康账旧账衰减+host 有界+水合竞态", () => {
  it("prune 清 24h 前搜索/播放旧账、删空条目、保留新账", () => {
    const old = T0 - 25 * 3600 * 1000;
    const out = R.pruneHealthLedger({
      "https://old.example.com/api": { fails: 3, lastFailAt: old, playFails: 3, playFailAt: old },
      "https://new.example.com/api": { fails: 1, lastFailAt: T0, playFails: 1, playFailAt: T0 },
    }, T0);
    expect(out["https://old.example.com/api"]?.playFails ?? 0).toBe(0);
    expect(out["https://old.example.com/api"]?.fails ?? 0).toBe(0);
    expect(out["https://new.example.com/api"].playFails).toBe(1);
  });
  it("host 键封顶 200：300 个 host 只留最近 200，源 api 账不误删", () => {
    const ledger: any = { "https://cms.example.com/api": { fails: 0, playFails: 1, playFailAt: T0 } };
    for (let i = 0; i < 300; i++) {
      ledger[`host:h${i}.example.com`] = { fails: 0, playFails: 2, playFailAt: T0 - (300 - i) * 1000 };
    }
    const out = R.pruneHealthLedger(ledger, T0);
    const hosts = Object.keys(out).filter((k) => k.startsWith("host:"));
    expect(hosts.length).toBeLessThanOrEqual(200);
    expect(out["host:h299.example.com"]).toBeTruthy();
    expect(out["host:h0.example.com"]).toBeFalsy();
    expect(out["https://cms.example.com/api"]).toBeTruthy();
  });
  it("水合合并：内存新账不被旧存档覆盖、存档异键不丢", () => {
    const api = "https://cms.example.com/api";
    const stored = {
      [api]: { fails: 0, playFails: 2, playFailAt: T0 },
      "host:hd.bad.example.com": { fails: 0, playFails: 2, playFailAt: T0 },
    };
    const inMemory = { [api]: { fails: 0, playFails: 0, playOkAt: T0 + 60000 } };
    const out = R.mergeHealthLedgers(stored, inMemory);
    expect(out[api].playFails).toBe(0);
    expect(out["host:hd.bad.example.com"].playFails).toBe(2);
  });
});

// ================= M4 历史合并 =================
describe("M4 历史合并桥梁/拼凑/复活/封顶", () => {
  const hist = (extra: any = {}) => ({
    id: "a-1", title: "同名片", poster: "p.jpg", category: "电影",
    progress: 40, currentEpisode: 1, episodes: 1, watchedAt: 1000,
    lastPositionSeconds: 400, timeLeft: "", year: "2024",
    cmsSourceApi: "https://cms-a.example.com/api", cmsSourceName: "源A",
    episodeUrls: ["https://a.com/1.m3u8"], ...extra,
  });
  it("未知年份不作桥梁：2024/未知/2019 三条不全并成一条", () => {
    const out = S.mergeWatchHistory([
      hist({ id: "y24", year: "2024", watchedAt: 3000 }),
      hist({ id: "yunk", year: "", watchedAt: 2000 }),
      hist({ id: "y19", year: "2019", watchedAt: 1000 }),
    ]);
    expect(out.length).toBe(2);
    expect(out.map((x: any) => x.year).sort()).toEqual(["2019", "2024"]);
  });
  it("progress/position 同条目成对：不拼 90%+900s 假进度", () => {
    const out = S.mergeWatchHistory([
      hist({ id: "p1", progress: 90, lastPositionSeconds: 10, watchedAt: 1000 }),
      hist({ id: "p2", progress: 10, lastPositionSeconds: 900, watchedAt: 2000 }),
    ]);
    expect(out).toHaveLength(1);
    const coherent =
      (out[0].progress === 90 && out[0].lastPositionSeconds === 10) ||
      (out[0].progress === 10 && out[0].lastPositionSeconds === 900);
    expect(coherent).toBe(true);
  });
  it("最近显式重看（0 进度最新）不被旧进度复活", () => {
    const out = S.mergeWatchHistory([
      hist({ id: "old", progress: 90, lastPositionSeconds: 900, watchedAt: 1000 }),
      hist({ id: "rewatch", progress: 0, lastPositionSeconds: 0, watchedAt: 9000 }),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].progress).toBe(0);
    expect(out[0].lastPositionSeconds).toBe(0);
  });
  it("sanitize 封顶 50 按 watchedAt 新近：60 条留最新 50", () => {
    const raw = Array.from({ length: 60 }, (_, i) =>
      hist({ id: `h${i}`, title: `片${i}`, watchedAt: 1000 + i }));
    const out = storageMod.sanitizeWatchHistory(raw as any);
    expect(out).toHaveLength(50);
    expect(out.some((x: any) => x.id === "h59")).toBe(true);
    expect(out.some((x: any) => x.id === "h0")).toBe(false);
    expect(Math.min(...out.map((x: any) => x.watchedAt))).toBe(1010);
  });
});

// ================= M5 日志合并 =================
describe("M5 日志合并保首时/顺序+多类交替+环形最新入环", () => {
  beforeEach(async () => {
    setFeedbackEnabled(true);
    await clearFeedbackLogs();
  });
  it("重复合并保首条 ts 与原顺序（不移末尾不改时）", async () => {
    logFeedback("操作 甲 首条事件");
    const firstTs = getFeedbackLogs()[0].ts;
    await new Promise((r) => setTimeout(r, 15));
    logFeedback("操作 乙 中间事件");
    for (let i = 0; i < 5; i++) logFeedback("操作 甲 首条事件");
    const logs = getFeedbackLogs();
    const aIdx = logs.findIndex((l) => l.message.includes("甲"));
    const bIdx = logs.findIndex((l) => l.message.includes("乙"));
    expect(aIdx).toBeGreaterThanOrEqual(0);
    expect(aIdx).toBeLessThan(bIdx);
    expect(logs[aIdx].ts).toBe(firstTs);
    expect(logs.filter((l) => l.message.includes("甲")).length).toBeLessThanOrEqual(2);
  });
  it("60 类交替刷屏仍合并计数：600 条落盘 <=130 条", () => {
    for (let round = 0; round < 10; round++) {
      for (let c = 0; c < 60; c++) logFeedback(`操作 刷屏类${c} 事件`);
    }
    const logs = getFeedbackLogs();
    expect(logs.length).toBeLessThanOrEqual(130);
    expect(logs.some((l) => /重复合并|repeatCount/.test(`${l.message}${JSON.stringify(l.data ?? "")}`))).toBe(true);
  });
  it("环形被 error 占满时最新普通日志必入环、最旧淘汰", () => {
    for (let i = 0; i < 2000; i++) logFeedback(`错误 extractor 事件${i}`); // 第四批环上限2000
    logFeedback("操作 最新普通事件");
    const logs = getFeedbackLogs();
    expect(logs).toHaveLength(2000);
    expect(logs.some((l) => l.message.includes("最新普通事件"))).toBe(true);
    expect(logs.some((l) => l.message === "错误 extractor 事件0")).toBe(false);
  });
});

// ================= M6 seek 重置封顶（纯） =================
describe("M6 seek 无限重置封顶", () => {
  const base = { buffering: true, hasFrame: true, isLive: false, error: false, scrubbing: false };
  it("首次 seek 重置计时（守护）；重置已 2 次后不再重置", () => {
    expect(R.seekDecision({ ...base, autoSwitchResets: 0 }).resetAutoSwitchTimer).toBe(true);
    expect(R.seekDecision({ ...base, autoSwitchResets: 2 }).resetAutoSwitchTimer).toBe(false);
    expect(R.seekDecision({ ...base, autoSwitchResets: 5 }).action).toBe("apply-now");
  });
  it("持续缓冲 >=30s 后 seek 不再重置（总时长封顶防永不换源）", () => {
    expect(R.seekDecision({ ...base, bufferingElapsedMs: 31000 }).resetAutoSwitchTimer).toBe(false);
    expect(R.seekDecision({ ...base, bufferingElapsedMs: 5000 }).resetAutoSwitchTimer).toBe(true);
  });
});

// ================= M7 data 默认口径/onRoute =================
describe("M7 data 默认口径不外溢非池+onRoute 全程双腿", () => {
  const hangFetch = (record: Array<{ u: string; at: number }>) =>
    jest.fn((url: string, init?: any) => {
      record.push({ u: String(url), at: Date.now() });
      return new Promise((_res, rej) => {
        const err = () => rej(Object.assign(new Error("aborted"), { name: "AbortError" }));
        if (init?.signal?.aborted) { err(); return; }
        init?.signal?.addEventListener?.("abort", err, { once: true });
      });
    });
  it("非池默认 list 腿 60%（4800）不套池地板 4000", async () => {
    useFake();
    const record: Array<{ u: string; at: number }> = [];
    (globalThis as any).fetch = hangFetch(record);
    let settled = false;
    const p = searchCmsByTitle("https://cms.example.com/api", "某片", 8000)
      .then(() => { settled = true; }, () => { settled = true; });
    await advance(4200);
    expect(settled).toBe(false);
    await advance(800);
    expect(settled).toBe(true);
    await p;
  });
  it("非池 rememberedHedge 不套 1500：记忆路 60% 独占后才对冲", async () => {
    useFake();
    setProxyBases("https://proxy.example.com", "");
    setSourceRoutes({ "https://cms.example.com/api": { route: "direct", at: Date.now() } } as any);
    const record: Array<{ u: string; at: number }> = [];
    (globalThis as any).fetch = hangFetch(record);
    const p = searchCmsByTitle("https://cms.example.com/api", "某片", 8000).catch(() => undefined);
    await advance(1600);
    expect(record.some((r) => r.u.includes("proxy.example.com"))).toBe(false);
    await advance(2000);
    expect(record.some((r) => r.u.includes("proxy.example.com"))).toBe(true);
    await advance(6000);
    await p;
  });
  it("池路径（reserveMs 在场）仍地板 4000（守护）", async () => {
    useFake();
    const record: Array<{ u: string; at: number }> = [];
    (globalThis as any).fetch = hangFetch(record);
    let settled = false;
    const p = searchCmsByTitle("https://cms.example.com/api", "某片", 8000,
      undefined, "interactive", true, undefined, { reserveMs: 1000 } as any)
      .then(() => { settled = true; }, () => { settled = true; });
    await advance(4200);
    expect(settled).toBe(true);
    await p;
  });
  it("onRoute 末次回报含 list+回落两段 legs（不只记末腿）", async () => {
    (globalThis as any).fetch = jest.fn(async (url: string) => {
      const u = String(url);
      if (u.includes("ac=videolist")) {
        return resp({ ct: "application/json", body: JSON.stringify({ list: [{ vod_id: 1, vod_name: "某片", vod_pic: "x", vod_year: 2024 }] }) });
      }
      return resp({ ct: "application/json", body: JSON.stringify({ list: [] }) });
    });
    const infos: any[] = [];
    const d = await searchCmsByTitle("https://cms.example.com/api", "某片", 8000,
      undefined, "interactive", true, undefined,
      { onRoute: (info: any) => infos.push(info) } as any);
    expect(d.list).toHaveLength(1);
    const last = infos[infos.length - 1];
    const stages = (last.legs || []).map((l: any) => l.stage);
    expect(stages).toContain("list");
    expect(stages).toContain("fallback");
  });
  it("竞速落败在途腿 outcome=aborted 不记 fail", async () => {
    setProxyBases("https://proxy.example.com", "");
    setSourceRoutes({ "https://cms.example.com/api": { route: "direct", at: Date.now() } } as any);
    (globalThis as any).fetch = jest.fn((url: string, init?: any) => {
      const u = String(url);
      if (u.includes("proxy.example.com")) {
        return new Promise((_res, rej) => {
          init?.signal?.addEventListener?.("abort", () =>
            rej(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
        });
      }
      return new Promise((res) => setTimeout(() => res(resp({
        ct: "application/json",
        body: JSON.stringify({ list: [{ vod_id: 1, vod_name: "某片", vod_pic: "x", vod_year: 2024 }] }),
      })), 160));
    });
    const infos: any[] = [];
    await searchCmsByTitle("https://cms.example.com/api", "某片", 3000,
      undefined, "interactive", true, undefined,
      { rememberedHedgeMs: 50, onRoute: (info: any) => infos.push(info) } as any);
    const legs = infos[infos.length - 1].legs;
    const proxyLeg = legs.find((l: any) => l.route === "proxy");
    expect(proxyLeg).toBeTruthy();
    expect(proxyLeg.outcome).toBe("aborted");
  });
});

// ================= M8 横屏几何比例假设 =================
describe("M8 横屏几何日志不假设 16:9 冒充实测", () => {
  const zero = { top: 0, left: 0, right: 0, bottom: 0 };
  it("无实测 videoAspect：aspectAssumed=true 且 videoAspect=null", () => {
    const g = L.landscapeVideoGeometry({ w: 837, h: 388, aspect: "fit", insets: zero });
    expect(g.aspectAssumed).toBe(true);
    expect(g.videoAspect).toBeNull();
  });
  it("有实测 4:3：aspectAssumed=false 且按实测算黑边", () => {
    const g = L.landscapeVideoGeometry({ w: 837, h: 388, videoAspect: 4 / 3, aspect: "fit", insets: zero });
    expect(g.aspectAssumed).toBe(false);
    expect(g.videoAspect).toBeCloseTo(4 / 3);
    expect(g.leftBar).toBeGreaterThan(150);
  });
});

// ================= Low 纯函数 =================
describe("Low positionToApply 0 秒/超 duration/findHistoryEntry/恢复出厂", () => {
  it("switch 0 秒照常应用（显式回起点不跳过）", () => {
    expect(R.positionToApply({ origin: "switch", seconds: 0, attemptKey: "a2", appliedAttemptKey: "a1" })).toBe(0);
  });
  it("seek/续播超 duration 钳到 duration（守护）", () => {
    expect(R.positionToApply({ origin: "switch", seconds: 9999, attemptKey: "a2", appliedAttemptKey: "", duration: 3600 })).toBe(3600);
  });
  it("freezePositionIntent 显式后退意图不取 max", () => {
    expect(R.freezePositionIntent({
      intentSeconds: 90, playerSeconds: 100, stateSeconds: 100, error: false, intentExplicit: true,
    })).toBe(90);
  });
  it("findHistoryEntryIn 同名多版：同源优先、异年无证据不猜", () => {
    const history = [
      { id: "v19", title: "同名片", year: "2019", watchedAt: 9000, cmsSourceApi: "https://cms-b.example.com/api" },
      { id: "v24", title: "同名片", year: "2024", watchedAt: 1000, cmsSourceApi: "https://cms-a.example.com/api" },
    ];
    expect(S.findHistoryEntryIn(history, { id: "x", title: "同名片", year: "", cmsSourceApi: "https://cms-a.example.com/api" })?.id).toBe("v24");
    expect(S.findHistoryEntryIn(history, { id: "x", title: "同名片", year: "2024", cmsSourceApi: "" })?.id).toBe("v24");
    expect(S.findHistoryEntryIn(history, { id: "x", title: "同名片", year: "", cmsSourceApi: "" })).toBeNull();
    expect(S.findHistoryEntryIn(history, { id: "v19", title: "同名片", year: "2024", cmsSourceApi: "" })?.id).toBe("v19");
  });
  it("恢复出厂健康状态全清（账+会话集）", () => {
    const s = R.factoryResetHealthState();
    expect(s.ledger).toEqual({});
    expect([...s.sessionFailedApis]).toEqual([]);
    expect([...s.sessionFailedHosts]).toEqual([]);
  });
});

// ================= Player 组件级 H6/H7/M6/Low =================
const SOURCES = [
  { id: "s1", name: "源A", api: "https://cms-a.example.com/api", enabled: true, isDefault: true },
  { id: "s2", name: "源B", api: "https://cms-b.example.com/api", enabled: true },
];
const walkAll = (utils: any): any[] => {
  const out: any[] = [];
  const walk = (n: any) => { if (!n || typeof n !== "object") return; out.push(n); (n.children || []).forEach(walk); };
  walk(utils.container);
  return out;
};
const gestureZone = (utils: any) =>
  walkAll(utils).find((n) => n.props?.onResponderGrant && n.props?.onResponderMove && !n.props?.accessibilityLabel);
const touch = async (zone: any, type: string, x: number, y = 200) => {
  const ts = Date.now();
  await fireEvent(zone, type, {
    persist: () => {},
    nativeEvent: {
      locationX: x, locationY: y, pageX: x, pageY: y, timestamp: ts,
      touches: [{ identifier: 0, locationX: x, locationY: y, pageX: x, pageY: y }],
      changedTouches: [{ identifier: 0, locationX: x, locationY: y, pageX: x, pageY: y }],
    },
    touchHistory: {
      touchBank: [{ touchActive: type !== "responderRelease", startPageX: x, startPageY: y, currentPageX: x, currentPageY: y, startTimeStamp: ts, currentTimeStamp: ts }],
      numberActiveTouches: type === "responderRelease" ? 0 : 1,
      indexOfSingleActiveTouch: 0, mostRecentTimeStamp: ts,
    },
  });
};
const tapZone = async (utils: any, x: number) => {
  const zone = gestureZone(utils);
  await touch(zone, "responderGrant", x);
  await touch(zone, "responderRelease", x);
};
const doubleTap = async (utils: any, x = 280) => { await tapZone(utils, x); await tapZone(utils, x); await flush(); };

const renderPlayer = async (opts: any = {}) => {
  const onAutoSwitch: any = jest.fn();
  const onPlaybackError: any = jest.fn();
  const onPlaybackOk: any = jest.fn();
  const utils: any = await render(
    <PlayerPage
      {...({
        item: {
          id: "cms-601", cmsId: "601", title: "播放测试剧", poster: "", category: "电视剧",
          year: "2024", episodes: 3, cmsSourceApi: SOURCES[0].api, cmsSourceName: "源A",
          episodeUrls: [1, 2, 3].map((n) => `https://a.com/${n}.m3u8`),
        },
        launchTick: 0, selectedEpisode: 1, setSelectedEpisode: () => {},
        lang: "zh-CN",
        t: (k: string) => tr("zh-CN" as any, k),
        tf: (k: string, v: any) => trf("zh-CN" as any, k, v),
        prefs: { autoPlay: false, loopSingle: false, quality: "AUTO", speed: 1, subtitles: false, subtitleUrl: "", aspect: "fit" },
        setQuality: () => {}, setSpeed: () => {}, setAspect: jest.fn(),
        videoSources: SOURCES, adultFilter: true, hideAdultSource: false,
        probes: { s2: { status: "ok", ms: 10, streamMs: 10, probedAt: Date.now() } },
        probe: jest.fn(), resumePosition: opts.resumePosition ?? 0, related: [],
        onClose: () => {}, onSwitchSource: () => {}, onAutoSwitch,
        onPlaybackError, onPlaybackOk,
        onProgress: () => {}, onEndedMark: () => {}, onEpisodePlayed: () => {},
        onOpenRelated: () => {}, onGestureHintShown: () => {}, showToast: jest.fn(),
      } as any)}
    />,
  );
  await flush();
  return { utils, onAutoSwitch, onPlaybackError, onPlaybackOk };
};
const setupPlayerEnv = async () => {
  useFake();
  Dimensions.set({
    window: { width: 390, height: 844, scale: 2, fontScale: 1 },
    screen: { width: 390, height: 844, scale: 2, fontScale: 1 },
  } as any);
  Object.assign((SafeArea as any).useSafeAreaInsets(), { top: 0, left: 0, bottom: 0, right: 0 });
  Object.keys(mockListeners).forEach((k) => delete mockListeners[k]);
  mockPlayer.currentTime = 0;
  mockPlayer.duration = 3600;
  mockPlayer.bufferedPosition = 0;
  mockPlayer.play.mockClear(); mockPlayer.pause.mockClear(); mockPlayer.replace.mockClear();
  __resetOrientationControllerForTest();
  __setSlowBufferMsForTest(60000);
  __setFirstFrameSwitchMsForTest(60000);
  __setBufferSwitchMsForTest(60000);
  setFeedbackEnabled(true);
  await clearFeedbackLogs();
};
const teardownPlayerEnv = () => {
  __setSlowBufferMsForTest(8000);
  __setFirstFrameSwitchMsForTest(8000);
  __setBufferSwitchMsForTest(15000);
  __resetOrientationControllerForTest();
};

describe("H6 Player error 分类与同 attempt 去重（组件级）", () => {
  beforeEach(setupPlayerEnv);
  afterEach(teardownPlayerEnv);
  it.each([
    ["HTTP 403 Forbidden", "unknown"],
    ["HTTP 429 Too Many Requests", "unknown"],
    ["HTTP 500 Internal Server Error", "unknown"],
    ["SSL handshake failed", "unknown"],
    ["The operation was aborted", "unknown"],
    ["HTTP 404 Not Found", "episode"],
    ["Extractor error: no playable source", "extractor"],
  ])("error %s 落账类=%s", async (msg, kind) => {
    const { onPlaybackError } = await renderPlayer();
    await emit("statusChange", { status: "error", error: { message: msg } });
    await flush();
    expect(onPlaybackError).toHaveBeenCalledTimes(1);
    expect(onPlaybackError.mock.calls[0][0].errorKind).toBe(kind);
  });
  it("同 attempt error 连发两次只报一次落账（双报去重）", async () => {
    const { onPlaybackError } = await renderPlayer();
    await emit("statusChange", { status: "error", error: { message: "Extractor error: no playable source" } });
    await emit("statusChange", { status: "error", error: { message: "Extractor error: no playable source" } });
    await flush();
    expect(onPlaybackError).toHaveBeenCalledTimes(1);
  });
});

describe("H7 Player 后退 seek 意图/手动重试保留（组件级）", () => {
  beforeEach(setupPlayerEnv);
  afterEach(teardownPlayerEnv);
  it("后退 seek 100->90 后旧 timeUpdate=100 不覆盖，error 切源 resume=90", async () => {
    const { utils, onAutoSwitch } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    mockPlayer.currentTime = 100;
    await emit("timeUpdate", { currentTime: 100, bufferedPosition: 120 });
    await doubleTap(utils, 50);
    expect(mockPlayer.currentTime).toBe(90);
    await emit("timeUpdate", { currentTime: 100, bufferedPosition: 120 });
    await emit("statusChange", { status: "error", error: { message: "Extractor error: no playable source" } });
    await flush();
    expect(onAutoSwitch).toHaveBeenCalled();
    expect(onAutoSwitch.mock.calls[0][0]).toBe(90);
  });
  it("手动重试保留 seek 位置：seek 到 30 后 error 点重试 sourceLoad 回 30", async () => {
    const { utils } = await renderPlayer({ resumePosition: 0 });
    await emit("statusChange", { status: "readyToPlay" });
    mockPlayer.currentTime = 20;
    await emit("timeUpdate", { currentTime: 20, bufferedPosition: 60 });
    await doubleTap(utils, 280);
    expect(mockPlayer.currentTime).toBe(30);
    await emit("statusChange", { status: "error", error: { message: "Extractor error: no playable source" } });
    await flush();
    const retryBtn = utils.getByText("重试");
    await fireEvent.press(retryBtn);
    await flush();
    mockPlayer.currentTime = 0;
    await emit("sourceLoad", {});
    await flush();
    expect(mockPlayer.currentTime).toBe(30);
  });
});

describe("M6 Player buffering 闪断不重排满阈值（组件级）", () => {
  beforeEach(setupPlayerEnv);
  afterEach(teardownPlayerEnv);
  it("缓冲 4s 闪断恢复再缓冲，累计满 5s 阈值即切（不重计 5s）", async () => {
    __setBufferSwitchMsForTest(5000);
    const { onAutoSwitch } = await renderPlayer();
    await emit("statusChange", { status: "readyToPlay" });
    await emit("statusChange", { status: "loading" });
    await advance(4000);
    await emit("statusChange", { status: "readyToPlay" });
    await advance(300);
    await emit("statusChange", { status: "loading" });
    await advance(1200);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });
});

describe("Low Player 进度条无障碍值/seek 钳制（组件级）", () => {
  beforeEach(setupPlayerEnv);
  afterEach(teardownPlayerEnv);
  it("进度条 accessibilityValue 带 min/max/now", async () => {
    const { utils } = await renderPlayer();
    mockPlayer.duration = 100;
    await emit("statusChange", { status: "readyToPlay" });
    mockPlayer.currentTime = 30;
    await emit("timeUpdate", { currentTime: 30, bufferedPosition: 50 });
    await flush();
    const track = utils.getByLabelText("播放进度");
    expect(track.props.accessibilityValue).toMatchObject({ min: 0, max: 100, now: 30 });
  });
  it("seek 超 duration 钳到 duration（95+10 -> 100）", async () => {
    const { utils } = await renderPlayer();
    mockPlayer.duration = 100;
    await emit("statusChange", { status: "readyToPlay" });
    mockPlayer.currentTime = 95;
    await emit("timeUpdate", { currentTime: 95, bufferedPosition: 100 });
    await doubleTap(utils, 280);
    expect(mockPlayer.currentTime).toBe(100);
  });
});

// ================= M9 SAF 残文件 =================
describe("M9 SAF 写失败删残文件", () => {
  beforeEach(async () => {
    mockShareAsync.mockClear();
    mockSafDelete.mockClear();
    mockFsDelete.mockClear();
    mockSaf.requestDirectoryPermissionsAsync.mockClear();
    mockSaf.createFileAsync.mockClear();
    mockSaf.writeAsStringAsync.mockClear();
    mockSaf.requestDirectoryPermissionsAsync.mockImplementation(async () => ({ granted: true, directoryUri: "content://downloads" }));
    mockSaf.createFileAsync.mockImplementation(async () => "content://downloads/luna-feedback.zip");
    setFeedbackEnabled(true);
    await clearFeedbackLogs();
    logFeedback("操作 测试 导出前日志");
  });
  it("createFile 成功但 write 失败：删除 SAF 残文件且不假报成功", async () => {
    mockSaf.writeAsStringAsync.mockImplementation(async () => { throw new Error("SAF write failed"); });
    const utils: any = await render(<Harness>{(ctx) => <FeedbackPage ctx={ctx} />}</Harness>);
    await flush();
    await fireEvent.press(utils.getByText(/保存到下载|保存.*下载/));
    await flush(24);
    const deletedSaf = [...mockSafDelete.mock.calls, ...mockFsDelete.mock.calls]
      .some((c: any[]) => String(c[0]).includes("content://downloads/luna-feedback.zip"));
    expect(deletedSaf).toBe(true);
    expect(mockShareAsync).not.toHaveBeenCalled();
    const logs = getFeedbackLogs().map((l) => l.message).join("\n");
    expect(logs).not.toMatch(/已保存到所选目录/);
  });
});
