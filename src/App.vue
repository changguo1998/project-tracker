<script setup lang="ts">
import {
  ref,
  computed,
  onMounted,
  onBeforeUnmount,
  watch,
  nextTick,
} from "vue";
import { useTheme } from "vuetify";
import type { TaskStatus } from "@/types/main";
import type { ApiProject, ApiLog } from "@/types/main";
import {
  getState,
  addProject,
  patchProject,
  deleteProject,
  addLog,
  patchLog,
  deleteLog,
} from "@/api";
import {
  buildDateRange,
  isToday,
  isWeekend,
  shortDate,
  weekdayOf,
} from "@/lib/datetime";
import { buildLogIndex, dayLogs, logsOf, primaryOf } from "@/lib/logIndex";
import { FAMILY_HUES, QUADRANT, quadrantColor } from "@/lib/palette";
import {
  CATEGORY_POOL,
  CHILD_POOL,
  DEFAULT_TAGS,
  DETAIL_POOL,
  PROJECT_POOL,
  SUMMARY_POOL,
  pick,
} from "@/lib/sampleData";
import {
  HOUR_TICKS,
  SLOT_END,
  SLOT_START,
  barGeometry,
  fmt,
  inWindow,
  snapMinutes,
  timePct,
  toMin,
} from "@/lib/timeline";

const STATUS: TaskStatus[] = ["plan", "progress", "failed", "done", "delay"];
const STATUS_NAME: Record<TaskStatus, string> = {
  plan: "计划",
  progress: "进行中",
  failed: "失败",
  done: "完成",
  delay: "延迟",
};
const STATUS_ITEMS = STATUS.map((s) => ({ title: STATUS_NAME[s], value: s }));

/** 表格只展示到该层级：0=仅根，1=根+直接子级 */
const MAX_DEPTH = 1;
/** 测试工具只在开发模式出现，不进生产界面 */
const isDev = import.meta.env.DEV;

/* ---------- 状态 ---------- */
const projects = ref<ApiProject[]>([]);
const logs = ref<ApiLog[]>([]);
const busy = ref(false);
const error = ref("");
/** 已展开（显示其子级列）的项目 id 集合 */
const expanded = ref<Set<string>>(new Set());

/* ---------- 显示范围：起始偏移 + 可见列数，点击平移，不横向滚动 ---------- */
/** 范围起始日相对今天的偏移；-1 表示昨天打头，今天落在可见第 2 列 */
const rangeStart = ref(-1);
/** 每次点击平移的列数 */
const STEP = 7;
/** 可见列数：按窗格宽度与 --col-min 实算，列宽拉伸填满 */
const colsVisible = ref(14);
const dates = computed((): string[] =>
  buildDateRange(rangeStart.value, rangeStart.value + colsVisible.value - 1),
);
const rangeLabel = computed(
  () =>
    `${shortDate(dates.value[0])} → ${shortDate(dates.value[dates.value.length - 1])}`,
);
const JUMP_ITEMS = [
  { title: "今天", value: 0 },
  { title: "+3 天", value: 3 },
  { title: "+5 天", value: 5 },
  { title: "+7 天", value: 7 },
  { title: "+10 天", value: 10 },
  { title: "+14 天", value: 14 },
];
const jumpDays = ref<number | null>(0);
function shift(days: number): void {
  rangeStart.value += days;
  jumpDays.value = null;
}
function onJump(n: number): void {
  jumpDays.value = n;
  rangeStart.value = n - 1;
}

/* ---------- 子树 ---------- */
const projectById = computed(
  () => new Map(projects.value.map((p) => [p.id, p])),
);
const childrenByParent = computed(() => {
  const m = new Map<string, ApiProject[]>();
  for (const p of projects.value) {
    if (!p.parentID) continue;
    const arr = m.get(p.parentID);
    if (arr) arr.push(p);
    else m.set(p.parentID, [p]);
  }
  return m;
});
const childrenOf = (id: string): ApiProject[] =>
  childrenByParent.value.get(id) ?? [];
const hasChildren = (id: string): boolean => childrenOf(id).length > 0;
const roots = computed(() => projects.value.filter((p) => !p.parentID));

/* 筛选：勾选要渲染的根项目（子级随根显示） */
const selectedRoots = ref<Set<string>>(new Set());
const selectedRootsList = computed(() =>
  roots.value.filter((r) => selectedRoots.value.has(r.id)),
);
function toggleRoot(id: string, on: boolean): void {
  const s = new Set(selectedRoots.value);
  if (on) s.add(id);
  else s.delete(id);
  selectedRoots.value = s;
}

/** 可见行：按被勾选的根树 DFS 展开排序（收起的父级不进入其子级行） */
const visibleProjects = computed<ApiProject[]>(() => {
  const acc: ApiProject[] = [];
  const walk = (list: ApiProject[]): void => {
    for (const p of list) {
      acc.push(p);
      if (expanded.value.has(p.id) && p.level < MAX_DEPTH)
        walk(childrenOf(p.id));
    }
  };
  walk(selectedRootsList.value);
  return acc;
});

/* ---------- 可见列数：窗格宽度 ÷ 最小列宽，列宽再拉伸填满 ---------- */
const tableScroll = ref<HTMLElement | null>(null);
let colObserver: ResizeObserver | null = null;
/** 项目列宽：null 表示用 CSS 断点默认值，拖动后改为显式像素 */
const PROJ_W_MIN = 96;
const projColW = ref<number | null>(null);
const projWActual = ref(190);
const projWMax = ref(600);
const minColPx = (el: HTMLElement): number =>
  parseFloat(getComputedStyle(el).getPropertyValue("--col-min")) || 96;
function measureCols(projW?: number): void {
  const el = tableScroll.value;
  if (!el) return;
  const w =
    projW ?? el.querySelector<HTMLElement>("th.proj-col")?.offsetWidth ?? 0;
  projWActual.value = w;
  projWMax.value = Math.max(PROJ_W_MIN, el.clientWidth - 3 * minColPx(el));
  colsVisible.value = Math.max(
    3,
    Math.floor((el.clientWidth - w) / minColPx(el)),
  );
}
watch(
  () => visibleProjects.value.length > 0,
  async (shown) => {
    if (!shown) return;
    await nextTick();
    measureCols();
    if (!colObserver && tableScroll.value) {
      colObserver = new ResizeObserver(() => measureCols());
      colObserver.observe(tableScroll.value);
    }
  },
  { immediate: true, flush: "post" },
);
onBeforeUnmount(() => colObserver?.disconnect());

