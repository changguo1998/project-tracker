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
浏览器 ──HTTP──▶ 主机 :9425（用户级 systemd 托管的 Node 进程）
                   ├─ Express
                   │   ├─ /api/*    REST + Bearer 鉴权
                   │   └─ dist/     静态托管 + SPA fallback
                   └─ node:sqlite → server/data/tracker.db
```

- 前端在宿主机 `pnpm build` 产出 `dist/`，由 `server/server.ts` 直接托管；不使用容器，`deploy/install.sh` 负责装用户级 systemd 单元（`~/.config/systemd/user/`）与每日备份定时器，全程无需 sudo。
- 数据流：前端调 API → 服务端写 SQLite → 前端重新拉 `/api/state` 覆盖本地状态（不做乐观更新）。

## 3. 技术栈

| 层   | 选型                                                                                                      |
| ---- | --------------------------------------------------------------------------------------------------------- |
| 前端 | Vue 3.5、TypeScript 5.9、Vite 8、Vuetify 4、@mdi/font                                                     |
| 后端 | Node 24、TypeScript（原生类型擦除直接运行）、Express 5、`node:sqlite`（`DatabaseSync`）、pino / pino-http |
| 构建 | `pnpm build` = 后端 `tsc --noEmit` + `vue-tsc -b` + `vite build`；包管理 pnpm 11（前后端同一个包）        |
| 质量 | ESLint（含 Vue 模板规则）+ Prettier + Vitest 单测 + GitHub Actions CI                                     |
| 部署 | 裸机 Node 进程 + 用户级 systemd（`deploy/install.sh`，无需 sudo），不使用容器                             |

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
- 外键：`projects.parentID → projects.id`、`logs.projectID → projects.id`，均 `ON DELETE CASCADE`，启动时 `PRAGMA foreign_keys = ON`。应用层删除仍在单事务内用递归 CTE 显式级联，外键是第二道保险。
- 索引：`idx_logs_project_date (projectID, date)`、`idx_projects_parent (parentID)`。
- 启动时 `CREATE TABLE IF NOT EXISTS`，再用 `PRAGMA table_info` 补齐缺失列（`logs` 的 `category`、`tags`、`timeStart`、`timeEnd`、`done`、`urgent`、`important`，`projects` 的 `status`），对旧库幂等。
- 旧库无外键时按 SQLite 标准流程重建两张表（建新表 → 拷数据 → 删旧表 → 改名），顺带去掉 `logs` 的历史 `status` 列。重建在事务内进行，`PRAGMA foreign_key_check` 发现孤儿数据则整体回滚、保留原结构并告警，不丢数据。

## 5. API

所有 `/api/*` 需要 `Authorization: Bearer <TOKEN>`（常量时间比较），不匹配返回 `401 {"error":"unauthorized"}`。
请求与响应均为 JSON，错误统一 `{"error": string}`；非法 JSON body 返回 `400 {"error":"invalid JSON"}`；未匹配的 `/api` 路径返回 `404 {"error":"not found"}`。
`GET /healthz` 免鉴权，返回 `200 {"ok":true}`，供 systemd 与监控使用。

| 方法   | 路径                | 请求体                                                                                                     | 成功响应                                                                          |
| ------ | ------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| GET    | `/api/state`        | —                                                                                                          | `200 {projects, logs}` 全量快照（projects 按 `name`、logs 按 `date, rowid` 排序） |
| POST   | `/api/projects`     | `{parentID?, name, status?}`                                                                               | `201` + 项目对象                                                                  |
| PATCH  | `/api/projects/:id` | `{name?, status?}`，至少一项                                                                               | `200` + 项目对象                                                                  |
| DELETE | `/api/projects/:id` | —                                                                                                          | `204`，单事务级联删除子树与关联日志                                               |
| POST   | `/api/logs`         | `{projectID, date, summary?, detail?, category?, tags?, timeStart?, timeEnd?, done?, urgent?, important?}` | `201` + 日志对象                                                                  |
| PATCH  | `/api/logs/:id`     | 上述可选字段（含 `date`，不含 `projectID`）                                                                | `200` + 日志对象                                                                  |
| DELETE | `/api/logs/:id`     | —                                                                                                          | `204`                                                                             |

校验规则（字段校验失败统一 `422`，请求体结构错误 `400`）：

- `name` 去空白后非空（创建与改名均校验）；创建时 `parentID` 必须指向已存在项目，否则 422。
- 创建项目时 `level` 由服务端按父级深度 +1 计算，客户端传值被忽略。
- 项目 `status` 白名单：`plan` / `progress` / `failed` / `done` / `delay`。
- `date` 必须匹配 `YYYY-MM-DD`。
- `tags` 必须是字符串数组；`category` 必须是字符串或 null。
- `timeStart` / `timeEnd` 必须是 `HH:mm`；两者同时存在时 `timeEnd` 不得早于 `timeStart`。
- `done` / `urgent` / `important` 必须是布尔值。
- PATCH 空对象返回 400；目标不存在返回 404。
- `dist` 存在时，非 `/api` 的未匹配路径由 SPA fallback 返回 `index.html`；未匹配的 `/api` 路径返回 404 JSON。

## 6. 前端

- `src/App.vue` 承载界面与派生状态；纯逻辑抽到 `src/lib/`（`datetime` 日期范围、`logIndex` 日志索引、`timeline` 时间轴几何、`palette` 配色、`sampleData` 示例数据池），各自带 Vitest 单测。`src/api.ts` 是唯一网络出口（自动带 Bearer）；`src/types/main.ts` 定义 `TaskStatus`、`ApiProject`、`ApiLog`，后端 `server/server.ts` 以 `import type` 复用同一份类型，接口契约只有一处定义。
- 启动：`onMounted` 调 `getState()`；每次增删改后重新 `load()`，以服务端数据为准；失败在页面顶部 `v-alert` 提示。
- 日志按 `(projectID, date)` 与按 `date` 建索引（`computed`），单元格查询是 O(1) 查表，不再每格全量 `filter`；项目树同样用 `projectById` / `childrenByParent` 索引。
- 表格：行 = 勾选的根项目及其展开的一级子项目，列 = 日期；`MAX_DEPTH = 1`，新建项目时父级候选也只列 `level < MAX_DEPTH` 的项目，避免建出看不见的层级。项目列冻结在左侧（默认 190px，窄屏 132 / 104px）；表格 `table-layout: fixed` + `width: 100%`，日期列均分剩余宽度，容器 `overflow-x: hidden`，**没有横向滚动条**。
- 项目列宽可调：拖动列头右缘的把手（`role="separator"`，`aria-valuenow/min/max`，左右方向键 ±8px，双击复位）。宽度写入表格上的 `--proj-w`，CSS 用 `var(--proj-w, 断点默认值)`，未拖动时仍随断点走。钳制在 96px ~ `窗格宽 − 3 × 最小列宽`（保证日期区至少 3 列），每次调整同步重算 `colsVisible`。宽度不跨会话记忆。
- 项目行：点项目名或左侧箭头折叠/展开子级；只有「有子级且 `level < MAX_DEPTH`」的行可点（其余行的名称是纯文本）。编辑 / 新建子项目 / 删除在行尾「⋯」菜单里，编辑弹窗改名称与状态。
- 新建根项目：点表格「项目 +」列标题（`role="button"`，回车/空格同效）；工具栏不再放新建按钮。库为空时表格不渲染，改由空状态里的「新建项目」按钮兜底。
- 显示范围（横轴，自左向右递增）：由两个参数决定——`rangeStart`（起始日相对今天的天数偏移）与 `colsVisible`（可见列数）。`dates = buildDateRange(rangeStart, rangeStart + colsVisible - 1)`，不预设过去/未来上限。
- `colsVisible` 由窗格宽度实算：`floor((容器宽 − 项目列宽) / --col-min)`，`--col-min` 为 96px（窄屏 76 / 64px），下限 3 列；`ResizeObserver` 监听窗格尺寸变化重算。列宽随即可见列数均分，恰好填满，不留空隙也不溢出。
- 日期导航：表格下方一条导航栏，左右两角各两个按钮——外侧 `«` `»` 翻页（平移 `colsVisible`，整屏不重叠），内侧 `‹` `›` 平移 `STEP = 7` 天；都只改 `rangeStart`，可无限往过去或未来翻。「跳转」下拉（今天 / +3 / +5 / +7 / +10 / +14 天）把 `rangeStart` 设为 `n - 1`，使目标日落在可见第 2 列。初始 `rangeStart = -1`，即「昨天打头、今天第 2 列」。范围不跨会话记忆，每次打开都回到今天。
- 当前范围以 `12-16 → 12-26` 形式居中显示在导航栏两角之间，随平移与窗口尺寸实时更新；展开当日时间轴时，导航栏仍夹在表格网格与时间轴之间。
- 单元格：显示该日该项目的最后一条日志，多条时显示 `+N`；空单元格点击新增，单条点击编辑，多条打开当日列表。
- 单日时间轴：点击日期列头，在表格下方展开整宽面板；横轴 08:00–18:00，按可见项目分行，有起止时间的日志按位置画横条，重叠时纵向错开；窗口外或无起止时间的归入「其他」；点轨道空白按 `precision`（10 / 15 / 30 分钟，默认 30）吸附新增。
- 视觉：色值集中在 `src/styles/palette.css` 的设计令牌（`--pt-*`），组件内不写字面色值；每个根项目分配一个色相，子级更浅；卡片左侧色条按四象限（紧急+重要红、重要蓝、紧急黄、其余绿，取自 `src/lib/palette.ts`）；深色模式存 localStorage，并在 `index.html` 首屏前定主题避免闪烁。
- 无障碍：可点的单元格 / 列头 / 项目名（可展开时，附 `aria-expanded`）/ 时间条 / 「其他」条目都带 `role="button"`、`tabindex`、`aria-label` 与回车/空格处理，并有 `:focus-visible` 焦点环。
- 无 Pinia、无路由；「随机生成数据」「清空」是测试工具，只在 `import.meta.env.DEV` 下出现，清空需二次确认。

## 7. 鉴权与令牌

- 服务端要求 `TOKEN`，缺失时启动即退出；比较用 `crypto.timingSafeEqual`（先比长度）避免时序侧信道。
- 前端令牌由 Vite 在构建期注入 `import.meta.env.VITE_API_TOKEN`，随 bundle 发布，浏览器可见；公网必须 HTTPS。
- `VITE_API_TOKEN` 与 `TOKEN` 必须相同。
- 轮换：同时修改两个变量 → `pnpm build` → 改 `~/.config/project-tracker.env` 的 `TOKEN` → `systemctl --user restart project-tracker`。

## 8. 部署形态

- `deploy/install.sh`：校验环境（systemd 与用户级总线、node、`node:sqlite`、express 可解析、`.env` 两个变量、`dist/`），写 `~/.config/project-tracker.env`（`TOKEN` / `DB_PATH` / `PORT`，权限 600），生成并启用 `~/.config/systemd/user/` 下的 `project-tracker.service` 与 `project-tracker-backup.{service,timer}`，按需开启 linger，最后轮询 `/healthz` 做健康检查。默认端口 9425，不写 `/etc`、不需要 sudo。
- 服务单元设 `NODE_ENV=production`、`NoNewPrivileges=true`、`PrivateTmp=true`，`WantedBy=default.target`；`ExecStart=/bin/bash -ic 'exec node "<仓库>/server/server.ts"'`——systemd 不经 shell、管理器 PATH 里没有 fnm 的 node，故用交互式 bash 加载 `~/.bashrc`（`-i` 绕过 rc 的非交互守卫，`exec` 保证 MainPID 是 node、SIGTERM 直达）；进程处理 SIGTERM/SIGINT，先 `server.close()` 再关数据库后退出。
- 日志走 pino / pino-http，结构化 JSON 行（含方法、路径、状态码、耗时），由 journald 收集（`journalctl --user -u project-tracker`）。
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
- 日期是浏览器本地时区的 `YYYY-MM-DD` 字符串，服务端原样存储：多设备若跨时区，「今天」的判定会不一致。
- `node:sqlite` 在 Node 24 仍标 experimental；Node 26 起 `DatabaseSync` 更名 `Database`（旧名保留为别名），升级 Electron / Node 时留意。
- `src/App.vue` 仍是单文件（纯逻辑已抽到 `src/lib/`），表格与弹窗尚未拆成独立组件。
- 无 API 版本前缀（`/api/v1`）：只有一个自家客户端，加版本位收益不抵改动成本。
