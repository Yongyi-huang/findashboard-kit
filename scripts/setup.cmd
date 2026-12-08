@echo off
rem scripts\setup.cmd —— Windows 安装入口，转发到 PowerShell
rem 不依赖 WSL、Git Bash 或 /bin/sh
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup.ps1" %*
exit /b %ERRORLEVEL%
