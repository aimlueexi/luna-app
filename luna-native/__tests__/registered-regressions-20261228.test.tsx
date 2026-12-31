// QA 先行用例（CR-20261228-registered-regressions，f61ffea 两条知情
// 登记退步清零）。只改测试不改业务代码；目标未实现时本文件应红。
// Architect 定版目标：
//  ① tiny 档：竖屏 w<=320 且 subtitleCompact 时字号 11/行高
//     14，budgetTiny=2*ceil(14*clamp(fs,0.85,1.3))+4；
//     centerShiftUp 按旧 compact budget 派生不变，故 subtitleGap=
//     节省量（fs1.3:46-42=+4；fs1.15:42-38=+4）。
//     审查 M1（整改轮1）：w<=320 时 compact 门槛由 fs>=1.15
//     降为 fs>1.05、tiny 随 compact，故 320/fs1.06/1.10/1.14
//     亦为 tiny 且 subtitleGap>=4、spinnerGap>=2、转圈顶边>=0
//     （Developer 随后实现，本文件先行应红这三条）；fs1.05
//     不进（严格 >）、321/fs1.14 不进（非320门槛不放宽）。
//  ② 转圈：竖屏 w<=320 时 geo.spinnerSize=64、spinnerShiftUp=0；
//     其余 72/4。spinnerGap 按新半高算，320 全 fs 下弧 gap>=2、
//     顶边=zoneH/2-centerShiftUp-spinnerShiftUp-spinnerSize/2>=0。
//  ③ 非 320 档基线已随 B3-34 字号下调更新（竖13/18、横14/18、budget按18行高）。
// 基线值来源：2026-12-28 QA 以 tsc 编译现行 src/landscapeLayout.ts
// 后 node 跑 playerGeometry 矩阵实测（改前 gap=0、转圈顶边
// 320/fs1=-4、fs1.15=-2、fs1.3=-6），下表写死对照。
// geo 若暴露 subtitleTiny 字段则一并断言；字段名未定，以
// subtitleFontSize/subtitleLineHeight/subtitleBudgetH 为准。
import { act, cleanup, render, within } from "@testing-library/react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { Dimensions, StyleSheet } from "react-native";
import * as SafeArea from "react-native-safe-area-context";
import {
  PlayerPage,
  __setBufferSwitchMsForTest,
  __setFirstFrameSwitchMsForTest,
  __setSlowBufferMsForTest,
} from "../src/Player";
import { playerGeometry } from "../src/landscapeLayout";
import { __resetOrientationControllerForTest } from "../src/orientation";
import { tr, trf } from "../src/i18n";

const geo = (extra: any = {}): any =>
  playerGeometry({
    w: 320, h: 640, landscape: false,
    insets: { top: 0, left: 0, right: 0, bottom: 0 },
    controlsVisible: true, subtitleTrackEnabled: true, fontScale: 1,
    ...extra,
  } as any);
const zoneHOf = (w: number, h: number, landscape: boolean) =>
  landscape ? h : (w * 9) / 16;
const spinnerTop = (g: any, w: number, h: number, landscape = false) =>
  zoneHOf(w, h, landscape) / 2 - g.centerShiftUp - g.spinnerShiftUp - g.spinnerSize / 2;
const expectTiny = (g: any, tiny: boolean) => {
  if ("subtitleTiny" in g) expect(g.subtitleTiny).toBe(tiny);
};

