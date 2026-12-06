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

const openProfile = async (utils: any) => {
  await waitFor(() => expect(utils.getByLabelText("我的")).toBeTruthy());
  await fireEvent.press(utils.getByLabelText("我的"));
  await waitFor(() => expect(utils.getByText("偏好与系统配置")).toBeTruthy());
};

describe("我的/设置（批次 4）", () => {
  it("播放与外观：连播开关落盘 + 主题存值 + 字幕 URL 校验与保存", async () => {
    const utils = await render(<App />);
    await openProfile(utils);
    await fireEvent.press(utils.getByLabelText("播放与外观"));
    await waitFor(() => expect(utils.getByText("自动连播下一集")).toBeTruthy());
    await fireEvent.press(utils.getAllByLabelText("自动连播下一集")[0]);
    await waitFor(async () => {
      const prefs = JSON.parse((await AsyncStorage.getItem("luna-playback-settings")) || "{}");
      expect(prefs.autoPlay).toBe(true);
    });
    await fireEvent.press(utils.getByLabelText("浅色"));
    await waitFor(async () => expect(await AsyncStorage.getItem("luna-theme-mode")).toBe("light"));
    // 非法字幕地址被拦截
    await fireEvent.changeText(utils.getByLabelText("默认字幕 URL"), "https://x.com/a.txt");
    await fireEvent.press(utils.getByLabelText("保存"));
    await waitFor(() => expect(utils.getByText("仅支持 .vtt / .srt 字幕地址")).toBeTruthy());
    // 合法 .vtt 保存并进最近列表
    await fireEvent.changeText(utils.getByLabelText("默认字幕 URL"), "https://x.com/a.vtt");
    await fireEvent.press(utils.getByLabelText("保存"));
    await waitFor(() => expect(utils.getByText("字幕地址已保存")).toBeTruthy());
    await waitFor(async () => expect(await AsyncStorage.getItem("luna-subtitle-url")).toBe("https://x.com/a.vtt"));
    await waitFor(async () =>
      expect(JSON.parse((await AsyncStorage.getItem("luna-recent-subtitle-urls")) || "[]")).toContain("https://x.com/a.vtt"),
    );
  });

  it("语言切换即时生效并落盘", async () => {
    const utils = await render(<App />);
    await openProfile(utils);
    await fireEvent.press(utils.getByLabelText("语言"));
    await waitFor(() => expect(utils.getByText("English")).toBeTruthy());
    await fireEvent.press(utils.getByLabelText("English"));
    await waitFor(() => expect(utils.getByLabelText("Home")).toBeTruthy());
    await waitFor(async () => expect(await AsyncStorage.getItem("luna-language")).toBe("en"));
  });

  it("视频源管理：新增校验落盘、设默认、删除", async () => {
    const utils = await render(<App />);
    await openProfile(utils);
    await fireEvent.press(utils.getByLabelText("视频源管理"));
    await waitFor(() => expect(utils.getByLabelText("添加视频源")).toBeTruthy());
    await fireEvent.press(utils.getByLabelText("添加视频源"));
    await waitFor(() => expect(utils.getByLabelText("源名称")).toBeTruthy());
    await fireEvent.changeText(utils.getByLabelText("源名称"), "新源");
    await fireEvent.changeText(utils.getByLabelText("API 地址"), "https://new.example.com/api");
    await fireEvent.press(utils.getByLabelText("保存"));
    await waitFor(() => expect(utils.getByText("新源")).toBeTruthy());
    await waitFor(async () => {
      const list = JSON.parse((await AsyncStorage.getItem("luna-video-sources")) || "[]");
      expect(list).toHaveLength(1);
      expect(list[0].name).toBe("新源");
    });
    await fireEvent.press(utils.getByLabelText("设为默认"));
    await waitFor(async () => {
      const list = JSON.parse((await AsyncStorage.getItem("luna-video-sources")) || "[]");
      expect(list[0].isDefault).toBe(true);
    });
    await fireEvent.press(utils.getByLabelText("删除视频源"));
    await waitFor(() => expect(utils.getByLabelText("确认删除")).toBeTruthy());
    await fireEvent.press(utils.getByLabelText("确认删除"));
    await waitFor(async () => expect(JSON.parse((await AsyncStorage.getItem("luna-video-sources")) || "[]")).toEqual([]));
  });

  it("访问保护：设置密码只存哈希，敏感操作需验证", async () => {
    const utils = await render(<App />);
    await openProfile(utils);
    await fireEvent.press(utils.getByLabelText("访问保护"));
    await waitFor(() => expect(utils.getByLabelText("设置访问密码")).toBeTruthy());
    await fireEvent.press(utils.getByLabelText("设置访问密码"));
    await waitFor(() => expect(utils.getByLabelText("新密码")).toBeTruthy());
    await fireEvent.changeText(utils.getByLabelText("新密码"), "1234");
    await fireEvent.changeText(utils.getByLabelText("确认新密码"), "1234");
    await fireEvent.press(utils.getByLabelText("保存"));
    await waitFor(() => expect(utils.getByText("访问密码已设置")).toBeTruthy());
    const stored = await AsyncStorage.getItem("luna-access-lock");
    expect(stored).toBeTruthy();
    expect(stored).not.toBe("1234");
    // 回到我的 → 数据与配置 → 恢复出厂：先弹验证层
    await fireEvent.press(utils.getByLabelText("返回"));
    await waitFor(() => expect(utils.getByText("偏好与系统配置")).toBeTruthy());
    await fireEvent.press(utils.getByLabelText("数据与配置"));
    await waitFor(() => expect(utils.getByLabelText("恢复出厂设置")).toBeTruthy());
    await fireEvent.press(utils.getByLabelText("恢复出厂设置"));
    await waitFor(() => expect(utils.getByText("验证访问密码")).toBeTruthy());
    await fireEvent.changeText(utils.getByLabelText("访问密码"), "9999");
    await fireEvent.press(utils.getByLabelText("验证并继续"));
    await waitFor(() => expect(utils.getByText("密码不正确")).toBeTruthy());
    await fireEvent.changeText(utils.getByLabelText("访问密码"), "1234");
    await fireEvent.press(utils.getByLabelText("验证并继续"));
    await waitFor(() => expect(utils.getByLabelText("确认恢复出厂")).toBeTruthy());
  });
});
