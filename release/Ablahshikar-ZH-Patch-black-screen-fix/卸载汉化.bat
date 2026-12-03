@echo off
chcp 65001 >nul
"%~dp0data\runtime\node.exe" "%~dp0data\install.js" uninstall %*
set "result=%ERRORLEVEL%"
echo.
pause
exit /b %result%
