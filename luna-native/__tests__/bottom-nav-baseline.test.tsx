// QA 测试先行（2026-12-11 Lu 确认基线）：底部导航四标签 YouTube 式。
// 选中 Ionicons 填充图标 + 品牌紫标签（深 #9D6BFF / 浅 #7A3BFF）、无胶囊底；
// 未选中 outline 描边 + 灰；无按压效果（Lu 确认：无 ripple、无缩放）；图标 24px；
// 追剧角标保留（99+、0 隐藏）；搜索页打开无标签选中。
// 功能未实现前本文件应失败，失败原因须为功能缺失。
//
// 给 Developer 的可测性约定（实现时按此命名，QA 基线不可擅自改）：
// - 每标签 Pressable testID={`bottom-tab-${id}`}（id: home/category/watchlist/profile），
//   accessibilityLabel 沿用 首页/分类/追剧/我的，accessibilityState={{ selected: boolean }}
// - 图标 Ionicons testID={`bottom-tab-icon-${id}`}，name 选中 home/compass/heart/person、
//   未选中 home-outline/compass-outline/heart-outline/person-outline，size=24
// - 无按压效果：标签 Pressable 无 android_ripple、style 无 transform 缩放
// 注：__tests__/icons.test.ts 现有「不混 Ionicons」守卫与本基线冲突，
// Developer 实现时须同步该守卫（底栏例外），QA 不擅自改旧用例。
import { StyleSheet, Text } from "react-native";
import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App from "../App";
import { installFetch, makeFetchMock } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const mockFetch = makeFetchMock(async (u) => {
  if (u.includes("ac=list") || u.includes("ac=videolist")) {
    return {
      ok: true,
      status: 200,
      json: async () => ({
        list: [{ vod_id: 101, vod_name: "测试片1", vod_pic: "", type_name: "电影", vod_year: 2024, vod_hits: 100, vod_play_url: "https://a.com/1.m3u8" }],
        class: [],
      }),
      text: async () => "",
    };
  }
  if (u.includes("search_subjects")) {
    return { ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" };
  }
  return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
});

const TABS = [
  { id: "home", label: "首页", filled: "home", outline: "home-outline" },
  { id: "category", label: "分类", filled: "compass", outline: "compass-outline" },
  { id: "watchlist", label: "追剧", filled: "heart", outline: "heart-outline" },
  { id: "profile", label: "我的", filled: "person", outline: "person-outline" },
] as const;

async function seed(opts: { theme?: "dark" | "light"; watchlist?: string[] } = {}) {
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem("luna-theme-mode", opts.theme ?? "dark");
  await AsyncStorage.setItem(
    "luna-video-sources",
    JSON.stringify([{ id: "s1", name: "测试源", api: "https://cms.example.com/api", enabled: true, isDefault: true }]),
  );
  if (opts.watchlist) await AsyncStorage.setItem("luna-watchlist", JSON.stringify(opts.watchlist));
}

async function renderApp(opts: Parameters<typeof seed>[0] = {}) {
  await seed(opts);
  const u = await render(<App />);
  await waitFor(() => u.getByLabelText("首页"));
  return u;
}

/** 标签节点：优先 testID 约定，未实现时回落 accessibilityLabel（角标等既有行为可先行验证） */
function tabNode(u: any, id: string): any {
  const t = TABS.find((x) => x.id === id)!;
  const byId = u.queryByTestId(`bottom-tab-${id}`);
  if (byId) return byId;
  const all = u.getAllByLabelText(t.label);
  return all[all.length - 1]; // 底栏在内容之后渲染，取最后一个避开海报爱心等同名 label
}

/** 标签子树内全部 Text 文本 */
function tabTexts(u: any, id: string): string[] {
  const out: string[] = [];
  const walk = (node: any) => {
    if (!node || typeof node !== "object") return;
    const typeName = typeof node.type === "string" ? node.type : node.type?.displayName || node.type?.name || "";
    if (node.type === Text || typeName === "Text") {
      const c = node.props?.children;
      const txt = Array.isArray(c) ? c.filter((x: any) => typeof x === "string" || typeof x === "number").join("") : c != null ? String(c) : "";
      if (txt) out.push(txt);
    }
    (node.children || []).forEach(walk);
  };
  walk(tabNode(u, id));
  return out;
}

/** 标签子树内全部 backgroundColor（查胶囊底残留；排除追剧角标自身底色） */
function tabBgColors(u: any, id: string): string[] {
  const out: string[] = [];
  const textOf = (node: any): string => {
    if (node == null) return "";
    if (typeof node === "string" || typeof node === "number") return String(node);
    return (node.children || []).map(textOf).join("");
  };
  const walk = (node: any) => {
    if (!node || typeof node !== "object") return;
    const flat: any = StyleSheet.flatten(node.props?.style) || {};
    const isBadge = /^\d+\+?$/.test(textOf(node).trim());
    if (flat.backgroundColor && !isBadge) out.push(flat.backgroundColor);
    (node.children || []).forEach(walk);
  };
  walk(tabNode(u, id));
  return out;
}

/** 标签文案颜色（子树内与 label 同文的 Text） */
function tabLabelColor(u: any, id: string, label: string): string | undefined {
  let color: string | undefined;
  const walk = (node: any) => {
    if (!node || typeof node !== "object" || color) return;
    const typeName = typeof node.type === "string" ? node.type : node.type?.displayName || node.type?.name || "";
    if ((node.type === Text || typeName === "Text") && node.props?.children === label) {
      color = (StyleSheet.flatten(node.props?.style) as any)?.color;
      return;
    }
    (node.children || []).forEach(walk);
  };
  walk(tabNode(u, id));
  return color;
}

function expectTabState(u: any, selectedId: string | null, activeColor: string, mutedColor: string) {
  for (const t of TABS) {
    const selected = t.id === selectedId;
    const icon = u.getByTestId(`bottom-tab-icon-${t.id}`);
    expect(icon.props.name).toBe(selected ? t.filled : t.outline);
    expect(icon.props.size).toBe(24);
    expect(icon.props.color).toBe(selected ? activeColor : mutedColor);
    expect(tabLabelColor(u, t.id, t.label)).toBe(selected ? activeColor : mutedColor);
    expect(tabNode(u, t.id).props.accessibilityState?.selected).toBe(selected);
  }
}

beforeEach(async () => {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  installFetch(mockFetch);
});

describe("底部导航 YouTube 式选中态（深色）", () => {
  it("默认首页选中：填充 home+品牌紫 #9D6BFF/24px，其余 outline+灰 #94A3B8，无胶囊底", async () => {
    const u = await renderApp();
    expectTabState(u, "home", "#9D6BFF", "#94A3B8");
    for (const t of TABS) {
      expect(tabBgColors(u, t.id)).toEqual([]);
    }
  });

  it("逐个切换四标签：选中填充/未选中描边随切换互换", async () => {
    const u = await renderApp();
    for (const t of TABS.slice(1)) {
      await fireEvent.press(tabNode(u, t.id));
      expectTabState(u, t.id, "#9D6BFF", "#94A3B8");
    }
    await fireEvent.press(tabNode(u, "home"));
    expectTabState(u, "home", "#9D6BFF", "#94A3B8");
  });

  it("边界：重复点当前标签无异常，仍选中且页面不变", async () => {
    const u = await renderApp();
    await waitFor(() => u.getByText("最新上映"));
    await fireEvent.press(tabNode(u, "home"));
    await fireEvent.press(tabNode(u, "home"));
    expectTabState(u, "home", "#9D6BFF", "#94A3B8");
    u.getByText("最新上映");
  });
});

describe("底部导航浅色主题", () => {
  it("浅色选中品牌紫 #7A3BFF（非近黑）、未选中灰 #6E6E73，无胶囊底", async () => {
    const u = await renderApp({ theme: "light" });
    expectTabState(u, "home", "#7A3BFF", "#6E6E73");
    for (const t of TABS) {
      expect(tabBgColors(u, t.id)).toEqual([]);
    }
  });
});

describe("底部导航按压反馈", () => {
  it("无按压效果：四标签均无 android_ripple、无缩放 transform（Lu 确认只填充切换）", async () => {
    const u = await renderApp();
    for (const t of TABS) {
      const tab = tabNode(u, t.id);
      expect(tab.props.android_ripple).toBeUndefined();
      const flat: any = StyleSheet.flatten(
        typeof tab.props.style === "function" ? tab.props.style({ pressed: true }) : tab.props.style,
      );
      expect(flat.transform ?? []).toEqual([]);
    }
  });
});

describe("追剧角标", () => {
  it("异常：0 条不显示角标（追剧标签内只有文案）", async () => {
    const u = await renderApp({ watchlist: [] });
    expect(tabTexts(u, "watchlist")).toEqual(["追剧"]);
  });

  it("3 条显示角标 3", async () => {
    const u = await renderApp({ watchlist: ["w1", "w2", "w3"] });
    await waitFor(() => expect(tabTexts(u, "watchlist")).toContain("3"));
  });

  it("边界：99 条显示 99，100 条显示 99+", async () => {
    const ids99 = Array.from({ length: 99 }, (_, i) => `w${i}`);
    const u = await renderApp({ watchlist: ids99 });
    await waitFor(() => expect(tabTexts(u, "watchlist")).toContain("99"));
    expect(tabTexts(u, "watchlist")).not.toContain("99+");
  });

  it("边界：100 条显示 99+", async () => {
    const ids100 = Array.from({ length: 100 }, (_, i) => `w${i}`);
    const u = await renderApp({ watchlist: ids100 });
    await waitFor(() => expect(tabTexts(u, "watchlist")).toContain("99+"));
  });
});

describe("搜索页与底部导航选中态", () => {
  it("搜索页打开四标签全 outline、无一选中；点首页退出搜索并恢复选中", async () => {
    const u = await renderApp();
    await fireEvent.press(u.getByLabelText("搜索"));
    await waitFor(() => u.getByPlaceholderText("搜索片名、演员或热播剧..."));
    expectTabState(u, null, "#9D6BFF", "#94A3B8");
    await fireEvent.press(tabNode(u, "home"));
    await waitFor(() => expect(u.queryByPlaceholderText("搜索片名、演员或热播剧...")).toBeNull());
    expectTabState(u, "home", "#9D6BFF", "#94A3B8");
  });
});
