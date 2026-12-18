// 底部抽屉（Modal 实现）：遮罩点按关闭，标题 + 关闭钮，内容区可滚动；
// 顶部把手可下拉拖拽关闭（对齐参考版 BottomSheet 拖拽）；安卓返回键先关抽屉（抽屉守卫）。
// 详情/播放器的资源、画质、倍速、选集抽屉共用。

import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { Animated, BackHandler, KeyboardAvoidingView, Modal, PanResponder, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { sheetLayout } from "./landscapeLayout";
import { Feather } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useThemeTokens, type ThemeTokens } from "./theme";

// 返回栈守卫计数：抽屉/锁屏打开时页面层返回处理让行，不依赖注册顺序（L1）
let guardCount = 0;
export const backGuardOpen = () => guardCount > 0;
export const pushBackGuard = () => { guardCount += 1; return () => { guardCount = Math.max(0, guardCount - 1); }; };

// 横屏返回守卫计数：播放器横屏时 App 页面层返回让行给播放器先退横屏，
// 不依赖注册顺序（换源/骨架关闭会让 App 层返回重注册，不得抢先关播放器）
let landscapeGuardCount = 0;
export const landscapeBackGuardOpen = () => landscapeGuardCount > 0;
export const pushLandscapeBackGuard = () => { landscapeGuardCount += 1; return () => { landscapeGuardCount = Math.max(0, landscapeGuardCount - 1); }; };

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
  const C = useThemeTokens();
  // 安全区在 Sheet 本体（Modal 外、App 的 SafeAreaProvider 内）读取：
  // 横屏刘海/挖孔在左右、Home 条在底，垫进 head/body/card 一处修全部抽屉
  const insets = useSafeAreaInsets();
  const { width: winW, height: winH } = useWindowDimensions();
  const layout = sheetLayout(winW, winH);
  const styles = useMemo(
    () => makeStyles(C, insets.left, insets.right, insets.bottom),
    [C, insets.left, insets.right, insets.bottom],
  );
  const translateY = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (visible) translateY.setValue(0);
  }, [visible, translateY]);
  // 抽屉守卫：抽屉打开时安卓返回键先关抽屉，不穿透到页面层
  useEffect(() => {
    if (!visible) return;
    const release = pushBackGuard();
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      onClose();
      return true;
    });
    return () => { release(); sub.remove(); };
  }, [visible, onClose]);
  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (_e, g) => g.dy > 4,
      onPanResponderMove: (_e, g) => {
        if (g.dy > 0) translateY.setValue(g.dy);
      },
      onPanResponderRelease: (_e, g) => {
        if (g.dy > 70) {
          translateY.setValue(0);
          onClose();
        } else {
          Animated.spring(translateY, { toValue: 0, useNativeDriver: true }).start();
        }
      },
      onPanResponderTerminate: () => {
        Animated.spring(translateY, { toValue: 0, useNativeDriver: true }).start();
      },
    }),
  ).current;
  // supportedOrientations 双向放行：横屏开抽屉不被 iOS Modal 拽回竖屏，竖屏开也不被拽去横屏
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} supportedOrientations={["portrait", "landscape"]}>
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <View style={styles.wrap}>
        <Pressable style={styles.shade} onPress={onClose} accessibilityLabel={closeLabel} />
        <Animated.View style={[styles.card, { maxHeight: layout.maxHeight, maxWidth: layout.maxWidth, width: "100%", alignSelf: "center", transform: [{ translateY }] }]}>
          <View {...pan.panHandlers}>
            <View style={styles.grabber} />
            <View style={styles.head}>
              <Text style={styles.title}>{title}</Text>
              <Pressable style={styles.closeBtn} onPress={onClose} accessibilityLabel={closeLabel}>
                <Feather name="x" size={17} color={C.text2} />
              </Pressable>
            </View>
          </View>
          <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent} keyboardShouldPersistTaps="handled">
            {children}
          </ScrollView>
        </Animated.View>
      </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const makeStyles = (C: ThemeTokens, leftInset: number, rightInset: number, bottomInset: number) =>
  StyleSheet.create({
  flex: { flex: 1 },
  wrap: { flex: 1, justifyContent: "flex-end" },
  shade: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: C.shade },
  card: {
    backgroundColor: C.surface,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    maxHeight: "75%",
    // 底垫至少覆盖 Home 条安全区；原 20 为下限，竖屏小 inset 不变
    paddingBottom: Math.max(20, bottomInset),
  },
  grabber: { width: 40, height: 4, borderRadius: 2, backgroundColor: C.border, alignSelf: "center", marginTop: 8 },
  head: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    // 左右在原 16 边距外再垫刘海/挖孔 inset（竖屏左右 inset 为 0 不变形），
    // 标题/关闭钮不被遮
    paddingLeft: 16 + leftInset,
    paddingRight: 16 + rightInset,
    paddingTop: 14,
    paddingBottom: 8,
  },
  title: { color: C.text, fontSize: 15, fontWeight: "700" },
  closeBtn: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  closeText: { color: C.muted, fontSize: 15 },
  body: { paddingLeft: 16 + leftInset, paddingRight: 16 + rightInset },
  bodyContent: { paddingBottom: 8 },
});
