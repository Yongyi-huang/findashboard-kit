#!/bin/bash
# ============================================================
# 启动每日自动数据采集（前台常驻，Ctrl+C 停止）
# ============================================================
# 历史说明：本脚本原先 `cd python && python3 task.py`，
# 但仓库里没有 python/ 目录，task.py 从不存在 —— 必然失败。
# 现已改为调用真实可用的 scripts/daily_report.sh。
#
# 用法：
#   bash scripts/start_scheduler.sh              # 每天 16:00 跑一次（前台常驻）
#   bash scripts/start_scheduler.sh --once       # 立刻跑一次就退出
#   bash scripts/start_scheduler.sh --time 16:30 # 自定义时间
#
# 长期后台运行请用 cron，见 scripts/setup_cron.sh
# ============================================================

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"
PIPELINE="$SCRIPT_DIR/daily_report.sh"
LOG_DIR="$PROJECT_ROOT/logs"

RUN_ONCE=0
RUN_TIME="16:00"

while [ $# -gt 0 ]; do
    case "$1" in
        --once) RUN_ONCE=1; shift ;;
        --time)
            if [ $# -lt 2 ]; then echo "错误：--time 需要 HH:MM" >&2; exit 2; fi
            RUN_TIME="$2"; shift 2 ;;
        -h|--help)
            sed -n '2,18p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
            exit 0 ;;
        *) echo "错误：无法识别的参数 $1" >&2; exit 2 ;;
    esac
done

if ! echo "$RUN_TIME" | grep -qE '^([01][0-9]|2[0-3]):[0-5][0-9]$'; then
    echo "错误：--time 格式应为 HH:MM（00:00–23:59），收到 $RUN_TIME" >&2
    exit 2
fi

if [ ! -f "$PIPELINE" ]; then
    echo "错误：找不到 $PIPELINE" >&2
    exit 1
fi

mkdir -p "$LOG_DIR"

echo "========================================"
echo "  每日日报自动生产"
echo "========================================"
echo "  执行时间：每天 $RUN_TIME（本地时区）"
echo "  流水线：  scripts/daily_report.sh"
echo "  日志：    $LOG_DIR/daily_report.log"
echo ""
echo "  按 Ctrl+C 停止"
echo "========================================"
echo ""

run_once() {
    echo "--- $(date '+%Y-%m-%d %H:%M:%S') 开始 ---"
    bash "$PIPELINE" 2>&1 | tee -a "$LOG_DIR/daily_report.log"
    local code=${PIPESTATUS[0]}
    echo "--- $(date '+%Y-%m-%d %H:%M:%S') 结束，退出码 $code ---"
    echo ""
    return $code
}

if [ "$RUN_ONCE" -eq 1 ]; then
    run_once
    exit $?
fi

# ---- 前台常驻：睡到目标时间再跑 ----
while true; do
    NOW="$(date +%H:%M)"
    if [ "$NOW" = "$RUN_TIME" ]; then
        run_once
        # 同一分钟内避免重复触发
        sleep 61
    else
        sleep 20
    fi
done
