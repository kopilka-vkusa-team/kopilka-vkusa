DO $$
DECLARE
    missing_role text;
BEGIN
    IF current_user <> 'kopilka_owner' THEN
        RAISE EXCEPTION '0008 must run after SET ROLE kopilka_owner';
    END IF;

    SELECT required.role_name
    INTO missing_role
    FROM unnest(ARRAY[
        'kopilka_owner', 'kopilka_migrator', 'api_runtime',
        'api_worker', 'catalog_moderator'
    ]) AS required(role_name)
    LEFT JOIN pg_roles AS roles ON roles.rolname = required.role_name
    WHERE roles.rolname IS NULL
    LIMIT 1;

    IF missing_role IS NOT NULL THEN
        RAISE EXCEPTION 'Required bootstrap role is missing: %', missing_role;
    END IF;
END;
$$;

CREATE FUNCTION kopilka.current_app_user_id()
RETURNS uuid
LANGUAGE sql
STABLE
PARALLEL SAFE
AS $$
    SELECT CASE
        WHEN current_setting('app.user_id', true)
            ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN current_setting('app.user_id', true)::uuid
        ELSE NULL
    END
$$;

CREATE FUNCTION kopilka.guard_product_package()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, kopilka
AS $$
DECLARE
    base_unit_value text;
    factor numeric;
    expected_base numeric;
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF EXISTS (SELECT 1 FROM kopilka.store_offers o WHERE o.package_id = OLD.id) THEN
            RAISE EXCEPTION 'A package referenced by a store offer is immutable'
                USING ERRCODE = '23514';
        END IF;
        RETURN OLD;
    END IF;

    IF TG_OP = 'UPDATE' AND EXISTS (
        SELECT 1 FROM kopilka.store_offers o WHERE o.package_id = OLD.id
    ) THEN
        RAISE EXCEPTION 'A package referenced by a store offer is immutable'
            USING ERRCODE = '23514';
    END IF;

    SELECT p.base_unit INTO base_unit_value
    FROM kopilka.products p
    WHERE p.id = NEW.product_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unknown product %', NEW.product_id USING ERRCODE = '23503';
    END IF;

    factor := CASE
        WHEN base_unit_value = 'g' AND NEW.package_unit = 'g' THEN 1
        WHEN base_unit_value = 'g' AND NEW.package_unit = 'kg' THEN 1000
        WHEN base_unit_value = 'ml' AND NEW.package_unit = 'ml' THEN 1
        WHEN base_unit_value = 'ml' AND NEW.package_unit = 'l' THEN 1000
        WHEN base_unit_value = 'pcs' AND NEW.package_unit = 'pcs' THEN 1
        ELSE NULL
    END;

    IF factor IS NULL THEN
        RAISE EXCEPTION 'Package unit % is incompatible with product base unit %',
            NEW.package_unit, base_unit_value USING ERRCODE = '23514';
    END IF;

    expected_base := NEW.package_quantity * factor;
    IF NEW.base_quantity <> expected_base THEN
        RAISE EXCEPTION 'base_quantity must equal package quantity in product base units'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER product_packages_guard
BEFORE INSERT OR UPDATE OR DELETE ON kopilka.product_packages
FOR EACH ROW EXECUTE FUNCTION kopilka.guard_product_package();

CREATE FUNCTION kopilka.guard_recipe_version()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, kopilka
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.status <> 'draft' THEN
            RAISE EXCEPTION 'Recipe versions must be created as draft'
                USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
    END IF;

    IF OLD.status = 'published' THEN
        RAISE EXCEPTION 'Published recipe versions are immutable'
            USING ERRCODE = '23514';
    END IF;

    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;

    IF NEW.status = 'published' THEN
        IF (NEW.id, NEW.recipe_id, NEW.version_number, NEW.name, NEW.meal_type,
            NEW.servings, NEW.prep_minutes, NEW.created_at)
           IS DISTINCT FROM
           (OLD.id, OLD.recipe_id, OLD.version_number, OLD.name, OLD.meal_type,
            OLD.servings, OLD.prep_minutes, OLD.created_at) THEN
            RAISE EXCEPTION 'Publish transition cannot change recipe content'
                USING ERRCODE = '23514';
        END IF;

        IF NOT EXISTS (
            SELECT 1 FROM kopilka.recipe_ingredients i
            WHERE i.recipe_version_id = OLD.id
        ) OR NOT EXISTS (
            SELECT 1 FROM kopilka.recipe_steps s
            WHERE s.recipe_version_id = OLD.id
        ) THEN
            RAISE EXCEPTION 'A recipe version needs ingredients and steps before publication'
                USING ERRCODE = '23514';
        END IF;
        NEW.published_at := COALESCE(NEW.published_at, clock_timestamp());
    ELSIF NEW.status <> 'draft' OR NEW.published_at IS NOT NULL THEN
        RAISE EXCEPTION 'Only draft-to-published transition is allowed'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER recipe_versions_guard
