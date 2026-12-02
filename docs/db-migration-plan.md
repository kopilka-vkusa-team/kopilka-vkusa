# План подготовки к первым SQL-миграциям

**Проект:** «Копилка вкуса»  
**Статус:** дополнен результатами локального bootstrap, подтверждёнными владельцем проекта. В рамках текущего обновления PostgreSQL повторно не подключался; application migrations и seed не применялись.  
**Дата:** 30 ноября 2026 года.

## 1. Краткое заключение

Логический порядок миграций в последнем документе `docs/architecture-review-v2.md` в целом соответствует зависимостям модели: справочники и каталог создаются до рецептов; пользователи — до принадлежащих им меню, запасов и пользовательских импортов; цены — после каталоговых offers; корзины — после цен, меню и товаров; grants/RLS/триггеры можно завершать после таблиц, на которые они ссылаются.

По результатам локального bootstrap, подтверждённым владельцем: PostgreSQL **18.7** на `localhost:5432`; создана тестовая БД `kopilka_vkusa_test` с database owner `postgres`; schema `kopilka` принадлежит `kopilka_owner`. Созданы роли `kopilka_owner`, `kopilka_migrator`, `api_runtime`, `api_worker`, `catalog_moderator`. `kopilka_migrator` — LOGIN, NOINHERIT и без административных прав; его membership в owner имеет `INHERIT FALSE`, `SET TRUE`, `ADMIN FALSE`. Реальные подключение migrator и успешный `SET ROLE` проверены владельцем. Группам API выданы `CONNECT` на БД и `USAGE` на schema; `PUBLIC` лишён `CONNECT` к этой БД и `USAGE` к schema. Владелец сообщил, что проверки привилегий дали ожидаемые результаты. **Целевая локальная major-версия для тестов — PostgreSQL 18.** Ассистент не подключался повторно.

Bootstrap отделён от migration ledger и уже выполнен, согласно подтверждению владельца. При этом API-группы пока не имеют табличных DML-привилегий, отдельные service LOGIN-роли не созданы. В тестовой БД ещё нет прикладных таблиц, migration ledger и seed-данных. Демонстрационные цены хранятся в проекте схемы отдельно от verified history; реальные verified-наблюдения требуют `city_id` и `observed_at`.

Проверены `docs/database-architecture.md`, `docs/architecture-review-v2.md`, `docs/architecture-audit.md`, `docs/pricing-sources.md` и наличие прочих Markdown-документов в `docs/`. Других документов или готовых SQL-миграций по найденным именам нет. Текущий план не требует выбрать провайдера/identity provider и не создаёт инфраструктуру.

## 2. Зависимости таблиц

```text
roles / migration ledger (deployment precondition)
│
├─ cities ───────────────┐
├─ stores ──┐            ├─ store_locations
│           └────────────┼─ store_offers
└─ products ─ product_packages ─┘
       ├─ recipe_ingredients
       ├─ user_stock
       └─ shopping_cart_items

recipes ─ recipe_versions ─ recipe_steps
                     ├───── recipe_ingredients
                     └───── user_menu_meals

app_users ─ auth_identities
    ├────── user_settings
    ├────── user_stock
    ├────── user_menus ─ user_menu_meals
    ├────── private price_import_batches ─ price_import_rows
    │                                  └─ user_price_history
    ├────── shopping_carts ─ cart_items
    │                   └── cart_scenarios ─ cart_scenario_items
    └────── account_deletion_jobs

price_sources ─ price_import_batches ─ price_import_rows
                                         ├─ price_history (shared/demo)
                                         └─ user_price_history (private)

catalog + users + menus + price snapshots ─ shopping carts/scenarios
all tables ─ grants / RLS / cross-table triggers
```

Схема иллюстрирует зависимости, а не DDL. PK/UNIQUE, нужные для составных FK, должны быть созданы до самих FK. Требования из раздела 14 `architecture-review-v2.md` — часть графа, а не последующая «необязательная оптимизация».

## 3. Единый порядок миграций

Ниже — единая нумерация для реализации, основанная на графе из `architecture-review-v2.md`. Bootstrap ролей и базовых привилегий не является обычной SQL-миграцией и не получает номер в migration ledger. Он уже выполнен в `kopilka_vkusa_test`, согласно результатам владельца. API-группы пока имеют только `CONNECT`/`USAGE`, без табличных DML; согласованные table/function grants и RLS оформляются позднее, после создания таблиц, в заключительном security migration. Пароли и окружение-специфичные секреты в прикладные migrations не включать.

