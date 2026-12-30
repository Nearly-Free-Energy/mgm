-- The ERPNext connection's secret, for the code that calls the books (RFC
-- #494 § 5.1, § 14 amendment 10).
--
-- 20261214100000 stored the integration user's API secret in
-- erpnext_connection_secrets, encrypted, with no grant to any API role, the
-- service role included, and left the function that decrypts it to the code
-- that calls ERPNext. This migration adds it for the connection test.
--
--  1. fn_erpnext_connection_secret(_org_id, _version, _base_url, _api_key)
--     answers the decrypted secret of an organization's connection, or NULL
--     unless the stored connection still has that version, address and API
--     key. The caller names the connection it read, so a secret saved for
--     another address between its read and this call is never sent to the
--     address it read (the rule fn_organization_email_sender_password keeps,
--     20261116210000). It refuses (erpnext_disabled, 55000) while the plugin
--     is off for the organization.
--
--     It contributes no authorization of its own, as fn_get_ems_secret does
--     not (00049): its callers authorize first. Today that is the connection
--     test's route, after composeErpnext ran authorizeOrganization (a
--     getUser()-backed check) and the plugin gate, and read the connection
--     with the person's own client under the staff read policy. The posting
--     job, when it is built, calls it for an organization it leased, and its
--     pull request decides whether the read needs the lease check
--     (CLAUDE.md, worker routes).
--
--     SECURITY DEFINER because no API role holds any privilege on
--     erpnext_connection_secrets, the service role included; an invoker
--     function, as the email sender's is, could not read it.
--
-- Rules a later migration must keep, or revisit here:
--   * Every save that changes the address, the company, the key or the
--     secret adds 1 to version (fn_erpnext_save_connection). Binding to the
--     version alone would then be enough; the address and key are bound as
--     well so a later save path that forgets the version still cannot send
--     a secret to another address.
--   * It is granted to service_role alone: it decrypts, and decryption is
--     the service role's (00049). Nothing grants it to authenticated, anon
--     or mgm_agent (REVOKE ... FROM PUBLIC keeps it from mgm_agent, which
--     is a member of no role).

CREATE FUNCTION public.fn_erpnext_connection_secret(
  _org_id UUID,
  _version INTEGER,
  _base_url TEXT,
  _api_key TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ciphertext BYTEA;
BEGIN
  IF NOT mgm_plugin_enabled_for_org(_org_id, 'erpnext') THEN
    RAISE EXCEPTION 'erpnext_disabled: the ERPNext plugin is off for this organization'
      USING ERRCODE = '55000', DETAIL = 'erpnext_disabled';
  END IF;

  SELECT s.secret_encrypted INTO v_ciphertext
  FROM erpnext_connections c
  JOIN erpnext_connection_secrets s ON s.org_id = c.org_id
  WHERE c.org_id = _org_id
    AND c.version = _version
    AND c.base_url = _base_url
    AND c.api_key = _api_key;

  IF v_ciphertext IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN fn_ems_decrypt_secret(v_ciphertext);
END;
$$;

COMMENT ON FUNCTION public.fn_erpnext_connection_secret(UUID, INTEGER, TEXT, TEXT) IS
  'The decrypted API secret of an organization''s ERPNext connection, or NULL unless the stored connection still has the version, address and API key named. For the service role only; its callers authorize first (the connection test after composeErpnext).';

-- Decrypts a stored credential, so it is the service role's alone (00049):
-- no person, anon or agent token may run it. Its callers authorize the
-- person (or lease the organization) before they build the service client.
REVOKE EXECUTE ON FUNCTION public.fn_erpnext_connection_secret(UUID, INTEGER, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.fn_erpnext_connection_secret(UUID, INTEGER, TEXT, TEXT) TO service_role;
