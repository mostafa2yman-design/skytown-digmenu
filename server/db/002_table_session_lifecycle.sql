-- SKYOWN table-session lifecycle safeguards.
-- Run after 001_schema.sql and before 003_seed_menu.sql. Safe to re-run.

CREATE INDEX IF NOT EXISTS table_sessions_closed_recent
    ON table_sessions(table_id, closed_at DESC)
    WHERE closed_at IS NOT NULL;

CREATE OR REPLACE FUNCTION guard_table_session_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'Table sessions are retained for history and cannot be deleted';
    END IF;

    IF NEW.table_id IS DISTINCT FROM OLD.table_id OR NEW.opened_at IS DISTINCT FROM OLD.opened_at THEN
        RAISE EXCEPTION 'A table session cannot be moved or have its opening time changed';
    END IF;

    IF OLD.closed_at IS NOT NULL THEN
        RAISE EXCEPTION 'A closed table session is immutable; open a new session for this table';
    END IF;

    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION guard_guest_session_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
    checked_session_id uuid;
    session_close_time timestamptz;
BEGIN
    IF TG_OP = 'UPDATE' AND NEW.session_id IS DISTINCT FROM OLD.session_id THEN
        RAISE EXCEPTION 'A guest cannot be moved to another table session';
    END IF;

    checked_session_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.session_id ELSE NEW.session_id END;
    SELECT closed_at INTO session_close_time FROM public.table_sessions WHERE id = checked_session_id FOR SHARE;
    IF session_close_time IS NOT NULL THEN
        RAISE EXCEPTION 'Guests in a closed table session cannot be changed';
    END IF;

    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION guard_order_session_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
    checked_session_id uuid;
    session_close_time timestamptz;
BEGIN
    IF TG_OP = 'UPDATE' AND NEW.session_id IS DISTINCT FROM OLD.session_id THEN
        RAISE EXCEPTION 'An order cannot be moved to another table session';
    END IF;

    checked_session_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.session_id ELSE NEW.session_id END;
    SELECT closed_at INTO session_close_time FROM public.table_sessions WHERE id = checked_session_id FOR SHARE;
    IF session_close_time IS NOT NULL THEN
        RAISE EXCEPTION 'Orders in a closed table session cannot be changed';
    END IF;

    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION guard_order_item_session_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
    checked_order_id uuid;
    session_close_time timestamptz;
BEGIN
    IF TG_OP = 'UPDATE' AND NEW.order_id IS DISTINCT FROM OLD.order_id THEN
        RAISE EXCEPTION 'An order item cannot be moved to another order';
    END IF;

    checked_order_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.order_id ELSE NEW.order_id END;
    SELECT ts.closed_at INTO session_close_time
    FROM public.orders AS o
    JOIN public.table_sessions AS ts ON ts.id = o.session_id
    WHERE o.id = checked_order_id
    FOR SHARE OF ts;

    IF session_close_time IS NOT NULL THEN
        RAISE EXCEPTION 'Items in a closed table session cannot be changed';
    END IF;

    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS table_sessions_lifecycle_guard ON table_sessions;
CREATE TRIGGER table_sessions_lifecycle_guard
    BEFORE UPDATE OR DELETE ON table_sessions
    FOR EACH ROW EXECUTE FUNCTION guard_table_session_lifecycle();

DROP TRIGGER IF EXISTS guests_session_lifecycle_guard ON guests;
CREATE TRIGGER guests_session_lifecycle_guard
    BEFORE INSERT OR UPDATE OR DELETE ON guests
    FOR EACH ROW EXECUTE FUNCTION guard_guest_session_lifecycle();

DROP TRIGGER IF EXISTS orders_session_lifecycle_guard ON orders;
CREATE TRIGGER orders_session_lifecycle_guard
    BEFORE INSERT OR UPDATE OR DELETE ON orders
    FOR EACH ROW EXECUTE FUNCTION guard_order_session_lifecycle();

DROP TRIGGER IF EXISTS order_items_session_lifecycle_guard ON order_items;
CREATE TRIGGER order_items_session_lifecycle_guard
    BEFORE INSERT OR UPDATE OR DELETE ON order_items
    FOR EACH ROW EXECUTE FUNCTION guard_order_item_session_lifecycle();

-- security_invoker makes the view respect the caller's row security (PostgreSQL 15+).
DROP VIEW IF EXISTS table_session_overview;
CREATE VIEW table_session_overview WITH (security_invoker = true) AS
SELECT r.id AS restaurant_id,
       t.id AS table_id,
       t.table_number,
       s.id AS session_id,
       s.opened_at,
       s.closed_at,
       s.closed_by,
       (s.closed_at IS NULL) AS is_open,
       totals.order_count,
       totals.pending_items,
       totals.total_egp
FROM table_sessions AS s
JOIN dining_tables AS t ON t.id = s.table_id
JOIN restaurants AS r ON r.id = t.restaurant_id
CROSS JOIN LATERAL (
    SELECT COUNT(DISTINCT o.id)::integer AS order_count,
           (COUNT(oi.id) FILTER (WHERE oi.status IN ('new', 'preparing', 'ready')))::integer AS pending_items,
           COALESCE(SUM(oi.unit_price_egp * oi.quantity)
               FILTER (WHERE oi.status <> 'cancelled'), 0)::numeric(12,2) AS total_egp
    FROM orders AS o
    LEFT JOIN order_items AS oi ON oi.order_id = o.id
    WHERE o.session_id = s.id
) AS totals;
