CREATE TABLE kopilka.app_users (
    id uuid PRIMARY KEY,
    account_status text NOT NULL DEFAULT 'active'
        CHECK (account_status IN ('active', 'deletion_pending', 'deleted')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    CHECK ((account_status = 'deleted') = (deleted_at IS NOT NULL))
);

CREATE INDEX app_users_active_idx
    ON kopilka.app_users (created_at)
    WHERE account_status = 'active';
