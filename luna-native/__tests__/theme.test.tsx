// 主题系统（批次 5）：浅色/深色渲染、跟随系统（Appearance mock）、切换落盘。

import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Appearance, StyleSheet } from "react-native";
import App from "../App";
import { darkTokens, getTokens, lightTokens, resolveTheme } from "../src/theme";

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

let schemeListener: ((e: { colorScheme: string | null }) => void) | null = null;

beforeEach(async () => {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  (globalThis as any).fetch = mockFetch;
  mockFetch.mockClear();
  schemeListener = null;
  jest.spyOn(Appearance, "getColorScheme").mockReturnValue("dark");
  jest.spyOn(Appearance, "addChangeListener").mockImplementation(((cb: any) => {
    schemeListener = cb;
    return { remove: jest.fn() };
  }) as any);
});

const rootBg = (utils: any) => StyleSheet.flatten(utils.getByTestId("app-root").props.style)?.backgroundColor;

describe("主题解析纯函数", () => {
  it("resolveTheme 三态：显式浅/深优先，system 跟随系统，未知回深色", () => {
    expect(resolveTheme("light", "dark")).toBe("light");
    expect(resolveTheme("dark", "light")).toBe("dark");
    expect(resolveTheme("system", "light")).toBe("light");
    expect(resolveTheme("system", "dark")).toBe("dark");
    expect(resolveTheme("system", null)).toBe("dark");
    expect(resolveTheme("system", undefined)).toBe("dark");
  });

  it("token 背景色：浅色 #F5F5F7 / 深色 #0B0F2A，选中态浅近黑深品牌紫", () => {
    expect(getTokens("light").bg).toBe("#F5F5F7");
    expect(getTokens("dark").bg).toBe("#0B0F2A");
    expect(lightTokens.selected).toBe("#1D1D1F");
    expect(darkTokens.selected).toBe("#7A3BFF");
    expect(lightTokens.surface).toBe("#FFFFFF");
    expect(lightTokens.text).toBe("#1D1D1F");
  });
});

describe("主题渲染（批次 5）", () => {
  it("存浅色：根容器背景 #F5F5F7", async () => {
    await AsyncStorage.setItem("luna-theme-mode", "light");
    const utils = await render(<App />);
    await waitFor(() => expect(utils.getByText("暂无首页内容")).toBeTruthy());
    await waitFor(() => expect(rootBg(utils)).toBe("#F5F5F7"));
  });

  it("存深色：根容器背景 #0B0F2A", async () => {
    await AsyncStorage.setItem("luna-theme-mode", "dark");
    const utils = await render(<App />);
    await waitFor(() => expect(utils.getByText("暂无首页内容")).toBeTruthy());
    await waitFor(() => expect(rootBg(utils)).toBe("#0B0F2A"));
  });

  it("跟随系统：Appearance 浅色渲染浅色，系统切深色后实时变深色", async () => {
    jest.spyOn(Appearance, "getColorScheme").mockReturnValue("light");
    await AsyncStorage.setItem("luna-theme-mode", "system");
    const utils = await render(<App />);
    await waitFor(() => expect(utils.getByText("暂无首页内容")).toBeTruthy());
    await waitFor(() => expect(rootBg(utils)).toBe("#F5F5F7"));
    expect(schemeListener).toBeTruthy();
    await act(async () => {
      schemeListener?.({ colorScheme: "dark" });
    });
    await waitFor(() => expect(rootBg(utils)).toBe("#0B0F2A"));
  });

  it("设置页切换主题：落盘 luna-theme-mode 且根背景随之变化", async () => {
    await AsyncStorage.setItem("luna-theme-mode", "dark");
    const utils = await render(<App />);
    await waitFor(() => expect(utils.getByLabelText("我的")).toBeTruthy());
    await waitFor(() => expect(rootBg(utils)).toBe("#0B0F2A"));
    await fireEvent.press(utils.getByLabelText("我的"));
    await waitFor(() => expect(utils.getByText("偏好与系统配置")).toBeTruthy());
    await fireEvent.press(utils.getByLabelText("播放与外观"));
    await waitFor(() => expect(utils.getByText("自动连播下一集")).toBeTruthy());
    await fireEvent.press(utils.getByLabelText("浅色"));
    await waitFor(async () => expect(await AsyncStorage.getItem("luna-theme-mode")).toBe("light"));
    await waitFor(() => expect(rootBg(utils)).toBe("#F5F5F7"));
  });
});