// ================= ①+② 320 竖屏矩阵（目标值） =================
describe("320 竖屏 tiny 档 + 转圈 64（登记退步清零）", () => {
  // [fs, compact, font, line, budget, shift, extra, gap, spinnerGap, top]
  const rows: Array<[number, boolean, number, number, number, number, number, number, number, number]> = [
    [1, false, 13, 18, 40, 50, 10, 0, 2, 8],
    [1.15, true, 11, 14, 38, 52, 12, 4, 6, 6],
    [1.3, true, 11, 14, 42, 56, 16, 4, 6, 2],
    [1.5, true, 11, 14, 42, 56, 16, 4, 6, 2], // fs 钳 1.3，同 fs1.3
  ];
  for (const [fs, compact, font, line, budget, shift, extra, gap, sGap, top] of rows) {
    it(`320 fs${fs}：字号${font}/${line} budget${budget} shift不变${shift} gap=${gap} 转圈64/0 下弧${sGap} 顶边${top}`, () => {
      const g = geo({ fontScale: fs });
      expect(g.subtitleCompact).toBe(compact);
      expectTiny(g, fs >= 1.15);
      expect(g.subtitleFontSize).toBe(font);
      expect(g.subtitleLineHeight).toBe(line);
      expect(g.subtitleBudgetH).toBe(budget);
      // shift 按新 budget 派生（tiny 档 shift 不变、常态档随 budget 收紧减小）
      expect(g.centerShiftUp).toBe(shift);
      expect(g.centerExtraShiftUp).toBe(extra);
      expect(g.subtitleGap).toBe(gap);
      if (fs >= 1.15) expect(g.subtitleGap).toBeGreaterThan(0); // 完成条件：有余量非恰0
      expect(g.spinnerSize).toBe(64);
      expect(g.spinnerShiftUp).toBe(0);
      expect(g.spinnerGap).toBe(sGap);
      expect(g.spinnerGap).toBeGreaterThanOrEqual(2); // 下弧不盖双行字幕
      expect(spinnerTop(g, 320, 640)).toBe(top);
      expect(spinnerTop(g, 320, 640)).toBeGreaterThanOrEqual(0); // 顶弧不越界
      // 其余几何不动
      expect(g.subtitleBottom).toBe(66);
      expect(g.subtitleLeft).toBe(16);
      expect(g.subtitleRight).toBe(16);
      expect(g.subtitleMaxWidth).toBe(288);
      expect(g.centerGap).toBe(12);
      expect(g.bottomBar.totalH).toBe(60);
    });
  }

  // 审查 M1：320 竖屏 fs1.06/1.10/1.14 目标 tiny（compact 门槛
  // fs>1.05、tiny 随 compact）。精确值按公式派生：shift 按旧
  // compact budget（38/40/42），tiny budget 34/36/36，节省量
  // 转 gap（4/4/6）；转圈 64/0 下弧 6/6/8、顶边 10/8/6。
  // [fs, budget, shift, extra, gap, spinnerGap, top]
  const m1Rows: Array<[number, number, number, number, number, number, number]> = [
    [1.06, 34, 48, 8, 4, 6, 10],
    [1.1, 36, 50, 10, 4, 6, 8],
    [1.14, 36, 52, 12, 6, 8, 6],
  ];
  for (const [fs, budget, shift, extra, gap, sGap, top] of m1Rows) {
    it(`M1 320 fs${fs}：tiny 11/14 budget${budget} shift${shift} subtitleGap=${gap}>=4 转圈64/0 spinnerGap=${sGap}>=2 顶边${top}>=0`, () => {
      const g = geo({ fontScale: fs });
      expect(g.subtitleCompact).toBe(true);
      expectTiny(g, true);
      expect(g.subtitleFontSize).toBe(11);
      expect(g.subtitleLineHeight).toBe(14);
      expect(g.subtitleBudgetH).toBe(budget);
      expect(g.centerShiftUp).toBe(shift);
      expect(g.centerExtraShiftUp).toBe(extra);
      expect(g.subtitleGap).toBe(gap);
      expect(g.subtitleGap).toBeGreaterThanOrEqual(4);
      expect(g.spinnerSize).toBe(64);
      expect(g.spinnerShiftUp).toBe(0);
      expect(g.spinnerGap).toBe(sGap);
      expect(g.spinnerGap).toBeGreaterThanOrEqual(2);
      expect(spinnerTop(g, 320, 640)).toBe(top);
      expect(spinnerTop(g, 320, 640)).toBeGreaterThanOrEqual(0);
      expect(g.subtitleBottom).toBe(66);
      expect(g.subtitleMaxWidth).toBe(288);
    });
  }

  it("M1 边界守护：320 fs1.05 不进 tiny（严格>1.05，13/18 budget42 gap0），转圈仍64/0", () => {
    const g = geo({ fontScale: 1.05 });
    expect(g.subtitleCompact).toBe(false);
    expectTiny(g, false);
    expect(g.subtitleFontSize).toBe(13);
    expect(g.subtitleLineHeight).toBe(18);
    expect(g.subtitleBudgetH).toBe(42);
    expect(g.centerShiftUp).toBe(52);
    expect(g.centerExtraShiftUp).toBe(12);
    expect(g.subtitleGap).toBe(0);
    expect(g.spinnerSize).toBe(64);
    expect(g.spinnerShiftUp).toBe(0);
    expect(g.spinnerGap).toBe(2);
    expect(spinnerTop(g, 320, 640)).toBe(6);
  });

  it("M1 非320守护：321 fs1.14 不降档（门槛仍fs>=1.15，13/18 budget46），转圈72/4", () => {
    const g = geo({ w: 321, fontScale: 1.14 });
    expect(g.subtitleCompact).toBe(false);
    expectTiny(g, false);
    expect(g.subtitleFontSize).toBe(13);
    expect(g.subtitleLineHeight).toBe(18);
    expect(g.subtitleBudgetH).toBe(46);
    expect(g.spinnerSize).toBe(72);
    expect(g.spinnerShiftUp).toBe(4);
  });

  it("w<320（300）fs1.3：tiny 与转圈64 同样适用（gap 保证仅 320 档，不在此断言）", () => {
    const g = geo({ w: 300, fontScale: 1.3 });
    expectTiny(g, true);
    expect(g.subtitleFontSize).toBe(11);
    expect(g.subtitleLineHeight).toBe(14);
    expect(g.subtitleBudgetH).toBe(42);
    expect(g.centerShiftUp).toBe(50.375); // 旧 budget 派生不变
    expect(g.spinnerSize).toBe(64);
    expect(g.spinnerShiftUp).toBe(0);
    expect(spinnerTop(g, 300, 640)).toBe(2);
  });
});

