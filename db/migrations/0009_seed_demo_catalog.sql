DO $$
BEGIN
    IF current_user <> 'kopilka_owner' THEN
        RAISE EXCEPTION '0009 must run after SET ROLE kopilka_owner';
    END IF;
    IF EXISTS (SELECT 1 FROM kopilka.products)
       OR EXISTS (SELECT 1 FROM kopilka.recipes)
       OR EXISTS (SELECT 1 FROM kopilka.demo_price_sets) THEN
        RAISE EXCEPTION 'Demo catalog is not empty; refusing to overwrite existing rows';
    END IF;
END;
$$;
