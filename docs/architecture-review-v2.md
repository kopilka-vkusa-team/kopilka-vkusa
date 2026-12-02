# Финальная техническая ревизия архитектуры PostgreSQL

**Проект:** «Копилка вкуса»  
**Статус:** независимая ревизия целевой архитектуры; это проектное предложение, не DDL и не подтверждение соответствия требованиям законодательства.  
**Дата:** 30 ноября 2026 года.  
**Область:** текущий статический MVP, будущий Node.js API и PostgreSQL. База не создавалась, миграции не создавались.

## 1. Краткое заключение

Текущая архитектура из `docs/database-architecture.md` — полезная основа: она правильно отделяет продукт от цены, предусматривает города и физические торговые точки, историю цен, версии рецептов и приватные данные пользователя. Однако до реализации её необходимо уточнить. В первую очередь — обработку демонстрационных цен, владение приватными импортами, правила RLS, удаление аккаунта, целостность сценариев корзины, неизменяемость опубликованных рецептов и согласованность денежных вычислений.

В текущем MVP каталог содержит **81 продукт и 44 рецепта**, использует магазины `pyaterochka` и `magnit`, базовые единицы `g`, `ml`, `pcs`. При проверке всех рецептов не найдено ссылок на отсутствующие продукты. Цены в `products.json` явно обозначены демонстрационными. Рецепты хранят ингредиенты, число порций и шаги; сохранённое LocalStorage меню содержит только идентификаторы рецептов, не текст или версию рецепта.

Предлагаемая целевая архитектура — один модульный Node.js API с транзакционным доступом к PostgreSQL, без микросервисов и прямого соединения браузера с БД. Аутентификацию и password recovery должен обслуживать выбранный поддерживаемый identity provider. База приложения хранит только связь внешней identity с пользователем, а не пароли/хэши/токены. Конкретный провайдер и инфраструктура остаются открытыми решениями.

## 2. Найденные противоречия и риски

Уровни: **Критический** — может привести к утечке/неверной цене или потере данных; **Высокий** — нарушает важный инвариант при штатном развитии; **Средний** — требует решения до production; **Низкий** — улучшение или уточнение.

| ID / уровень | Наблюдение | Риск и необходимое исправление |
|---|---|---|
| R1 — **Критический** | `applyImportedPriceFeeds()` заменяет базовое предложение только для товаров, присутствующих в импортируемом файле. Для остальных продуктов остаются предложения базового каталога, хотя тот помечен demo. Поэтому неполный прайс одного магазина может образовать корзину из импортированных и демонстрационных цен. `generateMenu()` выбирает минимальную цену из всех предложений без фильтра источника/актуальности. | Нельзя считать наличие импортированной цены на части товаров доказательством, что весь расчёт основан на реальных ценах. Явно задавать режим `demo`, `verified` или `personal`; каждый режим использует только свой тип цены. Для verified исключать demo и отсутствующие/просроченные цены, возвращать список товаров без цены. Demo доступен только в отдельном demo-режиме и маркируется в ответе/интерфейсе. |
| R2 — **Критический** | В целевой схеме batch имеет `visibility` и `imported_by_user_id`, а цена — `verification_status`, но не задано обязательное правило, что private batch/цена имеют владельца и доступны только ему. Для удалённого пользователя `imported_by_user_id ON DELETE SET NULL` может оставить его private импорт без владельца. | Это путь к раскрытию пользовательского прайса или превращению приватной цены в общую. Разделить staging, общий price history и private user price history либо строго ограничить владельца CHECK/FK и каскадным удалением. Состояние `SET NULL` не использовать для private данных. |
| R3 — **Высокий** | В документе RLS использует пользовательский контекст через `SET LOCAL`. Если runtime DB-role может выполнить произвольный SQL, она может выставить это значение сама. | Контекстная RLS полезна как защита от ошибок фильтрации, но не является самостоятельной защитой от SQL injection или компрометации backend role. Обязательны параметризованный SQL, минимальные grants, API ownership checks и тесты. Владелец должен выбрать: API-only security boundary с RLS как defense-in-depth либо более строгую модель DB-посредничества/ролей. |
| R4 — **Высокий** | Удаление пользователя каскадирует меню и корзины, но `shopping_carts.user_menu_id` ссылается составным FK на меню с `ON DELETE RESTRICT`. Такая комбинация может блокировать удаление и имеет противоречие с описанным «снимок корзины сохраняется». | Удаление аккаунта должно быть повторяемой операцией с однозначным порядком и не зависеть от порядка каскадов. Для сохранения корзины отвязать её от меню простым nullable FK `ON DELETE SET NULL`; либо удалять корзину вместе с меню. Одновременно определить срок и судьбу копий в backup. |
| R5 — **Высокий** | Рецепт хранится как версия, но FK меню ссылается на `recipe_versions.id` без DB-ограничения статуса `published` и соответствия `meal_type`. | API или constraint trigger должен проверять статус и тип версии при сохранении блюда. Данные опубликованной версии и дочерних ingredients/steps должны быть неизменяемы не только соглашением: запрет UPDATE/DELETE правами/триггером, исправления — новой версией. |
| R6 — **Высокий** | Существующее меню LocalStorage хранит только `recipeId`; оно не содержит редакцию рецепта, шаги или ингредиенты на дату сохранения. | Для старых локальных меню нельзя восстановить точную историческую редакцию, если JSON позже поменялся. Миграция должна привязать их к текущей опубликованной версии как к моменту переноса, явно отметить provenance как legacy import и не заявлять, что восстановлена историческая версия. |
| R7 — **Высокий** | `verified` в истории цены не определяет свежесть. Указаны `observed_at` и `ingested_at`, но нет общей политики срока актуальности, а выбор «последней» цены может возвращать устаревшую запись. Demo допускает неизвестный `observed_at`. | Не трактовать «проверена» как «актуальна». Обязать real/verified цены иметь `observed_at`, определить срок по источнику/типу прайса, возвращать `stale`/`unknown_age`. Demo без даты допускается только как demo. Не подменять отсутствие свежей цены demo или старой ценой. |
| R8 — **Высокий** | Сценарий смешанной корзины и totals хранятся строками, но некоторые правила проверяются только API. Нет полного DB-инварианта, что строка относится к тому же товару/магазину/городу, а итог сценария равен сумме строк. | Проверить соответствие на сервере в одной транзакции; там, где инвариант можно выразить, использовать составные FK/CHECK. Сохранять ссылку на выбранную историю цены и снимок упаковки/цены. Однозначно зафиксировать tie-break: минимум чека, затем минимум стоимости остатков, затем детерминированный стабильный ключ. |
| R9 — **Средний** | В MVP денежные операции выполняются JavaScript `Number` с округлением через `Math.round`; PostgreSQL `numeric` обычно приходит в Node-драйвер как строка. | Не конвертировать деньги в JS binary float при серверном расчёте. Выбрать integer minor units (копейки) или decimal arithmetic; проверять round-half behavior. В `numeric(12,2)` хранить денежные суммы, а JSON money выдавать как decimal string либо согласованный integer kopecks. |
| R10 — **Средний** | Описаны positive checks, но не везде есть разумные верхние пределы для `people`, budget, quantity, числа строк импорта и размеров меню. | Невалидный, но положительный input может вызвать чрезмерные расчёты/память. Задать бизнес-лимиты в API и DB где применимо; отдельно ограничивать request size, число ценовых строк, дни (сейчас 31), людей и ассортимент корзины. |
| R11 — **Средний** | Параллельные обновления настроек/запасов и повторная загрузка прайса могут перетирать изменения; идемпотентность упомянута, но scope уникальности не закреплён. | Добавить уникальный idempotency key в scope пользователя/операции, optimistic `version`/`updated_at` проверку и транзакционные upsert. Импорт сначала staging, затем атомарная публикация. Повторный запрос возвращает тот же результат. |
| R12 — **Средний** | `price_import_batches` ссылается на `app_users`, поэтому порядок миграций должен создавать пользователя раньше batch; схема документов ранее размещала данные цен до пользователей в таблице-перечне, хотя предлагаемые номера миграций исправляли порядок. | Зафиксировать dependency order в настоящем плане миграций; на чистой БД тестировать применение всех миграций с нуля и повторный seed. Любое изменение структуры — только SQL-миграцией, не ручной правкой окружения. |
| R13 — **Средний** | В текущей проверке каталога требуется предложение для обоих магазинов у каждого продукта. Импорт и будущие регионы не гарантируют полный ассортимент/цену. | Убрать это требование на API-переходе. Продукт и рецепт должны существовать независимо от доступности цены в городе/магазине. Сценарий all-store может явно вернуть невозможность расчёта, а не молча пропускать товар. |
| R14 — **Низкий** | Меню-генератор оценивает рецепт по минимальной удельной цене ингредиента, без упаковок и учёта запасов; реальная корзина затем округляет упаковки и считает чек. Комбинации строятся декартовым произведением завтраков, обедов и ужинов. | Это не ошибка корзины, но оценка меню не гарантирует бюджет на кассе. Сохранять термин «оценка» и не выдавать её за чек. Для существенно большего числа рецептов пересмотреть кубический перебор, если профилирование покажет рост нагрузки. |
| R15 — **Низкий** | `store_locations` и город предусмотрены, но фактическое наличие цен в конкретном филиале пока неизвестно; импорт содержит только строковую `region`. | Не создавать фиктивные адреса/локации и не приписывать прайсу филиал, если известен только город. Нормализованное `city_id` обязательно для расчёта; location nullable и указывается только если источник действительно идентифицирует магазин. |

