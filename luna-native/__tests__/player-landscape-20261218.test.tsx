// QA 用例（测试先行，2026-12-18 播放器横屏方案A：页内横屏）：
// 现有「全屏」钮改 toggle 页内横屏，不走 expo-video 原生 enter/exitFullscreen；
// 横屏沉浸隐藏视频下方内容区、视频区撑满；返回（硬件返回键+顶栏返回钮）
// 先退横屏、再返回才关播放器；按钮手动调方向锁 LANDSCAPE（双向横屏，
// 不是 LANDSCAPE_LEFT/RIGHT 单向）/ PORTRAIT_UP；app.json orientation 改
// "default" 放行横屏，App 全局锁竖（PORTRAIT_UP）兜底其余页面不转。
//
// 给 Developer 的可测契约：
// - 全屏钮 accessibilityLabel 仍为「全屏」（toggle 两态同名），图标
//   maximize（竖）/ minimize（横）；点按直接 lockAsync(LANDSCAPE=5)，
//   再点 lockAsync(PORTRAIT_UP=3)，全程不调用 VideoView 的
//   enterFullscreen/exitFullscreen（页内横屏，非原生全屏层）。
// - 横屏时下方内容区（简介/选集区等）不渲染（或 display:none 等效隐藏），
//   视频区撑满全屏（2027-01-02 横屏显式钉死 supersede 旧 flex/height:100%
//   口径：显式数值宽高=geo、flex:0、maxHeight=geo 高、无 aspectRatio，
//   不再是 16/9 定高留黑边）；控制行/顶栏仍在（暂停/全屏/返回可达）。
// - 横屏中硬件返回/顶栏返回：只退横屏（lock PORTRAIT_UP、下方恢复、
//   仍在播放器），第二次返回才关播放器；竖屏返回直接关播放器（既有口径）。
// - 抽屉打开时硬件返回先关抽屉（既有守卫优先），不顺带退横屏。
// - 横屏中播放器卸载须恢复 PORTRAIT_UP，不残留全局横屏。
// - lockAsync 拒绝（异常场景）不得崩溃、控制行仍可达（须 catch）。
// - app.json expo.orientation === "default"；App 挂载即全局
//   lockAsync(PORTRAIT_UP=3)（首页等非播放页锁竖）。
// mock 枚举已按真实包修正（__mocks__/screen-orientation.js）：
//   OrientationLock PORTRAIT_UP=3 / LANDSCAPE=5（旧 mock 1/4 为错值）。
//
// 第二轮补漏（2026-12-18，审查缺口，先红）：
// - 横屏中换源（资源抽屉选另一源、骨架取址后重开）后仍横屏，且硬件返回
//   先退横屏不关播放器（换源会让 App 层返回处理重注册，不得抢在播放器
//   横屏返回之前把播放器关掉）；第二次返回才关。
// - 退横屏 lockAsync(PORTRAIT_UP) 拒绝（L03 新口径，2026-12-18 supersede
//   旧「不回滚」）：回滚 landscape=true（下方仍隐藏、图标 minimize），
//   全屏钮可重试退横，二次返回关闭播放器逃生，不困死；详见
//   low-fix-20261218.test.tsx L03 组。（进横屏失败回滚口径不变。）
// - 横屏左右安全区：顶栏/底栏控件累计左 inset >= insets.left、右 >=
//   insets.right（刘海/挖孔不遮返回/全屏钮；实现可垫顶/底栏或外层容器）。
// - 横屏隐藏状态栏（声明式 <StatusBar hidden={landscape}/> 或等效
//   setHidden），退横屏恢复显示。
// - 抽屉 Modal supportedOrientations 须含 portrait + landscape（或
//   landscape-left+landscape-right），横屏开抽屉不被 iOS Modal 拽回竖屏、
//   竖屏开抽屉也不被拽去横屏（Sheet 共用组件，一处修全部抽屉）。
// - 横屏字幕覆盖层避左右/底安全区：累计 left >= insets.left+8、
//   right >= insets.right+8（保留边距）、bottom >= insets.bottom+16。
//
// 第三轮补漏（2026-12-18，抽屉安全区，先红）：
// - 横屏开抽屉（Sheet 共用组件，一处修全部抽屉）：标题累计左 >= insets.left、
//   关闭钮累计右 >= insets.right、内容累计左/右 >= insets.left/right、
//   内容累计底 >= insets.bottom（刘海/挖孔/Home 条不遮标题/关闭钮/内容；
//   实现可垫 card/head/body 或外层 wrap，累计口径不绑位置。现状 head/body
//   固定 paddingHorizontal 16、card 固定 paddingBottom 20，横屏左 44/右 34/
//   底 21 时各边都不够。竖屏 insets 左右通常为 0，垫法不得把竖屏抽屉撑变形。）
// 性能（章程规范7）：条件等待 waitFor，无固定真实 sleep，不渲染全量列表。
import { act, fireEvent, render, waitFor, within } from "@testing-library/react-native";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { BackHandler, Dimensions, StatusBar, StyleSheet } from "react-native";
import * as ScreenOrientation from "expo-screen-orientation";
import * as SafeArea from "react-native-safe-area-context";
import App from "../App";
import { __resetOrientationControllerForTest } from "../src/orientation";
import { installFetch, makeFetchMock, playableStreamRes } from "./mock-fetch";

declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// 等待预算（CR-20261220）：全量 731 条串行负载下渲染/定时器被拉伸，
// openPlayer 原四段各 5s 已在 CI #34 与本地冷缓存单跑复发超时（标记迟到、
// 非永不出现），waitFor 默认 ~1s 更不够。统一 10s：依据 low-fix 同链 6s、
// p0-autoswitch 同链 15s、套件普遍 8s，5s 已被证伪取 10s；换源骨架链
// 保留 15s（WAIT_LONG）。预算只决定真失败时多久报错，成功即返回不拖慢；
// 多段链的 it 另给 40000 per-it 上限（换源两条先例）防撞 jest 30s。
const WAIT = { timeout: 10000 };
const WAIT_LONG = { timeout: 15000 };

// 方向锁 mock（moduleNameMapper 指向 __mocks__/screen-orientation.js，jest.fn 可断言）
const lockAsync = (ScreenOrientation as any).lockAsync as jest.Mock<any>;
const LOCK = (ScreenOrientation as any).OrientationLock;
const lockCalls = () => lockAsync.mock.calls.map((c: any[]) => c[0]);
// 第五批几何根治 supersede（2027-01-01 整改轮1）：布局方向事实源
// 改窗口尺寸（windowWidth>windowHeight），方向锁只管意图。旧 mock
// 锁成功但窗口仍竖屏=真机不存在的状态，下方区/遮罩断言随之失效。
// 忠实模拟真机：锁成功同时窗口旋转（横 844x390 同骨架 L9 先例、
// 竖恢复 750x1334）；锁失败的 override 不旋转、门控落定才旋转。
const setWindowForLock = (v: number) => {
  const d = v === 5 ? { width: 844, height: 390 } : { width: 750, height: 1334 };
  Dimensions.set({
    window: { ...d, scale: 2, fontScale: 1 },
    screen: { ...d, scale: 2, fontScale: 1 },
  } as any);
};
const lockSucceedsRotatingWindow = async (v: number) => { setWindowForLock(v); };

// safe-area mock 的 insets 为同一对象引用（__mocks__/safe-area-context.js）：
// 渲染前改字段即模拟刘海机横屏安全区，beforeEach 复位防串例
const mockInsets = (SafeArea as any).useSafeAreaInsets() as { top: number; left: number; bottom: number; right: number };
// StatusBar 无 host 节点（渲染 null）：声明式 hidden 看其 props stack 当前值
// _currentValues，命令式 setHidden 看 spy 末次调用，二者任一生效即算隐藏
const setHiddenSpy = jest.spyOn(StatusBar, "setHidden");
const statusBarHidden = (): boolean => {
  const calls = setHiddenSpy.mock.calls;
  if (calls.length) return calls[calls.length - 1][0] === true;
  return (StatusBar as any)._currentValues?.hidden?.value === true;
};

// expo-video mock：enter/exitFullscreen 用共享 jest.fn，断言页内横屏不走原生全屏
const mockEnterFullscreen = jest.fn();
const mockExitFullscreen = jest.fn();
const mockPlayer: any = {
  currentTime: 0,
  duration: 100,
  bufferedPosition: 0,
  volume: 1,
  muted: false,
  playbackRate: 1,
  loop: false,
  maxResolution: null,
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
        enterFullscreen: mockEnterFullscreen,
        exitFullscreen: mockExitFullscreen,
        startPictureInPicture: jest.fn(),
        stopPictureInPicture: jest.fn(),
      }));
      return <View {...props} />;
    }),
    isPictureInPictureSupported: () => false,
  };
});

