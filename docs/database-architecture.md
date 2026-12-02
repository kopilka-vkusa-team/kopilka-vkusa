# Архитектура PostgreSQL для «Копилки вкуса»

**Статус:** проект схемы для согласования; база данных и инфраструктура не создавались.  
**Целевой старт:** Россия, 100–500 пользователей; приложение — модульный монолит.  
**Дата подготовки:** 29 ноября 2026 года.

## 1. Цели и исходные данные MVP

Документ опирается на текущие JSON, LocalStorage и расчётные модули, а не предполагает, что облачная база уже существует.

- `data/products.json`: `schemaVersion`, валюта `RUB`, предупреждение о демонстрационных ценах, два магазина с ID `pyaterochka` и `magnit`; продукт имеет стабильный строковый ID, название, базовую единицу и список предложений. В текущем JSON предложение объединяет ID магазина, размер/единицу упаковки и цену.
- `data/recipes.json`: рецепт имеет строковый ID, название, `mealType`, число порций, время приготовления, массив шагов и массив ингредиентов `{ productId, quantity, unit }`.
- `js/storage.js`: LocalStorage-ключ `kopilka-vkusa.state.v1`; сохраняются версия схемы, бюджет на человека в день, число людей и дней, домашние запасы и выбранные блюда по дням.
- `js/price-importer.js`: ключ `kopilka-vkusa.price-feeds.v1`; импорт содержит магазин, валюту, название источника, свободную строку региона, время фиксации и предложения. Для того же магазина новый импорт заменяет прежний — история не сохраняется.
- `js/menu-generator.js`: рассчитывает предварительную стоимость меню по стоимости единицы ингредиентов, выбирает завтрак, обед и ужин на день и позволяет заменить рецепт.
- `js/product-optimizer.js`: объединяет ингредиенты, масштабирует рецепт по числу людей и его порциям, вычитает используемые домашние запасы и определяет количество к покупке.
- `js/price-comparator.js`: округляет покупку до целых упаковок и сравнивает корзины Пятёрочки, Магнита и смешанный сценарий. Смешанный выбор сначала минимизирует чек, затем стоимость остатков.
- `js/budget-calculator.js`: сравнивает чек с общим бюджетом `бюджет на человека × люди × дни`.
- По предыдущей проверке каталога в проекте 81 продукт и 44 рецепта. Перед переносом это количество следует подтвердить повторной проверкой исходных файлов и итогового импорта.

**Архитектурное следствие:** цена не является свойством продукта. В БД продукт описывает ингредиент, упаковку и предложение магазина; конкретная цена хранится отдельной неизменяемой записью истории с городом, источником и временем. Демонстрационные данные должны оставаться явно помеченными и не выдаваться за действующие цены.

## 2. Общая архитектура

```text
Браузер: HTML / CSS / Vanilla JS
   │ HTTPS, JSON; access token (если включена регистрация)
   ▼
Node.js API — один модульный монолит
   ├─ auth/account: проверка токена, профиль, подтверждение и удаление аккаунта
   ├─ catalog: города, сети, продукты, версии рецептов
   ├─ pricing: источники, импорт, история и выбор актуального предложения
   ├─ planning: настройки, меню, домашние запасы, корзины
   └─ PostgreSQL repository: транзакции, параметризованные запросы
          └─ Российская инфраструктура; БД не доступна из публичного Интернета

Провайдер идентификации (OIDC/OAuth2, email + пароль)
   └─ подтверждение email, пароль, сессии, сброс пароля
```

Это один deployable Node.js backend с границами модулей, общей транзакционной PostgreSQL и без микросервисов. Frontend не подключается к PostgreSQL напрямую. API проверяет подпись, issuer, audience и срок действия токена; `user_id` извлекается из проверенного `sub` и никогда не принимается как источник полномочий из тела запроса.

Для email + пароля используется поддерживаемый identity provider с подтверждением email и восстановлением доступа. Его конкретный продукт и размещение нужно согласовать отдельно. Приложение хранит связь с внешним `issuer + subject`, но **не** хранит пароль, password hash, код подтверждения, reset token, access/refresh token или cookie-секрет. Эти секреты и их жизненный цикл остаются у выбранного провайдера. Supabase Cloud не является обязательной зависимостью.

## 3. Соглашения по типам и целостности

- Табличные имена ниже даны в `snake_case`; первичные ключи каталожных записей сохраняют текущие строковые ID (например, `rice`, `chicken-rice-bowl`, `magnit`). Это сокращает миграцию и не требует немедленно менять ссылки JSON. Новые пользовательские и связующие записи получают UUID, который создаёт API стандартным генератором UUID.
- Время — `timestamptz` в UTC; город хранит IANA timezone. Отображение пользователю локализуется на клиенте/API.
- Денежные значения — `numeric(12,2)`, количество — `numeric(12,3)`. Не применять PostgreSQL `money` и не выполнять финансовые вычисления через двоичный `float` на сервере.
- Валюта — код ISO 4217, в первой версии разрешён `RUB`.
- Единицы хранятся текстовыми кодами `g`, `kg`, `ml`, `l`, `pcs`. Для `products.base_unit` допустимы те же базовые единицы, что требует текущий каталог: `g`, `ml`, `pcs`. Совместимость проверяется API и при необходимости DB-триггером: масса с массой, объём с объёмом, штуки со штуками. Пересчёт единиц не должен предполагать плотность продукта.
- На значениях количества и цены обязательны CHECK-ограничения на положительность/неотрицательность и допустимый диапазон. Удаление строк общего каталога, на которые ссылаются история/меню, обычно заменяется деактивацией.
- Таблицы цен, опубликованных версий рецептов и расчётных снимков корзины append-only либо защищены от изменения после публикации/фиксации. Исправление создаёт новую запись или новую версию.

