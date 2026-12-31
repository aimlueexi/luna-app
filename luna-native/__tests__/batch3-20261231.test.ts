// QA 定稿（2026-12-31，第三批整批修复，全套道）。只 QA 写用例，
// 禁止改业务代码；本文件 = 验收标准 + 修前红证据，修后由 QA 判定。
// 方案：~/workspace/ops-system/schemes/20261231-batch3-scheme.md（32 项）
// + 新增 33 详情资源行重叠、34 字幕字号过大（Lu 追加）。
// 已定口径：豆瓣标签行删（30）、初始源按健康账排序（2）、
// 移除图标统一垃圾桶 trash-2（29）。
// 覆盖审计：~/workspace/ops-system/reports/20261231-batch3-coverage.md
//
// ==== 期望新 API（Developer 实现并接入，签名即契约）====
// src/playbackResolve.ts:
//   partitionPlayCandidates 扩展 opts.knownPlayHosts?:Record<api,host>
//     冷却内按 api 账或已知播放 host 账硬排除；返回新增
//     skippedReasons:Array<{id,reason:"play-circuit-api"|"play-circuit-host"}>
//     （日志记排除原因的数据源；全排除半开恰 1 个不变）
//   orderInitialSources(sources,ledger,now):T[]
//     初始源健康排序：播放熔断沉底、近期播放失败(playFails>=1 且
//     30min 内)次沉底、其余按 lastMs 升序；isDefault 只作同档
//     tiebreak，不得压过健康档（不再固定先选虎牙/默认源）
//   autoSwitchDecision({reason:"first-frame-timeout"|"buffering"|"error",
//     elapsedMs,thresholdMs,frameSeen,buffering,isLive,userPaused,
//     sheetOpen,locked,error,attempts,maxAttempts,candidateCount})
//     ->{action:"switch"|"wait"|"fail"|"none",logReason:string}
//     超时到点必 switch；无候选/attempts 达上限 -> fail（落失败页
//     并记原因）；直播/暂停/抽屉/锁屏 -> none；未到点 -> wait。
//     logReason 非空（gate 判定行日志数据源）
//   playbackPhase({frameSeen,error,buffering,playing})
//     ->{phase:"loading"|"playing"|"buffering"|"failed",
//        showPlayingControls:boolean,showSpinner:boolean}
//     首帧前只转圈不显正在播放控件；error 优先 failed
//   sourceSpinnerVisible({switching,buffering}):boolean
//     源名转圈只绑切换状态，缓冲不转
//   foregroundResumeDecision({wasPlaying,userPaused,error,isLive})
//     ->{resume:boolean,showPause:boolean} 前台恢复自动续播且
//     按钮状态与实际一致（resume 时 showPause=true）
// src/data.ts:
//   isGarbageItem(item):boolean 同步图片/占位条目判定（标题特征
//     精确匹配：同步图片/图片同步/同步中/占位/测试条目等整串或
//     前缀，不误杀含同词真片如《同步》）
//   cleanDisplayItems(items):VideoItem[] 过滤垃圾+标题年份去重
//     （分类/搜索/首页共用；异年同名保留；保序）
//   lockDetailMeta(first,next):VideoItem 元信息锁定首开版本
//     （title/year/genre/director/cast/description/rating/area/lang
//     取 first 非空值），播放字段（episodes/episodeUrls/cmsSource*）
//     取 next；换源不换元信息
//   categorySwitchDisplay({prevCategory,nextCategory,previous,items,
//     loading,failed}):VideoItem[] 切到不同类目即清旧内容（loading
//     时返回 [] 不滞留）；同类目刷新保旧（batch2 口径不变）
//   playButtonLabel(item):{key:string,episodeNoun:string}
//     电影/单集->正片口径，电视剧->第1集，综艺->第1期
//   probeRowDisplay(pr,now):{text:string,kind:"ok"|"timeout"|
//     "probing"|"failed"|"notfound"} 超时显「超时」不显封顶毫秒
//   orderProbeRows(rows,currentId):rows[] 在播源置顶标当前、
//     其余 ok 按 ms 升序、超时/失败沉底
//   pickSynopsis(candidates,lang):string 有中文简介优先取中文，
//     无中文回落首个非空；空数组返回 ""
//   DOUBAN_CARD_WIDTH / LATEST_CARD_WIDTH:number 豆瓣卡宽与最新
//     上映卡宽一致（同值常量，评分角标保留走静态断言）
// src/landscapeLayout.ts: playerGeometry 字幕字号下调（34）：
//   竖屏 388/横屏常态 subtitleFontSize<=13、lineHeight<=18，
//   budget 与新字号一致（双行 budget<=2*lineHeight*1.3+4 向上取整
//   口径内），320 小屏不大于常态。
// src/PlaybackFailure.tsx: failureLayout(width,fontScale)
//   ->{contentWidth,buttonMaxWidth,centered:true} 320/388 两档
//   contentWidth<=width-32、按钮不切边（buttonMaxWidth<=contentWidth）
// 组件/静态契约：详情滚动条隐藏 showsVerticalScrollIndicator={false}
//   （10）；选集骨架格带数字（15）；追剧空态文案改详情页入口、
//   不再写点爱心（19）；历史页签切换 key 绑 hubTab 清旧列表（21）；
//   详情头 minHeight 等高（22）；豆瓣点卡转圈 testID 绑被点卡 id、
//   骨架带片名（24）；豆瓣标签行渲染删除（30）；移除图标统一
//   trash-2（29，Hub 取消追剧/Profile 删标签）；详情资源行
//   minWidth:0+单行截断+切换钮 flexShrink:0（33）；横屏几何取
//   Dimensions screen 真实尺寸（9）；乱操作 events_done<目标判
//   FAIL（32，脚本静态断言，假 adb 复刻由 Test Runner 执行）。
import { describe, expect, it, jest } from "@jest/globals";
declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");
import * as dataMod from "../src/data";
import * as resolveMod from "../src/playbackResolve";
import * as geoMod from "../src/landscapeLayout";
import * as aggMod from "../src/categoryAggregate";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const D: any = dataMod;
const R: any = resolveMod;
const G: any = geoMod;
const A: any = aggMod;
const root = path.join(__dirname, "..");
const src = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
const NOW = 1767225600000;
const MIN = 60 * 1000;
const item = (o: any) => ({ id: o.title, poster: "p.jpg", ...o });
const geo = (o: any) =>
  G.playerGeometry({
    w: 388, h: 837, landscape: false,
    insets: { top: 24, left: 0, right: 0, bottom: 0 },
    controlsVisible: true, fontScale: 1, subtitleTrackEnabled: true,
    ...o,
  });