// mock CMS：3 集剧，简介为下方内容区唯一标记
const eps3 = [1, 2, 3].map((n) => `第${n}集$https://a.com/${n}.m3u8`).join("#");
const detail = {
  vod_id: 601,
  vod_name: "横屏测试剧",
  vod_pic: "",
  type_name: "电视剧",
  vod_year: 2024,
  vod_actor: "张三",
  vod_content: "横屏简介标记文本",
  vod_play_url: eps3,
};
// 备用源同片（vod_id 不同、流地址 b.com，换源完成以 replace 到 b.com 为证）
const detail2 = {
  ...detail,
  vod_id: 602,
  vod_play_url: [1, 2, 3].map((n) => `第${n}集$https://b.com/${n}.m3u8`).join("#"),
};
// 置 true 时备用源详情取址为空 -> 换源骨架转失败态（beforeEach 复位）
let failSecondDetail = false;
// 备用源列表门控（CR-20261220 去竞争）：原 300ms 固定延迟定竞速顺序，
// 全量负载下抖动可翻序。改 deferred：备用源首页/分类列表挂起，openPlayer
// 等主源落定进播放器后才放行，顺序由测试控制不靠墙钟（beforeEach 重建）。
let releaseSecondSourceList: () => void = () => {};
let secondSourceListGate = new Promise<void>((r) => { releaseSecondSourceList = r; });
const mockFetch = makeFetchMock(async (u) => {
  if (u.includes("subs.example.com")) {
    return {
      ok: true, status: 200, json: async () => ({}),
      text: async () => "WEBVTT\n\n00:00.000 --> 00:10.000\n字幕标记文本\n",
    };
  }
  // CR-20261231 验可播：清单+非空分片（旧 mock 分片落 404 判 unplayable）
  const stream = playableStreamRes(u);
  if (stream) return stream;
  if (u.includes("cms2.example.com")) {
    if (u.includes("ids=602")) {
      return { ok: true, status: 200, json: async () => ({ list: failSecondDetail ? [] : [detail2] }), text: async () => "" };
    }
    // 分类/首页列表挂起门控且不返卡（防竞速抢成初始源、换源变 no-op 假绿；
    // 空列表即时返回也会抢成当前源致分类空，故等主源落定后由 openPlayer
    // 放行）；只有按标题搜索（探活/换源）才即时命中同片
    const isSearch = u.includes("wd=");
    if (!isSearch) await secondSourceListGate;
    return {
      ok: true, status: 200,
      json: async () => ({ list: isSearch ? [detail2] : [], class: [{ type_id: 2, type_name: "电视剧" }], pagecount: 1 }),
      text: async () => "",
    };
  }
  if (u.includes("ac=videolist") && u.includes("ids=601")) {
    return { ok: true, status: 200, json: async () => ({ list: [detail] }), text: async () => "" };
  }
  if (u.includes("ac=list") || u.includes("ac=videolist")) {
    return {
      ok: true,
      status: 200,
      json: async () => ({
        list: [{ vod_id: 601, vod_name: "横屏测试剧", vod_pic: "", type_name: "电视剧", vod_year: 2024, vod_hits: 10, vod_play_url: eps3 }],
        class: [{ type_id: 2, type_name: "电视剧" }],
        pagecount: 1,
      }),
      text: async () => "",
    };
  }
  if (u.includes("search_subjects")) {
    return { ok: true, status: 200, json: async () => ({ subjects: [] }), text: async () => "" };
  }
  return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
});

// BackHandler 捕获：pressBack 按注册逆序调用（与 RN 一致），首个返回 true 即消费
const backHandlers: Array<() => boolean> = [];
const pressBack = async (): Promise<boolean> => {
  let handled = false;
  await act(async () => {
    for (let i = backHandlers.length - 1; i >= 0; i--) {
      if (backHandlers[i]()) {
        handled = true;
        break;
      }
    }
  });
  return handled;
};

beforeEach(async () => {
  __resetOrientationControllerForTest();
  await AsyncStorage.clear();
  await AsyncStorage.setItem("luna-language", "zh-CN");
  await AsyncStorage.setItem("luna-disclaimer-accepted", "1");
  // 种子口径（CR-20261219）：s1 不得命名「测试源」——测试源不可为默认，
  // 且有常规源时浏览/分类池排除测试源，双源换源例会查不到 s1 的剧。
  await AsyncStorage.setItem(
    "luna-video-sources",
    JSON.stringify([{ id: "s1", name: "主源", api: "https://cms.example.com/api", enabled: true, isDefault: true }]),
  );
  installFetch(mockFetch);
  failSecondDetail = false;
  secondSourceListGate = new Promise<void>((r) => { releaseSecondSourceList = r; });
  mockInsets.top = 0;
  mockInsets.left = 0;
  mockInsets.bottom = 0;
  mockInsets.right = 0;
  setHiddenSpy.mockClear();
  mockPlayer.currentTime = 0;
  mockPlayer.replace.mockClear();
  mockEnterFullscreen.mockClear();
  mockExitFullscreen.mockClear();
  lockAsync.mockClear();
  setWindowForLock(3);
  lockAsync.mockImplementation(lockSucceedsRotatingWindow);
  backHandlers.length = 0;
  jest.spyOn(BackHandler, "addEventListener").mockImplementation((_ev: any, cb: any) => {
    backHandlers.push(cb);
    return {
      remove: () => {
        const i = backHandlers.indexOf(cb);
        if (i >= 0) backHandlers.splice(i, 1);
      },
    } as any;
  });
});

