// QA 定稿（2026-12-31，第二批体验界面 CR-20261231-experience-batch2，
// 全套道 ui:true）。只 QA 写/改用例，禁止改业务代码；本文件定稿验收
// 标准+修前红证据，修后由 QA 第二轮判定（旧口径冲突用例只列清单
// 见 QA 报告，本轮不改旧文件）。
// Lu 2026-12-31 九项拍板：①心形全删已追小标记②继续0%不进/30天
// 移出/历史保留③播放器删假控件底栏五项手势保留验收④搜索历史无
// 结果不记合并留20⑤搜索零文案⑥换源无toast源名直接更新⑦头图海报
// 左置⑧豆瓣横滚12带评分行高固定⑨一起交付。另：失败页删资源区留
// 简介选集推荐、集数只元信息一处、追剧主动查集+快照。
// 方案：~/workspace/ops-system/schemes/20261231-experience-batch2-scheme.md
// 原型：~/workspace/your_files/luna-batch2-prototype-20261231.html
//
// ==== 期望新 API（Developer 实现并接入，签名即契约）====
// src/data.ts:
//   relatedBySimilarity(current,pool,limit=6):VideoItem[]
//     同题材>同地区排序，年份段(±2)/同大类只作排序加分不单独入选；
//     仅同年份/仅同大类/0分不入选凑不满少显（口径更新2026-12-31）
//     0条返回[]（整区不渲染）；排除当前片与已看完(progress>=100)
//   dedupeHomeSections({continueItems,doubanItems,latestItems})
//     跨区身份键(片名归一+年份)去重，优先级继续>豆瓣>最新
//   mergeLatestIncremental(shown,winner,limit=12)
//     已显条目保留原位，新条目按winner顺序补尾，去重截limit
//   continueWatchingItems(history,now)
//     只显 progress>0||lastPositionSeconds>0 且 progress<100 且
//     watchedAt距now<=30天（缺watchedAt不误杀）；不删历史数据
//   SEARCH_HISTORY_LIMIT=20
//   nextSearchHistory(list,keyword,{hasResult,now})
//     无结果不记原样返回；同词归一(空格/标点/大小写)合并最近在前；
//     封顶20；空词原样返回
//   dedupeCategoryItems(items) 身份键去重保留首条/海报非空条
//   categoryDisplayItems({previous,items,loading,failed})
//     loading/failed且有previous时显previous（保旧不空白）
//   DOUBAN_ROW_HEIGHT:number（横滚行高固定常量，含标题行）
//   doubanRowItems(items) 取12条（不再slice 6）
//   watchlistUpdateState(entry,{currentEpisodes,historyEpisode,checkOk})
//     ->{hasUpdate,baseline,currentEpisodes}
//     基准=max(加入快照snapshotEpisodes,看到集数)；快照未知(0)且
//     没看过首次查集只建基准不报；checkOk=false保留entry.lastHasUpdate
//     与lastKnownEpisodes不误报
//   watchlistSubtitle({currentEpisodes,totalEpisodes,finished,historyEpisode})
//     「更新至第N集 · 看到第M集」/没看过「还没开始看」/完结「全N集 · …」
//   checkWatchlistEpisodes(entries,{fetchDetail,searchByTitle,concurrency=4})
//     逐部主动查集：原源detail优先，失败/无原源按标题搜索兜底
//     (精确>归一精确>包含)；并发<=4；单部失败保留旧状态分因
//     ->Array<{id,checkOk,currentEpisodes,reason?}>
// src/storage.ts:
//   sanitizeWatchlistEntries(raw):Array<{id,snapshotEpisodes,addedAt,
//     sourceApi?,lastKnownEpisodes?,lastHasUpdate?}>
//     旧id字符串数组兼容迁移(快照0)；对象数组保字段；去重去脏；
//     迁移结果仍可被sanitizeWatchlistIds读出id（回滚不丢清单）
// src/playerMeta.ts:
//   episodeStatusText(item):string 集数单一口径：连载「更新至第N集」
//     完结「全N集」总集数未知只写更新至；以episodes(播放地址数)为
//     事实源净化矛盾的currentUpdate；单集/电影返回""
//   buildPlayerMeta 净化后集数文案只出现一次
//   clampEpisodeHighlight(current,episodes):number|null 超界null不高亮
// src/playerGesture.ts:
//   classifyGesture({dx,dy,startX,zoneW}):"seek"|"brightness"|"volume"|"tap"
//     位移<24dp判tap；水平占优seek；垂直占优按起点半屏左亮度右音量
// src/Player.tsx: statusBarHidden({landscape,controlsVisible}):boolean
//   横屏恒隐；竖屏随控件显隐。formatPlayerTimeRange(cur,dur):string
//   dur未知(0/NaN)只显已播不双00:00。
// 组件契约(testID)：PosterCard已追小标记 watchlist-marker（无心形钮）；
//   失败页双钮 playback-failure-retry / playback-failure-switch；
//   播放器底栏五项 player-ctl-episodes/sources/speed/subtitles/
//   fullscreen、更多抽屉 player-more-drawer(投屏/画面比例/锁屏)、
//   缓冲圈 player-buffer-spinner 独立不绕暂停钮；详情选集骨架
//   episode-skeleton；豆瓣横滚行 douban-row；BelowSection共享组件
//   src/BelowSection.tsx 三处(Detail/Player/PlaybackFailure)接入。
import { describe, expect, it, jest } from "@jest/globals";
declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");
import * as dataMod from "../src/data";
import * as storageMod from "../src/storage";
import * as metaMod from "../src/playerMeta";
import * as gestureMod from "../src/playerGesture";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const D: any = dataMod;
const S: any = storageMod;
const M: any = metaMod;
const G: any = gestureMod;
const root = path.join(__dirname, "..");
const src = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
const DAY = 24 * 3600 * 1000;
const NOW = 1767225600000; // 2026-01-01T00:00:00Z 固定时钟
const item = (o: any) => ({ id: o.title, poster: "p.jpg", ...o });

