# Финальная read-only проверка готовности к первой SQL-миграции

**Проект:** «Копилка вкуса»  
**Дата проверки:** 30 ноября 2026 года  
**Область:** согласованность архитектурных документов, плана миграций и критериев проверки PostgreSQL 18.  
**Статус:** read-only сверка документов. Факты локального bootstrap внесены по сообщению владельца; ассистент к PostgreSQL не подключался. Прикладные SQL-миграции, таблицы и seed-данные не создавались/не применялись.

## 1. Итоговый вердикт

**Bootstrap-preconditions для тестовой среды теперь выполнены по подтверждению владельца, но готовность к apply миграций не проверена.** Локальная тестовая БД `kopilka_vkusa_test` и схема `kopilka` подготовлены; роли созданы, подключение `kopilka_migrator` и `SET ROLE` проверены. Однако SQL-миграции и таблицы отсутствуют, миграционный runner/ledger и integration tests не запускались. Кроме того, старые архитектурные документы всё ещё содержат варианты, которые отличаются от канонического migration plan, а cart/pricing DDL и права API требуют дальнейшей сверки до соответствующих migrations.

Это не означает, что требуется повторно проектировать систему целиком. `docs/architecture-review-v2.md`, прежде всего раздел 14, содержит наиболее подробные инварианты; `docs/db-migration-plan.md` объявлен единственным источником имён и порядка migrations, а [`docs/pre-migration-decisions.md`](./pre-migration-decisions.md) фиксирует этот ledger и решения подготовки. `docs/database-architecture.md` и `docs/architecture-audit.md` сохраняют исторические варианты и не должны использоваться как исполняемая спецификация.

**Можно переходить к подготовке `0001_geography_stores` как DDL-only migration и тестированию на пустой БД.** Саму миграцию нельзя считать готовой к apply, пока не создан и не проверен migration SQL на PostgreSQL 18.7. Остальные замечания остаются привязанными к соответствующим этапам: ценовая модель — к `0006`/`0007`/`0009`, cart composite keys/DELETE rules — к `0005`/`0007`, grants/RLS — к `0008`. Ни одна migration фактически не применялась.

## 2. Проверенные документы и границы проверки

Прочитаны:

- [`docs/database-architecture.md`](./database-architecture.md) — первоначальная модель таблиц, FK, удаления, безопасности и старый layout SQL-миграций.
- [`docs/architecture-review-v2.md`](./architecture-review-v2.md) — ревизия, найденные риски, исправленная модель и обязательный раздел 14.
- [`docs/architecture-audit.md`](./architecture-audit.md) — сравнение вариантов размещения и вопросы инфраструктуры; это не спецификация DDL.
- [`docs/pricing-sources.md`](./pricing-sources.md) — факты о публичных источниках, демонстрационных данных и пользовательском импорте.
- [`docs/db-migration-plan.md`](./db-migration-plan.md) — текущий план миграций `0001`–`0009`, seed, preflight и тесты.
- [`docs/pre-migration-decisions.md`](./pre-migration-decisions.md) — canonical ledger и проектные решения, созданные после исходной ревизии; его статус bootstrap отстаёт от новых фактов.
- [`docs/local-postgres-bootstrap.md`](./local-postgres-bootstrap.md) — факты локального bootstrap, подтверждённые владельцем; независимое повторное подключение не выполнялось.

Выводы ниже основаны на документах и сообщении владельца о bootstrap, а не на новом подключении к PostgreSQL. Фактические тесты доступа, выполненные владельцем, здесь повторно не запускались.

### Обновление статуса после bootstrap

Владелец подтвердил PostgreSQL 18.7 на `localhost:5432`, базу `kopilka_vkusa_test` с owner `postgres`, схему `kopilka` с owner `kopilka_owner`, роли `kopilka_owner`, `kopilka_migrator`, `api_runtime`, `api_worker`, `catalog_moderator`, а также успешные проверки migrator connection, `SET ROLE` и привилегий. У `kopilka_migrator` подтверждены `LOGIN`, `NOINHERIT`, отсутствие административных прав и membership `INHERIT FALSE` / `SET TRUE` / `ADMIN FALSE`. API-группам выданы только database `CONNECT` и schema `USAGE`; `PUBLIC` лишён database `CONNECT` и schema `USAGE`. Табличных DML grants нет, service LOGIN roles не созданы. В БД пока нет application tables, migrations или seed.

Bootstrap снимает прежний blocker «нет тестовой БД/подготовленной migrator role». Он не доказывает безопасность будущих table grants и не подтверждает, что миграции проходят.

`docs/pre-migration-decisions.md` содержит формулировки, отражающие более ранний момент, когда роли и тестовая БД ещё не были созданы. Этот исторический документ не менялся в рамках ограниченного списка файлов; перед использованием его bootstrap-статуса считать актуальным именно этот update и `docs/local-postgres-bootstrap.md`.

