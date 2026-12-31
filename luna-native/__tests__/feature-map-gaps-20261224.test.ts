import { describe, expect, it, jest } from "@jest/globals";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);
import {
  aggregateDedupeKey,
  aggregateHasMore,
  childrenOf,
  isParentClass,
  takeAggregatePage,
  type AggregateState,
} from "../src/categoryAggregate";
import {
  cleanHtmlText,
  decodeHtmlEntities,
  ensureDefaultSource,
  hasWatchlistUpdate,
  imageHeaders,
  isHttpUrl,
  qualityTierHeight,
  sanitizeCmsList,
  sourceFailureReason,
  watchlistUpdateEpisode,
} from "../src/data";
import { catLabel, ruleTypeLabel, tagLabel } from "../src/i18n";
import { yearCompatible } from "../src/playbackResolve";
import { parseNetworkProxy, serializeNetworkProxy } from "../src/storage";

const cls = (type_id: string, type_pid: string, type_name = type_id) => ({ type_id, type_pid, type_name });

describe("2.2 父签聚合 childrenOf/isParentClass 异常与边界", () => {
  it("空分类表/未知父签回空数组，不抛错", () => {
    expect(childrenOf([], "1")).toEqual([]);
    expect(childrenOf([cls("2", "9")], "1")).toEqual([]);
    expect(isParentClass([], "1")).toBe(false);
  });

  it("递归子签广度优先保层级序，父签自身不入列", () => {
    const classes = [cls("1", "0", "电影"), cls("6", "1", "动作片"), cls("7", "1", "喜剧片"), cls("60", "6", "动作子签")];
    expect(childrenOf(classes, "1").map((c) => c.type_id)).toEqual(["6", "7", "60"]);
    expect(isParentClass(classes, "1")).toBe(true);
    expect(isParentClass(classes, "7")).toBe(false);
  });

  it("深度上限 3：第 4 层子签不入列", () => {
    const classes = [cls("2", "1"), cls("3", "2"), cls("4", "3"), cls("5", "4")];
    expect(childrenOf(classes, "1").map((c) => c.type_id)).toEqual(["2", "3", "4"]);
  });

  it("环形/自指 pid 不死循环、不重复入列", () => {
    const cyclic = [cls("a", "b"), cls("b", "a"), cls("c", "c")];
    expect(childrenOf(cyclic, "a").map((c) => c.type_id)).toEqual(["b"]);
    expect(childrenOf(cyclic, "c")).toEqual([]);
  });

  it("数字型 id/pid 与字符串父签互认", () => {
    const classes = [{ type_id: 6, type_pid: 1, type_name: "动作片" }] as any;
    const out = childrenOf(classes, "1");
    expect(out).toHaveLength(1);
    expect(out[0]).toBe(classes[0]);
  });
});