## 3. Исправленная целевая архитектура

```text
Vanilla JS frontend
  └─ HTTPS JSON → Node.js API, один модульный монолит
       ├─ auth/account
       ├─ catalog/recipes
       ├─ prices/imports
       ├─ planning/stock/menus
       ├─ cart/calculation
       └─ PostgreSQL repositories + транзакции

Identity provider (email/password, confirmation, reset, sessions)
  └─ API проверяет issuer/audience/signature/expiry и email_verified
       └─ PostgreSQL в выбранной инфраструктуре; без прямого доступа браузера
```

### Node.js модули

- `auth`: проверка provider token/session, выдача внутреннего principal, ограничения неподтверждённым пользователям, logout/revocation integration.
- `accounts`: профиль, запрос удаления, идемпотентное выполнение deletion workflow.
- `catalog`: города, торговые сети/локации, продукты, упаковки, store offers; чтение активных записей.
- `recipes`: черновик/публикация версий, неизменяемый snapshot, подбор/чтение опубликованных редакций.
- `pricing`: получение цен с режимом/городом/датой, freshness-policy, staging, валидация, ручное подтверждение и атомарная публикация.
- `planning`: настройки, домашние запасы, меню и замена блюда с `recipe_version_id`.
- `cart`: список покупок, три сценария, price snapshot и totals.
- `db`: пул соединений, параметризованные queries, единый transaction helper, миграционный runner.
- `jobs`: повторяемые задачи удаления аккаунта и очистки истёкших импортов/данных в рамках того же backend deployment. Это не требует отдельного микросервиса.

Каждый repository метод принимает `principal.userId` из проверенного токена; не принимает user ID как авторитет из запроса. Для обновлений использовать optimistic versioning и уникальные ограничения. HTTP handlers отвечают за валидацию и формат ошибок, бизнес-правила находятся в сервисах, а не размазываются по SQL/клиенту.

## 4. Исправленная структура БД

Соглашения: PostgreSQL `uuid` для новых сущностей и существующие строковые ID для каталога (`rice`, `pyaterochka`, `chicken-rice-bowl`); `timestamptz` для временных меток; цены `numeric(12,2)`; количества `numeric(12,3)`; валюта `char(3)`/ISO 4217. Не использовать тип `money`. Все внешние ключи и индексы должны быть определены миграциями.

### 4.1. География и розничный каталог

| Таблица | Назначение и ключевые поля |
|---|---|
| `cities` | `id uuid PK`, `slug UNIQUE`, `name`, `country_code`, `timezone`, `is_active`, `created_at`. Москва — seed-строка, не условие в коде. |
| `stores` | `id text PK` с `pyaterochka`, `magnit`; `slug UNIQUE`, `name`, `is_active`, timestamps. Новая сеть — новая строка. |
| `store_locations` | `id uuid PK`, `store_id FK`, `city_id FK`, `external_code`, `name`, `address`, `latitude`, `longitude`, `is_active`. `UNIQUE(id, store_id, city_id)` для составных ссылок; координаты валидируются парой и диапазоном. Адрес необязателен. |
| `products` | `id text PK` — сохраняет ID JSON; `slug UNIQUE`, `name`, `category NULL`, `base_unit CHECK (g/ml/pcs)`, `description`, `is_active`, timestamps. **Цен здесь нет.** |
| `product_packages` | `id uuid PK`, `product_id FK`, `package_quantity > 0`, `package_unit`, `base_quantity > 0`, `is_active`; `UNIQUE(id, product_id)`, `UNIQUE(product_id, base_quantity)`. Перевод kg/g и l/ml идёт только внутри совместимой размерности. |
| `store_offers` | `id uuid PK`, `store_id FK`, `product_id FK`, `package_id`, `retailer_sku`, `barcode`, `retailer_title`, `is_active`; составной FK `(package_id,product_id) → product_packages(id,product_id)`, `UNIQUE(id,store_id)`. Цена в этой таблице не хранится. Частичные unique indexes на `(store_id, retailer_sku)` и `(store_id, barcode)` при NOT NULL. |

### 4.2. Цены и импорты

| Таблица | Назначение и ключевые поля |
|---|---|
| `price_sources` | Реестр происхождения: `id uuid PK`, `source_key UNIQUE`, `name`, `source_type` (`demo/manual/public_catalog/partner/user_upload`), `source_url`, `terms_url`, `approved_at`, `created_at`. Одобрение источника не доказывает актуальность каждой записи. |
| `price_import_batches` | Загрузка/импорт: `id uuid PK`, `source_id FK`, `store_id FK`, `city_id FK`, `store_location_id NULL`, `owner_user_id NULL`, `idempotency_key`, `payload_hash`, `captured_at NULL`, `received_at`, `visibility` (`private/shared`), `status` (`received/validated/rejected/committed`), counts и `failure_code`. Владелец обязателен при `private`, NULL при shared; это CHECK/триггерное правило. Составной FK локации подтверждает тот же store/city. Идемпотентность уникальна в scope владельца и операции. |
| `price_import_rows` | Изолированный staging до принятия: `id uuid PK`, `batch_id FK ON DELETE CASCADE`, `row_number`, `product_id NULL`, `store_offer_id NULL`, исходный пакет/единица/price, `row_status`, `error_code`. `UNIQUE(batch_id,row_number)`. Не хранить произвольный полный файл дольше необходимости; ошибок недостаточно, чтобы случайно опубликовать строки. |
| `price_history` | Только принятые **общие** цены: `id uuid PK`, `batch_id FK`, `store_offer_id FK`, `city_id FK`, `store_location_id NULL`, `price > 0`, `currency='RUB'`, снимок упаковки и размера в base units, `observed_at`, `ingested_at`, `valid_until NULL`, `trust_status` (`verified/demo`), `supersedes_price_id NULL`. Для verified `observed_at NOT NULL`; demo может иметь NULL и всегда остаётся demo. Уникальность `(batch_id,store_offer_id)`. Строки append-only; исправление — новая строка, lineage ограничен тем же offer. |
| `user_price_history` | Приватные принятые цены: `id uuid PK`, `owner_user_id FK ON DELETE CASCADE`, `batch_id FK ON DELETE CASCADE`, `store_offer_id FK`, `city_id FK`, `price > 0`, валюта, снимок упаковки, `observed_at`, `ingested_at`. Приватные данные никогда не меняют общий `price_history`; удаление владельца удаляет эти записи согласно согласованной политике. |
| `price_review_events` (условно) | Нужна только если есть ручная модерация/аудит: `id`, `price_history_id`, reviewer identity, action, `occurred_at`, минимальный reason code. Если не требуется аудит, не собирать лишние персональные данные. |

Получение цены выбирает только разрешённый набор (`verified` либо owner’s private import при явном выборе), учитывает город, магазин/локацию и freshness policy. `valid_until`/freshness порог и дата observation не заменяют друг друга: API возвращает цену, `observed_at`, source label, trust/mode и флаг stale. Без допустимой цены позиция помечается «цена недоступна». Никакой автоматической подстановки demo или старой записи в реальном режиме.

Batch атомарно проходит валидацию и запись. Невалидная строка остаётся только в staging; при политике all-or-nothing batch не становится committed, пока весь импорт не принят. Если владелец выберет частичное принятие, UI должен показывать точное число принятых/отклонённых строк, а не представлять batch полным.

### 4.3. Рецепты с неизменяемыми опубликованными версиями

