// 帮助与反馈页：诊断日志开关（绑定 feedbackLog 模块状态）、问题描述
// （提示注明编号 + 截图含屏幕/描述输入的敏感提示）、导出反馈报告
// （自动截图 + 当前状态 + 环形日志打包 zip；CR-20261231 双通道：
// 默认「保存到下载」经 StorageAccessFramework 选目录写入（不走
// shareAsync，避微信 Activity 压入 Luna 任务栈只能杀进程），
// 「分享」为可选次选走系统分享；截图失败降级为状态+日志；分享后
// zip 不立即删、延到下次导出清理）、清空日志
// （二次确认）。
// 状态文件只含计数/开关/版本等，不含访问密码哈希、代理地址等秘密；
// 描述与日志经 feedbackLog 脱敏口径处理后入包。

import { useEffect, useMemo, useRef, useState } from "react";
import { Dimensions, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { captureScreen } from "react-native-view-shot";
import { strToU8, zipSync } from "fflate";
import { EncodingType, StorageAccessFramework, cacheDirectory, deleteAsync, readAsStringAsync, writeAsStringAsync } from "expo-file-system/legacy";
import { isAvailableAsync, shareAsync } from "expo-sharing";
import type { AppCtx } from "./ctx";
import { feedbackSavedToastText } from "./data";
import { SettingSwitch } from "./Profile";
import { APP_VERSION } from "./storage";
import type { ThemeTokens } from "./theme";
import {
  FEEDBACK_LOG_LIMIT,
  clearFeedbackLogs,
  flushFeedbackLogs,
  getFeedbackDraft,
  getFeedbackLogs,
  isFeedbackEnabled,
  loadFeedbackState,
  logFeedback,
  redactFeedbackText,
  setFeedbackDraft,
  setFeedbackEnabled,
  subscribeFeedback,
} from "./feedbackLog";

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/^data:[^,]*,/, "").replace(/[^A-Za-z0-9+/=]/g, "");
  const out: number[] = [];
  let buf = 0;
  let bits = 0;
  for (const ch of clean) {
    if (ch === "=") break;
    buf = (buf << 6) | B64.indexOf(ch);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buf >> bits) & 0xff);
    }
  }
  return new Uint8Array(out);
}

function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += B64[a >> 2];
    out += B64[((a & 3) << 4) | (b >> 4)];
    out += i + 1 < bytes.length ? B64[((b & 15) << 2) | (c >> 6)] : "=";
    out += i + 2 < bytes.length ? B64[c & 63] : "=";
  }
  return out;
}

// 上次分享的 zip：分享目标可能在面板关闭后才异步读取文件，分享落定
// 后不得立即删；延到下次导出开始时清理旧包（cache 亦会系统回收）
let pendingSharedZipUri = "";

export const FEEDBACK_DESC_LIMIT = 2000;