// ---------- 播放链路 1-13 ----------
describe("B3-01 坏host熔断硬排除+排除原因", () => {
  const badHost = "hd.kuktxu.com";
  const ledger = {
    [`host:${badHost}`]: { fails: 0, playFails: 2, playFailAt: NOW - MIN },
    "https://good.example/api": { fails: 0, lastMs: 300 },
  };
  const pool = [
    { id: "jinying2", api: "https://other.example/api" }, // 换壳同 host
    { id: "good", api: "https://good.example/api" },
  ];
  it("已知播放host在冷却内：换壳源也被硬排除", () => {
    const out = R.partitionPlayCandidates(pool, ledger, {
      now: NOW, knownPlayHosts: { "https://other.example/api": badHost },
    });
    expect(out.ordered.map((s: any) => s.id)).toEqual(["good"]);
    expect(out.skipped.map((s: any) => s.id)).toEqual(["jinying2"]);
  });
  it("排除原因可记日志：skippedReasons 区分 api/host 熔断", () => {
    const out = R.partitionPlayCandidates(pool, ledger, {
      now: NOW, knownPlayHosts: { "https://other.example/api": badHost },
    });
    expect(out.skippedReasons).toEqual([
      { id: "jinying2", reason: "play-circuit-host" },
    ]);
  });
  it("守卫：验可播失败双落账（源+host），搜索成功不清播放账", () => {
    let l = R.recordPlayFailureHealth({}, {
      api: "https://a.example/api", playUrl: `https://${badHost}/x.m3u8`,
      errorKind: "unplayable", now: NOW,
    });
    l = R.recordSearchOkHealth(l, "https://a.example/api", 200, NOW);
    expect(l["https://a.example/api"].playFails).toBe(1);
    expect(l[`host:${badHost}`].playFails).toBe(1);
  });
  it("守卫：冷却到期半开、全排除只放行1个不死胡同", () => {
    const out = R.partitionPlayCandidates(pool.slice(0, 1), ledger, {
      now: NOW, knownPlayHosts: { "https://other.example/api": badHost },
    });
    expect(out.ordered).toHaveLength(1);
  });
  it("接线：候选池启动日志记排除原因", () => {
    expect(src("App.tsx")).toContain("skippedReasons");
  });
});

