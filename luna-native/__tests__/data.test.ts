import { describe, expect, it } from "@jest/globals";
import {
  extractVideoSources,
  getDataSource,
  mapCmsVod,
  parseCmsPlayUrl,
  parseImportJson,
  parseM3u,
  srtToVtt,
} from "../src/data";

describe("parseCmsPlayUrl", () => {
  it("解析 名字$地址 以 # 分隔的多集", () => {
    const eps = parseCmsPlayUrl("第1集$https://a.com/1.m3u8#第2集$https://a.com/2.m3u8");
    expect(eps).toEqual([
      { name: "第1集", url: "https://a.com/1.m3u8" },
      { name: "第2集", url: "https://a.com/2.m3u8" },
    ]);
  });

  it("裸 URL 按单集处理", () => {
    const eps = parseCmsPlayUrl("https://a.com/only.m3u8");
    expect(eps).toEqual([{ name: "第1集", url: "https://a.com/only.m3u8" }]);
  });

  it("只取第一组线路（$$$ 分隔）", () => {
    const eps = parseCmsPlayUrl("第1集$https://a.com/1.m3u8$$$第1集$https://b.com/1.m3u8");
    expect(eps).toHaveLength(1);
    expect(eps[0].url).toBe("https://a.com/1.m3u8");
  });

  it("空输入回空数组", () => {
    expect(parseCmsPlayUrl("")).toEqual([]);
  });
});

describe("parseM3u", () => {
  it("解析频道列表（tvg 属性 + 频道名 + 地址）", () => {
    const text = [
      "#EXTM3U",
      '#EXTINF:-1 tvg-id="cctv1" tvg-logo="https://a.com/l.png" group-title="央视",CCTV-1',
      "https://a.com/cctv1.m3u8",
      '#EXTINF:-1 group-title="卫视",湖南卫视',
      "https://a.com/hn.m3u8",
    ].join("\n");
    const chans = parseM3u(text);
    expect(chans).toHaveLength(2);
    expect(chans[0]).toEqual({ name: "CCTV-1", url: "https://a.com/cctv1.m3u8", tvgId: "cctv1", logo: "https://a.com/l.png", group: "央视" });
    expect(chans[1].group).toBe("卫视");
  });

  it("单路媒体清单（分片行）返回空数组", () => {
    const text = ["#EXTM3U", "#EXT-X-TARGETDURATION:10", "#EXTINF:10,", "seg1.ts", "#EXTINF:10,", "seg2.ts"].join("\n");
    expect(parseM3u(text)).toEqual([]);
  });
});

describe("extractVideoSources", () => {
  it("Luna 数组格式", () => {
    const out = extractVideoSources([{ name: "源A", api: "https://a.com/api", enabled: true }]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ name: "源A", api: "https://a.com/api", enabled: true });
  });

  it("TVBox api_site 字典格式", () => {
    const out = extractVideoSources({ api_site: { k1: { name: "源B", api: "https://b.com/api" } } });
    expect(out).toHaveLength(1);
    expect(out[0].name).toBe("源B");
  });

  it("外部配置格式：顶层 sources 是视频源，live.sources 不混入", () => {
    const out = extractVideoSources({
      sources: [{ name: "视频源", apiUrl: "https://v.com/api" }],
      live: { sources: [{ name: "直播源", url: "https://l.com/list.m3u" }] },
    });
    expect(out).toHaveLength(1);
    expect(out[0].api).toBe("https://v.com/api");
  });

  it("纯地址数组 + 无 scheme 补 https", () => {
    const out = extractVideoSources(["c.com/api"]);
    expect(out).toHaveLength(1);
    expect(out[0].api).toBe("https://c.com/api");
  });
});

describe("mapCmsVod", () => {
  it("映射 CMS vod 字段（含裸 URL 集数解析）", () => {
    const item = mapCmsVod(
      {
        vod_id: 123,
        vod_name: "测试片",
        vod_pic: "http://a.com/p.jpg",
        type_name: "电影",
        vod_score: 8.5,
        vod_year: 2024,
        vod_remarks: "更新至3集",
        vod_blurb: "<p>简介</p>",
        vod_class: "科幻,动作",
        vod_actor: "张三,李四",
        vod_play_url: "https://a.com/1.m3u8",
        vod_hits: 999,
      },
      "源A",
      "https://a.com/api",
    );
    expect(item.id).toBe("cms-123");
    expect(item.poster).toBe("http://a.com/p.jpg"); // 第四批 validPosterUrl 保 http 不升级
    expect(item.rating).toBe("8.5");
    expect(item.genre).toEqual(["科幻", "动作"]);
    expect(item.cast).toEqual(["张三", "李四"]);
    expect(item.episodes).toBe(1);
    expect(item.videoUrl).toBe("https://a.com/1.m3u8");
    expect(item.cmsSourceName).toBe("源A");
  });
});