BEFORE INSERT OR UPDATE OR DELETE ON kopilka.recipe_versions
FOR EACH ROW EXECUTE FUNCTION kopilka.guard_recipe_version();

CREATE FUNCTION kopilka.guard_recipe_child()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, kopilka
AS $$
DECLARE
    version_id uuid;
    version_status text;
    product_unit text;
    unit_factor numeric;
BEGIN
    version_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.recipe_version_id
                       ELSE NEW.recipe_version_id END;

    SELECT rv.status INTO version_status
    FROM kopilka.recipe_versions rv
    WHERE rv.id = version_id
    FOR KEY SHARE;

    IF version_status IS NULL THEN
        RAISE EXCEPTION 'Recipe version does not exist: %', version_id
            USING ERRCODE = '23503';
    END IF;
    IF version_status = 'published' THEN
        RAISE EXCEPTION 'Contents of a published recipe version are immutable'
            USING ERRCODE = '23514';
    END IF;

    IF TG_TABLE_NAME = 'recipe_ingredients' AND TG_OP <> 'DELETE' THEN
        SELECT p.base_unit INTO product_unit
        FROM kopilka.products p
        WHERE p.id = NEW.product_id;
        unit_factor := CASE
            WHEN product_unit = 'g' AND NEW.unit IN ('g', 'kg') THEN 1
            WHEN product_unit = 'ml' AND NEW.unit IN ('ml', 'l') THEN 1
            WHEN product_unit = 'pcs' AND NEW.unit = 'pcs' THEN 1
            ELSE NULL
        END;
        IF unit_factor IS NULL THEN
            RAISE EXCEPTION 'Ingredient unit % is incompatible with product %',
                NEW.unit, NEW.product_id USING ERRCODE = '23514';
        END IF;
    END IF;

    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER recipe_ingredients_guard
BEFORE INSERT OR UPDATE OR DELETE ON kopilka.recipe_ingredients
FOR EACH ROW EXECUTE FUNCTION kopilka.guard_recipe_child();

CREATE TRIGGER recipe_steps_guard
BEFORE INSERT OR UPDATE OR DELETE ON kopilka.recipe_steps
FOR EACH ROW EXECUTE FUNCTION kopilka.guard_recipe_child();

CREATE FUNCTION kopilka.guard_user_stock()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, kopilka
AS $$
DECLARE
    base_unit_value text;
BEGIN
    SELECT p.base_unit INTO base_unit_value
    FROM kopilka.products p WHERE p.id = NEW.product_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unknown stock product %', NEW.product_id
            USING ERRCODE = '23503';
    END IF;
    IF NOT (
        (base_unit_value = 'g' AND NEW.unit IN ('g', 'kg'))
        OR (base_unit_value = 'ml' AND NEW.unit IN ('ml', 'l'))
        OR (base_unit_value = 'pcs' AND NEW.unit = 'pcs')
    ) THEN
        RAISE EXCEPTION 'Stock unit % is incompatible with product base unit %',
            NEW.unit, base_unit_value USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER user_stock_guard
BEFORE INSERT OR UPDATE ON kopilka.user_stock
FOR EACH ROW EXECUTE FUNCTION kopilka.guard_user_stock();

CREATE FUNCTION kopilka.guard_menu_meal()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, kopilka
AS $$
DECLARE
    version_status text;
    version_meal_type text;
    menu_days integer;
BEGIN
    SELECT rv.status, rv.meal_type
    INTO version_status, version_meal_type
    FROM kopilka.recipe_versions rv
    WHERE rv.id = NEW.recipe_version_id;

    SELECT m.days INTO menu_days
    FROM kopilka.user_menus m
    WHERE m.id = NEW.menu_id AND m.user_id = NEW.user_id;

    IF version_status IS DISTINCT FROM 'published'
       OR version_meal_type IS DISTINCT FROM NEW.meal_type THEN
        RAISE EXCEPTION 'Menu meal must reference a published recipe version of the same meal type'
            USING ERRCODE = '23514';
    END IF;
    IF menu_days IS NULL OR NEW.day_number > menu_days THEN
        RAISE EXCEPTION 'Menu day is outside the configured plan'
            USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER user_menu_meals_guard
