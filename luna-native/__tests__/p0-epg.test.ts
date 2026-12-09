import { describe, expect, it } from "@jest/globals";
import { parseEpgXml } from "../src/data";

// P0-4.3/4.4：EPG XMLTV 解析单测（now 注入固定时刻，UTC）
const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);
const fmt = (ms: number) => {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())} +0000`;
};
const prog = (chan: string, startOffMin: number, stopOffMin: number, title: string) =>
  `<programme start="${fmt(NOW + startOffMin * 60000)}" stop="${fmt(NOW + stopOffMin * 60000)}" channel="${chan}"><title>${title}</title></programme>`;

describe("P0：EPG 解析 parseEpgXml", () => {
  it("P0-4.3 频道名映射、按开始排序、过滤已结束超 1 小时、实体解码", () => {
    const xml = `<?xml version="1.0"?><tv>
      <channel id="cctv1"><display-name>CCTV-1 综合</display-name></channel>
      <channel id="hunan"><display-name>湖南卫视</display-name></channel>
      ${prog("hunan", 60, 120, "晚间新闻")}
      ${prog("cctv1", -30, 30, "新闻 &amp; 天气")}
      ${prog("cctv1", -180, -120, "早已结束")}
      ${prog("unknown", 10, 40, "无频道映射")}
    </tv>`;
    const list = parseEpgXml(xml, NOW);
    expect(list.map((p) => p.title)).toEqual(["新闻 & 天气", "无频道映射", "晚间新闻"]);
    expect(list[0].channel).toBe("CCTV-1 综合");
    expect(list[1].channel).toBe("unknown");
    expect(list[2].channel).toBe("湖南卫视");
    expect(list[0].start).toBe(NOW - 30 * 60000);
    expect(list[0].stop).toBe(NOW + 30 * 60000);
  });

  it("P0-4.4 畸形 XML / 空输入 / 缺字段不崩，回空或跳过坏条目", () => {
    expect(parseEpgXml("", NOW)).toEqual([]);
    expect(parseEpgXml("not xml at all", NOW)).toEqual([]);
    expect(parseEpgXml(null as any, NOW)).toEqual([]);
    expect(parseEpgXml(undefined as any, NOW)).toEqual([]);
    const broken = `<tv><channel id="a"><display-name>A台</display-name>
      <programme channel="a"><title>缺时间</title></programme>
      <programme start="garbage" stop="garbage" channel="a"><title>坏时间</title></programme>
      ${prog("a", 5, 35, "正常节目")}
      <programme start="${fmt(NOW)}" channel="a"><title>缺 stop</title></programme>
    </tv>`;
    const list = parseEpgXml(broken, NOW);
    expect(list.map((p) => p.title)).toContain("正常节目");
    expect(list.map((p) => p.title)).not.toContain("缺时间");
    expect(list.map((p) => p.title)).not.toContain("坏时间");
  });
});
