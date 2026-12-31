import { trf, type LangCode } from "./i18n";
// 骨架/Player/详情 meta 共享拼装：字段并集去重，缺字段不造假。
// 集数单一事实源（第二批）：集数状态只在元信息行出现一次，以
// episodes（播放地址集数）为事实源净化矛盾的 currentUpdate；
// 连载「更新至第 N 集」、完结「全 N 集」、单集/电影不写集数。
type MetaItem = { [k: string]: unknown };
export function episodeStatusText(item: MetaItem | null | undefined, lang: LangCode = "zh-CN"): string {
  if (!item || typeof item !== "object") return "";
  const episodes = typeof item.episodes === "number" && Number.isFinite(item.episodes)
    ? Math.floor(item.episodes) : 0;
  if (episodes <= 1) return "";
  const total = typeof item.totalEpisodes === "number" && Number.isFinite(item.totalEpisodes)
    ? Math.floor(item.totalEpisodes) : 0;
  if (item.finished === true && total > 0) return trf(lang, "epTotalAll", { v0: total });
  if (total > 0 && episodes >= total) return trf(lang, "epTotalAll", { v0: total });
  return trf(lang, "epUpdatedTo", { v0: episodes });
}
// currentUpdate 原文净化：含集数状态段（更新至/全N集/第N集）与
// episodes 矛盾时整段剔除，集数文案只由 episodeStatusText 出一次；
// 非集数备注（如「HD」）保留。
function cleanCurrentUpdate(item: MetaItem | null | undefined): string {
  const raw = String(item?.currentUpdate ?? "").trim();
  if (!raw) return "";
  const episodesKnown = typeof item?.episodes === "number" && Number.isFinite(item.episodes) && item.episodes >= 1;
  if (episodesKnown && /更新至|全\s*\d+\s*集|第\s*\d+\s*集/.test(raw)) return "";
  return raw;
}
export function buildPlayerMeta(item: MetaItem | null | undefined, lang: LangCode = "zh-CN"): string {
  if (!item || typeof item !== "object") return "";
  const parts = [
    item.year, item.category,
    ...(Array.isArray(item.genre) ? item.genre : item.genre ? [item.genre] : []),
    item.area, item.lang, episodeStatusText(item, lang), cleanCurrentUpdate(item),
  ].map((x: unknown) => String(x ?? "").trim()).filter(Boolean);
  return [...new Set(parts)].join(" · ");
}
export function buildSourceSub(_item: MetaItem | null | undefined, episodesText?: string): string {
  return episodesText || "";
}
// 选集高亮钳制：current 超出 [1,episodes] 返回 null 不高亮不冒充
export function clampEpisodeHighlight(current: unknown, episodes: unknown): number | null {
  const cur = typeof current === "number" && Number.isFinite(current) ? Math.floor(current) : 0;
  const total = typeof episodes === "number" && Number.isFinite(episodes) ? Math.floor(episodes) : 0;
  if (cur < 1 || total < 1 || cur > total) return null;
  return cur;
}
// 未更新集置灰不可点；episodes 未知(0)不误禁
export function episodeCellDisabled(episode: unknown, episodes: unknown): boolean {
  const ep = typeof episode === "number" && Number.isFinite(episode) ? Math.floor(episode) : 0;
  const total = typeof episodes === "number" && Number.isFinite(episodes) ? Math.floor(episodes) : 0;
  return total > 0 && ep > total;
}
