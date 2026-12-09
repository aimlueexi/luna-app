import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App from "../App";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

let fetchRule: ((u: string) => any) | null = null;
const mockFetch = jest.fn(async (url: string) => {
  const rawU = String(url);
  const u = rawU.includes("/proxy?url=") ? decodeURIComponent(rawU.split("/proxy?url=")[1]) : rawU;
  if (fetchRule) return fetchRule(u);
  if (u.includes("search_subjects")) return { ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" };
  return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
});

beforeEach(async () => {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  fetchRule = null;
  (globalThis as any).fetch = mockFetch;
  mockFetch.mockClear();
});

const openPage = async (utils: any, label: string) => {
  await waitFor(() => expect(utils.getByLabelText("我的")).toBeTruthy());
  await fireEvent.press(utils.getByLabelText("我的"));
  await waitFor(() => expect(utils.getByText("偏好与系统配置")).toBeTruthy());
  await fireEvent.press(utils.getByLabelText(label));
};
const storedJson = async (k: string) => JSON.parse((await AsyncStorage.getItem(k)) || "null");

describe("P1：推荐与过滤子页", () => {
  it("P1-6.1 豆瓣推荐/成人过滤开关切换落盘", async () => {
    const utils = await render(<App />);
    await openPage(utils, "推荐与过滤");
    await waitFor(() => expect(utils.getByText("启用豆瓣热门推荐")).toBeTruthy());
    await fireEvent.press(utils.getAllByLabelText("过滤成人内容")[0]);
    await waitFor(async () => expect((await storedJson("luna-recommend-settings"))?.adultFilter).toBe(false));
    await fireEvent.press(utils.getAllByLabelText("启用豆瓣热门推荐")[0]);
    await waitFor(async () => expect((await storedJson("luna-recommend-settings"))?.recommendOn).toBe(false));
  });

  it("P1-6.2 豆瓣接口地址校验（无 scheme 拦截）+ 合法保存落盘 + 自定义标签添加落盘", async () => {
    const utils = await render(<App />);
    await openPage(utils, "推荐与过滤");
    await waitFor(() => expect(utils.getByLabelText("豆瓣接口地址")).toBeTruthy());
    await fireEvent.changeText(utils.getByLabelText("豆瓣接口地址"), "example.com/api");
    await fireEvent.press(utils.getByLabelText("保存"));
    await waitFor(() => expect(utils.getByText("接口地址需以 http:// 或 https:// 开头")).toBeTruthy());
    await fireEvent.changeText(utils.getByLabelText("豆瓣接口地址"), "https://db.example.com/j/search_subjects/");
    await fireEvent.press(utils.getByLabelText("保存"));
    await waitFor(() => expect(utils.getByText("接口地址已保存")).toBeTruthy());
    await waitFor(async () => expect(await AsyncStorage.getItem("luna-douban-endpoint")).toBe("https://db.example.com/j/search_subjects"));
    await fireEvent.changeText(utils.getByLabelText("新标签"), "悬疑佳作");
    await fireEvent.press(utils.getByLabelText("添加"));
    await waitFor(() => expect(utils.getByText("悬疑佳作")).toBeTruthy());
    await waitFor(async () => expect(await storedJson("luna-douban-movie-tags")).toContain("悬疑佳作"));
  });
});

describe("P1：网络与代理子页", () => {
  it("P1-6.3 通用/HLS 代理保存落盘并提示", async () => {
    const utils = await render(<App />);
    await openPage(utils, "网络与代理");
    await waitFor(() => expect(utils.getByLabelText("通用代理")).toBeTruthy());
    await fireEvent.changeText(utils.getByLabelText("通用代理"), "https://proxy.example.com");
    await fireEvent.changeText(utils.getByLabelText("HLS 代理"), "https://hls.example.com");
    await fireEvent.press(utils.getByLabelText("保存代理设置"));
    await waitFor(() => expect(utils.getByText("代理设置已保存")).toBeTruthy());
    await waitFor(async () => {
      const v = await storedJson("luna-network-proxy");
      expect(v.general).toBe("https://proxy.example.com");
      expect(v.hls).toBe("https://hls.example.com");
    });
  });

  it("P1-6.4 未设访问密码时代理鉴权开关禁用不生效", async () => {
    const utils = await render(<App />);
    await openPage(utils, "网络与代理");
    await waitFor(() => expect(utils.getByText("代理鉴权")).toBeTruthy());
    const sw = utils.getAllByLabelText("代理鉴权")[0];
    expect(sw.props.accessibilityState?.disabled).toBe(true);
    await fireEvent.press(sw);
    const v = await storedJson("luna-network-proxy");
    expect(v?.auth).not.toBe(true);
  });
});

describe("P1：关于与隐私子页", () => {
  it("P1-6.5 版本/作者/GitHub 行渲染，隐私说明可打开，检查更新失败提示", async () => {
    fetchRule = (u) => {
      if (u.includes("api.github.com")) return { ok: false, status: 500, json: async () => ({}), text: async () => "" };
      return { ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" };
    };
    const utils = await render(<App />);
    await openPage(utils, "关于与隐私");
    await waitFor(() => expect(utils.getByText("版本号")).toBeTruthy());
    expect(utils.getByText("作者")).toBeTruthy();
    expect(utils.getByText("Lu")).toBeTruthy();
    expect(utils.getByText("aimlueexi/luna-app")).toBeTruthy();
    await fireEvent.press(utils.getByLabelText("检查更新"));
    await waitFor(() => expect(utils.getByText("检查更新失败")).toBeTruthy(), { timeout: 8000 });
    await fireEvent.press(utils.getByLabelText("隐私与服务说明"));
    await waitFor(() => expect(utils.getAllByText("隐私与服务说明").length).toBeGreaterThan(1));
  });
});

describe("P1：TVBox 配置订阅子页", () => {
  it("P1-6.6 URL 导入合并源并记为订阅落盘", async () => {
    fetchRule = (u) => {
      if (u.includes("tvbox.example.com"))
        return {
          ok: true,
          status: 200,
          json: async () => ({}),
          text: async () =>
            JSON.stringify({
              sites: [{ key: "k1", name: "TVBox源", api: "https://tvbox-cms.example.com/api" }],
              lives: [{ name: "TVBox直播", url: "https://live.example.com/tv.m3u" }],
            }),
        };
      return { ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" };
    };
    const utils = await render(<App />);
    await openPage(utils, "TVBox 配置订阅");
    await waitFor(() => expect(utils.getByLabelText("导入 TVBox 配置")).toBeTruthy());
    await fireEvent.press(utils.getByLabelText("导入 TVBox 配置"));
    await waitFor(() => expect(utils.getByLabelText("配置 URL")).toBeTruthy());
    await fireEvent.changeText(utils.getByLabelText("配置 URL"), "https://tvbox.example.com/config.json");
    await fireEvent.press(utils.getByLabelText("从 URL 导入"));
    await waitFor(async () => {
      const subs = await storedJson("luna-tvbox-subs");
      expect(subs).toHaveLength(1);
      expect(subs[0].url).toBe("https://tvbox.example.com/config.json");
    }, { timeout: 8000 });
    await waitFor(async () => {
      const vs = await storedJson("luna-video-sources");
      expect(vs.some((s: any) => s.name === "TVBox源")).toBe(true);
      const ls = await storedJson("luna-live-sources");
      expect(ls.some((s: any) => s.name === "TVBox直播")).toBe(true);
    });
  });

  it("P1-6.7 空链接与非法 scheme 校验拦截，不产生订阅", async () => {
    const utils = await render(<App />);
    await openPage(utils, "TVBox 配置订阅");
    await waitFor(() => expect(utils.getByLabelText("导入 TVBox 配置")).toBeTruthy());
    await fireEvent.press(utils.getByLabelText("导入 TVBox 配置"));
    await waitFor(() => expect(utils.getByLabelText("从 URL 导入")).toBeTruthy());
    await fireEvent.press(utils.getByLabelText("从 URL 导入"));
    await waitFor(() => expect(utils.getByText("请输入配置链接")).toBeTruthy());
    await fireEvent.changeText(utils.getByLabelText("配置 URL"), "ftp://x.example.com/c.json");
    await fireEvent.press(utils.getByLabelText("从 URL 导入"));
    await waitFor(() => expect(utils.getByText("配置链接需以 http:// 或 https:// 开头")).toBeTruthy());
    expect(await storedJson("luna-tvbox-subs")).toEqual([]);
  });
});

describe("P1：直播源管理子页", () => {
  it("P1-6.8 添加直播源校验（空/非法 scheme）+ 合法保存落盘", async () => {
    const utils = await render(<App />);
    await openPage(utils, "直播源管理");
    await waitFor(() => expect(utils.getByLabelText("添加直播源")).toBeTruthy());
    await fireEvent.press(utils.getByLabelText("添加直播源"));
    await waitFor(() => expect(utils.getByLabelText("源名称")).toBeTruthy());
    await fireEvent.press(utils.getByLabelText("保存"));
    await waitFor(() => expect(utils.getByText("请填写源名称与订阅地址")).toBeTruthy());
    await fireEvent.changeText(utils.getByLabelText("源名称"), "新直播");
    await fireEvent.changeText(utils.getByLabelText("M3U 订阅地址"), "ftp://live.example.com/all.m3u");
    await fireEvent.press(utils.getByLabelText("保存"));
    await waitFor(() => expect(utils.getByText("订阅地址需以 http:// 或 https:// 开头")).toBeTruthy());
    await fireEvent.changeText(utils.getByLabelText("M3U 订阅地址"), "https://live.example.com/all.m3u");
    await fireEvent.press(utils.getByLabelText("保存"));
    await waitFor(() => expect(utils.getByText("直播源已添加")).toBeTruthy());
    await waitFor(async () => {
      const ls = await storedJson("luna-live-sources");
      expect(ls).toHaveLength(1);
      expect(ls[0].name).toBe("新直播");
      expect(ls[0].enabled).toBe(true);
    });
  });
});
