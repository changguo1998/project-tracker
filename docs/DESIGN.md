# 架构与实现

> 状态：已实现。本文按当前代码（2026-12-17）整理，描述实际架构、数据模型与接口契约；后端已迁至 TypeScript（`server/server.ts`），容器部署已移除。
> 2026-09 的实施拆解与当时冻结的契约见 [`IMPLEMENTATION-PLAN.md`](IMPLEMENTATION-PLAN.md)，该文已归档，不再代表现状。

## 1. 目标与边界

- 多设备访问同一地址，共享同一份数据；数据落盘 `./server/data/tracker.db`，重启不丢。
- 单用户 / 小团队：共享口令鉴权，不做账号体系与权限分级。
- 冲突模型：Last-Write-Wins，整条记录覆盖。
- 不做：实时推送 / 轮询、离线写队列、字段级合并。

## 2. 架构

```text
浏览器 ──HTTP──▶ 主机 :8080（systemd 托管的 Node 进程）
                   ├─ Express
                   │   ├─ /api/*    REST + Bearer 鉴权
                   │   └─ dist/     静态托管 + SPA fallback
                   └─ node:sqlite → server/data/tracker.db
```

- 前端在宿主机 `pnpm build` 产出 `dist/`，由 `server/server.ts` 直接托管；不使用容器，`deploy/install.sh` 负责装 systemd 单元与每日备份定时器。
- 数据流：前端调 API → 服务端写 SQLite → 前端重新拉 `/api/state` 覆盖本地状态（不做乐观更新）。

## 3. 技术栈

| 层   | 选型                                                                        |
| ---- | --------------------------------------------------------------------------- |
| 前端 | Vue 3.5、TypeScript 5.9、Vite 8、Vuetify 4、@mdi/font                       |
| 后端 | Node 24、TypeScript（原生类型擦除直接运行）、Express 4、`node:sqlite`（`DatabaseSync`） |
| 构建 | 前端 `vue-tsc -b && vite build`；后端 `tsc -p server/tsconfig.json --noEmit`；包管理 pnpm 11 |
| 部署 | 裸机 Node 进程 + systemd（`deploy/install.sh`），不使用容器                 |

## 4. 数据模型

SQLite 两张表，ID 全部由服务端 `crypto.randomUUID()` 生成。

### projects

| 字段        | 类型      | 说明                                                           |
| ----------- | --------- | -------------------------------------------------------------- |
| `id`        | TEXT PK   | UUID                                                           |
| `parentID`  | TEXT NULL | 根项目为 NULL                                                  |
| `name`      | TEXT      | 项目名                                                         |
| `level`     | INTEGER   | 服务端按 `parentID` 深度计算，根为 0                           |
| `status`    | TEXT      | `plan` / `progress` / `failed` / `done` / `delay`，默认 `plan` |
| `updatedAt` | TEXT      | ISO 时间                                                       |

### logs

| 字段                    | 类型      | 说明            |
| ----------------------- | --------- | --------------- |
| `id`                    | TEXT PK   | UUID            |
| `projectID`             | TEXT      | 所属项目        |
| `date`                  | TEXT      | `YYYY-MM-DD`    |
| `summary`               | TEXT      | 摘要，默认空串  |
| `detail`                | TEXT      | 详情，默认空串  |
| `category`              | TEXT NULL | 单选分类        |
| `tags`                  | TEXT      | JSON 字符串数组 |
| `timeStart` / `timeEnd` | TEXT NULL | `HH:mm`，不跨天 |
| `done`                  | INTEGER   | 0/1             |
| `urgent`                | INTEGER   | 0/1             |
| `important`             | INTEGER   | 0/1             |
| `updatedAt`             | TEXT      | ISO 时间        |

- 同一项目同一天允许多条日志，接口不做唯一约束。
- `children` 不落库，由 `parentID` 派生；筛选、展开等 UI 状态只存在浏览器内存。
- 启动时 `CREATE TABLE IF NOT EXISTS`，再用 `PRAGMA table_info` 补齐缺失列（`logs` 的 `category`、`tags`、`timeStart`、`timeEnd`、`done`、`urgent`、`important`，`projects` 的 `status`），对旧库幂等。
- `logs` 表保留历史 `status` 列，接口不读写。

## 5. API

所有 `/api/*` 需要 `Authorization: Bearer <TOKEN>`，不匹配返回 `401 {"error":"unauthorized"}`。
请求与响应均为 JSON，错误统一 `{"error": string}`；非法 JSON body 返回 `400 {"error":"invalid JSON"}`。

| 方法   | 路径                | 请求体                                                                                                     | 成功响应                                                                   |
| ------ | ------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| GET    | `/api/state`        | —                                                                                                          | `200 {projects, logs}` 全量快照（projects 按 `name`、logs 按 `date` 排序） |
| POST   | `/api/projects`     | `{parentID?, name, status?}`                                                                               | `201 {id, project}`                                                        |
| PATCH  | `/api/projects/:id` | `{name?, status?}`，至少一项                                                                               | `200 {project}`                                                            |
| DELETE | `/api/projects/:id` | —                                                                                                          | `200 {deleted: n}`，单事务级联删除子树与关联日志                           |
| POST   | `/api/logs`         | `{projectID, date, summary?, detail?, category?, tags?, timeStart?, timeEnd?, done?, urgent?, important?}` | `201 {id, log}`                                                            |
| PATCH  | `/api/logs/:id`     | 上述可选字段（含 `date`，不含 `projectID`）                                                                | `200 {log}`                                                                |
| DELETE | `/api/logs/:id`     | —                                                                                                          | `200 {deleted: 1}`                                                         |