describe("2.2 父签聚合去重键与虚拟分页边界", () => {
  // 第二批身份键优先：片名归一+年份，同片不同 id 合并（香港剧重复卡），
  // 异年同名不误杀，片名缺失回落 vod_id。App shownKeys 与
  // takeAggregatePage 均经 aggregateDedupeKey 建键，生产自洽；
  // 下方预置字面键同步为新格式 "name:甲|"。 
  it("去重键：片名+年份优先，同片异 id 同键、异年异键，缺片名回 id", () => {
    expect(aggregateDedupeKey({ vod_id: 9, vod_name: "甲", vod_year: 2024 })).toBe("name:甲|2024");
    expect(aggregateDedupeKey({ vod_id: 99, vod_name: "甲", vod_year: 2024 }))
      .toBe(aggregateDedupeKey({ vod_id: 9, vod_name: "甲", vod_year: 2024 }));
    expect(aggregateDedupeKey({ vod_id: 9, vod_name: "甲", vod_year: 2023 }))
      .not.toBe(aggregateDedupeKey({ vod_id: 9, vod_name: "甲", vod_year: 2024 }));
    expect(aggregateDedupeKey({ vod_id: 9, vod_name: "乙" })).not.toBe(aggregateDedupeKey({ vod_id: 9, vod_name: "甲" }));
    expect(aggregateDedupeKey({ vod_id: 0, vod_name: "甲", vod_year: 2024 })).toBe("name:甲|2024");
    expect(aggregateDedupeKey({ vod_id: 9, vod_name: "" })).toBe("id:9");
    // 无片名无 id 返回空串：空键在 takeAggregatePage 绕过去重，
    // 防所有无名无 id 条目误合并为一条（整改轮3口径）
    expect(aggregateDedupeKey(null)).toBe("");
    expect(aggregateDedupeKey({})).toBe("");
  });

  const makeState = (over: Partial<AggregateState> = {}): AggregateState => ({
    api: "https://a.com/api",
    parentId: "1",
    parentName: "电影",
    cursors: [],
    shownKeys: new Set<string>(),
    parentItems: [],
    ...over,
  });
  const vod = (id: number, name: string) => ({ vod_id: id, vod_name: name });

  it("takeAggregatePage：父签直挂先行、子签轮转、跨子签重复只上屏一次", () => {
    const state = makeState({
      parentItems: [vod(1, "直挂")],
      cursors: [
        { typeId: "6", nextPg: 2, exhausted: false, buffer: [vod(2, "甲"), vod(3, "乙")] },
        { typeId: "7", nextPg: 2, exhausted: false, buffer: [vod(2, "甲"), vod(4, "丙")] },
      ],
    });
    expect(takeAggregatePage(state, 4).map((v) => v.vod_name)).toEqual(["直挂", "甲", "丙", "乙"]);
    expect(takeAggregatePage(state, 4)).toEqual([]);
  });

  it("takeAggregatePage：count=0 不取不耗 buffer；已 shown 的条目被跳过", () => {
    const state = makeState({
      shownKeys: new Set(["name:甲|"]),
      cursors: [{ typeId: "6", nextPg: 2, exhausted: true, buffer: [vod(2, "甲"), vod(3, "乙")] }],
    });
    expect(takeAggregatePage(state, 0)).toEqual([]);
    expect(state.cursors[0].buffer).toHaveLength(2);
    expect(takeAggregatePage(state, 5).map((v) => v.vod_name)).toEqual(["乙"]);
  });

  it("aggregateHasMore：全耗尽且 buffer 空才为 false", () => {
    expect(aggregateHasMore(makeState())).toBe(false);
    expect(aggregateHasMore(makeState({ parentItems: [vod(1, "甲")] }))).toBe(true);
    expect(aggregateHasMore(makeState({ cursors: [{ typeId: "6", nextPg: 2, exhausted: false, buffer: [] }] }))).toBe(true);
    expect(aggregateHasMore(makeState({ cursors: [{ typeId: "6", nextPg: 2, exhausted: true, buffer: [] }] }))).toBe(false);
    expect(aggregateHasMore(makeState({ cursors: [{ typeId: "6", nextPg: 2, exhausted: true, buffer: [vod(1, "甲")] }] }))).toBe(true);
  });
});

describe("4.2 豆瓣点卡年份兼容 yearCompatible 边界", () => {
  it("双方已知且不同才排除，同名异年不误进详情", () => {
    expect(yearCompatible(2024, 2024)).toBe(true);
    expect(yearCompatible(2024, 2023)).toBe(false);
    expect(yearCompatible("2024", 2024)).toBe(true);
  });

  it("任一未知（空/0/null/undefined）放行，不误杀无年份源站条目", () => {
    expect(yearCompatible("", 2024)).toBe(true);
    expect(yearCompatible(2024, 0)).toBe(true);
    expect(yearCompatible(null, undefined)).toBe(true);
    expect(yearCompatible(" 2024 ", "2024")).toBe(true);
  });
});

