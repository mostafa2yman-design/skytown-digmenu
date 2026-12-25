-- 008_staff_admin.sql
-- Staff management for the owner (staff-admin.html).
--
-- Run after 001..007. Safe to run again (every step is idempotent).
--
-- What this file does:
--   1. Closes direct writes to staff_members from the browser. Before this file,
--      owners AND managers could insert or update staff rows straight through the
--      API, which skips every rule below (a manager could make themselves owner).
--      Reads stay as they were (004). All changes now go through the RPCs below.
--   2. staff_list(): owner only. Returns the restaurant's staff with the login email.
--   3. staff_link_user(email, name, role): owner only. Links an existing Supabase
--      Auth user to a staff row (creates it, or reactivates / updates it).
--      The account itself is created in the Supabase dashboard, never here.
--   4. staff_set_role(id, role) and staff_set_active(id, active): owner only.
--   5. Guards: the caller must be an active owner of the restaurant. The last active
--      owner cannot be demoted or deactivated. An owner cannot change their own role
--      or deactivate themselves. Names are trimmed and limited to 60 characters.
--   6. Grants: anon and PUBLIC get nothing; authenticated gets EXECUTE only.
--
-- Error codes the app maps to Arabic text:
--   42501  caller is not an active owner
--   SA001  no Supabase account with that email (create it in Authentication first)
--   SA002  this would leave the restaurant without an active owner
--   SA003  an owner cannot change their own role or deactivate themselves
--   SA004  that account is already linked to another restaurant
--   P0002  staff member not found
--   22023  invalid input (email, name, role)

-- 1. Direct writes to staff_members are closed ------------------------------
DROP POLICY IF EXISTS staff_members_configure_insert ON public.staff_members;
DROP POLICY IF EXISTS staff_members_configure_update ON public.staff_members;
REVOKE INSERT, UPDATE, DELETE ON public.staff_members FROM PUBLIC, anon, authenticated;

-- 2. Helpers ----------------------------------------------------------------
-- The restaurant of the signed-in user, if they are an active owner. NULL otherwise.
-- auth_user_id is unique, so a user has at most one staff row.
CREATE OR REPLACE FUNCTION public.staff_owner_restaurant()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT sm.restaurant_id
    FROM public.staff_members AS sm
    WHERE sm.auth_user_id = auth.uid()
      AND sm.is_active
      AND sm.role = 'owner'
    LIMIT 1
$$;

