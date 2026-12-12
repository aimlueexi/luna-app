// 阶段8审查整改异常用例：竞态/重复导入/撤销原位/通知点条目/锁定共用。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import App from "../App";
import { HubPage } from "../src/Hub";
import { applyImportedConfig, buildExportJson } from "../src/DataConfig";
import { fetchLiveChannels, hasWatchlistUpdate, normalizeQuality, normalizeUrlKey, restoreAt } from "../src/data";
import { getLockFail, mergeLockFail, recordLockFail, resetLockFail } from "../src/lockFail";
import { backGuardOpen, pushBackGuard } from "../src/Sheet";
import { makeCtx } from "./ctx-fixture";
import { unwrapProxyUrl } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-video", () => {
  const React = require("react"); const { View } = require("react-native");
  const player: any = { currentTime: 0, duration: 100, volume: 1, playbackRate: 1, loop: false, maxResolution: null, availableVideoTracks: [], availableSubtitleTracks: [], play: jest.fn(), pause: jest.fn(), replace: jest.fn(), addListener: jest.fn(() => ({ remove: jest.fn() })) };
  return { useVideoPlayer: jest.fn((_s: any, setup?: any) => { if (setup) setup(player); return player; }), VideoView: React.forwardRef((p: any, r: any) => { React.useImperativeHandle(r, () => ({})); return <View {...p} />; }), isPictureInPictureSupported: () => false };
});
let fetchRule: ((u: string) => any) | null = null;
const mockFetch = jest.fn(async (url: string) => { if (fetchRule) return fetchRule(unwrapProxyUrl(url)); throw new TypeError("Network request failed"); });
const jsonRes = (b: any) => ({ ok: true, status: 200, json: async () => b, text: async () => "" });
const textRes = (b: string) => ({ ok: true, status: 200, json: async () => ({}), text: async () => b });
const deferred = <T,>() => { let resolve!: (v: T) => void; const promise = new Promise<T>((res) => { resolve = res; }); return { promise, resolve }; };
const src = (i: number) => ({ id: `s${i}`, name: `源${i}`, api: `https://cms-${i}.example.com/api`, enabled: true, isDefault: i === 0 });
const hist = (id: string, title: string, extra: any = {}) => ({ id, title, poster: "", category: "电视剧", rating: "", year: "2026", currentUpdate: "更新第3集", description: "", episodes: 3, currentEpisode: 2, progress: 40, watchedAt: Date.now(), timeLeft: "还剩20分钟", episodeUrls: ["https://a.com/1.m3u8"], cmsId: id.replace("cms-", ""), cmsSourceApi: "https://cms-0.example.com/api", ...extra });

beforeEach(async () => {
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  fetchRule = null; (globalThis as any).fetch = mockFetch; resetLockFail();
});
afterEach(async () => { await act(async () => { cleanup(); }); });

