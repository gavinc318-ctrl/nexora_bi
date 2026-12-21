#!/bin/bash
# 把假 ICP 接口装成系统服务 oss911-fake-icp（开发期工具，不交付，AS-32；只在开发机上用）。
#
# 用法：  sudo test/fake_icp/install-service.sh [种子]      装好（或改种子后重装）并立即启动，开机自启
#         sudo test/fake_icp/install-service.sh --remove   停止并删除
#
# 为什么是系统服务而不是用户服务（systemctl --user）：账号口令在 /etc/oss911/icp.env（airflow 所有、0600），
# 用户服务读不到，只能把口令复制出 /etc/oss911——违反凭据只放一处的规矩（CLAUDE.md 第 7 节）；另外开发账号没开
# linger，用户服务在退出登录时就停了。系统服务以 LoadCredential 让 systemd（root）读这份文件、交给本进程私有的
# 凭据目录，进程本身以调用 sudo 的这个用户运行；口令不上命令行（start.sh 那种做法 ps 看得到）。
#
# 服务用的是工作副本里的 server.py：改了代码要 sudo systemctl restart oss911-fake-icp。
# 运行中改「此刻」、注入故障仍用 /_fake/control；重启后这些设置回到默认。
set -euo pipefail

UNIT=oss911-fake-icp
UNIT_FILE=/etc/systemd/system/$UNIT.service
ENV_FILE=/etc/oss911/icp.env
HERE=$(cd "$(dirname "$0")" && pwd)

if [[ $EUID -ne 0 ]]; then
    echo "要以 sudo 运行：sudo $0 $*" >&2; exit 1
fi

if [[ ${1:-} == --remove ]]; then
    systemctl disable --now "$UNIT" 2>/dev/null || true
    rm -f "$UNIT_FILE"
    systemctl daemon-reload
    echo "已停止并删除 $UNIT。"
    exit 0
fi

SEED=${1:-1}
[[ $SEED =~ ^[0-9]+$ ]] || { echo "种子须为整数：'$SEED'" >&2; exit 1; }
RUN_AS=${SUDO_USER:-}
if [[ -z $RUN_AS || $RUN_AS == root ]]; then
    echo "以普通用户经 sudo 运行（服务以该用户身份跑工作副本里的 server.py）" >&2; exit 1
fi
[[ -r $ENV_FILE ]] || { echo "没有 $ENV_FILE：先跑 30-python。" >&2; exit 1; }
# 先用同一套解析核对 icp.env 齐全，免得装上一个起不来的服务
python3 -B -I -c "import sys; sys.path.insert(0, '$HERE'); import server; print('icp.env：账号 %s，端口 %d' % server.read_env_file('$ENV_FILE')[::2])"

# 前台的 start.sh 若还开着，会占住端口
port=$(python3 -B -I -c "import sys; sys.path.insert(0, '$HERE'); import server; print(server.read_env_file('$ENV_FILE')[2])")
if ss -ltn "sport = :$port" | grep -q LISTEN && ! systemctl is-active --quiet "$UNIT"; then
    echo "端口 $port 已被占用（多半是 start.sh 起的假接口还开着）：到它的终端按 Ctrl+C 后再装。" >&2
    echo "查看占用者：  sudo ss -ltnp 'sport = :$port'" >&2
    exit 1
fi

cat > "$UNIT_FILE" <<EOF
# Installed by test/fake_icp/install-service.sh -- development only, not delivered (AS-32)
[Unit]
Description=Fake ICP interface for development (AS-32, not delivered)
After=network.target

[Service]
Type=simple
User=$RUN_AS
# systemd reads the ingestion program's env file and hands this process a private copy (%d = its credentials
# directory); the password stays out of the command line and nothing is copied out of /etc/oss911
LoadCredential=icp.env:$ENV_FILE
Environment=PYTHONDONTWRITEBYTECODE=1
ExecStart=/usr/bin/python3 -s $HERE/server.py --seed $SEED --env-file %d/icp.env
Restart=on-failure
RestartSec=5
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=read-only

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable "$UNIT" >/dev/null
systemctl restart "$UNIT"

for _ in $(seq 1 10); do
    ss -ltn "sport = :$port" | grep -q LISTEN && break
    sleep 1
done
if ss -ltn "sport = :$port" | grep -q LISTEN; then
    echo "$UNIT 已启动：端口 $port，种子 $SEED，以 $RUN_AS 运行，开机自启。"
    echo "状态：systemctl status $UNIT    日志：journalctl -u $UNIT -f"
else
    echo "$UNIT 没有在端口 $port 上监听。看日志：journalctl -u $UNIT -n 40" >&2
    exit 1
fi
