# 部署指南（裸机 / 用户级 systemd）

> 部署形态：宿主机 `pnpm build` 产出 `dist/`，`node server/server.ts` 由**用户级** systemd（`systemctl --user`）托管，同一进程提供 `/api/*` REST 与 `dist/` 静态托管；SQLite 数据文件落在 `./server/data/tracker.db`，重启不丢。不使用容器（`Dockerfile` / `docker-compose.yml` / `.dockerignore` 已移除），也不写 `/etc`、**全程不需要 sudo**。
>
> 目标环境：Linux（WSL2 亦可，需启用 systemd）。Windows 侧的防火墙放行、开机唤醒 WSL、WireGuard 等属于运维范畴，本文只给参考命令。
>
> 验证状态：`server/server.ts` 已在临时库上通过类型检查与接口往返冒烟；`deploy/install.sh` 通过 shellcheck，并以替身 `systemctl` 在临时 `XDG_CONFIG_HOME` 下演练过文件生成与命令序列，生成的单元经 `systemd-analyze --user verify` 校验；`bash -ic` 形式的 `ExecStart` 已用 `systemd-run --user` 临时单元在临时库上实测（启动、`/healthz` 200、`stop` 时 SIGTERM 直达 node 且退出码 0）。

## 架构概览

```text
浏览器 ──HTTP──▶ 主机 :9425
                  └─ systemd --user → bash -ic（加载 ~/.bashrc）→ node server/server.ts
                     ├─ /api/*    REST + Bearer 鉴权
                     ├─ dist/     静态托管 + SPA fallback
                     └─ node:sqlite → server/data/tracker.db
```

进程始终以你自己的普通用户运行：单元与配置都在 `~/.config` 下，端口 9425 非特权端口，数据库在仓库目录内，因此没有任何一步需要 root。

## 1. 准备环境

| 依赖        | 要求      | 说明                                                                                                        |
| ----------- | --------- | ----------------------------------------------------------------------------------------------------------- |
| Node        | ≥ 24      | `node:sqlite` 免 flag；可直接运行 `.ts`（原生类型擦除）                                                     |
| pnpm        | 11        | 前端构建                                                                                                    |
| systemd     | 已启用    | WSL2：在 `/etc/wsl.conf` 写入 `[boot]` + `systemd=true` 后 `wsl --shutdown`                                 |
| 用户级总线  | 可用      | `systemctl --user show-environment` 能通；非交互 shell 需有 `XDG_RUNTIME_DIR`（脚本会自动补）               |
| `~/.bashrc` | 给出 node | 服务经 `bash -ic` 加载 rc 取 node（fnm 等版本管理器在 rc 里初始化）；rc 需能在交互式 shell 里给出 Node ≥ 24 |
| sqlite3 CLI | 可选      | 备份脚本不依赖它（走 `node:sqlite`）                                                                        |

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

| 变量             | 阶段                                      | 作用                                                                        | 轮换                                                  |
| ---------------- | ----------------------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------- |
| `VITE_API_TOKEN` | 构建期（`pnpm build`）                    | Vite 读取并烘焙进前端 JS bundle，浏览器随每个 `/api` 请求以 Bearer 方式发送 | 该值对用户可见，改后必须重新 `pnpm build`             |
| `TOKEN`          | 运行时（`~/.config/project-tracker.env`） | server 对所有 `/api` 请求做鉴权，不匹配返回 401；缺失则进程 fail-fast 退出  | 改该文件后 `systemctl --user restart project-tracker` |

> **两者的关系**：是同一个共享口令的「前端侧」与「服务端侧」副本，必须相同，否则前端请求全部 401。
> `.env` 供 Vite 构建与 `install.sh` 读取；服务运行时读的是 `~/.config/project-tracker.env`（权限 600，在仓库外，不会被提交）。
>
> 随机串示例：`openssl rand -hex 32`。

## 4. 构建并安装

```bash
pnpm build            # 产出 dist/（构建期读取 .env 的 VITE_API_TOKEN）
./deploy/install.sh   # 用户级安装，无需 sudo；加 --build 会先重新构建前端
```

脚本做的事：

