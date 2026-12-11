@echo off
setlocal
cd /d "%~dp0"
where py >nul 2>nul
if errorlevel 1 (set "CHESS_PY=python") else (set "CHESS_PY=py -3")
%CHESS_PY% -c "import sys; sys.exit(not sys.version_info[:2] >= (3, 10))"
if errorlevel 1 goto fail
if not exist ".venv\Scripts\python.exe" (
  %CHESS_PY% -m venv .venv
  if errorlevel 1 goto fail
)
fc /b requirements.txt .venv\quiet-chess-requirements.txt >nul 2>nul
if errorlevel 1 (
  ".venv\Scripts\python.exe" -m pip install -r requirements.txt
  if errorlevel 1 goto fail
  copy /y requirements.txt .venv\quiet-chess-requirements.txt >nul
)
if not defined CHESS_HOST set "CHESS_HOST=127.0.0.1"
if not defined CHESS_PORT set "CHESS_PORT=8765"
set "CHESS_ENV="
if exist .env set "CHESS_ENV=--env-file .env"
echo Open http://127.0.0.1:%CHESS_PORT%
".venv\Scripts\python.exe" -m uvicorn app:app --host "%CHESS_HOST%" --port "%CHESS_PORT%" --ws-max-size 4096 --no-access-log %CHESS_ENV%
if errorlevel 1 goto fail
exit /b 0
:fail
echo Could not start Quiet Chess. Python 3.10 or later is required.
pause
exit /b 1