describe("srtToVtt", () => {
  it("标准 SRT 转 VTT（逗号改点、去序号）", () => {
    const vtt = srtToVtt("1\n00:00:01,000 --> 00:00:04,000\n你好\n\n2\n00:00:05,500 --> 00:00:07,000\n世界\n");
    expect(vtt.startsWith("WEBVTT")).toBe(true);
    expect(vtt).toContain("00:00:01.000 --> 00:00:04.000");
    expect(vtt).toContain("你好");
    expect(vtt).toContain("00:00:05.500 --> 00:00:07.000");
  });

  it("BOM + 坐标后缀容错", () => {
    const vtt = srtToVtt("﻿1\n00:00:01,000 --> 00:00:04,000 X1:10 X2:600\n带坐标\n");
    expect(vtt).toContain("00:00:01.000 --> 00:00:04.000");
    expect(vtt).not.toContain("X1:10");
    expect(vtt).toContain("带坐标");
  });

  it("无有效 cue 返回空串", () => {
    expect(srtToVtt("这不是字幕")).toBe("");
    expect(srtToVtt("")).toBe("");
  });
});

describe("getDataSource", () => {
  const src = (id: string, extra: any = {}) => ({ id, name: id, api: `https://${id}.com/api`, enabled: true, ...extra });
  it("默认源优先", () => {
    expect(getDataSource([src("a"), src("b", { isDefault: true })], true, false)?.id).toBe("b");
  });
  it("无默认时取第一个启用源", () => {
    expect(getDataSource([src("a", { enabled: false }), src("b")], true, false)?.id).toBe("b");
  });
  it("成人过滤开时排除成人源", () => {
    expect(getDataSource([src("a", { isAdult: true }), src("b")], true, false)?.id).toBe("b");
    expect(getDataSource([src("a", { isAdult: true })], false, false)?.id).toBe("a");
  });
  it("无可用源返回 null", () => {
    expect(getDataSource([], true, false)).toBeNull();
  });
});

describe("parseImportJson", () => {
  it("去 BOM 后解析", () => {
    expect(parseImportJson("﻿{\"a\":1}")).toEqual({ a: 1 });
  });
});

import { checkStreamAlive, firstEpisodeUrl } from "../src/probe";

describe("getDataSource 跳过测试源", () => {
  const src = (id: string, name: string, extra: any = {}) => ({ id, name, api: `https://${id}.com/api`, enabled: true, ...extra });
  it("无默认时跳过名字带「测试」的源", () => {
    expect(getDataSource([src("cf", "CF测试源"), src("bf", "暴风资源")], true, false)?.id).toBe("bf");
  });
  it("只有测试源时仍取测试源", () => {
    expect(getDataSource([src("cf", "CF测试源")], true, false)?.id).toBe("cf");
  });
  it("测试源被标默认时 https 常规源优先（CR-20261219：测试源不作有效默认）", () => {
    expect(getDataSource([src("cf", "CF测试源", { isDefault: true }), src("bf", "暴风资源")], true, false)?.id).toBe("bf");
    // 等价覆盖：无常规源时测试默认仍可取（不丢弃），有效 https 默认仍优先于常规源
    expect(getDataSource([src("cf", "CF测试源", { isDefault: true })], true, false)?.id).toBe("cf");
    expect(getDataSource([src("bf", "暴风资源"), src("hy", "虎牙资源", { isDefault: true })], true, false)?.id).toBe("hy");
  });
});

describe("流层探活", () => {
  it("firstEpisodeUrl 取第一组第 1 集地址", () => {
    expect(firstEpisodeUrl("第1集$https://a.com/1.m3u8#第2集$https://a.com/2.m3u8$$$第1集$https://b.com/1.m3u8")).toBe("https://a.com/1.m3u8");
    expect(firstEpisodeUrl("")).toBe("");
  });
  it("m3u8 200 且含 #EXTM3U 才算活", async () => {
    (globalThis as any).fetch = async () => ({ status: 200, text: async () => "#EXTM3U\n#EXTINF:10,\nseg.ts" });
    await expect(checkStreamAlive("https://a.com/1.m3u8")).resolves.toBe(true);
    (globalThis as any).fetch = async () => ({ status: 404, text: async () => "not found" });
    await expect(checkStreamAlive("https://a.com/1.m3u8")).resolves.toBe(false);
    (globalThis as any).fetch = async () => ({ status: 200, text: async () => "<html>404</html>" });
    await expect(checkStreamAlive("https://a.com/1.m3u8")).resolves.toBe(false);
  });
});

describe("流层深探（分片可达）", () => {
  it("播放列表活但首分片 404 → 不算活", async () => {
    (globalThis as any).fetch = async (u: string) =>
      String(u).endsWith(".m3u8")
        ? { status: 200, text: async () => "#EXTM3U\n#EXTINF:10,\nseg1.ts" }
        : { status: 404, text: async () => "" };
    await expect(checkStreamAlive("https://a.com/v/1.m3u8")).resolves.toBe(false);
  });
  it("master → 子清单 → 分片全通才算活（相对地址解析）", async () => {
    (globalThis as any).fetch = async (u: string) => {
      const url = String(u);
      if (url.endsWith("/master.m3u8")) return { status: 200, text: async () => "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\n720p/index.m3u8" };
      if (url.endsWith("/720p/index.m3u8")) return { status: 200, text: async () => "#EXTM3U\n#EXTINF:10,\nseg1.ts" };
      if (url.endsWith("/720p/seg1.ts")) return { status: 206, text: async () => "\x47\x40\x00\x10segment" }; // CR-20261231 分片非空才算活
      return { status: 404, text: async () => "" };
    };
    await expect(checkStreamAlive("https://a.com/v/master.m3u8")).resolves.toBe(true);
  });
});
