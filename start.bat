@echo off
REM Music Composer - Windows launcher. Double-click this file, or run start.bat in a terminal.
setlocal
cd /d "%~dp0"

where python >nul 2>nul
if errorlevel 1 (
  echo Python was not found. Install Python 3.11+ from https://www.python.org/downloads/
  echo IMPORTANT: tick "Add python.exe to PATH" in the installer, then run this again.
  pause & exit /b 1
)
where npm >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install the LTS version from https://nodejs.org then run this again.
  pause & exit /b 1
)

if not exist "backend\.venv\Scripts\python.exe" (
  echo == Setting up the Python engine ^(first run only, a few minutes^)...
  python -m venv backend\.venv || (pause & exit /b 1)
  backend\.venv\Scripts\python.exe -m pip install -q --upgrade pip
  backend\.venv\Scripts\python.exe -m pip install -q -r backend\requirements.txt || (pause & exit /b 1)
)
if not exist "frontend\node_modules" (
  echo == Installing the web app ^(first run only^)...
  pushd frontend & call npm install --no-audit --no-fund & popd
)

where claude >nul 2>nul
if errorlevel 1 (
  echo == Claude Code not found: everything works except "Ask Claude". See README to enable it.
) else (
  echo == Claude Code found: "Ask Claude" will use your Anthropic login.
)

echo == Building the web app...
pushd frontend & call npx vite build --logLevel warn & popd

echo.
echo == Music Composer is running at http://localhost:8000   ^(close this window to quit^)
start "" http://localhost:8000
cd backend
.venv\Scripts\python.exe -m uvicorn app:app --host 127.0.0.1 --port 8000
pause
