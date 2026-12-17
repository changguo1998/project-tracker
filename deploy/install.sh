#!/usr/bin/env bash
# 用户级安装：把 server.ts 交给 systemd --user 托管，并装上每日备份定时器。
# 服务经 `bash -ic` 加载 ~/.bashrc 后运行 node（版本管理器在 rc 里初始化）。
# 配置与单元都写在 ~/.config 下，全程不需要 sudo，不改动 /etc。
# 用法：./deploy/install.sh [--build]
#   --build  安装前执行 pnpm build（dist/ 缺失或前端有改动时使用）
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVICE="project-tracker"
BACKUP_SERVICE="project-tracker-backup"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}"
ENV_FILE="$CONFIG_DIR/project-tracker.env"
UNIT_DIR="$CONFIG_DIR/systemd/user"
PORT="${PORT:-9425}"
BACKUP_DIR="${BACKUP_DIR:-$REPO/server/data/backups}"
BACKUP_KEEP="${BACKUP_KEEP:-14}"
DO_BUILD=0

usage() {
  cat <<'EOF'
用法: ./deploy/install.sh [--build]

用户级 systemd 安装，不需要 sudo。产物：
  ~/.config/project-tracker.env               运行时配置（600）
  ~/.config/systemd/user/project-tracker*.{service,timer}

环境变量（可选）:
  PORT         监听端口，默认 9425
  BACKUP_DIR   备份输出目录，默认 <仓库>/server/data/backups
  BACKUP_KEEP  备份保留份数，默认 14
  NODE_BIN     指定 node 可执行文件路径（默认由 ~/.bashrc 的 PATH 决定）
EOF
}

for arg in "$@"; do
  case "$arg" in
    --build) DO_BUILD=1 ;;
    -h | --help) usage; exit 0 ;;
    *)
      echo "未知参数: $arg" >&2
      usage
      exit 1
      ;;
  esac
done

die() {
  echo "错误: $*" >&2
  exit 1
}

read_env() {
  local key="$1" line
  line="$(grep -E "^${key}=" "$REPO/.env" | tail -n1 || true)"
  line="${line#*=}"
  line="${line%\"}"
  line="${line#\"}"
  line="${line%\'}"
  line="${line#\'}"
  printf '%s' "$line"
}

# ---------- 1. 环境校验 ----------
[[ $EUID -ne 0 ]] || die "请用普通用户运行（用户级 systemd，不需要 sudo）"
[[ "$(ps -p 1 -o comm=)" == "systemd" ]] ||
  die "未启用 systemd：WSL 需在 /etc/wsl.conf 写入 [boot] systemd=true 后执行 wsl --shutdown"

# 非交互 shell 常缺 XDG_RUNTIME_DIR，systemctl --user 会连不上用户总线
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
systemctl --user show-environment >/dev/null 2>&1 ||
  die "用户级 systemd 不可用（$XDG_RUNTIME_DIR/bus 连不上）：确认 systemd --user 已运行，或先正常登录一次"

# 服务用交互式 bash 加载 ~/.bashrc 后再跑 node：版本管理器（fnm 等）在 rc 里初始化，
# 而 systemd 不经 shell、PATH 里没有 node。rc 普遍有「非交互即 return」守卫，故必须 -i。
RUN_SHELL=/bin/bash
NODE_BIN_OVERRIDE="${NODE_BIN:-}"
NODE_BIN="${NODE_BIN:-$("$RUN_SHELL" -ic 'command -v node' 2>/dev/null | tail -n1 || true)}"
if [[ -z "$NODE_BIN" && -x "$HOME/.local/share/fnm/aliases/default/bin/node" ]]; then
  NODE_BIN="$HOME/.local/share/fnm/aliases/default/bin/node"
fi
[[ -n "$NODE_BIN" && -x "$NODE_BIN" ]] ||
  die "在 .bashrc 里找不到 node；请确认 rc 初始化了 Node ≥ 24，或用 NODE_BIN=/path/to/node 指定"
"$NODE_BIN" --input-type=module -e "await import('node:sqlite')" 2>/dev/null ||
  die "该 node 不支持 node:sqlite（需 Node ≥ 22.13，建议 ≥ 24）：$NODE_BIN"
(cd "$REPO" && "$NODE_BIN" -e "require.resolve('express')") 2>/dev/null ||
  die "后端依赖未安装：先在仓库根执行 pnpm install"

# 单元里跑的命令：显式给了 NODE_BIN 就用该路径，否则交给 .bashrc 的 PATH
NODE_CMD="${NODE_BIN_OVERRIDE:+\"$NODE_BIN_OVERRIDE\"}"
NODE_CMD="${NODE_CMD:-node}"