describe("6.2 追剧更新集数派生边界", () => {
  it("watchlistUpdateEpisode：解析第 N 集，无匹配/无条目回 0", () => {
    const pool = [{ id: "a", currentUpdate: "更新至第12集" }, { id: "b", currentUpdate: "全24集" }, null];
    expect(watchlistUpdateEpisode("a", pool)).toBe(12);
    expect(watchlistUpdateEpisode("b", pool)).toBe(0);
    expect(watchlistUpdateEpisode("missing", pool)).toBe(0);
    expect(watchlistUpdateEpisode("a", null as any)).toBe(0);
    expect(watchlistUpdateEpisode("a", [{ id: "a" }])).toBe(0);
  });

  it("hasWatchlistUpdate：严格大于才算更新，相等/无历史不亮角标", () => {
    const pool = [{ id: "a", currentUpdate: "更新至第12集" }];
    expect(hasWatchlistUpdate("a", [{ id: "a", currentEpisode: 11 }], pool)).toBe(true);
    expect(hasWatchlistUpdate("a", [{ id: "a", currentEpisode: 12 }], pool)).toBe(false);
    expect(hasWatchlistUpdate("a", [], pool)).toBe(false);
    expect(hasWatchlistUpdate("a", null as any, pool)).toBe(false);
  });
});

describe("8.3 默认源归一 ensureDefaultSource 异常", () => {
  const src = (id: string, extra: any = {}) => ({ id, name: id, api: `https://${id}.com/api`, enabled: true, ...extra });

  it("空列表/非数组回 false 不抛错", () => {
    expect(ensureDefaultSource([])).toBe(false);
    expect(ensureDefaultSource(null as any)).toBe(false);
  });

  it("多个默认只保留第一个有效默认，其余 flag 清除", () => {
    const list = [src("a", { isDefault: true }), src("b", { isDefault: true })];
    expect(ensureDefaultSource(list)).toBe(true);
    expect(list.map((s) => !!s.isDefault)).toEqual([true, false]);
    expect(ensureDefaultSource(list)).toBe(false);
  });

  it("无效默认（http/停用/成人/测试源）被清并补首个可为默认的源", () => {
    const list = [
      { id: "h", name: "h", api: "http://h.com/api", enabled: true, isDefault: true },
      src("b"),
    ];
    expect(ensureDefaultSource(list)).toBe(true);
    expect(list.map((s) => !!s.isDefault)).toEqual([false, true]);
    // 停用：https 但 enabled=false
    const disabled = [src("d", { enabled: false, isDefault: true }), src("b")];
    expect(ensureDefaultSource(disabled)).toBe(true);
    expect(disabled.map((s) => !!s.isDefault)).toEqual([false, true]);
    // 成人：https 启用但 isAdult
    const adult = [src("a", { isAdult: true, isDefault: true }), src("b")];
    expect(ensureDefaultSource(adult)).toBe(true);
    expect(adult.map((s) => !!s.isDefault)).toEqual([false, true]);
    // 测试源：名称含「测试」（isTestSource 口径）
    const testSrc = [src("t", { name: "测试源", isDefault: true }), src("b")];
    expect(ensureDefaultSource(testSrc)).toBe(true);
    expect(testSrc.map((s) => !!s.isDefault)).toEqual([false, true]);
  });

  it("normalizeInvalid=false 保留手动无效默认，不被无关导入静默改掉", () => {
    const list = [src("a", { isAdult: true, isDefault: true }), src("b")];
    expect(ensureDefaultSource(list, false)).toBe(false);
    expect(list.map((s) => !!s.isDefault)).toEqual([true, false]);
  });

  it("无任何可为默认的源时清 flag 且不硬塞默认", () => {
    const list = [{ id: "h", name: "h", api: "http://h.com/api", enabled: true, isDefault: true }];
    expect(ensureDefaultSource(list)).toBe(true);
    expect(list[0].isDefault).toBe(false);
  });
});