BEFORE INSERT OR UPDATE ON kopilka.user_menu_meals
FOR EACH ROW EXECUTE FUNCTION kopilka.guard_menu_meal();

CREATE FUNCTION kopilka.guard_price_history()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, kopilka
AS $$
DECLARE
    batch_kind text;
    batch_owner uuid;
    batch_status text;
    batch_source_id text;
    source_kind_value text;
    import_row_status text;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'Price history is append-only'
            USING ERRCODE = '23514';
    END IF;

    SELECT b.source_kind, b.owner_user_id, b.status, b.source_id
    INTO batch_kind, batch_owner, batch_status, batch_source_id
    FROM kopilka.price_import_batches b
    WHERE b.id = NEW.batch_id
    FOR KEY SHARE;

    SELECT s.source_kind INTO source_kind_value
    FROM kopilka.price_sources s WHERE s.id = NEW.source_id;
    SELECT r.validation_status INTO import_row_status
    FROM kopilka.price_import_rows r
    WHERE r.id = NEW.import_row_id AND r.batch_id = NEW.batch_id;

    IF batch_kind IS DISTINCT FROM 'shared'
       OR batch_owner IS NOT NULL
       OR batch_status <> 'publishing'
       OR batch_source_id IS DISTINCT FROM NEW.source_id
       OR source_kind_value IS DISTINCT FROM 'shared'
       OR import_row_status IS DISTINCT FROM 'accepted'
       OR NEW.observed_at > clock_timestamp() THEN
        RAISE EXCEPTION 'Only validated shared observations may be published'
            USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER price_history_guard
BEFORE INSERT OR UPDATE OR DELETE ON kopilka.price_history
FOR EACH ROW EXECUTE FUNCTION kopilka.guard_price_history();

CREATE FUNCTION kopilka.guard_user_price_history()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, kopilka
AS $$
DECLARE
    batch_kind text;
    batch_owner uuid;
    batch_source_id text;
    batch_status text;
    import_row_status text;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'Personal price history is append-only'
            USING ERRCODE = '23514';
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    SELECT b.source_kind, b.owner_user_id, b.source_id, b.status
    INTO batch_kind, batch_owner, batch_source_id, batch_status
    FROM kopilka.price_import_batches b
    WHERE b.id = NEW.batch_id FOR KEY SHARE;
    SELECT r.validation_status INTO import_row_status
    FROM kopilka.price_import_rows r
    WHERE r.id = NEW.import_row_id AND r.batch_id = NEW.batch_id
      AND r.owner_user_id = NEW.owner_user_id AND r.source_kind = 'personal';
    IF batch_kind IS DISTINCT FROM 'personal'
       OR batch_owner IS DISTINCT FROM NEW.owner_user_id
       OR batch_source_id IS DISTINCT FROM NEW.source_id
       OR batch_status <> 'validated'
       OR import_row_status IS DISTINCT FROM 'accepted' THEN
        RAISE EXCEPTION 'Personal price must belong to its private import batch owner'
            USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER user_price_history_guard
BEFORE INSERT OR UPDATE OR DELETE ON kopilka.user_price_history
FOR EACH ROW EXECUTE FUNCTION kopilka.guard_user_price_history();

CREATE FUNCTION kopilka.guard_price_import_row()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, kopilka
AS $$
DECLARE
    expected_owner uuid;
    expected_kind text;
    expected_total integer;
    batch_status text;
    target_batch_id uuid;
    target_owner_id uuid;
    target_source_kind text;
    target_row_number integer;
BEGIN
    target_batch_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.batch_id ELSE NEW.batch_id END;
    target_owner_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.owner_user_id ELSE NEW.owner_user_id END;
    target_source_kind := CASE WHEN TG_OP = 'DELETE' THEN OLD.source_kind ELSE NEW.source_kind END;
    target_row_number := CASE WHEN TG_OP = 'DELETE' THEN OLD.row_number ELSE NEW.row_number END;

    SELECT b.owner_user_id, b.source_kind, b.rows_total, b.status
    INTO expected_owner, expected_kind, expected_total, batch_status
    FROM kopilka.price_import_batches b
    WHERE b.id = target_batch_id
    FOR KEY SHARE;

    IF NOT FOUND AND TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    IF NOT FOUND OR target_owner_id IS DISTINCT FROM expected_owner
       OR target_source_kind IS DISTINCT FROM expected_kind
       OR target_row_number > expected_total
       OR batch_status <> 'staging' THEN
        RAISE EXCEPTION 'Import row does not match an editable batch'
            USING ERRCODE = '23514';
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER price_import_rows_guard
BEFORE INSERT OR UPDATE OR DELETE ON kopilka.price_import_rows
FOR EACH ROW EXECUTE FUNCTION kopilka.guard_price_import_row();

