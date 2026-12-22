// 父签聚合纯函数（五问题 P4）：建树/合并去重/虚拟分页游标。
// 只认 type_pid 事实字段；成人过滤由调用方先行（传入可见分类表），
// 聚合只含可见子签。环形/自指 pid 以访问集防环、深度上限 3。
import type { CmsClass } from "./data";

export const AGGREGATE_PAGE_SIZE = 20;
export const AGGREGATE_CHILD_CONCURRENCY = 4;
export const AGGREGATE_RACE_CONCURRENCY = 2;

// 直接+递归子签（分类表原序，广度优先保层级序）；父签自身不入列
export function childrenOf(classes: CmsClass[], parentId: string): CmsClass[] {
  const visited = new Set<string>([String(parentId)]);
  const out: CmsClass[] = [];
  let frontier = [String(parentId)];
  for (let depth = 0; depth < 3 && frontier.length > 0; depth++) {
    const next: string[] = [];
    for (const c of classes) {
      if (!c || !frontier.includes(String(c.type_pid))) continue;
      const id = String(c.type_id);
      if (visited.has(id)) continue;
      visited.add(id);
      out.push(c);
      next.push(id);
    }
    frontier = next;
  }
  return out;
}

export const isParentClass = (classes: CmsClass[], typeId: string): boolean =>
  childrenOf(classes, typeId).length > 0;

// 合并去重键：同源内 vod_id 优先，缺 id 按片名+年份
export function aggregateDedupeKey(v: any): string {
  const id = String(v?.vod_id ?? "").trim();
  // id+片名：跨子签同 id 同片名才重复（源站 id 段重叠时不同片不误杀）
  if (id && id !== "0") return `id:${id}|${String(v?.vod_name || "").trim()}`;
  return `name:${String(v?.vod_name || "").trim()}|${String(v?.vod_year || "").trim()}`;
}

export type AggregateCursor = {
  typeId: string;
  nextPg: number;
  exhausted: boolean;
  buffer: any[];
};

export type AggregateState = {
  api: string;
  parentId: string;
  parentName: string;
  cursors: AggregateCursor[];
  shownKeys: Set<string>;
  // 父签自身直挂条目（不分页，首屏并入）
  parentItems: any[];
};

// 从各游标 buffer 轮转取条补满 count 条唯一项（子签内原序保留、
// 跨子签交错）；取走的从 buffer 移除，shownKeys 记录防重复上屏
export function takeAggregatePage(state: AggregateState, count: number): any[] {
  const out: any[] = [];
  const takeFrom = (list: any[]): boolean => {
    while (list.length > 0) {
      const v = list.shift();
      const k = aggregateDedupeKey(v);
      if (state.shownKeys.has(k)) continue;
      state.shownKeys.add(k);
      out.push(v);
      return true;
    }
    return false;
  };
  // 父签直挂先并入（通常 1-2 条）
  while (out.length < count && state.parentItems.length > 0) {
    if (!takeFrom(state.parentItems)) break;
  }
  let progressed = true;
  while (out.length < count && progressed) {
    progressed = false;
    for (const cur of state.cursors) {
      if (out.length >= count) break;
      if (takeFrom(cur.buffer)) progressed = true;
    }
  }
  return out;
}

export const aggregateHasMore = (state: AggregateState): boolean =>
  state.parentItems.length > 0
  || state.cursors.some((c) => c.buffer.length > 0 || !c.exhausted);