describe("①心形全删已追小标记", () => {
  it("PosterCard无心形钮/heartBtn", () => {
    const s = src("src/PosterCard.tsx");
    expect(s).not.toContain("heartBtn");
    expect(s).not.toContain('name="heart"');
  });
  it("已追只留小标记testID", () => {
    expect(src("src/PosterCard.tsx")).toContain("watchlist-marker");
  });
});

describe("②继续观看0%不进/30天移出/历史保留", () => {
  const h = [
    item({ title: "零进度", progress: 0, lastPositionSeconds: 0, watchedAt: NOW }),
    item({ title: "有进度", progress: 38, lastPositionSeconds: 900, watchedAt: NOW - DAY }),
    item({ title: "仅位置", progress: 0, lastPositionSeconds: 120, watchedAt: NOW - DAY }),
    item({ title: "已看完", progress: 100, lastPositionSeconds: 2700, watchedAt: NOW }),
    item({ title: "31天未动", progress: 50, lastPositionSeconds: 900, watchedAt: NOW - 31 * DAY }),
    item({ title: "恰30天", progress: 50, lastPositionSeconds: 900, watchedAt: NOW - 30 * DAY }),
    item({ title: "无时间戳", progress: 20, lastPositionSeconds: 300 }),
  ];
  it("过滤口径：0%不进/看完不进/超30天移出/恰30天保留/缺时间戳不误杀", () => {
    const out = D.continueWatchingItems(h, NOW).map((i: any) => i.title);
    expect(out).toEqual(["有进度", "仅位置", "恰30天", "无时间戳"]);
  });
  it("只过滤展示不删历史数据（入参不变）", () => {
    const copy = JSON.parse(JSON.stringify(h));
    D.continueWatchingItems(h, NOW);
    expect(h).toEqual(copy);
  });
  it("异常：空历史/非数组返回空", () => {
    expect(D.continueWatchingItems([], NOW)).toEqual([]);
    expect(D.continueWatchingItems(null, NOW)).toEqual([]);
    expect(D.continueWatchingItems(undefined, NOW)).toEqual([]);
  });
});

