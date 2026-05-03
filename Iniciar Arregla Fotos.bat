@echo off
title Arregla Fotos - Servidor
echo.
echo  ========================================
echo    Arregla Fotos - Editor de Joyeria IA
echo  ========================================
echo.
echo  Iniciando servidor...
echo  Cuando este listo, abre en tu navegador:
echo  http://localhost:3000
echo.
echo  Para detener el servidor, cierra esta ventana.
echo  ========================================
echo.
cd /d "%~dp0"
npm run dev
pause
