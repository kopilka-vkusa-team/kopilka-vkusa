CREATE TABLE kopilka.price_sources (
    id text PRIMARY KEY CHECK (id ~ '^[a-z0-9_-]+$'),
    source_kind text NOT NULL CHECK (source_kind IN ('shared', 'personal')),
    label text NOT NULL,
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, source_kind)
);

CREATE TABLE kopilka.price_import_batches (
    id uuid PRIMARY KEY,
    source_id text NOT NULL,
    source_kind text NOT NULL CHECK (source_kind IN ('shared', 'personal')),
    owner_user_id uuid REFERENCES kopilka.app_users(id) ON DELETE CASCADE,
    store_id text NOT NULL REFERENCES kopilka.stores(id) ON DELETE RESTRICT,
    city_id uuid NOT NULL REFERENCES kopilka.cities(id) ON DELETE RESTRICT,
    store_location_id uuid,
    status text NOT NULL DEFAULT 'staging'
        CHECK (status IN ('staging', 'validated', 'publishing', 'published', 'rejected')),
    rows_total integer NOT NULL DEFAULT 0 CHECK (rows_total BETWEEN 0 AND 5000),
    accepted_rows integer NOT NULL DEFAULT 0 CHECK (accepted_rows BETWEEN 0 AND 5000),
    rejected_rows integer NOT NULL DEFAULT 0 CHECK (rejected_rows BETWEEN 0 AND 5000),
    source_claims jsonb NOT NULL DEFAULT '{}'::jsonb,
    imported_at timestamptz NOT NULL DEFAULT now(),
    published_at timestamptz,
    FOREIGN KEY (source_id, source_kind)
        REFERENCES kopilka.price_sources(id, source_kind) ON DELETE RESTRICT,
    FOREIGN KEY (store_location_id, store_id, city_id)
        REFERENCES kopilka.store_locations(id, store_id, city_id) ON DELETE RESTRICT,
    UNIQUE (id, store_id, city_id),
    UNIQUE (id, owner_user_id, store_id, city_id),
    UNIQUE (id, owner_user_id, source_kind),
    CHECK (
        (source_kind = 'personal' AND owner_user_id IS NOT NULL)
        OR (source_kind = 'shared' AND owner_user_id IS NULL)
    ),
    CHECK (accepted_rows + rejected_rows <= rows_total),
    CHECK ((status = 'published') = (published_at IS NOT NULL))
);

CREATE TABLE kopilka.price_import_rows (
    id uuid PRIMARY KEY,
    batch_id uuid NOT NULL REFERENCES kopilka.price_import_batches(id) ON DELETE CASCADE,
    owner_user_id uuid REFERENCES kopilka.app_users(id) ON DELETE CASCADE,
    source_kind text NOT NULL CHECK (source_kind IN ('shared', 'personal')),
    row_number integer NOT NULL CHECK (row_number BETWEEN 1 AND 5000),
    raw_payload jsonb NOT NULL,
    validation_status text NOT NULL DEFAULT 'pending'
        CHECK (validation_status IN ('pending', 'accepted', 'rejected')),
    validation_errors jsonb NOT NULL DEFAULT '[]'::jsonb
        CHECK (jsonb_typeof(validation_errors) = 'array'),
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (batch_id, owner_user_id, source_kind)
        REFERENCES kopilka.price_import_batches(id, owner_user_id, source_kind) ON DELETE CASCADE,
    UNIQUE (batch_id, row_number),
    UNIQUE (id, batch_id)
);

CREATE TABLE kopilka.price_history (
    id uuid PRIMARY KEY,
    batch_id uuid NOT NULL,
    import_row_id uuid NOT NULL UNIQUE,
    source_id text NOT NULL,
    source_kind text NOT NULL DEFAULT 'shared' CHECK (source_kind = 'shared'),
    store_offer_id uuid NOT NULL,
    store_id text NOT NULL,
    product_id text NOT NULL,
    city_id uuid NOT NULL REFERENCES kopilka.cities(id) ON DELETE RESTRICT,
    store_location_id uuid,
    package_id uuid NOT NULL,
    price numeric(12,2) NOT NULL
        CHECK (price > 0 AND price <= 1000000.00),
    package_quantity numeric(12,3) NOT NULL CHECK (package_quantity > 0),
    package_unit text NOT NULL CHECK (package_unit IN ('g', 'kg', 'ml', 'l', 'pcs')),
    observed_at timestamptz NOT NULL,
    ingested_at timestamptz NOT NULL DEFAULT now(),
    verification_status text NOT NULL DEFAULT 'verified'
        CHECK (verification_status = 'verified'),
    provenance jsonb NOT NULL DEFAULT '{}'::jsonb,
    FOREIGN KEY (batch_id, store_id, city_id)
        REFERENCES kopilka.price_import_batches(id, store_id, city_id) ON DELETE RESTRICT,
    FOREIGN KEY (import_row_id, batch_id)
        REFERENCES kopilka.price_import_rows(id, batch_id) ON DELETE RESTRICT,
    FOREIGN KEY (source_id, source_kind)
        REFERENCES kopilka.price_sources(id, source_kind) ON DELETE RESTRICT,
    FOREIGN KEY (store_offer_id, store_id, product_id, package_id)
        REFERENCES kopilka.store_offers(id, store_id, product_id, package_id) ON DELETE RESTRICT,
    FOREIGN KEY (store_location_id, store_id, city_id)
        REFERENCES kopilka.store_locations(id, store_id, city_id) ON DELETE RESTRICT,
    UNIQUE (id, store_offer_id, store_id, product_id, city_id, package_id)
);

