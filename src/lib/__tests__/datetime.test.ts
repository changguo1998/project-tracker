import { describe, expect, it } from "vitest";
import {
  buildDateRange,
  dateStr,
  isToday,
  isWeekend,
  offsetDate,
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

describe("offsetDate", () => {
  const today = new Date(2026, 11, 17);

  it("0 是今天，正负分别向未来/过去", () => {
    expect(offsetDate(0, today)).toBe("2026-12-17");
    expect(offsetDate(3, today)).toBe("2026-12-20");
    expect(offsetDate(-13, today)).toBe("2026-12-04");
  });

  it("跨月跨年", () => {
    expect(offsetDate(15, today)).toBe("2027-01-01");
    expect(offsetDate(-17, today)).toBe("2026-11-30");
  });
});

describe("buildDateRange", () => {
  const today = new Date(2026, 11, 17);

  it("含两端，长度 = end - start + 1", () => {
    expect(buildDateRange(-1, 12, today)).toHaveLength(14);
    expect(buildDateRange(0, 0, today)).toEqual(["2026-12-17"]);
  });

  it("自左向右严格递增", () => {
    const win = buildDateRange(-13, 14, today);
    expect(win).toEqual([...win].sort());
    expect(win[0]).toBe("2026-12-04");
    expect(win[13]).toBe("2026-12-17");
    expect(win[win.length - 1]).toBe("2026-12-31");
  });

  it("start=-1 时今天在第 2 列", () => {
    const win = buildDateRange(-1, 10, today);
    expect(win[0]).toBe("2026-12-16");
    expect(win[1]).toBe("2026-12-17");
  });

  it("可整段平移到过去或未来", () => {
    expect(buildDateRange(-8, -2, today)[0]).toBe("2026-12-09");
    expect(buildDateRange(6, 12, today)[6]).toBe("2026-12-29");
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
