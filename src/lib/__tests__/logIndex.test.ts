import { describe, expect, it } from "vitest";
import type { ApiLog } from "@/types/main";
import { buildLogIndex, dayLogs, logsOf, primaryOf } from "@/lib/logIndex";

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

describe("buildLogIndex", () => {
  const logs = [
    log({ id: "a", projectID: "p1", date: "2026-12-17" }),
    log({ id: "b", projectID: "p1", date: "2026-12-17" }),
    log({ id: "c", projectID: "p2", date: "2026-12-17" }),
    log({ id: "d", projectID: "p1", date: "2026-12-16" }),
  ];
  const index = buildLogIndex(logs);

  it("按 (projectID, date) 分组", () => {
    expect(logsOf(index, "p1", "2026-12-17").map((l) => l.id)).toEqual([
      "b",
      "a",
    ]);
    expect(logsOf(index, "p2", "2026-12-17").map((l) => l.id)).toEqual(["c"]);
    expect(logsOf(index, "p1", "2026-12-16").map((l) => l.id)).toEqual(["d"]);
  });

  it("同日内后插入的排前，primaryOf 取最新一条", () => {
    expect(primaryOf(index, "p1", "2026-12-17")?.id).toBe("b");
  });

  it("空单元格返回空数组 / undefined", () => {
    expect(logsOf(index, "p9", "2026-12-17")).toEqual([]);
    expect(primaryOf(index, "p9", "2026-12-17")).toBeUndefined();
  });

  it("按日期聚合，跨项目", () => {
    expect(dayLogs(index, "2026-12-17").map((l) => l.id)).toEqual([
      "c",
      "b",
      "a",
    ]);
    expect(dayLogs(index, "2026-12-15")).toEqual([]);
  });

  it("空输入不报错", () => {
    const empty = buildLogIndex([]);
    expect(logsOf(empty, "p1", "2026-12-17")).toEqual([]);
    expect(dayLogs(empty, "2026-12-17")).toEqual([]);
  });
});