## 4. Полная структура таблиц

Типы ниже — целевые PostgreSQL-типы. `PK` обозначает первичный ключ, `FK` — внешний ключ. В таблицах указаны все рекомендуемые прикладные поля; технические поля создания/обновления включены там, где они нужны.

### 4.1. Города, сети и общий каталог

#### `cities`

- `id uuid PK`
- `slug text NOT NULL UNIQUE` — например, `moscow`.
- `name text NOT NULL`
- `country_code char(2) NOT NULL DEFAULT 'RU'`
- `timezone text NOT NULL` — IANA, для Москвы `Europe/Moscow`.
- `is_active boolean NOT NULL DEFAULT true`
- `created_at timestamptz NOT NULL DEFAULT now()`

Москва — начальная запись, а не константа в коде. Новый город добавляется строкой и связанными локациями; схема таблиц не меняется.

#### `stores`

- `id text PK` — сохранить существующие `pyaterochka`, `magnit`.
- `slug text NOT NULL UNIQUE`
- `name text NOT NULL`
- `is_active boolean NOT NULL DEFAULT true`
- `created_at timestamptz NOT NULL DEFAULT now()`
- `updated_at timestamptz NOT NULL DEFAULT now()`

Ограничение на ровно две сети — только для текущего набора seed-данных, не для схемы.

#### `store_locations`

- `id uuid PK`
- `store_id text NOT NULL FK → stores.id`
- `city_id uuid NOT NULL FK → cities.id`
- `external_code text NULL` — код локации у разрешённого источника.
- `name text NULL`
- `address text NULL`
- `latitude numeric(9,6) NULL`
- `longitude numeric(9,6) NULL`
- `is_active boolean NOT NULL DEFAULT true`
- `created_at timestamptz NOT NULL DEFAULT now()`
- `UNIQUE (id, store_id, city_id)` — ключ для проверки согласованности цены с локацией.
- `CHECK`: координаты либо обе NULL, либо обе в допустимых географических диапазонах.

Адрес и координаты заполняются только при наличии корректного источника и необходимости. Нельзя считать весь город одной конкретной точкой продаж.

#### `products`

- `id text PK` — существующий ID из JSON, например `rice`.
- `slug text NOT NULL UNIQUE`
- `name text NOT NULL`
- `category text NULL` — не создавать справочник категорий, пока он не нужен.
- `base_unit text NOT NULL CHECK (base_unit IN ('g','ml','pcs'))`
- `description text NULL`
- `is_active boolean NOT NULL DEFAULT true`
- `created_at timestamptz NOT NULL DEFAULT now()`
- `updated_at timestamptz NOT NULL DEFAULT now()`

В `products` **нет цены, магазина или размера упаковки**.

#### `product_packages`

- `id uuid PK`
- `product_id text NOT NULL FK → products.id`
- `package_quantity numeric(12,3) NOT NULL CHECK (package_quantity > 0)`
- `package_unit text NOT NULL CHECK (package_unit IN ('g','kg','ml','l','pcs'))`
- `base_quantity numeric(12,3) NOT NULL CHECK (base_quantity > 0)` — нормализованное количество в базовой единице продукта.
- `is_active boolean NOT NULL DEFAULT true`
- `created_at timestamptz NOT NULL DEFAULT now()`
- `UNIQUE (id, product_id)`
- `UNIQUE (product_id, base_quantity)`

Конверсия `kg → g`, `l → ml` и проверка dimension выполняются детерминированным общим helper’ом на API; БД не конвертирует массу в объём.

#### `store_offers`

Одна запись — конкретный товар сети, сопоставленный с нашим продуктом и упаковкой; сама цена здесь не хранится.

- `id uuid PK`
- `store_id text NOT NULL FK → stores.id`
- `product_id text NOT NULL FK → products.id`
- `package_id uuid NOT NULL`
- `retailer_sku text NULL` — код магазина, если источник предоставляет.
- `barcode text NULL`
- `retailer_title text NULL`
- `is_active boolean NOT NULL DEFAULT true`
- `created_at timestamptz NOT NULL DEFAULT now()`
- `updated_at timestamptz NOT NULL DEFAULT now()`
- `UNIQUE (id, store_id)`
- `FK (package_id, product_id) → product_packages(id, product_id)`

Уникальные частичные индексы: `(store_id, retailer_sku)` и `(store_id, barcode)` для непустых значений. Несопоставленный товар не привязывается к продукту по одному лишь похожему названию.

### 4.2. Источники и история цен

#### `price_sources`

- `id uuid PK`
- `source_key text NOT NULL UNIQUE`
- `name text NOT NULL`
- `source_type text NOT NULL CHECK (source_type IN ('demo','manual','public_catalog','partner','user_upload'))`
- `source_url text NULL`
- `terms_url text NULL`
- `is_approved boolean NOT NULL DEFAULT false` — разрешение/проверка использования, а не доказательство точности каждой цены.
- `created_at timestamptz NOT NULL DEFAULT now()`
- `updated_at timestamptz NOT NULL DEFAULT now()`

#### `price_import_batches`

Один импорт — один источник, магазин и город. Ошибочный импорт не изменяет ранее принятые цены.

