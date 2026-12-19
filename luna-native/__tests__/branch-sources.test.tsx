// 分支覆盖补齐 1+2+3：Sources/DataConfig 组件级交互、applyImportedConfig 映射变体、
// files.ts 单测、App 启动归一（种子数据）。新增用例只走组件级/纯逻辑快路径，
// App 仅 2 项种子渲染。断言具体状态/Toast/落盘，不凑数。
import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Share } from "react-native";
import * as DocumentPicker from "expo-document-picker";
import { readAsStringAsync } from "expo-file-system/legacy";
import App from "../App";
import { Harness } from "./harness";
import { makeCtx } from "./ctx-fixture";
import { installFetch, makeFetchMock, textRes } from "./mock-fetch";
import { pickTextFile } from "../src/files";
import { LiveSourcePage, TvboxPage, VideoSourcePage } from "../src/Sources";
import { DataPage, applyImportedConfig, buildExportJson } from "../src/DataConfig";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);
jest.mock("expo-document-picker", () => ({ getDocumentAsync: jest.fn() }));
jest.mock("expo-file-system/legacy", () => ({ readAsStringAsync: jest.fn() }));

const picker = DocumentPicker.getDocumentAsync as any;
const reader = readAsStringAsync as any;
const realFetch = (globalThis as any).fetch;

beforeEach(async () => {
  await AsyncStorage.clear();
  picker.mockReset();
  reader.mockReset();
});
afterEach(() => {
  jest.restoreAllMocks();
  (globalThis as any).fetch = realFetch;
});

const LONG_API = "https://very-long-host.example.com/api.php/provide/vod/from/long/path";

// ---------------------------------------------------------------- files.ts
describe("pickTextFile", () => {
  it("取消/无 assets/空 assets 均返回 null，不读文件", async () => {
    picker.mockResolvedValueOnce({ canceled: true, assets: [{ uri: "file:///a.json" }] });
    await expect(pickTextFile()).resolves.toBeNull();
    picker.mockResolvedValueOnce({ canceled: false, assets: null });
    await expect(pickTextFile()).resolves.toBeNull();
    picker.mockResolvedValueOnce({ canceled: false, assets: [] });
    await expect(pickTextFile(["text/plain"])).resolves.toBeNull();
    expect(reader).not.toHaveBeenCalled();
    expect(picker).toHaveBeenLastCalledWith({ type: ["text/plain"], copyToCacheDirectory: true });
  });

  it("选中文件读回文本；默认类型三件套；读取失败抛错", async () => {
    picker.mockResolvedValue({ canceled: false, assets: [{ uri: "file:///cfg.json" }] });
    reader.mockResolvedValueOnce('{"version":2}');
    await expect(pickTextFile()).resolves.toBe('{"version":2}');
    expect(picker).toHaveBeenCalledWith({
      type: ["application/json", "text/plain", "*/*"],
      copyToCacheDirectory: true,
    });
    expect(reader).toHaveBeenCalledWith("file:///cfg.json");
    reader.mockRejectedValueOnce(new Error("read denied"));
    await expect(pickTextFile()).rejects.toThrow("read denied");
  });
});

