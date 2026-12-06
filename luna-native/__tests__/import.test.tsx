import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App from "../App";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const mockFetch = jest.fn(async (url: string) => {
  const rawU = String(url);
  const u = rawU.includes("/proxy?url=") ? decodeURIComponent(rawU.split("/proxy?url=")[1]) : rawU;
  if (u.includes("search_subjects")) {
    return { ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" };
  }
  return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
});

beforeEach(async () => {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  (globalThis as any).fetch = mockFetch;
  mockFetch.mockClear();
});

const openImportSheet = async (utils: any) => {
  await waitFor(() => expect(utils.getByLabelText("我的")).toBeTruthy());
  await fireEvent.press(utils.getByLabelText("我的"));
  await waitFor(() => expect(utils.getByText("偏好与系统配置")).toBeTruthy());
  await fireEvent.press(utils.getByLabelText("数据与配置"));
  await waitFor(() => expect(utils.getByLabelText("导入配置")).toBeTruthy());
  await fireEvent.press(utils.getByLabelText("导入配置"));
  await waitFor(() => expect(utils.getByLabelText("粘贴 JSON 文本")).toBeTruthy());
};

const pasteAndImport = async (utils: any, json: string) => {
  await fireEvent.changeText(utils.getByLabelText("粘贴 JSON 文本"), json);
  await fireEvent.press(utils.getByLabelText("导入 JSON"));
};

describe("数据与配置导入导出（批次 4）", () => {
  it("导入 Luna v2：视频源与设置（主题/连播）生效", async () => {
    const utils = await render(<App />);
    await openImportSheet(utils);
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

  it("导入 ChiTV：视频源与直播源都进来，密码哈希绝不导入", async () => {
    const utils = await render(<App />);
    await openImportSheet(utils);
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
    const utils = await render(<App />);
    await openImportSheet(utils);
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

  it("恢复出厂：清空源并回到使用声明", async () => {
    await AsyncStorage.setItem(
      "luna-video-sources",
      JSON.stringify([{ id: "s1", name: "测试源", api: "https://cms.example.com/api", enabled: true }]),
    );
    const utils = await render(<App />);
    await waitFor(() => expect(utils.getByLabelText("我的")).toBeTruthy());
    await fireEvent.press(utils.getByLabelText("我的"));
    await waitFor(() => expect(utils.getByText("偏好与系统配置")).toBeTruthy());
    await fireEvent.press(utils.getByLabelText("数据与配置"));
    await waitFor(() => expect(utils.getByLabelText("恢复出厂设置")).toBeTruthy());
    await fireEvent.press(utils.getByLabelText("恢复出厂设置"));
    await waitFor(() => expect(utils.getByLabelText("确认恢复出厂")).toBeTruthy());
    await fireEvent.press(utils.getByLabelText("确认恢复出厂"));
    // 恢复出厂后语言回跟随系统（测试环境系统语言为英文）
    await waitFor(() => expect(utils.queryByText("使用声明") || utils.queryByText("Terms of Use")).toBeTruthy());
    await waitFor(async () => expect(JSON.parse((await AsyncStorage.getItem("luna-video-sources")) || "[]")).toEqual([]));
  });
});
