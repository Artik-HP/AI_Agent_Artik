# Сборка Windows

На Windows x64 с Node 24 и npm:

```powershell
cd 'D:\Проекты\AI_Agent_Artik\apps\storeflow-desktop'
npm ci
npm run build:win
```

Результат в release: NSIS `StoreFlow-Setup-0.1.0.exe`,
portable `StoreFlow-Portable-0.1.0.exe`, win-unpacked с основным EXE.
К конечному пользователю Node.js не требуется: runtime включён в Electron.
SQLite встроена в runtime; npmRebuild выключен, сторонних нативных модулей нет.
В ресурсы EXE включаются icon/metadata из shared/brand.ts; подпись отключена
через signExecutable=false. Для коммерческой цифровой подписи нужны реальные
сертификат и защищённый процесс подписания. Неподписанный EXE может вызывать SmartScreen.

Workflow `.github/workflows/storeflow-windows.yml` использует windows-latest и npm ci,
проверяет TypeScript, lint, unit/integration, Electron UI, собирает оба EXE и загружает
artifact StoreFlow-Windows-x64. В этом сеансе push/запуск GitHub Actions не выполнялись.
Локальная сборка доступна независимо от CI.

Проверка готового EXE в отдельной временной базе:

```powershell
$env:STOREFLOW_PACKAGED_EXE = (Resolve-Path 'release/win-unpacked/StoreFlow Business Manager.exe').Path
npx playwright test
Remove-Item Env:\STOREFLOW_PACKAGED_EXE
```

Тесты передают `--verify` и временный STOREFLOW_TEST_DATA; обычный запуск готового
приложения игнорирует эту переменную. `--smoke` открывает пустую временную базу,
делает screenshot и завершает процесс. Эти режимы не затрагивают рабочие данные.
Подробные фактические результаты сборки/запуска — STORE_MANAGER_PROGRESS.md.
