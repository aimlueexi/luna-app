// 视觉守卫（任务 6）：双主题 token / 三语言深层页文案 / 关键页面结构守卫。
//
// 方案：无真机截图管线时，用组件级渲染树做结构级守卫——
//   1) 主题 token 子集小快照 + 关键色值硬断言 + 明暗对比方向断言；
//   2) zh-CN/zh-TW/en 三语渲染 ProfileHome/PlaybackPage/HubPage，硬断言关键文案
//      （不经 tr() 取期望值，避免词典改错时测试跟着一起错）；
//   3) 关键结构（菜单行齐全、Hub 三 tab + 概览卡计数、PosterCard 角标/爱心/进度条）
//      与样式 token（字号/圆角/主题色）从渲染树 props 提取断言。
// 局限（非像素级）：抓得了结构缺失、文案丢失/串语言、token 漂移、字号圆角被改；
// 抓不了像素挤压、截断、重叠、真机字体渲染差异——那些仍需真机截图走查。
// 禁止整树大快照：只快照 token 子集与菜单 label 列表这类小体积对象。
import { fireEvent, render } from "@testing-library/react-native";
import { describe, expect, it, jest } from "@jest/globals";
import { StyleSheet } from "react-native";
import { makeCtx } from "./ctx-fixture";
import { HubPage } from "../src/Hub";
import { PosterCard } from "../src/PosterCard";
import { PlaybackPage, ProfileHome } from "../src/Profile";
import { ThemeContext, darkTokens, getTokens, lightTokens, resolveTheme, type ThemeTokens } from "../src/theme";
import type { LangCode } from "../src/i18n";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const flat = (node: any) => StyleSheet.flatten(node.props.style) as any;

// RNTL v14 无 UNSAFE_getAllByType：从 container 递归收集全部实例的扁平样式
const allStyles = (container: any): any[] => {
  const out: any[] = [];
  const walk = (node: any) => {
    if (!node || typeof node !== "object") return;
    if (node.props?.style) out.push(StyleSheet.flatten(node.props.style));
    (node.children || []).forEach(walk);
  };
  walk(container);
  return out;
};

// sRGB 相对亮度，用于断言明暗方向（深色底应暗于浅色底、文字与底色拉开）
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
};

describe("双主题 token 守卫", () => {
  it("关键色值硬断言：品牌紫/蓝两主题一致，底/面/字/选中态各守其值", () => {
    expect(darkTokens).toMatchObject({
      bg: "#0B0F2A", surface: "#0F172A", text: "#F1F5F9", muted: "#94A3B8",
      purple: "#7A3BFF", blue: "#00C6FF", selected: "#7A3BFF", tabActive: "#9D6BFF",
      accentText: "#00C6FF", textOnMedia: "#FFFFFF", playerBg: "#000000",
    });
    expect(lightTokens).toMatchObject({
      bg: "#F5F5F7", surface: "#FFFFFF", text: "#1D1D1F", muted: "#6E6E73",
      purple: "#7A3BFF", blue: "#00C6FF", selected: "#1D1D1F", tabActive: "#7A3BFF",
      link: "#0066CC", accentText: "#7A3BFF", textOnMedia: "#FFFFFF", playerBg: "#000000",
    });
    // 图上/视频上文字两主题恒白（dark-surface 语义），品牌色不随主题漂移
    expect(lightTokens.textOnMedia).toBe(darkTokens.textOnMedia);
    expect(lightTokens.purple).toBe(darkTokens.purple);
    expect(lightTokens.blue).toBe(darkTokens.blue);
  });

  it("token 子集小快照 + 两套 key 集合一致且无空值", () => {
    const pick = (t: ThemeTokens) => ({
      bg: t.bg, surface: t.surface, surface2: t.surface2, text: t.text, text2: t.text2,
      muted: t.muted, purple: t.purple, blue: t.blue, border: t.border,
      selected: t.selected, tabActive: t.tabActive, link: t.link, accentText: t.accentText,
    });
    expect({ dark: pick(darkTokens), light: pick(lightTokens) }).toMatchSnapshot();
    expect(Object.keys(lightTokens).sort()).toEqual(Object.keys(darkTokens).sort());
    for (const t of [darkTokens, lightTokens]) {
      for (const v of Object.values(t)) {
        expect(typeof v).toBe("string");
        expect(v.length).toBeGreaterThan(0);
      }
    }
  });

  it("明暗方向与文字对比：深底暗于浅底，两主题正文与底色亮度差足够", () => {
    expect(luminance(darkTokens.bg)).toBeLessThan(0.02);
    expect(luminance(lightTokens.bg)).toBeGreaterThan(0.85);
    expect(Math.abs(luminance(darkTokens.text) - luminance(darkTokens.bg))).toBeGreaterThan(0.7);
    expect(Math.abs(luminance(lightTokens.text) - luminance(lightTokens.bg))).toBeGreaterThan(0.7);
    expect(getTokens("light")).toBe(lightTokens);
    expect(getTokens("dark")).toBe(darkTokens);
    expect(resolveTheme("system", "light")).toBe("light");
    expect(resolveTheme("system", null)).toBe("dark");
  });
});

