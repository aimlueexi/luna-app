// QA 定稿（2026-12-31，第一批播放链路 CR-20261231-playback-chain-batch1，
// 全套道）。只 QA 写/改用例，禁止改业务代码；本文件定稿验收标准 +
// 修前红证据，修后由 QA 第二轮判定（旧口径冲突用例清单见 QA 报告，
// 本轮不改旧文件，避免修前绿被污染）。
// Lu 拍板口径：seek 立即执行；熔断 2–30 分钟指数退避、源+host 双记；
// 验可播超时 2.5 秒；门控 partial 不延期、slow 硬上限 +2 秒；池预算
// 8 秒；横屏 fit 纯黑对称、比例选择记住；反馈包保存到下载+可选分享；
// 首次续播 >5 秒保留、换源位置无条件保留。范围另含历史重复合并、
// 日志环形上限 200→1000（第四批再→2000）+ 高频重复合并/限流（单条 2000 保持）。
//
// ==== 期望新 API（Developer 实现并接入 App/Player，签名即契约）====
// src/probe.ts:
//   VERIFY_PLAYABLE_TIMEOUT_MS = 2500
//   verifyPlayableUrl(url, timeoutMs?, signal?):
//     Promise<{verdict:"playable"|"unplayable"|"unknown", reason:string,
//              host:string, isM3u8:boolean}>
//     非 m3u8：HTML/JSON/文本 Content-Type 或 body 嗅探判 unplayable；
//     video/* 或 octet-stream+视频魔数(ftyp/EBML/TS sync)判 playable；
//     m3u8 清单+首子资源可达 playable、清单非 #EXTM3U unplayable；
//     超时/DNS/网络/502-504/abort 判 unknown（不落账）；404/410 unplayable。
//   checkStreamAlive 同口径强化（非 m3u8 不再只看状态码）。
// src/playbackResolve.ts（纯函数，ledger 不可变更新、返回新对象）:
//   type HealthEntry={fails:number,lastMs?:number,lastFailAt?:number,
//     lastOkAt?:number,unsupportedSearch?:boolean,playFails?:number,
//     playFailAt?:number,playOkAt?:number}
//   type HealthLedger=Record<string,HealthEntry>  // key=api 或 `host:<host>`
//   recordSearchOkHealth(ledger,api,ms,now):HealthLedger
//     // 搜索成功只清搜索账 fails，绝不清 playFails
//   recordPlayFailureHealth(ledger,{api,playUrl,errorKind,now}):HealthLedger
//     // errorKind:"extractor"|"http"|"unplayable" 落账（api+host 双记）；
//     // "dns"|"network"|"timeout"|"unknown" 不落账原样返回
//   recordPlayOkHealth(ledger,{api,playUrl,now}):HealthLedger // 半开成功清播放账
//   playCircuitCooldownMs(playFails):number // 2min 起翻倍、上限 30min
//   isPlayCircuitOpen(ledger,{api,playUrl?,now}):boolean // 任一账 >=2 且冷却内
//   partitionPlayCandidates(sources,ledger,{now,manual?,sessionFailedApis?,
//     sessionFailedHosts?}):{ordered,skipped}
//     // 自动：熔断/会话已失败跳过；manual 不拦；全跳过时半开恰 1 个
//     // （playFailAt 最早者），禁止 0 候选
//   isWinnerPlayExcluded(ledger,{api,playUrl,now,manual?,sessionFailedApis?,
//     sessionFailedHosts?}):boolean // 赢家落定前复核（跨源同 host 也拦）
//   planResolve 新增 opts.currentPlayCircuitOpen?:boolean
//     // retry 且当前源播放熔断：useCurrent=false、池立即启动（不回头）
//   gateDecision({gateStreamMs,anyProbing}):
//     {action:"switch"|"defer",maxDeferMs:number}
//     // partial(探活在途)不延期 switch/0；slow>=4000 且无在途 defer/2000；
//     // fast<4000 switch；无证据无在途 switch（池竞速兜底）
//   seekDecision({buffering,hasFrame,isLive,error,scrubbing}):
//     {action:"apply-now"|"apply-on-release"|"reject",
//      resetAutoSwitchTimer:boolean,logOnce:boolean}
//     // 缓冲期立即执行并重置换源计时；拖动中松手落位一次；直播/error 拒绝
//   positionToApply({origin:"first-open"|"switch",seconds,attemptKey,
//     appliedAttemptKey,duration?}):number|null
//     // first-open 仅 >5；switch 无条件（含 <=5）；同 attempt 重复 null、
//     // 新 attempt 同秒数照常应用；钳 [0,duration]
//   freezePositionIntent({intentSeconds,playerSeconds,stateSeconds,error}):
//     number // error 后 player 被重置 0 不得污染已冻结意图
// src/data.ts:
//   searchCmsByTitle 默认（池路径不传 opts 时）list 腿固定地板 4000ms
//     （不对总预算 60% 切分）、rememberedHedgeMs 默认 1500（与搜索路径
//     对齐）；显式 listCapMs/rememberedHedgeMs 仍优先。
//   SearchCmsOptions 新增 onRoute?:(info:{route,ms,legs:Array<{route,ms,
//     outcome:"win"|"fail"|"timeout",errorKind?:string}>})=>void
//     // 池 attempt 日志据此记胜出路由+双腿耗时/错误类（脱敏：不含完整
//     // URL/token，legs 只带 route/ms/outcome/errorKind）
// src/landscapeLayout.ts:
//   landscapeVideoGeometry({w,h,videoAspect?,aspect,insets}):
//     {contentFit:"contain"|"cover",videoW,videoH,leftBar,rightBar,
//      topBar,bottomBar,barColor:"#000000"}
//     // fit 对称（左右差<=1、insets 不吃视频区）；fill 黑边 0
// src/storage.ts:
//   mergeWatchHistory(entries):VideoItem[]
//     // 同片（规范化片名+年份兼容）不同源/入口合并：基条=最近 watchedAt，
//     // 同集时 progress/lastPositionSeconds 取最大不丢；异年不合并；
//     // sanitizeWatchHistory 水合时同口径合并（旧数据 fixture 不丢进度）
// src/Feedback.tsx: 导出双通道 UI——「保存到下载」默认通道经
//   expo-file-system StorageAccessFramework 选目录写入 zip，不调
//   shareAsync；「分享」为可选次选通道调 shareAsync。保存被拒/取消
//   不得假报成功、不得自动改走分享。
// src/feedbackLog.ts: FEEDBACK_LOG_LIMIT=2000（第四批）；同类连续重复日志合并/
//   限流（同 message 连续重复只记首条+计数标记，或等效节流：100 条
//   相同高频日志落盘条数 <=3 且计数可查）；关键 error 不被高频刷屏
//   冲掉（error 后刷 500 条高频重复，error 仍在）；单条上限 2000 保持。
// 接入要求（组件级用例覆盖）：Player 缓冲期 seek 立即落位、拖动松手
//   一次落位且一次拖动新增日志 <=3 条、partial 门控到点即切、
//   换源位置 <=5 秒/同秒数应用且有位置应用日志、seek 重置换源计时。
import { act, cleanup, fireEvent, render } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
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
import {
  FEEDBACK_ENTRY_LIMIT, FEEDBACK_LOG_LIMIT, clearFeedbackLogs,
  getFeedbackLogs, logFeedback, setFeedbackEnabled,
} from "../src/feedbackLog";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// ---- 原生模块 mock（Player/Feedback 组件级）----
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
const mockSaf = {
  requestDirectoryPermissionsAsync: jest.fn(async () => ({ granted: true, directoryUri: "content://downloads" })),
  createFileAsync: jest.fn(async (..._a: any[]) => "content://downloads/luna-feedback.zip"),
  writeAsStringAsync: jest.fn(async (..._a: any[]) => undefined),
  readDirectoryAsync: jest.fn(async () => []),
};
function mockFs() { return ({
  cacheDirectory: "file:///cache/", documentDirectory: "file:///docs/",
  EncodingType: { UTF8: "utf8", Base64: "base64" },
  writeAsStringAsync: jest.fn(async (..._a: any[]) => undefined),
  readAsStringAsync: jest.fn(async () => "{}"),
  getInfoAsync: jest.fn(async () => ({ exists: true, size: 1024 })),
  deleteAsync: jest.fn(async () => undefined),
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

// fetch 响应桩：headers.get/text/arrayBuffer/body reader 全给，
// Developer 无论用哪条读法都能拿到 Content-Type 与首字节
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
const EBML = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x93, 0x42, 0x82, 0x88]);
const TS_SYNC = new Uint8Array([0x47, 0x40, 0x11, 0x10, 0, 0, 0, 0]);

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

// ================= ① 验可播 =================
describe("① 验可播：非 m3u8 内容判定（金鹰型假阳性）", () => {
  const alive = (url: string) => P.checkStreamAlive(url, 2500);
  it("HTML 云播页 200 判不可播", async () => {
    (globalThis as any).fetch = jest.fn(async () =>
      resp({ ct: "text/html; charset=utf-8", body: "<html><body>player</body></html>" }));
    await expect(alive("https://hd.example.com/play/1")).resolves.toBe(false);
  });
  it("JSON 错误体 200 判不可播", async () => {
    (globalThis as any).fetch = jest.fn(async () =>
      resp({ ct: "application/json", body: JSON.stringify({ code: -1, msg: "no" }) }));
    await expect(alive("https://hd.example.com/play/1")).resolves.toBe(false);
  });
  it("text/plain 错误页 200 判不可播", async () => {
    (globalThis as any).fetch = jest.fn(async () =>
      resp({ ct: "text/plain", body: "Forbidden" }));
    await expect(alive("https://hd.example.com/play/1")).resolves.toBe(false);
  });
  it("octet-stream 但 body 是 HTML（CT 伪装）判不可播", async () => {
    (globalThis as any).fetch = jest.fn(async () =>
      resp({ ct: "application/octet-stream", body: "<!DOCTYPE html><html></html>" }));
    await expect(alive("https://hd.example.com/play/1")).resolves.toBe(false);
  });
  it("video/mp4 Content-Type 判可播（守护）", async () => {
    (globalThis as any).fetch = jest.fn(async () =>
      resp({ ct: "video/mp4", bytes: FTYP }));
    await expect(alive("https://cdn.example.com/1.mp4")).resolves.toBe(true);
  });
  it("octet-stream + ftyp 魔数判可播", async () => {
    (globalThis as any).fetch = jest.fn(async () =>
      resp({ ct: "application/octet-stream", bytes: FTYP }));
    await expect(alive("https://cdn.example.com/stream/1")).resolves.toBe(true);
  });
  it("octet-stream + EBML 魔数判可播", async () => {
    (globalThis as any).fetch = jest.fn(async () =>
      resp({ ct: "application/octet-stream", bytes: EBML }));
    await expect(alive("https://cdn.example.com/stream/1")).resolves.toBe(true);
  });
  it("octet-stream + TS sync 魔数判可播", async () => {
    (globalThis as any).fetch = jest.fn(async () =>
      resp({ ct: "application/octet-stream", bytes: TS_SYNC }));
    await expect(alive("https://cdn.example.com/stream/1")).resolves.toBe(true);
  });
  it("m3u8 清单+首分片可达判可播（守护）", async () => {
    (globalThis as any).fetch = jest.fn(async (u: string) =>
      String(u).endsWith(".m3u8")
        ? resp({ ct: "application/vnd.apple.mpegurl", body: "#EXTM3U\n#EXTINF:6,\nseg1.ts\n" })
        : resp({ ct: "video/mp2t", bytes: TS_SYNC }));
    await expect(alive("https://cdn.example.com/1.m3u8")).resolves.toBe(true);
  });
  it("m3u8 地址返回 HTML 判不可播（守护）", async () => {
    (globalThis as any).fetch = jest.fn(async () =>
      resp({ ct: "text/html", body: "<html>err</html>" }));
    await expect(alive("https://cdn.example.com/1.m3u8")).resolves.toBe(false);
  });
});

describe("① verifyPlayableUrl 三值证据", () => {
  it("VERIFY_PLAYABLE_TIMEOUT_MS=2500（Lu 拍板）", () => {
    expect(P.VERIFY_PLAYABLE_TIMEOUT_MS).toBe(2500);
  });
  it("HTML 判 unplayable 且带 host/isM3u8=false", async () => {
    (globalThis as any).fetch = jest.fn(async () =>
      resp({ ct: "text/html", body: "<html></html>" }));
    const r = await P.verifyPlayableUrl("https://hd.kuktxu.example.com/play/1");
    expect(r.verdict).toBe("unplayable");
    expect(r.host).toBe("hd.kuktxu.example.com");
    expect(r.isM3u8).toBe(false);
  });
  it("验证超时判 unknown（不冒充不可播、不落账依据）", async () => {
    useFake();
    (globalThis as any).fetch = jest.fn((_u: string, init?: any) =>
      new Promise((_res, rej) => {
        init?.signal?.addEventListener?.("abort", () =>
          rej(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
      }));
    const p = P.verifyPlayableUrl("https://slow.example.com/1.m3u8", 2500);
    await advance(2600);
    await expect(p).resolves.toMatchObject({ verdict: "unknown" });
  });
  it("DNS 解析失败判 unknown", async () => {
    (globalThis as any).fetch = jest.fn(async () => {
      throw new TypeError('fetch failed: java.net.UnknownHostException: Unable to resolve host "x.example.com"');
    });
    const r = await P.verifyPlayableUrl("https://x.example.com/1.m3u8", 2500);
    expect(r.verdict).toBe("unknown");
  });
  it("404 判 unplayable、503 判 unknown", async () => {
    (globalThis as any).fetch = jest.fn(async () => resp({ status: 404, ct: "text/html", body: "nf" }));
    await expect(P.verifyPlayableUrl("https://c.example.com/1.mp4", 2500))
      .resolves.toMatchObject({ verdict: "unplayable" });
    (globalThis as any).fetch = jest.fn(async () => resp({ status: 503, ct: "text/html", body: "busy" }));
    await expect(P.verifyPlayableUrl("https://c.example.com/1.mp4", 2500))
      .resolves.toMatchObject({ verdict: "unknown" });
  });
  it("外部 abort 判 unknown 不抛错", async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const r = await P.verifyPlayableUrl("https://c.example.com/1.m3u8", 2500, ctrl.signal);
    expect(r.verdict).toBe("unknown");
  });
});

// ================= ② 播放账与搜索账分离 =================
describe("② 播放失败落账/熔断（源+host 双记）", () => {
  const API_A = "https://cms-a.example.com/api";
  const API_B = "https://cms-b.example.com/api";
  const BAD = "https://hd.bad.example.com/play/1";
  const t0 = 1_700_000_000_000;
  const fail = (ledger: any, api = API_A, playUrl = BAD, errorKind = "extractor", now = t0) =>
    R.recordPlayFailureHealth(ledger, { api, playUrl, errorKind, now });

  it("播放失败落账：api 与 host 双记 playFails", () => {
    const l1 = fail({});
    expect(l1[API_A].playFails).toBe(1);
    expect(l1["host:hd.bad.example.com"].playFails).toBe(1);
    expect(l1[API_A].playFailAt).toBe(t0);
  });
  it("搜索成功只清搜索账、不清播放账（金鹰能搜不能播根因）", () => {
    let l = fail(fail({}));
    l = R.recordSearchOkHealth(l, API_A, 300, t0 + 1000);
    expect(l[API_A].fails).toBe(0);
    expect(l[API_A].playFails).toBe(2);
    expect(R.isPlayCircuitOpen(l, { api: API_A, playUrl: BAD, now: t0 + 2000 })).toBe(true);
  });
  it("源 >=2 次播放失败熔断；1 次不熔断", () => {
    expect(R.isPlayCircuitOpen(fail({}), { api: API_A, now: t0 })).toBe(false);
    expect(R.isPlayCircuitOpen(fail(fail({})), { api: API_A, now: t0 })).toBe(true);
  });
  it("跨源同 host >=2 熔断（换壳防线）：B 源同坏 host 也被拦", () => {
    let l = fail({}, API_A, BAD);
    l = fail(l, API_B, "https://hd.bad.example.com/play/9");
    expect(R.isPlayCircuitOpen(l, { api: API_B, playUrl: BAD, now: t0 })).toBe(true);
    expect(R.isWinnerPlayExcluded(l, { api: "https://cms-c.example.com/api", playUrl: BAD, now: t0 })).toBe(true);
  });
  it("退避 2–30 分钟指数：2次=2min、3次=4min、封顶30min", () => {
    expect(R.playCircuitCooldownMs(2)).toBe(2 * 60 * 1000);
    expect(R.playCircuitCooldownMs(3)).toBe(4 * 60 * 1000);
    expect(R.playCircuitCooldownMs(10)).toBe(30 * 60 * 1000);
  });
  it("冷却到期半开：2min 后不再熔断", () => {
    const l = fail(fail({}));
    expect(R.isPlayCircuitOpen(l, { api: API_A, now: t0 + 2 * 60 * 1000 - 1 })).toBe(true);
    expect(R.isPlayCircuitOpen(l, { api: API_A, now: t0 + 2 * 60 * 1000 + 1 })).toBe(false);
  });
  it("DNS/网络/超时/unknown 类不落播放账", () => {
    for (const kind of ["dns", "network", "timeout", "unknown"]) {
      const l = fail({}, API_A, BAD, kind);
      expect(l[API_A]?.playFails ?? 0).toBe(0);
      expect(l["host:hd.bad.example.com"]?.playFails ?? 0).toBe(0);
    }
  });
  it("半开探活/播放成功清播放账（api+host）", () => {
    let l = fail(fail({}));
    l = R.recordPlayOkHealth(l, { api: API_A, playUrl: BAD, now: t0 + 3 * 60 * 1000 });
    expect(l[API_A].playFails ?? 0).toBe(0);
    expect(l["host:hd.bad.example.com"].playFails ?? 0).toBe(0);
    expect(R.isPlayCircuitOpen(l, { api: API_A, playUrl: BAD, now: t0 + 3 * 60 * 1000 })).toBe(false);
  });
  it("旧健康账无播放字段兼容：不熔断、落账不丢旧字段", () => {
    const old = { [API_A]: { fails: 1, lastMs: 900, lastFailAt: t0 - 1000 } };
    expect(R.isPlayCircuitOpen(old, { api: API_A, now: t0 })).toBe(false);
    const l = fail(old);
    expect(l[API_A].fails).toBe(1);
    expect(l[API_A].lastMs).toBe(900);
    expect(l[API_A].playFails).toBe(1);
  });
  it("ledger 不可变更新（不原地改入参）", () => {
    const before: any = {};
    fail(before);
    expect(before).toEqual({});
  });
});

describe("②③ 候选分区：手动不拦/全池熔断半开/retry 不回头", () => {
  const t0 = 1_700_000_000_000;
  const srcs = [1, 2, 3].map((n) => ({
    id: `s${n}`, name: `源${n}`, api: `https://cms${n}.example.com/api`, enabled: true,
  }));
  const circuitLedger = (apis: string[], at = t0) =>
    Object.fromEntries(apis.map((a) => [a, { fails: 0, playFails: 2, playFailAt: at }]));

  it("自动分区跳过播放熔断源、保留健康源", () => {
    const { ordered, skipped } = R.partitionPlayCandidates(
      srcs, circuitLedger([srcs[0].api]), { now: t0 + 1000 });
    expect(ordered.map((s: any) => s.id)).toEqual(["s2", "s3"]);
    expect(skipped.map((s: any) => s.id)).toEqual(["s1"]);
  });
  it("手动选源不拦熔断源（用户显式意图优先）", () => {
    const { ordered, skipped } = R.partitionPlayCandidates(
      srcs, circuitLedger(srcs.map((s) => s.api)), { now: t0 + 1000, manual: true });
    expect(ordered).toHaveLength(3);
    expect(skipped).toHaveLength(0);
    expect(R.isWinnerPlayExcluded(circuitLedger([srcs[0].api]),
      { api: srcs[0].api, playUrl: "https://hd.bad.example.com/1", now: t0, manual: true })).toBe(false);
  });
  it("全池熔断半开恰 1 个（最早失败者），禁止 0 候选", () => {
    const ledger = {
      [srcs[0].api]: { fails: 0, playFails: 2, playFailAt: t0 },
      [srcs[1].api]: { fails: 0, playFails: 2, playFailAt: t0 - 60_000 },
      [srcs[2].api]: { fails: 0, playFails: 3, playFailAt: t0 - 30_000 },
    };
    const { ordered, skipped } = R.partitionPlayCandidates(srcs, ledger, { now: t0 + 1000 });
    expect(ordered.map((s: any) => s.id)).toEqual(["s2"]);
    expect(skipped).toHaveLength(2);
  });
  it("整改 H3：单次失败会话集不单独排除，>=2 熔断才排除（源+host）", () => {
    // 旧口径「会话已失败即本轮排除」强于 >=2 熔断、单次临时失败
    // 整进程误杀，已废止（整改 H3）：账 playFails=1 + 会话集在场
    // 仍保留候选、赢家不排除；守护意图改由 >=2 熔断断言承担。
    const onceLedger = { [srcs[0].api]: { fails: 0, playFails: 1, playFailAt: t0 } };
    const { ordered, skipped } = R.partitionPlayCandidates(srcs, onceLedger, {
      now: t0 + 1000, sessionFailedApis: [srcs[0].api],
    });
    expect(ordered.map((s: any) => s.id)).toEqual(["s1", "s2", "s3"]);
    expect(skipped).toHaveLength(0);
    expect(R.isWinnerPlayExcluded(onceLedger, {
      api: srcs[0].api, playUrl: "https://hd.bad.example.com/1", now: t0 + 1000,
      sessionFailedApis: [srcs[0].api], sessionFailedHosts: ["hd.bad.example.com"],
    })).toBe(false);
    // >=2 熔断仍排除：源账与 host 账任一熔断都拦（不放宽）
    const twice = R.partitionPlayCandidates(srcs, circuitLedger([srcs[0].api]), {
      now: t0 + 1000, sessionFailedApis: [srcs[0].api],
    });
    expect(twice.ordered.map((s: any) => s.id)).toEqual(["s2", "s3"]);
    expect(R.isWinnerPlayExcluded(
      { "host:hd.bad.example.com": { fails: 0, playFails: 2, playFailAt: t0 } },
      { api: srcs[1].api, playUrl: "https://hd.bad.example.com/1", now: t0 + 1000 },
    )).toBe(true);
  });
  it("③ retry 当前源播放熔断：不回头，当前源腿跳过只跑池", () => {
    const plan = R.planResolve({
      mode: "retry", hasCurrent: true, currentKnownSlow: false, poolSize: 5,
      currentPlayCircuitOpen: true,
    });
    expect(plan.useCurrent).toBe(false);
    expect(plan.poolDelayMs).toBe(0);
    expect(plan.poolBudgetMs).toBe(8000);
  });
  it("③ retry 当前源健康：既有口径不变（守护）", () => {
    const plan = R.planResolve({
      mode: "retry", hasCurrent: true, currentKnownSlow: false, poolSize: 5,
      currentPlayCircuitOpen: false,
    });
    expect(plan.useCurrent).toBe(true);
    expect(plan.extendCurrent).toBe(true);
  });
  it("池预算保持 8 秒（Lu 拍板，守护）", () => {
    expect(R.RESOLVE_POOL_BUDGET_MS).toBe(8000);
  });
});

// ================= ④ 候选日志/地板/对冲 =================
describe("④ list 腿固定地板 + rememberedHedge 对齐 + 双腿日志", () => {
  const hangFetch = (record: Array<{ u: string; at: number }>) =>
    jest.fn((url: string, init?: any) => {
      record.push({ u: String(url), at: Date.now() });
      return new Promise((_res, rej) => {
        const err = () => rej(Object.assign(new Error("aborted"), { name: "AbortError" }));
        if (init?.signal?.aborted) { err(); return; }
        init?.signal?.addEventListener?.("abort", err, { once: true });
      });
    });

  it("池路径默认 list 腿固定地板 4000ms，不对 8000 总预算 60% 切分(4800)", async () => {
    useFake();
    const record: Array<{ u: string; at: number }> = [];
    (globalThis as any).fetch = hangFetch(record);
    let settled = false;
    const p = searchCmsByTitle("https://cms.example.com/api", "某片", 8000,
      undefined, "interactive", true, undefined, { reserveMs: 1000 } as any)
      .then(() => { settled = true; }, () => { settled = true; });
    await advance(3900);
    expect(settled).toBe(false);
    await advance(300); // 4200：地板 4000 已截断，旧 60%=4800 尚未
    expect(settled).toBe(true);
    await p;
  });
  it("显式 listCapMs 仍优先于默认地板（守护）", async () => {
    useFake();
    const record: Array<{ u: string; at: number }> = [];
    (globalThis as any).fetch = hangFetch(record);
    let settled = false;
    const p = searchCmsByTitle("https://cms.example.com/api", "某片", 8000,
      undefined, "interactive", true, undefined, { listCapMs: 6000 } as any)
      .then(() => { settled = true; }, () => { settled = true; });
    await advance(4500);
    expect(settled).toBe(false);
    await advance(2000);
    expect(settled).toBe(true);
    await p;
  });
  it("池路径 rememberedHedge 默认对齐 1500ms：记忆直连未回 1.5s 即对冲代理", async () => {
    useFake();
    setProxyBases("https://proxy.example.com", "");
    setSourceRoutes({
      "https://cms.example.com/api": { route: "direct", at: Date.now() },
    } as any);
    const record: Array<{ u: string; at: number }> = [];
    (globalThis as any).fetch = hangFetch(record);
    const tStart = Date.now();
    const p = searchCmsByTitle("https://cms.example.com/api", "某片", 8000,
      undefined, "interactive", true, undefined, { reserveMs: 1000 } as any)
      .catch(() => undefined);
    await advance(1600);
    const proxyLeg = record.find((r) => r.u.includes("proxy.example.com"));
    expect(proxyLeg).toBeTruthy();
    expect((proxyLeg as any).at - tStart).toBeLessThanOrEqual(1600);
    await advance(9000);
    await p;
  });
  it("onRoute 回报胜出路由+双腿耗时/结果（池日志分因依据，脱敏）", async () => {
    setProxyBases("https://proxy.example.com", "");
    setSourceRoutes({
      "https://cms.example.com/api": { route: "direct", at: Date.now() },
    } as any);
    (globalThis as any).fetch = jest.fn(async (url: string) => {
      const u = String(url);
      if (!u.includes("proxy.example.com")) throw new TypeError("Network request failed");
      return resp({
        ct: "application/json",
        body: JSON.stringify({ list: [{ vod_id: 1, vod_name: "某片", vod_pic: "x", vod_year: 2024 }] }),
      });
    });
    const infos: any[] = [];
    const d = await searchCmsByTitle("https://cms.example.com/api", "某片", 8000,
      undefined, "interactive", true, undefined,
      { reserveMs: 1000, onRoute: (info: any) => infos.push(info) } as any);
    expect(d.list).toHaveLength(1);
    expect(infos.length).toBeGreaterThanOrEqual(1);
    const info = infos[infos.length - 1];
    expect(info.route).toBe("proxy");
    expect(Array.isArray(info.legs)).toBe(true);
    expect(info.legs.map((l: any) => l.route).sort()).toEqual(["direct", "proxy"]);
    for (const leg of info.legs) {
      expect(typeof leg.ms).toBe("number");
      expect(["win", "fail", "timeout"]).toContain(leg.outcome);
      expect(JSON.stringify(leg)).not.toMatch(/https?:\/\//);
    }
  });
});

// ================= ⑤ 门控 =================
describe("⑤ 门控：partial 不延期、slow 硬上限 +2s", () => {
  it("partial（探活在途、无 streamMs 证据）到点即切不延期", () => {
    expect(R.gateDecision({ gateStreamMs: null, anyProbing: true }))
      .toEqual({ action: "switch", maxDeferMs: 0 });
  });
  it("partial 且已有慢证据仍不延期（证据迟到不拖用户）", () => {
    expect(R.gateDecision({ gateStreamMs: 6000, anyProbing: true }).action).toBe("switch");
  });
  it("slow-confirmed（>=4000 且无在途）短延期硬上限 2000ms", () => {
    expect(R.gateDecision({ gateStreamMs: 4000, anyProbing: false }))
      .toEqual({ action: "defer", maxDeferMs: 2000 });
    expect(R.gateDecision({ gateStreamMs: 9000, anyProbing: false }).maxDeferMs).toBe(2000);
  });
  it("fast（<4000）立即切；无证据无在途立即切（池兜底）", () => {
    expect(R.gateDecision({ gateStreamMs: 3999, anyProbing: false }).action).toBe("switch");
    expect(R.gateDecision({ gateStreamMs: null, anyProbing: false }).action).toBe("switch");
  });
});

// ================= ⑥⑦ seek/位置纯决策 =================
describe("⑥ seekDecision：缓冲期立即执行", () => {
  it("缓冲中/首帧前 seek 立即执行并重置换源计时", () => {
    expect(R.seekDecision({ buffering: true, hasFrame: true, isLive: false, error: false, scrubbing: false }))
      .toEqual({ action: "apply-now", resetAutoSwitchTimer: true, logOnce: true });
    expect(R.seekDecision({ buffering: false, hasFrame: false, isLive: false, error: false, scrubbing: false }).action)
      .toBe("apply-now");
  });
  it("拖动中松手落位一次（不逐 move 执行/记日志）", () => {
    const d = R.seekDecision({ buffering: true, hasFrame: true, isLive: false, error: false, scrubbing: true });
    expect(d.action).toBe("apply-on-release");
    expect(d.logOnce).toBe(true);
    expect(d.resetAutoSwitchTimer).toBe(true);
  });
  it("直播/error 拒绝 seek（守护）", () => {
    expect(R.seekDecision({ buffering: false, hasFrame: true, isLive: true, error: false, scrubbing: false }).action).toBe("reject");
    expect(R.seekDecision({ buffering: false, hasFrame: true, isLive: false, error: true, scrubbing: false }).action).toBe("reject");
  });
});

describe("⑦ 位置意图跨换源保留", () => {
  it("换源位置 <=5 秒无条件保留（3 秒/5 秒都应用）", () => {
    expect(R.positionToApply({ origin: "switch", seconds: 3, attemptKey: "a2", appliedAttemptKey: "a1" })).toBe(3);
    expect(R.positionToApply({ origin: "switch", seconds: 5, attemptKey: "a2", appliedAttemptKey: "a1" })).toBe(5);
  });
  it("换源同秒数新 attempt 照常应用（去掉数值比较门槛）", () => {
    expect(R.positionToApply({ origin: "switch", seconds: 18, attemptKey: "a2", appliedAttemptKey: "a1" })).toBe(18);
  });
  it("同一 attempt 重复 sourceLoad 不重复应用", () => {
    expect(R.positionToApply({ origin: "switch", seconds: 18, attemptKey: "a2", appliedAttemptKey: "a2" })).toBeNull();
  });
  it("首次打开续播 >5 秒门槛保留（5 秒不跳、6 秒跳）", () => {
    expect(R.positionToApply({ origin: "first-open", seconds: 5, attemptKey: "a1", appliedAttemptKey: "" })).toBeNull();
    expect(R.positionToApply({ origin: "first-open", seconds: 6, attemptKey: "a1", appliedAttemptKey: "" })).toBe(6);
  });
  it("位置钳制 [0,duration]，负数/NaN 不应用", () => {
    expect(R.positionToApply({ origin: "switch", seconds: 9999, attemptKey: "a2", appliedAttemptKey: "", duration: 3600 })).toBe(3600);
    expect(R.positionToApply({ origin: "switch", seconds: -3, attemptKey: "a2", appliedAttemptKey: "" })).toBeNull();
    expect(R.positionToApply({ origin: "switch", seconds: NaN, attemptKey: "a2", appliedAttemptKey: "" })).toBeNull();
  });
  it("error 冻结：player.currentTime 被重置 0 不污染意图", () => {
    expect(R.freezePositionIntent({ intentSeconds: 754, playerSeconds: 0, stateSeconds: 0, error: true })).toBe(754);
    expect(R.freezePositionIntent({ intentSeconds: 754, playerSeconds: 760, stateSeconds: 758, error: false })).toBe(760);
  });
});

// ================= ⑥⑦⑤ Player 组件级 =================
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

type PlayerOpts = {
  ep?: number; resumePosition?: number; probes?: any; aspect?: string;
  launchTick?: number; sourceApi?: string; itemId?: string;
};
const renderPlayer = async (opts: PlayerOpts = {}) => {
  const cur: any = { ep: 1, resumePosition: 0, launchTick: 0, sourceApi: SOURCES[0].api, itemId: "cms-601", ...opts };
  const onAutoSwitch: any = jest.fn();
  const setAspect: any = jest.fn();
  const build = () => (
    <PlayerPage
      {...({
        item: {
          id: cur.itemId, cmsId: "601", title: "播放测试剧", poster: "", category: "电视剧",
          year: "2024", episodes: 3, cmsSourceApi: cur.sourceApi, cmsSourceName: "源A",
          episodeUrls: [1, 2, 3].map((n) => `https://a.com/${n}.m3u8`),
        },
        launchTick: cur.launchTick, selectedEpisode: cur.ep,
        setSelectedEpisode: (n: number) => { cur.ep = n; },
        lang: "zh-CN",
        t: (k: string) => tr("zh-CN" as any, k),
        tf: (k: string, v: any) => trf("zh-CN" as any, k, v),
        prefs: { autoPlay: false, loopSingle: false, quality: "AUTO", speed: 1, subtitles: false, subtitleUrl: "", aspect: cur.aspect ?? "fit" },
        setQuality: () => {}, setSpeed: () => {}, setAspect,
        videoSources: SOURCES, adultFilter: true, hideAdultSource: false,
        probes: cur.probes ?? { s2: { status: "ok", ms: 10, streamMs: 10, probedAt: Date.now() } },
        probe: jest.fn(), resumePosition: cur.resumePosition, related: [],
        onClose: () => {}, onSwitchSource: () => {}, onAutoSwitch,
        onProgress: () => {}, onEndedMark: () => {}, onEpisodePlayed: () => {},
        onOpenRelated: () => {}, onGestureHintShown: () => {}, showToast: jest.fn(),
      } as any)}
    />
  );
  const utils: any = await render(build());
  await flush();
  const rerenderWith = async (patch: PlayerOpts) => { Object.assign(cur, patch); await utils.rerender(build()); await flush(); };
  return { utils, onAutoSwitch, setAspect, rerenderWith, cur };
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
  mockPlayer.duration = 100;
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
const enterBuffering = async (atSeconds = 20) => {
  await emit("statusChange", { status: "readyToPlay" });
  mockPlayer.currentTime = atSeconds;
  await emit("statusChange", { status: "loading" });
  await flush();
};

describe("⑥ Player 缓冲期 seek 立即执行（组件级）", () => {
  beforeEach(setupPlayerEnv);
  afterEach(teardownPlayerEnv);

  it("缓冲期双击快进立即落位，不等出画面", async () => {
    const { utils } = await renderPlayer();
    await enterBuffering(20);
    await doubleTap(utils, 280);
    expect(mockPlayer.currentTime).toBe(30);
  });
  it("缓冲期进度条拖动：move 不落位不刷日志，松手落位一次且新增日志<=3条", async () => {
    const { utils } = await renderPlayer();
    await enterBuffering(20);
    const before = getFeedbackLogs().length;
    const track = utils.getByLabelText("播放进度");
    await fireEvent(track, "layout", { nativeEvent: { layout: { width: 200, height: 36, x: 0, y: 0 } } });
    await touch(track, "responderGrant", 60, 10);
    for (const x of [80, 100, 120, 140, 150]) await touch(track, "responderMove", x, 10);
    await flush();
    expect(mockPlayer.currentTime).toBe(20); // 拖动中只更新 scrub 显示
    await touch(track, "responderRelease", 150, 10);
    await flush();
    expect(mockPlayer.currentTime).toBe(75); // 松手立即落位（缓冲中不等出画面）
    expect(getFeedbackLogs().length - before).toBeLessThanOrEqual(3);
  });
  it("seek 重置自动换源计时：缓冲中 seek 后旧阈值不触发、重置后满阈值才切", async () => {
    __setBufferSwitchMsForTest(5000);
    const { utils, onAutoSwitch } = await renderPlayer();
    await enterBuffering(20);
    await advance(4000);
    await doubleTap(utils, 280); // seek 立即执行 + 计时重置
    expect(mockPlayer.currentTime).toBe(30);
    await advance(4000); // 距 seek 4s < 5s，旧计时（已 8s）不得触发
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await advance(1500); // 距 seek 5.5s 满阈值触发
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });
});

describe("⑤ Player 门控 partial 不延期（组件级）", () => {
  beforeEach(setupPlayerEnv);
  afterEach(teardownPlayerEnv);

  it("首帧超时且候选探活在途(partial)：阈值到点即切，不再 +7s 延期", async () => {
    __setFirstFrameSwitchMsForTest(3000);
    const { onAutoSwitch } = await renderPlayer({
      probes: { s2: { status: "probing", probedAt: Date.now() } },
    });
    await advance(2900);
    expect(onAutoSwitch).not.toHaveBeenCalled();
    await advance(300);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });
  it("slow-confirmed 延期硬上限 +2s：阈值+2s 内必切", async () => {
    __setFirstFrameSwitchMsForTest(3000);
    const { onAutoSwitch } = await renderPlayer({
      probes: { s2: { status: "ok", ms: 9000, streamMs: 9000, probedAt: Date.now(), episodes: 3,
        hit: { title: "播放测试剧", year: "2024", episodes: 3, episodeUrls: ["https://b.com/1.m3u8"] } } },
    });
    await advance(3100);
    // 允许短延期，但不得超过阈值+2000
    await advance(2000);
    expect(onAutoSwitch).toHaveBeenCalledTimes(1);
  });
});

describe("⑦ Player 位置跨换源应用（组件级）", () => {
  beforeEach(setupPlayerEnv);
  afterEach(teardownPlayerEnv);

  it("换源 resumePosition=3（<=5）新 attempt 应用且记位置应用日志", async () => {
    const { rerenderWith } = await renderPlayer({ resumePosition: 0 });
    await emit("statusChange", { status: "readyToPlay" });
    mockPlayer.currentTime = 0;
    await rerenderWith({ sourceApi: SOURCES[1].api, itemId: "cms-602", resumePosition: 3 });
    await emit("sourceLoad", {});
    await flush();
    expect(mockPlayer.currentTime).toBe(3);
    const logs = getFeedbackLogs().map((l) => l.message).join("\n");
    expect(logs).toMatch(/位置|续播|resume/i);
    expect(logs).toContain("3");
  });
  it("换源同秒数 18 再次应用（新 attempt 不被数值比较跳过）", async () => {
    const { rerenderWith } = await renderPlayer({ resumePosition: 18 });
    await emit("sourceLoad", {});
    await flush();
    expect(mockPlayer.currentTime).toBe(18);
    mockPlayer.currentTime = 0; // 新源流从 0 起
    await rerenderWith({ sourceApi: SOURCES[1].api, resumePosition: 18 });
    await emit("sourceLoad", {});
    await flush();
    expect(mockPlayer.currentTime).toBe(18);
  });
});

// ================= ⑧ 横屏几何 =================
describe("⑧ 横屏 fit 纯黑对称/比例记住/几何矩阵", () => {
  const zero = { top: 0, left: 0, right: 0, bottom: 0 };
  it("837x388 fit 16:9：左右黑边对称(差<=1)、纯黑、contain", () => {
    const g = L.landscapeVideoGeometry({ w: 837, h: 388, videoAspect: 16 / 9, aspect: "fit", insets: zero });
    expect(g.contentFit).toBe("contain");
    expect(Math.abs(g.leftBar - g.rightBar)).toBeLessThanOrEqual(1);
    expect(g.leftBar).toBeGreaterThan(60);
    expect(g.barColor).toBe("#000000");
    expect(g.videoW + g.leftBar + g.rightBar).toBeCloseTo(837, 0);
  });
  it("挖孔 insets 单侧不吃视频区：left inset 30 时仍对称", () => {
    const g = L.landscapeVideoGeometry({ w: 837, h: 388, videoAspect: 16 / 9, aspect: "fit", insets: { top: 0, left: 30, right: 0, bottom: 0 } });
    expect(Math.abs(g.leftBar - g.rightBar)).toBeLessThanOrEqual(1);
  });
  it("fill：黑边为 0、cover（比例选择记住的前提）", () => {
    const g = L.landscapeVideoGeometry({ w: 837, h: 388, videoAspect: 16 / 9, aspect: "fill", insets: zero });
    expect(g.contentFit).toBe("cover");
    expect(g.leftBar + g.rightBar + g.topBar + g.bottomBar).toBe(0);
  });
  it("几何矩阵：568x320/800x360/320 宽横屏 fit 均对称且不越界", () => {
    for (const [w, h] of [[568, 320], [800, 360], [480, 320], [320, 180]] as const) {
      const g = L.landscapeVideoGeometry({ w, h, videoAspect: 16 / 9, aspect: "fit", insets: zero });
      expect(Math.abs(g.leftBar - g.rightBar)).toBeLessThanOrEqual(1);
      expect(g.videoW).toBeLessThanOrEqual(w + 1);
      expect(g.videoH).toBeLessThanOrEqual(h + 1);
      expect(g.barColor).toBe("#000000");
    }
  });
  it("4:3 视频 fit 上下/左右按比例对称", () => {
    const g = L.landscapeVideoGeometry({ w: 837, h: 388, videoAspect: 4 / 3, aspect: "fit", insets: zero });
    expect(Math.abs(g.leftBar - g.rightBar)).toBeLessThanOrEqual(1);
    expect(g.videoH).toBeCloseTo(388, 0);
  });
  it("比例选择记住：loadPlaybackPrefs 读回 fill、坏值回 fit（守护）", async () => {
    await AsyncStorage.setItem("luna-playback-settings", JSON.stringify({ aspect: "fill" }));
    await expect(storageMod.loadPlaybackPrefs()).resolves.toMatchObject({ aspect: "fill" });
    await AsyncStorage.setItem("luna-playback-settings", JSON.stringify({ aspect: "bogus" }));
    await expect(storageMod.loadPlaybackPrefs()).resolves.toMatchObject({ aspect: "fit" });
  });
  it("320 小屏几何余量不回退：字幕 gap>=0、转圈不越界（守护）", () => {
    const g = landscapeMod.playerGeometry({
      w: 320, h: 568, landscape: false, insets: { top: 24, left: 0, right: 0, bottom: 0 },
      fontScale: 1.3, subtitleTrackEnabled: true, controlsVisible: true,
    } as any);
    expect(g.subtitleGap).toBeGreaterThanOrEqual(0);
    expect(g.spinnerGap).toBeGreaterThanOrEqual(0);
  });
});

// ================= ⑨ 反馈双通道 =================
describe("⑨ 反馈包保存到下载+可选分享", () => {
  beforeEach(async () => {
    mockShareAsync.mockClear();
    mockSaf.requestDirectoryPermissionsAsync.mockClear();
    mockSaf.createFileAsync.mockClear();
    mockSaf.writeAsStringAsync.mockClear();
    mockSaf.requestDirectoryPermissionsAsync.mockImplementation(async () => ({ granted: true, directoryUri: "content://downloads" }));
    setFeedbackEnabled(true);
    await clearFeedbackLogs();
    logFeedback("操作 测试 导出前日志");
  });
  const renderFeedback = async () => {
    const utils: any = await render(<Harness>{(ctx) => <FeedbackPage ctx={ctx} />}</Harness>);
    await flush();
    return utils;
  };
  it("双通道入口都在：保存到下载（默认）+ 分享（可选）", async () => {
    const utils = await renderFeedback();
    expect(utils.queryByText(/保存到下载|保存.*下载/)).toBeTruthy();
    expect(utils.queryByText(/^分享$|分享反馈|通过.*分享/)).toBeTruthy();
  });
  it("点保存到下载：走 SAF 写文件、不调 shareAsync", async () => {
    const utils = await renderFeedback();
    const btn = utils.getByText(/保存到下载|保存.*下载/);
    await fireEvent.press(btn);
    await flush(20);
    expect(mockSaf.requestDirectoryPermissionsAsync).toHaveBeenCalled();
    expect(mockSaf.createFileAsync).toHaveBeenCalled();
    expect(mockShareAsync).not.toHaveBeenCalled();
  });
  it("点分享：调 shareAsync、不走 SAF", async () => {
    const utils = await renderFeedback();
    const btn = utils.getByText(/^分享$|分享反馈|通过.*分享/);
    await fireEvent.press(btn);
    await flush(20);
    expect(mockShareAsync).toHaveBeenCalled();
    expect(mockSaf.requestDirectoryPermissionsAsync).not.toHaveBeenCalled();
  });
  it("保存目录授权被拒：不假报成功、不自动改走分享", async () => {
    mockSaf.requestDirectoryPermissionsAsync.mockImplementation(async () => ({ granted: false, directoryUri: "" }));
    const utils = await renderFeedback();
    await fireEvent.press(utils.getByText(/保存到下载|保存.*下载/));
    await flush(20);
    expect(mockSaf.createFileAsync).not.toHaveBeenCalled();
    expect(mockShareAsync).not.toHaveBeenCalled();
  });
});

// ================= ⑩ 历史重复合并 =================
describe("⑩ 历史重复合并（同片不同源/入口）", () => {
  const hist = (extra: any = {}) => ({
    id: "a-1", title: "家族计划第二季", poster: "p.jpg", category: "电视剧",
    progress: 40, currentEpisode: 6, episodes: 12, watchedAt: 1000,
    lastPositionSeconds: 754, timeLeft: "还剩20分钟", year: "2024",
    cmsSourceApi: "https://cms-a.example.com/api", cmsSourceName: "源A",
    episodeUrls: ["https://a.com/1.m3u8"], ...extra,
  });
  it("同片不同源两条合并为一条：保留最大进度/位置、最近条目为基", () => {
    const out = S.mergeWatchHistory([
      hist({ id: "a-1", progress: 40, lastPositionSeconds: 754, watchedAt: 1000 }),
      hist({ id: "b-9", cmsSourceApi: "https://cms-b.example.com/api", cmsSourceName: "源B", progress: 12, lastPositionSeconds: 200, watchedAt: 2000 }),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].progress).toBe(40);
    expect(out[0].lastPositionSeconds).toBe(754);
    expect(out[0].watchedAt).toBe(2000);
    expect(out[0].id).toBe("b-9");
  });
  it("不同入口（豆瓣/搜索/继续观看）同片合并，片名标点/空格差异归一", () => {
    const out = S.mergeWatchHistory([
      hist({ id: "x1", title: "家族计划 第二季" }),
      hist({ id: "x2", title: "家族计划第二季", watchedAt: 3000 }),
      hist({ id: "x3", title: "家族计划·第二季", watchedAt: 2000 }),
    ]);
    expect(out).toHaveLength(1);
  });
  it("同名异年不合并（防误并不同片）", () => {
    const out = S.mergeWatchHistory([
      hist({ id: "y1", year: "2024" }),
      hist({ id: "y2", year: "2019", watchedAt: 2000 }),
    ]);
    expect(out).toHaveLength(2);
  });
  it("不同季不合并", () => {
    const out = S.mergeWatchHistory([
      hist({ id: "z1", title: "家族计划第一季" }),
      hist({ id: "z2", title: "家族计划第二季", watchedAt: 2000 }),
    ]);
    expect(out).toHaveLength(2);
  });
  it("最近条目集数更新时以最近集为准，不拿旧集大进度污染新集", () => {
    const out = S.mergeWatchHistory([
      hist({ id: "a-1", currentEpisode: 6, progress: 90, lastPositionSeconds: 1700, watchedAt: 1000 }),
      hist({ id: "b-9", currentEpisode: 7, progress: 5, lastPositionSeconds: 90, watchedAt: 2000 }),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].currentEpisode).toBe(7);
    expect(out[0].lastPositionSeconds).toBe(90);
  });
  it("旧数据 fixture 水合合并：sanitizeWatchHistory 不丢最大进度", () => {
    const oldFixture = [
      hist({ id: "old-1", progress: 55, lastPositionSeconds: 990, watchedAt: 1000 }),
      hist({ id: "old-2", cmsSourceApi: "https://cms-b.example.com/api", progress: 3, lastPositionSeconds: 40, watchedAt: 5000 }),
      { id: "broken", title: 123, progress: "x" },
      hist({ id: "other", title: "另一部剧", watchedAt: 4000 }),
    ];
    const out = storageMod.sanitizeWatchHistory(oldFixture as any);
    const merged = out.filter((x: any) => String(x.title).includes("家族计划"));
    expect(merged).toHaveLength(1);
    expect(merged[0].progress).toBe(55);
    expect(merged[0].lastPositionSeconds).toBe(990);
    expect(out.some((x: any) => x.title === "另一部剧")).toBe(true);
  });
  it("合并幂等：merge(merge(x)) 与 merge(x) 等长同进度", () => {
    const once = S.mergeWatchHistory([hist({}), hist({ id: "b-9", watchedAt: 2000, progress: 10 })]);
    const twice = S.mergeWatchHistory(once);
    expect(twice).toHaveLength(once.length);
    expect(twice[0].progress).toBe(once[0].progress);
  });
});

// ================= ⑪ 日志上限 2000（第四批）+ 高频合并 =================
describe("⑪ 日志记录数量：上限2000/重复合并/关键error不被冲掉", () => {
  beforeEach(async () => {
    setFeedbackEnabled(true);
    await clearFeedbackLogs();
  });
  it("FEEDBACK_LOG_LIMIT=2000、单条上限保持 2000", () => {
    expect(FEEDBACK_LOG_LIMIT).toBe(2000);
    expect(FEEDBACK_ENTRY_LIMIT).toBe(2000);
  });
  it("写入 2001 条不同日志：保留最新 2000 条、最旧淘汰", () => {
    for (let i = 0; i < 2001; i++) logFeedback(`操作 测试 条目${i}`);
    const logs = getFeedbackLogs();
    expect(logs).toHaveLength(2000);
    expect(logs[0].message).toBe("操作 测试 条目1");
    expect(logs[logs.length - 1].message).toBe("操作 测试 条目2000");
  });
  it("单条超 2000 字符仍截断（守护）", () => {
    logFeedback("长".repeat(3000));
    const [entry] = getFeedbackLogs().slice(-1);
    expect(entry.message.length).toBeLessThanOrEqual(2100);
    expect(entry.message).toContain("已截断");
  });
  it("高频相同日志合并/限流：100 条相同只落 <=3 条且计数可查", () => {
    for (let i = 0; i < 100; i++) logFeedback("操作 播放器 进度条拖动 seek排队: 目标=75秒");
    const logs = getFeedbackLogs();
    expect(logs.length).toBeLessThanOrEqual(3);
    const joined = logs.map((l) => `${l.message} ${JSON.stringify(l.data ?? "")}`).join("\n");
    expect(joined).toMatch(/100|99|重复|合并|×|x\d+/);
  });
  it("关键 error 不被高频刷屏冲掉：error 后刷 500 条相同高频仍在", () => {
    logFeedback("错误 播放器 extractor 无法读取播放地址 host=hd.bad.example.com");
    for (let i = 0; i < 500; i++) logFeedback("操作 播放器 进度条拖动 seek排队: 目标=75秒");
    const logs = getFeedbackLogs();
    expect(logs.some((l) => l.message.includes("extractor"))).toBe(true);
    expect(logs.length).toBeLessThanOrEqual(10);
  });
  it("不同日志不误合并：交替两类各记首条", () => {
    for (let i = 0; i < 50; i++) {
      logFeedback("操作 甲 事件");
      logFeedback("操作 乙 事件");
    }
    const logs = getFeedbackLogs();
    expect(logs.some((l) => l.message.includes("甲"))).toBe(true);
    expect(logs.some((l) => l.message.includes("乙"))).toBe(true);
    expect(logs.length).toBeLessThanOrEqual(6);
  });
});
