# Project Tracker · 项目时间表

以「日期 × 项目」表格跟踪项目进度与每日工作日志的 Web 应用。数据存在服务端 SQLite，多设备访问同一地址共享同一份数据。

## 功能

- 项目树：行 = 根项目 + 一级子项目，首列缩进、折叠/展开、项目状态
- 日志：每个项目每天可多条，含摘要、详情、分类、标签、起止时间、完成/紧急/重要
- 甘特表格：行 = 项目，列 = 日期（过去 13 天 + 今天 + 未来 0/3/5/7/10/14 天，默认 7，自左向右递增）
- 单日时间轴：点日期列头在表格下方展开当日时间轴（08:00–18:00），按项目分行画横向条，点轨道空白按时间粒度新增
- 深色模式（localStorage 记忆）、随机示例数据、一键清空

## 技术栈

| 层   | 选型                                                           |
| ---- | -------------------------------------------------------------- |
| 前端 | Vue 3.5 + TypeScript + Vite 8 + Vuetify 4（`src/App.vue` 单文件） |
| 后端 | Node 24 + TypeScript + Express 4 + `node:sqlite`（零原生依赖） |
| 鉴权 | 共享口令（`Authorization: Bearer <TOKEN>`）                    |
| 部署 | 裸机 Node 进程 + systemd（`deploy/install.sh`），不使用容器    |

后端 TypeScript 由 Node 原生类型擦除直接运行，不产出编译产物，类型检查走 `tsc --noEmit`；前后端共用 `src/types/main.ts` 里的接口类型。

## 目录

```text
src/        App.vue（界面与交互）、api.ts（fetch 封装）、types/main.ts（前后端共用的接口类型）
server/     server.ts（鉴权 + REST + 静态托管 + SQLite）、tsconfig.json、data/（数据库文件）
deploy/     install.sh（systemd 安装与每日备份定时器）、backup.mjs（备份脚本）
scripts/    roundtrip-test.mjs（API 往返冒烟）
docs/       DESIGN.md（架构/数据模型/API）、DEPLOY.md（部署）、IMPLEMENTATION-PLAN.md（历史计划）
```

## 本地开发

前置：Node ≥ 24、pnpm 11。

```bash
pnpm install
npm install --prefix server   # 后端运行时依赖（express）
cp .env.example .env          # 两个变量填同一个随机串
```

```bash
# 终端 1：后端（TOKEN 换成 .env 中的值）
TOKEN=testtoken node server/server.ts

# 终端 2：前端；Vite 将 /api 代理到 localhost:3000
pnpm dev
```

浏览器打开 `http://localhost:5173`。

## 类型检查与构建

```bash
pnpm typecheck:server   # 后端：tsc -p server/tsconfig.json --noEmit
pnpm build              # 前端：vue-tsc -b && vite build，产出 dist/
```

## 部署

```bash
pnpm install && pnpm build   # 构建期读取 .env 的 VITE_API_TOKEN
./deploy/install.sh          # 装 systemd 服务与每日备份定时器（加 --build 会先重新构建前端）
```

局域网 / WireGuard 访问、令牌轮换、备份恢复与排障见 [`docs/DEPLOY.md`](docs/DEPLOY.md)。

## 接口冒烟

服务运行时执行（默认 `http://localhost:8080`，可用 `BASE` 环境变量覆盖）：

```bash
node scripts/roundtrip-test.mjs          # 写入 → 读回校验 → 清理
node scripts/roundtrip-test.mjs --keep   # 保留写入数据，供重启持久化验证
node scripts/roundtrip-test.mjs --clean  # 读回旧库 → 全部清空
```

脚本从 `.env` 读取 `TOKEN`。