// ------------------------------------------------------- VideoSourcePage
describe("VideoSourcePage 交互分支", () => {
  it("徽标/展开 URL/设默认/启停/编辑保存/新增默认互斥/删除取消与确认/导出成败", async () => {
    const share = jest.spyOn(Share, "share").mockResolvedValue({ action: "sharedAction" } as any);
    const ui = await render(
      <Harness
        initial={{
          videoSources: [
            { id: "v1", name: "甲源", api: LONG_API, detailUrl: "https://detail.example.com/x", enabled: true, isDefault: true, isAdult: true },
            { id: "v2", name: "乙源", api: "https://b.com/api", enabled: false },
          ],
        }}
      >
        {(ctx) => <VideoSourcePage ctx={ctx} />}
      </Harness>,
    );
    ui.getByText("默认");
    ui.getByText("成人");
    // 长 URL 展开/收起
    await fireEvent.press(ui.getByLabelText(LONG_API));
    ui.getByText(LONG_API);
    await fireEvent.press(ui.getByLabelText(LONG_API));
    // 设乙源为默认
    await fireEvent.press(ui.getAllByLabelText("设为默认")[1]);
    ui.getByText("已设为默认源");
    // 启停乙源
    await fireEvent(ui.getByLabelText("启用 乙源"), "valueChange", true);
    // 编辑甲源：改名 + 关成人 + 设默认
    await fireEvent.press(ui.getAllByLabelText("编辑视频源")[0]);
    await fireEvent.changeText(ui.getByLabelText("源名称"), "甲源改");
    await fireEvent.press(ui.getAllByLabelText("成人源").at(-1)!);
    await fireEvent.press(ui.getAllByLabelText("设为默认源").at(-1)!);
    await fireEvent.press(ui.getByLabelText("保存"));
    ui.getByText("视频源已更新");
    ui.getByText("甲源改");
    expect(ui.queryByText("成人")).toBeNull();
    // 新增丙源并设默认（旧默认被清）
    await fireEvent.press(ui.getByLabelText("添加视频源"));
    await fireEvent.changeText(ui.getByLabelText("源名称"), "丙源");
    await fireEvent.changeText(ui.getByLabelText("API 地址"), "https://c.com/api");
    await fireEvent.press(ui.getAllByLabelText("设为默认源").at(-1)!);
    await fireEvent.press(ui.getByLabelText("保存"));
    ui.getByText("视频源已添加");
    expect(ui.getAllByText("默认")).toHaveLength(1);
    // 删除：先取消保留，再确认删除
    await fireEvent.press(ui.getAllByLabelText("删除视频源")[2]);
    await fireEvent.press(ui.getByLabelText("取消"));
    ui.getByText("丙源");
    await fireEvent.press(ui.getAllByLabelText("删除视频源")[2]);
    await fireEvent.press(ui.getByLabelText("确认删除"));
    ui.getByText("视频源已删除");
    expect(ui.queryByText("丙源")).toBeNull();
    // 导出成功与失败
    await fireEvent.press(ui.getByLabelText("导出"));
    expect(share).toHaveBeenCalledWith({ message: expect.stringContaining("甲源改") });
    share.mockRejectedValueOnce(new Error("no share target"));
    await fireEvent.press(ui.getByLabelText("导出"));
    await waitFor(() => ui.getByText("导出失败"));
    // 落盘：乙源已启用
    await waitFor(async () => {
      const saved = JSON.parse((await AsyncStorage.getItem("luna-video-sources")) || "[]");
      expect(saved.find((s: any) => s.name === "乙源")?.enabled).toBe(true);
    });
  });

  it("导入三路：粘贴空/无源/坏 JSON/全已存在/新增默认源；URL 空/HTTP 失败/网络抛错/成功；选文件取消/失败/成功", async () => {
    installFetch(
      makeFetchMock((u) => {
        if (u.includes("bad.example.com")) return textRes("nope", 500);
        if (u.includes("down.example.com")) throw new Error("offline");
        return textRes(JSON.stringify([{ name: "URL源", api: "https://url.com/api" }]));
      }),
    );
    const ui = await render(
      <Harness initial={{ videoSources: [{ id: "v1", name: "甲源", api: "https://a.com/api", enabled: true, isDefault: true }] }}>
        {(ctx) => <VideoSourcePage ctx={ctx} />}
      </Harness>,
    );
    await fireEvent.press(ui.getByLabelText("导入"));
    await fireEvent.press(ui.getByLabelText("导入 JSON"));
    ui.getByText("请先粘贴 JSON 内容");
    await fireEvent.changeText(ui.getByLabelText("粘贴 JSON 文本"), JSON.stringify({ foo: 1 }));
    await fireEvent.press(ui.getByLabelText("导入 JSON"));
    ui.getByText("未识别到视频源");
    await fireEvent.changeText(ui.getByLabelText("粘贴 JSON 文本"), "{broken");
    await fireEvent.press(ui.getByLabelText("导入 JSON"));
    await waitFor(() => expect(ui.getByText(/导入失败：/)).toBeTruthy());
    await fireEvent.changeText(ui.getByLabelText("粘贴 JSON 文本"), JSON.stringify([{ name: "甲源2", api: "https://a.com/api" }]));
    await fireEvent.press(ui.getByLabelText("导入 JSON"));
    ui.getByText("视频源均已存在");
    // 新增带默认标记的源，清旧默认
    await fireEvent.press(ui.getByLabelText("导入"));
    await fireEvent.changeText(
      ui.getByLabelText("粘贴 JSON 文本"),
      JSON.stringify([{ name: "新默认", api: "https://new.com/api", isDefault: true }]),
    );
    await fireEvent.press(ui.getByLabelText("导入 JSON"));
    ui.getByText("已导入 1 个视频源");
    expect(ui.getAllByText("默认")).toHaveLength(1);
    // URL 三路
    await fireEvent.press(ui.getByLabelText("导入"));
    await fireEvent.press(ui.getByLabelText("从 URL 导入"));
    ui.getByText("请输入配置链接");
    await fireEvent.changeText(ui.getByLabelText("配置 URL"), "https://bad.example.com/c.json");
    await fireEvent.press(ui.getByLabelText("从 URL 导入"));
    await waitFor(() => ui.getByText("导入失败：无法读取该链接"));
    await fireEvent.changeText(ui.getByLabelText("配置 URL"), "https://down.example.com/c.json");
    await fireEvent.press(ui.getByLabelText("从 URL 导入"));
    await waitFor(() => ui.getByText("导入失败：offline"));
    await fireEvent.changeText(ui.getByLabelText("配置 URL"), "https://ok.example.com/c.json");
    await fireEvent.press(ui.getByLabelText("从 URL 导入"));
    await waitFor(() => ui.getByText("URL源"));
    // 选文件：取消无事、读取失败 Toast、成功导入
    await fireEvent.press(ui.getByLabelText("导入"));
    picker.mockResolvedValueOnce({ canceled: true, assets: [] });
    await fireEvent.press(ui.getByLabelText("选择文件导入"));
    picker.mockResolvedValue({ canceled: false, assets: [{ uri: "file:///v.json" }] });
    reader.mockRejectedValueOnce(new Error("io error"));
    await fireEvent.press(ui.getByLabelText("选择文件导入"));
    await waitFor(() => ui.getByText("导入失败：io error"));
    reader.mockResolvedValueOnce(JSON.stringify([{ name: "文件源", api: "https://file.com/api" }]));
    await fireEvent.press(ui.getByLabelText("选择文件导入"));
    await waitFor(() => ui.getByText("文件源"));
  });

  it("空列表空态", async () => {
    const ui = await render(<Harness>{(ctx) => <VideoSourcePage ctx={ctx} />}</Harness>);
    ui.getByText("暂无视频源");
  });
});

// -------------------------------------------------------- LiveSourcePage
const M3U = "#EXTM3U\n#EXTINF:-1 tvg-logo=\"https://l.com/logo.png\" group-title=\"央视\",CCTV-1\nhttps://live.com/cctv1.m3u8\n#EXTINF:-1,CCTV-2\nhttps://live.com/cctv2.m3u8\n";
const EPG_XML = (() => {
  const fmt = (d: Date) =>
    d.toISOString().replace(/[-:T]/g, "").slice(0, 14) + " +0000";
  const now = Date.now();
  return `<tv><channel id="c1"><display-name>CCTV-1</display-name></channel>` +
    `<programme start="${fmt(new Date(now - 3600e3))}" stop="${fmt(new Date(now + 3600e3))}" channel="c1"><title>正在播的节目</title></programme>` +
    `<programme start="${fmt(new Date(now + 3600e3))}" stop="${fmt(new Date(now + 7200e3))}" channel="c1"><title></title></programme></tv>`;
})();