| Порядок | Идентификатор / область | Таблицы и операции | Зависимости и замечания |
|---|---|---|---|
| 1 — `0001_geography_stores` | География и сети | DDL-only: `cities`, `stores`, `store_locations`, их ключи и ограничения; без seed-строк. | Справочные строки Москвы и сетей загружает `0009_seed_demo_catalog`. Не создавать фиктивные филиалы. Bootstrap/роли подготавливаются отдельно. |
| 2 — `0002_products_packages_offers` | Каталог и упаковки | `products`, `product_packages`, `store_offers`; все родительские UNIQUE и FK между продуктом, упаковкой и предложением. | Требует `cities/stores` по зависимостям. Не хранить цену в `products` или `store_offers`. |
| 3 — `0003_recipes_versions` | Рецепты и версии | `recipes`, `recipe_versions`, `recipe_ingredients`, `recipe_steps`; ключи, ограничения единиц и защита published-версий. | Требует `products`. Исправление опубликованной версии — новой редакцией. |
| 4 — `0004_app_users` | Идентификаторы приложения | `app_users`; необязательные auth-related таблицы включать только после утверждения контракта идентификации. | Таблица не хранит пароли. Внешний provider не выбран. |
| 5 — `0005_user_planning` | Пользовательское планирование | `user_settings`, `user_stock`, `user_menus`, `user_menu_meals`; ownership keys и FK на recipe version. | Требует users, cities, products и recipe versions. |
| 6 — `0006_pricing` | Импорт и цена | `price_sources`, `price_import_batches`, `price_import_rows`, verified `price_history`, `user_price_history`, demo-набор и его строки. | Требует stores/cities/offers/users. Shared/verified, private и demo данные разделены. |
| 7 — `0007_carts` | Корзина и сценарии | `shopping_carts`, `shopping_cart_items`, `cart_scenarios`, `cart_scenario_items`; обязательные composite UNIQUE/FK из раздела 14 review-v2 и отдельная ссылка строки на demo price set item. | Требует users, products, меню и всех трёх ценовых моделей. Создавать целевые UNIQUE перед дочерними FK; строка сценария должна ссылаться ровно на один из demo/shared verified/private price records. |
| 8 — `0008_integrity_security` | Целостность и grants | Триггеры, дополнительные индексы/ограничения, grants приложения и RLS при утверждённой модели доступа. | После всех таблиц. DB roles созданы bootstrap-операцией. Не использовать межтабличный CHECK; RLS с custom GUC — дополнительная защита. |
| 9 — `0009_seed_demo_catalog` | Начальный справочник и demonstration catalog | Идемпотентно создаёт справочную запись города Москвы, сети `pyaterochka` и `magnit`, 81 продукт, упаковки и соответствующие store offers из исходных JSON, 44 рецепта с опубликованными версиями 1, ingredients/steps и demo price set/items. | После таблиц и integrity constraints. Demo цены остаются без city/location/observed_at; Москва — справочник, но не географическое утверждение о demo prices. Не загружать пользователей и verified prices. |

Этот порядок заменяет только прежнюю нумерацию в двух ранних документах: их список зависимостей остаётся полезным, но `0001_roles_schema` исключён из обычных SQL-миграций, а единые имена `0001`–`0009` для дальнейшей реализации приведены выше.

### Гарантии `0009_seed_demo_catalog`

- Миграция фиксируется в ledger как `0009_seed_demo_catalog` и выполняется в транзакции. Уже применённая версия пропускается; несовпадение checksum файла с ledger считается ошибкой и требует отдельного решения, а не повторного перезаписывания каталога.
- Используются стабильные каталожные ID из JSON (`product.id`, `recipe.id`, `store.id`) и уникальные бизнес-ключи для города, demo set, упаковок и offers. Повторяемые вставки защищены PK/UNIQUE; `ON CONFLICT` допускается только при точном сравнении ожидаемых immutable значений. Seed не должен молча менять опубликованные рецепты/цены или чужие строки.
- Москва создаётся только в `cities` как справочная запись; магазины — `pyaterochka` и `magnit`. Реальных адресов торговых точек seed не создаёт.
- `0001_geography_stores` создаёт только DDL. Москва и сети не должны также вставляться в `0001`; единственный seed этих строк — `0009_seed_demo_catalog`.
- Seed создаёт ровно 81 запись общего каталога продуктов и 44 recipe identity с published version 1, сохраняет все ID, meal types, servings, prep time, шаги и ингредиенты. Offers преобразуются в `store_offers` и `product_packages`; demo-значения — только в `demo_price_sets`/`demo_price_set_items`, без city/location/observed_at.
- Проверка результата сравнивает не только `COUNT(*)`, но и множества product IDs / recipe IDs с исходными JSON или зафиксированным manifest; дополнительно проверяет уникальность ID, отсутствие неизвестных ingredient product IDs, допустимость единиц, наличие нужных offer/store mappings, соответствие offer/package/product и ожидаемое количество demo price rows. Сверка checksum/manifest выполняется до commit.
- Ошибка любого count, набора ID, FK, единицы или суммы demo seed должна откатить весь seed. В отдельном окружении повторный запуск после успешного commit не создаёт дубликатов и не изменяет ранее опубликованные данные.