| Таблица | Назначение и ключевые поля |
|---|---|
| `recipes` | Identity рецепта: `id text PK` из JSON, `slug UNIQUE`, `is_active`, `created_at`. |
| `recipe_versions` | Редакция: `id uuid PK`, `recipe_id FK`, `version_number > 0`, `name`, `meal_type CHECK`, `servings > 0`, `prep_minutes > 0`, `status (draft/published/retired)`, `created_at`, `published_at`; `UNIQUE(recipe_id,version_number)`, `UNIQUE(id,recipe_id)`. |
| `recipe_ingredients` | `recipe_version_id FK ON DELETE RESTRICT`, `position`, `product_id FK ON DELETE RESTRICT`, `quantity > 0`, `unit`, `notes`; PK `(recipe_version_id,position)`. |
| `recipe_steps` | `recipe_version_id FK ON DELETE RESTRICT`, `step_number`, непустой `instruction`; PK `(recipe_version_id,step_number)`. |

Публикация — транзакционная операция, требующая как минимум одного ингредиента и одного шага и валидирующая совместимость единиц. После публикации запрещены изменения версии и дочерних строк; только новая версия. Меню указывает на точную `recipe_version_id`; существующие меню не «переезжают» на текущую редакцию автоматически. FK сам по себе не проверяет `status='published'` и соответствие meal type: это должно проверяться при вставке/обновлении транзакционным сервисом и при необходимости DB trigger.

### 4.4. Пользователи, настройки и удаление аккаунта

| Таблица | Назначение и ключевые поля |
|---|---|
| `app_users` | `id uuid PK`, `email`, `email_normalized UNIQUE`, `display_name NULL`, `email_verified_at NULL`, `status (active/deletion_pending/deleted)`, timestamps, `deleted_at NULL`. Нормализация email и политика его переиспользования должны быть согласованы. Паролей и токенов нет. |
| `auth_identities` | Связь с внешним провайдером: `id uuid PK`, `user_id FK ON DELETE CASCADE`, `issuer`, `subject`, `provider_key`; `UNIQUE(issuer,subject)`. Пароль, hash, reset code, refresh/access token и cookie secret не хранятся. |
| `email_verification_events` (опционально) | Минимальный аудит provider event: `id`, `user_id NULL`, `issuer`, `provider_event_id UNIQUE per issuer`, `event_type`, `occurred_at`, `recorded_at`. Никогда не хранить verification token, полный URL с секретом или содержимое письма. Оставить таблицу только при конкретной операционной необходимости. |
| `account_deletion_jobs` | Идемпотентный workflow: `id uuid PK`, `user_id NULL`, `status`, `requested_at`, `completed_at`, `attempt_count`, `last_error_code`. После удаления не оставлять email/токены; при необходимости audit record обезличивать. Retry-safe. |
| `user_settings` | `user_id PK/FK ON DELETE CASCADE`, `daily_budget_per_person numeric(12,2)>0`, `people`, `days CHECK(1..31)`, `city_id FK`, `currency='RUB'`, `row_version bigint`, `updated_at`. |
| `user_stock` | `user_id FK`, `product_id FK`, `quantity numeric(12,3)>0`, `unit`, `row_version`, `updated_at`; PK `(user_id,product_id)`. Соответствует текущей модели одного запаса на продукт. |

Пользователь не создаётся как активный до подтверждения почты. Истину `email_verified_at` определяет доверенный callback/event либо валидированный provider token с проверенным issuer/audience/signature; endpoint не принимает подтверждение от клиента. Провайдер обязан обеспечивать email confirmation, reset flow, защиту от enumeration/rate-limit и revoke sessions. Восстановление пароля выполняет provider.

### 4.5. Меню и корзины

| Таблица | Назначение и ключевые поля |
|---|---|
| `user_menus` | `id uuid PK`, `user_id FK ON DELETE CASCADE`, `title`, `city_id FK`, `start_date NULL`, параметры `people/days/daily_budget_per_person`, `currency`, `status`, `row_version`, timestamps. Сохраняет параметры плана на момент генерации. |
| `user_menu_meals` | `user_id`, `menu_id`, `day_number`, `meal_type`, `recipe_version_id`, timestamps; PK `(menu_id,day_number,meal_type)`, составной FK `(menu_id,user_id) → user_menus(id,user_id) ON DELETE CASCADE`. Проверять `day_number <= days` и meal type версии. |
| `shopping_carts` | `id uuid PK`, `user_id FK ON DELETE CASCADE`, `source_menu_id NULL FK → user_menus.id ON DELETE SET NULL`, `calculation_version`, city, people/days, `generated_at`, `currency`, `row_version`. Простая nullable FK позволяет отвязать снимок корзины при удалении меню, не обнуляя `user_id`. Owner consistency проверяется сервисом; альтернативно владелец может решить, что удаление меню всегда каскадно удаляет корзину. |
| `shopping_cart_items` | `id uuid PK`, `cart_id FK`, `user_id`, `product_id FK`, имя/base unit snapshot, `required_quantity`, `pantry_used_quantity`, `purchase_quantity`; `UNIQUE(cart_id,product_id)`, `CHECK(pantry_used <= required)`, проверка вычисляемой покупки. Составной FK `(cart_id,user_id)` к cart защищает владельца. |
| `cart_scenarios` | `id uuid PK`, `cart_id`, `user_id`, `scenario_type (pyaterochka/magnit/mixed)`, `checkout_total`, `used_cost_total`, `leftover_cost_total`, `created_at`; `UNIQUE(cart_id,scenario_type)`, composite FK к корзине. |
| `cart_scenario_items` | `scenario_id`, `cart_item_id`, `cart_id`, `user_id`, выбранный `store_offer_id`, выбранная цена (FK либо на `price_history`, либо на `user_price_history`), `package_count`, snapshot размера/цены, `purchased_quantity`, `leftover_quantity`, `checkout_amount`, `used_cost`, `leftover_cost`; PK `(scenario_id,cart_item_id)`. Exactly-one price reference при покупке; нулевой purchase — без цены/упаковки. |

Для ссылки выбранной цены в строке сценария предпочтительны два nullable FK (`public_price_history_id`, `private_price_history_id`) с CHECK ровно одного при покупке; либо унифицированная таблица price observations с owner/visibility и составным owner FK. Конкретный вариант зависит от выбранной политики приватных прайсов и должен быть зафиксирован до DDL. Проверять, что offer соответствует товару строки, локация/город совпадает, сценарий одного магазина выбирает именно эту сеть, mixed выбирает по товару. Строковые totals и header totals должны сверяться в одной транзакции; простое наличие FK не гарантирует равенство сумм.

### 4.6. Типы, FK, ограничения и индексы

- ID каталогов сохраняют стабильные строковые JSON ID; UUID применяется к новым сущностям и пользователям.
- `products.base_unit` только `g`, `ml`, `pcs`; `kg↔g`, `l↔ml`, `pcs↔pcs`. Никаких пересчётов массы в объём.
- Количества и цены строго положительные в предложении; нули разрешены только там, где строка представляет отсутствие покупки/остатка. Коды единиц, meal type, статусы и RUB ограничить CHECK.
- Поскольку cross-table совместимость единиц не выражается обычным CHECK, проверять общим доменным helper’ом и защитным trigger при прямой DB-записи.
- Удаление каталожных строк, на которые ссылаются recipes/history, запрещено; использовать `is_active=false`. Опубликованные версии и цены append-only. Право runtime role на UPDATE/DELETE для них отсутствует.
- Обязательные индексы: все FK columns; `store_locations(city_id,store_id,is_active)`, `store_offers(product_id,store_id,is_active)`, `product_packages(product_id,is_active)`; `price_history(city_id,store_offer_id,observed_at DESC)` partial для trusted rows; `price_import_batches(owner_user_id,received_at DESC)`; `recipe_versions(recipe_id,version_number DESC)` и partial published index; `recipe_ingredients(product_id)`; пользовательские таблицы по `(user_id, updated_at DESC)` или PK; `shopping_carts(user_id,generated_at DESC)` и cart child FK indexes.
- Поскольку PostgreSQL не создаёт индекс на referencing FK автоматически, проверить их явно.
- Верхние границы `people`, денег, количества, feed rows и payload size должны быть одинаково определены в API и БД. Числа пока требуют решения владельца.
- Не хранить одновременно вычисляемые totals как независимые данные без транзакционной сверки. Если snapshot необходим для аудита, хранить totals вместе со строками и проверять консистентность при записи и тестах.

## 5. Денежные расчёты, упаковки и конкурентные операции

MVP агрегирует количество по продукту и вычитает из дома `min(required, stock)`. Оставшийся запас не создаёт отрицательную покупку. Количество заказа округляется до целого числа упаковок через `ceil(purchaseQuantity/packageQuantity)`. В смешанной корзине для каждого товара выбирается минимум кассовой суммы, затем стоимость остатков; существующий код добавляет детерминированные tie-break по упаковке, цене и порядку сетей.

