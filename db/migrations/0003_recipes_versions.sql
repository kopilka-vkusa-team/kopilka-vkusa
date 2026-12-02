CREATE TABLE kopilka.recipes (
    id text PRIMARY KEY CHECK (id ~ '^[a-z0-9_-]+$'),
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE kopilka.recipe_versions (
    id uuid PRIMARY KEY,
    recipe_id text NOT NULL REFERENCES kopilka.recipes(id) ON DELETE RESTRICT,
    version_number integer NOT NULL CHECK (version_number > 0),
    name text NOT NULL,
    meal_type text NOT NULL CHECK (meal_type IN ('breakfast', 'lunch', 'dinner')),
    servings integer NOT NULL CHECK (servings BETWEEN 1 AND 100),
    prep_minutes integer NOT NULL CHECK (prep_minutes BETWEEN 1 AND 1440),
    status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
    created_at timestamptz NOT NULL DEFAULT now(),
    published_at timestamptz,
    UNIQUE (recipe_id, version_number),
    UNIQUE (id, recipe_id, meal_type),
    CHECK ((status = 'published') = (published_at IS NOT NULL))
);

CREATE TABLE kopilka.recipe_ingredients (
    id uuid PRIMARY KEY,
    recipe_version_id uuid NOT NULL
        REFERENCES kopilka.recipe_versions(id) ON DELETE RESTRICT,
    product_id text NOT NULL REFERENCES kopilka.products(id) ON DELETE RESTRICT,
    quantity numeric(12,3) NOT NULL CHECK (quantity > 0),
    unit text NOT NULL CHECK (unit IN ('g', 'kg', 'ml', 'l', 'pcs')),
    position integer NOT NULL CHECK (position > 0),
    UNIQUE (recipe_version_id, position)
);

CREATE TABLE kopilka.recipe_steps (
    id uuid PRIMARY KEY,
    recipe_version_id uuid NOT NULL
        REFERENCES kopilka.recipe_versions(id) ON DELETE RESTRICT,
    step_number integer NOT NULL CHECK (step_number > 0),
    instruction text NOT NULL CHECK (length(trim(instruction)) > 0),
    UNIQUE (recipe_version_id, step_number)
);

CREATE INDEX recipe_versions_published_idx
    ON kopilka.recipe_versions (recipe_id, version_number DESC)
    WHERE status = 'published';
