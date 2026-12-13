@echo off
setlocal
if not defined LOCALAPPDATA (
  echo LOCALAPPDATA is required for the Windows preview profile.
  exit /b 1
)
set "WOTB_BENCH_PROFILES=%LOCALAPPDATA%\WoTBTools\WindowsIntegrationPreview\profiles"
"%~dp0electron.exe"
exit /b %ERRORLEVEL%