Целевой API сохраняет три отдельных значения: кассовый чек, стоимость использованного количества, стоимость остатков; для каждого scenario — item snapshots. Кассовая сумма — целое число упаковок × цена за упаковку. Все три сценария рассчитываются из одного price snapshot/as-of moment, чтобы параллельное обновление прайса не смешало разные наблюдения в одной корзине.

Денежная арифметика сервера должна быть точной: использовать integer kopecks либо decimal arithmetic, а значения PostgreSQL `numeric` не преобразовывать слепо в JS `Number`. Округление на границе денежных операций определить явно и покрыть тестами. Количества можно хранить как `numeric(12,3)`, при этом сервер обязан отвергать положительные значения, которые округляются в ноль.

Для конкурентных запросов:

1. `row_version`/ETag на изменяемых настройках, запасах и меню: `UPDATE ... WHERE row_version = expected`, иначе конфликт `409` и клиент повторно загружает состояние.
2. Atomic upsert для stock с уникальным `(user_id,product_id)`, без последовательности read-then-write, которая теряет параллельное обновление.
3. Импорты staging/commit с транзакцией, scoped idempotency key и UNIQUE constraints; повтор не создаёт вторую историю цен.
4. Меню/замена блюда и его meals записывать одной транзакцией.
5. Публикация рецепта проверяет draft state, ingredients, steps и версию; конкурирующее редактирование блокируется optimistic version или row lock.
6. Не применять `SERIALIZABLE` повсеместно без причины; `READ COMMITTED` с корректными constraints и короткими транзакциями подходит стартовой нагрузке. Для сложной операции/снимка цен использовать транзакцию с нужной консистентностью и повторять serialization/deadlock ошибки ограниченное число раз.

## 6. Пользовательские данные, авторизация и RLS

### API и identity

- Frontend передаёт credential только API по HTTPS; секреты provider не пишутся в LocalStorage или логи без необходимости.
- Проверять JWT/сессию по официальным ключам и алгоритмам provider; validate issuer, audience, expiry, subject и `email_verified`. Не доверять полям из тела запроса.
- Password reset, email confirmation, rate-limits и revoke sessions выполняет провайдер. Не реализовывать собственное хеширование паролей/криптографию.
- SQL — только параметризованный. Runtime role не superuser, не владелец схемы, не может DDL/GRANT/создавать роли. Раздельные migration, runtime, backup и read-only роли; секреты разделены.
- API применяет owner scope к каждому запросу, включая дочерние таблицы. UUID не считается секретом или доказательством владения.

### RLS: границы и безопасная конфигурация

Поскольку клиент не подключается к PostgreSQL, **обязательный security boundary — API authorization + DB grants**. RLS можно включить как defense-in-depth для ошибок в запросах. Если выбран контекстный RLS, все операции к пользовательским таблицам выполняются в явной транзакции: после проверки токена API устанавливает user context через transaction-local setting, выполняет запрос и завершает транзакцию; нельзя оставлять session-level state в connection pool. Политика по умолчанию запрещает доступ при отсутствии корректного контекста, а таблицы настраиваются с `FORCE ROW LEVEL SECURITY`, где подходит.

Важно: переменную custom GUC может установить любая SQL-команда от той же DB-role. Поэтому такая RLS **не защищает от SQL injection или полного захвата runtime role**. Снизить риск можно параметризованным SQL, минимальными grants, отсутствием произвольного SQL API, тестами изоляции и раздельным доступом. Если требуется, чтобы БД защищала от ошибочного/скомпрометированного приложения независимо от контекста, нужно выбрать другую модель доверия (например, DB-mediated процедуры/роли); это отдельное архитектурное решение с эксплуатационными последствиями.

Тесты доступа обязательны: user A не читает/обновляет/удаляет строки user B, включая `user_menu_meals`, cart items, scenarios, batches и приватные цены; неподтверждённый аккаунт не обращается к приватным API; отсутствие principal закрывает доступ. Общий каталог — read-only для runtime пользовательских методов; публикация доступна только admin workflow.

## 7. Удаление аккаунта и восстановление доступа

Provider обслуживает подтверждение и сброс пароля. Удаление выполняется отдельным idempotent workflow:

1. Проверить аутентификацию пользователя и, если принято политикой, повторное подтверждение/reauth.
2. В транзакции установить `deletion_pending`, запретить новые пользовательские операции и создать job с idempotency key.
3. Удалить/отозвать внешнюю identity и активные сессии по provider API; ошибки не должны приводить к «успешному удалению» в UI.
4. Удалить или анонимизировать профиль, settings, stock, menus, carts, private batches/history и связанные данные в соответствии с утверждённой политикой. Сохранять только минимальный технический deletion job без email/токенов.
5. Повторно проверить, что личные данные больше не доступны; отметить job completed.
6. Общие подтверждённые цены сохранять только если у них нет персонального owner и это разрешено политикой источника. Приватные цены не превращать в общие автоматически.
7. Резервные копии не редактируются строка-в-строку: определить срок ротации и запретить восстановленным backup повторно возвращать удалённый профиль в активный сервис. После восстановления применить deletion tombstones/журнал удалений до открытия трафика.

Нужно решить, может ли email повторно зарегистрироваться после удаления. Уникальный `email_normalized` в soft-deleted строке блокирует регистрацию; физическое удаление освобождает адрес, но усложняет аудит. Не вводить бессрочный email tombstone без утверждённой цели/срока.

## 8. SQL-миграции

Схема меняется только версиями SQL-миграций, проверенными на чистой БД и backup/restore окружении. Никаких ручных правок production schema через консоль/Dashboard.

Рекомендуемый порядок зависимостей:

1. `0001_roles_schema`: роли/схемы в окружении, минимальные grants; окружение-специфичные секреты не в репозитории.
2. `0002_geography_stores`: `cities`, `stores`, `store_locations`, seed Москвы и двух сетей.
3. `0003_products_packages_offers`: `products`, `product_packages`, `store_offers`, базовые FK/indexes.
4. `0004_recipes_versions`: recipes, versions, ingredients, steps, publication guards.
5. `0005_users_auth`: `app_users`, `auth_identities`, deletion jobs, optional provider event audit.
6. `0006_user_planning`: settings, stock, menus, meals, ownership FK/constraints.
7. `0007_price_imports`: sources, batches, staging rows, shared/private price tables, idempotency/freshness indexes.
8. `0008_carts`: cart snapshots, three scenario headers/lines and composite FKs/checks.
9. `0009_security`: grants, RLS policies if approved, FORCE RLS, triggers and access tests.
10. Versioned SQL seed/data migrations for catalog records and explicitly demo-marked prices. Do not mix demo price seed with current verified price feed.

Каждая migration имеет стабильный ID/checksum и ledger record, запускается единожды транзакционно где возможно. CI проверяет full apply на пустой PostgreSQL, upgrade с предыдущей схемы и constraints. Большие изменения позже делать expand/contract; rollback destructive DDL — только с заранее проверенным forward-fix/restore plan.

## 9. Перенос JSON и LocalStorage

### Общий каталог

1. Зафиксировать исходные файлы/checksum, полный перечень ID, units, prices/offers, recipe links. Текущая проверка: 81 продукт, 44 рецепта, сети `magnit`/`pyaterochka`, отсутствующих recipe product IDs нет.
2. Перенести товары и рецепты с сохранением существующих строковых ID; создать package/store_offer связи из текущего embedded `offers`.
3. Демонстрационные цены загрузить с `source_type='demo'`, `trust_status='demo'`; неизвестную дату наблюдения оставить NULL. Дата seed — `ingested_at`, не дата фактической цены.
4. Рецепты преобразовать в опубликованные version 1 с ingredients/steps, сохранить порядок. Seed и повторное выполнение должны быть идемпотентны и проверяться counts/diff.
5. Не утверждать, что demo price является ценой в конкретной торговой точке или актуальной ценой города.

### LocalStorage

Ключи MVP: `kopilka-vkusa.state.v1` (`settings`, `pantry`, `menu`) и `kopilka-vkusa.price-feeds.v1` (по одному заменяемому feed на магазин).

1. После подтверждённого входа показать preview и получить явное подтверждение переноса; не чистить LocalStorage автоматически.
2. Валидировать всю структуру и ссылочную целостность до записи. Сопоставлять `productId` без fuzzy auto-match; неизвестные ID показать как ошибки.
3. Создать migration batch с owner/idempotency key; settings и pantry импортировать транзакционно. Повторный запуск возвращает прежний результат или позволяет безопасно продолжить.
4. Menu ID сопоставить с опубликованной текущей версией рецепта на момент переноса; явно пометить legacy origin. Исторический контент до этой даты восстановить невозможно по имеющейся структуре LocalStorage.
5. Price feeds переводить в staging. Свободный `region` не сопоставлять автоматически городу, а `sourceName` не считать проверенным источником. Пользователь может оставить данные приватными; публикация требует отдельной проверки.
6. Сохранить экспорт/исходное LocalStorage до сверки; показать imported/skipped/failed counts; проверить корзину на контрольных меню. Удаление локальной копии — только отдельное действие после проверки и выбора пользователя.
7. В случае ошибки не делать частичный «успешный» перенос без подробного результата. Серверный batch должен иметь атомарный commit либо явно документированный row-level partial mode.

