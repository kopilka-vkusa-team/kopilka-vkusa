# Финальный аудит прав PostgreSQL test environment

**Проект:** «Копилка вкуса»  
**Область:** `TEST_ADMIN_DATABASE_URL`, `TEST_ROLLBACK_DATABASE_URL`, test-harness privileges  
**Режим:** read-only аудит исходников и документации. PostgreSQL не опрашивался; роли и базы не создавались; миграции не запускались.

> **Обновление после аудита:** исходные выводы ниже описывают состояние до реализации least-privilege harness. Текущая реализация и результаты приведены в разделе 10; они supersede устаревшие описания требований superuser/BYPASSRLS, прямого DML от harness и использования harness в rollback-БД.

## 1. Итог

Текущий интеграционный тест **не может выполняться с обычным non-superuser login без `BYPASSRLS`**. Причины:

1. `assertIntegrationAdminTarget()` явно требует `rolsuper` либо `rolbypassrls`.
2. Большая часть fixtures DML отправляется напрямую через `TEST_ADMIN_DATABASE_URL`, а не через `SET ROLE` с `app.user_id`.
3. Helper требует возможность `SET ROLE` в `kopilka_owner` и `api_runtime`, а также право `CREATE` в базе текущего подключения.
4. Текущая проверка rollback требует тот же login для `TEST_ADMIN_DATABASE_URL` и `TEST_ROLLBACK_DATABASE_URL`; scratch-тест создаёт схему до переключения роли owner.

Обойтись без `SUPERUSER` и `BYPASSRLS` **можно**, но одной отдельной БД недостаточно: нужно переработать интеграционный код, чтобы переключаться на существующие роли, задавать transaction-local `app.user_id` и перенести seed-проверки под migrator/owner. Рекомендуемая модель и подготовительные SQL приведены в разделе 7.

Этот отчёт подтверждает только статический анализ. Ни реальный набор привилегий, ни выполнение SQL на PostgreSQL не проверялись.

## 2. Проверенные исходники

- [`tests/db/migrations.integration.test.mjs`](../tests/db/migrations.integration.test.mjs)
- [`scripts/db-safety.mjs`](../scripts/db-safety.mjs)
- [`scripts/migrate.mjs`](../scripts/migrate.mjs)
- [`scripts/seed-demo-catalog.mjs`](../scripts/seed-demo-catalog.mjs)
- [`db/migrations/0008_integrity_security.sql`](../db/migrations/0008_integrity_security.sql)
- [`db/README.md`](../db/README.md)
- [`docs/local-postgres-bootstrap.md`](./local-postgres-bootstrap.md)

## 3. Операции через `TEST_ADMIN_DATABASE_URL`

### Основная база `kopilka_vkusa_test`

Admin connection выполняет следующие действия:

| Группа | Операции |
|---|---|
| Проверка цели и ролей | Проверяет имя БД, PostgreSQL 18, loopback-адрес/порт, роль login, её `SUPERUSER`/`BYPASSRLS`, членство с `SET` в `kopilka_owner` и `api_runtime`, и право `CREATE` на текущую БД. Проверки находятся в `assertIntegrationAdminTarget()` из `scripts/db-safety.mjs`. |
| Проверка миграционного состояния | Читает `kopilka.schema_migrations`; если ledger отсутствует, читает системный каталог, чтобы проверить отсутствие таблиц/представлений в схеме. |
| Проверка seed | Читает количества продуктов, offers, рецептов, demo/verified/personal prices; запрашивает строки каталога и `pricing_policy`; вызывает `seedDemoCatalog(admin)` для идемпотентности и проверки несовпадения seed-строки. |
| RLS и пользовательские fixtures | Открывает транзакцию; вставляет `app_users` и `user_stock` через `SET LOCAL ROLE api_runtime` и `set_config('app.user_id', ..., true)`; проверяет отсутствие контекста и изоляцию пользователей. |
| Прямые DML fixtures | Вставляет/обновляет строки `price_sources`, `price_import_batches`, `price_import_rows`, `price_history`, `user_price_history`, `shopping_carts`, `shopping_cart_items`, `cart_scenarios`, `cart_scenario_items`, `user_menus`; тестирует ограничения через ожидаемые ошибки. Большая часть этих запросов исполняется непосредственно как `session_user` admin URL. |
| Проверки отказа | Через `SAVEPOINT expected_failure` делает ожидаемо ошибочные `INSERT`/`UPDATE`; затем `ROLLBACK TO SAVEPOINT` и `RELEASE SAVEPOINT`. Проверяются FK, RLS, ограничения цены/упаковки/рецептов/корзин. |
| Удаление fixture | Удаляет одну фиктивную строку из `user_menus`; операция находится во внешней фикстурной транзакции. |
| Завершение | Выполняет `SET CONSTRAINTS ALL IMMEDIATE`, затем откатывает внешнюю транзакцию фикстур. Отдельно проверяет transaction-local GUC в транзакциях с `COMMIT` и `ROLLBACK`. |