## 3. Найденные замечания

### R1. Несовместимые migration ledgers и роль документов

- **Критичность:** Критическая.
- **Документы и разделы:** `database-architecture.md`, раздел 10 «Структура будущих SQL-миграций»; `architecture-review-v2.md`, раздел 8 «SQL-миграции»; `db-migration-plan.md`, раздел 3 и раздел 7 «Нумерация миграций в старых документах».
- **Проблема:** исходный документ называет `0001_roles_schema`, заканчивает `0009_roles_grants_rls` и отдельно размещает seed; review-v2 начинает с `0001_roles_schema`, заканчивает `0009_security` и описывает versioned seed отдельно; текущий план назначает `0001_geography_stores`, `0008_integrity_security`, `0009_seed_demo_catalog`. Фраза в плане о замене прежней нумерации не меняет сами старые документы. Не определено формально, какой ledger обязателен для реализации.
- **Решение:** утвердить `db-migration-plan.md` как единственный актуальный ledger; прямо обозначить старые нумерации как superseded/non-executable. Свести в одном месте полный список файлов `0001`–`0009` и dependencies, без альтернативной нумерации в разделе SQL-миграций исходной архитектуры.
- **Текущий статус:** `docs/db-migration-plan.md` и `docs/pre-migration-decisions.md` теперь указывают единый ledger; старые lists сохранены как исторические.
- **Блокирует:** **Нет для подготовки `0001`**, если команда использует канонический план. Не использовать старые ID из исходных документов при создании файлов миграций.

### R2. Дублирование reference seed между `0001` и `0009`

- **Критичность:** Высокая.
- **Документы и разделы:** `db-migration-plan.md`, раздел 3, строка `0001_geography_stores` и строка `0009_seed_demo_catalog`; раздел «Гарантии `0009_seed_demo_catalog`».
- **Проблема:** `0001` сейчас заявляет создание таблиц **и справочных записей** Москвы, Пятёрочки и Магнита; `0009` также заявляет, что создаёт Москву и обе сети. Идемпотентность seed описана, но не должна служить оправданием неоднозначного владельца данных и пересекающихся migrations.
- **Решение:** поскольку принятый план требует, чтобы `0009_seed_demo_catalog` создавал начальные справочники и каталог, сделать `0001_geography_stores` DDL-only: создать `cities`, `stores`, `store_locations` и ключи без строк. В `0009` вставлять стабильные строки Москвы и двух сетей перед продуктами/offers, рецептами и demo price set, всё атомарно. Либо выбрать обратный вариант и явно убрать эти строки из `0009`; не оставлять оба варианта.
- **Текущий статус:** текущий `db-migration-plan.md` фиксирует DDL-only `0001` и единственный seed reference rows через `0009`; повторное дублирование запрещено.
- **Блокирует:** **Нет для подготовки `0001`**, если будущая migration следует текущему плану.

### R3. Demo, shared verified и personal представлены по-разному

- **Критичность:** Критическая.
- **Документы и разделы:** `database-architecture.md`, разделы 4.2, 4.6 и 9; `architecture-review-v2.md`, разделы 4.2, 4.5, 14.2–14.3; `pricing-sources.md`, «Результат проверки» и «Формат разрешённого JSON-прайса»; `db-migration-plan.md`, раздел 4.
- **Проблема:** первоначальная схема хранит `demo` в `price_history`, допускает `observed_at NULL` для всех price rows и описывает demo через import batches с городом. Review-v2 также описывает `price_history` как shared verified/demo и в разделе 14.2 ограничивает cart references public/private. Новый план предлагает отдельные `demo_price_sets`/`demo_price_set_items`, требует `city_id` и `observed_at` для verified и добавляет третью ссылку в корзину. Эти варианты нельзя одновременно реализовать как один контракт.
- **Решение:** закрепить текущую политику как каноническую: (1) demo только в отдельном `demo_price_sets`/`demo_price_set_items`, без city/location/observation timestamp; (2) `price_history` только для shared verified, с `city_id NOT NULL`, `observed_at NOT NULL`, provenance и freshness status; (3) personal — отдельная принадлежащая пользователю история; private не публикуется автоматически. Внести эти решения в целевую DDL-спецификацию, включая три source references и `price_kind` в cart line. `pricing-sources.md` подтверждает, что локальный JSON-прайс не удостоверяет подлинность/актуальность/право повторного использования.
- **Блокирует:** **Нет для `0001`–`0005`; да для `0006`, `0007` и `0009`.** До создания ценовых таблиц и cart FK должна быть одна согласованная схема.

### R4. В `cart_scenario_items` не все требуемые parent UNIQUE перечислены в плане

