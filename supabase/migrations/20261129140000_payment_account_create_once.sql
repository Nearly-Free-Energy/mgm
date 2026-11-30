-- Creating an optional merchant account happens once per identical send
-- (payments.save-merchant-account, #310).
--
-- fn_payment_save_account is re-issued with one change, in its create
-- branch. Before inserting, it locks the organization's row (FOR NO KEY
-- UPDATE, so inserts that only reference the organization are not held up)
-- and then, for an account that is not the organization default, looks for
-- one that already holds what the send would store: the same key,
-- environment, name and secret, enabled, last tested successfully and
-- registered for the same notification URL. When one exists it returns that
-- account's id and inserts nothing. Two identical sends that both found no
-- account before testing with the provider (PaymentsCapability.saveMerchantAccount
-- reads before it tests) are therefore answered with one account: the
-- second waits on the first's lock and then finds its row. These are the
-- conditions setupUnchanged in src/lib/payments/capability.ts compares;
-- if they change there, change them here.
--
-- A unique index was considered and not used: accounts migrated from the
-- per-community configuration (00065) and optional accounts created before
-- this change may share a key, environment and name, so an index could fail
-- on an existing database, and an index cannot compare the secret, which is
-- stored encrypted with a fresh nonce each time. The secret is compared here
-- decrypted, as the owner, and never leaves the function.
--
-- The organization default is unchanged: uq_payment_merchant_default_per_org
-- already allows one, so a second concurrent first configuration is refused.
-- The update branch, the privileges (the service role alone) and the
-- signature are unchanged.

CREATE OR REPLACE FUNCTION fn_payment_save_account(_payload jsonb, _account_id uuid, _expected_version integer)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  account uuid;
  current_version integer;
  org uuid := (_payload->>'org_id')::uuid;
  candidate text;
BEGIN
  IF _account_id IS NOT NULL THEN
    SELECT version INTO current_version FROM payment_merchant_accounts WHERE id = _account_id AND org_id = org FOR UPDATE;
    IF current_version IS DISTINCT FROM _expected_version THEN RAISE EXCEPTION 'merchant configuration changed'; END IF;
    UPDATE payment_merchant_accounts SET display_name = _payload->>'display_name', consumer_key = _payload->>'consumer_key', secret_encrypted = (_payload->>'secret_encrypted')::bytea, sandbox = (_payload->>'sandbox')::boolean, base_url = _payload->>'base_url', ipn_id = _payload->>'ipn_id', ipn_url = _payload->>'ipn_url', disabled = false, last_tested_at = now(), last_test_status = 'success', last_test_message = 'Connected' WHERE id = _account_id RETURNING id INTO account;
  ELSE
    -- One create at a time per organization, to the end of the transaction.
    PERFORM 1 FROM organizations WHERE id = org FOR NO KEY UPDATE;
    IF NOT COALESCE((_payload->>'is_default')::boolean, false) THEN
      candidate := fn_ems_decrypt_secret((_payload->>'secret_encrypted')::bytea);
      IF candidate IS NOT NULL THEN
        SELECT a.id INTO account
        FROM payment_merchant_accounts a
        WHERE a.org_id = org
          AND a.provider = 'pesapal'
          AND NOT a.is_default
          AND NOT a.disabled
          AND a.consumer_key = _payload->>'consumer_key'
          AND a.sandbox = (_payload->>'sandbox')::boolean
          AND a.display_name = _payload->>'display_name'
          AND a.ipn_id IS NOT NULL
          AND a.ipn_url = _payload->>'ipn_url'
          AND a.last_test_status = 'success'
          AND fn_ems_decrypt_secret(a.secret_encrypted) = candidate
        ORDER BY a.created_at, a.id
        LIMIT 1;
        IF account IS NOT NULL THEN RETURN account; END IF;
      END IF;
    END IF;
    INSERT INTO payment_merchant_accounts(org_id, display_name, consumer_key, secret_encrypted, sandbox, base_url, ipn_id, ipn_url, is_default, last_tested_at, last_test_status)
    VALUES (org, _payload->>'display_name', _payload->>'consumer_key', (_payload->>'secret_encrypted')::bytea, (_payload->>'sandbox')::boolean, _payload->>'base_url', _payload->>'ipn_id', _payload->>'ipn_url', (_payload->>'is_default')::boolean, now(), 'success')
    RETURNING id INTO account;
  END IF;
  RETURN account;
END $$;

REVOKE ALL ON FUNCTION fn_payment_save_account(jsonb, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION fn_payment_save_account(jsonb, uuid, integer) TO service_role;