/* ---------- 项目列宽：拖动列头右缘调整，双击复位 ---------- */
const projWVar = computed(() =>
  projColW.value === null ? {} : { "--proj-w": `${projColW.value}px` },
);
function setProjWidth(w: number): void {
  const clamped = Math.round(Math.min(projWMax.value, Math.max(PROJ_W_MIN, w)));
  projColW.value = clamped;
  measureCols(clamped);
}
function resetProjWidth(): void {
  projColW.value = null;
  void nextTick().then(() => measureCols());
}
let gripDragging = false;
let gripStartX = 0;
let gripStartW = 0;
function onGripDown(e: PointerEvent): void {
  const el = tableScroll.value;
  const th = el?.querySelector<HTMLElement>("th.proj-col");
  if (!th) return;
  gripDragging = true;
  gripStartX = e.clientX;
  gripStartW = th.offsetWidth;
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  e.preventDefault();
}
function onGripMove(e: PointerEvent): void {
  if (!gripDragging) return;
  setProjWidth(gripStartW + e.clientX - gripStartX);
}
function onGripUp(e: PointerEvent): void {
  if (!gripDragging) return;
  gripDragging = false;
  (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
}
function onGripKey(e: KeyboardEvent): void {
  const step = e.key === "ArrowLeft" ? -8 : e.key === "ArrowRight" ? 8 : 0;
  if (!step) return;
  e.preventDefault();
  setProjWidth(projWActual.value + step);
}

/* ---------- 项目列配色：同族同色系，层级递浅 ---------- */
/** 找到项目所属根（沿 parentID 上溯） */
function rootOf(p: ApiProject): ApiProject {
  let cur = p;
  while (cur.parentID && projectById.value.has(cur.parentID)) {
    cur = projectById.value.get(cur.parentID)!;
  }
  return cur;
}
/** 列背景色：根按色板区分；子级同色系、更浅更淡 */
function columnBgColor(p: ApiProject): string {
  const root = rootOf(p);
  const order = roots.value.findIndex((r) => r.id === root.id);
  const hue = FAMILY_HUES[Math.max(0, order) % FAMILY_HUES.length];
  const lvl = p.level;
  if (darkMode.value) {
    // 深色：底色压暗，仅留低亮度色相
    const sat = 70 - lvl * 6;
    const light = 26 - lvl * 4;
    const alpha = Math.max(0.55, 0.9 - lvl * 0.1);
    return `hsla(${hue}, ${sat}%, ${light}%, ${alpha})`;
  }
  const sat = 80 - lvl * 8;
  const light = 90 + lvl * 2;
  const alpha = Math.max(0.28, 0.9 - lvl * 0.12);
  return `hsla(${hue}, ${sat}%, ${light}%, ${alpha})`;
}
/** 可读文字色：同色相、深色（供筛选栏标签等使用） */
function columnTextColor(p: ApiProject): string {
  const root = rootOf(p);
  const order = roots.value.findIndex((r) => r.id === root.id);
  const hue = FAMILY_HUES[Math.max(0, order) % FAMILY_HUES.length];
  if (darkMode.value) return `hsl(${hue}, 65%, 82%)`;
  return `hsl(${hue}, 55%, 30%)`;
}
const canExpand = (p: ApiProject): boolean =>
  hasChildren(p.id) && p.level < MAX_DEPTH;
function toggleExpand(id: string): void {
  const s = new Set(expanded.value);
  if (s.has(id)) s.delete(id);
  else s.add(id);
  expanded.value = s;
}

/** 一键折叠所有项目（清空展开集） */
function collapseAll(): void {
  expanded.value = new Set();
}
/** 一键展开所有项目（展开全部可展示层级且有子级的项目） */
function expandAll(): void {
  const s = new Set<string>();
  for (const p of projects.value) {
    if (hasChildren(p.id) && p.level < MAX_DEPTH) s.add(p.id);
  }
  expanded.value = s;
}

/* ---------- 日志查询（按 (projectID, date) 建索引，避免每格全量扫描） ---------- */
const logIndex = computed(() => buildLogIndex(logs.value));
const cellLogs = (pid: string, d: string): ApiLog[] =>
  logsOf(logIndex.value, pid, d);
const primaryLog = (pid: string, d: string): ApiLog | undefined =>
  primaryOf(logIndex.value, pid, d);
const logCount = computed(() => logs.value.length);
const hasData = computed(() => projects.value.length > 0);

/* ---------- 分类 / 标签 ---------- */
const tagSuggestions = computed<string[]>(() => {
  const s = new Set<string>(DEFAULT_TAGS);
  for (const l of logs.value) for (const t of l.tags) if (t) s.add(t);
  return [...s];
});
/** 单元格 tooltip 用的分类/标签文本 */
const metaText = (l: ApiLog): string => {
  const parts: string[] = [];
  if (l.category) parts.push(`分类:${l.category}`);
  if (l.tags.length) parts.push(`标签:${l.tags.join(",")}`);
  return parts.join(" · ");
};

/* ---------- 与后端交互 ---------- */
let firstLoad = true;
async function load(): Promise<void> {
  const st = await getState();
  projects.value = st.projects;
  logs.value = st.logs;

  // 同步筛选集：新增根默认勾选，已被删除的根移除
  const rids = new Set(
    projects.value.filter((p) => !p.parentID).map((r) => r.id),
  );
  const next = new Set([...selectedRoots.value].filter((id) => rids.has(id)));
  for (const id of rids) next.add(id);
  selectedRoots.value = next;
  if (firstLoad) {
    firstLoad = false;
    // 默认展开所有含子级的项目
    const s = new Set<string>();
    for (const p of projects.value) if (hasChildren(p.id)) s.add(p.id);
    expanded.value = s;
  }
}

/** 随机生成：把示例数据真实写入后端，再从 state 读回渲染 */
async function randomize(): Promise<void> {
  busy.value = true;
  error.value = "";
  try {
    const n = 5 + Math.floor(Math.random() * 4); // 5~8 个项目
    const names = PROJECT_POOL.slice()
      .sort(() => Math.random() - 0.5)
      .slice(0, n);
    const created: ApiProject[] = [];
    for (const name of names) {
      created.push(
        await addProject({
          parentID: null,
          name,
          status: pick(STATUS),
        }),
      );
    }
    // 约半数顶层项目随机挂 1~2 个子项目，验证子树层级/折叠
    const childPool = CHILD_POOL.slice().sort(() => Math.random() - 0.5);
    for (const p of created.slice()) {
      if (Math.random() < 0.5 && childPool.length) {
        const k = 1 + Math.floor(Math.random() * 2); // 1~2 个
        for (let i = 0; i < k && childPool.length; i++) {
          created.push(
            await addProject({
              parentID: p.id,
              name: childPool.pop()!,
            }),
          );
        }
      }
    }
    for (const p of created) {
      for (const d of buildDateRange(-13, 14)) {
        if (Math.random() < 0.32) {
          // 一部分条目随机加起止时间（落在 08:00–18:00，按精度整点对齐）
          let tStart: string | null = null;
          let tEnd: string | null = null;
          if (Math.random() < 0.55) {
            const step = precision.value;
            const lo = toMin(SLOT_START);
            const slots = Math.floor((toMin(SLOT_END) - step - lo) / step);
            const startMin =
              lo + Math.floor(Math.random() * (slots + 1)) * step;
            const dur = pick([step, step * 2, step * 3]);
            tStart = fmt(startMin);
            tEnd = fmt(Math.min(startMin + dur, toMin(SLOT_END)));
          }
          const rUrgent = Math.random() < 0.15;
          const rImportant = Math.random() < 0.3;
          await addLog({
            projectID: p.id,
            date: d,
            summary: pick(SUMMARY_POOL),
            detail: pick(DETAIL_POOL),
            tags: [],
            urgent: rUrgent,
            important: rImportant,
            timeStart: tStart,
            timeEnd: tEnd,
          });
        }
      }
    }
    await load(); // 以服务端为准回读
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    await load();
  } finally {
    busy.value = false;
  }
}

/** 清空：逐个 DELETE 项目（级联清其日志） */
async function clear(): Promise<void> {
  busy.value = true;
  error.value = "";
  try {
    for (const id of projects.value.map((p) => p.id)) {
      await deleteProject(id);
    }
    expanded.value = new Set();
    await load();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    await load();
  } finally {
    busy.value = false;
  }
}

/* ---------- 弹窗与操作 ---------- */
interface ProjectDlg {
  open: boolean;
  mode: "new" | "edit";
  id: string | null;
  name: string;
  parentID: string | null;
  status: TaskStatus;
}
const projectDlg = ref<ProjectDlg>({
  open: false,
  mode: "new",
  id: null,
  name: "",
  parentID: null,
  status: "plan",
});
const projectCandidates = computed(() =>
  projects.value.filter(
    (p) => p.id !== projectDlg.value.id && p.level < MAX_DEPTH,
  ),
);

function openNewProject(parentID: string | null = null): void {
  projectDlg.value = {
    open: true,
    mode: "new",
    id: null,
    name: "",
    parentID,
    status: "plan",
  };
}
function openEditProject(p: ApiProject): void {
  projectDlg.value = {
    open: true,
    mode: "edit",
    id: p.id,
    name: p.name,
    parentID: null,
    status: p.status,
  };
}
function openNewChild(p: ApiProject): void {
  openNewProject(p.id);
}
async function saveProject(): Promise<void> {
  const d = projectDlg.value;
  const name = d.name.trim();
  if (!name) return;
  busy.value = true;
  error.value = "";
  try {
    if (d.mode === "new") {
      await addProject({ parentID: d.parentID, name, status: d.status });
    } else if (d.id) {
      await patchProject(d.id, { name, status: d.status });
    }
    d.open = false;
    await load();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
async function deleteProjectNow(id: string): Promise<void> {
  busy.value = true;
  error.value = "";
  try {
    await deleteProject(id);
    expanded.value = new Set();
    await load();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    await load();
  } finally {
    busy.value = false;
  }
}

interface LogDlg {
  open: boolean;
  project: ApiProject | null;
  date: string;
  log: ApiLog | null;
  summary: string;
  detail: string;
  category: string;
  tags: string[];
  timeStart: string;
  timeEnd: string;
  done: boolean;
  urgent: boolean;
  important: boolean;
}
const logDlg = ref<LogDlg>({
  open: false,
  project: null,
  date: "",
  log: null,
  summary: "",
  detail: "",
  category: "",
  tags: [],
  timeStart: "",
  timeEnd: "",
  done: false,
  urgent: false,
  important: false,
});
function openLogNew(
  p: ApiProject,
  d: string,
  timeStart = "",
  timeEnd = "",
): void {
  multiDlg.value.open = false;
  logDlg.value = {
    open: true,
    project: p,
    date: d,
    log: null,
    summary: "",
    detail: "",
    category: "",
    tags: [],
    timeStart,
    timeEnd,
    done: false,
    urgent: false,
    important: false,
  };
}
function openLogEdit(l: ApiLog): void {
  multiDlg.value.open = false;
  const p = projects.value.find((x) => x.id === l.projectID) ?? null;
  logDlg.value = {
    open: true,
    project: p,
    date: l.date,
    log: l,
    summary: l.summary,
    detail: l.detail,
    category: l.category ?? "",
    tags: [...l.tags],
    timeStart: l.timeStart ?? "",
    timeEnd: l.timeEnd ?? "",
    done: l.done,
    urgent: l.urgent,
    important: l.important,
  };
}
async function saveLog(): Promise<void> {
  const d = logDlg.value;
  if (!d.project) return;
  busy.value = true;
  error.value = "";
  try {
    if (d.log) {
      await patchLog(d.log.id, {
        summary: d.summary,
        detail: d.detail,
        category: String(d.category ?? "").trim() || null,
        tags: d.tags.filter((t) => t.trim()),
        timeStart: d.timeStart || null,
        timeEnd: d.timeEnd || null,
        done: d.done,
        urgent: d.urgent,
        important: d.important,
      });
    } else {
      await addLog({
        projectID: d.project.id,
        date: d.date,
        summary: d.summary,
        detail: d.detail,
        category: String(d.category ?? "").trim() || null,
        tags: d.tags.filter((t) => t.trim()),
        timeStart: d.timeStart || null,
        timeEnd: d.timeEnd || null,
        done: d.done,
        urgent: d.urgent,
        important: d.important,
      });
    }
    d.open = false;
    await load();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
async function deleteLogNow(l: ApiLog): Promise<void> {
  busy.value = true;
  error.value = "";
  try {
    await deleteLog(l.id);
    logDlg.value.open = false;
    multiDlg.value.open = false;
    await load();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    await load();
  } finally {
    busy.value = false;
  }
}

/* 同日多日志列表 */
const multiDlg = ref<{
  open: boolean;
  project: ApiProject | null;
  date: string;
}>({
  open: false,
  project: null,
  date: "",
});
const multiLogs = computed<ApiLog[]>(() => {
  const m = multiDlg.value;
  return m.project ? cellLogs(m.project.id, m.date) : [];
});
function openMulti(p: ApiProject, d: string): void {
  multiDlg.value = { open: true, project: p, date: d };
}

/* ---------- 当日时间轴：点日期列头展开，横向按起止时间定位 ---------- */
/** 当前展开的日期列；null 表示收起 */
const expandedDay = ref<string | null>(null);
/** 时间精度（整点对齐网格，可全局调整） */
const precision = ref(30);
/** 展开的日期（非空字符串），供模板避免 null 判断 */
const openDay = computed((): string => expandedDay.value ?? "");

/* ---------- 深色模式 ---------- */
const theme = useTheme();
const darkMode = ref(
  typeof localStorage !== "undefined" &&
    localStorage.getItem("pt-dark") === "1",
);
function applyDark(v: boolean): void {
  theme.global.name.value = v ? "dark" : "light";
  document.documentElement.classList.toggle("dark", v);
}
applyDark(darkMode.value);
function toggleDark(): void {
  darkMode.value = !darkMode.value;
  try {
    localStorage.setItem("pt-dark", darkMode.value ? "1" : "0");
  } catch {
    /* 隐私模式下忽略 */
  }
  applyDark(darkMode.value);
}
/** 该日该项目的窗口内日志（带完整起止时间） */
const timedEntries = (pid: string, d: string): ApiLog[] =>
  cellLogs(pid, d).filter(inWindow);
/** 该日窗口外的日志（无起止时间或超出 08:00–18:00） */
const dayOther = (d: string): ApiLog[] =>
  dayLogs(logIndex.value, d).filter((l) => !inWindow(l));
const dayAny = (d: string): boolean => dayLogs(logIndex.value, d).length > 0;
const projectName = (id: string): string =>
  projectById.value.get(id)?.name ?? "";
const hourTicks = HOUR_TICKS;
/** 时间条几何 + 四象限左条色 */
const barStyle = (
  l: ApiLog,
  pid: string,
  d: string,
): Record<string, string> => ({
  ...barGeometry(l, timedEntries(pid, d), precision.value),
  borderLeft: `4px solid ${quadrantColor(l)}`,
});
/** 点击轨道空白：按 X 换算时刻并吸附到精度网格，弹新增（带起止时间） */
function onTrackClick(ev: MouseEvent, p: ApiProject, d: string): void {
  const el = ev.currentTarget as HTMLElement;
  const rect = el.getBoundingClientRect();
  if (!rect.width) return;
  const ratio = (ev.clientX - rect.left) / rect.width;
  const snapped = snapMinutes(ratio, precision.value);
  openLogNew(p, d, fmt(snapped), fmt(snapped + precision.value));
}
function toggleDay(d: string): void {
  expandedDay.value = expandedDay.value === d ? null : d;
}

/** 点击单元格：空格直接新增；多条开列表；单条直接编辑 */
function openCell(p: ApiProject, d: string): void {
  const ls = cellLogs(p.id, d);
  if (!ls.length) {
    openLogNew(p, d);
    return;
  }
  if (ls.length > 1) openMulti(p, d);
  else openLogEdit(ls[0]);
}

/* 通用确认框 */
const confirmDlg = ref<{
  open: boolean;
  text: string;
  onYes: (() => void) | null;
}>({
  open: false,
  text: "",
  onYes: null,
});
function askDeleteProject(p: ApiProject): void {
  confirmDlg.value = {
    open: true,
    text: `删除「${p.name}」及其全部子项目与日志？此操作不可恢复。`,
    onYes: () => void deleteProjectNow(p.id),
  };
}
function askDeleteLog(l: ApiLog): void {
  confirmDlg.value = {
    open: true,
    text: `删除日志「${l.summary}」（${l.date}）？`,
    onYes: () => void deleteLogNow(l),
  };
}
/** 清空是批量销毁，必须先确认 */
function askClear(): void {
  confirmDlg.value = {
    open: true,
    text: `清空全部 ${projects.value.length} 个项目及其所有日志？此操作不可恢复。`,
    onYes: () => void clear(),
  };
}
function confirmYes(): void {
  const fn = confirmDlg.value.onYes;
  confirmDlg.value.open = false;
  logDlg.value.open = false;
  if (fn) fn();
}

onMounted(() => {
  load().catch((e: unknown) => {
    error.value = e instanceof Error ? e.message : String(e);
  });
});
</script>

<template>
  <v-app class="app">
    <!-- 标题栏 -->
    <v-app-bar flat elevation="0" color="surface" border="b">
      <div class="brand">
        <v-icon start color="primary">mdi-calendar-month</v-icon>
        <span class="brand-name">项目时间表</span>
        <span class="brand-sub">Project Tracker</span>
      </div>
      <template #append>
        <div class="actions">
          <v-chip
            v-if="hasData"
            variant="outlined"
            size="small"
            color="secondary"
            class="stat-chip"
          >
            {{ projects.length }} 个项目 · {{ logCount }} 条记录
          </v-chip>
          <v-select
            :model-value="jumpDays"
            :items="JUMP_ITEMS"
            label="跳转"
            density="compact"
            hide-details
            class="future-select"
            @update:model-value="onJump"
          />
          <v-select
            v-model="precision"
            :items="[10, 15, 30]"
            label="时间粒度"
            density="compact"
            hide-details
            class="future-select"
          />
          <v-btn
            icon
            size="small"
            variant="text"
            :title="darkMode ? '切换到浅色模式' : '切换到深色模式'"
            @click="toggleDark"
          >
            <v-icon>
              {{ darkMode ? "mdi-white-balance-sunny" : "mdi-weather-night" }}
            </v-icon>
          </v-btn>
          <v-btn
            icon
            size="small"
            variant="text"
            title="一键折叠所有项目"
            :disabled="busy"
            @click="collapseAll"
          >
            <v-icon>mdi-arrow-collapse-all</v-icon>
          </v-btn>
          <v-btn
            icon
            size="small"
            variant="text"
            title="一键展开所有项目"
            :disabled="busy"
            @click="expandAll"
          >
            <v-icon>mdi-arrow-expand-all</v-icon>
          </v-btn>
          <v-divider v-if="isDev" vertical class="mx-2" />

          <div v-if="isDev" class="test-group">
            <span class="test-label">测试</span>
            <v-btn
              color="error"
              variant="tonal"
              :disabled="busy || !hasData"
              prepend-icon="mdi-delete-outline"
              @click="askClear"
            >
              清空
            </v-btn>
            <v-btn
              color="primary"
              :disabled="busy"
              prepend-icon="mdi-dice-5"
              @click="randomize"
            >
              随机生成数据
            </v-btn>
          </div>
        </div>
      </template>
    </v-app-bar>

    <v-progress-linear v-if="busy" indeterminate color="primary" height="2" />

    <!-- 内容区 -->
    <v-main>
      <v-container fluid class="content">
        <!-- 错误提示 -->
        <v-alert
          v-if="error"
          type="error"
          variant="tonal"
          closable
          class="err"
          @click:close="error = ''"
        >
          {{ error }}
        </v-alert>

        <!-- 空状态 -->
        <v-card v-if="!hasData && !busy" class="empty">
          <v-icon size="52" color="secondary">
            mdi-calendar-blank-outline
          </v-icon>
          <div class="empty-title">还没有数据</div>
          <div class="empty-sub">新建第一个项目开始记录</div>
          <v-btn
            class="empty-action"
            variant="outlined"
            prepend-icon="mdi-plus"
            :disabled="busy"
            @click="openNewProject(null)"
          >
            新建项目
          </v-btn>
        </v-card>

        <template v-else>
          <!-- 项目筛选栏：勾选要在表格中渲染的项目 -->
          <v-card v-if="roots.length" class="filter-bar">
            <span class="filter-title">显示：</span>
            <v-checkbox
              v-for="r in roots"
              :key="r.id"
              :model-value="selectedRoots.has(r.id)"
              density="compact"
              hide-details
              class="filter-check"
              @update:model-value="toggleRoot(r.id, !!$event)"
            >
              <template #label>
                <span
                  class="filter-label"
                  :style="{
                    color: columnTextColor(r),
                    fontWeight: 600,
                  }"
                >
                  {{ r.name }}
                </span>
              </template>
            </v-checkbox>
          </v-card>

          <!-- 项目 × 日期表格（行＝项目，列＝日期） -->
          <v-card v-if="visibleProjects.length === 0" class="empty">
            <v-icon size="52" color="secondary">
              mdi-filter-off-outline
            </v-icon>
            <div class="empty-title">未勾选项目</div>
            <div class="empty-sub">在上方勾选要显示的项目</div>
          </v-card>
          <v-card v-else class="table-card">
            <div ref="tableScroll" class="table-scroll">
              <table class="gantt" :style="projWVar">
                <thead>
                  <tr>
                    <th class="proj-col" scope="col">
                      <div
                        class="proj-th-add"
                        role="button"
                        tabindex="0"
                        aria-label="新建项目"
                        title="新建项目"
                        @click="openNewProject(null)"
                        @keydown.enter.prevent="openNewProject(null)"
                        @keydown.space.prevent="openNewProject(null)"
                      >
                        <span>项目</span>
                        <v-icon size="16" class="proj-th-plus">
                          mdi-plus
                        </v-icon>
                      </div>
                      <span
                        class="col-grip"
                        role="separator"
                        aria-orientation="vertical"
                        tabindex="0"
                        :aria-valuenow="projWActual"
                        :aria-valuemin="PROJ_W_MIN"
                        :aria-valuemax="projWMax"
                        aria-label="调整项目列宽度"
                        title="拖动调整列宽，双击复位（左右方向键微调）"
                        @pointerdown="onGripDown"
                        @pointermove="onGripMove"
                        @pointerup="onGripUp"
                        @pointercancel="onGripUp"
                        @keydown="onGripKey"
                        @dblclick="resetProjWidth"
                      />
                    </th>
                    <th
                      v-for="d in dates"
                      :key="d"
                      class="date-th"
                      scope="col"
                      :class="{
                        'col-today': isToday(d),
                        'col-weekend': isWeekend(d),
                        'col-open': expandedDay === d,
                      }"
                    >
                      <div
                        class="date-head"
                        role="button"
                        tabindex="0"
                        :aria-label="`${d}，展开当日时间轴`"
                        :aria-pressed="expandedDay === d"
                        title="展开当日时间轴"
                        @click="toggleDay(d)"
                        @keydown.enter.prevent="toggleDay(d)"
                        @keydown.space.prevent="toggleDay(d)"
                      >
                        <span class="date-md">
                          {{ shortDate(d) }}
                        </span>
                        <span class="date-wd">
                          {{ weekdayOf(d) }}
                        </span>
                        <span v-if="isToday(d)" class="today-tag"> 今天 </span>
                      </div>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                    v-for="p in visibleProjects"
                    :key="p.id"
                    class="proj-row"
                    :class="{ 'row-child': p.level > 0 }"
                  >
                    <td
                      class="proj-col"
                      :style="{
                        borderLeftColor: columnTextColor(p),
                      }"
                    >
                      <div
                        class="proj-head"
                        :style="{
                          paddingLeft: p.level * 14 + 'px',
                        }"
                      >
                        <v-btn
                          v-if="canExpand(p)"
                          icon
                          size="x-small"
                          variant="plain"
                          class="caret"
                          @click.stop="toggleExpand(p.id)"
                        >
                          <v-icon>
                            {{
                              expanded.has(p.id)
                                ? "mdi-chevron-down"
                                : "mdi-chevron-right"
                            }}
                          </v-icon>
                        </v-btn>
                        <span
                          :class="[
                            'proj-name',
                            { 'proj-name-toggle': canExpand(p) },
                          ]"
                          :role="canExpand(p) ? 'button' : undefined"
                          :tabindex="canExpand(p) ? 0 : undefined"
                          :aria-expanded="
                            canExpand(p) ? expanded.has(p.id) : undefined
                          "
                          :aria-label="
                            canExpand(p)
                              ? `展开或折叠 ${p.name} 的子项目`
                              : undefined
                          "
                          :title="p.name"
                          @click="canExpand(p) && toggleExpand(p.id)"
                          @keydown.enter.prevent="
                            canExpand(p) && toggleExpand(p.id)
                          "
                          @keydown.space.prevent="
                            canExpand(p) && toggleExpand(p.id)
                          "
                        >
                          {{ p.name }}
                        </span>
                        <v-chip
                          size="x-small"
                          :class="['badge', `st-${p.status}`]"
                        >
                          {{ STATUS_NAME[p.status] }}
                        </v-chip>
                        <v-menu location="bottom">
                          <template #activator="{ props }">
                            <v-btn
                              v-bind="props"
                              icon
                              size="x-small"
                              variant="plain"
                              class="proj-more"
                            >
                              <v-icon> mdi-dots-horizontal </v-icon>
                            </v-btn>
                          </template>
                          <v-list density="compact">
                            <v-list-item
                              prepend-icon="mdi-folder-plus"
                              @click="openNewChild(p)"
                            >
                              新建子项目
                            </v-list-item>
                            <v-list-item
                              prepend-icon="mdi-pencil"
                              @click="openEditProject(p)"
                            >
                              编辑
                            </v-list-item>
                            <v-list-item
                              prepend-icon="mdi-delete"
                              class="danger-item"
                              @click="askDeleteProject(p)"
                            >
                              删除
                            </v-list-item>
                          </v-list>
                        </v-menu>
                      </div>
                    </td>
                    <td
                      v-for="d in dates"
                      :key="d"
                      class="cell"
                      :class="{
                        'cell-empty': !primaryLog(p.id, d),
                        'col-today': isToday(d),
                        'col-weekend': isWeekend(d),
                      }"
                      :style="{
                        backgroundColor: columnBgColor(p),
                      }"
                      role="button"
                      tabindex="0"
                      :aria-label="`${p.name} ${d} 的日志`"
                      @click="openCell(p, d)"
                      @keydown.enter.prevent="openCell(p, d)"
                      @keydown.space.prevent="openCell(p, d)"
                    >
                      <template v-if="primaryLog(p.id, d)">
                        <div
                          class="log"
                          :title="`${primaryLog(p.id, d)!.summary}${metaText(primaryLog(p.id, d)!) ? '\n' + metaText(primaryLog(p.id, d)!) : ''}`"
                        >
                          <div class="log-flags">
                            <v-icon
                              v-if="
                                primaryLog(p.id, d)!.urgent &&
                                primaryLog(p.id, d)!.important
                              "
                              size="x-small"
                              :color="QUADRANT.both"
                              title="紧急且重要"
                            >
                              mdi-exclamation-thick
                            </v-icon>
                            <v-icon
                              v-else-if="primaryLog(p.id, d)!.urgent"
                              size="x-small"
                              :color="QUADRANT.urgent"
                            >
                              mdi-lightning-bolt
                            </v-icon>
                            <v-icon
                              v-else-if="primaryLog(p.id, d)!.important"
                              size="x-small"
                              :color="QUADRANT.important"
                            >
                              mdi-star
                            </v-icon>
                            <span
                              v-if="primaryLog(p.id, d)!.timeStart"
                              class="cell-time"
                            >
                              {{ primaryLog(p.id, d)!.timeStart }}
                            </span>
                          </div>
                          <span
                            class="summary"
                            :class="{
                              'line-done': primaryLog(p.id, d)!.done,
                            }"
                          >
                            {{ primaryLog(p.id, d)!.summary }}
                          </span>
                          <span
                            v-if="cellLogs(p.id, d).length > 1"
                            class="multi-tag"
                          >
                            +{{ cellLogs(p.id, d).length - 1 }}
                          </span>
                          <span
                            class="inline-add"
                            role="button"
                            tabindex="0"
                            aria-label="添加该日条目"
                            title="添加该日条目"
                            @click.stop="openLogNew(p, d)"
                            @keydown.enter.prevent.stop="openLogNew(p, d)"
                          >
                            ＋
                          </span>
                        </div>
                      </template>
                      <span v-else class="plus"> ＋ </span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <!-- 日期导航：外侧翻页（整屏），内侧平移 STEP 天 -->
            <div class="table-nav">
              <div class="nav-side">
                <v-btn
                  icon
                  size="small"
                  variant="text"
                  :aria-label="`上一页（${colsVisible} 天）`"
                  :title="`上一页（${colsVisible} 天）`"
                  @click="shift(-colsVisible)"
                >
                  <v-icon>mdi-chevron-double-left</v-icon>
                </v-btn>
                <v-btn
                  icon
                  size="small"
                  variant="text"
                  :aria-label="`向前 ${STEP} 天`"
                  :title="`向前 ${STEP} 天`"
                  @click="shift(-STEP)"
                >
                  <v-icon>mdi-chevron-left</v-icon>
                </v-btn>
              </div>
              <span class="range-label">{{ rangeLabel }}</span>
              <div class="nav-side">
                <v-btn
                  icon
                  size="small"
                  variant="text"
                  :aria-label="`向后 ${STEP} 天`"
                  :title="`向后 ${STEP} 天`"
                  @click="shift(STEP)"
                >
                  <v-icon>mdi-chevron-right</v-icon>
                </v-btn>
                <v-btn
                  icon
                  size="small"
                  variant="text"
                  :aria-label="`下一页（${colsVisible} 天）`"
                  :title="`下一页（${colsVisible} 天）`"
                  @click="shift(colsVisible)"
                >
                  <v-icon>mdi-chevron-double-right</v-icon>
                </v-btn>
              </div>
            </div>

            <!-- 当日时间轴（点日期列头展开） -->
            <div v-if="openDay" class="timeline">
              <div class="tl-head">
                <span class="tl-title"> {{ openDay }} 当日时间轴 </span>
                <span class="tl-hint">
                  08:00–18:00 · 粒度
                  {{ precision }} 分钟 · 点轨道空白新增
                </span>
                <v-btn
                  icon
                  size="small"
                  variant="text"
                  title="收起"
                  @click="toggleDay(openDay)"
                >
                  <v-icon>mdi-close</v-icon>
                </v-btn>
              </div>
              <div class="tl-axis">
                <span class="tl-axis-label">项目</span>
                <div class="tl-axis-track">
                  <span
                    v-for="t in hourTicks"
                    :key="t.min"
                    class="tl-tick"
                    :style="{
                      left: timePct(t.min) + '%',
                    }"
                  >
                    {{ t.label }}
                  </span>
                </div>
              </div>
              <div
                v-for="p in visibleProjects"
                :key="'tl-' + p.id"
                class="tl-row"
              >
                <span
                  class="tl-proj"
                  :class="{ 'tl-proj-child': p.level > 0 }"
                  :style="{
                    color: columnTextColor(p),
                  }"
                  :title="p.name"
                >
                  {{ p.name }}
                </span>
                <div
                  class="tl-track"
                  role="button"
                  tabindex="0"
                  :aria-label="`${p.name} 当日轨道，回车新增条目`"
                  @click="onTrackClick($event, p, openDay)"
                  @keydown.enter.prevent="openLogNew(p, openDay)"
                >
                  <div
                    v-for="t in hourTicks"
                    :key="'g-' + t.min"
                    class="tl-grid"
                    :class="{ 'tl-grid-hour': t.label }"
                    :style="{
                      left: timePct(t.min) + '%',
                    }"
                  />
                  <div
                    v-for="l in timedEntries(p.id, openDay)"
                    :key="l.id"
                    class="tl-bar"
                    :style="barStyle(l, p.id, openDay)"
                    :title="`${l.timeStart}–${l.timeEnd} ${l.summary}`"
                    role="button"
                    tabindex="0"
                    :aria-label="`${l.timeStart} 至 ${l.timeEnd}，${l.summary}`"
                    @click.stop="openLogEdit(l)"
                    @keydown.enter.prevent.stop="openLogEdit(l)"
                  >
                    <v-icon
                      v-if="l.urgent && l.important"
                      size="x-small"
                      :color="QUADRANT.both"
                    >
                      mdi-exclamation-thick
                    </v-icon>
                    <v-icon
                      v-else-if="l.urgent"
                      size="x-small"
                      :color="QUADRANT.urgent"
                    >
                      mdi-lightning-bolt
                    </v-icon>
                    <v-icon
                      v-else-if="l.important"
                      size="x-small"
                      :color="QUADRANT.important"
                    >
                      mdi-star
                    </v-icon>
                    <span class="tl-time">
                      {{ l.timeStart }}–{{ l.timeEnd }}
                    </span>
                    <span class="tl-summary">
                      {{ l.summary }}
                    </span>
                  </div>
                </div>
              </div>
              <div v-if="dayOther(openDay).length" class="tl-other">
                <div class="tl-other-title">其他 · 窗口外或无起止时间</div>
                <div
                  v-for="l in dayOther(openDay)"
                  :key="l.id"
                  class="tl-other-item"
                  role="button"
                  tabindex="0"
                  :aria-label="`编辑 ${l.summary}`"
                  @click="openLogEdit(l)"
                  @keydown.enter.prevent="openLogEdit(l)"
                >
                  <span class="tl-other-proj">
                    {{ projectName(l.projectID) }}
                  </span>
                  <span v-if="l.timeStart" class="tl-time">
                    {{ l.timeStart }}
                    <template v-if="l.timeEnd"> –{{ l.timeEnd }} </template>
                  </span>
                  <span class="tl-other-summary">
                    {{ l.summary }}
                  </span>
                </div>
              </div>
              <div v-if="!dayAny(openDay)" class="tl-none">
                当日无安排 · 点上方轨道空白新增
              </div>
            </div>
          </v-card>
        </template>
      </v-container>
    </v-main>

    <!-- 项目：新建 / 编辑 -->
    <v-dialog v-model="projectDlg.open" max-width="420" persistent>
      <v-card>
        <v-card-title>
          {{ projectDlg.mode === "new" ? "新建项目" : "编辑项目" }}
        </v-card-title>
        <v-card-text>
          <v-text-field
            v-model="projectDlg.name"
            label="项目名称"
            density="compact"
          />
          <v-select
            v-model="projectDlg.status"
            :items="STATUS_ITEMS"
            label="状态"
            density="compact"
          />
          <v-select
            v-if="projectDlg.mode === 'new'"
            v-model="projectDlg.parentID"
            :items="projectCandidates"
            item-title="name"
            item-value="id"
            label="父项目（可选，留空为根级）"
            density="compact"
            clearable
          />
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="projectDlg.open = false"> 取消 </v-btn>
          <v-btn
            color="primary"
            :disabled="busy || !projectDlg.name.trim()"
            @click="saveProject"
          >
            保存
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- 日志：新增 / 编辑 -->
    <v-dialog v-model="logDlg.open" max-width="460" persistent>
      <v-card v-if="logDlg.project">
        <v-card-title>
          {{ logDlg.log ? "编辑日志" : "新增日志" }}
          · {{ logDlg.project.name }} · {{ logDlg.date }}
        </v-card-title>
        <v-card-text>
          <div class="time-row">
            <v-text-field
              v-model="logDlg.timeStart"
              label="开始时间"
              type="time"
              :step="precision"
              density="compact"
              hide-details
            />
            <v-text-field
              v-model="logDlg.timeEnd"
              label="结束时间"
              type="time"
              :step="precision"
              density="compact"
              hide-details
            />
            <v-checkbox
              v-model="logDlg.done"
              label="已完成"
              density="compact"
              hide-details
              class="done-check"
            />
          </div>
          <div class="flag-row">
            <v-checkbox
              v-model="logDlg.urgent"
              label="紧急"
              density="compact"
              hide-details
              :color="QUADRANT.urgent"
            />
            <v-checkbox
              v-model="logDlg.important"
              label="重要"
              density="compact"
              hide-details
              :color="QUADRANT.important"
            />
          </div>
          <v-combobox
            v-model="logDlg.category"
            :items="CATEGORY_POOL"
            label="分类（单选，可自定义）"
            density="compact"
            clearable
          />
          <v-combobox
            v-model="logDlg.tags"
            :items="tagSuggestions"
            label="标签（多选，回车添加）"
            density="compact"
            multiple
            small-chips
            clearable
          />
          <v-text-field
            v-model="logDlg.summary"
            label="摘要"
            density="compact"
          />
          <v-textarea
            v-model="logDlg.detail"
            label="详情"
            density="compact"
            rows="2"
          />
        </v-card-text>
        <v-card-actions>
          <v-btn
            v-if="logDlg.log"
            color="error"
            variant="text"
            @click="askDeleteLog(logDlg.log)"
          >
            删除
          </v-btn>
          <v-spacer />
          <v-btn variant="text" @click="logDlg.open = false"> 取消 </v-btn>
          <v-btn color="primary" :disabled="busy" @click="saveLog">
            保存
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- 同日多日志列表 -->
    <v-dialog v-model="multiDlg.open" max-width="500">
      <v-card v-if="multiDlg.project">
        <v-card-title class="multi-title">
          {{ multiDlg.project.name }} · {{ multiDlg.date }}（{{
            multiLogs.length
          }}
          条）
        </v-card-title>
        <v-card-text>
          <v-list density="compact" class="multi-list">
            <v-list-item v-for="l in multiLogs" :key="l.id" class="multi-item">
              <v-list-item-title :class="{ 'line-done': l.done }">
                <v-icon
                  v-if="l.urgent && l.important"
                  size="x-small"
                  :color="QUADRANT.both"
                  title="紧急且重要"
                >
                  mdi-exclamation-thick
                </v-icon>
                <v-icon
                  v-else-if="l.urgent"
                  size="x-small"
                  :color="QUADRANT.urgent"
                >
                  mdi-lightning-bolt
                </v-icon>
                <v-icon
                  v-else-if="l.important"
                  size="x-small"
                  :color="QUADRANT.important"
                >
                  mdi-star
                </v-icon>
                <template v-if="l.timeStart">
                  <span class="cell-time">
                    {{ l.timeStart }}
                    {{ l.timeEnd ? `–${l.timeEnd}` : "" }}
                  </span>
                </template>
                {{ l.summary }}
              </v-list-item-title>
              <v-list-item-subtitle>
                {{ l.detail }}
              </v-list-item-subtitle>

              <div v-if="l.category || l.tags.length" class="log-meta">
                <v-chip
                  v-if="l.category"
                  size="x-small"
                  variant="flat"
                  color="primary"
                  class="meta-chip"
                >
                  {{ l.category }}
                </v-chip>
                <v-chip
                  v-for="t in l.tags"
                  :key="t"
                  size="x-small"
                  variant="outlined"
                  class="meta-chip"
                >
                  #{{ t }}
                </v-chip>
              </div>
              <template #append>
                <v-btn
                  icon
                  size="x-small"
                  variant="text"
                  @click="openLogEdit(l)"
                >
                  <v-icon>mdi-pencil</v-icon>
                </v-btn>
                <v-btn
                  icon
                  size="x-small"
                  variant="text"
                  @click="askDeleteLog(l)"
                >
                  <v-icon>mdi-delete</v-icon>
                </v-btn>
              </template>
            </v-list-item>
          </v-list>
        </v-card-text>
        <v-card-actions>
          <v-btn
            variant="tonal"
            @click="openLogNew(multiDlg.project, multiDlg.date)"
          >
            新增一条
          </v-btn>
          <v-spacer />
          <v-btn variant="text" @click="multiDlg.open = false"> 关闭 </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- 删除确认 -->
    <v-dialog v-model="confirmDlg.open" max-width="380" persistent>
      <v-card>
        <v-card-text class="confirm-text">
          {{ confirmDlg.text }}
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="confirmDlg.open = false"> 取消 </v-btn>
          <v-btn color="error" variant="tonal" @click="confirmYes">
            删除
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </v-app>
</template>

