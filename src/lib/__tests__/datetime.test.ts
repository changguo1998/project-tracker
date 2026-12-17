import { describe, expect, it } from "vitest";
import {
  PAST_DAYS,
  buildDateWindow,
  dateStr,
  isToday,
  isWeekend,
  shortDate,
  weekdayOf,
} from "@/lib/datetime";

describe("dateStr", () => {
  it("用本地时区而非 UTC", () => {
    // 东八区 00:30 对应 UTC 前一天 16:30
    const d = new Date(2026, 11, 17, 0, 30);
    expect(dateStr(d)).toBe("2026-12-17");
  });

  it("月/日补零", () => {
    expect(dateStr(new Date(2026, 0, 5))).toBe("2026-01-05");
  });
});

describe("buildDateWindow", () => {
  const today = new Date(2026, 11, 17);

  it("长度 = 过去 13 天 + 今天 + 未来 N 天", () => {
    expect(buildDateWindow(7, today)).toHaveLength(PAST_DAYS + 7);
    expect(buildDateWindow(0, today)).toHaveLength(PAST_DAYS);
  });

  it("自左向右严格递增，今天位于倒数第 N+1 位", () => {
    const win = buildDateWindow(3, today);
    const sorted = [...win].sort();
    expect(win).toEqual(sorted);
    expect(win[win.length - 4]).toBe("2026-12-17");
    expect(win[0]).toBe("2026-12-04");
    expect(win[win.length - 1]).toBe("2026-12-20");
  });

  it("futureDays=0 时以今天结尾", () => {
    const win = buildDateWindow(0, today);
    expect(win[win.length - 1]).toBe("2026-12-17");
  });
});

describe("星期与周末", () => {
  it("2026-12-17 是周四", () => {
    expect(weekdayOf("2026-12-17")).toBe("周四");
    expect(isWeekend("2026-12-17")).toBe(false);
  });

  it("周六周日为周末", () => {
    expect(isWeekend("2026-12-19")).toBe(true);
    expect(isWeekend("2026-12-20")).toBe(true);
    expect(weekdayOf("2026-12-20")).toBe("周日");
  });
});

describe("isToday / shortDate", () => {
  it("isToday 以本地日期比较", () => {
    expect(isToday("2026-12-17", new Date(2026, 11, 17, 23, 59))).toBe(true);
    expect(isToday("2026-12-16", new Date(2026, 11, 17))).toBe(false);
  });

  it("shortDate 只保留 MM-DD", () => {
    expect(shortDate("2026-12-17")).toBe("12-17");
  });
});