describe("B3-02 初始源健康排序（不再固定先选默认/虎牙）", () => {
  const pool = [
    { id: "huya", api: "https://huya.example/api", isDefault: true },
    { id: "fast", api: "https://fast.example/api", isDefault: false },
    { id: "mid", api: "https://mid.example/api", isDefault: false },
  ];
  it("默认源近期播放失败：健康快源排第一", () => {
    const ledger = {
      "https://huya.example/api": { fails: 0, lastMs: 200, playFails: 1, playFailAt: NOW - 5 * MIN },
      "https://fast.example/api": { fails: 0, lastMs: 400 },
      "https://mid.example/api": { fails: 0, lastMs: 900 },
    };
    expect(R.orderInitialSources(pool, ledger, NOW).map((s: any) => s.id))
      .toEqual(["fast", "mid", "huya"]);
  });
  it("默认源播放熔断：沉底不占首选", () => {
    const ledger = {
      "https://huya.example/api": { fails: 0, lastMs: 100, playFails: 3, playFailAt: NOW - MIN },
      "https://fast.example/api": { fails: 0, lastMs: 2000 },
      "https://mid.example/api": { fails: 0, lastMs: 3000 },
    };
    const out = R.orderInitialSources(pool, ledger, NOW).map((s: any) => s.id);
    expect(out[out.length - 1]).toBe("huya");
    expect(out[0]).toBe("fast");
  });
  it("全健康：按lastMs升序，默认只作同速tiebreak", () => {
    const ledger = {
      "https://huya.example/api": { fails: 0, lastMs: 800 },
      "https://fast.example/api": { fails: 0, lastMs: 300 },
      "https://mid.example/api": { fails: 0, lastMs: 300 },
    };
    expect(R.orderInitialSources(pool, ledger, NOW)[0].id).toBe("fast");
  });
  it("异常：空池/无账不崩保序", () => {
    expect(R.orderInitialSources([], {}, NOW)).toEqual([]);
    expect(R.orderInitialSources(pool, {}, NOW)).toHaveLength(3);
  });
  it("接线：App初始取源走orderInitialSources", () => {
    expect(src("App.tsx")).toContain("orderInitialSources");
  });
});

describe("B3-03 超时必换源+无候选落失败页+gate日志", () => {
  const base = {
    reason: "first-frame-timeout", elapsedMs: 8000, thresholdMs: 8000,
    frameSeen: false, buffering: true, isLive: false, userPaused: false,
    sheetOpen: false, locked: false, error: false,
    attempts: 0, maxAttempts: 2, candidateCount: 3,
  };
  it("首帧超时到点必switch且logReason非空", () => {
    const d = R.autoSwitchDecision(base);
    expect(d.action).toBe("switch");
    expect(String(d.logReason).length).toBeGreaterThan(0);
  });
  it("无候选：fail落失败页并记原因", () => {
    const d = R.autoSwitchDecision({ ...base, candidateCount: 0 });
    expect(d.action).toBe("fail");
    expect(d.logReason).toContain("no-candidate");
  });
  it("attempts达上限：fail不无限换", () => {
    expect(R.autoSwitchDecision({ ...base, attempts: 2 }).action).toBe("fail");
  });
  it("未到点wait；直播/暂停/抽屉none不误切", () => {
    expect(R.autoSwitchDecision({ ...base, elapsedMs: 1000 }).action).toBe("wait");
    expect(R.autoSwitchDecision({ ...base, isLive: true }).action).toBe("none");
    expect(R.autoSwitchDecision({ ...base, userPaused: true }).action).toBe("none");
    expect(R.autoSwitchDecision({ ...base, sheetOpen: true }).action).toBe("none");
  });
  it("接线：Player gate判定行进日志", () => {
    expect(src("src/Player.tsx")).toContain("autoSwitchDecision");
  });
});

describe("B3-04 缓冲冻结换源+位置保留+时长未知不归零", () => {
  it("中途缓冲超时（已首帧）必switch", () => {
    const d = R.autoSwitchDecision({
      reason: "buffering", elapsedMs: 15000, thresholdMs: 15000,
      frameSeen: true, buffering: true, isLive: false, userPaused: false,
      sheetOpen: false, locked: false, error: false,
      attempts: 0, maxAttempts: 2, candidateCount: 2,
    });
    expect(d.action).toBe("switch");
  });
  it("守卫：换源位置意图保留（error后currentTime归零不污染）", () => {
    expect(R.freezePositionIntent({
      intentSeconds: 900, playerSeconds: 0, stateSeconds: 0, error: true,
    })).toBe(900);
    expect(R.positionToApply({
      origin: "switch", seconds: 900, attemptKey: "a2", appliedAttemptKey: "a1",
    })).toBe(900);
  });
  it("守卫：时长未知只显已播不双00:00", () => {
    const p = src("src/Player.tsx");
    expect(p).toContain("formatPlayerTimeRange");
    expect(p).not.toContain('"00:00 / 00:00"');
  });
});