- `id uuid PK`
- `source_id uuid NOT NULL FK → price_sources.id`
- `store_id text NOT NULL FK → stores.id`
- `city_id uuid NOT NULL FK → cities.id`
- `store_location_id uuid NULL`
- `imported_by_user_id uuid NULL FK → app_users.id ON DELETE SET NULL`
- `source_name_snapshot text NOT NULL`
- `source_region_label text NULL` — исходная свободная строка из прежнего JSON; не заменяет нормализованный `city_id`.
- `idempotency_key uuid NULL`
- `payload_sha256 char(64) NULL`
- `captured_at timestamptz NULL` — время наблюдения из источника; NULL допустим для демонстрационной цены, если дата наблюдения неизвестна.
- `received_at timestamptz NOT NULL DEFAULT now()`
- `visibility text NOT NULL CHECK (visibility IN ('private','shared','public'))`
- `status text NOT NULL CHECK (status IN ('received','validated','rejected','committed'))`
- `rows_total integer NOT NULL DEFAULT 0 CHECK (rows_total >= 0)`
- `rows_accepted integer NOT NULL DEFAULT 0 CHECK (rows_accepted >= 0)`
- `rows_rejected integer NOT NULL DEFAULT 0 CHECK (rows_rejected >= 0)`
- `failure_code text NULL` — код без секретов и избыточных персональных данных.
- `UNIQUE (id, store_id, city_id)`
- `FK (store_location_id, store_id, city_id) → store_locations(id, store_id, city_id)`

Повторная отправка с тем же idempotency key возвращает результат предыдущей операции, а не создаёт дубликаты. Для пользовательских импортов применяется уникальность по владельцу и ключу; при NULL-владельце ключ обрабатывается отдельным правилом API/индексом.

#### `price_history`

Каждое наблюдение цены — отдельная строка; обновления не перезаписывают предыдущие значения.

- `id uuid PK`
- `batch_id uuid NOT NULL`
- `store_offer_id uuid NOT NULL`
- `store_id text NOT NULL`
- `city_id uuid NOT NULL`
- `store_location_id uuid NULL`
- `observed_at timestamptz NULL` — время источника; не подменять временем загрузки.
- `price numeric(12,2) NOT NULL CHECK (price > 0)`
- `currency char(3) NOT NULL CHECK (currency = 'RUB')`
- `package_quantity_snapshot numeric(12,3) NOT NULL CHECK (package_quantity_snapshot > 0)`
- `package_unit_snapshot text NOT NULL CHECK (package_unit_snapshot IN ('g','kg','ml','l','pcs'))`
- `package_base_quantity_snapshot numeric(12,3) NOT NULL CHECK (package_base_quantity_snapshot > 0)`
- `verification_status text NOT NULL CHECK (verification_status IN ('pending','verified','rejected','demo'))`
- `supersedes_price_id uuid NULL FK → price_history.id`
- `created_at timestamptz NOT NULL DEFAULT now()`
- `UNIQUE (batch_id, store_offer_id)` — не более одного принятого наблюдения на listing в одном batch.
- `UNIQUE (id, store_offer_id)`
- `FK (batch_id, store_id, city_id) → price_import_batches(id, store_id, city_id)`
- `FK (store_offer_id, store_id) → store_offers(id, store_id)`
- `FK (store_location_id, store_id, city_id) → store_locations(id, store_id, city_id)`

Источник и его название получаются через `batch_id`. Для локации NULL означает цену на уровне города, а не неизвестную локацию, которая должна быть угадана. Изменение размера товара создаёт новую упаковку/offer; price history дополнительно сохраняет снимок упаковки.

Текущая цена — результат запроса API по городу, товарному предложению и статусу `verified`; для demo допустим только явно включённый демонстрационный режим. Не использовать fallback на старую/демонстрационную цену, если свежая разрешённая цена отсутствует. Возвращать время наблюдения и маркировку источника/устаревания.

### 4.3. Рецепты и неизменяемые версии

#### `recipes`

- `id text PK` — сохранить ID рецепта из JSON.
- `slug text NOT NULL UNIQUE`
- `is_active boolean NOT NULL DEFAULT true`
- `created_at timestamptz NOT NULL DEFAULT now()`

Название и состав принадлежат версии, а не изменяемой identity-записи.

#### `recipe_versions`

- `id uuid PK`
- `recipe_id text NOT NULL FK → recipes.id`
- `version_number integer NOT NULL CHECK (version_number > 0)`
- `name text NOT NULL`
- `meal_type text NOT NULL CHECK (meal_type IN ('breakfast','lunch','dinner'))`
- `servings numeric(8,3) NOT NULL CHECK (servings > 0)`
- `prep_minutes integer NOT NULL CHECK (prep_minutes > 0)`
- `status text NOT NULL CHECK (status IN ('draft','published','retired'))`
- `created_at timestamptz NOT NULL DEFAULT now()`
- `published_at timestamptz NULL`
- `UNIQUE (recipe_id, version_number)`
- `UNIQUE (id, recipe_id)`

Публикация допускается только после проверки наличия шагов и ингредиентов. Опубликованные версии неизменяемы: триггер/права БД запрещают UPDATE/DELETE, кроме отдельно утверждённой административной процедуры. Исправление создаёт следующую версию. `retired` не означает физическое удаление: сохранённые меню продолжают ссылаться на старый version ID.

#### `recipe_ingredients`

- `recipe_version_id uuid NOT NULL FK → recipe_versions.id ON DELETE RESTRICT`
- `position smallint NOT NULL CHECK (position > 0)`
- `product_id text NOT NULL FK → products.id ON DELETE RESTRICT`
- `quantity numeric(12,3) NOT NULL CHECK (quantity > 0)`
- `unit text NOT NULL CHECK (unit IN ('g','kg','ml','l','pcs'))`
- `notes text NULL`
- `PK (recipe_version_id, position)`

Совместимость единицы ингредиента с `products.base_unit` валидирует API и тест; для защиты от ошибочной прямой записи добавить constraint trigger. Не допускать округления положительного количества в ноль без явной ошибки.

#### `recipe_steps`

- `recipe_version_id uuid NOT NULL FK → recipe_versions.id ON DELETE RESTRICT`
- `step_number smallint NOT NULL CHECK (step_number > 0)`
- `instruction text NOT NULL CHECK (length(trim(instruction)) > 0)`
- `PK (recipe_version_id, step_number)`