## 4. Справочники и демонстрационные данные

### Справочные данные

- `cities`: запись Москвы со стабильным slug, страной `RU`, timezone `Europe/Moscow`; добавление города не требует DDL.
- `stores`: существующие стабильные ID `pyaterochka` и `magnit`. Ограничение на две сети не кодировать в структуре таблиц.
- `store_locations`: создавать только для известных и подтверждённых точек. В JSON MVP адресов и филиалов нет, поэтому initial seed может не иметь ни одной реальной локации.
- Единицы `g`, `kg`, `ml`, `l`, `pcs`; `products.base_unit` в каталоге использует `g`, `ml`, `pcs`. Meal types: `breakfast`, `lunch`, `dinner`. Валюта первой версии — `RUB`. Это ограниченные коды/CHECK, а не обязательно отдельные справочные таблицы.
- Статусы импортов, версий рецептов, доверия цены и типов корзин — фиксированный перечень, согласованный в целевой схеме.

### Демонстрационный seed

1. `data/products.json`: перенести 81 продукт с исходными строковыми ID; каждому продукту перенести базовую единицу. Из каждого offer создать подходящую запись упаковки и соответствующий store offer. Совпадающие упаковки одного продукта можно переиспользовать.
2. В JSON магазинские предложения содержат демонстрационные цены. Для них завести источник `demo` с понятной подписью и `trust_status=demo`. Не копировать эти числа в `products` или маркировать как verified.
3. `data/recipes.json`: перенести 44 рецепта, сохранить строковые ID, названия, meal type, servings, prep time, порядок ингредиентов и шагов. Создать published version 1 только после успешной проверки всех зависимостей и единиц.
4. Не добавлять демонстрационных пользователей, email, запасов или меню в общие seed-данные. User data переносится только по отдельному подтверждённому сценарию от владельца LocalStorage.
5. Импортированные в браузере прайсы не являются подтверждённым источником: `sourceName`, `region`, `capturedAt` — это пользовательский ввод, а не доказательство разрешённости, региона или актуальности.
6. Не изобретать историю цен: MVP не хранит предыдущие версии прайса. Прошлые даты и цены неизвестны.

### Предлагаемая схема demo и verified цен

- `demo_price_sets`: отдельный демонстрационный набор, например `id uuid`, `set_key`, `label`, `currency='RUB'`, `created_at`, `is_active`. В нём нет `city_id`, store location или observed_at.
- `demo_price_set_items`: `set_id FK`, `store_offer_id FK`, цена `numeric(12,2)`, снимок упаковки; PK/UNIQUE `(set_id,store_offer_id)`. Эти записи синтетические и доступны только при `pricing_mode='demo'`.
- `price_history` предназначена для реальных verified-наблюдений: `city_id NOT NULL FK`, `observed_at timestamptz NOT NULL`, `store_offer_id FK`, `source_id FK`, `price`, package snapshot, `ingested_at`, provenance/status. Если известен только город, `store_location_id` может быть NULL; город и дата наблюдения всё равно обязательны.
- `user_price_history` остаётся отдельной приватной историей пользователя и требует owner; такая запись не попадает в общий verified history автоматически.

В корзинном snapshot добавить nullable `demo_price_set_item_id` и соответствующий FK, а правило «ровно один источник цены на покупаемую строку» расширить до трёх взаимоисключающих ссылок: demo item, shared verified price или private user price. У demo-строки дополнительно проверить, что cart имеет `pricing_mode='demo'`; у verified — `pricing_mode='verified'` и свежесть; у private — `pricing_mode='personal'` и совпадающего владельца. Текущий `architecture-review-v2.md` описывает ссылки для shared/private, поэтому это точечное изменение модели необходимо согласовать в документации перед DDL; в рамках текущей задачи другие документы не редактируются.