describe("B3-05 seek立即执行日志文案一致", () => {
  it("守卫：缓冲期seek立即落位不排队", () => {
    expect(R.seekDecision({
      buffering: true, hasFrame: true, isLive: false, error: false, scrubbing: false,
    }).action).toBe("apply-now");
  });
  it("日志文案无「排队」残留（行为已立即执行）", () => {
    const logs = src("src/Player.tsx").split("\n")
      .filter((l: string) => l.includes("logFeedback") && l.includes("seek"));
    for (const l of logs) expect(l).not.toContain("排队");
    expect(logs.length).toBeGreaterThan(0);
  });
});

describe("B3-06 未首帧只转圈不显正在播放控件", () => {
  it("首帧前loading：转圈、无播放控件", () => {
    const p = R.playbackPhase({ frameSeen: false, error: false, buffering: true, playing: true });
    expect(p.phase).toBe("loading");
    expect(p.showSpinner).toBe(true);
    expect(p.showPlayingControls).toBe(false);
  });
  it("首帧后playing显控件；error优先failed", () => {
    expect(R.playbackPhase({ frameSeen: true, error: false, buffering: false, playing: true })
      .showPlayingControls).toBe(true);
    expect(R.playbackPhase({ frameSeen: true, error: true, buffering: false, playing: false })
      .phase).toBe("failed");
  });
  it("接线：Player控件显隐走playbackPhase", () => {
    expect(src("src/Player.tsx")).toContain("playbackPhase");
  });
});

describe("B3-07 失败态保留简介选集推荐只删资源区全路径一致", () => {
  it("静态：Detail失败态也走belowSectionsForPhase（非默认全区）", () => {
    expect(src("src/Detail.tsx")).toContain("belowSectionsForPhase");
  });
  it("静态：Player/PlaybackFailure失败分区同源函数", () => {
    expect(src("src/Player.tsx")).toContain("belowSectionsForPhase");
    expect(src("src/PlaybackFailure.tsx")).toContain('["intro", "episodes", "related"]');
  });
});

describe("B3-08 源名转圈只绑切换缓冲不转", () => {
  it("切换中转、纯缓冲不转、都不转", () => {
    expect(R.sourceSpinnerVisible({ switching: true, buffering: false })).toBe(true);
    expect(R.sourceSpinnerVisible({ switching: false, buffering: true })).toBe(false);
    expect(R.sourceSpinnerVisible({ switching: false, buffering: false })).toBe(false);
  });
  it("接线：Player源名转圈走sourceSpinnerVisible", () => {
    expect(src("src/Player.tsx")).toContain("sourceSpinnerVisible");
  });
});

describe("B3-09 横屏几何真实屏幕+fit对称纯黑+fill铺满", () => {
  const insets = { top: 0, left: 30, right: 0, bottom: 20 };
  it("守卫：fit左右黑边对称、fill黑边0", () => {
    const fit = G.landscapeVideoGeometry({ w: 837, h: 388, aspect: "fit", insets });
    expect(fit.leftBar).toBeCloseTo(fit.rightBar, 5);
    expect(fit.contentFit).toBe("contain");
    const fill = G.landscapeVideoGeometry({ w: 837, h: 388, aspect: "fill", insets });
    expect(fill.leftBar + fill.rightBar + fill.topBar + fill.bottomBar).toBe(0);
  });
  it("接线：横屏尺寸取Dimensions screen非PiP/竖屏window", () => {
    const p = src("src/Player.tsx");
    expect(p).toContain('Dimensions.get("screen")');
  });
  it("日志校准：几何日志含screen尺寸字段", () => {
    expect(src("src/Player.tsx")).toContain("screen=");
  });
});

describe("B3-10 详情滚动条隐藏播放区全宽", () => {
  it("Detail ScrollView隐藏纵向滚动条", () => {
    expect(src("src/Detail.tsx")).toContain("showsVerticalScrollIndicator={false}");
  });
  it("Player下方区ScrollView同样隐藏", () => {
    expect(src("src/Player.tsx")).toContain("showsVerticalScrollIndicator={false}");
  });
});

describe("B3-11 字幕避让底栏控件显上移隐回落", () => {
  it("守卫：控件显字幕bottom高于控件隐", () => {
    const shown = geo({ controlsVisible: true });
    const hidden = geo({ controlsVisible: false });
    expect(shown.subtitleBottom).toBeGreaterThan(hidden.subtitleBottom);
    expect(hidden.subtitleBottom).toBe(12);
  });
  it("守卫：字幕不入底栏区（bottom>=栏高+6）", () => {
    const g = geo({ controlsVisible: true });
    expect(g.subtitleBottom).toBeGreaterThanOrEqual(g.bottomBar.totalH + 6);
  });
});

