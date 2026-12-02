@echo off
setlocal
title Muhurat Terminal - Automatic GitHub Sync
set "SCRIPT_DIR=%~dp0"
cd /d "%SCRIPT_DIR%"
set "PATH=C:\Program Files\nodejs;C:\Program Files\Git\cmd;%PATH%"

echo ======================================================================
echo   MUHURAT TERMINAL: AUTOMATIC GITHUB UPDATE PIPELINE
echo   Target: https://github.com/finurl/muhurat.git
echo ======================================================================
echo.
echo Select mode:
echo   [1] Sync and Push once (Verify, Commit, Rebase, Push)
echo   [2] Start Continuous Auto-Sync Watcher (Every edit -> GitHub)
echo   [3] Install Git post-commit auto-push hook
echo   [4] Check GitHub sync and auth status
echo.
set /p MODE="Enter choice (1-4, default 2): "
if "%MODE%"=="" set MODE=2

if "%MODE%"=="1" (
    node scripts\github-auto-sync.mjs --once
) else if "%MODE%"=="3" (
    node scripts\github-auto-sync.mjs --install-hooks
) else if "%MODE%"=="4" (
    node scripts\github-auto-sync.mjs --status
) else (
    node scripts\github-auto-sync.mjs --watch
)

pause