Такое разделение исключает фиктивную привязку демонстрационной цены к Москве или филиалу и позволяет реальным ценам требовать город и время наблюдения на уровне NOT NULL. Demo набор использует offer как сценарную привязку к сети и товару, но не заявляет, что эта цена действительно доступна в конкретном регионе/магазине. Если в будущем потребуется demo по городам, это будет отдельное продуктово-схемное решение.

### Целостность `cart_scenario_items`

Для создания строки сценария должны быть зафиксированы `scenario_id`, `cart_id`, `user_id`, `city_id`, `cart_item_id`, `product_id`, `store_id`, `store_offer_id`, `package_id_snapshot`, package quantity/unit snapshots, `price_kind` и три nullable source references: `demo_price_set_item_id`, `price_history_id`, `user_price_history_id`.

| Гарантия | Механизм |
|---|---|
| Для покупаемой строки выбран ровно один источник цены; для строки с нулевой покупкой источник не выбран. | `CHECK` по колонкам этой же строки: ровно одна из трёх price references заполнена при `purchase_quantity > 0`; все три NULL и package count/amounts равны нулю при `purchase_quantity = 0`. Дополнительный `CHECK` согласует `price_kind` с заполненной ссылкой: `demo`, `verified` или `personal`. Не делать межтабличный запрос в CHECK. |
| Режим корзины совпадает с видом источника: `demo` → demo item, `verified` → только shared verified observation, `personal` → только private price. | Trigger на добавление/изменение scenario item проверяет `shopping_carts.pricing_mode` и тип/статус выбранной price row; API повторяет проверку в транзакции. `pricing_mode` корзины неизменяем после фиксации строк. Свежесть verified проверяет API по принятой freshness policy; `observed_at` в verified таблице `NOT NULL`. |
| Private price принадлежит владельцу корзины. | FK строки сценария `(user_price_history_id,user_id,store_offer_id,store_id,city_id)` → `user_price_history(id,owner_user_id,store_offer_id,store_id,city_id)`; в parent требуется соответствующий `UNIQUE` с тем же порядком колонок. Дополнительные FK связывают scenario/cart/item с тем же `user_id`. API берёт owner только из проверенного principal, не из request body. |
| Выбранный offer, продукт и упаковка — одна цепочка. | `store_offers UNIQUE(id,store_id,product_id,package_id)`; FK строки `(store_offer_id,store_id,product_id,package_id_snapshot)` на эти точные колонки; offer сам имеет FK `(package_id,product_id)` → `product_packages(id,product_id)`. Для каждой ссылки должен существовать UNIQUE/PK с точно теми же колонками и порядком. |
| Product/package quantity-unit snapshots соответствуют offer на момент расчёта. | `product_id` и `package_id_snapshot` проверяются composite FK. Для package quantity/unit snapshot нужен trigger, который при вставке сравнивает значения с неизменяемой `product_packages` записью; изменение состава упаковки создаёт новую package/offer запись. API перед записью делает такую же проверку. `product_name_snapshot` проверяется при создании, затем сохраняется как исторический текст и не переписывается при переименовании каталога. |
| Сценарий «Пятёрочка» содержит только offers Пятёрочки, сценарий «Магнит» — только offers Магнита; mixed может выбирать сеть отдельно для каждой строки. | Trigger сверяет `cart_scenarios.scenario_type` с `store_id` через таблицы сценариев/offers; API строит сценарии по тем же правилам. В mixed API выбирает offer по минимальной сумме покупки, а при равенстве — по меньшей стоимости остатков. CHECK может ограничить поле enum, но не читать родительскую таблицу. |
| Количество строк и суммы snapshot внутренне согласованы. | `CHECK` ограничивает неотрицательные количества/суммы и формат одной строки. API в одной транзакции выбирает цену, рассчитывает упаковки, кассу, использованную стоимость и остатки, затем сверяет totals. Если требуется DB-гарантия суммы header со строками — deferred constraint trigger; не использовать cross-table CHECK. `UNIQUE(scenario_id,cart_item_id)` исключает повтор товара в одном scenario. |

`demo_price_set_items` должен иметь ключ `UNIQUE(id,store_offer_id)` для точной составной FK из cart line; `price_history` — `UNIQUE(id,store_offer_id,store_id,city_id)`; `user_price_history` — `UNIQUE(id,owner_user_id,store_offer_id,store_id,city_id)`. Для parent ownership также нужны `shopping_carts UNIQUE(id,user_id,city_id)`, `cart_scenarios UNIQUE(id,cart_id,user_id,city_id)` и `shopping_cart_items UNIQUE(id,cart_id,user_id,product_id)`. Эти ключи и FK входят в DDL-план будущих миграций, но здесь не создаются.