校验规则：

- `name` 去空白后非空（创建与改名均校验）；创建时 `parentID` 必须指向已存在项目，否则 400。
- 创建项目时 `level` 由服务端按父级深度 +1 计算，客户端传值被忽略。
- 项目 `status` 白名单：`plan` / `progress` / `failed` / `done` / `delay`。
- `date` 必须是非空字符串（前端固定 `YYYY-MM-DD`）。
- `tags` 必须是字符串数组；`category` 必须是字符串或 null。
- `timeStart` / `timeEnd` 必须是 `HH:mm`；两者同时存在时 `timeEnd` 不得早于 `timeStart`。
- `done` / `urgent` / `important` 必须是布尔值。
- PATCH 空对象返回 400；目标不存在返回 404。
- `dist` 存在时，未注册的 GET 路径由 SPA fallback 返回 `index.html`。

## 6. 前端

- `src/App.vue` 单文件承载界面、派生状态与样式；`src/api.ts` 是唯一网络出口（自动带 Bearer）；`src/types/main.ts` 定义 `TaskStatus`、`ApiProject`、`ApiLog`，后端 `server/server.ts` 以 `import type` 复用同一份类型，接口契约只有一处定义。
- 启动：`onMounted` 调 `getState()`；每次增删改后重新 `load()`，以服务端数据为准；失败在页面顶部 `v-alert` 提示。
- 表格：行 = 勾选的根项目及其展开的一级子项目，列 = 日期；`MAX_DEPTH = 1`，更深层级可入库但不展示。项目列冻结在左侧，日期列宽 96px，超出横向滚动。
- 日期窗（横轴，自左向右递增）：过去 13 天（远→近）+ 今天 + 未来 `futureDays`（0 / 3 / 5 / 7 / 10 / 14，默认 7）。
- 单元格：显示该日该项目的最后一条日志，多条时显示 `+N`；空单元格点击新增，单条点击编辑，多条打开当日列表。
- 单日时间轴：点击日期列头，在表格下方展开整宽面板；横轴 08:00–18:00，按可见项目分行，有起止时间的日志按位置画横条，重叠时纵向错开；窗口外或无起止时间的归入「其他」；点轨道空白按 `precision`（10 / 15 / 30 分钟，默认 30）吸附新增。
- 视觉：每个根项目分配一个色相，子级更浅；卡片左侧色条按四象限（紧急+重要红、重要蓝、紧急黄、其余绿）；深色模式存 localStorage。
- 无 Pinia、无路由、无组件拆分；「随机生成数据」「清空」是测试工具，直接走 API。

## 7. 鉴权与令牌

- 服务端要求 `TOKEN`，缺失时启动即退出。
- 前端令牌由 Vite 在构建期注入 `import.meta.env.VITE_API_TOKEN`，随 bundle 发布，浏览器可见；公网必须 HTTPS。
- `VITE_API_TOKEN` 与 `TOKEN` 必须相同。
- 轮换：同时修改两个变量 → `pnpm build` → 改 `/etc/project-tracker.env` 的 `TOKEN` → `systemctl restart project-tracker`。

## 8. 部署形态

- `deploy/install.sh`：校验环境（systemd、node、`node:sqlite`、`.env` 两个变量、`dist/`），写 `/etc/project-tracker.env`（`TOKEN` / `DB_PATH` / `PORT`，权限 600），生成并启用 `project-tracker.service` 与 `project-tracker-backup.{service,timer}`，最后轮询 `/api/state` 做健康检查。
- `deploy/backup.mjs`：用 `node:sqlite` 的 `backup()` 做一致性快照，按 `BACKUP_KEEP` 轮转；定时器每天 03:30，`Persistent=true`。
- 容器相关文件（`Dockerfile` / `docker-compose.yml` / `.dockerignore`）已移除。
- 详细步骤、局域网 / WireGuard 访问、令牌轮换、备份恢复与排障见 [`DEPLOY.md`](DEPLOY.md)。

## 9. 一致性与已知限制

- LWW 整条覆盖：并发修改同一条记录会丢失一方改动。
- 无实时同步：其他设备需刷新页面才能看到变化。
- 前端写操作逐条串行请求（示例数据、清空时明显），数据量大时较慢。
- 表格只展示一级子项目。
- 共享口令是弱认证，且令牌存在于前端 bundle。
- 无服务端分页：`GET /api/state` 返回全部数据。
- 后端类型只在编译期生效（`tsc --noEmit`），Node 运行时做类型擦除；请求体仍靠运行时 `typeof` / 正则 / 白名单校验。