1. 校验：非 root、systemd 已启用、用户级总线可连、`bash -ic` 能从 `.bashrc` 取到 node 且支持 `node:sqlite`、express 可解析、`.env` 两个变量一致、`dist/index.html` 存在
2. 写运行时配置 `~/.config/project-tracker.env`（权限 600）：`TOKEN` / `DB_PATH` / `PORT`
3. 生成三个用户级单元到 `~/.config/systemd/user/`：`project-tracker.service`、`project-tracker-backup.service`、`project-tracker-backup.timer`
4. `systemctl --user enable` + `restart` 服务，并启用备份定时器
5. 若当前用户未开 linger，尝试 `loginctl enable-linger`（失败只打印提示，不中断安装）
6. 轮询 `/healthz` 做健康检查，失败时打印最近 30 行日志并以非零码退出

可选环境变量：`PORT`（默认 9425）、`BACKUP_DIR`（默认 `<仓库>/server/data/backups`）、`BACKUP_KEEP`（默认 14）、`NODE_BIN`（显式指定 node 路径，写进单元；不给则单元里用裸 `node`，由 `.bashrc` 的 PATH 决定）。

### 为什么经 `bash -ic`

systemd 启动进程不经 shell，用户级管理器的 PATH 只有 `/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin`，而 fnm 等版本管理器把 node 放在家目录、靠 shell rc 注入 PATH。所以单元写成：

```ini
ExecStart=/bin/bash -ic 'exec node "<仓库>/server/server.ts"'
```

- `-i` 必需：发行版 `.bashrc` 普遍有「非交互即 `return`」守卫，`bash -c 'source ~/.bashrc'` 拿不到 node
- `exec` 必需：bash 直接替换成 node，systemd 的 `MainPID` 就是 node，`SIGTERM` 直达进程，优雅关闭不受影响
- 代价：每次启动日志里会多两行 `bash: cannot set terminal process group` / `no job control in this shell`（无 TTY 的正常现象，可忽略），以及加载 rc 的少量开销
- 不想依赖 rc 时用 `NODE_BIN=/稳定路径 ./deploy/install.sh`，单元里会写死该路径

常用命令（全部无需 sudo）：

```bash
systemctl --user status project-tracker
journalctl --user -u project-tracker -f        # 含每次 /api 请求
systemctl --user restart project-tracker       # 改 server.ts 后
systemctl --user list-timers project-tracker-backup.timer
```

卸载（只删单元与配置，数据库和备份保留）：

```bash
systemctl --user disable --now project-tracker project-tracker-backup.timer
rm ~/.config/systemd/user/project-tracker{.service,-backup.service,-backup.timer}
systemctl --user daemon-reload
```

冒烟：

```bash
curl -s http://localhost:9425/healthz                                   # 免鉴权健康检查：{"ok":true}
curl -s http://localhost:9425/                                          # 静态托管：返回 <!doctype html>
curl -s -o /dev/null -w '%{http_code}' http://localhost:9425/api/state  # 无 token：401
curl -s -H "Authorization: Bearer <你的TOKEN>" http://localhost:9425/api/state
```

> 日志为 pino 结构化 JSON 行（含方法、路径、状态码、耗时），`journalctl --user -u project-tracker` 查看。

## 5. 未登录也保持运行（linger）

用户级服务默认随登录会话启停。开启 linger 后，`user@<uid>.service` 在开机时即拉起，无需登录：

```bash
loginctl show-user "$USER" -p Linger --value   # yes 表示已开
loginctl enable-linger "$USER"                 # 开启（本机已开；若被 polkit 拒绝需管理员协助）
```

- `install.sh` 会自动尝试开启，失败只提示
- WSL2：linger 已开时，WSL 一启动服务就在；Windows 侧只需想办法唤醒 WSL（任务计划程序登录时跑 `wsl.exe -d <发行版名> --exec true`）
- 注销后服务仍在，但 WSL 发行版本身是否常驻由 Windows 侧决定

## 6. 多机访问（局域网 / WireGuard）

服务监听所有接口，多设备访问同一个地址即共享同一份数据。

- **固定地址**：给主机配静态 IP（路由器 DHCP 绑定最省事），各设备访问 `http://<主机IP>:9425`
- **防火墙**：放行 TCP 9425。Windows（管理员 PowerShell）：
  ```powershell
  New-NetFirewallRule -DisplayName "project-tracker" -Direction Inbound -Protocol TCP -LocalPort 9425 -Action Allow
  ```
