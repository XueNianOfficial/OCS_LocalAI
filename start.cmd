@echo off
setlocal
cd /d "%~dp0"
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>24||(a===24&&b>=2)?0:1)" >nul 2>&1
if errorlevel 1 (
  echo Install Node.js 24.2 or later from https://nodejs.org/
  pause
  exit /b 1
)
node src/server.js --open
if errorlevel 1 pause
