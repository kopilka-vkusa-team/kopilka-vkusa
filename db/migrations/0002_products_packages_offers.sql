CREATE TABLE kopilka.products (
    id text PRIMARY KEY CHECK (id ~ '^[a-z0-9_-]+$'),
    name text NOT NULL,
    base_unit text NOT NULL CHECK (base_unit IN ('g', 'ml', 'pcs')),
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, base_unit)
);

CREATE TABLE kopilka.product_packages (
    id uuid PRIMARY KEY,
    product_id text NOT NULL,
    package_quantity numeric(12,3) NOT NULL CHECK (package_quantity > 0),
    package_unit text NOT NULL CHECK (package_unit IN ('g', 'kg', 'ml', 'l', 'pcs')),
    base_quantity numeric(12,3) NOT NULL CHECK (base_quantity > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (product_id) REFERENCES kopilka.products(id) ON DELETE RESTRICT,
    UNIQUE (id, product_id),
    UNIQUE (product_id, package_quantity, package_unit)
);

CREATE TABLE kopilka.store_offers (
    id uuid PRIMARY KEY,
    store_id text NOT NULL REFERENCES kopilka.stores(id) ON DELETE RESTRICT,
    product_id text NOT NULL REFERENCES kopilka.products(id) ON DELETE RESTRICT,
    package_id uuid NOT NULL,
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (package_id, product_id)
        REFERENCES kopilka.product_packages(id, product_id) ON DELETE RESTRICT,
    UNIQUE (id, store_id),
    UNIQUE (id, store_id, product_id),
    UNIQUE (id, store_id, product_id, package_id),
    UNIQUE (store_id, product_id, package_id)
);

CREATE INDEX store_offers_product_store_idx
    ON kopilka.store_offers (product_id, store_id)
    WHERE is_active;