const openPlayer = async (utils: any) => {
  // 去竞争（CR-20261220）：先等挂载竞速落定（首页卡上屏=主源已胜出、
  // 全局锁竖已发）再点分类，不与挂载期取源/渲染抢跑
  await waitFor(() => {
    utils.getByText("横屏测试剧");
    expect(lockCalls()).toContain(3);
  }, WAIT);
  await fireEvent.press(utils.getByLabelText("分类"));
  await waitFor(() => utils.getByText("横屏测试剧"), WAIT);
  await fireEvent.press(utils.getByLabelText("横屏测试剧"));
  await waitFor(() => utils.getByText(/播放第1集/), WAIT);
  await fireEvent.press(utils.getByText(/播放第1集/));
  // 合并等待段：一个 waitFor 同时等落定状态（暂停钮+下方简介标记），
  // 不再四段串行各烧一份预算、末段等附带文本（#34 超时点）
  await waitFor(() => {
    utils.getByLabelText("暂停");
    utils.getByText("横屏简介标记文本");
  }, WAIT);
  // 主源已落定，放行备用源列表（空列表迟到不得抢源）并 flush 落定
  await act(async () => { releaseSecondSourceList(); });
  // 进播放器前的全局锁竖调用不计入横屏 toggle 序列
  lockAsync.mockClear();
};

// 下方内容区标记：简介文本（第二批集数只在元信息一处，选集区头只写「选集」
 // 且与底栏同文案，不作下方标记；下方容器 testID 一并守）
const belowMarkers = ["横屏简介标记文本"];
const isHiddenOrAbsent = (utils: any, text: string) => {
  const node = utils.queryByText(text);
  if (!node) return true;
  let cur: any = node;
  while (cur) {
    const st = StyleSheet.flatten(cur.props?.style) || {};
    if (st.display === "none" || st.opacity === 0) return true;
    cur = cur.parent;
  }
  return false;
};
const expectBelowVisible = (utils: any) => {
  belowMarkers.forEach((m) => expect(isHiddenOrAbsent(utils, m)).toBe(false));
  expect(utils.queryByTestId("player-below-scroll")).toBeTruthy();
};
const expectBelowHidden = (utils: any) => {
  belowMarkers.forEach((m) => expect(isHiddenOrAbsent(utils, m)).toBe(true));
  expect(utils.queryByTestId("player-below-scroll")).toBeNull();
};
// RNTL v14 无 UNSAFE_getAllByProps：从 container 递归收集 props.name 匹配的图标节点
const iconCount = (utils: any, name: string): number => {
  let count = 0;
  const walk = (node: any) => {
    if (!node || typeof node !== "object") return;
    if (node.props?.name === name) count += 1;
    (node.children || []).forEach(walk);
  };
  walk(utils.container);
  return count;
};
// 累计安全区：从节点父链向上累加 padding/margin/绝对定位 offset（垫顶底栏
// 或垫外层容器都算数，只验控件实际离屏边的距离，不绑实现位置）
const cumulativeInset = (node: any, side: "left" | "right" | "bottom"): number => {
  const cap = side[0].toUpperCase() + side.slice(1);
  let sum = 0;
  let cur: any = node?.parent;
  while (cur) {
    const st = StyleSheet.flatten(cur.props?.style) || {};
    const pad = st[`padding${cap}`] ?? (side === "bottom" ? st.paddingVertical : st.paddingHorizontal) ?? st.padding ?? 0;
    const mar = st[`margin${cap}`] ?? (side === "bottom" ? st.marginVertical : st.marginHorizontal) ?? st.margin ?? 0;
    const off = typeof st[side] === "number" ? st[side] : 0;
    sum += (typeof pad === "number" ? pad : 0) + (typeof mar === "number" ? mar : 0) + off;
    cur = cur.parent;
  }
  return sum;
};
// 当前可见抽屉 Modal 的 props（host 节点 type="Modal"，visible 的只有一个）
const visibleModalProps = (utils: any): any => {
  let found: any = null;
  const walk = (node: any) => {
    if (!node || typeof node !== "object") return;
    if (node.type === "Modal" && node.props?.visible) found = node.props;
    (node.children || []).forEach(walk);
  };
  walk(utils.container);
  return found;
};
// 可见抽屉 Modal 内的首个匹配节点（下方内容区有同名集数钮、遮罩与关闭钮
// 同 label，须限定在 Modal 内并靠图标区分，避免量到抽屉外的节点假绿/假红）
const findInVisibleModal = (utils: any, match: (node: any) => boolean): any => {
  let found: any = null;
  const walk = (node: any, inModal: boolean) => {
    if (!node || typeof node !== "object" || found) return;
    const inside = inModal || (node.type === "Modal" && node.props?.visible);
    if (inside && match(node)) {
      found = node;
      return;
    }
    (node.children || []).forEach((c: any) => walk(c, inside));
  };
  walk(utils.container, false);
  return found;
};
const subtreeHasIcon = (node: any, name: string): boolean =>
  node?.props?.name === name || (node?.children || []).some((c: any) => subtreeHasIcon(c, name));