// ================= ③ 非 320 档 B3-34 新基线（守护） =================
describe("非320档几何 B3-34 新基线（竖13/18横14/18，budget按18行高）", () => {
  const bar = {
    progressH: 20, controlsH: 36, bottomPad: 4, totalH: 60,
    progressTouchH: 44, progressHitSlop: 12, progressHitPadTop: 12, layoutH: 72,
  };
  // [标签, 输入, 期望(除 hudShiftUp 外逐值), hudShiftUp]
  const rows: Array<[string, any, any, number]> = [
    ["321 fs1 边界", { w: 321, fontScale: 1 }, {
      centerGap: 12, lockPlacement: { size: 40, right: 8, top: 58 },
      subtitleBottom: 66, subtitleLeft: 16, subtitleRight: 16, bottomBar: bar,
      centerShiftUp: 49.71875, centerExtraShiftUp: 9.71875, subtitleMaxWidth: 289,
      subtitleBudgetH: 40, subtitleGap: 0, subtitleCompact: false,
      subtitleFontSize: 13, subtitleLineHeight: 18,
      spinnerSize: 72, spinnerShiftUp: 4, spinnerGap: 2,
    }, 14.28125],
    ["321 fs1.3 边界不tiny", { w: 321, fontScale: 1.3 }, {
      centerGap: 12, lockPlacement: { size: 40, right: 8, top: 58 },
      subtitleBottom: 66, subtitleLeft: 16, subtitleRight: 16, bottomBar: bar,
      centerShiftUp: 55.71875, centerExtraShiftUp: 15.71875, subtitleMaxWidth: 289,
      subtitleBudgetH: 46, subtitleGap: 0, subtitleCompact: true,
      subtitleFontSize: 12, subtitleLineHeight: 16,
      spinnerSize: 72, spinnerShiftUp: 4, spinnerGap: 2,
    }, 10.98125],
    ["360 fs1", { w: 360, h: 800, fontScale: 1 }, {
      centerGap: 26, lockPlacement: { size: 40, right: 8, top: "36%" },
      subtitleBottom: 66, subtitleLeft: 16, subtitleRight: 16, bottomBar: bar,
      centerShiftUp: 40, centerExtraShiftUp: 0, subtitleMaxWidth: 328,
      subtitleBudgetH: 40, subtitleGap: 1.25, subtitleCompact: false,
      subtitleFontSize: 13, subtitleLineHeight: 18,
      spinnerSize: 72, spinnerShiftUp: 4, spinnerGap: 3.25,
    }, 25.25],
    ["360 fs1.3", { w: 360, h: 800, fontScale: 1.3 }, {
      centerGap: 26, lockPlacement: { size: 40, right: 8, top: "36%" },
      subtitleBottom: 66, subtitleLeft: 16, subtitleRight: 16, bottomBar: bar,
      centerShiftUp: 44.75, centerExtraShiftUp: 4.75, subtitleMaxWidth: 328,
      subtitleBudgetH: 46, subtitleGap: 0, subtitleCompact: true,
      subtitleFontSize: 12, subtitleLineHeight: 16,
      spinnerSize: 72, spinnerShiftUp: 4, spinnerGap: 2,
    }, 21.95],
    ["390 fs1", { w: 390, h: 800, fontScale: 1 }, {
      centerGap: 40, lockPlacement: { size: 40, right: 8, top: "36%" },
      subtitleBottom: 66, subtitleLeft: 16, subtitleRight: 16, bottomBar: bar,
      centerShiftUp: 38.3125, centerExtraShiftUp: 0, subtitleMaxWidth: 358,
      subtitleBudgetH: 40, subtitleGap: 8, subtitleCompact: false,
      subtitleFontSize: 13, subtitleLineHeight: 18,
      spinnerSize: 72, spinnerShiftUp: 4, spinnerGap: 10,
    }, 33.6875],
    ["390 fs1.3", { w: 390, h: 800, fontScale: 1.3 }, {
      centerGap: 40, lockPlacement: { size: 40, right: 8, top: "36%" },
      subtitleBottom: 66, subtitleLeft: 16, subtitleRight: 16, bottomBar: bar,
      centerShiftUp: 40, centerExtraShiftUp: 0, subtitleMaxWidth: 358,
      subtitleBudgetH: 46, subtitleGap: 3.6875, subtitleCompact: true,
      subtitleFontSize: 12, subtitleLineHeight: 16,
      spinnerSize: 72, spinnerShiftUp: 4, spinnerGap: 5.6875,
    }, 30.3875],
    ["430 fs1", { w: 430, h: 800, fontScale: 1 }, {
      centerGap: 40, lockPlacement: { size: 40, right: 8, top: "36%" },
      subtitleBottom: 66, subtitleLeft: 16, subtitleRight: 16, bottomBar: bar,
      centerShiftUp: 27.0625, centerExtraShiftUp: 0, subtitleMaxWidth: 398,
      subtitleBudgetH: 40, subtitleGap: 8, subtitleCompact: false,
      subtitleFontSize: 13, subtitleLineHeight: 18,
      spinnerSize: 72, spinnerShiftUp: 4, spinnerGap: 10,
    }, 44.9375],
    ["430 fs1.3", { w: 430, h: 800, fontScale: 1.3 }, {
      centerGap: 40, lockPlacement: { size: 40, right: 8, top: "36%" },
      subtitleBottom: 66, subtitleLeft: 16, subtitleRight: 16, bottomBar: bar,
      centerShiftUp: 39.0625, centerExtraShiftUp: 0, subtitleMaxWidth: 398,
      subtitleBudgetH: 52, subtitleGap: 8, subtitleCompact: false,
      subtitleFontSize: 13, subtitleLineHeight: 18,
      spinnerSize: 72, spinnerShiftUp: 4, spinnerGap: 10,
    }, 41.6375],
    ["横屏844x390 fs1", { w: 844, h: 390, landscape: true, fontScale: 1 }, {
      centerGap: 72, lockPlacement: { size: 40, right: 8, top: "36%" },
      subtitleBottom: 66, subtitleLeft: 16, subtitleRight: 16, bottomBar: bar,
      centerShiftUp: 0, centerExtraShiftUp: 0, subtitleMaxWidth: 720,
      subtitleBudgetH: 40, subtitleGap: 55, subtitleCompact: false,
      subtitleFontSize: 14, subtitleLineHeight: 18,
      spinnerSize: 72, spinnerShiftUp: 4, spinnerGap: 57,
    }, 66],
    ["横屏844x390 fs1.3", { w: 844, h: 390, landscape: true, fontScale: 1.3 }, {
      centerGap: 72, lockPlacement: { size: 40, right: 8, top: "36%" },
      subtitleBottom: 66, subtitleLeft: 16, subtitleRight: 16, bottomBar: bar,
      centerShiftUp: 0, centerExtraShiftUp: 0, subtitleMaxWidth: 720,
      subtitleBudgetH: 52, subtitleGap: 43, subtitleCompact: false,
      subtitleFontSize: 14, subtitleLineHeight: 18,
      spinnerSize: 72, spinnerShiftUp: 4, spinnerGap: 45,
    }, 66],
    ["横屏640x320 fs1.3（高320非竖宽320）", { w: 640, h: 320, landscape: true, fontScale: 1.3 }, {
      centerGap: 72, lockPlacement: { size: 40, right: 8, top: "36%" },
      subtitleBottom: 66, subtitleLeft: 16, subtitleRight: 16, bottomBar: bar,
      centerShiftUp: 0, centerExtraShiftUp: 0, subtitleMaxWidth: 608,
      subtitleBudgetH: 52, subtitleGap: 8, subtitleCompact: false,
      subtitleFontSize: 14, subtitleLineHeight: 18,
      spinnerSize: 72, spinnerShiftUp: 4, spinnerGap: 10,
    }, 66],
  ];
  for (const [label, input, want, hud] of rows) {
    it(`${label}：新基线逐值，转圈72/4，不tiny`, () => {
      const g = geo(input);
      expectTiny(g, false);
      const { hudShiftUp, subtitleTiny, ...rest } = g;
      expect(rest).toEqual(want);
      expect(hudShiftUp).toBeCloseTo(hud, 10);
    });
  }
});

