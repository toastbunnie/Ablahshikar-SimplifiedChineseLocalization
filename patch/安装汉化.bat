@echo off
chcp 65001 >nul
"%~dp0runtime\node.exe" "%~dp0install.js" install %*
set "result=%ERRORLEVEL%"
echo.
pause
exit /b %result%
