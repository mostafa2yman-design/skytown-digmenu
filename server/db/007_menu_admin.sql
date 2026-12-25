-- 007_menu_admin.sql
-- Menu editor for the management screen (menu-admin.html).
--
-- Run after 001..006. Safe to run again (every step is idempotent).
--
-- What this file does:
--   1. Adds menu_items.deleted_at. A deleted item is hidden (soft delete), never shown to guests.
--   2. A trigger keeps deleted items unavailable, even if someone edits the row directly.
--   3. Guests (anon) only read items that are available and not deleted.
--   4. Menu edits go through RPCs (server-side checks): add item, change price,
--      set available / unavailable, delete. Only owner and manager may call them.
--      Kitchen and floor staff are refused (SQLSTATE 42501).
--   5. Grants: anon gets no access to the new functions; authenticated gets EXECUTE only.

-- 1. Soft-delete column ----------------------------------------------------
ALTER TABLE public.menu_items ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

-- 2. Deleted items are always unavailable ----------------------------------
CREATE OR REPLACE FUNCTION public.menu_items_keep_deleted_unavailable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF NEW.deleted_at IS NOT NULL THEN
        NEW.is_available := false;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS menu_items_keep_deleted_unavailable ON public.menu_items;
CREATE TRIGGER menu_items_keep_deleted_unavailable
    BEFORE INSERT OR UPDATE ON public.menu_items
    FOR EACH ROW EXECUTE FUNCTION public.menu_items_keep_deleted_unavailable();

-- 3. Guests read only available, non-deleted items in active sections -------
-- (004 allowed sold-out items to be read; the customer screen must not show them.)
DROP POLICY IF EXISTS menu_items_guest_read ON public.menu_items;
CREATE POLICY menu_items_guest_read ON public.menu_items
    FOR SELECT TO anon
    USING (
        is_available
        AND deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM public.menu_categories AS c WHERE c.id = category_id AND c.is_active)
    );

-- 4. RPCs -------------------------------------------------------------------
-- Replace 004's staff_set_item_availability (its return type changes, so drop first).
DROP FUNCTION IF EXISTS public.staff_set_item_availability(uuid, boolean);