Текущий `instructions[]` импортируется в строки в том же порядке. Изменить инструкции у published-версии нельзя.

### 4.4. Пользователи, идентификация и удаление аккаунта

#### `app_users`

Минимальная прикладная запись пользователя; это не таблица хранения паролей.

- `id uuid PK`
- `display_name text NULL`
- `email text NOT NULL`
- `email_normalized text NOT NULL UNIQUE`
- `email_verified_at timestamptz NULL`
- `account_status text NOT NULL CHECK (account_status IN ('active','deletion_pending','deleted'))`
- `created_at timestamptz NOT NULL DEFAULT now()`
- `updated_at timestamptz NOT NULL DEFAULT now()`
- `deleted_at timestamptz NULL`

Нормализацию email выполняет согласованный helper/API. Пароль, hash, reset code и токены отсутствуют.

#### `auth_identities`

- `id uuid PK`
- `user_id uuid NOT NULL FK → app_users.id ON DELETE CASCADE`
- `issuer text NOT NULL`
- `subject text NOT NULL` — стабильный `sub` у провайдера.
- `provider_key text NOT NULL CHECK (provider_key IN ('email_password'))` в первой версии.
- `created_at timestamptz NOT NULL DEFAULT now()`
- `last_login_at timestamptz NULL`
- `UNIQUE (issuer, subject)`
- `UNIQUE (user_id, issuer, subject)`

Email/password credential, подтверждение адреса, сессии, throttling и процесс восстановления обслуживает identity provider; API синхронизирует `email_verified_at` только после доверенного подтверждения события/проверенного токена.

#### `email_verification_events`

Аудит событий, не хранилище подтверждающих секретов.

- `id uuid PK`
- `user_id uuid NULL FK → app_users.id ON DELETE SET NULL`
- `issuer text NOT NULL`
- `provider_event_id text NOT NULL`
- `event_type text NOT NULL CHECK (event_type IN ('requested','confirmed','expired','failed'))`
- `occurred_at timestamptz NOT NULL`
- `recorded_at timestamptz NOT NULL DEFAULT now()`
- `UNIQUE (issuer, provider_event_id)`

В таблице запрещено хранить ссылку с кодом, verification token, пароль, сырой заголовок авторизации или email body. Срок хранения технического аудита согласовать отдельно.

#### `account_deletion_requests`

- `id uuid PK`
- `user_id uuid NULL FK → app_users.id ON DELETE SET NULL`
- `status text NOT NULL CHECK (status IN ('requested','processing','completed','failed'))`
- `requested_at timestamptz NOT NULL DEFAULT now()`
- `completed_at timestamptz NULL`
- `result_code text NULL`

API помечает аккаунт на удаление, удаляет/анонимизирует личные записи по утверждённой политике, отзывает идентификацию у провайдера и фиксирует завершение без хранения лишних данных. Персональные пользовательские данные не следует сохранять только ради технического журнала.

### 4.5. Настройки, домашние запасы и меню

#### `user_settings`

- `user_id uuid PK FK → app_users.id ON DELETE CASCADE`
- `daily_budget_per_person numeric(12,2) NOT NULL CHECK (daily_budget_per_person > 0)`
- `people smallint NOT NULL CHECK (people > 0)`
- `days smallint NOT NULL CHECK (days BETWEEN 1 AND 31)` — соответствует текущему ограничению MVP.
- `city_id uuid NOT NULL FK → cities.id`
- `currency char(3) NOT NULL DEFAULT 'RUB' CHECK (currency = 'RUB')`
- `updated_at timestamptz NOT NULL DEFAULT now()`

#### `user_stock`

Соответствует существующей модели «одна запись продукта на пользователя».

- `user_id uuid NOT NULL FK → app_users.id ON DELETE CASCADE`
- `product_id text NOT NULL FK → products.id ON DELETE RESTRICT`
- `quantity numeric(12,3) NOT NULL CHECK (quantity > 0)`
- `unit text NOT NULL CHECK (unit IN ('g','kg','ml','l','pcs'))`
- `updated_at timestamptz NOT NULL DEFAULT now()`
- `PK (user_id, product_id)`

Единица должна соответствовать измерению продукта. Запас свыше требуемого расходуется не больше необходимого количества. Если позже потребуются партии с разными сроками годности, заменить ключевую модель на `user_stock_lots(id, user_id, product_id, ...)`, не вводя это в первый MVP без продуктового требования.

#### `user_menus`

- `id uuid PK`
- `user_id uuid NOT NULL FK → app_users.id ON DELETE CASCADE`
- `title text NULL`
- `city_id uuid NOT NULL FK → cities.id`
- `start_date date NULL`
- `people smallint NOT NULL CHECK (people > 0)`
- `days smallint NOT NULL CHECK (days BETWEEN 1 AND 31)`
- `daily_budget_per_person numeric(12,2) NOT NULL CHECK (daily_budget_per_person > 0)`
- `currency char(3) NOT NULL CHECK (currency = 'RUB')`
- `estimated_used_cost numeric(12,2) NULL CHECK (estimated_used_cost >= 0)`
- `status text NOT NULL CHECK (status IN ('active','archived'))`
- `created_at timestamptz NOT NULL DEFAULT now()`
- `updated_at timestamptz NOT NULL DEFAULT now()`
- `UNIQUE (id, user_id)`

Снимок параметров сохраняет смысл меню независимо от будущих пользовательских настроек. Расчётная оценка — не сумма кассового чека.

#### `user_menu_meals`