CREATE FUNCTION kopilka.guard_price_batch()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, kopilka
AS $$
DECLARE
    history_count bigint;
    staging_count bigint;
    accepted_count bigint;
    rejected_count bigint;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.status <> 'staging' OR NEW.published_at IS NOT NULL
           OR NEW.accepted_rows <> 0 OR NEW.rejected_rows <> 0 THEN
            RAISE EXCEPTION 'Price batches must be created in staging state'
                USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
    END IF;

    IF TG_OP = 'DELETE' THEN
        IF OLD.source_kind = 'shared' AND OLD.status = 'published' THEN
            RAISE EXCEPTION 'Published shared import batches are immutable'
                USING ERRCODE = '23514';
        END IF;
        RETURN OLD;
    END IF;

    IF OLD.status = 'published' THEN
        RAISE EXCEPTION 'Published import batches are immutable'
            USING ERRCODE = '23514';
    END IF;

    IF (NEW.id, NEW.source_id, NEW.source_kind, NEW.owner_user_id,
        NEW.store_id, NEW.city_id, NEW.store_location_id, NEW.imported_at,
        NEW.rows_total, NEW.source_claims)
       IS DISTINCT FROM
       (OLD.id, OLD.source_id, OLD.source_kind, OLD.owner_user_id,
        OLD.store_id, OLD.city_id, OLD.store_location_id, OLD.imported_at,
        OLD.rows_total, OLD.source_claims) THEN
        RAISE EXCEPTION 'Import batch identity and provenance are immutable'
            USING ERRCODE = '23514';
    END IF;

    IF (NEW.accepted_rows, NEW.rejected_rows)
       IS DISTINCT FROM (OLD.accepted_rows, OLD.rejected_rows)
       AND NOT (OLD.status = 'staging' AND NEW.status = 'validated') THEN
        RAISE EXCEPTION 'Batch row counters can only be finalized once during validation'
            USING ERRCODE = '23514';
    END IF;

    IF NOT (
        (OLD.status = 'staging' AND NEW.status IN ('validated', 'rejected'))
        OR (OLD.status = 'validated' AND NEW.status IN ('publishing', 'rejected'))
        OR (OLD.status = 'publishing' AND NEW.status IN ('published', 'rejected'))
        OR OLD.status = NEW.status
    ) THEN
        RAISE EXCEPTION 'Invalid import batch status transition: % -> %',
            OLD.status, NEW.status USING ERRCODE = '23514';
    END IF;
    IF NEW.status = 'published' THEN
        IF NEW.source_kind <> 'shared' OR NEW.owner_user_id IS NOT NULL
           OR NEW.rows_total = 0 OR NEW.rejected_rows <> 0
           OR NEW.accepted_rows <> NEW.rows_total THEN
            RAISE EXCEPTION 'Shared batches must publish all rows atomically'
                USING ERRCODE = '23514';
        END IF;
        SELECT count(*) INTO history_count
        FROM kopilka.price_history h WHERE h.batch_id = NEW.id;
        IF history_count <> NEW.rows_total THEN
            RAISE EXCEPTION 'Published batch row count does not match verified history'
                USING ERRCODE = '23514';
        END IF;
        NEW.published_at := COALESCE(NEW.published_at, clock_timestamp());
    END IF;

    IF OLD.status = 'publishing' AND NEW.status = 'rejected' THEN
        SELECT count(*) INTO history_count
        FROM kopilka.price_history h WHERE h.batch_id = NEW.id;
        IF history_count <> 0 THEN
            RAISE EXCEPTION 'A partially materialized shared batch must be rolled back'
                USING ERRCODE = '23514';
        END IF;
    END IF;

    IF NEW.status = 'validated' THEN
        SELECT count(*),
               count(*) FILTER (WHERE r.validation_status = 'accepted'),
               count(*) FILTER (WHERE r.validation_status = 'rejected')
        INTO staging_count, accepted_count, rejected_count
        FROM kopilka.price_import_rows r WHERE r.batch_id = NEW.id;
        IF staging_count <> NEW.rows_total
           OR accepted_count <> NEW.accepted_rows
           OR rejected_count <> NEW.rejected_rows
           OR NEW.accepted_rows + NEW.rejected_rows <> NEW.rows_total THEN
            RAISE EXCEPTION 'Validated batch counters do not match its staged rows'
                USING ERRCODE = '23514';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER price_import_batches_guard