- **Критичность:** Высокая.
- **Документы и разделы:** `architecture-review-v2.md`, разделы 14.1–14.3; `db-migration-plan.md`, раздел «Целостность `cart_scenario_items`» и завершающий список нужных ключей.
- **Проблема:** план перечисляет `shopping_carts UNIQUE(id,user_id,city_id)`, но не перечисляет `shopping_carts UNIQUE(id,user_id)`, необходимый для FK корзины/дочерних строк по `(cart_id,user_id)`, уже описанного в review-v2. Также в DDL-контракте плана нужно явно зафиксировать, что cart имеет `city_id NOT NULL` и `pricing_mode`, а selected-price references целиком проверяют store, product, city и owner. Одно поле `price_kind` и API-проверка не заменяют составные FK там, где их можно задать.
- **Решение:** до `0007_carts` создать и сверить реестр всех referenced keys в точном порядке колонок. Минимальный набор включает:
  - `shopping_carts UNIQUE(id,user_id)` и, если FK ссылается на город, отдельно `UNIQUE(id,user_id,city_id)`;
  - `shopping_cart_items UNIQUE(id,cart_id,user_id,product_id)`;
  - `cart_scenarios UNIQUE(id,cart_id,user_id,city_id)`;
  - `store_offers UNIQUE(id,store_id,product_id,package_id)` либо отдельные точные ключи, совпадающие с реальными FK;
  - `price_history UNIQUE(id,store_offer_id,store_id,city_id)`;
  - `user_price_history UNIQUE(id,owner_user_id,store_offer_id,store_id,city_id)`;
  - `demo_price_set_items UNIQUE(id,store_offer_id)`.
  Для каждой строки FK сверить ровно тот же порядок родительских колонок. В схеме cart явно включить `city_id NOT NULL`, `pricing_mode CHECK IN ('demo','verified','personal')`, а для каждой source reference — композитную связь, обеспечивающую тот же offer/store/city и, для private, owner.
- **Блокирует:** **Нет для `0001`–`0006`; да для `0007`.** Parent keys и поля должны быть утверждены до создания cart FKs.

### R5. Снимки упаковки и выбор магазина требуют cross-table гарантий

- **Критичность:** Высокая.
- **Документы и разделы:** `architecture-review-v2.md`, разделы 14.1, 14.3 и 14.6; `db-migration-plan.md`, раздел «Целостность `cart_scenario_items`».
- **Проблема:** модель правильно запрещает cross-table `CHECK`, но окончательная DDL-структура должна связать cart product/package/store offer и выбранную цену; проверки snapshot и scenario type нельзя оставить только как неформальное ожидание от API при наличии возможности защитного trigger.
- **Решение:** использовать `CHECK` только для колонок той же строки: неотрицательные величины, допустимые enum и «ровно один источник цены при покупке»; для нулевой покупки — отсутствие offer/source/package count и нулевые суммы. FK/UNIQUE — для product-package-offer chain, scenario/cart/item ownership и выбранного price row. Триггер/constraint trigger или атомарная сервисная транзакция с тестами — для `pricing_mode`↔source kind, `scenario_type`↔store, package snapshots и header totals. Снимки упаковки сравнивать с неизменяемой package записью при создании; после фиксации они immutable. Не использовать `CHECK (EXISTS (SELECT ...))`.
- **Блокирует:** **Нет до `0007`; блокирует реализацию `0007` и cart integration tests.**

### R6. Смешанный сценарий и tie-break не полностью детерминированы

- **Критичность:** Средняя.
- **Документы и разделы:** `architecture-review-v2.md`, раздел 14.3; `db-migration-plan.md`, раздел «Целостность `cart_scenario_items`»; `database-architecture.md`, раздел 5.
- **Проблема:** план фиксирует минимум кассовой суммы, затем минимум стоимости остатков. Review-v2 дополнительно требует стабильный третий tie-break по `store_id`/`store_offer_id`. Без него равный результат может зависеть от порядка строк/запроса. Также ни один scenario не должен считать basket успешным, если необходимая цена отсутствует или устарела.
- **Решение:** до API зафиксировать единый алгоритм: минимальный checkout на каждую позицию; при равенстве — меньшая стоимость остатков; затем стабильный ключ, например нормализованный `store_id`, затем `store_offer_id`. В сценариях Пятёрочки/Магнита запретить offer противоположной сети; mixed разрешает выбор по строкам. Для отсутствующей/просроченной verified цены возвращать явный неполный/недоступный результат, не fallback на demo.
- **Блокирует:** **Нет для начальных справочников; да для `0007` и проверки cart calculation.**

### R7. DELETE-поведение в старой схеме противоречит политике snapshot

