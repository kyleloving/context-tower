@echo off
setlocal
pushd "%~dp0" || exit /b 1
wsl.exe -d Ubuntu --exec bash ./bin/pi-tower-wsl %*
set "result=%errorlevel%"
popd
exit /b %result%