<style scoped>
.app {
  background: var(--pt-slate-100);
}

/* ---------- 标题栏 ---------- */
.test-group {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 2px 10px;
  background: var(--pt-slate-100);
  border-radius: 8px;
}
.test-label {
  font-size: 12px;
  color: var(--pt-slate-400);
  white-space: nowrap;
}
.brand {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 4px;
}
.brand-name {
  font-size: 18px;
  font-weight: 700;
  color: var(--pt-slate-900);
  letter-spacing: 0.5px;
}
.brand-sub {
  font-size: 13px;
  color: var(--pt-slate-400);
}
.actions {
  display: flex;
  align-items: center;
  gap: 10px;
  padding-right: 8px;
}
.stat-chip {
  white-space: nowrap;
}

/* ---------- 内容区 ---------- */
.content {
  padding: 24px;
}
.err {
  margin-bottom: 16px;
}
/* 项目筛选栏 */
.filter-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0 16px;
  padding: 8px 16px;
  margin-bottom: 16px;
}
.filter-title {
  font-size: 14px;
  color: var(--pt-slate-500);
}
.filter-check {
  margin: 0;
}
.table-nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 2px 6px;
  border-top: 1px solid var(--pt-slate-200);
  background: var(--pt-slate-50);
}
.nav-side {
  display: flex;
  align-items: center;
  gap: 2px;
}
.future-select {
  flex: 0 0 auto;
  width: 112px;
}
.range-label {
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  color: var(--pt-slate-600);
  white-space: nowrap;
}
.filter-label {
  font-size: 14px;
}
.empty {
  margin: 12vh auto 0;
  max-width: 440px;
  padding: 48px 24px;
  text-align: center;
  color: var(--pt-slate-500);
}
.empty-action {
  margin-top: 16px;
}
.empty-title {
  font-size: 17px;
  font-weight: 600;
  color: var(--pt-slate-700);
  margin: 12px 0 4px;
}
.empty-sub {
  font-size: 14px;
  margin: 0;
}

