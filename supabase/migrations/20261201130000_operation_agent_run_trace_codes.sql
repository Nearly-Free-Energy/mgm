-- The trace check learns three read refusals (#133 A3-6b). It follows
-- 20261130120000_operation_agent_runs.sql and re-issues only
-- public.fn_operation_agent_run_trace_shape_error.
--
-- What changes: the closed list of read-refusal codes a stored trace may
-- carry (c_codes) gains `no_access`, `read_failed` and `plugin_disabled`, the
-- three codes the host reader (src/lib/gui/host/server/harness-read.ts) adds
-- to READ_REFUSALS in src/lib/assistant/harness/ports.ts. Without them a run
-- whose read was refused for any of them would fail the shape check, and its
-- finish would record the run as an error with an empty trace (header item 8
-- of the run-record migration). `plugin_disabled` is a plugin the view needs
-- being off, kept apart from `assistant_disabled` so a trace never says the
-- assistant is off when it is the operations plugin. Nothing else in the
-- function changes; the two lists stay in step
-- through src/lib/assistant/harness/__tests__/trace-sql-mirror.test.ts, which
-- reads the newest migration that defines the function, this one.
--
-- If READ_REFUSALS gains or loses a code, re-issue the function again in a
-- new migration, with its test, in the pull request that changes the list.
--
-- The function is pure (no table read), so no data changes and no cutover is
-- needed; a stored trace is not re-checked. CREATE OR REPLACE keeps the
-- function's grants and the REVOKE below repeats them: executable by no API
-- role.

CREATE OR REPLACE FUNCTION public.fn_operation_agent_run_trace_shape_error(_trace JSONB)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  -- src/lib/assistant/harness/trace.ts: TOOL_ID_RE, EVIDENCE_POINTER_RE,
  -- TRACE_MAX_POINTERS, TOOL_REFUSALS; budgets.ts BUDGET_KINDS; ports.ts
  -- READ_REFUSALS. Header item 7: if any changes, this changes with it.
  c_tool         CONSTANT TEXT := '^[a-z][a-z0-9_.-]{0,63}$';
  c_pointer      CONSTANT TEXT :=
    '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(#/items(/[A-Za-z0-9_-]{1,64}){1,5})?$';
  c_max_events   CONSTANT INTEGER := 32;
  c_max_pointers CONSTANT INTEGER := 200;
  -- The loop's last step is 12; a budget stop before a thirteenth is step 13.
  c_max_step     CONSTANT INTEGER := 13;
  c_step_kinds   CONSTANT TEXT[] := ARRAY[
    'step_start', 'aborted', 'gate_denied', 'adapter_failed', 'proposal_invalid', 'proposed_result'];
  c_kinds        CONSTANT TEXT[] := ARRAY[
    'step_start', 'tool_call', 'tool_refused', 'read_refused', 'budget_stop', 'aborted',
    'gate_denied', 'adapter_failed', 'proposal_invalid', 'proposed_result'];
  c_reasons      CONSTANT TEXT[] := ARRAY['unknown_tool', 'arguments_not_accepted'];
  c_codes        CONSTANT TEXT[] := ARRAY[
    'assistant_disabled', 'gate_unavailable', 'not_listed', 'refused_reference', 'output_too_large',
    'no_access', 'read_failed', 'plugin_disabled'];
  c_budgets      CONSTANT TEXT[] := ARRAY['model_calls', 'tool_calls', 'wall_clock', 'tokens', 'cost'];
  v_event JSONB;
  v_kind  TEXT;
  v_keys  TEXT[];
  v_want  TEXT[];
  v_step  NUMERIC;
  v_ptr   JSONB;
BEGIN
  IF _trace IS NULL OR jsonb_typeof(_trace) IS DISTINCT FROM 'array' THEN
    RETURN 'not_an_array';
  END IF;
  IF jsonb_array_length(_trace) > c_max_events THEN
    RETURN 'too_many_events';
  END IF;

  FOR v_event IN SELECT e.value FROM jsonb_array_elements(_trace) e LOOP
    IF jsonb_typeof(v_event) IS DISTINCT FROM 'object' THEN
      RETURN 'event_not_object';
    END IF;
    IF jsonb_typeof(v_event->'kind') IS DISTINCT FROM 'string' OR (v_event->>'kind') <> ALL (c_kinds) THEN
      RETURN 'event_kind';
    END IF;
    v_kind := v_event->>'kind';

    v_want := CASE
      WHEN v_kind = ANY (c_step_kinds) THEN ARRAY['kind', 'step']
      WHEN v_kind = 'tool_call' THEN ARRAY['evidence', 'kind', 'step', 'tool']
      WHEN v_kind = 'tool_refused' THEN ARRAY['kind', 'reason', 'step']
      WHEN v_kind = 'read_refused' THEN ARRAY['code', 'kind', 'step', 'tool']
      ELSE ARRAY['budget', 'kind', 'step']
    END;
    SELECT array_agg(k ORDER BY k) INTO v_keys FROM jsonb_object_keys(v_event) k;
    IF v_keys IS DISTINCT FROM v_want THEN
      RETURN 'event_keys';
    END IF;

    -- The number is read as a number and its range and scale are judged
    -- before anything prints it.
    IF jsonb_typeof(v_event->'step') IS DISTINCT FROM 'number' THEN
      RETURN 'event_step';
    END IF;
    v_step := (v_event->'step')::numeric;
    IF v_step NOT BETWEEN 1 AND c_max_step OR scale(v_step) <> 0 THEN
      RETURN 'event_step';
    END IF;

    IF v_kind IN ('tool_call', 'read_refused') THEN
      IF jsonb_typeof(v_event->'tool') IS DISTINCT FROM 'string' OR (v_event->>'tool') !~ c_tool THEN
        RETURN 'event_tool';
      END IF;
    END IF;

    IF v_kind = 'tool_call' THEN
      IF jsonb_typeof(v_event->'evidence') IS DISTINCT FROM 'array'
         OR jsonb_array_length(v_event->'evidence') > c_max_pointers THEN
        RETURN 'event_evidence';
      END IF;
      FOR v_ptr IN SELECT p.value FROM jsonb_array_elements(v_event->'evidence') p LOOP
        IF jsonb_typeof(v_ptr) IS DISTINCT FROM 'string' OR (v_ptr #>> '{}') !~ c_pointer THEN
          RETURN 'event_evidence';
        END IF;
      END LOOP;
    ELSIF v_kind = 'tool_refused' THEN
      IF jsonb_typeof(v_event->'reason') IS DISTINCT FROM 'string' OR (v_event->>'reason') <> ALL (c_reasons) THEN
        RETURN 'event_reason';
      END IF;
    ELSIF v_kind = 'read_refused' THEN
      IF jsonb_typeof(v_event->'code') IS DISTINCT FROM 'string' OR (v_event->>'code') <> ALL (c_codes) THEN
        RETURN 'event_code';
      END IF;
    ELSIF v_kind = 'budget_stop' THEN
      IF jsonb_typeof(v_event->'budget') IS DISTINCT FROM 'string' OR (v_event->>'budget') <> ALL (c_budgets) THEN
        RETURN 'event_budget';
      END IF;
    END IF;
  END LOOP;

  RETURN NULL;
END;
$$;

ALTER FUNCTION public.fn_operation_agent_run_trace_shape_error(JSONB) OWNER TO postgres;
REVOKE EXECUTE ON FUNCTION public.fn_operation_agent_run_trace_shape_error(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