- `user_id uuid NOT NULL`
- `menu_id uuid NOT NULL`
- `day_number smallint NOT NULL CHECK (day_number BETWEEN 1 AND 31)`
- `meal_type text NOT NULL CHECK (meal_type IN ('breakfast','lunch','dinner'))`
- `recipe_version_id uuid NOT NULL FK → recipe_versions.id ON DELETE RESTRICT`
- `created_at timestamptz NOT NULL DEFAULT now()`
- `PK (menu_id, day_number, meal_type)`
- `FK (menu_id, user_id) → user_menus(id, user_id) ON DELETE CASCADE`

`user_id` продублирован для составного FK и упрощения политики владения; API/триггер проверяет `day_number <= user_menus.days` и совпадение `meal_type` с версией рецепта. Замена блюда меняет выбранную версию в строке конкретного дня и приёма пищи.

### 4.6. Корзины и сохранённые сценарии расчёта

Текущий клиент строит список покупок и три сценария в памяти. Сохранение корзины — новое серверное состояние; оно позволяет повторно показать, по каким данным был получен чек. Это снимок расчёта, а не источник новых цен.

#### `shopping_carts`

- `id uuid PK`
- `user_id uuid NOT NULL FK → app_users.id ON DELETE CASCADE`
- `user_menu_id uuid NULL`
- `calculation_version text NOT NULL` — версия алгоритма/правил округления.
- `people smallint NOT NULL CHECK (people > 0)`
- `days smallint NOT NULL CHECK (days BETWEEN 1 AND 31)`
- `currency char(3) NOT NULL CHECK (currency = 'RUB')`
- `generated_at timestamptz NOT NULL DEFAULT now()`
- `UNIQUE (id, user_id)`
- `FK (user_menu_id, user_id) → user_menus(id, user_id) ON DELETE RESTRICT`

При удалении меню API в одной транзакции сначала отсоединяет корзины (`user_menu_id = NULL`), затем удаляет меню. Так составной FK не пытается обнулить обязательный `user_id`, а снимки корзины сохраняются согласно политике.

#### `shopping_cart_items`

- `id uuid PK`
- `cart_id uuid NOT NULL`
- `user_id uuid NOT NULL`
- `product_id text NOT NULL FK → products.id ON DELETE RESTRICT`
- `product_name_snapshot text NOT NULL`
- `base_unit text NOT NULL CHECK (base_unit IN ('g','ml','pcs'))`
- `required_quantity numeric(12,3) NOT NULL CHECK (required_quantity > 0)`
- `pantry_used_quantity numeric(12,3) NOT NULL CHECK (pantry_used_quantity >= 0)`
- `purchase_quantity numeric(12,3) NOT NULL CHECK (purchase_quantity >= 0)`
- `UNIQUE (cart_id, product_id)`
- `UNIQUE (id, cart_id, user_id)`
- `FK (cart_id, user_id) → shopping_carts(id, user_id) ON DELETE CASCADE`
- `CHECK (pantry_used_quantity <= required_quantity)`
- `CHECK (purchase_quantity = required_quantity - pantry_used_quantity)`

Если округления количества в MVP дают небольшую разницу, нормализацию/округление выполняет единый API calculation module до записи; CHECK не должен маскировать ошибку округления.

#### `cart_scenarios`

- `id uuid PK`
- `cart_id uuid NOT NULL`
- `user_id uuid NOT NULL`
- `scenario_type text NOT NULL CHECK (scenario_type IN ('pyaterochka','magnit','mixed'))`
- `checkout_total numeric(12,2) NOT NULL CHECK (checkout_total >= 0)`
- `used_cost_total numeric(12,2) NOT NULL CHECK (used_cost_total >= 0)`
- `leftover_cost_total numeric(12,2) NOT NULL CHECK (leftover_cost_total >= 0)`
- `created_at timestamptz NOT NULL DEFAULT now()`
- `UNIQUE (cart_id, scenario_type)`
- `UNIQUE (id, cart_id, user_id)`
- `FK (cart_id, user_id) → shopping_carts(id, user_id) ON DELETE CASCADE`

Экономия относительно самого дорогого/дешёвого сценария вычисляется из трёх totals, а не хранится как независимая истина.

#### `cart_scenario_items`

- `scenario_id uuid NOT NULL`
- `cart_id uuid NOT NULL`
- `user_id uuid NOT NULL`
- `cart_item_id uuid NOT NULL FK → shopping_cart_items.id ON DELETE CASCADE`
- `store_offer_id uuid NULL FK → store_offers.id`
- `price_history_id uuid NULL`
- `package_count integer NOT NULL CHECK (package_count >= 0)`
- `package_quantity_snapshot numeric(12,3) NOT NULL CHECK (package_quantity_snapshot >= 0)`
- `package_unit_snapshot text NOT NULL CHECK (package_unit_snapshot IN ('g','kg','ml','l','pcs'))`
- `purchased_quantity numeric(12,3) NOT NULL CHECK (purchased_quantity >= 0)`
- `leftover_quantity numeric(12,3) NOT NULL CHECK (leftover_quantity >= 0)`
- `package_price_snapshot numeric(12,2) NULL CHECK (package_price_snapshot > 0)`
- `checkout_amount numeric(12,2) NOT NULL CHECK (checkout_amount >= 0)`
- `used_cost numeric(12,2) NOT NULL CHECK (used_cost >= 0)`
- `leftover_cost numeric(12,2) NOT NULL CHECK (leftover_cost >= 0)`
- `PK (scenario_id, cart_item_id)`
- `FK (scenario_id, cart_id, user_id) → cart_scenarios(id, cart_id, user_id) ON DELETE CASCADE`
- `FK (cart_item_id, cart_id, user_id) → shopping_cart_items(id, cart_id, user_id) ON DELETE CASCADE`
- `FK (price_history_id, store_offer_id) → price_history(id, store_offer_id)`
- `CHECK`: если `package_count = 0`, offer/price могут быть NULL и суммы/покупка равны нулю; если `package_count > 0`, offer, price history и цена обязательны.

