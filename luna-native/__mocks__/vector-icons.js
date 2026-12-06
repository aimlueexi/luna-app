// jest mock for @expo/vector-icons (expo-font/expo-asset 不在 jsdom 环境中可用)
const React = require("react");
const { View } = require("react-native");

const Icon = React.forwardRef(function Icon(props, ref) {
  return <View {...props} ref={ref} />;
});

module.exports = {
  Feather: Icon,
  AntDesign: Icon,
  MaterialCommunityIcons: Icon,
  MaterialIcons: Icon,
  Ionicons: Icon,
  FontAwesome: Icon,
  FontAwesome5: Icon,
  FontAwesome6: Icon,
  Entypo: Icon,
  EvilIcons: Icon,
  Foundation: Icon,
  SimpleLineIcons: Icon,
  Octicons: Icon,
  Zocial: Icon,
  Fontisto: Icon,
};
