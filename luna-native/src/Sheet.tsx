// 底部抽屉（Modal 实现）：遮罩点按关闭，标题 + 关闭钮，内容区可滚动。
// 详情/播放器的资源、画质、倍速、选集抽屉共用。

import type { ReactNode } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

export const SHEET_C = {
  surface: "#0F172A",
  surface2: "#1E293B",
  text: "#F1F5F9",
  text2: "#CBD5E1",
  muted: "#94A3B8",
  purple: "#7A3BFF",
  purpleBright: "#9D6BFF",
  green: "#22C55E",
  amber: "#FBBF24",
  red: "#EF4444",
};

export function Sheet({
  visible,
  title,
  closeLabel,
  onClose,
  children,
}: {
  visible: boolean;
  title: string;
  closeLabel: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.wrap}>
        <Pressable style={styles.shade} onPress={onClose} accessibilityLabel={closeLabel} />
        <View style={styles.card}>
          <View style={styles.head}>
            <Text style={styles.title}>{title}</Text>
            <Pressable style={styles.closeBtn} onPress={onClose} accessibilityLabel={closeLabel}>
              <Text style={styles.closeText}>✕</Text>
            </Pressable>
          </View>
          <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent}>
            {children}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, justifyContent: "flex-end" },
  shade: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.6)" },
  card: {
    backgroundColor: SHEET_C.surface,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    maxHeight: "75%",
    paddingBottom: 20,
  },
  head: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 8,
  },
  title: { color: SHEET_C.text, fontSize: 16, fontWeight: "700" },
  closeBtn: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  closeText: { color: SHEET_C.muted, fontSize: 15 },
  body: { paddingHorizontal: 16 },
  bodyContent: { paddingBottom: 8 },
});
