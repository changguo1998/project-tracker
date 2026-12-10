# 部署指南（Docker / 云服务器）

> 部署形态：宿主机 `pnpm build` 产出 `dist/`，运行时镜像只装后端依赖，`dist/` 与 `server/server.js` 由 compose 挂载进容器（见 §4）。此前的多阶段镜像方案已在 Windows Docker Desktop（WSL2）完成部署演练（2026-09-16）；挂载模式改动见 2026-09-17 提交。公网域名 / HTTPS 相关步骤需在云服务器上按对应小节操作，未在公网环境实测。

## 架构概览

`docker compose up` 启动单个容器：`node server/server.js` 同时承担静态托管（`dist/`，即前端构建产物）与 `/api/*` REST 服务；SQLite 数据文件落在宿主机 `./server/data/tracker.db`（挂载到容器 `/data`），重启不丢。宿主机 `8080` 端口对外映射到容器 `3000`。前端 `dist/` 在宿主机 `pnpm build` 生成后挂载进容器，镜像本身只装后端依赖。

## 1. 安装 Docker

本机为 Windows Docker Desktop + WSL2 集成（`docker version` 可见 Server: Docker Desktop）。云服务器（Ubuntu/Debian）一键安装：

```bash
curl -fsSL https://get.docker.com | sh       # 已实测（Docker Desktop 另见官方文档）；云服务器用此脚本
sudo systemctl enable --now docker
docker --version                             # 验证安装
```

> 云服务器厂商（阿里云/腾讯云/AWS 等）的镜像市场一般也提供预装 Docker 的系统镜像，可省去本步。

## 2. 拉取代码并进入项目根目录

```bash
git clone git@github.com:changguo1998/project-tracker.git project-tracker
cd project-tracker
```

## 3. 编写 .env（两个变量）

从模板复制，然后填入**同一个**足够长的随机串，两个变量取值必须一致：

```bash
cp .env.example .env          # 已实测
vim .env
```

`.env` 里只有两个变量，它们的含义与关系：

| 变量             | 阶段                          | 作用                                                                                          | 轮换                                                                 |
| ---------------- | ----------------------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `VITE_API_TOKEN` | 构建期（宿主机 `pnpm build`） | Vite 读取并烘焙进前端 JS bundle，浏览器随每个 `/api` 请求以 `Authorization: Bearer ...` 发送  | 该值对用户可见，改后必须重新 `pnpm build`                            |
| `TOKEN`          | 运行时                        | server 对所有 `/api` 请求做鉴权，不匹配返回 401；缺失则 compose 直接报错、进程 fail-fast 退出 | 改后需 `docker compose up -d` 重建容器（`restart` 不会更新环境变量） |

> **两者的关系**：是同一个共享口令的「前端侧」与「服务端侧」副本，必须相同，否则前端请求全部 401。
> `.env` 同时被 Vite（宿主机构建）与 docker compose（运行时变量替换）读取。
>
> 随机串示例：`openssl rand -hex 32`（已实测；演练即用该命令生成 64 位共享口令）。

## 4. 构建并启动（挂载模式，不再重建镜像）

前端为**宿主机构建 + 目录挂载**：`Dockerfile` 只保留后端运行时（仅装 express），
`dist/` 与 `server/server.js` 通过 `docker-compose.yml` 的 volumes 挂载进容器。
日常改动**不需要重新构建镜像**。

宿主机依赖：Node ≥ 24、pnpm 11（`pnpm build` 在宿主机执行；`.env` 需已按 §3 写好）。

```bash
# 0. 首次：安装前端依赖并构建静态产物（构建期读取 .env 的 VITE_API_TOKEN）
pnpm install
pnpm build

# 1. 构建一次运行时镜像并启动（之后都不需要 --build）
docker compose up -d --build

# 2. 日常改前端：宿主机构建静态产物即可，挂载实时生效，无需任何 docker 操作
pnpm build

# 3. 日常改后端 server.js：挂载文件直接生效，重启即加载
docker compose restart
```

常用运维命令（均已在演练中使用）：

```bash
docker compose ps             # 查看运行状态
docker compose logs -f        # 跟踪日志（含每次 /api 请求）
docker compose restart        # 重启；已验证数据随卷保留
docker compose down           # 停止；数据在 ./server/data 不受影响
docker compose down -v        # 慎用：会删除匿名卷；本项目数据在挂载卷，仍保留
```

启动后浏览器访问 `http://<服务器公网IP>:8080`。本地演练冒烟（单命令直呼）：

