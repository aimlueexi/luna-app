const React = require("react");
const { View } = require("react-native");

const insets = { top: 0, left: 0, bottom: 0, right: 0 };
const frame = { x: 0, y: 0, width: 390, height: 844 };
const SafeAreaInsetsContext = React.createContext(insets);
const SafeAreaFrameContext = React.createContext(frame);

const SafeAreaProvider = ({ children }) =>
  React.createElement(
    SafeAreaFrameContext.Provider,
    { value: frame },
    React.createElement(SafeAreaInsetsContext.Provider, { value: insets }, children)
  );

const SafeAreaView = ({ children, style, ...rest }) =>
  React.createElement(View, { style, ...rest }, children);

module.exports = {
  SafeAreaProvider,
  SafeAreaView,
  SafeAreaInsetsContext,
  SafeAreaFrameContext,
  useSafeAreaInsets: () => insets,
  useSafeAreaFrame: () => frame,
  initialWindowMetrics: { insets, frame },
};