- **Критичность:** Высокая.
- **Документы и разделы:** `database-architecture.md`, раздел 4.6 и раздел 5; `architecture-review-v2.md`, разделы 2 (R4), 7 и 14.4; `db-migration-plan.md`, checklist раздела 5 и тесты 11–12.
- **Проблема:** исходная схема задаёт `shopping_carts.user_menu_id` как составной FK с `ON DELETE RESTRICT`, а удаление меню предполагает ручное отсоединение cart. Review-v2 исправляет модель на одиночный nullable `source_menu_id ON DELETE SET NULL`. План упоминает именно `source_menu_id` в preflight/tests, но не закрепляет его в migration row или в единой полной структуре таблицы. Для удаления пользователя принята другая политика: carts удаляются вместе с личными данными.
- **Решение:** считать каноническим: удаление меню каскадирует в `user_menu_meals`, но сохраняет cart snapshot и обнуляет `source_menu_id`; удаление cart каскадирует на items/scenarios/lines; удаление пользователя удаляет все личные carts и private prices; shared catalog/verified history/recept data не каскадируются от пользователя. Private batch/history удаляются по owner/batch cascade, а committed shared batches сохраняют provenance через RESTRICT. Уточнить эту схему непосредственно в DDL ledger до `0005`/`0006`/`0007`.
- **Блокирует:** **Нет для `0001`–`0004`; да для `0005` и далее при создании соответствующих FK.**

### R8. Владение private price и аудит импортировавшего пользователя смешаны в старой схеме

- **Критичность:** Критическая.
- **Документы и разделы:** `database-architecture.md`, раздел 4.2 (`price_import_batches.imported_by_user_id ON DELETE SET NULL`); `architecture-review-v2.md`, разделы 2 (R2), 4.2, 7 и 14.2; `db-migration-plan.md`, разделы 2–4.
- **Проблема:** первоначальная модель может оставить private batch без владельца после `SET NULL`; такая запись рискует потерять приватный access boundary. В review-v2 исправлены поля `owner_user_id` и separate audit attribution, но план должен применять именно этот контракт.
- **Решение:** у private batch и `user_price_history` обязателен `owner_user_id NOT NULL`; composite FK доказывает, что приватная цена связана с batch того же owner. Удаление владельца удаляет private batches/staging/private history. `imported_by` для shared/moderated загрузки — только audit-поле, не владелец и не механизм доступа. Публикация общего прайса — отдельная новая verified row после moderation, не смена visibility существующей private row.
- **Блокирует:** **Нет для `0001`–`0005`; да для `0006` и `0007`.**

### R9. Bootstrap и DB-роли пока не сведены к единому least-privilege контракту

- **Критичность:** Высокая.
- **Документы и разделы:** `database-architecture.md`, разделы 7 и 10; `architecture-review-v2.md`, разделы 6, 8, 14.5–14.6; `db-migration-plan.md`, разделы 3, 5 и 7.
- **Проблема:** план правильно выводит bootstrap из migration ledger, но не задаёт полный минимум ролей и права migration runner. Исходная архитектура говорит о владельце схемы, migration, runtime и read-only roles; review-v2 добавляет `api_runtime`, `api_worker`, catalog admin и price moderator. `0008_integrity_security` создаёт grants/RLS, но нужные DB principals должны существовать заранее. Нет утверждённой матрицы `SELECT/INSERT/UPDATE/DELETE` для всех runtime категорий в самом migration plan.
- **Первоначальная рекомендация:** до выполнения `0001` утвердить bootstrap runbook и роли без секретов в SQL: отдельный owner/no-login для схемы, migration identity с минимальными DDL полномочиями, `api_runtime`, ограниченный `api_worker`, отдельный moderator/publisher и при необходимости read-only/backup. Зафиксировать, какие роли могут `SET ROLE`, кто владеет объектами, где выдаются grants и что ни runtime, ни worker не являются superuser/owner. В `0008` выдавать права только уже созданным ролям; обычный API не получает общий DML к catalog или shared history. RLS — дополнительный слой, не замена API ownership checks.
- **Текущий статус:** bootstrap на `kopilka_vkusa_test` подтверждён владельцем и описан в `docs/local-postgres-bootstrap.md`. База/schema/роли подготовлены; migrator connect/SET ROLE проверены; `api_runtime`, `api_worker`, `catalog_moderator` пока имеют только CONNECT/USAGE, service LOGIN roles и table DML grants отсутствуют.
- **Блокирует:** **Нет для подготовки `0001`** по части наличия migrator/schema. Полная матрица grants всё ещё требуется до `0008`; отсутствие service LOGIN roles не блокирует применение DDL, но блокирует фактическую работу сервисов.

### R10. Опубликованные рецепты immutable, но переход в `retired` не определён

