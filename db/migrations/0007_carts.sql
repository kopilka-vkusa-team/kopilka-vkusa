CREATE TABLE kopilka.shopping_carts (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES kopilka.app_users(id) ON DELETE CASCADE,
    source_menu_id uuid,
    city_id uuid NOT NULL REFERENCES kopilka.cities(id) ON DELETE RESTRICT,
    pricing_mode text NOT NULL CHECK (pricing_mode IN ('demo', 'verified', 'personal')),
    people integer NOT NULL CHECK (people BETWEEN 1 AND 10),
    days integer NOT NULL CHECK (days BETWEEN 1 AND 31),
    daily_budget_per_person numeric(12,2) NOT NULL
        CHECK (daily_budget_per_person > 0 AND daily_budget_per_person <= 100000),
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (source_menu_id, user_id)
        REFERENCES kopilka.user_menus(id, user_id)
        ON DELETE SET NULL (source_menu_id),
    UNIQUE (id, user_id),
    UNIQUE (id, user_id, city_id)
);

CREATE TABLE kopilka.shopping_cart_items (
    id uuid PRIMARY KEY,
    cart_id uuid NOT NULL,
    user_id uuid NOT NULL,
    product_id text NOT NULL REFERENCES kopilka.products(id) ON DELETE RESTRICT,
    required_quantity numeric(12,3) NOT NULL CHECK (required_quantity >= 0),
    pantry_quantity numeric(12,3) NOT NULL DEFAULT 0 CHECK (pantry_quantity >= 0),
    purchase_quantity numeric(12,3) NOT NULL CHECK (purchase_quantity >= 0),
    unit text NOT NULL CHECK (unit IN ('g', 'kg', 'ml', 'l', 'pcs')),
    product_name_snapshot text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (cart_id, user_id)
        REFERENCES kopilka.shopping_carts(id, user_id) ON DELETE CASCADE,
    UNIQUE (id, cart_id, user_id, product_id),
    CHECK (purchase_quantity = greatest(required_quantity - pantry_quantity, 0))
);

CREATE TABLE kopilka.cart_scenarios (
    id uuid PRIMARY KEY,
    cart_id uuid NOT NULL,
    user_id uuid NOT NULL,
    city_id uuid NOT NULL,
    scenario_type text NOT NULL CHECK (scenario_type IN ('pyaterochka', 'magnit', 'mixed')),
    checkout_total numeric(12,2) NOT NULL DEFAULT 0
        CHECK (checkout_total BETWEEN 0 AND 1000000000.00),
    used_cost numeric(12,2) NOT NULL DEFAULT 0
        CHECK (used_cost BETWEEN 0 AND 1000000000.00),
    leftover_cost numeric(12,2) NOT NULL DEFAULT 0
        CHECK (leftover_cost BETWEEN 0 AND 1000000000.00),
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (cart_id, user_id, city_id)
        REFERENCES kopilka.shopping_carts(id, user_id, city_id) ON DELETE CASCADE,
    UNIQUE (id, cart_id, user_id, city_id),
    UNIQUE (id, cart_id, user_id),
    CHECK (used_cost + leftover_cost = checkout_total)
);

