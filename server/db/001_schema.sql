-- SKYOWN ordering database foundation (PostgreSQL 13+).
-- Apply once to an empty database with: psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f server/db/001_schema.sql

CREATE TABLE restaurants (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    slug        text NOT NULL UNIQUE,
    name        text NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT restaurants_slug_not_empty CHECK (length(trim(slug)) > 0)
);

CREATE TABLE restaurant_settings (
    restaurant_id       uuid PRIMARY KEY REFERENCES restaurants(id) ON DELETE CASCADE,
    currency            char(3) NOT NULL DEFAULT 'EGP',
    max_open_tables     integer,
    review_url          text,
    updated_at          timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT settings_max_open_tables_positive CHECK (max_open_tables IS NULL OR max_open_tables > 0)
);

CREATE TABLE dining_tables (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id   uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    table_number    varchar(16) NOT NULL,
    qr_token        varchar(96) UNIQUE,
    is_active       boolean NOT NULL DEFAULT true,
    created_at      timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT dining_tables_number_not_empty CHECK (length(trim(table_number)) > 0),
    CONSTRAINT dining_tables_restaurant_number_unique UNIQUE (restaurant_id, table_number)
);

CREATE TABLE table_sessions (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    table_id    uuid NOT NULL REFERENCES dining_tables(id) ON DELETE RESTRICT,
    opened_at   timestamptz NOT NULL DEFAULT now(),
    closed_at   timestamptz,
    closed_by   uuid,
    CONSTRAINT table_sessions_close_after_open CHECK (closed_at IS NULL OR closed_at >= opened_at)
);

CREATE UNIQUE INDEX table_sessions_one_open_per_table
    ON table_sessions(table_id) WHERE closed_at IS NULL;

CREATE INDEX table_sessions_recent_by_table
    ON table_sessions(table_id, opened_at DESC);

CREATE TABLE guests (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id      uuid NOT NULL REFERENCES table_sessions(id) ON DELETE CASCADE,
    display_name    varchar(60) NOT NULL,
    joined_at       timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT guests_name_not_empty CHECK (length(trim(display_name)) > 0),
    CONSTRAINT guests_id_session_unique UNIQUE (id, session_id)
);

CREATE INDEX guests_by_session ON guests(session_id, joined_at);

CREATE TABLE menu_categories (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id   uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    source_key      text NOT NULL,
    group_key       text NOT NULL CHECK (group_key IN ('bar', 'kitchen')),
    name_ar         text NOT NULL,
    name_en         text NOT NULL,
    sort_order      integer NOT NULL,
    note_ar         text,
    is_active       boolean NOT NULL DEFAULT true,
    CONSTRAINT menu_categories_source_unique UNIQUE (restaurant_id, source_key)
);

CREATE INDEX menu_categories_ordered
    ON menu_categories(restaurant_id, group_key, sort_order);

CREATE TABLE menu_items (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    category_id     uuid NOT NULL REFERENCES menu_categories(id) ON DELETE RESTRICT,
    source_key      text NOT NULL,
    name_ar         text NOT NULL,
    name_en         text NOT NULL,
    price_egp       numeric(10,2) NOT NULL CHECK (price_egp >= 0),
    subheading      text,
    description_ar  text,
    sort_order      integer NOT NULL,
    is_available    boolean NOT NULL DEFAULT true,
    CONSTRAINT menu_items_source_unique UNIQUE (category_id, source_key)
);

CREATE INDEX menu_items_available_by_category
    ON menu_items(category_id, sort_order) WHERE is_available;

CREATE TABLE staff_members (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id   uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    auth_subject    text UNIQUE,
    display_name    varchar(80) NOT NULL,
    role            text NOT NULL CHECK (role IN ('owner', 'manager', 'kitchen', 'floor')),
    is_active       boolean NOT NULL DEFAULT true,
    created_at      timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT staff_name_not_empty CHECK (length(trim(display_name)) > 0)
);

ALTER TABLE table_sessions
    ADD CONSTRAINT table_sessions_closed_by_fk
    FOREIGN KEY (closed_by) REFERENCES staff_members(id) ON DELETE SET NULL;

CREATE TABLE orders (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id      uuid NOT NULL REFERENCES table_sessions(id) ON DELETE RESTRICT,
    guest_id        uuid NOT NULL,
    status          text NOT NULL DEFAULT 'new'
                        CHECK (status IN ('new', 'accepted', 'preparing', 'ready', 'served', 'cancelled')),
    guest_note      text,
    placed_at       timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT orders_guest_same_session
        FOREIGN KEY (guest_id, session_id) REFERENCES guests(id, session_id) ON DELETE RESTRICT
);

CREATE INDEX orders_recent_by_session ON orders(session_id, placed_at DESC);
CREATE INDEX orders_by_status_and_time ON orders(status, placed_at DESC);

CREATE TABLE order_items (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id            uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    menu_item_id        uuid REFERENCES menu_items(id) ON DELETE SET NULL,
    item_name_ar        text NOT NULL,
    item_name_en        text NOT NULL,
    unit_price_egp      numeric(10,2) NOT NULL CHECK (unit_price_egp >= 0),
    quantity            integer NOT NULL CHECK (quantity > 0),
    status              text NOT NULL DEFAULT 'new'
                            CHECK (status IN ('new', 'preparing', 'ready', 'served', 'cancelled')),
    kitchen_note        text,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX order_items_by_order ON order_items(order_id, created_at);
CREATE INDEX order_items_pending ON order_items(status, created_at) WHERE status IN ('new', 'preparing', 'ready');

CREATE TABLE shift_handovers (
    id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id               uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    from_staff_id               uuid REFERENCES staff_members(id) ON DELETE SET NULL,
    to_staff_id                 uuid REFERENCES staff_members(id) ON DELETE SET NULL,
    from_name                   varchar(80) NOT NULL,
    to_name                     varchar(80) NOT NULL,
    notes                       text,
    active_tables_at_handover   integer NOT NULL DEFAULT 0 CHECK (active_tables_at_handover >= 0),
    unresolved_orders           integer NOT NULL DEFAULT 0 CHECK (unresolved_orders >= 0),
    pending_items               integer NOT NULL DEFAULT 0 CHECK (pending_items >= 0),
    handed_over_at              timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT shift_from_name_not_empty CHECK (length(trim(from_name)) > 0),
    CONSTRAINT shift_to_name_not_empty CHECK (length(trim(to_name)) > 0)
);

CREATE INDEX shift_handovers_recent
    ON shift_handovers(restaurant_id, handed_over_at DESC);

CREATE VIEW order_totals AS
SELECT o.id AS order_id,
       COALESCE(SUM(oi.unit_price_egp * oi.quantity) FILTER (WHERE oi.status <> 'cancelled'), 0)::numeric(12,2) AS total_egp
FROM orders AS o
LEFT JOIN order_items AS oi ON oi.order_id = o.id
GROUP BY o.id;

