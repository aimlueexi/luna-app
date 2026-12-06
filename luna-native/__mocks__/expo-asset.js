// jest mock for expo-asset
module.exports = {
  Asset: class {},
  fromModule: jest.fn(() => ({ downloadAsync: jest.fn(async () => {}) })),
};
