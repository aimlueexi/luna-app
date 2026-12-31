// QA 定稿（2026-12-31，第四批八项）。只 QA 写用例，禁止改业务
// 代码；本文件 = 验收标准 + 修前红证据，修后由 QA 判定。
// 八项：1继续看与历史拆开(删继续只移出继续区历史保留)
// 2日志1000→2000 3保存成功提示带路径 4最新上映海报占位修复
// 5首页三区(继续空时为你推荐横滚分类热门填充) 6已经到底啦全站删除
// 7点无此资源源不进播放尝试 8测速全红状态明确
// 背景证据：2026-12-31 真机帧分析（测速13源全红约8s无结论、
// 冷启动最新上映海报长时间占位、继续看混条目）。
//
// ==== 期望新 API（Developer 实现并接入，签名即契约）====
// src/data.ts:
//   removeFromContinue(history,id,now):VideoItem[]
//     只给该条打 continueRemovedAt=now，条目/进度/集数全保留在
//     历史里（不删条）；未知 id 原样返回（不崩、不误删他人）
//   restoreToContinue(history,id):VideoItem[] 清 continueRemovedAt
//     （撤销删除用）；清后条目重新进继续区
//   continueWatchingItems 扩展：continueRemovedAt>0 且
//     watchedAt<=continueRemovedAt 的条目不进继续区；之后重新
//     观看（watchedAt 更新）自动回继续区；历史数据本身不删
//   feedbackSavedToastText(base,savedUri,fileName):string
//     保存成功提示带可读路径：SAF content:// uri 解码出
//     Download/<fileName>（不显 %3A/%2F 编码串）；file:// 显
//     真实路径；uri 空回落 base+fileName；恒含 base 与 fileName
//   mergeLatestIncremental 修复：已显条目海报为空、winner 同片
//     (片名+年份身份)有海报时补 winner 海报（保原位，不整组替换）；
//     已显海报非空不被覆盖；异年同名不串海报
//   backfillItemPosters(items,pool):VideoItem[]
//     海报为空/非 http(s) 的条目从 pool（豆瓣/分类/历史）同身份
//     条目补海报；已有 https 海报不覆盖；异年不串；保序保条数
//   homeRecommendItems({continueItems,categoryHotItems,
//     latestItems,doubanItems,limit=12}):VideoItem[]
//     继续区非空返回 []（不与继续区并存）；继续空时取分类热门
//     清洗去重（垃圾条目过滤）、剔除与最新/豆瓣同身份条目、
//     封顶 limit；分类热门为空返回 []（整区不渲染，不拿最新冒充）
//   sourcePickable(pr,isCurrent):boolean
//     无此资源(notfound)/当前源不可点选（不进播放尝试）；
//     ok/probing/fail 可点选（手动尝试口径不变）
//   probeSummary(probes,total):{state:"idle"|"probing"|
//     "all-unavailable"|"has-ok",ok,probing,unavailable,total}
//     全落定且 ok=0 且 total>0 -> all-unavailable（全红有结论）；
//     仍有 probing/未落定 -> probing（不得提前宣称全不可用）；
//     任一 ok -> has-ok；total=0 -> idle
// src/feedbackLog.ts: FEEDBACK_LOG_LIMIT=2000（单条上限
//   FEEDBACK_ENTRY_LIMIT=2000 不变）；环形淘汰最旧保最新 2000
// src/storage.ts: sanitizeWatchHistory 保 continueRemovedAt
//   数值（落盘往返不丢、移出状态不复活）；脏类型不保留为字符串
// src/i18n.ts: 新增 continueRemoved（已移出继续观看口径）、
//   homeRecommend（为你推荐）、probeAllUnavailable（全部源不可用
//   口径）；删除 feedEnd 全部语言键
// 组件/接线契约：
//   Hub 继续看删除走 removeFromContinue、撤销走 restoreToContinue，
//     历史页删除仍真删历史条目（两区拆开）；
//   Feedback 保存成功 showToast 走 feedbackSavedToastText(savedUri)
//     不再裸显 feedbackSavedToDownloads；
//   App 最新行经 backfillItemPosters 补海报（池含豆瓣/分类/历史）；
//   App 首页继续空且推荐非空时渲染 testID=home-recommend-section
//     横滚区（标题 homeRecommend），继续非空/推荐为空不渲染；
//   App+src 全站无 feedEnd/已经到底啦/已經到底啦/
//     "You've reached the end"（渲染、i18n、样式、注释全清）；
//   SourcesSheet 无此资源行 disabled 且点按不调 onPick，App 详情/
//     播放器 onPick 亦以 sourcePickable 守卫（双层不进播放尝试）；
//   SourcesSheet 渲染 testID=probe-summary 状态行：全红显全部源
//     不可用结论、测速中显测速中进度，在播源置顶（B3-27 不变）。
import { cleanup, fireEvent, render } from "@testing-library/react-native";
import { afterEach, describe, expect, it, jest } from "@jest/globals";
declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");
import * as dataMod from "../src/data";
import * as storageMod from "../src/storage";
import * as feedbackMod from "../src/feedbackLog";
import { SourcesSheetBody } from "../src/SourcesSheet";
import { tr, trf } from "../src/i18n";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const D: any = dataMod;
const S: any = storageMod;
const F: any = feedbackMod;
const root = path.join(__dirname, "..");
const src = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
const NOW = 1767225600000;
const DAY = 24 * 3600 * 1000;
const t = (k: string) => tr("zh-CN" as any, k);
const tf = (k: string, v: any) => trf("zh-CN" as any, k, v);
const item = (o: any) => ({ id: o.title, poster: "https://img.example.com/p.jpg", ...o });