```bash
curl -s http://localhost:8080/                                          # 静态托管：返回 <!doctype html>
curl -s -o /dev/null -w '%{http_code}' http://localhost:8080/api/state  # 无 token：401
curl -s -H "Authorization: Bearer <你的TOKEN>" http://localhost:8080/api/state  # 登录态：{"projects":[],"logs":[]}
```

> `docker compose up` 时若忘记建 `.env`，compose 会因 `${TOKEN:?}` 占位强校验直接报错——这是预期行为，按 §3 建好 `.env` 即可。

## 5. HTTPS（两个选项，二选一）

令牌会随请求头明文传输，**公网部署必须启用 HTTPS**（本节命令为通用示例，本地演练未涉及公网域名/证书，未在公网实测）。

### 选项 A：compose 前置反向代理，自动申请证书

在同一个 `docker-compose.yml` 增加一个 Caddy（或 Traefik）服务做反代与自动证书（Let's Encrypt）。Caddy 示例：

```yaml
  caddy:
    image: caddy:2-alpine
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy_data:/data
volumes:
  caddy_data:
```

```text
# Caddyfile
example.com {
    reverse_proxy app:3000
}
```

其中 `app:3000` 是 compose 内置 DNS，指向本项目服务容器；`example.com` 换成你的域名并做好 A 记录指向服务器。启动后 `docker compose up -d` 即可自动签发/续期证书（443 端口需对公网开放）。

Traefik 思路相同（`traefik.http.routers.app.tls.certresolver=letsencrypt` 标签），不再展开。

### 选项 B：云服务商负载均衡 / 证书

以常见云厂商为例（具体以厂商控制台为准）：

1. 在防火墙/安全组放行 `8080` 端口（或仅对 LB 开放）。
2. 创建应用型负载均衡（SLB/ELB 等），后端指向服务器 `8080` 端口；健康检查路径 `/`。
3. 在 LB 上挂证书（云厂商免费证书或自购），443 入口终结 TLS 后转发到后端 8080。
4. 用户访问 `https://<你的域名>`，全程加密，`8080` 不直接对公网开放更佳。

## 6. 令牌轮换流程

> 轮换实测不在本地演练范围（演练仅覆盖部署与常规冒烟），下列步骤为按 §3/§4 推断的标准操作，执行前请自行核对。

轮换 = 修改共享口令，前端侧与后端侧必须同步：

1. 编辑 `.env`，把 `VITE_API_TOKEN` 与 `TOKEN` **同时**改为新的同一个随机串。
2. 重新构建前端，把新 `VITE_API_TOKEN` 写进 bundle：

```bash
pnpm build
```

3. 重建容器，让服务端读到新 `TOKEN`（`restart` 不会更新环境变量）：

```bash
docker compose up -d
```

4. 验证：浏览器刷新后能正常看到数据；用旧令牌 curl 应返回 401：

```bash
curl -i http://localhost:8080/api/state -H "Authorization: Bearer <旧令牌>"
```

## 7. 数据备份

数据库是单文件 `./server/data/tracker.db`（挂载卷）。备份即复制该文件：

```bash
cp ./server/data/tracker.db ./backup-$(date +%F).db   # 建议先 docker compose down 保证一致
```

恢复：停服务后用备份文件覆盖 `./server/data/tracker.db` 再 `docker compose up -d`。

## 8. 常见故障

| 现象                                               | 原因/处理                                                                     |
| -------------------------------------------------- | ----------------------------------------------------------------------------- |
| 页面数据全空且控制台 401                           | `.env` 中两个值为空/不一致，或改了 token 未重新 `pnpm build` —— 按 §6 处理    |
| 改了 `.env` 的 `TOKEN` 但接口仍认旧令牌            | `docker compose restart` 不更新环境变量 —— 用 `docker compose up -d` 重建容器 |
| `docker compose up` 报 `TOKEN must be set`         | 未建 `.env` 或未填 `TOKEN` —— 按 §3                                           |
| 容器反复重启 / 日志 `Cannot find module 'express'` | 镜像不是最新（Dockerfile 已含运行时依赖安装）—— 重建镜像                      |
| 刷新后数据不在                                     | 挂载卷未生效 / 用了 `dist` 内置旧 DB —— 确认 `./server/data` 存在且被挂载     |
| 宿主机 8080 端口被占用                             | 改用其他宿主机端口（`ports: "8081:3000"`）后重建                              |

---

> 历史：2026-09-16 在 Windows Docker Desktop（WSL2）完成首次部署演练（多阶段镜像方案，见实现计划 §7 Gate 4）；之后切换为宿主机挂载模式（2026-09-17）。
