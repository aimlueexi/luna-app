// jest mock for expo-screen-orientation（原生模块在测试环境不可用）
// 枚举值对齐真实包 expo-screen-orientation@58.0.4
// build/ScreenOrientation.types.js（旧 mock PORTRAIT_UP=1/LANDSCAPE=4 与真值不符，已修）：
//   OrientationLock: DEFAULT=0 ALL=1 PORTRAIT=2 PORTRAIT_UP=3 PORTRAIT_DOWN=4
//                    LANDSCAPE=5 LANDSCAPE_LEFT=6 LANDSCAPE_RIGHT=7 OTHER=8 UNKNOWN=9
//   Orientation:     UNKNOWN=0 PORTRAIT_UP=1 PORTRAIT_DOWN=2 LANDSCAPE_LEFT=3 LANDSCAPE_RIGHT=4
// lockAsync/unlockAsync 用 jest.fn，QA 用例可断言方向锁调用（各 suite 自行 mockClear）。
module.exports = {
  Orientation: {
    UNKNOWN: 0,
    PORTRAIT_UP: 1,
    PORTRAIT_DOWN: 2,
    LANDSCAPE_LEFT: 3,
    LANDSCAPE_RIGHT: 4,
  },
  OrientationLock: {
    DEFAULT: 0,
    ALL: 1,
    PORTRAIT: 2,
    PORTRAIT_UP: 3,
    PORTRAIT_DOWN: 4,
    LANDSCAPE: 5,
    LANDSCAPE_LEFT: 6,
    LANDSCAPE_RIGHT: 7,
    OTHER: 8,
    UNKNOWN: 9,
  },
  WebOrientationLock: {
    PORTRAIT_PRIMARY: "portrait-primary",
    PORTRAIT_SECONDARY: "portrait-secondary",
    PORTRAIT: "portrait",
    LANDSCAPE_PRIMARY: "landscape-primary",
    LANDSCAPE_SECONDARY: "landscape-secondary",
    LANDSCAPE: "landscape",
    ANY: "any",
    NATURAL: "natural",
    UNKNOWN: "unknown",
  },
  WebOrientation: {
    PORTRAIT_PRIMARY: "portrait-primary",
    PORTRAIT_SECONDARY: "portrait-secondary",
    LANDSCAPE_PRIMARY: "landscape-primary",
    LANDSCAPE_SECONDARY: "landscape-secondary",
  },
  lockAsync: jest.fn(async () => {}),
  unlockAsync: jest.fn(async () => {}),
  getOrientationAsync: jest.fn(async () => 1),
  getOrientationLockAsync: jest.fn(async () => 3),
  supportsOrientationLockAsync: jest.fn(async () => true),
  addOrientationChangeListener: jest.fn(() => ({ remove: jest.fn() })),
};
