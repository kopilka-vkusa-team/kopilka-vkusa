# Решения перед первой SQL-миграцией

**Проект:** «Копилка вкуса»  
**Дата:** 30 ноября 2026 года  
**Статус:** документационная фиксация решений и предложение bootstrap-контракта. Роли и база не создавались; команды ниже не выполнялись.

## 1. Статус решений

Этот документ фиксирует единую рабочую основу для подготовки миграций. Источником порядка и имён миграций является `docs/db-migration-plan.md`; более ранние списки в `docs/database-architecture.md` и `docs/architecture-review-v2.md` остаются историческими и не являются альтернативными migration ledgers.

### Утверждено владельцем

- Максимум **10 человек** в меню.
- Максимум **31 день** планирования.
- Максимум **100 000 RUB бюджета на человека в день**.
- Максимум **5 000 строк** в одном импорте прайса.

### Зафиксировано как целевой контракт для подготовки

- `0001_geography_stores` — DDL-only: создаёт таблицы географии/сетей и ограничения, но не вставляет справочные данные.
- `0009_seed_demo_catalog` — единственная migration, которая загружает initial reference rows Москвы/Пятёрочки/Магнита, демонстрационный каталог и demo prices.
- Demo, shared verified и personal prices — три раздельные модели данных и три режима расчёта.
- `numeric(12,2)` — тип PostgreSQL для денежных значений; точные серверные операции выполняются без JavaScript `Number`.
- Опубликованное содержимое рецепта и уже зафиксированные price/cart snapshots не переписываются; исправление создаёт новую версию/наблюдение/снимок.
- Предложенный ниже bootstrap-контракт PostgreSQL — **не утверждённые роли**, а вариант для отдельного решения владельца до фактического bootstrap.

## 2. Единственный актуальный migration ledger `0001`–`0009`

Bootstrap DB-ролей и привилегий выполняется до миграционного runner отдельной контролируемой процедурой и **не получает номера в ledger**.

| ID | Назначение | Основные зависимости |
|---|---|---|
| `0001_geography_stores` | DDL-only: `cities`, `stores`, `store_locations`, PK/UNIQUE/FK и проверки координат. Строки не вставляются. | Нет пользовательских/каталоговых таблиц. До исполнения должен быть готов bootstrap migration role. |
| `0002_products_packages_offers` | `products`, `product_packages`, `store_offers`, product/package/offer связи и обязательные parent keys. Цены не хранятся в products/offers. | Geography/stores tables из `0001`. |
| `0003_recipes_versions` | `recipes`, `recipe_versions`, `recipe_ingredients`, `recipe_steps`, публикационные и immutability guards. | `products` из `0002`. |
| `0004_app_users` | `app_users` и provider-neutral auth identity поля/таблицы только в объёме согласованного контракта; пароли и password hashes отсутствуют. | Базовая схема. Конкретный identity provider может быть выбран позже, до реализации регистрации. |
| `0005_user_planning` | `user_settings`, `user_stock`, `user_menus`, `user_menu_meals`, owner keys и menu deletion semantics. | `app_users`, `cities`, `products`, published recipe versions. |
| `0006_pricing` | `price_sources`, import batches/staging, shared verified `price_history`, private `user_price_history`, `demo_price_sets` и `demo_price_set_items`. | `stores`, `cities`, `store_offers`, `app_users`. |
| `0007_carts` | `shopping_carts`, cart items, scenarios, scenario items, точные составные FK, checks и snapshots. | Users, menus, products/offers и все три price models. |
| `0008_integrity_security` | Завершающие triggers/indexes, `GRANT` для заранее созданных ролей, RLS policies если они утверждены. | Все таблицы; bootstrap уже создал необходимые роли. |
| `0009_seed_demo_catalog` | Идемпотентный seed справочников и демонстрационного каталога. | Все таблицы, ограничения и publication guards из `0001`–`0008`. |

`0009_seed_demo_catalog` создаёт в одной транзакции (где поддерживается):

1. Справочную запись Москвы и сети `pyaterochka`/`magnit`; реальных филиалов не создаёт.
2. 81 product с исходными стабильными ID, необходимые package/store-offer mappings.
3. 44 recipes со всеми исходными шагами и ингредиентами; published version 1 после проверки completeness.
4. Отдельный demo price set и items с явной демонстрационной маркировкой; нет поддельного city/location/`observed_at`.

