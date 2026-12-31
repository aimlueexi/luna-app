// QA 覆盖审计补齐（2026-12-31，CR-20261231-experience-batch2）。
// Lu 追问「当前发现的问题是否都增加案例」：审计表见
// ~/workspace/ops-system/changes/20261231-experience-batch2-coverage.md。
// 本文件只补 experience-batch2-20261231.test.tsx（57 条）未覆盖且可
// 自动化的缺口，不重复已有断言；只改测试，不写业务代码。
//
// ==== 新增期望契约（Developer 实现并接入，签名即契约）====
// src/data.ts:
//   searchListCapMs(effectiveMs):number 首轮 list 腿帽收紧：
//     clamp(effective-1500,2500,3000)且帽不超过有效预算本身
//     （effective<2500时帽=effective，如1000→1000），慢源不占满槽（方案§2.13）
//   shouldAutoContinueSearch({uncheckedCount,remainMs,checkedCount})
//     :boolean 封顶内有未查源且剩余预算>=2500 时首轮自动续查一轮，
//     不等用户点「继续查找」；无未查/预算不足返回 false
//   sortWatchlistForDisplay(items):items 有更新置顶，组内最近观看
//     倒序（watchedAt 缺失排后），不改入参
//   watchlistUpdateCount(states):number 底栏角标=有新集部数
// src/playerMeta.ts:
//   episodeCellDisabled(episode,episodes):boolean 未更新集
//     (episode>episodes)置灰不可点；episodes 未知(0)不误禁
// 组件契约(testID)：below-intro/below-source/below-episodes/
//   below-related 分区顺序；below-watchlist/below-share 追剧分享钮
//   三处同构；category-skeleton 分类骨架格；watchlist-check-spinner
//   追剧查集顶栏小转圈；detail-header-poster 详情左置海报。
import { describe, expect, it, jest } from "@jest/globals";
declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");
import * as dataMod from "../src/data";
import * as metaMod from "../src/playerMeta";
import * as aggMod from "../src/categoryAggregate";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const D: any = dataMod;
const M: any = metaMod;
const A: any = aggMod;
const root = path.join(__dirname, "..");
const src = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
const around = (s: string, needle: string, span = 600) => {
  const i = s.indexOf(needle);
  expect(i).toBeGreaterThanOrEqual(0);
  return s.slice(Math.max(0, i - span), i + span);
};

describe("补齐·渐变收敛（方案总口径）", () => {
  it("继续播钮非渐变", () => {
    expect(around(src("App.tsx"), "continuePlayBtn")).not.toContain("GradientFill");
  });
  it("分类空态钮非渐变", () => {
    expect(around(src("App.tsx"), "clearFilters")).not.toContain("GradientFill");
  });
  it("详情播放钮保留渐变（唯一主CTA层级）", () => {
    expect(src("src/Detail.tsx")).toContain("GradientFill");
  });
  it("继续卡删watchedAt日期行", () => {
    const seg = around(src("App.tsx"), "continuePlayBtn", 1500);
    expect(seg).not.toContain("watchedAtLabel");
  });
});

describe("补齐·冷启动品牌门图标居中（§2.11）", () => {
  it("品牌门图标绝对居中不参与整组居中", () => {
    const app = src("App.tsx");
    expect(app).not.toContain('bootGate: { flex: 1, backgroundColor: darkTokens.bg, alignItems: "center", justifyContent: "center", gap: 18 }');
    expect(around(app, "bootGate:", 400)).toContain("absolute");
  });
});

describe("补齐·搜索首轮覆盖调度（§2.13）", () => {
  it("list腿帽收紧clamp下限2500上限3000且不超过有效预算", () => {
    expect(typeof D.searchListCapMs).toBe("function");
    expect(D.searchListCapMs(6000)).toBe(3000);
    expect(D.searchListCapMs(4000)).toBe(2500);
    expect(D.searchListCapMs(1000)).toBe(1000);
  });
  it("封顶内自动续查：有未查且预算够则续，预算不足不续", () => {
    expect(typeof D.shouldAutoContinueSearch).toBe("function");
    expect(D.shouldAutoContinueSearch({ uncheckedCount: 4, remainMs: 6000, checkedCount: 3 })).toBe(true);
    expect(D.shouldAutoContinueSearch({ uncheckedCount: 4, remainMs: 1000, checkedCount: 3 })).toBe(false);
    expect(D.shouldAutoContinueSearch({ uncheckedCount: 0, remainMs: 6000, checkedCount: 10 })).toBe(false);
  });
  it("App接入自动续查与新腿帽（旧clamp 3000-4000删除）", () => {
    const app = src("App.tsx");
    expect(app).toContain("shouldAutoContinueSearch");
    expect(app).not.toContain("Math.min(4000, Math.max(3000, effective - 1500))");
  });
  it("键盘避让：搜索层有键盘高度处理", () => {
    expect(src("App.tsx")).toMatch(/KeyboardAvoidingView|keyboardDidShow|keyboardWillShow/);
  });
  it("结果卡副行删N个源技术文案", () => {
    expect(src("App.tsx")).not.toContain("srcCount");
  });
});

describe("补齐·分类骨架/内部提示/聚合去重（§2.12）", () => {
  it("无缓存切签骨架格testID", () => {
    expect(src("App.tsx")).toContain("category-skeleton");
  });
  it("删categoryNoProxyHint内部提示渲染", () => {
    expect(src("App.tsx")).not.toContain('t("categoryNoProxyHint")');
  });
  it("聚合去重键身份优先：同片名年份不同id同键", () => {
    const a = A.aggregateDedupeKey({ vod_id: 11, vod_name: "香港剧A", vod_year: "2026" });
    const b = A.aggregateDedupeKey({ vod_id: 99, vod_name: "香港剧A", vod_year: "2026" });
    expect(a).toBe(b);
  });
  it("聚合去重键异年同名不误杀", () => {
    const a = A.aggregateDedupeKey({ vod_id: 11, vod_name: "长征", vod_year: "2025" });
    const b = A.aggregateDedupeKey({ vod_id: 11, vod_name: "长征", vod_year: "2026" });
    expect(a).not.toBe(b);
  });
});

