# Project Tracker · 项目时间表

以「日期 × 项目」表格跟踪项目进度与每日工作日志的 Web 应用。数据存在服务端 SQLite，多设备访问同一地址共享同一份数据。

## 功能

- 项目树：行 = 根项目 + 一级子项目，首列缩进、点项目名折叠/展开、项目状态；编辑 / 新建子项目 / 删除在行尾「⋯」菜单；点表格「项目 +」列标题新建根项目（空库时在空状态里新建）
- 日志：每个项目每天可多条，含摘要、详情、分类、标签、起止时间、完成/紧急/重要
- 甘特表格：行 = 项目，列 = 日期；显示范围由「起始偏移 + 可见列数」两个参数决定，列宽拉伸填满窗格、无横向滚动条；项目列宽可拖动列头右缘调整（方向键微调、双击复位）
- 日期导航：表格下方两角各两个按钮——外侧 `«` `»` 整屏翻页、内侧 `‹` `›` 平移 7 天，可无限往过去/未来翻，中间显示当前范围；「跳转」下拉直达今天 / +3 / +5 / +7 / +10 / +14 天；打开时「今天」固定在可见第 2 列
- 单日时间轴：点日期列头在表格下方展开当日时间轴（08:00–18:00），按项目分行画横向条，点轨道空白按时间粒度新增
- 深色模式（localStorage 记忆，首屏前定主题不闪烁）、随机示例数据（仅开发模式）、一键清空（需确认）
- 键盘可达：单元格 / 列头 / 时间条均可 Tab 聚焦并回车操作；窄屏压缩列宽

## 技术栈

| 层   | 选型                                                              |
| ---- | ----------------------------------------------------------------- |
| 前端 | Vue 3.5 + TypeScript + Vite 8 + Vuetify 4（`src/App.vue` 单文件） |
| 后端 | Node 24 + TypeScript + Express 5 + `node:sqlite` + pino           |
| 鉴权 | 共享口令（`Authorization: Bearer <TOKEN>`，常量时间比较）         |
| 部署 | 裸机 Node 进程 + 用户级 systemd（`deploy/install.sh`，无需 sudo） |
| 质量 | ESLint + Prettier + Vitest + GitHub Actions                       |

后端 TypeScript 由 Node 原生类型擦除直接运行，不产出编译产物；前后端共用 `src/types/main.ts` 里的接口类型。

## 目录

```text
src/          App.vue（界面与交互）、api.ts（fetch 封装）、types/main.ts（前后端共用类型）
src/lib/      datetime / logIndex / timeline / palette / sampleData（纯逻辑，含单测）
src/styles/   palette.css（设计令牌，全站色值唯一来源）
server/       server.ts（鉴权 + REST + 静态托管 + SQLite）、tsconfig.json、data/（数据库文件）
deploy/       install.sh（用户级 systemd 安装与每日备份定时器）、backup.mjs（备份脚本）
scripts/      roundtrip-test.mjs（API 往返冒烟）
docs/         DESIGN.md（架构/数据模型/API）、DEPLOY.md（部署）、IMPLEMENTATION-PLAN.md（历史计划）
```

## 本地开发

前置：Node ≥ 24（见 `.nvmrc`）、pnpm 11。

```bash
pnpm install
cp .env.example .env     # 两个变量填同一个随机串
```

```bash
# 终端 1：后端（TOKEN 换成 .env 中的值）
TOKEN=testtoken node server/server.ts

# 终端 2：前端；Vite 将 /api 代理到 localhost:3000
pnpm dev
```

浏览器打开 `http://localhost:5173`。开发模式下标题栏会出现「随机生成数据 / 清空」测试工具，生产构建不显示。

## 质量检查与构建

```bash
pnpm lint               # ESLint（含 Vue 模板规则）
pnpm format             # Prettier 格式化
pnpm test               # Vitest 单测（日期范围 / 日志索引 / 时间轴几何 / 四象限）
pnpm typecheck:server   # 后端 tsc --noEmit
pnpm build              # 后端类型检查 + vue-tsc + vite build，产出 dist/
```

## 部署

```bash
pnpm install && pnpm build   # 构建期读取 .env 的 VITE_API_TOKEN
./deploy/install.sh          # 装用户级 systemd 服务与每日备份定时器，无需 sudo（加 --build 会先重新构建前端）
```

默认监听 9425（`PORT=xxxx ./deploy/install.sh` 可改），装完访问 `http://<主机IP>:9425`。服务经 `bash -ic` 加载 `~/.bashrc` 后运行 node，所以 rc 里要能拿到 Node ≥ 24（fnm / nvm 均可）；也可用 `NODE_BIN=/路径` 写死。

局域网 / WireGuard 访问、令牌轮换、备份恢复与排障见 [`docs/DEPLOY.md`](docs/DEPLOY.md)。

## 接口冒烟

服务运行时执行（默认 `http://localhost:9425`，可用 `BASE` 环境变量覆盖）：

```bash
node scripts/roundtrip-test.mjs          # 写入 → 读回校验 → 清理
node scripts/roundtrip-test.mjs --keep   # 保留写入数据，供重启持久化验证
node scripts/roundtrip-test.mjs --clean  # 读回旧库 → 全部清空
```

脚本从 `.env` 读取 `TOKEN`。
