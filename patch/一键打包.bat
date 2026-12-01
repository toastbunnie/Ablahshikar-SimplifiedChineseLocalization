@echo off
cd /d "%~dp0"
runtime\node.exe ..\tools\pack.js
set "result=%ERRORLEVEL%"
echo.
pause
exit /b %result%
