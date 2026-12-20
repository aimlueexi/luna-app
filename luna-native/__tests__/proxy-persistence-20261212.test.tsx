// QA 基线（阶段3，代理持久化，2026-12-12 真机反馈）：
// 现象：手动填 https://m3u8-proxy.mutse.top 保存后功能有效、无保存提示，
//   重进 App 通用代理变空。
// QA 约定（Developer 按此实现）：
//   用户手动填写并保存的代理（包括 mutse 地址本身）必须持久化，
//   重启后原样保留并注入数据层；不得因地址等于历史默认值而在
//   启动加载时被清空。其他代理地址同样保留。保存须有可见提示。
//   坏数据（坏 JSON / 字段类型错误）回默认空值且不崩溃。
// 性能：App 级渲染 5 次，条件等待，无真实长等待。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App from "../App";
import { installFetch, jsonRes, makeFetchMock } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const mockFetch = makeFetchMock(async () => jsonRes({ subjects: [], list: [], class: [] }));

beforeEach(async () => {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  installFetch(mockFetch);
});

afterEach(async () => {
  await act(async () => { cleanup(); });
});

const openNetworkPage = async (u: any) => {
  await waitFor(() => u.getByLabelText("我的"));
  await fireEvent.press(u.getByLabelText("我的"));
  await waitFor(() => u.getByLabelText("网络与代理"));
  await fireEvent.press(u.getByLabelText("网络与代理"));
  await waitFor(() => u.getByLabelText("通用代理"));
  return u.getByLabelText("通用代理");
};

const saveAndReenter = async (u: any, url: string) => {
  const input = await openNetworkPage(u);
  await fireEvent.changeText(input, url);
  await fireEvent.press(u.getByLabelText("保存代理设置"));
  // Toast 2.4s 过期：同步断言，不 waitFor 轮询碰运气
  u.getByText("代理设置已保存");
  await waitFor(async () => {
    const v = JSON.parse((await AsyncStorage.getItem("luna-network-proxy")) || "null");
    expect(v?.general).toBe(url);
  });
  await act(async () => { cleanup(); });
  const u2 = await render(<App />);
  const input2 = await openNetworkPage(u2);
  await waitFor(() => expect(input2.props.value).toBe(url));
};

describe("代理持久化：手动保存重进保留", () => {
  it("P1 手动填 mutse 代理保存后重进保留", async () => {
    const u = await render(<App />);
    await saveAndReenter(u, "https://m3u8-proxy.mutse.top");
  });

  it("P2 手动填其他代理保存后重进保留", async () => {
    const u = await render(<App />);
    await saveAndReenter(u, "https://proxy.example.com");
  });

  it("P3 坏代理 JSON 回默认空值不崩溃", async () => {
    await AsyncStorage.setItem("luna-network-proxy", "{broken");
    const u = await render(<App />);
    const input = await openNetworkPage(u);
    expect(input.props.value).toBe("");
  });

  it("P4 代理字段类型错误回默认空值不崩溃", async () => {
    await AsyncStorage.setItem(
      "luna-network-proxy",
      JSON.stringify({ general: 42, hls: null, auth: "yes" }),
    );
    const u = await render(<App />);
    const input = await openNetworkPage(u);
    expect(input.props.value).toBe("");
    expect(u.getByLabelText("HLS 代理").props.value).toBe("");
  });

  it("P5 非法代理地址不保存并提示", async () => {
    const u = await render(<App />);
    const input = await openNetworkPage(u);
    await fireEvent.changeText(input, "not a url");
    await fireEvent.press(u.getByLabelText("保存代理设置"));
    await waitFor(() => u.getByText("请输入有效的代理地址"));
    const v = JSON.parse((await AsyncStorage.getItem("luna-network-proxy")) || "null");
    expect(v?.general ?? "").toBe("");
  });

  it("P6 尾斜杠规范化后落盘", async () => {
    const u = await render(<App />);
    const input = await openNetworkPage(u);
    await fireEvent.changeText(input, "https://m3u8-proxy.mutse.top/");
    await fireEvent.press(u.getByLabelText("保存代理设置"));
    u.getByText("代理设置已保存"); // Toast 同步断言（同上）
    const v = JSON.parse((await AsyncStorage.getItem("luna-network-proxy")) || "null");
    expect(v?.general).toBe("https://m3u8-proxy.mutse.top");
  });
});