Migration runner вызывается с **`TEST_DATABASE_URL`**, а не с admin URL. Он подключается как `kopilka_migrator`, выполняет `SET ROLE kopilka_owner` и применяет миграции. Не следует использовать admin URL для миграций.

### Rollback-БД `kopilka_vkusa_seed_rollback_test`

Текущая функция rollback-проверки использует `TEST_ROLLBACK_DATABASE_URL` и выполняет:

1. Подключается и вызывает ту же проверку привилегированного harness, что и для основной БД.
2. Проверяет, что схема `kopilka` отсутствует.
3. Выполняет `BEGIN`.
4. Выполняет `CREATE SCHEMA kopilka AUTHORIZATION kopilka_owner`.
5. Выполняет `SET LOCAL ROLE kopilka_owner`.
6. Исполняет миграции и seed в транзакции; callback подтверждает фактическую вставку продукта и затем инициирует ожидаемую ошибку.
7. Выполняет `ROLLBACK` и проверяет отсутствие схемы.

Тест не использует `DROP`, `TRUNCATE` или очистку существующей схемы. Если схема уже существует, он должен завершиться отказом до изменений.

## 4. Что требует текущая реализация

### Проверки в коде

`assertIntegrationAdminTarget()` для обоих admin-подключений требует:

- login не является ни `kopilka_migrator`, ни `kopilka_owner`, ни одной из app-групп;
- `SUPERUSER = true` **или** `BYPASSRLS = true`;
- возможность `SET ROLE` в `kopilka_owner` и `api_runtime` (superuser считается достаточным);
- `CREATE` privilege в базе текущего подключения (superuser считается достаточным);
- локальную PostgreSQL 18 и порт 5432.

`validateIntegrationConnections()` до соединения требует, чтобы оба URL были на `localhost`/`127.0.0.1`, порту 5432 и базе `kopilka_vkusa_test`; rollback URL должен указывать на `kopilka_vkusa_seed_rollback_test` и **сейчас обязан использовать тот же login, что и admin URL**. Фактический адрес и порт после соединения также сравниваются.

### Права на объекты для non-superuser `BYPASSRLS`-harness

`BYPASSRLS` не даёт `SELECT`/DML сам по себе. Harness всё равно нужны `USAGE` на `kopilka`, чтение каталога и таблиц, используемых seed/триггерами/fixture-проверками, а также соответствующие DML-права.

- **INSERT:** каталожные таблицы `cities`, `stores`, `products`, `product_packages`, `store_offers`, `recipes`, `recipe_versions`, `recipe_ingredients`, `recipe_steps`, `demo_price_sets`, `demo_price_set_items`, `price_sources`; пользовательские, ценовые и корзинные таблицы `app_users`, `user_stock`, `user_settings`, `user_menus`, `price_import_batches`, `price_import_rows`, `price_history`, `user_price_history`, `shopping_carts`, `shopping_cart_items`, `cart_scenarios`, `cart_scenario_items`.
- **UPDATE:** `products`, `product_packages`, `recipe_versions`, `price_import_batches`, `cart_scenarios`.
- **DELETE:** `user_menus`.
- **SELECT:** строки перечисленных выше таблиц, `schema_migrations`, `pricing_policy` и связанные строки, которые читают seed и триггеры.
- Для UUID fixtures sequence grants не требуются: тест передаёт UUID явно.

