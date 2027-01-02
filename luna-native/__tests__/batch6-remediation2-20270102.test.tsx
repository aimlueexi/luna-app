// QA 定稿（2027-01-02，第六批整改轮2：复审新引入 Medium-1
// + Low×3）。只 QA 写用例，业务代码 Developer 改。
// Medium-1：首波 worker 波次边界把 worker 数（POOL_WORKERS=4）
// 误作候选 indexLimit——主档 >4 时后排主档候选即使 worker
// 已空闲也闲等到下一波节拍（1500ms，约闲等 1.4s）。
// 期望新契约：
//  poolFirstWaveIndexLimit({mainCount,candidateCount}) 与
//  poolFirstWaveCount（worker 数）分离：
//   - 有主档：indexLimit=min(mainCount,candidateCount)，
//     首波 worker 落定立即补位后排主档；观察档（mainCount
//     之后）仍等下一波，不被补位滑入。
//   - 无主档：indexLimit=首波 worker 数（观察档后排仍下一波）。
//  Low-1 下一波定时器：remaining<=0 时直接返回不空转 spawn
//        （主档已补位排空时 Math.min(4,负数) 隐式 no-op 不算守卫）。
//  Low-2 mainCount 超候选截断（16）/NaN/负数/小数：limit 钳制
//        与 poolFirstWaveCount 同口径 sanitize，不越界不 NaN。
//  Low-3 命名分离：worker 数变量 firstWaveWorkers 与 indexLimit
//        变量分开，禁 worker(false, firstWaveCount) 同数双用
//        （Medium-1 根因形态，防复发）。
import { describe, expect, it, jest } from "@jest/globals";
declare const __dirname: string;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");
import * as resolveMod from "../src/playbackResolve";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const R: any = resolveMod;
const root = path.join(__dirname, "..");
const src = (p: string) => fs.readFileSync(path.join(root, p), "utf8");

describe("Medium-1 主档后排候选 worker 空闲立即补位", () => {
  it("主档 6：worker 数 4 但 indexLimit 6，后排 2 主档可补位", () => {
    expect(R.poolFirstWaveCount({ mainCount: 6, candidateCount: 6 })).toBe(4);
    expect(R.poolFirstWaveIndexLimit({ mainCount: 6, candidateCount: 6 })).toBe(6);
  });
  it("主档 16 截断满池：indexLimit 16 全主档可补位不闲等", () => {
    expect(R.poolFirstWaveCount({ mainCount: 16, candidateCount: 16 })).toBe(4);
    expect(R.poolFirstWaveIndexLimit({ mainCount: 16, candidateCount: 16 })).toBe(16);
  });
  it("主档 5：indexLimit 5，第 5 主档不等下一波", () => {
    expect(R.poolFirstWaveIndexLimit({ mainCount: 5, candidateCount: 5 })).toBe(5);
  });
});

describe("观察档仍下一波（补位不滑入观察档）", () => {
  it("主档 2+观察 5：worker 2、indexLimit 2，观察档等下一波", () => {
    expect(R.poolFirstWaveCount({ mainCount: 2, candidateCount: 7 })).toBe(2);
    expect(R.poolFirstWaveIndexLimit({ mainCount: 2, candidateCount: 7 })).toBe(2);
  });
  it("主档 6+观察 2（假想混合）：indexLimit 只到主档末 6", () => {
    expect(R.poolFirstWaveIndexLimit({ mainCount: 6, candidateCount: 8 })).toBe(6);
  });
  it("无主档全观察 7：worker 4、indexLimit 4，后排观察下一波", () => {
    expect(R.poolFirstWaveCount({ mainCount: 0, candidateCount: 7 })).toBe(4);
    expect(R.poolFirstWaveIndexLimit({ mainCount: 0, candidateCount: 7 })).toBe(4);
  });
  it("单候选/空池不越界", () => {
    expect(R.poolFirstWaveIndexLimit({ mainCount: 1, candidateCount: 1 })).toBe(1);
    expect(R.poolFirstWaveIndexLimit({ mainCount: 0, candidateCount: 1 })).toBe(1);
    expect(R.poolFirstWaveIndexLimit({ mainCount: 3, candidateCount: 0 })).toBe(0);
  });
});

describe("Low-2 mainCount 脏值/截断钳制", () => {
  it("mainCount 超候选数钳到 candidateCount", () => {
    expect(R.poolFirstWaveIndexLimit({ mainCount: 20, candidateCount: 16 })).toBe(16);
  });
  it("NaN/负数按无主档口径，小数向下取整", () => {
    expect(R.poolFirstWaveIndexLimit({ mainCount: NaN, candidateCount: 5 })).toBe(4);
    expect(R.poolFirstWaveIndexLimit({ mainCount: -3, candidateCount: 5 })).toBe(4);
    expect(R.poolFirstWaveIndexLimit({ mainCount: 6.9, candidateCount: 8 })).toBe(6);
    expect(R.poolFirstWaveIndexLimit({ mainCount: 6, candidateCount: NaN })).toBe(0);
  });
});

describe("App 接线：worker 数与 indexLimit 分离", () => {
  it("首波 worker 以 indexLimit 变量守边界，禁同数双用", () => {
    const app = src("App.tsx");
    expect(app).toContain("poolFirstWaveIndexLimit(");
    expect(app).toMatch(/worker\(false,\s*\w*[Ll]imit\w*\)/);
    expect(app).not.toContain("worker(false, firstWaveCount)");
  });
  it("Low-3 worker 数变量命名 firstWaveWorkers 与 limit 分开", () => {
    const app = src("App.tsx");
    expect(app).toContain("firstWaveWorkers");
    expect(app).toMatch(/for \(let i = 0; i < firstWaveWorkers; i\+\+\)/);
  });
  it("Low-1 下一波 remaining<=0 显式守卫不空转 spawn", () => {
    const app = src("App.tsx");
    expect(app).toMatch(/remaining <= 0\) return;/);
  });
});