describe("③播放器删假控件底栏五项手势保留", () => {
  const player = () => src("src/Player.tsx");
  it("顶栏删音量/画质假控件与文字标签", () => {
    expect(player()).not.toContain('t("volumeLabel")');
    expect(player()).not.toContain('accessibilityLabel={t("quality")}');
  });
  it("底栏五项平铺testID齐全", () => {
    for (const id of ["episodes", "sources", "speed", "subtitles", "fullscreen"])
      expect(player()).toContain(`player-ctl-${id}`);
  });
  it("底栏无上一集/下一集/画面比例常驻钮", () => {
    expect(player()).not.toContain('accessibilityLabel={t("prevEp")}');
    expect(player()).not.toContain('accessibilityLabel={t("nextEp")}');
    expect(player()).not.toContain('t("aspectFit")}/${t("aspectFill")}');
  });
  it("投屏/画面比例/锁屏收进更多抽屉可达", () => {
    expect(player()).toContain("player-more-drawer");
  });
  it("状态栏原型屏7口径：竖屏控件态无状态栏/控件隐恢复/横屏恒隐", () => {
    expect(typeof D).toBe("object");
    const f = (require("../src/Player") as any).statusBarHidden;
    expect(typeof f).toBe("function");
    // 原型屏7「本屏控件态无状态栏」优先于方案§2.14文字（控件显状态栏显）
    expect(f({ landscape: false, controlsVisible: true })).toBe(true);
    expect(f({ landscape: false, controlsVisible: false })).toBe(false);
    expect(f({ landscape: true, controlsVisible: true })).toBe(true);
    expect(f({ landscape: true, controlsVisible: false })).toBe(true);
  });
  it("缓冲转圈独立testID不绕暂停钮", () => {
    expect(player()).toContain("player-buffer-spinner");
    expect(player()).not.toContain("centerSpinner");
  });
  it("时长未知只显已播不双00:00", () => {
    const f = (require("../src/Player") as any).formatPlayerTimeRange;
    expect(typeof f).toBe("function");
    expect(f(1002, 0)).toBe("16:42");
    expect(f(1002, NaN)).toBe("16:42");
    expect(f(1002, 2590)).toBe("16:42 / 43:10");
    expect(f(0, 0)).toBe("00:00");
  });
  it("手势分区：左亮度右音量/水平seek/小位移tap", () => {
    expect(G.classifyGesture({ dx: 2, dy: 30, startX: 50, zoneW: 360 })).toBe("brightness");
    expect(G.classifyGesture({ dx: 2, dy: -30, startX: 300, zoneW: 360 })).toBe("volume");
    expect(G.classifyGesture({ dx: 60, dy: 10, startX: 50, zoneW: 360 })).toBe("seek");
    expect(G.classifyGesture({ dx: 5, dy: 5, startX: 50, zoneW: 360 })).toBe("tap");
  });
  it("手势边界：斜滑方向占优只取一类/起点跨中线不切换", () => {
    expect(G.classifyGesture({ dx: 40, dy: 39, startX: 300, zoneW: 360 })).toBe("seek");
    expect(G.classifyGesture({ dx: 39, dy: 40, startX: 10, zoneW: 360 })).toBe("brightness");
    // 起点在左半、滑到右半仍是亮度（以起点分区）
    expect(G.classifyGesture({ dx: 30, dy: 80, startX: 170, zoneW: 360 })).toBe("brightness");
  });
});

describe("④搜索历史无结果不记合并留20", () => {
  const list = [{ keyword: "家族计划", searchedAt: 1 }, { keyword: "梦响年代", searchedAt: 2 }];
  it("上限常量20", () => expect(D.SEARCH_HISTORY_LIMIT).toBe(20));
  it("无结果不记原样返回", () => {
    expect(D.nextSearchHistory(list, "Xyzbb", { hasResult: false, now: 3 })).toEqual(list);
  });
  it("有结果记入且最近在前", () => {
    const out = D.nextSearchHistory(list, "长征", { hasResult: true, now: 3 });
    expect(out[0]).toEqual({ keyword: "长征", searchedAt: 3 });
    expect(out).toHaveLength(3);
  });
  it("同词归一合并：空格/标点/大小写只留一条并置顶", () => {
    const out = D.nextSearchHistory(
      [{ keyword: "Hello World", searchedAt: 1 }, { keyword: "长征", searchedAt: 2 }],
      " hello-world ", { hasResult: true, now: 9 });
    expect(out).toHaveLength(2);
    expect(out[0].searchedAt).toBe(9);
  });
  it("封顶20旧的淘汰", () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ keyword: `词${i}`, searchedAt: i }));
    const out = D.nextSearchHistory(many, "新词", { hasResult: true, now: 99 });
    expect(out).toHaveLength(20);
    expect(out[0].keyword).toBe("新词");
    expect(out.some((x: any) => x.keyword === "词19")).toBe(false);
  });
  it("异常：空词/纯空格不记", () => {
    expect(D.nextSearchHistory(list, "  ", { hasResult: true, now: 3 })).toEqual(list);
    expect(D.nextSearchHistory(list, "", { hasResult: true, now: 3 })).toEqual(list);
  });
});

