// QA 用例先行（2026-12-26，审查新 Low，只改测试不改业务代码，
// 修前红）：负耗时 probeCostMs 只查有限不查非负——streamMs/ms
// 为负（时钟回拨/数据损坏）时负 cost 恒胜一切有限候选（选源/
// 池排序/门控全被污染），Detail 摘要显「最快 -100ms」，资源
// 抽屉直显 pr.ms 负值「-123ms」。
// 契约（同 L3 非有限先例）：负耗时视为无效——streamMs 负以
// ms 兜底，ms 负（或双负）cost=Infinity 不胜有限候选；0 是
// 合法耗时（非负边界）照常参与比较与显示；streamMs 合法时
// ms 负不污染。抽屉 ms 负不显，新鲜非负照显。
// 性能/CI：纯函数 + 组件级渲染，无真实等待/网络。
import { cleanup, render } from "@testing-library/react-native";
import { afterEach, describe, expect, it } from "@jest/globals";
import { DetailPage } from "../src/Detail";
import { fastestOtherSource, probeCostMs } from "../src/probe";
import { SourcesSheetBody } from "../src/SourcesSheet";
import { tr, trf } from "../src/i18n";

const api = (n: number) => `https://s${n}.example.com/api`;
const src = (n: number, extra: any = {}) => ({ id: `s${n}`, name: `源${n}`, api: api(n), enabled: true, ...extra });
const t = (k: string) => tr("zh-CN" as any, k);
const tf = (k: string, v: any) => trf("zh-CN" as any, k, v);

afterEach(async () => {
  await cleanup();
});

// ================= NEG1 probeCostMs 负值兜底（纯函数） =================
describe("NEG1 probeCostMs负耗时兜底", () => {
  it("NEG1a streamMs负以ms兜底（不取负值、不钳0）", () => {
    expect(probeCostMs({ status: "ok", ms: 500, streamMs: -1 } as any)).toBe(500);
    expect(probeCostMs({ status: "ok", ms: 5000, streamMs: -9999 } as any)).toBe(5000);
  });

  it("NEG1b ms负/双负cost为Infinity不胜有限候选", () => {
    expect(probeCostMs({ status: "ok", ms: -1 } as any)).toBe(Number.POSITIVE_INFINITY);
    expect(probeCostMs({ status: "ok", ms: -9999 } as any)).toBe(Number.POSITIVE_INFINITY);
    // streamMs 非有限落到 ms 兜底时，负 ms 同样无效
    expect(probeCostMs({ status: "ok", ms: -500, streamMs: NaN } as any)).toBe(Number.POSITIVE_INFINITY);
    expect(probeCostMs({ status: "ok", ms: -200, streamMs: -100 } as any)).toBe(Number.POSITIVE_INFINITY);
  });

  it("NEG1c 0为合法耗时，streamMs合法时ms负不污染", () => {
    expect(probeCostMs({ status: "ok", ms: 500, streamMs: 0 } as any)).toBe(0);
    expect(probeCostMs({ status: "ok", ms: 0 } as any)).toBe(0);
    expect(probeCostMs({ status: "ok", ms: -9999, streamMs: 100 } as any)).toBe(100);
    expect(probeCostMs(null)).toBe(Number.POSITIVE_INFINITY);
    expect(probeCostMs(undefined)).toBe(Number.POSITIVE_INFINITY);
  });
});

// ================= NEG2 选源负 cost 不恒胜 =================
describe("NEG2 fastestOtherSource负cost不恒胜", () => {
  const S = (id: string) => ({ id, name: `源${id}`, api: `https://cms-${id}.example.com/api`, enabled: true });
  const pick = (probes: any) => {
    const sources = [S("cur"), S("a"), S("b")];
    return fastestOtherSource(probes, sources as any, sources[0].api)?.src.id;
  };

  it("NEG2a streamMs大负值兜底ms后不胜流快者", () => {
    const now = Date.now();
    // a streamMs=-9999/ms=5000 兜底 cost=5000，b streamMs=800 胜
    // （现行负 cost 恒胜 a，红）
    expect(
      pick({
        a: { status: "ok", ms: 5000, streamMs: -9999, probedAt: now },
        b: { status: "ok", ms: 4000, streamMs: 800, probedAt: now },
      }),
    ).toBe("b");
    // a streamMs=-1/ms=500 兜底 cost=500 仍胜 b=800（兜底而非排除/钳0）
    expect(
      pick({
        a: { status: "ok", ms: 500, streamMs: -1, probedAt: now },
        b: { status: "ok", ms: 4000, streamMs: 800, probedAt: now },
      }),
    ).toBe("a");
  });

  it("NEG2b ms负/双负不胜有限候选，0照常胜", () => {
    const now = Date.now();
    expect(
      pick({
        a: { status: "ok", ms: -9999, probedAt: now },
        b: { status: "ok", ms: 4000, streamMs: 800, probedAt: now },
      }),
    ).toBe("b");
    expect(
      pick({
        a: { status: "ok", ms: -200, streamMs: -100, probedAt: now },
        b: { status: "ok", ms: 4000, streamMs: 800, probedAt: now },
      }),
    ).toBe("b");
    expect(
      pick({
        a: { status: "ok", ms: 500, streamMs: 0, probedAt: now },
        b: { status: "ok", ms: 4000, streamMs: 800, probedAt: now },
      }),
    ).toBe("a");
  });
});