/* ---------- 表格（行＝项目，列＝日期） ---------- */
.table-card {
  overflow: hidden;
}
.table-scroll {
  /* 最小列宽：JS 按它算可见列数，列宽再拉伸填满窗格 */
  --col-min: 96px;
  overflow-x: hidden;
  overflow-y: auto;
  max-height: calc(100vh - 280px);
}
table.gantt {
  border-collapse: separate;
  border-spacing: 0;
  width: 100%;
  table-layout: fixed;
  font-size: 13px;
}
thead th {
  position: sticky;
  top: 0;
  z-index: 6;
  background: var(--pt-slate-50);
  color: var(--pt-slate-600);
  font-weight: 600;
  text-align: center;
  padding: 4px 2px;
  border-bottom: 1px solid var(--pt-slate-300);
  border-right: 1px solid var(--pt-slate-200);
  white-space: nowrap;
}
thead th.proj-col {
  left: 0;
  z-index: 8;
  text-align: left;
  padding-left: 12px;
}
tbody td {
  padding: 4px 6px;
  border-bottom: 1px solid var(--pt-slate-200);
  border-right: 1px solid var(--pt-slate-200);
  vertical-align: middle;
}
tbody tr:hover td {
  box-shadow: inset 0 0 0 999px rgba(255, 255, 255, 0.18);
}
/* 首列：冻结在左侧 */
.proj-col {
  position: sticky;
  left: 0;
  z-index: 5;
  width: var(--proj-w, 190px);
  min-width: var(--proj-w, 190px);
  max-width: var(--proj-w, 190px);
  box-sizing: border-box;
  background: var(--pt-slate-50);
  border-left: 4px solid transparent;
  border-right: 1px solid var(--pt-slate-300) !important;
}
.col-grip {
  position: absolute;
  top: 0;
  right: 0;
  width: 7px;
  height: 100%;
  cursor: col-resize;
  touch-action: none;
  user-select: none;
  z-index: 9;
}
.col-grip:hover,
.col-grip:focus-visible {
  background: var(--pt-blue-600);
  opacity: 0.35;
  outline: none;
}
tr.row-child .proj-col {
  background: var(--pt-slate-100);
}
/* 日期列：宽度由 table-layout: fixed 均分剩余空间 */
.date-th {
  padding: 0;
}
.proj-th-add {
  display: flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
}
.proj-th-add:hover {
  color: var(--pt-blue-700);
}
.proj-th-plus {
  opacity: 0.5;
}
.proj-th-add:hover .proj-th-plus {
  opacity: 1;
}
.date-head {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0;
  padding: 4px 2px;
  cursor: pointer;
  line-height: 1.2;
}
.date-head:hover {
  background: rgba(37, 99, 235, 0.08);
}
.date-md {
  font-size: 12px;
  font-weight: 700;
  color: var(--pt-slate-700);
}
.date-wd {
  font-size: 11px;
  color: var(--pt-slate-400);
}
.today-tag {
  margin-top: 1px;
  padding: 0 4px;
  border-radius: 4px;
  background: var(--pt-blue-600);
  color: var(--pt-white);
  font-size: 10px;
  line-height: 14px;
}
/* 今天 / 周末 / 已展开列 */
th.col-today {
  background: var(--pt-blue-50);
}
th.col-weekend {
  background: var(--pt-weekend);
}
th.date-th.col-open {
  box-shadow: inset 0 -2px 0 var(--pt-blue-600);
}
td.col-today {
  box-shadow: inset 0 0 0 999px rgba(37, 99, 235, 0.05);
}
td.col-weekend {
  box-shadow: inset 0 0 0 999px rgba(120, 113, 108, 0.05);
}