CREATE TABLE kopilka.user_price_history (
    id uuid PRIMARY KEY,
    batch_id uuid NOT NULL,
    import_row_id uuid NOT NULL UNIQUE,
    owner_user_id uuid NOT NULL REFERENCES kopilka.app_users(id) ON DELETE CASCADE,
    source_id text NOT NULL,
    source_kind text NOT NULL DEFAULT 'personal' CHECK (source_kind = 'personal'),
    store_offer_id uuid NOT NULL,
    store_id text NOT NULL,
    product_id text NOT NULL,
    city_id uuid NOT NULL REFERENCES kopilka.cities(id) ON DELETE RESTRICT,
    store_location_id uuid,
    package_id uuid NOT NULL,
    price numeric(12,2) NOT NULL
        CHECK (price > 0 AND price <= 1000000.00),
    package_quantity numeric(12,3) NOT NULL CHECK (package_quantity > 0),
    package_unit text NOT NULL CHECK (package_unit IN ('g', 'kg', 'ml', 'l', 'pcs')),
    claimed_observed_at timestamptz,
    ingested_at timestamptz NOT NULL DEFAULT now(),
    provenance jsonb NOT NULL DEFAULT '{}'::jsonb,
    FOREIGN KEY (batch_id, owner_user_id, store_id, city_id)
        REFERENCES kopilka.price_import_batches(id, owner_user_id, store_id, city_id)
        ON DELETE CASCADE,
    FOREIGN KEY (import_row_id, batch_id)
        REFERENCES kopilka.price_import_rows(id, batch_id) ON DELETE CASCADE,
    FOREIGN KEY (source_id, source_kind)
        REFERENCES kopilka.price_sources(id, source_kind) ON DELETE RESTRICT,
    FOREIGN KEY (store_offer_id, store_id, product_id, package_id)
        REFERENCES kopilka.store_offers(id, store_id, product_id, package_id) ON DELETE RESTRICT,
    FOREIGN KEY (store_location_id, store_id, city_id)
        REFERENCES kopilka.store_locations(id, store_id, city_id) ON DELETE RESTRICT,
    UNIQUE (id, owner_user_id, store_offer_id, store_id, product_id, city_id, package_id)
);

CREATE TABLE kopilka.demo_price_sets (
    id uuid PRIMARY KEY,
    set_key text NOT NULL UNIQUE,
    label text NOT NULL,
    currency char(3) NOT NULL DEFAULT 'RUB' CHECK (currency = 'RUB'),
    source_manifest jsonb NOT NULL CHECK (jsonb_typeof(source_manifest) = 'object'),
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, currency)
);

CREATE TABLE kopilka.demo_price_set_items (
    id uuid PRIMARY KEY,
    set_id uuid NOT NULL REFERENCES kopilka.demo_price_sets(id) ON DELETE RESTRICT,
    store_offer_id uuid NOT NULL,
    store_id text NOT NULL,
    product_id text NOT NULL,
    package_id uuid NOT NULL,
    price numeric(12,2) NOT NULL
        CHECK (price > 0 AND price <= 1000000.00),
    package_quantity numeric(12,3) NOT NULL CHECK (package_quantity > 0),
    package_unit text NOT NULL CHECK (package_unit IN ('g', 'kg', 'ml', 'l', 'pcs')),
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (store_offer_id, store_id, product_id, package_id)
        REFERENCES kopilka.store_offers(id, store_id, product_id, package_id) ON DELETE RESTRICT,
    UNIQUE (set_id, store_offer_id),
    UNIQUE (id, store_offer_id, store_id, product_id, package_id)
);

CREATE TABLE kopilka.pricing_policy (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    verified_freshness interval NOT NULL DEFAULT interval '24 hours'
        CHECK (verified_freshness > interval '0 seconds'
            AND verified_freshness <= interval '365 days'),
    updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO kopilka.pricing_policy (singleton) VALUES (true);

CREATE INDEX price_history_offer_city_observed_idx
    ON kopilka.price_history (store_offer_id, city_id, observed_at DESC);
CREATE INDEX user_price_history_owner_offer_idx
    ON kopilka.user_price_history (owner_user_id, store_offer_id, ingested_at DESC);
CREATE INDEX price_import_batches_owner_idx
    ON kopilka.price_import_batches (owner_user_id, imported_at DESC)
    WHERE owner_user_id IS NOT NULL;
