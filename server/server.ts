import express, {
  type ErrorRequestHandler,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import crypto from "node:crypto";
import path from "node:path";
import fs from "node:fs";
import pino from "pino";
import { pinoHttp } from "pino-http";
import type { ApiLog, ApiProject, TaskStatus } from "../src/types/main.ts";

const logger = pino({ level: process.env.LOG_LEVEL ?? "info" });

// TOKEN fail-fast：必须在任何 DB 初始化/服务启动之前
const TOKEN = process.env.TOKEN;
if (!TOKEN) {
  logger.fatal("TOKEN required");
  process.exit(1);
}

/** logs 表的原始行：tags 是 JSON 字符串，布尔列是 0/1/NULL */
interface LogRow {
  id: string;
  projectID: string;
  date: string;
  summary: string;
  detail: string;
  category: string | null;
  tags: string | null;
  timeStart: string | null;
  timeEnd: string | null;
  done: number | null;
  urgent: number | null;
  important: number | null;
}

// ---------- DB ----------
const DB_PATH = process.env.DB_PATH || "./server/data/tracker.db";
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec("PRAGMA foreign_keys = ON");

db.exec(`CREATE TABLE IF NOT EXISTS projects(
  id TEXT PRIMARY KEY,
  parentID TEXT REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT,
  level INTEGER,
  status TEXT,
  updatedAt TEXT
)`);
db.exec(`CREATE TABLE IF NOT EXISTS logs(
  id TEXT PRIMARY KEY,
  projectID TEXT REFERENCES projects(id) ON DELETE CASCADE,
  date TEXT,
  summary TEXT,
  detail TEXT,
  category TEXT,
  tags TEXT,
  timeStart TEXT,
  timeEnd TEXT,
  done INTEGER,
  urgent INTEGER,
  important INTEGER,
  updatedAt TEXT
)`);

// 幂等迁移：老库（无 category/tags 列）补齐字段
const logCols = db
  .prepare("PRAGMA table_info(logs)")
  .all()
  .map((c) => c.name);
if (!logCols.includes("category"))
  db.exec("ALTER TABLE logs ADD COLUMN category TEXT");
if (!logCols.includes("tags")) db.exec("ALTER TABLE logs ADD COLUMN tags TEXT");
if (!logCols.includes("timeStart"))
  db.exec("ALTER TABLE logs ADD COLUMN timeStart TEXT");
if (!logCols.includes("timeEnd"))
  db.exec("ALTER TABLE logs ADD COLUMN timeEnd TEXT");
if (!logCols.includes("done"))
  db.exec("ALTER TABLE logs ADD COLUMN done INTEGER");
if (!logCols.includes("urgent"))
  db.exec("ALTER TABLE logs ADD COLUMN urgent INTEGER");
if (!logCols.includes("important"))
  db.exec("ALTER TABLE logs ADD COLUMN important INTEGER");

// 幂等迁移：老库 projects 无 status 列则补齐
const projCols = db
  .prepare("PRAGMA table_info(projects)")
  .all()
  .map((c) => c.name);
if (!projCols.includes("status"))
  db.exec("ALTER TABLE projects ADD COLUMN status TEXT");

// 幂等迁移：老库无外键（且 logs 残留 status 列）时按 SQLite 标准流程重建表。
// 重建在事务内进行，发现孤儿数据则整体回滚、保留原结构，不丢数据。
const LOG_SELECT =
  "id, projectID, date, summary, detail, category, tags, timeStart, timeEnd, done, urgent, important";
const LOG_COLS = `${LOG_SELECT}, updatedAt`;
const hasForeignKey = (table: string): boolean =>
  db.prepare(`PRAGMA foreign_key_list(${table})`).all().length > 0;

// 事务包装
function tx<T>(fn: () => T): T {
  db.exec("BEGIN");
  try {
    const r = fn();
    db.exec("COMMIT");
    return r;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

if (!hasForeignKey("projects") || !hasForeignKey("logs")) {
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    tx(() => {
      db.exec(`CREATE TABLE projects_fk(
        id TEXT PRIMARY KEY,
        parentID TEXT REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT,
        level INTEGER,
        status TEXT,
        updatedAt TEXT
      )`);
      db.exec(`INSERT INTO projects_fk(id, parentID, name, level, status, updatedAt)
               SELECT id, parentID, name, level, status, updatedAt FROM projects`);
      db.exec("DROP TABLE projects");
      db.exec("ALTER TABLE projects_fk RENAME TO projects");

      db.exec(`CREATE TABLE logs_fk(
        id TEXT PRIMARY KEY,
        projectID TEXT REFERENCES projects(id) ON DELETE CASCADE,
        date TEXT,
        summary TEXT,
        detail TEXT,
        category TEXT,
        tags TEXT,
        timeStart TEXT,
        timeEnd TEXT,
        done INTEGER,
        urgent INTEGER,
        important INTEGER,
        updatedAt TEXT
      )`);
      db.exec(`INSERT INTO logs_fk(${LOG_COLS}) SELECT ${LOG_COLS} FROM logs`);
      db.exec("DROP TABLE logs");
      db.exec("ALTER TABLE logs_fk RENAME TO logs");

      if (db.prepare("PRAGMA foreign_key_check").all().length > 0) {
        throw new Error("存在孤儿数据");
      }
    });
    logger.info("旧库已重建表并启用外键约束");
  } catch (e) {
    logger.warn({ err: e }, "外键迁移未执行，保留原表结构");
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
}

db.exec(
  "CREATE INDEX IF NOT EXISTS idx_logs_project_date ON logs(projectID, date)",
);
db.exec("CREATE INDEX IF NOT EXISTS idx_projects_parent ON projects(parentID)");

// 存量数据默认状态
db.exec("UPDATE projects SET status = 'plan' WHERE status IS NULL");

const VALID_STATUS = new Set<TaskStatus>([
  "plan",
  "progress",
  "failed",
  "done",
  "delay",
]);
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const now = (): string => new Date().toISOString();
const bodyError = (msg: string): { error: string } => ({ error: msg });

/** Express 5 的路由参数可能是 string[]（通配符），这里统一取单值 */
function idParam(req: Request): string {
  const { id } = req.params;
  return Array.isArray(id) ? id[0] : id;
}

// ---------- app ----------
const app = express();
app.use(express.json());
app.use(pinoHttp({ logger }));

// 健康检查：免鉴权，供 systemd / 监控使用
app.get("/healthz", (_req: Request, res: Response) => {
  res.status(200).json({ ok: true });
});

// 鉴权（仅 /api）：常量时间比较，不匹配 401 短路，不落库
app.use("/api", (req, res, next) => {
  const given = Buffer.from(req.get("Authorization") ?? "");
  const expected = Buffer.from(`Bearer ${TOKEN}`);
  if (
    given.length !== expected.length ||
    !crypto.timingSafeEqual(given, expected)
  ) {
    return res.status(401).json(bodyError("unauthorized"));
  }
  next();
});

// ---------- API 路由 ----------

// GET /api/state
app.get("/api/state", (_req: Request, res: Response) => {
  const projects = db
    .prepare(
      "SELECT id, parentID, name, level, status FROM projects ORDER BY name",
    )
    .all() as unknown as ApiProject[];
  const parseTags = (t: string | null): string[] => {
    if (t == null) return [];
    try {
      const a: unknown = JSON.parse(t);
      return Array.isArray(a) ? a : [];
    } catch {
      return [];
    }
  };
  const logs: ApiLog[] = (
    db
      .prepare(`SELECT ${LOG_SELECT} FROM logs ORDER BY date, rowid`)
      .all() as unknown as LogRow[]
  ).map((l) => ({
    ...l,
    tags: parseTags(l.tags),
    done: !!l.done,
    urgent: !!l.urgent,
    important: !!l.important,
  }));
  res.json({ projects, logs });
});

// POST /api/projects
app.post("/api/projects", (req: Request, res: Response) => {
  const b = req.body || {};
  if (typeof b !== "object" || Array.isArray(b))
    return res.status(400).json(bodyError("name: 必须是对象"));
  if (typeof b.name !== "string" || b.name.trim() === "") {
    return res.status(422).json(bodyError("name: 必填字符串"));
  }
  if (
    b.parentID !== null &&
    b.parentID !== undefined &&
    typeof b.parentID !== "string"
  ) {
    return res.status(422).json(bodyError("parentID: 类型错误"));
  }

  let level = 0;
  if (b.parentID !== null && b.parentID !== undefined && b.parentID !== "") {
    const parent = db
      .prepare("SELECT level FROM projects WHERE id = ?")
      .get(b.parentID);
    if (!parent)
      return res
        .status(422)
        .json(bodyError(`parentID: 项目 ${b.parentID} 不存在`));
    level = (parent.level as number) + 1;
  } else {
    b.parentID = null; // 缺失/空/显式 null 一律视为根级
  }

  if (
    b.status !== undefined &&
    (typeof b.status !== "string" || !VALID_STATUS.has(b.status))
  )
    return res.status(422).json(bodyError("invalid status"));

  const id = crypto.randomUUID();
  const status: TaskStatus = b.status ?? "plan";
  db.prepare(
    "INSERT INTO projects(id, parentID, name, level, status, updatedAt) VALUES (?,?,?,?,?,?)",
  ).run(id, b.parentID, b.name, level, status, now());
  const project: ApiProject = {
    id,
    parentID: b.parentID,
    name: b.name,
    level,
    status,
  };
  res.status(201).json(project);
});

// PATCH /api/projects/:id（name / status 均可选，至少一项）
app.patch("/api/projects/:id", (req: Request, res: Response) => {
  const b = req.body || {};
  if (typeof b !== "object" || Array.isArray(b))
    return res.status(400).json(bodyError("name: 必须是对象"));
  if (Object.keys(b).length === 0)
    return res.status(400).json(bodyError("无字段可更新"));

  const fields: Record<string, unknown> = {};
  if ("name" in b) fields.name = b.name;
  if ("status" in b) fields.status = b.status;
  if (Object.keys(fields).length === 0)
    return res.status(400).json(bodyError("无字段可更新"));
  if (
    "name" in fields &&
    (typeof fields.name !== "string" || fields.name.trim() === "")
  ) {
    return res.status(422).json(bodyError("name: 必填字符串"));
  }
  if ("status" in fields && !VALID_STATUS.has(fields.status as TaskStatus)) {
    return res.status(422).json(bodyError("invalid status"));
  }

  const existing = db
    .prepare("SELECT * FROM projects WHERE id = ?")
    .get(idParam(req));
  if (!existing) return res.status(404).json(bodyError("not found"));

  const assignments = Object.keys(fields)
    .map((k) => `${k} = ?`)
    .join(", ");
  db.prepare(
    `UPDATE projects SET ${assignments}, updatedAt = ? WHERE id = ?`,
  ).run(...(Object.values(fields) as SQLInputValue[]), now(), idParam(req));
  const project = db
    .prepare(
      "SELECT id, parentID, name, level, status FROM projects WHERE id = ?",
    )
    .get(idParam(req)) as unknown as ApiProject;
  res.json(project);
});

// DELETE /api/projects/:id（单事务级联删子树 + 关联 logs）
app.delete("/api/projects/:id", (req: Request, res: Response) => {
  const root = db
    .prepare("SELECT id FROM projects WHERE id = ?")
    .get(idParam(req));
  if (!root) return res.status(404).json(bodyError("not found"));

  tx(() => {
    const ids = (
      db
        .prepare(
          `WITH RECURSIVE subtree(id) AS (
        SELECT id FROM projects WHERE id = ?
        UNION ALL
        SELECT p.id FROM projects p JOIN subtree s ON p.parentID = s.id
      ) SELECT id FROM subtree`,
        )
        .all(idParam(req)) as unknown as { id: string }[]
    ).map((r) => r.id);

    const ph = ids.map(() => "?").join(",");
    db.prepare(`DELETE FROM logs WHERE projectID IN (${ph})`).run(...ids);
    db.prepare(`DELETE FROM projects WHERE id IN (${ph})`).run(...ids);
  });
  res.status(204).end();
});

// POST /api/logs
app.post("/api/logs", (req: Request, res: Response) => {
  const b = req.body || {};
  if (typeof b !== "object" || Array.isArray(b))
    return res.status(400).json(bodyError("projectID: 必须是对象"));

  if (typeof b.projectID !== "string" || b.projectID === "") {
    return res.status(422).json(bodyError("projectID: 必填字符串"));
  }
  if (!db.prepare("SELECT id FROM projects WHERE id = ?").get(b.projectID)) {
    return res
      .status(422)
      .json(bodyError(`projectID: 项目 ${b.projectID} 不存在`));
  }
  if (typeof b.date !== "string" || !DATE_RE.test(b.date)) {
    return res.status(422).json(bodyError("date: 格式应为 YYYY-MM-DD"));
  }
  if (b.summary !== undefined && typeof b.summary !== "string")
    return res.status(422).json(bodyError("summary: 类型错误"));
  if (b.detail !== undefined && typeof b.detail !== "string")
    return res.status(422).json(bodyError("detail: 类型错误"));
  const id = crypto.randomUUID();
  if (
    b.category !== undefined &&
    b.category !== null &&
    typeof b.category !== "string"
  )
    return res.status(422).json(bodyError("category: 类型错误"));
  if (
    b.tags !== undefined &&
    (!Array.isArray(b.tags) ||
      b.tags.some((t: unknown) => typeof t !== "string"))
  )
    return res.status(422).json(bodyError("tags: 字符串数组"));
  if (
    b.timeStart !== undefined &&
    b.timeStart !== null &&
    (typeof b.timeStart !== "string" || !TIME_RE.test(b.timeStart))
  )
    return res.status(422).json(bodyError("timeStart: 格式应为 HH:mm"));
  if (
    b.timeEnd !== undefined &&
    b.timeEnd !== null &&
    (typeof b.timeEnd !== "string" || !TIME_RE.test(b.timeEnd))
  )
    return res.status(422).json(bodyError("timeEnd: 格式应为 HH:mm"));
  if (b.timeStart && b.timeEnd && b.timeEnd < b.timeStart)
    return res.status(422).json(bodyError("timeEnd: 不能早于 timeStart"));
  if (b.done !== undefined && typeof b.done !== "boolean")
    return res.status(422).json(bodyError("done: 布尔"));
  if (b.urgent !== undefined && typeof b.urgent !== "boolean")
    return res.status(422).json(bodyError("urgent: 布尔"));
  if (b.important !== undefined && typeof b.important !== "boolean")
    return res.status(422).json(bodyError("important: 布尔"));

  const summary = b.summary ?? "";
  const detail = b.detail ?? "";
  const category = b.category ?? null;
  const tags = JSON.stringify(b.tags ?? []);
  const timeStart = b.timeStart ?? null;
  const timeEnd = b.timeEnd ?? null;
  const done = b.done ? 1 : 0;
  const urgent = b.urgent ? 1 : 0;
  const important = b.important ? 1 : 0;
  db.prepare(
    "INSERT INTO logs(id, projectID, date, summary, detail, category, tags, timeStart, timeEnd, done, urgent, important, updatedAt) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
  ).run(
    id,
    b.projectID,
    b.date,
    summary,
    detail,
    category,
    tags,
    timeStart,
    timeEnd,
    done,
    urgent,
    important,
    now(),
  );
  const log: ApiLog = {
    id,
    projectID: b.projectID,
    date: b.date,
    summary,
    detail,
    category,
    tags: b.tags ?? [],
    timeStart,
    timeEnd,
    done: b.done ?? false,
    urgent: b.urgent ?? false,
    important: b.important ?? false,
  };
  res.status(201).json(log);
});

// PATCH /api/logs/:id（覆盖语义：提供哪些字段就覆盖哪些）
app.patch("/api/logs/:id", (req: Request, res: Response) => {
  const b = req.body || {};
  if (typeof b !== "object" || Array.isArray(b))
    return res.status(400).json(bodyError("status: 必须是对象"));
  if (Object.keys(b).length === 0)
    return res.status(400).json(bodyError("无字段可更新"));

  const existing = db
    .prepare("SELECT * FROM logs WHERE id = ?")
    .get(idParam(req));
  if (!existing) return res.status(404).json(bodyError("not found"));

  const fields: Record<string, unknown> = {};
  for (const key of [
    "date",
    "summary",
    "detail",
    "category",
    "tags",
    "timeStart",
    "timeEnd",
    "done",
    "urgent",
    "important",
  ]) {
    if (key in b) fields[key] = b[key];
  }
  if (
    "date" in fields &&
    (typeof fields.date !== "string" || !DATE_RE.test(fields.date))
  ) {
    return res.status(422).json(bodyError("date: 格式应为 YYYY-MM-DD"));
  }
  if (
    "summary" in fields &&
    fields.summary !== null &&
    typeof fields.summary !== "string"
  ) {
    return res.status(422).json(bodyError("summary: 类型错误"));
  }
  if (
    "detail" in fields &&
    fields.detail !== null &&
    typeof fields.detail !== "string"
  ) {
    return res.status(422).json(bodyError("detail: 类型错误"));
  }

  if (
    "category" in fields &&
    fields.category !== null &&
    typeof fields.category !== "string"
  )
    return res.status(422).json(bodyError("category: 类型错误"));
  if (
    "tags" in fields &&
    (!Array.isArray(fields.tags) ||
      fields.tags.some((t: unknown) => typeof t !== "string"))
  )
    return res.status(422).json(bodyError("tags: 字符串数组"));
  if (
    "timeStart" in fields &&
    fields.timeStart !== null &&
    (typeof fields.timeStart !== "string" || !TIME_RE.test(fields.timeStart))
  )
    return res.status(422).json(bodyError("timeStart: 格式应为 HH:mm"));
  if (
    "timeEnd" in fields &&
    fields.timeEnd !== null &&
    (typeof fields.timeEnd !== "string" || !TIME_RE.test(fields.timeEnd))
  )
    return res.status(422).json(bodyError("timeEnd: 格式应为 HH:mm"));
  if (
    fields.timeStart &&
    fields.timeEnd &&
    (fields.timeEnd as string) < (fields.timeStart as string)
  )
    return res.status(422).json(bodyError("timeEnd: 不能早于 timeStart"));
  if ("done" in fields && typeof fields.done !== "boolean")
    return res.status(422).json(bodyError("done: 布尔"));
  if ("urgent" in fields && typeof fields.urgent !== "boolean")
    return res.status(422).json(bodyError("urgent: 布尔"));
  if ("important" in fields && typeof fields.important !== "boolean")
    return res.status(422).json(bodyError("important: 布尔"));
  if ("tags" in fields) fields.tags = JSON.stringify(fields.tags);
  if ("done" in fields) fields.done = fields.done ? 1 : 0;
  if ("urgent" in fields) fields.urgent = fields.urgent ? 1 : 0;
  if ("important" in fields) fields.important = fields.important ? 1 : 0;

  const assignments = Object.keys(fields)
    .map((k) => `${k} = ?`)
    .join(", ");
  db.prepare(`UPDATE logs SET ${assignments}, updatedAt = ? WHERE id = ?`).run(
    ...(Object.values(fields) as SQLInputValue[]),
    now(),
    idParam(req),
  );
  const row = db
    .prepare(`SELECT ${LOG_SELECT} FROM logs WHERE id = ?`)
    .get(idParam(req)) as unknown as LogRow;
  let tagsArr: string[] = [];
  try {
    const a: unknown = JSON.parse(row.tags as string);
    if (Array.isArray(a)) tagsArr = a;
  } catch {
    // 历史脏数据，按空标签处理
  }
  const log: ApiLog = {
    ...row,
    tags: tagsArr,
    done: !!row.done,
    urgent: !!row.urgent,
    important: !!row.important,
  };
  res.json(log);
});

// DELETE /api/logs/:id
app.delete("/api/logs/:id", (req: Request, res: Response) => {
  const existing = db
    .prepare("SELECT id FROM logs WHERE id = ?")
    .get(idParam(req));
  if (!existing) return res.status(404).json(bodyError("not found"));
  db.prepare("DELETE FROM logs WHERE id = ?").run(idParam(req));
  res.status(204).end();
});

// ---------- 静态托管 + SPA fallback（API 之后） ----------
const DIST_DIR = path.resolve(import.meta.dirname, "../dist");
if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR));
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith("/api/")) return next();
    res.sendFile(path.join(DIST_DIR, "index.html"));
  });
} else {
  logger.warn({ dist: DIST_DIR }, "dist 不存在，仅 API 可用");
}

// 未匹配的 /api 路径统一 404 JSON
app.use("/api", (_req: Request, res: Response) => {
  res.status(404).json(bodyError("not found"));
});

// 非法 JSON body 统一 400 JSON 错误体
const jsonErrorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  if (err && err.type === "entity.parse.failed") {
    return res.status(400).json(bodyError("invalid JSON"));
  }
  next(err);
};
app.use(jsonErrorHandler);

// ---------- 启动与优雅退出 ----------
const PORT = process.env.PORT || 3000;
const server = app.listen(PORT, () => {
  logger.info({ port: PORT }, "project-tracker server listening");
  if (fs.existsSync(DIST_DIR))
    logger.info({ dist: DIST_DIR }, "serving static");
});

function shutdown(signal: string): void {
  logger.info({ signal }, "shutting down");
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