BEFORE INSERT OR UPDATE OR DELETE ON kopilka.price_import_batches
FOR EACH ROW EXECUTE FUNCTION kopilka.guard_price_batch();

CREATE FUNCTION kopilka.require_terminal_price_batch()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, kopilka
AS $$
DECLARE
    final_status text;
BEGIN
    SELECT b.status INTO final_status
    FROM kopilka.price_import_batches b
    WHERE b.id = NEW.id;
    IF final_status = 'publishing' THEN
        RAISE EXCEPTION 'Shared price publication must complete in one transaction'
            USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER price_import_batch_terminal
AFTER INSERT OR UPDATE ON kopilka.price_import_batches
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION kopilka.require_terminal_price_batch();

CREATE FUNCTION kopilka.guard_cart_scenario_item()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, kopilka
AS $$
DECLARE
    cart_mode text;
    scenario_kind text;
    product_base_unit text;
    offer_active boolean;
    base_quantity numeric;
    package_quantity_value numeric;
    package_unit_value text;
    selected_price numeric;
    selected_base_quantity numeric;
    selected_package_quantity numeric;
    selected_package_unit text;
    observed_time timestamptz;
    fresh_for interval;
    expected_checkout numeric;
    expected_used numeric;
BEGIN
    SELECT c.pricing_mode, s.scenario_type
    INTO cart_mode, scenario_kind
    FROM kopilka.shopping_carts c
    JOIN kopilka.cart_scenarios s
      ON s.cart_id = c.id AND s.user_id = c.user_id AND s.city_id = c.city_id
    WHERE c.id = NEW.cart_id AND c.user_id = NEW.user_id
      AND s.id = NEW.scenario_id;

    IF cart_mode IS NULL THEN
        RAISE EXCEPTION 'Cart scenario does not match its cart'
            USING ERRCODE = '23503';
    END IF;

    IF NEW.purchase_quantity = 0 THEN
        RETURN NEW;
    END IF;

    IF NOT (
        (cart_mode = 'demo' AND NEW.price_kind = 'demo')
        OR (cart_mode = 'verified' AND NEW.price_kind = 'verified')
        OR (cart_mode = 'personal' AND NEW.price_kind = 'personal')
    ) THEN
        RAISE EXCEPTION 'Cart pricing_mode and price source kind do not match'
            USING ERRCODE = '23514';
    END IF;
    IF scenario_kind = 'pyaterochka' AND NEW.store_id <> 'pyaterochka'
       OR scenario_kind = 'magnit' AND NEW.store_id <> 'magnit' THEN
        RAISE EXCEPTION 'Store-specific scenario contains another store offer'
            USING ERRCODE = '23514';
    END IF;

    SELECT product.base_unit, p.base_quantity, p.package_quantity, p.package_unit,
           o.is_active
    INTO product_base_unit, base_quantity, package_quantity_value, package_unit_value,
         offer_active
    FROM kopilka.product_packages p
    JOIN kopilka.products product ON product.id = p.product_id
    JOIN kopilka.store_offers o
      ON o.package_id = p.id AND o.product_id = p.product_id
    WHERE p.id = NEW.package_id AND p.product_id = NEW.product_id
      AND o.id = NEW.store_offer_id AND o.store_id = NEW.store_id;

    IF NOT FOUND OR NOT offer_active
       OR NEW.package_quantity <> package_quantity_value
       OR NEW.package_unit <> package_unit_value THEN
        RAISE EXCEPTION 'Cart package snapshot does not match the selected offer'
            USING ERRCODE = '23514';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM kopilka.shopping_cart_items i
        WHERE i.id = NEW.cart_item_id AND i.cart_id = NEW.cart_id
          AND i.user_id = NEW.user_id AND i.product_id = NEW.product_id
          AND i.unit = product_base_unit
          AND i.purchase_quantity = NEW.purchase_quantity
    ) THEN
        RAISE EXCEPTION 'Cart scenario item does not match its product snapshot'
            USING ERRCODE = '23514';
    END IF;

    IF NEW.price_kind = 'demo' THEN
        SELECT d.price, p.base_quantity, d.package_quantity, d.package_unit
        INTO selected_price, selected_base_quantity,
             selected_package_quantity, selected_package_unit
        FROM kopilka.demo_price_set_items d
        JOIN kopilka.demo_price_sets ds ON ds.id = d.set_id AND ds.is_active
        JOIN kopilka.product_packages p ON p.id = d.package_id
        WHERE d.id = NEW.demo_price_set_item_id
          AND d.store_offer_id = NEW.store_offer_id
          AND d.store_id = NEW.store_id AND d.product_id = NEW.product_id
          AND d.package_id = NEW.package_id;
    ELSIF NEW.price_kind = 'verified' THEN
        SELECT h.price, p.base_quantity, h.package_quantity, h.package_unit,
               h.observed_at
        INTO selected_price, selected_base_quantity,
             selected_package_quantity, selected_package_unit, observed_time
        FROM kopilka.price_history h
        JOIN kopilka.price_import_batches b
          ON b.id = h.batch_id AND b.status = 'published'
        JOIN kopilka.product_packages p ON p.id = h.package_id
        WHERE h.id = NEW.price_history_id
          AND h.store_offer_id = NEW.store_offer_id
          AND h.store_id = NEW.store_id AND h.product_id = NEW.product_id
          AND h.city_id = NEW.city_id AND h.package_id = NEW.package_id
          AND h.verification_status = 'verified';
        SELECT pp.verified_freshness INTO fresh_for
        FROM kopilka.pricing_policy pp WHERE pp.singleton;
        IF observed_time IS NULL
           OR observed_time < clock_timestamp() - COALESCE(fresh_for, interval '24 hours') THEN
            RAISE EXCEPTION 'Verified price is missing or stale'
                USING ERRCODE = '23514';
        END IF;
    ELSE
        SELECT h.price, p.base_quantity, h.package_quantity, h.package_unit
        INTO selected_price, selected_base_quantity,
             selected_package_quantity, selected_package_unit
        FROM kopilka.user_price_history h
        JOIN kopilka.product_packages p ON p.id = h.package_id
        WHERE h.id = NEW.user_price_history_id
          AND h.owner_user_id = NEW.user_id
          AND h.store_offer_id = NEW.store_offer_id
          AND h.store_id = NEW.store_id AND h.product_id = NEW.product_id
          AND h.city_id = NEW.city_id AND h.package_id = NEW.package_id;
    END IF;

    IF selected_price IS NULL
       OR selected_package_quantity <> NEW.package_quantity
       OR selected_package_unit <> NEW.package_unit
       OR selected_base_quantity <> base_quantity
       OR selected_price <> NEW.package_price THEN
        RAISE EXCEPTION 'Selected price and package snapshot do not match'
            USING ERRCODE = '23514';
    END IF;

    IF NEW.package_count <> ceil(NEW.purchase_quantity / base_quantity) THEN
        RAISE EXCEPTION 'Package count does not cover the purchase quantity exactly'
            USING ERRCODE = '23514';
    END IF;
    expected_checkout := NEW.package_count * selected_price;
    expected_used := round(
        expected_checkout * least(
            NEW.purchase_quantity,
            NEW.package_count * selected_base_quantity
        ) / (NEW.package_count * selected_base_quantity),
        2
    );
    IF NEW.checkout_cost <> expected_checkout
       OR NEW.used_cost <> expected_used
       OR NEW.leftover_cost <> expected_checkout - expected_used THEN
        RAISE EXCEPTION 'Cart line monetary snapshot is inconsistent'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER cart_scenario_items_guard
