-- 009_table_admin.sql
-- Edit and delete dining tables on the management screen (manager-tables.html).
--
-- Run after 001..008. Safe to run again (every step is idempotent).
--
-- What this file does:
--   1. Adds dining_tables.deleted_at. A deleted table is hidden (soft delete), never shown again.
--   2. A deleted table is always inactive, so guests cannot order from its QR code (even on a direct write).
--   3. Table numbers are English digits only (0-9, 1 to 16 characters). Checked on insert and on rename.
--   4. The number must be unique among live tables only, so a deleted table's number can be used again.
--   5. Rename and delete go through RPCs (server-side checks). Only owner and manager may call them.
--      Renaming keeps the table's QR token, so printed QR codes still work.
--      Delete is a hard delete when the table has no history. When it has sessions (history), it is
--      soft-deleted. A table with an open guest session cannot be deleted until it is closed.
--   6. Grants: anon gets no access to the new functions; authenticated gets EXECUTE only.

-- 1. Soft-delete column ----------------------------------------------------
ALTER TABLE public.dining_tables ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

-- 2 and 3. Trigger: deleted tables stay inactive; numbers must be English digits -----
CREATE OR REPLACE FUNCTION public.dining_tables_keep_rules()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF NEW.deleted_at IS NOT NULL THEN
        NEW.is_active := false;
    END IF;
    IF TG_OP = 'INSERT' OR NEW.table_number IS DISTINCT FROM OLD.table_number THEN
        IF NEW.table_number !~ '^[0-9]{1,16}$' THEN
            RAISE EXCEPTION 'Table number must be English digits only, 1 to 16 characters'
                USING ERRCODE = '23514';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS dining_tables_keep_rules ON public.dining_tables;
CREATE TRIGGER dining_tables_keep_rules
    BEFORE INSERT OR UPDATE ON public.dining_tables
    FOR EACH ROW EXECUTE FUNCTION public.dining_tables_keep_rules();

-- 4. Unique number among live tables only ----------------------------------
ALTER TABLE public.dining_tables DROP CONSTRAINT IF EXISTS dining_tables_restaurant_number_unique;
CREATE UNIQUE INDEX IF NOT EXISTS dining_tables_restaurant_number_live_key
    ON public.dining_tables (restaurant_id, table_number)
    WHERE deleted_at IS NULL;

-- 5. RPCs -------------------------------------------------------------------

-- Change a table's number. The QR token is not touched. Returns { id, table_number }.
CREATE OR REPLACE FUNCTION public.staff_rename_table(
    p_table_id     uuid,
    p_table_number text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_restaurant_id uuid;
    v_number        text := btrim(coalesce(p_table_number, ''));
BEGIN
    SELECT t.restaurant_id INTO v_restaurant_id
    FROM public.dining_tables AS t
    WHERE t.id = p_table_id AND t.deleted_at IS NULL;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Table not found' USING ERRCODE = 'P0002';
    END IF;

    IF NOT public.staff_can_configure(v_restaurant_id) THEN
        RAISE EXCEPTION 'Owner or manager access is required' USING ERRCODE = '42501';
    END IF;

    IF v_number !~ '^[0-9]{1,16}$' THEN
        RAISE EXCEPTION 'Table number must be English digits only, 1 to 16 characters'
            USING ERRCODE = '22023';
    END IF;

    UPDATE public.dining_tables
    SET table_number = v_number
    WHERE id = p_table_id;

    RETURN jsonb_build_object('id', p_table_id, 'table_number', v_number);
END;
$$;

-- Delete a table. Returns { id, mode } where mode is 'deleted' (no history, removed for good)
-- or 'hidden' (had sessions, so it is kept but switched off and hidden from the list).
CREATE OR REPLACE FUNCTION public.staff_delete_table(p_table_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_restaurant_id uuid;
    v_has_history   boolean;
    v_has_open      boolean;
BEGIN
    SELECT t.restaurant_id INTO v_restaurant_id
    FROM public.dining_tables AS t
    WHERE t.id = p_table_id AND t.deleted_at IS NULL;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Table not found' USING ERRCODE = 'P0002';
    END IF;

    IF NOT public.staff_can_configure(v_restaurant_id) THEN
        RAISE EXCEPTION 'Owner or manager access is required' USING ERRCODE = '42501';
    END IF;

    SELECT EXISTS (SELECT 1 FROM public.table_sessions AS s WHERE s.table_id = p_table_id),
           EXISTS (SELECT 1 FROM public.table_sessions AS s WHERE s.table_id = p_table_id AND s.closed_at IS NULL)
    INTO v_has_history, v_has_open;

    IF v_has_open THEN
        RAISE EXCEPTION 'Table has an open session' USING ERRCODE = '55000';
    END IF;

    IF v_has_history THEN
        UPDATE public.dining_tables
        SET deleted_at = now(), is_active = false
        WHERE id = p_table_id;
        RETURN jsonb_build_object('id', p_table_id, 'mode', 'hidden');
    END IF;

    DELETE FROM public.dining_tables WHERE id = p_table_id;
    RETURN jsonb_build_object('id', p_table_id, 'mode', 'deleted');
END;
$$;

-- 6. Grants -----------------------------------------------------------------
REVOKE ALL ON FUNCTION public.staff_rename_table(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.staff_delete_table(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.staff_rename_table(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.staff_delete_table(uuid) TO authenticated;