export function FeedbackPage({ ctx }: { ctx: AppCtx }) {
  const C = ctx.theme;
  const styles = useMemo(() => makeStyles(C), [C]);
  const { t, tf, showToast } = ctx;
  // 兜底期/partial（任一键失败）写动作与导出/清空全禁用（M新2：
  // ctx.ready 在 partial 时为 true，须以 ctx.hydrated（phase===ready）
  // 为准，同 DataPage/Profile；partial 期导出会带不完整状态、清日志
  // 会毁诊断证据）
  const hydrated = (ctx.hydrated ?? ctx.ready) !== false;
  const [enabled, setEnabled] = useState(isFeedbackEnabled());
  const [logCount, setLogCount] = useState(getFeedbackLogs().length);
  const [description, setDescriptionState] = useState(getFeedbackDraft());
  const setDescription = (v: string) => {
    const next = v.slice(0, FEEDBACK_DESC_LIMIT);
    setFeedbackDraft(next);
    setDescriptionState(next);
  };
  const [exporting, setExporting] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const exportingRef = useRef(false);
  // 浅色红对比度：#EF4444 对浅底仅 3.46:1、白字对它 3.76:1，均不达
  // WCAG 4.5；页内改深红（浅底 5.94:1、白字 6.47:1），深色保持亮红
  const dangerText = C.diagFail;
  const dangerBg = C.dangerBg;
  const clearDisabled = exporting || logCount === 0 || !hydrated;
  const exportDisabled = exporting || !hydrated;

  useEffect(() => {
    const sync = () => {
      setEnabled(isFeedbackEnabled());
      setLogCount(getFeedbackLogs().length);
    };
    sync();
    const unsub = subscribeFeedback(sync);
    void loadFeedbackState().then(sync);
    return unsub;
  }, []);

  // 包D-10 确认行与主按钮同口径：导出中/零条自动收起确认行
  useEffect(() => {
    if (clearDisabled) setConfirmClear(false);
  }, [clearDisabled]);

  const toggleEnabled = () => {
    if (!hydrated) return;
    // 包D-2 关日志先记后关：关闭动作本身落日志，时间线不断环；
    // 开启先开后记。SettingSwitch 通用日志抑制，防重复/被拦截
    if (isFeedbackEnabled()) {
      logFeedback(`操作 设置开关 ${t("feedbackDiagLabel")}=关`);
      setFeedbackEnabled(false);
    } else {
      setFeedbackEnabled(true);
      logFeedback(`操作 设置开关 ${t("feedbackDiagLabel")}=开`);
    }
    setEnabled(isFeedbackEnabled());
    setLogCount(getFeedbackLogs().length);
  };

  const doClear = async () => {
    if (clearDisabled) return;
    setConfirmClear(false);
    await clearFeedbackLogs();
    setLogCount(getFeedbackLogs().length);
    showToast(t("feedbackCleared"));
  };

  const exportReport = async (channel: "save" | "share") => {
    if (exportingRef.current || !hydrated) return;
    logFeedback(`操作 帮助与反馈 导出 开始点击 通道=${channel === "save" ? "保存到下载" : "分享"}`);
    setConfirmClear(false);
    exportingRef.current = true;
    setExporting(true);
    let zipUri = "";
    let shared = false;
    try {
      // 延后清理上次分享的旧包（本次分享文件导出流程内不删）
      if (pendingSharedZipUri) {
        const stale = pendingSharedZipUri;
        pendingSharedZipUri = "";
        try {
          await deleteAsync(stale, { idempotent: true });
        } catch {
          /* 清理失败不阻断导出，系统 cache 会回收 */
        }
      }
      // ① 自动截图（失败降级，不阻断导出）
      let shotBytes: Uint8Array | null = null;
      let shotError = "";
      try {
        // 包D-6 JPEG q0.8：描述小字/条数可读，体积仍远小于 PNG；
        // 截图恒为当前帮助与反馈页，state 明示来源页+最近操作轨迹
        const shot = await captureScreen({ format: "jpg", quality: 0.8, result: "base64" });
        const b64 =
          typeof shot === "string" && /^(file:|content:)/.test(shot)
            ? await readAsStringAsync(shot, { encoding: EncodingType.Base64 })
            : String(shot ?? "");
        shotBytes = base64ToBytes(b64);
        if (shotBytes.length === 0) throw new Error("empty screenshot");
      } catch (e: any) {
        shotBytes = null;
        shotError = redactFeedbackText(String(e?.message ?? e ?? "unknown"));
      }

      // ② 当前状态（不含访问密码哈希/代理地址等秘密）
      const logs = getFeedbackLogs().slice(-FEEDBACK_LOG_LIMIT);
      const state = {
        app: "Luna TV",
        version: APP_VERSION,
        appVersion: APP_VERSION,
        exportedAt: new Date().toISOString(),
        platform: Platform.OS,
        lang: ctx.lang,
        themeMode: ctx.themeMode,
        resolvedTheme: ctx.resolvedTheme,
        description: redactFeedbackText(description).slice(0, FEEDBACK_DESC_LIMIT),
        descriptionLength: description.length,
        descriptionTruncated: description.length > FEEDBACK_DESC_LIMIT,
        screenshotPage: "帮助与反馈 feedback",
        screenshotNote: "截图为导出时的帮助与反馈页，非故障发生页 / Screenshot shows the Help & feedback page at export time, not the faulty page; locate via issue numbers and recentActions/logs",
        recentActions: logs.filter((l) => l.message.startsWith("操作")).slice(-10).map((l) => l.message),
        feedbackEnabled: isFeedbackEnabled(),
        logCount: logs.length,
        screenshot: shotBytes ? "ok" : `截图失败 screenshot failed: ${shotError}`,
        videoSources: {
          total: ctx.videoSources.length,
          enabled: ctx.videoSources.filter((s) => s.enabled).length,
          names: ctx.videoSources.map((s) => redactFeedbackText(s.name)),
        },
        liveSources: {
          total: ctx.liveSources.length,
          enabled: ctx.liveSources.filter((s) => s.enabled).length,
        },
        watchlistCount: ctx.myWatchlist.length,
        historyCount: ctx.watchHistory.length,
        recommendOn: ctx.recommendOn,
        adultFilter: ctx.adultFilter,
        lockEnabled: !!ctx.lockHash,
        platformVersion: String(Platform.Version ?? ""),
        window: (() => {
          const w = Dimensions.get("window");
          return { width: Math.round(w.width), height: Math.round(w.height), scale: w.scale, fontScale: w.fontScale };
        })(),
        playback: {
          quality: ctx.quality,
          speed: ctx.speed,
          autoPlay: ctx.autoPlay,
          loopSingle: ctx.loopSingle,
          subtitlesOn: ctx.subtitlesOn,
          subtitleConfigured: !!ctx.subtitleUrl,
          autoSkip: ctx.autoSkip,
        },
        tvboxSubsCount: ctx.tvboxSubs.length,
        searchHistoryCount: ctx.searchHistory.length,
        liveFavoritesCount: ctx.liveFavorites.length,
        liveRecentCount: ctx.liveRecent.length,
        qosEnabled: ctx.qosEnabled,
        proxyConfigured: {
          general: !!ctx.networkProxy.general,
          hls: !!ctx.networkProxy.hls,
        },
      };

      // ③ 打包 zip 并经系统分享导出
      const files: Record<string, Uint8Array> = {
        "state.json": strToU8(JSON.stringify(state, null, 2)),
        "logs.json": strToU8(JSON.stringify(logs, null, 2)),
      };
      if (shotBytes) files["screenshot.jpg"] = shotBytes;
      const zip = zipSync(files);
      // 包D-9 文件名毫秒+随机后缀：同秒连导不互相覆盖/串包
      const iso = new Date().toISOString();
      const stamp = iso.replace(/[-:T]/g, "").slice(0, 14);
      const ms = iso.slice(20, 23);
      const rand = Math.random().toString(36).slice(2, 8).padEnd(6, "0");
      const fileName = `luna-feedback-${stamp}-${ms}-${rand}.zip`;
      const uri = `${cacheDirectory ?? ""}${fileName}`;
      zipUri = uri;
      await writeAsStringAsync(uri, bytesToBase64(zip), { encoding: EncodingType.Base64 });
      if (channel === "save") {
        // 默认通道：SAF 选目录写入 zip，不调 shareAsync（分享任务栈
        // 劫持根治）；授权被拒/取消不假报成功、不自动改走分享。
        // SAF 懒加载：SDK58 主入口未导出 SAF 时回落 legacy 静态导入
        const saf: typeof StorageAccessFramework = (() => {
          try {
            return require("expo-file-system").StorageAccessFramework ?? StorageAccessFramework;
          } catch {
            return StorageAccessFramework;
          }
        })();
        // 第四批调查：目录选择初始定位 Download（SAF tree uri），
        // 个别机型不认初始 uri 抛错时回落无初始目录重选；用户取消
        // （granted=false）不重试、不假报成功
        let perm: Awaited<ReturnType<typeof saf.requestDirectoryPermissionsAsync>>;
        try {
          perm = await saf.requestDirectoryPermissionsAsync(
            "content://com.android.externalstorage.documents/tree/primary%3ADownload",
          );
        } catch {
          perm = await saf.requestDirectoryPermissionsAsync();
        }
        if (!perm.granted || !perm.directoryUri) {
          logFeedback("操作 帮助与反馈 保存到下载 目录授权被拒或取消，未保存");
          showToast(t("feedbackExportFailed"));
          return;
        }
        // 第四批调查：createFileAsync 文件名去 .zip 扩展——SAF 按
        // mime 自动补扩展，带扩展会存成 .zip.zip；提示仍显完整名
        const savedUri = await saf.createFileAsync(
          perm.directoryUri, fileName.replace(/\.zip$/i, ""), "application/zip",
        );
        try {
          await saf.writeAsStringAsync(savedUri, bytesToBase64(zip), {
            encoding: EncodingType.Base64,
          });
        } catch (writeErr) {
          // 整改 M9：createFile 成功但 write 失败须删除残文件，
          // 不留 0 字节假包、不假报成功
          try {
            const safDelete = (saf as { deleteAsync?: (uri: string, opts?: object) => Promise<void> }).deleteAsync;
            if (safDelete) await safDelete(savedUri, { idempotent: true });
            else await deleteAsync(savedUri, { idempotent: true });
          } catch { /* 删残失败不掩盖写失败 */ }
          throw writeErr;
        }
        logFeedback("操作 帮助与反馈 导出反馈报告已保存到所选目录");
        if (getFeedbackDraft() === description) setDescription("");
        const savedBase = t("feedbackSavedToDownloads");
        showToast(feedbackSavedToastText(savedBase, savedUri, fileName));
        void flushFeedbackLogs();
        return;
      }
      if (await isAvailableAsync()) {
        await shareAsync(uri, { mimeType: "application/zip", dialogTitle: t("feedbackExport") });
        shared = true;
        pendingSharedZipUri = uri;
      } else {
        throw new Error("sharing unavailable");
      }
      // 反馈7：shareAsync resolve 无法区分取消/已发送，只记中性口径
      // + 中性 Toast，zip 保留（pendingSharedZipUri 已登记）
      logFeedback("操作 帮助与反馈 导出反馈报告分享面板已关闭，是否发送未知");
      // 包D-5 导出后清草稿；导出期间新输入的不清（与快照比对）
      if (getFeedbackDraft() === description) setDescription("");
      showToast(t("feedbackShareClosed"));
      void flushFeedbackLogs();
    } catch (e: any) {
      showToast(t("feedbackExportFailed"));
      logFeedback("操作 帮助与反馈 导出反馈报告失败", { error: String(e?.message ?? e ?? "") });
    } finally {
      // zip 清理：已分享的包保留待下次导出清理（分享目标可能异步
      // 读取）；未分享出去的失败包立即删，防 cache 累积
      if (zipUri && !shared) {
        try {
          await deleteAsync(zipUri, { idempotent: true });
        } catch {
          /* 清理失败不阻断，系统 cache 会回收 */
        }
      }
      exportingRef.current = false;
      setExporting(false);
      setLogCount(getFeedbackLogs().length);
    }
  };

  return (
    <View>
      <Text style={styles.intro}>{t("feedbackIntro")}</Text>
      <View style={styles.card}>
        <SettingSwitch
          label={t("feedbackDiagLabel")}
          desc={t("feedbackDiagDesc")}
          on={enabled}
          onToggle={toggleEnabled}
          disabled={!hydrated}
          suppressLog
        />
      </View>
      <Text style={styles.section}>{t("feedbackDescLabel")}</Text>
      <View style={[styles.card, styles.cardPad]}>
        <Text style={styles.hint}>{t("feedbackDescHint")}</Text>
        <Text style={styles.hint}>{t("feedbackShotWarn")}</Text>
        <TextInput
          style={styles.input}
          value={description}
          onChangeText={setDescription}
          placeholder={t("feedbackDescPh")}
          placeholderTextColor={C.muted}
          accessibilityLabel={t("feedbackDescLabel")}
          maxLength={FEEDBACK_DESC_LIMIT}
          multiline
          editable={hydrated}
        />
        <Text style={styles.descCount}>{`${description.length}/${FEEDBACK_DESC_LIMIT}`}</Text>
      </View>
      <Text style={styles.count}>{tf("feedbackLogCount", { v0: logCount })}</Text>
      <Pressable
        style={[styles.exportBtn, exportDisabled ? styles.btnDisabled : null]}
        accessibilityLabel={t("feedbackSaveToDownloads")}
        accessibilityState={{ disabled: exportDisabled }}
        disabled={exportDisabled}
        onPress={() => void exportReport("save")}
      >
        <Feather name="download" size={17} color={C.onPurple} />
        <Text style={styles.exportText}>{exporting ? t("feedbackExporting") : t("feedbackSaveToDownloads")}</Text>
      </Pressable>
      <Pressable
        style={[styles.shareBtn, exportDisabled ? styles.btnDisabled : null]}
        accessibilityLabel={t("feedbackShare")}
        accessibilityState={{ disabled: exportDisabled }}
        disabled={exportDisabled}
        onPress={() => void exportReport("share")}
      >
        <Feather name="share-2" size={16} color={C.text} />
        <Text style={styles.shareText}>{t("feedbackShare")}</Text>
      </Pressable>
      <Pressable
        style={[styles.clearBtn, clearDisabled ? styles.btnDisabled : null]}
        accessibilityLabel={t("feedbackClear")}
        accessibilityState={{ disabled: clearDisabled }}
        disabled={clearDisabled}
        onPress={() => {
          if (!clearDisabled) { logFeedback("操作 帮助与反馈 清空日志 点击待确认"); setConfirmClear(true); }
        }}
      >
        <Feather name="trash-2" size={16} color={dangerText} />
        <Text style={[styles.clearText, { color: dangerText }]}>{t("feedbackClear")}</Text>
      </Pressable>
      {confirmClear ? (
        <View style={styles.confirmRow}>
          <Pressable
            style={[styles.cancelBtn, clearDisabled ? styles.btnDisabled : null]}
            accessibilityLabel={t("cancel")}
            accessibilityState={{ disabled: clearDisabled }}
            disabled={clearDisabled}
            onPress={() => { if (!clearDisabled) { logFeedback("操作 帮助与反馈 清空日志 取消"); setConfirmClear(false); } }}
          >
            <Text style={styles.cancelText}>{t("cancel")}</Text>
          </Pressable>
          <Pressable
            style={[styles.confirmBtn, { backgroundColor: dangerBg }, clearDisabled ? styles.btnDisabled : null]}
            accessibilityLabel={t("feedbackClearConfirm")}
            accessibilityState={{ disabled: clearDisabled }}
            disabled={clearDisabled}
            onPress={() => void doClear()}
          >
            <Text style={styles.confirmText}>{t("feedbackClearConfirm")}</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const makeStyles = (C: ThemeTokens) =>
  StyleSheet.create({
    intro: { color: C.muted, fontSize: 13, lineHeight: 19, marginBottom: 12 },
    card: { backgroundColor: C.surface, borderRadius: 14, overflow: "hidden", marginBottom: 4 },
    cardPad: { padding: 14 },
    section: { color: C.muted, fontSize: 13, marginTop: 16, marginBottom: 8 },
    hint: { color: C.muted, fontSize: 13, lineHeight: 18, marginBottom: 10 },
    input: {
      color: C.text,
      backgroundColor: C.surface2,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 10,
      minHeight: 88,
      fontSize: 15,
      textAlignVertical: "top",
    },
    count: { color: C.muted, fontSize: 13, marginTop: 14, marginBottom: 10 },
    descCount: { color: C.muted, fontSize: 12, marginTop: 6, textAlign: "right" },
    exportBtn: {
      backgroundColor: C.purple,
      borderRadius: 12,
      minHeight: 48,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 8,
    },
    btnDisabled: { opacity: 0.55 },
    exportText: { color: C.onPurple, fontSize: 15, fontWeight: "600" },
    shareBtn: {
      backgroundColor: C.surface2,
      borderRadius: 12,
      minHeight: 48,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 8,
      marginTop: 8,
    },
    shareText: { color: C.text, fontSize: 15, fontWeight: "600" },
    clearBtn: {
      minHeight: 48,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 8,
      marginTop: 8,
    },
    clearText: { color: C.red, fontSize: 15 },
    confirmRow: { flexDirection: "row", gap: 8, marginTop: 4 },
    cancelBtn: {
      flex: 1,
      backgroundColor: C.surface2,
      borderRadius: 12,
      minHeight: 48,
      alignItems: "center",
      justifyContent: "center",
    },
    cancelText: { color: C.text, fontSize: 15, fontWeight: "600" },
    confirmBtn: {
      flex: 1,
      borderRadius: 12,
      minHeight: 48,
      alignItems: "center",
      justifyContent: "center",
    },
    confirmText: { color: C.onPurple, fontSize: 15, fontWeight: "600" },
  });
