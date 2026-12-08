# scripts/setup.ps1 —— 一键安装（Windows）
#
# 不依赖 WSL、Git Bash 或 /bin/sh。
# 幂等：重复运行不报错，已有的 .venv 和 node_modules 不会重建。
# 只写仓库内的依赖与虚拟环境，不改任何全局配置、不碰别的工具的登录。
#
# 用法：
#   scripts\setup.cmd
#   scripts\setup.cmd --skip-doctor
#   scripts\setup.cmd --no-akshare
#   scripts\setup.cmd --skip-npm

param(
  [switch]$SkipDoctor,
  [switch]$NoAkshare,
  [switch]$SkipNpm
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

function Fail($msg) {
  Write-Host "[setup] $msg" -ForegroundColor Red
  exit 1
}

# ---------------------------------------------------------------- 前置检查
# 注意：不要写 node -p 'process.versions.node.split(".")[0]'。
# Windows 的 node 是 node.cmd 包装，会把内层双引号全部剥掉，
# node 收到 process.versions.node.split(.)[0] 直接 SyntaxError。
# 实测三种写法：变量传参同样被剥；node -p process.version 可以（无引号）；
# 走 stdin 稳定可用。用 stdin。
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Fail "未找到 Node.js。请先装 Node 20 LTS 或更高版本：https://nodejs.org"
}

$nodeMajor = [int]('process.versions.node.split(".")[0]' | node -p)
if ($nodeMajor -lt 20) {
  $nodeFull = node -p process.version
  Fail "Node 版本过低（当前 $nodeFull），需要 >= 20。"
}

if (-not $SkipNpm) {
  if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
    Fail "未找到 pnpm。本项目只允许 pnpm（npm 会被 preinstall 钩子拒绝）。安装：npm install -g pnpm"
  }
}

# 找 Python：优先 py 启动器，其次 python3 / python
#
# 坑：Windows 上 PATH 里的 python / python3 常解析到
# C:\Users\<用户>\AppData\Local\Microsoft\WindowsApps\python.exe ——
# 那是微软商店的占位转发器，执行任何命令都返回退出码 9009（命令未找到），
# Get-Command 能看到它，但它不是真 Python。必须跳过。
# 注意：$args 是 PowerShell 保留自动变量，不能当普通变量赋值，用 $pyArgs。
$python = $null
$versionProbe = 'import sys; raise SystemExit(0 if sys.version_info >= (3,10) else 1)'

function Test-RealPython($cand) {
  $cmd = Get-Command $cand -ErrorAction SilentlyContinue
  if ($null -eq $cmd) { return $false }
  # 跳过 WindowsApps 占位转发器
  if ($cmd.Source -like '*WindowsApps*') { return $false }
  $pyArgs = if ($cand -eq 'py') { @('-3', '-c', $versionProbe) } else { @('-c', $versionProbe) }
  & $cand @pyArgs 2>$null
  return ($LASTEXITCODE -eq 0)
}

foreach ($cand in @('py', 'python3', 'python')) {
  if (Test-RealPython $cand) { $python = $cand; break }
}

# 兜底：WorkBuddy 自带的 Python（WindowsApps 占位符挡路时的常见场景）
if ($null -eq $python) {
  $wbRoot = Join-Path $env:USERPROFILE '.workbuddy\binaries\python\versions'
  if (Test-Path $wbRoot) {
    $found = Get-ChildItem $wbRoot -Directory -ErrorAction SilentlyContinue |
             Where-Object { $_.Name -match '^\d+\.\d+\.\d+$' } |
             Sort-Object Name -Descending |
             ForEach-Object { Join-Path $_.FullName 'python.exe' } |
             Where-Object { Test-Path $_ } |
             Select-Object -First 1
    if ($found) {
      & $found -c $versionProbe 2>$null
      if ($LASTEXITCODE -eq 0) { $python = $found }
    }
  }
}

if ($null -eq $python) {
  Fail "未找到可用的 Python 3.10 或更高版本。安装：https://python.org（装完重开终端）"
}

$nodeFull = node -p process.version
Write-Host "[setup] Node $nodeFull / Python $python"

# ---------------------------------------------------------------- Python 虚拟环境
$venvPy = Join-Path $Root '.venv\Scripts\python.exe'
if (-not (Test-Path $venvPy)) {
  Write-Host "[setup] 创建 Python 虚拟环境 .venv ..."
  if ($python -eq 'py') { & py -3 -m venv .venv } else { & $python -m venv .venv }
  if ($LASTEXITCODE -ne 0) { Fail "创建虚拟环境失败。确认 Python 装了 venv 模块。" }
} else {
  Write-Host "[setup] 复用已有 .venv"
}

& $venvPy -c 'import sys; raise SystemExit(0 if sys.version_info >= (3,10) else 1)'
if ($LASTEXITCODE -ne 0) {
  Fail "现有 .venv 的 Python 版本低于 3.10。请删除 .venv 后重新运行。"
}

if (-not $NoAkshare) {
  Write-Host "[setup] 安装 Python 依赖（akshare 体积大，首次可能要几分钟）..."
  & $venvPy -m pip install --upgrade pip --quiet
  & $venvPy -m pip install -r (Join-Path $Root 'requirements.txt') --quiet
  if ($LASTEXITCODE -ne 0) { Fail "安装 Python 依赖失败。" }
} else {
  Write-Host "[setup] 跳过 akshare（--no-akshare）"
}

# ---------------------------------------------------------------- Node 依赖
if (-not $SkipNpm) {
  Write-Host "[setup] 安装 Node 依赖（pnpm install）..."
  & pnpm install --frozen-lockfile
  if ($LASTEXITCODE -ne 0) {
    Write-Host "[setup] lockfile 与 package.json 不同步，退回普通 install..."
    & pnpm install
    if ($LASTEXITCODE -ne 0) { Fail "pnpm install 失败。" }
  }
}

# ---------------------------------------------------------------- 数据目录
New-Item -ItemType Directory -Force -Path (Join-Path $Root 'data\reports') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $Root 'data\events') | Out-Null
Write-Host "[setup] 数据目录就绪：data\reports、data\events"

# ---------------------------------------------------------------- 体检
if (-not $SkipDoctor) {
  Write-Host ""
  Write-Host "[setup] 运行体检 ..."
  & node (Join-Path $Root 'scripts\doctor.mjs')
  $doctorExit = $LASTEXITCODE
  if ($doctorExit -eq 0) {
    # 全 ok
  } elseif ($doctorExit -eq 2) {
    Write-Host ""
    Write-Host "[setup] 安装完成。体检有 warn，按上方提示按需处理。"
  } else {
    Write-Host ""
    Write-Host "[setup] 安装完成，但体检有核心项失败（退出码 $doctorExit）。" -ForegroundColor Red
    Write-Host "[setup] 按上方提示修复后重跑 node scripts\doctor.mjs。" -ForegroundColor Red
    exit $doctorExit
  }
}

Write-Host ""
Write-Host "[setup] 完成。运行 scripts\start.cmd 启动看板。"
