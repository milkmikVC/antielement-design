@echo off
setlocal enabledelayedexpansion

for %%I in ("%~dp0..") do set "PLUGIN_ROOT=%%~fI"

set "ENTRY_FILE=%PLUGIN_ROOT%\mcp-server\dist\index.mjs"
if not exist "%ENTRY_FILE%" (
  if exist "%PLUGIN_ROOT%\mcp-server\dist\index.js" (
    set "ENTRY_FILE=%PLUGIN_ROOT%\mcp-server\dist\index.js"
  )
)

if not exist "%ENTRY_FILE%" (
  echo antielement-design: bundled MCP server entrypoint not found under "%PLUGIN_ROOT%\mcp-server\dist\" >&2
  exit /b 1
)

set "NODE_BIN="

for /f "delims=" %%N in ('where node 2^>nul') do (
  if not defined NODE_BIN (
    if exist "%%~fN" set "NODE_BIN=%%~fN"
  )
)

if not defined NODE_BIN if defined ProgramFiles if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_BIN=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_BIN if defined ProgramFiles^(x86^) if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "NODE_BIN=%ProgramFiles(x86)%\nodejs\node.exe"
if not defined NODE_BIN if defined LOCALAPPDATA if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE_BIN=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined NODE_BIN if defined NVM_SYMLINK if exist "%NVM_SYMLINK%\node.exe" set "NODE_BIN=%NVM_SYMLINK%\node.exe"
if not defined NODE_BIN if defined USERPROFILE if exist "%USERPROFILE%\.volta\bin\node.exe" set "NODE_BIN=%USERPROFILE%\.volta\bin\node.exe"
if not defined NODE_BIN if defined USERPROFILE if exist "%USERPROFILE%\scoop\shims\node.exe" set "NODE_BIN=%USERPROFILE%\scoop\shims\node.exe"
if not defined NODE_BIN if defined APPDATA if exist "%APPDATA%\fnm\aliases\default\node.exe" set "NODE_BIN=%APPDATA%\fnm\aliases\default\node.exe"
if not defined NODE_BIN if defined LOCALAPPDATA if exist "%LOCALAPPDATA%\fnm\aliases\default\node.exe" set "NODE_BIN=%LOCALAPPDATA%\fnm\aliases\default\node.exe"

if not defined NODE_BIN if defined NVM_HOME if exist "%NVM_HOME%" (
  for /f "delims=" %%D in ('dir /b /ad /o-n "%NVM_HOME%" 2^>nul') do (
    if not defined NODE_BIN if exist "%NVM_HOME%\%%D\node.exe" set "NODE_BIN=%NVM_HOME%\%%D\node.exe"
  )
)

if not defined NODE_BIN if defined APPDATA if exist "%APPDATA%\nvm" (
  for /f "delims=" %%D in ('dir /b /ad /o-n "%APPDATA%\nvm" 2^>nul') do (
    if not defined NODE_BIN if exist "%APPDATA%\nvm\%%D\node.exe" set "NODE_BIN=%APPDATA%\nvm\%%D\node.exe"
  )
)

if defined NODE_BIN (
  for %%D in ("%NODE_BIN%") do set "PATH=%%~dpD;%PATH%"
  "%NODE_BIN%" "%ENTRY_FILE%" %*
  exit /b %ERRORLEVEL%
)

set "APP_BIN="
if exist "%PLUGIN_ROOT%\bin\desktop-exec-path.txt" (
  for /f "usebackq delims=" %%A in ("%PLUGIN_ROOT%\bin\desktop-exec-path.txt") do (
    if not defined APP_BIN if exist "%%~fA" set "APP_BIN=%%~fA"
  )
)

if not defined APP_BIN if defined ProgramFiles if exist "%ProgramFiles%\Antielement Design\Antielement Design.exe" (
  set "APP_BIN=%ProgramFiles%\Antielement Design\Antielement Design.exe"
)
if not defined APP_BIN if defined LOCALAPPDATA if exist "%LOCALAPPDATA%\Programs\Antielement Design\Antielement Design.exe" (
  set "APP_BIN=%LOCALAPPDATA%\Programs\Antielement Design\Antielement Design.exe"
)
if not defined APP_BIN if defined LOCALAPPDATA if exist "%LOCALAPPDATA%\Programs\antielement-design\Antielement Design.exe" (
  set "APP_BIN=%LOCALAPPDATA%\Programs\antielement-design\Antielement Design.exe"
)

if defined APP_BIN (
  set "ELECTRON_RUN_AS_NODE=1"
  "%APP_BIN%" "%ENTRY_FILE%" %*
  exit /b %ERRORLEVEL%
)

echo antielement-design: Node.js not found in PATH or standard Windows locations, and Antielement Design.exe was not found. >&2
exit /b 1