describe("审查整改", () => {
  it("H1 直播两源先后返回都显示（先到触发重渲染不取消后到）", async () => {
    await AsyncStorage.setItem("luna-video-sources", JSON.stringify([src(0)]));
    await AsyncStorage.setItem("luna-live-sources", JSON.stringify([
      { id: "l1", name: "源一", m3u: "https://l1.example.com/a.m3u", enabled: true },
      { id: "l2", name: "源二", m3u: "https://l2.example.com/b.m3u", enabled: true },
    ]));
    const d1 = deferred<any>(); const d2 = deferred<any>();
    fetchRule = (u) => {
      if (u.includes("l1.example.com")) return d1.promise;
      if (u.includes("l2.example.com")) return d2.promise;
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("ac=")) return jsonRes({ list: [{ vod_id: 901, vod_name: "片901", vod_pic: "", vod_play_url: "第1集$https://a.com/1.m3u8" }], class: [], pagecount: 1 });
      return jsonRes({});
    };
    const u = await render(<App />);
    await act(async () => { d2.resolve(textRes("#EXTM3U\n#EXTINF:-1,频道二\nhttps://l2.example.com/2.m3u8\n")); });
    await waitFor(() => u.getByText("频道二"));
    await act(async () => { d1.resolve(textRes("#EXTM3U\n#EXTINF:-1,频道一\nhttps://l1.example.com/1.m3u8\n")); });
    await waitFor(() => { u.getByText("频道一"); u.getByText("频道二"); });
  });

  it("H2/L2 锁定计数合并取 max、满5锁定落盘", async () => {
    mergeLockFail({ count: 3, until: 0 });
    mergeLockFail({ count: 1, until: 0 });
    expect(getLockFail().count).toBe(3);
    recordLockFail(); const r = recordLockFail();
    expect(r.justLocked).toBe(true);
    expect(JSON.parse((await AsyncStorage.getItem("luna-lock-fail"))!).until).toBeGreaterThan(Date.now());
  });

  it("H3/M4 重复导入不翻倍：尾斜杠源/混合收藏/非法live/字段保留", () => {
    let video: any[] = []; let live: any[] = []; let wl: string[] = []; let imported: any[] = []; let liveFavs: any[] = [];
    const apply = (v: any) => (x: any) => { const n = typeof x === "function" ? x(v()) : x; return n; };
    const ctx: any = makeCtx({
      videoSources: [], liveSources: [], myWatchlist: [], importedItems: [], liveFavorites: [],
      setVideoSources: (x: any) => { video = typeof x === "function" ? x(video) : x; },
      setLiveSources: (x: any) => { live = typeof x === "function" ? x(live) : x; },
      setMyWatchlist: (x: any) => { wl = typeof x === "function" ? x(wl) : x; },
      setImportedItems: (x: any) => { imported = typeof x === "function" ? x(imported) : x; },
      setLiveFavorites: (x: any) => { liveFavs = typeof x === "function" ? x(liveFavs) : x; },
    });
    const cfg = {
      version: 2,
      sources: [{ name: "源A", api: "https://CMS.example.com/api/", enabled: true }],
      favorites: [{ id: "cms-901", title: "片901", category: "电影", currentUpdate: "更新第9集", episodes: 9, currentEpisode: 4, episodeUrls: ["https://a.com/9.m3u8"], cmsSourceApi: "https://cms.example.com/api" }],
      live: {
        sources: [{ name: "直播A", m3u: "https://live.example.com/a.m3u/" }, { name: "坏", m3u: "notaurl" }],
        favorites: ["902", { name: "频道X", m3u: "https://live.example.com/x.m3u8" }, { name: "坏频道", m3u: "ftp://x" }],
      },
    };
    applyImportedConfig(ctx, JSON.parse(JSON.stringify(cfg)));
    // 第二次导入同一份（ctx 快照更新为已导入状态）
    Object.assign(ctx, { videoSources: video, liveSources: live, myWatchlist: wl, importedItems: imported, liveFavorites: liveFavs });
    const r2 = applyImportedConfig(ctx, JSON.parse(JSON.stringify(cfg)));
    expect(video.length).toBe(1); expect(live.length).toBe(1);
    expect(wl.filter((id) => id === "cms-901").length).toBe(1);
    expect(imported[0].category).toBe("电影"); expect(imported[0].currentEpisode).toBe(4);
    expect(liveFavs.map((f: any) => f.name)).toEqual(["频道X"]);
    expect(r2.video + r2.live).toBe(0);
    expect(normalizeUrlKey("https://A.com/api/")).toBe(normalizeUrlKey("https://a.com/api"));
  });

  it("M1 撤销原位置+合并恢复（restoreAt 与 Hub 历史单删）", async () => {
    expect(restoreAt(["a", "c", "d"], "b", 1, (x) => x)).toEqual(["a", "b", "c", "d"]);
    let history = [hist("cms-1", "片一"), hist("cms-2", "片二"), hist("cms-3", "片三")];
    let toastAction: any = null;
    const ctx = makeCtx({
      watchHistory: history as any, myWatchlist: [],
      setWatchHistory: (x: any) => { history = typeof x === "function" ? x(history) : x; },
      showToast: (_m: string, _k?: any, a?: any) => { toastAction = a; },
    });
    const u = await render(<HubPage ctx={ctx} pool={[]} freshPool={[]} />);
    await fireEvent.press(u.getByLabelText("历史"));
    const dels = u.getAllByLabelText("删除记录");
    await fireEvent.press(dels[1]);
    expect(history.map((h) => h.id)).toEqual(["cms-1", "cms-3"]);
    expect(toastAction?.label).toBe("撤销");
    history = [hist("cms-9", "新片"), ...history]; // 撤销期间新增不被覆盖
    await act(async () => { toastAction.onPress(); });
    expect(history.map((h) => h.id)).toContain("cms-9");
    expect(history.map((h) => h.id)).toContain("cms-2");
  });

  it("M2/M3 角标共用派生、画质白名单", () => {
    const history = [hist("cms-1", "片一")];
    expect(hasWatchlistUpdate("cms-1", history, [{ id: "cms-1", currentUpdate: "更新第5集" }])).toBe(true);
    expect(hasWatchlistUpdate("cms-1", history, [])).toBe(false); // 无 fresh 不靠历史旧 currentUpdate
    expect(normalizeQuality("4K")).toBe("AUTO");
    expect(normalizeQuality("720P")).toBe("720P");
  });

  it("M5 通知点条目写已读（键带集数）", async () => {
    await AsyncStorage.setItem("luna-video-sources", JSON.stringify([src(0)]));
    await AsyncStorage.setItem("luna-watch-history", JSON.stringify([hist("cms-901", "片901"), hist("cms-902", "片902"), hist("cms-903", "片903")]));
    fetchRule = (u) => {
      if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
      if (u.includes("ac=")) return jsonRes({ list: [{ vod_id: 901, vod_name: "片901", vod_pic: "", vod_play_url: "第1集$https://a.com/1.m3u8" }], class: [], pagecount: 1 });
      return jsonRes({});
    };
    const u = await render(<App />);
    await waitFor(() => u.getByLabelText("提醒"));
    await fireEvent.press(u.getByLabelText("提醒"));
    await waitFor(() => u.getByText("通知"));
    const rows = u.getAllByLabelText("片903"); await fireEvent.press(rows[rows.length - 1]);
    await waitFor(async () => {
      const read = JSON.parse((await AsyncStorage.getItem("luna-notice-read")) || "[]");
      expect(read.some((k: string) => k.startsWith("cms-903|") && k.includes("更新第3集"))).toBe(true);
    });
  });

  it("M6 直播0频道不占位", async () => {
    (globalThis as any).fetch = jest.fn(async () => textRes("#EXTM3U\n"));
    await expect(fetchLiveChannels({ id: "l1", name: "空源", m3u: "https://a.com/x.m3u", enabled: true } as any)).resolves.toEqual([]);
  });

  it("L1 返回守卫计数稳健", () => {
    const r1 = pushBackGuard(); const r2 = pushBackGuard();
    expect(backGuardOpen()).toBe(true);
    r1(); expect(backGuardOpen()).toBe(true);
    r2(); r2(); expect(backGuardOpen()).toBe(false);
  });
});
