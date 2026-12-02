CREATE TABLE kopilka.cities (
    id uuid PRIMARY KEY,
    slug text NOT NULL UNIQUE,
    name text NOT NULL,
    country_code char(2) NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
    timezone text NOT NULL,
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, country_code)
);

CREATE TABLE kopilka.stores (
    id text PRIMARY KEY CHECK (id ~ '^[a-z0-9_-]+$'),
    slug text NOT NULL UNIQUE,
    name text NOT NULL,
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE kopilka.store_locations (
    id uuid PRIMARY KEY,
    store_id text NOT NULL REFERENCES kopilka.stores(id) ON DELETE RESTRICT,
    city_id uuid NOT NULL REFERENCES kopilka.cities(id) ON DELETE RESTRICT,
    external_code text,
    name text,
    address text,
    latitude numeric(9,6),
    longitude numeric(9,6),
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, store_id, city_id),
    UNIQUE (store_id, external_code),
    CHECK ((latitude IS NULL) = (longitude IS NULL)),
    CHECK (latitude IS NULL OR latitude BETWEEN -90 AND 90),
    CHECK (longitude IS NULL OR longitude BETWEEN -180 AND 180)
);

CREATE INDEX store_locations_city_store_idx
    ON kopilka.store_locations (city_id, store_id)
    WHERE is_active;
