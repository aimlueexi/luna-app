// QA 用例（测试先行，2026-12-23 主线包 5 问题·单元层，修前应红）
// 方案 ~/workspace/proactivity/2026-12-23-mainline-issues/architect-scheme.md
// 推荐方案契约（本文件）：
// ①a parseCmsPlayUrl 解析全部 $$$ 组，优先选 .m3u8 直链组（多组含
//    m3u8 取集数最多者、并列取第一组；混合组按 m3u8 集数计，纯 m3u8
//    组胜混合组）；全组无 m3u8 回落第一组；集数/集名以选中组为准。
//    probe.firstEpisodeUrl 与 parseCmsPlayUrl 共用同一选组（同输入
//    首集地址恒一致），探活不再测云播页。
// ①b 换源池预算 2000→8000：RESOLVE_POOL_BUDGET_MS=8000，auto/
//    auto-switch/switch-fastest/retry 池预算与 manual-source 当前源
//    预算均为 8000（方案 §3.2 manual 一并放宽）；600ms 对冲与 retry
//    当前源延长 8000 不变。hedge 不 abort 在途在 App 层用例锁。
// ⑤ mapCmsVod/enrichCmsVod/mapImportedVideo 的 episodeUrls/videoUrl/
//    episodes 全部以选中 m3u8 组为准（各入口共用此三处映射）。
// 异常：空/垃圾/裸 URL/空组/尾随分隔符/大小写 .M3U8/带 query 的
// m3u8/集名含 $ 均不回归、不抛错。
// 注：④提示行原型未确认，本批不落代码，用例在 App 层文件单独标注。
import { describe, expect, it } from "@jest/globals";
import { enrichCmsVod, mapCmsVod, mapImportedVideo, parseCmsPlayUrl } from "../src/data";
import { firstEpisodeUrl } from "../src/probe";
import { planResolve, RESOLVE_HEDGE_MS, RESOLVE_POOL_BUDGET_MS, RESOLVE_RETRY_BUDGET_MS } from "../src/playbackResolve";

const cloud = (host: string, n = 3) =>
  Array.from({ length: n }, (_, i) => `第${i + 1}集$https://${host}/play/ep${i + 1}`).join("#");
const m3u8 = (host: string, n = 3) =>
  Array.from({ length: n }, (_, i) => `第${i + 1}集$https://${host}/${i + 1}/index.m3u8`).join("#");
// 虎牙型：vod_play_from=hyyun$$$hym3u8，第一组云播页、第二组 m3u8
const DUAL = `${cloud("1080p.huyall.example.com")}$$$${m3u8("cdn.huya.example.com")}`;