-- Number of active owners in a restaurant, not counting one staff row.
CREATE OR REPLACE FUNCTION public.staff_other_active_owners(p_restaurant_id uuid, p_except_staff_id uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT count(*)::integer
    FROM public.staff_members AS sm
    WHERE sm.restaurant_id = p_restaurant_id
      AND sm.role = 'owner'
      AND sm.is_active
      AND sm.id <> p_except_staff_id
$$;

REVOKE ALL ON FUNCTION public.staff_owner_restaurant() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.staff_other_active_owners(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- 3. staff_list() -----------------------------------------------------------
-- Returns a JSON array: id, display_name, email, role, is_active, is_self.
CREATE OR REPLACE FUNCTION public.staff_list()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_restaurant_id uuid;
    v_result        jsonb;
BEGIN
    v_restaurant_id := public.staff_owner_restaurant();
    IF v_restaurant_id IS NULL THEN
        RAISE EXCEPTION 'Owner access is required' USING ERRCODE = '42501';
    END IF;

    SELECT coalesce(jsonb_agg(row_data ORDER BY row_data->>'role' <> 'owner', row_data->>'display_name'), '[]'::jsonb)
    INTO v_result
    FROM (
        SELECT jsonb_build_object(
            'id', sm.id,
            'display_name', sm.display_name,
            'email', u.email,
            'role', sm.role,
            'is_active', sm.is_active,
            'is_self', (sm.auth_user_id IS NOT DISTINCT FROM auth.uid())
        ) AS row_data
        FROM public.staff_members AS sm
        LEFT JOIN auth.users AS u ON u.id = sm.auth_user_id
        WHERE sm.restaurant_id = v_restaurant_id
    ) AS rows_to_list;

    RETURN v_result;
END;
$$;

-- 4. staff_link_user(email, name, role) -------------------------------------
CREATE OR REPLACE FUNCTION public.staff_link_user(p_email text, p_name text, p_role text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_restaurant_id uuid;
    v_email         text := lower(btrim(coalesce(p_email, '')));
    v_name          text := btrim(coalesce(p_name, ''));
    v_user_id       uuid;
    v_row           public.staff_members%ROWTYPE;
    v_id            uuid;
BEGIN
    v_restaurant_id := public.staff_owner_restaurant();
    IF v_restaurant_id IS NULL THEN
        RAISE EXCEPTION 'Owner access is required' USING ERRCODE = '42501';
    END IF;

    IF v_email = '' OR char_length(v_email) > 254 OR position('@' IN v_email) < 2 THEN
        RAISE EXCEPTION 'Email is not valid' USING ERRCODE = '22023';
    END IF;
    IF v_name = '' OR char_length(v_name) > 60 THEN
        RAISE EXCEPTION 'Name is required (max 60 characters)' USING ERRCODE = '22023';
    END IF;
    IF p_role IS NULL OR p_role NOT IN ('owner', 'manager', 'kitchen', 'floor') THEN
        RAISE EXCEPTION 'Role is not valid' USING ERRCODE = '22023';
    END IF;

    SELECT u.id INTO v_user_id
    FROM auth.users AS u
    WHERE lower(u.email) = v_email
    ORDER BY u.created_at, u.id
    LIMIT 1;
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'No Supabase Auth account for this email' USING ERRCODE = 'SA001';
    END IF;

    SELECT sm.* INTO v_row
    FROM public.staff_members AS sm
    WHERE sm.auth_user_id = v_user_id
    FOR UPDATE;

    IF FOUND THEN
        IF v_row.restaurant_id <> v_restaurant_id THEN
            RAISE EXCEPTION 'Account is linked to another restaurant' USING ERRCODE = 'SA004';
        END IF;

        -- The owner's own row: name may change, role may not.
        IF v_row.auth_user_id = auth.uid() AND p_role <> v_row.role THEN
            RAISE EXCEPTION 'Owner cannot change their own role' USING ERRCODE = 'SA003';
        END IF;

        -- Demoting an active owner must leave another active owner.
        IF v_row.role = 'owner' AND v_row.is_active AND p_role <> 'owner'
           AND public.staff_other_active_owners(v_restaurant_id, v_row.id) = 0 THEN
            RAISE EXCEPTION 'Restaurant needs at least one active owner' USING ERRCODE = 'SA002';
        END IF;

        UPDATE public.staff_members
        SET display_name = v_name, role = p_role, is_active = true
        WHERE id = v_row.id;
        v_id := v_row.id;
    ELSE
        INSERT INTO public.staff_members (restaurant_id, auth_user_id, display_name, role, is_active)
        VALUES (v_restaurant_id, v_user_id, v_name, p_role, true)
        RETURNING id INTO v_id;
    END IF;

    RETURN jsonb_build_object('id', v_id, 'role', p_role, 'is_active', true);
END;
$$;

-- 5. staff_set_role(id, role) -----------------------------------------------
CREATE OR REPLACE FUNCTION public.staff_set_role(p_staff_id uuid, p_role text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_restaurant_id uuid;
    v_row           public.staff_members%ROWTYPE;
BEGIN
    v_restaurant_id := public.staff_owner_restaurant();
    IF v_restaurant_id IS NULL THEN
        RAISE EXCEPTION 'Owner access is required' USING ERRCODE = '42501';
    END IF;

    IF p_role IS NULL OR p_role NOT IN ('owner', 'manager', 'kitchen', 'floor') THEN
        RAISE EXCEPTION 'Role is not valid' USING ERRCODE = '22023';
    END IF;

    SELECT sm.* INTO v_row
    FROM public.staff_members AS sm
    WHERE sm.id = p_staff_id AND sm.restaurant_id = v_restaurant_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Staff member not found' USING ERRCODE = 'P0002';
    END IF;

    IF v_row.auth_user_id IS NOT DISTINCT FROM auth.uid() THEN
        IF p_role = v_row.role THEN
            RETURN jsonb_build_object('id', v_row.id, 'role', v_row.role, 'is_active', v_row.is_active);
        END IF;
        RAISE EXCEPTION 'Owner cannot change their own role' USING ERRCODE = 'SA003';
    END IF;

    IF v_row.role = 'owner' AND v_row.is_active AND p_role <> 'owner'
       AND public.staff_other_active_owners(v_restaurant_id, v_row.id) = 0 THEN
        RAISE EXCEPTION 'Restaurant needs at least one active owner' USING ERRCODE = 'SA002';
    END IF;

    UPDATE public.staff_members SET role = p_role WHERE id = v_row.id;

    RETURN jsonb_build_object('id', v_row.id, 'role', p_role, 'is_active', v_row.is_active);
END;
$$;

-- 6. staff_set_active(id, active) -------------------------------------------
CREATE OR REPLACE FUNCTION public.staff_set_active(p_staff_id uuid, p_active boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_restaurant_id uuid;
    v_row           public.staff_members%ROWTYPE;
BEGIN
    v_restaurant_id := public.staff_owner_restaurant();
    IF v_restaurant_id IS NULL THEN
        RAISE EXCEPTION 'Owner access is required' USING ERRCODE = '42501';
    END IF;

    IF p_active IS NULL THEN
        RAISE EXCEPTION 'Active flag is required' USING ERRCODE = '22023';
    END IF;

    SELECT sm.* INTO v_row
    FROM public.staff_members AS sm
    WHERE sm.id = p_staff_id AND sm.restaurant_id = v_restaurant_id
    FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Staff member not found' USING ERRCODE = 'P0002';
    END IF;

    IF v_row.auth_user_id IS NOT DISTINCT FROM auth.uid() THEN
        IF p_active = v_row.is_active THEN
            RETURN jsonb_build_object('id', v_row.id, 'role', v_row.role, 'is_active', v_row.is_active);
        END IF;
        RAISE EXCEPTION 'Owner cannot deactivate themselves' USING ERRCODE = 'SA003';
    END IF;

    IF NOT p_active AND v_row.role = 'owner' AND v_row.is_active
       AND public.staff_other_active_owners(v_restaurant_id, v_row.id) = 0 THEN
        RAISE EXCEPTION 'Restaurant needs at least one active owner' USING ERRCODE = 'SA002';
    END IF;

    UPDATE public.staff_members SET is_active = p_active WHERE id = v_row.id;

    RETURN jsonb_build_object('id', v_row.id, 'role', v_row.role, 'is_active', p_active);
END;
$$;

-- 7. Grants -----------------------------------------------------------------
REVOKE ALL ON FUNCTION
    public.staff_list(),
    public.staff_link_user(text, text, text),
    public.staff_set_role(uuid, text),
    public.staff_set_active(uuid, boolean)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.staff_list(),
    public.staff_link_user(text, text, text),
    public.staff_set_role(uuid, text),
    public.staff_set_active(uuid, boolean)
TO authenticated;
