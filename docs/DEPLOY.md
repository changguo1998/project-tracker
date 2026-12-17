# 部署指南（裸机 / systemd）

> 部署形态：宿主机 `pnpm build` 产出 `dist/`，`node server/server.ts` 由 systemd 托管，同一进程提供 `/api/*` REST 与 `dist/` 静态托管；SQLite 数据文件落在 `./server/data/tracker.db`，重启不丢。不使用容器（`Dockerfile` / `docker-compose.yml` / `.dockerignore` 已移除）。
>
> 目标环境：Linux（WSL2 亦可，需启用 systemd）。Windows 侧的防火墙放行、开机唤醒 WSL、WireGuard 等属于运维范畴，本文只给参考命令。
>
> 验证状态：`server/server.ts` 已在临时库上通过类型检查与接口往返冒烟；`deploy/install.sh` 通过语法检查，systemd 安装流程需在目标机首次执行时确认。

## 架构概览

```text
浏览器 ──HTTP──▶ 主机 :8080
                  └─ systemd → node server/server.ts
                     ├─ /api/*    REST + Bearer 鉴权
                     ├─ dist/     静态托管 + SPA fallback
                     └─ node:sqlite → server/data/tracker.db
```

## 1. 准备环境

| 依赖        | 要求   | 说明                                                                        |
| ----------- | ------ | --------------------------------------------------------------------------- |
| Node        | ≥ 24   | `node:sqlite` 免 flag；可直接运行 `.ts`（原生类型擦除）                     |
| pnpm        | 11     | 前端构建                                                                    |
| systemd     | 已启用 | WSL2：在 `/etc/wsl.conf` 写入 `[boot]` + `systemd=true` 后 `wsl --shutdown` |
| sqlite3 CLI | 可选   | 备份脚本不依赖它（走 `node:sqlite`）                                        |

```bash
pnpm install    # 前后端依赖在同一个包里
```

## 2. 拉取代码并进入项目根目录

```bash
git clone git@github.com:changguo1998/project-tracker.git project-tracker
cd project-tracker
```

## 3. 编写 .env（两个变量）

从模板复制，然后填入**同一个**足够长的随机串，两个变量取值必须一致：

```bash
cp .env.example .env
vim .env
```

| 变量             | 阶段                                 | 作用                                                                        | 轮换                                                                      |
| ---------------- | ------------------------------------ | --------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `VITE_API_TOKEN` | 构建期（`pnpm build`）               | Vite 读取并烘焙进前端 JS bundle，浏览器随每个 `/api` 请求以 Bearer 方式发送 | 该值对用户可见，改后必须重新 `pnpm build`                                 |
| `TOKEN`          | 运行时（`/etc/project-tracker.env`） | server 对所有 `/api` 请求做鉴权，不匹配返回 401；缺失则进程 fail-fast 退出  | 改 `/etc/project-tracker.env` 后 `sudo systemctl restart project-tracker` |

> **两者的关系**：是同一个共享口令的「前端侧」与「服务端侧」副本，必须相同，否则前端请求全部 401。
> `.env` 供 Vite 构建与 `install.sh` 读取；服务运行时读的是 `/etc/project-tracker.env`。
>
> 随机串示例：`openssl rand -hex 32`。

## 4. 构建并安装

```bash
pnpm build            # 产出 dist/（构建期读取 .env 的 VITE_API_TOKEN）
./deploy/install.sh   # 加 --build 会先重新构建前端
```

脚本做的事：

1. 校验：非 root、systemd 已启用、node 支持 `node:sqlite`、express 可解析、`.env` 两个变量一致、`dist/index.html` 存在
2. 写运行时配置 `/etc/project-tracker.env`（权限 600）：`TOKEN` / `DB_PATH` / `PORT`
3. 生成三个 systemd 单元到 `/etc/systemd/system/`：`project-tracker.service`、`project-tracker-backup.service`、`project-tracker-backup.timer`
4. `enable` + `restart` 服务，并启用备份定时器
5. 轮询 `/healthz` 做健康检查，失败时打印最近 30 行日志并以非零码退出

可选环境变量：`PORT`（默认 8080）、`BACKUP_DIR`（默认 `<仓库>/server/data/backups`）、`BACKUP_KEEP`（默认 14）、`NODE_BIN`（指定 node 路径；默认自动探测，优先用 fnm 的 default 别名路径）。

常用命令：

```bash
systemctl status project-tracker
journalctl -u project-tracker -f        # 含每次 /api 请求
sudo systemctl restart project-tracker  # 改 server.ts 后
systemctl list-timers project-tracker-backup.timer
```

冒烟：

