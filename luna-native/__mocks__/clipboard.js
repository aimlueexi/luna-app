// jest mock for expo-clipboard（原生模块在测试环境不可用）
module.exports = {
  setStringAsync: async () => true,
  getStringAsync: async () => "",
};
