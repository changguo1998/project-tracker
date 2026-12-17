/** 四象限配色：紧急+重要=红，重要不紧急=蓝，紧急不重要=黄，其余=绿 */
export const QUADRANT = {
  both: "#ef4444",
  important: "#3b82f6",
  urgent: "#f59e0b",
  none: "#22c55e",
} as const;

export function quadrantColor(l: {
  urgent: boolean;
  important: boolean;
}): string {
  if (l.important && l.urgent) return QUADRANT.both;
  if (l.important) return QUADRANT.important;
  if (l.urgent) return QUADRANT.urgent;
  return QUADRANT.none;
}

/** 根项目色相板：同族同色系，子级递浅 */
export const FAMILY_HUES = [210, 145, 45, 330, 265, 190];
