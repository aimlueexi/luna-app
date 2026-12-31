// QA 用例（测试先行，2026-12-18 播放骨架屏）：播放意图（继续播等）点击后
// 1 秒内进播放器界面（骨架海报+转圈+片名），不等取址完成；取址成功进真播放；
// 失败在骨架界面给三按钮（重试/切换最快源/返回）；换源池预算 8 秒
// （2026-12-23 主线①b 由 2 秒放宽，旧 2 秒点不提前落态）；
// loading 中返回不被拦截且迟到结果不抢页面；普通卡点按仍进详情不进播放器。
//
// 给 Developer 的可测契约（文案走 i18n zh-CN，testID 为新增约定）：
// - 骨架容器 testID="player-skeleton"，海报 testID="player-skeleton-poster"，
//   转圈 testID="player-skeleton-spinner"，片名以 Text 显示；
// - loading 态有可点的「返回」按钮（accessibilityLabel=返回，未 disabled）；
// - 失败态三按钮 accessibilityLabel 分别为「重试」「切换最快源」「返回」，
//   且转圈消失；重试/换源重新进入骨架 loading 态；
// - 切换最快源：对其余启用源并发探活/取址，先成功者胜（慢源挂死不阻塞），
//   池预算 8 秒，超时回失败三按钮，不无限转圈；hedge 不 abort 在途、
//   下一波排队取槽（2026-12-23 新口径）。
// 性能（章程规范7）：取址用 deferred 门控手动放行，8 秒预算用假时钟推进，
// 其余条件等待（waitFor），无固定真实 sleep；mock 延迟差距靠门控而非真实延时。
//
// 审查 3 条 Medium 探针转正式用例（2026-12-18 QA）：
// P1 目标集不存在不得拿第 1 集（videoUrl 默认首集）冒充起播，应落失败态
//    （首取址与换源两条路径同断言）；
// P2 启用源 >8、快源排在 8 个挂死源之后：hedge 窗口不 abort 首波、
//    不超槽扇出；首波落定释放槽后排队快源被请求并起播（2026-12-23
//    hedge 不 abort 新口径，旧「2 秒内饿不死」靠 abort 首波已废止）；
// P3 换源 loading 中返回，须 abort 在途搜索请求（不只作废代次任其跑满超时）。
//
// UI 验收阻断 B1/B2（2026-12-18 QA 补用例，修复前应红）：
// B1 英文三按钮（Retry / Switch to fastest source / Back）横排溢出——
//    按钮容器须竖排（column，含 RN 默认），或横排时有界（width/maxWidth 100%
//    或 alignSelf stretch）+ flexWrap 换行 / 每钮 flexShrink（或 flex）且
//    文字不被 numberOfLines=1 强制单行截断；仅 flexShrink 而容器无界不算
//    防溢出（父级 alignItems:center 时行宽随内容涨，收缩无从发生）。
// 基线更新（2026-12-21 五问题批推翻旧行为）：auto 取址自动换源——当前源
// 失败/慢即对冲换源池，快源胜出直接起播，不再先落失败等手动切换（方案
// 问题2/D1）；故需失败态的用例改让换源池也无赢家（switchMode="fail" 全空），
// 手动切换用例先以池全空落失败、再放行快源点切换，原断言不变。骨架统一
// 播放器界面后 loading 返回为顶栏图标（无文字），B2 改断图标色对比度。
// B2 深色按钮文字对比度：三按钮（及同款 loading 返回钮）实际渲染文字色对
//    实际按钮底色须 ≥4.5（WCAG AA 正文，14px 非大字）；浅色同断言防硬编码
//    浅紫把浅色改坏。注：深色 purpleBright #9D6BFF 对 surface2 #1E293B
//    仅约 4.17，换它仍不达标。
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { StyleSheet, Text } from "react-native";
import App from "../App";
import { installFetch, unwrapProxyUrl } from "./mock-fetch";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// expo-video mock（同 player.test.tsx 形态）：replace 调用可断言起播地址
const mockPlayer: any = {
  currentTime: 0,
  duration: 100,
  bufferedPosition: 0,
  volume: 1,
  muted: false,
  playbackRate: 1,
  loop: false,
  maxResolution: null,
  subtitleTrack: null,
  availableVideoTracks: [],
  availableSubtitleTracks: [],
  play: jest.fn(),
  pause: jest.fn(),
  replace: jest.fn(),
  replay: jest.fn(),
  seekBy: jest.fn(),
  addListener: jest.fn(() => ({ remove: jest.fn() })),
};
jest.mock("expo-video", () => {
  const React = require("react");
  const { View } = require("react-native");
  return {
    useVideoPlayer: jest.fn((_src: any, setup?: any) => {
      if (setup) setup(mockPlayer);
      return mockPlayer;
    }),
    VideoView: React.forwardRef((props: any, ref: any) => {
      React.useImperativeHandle(ref, () => ({
        enterFullscreen: jest.fn(),
        exitFullscreen: jest.fn(),
        startPictureInPicture: jest.fn(),
        stopPictureInPicture: jest.fn(),
      }));
      return <View {...props} />;
    }),
    isPictureInPictureSupported: () => false,
  };
});

