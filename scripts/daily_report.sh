#!/bin/bash
# ============================================================
# 每日日报流水线：取数 → 打分 → 生成骨架 → 验收
# ============================================================
# 这是仓库里唯一真实可用的日报生产入口。
# 历史上的 scripts/start_scheduler.sh 指向不存在的 python/task.py，已删除。
#
# 用法：
#   bash scripts/daily_report.sh                 # 跑当天
#   bash scripts/daily_report.sh 20261208        # 跑指定日期（YYYYMMDD）
#   bash scripts/daily_report.sh 20261208 --merge manual.json   # 手工补数
#   bash scripts/daily_report.sh --check         # 只验收已有日报
#
# 产出：
#   data/reports/<YYYY-MM-DD>.json  —— 页面读取的唯一数据入口
#
# 退出码：0 成功 / 1 步骤失败 / 2 参数错误 / 3 缺 akshare
# ============================================================

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"
METHOD_DIR="$PROJECT_ROOT/skills/market-sentiment-methodology"
SCRIPTS="$METHOD_DIR/scripts"

# ---- Python 解释器：优先用 setup 建好的 .venv ----
if [ -x "$PROJECT_ROOT/.venv/bin/python" ]; then
    PY="$PROJECT_ROOT/.venv/bin/python"
elif [ -x "$PROJECT_ROOT/.venv/Scripts/python.exe" ]; then
    PY="$PROJECT_ROOT/.venv/Scripts/python.exe"
elif command -v python3 >/dev/null 2>&1; then
    PY="python3"
elif command -v python >/dev/null 2>&1; then
    PY="python"
else
    echo "错误：找不到 Python。请先运行 scripts/setup" >&2
    exit 1
fi

# ---- 参数解析 ----
CHECK_ONLY=0
MERGE_FILE=""
DATE_ARG=""

while [ $# -gt 0 ]; do
    case "$1" in
        --check) CHECK_ONLY=1; shift ;;
        --merge)
            if [ $# -lt 2 ]; then echo "错误：--merge 需要文件路径" >&2; exit 2; fi
            MERGE_FILE="$2"; shift 2 ;;
        -h|--help)
            sed -n '2,20p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
            exit 0 ;;
        *)
            if echo "$1" | grep -qE '^[0-9]{8}$'; then
                DATE_ARG="$1"; shift
            else
                echo "错误：无法识别的参数 $1（日期需为 YYYYMMDD）" >&2
                exit 2
            fi ;;
    esac
done

# YYYYMMDD → YYYY-MM-DD（页面与 report-store 用的格式）
if [ -n "$DATE_ARG" ]; then
    RAW_DATE="$DATE_ARG"
else
    RAW_DATE="$(date +%Y%m%d)"
fi
DASH_DATE="${RAW_DATE:0:4}-${RAW_DATE:4:2}-${RAW_DATE:6:2}"
REPORT_PATH="$PROJECT_ROOT/data/reports/$DASH_DATE.json"

mkdir -p "$PROJECT_ROOT/data/reports"

# ---- 只验收模式 ----
if [ "$CHECK_ONLY" -eq 1 ]; then
    if [ ! -f "$REPORT_PATH" ]; then
        echo "错误：$REPORT_PATH 不存在，先跑一次生成" >&2
        exit 1
    fi
    "$PY" "$SCRIPTS/build_report.py" check "$REPORT_PATH"
    exit $?
fi

echo "============================================"
echo "  每日日报流水线"
echo "  日期：$DASH_DATE"
echo "  Python：$PY"
echo "============================================"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT
SNAP="$TMP_DIR/snapshot.json"
SCORE="$TMP_DIR/score.json"

# ---- 0. 盘中异动板块分时采样 ----
# 每次运行追加一个时刻；盘中多点运行自然累积成分时序列。
# 采样失败（多为行情源限流）不阻断主链路，该图会保持空态。
echo ""
echo "[0/4] 盘中异动板块分时采样..."
if ! "$PY" "$SCRIPT_DIR/fetch_intraday_sectors.py" --date "$RAW_DATE"; then
    echo "警告：本次采样失败，日报将不展示盘中异动板块（不填假数据）。" >&2
fi

# ---- 1. 取数 ----
echo ""
echo "[1/4] 取数（akshare）..."
FETCH_ARGS=(--date "$RAW_DATE" --out "$SNAP")
if [ -n "$MERGE_FILE" ]; then
    if [ ! -f "$MERGE_FILE" ]; then
        echo "错误：--merge 文件不存在：$MERGE_FILE" >&2
        exit 2
    fi
    FETCH_ARGS+=(--merge "$MERGE_FILE")
fi

if ! "$PY" "$SCRIPTS/fetch_snapshot.py" "${FETCH_ARGS[@]}"; then
    echo ""
    echo "取数失败。常见原因：" >&2
    echo "  - 未装 akshare：$PY -m pip install -r requirements.txt" >&2
    echo "  - 盘中取数涨跌家数不完整：15:00 收盘后重跑" >&2
    echo "  - 东方财富限流：等 5 分钟以上再试，不要连续重试" >&2
    echo "不想装环境？填 skills/market-sentiment-methodology/templates/manual-input.json" >&2
    echo "然后：bash scripts/daily_report.sh $RAW_DATE --merge <该文件>" >&2
    exit 1
fi

# ---- 2. 打分 ----
echo ""
echo "[2/4] 打分（六因子温度 v2 + 主线识别）..."
if ! "$PY" "$SCRIPTS/score.py" "$SNAP" --out "$SCORE"; then
    echo "打分失败" >&2
    exit 1
fi

# ---- 3. 生成骨架 ----
echo ""
echo "[3/4] 生成日报骨架..."
if ! "$PY" "$SCRIPTS/build_report.py" build "$SNAP" --score "$SCORE" --out "$REPORT_PATH"; then
    echo "生成失败" >&2
    exit 1
fi

# ---- 4. 验收 ----
echo ""
echo "[4/4] 验收（判断字段需人工填写）..."
"$PY" "$SCRIPTS/build_report.py" check "$REPORT_PATH"
CHECK_EXIT=$?

echo ""
echo "============================================"
if [ $CHECK_EXIT -eq 0 ]; then
    echo "✓ 日报就绪：$REPORT_PATH"
    echo "  启动页面：bash scripts/start"
else
    echo "⚠ 骨架已生成，但判断字段未填完：$REPORT_PATH"
    echo "  搜索 __TODO__ 逐项填写后重新验收："
    echo "    bash scripts/daily_report.sh $RAW_DATE --check"
    echo "  未填完时页面会显示 EmptyState，不会白屏。"
fi
echo "============================================"

exit 0