describe("LiveSourcePage 交互分支", () => {
  it("状态文案/收藏切换/检测成败/EPG 无址与成功与空与失败/播放/启停/删除/收藏与最近行", async () => {
    const playLiveChannel = jest.fn();
    const playLiveSource = jest.fn();
    installFetch(
      makeFetchMock((u) => {
        if (u.includes("good.m3u")) return textRes(M3U);
        if (u.includes("epg.xml")) return textRes(EPG_XML);
        if (u.includes("empty.xml")) return textRes("<tv></tv>");
        return textRes("x", 500);
      }),
    );
    const ui = await render(
      <Harness
        initial={{
          liveSources: [
            { id: "l1", name: "好源", m3u: "https://live.com/good.m3u", epg: "https://live.com/epg.xml", enabled: true, channelCount: 2, channelState: "ok" },
            { id: "l2", name: "坏源", m3u: "https://live.com/bad.m3u", enabled: true, channelState: "fail" },
            { id: "l3", name: "新源", m3u: "https://live.com/new.m3u", epg: "https://live.com/empty.xml", enabled: false },
          ],
          liveFavorites: [{ name: "收藏台", m3u: "https://live.com/fav.m3u8", logo: "", group: "" }],
          liveRecent: [{ name: "最近台", m3u: "https://live.com/recent.m3u8" }],
          playLiveChannel,
          playLiveSource,
        }}
      >
        {(ctx) => <LiveSourcePage ctx={ctx} />}
      </Harness>,
    );
    ui.getByText("2 个频道");
    ui.getByText("无法读取");
    ui.getByText("未检测");
    ui.getByText("直播收藏");
    ui.getByText("最近直播");
    // 收藏行/最近行点按播放
    await fireEvent.press(ui.getByLabelText("收藏台"));
    expect(playLiveChannel).toHaveBeenCalledWith(expect.objectContaining({ name: "收藏台", url: "https://live.com/fav.m3u8" }));
    await fireEvent.press(ui.getByLabelText("最近台"));
    expect(playLiveChannel).toHaveBeenCalledWith(expect.objectContaining({ name: "最近台" }));
    // 播放源
    await fireEvent.press(ui.getAllByLabelText("播放")[0]);
    expect(playLiveSource).toHaveBeenCalledWith(expect.objectContaining({ id: "l1" }));
    // 收藏好源（带首频道 logo/group）再取消
    await fireEvent.press(ui.getAllByLabelText("收藏")[0]);
    ui.getByText("已收藏该直播源");
    await fireEvent.press(ui.getAllByLabelText("取消收藏")[0]);
    ui.getByText("已取消收藏");
    // 检测：好源成功、坏源失败
    await fireEvent.press(ui.getAllByLabelText("检测")[0]);
    await waitFor(() => ui.getByText("检测完成：2 个频道"));
    await fireEvent.press(ui.getAllByLabelText("检测")[1]);
    await waitFor(() => ui.getByText("检测失败，无法读取该订阅"));
    // EPG：坏源无 EPG 地址
    await fireEvent.press(ui.getAllByLabelText("节目单")[1]);
    ui.getByText("该源未配置 EPG 地址");
    // EPG 成功：正在播标记 + 空标题占位
    await fireEvent.press(ui.getAllByLabelText("节目单")[0]);
    await waitFor(() => ui.getByText("正在播的节目"));
    ui.getByText("正在播");
    ui.getByText("—");
    await fireEvent.press(ui.getAllByLabelText("关闭").at(-1)!);
    // EPG 空数据
    await fireEvent.press(ui.getAllByLabelText("节目单")[2]);
    await waitFor(() => expect(ui.getAllByText("暂无节目单数据").length).toBeGreaterThan(0));
    await fireEvent.press(ui.getAllByLabelText("关闭").at(-1)!);
    // 启停新源
    await fireEvent(ui.getByLabelText("启用 新源"), "valueChange", true);
    // 删除坏源：取消后确认
    await fireEvent.press(ui.getAllByLabelText("删除直播源")[1]);
    await fireEvent.press(ui.getByLabelText("取消"));
    ui.getByText("坏源");
    await fireEvent.press(ui.getAllByLabelText("删除直播源")[1]);
    await fireEvent.press(ui.getByLabelText("确认删除"));
    ui.getByText("直播源已删除");
    expect(ui.queryByText("坏源")).toBeNull();
  });

  it("EPG 请求失败关弹窗 Toast；新增成功；导出失败", async () => {
    const share = jest.spyOn(Share, "share").mockRejectedValue(new Error("no"));
    installFetch(makeFetchMock(() => textRes("x", 500)));
    const ui = await render(
      <Harness initial={{ liveSources: [{ id: "l1", name: "源一", m3u: "https://live.com/a.m3u", epg: "https://live.com/epg.xml", enabled: true }] }}>
        {(ctx) => <LiveSourcePage ctx={ctx} />}
      </Harness>,
    );
    await fireEvent.press(ui.getByLabelText("节目单"));
    await waitFor(() => ui.getByText("节目单读取失败"));
    await fireEvent.press(ui.getByLabelText("导出"));
    await waitFor(() => ui.getByText("导出失败"));
    expect(share).toHaveBeenCalled();
    // 新增直播源成功（含 EPG）
    await fireEvent.press(ui.getByLabelText("添加直播源"));
    await fireEvent.changeText(ui.getByLabelText("源名称"), "新直播");
    await fireEvent.changeText(ui.getByLabelText("M3U 订阅地址"), "https://live.com/new.m3u");
    await fireEvent.changeText(ui.getByLabelText("EPG 节目单地址"), "https://live.com/epg2.xml");
    await fireEvent.press(ui.getByLabelText("保存"));
    ui.getByText("直播源已添加");
    ui.getByText("新直播");
  });

  it("导入：空/JSON 无直播/JSON 新增与全已存在/M3U 文本/无频道文本；URL 空/非法/重复/成功；选文件取消与失败", async () => {
    const ui = await render(
      <Harness initial={{ liveSources: [{ id: "l1", name: "已有", m3u: "https://live.com/a.m3u", enabled: true }] }}>
        {(ctx) => <LiveSourcePage ctx={ctx} />}
      </Harness>,
    );
    await fireEvent.press(ui.getByLabelText("导入"));
    await fireEvent.press(ui.getAllByLabelText("导入").at(-1)!);
    ui.getByText("请先粘贴 M3U 或 JSON 内容");
    await fireEvent.changeText(ui.getByLabelText("粘贴 M3U 或 JSON 文本"), JSON.stringify({ lives: [] }));
    await fireEvent.press(ui.getAllByLabelText("导入").at(-1)!);
    ui.getByText("未识别到直播源");
    await fireEvent.changeText(
      ui.getByLabelText("粘贴 M3U 或 JSON 文本"),
      JSON.stringify({ lives: [{ name: "JSON直播", url: "https://live.com/j.m3u" }, { name: "重复", url: "https://live.com/a.m3u" }] }),
    );
    await fireEvent.press(ui.getAllByLabelText("导入").at(-1)!);
    ui.getByText("已导入 1 个直播源");
    await fireEvent.press(ui.getByLabelText("导入"));
    await fireEvent.changeText(ui.getByLabelText("粘贴 M3U 或 JSON 文本"), JSON.stringify({ lives: [{ name: "x", url: "https://live.com/j.m3u" }] }));
    await fireEvent.press(ui.getAllByLabelText("导入").at(-1)!);
    ui.getByText("直播源均已存在");
    // M3U 文本整份导入
    await fireEvent.press(ui.getByLabelText("导入"));
    await fireEvent.changeText(ui.getByLabelText("粘贴 M3U 或 JSON 文本"), M3U);
    await fireEvent.press(ui.getAllByLabelText("导入").at(-1)!);
    ui.getByText("已导入 1 个直播源（2 个频道）");
    ui.getByText("粘贴的 M3U");
    // 无频道文本
    await fireEvent.press(ui.getByLabelText("导入"));
    await fireEvent.changeText(ui.getByLabelText("粘贴 M3U 或 JSON 文本"), "就是一段普通文本");
    await fireEvent.press(ui.getAllByLabelText("导入").at(-1)!);
    ui.getByText("未识别到直播源");
    // URL 添加四路
    await fireEvent.press(ui.getByLabelText("添加"));
    ui.getByText("请输入订阅链接");
    await fireEvent.changeText(ui.getByLabelText("M3U 订阅链接"), "live.com/x.m3u");
    await fireEvent.press(ui.getByLabelText("添加"));
    ui.getByText("订阅链接需以 http:// 或 https:// 开头");
    await fireEvent.changeText(ui.getByLabelText("M3U 订阅链接"), "https://live.com/a.m3u");
    await fireEvent.press(ui.getByLabelText("添加"));
    ui.getByText("该订阅地址已存在");
    await fireEvent.changeText(ui.getByLabelText("M3U 订阅链接"), "https://sub.example.com/list.m3u");
    await fireEvent.press(ui.getByLabelText("添加"));
    ui.getByText("直播源已添加");
    ui.getByText("sub.example.com");
    // 选文件取消/失败
    await fireEvent.press(ui.getByLabelText("导入"));
    picker.mockResolvedValueOnce({ canceled: true, assets: [] });
    await fireEvent.press(ui.getByLabelText("选择文件导入"));
    picker.mockResolvedValue({ canceled: false, assets: [{ uri: "file:///l.m3u" }] });
    reader.mockRejectedValueOnce(new Error("io error"));
    await fireEvent.press(ui.getByLabelText("选择文件导入"));
    await waitFor(() => ui.getByText("导入失败：io error"));
    reader.mockResolvedValueOnce(JSON.stringify({ lives: [{ name: "文件直播", url: "https://live.com/f.m3u" }] }));
    await fireEvent.press(ui.getByLabelText("选择文件导入"));
    await waitFor(() => ui.getByText("文件直播"));
  });

  it("空列表空态", async () => {
    const ui = await render(<Harness>{(ctx) => <LiveSourcePage ctx={ctx} />}</Harness>);
    ui.getByText("暂无直播源");
  });
});