API дополнительно гарантирует, что товар корзины совпадает с товаром offer, цена принадлежит выбранному городу/offer, а сценарий `pyaterochka`/`magnit` не включает другие сети. Для `mixed` магазин определяется на строке товара. Чек — целые упаковки; стоимость использованного количества и остатков показываются отдельно.

## 5. Связи таблиц

```text
cities ──< store_locations >── stores ──< store_offers >── products
                                  │               │             │
                                  │               └── product_packages
                                  │
                                  └─< price_import_batches >── price_sources
                                               │
                                               └─< price_history >── store_offers

recipes ──< recipe_versions ──< recipe_steps
                  └──────────< recipe_ingredients >── products

app_users ──< auth_identities
    ├───────< email_verification_events
    ├───────1 user_settings >── cities
    ├───────< user_stock >── products
    ├───────< user_menus ──< user_menu_meals >── recipe_versions
    ├───────< shopping_carts ──< shopping_cart_items >── products
    │                            └─< cart_scenarios
    │                                  └─< cart_scenario_items
    └───────< account_deletion_requests
```

Все пользовательские данные имеют прямой `user_id` или составной путь FK через родительскую запись. Удаление пользователя не удаляет автоматически общий каталог, проверенную историю цен, магазины или опубликованные рецепты.

## 6. Индексы и правила целостности

Помимо PK/UNIQUE индексов, создать индексы для FK и типовых запросов:

- `store_locations (city_id, store_id, is_active)`.
- `products (is_active, category)` и поиск по нормализованному имени, если он появится.
- `product_packages (product_id, is_active)`; `store_offers (product_id, store_id, is_active)`.
- `price_history (store_offer_id, city_id, observed_at DESC)` для чтения последнего наблюдения; отдельный partial index только для `verification_status IN ('verified','demo')` по принятой политике.
- `price_import_batches (imported_by_user_id, received_at DESC)` и `(store_id, city_id, received_at DESC)`.
- `recipe_versions (recipe_id, version_number DESC)` и partial index опубликованных версий по `recipe_id`.
- `recipe_ingredients (product_id)` для связей и проверки деактивации продукта.
- `user_stock (user_id)`; `user_menus (user_id, updated_at DESC)`; `user_menu_meals (recipe_version_id)`.
- `shopping_carts (user_id, generated_at DESC)`, `shopping_cart_items (cart_id)`, `cart_scenarios (cart_id)`, `cart_scenario_items (scenario_id)`.
- `auth_identities (issuer, subject)` уже покрывается UNIQUE; `app_users (email_normalized)` уже уникален.

Индексы на FK создавать явно: PostgreSQL не создаёт их автоматически для ссылающихся столбцов.

Дополнительные инварианты, проверяемые транзакцией API и тестами (часть — constraint triggers):

1. Единица запаса, упаковки и ингредиента совместима с `products.base_unit`; продукт и упаковка у offer совпадают.
2. Локация цены принадлежит тому же городу и сети; batch и цена относятся к одному городу/магазину.
3. Опубликованная версия рецепта имеет не менее одного ингредиента и шага, а шаги упорядочены без повторов.
4. Меню содержит не более одного блюда на тип приёма пищи и день; день не превышает `days` меню.
5. Сохранённое блюдо использует опубликованную неизменяемую версию подходящего meal type.
6. Импорт сначала полностью валидируется: положительная цена, разрешённая единица, известный продукт/offer, корректный город и timestamp. При ошибке никакая часть batch не становится текущей ценой.
7. Отсутствие цены — явное состояние ответа API, а не нулевая цена или молчаливый переход к demo.
8. Суммы корзины совпадают с суммой её строк в одной транзакции; расчётная версия фиксируется.

## 7. Доступ и защита пользовательских данных

1. **Сеть:** PostgreSQL без публичного ingress; доступ только от backend/админского канала через приватную сеть и TLS. Административный доступ — индивидуальный, MFA и аудит.
2. **Роли:** отдельные роли владельца схемы/миграций, runtime API и read-only задач. Runtime не superuser, не владелец таблиц, не имеет права менять schema/roles; каталог и price history не изменяются обычным пользовательским endpoint.
3. **Аутентификация:** API проверяет OIDC/JWT и извлекает identity `issuer + subject`; неизвестный principal не получает доступ к пользовательским таблицам. В запросах использовать параметры, не строить SQL из строк пользователя.
4. **Авторизация:** каждый запрос к `user_settings`, `user_stock`, `user_menus`, `shopping_carts` и их дочерним таблицам фильтрует owner из токена. `user_id` из тела запроса игнорируется либо сверяется и отклоняется при несовпадении.
5. **DB defense-in-depth:** включить RLS на личных таблицах, если используется PostgreSQL-политика с контекстом пользователя. Для общего пула транзакций контекст задаётся только внутри транзакции через `SET LOCAL` и очищается автоматически при её завершении; политика отказывает при отсутствии контекста. RLS не заменяет проверку токена, права SQL и параметризованные запросы: общий backend DB-role с произвольным выполнением SQL может подделать собственный session context.
6. **Общий каталог:** клиентам доступно только чтение разрешённых API-представлений. Публикация продуктов, рецептов, источников и цен — отдельная административная операция. Никогда не выдавать runtime клиенту права прямой записи в shared data.
7. **Логи:** не писать пароль, токены, коды подтверждения, полный email без необходимости и содержимое частных импортов. Логи доступа ограничить и определить срок хранения.
8. **Удаление:** согласовать удаление/анонимизацию профиля, меню, запасов и приватных импортов, обработку резервных копий и срок окончательного вычищения. Подтверждённые общие цены могут сохраняться только по утверждённой политике происхождения и обезличивания.

