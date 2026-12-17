const WEEKDAY_NAMES = ["日", "一", "二", "三", "四", "五", "六"];

/** 本地时区日期（toISOString 为 UTC，东八区会显示成前一天） */
export function dateStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** 相对今天偏移 n 天的日期（负=过去，0=今天，正=未来） */
export function offsetDate(n: number, today: Date = new Date()): string {
  const d = new Date(today);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + n);
  return dateStr(d);
}

/** 显示范围 [start, end]（相对今天的天数偏移，含两端），自左向右递增 */
export function buildDateRange(
  start: number,
  end: number,
  today: Date = new Date(),
): string[] {
  const out: string[] = [];
  for (let i = start; i <= end; i++) out.push(offsetDate(i, today));
  return out;
}

export function isToday(d: string, today: Date = new Date()): boolean {
  return d === dateStr(today);
}

export function isWeekend(d: string): boolean {
  const day = new Date(`${d}T00:00:00`).getDay();
  return day === 0 || day === 6;
}

export function weekdayOf(d: string): string {
  return `周${WEEKDAY_NAMES[new Date(`${d}T00:00:00`).getDay()]}`;
}

/** 列头只显示 MM-DD，节省横向空间 */
export function shortDate(d: string): string {
  return d.slice(5);
}