// ------------------------------------------------------------ TvboxPage
describe("TvboxPage 交互分支", () => {
  it("粘贴导入视频+直播/去重；URL 导入记订阅/重复订阅不重复记；同步新增与无新增与失败；删除订阅取消与确认", async () => {
    let syncBody = JSON.stringify({ sites: [{ name: "同步源", api: "https://sync.com/api" }], lives: [] });
    installFetch(
      makeFetchMock((u) => {
        if (u.includes("bad.example.com")) return textRes("x", 500);
        if (u.includes("down.example.com")) throw new Error("offline");
        return textRes(syncBody);
      }),
    );
    const ui = await render(
      <Harness
        initial={{
          videoSources: [{ id: "v1", name: "已有", api: "https://a.com/api", enabled: true }],
          tvboxSubs: [{ id: "s1", url: "https://sub.example.com/tvbox.json", name: "sub.example.com", addedAt: "2026-01-01T00:00:00.000Z" }],
        }}
      >
        {(ctx) => <TvboxPage ctx={ctx} />}
      </Harness>,
    );
    // 粘贴导入：1 新视频 + 1 重复 + 1 直播
    await fireEvent.press(ui.getByLabelText("导入 TVBox 配置"));
    await fireEvent.changeText(
      ui.getByLabelText("粘贴 JSON 文本"),
      JSON.stringify({
        sites: [{ name: "新站", api: "https://new.com/api" }, { name: "重复站", api: "https://a.com/api" }],
        lives: [{ name: "直播甲", url: "https://live.com/a.m3u" }],
      }),
    );
    await fireEvent.press(ui.getByLabelText("导入 JSON"));
    ui.getByText("已导入 1 个视频源 · 1 个直播源");
    // URL 导入失败两路
    await fireEvent.press(ui.getByLabelText("导入 TVBox 配置"));
    await fireEvent.changeText(ui.getByLabelText("配置 URL"), "https://bad.example.com/t.json");
    await fireEvent.press(ui.getByLabelText("从 URL 导入"));
    await waitFor(() => ui.getByText("导入失败：无法读取该链接"));
    await fireEvent.changeText(ui.getByLabelText("配置 URL"), "https://down.example.com/t.json");
    await fireEvent.press(ui.getByLabelText("从 URL 导入"));
    await waitFor(() => ui.getByText("导入失败：offline"));
    // URL 导入成功并记订阅（syncBody 含同步源）
    await fireEvent.changeText(ui.getByLabelText("配置 URL"), "https://cfg.example.com/t.json");
    await fireEvent.press(ui.getByLabelText("从 URL 导入"));
    await waitFor(() => ui.getByText("cfg.example.com"));
    // 同步：已有同步源 → 无新增
    await fireEvent.press(ui.getAllByLabelText("同步订阅")[0]);
    await waitFor(() => ui.getByText("已是最新，无新增源"));
    // 同步：上游新增一源一播
    syncBody = JSON.stringify({
      sites: [{ name: "同步源", api: "https://sync.com/api" }, { name: "更新源", api: "https://upd.com/api" }],
      lives: [{ name: "新直播", url: "https://live.com/new.m3u" }],
    });
    await fireEvent.press(ui.getAllByLabelText("同步订阅")[0]);
    await waitFor(() => ui.getByText("已同步 1 个视频源 · 1 个直播源"));
    // 删除订阅：取消保留，确认删除（源保留的文案）
    await fireEvent.press(ui.getAllByLabelText("删除订阅")[0]);
    await fireEvent.press(ui.getByLabelText("取消"));
    ui.getByText("sub.example.com");
    await fireEvent.press(ui.getAllByLabelText("删除订阅")[0]);
    await fireEvent.press(ui.getByLabelText("确认删除"));
    ui.getByText("订阅已删除（已导入的源保留）");
    expect(ui.queryByText("sub.example.com")).toBeNull();
  });

  it("同步 HTTP 失败与网络抛错；选文件取消/失败/成功；空订阅空态", async () => {
    installFetch(
      makeFetchMock((u) => {
        if (u.includes("bad.example.com")) return textRes("x", 500);
        throw new Error("offline");
      }),
    );
    const ui = await render(
      <Harness
        initial={{
          tvboxSubs: [
            { id: "s1", url: "https://bad.example.com/t.json", name: "坏订阅", addedAt: "2026-01-01T00:00:00.000Z" },
            { id: "s2", url: "https://down.example.com/t.json", name: "断订阅", addedAt: "2026-01-01T00:00:00.000Z" },
          ],
        }}
      >
        {(ctx) => <TvboxPage ctx={ctx} />}
      </Harness>,
    );
    await fireEvent.press(ui.getAllByLabelText("同步订阅")[0]);
    await waitFor(() => ui.getByText("同步失败：无法读取该链接"));
    await fireEvent.press(ui.getAllByLabelText("同步订阅")[1]);
    await waitFor(() => ui.getByText("同步失败：offline"));
    await fireEvent.press(ui.getByLabelText("导入 TVBox 配置"));
    picker.mockResolvedValueOnce({ canceled: true, assets: [] });
    await fireEvent.press(ui.getByLabelText("选择 TVBox 配置文件"));
    picker.mockResolvedValue({ canceled: false, assets: [{ uri: "file:///t.json" }] });
    reader.mockRejectedValueOnce(new Error("io error"));
    await fireEvent.press(ui.getByLabelText("选择 TVBox 配置文件"));
    await waitFor(() => ui.getByText("导入失败：io error"));
    reader.mockResolvedValueOnce(JSON.stringify({ sites: [{ name: "文件站", api: "https://f.com/api" }] }));
    await fireEvent.press(ui.getByLabelText("选择 TVBox 配置文件"));
    await waitFor(() => ui.getByText("已导入 1 个视频源"));

    const empty = await render(<Harness>{(ctx) => <TvboxPage ctx={ctx} />}</Harness>);
    empty.getByText("暂无订阅");
  });
});