/* ---------- 项目列（首列冻结） ---------- */
.proj-head {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.caret {
  flex: 0 0 auto;
  margin: 0 -6px;
}
.proj-name {
  color: var(--pt-slate-700);
  font-weight: 600;
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.proj-name-toggle {
  cursor: pointer;
}
.proj-name-toggle:hover {
  color: var(--pt-blue-700);
}
.proj-more {
  flex: 0 0 auto;
  margin-left: auto;
  opacity: 0.4;
}
.proj-head:hover .proj-more {
  opacity: 1;
}
.danger-item {
  color: var(--pt-red-600);
}
.badge {
  flex: 0 0 auto;
  font-size: 11px;
}

/* ---------- 单元格 ---------- */
td.cell {
  position: relative;
  cursor: pointer;
  vertical-align: top;
  padding: 4px 5px;
  min-height: 46px;
}
td.cell-empty {
  color: var(--pt-slate-300);
  text-align: center;
  cursor: pointer;
  transition: background 0.15s;
}
td.cell-empty:hover {
  outline: 1px dashed var(--pt-slate-400);
  outline-offset: -3px;
}
.cell .log {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.log-flags {
  display: flex;
  align-items: center;
  gap: 2px;
  min-height: 14px;
}
.log-flags .v-icon {
  font-size: 14px !important;
  width: 14px;
  height: 14px;
}
.cell .summary {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  color: var(--pt-slate-700);
  font-size: 12px;
  line-height: 1.25;
  word-break: break-all;
  padding-right: 12px;
}
.cell .multi-tag {
  position: absolute;
  right: 3px;
  bottom: 2px;
  font-size: 10px;
  color: var(--pt-slate-500);
  background: rgba(255, 255, 255, 0.8);
  border-radius: 3px;
  padding: 0 3px;
}
.cell .inline-add {
  position: absolute;
  top: 1px;
  right: 3px;
  color: var(--pt-blue-600);
  font-size: 13px;
  line-height: 1;
  opacity: 0;
  transition: opacity 0.15s;
}
.cell:hover .inline-add {
  opacity: 1;
}
.plus {
  color: var(--pt-blue-600);
  font-size: 14px;
  opacity: 0;
  transition: opacity 0.15s;
}
td.cell-empty:hover .plus {
  opacity: 1;
}

/* 状态徽章配色（覆盖 v-chip 默认色） */
.badge.st-plan {
  background: var(--pt-slate-100);
  color: var(--pt-slate-600);
}
.badge.st-progress {
  background: var(--pt-blue-100);
  color: var(--pt-blue-700);
}
.badge.st-failed {
  background: var(--pt-red-100);
  color: var(--pt-red-700);
}
.badge.st-done {
  background: var(--pt-green-100);
  color: var(--pt-green-600);
}
.badge.st-delay {
  background: var(--pt-amber-100);
  color: var(--pt-amber-700);
}
/* ---------- 弹窗 ---------- */
.multi-title {
  font-size: 16px;
}
.multi-list {
  max-height: 320px;
  overflow-y: auto;
}
.log-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 2px;
}
.meta-chip {
  height: 20px;
  font-size: 12px;
}
.multi-item :deep(.v-list-item__prepend) {
  margin-right: 12px;
}
.confirm-text {
  font-size: 15px;
  color: var(--pt-slate-700);
}

/* ---------- 当日时间轴（表格下方，横轴 08:00–18:00） ---------- */
.timeline {
  border-top: 2px solid var(--pt-slate-300);
  padding: 10px 14px 14px;
  background: var(--pt-slate-50);
}
.tl-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 6px;
}
.tl-title {
  font-size: 14px;
  font-weight: 700;
  color: var(--pt-slate-700);
}
.tl-hint {
  font-size: 12px;
  color: var(--pt-slate-400);
}
.tl-axis {
  display: flex;
  align-items: flex-end;
  height: 18px;
}
.tl-axis-label {
  width: 160px;
  min-width: 160px;
  font-size: 11px;
  color: var(--pt-slate-400);
}
.tl-axis-track {
  position: relative;
  flex: 1;
  height: 18px;
  border-bottom: 1px solid var(--pt-slate-300);
}
.tl-tick {
  position: absolute;
  bottom: 1px;
  transform: translateX(-50%);
  font-size: 10px;
  color: var(--pt-slate-500);
  white-space: nowrap;
}
.tl-axis-track .tl-tick:first-child {
  transform: none;
}
.tl-axis-track .tl-tick:last-child {
  transform: translateX(-100%);
}
.tl-row {
  display: flex;
  align-items: stretch;
  min-height: 34px;
  border-bottom: 1px solid var(--pt-slate-200);
}
.tl-proj {
  width: 160px;
  min-width: 160px;
  padding: 8px 8px 8px 0;
  font-size: 12px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tl-proj-child {
  padding-left: 12px;
  font-weight: 500;
}
.tl-track {
  position: relative;
  flex: 1;
  min-height: 34px;
  cursor: pointer;
}
.tl-grid {
  position: absolute;
  top: 0;
  bottom: 0;
  border-left: 1px solid rgba(203, 213, 225, 0.5);
  pointer-events: none;
}
.tl-grid-hour {
  border-left-color: rgba(148, 163, 184, 0.7);
}
.tl-bar {
  position: absolute;
  display: flex;
  align-items: center;
  gap: 3px;
  padding: 0 5px;
  border-radius: 3px;
  background: rgba(255, 255, 255, 0.94);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.15);
  font-size: 11px;
  color: var(--pt-slate-700);
  overflow: hidden;
  white-space: nowrap;
  cursor: pointer;
  box-sizing: border-box;
}
.tl-bar:hover {
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.25);
}
.tl-bar .v-icon {
  font-size: 12px !important;
  width: 12px;
  height: 12px;
  flex: 0 0 auto;
}
.tl-time {
  color: var(--pt-slate-500);
  flex: 0 0 auto;
}
.tl-summary {
  overflow: hidden;
  text-overflow: ellipsis;
}
.tl-other {
  margin-top: 8px;
  padding-top: 6px;
  border-top: 1px dashed var(--pt-slate-300);
}
.tl-other-title {
  font-size: 11px;
  color: var(--pt-slate-400);
  margin-bottom: 2px;
}
.tl-other-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 2px 4px;
  border-radius: 3px;
  font-size: 12px;
  color: var(--pt-slate-700);
  cursor: pointer;
}
.tl-other-item:hover {
  background: rgba(255, 255, 255, 0.9);
}
.tl-other-proj {
  color: var(--pt-slate-500);
  font-size: 11px;
  flex: 0 0 auto;
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tl-other-summary {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tl-none {
  padding: 12px 0;
  text-align: center;
  color: var(--pt-slate-400);
  font-size: 13px;
}
/* 时间输入行 */
.time-row {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 12px;
}
.done-check {
  margin-top: 2px;
}

/* 单元格时间前缀 / 完成划线 */
.cell-time {
  color: var(--pt-slate-400);
  font-size: 12px;
  white-space: nowrap;
}
.line-done {
  text-decoration: line-through;
  color: var(--pt-slate-400);
}

/* 当日日程弹窗 */
.day-title {
  font-size: 16px;
}
.day-empty {
  padding: 24px 8px;
  text-align: center;
  color: var(--pt-slate-400);
  font-size: 13px;
}
.day-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 4px;
  border-bottom: 1px solid var(--pt-slate-100);
}
.day-check {
  margin-top: 2px;
}
.day-body {
  flex: 1;
  min-width: 0;
}
.day-proj {
  font-size: 12px;
  color: var(--pt-slate-500);
  font-weight: 600;
}
.day-summary {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  color: var(--pt-slate-700);
}
.day-time {
  flex: 0 0 auto;
}
.day-detail {
  font-size: 13px;
  color: var(--pt-slate-500);
  margin-top: 2px;
}
.day-ops {
  display: flex;
  gap: 2px;
}
.day-done .day-summary span {
  text-decoration: line-through;
  color: var(--pt-slate-400);
}

/* ================= 深色模式（html.dark 由深色切换写入） ================= */
html.dark .app {
  background: var(--pt-slate-900);
}
html.dark .test-group {
  background: var(--pt-dark-chrome);
}
html.dark .brand-name {
  color: var(--pt-slate-200);
}
html.dark .empty-title,
html.dark .proj-name,
html.dark .summary,
html.dark .confirm-text,
html.dark .day-summary {
  color: var(--pt-slate-200);
}
html.dark .proj-name-toggle:hover {
  color: var(--pt-blue-300);
}
html.dark .proj-th-add:hover {
  color: var(--pt-blue-300);
}
html.dark .range-label {
  color: var(--pt-slate-300);
}
html.dark .danger-item {
  color: var(--pt-red-400);
}
html.dark .cell-time,
html.dark .tl-time,
html.dark .tl-hint,
html.dark .day-proj,
html.dark .day-detail,
html.dark .filter-title {
  color: var(--pt-slate-400);
}
html.dark .plus,
html.dark .inline-add {
  color: var(--pt-blue-400);
}
html.dark .cell-empty {
  color: var(--pt-slate-600);
}
html.dark .line-done {
  color: var(--pt-slate-500);
}

/* 表格 */
html.dark thead th {
  background: var(--pt-dark-chrome);
  color: var(--pt-slate-300);
  border-bottom-color: var(--pt-slate-700);
  border-right-color: var(--pt-slate-700);
}
html.dark tbody td {
  border-bottom-color: var(--pt-slate-700);
  border-right-color: var(--pt-slate-700);
}
html.dark tbody tr:hover td {
  box-shadow: inset 0 0 0 999px rgba(255, 255, 255, 0.04);
}
html.dark .proj-col {
  background: var(--pt-dark-surface);
  color: var(--pt-slate-300);
  border-right-color: var(--pt-slate-700) !important;
}
html.dark tr.row-child .proj-col {
  background: var(--pt-dark-surface-child);
}
html.dark .date-md {
  color: var(--pt-slate-200);
}
html.dark .date-wd {
  color: var(--pt-slate-400);
}
html.dark th.col-today {
  background: var(--pt-dark-col-today);
}
html.dark th.col-weekend {
  background: var(--pt-dark-col-weekend);
}
html.dark td.col-today {
  box-shadow: inset 0 0 0 999px rgba(96, 165, 250, 0.08);
}
html.dark td.col-weekend {
  box-shadow: inset 0 0 0 999px rgba(148, 163, 184, 0.05);
}
html.dark td.cell .summary {
  color: var(--pt-slate-200);
}
html.dark .cell .multi-tag {
  background: rgba(15, 23, 42, 0.8);
  color: var(--pt-slate-400);
}
html.dark td.cell-empty:hover {
  outline-color: var(--pt-slate-500);
}

/* 状态徽章 */
html.dark .badge.st-plan {
  background: var(--pt-dark-badge-plan);
  color: var(--pt-slate-300);
}
html.dark .badge.st-progress {
  background: var(--pt-dark-badge-progress);
  color: var(--pt-blue-300);
}
html.dark .badge.st-failed {
  background: var(--pt-dark-badge-failed);
  color: var(--pt-red-300);
}
html.dark .badge.st-done {
  background: var(--pt-green-700);
  color: var(--pt-green-300);
}
html.dark .badge.st-delay {
  background: var(--pt-dark-badge-delay);
  color: var(--pt-amber-300);
}

/* 当日时间轴 */
html.dark .timeline {
  background: var(--pt-dark-surface);
  border-top-color: var(--pt-slate-700);
}
html.dark .table-nav {
  background: var(--pt-dark-chrome);
  border-top-color: var(--pt-slate-700);
}
html.dark .tl-title {
  color: var(--pt-slate-200);
}
html.dark .tl-axis-track {
  border-bottom-color: var(--pt-slate-700);
}
html.dark .tl-tick {
  color: var(--pt-slate-400);
}
html.dark .tl-row {
  border-bottom-color: var(--pt-slate-800);
}
html.dark .tl-grid {
  border-left-color: rgba(148, 163, 184, 0.18);
}
html.dark .tl-grid-hour {
  border-left-color: rgba(148, 163, 184, 0.35);
}
html.dark .tl-bar {
  background: rgba(30, 41, 59, 0.95);
  color: var(--pt-slate-200);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.5);
}
html.dark .tl-bar:hover {
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.6);
}
html.dark .tl-other {
  border-top-color: var(--pt-slate-700);
}
html.dark .tl-other-item {
  color: var(--pt-slate-200);
}
html.dark .tl-other-item:hover {
  background: rgba(255, 255, 255, 0.06);
}
html.dark .tl-other-proj {
  color: var(--pt-slate-400);
}
html.dark .tl-none {
  color: var(--pt-slate-500);
}

