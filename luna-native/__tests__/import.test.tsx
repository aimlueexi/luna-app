import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App from "../App";
import { installFetch, makeFetchMock } from "./mock-fetch";
import { buildExportJson, DataPage } from "../src/DataConfig";
import { Harness } from "./harness";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const mockFetch = makeFetchMock(async (u) => {
  if (u.includes("ids=173859")) {
    return {
      ok: true,
      status: 200,
      json: async () => ({ list: [{ vod_id: 173859, vod_name: "两京十五日", vod_pic: "", type_name: "国产剧", vod_year: 2026, vod_play_url: "第1集$https://v.example.com/1.m3u8" }] }),
      text: async () => "",
    };
  }
  if (u.includes("search_subjects")) {
    return { ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" };
  }
  return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
});

beforeEach(async () => {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  installFetch(mockFetch);
});

// 组件级：直接渲染 DataPage 并打开导入抽屉（Harness 持有 ctx 状态 + App 同款落盘）
const openImportSheet = async () => {
  const utils = await render(<Harness>{(ctx) => <DataPage ctx={ctx} onFactoryReset={() => {}} />}</Harness>);
  await waitFor(() => utils.getByLabelText("导入配置"));
  await fireEvent.press(utils.getByLabelText("导入配置"));
  await waitFor(() => utils.getByLabelText("粘贴 JSON 文本"));
  return utils;
};

const pasteAndImport = async (utils: any, json: string) => {
  await fireEvent.changeText(utils.getByLabelText("粘贴 JSON 文本"), json);
  await fireEvent.press(utils.getByLabelText("导入 JSON"));
};

describe("数据与配置导入导出（批次 4）", () => {
  it("导入 Luna v2：视频源与设置（主题/连播）生效", async () => {
    const utils = await openImportSheet();
    await pasteAndImport(
      utils,
      JSON.stringify({
        version: 2,
        live: { sources: [{ id: "v1", name: "导入源", api: "https://imp.example.com/api", enabled: true }] },
        settings: { themeMode: "dark", autoPlayNext: true },
      }),
    );
    await waitFor(async () => {
      const list = JSON.parse((await AsyncStorage.getItem("luna-video-sources")) || "[]");
      expect(list.some((s: any) => s.name === "导入源")).toBe(true);
    });
    await waitFor(async () => expect(await AsyncStorage.getItem("luna-theme-mode")).toBe("dark"));
    await waitFor(async () => {
      const prefs = JSON.parse((await AsyncStorage.getItem("luna-playback-settings")) || "{}");
      expect(prefs.autoPlay).toBe(true);
    });
  });

  it("导入外部配置：视频源与直播源都进来，密码哈希绝不导入", async () => {
    const utils = await openImportSheet();
    await pasteAndImport(
      utils,
      JSON.stringify({
        version: 2,
        sources: [{ name: "Chi源", api: "https://chi.example.com/api", enabled: true }],
        live: { sources: [{ name: "Chi直播", m3u: "https://chi.example.com/live.m3u", enabled: true }] },
        settings: { accessPasswordHash: "deadbeef", accessPasswordSalt: "salt" },
      }),
    );
    await waitFor(async () => {
      const list = JSON.parse((await AsyncStorage.getItem("luna-video-sources")) || "[]");
      expect(list.some((s: any) => s.name === "Chi源")).toBe(true);
    });
    await waitFor(async () => {
      const list = JSON.parse((await AsyncStorage.getItem("luna-live-sources")) || "[]");
      expect(list.some((s: any) => s.name === "Chi直播")).toBe(true);
    });
    expect(await AsyncStorage.getItem("luna-access-lock")).toBeNull();
  });

  it("导入 TVBox：sites→视频源，lives→直播源", async () => {
    const utils = await openImportSheet();
    await pasteAndImport(
      utils,
      JSON.stringify({
        sites: [{ name: "盒源", api: "https://box.example.com/api" }],
        lives: [{ name: "盒直播", url: "https://box.example.com/live.m3u" }],
      }),
    );
    await waitFor(async () => {
      const list = JSON.parse((await AsyncStorage.getItem("luna-video-sources")) || "[]");
      expect(list.some((s: any) => s.name === "盒源")).toBe(true);
    });
    await waitFor(async () => {
      const list = JSON.parse((await AsyncStorage.getItem("luna-live-sources")) || "[]");
      expect(list.some((s: any) => s.name === "盒直播")).toBe(true);
    });
  });

  it("导入自动设默认源（跳过测试源）、忽略代理、字符串追剧补条目", async () => {
    const utils = await openImportSheet();
    await pasteAndImport(
      utils,
      JSON.stringify({
        version: 2,
        sources: [
          { name: "CF测试源", api: "https://cf.example.com/api", enabled: true },
          { name: "暴风资源", api: "https://bf.example.com/api", enabled: true },
        ],
        live: { favorites: ["173859"] },
        settings: { proxyBaseUrl: "https://m3u8-proxy.mutse.top", hlsProxyBaseUrl: "https://m3u8-proxy.mutse.top" },
      }),
    );
    // 默认源自动设到暴风资源而非排第一的 CF测试源
    await waitFor(async () => {
      const list = JSON.parse((await AsyncStorage.getItem("luna-video-sources")) || "[]");
      expect(list.find((s: any) => s.isDefault)?.name).toBe("暴风资源");
    });
    // 导入代理被忽略
    const proxyRaw = (await AsyncStorage.getItem("luna-network-proxy")) || "";
    expect(proxyRaw).not.toContain("mutse");
    // 字符串追剧 ID 入列并补齐条目
    await waitFor(async () => {
      const wl = JSON.parse((await AsyncStorage.getItem("luna-watchlist")) || "[]");
      expect(wl).toContain("cms-173859");
    });
    await waitFor(async () => {
      const items = JSON.parse((await AsyncStorage.getItem("luna-imported-items")) || "[]");
      expect(items.some((x: any) => x.id === "cms-173859" && x.title === "两京十五日")).toBe(true);
    });
  });

  it("恢复出厂（组件级）：确认后调用 onFactoryReset 并清空 luna-* 存储", async () => {
    const onFactoryReset = jest.fn();
    const utils = await render(
      <Harness initial={{ videoSources: [{ id: "s1", name: "测试源", api: "https://cms.example.com/api", enabled: true }] }}>
        {(ctx) => <DataPage ctx={ctx} onFactoryReset={onFactoryReset} />}
      </Harness>,
    );
    await waitFor(() => utils.getByLabelText("恢复出厂设置"));
    await fireEvent.press(utils.getByLabelText("恢复出厂设置"));
    await waitFor(() => utils.getByLabelText("确认恢复出厂"));
    await fireEvent.press(utils.getByLabelText("确认恢复出厂"));
    await waitFor(() => expect(onFactoryReset).toHaveBeenCalledTimes(1));
    await waitFor(async () => expect(await AsyncStorage.getItem("luna-video-sources")).toBeNull());
    expect(await AsyncStorage.getItem("luna-disclaimer-accepted")).toBeNull();
  });

  // 保留 App 级渲染：「回到使用声明」是 App 层状态（disclaimerAccepted/语言回跟随系统），
  // 组件级无法验证，故此 1 项仍整 App 渲染全流程覆盖
  it("恢复出厂：清空源并回到使用声明", async () => {
    await AsyncStorage.setItem(
      "luna-video-sources",
      JSON.stringify([{ id: "s1", name: "测试源", api: "https://cms.example.com/api", enabled: true }]),
    );
    const utils = await render(<App />);
    await waitFor(() => utils.getByLabelText("我的"));
    await fireEvent.press(utils.getByLabelText("我的"));
    await waitFor(() => utils.getByText("偏好与系统配置"));
    await fireEvent.press(utils.getByLabelText("数据与配置"));
    await waitFor(() => utils.getByLabelText("恢复出厂设置"));
    await fireEvent.press(utils.getByLabelText("恢复出厂设置"));
    await waitFor(() => utils.getByLabelText("确认恢复出厂"));
    await fireEvent.press(utils.getByLabelText("确认恢复出厂"));
    // 恢复出厂后语言回跟随系统（测试环境系统语言为英文）
    await waitFor(() => expect(utils.queryByText("使用声明") || utils.queryByText("Terms of Use")).not.toBeNull());
    await waitFor(async () => expect(JSON.parse((await AsyncStorage.getItem("luna-video-sources")) || "[]")).toEqual([]));
  });
});


describe("导出格式根治", () => {
  it("sources=视频源、live.sources=直播源、favorites=追剧全量条目", () => {
    const ctx: any = {
      importedItems: [{ id: "cms-1", title: "导入剧" }],
      watchHistory: [{ id: "cms-2", title: "历史追剧" }, { id: "cms-3", title: "非追剧历史" }],
      myWatchlist: ["cms-1", "cms-2"],
      videoSources: [{ id: "v1", name: "暴风资源", api: "https://bf.example.com/api", enabled: true }],
      liveSources: [{ id: "l1", name: "直播源", m3u: "https://live.example.com/all.m3u", epg: "", enabled: true }],
      searchHistory: [],
      tvboxSubs: [],
      liveFavorites: [],
      liveRecent: [],
      themeMode: "dark",
      langSetting: "system",
      autoPlay: false,
      loopSingle: false,
      autoSkip: true,
      subtitlesOn: true,
      quality: "1080P",
      speed: 1,
      subtitleUrl: "",
      recentSubtitleUrls: [],
      adultFilter: true,
      hideAdultSource: false,
      recommendOn: true,
      doubanEndpoint: "",
      doubanDisplayType: "movie",
      doubanMovieTags: [],
      doubanTvTags: [],
      adFilter: false,
      filterRules: [],
      networkProxy: { general: "", hls: "", auth: false },
      qosEnabled: false,
    };
    const out: any = buildExportJson(ctx);
    expect(out.sources.map((x: any) => x.name)).toEqual(["暴风资源"]);
    expect(out.live.sources.map((x: any) => x.m3u)).toEqual(["https://live.example.com/all.m3u"]);
    expect(out.favorites.map((x: any) => x.id).sort()).toEqual(["cms-1", "cms-2"]);
  });
});