// ------------------------------------------------- applyImportedConfig 变体
describe("applyImportedConfig 设置映射变体", () => {
  it("locale 各写法与非法值、theme 别名字段", () => {
    const cases: Array<[any, "system" | "zh-CN" | "zh-TW" | "en" | null]> = [
      ["system", "system"], ["zh-CN", "zh-CN"], ["zh", "zh-CN"], ["zh-Hans", "zh-CN"],
      ["zh-TW", "zh-TW"], ["zh-Hant", "zh-TW"], ["en", "en"], ["en-US", "en"],
      ["fr", null], [42, null],
    ];
    for (const [locale, want] of cases) {
      const ctx = makeCtx();
      applyImportedConfig(ctx, { version: 2, settings: { appLocale: locale } });
      if (want) expect(ctx.setLangSetting).toHaveBeenCalledWith(want);
      else expect(ctx.setLangSetting).not.toHaveBeenCalled();
    }
    const ctx = makeCtx();
    applyImportedConfig(ctx, { sources: [], settings: { appThemeMode: "light", language: "en" } });
    expect(ctx.setThemeMode).toHaveBeenCalledWith("light");
    expect(ctx.setLangSetting).toHaveBeenCalledWith("en");
    const ctx2 = makeCtx();
    applyImportedConfig(ctx2, { version: 2, settings: { themeMode: "neon" } });
    expect(ctx2.setThemeMode).not.toHaveBeenCalled();
    // 非 Luna 且无顶层 sources：settings 不生效
    const ctx3 = makeCtx();
    applyImportedConfig(ctx3, { settings: { themeMode: "light" } });
    expect(ctx3.setThemeMode).not.toHaveBeenCalled();
  });

  it("播放/字幕/豆瓣/成人/广告别名字段与类型守卫", () => {
    const ctx = makeCtx({ doubanMovieTags: ["热门"], doubanTvTags: [] });
    applyImportedConfig(ctx, {
      version: 2,
      settings: {
        autoPlayNext: true, loopPlayback: true, autoSkipSegments: false, subtitleEnabled: false,
        quality: "720P", playbackSpeed: 1.5, defaultSubtitleUrl: "https://s.com/a.srt",
        recentSubtitleUrls: ["https://s.com/1.srt", 42, "https://s.com/2.srt"],
        doubanHotEndpoint: "https://db.example.com", doubanDisplayType: "tv",
        doubanMovieTags: ["热门", "新片", "", 7], doubanTvTags: ["国产剧"],
        hideBuiltInAdultSources: true, hlsAdFilterEnabled: false, qosEnabled: true,
        proxyBaseUrl: "https://proxy.example.com", accessPasswordHash: "deadbeef",
      },
    });
    expect(ctx.setAutoPlay).toHaveBeenCalledWith(true);
    expect(ctx.setLoopSingle).toHaveBeenCalledWith(true);
    expect(ctx.setAutoSkip).toHaveBeenCalledWith(false);
    expect(ctx.setSubtitlesOn).toHaveBeenCalledWith(false);
    expect(ctx.setQuality).toHaveBeenCalledWith("720P");
    expect(ctx.setSpeed).toHaveBeenCalledWith(1.5);
    expect(ctx.setSubtitleUrl).toHaveBeenCalledWith("https://s.com/a.srt");
    expect(ctx.setRecentSubtitleUrls).toHaveBeenCalledWith(["https://s.com/1.srt", "https://s.com/2.srt"]);
    expect(ctx.setDoubanEndpoint).toHaveBeenCalledWith("https://db.example.com");
    expect(ctx.setDoubanDisplayType).toHaveBeenCalledWith("tv");
    expect(ctx.setDoubanMovieTags).toHaveBeenCalledWith(["热门", "新片"]);
    expect(ctx.setDoubanTvTags).toHaveBeenCalledWith(["国产剧"]);
    expect(ctx.setHideAdultSource).toHaveBeenCalledWith(true);
    expect(ctx.setAdFilter).toHaveBeenCalledWith(false);
    expect(ctx.setQosEnabled).toHaveBeenCalledWith(true);
    expect(ctx.setNetworkProxy).not.toHaveBeenCalled();
    expect(ctx.setLockHash).not.toHaveBeenCalled();

    const bad = makeCtx();
    applyImportedConfig(bad, {
      version: 2,
      settings: {
        autoPlayNext: "yes", quality: "", playbackSpeed: -1, defaultSubtitleUrl: "",
        recentSubtitleUrls: [], doubanHotEndpoint: "", doubanDisplayType: "book",
        doubanMovieTags: "热门", adultFilterEnabled: 1, doubanHotEnabled: "on",
      },
    });
    expect(bad.setAutoPlay).not.toHaveBeenCalled();
    expect(bad.setQuality).not.toHaveBeenCalled();
    expect(bad.setSpeed).not.toHaveBeenCalled();
    expect(bad.setSubtitleUrl).not.toHaveBeenCalled();
    expect(bad.setRecentSubtitleUrls).not.toHaveBeenCalled();
    expect(bad.setDoubanDisplayType).not.toHaveBeenCalled();
    expect(bad.setAdultFilter).not.toHaveBeenCalled();
    expect(bad.setRecommendOn).not.toHaveBeenCalled();
  });

  it("adRules 三种形状与 adFilters 三种类型；全无效不覆盖", () => {
    const ctx = makeCtx();
    applyImportedConfig(ctx, {
      version: 2,
      settings: {
        adRules: ["ads.com", "", { content: "track.com", type: "URL 规则", enabled: false }, { content: "x.com" }, { content: "" }, null, 42],
      },
    });
    expect(ctx.setFilterRules).toHaveBeenCalledWith([
      { content: "ads.com", type: "域名", enabled: true },
      { content: "track.com", type: "URL 规则", enabled: false },
      { content: "x.com", type: "域名", enabled: true },
    ]);
    const ctx2 = makeCtx();
    applyImportedConfig(ctx2, {
      version: 2,
      settings: {
        adFilters: [
          { pattern: "a.com", type: "domain" },
          { value: "/ad/", type: "urlPattern", enabled: false },
          { content: "广告", type: "keyword" },
          { pattern: "" }, null, "str",
        ],
      },
    });
    expect(ctx2.setFilterRules).toHaveBeenCalledWith([
      { content: "a.com", type: "域名", enabled: true },
      { content: "/ad/", type: "URL 规则", enabled: false },
      { content: "广告", type: "关键词", enabled: true },
    ]);
    const ctx3 = makeCtx();
    applyImportedConfig(ctx3, { version: 2, settings: { adRules: [null, ""], adFilters: [null] } });
    expect(ctx3.setFilterRules).not.toHaveBeenCalled();
  });

  it("搜索历史合并取新、TVBox 订阅合并去重与字段回退", () => {
    const ctx = makeCtx({
      searchHistory: [{ keyword: "旧词", searchedAt: 100 }, { keyword: "同词", searchedAt: 100 }],
      tvboxSubs: [{ id: "s0", url: "https://a.com/t.json", name: "A", addedAt: "2026-01-01" }],
    });
    applyImportedConfig(ctx, {
      version: 2,
      searchHistory: [
        { keyword: "同词", searchedAt: 200 }, { keyword: "同词", searchedAt: 50 },
        { keyword: "新词" }, { keyword: "" }, null, { keyword: 42 },
      ],
      tvboxSubscriptions: [
        { url: "https://a.com/t.json", name: "重复" },
        { id: "s9", url: "https://b.com/t.json", name: "B", addedAt: "2026-02-02" },
        { url: "https://c.com/t.json" },
        { url: "" }, null,
      ],
    });
    expect(ctx.setSearchHistory).toHaveBeenCalledWith([
      { keyword: "同词", searchedAt: 200 },
      { keyword: "旧词", searchedAt: 100 },
      { keyword: "新词", searchedAt: 0 },
    ]);
    const subs = (ctx.setTvboxSubs as any).mock.calls[0][0];
    expect(subs).toHaveLength(3);
    expect(subs[1]).toEqual({ id: "s9", url: "https://b.com/t.json", name: "B", addedAt: "2026-02-02" });
    expect(subs[2].name).toBe("https://c.com/t.json");
    expect(typeof subs[2].id).toBe("string");
  });

  it("live 段：sources url 别名/无名回退/重复跳过；favorites 对象与 recent 对象；liveFavorites 直通", () => {
    const ctx = makeCtx({ liveSources: [{ id: "l0", name: "已有", m3u: "https://live.com/a.m3u", enabled: true }] });
    const r = applyImportedConfig(ctx, {
      version: 2,
      live: {
        sources: [
          { name: "甲", m3u: "https://live.com/b.m3u", epg: "https://live.com/epg.xml", enabled: false },
          { url: "https://live.com/c.m3u" },
          { name: "重复", m3u: "https://live.com/a.m3u" },
          { name: "无址" },
          null,
        ],
        favorites: [
          { name: "收藏甲", m3u: "https://live.com/f1.m3u8", logo: "l.png", group: "央视" },
          { url: "https://live.com/f2.m3u8" },
          { name: "无址收藏" },
        ],
        recent: [{ name: "最近甲", url: "https://live.com/r1.m3u8" }],
      },
    });
    expect(r.live).toBe(2);
    const live = (ctx.setLiveSources as any).mock.calls[0][0];
    expect(live).toHaveLength(3);
    expect(live[1]).toMatchObject({ name: "甲", enabled: false, epg: "https://live.com/epg.xml" });
    expect(live[2]).toMatchObject({ name: "未命名直播源", m3u: "https://live.com/c.m3u", enabled: true });
    expect(ctx.setLiveFavorites).toHaveBeenCalledWith([
      { name: "收藏甲", m3u: "https://live.com/f1.m3u8", logo: "l.png", group: "央视" },
      { name: "未命名直播源", m3u: "https://live.com/f2.m3u8", logo: "", group: "" },
    ]);
    expect(ctx.setLiveRecent).toHaveBeenCalledWith([
      { name: "最近甲", m3u: "https://live.com/r1.m3u8", logo: "", group: "" },
    ]);

    const ctx2 = makeCtx();
    applyImportedConfig(ctx2, {
      version: 2,
      live: {
        liveFavorites: [{ name: "直通收藏", m3u: "https://live.com/x.m3u8" }],
        liveRecent: [{ name: "直通最近", m3u: "https://live.com/y.m3u8" }],
        favorites: ["cms-1", "  ", "123", "imported-9", 42],
      },
    });
    expect(ctx2.setLiveFavorites).toHaveBeenCalledWith([{ name: "直通收藏", m3u: "https://live.com/x.m3u8", logo: "", group: "" }]);
    expect(ctx2.setLiveRecent).toHaveBeenCalledWith([{ name: "直通最近", m3u: "https://live.com/y.m3u8", logo: "", group: "" }]);
  });

  it("favorites 混合数组与 history 新旧合并；ensureDefault 跳过测试/成人/禁用", () => {
    const ctx = makeCtx({
      myWatchlist: ["imported-old"],
      importedItems: [{ id: "imported-old", title: "旧片" }],
      watchHistory: [{ id: "imported-h1", title: "历史片", watchedAt: 1000 } as any],
    });
    const r = applyImportedConfig(ctx, {
      version: 2,
      favorites: [
        { id: "f1", title: "收藏片一" },
        "777",
        { title: "" },
        null,
      ],
      history: [
        { video: { id: "h1", title: "历史片" }, watchedAt: 500, lastPositionSeconds: 30 },
        { video: { id: "h2", title: "新历史" }, watchedAt: "2026-01-02T00:00:00.000Z" },
        { video: { title: "" } },
        { title: "非嵌套" },
        null,
      ],
    });
    expect(r.fav).toBeGreaterThan(0);
    expect(r.hist).toBe(1);
    const hist = (ctx.setWatchHistory as any).mock.calls[0][0];
    expect(hist).toHaveLength(2);
    expect(hist[0].watchedAt).toBe(1000); // 更旧的不覆盖
    expect(hist[1].title).toBe("新历史");

    // ensureDefault（CR-20261219）：只有测试源+成人源启用 → 跳过两者不补默认；全禁用 → 不选
    const ctx2 = makeCtx();
    applyImportedConfig(ctx2, {
      sources: [
        { name: "CF测试源", api: "https://test.com/api", enabled: true },
        { name: "成人源", api: "https://adult.com/api", enabled: true, isAdult: true },
      ],
    });
    const v2 = (ctx2.setVideoSources as any).mock.calls[0][0];
    expect(v2.find((s: any) => s.isDefault)).toBeUndefined();
    // 等价覆盖：混入 https 常规源时补位选常规源（补位逻辑仍活，非一律不选）
    const ctx2b = makeCtx();
    applyImportedConfig(ctx2b, {
      sources: [
        { name: "CF测试源", api: "https://test.com/api", enabled: true },
        { name: "成人源", api: "https://adult.com/api", enabled: true, isAdult: true },
        { name: "常规源", api: "https://normal.com/api", enabled: true },
      ],
    });
    const v2b = (ctx2b.setVideoSources as any).mock.calls[0][0];
    expect(v2b.find((s: any) => s.isDefault)?.name).toBe("常规源");
    const ctx3 = makeCtx();
    applyImportedConfig(ctx3, { sources: [{ name: "禁用源", api: "https://off.com/api", enabled: false }] });
    const v3 = (ctx3.setVideoSources as any).mock.calls[0][0];
    expect(v3[0].isDefault).toBeFalsy();
    // 已有默认不改动
    const ctx4 = makeCtx({ videoSources: [{ id: "v0", name: "原默认", api: "https://orig.com/api", enabled: true, isDefault: true }] });
    applyImportedConfig(ctx4, { sources: [{ name: "新源", api: "https://new2.com/api", enabled: true }] });
    const v4 = (ctx4.setVideoSources as any).mock.calls[0][0];
    expect(v4.find((s: any) => s.isDefault)?.name).toBe("原默认");
  });

  it("buildExportJson：追剧条目去重（导入库优先、历史补位、非追剧不入）", () => {
    const ctx = makeCtx({
      importedItems: [{ id: "a", title: "导入片" }],
      watchHistory: [
        { id: "a", title: "导入片历史版" },
        { id: "b", title: "历史追剧" },
        { id: "c", title: "普通历史" },
      ] as any,
      myWatchlist: ["a", "b", "missing-id"],
    });
    const out = buildExportJson(ctx);
    expect(out.favorites.map((x: any) => x.title)).toEqual(["导入片", "历史追剧"]);
    expect(out.live.favorites).toEqual(["a", "b", "missing-id"]);
    expect(out.version).toBe(2);
  });
});

