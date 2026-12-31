// QA 基线（阶段3，搜索相关性，2026-12-12 真机录屏）：
// 现象：搜不到时出现无关结果——部分源忽略 wd 参数、返回最新列表
//   （total=1000 形态），App 未做相关性过滤，无关片名整列上屏。
// QA 约定（Developer 按此实现）：
//   相关 = 规范化后片名包含查询词（去空格标点、去季数后缀的口径与
//   豆瓣匹配 normalizeTitle 一致），或演员/导演名包含查询词
//   （搜索框承诺可搜演员/导演，标题过滤不得误杀演员命中）。
//   不相关条目在搜索合并与豆瓣回落复用两处都不得上屏；
//   全部不相关时走「没有找到匹配结果」空态，不得误报「视频源暂时不可用」
//   （源是活的，只是返回无关数据）；豆瓣点卡无精确/包含命中时回落
//   搜索页同样只显空态，不落无关结果。正常命中（精确/包含/季数后缀/
//   演员）必须保留。
// 旧断言冲突预告（基线变更、非降标准，Developer 同步）：
//   search.test.tsx 查询「片」期望「独一无二/另一部」上屏——两名均不含
//   「片」，新基线下应被过滤，该例 mock 数据或断言需改相关标题；
//   fix-345 4.3 回落期望「相关片」上屏——与豆瓣标题无关，新基线下
//   应为空态。两处都是旧的无过滤行为被当基线。
// 性能：防抖注入 0、条件等待、无真实长等待；5 例共 5 次 App 渲染。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App, { __setSearchDebounceMsForTest } from "../App";
import { installFetch, jsonRes, makeFetchMock } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const vod = (id: number, name: string, extra: any = {}) => ({
  vod_id: id, vod_name: name, vod_pic: "https://img.example.com/p.jpg", type_name: "电视剧", vod_year: 2026, // 第四批带海报隔离 ac=list 回落，相关性意图不变
  vod_hits: 10, vod_play_url: "第1集$https://a.com/1.m3u8", ...extra,
});

// 每例自设 wd 返回；其余请求给空/首页片，避免干扰
let wdRule: (u: string) => any = () => jsonRes({ list: [] });
let doubanTitle: string | null = null;
const mockFetch = makeFetchMock(async (u) => {
  if (u.includes("wd=")) return wdRule(u);
  if (u.includes("search_subjects"))
    return jsonRes({ subjects: doubanTitle ? [{ id: "d1", title: doubanTitle, cover: "", url: "https://movie.douban.com/subject/1" }] : [] });
  if (u.includes("ac=list") || u.includes("ac=videolist")) return jsonRes({ list: [vod(901, "首页片")], class: [] });
  return jsonRes({ subjects: [] });
});

beforeEach(async () => {
  __setSearchDebounceMsForTest(0);
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem(
    "luna-video-sources",
    JSON.stringify([
      { id: "s1", name: "源一", api: "https://cms1.example.com/api", enabled: true, isDefault: true },
      { id: "s2", name: "源二", api: "https://cms2.example.com/api", enabled: true },
    ]),
  );
  wdRule = () => jsonRes({ list: [] });
  doubanTitle = null;
  installFetch(mockFetch);
});

afterEach(async () => {
  __setSearchDebounceMsForTest(500);
  await act(async () => { cleanup(); });
});

const openSearchAndType = async (u: any, q: string) => {
  await fireEvent.press(u.getByLabelText("搜索"));
  const input = u.getByLabelText("搜索片名、演员或热播剧...");
  await fireEvent.changeText(input, q);
};