-- Add a new item to a category. Returns the new item id.
CREATE OR REPLACE FUNCTION public.staff_add_menu_item(
    p_category_id    uuid,
    p_name_ar        text,
    p_name_en        text,
    p_price_egp      numeric,
    p_description_ar text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_restaurant_id uuid;
    v_name_ar       text := btrim(coalesce(p_name_ar, ''));
    v_name_en       text := btrim(coalesce(p_name_en, ''));
    v_description   text := nullif(btrim(coalesce(p_description_ar, '')), '');
    v_sort          integer;
    v_id            uuid;
BEGIN
    SELECT c.restaurant_id INTO v_restaurant_id
    FROM public.menu_categories AS c
    WHERE c.id = p_category_id AND c.is_active;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Category not found' USING ERRCODE = 'P0002';
    END IF;

    IF NOT public.staff_can_configure(v_restaurant_id) THEN
        RAISE EXCEPTION 'Owner or manager access is required' USING ERRCODE = '42501';
    END IF;

    IF v_name_ar = '' OR char_length(v_name_ar) > 120 THEN
        RAISE EXCEPTION 'Item name is required (max 120 characters)' USING ERRCODE = '22023';
    END IF;
    IF char_length(v_name_en) > 120 THEN
        RAISE EXCEPTION 'English name is too long' USING ERRCODE = '22023';
    END IF;
    IF v_description IS NOT NULL AND char_length(v_description) > 500 THEN
        RAISE EXCEPTION 'Description is too long' USING ERRCODE = '22023';
    END IF;
    IF p_price_egp IS NULL OR p_price_egp < 0 OR p_price_egp >= 100000
       OR round(p_price_egp, 2) <> p_price_egp THEN
        RAISE EXCEPTION 'Price must be 0 or more, at most 2 decimals' USING ERRCODE = '22023';
    END IF;

    SELECT coalesce(max(m.sort_order), 0) + 1 INTO v_sort
    FROM public.menu_items AS m
    WHERE m.category_id = p_category_id;

    INSERT INTO public.menu_items (
        category_id, source_key, name_ar, name_en, price_egp, description_ar,
        sort_order, is_available
    ) VALUES (
        p_category_id,
        'manual-' || gen_random_uuid()::text,
        v_name_ar,
        coalesce(nullif(v_name_en, ''), v_name_ar),
        p_price_egp,
        v_description,
        v_sort,
        true
    )
    RETURNING id INTO v_id;

    RETURN jsonb_build_object('id', v_id, 'is_available', true);
END;
$$;

-- Change the price of an existing (not deleted) item.
CREATE OR REPLACE FUNCTION public.staff_set_menu_item_price(p_item_id uuid, p_price_egp numeric)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_restaurant_id uuid;
    v_deleted_at    timestamptz;
BEGIN
    SELECT c.restaurant_id, m.deleted_at INTO v_restaurant_id, v_deleted_at
    FROM public.menu_items AS m
    JOIN public.menu_categories AS c ON c.id = m.category_id
    WHERE m.id = p_item_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Menu item not found' USING ERRCODE = 'P0002';
    END IF;

    IF NOT public.staff_can_configure(v_restaurant_id) THEN
        RAISE EXCEPTION 'Owner or manager access is required' USING ERRCODE = '42501';
    END IF;

    IF v_deleted_at IS NOT NULL THEN
        RAISE EXCEPTION 'Menu item was deleted' USING ERRCODE = 'P0001';
    END IF;

    IF p_price_egp IS NULL OR p_price_egp < 0 OR p_price_egp >= 100000
       OR round(p_price_egp, 2) <> p_price_egp THEN
        RAISE EXCEPTION 'Price must be 0 or more, at most 2 decimals' USING ERRCODE = '22023';
    END IF;

    UPDATE public.menu_items SET price_egp = p_price_egp WHERE id = p_item_id;

    RETURN jsonb_build_object('id', p_item_id, 'price_egp', p_price_egp);
END;
$$;

-- Set an item available or unavailable (guests never see unavailable items).
CREATE OR REPLACE FUNCTION public.staff_set_item_availability(p_item_id uuid, p_available boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_restaurant_id uuid;
    v_deleted_at    timestamptz;
BEGIN
    IF p_available IS NULL THEN
        RAISE EXCEPTION 'Availability is required' USING ERRCODE = '22023';
    END IF;

    SELECT c.restaurant_id, m.deleted_at INTO v_restaurant_id, v_deleted_at
    FROM public.menu_items AS m
    JOIN public.menu_categories AS c ON c.id = m.category_id
    WHERE m.id = p_item_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Menu item not found' USING ERRCODE = 'P0002';
    END IF;

    IF NOT public.staff_can_configure(v_restaurant_id) THEN
        RAISE EXCEPTION 'Owner or manager access is required' USING ERRCODE = '42501';
    END IF;

    IF v_deleted_at IS NOT NULL THEN
        RAISE EXCEPTION 'Menu item was deleted' USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.menu_items SET is_available = p_available WHERE id = p_item_id;

    RETURN jsonb_build_object('id', p_item_id, 'is_available', p_available);
END;
$$;

-- Delete an item.
--   * Never ordered: the row is removed.
--   * Already in past orders: the row stays (so old bills keep their link), marked deleted and hidden.
--   Returns {"mode": "deleted"} or {"mode": "hidden"} so the screen can explain what happened.
CREATE OR REPLACE FUNCTION public.staff_delete_menu_item(p_item_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_restaurant_id uuid;
    v_deleted_at    timestamptz;
BEGIN
    SELECT c.restaurant_id, m.deleted_at INTO v_restaurant_id, v_deleted_at
    FROM public.menu_items AS m
    JOIN public.menu_categories AS c ON c.id = m.category_id
    WHERE m.id = p_item_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Menu item not found' USING ERRCODE = 'P0002';
    END IF;

    IF NOT public.staff_can_configure(v_restaurant_id) THEN
        RAISE EXCEPTION 'Owner or manager access is required' USING ERRCODE = '42501';
    END IF;

    IF v_deleted_at IS NOT NULL THEN
        RAISE EXCEPTION 'Menu item was deleted' USING ERRCODE = 'P0001';
    END IF;

    IF EXISTS (SELECT 1 FROM public.order_items AS oi WHERE oi.menu_item_id = p_item_id) THEN
        UPDATE public.menu_items
        SET deleted_at = now(), is_available = false
        WHERE id = p_item_id;
        RETURN jsonb_build_object('id', p_item_id, 'mode', 'hidden');
    END IF;

    DELETE FROM public.menu_items WHERE id = p_item_id;
    RETURN jsonb_build_object('id', p_item_id, 'mode', 'deleted');
END;
$$;

-- 5. Grants -----------------------------------------------------------------
REVOKE ALL ON FUNCTION public.menu_items_keep_deleted_unavailable() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.staff_add_menu_item(uuid, text, text, numeric, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.staff_set_menu_item_price(uuid, numeric) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.staff_set_item_availability(uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.staff_delete_menu_item(uuid) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.staff_add_menu_item(uuid, text, text, numeric, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.staff_set_menu_item_price(uuid, numeric) TO authenticated;
GRANT EXECUTE ON FUNCTION public.staff_set_item_availability(uuid, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.staff_delete_menu_item(uuid) TO authenticated;