describe("补齐·详情头图/BelowSection同构/选集置灰（§2.3/2.4/2.5）", () => {
  it("头图左置海报testID+2:3完整不裁", () => {
    const d = src("src/Detail.tsx");
    expect(d).toContain("detail-header-poster");
    expect(d).toMatch(/aspectRatio:\s*2\s*\/\s*3/);
  });
  it("BelowSection分区顺序简介→源卡→选集→相关", () => {
    const b = src("src/BelowSection.tsx");
    const idx = ["below-intro", "below-source", "below-episodes", "below-related"].map((x) => b.indexOf(x));
    for (const i of idx) expect(i).toBeGreaterThanOrEqual(0);
    expect(idx).toEqual([...idx].sort((x, y) => x - y));
  });
  it("BelowSection含追剧/分享钮（播放后不消失）", () => {
    const b = src("src/BelowSection.tsx");
    expect(b).toContain("below-watchlist");
    expect(b).toContain("below-share");
  });
  it("未更新集置灰不可点/未知集数不误禁", () => {
    expect(typeof M.episodeCellDisabled).toBe("function");
    expect(M.episodeCellDisabled(7, 6)).toBe(true);
    expect(M.episodeCellDisabled(6, 6)).toBe(false);
    expect(M.episodeCellDisabled(1, 0)).toBe(false);
  });
  it("选集区头只写选集不重复集数文案", () => {
    const b = fs.existsSync(path.join(root, "src/BelowSection.tsx")) ? src("src/BelowSection.tsx") : "";
    expect(around(b, "below-episodes", 800)).not.toContain("episodeStatusText");
  });
});

describe("补齐·失败页Player同构/返回不禁用（§2.1/§6.1）", () => {
  it("Player错误层同构双钮（复用或同testID）", () => {
    const p = src("src/Player.tsx");
    expect(p.includes("playback-failure-switch") || p.includes("PlaybackFailureActions")).toBe(true);
  });
  it("失败页返回钮不禁用", () => {
    const s = src("src/PlaybackFailure.tsx");
    expect(s).not.toMatch(/playback-failure-back[^>]*disabled/);
    expect(around(s, "playback-failure-retry", 1200)).not.toContain("disabled={true}");
  });
});

describe("补齐·豆瓣横滚评分（拍板⑧）", () => {
  it("豆瓣行横向滚动且带评分", () => {
    const seg = around(src("App.tsx"), "douban-row", 1200);
    expect(seg).toContain("horizontal");
    expect(seg).toContain("rating");
  });
});

describe("补齐·播放器顶栏三件/抽屉入口（§2.14）", () => {
  it("投屏/画面比例/锁屏只在更多抽屉不在常驻栏", () => {
    const p = src("src/Player.tsx");
    const drawer = around(p, "player-more-drawer", 1500);
    expect(drawer).toMatch(/cast|投屏/);
    expect(p).not.toContain("player-ctl-cast");
    expect(p).not.toContain("player-ctl-lock");
    expect(p).not.toContain("player-ctl-aspect");
  });
  it("顶栏无问号假控件", () => {
    expect(src("src/Player.tsx")).not.toContain('name="help-circle"');
  });
});

describe("补齐·追剧UI层（§2.15）", () => {
  it("有更新置顶组内最近观看倒序不改入参", () => {
    expect(typeof D.sortWatchlistForDisplay).toBe("function");
    const items = [
      { id: "a", hasUpdate: false, watchedAt: 300 },
      { id: "b", hasUpdate: true, watchedAt: 100 },
      { id: "c", hasUpdate: true, watchedAt: 200 },
      { id: "d", hasUpdate: false },
    ];
    const copy = JSON.parse(JSON.stringify(items));
    expect(D.sortWatchlistForDisplay(items).map((i: any) => i.id)).toEqual(["c", "b", "a", "d"]);
    expect(items).toEqual(copy);
  });
  it("底栏角标数=有新集部数", () => {
    expect(typeof D.watchlistUpdateCount).toBe("function");
    expect(D.watchlistUpdateCount([{ hasUpdate: true }, { hasUpdate: false }, { hasUpdate: true }])).toBe(2);
    expect(D.watchlistUpdateCount([])).toBe(0);
    expect(D.watchlistUpdateCount(null)).toBe(0);
  });
  it("Hub进页主动查集+查集转圈+副行走watchlistSubtitle", () => {
    const hub = src("src/Hub.tsx");
    expect(hub.includes("checkWatchlistEpisodes") || hub.includes("onCheckWatchlist")).toBe(true);
    expect(hub).toContain("watchlist-check-spinner");
    expect(hub).toContain("watchlistSubtitle");
  });
  it("无更新不打角标（删追剧中双角标）", () => {
    expect(src("src/Hub.tsx")).not.toContain("badgeFollowing");
  });
  it("追剧钮两态文案键齐全且取消可撤销", () => {
    const all = src("src/Detail.tsx") + src("src/BelowSection.tsx") + src("App.tsx");
    expect(all).toContain("undoAction");
    expect(src("src/i18n.ts")).toContain("addedWatchlist");
  });
  it("不申请推送权限不引通知库", () => {
    const all = src("App.tsx") + src("src/Hub.tsx") + src("app.json");
    expect(all).not.toContain("expo-notifications");
    expect(all).not.toContain("requestPermissionsAsync");
  });
});
