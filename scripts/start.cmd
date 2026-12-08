@echo off
rem scripts\start.cmd —— Windows 启动入口
rem 不依赖 WSL、Git Bash 或 /bin/sh
node "%~dp0start.mjs" %*
exit /b %ERRORLEVEL%