// ---- mock CMS ----
// 源 A（默认，历史条目所在源）id=701《骨架测试剧》3 集；
// 源 C（慢源，排在 B 前）搜索挂死；源 B（快源）同名 id=801，b.com 地址。
// 普通卡《普通片》id=702 只出现在最新上映列表。
const eps = (host: string) => [1, 2, 3].map((n) => `第${n}集$https://${host}/${n}.m3u8`).join("#");
const vod701 = {
  vod_id: 701, vod_name: "骨架测试剧", vod_pic: "https://img.example.com/p701.jpg",
  type_name: "电视剧", vod_year: 2024, vod_actor: "张三", vod_content: "简介",
  vod_play_url: eps("a.com"),
};
const vod801 = { ...vod701, vod_id: 801, vod_play_url: eps("b.com") };
const vod702 = {
  vod_id: 702, vod_name: "普通片", vod_pic: "", type_name: "电视剧",
  vod_year: 2024, vod_hits: 10, vod_play_url: eps("a.com"),
};

const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: any) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const jsonRes = (body: any, status = 200) => ({
  ok: status >= 200 && status < 300, status, json: async () => body, text: async () => "",
});
/** 挂死请求：只在 abort 时拒绝（真实 fetch 语义），验预算超时 abort/竞速 */
const hangUntilAbort = (init?: any) =>
  new Promise((_res, rej) => {
    const sig = init?.signal;
    if (sig) sig.addEventListener("abort", () => rej(new Error("AbortError")));
  });

// A 源取址模式：gate=门控挂起（手动放行）/ fail=空结果 / ok=成功 /
// short=只有第 1 集（续播目标第 2 集不存在，P1）
let aMode: "gate" | "fail" | "ok" | "short" = "gate";
let aGate = deferred<any>();
// 换源时 B/C 搜索模式：ok=B 立即命中、C 挂死；hang=B/C 全挂死（验 2 秒预算）；
// short=B 命中但只有第 1 集（目标第 2 集不存在，P1 换源路径）
let switchMode: "ok" | "hang" | "short" | "fail" = "ok";
// P2 首波挂死源放行门（cms-slow* 共门）：落定释放槽验排队取槽
let slowGate = deferred<any>();
let aDetailCalls = 0;
// 在途搜索请求记录（P2 断言快源被请求、P3 断言返回 abort 信号）
let searchRequests: { url: string; signal: any }[] = [];
const vod701Short = { ...vod701, vod_play_url: "第1集$https://a.com/1.m3u8" };
const vod801Short = { ...vod801, vod_play_url: "第1集$https://b.com/1.m3u8" };

const mockFetch = jest.fn(async (url: string, init?: any) => {
  const u = unwrapProxyUrl(url);
  if (u.includes("wd=")) searchRequests.push({ url: u, signal: init?.signal });
  // A 源详情取址（videolist 首腿 + detail 回落腿）
  if (u.includes("cms-a.example.com") && u.includes("ids=701")) {
    aDetailCalls += 1;
    if (aMode === "gate") return aGate.promise;
    if (aMode === "fail") return jsonRes({ list: [] });
    if (aMode === "short") return jsonRes({ list: [vod701Short] });
    return jsonRes({ list: [vod701] });
  }
  if (u.includes("cms-a.example.com") && u.includes("ids=702")) {
    return jsonRes({ list: [vod702] });
  }
  // 换源搜索：C 慢源挂死，B 快源命中（switchMode=hang 时 B 也挂死）
  if (u.includes("wd=") && u.includes("cms-c.example.com")) {
    if (switchMode === "fail") return jsonRes({ list: [] });
    return hangUntilAbort(init);
  }
  // P2：8 个挂死源占满全局请求槽，快源 B 排在其后；首波共门放行
  // （套内前序残留占槽数浮动，共门落定保证排队 B 必取到槽）
  if (u.includes("wd=") && u.includes("cms-slow")) {
    return slowGate.promise;
  }
  if (u.includes("wd=") && u.includes("cms-b.example.com")) {
    if (switchMode === "hang") return hangUntilAbort(init);
    if (switchMode === "fail") return jsonRes({ list: [] });
    if (switchMode === "short") return jsonRes({ list: [vod801Short] });
    return jsonRes({ list: [vod801] });
  }
  if (u.includes("cms-b.example.com") && u.includes("ids=801")) {
    return jsonRes({ list: [switchMode === "short" ? vod801Short : vod801] });
  }
  // 最新上映/分类列表：只放普通卡（继续观看卡来自历史，不靠列表）
  if (u.includes("ac=list") || u.includes("ac=videolist")) {
    return jsonRes({ list: [vod702], class: [{ type_id: 2, type_name: "电视剧" }], pagecount: 1 });
  }
  if (u.includes("search_subjects")) return jsonRes({ subjects: [] });
  if (u.endsWith(".m3u8")) return { ok: true, status: 200, json: async () => ({}), text: async () => "#EXTM3U\n#EXTINF:10,\nseg1.ts" };
  if (u.endsWith(".ts")) return { ok: true, status: 206, json: async () => ({}), text: async () => "" };
  return jsonRes({}, 404);
});