describe("⑤搜索零文案+⑥换源无toast源名直接更新", () => {
  it("App无搜索横幅/已查进度/N个源文案渲染", () => {
    const app = src("App.tsx");
    expect(app).not.toContain('t("searchPartial")');
    expect(app).not.toContain('"searchProgress"');
    expect(app).not.toContain("srcCountWithSuffix");
  });
  it("分类删数据源toast/搜索删换源toast", () => {
    expect(src("App.tsx")).not.toContain("catSrcSwitched");
    expect(src("App.tsx")).not.toContain("autoSwitchToast");
    expect(src("src/Player.tsx")).not.toContain("autoSwitchToast");
  });
  it("换源中源名旁小转圈testID", () => {
    expect(src("src/Player.tsx")).toContain("source-switch-spinner");
  });
  it("详情选集/分类无加载中文案（骨架/转圈）", () => {
    expect(src("src/Detail.tsx")).not.toContain('t("loadingText")');
    expect(src("src/Detail.tsx")).toContain("episode-skeleton");
    expect(src("App.tsx")).not.toContain("categoryLoading");
  });
});

describe("⑦头图海报左置+详情播放器同构", () => {
  it("Detail无16:9海报横框", () => {
    const d = src("src/Detail.tsx");
    expect(d).not.toContain("aspectRatio: 16 / 9");
    expect(d).not.toContain("backdropShade");
  });
  it("BelowSection共享组件三处接入", () => {
    expect(fs.existsSync(path.join(root, "src/BelowSection.tsx"))).toBe(true);
    for (const f of ["src/Detail.tsx", "src/Player.tsx", "src/PlaybackFailure.tsx"])
      expect(src(f)).toContain("BelowSection");
  });
});

describe("⑧豆瓣横滚12带评分行高固定", () => {
  it("取12条不再6条", () => {
    const items = Array.from({ length: 15 }, (_, i) => item({ title: `热${i}`, rating: 8 }));
    expect(D.doubanRowItems(items)).toHaveLength(12);
    expect(D.doubanRowItems(items.slice(0, 5))).toHaveLength(5);
    expect(D.doubanRowItems([])).toEqual([]);
    expect(src("App.tsx")).not.toContain("doubanItems.slice(0, 6)");
  });
  it("横滚行testID+行高固定常量", () => {
    expect(src("App.tsx")).toContain("douban-row");
    expect(typeof D.DOUBAN_ROW_HEIGHT).toBe("number");
    expect(D.DOUBAN_ROW_HEIGHT).toBeGreaterThan(0);
  });
});

describe("失败页删资源区留简介选集推荐", () => {
  it("纯深色无海报压暗/无渐变大钮", () => {
    const s = src("src/PlaybackFailure.tsx");
    expect(s).not.toContain("posterShade");
    expect(s).not.toContain("GradientFill");
  });
  it("双钮重试+切换资源testID", () => {
    const s = src("src/PlaybackFailure.tsx");
    expect(s).toContain("playback-failure-retry");
    expect(s).toContain("playback-failure-switch");
  });
  it("失败态下方分区=简介/选集/相关无资源区", () => {
    const f = (require("../src/PlaybackFailure") as any).belowSectionsForPhase;
    expect(typeof f).toBe("function");
    expect(f("failed")).toEqual(["intro", "episodes", "related"]);
    expect(f("playing")).toContain("source");
  });
});