Seed проверяет не только counts, но и точные product/recipe ID sets, manifest/checksum, units, FK и expected offers. Повторный запуск не меняет опубликованные записи и не дублирует данные. Несовпадение manifest или любая ошибка целостности отменяет весь seed. Пользователи, verified prices и реальные филиалы не загружаются.

## 3. Ценовые модели и режимы

| Модель | Хранение | Обязательные свойства | Использование |
|---|---|---|---|
| **Demo** | `demo_price_sets` и `demo_price_set_items` | Синтетическая/учебная цена; ссылка на offer и упаковочный snapshot; без `city_id`, store location и `observed_at`. Не хранить в общей verified history. | Только `pricing_mode='demo'`, с видимой меткой «демонстрационная цена». |
| **Shared verified** | `price_history` | Только принятые общие наблюдения; `city_id NOT NULL`, `observed_at NOT NULL`, источник/provenance, `ingested_at`, trust/verification state и политика устаревания. Строки append-only. | Только `pricing_mode='verified'`; stale/absent price даёт явную недоступность, не demo fallback. |
| **Personal** | `user_price_history`, связанная с private-owned import batch | `owner_user_id NOT NULL`; связь batch/owner/offer/store/city; private по умолчанию и каскадно удаляется с владельцем. Никогда не становится shared автоматически. | Только `pricing_mode='personal'` и только для владельца из проверенного API principal. |

`price_import_batches.imported_by` для общего/moderated импорта — атрибуция действия, не владелец private данных. Пользовательские поля `sourceName`, `region`, `capturedAt` из локального JSON сами по себе не подтверждают источник, город, актуальность или право публикации. Конкретную freshness TTL и процедуру ручной проверки источника можно утвердить при реализации import adapters; структура не должна смешивать trust levels.

## 4. Составные FK корзины и ownership

До `0007_carts` для каждого composite FK должен существовать родительский `PRIMARY KEY`/`UNIQUE` **с теми же колонками и в том же порядке**. Минимальный контракт:

- `shopping_carts UNIQUE(id,user_id)` для связей, проверяющих корзину и владельца; отдельно `UNIQUE(id,user_id,city_id)`, если дочерний FK также проверяет город.
- `shopping_cart_items UNIQUE(id,cart_id,user_id,product_id)`.
- `cart_scenarios UNIQUE(id,cart_id,user_id,city_id)` и FK на cart с владельцем/городом.
- `store_offers` — parent UNIQUE keys, необходимые FK selected offer → store/product/package; offer сам ссылается на package того же product.
- `price_history UNIQUE(id,store_offer_id,store_id,city_id)`.
- `user_price_history UNIQUE(id,owner_user_id,store_offer_id,store_id,city_id)`.
- `demo_price_set_items UNIQUE(id,store_offer_id)`.
- `cart_scenario_items` связывает scenario, cart, user, city и cart item/product составными FK; выбранная price reference обязана относиться к тому же offer/store/city. Private FK включает `user_id` и тем самым проверяет `user_id = owner_user_id`.

В `shopping_carts` зафиксировать `city_id NOT NULL` и `pricing_mode` из `demo/verified/personal`. Cart line хранит `price_kind` и три nullable references на demo/shared verified/private. Для строки с покупкой `CHECK` требует ровно одну reference, согласованную с `price_kind`; при нулевой покупке нет цены/offer/package count и суммы равны нулю. `CHECK` использует только колонки строки — он не выполняет запросы к другим таблицам.

FK/UNIQUE защищают ownership и связи product-package-offer-price. Trigger/constraint trigger или атомарная API-транзакция с интеграционными тестами проверяют parent-dependent правила: mode ↔ price kind, scenario type ↔ сеть, snapshots упаковки, свежесть verified и totals. Сценарий Пятёрочки принимает только offers Пятёрочки, сценарий Магнита — только Магнита, mixed выбирает сеть по товару: минимум кассовой суммы, затем стоимости остатков, затем стабильный tie-break по `store_id`/`store_offer_id`.

## 5. Удаление и неизменяемость