describe("B3-12 系统打断前台恢复自动续播按钮一致", () => {
  it("打断前在播且非用户暂停：恢复续播且显暂停钮", () => {
    expect(R.foregroundResumeDecision({
      wasPlaying: true, userPaused: false, error: false, isLive: false,
    })).toEqual({ resume: true, showPause: true });
  });
  it("用户已暂停/error：不擅自续播", () => {
    expect(R.foregroundResumeDecision({
      wasPlaying: true, userPaused: true, error: false, isLive: false,
    }).resume).toBe(false);
    expect(R.foregroundResumeDecision({
      wasPlaying: true, userPaused: false, error: true, isLive: false,
    }).resume).toBe(false);
  });
  it("接线：Player监听AppState前台恢复", () => {
    const p = src("src/Player.tsx");
    expect(p).toContain("AppState");
    expect(p).toContain("foregroundResumeDecision");
  });
});

describe("B3-13 纯净播放状态栏随控件显隐", () => {
  it("静态：StatusBar hidden绑controlsVisible（非恒显）", () => {
    const p = src("src/Player.tsx");
    expect(p).toContain("statusBarHidden");
    expect(p).not.toContain("<StatusBar hidden={false}");
  });
});

// ---------- 界面 14-31 ----------
describe("B3-14 失败页居中按钮不切边320/388", () => {
  it("failureLayout两档内容宽不超屏宽-32且居中", () => {
    const F: any = require("../src/PlaybackFailure");
    for (const w of [320, 388]) {
      const l = F.failureLayout(w, 1);
      expect(l.centered).toBe(true);
      expect(l.contentWidth).toBeLessThanOrEqual(w - 32);
      expect(l.buttonMaxWidth).toBeLessThanOrEqual(l.contentWidth);
    }
  });
  it("静态：失败区无右偏固定marginLeft大值", () => {
    expect(src("src/PlaybackFailure.tsx")).not.toMatch(/failedWrap:[^}]*marginLeft:\s*[2-9]\d/);
  });
});

describe("B3-15 选集骨架带数字不空白格", () => {
  it("BelowSection骨架格渲染数字", () => {
    const b = src("src/BelowSection.tsx");
    const skel = b.slice(b.indexOf("epSkeleton") - 400, b.indexOf("epSkeleton") + 400);
    expect(skel).toMatch(/\{i \+ 1\}|\{n\}/);
  });
});

describe("B3-16 电视剧分类聚合分页补齐父签合并去重", () => {
  it("守卫：父签子签递归齐全（电视剧子签不漏）", () => {
    const classes = [
      { type_id: "2", type_name: "电视剧", type_pid: "0" },
      { type_id: "13", type_name: "国产剧", type_pid: "2" },
      { type_id: "14", type_name: "港台剧", type_pid: "2" },
      { type_id: "15", type_name: "欧美剧", type_pid: "2" },
      { type_id: "16", type_name: "日韩剧", type_pid: "13" },
    ];
    expect(A.childrenOf(classes, "2").map((c: any) => c.type_id).sort())
      .toEqual(["13", "14", "15", "16"]);
  });
  it("守卫：聚合跨子签去重补满一页", () => {
    const state: any = {
      api: "a", parentId: "2", parentName: "电视剧", parentItems: [],
      shownKeys: new Set(),
      cursors: [
        { typeId: "13", nextPg: 2, exhausted: false, buffer: [item({ title: "甲", year: "2026" }), item({ title: "乙", year: "2026" })] },
        { typeId: "14", nextPg: 2, exhausted: false, buffer: [item({ title: "甲", year: "2026" }), item({ title: "丙", year: "2025" })] },
      ],
    };
    expect(A.takeAggregatePage(state, 3).map((v: any) => v.title).sort())
      .toEqual(["丙", "乙", "甲"].sort());
  });
  it("聚合页数不封顶2页：hasMore时可继续翻页补齐", () => {
    expect(src("App.tsx")).not.toContain("aggregateHasMore(state) ? 2 : 1");
  });
  it("接线：分类聚合翻页到exhausted才停（hasMore驱动续拉）", () => {
    const app = src("App.tsx");
    expect(app).toContain("aggregateHasMore");
    expect(app).toMatch(/exhausted/);
  });
});