describe("集数只元信息一处", () => {
  it("连载更新至/完结全N集/未知只更新至", () => {
    expect(M.episodeStatusText({ episodes: 6, totalEpisodes: 12 })).toBe("更新至第 6 集");
    expect(M.episodeStatusText({ episodes: 12, totalEpisodes: 12, finished: true })).toBe("全 12 集");
    expect(M.episodeStatusText({ episodes: 6 })).toBe("更新至第 6 集");
  });
  it("矛盾currentUpdate以播放地址集数净化", () => {
    expect(M.episodeStatusText({ episodes: 4, currentUpdate: "更新至第6集" })).toBe("更新至第 4 集");
    const meta = M.buildPlayerMeta({ year: "2026", category: "剧情", episodes: 4, currentUpdate: "更新至第6集" });
    expect(meta).not.toContain("第6集");
    expect(meta.match(/更新至第 4 集/g)).toHaveLength(1);
  });
  it("异常：单集电影/缺集数不造假", () => {
    expect(M.episodeStatusText({ episodes: 1 })).toBe("");
    expect(M.episodeStatusText({})).toBe("");
    expect(M.episodeStatusText(null)).toBe("");
  });
  it("选集高亮钳制超界不高亮", () => {
    expect(M.clampEpisodeHighlight(6, 12)).toBe(6);
    expect(M.clampEpisodeHighlight(13, 12)).toBeNull();
    expect(M.clampEpisodeHighlight(0, 12)).toBeNull();
  });
  it("详情元信息走净化口径不原样渲染currentUpdate", () => {
    expect(src("src/Detail.tsx")).toContain("episodeStatusText");
    expect(src("src/Detail.tsx")).not.toContain("{item.currentUpdate}");
  });
});

describe("相关推荐真相似或不显", () => {
  const cur = item({ title: "当前剧", genre: ["剧情", "家庭"], area: "大陆", year: "2026", category: "电视剧" });
  const pool = [
    item({ title: "同题材", genre: ["剧情"], area: "香港", year: "2020", category: "电视剧" }),
    item({ title: "同地区", genre: ["喜剧"], area: "大陆", year: "2020", category: "电视剧" }),
    item({ title: "同年份段", genre: ["喜剧"], area: "香港", year: "2025", category: "电影" }),
    item({ title: "仅同大类", genre: ["喜剧"], area: "香港", year: "2010", category: "电视剧" }),
    item({ title: "毫无关系", genre: ["科幻"], area: "美国", year: "2010", category: "电影" }),
    item({ title: "当前剧", genre: ["剧情"], area: "大陆", year: "2026", category: "电视剧" }),
    item({ title: "已看完同题材", genre: ["剧情", "家庭"], area: "大陆", year: "2026", category: "电视剧", progress: 100 }),
  ];
  it("排序同题材>同地区，年份不单独入选，仅同大类不入选，0分/当前/已看完排除", () => {
    // 验收口径（2026-12-31更新）：同题材/同地区至少一项真相似才入选；
    // 年份段与同大类只作排序加分，仅同年份段不单独入选
    expect(D.relatedBySimilarity(cur, pool).map((i: any) => i.title))
      .toEqual(["同题材", "同地区"]);
    expect(D.relatedBySimilarity(cur, [pool[2]])).toEqual([]);
    expect(D.relatedBySimilarity(cur, [pool[3]])).toEqual([]);
    // 年份加分仍参与同分排序：同题材时年份段内排前
    const yearTie = [
      item({ title: "同题材远年份", genre: ["剧情"], area: "香港", year: "2020", category: "电影" }),
      item({ title: "同题材近年份", genre: ["剧情"], area: "香港", year: "2025", category: "电影" }),
    ];
    expect(D.relatedBySimilarity(cur, yearTie).map((i: any) => i.title))
      .toEqual(["同题材近年份", "同题材远年份"]);
    const tie = [
      item({ title: "同题材异大类", genre: ["剧情"], area: "香港", year: "2020", category: "电影" }),
      item({ title: "同题材同大类", genre: ["剧情"], area: "香港", year: "2020", category: "电视剧" }),
    ];
    expect(D.relatedBySimilarity(cur, tie).map((i: any) => i.title))
      .toEqual(["同题材同大类", "同题材异大类"]);
  });
  it("凑不满少显/全0分返回空整区不显", () => {
    expect(D.relatedBySimilarity(cur, [pool[4]])).toEqual([]);
    expect(D.relatedBySimilarity(cur, [])).toEqual([]);
    expect(D.relatedBySimilarity(null, pool)).toEqual([]);
  });
  it("封顶6", () => {
    const many = Array.from({ length: 9 }, (_, i) =>
      item({ title: `同类${i}`, genre: ["剧情"], area: "大陆", year: "2026", category: "电视剧" }));
    expect(D.relatedBySimilarity(cur, many)).toHaveLength(6);
  });
});

