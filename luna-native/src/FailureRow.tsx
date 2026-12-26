// 共享失败行（A6/M3）：整行单按钮 >=44、role/label/liveRegion、busy 防连点（内文不另设按钮）
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useThemeTokens } from "./theme";

export function FailureRow(props: {
  label: string;
  detail?: string;
  busy?: boolean;
  onPress: () => void;
  testID?: string;
}) {
  const C = useThemeTokens();
  const busy = !!props.busy;
  return (
    <View accessibilityLiveRegion="polite">
      <Pressable
        testID={props.testID}
        accessibilityRole="button"
        accessibilityLabel={props.label}
        accessibilityState={{ disabled: busy, busy }}
        disabled={busy}
        onPress={props.onPress}
        style={[styles.row, { backgroundColor: C.surface }]}
      >
        <Text style={[styles.text, { color: C.muted }]} numberOfLines={2}>{props.label}</Text>
        {props.detail ? <Text style={[styles.detail, { color: C.muted }]} numberOfLines={2}>{props.detail}</Text> : null}
      </Pressable>
    </View>
  );
}
const styles = StyleSheet.create({
  row: { minHeight: 44, justifyContent: "center", paddingHorizontal: 14, paddingVertical: 0, borderRadius: 12, marginVertical: 6 },
  text: { fontSize: 14, textAlign: "center", minHeight: 44, lineHeight: 44 },
  detail: { fontSize: 12, textAlign: "center", marginTop: 2 },
});
export default FailureRow;
