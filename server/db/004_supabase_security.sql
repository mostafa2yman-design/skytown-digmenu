-- SKYOWN Supabase security: row level security (RLS), grants and the functions the app uses.
-- Run after 001_schema.sql, 002_table_session_lifecycle.sql and 003_seed_menu.sql. Safe to re-run.
--
-- Who can do what:
--   anon (guest browser with the public anon key): reads active menu sections and items only.
--     Guests never read or write tables directly. They use guest_join_table, guest_place_order
--     and guest_table_orders, which check the table's QR token and the guest's seat.
--   authenticated (staff signed in with Supabase Auth and linked in staff_members):
--     reads their restaurant. Any active staff member opens/closes sessions, handles orders and
--     records shift handovers. Owners and managers change the menu, tables, settings and staff.
--   History is kept: table sessions, guests, orders, order items and handovers cannot be deleted
--     through the API.
--
-- The SQL Editor runs as the postgres role, which bypasses RLS, so seed files still load.

-- 1. Helper functions used by the policies. SECURITY DEFINER lets a policy check staff rows
--    without the check itself being filtered by RLS, which would otherwise recurse.

CREATE OR REPLACE FUNCTION public.restaurant_of_table(p_table_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT t.restaurant_id FROM public.dining_tables AS t WHERE t.id = p_table_id
$$;

CREATE OR REPLACE FUNCTION public.restaurant_of_session(p_session_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT t.restaurant_id
    FROM public.table_sessions AS s
    JOIN public.dining_tables AS t ON t.id = s.table_id
    WHERE s.id = p_session_id
$$;

CREATE OR REPLACE FUNCTION public.restaurant_of_order(p_order_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT t.restaurant_id
    FROM public.orders AS o
    JOIN public.table_sessions AS s ON s.id = o.session_id
    JOIN public.dining_tables AS t ON t.id = s.table_id
    WHERE o.id = p_order_id
$$;

CREATE OR REPLACE FUNCTION public.restaurant_of_category(p_category_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT c.restaurant_id FROM public.menu_categories AS c WHERE c.id = p_category_id
$$;

CREATE OR REPLACE FUNCTION public.staff_has_access(p_restaurant_id uuid)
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
    )
$$;

CREATE OR REPLACE FUNCTION public.staff_can_configure(p_restaurant_id uuid)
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
          AND sm.role IN ('owner', 'manager')
    )
$$;

-- 2. Guest functions. The QR token is the table's secret; the guest id must belong to the open session.

CREATE OR REPLACE FUNCTION public.guest_join_table(p_qr_token text, p_display_name text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_name        text := btrim(coalesce(p_display_name, ''));
    v_table       public.dining_tables%ROWTYPE;
    v_session     public.table_sessions%ROWTYPE;
    v_guest       public.guests%ROWTYPE;
    v_max_open    integer;
    v_open_count  integer;
BEGIN
    IF char_length(v_name) < 1 OR char_length(v_name) > 60 THEN
        RAISE EXCEPTION 'Guest name must be between 1 and 60 characters' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_table
    FROM public.dining_tables AS t
    WHERE t.qr_token = p_qr_token AND t.is_active;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Table not found' USING ERRCODE = 'P0002';
    END IF;

    SELECT * INTO v_session
    FROM public.table_sessions AS s
    WHERE s.table_id = v_table.id AND s.closed_at IS NULL;

    IF NOT FOUND THEN
        SELECT rs.max_open_tables INTO v_max_open
        FROM public.restaurant_settings AS rs
        WHERE rs.restaurant_id = v_table.restaurant_id;

        IF v_max_open IS NOT NULL THEN
            SELECT count(*) INTO v_open_count
            FROM public.table_sessions AS s
            JOIN public.dining_tables AS t ON t.id = s.table_id
            WHERE t.restaurant_id = v_table.restaurant_id AND s.closed_at IS NULL;

            IF v_open_count >= v_max_open THEN
                RAISE EXCEPTION 'All tables are busy right now' USING ERRCODE = 'P0001';
            END IF;
        END IF;

        -- Two guests scanning the same table at once: the partial unique index lets only one open session win.
        INSERT INTO public.table_sessions (table_id)
        VALUES (v_table.id)
        ON CONFLICT (table_id) WHERE closed_at IS NULL DO NOTHING
        RETURNING * INTO v_session;

        IF NOT FOUND THEN
            SELECT * INTO v_session
            FROM public.table_sessions AS s
            WHERE s.table_id = v_table.id AND s.closed_at IS NULL;
        END IF;
    END IF;

    INSERT INTO public.guests (session_id, display_name)
    VALUES (v_session.id, v_name)
    RETURNING * INTO v_guest;

    RETURN jsonb_build_object(
        'session_id', v_session.id,
        'guest_id', v_guest.id,
        'table_number', v_table.table_number
    );
END;
$$;

-- p_items: a JSON array of { "menu_item_id": "<uuid>", "quantity": 1-20, "kitchen_note": "optional" }.
-- Prices and names are read from the menu here; the client's prices are never used.
CREATE OR REPLACE FUNCTION public.guest_place_order(
    p_qr_token  text,
    p_guest_id  uuid,
    p_items     jsonb,
    p_guest_note text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_session_id     uuid;
    v_restaurant_id  uuid;
    v_order_id       uuid;
    v_line           jsonb;
    v_item           public.menu_items%ROWTYPE;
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

    SELECT s.id, t.restaurant_id INTO v_session_id, v_restaurant_id
    FROM public.dining_tables AS t
    JOIN public.table_sessions AS s ON s.table_id = t.id AND s.closed_at IS NULL
    WHERE t.qr_token = p_qr_token AND t.is_active;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'This table has no open session' USING ERRCODE = 'P0002';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.guests AS g
        WHERE g.id = p_guest_id AND g.session_id = v_session_id
    ) THEN
        RAISE EXCEPTION 'Guest is not seated at this table' USING ERRCODE = '42501';
    END IF;

    INSERT INTO public.orders (session_id, guest_id, guest_note)
    VALUES (v_session_id, p_guest_id, v_note)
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

        IF coalesce(v_line ->> 'menu_item_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
            RAISE EXCEPTION 'Menu item is not valid' USING ERRCODE = '22023';
        END IF;

        SELECT m.* INTO v_item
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
            v_order_id, v_item.id, v_item.name_ar, v_item.name_en, v_item.price_egp, v_quantity, v_line_note
        );
    END LOOP;

    RETURN v_order_id;
END;
$$;

-- What the guest sees for the open session: every order at the table with its status and total.
CREATE OR REPLACE FUNCTION public.guest_table_orders(p_qr_token text, p_guest_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_session_id uuid;
BEGIN
    SELECT s.id INTO v_session_id
    FROM public.dining_tables AS t
    JOIN public.table_sessions AS s ON s.table_id = t.id AND s.closed_at IS NULL
    JOIN public.guests AS g ON g.session_id = s.id AND g.id = p_guest_id
    WHERE t.qr_token = p_qr_token AND t.is_active;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Guest is not seated at this table' USING ERRCODE = '42501';
    END IF;

    RETURN coalesce((
        SELECT jsonb_agg(
            jsonb_build_object(
                'order_id', o.id,
                'status', o.status,
                'placed_at', o.placed_at,
                'guest_name', g.display_name,
                'total_egp', ot.total_egp,
                'items', coalesce((
                    SELECT jsonb_agg(
                        jsonb_build_object(
                            'name_ar', oi.item_name_ar,
                            'name_en', oi.item_name_en,
                            'quantity', oi.quantity,
                            'status', oi.status
                        ) ORDER BY oi.created_at
                    )
                    FROM public.order_items AS oi
                    WHERE oi.order_id = o.id
                ), '[]'::jsonb)
            ) ORDER BY o.placed_at
        )
        FROM public.orders AS o
        JOIN public.guests AS g ON g.id = o.guest_id
        JOIN public.order_totals AS ot ON ot.order_id = o.id
        WHERE o.session_id = v_session_id
    ), '[]'::jsonb);
END;
$$;

-- 3. Staff function: any active staff member can mark an item sold out or available again
--    (kitchen 86 list) without being allowed to change prices or names.
CREATE OR REPLACE FUNCTION public.staff_set_item_availability(p_item_id uuid, p_available boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_restaurant_id uuid;
BEGIN
    SELECT c.restaurant_id INTO v_restaurant_id
    FROM public.menu_items AS m
    JOIN public.menu_categories AS c ON c.id = m.category_id
    WHERE m.id = p_item_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Menu item not found' USING ERRCODE = 'P0002';
    END IF;

    IF NOT public.staff_has_access(v_restaurant_id) THEN
        RAISE EXCEPTION 'Staff access is required' USING ERRCODE = '42501';
    END IF;

    UPDATE public.menu_items SET is_available = p_available WHERE id = p_item_id;
END;
$$;

-- 4. Row level security on every table.

ALTER TABLE public.restaurants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.restaurant_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dining_tables ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.table_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.guests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.menu_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.menu_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shift_handovers ENABLE ROW LEVEL SECURITY;

-- 5. Grants. Start from nothing for the API roles, then add only what the app needs.
-- Supabase grants anon and authenticated everything on new public tables by default; this removes that.

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated;

GRANT USAGE ON SCHEMA public TO anon, authenticated;

GRANT SELECT ON public.restaurants, public.menu_categories, public.menu_items TO anon;

GRANT SELECT ON
    public.restaurants, public.restaurant_settings, public.dining_tables, public.staff_members,
    public.table_sessions, public.guests, public.menu_categories, public.menu_items,
    public.orders, public.order_items, public.shift_handovers,
    public.order_totals, public.table_session_overview
TO authenticated;

GRANT INSERT ON public.dining_tables, public.staff_members, public.menu_categories, public.menu_items TO authenticated;
GRANT INSERT ON public.table_sessions, public.orders, public.order_items, public.shift_handovers TO authenticated;

GRANT UPDATE ON public.restaurants, public.restaurant_settings, public.dining_tables, public.staff_members,
    public.menu_categories, public.menu_items TO authenticated;
GRANT UPDATE ON public.table_sessions, public.orders, public.order_items TO authenticated;

GRANT EXECUTE ON FUNCTION
    public.restaurant_of_table(uuid), public.restaurant_of_session(uuid), public.restaurant_of_order(uuid),
    public.restaurant_of_category(uuid), public.staff_has_access(uuid), public.staff_can_configure(uuid),
    public.staff_set_item_availability(uuid, boolean)
TO authenticated;

GRANT EXECUTE ON FUNCTION
    public.guest_join_table(text, text),
    public.guest_place_order(text, uuid, jsonb, text),
    public.guest_table_orders(text, uuid)
TO anon, authenticated;

-- 6. Policies. Each one is dropped first so the file can be re-run.

-- restaurants: public name and slug; owners and managers can edit.
DROP POLICY IF EXISTS restaurants_public_read ON public.restaurants;
CREATE POLICY restaurants_public_read ON public.restaurants
    FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS restaurants_configure_update ON public.restaurants;
CREATE POLICY restaurants_configure_update ON public.restaurants
    FOR UPDATE TO authenticated
    USING (public.staff_can_configure(id)) WITH CHECK (public.staff_can_configure(id));

-- restaurant_settings: staff read; owners and managers edit. No public access (max tables, review link).
DROP POLICY IF EXISTS restaurant_settings_staff_read ON public.restaurant_settings;
CREATE POLICY restaurant_settings_staff_read ON public.restaurant_settings
    FOR SELECT TO authenticated USING (public.staff_has_access(restaurant_id));
DROP POLICY IF EXISTS restaurant_settings_configure_update ON public.restaurant_settings;
CREATE POLICY restaurant_settings_configure_update ON public.restaurant_settings
    FOR UPDATE TO authenticated
    USING (public.staff_can_configure(restaurant_id)) WITH CHECK (public.staff_can_configure(restaurant_id));

-- dining_tables: contains the QR tokens, so staff only (no anon access).
DROP POLICY IF EXISTS dining_tables_staff_read ON public.dining_tables;
CREATE POLICY dining_tables_staff_read ON public.dining_tables
    FOR SELECT TO authenticated USING (public.staff_has_access(restaurant_id));
DROP POLICY IF EXISTS dining_tables_configure_insert ON public.dining_tables;
CREATE POLICY dining_tables_configure_insert ON public.dining_tables
    FOR INSERT TO authenticated WITH CHECK (public.staff_can_configure(restaurant_id));
DROP POLICY IF EXISTS dining_tables_configure_update ON public.dining_tables;
CREATE POLICY dining_tables_configure_update ON public.dining_tables
    FOR UPDATE TO authenticated
    USING (public.staff_can_configure(restaurant_id)) WITH CHECK (public.staff_can_configure(restaurant_id));

-- staff_members: staff see their colleagues; owners and managers add and change staff.
DROP POLICY IF EXISTS staff_members_staff_read ON public.staff_members;
CREATE POLICY staff_members_staff_read ON public.staff_members
    FOR SELECT TO authenticated USING (public.staff_has_access(restaurant_id));
DROP POLICY IF EXISTS staff_members_configure_insert ON public.staff_members;
CREATE POLICY staff_members_configure_insert ON public.staff_members
    FOR INSERT TO authenticated WITH CHECK (public.staff_can_configure(restaurant_id));
DROP POLICY IF EXISTS staff_members_configure_update ON public.staff_members;
CREATE POLICY staff_members_configure_update ON public.staff_members
    FOR UPDATE TO authenticated
    USING (public.staff_can_configure(restaurant_id)) WITH CHECK (public.staff_can_configure(restaurant_id));

-- table_sessions: staff open and close sessions. The trigger in 002 blocks edits to closed sessions and all deletes.
DROP POLICY IF EXISTS table_sessions_staff_read ON public.table_sessions;
CREATE POLICY table_sessions_staff_read ON public.table_sessions
    FOR SELECT TO authenticated USING (public.staff_has_access(public.restaurant_of_table(table_id)));
DROP POLICY IF EXISTS table_sessions_staff_insert ON public.table_sessions;
CREATE POLICY table_sessions_staff_insert ON public.table_sessions
    FOR INSERT TO authenticated WITH CHECK (public.staff_has_access(public.restaurant_of_table(table_id)));
DROP POLICY IF EXISTS table_sessions_staff_update ON public.table_sessions;
CREATE POLICY table_sessions_staff_update ON public.table_sessions
    FOR UPDATE TO authenticated
    USING (public.staff_has_access(public.restaurant_of_table(table_id)))
    WITH CHECK (public.staff_has_access(public.restaurant_of_table(table_id)));

-- guests: staff read only. Guests are added through guest_join_table.
DROP POLICY IF EXISTS guests_staff_read ON public.guests;
CREATE POLICY guests_staff_read ON public.guests
    FOR SELECT TO authenticated USING (public.staff_has_access(public.restaurant_of_session(session_id)));

-- menu_categories: guests see active sections; staff also see hidden ones; owners and managers edit.
DROP POLICY IF EXISTS menu_categories_guest_read ON public.menu_categories;
CREATE POLICY menu_categories_guest_read ON public.menu_categories
    FOR SELECT TO anon USING (is_active);
DROP POLICY IF EXISTS menu_categories_staff_read ON public.menu_categories;
CREATE POLICY menu_categories_staff_read ON public.menu_categories
    FOR SELECT TO authenticated USING (is_active OR public.staff_has_access(restaurant_id));
DROP POLICY IF EXISTS menu_categories_configure_insert ON public.menu_categories;
CREATE POLICY menu_categories_configure_insert ON public.menu_categories
    FOR INSERT TO authenticated WITH CHECK (public.staff_can_configure(restaurant_id));
DROP POLICY IF EXISTS menu_categories_configure_update ON public.menu_categories;
CREATE POLICY menu_categories_configure_update ON public.menu_categories
    FOR UPDATE TO authenticated
    USING (public.staff_can_configure(restaurant_id)) WITH CHECK (public.staff_can_configure(restaurant_id));

-- menu_items: guests see items in active sections (sold-out items included, so they can be shown as unavailable).
-- Availability is changed with staff_set_item_availability; prices and names need owner or manager.
DROP POLICY IF EXISTS menu_items_guest_read ON public.menu_items;
CREATE POLICY menu_items_guest_read ON public.menu_items
    FOR SELECT TO anon
    USING (EXISTS (SELECT 1 FROM public.menu_categories AS c WHERE c.id = category_id AND c.is_active));
DROP POLICY IF EXISTS menu_items_staff_read ON public.menu_items;
CREATE POLICY menu_items_staff_read ON public.menu_items
    FOR SELECT TO authenticated
    USING (
        EXISTS (SELECT 1 FROM public.menu_categories AS c WHERE c.id = category_id AND c.is_active)
        OR public.staff_has_access(public.restaurant_of_category(category_id))
    );
DROP POLICY IF EXISTS menu_items_configure_insert ON public.menu_items;
CREATE POLICY menu_items_configure_insert ON public.menu_items
    FOR INSERT TO authenticated
    WITH CHECK (public.staff_can_configure(public.restaurant_of_category(category_id)));
DROP POLICY IF EXISTS menu_items_configure_update ON public.menu_items;
CREATE POLICY menu_items_configure_update ON public.menu_items
    FOR UPDATE TO authenticated
    USING (public.staff_can_configure(public.restaurant_of_category(category_id)))
    WITH CHECK (public.staff_can_configure(public.restaurant_of_category(category_id)));

-- orders and order_items: any active staff member of the restaurant can read, place and move them along.
-- Guests create orders only through guest_place_order.
DROP POLICY IF EXISTS orders_staff_read ON public.orders;
CREATE POLICY orders_staff_read ON public.orders
    FOR SELECT TO authenticated USING (public.staff_has_access(public.restaurant_of_session(session_id)));
DROP POLICY IF EXISTS orders_staff_insert ON public.orders;
CREATE POLICY orders_staff_insert ON public.orders
    FOR INSERT TO authenticated WITH CHECK (public.staff_has_access(public.restaurant_of_session(session_id)));
DROP POLICY IF EXISTS orders_staff_update ON public.orders;
CREATE POLICY orders_staff_update ON public.orders
    FOR UPDATE TO authenticated
    USING (public.staff_has_access(public.restaurant_of_session(session_id)))
    WITH CHECK (public.staff_has_access(public.restaurant_of_session(session_id)));

DROP POLICY IF EXISTS order_items_staff_read ON public.order_items;
CREATE POLICY order_items_staff_read ON public.order_items
    FOR SELECT TO authenticated USING (public.staff_has_access(public.restaurant_of_order(order_id)));
DROP POLICY IF EXISTS order_items_staff_insert ON public.order_items;
CREATE POLICY order_items_staff_insert ON public.order_items
    FOR INSERT TO authenticated WITH CHECK (public.staff_has_access(public.restaurant_of_order(order_id)));
DROP POLICY IF EXISTS order_items_staff_update ON public.order_items;
CREATE POLICY order_items_staff_update ON public.order_items
    FOR UPDATE TO authenticated
    USING (public.staff_has_access(public.restaurant_of_order(order_id)))
    WITH CHECK (public.staff_has_access(public.restaurant_of_order(order_id)));

-- shift_handovers: staff read and record handovers; a handover cannot be edited or deleted.
DROP POLICY IF EXISTS shift_handovers_staff_read ON public.shift_handovers;
CREATE POLICY shift_handovers_staff_read ON public.shift_handovers
    FOR SELECT TO authenticated USING (public.staff_has_access(restaurant_id));
DROP POLICY IF EXISTS shift_handovers_staff_insert ON public.shift_handovers;
CREATE POLICY shift_handovers_staff_insert ON public.shift_handovers
    FOR INSERT TO authenticated WITH CHECK (public.staff_has_access(restaurant_id));

-- 7. The two reporting views run with the caller's rights (security_invoker, set in 001 and 002),
--    so RLS on the base tables still applies. They are not granted to anon.
