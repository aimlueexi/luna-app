// QA 用例（2026-12-23 审查 Low2 集号错位，修前应红）
// 契约口径（QA 自定，合理性依据）：
// 集号 = 选中播放组内的原始位置（1-based），是跨源续播/历史
// currentEpisode/播放器 selectedEpisode 的共同坐标系，全仓恒以
// episodeUrls[ep-1] 取址。混合组过滤云播集时若压缩数组，后续集
// 整体前移：源A纯 m3u8 看第2集，切到源B混合组（第1集云播被滤）
// 后 ep=2 会播到第3集——错位。故过滤只清地址、留空位：
// ① parseCmsPlayUrl 混合组返回与原组等长数组，云播集 url=""、
//    集名保留，m3u8 集位置不变；episodes=原组集数（集表含空位集，
//    点空位集走既有「无播放地址」提示/换源，不拿相邻集冒充）。
// ② 跨源续播 ep=N 只认 episodeUrls[N-1]：空位即该集在该源不可播
//    （换源池 hasTargetEpisodeUrl 同口径判负、继续找其他源），
//    不得因压缩把第 N+1 集当第 N 集播。
// ③ videoUrl / probe.firstEpisodeUrl = 首个可播集地址（首集空位
//    时取第2集），探活/单片回落不因空位变空。
// ④ 空位经 mapImportedVideo / sanitizeWatchHistory 往返不压缩
//    （导入/历史水合后索引仍对齐；分拣注：原 boundVideoItem 往返
//    属 perf100x 组B 有界净化，主线不含该函数，改走基线水合路径）；
//    纯 m3u8 组、全云播回落组行为不变。
// ④（提示行）不落，本文件不碰。
import { describe, expect, it, jest } from "@jest/globals";
jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);
import {
  enrichCmsVod, mapCmsVod, mapImportedVideo, parseCmsPlayUrl,
} from "../src/data";
import { sanitizeWatchHistory } from "../src/storage";
import { firstEpisodeUrl } from "../src/probe";

const M3U8 = (n: number) => `https://cdn.example.com/${n}/index.m3u8`;
const CLOUD = (n: number) => `https://yun.example.com/play/ep${n}`;
// 首集云播 + 2/3 集 m3u8（审查 L1 同型混合组）
const MIXED_HEAD = `第1集$${CLOUD(1)}#第2集$${M3U8(2)}#第3集$${M3U8(3)}`;
// 中间云播
const MIXED_MID = `第1集$${M3U8(1)}#第2集$${CLOUD(2)}#第3集$${M3U8(3)}`;
// 尾集云播
const MIXED_TAIL = `第1集$${M3U8(1)}#第2集$${M3U8(2)}#第3集$${CLOUD(3)}`;

describe("Low2 混合组过滤留空位，集号不错位", () => {
  it("首集云播：等长返回，[0]空位集名保留，2/3集位置不变", () => {
    expect(parseCmsPlayUrl(MIXED_HEAD)).toEqual([
      { name: "第1集", url: "" },
      { name: "第2集", url: M3U8(2) },
      { name: "第3集", url: M3U8(3) },
    ]);
  });

  it("中间云播：第3集仍在索引2，不前移到第2集位置", () => {
    const eps = parseCmsPlayUrl(MIXED_MID);
    expect(eps.map((e) => e.url)).toEqual([M3U8(1), "", M3U8(3)]);
    expect(eps.map((e) => e.name)).toEqual(["第1集", "第2集", "第3集"]);
  });

  it("尾集云播：尾空位保留，集数不缩水", () => {
    expect(parseCmsPlayUrl(MIXED_TAIL).map((e) => e.url)).toEqual([M3U8(1), M3U8(2), ""]);
  });

  it("混合组胜纯 m3u8 小组时同样留空位", () => {
    const raw = `${MIXED_HEAD}$$$第1集$https://pure.example.com/1/index.m3u8`;
    expect(parseCmsPlayUrl(raw).map((e) => e.url)).toEqual(["", M3U8(2), M3U8(3)]);
  });

  it("保护基线：纯 m3u8 组与全云播回落组不变", () => {
    expect(parseCmsPlayUrl(`第1集$${M3U8(1)}#第2集$${M3U8(2)}`).map((e) => e.url))
      .toEqual([M3U8(1), M3U8(2)]);
    expect(parseCmsPlayUrl(`第1集$${CLOUD(1)}#第2集$${CLOUD(2)}`).map((e) => e.url))
      .toEqual([CLOUD(1), CLOUD(2)]);
  });
});

