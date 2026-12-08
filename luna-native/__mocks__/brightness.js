// jest mock for expo-brightness
module.exports = {
  getBrightnessAsync: async () => 0.8,
  setBrightnessAsync: async () => {},
  useSystemBrightnessAsync: async () => {},
};