describe("B3-17 重复卡+垃圾条目过滤", () => {
  it("垃圾条目判定：同步图片类占位命中、真片不误杀", () => {
    expect(D.isGarbageItem(item({ title: "同步图片" }))).toBe(true);
    expect(D.isGarbageItem(item({ title: "图片同步中" }))).toBe(true);
    expect(D.isGarbageItem(item({ title: "同步" }))).toBe(false);
    expect(D.isGarbageItem(item({ title: "家族计划第二季" }))).toBe(false);
  });
  it("cleanDisplayItems：去垃圾+同名同年去重、异年保留保序", () => {
    const out = D.cleanDisplayItems([
      item({ title: "甲", year: "2026" }),
      item({ title: "同步图片" }),
      item({ title: "甲", year: "2026" }),
      item({ title: "甲", year: "2020" }),
      item({ title: "乙", year: "2026" }),
    ]);
    expect(out.map((v: any) => `${v.title}|${v.year}`))
      .toEqual(["甲|2026", "甲|2020", "乙|2026"]);
  });
  it("异常：空/非数组返回空", () => {
    expect(D.cleanDisplayItems([])).toEqual([]);
    expect(D.cleanDisplayItems(null)).toEqual([]);
  });
  it("接线：分类/搜索/首页共用cleanDisplayItems", () => {
    expect(src("App.tsx")).toContain("cleanDisplayItems");
  });
});

describe("B3-18 元信息锁定首开换源不跳变", () => {
  it("换源后元信息取首开、播放字段取新源", () => {
    const first = item({
      title: "甲", year: "2026", genre: ["剧情"], director: "导演A",
      description: "简介A", rating: "8.0", episodes: 10, cmsSourceName: "虎牙",
    });
    const next = item({
      title: "甲", year: "2025", genre: ["喜剧"], director: "导演B",
      description: "简介B", rating: "7.0", episodes: 12, cmsSourceName: "金鹰",
    });
    const out = D.lockDetailMeta(first, next);
    expect(out.year).toBe("2026");
    expect(out.director).toBe("导演A");
    expect(out.description).toBe("简介A");
    expect(out.episodes).toBe(12);
    expect(out.cmsSourceName).toBe("金鹰");
  });
  it("首开字段为空时用新源补齐不留空", () => {
    const out = D.lockDetailMeta(
      item({ title: "甲", description: "" }),
      item({ title: "甲", description: "补简介", episodes: 3 }),
    );
    expect(out.description).toBe("补简介");
  });
  it("接线：App换源/详情enrich走lockDetailMeta", () => {
    expect(src("App.tsx")).toContain("lockDetailMeta");
  });
});

describe("B3-19 追剧空态文案改详情页入口", () => {
  it("i18n空态提示不再写点爱心、改详情页加入", () => {
    const i18n = src("src/i18n.ts");
    expect(i18n).not.toContain("点爱心");
    expect(i18n).not.toContain("Tap the heart");
    expect(i18n).toMatch(/watchlistEmptyHint:\s*"[^"]*详情/);
  });
});

describe("B3-20 查集转圈封顶超时停转保留旧状态", () => {
  it("守卫：单部查集封顶常量存在且<=9s", () => {
    expect(D.WATCHLIST_CHECK_ENTRY_TIMEOUT_MS).toBeLessThanOrEqual(9000);
    expect(D.WATCHLIST_CHECK_ENTRY_TIMEOUT_MS).toBeGreaterThan(0);
  });
  it("守卫：查集失败保留旧状态不误报", () => {
    const entry = { id: "a", snapshotEpisodes: 10, lastKnownEpisodes: 10, lastHasUpdate: false };
    const out = D.watchlistUpdateState(entry, { currentEpisodes: 0, historyEpisode: 0, checkOk: false });
    expect(out.hasUpdate).toBe(false);
    expect(out.currentEpisodes).toBe(10);
  });
  it("接线：查集超时race停转（finally清checking）", () => {
    const app = src("App.tsx") + src("src/Hub.tsx");
    expect(app).toMatch(/WATCHLIST_CHECK_ENTRY_TIMEOUT_MS/);
  });
});

describe("B3-21 历史页签切换清旧列表不重叠", () => {
  it("Hub列表容器key绑hubTab（切换重挂清旧）", () => {
    expect(src("src/Hub.tsx")).toMatch(/key=\{`hub-\$\{hubTab\}`\}|key=\{hubTab\}/);
  });
});

describe("B3-22 详情布局等高不整组替换", () => {
  it("Detail头区minHeight固定等高", () => {
    expect(src("src/Detail.tsx")).toMatch(/header:\s*\{[^}]*minHeight/);
  });
  it("BelowSection相关推荐区minHeight占位防跳变", () => {
    expect(src("src/BelowSection.tsx")).toMatch(/gridWrap:\s*\{[^}]*minHeight|relatedWrap/);
  });
});

describe("B3-23 继续观看裁切避让+刚刚开始不进", () => {
  it("守卫：0%/刚刚开始不进继续区", () => {
    const out = D.continueWatchingItems([
      item({ title: "刚开始", progress: 0, lastPositionSeconds: 0, watchedAt: NOW }),
      item({ title: "在看", progress: 10, lastPositionSeconds: 60, watchedAt: NOW }),
    ], NOW);
    expect(out.map((v: any) => v.title)).toEqual(["在看"]);
  });
  it("静态：继续区顶栏避让（testID+paddingTop/insets）", () => {
    const app = src("App.tsx");
    expect(app).toContain("continue-section");
  });
});

