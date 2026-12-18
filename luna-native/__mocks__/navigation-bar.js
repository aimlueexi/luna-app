// jest mock for expo-navigation-bar（原生模块在测试环境不可用）
module.exports = {
  setVisibilityAsync: jest.fn(async () => {}),
  getVisibilityAsync: jest.fn(async () => "visible"),
  addVisibilityListener: jest.fn(() => ({ remove: jest.fn() })),
  useVisibility: jest.fn(() => "visible"),
  NavigationBar: () => null,
};