- **Критичность:** Средняя.
- **Документы и разделы:** `database-architecture.md`, раздел 4.3; `architecture-review-v2.md`, разделы 4.3, 14.5–14.6; `db-migration-plan.md`, строки `0003_recipes_versions` и `0009_seed_demo_catalog`.
- **Проблема:** документы требуют запрета UPDATE/DELETE опубликованной версии и её ingredients/steps, но одновременно перечисляют статус `retired`, не объясняя, допускается ли менять status опубликованной версии. Триггер, который запрещает любое UPDATE, может сделать переход в `retired` невозможным.
- **Решение:** определить immutable как неизменность содержимого версии и дочерних строк. Если нужен lifecycle retirement, разрешить ровно односторонний переход статуса с опубликованной версии при сохранении неизменности contents; либо не переводить version в `retired`, а деактивировать `recipes.is_active`. Меню остаётся связано с исходным `recipe_version_id`. Seed публикует version 1 только после наличия ингредиентов и шагов.
- **Блокирует:** **Нет для `0001`–`0002`; да для `0003` и recipe publication trigger.**

### R11. Денежная арифметика, границы данных и JSON-контракт ещё не утверждены

- **Критичность:** Средняя.
- **Документы и разделы:** `architecture-review-v2.md`, разделы 2 (R9–R10), 5 и 14.7; `database-architecture.md`, разделы 3, 6 и 4.6; `db-migration-plan.md`, раздел 5 preflight.
- **Проблема:** схематично указаны `numeric(12,2)` и точные суммы, но migration plan оставляет типы money/quantity, округление и сериализацию незакрытыми. Review-v2 рекомендует minor units/decimal exactness, round-half-up и money как JSON decimal strings. Верхние границы количества людей, бюджета, строк импорта и payload тоже не закреплены. Cart snapshots и schema bounds зависят от этих решений.
- **Решение:** до DDL ценовых/корзинных таблиц утвердить `numeric(12,2)` в PostgreSQL, точную серверную арифметику (integer kopecks либо принятое decimal решение), округление и ограничения диапазона. Рекомендованный JSON-контракт — canonical decimal strings, например `"329.00"`; не сериализовать float/BigInt напрямую. Зафиксировать бизнес-лимиты в API и соответствующие row-level CHECK там, где это применимо.
- **Блокирует:** **Нет для `0001`–`0005`; да для `0006`/`0007` и API-cart snapshot.** Детали HTTP serialization могут быть завершены до реализации API, но решение о precision/ranges — до DDL.

### R12. Freshness/verified не следует из даты импорта или разрешённости источника

- **Критичность:** Высокая.
- **Документы и разделы:** `pricing-sources.md`, «Результат проверки» и «Формат разрешённого JSON-прайса»; `architecture-review-v2.md`, разделы 2 (R1, R7, R15), 4.2 и 14.3; `db-migration-plan.md`, разделы 4, 5 и 7.
- **Проблема:** `capturedAt`, `sourceName` и `region` пользовательского JSON являются заявлением отправителя, а не доказательством источника, города, свежести или права на публикацию. В исходной схеме допускаются nullable timestamps и demo fallback. `verified` нельзя трактовать как гарантированно актуальную цену.
- **Решение:** хранить `observed_at` и `city_id` обязательными для shared verified; отдельно фиксировать `ingested_at`, provenance/verification status и выбранную freshness policy. Private imported prices остаются private/unverified до отдельного доверенного workflow. Ни отсутствие verified price, ни stale row не должны автоматически переключать сценарий в demo. Конкретный TTL по источнику можно утвердить при реализации импорта, но форму данных и отсутствие fallback — до `0006`.
- **Блокирует:** **Нет для `0001`–`0005`; да для `0006`–`0007`.**

### R13. RLS — defense-in-depth, но требует теста с реальными ролями и pool lifecycle

- **Критичность:** Высокая.
- **Документы и разделы:** `database-architecture.md`, раздел 7; `architecture-review-v2.md`, разделы 2 (R3), 6 и 14.6; `db-migration-plan.md`, разделы 3, 5 и 6.
- **Проблема:** документы правильно замечают, что custom GUC, доступный той же SQL-role, не защищает от SQL injection этой роли. План считает RLS дополнительным уровнем, но оставляет выбор точной модели и не задаёт проверенный набор grants/policies в ledger.
- **Решение:** сохранять обязательным security boundary проверку principal/ownership в API плюс parameterized SQL и минимальные grants. Если включается context-based RLS, ставить контекст только transaction-local после проверки токена, использовать deny-by-default policies и подходящий `FORCE ROW LEVEL SECURITY`; сбрасывать контекст транзакцией/rollback. Протестировать отсутствие контекста и повторное использование pooled connection. Если требуется защита от скомпрометированного runtime SQL, нужен другой DB-mediated trust model, решение о котором не подменять обычным GUC.
- **Блокирует:** **Нет для `0001`–`0007`; да для утверждения `0008_integrity_security` и допуска runtime credentials.**

