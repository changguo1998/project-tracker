<script setup lang="ts">
import { ref, computed, onMounted } from "vue";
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

/* ---------- 随机数据池（仅用于生成示例内容，写入走后端） ---------- */
const PROJECT_POOL = [
    "网站改版",
    "移动端 App",
    "数据迁移",
    "内部工具",
    "营销活动",
    "性能优化",
    "新客户接入",
    "支付子系统",
    "消息中心",
    "基础服务治理",
];
const SUMMARY_POOL = [
    "接口联调",
    "需求评审",
    "页面开发",
    "测试修复",
    "部署上线",
    "数据核对",
    "性能压测",
    "文档整理",
    "设计走查",
    "代码审查",
    "问题排查",
    "回归测试",
];
const DETAIL_POOL = [
    "与后端对齐字段与超时策略",
    "补齐边界用例并复查联调",
    "修复回归包中的两个缺陷",
    "补充监控告警与回滚预案",
    "核对线上数据与报表口径",
    "压测结果达到 QPS 目标",
    "整理周会同步材料",
    "走查并修整交互细节",
    "梳理历史遗留技术债",
    "补充多浏览器兼容处理",
];

const CHILD_POOL = [
    "需求调研",
    "方案设计",
    "UI 实现",
    "接口开发",
    "联调测试",
    "上线部署",
    "数据核对",
    "运维监控",
];
const STATUS: TaskStatus[] = ["plan", "progress", "failed", "done", "delay"];
const STATUS_NAME: Record<TaskStatus, string> = {
    plan: "计划",
    progress: "进行中",
    failed: "失败",
    done: "完成",
    delay: "延迟",
};
const STATUS_ITEMS = STATUS.map((s) => ({ title: STATUS_NAME[s], value: s }));


const CATEGORY_POOL = [
    "开发",
    "测试",
    "设计",
    "会议",
    "文档",
    "运维",
    "其他",
];
const DEFAULT_TAGS = ["阻塞", "本周"];
/** 日期窗口天数：过去 13 天 + 今天 */
const DAYS = 14;
/** 表格只展示到该层级：0=仅根，1=根+直接子级 */
const MAX_DEPTH = 1;

/* ---------- 状态 ---------- */
const projects = ref<ApiProject[]>([]);
const logs = ref<ApiLog[]>([]);
const busy = ref(false);
const error = ref("");
/** 已展开（显示其子级列）的项目 id 集合 */
const expanded = ref<Set<string>>(new Set());

