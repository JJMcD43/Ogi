@echo off
title WeldGuard Server
cd /d %~dp0

echo Starting WeldGuard Server...
echo The browser will open automatically when ready.
echo.

python server.py
pause
