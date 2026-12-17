import type { ApiLog } from "@/types/main";

export type LogIndex = {
  /** key = `${projectID}|${date}`，同日内后插入的排前（视为「最新」） */
  byProjectDate: Map<string, ApiLog[]>;
  byDate: Map<string, ApiLog[]>;
};

const keyOf = (projectID: string, date: string): string =>
  `${projectID}|${date}`;

/** 一次遍历建索引，替代每个单元格对全量日志做 filter */
export function buildLogIndex(logs: ApiLog[]): LogIndex {
  const byProjectDate = new Map<string, ApiLog[]>();
  const byDate = new Map<string, ApiLog[]>();
  for (const l of logs) {
    const k = keyOf(l.projectID, l.date);
    const cell = byProjectDate.get(k);
    if (cell) cell.push(l);
    else byProjectDate.set(k, [l]);

    const day = byDate.get(l.date);
    if (day) day.push(l);
    else byDate.set(l.date, [l]);
  }
  for (const arr of byProjectDate.values()) arr.reverse();
  for (const arr of byDate.values()) arr.reverse();
  return { byProjectDate, byDate };
}

export function logsOf(
  index: LogIndex,
  projectID: string,
  date: string,
): ApiLog[] {
  return index.byProjectDate.get(keyOf(projectID, date)) ?? [];
}

export function primaryOf(
  index: LogIndex,
  projectID: string,
  date: string,
): ApiLog | undefined {
  return logsOf(index, projectID, date)[0];
}

export function dayLogs(index: LogIndex, date: string): ApiLog[] {
  return index.byDate.get(date) ?? [];
}