describe("首页跨区去重/最新增量合并/分类保旧去重", () => {
  it("跨区优先级继续>豆瓣>最新同片只出现一次", () => {
    const out = D.dedupeHomeSections({
      continueItems: [item({ title: "家族计划 第二季", year: "2026" })],
      doubanItems: [item({ title: "家族计划第二季", year: "2026" }), item({ title: "梦响年代", year: "2026" })],
      latestItems: [item({ title: "梦响年代", year: "2026" }), item({ title: "新片", year: "2026" })],
    });
    expect(out.continueItems).toHaveLength(1);
    expect(out.doubanItems.map((i: any) => i.title)).toEqual(["梦响年代"]);
    expect(out.latestItems.map((i: any) => i.title)).toEqual(["新片"]);
  });
  it("异年同名不误去重", () => {
    const out = D.dedupeHomeSections({
      continueItems: [], doubanItems: [item({ title: "长征", year: "2025" })],
      latestItems: [item({ title: "长征", year: "2026" })],
    });
    expect(out.latestItems).toHaveLength(1);
  });
  it("最新增量合并已显原位不整组替换", () => {
    const shown = [item({ title: "A" }), item({ title: "B" })];
    const winner = [item({ title: "C" }), item({ title: "A" }), item({ title: "D" })];
    expect(D.mergeLatestIncremental(shown, winner).map((i: any) => i.title))
      .toEqual(["A", "B", "C", "D"]);
  });
  it("最新合并封顶12/暂定空整组上屏", () => {
    const winner = Array.from({ length: 15 }, (_, i) => item({ title: `W${i}` }));
    expect(D.mergeLatestIncremental([], winner)).toHaveLength(12);
    expect(D.mergeLatestIncremental([item({ title: "A" })], winner)).toHaveLength(12);
  });
  it("分类单签去重保留海报非空条", () => {
    const out = D.dedupeCategoryItems([
      item({ title: "香港剧A", year: "2026", poster: "" }),
      item({ title: "香港剧A", year: "2026", poster: "a.jpg" }),
      item({ title: "香港剧B", year: "2026" }),
    ]);
    expect(out).toHaveLength(2);
    expect(out[0].poster).toBe("a.jpg");
  });
  it("分类切换保旧：loading/failed显旧内容不空白", () => {
    const prev = [item({ title: "旧内容" })];
    expect(D.categoryDisplayItems({ previous: prev, items: [], loading: true, failed: false })).toEqual(prev);
    expect(D.categoryDisplayItems({ previous: prev, items: [], loading: false, failed: true })).toEqual(prev);
    expect(D.categoryDisplayItems({ previous: [], items: [], loading: true, failed: false })).toEqual([]);
    const fresh = [item({ title: "新内容" })];
    expect(D.categoryDisplayItems({ previous: prev, items: fresh, loading: false, failed: false })).toEqual(fresh);
  });
});