### R14. Backup, recovery и deletion tombstones не являются условием DDL `0001`, но не завершены для production

- **Критичность:** Средняя.
- **Документы и разделы:** `database-architecture.md`, раздел 8; `architecture-review-v2.md`, разделы 7 и 10; `architecture-audit.md`, разделы «Переносимость и резервные копии» и «Решения до создания базы»; `db-migration-plan.md`, разделы 5–7.
- **Проблема:** retention, RPO/RTO, юрисдикция backup и restore drill остаются открытыми. Архитектура требует deletion tombstones, иначе restore способен активировать удалённого пользователя повторно.
- **Решение:** сохранить backup в отдельном разрешённом контуре и включить в production readiness проверенное восстановление и применение tombstones до открытия трафика. Численные RPO/RTO/retention и поставщик могут быть согласованы после выбора инфраструктуры; ни один из этих пунктов не требует изменять схему `0001`, но структура deletion marker должна быть определена до реализации удаления аккаунта.
- **Блокирует:** **Нет для локальной `0001`; да для production, account-deletion workflow и запуска с реальными пользователями.**

## 4. Рекомендуемый единый порядок `0001`–`0009`

Этот порядок отражает текущий migration plan, но требует решить R1–R2 и закрепить точный DDL-контракт до запуска:

1. **`0001_geography_stores`** — создать `cities`, `stores`, `store_locations`, их PK/UNIQUE/FK и coordinate checks. Рекомендуется DDL-only; справочные строки вставлять позже через seed `0009`, чтобы не было дублирования.
2. **`0002_products_packages_offers`** — `products`, `product_packages`, `store_offers`; точные FK `package+product`, UNIQUE-ключи для будущих составных ссылок. Не хранить цену в продукте или offer.
3. **`0003_recipes_versions`** — `recipes`, `recipe_versions`, ingredients/steps и publication guards. Сначала версия draft с содержимым, затем атомарная публикация; published contents immutable.
4. **`0004_app_users`** — профильная таблица без паролей/хешей; auth identity fields только по provider-neutral контракту. Можно отложить provider callbacks и конкретный issuer до реализации auth.
5. **`0005_user_planning`** — `user_settings`, `user_stock`, `user_menus`, `user_menu_meals`, ownership keys и согласованный menu-to-cart `source_menu_id` policy.
6. **`0006_pricing`** — approved source metadata, batches/staging, verified `price_history`, private user price history и отдельные demo price sets/items. Shared verified требует `city_id`/`observed_at`; private owner обязателен; demo не получает фиктивную географию.
7. **`0007_carts`** — cart/menu snapshot, city/mode, item/scenario rows, все exact composite keys, три source references и cross-table constraints/triggers/API transaction boundaries.
8. **`0008_integrity_security`** — оставшиеся grants, RLS policies если утверждены, triggers, индексы/целостность, запрет UPDATE/DELETE неизменяемых снимков. Нужные роли уже должны существовать из bootstrap; миграция не должна незаметно создавать логины/секреты.
9. **`0009_seed_demo_catalog`** — атомарно и идемпотентно создать справочные строки Москвы и сетей, затем 81 продукт, packages/offers, 44 recipes с published version 1/ingredients/steps, demo price sets/items. Сверить exact ID sets, counts, checksums, units, FK и expected offers; не создавать пользователей, verified prices или филиалы.

Рекомендуемый migration runner применяет каждую схему/data migration один раз с ledger/checksum и сериализацией параллельных запусков. DDL и seed должны быть проверены на чистой PostgreSQL 18 до применения в целевом окружении. Seed выполнять привилегированной migration identity, не `api_runtime`.

## 5. Классификация гарантий по механизму

| Механизм | Гарантии |
|---|---|
| `CHECK` | Положительность/неотрицательность, единичные enum/status/currency значения, числовые границы, условия на одной строке, ровно одна из трёх price refs при покупке, нулевые count/amount при отсутствии покупки. Только выражения над текущей строкой — без SELECT из других таблиц. |
| `UNIQUE` / `PRIMARY KEY` | Стабильные ID, natural/idempotency scope, recipe version number, уникальная строка меню/корзины, все parent keys для каждого composite FK. Порядок колонок referenced UNIQUE должен совпадать с FK точно. |
| `FOREIGN KEY` | Ownership chain, menu/cart child membership, product-package-offer chain, selected offer/source/city, private price owner, history-to-batch/store/location provenance. Для nullable source refs учитывать `MATCH SIMPLE` и не оставлять обязательные части FK nullable. |
| Trigger / constraint trigger | Неизменность published recipe contents и committed price snapshots; корректность draft-to-published перехода; cross-table cart mode/source, scenario/store, package snapshots и, если дублируются, суммы header/lines. Триггеры узкие и протестированные. |
| Node.js API / транзакция | JWT/principal validation, ownership authorization, импорт JSON и ограничения payload, доверенность/публикация источника, freshness по TTL, совместимость единиц, детерминированный mixed selection, точная арифметика денег, сериализация JSON, транзакционная операция удаления/импорта/cart. |
| `GRANT` / RLS | `GRANT` определяет допустимые действия каждой роли; RLS — дополнительная изоляция при корректном transaction-local контексте. Общие catalog/history read-only для пользовательского runtime. Никакой RLS не заменяет проверку владельца в API. |

