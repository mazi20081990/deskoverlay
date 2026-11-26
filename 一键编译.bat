@echo off
chcp 65001 >nul
REM DeskOverlay 定制版一键编译脚本（GNU/MinGW 工具链）
REM 双击编译 debug 版；命令行加参数 release 编译精简版

setlocal
set "RUSTUP_TOOLCHAIN=stable-x86_64-pc-windows-gnu"
set "PATH=D://mingw64//bin;C://Users//mazi2//.cargo//bin;%PATH%"
set "CC=D://mingw64//bin//gcc.exe"
set "CXX=D://mingw64//bin//g++.exe"
set "RC=D://mingw64//bin//windres.exe"
set "AR=D://mingw64//bin//ar.exe"
set "CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER=D://mingw64//bin//gcc.exe"

cd /d "%~dp0src-tauri"

if /i "%~1"=="release" (
  set "PROFILE=release"
  set "CARGO_ARGS=--release"
) else (
  set "PROFILE=debug"
  set "CARGO_ARGS="
)

echo === 开始编译 %PROFILE% 版（首次约 10-20 分钟）===
cargo build %CARGO_ARGS%
if errorlevel 1 (
  echo.
  echo [编译失败] 若错误是 os error 3，请手动建目录 target\%PROFILE%\build\build 后重跑。
  pause
  exit /b 1
)

set "OUTDIR=..\target\%PROFILE%"
set "DLL_SRC="
for /d %%D in ("%OUTDIR%\build\webview2-com-sys\*") do (
  if exist "%%D\out\x64\WebView2Loader.dll" set "DLL_SRC=%%D\out\x64\WebView2Loader.dll"
)
if defined DLL_SRC (
  copy /Y "%DLL_SRC%" "%OUTDIR%\WebView2Loader.dll" >nul
  echo 已复制 WebView2Loader.dll
)

echo.
echo === 编译完成 ===
echo 可执行文件：%cd%\%OUTDIR%\deskoverlay.exe
echo 请连同同目录的 WebView2Loader.dll 一起使用
pause
