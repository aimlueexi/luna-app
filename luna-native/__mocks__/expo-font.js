// jest mock for expo-font
module.exports = {
  loadAsync: jest.fn(async () => {}),
  useFonts: jest.fn(() => [{} , false]),
  isAvailable: jest.fn(() => true),
  getNativeScale: jest.fn(() => 1),
};