- **WSL2**：mirrored 网络模式下 WSL 与主机共享网卡，局域网可直接访问 WSL 内监听的服务，无需端口转发；NAT 模式则需要 `netsh portproxy`，或改在 Windows 原生运行
- **外网**：WireGuard 拨入后访问同一个内网地址，不暴露公网端口
- **HTTPS**：内网 IP 属于非安全上下文，Service Worker / PWA「安装到桌面」不可用（`localStorage` 正常）。需要 HTTPS 时可用 mkcert 自签本地 CA 并在各设备安装根证书；本项目默认按纯内网使用

## 7. 令牌轮换

1. 编辑 `.env`，把 `VITE_API_TOKEN` 与 `TOKEN` **同时**改为新的同一个随机串
2. `pnpm build`，把新 `VITE_API_TOKEN` 写进 bundle
3. 编辑 `~/.config/project-tracker.env` 的 `TOKEN`，然后 `systemctl --user restart project-tracker`
4. 验证：浏览器刷新后能正常看到数据；旧令牌应返回 401

```bash
curl -i http://localhost:9425/api/state -H "Authorization: Bearer <旧令牌>"
```

## 8. 数据备份与恢复

备份由 `deploy/backup.mjs` 完成：用 `node:sqlite` 的 `backup()` 做一致性快照（不依赖 sqlite3 CLI；也不要直接 `cp` 数据库文件，写入瞬间可能拿到不一致快照），文件名带时间戳，按 `BACKUP_KEEP` 轮转。

- 定时：每天 03:30（`project-tracker-backup.timer`，`Persistent=true`，错过会在下次启动补跑）
- 手动触发：

```bash
systemctl --user start project-tracker-backup.service
```

- 恢复：停服务 → 用备份文件覆盖数据库 → 启动服务

```bash
systemctl --user stop project-tracker
cp <备份文件> server/data/tracker.db
systemctl --user start project-tracker
```

> 默认备份目录与数据库同盘（`server/data/backups`）。要防单机故障，把 `BACKUP_DIR` 指到另一块盘或 NAS 共享目录后重新执行 `./deploy/install.sh`。

## 9. 常见故障

| 现象                                              | 原因/处理                                                                                                   |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 页面数据全空且控制台 401                          | `.env` 两个变量不一致，或改了口令未重新 `pnpm build` / 未重启服务 —— 按 §7                                  |
| 改了 `.env` 的 `TOKEN` 但接口仍认旧令牌           | 运行时口令来自 `~/.config/project-tracker.env` —— 改该文件并重启服务                                        |
| 服务反复重启，日志 `Cannot find module 'express'` | 依赖未安装 —— 仓库根执行 `pnpm install`                                                                     |
| 启动日志 `dist 不存在 …，仅 API 可用`             | 未构建前端 —— `pnpm build`                                                                                  |
| `install.sh` 报「未启用 systemd」                 | WSL 未开启 systemd —— `/etc/wsl.conf` 加 `[boot]` + `systemd=true` 后 `wsl --shutdown`                      |
| `install.sh` 报「用户级 systemd 不可用」          | `systemd --user` 没跑或 `/run/user/<uid>/bus` 不存在 —— 先正常登录一次；非交互 shell 里补 `XDG_RUNTIME_DIR` |
| 服务起不来，日志 `TOKEN required`                 | `~/.config/project-tracker.env` 缺 `TOKEN`                                                                  |
| 注销 / 关掉终端后服务停止                         | 未开 linger —— `loginctl enable-linger "$USER"`（见 §5）                                                    |
| 换 Node 版本后服务启动失败                        | 只会在用 `NODE_BIN` 写死了带版本号的路径时发生 —— 去掉 `NODE_BIN` 重装，交回 `.bashrc` 决定                 |
| 服务起不来，日志 `node: command not found` / 203  | `.bashrc` 没初始化 node，或初始化被「非交互」守卫跳过 —— 确认 `bash -ic 'command -v node'` 有输出           |
| 日志有 `no job control in this shell`             | 交互式 bash 无 TTY 的正常提示，不影响运行（见 §4）                                                          |
| 端口被占用                                        | `PORT=9426 ./deploy/install.sh` 重新安装                                                                    |

---

> 历史：2026-09-16 在 Windows Docker Desktop（WSL2）完成首次容器部署演练，2026-09-17 改为宿主机挂载模式；2026-12-17 移除容器改为裸机 Node 进程 + systemd，同日改为用户级 systemd（无 sudo、不写 `/etc`），默认端口 9425。