/* ---------- 键盘焦点可见 ---------- */
.date-head:focus-visible,
.proj-th-add:focus-visible,
.proj-name-toggle:focus-visible,
td.cell:focus-visible,
.inline-add:focus-visible,
.tl-track:focus-visible,
.tl-bar:focus-visible,
.tl-other-item:focus-visible {
  outline: 2px solid var(--pt-blue-600);
  outline-offset: -2px;
}
html.dark .date-head:focus-visible,
html.dark .proj-th-add:focus-visible,
html.dark .proj-name-toggle:focus-visible,
html.dark td.cell:focus-visible,
html.dark .inline-add:focus-visible,
html.dark .tl-track:focus-visible,
html.dark .tl-bar:focus-visible,
html.dark .tl-other-item:focus-visible {
  outline-color: var(--pt-blue-400);
}

/* ---------- 窄屏：压缩列宽与 chrome，日期靠点击平移 ---------- */
@media (max-width: 900px) {
  .content {
    padding: 12px;
  }
  .actions {
    overflow-x: auto;
    gap: 6px;
  }
  .table-scroll {
    --col-min: 76px;
    max-height: calc(100vh - 340px);
  }
  .proj-col {
    width: var(--proj-w, 132px);
    min-width: var(--proj-w, 132px);
    max-width: var(--proj-w, 132px);
  }
  .tl-proj {
    width: 110px;
    min-width: 110px;
  }
}

@media (max-width: 600px) {
  .brand-sub,
  .stat-chip,
  .tl-hint {
    display: none;
  }
  .table-scroll {
    --col-min: 64px;
  }
  .proj-col {
    width: var(--proj-w, 104px);
    min-width: var(--proj-w, 104px);
    max-width: var(--proj-w, 104px);
  }
  .tl-proj {
    width: 84px;
    min-width: 84px;
  }
}
</style>