describe("2.1/3.1 源站失败分类与列表净化异常", () => {
  it("sourceFailureReason：空/超时/HTTP/连接四分", () => {
    expect(sourceFailureReason(null)).toBe("暂无数据");
    expect(sourceFailureReason(undefined)).toBe("暂无数据");
    expect(sourceFailureReason(Object.assign(new Error("x"), { name: "AbortError" }))).toBe("超时");
    expect(sourceFailureReason(new Error("request timeout"))).toBe("超时");
    expect(sourceFailureReason(new Error("HTTP 503"))).toBe("HTTP 503");
    expect(sourceFailureReason(new Error("Network request failed"))).toBe("连接失败");
    expect(sourceFailureReason({})).toBe("连接失败");
  });

  it("sanitizeCmsList：非数组回空，畸形条目过滤，只留有片名的对象", () => {
    expect(sanitizeCmsList(null)).toEqual([]);
    expect(sanitizeCmsList({ list: [] })).toEqual([]);
    expect(sanitizeCmsList("junk")).toEqual([]);
    const out = sanitizeCmsList([null, "x", 1, [], {}, { vod_name: "  " }, { vod_name: 123 }, { vod_name: "甲" }]);
    expect(out).toEqual([{ vod_name: "甲" }]);
  });
});

describe("4.1 详情简介 HTML 清洗异常", () => {
  it("decodeHtmlEntities：命名/十进制/十六进制实体与非法码点", () => {
    expect(decodeHtmlEntities("a&nbsp;b &quot;c&quot; &amp; &lt;d&gt;")).toBe('a b "c" & <d>');
    expect(decodeHtmlEntities("&#65;&#x42;")).toBe("AB");
    expect(decodeHtmlEntities("&#999999999;")).toBe("");
    expect(decodeHtmlEntities("")).toBe("");
    expect(decodeHtmlEntities(null as any)).toBe("");
  });

  it("cleanHtmlText：去标签、解实体、压空白；纯标签回空串", () => {
    expect(cleanHtmlText("<p>你&nbsp;好</p>  <b>世界</b>")).toBe("你 好 世界");
    expect(cleanHtmlText("<p></p>")).toBe("");
    expect(cleanHtmlText("")).toBe("");
  });
});

describe("3.3 海报 Referer imageHeaders 边界", () => {
  it("豆瓣图床（含子域）带豆瓣 Referer，仿冒后缀域名不享受", () => {
    expect(imageHeaders("https://img1.doubanio.com/p.jpg")).toEqual({ Referer: "https://movie.douban.com/" });
    expect(imageHeaders("https://doubanio.com.evil.com/p.jpg")).toEqual({ Referer: "https://doubanio.com.evil.com/" });
  });

  it("非豆瓣优先源站 origin，源地址非法回落海报 origin，垃圾地址回 undefined", () => {
    expect(imageHeaders("https://cdn.com/p.jpg", "https://src.com/api")).toEqual({ Referer: "https://src.com/" });
    expect(imageHeaders("https://cdn.com/p.jpg", "not a url")).toEqual({ Referer: "https://cdn.com/" });
    expect(imageHeaders("")).toBeUndefined();
    expect(imageHeaders("垃圾")).toBeUndefined();
  });
});