const fullscreenBtn = (utils: any) => utils.queryByLabelText("退出全屏") || utils.getByLabelText("全屏");
describe("播放器横屏方案A（页内横屏）", () => {
  it("app.json orientation=default 放行横屏（不再 portrait 写死）", () => {
    const appJson = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "app.json"), "utf8"));
    expect(appJson.expo.orientation).toBe("default");
  });

  it("mock 枚举对齐真实包：OrientationLock/Orientation 全值", () => {
    expect(LOCK).toEqual({
      DEFAULT: 0, ALL: 1, PORTRAIT: 2, PORTRAIT_UP: 3, PORTRAIT_DOWN: 4,
      LANDSCAPE: 5, LANDSCAPE_LEFT: 6, LANDSCAPE_RIGHT: 7, OTHER: 8, UNKNOWN: 9,
    });
    expect((ScreenOrientation as any).Orientation).toEqual({
      UNKNOWN: 0, PORTRAIT_UP: 1, PORTRAIT_DOWN: 2, LANDSCAPE_LEFT: 3, LANDSCAPE_RIGHT: 4,
    });
  });

  it("全局锁竖：App 挂载（首页）即 lockAsync(PORTRAIT_UP=3)，不锁横屏", async () => {
    await render(<App />);
    await waitFor(() => expect(lockCalls()).toContain(3), WAIT);
    expect(lockCalls()).not.toContain(5);
  });

  it("点全屏钮进页内横屏：手动 lock LANDSCAPE=5（双向），不走原生 enterFullscreen，下方隐藏、图标 minimize、控制行仍在", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    expectBelowVisible(utils);
    expect(iconCount(utils, "maximize")).toBeGreaterThan(0);
    await fireEvent.press(fullscreenBtn(utils));
    await waitFor(() => expect(lockCalls()).toContain(5), WAIT);
    // 双向横屏 LANDSCAPE=5，不是单向 LANDSCAPE_LEFT=6 / LANDSCAPE_RIGHT=7
    expect(lockCalls()).not.toContain(6);
    expect(lockCalls()).not.toContain(7);
    expect(mockEnterFullscreen).not.toHaveBeenCalled();
    expectBelowHidden(utils);
    expect(iconCount(utils, "minimize")).toBeGreaterThan(0);
    utils.getByLabelText("暂停");
    fullscreenBtn(utils);
    utils.getByLabelText("返回");
  }, 40000);

  it("横屏沉浸：视频区显式钉死撑满全屏（数值宽高=geo 844x390+flex0+maxHeight），不再 16/9 定高、底栏在场", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    await fireEvent.press(fullscreenBtn(utils));
    await waitFor(() => expect(lockCalls()).toContain(5), WAIT);
    const zone = utils.getByTestId("player-video-view").parent;
    expect(zone).not.toBeNull();
    const st = StyleSheet.flatten(zone!.props?.style) || {};
    // 2027-01-02 显式钉死契约（supersede 旧 flex/height:100% 撑满口径）：
    // 本例锁横屏模拟窗口=screen=844x390，geo 同值；显式数值宽高钉死
    // 全屏、flex:0 不再靠弹性撑、maxHeight 同高兜底、无 aspectRatio
    // 残留反推（旧口径 flex>=1/height:100% 与新实现互斥，不得回退）。
    expect(st.width).toBe(844);
    expect(st.height).toBe(390);
    expect(st.flex).toBe(0);
    expect(st.maxHeight).toBe(390);
    expect(st.aspectRatio).toBeUndefined();
    // 撑满不得把底栏挤出屏外：底栏仍在场
    expect(utils.queryByTestId("player-bottom-bar")).not.toBeNull();
  }, 40000);

  it("再点全屏钮 toggle 退横屏：lock PORTRAIT_UP=3，不走原生 exitFullscreen，下方恢复、图标 maximize", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    await fireEvent.press(fullscreenBtn(utils));
    await waitFor(() => expectBelowHidden(utils), WAIT);
    await fireEvent.press(fullscreenBtn(utils));
    await waitFor(() => expect(lockCalls()).toEqual([5, 3]), WAIT);
    expect(mockExitFullscreen).not.toHaveBeenCalled();
    expect(mockEnterFullscreen).not.toHaveBeenCalled();
    expectBelowVisible(utils);
    expect(iconCount(utils, "maximize")).toBeGreaterThan(0);
    expect(iconCount(utils, "minimize")).toBe(0);
  }, 40000);

  it("反复 toggle 三次方向锁序列 LANDSCAPE→PORTRAIT_UP→LANDSCAPE 不卡死", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    await fireEvent.press(fullscreenBtn(utils));
    await fireEvent.press(fullscreenBtn(utils));
    await fireEvent.press(fullscreenBtn(utils));
    await waitFor(() => expect(lockCalls()).toEqual([5, 3, 5]), WAIT);
    expectBelowHidden(utils);
  }, 40000);

  it("横屏中硬件返回先退横屏不关播放器，第二次返回才关", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    await fireEvent.press(fullscreenBtn(utils));
    await waitFor(() => expectBelowHidden(utils), WAIT);
    expect(await pressBack()).toBe(true);
    await waitFor(() => expect(lockCalls()).toEqual([5, 3]), WAIT);
    // 仍在播放器、下方恢复
    utils.getByLabelText("暂停");
    fullscreenBtn(utils);
    expectBelowVisible(utils);
    expect(await pressBack()).toBe(true);
    await waitFor(() => expect(utils.queryByLabelText("全屏")).toBeNull(), WAIT);
  }, 40000);

  it("横屏中顶栏返回钮先退横屏不关播放器，第二次返回才关", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    await fireEvent.press(fullscreenBtn(utils));
    await waitFor(() => expectBelowHidden(utils), WAIT);
    await fireEvent.press(utils.getByLabelText("返回"));
    await waitFor(() => expect(lockCalls()).toEqual([5, 3]), WAIT);
    utils.getByLabelText("暂停");
    expectBelowVisible(utils);
    await fireEvent.press(utils.getByLabelText("返回"));
    await waitFor(() => expect(utils.queryByLabelText("全屏")).toBeNull(), WAIT);
  }, 40000);

  it("竖屏硬件返回直接关播放器（包B L07：从未横屏不发多余锁竖）", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    expect(await pressBack()).toBe(true);
    await waitFor(() => expect(utils.queryByLabelText("全屏")).toBeNull(), WAIT);
    expect(lockCalls()).toEqual([]);
  }, 40000);

  it("横屏中开选集抽屉，硬件返回先关抽屉不退横屏，再返回才退横屏", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    await fireEvent.press(fullscreenBtn(utils));
    await waitFor(() => expectBelowHidden(utils), WAIT);
    await fireEvent.press(utils.getByLabelText("选集"));
    // 横屏下方区卸载：「选集」文案=底栏钮+抽屉标题共 2 处
    await waitFor(() => expect(utils.getAllByText("选集")).toHaveLength(2), WAIT);
    expect(await pressBack()).toBe(true);
    // 抽屉已关（只剩底栏一处）、仍横屏（下方仍隐藏、未 lock 竖屏）
    await waitFor(() => expect(utils.getAllByText("选集")).toHaveLength(1), WAIT);
    expectBelowHidden(utils);
    expect(lockCalls()).toEqual([5]);
    expect(await pressBack()).toBe(true);
    await waitFor(() => expect(lockCalls()).toEqual([5, 3]), WAIT);
    expectBelowVisible(utils);
  }, 40000);

  it("横屏中播放器卸载恢复 PORTRAIT_UP，不残留全局横屏", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    await fireEvent.press(fullscreenBtn(utils));
    await waitFor(() => expect(lockCalls()).toEqual([5]), WAIT);
    await act(async () => {
      utils.unmount();
    });
    expect(lockCalls()).toEqual([5, 3]);
  }, 40000);

  it("异常场景：lockAsync 拒绝时点全屏不崩溃、控制行仍可达", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    lockAsync.mockImplementation(async () => {
      throw new Error("orientation lock denied");
    });
    await fireEvent.press(fullscreenBtn(utils));
    await waitFor(() => expect(lockCalls()).toContain(5), WAIT);
    utils.getByLabelText("暂停");
    fullscreenBtn(utils);
    expect(mockEnterFullscreen).not.toHaveBeenCalled();
  }, 40000);
});