const pick = <T,>(arr: T[]): T => arr[Math.floor(Math.random() * arr.length)];
const dateStr = (d: Date): string => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`; // 本地时区日期（toISOString 为 UTC，东八区会显示成前一天）
};

/** 未来计划天数（可在标题栏调整） */
const futureDays = ref(7);

/** 日期序列（横轴，自左向右）：过去 13 天（远→近）→ 今天 → 未来（+1..+F）
 *  过去部分用于回看，未来部分用于添加计划；今天列以「今天」标签与底色标识 */
const dates = computed((): string[] => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const out: string[] = [];
    for (let i = DAYS - 1; i >= 1; i--) {
        const d = new Date(today);
        d.setDate(today.getDate() - i);
        out.push(dateStr(d));
    }
    out.push(dateStr(today));
    for (let i = 1; i <= futureDays.value; i++) {
        const d = new Date(today);
        d.setDate(today.getDate() + i);
        out.push(dateStr(d));
    }
    return out;
});

const isToday = (d: string): boolean => d === dateStr(new Date());
const isWeekend = (d: string): boolean => {
    const day = new Date(`${d}T00:00:00`).getDay();
    return day === 0 || day === 6;
};
const WEEKDAY_NAMES = ["日", "一", "二", "三", "四", "五", "六"];
/** 日期列头：MM-DD 与星期，节省横向空间 */
const shortDate = (d: string): string => d.slice(5);
const weekdayOf = (d: string): string =>
    `周${WEEKDAY_NAMES[new Date(`${d}T00:00:00`).getDay()]}`;

/* ---------- 子树 ---------- */
const childrenOf = (id: string): ApiProject[] =>
    projects.value.filter((p) => p.parentID === id);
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

/* ---------- 项目列配色：同族同色系，层级递浅 ---------- */
const FAMILY_HUES = [210, 145, 45, 330, 265, 190];
/** 找到项目所属根（沿 parentID 上溯） */
function rootOf(p: ApiProject): ApiProject {
    const byId = new Map(projects.value.map((x) => [x.id, x]));
    let cur = p;
    while (cur.parentID && byId.has(cur.parentID)) {
        cur = byId.get(cur.parentID)!;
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
/** 任务卡片左条按四象限上色：
 *  重要+紧急=红，重要不紧急=蓝，紧急不重要=黄，其余=绿
 *  （重要：标签含 重要/重点/关键/核心；紧急：标签含 紧急/加急/急） */
function quadrantColor(l: ApiLog): string {
    if (l.important && l.urgent) return "#ef4444";
    if (l.important) return "#3b82f6";
    if (l.urgent) return "#f59e0b";
    return "#22c55e";
}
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

/* ---------- 日志查询 ---------- */
/** 该日日志（同日内按入库序，后插在前作为"最新"展示） */
const logsFor = (pid: string, d: string): ApiLog[] =>
    logs.value
        .filter((l) => l.projectID === pid && l.date === d)
        .slice()
        .reverse();
const cellLogs = (pid: string, d: string): ApiLog[] => logsFor(pid, d);
const primaryLog = (pid: string, d: string): ApiLog | undefined =>
    cellLogs(pid, d)[0];
const logCount = computed(() => logs.value.length);
const totalDays = computed(() => dates.value.length);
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
    const next = new Set(
        [...selectedRoots.value].filter((id) => rids.has(id)),
    );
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
            for (const d of dates.value) {
                if (Math.random() < 0.32) {
                    // 一部分条目随机加起止时间（落在 08:00–18:00，按精度整点对齐）
                    let tStart: string | null = null;
                    let tEnd: string | null = null;
                    if (Math.random() < 0.55) {
                        const step = precision.value;
                        const lo = toMin(SLOT_START);
                        const slots = Math.floor(
                            (toMin(SLOT_END) - step - lo) / step,
                        );
                        const startMin =
                            lo +
                            Math.floor(Math.random() * (slots + 1)) * step;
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
    mode: "new" | "rename";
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
    projects.value.filter((p) => p.id !== projectDlg.value.id),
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
function openRename(p: ApiProject): void {
    projectDlg.value = {
        open: true,
        mode: "rename",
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
const multiDlg = ref<{ open: boolean; project: ApiProject | null; date: string }>({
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
const SLOT_START = "08:00";
const SLOT_END = "18:00";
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
const toMin = (t: string): number => {
    const [h, m] = t.split(":").map(Number);
    return h * 60 + m;
};
const fmt = (min: number): string =>
    `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
const inWindow = (l: ApiLog): boolean => {
    if (!l.timeStart || !l.timeEnd) return false;
    return (
        toMin(l.timeStart) >= toMin(SLOT_START) &&
        toMin(l.timeEnd) <= toMin(SLOT_END)
    );
};
const logRange = (l: ApiLog): [number, number] => {
    const s = l.timeStart ? toMin(l.timeStart) : toMin(SLOT_START);
    const e = l.timeEnd ? toMin(l.timeEnd) : s + precision.value;
    return [s, e];
};
/** 分钟 → 轨道百分比（08:00 为 0%，18:00 为 100%） */
const timePct = (min: number): number => {
    const span = toMin(SLOT_END) - toMin(SLOT_START);
    return ((min - toMin(SLOT_START)) / span) * 100;
};
/** 该日该项目的窗口内日志（带完整起止时间） */
const timedEntries = (pid: string, d: string): ApiLog[] =>
    logs.value.filter(
        (l) => l.projectID === pid && l.date === d && inWindow(l),
    );
/** 该日窗口外的日志（无起止时间或超出 08:00–18:00） */
const dayOther = (d: string): ApiLog[] =>
    logs.value.filter((l) => l.date === d && !inWindow(l));
const dayAny = (d: string): boolean => logs.value.some((l) => l.date === d);
const projectName = (id: string): string =>
    projects.value.find((p) => p.id === id)?.name ?? "";