Для 152-ФЗ, трансграничной обработки, уведомлений и договоров это архитектурные вопросы для юридической проверки, а не вывод, что конкретный провайдер автоматически соответствует требованиям. Фактическое место обработки базы, Auth, почты, CAPTCHA, логов и резервных копий должно быть проверено до регистрации реальных пользователей. Предыдущий обзор см. в `docs/architecture-audit.md`.

## 8. Резервное копирование и восстановление

- До публичного запуска зафиксировать требуемые **RPO** (допустимая потеря изменений) и **RTO** (допустимое время восстановления); численные цели пока открыты.
- Использовать автоматические резервные копии выбранного российского managed PostgreSQL либо собственный backup-процесс с WAL/PITR, если база самостоятельно управляется. Конкретный retention, географию и стоимость подтвердить у провайдера.
- Сохранять отдельные шифрованные копии вне основного кластера, но только в согласованной юрисдикции и с ограниченным доступом.
- Бэкап покрывает схему, данные и необходимые настройки; файлы/вложения, если появятся, резервируются отдельно. Auth credentials и секреты провайдера не считаются автоматически частью DB-backup.
- Проверять восстановление в изолированное окружение по расписанию и перед существенной миграцией. Факт успешного создания backup без restore-теста не считать подтверждением восстановления.
- Миграции БД должны быть версионируемыми, повторяемыми в новом окружении и иметь план отката/forward-fix. Для больших изменений — expand/contract: сначала совместимая схема, потом переключение API, затем удаление старых полей отдельной миграцией.

## 9. Миграция существующего MVP

### Этап A — подготовка и seed общего каталога

1. Зафиксировать версии исходных JSON, число продуктов/рецептов, ID, все единицы и связи ингредиентов.
2. Перенести stores и products с сохранением строковых ID; создать package records по уникальным нормализованным размерам.
3. Каждую пару из текущих `product.offers[]` преобразовать в `store_offers` + `product_packages`; цену положить в `price_history`, а не `products`.
4. Добавить `price_sources` и batches с типом `demo`, пометить history `demo`. Для неизвестного времени фактического наблюдения оставить `observed_at = NULL`; `received_at` отражает только момент загрузки seed и не выдаётся за дату цены.
5. Каждый текущий рецепт импортировать как `recipes` + опубликованную версию 1, строки ингредиентов и шагов. Существующий ID рецепта/продукта остаётся стабильным.
6. Seed для Москвы не должен приписывать конкретному адресу цены: если известна лишь демонстрационная цена по городу, location остаётся NULL и сама цена всё равно отображается как демонстрационная.

### Этап B — перенос LocalStorage

1. Добавить сначала API и аккаунт, не удаляя LocalStorage.
2. После входа показать пользователю preview переноса и запросить подтверждение.
3. `settings` перенести в `user_settings`; `pantry[]` — в `user_stock` после проверки ID, количеств и совместимости единиц.
4. `menu[]` перенести в `user_menus` и `user_menu_meals`, связав recipe IDs с опубликованными версиями на момент импорта. Не найденные ID показать как конфликты, не подменять рецепт.
5. Перенос прайсов из `kopilka-vkusa.price-feeds.v1` создать как отдельные batches. Строку `region` нельзя автоматически считать городом: пользователь или администратор сопоставляет её с нормализованным `cities.id`. Оставить импорт приватным/непроверенным до проверки разрешения и источника.
6. Идемпотентность, отчёт успехов/ошибок и повторный запуск; сохранять исходный LocalStorage до явного подтверждения завершения и доступного экспорта/резервной копии.
7. Проверить число/содержимое записей и расчёт корзины для идентичных меню до очистки локальных данных. MVP не должен очищать LocalStorage автоматически.

### Этап C — переключение приложения

- `catalog.js`: вместо JSON `fetch` получать через API активные продукты/упаковки/цены по городу; убрать жёсткое требование наличия обеих цен у каждого продукта.
- `price-importer.js`: принимать импорт на сервер, валидировать и добавлять историю транзакционно; не заменять последнюю цену.
- `storage.js`: выделить LocalStorage repository для анонимного/переходного состояния и API repository для вошедшего пользователя; определить конфликт-резолюцию офлайн-данных.
- `app.js`/HTML: добавить регистрацию, подтверждение email, вход, восстановление, удаление аккаунта, состояния загрузки и ошибки API, выбор города и экран подтверждения переноса.
- `menu-generator.js`, `product-optimizer.js`, `price-comparator.js`, `budget-calculator.js`: сохранить существующую математику как чистые функции, адаптировать к версии рецепта и ценовым предложениям с датой/источником; серверный API должен проверять входные данные и не принимать расчётный итог клиента как доверенный.
- На старте интерфейс должен различать предварительную оценку меню, сумму на кассе, стоимость используемого количества и стоимость остатков.

## 10. Структура будущих SQL-миграций

Это предлагаемый layout; файлы миграций в рамках данного документа не создавались.

```text
db/
  migrations/
    0001_reference_cities_stores.sql
    0002_products_packages_offers.sql
    0003_recipes_versions_ingredients.sql
    0004_users_auth_settings_stock.sql
    0005_price_sources_batches_history.sql
    0006_menus_and_meals.sql
    0007_shopping_carts_and_scenarios.sql
    0008_indexes_constraints_triggers.sql
    0009_roles_grants_rls.sql
  seeds/
    0001_moscow_stores.sql
    0002_demo_catalog.sql
```

Правила миграций:

- У каждой миграции уникальный последовательный ID, транзакционное применение, checksum/таблица применённых версий и CI-проверка на пустой PostgreSQL.
- Не смешивать seed реальных цен и demonstration fixtures; demo seed маркировать `source_type='demo'`.
- Не помещать production-секреты и реальные персональные данные в миграции или репозиторий.
- DDL для больших таблиц и индексов планировать с учётом блокировок; для MVP таблицы малы, но deployment-процедура всё равно должна быть явной.
- Миграции рецептов не обновляют опубликованные версии; правки добавляют новую версию.

## 11. Масштабирование: 100–500 и далее

### Первая версия: 100–500 пользователей

- Один модульный Node.js API и один российский PostgreSQL managed-сервис; для закрытого пилота можно начать с небольшой конфигурации после оценки RPO/RTO.
- Пул соединений, параметризованные запросы, индексы по `user_id`, `city_id`, offer и времени цены.
- Не выполнять тяжёлые синхронные запросы на каждом render; получать версионированный каталог и отдельные выбранные ценовые срезы.
- Метрики API latency/error rate, DB connections/slow queries, импорты цен, резервное копирование и успешность restore-теста.
- Нагрузочные тесты по ожидаемой одновременной активности, а не только по общему числу аккаунтов.

### Несколько тысяч пользователей

1. Сначала профилировать реальные запросы и устранять медленные планы/лишнюю сериализацию.
2. Вертикально увеличить PostgreSQL, настроить pooler и лимиты соединений; отдельно проверить долгие транзакции.
3. Масштабировать Node API горизонтально за балансировщиком; хранить сессии/состояние вне памяти экземпляра API.
4. Реплики чтения или кэш применять только для доказанных read-heavy участков; обновление и видимость цены должны оставаться корректными.
5. Перейти на отказоустойчивый DB-кластер и расширить мониторинг/дежурства при подтверждённой потребности.
6. Микросервисы, отдельный search cluster и шардирование не являются исходным решением для 100–500 пользователей; рассматривать только после наблюдаемого bottleneck.

## 12. Этапы дальнейшей реализации

1. **Согласовать открытые решения** в следующем разделе, прежде всего identity provider/размещение и политику цен.
2. **Создать DDL и миграционные тесты** в отдельной ветке, поднять только локальную тестовую PostgreSQL в рамках будущей реализации после отдельного решения; сейчас база не создавалась.
3. **Добавить seed и валидацию данных** из JSON; добиться нулевых неизвестных ID, несовместимых единиц и дубликатов.
4. **Реализовать серверный каталог и цены** для Москвы, с демо-маркировкой, датой источника и поведением при отсутствии цены.
5. **Реализовать Auth и приватные endpoints** для settings/stock; проверить владельца и межпользовательский запрет для каждого endpoint.
6. **Реализовать версионирование рецептов, меню и замены блюда** без изменения уже опубликованной версии.
7. **Добавить импорт цен и историю** с idempotency, валидацией, batch status, атомарной фиксацией и повторным импортом.
8. **Добавить корзины и три сценария**; сравнить кассовые суммы, использованную стоимость и остатки с текущими функциями.
9. **Добавить LocalStorage migration wizard**, проверку конфликтов и тесты повторного/частичного переноса.
10. **Провести пилот**, проверить резервное восстановление, безопасность, мониторинг и согласованные требования по данным до открытой регистрации.

## 13. Открытые архитектурные вопросы для согласования

1. Какой конкретный identity provider используется для email/password, подтверждения и password recovery; где он и его почтовый провайдер хранят/обрабатывают данные? Есть ли подтверждённая российская инфраструктура и подходящие условия обслуживания?
2. Какой российский cloud/managed PostgreSQL выбран, каковы зона/регион основного кластера и копий, SLA, retention, стоимость, RPO/RTO и процедура восстановления?
3. Кто является оператором персональных данных и какие юридические требования, уведомления, согласия, сроки хранения и порядок ответа на запрос удаления применимы? Это требует правовой проверки; данный документ не объявляет предположения законом.
4. Какие поля профиля действительно нужны? Достаточно ли email и необязательного отображаемого имени? Собирать ли телефон или дату рождения — по умолчанию нет.
5. Сохраняются ли корзины бессрочно, только последние N, или пользователь может удалять их? Должны ли корзины и меню удаляться сразу вместе с аккаунтом?
6. Какова политика общего прайса: какие источники разрешены, кто подтверждает публикацию, сколько живёт цена, как определяется «устарела», и кто отвечает за ручную модерацию?
7. Оставлять ли user-uploaded price batches только приватными или разрешать последующую модерацию в общий каталог? Как поступать с ценами после удаления владельца?
8. Какие данные адреса/локации магазина реально доступны и разрешены к использованию? Первоначально достаточно города без точного адреса или требуется конкретный филиал?
9. Сколько дней должно длиться меню в облаке: сохранять текущий лимит 31 или разрешить более длинные планы?
10. Нужны ли партии домашних запасов/сроки годности в MVP или сохраняется одна запись на продукт, как сейчас?
11. Нужны ли административные роли и интерфейс модерации на первом запуске? Кто может менять каталог, публиковать рецепты и утверждать цены?
12. Какие объёмы нагрузки и бюджета закладываются на регистрацию, отправку писем и пиковые часы; какую метрику считать основанием для масштабирования?
13. Как разрешать конфликт между анонимным LocalStorage и уже существующими облачными настройками/запасами при входе на нескольких устройствах?

## Изученные файлы проекта

- `data/products.json`, `data/recipes.json`
- `js/catalog.js`, `js/storage.js`, `js/price-importer.js`
- `js/menu-generator.js`, `js/product-optimizer.js`, `js/price-comparator.js`, `js/budget-calculator.js`, `js/units.js`
- `database-audit.md`, `docs/architecture-audit.md`, `docs/pricing-sources.md`

В рамках подготовки этого документа приложение, исходные данные, зависимости и инфраструктура не изменялись. Реальная база PostgreSQL не создавалась.