## 6. Обязательные тесты на PostgreSQL 18

До принятия миграционного набора тесты должны выполняться на отдельной чистой PostgreSQL 18 (локальная major-версия, указанная в плане — PostgreSQL 18; прежнее сообщение владельца сообщало 18.7). Тесты должны запускаться не от superuser там, где проверяются права. В этой задаче они не запускались.

1. **Пустая БД и миграционный runner:** полный ledger применяется в порядке `0001`–`0009`; параллельный runner сериализуется; ledger/checksum записаны; повторное применение не дублирует schema/seed; checksum drift завершает запуск ошибкой.
2. **Bootstrap/grants:** migration role может выполнить только утверждённый migration scope; `api_runtime`, worker и moderator не являются владельцами схемы/superuser и не имеют незаявленных DDL/GRANT полномочий.
3. **Reference/catalog FK:** валидные city/store/location и product/package/offer проходят; неизвестный store, package другого product, неподходящие unit/quantity и повторные unique keys отклоняются.
4. **Рецепты:** опубликованная version имеет минимум один ingredient и step; невозможно вставить в menu draft version или несоответствующий meal type; published contents/ingredients/steps не изменяются и не удаляются; допустимый retirement соответствует зафиксированной политике.
5. **Private price ownership:** private batch без owner, user price с batch другого owner и price владельца A в cart B отклоняются composite FK/authorization. Удаление A удаляет private rows, не превращая их в shared.
6. **Три price source:** demo доступна только в demo mode и связана с offer; demo не требует/fabricates city/location/observed_at; shared verified без city или observed_at не проходит; personal доступна только владельцу; источник/source kind не смешивается с cart mode.
7. **Импорт и freshness:** повторный idempotency key в согласованном scope не создаёт вторую историю; отказ batch атомарен при all-or-nothing; user JSON claims не повышают `trust_status`; stale/absent verified возвращает явное отсутствие цены, без demo fallback.
8. **Exact composite keys:** каждый composite FK успешно создаётся только при существующем PK/UNIQUE с точно тем же порядком; тест включает `shopping_carts (id,user_id)` и `(id,user_id,city_id)`, scenario, item, offer, verified price, private price и demo item.
9. **Корзина ownership/snapshots:** cart item другого owner/cart/product отклоняется; сценарий с неправильным city, store, product или offer отклоняется; несоответствие package snapshot (quantity/unit/base quantity) отвергается защитой; ноль покупки не имеет offer/source/package count/charge.
10. **Сценарии магазинов:** Пятёрочка не принимает offer Магнита, Магнит не принимает offer Пятёрочки; mixed допускает обе сети на разных строках и при одинаковом входе всегда возвращает один выбор по checkout → leftover → stable tie-break.
11. **Cart totals:** суммы сценария равны сумме строк в атомарной операции; точность/границы значений проверены; `used_cost + leftover_cost = checkout` по утверждённому правилу округления.
12. **Удаление:** delete menu оставляет cart и делает `source_menu_id=NULL`; delete cart каскадирует children; delete user удаляет private data, settings, stock, menus и carts, но не shared catalog, published recipes и verified shared history; retry deletion job не оставляет доступных пользовательских строк.
13. **Runtime grants:** `api_runtime` читает только разрешённые записи и не может менять shared catalog, verified history, published recipe, делать DDL или читать чужие приватные rows; worker может делать только перечисленные cleanup/deletion/import operations; moderator имеет только отдельные review/publish operations и аудит.
14. **RLS и pool:** user A не читает/обновляет/удаляет данные B; доступ отказывает при отсутствующем principal/context; transaction-local RLS context не протекает в повторно использованное соединение после commit/rollback/exception. Отдельно подтвердить limitation custom GUC для threat model.
15. **Seed:** в `0009` ровно ожидаемые 81 product ID и 44 recipe ID; проверяются множества IDs, checksum/manifest, отсутствующие ingredients, единицы, packages/offers/stores, published version 1 и demo rows. Ошибка проверки откатывает seed; повтор не меняет уже seeded immutable rows.
16. **Migration grant safety:** seed выполняется не под `api_runtime`; migration role сохраняет необходимые DDL/DML права без хранения credentials в SQL или репозитории.

## 7. Что требуется до первой миграции и что можно отложить

### Требуется до применения `0001`