[[ -f "$REPO/.env" ]] || die "缺少 $REPO/.env（需要 TOKEN 与 VITE_API_TOKEN）"
TOKEN="$(read_env TOKEN)"
VITE_TOKEN="$(read_env VITE_API_TOKEN)"
[[ -n "$TOKEN" ]] || die ".env 中缺少 TOKEN"
[[ "$TOKEN" == "$VITE_TOKEN" ]] ||
  die ".env 中 TOKEN 与 VITE_API_TOKEN 不一致，前端会全部 401"

# ---------- 2. 前端产物 ----------
if [[ $DO_BUILD -eq 1 ]]; then
  (cd "$REPO" && pnpm build) || die "pnpm build 失败"
fi
[[ -f "$REPO/dist/index.html" ]] ||
  die "缺少 $REPO/dist/index.html；先执行 pnpm build，或加 --build 重新构建"

# ---------- 3. 运行时环境文件（放 ~/.config，避免口令进入仓库） ----------
mkdir -p "$CONFIG_DIR" "$UNIT_DIR"
install -m 600 /dev/null "$ENV_FILE"
cat >"$ENV_FILE" <<EOF
TOKEN=$TOKEN
DB_PATH=$REPO/server/data/tracker.db
PORT=$PORT
EOF

# ---------- 4. 用户级 systemd 单元 ----------
cat >"$UNIT_DIR/${SERVICE}.service" <<EOF
[Unit]
Description=project-tracker server

[Service]
Type=simple
WorkingDirectory=$REPO
EnvironmentFile=$ENV_FILE
Environment=NODE_ENV=production
ExecStart=$RUN_SHELL -ic 'exec $NODE_CMD "$REPO/server/server.ts"'
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=default.target
EOF

cat >"$UNIT_DIR/${BACKUP_SERVICE}.service" <<EOF
[Unit]
Description=project-tracker daily backup

[Service]
Type=oneshot
EnvironmentFile=$ENV_FILE
Environment=BACKUP_DIR=$BACKUP_DIR
Environment=BACKUP_KEEP=$BACKUP_KEEP
ExecStart=$RUN_SHELL -ic 'exec $NODE_CMD "$REPO/deploy/backup.mjs"'
EOF

cat >"$UNIT_DIR/${BACKUP_SERVICE}.timer" <<EOF
[Unit]
Description=project-tracker daily backup timer

[Timer]
OnCalendar=*-*-* 03:30:00
Persistent=true
Unit=${BACKUP_SERVICE}.service

[Install]
WantedBy=timers.target
EOF

# ---------- 5. 启用并重启 ----------
systemctl --user daemon-reload
systemctl --user enable "$SERVICE"
systemctl --user restart "$SERVICE"
systemctl --user enable --now "${BACKUP_SERVICE}.timer"

# ---------- 6. 未登录也保持运行 ----------
if [[ "$(loginctl show-user "$USER" -p Linger --value 2>/dev/null || true)" != "yes" ]]; then
  loginctl enable-linger "$USER" 2>/dev/null ||
    echo "提示: 未能开启 linger，注销后服务会停止。需要时执行: loginctl enable-linger $USER" >&2
fi

# ---------- 7. 健康检查 ----------
ok=0
for _ in $(seq 1 15); do
  # 端口无监听时 SYN 可能被丢弃，不限时会让每次探测干等 10s 连接超时
  if "$NODE_BIN" --input-type=module -e "const r = await fetch('http://127.0.0.1:${PORT}/healthz', { signal: AbortSignal.timeout(2000) }); process.exit(r.ok ? 0 : 1);" 2>/dev/null; then
    ok=1
    break
  fi
  sleep 1
done
if [[ $ok -ne 1 ]]; then
  journalctl --user -u "$SERVICE" -n 30 --no-pager
  die "健康检查失败：/healthz 未返回 200"
fi

cat <<EOF

安装完成（用户级 systemd，未改动系统目录）。

  状态      systemctl --user status $SERVICE
  日志      journalctl --user -u $SERVICE -f
  重启      systemctl --user restart $SERVICE
  本机访问  http://127.0.0.1:$PORT
  配置      $ENV_FILE
  单元      $UNIT_DIR
  备份      systemctl --user list-timers ${BACKUP_SERVICE}.timer
            输出到 $BACKUP_DIR，保留最近 $BACKUP_KEEP 份

Windows 侧（本脚本不执行，需管理员 PowerShell）：

  放行端口
    New-NetFirewallRule -DisplayName "project-tracker" -Direction Inbound -Protocol TCP -LocalPort $PORT -Action Allow

  开机唤醒 WSL（登录时触发；linger 已开则 WSL 一起来服务就在）
    wsl.exe -d <发行版名> --exec true
EOF