### Избыточная проверка `CREATE`

Проверка `has_database_privilege(session_user, current_database(), 'CREATE')` выполняется как при подключении к основной БД, так и к rollback-БД. В основной БД admin-код схему не создаёт: там работает migration runner через migrator. Поэтому текущий код требует `CREATE` на `kopilka_vkusa_test` без фактической необходимости. Для scratch-БД право необходимо текущему порядку `CREATE SCHEMA ... AUTHORIZATION ...` от имени harness.

## 5. Может ли harness работать без `SUPERUSER` и `BYPASSRLS`?

**Да, после изменения тестов.** RLS уже строится вокруг `api_runtime` и transaction-local `app.user_id`; shared import policies предназначены для `catalog_moderator`. Эти роли могут выполнять требуемые операции без отключения RLS, если тест-код явно переключается на них.

Необходимые изменения в коде перед использованием такой схемы:

1. Ослабить `assertIntegrationAdminTarget()`: не требовать `rolsuper`/`rolbypassrls`; проверять необходимые `SET` memberships. Для основного admin URL не требовать database `CREATE`.
2. Перевести пользовательские DML fixtures на `SET LOCAL ROLE api_runtime` и корректный `set_config('app.user_id', user_id, true)` внутри транзакции.
3. Shared-price операции выполнять под `SET LOCAL ROLE catalog_moderator`; не полагаться на прямой DML от login-harness.
4. Каталожные чтения выполнять под ролью, имеющей соответствующий `SELECT`; seed idempotency/mismatch проверять через migrator с `SET ROLE kopilka_owner`, а не через admin login.
5. Для rollback-сценария подключаться как `kopilka_migrator`, переключаться в `kopilka_owner` **до** `CREATE SCHEMA` и разрешить rollback URL с migrator login. Проверку harness-атрибутов заменить проверкой migrator/owner membership и scratch target.

`SET ROLE` в `kopilka_owner` — мощное право владения объектами, но не равнозначно `BYPASSRLS`: таблицы с `FORCE ROW LEVEL SECURITY` продолжают применять RLS к owner. Членство в ролях PostgreSQL кластерное, а не database-local; выдавать его следует только отдельному тестовому login и учитывать, что доступность role switch не ограничивается одной БД.

## 6. Минимальная матрица для рекомендуемого варианта

| Login/роль | Основная БД | Rollback-БД |
|---|---|---|
| `kopilka_test_harness` | `CONNECT`; `SET` в `api_runtime` и `catalog_moderator`; без `SUPERUSER`, `BYPASSRLS`, `CREATEDB`, `CREATEROLE`, прямых табличных grants и database `CREATE` | Подключение harness не требуется |
| `kopilka_migrator` | `CONNECT`; существующее `SET` membership в `kopilka_owner`; используется runner’ом | `CONNECT`; тот же существующий `SET ROLE kopilka_owner` для транзакционного DDL/seed-теста |
| `kopilka_owner` | Существующее владение схемой и объектами | `CREATE` на уровне только rollback-БД, если схему создают после `SET ROLE kopilka_owner` |
| `api_runtime` | Существующие DML grants с RLS и transaction-local `app.user_id` | Дополнительные права не нужны |
| `catalog_moderator` | Существующие права каталога и shared-price moderation | Дополнительные права не нужны |
| `api_worker` | Для данного integration test не требуется `SET ROLE`; тест только проверяет его privileges | Не требуется |

Никакие права не нужно дополнительно выдавать `api_worker` или менять атрибуты существующих application-ролей.

## 7. SQL для подготовки рекомендуемого test environment

**Предложение для будущей настройки; команды не выполнялись.** Предполагается, что указанные тестовые базы и bootstrap-роли уже существуют. Пароли здесь не задаются; пароль тестового login следует настроить отдельно через защищённый механизм.

