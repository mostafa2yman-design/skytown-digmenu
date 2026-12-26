-- SKYOWN order notes for guests: the guest's own order list shows the note they wrote.
-- Run after 005_waiter_actions.sql. Safe to run again.
--
-- What it changes:
--   guest_table_orders now also returns guest_note for each order.
--   Nothing else changes: the table, the columns and guest_place_order (which already stores
--   guest_note) stay as they are. The site still sends orders without this file; only the note
--   on the guest's own list needs it.

-- 1. Guest order list: same rules as 004 (QR token and seat check), plus guest_note.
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
                'guest_note', o.guest_note,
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

-- 2. Same access as before (guests call it with the anon key). Repeated on purpose so this file alone is complete.
GRANT EXECUTE ON FUNCTION public.guest_table_orders(text, uuid) TO anon, authenticated;
