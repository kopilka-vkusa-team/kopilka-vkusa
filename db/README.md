# PostgreSQL 18 migrations

Миграции применяются только к `kopilka_vkusa_test` от `kopilka_migrator`.
Runner проверяет PostgreSQL 18, текущую базу, LOGIN-роль, выполняет `SET ROLE
kopilka_owner`, берёт advisory lock и применяет каждую миграцию в отдельной
транзакции. Не запускайте миграции от `postgres` и не подменяйте роль через
командную строку.

## Подготовка Windows PowerShell

Убедитесь, что локальная тестовая БД и роли уже подготовлены владельцем
окружения. В частности, `kopilka_migrator` должен иметь разрешённый `SET ROLE`
в `kopilka_owner`. Команды ниже не меняют ExecutionPolicy.

Задайте параметры соединения без сохранения пароля в файле или истории:

```powershell
$env:PGHOST = "localhost"
$env:PGPORT = "5432"
$env:PGUSER = "kopilka_migrator"
$env:PGDATABASE = "kopilka_vkusa_test"
$secret = Read-Host "Пароль kopilka_migrator" -AsSecureString
$pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
try {
    $env:PGPASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    npm.cmd run db:migrate
} finally {
    Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
    Remove-Variable secret, pointer -ErrorAction SilentlyContinue
}
```

Для нового процесса PowerShell повторите блок ввода параметров/пароля. Не
публикуйте вывод с connection string. Runner откажется работать с другой
базой, ролью или major-версией PostgreSQL.

`0009_seed_demo_catalog.sql` выполняется вместе с `scripts/seed-demo-catalog.mjs`
в одной транзакции. Проверяются SHA-256 исходных JSON, точные ID-наборы и
ожидаемые 81 продукт, 162 offers/demo prices, 44 рецепта, 217 ингредиентов и
168 шагов. Seed ничего не обновляет через `ON CONFLICT DO UPDATE`; при
несовпадении весь этап откатывается. `npm.cmd run db:seed` повторно проверяет
уже зафиксированный demo seed, не меняя существующие строки.

## Проверки

```powershell
npm.cmd test
npm.cmd run test:db
```

`npm.cmd run test:db` пропускает основной PostgreSQL-сценарий только если все
тестовые URL отсутствуют. Частично настроенные URL приводят к ошибке.
`npm.cmd run test:db:required` — обязательный режим: он завершается ошибкой до
подключения, если отсутствует любой из перечисленных ниже URL, и не позволяет
интеграционному тесту пройти как skipped.

- `TEST_DATABASE_URL` — локальная `kopilka_vkusa_test`, порт `5432`, login
  `kopilka_migrator`. Только этот URL передаётся migration runner.
- `TEST_ADMIN_DATABASE_URL` — та же база и тот же PostgreSQL instance, login
  `kopilka_test_harness`. Harness должен быть `LOGIN NOINHERIT NOCREATEDB
  NOCREATEROLE NOREPLICATION NOBYPASSRLS` и иметь только membership с `SET
  TRUE`, `INHERIT FALSE`, `ADMIN FALSE` в `api_runtime` и `catalog_moderator`.
  Он не получает прямых табличных прав, `CREATE` на БД, membership в
  `kopilka_owner`, `SUPERUSER` или `BYPASSRLS`. Это отдельный тестовый login;
  не выдавайте его права runtime, worker или migrator и не используйте admin
  URL для миграций.
- `TEST_ROLLBACK_DATABASE_URL` — тот же локальный PostgreSQL instance, но
  отдельная пустая база `kopilka_vkusa_seed_rollback_test`, с login
  `kopilka_migrator`. Тест проверяет migrator и выполняет `SET ROLE
  kopilka_owner` до `CREATE SCHEMA kopilka`; затем в одной транзакции выполняет
  миграции и seed до намеренной ошибки после фактической вставки товара, затем
  делает `ROLLBACK`. Для этого `kopilka_migrator` должен иметь `CONNECT` к
  rollback-БД, а `kopilka_owner` — `CREATE` на ней. Harness не подключается к
  rollback-БД. Существующие объекты не очищаются; если схема `kopilka` уже
  есть, тест откажется работать.

Фикстуры выполняются явно через `SET LOCAL ROLE api_runtime` с
transaction-local `set_config('app.user_id', ..., true)` либо через
`catalog_moderator` для shared-price/moderation операций. Внешняя транзакция
фикстур откатывается. Повторный запуск и проверка целостности seed выполняются
под `kopilka_owner` через соединение migrator; runner применяет и повторно
проверяет seed в составе миграции `0009`.

До соединения URL проверяются на loopback (`localhost` или `127.0.0.1`), порт
`5432`, разрешённые имена БД и ожидаемые login-роли; все три URL должны
указывать на один loopback endpoint. После соединения проверяются фактические
база, PostgreSQL 18, loopback-адрес/порт и требуемые `SET` memberships harness.
У harness не проверяется и не требуется `CREATE` на основной БД. Пароли не
выводятся в лог.

Основной интеграционный тест применяет миграции и seed к `kopilka_vkusa_test`;
они остаются в БД после теста. Он не выполняет `DROP`, `TRUNCATE` или очистку
схемы. Запускайте его только на выделенной тестовой БД, ожидая постоянные DDL,
seed и grants. Пользовательские фикстуры помещаются в транзакцию и откатываются.
Их RLS-проверки работают через `api_runtime` с transaction-local user context;
shared-price фикстуры работают через `catalog_moderator`. Проверка повторного
запуска seed подключается как migrator и выполняет `SET ROLE kopilka_owner`.
Rollback-тест использует отдельную БД, переключается в owner до создания схемы
и откатывает все изменения транзакционно.

Обязательный локальный запуск после подготовки трёх URL:

```powershell
npm.cmd run test:db:required
```

Для проверки режима fail-fast без настроенных URL команда выше должна
завершиться ненулевым кодом с перечислением отсутствующих переменных; она не
подключается к PostgreSQL.

RLS-контекст `app.user_id` должен задаваться API транзакционно через
`set_config('app.user_id', $1, true)`. Custom GUC — defense-in-depth и не
защищает от произвольного SQL под той же DB-ролью; API всё равно обязан
использовать параметризованные запросы и проверять ownership.

Все будущие изменения схемы оформляйте новой migration. Не редактируйте
migration, уже записанную в `kopilka.schema_migrations`: runner сравнивает
checksum. Для `0009` checksum охватывает SQL, seed script и оба исходных JSON.
