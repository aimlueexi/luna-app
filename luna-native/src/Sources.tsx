// 源管理（移植自 luna-prototype 批次 4）：视频源 / 直播源 / TVBox 订阅三页与各自弹窗。
// 导入三路：选文件自动导入 / URL / 粘贴；导出用系统分享 JSON 文本。

import { useMemo, useState } from "react";
import { Pressable, Share, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { GradientFill } from "./GradientFill";
import {
  extractTvboxSources,
  extractVideoSources,
  fetchLiveChannels,
  fetchWithTimeout,
  getGeneralProxyBase,
  parseEpgXml,
  proxyFetchUrl,
  parseImportJson,
  parseM3u,
  normalizeUrlKey,
  restoreAt,
  type EpgProgram,
  type LiveSource,
  type VideoSource,
} from "./data";
import { pickTextFile } from "./files";
import { Sheet } from "./Sheet";
import { SettingSwitch } from "./Profile";
import type { AppCtx, TvboxSub } from "./ctx";
import type { ThemeTokens } from "./theme";


const newId = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const shortSourceUrl = (u: string) => (u && u.length > 42 ? `${u.slice(0, 20)}…${u.slice(-14)}` : u || "");

async function shareJson(json: string, onFail: () => void) {
  try {
    await Share.share({ message: json });
  } catch {
    onFail();
  }
}

// ================= 视频源管理 =================

export function VideoSourcePage({ ctx }: { ctx: AppCtx }) {
  const C = ctx.theme;
  const styles = useMemo(() => makeStyles(C), [C]);
  const { t, tf, videoSources, setVideoSources, showToast } = ctx;
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<VideoSource | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [api, setApi] = useState("");
  const [detailUrl, setDetailUrl] = useState("");
  const [isDefault, setIsDefault] = useState(false);
  const [isAdult, setIsAdult] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [importText, setImportText] = useState("");
  const [importUrl, setImportUrl] = useState("");

  const expandableUrl = (id: string, label: string, url: string) =>
    url ? (
      <Pressable onPress={() => setExpandedId(expandedId === id ? null : id)} accessibilityLabel={url}>
        <Text style={styles.srcUrl} numberOfLines={expandedId === id ? undefined : 1}>
          {label}
          {expandedId === id ? url : shortSourceUrl(url)}
        </Text>
      </Pressable>
    ) : null;

  const openAdd = (edit?: VideoSource) => {
    if (edit) {
      setEditingId(edit.id);
      setName(edit.name || "");
      setApi(edit.api || "");
      setDetailUrl(edit.detailUrl || "");
      setIsDefault(edit.isDefault === true);
      setIsAdult(edit.isAdult === true);
    } else {
      setEditingId(null);
      setName("");
      setApi("");
      setDetailUrl("");
      setIsDefault(false);
      setIsAdult(false);
    }
    setShowAdd(true);
  };

  const saveSource = () => {
    const n = name.trim();
    const a = api.trim();
    if (!n || !a) {
      showToast(t("enterNameAndApi"));
      return;
    }
    if (!/^https?:\/\//i.test(a)) {
      showToast(t("apiUrlScheme"));
      return;
    }
    const du = detailUrl.trim();
    if (editingId) {
      setVideoSources((prev) =>
        prev.map((s) => {
          if (s.id === editingId) return { ...s, name: n, api: a, detailUrl: du, isDefault, isAdult };
          return isDefault ? { ...s, isDefault: false } : s;
        }),
      );
      showToast(t("videoSourceUpdated"));
    } else {
      if (videoSources.some((s) => normalizeUrlKey(s.api) === normalizeUrlKey(a))) {
        showToast(t("apiAlreadyExists"));
        return;
      }
      setVideoSources((prev) => [
        ...prev.map((s) => (isDefault ? { ...s, isDefault: false } : s)),
        { id: newId("video"), name: n, api: a, detailUrl: du, enabled: true, isDefault, isAdult },
      ]);
      showToast(t("videoAdded"));
    }
    setShowAdd(false);
  };

  const importFromText = (rawText: string) => {
    const raw = rawText.trim();
    if (!raw) {
      showToast(t("pasteJsonFirst"));
      return;
    }
    try {
      const parsed = parseImportJson(raw);
      const found = extractVideoSources(parsed);
      if (found.length === 0) {
        showToast(t("noVideoRecognized"));
        return;
      }
      const known = new Set(videoSources.map((s) => s.api));
      const merged = [...videoSources];
      let added = 0;
      found.forEach((it) => {
        if (known.has(it.api)) return;
        known.add(it.api);
        if (it.isDefault) merged.forEach((m) => (m.isDefault = false));
        merged.push({ id: newId("video"), name: it.name, api: it.api, enabled: it.enabled, isDefault: it.isDefault, isAdult: it.isAdult, detailUrl: it.detailUrl });
        added += 1;
      });
      setVideoSources(merged);
      setImportText("");
      setShowImport(false);
      showToast(added > 0 ? tf("importedVideo", { v0: added }) : t("videoAllExist"));
    } catch (e: any) {
      showToast(tf("importFail", { v0: e.message || t("parseFail") }));
    }
  };

  const importFromUrl = async () => {
    const url = importUrl.trim();
    if (!url) {
      showToast(t("enterConfigUrl"));
      return;
    }
    try {
      const res = await fetchWithTimeout(url);
      if (!res.ok) {
        showToast(t("importUrlFail"));
        return;
      }
      importFromText(await res.text());
      setImportUrl("");
    } catch (e: any) {
      showToast(tf("importFail", { v0: e.message || t("cannotReadLink") }));
    }
  };

  const pickFile = async () => {
    try {
      const txt = await pickTextFile();
      if (txt === null) return;
      setImportText(txt);
      importFromText(txt);
    } catch (e: any) {
      showToast(tf("importFail", { v0: e.message || t("parseFail") }));
    }
  };

  return (
    <View>
      <View style={styles.ops}>
        <Pressable style={styles.opPrimary} accessibilityLabel={t("addVideo")} onPress={() => openAdd()}>
          <GradientFill />
          <Feather name="plus" size={14} color={C.onPurple} /><Text style={styles.opPrimaryText}>{t("addVideo")}</Text>
        </Pressable>
        <Pressable style={styles.opGhost} accessibilityLabel={t("import")} onPress={() => setShowImport(true)}>
          <Text style={styles.opGhostText}>{t("import")}</Text>
        </Pressable>
        <Pressable
          style={styles.opGhost}
          accessibilityLabel={t("export")}
          onPress={() => void shareJson(JSON.stringify(videoSources, null, 2), () => showToast(t("exportFailed")))}
        >
          <Text style={styles.opGhostText}>{t("export")}</Text>
        </Pressable>
      </View>
      {videoSources.length === 0 ? (
        <View style={styles.empty}>
          <Feather name="film" size={38} color={C.muted} />
          <Text style={styles.emptyTitle}>{t("noVideoSources")}</Text>
          <Text style={styles.emptyDesc}>{t("noVideoHint")}</Text>
        </View>
      ) : (
        <View style={styles.card}>
          {videoSources.map((s) => (
            <View key={s.id} style={styles.srcRow}>
              <View style={styles.srcMain}>
                <View style={styles.srcNameRow}>
                  <Text style={styles.srcName} numberOfLines={1}>
                    {s.name}
                  </Text>
                  {s.isDefault ? <Text style={[styles.badge, styles.badgeDefault]}>{t("isDefault")}</Text> : null}
                  {s.isAdult ? <Text style={[styles.badge, styles.badgeAdult]}>{t("isAdult")}</Text> : null}
                </View>
                {expandableUrl(s.id, "", s.api)}
                {expandableUrl(`${s.id}:detail`, t("detailPrefix"), s.detailUrl || "")}
              </View>
              <View style={styles.srcActions}>
                <Pressable
                  style={styles.iconBtn}
                  accessibilityLabel={t("setAsDefault")}
                  onPress={() => {
                    setVideoSources((prev) => prev.map((x) => ({ ...x, isDefault: x.id === s.id })));
                    showToast(t("defaultSet"));
                  }}
                >
                  <Feather name="star" size={17} color={s.isDefault ? C.amber : C.muted} />
                </Pressable>
                <Pressable style={styles.iconBtn} accessibilityLabel={t("editVideoSource")} onPress={() => openAdd(s)}>
                  <Feather name="edit-2" size={16} color={C.text2} />
                </Pressable>
                <Switch
                  value={!!s.enabled}
                  onValueChange={() => setVideoSources((prev) => prev.map((x) => (x.id === s.id ? { ...x, enabled: !x.enabled } : x)))}
                  trackColor={{ false: C.switchOff, true: C.purple }}
                  thumbColor={C.onPurple}
                  accessibilityLabel={tf("enableAria", { v0: s.name })}
                />
                <Pressable style={styles.iconBtn} accessibilityLabel={t("deleteVideoSource")} onPress={() => setDeleteTarget(s)}>
                  <Feather name="trash-2" size={17} color={C.text2} />
                </Pressable>
              </View>
            </View>
          ))}
        </View>
      )}

      <Sheet visible={showAdd} title={editingId ? t("editVideoSource") : t("addVideo")} closeLabel={t("close")} onClose={() => setShowAdd(false)}>
        <TextInput style={styles.textInputFull} value={name} onChangeText={setName} placeholder={t("sourceName")} placeholderTextColor={C.muted} accessibilityLabel={t("sourceName")} />
        <TextInput style={styles.textInputFull} value={api} onChangeText={setApi} placeholder={t("apiUrlExample")} placeholderTextColor={C.muted} accessibilityLabel={t("apiUrl")} autoCapitalize="none" autoCorrect={false} />
        <TextInput style={styles.textInputFull} value={detailUrl} onChangeText={setDetailUrl} placeholder={t("detailUrlOptional")} placeholderTextColor={C.muted} accessibilityLabel={t("detailUrlLabel")} autoCapitalize="none" autoCorrect={false} />
        <SettingSwitch label={t("setDefaultSource")} on={isDefault} onToggle={() => setIsDefault(!isDefault)} />
        <SettingSwitch label={t("adultSource")} on={isAdult} onToggle={() => setIsAdult(!isAdult)} />
        <Pressable style={styles.primaryBtn} accessibilityLabel={t("save")} onPress={saveSource}><GradientFill />
          <Text style={styles.primaryBtnText}>{t("save")}</Text>
        </Pressable>
      </Sheet>

      <Sheet visible={showImport} title={t("importVideo")} closeLabel={t("close")} onClose={() => setShowImport(false)}>
        <Pressable style={styles.primaryBtn} accessibilityLabel={t("chooseFileImport")} onPress={() => void pickFile()}>
          <GradientFill />
          <Text style={styles.primaryBtnText}>{t("chooseFileImport")}</Text>
        </Pressable>
        <View style={styles.fieldRow}>
          <TextInput style={styles.textInput} value={importUrl} onChangeText={setImportUrl} placeholder={t("configUrl")} placeholderTextColor={C.muted} accessibilityLabel={t("configUrl")} autoCapitalize="none" autoCorrect={false} />
          <Pressable style={styles.fieldBtn} accessibilityLabel={t("importFromUrl")} onPress={() => void importFromUrl()}>
            <Text style={styles.fieldBtnText}>{t("importFromUrl")}</Text>
          </Pressable>
        </View>
        <TextInput
          style={[styles.textInputFull, styles.textArea]}
          value={importText}
          onChangeText={setImportText}
          placeholder={t("pasteJsonText")}
          placeholderTextColor={C.muted}
          accessibilityLabel={t("pasteJsonText")}
          multiline
          autoCapitalize="none"
          autoCorrect={false}
        />
        <Pressable style={styles.primaryBtn} accessibilityLabel={t("importJson")} onPress={() => importFromText(importText)}>
          <GradientFill />
          <Text style={styles.primaryBtnText}>{t("importJson")}</Text>
        </Pressable>
      </Sheet>

      <Sheet visible={deleteTarget !== null} title={t("deleteVideoSource")} closeLabel={t("close")} onClose={() => setDeleteTarget(null)}>
        <Text style={styles.confirmText}>{tf("deleteConfirmName", { v0: deleteTarget?.name || "" })}</Text>
        <Pressable
          style={styles.primaryBtn}
          accessibilityLabel={t("confirmDelete")}
          onPress={() => {
            if (deleteTarget) { const idx = videoSources.findIndex((s) => s.id === deleteTarget.id); const removed = deleteTarget; setVideoSources((prev) => prev.filter((s) => s.id !== removed.id)); showToast(t("videoDeleted"), "info", { label: t("undoAction"), onPress: () => setVideoSources((prev) => restoreAt(prev, removed, idx, (x) => normalizeUrlKey(x.api))) }); }
            setDeleteTarget(null);
          }}
        >
          <Text style={styles.primaryBtnText}>{t("confirmDelete")}</Text>
        </Pressable>
        <Pressable style={styles.ghostBtn} accessibilityLabel={t("cancel")} onPress={() => setDeleteTarget(null)}>
          <Text style={styles.ghostBtnText}>{t("cancel")}</Text>
        </Pressable>
      </Sheet>
    </View>
  );
}

// ================= 直播源管理 =================

export function LiveSourcePage({ ctx }: { ctx: AppCtx }) {
  const C = ctx.theme;
  const styles = useMemo(() => makeStyles(C), [C]);
  const { t, tf, liveSources, setLiveSources, liveChannels, setLiveChannels, liveFavorites, setLiveFavorites, liveRecent, playLiveChannel, playLiveSource, showToast } = ctx;
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<LiveSource | null>(null);
  const [channelState, setChannelState] = useState<Record<string, "loading" | "ok" | "fail">>({});
  const [showAdd, setShowAdd] = useState(false);
  const [addName, setAddName] = useState("");
  const [addUrl, setAddUrl] = useState("");
  const [addEpg, setAddEpg] = useState("");
  const [showImport, setShowImport] = useState(false);
  const [importText, setImportText] = useState("");
  const [importUrl, setImportUrl] = useState("");
  const [epgModal, setEpgModal] = useState<{ source: LiveSource; programs: EpgProgram[] } | null>(null);
  const [epgLoading, setEpgLoading] = useState(false);

  const expandableUrl = (id: string, label: string, url: string) =>
    url ? (
      <Pressable onPress={() => setExpandedId(expandedId === id ? null : id)} accessibilityLabel={url}>
        <Text style={styles.srcUrl} numberOfLines={expandedId === id ? undefined : 1}>
          {label}
          {expandedId === id ? url : shortSourceUrl(url)}
        </Text>
      </Pressable>
    ) : null;

  const toggleFavorite = (s: LiveSource) => {
    if (liveFavorites.some((f: any) => f.m3u === s.m3u)) {
      setLiveFavorites(liveFavorites.filter((f: any) => f.m3u !== s.m3u));
      showToast(t("unfavDone"));
    } else {
      const chans = liveChannels[s.id];
      const first = chans && chans.length > 0 ? chans[0] : null;
      setLiveFavorites([{ name: s.name, m3u: s.m3u, logo: first ? first.logo : "", group: first ? first.group : "" }, ...liveFavorites].slice(0, 50));
      showToast(t("liveFavorited"));
    }
  };

  const checkSource = async (s: LiveSource) => {
    setChannelState((prev) => ({ ...prev, [s.id]: "loading" }));
    try {
      const chans = await fetchLiveChannels(s);
      setLiveChannels((prev) => ({ ...prev, [s.id]: chans }));
      setChannelState((prev) => ({ ...prev, [s.id]: "ok" }));
      setLiveSources((prev) => prev.map((x) => (x.id === s.id ? { ...x, channelCount: chans.length, channelState: "ok" } : x)));
      showToast(tf("checkDoneChannels", { v0: chans.length }));
    } catch {
      setChannelState((prev) => ({ ...prev, [s.id]: "fail" }));
      setLiveSources((prev) => prev.map((x) => (x.id === s.id ? { ...x, channelState: "fail" } : x)));
      showToast(t("checkFailedSub"));
    }
  };

  const openEpg = async (s: LiveSource) => {
    if (!s.epg) {
      showToast(t("sourceNoEpg"));
      return;
    }
    setEpgLoading(true);
    setEpgModal({ source: s, programs: [] });
    try {
      const res = await fetchWithTimeout(proxyFetchUrl(s.epg, getGeneralProxyBase()), undefined, 3000);
      if (!res.ok) throw new Error("HTTP " + res.status);
      const programs = parseEpgXml(await res.text());
      setEpgModal({ source: s, programs });
      if (programs.length === 0) showToast(t("noEpgData"));
    } catch {
      setEpgModal(null);
      showToast(t("epgFail"));
    } finally {
      setEpgLoading(false);
    }
  };

  const saveLiveSource = () => {
    const n = addName.trim();
    const m3u = addUrl.trim();
    if (!n || !m3u) {
      showToast(t("enterNameAndSub"));
      return;
    }
    if (!/^https?:\/\//i.test(m3u)) {
      showToast(t("subUrlScheme"));
      return;
    }
    if (liveSources.some((s) => normalizeUrlKey(s.m3u) === normalizeUrlKey(m3u))) {
      showToast(t("subAlreadyExists"));
      return;
    }
    setLiveSources((prev) => [...prev, { id: newId("live"), name: n, m3u, epg: addEpg.trim(), enabled: true }]);
    setShowAdd(false);
    setAddName("");
    setAddUrl("");
    setAddEpg("");
    showToast(t("liveAdded"));
  };

  const importFromText = (rawText: string) => {
    const raw = rawText.trim();
    if (!raw) {
      showToast(t("pasteM3uJsonFirst"));
      return;
    }
    // JSON 形状：走 TVBox 提取的直播分支；M3U 文本：整份当作一个订阅源（频道直接解析）
    try {
      const parsed = parseImportJson(raw);
      const { live } = extractTvboxSources(parsed);
      if (live.length === 0) {
        showToast(t("noLiveRecognized"));
        return;
      }
      const known = new Set(liveSources.map((s) => s.m3u));
      const merged = [...liveSources];
      let added = 0;
      live.forEach((it) => {
        if (known.has(it.m3u)) return;
        known.add(it.m3u);
        merged.push({ id: newId("live"), name: it.name, m3u: it.m3u, epg: it.epg, enabled: it.enabled });
        added += 1;
      });
      setLiveSources(merged);
      setImportText("");
      setShowImport(false);
      showToast(added > 0 ? tf("importedLive", { v0: added }) : t("liveAllExist"));
      return;
    } catch {
      /* 不是 JSON，按 M3U 文本处理 */
    }
    const chans = parseM3u(raw);
    if (chans.length === 0) {
      showToast(t("noLiveRecognized"));
      return;
    }
    const id = newId("live");
    setLiveSources((prev) => [...prev, { id, name: t("pastedM3u"), m3u: chans[0].url, epg: "", enabled: true, channelCount: chans.length, channelState: "ok" }]);
    setLiveChannels((prev) => ({ ...prev, [id]: chans }));
    setImportText("");
    setShowImport(false);
    showToast(tf("importedOneLive", { v0: chans.length }));
  };

  const importFromUrl = () => {
    const url = importUrl.trim();
    if (!url) {
      showToast(t("enterSubLink"));
      return;
    }
    if (!/^https?:\/\//i.test(url)) {
      showToast(t("subLinkScheme"));
      return;
    }
    if (liveSources.some((s) => normalizeUrlKey(s.m3u) === normalizeUrlKey(url))) {
      showToast(t("subAlreadyExists"));
      return;
    }
    let host = url;
    try {
      host = new URL(url).host;
    } catch {
      /* 用原链接作名字 */
    }
    setLiveSources((prev) => [...prev, { id: newId("live"), name: host, m3u: url, epg: "", enabled: true }]);
    setImportUrl("");
    setShowImport(false);
    showToast(t("liveAdded"));
  };

  const pickFile = async () => {
    try {
      const txt = await pickTextFile(["application/json", "text/plain", "audio/x-mpegurl", "*/*"]);
      if (txt === null) return;
      setImportText(txt);
      importFromText(txt);
    } catch (e: any) {
      showToast(tf("importFail", { v0: e.message || t("parseFail") }));
    }
  };

  return (
    <View>
      <View style={styles.ops}>
        <Pressable style={styles.opPrimary} accessibilityLabel={t("addLive")} onPress={() => setShowAdd(true)}>
          <GradientFill />
          <Feather name="plus" size={14} color={C.onPurple} /><Text style={styles.opPrimaryText}>{t("addLive")}</Text>
        </Pressable>
        <Pressable style={styles.opGhost} accessibilityLabel={t("import")} onPress={() => setShowImport(true)}>
          <Text style={styles.opGhostText}>{t("import")}</Text>
        </Pressable>
        <Pressable
          style={styles.opGhost}
          accessibilityLabel={t("export")}
          onPress={() => void shareJson(JSON.stringify(liveSources, null, 2), () => showToast(t("exportFailed")))}
        >
          <Text style={styles.opGhostText}>{t("export")}</Text>
        </Pressable>
      </View>
      {liveSources.length === 0 ? (
        <View style={styles.empty}>
          <Feather name="radio" size={38} color={C.muted} />
          <Text style={styles.emptyTitle}>{t("noLiveSources")}</Text>
          <Text style={styles.emptyDesc}>{t("noLiveHint")}</Text>
        </View>
      ) : (
        <View style={styles.card}>
          {liveSources.map((s) => {
            const st = channelState[s.id] || s.channelState;
            const isFav = liveFavorites.some((f: any) => f.m3u === s.m3u);
            return (
              <View key={s.id} style={styles.srcRow}>
                <View style={styles.srcMain}>
                  <Text style={styles.srcName} numberOfLines={1}>
                    {s.name}
                  </Text>
                  {expandableUrl(s.id, "", s.m3u)}
                  {expandableUrl(`${s.id}:epg`, "EPG：", s.epg || "")}
                  <Text style={styles.srcMeta}>
                    {st === "loading" ? t("liveChecking") : st === "fail" ? t("cannotRead") : typeof s.channelCount === "number" ? tf("liveChannels", { v0: s.channelCount }) : t("notChecked")}
                  </Text>
                </View>
                <View style={styles.srcActions}>
                  <Pressable style={styles.iconBtn} accessibilityLabel={t("play")} onPress={() => playLiveSource(s)}>
                    <Feather name="play" size={16} color={C.text2} />
                  </Pressable>
                  <Pressable style={styles.iconBtn} accessibilityLabel={t("liveCheck")} onPress={() => void checkSource(s)}>
                    <Feather name="refresh-cw" size={16} color={C.text2} />
                  </Pressable>
                  <Pressable style={styles.iconBtn} accessibilityLabel={isFav ? t("unfavorite") : t("favorite")} onPress={() => toggleFavorite(s)}>
                    <Feather name="heart" size={17} color={isFav ? C.red : C.text2} />
                  </Pressable>
                  <Pressable style={styles.iconBtn} accessibilityLabel={t("epg")} onPress={() => void openEpg(s)}>
                    <Feather name="list" size={17} color={C.text2} />
                  </Pressable>
                  <Switch
                    value={!!s.enabled}
                    onValueChange={() => setLiveSources((prev) => prev.map((x) => (x.id === s.id ? { ...x, enabled: !x.enabled } : x)))}
                    trackColor={{ false: C.switchOff, true: C.purple }}
                    thumbColor={C.onPurple}
                    accessibilityLabel={tf("enableAria", { v0: s.name })}
                  />
                  <Pressable style={styles.iconBtn} accessibilityLabel={t("deleteLiveSource")} onPress={() => setDeleteTarget(s)}>
                    <Feather name="trash-2" size={17} color={C.text2} />
                  </Pressable>
                </View>
              </View>
            );
          })}
        </View>
      )}
      {liveFavorites.length > 0 ? (
        <>
          <Text style={styles.subpageSection}>{t("liveFavorites")}</Text>
          <View style={styles.card}>
            {liveFavorites.map((f: any, i: number) => (
              <Pressable key={`${f.m3u}-${i}`} style={styles.favRow} accessibilityLabel={f.name} onPress={() => playLiveChannel({ name: f.name, url: f.m3u, logo: f.logo || "", group: f.group || "", tvgId: "" })}>
                <Feather name="heart" size={14} color={C.red} />
                <Text style={styles.favName} numberOfLines={1}>
                  {f.name}
                </Text>
                <Feather name="play" size={14} color={C.purpleBright} />
              </Pressable>
            ))}
          </View>
        </>
      ) : null}
      {liveRecent.length > 0 ? (
        <>
          <Text style={styles.subpageSection}>{t("liveRecent")}</Text>
          <View style={styles.card}>
            {liveRecent.map((r: any, i: number) => (
              <Pressable key={`${r.m3u}-${i}`} style={styles.favRow} accessibilityLabel={r.name} onPress={() => playLiveChannel({ name: r.name, url: r.m3u, logo: r.logo || "", group: r.group || "", tvgId: "" })}>
                <Feather name="clock" size={14} color={C.muted} />
                <Text style={styles.favName} numberOfLines={1}>
                  {r.name}
                </Text>
                <Feather name="play" size={14} color={C.purpleBright} />
              </Pressable>
            ))}
          </View>
        </>
      ) : null}

      <Sheet visible={showAdd} title={t("addLive")} closeLabel={t("close")} onClose={() => setShowAdd(false)}>
        <TextInput style={styles.textInputFull} value={addName} onChangeText={setAddName} placeholder={t("sourceName")} placeholderTextColor={C.muted} accessibilityLabel={t("sourceName")} />
        <TextInput style={styles.textInputFull} value={addUrl} onChangeText={setAddUrl} placeholder={t("m3uUrl")} placeholderTextColor={C.muted} accessibilityLabel={t("m3uUrl")} autoCapitalize="none" autoCorrect={false} />
        <TextInput style={styles.textInputFull} value={addEpg} onChangeText={setAddEpg} placeholder={t("epgUrlOptional")} placeholderTextColor={C.muted} accessibilityLabel={t("epgUrlLabel")} autoCapitalize="none" autoCorrect={false} />
        <Pressable style={styles.primaryBtn} accessibilityLabel={t("save")} onPress={saveLiveSource}><GradientFill />
          <Text style={styles.primaryBtnText}>{t("save")}</Text>
        </Pressable>
      </Sheet>

      <Sheet visible={showImport} title={t("importLive")} closeLabel={t("close")} onClose={() => setShowImport(false)}>
        <Pressable style={styles.primaryBtn} accessibilityLabel={t("chooseFileImport")} onPress={() => void pickFile()}>
          <GradientFill />
          <Text style={styles.primaryBtnText}>{t("chooseFileImport")}</Text>
        </Pressable>
        <View style={styles.fieldRow}>
          <TextInput style={styles.textInput} value={importUrl} onChangeText={setImportUrl} placeholder={t("m3uSubUrl")} placeholderTextColor={C.muted} accessibilityLabel={t("m3uSubUrl")} autoCapitalize="none" autoCorrect={false} />
          <Pressable style={styles.fieldBtn} accessibilityLabel={t("add")} onPress={importFromUrl}>
            <Text style={styles.fieldBtnText}>{t("add")}</Text>
          </Pressable>
        </View>
        <TextInput
          style={[styles.textInputFull, styles.textArea]}
          value={importText}
          onChangeText={setImportText}
          placeholder={t("pasteM3uJsonText")}
          placeholderTextColor={C.muted}
          accessibilityLabel={t("pasteM3uJsonText")}
          multiline
          autoCapitalize="none"
          autoCorrect={false}
        />
        <Pressable style={styles.primaryBtn} accessibilityLabel={t("import")} onPress={() => importFromText(importText)}>
          <GradientFill />
          <Text style={styles.primaryBtnText}>{t("import")}</Text>
        </Pressable>
      </Sheet>

      <Sheet visible={epgModal !== null} title={t("epg")} closeLabel={t("close")} onClose={() => setEpgModal(null)}>
        {epgLoading ? (
          <Text style={styles.confirmText}>{t("loadingText")}</Text>
        ) : !epgModal || epgModal.programs.length === 0 ? (
          <Text style={styles.confirmText}>{t("noEpgData")}</Text>
        ) : (
          epgModal.programs.map((p, i) => {
            const d = new Date(p.start);
            const hh = String(d.getHours()).padStart(2, "0");
            const mm = String(d.getMinutes()).padStart(2, "0");
            const now = Date.now();
            const isNow = p.start <= now && now < p.stop;
            return (
              <View key={i} style={[styles.epgRow, isNow ? styles.epgRowNow : null]}>
                <Text style={styles.epgTime}>
                  {hh}:{mm}
                </Text>
                <View style={styles.epgMain}>
                  <Text style={styles.epgTitle} numberOfLines={1}>
                    {p.title || "—"}
                  </Text>
                  <Text style={styles.epgChannel} numberOfLines={1}>
                    {p.channel}
                  </Text>
                </View>
                {isNow ? <Text style={styles.epgNow}>{t("nowPlaying")}</Text> : null}
              </View>
            );
          })
        )}
      </Sheet>

      <Sheet visible={deleteTarget !== null} title={t("deleteLiveSource")} closeLabel={t("close")} onClose={() => setDeleteTarget(null)}>
        <Text style={styles.confirmText}>{tf("deleteConfirmName", { v0: deleteTarget?.name || "" })}</Text>
        <Pressable
          style={styles.primaryBtn}
          accessibilityLabel={t("confirmDelete")}
          onPress={() => {
            if (deleteTarget) { const idx = liveSources.findIndex((s) => s.id === deleteTarget.id); const removed = deleteTarget; setLiveSources((prev) => prev.filter((s) => s.id !== removed.id)); showToast(t("liveDeleted"), "info", { label: t("undoAction"), onPress: () => setLiveSources((prev) => restoreAt(prev, removed, idx, (x) => normalizeUrlKey(x.m3u))) }); }
            setDeleteTarget(null);
          }}
        >
          <Text style={styles.primaryBtnText}>{t("confirmDelete")}</Text>
        </Pressable>
        <Pressable style={styles.ghostBtn} accessibilityLabel={t("cancel")} onPress={() => setDeleteTarget(null)}>
          <Text style={styles.ghostBtnText}>{t("cancel")}</Text>
        </Pressable>
      </Sheet>
    </View>
  );
}

// ================= TVBox 配置订阅 =================

export function TvboxPage({ ctx }: { ctx: AppCtx }) {
  const C = ctx.theme;
  const styles = useMemo(() => makeStyles(C), [C]);
  const { t, tf, videoSources, setVideoSources, liveSources, setLiveSources, tvboxSubs, setTvboxSubs, showToast } = ctx;
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [paste, setPaste] = useState("");
  const [deleteId, setDeleteId] = useState<string | null>(null);

  // 合并导入：按 api / m3u 去重，保留已有启停状态
  const mergeSources = (video: Array<{ name: string; api: string; enabled: boolean }>, live: Array<{ name: string; m3u: string; epg: string; enabled: boolean }>) => {
    const seenV = new Set(videoSources.map((x) => normalizeUrlKey(x.api)));
    const newVideo = video.filter((s) => { const k = normalizeUrlKey(s.api); if (seenV.has(k)) return false; seenV.add(k); return true; });
    const seenL = new Set(liveSources.map((x) => normalizeUrlKey(x.m3u)));
    const newLive = live.filter((s) => { const k = normalizeUrlKey(s.m3u); if (seenL.has(k)) return false; seenL.add(k); return true; });
    if (newVideo.length > 0) setVideoSources([...videoSources, ...newVideo.map((s) => ({ id: newId("video"), name: s.name, api: s.api, enabled: s.enabled }))]);
    if (newLive.length > 0) setLiveSources([...liveSources, ...newLive.map((s) => ({ id: newId("live"), name: s.name, m3u: s.m3u, epg: s.epg, enabled: s.enabled }))]);
    return { addedVideo: newVideo.length, addedLive: newLive.length };
  };

  const importFromText = (rawText: string, recordSub?: { url: string; name: string }) => {
    const raw = rawText.trim();
    if (!raw) {
      showToast(t("pasteJsonFirst"));
      return;
    }
    if (/^https?:\/\//i.test(raw)) {
      showToast(t("pasteIsLink"));
      return;
    }
    try {
      const parsed = parseImportJson(raw);
      const { video, live } = extractTvboxSources(parsed);
      if (video.length === 0 && live.length === 0) {
        showToast(t("noTvboxSources"));
        return;
      }
      mergeSources(video, live);
      if (recordSub) {
        setTvboxSubs((prev) => (prev.some((s) => normalizeUrlKey(s.url) === normalizeUrlKey(recordSub.url)) ? prev : [...prev, { id: `sub-${Date.now()}`, url: recordSub.url, name: recordSub.name, addedAt: new Date().toISOString() }]));
      }
      setPaste("");
      setImportOpen(false);
      showToast(tf("importedVideoLive", { v0: video.length, v1: live.length > 0 ? tf("liveSuffix", { v0: live.length }) : "" }));
    } catch (e: any) {
      showToast(tf("importFail", { v0: e.message || t("parseFail") }));
    }
  };

  const importFromUrl = async () => {
    const u = url.trim();
    if (!u) {
      showToast(t("enterConfigUrl"));
      return;
    }
    if (!/^https?:\/\//i.test(u)) {
      showToast(t("configLinkScheme"));
      return;
    }
    try {
      const res = await fetchWithTimeout(u);
      if (!res.ok) {
        showToast(t("importUrlFail"));
        return;
      }
      const text = await res.text();
      let host = u;
      try {
        host = new URL(u).host;
      } catch {
        /* 用原链接作名字 */
      }
      importFromText(text, { url: u, name: host });
      setUrl("");
    } catch (e: any) {
      showToast(tf("importFail", { v0: e.message || t("cannotReadLink") }));
    }
  };

  const pickFile = async () => {
    try {
      const txt = await pickTextFile();
      if (txt === null) return;
      setPaste(txt);
      importFromText(txt);
    } catch (e: any) {
      showToast(tf("importFail", { v0: e.message || t("parseFail") }));
    }
  };

  const syncSub = async (sub: TvboxSub) => {
    try {
      const res = await fetchWithTimeout(sub.url);
      if (!res.ok) {
        showToast(t("syncUrlFail"));
        return;
      }
      const parsed = parseImportJson(await res.text());
      const { video, live } = extractTvboxSources(parsed);
      const { addedVideo, addedLive } = mergeSources(video, live);
      showToast(addedVideo > 0 || addedLive > 0 ? tf("syncedVideoLive", { v0: addedVideo, v1: addedLive > 0 ? tf("liveSuffix", { v0: addedLive }) : "" }) : t("alreadyLatestNoNew"));
    } catch (e: any) {
      showToast(tf("syncFail", { v0: e.message || t("cannotReadLink") }));
    }
  };

  return (
    <View>
      <View style={[styles.card, styles.cardPad]}>
        <Text style={styles.settingRowLabel}>{t("menuTvbox")}</Text>
        <Text style={styles.settingRowDesc}>{t("tvboxIntroText")}</Text>
      </View>
      <Pressable style={styles.primaryBtn} accessibilityLabel={t("importTvbox")} onPress={() => setImportOpen(true)}>
        <GradientFill />
        <Text style={styles.primaryBtnText}>{t("importTvbox")}</Text>
      </Pressable>
      {tvboxSubs.length === 0 ? (
        <View style={styles.empty}>
          <Feather name="folder" size={38} color={C.muted} />
          <Text style={styles.emptyTitle}>{t("noSubscriptions")}</Text>
          <Text style={styles.emptyDesc}>{t("noSubHint")}</Text>
        </View>
      ) : (
        <View style={styles.card}>
          {tvboxSubs.map((sub) => (
            <View key={sub.id} style={styles.srcRow}>
              <View style={styles.srcMain}>
                <Text style={styles.srcName} numberOfLines={1}>
                  {sub.name}
                </Text>
                <Pressable onPress={() => setExpandedId(expandedId === sub.id ? null : sub.id)} accessibilityLabel={sub.url}>
                  <Text style={styles.srcUrl} numberOfLines={expandedId === sub.id ? undefined : 1}>
                    {expandedId === sub.id ? sub.url : shortSourceUrl(sub.url)}
                  </Text>
                </Pressable>
              </View>
              <View style={styles.srcActions}>
                <Pressable style={styles.iconBtn} accessibilityLabel={t("syncSub")} onPress={() => void syncSub(sub)}>
                  <Feather name="refresh-cw" size={16} color={C.text2} />
                </Pressable>
                <Pressable style={styles.iconBtn} accessibilityLabel={t("deleteSub")} onPress={() => setDeleteId(sub.id)}>
                  <Feather name="trash-2" size={17} color={C.text2} />
                </Pressable>
              </View>
            </View>
          ))}
        </View>
      )}

      <Sheet visible={importOpen} title={t("importTvbox")} closeLabel={t("close")} onClose={() => setImportOpen(false)}>
        <Pressable style={styles.primaryBtn} accessibilityLabel={t("chooseTvboxFile")} onPress={() => void pickFile()}>
          <GradientFill />
          <Text style={styles.primaryBtnText}>{t("chooseTvboxFile")}</Text>
        </Pressable>
        <View style={styles.fieldRow}>
          <TextInput style={styles.textInput} value={url} onChangeText={setUrl} placeholder={t("configUrlOpt")} placeholderTextColor={C.muted} accessibilityLabel={t("configUrl")} autoCapitalize="none" autoCorrect={false} />
          <Pressable style={styles.fieldBtn} accessibilityLabel={t("importFromUrl")} onPress={() => void importFromUrl()}>
            <Text style={styles.fieldBtnText}>{t("importFromUrl")}</Text>
          </Pressable>
        </View>
        <TextInput
          style={[styles.textInputFull, styles.textArea]}
          value={paste}
          onChangeText={setPaste}
          placeholder={t("pasteJsonText")}
          placeholderTextColor={C.muted}
          accessibilityLabel={t("pasteJsonText")}
          multiline
          autoCapitalize="none"
          autoCorrect={false}
        />
        <Pressable style={styles.primaryBtn} accessibilityLabel={t("importJson")} onPress={() => importFromText(paste)}>
          <GradientFill />
          <Text style={styles.primaryBtnText}>{t("importJson")}</Text>
        </Pressable>
      </Sheet>

      <Sheet visible={deleteId !== null} title={t("deleteSub")} closeLabel={t("close")} onClose={() => setDeleteId(null)}>
        <Text style={styles.confirmText}>{t("subDeleteBody")}</Text>
        <Pressable
          style={styles.primaryBtn}
          accessibilityLabel={t("confirmDelete")}
          onPress={() => {
            const idx = tvboxSubs.findIndex((s) => s.id === deleteId);
            const removed = tvboxSubs[idx];
            setTvboxSubs(tvboxSubs.filter((s) => s.id !== deleteId));
            setDeleteId(null);
            showToast(t("subDeletedKept"), "info", removed ? { label: t("undoAction"), onPress: () => setTvboxSubs((prev) => restoreAt(prev, removed, idx, (x) => normalizeUrlKey(x.url))) } : undefined);
          }}
        >
          <Text style={styles.primaryBtnText}>{t("confirmDelete")}</Text>
        </Pressable>
        <Pressable style={styles.ghostBtn} accessibilityLabel={t("cancel")} onPress={() => setDeleteId(null)}>
          <Text style={styles.ghostBtnText}>{t("cancel")}</Text>
        </Pressable>
      </Sheet>
    </View>
  );
}

const makeStyles = (C: ThemeTokens) =>
  StyleSheet.create({
  ops: { flexDirection: "row", gap: 8, marginBottom: 12 },
  opPrimary: { backgroundColor: C.purple, borderRadius: 999, overflow: "hidden", paddingHorizontal: 14, paddingVertical: 9, minHeight: 44, justifyContent: "center", flexDirection: "row", alignItems: "center", gap: 5 },
  opPrimaryText: { color: C.onPurple, fontSize: 13, fontWeight: "600" },
  opGhost: { backgroundColor: C.surface2, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 9, minHeight: 44, justifyContent: "center" },
  opGhostText: { color: C.text2, fontSize: 13 },
  card: { backgroundColor: C.surface, borderRadius: 14, overflow: "hidden" },
  cardPad: { padding: 14 },
  srcRow: { flexDirection: "column", alignItems: "stretch", paddingHorizontal: 14, paddingVertical: 10, gap: 2, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.border },
  srcMain: { flex: 1 },
  srcNameRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  srcName: { color: C.text, fontSize: 14, fontWeight: "600", flexShrink: 1 },
  badge: { fontSize: 11, borderRadius: 6, paddingHorizontal: 5, paddingVertical: 1, overflow: "hidden" },
  badgeDefault: { backgroundColor: C.purple, color: C.onPurple },
  badgeAdult: { backgroundColor: C.red, color: C.onPurple },
  srcUrl: { color: C.muted, fontSize: 13, marginTop: 3 },
  srcMeta: { color: C.muted, fontSize: 13, marginTop: 3 },
  srcActions: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 2 },
  iconBtn: { width: 38, height: 44, alignItems: "center", justifyContent: "center" },
  iconBtnText: { color: C.text2, fontSize: 15 },
  starOn: { color: C.amber },
  starOff: { color: C.muted },
  heartOn: { color: C.red },
  empty: { alignItems: "center", marginTop: 48, paddingHorizontal: 32 },
  emptyIcon: { fontSize: 36, marginBottom: 12 },
  emptyTitle: { color: C.text, fontSize: 15, fontWeight: "600", textAlign: "center" },
  emptyDesc: { color: C.muted, fontSize: 13, textAlign: "center", marginTop: 8 },
  primaryBtn: { backgroundColor: C.purple, borderRadius: 999, overflow: "hidden", paddingHorizontal: 20, paddingVertical: 12, marginTop: 12, minHeight: 44, justifyContent: "center", alignItems: "center" },
  primaryBtnText: { color: C.onPurple, fontSize: 14, fontWeight: "600" },
  ghostBtn: { backgroundColor: C.surface2, borderRadius: 999, paddingHorizontal: 20, paddingVertical: 12, marginTop: 10, minHeight: 44, justifyContent: "center", alignItems: "center" },
  ghostBtnText: { color: C.text2, fontSize: 14, fontWeight: "600" },
  textInput: { flex: 1, backgroundColor: C.surface2, borderRadius: 14, color: C.text, fontSize: 14, paddingHorizontal: 12, paddingVertical: 10, minHeight: 44 },
  textInputFull: { backgroundColor: C.surface2, borderRadius: 14, color: C.text, fontSize: 14, paddingHorizontal: 12, paddingVertical: 10, marginTop: 10, minHeight: 44 },
  textArea: { minHeight: 96, textAlignVertical: "top" },
  fieldRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 10 },
  fieldBtn: { backgroundColor: C.purple, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 11, minHeight: 44, justifyContent: "center" },
  fieldBtnText: { color: C.onPurple, fontSize: 13, fontWeight: "600" },
  confirmText: { color: C.text2, fontSize: 14, lineHeight: 20 },
  settingRowLabel: { color: C.text, fontSize: 15 },
  settingRowDesc: { color: C.muted, fontSize: 13, marginTop: 3, lineHeight: 17 },
  subpageSection: { color: C.muted, fontSize: 13, marginTop: 16, marginBottom: 8 },
  favRow: { flexDirection: "row", alignItems: "center", paddingHorizontal: 14, minHeight: 52, gap: 10 },
  favIcon: { color: C.red, fontSize: 15 },
  favName: { color: C.text, fontSize: 14, flex: 1 },
  favPlay: { color: C.purpleBright, fontSize: 14 },
  epgRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8 },
  epgRowNow: { backgroundColor: "rgba(122,59,255,0.15)", borderRadius: 8, paddingHorizontal: 6 },
  epgTime: { color: C.text2, fontSize: 13, width: 46 },
  epgMain: { flex: 1 },
  epgTitle: { color: C.text, fontSize: 14 },
  epgChannel: { color: C.muted, fontSize: 13, marginTop: 2 },
  epgNow: { color: C.accentText, fontSize: 13 },
});
