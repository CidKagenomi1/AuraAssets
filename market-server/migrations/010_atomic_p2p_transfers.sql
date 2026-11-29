-- ============================================================================
-- Migration 010: Atomic P2P Transfers & Secure Recipient Lookup (Supabase RPC)
-- Target: Supabase PostgreSQL
--
-- Fixes & Guarantees:
-- 1. Ensures player_transfers & community_donations exist and are in supabase_realtime
-- 2. Binds transfer participants to auth.uid() (from_player_id, to_player_id)
-- 3. Restricts direct table mutations on player_transfers via RLS
-- 4. Provides atomic SECURITY DEFINER RPCs:
--    - find_transfer_recipients(p_query)
--    - execute_p2p_transfer(p_to_username, p_amount, p_note, p_game_date)
--    - claim_transfer_check(p_transfer_id)
--    - claim_all_transfer_checks()
--    - send_community_donation(p_amount, p_note, p_game_date)
-- ============================================================================

-- 1. Ensure base tables exist (idempotent with 009)
CREATE TABLE IF NOT EXISTS player_transfers (
    id TEXT PRIMARY KEY,
    from_user TEXT NOT NULL,
    to_user TEXT NOT NULL,
    amount NUMERIC NOT NULL,
    admin_fee NUMERIC NOT NULL DEFAULT 0,
    total_deduction NUMERIC NOT NULL,
    note TEXT DEFAULT '',
    game_date TEXT,
    claimed BOOLEAN DEFAULT false,
    claimed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE player_transfers ADD COLUMN IF NOT EXISTS from_player_id UUID;
ALTER TABLE player_transfers ADD COLUMN IF NOT EXISTS to_player_id UUID;

CREATE INDEX IF NOT EXISTS idx_player_transfers_to_user ON player_transfers(to_user);
CREATE INDEX IF NOT EXISTS idx_player_transfers_to_user_lower ON player_transfers(LOWER(to_user));
CREATE INDEX IF NOT EXISTS idx_player_transfers_from_user ON player_transfers(from_user);
CREATE INDEX IF NOT EXISTS idx_player_transfers_to_player_claimed ON player_transfers(to_player_id, claimed);
CREATE INDEX IF NOT EXISTS idx_player_transfers_from_player_id ON player_transfers(from_player_id);

CREATE TABLE IF NOT EXISTS community_donations (
    id TEXT PRIMARY KEY,
    donor TEXT NOT NULL,
    total_amount NUMERIC NOT NULL,
    per_player_grant NUMERIC NOT NULL,
    note TEXT DEFAULT '',
    game_date TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE community_donations ADD COLUMN IF NOT EXISTS donor_player_id UUID;
CREATE INDEX IF NOT EXISTS idx_community_donations_created_at ON community_donations(created_at DESC);

-- Ensure full row data is available for Realtime events
ALTER TABLE player_transfers REPLICA IDENTITY FULL;
ALTER TABLE community_donations REPLICA IDENTITY FULL;

-- 2. Harden Row Level Security (RLS)
ALTER TABLE player_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE community_donations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow public all player_transfers" ON player_transfers;
DROP POLICY IF EXISTS "player_transfers_select_participants" ON player_transfers;
CREATE POLICY "player_transfers_select_participants" ON player_transfers
    FOR SELECT
    TO authenticated
    USING (
        auth.uid() = from_player_id
        OR auth.uid() = to_player_id
        OR LOWER(to_user) = LOWER(COALESCE(auth.jwt() -> 'user_metadata' ->> 'username', ''))
        OR LOWER(from_user) = LOWER(COALESCE(auth.jwt() -> 'user_metadata' ->> 'username', ''))
    );

DROP POLICY IF EXISTS "Allow public all community_donations" ON community_donations;
DROP POLICY IF EXISTS "community_donations_select_all" ON community_donations;
CREATE POLICY "community_donations_select_all" ON community_donations
    FOR SELECT
    TO anon, authenticated
    USING (true);

-- 3. Ensure Realtime publication includes both tables
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        BEGIN
            ALTER PUBLICATION supabase_realtime ADD TABLE player_transfers;
        EXCEPTION WHEN duplicate_object THEN NULL;
        END;
        BEGIN
            ALTER PUBLICATION supabase_realtime ADD TABLE community_donations;
        EXCEPTION WHEN duplicate_object THEN NULL;
        END;
    END IF;
END $$;

-- 4. RPC: Search / validate recipient players without exposing save_data
CREATE OR REPLACE FUNCTION find_transfer_recipients(p_query TEXT DEFAULT '')
RETURNS TABLE (
    player_id UUID,
    username TEXT,
    display_name TEXT,
    role TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_q TEXT := LOWER(TRIM(REGEXP_REPLACE(COALESCE(p_query, ''), '^@+', '')));
BEGIN
    IF v_uid IS NULL THEN
        RETURN;
    END IF;

    RETURN QUERY
    SELECT
        ps.player_id,
        ps.username,
        ps.display_name,
        ps.role
    FROM player_saves ps
    WHERE ps.player_id <> v_uid
      AND (
          v_q = ''
          OR LOWER(ps.username) LIKE '%' || v_q || '%'
          OR LOWER(ps.display_name) LIKE '%' || v_q || '%'
      )
    ORDER BY
        CASE
            WHEN v_q <> '' AND (LOWER(ps.username) = v_q OR LOWER(ps.display_name) = v_q) THEN 0
            WHEN v_q <> '' AND (LOWER(ps.username) LIKE v_q || '%' OR LOWER(ps.display_name) LIKE v_q || '%') THEN 1
            ELSE 2
        END,
        ps.updated_at DESC
    LIMIT 10;
END;
$$;

-- 5. RPC: Execute atomic P2P transfer (deducts sender balance & creates unclaimed check)
CREATE OR REPLACE FUNCTION execute_p2p_transfer(
    p_to_username TEXT,
    p_amount NUMERIC,
    p_note TEXT DEFAULT '',
    p_game_date TEXT DEFAULT ''
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_sender_id UUID := auth.uid();
    v_target_clean TEXT := LOWER(TRIM(REGEXP_REPLACE(COALESCE(p_to_username, ''), '^@+', '')));
    v_amount NUMERIC := ROUND(COALESCE(p_amount, 0));
    v_admin_fee NUMERIC;
    v_total_deduction NUMERIC;
    v_sender RECORD;
    v_recipient RECORD;
    v_new_balance NUMERIC;
    v_new_save JSONB;
    v_transfer_id TEXT;
    v_from_name TEXT;
    v_to_name TEXT;
    v_clean_note TEXT := LEFT(TRIM(COALESCE(p_note, '')), 120);
    v_clean_date TEXT := NULLIF(TRIM(COALESCE(p_game_date, '')), '');
    v_created_at TIMESTAMPTZ := NOW();
BEGIN
    IF v_sender_id IS NULL THEN
        RAISE EXCEPTION 'AUTH_REQUIRED: Sesi login cloud tidak aktif. Silakan login ulang terlebih dahulu.';
    END IF;

    IF v_target_clean = '' THEN
        RAISE EXCEPTION 'INVALID_RECIPIENT: Username penerima tidak boleh kosong.';
    END IF;

    IF v_amount IS NULL OR v_amount <= 0 THEN
        RAISE EXCEPTION 'INVALID_AMOUNT: Nominal transfer harus lebih besar dari $ 0.';
    END IF;

    v_admin_fee := GREATEST(1, CEIL(v_amount::NUMERIC / 100)::NUMERIC);
    v_total_deduction := v_amount + v_admin_fee;

    -- Lock sender row to prevent concurrent double-spend
    SELECT player_id, username, display_name, balance, net_worth, save_data
    INTO v_sender
    FROM player_saves
    WHERE player_id = v_sender_id
    FOR UPDATE;

    IF v_sender.player_id IS NULL THEN
        RAISE EXCEPTION 'SENDER_NOT_SYNCED: Profil Anda belum tersinkron ke server cloud. Silakan simpan atau login ulang.';
    END IF;

    -- Find recipient by username or display_name (case-insensitive)
    SELECT player_id, username, display_name
    INTO v_recipient
    FROM player_saves
    WHERE LOWER(username) = v_target_clean
       OR LOWER(display_name) = v_target_clean
    ORDER BY CASE WHEN LOWER(username) = v_target_clean THEN 0 ELSE 1 END
    LIMIT 1;

    IF v_recipient.player_id IS NULL THEN
        RAISE EXCEPTION 'RECIPIENT_NOT_FOUND: Pemain "%" tidak ditemukan atau belum pernah sinkron ke cloud.', v_target_clean;
    END IF;

    IF v_recipient.player_id = v_sender_id THEN
        RAISE EXCEPTION 'SELF_TRANSFER: Anda tidak dapat mentransfer dana ke akun Anda sendiri.';
    END IF;

    IF COALESCE(v_sender.balance, 0) < v_total_deduction THEN
        RAISE EXCEPTION 'INSUFFICIENT_BALANCE: Saldo cloud Anda ($ %) tidak mencukupi untuk transfer + biaya admin ($ %).',
            COALESCE(v_sender.balance, 0), v_total_deduction;
    END IF;

    v_new_balance := COALESCE(v_sender.balance, 0) - v_total_deduction;
    v_new_save := COALESCE(v_sender.save_data, '{}'::jsonb);
    IF jsonb_typeof(v_new_save->'player') = 'object' THEN
        v_new_save := jsonb_set(v_new_save, '{player,balance}', to_jsonb(v_new_balance), true);
    END IF;

    UPDATE player_saves
    SET balance = v_new_balance,
        net_worth = GREATEST(0, COALESCE(net_worth, 0) - v_total_deduction),
        save_data = v_new_save,
        updated_at = v_created_at
    WHERE player_id = v_sender_id;

    v_transfer_id := 'trf_' || FLOOR(EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::BIGINT::TEXT || '_' || SUBSTR(MD5(RANDOM()::TEXT), 1, 6);
    v_from_name := COALESCE(NULLIF(TRIM(v_sender.display_name), ''), v_sender.username);
    v_to_name := COALESCE(NULLIF(TRIM(v_recipient.display_name), ''), v_recipient.username);

    INSERT INTO player_transfers (
        id, from_player_id, to_player_id, from_user, to_user,
        amount, admin_fee, total_deduction, note, game_date, claimed, created_at
    ) VALUES (
        v_transfer_id, v_sender_id, v_recipient.player_id, v_from_name, v_to_name,
        v_amount, v_admin_fee, v_total_deduction, v_clean_note, v_clean_date, false, v_created_at
    );

    RETURN jsonb_build_object(
        'id', v_transfer_id,
        'from_player_id', v_sender_id,
        'to_player_id', v_recipient.player_id,
        'from', v_from_name,
        'to', v_to_name,
        'to_username', v_recipient.username,
        'amount', v_amount,
        'adminFee', v_admin_fee,
        'totalDeduction', v_total_deduction,
        'note', v_clean_note,
        'gameDate', v_clean_date,
        'senderBalanceAfter', v_new_balance,
        'timestamp', FLOOR(EXTRACT(EPOCH FROM v_created_at) * 1000)::BIGINT
    );
END;
$$;

-- 6. RPC: Claim single transfer check atomically (prevents double-claim across tabs/devices)
CREATE OR REPLACE FUNCTION claim_transfer_check(p_transfer_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_recipient RECORD;
    v_trf RECORD;
    v_new_balance NUMERIC;
    v_new_save JSONB;
    v_meta_user TEXT := LOWER(COALESCE(auth.jwt() -> 'user_metadata' ->> 'username', ''));
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'AUTH_REQUIRED: Sesi login cloud tidak aktif. Silakan login ulang.';
    END IF;

    SELECT player_id, username, display_name, balance, net_worth, save_data
    INTO v_recipient
    FROM player_saves
    WHERE player_id = v_uid
    FOR UPDATE;

    UPDATE player_transfers
    SET claimed = true,
        claimed_at = NOW(),
        to_player_id = COALESCE(to_player_id, v_uid)
    WHERE id = p_transfer_id
      AND claimed = false
      AND (
          to_player_id = v_uid
          OR (v_recipient.username IS NOT NULL AND LOWER(to_user) = LOWER(v_recipient.username))
          OR (v_recipient.display_name IS NOT NULL AND LOWER(to_user) = LOWER(v_recipient.display_name))
          OR (v_meta_user <> '' AND LOWER(to_user) = v_meta_user)
      )
    RETURNING * INTO v_trf;

    IF v_trf.id IS NULL THEN
        IF EXISTS (
            SELECT 1 FROM player_transfers
            WHERE id = p_transfer_id
              AND claimed = true
              AND (
                  to_player_id = v_uid
                  OR (v_recipient.username IS NOT NULL AND LOWER(to_user) = LOWER(v_recipient.username))
                  OR (v_recipient.display_name IS NOT NULL AND LOWER(to_user) = LOWER(v_recipient.display_name))
                  OR (v_meta_user <> '' AND LOWER(to_user) = v_meta_user)
              )
        ) THEN
            RETURN jsonb_build_object(
                'ok', false,
                'already_claimed', true,
                'id', p_transfer_id
            );
        END IF;

        RAISE EXCEPTION 'TRANSFER_NOT_FOUND: Cek transfer tidak ditemukan atau bukan milik akun Anda.';
    END IF;

    IF v_recipient.player_id IS NOT NULL THEN
        v_new_balance := COALESCE(v_recipient.balance, 0) + COALESCE(v_trf.amount, 0);
        v_new_save := COALESCE(v_recipient.save_data, '{}'::jsonb);
        IF jsonb_typeof(v_new_save->'player') = 'object' THEN
            v_new_save := jsonb_set(v_new_save, '{player,balance}', to_jsonb(v_new_balance), true);
        END IF;

        UPDATE player_saves
        SET balance = v_new_balance,
            net_worth = COALESCE(net_worth, 0) + COALESCE(v_trf.amount, 0),
            save_data = v_new_save,
            updated_at = NOW()
        WHERE player_id = v_uid;
    END IF;

    RETURN jsonb_build_object(
        'ok', true,
        'already_claimed', false,
        'id', v_trf.id,
        'amount', v_trf.amount,
        'from', v_trf.from_user,
        'to', v_trf.to_user,
        'claimedAt', FLOOR(EXTRACT(EPOCH FROM v_trf.claimed_at) * 1000)::BIGINT
    );
END;
$$;

-- 7. RPC: Claim all unclaimed transfer checks for current player atomically
CREATE OR REPLACE FUNCTION claim_all_transfer_checks()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_recipient RECORD;
    v_claimed_ids TEXT[] := '{}';
    v_total_amount NUMERIC := 0;
    v_new_balance NUMERIC;
    v_new_save JSONB;
    v_meta_user TEXT := LOWER(COALESCE(auth.jwt() -> 'user_metadata' ->> 'username', ''));
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'AUTH_REQUIRED: Sesi login cloud tidak aktif. Silakan login ulang.';
    END IF;

    SELECT player_id, username, display_name, balance, net_worth, save_data
    INTO v_recipient
    FROM player_saves
    WHERE player_id = v_uid
    FOR UPDATE;

    WITH claimed_rows AS (
        UPDATE player_transfers
        SET claimed = true,
            claimed_at = NOW(),
            to_player_id = COALESCE(to_player_id, v_uid)
        WHERE claimed = false
          AND (
              to_player_id = v_uid
              OR (v_recipient.username IS NOT NULL AND LOWER(to_user) = LOWER(v_recipient.username))
              OR (v_recipient.display_name IS NOT NULL AND LOWER(to_user) = LOWER(v_recipient.display_name))
              OR (v_meta_user <> '' AND LOWER(to_user) = v_meta_user)
          )
        RETURNING id, amount
    )
    SELECT COALESCE(ARRAY_AGG(id), '{}'), COALESCE(SUM(amount), 0)
    INTO v_claimed_ids, v_total_amount
    FROM claimed_rows;

    IF v_total_amount > 0 AND v_recipient.player_id IS NOT NULL THEN
        v_new_balance := COALESCE(v_recipient.balance, 0) + v_total_amount;
        v_new_save := COALESCE(v_recipient.save_data, '{}'::jsonb);
        IF jsonb_typeof(v_new_save->'player') = 'object' THEN
            v_new_save := jsonb_set(v_new_save, '{player,balance}', to_jsonb(v_new_balance), true);
        END IF;

        UPDATE player_saves
        SET balance = v_new_balance,
            net_worth = COALESCE(net_worth, 0) + v_total_amount,
            save_data = v_new_save,
            updated_at = NOW()
        WHERE player_id = v_uid;
    END IF;

    RETURN jsonb_build_object(
        'ok', true,
        'claimedIds', to_jsonb(v_claimed_ids),
        'count', COALESCE(ARRAY_LENGTH(v_claimed_ids, 1), 0),
        'totalAmount', v_total_amount
    );
END;
$$;

-- 8. RPC: Send Community Donation atomically
CREATE OR REPLACE FUNCTION send_community_donation(
    p_amount NUMERIC,
    p_note TEXT DEFAULT '',
    p_game_date TEXT DEFAULT ''
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_donor_id UUID := auth.uid();
    v_amount NUMERIC := ROUND(COALESCE(p_amount, 0));
    v_per_player NUMERIC;
    v_donor RECORD;
    v_new_balance NUMERIC;
    v_new_save JSONB;
    v_grant_id TEXT;
    v_donor_name TEXT;
    v_clean_note TEXT;
    v_clean_date TEXT := NULLIF(TRIM(COALESCE(p_game_date, '')), '');
    v_created_at TIMESTAMPTZ := NOW();
BEGIN
    IF v_donor_id IS NULL THEN
        RAISE EXCEPTION 'AUTH_REQUIRED: Sesi login cloud tidak aktif. Silakan login ulang.';
    END IF;

    IF v_amount IS NULL OR v_amount < 100 THEN
        RAISE EXCEPTION 'INVALID_AMOUNT: Minimal donasi ke Kotak Komunitas adalah $ 100.';
    END IF;

    SELECT player_id, username, display_name, balance, net_worth, save_data
    INTO v_donor
    FROM player_saves
    WHERE player_id = v_donor_id
    FOR UPDATE;

    IF v_donor.player_id IS NULL THEN
        RAISE EXCEPTION 'SENDER_NOT_SYNCED: Profil Anda belum tersinkron ke cloud.';
    END IF;

    IF COALESCE(v_donor.balance, 0) < v_amount THEN
        RAISE EXCEPTION 'INSUFFICIENT_BALANCE: Saldo cloud tidak mencukupi.';
    END IF;

    v_new_balance := COALESCE(v_donor.balance, 0) - v_amount;
    v_new_save := COALESCE(v_donor.save_data, '{}'::jsonb);
    IF jsonb_typeof(v_new_save->'player') = 'object' THEN
        v_new_save := jsonb_set(v_new_save, '{player,balance}', to_jsonb(v_new_balance), true);
    END IF;

    UPDATE player_saves
    SET balance = v_new_balance,
        net_worth = GREATEST(0, COALESCE(net_worth, 0) - v_amount),
        save_data = v_new_save,
        updated_at = v_created_at
    WHERE player_id = v_donor_id;

    v_per_player := GREATEST(50, ROUND(v_amount * 0.20));
    v_grant_id := 'cg_' || FLOOR(EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::BIGINT::TEXT || '_' || SUBSTR(MD5(RANDOM()::TEXT), 1, 6);
    v_donor_name := COALESCE(NULLIF(TRIM(v_donor.display_name), ''), v_donor.username);
    v_clean_note := COALESCE(NULLIF(LEFT(TRIM(COALESCE(p_note, '')), 120), ''), 'Semoga bermanfaat untuk akselerasi portofolio Anda!');

    INSERT INTO community_donations (
        id, donor_player_id, donor, total_amount, per_player_grant, note, game_date, created_at
    ) VALUES (
        v_grant_id, v_donor_id, v_donor_name, v_amount, v_per_player, v_clean_note, v_clean_date, v_created_at
    );

    RETURN jsonb_build_object(
        'id', v_grant_id,
        'donor', v_donor_name,
        'totalAmount', v_amount,
        'perPlayerGrant', v_per_player,
        'note', v_clean_note,
        'gameDate', v_clean_date,
        'timestamp', FLOOR(EXTRACT(EPOCH FROM v_created_at) * 1000)::BIGINT
    );
END;
$$;

-- 9. Grants
GRANT EXECUTE ON FUNCTION find_transfer_recipients(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION execute_p2p_transfer(TEXT, NUMERIC, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION claim_transfer_check(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION claim_all_transfer_checks() TO authenticated;
GRANT EXECUTE ON FUNCTION send_community_donation(NUMERIC, TEXT, TEXT) TO authenticated;