describe("8.2 代理存取 parse/serializeNetworkProxy 异常", () => {
  it("往返一致；auth 只认严格 true；ts 非正数归 0", () => {
    const raw = serializeNetworkProxy({ general: "https://p.com", hls: "", auth: true, ts: 5 });
    expect(parseNetworkProxy(raw)).toEqual({ general: "https://p.com", hls: "", auth: true, ts: 5 });
    expect(parseNetworkProxy(serializeNetworkProxy({ general: "", hls: "", auth: "yes" as any }))).toEqual({
      general: "",
      hls: "",
      auth: false,
      ts: 0,
    });
    // ts 负数/字符串/NaN 一律归 0（parse 与 serialize 两侧）
    expect(parseNetworkProxy(JSON.stringify({ general: "https://p.com", hls: "", ts: -5 }))?.ts).toBe(0);
    expect(parseNetworkProxy(JSON.stringify({ general: "https://p.com", hls: "", ts: "5" }))?.ts).toBe(0);
    expect(parseNetworkProxy(JSON.stringify({ general: "https://p.com", hls: "", ts: NaN }))?.ts).toBe(0);
    expect(parseNetworkProxy(serializeNetworkProxy({ general: "", hls: "", auth: false, ts: -1 }))?.ts).toBe(0);
    expect(parseNetworkProxy(serializeNetworkProxy({ general: "", hls: "", auth: false, ts: "5" as any }))?.ts).toBe(0);
    expect(parseNetworkProxy(serializeNetworkProxy({ general: "", hls: "", auth: false, ts: NaN }))?.ts).toBe(0);
  });

  it("坏 JSON/非对象/字段全非字符串回 null；单字段缺失补空串", () => {
    expect(parseNetworkProxy(null)).toBeNull();
    expect(parseNetworkProxy("")).toBeNull();
    expect(parseNetworkProxy("{bad json")).toBeNull();
    expect(parseNetworkProxy("[1,2]")).toBeNull();
    expect(parseNetworkProxy(JSON.stringify({ general: 1, hls: 2 }))).toBeNull();
    expect(parseNetworkProxy(JSON.stringify({ general: "https://p.com" }))).toEqual({
      general: "https://p.com",
      hls: "",
      auth: false,
      ts: 0,
    });
  });

  it("旧版平铺对象（无 v/ts）兼容读", () => {
    expect(parseNetworkProxy(JSON.stringify({ general: "https://p.com", hls: "https://h.com", auth: true }))).toEqual({
      general: "https://p.com",
      hls: "https://h.com",
      auth: true,
      ts: 0,
    });
  });
});

describe("8.1 设置语言标签与画质/URL 校验边界", () => {
  it("catLabel/tagLabel/ruleTypeLabel：已知值翻译，未知值原样透传不显 key", () => {
    expect(catLabel("en", "全部")).toBe("All");
    expect(catLabel("zh-CN", "全部")).toBe("全部");
    expect(catLabel("en", "动作片")).toBe("动作片");
    expect(tagLabel("en", "热门")).toBe("Hot");
    expect(tagLabel("en", "不存在的标签")).toBe("不存在的标签");
    expect(ruleTypeLabel("en", "域名")).toBe("Domain");
    expect(ruleTypeLabel("en", "URL 规则")).toBe("URL Rule");
    expect(ruleTypeLabel("en", "关键词")).toBe("Keyword");
    expect(ruleTypeLabel("zh-CN", "域名")).toBe("域名");
    expect(ruleTypeLabel("en", "不存在的类型")).toBe("不存在的类型");
  });

  it("qualityTierHeight：非法/小写存量值回 AUTO 高度 0，不误落 360P", () => {
    expect(qualityTierHeight("1080P")).toBe(1080);
    expect(qualityTierHeight("720P")).toBe(720);
    expect(qualityTierHeight("480P")).toBe(480);
    expect(qualityTierHeight("360P")).toBe(360);
    expect(qualityTierHeight("AUTO")).toBe(0);
    expect(qualityTierHeight("720p")).toBe(0);
    expect(qualityTierHeight(null)).toBe(0);
    expect(qualityTierHeight(720)).toBe(0);
  });

  it("isHttpUrl：只认 http(s) 无空白地址，非字符串回 false", () => {
    expect(isHttpUrl("https://a.com/api")).toBe(true);
    expect(isHttpUrl(" http://a.com/api ")).toBe(true);
    expect(isHttpUrl("ftp://a.com")).toBe(false);
    expect(isHttpUrl("https://a .com")).toBe(false);
    expect(isHttpUrl("a.com/api")).toBe(false);
    expect(isHttpUrl(null)).toBe(false);
    expect(isHttpUrl(123)).toBe(false);
  });
});