## 5. Проверки перед первой миграцией

### Схема и зависимости

- [x] Локальная target major-версия зафиксирована: PostgreSQL 18; фактически проверенная Windows-служба и клиент — 18.7. Результат connection check: `localhost:5432`, database `postgres`, role `postgres`; `server_encoding=UTF8`. При выборе будущего host provider отдельно подтвердить PostgreSQL 18 availability/совместимость.
- [x] В этом плане установлен единый migration naming/ordering; граф таблиц разложен по зависимостям. Нумерация раннего `architecture-review-v2.md` остаётся исторической и перед реализацией должна считаться заменённой нумерацией этого плана.
- [ ] Для каждого composite FK существует родительский PK/UNIQUE с теми же колонками и порядком; обязательные UNIQUE из раздела 14 `architecture-review-v2.md` перечислены до FK.
- [ ] Проведена сверка DELETE behavior: пользовательские данные каскадируют по владельцу; удаление меню оставляет независимый cart snapshot через nullable `source_menu_id ON DELETE SET NULL`; shared catalog/history защищены RESTRICT.
- [x] Базовый bootstrap выполнен по подтверждению владельца: роли созданы; `kopilka_migrator` LOGIN/NOINHERIT, без admin attributes, membership `kopilka_owner` с INHERIT FALSE/SET TRUE/ADMIN FALSE; мигратор подключался и успешно выполнял SET ROLE.
- [ ] Утвердить точные табличные `SELECT/INSERT/UPDATE/DELETE` grants для `api_runtime`, `api_worker` и `catalog_moderator`; пока API-группам выданы только CONNECT/USAGE, service LOGIN roles отсутствуют.
- [ ] Решено, являются ли RLS policies дополнительной защитой с transaction-local context или требуется другая DB authorization model. Проверен риск connection-pool leakage.
- [x] Утверждены владельцем пределы планирования: максимум 10 человек, 31 день, 100 000 RUB бюджета на человека в день; предел импорта — 5 000 строк.
- [x] Зафиксированы денежная точность и способ API-вычислений для бюджета: `numeric(12,2)` в PostgreSQL, точные integer kopecks на сервере (`BigInt`), без JS `Number` в расчётах; money JSON — decimal string.
- [ ] До pricing/cart DDL определить верхние границы цены упаковки, количества упаковок и общего чека. Лимит бюджета не является автоматическим лимитом кассовой суммы: упаковочное округление может привести к чеку выше бюджета.
- [ ] Demo / verified / personal pricing modes разделены на уровне API и БД; определено, как demo записывается без ложной географии.
- [ ] Для verified prices утверждена freshness policy; observed_at обязателен и отсутствие свежей цены не вызывает fallback.

### Утверждённые лимиты и денежная точность

| Данные | Принятый предел | PostgreSQL-ограничение для хранимых значений | Обязательная проверка API |
|---|---:|---|---|
| `user_settings.people`, `user_menus.people`, cart people snapshot | 1–10 | `CHECK (people BETWEEN 1 AND 10)` | Проверить диапазон до генерации меню/агрегации ингредиентов и до записи snapshot. |
| `user_settings.days`, `user_menus.days`, cart days snapshot | 1–31 | `CHECK (days BETWEEN 1 AND 31)` | Проверить до генерации меню, масштабирования рецептов и расчёта корзины. |
| `daily_budget_per_person` в settings/menu | >0 и ≤100 000 RUB | `CHECK (daily_budget_per_person > 0 AND daily_budget_per_person <= 100000.00)`; `people`/`days` checks; допустим также same-row `CHECK (daily_budget_per_person * people * days <= 31000000.00)` для сохранённого menu plan. Колонка бюджета — `numeric(12,2)`. | Проверить тип/точность и диапазон до расчётов, отклонять NaN/Infinity, отрицательное, нулевое и значение выше лимита. |
| Один import batch | 1–5 000 входных строк | `rows_total BETWEEN 0 AND 5000`; `row_number BETWEEN 1 AND 5000` и `UNIQUE(batch_id,row_number)`; счётчики accepted/rejected ограничить 0–5 000 и согласовать с `rows_total` | Проверить размер запроса, корректность JSON и количество строк до дорогой нормализации, записи staging и любых изменений цены. Повторно проверить счётчики в транзакции. |
| RUB суммы | `numeric(12,2)`; допустимый максимум типа — 9 999 999 999.99 RUB | Цена/стоимость покупки >0; totals ≥0; соответствующие диапазоны колонок и CHECK. Не использовать PostgreSQL `money`. | Читать/передавать `numeric` как десятичную строку; отклонять значение, выходящее за схему или бизнес-лимит до записи. |

