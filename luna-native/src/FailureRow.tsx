// 共享失败行（A6/M3）：整行单按钮 >=44、role/label/liveRegion、busy 防连点（内文不另设按钮）
// CR-20270102：可选关闭钮（onClose/closeLabel）独立于重试行，点关闭不触发
// 重试；关闭仅由调用方决定隐藏范围（水合常驻条仅本会话隐藏，不持久化）。
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { useThemeTokens } from "./theme";
import { logFeedback } from "./feedbackLog";

export function FailureRow(props: {
  label: string;
  detail?: string;
  busy?: boolean;
  onPress: () => void;
  testID?: string;
  onClose?: () => void;
  closeLabel?: string;
}) {
  const C = useThemeTokens();
  const busy = !!props.busy;
  return (
    <View accessibilityLiveRegion="polite" style={styles.wrap}>
      <Pressable
        testID={props.testID}
        accessibilityRole="button"
        accessibilityLabel={props.label}
        accessibilityState={{ disabled: busy, busy }}
        onPress={() => {
          // L5 busy 禁用点击禁止静默：Pressable 不设 disabled 吞点击，
          // 重试进行中点按落日志说明不可重复触发，状态不变
          if (busy) {
            logFeedback(`操作 失败行 ${props.label} 禁用点击不可操作：重试进行中暂不可重复触发`);
            return;
          }
          props.onPress();
        }}
        style={[styles.row, { backgroundColor: C.surface }]}
      >
        {busy ? <ActivityIndicator size="small" color={C.muted} /> : null}
        <Text style={[styles.text, { color: C.muted }]} numberOfLines={2}>{props.label}</Text>
        {props.detail ? <Text style={[styles.detail, { color: C.muted }]} numberOfLines={2}>{props.detail}</Text> : null}
      </Pressable>
      {props.onClose ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={props.closeLabel ?? "关闭"}
          onPress={props.onClose}
          style={[styles.closeBtn, { backgroundColor: C.surface }]}
        >
          <Text style={[styles.closeText, { color: C.muted }]}>×</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
const styles = StyleSheet.create({
  wrap: { flexDirection: "row", alignItems: "stretch", gap: 8 },
  row: { flex: 1, minHeight: 44, justifyContent: "center", alignItems: "center", paddingHorizontal: 14, paddingVertical: 0, borderRadius: 12, marginVertical: 6 },
  text: { fontSize: 14, textAlign: "center", minHeight: 44, lineHeight: 44 },
  detail: { fontSize: 12, textAlign: "center", marginTop: 2 },
  closeBtn: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center", borderRadius: 12, marginVertical: 6 },
  closeText: { fontSize: 18, lineHeight: 22 },
});
export default FailureRow;