// ================= 异常档 =================
describe("异常档：fs回落 / insets.top / 直播 / 控件隐与轨关", () => {
  it("320 fs非有限/0/负/缺失回落fs1：13/18 budget40 gap0，转圈64/0顶边8下弧2，全有限", () => {
    for (const fontScale of [NaN, Infinity, -Infinity, 0, -1, undefined]) {
      const g = geo({ fontScale });
      expectTiny(g, false);
      expect(g.subtitleCompact).toBe(false);
      expect(g.subtitleFontSize).toBe(13);
      expect(g.subtitleLineHeight).toBe(18);
      expect(g.subtitleBudgetH).toBe(40);
      expect(g.centerShiftUp).toBe(50);
      expect(g.subtitleGap).toBe(0);
      expect(g.spinnerSize).toBe(64);
      expect(g.spinnerShiftUp).toBe(0);
      expect(g.spinnerGap).toBe(2);
      expect(spinnerTop(g, 320, 640)).toBe(8);
      for (const v of Object.values(g)) {
        if (typeof v === "number") expect(Number.isFinite(v)).toBe(true);
      }
    }
  });

  it("320 insets.top 36/47 × fs1/1.3：tiny/gap/转圈顶边下弧与inset0同，lock顶随inset", () => {
    for (const top of [36, 47]) {
      const insets = { top, left: 0, right: 0, bottom: 0 };
      const g1 = geo({ insets, fontScale: 1 });
      expect(g1.subtitleFontSize).toBe(13);
      expect(g1.subtitleGap).toBe(0);
      expect(g1.centerShiftUp).toBe(50);
      expect(g1.spinnerSize).toBe(64);
      expect(g1.spinnerShiftUp).toBe(0);
      expect(g1.spinnerGap).toBe(2);
      expect(spinnerTop(g1, 320, 640)).toBe(8);
      expect(g1.lockPlacement.top).toBe(58 + top);
      const g13 = geo({ insets, fontScale: 1.3 });
      expectTiny(g13, true);
      expect(g13.subtitleFontSize).toBe(11);
      expect(g13.subtitleLineHeight).toBe(14);
      expect(g13.subtitleBudgetH).toBe(42);
      expect(g13.subtitleGap).toBe(4);
      expect(g13.centerShiftUp).toBe(56);
      expect(g13.spinnerSize).toBe(64);
      expect(g13.spinnerShiftUp).toBe(0);
      expect(g13.spinnerGap).toBe(6);
      expect(spinnerTop(g13, 320, 640)).toBe(2);
      expect(g13.lockPlacement.top).toBe(58 + top);
    }
  });

  it("320直播 fs1/1.3：底栏40锚46，gap8，转圈64/0顶边20/18", () => {
    const g1 = geo({ isLive: true, fontScale: 1 });
    expect(g1.bottomBar.totalH).toBe(40);
    expect(g1.subtitleBottom).toBe(46);
    expect(g1.subtitleFontSize).toBe(13);
    expect(g1.subtitleBudgetH).toBe(40);
    expect(g1.centerShiftUp).toBe(38);
    expect(g1.subtitleGap).toBe(8);
    expect(g1.spinnerSize).toBe(64);
    expect(g1.spinnerShiftUp).toBe(0);
    expect(g1.spinnerGap).toBe(10);
    expect(spinnerTop(g1, 320, 640)).toBe(20);
    const g13 = geo({ isLive: true, fontScale: 1.3 });
    expectTiny(g13, true);
    expect(g13.subtitleFontSize).toBe(11);
    expect(g13.subtitleLineHeight).toBe(14);
    expect(g13.subtitleBudgetH).toBe(42);
    expect(g13.centerShiftUp).toBe(40); // 旧budget派生不变
    expect(g13.subtitleGap).toBe(8);
    expect(g13.spinnerSize).toBe(64);
    expect(g13.spinnerShiftUp).toBe(0);
    expect(g13.spinnerGap).toBe(10);
    expect(spinnerTop(g13, 320, 640)).toBe(18);
  });

  it("390直播 fs1/1.3 守护：B3-34新基线转圈72/4不tiny", () => {
    const g1 = geo({ w: 390, h: 800, isLive: true, fontScale: 1 });
    expectTiny(g1, false);
    expect(g1.subtitleBottom).toBe(46);
    expect(g1.subtitleBudgetH).toBe(40);
    expect(g1.centerShiftUp).toBe(18.3125);
    expect(g1.subtitleGap).toBe(8);
    expect(g1.spinnerSize).toBe(72);
    expect(g1.spinnerShiftUp).toBe(4);
    expect(g1.spinnerGap).toBe(10);
    const g13 = geo({ w: 390, h: 800, isLive: true, fontScale: 1.3 });
    expectTiny(g13, false);
    expect(g13.subtitleFontSize).toBe(13);
    expect(g13.subtitleBudgetH).toBe(52);
    expect(g13.centerShiftUp).toBe(30.3125);
    expect(g13.subtitleGap).toBe(8);
    expect(g13.spinnerSize).toBe(72);
    expect(g13.spinnerShiftUp).toBe(4);
    expect(g13.spinnerGap).toBe(10);
  });

  it("320 fs1.3 控件隐：tiny照常，shift0锚12 gap2，转圈64/0下弧4顶边58", () => {
    const g = geo({ fontScale: 1.3, controlsVisible: false });
    expectTiny(g, true);
    expect(g.subtitleFontSize).toBe(11);
    expect(g.subtitleBudgetH).toBe(42);
    expect(g.centerShiftUp).toBe(0);
    expect(g.subtitleBottom).toBe(12);
    expect(g.subtitleGap).toBe(2);
    expect(g.spinnerSize).toBe(64);
    expect(g.spinnerShiftUp).toBe(0);
    expect(g.spinnerGap).toBe(4);
    expect(spinnerTop(g, 320, 640)).toBe(58);
  });

  it("320 fs1.3 字幕轨关：tiny字段照常派生，shift0（gap为无字幕时派生值-52）", () => {
    const g = geo({ fontScale: 1.3, subtitleTrackEnabled: false });
    expectTiny(g, true);
    expect(g.subtitleFontSize).toBe(11);
    expect(g.subtitleLineHeight).toBe(14);
    expect(g.subtitleBudgetH).toBe(42);
    expect(g.centerShiftUp).toBe(0);
    expect(g.subtitleBottom).toBe(66);
    expect(g.subtitleGap).toBe(-52);
    expect(g.spinnerSize).toBe(64);
    expect(g.spinnerShiftUp).toBe(0);
    expect(g.spinnerGap).toBe(-50);
    expect(spinnerTop(g, 320, 640)).toBe(58);
  });
});