- **Удаление меню:** `user_menu_meals` удаляются каскадно; cart snapshot сохраняется, nullable `shopping_carts.source_menu_id` становится `NULL` через одиночный FK `ON DELETE SET NULL`. Не использовать composite `SET NULL`, способный обнулить обязательный `user_id`.
- **Удаление корзины:** каскадно удаляет её cart items, scenarios и scenario items.
- **Удаление пользователя:** каскадно удаляет auth identities, settings, stock, menus, carts и private batches/staging/history. Shared catalog, published recipes и shared verified prices не удаляются через user FK. Минимальный deletion job/tombstone не содержит email, токенов или содержимого аккаунта; восстановление backup применяет tombstones до открытия доступа.
- **Удаление каталога/истории:** используемые product/package/offer, published recipe version и committed shared price history защищены `RESTRICT`; для скрытия каталога используется деактивация, исправление цены/рецепта — новая запись/версия.
- **Опубликованный рецепт:** содержимое recipe version, ingredients и steps immutable после публикации. Исправление создаёт новую версию; существующие меню остаются привязаны к версии, выбранной при создании. Нужно отдельно решить, переводится ли версия в `retired` или деактивируется только identity recipe; этот transition не должен разрешать менять published content.

## 6. Утверждённые лимиты, API проверки и PostgreSQL constraints

| Поле/операция | Утверждённое ограничение | Предлагаемая DB защита | API обязан |
|---|---:|---|---|
| Люди в настройке/меню/cart snapshot | 1–10 | `CHECK (people BETWEEN 1 AND 10)` | Отклонить вне диапазона до генерации меню, масштабирования ингредиентов и записи snapshot. |
| Дни планирования | 1–31 | `CHECK (days BETWEEN 1 AND 31)` | Проверить до любых расчётов/записей. |
| Бюджет на человека в день | >0 и ≤100 000 RUB | `numeric(12,2) CHECK (daily_budget_per_person > 0 AND daily_budget_per_person <= 100000.00)`; для сохранённых plan values применить также `people`/`days` checks. | Проверить тип, формат и диапазон до расчётов. |
| Строки прайс-импорта | 1–5 000 на импорт | Batch counters ограничить 0–5 000; `row_number BETWEEN 1 AND 5000` плюс `UNIQUE(batch_id,row_number)`; counters не могут превышать `rows_total`. | Проверить лимит строк до нормализации, записи staging и любых обновлений. Проверить raw request byte limit до полного parse; byte limit — отдельное техническое значение, ещё не утверждённое владельцем. |
| Деньги/максимум типа | RUB, 2 знака; `numeric(12,2)` max 9 999 999 999.99 | Positive price, nonnegative totals и bounds на каждую money column; `numeric`, не `money`/float columns. | Не использовать JavaScript `Number` для точных денег; отклонять malformed/out-of-range до SQL. |

Максимальный плановый бюджет целого меню: `100 000 × 10 × 31 = 31 000 000 RUB`, или `3 100 000 000` копеек. `numeric(12,2)` это значение представляет без потери точности; его предел `9 999 999 999.99 RUB`. Сумма в копейках превышает signed 32-bit integer, поэтому backend использует `BigInt` для integer kopecks либо принятую точную decimal arithmetic. `Number` нельзя использовать для умножения, сравнения или накопления денежных значений. Драйвер PostgreSQL `numeric` обрабатывается как decimal string; API принимает/возвращает канонические денежные строки, например `"31000000.00"`. `BigInt` в JSON напрямую не сериализуется.

Округление дробной стоимости использования — half-up до копейки для неотрицательной суммы; `leftover_cost = checkout - used_cost`, чтобы суммы сходились. Количества в вычислениях переводятся в целые milli-base-units при точности 3 знака, без конверсии плотности между массой и объёмом.

Известный максимум — максимум планового бюджета, не верхняя граница кассового чека: округление до упаковок может увеличить чек. До `0006`/`0007` нужно утвердить max package price, max package count/quantity и max checkout/line totals, либо иначе обосновать достаточный numeric precision. `numeric(12,2)` сам по себе не предотвращает переполнение произведения `package_count × package_price`.

## 7. Предложенный bootstrap-контракт PostgreSQL

**Статус:** предложение, не утверждённое создание ролей. Ни одна роль, база или привилегия не создавалась. Перед применением runbook владелец должен утвердить схему ролей, членство, schema name и конкретные table/function grants.

### Роли и владение