## 10. Резервное копирование и восстановление

- До production согласовать численные RPO, RTO, retention и допустимую потерю/недоступность.
- Для managed PostgreSQL проверить, что именно резервируется: база, WAL/PITR, настройки, регион/зона, шифрование, ключи и стоимость. Для self-managed нужны регулярные base backups + WAL archive/PITR с мониторингом.
- Держать отдельную зашифрованную копию в утверждённой юрисдикции с ограниченными credential; отдельный backup role без права менять продуктовые данные.
- Резервировать БД, SQL-миграционный ledger, конфигурацию без секретов, и отдельно файлы/вложения, если появятся. Identity provider и секреты имеют собственный план экспорта/восстановления.
- На расписании восстанавливать backup в изолированное окружение, сверять запись, row counts, FK, auth mapping и latency; restore drill повторять до production и после изменения процесса.
- При восстановлении применять deletion tombstones до доступа пользователей; проверять, что удалённые аккаунты не «воскресли» из backup.
- Релиз схемы должен содержать pre-migration backup, migration logs, ожидаемое время и понятный recovery/forward-fix plan.

## 11. Масштабирование без микросервисов

### 100–500 пользователей

- Один stateless Node.js modular monolith, один PostgreSQL managed cluster/instance, приватная сеть, connection pool; настройки размера — после оценки нагрузки и RPO/RTO.
- Короткие транзакции; индексы на user FK, city/offer/time цены и типовые lookup; контроль slow queries и пула.
- Лимиты на body, JSON price rows, параметры плана и число товаров; API rate-limit для регистрации/импорта.
- Метрики latency/error rate, активных соединений, deadlocks, slow queries, batch rejects, stale price share, backup/restore status.
- Нагрузочный тест измеряет параллельные запросы и пики, не только общее число зарегистрированных аккаунтов.

### Несколько тысяч пользователей

1. Профилировать приложение и SQL; оптимизировать планы, N+1, индексы и сериализацию до добавления инфраструктуры.
2. Вертикально увеличить БД и pooler/connection limits; контролировать long transactions и contention.
3. При необходимости запустить несколько stateless API instances за балансировщиком; сессии и состояние не держать только в памяти процесса.
4. Реплики чтения и cache добавлять только для измеренного read-heavy bottleneck; при cache учитывать stale price/freshness и инвалидацию.
5. Перейти к HA/репликам и дежурству по согласованному SLO; тестировать failover/restore.
6. Сохранять modular monolith. Микросервисы/шардирование не являются необходимыми только из-за нескольких тысяч пользователей; рассматривать при доказанной независимой нагрузке/командной границе.

Потенциальные узкие места: декартов перебор рецептов в `menu-generator.js` при резком росте каталога, конкурентный импорт цен, тяжёлый запрос текущих цен, множество соединений API к PostgreSQL, блокировки при bulk updates и большие корзинные snapshots. Сначала измерить, затем менять.

## 12. Вопросы, которые должен решить владелец проекта

1. **Identity provider и место обработки.** Managed provider быстрее и проще; self-hosted даёт контроль, но требует ops и безопасного обновления. Проверить email confirmation, reset, revoke, webhooks, event signatures, rate limits и местонахождение всех данных. Российская инфраструктура и применимые правовые требования должны быть подтверждены, а не предположены.
2. **RLS или только API.** RLS с custom GUC защищает от части ошибок запросов, но не от arbitrary SQL под той же ролью. Более строгая DB boundary сложнее. Нужно определить ожидаемую модель угроз и доказуемую гарантию.
3. **Политика цен и demo.** Варианты: demo только отдельный режим; demo разрешается всем, но с маркировкой; или вовсе выключить до каталога реальных источников. Рекомендуется не смешивать demo и verified. Определить freshness TTL отдельно по источникам.
4. **Импорт частичного прайса.** All-or-nothing обеспечивает цельность набора, но отклоняет весь файл при одной ошибке; partial import удобнее, но UI обязан показывать coverage и неполноту. Не утверждать полноту после частичного импорта.
5. **Приватный импорт.** Оставлять владельцу (удалять вместе с аккаунтом), разрешать модерацию в общий слой или вообще не поддерживать user upload. Не публиковать автоматически.
6. **Сохранённые корзины и удаление меню.** Удалять корзины вместе с меню либо сохранять независимый снимок с отвязкой; решение влияет на FK и retention.
7. **Удаление пользователя/email.** Hard delete или soft delete, освобождение email для повторной регистрации, сроки удаления из backup и политика по общим ценовым наблюдениям.
8. **История рецептов LocalStorage.** Текущих данных недостаточно для реконструкции старых текстов рецептов. Принять, что legacy меню привяжутся к версии на момент миграции, либо перед миграцией заморозить архив исходных JSON.
9. **Freshness/качество цен.** Срок актуальности, обработка акций/персональных цен, единица локации (город/филиал), ручная проверка источника и кто отвечает за её проведение.
10. **Торговые точки.** Нужна ли конкретная локация в первом релизе или достаточно city-level pricing; какие данные локаций доступны и разрешены.
11. **Предельные параметры.** Максимум людей, дней, бюджет, импортных строк и продуктов; текущий код ограничивает дни 31, но верхнюю границу людей/бюджета отдельно не задаёт.
12. **Денежная модель Node.js.** Integer kopecks или decimal arithmetic; JSON number для совместимости MVP либо string/kopecks для точности.
13. **Backup/SLO.** Конкретные RPO/RTO, retention, место хранения, цена и владелец restore drill.
14. **Конфликты устройств.** Last-write-wins проще, optimistic conflict показывает пользователю расхождение, merge stock требует отдельной семантики. Для MVP рекомендуется version/ETag и явный конфликт, а не молчаливое перетирание.
15. **Администрирование.** Кто может публиковать продукты/рецепты и подтверждать цены; нужен ли аудит действий, роли и интерфейс модерации на старте.

## 13. Прочитанные файлы и итог

Проверены:

- `data/products.json` — полный файл; 81 продукт, две сети и base units `g`, `ml`, `pcs`.
- `data/recipes.json` — полный файл; 44 рецепта, типы breakfast/lunch/dinner; ссылки ингредиентов ведут на существующие продукты.
- `js/storage.js` — LocalStorage schema v1, настройки, pantry и menu IDs.
- `js/price-importer.js` — валидация/сохранение импорта и применение предложений; подтверждён риск частичного смешивания импортированных и demo-предложений.
- `js/menu-generator.js` — estimate per-person по наименьшей удельной цене и Cartesian combinations.
- `js/product-optimizer.js` — масштабирование ингредиентов на people/servings, вычитание запасов и purchase quantity.
- `js/price-comparator.js` — целые упаковки, checkout/used/leftover costs и tie-break mixed.
- `js/budget-calculator.js` — расчет person-days, budget limit, overspend/remaining.
- `docs/database-architecture.md` — исходный вариант целевой схемы.
- `docs/architecture-audit.md` и `docs/pricing-sources.md` — предыдущие выводы по региону/ценовым источникам.

**Создан:** `docs/architecture-review-v2.md`.  
**Осталось нерешённым:** вопросы из раздела 12, прежде всего identity provider, RLS threat model, частные импорты/удаление, freshness policy, деньги и RPO/RTO.  
**Подтверждение:** в рамках ревизии MVP, каталоги, исходный документ и другие файлы проекта не изменялись. База данных, миграции, зависимости и облачные сервисы не создавались/не подключались.

## 14. Обязательные исправления перед SQL-миграциями

Этот раздел уточняет целевую модель и является обязательным checklist перед написанием DDL. Наличие ссылки на PK в описании таблицы само по себе недостаточно: для любого составного FK PostgreSQL требует PK или UNIQUE constraint на родительских колонках **в том же порядке**. Уникальный индекс с дополнительными колонками или частичный UNIQUE не заменяет требуемую уникальность указанной пары/тройки.

### 14.1. Реестр составных FK и обязательных ключей

Перед миграцией утвердить следующие родительские ключи. Имена в таблице — логическая схема, не созданный SQL.