// ================= Player 渲染消费 geo =================
const mockListeners: Record<string, Array<(p: any) => void>> = {};
const mockPlayer: any = {
  currentTime: 0, duration: 100, bufferedPosition: 0, volume: 1, muted: false,
  playbackRate: 1, loop: false, maxResolution: null, subtitleTrack: null,
  availableVideoTracks: [], availableSubtitleTracks: [],
  play: jest.fn(), pause: jest.fn(), replace: jest.fn(), replay: jest.fn(),
  seekBy: jest.fn((s: number) => { mockPlayer.currentTime += s; }),
  addListener: jest.fn((ev: string, cb: (p: any) => void) => {
    (mockListeners[ev] ||= []).push(cb);
    return { remove: jest.fn() };
  }),
};
const emit = async (ev: string, payload?: any) => {
  await act(async () => { (mockListeners[ev] || []).forEach((cb) => cb(payload)); });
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
        enterFullscreen: jest.fn(), exitFullscreen: jest.fn(),
        startPictureInPicture: jest.fn(), stopPictureInPicture: jest.fn(),
      }));
      return <View {...props} />;
    }),
    isPictureInPictureSupported: () => false,
  };
});
const flush = async (rounds = 8) => {
  for (let i = 0; i < rounds; i++) await act(async () => { await Promise.resolve(); });
};
const walkAll = (utils: any): any[] => {
  const out: any[] = [];
  const walk = (n: any) => {
    if (!n || typeof n !== "object") return;
    out.push(n);
    (n.children || []).forEach(walk);
  };
  walk(utils.container);
  return out;
};
const flat = (style: any) => StyleSheet.flatten(style) || {};
const bufferSpinner = (utils: any) =>
  walkAll(utils).filter((n) => n.props?.testID === "player-buffer-spinner");