BEFORE INSERT OR UPDATE ON kopilka.cart_scenario_items
FOR EACH ROW EXECUTE FUNCTION kopilka.guard_cart_scenario_item();

CREATE FUNCTION kopilka.check_cart_scenario_totals()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, kopilka
AS $$
DECLARE
    target_scenario uuid;
    header_checkout numeric;
    header_used numeric;
    header_leftover numeric;
    item_checkout numeric;
    item_used numeric;
    item_leftover numeric;
BEGIN
    IF TG_TABLE_NAME = 'cart_scenarios' THEN
        target_scenario := CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END;
    ELSE
        target_scenario := CASE WHEN TG_OP = 'DELETE'
            THEN OLD.scenario_id ELSE NEW.scenario_id END;
    END IF;
    SELECT s.checkout_total, s.used_cost, s.leftover_cost
    INTO header_checkout, header_used, header_leftover
    FROM kopilka.cart_scenarios s WHERE s.id = target_scenario;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;
    SELECT COALESCE(sum(i.checkout_cost), 0),
           COALESCE(sum(i.used_cost), 0),
           COALESCE(sum(i.leftover_cost), 0)
    INTO item_checkout, item_used, item_leftover
    FROM kopilka.cart_scenario_items i WHERE i.scenario_id = target_scenario;
    IF (header_checkout, header_used, header_leftover)
       IS DISTINCT FROM (item_checkout, item_used, item_leftover) THEN
        RAISE EXCEPTION 'Cart scenario totals must equal the sum of its lines'
            USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER cart_scenario_totals_from_header