describe("B3-24 豆瓣点卡转圈绑被点卡+骨架带片名限时", () => {
  it("转圈testID绑卡id（非全局错位）", () => {
    expect(src("App.tsx")).toContain("douban-tap-spinner-");
  });
  it("骨架带片名占位testID", () => {
    expect(src("App.tsx")).toContain("douban-skeleton-title");
  });
});

describe("B3-25 分类切换清旧+筛选钮固定+类目去重选中态", () => {
  it("切不同类目loading时清旧内容不滞留", () => {
    const prev = [item({ title: "旧电影" })];
    expect(D.categorySwitchDisplay({
      prevCategory: "电影", nextCategory: "电视剧",
      previous: prev, items: [], loading: true, failed: false,
    })).toEqual([]);
  });
  it("同类目刷新保旧不空白（batch2口径）", () => {
    const prev = [item({ title: "旧电影" })];
    expect(D.categorySwitchDisplay({
      prevCategory: "电影", nextCategory: "电影",
      previous: prev, items: [], loading: true, failed: false,
    })).toEqual(prev);
  });
  it("静态：类目chip选中态accessibilityState selected", () => {
    expect(src("App.tsx")).toMatch(/selectedCategory[\s\S]{0,200}accessibilityState=\{\{ selected:/);
  });
});

describe("B3-26 播放文案口径电影正片综艺第1期", () => {
  it("电影单集->正片、电视剧->第1集、综艺->第1期", () => {
    expect(D.playButtonLabel(item({ title: "片", category: "电影", episodes: 1 })).episodeNoun)
      .toBe("正片");
    expect(D.playButtonLabel(item({ title: "剧", category: "电视剧", episodes: 20 })).episodeNoun)
      .toBe("第1集");
    expect(D.playButtonLabel(item({ title: "综", category: "综艺", episodes: 12 })).episodeNoun)
      .toBe("第1期");
  });
  it("接线：Detail播放钮走playButtonLabel", () => {
    expect(src("src/Detail.tsx")).toContain("playButtonLabel");
  });
});

describe("B3-27 测速弹层超时显超时升序在播置顶", () => {
  it("超时行显超时不显封顶毫秒", () => {
    const d = D.probeRowDisplay(
      { status: "timeout", ms: 8000, probedAt: NOW }, NOW);
    expect(d.kind).toBe("timeout");
    expect(d.text).toContain("超时");
    expect(d.text).not.toContain("8000");
  });
  it("排序：在播置顶、ok升序、超时沉底", () => {
    const rows = [
      { id: "slow", status: "ok", ms: 3000 },
      { id: "cur", status: "ok", ms: 5000 },
      { id: "fast", status: "ok", ms: 300 },
      { id: "to", status: "timeout", ms: 8000 },
    ];
    expect(D.orderProbeRows(rows, "cur").map((r: any) => r.id))
      .toEqual(["cur", "fast", "slow", "to"]);
  });
  it("接线：SourcesSheet走orderProbeRows+probeRowDisplay", () => {
    const s = src("src/SourcesSheet.tsx");
    expect(s).toContain("orderProbeRows");
    expect(s).toContain("probeRowDisplay");
  });
});

describe("B3-28 搜索无结果不记历史键盘避让空态自动继续", () => {
  it("守卫：无结果不记历史", () => {
    const list = [{ keyword: "旧词", searchedAt: NOW - MIN }];
    expect(D.nextSearchHistory(list, "乱码词", { hasResult: false, now: NOW }))
      .toEqual(list);
  });
  it("空态自动继续：未查源+剩余预算够自动续查不手动", () => {
    expect(D.shouldAutoContinueSearch({ uncheckedCount: 3, remainMs: 4000 })).toBe(true);
    // 自动续查已覆盖时手动钮不出现（静态：钮绑autoContinueExhausted门控）
    expect(src("App.tsx")).toContain("autoContinueExhausted");
  });
  it("键盘避让：搜索区KeyboardAvoidingView包裹", () => {
    const app = src("App.tsx");
    const searchIdx = app.indexOf("searchQuery");
    expect(app).toContain("KeyboardAvoidingView");
    expect(searchIdx).toBeGreaterThan(-1);
    expect(app).toMatch(/testID="search-page"[\s\S]{0,300}KeyboardAvoidingView|KeyboardAvoidingView[\s\S]{0,300}testID="search-page"/);
  });
});

describe("B3-29 移除图标统一垃圾桶", () => {
  it("Hub取消追剧用trash-2不用x", () => {
    const hub = src("src/Hub.tsx");
    const seg = hub.slice(hub.indexOf('t("unfollow")') - 200, hub.indexOf('t("unfollow")') + 1200);
    expect(seg).toContain('name="trash-2"');
    expect(seg).not.toContain('name="x"');
  });
  it("Profile删标签用trash-2不用x", () => {
    const p = src("src/Profile.tsx");
    const seg = p.slice(p.indexOf("tagDel") - 200, p.indexOf("tagDel") + 600);
    expect(seg).toContain('name="trash-2"');
  });
});

describe("B3-30 豆瓣删标签行卡尺寸一致评分保留", () => {
  it("标签行渲染删除（无doubanTag chip行）", () => {
    const app = src("App.tsx");
    expect(app).not.toContain("doubanTag === tag");
    expect(app).not.toContain("setDoubanTag(tag");
  });
  it("豆瓣卡宽=最新上映卡宽", () => {
    expect(D.DOUBAN_CARD_WIDTH).toBe(D.LATEST_CARD_WIDTH);
    expect(D.DOUBAN_CARD_WIDTH).toBeGreaterThan(0);
  });
  it("评分角标保留（PosterCard rating渲染）", () => {
    expect(src("src/PosterCard.tsx")).toContain("rating");
  });
});

describe("B3-31 简介本地化中文优先", () => {
  it("有中文简介优先取中文", () => {
    expect(D.pickSynopsis(
      ["A English synopsis here.", "中文简介内容。"], "zh-CN"))
      .toBe("中文简介内容。");
  });
  it("无中文回落首个非空、空数组返回空串", () => {
    expect(D.pickSynopsis(["", "English only."], "zh-CN")).toBe("English only.");
    expect(D.pickSynopsis([], "zh-CN")).toBe("");
  });
});

// ---------- 脚本 32 + 新增 33/34 ----------
describe("B3-32 乱操作循环events_done不足判FAIL", () => {
  const sh = () => src("scripts/emulator-smoke.sh");
  it("events_done<CHAOS_EVENTS时die FAIL（不假绿）", () => {
    expect(sh()).toMatch(/chaos_i"?\s+-lt\s+"?\$CHAOS_EVENTS/);
    expect(sh()).toMatch(/events_done[\s\S]{0,200}die|die[\s\S]{0,200}events_done/);
  });
  it("守卫：固定种子120事件默认不变", () => {
    expect(sh()).toContain('CHAOS_EVENTS:-120');
    expect(sh()).toContain("CHAOS_SEED");
  });
});

describe("B3-33 详情资源行不重叠", () => {
  it("BelowSection源卡：主区minWidth0+副行单行截断+切换钮不收缩", () => {
    const b = src("src/BelowSection.tsx");
    expect(b).toMatch(/sourceMain:\s*\{[^}]*minWidth:\s*0/);
    expect(b).toMatch(/sourceSwitch:\s*\{[^}]*flexShrink:\s*0/);
    expect(b).toMatch(/styles\.sourceSub\} numberOfLines=\{1\}/);
  });
  it("SourcesSheet资源行：主区minWidth0+名称截断", () => {
    const s = src("src/SourcesSheet.tsx");
    expect(s).toMatch(/main:\s*\{[^}]*minWidth:\s*0/);
    expect(s).toMatch(/styles\.name\} numberOfLines=\{1\}/);
  });
});

describe("B3-34 字幕字号过大下调", () => {
  it("竖屏388常态字号<=13行高<=18", () => {
    const g = geo({});
    expect(g.subtitleFontSize).toBeLessThanOrEqual(13);
    expect(g.subtitleLineHeight).toBeLessThanOrEqual(18);
  });
  it("横屏常态字号<=14（大屏可略大但不回15+）", () => {
    const g = geo({ w: 837, h: 388, landscape: true });
    expect(g.subtitleFontSize).toBeLessThanOrEqual(14);
  });
  it("320小屏字号不大于常态且budget随字号收紧", () => {
    const small = geo({ w: 320, h: 700, fontScale: 1.3 });
    const normal = geo({});
    expect(small.subtitleFontSize).toBeLessThanOrEqual(normal.subtitleFontSize);
    expect(normal.subtitleBudgetH).toBeLessThanOrEqual(2 * 18 + 4);
  });
  it("守卫：字号下调后字幕gap不为负（不压中心钮）", () => {
    expect(geo({}).subtitleGap).toBeGreaterThanOrEqual(0);
    expect(geo({ w: 320, h: 700, fontScale: 1.3 }).subtitleGap).toBeGreaterThanOrEqual(0);
  });
});