// ================= NEG3 Detail 摘要不显负最快 =================
describe("NEG3 Detail摘要负耗时兜底不显负", () => {
  const renderDetail = async (probes: any) => {
    const sources = [src(1), src(2), src(3), src(4)];
    const item: any = {
      id: "cms-601", cmsId: "601", title: "摘要测试剧", poster: "",
      category: "电视剧", year: "2024", episodes: 3,
      cmsSourceApi: sources[0].api, cmsSourceName: sources[0].name,
    };
    // M1 命中证据夹具：ok 探活须带 hit（标题/年份/集数），无证据不计摘要
    probes = Object.fromEntries(Object.entries(probes).map(([id, pr]: any) => [id,
      pr && pr.status === "ok" && !pr.hit
        ? { ...pr, hit: { title: item.title, year: item.year, episodes: item.episodes, episodeUrls: ["https://a.com/1.m3u8", "https://a.com/2.m3u8", "https://a.com/3.m3u8"] } }
        : pr]));
    return render(
      <DetailPage
        {...({
          item, loading: false, lang: "zh-CN", t, tf,
          histEntry: null, myWatchlist: [], onToggleWatchlist: () => {},
          videoSources: sources, adultFilter: true, hideAdultSource: false,
          probes, probe: () => {}, related: [], onClose: () => {},
          onPlay: () => {}, onCastSearch: () => {}, onSwitchSource: () => {},
          onOpenRelated: () => {},
        } as any)}
      />,
    );
  };

  it("NEG3a streamMs负兜底ms，摘要最快为有限正值", async () => {
    const u = await renderDetail({
      s2: { status: "ok", ms: 4000, streamMs: -100, probedAt: Date.now() },
      s3: { status: "ok", ms: 2000, streamMs: 900, probedAt: Date.now() },
    });
    expect(u.queryByText("2 个源 · 最快 900ms")).toBeTruthy();
    expect(u.queryByText(/最快 -\d+ms/)).toBeNull();
  });

  it("NEG3b ms负不计最快，摘要取有限候选", async () => {
    const u = await renderDetail({
      s2: { status: "ok", ms: -100, probedAt: Date.now() },
      s3: { status: "ok", ms: 2000, streamMs: 900, probedAt: Date.now() },
    });
    expect(u.queryByText("2 个源 · 最快 900ms")).toBeTruthy();
    expect(u.queryByText(/最快 -\d+ms/)).toBeNull();
  });

  it("NEG3c 双负无有限最快不显摘要，0照常显最快0ms", async () => {
    const u = await renderDetail({
      s2: { status: "ok", ms: -200, streamMs: -100, probedAt: Date.now() },
      s3: { status: "ok", ms: -300, probedAt: Date.now() },
    });
    expect(u.queryByText(/最快/)).toBeNull();
    expect(u.queryByText(/-\d+ms/)).toBeNull();
    await cleanup();
    const u2 = await renderDetail({
      s2: { status: "ok", ms: 500, streamMs: 0, probedAt: Date.now() },
      s3: { status: "ok", ms: 2000, streamMs: 900, probedAt: Date.now() },
    });
    expect(u2.queryByText("2 个源 · 最快 0ms")).toBeTruthy();
  });
});

// ================= NEG4 抽屉不显负 ms =================
describe("NEG4 资源抽屉不显负ms", () => {
  it("NEG4a ok/fail负ms不显（streamMs合法亦然），新鲜非负含0照显", async () => {
    const sources = [src(1), src(2), src(3), src(4), src(5)];
    const u = await render(
      <SourcesSheetBody
        {...({
          cur: { cmsSourceApi: sources[0].api },
          videoSources: sources,
          adultFilter: true,
          hideAdultSource: false,
          probes: {
            // ms 负但 streamMs 合法：抽屉显的是总 ms，仍不得显负
            s2: { status: "ok", ms: -123, streamMs: 100, probedAt: Date.now(), episodes: 3 },
            s3: { status: "ok", ms: 456, streamMs: 456, probedAt: Date.now(), episodes: 3 },
            s4: { status: "ok", ms: 0, streamMs: 0, probedAt: Date.now(), episodes: 3 },
            s5: { status: "fail", ms: -789, probedAt: Date.now() },
          },
          onRetest: () => {},
          onPick: () => {},
          t,
          tf,
        } as any)}
      />,
    );
    expect(u.queryByText("-123ms")).toBeNull();
    expect(u.queryByText("-789ms")).toBeNull();
    expect(u.queryByText(/-\d+ms/)).toBeNull();
    expect(u.queryByText("456ms")).toBeTruthy();
    expect(u.queryByText("0ms")).toBeTruthy();
  });
});