// ------------------------------------------------------------ DataPage
describe("DataPage 交互分支", () => {
  it("导入计数文案三形态/未知格式/坏 JSON；URL 与选文件失败；导出复制成败与分享成败", async () => {
    installFetch(makeFetchMock(() => textRes("x", 500)));
    const ui = await render(
      <Harness initial={{ watchHistory: [{ id: "h1", title: "片" } as any], myWatchlist: ["a"], searchHistory: [{ keyword: "词", searchedAt: 1 }] }}>
        {(ctx) => <DataPage ctx={ctx} onFactoryReset={() => {}} />}
      </Harness>,
    );
    expect(ui.getAllByText("1 条")).toHaveLength(2);
    ui.getByText("1 部");
    await fireEvent.press(ui.getByLabelText("导入配置"));
    await fireEvent.press(ui.getByLabelText("导入 JSON"));
    ui.getByText("请先粘贴 JSON 内容");
    await fireEvent.changeText(ui.getByLabelText("粘贴 JSON 文本"), JSON.stringify({ unknown: true }));
    await fireEvent.press(ui.getByLabelText("导入 JSON"));
    ui.getByText("无法识别的配置格式");
    await fireEvent.changeText(ui.getByLabelText("粘贴 JSON 文本"), "{broken");
    await fireEvent.press(ui.getByLabelText("导入 JSON"));
    await waitFor(() => expect(ui.getByText(/导入失败：/)).toBeTruthy());
    // 仅收藏/历史计数形态
    await fireEvent.changeText(
      ui.getByLabelText("粘贴 JSON 文本"),
      JSON.stringify({ version: 2, favorites: [{ id: "f9", title: "新收藏" }], history: [{ video: { id: "h9", title: "新历史" }, watchedAt: 10 }] }),
    );
    await fireEvent.press(ui.getByLabelText("导入 JSON"));
    await waitFor(() => ui.getByText("收藏 1 部 · 历史 1 条"));
    // 源+收藏计数形态
    await fireEvent.press(ui.getByLabelText("导入配置"));
    await fireEvent.changeText(
      ui.getByLabelText("粘贴 JSON 文本"),
      JSON.stringify({ version: 2, sources: [{ name: "导入源", api: "https://imp.com/api" }], favorites: [{ id: "f10", title: "又收藏" }] }),
    );
    await fireEvent.press(ui.getByLabelText("导入 JSON"));
    await waitFor(() => ui.getByText("已导入 1 个视频源 · 收藏 1 部"));
    // 无计数形态
    await fireEvent.press(ui.getByLabelText("导入配置"));
    await fireEvent.changeText(ui.getByLabelText("粘贴 JSON 文本"), JSON.stringify({ version: 2, settings: {} }));
    await fireEvent.press(ui.getByLabelText("导入 JSON"));
    await waitFor(() => ui.getByText("配置已导入"));
    // URL 空/HTTP 失败；选文件取消/失败
    await fireEvent.press(ui.getByLabelText("导入配置"));
    await fireEvent.press(ui.getByLabelText("从 URL 导入"));
    ui.getByText("请输入配置链接");
    await fireEvent.changeText(ui.getByLabelText("配置 URL"), "https://bad.example.com/c.json");
    await fireEvent.press(ui.getByLabelText("从 URL 导入"));
    await waitFor(() => ui.getByText("导入失败：无法读取该链接"));
    picker.mockResolvedValueOnce({ canceled: true, assets: [] });
    await fireEvent.press(ui.getByLabelText("选择文件导入"));
    picker.mockResolvedValue({ canceled: false, assets: [{ uri: "file:///c.json" }] });
    reader.mockRejectedValueOnce(new Error("io error"));
    await fireEvent.press(ui.getByLabelText("选择文件导入"));
    await waitFor(() => ui.getByText("导入失败：io error"));
    await fireEvent.press(ui.getAllByLabelText("关闭").at(-1)!);
    // 导出：复制成功、分享成功
    const share = jest.spyOn(Share, "share").mockResolvedValue({ action: "sharedAction" } as any);
    await fireEvent.press(ui.getByLabelText("导出配置"));
    await fireEvent.press(ui.getByLabelText("复制 JSON"));
    await waitFor(() => ui.getByText("已复制"));
    await fireEvent.press(ui.getByLabelText("保存文件"));
    await waitFor(() => expect(share).toHaveBeenCalled());
    // 分享失败
    share.mockRejectedValueOnce(new Error("no"));
    await fireEvent.press(ui.getByLabelText("导出配置"));
    await fireEvent.press(ui.getByLabelText("保存文件"));
    await waitFor(() => ui.getByText("导出失败"));
  });

  it("分类清除三项确认与取消；恢复出厂清 luna- 键并回调", async () => {
    const onFactoryReset = jest.fn();
    await AsyncStorage.setItem("luna-video-sources", "[]");
    await AsyncStorage.setItem("other-app-key", "keep");
    const ui = await render(
      <Harness initial={{ watchHistory: [{ id: "h1", title: "片" } as any], myWatchlist: ["a", "b"], searchHistory: [{ keyword: "词", searchedAt: 1 }] }}>
        {(ctx) => <DataPage ctx={ctx} onFactoryReset={onFactoryReset} />}
      </Harness>,
    );
    // 清观看记录：取消保留
    await fireEvent.press(ui.getByLabelText("清除观看记录"));
    await fireEvent.press(ui.getByLabelText("取消"));
    expect(ui.getAllByText("1 条")).toHaveLength(2);
    await fireEvent.press(ui.getByLabelText("清除观看记录"));
    await fireEvent.press(ui.getByLabelText("确认清除"));
    ui.getByText("观看记录已清除");
    // 清追剧
    await fireEvent.press(ui.getByLabelText("清除追剧"));
    await fireEvent.press(ui.getByLabelText("确认清除"));
    ui.getByText("追剧已清除");
    ui.getByText("0 部");
    // 清搜索历史
    await fireEvent.press(ui.getByLabelText("清除搜索历史"));
    await fireEvent.press(ui.getByLabelText("确认清除"));
    ui.getByText("搜索历史已清除");
    // 恢复出厂
    await fireEvent.press(ui.getByLabelText("恢复出厂设置"));
    await fireEvent.press(ui.getByLabelText("取消"));
    expect(onFactoryReset).not.toHaveBeenCalled();
    await fireEvent.press(ui.getByLabelText("恢复出厂设置"));
    await fireEvent.press(ui.getByLabelText("确认恢复出厂"));
    await waitFor(() => ui.getByText("已恢复出厂设置"));
    expect(onFactoryReset).toHaveBeenCalledTimes(1);
    expect(await AsyncStorage.getItem("other-app-key")).toBe("keep");
  });
});