describe("①a parseCmsPlayUrl 选 .m3u8 组", () => {
  it("双组云播$$$m3u8（虎牙型）：取 m3u8 组，集名/顺序保留", () => {
    const eps = parseCmsPlayUrl(DUAL);
    expect(eps).toHaveLength(3);
    expect(eps.map((e) => e.url)).toEqual([
      "https://cdn.huya.example.com/1/index.m3u8",
      "https://cdn.huya.example.com/2/index.m3u8",
      "https://cdn.huya.example.com/3/index.m3u8",
    ]);
    expect(eps.map((e) => e.name)).toEqual(["第1集", "第2集", "第3集"]);
    expect(eps.some((e) => e.url.includes("/play/"))).toBe(false);
  });

  it("反序 m3u8$$$云播：仍取 m3u8 组（不按位置取）", () => {
    const eps = parseCmsPlayUrl(`${m3u8("cdn.example.com", 2)}$$$${cloud("yun.example.com", 2)}`);
    expect(eps.map((e) => e.url)).toEqual([
      "https://cdn.example.com/1/index.m3u8",
      "https://cdn.example.com/2/index.m3u8",
    ]);
  });

  it("单组 m3u8（新浪/暴风型）：不变", () => {
    expect(parseCmsPlayUrl(m3u8("xl.example.com", 2)).map((e) => e.url)).toEqual([
      "https://xl.example.com/1/index.m3u8",
      "https://xl.example.com/2/index.m3u8",
    ]);
  });

  it("单组云播（无 m3u8）：回落该组，不丢集", () => {
    const eps = parseCmsPlayUrl(cloud("yun.example.com", 2));
    expect(eps.map((e) => e.url)).toEqual([
      "https://yun.example.com/play/ep1",
      "https://yun.example.com/play/ep2",
    ]);
  });

  it("多组全无 m3u8：回落第一组（旧口径）", () => {
    const eps = parseCmsPlayUrl(`${cloud("a.example.com", 2)}$$$${cloud("b.example.com", 3)}`);
    expect(eps).toHaveLength(2);
    expect(eps[0].url).toBe("https://a.example.com/play/ep1");
  });

  it("两组都含 m3u8：取集数最多组；并列取第一组", () => {
    const more = parseCmsPlayUrl(`${m3u8("a.example.com", 2)}$$$${m3u8("b.example.com", 4)}`);
    expect(more).toHaveLength(4);
    expect(more[0].url).toContain("b.example.com");
    const tie = parseCmsPlayUrl(`${m3u8("a.example.com", 2)}$$$${m3u8("b.example.com", 2)}`);
    expect(tie[0].url).toContain("a.example.com");
  });

  it("三组云播$$$云播$$$m3u8：取第三组", () => {
    const eps = parseCmsPlayUrl(`${cloud("a.example.com", 1)}$$$${cloud("b.example.com", 1)}$$$${m3u8("c.example.com", 1)}`);
    expect(eps.map((e) => e.url)).toEqual(["https://c.example.com/1/index.m3u8"]);
  });

  it("组集数不同：以选中 m3u8 组集数为准（云播 5 集、m3u8 2 集→2 集）", () => {
    const eps = parseCmsPlayUrl(`${cloud("yun.example.com", 5)}$$$${m3u8("cdn.example.com", 2)}`);
    expect(eps).toHaveLength(2);
  });

  it("m3u8 带 query / 大写 .M3U8 仍识别为直链组", () => {
    const q = parseCmsPlayUrl(
      `${cloud("yun.example.com", 1)}$$$第1集$https://cdn.example.com/1.m3u8?token=abc#第2集$https://cdn.example.com/2.M3U8`,
    );
    expect(q.map((e) => e.url)).toEqual([
      "https://cdn.example.com/1.m3u8?token=abc",
      "https://cdn.example.com/2.M3U8",
    ]);
  });

  it("混合组（首集云播+次集 m3u8）不胜纯 m3u8 组", () => {
    const mixed = "第1集$https://yun.example.com/play/ep1#第2集$https://cdn.example.com/2.m3u8";
    const eps = parseCmsPlayUrl(`${mixed}$$$${m3u8("pure.example.com", 2)}`);
    expect(eps[0].url).toBe("https://pure.example.com/1/index.m3u8");
  });

  it("异常输入不抛错：空串/垃圾/空组/尾随分隔符/裸 URL", () => {
    expect(parseCmsPlayUrl("")).toEqual([]);
    expect(parseCmsPlayUrl("不是地址")).toEqual([]);
    expect(parseCmsPlayUrl("$$$")).toEqual([]);
    expect(parseCmsPlayUrl(`${m3u8("cdn.example.com", 1)}$$$`)).toHaveLength(1);
    expect(parseCmsPlayUrl(`$$$${m3u8("cdn.example.com", 1)}`)[0].url).toContain("cdn.example.com");
    // 裸 URL 单组（无名字$前缀）旧口径不回归
    expect(parseCmsPlayUrl("https://cdn.example.com/only.m3u8")).toEqual([
      { name: "第1集", url: "https://cdn.example.com/only.m3u8" },
    ]);
    // 裸 URL 在第二组且为 m3u8、第一组云播：选第二组
    expect(parseCmsPlayUrl(`${cloud("yun.example.com", 1)}$$$https://cdn.example.com/only.m3u8`)[0].url)
      .toBe("https://cdn.example.com/only.m3u8");
  });

  it("集名含 $ 不误切（lastIndexOf 口径保留）", () => {
    const eps = parseCmsPlayUrl("第1集$特辑$https://cdn.example.com/1.m3u8");
    expect(eps).toEqual([{ name: "第1集$特辑", url: "https://cdn.example.com/1.m3u8" }]);
  });
});

describe("①a probe.firstEpisodeUrl 共用选组", () => {
  it("双组云播$$$m3u8：探活地址=m3u8 首集，不是云播页", () => {
    expect(firstEpisodeUrl(DUAL)).toBe("https://cdn.huya.example.com/1/index.m3u8");
  });

  it("与 parseCmsPlayUrl 首集恒一致（双组/反序/单组/无 m3u8/空）", () => {
    const samples = [
      DUAL,
      `${m3u8("cdn.example.com", 2)}$$$${cloud("yun.example.com", 2)}`,
      m3u8("xl.example.com", 2),
      cloud("yun.example.com", 2),
      `${cloud("a.example.com", 2)}$$$${cloud("b.example.com", 3)}`,
      "",
    ];
    for (const s of samples) {
      expect(firstEpisodeUrl(s)).toBe(parseCmsPlayUrl(s)[0]?.url || "");
    }
  });
});

