CREATE TABLE kopilka.user_settings (
    user_id uuid PRIMARY KEY REFERENCES kopilka.app_users(id) ON DELETE CASCADE,
    daily_budget_per_person numeric(12,2) NOT NULL
        CHECK (daily_budget_per_person > 0 AND daily_budget_per_person <= 100000),
    people integer NOT NULL CHECK (people BETWEEN 1 AND 10),
    days integer NOT NULL CHECK (days BETWEEN 1 AND 31),
    city_id uuid REFERENCES kopilka.cities(id) ON DELETE RESTRICT,
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE kopilka.user_stock (
    user_id uuid NOT NULL REFERENCES kopilka.app_users(id) ON DELETE CASCADE,
    product_id text NOT NULL REFERENCES kopilka.products(id) ON DELETE RESTRICT,
    quantity numeric(12,3) NOT NULL CHECK (quantity > 0),
    unit text NOT NULL CHECK (unit IN ('g', 'kg', 'ml', 'l', 'pcs')),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, product_id)
);

CREATE TABLE kopilka.user_menus (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES kopilka.app_users(id) ON DELETE CASCADE,
    city_id uuid NOT NULL REFERENCES kopilka.cities(id) ON DELETE RESTRICT,
    people integer NOT NULL CHECK (people BETWEEN 1 AND 10),
    days integer NOT NULL CHECK (days BETWEEN 1 AND 31),
    daily_budget_per_person numeric(12,2) NOT NULL
        CHECK (daily_budget_per_person > 0 AND daily_budget_per_person <= 100000),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, user_id),
    UNIQUE (id, user_id, city_id),
    CHECK (daily_budget_per_person * people * days <= 31000000.00)
);

CREATE TABLE kopilka.user_menu_meals (
    id uuid PRIMARY KEY,
    menu_id uuid NOT NULL,
    user_id uuid NOT NULL,
    day_number integer NOT NULL CHECK (day_number BETWEEN 1 AND 31),
    meal_type text NOT NULL CHECK (meal_type IN ('breakfast', 'lunch', 'dinner')),
    recipe_version_id uuid NOT NULL
        REFERENCES kopilka.recipe_versions(id) ON DELETE RESTRICT,
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (menu_id, user_id)
        REFERENCES kopilka.user_menus(id, user_id) ON DELETE CASCADE,
    UNIQUE (menu_id, day_number, meal_type),
    UNIQUE (id, menu_id, user_id, recipe_version_id)
);

CREATE INDEX user_stock_user_idx ON kopilka.user_stock (user_id);
CREATE INDEX user_menus_user_created_idx ON kopilka.user_menus (user_id, created_at DESC);
