-- SKYOWN waiter actions: opening a table, adding its orders and closing the bill.
-- Run after 004_supabase_security.sql. Safe to run again.
--
-- Who may do what after this file:
--   owner, manager, floor (waiter): open a table, add orders, close the bill.
--   kitchen: reads sessions and orders, moves items along. Cannot open, order or close a session.
--   Guests: unchanged (guest_join_table, guest_place_order, guest_table_orders).

-- 1. Helper: may this user serve tables in this restaurant? Used by the policies and the functions below.
CREATE OR REPLACE FUNCTION public.staff_can_serve(p_restaurant_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.staff_members AS sm
        WHERE sm.restaurant_id = p_restaurant_id
          AND sm.auth_user_id = auth.uid()
          AND sm.is_active
          AND sm.role IN ('owner', 'manager', 'floor')
    )
$$;

-- 2. Tighten direct writes. Kitchen keeps update rights on orders and order_items (to move items along),
--    but can no longer insert or close sessions, or add orders, through the API.
DROP POLICY IF EXISTS table_sessions_staff_insert ON public.table_sessions;
CREATE POLICY table_sessions_staff_insert ON public.table_sessions
    FOR INSERT TO authenticated
    WITH CHECK (public.staff_can_serve(public.restaurant_of_table(table_id)));

DROP POLICY IF EXISTS table_sessions_staff_update ON public.table_sessions;
CREATE POLICY table_sessions_staff_update ON public.table_sessions
    FOR UPDATE TO authenticated
    USING (public.staff_can_serve(public.restaurant_of_table(table_id)))
    WITH CHECK (public.staff_can_serve(public.restaurant_of_table(table_id)));

DROP POLICY IF EXISTS orders_staff_insert ON public.orders;
CREATE POLICY orders_staff_insert ON public.orders
    FOR INSERT TO authenticated
    WITH CHECK (public.staff_can_serve(public.restaurant_of_session(session_id)));

DROP POLICY IF EXISTS order_items_staff_insert ON public.order_items;
CREATE POLICY order_items_staff_insert ON public.order_items
    FOR INSERT TO authenticated
    WITH CHECK (public.staff_can_serve(public.restaurant_of_order(order_id)));

-- 3. Open a table. Returns the open session; if the table already has one, returns that session.
--    Respects the restaurant's max_open_tables the same way guest_join_table does.
CREATE OR REPLACE FUNCTION public.staff_open_session(p_table_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_restaurant_id uuid;
    v_session_id    uuid;
    v_max_open      integer;
    v_open_count    integer;
BEGIN
    v_restaurant_id := public.restaurant_of_table(p_table_id);
    IF v_restaurant_id IS NULL THEN
        RAISE EXCEPTION 'Table not found' USING ERRCODE = 'P0002';
    END IF;
    IF NOT public.staff_can_serve(v_restaurant_id) THEN
        RAISE EXCEPTION 'Waiter access is required' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM public.dining_tables AS t WHERE t.id = p_table_id AND t.is_active
    ) THEN
        RAISE EXCEPTION 'Table not found' USING ERRCODE = 'P0002';
    END IF;

    SELECT s.id INTO v_session_id
    FROM public.table_sessions AS s
    WHERE s.table_id = p_table_id AND s.closed_at IS NULL;
    IF FOUND THEN
        RETURN v_session_id;
    END IF;

    SELECT rs.max_open_tables INTO v_max_open
    FROM public.restaurant_settings AS rs
    WHERE rs.restaurant_id = v_restaurant_id;

    IF v_max_open IS NOT NULL THEN
        SELECT count(1) INTO v_open_count
        FROM public.table_sessions AS s
        JOIN public.dining_tables AS t ON t.id = s.table_id
        WHERE t.restaurant_id = v_restaurant_id AND s.closed_at IS NULL;
        IF v_open_count >= v_max_open THEN
            RAISE EXCEPTION 'All tables are busy right now' USING ERRCODE = 'P0001';
        END IF;
    END IF;

    INSERT INTO public.table_sessions (table_id)
    VALUES (p_table_id)
    ON CONFLICT (table_id) WHERE closed_at IS NULL DO NOTHING
    RETURNING id INTO v_session_id;

    IF v_session_id IS NULL THEN
        SELECT s.id INTO v_session_id
        FROM public.table_sessions AS s
        WHERE s.table_id = p_table_id AND s.closed_at IS NULL;
    END IF;

    RETURN v_session_id;
END;
$$;

