#!/usr/bin/env bash
# 裸机安装：把 server.js 交给 systemd 托管，并装上每日备份定时器。
# 用法：./deploy/install.sh [--build]
#   --build  安装前执行 pnpm build（dist/ 缺失或前端有改动时使用）
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVICE="project-tracker"
BACKUP_SERVICE="project-tracker-backup"
ENV_FILE="/etc/project-tracker.env"
PORT="${PORT:-8080}"
BACKUP_DIR="${BACKUP_DIR:-$REPO/server/data/backups}"
BACKUP_KEEP="${BACKUP_KEEP:-14}"
DO_BUILD=0

usage() {
  cat <<'EOF'
用法: ./deploy/install.sh [--build]

环境变量（可选）:
  PORT         监听端口，默认 8080
  BACKUP_DIR   备份输出目录，默认 <仓库>/server/data/backups
  BACKUP_KEEP  备份保留份数，默认 14
  NODE_BIN     指定 node 可执行文件路径（默认自动探测）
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
[[ $EUID -ne 0 ]] || die "请用普通用户运行，脚本内部会调用 sudo"
[[ "$(ps -p 1 -o comm=)" == "systemd" ]] ||
  die "未启用 systemd：WSL 需在 /etc/wsl.conf 写入 [boot] systemd=true 后执行 wsl --shutdown"

NODE_BIN="${NODE_BIN:-$(command -v node || true)}"
if [[ -z "$NODE_BIN" && -x "$HOME/.local/share/fnm/aliases/default/bin/node" ]]; then
  NODE_BIN="$HOME/.local/share/fnm/aliases/default/bin/node"
fi
[[ -n "$NODE_BIN" && -x "$NODE_BIN" ]] ||
  die "找不到 node；请安装 Node ≥ 24，或用 NODE_BIN=/path/to/node 指定"
"$NODE_BIN" --input-type=module -e "await import('node:sqlite')" 2>/dev/null ||
  die "该 node 不支持 node:sqlite（需 Node ≥ 22.13，建议 ≥ 24）：$NODE_BIN"
(cd "$REPO" && "$NODE_BIN" -e "require.resolve('express')") 2>/dev/null ||
  die "后端依赖未安装：先在仓库根执行 pnpm install"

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

sudo -v || die "需要 sudo 权限"

# ---------- 3. 运行时环境文件（放 /etc，避免口令进入仓库） ----------
sudo install -m 600 /dev/null "$ENV_FILE"
sudo tee "$ENV_FILE" >/dev/null <<EOF
TOKEN=$TOKEN
DB_PATH=$REPO/server/data/tracker.db
PORT=$PORT
EOF

# ---------- 4. systemd 单元 ----------
sudo tee "/etc/systemd/system/${SERVICE}.service" >/dev/null <<EOF
[Unit]
Description=project-tracker server
After=network.target

[Service]
Type=simple
User=$(id -un)
WorkingDirectory=$REPO
EnvironmentFile=$ENV_FILE
Environment=NODE_ENV=production
ExecStart="$NODE_BIN" "$REPO/server/server.ts"
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF

sudo tee "/etc/systemd/system/${BACKUP_SERVICE}.service" >/dev/null <<EOF
[Unit]
Description=project-tracker daily backup

[Service]
Type=oneshot
User=$(id -un)
EnvironmentFile=$ENV_FILE
Environment=BACKUP_DIR=$BACKUP_DIR
Environment=BACKUP_KEEP=$BACKUP_KEEP
ExecStart="$NODE_BIN" "$REPO/deploy/backup.mjs"
EOF

sudo tee "/etc/systemd/system/${BACKUP_SERVICE}.timer" >/dev/null <<EOF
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
sudo systemctl daemon-reload
sudo systemctl enable "$SERVICE"
sudo systemctl restart "$SERVICE"
sudo systemctl enable --now "${BACKUP_SERVICE}.timer"

# ---------- 6. 健康检查 ----------
ok=0
for _ in $(seq 1 15); do
  if "$NODE_BIN" --input-type=module -e "const r = await fetch('http://127.0.0.1:${PORT}/healthz'); process.exit(r.ok ? 0 : 1);" 2>/dev/null; then
    ok=1
    break
  fi
  sleep 1
done
if [[ $ok -ne 1 ]]; then
  sudo journalctl -u "$SERVICE" -n 30 --no-pager
  die "健康检查失败：/healthz 未返回 200"
fi

cat <<EOF

安装完成。

  状态      systemctl status $SERVICE
  日志      journalctl -u $SERVICE -f
  本机访问  http://127.0.0.1:$PORT
  备份      systemctl list-timers ${BACKUP_SERVICE}.timer
            输出到 $BACKUP_DIR，保留最近 $BACKUP_KEEP 份

Windows 侧（本脚本不执行，需管理员 PowerShell）：

  放行端口
    New-NetFirewallRule -DisplayName "project-tracker" -Direction Inbound -Protocol TCP -LocalPort $PORT -Action Allow

  开机唤醒 WSL（登录时触发）
    wsl.exe -d <发行版名> --exec systemctl start $SERVICE
EOF