// 历史条目：无 episodeUrls（落盘即剥离），继续播必须先取址——骨架屏的触发路径
const histItem = {
  id: "cms-701", title: "骨架测试剧", poster: "https://img.example.com/p701.jpg",
  category: "电视剧", progress: 40, currentEpisode: 2, episodes: 3,
  watchedAt: Date.now(), timeLeft: "", cmsId: "701",
  cmsSourceApi: "https://cms-a.example.com/api", cmsSourceName: "测试源A",
};

beforeEach(async () => {
  aMode = "gate";
  aGate = deferred<any>();
  slowGate = deferred<any>();
  switchMode = "ok";
  aDetailCalls = 0;
  searchRequests = [];
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  await AsyncStorage.setItem(
    "luna-video-sources",
    JSON.stringify([
      { id: "s1", name: "测试源A", api: "https://cms-a.example.com/api", enabled: true, isDefault: true },
      { id: "s3", name: "慢源C", api: "https://cms-c.example.com/api", enabled: true },
      { id: "s2", name: "快源B", api: "https://cms-b.example.com/api", enabled: true },
    ]),
  );
  await AsyncStorage.setItem("luna-watch-history", JSON.stringify([histItem]));
  installFetch(mockFetch as any);
  mockPlayer.replace.mockClear();
  mockPlayer.play.mockClear();
});
afterEach(async () => {
  jest.useRealTimers();
  await act(async () => { cleanup(); });
});

/** 渲染 App 并等首页继续观看卡出现（条件等待） */
const renderHome = async (continueLabel = "继续播") => {
  const utils = await render(<App />);
  await waitFor(() => utils.getByLabelText(continueLabel), { timeout: 6000 });
  return utils;
};
/** 点继续播并等失败页 A（A 源须先置 fail）：渐变重试单钮+顶栏单返回，
 * 无切换钮（switchLabel 仅作不存在断言） */
const openFailure = async (utils: any, continueLabel = "继续播", switchLabel = "切换最快源", retryLabel = "重试", backLabel = "返回") => {
  await fireEvent.press(utils.getByLabelText(continueLabel));
  await waitFor(() => utils.getByLabelText(retryLabel), { timeout: 15000 }); // 池挂死靠单腿超时落态，条件等待放宽防负载抖动
  expect(utils.queryByLabelText(switchLabel)).toBeNull();
  expect(utils.getAllByLabelText(retryLabel)).toHaveLength(1);
  expect(utils.getAllByLabelText(backLabel)).toHaveLength(1);
  utils.getByTestId("playback-failure-icon");
  utils.getByTestId("playback-failure-retry");
};

// ---- B1/B2 样式断言 helper（取实际渲染样式，不绑 token 名/类名） ----
const flatStyle = (style: any): Record<string, any> =>
  (StyleSheet.flatten(typeof style === "function" ? style({ pressed: false }) : style) as any) ?? {};

/** 在骨架子树内按 accessibilityLabel 找按钮节点及其祖先链（根→父） */
const skeletonButton = (utils: any, label: string): { node: any; ancestors: any[] } => {
  let found: { node: any; ancestors: any[] } | null = null;
  const walk = (node: any, ancestors: any[]) => {
    if (!node || typeof node !== "object" || found) return;
    if (node.props?.accessibilityLabel === label) {
      found = { node, ancestors };
      return;
    }
    (node.children || []).forEach((c: any) => walk(c, [...ancestors, node]));
  };
  walk(utils.getByTestId("player-skeleton"), []);
  expect(found).not.toBeNull();
  return found!;
};

/** 按钮内与 label 同文的 Text 节点样式（实际文字色/行数） */
const buttonTextStyle = (btn: any, label: string): Record<string, any> => {
  let style: Record<string, any> | null = null;
  const walk = (node: any) => {
    if (!node || typeof node !== "object" || style) return;
    const typeName = typeof node.type === "string" ? node.type : node.type?.displayName || node.type?.name || "";
    if ((node.type === Text || typeName === "Text") && node.props?.children === label) {
      style = { ...flatStyle(node.props?.style), numberOfLines: node.props?.numberOfLines };
      return;
    }
    (node.children || []).forEach(walk);
  };
  walk(btn);
  expect(style).not.toBeNull();
  return style!;
};

