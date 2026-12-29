@echo off
rem qianli dashboard on-demand launcher (2026-11-07, fixed 2026-12-25)
rem Keep pure ASCII + CRLF: UTF-8 Chinese comments with LF break cmd.exe under CP936.
call "%~dp0autostart.bat"
rem Wait briefly for port 3100 to listen when cold-starting node server.js
set /a _WAIT=0
:wait_3100
netstat -ano | findstr /C:":3100 " | findstr "LISTENING" >nul 2>&1 && goto :open_url
set /a _WAIT+=1
if %_WAIT% GEQ 10 goto :open_url
ping -n 2 127.0.0.1 >nul 2>&1
goto :wait_3100
:open_url
start "" http://127.0.0.1:3100
exit /b 0