/** 小时刻度：08:00–18:00，每 2 小时带标签 */
const hourTicks: Array<{ min: number; label: string }> = (() => {
    const out: Array<{ min: number; label: string }> = [];
    for (let m = toMin(SLOT_START); m <= toMin(SLOT_END); m += 60) {
        out.push({ min: m, label: m % 120 === 0 ? fmt(m) : "" });
    }
    return out;
})();
/** 同项目同日的重叠组（按开始时间排序，用于纵向错位） */
const overlapGroup = (l: ApiLog, pid: string, d: string): ApiLog[] => {
    const [s, e] = logRange(l);
    return timedEntries(pid, d)
        .filter((x) => {
            const [xs, xe] = logRange(x);
            return xs < e && xe > s;
        })
        .sort(
            (a, b) =>
                logRange(a)[0] - logRange(b)[0] || a.id.localeCompare(b.id),
        );
};
/** 时间条几何：横向按起止时间定位，重叠时纵向错开 */
const barStyle = (
    l: ApiLog,
    pid: string,
    d: string,
): Record<string, string> => {
    const [s, e] = logRange(l);
    const left = timePct(s);
    const width = Math.max(timePct(e) - left, 1.5);
    const grp = overlapGroup(l, pid, d);
    const rank = Math.max(grp.findIndex((x) => x.id === l.id), 0);
    const stacked = grp.length > 1;
    return {
        left: `${left}%`,
        width: `${width}%`,
        top: `${4 + (stacked ? rank * 18 : 0)}px`,
        height: stacked ? "16px" : "26px",
        borderLeft: `4px solid ${quadrantColor(l)}`,
    };
};
/** 点击轨道空白：按 X 换算时刻并吸附到精度网格，弹新增（带起止时间） */
function onTrackClick(ev: MouseEvent, p: ApiProject, d: string): void {
    const el = ev.currentTarget as HTMLElement;
    const rect = el.getBoundingClientRect();
    if (!rect.width) return;
    const ratio = (ev.clientX - rect.left) / rect.width;
    const span = toMin(SLOT_END) - toMin(SLOT_START);
    const minutes =
        Math.round((toMin(SLOT_START) + ratio * span) / precision.value) *
        precision.value;
    const snapped = Math.max(
        toMin(SLOT_START),
        Math.min(toMin(SLOT_END) - precision.value, minutes),
    );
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
const confirmDlg = ref<{ open: boolean; text: string; onYes: (() => void) | null }>({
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
                        {{ projects.length }} 个项目 · {{ logCount }} 条记录 ·
                        {{ totalDays }} 天
                    </v-chip>
                    <v-select
                        v-model="futureDays"
                        :items="[0, 3, 5, 7, 10, 14]"
                        label="未来计划"
                        density="compact"
                        hide-details
                        class="future-select"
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
                        :title="
                            darkMode
                                ? '切换到浅色模式'
                                : '切换到深色模式'
                        "
                        @click="toggleDark"
                    >
                        <v-icon>
                            {{
                                darkMode
                                    ? "mdi-white-balance-sunny"
                                    : "mdi-weather-night"
                            }}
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
                    <v-btn
                        variant="outlined"
                        :disabled="busy"
                        prepend-icon="mdi-plus"
                        @click="openNewProject(null)"
                    >
                        新建项目
                    </v-btn>

                    <v-divider vertical class="mx-2" />

                    <div class="test-group">
                        <span class="test-label">测试</span>
                        <v-btn
                            color="error"
                            variant="tonal"
                            :disabled="busy || !hasData"
                            prepend-icon="mdi-delete-outline"
                            @click="clear"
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
                    </div>                </div>
            </template>
        </v-app-bar>

        <v-progress-linear
            v-if="busy"
            indeterminate
            color="primary"
            height="2"
        />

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
                    <div class="empty-sub">
                        点击右上角「新建项目」或「随机生成数据」开始
                    </div>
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
                <v-card
                    v-if="visibleProjects.length === 0"
                    class="empty"
                >
                    <v-icon size="52" color="secondary">
                        mdi-filter-off-outline
                    </v-icon>
                    <div class="empty-title">未勾选项目</div>
                    <div class="empty-sub">
                        在上方勾选要显示的项目
                    </div>
                </v-card>
                <v-card v-else class="table-card">
                    <div class="table-scroll">
                        <table class="gantt">
                            <thead>
                                <tr>
                                    <th class="proj-col">项目</th>
                                    <th
                                        v-for="d in dates"
                                        :key="d"
                                        class="date-th"
                                        :class="{
                                            'col-today': isToday(d),
                                            'col-weekend': isWeekend(d),
                                            'col-open': expandedDay === d,
                                        }"
                                    >
                                        <div
                                            class="date-head"
                                            title="展开当日时间轴"
                                            @click="toggleDay(d)"
                                        >
                                            <span class="date-md">
                                                {{ shortDate(d) }}
                                            </span>
                                            <span class="date-wd">
                                                {{ weekdayOf(d) }}
                                            </span>
                                            <span
                                                v-if="isToday(d)"
                                                class="today-tag"
                                            >
                                                今天
                                            </span>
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
                                            borderLeftColor:
                                                columnTextColor(p),
                                        }"
                                    >
                                        <div
                                            class="proj-head"
                                            :style="{
                                                paddingLeft:
                                                    p.level * 14 + 'px',
                                            }"
                                        >
                                            <v-btn
                                                v-if="
                                                    hasChildren(p.id) &&
                                                    p.level < MAX_DEPTH
                                                "
                                                icon
                                                size="x-small"
                                                variant="plain"
                                                class="caret"
                                                @click.stop="
                                                    toggleExpand(p.id)
                                                "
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
                                                class="proj-name"
                                                :title="p.name"
                                                @click="openRename(p)"
                                            >
                                                {{ p.name }}
                                            </span>
                                            <v-chip
                                                size="x-small"
                                                :class="[
                                                    'badge',
                                                    `st-${p.status}`,
                                                ]"
                                            >
                                                {{ STATUS_NAME[p.status] }}
                                            </v-chip>
                                            <v-menu location="bottom">
                                                <template
                                                    #activator="{ props }"
                                                >
                                                    <v-btn
                                                        v-bind="props"
                                                        icon
                                                        size="x-small"
                                                        variant="plain"
                                                        class="proj-more"
                                                    >
                                                        <v-icon>
                                                            mdi-dots-horizontal
                                                        </v-icon>
                                                    </v-btn>
                                                </template>
                                                <v-list density="compact">
                                                    <v-list-item
                                                        prepend-icon="mdi-folder-plus"
                                                        @click="
                                                            openNewChild(p)
                                                        "
                                                    >
                                                        新建子项目
                                                    </v-list-item>
                                                    <v-list-item
                                                        prepend-icon="mdi-pencil"
                                                        @click="openRename(p)"
                                                    >
                                                        重命名
                                                    </v-list-item>
                                                    <v-list-item
                                                        prepend-icon="mdi-delete"
                                                        class="danger-item"
                                                        @click="
                                                            askDeleteProject(p)
                                                        "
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
                                            'cell-empty': !primaryLog(
                                                p.id,
                                                d,
                                            ),
                                            'col-today': isToday(d),
                                            'col-weekend': isWeekend(d),
                                        }"
                                        :style="{
                                            backgroundColor:
                                                columnBgColor(p),
                                        }"
                                        @click="openCell(p, d)"
                                    >
                                        <template
                                            v-if="primaryLog(p.id, d)"
                                        >
                                            <div
                                                class="log"
                                                :title="`${primaryLog(p.id, d)!.summary}${metaText(primaryLog(p.id, d)!) ? '\n' + metaText(primaryLog(p.id, d)!) : ''}`"
                                            >
                                                <div class="log-flags">
                                                    <v-icon
                                                        v-if="
                                                            primaryLog(
                                                                p.id,
                                                                d,
                                                            )!.urgent &&
                                                            primaryLog(
                                                                p.id,
                                                                d,
                                                            )!.important
                                                        "
                                                        size="x-small"
                                                        color="#ef4444"
                                                        title="紧急且重要"
                                                    >
                                                        mdi-exclamation-thick
                                                    </v-icon>
                                                    <v-icon
                                                        v-else-if="
                                                            primaryLog(
                                                                p.id,
                                                                d,
                                                            )!.urgent
                                                        "
                                                        size="x-small"
                                                        color="#f59e0b"
                                                    >
                                                        mdi-lightning-bolt
                                                    </v-icon>
                                                    <v-icon
                                                        v-else-if="
                                                            primaryLog(
                                                                p.id,
                                                                d,
                                                            )!.important
                                                        "
                                                        size="x-small"
                                                        color="#3b82f6"
                                                    >
                                                        mdi-star
                                                    </v-icon>
                                                    <span
                                                        v-if="
                                                            primaryLog(
                                                                p.id,
                                                                d,
                                                            )!.timeStart
                                                        "
                                                        class="cell-time"
                                                    >
                                                        {{
                                                            primaryLog(
                                                                p.id,
                                                                d,
                                                            )!.timeStart
                                                        }}
                                                    </span>
                                                </div>
                                                <span
                                                    class="summary"
                                                    :class="{
                                                        'line-done':
                                                            primaryLog(
                                                                p.id,
                                                                d,
                                                            )!.done,
                                                    }"
                                                >
                                                    {{
                                                        primaryLog(p.id, d)!
                                                            .summary
                                                    }}
                                                </span>
                                                <span
                                                    v-if="
                                                        cellLogs(p.id, d)
                                                            .length > 1
                                                    "
                                                    class="multi-tag"
                                                >
                                                    +{{
                                                        cellLogs(p.id, d)
                                                            .length - 1
                                                    }}
                                                </span>
                                                <span
                                                    class="inline-add"
                                                    title="添加该日条目"
                                                    @click.stop="
                                                        openLogNew(p, d)
                                                    "
                                                >
                                                    ＋
                                                </span>
                                            </div>
                                        </template>
                                        <span v-else class="plus">
                                            ＋
                                        </span>
                                    </td>
                                </tr>
                            </tbody>
                        </table>
                    </div>

                    <!-- 当日时间轴（点日期列头展开） -->
                    <div v-if="openDay" class="timeline">
                        <div class="tl-head">
                            <span class="tl-title">
                                {{ openDay }} 当日时间轴
                            </span>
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
                                @click="onTrackClick($event, p, openDay)"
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
                                    v-for="l in timedEntries(
                                        p.id,
                                        openDay,
                                    )"
                                    :key="l.id"
                                    class="tl-bar"
                                    :style="barStyle(l, p.id, openDay)"
                                    :title="`${l.timeStart}–${l.timeEnd} ${l.summary}`"
                                    @click.stop="openLogEdit(l)"
                                >
                                    <v-icon
                                        v-if="l.urgent && l.important"
                                        size="x-small"
                                        color="#ef4444"
                                    >
                                        mdi-exclamation-thick
                                    </v-icon>
                                    <v-icon
                                        v-else-if="l.urgent"
                                        size="x-small"
                                        color="#f59e0b"
                                    >
                                        mdi-lightning-bolt
                                    </v-icon>
                                    <v-icon
                                        v-else-if="l.important"
                                        size="x-small"
                                        color="#3b82f6"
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
                        <div
                            v-if="dayOther(openDay).length"
                            class="tl-other"
                        >
                            <div class="tl-other-title">
                                其他 · 窗口外或无起止时间
                            </div>
                            <div
                                v-for="l in dayOther(openDay)"
                                :key="l.id"
                                class="tl-other-item"
                                @click="openLogEdit(l)"
                            >
                                <span class="tl-other-proj">
                                    {{ projectName(l.projectID) }}
                                </span>
                                <span v-if="l.timeStart" class="tl-time">
                                    {{ l.timeStart }}
                                    <template v-if="l.timeEnd">
                                        –{{ l.timeEnd }}
                                    </template>
                                </span>
                                <span class="tl-other-summary">
                                    {{ l.summary }}
                                </span>
                            </div>
                        </div>
                        <div
                            v-if="!dayAny(openDay)"
                            class="tl-none"
                        >
                            当日无安排 · 点上方轨道空白新增
                        </div>
                    </div>
                </v-card>
                </template>
            </v-container>
        </v-main>

        <!-- 项目：新建 / 重命名 -->
        <v-dialog v-model="projectDlg.open" max-width="420" persistent>
            <v-card>
                <v-card-title>
                    {{ projectDlg.mode === "new" ? "新建项目" : "重命名项目" }}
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
                    <v-btn variant="text" @click="projectDlg.open = false">
                        取消
                    </v-btn>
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
                    {{
                        logDlg.log ? "编辑日志" : "新增日志"
                    }}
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
                            color="#f59e0b"
                        />
                        <v-checkbox
                            v-model="logDlg.important"
                            label="重要"
                            density="compact"
                            hide-details
                            color="#3b82f6"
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
                    <v-btn variant="text" @click="logDlg.open = false">
                        取消
                    </v-btn>
                    <v-btn
                        color="primary"
                        :disabled="busy"
                        @click="saveLog"
                    >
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
                        <v-list-item
                            v-for="l in multiLogs"
                            :key="l.id"
                            class="multi-item"
                        >
                            <v-list-item-title
                                :class="{ 'line-done': l.done }"
                            >
                                <v-icon
                                    v-if="l.urgent && l.important"
                                    size="x-small"
                                    color="#ef4444"
                                    title="紧急且重要"
                                >
                                    mdi-exclamation-thick
                                </v-icon>
                                <v-icon
                                    v-else-if="l.urgent"
                                    size="x-small"
                                    color="#f59e0b"
                                >
                                    mdi-lightning-bolt
                                </v-icon>
                                <v-icon
                                    v-else-if="l.important"
                                    size="x-small"
                                    color="#3b82f6"
                                >
                                    mdi-star
                                </v-icon>
                                <template v-if="l.timeStart">
                                    <span class="cell-time">
                                        {{ l.timeStart }}
                                        {{
                                            l.timeEnd ? `–${l.timeEnd}` : ""
                                        }}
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
                    <v-btn variant="text" @click="multiDlg.open = false">
                        关闭
                    </v-btn>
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
                    <v-btn variant="text" @click="confirmDlg.open = false">
                        取消
                    </v-btn>
                    <v-btn
                        color="error"
                        variant="tonal"
                        @click="confirmYes"
                    >
                        删除
                    </v-btn>
                </v-card-actions>
            </v-card>
        </v-dialog>
    </v-app>