const SOURCES = [
  { id: "s1", name: "源A", api: "https://cms-a.example.com/api", enabled: true, isDefault: true },
];
const VTT = "WEBVTT\n\n00:00.000 --> 00:10.000\n字幕标记文本\n";
const renderPlayer = async () => {
  const item: any = {
    id: "cms-601", cmsId: "601", title: "播放测试剧", poster: "",
    category: "电视剧", year: "2024", episodes: 3,
    cmsSourceApi: SOURCES[0].api, cmsSourceName: "源A",
    episodeUrls: [1, 2, 3].map((i) => `https://a.com/${i}.m3u8`),
  };
  const utils: any = await render(
    <PlayerPage
      {...({
        item, launchTick: 0, selectedEpisode: 1, setSelectedEpisode: () => {},
        lang: "zh-CN",
        t: (k: string) => tr("zh-CN" as any, k),
        tf: (k: string, v: any) => trf("zh-CN" as any, k, v),
        prefs: {
          autoPlay: false, loopSingle: false, quality: "AUTO", speed: 1,
          subtitles: true, subtitleUrl: "https://subs.example.com/a.vtt",
        },
        setQuality: () => {}, setSpeed: () => {}, setAspect: () => {},
        videoSources: SOURCES, adultFilter: true, hideAdultSource: false,
        probes: {}, probe: jest.fn(), resumePosition: 0, related: [],
        onClose: () => {}, onSwitchSource: () => {}, onAutoSwitch: jest.fn(),
        onProgress: () => {}, onEndedMark: () => {}, onEpisodePlayed: () => {},
        onOpenRelated: () => {}, onGestureHintShown: () => {}, showToast: jest.fn(),
      } as any)}
    />,
  );
  await flush();
  return utils;
};
const setWindow = (w: number, h: number, fontScale = 1) => {
  Dimensions.set({
    window: { width: w, height: h, scale: 2, fontScale },
    screen: { width: w, height: h, scale: 2, fontScale },
  } as any);
};
const mockInsets = (SafeArea as any).useSafeAreaInsets() as any;
beforeEach(async () => {
  jest.useFakeTimers({
    doNotFake: [
      "requestAnimationFrame", "cancelAnimationFrame", "setImmediate",
      "clearImmediate", "queueMicrotask", "nextTick", "performance", "hrtime",
    ] as any,
  });
  setWindow(390, 844);
  Object.assign(mockInsets, { top: 0, left: 0, bottom: 0, right: 0 });
  Object.keys(mockListeners).forEach((k) => delete mockListeners[k]);
  mockPlayer.currentTime = 0;
  mockPlayer.duration = 100;
  __resetOrientationControllerForTest();
  __setSlowBufferMsForTest(60000);
  __setFirstFrameSwitchMsForTest(60000);
  __setBufferSwitchMsForTest(60000);
  (globalThis as any).fetch = jest.fn(async () => ({
    ok: true, status: 200, json: async () => ({}), text: async () => VTT,
  }));
});
afterEach(async () => {
  await act(async () => { cleanup(); });
  jest.clearAllTimers();
  jest.useRealTimers();
  __setSlowBufferMsForTest(8000);
  __setFirstFrameSwitchMsForTest(8000);
  __setBufferSwitchMsForTest(15000);
  __resetOrientationControllerForTest();
});

