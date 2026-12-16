@echo off
REM ==========================================================
REM  TuTrago POS - abre la caja en Chrome, pantalla completa,
REM  imprimiendo directo (sin dialogo) en la impresora predeterminada.
REM  Doble clic para iniciar. Para salir: Alt+F4.
REM ==========================================================
set URL=https://tutrago-pos.vercel.app

set CHROME="%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not exist %CHROME% set CHROME="%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if not exist %CHROME% set CHROME="%LocalAppData%\Google\Chrome\Application\chrome.exe"
if not exist %CHROME% (
  echo No se encontro Google Chrome. Instalalo desde https://www.google.com/chrome
  pause
  exit /b 1
)

REM Perfil propio de la caja: no se mezcla con el Chrome personal y los datos quedan fijos
start "" %CHROME% --user-data-dir="%LocalAppData%\TuTragoPOS" --kiosk-printing --start-fullscreen --app=%URL% --no-first-run --disable-features=Translate