describe("⑤ 映射层一致：episodeUrls/videoUrl/episodes 以 m3u8 组为准", () => {
  const vod = {
    vod_id: 701, vod_name: "妈妈发疯了", vod_pic: "https://img.example.com/p.jpg",
    type_name: "电影", vod_year: 2026, vod_play_from: "hyyun$$$hym3u8", vod_play_url: DUAL,
  };

  it("mapCmsVod（首页/分类/搜索列表条目）", () => {
    const it1 = mapCmsVod(vod, "虎牙", "https://cms-huya.example.com/api");
    expect(it1.episodeUrls).toEqual([
      "https://cdn.huya.example.com/1/index.m3u8",
      "https://cdn.huya.example.com/2/index.m3u8",
      "https://cdn.huya.example.com/3/index.m3u8",
    ]);
    expect(it1.videoUrl).toBe("https://cdn.huya.example.com/1/index.m3u8");
    expect(it1.episodes).toBe(3);
  });

  it("enrichCmsVod（详情/继续看/记录/追剧取详情后）", () => {
    const base = mapCmsVod({ ...vod, vod_play_url: "" }, "虎牙", "https://cms-huya.example.com/api");
    const enriched = enrichCmsVod(base, vod);
    expect(enriched.episodeUrls?.[1]).toBe("https://cdn.huya.example.com/2/index.m3u8");
    expect(enriched.videoUrl).toContain(".m3u8");
    expect(enriched.episodes).toBe(3);
  });

  it("mapImportedVideo（导入条目 vodPlayUrl 双组）", () => {
    const it1 = mapImportedVideo({ id: 701, title: "妈妈发疯了", vodPlayUrl: DUAL });
    expect(it1.episodeUrls?.[0]).toBe("https://cdn.huya.example.com/1/index.m3u8");
    expect(it1.videoUrl).toContain(".m3u8");
  });
});

describe("①b 换源池预算 8s（planResolve）", () => {
  it("常量：池预算 8000；对冲 600 与 retry 延长 8000 不变", () => {
    expect(RESOLVE_POOL_BUDGET_MS).toBe(8000);
    expect(RESOLVE_HEDGE_MS).toBe(600);
    expect(RESOLVE_RETRY_BUDGET_MS).toBe(8000);
  });

  it("auto-switch / switch-fastest：池预算 8000 立即启动", () => {
    for (const mode of ["auto-switch", "switch-fastest"] as const) {
      const p = planResolve({ mode, hasCurrent: true, currentKnownSlow: false, poolSize: 5 });
      expect(p.poolBudgetMs).toBe(8000);
      expect(p.poolDelayMs).toBe(0);
      expect(p.useCurrent).toBe(false);
    }
  });

  it("auto：当前源先行 600 对冲、池预算 8000；已知慢池立即启动", () => {
    const p = planResolve({ mode: "auto", hasCurrent: true, currentKnownSlow: false, poolSize: 5 });
    expect(p.poolDelayMs).toBe(600);
    expect(p.poolBudgetMs).toBe(8000);
    const slow = planResolve({ mode: "auto", hasCurrent: true, currentKnownSlow: true, poolSize: 5 });
    expect(slow.poolDelayMs).toBe(0);
    expect(slow.poolBudgetMs).toBe(8000);
  });

  it("retry：池预算 8000 + 当前源延长 8000（池无赢家等当前源）", () => {
    const p = planResolve({ mode: "retry", hasCurrent: true, currentKnownSlow: false, poolSize: 5 });
    expect(p.poolBudgetMs).toBe(8000);
    expect(p.currentBudgetMs).toBe(8000);
    expect(p.extendCurrent).toBe(true);
  });

  it("manual-source：单源两段串行同样进不了 2s，当前源预算 8000（方案 §3.2）", () => {
    const p = planResolve({ mode: "manual-source", hasCurrent: true, currentKnownSlow: false, poolSize: 0 });
    expect(p.currentBudgetMs).toBe(8000);
    expect(p.poolDelayMs).toBe(Infinity);
  });

  it("异常/边界：无当前源 auto 池 8000；无池 auto 当前源 8000 不误杀", () => {
    expect(planResolve({ mode: "auto", hasCurrent: false, currentKnownSlow: false, poolSize: 3 }).poolBudgetMs).toBe(8000);
    const noPool = planResolve({ mode: "auto", hasCurrent: true, currentKnownSlow: false, poolSize: 0 });
    expect(noPool.poolDelayMs).toBe(Infinity);
    expect(noPool.currentBudgetMs).toBe(8000);
  });
});
