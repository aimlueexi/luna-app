// 骨架/Player meta 共享拼装（UI10c）：字段并集去重，缺字段不造假
export function buildPlayerMeta(item: any): string {
  if (!item || typeof item !== "object") return "";
  const parts = [
    item.year, item.category,
    ...(Array.isArray(item.genre) ? item.genre : item.genre ? [item.genre] : []),
    item.area, item.lang, item.currentUpdate,
  ].map((x: any) => String(x ?? "").trim()).filter(Boolean);
  return [...new Set(parts)].join(" · ");
}
export function buildSourceSub(_item: any, episodesText?: string): string {
  return episodesText || "";
}