Максимальный плановый бюджет целого меню вычисляется как `100 000 RUB × 10 человек × 31 день = 31 000 000 RUB` (`3 100 000 000` копеек). Это входит в диапазон `numeric(12,2)` с запасом: максимум типа — `9 999 999 999.99 RUB`. Однако `3 100 000 000` копеек уже превышает signed 32-bit integer, поэтому integer kopecks в backend должны быть `BigInt` (либо эквивалентная проверенная decimal арифметика), не 32-bit integer и не JavaScript `Number`.

Сервер принимает денежные величины канонической десятичной строкой, преобразует их без float в целое число копеек, выполняет умножение/сравнение/суммирование через `BigInt`, а в SQL передаёт `numeric` десятичной строкой. Денежные результаты сериализуются в JSON как строки вида `"31000000.00"`; `BigInt` напрямую в `JSON.stringify` не передавать. Для дробной стоимости использованного количества округлять до копейки по half-up для неотрицательных сумм; `leftover_cost = checkout - used_cost`, чтобы значения сходились.

Лимит бюджета ограничивает бюджет-план, но не гарантирует, что сумма на кассе не превысит его: покупка округляется до целых упаковок. Значит, диапазон `numeric(12,2)` покрывает известный максимум бюджета, но безопасный максимальный чек нельзя доказать до утверждения верхних границ цены упаковки, числа упаковок и общего количества позиций. Эти отдельные bounds надо установить до `0006_pricing`/`0007_carts`; API должен заранее проверять переполнение до вставки.

### Исходные данные и seed

- [ ] Повторно закреплены checksum исходных JSON, число записей, уникальность ID, единицы и все ссылки ингредиентов на продукты.
- [ ] Проверено, что store offers и packages соответствуют одному product; нет недопустимых дублирующих упаковок.
- [ ] Уточнено, что данные каталогов — demo, а не действующие цены. Не добавлены фиктивные филиалы/города наблюдения.
- [ ] Seed recipes создаёт все published version 1, ingredients и steps; ни одна опубликованная версия не пустая.
- [ ] SQL seed идемпотентен и не размножает справочники, продукты, цены и рецепты при повторном применении.
- [ ] Ни пользовательские LocalStorage записи, ни credentials не помещены в seed/migration.

### Миграционный runner и среда

- [ ] Настроен ledger миграций с ID, checksum, транзакционным применением где возможно и защитой от двух одновременных runners (например, advisory lock).
- [ ] Secrets передаются окружением/secret manager, не записываются в migration SQL.
- [ ] Отдельно определено, как выполнять операции, не поддерживающие транзакционную оболочку, например `CREATE INDEX CONCURRENTLY` в будущих крупных миграциях.
- [x] Выделена пустая тестовая БД `kopilka_vkusa_test` (owner `postgres`) и schema `kopilka` (owner `kopilka_owner`); bootstrap privileges проверены владельцем как ожидаемые. `postgres` не использовать как runtime API role.
- [x] По подтверждению владельца, в `kopilka_vkusa_test` нет application tables, migration ledger, SQL migrations или seed; прикладные migrations ещё не применялись.
- [ ] Завершить table/function DML grants только после создания таблиц и утверждения матрицы прав.
- [ ] Согласованы backup/restore и план остановки/повторного применения при неудаче; никакие ручные schema changes не выполняются.

## 6. Тесты, необходимые до принятия первой миграции

Автоматический набор должен использовать отдельную чистую PostgreSQL 18 (локальная версия по сообщению владельца — 18.7), а не только тестовые объекты JavaScript. Текущая тестовая БД создана, но migrations, seed и integration tests ещё не запускались. Bootstrap privilege checks сообщены владельцем; они не являются тестом DDL. При выборе будущего managed provider совместимость с PostgreSQL 18 подтверждается отдельно.

