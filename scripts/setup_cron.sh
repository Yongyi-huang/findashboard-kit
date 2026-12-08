#!/bin/bash
# ============================================================
# 设置每日自动更新 A 股收盘日报的定时任务（cron）
# ============================================================
# 每个交易日（周一到周五）17:15 自动运行。
#
# 历史说明：本脚本原先指向 scripts/auto_update_daily_report.py，
# 该文件从不存在 —— 装完 cron 也是每晚失败一次。
# 现已改为指向真实可用的 scripts/daily_report.sh。
#
# 用法：
#   bash scripts/setup_cron.sh          # 安装
#   bash scripts/setup_cron.sh remove   # 移除
# ============================================================

set -uo pipefail

PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SCRIPT_PATH="$PROJECT_ROOT/scripts/daily_report.sh"
LOG_PATH="$PROJECT_ROOT/logs/auto_update.log"

mkdir -p "$PROJECT_ROOT/logs"

ACTION="${1:-install}"

if [ "$ACTION" = "remove" ]; then
    if crontab -l 2>/dev/null | grep -q "daily_report.sh"; then
        crontab -l 2>/dev/null | grep -v "daily_report.sh" | crontab -
        echo "已移除日报定时任务"
    else
        echo "未找到相关定时任务"
    fi
    exit 0
fi

# ---- 前置检查：脚本必须存在（这是旧版最大的坑）----
if [ ! -f "$SCRIPT_PATH" ]; then
    echo "错误：找不到 $SCRIPT_PATH" >&2
    exit 1
fi

# ---- 前置检查：cron 是否可用 ----
if ! command -v crontab >/dev/null 2>&1; then
    echo "错误：系统没有 crontab（Windows / WSL 未装 cron / 精简容器）" >&2
    echo "改用前台常驻方式：" >&2
    echo "  bash scripts/start_scheduler.sh" >&2
    exit 1
fi

# ---- 前置检查：Python 与 akshare ----
if [ -x "$PROJECT_ROOT/.venv/bin/python" ]; then
    PY="$PROJECT_ROOT/.venv/bin/python"
elif [ -x "$PROJECT_ROOT/.venv/Scripts/python.exe" ]; then
    PY="$PROJECT_ROOT/.venv/Scripts/python.exe"
elif command -v python3 >/dev/null 2>&1; then
    PY="$(command -v python3)"
else
    echo "错误：未找到 python3，请先运行 scripts/setup" >&2
    exit 1
fi

if ! "$PY" -c "import akshare" >/dev/null 2>&1; then
    echo "错误：$PY 未安装 akshare" >&2
    echo "请先运行：scripts/setup（或 $PY -m pip install -r requirements.txt）" >&2
    exit 1
fi

# ---- 添加 cron job ----
# 17:15 运行，仅在周一到周五（1-5）
CRON_JOB="15 17 * * 1-5 cd $PROJECT_ROOT && /bin/bash $SCRIPT_PATH >> $LOG_PATH 2>&1"

if crontab -l 2>/dev/null | grep -q "daily_report.sh"; then
    echo "定时任务已存在，无需重复添加："
    crontab -l | grep "daily_report.sh"
else
    (crontab -l 2>/dev/null; echo "$CRON_JOB") | crontab -
    echo "定时任务已添加："
    echo "  $CRON_JOB"
fi

echo ""
echo "当前所有定时任务："
crontab -l 2>/dev/null || echo "  无"

echo ""
echo "日志文件位置：$LOG_PATH"
echo ""
echo "手动测试运行（建议先跑一次确认能用）："
echo "  bash $SCRIPT_PATH"
echo ""
echo "查看定时任务日志："
echo "  tail -f $LOG_PATH"
echo ""
echo "移除任务："
echo "  bash $0 remove"