describe("追剧主动查集+快照", () => {
  it("存量旧id数组迁移快照未知不丢清单", () => {
    expect(S.sanitizeWatchlistEntries(["a", "b", "a", " ", 3, null])).toEqual([
      { id: "a", snapshotEpisodes: 0, addedAt: 0 },
      { id: "b", snapshotEpisodes: 0, addedAt: 0 },
    ]);
  });
  it("对象数组保快照/原源/上次状态，去脏去重", () => {
    const out = S.sanitizeWatchlistEntries([
      { id: "a", snapshotEpisodes: 6, addedAt: 100, sourceApi: "api1", lastKnownEpisodes: 8, lastHasUpdate: true },
      { id: "a", snapshotEpisodes: 9 }, { snapshotEpisodes: 3 }, "b",
    ]);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ id: "a", snapshotEpisodes: 6, sourceApi: "api1", lastKnownEpisodes: 8 });
  });
  it("回滚兼容：迁移结果可被旧sanitizeWatchlistIds读出id", () => {
    const entries = S.sanitizeWatchlistEntries(["a", { id: "b", snapshotEpisodes: 6 }]);
    expect(S.sanitizeWatchlistIds(entries)).toEqual(["a", "b"]);
  });
  it("异常：非数组/空返回空不清空语义外抛", () => {
    expect(S.sanitizeWatchlistEntries(null)).toEqual([]);
    expect(S.sanitizeWatchlistEntries("x")).toEqual([]);
  });
  it("有新集判定基准=max(快照,看到集数)", () => {
    const e = { id: "a", snapshotEpisodes: 6 };
    expect(D.watchlistUpdateState(e, { currentEpisodes: 8, historyEpisode: 6, checkOk: true }).hasUpdate).toBe(true);
    expect(D.watchlistUpdateState(e, { currentEpisodes: 8, historyEpisode: 8, checkOk: true }).hasUpdate).toBe(false);
    expect(D.watchlistUpdateState(e, { currentEpisodes: 6, historyEpisode: 0, checkOk: true }).hasUpdate).toBe(false);
  });
  it("没看过的剧靠快照报更新", () => {
    expect(D.watchlistUpdateState({ id: "a", snapshotEpisodes: 6 },
      { currentEpisodes: 7, historyEpisode: 0, checkOk: true }).hasUpdate).toBe(true);
  });
  it("存量快照未知首次查集只建基准不全报假更新", () => {
    expect(D.watchlistUpdateState({ id: "a", snapshotEpisodes: 0 },
      { currentEpisodes: 20, historyEpisode: 0, checkOk: true }).hasUpdate).toBe(false);
  });
  it("查失败保留旧状态不误报无更新", () => {
    const st = D.watchlistUpdateState(
      { id: "a", snapshotEpisodes: 6, lastKnownEpisodes: 8, lastHasUpdate: true },
      { currentEpisodes: 0, historyEpisode: 6, checkOk: false });
    expect(st.hasUpdate).toBe(true);
    expect(st.currentEpisodes).toBe(8);
  });
  it("副行更新至/看到第几集/还没开始看/完结全N集", () => {
    expect(D.watchlistSubtitle({ currentEpisodes: 8, historyEpisode: 6 })).toBe("更新至第 8 集 · 看到第 6 集");
    expect(D.watchlistSubtitle({ currentEpisodes: 12, historyEpisode: 0 })).toBe("更新至第 12 集 · 还没开始看");
    expect(D.watchlistSubtitle({ currentEpisodes: 6, totalEpisodes: 6, finished: true, historyEpisode: 2 })).toBe("全 6 集 · 看到第 2 集");
  });
  it("主动查集原源优先/失败搜索兜底/全失败保旧分因", async () => {
    const entries = [
      { id: "a", title: "甲剧", sourceApi: "api1", lastKnownEpisodes: 6 },
      { id: "b", title: "乙剧", sourceApi: "api2", lastKnownEpisodes: 4 },
      { id: "c", title: "丙剧", lastKnownEpisodes: 3, lastHasUpdate: true },
    ];
    const fetchDetail = jest.fn(async (e: any) => {
      if (e.id === "a") return { episodes: 8 };
      throw new Error("源失败");
    });
    const searchByTitle = jest.fn(async (title: string) => {
      if (title === "乙剧") return [{ title: "乙剧", episodes: 9 }, { title: "乙剧外传", episodes: 99 }];
      return [];
    });
    const out = await D.checkWatchlistEpisodes(entries, { fetchDetail, searchByTitle });
    expect(out[0]).toMatchObject({ id: "a", checkOk: true, currentEpisodes: 8 });
    expect(out[1]).toMatchObject({ id: "b", checkOk: true, currentEpisodes: 9 });
    expect(out[2].checkOk).toBe(false);
    expect(out[2].currentEpisodes).toBe(3);
    expect(out[2].reason).toBeTruthy();
  });
  it("查集并发封顶4", async () => {
    let active = 0, peak = 0;
    const entries = Array.from({ length: 10 }, (_, i) => ({ id: `w${i}`, title: `剧${i}`, sourceApi: "api" }));
    const fetchDetail = async () => {
      active++; peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--; return { episodes: 1 };
    };
    const out = await D.checkWatchlistEpisodes(entries, { fetchDetail, searchByTitle: async () => [] });
    expect(out).toHaveLength(10);
    expect(peak).toBeLessThanOrEqual(4);
  });
  it("查集异常：空清单返回空不发请求", async () => {
    const fetchDetail = jest.fn(async () => ({ episodes: 1 }));
    expect(await D.checkWatchlistEpisodes([], { fetchDetail, searchByTitle: async () => [] })).toEqual([]);
    expect(fetchDetail).not.toHaveBeenCalled();
  });
});