1. Все migrations применяются по порядку на пустой БД; ledger фиксирует каждую ровно один раз; повторный запуск ничего не дублирует.
2. Composite FK не создаётся без соответствующего UNIQUE с точными колонками/порядком; валидные связи product-package-offer и store/city/location проходят.
3. Неправильный product/package, store, city или store location отклоняется FK.
4. Невалидные единицы, отрицательные/нулевые quantities и price, неверный enum/status и нарушение числовых границ отклоняются CHECK/API; people=10, days=31 и daily budget=100000 проходят, а people=11, days=32 и budget=100000.01 отклоняются.
5. Private batch без owner, private price с batch другого владельца и использование private price пользователя A в корзине B отклоняются.
6. Нельзя сохранить `draft` recipe в меню или блюдо неподходящего meal type; опубликованная версия и children не редактируются.
7. В сценарии Пятёрочки нельзя выбрать offer Магнита и наоборот; mixed basket покрывает tie-break и остаётся детерминированной при другом порядке входных строк.
8. Demo price доступна только в demo-mode и ссылается на `demo_price_set_items`; verified требует ненулевые city/observed_at и freshness; personal price принадлежит пользователю; отсутствующая/просроченная цена не заменяется demo.
9. Импортный batch с ошибочной строкой не публикуется частично при all-or-nothing режиме; повторный idempotency key не создаёт вторую историю.
10. Ценовые snapshot и package snapshot соответствуют выбранному offer; totals item lines совпадают с scenario header.
11. Удаление меню удаляет menu meals, но cart остаётся и его `source_menu_id` становится NULL; удаление cart каскадно удаляет его children.
12. Удаление пользователя удаляет private price, private batch, settings, stock, меню и корзины; общие продукты, источники, verified price history и рецепты сохраняются.
13. Runtime DB role не имеет DDL и не может менять shared catalog, published recipes или shared price history; пользователь A не читает/обновляет записи B.
14. RLS закрывает доступ при отсутствующем контексте; при возврате соединения в pool следующий запрос не наследует пользователя предыдущей транзакции.
15. Параллельные обновления с одной версией состояния дают один успешный write и один конфликт, без lost update; импорт/создание корзины атомарны.
16. Seed даёт ожидаемые 81 product и 44 recipe, согласованные IDs/units и отсутствие неизвестных ingredient product IDs.
17. После backup restore применяются deletion markers; удалённый пользователь не становится активным вновь.
18. В `cart_scenario_items` ровно одна из demo/shared/private price references заполнена при покупке; ноль заполненных ссылок допустим только при `purchase_quantity=0`, а две или три ссылки отклоняются CHECK.
19. `pricing_mode` корзины не совпадает с видом выбранной цены (demo/verified/personal) — строка отклоняется trigger/API; приватная цена пользователя A в корзине B отклоняется composite FK.
20. `store_offer_id`, store, product и `package_id_snapshot` ссылаются на одну цепочку offer/package/product; неверный размер или единица упаковки snapshot отклоняется trigger/API.
21. `0009_seed_demo_catalog` создаёт ровно ожидаемые наборы IDs и counts (81 product, 44 recipes), checksum/manifest проходит; повторный запуск не создаёт дубликатов, а искусственная ошибка в seed откатывает всю транзакцию.
22. API отклоняет импорт из 5 001 строки до записи staging; в БД row_number=1 и 5 000 допустимы в одном batch, row_number=0 и 5 001 отклоняются, уникальность `(batch_id,row_number)` исключает более 5 000 строк.
23. Максимальные settings/menu (100 000 RUB × 10 × 31) дают ровно 31 000 000 RUB и сохраняются без потери копеек; money round-trip DB `numeric` → `BigInt` kopecks → decimal-string JSON → DB точен и расчёты не используют JS `Number`. Превышение `numeric(12,2)` или утверждённых бизнес-лимитов отклоняется до записи.

Если PostgreSQL временно недоступен для интеграционных тестов, это блокирует проверку миграций: не заменять её утверждением, что DDL «прошёл».

## 7. Потенциальные ошибки и открытые вопросы