describe("搜索相关性：源忽略 wd 返回无关列表须过滤", () => {
  it("R1 混合返回：相关保留、无关过滤（忽略 wd 的源不污染结果）", async () => {
    wdRule = (u) =>
      u.includes("cms1")
        ? jsonRes({ list: [vod(1, "我的有罪之人")] })
        : // 源二忽略 wd，返回最新列表形态的无关条目
          jsonRes({ total: 1000, list: [vod(2, "爱情来了2026"), vod(3, "反转爽文")] });
    const u = await render(<App />);
    await openSearchAndType(u, "我的有罪之人");
    await waitFor(() => u.getByText("我的有罪之人"), { timeout: 4000 });
    expect(u.queryByText("爱情来了2026")).toBeNull();
    expect(u.queryByText("反转爽文")).toBeNull();
  });

  it("R2 全部无关：显「没有找到匹配结果」，不误报源不可用", async () => {
    wdRule = () => jsonRes({ total: 1000, list: [vod(2, "爱情来了2026"), vod(3, "反转爽文")] });
    const u = await render(<App />);
    await openSearchAndType(u, "我的有罪之人");
    await waitFor(() => u.getByText("没有找到匹配结果"), { timeout: 4000 });
    expect(u.queryByText("爱情来了2026")).toBeNull();
    expect(u.queryByText("视频源暂时不可用")).toBeNull();
  });

  it("R3 正常命中保留：包含/季数后缀/演员命中不被误杀", async () => {
    wdRule = (u) =>
      u.includes("cms1")
        ? jsonRes({ list: [vod(1, "长征大会师"), vod(2, "长征 第一季")] })
        : jsonRes({ list: [vod(3, "某部剧", { vod_actor: "长征,演员乙" }), vod(4, "爱情来了2026")] });
    const u = await render(<App />);
    await openSearchAndType(u, "长征");
    await waitFor(() => u.getByText("长征大会师"), { timeout: 4000 });
    u.getByText("长征 第一季");
    u.getByText("某部剧"); // 演员名命中，标题不含查询词也须保留
    expect(u.queryByText("爱情来了2026")).toBeNull();
  });

  it("R4 豆瓣点卡无命中：回落搜索不落无关结果，只显空态", async () => {
    doubanTitle = "我的有罪之人";
    wdRule = () => jsonRes({ total: 1000, list: [vod(2, "爱情来了2026"), vod(3, "反转爽文")] });
    const u = await render(<App />);
    await waitFor(() => u.getByText("我的有罪之人"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("我的有罪之人"));
    // 回落搜索页（输入框带标题）且显空态，无关条目不上屏
    await waitFor(() => u.getByDisplayValue("我的有罪之人"), { timeout: 6000 });
    await waitFor(() => u.getByText("没有找到匹配结果"), { timeout: 4000 });
    expect(u.queryByText("爱情来了2026")).toBeNull();
    expect(u.queryByText("反转爽文")).toBeNull();
    expect(u.queryByTestId("douban-open-loading")).toBeNull();
  });

  it("R5 豆瓣点卡正常命中保留：精确命中直达详情（回归基线）", async () => {
    doubanTitle = "我的有罪之人";
    wdRule = (u) =>
      u.includes("cms1")
        ? jsonRes({ total: 1000, list: [vod(2, "爱情来了2026")] }) // 忽略 wd 的源先回无关
        : jsonRes({ list: [vod(1, "我的有罪之人")] });
    const u = await render(<App />);
    await waitFor(() => u.getByText("我的有罪之人"), { timeout: 6000 });
    await fireEvent.press(u.getByLabelText("我的有罪之人"));
    await waitFor(() => u.getByText("立即播放"), { timeout: 6000 });
    expect(u.queryByText("爱情来了2026")).toBeNull();
  });

  it("R6 异常：纯标点查询不放行无关列表", async () => {
    wdRule = () => jsonRes({ total: 1000, list: [vod(2, "爱情来了2026")] });
    const u = await render(<App />);
    await openSearchAndType(u, "！！！");
    await waitFor(() => u.getByText("没有找到匹配结果"), { timeout: 4000 });
    expect(u.queryByText("爱情来了2026")).toBeNull();
  });

  it("R7 异常：别名/多词演员+片名/第9位演员命中保留", async () => {
    wdRule = (u) =>
      u.includes("cms1")
        ? jsonRes({ list: [vod(1, "某剧", { vod_sub: "别名片" }), vod(2, "长征大会师", { vod_actor: "演员甲" })] })
        : jsonRes({ list: [vod(3, "群像剧", { vod_actor: "一,二,三,四,五,六,七,八,目标演员" })] });
    const u = await render(<App />);
    await openSearchAndType(u, "别名片");
    await waitFor(() => u.getByText("某剧"), { timeout: 4000 });
    const input = u.getByLabelText("搜索片名、演员或热播剧...");
    await fireEvent.changeText(input, "演员甲 长征");
    await waitFor(() => u.getByText("长征大会师"), { timeout: 4000 });
    await fireEvent.changeText(input, "目标演员");
    await waitFor(() => u.getByText("群像剧"), { timeout: 4000 });
  });

  it("R9 长查询双向包含：查询比片名长（带年份/后缀）仍保留，无关仍过滤", async () => {
    wdRule = (u) =>
      u.includes("cms1")
        ? jsonRes({ list: [vod(1, "我的有罪之人"), vod(2, "爱情来了2026")] })
        : jsonRes({ list: [vod(3, "反转爽文")] });
    const u = await render(<App />);
    await openSearchAndType(u, "我的有罪之人2026");
    await waitFor(() => u.getByText("我的有罪之人"), { timeout: 4000 });
    expect(u.queryByText("爱情来了2026")).toBeNull();
    expect(u.queryByText("反转爽文")).toBeNull();
  });

  it("R10 异常：反向包含字段长度须≥2，单字片名不被长查询误放行", async () => {
    wdRule = () => jsonRes({ list: [vod(1, "爱"), vod(2, "深秋")] });
    const u = await render(<App />);
    await openSearchAndType(u, "爱在深秋");
    await waitFor(() => u.getByText("深秋"), { timeout: 4000 });
    expect(u.queryByText("爱")).toBeNull();
  });

  it("R11 长查询双向包含：演员字段被查询包含也保留", async () => {
    wdRule = () =>
      jsonRes({ list: [vod(1, "某部剧", { vod_actor: "目标演员" }), vod(2, "爱情来了2026")] });
    const u = await render(<App />);
    await openSearchAndType(u, "目标演员主演的剧");
    await waitFor(() => u.getByText("某部剧"), { timeout: 4000 });
    expect(u.queryByText("爱情来了2026")).toBeNull();
  });

  it("R8 异常：规范化去重（空格/标点变体同片只显一张）", async () => {
    wdRule = (u) =>
      u.includes("cms1")
        ? jsonRes({ list: [vod(1, "我的有罪之人")] })
        : jsonRes({ list: [vod(2, "我的 有罪之人")] });
    const u = await render(<App />);
    await openSearchAndType(u, "我的有罪之人");
    await waitFor(() => u.getByText("我的有罪之人"), { timeout: 4000 });
    expect(u.queryByText("我的 有罪之人")).toBeNull();
  });
});