```bash
curl -s http://localhost:8080/healthz                                   # 免鉴权健康检查：{"ok":true}
curl -s http://localhost:8080/                                          # 静态托管：返回 <!doctype html>
curl -s -o /dev/null -w '%{http_code}' http://localhost:8080/api/state  # 无 token：401
curl -s -H "Authorization: Bearer <你的TOKEN>" http://localhost:8080/api/state
```

> 日志为 pino 结构化 JSON 行（含方法、路径、状态码、耗时），`journalctl -u project-tracker` 查看。

## 5. 多机访问（局域网 / WireGuard）

服务监听所有接口，多设备访问同一个地址即共享同一份数据。

- **固定地址**：给主机配静态 IP（路由器 DHCP 绑定最省事），各设备访问 `http://<主机IP>:8080`
- **防火墙**：放行 TCP 8080。Windows（管理员 PowerShell）：
  ```powershell
  New-NetFirewallRule -DisplayName "project-tracker" -Direction Inbound -Protocol TCP -LocalPort 8080 -Action Allow
  ```
- **WSL2**：mirrored 网络模式下 WSL 与主机共享网卡，局域网可直接访问 WSL 内监听的服务，无需端口转发；NAT 模式则需要 `netsh portproxy`，或改在 Windows 原生运行
- **外网**：WireGuard 拨入后访问同一个内网地址，不暴露公网端口
- **HTTPS**：内网 IP 属于非安全上下文，Service Worker / PWA「安装到桌面」不可用（`localStorage` 正常）。需要 HTTPS 时可用 mkcert 自签本地 CA 并在各设备安装根证书；本项目默认按纯内网使用

## 6. 令牌轮换

1. 编辑 `.env`，把 `VITE_API_TOKEN` 与 `TOKEN` **同时**改为新的同一个随机串
2. `pnpm build`，把新 `VITE_API_TOKEN` 写进 bundle
3. 编辑 `/etc/project-tracker.env` 的 `TOKEN`，然后 `sudo systemctl restart project-tracker`
4. 验证：浏览器刷新后能正常看到数据；旧令牌应返回 401

```bash
curl -i http://localhost:8080/api/state -H "Authorization: Bearer <旧令牌>"
```

## 7. 数据备份与恢复

备份由 `deploy/backup.mjs` 完成：用 `node:sqlite` 的 `backup()` 做一致性快照（不依赖 sqlite3 CLI；也不要直接 `cp` 数据库文件，写入瞬间可能拿到不一致快照），文件名带时间戳，按 `BACKUP_KEEP` 轮转。

- 定时：每天 03:30（`project-tracker-backup.timer`，`Persistent=true`，错过会在下次启动补跑）
- 手动触发：

```bash
sudo systemctl start project-tracker-backup.service
```

- 恢复：停服务 → 用备份文件覆盖数据库 → 启动服务

```bash
sudo systemctl stop project-tracker
cp <备份文件> server/data/tracker.db
sudo systemctl start project-tracker
```

> 默认备份目录与数据库同盘（`server/data/backups`）。要防单机故障，把 `BACKUP_DIR` 指到另一块盘或 NAS 共享目录后重新执行 `./deploy/install.sh`。

## 8. 常见故障

| 现象                                              | 原因/处理                                                                                  |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 页面数据全空且控制台 401                          | `.env` 两个变量不一致，或改了口令未重新 `pnpm build` / 未重启服务 —— 按 §6                 |
| 改了 `.env` 的 `TOKEN` 但接口仍认旧令牌           | 运行时口令来自 `/etc/project-tracker.env` —— 改该文件并重启服务                            |
| 服务反复重启，日志 `Cannot find module 'express'` | 依赖未安装 —— 仓库根执行 `pnpm install`                                                    |
| 启动日志 `dist 不存在 …，仅 API 可用`             | 未构建前端 —— `pnpm build`                                                                 |
| `install.sh` 报「未启用 systemd」                 | WSL 未开启 systemd —— `/etc/wsl.conf` 加 `[boot]` + `systemd=true` 后 `wsl --shutdown`     |
| 服务起不来，日志 `TOKEN required`                 | `/etc/project-tracker.env` 缺 `TOKEN`                                                      |
| 换 Node 版本后服务启动失败                        | 安装时解析到的是带版本号的路径（如 nvm）—— 用 `NODE_BIN=<新路径> ./deploy/install.sh` 重装 |
| 端口被占用                                        | `PORT=8081 ./deploy/install.sh` 重新安装                                                   |

---

> 历史：2026-09-16 在 Windows Docker Desktop（WSL2）完成首次容器部署演练，2026-09-17 改为宿主机挂载模式；2026-12-17 移除容器，改为裸机 Node 进程 + systemd。