| Вопрос/риск | Почему важен | Статус / требуемое решение |
|---|---|---|
| Локальная среда PostgreSQL/psql | Устаревший `docs/environment-check.md` содержит первоначальный отрицательный результат. Позднее владелец подтвердил PostgreSQL 18.7, `localhost:5432`, сервис/клиент доступны и bootstrap выполнен в `kopilka_vkusa_test`. | Текущая тестовая БД и схема созданы; owner сообщит/подтвердил ожидаемые privilege checks. Ассистент в этом обновлении повторно не подключался. Таблиц, ledger, migrations и seed ещё нет. `docs/environment-check.md` сохранён как исторический отчёт. |
| Bootstrap DB roles и привилегий | DB bootstrap уже выполнен, но table-level grants приложению ещё не выдавались. | По подтверждению владельца созданы `kopilka_owner`, `kopilka_migrator`, `api_runtime`, `api_worker`, `catalog_moderator`; migrator LOGIN/NOINHERIT и membership owner INHERIT FALSE/SET TRUE/ADMIN FALSE. Проверены подключение migrator и `SET ROLE`. API groups имеют только CONNECT/USAGE; DML grants и отдельные service LOGIN roles отсутствуют. |
| Нумерация миграций в старых документах | `database-architecture.md` и `architecture-review-v2.md` сохраняют старые перечни. | Для дальнейшей реализации использовать единый список раздела 3 этого плана: `0001_geography_stores` … `0009_seed_demo_catalog`; bootstrap вне ledger. Старые списки остаются историческими и не исполняются. |
| Demo и география | Исходный JSON не доказывает город, филиал или дату наблюдения demo-цены. | Рекомендовано отдельное `demo_price_sets` / `demo_price_set_items` без `city_id`/location/observed_at. `price_history` reserved for verified: `city_id` и `observed_at` NOT NULL. Не считать demo цены московскими. |
| Верхняя граница кассового чека | Утверждённый max budget всего меню — 31 000 000 RUB, но покупка упаковками может быть выше бюджета; владелец ещё не утвердил цену одной упаковки, число упаковок и максимальный чек. | `numeric(12,2)` покрывает бюджетный максимум, но сам по себе не доказывает допустимый верхний размер чека/произведения `package_count × package_price`. До `0006`/`0007` утвердить price/quantity/receipt caps и согласованные API/CHECK bounds. |
| Размер входного файла импорта | Утверждён максимум 5 000 строк, однако это не задаёт допустимый размер файла в байтах. | API проверяет row count до дорогой обработки и использует DB bounds в разделе 5. Отдельный byte-size/request-body limit определить до реализации импорта; не использовать его для изменения утверждённого лимита строк. |
| Лимиты меню и прайса | Владелец утвердил 10 человек, 31 день, 100 000 RUB на человека в день и 5 000 строк на импорт. | Эти значения закреплены в разделе 5. API проверяет их до расчётов/записи; CHECK/FK/UNIQUE дополнительно защищают хранимые значения. Они больше не являются открытым решением. |
| Identity provider и точный auth contract | Provider не выбран; от него зависят issuer, subject, claims, callbacks и recovery flow. | Можно отложить выбор provider, `auth_identities` provider_key/claims, формат callback и email event audit до реализации auth. Базовая `app_users` схема не должна хранить пароль или хэш. |
| Интеграция реальных цен | Источник, магазинские SKU/локации и частота обновления пока не утверждены. | Можно отложить конкретные endpoints/import adapters, freshness TTL по источнику, reviewer UI и частичное принятие файла до этапа реального импорта. Уже сейчас обязательны отдельные demo/verified/private модели; verified всегда требует `city_id` и `observed_at`. |
| Полная или частичная приёмка импортного файла | Частичный batch может показать ложное покрытие корзины. | Решить до реализации импорта: all-or-nothing либо явное coverage/неполные сценарии. До этого общий price history не публиковать из частично проверенного batch. |
| RLS user context | Custom GUC в общей DB-role не защищает от SQL injection этой роли. | Утвердить threat model, минимальные DB grants и точный вариант RLS при проектировании авторизации; пока RLS считается дополнительной защитой, API — основным контролем. |
| Исторические menu versions в LocalStorage отсутствуют | Старое меню содержит recipe IDs, не прежние contents/versions. | При миграции привязать к версии на момент импорта и явно сообщать, что точная прежняя редакция не восстанавливается. |
| Удаление и backups | Удалённая запись может оставаться в backup до срока его ротации. | До production утвердить retention, tombstone procedure и restore drill. Численные RPO/RTO можно отложить до выбора инфраструктуры, но согласовать до публичного запуска. |
| PostgreSQL у будущего provider | Локальная цель определена, но инфраструктурный провайдер пока не выбран. | Не блокирует локальное проектирование схемы. До выбора provider подтвердить поддержку PostgreSQL 18, необходимый backup/restore, роли/права, регион и доступный способ тестовой среды. |

## 8. Ограничения выполненной подготовки

Обновлён только план по фактам bootstrap, предоставленным владельцем. Владелец сообщил о создании базы/ролей и успешных проверках подключения/SET ROLE/привилегий. Ассистент к PostgreSQL не подключался; application tables, migration ledger, SQL-миграции и seed не создавались/не применялись в рамках этой работы; зависимости и код приложения не менялись; Ubuntu/WSL и другие проекты не проверялись.