// 三语关键文案（硬编码期望，词典被改错/串语言时本守卫变红）
const MENU: Record<LangCode, { title: string; common: string; system: string; rows: string[] }> = {
  "zh-CN": {
    title: "我的", common: "常用", system: "系统与维护",
    rows: ["播放与外观", "推荐与过滤", "语言", "直播源管理", "视频源管理", "TVBox 配置订阅", "访问保护", "网络与代理", "数据与配置", "关于与隐私"],
  },
  "zh-TW": {
    title: "我的", common: "常用", system: "系統與維護",
    rows: ["播放與外觀", "推薦與過濾", "語言", "直播源管理", "視頻源管理", "TVBox 配置訂閱", "訪問保護", "網絡與代理", "數據與配置", "關於與隱私"],
  },
  en: {
    title: "Me", common: "Common", system: "System & maintenance",
    rows: ["Playback & appearance", "Recommendations & filters", "Language", "Live sources", "Video sources", "TVBox subscriptions", "Access protection", "Network & proxy", "Data & config", "About & privacy"],
  },
};

describe("ProfileHome 三语言菜单结构", () => {
  for (const lang of ["zh-CN", "zh-TW", "en"] as LangCode[]) {
    it(`${lang}：标题/两分区/十行菜单齐全，菜单 label 列表快照`, async () => {
      const onOpenPage = jest.fn();
      const ctx = makeCtx({ lang, langSetting: lang });
      const ui = await render(
        <ThemeContext.Provider value={darkTokens}>
          <ProfileHome ctx={ctx} onOpenPage={onOpenPage} />
        </ThemeContext.Provider>,
      );
      expect(ui.getByText(MENU[lang].title)).toBeTruthy();
      expect(ui.getByText(MENU[lang].common)).toBeTruthy();
      expect(ui.getByText(MENU[lang].system)).toBeTruthy();
      // 每行都可按 label 定位（缺行/改名即红），且点按路由到对应子页 id
      for (const label of MENU[lang].rows) {
        expect(ui.getByLabelText(label)).toBeTruthy();
      }
      expect(MENU[lang].rows).toMatchSnapshot();
      await fireEvent.press(ui.getByLabelText(MENU[lang].rows[0]));
      expect(onOpenPage).toHaveBeenCalledWith("playback");
      await fireEvent.press(ui.getByLabelText(MENU[lang].rows[9]));
      expect(onOpenPage).toHaveBeenCalledWith("about");
      // 菜单行触达高度与字号守卫（挤压/改小字号的早期信号）
      expect(flat(ui.getByLabelText(MENU[lang].rows[0])).minHeight).toBe(52);
      expect(flat(ui.getByText(MENU[lang].rows[0]))).toMatchObject({ fontSize: 15, color: darkTokens.text });
    });
  }

  it("浅色主题渲染：标题/菜单文字走浅色 token，概览卡存在", async () => {
    const ctx = makeCtx({ theme: lightTokens, resolvedTheme: "light" });
    const ui = await render(
      <ThemeContext.Provider value={lightTokens}>
        <ProfileHome ctx={ctx} onOpenPage={jest.fn()} />
      </ThemeContext.Provider>,
    );
    expect(flat(ui.getByText("我的"))).toMatchObject({ fontSize: 20, fontWeight: "700", color: "#1D1D1F" });
    expect(flat(ui.getByText("播放与外观"))).toMatchObject({ fontSize: 15, color: "#1D1D1F" });
    expect(ui.getByText("系统概览")).toBeTruthy();
    expect(ui.getByText("偏好与系统配置")).toBeTruthy();
  });
});

const PLAYBACK: Record<LangCode, string[]> = {
  "zh-CN": ["自动连播下一集", "单集循环", "主题", "浅色", "深色"],
  "zh-TW": ["自動連播下一集", "單集循環", "主題", "淺色", "深色"],
  en: ["Autoplay next episode", "Loop episode", "Theme", "Light", "Dark"],
};

describe("PlaybackPage 深层页三语言文案", () => {
  for (const lang of ["zh-CN", "zh-TW", "en"] as LangCode[]) {
    it(`${lang}：连播/循环开关与主题三选文案存在，开关 role 与状态正确`, async () => {
      const ctx = makeCtx({ lang, langSetting: lang, autoPlay: true, loopSingle: false, themeMode: "dark" });
      const ui = await render(
        <ThemeContext.Provider value={darkTokens}>
          <PlaybackPage ctx={ctx} />
        </ThemeContext.Provider>,
      );
      for (const label of PLAYBACK[lang]) {
        expect(ui.getAllByText(label).length).toBeGreaterThan(0);
      }
      const autoplay = ui.getAllByLabelText(PLAYBACK[lang][0]).find((n: any) => n.props.accessibilityRole === "switch");
      expect(autoplay!.props.accessibilityRole).toBe("switch");
      expect(autoplay!.props.accessibilityState).toMatchObject({ checked: true });
      const darkRadio = ui.getByLabelText(PLAYBACK[lang][4]);
      expect(darkRadio.props.accessibilityRole).toBe("radio");
      expect(darkRadio.props.accessibilityState).toMatchObject({ checked: true });
    });
  }
});

