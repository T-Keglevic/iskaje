@echo off
rem Iskaje: kopira snimke stranica iz starih projekata u mapu slike\
rem Pokrenite jednom (dvoklik), prije prvog "git add". Smije se pokrenuti i više puta:
rem kopira samo ono čega još nema.
chcp 65001 >nul
setlocal
set "KRONIKA=D:\Claude work\kr_vol1-main\kr_vol1-main\images"
set "NSK=D:\Claude work\pretraga kajkavskih"
set "CILJ=%~dp0slike"

echo Kopiram fotografije Kronike kotara Krapina...
robocopy "%KRONIKA%" "%CILJ%\kronika_krapina_1" *.jpg /XO /NFL /NDL /NJH /NJS /NP
for %%K in (vitezovic_kronika_1696 jankovic_pabirci_1898 ortner_krapina_1899) do (
  echo Kopiram skenove: %%K ...
  robocopy "%NSK%\%%K" "%CILJ%\%%K" p*.jpg /XO /NFL /NDL /NJH /NJS /NP
)
echo.
echo Gotovo. Provjera (broj datoteka):
for %%K in (kronika_krapina_1 vitezovic_kronika_1696 jankovic_pabirci_1898 ortner_krapina_1899) do (
  for /f %%N in ('dir /b "%CILJ%\%%K\*.jpg" 2^>nul ^| find /c /v ""') do echo   %%K: %%N
)
echo Ocekivano: 492, 240, 222, 212.
pause