describe("Low2 跨源续播 ep 索引对齐", () => {
  const itemB = () => mapCmsVod(
    { vod_id: 702, vod_name: "片", vod_year: 2024, vod_play_url: MIXED_HEAD },
    "源B", "https://cms-b.example.com/api",
  );

  it("mapCmsVod：episodes=原集数，episodeUrls[ep-1] 恒为第 ep 集", () => {
    const item = itemB();
    expect(item.episodes).toBe(3);
    expect(item.episodeUrls).toEqual(["", M3U8(2), M3U8(3)]);
    expect(item.episodeNames).toEqual(["第1集", "第2集", "第3集"]);
    // 源A看到第2集切源B续播：ep=2 取址必须是第2集而非第3集
    expect(item.episodeUrls[2 - 1]).toBe(M3U8(2));
    // ep=1 在源B不可播（空位），不得拿第2集冒充
    expect(item.episodeUrls[1 - 1]).toBe("");
  });

  it("videoUrl/firstEpisodeUrl=首个可播集，首集空位不变空", () => {
    expect(itemB().videoUrl).toBe(M3U8(2));
    expect(firstEpisodeUrl(MIXED_HEAD)).toBe(M3U8(2));
    expect(firstEpisodeUrl(MIXED_MID)).toBe(M3U8(1));
  });

  it("enrichCmsVod 详情回填同口径", () => {
    const item = enrichCmsVod(
      { id: "cms-702", title: "片", cmsSourceApi: "https://cms-b.example.com/api" },
      { vod_id: 702, vod_name: "片", vod_play_url: MIXED_MID },
    );
    expect(item.episodes).toBe(3);
    expect(item.episodeUrls).toEqual([M3U8(1), "", M3U8(3)]);
    expect(item.videoUrl).toBe(M3U8(1));
  });

  it("sanitizeWatchHistory 往返不压缩空位，episodes 不被空位清缩", () => {
    const out = sanitizeWatchHistory([{
      id: "cms-702", title: "片", episodes: 3,
      episodeUrls: ["", M3U8(2), M3U8(3)],
      episodeNames: ["第1集", "第2集", "第3集"],
    }]);
    expect(out).toHaveLength(1);
    expect(out[0].episodeUrls).toEqual(["", M3U8(2), M3U8(3)]);
    expect(out[0].episodeNames).toEqual(["第1集", "第2集", "第3集"]);
    expect(out[0].episodes).toBe(3);
  });

  it("mapImportedVideo：vodPlayUrl 混合组与直带空位数组均不压缩", () => {
    const a = mapImportedVideo({ id: 702, title: "片", vodPlayUrl: MIXED_HEAD });
    expect(a.episodeUrls).toEqual(["", M3U8(2), M3U8(3)]);
    expect(a.episodes).toBe(3);
    expect(a.videoUrl).toBe(M3U8(2));
    const b = mapImportedVideo({
      id: 703, title: "片", episodes: 3,
      episodeUrls: [M3U8(1), "", M3U8(3)],
      episodeNames: ["第1集", "第2集", "第3集"],
    });
    expect(b.episodeUrls).toEqual([M3U8(1), "", M3U8(3)]);
    expect(b.episodeNames).toEqual(["第1集", "第2集", "第3集"]);
    expect(b.episodes).toBe(3);
  });
});
