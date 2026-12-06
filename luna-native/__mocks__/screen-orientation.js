// jest mock for expo-screen-orientation（原生模块在测试环境不可用）
module.exports = {
  OrientationLock: { PORTRAIT_UP: 1, LANDSCAPE: 4 },
  lockAsync: async () => {},
  unlockAsync: async () => {},
};