-- 4. Add an order to an open session. p_items is the same list the guest app sends:
--    [{ "menu_item_id": "<uuid>", "quantity": 1-20, "kitchen_note": "optional" }].
--    Prices and names come from the menu here, never from the client.
--    Orders placed by the waiter are filed under one guest named "طلب الويتر" in that session.
CREATE OR REPLACE FUNCTION public.staff_add_order(
    p_session_id uuid,
    p_items      jsonb,
    p_guest_note text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_restaurant_id  uuid;
    v_closed_at      timestamptz;
    v_guest_id       uuid;
    v_order_id       uuid;
    v_line           jsonb;
    v_item_id        public.menu_items.id%TYPE;
    v_item_name_ar   public.menu_items.name_ar%TYPE;
    v_item_name_en   public.menu_items.name_en%TYPE;
    v_item_price     public.menu_items.price_egp%TYPE;
    v_quantity_text  text;
    v_quantity       integer;
    v_line_note      text;
    v_note           text := nullif(btrim(coalesce(p_guest_note, '')), '');
BEGIN
    IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
        RAISE EXCEPTION 'Order lines must be a list' USING ERRCODE = '22023';
    END IF;
    IF jsonb_array_length(p_items) < 1 OR jsonb_array_length(p_items) > 50 THEN
        RAISE EXCEPTION 'An order needs between 1 and 50 lines' USING ERRCODE = '22023';
    END IF;
    IF char_length(v_note) > 300 THEN
        RAISE EXCEPTION 'The guest note is too long' USING ERRCODE = '22001';
    END IF;

    SELECT t.restaurant_id, s.closed_at INTO v_restaurant_id, v_closed_at
    FROM public.table_sessions AS s
    JOIN public.dining_tables AS t ON t.id = s.table_id
    WHERE s.id = p_session_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Table session not found' USING ERRCODE = 'P0002';
    END IF;
    IF NOT public.staff_can_serve(v_restaurant_id) THEN
        RAISE EXCEPTION 'Waiter access is required' USING ERRCODE = '42501';
    END IF;
    IF v_closed_at IS NOT NULL THEN
        RAISE EXCEPTION 'This table has no open session' USING ERRCODE = 'P0002';
    END IF;

    SELECT g.id INTO v_guest_id
    FROM public.guests AS g
    WHERE g.session_id = p_session_id AND g.display_name = 'طلب الويتر'
    ORDER BY g.id
    LIMIT 1;
    IF NOT FOUND THEN
        INSERT INTO public.guests (session_id, display_name)
        VALUES (p_session_id, 'طلب الويتر')
        RETURNING id INTO v_guest_id;
    END IF;

    INSERT INTO public.orders (session_id, guest_id, guest_note)
    VALUES (p_session_id, v_guest_id, v_note)
    RETURNING id INTO v_order_id;

    FOR v_line IN SELECT l.value FROM jsonb_array_elements(p_items) AS l(value)
    LOOP
        IF jsonb_typeof(v_line) <> 'object' THEN
            RAISE EXCEPTION 'Each order line must be an object' USING ERRCODE = '22023';
        END IF;

        v_quantity_text := v_line ->> 'quantity';
        IF v_quantity_text IS NULL OR v_quantity_text !~ '^[0-9]{1,2}$' THEN
            RAISE EXCEPTION 'Quantity must be a whole number' USING ERRCODE = '22023';
        END IF;
        v_quantity := v_quantity_text::integer;
        IF v_quantity < 1 OR v_quantity > 20 THEN
            RAISE EXCEPTION 'Quantity must be between 1 and 20' USING ERRCODE = '22023';
        END IF;

        IF coalesce(v_line ->> 'menu_item_id', '') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
            RAISE EXCEPTION 'Menu item is not valid' USING ERRCODE = '22023';
        END IF;

        SELECT m.id, m.name_ar, m.name_en, m.price_egp
        INTO v_item_id, v_item_name_ar, v_item_name_en, v_item_price
        FROM public.menu_items AS m
        JOIN public.menu_categories AS c ON c.id = m.category_id
        WHERE m.id = (v_line ->> 'menu_item_id')::uuid
          AND m.is_available
          AND c.is_active
          AND c.restaurant_id = v_restaurant_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'An item is not available right now' USING ERRCODE = 'P0001';
        END IF;

        v_line_note := nullif(btrim(coalesce(v_line ->> 'kitchen_note', '')), '');
        IF char_length(v_line_note) > 300 THEN
            RAISE EXCEPTION 'The item note is too long' USING ERRCODE = '22001';
        END IF;

        INSERT INTO public.order_items (
            order_id, menu_item_id, item_name_ar, item_name_en, unit_price_egp, quantity, kitchen_note
        ) VALUES (
            v_order_id, v_item_id, v_item_name_ar, v_item_name_en, v_item_price, v_quantity, v_line_note
        );
    END LOOP;

    RETURN v_order_id;
END;
$$;

-- 5. Close the bill after payment. Only floor, manager or owner; records who closed it.
--    After this the session is read-only (see 002) and the table shows as free in the manager screen.
CREATE OR REPLACE FUNCTION public.staff_close_session(p_session_id uuid)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_restaurant_id uuid;
    v_staff_id      uuid;
    v_closed_at     timestamptz;
BEGIN
    SELECT t.restaurant_id INTO v_restaurant_id
    FROM public.table_sessions AS s
    JOIN public.dining_tables AS t ON t.id = s.table_id
    WHERE s.id = p_session_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Table session not found' USING ERRCODE = 'P0002';
    END IF;
    IF NOT public.staff_can_serve(v_restaurant_id) THEN
        RAISE EXCEPTION 'Waiter access is required' USING ERRCODE = '42501';
    END IF;

    SELECT sm.id INTO v_staff_id
    FROM public.staff_members AS sm
    WHERE sm.restaurant_id = v_restaurant_id
      AND sm.auth_user_id = auth.uid()
      AND sm.is_active;

    -- Lock the open session so two waiters cannot close it twice.
    PERFORM 1
    FROM public.table_sessions AS s
    WHERE s.id = p_session_id AND s.closed_at IS NULL
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'This table has no open session' USING ERRCODE = 'P0002';
    END IF;

    UPDATE public.table_sessions
    SET closed_at = now(), closed_by = v_staff_id
    WHERE id = p_session_id
    RETURNING closed_at INTO v_closed_at;

    RETURN v_closed_at;
END;
$$;

-- 6. Permissions. New functions get EXECUTE for PUBLIC by default, so take it back first.
REVOKE ALL ON FUNCTION
    public.staff_can_serve(uuid),
    public.staff_open_session(uuid),
    public.staff_add_order(uuid, jsonb, text),
    public.staff_close_session(uuid)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.staff_can_serve(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION
    public.staff_open_session(uuid),
    public.staff_add_order(uuid, jsonb, text),
    public.staff_close_session(uuid)
TO authenticated;