| Составной FK на дочерней таблице | Обязательный ключ на родителе | Цель/проверяемый инвариант |
|---|---|---|
| `store_offers(package_id, product_id)` | `product_packages UNIQUE (id, product_id)` | Offer использует упаковку именно того же продукта. |
| `price_import_batches(store_location_id, store_id, city_id)` | `store_locations UNIQUE (id, store_id, city_id)` | Указанный филиал принадлежит той же сети и городу batch. `store_location_id IS NULL` означает city-level batch; API отдельно проверяет сетевой и городской контекст. |
| `price_history(batch_id, store_id, city_id)` | `price_import_batches UNIQUE (id, store_id, city_id)` | Наблюдение совпадает с магазином/городом batch. |
| `price_history(store_offer_id, store_id)` | `store_offers UNIQUE (id, store_id)` | Цена относится к offer той же сети. |
| `price_history(store_location_id, store_id, city_id)` | `store_locations UNIQUE (id, store_id, city_id)` | Цена относится к тому же филиалу/сети/городу; NULL локация допускается. |
| `user_price_history(batch_id, owner_user_id, store_id, city_id)` | `price_import_batches UNIQUE (id, owner_user_id, store_id, city_id)` | Приватное наблюдение создано в приватном batch того же пользователя/магазина/города. Для private batch все составляющие обязательны и ненулевые. |
| `user_price_history(store_offer_id, store_id)` | `store_offers UNIQUE (id, store_id)` | Приватная цена принадлежит offer указанной сети. |
| `user_price_history(store_location_id, store_id, city_id)` | `store_locations UNIQUE (id, store_id, city_id)` | Та же проверка филиала для private price. |
| `user_menu_meals(menu_id, user_id)` | `user_menus UNIQUE (id, user_id)` | Строка блюда принадлежит меню того же владельца. |
| `shopping_cart_items(cart_id, user_id)` | `shopping_carts UNIQUE (id, user_id)` | Строка товара принадлежит корзине того же владельца. |
| `cart_scenarios(cart_id, user_id, city_id)` | `shopping_carts UNIQUE (id, user_id, city_id)` | Сценарий принадлежит корзине того же владельца и города. |
| `cart_scenario_items(scenario_id, cart_id, user_id, city_id)` | `cart_scenarios UNIQUE (id, cart_id, user_id, city_id)` | Строка сценария указывает на своего родителя, корзину, пользователя и город. |
| `cart_scenario_items(cart_item_id, cart_id, user_id, product_id)` | `shopping_cart_items UNIQUE (id, cart_id, user_id, product_id)` | Выбранная строка относится к той же корзине/владельцу/продукту. |
| `cart_scenario_items(store_offer_id, store_id, product_id)` | `store_offers UNIQUE (id, store_id, product_id)` | Купленный offer соответствует сети и продукту строки. |
| `cart_scenario_items(price_history_id, store_offer_id, store_id, city_id)` | `price_history UNIQUE (id, store_offer_id, store_id, city_id)` | Публичная цена точно соответствует выбранному offer, сети и городу корзины. |
| `cart_scenario_items(user_price_history_id, user_id, store_offer_id, store_id, city_id)` | `user_price_history UNIQUE (id, owner_user_id, store_offer_id, store_id, city_id)` | Приватная цена не может быть использована другим пользователем или в другой сети/городе. `user_id` здесь обязан совпасть с `owner_user_id`. |

Для моделей с несколькими ценовыми таблицами сначала добавить в целевые таблицы перечисленные UNIQUE constraints, затем создавать дочерние FK. Проверять полное совпадение порядка колонок. Не считать PK `(id)` заменой UNIQUE `(id, user_id)` при ссылке на составную пару.

**Продукт → упаковка → предложение:** `product_packages.product_id → products.id`; `store_offers.product_id → products.id`; кроме того, составной FK `store_offers(package_id, product_id)` гарантирует совпадение продукта и упаковки. Для цены offer, сети и города связать составными FK из таблицы выше. Для package snapshot в истории сохранять quantity/unit/base quantity; снимок должен соответствовать offer на момент наблюдения, проверяется trigger или сервисом, поскольку cross-table CHECK запрещён.

**Batch → location → observation:** у batch должны быть обычные FK на `store_id` и `city_id` и составной FK на филиал. Observation ссылается на тот же batch по batch/store/city, на offer по offer/store и на location по location/store/city. Эти ограничения запрещают смешать цену Пятёрочки с batch Магнита или указать филиал другого города. Для city-level цен `store_location_id` NULL; не применять `MATCH FULL`, если он заставит `store_id/city_id` также быть NULL.

**Меню → рецепт:** composite FK `(menu_id,user_id)` защищает владельца. Версия рецепта — обычный FK на `recipe_versions(id)`. Опубликованность и соответствие `meal_type` нельзя обеспечить обычным FK только на `id`; использовать trigger либо API-транзакцию и независимо тестировать её. Не выдавать это за CHECK.

### 14.2. Обязательные поля и ключи для корзины и приватных цен

В целевой схеме явно объявить как минимум:

- `user_menus UNIQUE (id, user_id)`.
- `shopping_carts UNIQUE (id, user_id)` — обязательно, поскольку на него ссылаются дочерние строки составным FK.
- `shopping_carts UNIQUE (id, user_id, city_id)` — если cart children ссылаются на корзину также по городу.
- `shopping_carts.city_id NOT NULL FK → cities.id` и `pricing_mode CHECK IN ('demo','verified','personal')`; mode фиксируется на snapshot и не меняется задним числом.
- `shopping_cart_items UNIQUE (id, cart_id, user_id, product_id)`.
- `cart_scenarios.city_id NOT NULL`, `UNIQUE (id, cart_id, user_id, city_id)` и FK `(cart_id,user_id,city_id) → shopping_carts(id,user_id,city_id)`.
- `store_offers UNIQUE (id, store_id)`, `UNIQUE (id, store_id, product_id)`.
- `price_import_batches UNIQUE (id, store_id, city_id)` и `UNIQUE (id, owner_user_id, store_id, city_id)`.
- `price_history UNIQUE (id, store_offer_id, store_id, city_id)`.
- `user_price_history UNIQUE (id, owner_user_id, store_offer_id, store_id, city_id)`.

`cart_scenario_items` моделировать с nullable `price_history_id` и `user_price_history_id`, а также `scenario_id`, `cart_id`, `user_id`, `store_offer_id`, `store_id`, `city_id`, `product_id` и `price_kind` (`demo/verified/personal`). Нужны `UNIQUE(id,cart_id,user_id,city_id)` в `cart_scenarios` и FK `(scenario_id,cart_id,user_id,city_id)` из строки scenario; так город строки/цены привязан к городу корзины. CHECK требует ровно одну ссылку на цену для реально покупаемой строки и согласованный вид ссылки: demo/verified — публичная `price_history`, personal — только `user_price_history`. Составные FK проверяют owner и принадлежность. Для `purchase_quantity = 0` обе ссылки могут быть NULL, но package count, checkout и цены строки должны быть нулевыми. При `purchase_quantity > 0` цена обязательна, а количества/упаковка/сеть должны присутствовать. Точное сравнение рассчитанных величин с snapshot выполнять в API и/или constraint trigger; не пытаться включать SELECT к другим таблицам в CHECK.

Условие «приватная цена доступна только владельцу» обеспечивается сразу тремя слоями:

1. `user_price_history.owner_user_id NOT NULL FK app_users(id) ON DELETE CASCADE`.
2. FK строки корзины включает `(user_price_history_id, user_id, store_offer_id, store_id, city_id)` и ссылается на соответствующие UNIQUE поля приватной цены; чужой `user_id` не удовлетворяет FK.
3. API перед созданием корзины фильтрует private price по владельцу из аутентифицированного principal. RLS — дополнительная проверка, не замена этому правилу.

Private import batch должен иметь владельца. Его строки staging и `user_price_history` удаляются каскадно при удалении владельца/batch. `imported_by` для общего/moderated импорта — отдельное audit поле и не становится owner; приватный прайс никогда не превращается в общий вследствие изменения visibility или удаления пользователя. Публикация общего прайса — новая проверенная запись в `price_history` после отдельного решения модератора, с происхождением и разрешением источника.

### 14.3. Сценарии магазинов и mixed basket

`cart_scenarios.scenario_type` ограничить CHECK значениями `pyaterochka`, `magnit`, `mixed`. Для дочерней строки `cart_scenario_items` хранить `store_id` выбранного offer (NULL только когда покупать нечего) и проверить связь с offer через composite FK. `shopping_carts.pricing_mode` закрепить на время расчёта: `demo` разрешает только demo price; `verified` — только свежую общую verified price; `personal` — только private price этого owner. Режимы не смешиваются в одном расчёте; переключение режима создаёт новый snapshot.

Обычный CHECK не может прочитать `cart_scenarios.scenario_type` или `store_offers.store_id`. Поэтому правило:

- для `pyaterochka` каждая покупаемая строка имеет `store_id='pyaterochka'`;
- для `magnit` каждая покупаемая строка имеет `store_id='magnit'`;
- для `mixed` магазин выбирается отдельно в каждой строке;
- строка без покупки не имеет offer/цены/упаковки и не добавляет стоимость.

Freshness публичной verified цены проверяет API при формировании snapshot; trigger может проверить, что `price_kind` соответствует `pricing_mode` и `trust_status`, но «свежесть на момент запроса» — временная политика сервиса. Если verified цена отсутствует/просрочена хотя бы у одной необходимой строки, полный кассовый итог для этого scenario не выдаётся как валидный: вернуть неполный статус и список пропусков либо запретить snapshot — выбрать единый UX до запуска.

Эти cross-row/table проверки реализовать одним из вариантов: (a) constraint trigger на item, читающий header корзины/scenario и проверяющий магазин/price mode; (b) транзакционная операция сервиса, защищённая FK/UNIQUE/CHECK и тестами. Для наиболее критичного сценарного ограничения предпочтителен trigger плюс API validation. Не добавлять сеть в CHECK-подзапрос — PostgreSQL CHECK не предназначен для межтабличных запросов.

Алгоритм mixed должен быть детерминированным: минимум checkout per product, при равном чеке — минимум leftover cost, далее стабильный tie-break (например, нормализованный `store_id`, затем `store_offer_id`). Вычислять все три сценария на одном наборе выбранных цен. Пересчитать заголовочные totals суммой item totals в одной транзакции; либо не хранить дубль, либо защищать его deferred constraint trigger. Порядок цен/offer нельзя зависеть от случайного порядка запроса.

### 14.4. CASCADE / RESTRICT / SET NULL и удаление

Утвердить следующую семантику до миграций:

| Событие | FK-поведение |
|---|---|
| Удаление `app_users` | Каскадно удаляет `auth_identities`, `user_settings`, `user_stock`, `user_menus`, `shopping_carts`, private batches/rows/history и private audit details согласно политике. Общий каталог, общие цены и рецепты не каскадируют от пользователя. |
| Удаление меню пользователем | Удаляет `user_menu_meals` (`ON DELETE CASCADE`), но сохраняет корзину-снимок: `shopping_carts.source_menu_id` — одиночный nullable FK `ON DELETE SET NULL`, а не composite `SET NULL`, который может обнулить обязательный `user_id`. |
| Удаление корзины пользователем | Каскадно удаляет `shopping_cart_items`, `cart_scenarios`, `cart_scenario_items`. Нет FK от строки сценария, который мешает удалению корзины. |
| Удаление продукта/упаковки/offer | `RESTRICT`, если на них ссылаются рецепты, меню, batches/history/cart snapshots; для скрытия — `is_active=false`, не физическое удаление. |
| Удаление опубликованной версии/истории цены | `RESTRICT`; исправление/устаревание не переписывает факты, а создаёт новую версию/наблюдение. |
| Удаление `price_import_batches` | Для private batch — каскад на staging/private history; для shared batch — RESTRICT после commit, чтобы не потерять происхождение опубликованной истории. |
| Deletion job | Не должен блокировать каскады FK. Может иметь nullable `user_id ON DELETE SET NULL`, но после удаления сохраняет только минимальные технические поля и не хранит email, токены или исходное содержимое аккаунта. |

Аккаунт удаляется как идемпотентный workflow: заблокировать пользователя (`deletion_pending`), отозвать внешнюю identity/session, удалить принадлежащие строки транзакционно/повторяемыми шагами, сохранить минимальный deletion marker для применения к восстановленным backup и подтвердить завершение только после проверок. Если внешний provider недоступен, задача остаётся pending/failed и явно сообщается; не показывать success. Backup очищается по сроку ротации, а восстановление обязано применить deletion markers до открытия сервиса.

### 14.5. Разрешённые операции runtime-ролей

Ниже `api_runtime` означает пользовательские API-запросы, `api_worker` — ограниченный worker того же модульного монолита (импорт, удаление, cleanup), `catalog_admin`/`price_moderator` — отдельные контролируемые операции публикации. Это не выбор identity provider/хостинга. Все пользовательские `SELECT/INSERT/UPDATE/DELETE` ограничены principal из проверенного токена; owner нельзя брать из тела запроса.

`S` = SELECT, `I` = INSERT, `U` = UPDATE, `D` = DELETE. `—` = нет grant runtime-роли. Пометки «свой»/«контролируемый» — API guard; RLS может дублировать часть этих ограничений. Административные изменения общих данных не входят в grants обычной runtime роли.

| Таблица | `api_runtime` | `api_worker` / отдельная роль |
|---|---|---|
| `cities` | S активных | Каталог-администратор: I/U; D нет, деактивация вместо удаления |
| `stores` | S активных | Каталог-администратор: I/U; D нет |
| `store_locations` | S активных | Каталог-администратор: I/U; D только если нет ссылок, иначе деактивация |
| `products` | S активных | Каталог-администратор: I/U; D нет |
| `product_packages` | S активных | Каталог-администратор: I/U; D нет при наличии ссылок |
| `store_offers` | S активных | Каталог-администратор: I/U; D нет при наличии истории |
| `price_sources` | S разрешённых метаданных | Price moderator: I/U; D нет при наличии ссылок |
| `price_import_batches` | S только своего private batch/разрешённого статуса | I свой batch; U статус/счётчики контролируемо; D только worker cleanup private rejected/expired или account deletion |
| `price_import_rows` | S только строк своего batch | I в staging своего batch; U только staging status/error fields; D только worker cleanup до commit |
| `price_history` | S demo только в demo-mode; S verified, свежих и разрешённых общих цен | I только publisher/moderator; U/D нет |
| `user_price_history` | S/I/D только своё; U нет (append-only) | Worker D каскадно при удалении владельца; не может менять owner |
| `price_review_events` (если включена) | — | I только moderator; S только authorized moderator/auditor; U/D нет |
| `recipes` | S активных identity | Catalog admin I/U; D нет при версиях |
| `recipe_versions` | S только опубликованных | Catalog editor I draft; publisher U draft→published по workflow; published U/D нет |
| `recipe_ingredients` | S для опубликованных редакций | Catalog editor I/U/D draft; published DML нет |
| `recipe_steps` | S для опубликованных редакций | Catalog editor I/U/D draft; published DML нет |
| `app_users` | S/U только профильные поля своего аккаунта; I только provisioning после подтверждения | Auth handler I; deletion worker U status / удаление по workflow |
| `auth_identities` | S только серверной auth/account операции; пользовательский raw subject не выдавать | Auth handler I/U для доверенной identity link; D deletion worker; обычному endpoint D нет |
| `email_verification_events` (если включена) | — | I только проверенный webhook; S ограниченному auditor; U/D нет (ретенция через отдельный cleanup) |
| `account_deletion_jobs` | I запрос на удаление, S только статус своей заявки | Worker U status/retry; D нет до утверждённого retention cleanup |
| `user_settings` | S/I/U только своё; D только workflow удаления/сброса по API | Worker управляет только через удаление аккаунта |
| `user_stock` | S/I/U/D только своё; atomic upsert + version check | Worker D через account deletion |
| `user_menus` | S/I/U/D только своё; изменение с optimistic version | Worker D через account deletion |
| `user_menu_meals` | S/I/U/D только через своё меню; замена блюда транзакционно | Worker D каскадно с меню/аккаунтом |
| `shopping_carts` | S/I/D только своё; U запрет для зафиксированного снимка (новый расчёт создаёт новую корзину) | Worker D через account deletion; изменение snapshot запрещено |
| `shopping_cart_items` | S/I только в момент расчёта своей корзины; U запрет; D только через удаление корзины | Worker cascade |
| `cart_scenarios` | S/I только в момент расчёта своей корзины; U запрет | Worker cascade |
| `cart_scenario_items` | S/I только в момент расчёта своей корзины; U запрет | Worker cascade |

Для обычного `api_runtime` по умолчанию отозвать не перечисленные DML grants. Для общих таблиц runtime не получает UPDATE/DELETE; seed и публикация идут отдельными ролями/процедурами. Если MVP требует редактор каталога внутри того же Node deployment, использовать отдельный guarded admin service/DB role, не расширять все grants пользовательскому пулу. RLS policies должны согласовываться с этой матрицей, а не случайно открывать больше.

### 14.6. Где обеспечивается каждый инвариант