afterEach(async () => {
  await cleanup();
});

// ---------- 1 继续看与历史拆开 ----------
describe("B4-01 删继续只移出继续区、历史保留", () => {
  const hist = () => [
    item({ id: "a", title: "甲片", year: "2025", progress: 40, lastPositionSeconds: 600, currentEpisode: 3, watchedAt: NOW - DAY }),
    item({ id: "b", title: "乙片", year: "2025", progress: 10, lastPositionSeconds: 100, currentEpisode: 1, watchedAt: NOW - DAY }),
  ];
  it("移出后历史条目与进度保留，继续区不再显该条、他人不受影响", () => {
    const out = D.removeFromContinue(hist(), "a", NOW);
    expect(out).toHaveLength(2);
    const a = out.find((x: any) => x.id === "a");
    expect(a).toBeTruthy();
    expect(a.progress).toBe(40);
    expect(a.currentEpisode).toBe(3);
    expect(a.continueRemovedAt).toBe(NOW);
    expect(D.continueWatchingItems(out, NOW).map((x: any) => x.id)).toEqual(["b"]);
  });
  it("移出后重新观看（watchedAt 更新）自动回继续区", () => {
    const out = D.removeFromContinue(hist(), "a", NOW)
      .map((x: any) => (x.id === "a" ? { ...x, watchedAt: NOW + 60 * 1000, progress: 45 } : x));
    expect(D.continueWatchingItems(out, NOW + 60 * 1000).map((x: any) => x.id)).toContain("a");
  });
  it("撤销恢复：restoreToContinue 清标记后回继续区，历史不重复", () => {
    const removed = D.removeFromContinue(hist(), "a", NOW);
    const restored = D.restoreToContinue(removed, "a");
    expect(restored).toHaveLength(2);
    expect(D.continueWatchingItems(restored, NOW).map((x: any) => x.id).sort()).toEqual(["a", "b"]);
  });
  it("异常：未知 id/空历史不崩不误删", () => {
    expect(D.removeFromContinue(hist(), "nope", NOW)).toHaveLength(2);
    expect(D.continueWatchingItems(D.removeFromContinue(hist(), "nope", NOW), NOW)).toHaveLength(2);
    expect(D.removeFromContinue([], "a", NOW)).toEqual([]);
    expect(D.restoreToContinue([], "a")).toEqual([]);
  });
  it("落盘往返：sanitizeWatchHistory 保 continueRemovedAt，移出不复活", () => {
    const removed = D.removeFromContinue(hist(), "a", NOW);
    const round = S.sanitizeWatchHistory(JSON.parse(JSON.stringify(removed)));
    expect(round.find((x: any) => x.id === "a")?.continueRemovedAt).toBe(NOW);
    expect(D.continueWatchingItems(round, NOW).map((x: any) => x.id)).toEqual(["b"]);
    const dirty = S.sanitizeWatchHistory([{ ...hist()[0], continueRemovedAt: "昨天" }]);
    expect(typeof dirty[0]?.continueRemovedAt).not.toBe("string");
  });
  it("接线：Hub 继续删除/撤销走新函数，历史删除仍真删，提示文案就位", () => {
    const hub = src("src/Hub.tsx");
    expect(hub).toContain("removeFromContinue");
    expect(hub).toContain("restoreToContinue");
    // 历史页删除仍从 watchHistory 真删（与继续区拆开的守卫）
    expect(hub).toMatch(/setWatchHistory\(\(prev\) => prev\.filter/);
    expect(t("continueRemoved")).not.toBe("continueRemoved");
    expect(t("continueRemoved")).toContain("继续");
  });
});

// ---------- 2 日志 1000→2000 ----------
describe("B4-02 诊断日志上限2000条", () => {
  it("常量：FEEDBACK_LOG_LIMIT=2000，单条上限不变", () => {
    expect(F.FEEDBACK_LOG_LIMIT).toBe(2000);
    expect(F.FEEDBACK_ENTRY_LIMIT).toBe(2000);
  });
  it("行为：写2005条保最新2000条、最旧淘汰", async () => {
    await F.clearFeedbackLogs();
    F.setFeedbackEnabled(true);
    for (let i = 0; i < 2005; i += 1) F.logFeedback(`B4日志条目 ${i}`);
    const logs = F.getFeedbackLogs();
    expect(logs).toHaveLength(2000);
    expect(logs[0].message).toBe("B4日志条目 5");
    expect(logs[logs.length - 1].message).toBe("B4日志条目 2004");
    await F.clearFeedbackLogs();
  });
});

// ---------- 3 保存成功提示带路径 ----------
describe("B4-03 保存成功提示带路径", () => {
  const fileName = "luna-feedback-20261231-120000-123-abc123.zip";
  it("SAF content uri：解码显 Download/文件名，不显编码串", () => {
    const uri = `content://com.android.externalstorage.documents/tree/primary%3ADownload/document/primary%3ADownload%2F${fileName}`;
    const text = D.feedbackSavedToastText("已保存到所选目录", uri, fileName);
    expect(text).toContain("已保存到所选目录");
    expect(text).toContain("Download");
    expect(text).toContain(fileName);
    expect(text).not.toContain("%3A");
    expect(text).not.toContain("%2F");
  });
  it("file uri：显真实路径", () => {
    const text = D.feedbackSavedToastText(
      "已保存到所选目录",
      `file:///storage/emulated/0/Download/${fileName}`,
      fileName,
    );
    expect(text).toContain(`/storage/emulated/0/Download/${fileName}`);
  });
  it("异常：uri 为空/脏值回落 base+文件名，不崩不空提示", () => {
    for (const bad of ["", null, undefined, "::::"]) {
      const text = D.feedbackSavedToastText("已保存到所选目录", bad, fileName);
      expect(text).toContain("已保存到所选目录");
      expect(text).toContain(fileName);
    }
  });
  it("接线：Feedback 保存成功 toast 带 savedUri 路径，不再裸显旧文案", () => {
    const fb = src("src/Feedback.tsx");
    expect(fb).toContain("feedbackSavedToastText");
    expect(fb).toMatch(/feedbackSavedToastText\([^)]*savedUri/);
    expect(fb).not.toMatch(/showToast\(t\("feedbackSavedToDownloads"\)\)/);
  });
});

// ---------- 4 最新上映海报占位修复 ----------
describe("B4-04 最新上映海报占位修复", () => {
  it("增量合并：已显空海报+winner同片有海报 -> 补海报保原位", () => {
    const shown = [
      item({ id: "old1", title: "新片甲", year: "2026", poster: "" }),
      item({ id: "old2", title: "新片乙", year: "2026", poster: "https://img.example.com/b.jpg" }),
    ];
    const winner = [
      item({ id: "win1", title: "新片甲", year: "2026", poster: "https://img.example.com/a.jpg" }),
      item({ id: "win3", title: "新片丙", year: "2026", poster: "https://img.example.com/c.jpg" }),
    ];
    const out = D.mergeLatestIncremental(shown, winner);
    expect(out.map((x: any) => x.title)).toEqual(["新片甲", "新片乙", "新片丙"]);
    expect(out[0].poster).toBe("https://img.example.com/a.jpg");
  });
  it("守卫：已显海报非空不被 winner 覆盖；异年同名不串海报", () => {
    const shown = [item({ id: "s1", title: "同名片", year: "2024", poster: "" })];
    const winner = [item({ id: "w1", title: "同名片", year: "2019", poster: "https://img.example.com/old.jpg" })];
    const out = D.mergeLatestIncremental(shown, winner);
    expect(out).toHaveLength(2);
    expect(out.find((x: any) => x.year === "2024").poster).toBe("");
    const shown2 = [item({ id: "s2", title: "有图片", year: "2026", poster: "https://img.example.com/keep.jpg" })];
    const winner2 = [item({ id: "w2", title: "有图片", year: "2026", poster: "https://img.example.com/other.jpg" })];
    expect(D.mergeLatestIncremental(shown2, winner2)[0].poster).toBe("https://img.example.com/keep.jpg");
  });
  it("跨池补图：空/脏海报从豆瓣分类历史同身份补，已有https不覆盖", () => {
    const latest = [
      item({ id: "l1", title: "补图片", year: "2026", poster: "" }),
      item({ id: "l2", title: "脏图条", year: "2026", poster: "not-a-url" }),
      item({ id: "l3", title: "有图条", year: "2026", poster: "https://img.example.com/keep.jpg" }),
      item({ id: "l4", title: "异年条", year: "2024", poster: "" }),
    ];
    const pool = [
      item({ id: "p1", title: "补图片", year: "2026", poster: "https://img.example.com/fill1.jpg" }),
      item({ id: "p2", title: "脏图条", year: "2026", poster: "https://img.example.com/fill2.jpg" }),
      item({ id: "p3", title: "有图条", year: "2026", poster: "https://img.example.com/other.jpg" }),
      item({ id: "p4", title: "异年条", year: "2019", poster: "https://img.example.com/wrong.jpg" }),
    ];
    const out = D.backfillItemPosters(latest, pool);
    expect(out.map((x: any) => x.poster)).toEqual([
      "https://img.example.com/fill1.jpg",
      "https://img.example.com/fill2.jpg",
      "https://img.example.com/keep.jpg",
      "",
    ]);
    expect(D.backfillItemPosters([], pool)).toEqual([]);
    expect(D.backfillItemPosters(latest, [])).toHaveLength(4);
  });
  it("接线：App 最新行经 backfillItemPosters 补海报", () => {
    expect(src("App.tsx")).toContain("backfillItemPosters");
  });
});

// ---------- 5 首页三区：继续空为你推荐 ----------
describe("B4-05 继续空时为你推荐横滚分类热门填充", () => {
  const hot = () =>
    Array.from({ length: 15 }, (_, i) => item({ id: `h${i}`, title: `热门片${i}`, year: "2026" }));
  it("继续空：分类热门清洗去重、剔最新豆瓣同片、封顶12保序", () => {
    const categoryHotItems = [
      item({ id: "g", title: "同步图片", year: "2026" }),
      ...hot(),
      item({ id: "dup", title: "热门片0", year: "2026" }),
    ];
    const out = D.homeRecommendItems({
      continueItems: [],
      categoryHotItems,
      latestItems: [item({ id: "lat", title: "热门片1", year: "2026" })],
      doubanItems: [item({ id: "dou", title: "热门片2", year: "2026" })],
    });
    expect(out).toHaveLength(12);
    expect(out.map((x: any) => x.title)).not.toContain("同步图片");
    expect(out.map((x: any) => x.title)).not.toContain("热门片1");
    expect(out.map((x: any) => x.title)).not.toContain("热门片2");
    expect(out[0].title).toBe("热门片0");
    expect(new Set(out.map((x: any) => x.title)).size).toBe(out.length);
  });
  it("继续非空：不显为你推荐（返回空，不与继续区并存）", () => {
    expect(
      D.homeRecommendItems({
        continueItems: [item({ id: "c", title: "在看片", year: "2026" })],
        categoryHotItems: hot(),
        latestItems: [],
        doubanItems: [],
      }),
    ).toEqual([]);
  });
  it("异常：分类热门为空/缺失返回空（整区不渲染，不拿最新冒充）", () => {
    expect(D.homeRecommendItems({ continueItems: [], categoryHotItems: [], latestItems: hot(), doubanItems: [] })).toEqual([]);
    expect(D.homeRecommendItems({ continueItems: [] })).toEqual([]);
    expect(D.homeRecommendItems({})).toEqual([]);
  });
  it("接线：App 渲染 home-recommend-section 横滚区，文案为你推荐", () => {
    const app = src("App.tsx");
    expect(app).toContain("homeRecommendItems");
    expect(app).toContain("home-recommend-section");
    const at = app.indexOf("home-recommend-section");
    expect(app.slice(Math.max(0, at - 1200), at + 1200)).toContain("horizontal");
    expect(t("homeRecommend")).toContain("为你推荐");
  });
});

// ---------- 6 已经到底啦全站删除 ----------
describe("B4-06 已经到底啦全站删除", () => {
  it("App+src 无 feedEnd/已经到底啦/已經到底啦/英文到底文案", () => {
    const files = ["App.tsx", ...fs.readdirSync(path.join(root, "src")).map((f: string) => `src/${f}`)];
    const offenders: string[] = [];
    for (const f of files) {
      const text = src(f);
      for (const needle of ["feedEnd", "已经到底啦", "已經到底啦", "You've reached the end"]) {
        if (text.includes(needle)) offenders.push(`${f}:${needle}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

// ---------- 7 点无此资源源不进播放尝试 ----------
describe("B4-07 点无此资源源不进播放尝试", () => {
  it("sourcePickable：notfound/当前源不可点，ok/probing/fail 可点", () => {
    expect(D.sourcePickable({ status: "notfound" }, false)).toBe(false);
    expect(D.sourcePickable({ status: "ok" }, true)).toBe(false);
    expect(D.sourcePickable({ status: "ok" }, false)).toBe(true);
    expect(D.sourcePickable({ status: "probing" }, false)).toBe(true);
    expect(D.sourcePickable({ status: "fail" }, false)).toBe(true);
    expect(D.sourcePickable(undefined, false)).toBe(true);
  });
  it("抽屉渲染：无此资源行 disabled 点按不调 onPick，有资源行照常点选", async () => {
    const sources = [
      { id: "s1", name: "当前源", api: "https://s1.example.com/api", enabled: true },
      { id: "s2", name: "无此资源源", api: "https://s2.example.com/api", enabled: true },
      { id: "s3", name: "有资源源", api: "https://s3.example.com/api", enabled: true },
    ];
    const onPick = jest.fn();
    const u = await render(
      <SourcesSheetBody
        {...({
          cur: { cmsSourceApi: sources[0].api },
          videoSources: sources,
          adultFilter: true,
          hideAdultSource: false,
          probes: {
            s2: { status: "notfound", ms: 300, probedAt: Date.now() },
            s3: { status: "ok", ms: 400, probedAt: Date.now(), episodes: 12 },
          },
          onRetest: () => {},
          onPick,
          t,
          tf,
        } as any)}
      />,
    );
    expect(u.queryByText("无此资源")).toBeTruthy();
    const deadRow = u.getByLabelText("无此资源源");
    expect(deadRow.props.accessibilityState?.disabled).toBe(true);
    await fireEvent.press(deadRow);
    expect(onPick).not.toHaveBeenCalled();
    await fireEvent.press(u.getByLabelText("有资源源"));
    expect(onPick).toHaveBeenCalledTimes(1);
    expect((onPick.mock.calls[0][0] as any).id).toBe("s3");
  });
  it("接线：抽屉与 App onPick 双层 sourcePickable 守卫", () => {
    expect(src("src/SourcesSheet.tsx")).toContain("sourcePickable");
    expect(src("App.tsx")).toContain("sourcePickable");
  });
});

// ---------- 8 测速全红状态明确 ----------
describe("B4-08 测速全红状态明确", () => {
  it("probeSummary：全落定全红 -> all-unavailable 有结论", () => {
    const out = D.probeSummary(
      {
        s1: { status: "fail" },
        s2: { status: "notfound" },
        s3: { status: "timeout" },
        s4: { status: "streamfail" },
      },
      4,
    );
    expect(out.state).toBe("all-unavailable");
    expect(out.ok).toBe(0);
    expect(out.unavailable).toBe(4);
    expect(out.total).toBe(4);
    expect(t("probeAllUnavailable")).not.toBe("probeAllUnavailable");
    expect(t("probeAllUnavailable")).toMatch(/全部|无可用/);
  });
  it("测速中不提前宣称全不可用；有 ok 判 has-ok；空判 idle", () => {
    expect(D.probeSummary({ s1: { status: "fail" }, s2: { status: "probing" } }, 2).state).toBe("probing");
    expect(D.probeSummary({ s1: { status: "fail" } }, 3).state).toBe("probing");
    expect(D.probeSummary({ s1: { status: "fail" }, s2: { status: "ok", ms: 300 } }, 2).state).toBe("has-ok");
    expect(D.probeSummary({}, 0).state).toBe("idle");
  });
  it("守卫：在播源置顶（全红时当前源也在首行可见）", () => {
    const rows = [
      { id: "s2", status: "fail", ms: 100 },
      { id: "s1", status: "fail", ms: 9000 },
      { id: "s3", status: "notfound", ms: 200 },
    ];
    expect(D.orderProbeRows(rows, "s1", NOW)[0].id).toBe("s1");
  });
  it("抽屉渲染：全红显 probe-summary 全部不可用结论", async () => {
    const sources = [1, 2, 3].map((n) => ({
      id: `s${n}`, name: `源${n}`, api: `https://s${n}.example.com/api`, enabled: true,
    }));
    const u = await render(
      <SourcesSheetBody
        {...({
          cur: { cmsSourceApi: sources[0].api },
          videoSources: sources,
          adultFilter: true,
          hideAdultSource: false,
          probes: {
            s1: { status: "fail", ms: 8000, probedAt: Date.now() },
            s2: { status: "notfound", ms: 300, probedAt: Date.now() },
            s3: { status: "timeout", ms: 8000, probedAt: Date.now() },
          },
          onRetest: () => {},
          onPick: () => {},
          t,
          tf,
        } as any)}
      />,
    );
    const summary = u.getByTestId("probe-summary");
    expect(JSON.stringify(summary.props.children)).toMatch(/全部|无可用/);
  });
  it("抽屉渲染：测速中显测速中状态，不显全部不可用", async () => {
    const sources = [1, 2].map((n) => ({
      id: `s${n}`, name: `源${n}`, api: `https://s${n}.example.com/api`, enabled: true,
    }));
    const u = await render(
      <SourcesSheetBody
        {...({
          cur: { cmsSourceApi: sources[0].api },
          videoSources: sources,
          adultFilter: true,
          hideAdultSource: false,
          probes: {
            s1: { status: "fail", ms: 8000, probedAt: Date.now() },
            s2: { status: "probing" },
          },
          onRetest: () => {},
          onPick: () => {},
          t,
          tf,
        } as any)}
      />,
    );
    const summary = u.getByTestId("probe-summary");
    expect(JSON.stringify(summary.props.children)).toContain("测速中");
    expect(JSON.stringify(summary.props.children)).not.toMatch(/全部.*不可用/);
  });
});