const HUB: Record<LangCode, { title: string; overview: string; tabs: string[] }> = {
  "zh-CN": { title: "追剧", overview: "片单与记录", tabs: ["追剧", "继续看", "历史"] },
  "zh-TW": { title: "追劇", overview: "片單與記錄", tabs: ["追劇", "繼續看", "歷史"] },
  en: { title: "Watchlist", overview: "Library & records", tabs: ["Watchlist", "Continue", "History"] },
};

describe("HubPage 结构守卫（三 tab + 概览卡）", () => {
  const item = {
    id: "h1", title: "守卫剧", poster: "", category: "电视剧", progress: 40,
    currentEpisode: 2, episodes: 10, watchedAt: Date.now(), timeLeft: "",
    episodeUrls: ["https://a.com/1.m3u8"],
  };
  for (const lang of ["zh-CN", "zh-TW", "en"] as LangCode[]) {
    it(`${lang}：概览卡无计数 pill、三 tab 齐全，分区计数在标题行，tab 选中态可切换`, async () => {
      const ctx = makeCtx({ lang, langSetting: lang, watchHistory: [item], myWatchlist: ["h1"] });
      const ui = await render(
        <ThemeContext.Provider value={darkTokens}>
          <HubPage ctx={ctx} pool={[item]} freshPool={[]} />
        </ThemeContext.Provider>,
      );
      expect(ui.getByText(HUB[lang].overview)).toBeTruthy();
      // 新基线：统计 pill 已删（与 tab 重复）；计数只在分区标题行
      for (const label of HUB[lang].tabs) {
        expect(ui.queryByLabelText(`1 ${label}`)).toBeNull();
      }
      expect(ui.getByText(lang === "en" ? "1 titles" : "共 1 部")).toBeTruthy();
      const tabs = ui.getAllByRole("tab");
      expect(tabs.map((t: any) => t.props.accessibilityLabel)).toEqual(HUB[lang].tabs);
      expect(tabs[0].props.accessibilityState).toMatchObject({ selected: true });
      await fireEvent.press(tabs[2]);
      expect(ui.getAllByRole("tab")[2].props.accessibilityState).toMatchObject({ selected: true });
      // tab 胶囊圆角/最小高度守卫
      expect(flat(ui.getAllByRole("tab")[0])).toMatchObject({ borderRadius: 999, minHeight: 44 });
    });
  }
});

describe("PosterCard 角标/已追标记/进度条样式 token", () => {
  const item = { id: "p1", title: "海报片", poster: "", category: "电影", progress: 40, currentUpdate: "更新至3集" };
  for (const [name, tokens] of [["dark", darkTokens], ["light", lightTokens]] as const) {
    it(`${name}：卡宽/海报圆角/标题字号与主题色、源角标、已追标记、进度填充`, async () => {
      const onToggle = jest.fn();
      const ui = await render(
        <ThemeContext.Provider value={tokens}>
          <PosterCard
            item={item}
            showProgress
            sourceBadge="暴风"
            isWatchlisted
            toggleLabel="取消追剧"
            onToggleWatchlist={onToggle}
            onPress={jest.fn()}
          />
        </ThemeContext.Provider>,
      );
      expect(flat(ui.getByLabelText("海报片"))).toMatchObject({ width: 112 });
      expect(flat(ui.getByText("海报片"))).toMatchObject({ fontSize: 13, color: tokens.text });
      expect(flat(ui.getByText("更新至3集"))).toMatchObject({ fontSize: 13, color: tokens.muted });
      // 源角标：深底白字小字（两主题一致的图上语义）；token 化后
      // #fff→textOnMedia（#FFFFFF 等值，零像素变化）
      expect(tokens.textOnMedia).toBe("#FFFFFF");
      expect(flat(ui.getByText("暴风"))).toMatchObject({ fontSize: 11, color: tokens.textOnMedia });
      // 已追小标记：20 圆标记右上角，不可点（心形全删，第二批）
      expect(flat(ui.getByTestId("watchlist-marker", { includeHiddenElements: true }))).toMatchObject({
        position: "absolute", top: 6, right: 6, width: 20, height: 20, borderRadius: 10,
      });
      expect(ui.getByTestId("watchlist-marker", { includeHiddenElements: true }).props.pointerEvents).toBe("none");
      await fireEvent.press(ui.getByTestId("watchlist-marker", { includeHiddenElements: true }));
      expect(onToggle).not.toHaveBeenCalled();
      // 进度填充：宽度 = progress%，颜色 = 品牌紫 token
      const fills = allStyles(ui.container).filter((s: any) => s && s.width === "40%");
      expect(fills).toHaveLength(1);
      expect(fills[0]).toMatchObject({ height: 3, backgroundColor: tokens.purple });
      // 海报容器圆角 14（在渲染树里找 112x168 的容器）
      const wraps = allStyles(ui.container).filter((s: any) => s && s.width === 112 && s.height === 168);
      expect(wraps).toHaveLength(1);
      expect(wraps[0]).toMatchObject({ borderRadius: 14, backgroundColor: tokens.surface2 });
    });
  }
});
