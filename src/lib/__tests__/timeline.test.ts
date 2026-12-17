import { describe, expect, it } from "vitest";
import type { ApiLog } from "@/types/main";
import {
  HOUR_TICKS,
  barGeometry,
  fmt,
  inWindow,
  logRange,
  overlapGroup,
  snapMinutes,
  timePct,
  toMin,
} from "@/lib/timeline";

const log = (over: Partial<ApiLog> & { id: string }): ApiLog => ({
  projectID: "p1",
  date: "2026-12-17",
  summary: "",
  detail: "",
  category: null,
  tags: [],
  timeStart: null,
  timeEnd: null,
  done: false,
  urgent: false,
  important: false,
  ...over,
});

describe("toMin / fmt", () => {
  it("互逆", () => {
    for (const t of ["00:00", "08:00", "09:30", "18:00", "23:59"]) {
      expect(fmt(toMin(t))).toBe(t);
    }
  });
});

describe("inWindow", () => {
  it("起止齐全且在 08:00–18:00 内才算窗口内", () => {
    expect(
      inWindow(log({ id: "a", timeStart: "08:00", timeEnd: "18:00" })),
    ).toBe(true);
    expect(
      inWindow(log({ id: "b", timeStart: "07:59", timeEnd: "09:00" })),
    ).toBe(false);
    expect(
      inWindow(log({ id: "c", timeStart: "17:00", timeEnd: "18:01" })),
    ).toBe(false);
  });

  it("缺起止时间不算窗口内", () => {
    expect(inWindow(log({ id: "d", timeStart: "09:00" }))).toBe(false);
    expect(inWindow(log({ id: "e" }))).toBe(false);
  });
});

describe("logRange", () => {
  it("缺结束时间时按精度补一个粒度", () => {
    expect(logRange(log({ id: "a", timeStart: "09:00" }), 30)).toEqual([
      540, 570,
    ]);
  });

  it("完全无时间时落在窗口起点", () => {
    expect(logRange(log({ id: "b" }), 15)).toEqual([480, 495]);
  });
});

describe("timePct / HOUR_TICKS", () => {
  it("08:00=0%，18:00=100%，13:00=50%", () => {
    expect(timePct(toMin("08:00"))).toBe(0);
    expect(timePct(toMin("18:00"))).toBe(100);
    expect(timePct(toMin("13:00"))).toBe(50);
  });

  it("每小时一个刻度，每 2 小时带标签", () => {
    expect(HOUR_TICKS).toHaveLength(11);
    expect(HOUR_TICKS[0]).toEqual({ min: 480, label: "08:00" });
    expect(HOUR_TICKS[1].label).toBe("");
    expect(HOUR_TICKS[2].label).toBe("10:00");
    expect(HOUR_TICKS[10].label).toBe("18:00");
  });
});

describe("overlapGroup / barGeometry", () => {
  const a = log({ id: "a", timeStart: "09:00", timeEnd: "10:00" });
  const b = log({ id: "b", timeStart: "09:30", timeEnd: "10:30" });
  const c = log({ id: "c", timeStart: "11:00", timeEnd: "12:00" });
  const entries = [a, b, c];

  it("只把时间相交的条目归为一组，并按开始时间排序", () => {
    expect(overlapGroup(a, entries, 30).map((l) => l.id)).toEqual(["a", "b"]);
    expect(overlapGroup(c, entries, 30).map((l) => l.id)).toEqual(["c"]);
  });

  it("不重叠时条高 26px、top 4px", () => {
    const g = barGeometry(c, entries, 30);
    expect(g.height).toBe("26px");
    expect(g.top).toBe("4px");
    expect(g.left).toBe("30%");
    expect(g.width).toBe("10%");
  });

  it("重叠时纵向错开、条高 16px", () => {
    const ga = barGeometry(a, entries, 30);
    const gb = barGeometry(b, entries, 30);
    expect(ga.height).toBe("16px");
    expect(ga.top).toBe("4px");
    expect(gb.top).toBe("22px");
  });

  it("极短条有最小宽度", () => {
    const tiny = log({ id: "t", timeStart: "09:00", timeEnd: "09:01" });
    expect(
      Number.parseFloat(barGeometry(tiny, [tiny], 30).width),
    ).toBeGreaterThanOrEqual(1.5);
  });
});

describe("snapMinutes", () => {
  it("按比例吸附到精度网格", () => {
    expect(snapMinutes(0, 30)).toBe(toMin("08:00"));
    expect(snapMinutes(0.5, 30)).toBe(toMin("13:00"));
    expect(snapMinutes(1, 30)).toBe(toMin("17:30"));
  });

  it("越界时夹在窗口内，且留出至少一个粒度", () => {
    expect(snapMinutes(-1, 30)).toBe(toMin("08:00"));
    expect(snapMinutes(2, 15)).toBe(toMin("17:45"));
  });

  it("不同精度吸附到各自网格", () => {
    expect(snapMinutes(0.5, 10)).toBe(toMin("13:00"));
    expect(snapMinutes(0.52, 15)).toBe(toMin("13:15"));
  });
});