| Роль | LOGIN | Предлагаемые полномочия |
|---|---|---|
| `kopilka_owner` | Нет (`NOLOGIN`) | Владелец прикладной схемы и объектов, созданных миграциями. Не superuser; credentials не существует. Не используется приложением или напрямую для интерактивного входа. |
| `kopilka_migrator` | Да, отдельная служебная login-role | Не superuser, не владелец объектов по умолчанию. Отдельно ограниченная роль мигратора. Член `kopilka_owner` с `INHERIT FALSE`, `SET TRUE`; миграционная сессия явно делает `SET ROLE kopilka_owner` только на время migration run. Эта контролируемая capability фактически даёт DDL owner, поэтому доступ к migrator credential и запуску строго ограничиваются. |
| `api_runtime` | Предлагается `NOLOGIN` privilege/group role | Только `USAGE` schema и необходимые grants на пользовательские операции; read-only доступ к публичным активным catalog views. Нет DDL, `GRANT`, membership к owner/migrator/moderator и UPDATE/DELETE общего каталога, опубликованных рецептов или shared verified history. |
| `api_worker` | Предлагается `NOLOGIN` privilege/group role | Только явно перечисленные фоновые операции: обработка job/status, staging и cleanup разрешённых private rejected/expired данных, account deletion по утверждённой процедуре. Нет общего доступа к каталогу, публикации цен или DDL. Не получает member access к owner/migrator/moderator. |
| `catalog_moderator` | Предлагается `NOLOGIN` privilege/group role | Только контролируемое редактирование draft catalog/recipe data и публикация разрешённых общих цен/версий через выделенные grants или проверенные процедуры. Нет DDL, владения объектами, доступа к private user data или прав удаления опубликованной истории. |

Рекомендуется отдельная LOGIN-role для каждого процесса/секрета приложения; она состоит ровно в одной соответствующей privilege role (`api_runtime`, `api_worker` либо `catalog_moderator`). Членство выдаёт нужные privileges через inheritance, но не разрешает service login переключаться на другую privilege role через `SET ROLE`. Реальные service login names и способ хранения credentials выбираются при provisioning и не входят в этот документ как секреты.

Единственное предложенное `SET ROLE` членство — `kopilka_migrator` → `kopilka_owner`: default privileges и фактический owner объектов должны быть проверены после переключения; обычные API/worker/moderator logins не могут выполнить `SET ROLE` в `kopilka_owner`, migrator или друг в друга. Не использовать `PUBLIC` для DML grants. Таблицы/sequence/functions принадлежат `kopilka_owner`, а не `kopilka_migrator` или runtime roles. RLS остаётся defense-in-depth и не расширяет GRANT.

Перед исполнением владелец отдельно утверждает точный перечень операций `SELECT/INSERT/UPDATE/DELETE` каждой роли, включая точный способ ограниченного account deletion для worker. Если удаление требует elevated права, предпочтительна узкая auditable DB procedure/контролируемый service operation, а не широкие `DELETE` grants по всем пользовательским таблицам.

## 8. Локальный bootstrap runbook для Windows / PostgreSQL 18.7

**Не выполнять в рамках текущей задачи.** Это последовательность будущих операторских шагов для отдельной локальной тестовой среды. Команды приведены как документация; они не запускались. Не использовать production data. Пароли, DSN credentials и другие секреты не помещать в командную строку, SQL, migration files или репозиторий.

### Шаг 0 — согласование и safety gate

1. Получить отдельное подтверждение владельца на создание тестовой БД и применение bootstrap-команд.
2. Утвердить предложенный role contract, точный owner membership/`SET ROLE`, список DML grants, имя database/schema и кто обладает локальными admin credentials.
3. Выбрать изолированное имя disposable database, например `kopilka_vkusa_test`; проверить у оператора, что такая база ещё не существует и не содержит данных. Не удалять и не переиспользовать неизвестную базу.
4. Убедиться, что команда выполняется только в Windows-проектном контексте; Ubuntu/WSL и другие проекты не затрагивать.

### Шаг 1 — локальная версия и подключение

В PowerShell проверить только чтением:

```powershell
Get-Service -Name postgresql-x64-18
psql --version
```

После отдельного разрешения оператора можно проверить целевой локальный кластер, подключившись именно к административной database `postgres`, не к production:

```powershell
psql -X -h localhost -p 5432 -U postgres -d postgres -W -v ON_ERROR_STOP=1 -c "SHOW server_version; SHOW server_encoding;"
```