describe("播放器横屏补漏（第二轮：换源返回/退横屏失败/安全区/状态栏/抽屉方向/字幕）", () => {
  it("横屏换源后仍横屏，硬件返回先退横屏不关播放器，第二次返回才关", async () => {
    await AsyncStorage.setItem(
      "luna-video-sources",
      JSON.stringify([
        { id: "s1", name: "主源", api: "https://cms.example.com/api", enabled: true, isDefault: true },
        { id: "s2", name: "备用源", api: "https://cms2.example.com/api", enabled: true },
      ]),
    );
    const utils = await render(<App />);
    await openPlayer(utils);
    // 初始确为主源 a.com（防竞速抢源致换源 no-op 假绿）
    expect(mockPlayer.replace.mock.calls.some((c: any[]) => String(c[0]?.uri || "").includes("a.com"))).toBe(true);
    expect(mockPlayer.replace.mock.calls.some((c: any[]) => String(c[0]?.uri || "").includes("b.com"))).toBe(false);
    await fireEvent.press(fullscreenBtn(utils));
    await waitFor(() => expectBelowHidden(utils), WAIT);
    // 横屏中开资源抽屉选备用源：骨架取址后以新源重开同一集
    await fireEvent.press(utils.getByLabelText("资源"));
    await waitFor(() => utils.getByText("资源与测速"), WAIT);
    await fireEvent.press(utils.getByLabelText("备用源"));
    await waitFor(
      () =>
        expect(
          mockPlayer.replace.mock.calls.some((c: any[]) => String(c[0]?.uri || "").includes("b.com")),
        ).toBe(true),
      WAIT_LONG,
    );
    await waitFor(() => expect(utils.queryByTestId("player-skeleton")).toBeNull(), WAIT);
    // 换源完成仍横屏：下方仍隐藏、未 lock 竖屏、控制行在
    expectBelowHidden(utils);
    expect(lockCalls()).toEqual([5]);
    utils.getByLabelText("暂停");
    // 硬件返回先退横屏（不得被换源后重注册的 App 层返回抢先关播放器）
    expect(await pressBack()).toBe(true);
    await waitFor(() => expect(lockCalls()).toEqual([5, 3]), WAIT);
    utils.getByLabelText("暂停");
    fullscreenBtn(utils);
    expectBelowVisible(utils);
    expect(await pressBack()).toBe(true);
    await waitFor(() => expect(utils.queryByLabelText("全屏")).toBeNull(), WAIT);
  }, 40000);

  it("横屏换源失败骨架返回回播放器仍横屏，再返回先退横屏不关播放器", async () => {
    await AsyncStorage.setItem(
      "luna-video-sources",
      JSON.stringify([
        { id: "s1", name: "主源", api: "https://cms.example.com/api", enabled: true, isDefault: true },
        { id: "s2", name: "备用源", api: "https://cms2.example.com/api", enabled: true },
      ]),
    );
    const utils = await render(<App />);
    await openPlayer(utils);
    expect(mockPlayer.replace.mock.calls.some((c: any[]) => String(c[0]?.uri || "").includes("a.com"))).toBe(true);
    expect(mockPlayer.replace.mock.calls.some((c: any[]) => String(c[0]?.uri || "").includes("b.com"))).toBe(false);
    await fireEvent.press(fullscreenBtn(utils));
    await waitFor(() => expectBelowHidden(utils), WAIT);
    failSecondDetail = true;
    await fireEvent.press(utils.getByLabelText("资源"));
    await waitFor(() => utils.getByText("资源与测速"), WAIT);
    await fireEvent.press(utils.getByLabelText("备用源"));
    // 骨架失败态出现（重试钮为证），硬件返回先关骨架回播放器
    await waitFor(() => utils.getByTestId("player-skeleton"), WAIT_LONG);
    await waitFor(() => utils.getByLabelText("重试"), WAIT_LONG);
    expect(await pressBack()).toBe(true);
    await waitFor(() => expect(utils.queryByTestId("player-skeleton")).toBeNull(), WAIT);
    // 回到播放器仍横屏，再返回先退横屏（骨架关闭后 App 层返回重注册不得抢先关播放器）
    expectBelowHidden(utils);
    expect(lockCalls()).toEqual([5]);
    expect(await pressBack()).toBe(true);
    await waitFor(() => expect(lockCalls()).toEqual([5, 3]), WAIT);
    utils.getByLabelText("暂停");
    expectBelowVisible(utils);
    expect(await pressBack()).toBe(true);
    await waitFor(() => expect(utils.queryByLabelText("全屏")).toBeNull(), WAIT);
  }, 40000);

  it("异常场景：退横屏 lockAsync(PORTRAIT_UP) 拒绝回滚横屏态（L03），二次返回关闭逃生不困死", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    await fireEvent.press(fullscreenBtn(utils));
    await waitFor(() => expectBelowHidden(utils), WAIT);
    // 只让退横屏的锁竖失败（进横屏已成功）
    lockAsync.mockImplementation(async (v: number) => {
      if (v === 3) throw new Error("orientation lock denied");
    });
    expect(await pressBack()).toBe(true);
    await waitFor(() => expect(lockCalls()).toEqual([5, 3]), WAIT);
    // L03 回滚 landscape=true：下方仍隐藏、图标 minimize，仍在播放器
    await act(async () => {});
    expectBelowHidden(utils);
    expect(iconCount(utils, "minimize")).toBeGreaterThan(0);
    expect(iconCount(utils, "maximize")).toBe(0);
    utils.getByLabelText("暂停");
    // 二次返回关闭播放器逃生，不困死在横屏（卸载清理至多再补一发锁竖）
    expect(await pressBack()).toBe(true);
    await waitFor(() => expect(utils.queryByLabelText("全屏")).toBeNull(), WAIT);
  }, 40000);

  it("横屏左右安全区：顶栏/底栏控件避开刘海（左 inset 44 / 右 inset 34 不对称防写死）", async () => {
    mockInsets.left = 44;
    mockInsets.right = 34;
    mockInsets.bottom = 21;
    const utils = await render(<App />);
    await openPlayer(utils);
    await fireEvent.press(fullscreenBtn(utils));
    await waitFor(() => expectBelowHidden(utils), WAIT);
    expect(cumulativeInset(utils.getByLabelText("返回"), "left")).toBeGreaterThanOrEqual(44);
    // 第二批删音量/上下集假控件：顶栏右端以「更多」守、底栏左端以「选集」守
    expect(utils.queryByLabelText("音量")).toBeNull();
    expect(cumulativeInset(utils.getByLabelText("更多"), "right")).toBeGreaterThanOrEqual(34);
    expect(cumulativeInset(within(utils.getByTestId("player-bottom-bar")).getByLabelText("选集"), "left")).toBeGreaterThanOrEqual(44);
    expect(cumulativeInset(fullscreenBtn(utils), "right")).toBeGreaterThanOrEqual(34);
  }, 40000);

  it("状态栏：竖屏控件态隐、横屏恒隐、退横屏控件态仍隐（原型屏7）", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    expect(statusBarHidden()).toBe(true); // 竖屏控件显时无状态栏
    await fireEvent.press(fullscreenBtn(utils));
    await waitFor(() => expectBelowHidden(utils), WAIT);
    await waitFor(() => expect(statusBarHidden()).toBe(true), WAIT);
    await fireEvent.press(fullscreenBtn(utils));
    await waitFor(() => expectBelowVisible(utils), WAIT);
    // 退横屏后控件仍显，状态栏仍隐；控件隐恢复由
    // experience-batch2 statusBarHidden 纯函数三态守卫
    await waitFor(() => expect(statusBarHidden()).toBe(true), WAIT);
  }, 40000);

  it("横屏开抽屉 Modal supportedOrientations 含 portrait + landscape（不被拽回竖屏）", async () => {
    const utils = await render(<App />);
    await openPlayer(utils);
    await fireEvent.press(fullscreenBtn(utils));
    await waitFor(() => expectBelowHidden(utils), WAIT);
    await fireEvent.press(utils.getByLabelText("选集"));
    await waitFor(() => expect(utils.getAllByText("选集")).toHaveLength(2), WAIT);
    const props = visibleModalProps(utils);
    expect(props).not.toBeNull();
    const orientations: string[] = props.supportedOrientations || [];
    expect(orientations).toContain("portrait");
    expect(
      orientations.includes("landscape") ||
        (orientations.includes("landscape-left") && orientations.includes("landscape-right")),
    ).toBe(true);
  }, 40000);

  it("横屏字幕避左右/底安全区（left>=inset+8、right>=inset+8、bottom>=inset+16）", async () => {
    mockInsets.left = 44;
    mockInsets.right = 34;
    mockInsets.bottom = 21;
    await AsyncStorage.setItem("luna-subtitle-url", "https://subs.example.com/s.vtt");
    const utils = await render(<App />);
    await openPlayer(utils);
    await waitFor(() => utils.getByText("字幕标记文本"), WAIT);
    await fireEvent.press(fullscreenBtn(utils));
    await waitFor(() => expectBelowHidden(utils), WAIT);
    const cue = utils.getByText("字幕标记文本");
    expect(cumulativeInset(cue, "left")).toBeGreaterThanOrEqual(44 + 8);
    expect(cumulativeInset(cue, "right")).toBeGreaterThanOrEqual(34 + 8);
    expect(cumulativeInset(cue, "bottom")).toBeGreaterThanOrEqual(21 + 16);
  }, 40000);

  it("横屏抽屉安全区：选集抽屉标题/关闭钮/内容避左右刘海与底安全区（左 inset 44 / 右 inset 34 / 底 inset 21 不对称防写死）", async () => {
    mockInsets.left = 44;
    mockInsets.right = 34;
    mockInsets.bottom = 21;
    const utils = await render(<App />);
    await openPlayer(utils);
    await fireEvent.press(fullscreenBtn(utils));
    await waitFor(() => expectBelowHidden(utils), WAIT);
    await fireEvent.press(utils.getByLabelText("选集"));
    await waitFor(() => expect(utils.getAllByText("选集")).toHaveLength(2), WAIT);
    const title = findInVisibleModal(utils, (n) => n.props?.children === "选集");
    // 关闭钮与遮罩同 label「关闭」，靠 x 图标区分；集数钮下方内容区也有同名，限定 Modal 内
    const closeBtn = findInVisibleModal(
      utils,
      (n) => n.props?.accessibilityLabel === "关闭" && subtreeHasIcon(n, "x"),
    );
    const epBtn = findInVisibleModal(utils, (n) => n.props?.accessibilityLabel === "第1集");
    expect(closeBtn).not.toBeNull();
    expect(epBtn).not.toBeNull();
    // 内容右为容器右 padding 代理（末列集数钮靠右，容器不垫右 inset 即被刘海遮）；
    // 一次列全各边达标情况，失败输出直接指出哪边不够，不逐边往返
    expect({
      标题左: cumulativeInset(title, "left") >= 44,
      关闭钮右: cumulativeInset(closeBtn, "right") >= 34,
      内容左: cumulativeInset(epBtn, "left") >= 44,
      内容右: cumulativeInset(epBtn, "right") >= 34,
      内容底: cumulativeInset(epBtn, "bottom") >= 21,
    }).toEqual({ 标题左: true, 关闭钮右: true, 内容左: true, 内容右: true, 内容底: true });
  }, 40000);
});