</template>

<style scoped>
.app {
    background: #f1f5f9;
}

/* ---------- 标题栏 ---------- */
.test-group {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 2px 10px;
    background: #f1f5f9;
    border-radius: 8px;
}
.test-label {
    font-size: 12px;
    color: #94a3b8;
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
    color: #0f172a;
    letter-spacing: 0.5px;
}
.brand-sub {
    font-size: 13px;
    color: #94a3b8;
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
    color: #64748b;
}
.filter-check {
    margin: 0;
}
.filter-label {
    font-size: 14px;
}
.empty {
    margin: 12vh auto 0;
    max-width: 440px;
    padding: 48px 24px;
    text-align: center;
    color: #64748b;
}
.empty-title {
    font-size: 17px;
    font-weight: 600;
    color: #334155;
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
    overflow: auto;
    max-height: calc(100vh - 240px);
}
table.gantt {
    border-collapse: separate;
    border-spacing: 0;
    width: max-content;
    min-width: 100%;
    font-size: 13px;
}
thead th {
    position: sticky;
    top: 0;
    z-index: 6;
    background: #f8fafc;
    color: #475569;
    font-weight: 600;
    text-align: center;
    padding: 4px 2px;
    border-bottom: 1px solid #cbd5e1;
    border-right: 1px solid #e2e8f0;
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
    border-bottom: 1px solid #e2e8f0;
    border-right: 1px solid #e2e8f0;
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
    width: 190px;
    min-width: 190px;
    max-width: 190px;
    box-sizing: border-box;
    background: #f8fafc;
    border-left: 4px solid transparent;
    border-right: 1px solid #cbd5e1 !important;
}
tr.row-child .proj-col {
    background: #f1f5f9;
}
/* 日期列：固定窄宽，横向滚动 */
.date-th,
td.cell {
    width: 96px;
    min-width: 96px;
    max-width: 96px;
}
.date-th {
    padding: 0;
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
    color: #334155;
}
.date-wd {
    font-size: 11px;
    color: #94a3b8;
}
.today-tag {
    margin-top: 1px;
    padding: 0 4px;
    border-radius: 4px;
    background: #2563eb;
    color: #fff;
    font-size: 10px;
    line-height: 14px;
}
/* 今天 / 周末 / 已展开列 */
th.col-today {
    background: #eff6ff;
}
th.col-weekend {
    background: #faf9f7;
}
th.date-th.col-open {
    box-shadow: inset 0 -2px 0 #2563eb;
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
    cursor: pointer;
    color: #334155;
    font-weight: 600;
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.proj-name:hover {
    color: #1d4ed8;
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
    color: #dc2626;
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
    color: #cbd5e1;
    text-align: center;
    cursor: pointer;
    transition: background 0.15s;
}
td.cell-empty:hover {
    outline: 1px dashed #94a3b8;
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
    color: #334155;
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
    color: #64748b;
    background: rgba(255, 255, 255, 0.8);
    border-radius: 3px;
    padding: 0 3px;
}
.cell .inline-add {
    position: absolute;
    top: 1px;
    right: 3px;
    color: #2563eb;
    font-size: 13px;
    line-height: 1;
    opacity: 0;
    transition: opacity 0.15s;
}
.cell:hover .inline-add {
    opacity: 1;
}
.plus {
    color: #2563eb;
    font-size: 14px;
    opacity: 0;
    transition: opacity 0.15s;
}
td.cell-empty:hover .plus {
    opacity: 1;
}

/* 状态徽章配色（覆盖 v-chip 默认色） */
.badge.st-plan {
    background: #f1f5f9;
    color: #475569;
}
.badge.st-progress {
    background: #dbeafe;
    color: #1d4ed8;
}
.badge.st-failed {
    background: #fee2e2;
    color: #b91c1c;
}
.badge.st-done {
    background: #dcfce7;
    color: #15803d;
}
.badge.st-delay {
    background: #fef3c7;
    color: #b45309;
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
    color: #334155;
}

/* ---------- 当日时间轴（表格下方，横轴 08:00–18:00） ---------- */
.timeline {
    border-top: 2px solid #cbd5e1;
    padding: 10px 14px 14px;
    background: #f8fafc;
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
    color: #334155;
}
.tl-hint {
    font-size: 12px;
    color: #94a3b8;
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
    color: #94a3b8;
}
.tl-axis-track {
    position: relative;
    flex: 1;
    height: 18px;
    border-bottom: 1px solid #cbd5e1;
}
.tl-tick {
    position: absolute;
    bottom: 1px;
    transform: translateX(-50%);
    font-size: 10px;
    color: #64748b;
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
    border-bottom: 1px solid #e2e8f0;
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
    color: #334155;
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
    color: #64748b;
    flex: 0 0 auto;
}
.tl-summary {
    overflow: hidden;
    text-overflow: ellipsis;
}
.tl-other {
    margin-top: 8px;
    padding-top: 6px;
    border-top: 1px dashed #cbd5e1;
}
.tl-other-title {
    font-size: 11px;
    color: #94a3b8;
    margin-bottom: 2px;
}
.tl-other-item {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 2px 4px;
    border-radius: 3px;
    font-size: 12px;
    color: #334155;
    cursor: pointer;
}
.tl-other-item:hover {
    background: rgba(255, 255, 255, 0.9);
}
.tl-other-proj {
    color: #64748b;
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
    color: #94a3b8;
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
    color: #94a3b8;
    font-size: 12px;
    white-space: nowrap;
}
.line-done {
    text-decoration: line-through;
    color: #94a3b8;
}

/* 当日日程弹窗 */
.day-title {
    font-size: 16px;
}
.day-empty {
    padding: 24px 8px;
    text-align: center;
    color: #94a3b8;
    font-size: 13px;
}
.day-item {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 8px 4px;
    border-bottom: 1px solid #f1f5f9;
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
    color: #64748b;
    font-weight: 600;
}
.day-summary {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 14px;
    color: #334155;
}
.day-time {
    flex: 0 0 auto;
}
.day-detail {
    font-size: 13px;
    color: #64748b;
    margin-top: 2px;
}
.day-ops {
    display: flex;
    gap: 2px;
}
.day-done .day-summary span {
    text-decoration: line-through;
    color: #94a3b8;
}

/* ================= 深色模式（html.dark 由深色切换写入） ================= */
html.dark .app {
    background: #0f172a;
}
html.dark .test-group {
    background: #111c2e;
}
html.dark .brand-name {
    color: #e2e8f0;
}
html.dark .empty-title,
html.dark .proj-name,
html.dark .summary,
html.dark .confirm-text,
html.dark .day-summary {
    color: #e2e8f0;
}
html.dark .proj-name:hover {
    color: #93c5fd;
}
html.dark .danger-item {
    color: #f87171;
}
html.dark .cell-time,
html.dark .tl-time,
html.dark .tl-hint,
html.dark .day-proj,
html.dark .day-detail,
html.dark .filter-title {
    color: #94a3b8;
}
html.dark .plus,
html.dark .inline-add {
    color: #60a5fa;
}
html.dark .cell-empty {
    color: #475569;
}
html.dark .line-done {
    color: #64748b;
}

/* 表格 */
html.dark thead th {
    background: #111c2e;
    color: #cbd5e1;
    border-bottom-color: #334155;
    border-right-color: #334155;
}
html.dark tbody td {
    border-bottom-color: #334155;
    border-right-color: #334155;
}
html.dark tbody tr:hover td {
    box-shadow: inset 0 0 0 999px rgba(255, 255, 255, 0.04);
}
html.dark .proj-col {
    background: #0d1a2e;
    color: #cbd5e1;
    border-right-color: #334155 !important;
}
html.dark tr.row-child .proj-col {
    background: #101f36;
}
html.dark .date-md {
    color: #e2e8f0;
}
html.dark .date-wd {
    color: #94a3b8;
}
html.dark th.col-today {
    background: #1c2f4a;
}
html.dark th.col-weekend {
    background: #152037;
}
html.dark td.col-today {
    box-shadow: inset 0 0 0 999px rgba(96, 165, 250, 0.08);
}
html.dark td.col-weekend {
    box-shadow: inset 0 0 0 999px rgba(148, 163, 184, 0.05);
}
html.dark td.cell .summary {
    color: #e2e8f0;
}
html.dark .cell .multi-tag {
    background: rgba(15, 23, 42, 0.8);
    color: #94a3b8;
}
html.dark td.cell-empty:hover {
    outline-color: #64748b;
}

/* 状态徽章 */
html.dark .badge.st-plan {
    background: #252f40;
    color: #cbd5e1;
}
html.dark .badge.st-progress {
    background: #1d3a5f;
    color: #93c5fd;
}
html.dark .badge.st-failed {
    background: #4c1d24;
    color: #fca5a5;
}
html.dark .badge.st-done {
    background: #14532d;
    color: #86efac;
}
html.dark .badge.st-delay {
    background: #452a0d;
    color: #fcd34d;
}

/* 当日时间轴 */
html.dark .timeline {
    background: #0d1a2e;
    border-top-color: #334155;
}
html.dark .tl-title {
    color: #e2e8f0;
}
html.dark .tl-axis-track {
    border-bottom-color: #334155;
}
html.dark .tl-tick {
    color: #94a3b8;
}
html.dark .tl-row {
    border-bottom-color: #1e293b;
}
html.dark .tl-grid {
    border-left-color: rgba(148, 163, 184, 0.18);
}
html.dark .tl-grid-hour {
    border-left-color: rgba(148, 163, 184, 0.35);
}
html.dark .tl-bar {
    background: rgba(30, 41, 59, 0.95);
    color: #e2e8f0;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.5);
}
html.dark .tl-bar:hover {
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.6);
}
html.dark .tl-other {
    border-top-color: #334155;
}
html.dark .tl-other-item {
    color: #e2e8f0;
}
html.dark .tl-other-item:hover {
    background: rgba(255, 255, 255, 0.06);
}
html.dark .tl-other-proj {
    color: #94a3b8;
}
html.dark .tl-none {
    color: #64748b;
}
</style>