```sql
CREATE ROLE kopilka_test_harness
    LOGIN
    NOINHERIT
    NOCREATEDB
    NOCREATEROLE
    NOREPLICATION
    NOBYPASSRLS;

GRANT CONNECT ON DATABASE kopilka_vkusa_test
    TO kopilka_test_harness;

GRANT api_runtime, catalog_moderator
    TO kopilka_test_harness
    WITH ADMIN FALSE, INHERIT FALSE, SET TRUE;

GRANT CONNECT ON DATABASE kopilka_vkusa_seed_rollback_test
    TO kopilka_migrator;

GRANT CREATE ON DATABASE kopilka_vkusa_seed_rollback_test
    TO kopilka_owner;
```

При этой модели:

- `TEST_ADMIN_DATABASE_URL` использует `kopilka_test_harness`;
- `TEST_DATABASE_URL` использует `kopilka_migrator`;
- после необходимых изменений кода `TEST_ROLLBACK_DATABASE_URL` также использует `kopilka_migrator`;
- scratch-тест внутри транзакции делает `SET LOCAL ROLE kopilka_owner`, `CREATE SCHEMA kopilka`, выполняет DDL/seed и затем `ROLLBACK`;
- harness не получает `CREATE` на основной БД и прямых DML grants.

`GRANT CREATE` на rollback-БД предназначен только для создания схемы и выдан `kopilka_owner`, а не app-групп. Существующая membership `kopilka_migrator → kopilka_owner` должна оставаться с `SET TRUE`, `INHERIT FALSE`, `ADMIN FALSE`; тестовые права не должны менять эти значения.

Если код тестов оставить **без изменений**, этот SQL не обеспечит запуск: текущий helper отвергнет `NOBYPASSRLS` login, потребует `SET ROLE kopilka_owner` для admin login и `CREATE` на основной БД, а direct DML останется под RLS без user context. Не компенсируйте это выдачей полномочий app-ролям.

## 8. Не выдаются ли тестовые права существующим ролям

По просмотренным миграциям, скриптам и тестам:

- не найдено `CREATE ROLE` или `ALTER ROLE`;
- не найдено назначения `SUPERUSER`/`BYPASSRLS`;
- test-harness login в проекте не создаётся и grants ему не выдаются;
- тесты исключают существующие роли `kopilka_migrator`, `kopilka_owner`, `api_runtime`, `api_worker`, `catalog_moderator` из допустимого admin login;
- миграция `0008` выдаёт предусмотренные приложением DML-права `api_runtime`, `api_worker` и `catalog_moderator`, но это не тестовые grants и не RLS bypass;
- migrator использует предусмотренное bootstrap членство `SET ROLE kopilka_owner`; интеграционные тесты не расширяют его атрибуты.

Bootstrap-документация подтверждает отсутствие административных прав у migrator. Атрибуты LOGIN/NOLOGIN остальных групп в имеющемся отчёте bootstrap полностью не зафиксированы, поэтому здесь не делается утверждений об их текущем состоянии на сервере.

## 9. Граница аудита

Проверен только код и документация. Не проверялись реальные grants, memberships, owners, `CONNECT`/`CREATE`, существование rollback-БД и поведение транзакционного `CREATE SCHEMA` на сервере. Ни одна SQL-команда из этого отчёта не выполнялась.

## 10. Реализация least-privilege модели

### Выполненные изменения