| Механизм | Применять для |
|---|---|
| `CHECK` | `price > 0`; `quantity > 0`; enum-значения единиц/статусов/meal_type/scenario_type; `days BETWEEN 1 AND 31`; bounds координат; неотрицательные totals; ровно одна public/private price reference; пары `package_count=0` и nullable price/offer; обычная арифметика колонок одной строки. CHECK не должен содержать SELECT или обращаться к другой таблице. |
| `UNIQUE` / PK | Все приведённые составные родительские ключи; email normalized; provider `(issuer,subject)`; recipe `(recipe_id,version_number)`; строки `(menu_id,day,meal_type)`; `(cart_id,scenario_type)`; `(batch_id,row_number)`; idempotency key в согласованной scope. Для idempotency использовать корректный partial/NULL handling, не полагаться на неуникальное nullable поле. |
| FK | Принадлежность строк владельцу через composite key; product-package-offer chain; одинаковые store/city/location для batch и prices; выбранный price row к offer; menu/cart children к родителю; catalog references. При составных FK сверять порядок колонок с UNIQUE. |
| Trigger / constraint trigger | Неподвижность published recipe и committed price snapshot; draft completeness при publish; meal_type/version/day_count согласованность; cart scenario store rule; cross-table snapshot consistency/totals при deferred verification, если требуется DB-enforcement. Триггер узкий, детерминированный, тестируемый и не заменяет owner checks. |
| Сервис Node API | Проверка JWT/пользователя; публичная регистрация только после подтверждения; freshness policy и demo-mode; размер входа; единичная конверсия; сценарное построение и точная денежная математика; import parsing/content; запрет подмены owner; доверенность источника; транзакционный deletion workflow; формат JSON. |
| Ролевые grants / RLS | Дополнительное ограничение доступа при ошибке запроса; запрет DML runtime к общему каталогу; изоляция при доверенном контексте. Custom GUC не защищает от arbitrary SQL той же DB-role; threat model должен это учитывать. |

Если сумма хедера дублирует сумму строк, `CHECK` между таблицами неприменим. Использовать сервисную транзакцию плюс отложенную сверку/constraint trigger или не хранить дублирующие totals. Не использовать materialized/current-price flags, которые могут стать несогласованными после вставки новой истории, без транзакционной схемы обновления.

### 14.7. Точные деньги и JSON

1. В PostgreSQL хранить суммы в `numeric(12,2)` и RUB; price и package price строго > 0, totals неотрицательны. Не использовать `real`, `double precision` или тип `money`.
2. Node PostgreSQL driver отдаёт `numeric` как decimal string; оставить это точным. Не преобразовывать сумму в JS `Number` для умножений/сравнений.
3. В бизнес-логике представлять рубли как integer kopecks (`BigInt`) либо использовать проверенную decimal arithmetic библиотеку после отдельного выбора зависимости. Для MVP без установки dependency предпочтительно integer kopecks для денежных сумм; параметры `numeric` передавать в SQL десятичной строкой.
4. Пакетная стоимость: `package_count × package_price_kopecks`. Цена использованного количества вычисляется рационально из точных нормализованных количеств, затем округляется до копейки правилом **round half up для неотрицательных сумм**; `leftover_cost = checkout - used_cost`, чтобы сумма строк всегда сходилась. Если остаток/использованная стоимость округлением выходит за чек, операция отклоняется либо ограничивается утверждённым правилом, не исправляется молча.
5. Размеры quantities переводить в целые milli-base-units при точности до 3 знаков. Умножения/деления выполняются точно целыми числами и явно заданным округлением; нельзя использовать плотность для g↔ml. Установить верхние границы, чтобы BigInt/NUMERIC не переполнялись.
6. API принимает money как canonical decimal string, например `"329.00"` — регулярная форма с максимум двумя знаками дробной части и без разделителей/экспоненты. Если для обратной совместимости принимается JSON number, сначала проверить безопасный диапазон и точное представление, но рекомендуемый контракт — decimal string.
7. API возвращает деньги тоже decimal strings: `{"checkoutTotal":"329.00","usedCost":"146.22","leftoverCost":"182.78","currency":"RUB"}`. Не сериализовать `BigInt` напрямую (JSON.stringify его не поддерживает); конвертировать в форматированную строку на HTTP boundary. Клиент отображает локализованную строку, не использует её как точный источник новых расчётов.
8. Денежные тесты обязаны покрывать половину копейки, большие допустимые значения, сумму пакетов, used+leftover=checkout, totals сценария и round-trip DB string → API JSON → DB.

### 14.8. Проверки перед миграцией на чистой PostgreSQL

Создать позже автоматический integration suite, который поднимается на пустой PostgreSQL после применения всех миграций. Сейчас тестовая БД и SQL-файлы не создавались. Тестировать реальный DDL/roles, а не имитацию FK в unit-test.

**Проверка составных FK и связей**

1. Валидная цепочка product → package → offer создаётся; package другого product в offer отклоняется.
2. Дубликат каждого составного referenced key невозможен; применение каждой migration падает, если FK указывает на отсутствующий/неподходящий UNIQUE.
3. Offer другого store, package другого product и product строки корзины не совпадают — INSERT отклоняется.
4. Batch с филиалом другого store или city отклоняется; city-level batch без location проходит.
5. Price history с batch другого города/магазина, offer другой сети или location чужого города отклоняется.
6. Private batch без owner, private row с batch другого owner и повторный idempotency key в том же scope отклоняются.
7. Menu meal с `user_id` не владельца menu отклоняется; cart item/scenario с `user_id` не владельца cart отклоняется.
8. Cart item с неверным продуктом в offer или price history не для offer/city cart отклоняется.
9. Private price пользователя A не может быть вставлена в scenario/cart пользователя B: составной FK отклоняет insert. Проверить и попытку подменить `user_id` в API.
10. В сценарии pyaterochka строка Magnit (и наоборот) отклоняется; mixed допускает оба магазина, но tie-break даёт одинаковый результат при разном порядке входных rows.
11. Указанная версия рецепта `draft`/не того `meal_type`, либо день больше `user_menus.days` не может быть сохранена; published recipe child rows не редактируются/удаляются.

**CHECK/UNIQUE/транзакции**

12. Отрицательная/нулевая цена, количество, упаковка; неизвестная единица/enum; неправильная валюта и недопустимые границы отклоняются.
13. Ровно одна из public/private price references обязательна для покупки; обе отсутствуют/обе заданы вместе отклоняются. Для zero purchase нет offer, package count и charge.
14. При `package_count > 0` строковые checkout/used/leftover удовлетворяют точным формулам; header totals соответствуют сумме строк в атомарной операции.
15. Ошибка на любой строке all-or-nothing batch откатывает публикацию всего batch; повторный idempotency key возвращает прежний результат без дубликата истории.
16. Stale verified price не выдаётся как текущая; demo price недоступна без demo-mode; отсутствие свежей цены даёт явное `price_unavailable`, не fallback.
17. Round-trip сумм с `"0.10"`, `"0.05"` и tie cases подтверждает точные копейки, округление half-up и денежную сериализацию строкой без экспоненты.

**Удаление, grants и изоляция**

18. Удаление меню удаляет meals, но сохраняет cart snapshot и ставит `source_menu_id=NULL`; удаление cart удаляет его items/scenarios/lines.
19. Удаление пользователя удаляет settings, stock, menus, carts и private prices/batches; shared products/history не меняются; deletion job остаётся обезличенным и retry-safe.
20. `RESTRICT` не даёт удалить используемый продукт, package, offer, published recipe version или shared batch; деактивация при этом проходит.
21. Восстановление backup плюс deletion tombstones не делает удалённый аккаунт активным.
22. Runtime role не может UPDATE/DELETE shared catalog/history, менять published recipe, делать DDL или читать чужой user row. Отдельно проверяются grants и RLS.
23. Без transaction-local user context RLS закрывает доступ. На pooled connection запрос следующего пользователя не наследует context предыдущего; проверки завершаются и при rollback/exception.
24. Два параллельных обновления stock/settings с одинаковым `row_version`: только одно проходит, второе получает конфликт без lost update.

**Чистая схема и миграции**

25. На пустой PostgreSQL миграции применяются строго в dependency order; нет циклического FK/dependency, отсутствующего UNIQUE referenced key или зависимости на несуществующую роль.
26. Повторный запуск миграционного runner не применяет migration дважды; checksum drift обнаруживается; seed повторяем и сохраняет ожидаемые 81 product/44 recipe без дублей.
27. Для каждого FK есть индекс на referencing колонках либо документированное основание его отсутствия; `EXPLAIN` покрывает запрос текущей цены и пользовательского каталога на тестовом наборе.
28. После rollback тестовой транзакции не остаётся опубликованной части импорта или корзины.

Этот раздел задаёт требования и тестовые случаи для будущей реализации. Он не означает, что PostgreSQL, SQL-миграции, тесты или runtime-права уже созданы/запущены.