AFTER INSERT OR UPDATE ON kopilka.cart_scenarios
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION kopilka.check_cart_scenario_totals();

CREATE CONSTRAINT TRIGGER cart_scenario_totals_from_items
AFTER INSERT OR UPDATE OR DELETE ON kopilka.cart_scenario_items
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION kopilka.check_cart_scenario_totals();

CREATE FUNCTION kopilka.guard_global_catalog_delete()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, kopilka
AS $$
BEGIN
    RAISE EXCEPTION 'Shared catalog, published content and price history are retained; deactivate instead'
        USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER products_no_delete
BEFORE DELETE ON kopilka.products
FOR EACH ROW EXECUTE FUNCTION kopilka.guard_global_catalog_delete();
CREATE TRIGGER recipes_no_delete
BEFORE DELETE ON kopilka.recipes
FOR EACH ROW EXECUTE FUNCTION kopilka.guard_global_catalog_delete();

ALTER TABLE kopilka.app_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE kopilka.app_users FORCE ROW LEVEL SECURITY;
ALTER TABLE kopilka.user_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE kopilka.user_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE kopilka.user_stock ENABLE ROW LEVEL SECURITY;
ALTER TABLE kopilka.user_stock FORCE ROW LEVEL SECURITY;
ALTER TABLE kopilka.user_menus ENABLE ROW LEVEL SECURITY;
ALTER TABLE kopilka.user_menus FORCE ROW LEVEL SECURITY;
ALTER TABLE kopilka.user_menu_meals ENABLE ROW LEVEL SECURITY;
ALTER TABLE kopilka.user_menu_meals FORCE ROW LEVEL SECURITY;
ALTER TABLE kopilka.price_import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE kopilka.price_import_batches FORCE ROW LEVEL SECURITY;
ALTER TABLE kopilka.price_import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE kopilka.price_import_rows FORCE ROW LEVEL SECURITY;
ALTER TABLE kopilka.user_price_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE kopilka.user_price_history FORCE ROW LEVEL SECURITY;
ALTER TABLE kopilka.shopping_carts ENABLE ROW LEVEL SECURITY;
ALTER TABLE kopilka.shopping_carts FORCE ROW LEVEL SECURITY;
ALTER TABLE kopilka.shopping_cart_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE kopilka.shopping_cart_items FORCE ROW LEVEL SECURITY;
ALTER TABLE kopilka.cart_scenarios ENABLE ROW LEVEL SECURITY;
ALTER TABLE kopilka.cart_scenarios FORCE ROW LEVEL SECURITY;
ALTER TABLE kopilka.cart_scenario_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE kopilka.cart_scenario_items FORCE ROW LEVEL SECURITY;

CREATE POLICY app_users_self ON kopilka.app_users
    USING (id = kopilka.current_app_user_id())
    WITH CHECK (id = kopilka.current_app_user_id());
CREATE POLICY user_settings_self ON kopilka.user_settings
    USING (user_id = kopilka.current_app_user_id())
    WITH CHECK (user_id = kopilka.current_app_user_id());
CREATE POLICY user_stock_self ON kopilka.user_stock
    USING (user_id = kopilka.current_app_user_id())
    WITH CHECK (user_id = kopilka.current_app_user_id());
CREATE POLICY user_menus_self ON kopilka.user_menus
    USING (user_id = kopilka.current_app_user_id())
    WITH CHECK (user_id = kopilka.current_app_user_id());
CREATE POLICY user_menu_meals_self ON kopilka.user_menu_meals
    USING (user_id = kopilka.current_app_user_id())
    WITH CHECK (user_id = kopilka.current_app_user_id());
CREATE POLICY price_import_batches_owner ON kopilka.price_import_batches
    USING (owner_user_id = kopilka.current_app_user_id())
    WITH CHECK (owner_user_id = kopilka.current_app_user_id());
CREATE POLICY price_import_batches_moderator ON kopilka.price_import_batches
    FOR ALL TO catalog_moderator
    USING (source_kind = 'shared')
    WITH CHECK (source_kind = 'shared' AND owner_user_id IS NULL);
CREATE POLICY price_import_rows_owner ON kopilka.price_import_rows
    USING (source_kind = 'personal' AND owner_user_id = kopilka.current_app_user_id())
    WITH CHECK (source_kind = 'personal' AND owner_user_id = kopilka.current_app_user_id());
CREATE POLICY price_import_rows_worker ON kopilka.price_import_rows
    FOR ALL TO api_worker
    USING (source_kind = 'personal' AND owner_user_id = kopilka.current_app_user_id())
    WITH CHECK (source_kind = 'personal' AND owner_user_id = kopilka.current_app_user_id());