1. **`kopilka_test_harness` ограничен до ролей приложения.** `assertIntegrationAdminTarget()` теперь принимает только `kopilka_test_harness`; требует `LOGIN`, `NOINHERIT`, отсутствие `SUPERUSER`, `CREATEDB`, `CREATEROLE`, replication и `BYPASSRLS`, отсутствие `SET ROLE` в `kopilka_owner`, и `SET` membership только в `api_runtime` и `catalog_moderator`. Право `CREATE` на основную БД не запрашивается и не проверяется.
2. **Fixtures выполняются через существующие роли.** Соединение harness переключается в `catalog_moderator` для чтения/модерации общего каталога и shared-price/import операций. Пользовательские записи выполняются в блоках `withRuntimeUser()` через `SET LOCAL ROLE api_runtime` и transaction-local `set_config('app.user_id', ..., true)`. После успешного блока роль возвращается к `catalog_moderator`; при SQL-ошибке savepoint rollback восстанавливает состояние транзакции.
3. **Seed и ledger проверяются как owner.** Runner по-прежнему подключается через `TEST_DATABASE_URL` как `kopilka_migrator` и делает `SET ROLE kopilka_owner`. Чтение ledger, проверка seed counts, повторный запуск seed, проверка mismatch и rollback тестового seed выполняются на отдельном migrator-соединении после `SET ROLE kopilka_owner`. Harness больше не вызывает seed и не читает migration ledger.
4. **Rollback использует migrator.** `TEST_ROLLBACK_DATABASE_URL` теперь обязан использовать login `kopilka_migrator`. Проверка цели вызывает `assertMigrationTarget()` для rollback-БД, которая выполняет `SET ROLE kopilka_owner` до `CREATE SCHEMA kopilka`. Вставка товара, инъекция ошибки и полный `ROLLBACK` по-прежнему выполняются внутри одной транзакции. Тест не удаляет объекты.
5. **URL и README согласованы.** Pre-connect проверка допускает в rollback URL только ожидаемые отдельную БД и migrator login; для основной БД harness не требуется database `CREATE`. В [`db/README.md`](../db/README.md) зафиксированы роли, membership-параметры, требуемые `CONNECT`/`CREATE` для rollback-БД и распределение операций.
6. **Добавлены unit-проверки.** Проверяются non-superuser/non-BYPASSRLS harness без `CREATE`, отказ при отсутствии `SET` membership, отказ для app login, правильный migrator login rollback URL и URL-ошибки до подключения.

### Изменённые файлы

- [`scripts/db-safety.mjs`](../scripts/db-safety.mjs)
- [`tests/db/migrations.integration.test.mjs`](../tests/db/migrations.integration.test.mjs)
- [`tests/db/runner-unit.test.mjs`](../tests/db/runner-unit.test.mjs)
- [`db/README.md`](../db/README.md)
- [`docs/test-environment-final-report.md`](./test-environment-final-report.md)

SQL-миграции, JSON-каталоги, `tests/core.test.mjs`, `package.json` и lock-файл не изменялись.

### Фактически выполненные проверки

| Команда | Результат |
|---|---|
| `node --check scripts/db-safety.mjs` | Успешно |
| `node --check tests/db/migrations.integration.test.mjs` | Успешно |
| `node --check tests/db/runner-unit.test.mjs` | Успешно |
| `npm.cmd test` | 30 passed, 0 failed, 1 skipped (PostgreSQL integration test) |
| `npm.cmd run test:db` | 11 passed, 0 failed, 1 skipped (PostgreSQL integration test) |

Первый локальный запуск тестов обнаружил только несоответствие regex в новом unit-тесте проверки login; ожидание было уточнено. Последующие проверки выше прошли успешно.

PostgreSQL integration test **не запускался**, поскольку URL для базы не были переданы тестовому процессу. Ни PostgreSQL, ни `psql` не использовались; база не изменялась, миграции не применялись, роли/базы не создавались. Команды `DROP` и `TRUNCATE` не выполнялись.

### Оставшиеся ограничения

- Нет runtime-подтверждения реальных атрибутов `kopilka_test_harness` и её memberships на PostgreSQL.
- Не проверены реальные `CONNECT` для `kopilka_migrator` к rollback-БД и `CREATE` у `kopilka_owner` на этой БД.
- Реальное выполнение миграций, seed, RLS и транзакционного rollback не проверялось; интеграционный тест остаётся обязательным следующим этапом после подготовки тестовой среды.
- Для запуска нужен заранее созданный тестовый login `kopilka_test_harness`, без `SUPERUSER`/`BYPASSRLS`, с `SET` membership в `api_runtime` и `catalog_moderator`; runner/rollback URLs должны использовать `kopilka_migrator`. Настройка окружения в рамках этой задачи не производилась.