Проверить `server_version` в major 18 и `server_encoding=UTF8`. `-W` только запрашивает пароль интерактивно; само значение пароля не включать в аргументы, `PGPASSWORD`, shell history или файлы. Предыдущая проверка владельца сообщала PostgreSQL 18.7, сервис Running, `psql` 18.7 и UTF8, но эта процедура в текущей задаче не выполнялась повторно.

### Шаг 2 — сверить существующие roles

Под административной сессией read-only проверить наличие предложенных имён и атрибуты ролей до создания; при конфликте имени/атрибутов остановиться и согласовать, не переопределять/не удалять существующие роли. Проверить `rolsuper`, `rolcreatedb`, `rolcreaterole`, `rolinherit`, `rolcanlogin`, а также membership graph. Не печатать пароли и secret material.

### Шаг 3 — создать privilege roles после утверждения

Только после одобрения role contract администратор создаёт роли. Пример ниже — документация, не исполнялся; фактическое изменение ролей требует отдельного разрешения:

```sql
CREATE ROLE kopilka_owner
    NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;

CREATE ROLE kopilka_migrator
    LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;

GRANT kopilka_owner TO kopilka_migrator
    WITH INHERIT FALSE, SET TRUE;

CREATE ROLE api_runtime
    NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
CREATE ROLE api_worker
    NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
CREATE ROLE catalog_moderator
    NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
```

Этот вариант даёт `kopilka_migrator` право явно переключиться в `kopilka_owner`, но не наследовать owner grants постоянно. Он должен быть проверен на PostgreSQL 18.7 в тестовой среде до принятия. Не выдавать дополнительные role memberships приложениям.

Credentials для `kopilka_migrator` настраиваются отдельно безопасным способом; пароль не указывается в `CREATE ROLE`, migration SQL, командной строке или репозитории. При необходимости интерактивно установить пароль можно через `psql`-команду `\password kopilka_migrator`, но это тоже действие будущего bootstrap, не текущей задачи. Создание отдельной service login и её членство ровно в одной privilege role выполняется отдельно после выбора безопасной аутентификации.

### Шаг 4 — создать пустую изолированную тестовую БД

После проверки, что выбранное имя свободно, локальный administrator создаёт пустую тестовую БД PostgreSQL 18 с UTF8; database owner остаётся отдельной административной ролью, а `kopilka_owner` владеет прикладной схемой и объектами. Не использовать database `postgres` как target. Пример команды для будущего одобренного bootstrap:

```sql
CREATE DATABASE kopilka_vkusa_test
    OWNER postgres
    ENCODING 'UTF8';
```

После подключения к тестовой БД явно выдать `CONNECT` мигратору и создать схему от имени owner. Предложенное имя схемы — `kopilka`; если выбран `public` или другое имя, сначала зафиксировать это и ownership:

```sql
GRANT CONNECT ON DATABASE kopilka_vkusa_test TO kopilka_migrator;

CREATE SCHEMA kopilka AUTHORIZATION kopilka_owner;
REVOKE ALL ON SCHEMA kopilka FROM PUBLIC;
GRANT USAGE ON SCHEMA kopilka TO api_runtime, api_worker, catalog_moderator;
```

Схема `kopilka` и database name в примерах являются предложениями и требуют проверки/утверждения. `USAGE` не даёт table DML или DDL; прикладные table/function grants выдаются позднее в `0008_integrity_security`.

Создание БД и `CREATE DATABASE` выполнять отдельным шагом вне транзакционного блока. Этот runbook не выполняет эти операции и не выбирает пароль.

### Шаг 5 — подготовить migration access и default ownership

1. Разрешить `kopilka_migrator` подключаться к выбранной тестовой БД; он не получает superuser и не становится владельцем миграционных объектов случайно.
2. Через разрешённое membership migrator явно переключает роль на `kopilka_owner` для DDL. Созданные schema objects, sequence и functions должны принадлежать `kopilka_owner`.
3. Настроить default privileges для будущих объектов так, чтобы `api_runtime`/worker/moderator не получили права сверх утверждённой матрицы. `0008_integrity_security` выдаёт прикладные GRANT уже существующим ролям, но не создаёт login principals.
4. Migration ledger доступен migrator/owner, но не даёт runtime право менять version/checksum. Run migrations одним сериализованным runner.

### Шаг 6 — проверить bootstrap до миграции

Проверить без изменения данных:

- фактическая database — только выбранная тестовая;
- PostgreSQL major 18, encoding UTF8;
- `kopilka_owner` — NOLOGIN и владеет только назначенной схемой/объектами;
- migrator login может подключиться и только явным `SET ROLE kopilka_owner` получает права owner; без SET ROLE он не использует их наследованием;
- runtime login не может `CREATE`, `ALTER`, `DROP`, `GRANT`, менять shared catalog или переключиться в owner/migrator;
- worker и moderator ограничены своими отдельными grants и не имеют membership друг у друга;
- тестовая БД пустая: schema/application tables и migration ledger ещё не созданы.

Если любой шаг требует superuser приложения, широкого `PUBLIC` доступа или неизвестного объекта/роли — остановиться и пересогласовать контракт, не обходить проверку.

### Шаг 7 — отдельный gate на первую миграцию

После одобрения runbook и фактической проверки пустой тестовой БД можно отдельным запросом/этапом создать и проверить `0001_geography_stores`. В рамках текущей задачи миграцию не применять. До первого apply также должны быть просмотрены сами SQL migrations и тесты; готовность создать пустую БД не является подтверждением корректности или успешности миграций.

## 9. Решения, необходимые до первой миграции

### Требуются до применения `0001`

1. Одобрить роль `kopilka_migrator` как LOGIN, `kopilka_owner` как NOLOGIN и точное членство с `INHERIT FALSE`/`SET TRUE`; подтвердить, кто и как будет вводить credentials без их сохранения в репозитории.
2. Выбрать database/schema naming и ownership; подтвердить DDL-only scope `0001` и отсутствие reference inserts до `0009`.
3. Утвердить runbook и назначить локального администратора, который создаёт роли/пустую тестовую БД. Проверить, что тестовое имя БД свободно и никакая существующая база не будет удалена или перезаписана.
4. Утвердить начальную owner/migrator boundary и least-privilege migration runner; не использовать `postgres` как runtime.

### Требуются до соответствующих более поздних миграций

- До `0003`: lifecycle state `retired` или деактивация recipe identity при сохранении immutable published contents.
- До `0006`/`0007`: верхние bounds для цены упаковки, количества упаковок, количества cart rows и total checkout; конкретная freshness policy может быть отложена до адаптера, но обязательные поля verified schema — нет.
- До `0008`: точные `SELECT/INSERT/UPDATE/DELETE` grants и согласованный RLS threat model.
- До `0009`: immutable manifest/checksum исходных JSON, точный ID set и гарантированное отсутствие пересечения seed с migrations `0001`–`0008`.

### Можно отложить до реализации Node.js API / инфраструктуры

- Конкретный identity provider, issuer/subject values, подтверждение email callbacks и password recovery integration; пароль/хэш приложение не хранит.
- Реальные источники прайсов, importer adapters, reviewer UI и freshness TTL per source. До этого сохраняются раздельные price models и запрет demo fallback.
- Точные HTTP DTO/ошибки для меню и импорта; лимиты, money precision и отсутствие `Number` для точных сумм уже фиксированы.
- Production hosting, public registration, email delivery, legal/privacy workflow, численные RPO/RTO и backup retention. Они нужны до реальных пользователей, но не блокируют пустую локальную тестовую БД.

## 10. Итоговый статус

**Утверждено владельцем:** четыре лимита — 10 человек, 31 день, 100 000 RUB на человека в день и 5 000 строк прайса.

**Предложено, но ожидает отдельного утверждения:** bootstrap roles, membership и `SET ROLE`, database/schema naming, точные role grants, bounds кассового чека/цены/пакетов и lifecycle `retired`.

**Непосредственно перед первой миграцией:** получить одобрение bootstrap role contract; локально проверить PostgreSQL 18.7/UTF8; создать только отдельную пустую тестовую БД; проверить owner/migrator/runtime разделение и отсутствие schema objects; затем отдельно просмотреть миграционный SQL и тестовый план.

**Можно ли перейти к созданию пустой тестовой БД?** Да, как следующий изолированный подготовительный этап, но только после одобрения владельцем описанного bootstrap/runbook и с отдельным именем пустой БД. Это разрешение не включает применение `0001`, создание ролей в рамках настоящего задания или использование существующей `postgres` database. В этой задаче ни подключение, ни создание БД/ролей, ни миграции фактически не выполнялись.