CREATE POLICY price_import_rows_moderator ON kopilka.price_import_rows
    FOR ALL TO catalog_moderator
    USING (source_kind = 'shared')
    WITH CHECK (source_kind = 'shared' AND owner_user_id IS NULL);
CREATE POLICY user_price_history_owner ON kopilka.user_price_history
    USING (owner_user_id = kopilka.current_app_user_id())
    WITH CHECK (owner_user_id = kopilka.current_app_user_id());
CREATE POLICY shopping_carts_self ON kopilka.shopping_carts
    USING (user_id = kopilka.current_app_user_id())
    WITH CHECK (user_id = kopilka.current_app_user_id());
CREATE POLICY shopping_cart_items_self ON kopilka.shopping_cart_items
    USING (user_id = kopilka.current_app_user_id())
    WITH CHECK (user_id = kopilka.current_app_user_id());
CREATE POLICY cart_scenarios_self ON kopilka.cart_scenarios
    USING (user_id = kopilka.current_app_user_id())
    WITH CHECK (user_id = kopilka.current_app_user_id());
CREATE POLICY cart_scenario_items_self ON kopilka.cart_scenario_items
    USING (user_id = kopilka.current_app_user_id())
    WITH CHECK (user_id = kopilka.current_app_user_id());

REVOKE ALL ON SCHEMA kopilka FROM PUBLIC;
REVOKE CREATE ON SCHEMA kopilka FROM api_runtime, api_worker, catalog_moderator, PUBLIC;
GRANT USAGE ON SCHEMA kopilka TO api_runtime, api_worker, catalog_moderator;
REVOKE ALL ON ALL TABLES IN SCHEMA kopilka FROM PUBLIC, api_runtime, api_worker, catalog_moderator;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA kopilka FROM PUBLIC;
GRANT EXECUTE ON FUNCTION kopilka.current_app_user_id()
    TO api_runtime, api_worker, catalog_moderator;

GRANT SELECT ON
    kopilka.cities, kopilka.stores, kopilka.store_locations,
    kopilka.products, kopilka.product_packages, kopilka.store_offers,
    kopilka.recipes, kopilka.recipe_versions, kopilka.recipe_ingredients,
    kopilka.recipe_steps, kopilka.price_sources, kopilka.price_history,
    kopilka.demo_price_sets, kopilka.demo_price_set_items, kopilka.pricing_policy
TO api_runtime, api_worker, catalog_moderator;
GRANT INSERT ON kopilka.price_sources TO catalog_moderator;

GRANT SELECT, INSERT, UPDATE ON kopilka.app_users TO api_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON
    kopilka.user_settings, kopilka.user_stock, kopilka.user_menus,
    kopilka.user_menu_meals, kopilka.price_import_batches,
    kopilka.price_import_rows, kopilka.user_price_history
TO api_runtime;
GRANT SELECT, INSERT ON
    kopilka.shopping_carts, kopilka.shopping_cart_items,
    kopilka.cart_scenarios, kopilka.cart_scenario_items
TO api_runtime;
GRANT DELETE ON kopilka.shopping_carts TO api_runtime;

GRANT SELECT, DELETE ON kopilka.app_users TO api_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON
    kopilka.user_settings, kopilka.user_stock, kopilka.user_menus,
    kopilka.user_menu_meals, kopilka.price_import_batches,
    kopilka.price_import_rows, kopilka.user_price_history,
    kopilka.shopping_carts, kopilka.shopping_cart_items,
    kopilka.cart_scenarios, kopilka.cart_scenario_items
TO api_worker;

GRANT INSERT, UPDATE ON
    kopilka.cities, kopilka.stores, kopilka.store_locations,
    kopilka.products, kopilka.product_packages, kopilka.store_offers,
    kopilka.recipes
TO catalog_moderator;
GRANT INSERT, UPDATE, DELETE ON
    kopilka.recipe_versions, kopilka.recipe_ingredients, kopilka.recipe_steps
TO catalog_moderator;
GRANT SELECT, INSERT, UPDATE ON kopilka.price_import_batches TO catalog_moderator;
GRANT SELECT, INSERT, UPDATE ON kopilka.price_import_rows TO catalog_moderator;
GRANT INSERT ON kopilka.price_history TO catalog_moderator;

ALTER DEFAULT PRIVILEGES FOR ROLE kopilka_owner IN SCHEMA kopilka
    REVOKE ALL ON TABLES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE kopilka_owner IN SCHEMA kopilka
    REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