// ------------------------------------------------------- App 启动归一
describe("App 启动数据归一（种子）", () => {
  it("旧形状数据：对象追剧/字符串搜索历史/坏推荐设置/代理迁移/标签过滤", async () => {
    installFetch(makeFetchMock(() => textRes("{}", 404)));
    await AsyncStorage.multiSet([
      ["luna-disclaimer-accepted", "1"],
      ["luna-language", "zh-CN"],
      ["luna-video-sources", JSON.stringify([{ id: "s1", name: "源", api: "https://cms.example.com/api", enabled: true, isDefault: true }])],
      ["luna-watchlist", JSON.stringify([{ id: "cms-11" }, "cms-22", { id: 33 }, "", null])],
      ["luna-search-history", JSON.stringify(["旧词一", "旧词一", { keyword: "新词", searchedAt: 5 }, { keyword: " " }, 42])],
      ["luna-recommend-settings", "{broken json"],
      ["luna-network-proxy", JSON.stringify({ general: "https://m3u8-proxy.mutse.top", hls: 42, auth: "yes" })],
      ["luna-douban-movie-tags", JSON.stringify(["自定义标签", 42, null])],
      ["luna-douban-tv-tags", JSON.stringify([42])],
      ["luna-theme-mode", "light"],
      ["luna-auto-skip-segments", "0"],
      ["luna-gesture-hint-count", "abc"],
      ["luna-live-favorites", JSON.stringify([{ name: "台", m3u: "https://live.com/a.m3u8" }, { name: "坏" }, null])],
      ["luna-tvbox-subs", JSON.stringify([{ id: "s1", url: "https://a.com/t.json", name: "A" }, { id: "s2" }])],
    ]);
    const ui = await render(<App />);
    await waitFor(() => ui.getByText("首页"));
    // Q6：角标=更新数，无更新不显总数 2
    await waitFor(() => expect(ui.queryByText("2")).toBeNull());
  });

  it("坏代理 JSON 与坏标签回默认不崩；无源空态", async () => {
    installFetch(makeFetchMock(() => textRes("{}", 404)));
    await AsyncStorage.multiSet([
      ["luna-disclaimer-accepted", "1"],
      ["luna-language", "zh-CN"],
      ["luna-network-proxy", "{broken"],
      ["luna-recommend-settings", JSON.stringify({ adRules: [{ content: "ads.com" }, { content: "" }, null], recommendOn: false })],
      ["luna-douban-display-type", "tv"],
      ["luna-qos-enabled", "1"],
    ]);
    const ui = await render(<App />);
    await waitFor(() => ui.getByText("暂无首页内容"));
  });
});