CREATE TABLE kopilka.cart_scenario_items (
    id uuid PRIMARY KEY,
    scenario_id uuid NOT NULL,
    cart_id uuid NOT NULL,
    user_id uuid NOT NULL,
    city_id uuid NOT NULL,
    cart_item_id uuid NOT NULL,
    product_id text NOT NULL,
    store_offer_id uuid,
    store_id text,
    package_id uuid,
    price_kind text CHECK (price_kind IN ('demo', 'verified', 'personal')),
    demo_price_set_item_id uuid,
    price_history_id uuid,
    user_price_history_id uuid,
    package_count integer NOT NULL DEFAULT 0
        CHECK (package_count BETWEEN 0 AND 10000),
    purchase_quantity numeric(12,3) NOT NULL CHECK (purchase_quantity >= 0),
    package_quantity numeric(12,3),
    package_unit text CHECK (package_unit IN ('g', 'kg', 'ml', 'l', 'pcs')),
    package_price numeric(12,2)
        CHECK (package_price IS NULL OR package_price BETWEEN 0.01 AND 1000000.00),
    checkout_cost numeric(12,2) NOT NULL DEFAULT 0
        CHECK (checkout_cost BETWEEN 0 AND 1000000000.00),
    used_cost numeric(12,2) NOT NULL DEFAULT 0
        CHECK (used_cost BETWEEN 0 AND 1000000000.00),
    leftover_cost numeric(12,2) NOT NULL DEFAULT 0
        CHECK (leftover_cost BETWEEN 0 AND 1000000000.00),
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (scenario_id, cart_id, user_id, city_id)
        REFERENCES kopilka.cart_scenarios(id, cart_id, user_id, city_id) ON DELETE CASCADE,
    FOREIGN KEY (cart_item_id, cart_id, user_id, product_id)
        REFERENCES kopilka.shopping_cart_items(id, cart_id, user_id, product_id)
        ON DELETE CASCADE,
    FOREIGN KEY (store_offer_id, store_id, product_id, package_id)
        REFERENCES kopilka.store_offers(id, store_id, product_id, package_id)
        ON DELETE RESTRICT,
    FOREIGN KEY (price_history_id, store_offer_id, store_id, product_id, city_id, package_id)
        REFERENCES kopilka.price_history(
            id, store_offer_id, store_id, product_id, city_id, package_id
        ) ON DELETE RESTRICT,
    FOREIGN KEY (
        user_price_history_id, user_id, store_offer_id, store_id, product_id, city_id, package_id
    ) REFERENCES kopilka.user_price_history(
        id, owner_user_id, store_offer_id, store_id, product_id, city_id, package_id
    ) ON DELETE RESTRICT,
    FOREIGN KEY (demo_price_set_item_id, store_offer_id, store_id, product_id, package_id)
        REFERENCES kopilka.demo_price_set_items(
            id, store_offer_id, store_id, product_id, package_id
        ) ON DELETE RESTRICT,
    UNIQUE (id, scenario_id, cart_id, user_id, city_id),
    CHECK (
        (
            purchase_quantity > 0
            AND store_offer_id IS NOT NULL
            AND store_id IS NOT NULL
            AND package_id IS NOT NULL
            AND package_count BETWEEN 1 AND 10000
            AND package_quantity > 0
            AND package_unit IS NOT NULL
            AND package_price IS NOT NULL
            AND price_kind IS NOT NULL
            AND num_nonnulls(demo_price_set_item_id, price_history_id, user_price_history_id) = 1
            AND (
                (price_kind = 'demo' AND demo_price_set_item_id IS NOT NULL)
                OR (price_kind = 'verified' AND price_history_id IS NOT NULL)
                OR (price_kind = 'personal' AND user_price_history_id IS NOT NULL)
            )
        )
        OR
        (
            purchase_quantity = 0
            AND store_offer_id IS NULL
            AND store_id IS NULL
            AND package_id IS NULL
            AND package_count = 0
            AND package_quantity IS NULL
            AND package_unit IS NULL
            AND package_price IS NULL
            AND price_kind IS NULL
            AND num_nonnulls(demo_price_set_item_id, price_history_id, user_price_history_id) = 0
            AND checkout_cost = 0
            AND used_cost = 0
            AND leftover_cost = 0
        )
    ),
    CHECK (used_cost + leftover_cost = checkout_cost)
);

CREATE INDEX shopping_carts_user_created_idx
    ON kopilka.shopping_carts (user_id, created_at DESC);
CREATE INDEX cart_scenarios_cart_idx
    ON kopilka.cart_scenarios (cart_id);
CREATE INDEX cart_scenario_items_scenario_idx
    ON kopilka.cart_scenario_items (scenario_id, product_id);
