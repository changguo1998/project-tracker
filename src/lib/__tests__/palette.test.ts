import { describe, expect, it } from "vitest";
import { QUADRANT, quadrantColor } from "@/lib/palette";

describe("quadrantColor", () => {
  it("紧急+重要=红", () => {
    expect(quadrantColor({ urgent: true, important: true })).toBe(
      QUADRANT.both,
    );
  });

  it("仅重要=蓝", () => {
    expect(quadrantColor({ urgent: false, important: true })).toBe(
      QUADRANT.important,
    );
  });

  it("仅紧急=黄", () => {
    expect(quadrantColor({ urgent: true, important: false })).toBe(
      QUADRANT.urgent,
    );
  });

  it("都不标记=绿", () => {
    expect(quadrantColor({ urgent: false, important: false })).toBe(
      QUADRANT.none,
    );
  });
});
