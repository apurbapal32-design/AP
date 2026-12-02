@echo off
setlocal
set "SCRIPT_DIR=%~dp0"
cd /d "%SCRIPT_DIR%"
set "PATH=C:\Program Files\nodejs;C:\Program Files\Git\cmd;%PATH%"

echo ===================================================================
echo Muhurat Terminal - GitHub Sync & Push
echo Repository: https://github.com/finurl/muhurat.git
echo ===================================================================
echo.

node scripts\github-auto-sync.mjs --once
if %errorlevel% neq 0 (
    echo.
    echo [Error] GitHub sync failed. Check git authentication or run: git push -u origin main
    pause
    exit /b %errorlevel%
)

echo.
echo [Done] Repository synced to https://github.com/finurl/muhurat
pause
