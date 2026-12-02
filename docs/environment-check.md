# Проверка среды разработки

**Дата проверки:** 30 ноября 2026 года  
**Область:** текущая Windows-среда проекта «Копилка вкуса». Ubuntu/WSL-проекты не проверялись.

## Результаты

| Проверка | Результат |
|---|---|
| `psql.exe` доступен через PATH | Нет: `Get-Command psql.exe` не нашёл команду. Версию `psql` получить не удалось. |
| PostgreSQL Service в Windows | Службы с именем, содержащим `postgres`, не найдены. |
| Признаки установленного PostgreSQL | Не найдены в проверенных каталогах `C:\Program Files\PostgreSQL`, `C:\Program Files (x86)\PostgreSQL` и стандартных uninstall-ключах реестра HKLM/HKCU. Это означает, что PostgreSQL обычным способом в этих местах не обнаружен; portable/custom installation в иных местах этой проверкой не исключена. |
| Node.js | Доступен как `D:\проекты\node.exe`; версия `v26.13.1`. |
| npm | Доступен как `D:\проекты\npm.cmd`; версия `11.20.0`. |
| Проверка отдельного известного пути Node.js | `D:\проекты\node.exe` существует. Поскольку `Get-Command node.exe` уже нашёл этот файл, PATH-fallback не потребовался. |
| `package.json` в корне проекта | Есть. Объявлены `private: true`, `type: "module"` и script `test: "node --test"`. Поля `dependencies` и `devDependencies` отсутствуют: зависимости не объявлены. |

Тесты в рамках проверки среды не запускались.

## Точные команды проверки

Команды выполнялись в PowerShell из корневой папки проекта. Ни одна из них не меняет файлы, настройки, PATH или состояние служб.

### PostgreSQL и `psql`

```powershell
Get-Command psql.exe -ErrorAction SilentlyContinue
Get-Service -Name '*postgres*' -ErrorAction SilentlyContinue
Test-Path -LiteralPath 'C:\Program Files\PostgreSQL'
Test-Path -LiteralPath 'C:\Program Files (x86)\PostgreSQL'

$uninstallKeys = @(
  'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*'
)
foreach ($key in $uninstallKeys) {
  Get-ItemProperty -Path $key -ErrorAction SilentlyContinue |
    Where-Object { $_.DisplayName -match 'PostgreSQL' } |
    Select-Object DisplayName, DisplayVersion
}
```

Условная проверка версии, если команда найдена:

```powershell
psql --version
```

### Node.js и npm

```powershell
Get-Command node.exe -ErrorAction SilentlyContinue
node --version
Get-Command npm.cmd -ErrorAction SilentlyContinue
npm.cmd --version
Test-Path -LiteralPath 'D:\проекты\node.exe' -PathType Leaf
```

Известный путь запускался бы напрямую только если `node.exe` отсутствует в PATH:

```powershell
& 'D:\проекты\node.exe' --version
```

В этой проверке команда `node.exe` уже была разрешена в `D:\проекты\node.exe`; прямой fallback вызов не требовался.

### Манифест проекта

```powershell
Get-Content -LiteralPath '.\package.json' -Raw -Encoding UTF8
```

Содержимое манифеста:

```json
{
  "private": true,
  "type": "module",
  "scripts": {
    "test": "node --test"
  }
}
```

## Что потребуется для следующего этапа

Для разработки и запуска Node.js тестов текущая среда уже предоставляет Node.js и npm. Тестовую команду проекта можно будет запустить отдельно как `node --test` или `npm test`; в рамках этой проверки они не выполнялись.

Для этапа PostgreSQL потребуется согласовать и предоставить PostgreSQL-инстанс в выбранной инфраструктуре либо отдельную тестовую среду, а также клиентскую команду `psql` или другой утверждённый инструмент подключения. Сейчас `psql` и локальная Windows-служба PostgreSQL не обнаружены. Установка PostgreSQL, создание базы и выбор хостинга в рамках этой проверки не выполнялись и не производились.

## Границы проверки

Не запускались серверы и службы, не создавались базы данных, не устанавливались программы или зависимости, не изменялись файлы и системные настройки. Ubuntu/WSL и другие проекты не проверялись.
