import type { ApiLog } from "@/types/main";

export const SLOT_START = "08:00";
export const SLOT_END = "18:00";

export function toMin(t: string): number {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}

export function fmt(min: number): string {
  return `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
}

/** 起止时间齐全且落在 08:00–18:00 窗口内 */
export function inWindow(l: ApiLog): boolean {
  if (!l.timeStart || !l.timeEnd) return false;
  return (
    toMin(l.timeStart) >= toMin(SLOT_START) &&
    toMin(l.timeEnd) <= toMin(SLOT_END)
  );
}

export function logRange(l: ApiLog, precision: number): [number, number] {
  const s = l.timeStart ? toMin(l.timeStart) : toMin(SLOT_START);
  const e = l.timeEnd ? toMin(l.timeEnd) : s + precision;
  return [s, e];
}

/** 分钟 → 轨道百分比（08:00 为 0%，18:00 为 100%） */
export function timePct(min: number): number {
  const span = toMin(SLOT_END) - toMin(SLOT_START);
  return ((min - toMin(SLOT_START)) / span) * 100;
}

/** 小时刻度：每 2 小时带标签 */
export const HOUR_TICKS: Array<{ min: number; label: string }> = (() => {
  const out: Array<{ min: number; label: string }> = [];
  for (let m = toMin(SLOT_START); m <= toMin(SLOT_END); m += 60) {
    out.push({ min: m, label: m % 120 === 0 ? fmt(m) : "" });
  }
  return out;
})();

/** 同项目同日的重叠组（按开始时间排序，用于纵向错位） */
export function overlapGroup(
  l: ApiLog,
  entries: ApiLog[],
  precision: number,
): ApiLog[] {
  const [s, e] = logRange(l, precision);
  return entries
    .filter((x) => {
      const [xs, xe] = logRange(x, precision);
      return xs < e && xe > s;
    })
    .sort(
      (a, b) =>
        logRange(a, precision)[0] - logRange(b, precision)[0] ||
        a.id.localeCompare(b.id),
    );
}

export interface BarGeometry {
  left: string;
  width: string;
  top: string;
  height: string;
}

/** 时间条几何：横向按起止时间定位，重叠时纵向错开 */
export function barGeometry(
  l: ApiLog,
  entries: ApiLog[],
  precision: number,
): BarGeometry {
  const [s, e] = logRange(l, precision);
  const left = timePct(s);
  const width = Math.max(timePct(e) - left, 1.5);
  const grp = overlapGroup(l, entries, precision);
  const rank = Math.max(
    grp.findIndex((x) => x.id === l.id),
    0,
  );
  const stacked = grp.length > 1;
  return {
    left: `${left}%`,
    width: `${width}%`,
    top: `${4 + (stacked ? rank * 18 : 0)}px`,
    height: stacked ? "16px" : "26px",
  };
}

/** 轨道点击位置（0..1）→ 吸附到精度网格的分钟数 */
export function snapMinutes(ratio: number, precision: number): number {
  const span = toMin(SLOT_END) - toMin(SLOT_START);
  const minutes =
    Math.round((toMin(SLOT_START) + ratio * span) / precision) * precision;
  return Math.max(
    toMin(SLOT_START),
    Math.min(toMin(SLOT_END) - precision, minutes),
  );
}