- Объявить единственный canonical migration ledger и пометить старые списки миграций неактуальными.
- Решить область `0001`: таблицы geography/stores создаются без seed, поскольку текущий план назначает справочные строки `0009`.
- Утвердить bootstrap runbook и principal/privileges migration runner. Bootstrap отдельный от application migration ledger; не выполнять миграцию от `postgres` superuser без явной необходимости.
- Для фактического применения подготовить отдельную пустую тестовую БД и least-privilege credentials. Успешное подключение к стандартной `postgres` database, ранее сообщённое владельцем, не является тестовой БД и не разрешает применять миграции к ней.
- Зафиксировать ключи и FK географии/магазинов в DDL, проверить syntax/constraints на PostgreSQL 18 в тестовой среде.

### Требуется до соответствующих последующих migrations

- До `0002`: parent keys и FK продукта/упаковки/offer.
- До `0003`: lifecycle published recipes, статус `retired`, completeness и immutable-content trigger/grants.
- До `0005`: полная семантика меню, owner keys и nullable `source_menu_id ON DELETE SET NULL`.
- До `0006`: единая модель demo/shared verified/private, private owner cascade, verified `city_id`/`observed_at`, batch provenance/idempotency и политика demo seed.
- До `0007`: все cart parent UNIQUE/FK в точном порядке, `city_id`, `pricing_mode`, source-kind logic, store scenario rules, package snapshots, money precision/rounding/bounds.
- До `0008`: финальная матрица `SELECT/INSERT/UPDATE/DELETE` и роли `api_runtime`, worker, moderator/catalog publisher; утверждённый threat model RLS.
- До `0009`: входной manifest/checksums и ожидаемые точные наборы продуктов/рецептов/offers; согласованное место seed относительно reference rows и grants.

### Можно отложить до реализации Node.js API / инфраструктуры

- Выбор конкретного identity provider, issuer/subject values, callbacks и HTTP flow email verification/password recovery. Никаких password/password-hash таблиц не добавлять; provider должен быть определён до реальной регистрации, но не блокирует чистый DDL `0001`.
- Точные endpoints/адаптеры для импортёров, reviewer UI, частичная приёмка импорта и конкретные TTL freshness per source. До этого schema должна отделять три price modes, хранить observation/provenance и не fallback-ить.
- Точные JSON DTO и клиентский формат представления, но не точную арифметику/precision, которые надо закрепить до денежного DDL и API-cart.
- Конкретный хостинг/provider и production SLA, RPO/RTO, backup retention и публичная регистрация. PostgreSQL 18 совместимость, регион хранения и restore plan должны быть утверждены до production, но не препятствуют проектированию локальной `0001`.
- Конфликт-резолюцию LocalStorage/cloud, миграционный wizard и реальный перенос персональных данных — до включения API и аккаунтов; не переносить raw user price feeds как verified.

## 8. Остаточные решения владельца проекта

1. Использовать `db-migration-plan.md` как единственный migration ledger; старые lists считать историческими. `0001` определён как DDL-only, initial references загружаются в `0009`.
2. Перед `0006`/`0007` сверить implementation DDL со схемой demo/shared verified/personal prices, обязательными verified `city_id`/`observed_at` и отсутствием demo fallback.
3. До `0007` зафиксировать все точные referenced keys корзины, включая оба UNIQUE `(id,user_id)` и `(id,user_id,city_id)`, а также source-mode и ownership FK.
4. Лимиты меню/импорта (10 человек, 31 день, 100 000 RUB на человека/день, 5 000 строк) утверждены; до `0006`/`0007` остаются отдельные пределы package price/count и максимального чека.
5. Определить допускается ли переход опубликованной recipe version в `retired`, либо используется только деактивация recipe identity.
6. Bootstrap roles and schema/database grants уже подготовлены по сообщению владельца; до `0008` определить table/function grants для migration runner, `api_runtime`, worker и moderator/publisher. Отдельные сервисные LOGIN roles пока отсутствуют.
7. До реального прайсинга определить процедуру подтверждения source/legal permission и критерии `verified`; не считать пользовательский JSON доказательством.
8. Перед production определить identity provider, сроки retention, backup/RPO/RTO и юридически/операционно допустимое размещение.

**Заключение после обновления:** bootstrap среды и пустая тестовая БД подтверждены владельцем; ассистент не подключался, а DDL не запускался. Прежние блокеры ledger/seed scope и наличия базы/migrator сняты текущим планом и выполненным bootstrap. **Проект готов перейти к созданию и проверке файла `0001_geography_stores` на этой тестовой БД, но не заявляется готовым к его применению** до подготовки SQL migration и проверок PostgreSQL 18. Для следующих этапов остаются открытыми разногласия старых документов о price model, точные composite keys корзины, DELETE policy/DDL reconciliation и table-level grants/RLS.
