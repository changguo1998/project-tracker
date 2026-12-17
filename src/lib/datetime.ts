/** 日期窗口包含今天在内的过去天数 */
export const PAST_DAYS = 14;

const WEEKDAY_NAMES = ["日", "一", "二", "三", "四", "五", "六"];

/** 本地时区日期（toISOString 为 UTC，东八区会显示成前一天） */
export function dateStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** 横轴自左向右递增：过去 13 天（远→近）→ 今天 → 未来 1..futureDays */
export function buildDateWindow(
  futureDays: number,
  today: Date = new Date(),
): string[] {
  const base = new Date(today);
  base.setHours(0, 0, 0, 0);
  const out: string[] = [];
  for (let i = PAST_DAYS - 1; i >= 1; i--) {
    const d = new Date(base);
    d.setDate(base.getDate() - i);
    out.push(dateStr(d));
  }
  out.push(dateStr(base));
  for (let i = 1; i <= futureDays; i++) {
    const d = new Date(base);
    d.setDate(base.getDate() + i);
    out.push(dateStr(d));
  }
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