describe("Player 独立缓冲转圈 + 字幕字号消费 geo", () => {
  it("320 fs1.3 首帧前：独立小转圈右上角不挡暂停，字幕11/14", async () => {
    setWindow(320, 640, 1.3);
    const utils = await renderPlayer();
    const spin = bufferSpinner(utils);
    expect(spin).toHaveLength(1);
    expect(spin[0].props.size).toBe("small");
    expect(spin[0].props.pointerEvents).toBe("none");
    const st = flat(spin[0].props.style);
    expect(st.position).toBe("absolute");
    expect(typeof st.top).toBe("number");
    expect(st.top).toBeGreaterThanOrEqual(0);
    expect(st.right).toBe(16);
    expect(st.transform).toBeUndefined();
    utils.getByLabelText("暂停");
    await emit("statusChange", { status: "readyToPlay" });
    await emit("timeUpdate", { currentTime: 1, bufferedPosition: 6 });
    await flush();
    const cue = within(utils.getByTestId("player-subtitle-overlay")).getByText("字幕标记文本");
    expect(flat(cue.props.style).fontSize).toBe(11);
    expect(flat(cue.props.style).lineHeight).toBe(14);
  });

  it("390 fs1.3 首帧前守护：独立小转圈右上角不挡暂停，字幕12/16", async () => {
    setWindow(390, 844, 1.3);
    const utils = await renderPlayer();
    const spin = bufferSpinner(utils);
    expect(spin).toHaveLength(1);
    expect(spin[0].props.size).toBe("small");
    expect(spin[0].props.pointerEvents).toBe("none");
    const st = flat(spin[0].props.style);
    expect(st.position).toBe("absolute");
    expect(typeof st.top).toBe("number");
    expect(st.top).toBeGreaterThanOrEqual(0);
    expect(st.right).toBe(16);
    expect(st.transform).toBeUndefined();
    utils.getByLabelText("暂停");
    await emit("statusChange", { status: "readyToPlay" });
    await emit("timeUpdate", { currentTime: 1, bufferedPosition: 6 });
    await flush();
    const cue = within(utils.getByTestId("player-subtitle-overlay")).getByText("字幕标记文本");
    expect(flat(cue.props.style).fontSize).toBe(12);
    expect(flat(cue.props.style).lineHeight).toBe(16);
  });
});