type RGB = [number, number, number];
const parseColor = (c: string): { rgb: RGB; alpha: number } => {
  const hex = /^#([0-9a-f]{3,8})$/i.exec(c.trim());
  if (hex) {
    let h = hex[1];
    if (h.length === 3 || h.length === 4) h = h.split("").map((x) => x + x).join("");
    return {
      rgb: [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB,
      alpha: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1,
    };
  }
  const m = /^rgba?\(([^)]+)\)$/i.exec(c.trim());
  if (m) {
    const p = m[1].split(",").map((x) => parseFloat(x));
    return { rgb: [p[0], p[1], p[2]], alpha: p[3] ?? 1 };
  }
  throw new Error(`无法解析颜色: ${c}`);
};
const luminance = (rgb: RGB) => {
  const f = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
};
/** WCAG 对比度（前景带 alpha 时先与底色混合） */
const contrastOf = (fg: string, bg: string): number => {
  const f = parseColor(fg);
  const b = parseColor(bg).rgb;
  const eff = f.rgb.map((v, i) => f.alpha * v + (1 - f.alpha) * b[i]) as RGB;
  const [hi, lo] = [luminance(eff), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/** 半透明色 over 不透明底色的合成结果（rgb 字符串） */
const compositeOver = (fg: string, bg: string): string => {
  const f = parseColor(fg);
  const b = parseColor(bg).rgb;
  const eff = f.rgb.map((v, i) => Math.round(f.alpha * v + (1 - f.alpha) * b[i]));
  return `rgb(${eff[0]},${eff[1]},${eff[2]})`;
};

/**
 * 骨架按钮实际文字色对实际按钮底色的对比度（2026-12-23 失败页 A）。
 * 失败态无 .78 遮罩：海报压暗单层 rgba(0,0,0,0.55)（posterShade）
 * 之上图标/标题/顶栏返回（顶栏透明），重试钮自有紫底+渐变。
 * 模型按最坏情况取 .55 压暗 over 纯白海报（最亮底图）合成，
 * 不按实际深色底图放宽；压暗层若被移除则回落根底色，浅色用例
 * 重新变红守卫。门槛 ≥4.5 不变。loading 顶栏另有 .35 底衬，
 * 实际底更暗，.55 模型保守（不放宽）。
 */
const buttonContrast = (utils: any, label: string): { ratio: number; fg: string; bg: string } => {
  const { node, ancestors } = skeletonButton(utils, label);
  let fg: string | undefined;
  try {
    fg = buttonTextStyle(node, label).color;
  } catch {
    const walkIcon = (n: any) => {
      if (!n || typeof n !== "object" || fg) return;
      if (typeof n.props?.name === "string" && typeof n.props?.color === "string") {
        fg = n.props.color;
        return;
      }
      (n.children || []).forEach(walkIcon);
    };
    walkIcon(node);
  }
  // 海报压暗 .55 单层（poster 子树内绝对定位节点）；.78 遮罩不得残留
  let shade: string | undefined;
  let has78 = false;
  const walkShade = (n: any) => {
    if (!n || typeof n !== "object") return;
    const st = flatStyle(n.props?.style);
    const c = st.backgroundColor;
    if (typeof c === "string" && /^rgba\(/.test(c)) {
      if (parseColor(c).alpha === 0.78) has78 = true;
      if (!shade && parseColor(c).alpha === 0.55 && st.position === "absolute") shade = c;
    }
    (n.children || []).forEach(walkShade);
  };
  walkShade(utils.getByTestId("player-skeleton"));
  expect(has78).toBe(false);
  // 第二批纯深色失败：底色=视频区 playerBg（黑），无海报压暗模型
  const base = shade
    ? compositeOver(shade, "#FFFFFF")
    : flatStyle(utils.getByTestId("player-skeleton-video").props?.style).backgroundColor;
  const ownBg = flatStyle(node.props?.style).backgroundColor;
  const bg = ownBg ? compositeOver(ownBg, base) : base;
  expect(typeof fg).toBe("string");
  expect(typeof bg).toBe("string");
  void ancestors;
  return { ratio: contrastOf(fg as string, bg), fg: fg as string, bg };
};

describe("播放骨架屏（2026-12-18）", () => {
  it("点击继续播立即显骨架（纯深色+转圈+片名），不等取址完成", async () => {
    const utils = await renderHome();
    await fireEvent.press(utils.getByLabelText("继续播"));
    // 取址门控未放行：此刻已在播放器骨架界面即证明不等取址（强于 1 秒时限）
    expect(aDetailCalls).toBeGreaterThan(0);
    utils.getByTestId("player-skeleton");
    expect(utils.queryByTestId("player-skeleton-poster")).toBeNull();
    utils.getByTestId("player-skeleton-spinner");
    expect(utils.getAllByText("骨架测试剧").length).toBeGreaterThan(0);
    // 还没起播：真播放器未挂载、无 replace
    expect(utils.queryByTestId("player-video-view")).toBeNull();
    expect(mockPlayer.replace).not.toHaveBeenCalled();
    // loading 态返回可用（未 disabled）
    expect(utils.getByLabelText("返回").props.accessibilityState?.disabled).toBeFalsy();
  });

  it("取址成功后骨架让位真播放器，按续播集起播", async () => {
    const utils = await renderHome();
    await fireEvent.press(utils.getByLabelText("继续播"));
    utils.getByTestId("player-skeleton");
    await act(async () => { aGate.resolve(jsonRes({ list: [vod701] })); });
    await waitFor(() => utils.getByTestId("player-video-view"), { timeout: 6000 });
    await waitFor(() => utils.getByLabelText("暂停"), { timeout: 6000 });
    expect(utils.queryByTestId("player-skeleton")).toBeNull();
    // 续播第 2 集：起播地址为 a.com/2.m3u8
    await waitFor(
      () => expect(mockPlayer.replace.mock.calls.some((c: any[]) => String(c[0]?.uri || c[0] || "").includes("a.com/2.m3u8"))).toBe(true),
      { timeout: 6000 },
    );
  });

  it("取址失败显失败页 A（渐变重试单钮+顶栏单返回，无切换钮/提示词/控件），转圈消失不只 Toast", async () => {
    // 2026-12-21：auto 自动换源后当前源失败会先试换源池，池也无赢家才落失败
    aMode = "fail";
    switchMode = "fail";
    const utils = await renderHome();
    await openFailure(utils);
    utils.getByTestId("player-skeleton");
    expect(utils.getAllByText("骨架测试剧").length).toBeGreaterThan(0);
    expect(utils.getAllByLabelText("重试")).toHaveLength(1);
    expect(utils.queryByLabelText("切换最快源")).toBeNull();
    expect(utils.getAllByLabelText("返回")).toHaveLength(1);
    utils.getByText("播放失败");
    utils.getByTestId("playback-failure-icon");
    utils.getByTestId("playback-failure-retry");
    expect(utils.queryByText(/当前源无法播放|源站响应超时|所有源均未找到|没有其他可用源/)).toBeNull();
    expect(utils.queryByTestId("player-skeleton-controls")).toBeNull();
    for (const label of ["播放", "字幕", "画质", "倍速", "选集", "资源", "全屏", "锁定", "音量", "画中画"]) {
      expect(utils.queryByLabelText(label)).toBeNull();
    }
    expect(utils.queryByTestId("player-skeleton-spinner")).toBeNull();
    expect(utils.queryByTestId("player-video-view")).toBeNull();
  });

  it("失败点重试重新取址，成功进播放器", async () => {
    aMode = "fail";
    switchMode = "fail";
    const utils = await renderHome();
    await openFailure(utils);
    const callsBefore = aDetailCalls;
    aMode = "ok";
    switchMode = "ok";
    await fireEvent.press(utils.getByLabelText("重试"));
    await waitFor(() => utils.getByTestId("player-video-view"), { timeout: 6000 });
    expect(aDetailCalls).toBeGreaterThan(callsBefore);
    expect(utils.queryByTestId("player-skeleton")).toBeNull();
  });

  it("失败点重试池先行：慢源挂死不阻塞，快源先成功即起播（无切换钮）", async () => {
    // 先让 auto 换源池全空落失败，再放行快源验重试池先行（D2）
    aMode = "fail";
    switchMode = "fail";
    const utils = await renderHome();
    await openFailure(utils);
    switchMode = "ok";
    await fireEvent.press(utils.getByLabelText("重试"));
    // C 源（排在 B 前）搜索永久挂死：能进播放器即证明并发竞速、先成功者胜
    await waitFor(() => utils.getByTestId("player-video-view"), { timeout: 6000 });
    await waitFor(
      () => expect(mockPlayer.replace.mock.calls.some((c: any[]) => String(c[0]?.uri || c[0] || "").includes("b.com/2.m3u8"))).toBe(true),
      { timeout: 6000 },
    );
    expect(utils.queryByTestId("player-skeleton")).toBeNull();
  });

  it("loading 中返回不被拦截，迟到取址结果不抢页面", async () => {
    const utils = await renderHome();
    await fireEvent.press(utils.getByLabelText("继续播"));
    utils.getByTestId("player-skeleton-spinner");
    await fireEvent.press(utils.getByLabelText("返回"));
    await waitFor(() => expect(utils.queryByTestId("player-skeleton")).toBeNull(), { timeout: 6000 });
    // 回到首页继续观看
    utils.getByLabelText("继续播");
    // 迟到成功结果不得把用户拽进播放器
    await act(async () => { aGate.resolve(jsonRes({ list: [vod701] })); });
    await act(async () => {});
    expect(utils.queryByTestId("player-video-view")).toBeNull();
    expect(utils.queryByTestId("player-skeleton")).toBeNull();
  });

  it("普通卡点按进详情，不进播放器/骨架", async () => {
    const utils = await renderHome();
    await waitFor(() => utils.getByLabelText("普通片"), { timeout: 6000 });
    await fireEvent.press(utils.getByLabelText("普通片"));
    await waitFor(() => utils.getByText(/更新至第 3 集/), { timeout: 6000 }); // 集数只在元信息
    expect(utils.queryByText(/选集 · 共/)).toBeNull();
    utils.getByText(/播放第1集/);
    expect(utils.queryByTestId("player-skeleton")).toBeNull();
    expect(utils.queryByTestId("player-video-view")).toBeNull();
    expect(mockPlayer.replace).not.toHaveBeenCalled();
  });

  it("换源池预算 8 秒：全源挂死满 8 秒回失败页 A，旧 2 秒点不提前落态（假时钟）", async () => {
    aMode = "fail";
    switchMode = "hang";
    const utils = await renderHome();
    await openFailure(utils);
    // 只假 setTimeout 家族+Date（同 p0-autoswitch）：rAF 走真实时钟防动画帧爆炸
    jest.useFakeTimers({
      doNotFake: [
        "requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
        "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime",
      ] as any,
    });
    try {
      await act(async () => { fireEvent.press(utils.getByLabelText("重试")); });
      // 换源中回骨架 loading
      utils.getByTestId("player-skeleton-spinner");
      // 旧预算点 2 秒：不得提前落失败（慢赢家活路，主线①b）
      await act(async () => { await jest.advanceTimersByTimeAsync(2000); });
      expect(utils.queryByTestId("player-skeleton-spinner")).toBeTruthy();
      expect(utils.queryByLabelText("切换最快源")).toBeNull();
      // 池预算 8 秒是上限非下限：候选两段腿超时先耗尽可提前落态，
      // 但不得晚于 8 秒。推进满 8 秒必回失败页 A，不无限转圈。
      await act(async () => { await jest.advanceTimersByTimeAsync(6000); });
      await act(async () => {});
      expect(utils.getAllByLabelText("重试")).toHaveLength(1);
      expect(utils.queryByLabelText("切换最快源")).toBeNull();
      expect(utils.getAllByLabelText("返回")).toHaveLength(1);
      expect(utils.queryByTestId("player-skeleton-spinner")).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  // ---- 审查 Medium 探针 P1/P2/P3（正式用例，修复前应红） ----

  it("P1 目标集不存在不得拿第1集冒充起播，应落失败态（首取址+换源）", async () => {
    // 历史续播目标第 2 集；A 源只有第 1 集。2026-12-21 auto 自动换源后，
    // B 源若有第 2 集会合法胜出起播，故首取址阶段 B 也只有第 1 集、C 挂死，
    // 池满预算（2026-12-23 新口径：池启动后 8 秒、总约 8.6 秒）落失败态，
    // 不得冒充起播。
    aMode = "short";
    switchMode = "short";
    const utils = await renderHome();
    jest.useFakeTimers({
      doNotFake: [
        "requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
        "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime",
      ] as any,
    });
    try {
      await act(async () => { fireEvent.press(utils.getByLabelText("继续播")); });
      await act(async () => { await jest.advanceTimersByTimeAsync(8700); });
      await act(async () => {});
    } finally {
      jest.useRealTimers();
    }
    expect(utils.queryByTestId("player-video-view")).toBeNull();
    expect(
      mockPlayer.replace.mock.calls.some((c: any[]) => /[ab]\.com\/1\.m3u8/.test(String(c[0]?.uri || c[0] || ""))),
    ).toBe(false);
    expect(utils.getAllByLabelText("重试")).toHaveLength(1);
    expect(utils.queryByLabelText("切换最快源")).toBeNull();
    expect(utils.getAllByLabelText("返回")).toHaveLength(1);

    // 重试换源路径同口径：B 命中但也只有第 1 集、C 挂死，满 8 秒池预算回失败态，
    // 不得拿 b.com 第 1 集冒充第 2 集起播
    switchMode = "short";
    jest.useFakeTimers({
      doNotFake: [
        "requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
        "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime",
      ] as any,
    });
    try {
      await act(async () => { fireEvent.press(utils.getByLabelText("重试")); });
      await act(async () => { await jest.advanceTimersByTimeAsync(8000); });
      await act(async () => {});
      expect(utils.queryByTestId("player-video-view")).toBeNull();
      expect(
        mockPlayer.replace.mock.calls.some((c: any[]) => String(c[0]?.uri || c[0] || "").includes("b.com/1.m3u8")),
      ).toBe(false);
      expect(utils.getAllByLabelText("重试")).toHaveLength(1);
      expect(utils.queryByLabelText("切换最快源")).toBeNull();
      expect(utils.getAllByLabelText("返回")).toHaveLength(1);
      expect(utils.queryByTestId("player-skeleton-spinner")).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it("P2 启用源>8快源排后：hedge不abort首波，排队取槽后快源被请求并起播（假时钟）", async () => {
    aMode = "fail";
    // A（默认，失败）+ 8 个挂死源 + 快源 B 排最后，共 10 个启用源；
    // 换源池 9 个 > 全局请求并发上限 8，快源不得被饿死在队列里
    const slowSources = Array.from({ length: 8 }, (_, i) => ({
      id: `slow${i + 1}`,
      name: `挂死源${i + 1}`,
      api: `https://cms-slow${i + 1}.example.com/api`,
      enabled: true,
    }));
    await AsyncStorage.setItem(
      "luna-video-sources",
      JSON.stringify([
        { id: "s1", name: "测试源A", api: "https://cms-a.example.com/api", enabled: true, isDefault: true },
        ...slowSources,
        { id: "s2", name: "快源B", api: "https://cms-b.example.com/api", enabled: true },
      ]),
    );
    const utils = await renderHome();
    // 2026-12-23 新口径：hedge 不再 abort 首波换下一波（旧 P2 靠此
    // 在 2 秒内饿不死快源），全局槽 8 不变、排队取槽。断言面改为
    // 三面：①hedge 窗口过后首波在途未被 abort；②槽满时排队快源
    // 不超槽扇出（零请求）；③首波一源落定释放槽后快源被请求并
    // 起播第 2 集（排队不饿死、池预算 8 秒内）。
    const mark = searchRequests.length;
    jest.useFakeTimers({
      doNotFake: [
        "requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
        "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime",
      ] as any,
    });
    try {
      await act(async () => { fireEvent.press(utils.getByLabelText("继续播")); });
      // 越过 hedge 上限 1000ms（池 600ms 启动+1100ms）：首波在途
      // 不得被 hedge abort，排队快源 B 不得超槽扇出
      await act(async () => { await jest.advanceTimersByTimeAsync(1700); });
      await act(async () => {});
      const firstWave = searchRequests.slice(mark).filter((r) => r.url.includes("cms-slow"));
      // 首波多源在途占槽（具体数随前序残留浮动，B 零请求才是排队证据）
      expect(new Set(firstWave.map((r) => r.url)).size).toBeGreaterThanOrEqual(5);
      expect(firstWave.every((r) => r.signal && !r.signal.aborted)).toBe(true);
      expect(searchRequests.slice(mark).some((r) => r.url.includes("cms-b.example.com"))).toBe(false);
      expect(utils.queryByTestId("player-skeleton-spinner")).toBeTruthy();
      // 首波落定（空结果）释放槽：排队快源取槽被请求并起播
      await act(async () => { slowGate.resolve(jsonRes({ list: [] })); });
      await act(async () => { await jest.advanceTimersByTimeAsync(50); });
      await act(async () => {});
      const issued = searchRequests.slice(mark).map((r) => r.url);
      expect(issued.some((u) => u.includes("cms-b.example.com"))).toBe(true);
      // 且已起播续播第 2 集，不是只发请求仍转圈/落失败
      utils.getByTestId("player-video-view");
      expect(
        mockPlayer.replace.mock.calls.some((c: any[]) => String(c[0]?.uri || c[0] || "").includes("b.com/2.m3u8")),
      ).toBe(true);
      expect(utils.queryByTestId("player-skeleton")).toBeNull();
    } finally {
      slowGate.resolve(jsonRes({ list: [] }));
      // 清理：推进满池预算触发 abort，释放挂死源占的全局槽，
      // 防红态泄漏污染后续用例（假定时器切回真实会丢弃未触发的预算定时器）
      await act(async () => { await jest.advanceTimersByTimeAsync(10000); });
      jest.useRealTimers();
    }
  });

  it("P3 换源loading返回应abort在途搜索", async () => {
    aMode = "fail";
    switchMode = "hang";
    const utils = await renderHome();
    await openFailure(utils);
    const mark = searchRequests.length;
    await fireEvent.press(utils.getByLabelText("重试"));
    utils.getByTestId("player-skeleton-spinner");
    // B/C 两源搜索已在途（挂死）
    await waitFor(() => expect(searchRequests.length - mark).toBeGreaterThanOrEqual(2), { timeout: 6000 });
    const inFlight = searchRequests.slice(mark);
    expect(inFlight.every((r) => r.signal && !r.signal.aborted)).toBe(true);
    await fireEvent.press(utils.getByLabelText("返回"));
    await waitFor(() => expect(utils.queryByTestId("player-skeleton")).toBeNull(), { timeout: 6000 });
    // 返回即取消：全部在途搜索信号已 abort，不任其跑满单请求超时占槽
    expect(inFlight.map((r) => !!r.signal?.aborted)).toEqual(inFlight.map(() => true));
  });

  // ---- UI 验收阻断 B1/B2（失败页 A 口径，2026-12-23） ----

  it("B1 英文失败不溢出：无旧长文案切换钮，Retry/Switch source 双钮有界、Back 顶栏返回", async () => {
    aMode = "fail";
    switchMode = "fail";
    await AsyncStorage.setItem("luna-language", "en");
    const utils = await renderHome("Continue");
    await openFailure(utils, "Continue", "Switch to fastest source", "Retry", "Back");
    // 英文文案完整渲染；旧长文案切换钮不存在，双钮短文案
    utils.getByText("Retry");
    utils.getByText("Current source unavailable");
    expect(utils.queryByText("Switch to fastest source")).toBeNull();
    expect(utils.queryByLabelText("Switch to fastest source")).toBeNull();
    expect(utils.getAllByLabelText("Retry")).toHaveLength(1);
    expect(utils.getAllByLabelText("Switch source")).toHaveLength(1);
    expect(utils.getAllByLabelText("Back")).toHaveLength(1);

    const { node: retry, ancestors } = skeletonButton(utils, "Retry");
    const retryS = flatStyle(retry.props?.style);
    const switchS = flatStyle(skeletonButton(utils, "Switch source").node.props?.style);
    // 双钮各 min128 横排：360 小屏内容宽 328 内不溢出
    expect(retryS.minWidth).toBe(128);
    expect(switchS.minWidth).toBe(128);
    expect(retryS.minWidth + 10 + switchS.minWidth).toBeLessThanOrEqual(360 - 32);
    expect(retryS.minHeight).toBe(48);
    // 失败内容容器有界（width 100% + maxWidth 420）且竖排居中
    const wrap = ancestors.find((n: any) => flatStyle(n?.props?.style).maxWidth === 420) || ancestors[ancestors.length - 1];
    const wrapS = flatStyle(wrap?.props?.style);
    expect(wrapS.width).toBe("100%");
    expect(wrapS.maxWidth).toBe(420);
    expect(wrapS.flexDirection ?? "column").toBe("column");
    // Retry 文字样式在位（单行但钮宽足够容纳英文短文案）
    const textS = buttonTextStyle(retry, "Retry");
    expect(typeof textS.fontSize).toBe("number");
  });

  it("B2 深色失败页 A 文字/图标对比度≥4.5（重试/顶栏返回，.55 压暗最坏底）", async () => {
    aMode = "fail";
    switchMode = "fail";
    await AsyncStorage.setItem("luna-theme-mode", "dark");
    const utils = await renderHome();
    await openFailure(utils);
    const results = ["重试", "切换资源", "返回"].map((label) => ({
      label,
      ...buttonContrast(utils, label),
    }));
    const detail = results
      .map((r) => `${r.label} ${r.fg} on ${r.bg} = ${r.ratio.toFixed(2)}`)
      .join("；");
    if (Math.min(...results.map((r) => r.ratio)) < 4.5) {
      throw new Error(`B2 深色对比度不达标（须≥4.5）：${detail}`);
    }
  });

  it("B2 浅色失败页 A 文字/图标对比度≥4.5（防深色修复硬编码改坏浅色）", async () => {
    aMode = "fail";
    switchMode = "fail";
    await AsyncStorage.setItem("luna-theme-mode", "light");
    const utils = await renderHome();
    await openFailure(utils);
    const results = ["重试", "切换资源", "返回"].map((label) => ({
      label,
      ...buttonContrast(utils, label),
    }));
    const detail = results
      .map((r) => `${r.label} ${r.fg} on ${r.bg} = ${r.ratio.toFixed(2)}`)
      .join("；");
    if (Math.min(...results.map((r) => r.ratio)) < 4.5) {
      throw new Error(`B2 浅色对比度不达标（须≥4.5）：${detail}`);
    }
  });

  it("B2 深色loading顶栏返回图标对比度≥4.5（2026-12-21 骨架统一播放器界面，图标钮无文字）", async () => {
    // aMode 默认 gate：骨架 loading 态，返回钮与失败页 A 同色系
    await AsyncStorage.setItem("luna-theme-mode", "dark");
    const utils = await renderHome();
    await fireEvent.press(utils.getByLabelText("继续播"));
    utils.getByTestId("player-skeleton-spinner");
    const r = buttonContrast(utils, "返回");
    if (r.ratio < 4.5) {
      throw new Error(
        `B2 深色 loading 返回钮对比度不达标（须≥4.5）：返回 ${r.fg} on ${r.bg} = ${r.ratio.toFixed(2)}`,
      );
    }
  });
});
