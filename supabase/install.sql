-- Fresh alpha installation. Generated from the single current baseline.
-- Run once on an empty Supabase application schema; do not replay over an installed event.
-- Regenerate/check with tools/build-install-sql.cjs.

-- RSVP Manager alpha baseline: current schema and safe empty-event defaults.
-- Fresh Supabase projects only. No pre-alpha migration chain is required.

BEGIN;
SELECT pg_catalog.pg_advisory_xact_lock(19421, 9201);
DO $fresh_install$
BEGIN
 IF to_regclass('auth.users') IS NULL OR to_regclass('auth.sessions') IS NULL OR to_regprocedure('auth.uid()') IS NULL THEN
  RAISE EXCEPTION 'Supabase Auth must exist before running the fresh installer.';
 END IF;
 IF to_regnamespace('app_private') IS NOT NULL OR EXISTS (
  SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S')
 ) THEN
  RAISE EXCEPTION 'Alpha baseline requires an empty application schema. Do not run it over an installed event.';
 END IF;
END $fresh_install$;
--
-- PostgreSQL database dump
--



SET LOCAL statement_timeout = 0;
SET LOCAL lock_timeout = 0;
SET LOCAL idle_in_transaction_session_timeout = 0;
SET LOCAL transaction_timeout = 0;
SET LOCAL client_encoding = 'UTF8';
SET LOCAL standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', true);
SET LOCAL check_function_bodies = false;
SET LOCAL xmloption = content;
SET LOCAL client_min_messages = warning;
SET LOCAL row_security = off;

--
-- Name: app_private; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA app_private;


--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA IF NOT EXISTS public;


--
-- Name: append_guest_order(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.append_guest_order() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
 IF (TG_OP='INSERT' AND NEW.sort_order IS NULL) OR
    (TG_OP='UPDATE' AND (NEW.is_child IS DISTINCT FROM OLD.is_child OR NEW.household_id IS DISTINCT FROM OLD.household_id)) THEN
  PERFORM pg_advisory_xact_lock(19421,7744);
  -- Give existing unsorted people positions before appending the new member.
  WITH pending AS (
   SELECT g.id,row_number() OVER (ORDER BY lower(g.first_name),lower(coalesce(g.last_name,'')),g.id) AS n
   FROM public.guests g WHERE g.household_id=NEW.household_id AND g.id<>NEW.id AND g.archived_at IS NULL AND g.sort_order IS NULL
  ), base AS (
   SELECT coalesce(max(sort_order),0) AS n FROM public.guests WHERE household_id=NEW.household_id AND archived_at IS NULL
  )
  UPDATE public.guests g SET sort_order=(base.n+pending.n)::integer FROM pending,base WHERE g.id=pending.id;
  SELECT coalesce(max(g.sort_order),0)+1 INTO NEW.sort_order
  FROM public.guests g WHERE g.household_id=NEW.household_id AND g.id<>NEW.id AND g.archived_at IS NULL;
 END IF;
 RETURN NEW;
END $$;


--
-- Name: audit_event_configuration(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.audit_event_configuration() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE b jsonb;BEGIN
 IF auth.uid() IS NULL THEN RETURN NEW;END IF;
 IF TG_OP='UPDATE' THEN b:=to_jsonb(OLD);END IF;
 IF b IS DISTINCT FROM to_jsonb(NEW) THEN INSERT INTO public.event_configuration_audit(entity_type,entity_id,actor_user_id,before_value,after_value) VALUES(TG_TABLE_NAME,NEW.id,auth.uid(),b,to_jsonb(NEW));END IF;
 RETURN NEW;
END $$;


--
-- Name: audit_management(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.audit_management() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE b jsonb; a jsonb; h uuid;
BEGIN
 IF auth.uid() IS NULL THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' THEN b:=to_jsonb(OLD)-'invite_code'-'updated_at'; END IF;
 a:=to_jsonb(NEW)-'invite_code'-'updated_at';
 IF a IS NOT DISTINCT FROM b THEN RETURN NEW; END IF;
 h:=CASE WHEN TG_TABLE_NAME='households' THEN NEW.id ELSE (a->>'household_id')::uuid END;
 INSERT INTO public.management_audit(household_id,entity_type,entity_id,actor_user_id,action,before_value,after_value)
 VALUES(h,TG_TABLE_NAME,NEW.id,auth.uid(),lower(TG_OP),b,a);
 -- A move is also visible in the source household's history.
 IF TG_TABLE_NAME='guests' AND TG_OP='UPDATE' AND b->>'household_id' IS DISTINCT FROM a->>'household_id' THEN
 INSERT INTO public.management_audit(household_id,entity_type,entity_id,actor_user_id,action,before_value,after_value)
 VALUES((b->>'household_id')::uuid,TG_TABLE_NAME,NEW.id,auth.uid(),'move',b,a);
 END IF;
 RETURN NEW;
END $$;



-- Retain custom draft text while making the old invitation link reusable.
CREATE FUNCTION app_private.backup_draft_text(value text, saved_code text, current_code text) RETURNS text
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE code text;
BEGIN
 FOREACH code IN ARRAY ARRAY[saved_code,current_code] LOOP
  IF code ~ '^[A-HJ-NP-Z2-9]{8}$' THEN
   value:=regexp_replace(value,'https?://[^[:space:]<>"'']*[?&](?:(?:invite|code)?=)?'||code||
    '(?![[:alnum:]_])(?:[&#][^[:space:]<>"'']*)?','{invitation_link}','gi');
   value:=regexp_replace(value,'\m'||code||'\M','{invitation_link}','gi');
  END IF;
 END LOOP;
 RETURN value;
END $$;

-- Partial exports and projections share the same sanitization after table selection.
CREATE FUNCTION app_private.backup_template_tables(tables jsonb, sections text[]) RETURNS jsonb
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE t text;
BEGIN
 IF 'drafts'=ANY(sections) THEN
  -- Sanitize before clearing the household codes. Only drafts belong to a planning file.
  tables:=jsonb_set(tables,ARRAY['public.invitation_send_queue'],coalesce((SELECT jsonb_agg(draft||jsonb_build_object(
   'message_subject',app_private.backup_draft_text(draft->>'message_subject',draft->>'invitation_code_snapshot',h->>'invite_code'),
   'message_body',app_private.backup_draft_text(draft->>'message_body',draft->>'invitation_code_snapshot',h->>'invite_code'),
   'created_by',NULL,'invitation_code_snapshot',NULL,'handed_to_shortcuts_at',NULL,
   'shortcuts_processed_at',NULL,'verified_sent_at',NULL,'shortcuts_error',NULL,
   'shortcuts_attempt_id',NULL,'shortcuts_batch_id',NULL
  ) ORDER BY ord) FROM jsonb_array_elements(tables->'public.invitation_send_queue') WITH ORDINALITY q(draft,ord)
  JOIN jsonb_array_elements(tables->'public.households') h ON h->>'id'=draft->>'household_id'
  WHERE draft->>'status'='draft'),'[]'));
 END IF;
 IF 'households'=ANY(sections) THEN
  tables:=jsonb_set(tables,ARRAY['public.households'],coalesce((SELECT jsonb_agg(value||jsonb_build_object(
   'invite_code',NULL,'rsvp_state','open','rsvp_submitted_at',NULL,'latest_rsvp_submission_id',NULL,
   'late_submission_until',NULL,'visited',false,'visited_at',NULL,'first_visited_at',NULL,'last_visited_at',NULL,'visit_count','0',
   'food_confirmed',false,'food_confirmed_at',NULL,'food_interest',NULL
  )) FROM jsonb_array_elements(tables->'public.households')),'[]'));
  tables:=jsonb_set(tables,ARRAY['public.guests'],coalesce((SELECT jsonb_agg(value||'{"rsvp_status":"pending"}')
   FROM jsonb_array_elements(tables->'public.guests')),'[]'));
 END IF;
 FOREACH t IN ARRAY ARRAY['public.event_translations','public.translation_overrides','public.venue_translations',
    'public.session_translations','public.food_item_translations','public.food_category_translations','public.food_type_translations'] LOOP
  tables:=jsonb_set(tables,ARRAY[t],coalesce((SELECT jsonb_agg(value||'{"updated_by":null}')
   FROM jsonb_array_elements(tables->t)),'[]'));
 END LOOP;
 IF 'food'=ANY(sections) AND NOT 'venues'=ANY(sections) THEN
  -- Keep venue-specific items unavailable until they are assigned to new venues.
  tables:=jsonb_set(tables,ARRAY['public.food_items'],coalesce((SELECT jsonb_agg(
   CASE WHEN value->'venue_ids'='null' THEN value ELSE value||'{"venue_ids":[]}' END
  ) FROM jsonb_array_elements(tables->'public.food_items')),'[]'));
 END IF;
 tables:=jsonb_set(tables,ARRAY['public.message_templates'],coalesce((SELECT jsonb_agg(
  CASE WHEN 'venues'=ANY(sections) THEN value
   ELSE value||'{"context_venue_id":null,"context_session_id":null}'::jsonb END ORDER BY ord)
  FROM jsonb_array_elements(tables->'public.message_templates') WITH ORDINALITY x(value,ord)
  WHERE 'wording'=ANY(sections) OR CASE WHEN value->>'template_key'='invitation' OR value->>'template_key' LIKE 'invitation:%'
   THEN 'invitation_templates'=ANY(sections) ELSE 'language_text'=ANY(sections) END),'[]'));
 IF NOT sections && ARRAY['wording','picture_album'] THEN
  tables:=jsonb_set(tables,ARRAY['public.event_settings','0','invitation_picture_album'],'[]');
 END IF;
 RETURN jsonb_set(tables,ARRAY['public.event_settings'],(SELECT jsonb_agg(value||'{"food_stage":"interest"}'::jsonb)
  FROM jsonb_array_elements(tables->'public.event_settings')));
END $$;


--
-- Name: backup_columns(text); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.backup_columns(t text) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
 SELECT jsonb_agg(jsonb_build_object('name',attname,'type',format_type(atttypid,atttypmod),'required',attnotnull,'identity',attidentity) ORDER BY attname COLLATE "C")
 FROM pg_attribute WHERE attrelid=t::regclass AND attnum>0 AND NOT attisdropped
$$;


--
-- Name: backup_payload(); Type: FUNCTION; Schema: app_private; Owner: -
--

-- Read references only from delivery-owned fields, never from free-form event JSON.
CREATE FUNCTION app_private.backup_snapshot_images(tables jsonb, snapshots jsonb) RETURNS SETOF jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
 SELECT value->'message_image' FROM jsonb_array_elements(tables->'public.message_templates')
 UNION
 SELECT value->'message_image' FROM jsonb_array_elements(tables->'public.invitation_send_queue')
 UNION
 SELECT value->'message_snapshot'->'message_image' FROM jsonb_array_elements(tables->'public.invitation_deliveries')
 UNION
 SELECT value->'previous_value'->'message_image' FROM jsonb_array_elements(tables->'public.invitation_delivery_audit')
 UNION
 SELECT value->'new_value'->'message_image' FROM jsonb_array_elements(tables->'public.invitation_delivery_audit')
 UNION
 SELECT version->'message_image' FROM jsonb_array_elements(snapshots) s
 CROSS JOIN LATERAL jsonb_each(CASE WHEN s->>'kind'='template' THEN s->'content'->'versions' ELSE '{}'::jsonb END) v(lang,version)
$$;

CREATE FUNCTION app_private.backup_snapshot_refs(tables jsonb, snapshots jsonb DEFAULT '[]'::jsonb)
 RETURNS TABLE (id text, kind text)
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
BEGIN
 RETURN QUERY SELECT refs.id,refs.kind FROM (
  SELECT value->>'template_snapshot_ref' AS id,'template'::text AS kind FROM jsonb_array_elements(tables->'public.invitation_send_queue')
  UNION
  SELECT value->'message_snapshot'->>'template_snapshot_ref','template' FROM jsonb_array_elements(tables->'public.invitation_deliveries')
  UNION
  SELECT value->'previous_value'->>'template_snapshot_ref','template' FROM jsonb_array_elements(tables->'public.invitation_delivery_audit')
  UNION
  SELECT value->'new_value'->>'template_snapshot_ref','template' FROM jsonb_array_elements(tables->'public.invitation_delivery_audit')
  UNION
  SELECT app_private.invitation_picture_ref(image),'picture' FROM app_private.backup_snapshot_images(tables,snapshots) image
 ) refs WHERE refs.id IS NOT NULL;
END $$;

CREATE FUNCTION app_private.backup_counts() RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
DECLARE counts jsonb:='{}';t text;n bigint;
BEGIN
 FOREACH t IN ARRAY app_private.backup_tables() LOOP
  EXECUTE format('SELECT count(*) FROM %s',t::regclass) INTO n;
  counts:=counts||jsonb_build_object(t,n);
 END LOOP;
 RETURN counts;
END $$;

CREATE FUNCTION app_private.backup_payload(selection jsonb) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
DECLARE tables jsonb:='{}';columns jsonb:='{}';counts jsonb:='{}';t text;rows jsonb;
 identities jsonb;ids text[]:='{}';table_ids text[];fk record;bigints text;templates jsonb;
 selected text[]:=app_private.backup_selected_tables(selection);
 keep_logs boolean:=(selection->>'include_logs')::boolean;
BEGIN
 FOREACH t IN ARRAY app_private.backup_tables() LOOP
  rows:='[]';
  IF t=ANY(selected) AND t<>'app_private.invitation_snapshots' THEN
   -- Preserve 64-bit IDs across JavaScript without repeatedly rewriting the entire array.
   SELECT string_agg(format('%L,r.%I::text',attname,attname),',' ORDER BY attnum)
   INTO bigints FROM pg_attribute WHERE attrelid=t::regclass AND atttypid='bigint'::regtype AND attnum>0 AND NOT attisdropped;
   EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(r)%s),''[]''::jsonb) FROM %s r%s',
    CASE WHEN bigints IS NULL THEN '' ELSE '||jsonb_build_object('||bigints||')' END,t::regclass,
    CASE WHEN t='public.invitation_send_queue' AND selection->>'mode'='template' THEN ' WHERE status=''draft''' ELSE '' END) INTO rows;
   IF t='public.event_settings' AND jsonb_array_length(rows)>0 THEN
    -- Keep the inline album representation understood by every format 3 restore.
    rows:=jsonb_set(rows,'{0,invitation_picture_album}',app_private.expand_invitation_album(rows#>'{0,invitation_picture_album}'));
   END IF;
   IF selection->>'mode'='backup' THEN
    FOR fk IN SELECT a.attname FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=ANY(c.conkey)
     WHERE c.conrelid=t::regclass AND c.confrelid='auth.users'::regclass AND c.contype='f' LOOP
     EXECUTE format('SELECT coalesce(array_agg(DISTINCT %1$I::text) FILTER (WHERE %1$I IS NOT NULL),''{}''::text[]) FROM %2$s',
      fk.attname,t::regclass) INTO table_ids;
     ids:=ids||table_ids;
    END LOOP;
   END IF;
  END IF;
  tables:=tables||jsonb_build_object(t,rows);
  columns:=columns||jsonb_build_object(t,app_private.backup_columns(t));
 END LOOP;
 IF selection->>'mode'='template' THEN
  tables:=app_private.backup_template_tables(tables,ARRAY(SELECT jsonb_array_elements_text(selection->'sections')));
 END IF;
 IF 'app_private.invitation_snapshots'=ANY(selected) THEN
  SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.id),'[]') INTO templates
  FROM app_private.backup_snapshot_refs(tables) ref
  JOIN app_private.invitation_snapshots s ON (s.id,s.kind)=(ref.id,ref.kind) WHERE ref.kind='template';
  SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.id),'[]') INTO rows
  FROM app_private.backup_snapshot_refs(tables,templates) ref
  JOIN app_private.invitation_snapshots s ON (s.id,s.kind)=(ref.id,ref.kind) WHERE ref.kind='picture';
  tables:=jsonb_set(tables,ARRAY['app_private.invitation_snapshots'],templates||rows);
 END IF;
 SELECT jsonb_object_agg(key,jsonb_array_length(value)) INTO counts FROM jsonb_each(tables);
 -- Export only the identity metadata needed by selected rows and optional access history.
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'email',email) ORDER BY id),'[]') INTO identities
 FROM auth.users WHERE id::text=ANY(ids) OR keep_logs AND id IN(SELECT user_id FROM public.admins);
 RETURN jsonb_build_object('installation_id',(SELECT installation_id FROM app_private.backup_origin WHERE singleton),
  'selection',selection,'schema_version','20261114034908','created_at',clock_timestamp(),'tables',tables,'columns',columns,
  'counts',counts,'identities',identities,
  'sign_in_log_reference',CASE WHEN keep_logs THEN
   (SELECT coalesce(jsonb_agg(to_jsonb(a)||jsonb_build_object('id',a.id::text)),'[]') FROM public.admin_session_audit a) ELSE '[]'::jsonb END,
  'administrator_reference',CASE WHEN keep_logs THEN
   (SELECT coalesce(jsonb_agg(to_jsonb(a)),'[]') FROM public.admins a) ELSE '[]'::jsonb END);
END $$;

CREATE FUNCTION app_private.backup_payload() RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
BEGIN
 RETURN app_private.backup_payload(app_private.backup_selection('backup',ARRAY['venues','households','food','other','wording'],true));
END $$;


--
-- Name: backup_selected_tables(jsonb); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.backup_selected_tables(selection jsonb) RETURNS text[]
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE sections text[]:=ARRAY(SELECT jsonb_array_elements_text(selection->'sections'));
 selected text[]:=ARRAY['public.event_languages','public.event_settings'];
 live boolean:=selection->>'mode'='backup';
BEGIN
 IF 'venues'=ANY(sections) THEN selected:=selected||ARRAY['public.event_locations','public.event_sessions','public.venue_translations','public.session_translations'];END IF;
 IF 'households'=ANY(sections) THEN
  selected:=selected||ARRAY['public.relation_groups','public.households','public.guests','public.household_contacts'];
  IF live THEN selected:=selected||ARRAY['public.rsvp_submissions','public.guest_session_responses','public.invitation_send_queue','public.invitation_deliveries','public.invitation_shortcut_batches','public.invitation_shortcut_items','public.invitation_shortcut_attempts','app_private.invitation_code_registry'];END IF;
 END IF;
 IF NOT live AND 'code_reservations'=ANY(sections) THEN selected:=selected||ARRAY['app_private.invitation_code_registry'];END IF;
 IF ARRAY['venues','households'] <@ sections THEN selected:=selected||ARRAY['public.household_session_defaults','public.guest_session_overrides'];END IF;
 IF 'food'=ANY(sections) THEN
  selected:=selected||ARRAY['public.food_categories','public.food_item_types','public.food_groups','public.food_items','public.food_item_translations','public.food_category_translations','public.food_type_translations'];
  IF live THEN selected:=selected||ARRAY['public.food_claims'];END IF;
 END IF;
 IF 'other'=ANY(sections) THEN selected:=selected||ARRAY['public.other_categories','public.other_items'];END IF;
 IF sections && ARRAY['wording','language_text'] THEN selected:=selected||ARRAY['public.event_translations','public.translation_overrides'];END IF;
 IF sections && ARRAY['wording','language_text','invitation_templates'] THEN selected:=selected||ARRAY['public.message_templates'];END IF;
 IF 'drafts'=ANY(sections) THEN selected:=selected||ARRAY['public.invitation_send_queue'];END IF;
 IF sections && ARRAY['wording','language_text','invitation_templates','drafts'] OR (live AND 'households'=ANY(sections)) THEN
  selected:=selected||ARRAY['app_private.invitation_snapshots'];
 END IF;
 IF (selection->>'include_logs')::boolean THEN
  selected:=selected||ARRAY['public.event_configuration_audit','public.admin_membership_audit','public.admin_invitations','public.admin_invitation_audit','public.backup_restore_audit'];
  IF 'households'=ANY(sections) THEN selected:=selected||ARRAY['public.management_audit','public.rsvp_household_audit','public.rsvp_response_audit','public.invitation_access_audit','public.invitation_delivery_audit'];END IF;
 END IF;
 RETURN selected;
END $$;


--
-- Name: backup_selection(text, text[], boolean); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.backup_selection(mode text, sections text[], include_logs boolean) RETURNS jsonb
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE canonical text[];allowed text[]:=ARRAY['venues','households','food','other','wording'];
BEGIN
 IF mode='template' THEN allowed:=allowed||ARRAY['language_text','invitation_templates','picture_album','drafts','code_reservations'];END IF;
 IF mode IS NULL OR mode NOT IN ('backup','template') OR sections IS NULL OR include_logs IS NULL
 OR EXISTS(SELECT 1 FROM unnest(sections) s WHERE s IS NULL OR NOT s=ANY(allowed))
 THEN RAISE EXCEPTION 'Choose valid backup mode, sections and activity log options.';END IF;
 IF mode='template' AND include_logs THEN RAISE EXCEPTION 'Partial backups and restores cannot include activity logs.';END IF;
 IF 'drafts'=ANY(sections) AND NOT 'households'=ANY(sections) THEN RAISE EXCEPTION 'Select Households to include drafts.';END IF;
 IF mode='backup' AND sections && ARRAY['households','food'] THEN sections:=sections||ARRAY['venues','households','food'];END IF;
 SELECT coalesce(array_agg(s ORDER BY ord),'{}') INTO canonical
 FROM unnest(allowed) WITH ORDINALITY x(s,ord) WHERE s=ANY(sections);
 RETURN jsonb_build_object('mode',mode,'sections',canonical,'include_logs',include_logs);
END $$;


--
-- Name: backup_tables(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.backup_tables() RETURNS text[]
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
 SELECT ARRAY['app_private.invitation_snapshots','public.event_languages','public.event_settings','public.relation_groups','public.food_categories',
 'public.event_locations','public.event_sessions','public.households','public.guests',
 'public.household_contacts','public.household_session_defaults','public.guest_session_overrides','public.food_item_types','public.food_groups','public.food_items',
 'public.food_claims','public.other_categories','public.other_items','public.message_templates','public.rsvp_submissions',
 'public.guest_session_responses','public.rsvp_household_audit','public.rsvp_response_audit','public.invitation_send_queue',
 'public.invitation_deliveries','public.invitation_shortcut_batches','public.invitation_shortcut_items','public.invitation_shortcut_attempts',
 'public.invitation_delivery_audit','public.management_audit','public.event_configuration_audit',
 'public.invitation_access_audit','public.admin_membership_audit','public.admin_invitations','public.admin_invitation_audit','public.backup_restore_audit',
 'public.food_item_translations','public.food_category_translations','public.food_type_translations','public.venue_translations','public.session_translations','public.event_translations','public.translation_overrides','app_private.invitation_code_registry']::text[]
$$;


--
-- Name: check_primary_guest(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.check_primary_guest() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
 IF NEW.primary_guest_id IS NOT NULL AND NOT EXISTS(
  SELECT 1 FROM public.guests g JOIN public.households source ON source.id=g.household_id
  WHERE g.id=NEW.primary_guest_id AND NOT g.is_child AND g.archived_at IS NULL AND source.archived_at IS NULL
 ) THEN RAISE EXCEPTION 'Choose an active non-child guest from an active household';END IF;
 RETURN NEW;
END $$;


--
-- Name: clear_archived_household_primary_contact(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.clear_archived_household_primary_contact() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
 IF NEW.archived_at IS NOT NULL THEN NEW.is_household_primary:=NULL;END IF;
 RETURN NEW;
END $$;


--
-- Name: clear_archived_household_primary_guests(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.clear_archived_household_primary_guests() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
 UPDATE public.households target SET primary_guest_id=NULL
 FROM public.guests guest WHERE guest.household_id=NEW.id AND target.primary_guest_id=guest.id;
 RETURN NEW;
END $$;


--
-- Name: clear_ineligible_primary_guest(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.clear_ineligible_primary_guest() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
 IF NEW.is_child OR NEW.archived_at IS NOT NULL OR EXISTS(
  SELECT 1 FROM public.households WHERE id=NEW.household_id AND archived_at IS NOT NULL
 ) THEN
  UPDATE public.households SET primary_guest_id=NULL WHERE primary_guest_id=NEW.id;
 END IF;
 RETURN NEW;
END $$;


--
-- Name: food_venue_eligible(uuid, uuid[]); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.food_venue_eligible(p_household uuid, p_venues uuid[]) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
 SELECT p_venues IS NULL OR EXISTS (
  SELECT 1 FROM public.effective_session_invitations i
  JOIN public.event_sessions s ON s.id=i.session_id
  JOIN public.event_locations v ON v.id=s.location_id AND v.archived_at IS NULL
  WHERE i.household_id=p_household AND s.location_id=ANY(p_venues)
 )
$$;


--
-- Name: guard_empty_invitation_code(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.guard_empty_invitation_code() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
 IF TG_OP='INSERT' THEN NEW.invite_code:=NULL;
 ELSIF NEW.invite_code IS NOT NULL AND (NEW.archived_at IS NOT NULL OR NOT EXISTS(SELECT 1 FROM public.guests WHERE household_id=NEW.id AND archived_at IS NULL)) THEN NEW.invite_code:=NULL;
 END IF;RETURN NEW;
END $$;


--
-- Name: guard_food_capacity(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.guard_food_capacity() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
 IF NEW.quantity_needed<(SELECT coalesce(sum(quantity),0) FROM public.food_claims WHERE food_item_id=NEW.id) THEN RAISE EXCEPTION 'Amount cannot be less than existing claims';END IF;
 RETURN NEW;
END $$;


--
-- Name: guard_food_category_tree(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.guard_food_category_tree() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN PERFORM app_private.validate_food_category_tree(coalesce((SELECT jsonb_agg(to_jsonb(c)) FROM public.food_categories c),'[]'));RETURN NEW;END $$;


--
-- Name: guard_food_group_change(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.guard_food_group_change() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
 IF OLD.food_group_id IS DISTINCT FROM NEW.food_group_id AND EXISTS(
  SELECT 1 FROM public.food_claims c JOIN public.food_items f ON f.id=c.food_item_id
  WHERE f.id=NEW.id OR f.food_group_id=OLD.food_group_id OR f.food_group_id=NEW.food_group_id
 ) THEN RAISE EXCEPTION 'Resolve existing commitments before changing a Food Group';END IF;
 RETURN NEW;
END $$;


--
-- Name: guard_guest_customization(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.guard_guest_customization() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
 IF current_user IN ('anon','authenticated') AND (OLD.guest_background IS DISTINCT FROM NEW.guest_background OR OLD.guest_design IS DISTINCT FROM NEW.guest_design) THEN RAISE EXCEPTION 'Use the guest customization editor.' USING ERRCODE='42501';END IF;RETURN NEW;
END $$;


--
-- Name: guard_household_planning_group(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.guard_household_planning_group() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(19421,7744);
 IF NOT EXISTS(SELECT 1 FROM public.event_settings e
  CROSS JOIN LATERAL jsonb_array_elements(e.planning_config->'groups') g
  WHERE e.id=1 AND g->>'id'=NEW.planning_group_id) THEN
  RAISE EXCEPTION 'Choose an existing household group.';
 END IF;
 RETURN NEW;
END $$;


--
-- Name: guard_item_archive_column(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.guard_item_archive_column() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
 IF current_user IN ('authenticated','anon') AND OLD.archived_at IS DISTINCT FROM NEW.archived_at THEN RAISE EXCEPTION 'Use the item archive or restore action' USING ERRCODE='42501';END IF;
 RETURN NEW;
END $$;


--
-- Name: guard_language_preferences(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.guard_language_preferences() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
 PERFORM 1 FROM public.event_languages WHERE language_code IN(NEW.default_language,NEW.fallback_language) ORDER BY language_code FOR SHARE;
 IF NOT EXISTS(SELECT 1 FROM public.event_languages WHERE language_code=NEW.default_language AND enabled)
 OR NOT EXISTS(SELECT 1 FROM public.event_languages WHERE language_code=NEW.fallback_language AND enabled) THEN
 RAISE EXCEPTION 'Default and fallback languages must be enabled';END IF;
 RETURN NEW;
END $$;


--
-- Name: guard_language_removal(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.guard_language_removal() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Disable languages instead of deleting their translations';END IF;
 IF NEW.language_code IS DISTINCT FROM OLD.language_code THEN RAISE EXCEPTION 'Language codes cannot be renamed';END IF;
 IF NOT NEW.enabled AND EXISTS(SELECT 1 FROM public.event_settings WHERE default_language=OLD.language_code OR fallback_language=OLD.language_code) THEN RAISE EXCEPTION 'Choose another default and fallback before disabling this language';END IF;
 RETURN NEW;
END $$;


--
-- Name: guard_management_parent(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.guard_management_parent() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
 IF NEW.parent_id IS NOT NULL AND NEW.archived_at IS NULL AND NOT EXISTS(
 SELECT 1 FROM public.households p WHERE p.id=NEW.parent_id AND p.archived_at IS NULL
 AND p.planning_group_id=NEW.planning_group_id AND p.relation_group_id IS NOT DISTINCT FROM NEW.relation_group_id
 ) THEN RAISE EXCEPTION 'Parent must be active and in the same top-level group and relation group'; END IF;
 RETURN NEW;
END $$;


--
-- Name: guard_notification_preferences(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.guard_notification_preferences() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
 IF current_user IN ('anon','authenticated') AND OLD.notification_preferences IS DISTINCT FROM NEW.notification_preferences THEN RAISE EXCEPTION 'Use the status message settings editor.' USING ERRCODE='42501';END IF;
 RETURN NEW;
END $$;


--
-- Name: guard_planning_group_removal(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.guard_planning_group_removal() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM public.households h WHERE NOT EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.planning_config->'groups') g WHERE g->>'id'=h.planning_group_id)) THEN RAISE EXCEPTION 'Move households out of a group before removing it.';END IF;
 IF EXISTS(SELECT 1 FROM public.relation_groups r WHERE r.planning_group_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.planning_config->'groups') g WHERE g->>'id'=r.planning_group_id)) THEN RAISE EXCEPTION 'Delete empty relational groups before removing the top-level group.';END IF;
 RETURN NEW;
END $$;


--
-- Name: guard_profile_language(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.guard_profile_language() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE code text;old_code text;
BEGIN
 code:=to_jsonb(NEW)->>TG_ARGV[0];IF TG_OP='UPDATE' THEN old_code:=to_jsonb(OLD)->>TG_ARGV[0];END IF;
 IF code IS NOT NULL AND code IS DISTINCT FROM old_code THEN PERFORM 1 FROM public.event_languages WHERE language_code=code FOR SHARE;END IF;
 IF code IS NOT NULL AND code IS DISTINCT FROM old_code AND NOT EXISTS(SELECT 1 FROM public.event_languages WHERE language_code=code AND enabled) THEN RAISE EXCEPTION 'Choose an enabled language';END IF;RETURN NEW;
END $$;


--
-- Name: guard_relation_group_scope(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.guard_relation_group_scope() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(19421,7744);
 IF TG_TABLE_NAME='relation_groups' THEN
  IF TG_OP='DELETE' THEN
   IF EXISTS(SELECT 1 FROM public.households WHERE relation_group_id=OLD.id) THEN RAISE EXCEPTION 'Move households out of this relational group before deleting it.';END IF;
   RETURN OLD;
  END IF;
  IF NEW.planning_group_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.event_settings e CROSS JOIN LATERAL jsonb_array_elements(e.planning_config->'groups') g WHERE e.id=1 AND g->>'id'=NEW.planning_group_id) THEN RAISE EXCEPTION 'Choose an existing top-level group.';END IF;
  IF EXISTS(SELECT 1 FROM public.households h WHERE h.relation_group_id=NEW.id AND NEW.planning_group_id IS NOT NULL AND h.planning_group_id<>NEW.planning_group_id) THEN RAISE EXCEPTION 'Move households before changing the group scope.';END IF;
 ELSE
  IF EXISTS(SELECT 1 FROM public.relation_groups r WHERE r.id=NEW.relation_group_id AND r.planning_group_id IS NOT NULL AND r.planning_group_id<>NEW.planning_group_id) THEN RAISE EXCEPTION 'Choose a relational group within this top-level group.';END IF;
 END IF;
 RETURN NEW;
END $$;


--
-- Name: guest_event(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.guest_event() RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
 SELECT jsonb_build_object('event',(to_jsonb(e)-'notification_preferences'-'invitation_picture_album'-'guest_interface_modes')||jsonb_build_object(
 'guest_interface_modes',app_private.public_guest_interface_modes(e.guest_interface_modes),
 'collapse_completed_responses',coalesce((e.guest_interface_modes->>'collapse_completed_responses')::boolean,true),
 'notification_preferences',jsonb_build_object('guest',e.notification_preferences->'guest'),'food_interest_reply',coalesce((SELECT jsonb_object_agg(language_code,body) FROM public.message_templates WHERE template_key='food-interest-reply' AND channel='manual' AND is_active),'{}'),'food_interest_reply_fallback',coalesce((SELECT jsonb_object_agg(language_code,body) FROM public.message_templates WHERE template_key='food-interest-reply-no-deadline' AND channel='manual' AND is_active),'{}'))-'planning_config',
 'sessions',(SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.sort_order),'[]') FROM public.event_sessions s WHERE s.is_active),
 'locations',(SELECT coalesce(jsonb_agg(to_jsonb(l) ORDER BY l.sort_order),'[]') FROM public.event_locations l WHERE l.archived_at IS NULL),
 'content',(SELECT coalesce(jsonb_object_agg(c.language_code,c.content_value),'{}') FROM public.event_content c WHERE c.content_key='welcome'),
 'translations',(SELECT coalesce(jsonb_agg(to_jsonb(c)),'[]') FROM public.event_content c WHERE c.content_key NOT LIKE 'ui:%' AND (e.food_enabled AND e.food_stage='selection' OR (c.content_key NOT LIKE 'food:%' AND c.content_key NOT LIKE 'food-category:%'))))
 FROM public.event_settings e WHERE e.id=1
$$;


--
-- Name: guest_event_for_household(uuid); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.guest_event_for_household(p_household uuid) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
 WITH allowed_sessions AS (
 SELECT DISTINCT s.* FROM public.event_sessions s JOIN public.effective_session_invitations i ON i.session_id=s.id WHERE i.household_id=p_household AND s.is_active
 ), allowed_locations AS (SELECT l.* FROM public.event_locations l WHERE l.archived_at IS NULL AND l.id IN(SELECT location_id FROM allowed_sessions)), original AS (SELECT app_private.guest_event() j)
 SELECT j||jsonb_build_object(
 'sessions',coalesce((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.sort_order,s.id) FROM allowed_sessions s),'[]'::jsonb),
 'locations',coalesce((SELECT jsonb_agg(to_jsonb(l)) FROM allowed_locations l),'[]'::jsonb),
 'translations',coalesce((SELECT jsonb_agg(c) FROM jsonb_array_elements(j->'translations') c WHERE
 (c->>'content_key' NOT LIKE 'session:%' OR split_part(c->>'content_key',':',2) IN(SELECT id::text FROM allowed_sessions)) AND
 (c->>'content_key' NOT LIKE 'venue:%' OR split_part(c->>'content_key',':',2) IN(SELECT id::text FROM allowed_locations)) AND
 ((c->>'content_key' NOT LIKE 'food:%' AND c->>'content_key' NOT LIKE 'food-category:%') OR coalesce((SELECT food FROM public.households WHERE id=p_household),false))),'[]'::jsonb)) FROM original
$$;


--
-- Name: guest_food(uuid, boolean); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.guest_food(v_household uuid, p_sample boolean DEFAULT false) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
DECLARE result jsonb;
BEGIN
 result:=app_private.guest_food_base(v_household,p_sample);IF result IS NULL THEN RETURN NULL;END IF;
 result:=jsonb_set(result,'{items}',coalesce((SELECT jsonb_agg(j.value||jsonb_build_object('archived_at',f.archived_at) ORDER BY j.ordinality)
  FROM jsonb_array_elements(result->'items') WITH ORDINALITY j(value,ordinality) JOIN public.food_items f ON f.id=(j.value->>'id')::uuid
  WHERE f.archived_at IS NULL OR EXISTS(SELECT 1 FROM public.food_claims c WHERE c.food_item_id=f.id AND c.household_id=v_household)),'[]'::jsonb));
 result:=jsonb_set(result,'{groups}',coalesce((SELECT jsonb_agg(j.value||jsonb_build_object('archived_at',(SELECT max(f.archived_at) FROM public.food_items f WHERE f.food_group_id=(j.value->>'id')::uuid)) ORDER BY j.ordinality)
  FROM jsonb_array_elements(coalesce(result->'groups','[]'::jsonb)) WITH ORDINALITY j(value,ordinality)
  WHERE NOT EXISTS(SELECT 1 FROM public.food_items f WHERE f.food_group_id=(j.value->>'id')::uuid AND f.archived_at IS NOT NULL)
   OR EXISTS(SELECT 1 FROM public.food_claims c JOIN public.food_items f ON f.id=c.food_item_id WHERE f.food_group_id=(j.value->>'id')::uuid AND c.household_id=v_household)),'[]'::jsonb));
 result:=jsonb_set(result,'{categories}',coalesce((SELECT jsonb_agg(j.value||jsonb_build_object('parent_id',c.parent_id,'sort_order',c.sort_order) ORDER BY j.ordinality) FROM jsonb_array_elements(coalesce(result->'categories','[]')) WITH ORDINALITY j(value,ordinality) JOIN public.food_categories c ON c.id=(j.value->>'id')::uuid),'[]')); RETURN result;
END $$;


--
-- Name: guest_food_base(uuid, boolean); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.guest_food_base(v_household uuid, p_sample boolean) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
DECLARE v_result jsonb;
BEGIN IF NOT coalesce((SELECT food_enabled FROM public.event_settings WHERE id=1),false) THEN RETURN NULL;END IF;
 IF (SELECT food_stage FROM public.event_settings WHERE id=1)='interest' THEN
  RETURN jsonb_build_object('stage','interest','interest',(SELECT food_interest FROM public.households WHERE id=v_household),
   'items','[]'::jsonb,'claims','[]'::jsonb,'groups','[]'::jsonb,'categories','[]'::jsonb,'confirmed',false,
   'has_commitments',EXISTS(SELECT 1 FROM public.households WHERE id=v_household AND food_confirmed)
    OR EXISTS(SELECT 1 FROM public.food_claims WHERE household_id=v_household));
 END IF;
 IF NOT p_sample AND NOT coalesce((SELECT food FROM public.households WHERE id=v_household),false) THEN RETURN jsonb_build_object('stage','selection','interest',(SELECT food_interest FROM public.households WHERE id=v_household),'items','[]'::jsonb,'claims','[]'::jsonb,'groups','[]'::jsonb,'categories','[]'::jsonb,'confirmed',false);END IF;
 SELECT jsonb_build_object(
 'categories',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'name',name) ORDER BY sort_order,name) FROM public.food_categories),'[]'::jsonb),'groups',coalesce((SELECT jsonb_agg(jsonb_build_object('id',g.id,'name',g.name,'translations',g.translations,'category',g.category,'item_ids',(SELECT jsonb_agg(id ORDER BY id) FROM public.food_items WHERE food_group_id=g.id))) FROM public.food_groups g WHERE EXISTS(SELECT 1 FROM public.food_items WHERE food_group_id=g.id) AND (NOT EXISTS(SELECT 1 FROM public.food_items f WHERE f.food_group_id=g.id AND (NOT f.active OR NOT app_private.food_venue_eligible(v_household,f.venue_ids))) OR EXISTS(SELECT 1 FROM public.food_claims c JOIN public.food_items f ON f.id=c.food_item_id WHERE f.food_group_id=g.id AND c.household_id=v_household))),'[]'::jsonb),'confirmed',coalesce((SELECT food_confirmed FROM public.households WHERE id=v_household),false),
 'items',coalesce((SELECT jsonb_agg(jsonb_build_object('id',f.id,'category',f.category,'food_group_id',f.food_group_id,'recipe_text',f.recipe_text,'quantity_type',f.quantity_type,
   'name_fo',translation_fo.name,'name_en',f.name_en,'name_de',translation_de.name,
   'description_fo',translation_fo.user_comment,'description_en',f.description_en,'description_de',translation_de.user_comment,
   'quantity_needed',f.quantity_needed,
   'claimed_total',coalesce((SELECT sum(c.quantity) FROM public.food_claims c WHERE c.food_item_id=f.id),0))
   ORDER BY coalesce(fc.sort_order,2147483647),lower(coalesce(f.category,'')),f.sort_order,lower(f.name_en),f.id)
   FROM public.food_items f
   LEFT JOIN public.food_item_translations translation_fo ON translation_fo.food_item_id=f.id AND translation_fo.language_code='fo'
   LEFT JOIN public.food_item_translations translation_de ON translation_de.food_item_id=f.id AND translation_de.language_code='de'
   LEFT JOIN public.food_categories fc ON fc.name=f.category WHERE (f.active AND (app_private.food_venue_eligible(v_household,f.venue_ids) OR (p_sample AND EXISTS (
     SELECT 1 FROM public.event_sessions s JOIN public.event_locations v ON v.id=s.location_id
     WHERE s.is_active AND v.archived_at IS NULL AND v.id=ANY(f.venue_ids)
   ))) AND f.quantity_needed>coalesce((SELECT sum(q.quantity) FROM public.food_claims q WHERE q.food_item_id=f.id),0)) OR EXISTS(SELECT 1 FROM public.food_claims own WHERE own.food_item_id=f.id AND own.household_id=v_household)),'[]'::jsonb),
 'claims',coalesce((SELECT jsonb_agg(jsonb_build_object('food_item_id',c.food_item_id,'quantity',c.quantity,'notes',c.notes))
   FROM public.food_claims c WHERE c.household_id=v_household),'[]'::jsonb)
 ) INTO v_result;
 RETURN v_result || jsonb_build_object('stage','selection','interest',(SELECT food_interest FROM public.households WHERE id=v_household));
END $$;


SET LOCAL default_tablespace = '';

SET LOCAL default_table_access_method = heap;

--
-- Name: households; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.households (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    household_name text NOT NULL,
    planning_group_id text NOT NULL,
    language text DEFAULT 'fo'::text NOT NULL,
    phone text,
    notes text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    invite_code text,
    relation_group_id uuid,
    parent_id uuid,
    sort_order integer DEFAULT 0 NOT NULL,
    food boolean DEFAULT false NOT NULL,
    visited boolean DEFAULT false NOT NULL,
    visited_at timestamp with time zone,
    last_name text,
    food_confirmed boolean DEFAULT false NOT NULL,
    food_confirmed_at timestamp with time zone,
    rsvp_state text DEFAULT 'open'::text NOT NULL,
    rsvp_submitted_at timestamp with time zone,
    latest_rsvp_submission_id uuid,
    late_submission_until timestamp with time zone,
    archived_at timestamp with time zone,
    postal_address text,
    primary_guest_id uuid,
    food_interest boolean,
    CONSTRAINT household_no_self_parent CHECK ((parent_id IS DISTINCT FROM id)),
    CONSTRAINT households_invite_code_check CHECK ((invite_code ~ '^[A-HJ-NP-Z2-9]{8}$'::text)),
    CONSTRAINT households_planning_group_id_check CHECK ((planning_group_id ~ '^[a-z][a-z0-9_]{0,63}$'::text)),
    CONSTRAINT households_rsvp_state_check CHECK ((rsvp_state = ANY (ARRAY['open'::text, 'locked'::text])))
);


--
-- Name: guest_invitation(public.households); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.guest_invitation(h public.households) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
 WITH response_state AS (
  -- Historical backups may contain an RSVP that was reopened after submission.
  SELECT h.rsvp_state='open' AND h.latest_rsvp_submission_id IS NULL
   AND NOT EXISTS(SELECT 1 FROM public.rsvp_submissions WHERE household_id=h.id) AS open_for_first_reply,
   EXISTS(SELECT 1 FROM public.event_settings WHERE id=1 AND
    (rsvp_deadline IS NULL OR clock_timestamp()<=rsvp_deadline OR clock_timestamp()<=h.late_submission_until)) AS within_response_window
 )
 SELECT jsonb_build_object('household',jsonb_build_object('id',h.id,'name',h.household_name,'last_name',h.last_name,'language',h.language,
 'rsvp_state',CASE WHEN open_for_first_reply THEN 'open' ELSE 'locked' END,
 'can_submit_rsvp',open_for_first_reply AND within_response_window,
 'rsvp_comment',(SELECT comment FROM public.rsvp_submissions WHERE id=h.latest_rsvp_submission_id AND household_id=h.id),
 'food_confirmed',h.food_confirmed,'can_add_guests',open_for_first_reply AND within_response_window),
 'guests',coalesce((SELECT jsonb_agg(jsonb_build_object('id',g.id,'first_name',g.first_name,'last_name',g.last_name,'language',g.language,'is_child',g.is_child,'sort_order',g.sort_order,'courtesy_title',g.courtesy_title,
 'name_display_overrides',jsonb_strip_nulls(jsonb_build_object('show_titles',g.invitation_salutation->'show_titles','show_repeated_surname',g.invitation_salutation->'show_repeated_surname')))
 ORDER BY g.is_child,g.sort_order NULLS LAST,lower(g.first_name),lower(coalesce(g.last_name,'')),g.id) FROM public.guests g WHERE g.archived_at IS NULL AND g.household_id=h.id),'[]'::jsonb),
 'invitations',coalesce((SELECT jsonb_agg(jsonb_build_object('guest_id',v.guest_id,'session_id',v.session_id,'requires_rsvp',v.requires_rsvp,'response',r.rsvp_status)) FROM public.effective_session_invitations v LEFT JOIN public.guest_session_responses r ON r.guest_id=v.guest_id AND r.session_id=v.session_id WHERE v.household_id=h.id),'[]'::jsonb))
 FROM response_state
$$;


--
-- Name: issue_codes_on_publication(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.issue_codes_on_publication() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE household_id uuid;
BEGIN
 FOR household_id IN SELECT h.id FROM public.households h
  WHERE h.archived_at IS NULL AND h.invite_code IS NULL AND EXISTS(
   SELECT 1 FROM public.guests g WHERE g.household_id=h.id AND g.archived_at IS NULL
  ) ORDER BY h.id
 LOOP
  PERFORM app_private.sync_invitation_code(household_id);
 END LOOP;
 RETURN NEW;
END $$;


--
-- Name: item_dependencies(text, uuid); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.item_dependencies(p_entity text, p_id uuid) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $_$
DECLARE target regclass; refs jsonb:='[]'; r record; found_link boolean;
BEGIN
 IF p_entity NOT IN ('food_items','other_items') OR p_entity IS NULL THEN RAISE EXCEPTION 'Invalid item type';END IF;
 target:=format('public.%I',p_entity)::regclass;
 IF p_entity='food_items' THEN
  IF EXISTS(SELECT 1 FROM public.food_items WHERE id=p_id AND food_group_id IS NOT NULL) THEN refs:=refs||'"group"'::jsonb;END IF;
  IF EXISTS(SELECT 1 FROM public.management_audit WHERE entity_type='food_claims' AND (before_value->>'food_item_id'=p_id::text OR after_value->>'food_item_id'=p_id::text)) THEN refs:=refs||'"history"'::jsonb;END IF;
 ELSE
  IF EXISTS(SELECT 1 FROM public.other_items WHERE id=p_id AND nullif(btrim(assigned_to),'') IS NOT NULL) THEN refs:=refs||'"assignment"'::jsonb;END IF;
  IF EXISTS(SELECT 1 FROM public.other_items WHERE id=p_id AND status<>'open') THEN refs:=refs||'"progress"'::jsonb;END IF;
 END IF;
 -- Owned translations can be removed with their unused item. All other incoming
 -- references protect the item, even if a future FK happens to use CASCADE.
 FOR r IN SELECT c.conrelid::regclass AS source,a.attname AS column_name
  FROM pg_constraint c CROSS JOIN LATERAL unnest(c.conkey,c.confkey) k(source_key,target_key)
  JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.source_key
  JOIN pg_attribute b ON b.attrelid=c.confrelid AND b.attnum=k.target_key
  WHERE c.contype='f' AND c.confrelid=target AND b.attname='id'
    AND c.conrelid<>'public.food_item_translations'::regclass
 LOOP
  EXECUTE format('SELECT EXISTS(SELECT 1 FROM %s WHERE %I=$1)',r.source,r.column_name) INTO found_link USING p_id;
  IF found_link THEN refs:=refs||'"links"'::jsonb;EXIT;END IF;
 END LOOP;
 RETURN refs;
END $_$;


--
-- Name: lock_food_category_tree(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.lock_food_category_tree() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN PERFORM pg_advisory_xact_lock(19421,7745);RETURN NEW;END $$;


--
-- Name: lock_publication(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.lock_publication() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(19421,7744);
 RETURN NULL;
END $$;


--
-- Name: permission_preset(text); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.permission_preset(p text) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
 SELECT jsonb_build_object('preset',p,'sections',jsonb_build_object('venues',CASE p WHEN 'full' THEN 'edit' WHEN 'view' THEN 'view' ELSE 'none' END,'households',CASE p WHEN 'full' THEN 'edit' WHEN 'view' THEN 'view' ELSE 'none' END,'food',CASE p WHEN 'full' THEN 'edit' WHEN 'view' THEN 'view' ELSE 'none' END,'other',CASE p WHEN 'full' THEN 'edit' WHEN 'view' THEN 'view' ELSE 'none' END,'invites',CASE p WHEN 'full' THEN 'edit' WHEN 'view' THEN 'view' ELSE 'none' END,'languages',CASE p WHEN 'full' THEN 'edit' WHEN 'view' THEN 'view' ELSE 'none' END,'settings',CASE p WHEN 'full' THEN 'edit' WHEN 'view' THEN 'view' ELSE 'none' END,'administrators',CASE p WHEN 'full' THEN 'edit' WHEN 'view' THEN 'view' ELSE 'none' END),'sendInvites',p='full','exportBackup',p='full','restoreBackup',p='full','revokeSessions',p='full')
$$;


--
-- Name: project_backup(jsonb, text, text[], boolean); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.project_backup(b jsonb, mode text DEFAULT NULL::text, sections text[] DEFAULT NULL::text[], include_logs boolean DEFAULT NULL::boolean) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
DECLARE payload jsonb:=b->'payload';available jsonb:=payload->'selection';selection jsonb;
 tables jsonb:=payload->'tables';counts jsonb;t text;fk record;actor_ids text[]:='{}';one jsonb;
 selected text[];snapshots jsonb;templates jsonb;needed jsonb;
 requested_sections boolean:=sections IS NOT NULL;
 available_sections text[]:=ARRAY(SELECT jsonb_array_elements_text(available->'sections'));
BEGIN
 mode:=coalesce(mode,available->>'mode');
 sections:=coalesce(sections,available_sections);
 selection:=app_private.backup_selection(mode,sections,coalesce(include_logs,CASE WHEN mode='template' THEN false ELSE (available->>'include_logs')::boolean END));
 IF available->>'mode'='template' AND mode='backup' THEN RAISE EXCEPTION 'Full restore requires a Full backup file.';END IF;
 IF mode='template' THEN
  -- Format 3 Full and legacy Partial files expose their older sections as narrower choices.
  IF 'wording'=ANY(available_sections) THEN available_sections:=available_sections||ARRAY['language_text','invitation_templates'];END IF;
  IF jsonb_array_length(tables#>'{public.event_settings,0,invitation_picture_album}')>0 THEN available_sections:=array_append(available_sections,'picture_album');END IF;
  IF available->>'mode'='backup' AND 'households'=ANY(available_sections) THEN
   available_sections:=available_sections||ARRAY['drafts','code_reservations'];
  END IF;
 END IF;
 IF NOT ARRAY(SELECT jsonb_array_elements_text(selection->'sections')) <@ available_sections THEN RAISE EXCEPTION 'Selected sections are not available in this file.';END IF;
 IF (selection->>'include_logs')::boolean AND NOT (available->>'include_logs')::boolean THEN RAISE EXCEPTION 'Activity logs are not available in this file.';END IF;
 IF selection=available AND (mode='backup' OR NOT requested_sections) THEN RETURN b;END IF;
 selected:=app_private.backup_selected_tables(selection);
 FOREACH t IN ARRAY app_private.backup_tables() LOOP
  IF NOT t=ANY(selected) THEN tables:=jsonb_set(tables,ARRAY[t],'[]');END IF;
  IF mode='backup' AND t=ANY(selected) THEN
   FOR fk IN SELECT a.attname FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=ANY(c.conkey)
    WHERE c.conrelid=t::regclass AND c.confrelid='auth.users'::regclass AND c.contype='f' LOOP
    SELECT actor_ids||coalesce(array_agg(DISTINCT row->>fk.attname) FILTER (WHERE row->>fk.attname IS NOT NULL),'{}'::text[])
    INTO actor_ids FROM jsonb_array_elements(tables->t) row;
   END LOOP;
  END IF;
 END LOOP;
 IF mode='template' THEN tables:=app_private.backup_template_tables(tables,sections);END IF;
 IF 'app_private.invitation_snapshots'=ANY(selected) THEN
  snapshots:=tables->'app_private.invitation_snapshots';
  SELECT coalesce(jsonb_agg(s),'[]') INTO templates
  FROM jsonb_array_elements(snapshots) s JOIN app_private.backup_snapshot_refs(tables) ref
   ON (s->>'id',s->>'kind')=(ref.id,ref.kind) WHERE ref.kind='template';
  SELECT coalesce(jsonb_agg(s),'[]') INTO needed
  FROM jsonb_array_elements(snapshots) s JOIN app_private.backup_snapshot_refs(tables,templates) ref
   ON (s->>'id',s->>'kind')=(ref.id,ref.kind) WHERE ref.kind='picture';
  tables:=jsonb_set(tables,ARRAY['app_private.invitation_snapshots'],templates||needed);
 END IF;
 IF NOT (selection->>'include_logs')::boolean THEN
  payload:=payload||'{"sign_in_log_reference":[],"administrator_reference":[]}'::jsonb;
 ELSE
  FOR one IN SELECT value FROM jsonb_array_elements(coalesce(payload->'administrator_reference','[]')) LOOP
   actor_ids:=array_append(actor_ids,one->>'user_id');
  END LOOP;
 END IF;
 SELECT jsonb_object_agg(key,jsonb_array_length(value)) INTO counts FROM jsonb_each(tables);
 payload:=payload||jsonb_build_object('selection',selection,'tables',tables,'counts',counts,'identities',
  coalesce((SELECT jsonb_agg(u) FROM jsonb_array_elements(payload->'identities') u WHERE u->>'id'=ANY(actor_ids)),'[]'));
 RETURN app_private.seal_backup(payload);
END $$;


--
-- Name: require_admin_operation(text); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.require_admin_operation(op text) RETURNS void
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE section text;level text:='edit';
BEGIN
 IF op IN ('admin_record_delivery_sent','admin_confirm_invitation_sent') AND public.admin_has_permission('sendInvites') THEN PERFORM app_private.require_permission('sendInvites');RETURN;END IF;
 section:=CASE
 WHEN op IN ('admin_list_members','admin_list_invitations') THEN 'administrators'
 WHEN op IN ('admin_prepare_invitation','admin_cancel_invitation','admin_rename_member','admin_add_existing_user','admin_remove_member') THEN 'administrators'
 WHEN op IN ('admin_save_household','admin_save_household_with_food','admin_create_guest','admin_update_guest','admin_move_guest','admin_move_household','admin_set_household_parent','admin_save_contact','admin_set_archived','admin_set_food_access') THEN 'households'
 WHEN op IN ('admin_authorize_late_rsvp','admin_correct_rsvp','admin_save_session_assignments','admin_edit_session_households','admin_save_delivery','admin_record_delivery_sent','admin_confirm_invitation_sent') THEN 'invites'
 WHEN op='admin_session_invitation_locks' THEN 'invites'
 WHEN op IN ('admin_save_venue','admin_save_venue_with_translations','admin_save_session','admin_move_session','admin_move_venue') THEN 'venues'
 WHEN op IN ('admin_add_venue_food','admin_edit_venue_food','admin_move_food_category','admin_move_food_item','admin_rename_food_category','admin_set_food_category','admin_set_food_selection') THEN 'food'
 WHEN op IN ('admin_save_food_translations','admin_save_language','admin_set_language_preferences','admin_move_language','admin_save_translation','admin_save_translations') THEN 'languages'
 WHEN op IN ('admin_save_other','admin_save_other_category','admin_move_other_category','admin_delete_other_category') THEN 'other'
 WHEN op='admin_export_backup' THEN 'exportBackup'
 WHEN op IN ('admin_preview_backup','admin_restore_backup') THEN 'restoreBackup'
 ELSE 'full' END;
 IF op IN ('admin_list_members','admin_list_invitations','admin_session_invitation_locks') THEN level:='view';END IF;
 PERFORM app_private.require_permission(section,level);
END $$;


--
-- Name: require_food_selection_stage(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.require_food_selection_stage() RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
 PERFORM 1 FROM public.event_settings WHERE id=1 AND food_stage='selection' AND food_enabled FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'The detailed food list is not open yet';END IF;
END $$;


--
-- Name: require_live_session(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.require_live_session() RETURNS uuid
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
 IF NOT app_private.session_is_live() THEN RAISE EXCEPTION 'Administrator session revoked or expired. Sign in again.' USING ERRCODE='PT401';END IF;RETURN auth.uid();
END $$;


--
-- Name: require_permission(text, text); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.require_permission(p_section text, p_level text DEFAULT 'view'::text) RETURNS void
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
 PERFORM app_private.require_live_session();IF NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required. Sign in again.' USING ERRCODE='PT401';END IF;
 IF NOT public.admin_has_permission(p_section,p_level) THEN RAISE EXCEPTION 'This action is not allowed by your administrator permissions.' USING ERRCODE='42501';END IF;
END $$;


--
-- Name: reset_invitation_access(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.reset_invitation_access() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
 IF TG_OP='INSERT' OR (NEW.status='pending' AND OLD.status<>'pending') THEN INSERT INTO app_private.pending_admin_permissions(invitation_id,permissions) VALUES(NEW.id,app_private.permission_preset('view')) ON CONFLICT(invitation_id) DO UPDATE SET permissions=excluded.permissions;END IF;RETURN NEW;
END $$;


--
-- Name: restore_backup(jsonb); Type: FUNCTION; Schema: app_private; Owner: -
--

-- Event settings and languages are seeded on an empty installation.
CREATE FUNCTION app_private.occupied_backup_table() RETURNS text
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
DECLARE t text;has_rows boolean;
BEGIN
 FOREACH t IN ARRAY app_private.backup_tables() LOOP
  IF t IN ('public.event_languages','public.event_settings') THEN CONTINUE;END IF;
  EXECUTE format('SELECT EXISTS(SELECT 1 FROM %s)',t::regclass) INTO has_rows;
  IF has_rows THEN RETURN t;END IF;
 END LOOP;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION app_private.occupied_backup_table() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION app_private.restore_backup_data(b jsonb, replace_event boolean, wipe boolean DEFAULT false, restart_planning boolean DEFAULT false) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $_$
DECLARE t text;row jsonb;rows jsonb;payload jsonb:=b->'payload';report jsonb;has_rows boolean;cols text;fk record;source_id text;target_id uuid;identity jsonb;mapping jsonb:='{}';rec record;seq text;next_id bigint;changed integer:=0;selected_tables text[]:=app_private.backup_tables();destination_url text;provenance jsonb:='[]';
BEGIN
 report:=app_private.validate_backup(b);
 IF restart_planning THEN
  PERFORM app_private.require_permission('full');
  IF NOT replace_event OR wipe OR report#>>'{selection,mode}' IS DISTINCT FROM 'template'
   OR (report#>'{selection,sections}') ? 'drafts' THEN RAISE EXCEPTION 'Restart planning requires a Partial backup';END IF;
  selected_tables:=array_remove(app_private.event_replacement_tables(),'app_private.invitation_code_registry');
 ELSIF wipe THEN PERFORM app_private.require_wipe(b);PERFORM pg_advisory_xact_lock(42319,11);SELECT website_url INTO destination_url FROM public.event_settings WHERE id=1;LOCK TABLE public.admins IN SHARE ROW EXCLUSIVE MODE;ELSIF replace_event THEN PERFORM app_private.require_event_replacement(b);selected_tables:=app_private.event_replacement_tables();END IF;
 -- Validate reachability before loading rows with application triggers suspended.
 -- UNION deduplicates IDs: malformed cycles (including a branch pointing into a
 -- cycle) cannot make the older recursive parent trigger loop indefinitely.
 WITH RECURSIVE h AS (SELECT id,parent_id FROM jsonb_populate_recordset(NULL::public.households,payload->'tables'->'public.households')),
 reachable(id) AS (SELECT id FROM h WHERE parent_id IS NULL UNION SELECT h.id FROM h JOIN reachable p ON h.parent_id=p.id)
 SELECT (SELECT count(*) FROM h)<>(SELECT count(*) FROM reachable) INTO has_rows;
 IF has_rows THEN RAISE EXCEPTION 'Household hierarchy cycle, duplicate ID or missing parent';END IF;

 -- Consistent lock order, shared with existing management operations. Keep the event closed.
 PERFORM pg_advisory_xact_lock(19421,7744);
 FOREACH t IN ARRAY app_private.backup_tables() LOOP EXECUTE format('LOCK TABLE %s IN ACCESS EXCLUSIVE MODE',t);END LOOP;
 IF EXISTS(SELECT 1 FROM public.event_settings WHERE is_published) THEN RAISE EXCEPTION 'Restore destination must be unpublished';END IF;
 IF restart_planning THEN SELECT website_url INTO destination_url FROM public.event_settings WHERE id=1;END IF;
 IF NOT replace_event THEN
  t:=app_private.occupied_backup_table();
  IF t IS NOT NULL THEN RAISE EXCEPTION 'Restore requires an empty application destination; % contains records',t;END IF;
 END IF;
 -- Map actors without restoring current administrator security state.
 FOREACH t IN ARRAY selected_tables LOOP
  FOR fk IN SELECT a.attname FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=ANY(c.conkey)
   WHERE c.conrelid=t::regclass AND c.confrelid='auth.users'::regclass AND c.contype='f' LOOP
   FOR row IN SELECT value FROM jsonb_array_elements(payload->'tables'->t) LOOP
    source_id:=row->>fk.attname;IF source_id IS NULL OR mapping ? source_id THEN CONTINUE;END IF;
    SELECT u INTO identity FROM jsonb_array_elements(payload->'identities') u WHERE u->>'id'=source_id;
    IF identity IS NULL THEN RAISE EXCEPTION 'Missing actor identity metadata';END IF;
    IF replace_event AND NOT wipe THEN SELECT id INTO target_id FROM auth.users WHERE id=source_id::uuid;ELSE SELECT id INTO target_id FROM auth.users WHERE lower(email)=lower(identity->>'email') AND email_confirmed_at IS NOT NULL;END IF;
    IF target_id IS NULL AND wipe THEN target_id:=auth.uid();END IF;
    IF target_id IS NULL THEN RAISE EXCEPTION 'Recreate and verify the historical actor account % before restoring',identity->>'email';END IF;
    mapping:=mapping||jsonb_build_object(source_id,target_id);
   END LOOP;
  END LOOP;
 END LOOP;
 -- Disable only application triggers, transactionally, so imports do not regenerate
 -- invitation codes, create synthetic history, or reject valid out-of-order parents.
 -- Foreign keys, types, unique constraints and CHECK constraints stay enforced.
 FOREACH t IN ARRAY selected_tables LOOP EXECUTE format('ALTER TABLE %s DISABLE TRIGGER USER',t);END LOOP;
 -- Include operational FK dependants explicitly; TRUNCATE must name even an
 -- empty referencing table. Never use CASCADE across the restore boundary.
 IF replace_event THEN EXECUTE 'TRUNCATE TABLE '||array_to_string(selected_tables,',')||',app_private.invitation_shortcut_capabilities,app_private.invitation_shortcut_leases,app_private.guest_visit_receipts'||CASE WHEN wipe THEN ',app_private.pending_admin_permissions' ELSE '' END;END IF;
 DELETE FROM public.event_settings WHERE id=1;
 DELETE FROM public.event_languages WHERE language_code IN (SELECT language_code FROM public.event_languages);
 FOREACH t IN ARRAY selected_tables LOOP
  IF t='app_private.invitation_snapshots' THEN
   EXECUTE 'INSERT INTO app_private.invitation_snapshots(id,kind,content) SELECT id,kind,content FROM jsonb_populate_recordset(NULL::app_private.invitation_snapshots,$1)'
    USING payload->'tables'->t;
   CONTINUE;
  END IF;
  rows:='[]';
  FOR row IN SELECT value FROM jsonb_array_elements(payload->'tables'->t) LOOP
   FOR fk IN SELECT a.attname FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=ANY(c.conkey)
    WHERE c.conrelid=t::regclass AND c.confrelid='auth.users'::regclass AND c.contype='f' LOOP
    source_id:=row->>fk.attname;IF source_id IS NOT NULL THEN
    IF wipe AND mapping->>source_id IS DISTINCT FROM source_id THEN provenance:=provenance||jsonb_build_array(jsonb_build_object('table',t,'record_id',row->>'id','field',fk.attname,'source_actor',source_id,'destination_actor',mapping->source_id));END IF;
    row:=jsonb_set(row,ARRAY[fk.attname],mapping->source_id);END IF;
   END LOOP;
   IF t='public.admin_membership_audit' THEN FOREACH source_id IN ARRAY ARRAY['actor_id','subject_id'] LOOP IF mapping ? (row->>source_id) THEN row:=jsonb_set(row,ARRAY[source_id],mapping->(row->>source_id));END IF;END LOOP;END IF;
   IF t='public.households' THEN row:=row||'{"parent_id":null,"latest_rsvp_submission_id":null,"primary_guest_id":null}'::jsonb;END IF;

   IF t='public.event_settings' THEN
    row:=row||jsonb_build_object('is_published',false,
     'invitation_picture_album',app_private.compact_invitation_album(row->'invitation_picture_album'));
    IF wipe OR restart_planning THEN row:=row||jsonb_build_object('website_url',destination_url);END IF;
   END IF;

   IF t='public.admin_invitations' AND row->>'status'='pending' THEN row:=row||jsonb_build_object('status','cancelled','expires_at',clock_timestamp(),'attempt_id',gen_random_uuid());END IF;
   rows:=rows||jsonb_build_array(row);
  END LOOP;
  SELECT string_agg(format('%I',attname),',' ORDER BY attnum) INTO cols FROM pg_attribute WHERE attrelid=t::regclass AND attnum>0 AND NOT attisdropped;
  EXECUTE format('INSERT INTO %s (%s) OVERRIDING SYSTEM VALUE SELECT %s FROM jsonb_populate_recordset(NULL::%s,$1)',t,cols,cols,t) USING rows;
 END LOOP;
 -- Resolve circular household/submission references once every row exists.
 FOR row IN SELECT value FROM jsonb_array_elements(payload->'tables'->'public.households') LOOP
  UPDATE public.households SET primary_guest_id=(row->>'primary_guest_id')::uuid,parent_id=(row->>'parent_id')::uuid,latest_rsvp_submission_id=(row->>'latest_rsvp_submission_id')::uuid WHERE id=(row->>'id')::uuid;
 END LOOP;
 FOREACH t IN ARRAY selected_tables LOOP EXECUTE format('ALTER TABLE %s ENABLE TRIGGER USER',t);END LOOP;
 -- Re-run hierarchy and language guards without changing profile values or history.
 UPDATE public.households SET parent_id=parent_id WHERE id IN (SELECT (value->>'id')::uuid FROM jsonb_array_elements(payload->'tables'->'public.households'));
 UPDATE public.event_settings SET default_language=default_language,fallback_language=fallback_language WHERE id=1;
 IF EXISTS(SELECT 1 FROM public.households h WHERE (h.archived_at IS NOT NULL OR NOT EXISTS(SELECT 1 FROM public.guests g WHERE g.household_id=h.id AND g.archived_at IS NULL)) AND h.invite_code IS NOT NULL) THEN RAISE EXCEPTION 'Backup contains an invalid invitation code assignment';END IF;
 IF EXISTS(SELECT 1 FROM public.households h WHERE h.invite_code IS NOT NULL AND NOT EXISTS(SELECT 1 FROM app_private.invitation_code_registry r WHERE r.code=h.invite_code AND r.household_id=h.id)) THEN RAISE EXCEPTION 'Invitation code registry mismatch';END IF;
 IF EXISTS(SELECT 1 FROM public.food_items f WHERE (SELECT coalesce(sum(quantity),0) FROM public.food_claims WHERE food_item_id=f.id)>f.quantity_needed) THEN RAISE EXCEPTION 'Food claims exceed available quantities';END IF;
 -- Restart identity sequences with transactional ALTER, not nontransactional setval.
 FOREACH t IN ARRAY selected_tables LOOP
  FOR rec IN SELECT attname FROM pg_attribute WHERE attrelid=t::regclass AND attidentity<>'' LOOP
   seq:=pg_get_serial_sequence(t,rec.attname);EXECUTE format('SELECT coalesce(max(%I),0)+1 FROM %s',rec.attname,t) INTO next_id;
   EXECUTE format('ALTER SEQUENCE %s RESTART WITH %s',seq,next_id);
  END LOOP;
 END LOOP;
 -- Operational bearers are installation-local, never backup data. Rotate both
 -- scopes even for an empty/Partial restore so a pre-restore bearer cannot act
 -- against a restored draft or invitation code. Rehearsals roll this back too.
 PERFORM app_private.revoke_shortcut_capabilities();
 PERFORM app_private.revoke_guest_visit_receipts();
 DELETE FROM app_private.restore_safety_receipts WHERE id IS NOT NULL;
 IF wipe THEN FOR target_id IN SELECT user_id FROM public.admins WHERE user_id<>auth.uid() ORDER BY user_id LOOP PERFORM public.admin_set_member_state(target_id,'suspended');END LOOP;END IF;
 INSERT INTO public.backup_restore_audit(actor_user_id,checksum,source_created_at,restored_counts) VALUES(auth.uid(),b->>'checksum',(payload->>'created_at')::timestamptz,(payload->'counts')||CASE WHEN wipe THEN jsonb_build_object('_source_identities',payload->'identities','_identity_mapping',mapping,'_actor_provenance',provenance) ELSE '{}'::jsonb END);
 IF NOT replace_event THEN
 FOR identity IN SELECT value FROM jsonb_array_elements(coalesce(payload->'administrator_reference','[]'::jsonb)) LOOP
 SELECT u.id INTO target_id FROM auth.users u JOIN jsonb_array_elements(payload->'identities') i ON lower(i->>'email')=lower(u.email) WHERE i->>'id'=identity->>'user_id' AND u.email_confirmed_at IS NOT NULL;
 IF target_id IS NOT NULL THEN INSERT INTO public.admins(user_id,name,access_state,access_permissions) VALUES(target_id,left(coalesce(nullif(identity->>'name',''),'Restored administrator'),120),'restored',app_private.permission_preset('view')) ON CONFLICT(user_id) DO NOTHING;END IF;
 END LOOP;
 END IF;
 PERFORM app_private.queue_admin_change(ARRAY['reset']);
 RETURN report||jsonb_build_object('restored',true,'is_published',false,'identity_mapping',mapping,'administrator_access_restored',false);
END $_$;
CREATE FUNCTION app_private.restore_backup(b jsonb) RETURNS jsonb LANGUAGE sql SET search_path TO '' AS $$SELECT app_private.restore_backup_data(b,false)$$;


--
-- Name: save_food_selection(uuid, uuid, integer, text, integer); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.save_food_selection(p_household_id uuid, p_food_item_id uuid, p_quantity integer, p_notes text, p_expected_quantity integer) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE archived timestamptz; old_quantity integer;
BEGIN
 SELECT archived_at INTO archived FROM public.food_items WHERE id=p_food_item_id FOR UPDATE;
 SELECT coalesce(max(quantity),0) INTO old_quantity FROM public.food_claims WHERE food_item_id=p_food_item_id AND household_id=p_household_id;
 IF archived IS NOT NULL AND p_quantity>old_quantity THEN RAISE EXCEPTION 'Food item unavailable';END IF;
 PERFORM app_private.save_food_selection_base(p_household_id,p_food_item_id,p_quantity,p_notes,p_expected_quantity);
END $$;


--
-- Name: save_food_selection_base(uuid, uuid, integer, text, integer); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.save_food_selection_base(p_household_id uuid, p_food_item_id uuid, p_quantity integer, p_notes text, p_expected_quantity integer) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE item public.food_items%ROWTYPE; old_quantity integer; claimed_total bigint;
BEGIN
 IF p_quantity IS NULL OR p_quantity<0 THEN RAISE EXCEPTION 'Invalid quantity'; END IF;
 SELECT * INTO item FROM public.food_items WHERE id=p_food_item_id FOR UPDATE;
 IF NOT FOUND OR NOT item.active THEN RAISE EXCEPTION 'Food item unavailable'; END IF;
 SELECT coalesce(sum(quantity),0),coalesce(max(quantity) FILTER (WHERE household_id=p_household_id),0)
 INTO claimed_total,old_quantity FROM public.food_claims WHERE food_item_id=p_food_item_id;
 IF p_expected_quantity IS NOT NULL AND old_quantity<>p_expected_quantity THEN
   RAISE EXCEPTION 'Food selection changed; refresh and try again';
 END IF;
 IF p_quantity>old_quantity AND NOT app_private.food_venue_eligible(p_household_id,item.venue_ids) THEN
   RAISE EXCEPTION 'Food item unavailable at this household’s venues' USING ERRCODE='42501';
 END IF;
 IF claimed_total-old_quantity+p_quantity>item.quantity_needed THEN RAISE EXCEPTION 'Insufficient remaining quantity'; END IF;
 IF p_quantity=0 THEN
  DELETE FROM public.food_claims WHERE household_id=p_household_id AND food_item_id=p_food_item_id;
 ELSE
  INSERT INTO public.food_claims AS existing(food_item_id,household_id,quantity,notes)
   VALUES(p_food_item_id,p_household_id,p_quantity,p_notes)
   ON CONFLICT (food_item_id,household_id) DO UPDATE SET quantity=excluded.quantity,
    notes=CASE WHEN p_expected_quantity IS NULL THEN excluded.notes ELSE existing.notes END;
 END IF;
END $$;


--
-- Name: seal_backup(jsonb); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.seal_backup(payload jsonb) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
 SELECT jsonb_build_object('format','rsvp-application-backup','version',3,'payload',payload,'checksum',encode(sha256(convert_to(payload::text,'UTF8')),'hex'))
$$;


--
-- Name: select_backup(jsonb, text, text[], boolean); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.select_backup(b jsonb, mode text DEFAULT NULL::text, sections text[] DEFAULT NULL::text[], include_logs boolean DEFAULT NULL::boolean) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
BEGIN
 PERFORM app_private.validate_backup(b);
 RETURN app_private.project_backup(b,mode,sections,include_logs);
END $$;


--
-- Name: session_is_live(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.session_is_live() RETURNS boolean
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE sid uuid;
BEGIN
 sid:=nullif(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'session_id','')::uuid;
 RETURN auth.uid() IS NOT NULL AND EXISTS(SELECT 1 FROM auth.sessions s WHERE s.id=sid AND s.user_id=auth.uid() AND (to_jsonb(s)->>'not_after' IS NULL OR (to_jsonb(s)->>'not_after')::timestamptz>statement_timestamp())) AND NOT EXISTS(SELECT 1 FROM app_private.admin_session_revocations r WHERE r.session_id=sid);
EXCEPTION WHEN invalid_text_representation THEN RETURN false;
END $$;


--
-- Name: store_translation(text, text, text); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.store_translation(p_key text, p_language text, p_value text) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $_$
DECLARE parts text[]:=string_to_array(p_key,':'); target uuid; path text; field_name text; source_tokens text[]; value_tokens text[];
BEGIN
 IF p_key IS NULL OR length(p_key)>800 OR p_value IS NULL OR length(p_value)>12000 THEN RAISE EXCEPTION 'Invalid translation key or text'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.event_languages WHERE language_code=p_language) THEN RAISE EXCEPTION 'Unknown language'; END IF;
 IF parts[1]='ui' AND length(substr(p_key,4))>0 THEN
  IF p_key LIKE 'ui:Food type: %' THEN
   field_name:=substr(p_key,15);
   IF NOT EXISTS(SELECT 1 FROM public.food_item_types WHERE name=field_name) THEN RAISE EXCEPTION 'Translation target not found'; END IF;
   IF p_language='en' THEN
    -- An English label override does not rename the unit identity referenced by food items.
    path:='types.custom.'||field_name;
   ELSE
    INSERT INTO public.food_type_translations(food_type_name,language_code,name,updated_by)
    VALUES(field_name,p_language,nullif(btrim(p_value),''),auth.uid())
    ON CONFLICT(food_type_name,language_code) DO UPDATE SET name=excluded.name,updated_at=now(),updated_by=excluded.updated_by;
    RETURN;
   END IF;
  ELSE path:=app_private.translation_keys()->>substr(p_key,4);
   IF path IS NULL THEN path:='interface.custom.'||md5(substr(p_key,4)); END IF;
  END IF;
  SELECT array_agg(m[1] ORDER BY m[1]) INTO source_tokens FROM regexp_matches(substr(p_key,4),'\{([A-Za-z][A-Za-z0-9_]*)\}','g') m;
  SELECT array_agg(m[1] ORDER BY m[1]) INTO value_tokens FROM regexp_matches(p_value,'\{([A-Za-z][A-Za-z0-9_]*)\}','g') m;
  IF btrim(p_value)<>'' AND source_tokens IS DISTINCT FROM value_tokens THEN RAISE EXCEPTION 'Keep the same placeholders as the original phrase'; END IF;
  IF btrim(p_value)='' THEN DELETE FROM public.translation_overrides WHERE translation_key=path AND language_code=p_language;
  ELSE INSERT INTO public.translation_overrides(translation_key,category,source_text,language_code,value,updated_by)
   VALUES(path,split_part(path,'.',1),substr(p_key,4),p_language,p_value,auth.uid())
   ON CONFLICT(translation_key,language_code) DO UPDATE SET value=excluded.value,updated_at=now(),updated_by=excluded.updated_by;
  END IF;
 ELSIF p_key IN ('welcome','invite') THEN
  field_name:=CASE p_key WHEN 'welcome' THEN 'introduction' ELSE 'invitation_message' END;
  IF p_language='en' THEN
   EXECUTE format('UPDATE public.event_settings SET %I=$1 WHERE id=1',field_name) USING p_value;
  ELSE
   EXECUTE format('INSERT INTO public.event_translations(event_id,language_code,%I,updated_by) VALUES(1,$1,$2,auth.uid()) ON CONFLICT(event_id,language_code) DO UPDATE SET %I=excluded.%I,updated_at=now(),updated_by=excluded.updated_by',field_name,field_name,field_name)
    USING p_language,nullif(btrim(p_value),'');
  END IF;
 ELSIF cardinality(parts)=3 AND parts[1] IN ('food','venue','session','food-category') AND parts[2] ~ '^[0-9a-f-]{36}$' THEN
  target:=parts[2]::uuid;
  IF parts[1]='food' AND parts[3] IN ('name','description') THEN
   IF p_language='en' THEN
    IF parts[3]='name' AND btrim(p_value)='' THEN RAISE EXCEPTION 'Name is required'; END IF;
    IF NOT EXISTS(SELECT 1 FROM public.food_items WHERE id=target) THEN RAISE EXCEPTION 'Translation target not found'; END IF;
    EXECUTE format('UPDATE public.food_items SET %I=$1 WHERE id=$2',parts[3]||'_en') USING p_value,target;
   ELSE
    field_name:=CASE parts[3] WHEN 'name' THEN 'name' ELSE 'user_comment' END;
    EXECUTE format('INSERT INTO public.food_item_translations(food_item_id,language_code,%I,updated_by) VALUES($1,$2,$3,auth.uid()) ON CONFLICT(food_item_id,language_code) DO UPDATE SET %I=excluded.%I,updated_at=now(),updated_by=excluded.updated_by',field_name,field_name,field_name) USING target,p_language,nullif(btrim(p_value),'');
   END IF;
  ELSIF parts[1]='venue' AND parts[3] IN ('welcome','name','notes') THEN
   field_name:=CASE parts[3] WHEN 'welcome' THEN 'welcome_message' WHEN 'notes' THEN 'guest_notes' ELSE 'name' END;
   IF p_language='en' THEN
    IF NOT EXISTS(SELECT 1 FROM public.event_locations WHERE id=target) THEN RAISE EXCEPTION 'Translation target not found'; END IF;
    EXECUTE format('UPDATE public.event_locations SET %I=$1 WHERE id=$2',CASE parts[3] WHEN 'welcome' THEN 'welcome_en' ELSE parts[3] END) USING nullif(btrim(p_value),''),target;
   ELSE
    EXECUTE format('INSERT INTO public.venue_translations(venue_id,language_code,%I,updated_by) VALUES($1,$2,$3,auth.uid()) ON CONFLICT(venue_id,language_code) DO UPDATE SET %I=excluded.%I,updated_at=now(),updated_by=excluded.updated_by',field_name,field_name,field_name) USING target,p_language,nullif(btrim(p_value),'');
   END IF;
  ELSIF parts[1]='session' AND parts[3] IN ('name','description') THEN
   IF p_language='en' THEN
    IF NOT EXISTS(SELECT 1 FROM public.event_sessions WHERE id=target) THEN RAISE EXCEPTION 'Translation target not found'; END IF;
    EXECUTE format('UPDATE public.event_sessions SET %I=$1 WHERE id=$2',parts[3]) USING p_value,target;
   ELSE
    EXECUTE format('INSERT INTO public.session_translations(session_id,language_code,%I,updated_by) VALUES($1,$2,$3,auth.uid()) ON CONFLICT(session_id,language_code) DO UPDATE SET %I=excluded.%I,updated_at=now(),updated_by=excluded.updated_by',parts[3],parts[3],parts[3]) USING target,p_language,nullif(btrim(p_value),'');
   END IF;
  ELSIF parts[1]='food-category' AND parts[3]='name' THEN
   IF p_language='en' THEN
    PERFORM public.admin_rename_food_category(target,p_value);
   ELSE
   INSERT INTO public.food_category_translations(food_category_id,language_code,name,updated_by) VALUES(target,p_language,nullif(btrim(p_value),''),auth.uid())
   ON CONFLICT(food_category_id,language_code) DO UPDATE SET name=excluded.name,updated_at=now(),updated_by=excluded.updated_by;
   END IF;
  ELSE RAISE EXCEPTION 'Invalid translation key'; END IF;
 ELSE RAISE EXCEPTION 'Invalid translation key'; END IF;
END $_$;


--
-- Name: sync_archived_invitation_code(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.sync_archived_invitation_code() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN PERFORM app_private.sync_invitation_code(NEW.id);RETURN NEW;END $$;


--
-- Name: sync_guest_invitation_codes(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.sync_guest_invitation_codes() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
 -- Lifecycle RPCs already lock households in UUID order. Cover trusted direct writes too.
 IF TG_OP='UPDATE' THEN
   PERFORM 1 FROM public.households WHERE id IN(OLD.household_id,NEW.household_id) ORDER BY id FOR UPDATE;
   IF OLD.household_id<>NEW.household_id THEN PERFORM app_private.sync_invitation_code(OLD.household_id); END IF;
 END IF;
 IF TG_OP='DELETE' THEN PERFORM app_private.sync_invitation_code(OLD.household_id);RETURN OLD; END IF;
 PERFORM app_private.sync_invitation_code(NEW.household_id);RETURN NEW;
END $$;


--
-- Name: sync_invitation_code(uuid); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.sync_invitation_code(p_household_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE h public.households%ROWTYPE; code text; bytes bytea; i integer;
BEGIN
 SELECT * INTO h FROM public.households WHERE id=p_household_id FOR UPDATE;
 IF NOT FOUND THEN RETURN; END IF;
 IF h.archived_at IS NOT NULL OR NOT EXISTS(SELECT 1 FROM public.guests WHERE household_id=h.id AND archived_at IS NULL) THEN
   UPDATE public.households SET invite_code=NULL WHERE id=h.id AND invite_code IS NOT NULL;
 ELSIF h.invite_code IS NULL AND EXISTS(SELECT 1 FROM public.event_settings WHERE id=1 AND is_published) THEN
   LOOP
     bytes:=decode(md5(gen_random_uuid()::text),'hex');code:='';
     FOR i IN 0..7 LOOP code:=code||substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789',1+get_byte(bytes,i)%32,1); END LOOP;
     INSERT INTO app_private.invitation_code_registry VALUES(code,h.id,now()) ON CONFLICT DO NOTHING;
     EXIT WHEN FOUND;
   END LOOP;
   UPDATE public.households SET invite_code=code WHERE id=h.id;
 END IF;
END $$;


--
-- Name: translation_keys(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.translation_keys() RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path TO '' AS $$SELECT '{"Top-level group":"interface.messages.top_level_group","Event planning":"interface.messages.event_planning","Event preset":"interface.messages.event_preset","Wedding":"interface.messages.event_preset_wedding","Reunion":"interface.messages.event_preset_reunion","Conference":"interface.messages.event_preset_conference","Use preset suggestions":"interface.messages.event_apply_preset","Preset suggestions add missing groups and fill blank labels. Review them before saving.":"interface.messages.event_preset_help","Shared labels":"interface.messages.event_shared_labels","Move group up":"interface.messages.event_move_group_up","Move group down":"interface.messages.event_move_group_down","Remove group":"interface.messages.event_remove_group","Add group":"interface.messages.event_add_group","Save planning settings":"interface.messages.event_save_planning","Family":"interface.messages.event_group_family","Friends":"interface.messages.event_group_friends","Attendees":"interface.messages.event_group_attendees","Speakers":"interface.messages.event_group_speakers","Bookings":"interface.messages.event_label_bookings","Participants":"interface.messages.event_label_participants","Review RSVP":"interface.messages.rsvp_review","Check the answers for each guest and session. Confirming locks the RSVP.":"interface.messages.rsvp_review_help","Review responses":"interface.messages.review_responses","Submit responses":"interface.messages.submit_responses","Edit answers":"interface.messages.edit_answers","Choose an answer for food.":"interface.messages.food_interest_required","Check your RSVP and food answer. Submitting locks both responses.":"interface.messages.review_combined_responses_help","Your RSVP and food answer have been saved.":"interface.messages.combined_responses_saved","RSVP responses are closed.":"interface.messages.rsvp_responses_closed","Check food availability again":"interface.messages.retry_food_access","Confirm RSVP":"interface.messages.rsvp_confirm","Back to edit":"interface.messages.rsvp_back_to_edit","Apply to everyone invited":"interface.messages.rsvp_apply_to_everyone","Fills unanswered choices only.":"interface.messages.rsvp_fill_unanswered_only","Enable access":"interface.messages.access_enable_access","Suspend access":"interface.messages.access_suspend_access","Revoke session":"interface.messages.access_revoke_session","Session refreshed":"interface.messages.access_session_refreshed","{browser} on {device}":"interface.messages.access_session_browser_device","Apple device":"interface.messages.access_session_apple_device","Session refreshed shows when the sign-in session last renewed. Revocation ends access to this application. Everyone can revoke their own sessions.":"interface.messages.access_session_refresh_help","Permanently delete {name}?":"interface.messages.confirm_delete_named_record","Remove assignment for {household}":"interface.messages.remove_named_assignment","Remove {household}’s assignment for {item}?":"interface.messages.confirm_remove_food_assignment","Show to guests":"interface.messages.show_to_guests","Hide from guests":"interface.messages.hide_from_guests","Hidden from guests":"interface.messages.hidden_from_guests","(preview)":"interface.messages.preview_marker","Unpublished · Guest preview only":"interface.messages.unpublished_preview_only","Invitation delivery opens when the event is published.":"interface.messages.delivery_requires_publication","Delete household":"interface.messages.delete_household","Delete guest":"interface.messages.delete_guest","Permanently delete this record?":"interface.messages.confirm_delete_record","Record deleted.":"interface.messages.record_deleted","Choose a record that can be deleted.":"interface.messages.choose_deletable_record","Move or delete guests and child households first.":"interface.messages.delete_move_dependents","Remove this guest’s household contact assignments first.":"interface.messages.delete_remove_contact_assignments","Restore mode":"interface.messages.restore_mode","Full backup":"interface.messages.restore_full_backup","Planning template":"interface.messages.restore_planning_template","Include in template":"interface.messages.restore_template_include","Event settings and languages are always included. Invitation codes, replies, food commitments, delivery history and administrator records are cleared.":"interface.messages.restore_template_info","Wording & invitation templates":"interface.messages.restore_template_wording","Language/Text data":"interface.messages.backup_language_text_data","Select Households to include drafts.":"interface.messages.backup_drafts_require_households","Overview appearance":"interface.messages.overview_appearance","Move up":"interface.messages.overview_move_up","Move down":"interface.messages.overview_move_down","Reset to defaults":"interface.messages.overview_reset_defaults","Drag to reorder":"interface.messages.overview_drag_to_reorder","1 Row":"interface.messages.invites_choose_one_row","2 Row":"interface.messages.invites_choose_two_rows","Guest preview":"interface.messages.guest_preview","Test changes stay in this tab and are discarded when you close or reload it.":"interface.messages.guest_preview_discard","Preview as":"interface.messages.guest_preview_as","Copy preview link":"interface.messages.guest_preview_copy","Sign in to preview":"interface.messages.guest_preview_sign_in","Preview link":"interface.messages.guest_preview_link","Preview link copied.":"interface.messages.guest_preview_copied","Sign in with an administrator account to open this preview.":"interface.messages.guest_preview_login_required","Guest preview requires access to Households, Invites, Venues and Food.":"interface.messages.guest_preview_access","Guest landing page":"interface.messages.guest_preview_landing","Sample household":"interface.messages.guest_preview_sample","Preview response confirmed.":"interface.messages.guest_preview_response","Preview food selection updated.":"interface.messages.guest_preview_food_updated","Preview food selection confirmed.":"interface.messages.guest_preview_food_confirmed","Templates":"interface.messages.templates","Invitation templates":"interface.messages.invitation_templates","Set the starting wording for new invitation drafts by language and delivery channel.":"interface.messages.invitation_templates_description","No custom template. New drafts use fallback wording.":"interface.messages.invitation_template_fallback","Include the invitation link placeholder. Clear the fields to use fallback wording.":"interface.messages.invitation_template_help","Save template":"interface.messages.save_invitation_template","Include the invitation link placeholder in the message.":"interface.messages.invitation_template_link_required","The invitation template contains an unknown placeholder.":"interface.messages.invitation_template_unknown_placeholder","Back to households":"interface.messages.back_to_households","Administration":"interface.messages.administration","Admin":"interface.messages.admin","Event Invitation":"interface.messages.event_invitation","Event dashboard":"interface.messages.event_dashboard","Appearance":"interface.messages.appearance","Appearance preference":"interface.messages.appearance_preference","System default":"interface.messages.system_default","Light":"interface.messages.light","Dark":"interface.messages.dark","Language":"interface.messages.language","Faroese":"interface.messages.faroese","English":"interface.messages.english","German":"interface.messages.german","Settings":"interface.messages.settings","Settings sections":"interface.messages.settings_sections","Main settings":"interface.messages.main_settings","Event settings":"interface.messages.event_settings","Administrators":"interface.messages.administrators","Administrator":"interface.messages.administrator","Administrator actions":"interface.messages.administrator_actions","Admin sections":"interface.messages.admin_sections","Overview":"interface.messages.overview","Households":"interface.messages.households","Guests":"interface.messages.guests","Manage Invites":"interface.messages.manage_invites","Venues":"interface.messages.venues","Sessions":"interface.messages.sessions","Sessions & scheduling":"interface.messages.sessions_scheduling","Logs":"interface.messages.logs","Back":"interface.messages.back","Back to dashboard":"interface.messages.back_to_dashboard","View website in a new tab":"interface.messages.view_website_in_a_new_tab","Refresh data":"interface.messages.refresh_data","Sign out":"interface.messages.sign_out","Sign in":"interface.messages.sign_in","Email":"interface.messages.email","Password":"interface.messages.password","PRIVATE ADMINISTRATION":"interface.messages.private_administration","Welcome back.":"interface.messages.welcome_back","Only approved event administrators can sign in.":"interface.messages.only_approved_event_administrators_can_sign_in","Setup wizard":"interface.messages.setup_wizard","New password":"interface.messages.new_password","Confirm password":"interface.messages.confirm_password","You’re invited.":"interface.messages.you_re_invited","Accept administrator invitation":"interface.messages.accept_administrator_invitation","Accepting invitation…":"interface.messages.accepting_invitation","Accepting gives you access to this event’s households, guests, invitations and settings.":"interface.messages.accepting_gives_you_access_to_this_event_s_households_guests_invi","Set a password of at least 12 characters for future sign-ins.":"interface.messages.set_a_password_of_at_least_12_characters_for_future_sign_ins","Event name":"interface.messages.event_name","Type":"interface.messages.type","Date":"interface.messages.date","Default language":"interface.messages.default_language","Timezone":"interface.messages.timezone","Website URL":"interface.messages.website_url","RSVP deadline (local browser time)":"interface.messages.rsvp_deadline_local_browser_time","Save settings":"interface.messages.save_settings","Publish event":"interface.messages.publish_event","Unpublish event":"interface.messages.unpublish_event","Event is published: invited guests can access RSVP. You can unpublish it below.":"interface.messages.event_is_published_invited_guests_can_access_rsvp_you_can_unpubli","Use View mode to inspect configuration and Edit mode to make changes. Publication controls are below.":"interface.messages.use_view_mode_to_inspect_configuration_and_edit_mode_to_make_chan","Publishing makes the guest RSVP experience available. The website can be online while the event is unpublished. Complete access-control and invite-code release tests before publishing.":"interface.messages.publishing_makes_the_guest_rsvp_experience_available_the_website_","I understand the release checks are my responsibility and this will open the event to invited guests.":"interface.messages.i_understand_the_release_checks_are_my_responsibility_and_this_wi","Manage locations, addresses and local timezones. Guests can attend sessions at more than one venue.":"interface.messages.manage_locations_addresses_and_local_timezones_guests_can_attend_","Set each session’s venue and local times. Use Manage Invites for household invitations and individual exceptions.":"interface.messages.set_each_session_s_venue_and_local_times_use_manage_invites_for_h","Invite trusted people to help manage this event. Access starts after they verify their email and accept.":"interface.messages.invite_trusted_people_to_help_manage_this_event_access_starts_aft","Invite administrator":"interface.messages.invite_administrator","Open Supabase Auth":"interface.messages.open_supabase_auth","Display name":"interface.messages.display_name","Send invitation":"interface.messages.send_invitation","Pending invitations":"interface.messages.pending_invitations","An email will be sent to this address. The recipient must accept within 7 days; email sign-in links may expire sooner.":"interface.messages.an_email_will_be_sent_to_this_address_the_recipient_must_accept_w","Resend":"interface.messages.resend","Cancel":"interface.messages.cancel","Awaiting acceptance":"interface.messages.awaiting_acceptance","No pending invitations.":"interface.messages.no_pending_invitations","Sending invitation…":"interface.messages.sending_invitation","Administrator invitation email sent.":"interface.messages.administrator_invitation_email_sent","Administrator invitation cancelled.":"interface.messages.administrator_invitation_cancelled","Administrator invitation accepted.":"interface.messages.administrator_invitation_accepted","Revoke administrator access":"interface.messages.revoke_administrator_access","Administrator access revoked.":"interface.messages.administrator_access_revoked","You cannot remove the last administrator.":"interface.messages.you_cannot_remove_the_last_administrator","Search":"interface.messages.search","Category":"interface.messages.category","Action":"interface.messages.action","From":"interface.messages.from","Through":"interface.messages.through","All categories":"interface.messages.all_categories","All actions":"interface.messages.all_actions","Search logs":"interface.messages.search_logs","Reset":"interface.messages.reset","Load older entries":"interface.messages.load_older_entries","Search recorded changes, RSVP activity, invitation delivery and administrator sessions.":"interface.messages.search_recorded_changes_rsvp_activity_invitation_delivery_and_adm","Household, guest, administrator or change":"interface.messages.household_guest_administrator_or_change","Contacts":"interface.messages.contacts","Invitations":"interface.messages.invitations","Login":"interface.messages.login","Loading logs…":"interface.messages.loading_logs","No log entries match these filters.":"interface.messages.no_log_entries_match_these_filters","Field":"interface.messages.field","Before":"interface.messages.before","After":"interface.messages.after","Reference: ":"interface.messages.reference","Household RSVP submitted":"interface.messages.log_household_rsvp_submitted","Technical details":"interface.messages.log_technical_details","Activity by":"interface.messages.log_activity_by","Guest activity":"interface.messages.log_guest_activity","Admin activity":"interface.messages.log_admin_activity","Calendar for {field}":"interface.messages.log_date_calendar","Enter a valid date in DD/MM/YYYY format.":"interface.messages.log_invalid_date","Log reference":"interface.messages.log_event_reference","Timestamp (UTC)":"interface.messages.log_timestamp_utc","Submission ID":"interface.messages.log_submission_id","Reason":"interface.messages.log_reason","Repeated opens from the same household within 15 minutes appear as one entry.":"interface.messages.log_invitation_open_recording","Entries show your local time. Date filters use the event’s time zone. Open Technical details for the UTC timestamp and log reference.":"interface.messages.log_dates_help","Showing ":"interface.messages.showing","Date filters use the event timezone. Entries show your local time. Expand an entry for its UTC time and details. Household and guest archive, restore and deletion are logged.":"interface.messages.date_filters_use_the_event_timezone_entries_show_your_local_time_","Existing history is included. New sign-in and invitation-opening records start with this update. Repeated opens within 15 minutes are grouped.":"interface.messages.existing_history_is_included_new_sign_in_and_invitation_opening_r","Launch checklist":"interface.messages.launch_checklist","Admin account connected":"interface.messages.admin_account_connected","Event name and date entered":"interface.messages.event_name_and_date_entered","At least one session created":"interface.messages.at_least_one_session_created","Invitations assigned":"interface.messages.invitations_assigned","Website connection in deployed config.js":"interface.messages.website_connection_in_deployed_config_js","Website address saved in event settings":"interface.messages.website_address_saved_in_event_settings","Event published":"interface.messages.event_published","New RSVP submissions":"interface.messages.new_rsvp_submissions","Add household":"interface.messages.add_household","Add guest":"interface.messages.add_guest","Add Contact":"interface.messages.add_contact","OR":"interface.messages.contact_alternative_or","From your household":"interface.messages.primary_contact_from_household","From guest list":"interface.messages.primary_contact_from_guest_list","New contact":"interface.messages.primary_contact_new","Matching contact details required":"interface.messages.matching_contact_details_required","No household contacts to choose from.":"interface.messages.no_household_contact_choices","Use Email with an email address, or SMS or WhatsApp with a phone number.":"interface.messages.primary_contact_delivery_help","Edit primary contact":"interface.messages.edit_primary_contact","Remove primary contact":"interface.messages.remove_primary_contact","Choose a saved contact":"interface.messages.choose_saved_contact","Use contact":"interface.messages.use_contact","Add venue":"interface.messages.add_venue","Add session":"interface.messages.add_session","Add category":"interface.messages.add_category","Household or guest":"interface.messages.household_or_guest","Show archived records":"interface.messages.show_archived_records","⌄ Expand all":"interface.messages.expand_all","› Collapse all":"interface.messages.collapse_all","Click a household to expand its individual guests. Select the top-right pencil to enable editing; each guest then has a pencil for their details. Parent–child household nesting is preserved.":"interface.messages.click_a_household_to_expand_its_individual_guests_select_the_top_","Empty households have no invitation code. Add a guest, then use Manage Invites. Assign sessions in Settings.":"interface.messages.empty_households_have_no_invitation_code_add_a_guest_then_use_man","Household name":"interface.messages.household_name","Household language":"interface.messages.household_language","Household email":"interface.messages.household_email","Household phone":"interface.messages.household_phone","Landline":"interface.messages.household_landline","Household notes":"interface.messages.household_notes","Household details":"interface.messages.household_details","Household contact details":"interface.messages.household_contact_details","Household default":"interface.messages.household_default","Parent household":"interface.messages.parent_household","Child households":"interface.messages.child_households","Grouping household":"interface.messages.grouping_household","None (top level)":"interface.messages.none_top_level","Relation group":"interface.messages.relation_group","Relation":"interface.messages.relation","Notes":"interface.messages.notes","Phone":"interface.messages.phone","Postal address":"interface.messages.postal_address","Preferred contact":"interface.messages.preferred_contact","Preferred contact method":"interface.messages.preferred_contact_method","Preferred delivery method":"interface.messages.preferred_delivery_method","First name":"interface.messages.first_name","Last name":"interface.messages.last_name","Title":"interface.messages.title","None":"interface.messages.none","Son":"interface.messages.son","Daughter":"interface.messages.daughter","Child":"interface.messages.child","Child guest":"interface.messages.child_guest","Dietary requirements":"interface.messages.dietary_requirements","Individual guests":"interface.messages.individual_guests","Unnamed guest":"interface.messages.unnamed_guest","Unnamed household":"interface.messages.unnamed_household","Ungrouped":"interface.messages.ungrouped","No matching households.":"interface.messages.no_matching_households","No guests assigned to this household.":"interface.messages.no_guests_assigned_to_this_household","No active guests match this search.":"interface.messages.no_active_guests_match_this_search","Search guests":"interface.messages.search_guests","Guest name or household":"interface.messages.guest_name_or_household","Guest":"interface.messages.guest","Save household":"interface.messages.save_household","Create household":"interface.messages.create_household","Save guest":"interface.messages.save_guest","Move guest":"interface.messages.move_guest","Destination household":"interface.messages.destination_household","Choose household":"interface.messages.choose_household","Move household up":"interface.messages.move_household_up","Move household down":"interface.messages.move_household_down","New guests inherit this household’s session invitations.":"interface.messages.new_guests_inherit_this_household_s_session_invitations","RSVP status and household assignment are not changed by editing guest details.":"interface.messages.rsvp_status_and_household_assignment_are_not_changed_by_editing_g","Current session invitations are preserved as individual overrides. Moves involving RSVP history are blocked.":"interface.messages.current_session_invitations_are_preserved_as_individual_overrides","Move this guest and preserve their current session invitations?":"interface.messages.move_this_guest_and_preserve_their_current_session_invitations","Grouping changes with child households require moving the children first.":"interface.messages.grouping_changes_with_child_households_require_moving_the_childre","First name is required.":"interface.messages.first_name_is_required","Guest details saved.":"interface.messages.guest_details_saved","Changes saved.":"interface.messages.changes_saved","Household order saved.":"interface.messages.household_order_saved","Edit":"interface.messages.edit","Delete":"interface.messages.delete","Delete archived household":"interface.messages.delete_archived_household","Delete archived guest":"interface.messages.delete_archived_guest","Permanently delete this archived record?":"interface.messages.confirm_delete_archived_record","Archived record deleted.":"interface.messages.archived_record_deleted","This record is linked to other records or history and must stay archived":"interface.messages.archived_record_linked","Rename":"interface.messages.rename","Archive ":"interface.messages.archive","Restore ":"interface.messages.restore","Edit guest: ":"interface.messages.edit_guest","Edit household: ":"interface.messages.edit_household","Select guest: ":"interface.messages.select_guest","Edit contact: ":"interface.messages.edit_contact","Archive this household and disable its invitation link? Records and history are preserved.":"interface.messages.archive_this_household_and_disable_its_invitation_link_records_an","Archive this record? It can be restored later.":"interface.messages.archive_this_record_it_can_be_restored_later","Restore this record?":"interface.messages.restore_this_record","Record archived.":"interface.messages.record_archived","Record restored.":"interface.messages.record_restored","Contact":"interface.messages.contact","Contact name":"interface.messages.contact_name","Contact type":"interface.messages.contact_type","Contact details":"interface.messages.contact_details","Contact language":"interface.messages.contact_language","Linked guest":"interface.messages.linked_guest","Remove guest link":"interface.messages.remove_guest_link","Primary":"interface.messages.primary","Primary contact for this type":"interface.messages.primary_contact_for_this_type","Save contact":"interface.messages.save_contact","Create contact":"interface.messages.create_contact","No contacts added yet.":"interface.messages.no_contacts_added_yet","Choose someone from the guest list":"interface.messages.choose_someone_from_the_guest_list","Choose a guest or enter a new contact below. Guest selection fills the name, language and household’s preferred delivery method and contact details. Review them before saving.":"interface.messages.choose_a_guest_or_enter_a_new_contact_below_guest_selection_fills","Private codes and links for households with guests. Sending remains manual.":"interface.messages.private_codes_and_links_for_households_with_guests_sending_remain","Search invitations":"interface.messages.search_invitations","Invitation code":"interface.messages.invitation_code","Copy invitation link":"interface.messages.copy_invitation_link","Link":"interface.messages.invite_copy_link_short","Copy invite code":"interface.messages.copy_invite_code","Copy link":"interface.messages.copy_link","Copy message":"interface.messages.copy_message","Invitation code copied.":"interface.messages.invitation_code_copied","Invitation link copied.":"interface.messages.invitation_link_copied","Message copied.":"interface.messages.message_copied","No matching invitations. Empty and archived households have no active invitation.":"interface.messages.no_matching_invitations_empty_and_archived_households_have_no_act","Delivery log":"interface.messages.delivery_log","Invitation delivery":"interface.messages.invitation_delivery","Filter delivery status":"interface.messages.filter_delivery_status","All statuses":"interface.messages.all_statuses","Draft":"interface.messages.draft","Ready":"interface.messages.ready","Ready to send":"interface.messages.ready_to_send","Failed":"interface.messages.failed","Cancelled":"interface.messages.cancelled","Recorded sent":"interface.messages.recorded_sent","No deliveries match this status.":"interface.messages.no_deliveries_match_this_status","No delivery recorded yet.":"interface.messages.no_delivery_recorded_yet","Prepare delivery":"interface.messages.prepare_delivery","Delivery channel":"interface.messages.delivery_channel","Delivery recipient":"interface.messages.delivery_recipient","Delivery status":"interface.messages.delivery_status","Message subject":"interface.messages.message_subject","Message text":"interface.messages.message_text","Delivery change note":"interface.messages.delivery_change_note","Create delivery draft":"interface.messages.create_delivery_draft","Save delivery changes":"interface.messages.save_delivery_changes","Edit delivery":"interface.messages.edit_delivery","Record as sent":"interface.messages.record_as_sent","Sent note":"interface.messages.sent_note","I sent this message to the displayed recipient":"interface.messages.i_sent_this_message_to_the_displayed_recipient","Manual":"interface.messages.manual","Manual / in person":"interface.messages.manual_in_person","Postal":"interface.messages.postal","Other":"interface.messages.other","Recipient: ":"interface.messages.recipient","To: ":"interface.messages.to","Manually recorded as sent · ":"interface.messages.manually_recorded_as_sent","Missing — add contact details before marking ready.":"interface.messages.missing_add_contact_details_before_marking_ready","Saving a draft or marking it ready does not send a message. Review the recipient and text, send it yourself, then record it as sent.":"interface.messages.saving_a_draft_or_marking_it_ready_does_not_send_a_message_review","Edit RSVP":"interface.messages.rsvp_edit","Lock RSVP":"interface.messages.rsvp_lock","Review changes":"interface.messages.rsvp_review_changes","Add a note":"interface.messages.rsvp_add_note","Answer all required RSVP questions before locking.":"interface.messages.rsvp_lock_pending","Lock this household’s current replies? The household will need permission to edit them again.":"interface.messages.rsvp_lock_confirm","Save these RSVP changes?":"interface.messages.rsvp_edit_confirm","Submit on behalf of household":"interface.messages.rsvp_submit_on_behalf","Submit and lock RSVP":"interface.messages.rsvp_submit_on_behalf_confirm","Check the household’s answers. The original invitation link will show the saved RSVP, and guests will need to contact an organizer to change it.":"interface.messages.rsvp_submit_on_behalf_help","Answer every required RSVP before submitting for this household.":"interface.messages.rsvp_submit_on_behalf_missing","RSVP history":"interface.messages.rsvp_history","Loading RSVP history…":"interface.messages.rsvp_history_loading","No RSVP activity yet.":"interface.messages.rsvp_history_empty","Could not load RSVP history. Try again.":"interface.messages.rsvp_history_unavailable","RSVP corrected":"interface.messages.rsvp_history_corrected","Submitted on behalf of the household":"interface.messages.rsvp_history_submitted_for_household","Food interest changed":"interface.messages.rsvp_history_food_changed","Food interest set to Yes":"interface.messages.rsvp_history_food_yes","Food interest set to No":"interface.messages.rsvp_history_food_no","Guest added":"interface.messages.rsvp_history_guest_added","Private note":"interface.messages.rsvp_history_private_note","{count} attending":"interface.messages.rsvp_history_attending_count","{count} declined":"interface.messages.rsvp_history_declined_count","Late response allowed until {time}":"interface.messages.rsvp_history_late_until","Allow this household to respond until {time}?":"interface.messages.rsvp_late_confirm","Answer all required RSVP questions for the new guest before saving.":"interface.messages.rsvp_guest_pending","Add {name}":"interface.messages.rsvp_guest_added_for_review","Remove new guest":"interface.messages.rsvp_remove_guest_draft","The RSVP will stay locked.":"interface.messages.rsvp_edit_state_locked","The RSVP will stay open.":"interface.messages.rsvp_edit_state_open","RSVP locked":"interface.messages.log_rsvp_locked","RSVP changed; refresh before saving":"interface.messages.rsvp_state_changed","Answer every required RSVP before locking":"interface.messages.rsvp_lock_incomplete","Answer each required RSVP for the added guest":"interface.messages.rsvp_new_guest_incomplete","RSVP note is too long (maximum 2000 characters)":"interface.messages.rsvp_note_too_long","A reopened RSVP is required":"interface.messages.rsvp_reopened_required","Invalid RSVP changes":"interface.messages.rsvp_invalid_changes","Guest details changed; refresh before saving":"interface.messages.rsvp_guest_changed","Choose a valid future expiry":"interface.messages.rsvp_valid_future_expiry","Valid response required":"interface.messages.rsvp_valid_response_required","RSVP is locked":"interface.messages.rsvp_is_locked","Guests can only be added to active households without submitted RSVPs":"interface.messages.rsvp_households_add_before_submission","RSVP management":"interface.messages.rsvp_management","Remove assignment":"interface.messages.remove_assignment","Unsaved":"interface.messages.unsaved","RSVP":"interface.messages.rsvp_action","Locked":"interface.messages.rsvp_locked","Current response":"interface.messages.current_response","Choose response":"interface.messages.choose_response","Corrected response":"interface.messages.corrected_response","Correct response: ":"interface.messages.correct_response","Attending":"interface.messages.attending","Not attending":"interface.messages.not_attending","Pending":"interface.messages.pending","RSVP required":"interface.messages.rsvp_required","Information only":"interface.messages.information_only","Locked after submission":"interface.messages.locked_after_submission","Open for responses":"interface.messages.open_for_responses","Reason for RSVP correction":"interface.messages.reason_for_rsvp_correction","Save correction":"interface.messages.save_correction","This updates the current response and records the reason. The original submission and household lock are preserved.":"interface.messages.this_updates_the_current_response_and_records_the_reason_the_orig","Reopen RSVP":"interface.messages.reopen_rsvp","Reason for reopening":"interface.messages.reason_for_reopening","Reopen this household’s RSVP while preserving its submission history?":"interface.messages.reopen_this_household_s_rsvp_while_preserving_its_submission_hist","Reopening lets the household submit again. Previous submissions remain in history. If the event deadline has passed, grant a late-response window after reopening.":"interface.messages.reopening_lets_the_household_submit_again_previous_submissions_re","Allow a late response":"interface.messages.allow_a_late_response","Allow late response":"interface.messages.allow_late_response","Allow responses until (":"interface.messages.allow_responses_until","Reason for late response":"interface.messages.reason_for_late_response","No active RSVP sessions are assigned to this household.":"interface.messages.no_active_rsvp_sessions_are_assigned_to_this_household","Invitations are protected because this household has RSVP history.":"interface.messages.invitations_are_protected_because_this_household_has_rsvp_history","Grouped by category. Switch to Edit to sort, rename, or update items. Existing claims are preserved.":"interface.messages.grouped_by_category_switch_to_edit_to_sort_rename_or_update_items","Category name":"interface.messages.category_name","New category name":"interface.messages.new_category_name","Register category":"interface.messages.register_category","Register existing category":"interface.messages.register_existing_category","Move category up":"interface.messages.move_category_up","Move category down":"interface.messages.move_category_down","Category for ":"interface.messages.category_for","Faroese name":"interface.messages.faroese_name","English name":"interface.messages.english_name","German name":"interface.messages.german_name","Faroese description":"interface.messages.faroese_description","English description":"interface.messages.english_description","German description":"interface.messages.german_description","Quantity needed":"interface.messages.quantity_needed","Display order":"interface.messages.display_order","Available for guests":"interface.messages.available_for_guests","Uncategorized":"interface.messages.uncategorized","Unnamed item":"interface.messages.unnamed_item","Not registered":"interface.messages.not_registered","Faroese name is required.":"interface.messages.faroese_name_is_required","Enter a non-negative quantity.":"interface.messages.enter_a_non_negative_quantity","Category order saved.":"interface.messages.category_order_saved","Category registered.":"interface.messages.category_registered","Session":"interface.messages.session","Session name":"interface.messages.session_name","Session key":"interface.messages.session_key","Session venue":"interface.messages.session_venue","Active session":"interface.messages.active_session","Starts (venue local time)":"interface.messages.starts_venue_local_time","Ends (venue local time)":"interface.messages.ends_venue_local_time","Save session":"interface.messages.save_session","Create session":"interface.messages.create_session","Venue name":"interface.messages.venue_name","Venue address":"interface.messages.venue_address","Venue timezone":"interface.messages.venue_timezone","Country code":"interface.messages.country_code","Map link (HTTPS)":"interface.messages.map_link_https","Guest venue notes":"interface.messages.guest_venue_notes","Welcome message — ":"interface.messages.welcome_message","Welcome messages for this venue":"interface.messages.welcome_messages_for_this_venue","Archived venue":"interface.messages.archived_venue","Save venue":"interface.messages.save_venue","Create venue":"interface.messages.create_venue","No venue":"interface.messages.no_venue","Unscheduled":"interface.messages.unscheduled","Times are entered in ":"interface.messages.times_are_entered_in","Session invitations":"interface.messages.session_invitations","Save session invitations":"interface.messages.save_session_invitations","Create sessions in Settings first.":"interface.messages.create_sessions_in_settings_first","Household defaults apply to each guest unless an individual exception is selected. Language does not determine invitations.":"interface.messages.household_defaults_apply_to_each_guest_unless_an_individual_excep","Follow household":"interface.messages.follow_household","Invited":"interface.messages.invited","Not invited":"interface.messages.not_invited","Household invited":"interface.messages.household_invited","Household not invited":"interface.messages.household_not_invited","Switch to Edit mode":"interface.messages.switch_to_edit_mode","Switch to View mode":"interface.messages.switch_to_view_mode","Edit mode · Changes are saved to the event database":"interface.messages.edit_mode_changes_are_saved_to_the_event_database","Loading event data…":"interface.messages.loading_event_data","Event data refreshed.":"interface.messages.event_data_refreshed","Event settings saved.":"interface.messages.event_settings_saved","Switch to Edit mode first.":"interface.messages.switch_to_edit_mode_first","Invalid RSVP deadline.":"interface.messages.invalid_rsvp_deadline","Confirm the release acknowledgement before publishing.":"interface.messages.confirm_the_release_acknowledgement_before_publishing","Complete the event name, date, website URL, active session and invitations before publishing.":"interface.messages.complete_the_event_name_date_website_url_active_session_and_invit","Unpublish this event? Guest access to published event details will stop.":"interface.messages.unpublish_this_event_guest_access_to_published_event_details_will","Event published.":"interface.messages.event_published_2","Event unpublished.":"interface.messages.event_unpublished","Enter matching passwords of at least 12 characters.":"interface.messages.enter_matching_passwords_of_at_least_12_characters","Sign in again before sending an invitation.":"interface.messages.sign_in_again_before_sending_an_invitation","Invitation could not be sent.":"interface.messages.invitation_could_not_be_sent","Email delivery status is uncertain. Check before resending.":"interface.messages.email_delivery_status_is_uncertain_check_before_resending","Email status is uncertain. Refresh pending invitations before retrying.":"interface.messages.email_status_is_uncertain_refresh_pending_invitations_before_retr","Email sending is restricted. Check the email configuration.":"interface.messages.email_sending_is_restricted_check_the_email_configuration","The email could not be sent. Check the email configuration before resending.":"interface.messages.the_email_could_not_be_sent_check_the_email_configuration_before_","The email service request limit was reached. Wait before resending.":"interface.messages.the_email_service_request_limit_was_reached_wait_before_resending","The email service sending limit was reached. Wait before resending.":"interface.messages.the_email_service_sending_limit_was_reached_wait_before_resending","Administrator invitations are unavailable. The invitation service must be installed before sending.":"interface.messages.administrator_invitations_are_unavailable_the_invitation_service_","Administrator list unavailable. Apply migration 006 if needed.":"interface.messages.administrator_list_unavailable_apply_migration_006_if_needed","Admin management API unavailable: ":"interface.messages.admin_management_api_unavailable","No active administrator invitation was found for this account. Ask an administrator to send or resend it.":"interface.messages.no_active_administrator_invitation_was_found_for_this_account_ask","Your account does not have administrator access, or invitation acceptance is unavailable. Ask an administrator to check your invitation.":"interface.messages.your_account_does_not_have_administrator_access_or_invitation_acc","Session logging is unavailable.":"interface.messages.session_logging_is_unavailable","Signed in, but session logging is unavailable.":"interface.messages.signed_in_but_session_logging_is_unavailable","Send another administrator invitation email to ":"interface.messages.send_another_administrator_invitation_email_to","Cancel administrator invitation for ":"interface.messages.cancel_administrator_invitation_for","Revoke administrator access for ":"interface.messages.revoke_administrator_access_for","Added":"interface.messages.added","Updated":"interface.messages.updated","Deleted":"interface.messages.deleted","Archived":"interface.messages.archived","Restored":"interface.messages.restored","Moved":"interface.messages.moved","Renamed":"interface.messages.renamed","Assigned":"interface.messages.assigned","Enabled":"interface.messages.enabled","Disabled":"interface.messages.disabled","Unspecified":"interface.messages.unspecified","Expired":"interface.messages.expired","Draft saved":"interface.messages.draft_saved","Delivery created":"interface.messages.delivery_created","Failed delivery":"interface.messages.failed_delivery","Failed attempt":"interface.messages.failed_attempt","Household submitted":"interface.messages.household_submitted","Guest response submitted":"interface.messages.guest_response_submitted","Guest response corrected":"interface.messages.guest_response_corrected","RSVP reopened":"interface.messages.rsvp_reopened","Late response allowed":"interface.messages.late_response_allowed","Invitation opened":"interface.messages.invitation_opened","Invitation assignments changed":"interface.messages.invitation_assignments_changed","Sign-in session":"interface.messages.sign_in_session","Signed out":"interface.messages.signed_out","Sign-out requested":"interface.messages.sign_out_requested","Token refreshed":"interface.messages.token_refreshed","Administrator invitation accepted":"interface.messages.administrator_invitation_accepted_2","Administrator invitation cancelled":"interface.messages.administrator_invitation_cancelled_2","Administrator email requested":"interface.messages.administrator_email_requested","Administrator email accepted by service":"interface.messages.administrator_email_accepted_by_service","Administrator email failed":"interface.messages.administrator_email_failed","Email failed":"interface.messages.email_failed","Sending / status pending":"interface.messages.sending_status_pending","Access removed":"interface.messages.access_removed","FIRST-TIME SETUP":"interface.messages.first_time_setup","Make this event yours.":"interface.messages.make_this_event_yours","Connect your own Supabase project in four steps. No terminal or Python required.":"interface.messages.connect_your_own_supabase_project_in_four_steps_no_terminal_or_py","Administration · Own your data":"interface.messages.administration_own_your_data","Database choice":"interface.messages.database_choice","Connection":"interface.messages.connection","Configuration source":"interface.messages.database_configuration_source","Deployed configuration":"interface.messages.database_deployed_configuration","GitHub Actions variables":"interface.messages.database_github_actions_variables","GitHub Pages":"interface.messages.database_github_pages","Browser-only setup":"interface.messages.database_browser_only_setup","Testing database connection…":"interface.messages.database_testing_connection","Database connection successful.":"interface.messages.database_connection_successful","Could not verify the database connection. Try again.":"interface.messages.database_connection_check_failed","Install type":"interface.messages.database_install_type","Local VM":"interface.messages.database_install_local_vm","Cloud hosting":"interface.messages.database_install_cloud","Static hosting":"interface.messages.database_install_static","Default profile":"interface.messages.database_default_profile","First connection saved in this browser.":"interface.messages.database_default_profile_help","In use":"interface.messages.database_profile_in_use","Manage browser profiles":"interface.messages.database_manage_browser_profiles","Browser storage is unavailable.":"interface.messages.database_browser_storage_unavailable","Choose JPEG, PNG, or WebP photos.":"interface.messages.photo_sharing_edge_choose_formats","Supabase Storage":"interface.messages.photo_sharing_edge_storage","Supabase":"interface.messages.photo_sharing_storage_supabase","Supabase Storage with Drive copy":"interface.messages.photo_sharing_edge_drive_copy","Google Drive only":"interface.messages.photo_sharing_edge_drive_only","Maximum photos per household":"interface.messages.photo_sharing_edge_household_limit","Disconnect Google Drive":"interface.messages.photo_sharing_edge_disconnect_drive","Disconnect Google Drive?":"interface.messages.photo_sharing_edge_disconnect_confirm","Create folder":"interface.messages.photo_sharing_edge_create_folder","Select folder":"interface.messages.photo_sharing_edge_select_folder","Photo sharing is unavailable.":"interface.messages.photo_sharing_edge_unavailable","Choose a Drive folder first.":"interface.messages.photo_sharing_edge_choose_folder","Local HTTP":"interface.messages.database_local_http","These preferences apply to this browser.":"interface.messages.database_local_http_help","Allow HTTP on localhost":"interface.messages.database_allow_localhost","Allow HTTP on private LAN":"interface.messages.database_allow_insecure_lan_http","Use HTTPS or enable the matching local HTTP option.":"interface.messages.database_use_https_or_enable_local_http","Backend profiles":"interface.messages.database_backend_profiles","This VM":"interface.messages.database_backend_this_vm","Add backend":"interface.messages.database_backend_add","Test and add":"interface.messages.database_backend_test_and_add","Backend profile added.":"interface.messages.database_backend_added","Could not load backend profiles.":"interface.messages.database_backend_load_failed","Could not add the backend. Try again.":"interface.messages.database_backend_add_failed","No approved backend addresses.":"interface.messages.database_backend_no_approved_addresses","A backend profile with this name or URL already exists.":"interface.messages.database_backend_profile_exists","Show key":"interface.messages.database_show_key","Hide key":"interface.messages.database_hide_key","Current configuration":"interface.messages.database_current_configuration","Manage profiles":"interface.messages.database_backend_manage_profiles","Manage Backend Profiles":"interface.messages.database_manage_backend_profiles","Backend profile":"interface.messages.database_backend_profile","Add backend profile":"interface.messages.database_add_backend_profile","Save profile":"interface.messages.database_save_backend_profile","Copy project URL":"interface.messages.database_copy_project_url","Copy public browser key":"interface.messages.database_copy_public_browser_key","This profile differs from the active connection. Download config.js to deploy these settings.":"interface.messages.database_profile_deployment_help","Approved project URLs":"interface.messages.database_backend_approved_project_urls","Use an approved project URL.":"interface.messages.database_backend_use_approved_project_url","No saved backend profiles.":"interface.messages.database_backend_no_saved_profiles","Backend profile saved.":"interface.messages.database_backend_saved","Could not save the backend profile. Try again.":"interface.messages.database_backend_save_failed","Could not delete the backend profile. Try again.":"interface.messages.database_backend_delete_failed","Leave blank to keep the saved key.":"interface.messages.database_backend_keep_saved_key","Local VM deployment":"interface.messages.database_deployment_title","Back to administration":"interface.messages.database_deployment_back","Sign in with a MacMini administrator account.":"interface.messages.database_deployment_sign_in","Active backend":"interface.messages.database_deployment_active_backend","Proposed backend":"interface.messages.database_deployment_proposed_backend","Previous backend":"interface.messages.database_deployment_previous_backend","Review deployment":"interface.messages.database_deployment_review","The Local VM will use the proposed backend for five minutes. The previous backend is restored automatically when the trial expires.":"interface.messages.database_deployment_review_help","Deploy for five minutes":"interface.messages.database_deployment_start_trial","Trial deployment":"interface.messages.database_deployment_trial","Automatic rollback in {time}.":"interface.messages.database_deployment_rollback_countdown","Open administration in a new tab":"interface.messages.database_deployment_open_admin_tab","Sign in there with an administrator account for the new backend.":"interface.messages.database_deployment_sign_in_to_candidate","I signed in using the new backend.":"interface.messages.database_deployment_acknowledge_candidate","Keep this connection":"interface.messages.database_deployment_keep","Restore previous connection":"interface.messages.database_deployment_restore","Restore the previous Local VM connection?":"interface.messages.database_deployment_restore_review","Local VM deployment is unavailable.":"interface.messages.database_deployment_unavailable","Sign in again with a MacMini administrator account.":"interface.messages.database_deployment_sign_in_again","A Full MacMini administrator account is required.":"interface.messages.database_deployment_full_admin_required","Could not sign in. Check your email and password.":"interface.messages.database_deployment_sign_in_failed","Could not load the Local VM deployment.":"interface.messages.database_deployment_load_failed","Could not update the Local VM deployment. Refresh the status and try again.":"interface.messages.database_deployment_update_failed","Test the backend again before deploying.":"interface.messages.database_deployment_test_again","Deployment confirmed.":"interface.messages.database_deployment_confirmed","The previous connection was restored.":"interface.messages.database_deployment_restored","The trial expired and the previous connection was restored.":"interface.messages.database_deployment_expired","Checking the rollback status…":"interface.messages.database_deployment_checking_rollback","Choose and test a backend profile in Settings to start a deployment.":"interface.messages.database_deployment_choose_profile","Deploy to Local VM":"interface.messages.database_deployment_deploy","Connection and Edge Functions verified.":"interface.messages.database_deployment_verified","The backend does not allow browser requests from this Local VM.":"interface.messages.database_deployment_origin_failed","Close other RSVP tabs before starting the trial. Reload Admin after a rollback.":"interface.messages.database_deployment_close_tabs","Verify admin":"interface.messages.verify_admin","Publish config":"interface.messages.publish_config","STEP 1 OF 4":"interface.messages.step_1_of_4","STEP 2 OF 4":"interface.messages.step_2_of_4","STEP 3 OF 4":"interface.messages.step_3_of_4","STEP 4 OF 4":"interface.messages.step_4_of_4","How would you like to begin?":"interface.messages.how_would_you_like_to_begin","Use existing database":"interface.messages.use_existing_database","Connect to an already-migrated Supabase project. Preserve its invitations, guests and admin accounts.":"interface.messages.connect_to_an_already_migrated_supabase_project_preserve_its_invi","Set up a new database":"interface.messages.set_up_a_new_database","Create an empty Supabase project, run the included SQL, then create the first administrator.":"interface.messages.create_an_empty_supabase_project_run_the_included_sql_then_create","Continue":"interface.messages.continue","Connect Supabase":"interface.messages.connect_supabase","Project URL":"interface.messages.project_url","Publishable or legacy anon key":"interface.messages.publishable_or_legacy_anon_key","Test connection":"interface.messages.test_connection","Never paste a Supabase secret key, service_role key, database password or access token here. Only public client keys belong in a static website.":"interface.messages.never_paste_a_supabase_secret_key_service_role_key_database_passw","New database instructions":"interface.messages.new_database_instructions","Create a project at":"interface.messages.create_a_project_at","Open SQL Editor and run the included migrations 001–006 in order, or use the bundled install file. These are starter migrations and require functional/security testing before public launch.":"interface.messages.open_sql_editor_and_run_the_included_migrations_001_006_in_order_","Create an Auth user under Authentication → Users.":"interface.messages.create_an_auth_user_under_authentication_users","Download complete SQL installer":"interface.messages.download_complete_sql_installer","First admin email (for new installations)":"interface.messages.first_admin_email_for_new_installations","Generate first-admin SQL":"interface.messages.generate_first_admin_sql","Copy SQL":"interface.messages.copy_sql","The SQL appears here. Run it in your private Supabase SQL Editor, never on the website.":"interface.messages.the_sql_appears_here_run_it_in_your_private_supabase_sql_editor_n","Secure administrator access":"interface.messages.secure_administrator_access","For new projects, invite your first user via":"interface.messages.for_new_projects_invite_your_first_user_via",", then run the SQL below in Supabase SQL Editor to grant admin access. Existing projects may already have administrators.":"interface.messages.then_run_the_sql_below_in_supabase_sql_editor_to_grant_admin_acce","Check administrator login":"interface.messages.check_administrator_login","Put your configuration online":"interface.messages.put_your_configuration_online","Administrator verified. Your website configuration is ready.":"interface.messages.administrator_verified_your_website_configuration_is_ready","Download config.js":"interface.messages.download_config_js","Copy config contents":"interface.messages.copy_config_contents","Go to admin":"interface.messages.go_to_admin","The file contains only your Supabase URL and publishable / anon key. It must not contain a secret or service_role key.":"interface.messages.the_file_contains_only_your_supabase_url_and_publishable_anon_key","After committing":"interface.messages.after_committing",", enable GitHub Pages for the new repository. Then open the website, verify admin sign-in and invitation behavior. Keep the event unpublished until final security checks pass.":"interface.messages.enable_github_pages_for_the_new_repository_then_open_the_website_","Enter":"interface.messages.enter",", and add it to":"interface.messages.and_add_it_to","in your NEW GitHub repository. This step is essential: browser-only setup does not configure the public website for other visitors.":"interface.messages.in_your_new_github_repository_this_step_is_essential_browser_only","For a new project, create your first Auth user in Supabase and use the setup wizard to establish admin access.":"interface.messages.for_a_new_project_create_your_first_auth_user_in_supabase_and_use","Test your Supabase connection before continuing.":"interface.messages.test_your_supabase_connection_before_continuing","Administrator verification required.":"interface.messages.administrator_verification_required","Sign in as an administrator first.":"interface.messages.sign_in_as_an_administrator_first","Database connection or schema validation failed: ":"interface.messages.database_connection_or_schema_validation_failed","Guest Edge Function is unavailable. Deploy the guest-gateway function first: ":"interface.messages.guest_edge_function_is_unavailable_deploy_the_guest_gateway_funct","Enter a valid administrator email.":"interface.messages.enter_a_valid_administrator_email","First-admin SQL generated. This must be executed in the private Supabase SQL Editor, not in the browser.":"interface.messages.first_admin_sql_generated_this_must_be_executed_in_the_private_su","This account does not have administrator access. Run the first-admin SQL or ask an existing admin to grant access.":"interface.messages.this_account_does_not_have_administrator_access_run_the_first_adm","Generate SQL first.":"interface.messages.generate_sql_first","SQL copied.":"interface.messages.sql_copied","Unable to copy SQL. Select it manually.":"interface.messages.unable_to_copy_sql_select_it_manually","Configuration copied.":"interface.messages.configuration_copied","Clipboard access denied. Download the file instead.":"interface.messages.clipboard_access_denied_download_the_file_instead","Connected to {host}. The protected guest gateway responded.":"interface.messages.connected_to_host_the_protected_guest_gateway_responded","Database not configured":"interface.messages.database_not_configured","Database not connected. Complete the setup wizard first.":"interface.messages.database_not_connected_complete_the_setup_wizard_first","Invalid administrator action":"interface.messages.invalid_administrator_action","Administrator request failed.":"interface.messages.administrator_request_failed","Your sign-in has expired. Sign in again before saving. Your edits have not been submitted.":"interface.messages.your_sign_in_has_expired_sign_in_again_before_saving_your_edits_h","The server returned an unreadable response.":"interface.messages.the_server_returned_an_unreadable_response","Supabase JavaScript library did not load. Check the network connection.":"interface.messages.supabase_javascript_library_did_not_load_check_the_network_connec","Supabase URL must use HTTPS (except localhost).":"interface.messages.supabase_url_must_use_https_except_localhost","Use only the Supabase project URL, with no credentials or query string.":"interface.messages.use_only_the_supabase_project_url_with_no_credentials_or_query_st","Use only a publishable or anon key, never a secret key.":"interface.messages.use_only_a_publishable_or_anon_key_never_a_secret_key","This JWT is not an anon key.":"interface.messages.this_jwt_is_not_an_anon_key","The supplied JWT key is malformed.":"interface.messages.the_supplied_jwt_key_is_malformed","Expected a publishable key or legacy anon JWT.":"interface.messages.expected_a_publishable_key_or_legacy_anon_jwt","Something went wrong.":"interface.messages.something_went_wrong","Enter a complete date and time.":"interface.messages.enter_a_complete_date_and_time","Invalid date and time.":"interface.messages.invalid_date_and_time","This local time is ambiguous or does not exist because clocks change. Choose a time outside the clock change.":"interface.messages.this_local_time_is_ambiguous_or_does_not_exist_because_clocks_cha","A simple way to celebrate together.":"interface.messages.a_simple_way_to_celebrate_together","Your event,":"interface.messages.your_event","beautifully arranged.":"interface.messages.beautifully_arranged","Private invitations · Please do not share your invitation link.":"interface.messages.private_invitations_please_do_not_share_your_invitation_link","SETUP REQUIRED":"interface.messages.setup_required","Connect your event":"interface.messages.connect_your_event","This website has not been connected to Supabase yet.":"interface.messages.this_website_has_not_been_connected_to_supabase_yet","Open first-time setup":"interface.messages.open_first_time_setup","YOUR INVITATION":"interface.messages.your_invitation","Open your invitation":"interface.messages.open_your_invitation","Enter the eight-character invitation code or open the private link you received.":"interface.messages.enter_the_eight_character_invitation_code_or_open_the_private_lin","Open":"interface.messages.open","PERSONAL INVITATION":"interface.messages.personal_invitation","Welcome":"interface.messages.welcome","Please let us know who will attend.":"interface.messages.please_let_us_know_who_will_attend","Submit RSVP":"interface.messages.submit_rsvp","What can you bring?":"interface.messages.what_can_you_bring","Choose items only if you want to contribute. Quantities cannot exceed what is needed.":"interface.messages.choose_items_only_if_you_want_to_contribute_quantities_cannot_exc","Confirm my selections":"interface.messages.confirm_my_selections","Invalid quantity":"interface.messages.invalid_quantity","Invalid invitation code":"interface.messages.invalid_invitation_code","Your event":"interface.messages.your_event_2","Invitation":"interface.messages.invitation","Quantity for {item}":"interface.messages.quantity_for_item","Interface language":"interface.messages.interface_language","Interface wording":"interface.messages.interface_wording","Welcome messages":"interface.messages.welcome_messages","Save welcome messages":"interface.messages.save_welcome_messages","Welcome messages saved.":"interface.messages.welcome_messages_saved","Leave a welcome message blank to use the built-in translation.":"interface.messages.leave_a_welcome_message_blank_to_use_the_built_in_translation","Customize interface wording":"interface.messages.customize_interface_wording","Choose a phrase and language, edit the wording, then download the file and replace js/interface-overrides.js in the repository. This does not publish the event.":"interface.messages.choose_a_phrase_and_language_edit_the_wording_then_download_the_f","Phrase":"interface.messages.phrase","Custom wording":"interface.messages.custom_wording","Use {placeholders} exactly as shown. Blank text restores the built-in wording.":"interface.messages.use_placeholders_exactly_as_shown_blank_text_restores_the_built_i","Apply wording":"interface.messages.apply_wording","Download wording file":"interface.messages.download_wording_file","Wording applied to this preview. Download and commit the file to share it.":"interface.messages.wording_applied_to_this_preview_download_and_commit_the_file_to_s","Keep the same placeholders as the original phrase.":"interface.messages.keep_the_same_placeholders_as_the_original_phrase","EVENT INVITATION":"interface.messages.event_invitation_2","Enter the eight-character code from your invitation.":"interface.messages.enter_the_eight_character_code_from_your_invitation","Dear guests":"interface.messages.dear_guests","Your response has been received and locked.":"interface.messages.your_response_has_been_received_and_locked","Thank you! Your response is recorded.":"interface.messages.thank_you_your_response_is_recorded","No invitation was found for that code.":"interface.messages.no_invitation_was_found_for_that_code","Choose a response for every invited guest and session.":"interface.messages.choose_a_response_for_every_invited_guest_and_session","Could not reach the database.":"interface.messages.could_not_reach_the_database","This event has not been published yet.":"interface.messages.this_event_has_not_been_published_yet","Choose only what you would like to contribute. Quantities are limited.":"interface.messages.choose_only_what_you_would_like_to_contribute_quantities_are_limi","Save":"interface.messages.save","Available":"interface.messages.available","All invited guests are listed.":"interface.messages.all_invited_guests_are_listed","Changing language reloads this page. Unsaved changes will be lost. Continue?":"interface.messages.changing_language_reloads_this_page_unsaved_changes_will_be_lost_","Showing {count} of {total} matching guests.":"interface.messages.showing_count_of_total_matching_guests","{count} entries shown · Newest first":"interface.messages.count_entries_shown_newest_first"," · Confirmed":"interface.messages.confirmed"," · Last submission {time}":"interface.messages.last_submission_time","Event deadline: {deadline} · Late-response permission: {late} · {zone}":"interface.messages.event_deadline_deadline_late_response_permission_late_zone","{ready} ready · {sent} recorded sent · {failed} failed":"interface.messages.ready_ready_sent_recorded_sent_failed_failed","{count} guests":"interface.messages.count_guests","{count} sub-households · {guests} guests in sub-households":"interface.messages.count_sub_households_guests_guests_in_sub_households","Quantity cannot fall below {count} claimed; claimed items cannot be hidden.":"interface.messages.quantity_cannot_fall_below_count_claimed_claimed_items_cannot_be_","Needed {needed} · Claimed {claimed} · Available {available}{inactive}":"interface.messages.needed_needed_claimed_claimed_available_available_inactive"," · Inactive":"interface.messages.inactive","Archive {item}? Existing claims are preserved; you can reactivate it using Edit.":"interface.messages.archive_item_existing_claims_are_preserved_you_can_reactivate_it_","Revoke administrator access for {email}?":"interface.messages.revoke_administrator_access_for_email","Times are entered in {zone}. Changing venue keeps the typed local time; review before saving.":"interface.messages.times_are_entered_in_zone_changing_venue_keeps_the_typed_local_ti","For new projects, invite your first user via Supabase → Authentication → Users, then run the SQL below in Supabase SQL Editor to grant admin access. Existing projects may already have administrators.":"interface.messages.for_new_projects_invite_your_first_user_via_supabase_authenticati","{attending} attending · {declined} declined":"interface.messages.attending_attending_declined_declined","{sent} recorded sent · {pending} pending":"interface.messages.sent_recorded_sent_pending_pending","{count} households":"interface.messages.count_households","{count} items":"interface.messages.count_items"," · Child":"interface.messages.child_2"," · Archived":"interface.messages.archived_2"," (unregistered)":"interface.messages.unregistered"," (inactive)":"interface.messages.inactive_2"," — household":"interface.messages.household"," · Expires {time}":"interface.messages.expires_time","Household":"interface.messages.household_2","Wording preview":"interface.messages.wording_preview","Download":"interface.messages.download","{count} guest":"interface.messages.count_guest","{count} sub-household":"interface.messages.count_sub_household","{count} sub-households":"interface.messages.count_sub_households","{count} guest in sub-households":"interface.messages.count_guest_in_sub_households","{count} guests in sub-households":"interface.messages.count_guests_in_sub_households","Archive household":"interface.messages.archive_household","Restore household":"interface.messages.restore_household","Archive guest":"interface.messages.archive_guest","Restore guest":"interface.messages.restore_guest","Archive contact":"interface.messages.archive_contact","Restore contact":"interface.messages.restore_contact","Languages":"interface.messages.languages","Backups":"interface.messages.backups","Fallback language":"interface.messages.fallback_language","Choose enabled languages and the fallback used for missing translations. English is the final built-in fallback.":"interface.messages.choose_enabled_languages_and_the_fallback_used_for_missing_transl","Save language preferences":"interface.messages.save_language_preferences","Add language":"interface.messages.add_language","Language code":"interface.messages.language_code","Save language":"interface.messages.save_language","Language saved.":"interface.messages.language_saved","Language preferences saved.":"interface.messages.language_preferences_saved","Translations":"interface.messages.translations","Text to translate":"interface.messages.text_to_translate","Translation":"interface.messages.translation","Save translation":"interface.messages.save_translation","Translation saved.":"interface.messages.translation_saved","Fallback preview":"interface.messages.fallback_preview","Venue":"interface.messages.venue","Description":"interface.messages.description","Blank text uses the configured fallback language, then English.":"interface.messages.blank_text_uses_the_configured_fallback_language_then_english","Choose a phrase and language, then save the translation. Downloading a wording file is optional. This does not publish the event.":"interface.messages.choose_a_phrase_and_language_then_save_the_translation_downloadin","Download an application backup containing guest information, private invitation codes, settings, translations, contributions and historical records. Store it privately.":"interface.messages.download_an_application_backup_containing_guest_information_priva","Auth passwords, sessions, administrator access, deployment secrets, rate-limit counters and sign-in logs are not restored. Keep a separate copy of the repository and deployment configuration.":"interface.messages.auth_passwords_sessions_administrator_access_deployment_secrets_r","Download application backup":"interface.messages.download_application_backup","Validate and restore":"interface.messages.validate_and_restore","Choose a backup to inspect it. Full validation rehearses the restore and rolls it back. Import requires an empty, unpublished destination with matching migrations and verified historical actor accounts. Existing application records cannot be overwritten.":"interface.messages.choose_a_backup_to_inspect_it_full_validation_rehearses_the_resto","Backup file":"interface.messages.backup_file","Validate backup":"interface.messages.validate_backup","Restore confirmation":"interface.messages.restore_confirmation","I understand this restores application data into an empty destination and keeps the event unpublished.":"interface.messages.i_understand_this_restores_application_data_into_an_empty_destina","Restore application backup":"interface.messages.restore_application_backup","Preparing backup…":"interface.messages.preparing_backup","Backup export is unavailable. Install the matching migration first.":"interface.messages.backup_export_is_unavailable_install_the_matching_migration_first","Backup downloaded. Store it privately and rehearse restoration.":"interface.messages.backup_downloaded_store_it_privately_and_rehearse_restoration","Backup exceeds 20 MB.":"interface.messages.backup_exceeds_20_mb","Unsupported backup format or version.":"interface.messages.unsupported_backup_format_or_version","Validating backup…":"interface.messages.validating_backup","Backup validation is unavailable.":"interface.messages.backup_validation_is_unavailable","Restore rehearsal passed. No data was changed.":"interface.messages.restore_rehearsal_passed_no_data_was_changed","Restore rehearsal passed":"interface.messages.restore_rehearsal_title","The rehearsal made no changes.":"interface.messages.restore_rehearsal_no_writes","Row count comparison":"interface.messages.restore_comparison_heading","{different} with different counts · {matching} with matching counts":"interface.messages.restore_count_summary","Table":"interface.messages.restore_table_name","Current":"interface.messages.restore_current_count","In backup":"interface.messages.restore_backup_count","Difference":"interface.messages.restore_count_difference","All table counts ({count})":"interface.messages.restore_all_table_counts","Kept on this installation ({count})":"interface.messages.restore_kept_table_counts","Row counts in this backup":"interface.messages.restore_backup_counts_heading","RSVP response log":"interface.messages.restore_table_rsvp_response_audit","Backup and restore log":"interface.messages.restore_table_backup_restore_audit","Household RSVP log":"interface.messages.restore_table_rsvp_household_audit","Administrator membership log":"interface.messages.restore_table_admin_membership_audit","Guest session responses":"interface.messages.restore_table_guest_session_responses","Invitation access log":"interface.messages.restore_table_invitation_access_audit","Invitation send queue":"interface.messages.restore_table_invitation_send_queue","This destination cannot be restored: ":"interface.messages.this_destination_cannot_be_restored","Application restored. The event is unpublished. Review administrator access separately.":"interface.messages.application_restored_the_event_is_unpublished_review_administrato","RESTORE followed by the source event name":"interface.messages.restore_followed_by_the_source_event_name","Open email":"interface.messages.open_email","Open Messages":"interface.messages.open_messages","Open WhatsApp":"interface.messages.open_whatsapp","Copy the message, open Messages, then paste and send.":"interface.messages.copy_the_message_open_messages_then_paste_and_send","Review the message in your device app and tap Send.":"interface.messages.review_the_message_in_your_device_app_and_tap_send","Opening an app does not mark this message as sent. Return here to confirm sending. Delivery and read receipts remain in your messaging app.":"interface.messages.opening_an_app_does_not_mark_this_message_as_sent_return_here_to_","Enter one valid email address.":"interface.messages.enter_one_valid_email_address","Use an international phone number, including country code.":"interface.messages.use_an_international_phone_number_including_country_code","Refresh and save this delivery again before sending.":"interface.messages.refresh_and_save_this_delivery_again_before_sending","Prepare reminder":"interface.messages.prepare_reminder","Creates a separate draft using current contact details. Review the recipient and text before sending.":"interface.messages.creates_a_separate_draft_using_current_contact_details_review_the","A friendly reminder to reply to our invitation:":"interface.messages.a_friendly_reminder_to_reply_to_our_invitation","Invites":"interface.messages.invites","Things to do":"interface.messages.things_to_do","Task":"interface.messages.task","Assigned to":"interface.messages.assigned_to","Status":"interface.messages.status","Add rows":"interface.messages.add_rows","In progress":"interface.messages.in_progress","Done":"interface.messages.done","Tasks saved.":"interface.messages.tasks_saved","Edit cells, add rows, then save. Blank new rows are ignored.":"interface.messages.edit_cells_add_rows_then_save_blank_new_rows_are_ignored","Select Edit to update the task list.":"interface.messages.select_edit_to_update_the_task_list","Name":"interface.messages.name","Amount: {claimed}/{needed}, Shown: {shown}":"interface.messages.amount_claimed_needed_shown_shown","Pick item":"interface.messages.pick_item","Remove selection":"interface.messages.remove_selection","Selected":"interface.messages.selected","Find text":"interface.messages.find_text","Choose enabled languages":"interface.messages.choose_enabled_languages","Name is required.":"interface.messages.name_is_required","Comment":"interface.messages.comment","Print / Save as PDF":"interface.messages.print_save_as_pdf","Default unit ({type})":"interface.messages.default_type_type","Expand all items":"interface.messages.expand_all_items","Collapse all items":"interface.messages.collapse_all_items","Quantity: {claimed}/{needed} {type} · {shown}":"interface.messages.amount_claimed_needed_type_shown_shown","Event welcome":"interface.messages.event_welcome","Venue welcome":"interface.messages.venue_welcome","Appears at the top of the guest invitation.":"interface.messages.appears_at_the_top_of_the_guest_invitation","Appears under the session at this venue on the guest invitation.":"interface.messages.appears_under_the_session_at_this_venue_on_the_guest_invitation","Map link":"interface.messages.map_link","Manage households":"interface.messages.manage_households","Checked households are invited to this session. Individual guest exceptions stay in place.":"interface.messages.checked_households_are_invited_to_this_session_individual_guest_e","No households to manage.":"interface.messages.no_households_to_manage","Guest exceptions":"interface.messages.guest_exceptions","Protected by RSVP history":"interface.messages.protected_by_rsvp_history","Checked items are available at this venue. Changes apply here only. Existing household claims are kept.":"interface.messages.checked_items_are_available_at_this_venue_changes_apply_here_only","Select all":"interface.messages.select_all","Nothing available to add.":"interface.messages.nothing_available_to_add","Edit administrator name":"interface.messages.edit_administrator_name","Move session up":"interface.messages.move_session_up","Move session down":"interface.messages.move_session_down","Session order saved.":"interface.messages.session_order_saved","Move language up":"interface.messages.move_language_up","Move language down":"interface.messages.move_language_down","Save translations":"interface.messages.save_translations","1 item":"interface.messages.1_item","{items} · Quantity: {claimed}/{capacity}":"interface.messages.items_claimed_capacity_amounts","Add":"interface.messages.add","Edit quantity for {household}":"interface.messages.edit_quantity_for_household","Remove selection for {household}":"interface.messages.remove_selection_for_household","Remove new item":"interface.messages.remove_new_item","Move to category":"interface.messages.move_to_category","Unsaved changes. Select Save to update the database.":"interface.messages.unsaved_changes_select_save_to_update_the_database","Use main Edit mode to change tasks. Save sends your changes to the database.":"interface.messages.use_main_edit_mode_to_change_tasks_save_sends_your_changes_to_the","Tasks were saved. Refresh the page before editing again.":"interface.messages.tasks_were_saved_refresh_the_page_before_editing_again","Item":"interface.messages.item","New item":"interface.messages.new_item","Edit item":"interface.messages.edit_item","Save item":"interface.messages.save_item","Item saved.":"interface.messages.item_saved","No items in this category.":"interface.messages.no_items_in_this_category","Use main Edit, then the pencil to edit and save a line.":"interface.messages.use_main_edit_then_the_pencil_to_edit_and_save_a_line","Add a category first.":"interface.messages.add_a_category_first","Tasks and things to bring, grouped by category. Use main Edit, then the pencil to edit a line.":"interface.messages.tasks_and_things_to_bring_grouped_by_category_use_main_edit_then_","No matching entries.":"interface.messages.no_matching_entries","Welcome Message":"interface.messages.welcome_message_title","Categories":"interface.messages.categories","Units":"interface.messages.types","Rows per page":"interface.messages.rows_per_page","Previous":"interface.messages.previous","Next":"interface.messages.next","Page {page} of {pages}":"interface.messages.page_page_of_pages","Edit translation":"interface.messages.edit_translation","Export CSV":"interface.messages.export_csv","Use the pencil to open an item, then save your changes.":"interface.messages.use_the_pencil_to_open_an_item_then_save_your_changes","Translate welcome messages, venues, sessions and food. Interface wording is in Settings → Languages.":"interface.messages.main_language_help","Guest note":"interface.messages.guest_note","Translate the item name and the note shown to guests. Units are translated in Languages → Food → Units.":"interface.messages.food_translation_help","English source":"interface.messages.english_source","Unavailable":"interface.messages.unavailable","Edit category":"interface.messages.edit_category","Delete category":"interface.messages.delete_category","Move items to another category before deleting this category.":"interface.messages.move_items_before_deleting_category","Delete empty category?":"interface.messages.delete_empty_category","Category deleted":"interface.messages.category_deleted","Category saved":"interface.messages.category_saved","Manage units":"interface.messages.manage_types","Units are shared by all food items. Translate each unit once for every enabled language.":"interface.messages.shared_food_types_help","Built-in":"interface.messages.built_in","Custom":"interface.messages.custom","Translate":"interface.messages.translate","Add unit":"interface.messages.add_type","This unit already exists.":"interface.messages.type_already_exists","Unit added":"interface.messages.type_added","Move venue up":"interface.messages.move_venue_up","Move venue down":"interface.messages.move_venue_down","Venue order saved":"interface.messages.venue_order_saved","Admin note":"interface.messages.admin_note","Unit":"interface.messages.unit","Batch":"interface.messages.batch_singular","Piece":"interface.messages.piece_singular","Tray":"interface.messages.tray_singular","Packet":"interface.messages.packet_singular","Gram":"interface.messages.gram_singular","Saving…":"interface.messages.saving_progress","Show more":"interface.messages.show_more","Show less":"interface.messages.show_less","Translate in Languages":"interface.messages.translate_in_languages","Swipe for more tabs":"interface.messages.more_tabs_hint","All wording":"interface.messages.all_wording","General":"interface.messages.general","Households & guests":"interface.messages.households_and_guests","Invites & RSVP":"interface.messages.invites_and_rsvp","Food & units":"interface.messages.food_and_units","Venues & sessions":"interface.messages.venues_and_sessions","Administrators & access":"interface.messages.administrators_and_access","Wording categories":"interface.messages.wording_categories","Main":"interface.messages.main","Home":"interface.messages.home","Interface":"interface.messages.interface","Administration areas":"interface.messages.administration_areas","Personal preferences for this device.":"interface.messages.personal_device_preferences","Translate event content for guests.":"interface.messages.translate_event_content","Manage invitations, food and event details.":"interface.messages.main_section_description","View mode":"interface.messages.view_mode","Edit mode":"interface.messages.edit_mode","Switch to light mode":"interface.messages.switch_to_light_mode","Switch to dark mode":"interface.messages.switch_to_dark_mode","Saved":"interface.messages.saved_status","Error":"interface.messages.error_status","Fully assigned":"interface.messages.fully_assigned","Hidden":"interface.messages.hidden_status","Access":"interface.messages.access_access","Access preset":"interface.messages.access_access_preset","Active":"interface.messages.access_active","Administrator management":"interface.messages.access_administrator_management","Administrator permissions are unavailable.":"interface.messages.access_administrator_permissions_are_unavailable","Browser session":"interface.messages.access_browser_session","Custom access · {edit} editable, {view} view only":"interface.messages.access_custom_access_edit_editable_view_view_only","Edit access":"interface.messages.access_edit_access","Enable":"interface.messages.access_enable","Export application backup":"interface.messages.access_export_application_backup","Full administrator":"interface.messages.access_full_administrator","Invites & delivery":"interface.messages.access_invites_delivery","Languages & settings":"interface.messages.access_languages_settings","Last activity":"interface.messages.access_last_activity","Manage members":"interface.messages.access_manage","No access":"interface.messages.access_no_access","View":"interface.messages.access_view","View only":"interface.messages.access_view_only","No access hides a section. View shows summaries. Edit allows changes.":"interface.messages.access_no_access_hides_a_section_view_shows_summaries_edit_allows_changes","No active sessions.":"interface.messages.access_no_active_sessions","No administrators to display.":"interface.messages.access_no_administrators_to_display","No eligible verified Auth account found. Send an invitation instead.":"interface.messages.access_no_eligible_verified_auth_account_found_send_an_invitation_instead","Only Full administrators can change access.":"interface.messages.access_only_full_administrators_can_change_access","Only Full administrators can change access. Settings excludes administrator and backup powers.":"interface.messages.access_only_full_administrators_can_change_access_settings_excludes_administrator_and_backup_powers","Remove administrator":"interface.messages.access_remove_administrator","Remove administrator {name}? Their Auth account and historical records remain.":"interface.messages.access_remove_administrator_name_their_auth_account_and_historical_records_remain","Restored · Disabled":"interface.messages.access_restored_disabled","Revoke":"interface.messages.access_revoke","Revoke other administrators’ sessions":"interface.messages.access_revoke_other_administrators_sessions","Revoke this application session?":"interface.messages.access_revoke_this_application_session","Revoke this session? You will return to login.":"interface.messages.access_revoke_this_session_you_will_return_to_login","Revoke your other application sessions?":"interface.messages.access_revoke_your_other_application_sessions","Save access changes for {name}?":"interface.messages.access_save_access_changes_for_name","Section":"interface.messages.access_section","Send invitations & reminders":"interface.messages.access_send_invitations_reminders","Sending is separate from editing invitations. Backup exports include data from the whole event.":"interface.messages.access_sending_is_separate_from_editing_invitations_backup_exports_include_data_from_the_whole_event","Signed in":"interface.messages.access_signed_in","Suspend":"interface.messages.access_suspend","Suspended":"interface.messages.access_suspended","This session":"interface.messages.access_this_session","Suspend administrator {name}? Their current sessions will lose application access.":"interface.messages.access_suspend_administrator_name_their_current_sessions_will_lose_application_access","Enable administrator {name} with their saved access?":"interface.messages.access_enable_administrator_name_with_their_saved_access","Add {email} with View only access? No invitation email will be sent.":"interface.messages.access_add_email_with_view_only_access_no_invitation_email_will_be_sent","Active sessions":"interface.messages.access_active_sessions","Revoke my other sessions":"interface.messages.access_revoke_my_other_sessions","Revocation ends access to this application. Everyone can revoke their own sessions.":"interface.messages.access_revocation_ends_access_to_this_application_everyone_can_revoke_their_own_sessions","Add administrator":"interface.messages.access_add_administrator","Add manually":"interface.messages.access_add_manually","Your administrator access or session has ended. Sign in again.":"interface.messages.access_your_administrator_access_or_session_has_ended_sign_in_again","New administrators start with View only access. Full administrators can customize it.":"interface.messages.access_new_administrators_start_with_view_only_access_full_administrators_can_customize_it","This action is not allowed by your administrator permissions.":"interface.messages.access_this_action_is_not_allowed_by_your_administrator_permissions","Use the available tabs to open the sections you can access.":"interface.messages.access_use_the_available_tabs_to_open_the_sections_you_can_access","Development build":"interface.messages.admin_build_heading","Deployment ID":"interface.messages.admin_build_id","Website hash":"interface.messages.admin_build_hash","Git base":"interface.messages.admin_build_git_base","Copy deployment ID":"interface.messages.admin_build_copy_id","Copy the selected deployment ID.":"interface.messages.admin_build_copy_selection","Build history":"interface.messages.admin_build_history","Close":"interface.messages.popup_close","Preview":"interface.messages.pdf_print_preview","Adults: {adults} · Children: {children}":"interface.messages.guest_age_summary","Quantity: {claimed}/{needed} {type}":"interface.messages.quantity_claimed_needed_type","Mobile":"interface.messages.guest_mobile","Preferred guest contact method":"interface.messages.guest_contact_method","Copy household contact details":"interface.messages.copy_household_contacts","Review the copied details before saving. Existing guest values and household information are preserved.":"interface.messages.copy_contacts_review","Previous household contact details":"interface.messages.previous_household_contacts","No previous contact details.":"interface.messages.no_previous_contact_details","Missing contact":"interface.messages.missing_contact","Keep these details until you have reviewed and copied them to a guest.":"interface.messages.keep_previous_contacts","Primary household contact":"interface.messages.primary_household_contact","Choose a non-child guest from this household. Their saved contact details are used for new invitation drafts.":"interface.messages.primary_guest_help","Move guest up":"interface.messages.guest_move_up","Move guest down":"interface.messages.guest_move_down","Guest order saved":"interface.messages.guest_order_saved","Map & directions":"interface.messages.map_directions","Add person":"interface.messages.add_companion","Add to our household":"interface.messages.add_to_household","Add someone from your household before confirming your RSVP. They inherit your household’s session invitations.":"interface.messages.companion_help","Person added. Please review their attendance choices.":"interface.messages.guest_added","Preview only: added guests disappear when you reload. Nothing is saved.":"interface.messages.preview_add_guest","Please contact the organizer to add more people.":"interface.messages.companion_limit","Could not add this person. Check your invitation or contact the organizer.":"interface.messages.guest_add_error","Could not reserve the complete group. Availability has been refreshed.":"interface.messages.food_group_error","Partly assigned by the organizer":"interface.messages.food_group_partial","Contact the organizer to change this group.":"interface.messages.food_group_unavailable","Food Group saved.":"interface.messages.food_group_saved","Theme":"interface.messages.interface_theme","Date and time":"interface.messages.date_and_time","Date format":"interface.messages.date_format","Sample date":"interface.messages.sample_date","Example":"interface.messages.date_time_example","Time format":"interface.messages.time_format","Language default":"interface.messages.time_locale","12-hour (AM/PM)":"interface.messages.time_12","24-hour":"interface.messages.time_24","Food Groups":"interface.messages.food_groups","Add Food Group":"interface.messages.add_food_group","Selecting this group commits your household to one unit of every listed item.":"interface.messages.group_commitment","Included items":"interface.messages.group_items","Choose at least two items. Resolve existing commitments before grouping.":"interface.messages.group_choose","Select group":"interface.messages.group_pick","Remove group selection":"interface.messages.group_remove","Ungroup items":"interface.messages.group_delete","Ungroup these items? No food item will be deleted.":"interface.messages.group_delete_confirm","Pick an item you would like to bring. Selected items are reserved for your household.":"interface.messages.food_selection_help","Food coordination":"interface.messages.food_coordination","Guest food step":"interface.messages.food_stage","Collect interest":"interface.messages.food_stage_interest","Choose food":"interface.messages.food_stage_selection","Open food choices":"interface.messages.food_stage_open","Your RSVP":"interface.messages.your_rsvp","Choose food to bring":"interface.messages.choose_food_to_bring","Confirm food choices":"interface.messages.confirm_food_choices","You’re bringing":"interface.messages.you_are_bringing","Keep the detailed list hidden while planning. Opening it does not publish the event. Hiding it again preserves all commitments.":"interface.messages.food_stage_help","Open the detailed food list for eligible households? This does not publish the event.":"interface.messages.food_stage_confirm","Guest food step saved.":"interface.messages.food_stage_saved","Can you bring food?":"interface.messages.food_interest_question","Confirm food answer":"interface.messages.food_interest_confirm","Let us know whether your household can bring food. We will send the invitation link again when the detailed list is ready.":"interface.messages.food_interest_help","I can bring food":"interface.messages.food_interest_yes","I can’t bring food":"interface.messages.food_interest_no","No one is attending, so food interest will be saved as No.":"interface.messages.food_interest_no_attendance","Contact the organizer to change these food selections.":"interface.messages.food_commitments_contact","Your food answer has been saved.":"interface.messages.food_interest_saved","Could not save your food answer. Your choice is still here; refresh or contact the organizer if you already have commitments.":"interface.messages.food_interest_failed","Not answered":"interface.messages.food_interest_pending","Household food answers":"interface.messages.food_interest_answers","Can bring food: {yes} · Cannot: {no} · Not answered: {pending}":"interface.messages.food_interest_totals","Features":"interface.messages.event_features","Disabled features are hidden. Existing data is kept.":"interface.messages.features_preserve_data","Food explanation":"interface.messages.food_explanation","Review food selections":"interface.messages.food_review","Check what your household will bring before confirming.":"interface.messages.food_review_help","Your food selections changed. Please review them again.":"interface.messages.food_review_changed","Time: {start} to {end}":"interface.messages.venue_time_range","Time: {time}":"interface.messages.venue_time","Guest appearance":"interface.messages.guest_appearance","Show light/dark toggle on the guest page":"interface.messages.guest_theme_toggle","Guest default appearance":"interface.messages.guest_theme_default","Guests can change the default when the toggle is shown. Hiding it enforces the default. Your administrator appearance stays personal.":"interface.messages.guest_theme_help","We’ll share more information about the food once we’ve received everyone’s replies.":"interface.messages.food_followup","Print":"interface.messages.print","Top-level groups":"interface.messages.top_level_groups","Relational groups":"interface.messages.relation_groups","Add relational group":"interface.messages.add_relation_group","Move households and remove empty relational groups before deleting this group. Keep at least one top-level group.":"interface.messages.group_not_empty","Edit group":"interface.messages.edit_group","Delete group":"interface.messages.delete_group","Shared group":"interface.messages.shared_group","Guest invitation":"interface.messages.invitation_custom_guest_invitation","Customize the invitation without publishing the event.":"interface.messages.invitation_custom_customize_the_invitation_without_publishing_the_event","Background photo":"interface.messages.invitation_custom_background_photo","Choose JPEG":"interface.messages.invitation_custom_choose_jpeg","Replace JPEG":"interface.messages.invitation_custom_replace_jpeg","Remove photo":"interface.messages.invitation_custom_remove_photo","Restore photo":"interface.messages.invitation_custom_restore_photo","Stored privately with the event. No public image link.":"interface.messages.invitation_custom_stored_privately_with_the_event_no_public_image_link","JPEG up to 1.4 MB. Images are resized to 2400 px and metadata is removed before saving.":"interface.messages.invitation_custom_jpeg_up_to_1_4_mb_images_are_resized_to_2400_px_and_metadata_is_removed_before_saving","Crop photo":"interface.messages.invitation_custom_crop_photo","Left":"interface.messages.invitation_custom_left","Top":"interface.messages.invitation_custom_top","Bottom":"interface.messages.invitation_custom_bottom","Center":"interface.messages.invitation_custom_center","Width":"interface.messages.invitation_custom_width","Height":"interface.messages.invitation_custom_height","Photo position":"interface.messages.invitation_custom_photo_position","Darken photo":"interface.messages.invitation_custom_darken_photo","Colors & boxes":"interface.messages.invitation_custom_colors_boxes","Boxes / page":"interface.messages.invitation_custom_boxes_page","Text":"interface.messages.invitation_custom_text","Buttons":"interface.messages.invitation_custom_buttons","Box opacity":"interface.messages.invitation_custom_box_opacity","Live preview":"interface.messages.invitation_custom_live_preview","Wide":"interface.messages.invitation_custom_wide","Reset appearance":"interface.messages.invitation_custom_reset_appearance","Current private photo":"interface.messages.invitation_custom_current_private_photo","Visible crop":"interface.messages.invitation_custom_visible_crop","No background photo":"interface.messages.invitation_custom_no_background_photo","bytes":"interface.messages.invitation_custom_bytes","Preparing photo…":"interface.messages.invitation_custom_preparing_photo","Photo prepared. Save to keep it privately.":"interface.messages.invitation_custom_photo_prepared_save_to_keep_it_privately","Guest appearance saved.":"interface.messages.invitation_custom_guest_appearance_saved","Choose a JPEG under 1.4 MB.":"interface.messages.invitation_custom_choose_a_jpeg_under_1_4_mb","Invalid JPEG image.":"interface.messages.invitation_custom_invalid_jpeg_image","JPEG dimensions are too large or invalid.":"interface.messages.invitation_custom_jpeg_dimensions_are_too_large_or_invalid","Invalid photo crop.":"interface.messages.invitation_custom_invalid_photo_crop","Could not prepare this photo.":"interface.messages.invitation_custom_could_not_prepare_this_photo","All groups":"interface.messages.invitation_custom_all_groups","All languages":"interface.messages.invitation_custom_all_languages","All channels":"interface.messages.invitation_custom_all_channels","Not sent":"interface.messages.invitation_custom_not_sent","Needs draft":"interface.messages.invitation_custom_needs_draft","No households need a draft.":"interface.messages.invitation_custom_no_households_need_a_draft","Current invitation":"interface.messages.invitation_custom_current_invitation","Delivery history":"interface.messages.invitation_custom_delivery_history","Inactive households":"interface.messages.invitation_custom_inactive_households","Marked sent":"interface.messages.invitation_custom_marked_sent","Awaiting reply":"interface.messages.invitation_custom_awaiting_reply","Replied":"interface.messages.invitation_custom_replied","Partly answered":"interface.messages.invitation_custom_partly_answered","No reply":"interface.messages.invitation_custom_no_reply","Never sent":"interface.messages.invitation_custom_never_sent","Last sent":"interface.messages.invitation_custom_last_sent","Recipient / channel":"interface.messages.invitation_custom_recipient_channel","Actions":"interface.messages.invitation_custom_actions","Prepare":"interface.messages.invitation_custom_prepare","Review":"interface.messages.invitation_custom_review","Follow up":"interface.messages.invitation_custom_follow_up","{answered} / {total} responses":"interface.messages.invitation_custom_answered_total_responses","No households match these filters.":"interface.messages.invitation_custom_no_households_match_these_filters","Send · Preview · Follow up":"interface.messages.invitation_custom_send_preview_follow_up","Search households or contacts":"interface.messages.invitation_custom_search_households_or_contacts","Household name or recipient":"interface.messages.invitation_custom_household_name_or_recipient","Channel":"interface.messages.invitation_custom_channel","Group by top-level / relational group":"interface.messages.invitation_custom_group_by_top_level_relational_group","Prepare drafts now. Marking ready and sending become available after publication.":"interface.messages.invitation_custom_prepare_drafts_now_marking_ready_and_sending_become_available_after_publication","Replace the invitation link placeholder before marking ready.":"interface.messages.invitation_custom_replace_the_invitation_link_placeholder_before_marking_ready","Use the guest customization editor.":"interface.messages.invitation_custom_use_the_guest_customization_editor","We look forward to celebrating our day with you.":"interface.messages.invitation_custom_we_look_forward_to_celebrating_our_day_with_you","Event messages":"interface.messages.event_messages","Status messages":"interface.messages.status_messages_title","Choose which temporary messages appear. Saved logs, form errors and confirmation lists are unchanged.":"interface.messages.status_messages_help","All messages":"interface.messages.status_messages_all","Errors only":"interface.messages.status_messages_errors_only","Information":"interface.messages.status_messages_information","Success":"interface.messages.status_messages_success","Warnings":"interface.messages.status_messages_warnings","Errors":"interface.messages.status_messages_errors","Status message preferences saved.":"interface.messages.status_messages_saved","Hide messages after 5 seconds":"interface.messages.status_messages_auto_dismiss","Food":"food.messages.food","Event is unpublished: guest-facing event details and food remain hidden until you publish.":"food.messages.event_is_unpublished_guest_facing_event_details_and_food_remain_h","Food access":"food.messages.food_access","Correct food answer":"food.messages.correct_food_answer","Reason for food correction":"food.messages.reason_for_food_correction","Remove the household’s food assignments before changing its answer to No.":"food.messages.remove_commitments_before_no","Allow food applies to the whole event for each household.":"food.messages.food_access_scope","Allowed":"food.messages.food_access_allowed","Blocked":"food.messages.food_access_blocked","Search households":"food.messages.food_access_search","No households match.":"food.messages.food_access_empty","Updated from Food access":"food.messages.food_access_update_reason","Food access was saved. Refresh to see updated data.":"food.messages.food_access_saved_refresh_failed","Manage food access":"food.messages.manage_food_access","Households with at least one guest invited to this session.":"food.messages.food_access_session_help","No households are invited to this session.":"food.messages.food_access_no_session_households","Save or cancel your invitation changes before managing food access.":"food.messages.food_access_finish_session_edits","Food items":"food.messages.food_items","Add food item":"food.messages.add_food_item","Allow this household to contribute food":"food.messages.allow_this_household_to_contribute_food","Reason for food-access change":"food.messages.reason_for_food_access_change","Save food access":"food.messages.save_food_access","Disabling access is blocked while food commitments or a confirmed selection exist. Existing selections are never removed by this control.":"food.messages.disabling_access_is_blocked_while_food_commitments_or_a_confirmed","Food categories & items":"food.messages.food_categories_items","Food or category":"food.messages.food_or_category","Add food category":"food.messages.add_food_category","Rename food category":"food.messages.rename_food_category","Move food item up":"food.messages.move_food_item_up","Move food item down":"food.messages.move_food_item_down","Edit food item":"food.messages.edit_food_item","Save food item":"food.messages.save_food_item","Archive food item (preserve existing claims)":"food.messages.archive_food_item_preserve_existing_claims","No matching food items.":"food.messages.no_matching_food_items","Food category added.":"food.messages.food_category_added","Food category updated.":"food.messages.food_category_updated","Food item added.":"food.messages.food_item_added","Food item updated.":"food.messages.food_item_updated","Food item archived.":"food.messages.food_item_archived","Food order saved.":"food.messages.food_order_saved","Category renamed and linked food items updated.":"food.messages.category_renamed_and_linked_food_items_updated","View mode · Manage invitations, food and event details":"food.messages.view_mode_manage_invitations_food_and_event_details","Publish this event now? Invite-code holders may access guest RSVP and food details. Proceed only after security and guest-flow testing.":"food.messages.publish_this_event_now_invite_code_holders_may_access_guest_rsvp_","FOOD COORDINATION":"food.messages.food_coordination","Confirm food selections? This will lock further edits.":"food.messages.confirm_food_selections_this_will_lock_further_edits","Food item":"food.messages.food_item","Thank you! Your food selection is confirmed.":"food.messages.thank_you_your_food_selection_is_confirmed","Food selection saved.":"food.messages.food_selection_saved","{state} · {count} food commitments{confirmed}":"food.messages.state_count_food_commitments_confirmed","Add translations for interface phrases, event introductions, venue welcome messages, sessions and food. Missing text uses the fallback language.":"food.messages.add_translations_for_interface_phrases_event_introductions_venue_","Recipe":"food.messages.recipe","Previous recipe group":"food.messages.previous_recipe_group","Allow pop-ups to save the recipe as PDF.":"food.messages.allow_pop_ups_to_save_the_recipe_as_pdf","Add food item type":"food.messages.add_food_item_type","New food unit":"food.messages.new_food_item_type","Food unit must be at most 60 characters.":"food.messages.food_item_type_must_be_at_most_60_characters","Type translations are shared by food items with the same type.":"food.messages.type_translations_are_shared_by_food_items_with_the_same_type","No matching food units.":"food.messages.no_matching_food_types","Manage food":"food.messages.manage_food","Venue food":"food.messages.venue_food","No food items to manage.":"food.messages.no_food_items_to_manage","Add food":"food.messages.add_food","Adding unrestricted food here makes it available at this venue only. Items already assigned to other venues keep those assignments.":"food.messages.adding_unrestricted_food_here_makes_it_available_at_this_venue_on","Food Units":"food.messages.food_types","Food categories":"food.messages.food_categories","Allow food":"food.messages.allow_food","Remove the food selection for {household}?":"food.messages.remove_the_food_selection_for_household","Add recipe":"food.messages.add_recipe","Recipe name":"food.messages.recipe_name","Existing food items":"food.messages.existing_food_items","Create food item in recipe":"food.messages.create_food_item_in_recipe","Save recipe":"food.messages.save_recipe","Edit recipe":"food.messages.edit_recipe","Existing items keep their selections. Recipe items use the recipe category.":"food.messages.existing_items_keep_their_selections_recipe_items_use_the_recipe_","Move recipe to category":"food.messages.move_recipe_to_category","No recipe has been added yet.":"food.messages.no_recipe_yet","Batches":"types.units.batch_s","Pieces":"types.units.piece_s","Trays":"types.units.tray_s","Packets":"types.units.packet_s","kg":"types.units.kg","Grams":"types.units.grams","Selecting a group commits the household to one unit of every included item.":"interface.messages.admin_group_commitment","Share invitation":"interface.messages.share_invitation","Choose the displayed recipient in your app. Sharing does not mark this invitation as sent. Return here to record it and note the app you used.":"interface.messages.share_invitation_help","System sharing is unavailable here. Use Copy message or open a device app.":"interface.messages.share_unavailable","Share handoff completed":"interface.messages.share_handoff_completed","Share handoff completed, but logging failed. Retry logging without sharing again. Sent still requires manual confirmation.":"interface.messages.share_logging_failed","Retry logging":"interface.messages.retry_share_logging","Personal preferences for your account, across devices.":"interface.messages.personal_account_preferences","Your preference could not be saved. Please try again.":"interface.messages.personal_preference_failed","Publication":"interface.messages.publication","RSVP comment (optional)":"interface.messages.rsvp_comment_label","Go to Food coordination":"interface.messages.go_to_food_coordination","Go to comment and review":"interface.messages.go_to_response_actions","RSVP comment":"interface.messages.rsvp_comment","Dietary requirements or anything else we should know.":"interface.messages.rsvp_comment_help","Needed: {needed} · Still available: {available} · {unit}":"interface.messages.food_availability","Select between 1 and {max}.":"interface.messages.food_quantity_range","Parent category":"interface.messages.food_parent_category","Add sub-category":"interface.messages.food_add_subcategory","Move sub-categories before deleting this category.":"interface.messages.food_move_subcategories","RSVP comment must be at most 2000 characters":"interface.messages.rsvp_comment_limit","Food category hierarchy must have valid parents, no cycles and at most 8 levels":"interface.messages.food_category_tree_invalid","Category changed; reload before saving":"interface.messages.food_category_changed","Show timestamps":"interface.messages.status_messages_show_timestamp","Export mode":"interface.messages.backup_export_mode","Include sections":"interface.messages.backup_include_sections","Include activity logs":"interface.messages.backup_include_logs","Event settings and languages are always included. In Backup mode, households and food include each other and venues to preserve replies and commitments.":"interface.messages.backup_sections_help","Activity logs can contain personal details. Replies, food commitments and Sent records are kept in Backup mode even when logs are excluded. Planning templates omit logs and reset invitation codes, replies and commitments.":"interface.messages.backup_logs_help","Choose valid backup mode, sections and activity log options.":"interface.messages.backup_invalid_options","Invalid backup selection manifest":"interface.messages.backup_invalid_manifest","Invalid backup selection dependencies":"interface.messages.backup_invalid_dependencies","A planning template cannot restore cleared replies or commitments.":"interface.messages.backup_template_no_replies","Selected sections are not available in this file.":"interface.messages.backup_sections_unavailable","Activity logs are not available in this file.":"interface.messages.backup_logs_unavailable","Backup contains excluded administrator history":"interface.messages.backup_excluded_admin_history","Backup":"interface.messages.backup_preserve_mode","{count} sub-category":"interface.messages.food_count_subcategory","{count} sub-categories":"interface.messages.food_count_subcategories","Add item or sub-category":"interface.messages.food_add_choices","Planned backup":"interface.messages.backup_planned_export","Full restore":"interface.messages.backup_full_restore","Planned restore":"interface.messages.backup_planned_restore","Partial backup":"interface.messages.backup_partial_export","Partial restore":"interface.messages.backup_partial_restore","Event settings and languages are always included. Partial mode resets invitation codes, replies and commitments. Included logs remain read-only history.":"interface.messages.backup_partial_help","Activity logs can be included in Full or Partial mode. They may contain personal details; Partial restores retain them as read-only history.":"interface.messages.backup_independent_logs_help","Event settings and languages are always included. Partial mode resets invitation codes, replies and commitments, and excludes activity logs.":"interface.messages.backup_partial_excludes_logs","Activity logs are optional for Full backup and Full restore only. Full restore requires a Full backup file.":"interface.messages.backup_full_logs_only","Partial backups and restores cannot include activity logs.":"interface.messages.backup_partial_logs_forbidden","Full restore requires a Full backup file.":"interface.messages.backup_full_file_required","Checklist":"interface.messages.checklist","Quantity: {claimed}/{capacity}":"interface.messages.food_quantity_totals","Compress backup (.json.gz)":"interface.messages.backup_compress","JSON or gzip (.json.gz) backups. Compression does not encrypt the file.":"interface.messages.backup_compression_help","Compression is not supported in this browser. Use a JSON backup.":"interface.messages.backup_compression_unavailable","Decompression is not supported in this browser. Open a JSON backup.":"interface.messages.backup_decompression_unavailable","The compressed backup is damaged or incomplete.":"interface.messages.backup_gzip_damaged","Backup exceeds 20 MB when opened.":"interface.messages.backup_opened_too_large","Set RSVP_SITE_ORIGIN to {origin} and RSVP_SITE_URL to {siteUrl} in Supabase Edge Function secrets.":"interface.messages.setup_site_secrets","In Supabase Authentication, set Site URL to {siteUrl} and allow the administrator invitation redirect {redirectUrl}.":"interface.messages.setup_auth_urls","Connect to an existing Supabase installation. Preserve its invitations, guests and admin accounts.":"interface.messages.setup_existing_installation","Choose Local or Cloud, install the current schema, then create the first administrator.":"interface.messages.setup_new_target_intro","Where will the database run?":"interface.messages.setup_target_question","Local":"interface.messages.setup_target_local","Cloud":"interface.messages.setup_target_cloud","Supabase running on your computer or VM.":"interface.messages.setup_local_description","A project hosted by Supabase.":"interface.messages.setup_cloud_description","Choose Local or Cloud before continuing.":"interface.messages.setup_choose_target","Create a cloud Supabase project":"interface.messages.setup_create_cloud","Open its SQL Editor and run the complete downloaded installer once on the empty application schema.":"interface.messages.setup_cloud_install","Start your local Supabase stack. If the CLI already installed the current baseline, skip the SQL installation.":"interface.messages.setup_start_local","Open local Supabase Studio":"interface.messages.setup_open_local_studio","If the application schema is empty, open SQL Editor and run the complete downloaded installer once.":"interface.messages.setup_empty_schema_install","Use the API URL and public browser key printed by supabase status.":"interface.messages.setup_local_credentials","Never run the fresh installer over an installed event. This wizard does not execute SQL or reset a database.":"interface.messages.setup_fresh_install_guard","Local Supabase setup guide":"interface.messages.setup_local_guide","For GitHub Actions, set the repository variables RSVP_SUPABASE_URL and RSVP_PUBLISHABLE_KEY, then rerun the website deployment. For direct static hosting, download config.js and install it as js/config.js. Browser-only setup applies only to this browser.":"interface.messages.setup_configuration_delivery","Before testing the website, complete the server configuration below. Local installations use the local setup guide; cloud installations use the Studio guide.":"interface.messages.setup_server_configuration","Deploy guest-gateway and admin-invitations from the same release, with platform Verify JWT OFF.":"interface.messages.setup_cloud_functions","Run both Edge Functions in your local stack with the site environment settings. Keep application validation enabled.":"interface.messages.setup_local_functions","Enable Data API: ON":"interface.messages.setup_cloud_api_on","Required for the website and Edge Function database calls.":"interface.messages.setup_cloud_api_reason","Automatically expose new tables: OFF":"interface.messages.setup_cloud_exposure_off","The installer grants only the access this application needs.":"interface.messages.setup_cloud_exposure_reason","Enable automatic RLS: ON":"interface.messages.setup_cloud_rls_on","Keep this protection enabled. The installer also enables RLS and supplies the application policies.":"interface.messages.setup_cloud_rls_reason","Keep public in the Data API exposed schemas. Do not expose app_private.":"interface.messages.setup_cloud_schemas","In the cloud project’s Security options, choose:":"interface.messages.setup_cloud_options_intro","Before Test connection":"interface.messages.setup_before_connection","Complete these server steps first. The connection test checks the database and guest-gateway; it does not install or configure them.":"interface.messages.setup_prerequisites_help","GitHub Pages: the wizard configures this browser for testing. In step 4, save the public connection values as Actions variables and redeploy to configure the site for everyone.":"interface.messages.setup_hosting_order","GitHub Pages — selected-release workflow":"interface.messages.setup_pages_workflow","In the website repository, open Settings → Secrets and variables → Actions → Variables. Add repository variables, not secrets.":"interface.messages.setup_pages_variables","Set RSVP_SUPABASE_URL to the Project URL used in step 2 and RSVP_PUBLISHABLE_KEY to its public browser key. Enter values without JavaScript quotes.":"interface.messages.setup_pages_values","Open Actions → Deploy RSVP → Run workflow, select the installed release and run it. Wait for the deployment to succeed.":"interface.messages.setup_pages_redeploy","Open the website in a private browser window to verify sign-in and Guest preview with the deployed configuration.":"interface.messages.setup_pages_verify","The workflow generates js/config.js. Uploading a downloaded config.js to the repository does not configure the Pages artifact. No configuration file upload is needed for this workflow.":"interface.messages.setup_pages_generated_config","Direct static hosting":"interface.messages.setup_direct_hosting","Download config.js and upload it as js/config.js in the website installation directory. Browser-only setup configures this browser, not other visitors.":"interface.messages.setup_direct_config","In the private local function environment file, set RSVP_SITE_ORIGIN to {origin} and RSVP_SITE_URL to {siteUrl}.":"interface.messages.setup_local_site_settings","Food Interest Reply":"interface.messages.food_interest_reply_title","Food interest":"interface.messages.food_interest_reporting","Unanswered":"interface.messages.food_interest_unanswered","Reply when no deadline is set":"interface.messages.food_interest_no_deadline_reply","Shown after a saved Yes in Collect interest. Use {rsvp_deadline:+5} for the RSVP deadline plus five calendar days in the event timezone. Blank text uses the fallback language, then English.":"interface.messages.food_interest_reply_help","Thank you! We’ll share more information about the food later.":"interface.messages.food_interest_reply_default","Invalid food interest reply":"interface.messages.food_interest_reply_invalid","Invalid food interest reply placeholder":"interface.messages.food_interest_reply_placeholder_invalid","Food interest reply changed; refresh before saving":"interface.messages.food_interest_reply_changed","Food explanation changed; refresh before saving":"interface.messages.food_explanation_changed","Invalid food explanation":"interface.messages.food_explanation_invalid","Available placeholders":"interface.messages.available_placeholders","Insert":"interface.messages.insert_placeholder","Insert a placeholder at the cursor.":"interface.messages.placeholder_cursor_hint","RSVP deadline date":"interface.messages.rsvp_deadline_date","Five days after the RSVP deadline":"interface.messages.deadline_plus_five","Two days before the RSVP deadline":"interface.messages.deadline_minus_two","Change the offset from −366 to +366 calendar days. Without a deadline, the no-deadline reply is used.":"interface.messages.deadline_offset_help","Discard unsaved translation changes?":"interface.messages.discard_translation_changes","Adults":"interface.messages.adults_count_label","Children":"interface.messages.children_count_label","Contributing households":"interface.messages.contributing_households","Attendance totals across sessions":"interface.messages.attendance_session_totals","Encrypt backup":"interface.messages.backup_encrypt","Backup password":"interface.messages.backup_password","Confirm backup password":"interface.messages.backup_password_confirm","Keep this password safe. An encrypted backup cannot be recovered without it.":"interface.messages.backup_password_recovery_warning","Encryption requires HTTPS, Web Crypto and Web Workers. Unencrypted backups remain available.":"interface.messages.backup_crypto_unavailable","Enter a backup password.":"interface.messages.backup_password_required","Backup passwords do not match.":"interface.messages.backup_password_mismatch","Backup password exceeds 1024 UTF-8 bytes.":"interface.messages.backup_password_limit","Another backup encryption operation is running.":"interface.messages.backup_crypto_busy","Backup key derivation could not complete. Try again on a device with more available memory.":"interface.messages.backup_kdf_failed","Unsupported or damaged encrypted backup.":"interface.messages.backup_encrypted_invalid","Unsupported backup encryption parameters.":"interface.messages.backup_kdf_parameters_invalid","Incorrect password or damaged backup.":"interface.messages.backup_auth_failed","Open encrypted backup":"interface.messages.backup_encrypted_open","Encrypted backup":"interface.messages.backup_encrypted_title","Enter this file’s backup password. It is not your administrator password.":"interface.messages.backup_file_password_hint","Opening encrypted backup cancelled.":"interface.messages.backup_encrypted_cancelled","Automatic setup":"interface.messages.setup_auto_automatic_setup_eef40","Connect your cloud Supabase project. The temporary local companion handles privileged setup and forgets its credentials when finished.":"interface.messages.setup_auto_connect_your_cloud_supabase_project_the_temporary_local_companion_6ec9c","Start the trusted setup companion":"interface.messages.setup_auto_start_the_trusted_setup_companion_d20c9","Run this command from your downloaded release on your own computer, then open the local address it prints.":"interface.messages.setup_auto_run_this_command_from_your_downloaded_release_on_your_own_compute_8f2c4","For Local Supabase or manual installation, use the existing setup guide.":"interface.messages.setup_auto_for_local_supabase_or_manual_installation_use_the_existing_setup__238bd","Manual setup":"interface.messages.setup_auto_manual_setup_28315","Database":"interface.messages.setup_auto_database_fa7fe","Secrets":"interface.messages.setup_auto_secrets_d8707","Edge Functions":"interface.messages.setup_auto_edge_functions_127c1","Configuration":"interface.messages.setup_auto_configuration_b332c","Verification":"interface.messages.setup_auto_verification_7140f","Credentials are sent only to this local companion and Supabase. They are not saved in browser storage or project files.":"interface.messages.setup_auto_credentials_are_sent_only_to_this_local_companion_and_supabase_th_32033","Secret or service_role key":"interface.messages.setup_auto_secret_or_service_role_key_54cd5","Project reference ID":"interface.messages.setup_auto_project_reference_id_3d139","Supabase Management API access token":"interface.messages.setup_auto_supabase_management_api_access_token_fe951","Website base URL":"interface.messages.setup_auto_website_base_url_32c44","Use a dedicated project and a token with project, database, Auth configuration, Edge Function and secret read/write permissions.":"interface.messages.setup_auto_use_a_dedicated_project_and_a_token_with_project_database_auth_co_c4899","Validate connection":"interface.messages.setup_auto_validate_connection_8ee4a","Initialize database":"interface.messages.setup_auto_initialize_database_a879f","Install the current schema, or add missing objects in a compatible partial installation. Existing rows are kept. Incompatible schemas and initialized applications are not overwritten.":"interface.messages.setup_auto_install_the_current_schema_or_add_missing_objects_in_a_compatible_750e2","Create first administrator":"interface.messages.setup_auto_create_first_administrator_dbf56","The account is created in Supabase Authentication and confirmed directly. An existing account requires its current password.":"interface.messages.setup_auto_the_account_is_created_in_supabase_authentication_and_confirmed_d_a768b","Create and verify administrator":"interface.messages.setup_auto_create_and_verify_administrator_91c60","Configure Edge Function secrets":"interface.messages.setup_auto_configure_edge_function_secrets_39cf1","Configure RSVP_SITE_ORIGIN and RSVP_SITE_URL for the website address. Supabase provides its platform credentials automatically. No third-party secret is required by the current application.":"interface.messages.setup_auto_configure_rsvp_site_origin_and_rsvp_site_url_for_the_website_addr_472ac","Add optional secret":"interface.messages.setup_auto_add_optional_secret_bc76c","Configure secrets":"interface.messages.setup_auto_configure_secrets_cb4f0","Deploy Edge Functions":"interface.messages.setup_auto_deploy_edge_functions_d5f86","Deploy and verify guest-gateway and admin-invitations from this release. Other functions are left alone. Existing conflicting JWT settings require review instead of being silently changed.":"interface.messages.setup_auto_deploy_and_verify_guest_gateway_and_admin_invitations_from_this_r_c2cd9","Application configuration":"interface.messages.setup_auto_application_configuration_923dc","Configure the website URL, administrator invitation redirect and Data API schemas. Keep the event unpublished and retain existing settings.":"interface.messages.setup_auto_configure_the_website_url_administrator_invitation_redirect_and_d_c958a","Configure application":"interface.messages.setup_auto_configure_application_c1a62","Verify installation":"interface.messages.setup_auto_verify_installation_a598e","Check schema, administrator permissions, secrets, function configuration and protected runtime responses before marking setup complete.":"interface.messages.setup_auto_check_schema_administrator_permissions_secrets_function_configura_92d32","Verify and finish setup":"interface.messages.setup_auto_verify_and_finish_setup_699c3","Setup complete":"interface.messages.setup_auto_setup_complete_aadaf","The application is initialized. The event remains unpublished.":"interface.messages.setup_auto_the_application_is_initialized_the_event_remains_unpublished_2382c","Download the public browser configuration for your hosting installation. Only the project URL and public key are included. For GitHub Pages, set the existing Actions connection variables and redeploy.":"interface.messages.setup_auto_download_the_public_browser_configuration_for_your_hosting_instal_31b8e","Download public configuration":"interface.messages.setup_auto_download_public_configuration_6d95f","Continue to administrator login":"interface.messages.setup_auto_continue_to_administrator_login_c12e3","Continuing configures this browser for sign-in. Publish the public configuration to configure the website for other devices.":"interface.messages.setup_auto_continuing_configures_this_browser_for_sign_in_publish_the_public_70560","Disconnect and forget credentials":"interface.messages.setup_auto_disconnect_and_forget_credentials_9a363","Setup could not complete this step. Retry after checking the project connection and permissions.":"interface.messages.setup_auto_setup_could_not_complete_this_step_retry_after_checking_the_proje_d1b01","Step completed.":"interface.messages.setup_auto_step_completed_8c6f7","Secret name":"interface.messages.setup_auto_secret_name_5cdf5","Secret value":"interface.messages.setup_auto_secret_value_6ef47","Automatic cloud setup with the trusted local companion":"interface.messages.setup_auto_automatic_cloud_setup_with_the_trusted_local_companion_c569e","Invalid public connection configuration.":"interface.messages.setup_auto_invalid_public_connection_configuration_460d6","Existing installation detected. No project settings were changed.":"interface.messages.setup_auto_existing_installation_detected_no_project_settings_were_changed_2c011","Setup steps":"interface.messages.setup_auto_setup_steps_1eba9","Working…":"interface.messages.setup_auto_working_5474e","Remove":"interface.messages.setup_auto_remove_c3812","Invitation picture":"interface.messages.invitation_picture","Remove picture":"interface.messages.remove_invitation_picture","Optional JPEG under 1.4 MB. Stored privately and copied into new delivery drafts. Existing drafts keep their picture.":"interface.messages.invitation_picture_help","Some apps accept only the picture or the text. If either is missing, use Share picture and Copy message, then paste the message in the app. Choose the recipient and check the invitation link before sending.":"interface.messages.invitation_picture_share_help","Share picture and text":"interface.messages.share_picture_and_text","Share picture":"interface.messages.share_picture","Invalid invitation picture.":"interface.messages.invalid_invitation_picture","Manual / Messenger":"interface.messages.manual_messenger_template","Test sharing":"interface.messages.test_invitation_sharing","Uses example names and a non-working example invitation link. No household code or delivery record is created. Choose yourself as the recipient.":"interface.messages.test_invitation_sharing_help","Test share completed. Check the picture, text and example link in your app.":"interface.messages.test_invitation_sharing_complete","Example event":"interface.messages.sample_invitation_event","Uses example names and the landing-page preview link. No household code or delivery record is created. Choose yourself as the recipient.":"interface.messages.test_invitation_preview_help","Test share completed. Check the picture, text and preview link in your app.":"interface.messages.test_invitation_preview_complete","Placeholders":"interface.messages.album_placeholders","Search placeholders":"interface.messages.album_search_placeholders","Use the {…} button beside an editor to insert a supported placeholder.":"interface.messages.album_use_the_button_beside_an_editor_to_insert_a_supported_placeholder","Invitation templates and delivery drafts":"interface.messages.album_invitation_templates_and_delivery_drafts","Invitation templates and Food Interest Reply":"interface.messages.album_invitation_templates_and_food_interest_reply","Set an RSVP deadline before sharing an invitation with deadline placeholders.":"interface.messages.album_set_an_rsvp_deadline_before_sharing_an_invitation_with_deadline_placeholders","Other wording fields keep the placeholders of their original phrase.":"interface.messages.album_other_wording_fields_keep_the_placeholders_of_their_original_phrase","Picture album":"interface.messages.album_picture_album","Choose from album":"interface.messages.album_choose_from_album","Add pictures to the album first.":"interface.messages.album_add_pictures_to_the_album_first","No picture":"interface.messages.album_no_picture","Shared across template languages and channels.":"interface.messages.album_shared_across_template_languages_and_channels","Remove this album picture? Saved templates and messages keep their pictures.":"interface.messages.album_remove_this_album_picture_saved_templates_and_messages_keep_their_pictures","Picture name":"interface.messages.album_picture_name","Add picture":"interface.messages.album_add_picture","Guest titles":"interface.messages.album_guest_titles","Show titles":"interface.messages.album_show_titles","Hide titles":"interface.messages.album_hide_titles","Choose whether titles appear before guest names in each language. Titles are always hidden on small screens.":"interface.messages.album_choose_whether_titles_appear_before_guest_names_in_each_language_titles_are_always_hidden_on_small_s","Use the invitation preferences editor.":"interface.messages.album_use_the_invitation_preferences_editor","Invalid guest title visibility":"interface.messages.album_invalid_guest_title_visibility","The picture album can contain up to 12 pictures.":"interface.messages.album_the_picture_album_can_contain_up_to_12_pictures","Invalid album picture":"interface.messages.album_invalid_album_picture","Guest titles changed; refresh before saving":"interface.messages.album_guest_titles_changed_refresh_before_saving","Picture album changed; refresh before saving":"interface.messages.album_picture_album_changed_refresh_before_saving","Album picture not found":"interface.messages.album_album_picture_not_found","Individual guest exceptions":"interface.messages.individual_guest_exceptions","Session invitations changed; refresh before saving":"interface.messages.session_invitations_changed_refresh","Create from template":"interface.messages.create_from_template","Customize this delivery":"interface.messages.customize_this_delivery","Review delivery":"interface.messages.review_delivery","Changes apply to this delivery only; the saved template stays unchanged.":"interface.messages.delivery_customization_help","Save draft":"interface.messages.save_draft","Mark ready":"interface.messages.mark_ready","No drafts":"interface.messages.invites_no_drafts","Seen":"interface.messages.invites_seen","Seen ({count})":"interface.messages.invites_seen_count","Replied ({attending}/{total})":"interface.messages.invites_replied_attendance","F: Y":"interface.messages.invites_food_yes_short","F: N":"interface.messages.invites_food_no_short","Food: {answer}":"interface.messages.invites_food_answer","Show Text button":"interface.messages.invites_show_text_button","Not seen yet":"interface.messages.invites_unseen","{sent} sent · {seen} seen · {unseen} not seen yet":"interface.messages.invites_seen_summary","Waiting Reply":"interface.messages.invites_waiting_reply","Make draft(s)":"interface.messages.invites_make_drafts","Make invitation(s)":"interface.messages.invites_make_invitations","Mark sent":"interface.messages.invites_mark_sent","Delivery logs":"interface.messages.invites_delivery_logs","Current invitation(s)":"interface.messages.invites_current_invitations","No ready or sent invitations":"interface.messages.invites_no_ready_or_sent","Narrow screens (below 1024 px)":"interface.messages.invites_narrow_screens","Wide screens (1024 px and wider)":"interface.messages.invites_wide_screens","Make draft":"interface.messages.bulk_invites_make_draft","Change to Draft":"interface.messages.invites_change_to_draft","{count} invitation marked ready.":"interface.messages.bulk_invites_one_marked_ready","{count} invitations marked ready.":"interface.messages.bulk_invites_many_marked_ready","{count} invitation changed to draft.":"interface.messages.bulk_invites_one_changed_to_draft","{count} invitations changed to draft.":"interface.messages.bulk_invites_many_changed_to_draft","Invitation text copied.":"interface.messages.invites_text_copied","Created":"interface.messages.record_created","Not recorded":"interface.messages.record_not_recorded","Venue context":"interface.messages.inline_venue_context_2cbc1","No specific venue":"interface.messages.inline_no_specific_venue_3d5ad","Session context":"interface.messages.inline_session_context_93a2a","No specific session":"interface.messages.inline_no_specific_session_5d4c1","Fill the missing placeholder values or choose a venue/session before sharing.":"interface.messages.inline_fill_the_missing_placeholder_values_or_choose_a_venue_session_before_sharing_d98fb","Placeholder context":"interface.messages.inline_placeholder_context_881c2","Safety backup downloaded. Store it privately before replacing event data.":"interface.messages.inline_safety_backup_downloaded_store_it_privately_before_replacing_event_data_df5dc","Save and continue":"interface.messages.inline_save_and_continue_6880d","Discard and continue":"interface.messages.inline_discard_and_continue_43c9d","Stay here":"interface.messages.inline_stay_here_ef8d6","Confirm":"interface.messages.inline_confirm_eebdd","Restore destination":"interface.messages.inline_restore_destination_ba8cb","Clean database":"interface.messages.inline_clean_database_f4582","Replace event data":"interface.messages.inline_replace_event_data_bbf47","Restore backup":"interface.messages.inline_restore_backup_6da1c","Download safety backup":"interface.messages.inline_download_safety_backup_61374","Event time":"interface.messages.inline_event_time_1d7fc","Organizer name":"interface.messages.inline_organizer_name_86fa1","Organizer email":"interface.messages.inline_organizer_email_8efe9","Organizer phone":"interface.messages.inline_organizer_phone_b7616","Food deadline":"interface.messages.inline_food_deadline_044bd","Replaces event records from a Full backup on this installation. Current accounts, access and configuration stay unchanged. The event remains unpublished.":"interface.messages.inline_replaces_event_records_from_a_full_backup_on_this_installation_current_accounts_access_and_39266","Event data replaced. Current access and configuration are preserved; the event is unpublished.":"interface.messages.inline_event_data_replaced_current_access_and_configuration_are_preserved_the_event_is_unpublishe_e0068","Replacement requires a backup from this installation":"interface.messages.inline_replacement_requires_a_backup_from_this_installation_231f3","Replacement requires a complete Full backup":"interface.messages.inline_replacement_requires_a_complete_full_backup_2b57e","Replacement destination must be unpublished":"interface.messages.inline_replacement_destination_must_be_unpublished_94933","Destination changed; validate the backup again":"interface.messages.inline_destination_changed_validate_the_backup_again_2e850","Download a fresh safety backup before replacement":"interface.messages.inline_download_a_fresh_safety_backup_before_replacement_9d224","Type REPLACE followed by the source event name":"interface.messages.inline_type_replace_followed_by_the_source_event_name_7db6f","Replace unresolved placeholders before marking ready":"interface.messages.inline_replace_unresolved_placeholders_before_marking_ready_0080b","Replace unresolved placeholders before sharing.":"interface.messages.inline_replace_unresolved_placeholders_before_sharing_859ba","The text contains an unsupported placeholder.":"interface.messages.inline_the_text_contains_an_unsupported_placeholder_64b39","Invalid placeholder text":"interface.messages.inline_invalid_placeholder_text_96c9e","Choose a session at the selected venue":"interface.messages.inline_choose_a_session_at_the_selected_venue_5776c","Partly replied":"interface.messages.inline_partly_replied_fdff9","All":"interface.messages.inline_all_a52ac","Copy":"interface.messages.inline_copy_e21f9","Copied":"interface.messages.inline_copied_8d525","Category order saved":"interface.messages.inline_category_order_saved_8ea88","Add item":"interface.messages.inline_add_item_d1a0b","Quantity":"interface.messages.inline_quantity_822ba","Choose…":"interface.messages.inline_choose_7ca41","Options":"interface.messages.inline_options_d0db8","I understand current event data will be replaced.":"interface.messages.inline_i_understand_current_event_data_will_be_replaced_909cc","Preserved":"interface.messages.inline_preserved_9d31b","Details will follow.":"interface.messages.inline_details_will_follow_ab9b6","View in Invites":"interface.messages.view_in_invites","Create":"interface.messages.create","Guests Interface":"interface.messages.guest_names_guests_interface","Household last name":"interface.messages.guest_names_household_last_name","Show repeated surname beside each guest":"interface.messages.guest_names_show_repeated_surname_beside_each_guest","Hide only when every active guest has the same non-empty surname as the household. Mixed surnames stay visible.":"interface.messages.guest_names_hide_only_when_every_active_guest_has_the_same_non_empty_surname_as_the_household_mixed_surnames_stay_visible","Guest name preferences changed; refresh before saving":"interface.messages.guest_names_guest_name_preferences_changed_refresh_before_saving","Invalid guest name preferences":"interface.messages.guest_names_invalid_guest_name_preferences","Household last name is too long":"interface.messages.guest_names_household_last_name_is_too_long","Button hover appearance":"interface.messages.queued_button_hover_appearance","Toolbar":"interface.messages.queued_toolbar","Pencil":"interface.messages.queued_pencil","Create button":"interface.messages.queued_create_button","Services":"interface.messages.queued_services","Choose at least one service":"interface.messages.queued_choose_at_least_one_service","Delete template?":"interface.messages.queued_delete_template","Add template":"interface.messages.queued_add_template","Choose template":"interface.messages.queued_choose_template","Shown fields":"interface.messages.queued_shown_fields","Display mode":"interface.messages.queued_display_mode","Landing page":"interface.messages.queued_landing_page","Invitation appearance":"interface.messages.queued_invitation_appearance","Choose whether titles appear before guest names in each language.":"interface.messages.queued_choose_whether_titles_appear_before_guest_names_in_each_language","Guest name placement":"interface.messages.queued_guest_name_placement","Above and centred":"interface.messages.queued_above_and_centred","Left inline":"interface.messages.queued_left_inline","Backup mode":"interface.messages.queued_backup_mode","File options":"interface.messages.queued_file_options","Compression":"interface.messages.queued_compression","Encryption":"interface.messages.queued_encryption","Full":"interface.messages.queued_full","Partial":"interface.messages.queued_partial","Wipe":"interface.messages.queued_wipe","Wipe and restore":"interface.messages.queued_wipe_and_restore","I understand application data will be replaced and other administrators disabled.":"interface.messages.queued_i_understand_application_data_will_be_replaced_and_other_administrators_disabled","Validate before restoring. Full and Partial restore require a clean destination. Wipe replaces application data from a Full backup, keeps your current administrator and destination configuration, and disables other administrators. The event remains unpublished.":"interface.messages.queued_validate_before_restoring_full_and_partial_restore_require_a_clean_destination_wipe_r","Wipe accepts Full backups from other installations. Your administrator and destination configuration are kept; other administrators are disabled. Historical actors without a verified matching account are mapped to you, with original identities retained in the restore audit.":"interface.messages.queued_wipe_accepts_full_backups_from_other_installations_your_administrator_and_destination","Replace event data requires a Full backup from this installation. Download a safety backup before replacing current event data.":"interface.messages.queued_replace_event_data_requires_a_full_backup_from_this_installation_download_a_safety_ba","Messenger":"interface.messages.layout_messenger","Subject":"interface.messages.layout_subject","Message":"interface.messages.layout_message","Picture":"interface.messages.layout_picture","Short Message":"interface.messages.layout_short_message","Choose at least one option":"interface.messages.layout_choose_at_least_one_option","Delete draft?":"interface.messages.layout_delete_draft","Choice 1":"interface.messages.layout_choice_1","Choice 2":"interface.messages.layout_choice_2","Choice 3":"interface.messages.layout_choice_3","Default":"interface.messages.layout_default","Shared across invitation templates and services.":"interface.messages.layout_shared_across_invitation_templates_and_services","Named templates can share services and include optional subject, message, short message and picture.":"interface.messages.layout_named_templates_can_share_services_and_include_optional_subject_message_short_message","Choose valid content options":"interface.messages.layout_choose_valid_content_options","Include a valid invitation link in the short message":"interface.messages.layout_include_a_valid_invitation_link_in_the_short_message","Only unsent drafts can be deleted":"interface.messages.layout_only_unsent_drafts_can_be_deleted","Application":"interface.messages.navigation_application","Events":"interface.messages.navigation_events","Check all release requirements before using Settings → Application → Publish event.":"interface.messages.check_all_release_requirements_before_using_settings_event_settin","Manage application settings and administrator access.":"interface.messages.manage_event_details_and_administrator_access","Photo":"interface.messages.compact_photo","Colours":"interface.messages.compact_colours","Titles":"interface.messages.compact_titles","Names":"interface.messages.compact_names","Private JPEG":"interface.messages.compact_private_jpeg","Surname once":"interface.messages.compact_surname_once","Surname repeated":"interface.messages.compact_surname_repeated","Toggle hidden":"interface.messages.compact_toggle_hidden","Toggle shown":"interface.messages.compact_toggle_shown","Details":"interface.messages.compact_details","Invites appearance":"interface.messages.review_invites_appearance","Unsupported placeholder in {field}: {placeholder}.":"interface.messages.review_unsupported_placeholder_in_field_placeholder","Replace {placeholder} with {replacement}":"interface.messages.review_replace_placeholder_with_replacement","Replacement changes this draft only. Save to keep it.":"interface.messages.review_replacement_changes_this_draft_only_save_to_keep_it","Placeholder categories":"interface.messages.review_placeholder_categories","No matching placeholders":"interface.messages.review_no_matching_placeholders","Event":"interface.messages.review_event","Guest access":"interface.messages.review_guest_access","Invited guests":"interface.messages.review_invited_guests","Private preview only":"interface.messages.review_private_preview_only","Website":"interface.messages.review_website","Online":"interface.messages.review_online","Available after publication":"interface.messages.review_available_after_publication","Published":"interface.messages.review_published","Unpublished":"interface.messages.review_unpublished","Publishing opens RSVP to invited guests.":"interface.messages.review_publishing_opens_rsvp_to_invited_guests","I have completed the release checks.":"interface.messages.review_i_have_completed_the_release_checks","Release guidance":"interface.messages.review_release_guidance","{count} completed check":"interface.messages.review_count_completed_check","{count} completed checks":"interface.messages.review_count_completed_checks","All checks completed":"interface.messages.review_all_checks_completed","Forgot password?":"interface.messages.admin_setup_forgot_password","Reset your password":"interface.messages.admin_setup_reset_your_password","Enter your administrator email to request a reset link.":"interface.messages.admin_setup_enter_your_administrator_email_to_request_a_reset_link","Send reset link":"interface.messages.admin_setup_send_reset_link","Back to sign-in":"interface.messages.admin_setup_back_to_sign_in","Set a new password":"interface.messages.admin_setup_set_a_new_password","Choose a new password for your administrator account.":"interface.messages.admin_setup_choose_a_new_password_for_your_administrator_account","Save new password":"interface.messages.admin_setup_save_new_password","Request a new reset link":"interface.messages.admin_setup_request_a_new_reset_link","This password reset link is invalid, expired or already used. Request a new link.":"interface.messages.admin_setup_this_password_reset_link_is_invalid_expired_or_already_used_request_a_new_link","Checking your password reset link…":"interface.messages.admin_setup_checking_your_password_reset_link","If an account matches this email, you will receive a password reset link.":"interface.messages.admin_setup_if_an_account_matches_this_email_you_will_receive_a_password_reset_link","Could not request a reset link. Check the connection and try again.":"interface.messages.admin_setup_could_not_request_a_reset_link_check_the_connection_and_try_again","Saving new password…":"interface.messages.admin_setup_saving_new_password","Could not save the new password. Check the connection and password requirements, then try again.":"interface.messages.admin_setup_could_not_save_the_new_password_check_the_connection_and_password_requirements_then_try_again","Password updated. Sign in with your new password.":"interface.messages.admin_setup_password_updated_sign_in_with_your_new_password","Could not end the recovery session. Try returning to sign-in again.":"interface.messages.admin_setup_could_not_end_the_recovery_session_try_returning_to_sign_in_again","For a new project, use the setup wizard to create your first administrator.":"interface.messages.admin_setup_for_a_new_project_use_the_setup_wizard_to_create_your_first_administrator","Installation":"interface.messages.admin_setup_installation","Supabase Cloud":"interface.messages.admin_setup_supabase_cloud","Local Supabase":"interface.messages.admin_setup_local_supabase","Local mode creates the first administrator on an installed empty schema. Complete the local database, Auth and Edge Function installation first.":"interface.messages.admin_setup_local_mode_creates_the_first_administrator_on_an_installed_empty_schema_complete_the_local_database_","Local PostgreSQL connection":"interface.messages.admin_setup_local_postgresql_connection","Create your administrator":"interface.messages.admin_setup_create_your_administrator","Show password":"interface.messages.admin_setup_show_password","Manage your event, invitations and administrator access.":"interface.messages.admin_setup_manage_your_event_invitations_and_administrator_access","Create administrator":"interface.messages.admin_setup_create_administrator","The passwords do not match.":"interface.messages.admin_setup_the_passwords_do_not_match","First-time setup is closed":"interface.messages.admin_setup_first_time_setup_is_closed","Sign in to manage this installation.":"interface.messages.admin_setup_sign_in_to_manage_this_installation","Open sign-in":"interface.messages.admin_setup_open_sign_in","Setup could not be verified":"interface.messages.admin_setup_setup_could_not_be_verified","Check the configured connection before continuing.":"interface.messages.admin_setup_check_the_configured_connection_before_continuing","Create the first Supabase Auth account and administrator access with the trusted setup companion.":"interface.messages.admin_setup_create_the_first_supabase_auth_account_and_administrator_access_with_the_trusted_setup_companion","Provide the local connection, privileged credentials and website address.":"interface.messages.admin_setup_provide_the_local_connection_privileged_credentials_and_website_address","Use valid local API, PostgreSQL and website addresses.":"interface.messages.admin_setup_use_valid_local_api_postgresql_and_website_addresses","Local setup connects only to loopback Supabase and PostgreSQL addresses.":"interface.messages.admin_setup_local_setup_connects_only_to_loopback_supabase_and_postgresql_addresses","The local database check could not be completed. Check its connection and schema, then retry.":"interface.messages.admin_setup_the_local_database_check_could_not_be_completed_check_its_connection_and_schema_then_retry","Install the current local database schema before creating its first administrator.":"interface.messages.admin_setup_install_the_current_local_database_schema_before_creating_its_first_administrator","Resume the matching setup mode, release and website address. Existing installation progress will not be replaced.":"interface.messages.admin_setup_resume_the_matching_setup_mode_release_and_website_address_existing_installation_progress_will_not_b","Required local schema objects or permissions are missing. Complete the local installation first.":"interface.messages.admin_setup_required_local_schema_objects_or_permissions_are_missing_complete_the_local_installation_first","The local API setup checkpoint could not be verified. Complete the local installation first.":"interface.messages.admin_setup_the_local_api_setup_checkpoint_could_not_be_verified_complete_the_local_installation_first","The local API and database setup checkpoints differ. Verify both connections before continuing.":"interface.messages.admin_setup_the_local_api_and_database_setup_checkpoints_differ_verify_both_connections_before_continuing","Use the supported local setup steps.":"interface.messages.admin_setup_use_the_supported_local_setup_steps","Confirm the existing Auth account before using it for first administrator setup.":"interface.messages.admin_setup_confirm_the_existing_auth_account_before_using_it_for_first_administrator_setup","The local Auth account does not match the database connection. Verify both connections before continuing.":"interface.messages.admin_setup_the_local_auth_account_does_not_match_the_database_connection_verify_both_connections_before_continu","An Edge Function could not be reached. Complete local deployment and retry verification.":"interface.messages.admin_setup_an_edge_function_could_not_be_reached_complete_local_deployment_and_retry_verification","Verify database":"interface.messages.admin_setup_verify_database","The local event already contains data. First-time setup will not change it.":"interface.messages.admin_setup_the_local_event_already_contains_data_first_time_setup_will_not_change_it","Connect Supabase and create your administrator.":"interface.messages.admin_setup_connect_supabase_and_create_your_administrator","Choose Cloud or Local after starting the companion.":"interface.messages.admin_setup_choose_cloud_or_local_after_starting_the_companion","iPhone Shortcuts":"interface.messages.shortcut_title","Prepare reviewed WhatsApp invitations in batches of up to 10. Device processing, organizer-confirmed Sent and RSVP remain separate.":"interface.messages.shortcut_help","Publish the event before preparing live invitation batches.":"interface.messages.shortcut_unpublished","A trusted HTTPS website and callback API are required before using iPhone Shortcuts.":"interface.messages.shortcut_https","Sending permission is required to prepare or resume batches.":"interface.messages.shortcut_permission","Use a compatible installed Shortcut. WhatsApp photo handling still needs testing on your iPhone.":"interface.messages.shortcut_device_help","Ready WhatsApp drafts":"interface.messages.shortcut_ready","Batch size":"interface.messages.shortcut_batch_size","Maximum 10":"interface.messages.shortcut_limit","Ready invitations":"interface.messages.shortcut_new","Review interrupted or failed attempts":"interface.messages.shortcut_retry_title","Earlier actions may have completed. Review the previous outcome and stop the old device run before choosing an explicit retry.":"interface.messages.shortcut_retry_help","No eligible Ready WhatsApp drafts.":"interface.messages.shortcut_no_ready","Include in batch":"interface.messages.shortcut_select","Review message and JPEG":"interface.messages.shortcut_review","I reviewed the selected recipients, messages, invitation links and pictures.":"interface.messages.shortcut_reviewed","I stopped previous device runs and reviewed uncertain outcomes.":"interface.messages.shortcut_retry_ack","Send with iPhone Shortcuts":"interface.messages.shortcut_prepare","Prepare explicit retry":"interface.messages.shortcut_retry","Create a new attempt for these selected deliveries? Do this only after stopping the earlier device run and reviewing what was completed.":"interface.messages.shortcut_confirm_retry","The selected drafts changed. Review them again before preparing a batch.":"interface.messages.shortcut_selection_changed","The request could not be confirmed. Refresh batch history before trying again; do not repeat a send.":"interface.messages.shortcut_error","Batch prepared. Copy launch input, then open the installed Shortcut. Preparation does not confirm sending.":"interface.messages.shortcut_prepared","Batch history":"interface.messages.shortcut_history","No Shortcuts batches yet.":"interface.messages.shortcut_no_history","Refresh progress":"interface.messages.shortcut_refresh","Prepared":"interface.messages.shortcut_created","Authorization expires":"interface.messages.shortcut_expires","Processing":"interface.messages.shortcut_state","Processed by Shortcuts":"interface.messages.shortcut_processed","Partially processed":"interface.messages.shortcut_partial","Outcome unknown":"interface.messages.shortcut_unknown","Skipped":"interface.messages.shortcut_skipped","Revoked":"interface.messages.shortcut_revoked","Resume this batch":"interface.messages.shortcut_resume","Renews authorization for this same batch. Existing results and uncertain attempts are preserved.":"interface.messages.shortcut_resume_help","Revoke batch":"interface.messages.shortcut_revoke","Revoke this batch? Any in-progress actions may already have occurred and will remain uncertain.":"interface.messages.shortcut_confirm_revoke","Batch authorization revoked. Review any uncertain actions before an explicit retry.":"interface.messages.shortcut_revoked_notice","Copy launch input":"interface.messages.shortcut_copy","Launch input copied. Open the installed Shortcut, then replace the clipboard with harmless text.":"interface.messages.shortcut_copied","Open RSVP Batch Runner":"interface.messages.shortcut_runner","Open RSVP Upload Results":"interface.messages.shortcut_uploader","Clear device authorization":"interface.messages.shortcut_clear","Resume a batch to obtain fresh device authorization.":"interface.messages.shortcut_no_cap","Intended recipient":"interface.messages.shortcut_recipient","Handed to Shortcuts":"interface.messages.shortcut_handed","Verified sent":"interface.messages.shortcut_verified","Organizer-confirmed Sent":"interface.messages.shortcut_confirmed","First invitation visit":"interface.messages.shortcut_first_visit","Most recent invitation visit":"interface.messages.shortcut_last_visit","First invitation link load":"interface.messages.invite_first_link_load","Most recent invitation link load":"interface.messages.invite_last_link_load","Invitation link loads":"interface.messages.invite_link_loads","Visit count":"interface.messages.shortcut_visits","RSVP status":"interface.messages.shortcut_rsvp","Visits do not imply an RSVP response. Administrator previews are excluded.":"interface.messages.shortcut_visit_help","No reliable delivery evidence":"interface.messages.shortcut_unverified","Not yet":"interface.messages.shortcut_not_yet","Text processed":"interface.messages.shortcut_text","Picture processed":"interface.messages.shortcut_photo","Not required":"interface.messages.shortcut_not_required","Completed":"interface.messages.shortcut_complete","Incomplete":"interface.messages.shortcut_incomplete","Reply received":"interface.messages.shortcut_replied","Confirmed RSVP":"interface.messages.shortcut_confirmed_rsvp","Shortcut installation and recovery":"interface.messages.shortcut_native_instructions","Live invitations":"interface.messages.shortcut_mode_live","Synthetic dry run":"interface.messages.shortcut_mode_dry_run","Synthetic live test":"interface.messages.shortcut_mode_live_test","Pending processing":"interface.messages.shortcut_pending","When":"interface.messages.compact_when","RSVP by":"interface.messages.compact_rsvp_by","Contact & website":"interface.messages.compact_contact_website","Event type":"interface.messages.compact_event_type","Groups":"interface.messages.compact_groups","Labels":"interface.messages.compact_labels","Grouping":"interface.messages.compact_grouping","Flat list":"interface.messages.compact_flat_list","Other tasks":"interface.messages.compact_other_tasks","Organizer":"interface.messages.compact_organizer","Experimental":"interface.messages.experimental","Enable Database Connection tab":"interface.messages.show_database_connection_tab","Apple Shortcuts":"interface.messages.apple_shortcuts","Enable Apple Shortcuts":"interface.messages.apple_shortcuts_enable","Shortcuts synthetic test helper":"interface.messages.shortcuts_synthetic_test_helper","Apple Shortcuts (experimental)":"interface.messages.experimental_shortcuts","Enable Apple Shortcuts (experimental)":"interface.messages.experimental_shortcuts_enable","Disabled by default. Enabling this feature does not publish the event or grant sending access.":"interface.messages.experimental_shortcuts_help","Your experimental setting could not be saved. Refresh and try again.":"interface.messages.experimental_shortcuts_save_error","Apple Shortcuts is disabled. Enable the experimental feature in Interface settings.":"interface.messages.experimental_shortcuts_disabled","Wipe all":"interface.messages.database_wipe_all","Permanently clears application data, private pictures, invitation links, replies, food commitments, delivery history and application administrator access.":"interface.messages.database_wipe_help","Supabase Auth accounts and passwords, database schema and connection settings are retained.":"interface.messages.database_wipe_scope","Retain current administrator":"interface.messages.database_wipe_keep","Keeps only your current administrator access to this application.":"interface.messages.database_wipe_keep_help","Unpublish the event before preparing a wipe.":"interface.messages.database_wipe_unpublish","Review wipe":"interface.messages.database_wipe_review","Current event":"interface.messages.database_wipe_current_event","Review the current data and download the safety backup before continuing.":"interface.messages.database_wipe_review_help","Safety backup downloaded. Store it privately before wiping application data.":"interface.messages.database_wipe_prepared","Type WIPE to confirm":"interface.messages.database_wipe_confirmation","Wipe preparation expires: {time}":"interface.messages.database_wipe_expires","Are you really sure. This can NOT be undone":"interface.messages.database_wipe_confirm_question","Yes":"interface.messages.confirmation_yes","No":"interface.messages.confirmation_no","Application data cleared. The event is unpublished.":"interface.messages.database_wipe_done","Application data cleared. Refresh the page before continuing.":"interface.messages.database_wipe_done_refresh","Application data cleared. Sign out to finish.":"interface.messages.database_wipe_done_logout","The wipe review could not be prepared. Refresh and try again.":"interface.messages.database_wipe_review_error","The safety backup could not be downloaded. Review the current data and prepare again.":"interface.messages.database_wipe_prepare_error","The wipe could not be confirmed. Review the current data and prepare again before retrying.":"interface.messages.database_wipe_error","Wipe preparation expired. Review the current data and prepare again.":"interface.messages.database_wipe_expired","Delivery drafts and records":"interface.messages.database_wipe_delivery_count","RSVP submissions":"interface.messages.database_wipe_rsvp_count","Food commitments":"interface.messages.database_wipe_food_count","Grouped":"interface.messages.compact_grouped","If unchecked, application administrator access is removed and you will be signed out. First-administrator setup will be required.":"interface.messages.database_wipe_remove_help","Make/Send bulk invites":"interface.messages.bulk_invites","Create all household templates":"interface.messages.bulk_invites_create","Household Invite templates":"interface.messages.bulk_invites_template_box","All missing":"interface.messages.bulk_invites_all_missing","Generate":"interface.messages.bulk_invites_generate","{count} missing draft":"interface.messages.bulk_invites_missing_one","{count} missing drafts":"interface.messages.bulk_invites_missing_many","{selected} selected · {count} missing":"interface.messages.bulk_invites_missing_selected","Messages":"interface.messages.bulk_invites_messages","Shown Services":"interface.messages.bulk_invites_shown_groups","Send via Apple Shortcuts":"interface.messages.bulk_invites_shortcuts","Apple Share":"interface.messages.bulk_invites_share","Copy & Paste":"interface.messages.bulk_invites_copy","Review selected drafts":"interface.messages.bulk_invites_review_drafts","{count} of 10 selected":"interface.messages.bulk_invites_selected","Publish the event to activate sending.":"interface.messages.bulk_invites_unpublished","Please wait while drafts are updated…":"interface.messages.bulk_invites_wait_drafts","Please wait while invitations are prepared…":"interface.messages.bulk_invites_wait_invitations","Please wait while invitations are marked sent…":"interface.messages.bulk_invites_wait_sent","Review incomplete drafts in Invites and mark them ready.":"interface.messages.bulk_invites_incomplete","Bulk invites could not be refreshed.":"interface.messages.bulk_invites_refresh_error","{count} invitations prepared.":"interface.messages.bulk_invites_prepared","Bulk preparation stopped. Review the list before trying again.":"interface.messages.bulk_invites_prepare_error","Copy the selected message.":"interface.messages.bulk_invites_copy_selection","Review selected invitations":"interface.messages.bulk_invites_review_selected","Select invitation for {household}":"interface.messages.bulk_invites_select_household","No Draft":"interface.messages.bulk_invites_no_draft","Shown Invites":"interface.messages.bulk_invites_shown_invites","Sorting":"interface.messages.bulk_invites_sorting","Generate Drafts":"interface.messages.bulk_invites_generate_drafts","Sent":"interface.messages.bulk_invites_filter_sent","STEP 1 OF 5":"interface.messages.transport_step_1_of_5","STEP 2 OF 5":"interface.messages.transport_step_2_of_5","STEP 3 OF 5":"interface.messages.transport_step_3_of_5","STEP 4 OF 5":"interface.messages.transport_step_4_of_5","STEP 5 OF 5":"interface.messages.transport_step_5_of_5","HTTP/SSL":"interface.messages.transport_http_ssl","HTTP":"interface.messages.transport_http","HTTPS/SSL":"interface.messages.transport_https_ssl","Domain or hostname":"interface.messages.transport_domain_or_hostname","Certificate":"interface.messages.transport_certificate","Upload":"interface.messages.transport_upload","Certificate option":"interface.messages.transport_certificate_option","Public website domain":"interface.messages.transport_public_website_domain","Local network hostname":"interface.messages.transport_local_network_hostname","Skip certificate setup":"interface.messages.transport_skip_certificate_setup","Fully qualified domain name":"interface.messages.transport_fqdn","Hostname":"interface.messages.transport_hostname","Generate certificate":"interface.messages.transport_generate_certificate","Certificate chain (PEM)":"interface.messages.transport_certificate_chain_pem","Private key (PEM)":"interface.messages.transport_private_key_pem","Upload certificate":"interface.messages.transport_upload_certificate","Allowed connections":"interface.messages.transport_allowed_connections","A matching certificate enables HTTPS/SSL.":"interface.messages.transport_certificate_required","Finish setup":"interface.messages.transport_finish_setup","Setup complete.":"interface.messages.transport_setup_complete","Enter a fully qualified domain name.":"interface.messages.transport_enter_fqdn","Enter a valid hostname for this certificate.":"interface.messages.transport_valid_hostname","Open HTTPS to upload a private key":"interface.messages.transport_https_upload","Unknown":"interface.messages.transport_unknown","Not installed":"interface.messages.transport_certificate_not_installed","Certificate needs verification":"interface.messages.transport_certificate_needs_verification","Ready · Cloud":"interface.messages.transport_certificate_ready_cloud","Ready · Local CA":"interface.messages.transport_certificate_ready_local","Ready · Uploaded":"interface.messages.transport_certificate_ready_upload","HTTP and HTTPS/SSL":"interface.messages.transport_both_connections","Redirect HTTP to HTTPS":"interface.messages.transport_redirect_http","HTTP redirects to HTTPS":"interface.messages.transport_http_redirects","Enable and verify HTTPS/SSL before disabling HTTP.":"interface.messages.transport_verify_before_disable_http","HTTPS/SSL is verified.":"interface.messages.transport_https_verified","This installation does not expose HTTP/SSL controls. Manage certificates with your host.":"interface.messages.transport_http_ssl_unavailable","Sign in as an administrator to manage certificates.":"interface.messages.transport_http_ssl_sign_in","Your administrator permissions do not allow this change.":"interface.messages.transport_http_ssl_forbidden","The certificate or private key is invalid.":"interface.messages.transport_http_ssl_invalid_certificate","The certificate does not match this hostname.":"interface.messages.transport_http_ssl_wrong_hostname","The certificate chain could not be verified.":"interface.messages.transport_http_ssl_untrusted_certificate","Cloud certificate issuance is unavailable on this installation.":"interface.messages.transport_http_ssl_acme_unavailable","Cloud validation did not complete. Check your domain and try again.":"interface.messages.transport_http_ssl_acme_failed","Keep at least one verified connection available.":"interface.messages.transport_http_ssl_lockout","The server could not apply the change. The previous connection settings were kept.":"interface.messages.transport_http_ssl_restart_failed","Another HTTP/SSL change is in progress. Try again shortly.":"interface.messages.transport_http_ssl_busy","Could not reach the HTTP/SSL service. Retry over HTTPS.":"interface.messages.transport_http_ssl_retry","Checking HTTP/SSL…":"interface.messages.transport_http_ssl_checking","Certificate generated. Devices must trust the local CA.":"interface.messages.transport_certificate_generated_local","Certificate generated.":"interface.messages.transport_certificate_generated","Requesting a cloud certificate…":"interface.messages.transport_certificate_requesting_cloud","Generating a local certificate…":"interface.messages.transport_certificate_generating_local","Choose a PEM certificate chain and private key, each no larger than 64 KiB.":"interface.messages.transport_certificate_upload_size","Certificate uploaded.":"interface.messages.transport_certificate_uploaded","Checking uploaded certificate…":"interface.messages.transport_certificate_checking_upload","Downloading public certificate…":"interface.messages.transport_certificate_downloading","Verifying the connection settings…":"interface.messages.transport_verifying_protocols","Certificate ready to apply":"interface.messages.transport_certificate_pending","Save with HTTPS/SSL enabled to apply the new certificate.":"interface.messages.transport_apply_certificate","{count} draft created":"interface.messages.bulk_invites_draft_created_one","{count} drafts created":"interface.messages.bulk_invites_draft_created_many","{count} with multiple matches":"interface.messages.bulk_invites_multiple_total","{count} with no match":"interface.messages.bulk_invites_no_match_total","{count} changed during generation":"interface.messages.bulk_invites_changed_total","No matching template":"interface.messages.bulk_invites_no_match","{count} matching templates":"interface.messages.bulk_invites_matching_templates","Changed. Try again.":"interface.messages.bulk_invites_match_changed","Service":"interface.messages.template_service","Language tags":"interface.messages.template_language_tags","None selected":"interface.messages.template_none_selected","Shown":"interface.messages.bulk_invites_shown","Drafts":"interface.messages.bulk_invites_drafts","Manage Drafts":"interface.messages.bulk_invites_manage_drafts","Copy number":"interface.messages.bulk_invites_copy_number","Copy Invitation":"interface.messages.bulk_invites_copy_invitation","Mark Sent":"interface.messages.bulk_invites_mark_sent","Only mark invitations you have already sent.":"interface.messages.bulk_invites_mark_sent_help","{count} invitation marked sent.":"interface.messages.bulk_invites_one_marked_sent","Recording…":"interface.messages.manual_send_recording","Retry":"interface.messages.manual_send_retry","{count} recording":"interface.messages.manual_send_recording_count","{count} needs retry":"interface.messages.manual_send_retry_count","Activity":"interface.messages.admin_activity_title","{count} working":"interface.messages.admin_activity_working","{count} invitations marked sent.":"interface.messages.bulk_invites_many_marked_sent","Marking sent stopped. Review the list before trying again.":"interface.messages.bulk_invites_mark_sent_stopped","Recipient":"interface.messages.invites_recipient","Group":"interface.messages.invites_group","Household info":"interface.messages.invites_household_info","Service info":"interface.messages.invites_service_info","Default shown fields":"interface.messages.invites_default_shown_fields","Rows":"interface.messages.invites_rows","Tablet":"interface.messages.invites_tablet","Desktop":"interface.messages.invites_desktop","Phone screen (below 512 px)":"interface.messages.invites_phone_screen","Wide screen (512 px and wider)":"interface.messages.wide_screen_512","Tablet screen (512–1023 px)":"interface.messages.invites_tablet_screen","Desktop screen (1024 px and wider)":"interface.messages.invites_desktop_screen","Action buttons":"interface.messages.invites_action_buttons","Expanded household":"interface.messages.invites_expanded_household","Last sent / last visit":"interface.messages.invites_last_sent_or_visit","Last visit":"interface.messages.invites_last_visit","Select":"interface.messages.invites_select","RSVP info":"interface.messages.invites_rsvp_info","Group by":"interface.messages.invites_group_by","Alphabetic":"interface.messages.invites_alphabetic","Relational":"interface.messages.invites_relational","Relational group":"interface.messages.invites_relational_group","Copy picture and text":"interface.messages.invites_copy_picture_and_text","Picture and text copied. Check the caption after pasting.":"interface.messages.invites_picture_text_copied","Picture and text could not be copied. Use Text to copy the invitation message.":"interface.messages.invites_picture_text_copy_failed","Restart planning from backup":"interface.messages.backups_restart_planning","Restart planning requires a Partial backup. Sections absent from the backup are cleared. Current administrator access, website address and reserved invitation codes are kept. Drafts, delivery history, active invitation codes, replies and food commitments are cleared.":"interface.messages.backups_restart_planning_help","Cleared planning sections: {sections}":"interface.messages.backups_restart_cleared_sections","Planning restarted. Current access and configuration are preserved; the event is unpublished.":"interface.messages.backups_restart_planning_completed","Restart planning requires a Partial backup":"interface.messages.backups_restart_partial_required","Restart planning destination must be unpublished":"interface.messages.backups_restart_unpublished_required","Type RESTART followed by the source event name":"interface.messages.backups_restart_confirmation_required","Download a fresh safety backup before restarting planning":"interface.messages.backups_restart_download_safety_required","Restore to empty installation":"interface.messages.backup_restore_empty","Restore this installation":"interface.messages.backup_restore_same","Import event and suspend other administrators":"interface.messages.backup_restore_import","Restore planning to empty installation":"interface.messages.backup_restore_empty_planning","Restart planning":"interface.messages.backup_restore_restart","Other restore option":"interface.messages.backup_restore_other_option","Checking restore options…":"interface.messages.backup_restore_options_checking","Could not check restore options. Try again.":"interface.messages.backup_restore_options_failed","Unpublish the event before restoring a backup.":"interface.messages.backup_restore_unpublish","This backup would replace existing data. A Full administrator is required.":"interface.messages.backup_restore_full_admin_required","Restore options changed. Review them before continuing.":"interface.messages.backup_restore_options_changed","Restore event data and keep current administrator access.":"interface.messages.backup_restore_same_help","Keep current administrator access and this installation’s issued-code reservations.":"interface.messages.backup_restore_restart_help","Keep your access and this installation’s website address. Other administrators are suspended and their application sessions are revoked.":"interface.messages.backup_restore_import_help","Unmatched historical activity is recorded under your account, with original attribution retained in the restore audit.":"interface.messages.backup_restore_import_attribution","Event imported. Other administrators were suspended. The event is unpublished.":"interface.messages.backup_restore_import_completed","Restore into an empty installation":"interface.messages.backup_dest_empty_detail","Partial backup · Clears event activity":"interface.messages.backup_dest_restart_detail","Full backup · Same installation":"interface.messages.backup_dest_same_detail","Full backup · From any installation":"interface.messages.backup_dest_wipe_detail","Full backup detected":"interface.messages.backup_file_full_detected","Partial backup detected":"interface.messages.backup_file_partial_detected","This destination requires a Full backup.":"interface.messages.backup_dest_full_required","This destination requires a Partial backup.":"interface.messages.backup_dest_partial_required","Sections in this backup":"interface.messages.backup_sections_in_file","Active invitation codes, drafts, replies and commitments start fresh.":"interface.messages.backup_restart_activity_reset","Full event data and activity logs from this file.":"interface.messages.backup_full_contents_with_logs","Full event data from this file.":"interface.messages.backup_full_contents","Save a Full copy of the current event before continuing.":"interface.messages.backup_safety_required_hint","Restore":"interface.messages.database_restore_tab","Issued-code reservations":"interface.messages.backup_issued_code_reservations","Restart uses this installation’s issued-code reservations.":"interface.messages.backups_restart_uses_destination_reservations","{count} selected":"interface.messages.invites_count_selected","Clear":"interface.messages.clear_selection","Clear search":"interface.messages.clear_search","Active filters":"interface.messages.invites_active_filters","Clear filters":"interface.messages.invites_clear_filters","Event data has changed.":"interface.messages.event_data_changed","Refresh to see the latest.":"interface.messages.refresh_to_see_latest","Refresh":"interface.messages.refresh_action","Dismiss":"interface.messages.dismiss_action","This record changed since you opened it. Refresh to review the latest version.":"interface.messages.record_changed_refresh","This record changed since you opened it. Your edits are still here.":"interface.messages.record_changed_edits_preserved","Could not refresh event data. Try again.":"interface.messages.event_refresh_retry","Invitation salutation":"interface.messages.invitation_salutation","Salutation format":"interface.messages.invitation_salutation_format","Use default format":"interface.messages.invitation_salutation_default","Use only the listed salutation placeholders.":"interface.messages.invitation_salutation_format_invalid","Salutation or nickname":"interface.messages.invitation_salutation_nickname","Drag chips to reorder them. Type between chips to add your own text.":"interface.messages.invitation_salutation_help","Show repeated surname":"interface.messages.invitation_salutation_show_repeated_surname","Enter a nickname without braces or line breaks.":"interface.messages.invitation_salutation_nickname_invalid","Invalid invitation salutation":"interface.messages.invitation_salutation_invalid","Nickname":"interface.messages.invitation_salutation_nickname_chip","Name display":"interface.messages.guest_name_display","Mr.":"interface.messages.courtesy_title_mr","Ms.":"interface.messages.courtesy_title_ms","Hosted backend management":"interface.messages.hosted_backend_management","Test or download configuration":"interface.messages.hosted_test_download_config","Sign in with GitHub to manage this site’s backend profiles and deployments.":"interface.messages.hosted_github_sign_in_help","Sign in with GitHub":"interface.messages.hosted_github_sign_in","View deployment on GitHub":"interface.messages.hosted_github_run","Save as profile":"interface.messages.hosted_save_as_profile","Deploy to GitHub Pages":"interface.messages.hosted_deploy_pages","Signed in as {account}":"interface.messages.hosted_signed_in_as","Deploy {name} to the hosted website?":"interface.messages.hosted_review_deploy","Restore the previous hosted connection?":"interface.messages.hosted_review_rollback","Confirm deletion":"interface.messages.hosted_confirm_delete","GitHub repository administrator access is required.":"interface.messages.hosted_require_repo_admin","The profiles changed. Refresh before trying again.":"interface.messages.hosted_profiles_stale","The previous backend is unavailable.":"interface.messages.hosted_previous_unavailable","A deployment is in progress. Refresh to check its status.":"interface.messages.hosted_deploy_pending","Sign in with GitHub again.":"interface.messages.hosted_github_sign_in_again","Could not start GitHub sign-in. Try again.":"interface.messages.hosted_github_start_error","Finish RSVP setup on this backend before deploying.":"interface.messages.hosted_backend_needs_setup","Deployment requested. Follow its progress on GitHub.":"interface.messages.hosted_deploy_requested","Could not start the deployment. Try again.":"interface.messages.hosted_deploy_error","Could not end the GitHub session. Try again.":"interface.messages.hosted_logout_error","Hosted backend management is unavailable.":"interface.messages.hosted_management_unavailable","Could not sign in with GitHub. Try again.":"interface.messages.hosted_github_sign_in_error","Use the password for the confirmed Supabase Auth account specified in the private setup settings.":"interface.messages.setup_use_configured_admin_password","Create and confirm the configured account in Supabase Authentication before continuing.":"interface.messages.setup_confirm_configured_admin","The hosted site could not reach Auth or the RSVP Edge Functions. Check the website origin and try again.":"interface.messages.hosted_backend_origin_error","Photo Sharing":"interface.messages.photo_sharing","Share your photos of the day":"interface.messages.photo_sharing_guest_title","Choose photos from your device to share with the organizers.":"interface.messages.photo_sharing_guest_help","Uploading photos":"interface.messages.photo_activity_uploading_photos","Moving to {provider}":"interface.messages.photo_activity_moving_to","Deleting photos":"interface.messages.photo_activity_deleting_photos","Removing copies from {provider}":"interface.messages.photo_activity_removing_copies","{count} of {total} verified":"interface.messages.photo_activity_verified_count","{count} of {total} moved":"interface.messages.photo_activity_moved_count","{count} of {total} deleted":"interface.messages.photo_activity_deleted_count","{count} of {total} removed":"interface.messages.photo_activity_removed_count","{count} cleanup pending":"interface.messages.photo_activity_cleanup_count","All caught up":"interface.messages.photo_activity_all_caught_up","Preparing":"interface.messages.photo_activity_preparing","Uploading":"interface.messages.photo_activity_uploading","Verifying original":"interface.messages.photo_activity_verifying","Verified":"interface.messages.photo_activity_verified","Moving":"interface.messages.photo_activity_moving","Cleanup pending":"interface.messages.photo_activity_cleanup_pending","Removing source":"interface.messages.photo_activity_removing_source","Deleting":"interface.messages.photo_activity_deleting","Move failed":"interface.messages.photo_activity_move_failed","Deletion failed":"interface.messages.photo_activity_deletion_failed","Could not remove copy":"interface.messages.photo_activity_removal_failed","Retry move":"interface.messages.photo_activity_retry_move","Retry cleanup":"interface.messages.photo_activity_retry_cleanup","Retry removal":"interface.messages.photo_activity_retry_removal","Upload progress for {photo}":"interface.messages.photo_activity_upload_progress","{action} for {photo}":"interface.messages.photo_activity_photo_action","Destination verified. Source removal needs retry.":"interface.messages.photo_activity_move_cleanup_help","Storage copy removal needs retry.":"interface.messages.photo_activity_copy_cleanup_help","Photo deletion still needs to finish.":"interface.messages.photo_activity_delete_cleanup_help","Photo {count}":"interface.messages.photo_activity_photo_number","Removed":"interface.messages.photo_activity_removed","Bandwidth test":"interface.messages.photo_sharing_bandwidth_title","Parallel uploads":"interface.messages.photo_sharing_bandwidth_parallel","Applies to organizer uploads to this provider from this browser.":"interface.messages.photo_sharing_bandwidth_parallel_help","Compares 1 to 9 parallel uploads to this provider. Results include the time to remove the temporary test files.":"interface.messages.photo_sharing_bandwidth_help","Run bandwidth test":"interface.messages.photo_sharing_bandwidth_run","Use recommendation":"interface.messages.photo_sharing_bandwidth_apply","Testing {count} at a time…":"interface.messages.photo_sharing_bandwidth_progress","For {provider} on this connection, use {count} at a time.":"interface.messages.photo_sharing_bandwidth_recommendation","The bandwidth test failed. Try again.":"interface.messages.photo_sharing_bandwidth_failed","RSVP could not confirm that all test files were removed.":"interface.messages.photo_sharing_bandwidth_cleanup_failed","This provider must be enabled and available to run the test.":"interface.messages.photo_sharing_bandwidth_unavailable","Bandwidth test results":"interface.messages.photo_sharing_bandwidth_results","Connections":"interface.messages.photo_sharing_bandwidth_connections","Elapsed time":"interface.messages.photo_sharing_bandwidth_elapsed","Throughput":"interface.messages.photo_sharing_bandwidth_throughput","{rate} Mbps":"interface.messages.photo_sharing_bandwidth_rate","The test stopped. Completed results are shown below.":"interface.messages.photo_sharing_bandwidth_partial","Disabled in Storage plan.":"interface.messages.photo_sharing_storage_move_disabled","Uploads this session":"interface.messages.photo_sharing_guest_session_uploads","This list stays visible until you reload or leave the invitation.":"interface.messages.photo_sharing_guest_session_help","Photos start uploading as soon as you choose them.":"interface.messages.photo_sharing_guest_auto_upload_help","Taken by":"interface.messages.photo_sharing_guest_photographer","Applies to next upload.":"interface.messages.photo_sharing_guest_batch_photographer_hint","Delete photo":"interface.messages.photo_sharing_guest_delete_photo","Delete {photo}?":"interface.messages.photo_sharing_guest_delete_photo_named","This removes the photo from your submissions.":"interface.messages.photo_sharing_guest_delete_photo_help","{photo} deleted.":"interface.messages.photo_sharing_guest_photo_deleted","Deleting photo…":"interface.messages.photo_sharing_guest_deleting_photo","The photographer could not be saved. Please try again.":"interface.messages.photo_sharing_guest_photographer_failed","The photo could not be deleted. Please try again.":"interface.messages.photo_sharing_guest_delete_failed","This photo can no longer be changed.":"interface.messages.photo_sharing_guest_photo_locked","Photo {number}":"interface.messages.photo_sharing_guest_session_photo","Queued":"interface.messages.photo_sharing_guest_session_queued","Preparing…":"interface.messages.photo_sharing_guest_session_preparing","Uploading…":"interface.messages.photo_sharing_guest_session_uploading","Verifying…":"interface.messages.photo_sharing_guest_session_verifying","Received for review":"interface.messages.photo_sharing_guest_received_for_review","Upload failed":"interface.messages.photo_sharing_guest_upload_failed_status","{used} of {limit} photos shared by your household":"interface.messages.photo_sharing_guest_limit","{remaining} photos left to share":"interface.messages.photo_sharing_guest_available","Choose photos":"interface.messages.photo_sharing_choose","Try sample photos":"interface.messages.photo_sharing_sample","{count} photos selected":"interface.messages.photo_sharing_selected","Share selected photos":"interface.messages.photo_sharing_share","Photo sharing has closed.":"interface.messages.photo_sharing_guest_closed","{remaining} photo left to share":"interface.messages.photo_sharing_guest_available_one","Uploads are closed":"interface.messages.photo_sharing_guest_uploads_closed","Your household shared {count} photo.":"interface.messages.photo_sharing_guest_household_total_one","Your household shared {count} photos.":"interface.messages.photo_sharing_guest_household_total","Your household has reached its photo limit.":"interface.messages.photo_sharing_guest_full","Choose JPEG, PNG, WebP, AVIF, or HEIC photos.":"interface.messages.photo_sharing_guest_invalid","Choose up to {remaining} photos.":"interface.messages.photo_sharing_guest_over_limit","Photo storage is currently full. Please try again later.":"interface.messages.photo_sharing_guest_storage","{count} photos shared in this preview.":"interface.messages.photo_sharing_guest_shared","Preview uploads use sample records. Your files stay on your device.":"interface.messages.photo_sharing_guest_preview_help","Photos selected by the organizers.":"interface.messages.photo_sharing_guest_album_help","Photos will appear here after the organizers add them.":"interface.messages.photo_sharing_guest_album_empty","Local preview. Storage setup and photo uploads are simulated.":"interface.messages.photo_sharing_local_demo","Connect Google Drive":"interface.messages.photo_sharing_connect_drive","Google Drive":"interface.messages.photo_sharing_drive","Disconnected":"interface.messages.photo_sharing_not_connected","Demo connected":"interface.messages.photo_sharing_demo_connected","Destination folder":"interface.messages.photo_sharing_destination","Choose folder":"interface.messages.photo_sharing_pick_folder","No folder selected":"interface.messages.photo_sharing_no_folder","Choose one of these sample Google Drive locations.":"interface.messages.photo_sharing_picker_help","Destination folder selected.":"interface.messages.photo_sharing_folder_selected","Collection":"interface.messages.photo_sharing_collection","Accept guest uploads":"interface.messages.photo_sharing_uploads_open","Photos per guest":"interface.messages.photo_sharing_limit","A household of {guests} can share {photos} photos in total.":"interface.messages.photo_sharing_limit_example","Guest album":"interface.messages.photo_sharing_album","Show approved photos in the guest album":"interface.messages.photo_sharing_album_enable","Allow guest uploads":"interface.messages.photo_sharing_guest_access_uploads","Guests can send photos for review from their invitation.":"interface.messages.photo_sharing_guest_access_upload_hint","Before RSVP is submitted":"interface.messages.photo_sharing_guest_access_before_rsvp","After RSVP is submitted":"interface.messages.photo_sharing_guest_access_after_rsvp","Based on each household’s RSVP submission.":"interface.messages.photo_sharing_guest_access_stage_hint","Preview guest access":"interface.messages.photo_sharing_guest_access_preview","Before submission":"interface.messages.photo_sharing_guest_access_before_submission","After submission":"interface.messages.photo_sharing_guest_access_after_submission","Approved album":"interface.messages.photo_sharing_guest_access_approved_album","Closed":"interface.messages.photo_sharing_guest_access_closed","Visible":"interface.messages.photo_sharing_guest_access_visible","Change in Storage plan":"interface.messages.photo_sharing_change_storage_plan","Guests can see photos after an organizer approves them.":"interface.messages.photo_sharing_album_help","Photo Sharing settings could not be saved.":"interface.messages.photo_sharing_settings_failed","Photos":"interface.messages.photo_sharing_photos_tab","Photo review":"interface.messages.photo_sharing_organizer","Photo uploads":"interface.messages.photo_sharing_uploads_heading","Photo activity":"interface.messages.photo_sharing_activity","Pending review ({count})":"interface.messages.photo_sharing_activity_pending","Drive cleanup pending ({count})":"interface.messages.photo_sharing_activity_cleanup","Deleting photo {current} of {total}…":"interface.messages.photo_sharing_activity_deleting","Grid view":"interface.messages.photo_sharing_grid_view","List view":"interface.messages.photo_sharing_list_view","Sort by":"interface.messages.photo_sharing_sort_by","Date taken":"interface.messages.photo_sharing_date_taken","Date/time":"interface.messages.photo_sharing_sort_datetime","Edit photo details":"interface.messages.photo_sharing_edit_details","Photo details could not be saved.":"interface.messages.photo_sharing_edit_details_failed","Photo details changed. Reopen the editor to review the latest details.":"interface.messages.photo_sharing_edit_details_stale","Reorder photo":"interface.messages.photo_sharing_reorder_photo","Filename":"interface.messages.photo_sharing_filename","Storage location":"interface.messages.photo_sharing_storage_location","Supabase Storage + Google Drive":"interface.messages.photo_sharing_storage_both","Open guest preview":"interface.messages.photo_sharing_open_guest","Photos submitted through the RSVP preview will appear here.":"interface.messages.photo_sharing_no_uploads","{photos} photos · {pending} to review · {approved} approved":"interface.messages.photo_sharing_review_count","Awaiting review":"interface.messages.photo_sharing_review_pending","Approved for album":"interface.messages.photo_sharing_review_approved","Approved":"interface.messages.photo_sharing_review_approved_short","Hidden from album":"interface.messages.photo_sharing_review_hidden","Approve for album":"interface.messages.photo_sharing_approve","Hide from album":"interface.messages.photo_sharing_hide","Thumb":"interface.messages.photo_sharing_thumb","Unhide":"interface.messages.photo_sharing_unhide","This photo’s status could not be saved.":"interface.messages.photo_sharing_review_failed","Approving…":"interface.messages.photo_sharing_review_approving","Hiding…":"interface.messages.photo_sharing_review_hiding","Unhiding…":"interface.messages.photo_sharing_review_unhiding","Retry photo update":"interface.messages.photo_sharing_review_retry","Retry photo updates":"interface.messages.photo_sharing_review_retry_all","Updating photos ({count} remaining).":"interface.messages.photo_sharing_review_updating","Event storage limit (GB)":"interface.messages.photo_sharing_storage_limit","{used} GB used of {limit} GB":"interface.messages.photo_sharing_storage_used","Storage":"interface.messages.photo_sharing_storage","Order":"interface.messages.photo_sharing_order","A–Z":"interface.messages.photo_sharing_alphabetical_grouping","Unknown date":"interface.messages.photo_sharing_unknown_date","Organizer’s saved order":"interface.messages.photo_sharing_organizer_order","Manual order":"interface.messages.photo_sharing_manual_order","Date taken (newest first)":"interface.messages.photo_sharing_taken_newest","Date taken (oldest first)":"interface.messages.photo_sharing_taken_oldest","Date uploaded (newest first)":"interface.messages.photo_sharing_uploaded_newest","Date uploaded (oldest first)":"interface.messages.photo_sharing_uploaded_oldest","Group by household":"interface.messages.photo_sharing_group_household","Guest photos":"interface.messages.photo_sharing_guest_photos","Upload photos":"interface.messages.photo_sharing_upload_photos","Organizer photos added for review.":"interface.messages.photo_sharing_organizer_uploaded","Photo order could not be saved.":"interface.messages.photo_sharing_order_failed","Build missing thumbnails":"interface.messages.photo_sharing_thumbnail_build","Building thumbnail {current} of {total}…":"interface.messages.photo_sharing_thumbnail_progress","Thumbnails built ({count}).":"interface.messages.photo_sharing_thumbnail_done","Thumbnails that could not be built ({count}).":"interface.messages.photo_sharing_thumbnail_failed","Scan Google Drive folder":"interface.messages.photo_sharing_drive_scan","Scan again":"interface.messages.photo_sharing_drive_scan_again","Sync selected":"interface.messages.photo_sharing_drive_sync_selected","Ready to recover ({count})":"interface.messages.photo_sharing_drive_scan_recoverable","Missing or inaccessible ({count})":"interface.messages.photo_sharing_drive_scan_missing","Unlinked Drive files ({count})":"interface.messages.photo_sharing_drive_scan_unmatched","Linked photos ({count})":"interface.messages.photo_sharing_drive_scan_linked","No files to review in this folder.":"interface.messages.photo_sharing_drive_scan_empty","Scanning the selected Google Drive folder…":"interface.messages.photo_sharing_drive_scanning","Google Drive scan complete.":"interface.messages.photo_sharing_drive_scan_complete","The selected Google Drive folder could not be scanned.":"interface.messages.photo_sharing_drive_scan_failed","Recovering photo {current} of {total}…":"interface.messages.photo_sharing_drive_sync_progress","Photos recovered for review ({count}).":"interface.messages.photo_sharing_drive_sync_done","Photos that could not be recovered ({count}).":"interface.messages.photo_sharing_drive_sync_failed","Moving photo {current} of {total} to Google Drive…":"interface.messages.photo_sharing_move_progress","Drive copies verified. Retry removal of Supabase originals ({count}).":"interface.messages.photo_sharing_move_cleanup_pending","Supabase original still present":"interface.messages.photo_sharing_move_cleanup_status","Photo review actions":"interface.messages.photo_sharing_storage_review_actions","Move…":"interface.messages.photo_sharing_storage_move_menu","Delete…":"interface.messages.photo_sharing_storage_delete_menu","Move photos":"interface.messages.photo_sharing_storage_move_title","Choose where to keep the originals. Thumbnails stay available in RSVP.":"interface.messages.photo_sharing_storage_move_description","Choose what to remove for the selected photos.":"interface.messages.photo_sharing_storage_delete_description","Destination":"interface.messages.photo_sharing_storage_destination","Storage copy":"interface.messages.photo_sharing_storage_copy","Delete option":"interface.messages.photo_sharing_storage_delete_option","Move":"interface.messages.photo_sharing_storage_move","Remove copy":"interface.messages.photo_sharing_storage_remove_copy","Separate local storage is unavailable.":"interface.messages.photo_sharing_storage_local_unavailable","Connect Google Drive and select a folder first.":"interface.messages.photo_sharing_storage_drive_unavailable","No selected photos can move here.":"interface.messages.photo_sharing_storage_move_unavailable","No selected photos have a removable copy here.":"interface.messages.photo_sharing_storage_remove_unavailable","Eligible photos ({count})":"interface.messages.photo_sharing_storage_eligible","Permanently deletes the RSVP records, thumbnails, and copies in local or Supabase storage. Google Drive copies go to Trash in Google Drive, where you can manage them.":"interface.messages.photo_sharing_storage_delete_all_description","Remove a storage copy":"interface.messages.photo_sharing_storage_remove_option","Keep the photos in RSVP with an original in another location.":"interface.messages.photo_sharing_storage_remove_description","Moves the copy to Google Drive Trash.":"interface.messages.photo_sharing_storage_remove_drive_hint","Permanently deletes the Supabase copy.":"interface.messages.photo_sharing_storage_remove_supabase_hint","Moving photo {current} of {total} to {provider}…":"interface.messages.photo_sharing_storage_moving","Removing copy {current} of {total} from {provider}…":"interface.messages.photo_sharing_storage_removing","Photos moved to {provider} ({count}).":"interface.messages.photo_sharing_storage_moved","Copies removed from {provider} ({count}).":"interface.messages.photo_sharing_storage_removed","Copies verified. Storage cleanup can be retried ({count}).":"interface.messages.photo_sharing_storage_cleanup_pending","Google Drive cleanup pending":"interface.messages.photo_sharing_storage_drive_cleanup_status","Deletion pending ({count}). Retry the deletion from Photos.":"interface.messages.photo_sharing_storage_delete_pending","Retry deletion":"interface.messages.photo_sharing_storage_retry_delete","Move to Google Drive":"interface.messages.photo_sharing_move_to_drive","Move the selected photos to Google Drive ({count})? RSVP verifies each Drive copy before removing its Supabase original. Thumbnails stay available.":"interface.messages.photo_sharing_bulk_move_confirm","Moving photos to Google Drive…":"interface.messages.photo_sharing_bulk_moving","Updating selected photos…":"interface.messages.photo_sharing_bulk_updating","Photos moved to Google Drive ({count}/{total}).":"interface.messages.photo_sharing_bulk_move_progress","Photos moved to Google Drive ({count}).":"interface.messages.photo_sharing_bulk_moved","Photos updated ({count}).":"interface.messages.photo_sharing_bulk_updated","Photos that could not be updated ({count}).":"interface.messages.photo_sharing_bulk_failed","Filter":"interface.messages.photo_sharing_filter","Expand all":"interface.messages.photo_sharing_expand_all","Collapse all":"interface.messages.photo_sharing_collapse_all","Show hidden":"interface.messages.photo_sharing_show_hidden","Search photos":"interface.messages.photo_sharing_search_photos","Clear selection":"interface.messages.photo_sharing_clear_selection","No photos match your filters.":"interface.messages.photo_sharing_no_matches","No photos in this category yet.":"interface.messages.photo_sharing_empty_category","Delete photos":"interface.messages.photo_sharing_delete_photos","Delete the selected photos ({count})? The originals will be removed from storage. This can’t be undone.":"interface.messages.photo_sharing_delete_confirm","Deletion pending":"interface.messages.photo_sharing_delete_pending","Photos deleted ({count}).":"interface.messages.photo_sharing_bulk_deleted","Select all photos in {group}":"interface.messages.photo_sharing_select_group","Photos with a local copy still awaiting removal ({count}).":"interface.messages.photo_sharing_bulk_cleanup_pending","Photos still saved locally ({count}).":"interface.messages.photo_sharing_drive_upload_retained","Choose a Google Drive folder in Photo Sharing settings.":"interface.messages.photo_sharing_choose_drive_destination","Connected":"interface.messages.photo_sharing_drive_connected","Google Drive could not be connected.":"interface.messages.photo_sharing_drive_connection_failed","Set up Google Drive":"interface.messages.photo_sharing_drive_device_setup","Enable the Drive API and create a TVs and Limited Input devices OAuth client. Enter its credentials below.":"interface.messages.photo_sharing_drive_device_help","Open Google Auth Platform":"interface.messages.photo_sharing_drive_device_console","OAuth client ID":"interface.messages.photo_sharing_drive_device_client_id","OAuth client secret":"interface.messages.photo_sharing_drive_device_client_secret","Requesting a Google code…":"interface.messages.photo_sharing_drive_device_progress","Open Google, enter this code, and approve access with the account that should store the photos.":"interface.messages.photo_sharing_drive_device_approval_help","Open Google":"interface.messages.photo_sharing_drive_device_open_google","Copy code":"interface.messages.photo_sharing_drive_device_copy_code","Waiting for Google approval…":"interface.messages.photo_sharing_drive_device_waiting","The Google code expired. Start the connection again.":"interface.messages.photo_sharing_drive_device_expired","Google access was declined. Start the connection again to retry.":"interface.messages.photo_sharing_drive_device_denied","Check the ID and secret for your TVs and Limited Input devices OAuth client.":"interface.messages.photo_sharing_drive_device_client_invalid","Google Drive setup is already in progress. Finish that attempt or try again after it expires.":"interface.messages.photo_sharing_drive_device_busy","Check the RSVP server’s connection to Google and try again.":"interface.messages.photo_sharing_drive_device_unreachable","Google Drive connected. Choose a folder to finish setup.":"interface.messages.photo_sharing_drive_device_connected","Configure Google Drive credentials on the RSVP server.":"interface.messages.photo_sharing_drive_setup_required","Authorize Google Drive on the RSVP server, then refresh this page.":"interface.messages.photo_sharing_drive_host_authorize","Choose a folder created for RSVP Manager, or create a new one.":"interface.messages.photo_sharing_drive_folder_help","The Google Drive folder could not be opened, created, or saved.":"interface.messages.photo_sharing_drive_folder_failed","Google Drive preview. Folder choices are simulated.":"interface.messages.photo_sharing_drive_preview_notice","Browse server folders":"interface.messages.photo_sharing_browse_server","Up one level":"interface.messages.photo_sharing_parent_folder","Use this folder":"interface.messages.photo_sharing_use_folder","Folder name":"interface.messages.photo_sharing_folder_name","New folder":"interface.messages.photo_sharing_new_folder","That folder already exists.":"interface.messages.photo_sharing_folder_exists","Could not open or create that folder.":"interface.messages.photo_sharing_folder_failed","Install and verify":"interface.messages.photo_sharing_install_verify","Local photo storage is ready.":"interface.messages.photo_sharing_local_ready","Set up local photo storage":"interface.messages.photo_sharing_local_setup","Local Photo Sharing":"interface.messages.photo_sharing_local_setup_title","Optional. Sign in as an administrator to choose or create the server folder for photos.":"interface.messages.photo_sharing_local_setup_help","Direct Disk":"interface.messages.photo_sharing_plan_direct_disk","Permanently deletes the Direct Disk copy.":"interface.messages.photo_sharing_storage_remove_disk_hint","Direct Disk cleanup pending":"interface.messages.photo_sharing_storage_disk_cleanup_status","Enabled storage providers":"interface.messages.photo_sharing_plan_providers","Storage plan":"interface.messages.photo_sharing_plan_title","New originals upload here.":"interface.messages.photo_sharing_plan_upload_destination_help","Storage approach":"interface.messages.photo_sharing_plan_approach","Enable another provider to copy or move originals automatically.":"interface.messages.photo_sharing_plan_one_provider","Keep in default storage":"interface.messages.photo_sharing_plan_keep","Keep the original at the upload destination.":"interface.messages.photo_sharing_plan_keep_help","Copy on approval":"interface.messages.photo_sharing_plan_copy_approval","Copy approved originals to the selected destinations.":"interface.messages.photo_sharing_plan_copy_approval_help","Copy after upload":"interface.messages.photo_sharing_plan_copy_upload","Copy originals as soon as the upload is verified.":"interface.messages.photo_sharing_plan_copy_upload_help","Move on approval":"interface.messages.photo_sharing_plan_move_approval","Move approved originals to one destination after verification.":"interface.messages.photo_sharing_plan_move_approval_help","Copy destinations":"interface.messages.photo_sharing_plan_copy_destinations","Move destination":"interface.messages.photo_sharing_plan_move_destination","Where each original goes":"interface.messages.photo_sharing_plan_route","On upload":"interface.messages.photo_sharing_plan_on_upload","On approval":"interface.messages.photo_sharing_plan_on_approval","After upload verification":"interface.messages.photo_sharing_plan_upload_verified","Move to {to}.":"interface.messages.photo_sharing_plan_move_to","Copy to {to}.":"interface.messages.photo_sharing_plan_copy_to","Verify the destination copy before removing the original from {provider}. Keep the thumbnail.":"interface.messages.photo_sharing_plan_verify_move","Keep the original in {provider}.":"interface.messages.photo_sharing_plan_keep_at","Enable at least one storage provider.":"interface.messages.photo_sharing_plan_choose_provider","Choose at least one copy destination.":"interface.messages.photo_sharing_plan_choose_target","Writable · {folder}":"interface.messages.photo_sharing_plan_writable_at","Requires a configured writable disk.":"interface.messages.photo_sharing_plan_disk_unavailable","Used for":"interface.messages.photo_sharing_provider_used_for","Default uploads":"interface.messages.photo_sharing_provider_default_uploads","Manual moves only":"interface.messages.photo_sharing_provider_manual_moves","Change in Collection":"interface.messages.photo_sharing_provider_change_collection","Reconnect needed":"interface.messages.photo_sharing_provider_drive_reconnect_needed","Folder needed":"interface.messages.photo_sharing_provider_drive_choose_folder","Folder unavailable":"interface.messages.photo_sharing_provider_drive_folder_unavailable","Reconnect Google Drive to use the selected folder.":"interface.messages.photo_sharing_provider_drive_reconnect_help","RSVP cannot access the selected Google Drive folder. Choose a folder you can access.":"interface.messages.photo_sharing_provider_drive_folder_help","Use the OAuth client and Google account already connected to RSVP.":"interface.messages.photo_sharing_provider_drive_existing_client","This Google account cannot access every folder used by RSVP. Reconnect with the Google account that owns those folders.":"interface.messages.photo_sharing_provider_drive_reconnect_folder_failed","Remove Google Drive from the storage plan in Collection before disconnecting.":"interface.messages.photo_sharing_provider_drive_disconnect_plan","Move or remove photos that use Google Drive before disconnecting.":"interface.messages.photo_sharing_provider_drive_disconnect_photos","Open in Drive":"interface.messages.photo_sharing_provider_open_in_drive","Reconnect Google Drive":"interface.messages.photo_sharing_provider_reconnect_drive","Change folder":"interface.messages.photo_sharing_provider_change_folder","Manage connection":"interface.messages.photo_sharing_provider_manage_connection","Folder scan":"interface.messages.photo_sharing_provider_drive_scan_title","Google storage":"interface.messages.photo_sharing_provider_drive_quota_title","{size} total":"interface.messages.photo_sharing_provider_drive_quota_total","Used":"interface.messages.photo_sharing_provider_drive_quota_used","Unlimited":"interface.messages.photo_sharing_provider_drive_quota_unlimited","Google storage used":"interface.messages.photo_sharing_provider_drive_quota_progress","{used} of {total} used":"interface.messages.photo_sharing_provider_drive_quota_progress_value","Storage usage is unavailable.":"interface.messages.photo_sharing_provider_drive_quota_unavailable","Connect Google Drive to see storage usage.":"interface.messages.photo_sharing_provider_drive_quota_connect","Reconnect Google Drive to see storage usage.":"interface.messages.photo_sharing_provider_drive_quota_reconnect","Shared across Google services. Workspace accounts may share storage with their organization.":"interface.messages.photo_sharing_provider_drive_quota_shared","Scan folder":"interface.messages.photo_sharing_provider_drive_scan_folder","Last scan · {at}":"interface.messages.photo_sharing_provider_drive_last_scan","No scan yet":"interface.messages.photo_sharing_provider_drive_no_scan","Review recoverable":"interface.messages.photo_sharing_provider_drive_review","Add recovered files to Photo Review":"interface.messages.photo_sharing_provider_drive_recovery_title","Hide scan results":"interface.messages.photo_sharing_provider_hide_scan_results","Review scan results":"interface.messages.photo_sharing_provider_scan_results","Linked":"interface.messages.photo_sharing_provider_scan_linked","Recoverable":"interface.messages.photo_sharing_provider_scan_recoverable","Unlinked":"interface.messages.photo_sharing_provider_scan_unmatched","Missing or inaccessible":"interface.messages.photo_sharing_provider_scan_missing","Writable":"interface.messages.photo_sharing_provider_disk_writable","Configured folder":"interface.messages.photo_sharing_provider_disk_folder","Host":"interface.messages.photo_sharing_provider_disk_host","Storage check":"interface.messages.photo_sharing_provider_disk_check_title","Check storage":"interface.messages.photo_sharing_provider_disk_check","Checking storage…":"interface.messages.photo_sharing_provider_disk_checking","Write, read, and remove a small test file.":"interface.messages.photo_sharing_provider_disk_check_help","Test file written, read, and removed successfully.":"interface.messages.photo_sharing_provider_disk_check_done","RSVP could not complete the storage check. Check that the host is online and the configured folder is writable.":"interface.messages.photo_sharing_provider_disk_check_failed","Shared with other services on this host.":"interface.messages.photo_sharing_provider_disk_shared_space","Available disk space":"interface.messages.photo_sharing_provider_available_disk","Last checked":"interface.messages.photo_sharing_provider_last_checked","Self-hosted Supabase":"interface.messages.photo_sharing_provider_supabase_self_hosted","Photo bucket":"interface.messages.photo_sharing_provider_photo_bucket","Storage usage":"interface.messages.photo_sharing_provider_storage_usage","View Supabase usage":"interface.messages.photo_sharing_provider_view_supabase_usage","Photo bucket usage":"interface.messages.photo_sharing_provider_photo_bucket_usage","Loading usage…":"interface.messages.photo_sharing_provider_loading_usage","{size} · {count} object":"interface.messages.photo_sharing_provider_bucket_size_single","{size} · {count} objects":"interface.messages.photo_sharing_provider_bucket_size","Private photo bucket":"interface.messages.photo_sharing_plan_private_bucket","Default storage":"interface.messages.photo_sharing_default_storage","Keep originals and thumbnails in your private Supabase bucket.":"interface.messages.photo_sharing_collection_supabase_description","Keep originals in Supabase. When you approve a photo, RSVP also copies it to the selected Google Drive folder.":"interface.messages.photo_sharing_collection_drive_copy_description","Upload originals straight to the selected Google Drive folder. Thumbnails stay in Supabase.":"interface.messages.photo_sharing_collection_drive_only_description","New guest uploads use this destination.":"interface.messages.photo_sharing_default_storage_help","Open Google Drive":"interface.messages.photo_sharing_open_drive","Storage provider":"interface.messages.photo_sharing_storage_provider","Local storage":"interface.messages.photo_sharing_local_storage","Local directory":"interface.messages.photo_sharing_local_directory","Set a private directory on the RSVP server.":"interface.messages.photo_sharing_local_directory_help","Use suggested directory":"interface.messages.photo_sharing_suggested_directory","Test destination":"interface.messages.photo_sharing_test_destination","Directory path looks valid in this preview.":"interface.messages.photo_sharing_local_directory_valid","Enter an absolute directory path on this server, outside the website directory.":"interface.messages.photo_sharing_local_directory_invalid","Your responses":"interface.messages.your_responses","RSVP confirmed":"interface.messages.guest_rsvp_confirmed","Food confirmed":"interface.messages.guest_food_confirmed","Food interest confirmed":"interface.messages.guest_food_interest_confirmed","No food contribution":"interface.messages.guest_no_food_contribution","Response display":"interface.messages.response_display","Collapse completed responses":"interface.messages.collapse_completed_responses","Completed RSVP and food details appear under Your responses in the local preview.":"interface.messages.collapse_completed_responses_preview_help","Your photos are saved to the private folder on this VM. Sample photos are simulated.":"interface.messages.photo_sharing_guest_local_help","Uploading photos…":"interface.messages.photo_sharing_guest_uploading","Preparing photo {current} of {total}…":"interface.messages.photo_sharing_upload_preparing","Uploading photo {current} of {total}…":"interface.messages.photo_sharing_upload_transferring","Verifying photo {current} of {total}…":"interface.messages.photo_sharing_upload_verifying","Photo {current} of {total} queued":"interface.messages.photo_sharing_upload_queued","Photo {current} of {total} waiting for retry":"interface.messages.photo_sharing_upload_paused","Photo {current} of {total} uploaded":"interface.messages.photo_sharing_upload_uploaded","Photo {current} of {total} failed":"interface.messages.photo_sharing_upload_failed_item","Retry upload":"interface.messages.photo_sharing_retry_upload","Dismiss remaining uploads":"interface.messages.photo_sharing_dismiss_upload","Thumbnail queued":"interface.messages.photo_sharing_thumbnail_queued","Building thumbnail…":"interface.messages.photo_sharing_thumbnail_building","Thumbnail failed":"interface.messages.photo_sharing_thumbnail_failed_item","Retry thumbnail":"interface.messages.photo_sharing_retry_thumbnail","Photos shared with the organizers ({count}).":"interface.messages.photo_sharing_guest_saved","{count} photos saved to the local VM.":"interface.messages.photo_sharing_guest_local_saved","Photo upload failed. Please try again.":"interface.messages.photo_sharing_guest_upload_failed","An image exceeds the upload size limit.":"interface.messages.photo_sharing_guest_upload_too_large","The local VM can write to this destination.":"interface.messages.photo_sharing_local_directory_writable","The local VM could not write to this destination.":"interface.messages.photo_sharing_local_directory_unavailable","Local upload test. Photos selected from your device are saved to the VM.":"interface.messages.photo_sharing_local_test","Your photos are saved to the private folder on this VM.":"interface.messages.photo_sharing_guest_installed_help","Photo appearance":"interface.messages.photo_appearance","Resolution":"interface.messages.photo_sharing_review_resolution","Size":"interface.messages.photo_sharing_review_size","Clear completed":"interface.messages.photo_activity_clear_completed","{count}/{total} photos":"interface.messages.photo_activity_progress_count","Waiting to retry automatically…":"interface.messages.photo_sharing_guest_session_waiting","Repair":"interface.messages.photo_sharing_repair_action","Recover originals that finished transferring and retry missing thumbnails. Recovered photos will appear as pending.":"interface.messages.photo_sharing_repair_description","Checking for recoverable uploads…":"interface.messages.photo_sharing_repair_running","Uploads recovered · {count}":"interface.messages.photo_sharing_repair_recovered","Uploads skipped · {count}":"interface.messages.photo_sharing_repair_skipped","Uploads that could not be recovered · {count}":"interface.messages.photo_sharing_repair_failed","Thumbnail retries queued · {count}":"interface.messages.photo_sharing_repair_thumbnails","No uploads or thumbnails needed repair.":"interface.messages.photo_sharing_repair_empty","Could not finish checking uploads. Try Repair again.":"interface.messages.photo_sharing_repair_unavailable","Uploads":"interface.messages.photo_sharing_uploads_title","Event upload limits":"interface.messages.photo_sharing_uploads_event_limits","Applies across this event":"interface.messages.photo_sharing_uploads_event_scope","Guest parallel uploads":"interface.messages.photo_sharing_uploads_guest_parallel","Per guest browser. Uploads pause and retry when rate limited.":"interface.messages.photo_sharing_uploads_guest_help","Maximum file size":"interface.messages.photo_sharing_uploads_max_size","Per photo sent to storage, for guests and organizers.":"interface.messages.photo_sharing_uploads_size_help","Photo preparation":"interface.messages.photo_sharing_upload_preparation_title","Guest and organizer photos are prepared on the device before upload.":"interface.messages.photo_sharing_upload_preparation_scope","Convert HEIC to JPEG":"interface.messages.photo_sharing_upload_preparation_convert","Select iPhone camera photos directly.":"interface.messages.photo_sharing_upload_preparation_convert_help","Resize oversized photos":"interface.messages.photo_sharing_upload_preparation_resize","Compress first, then reduce dimensions if needed.":"interface.messages.photo_sharing_upload_preparation_resize_help","Organizer uploads":"interface.messages.photo_sharing_uploads_organizer","Saved in this browser for each provider":"interface.messages.photo_sharing_uploads_organizer_scope","Organizer parallel uploads":"interface.messages.photo_sharing_uploads_organizer_parallel","{count} at a time":"interface.messages.photo_sharing_uploads_at_a_time","Auto · {count} at a time":"interface.messages.photo_sharing_uploads_auto","Measures this browser’s transfer speed to the selected provider.":"interface.messages.photo_sharing_uploads_bandwidth_help","Show all {count} measurements":"interface.messages.photo_sharing_uploads_measurements","Changes discarded.":"interface.messages.photo_sharing_uploads_discarded","Converted to JPEG":"interface.messages.photo_sharing_upload_preparation_converted","Resized to fit":"interface.messages.photo_sharing_upload_preparation_resized","Converted and resized":"interface.messages.photo_sharing_upload_preparation_both","Over the {limit} MiB limit":"interface.messages.photo_sharing_upload_preparation_over_limit","Couldn’t prepare this photo.":"interface.messages.photo_sharing_guest_session_prepare_failed"}'::jsonb$$;


--
-- Name: valid_guest_design(jsonb); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.valid_guest_design(design jsonb) RETURNS boolean
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $_$
DECLARE mode text;k text;
BEGIN
 IF design IS NULL THEN RETURN true;END IF;
 IF jsonb_typeof(design)<>'object' OR octet_length(design::text)>2048 OR (SELECT count(*) FROM jsonb_object_keys(design))<>5
 OR NOT(design ?& ARRAY['dark','light','opacity','darken','position']) OR jsonb_typeof(design->'position') IS DISTINCT FROM 'string' OR design->>'position' NOT IN ('top','center','bottom') THEN RETURN false;END IF;
 IF jsonb_typeof(design->'opacity')<>'number' OR (design->>'opacity')::numeric NOT BETWEEN 35 AND 100 OR (design->>'opacity')::numeric<>trunc((design->>'opacity')::numeric)
 OR jsonb_typeof(design->'darken')<>'number' OR (design->>'darken')::numeric NOT BETWEEN 0 AND 70 OR (design->>'darken')::numeric<>trunc((design->>'darken')::numeric) THEN RETURN false;END IF;
 FOREACH mode IN ARRAY ARRAY['dark','light'] LOOP
  IF jsonb_typeof(design->mode)<>'object' OR (SELECT count(*) FROM jsonb_object_keys(design->mode))<>3 OR NOT(design->mode ?& ARRAY['box','text','button']) THEN RETURN false;END IF;
  FOREACH k IN ARRAY ARRAY['box','text','button'] LOOP IF jsonb_typeof(design->mode->k)<>'string' OR design->mode->>k !~ '^#[a-fA-F0-9]{6}$' THEN RETURN false;END IF;END LOOP;
 END LOOP;
 RETURN true;
EXCEPTION WHEN others THEN RETURN false;
END $_$;


--
-- Name: valid_notification_preferences(jsonb); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.valid_notification_preferences(p jsonb) RETURNS boolean
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE scope text;policy jsonb;
BEGIN
 IF p IS NULL THEN RETURN true;END IF;
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' THEN RETURN false;END IF;
 IF (SELECT count(*) FROM jsonb_object_keys(p))<>2 OR NOT(p?'admin' AND p?'guest') THEN RETURN false;END IF;
 FOREACH scope IN ARRAY ARRAY['admin','guest'] LOOP
  policy:=p->scope;
  IF jsonb_typeof(policy) IS DISTINCT FROM 'object' THEN RETURN false;END IF;
  IF (SELECT count(*) FROM jsonb_object_keys(policy))<>(2 + CASE WHEN policy?'autoDismiss' THEN 1 ELSE 0 END + CASE WHEN policy?'showTimestamp' THEN 1 ELSE 0 END) OR jsonb_typeof(policy->'preset') IS DISTINCT FROM 'string' OR policy->>'preset' NOT IN ('all','errors','custom') OR jsonb_typeof(policy->'types') IS DISTINCT FROM 'array' THEN RETURN false;END IF;
  IF policy?'autoDismiss' AND jsonb_typeof(policy->'autoDismiss') IS DISTINCT FROM 'boolean' THEN RETURN false;END IF;
  IF policy?'showTimestamp' AND jsonb_typeof(policy->'showTimestamp') IS DISTINCT FROM 'boolean' THEN RETURN false;END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(policy->'types') t WHERE jsonb_typeof(t) IS DISTINCT FROM 'string' OR t#>>'{}' NOT IN ('info','success','warning','error')) OR (SELECT count(*) FROM jsonb_array_elements(policy->'types'))<>(SELECT count(DISTINCT value) FROM jsonb_array_elements(policy->'types')) THEN RETURN false;END IF;
 END LOOP;
 RETURN true;
END $$;


--
-- Name: valid_permissions(jsonb); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.valid_permissions(p jsonb) RETURNS boolean
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE k text;v jsonb;
BEGIN
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(p))<>6 OR coalesce(p->>'preset','') NOT IN ('full','view','custom') OR jsonb_typeof(p->'sections') IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(p->'sections'))<>8 THEN RETURN false;END IF;
 FOREACH k IN ARRAY ARRAY['venues','households','food','other','invites','languages','settings','administrators'] LOOP IF coalesce(p->'sections'->>k,'') NOT IN ('none','view','edit') THEN RETURN false;END IF;END LOOP;
 FOREACH k IN ARRAY ARRAY['sendInvites','exportBackup','restoreBackup','revokeSessions'] LOOP IF jsonb_typeof(p->k) IS DISTINCT FROM 'boolean' THEN RETURN false;END IF;END LOOP;
 IF p->>'preset' IN ('full','view') AND p<>app_private.permission_preset(p->>'preset') THEN RETURN false;END IF;
 IF p->'sections'->>'invites'='none' AND (p->>'sendInvites')::boolean THEN RETURN false;END IF;
 IF p->'sections'->>'administrators'='none' AND (p->>'revokeSessions')::boolean THEN RETURN false;END IF;
 RETURN true;
END $$;


--
-- Name: valid_planning_configuration(jsonb); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.valid_planning_configuration(config jsonb) RETURNS boolean
    LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER
    SET search_path TO ''
    AS $_$
DECLARE item jsonb; group_id text; ids text[]:=ARRAY[]::text[];
BEGIN
 IF jsonb_typeof(config) IS DISTINCT FROM 'object' OR octet_length(config::text)>65536
  OR jsonb_typeof(config->'groups') IS DISTINCT FROM 'array'
  OR jsonb_typeof(config->'labels') IS DISTINCT FROM 'object'
  OR NOT app_private.valid_planning_names(config->'labels'->'households')
  OR NOT app_private.valid_planning_names(config->'labels'->'guests') THEN RETURN false;END IF;
 IF jsonb_array_length(config->'groups') NOT BETWEEN 1 AND 40 THEN RETURN false;END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(config->'groups') LOOP
  group_id:=item->>'id';
  IF group_id IS NULL OR group_id !~ '^[a-z][a-z0-9_]{0,63}$' OR group_id=ANY(ids)
   OR NOT app_private.valid_planning_names(item->'names') OR item->'names'->>'en' IS NULL THEN RETURN false;END IF;
  ids:=array_append(ids,group_id);
 END LOOP;
 RETURN true;
END $_$;


--
-- Name: valid_planning_names(jsonb); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.valid_planning_names(names jsonb) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $_$
 SELECT CASE WHEN jsonb_typeof(names)='object' THEN NOT EXISTS(
  SELECT 1 FROM jsonb_each(names) AS name(code,value)
  WHERE code !~ '^[A-Za-z0-9-]{2,16}$' OR jsonb_typeof(value)<>'string'
   OR length(btrim(value#>>'{}')) NOT BETWEEN 1 AND 140
 ) ELSE false END
$_$;


--
-- Name: valid_primary_contact_delivery(text, text, text); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.valid_primary_contact_delivery(p_type text, p_method text, p_value text) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $_$
 SELECT coalesce(
  (p_type='email' AND p_method='email' AND btrim(p_value) ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$')
  OR (p_type='phone' AND p_method IN ('sms','whatsapp') AND btrim(p_value) ~ '^[+]?[0-9 .()/-]+$'
   AND length(regexp_replace(p_value,'[^0-9]','','g'))>=5),false);
$_$;


--
-- Name: validate_backup(jsonb); Type: FUNCTION; Schema: app_private; Owner: -
--

-- Verify exact closure before restore disables application triggers. Check each
-- unique JPEG once and validate every crop/name against its decoded dimensions.
CREATE FUNCTION app_private.validate_backup_snapshots(tables jsonb, verify_objects boolean) RETURNS void
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
DECLARE snapshots jsonb:=tables->'app_private.invitation_snapshots';
 item jsonb;image jsonb;key text;picture_info jsonb:='{}';info jsonb;d integer[];
BEGIN
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(snapshots) s
   WHERE coalesce(s->>'id','') !~ '^[a-f0-9]{64}$'
    OR s->>'kind' IS NULL OR s->>'kind' NOT IN ('picture','template')
    OR (s->>'kind'='picture' AND jsonb_typeof(s->'content') IS DISTINCT FROM 'string')
    OR (s->>'kind'='template' AND (jsonb_typeof(s->'content') IS DISTINCT FROM 'object'
      OR jsonb_typeof(s->'content'->'versions') IS DISTINCT FROM 'object')))
   OR EXISTS(SELECT 1 FROM jsonb_array_elements(snapshots) s GROUP BY s->>'id' HAVING count(*)>1)
 THEN RAISE EXCEPTION 'Invalid invitation snapshot manifest';END IF;

 IF EXISTS(SELECT 1 FROM app_private.backup_snapshot_refs(tables,snapshots) r
   FULL JOIN jsonb_array_elements(snapshots) s ON (s->>'id',s->>'kind')=(r.id,r.kind)
   WHERE r.id IS NULL OR s IS NULL)
 THEN RAISE EXCEPTION 'Missing, mismatched or unused invitation snapshot';END IF;

 FOR image IN SELECT value FROM app_private.backup_snapshot_images(tables,snapshots) value LOOP
  IF image IS NULL OR image='null'::jsonb THEN CONTINUE;END IF;
  IF jsonb_typeof(image) IS DISTINCT FROM 'object'
    OR jsonb_typeof(image->'picture_ref') IS DISTINCT FROM 'string'
    OR coalesce(image->>'picture_ref','') !~ '^[a-f0-9]{64}$'
    OR (image - ARRAY['picture_ref','name','crop'])<>'{}'::jsonb
  THEN RAISE EXCEPTION 'Invalid invitation picture reference';END IF;
 END LOOP;
 IF NOT verify_objects THEN RETURN;END IF;

 FOR item IN SELECT value FROM jsonb_array_elements(snapshots) LOOP
  key:=item->>'id';
  IF key IS DISTINCT FROM app_private.invitation_snapshot_id(item->>'kind',item->'content') THEN
   RAISE EXCEPTION 'Invitation snapshot checksum mismatch';
  END IF;
  IF item->>'kind'='picture' THEN
   picture_info:=picture_info||jsonb_build_object(key,jsonb_build_array(
    app_private.private_jpeg_dimensions(item->>'content'),octet_length((item->'content')::text)));
  END IF;
 END LOOP;
 FOR image IN SELECT value FROM app_private.backup_snapshot_images(tables,snapshots) value LOOP
  IF image IS NULL OR image='null'::jsonb THEN CONTINUE;END IF;
  info:=picture_info->(image->>'picture_ref');
  d:=ARRAY(SELECT x::integer FROM jsonb_array_elements_text(info->0) x);
  PERFORM app_private.validate_invitation_picture_metadata(image,d);
  -- Account for the expanded "image" field without materializing its bytes again.
  IF octet_length((image-'picture_ref')::text)+(info->>1)::integer+11>2000000 THEN
   RAISE EXCEPTION 'Choose a JPEG under 1.4 MB.';
  END IF;
 END LOOP;
END $$;


--
CREATE FUNCTION app_private.validate_backup(b jsonb, verify_checksum boolean) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
DECLARE t text;row jsonb;k text;cols text[];payload jsonb:=b->'payload';n bigint:=0;album jsonb;
BEGIN
 IF b->>'format' IS DISTINCT FROM 'rsvp-application-backup' OR b->>'version' IS DISTINCT FROM '3' OR jsonb_typeof(payload) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Unsupported backup format or version';END IF;
 IF payload->>'schema_version' IS DISTINCT FROM '20261114034908' THEN RAISE EXCEPTION 'Backup schema version does not match. Export a new application backup from the current version.';END IF;
 IF octet_length(b::text)>20971520 THEN RAISE EXCEPTION 'Backup exceeds 20 MB';END IF;
 IF verify_checksum AND b->>'checksum' IS DISTINCT FROM encode(sha256(convert_to(payload::text,'UTF8')),'hex') THEN RAISE EXCEPTION 'Backup checksum mismatch';END IF;
 IF jsonb_typeof(payload->'tables') IS DISTINCT FROM 'object' OR jsonb_typeof(payload->'columns') IS DISTINCT FROM 'object' OR jsonb_typeof(payload->'counts') IS DISTINCT FROM 'object' OR jsonb_typeof(payload->'identities') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Incomplete backup manifest';END IF;
 IF (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(payload->'tables') x) IS DISTINCT FROM (SELECT array_agg(x ORDER BY x) FROM unnest(app_private.backup_tables()) x) THEN RAISE EXCEPTION 'Backup table set does not match this application';END IF;
 FOREACH t IN ARRAY app_private.backup_tables() LOOP
  IF payload->'columns'->t IS DISTINCT FROM app_private.backup_columns(t) THEN RAISE EXCEPTION 'Schema mismatch for %. Install matching application migrations first',t;END IF;
  IF jsonb_typeof(payload->'tables'->t) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid table data: %',t;END IF;
  IF payload->'counts'->>t IS DISTINCT FROM jsonb_array_length(payload->'tables'->t)::text THEN RAISE EXCEPTION 'Row count mismatch: %',t;END IF;
  SELECT array_agg(col->>'name') INTO cols FROM jsonb_array_elements(payload->'columns'->t) col;
  FOR row IN SELECT value FROM jsonb_array_elements(payload->'tables'->t) LOOP
   IF jsonb_typeof(row) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(row))<>cardinality(cols) THEN RAISE EXCEPTION 'Missing fields in %',t;END IF;
   FOR k IN SELECT jsonb_object_keys(row) LOOP IF NOT k=ANY(cols) THEN RAISE EXCEPTION 'Unknown field in %',t;END IF;END LOOP;
  END LOOP;
  n:=n+jsonb_array_length(payload->'tables'->t);
 END LOOP;
 IF jsonb_array_length(payload->'tables'->'public.event_settings')<>1 THEN RAISE EXCEPTION 'Exactly one event settings record is required';END IF;
 album:=payload#>'{tables,public.event_settings,0,invitation_picture_album}';
 IF jsonb_typeof(album) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid backup invitation picture album';END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(album) entry WHERE entry->'picture' ? 'picture_ref') THEN
  RAISE EXCEPTION 'Backup invitation picture album requires inline images';
 END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(payload->'identities') u WHERE nullif(u->>'id','') IS NULL OR nullif(u->>'email','') IS NULL)
 OR (SELECT count(*) FROM jsonb_array_elements(payload->'identities'))<>(SELECT count(DISTINCT u->>'id') FROM jsonb_array_elements(payload->'identities') u) THEN RAISE EXCEPTION 'Invalid identity manifest';END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(payload->'tables'->'public.households') h WHERE nullif(h->>'primary_guest_id','') IS NOT NULL AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(payload->'tables'->'public.guests') g WHERE g->>'id'=h->>'primary_guest_id' AND g->>'is_child'='false' AND (g->>'archived_at') IS NULL)) THEN RAISE EXCEPTION 'Invalid primary guest in backup';END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(payload->'tables'->'public.households') h
  JOIN jsonb_array_elements(payload->'tables'->'public.household_contacts') c ON c->>'household_id'=h->>'id'
  WHERE c->>'is_household_primary'='true' AND h->>'primary_guest_id' IS NOT NULL
 ) THEN RAISE EXCEPTION 'Multiple primary contacts in backup';END IF;

  IF NOT app_private.valid_planning_configuration((payload->'tables'->'public.event_settings'->0->'planning_config'))
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(payload->'tables'->'public.households') h WHERE NOT EXISTS(
     SELECT 1 FROM jsonb_array_elements((payload->'tables'->'public.event_settings'->0->'planning_config')->'groups') g
     WHERE g->>'id'=h->>'planning_group_id'
    )) THEN RAISE EXCEPTION 'Invalid household groups in backup';END IF;

 IF EXISTS(SELECT 1 FROM jsonb_array_elements(payload->'tables'->'public.relation_groups') r WHERE r->>'planning_group_id' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(payload->'tables'->'public.event_settings'->0->'planning_config'->'groups') g WHERE g->>'id'=r->>'planning_group_id'))
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(payload->'tables'->'public.households') h JOIN jsonb_array_elements(payload->'tables'->'public.relation_groups') r ON r->>'id'=h->>'relation_group_id' WHERE r->>'planning_group_id' IS NOT NULL AND r->>'planning_group_id'<>h->>'planning_group_id') THEN RAISE EXCEPTION 'Invalid relational group scope in backup';END IF;
 PERFORM app_private.validate_guest_interface_modes(payload->'tables'->'public.event_settings'->0->'guest_interface_modes',ARRAY(SELECT value->>'language_code' FROM jsonb_array_elements(payload->'tables'->'public.event_languages')));
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(payload->'tables'->'public.message_templates') x WHERE x->>'template_key' LIKE 'invitation:%' GROUP BY x->>'template_key' HAVING count(DISTINCT x->>'template_name')<>1 OR count(DISTINCT (x->'delivery_channels')::text)<>1) THEN RAISE EXCEPTION 'Inconsistent named invitation template';END IF;
 PERFORM app_private.validate_backup_snapshots(payload->'tables',verify_checksum);
 PERFORM app_private.validate_food_category_tree(payload->'tables'->'public.food_categories'); PERFORM app_private.validate_backup_selection(payload); RETURN jsonb_build_object('selection',payload->'selection','rows',n,'counts',payload->'counts','event_name',payload->'tables'->'public.event_settings'->0->>'event_name','created_at',payload->>'created_at');
END $$;


--
-- Name: validate_backup(jsonb); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.validate_backup(b jsonb) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
 SELECT app_private.validate_backup(b,true)
$$;


--
-- Name: validate_backup_selection(jsonb); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.validate_backup_selection(payload jsonb) RETURNS void
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
DECLARE selection jsonb:=payload->'selection'; canonical jsonb;t text;sections text[];
BEGIN
 IF jsonb_typeof(selection) IS DISTINCT FROM 'object' OR jsonb_typeof(selection->'sections') IS DISTINCT FROM 'array'
 OR jsonb_typeof(selection->'include_logs') IS DISTINCT FROM 'boolean' OR (SELECT count(*) FROM jsonb_object_keys(selection))<>3
 THEN RAISE EXCEPTION 'Invalid backup selection manifest';END IF;
 sections:=ARRAY(SELECT jsonb_array_elements_text(selection->'sections'));
 canonical:=app_private.backup_selection(selection->>'mode',sections,(selection->>'include_logs')::boolean);
 IF selection IS DISTINCT FROM canonical THEN RAISE EXCEPTION 'Invalid backup selection dependencies';END IF;
 FOREACH t IN ARRAY app_private.backup_tables() LOOP
  IF NOT t=ANY(app_private.backup_selected_tables(selection)) AND jsonb_array_length(payload->'tables'->t)<>0
  THEN RAISE EXCEPTION 'Backup contains an excluded section or activity log: %',t;END IF;
 END LOOP;
 IF selection->>'mode'='template' AND (
  EXISTS(SELECT 1 FROM jsonb_array_elements(payload->'tables'->'public.households') h WHERE h->>'invite_code' IS NOT NULL)
  OR ('drafts'=ANY(sections) AND EXISTS(SELECT 1 FROM jsonb_array_elements(payload->'tables'->'public.invitation_send_queue') d
   WHERE d->>'status' IS DISTINCT FROM 'draft' OR num_nonnulls(d->>'created_by',d->>'invitation_code_snapshot',d->>'handed_to_shortcuts_at',
    d->>'shortcuts_processed_at',d->>'verified_sent_at',d->>'shortcuts_error',d->>'shortcuts_attempt_id',d->>'shortcuts_batch_id')<>0))
 )
 THEN RAISE EXCEPTION 'Partial backup contains delivery history or an invitation code';END IF;
 IF selection->>'mode'='template' AND NOT 'wording'=ANY(sections) THEN
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(payload->'tables'->'public.message_templates') x
   WHERE CASE WHEN x->>'template_key'='invitation' OR x->>'template_key' LIKE 'invitation:%'
    THEN NOT 'invitation_templates'=ANY(sections) ELSE NOT 'language_text'=ANY(sections) END)
  THEN RAISE EXCEPTION 'Backup contains an excluded message template';END IF;
  -- Legacy format 3 files carried the album as event settings even for older sections.
  IF sections && ARRAY['language_text','invitation_templates','drafts'] AND NOT 'picture_album'=ANY(sections)
   AND jsonb_array_length(payload#>'{tables,public.event_settings,0,invitation_picture_album}')<>0
  THEN RAISE EXCEPTION 'Backup contains the excluded invitation picture album';END IF;
 END IF;
 IF NOT (selection->>'include_logs')::boolean AND
 (coalesce(payload->'sign_in_log_reference','[]')<>'[]'::jsonb OR coalesce(payload->'administrator_reference','[]')<>'[]'::jsonb)
 THEN RAISE EXCEPTION 'Backup contains excluded administrator history';END IF;
END $$;


--
-- Name: validate_food_category_tree(jsonb); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.validate_food_category_tree(p_categories jsonb) RETURNS void
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
DECLARE invalid boolean;
BEGIN
 IF EXISTS(SELECT 1 FROM jsonb_populate_recordset(NULL::public.food_categories,p_categories) c GROUP BY id HAVING id IS NULL OR count(*)>1) THEN RAISE EXCEPTION 'Food category hierarchy contains duplicate or missing IDs';END IF;
 WITH RECURSIVE categories AS (SELECT id,parent_id FROM jsonb_populate_recordset(NULL::public.food_categories,p_categories)),
 reachable(id,depth) AS (SELECT id,1 FROM categories WHERE parent_id IS NULL UNION ALL SELECT c.id,p.depth+1 FROM categories c JOIN reachable p ON c.parent_id=p.id WHERE p.depth<9)
 SELECT (SELECT count(*) FROM categories)<>(SELECT count(DISTINCT id) FROM reachable) OR EXISTS(SELECT 1 FROM reachable WHERE depth>8) OR (SELECT count(*) FROM categories)<>(SELECT count(DISTINCT id) FROM categories) INTO invalid;
 IF invalid THEN RAISE EXCEPTION 'Food category hierarchy must have valid parents, no cycles and at most 8 levels';END IF;
END $$;


--
-- Name: validate_food_item_settings(); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.validate_food_item_settings() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
 IF NEW.quantity_type NOT IN ('Batch(s)','Piece(s)','Tray(s)','Packet(s)','Kg','Grams')
 AND NOT EXISTS(SELECT 1 FROM public.food_item_types WHERE name=NEW.quantity_type) THEN
  RAISE EXCEPTION 'Unknown food item type';
 END IF;
 IF EXISTS(SELECT 1 FROM unnest(NEW.venue_ids) AS selected(id)
   WHERE NOT EXISTS(SELECT 1 FROM public.event_locations WHERE id=selected.id)) THEN
  RAISE EXCEPTION 'Unknown food venue';
 END IF;
 RETURN NEW;
END $$;


--
-- Name: validate_private_jpeg(jsonb); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.private_jpeg_dimensions(image text) RETURNS integer[]
 LANGUAGE plpgsql IMMUTABLE SET search_path TO '' AS $_$
DECLARE data bytea;n integer;pos integer:=2;marker integer;len integer;w integer;h integer;
BEGIN
 IF image IS NULL OR length(image)>1900000 OR image !~ '^data:image/jpeg;base64,[A-Za-z0-9+/=]+$' THEN RAISE EXCEPTION 'Choose a JPEG under 1.4 MB.';END IF;
 BEGIN data:=decode(split_part(image,',',2),'base64');EXCEPTION WHEN others THEN RAISE EXCEPTION 'Invalid JPEG image.';END;
 n:=octet_length(data);IF n<12 OR n>1400000 OR get_byte(data,0)<>255 OR get_byte(data,1)<>216 OR get_byte(data,n-2)<>255 OR get_byte(data,n-1)<>217 THEN RAISE EXCEPTION 'Invalid JPEG image.';END IF;
 WHILE pos<n-3 LOOP
  IF get_byte(data,pos)<>255 THEN RAISE EXCEPTION 'Invalid JPEG image.';END IF;
  WHILE pos<n AND get_byte(data,pos)=255 LOOP pos:=pos+1;END LOOP;IF pos>=n THEN EXIT;END IF;
  marker:=get_byte(data,pos);pos:=pos+1;
  IF marker IN (217,218) THEN EXIT;END IF;
  IF marker=1 OR marker BETWEEN 208 AND 215 THEN CONTINUE;END IF;
  IF pos+1>=n THEN EXIT;END IF;len:=get_byte(data,pos)*256+get_byte(data,pos+1);
  IF len<2 OR pos+len>n THEN RAISE EXCEPTION 'Invalid JPEG image.';END IF;
  IF marker IN(192,193,194,195,197,198,199,201,202,203,205,206,207) THEN
   IF len<8 THEN RAISE EXCEPTION 'Invalid JPEG image.';END IF;
   h:=get_byte(data,pos+3)*256+get_byte(data,pos+4);w:=get_byte(data,pos+5)*256+get_byte(data,pos+6);EXIT;
  END IF;
  pos:=pos+len;
 END LOOP;
 IF w IS NULL OR h IS NULL OR w NOT BETWEEN 1 AND 12000 OR h NOT BETWEEN 1 AND 12000 OR w::bigint*h>40000000 THEN RAISE EXCEPTION 'JPEG dimensions are too large or invalid.';END IF;
 RETURN ARRAY[w,h];
END $_$;

CREATE FUNCTION app_private.validate_private_jpeg_crop(c jsonb,dimensions integer[]) RETURNS void
 LANGUAGE plpgsql IMMUTABLE SET search_path TO '' AS $_$
DECLARE key text;value numeric;w integer:=dimensions[1];h integer:=dimensions[2];
BEGIN
 IF jsonb_typeof(c) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid photo crop.';END IF;
 FOREACH key IN ARRAY ARRAY['x','y','width','height','sourceWidth','sourceHeight'] LOOP
  IF jsonb_typeof(c->key) IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'Invalid photo crop.';END IF;
  value:=(c->>key)::numeric;IF value<0 OR value<>trunc(value) OR value>12000 THEN RAISE EXCEPTION 'Invalid photo crop.';END IF;
 END LOOP;
 IF (c->>'sourceWidth')::integer<>w OR (c->>'sourceHeight')::integer<>h OR (c->>'width')::integer<1 OR (c->>'height')::integer<1 OR (c->>'x')::integer+(c->>'width')::integer>w OR (c->>'y')::integer+(c->>'height')::integer>h THEN RAISE EXCEPTION 'Invalid photo crop.';END IF;
END $_$;

CREATE FUNCTION app_private.validate_private_jpeg(background jsonb) RETURNS void
 LANGUAGE plpgsql IMMUTABLE SET search_path TO '' AS $$
BEGIN
 IF jsonb_typeof(background) IS DISTINCT FROM 'object' OR octet_length(background::text)>2000000
   OR length(coalesce(background->>'name',''))>180 THEN RAISE EXCEPTION 'Choose a JPEG under 1.4 MB.';END IF;
 PERFORM app_private.validate_private_jpeg_crop(background->'crop',app_private.private_jpeg_dimensions(background->>'image'));
END $$;


--
-- Name: add_household_guest(text, uuid, text, text, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.add_household_guest(p_code text, p_guest_id uuid, p_first_name text, p_last_name text, p_is_child boolean DEFAULT false) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
DECLARE h public.households; existing public.guests; deadline timestamptz;
BEGIN
 IF p_code IS NULL OR p_code !~ '^[A-HJ-NP-Z2-9]{8}$' OR p_guest_id IS NULL OR p_is_child IS NULL OR nullif(btrim(p_first_name),'') IS NULL OR length(p_first_name)>120 OR p_last_name IS NULL OR length(p_last_name)>120 THEN RAISE EXCEPTION 'Invalid guest details';END IF;
 IF NOT EXISTS(SELECT 1 FROM public.event_settings WHERE id=1 AND is_published) THEN RAISE EXCEPTION 'Event is not published' USING ERRCODE='42501';END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 SELECT * INTO h FROM public.households WHERE invite_code=p_code AND archived_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Invalid invitation';END IF;
 SELECT * INTO existing FROM public.guests WHERE id=p_guest_id;
 IF FOUND THEN
  IF existing.household_id<>h.id OR existing.archived_at IS NOT NULL OR existing.first_name<>btrim(p_first_name) OR coalesce(existing.last_name,'')<>btrim(p_last_name) OR existing.is_child<>p_is_child THEN RAISE EXCEPTION 'Guest request changed';END IF;
  RETURN app_private.guest_invitation(h);
 END IF;
 IF h.rsvp_state<>'open' OR EXISTS(SELECT 1 FROM public.rsvp_submissions WHERE household_id=h.id) THEN RAISE EXCEPTION 'Guests cannot be added after an RSVP submission';END IF;
 SELECT rsvp_deadline INTO deadline FROM public.event_settings WHERE id=1;
 IF deadline IS NOT NULL AND clock_timestamp()>deadline AND (h.late_submission_until IS NULL OR clock_timestamp()>h.late_submission_until) THEN RAISE EXCEPTION 'RSVP deadline passed';END IF;
 IF (SELECT count(*) FROM public.guests WHERE household_id=h.id AND archived_at IS NULL)>=20 THEN RAISE EXCEPTION 'Contact the organizer to add more guests';END IF;
 INSERT INTO public.guests(id,household_id,first_name,last_name,is_child,language) VALUES(p_guest_id,h.id,btrim(p_first_name),nullif(btrim(p_last_name),''),p_is_child,h.language);
 RETURN app_private.guest_invitation(h);
END $_$;


--
-- Name: admin_accept_invitation(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_accept_invitation(p_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE actor uuid; e text; i public.admin_invitations%ROWTYPE;
BEGIN
 actor:=app_private.require_live_session();
 -- Serialize membership additions with the existing last-admin/revocation guard.
 PERFORM pg_advisory_xact_lock(42319,11);
 SELECT lower(email) INTO e FROM auth.users WHERE id=actor AND email_confirmed_at IS NOT NULL;
 SELECT * INTO i FROM public.admin_invitations WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR e IS NULL OR i.email<>e OR i.status<>'pending' OR i.delivery_state<>'sent' OR i.expires_at<=clock_timestamp() OR NOT EXISTS(SELECT 1 FROM public.admins WHERE user_id=i.invited_by AND access_state='active' AND access_permissions->'sections'->>'administrators'='edit') THEN RAISE EXCEPTION 'No active invitation for this verified account' USING ERRCODE='42501';END IF;
 INSERT INTO public.admins(user_id,name,access_permissions) VALUES(actor,i.name,coalesce((SELECT permissions FROM app_private.pending_admin_permissions WHERE invitation_id=i.id),app_private.permission_preset('view'))) ON CONFLICT(user_id) DO NOTHING;
 IF FOUND THEN INSERT INTO public.admin_membership_audit(actor_id,subject_id,action,details) VALUES(i.invited_by,actor,'add',jsonb_build_object('name',i.name,'source','accepted_invitation'));END IF;
 UPDATE public.admin_invitations SET status='accepted',accepted_by=actor,accepted_at=clock_timestamp() WHERE id=i.id;
 INSERT INTO public.admin_invitation_audit(invitation_id,actor_user_id,action,email) VALUES(i.id,actor,'invitation_accepted',e);
END $$;


--
-- Name: admin_add_existing_user(text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_add_existing_user(p_email text, p_name text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE target uuid;
BEGIN
 PERFORM app_private.require_permission('administrators','edit');IF length(btrim(coalesce(p_name,''))) NOT BETWEEN 1 AND 120 THEN RAISE EXCEPTION 'Enter a display name';END IF;
 PERFORM pg_advisory_xact_lock(42319,11);SELECT id INTO target FROM auth.users WHERE lower(email)=lower(btrim(p_email)) AND email_confirmed_at IS NOT NULL;
 IF target IS NULL THEN RAISE EXCEPTION 'No eligible verified Auth account found';END IF;
 INSERT INTO public.admins(user_id,name,access_permissions) VALUES(target,btrim(p_name),app_private.permission_preset('view'));
 INSERT INTO public.admin_membership_audit(actor_id,subject_id,action,details) VALUES(auth.uid(),target,'add',jsonb_build_object('name',btrim(p_name),'source','verified_manual','access','view'));
 RETURN jsonb_build_object('user_id',target);
END $$;


--
-- Name: admin_add_venue_food(uuid, uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_add_venue_food(p_venue_id uuid, p_food_item_ids uuid[]) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE item_id uuid;
BEGIN PERFORM app_private.require_admin_operation('admin_add_venue_food');
 PERFORM app_private.require_live_session();
 IF NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501'; END IF;
 IF coalesce(cardinality(p_food_item_ids),0) NOT BETWEEN 1 AND 2000 OR array_position(p_food_item_ids,NULL) IS NOT NULL
 THEN RAISE EXCEPTION 'Select food items'; END IF;
 PERFORM 1 FROM public.event_locations WHERE id=p_venue_id AND archived_at IS NULL FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Active venue required'; END IF;
 FOR item_id IN SELECT DISTINCT id FROM unnest(p_food_item_ids) AS selected(id) ORDER BY id LOOP
  UPDATE public.food_items
  SET venue_ids=CASE WHEN p_venue_id=ANY(venue_ids) THEN venue_ids ELSE array_append(coalesce(venue_ids,ARRAY[]::uuid[]),p_venue_id) END
  WHERE id=item_id AND active;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active food item required'; END IF;
 END LOOP;
END $$;


--
-- Name: admin_authorize_device_send(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_authorize_device_send(p_queue_id uuid) RETURNS boolean
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
 PERFORM app_private.require_permission('sendInvites');
 IF NOT EXISTS(SELECT 1 FROM public.event_settings WHERE id=1 AND is_published) THEN
  RAISE EXCEPTION 'Invitation delivery opens when the event is published.';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.invitation_send_queue q JOIN public.households h ON h.id=q.household_id WHERE q.id=p_queue_id AND q.status='ready' AND h.archived_at IS NULL AND q.invitation_code_snapshot=h.invite_code) THEN RAISE EXCEPTION 'Refresh and save this delivery again before sending';END IF;
 RETURN true;
END $$;


--
-- Name: admin_authorize_late_rsvp(uuid, timestamp with time zone, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION app_private.rsvp_admin_note(p_note text) RETURNS text
    LANGUAGE plpgsql IMMUTABLE SET search_path TO ''
    AS $$
BEGIN
 IF length(p_note)>2000 THEN RAISE EXCEPTION 'RSVP note is too long (maximum 2000 characters)';END IF;
 RETURN nullif(btrim(p_note,E' \t\r\n'),'');
END $$;
REVOKE ALL ON FUNCTION app_private.rsvp_admin_note(text) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.admin_authorize_late_rsvp(p_household_id uuid, p_until timestamp with time zone, p_reason text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE h public.households%ROWTYPE; v_note text;
BEGIN PERFORM app_private.require_admin_operation('admin_authorize_late_rsvp');
 IF auth.uid() IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501';END IF;
 v_note:=app_private.rsvp_admin_note(p_reason);
 IF p_until IS NULL OR NOT isfinite(p_until) OR p_until<=clock_timestamp() THEN RAISE EXCEPTION 'Choose a valid future expiry';END IF;
 SELECT * INTO h FROM public.households WHERE id=p_household_id FOR UPDATE;
 IF NOT FOUND OR h.archived_at IS NOT NULL THEN RAISE EXCEPTION 'Active open household required';END IF;
 IF h.rsvp_state<>'open' OR h.latest_rsvp_submission_id IS NOT NULL
  OR EXISTS(SELECT 1 FROM public.rsvp_submissions WHERE household_id=h.id) THEN
  RAISE EXCEPTION 'RSVP is locked';
 END IF;
 UPDATE public.households SET late_submission_until=p_until WHERE id=h.id;
 INSERT INTO public.rsvp_household_audit(household_id,actor_user_id,action,submission_id,reason) VALUES(h.id,auth.uid(),'late_submission_authorized',h.latest_rsvp_submission_id,v_note);
END $$;


--
-- Name: admin_cancel_invitation(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_cancel_invitation(p_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE actor uuid; i public.admin_invitations%ROWTYPE;
BEGIN PERFORM app_private.require_admin_operation('admin_cancel_invitation');
 actor:=app_private.require_live_session();IF NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501';END IF;
 SELECT * INTO i FROM public.admin_invitations WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR i.status<>'pending' THEN RAISE EXCEPTION 'Pending invitation not found';END IF;
 UPDATE public.admin_invitations SET status='cancelled' WHERE id=i.id;
 INSERT INTO public.admin_invitation_audit(invitation_id,actor_user_id,action,email) VALUES(i.id,actor,'invitation_cancelled',i.email);
END $$;


--
-- Name: admin_confirm_invitation_sent(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_confirm_invitation_sent(p_queue_id uuid, p_note text DEFAULT NULL::text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE q public.invitation_send_queue%ROWTYPE;h public.households%ROWTYPE;hid uuid;v_id uuid;
BEGIN PERFORM app_private.require_admin_operation('admin_confirm_invitation_sent');
 IF auth.uid() IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501';END IF;
 IF length(coalesce(p_note,''))>2000 THEN RAISE EXCEPTION 'Delivery note is too long';END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 IF NOT EXISTS(SELECT 1 FROM public.event_settings WHERE id=1 AND is_published) THEN
  RAISE EXCEPTION 'Invitation delivery opens when the event is published.';
 END IF;
 SELECT household_id INTO hid FROM public.invitation_send_queue WHERE id=p_queue_id;
 SELECT * INTO h FROM public.households WHERE id=hid FOR UPDATE;
 SELECT * INTO q FROM public.invitation_send_queue WHERE id=p_queue_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Delivery not found';END IF;
 IF q.status='sent' THEN SELECT id INTO v_id FROM public.invitation_deliveries WHERE queue_id=q.id;RETURN v_id;END IF;
 IF q.status<>'ready' THEN RAISE EXCEPTION 'Queue item must be ready';END IF;
 IF h.archived_at IS NOT NULL OR h.invite_code IS NULL OR q.invitation_code_snapshot IS DISTINCT FROM h.invite_code THEN RAISE EXCEPTION 'Invitation has changed; prepare the delivery again';END IF;
 IF nullif(btrim(q.recipient_snapshot->>'contact_value'),'') IS NULL THEN RAISE EXCEPTION 'Recipient details required; prepare the delivery again';END IF;
 INSERT INTO public.invitation_deliveries(queue_id,confirmed_by,recipient_snapshot,message_snapshot,delivery_note) VALUES(q.id,auth.uid(),q.recipient_snapshot,jsonb_build_object('channel',q.channel,'subject',q.message_subject,'body',q.message_body,'message_image',q.message_image)
  ||CASE WHEN q.template_snapshot_ref IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('template_snapshot_ref',q.template_snapshot_ref) END,
  nullif(btrim(p_note),'')) RETURNING id INTO v_id;
 UPDATE public.invitation_send_queue SET status='sent',revision=revision+1,updated_at=clock_timestamp() WHERE id=q.id;
 INSERT INTO public.invitation_delivery_audit(queue_id,actor_user_id,action,previous_value,new_value,reason) VALUES(q.id,auth.uid(),'confirmed_sent',jsonb_build_object('status','ready'),jsonb_build_object('status','sent','delivery_id',v_id),nullif(btrim(p_note),''));
 RETURN v_id;
END $$;


-- Callers check their edit access and lock the event settings and household before writing.
CREATE FUNCTION app_private.write_rsvp_food_interest(h public.households, p_interest boolean, p_expected_interest boolean, p_note text) RETURNS void
    LANGUAGE plpgsql SET search_path TO ''
    AS $$
BEGIN
 IF h.food_interest IS NOT DISTINCT FROM p_interest THEN RETURN;END IF;
 IF h.food_interest IS DISTINCT FROM p_expected_interest THEN RAISE EXCEPTION 'Food answer changed; refresh before saving';END IF;
 IF NOT p_interest AND ((h.food_interest IS NULL AND h.food_confirmed) OR EXISTS(SELECT 1 FROM public.food_claims WHERE household_id=h.id)) THEN RAISE EXCEPTION 'Contact the organizer to change existing food commitments';END IF;
 -- Once the last assignment has been removed, opting out retires its confirmation too.
 UPDATE public.households SET food_interest=p_interest,
  food_confirmed=CASE WHEN NOT p_interest AND h.food_interest IS NOT NULL THEN false ELSE h.food_confirmed END,
  food_confirmed_at=CASE WHEN NOT p_interest AND h.food_interest IS NOT NULL THEN NULL ELSE h.food_confirmed_at END
 WHERE id=h.id;
 INSERT INTO public.management_audit(household_id,entity_type,entity_id,actor_user_id,action,before_value,after_value)
 VALUES(h.id,'food_interest',h.id,auth.uid(),'update',jsonb_build_object('food_interest',h.food_interest),jsonb_build_object('food_interest',p_interest,'reason',p_note,'household_name',h.household_name));
END $$;
REVOKE ALL ON FUNCTION app_private.write_rsvp_food_interest(public.households,boolean,boolean,text) FROM PUBLIC,anon,authenticated,service_role;


--
-- Name: admin_correct_rsvp(uuid, uuid, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_correct_rsvp(p_guest_id uuid, p_session_id uuid, p_status text, p_reason text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE hid uuid; v_old text; v_note text;
BEGIN PERFORM app_private.require_admin_operation('admin_correct_rsvp');
 IF auth.uid() IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501';END IF;
 v_note:=app_private.rsvp_admin_note(p_reason);
 IF p_status IS NULL OR p_status NOT IN ('attending','declined') THEN RAISE EXCEPTION 'Valid response required';END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 SELECT household_id INTO hid FROM public.guests WHERE id=p_guest_id AND archived_at IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'Active guest required';END IF;
 PERFORM 1 FROM public.households WHERE id=hid AND archived_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Active household required';END IF;
 IF NOT EXISTS(SELECT 1 FROM public.effective_session_invitations WHERE guest_id=p_guest_id AND session_id=p_session_id AND requires_rsvp) THEN RAISE EXCEPTION 'Guest is not invited to this RSVP session';END IF;
 SELECT rsvp_status INTO v_old FROM public.guest_session_responses WHERE guest_id=p_guest_id AND session_id=p_session_id;
 IF v_old=p_status THEN RETURN;END IF;
 INSERT INTO public.guest_session_responses(guest_id,session_id,rsvp_status) VALUES(p_guest_id,p_session_id,p_status) ON CONFLICT(guest_id,session_id) DO UPDATE SET rsvp_status=excluded.rsvp_status,updated_at=clock_timestamp();
 INSERT INTO public.rsvp_response_audit(household_id,guest_id,session_id,actor_user_id,action,previous_status,new_status,reason) VALUES(hid,p_guest_id,p_session_id,auth.uid(),'admin_correction',v_old,p_status,v_note);
END $$;


--
-- Name: admin_create_guest(uuid, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_create_guest(p_household_id uuid, p_values jsonb) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE h public.households%ROWTYPE; v_id uuid;
BEGIN PERFORM app_private.require_admin_operation('admin_create_guest');
 IF auth.uid() IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 SELECT * INTO h FROM public.households WHERE id=p_household_id FOR UPDATE;
 IF NOT FOUND OR h.archived_at IS NOT NULL OR h.rsvp_state<>'open' OR h.latest_rsvp_submission_id IS NOT NULL
  OR EXISTS(SELECT 1 FROM public.rsvp_submissions WHERE household_id=h.id) THEN
  RAISE EXCEPTION 'Guests can only be added to active households without submitted RSVPs';
 END IF;
 INSERT INTO public.guests(household_id,first_name) VALUES(p_household_id,'New guest') RETURNING id INTO v_id;
 PERFORM public.admin_update_guest(v_id,p_values->>'first_name',p_values->>'last_name',p_values->>'courtesy_title',p_values->>'relation',p_values->>'language',coalesce((p_values->>'is_child')::boolean,false),p_values->>'dietary_requirements',p_values->>'notes');
 RETURN v_id;
END $$;


--
-- Name: admin_delete_archived_record(text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_delete_archived_record(p_entity text, p_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE before_value jsonb;household_id uuid; unpublished boolean;
BEGIN
 PERFORM app_private.require_permission('households','edit');
 PERFORM pg_advisory_xact_lock(19421,7744);
 SELECT NOT is_published INTO unpublished FROM public.event_settings WHERE id=1;
 IF p_entity='households' THEN
  IF NOT EXISTS(SELECT 1 FROM public.households h WHERE h.id=p_id AND (h.archived_at IS NOT NULL OR unpublished)) THEN
   RAISE EXCEPTION 'Choose a record that can be deleted.';
  END IF;
  IF EXISTS(SELECT 1 FROM public.guests g WHERE g.household_id=p_id) OR EXISTS(SELECT 1 FROM public.households h WHERE h.parent_id=p_id) THEN
   RAISE EXCEPTION 'Move or delete guests and child households first.';
  END IF;
  DELETE FROM public.household_session_defaults d WHERE d.household_id=p_id;
  DELETE FROM public.household_contacts c WHERE c.household_id=p_id;
  DELETE FROM public.households h WHERE h.id=p_id
  RETURNING to_jsonb(h)-'invite_code',h.id INTO before_value,household_id;
 ELSIF p_entity='guests' THEN
  IF NOT EXISTS(SELECT 1 FROM public.guests g WHERE g.id=p_id AND (g.archived_at IS NOT NULL OR unpublished)) THEN
   RAISE EXCEPTION 'Choose a record that can be deleted.';
  END IF;
  IF EXISTS(SELECT 1 FROM public.households h WHERE h.primary_guest_id=p_id)
    OR EXISTS(SELECT 1 FROM public.household_contacts c WHERE c.guest_id=p_id) THEN
   RAISE EXCEPTION 'Remove this guest’s household contact assignments first.';
  END IF;
  DELETE FROM public.guest_session_overrides o WHERE o.guest_id=p_id;
  DELETE FROM public.guests g WHERE g.id=p_id
  RETURNING to_jsonb(g),g.household_id INTO before_value,household_id;
 ELSE
  RAISE EXCEPTION 'Invalid archived record type';
 END IF;
 IF before_value IS NULL THEN RAISE EXCEPTION 'Choose a record that can be deleted.'; END IF;
 INSERT INTO public.management_audit(household_id,entity_type,entity_id,actor_user_id,action,before_value)
 VALUES(household_id,p_entity,p_id,auth.uid(),'delete',before_value);
EXCEPTION WHEN foreign_key_violation THEN
 RAISE EXCEPTION 'This record is linked to other records or history and must stay archived';
END $$;


--
-- Name: admin_delete_food_category(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_delete_food_category(p_category_id uuid, p_expected_name text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE category public.food_categories;
BEGIN
 PERFORM app_private.require_permission('food','edit');PERFORM pg_advisory_xact_lock(19421,7744);
 SELECT * INTO category FROM public.food_categories WHERE id=p_category_id FOR UPDATE;
 IF NOT FOUND THEN RETURN;END IF;
 IF category.name IS DISTINCT FROM p_expected_name THEN RAISE EXCEPTION 'Category changed; reload before deleting';END IF;
 IF EXISTS(SELECT 1 FROM public.food_items f WHERE f.category=category.name) OR EXISTS(SELECT 1 FROM public.food_groups g WHERE g.category=category.name) THEN RAISE EXCEPTION 'Move items to another category before deleting this category.';END IF;
 IF EXISTS(SELECT 1 FROM public.food_categories WHERE parent_id=p_category_id) THEN RAISE EXCEPTION 'Move sub-categories before deleting this category.';END IF; DELETE FROM public.food_categories WHERE id=p_category_id;
END $$;


--
-- Name: admin_delete_food_group(uuid, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_delete_food_group(p_id uuid, p_expected_updated timestamp with time zone) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
 PERFORM app_private.require_permission('food','edit');PERFORM pg_advisory_xact_lock(19421,7745);
 PERFORM 1 FROM public.food_groups WHERE id=p_id AND updated_at=p_expected_updated FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Food Group changed; refresh before removing';END IF;
 PERFORM 1 FROM public.food_items WHERE food_group_id=p_id ORDER BY id FOR UPDATE;
 IF EXISTS(SELECT 1 FROM public.food_claims c JOIN public.food_items f ON f.id=c.food_item_id WHERE f.food_group_id=p_id) THEN RAISE EXCEPTION 'Resolve existing commitments before changing a Food Group';END IF;
 UPDATE public.food_items SET food_group_id=NULL WHERE food_group_id=p_id;
 DELETE FROM public.food_groups WHERE id=p_id;
END $$;


--
-- Name: admin_delete_other_category(uuid, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_delete_other_category(p_category_id uuid, p_expected_updated_at timestamp with time zone) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE category public.other_categories%ROWTYPE;
BEGIN PERFORM app_private.require_admin_operation('admin_delete_other_category');
 PERFORM app_private.require_live_session();
 IF NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501';END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 SELECT * INTO category FROM public.other_categories WHERE id=p_category_id FOR UPDATE;
 IF NOT FOUND THEN RETURN;END IF;
 IF category.updated_at IS DISTINCT FROM p_expected_updated_at THEN RAISE EXCEPTION 'Category changed; reload before deleting';END IF;
 IF EXISTS(SELECT 1 FROM public.other_items WHERE category_id=p_category_id) THEN RAISE EXCEPTION 'Move items to another category before deleting this category.';END IF;
 DELETE FROM public.other_categories WHERE id=p_category_id;
END $$;


--
-- Name: admin_edit_session_households(uuid, uuid[], uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_edit_session_households(p_session_id uuid, p_add uuid[], p_remove uuid[]) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE v_household_id uuid;
BEGIN PERFORM app_private.require_admin_operation('admin_edit_session_households');
 PERFORM app_private.require_live_session();
 IF NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501'; END IF;
 IF p_add IS NULL OR p_remove IS NULL OR cardinality(p_add)+cardinality(p_remove)>2000
    OR array_position(p_add,NULL) IS NOT NULL OR array_position(p_remove,NULL) IS NOT NULL
    OR p_add && p_remove THEN RAISE EXCEPTION 'Invalid household selections'; END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 PERFORM 1 FROM public.event_sessions WHERE id=p_session_id FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Session not found'; END IF;
 FOR v_household_id IN SELECT DISTINCT id FROM unnest(p_add||p_remove) AS selected(id) ORDER BY id LOOP
  IF NOT EXISTS(SELECT 1 FROM public.guests g WHERE g.household_id=v_household_id AND g.archived_at IS NULL)
  THEN RAISE EXCEPTION 'Household must have an active guest'; END IF;
  PERFORM public.admin_save_session_assignments(v_household_id,jsonb_build_array(jsonb_build_object(
   'session_id',p_session_id,'is_invited',v_household_id=ANY(p_add))));
 END LOOP;
END $$;


--
-- Name: admin_edit_venue_food(uuid, uuid[], uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_edit_venue_food(p_venue_id uuid, p_add uuid[], p_remove uuid[]) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE item_id uuid;
BEGIN PERFORM app_private.require_admin_operation('admin_edit_venue_food');
 PERFORM app_private.require_live_session();
 IF NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501'; END IF;
 IF p_add IS NULL OR p_remove IS NULL OR cardinality(p_add)+cardinality(p_remove)>2000
    OR array_position(p_add,NULL) IS NOT NULL OR array_position(p_remove,NULL) IS NOT NULL
    OR p_add && p_remove THEN RAISE EXCEPTION 'Invalid venue food selections'; END IF;
 PERFORM 1 FROM public.event_locations WHERE id=p_venue_id AND archived_at IS NULL FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Active venue required'; END IF;
 FOR item_id IN SELECT DISTINCT id FROM unnest(p_add||p_remove) AS selected(id) ORDER BY id LOOP
  IF item_id=ANY(p_add) THEN
   UPDATE public.food_items
   SET venue_ids=CASE WHEN p_venue_id=ANY(venue_ids) THEN venue_ids ELSE array_append(coalesce(venue_ids,ARRAY[]::uuid[]),p_venue_id) END
   WHERE id=item_id AND active;
   IF NOT FOUND THEN RAISE EXCEPTION 'Active food item required'; END IF;
  ELSE
   UPDATE public.food_items SET venue_ids=array_remove(
     coalesce(venue_ids,ARRAY(SELECT id FROM public.event_locations WHERE archived_at IS NULL ORDER BY id)),p_venue_id)
   WHERE id=item_id AND (p_venue_id=ANY(venue_ids) OR (venue_ids IS NULL AND active));
  END IF;
 END LOOP;
END $$;


--
-- Name: admin_export_backup(text, text[], boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_export_backup(p_mode text DEFAULT 'backup'::text, p_sections text[] DEFAULT ARRAY['venues'::text, 'households'::text, 'food'::text, 'other'::text, 'wording'::text], p_include_logs boolean DEFAULT NULL::boolean) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE result jsonb;
BEGIN
 PERFORM app_private.require_admin_operation('admin_export_backup');
 result:=app_private.seal_backup(app_private.backup_payload(
  app_private.backup_selection(p_mode,p_sections,coalesce(p_include_logs,p_mode='backup'))));
 PERFORM app_private.validate_backup(result,false);
 RETURN result;
END $$;


--
-- Name: admin_finish_invitation(uuid, uuid, boolean, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_finish_invitation(p_id uuid, p_attempt_id uuid, p_sent boolean, p_error_code text DEFAULT NULL::text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE i public.admin_invitations%ROWTYPE;
BEGIN
 SELECT * INTO i FROM public.admin_invitations WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR i.attempt_id<>p_attempt_id OR i.status<>'pending' OR i.delivery_state<>'sending' THEN RETURN false;END IF;
 UPDATE public.admin_invitations SET delivery_state=CASE WHEN p_sent THEN 'sent' ELSE 'failed' END,sent_at=CASE WHEN p_sent THEN clock_timestamp() ELSE NULL END,last_error_code=CASE WHEN p_sent THEN NULL ELSE left(coalesce(p_error_code,'email_failed'),80) END WHERE id=i.id;
 INSERT INTO public.admin_invitation_audit(invitation_id,actor_user_id,action,email,details) VALUES(i.id,i.invited_by,CASE WHEN p_sent THEN 'email_sent' ELSE 'email_failed' END,i.email,jsonb_build_object('error_code',CASE WHEN p_sent THEN NULL ELSE left(coalesce(p_error_code,'email_failed'),80) END));
 RETURN true;
END $$;


--
-- Name: admin_get_access(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_get_access() RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
 PERFORM app_private.require_live_session();IF NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required. Sign in again.' USING ERRCODE='PT401';END IF;
 RETURN (SELECT jsonb_build_object('user_id',a.user_id,'state',a.access_state,'permissions',a.access_permissions,'session_id',nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'session_id') FROM public.admins a WHERE user_id=auth.uid());
END $$;


--
-- Name: admin_guest_preview(uuid, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_guest_preview(p_household_id uuid DEFAULT NULL::uuid, p_sample boolean DEFAULT false) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE h public.households; invitation jsonb; food jsonb;
BEGIN
 PERFORM app_private.require_permission('households');
 PERFORM app_private.require_permission('invites');
 PERFORM app_private.require_permission('venues');
 IF (SELECT food_enabled FROM public.event_settings WHERE id=1) THEN PERFORM app_private.require_permission('food');END IF;
 IF p_sample THEN
  invitation:=jsonb_build_object(
   'household',jsonb_build_object('rsvp_state','open'),
   'guests',jsonb_build_array(jsonb_build_object('id','sample','first_name','Alex')),
   'invitations',(SELECT coalesce(jsonb_agg(jsonb_build_object('guest_id','sample','session_id',s.id,'requires_rsvp',s.requires_rsvp) ORDER BY s.sort_order,s.id),'[]')
    FROM public.event_sessions s WHERE s.is_active)
  );
  food:=app_private.guest_food(NULL,true);
 ELSIF p_household_id IS NOT NULL THEN
  SELECT * INTO h FROM public.households WHERE id=p_household_id AND archived_at IS NULL AND EXISTS(SELECT 1 FROM public.guests g WHERE g.household_id=p_household_id AND g.archived_at IS NULL);
  IF NOT FOUND THEN RAISE EXCEPTION 'This household has no active invitation.'; END IF;
  invitation:=app_private.guest_invitation(h);
  IF h.food OR (SELECT food_stage FROM public.event_settings WHERE id=1)='interest' THEN food:=app_private.guest_food(h.id,false); END IF;
 END IF;
 RETURN jsonb_build_object('eventData',app_private.guest_event(),'invitation',invitation,'food',food);
END $$;


--
-- Name: admin_has_permission(text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_has_permission(p_section text, p_level text DEFAULT 'view'::text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
 SELECT (CASE WHEN p_section='food' THEN coalesce((SELECT food_enabled FROM public.event_settings WHERE id=1),false) WHEN p_section='other' THEN coalesce((SELECT other_enabled FROM public.event_settings WHERE id=1),false) ELSE true END) AND public.is_admin() AND coalesce((SELECT CASE WHEN p_section='full' THEN access_permissions->>'preset'='full' WHEN p_section IN ('sendInvites','exportBackup','restoreBackup','revokeSessions') THEN coalesce((access_permissions->>p_section)::boolean,false) WHEN p_level='edit' THEN access_permissions->'sections'->>p_section='edit' WHEN p_level='view' THEN access_permissions->'sections'->>p_section IN ('view','edit') ELSE false END FROM public.admins WHERE user_id=auth.uid()),false)
$$;


--
-- Name: admin_item_lifecycle(text, uuid, text, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_item_lifecycle(p_entity text, p_id uuid, p_action text, p_expected_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
DECLARE item jsonb; refs jsonb; stamp timestamptz;
BEGIN
 PERFORM app_private.require_permission(CASE p_entity WHEN 'food_items' THEN 'food' WHEN 'other_items' THEN 'other' ELSE 'full' END,'edit');
 IF p_entity IS NULL OR p_entity NOT IN ('food_items','other_items') OR p_id IS NULL OR p_action IS NULL OR p_action NOT IN ('inspect','delete','archive','restore') THEN RAISE EXCEPTION 'Invalid item action';END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 EXECUTE format('SELECT to_jsonb(t) FROM public.%I t WHERE id=$1 FOR UPDATE',p_entity) INTO item USING p_id;
 IF item IS NULL THEN
  IF p_action='delete' THEN RETURN jsonb_build_object('deleted',true);END IF;
  RAISE EXCEPTION 'Item not found';
 END IF;
 refs:=app_private.item_dependencies(p_entity,p_id);
 IF p_action='inspect' THEN RETURN jsonb_build_object('dependencies',refs,'bound',jsonb_array_length(refs)>0,'archived',item->>'archived_at' IS NOT NULL,'updated_at',item->>'updated_at');END IF;
 IF p_expected_updated_at IS NULL OR (item->>'updated_at')::timestamptz IS DISTINCT FROM p_expected_updated_at THEN RAISE EXCEPTION 'Item changed; reload before saving';END IF;
 IF p_action='delete' THEN
  IF jsonb_array_length(refs)>0 THEN RAISE EXCEPTION 'This record is linked to other records or history and must stay archived' USING ERRCODE='23503';END IF;
  EXECUTE format('DELETE FROM public.%I WHERE id=$1',p_entity) USING p_id;
  RETURN jsonb_build_object('deleted',true);
 END IF;
 stamp:=CASE WHEN p_action='archive' THEN clock_timestamp() ELSE NULL END;
 EXECUTE format('UPDATE public.%I SET archived_at=$1,updated_at=clock_timestamp() WHERE id=$2 RETURNING to_jsonb(%I.*)',p_entity,p_entity) INTO item USING stamp,p_id;
 RETURN item;
END $_$;


--
-- Name: admin_list_invitations(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_list_invitations() RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN PERFORM app_private.require_admin_operation('admin_list_invitations');
 IF auth.uid() IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501';END IF;
 RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'email',email,'name',name,'status',status,'delivery_state',delivery_state,'attempts',attempts,'sent_at',sent_at,'expires_at',expires_at,'last_error_code',last_error_code,'created_at',created_at,'access_permissions',coalesce((SELECT permissions FROM app_private.pending_admin_permissions WHERE invitation_id=public.admin_invitations.id),app_private.permission_preset('view'))) ORDER BY created_at DESC),'[]'::jsonb) FROM public.admin_invitations WHERE status='pending');
END $$;


--
-- Name: admin_list_members(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_list_members() RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
 PERFORM app_private.require_permission('administrators');RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('user_id',a.user_id,'name',a.name,'email',u.email,'created_at',a.created_at,'access_state',a.access_state,'access_permissions',a.access_permissions) ORDER BY a.created_at) FROM public.admins a JOIN auth.users u ON u.id=a.user_id),'[]');
END $$;


--
-- Name: admin_list_sessions(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_list_sessions() RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
 PERFORM app_private.require_live_session();IF NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required. Sign in again.' USING ERRCODE='PT401';END IF;
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id',s.id,'user_id',s.user_id,'name',a.name,'created_at',s.created_at,'refreshed_at',to_jsonb(s)->>'refreshed_at','last_activity',coalesce(to_jsonb(s)->>'refreshed_at',to_jsonb(s)->>'updated_at',s.created_at::text),'user_agent',left(coalesce(to_jsonb(s)->>'user_agent',''),300),'current',s.id=(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'session_id')::uuid) ORDER BY s.created_at DESC) FROM auth.sessions s JOIN public.admins a ON a.user_id=s.user_id WHERE a.access_state='active' AND (s.user_id=auth.uid() OR public.admin_has_permission('revokeSessions')) AND (to_jsonb(s)->>'not_after' IS NULL OR (to_jsonb(s)->>'not_after')::timestamptz>statement_timestamp()) AND NOT EXISTS(SELECT 1 FROM app_private.admin_session_revocations r WHERE r.session_id=s.id)),'[]');
END $$;


--
-- Name: admin_load_data(boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_load_data(p_compact_queue_pictures boolean) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE h boolean:=public.admin_has_permission('households');i boolean:=public.admin_has_permission('invites');f boolean:=public.admin_has_permission('food');v boolean:=public.admin_has_permission('venues');l boolean:=public.admin_has_permission('languages');o boolean:=public.admin_has_permission('other');s boolean:=public.admin_has_permission('settings');result jsonb;t text;k text;rows jsonb;queue_rows jsonb:='[]';queue_pictures jsonb:='{}';reset_revision text;
BEGIN
 PERFORM app_private.require_live_session();IF NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required. Sign in again.' USING ERRCODE='PT401';END IF;
 SELECT revisions->>'reset' INTO reset_revision FROM app_private.admin_change_clock WHERE singleton;
 result:=jsonb_build_object(
 'change_marker',public.admin_change_marker(),
 'settings',coalesce((SELECT CASE WHEN s THEN to_jsonb(e)||jsonb_build_object(
  'invitation_album_revision',md5(e.invitation_picture_album::text),
  'invitation_picture_album',app_private.expand_invitation_album(e.invitation_picture_album)) ELSE jsonb_build_object('id',e.id,'event_name',e.event_name,'event_date',e.event_date,'timezone',e.timezone,'default_language',e.default_language,'fallback_language',e.fallback_language,'is_published',e.is_published,'food_introduction',CASE WHEN l THEN e.food_introduction ELSE '{}'::jsonb END,'guest_title_visibility',CASE WHEN l OR h OR i THEN e.guest_title_visibility ELSE '{}'::jsonb END,'rsvp_deadline',CASE WHEN l OR i THEN e.rsvp_deadline ELSE NULL END,'food_stage',e.food_stage,'food_enabled',e.food_enabled,'other_enabled',e.other_enabled,'planning_config',e.planning_config,'notification_preferences',jsonb_build_object('admin',e.notification_preferences->'admin'))
  || CASE WHEN h OR i THEN jsonb_build_object('show_repeated_surname',e.show_repeated_surname) ELSE '{}'::jsonb END
  -- All administrators use Admin notices. Guest preferences and appearance stay scoped.
  || coalesce((SELECT jsonb_build_object('guest_interface_modes',jsonb_object_agg(mode,
    CASE WHEN mode='wide' AND (h OR i) THEN jsonb_strip_nulls(jsonb_build_object(
     'guest_show_titles',profile->'guest_show_titles',
     'guest_title_visibility',profile->'guest_title_visibility',
     'show_repeated_surname',profile->'show_repeated_surname')) ELSE '{}'::jsonb END
    || CASE WHEN profile?'notification_preferences' THEN jsonb_build_object('notification_preferences',
     CASE WHEN profile->'notification_preferences'='null'::jsonb THEN 'null'::jsonb
          ELSE jsonb_build_object('admin',profile->'notification_preferences'->'admin') END)
     ELSE '{}'::jsonb END))
   FROM (VALUES ('phone',e.guest_interface_modes->'phone'),('wide',e.guest_interface_modes->'wide')) AS profiles(mode,profile)
   WHERE (mode='wide' AND (h OR i)) OR profile?'notification_preferences'
   HAVING count(*)>0),'{}'::jsonb)
  END FROM public.event_settings e WHERE id=1),'null'),

 'sessionInvitationLocks',CASE WHEN i THEN coalesce((SELECT jsonb_agg(h.id) FROM public.households h WHERE h.rsvp_state<>'open' OR EXISTS(SELECT 1 FROM public.rsvp_submissions x WHERE x.household_id=h.id) OR EXISTS(SELECT 1 FROM public.rsvp_response_audit x WHERE x.household_id=h.id)),'[]'::jsonb) ELSE '[]'::jsonb END,
 'guestFoodReplies',CASE WHEN l THEN coalesce((SELECT jsonb_agg(jsonb_build_object('template_key',template_key,'language_code',language_code,'body',body) ORDER BY template_key,language_code) FROM public.message_templates WHERE template_key IN ('food-interest-reply','food-interest-reply-no-deadline') AND channel='manual' AND is_active),'[]') ELSE '[]'::jsonb END,
 'invitationTemplates',CASE WHEN s OR i THEN app_private.invitation_templates() ELSE '[]'::jsonb END,
 'languages',coalesce((SELECT jsonb_agg(to_jsonb(a)) FROM public.event_languages a),'[]'),
 'households',CASE WHEN h THEN coalesce((SELECT jsonb_agg(to_jsonb(a)||jsonb_build_object('record_revision',app_private.record_edit_revision(a,reset_revision))) FROM public.households a),'[]') WHEN i THEN coalesce((SELECT jsonb_agg((to_jsonb(a)-'notes'-'postal_address'-'food'-'food_confirmed'-'food_interest') || CASE WHEN f THEN jsonb_build_object('food_interest',a.food_interest) ELSE '{}'::jsonb END) FROM public.households a),'[]') WHEN f THEN coalesce((SELECT jsonb_agg(jsonb_build_object('id',a.id,'household_name',a.household_name,'food',a.food,'food_confirmed',a.food_confirmed,'food_interest',a.food_interest,'parent_id',a.parent_id,'sort_order',a.sort_order,'archived_at',a.archived_at,'language',a.language,'planning_group_id',a.planning_group_id,'relation_group_id',a.relation_group_id)) FROM public.households a),'[]') ELSE '[]'::jsonb END,
 'guests',CASE WHEN h THEN coalesce((SELECT jsonb_agg(to_jsonb(a)) FROM public.guests a),'[]') WHEN i OR f THEN coalesce((SELECT jsonb_agg(jsonb_build_object('id',a.id,'household_id',a.household_id,'first_name',a.first_name,'last_name',a.last_name,'language',a.language,'archived_at',a.archived_at,'is_child',a.is_child) || CASE WHEN i AND
 a.archived_at IS NULL AND NOT a.is_child
 AND EXISTS(SELECT 1 FROM public.households source WHERE source.id=a.household_id AND source.archived_at IS NULL)
 AND EXISTS(SELECT 1 FROM public.households target WHERE target.primary_guest_id=a.id AND target.archived_at IS NULL) THEN jsonb_build_object('phone',a.phone,'mobile',a.mobile,'email',a.email,'preferred_contact_method',a.preferred_contact_method) ELSE '{}'::jsonb END
 || CASE WHEN i AND a.archived_at IS NULL
 AND EXISTS(SELECT 1 FROM public.households source WHERE source.id=a.household_id AND source.archived_at IS NULL)
 AND ((NOT a.is_child AND EXISTS(SELECT 1 FROM public.households target WHERE target.primary_guest_id=a.id AND target.archived_at IS NULL))
  OR EXISTS(SELECT 1 FROM public.household_contacts contact JOIN public.households target ON target.id=contact.household_id
   WHERE contact.guest_id=a.id AND contact.archived_at IS NULL AND target.archived_at IS NULL))
 THEN jsonb_build_object('courtesy_title',a.courtesy_title,'relation',a.relation,'invitation_salutation',a.invitation_salutation) ELSE '{}'::jsonb END) FROM public.guests a),'[]') ELSE '[]'::jsonb END,
 'sessions',CASE WHEN v OR l THEN coalesce((SELECT jsonb_agg(to_jsonb(a)||CASE WHEN v THEN jsonb_build_object('record_revision',app_private.record_edit_revision(a,reset_revision)) ELSE '{}'::jsonb END) FROM public.event_sessions a),'[]') WHEN h OR i OR f THEN coalesce((SELECT jsonb_agg(jsonb_build_object('id',a.id,'name',a.name,'location_id',a.location_id,'is_active',a.is_active,'requires_rsvp',a.requires_rsvp,'sort_order',a.sort_order)) FROM public.event_sessions a),'[]') ELSE '[]'::jsonb END,
 'locations',CASE WHEN v OR l THEN coalesce((SELECT jsonb_agg(to_jsonb(a)||CASE WHEN v THEN jsonb_build_object('record_revision',app_private.record_edit_revision(a,reset_revision)) ELSE '{}'::jsonb END) FROM public.event_locations a),'[]') WHEN h OR i OR f THEN coalesce((SELECT jsonb_agg(jsonb_build_object('id',a.id,'name',a.name,'timezone',a.timezone,'archived_at',a.archived_at,'sort_order',a.sort_order)) FROM public.event_locations a),'[]') ELSE '[]'::jsonb END,
 'content',coalesce((SELECT jsonb_agg(to_jsonb(a)) FROM public.event_content a WHERE l OR a.content_key LIKE 'ui:%' OR (f AND (a.content_key LIKE 'food:%' OR a.content_key LIKE 'food-category:%')) OR (v AND (a.content_key LIKE 'venue:%' OR a.content_key LIKE 'session:%'))),'[]'));
 FOR t,k IN SELECT * FROM (VALUES ('food_items','food'),('food_claims','claims'),('food_categories','foodCategories'),('food_item_types','foodTypes'),('rsvp_submissions','submissions'),('household_session_defaults','defaults'),('guest_session_overrides','overrides'),('guest_session_responses','responses'),('relation_groups','relationGroups'),('household_contacts','contacts'),('invitation_deliveries','deliveries'),('other_items','tasks'),('other_categories','otherCategories')) x(t,k) LOOP
  rows:='[]';
  IF t='invitation_deliveries' AND i AND p_compact_queue_pictures THEN
    -- The dashboard uses the queue picture to display delivery history.
    SELECT coalesce(jsonb_agg(to_jsonb(d) #- '{message_snapshot,message_image}'),'[]') INTO rows
    FROM public.invitation_deliveries d;
  ELSIF t='invitation_deliveries' AND i THEN
    SELECT coalesce(jsonb_agg(CASE WHEN d.message_snapshot ? 'message_image' THEN
      jsonb_set(to_jsonb(d),'{message_snapshot,message_image}',
        coalesce(app_private.expand_invitation_picture(d.message_snapshot->'message_image'),'null'::jsonb))
      ELSE to_jsonb(d) END),'[]') INTO rows FROM public.invitation_deliveries d;
  ELSIF (t IN ('food_items','food_categories','food_item_types') AND (f OR l)) OR (t='food_claims' AND f) OR (t IN ('household_session_defaults','guest_session_overrides') AND (i OR f)) OR (t IN ('rsvp_submissions','guest_session_responses') AND i) OR (t='relation_groups' AND (h OR i OR f)) OR (t='household_contacts' AND (h OR i)) OR (t IN ('other_items','other_categories') AND o) THEN EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(a)),''[]''::jsonb) FROM public.%I a',t) INTO rows;END IF;
  IF t='food_items' AND l AND NOT f THEN SELECT coalesce(jsonb_agg(jsonb_build_object('id',a.id,'category',a.category,'name_en',a.name_en,'description_en',a.description_en,'quantity_type',a.quantity_type,'sort_order',a.sort_order,'active',a.active)),'[]'::jsonb) INTO rows FROM public.food_items a;END IF;
  result:=result||jsonb_build_object(k,rows);
 END LOOP;
 -- History uses the existing Invites read permission and never exposes operational credentials.
 result:=result||jsonb_build_object(
 'shortcutBatches',CASE WHEN i THEN coalesce((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.created_at DESC,a.id) FROM public.invitation_shortcut_batches a),'[]'::jsonb) ELSE '[]'::jsonb END,
 'shortcutItems',CASE WHEN i THEN coalesce((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.batch_id,a.ordinal) FROM public.invitation_shortcut_items a),'[]'::jsonb) ELSE '[]'::jsonb END,
 'shortcutAttempts',CASE WHEN i THEN coalesce((SELECT jsonb_agg(jsonb_build_object(
  'id',a.id,'batch_id',a.batch_id,'queue_id',a.queue_id,'attempt_number',a.attempt_number,
  'state',a.state,'started_at',a.started_at,'completed_at',a.completed_at,
  'text_processed',a.text_processed,'photo_processed',a.photo_processed,
  'error_stage',a.error_stage,'error_message',a.error_message,
  'claim_active',a.state='claimed' AND EXISTS(SELECT 1 FROM app_private.invitation_shortcut_leases l WHERE l.attempt_id=a.id AND l.expires_at>clock_timestamp())
 ) ORDER BY a.batch_id,a.queue_id,a.attempt_number) FROM public.invitation_shortcut_attempts a),'[]'::jsonb) ELSE '[]'::jsonb END);
 result:=jsonb_set(result,'{settings}',CASE WHEN jsonb_typeof(result->'settings')='object' THEN (result->'settings')||jsonb_build_object(
  'apple_shortcuts_enabled',CASE WHEN s OR i THEN coalesce((SELECT enabled FROM app_private.shortcut_runtime WHERE singleton),false) ELSE false END,
  'show_database_connection',coalesce((SELECT show_database_connection FROM app_private.shortcut_runtime WHERE singleton),false)
 ) ELSE result->'settings' END);
 IF i THEN
   IF p_compact_queue_pictures THEN
     -- Project the queue metadata before building JSON so the full picture
     -- bodies are never part of the per-row aggregate.
     WITH visible_queue AS MATERIALIZED (
       SELECT q.id,q.household_id,q.contact_id,q.channel,q.message_subject,q.message_body,
         q.status,q.created_by,q.created_at,q.updated_at,q.revision,q.recipient_snapshot,q.invitation_code_snapshot,
         q.handed_to_shortcuts_at,q.shortcuts_processed_at,q.verified_sent_at,q.shortcuts_error,
         q.shortcuts_attempt_id,q.shortcuts_batch_id,q.template_snapshot_ref,
         encode(sha256(convert_to(nullif(q.message_image,'null'::jsonb)::text,'UTF8')),'hex') AS message_image_key
       FROM public.invitation_send_queue q
       WHERE NOT EXISTS (
         SELECT 1 FROM public.invitation_delivery_audit a WHERE a.queue_id=q.id AND a.action='draft_deleted'
       )
     ),
     distinct_pictures AS (
       SELECT DISTINCT ON (message_image_key) message_image_key,id
       FROM visible_queue
       WHERE message_image_key IS NOT NULL
       ORDER BY message_image_key,id
     )
     SELECT coalesce((SELECT jsonb_agg(to_jsonb(q)) FROM visible_queue q),'[]'),
       coalesce((SELECT jsonb_object_agg(p.message_image_key,app_private.expand_invitation_picture(q.message_image))
         FROM distinct_pictures p JOIN public.invitation_send_queue q ON q.id=p.id),'{}')
     INTO queue_rows,queue_pictures;
   ELSE
     SELECT coalesce(jsonb_agg(to_jsonb(q)||jsonb_build_object('message_image',
       app_private.expand_invitation_picture(q.message_image))),'[]') INTO queue_rows
     FROM public.invitation_send_queue q
     WHERE NOT EXISTS (
       SELECT 1 FROM public.invitation_delivery_audit a WHERE a.queue_id=q.id AND a.action='draft_deleted'
     );
   END IF;
 END IF;
 IF p_compact_queue_pictures THEN
   result:=result||jsonb_build_object('queuePictures',queue_pictures);
 END IF;
 RETURN result || jsonb_build_object('queue',queue_rows,'foodGroups',CASE WHEN f THEN coalesce((SELECT jsonb_agg(to_jsonb(g)) FROM public.food_groups g),'[]'::jsonb) ELSE '[]'::jsonb END);
END $$;


--
-- Name: admin_load_data(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_load_data() RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$ BEGIN RETURN public.admin_load_data(false); END $$;


--
-- Name: admin_lookup_verified_user(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_lookup_verified_user(p_email text) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
 PERFORM app_private.require_permission('administrators','edit');RETURN (SELECT jsonb_build_object('email',u.email,'verified',true) FROM auth.users u WHERE lower(u.email)=lower(btrim(p_email)) AND u.email_confirmed_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.admins WHERE user_id=u.id));
END $$;


--
-- Name: admin_manage_relation_group(text, uuid, text, text, integer, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_manage_relation_group(p_action text, p_id uuid DEFAULT NULL::uuid, p_name text DEFAULT NULL::text, p_planning_group_id text DEFAULT NULL::text, p_direction integer DEFAULT NULL::integer, p_expected jsonb DEFAULT NULL::jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE item public.relation_groups; neighbor public.relation_groups; result public.relation_groups;
BEGIN
 PERFORM app_private.require_permission('households','edit');
 PERFORM pg_advisory_xact_lock(19421,7744);
 IF p_action IS NULL OR p_action NOT IN ('save','move','delete') THEN RAISE EXCEPTION 'Invalid group action';END IF;
 IF p_id IS NOT NULL THEN
  SELECT * INTO item FROM public.relation_groups WHERE id=p_id FOR UPDATE;
  IF NOT FOUND OR to_jsonb(item) IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'Group changed. Refresh and try again.';END IF;
 END IF;
 IF p_action='save' THEN
  IF p_name IS NULL OR length(btrim(p_name)) NOT BETWEEN 1 AND 140 THEN RAISE EXCEPTION 'Enter a group name.';END IF;
  IF p_id IS NULL THEN
   IF p_planning_group_id IS NULL THEN RAISE EXCEPTION 'Choose an existing top-level group.';END IF;
   INSERT INTO public.relation_groups(name,planning_group_id,sort_order) VALUES(btrim(p_name),p_planning_group_id,coalesce((SELECT max(sort_order)+1 FROM public.relation_groups),0)) RETURNING * INTO result;
  ELSE
   UPDATE public.relation_groups SET name=btrim(p_name) WHERE id=p_id RETURNING * INTO result;
  END IF;
 ELSIF p_action='delete' THEN
  IF p_id IS NULL THEN RAISE EXCEPTION 'Choose a group.';END IF;
  DELETE FROM public.relation_groups WHERE id=p_id;RETURN jsonb_build_object('deleted',true);
 ELSE
  IF p_id IS NULL OR p_direction IS NULL OR p_direction NOT IN (-1,1) THEN RAISE EXCEPTION 'Choose a group and direction.';END IF;
  -- Normalize ties before swapping adjacent groups. Shared groups retain one global order.
  WITH ranked AS (SELECT id,row_number() OVER(ORDER BY sort_order,name,id)::integer AS n FROM public.relation_groups)
   UPDATE public.relation_groups r SET sort_order=ranked.n FROM ranked WHERE r.id=ranked.id;
  SELECT * INTO item FROM public.relation_groups WHERE id=p_id;
  SELECT * INTO neighbor FROM public.relation_groups WHERE (planning_group_id IS NULL OR planning_group_id=p_planning_group_id) AND (sort_order-item.sort_order)*p_direction>0 ORDER BY abs(sort_order-item.sort_order) LIMIT 1;
  IF FOUND THEN UPDATE public.relation_groups SET sort_order=CASE WHEN id=item.id THEN neighbor.sort_order ELSE item.sort_order END WHERE id IN(item.id,neighbor.id);END IF;
  SELECT * INTO result FROM public.relation_groups WHERE id=p_id;
 END IF;
 RETURN to_jsonb(result);
END $$;


--
-- Name: admin_move_food_category(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_move_food_category(p_category_id uuid, p_direction integer) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE parent uuid;ids uuid[];position integer;target integer;swap uuid;
BEGIN
 PERFORM app_private.require_permission('food','edit');PERFORM pg_advisory_xact_lock(19421,7745);
 IF p_direction IS NULL OR p_direction NOT IN(-1,1) THEN RAISE EXCEPTION 'Direction must be -1 or 1';END IF;
 SELECT parent_id INTO parent FROM public.food_categories WHERE id=p_category_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Category not found';END IF;
 SELECT array_agg(id ORDER BY sort_order,lower(name),id) INTO ids FROM public.food_categories WHERE parent_id IS NOT DISTINCT FROM parent;
 position:=array_position(ids,p_category_id);target:=position+p_direction;
 IF target<1 OR target>cardinality(ids) THEN RETURN;END IF;
 swap:=ids[position];ids[position]:=ids[target];ids[target]:=swap;
 UPDATE public.food_categories c SET sort_order=ordered.ordinality::integer FROM unnest(ids) WITH ORDINALITY ordered(id,ordinality) WHERE c.id=ordered.id;
END $$;


--
-- Name: admin_move_food_item(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_move_food_item(p_food_item_id uuid, p_direction integer) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE v_category text;v_order uuid[];v_position integer;v_target integer;v_tmp uuid;
BEGIN PERFORM app_private.require_admin_operation('admin_move_food_item');
 IF auth.uid() IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501'; END IF;
 IF p_direction NOT IN (-1,1) THEN RAISE EXCEPTION 'Direction must be -1 or 1'; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(19421,7745);
 SELECT category INTO v_category FROM public.food_items WHERE id=p_food_item_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Food item not found'; END IF;
 SELECT array_agg(id ORDER BY sort_order,lower(name_en),id) INTO v_order FROM public.food_items
 WHERE category IS NOT DISTINCT FROM v_category;
 v_position:=array_position(v_order,p_food_item_id);v_target:=v_position+p_direction;
 IF v_target<1 OR v_target>array_length(v_order,1) THEN RETURN; END IF;
 v_tmp:=v_order[v_position];v_order[v_position]:=v_order[v_target];v_order[v_target]:=v_tmp;
 UPDATE public.food_items f SET sort_order=ordered.ordinality::integer,updated_at=now()
 FROM unnest(v_order) WITH ORDINALITY AS ordered(id,ordinality) WHERE f.id=ordered.id;
END $$;


--
-- Name: admin_move_guest(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_move_guest(p_guest_id uuid, p_household_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE g public.guests%ROWTYPE; target public.households%ROWTYPE;
BEGIN PERFORM app_private.require_admin_operation('admin_move_guest');
 IF auth.uid() IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 SELECT * INTO g FROM public.guests WHERE id=p_guest_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Guest not found'; END IF;
 PERFORM 1 FROM public.households WHERE id IN(g.household_id,p_household_id) ORDER BY id FOR UPDATE;
 SELECT * INTO target FROM public.households WHERE id=p_household_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Destination household not found'; END IF;
 IF g.household_id=p_household_id THEN RETURN; END IF;
 IF g.archived_at IS NOT NULL OR EXISTS(SELECT 1 FROM public.households WHERE id IN(g.household_id,p_household_id) AND (archived_at IS NOT NULL OR rsvp_state<>'open')) OR EXISTS(SELECT 1 FROM public.rsvp_submissions WHERE household_id IN(g.household_id,p_household_id)) OR EXISTS(SELECT 1 FROM public.guest_session_responses WHERE guest_id=p_guest_id) OR EXISTS(SELECT 1 FROM public.rsvp_response_audit WHERE guest_id=p_guest_id) THEN RAISE EXCEPTION 'Move requires active households and guest without RSVP history'; END IF;
 -- Freeze the old effective assignment for EVERY session, including inactive sessions.
 INSERT INTO public.guest_session_overrides(guest_id,session_id,is_invited)
 SELECT g.id,s.id,coalesce(o.is_invited,d.is_invited,false) FROM public.event_sessions s
 LEFT JOIN public.household_session_defaults d ON d.household_id=g.household_id AND d.session_id=s.id
 LEFT JOIN public.guest_session_overrides o ON o.guest_id=g.id AND o.session_id=s.id
 ON CONFLICT(guest_id,session_id) DO UPDATE SET is_invited=excluded.is_invited;
 UPDATE public.guests SET household_id=p_household_id,updated_at=now() WHERE id=p_guest_id;
END $$;


--
-- Name: admin_move_household(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_move_household(p_household_id uuid, p_direction integer) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE v_planning_group text;v_group uuid;v_parent uuid;v_order uuid[];v_position integer;v_target integer;v_tmp uuid;
BEGIN PERFORM app_private.require_admin_operation('admin_move_household');
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501'; END IF;
  IF p_direction NOT IN (-1,1) THEN RAISE EXCEPTION 'Direction must be -1 or 1'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(19421,7744);
  SELECT planning_group_id,relation_group_id,parent_id INTO v_planning_group,v_group,v_parent FROM public.households WHERE id=p_household_id AND archived_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Household not found'; END IF;
  SELECT array_agg(id ORDER BY sort_order,lower(household_name),id) INTO v_order
  FROM public.households WHERE archived_at IS NULL AND planning_group_id=v_planning_group AND relation_group_id IS NOT DISTINCT FROM v_group AND parent_id IS NOT DISTINCT FROM v_parent;
  v_position:=array_position(v_order,p_household_id);v_target:=v_position+p_direction;
  IF v_target<1 OR v_target>array_length(v_order,1) THEN RETURN; END IF;
  v_tmp:=v_order[v_position];v_order[v_position]:=v_order[v_target];v_order[v_target]:=v_tmp;
  UPDATE public.households h SET sort_order=ordered.ordinality::integer,updated_at=now()
    FROM unnest(v_order) WITH ORDINALITY AS ordered(id,ordinality) WHERE h.id=ordered.id;
END $$;


--
-- Name: admin_move_language(text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_move_language(p_code text, p_direction integer) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE v_order text[]; v_position integer; v_target integer;
BEGIN PERFORM app_private.require_admin_operation('admin_move_language');
 PERFORM app_private.require_live_session();
 IF NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501'; END IF;
 IF p_direction IS NULL OR p_direction NOT IN (-1,1) THEN RAISE EXCEPTION 'Direction must be -1 or 1'; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(19421,7744);
 SELECT array_agg(language_code ORDER BY sort_order,language_code) INTO v_order FROM public.event_languages;
 v_position:=array_position(v_order,p_code);
 IF v_position IS NULL THEN RAISE EXCEPTION 'Language not found'; END IF;
 v_target:=v_position+p_direction;
 IF v_target<1 OR v_target>cardinality(v_order) THEN RETURN; END IF;
 v_order[v_position]:=v_order[v_target];
 v_order[v_target]:=p_code;
 UPDATE public.event_languages AS language SET sort_order=ordered.ordinality::integer
 FROM unnest(v_order) WITH ORDINALITY AS ordered(code,ordinality)
 WHERE language.language_code=ordered.code AND language.sort_order IS DISTINCT FROM ordered.ordinality::integer;
END $$;


--
-- Name: admin_move_other_category(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_move_other_category(p_category_id uuid, p_direction integer) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE ids uuid[];position integer;target integer;
BEGIN PERFORM app_private.require_admin_operation('admin_move_other_category');
 PERFORM app_private.require_live_session();
 IF NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501';END IF;
 IF p_direction IS NULL OR p_direction NOT IN (-1,1) THEN RAISE EXCEPTION 'Direction must be -1 or 1';END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 SELECT array_agg(id ORDER BY sort_order,lower(name),id) INTO ids FROM public.other_categories;
 position:=array_position(ids,p_category_id);
 IF position IS NULL THEN RAISE EXCEPTION 'Category not found';END IF;
 target:=position+p_direction;
 IF target BETWEEN 1 AND cardinality(ids) THEN
  ids[position]:=ids[target];ids[target]:=p_category_id;
  UPDATE public.other_categories category SET sort_order=ordering.ordinality::integer,updated_at=clock_timestamp()
  FROM unnest(ids) WITH ORDINALITY AS ordering(id,ordinality)
  WHERE category.id=ordering.id AND (category.sort_order IS DISTINCT FROM ordering.ordinality::integer OR category.id IN (p_category_id,ids[position]));
 END IF;
 RETURN (SELECT coalesce(jsonb_agg(to_jsonb(category) ORDER BY sort_order,lower(name),id),'[]'::jsonb) FROM public.other_categories category);
END $$;


--
-- Name: admin_move_session(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_move_session(p_session_id uuid, p_direction integer) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE v_order uuid[]; v_position integer; v_target integer;
BEGIN PERFORM app_private.require_admin_operation('admin_move_session');
 PERFORM app_private.require_live_session();
 IF NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501'; END IF;
 IF p_direction IS NULL OR p_direction NOT IN (-1,1) THEN RAISE EXCEPTION 'Direction must be -1 or 1'; END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 SELECT array_agg(id ORDER BY sort_order,lower(name),id) INTO v_order FROM public.event_sessions;
 v_position:=array_position(v_order,p_session_id);
 IF v_position IS NULL THEN RAISE EXCEPTION 'Session not found'; END IF;
 v_target:=v_position+p_direction;
 IF v_target<1 OR v_target>cardinality(v_order) THEN RETURN; END IF;
 v_order[v_position]:=v_order[v_target];
 v_order[v_target]:=p_session_id;
 UPDATE public.event_sessions AS session SET sort_order=ordered.ordinality::integer
 FROM unnest(v_order) WITH ORDINALITY AS ordered(id,ordinality)
 WHERE session.id=ordered.id AND session.sort_order IS DISTINCT FROM ordered.ordinality::integer;
END $$;


--
-- Name: admin_move_venue(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_move_venue(p_venue_id uuid, p_direction integer) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE ids uuid[];position integer;target integer;
BEGIN PERFORM app_private.require_admin_operation('admin_move_venue');
 PERFORM app_private.require_live_session();
 IF NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501';END IF;
 IF p_direction IS NULL OR p_direction NOT IN (-1,1) THEN RAISE EXCEPTION 'Direction must be -1 or 1';END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 SELECT array_agg(id ORDER BY sort_order,lower(name),id) INTO ids FROM public.event_locations;
 position:=array_position(ids,p_venue_id);
 IF position IS NULL THEN RAISE EXCEPTION 'Venue not found';END IF;
 target:=position+p_direction;
 IF target<1 OR target>cardinality(ids) THEN RETURN;END IF;
 ids[position]:=ids[target];ids[target]:=p_venue_id;
 UPDATE public.event_locations venue SET sort_order=ordering.ordinality::integer
 FROM unnest(ids) WITH ORDINALITY AS ordering(id,ordinality)
 WHERE venue.id=ordering.id AND venue.sort_order IS DISTINCT FROM ordering.ordinality::integer;
END $$;


--
-- Name: admin_my_invitation(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_my_invitation() RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE e text;
BEGIN
 PERFORM app_private.require_live_session();
 SELECT lower(email) INTO e FROM auth.users WHERE id=auth.uid() AND email_confirmed_at IS NOT NULL;
 RETURN (SELECT jsonb_build_object('id',i.id,'name',i.name,'email',i.email,'expires_at',i.expires_at,'needs_password',(SELECT coalesce(encrypted_password,'')='' FROM auth.users WHERE id=auth.uid())) FROM public.admin_invitations i WHERE i.email=e AND i.status='pending' AND i.delivery_state='sent' AND i.expires_at>clock_timestamp() AND EXISTS(SELECT 1 FROM public.admins WHERE user_id=i.invited_by));
END $$;


--
-- Name: admin_order_guest(uuid, integer, uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_order_guest(p_guest_id uuid, p_direction integer, p_expected_order uuid[] DEFAULT NULL::uuid[]) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE h uuid;ids uuid[];position integer;target integer;swap uuid;
BEGIN
 PERFORM app_private.require_permission('households','edit');PERFORM pg_advisory_xact_lock(19421,7744);
 IF p_direction IS NULL OR p_direction NOT IN (-1,1) THEN RAISE EXCEPTION 'Invalid guest order direction';END IF;
 SELECT household_id INTO h FROM public.guests g WHERE id=p_guest_id AND archived_at IS NULL AND EXISTS(SELECT 1 FROM public.households WHERE id=g.household_id AND archived_at IS NULL);
 IF NOT FOUND THEN RAISE EXCEPTION 'Active guest not found';END IF;
 SELECT array_agg(id ORDER BY is_child,sort_order NULLS LAST,lower(first_name),lower(coalesce(last_name,'')),id) INTO ids FROM public.guests WHERE household_id=h AND archived_at IS NULL;
 IF p_expected_order IS NOT NULL THEN
  IF cardinality(p_expected_order)<>cardinality(ids) OR (SELECT count(DISTINCT id) FROM unnest(p_expected_order) id)<>cardinality(ids) OR EXISTS(SELECT 1 FROM unnest(p_expected_order) id WHERE id IS NULL OR NOT(id=ANY(ids))) THEN RAISE EXCEPTION 'Guest list changed; refresh and try again';END IF;
  -- Equal/null manual positions may use the client's locale-aware name tie-break.
  IF EXISTS(SELECT 1 FROM unnest(p_expected_order) WITH ORDINALITY e(id,pos)
    JOIN public.guests g ON g.id=e.id
    JOIN unnest(p_expected_order) WITH ORDINALITY e2(id,pos) ON e2.pos>e.pos
    JOIN public.guests g2 ON g2.id=e2.id
    WHERE g.is_child=g2.is_child AND g.sort_order IS NOT NULL AND g2.sort_order IS NOT NULL AND g.sort_order>g2.sort_order)
  THEN RAISE EXCEPTION 'Guest order changed; refresh and try again';END IF;
  IF EXISTS(SELECT 1 FROM unnest(p_expected_order) WITH ORDINALITY e(id,pos) JOIN public.guests g ON g.id=e.id WHERE g.is_child AND EXISTS(SELECT 1 FROM unnest(p_expected_order) WITH ORDINALITY e2(id,pos) JOIN public.guests g2 ON g2.id=e2.id WHERE NOT g2.is_child AND e2.pos>e.pos)) THEN RAISE EXCEPTION 'Guest order changed; refresh and try again';END IF;
  ids:=p_expected_order;
 END IF;
 position:=array_position(ids,p_guest_id);target:=position+p_direction;
 IF target<1 OR target>cardinality(ids) THEN RETURN;END IF;
 IF (SELECT is_child FROM public.guests WHERE id=ids[position]) IS DISTINCT FROM (SELECT is_child FROM public.guests WHERE id=ids[target]) THEN RETURN;END IF;
 swap:=ids[position];ids[position]:=ids[target];ids[target]:=swap;
 UPDATE public.guests g SET sort_order=ordered.ordinality::integer,updated_at=now() FROM unnest(ids) WITH ORDINALITY ordered(id,ordinality) WHERE g.id=ordered.id;
END $$;


--
-- Name: admin_prepare_invitation(text, text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_prepare_invitation(p_email text, p_name text, p_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
DECLARE actor uuid; e text:=lower(btrim(coalesce(p_email,''))); n text:=btrim(coalesce(p_name,'')); i public.admin_invitations%ROWTYPE; existing_confirmed boolean;
BEGIN PERFORM app_private.require_admin_operation('admin_prepare_invitation');
 actor:=app_private.require_live_session();
 IF NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501';END IF;
 IF e !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' OR length(e)>254 OR length(n) NOT BETWEEN 1 AND 120 THEN RAISE EXCEPTION 'Enter a valid email and display name';END IF;
 -- Serialize reservations globally: enforce limits even for different emails.
 PERFORM pg_advisory_xact_lock(192837465);
 IF EXISTS(SELECT 1 FROM public.admins a JOIN auth.users u ON u.id=a.user_id WHERE lower(u.email)=e) THEN RAISE EXCEPTION 'This person is already an administrator';END IF;
 SELECT * INTO i FROM public.admin_invitations WHERE email=e FOR UPDATE;
 IF p_id IS NOT NULL AND (i.id IS NULL OR i.id<>p_id OR i.status<>'pending') THEN RAISE EXCEPTION 'Pending invitation not found';END IF;
 IF i.id IS NOT NULL AND i.status='pending' AND p_id IS NULL THEN RAISE EXCEPTION 'A pending invitation already exists. Use Resend or Cancel';END IF;
 IF i.id IS NOT NULL AND i.last_attempt_at>clock_timestamp()-interval '60 seconds' THEN RAISE EXCEPTION 'Wait one minute before sending again';END IF;
 IF i.status='pending' AND i.delivery_state='sending' AND i.last_attempt_at>clock_timestamp()-interval '2 minutes' THEN RAISE EXCEPTION 'An invitation email is already being sent';END IF;
 IF (SELECT count(*) FROM public.admin_invitation_audit WHERE action='email_requested' AND created_at>clock_timestamp()-interval '1 hour' AND actor_user_id=actor)>=10 OR (SELECT count(*) FROM public.admin_invitation_audit WHERE action='email_requested' AND created_at>clock_timestamp()-interval '1 hour')>=30 THEN RAISE EXCEPTION 'Invitation sending limit reached. Try again later';END IF;
 INSERT INTO public.admin_invitations(email,name,invited_by) VALUES(e,n,actor)
 ON CONFLICT(email) DO UPDATE SET name=n,invited_by=actor,status='pending',delivery_state='sending',attempt_id=gen_random_uuid(),attempts=public.admin_invitations.attempts+1,last_attempt_at=clock_timestamp(),expires_at=clock_timestamp()+interval '7 days',accepted_by=NULL,accepted_at=NULL,last_error_code=NULL,sent_at=NULL RETURNING * INTO i;
 INSERT INTO public.admin_invitation_audit(invitation_id,actor_user_id,action,email,details) VALUES(i.id,actor,'email_requested',e,jsonb_build_object('name',n,'attempt',i.attempts));
 SELECT EXISTS(SELECT 1 FROM auth.users WHERE lower(email)=e AND email_confirmed_at IS NOT NULL) INTO existing_confirmed;
 RETURN jsonb_build_object('id',i.id,'email',e,'attempt_id',i.attempt_id,'existing_confirmed',existing_confirmed);
END $_$;


--
-- Name: admin_preview_backup(jsonb, text, text[], boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_preview_backup(p_backup jsonb, p_mode text DEFAULT NULL::text, p_sections text[] DEFAULT NULL::text[], p_include_logs boolean DEFAULT NULL::boolean) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE candidate jsonb;report jsonb;result jsonb;
BEGIN
 PERFORM app_private.require_admin_operation('admin_preview_backup');
 candidate:=app_private.select_backup(p_backup,p_mode,p_sections,p_include_logs);
 report:=app_private.validate_backup(candidate);
 BEGIN
  result:=app_private.restore_backup(candidate);
  RAISE EXCEPTION USING ERRCODE='P0199',MESSAGE='restore_preview_rollback';
 EXCEPTION WHEN SQLSTATE 'P0199' THEN RETURN report||jsonb_build_object('can_restore',true);
 WHEN OTHERS THEN RETURN report||jsonb_build_object('can_restore',false,'reason',SQLERRM);
 END;
END $$;


--
-- Name: admin_query_logs_filtered(text, text[], text[], text, timestamp with time zone, timestamp with time zone, timestamp with time zone, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_query_logs_filtered(p_search text, p_categories text[], p_actions text[], p_actor text, p_from timestamp with time zone, p_to timestamp with time zone, p_before_at timestamp with time zone, p_before_key text, p_limit integer) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE result jsonb;
BEGIN
    PERFORM app_private.require_admin_operation('admin_query_logs');
    IF auth.uid() IS NULL OR NOT public.is_admin() THEN
        RAISE EXCEPTION 'Administrator access required' USING ERRCODE = '42501';
    END IF;
    IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 OR length(coalesce(p_search, '')) > 200
        OR p_actor IS NULL OR p_actor NOT IN ('all', 'guest', 'admin')
        OR p_actions IS NULL OR cardinality(p_actions) > 100 OR array_ndims(p_actions) > 1
        OR EXISTS (SELECT FROM unnest(p_actions) a(action) WHERE action IS NULL OR length(action) NOT BETWEEN 1 AND 80)
        OR (p_from IS NOT NULL AND p_to IS NOT NULL AND p_from >= p_to)
        OR ((p_before_at IS NULL) <> (p_before_key IS NULL)) THEN
        RAISE EXCEPTION 'Invalid log filters';
    END IF;
    IF p_categories IS NULL OR cardinality(p_categories) > 10 OR array_ndims(p_categories) > 1
        OR EXISTS (
            SELECT FROM unnest(p_categories) c(category)
            WHERE category IS NULL OR category NOT IN ('households', 'guests', 'contacts', 'rsvp', 'invitations',
                'login', 'venues', 'sessions', 'food', 'administrators')
        ) THEN
        RAISE EXCEPTION 'Invalid log category';
    END IF;

    WITH scoped AS NOT MATERIALIZED (
        SELECT e.* FROM app_private.administration_log_entries e
        WHERE (cardinality(p_categories) = 0 OR e.category = ANY(p_categories))
          AND CASE p_actor
            -- A missing actor alone cannot distinguish a guest action from a system event.
            WHEN 'guest' THEN e.actor_user_id IS NULL AND (
                (e.category = 'rsvp' AND e.action IN ('submitted', 'response_submitted'))
                OR (e.category = 'invitations' AND e.action = 'opened')
            )
            -- Raw Auth service events can be automatic and name the affected account.
            WHEN 'admin' THEN e.actor_user_id IS NOT NULL AND e.event_key NOT LIKE 'auth:%'
            ELSE true
          END
    ), filtered AS (
        SELECT e.*,
            btrim(concat_ws(' ', nullif(btrim(h.household_name), ''), nullif(btrim(h.last_name), ''))) AS household_name,
            coalesce(a.name, u.email, CASE
                WHEN e.category = 'invitations' AND e.action = 'opened' THEN 'Guest'
                WHEN e.actor_user_id IS NULL THEN 'Guest / system'
                ELSE 'Administrator'
            END) AS actor
        FROM scoped e
        LEFT JOIN public.households h ON h.id = e.household_id
        LEFT JOIN public.admins a ON a.user_id = e.actor_user_id
        LEFT JOIN auth.users u ON u.id = e.actor_user_id
        WHERE (cardinality(p_actions) = 0 OR e.action = ANY(p_actions))
          AND (p_from IS NULL OR e.occurred_at >= p_from) AND (p_to IS NULL OR e.occurred_at < p_to)
          AND (p_before_at IS NULL OR (e.occurred_at, e.event_key) < (p_before_at, p_before_key))
          AND (coalesce(btrim(p_search), '') = '' OR position(lower(btrim(p_search)) IN
              lower(concat_ws(' ', e.subject, h.household_name, h.last_name, a.name, u.email, e.category, e.action, e.details::text))) > 0)
        ORDER BY e.occurred_at DESC, e.event_key DESC LIMIT p_limit + 1
    ), numbered AS (
        SELECT *, row_number() OVER (ORDER BY occurred_at DESC, event_key DESC) AS n FROM filtered
    )
    SELECT jsonb_build_object(
        'entries', coalesce(jsonb_agg(to_jsonb(numbered) - 'n' ORDER BY occurred_at DESC, event_key DESC)
            FILTER (WHERE n <= p_limit), '[]'::jsonb),
        'has_more', count(*) > p_limit,
        'actions', (SELECT coalesce(jsonb_agg(action ORDER BY action), '[]'::jsonb)
            FROM (SELECT DISTINCT action FROM scoped) available)
    ) INTO result FROM numbered;
    RETURN result;
END $$;


--
-- Name: admin_query_logs(text, text, text, timestamp with time zone, timestamp with time zone, timestamp with time zone, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_query_logs(p_search text DEFAULT ''::text, p_category text DEFAULT ''::text, p_action text DEFAULT ''::text, p_from timestamp with time zone DEFAULT NULL::timestamp with time zone, p_to timestamp with time zone DEFAULT NULL::timestamp with time zone, p_before_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_before_key text DEFAULT NULL::text, p_limit integer DEFAULT 50) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
    SELECT public.admin_query_logs_filtered(p_search,
        CASE WHEN coalesce(p_category, '') = '' THEN ARRAY[]::text[] ELSE ARRAY[p_category] END,
        CASE WHEN coalesce(p_action, '') = '' THEN ARRAY[]::text[] ELSE ARRAY[p_action] END,
        'all', p_from, p_to, p_before_at, p_before_key, p_limit)
$$;


CREATE FUNCTION public.admin_household_rsvp_history(
    p_household_id uuid, p_before_at timestamptz DEFAULT NULL, p_before_key text DEFAULT NULL, p_limit integer DEFAULT 20
) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
    AS $$
DECLARE result jsonb; cursor_valid boolean; show_food boolean; show_notes boolean;
BEGIN
    PERFORM app_private.require_permission('invites','view');
    IF p_household_id IS NULL OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50
        OR ((p_before_at IS NULL) <> (p_before_key IS NULL))
        OR (p_before_at IS NOT NULL AND (NOT isfinite(p_before_at) OR length(p_before_key) NOT BETWEEN 1 AND 80)) THEN
        RAISE EXCEPTION 'Invalid RSVP history page';
    END IF;
    show_food := public.admin_has_permission('food','view');
    show_notes := public.admin_has_permission('full');

    -- Page through the household's existing audit sources before expanding individual answers.
    WITH events AS NOT MATERIALIZED (
        SELECT 'submission:' || s.id AS event_key, s.submitted_at AS occurred_at,
            'submitted'::text AS action, s.id AS submission_id, NULL::bigint AS audit_id
        FROM public.rsvp_submissions s WHERE s.household_id=p_household_id
        UNION ALL
        SELECT 'rsvp-household:' || a.id, a.created_at, a.action, NULL, a.id
        FROM public.rsvp_household_audit a WHERE a.household_id=p_household_id AND a.action<>'submitted'
        UNION ALL
        SELECT 'rsvp-response:' || a.id, a.created_at, a.action, NULL, a.id
        FROM public.rsvp_response_audit a WHERE a.household_id=p_household_id AND a.action='admin_correction'
        UNION ALL
        SELECT 'management:' || a.id, a.created_at,
            CASE WHEN a.entity_type='food_interest' THEN 'food_interest' ELSE 'guest_added' END, NULL, a.id
        FROM public.management_audit a WHERE a.household_id=p_household_id
            AND ((show_food AND a.entity_type='food_interest' AND a.action='update')
                OR (a.entity_type='guests' AND a.action='insert'))
    ), cursor_check AS (
        SELECT p_before_at IS NULL OR EXISTS (
            SELECT 1 FROM events e WHERE (e.occurred_at,e.event_key)=(p_before_at,p_before_key)
        ) AS valid
    ), page AS MATERIALIZED (
        SELECT e.* FROM events e
        WHERE p_before_at IS NULL OR (e.occurred_at,e.event_key)<(p_before_at,p_before_key)
        ORDER BY e.occurred_at DESC, e.event_key DESC LIMIT p_limit+1
    ), displayed AS (
        SELECT e.event_key, e.occurred_at, e.action, a.name AS actor,
            CASE e.action
                WHEN 'submitted' THEN jsonb_build_object('source',s.source,'responses',answers.items,'response_count',answers.total)
                WHEN 'admin_correction' THEN jsonb_build_object('guest',nullif(concat_ws(' ',g.first_name,g.last_name),''),
                    'session',session.name,'before',r.previous_status,'after',r.new_status)
                WHEN 'late_submission_authorized' THEN jsonb_build_object('until',late.until)
                WHEN 'food_interest' THEN jsonb_build_object('before',m.before_value->'food_interest','after',m.after_value->'food_interest')
                WHEN 'guest_added' THEN jsonb_build_object('guest',nullif(concat_ws(' ',
                    guest_name.value->>'first_name',guest_name.value->>'last_name'),''))
                ELSE '{}'::jsonb
            END || CASE WHEN show_notes AND note.reason IS NOT NULL THEN jsonb_build_object('reason',note.reason)
                ELSE '{}'::jsonb END AS details
        FROM (SELECT * FROM page ORDER BY occurred_at DESC,event_key DESC LIMIT p_limit) e
        LEFT JOIN public.rsvp_submissions s ON s.id=e.submission_id AND s.household_id=p_household_id
        LEFT JOIN LATERAL (
            SELECT audit.actor_user_id,audit.reason FROM public.rsvp_household_audit audit
            WHERE audit.household_id=p_household_id AND audit.submission_id=s.id AND audit.action='submitted'
            ORDER BY audit.id LIMIT 1
        ) submitted ON true
        LEFT JOIN public.rsvp_household_audit h ON e.action IN ('late_submission_authorized','reopened','admin_locked')
            AND h.id=e.audit_id AND h.household_id=p_household_id
        LEFT JOIN public.rsvp_response_audit r ON e.action='admin_correction' AND r.id=e.audit_id AND r.household_id=p_household_id
        LEFT JOIN public.management_audit m ON e.action IN ('food_interest','guest_added')
            AND m.id=e.audit_id AND m.household_id=p_household_id
        LEFT JOIN public.admins a ON a.user_id=coalesce(submitted.actor_user_id,h.actor_user_id,r.actor_user_id,m.actor_user_id)
        LEFT JOIN public.guests g ON g.id=r.guest_id AND g.household_id=p_household_id
        LEFT JOIN public.event_sessions session ON session.id=r.session_id
        LEFT JOIN LATERAL (
            SELECT prior.after_value->>'late_submission_until' AS until FROM public.management_audit prior
            WHERE h.action='late_submission_authorized' AND prior.household_id=p_household_id
                AND prior.entity_type='households' AND prior.action='update' AND prior.actor_user_id=h.actor_user_id
                AND prior.created_at=h.created_at AND prior.after_value->>'late_submission_until' IS NOT NULL
                AND prior.after_value->>'late_submission_until' IS DISTINCT FROM prior.before_value->>'late_submission_until'
            ORDER BY prior.id DESC LIMIT 1
        ) late ON true
        LEFT JOIN LATERAL (
            -- Add guest in Households creates a placeholder and fills in its name in the same write.
            SELECT coalesce((SELECT prior.after_value FROM public.management_audit prior
                WHERE prior.household_id=p_household_id AND prior.entity_type='guests' AND prior.action='update'
                  AND prior.entity_id=m.entity_id AND prior.actor_user_id=m.actor_user_id
                  AND prior.created_at=m.created_at AND prior.id>m.id
                ORDER BY prior.id LIMIT 1), m.after_value) AS value
            WHERE e.action='guest_added'
        ) guest_name ON true
        LEFT JOIN LATERAL (
            SELECT prior.after_value->>'note' AS reason FROM public.management_audit prior
            WHERE show_notes AND e.action='guest_added' AND prior.household_id=p_household_id
                AND prior.entity_type='rsvp_guest_addition' AND prior.action='insert'
                AND prior.actor_user_id=m.actor_user_id AND prior.created_at=m.created_at AND prior.id>m.id
            ORDER BY prior.id LIMIT 1
        ) addition_note ON true
        CROSS JOIN LATERAL (SELECT CASE e.action WHEN 'food_interest' THEN m.after_value->>'reason'
            WHEN 'guest_added' THEN addition_note.reason ELSE coalesce(submitted.reason,h.reason,r.reason)
            END AS reason) note
        LEFT JOIN LATERAL (
            SELECT s.submission_snapshot AS snapshot WHERE jsonb_typeof(s.submission_snapshot)='array'
        ) snapshot ON true
        LEFT JOIN LATERAL (
            SELECT coalesce(jsonb_agg(jsonb_build_object('guest',nullif(concat_ws(' ',person.first_name,person.last_name),''),
                'session',session.name,'status',answer.response->>'status') ORDER BY answer.position),'[]'::jsonb) AS items,
                jsonb_array_length(snapshot.snapshot) AS total
            FROM (SELECT response,position FROM jsonb_array_elements(snapshot.snapshot) WITH ORDINALITY item(response,position)
                ORDER BY position LIMIT 100) answer
            LEFT JOIN public.guests person ON person.household_id=p_household_id AND person.id::text=answer.response->>'guest_id'
            LEFT JOIN public.event_sessions session ON session.id::text=answer.response->>'session_id'
        ) answers ON s.id IS NOT NULL
    )
    SELECT jsonb_build_object('entries',coalesce((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.occurred_at DESC,d.event_key DESC)
        FROM displayed d),'[]'::jsonb),'has_more',(SELECT count(*)>p_limit FROM page)),
        (SELECT valid FROM cursor_check) INTO result,cursor_valid;
    IF NOT cursor_valid THEN RAISE EXCEPTION 'Invalid RSVP history page'; END IF;
    RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.admin_household_rsvp_history(uuid,timestamptz,text,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.admin_household_rsvp_history(uuid,timestamptz,text,integer) TO authenticated;


--
-- Name: admin_record_delivery_sent(uuid, integer, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_record_delivery_sent(p_queue_id uuid, p_expected_revision integer, p_note text DEFAULT NULL::text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE q public.invitation_send_queue%ROWTYPE;
BEGIN PERFORM app_private.require_admin_operation('admin_record_delivery_sent');
 IF auth.uid() IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501';END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 SELECT * INTO q FROM public.invitation_send_queue WHERE id=p_queue_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Delivery not found';END IF;
 IF q.status<>'sent' AND q.revision IS DISTINCT FROM p_expected_revision THEN RAISE EXCEPTION 'Delivery changed; refresh and try again';END IF;
 RETURN public.admin_confirm_invitation_sent(p_queue_id,p_note);
END $$;


--
-- Name: admin_record_delivery_sent(uuid, integer, text, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_record_delivery_sent(p_queue_id uuid, p_expected_revision integer, p_note text, p_expected_snapshot jsonb) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE delivery record;service text;recipient_type text;recipient_value text;
BEGIN
 PERFORM app_private.require_permission('invites');
 PERFORM app_private.require_permission('sendInvites');
 PERFORM pg_advisory_xact_lock(19421,7744);

 -- Check the prepared row against the preview while the same lock that protects
 -- delivery edits and confirmation is held. Avoid reading the picture or the rest of the dashboard.
 SELECT q.id,q.household_id,q.status,q.revision,q.channel,q.message_body,
  q.invitation_code_snapshot,q.recipient_snapshot,h.invite_code
 INTO delivery
 FROM public.invitation_send_queue q
 JOIN public.households h ON h.id=q.household_id AND h.archived_at IS NULL
 WHERE q.id=p_queue_id
   AND q.id=(SELECT latest.id FROM public.invitation_send_queue latest
             WHERE latest.household_id=q.household_id AND latest.status<>'cancelled'
             ORDER BY latest.created_at DESC,latest.updated_at DESC,latest.id DESC LIMIT 1);
 IF NOT FOUND OR delivery.status<>'ready' OR delivery.revision IS DISTINCT FROM p_expected_revision
    OR delivery.invite_code IS NULL OR delivery.invitation_code_snapshot IS DISTINCT FROM delivery.invite_code THEN
  RAISE EXCEPTION 'Delivery changed; refresh and try again';
 END IF;

 service:=CASE delivery.channel WHEN 'manual' THEN 'none' ELSE delivery.channel END;
 IF service='sms' THEN
  SELECT CASE WHEN (CASE WHEN c.id IS NULL THEN g.preferred_contact_method ELSE c.preferred_method END)='sms'
    THEN 'sms' ELSE 'messages' END INTO service
  FROM public.households h
  LEFT JOIN public.household_contacts c ON c.household_id=h.id AND c.is_household_primary AND c.archived_at IS NULL
  LEFT JOIN (public.guests g JOIN public.households source ON source.id=g.household_id AND source.archived_at IS NULL)
    ON g.id=h.primary_guest_id AND NOT g.is_child AND g.archived_at IS NULL
  WHERE h.id=delivery.household_id;
 END IF;
 recipient_type:=delivery.recipient_snapshot->>'contact_type';
 recipient_value:=delivery.recipient_snapshot->>'contact_value';

 IF jsonb_build_object(
    'household_id',delivery.household_id,'actor_user_id',auth.uid(),
    'channel',delivery.channel,'invitation_code',delivery.invite_code,'body',delivery.message_body,
    'service',service,'recipient_value',recipient_value,'recipient_type',recipient_type
 ) IS DISTINCT FROM p_expected_snapshot THEN
  RAISE EXCEPTION 'Delivery changed; refresh and try again';
 END IF;

 RETURN public.admin_record_delivery_sent(p_queue_id,p_expected_revision,p_note);
END $$;


--
-- Name: admin_record_session(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_record_session(p_action text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE sid uuid;started timestamptz;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501';END IF;
 IF p_action IS NULL OR p_action NOT IN ('login','logout_requested') THEN RAISE EXCEPTION 'Invalid session action';END IF;
 sid:=nullif(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'session_id','')::uuid;
 SELECT created_at INTO started FROM auth.sessions WHERE id=sid AND user_id=auth.uid();
 IF NOT FOUND THEN RAISE EXCEPTION 'Verified sign-in session required';END IF;
 INSERT INTO public.admin_session_audit(actor_user_id,session_id,action,created_at) VALUES(auth.uid(),sid,p_action,CASE WHEN p_action='login' THEN started ELSE clock_timestamp() END) ON CONFLICT(session_id,action) DO NOTHING;
END $$;


--
-- Name: admin_record_share_handoff(uuid, integer, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_record_share_handoff(p_queue_id uuid, p_expected_revision integer, p_handoff_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE q public.invitation_send_queue;
BEGIN
 PERFORM app_private.require_permission('sendInvites');
 PERFORM pg_advisory_xact_lock(19421,7744);
 PERFORM public.admin_authorize_device_send(p_queue_id);
 IF p_handoff_id IS NULL THEN RAISE EXCEPTION 'Invalid share handoff';END IF;
 SELECT * INTO q FROM public.invitation_send_queue WHERE id=p_queue_id FOR UPDATE;
 IF p_expected_revision IS DISTINCT FROM q.revision THEN RAISE EXCEPTION 'Delivery changed; refresh and try again';END IF;
 INSERT INTO public.invitation_delivery_audit(queue_id,actor_user_id,action,previous_value,new_value)
 VALUES(q.id,auth.uid(),'share_handoff_completed',jsonb_build_object('status',q.status),jsonb_build_object('status',q.status,'handoff_id',p_handoff_id,'delivery_confirmed',false)) ON CONFLICT DO NOTHING;
END $$;


--
-- Name: admin_remove_member(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_remove_member(p_user_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE a public.admins%ROWTYPE;
BEGIN
 PERFORM app_private.require_permission('administrators','edit');PERFORM pg_advisory_xact_lock(42319,11);SELECT * INTO a FROM public.admins WHERE user_id=p_user_id FOR UPDATE;IF NOT FOUND THEN RAISE EXCEPTION 'Administrator not found';END IF;
 IF a.access_state='active' THEN RAISE EXCEPTION 'Suspend this administrator before removal';END IF;
 IF a.access_permissions->>'preset'='full' AND NOT public.admin_has_permission('full') THEN RAISE EXCEPTION 'Only Full administrators can remove a Full administrator' USING ERRCODE='42501';END IF;
 DELETE FROM public.admins WHERE user_id=p_user_id;
 INSERT INTO public.admin_membership_audit(actor_id,subject_id,action,details) VALUES(auth.uid(),p_user_id,'remove',jsonb_build_object('name',a.name));
END $$;


--
-- Name: admin_rename_food_category(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_rename_food_category(p_category_id uuid, p_name text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE v_old text;v_new text;
BEGIN PERFORM app_private.require_admin_operation('admin_rename_food_category');
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501'; END IF;
  v_new:=btrim(coalesce(p_name,''));
  IF length(v_new)=0 OR length(v_new)>120 THEN RAISE EXCEPTION 'Enter a valid category name'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(19421,7745);
  SELECT name INTO v_old FROM public.food_categories WHERE id=p_category_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Category not found'; END IF;
  IF v_old=v_new THEN RETURN; END IF;
  IF EXISTS(SELECT 1 FROM public.food_categories WHERE name=v_new) THEN RAISE EXCEPTION 'Category already exists'; END IF;
  UPDATE public.food_categories SET name=v_new WHERE id=p_category_id;
  UPDATE public.food_items SET category=v_new,updated_at=now() WHERE category=v_old;
END $$;


--
-- Name: admin_rename_member(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_rename_member(p_user_id uuid, p_name text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE new_name text;
BEGIN IF EXISTS(SELECT 1 FROM public.admins WHERE user_id=p_user_id AND access_permissions->>'preset'='full') AND NOT public.admin_has_permission('full') THEN RAISE EXCEPTION 'Only Full administrators can change a Full administrator' USING ERRCODE='42501';END IF; PERFORM app_private.require_admin_operation('admin_rename_member');
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501';
  END IF;
  new_name := btrim(coalesce(p_name,''));
  IF length(new_name) < 1 OR length(new_name) > 120 THEN RAISE EXCEPTION 'Invalid name'; END IF;
  UPDATE public.admins SET name=new_name WHERE user_id=p_user_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Administrator not found'; END IF;
  INSERT INTO public.admin_membership_audit(actor_id,subject_id,action,details)
  VALUES(auth.uid(),p_user_id,'rename',jsonb_build_object('name',new_name));
END; $$;


CREATE FUNCTION public.admin_edit_household_rsvp(p_household_id uuid, p_expected_state text, p_expected_submission_id uuid, p_changes jsonb, p_note text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
    AS $$
DECLARE h public.households%ROWTYPE; v_note text; v_guest public.guests%ROWTYPE;
 v_existing public.guests%ROWTYPE; v_person record; v_response record; v_previous text;
 v_guests jsonb; v_responses jsonb; v_food jsonb; v_added uuid[]:=ARRAY[]::uuid[];
 v_submit boolean; v_default_food boolean; v_food_stage text;
 v_reviewed jsonb; v_final jsonb; v_pending boolean; v_all_declined boolean; v_submission_id uuid;
BEGIN
 PERFORM app_private.require_permission('invites','edit');
 v_note:=app_private.rsvp_admin_note(p_note);
 IF jsonb_typeof(p_changes) IS DISTINCT FROM 'object'
  OR p_changes-ARRAY['guests','responses','food','submit','expected_responses','default_food']<>'{}'::jsonb THEN
  RAISE EXCEPTION 'Invalid RSVP changes';
 END IF;
 v_submit:=p_changes ? 'submit';
 v_default_food:=p_changes ? 'default_food';
 v_guests:=coalesce(p_changes->'guests','[]'::jsonb);
 v_responses:=coalesce(p_changes->'responses','[]'::jsonb);
 v_food:=p_changes->'food';
 IF jsonb_typeof(v_guests)<>'array' OR jsonb_typeof(v_responses)<>'array'
  OR (v_submit AND (p_changes->'submit'<>'true'::jsonb OR jsonb_typeof(p_changes->'expected_responses') IS DISTINCT FROM 'array'))
  OR (NOT v_submit AND p_changes ? 'expected_responses')
  OR (v_default_food AND (NOT v_submit OR v_food IS NOT NULL OR p_changes->'default_food'<>'true'::jsonb)) THEN
  RAISE EXCEPTION 'Invalid RSVP changes';
 END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(v_guests) e WHERE jsonb_typeof(e)<>'object'
  OR jsonb_typeof(e->'id') IS DISTINCT FROM 'string'
  OR jsonb_typeof(e->'first_name') IS DISTINCT FROM 'string'
  OR (e ? 'last_name' AND jsonb_typeof(e->'last_name') NOT IN ('string','null'))
  OR jsonb_typeof(e->'is_child') IS DISTINCT FROM 'boolean')
 OR EXISTS(SELECT 1 FROM jsonb_array_elements(v_responses) e WHERE jsonb_typeof(e)<>'object'
  OR jsonb_typeof(e->'guest_id') IS DISTINCT FROM 'string'
  OR jsonb_typeof(e->'session_id') IS DISTINCT FROM 'string'
  OR jsonb_typeof(e->'status') IS DISTINCT FROM 'string'
  OR e->>'status' NOT IN ('attending','declined')
  OR NOT (e ? 'expected_status')
  OR (e->'expected_status'<>'null'::jsonb AND e->>'expected_status' NOT IN ('attending','declined')))
 OR (v_food IS NOT NULL AND (jsonb_typeof(v_food)<>'object' OR jsonb_typeof(v_food->'interest') IS DISTINCT FROM 'boolean'
  OR NOT (v_food ? 'expected_interest') OR jsonb_typeof(v_food->'expected_interest') NOT IN ('boolean','null'))) THEN
  RAISE EXCEPTION 'Invalid RSVP changes';
 END IF;
 IF EXISTS(SELECT 1 FROM jsonb_to_recordset(v_guests) AS g(id uuid) GROUP BY g.id HAVING count(*)>1)
 OR EXISTS(SELECT 1 FROM jsonb_to_recordset(v_responses) AS r(guest_id uuid,session_id uuid)
  GROUP BY r.guest_id,r.session_id HAVING count(*)>1) THEN RAISE EXCEPTION 'Invalid RSVP changes';END IF;
 IF jsonb_array_length(v_guests)>0 THEN PERFORM app_private.require_permission('households','edit');END IF;
 IF v_food IS NOT NULL OR v_default_food THEN PERFORM app_private.require_permission('food','edit');END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 IF v_food IS NOT NULL OR v_default_food THEN
  SELECT food_stage INTO v_food_stage FROM public.event_settings WHERE id=1 AND food_enabled FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Food answer unavailable';END IF;
 END IF;
 SELECT * INTO h FROM public.households WHERE id=p_household_id AND archived_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Active household required';END IF;
 IF h.rsvp_state IS DISTINCT FROM p_expected_state OR h.latest_rsvp_submission_id IS DISTINCT FROM p_expected_submission_id THEN
  RAISE EXCEPTION 'RSVP changed; refresh before saving';
 END IF;
 IF v_submit AND (h.rsvp_state<>'open' OR h.latest_rsvp_submission_id IS NOT NULL
  OR EXISTS(SELECT 1 FROM public.rsvp_submissions WHERE household_id=h.id)) THEN
  RAISE EXCEPTION 'RSVP is locked';
 END IF;
 FOR v_person IN SELECT * FROM jsonb_to_recordset(v_guests) AS g(id uuid,first_name text,last_name text,is_child boolean) LOOP
  v_guest.first_name:=nullif(btrim(v_person.first_name),'');
  v_guest.last_name:=nullif(btrim(v_person.last_name),'');
  IF v_guest.first_name IS NULL OR length(v_guest.first_name)>120 THEN
   RAISE EXCEPTION 'A first name of at most 120 characters is required';
  END IF;
  IF length(v_guest.last_name)>120 THEN RAISE EXCEPTION 'Guest field exceeds maximum length';END IF;
  SELECT * INTO v_existing FROM public.guests WHERE id=v_person.id;
  IF FOUND THEN
   IF v_existing.household_id<>h.id OR v_existing.archived_at IS NOT NULL
   OR v_existing.first_name IS DISTINCT FROM v_guest.first_name OR v_existing.last_name IS DISTINCT FROM v_guest.last_name
   OR v_existing.is_child IS DISTINCT FROM v_person.is_child THEN RAISE EXCEPTION 'Guest details changed; refresh before saving';END IF;
   CONTINUE;
  END IF;
  INSERT INTO public.guests(id,household_id,first_name,last_name,is_child)
   VALUES(v_person.id,h.id,v_guest.first_name,v_guest.last_name,v_person.is_child);
  v_added:=array_append(v_added,v_person.id);
 END LOOP;
 FOR v_response IN SELECT * FROM jsonb_to_recordset(v_responses) AS r(guest_id uuid,session_id uuid,status text,expected_status text) LOOP
  SELECT r.rsvp_status INTO v_previous FROM public.effective_session_invitations i
  LEFT JOIN public.guest_session_responses r USING (guest_id,session_id)
  WHERE i.household_id=h.id AND i.requires_rsvp AND i.guest_id=v_response.guest_id AND i.session_id=v_response.session_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Guest is not invited to this RSVP session';END IF;
  IF v_previous IS NOT DISTINCT FROM v_response.status THEN CONTINUE;END IF;
  IF v_previous IS DISTINCT FROM v_response.expected_status THEN RAISE EXCEPTION 'RSVP changed; refresh before saving';END IF;
  IF v_submit THEN
   INSERT INTO public.guest_session_responses(guest_id,session_id,rsvp_status)
   VALUES(v_response.guest_id,v_response.session_id,v_response.status)
   ON CONFLICT(guest_id,session_id) DO UPDATE SET rsvp_status=excluded.rsvp_status,updated_at=clock_timestamp();
  ELSE
   PERFORM public.admin_correct_rsvp(v_response.guest_id,v_response.session_id,v_response.status,v_note);
  END IF;
 END LOOP;
 -- A newly added person cannot edit their own attendance while the RSVP stays locked.
 IF (h.rsvp_state='locked' OR h.latest_rsvp_submission_id IS NOT NULL
  OR EXISTS(SELECT 1 FROM public.rsvp_submissions WHERE household_id=h.id))
 AND EXISTS(SELECT 1 FROM public.effective_session_invitations i
  LEFT JOIN public.guest_session_responses r USING (guest_id,session_id)
  WHERE i.household_id=h.id AND i.guest_id=ANY(v_added) AND i.requires_rsvp AND r.guest_id IS NULL) THEN
  RAISE EXCEPTION 'Answer each required RSVP for the added guest';
 END IF;
 IF v_submit THEN
  SELECT jsonb_agg(jsonb_build_object('guest_id',i.guest_id,'session_id',i.session_id,'status',r.rsvp_status) ORDER BY i.guest_id,i.session_id),
   bool_or(r.rsvp_status IS NULL), bool_and(r.rsvp_status='declined')
  INTO v_final,v_pending,v_all_declined FROM public.effective_session_invitations i
  LEFT JOIN public.guest_session_responses r USING(guest_id,session_id)
  WHERE i.household_id=h.id AND i.requires_rsvp;
  IF v_final IS NULL OR v_pending THEN RAISE EXCEPTION 'Incomplete or unauthorized responses';END IF;
  SELECT jsonb_agg(jsonb_build_object('guest_id',r.guest_id,'session_id',r.session_id,'status',r.status) ORDER BY r.guest_id,r.session_id)
  INTO v_reviewed FROM jsonb_to_recordset(p_changes->'expected_responses') AS r(guest_id uuid,session_id uuid,status text);
  IF v_final IS DISTINCT FROM v_reviewed THEN RAISE EXCEPTION 'RSVP changed; refresh before saving';END IF;
 END IF;
 IF v_food IS NOT NULL THEN
  IF NOT EXISTS(SELECT 1 FROM public.guests WHERE household_id=h.id AND archived_at IS NULL) THEN
   RAISE EXCEPTION 'Food answer unavailable';
  END IF;
  PERFORM app_private.write_rsvp_food_interest(h,(v_food->>'interest')::boolean,(v_food->>'expected_interest')::boolean,v_note);
 ELSIF v_default_food THEN
  IF NOT v_all_declined OR NOT (h.food OR v_food_stage='interest')
   OR EXISTS(SELECT 1 FROM public.effective_session_invitations WHERE household_id=h.id AND NOT requires_rsvp) THEN
   RAISE EXCEPTION 'RSVP changed; refresh before saving';
  END IF;
  IF h.food_interest IS NOT NULL THEN RAISE EXCEPTION 'Food answer changed; refresh before saving';END IF;
  PERFORM app_private.write_rsvp_food_interest(h,false,NULL,v_note);
 END IF;
 IF v_submit THEN
  INSERT INTO public.rsvp_submissions(household_id,submission_number,request_id,submission_snapshot,source)
  VALUES(h.id,1,gen_random_uuid(),v_final,'admin') RETURNING id INTO v_submission_id;
  UPDATE public.guest_session_responses r SET last_submission_id=v_submission_id
  FROM jsonb_to_recordset(v_final) AS a(guest_id uuid,session_id uuid)
  WHERE r.guest_id=a.guest_id AND r.session_id=a.session_id;
  INSERT INTO public.rsvp_response_audit(household_id,guest_id,session_id,actor_user_id,action,new_status)
  SELECT h.id,r.guest_id,r.session_id,auth.uid(),'submission',r.status
  FROM jsonb_to_recordset(v_final) AS r(guest_id uuid,session_id uuid,status text);
  UPDATE public.households SET rsvp_state='locked',rsvp_submitted_at=now(),latest_rsvp_submission_id=v_submission_id,late_submission_until=NULL WHERE id=h.id;
  INSERT INTO public.rsvp_household_audit(household_id,actor_user_id,action,submission_id,reason)
  VALUES(h.id,auth.uid(),'submitted',v_submission_id,v_note);
 END IF;
 IF v_note IS NOT NULL AND cardinality(v_added)>0 THEN
  INSERT INTO public.management_audit(household_id,entity_type,entity_id,actor_user_id,action,after_value)
  VALUES(h.id,'rsvp_guest_addition',h.id,auth.uid(),'insert',jsonb_build_object('note',v_note,'household_name',h.household_name));
 END IF;
END $$;
REVOKE ALL ON FUNCTION public.admin_edit_household_rsvp(uuid,text,uuid,jsonb,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.admin_edit_household_rsvp(uuid,text,uuid,jsonb,text) TO authenticated;


--
-- Name: admin_restore_backup(jsonb, text, text, text[], boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_restore_backup(p_backup jsonb, p_confirmation text, p_mode text DEFAULT NULL::text, p_sections text[] DEFAULT NULL::text[], p_include_logs boolean DEFAULT NULL::boolean) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
 PERFORM app_private.require_admin_operation('admin_restore_backup');
 IF p_confirmation IS DISTINCT FROM 'RESTORE '||coalesce(p_backup->'payload'->'tables'->'public.event_settings'->0->>'event_name','') THEN RAISE EXCEPTION 'Type RESTORE followed by the source event name';END IF;
 RETURN app_private.restore_backup(app_private.select_backup(p_backup,p_mode,p_sections,p_include_logs));
END $$;


--
-- Name: admin_revoke_other_sessions(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_revoke_other_sessions() RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE s record;
BEGIN
 PERFORM app_private.require_live_session();IF NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required. Sign in again.' USING ERRCODE='PT401';END IF;
 FOR s IN SELECT id FROM auth.sessions WHERE user_id=auth.uid() AND id<>(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'session_id')::uuid LOOP PERFORM public.admin_revoke_session(s.id);END LOOP;
END $$;


--
-- Name: admin_revoke_session(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_revoke_session(p_session_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE target uuid;
BEGIN
 PERFORM app_private.require_live_session();IF NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required. Sign in again.' USING ERRCODE='PT401';END IF;
 SELECT user_id INTO target FROM auth.sessions WHERE id=p_session_id AND user_id IN(SELECT user_id FROM public.admins);IF NOT FOUND THEN RAISE EXCEPTION 'Session not found';END IF;
 IF target<>auth.uid() THEN PERFORM app_private.require_permission('revokeSessions');END IF;
 INSERT INTO app_private.admin_session_revocations(session_id,user_id,revoked_by) VALUES(p_session_id,target,auth.uid()) ON CONFLICT DO NOTHING;
 INSERT INTO app_private.admin_access_audit(actor_id,subject_id,action,details) VALUES(auth.uid(),target,'session_revoked',jsonb_build_object('session_id',p_session_id));
END $$;


--
-- Name: admin_save_access(uuid, jsonb, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_save_access(p_user_id uuid, p_permissions jsonb, p_expected jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE old jsonb;
BEGIN
 PERFORM app_private.require_permission('full');IF NOT app_private.valid_permissions(p_permissions) THEN RAISE EXCEPTION 'Invalid access permissions';END IF;
 PERFORM pg_advisory_xact_lock(42319,11);SELECT access_permissions INTO old FROM public.admins WHERE user_id=p_user_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Administrator not found';END IF;IF old IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'Access changed. Refresh before saving.' USING ERRCODE='40001';END IF;
 IF old->>'preset'='full' AND p_permissions->>'preset'<>'full' AND EXISTS(SELECT 1 FROM public.admins WHERE user_id=p_user_id AND access_state='active') AND (SELECT count(*) FROM public.admins WHERE access_state='active' AND access_permissions->>'preset'='full')<=1 THEN RAISE EXCEPTION 'Keep at least one active Full administrator';END IF;
 UPDATE public.admins SET access_permissions=p_permissions WHERE user_id=p_user_id;
 INSERT INTO app_private.admin_access_audit(actor_id,subject_id,action,details) VALUES(auth.uid(),p_user_id,'permissions_changed',jsonb_build_object('before',old,'after',p_permissions));
END $$;


--
-- Name: admin_save_contact(uuid, uuid, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_save_contact(p_id uuid, p_household_id uuid, p_values jsonb) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE v_id uuid:=p_id;linked_guest uuid;existing_guest uuid;
BEGIN PERFORM app_private.require_admin_operation('admin_save_contact');
 IF auth.uid() IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 PERFORM 1 FROM public.households WHERE id=p_household_id AND archived_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Active household required'; END IF;
 IF nullif(btrim(p_values->>'contact_value'),'') IS NULL OR length(p_values->>'contact_value')>1000 OR length(coalesce(p_values->>'contact_name',''))>140 THEN RAISE EXCEPTION 'Enter valid contact details'; END IF;
 IF p_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.household_contacts WHERE id=p_id AND household_id=p_household_id AND archived_at IS NULL) THEN RAISE EXCEPTION 'Active contact not found'; END IF;
 IF p_id IS NOT NULL THEN SELECT guest_id INTO existing_guest FROM public.household_contacts WHERE id=p_id;END IF;
 linked_guest:=CASE WHEN p_values ? 'guest_id' THEN nullif(p_values->>'guest_id','')::uuid ELSE existing_guest END;
 IF linked_guest IS NOT NULL AND (p_id IS NULL OR linked_guest IS DISTINCT FROM existing_guest) AND NOT EXISTS(SELECT 1 FROM public.guests g JOIN public.households h ON h.id=g.household_id WHERE g.id=linked_guest AND g.archived_at IS NULL AND h.archived_at IS NULL) THEN RAISE EXCEPTION 'Choose an active guest from an active household';END IF;
 IF coalesce((p_values->>'is_primary')::boolean,false) THEN UPDATE public.household_contacts SET is_primary=false,updated_at=now() WHERE household_id=p_household_id AND contact_type=p_values->>'contact_type' AND is_primary; END IF;
 IF v_id IS NULL THEN
 INSERT INTO public.household_contacts(household_id,contact_type,contact_value) VALUES(p_household_id,p_values->>'contact_type',btrim(p_values->>'contact_value')) RETURNING id INTO v_id;
 END IF;
 UPDATE public.household_contacts SET guest_id=linked_guest,contact_name=nullif(btrim(p_values->>'contact_name'),''),contact_type=p_values->>'contact_type',contact_value=btrim(p_values->>'contact_value'),language_code=nullif(p_values->>'language_code',''),preferred_method=nullif(p_values->>'preferred_method',''),is_primary=coalesce((p_values->>'is_primary')::boolean,false),updated_at=now() WHERE id=v_id;
 RETURN v_id;
END $$;


--
-- Name: admin_save_delivery(uuid, uuid, jsonb, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_save_delivery(p_id uuid, p_household_id uuid, p_values jsonb, p_expected_revision integer DEFAULT NULL::integer) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE h public.households%ROWTYPE;q public.invitation_send_queue%ROWTYPE;c public.household_contacts%ROWTYPE;cid uuid:=nullif(p_values->>'contact_id','')::uuid;v_id uuid:=p_id;v_status text:=p_values->>'status';recipient jsonb;destination text;guest public.guests;
 only_if_ready boolean:=p_values ? 'only_if_ready';
 manual_source boolean:=p_values ? 'source_template_id' OR p_values ? 'source_template_revision';
 template_id uuid;template_revision uuid;source_template jsonb;source_ref text;
BEGIN PERFORM app_private.require_admin_operation('admin_save_delivery');
 IF auth.uid() IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501';END IF;
 IF only_if_ready THEN
  IF p_id IS NULL OR p_values IS DISTINCT FROM '{"status":"draft","only_if_ready":true}'::jsonb THEN
   RAISE EXCEPTION 'Enter valid delivery details';
  END IF;
 ELSIF v_status IS NULL OR v_status NOT IN ('draft','ready','cancelled','failed') OR p_values->>'channel' IS NULL OR p_values->>'channel' NOT IN ('email','whatsapp','sms','postal','manual') OR nullif(btrim(p_values->>'message_body'),'') IS NULL OR length(p_values->>'message_body')>10000 OR length(coalesce(p_values->>'message_subject',''))>300 OR length(coalesce(p_values->>'reason',''))>2000 THEN RAISE EXCEPTION 'Enter valid delivery details';END IF;
 IF p_values ? 'only_if_missing' AND (jsonb_typeof(p_values->'only_if_missing') IS DISTINCT FROM 'boolean' OR p_id IS NOT NULL OR v_status<>'draft') THEN
  RAISE EXCEPTION 'Only-if-missing requires a Boolean for a new delivery draft';
 END IF;
 IF p_values->'only_if_missing' = 'true'::jsonb THEN
  IF jsonb_typeof(p_values->'template_id') IS DISTINCT FROM 'string'
     OR jsonb_typeof(p_values->'template_revision') IS DISTINCT FROM 'string' OR cid IS NOT NULL THEN
   RAISE EXCEPTION 'Template matching requires a template and revision for a new missing draft';
  END IF;
 ELSIF p_values ? 'template_id' OR p_values ? 'template_revision' THEN
  RAISE EXCEPTION 'Template matching is only available for new missing drafts';
 END IF;
 IF manual_source AND (p_id IS NOT NULL OR v_status NOT IN ('draft','ready')
   OR p_values ? 'only_if_missing'
   OR jsonb_typeof(p_values->'source_template_id') IS DISTINCT FROM 'string'
   OR jsonb_typeof(p_values->'source_template_revision') IS DISTINCT FROM 'string')
 THEN RAISE EXCEPTION 'Enter valid delivery details';END IF;
 IF p_values ? 'template_snapshot_ref' THEN RAISE EXCEPTION 'Enter valid delivery details';END IF;
 IF (p_values->'message_image') ? 'picture_ref' THEN RAISE EXCEPTION 'Invalid invitation picture.';END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 IF NOT EXISTS(SELECT 1 FROM public.event_settings WHERE id=1 AND is_published) AND v_status NOT IN ('draft','cancelled') THEN
  RAISE EXCEPTION 'Invitation delivery opens when the event is published.';
 END IF;
 SELECT * INTO h FROM public.households WHERE id=p_household_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Household not found';END IF;
 -- A browser can prepare a draft with an RSVP link before this transaction.
 -- Recheck that link's code while the current household is locked.
 IF p_values ? 'expected_invitation_code' AND (
  v_status<>'ready' OR jsonb_typeof(p_values->'expected_invitation_code') IS DISTINCT FROM 'string'
  OR h.invite_code IS DISTINCT FROM p_values->>'expected_invitation_code'
 ) THEN RAISE EXCEPTION 'Invitation has changed; prepare the delivery again';END IF;
 IF p_id IS NOT NULL THEN SELECT * INTO q FROM public.invitation_send_queue WHERE id=p_id AND household_id=h.id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Delivery not found';END IF;
 IF p_expected_revision IS DISTINCT FROM q.revision THEN RAISE EXCEPTION 'Delivery changed; refresh and try again';END IF;
 IF q.status IN ('sent','cancelled') THEN RAISE EXCEPTION 'Sent and cancelled deliveries are read-only; create a new delivery';END IF;
 -- Guard readiness actions against a newer delivery created after the list was loaded.
 IF (only_if_ready OR p_values ? 'expected_invitation_code') AND q.id IS DISTINCT FROM (
  SELECT latest.id FROM public.invitation_send_queue latest
  WHERE latest.household_id=h.id AND latest.status<>'cancelled'
  ORDER BY latest.created_at DESC,latest.updated_at DESC,latest.id DESC LIMIT 1
 ) THEN RAISE EXCEPTION 'Delivery changed; refresh and try again';END IF;
 END IF;
 IF only_if_ready THEN
  -- Returning a Ready invitation to Draft must preserve the saved snapshot.
  IF h.archived_at IS NOT NULL OR q.status<>'ready' THEN RAISE EXCEPTION 'Delivery changed; refresh and try again';END IF;
  UPDATE public.invitation_send_queue SET status='draft',revision=revision+1,updated_at=clock_timestamp() WHERE id=q.id;
 ELSIF v_status IN ('cancelled','failed') THEN
 IF p_id IS NULL OR nullif(btrim(p_values->>'reason'),'') IS NULL THEN RAISE EXCEPTION 'Existing delivery and reason required';END IF;
 -- Preserve the prepared recipient/message when recording a failed or cancelled attempt.
 UPDATE public.invitation_send_queue SET status=v_status,revision=revision+1,updated_at=clock_timestamp() WHERE id=p_id;
 ELSE
 IF h.archived_at IS NOT NULL OR (h.invite_code IS NULL AND EXISTS(SELECT 1 FROM public.event_settings WHERE id=1 AND is_published)) OR NOT EXISTS(SELECT 1 FROM public.guests WHERE household_id=h.id AND archived_at IS NULL) THEN RAISE EXCEPTION 'Active household with guests required';END IF;

 -- Bulk preparation checks under the same lock as ordinary draft creation.
 IF p_values->'only_if_missing' = 'true'::jsonb AND EXISTS (
  SELECT 1 FROM public.invitation_send_queue WHERE household_id=h.id AND status<>'cancelled'
 ) THEN RETURN NULL;END IF;

 IF p_values ? 'template_id' THEN
  template_id:=(p_values->>'template_id')::uuid;
  template_revision:=(p_values->>'template_revision')::uuid;
  IF NOT app_private.matches_bulk_draft_template(h,p_values->>'channel',template_id,template_revision) THEN RETURN NULL;END IF;
 ELSIF manual_source THEN
  template_id:=(p_values->>'source_template_id')::uuid;
  template_revision:=(p_values->>'source_template_revision')::uuid;
 END IF;
 IF template_id IS NOT NULL THEN
  SELECT document INTO source_template FROM app_private.invitation_template_documents(template_id) document;
  IF source_template->>'revision' IS DISTINCT FROM template_revision::text THEN
   RAISE EXCEPTION 'Invitation has changed; prepare the delivery again';
  END IF;
  source_ref:=app_private.store_invitation_snapshot('template',source_template);
 END IF;

 IF cid IS NULL THEN
  SELECT id INTO cid FROM public.household_contacts
  WHERE household_id=h.id AND is_household_primary IS TRUE AND archived_at IS NULL
   AND contact_type=CASE p_values->>'channel' WHEN 'sms' THEN 'phone' WHEN 'whatsapp' THEN 'phone' WHEN 'manual' THEN 'other' ELSE p_values->>'channel' END;
 END IF;
 IF cid IS NOT NULL THEN
 SELECT * INTO c FROM public.household_contacts WHERE id=cid AND household_id=h.id AND archived_at IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'Choose an active contact from this household';END IF;
 IF (p_values->>'channel'='email' AND c.contact_type<>'email') OR (p_values->>'channel' IN ('sms','whatsapp') AND c.contact_type<>'phone') OR (p_values->>'channel'='postal' AND c.contact_type<>'postal') THEN RAISE EXCEPTION 'Contact type does not match delivery channel';END IF;
 destination:=c.contact_value;
 recipient:=jsonb_build_object('contact_name',c.contact_name,'contact_type',c.contact_type,'contact_value',destination);
 ELSE

 SELECT g.* INTO guest FROM public.guests g JOIN public.households source ON source.id=g.household_id
 WHERE g.id=h.primary_guest_id AND NOT g.is_child AND g.archived_at IS NULL AND source.archived_at IS NULL;
  destination:=CASE p_values->>'channel' WHEN 'email' THEN guest.email WHEN 'sms' THEN guest.mobile WHEN 'whatsapp' THEN guest.mobile WHEN 'postal' THEN h.postal_address ELSE btrim(concat_ws(' ',nullif(btrim(h.household_name),''),nullif(btrim(h.last_name),''))) END;
 recipient:=jsonb_build_object('contact_name',coalesce(nullif(concat_ws(' ',guest.first_name,guest.last_name),''),btrim(concat_ws(' ',nullif(btrim(h.household_name),''),nullif(btrim(h.last_name),'')))),'contact_type',p_values->>'channel','contact_value',destination);
 END IF;
 IF v_status='ready' AND nullif(btrim(destination),'') IS NULL THEN RAISE EXCEPTION 'Recipient details required before marking ready';END IF;
 IF p_id IS NULL THEN
  INSERT INTO public.invitation_send_queue(household_id,channel,message_body,created_by,template_snapshot_ref)
  VALUES(h.id,p_values->>'channel',p_values->>'message_body',auth.uid(),source_ref) RETURNING id INTO v_id;
 END IF;

 IF v_status='ready' AND (coalesce(p_values->>'message_body','') ~ '[{}]' OR coalesce(p_values->>'message_subject','') ~ '[{}]') THEN RAISE EXCEPTION 'Replace unresolved placeholders before marking ready';END IF;
 UPDATE public.invitation_send_queue SET contact_id=cid,channel=p_values->>'channel',message_subject=nullif(btrim(p_values->>'message_subject'),''),message_body=p_values->>'message_body',message_image=app_private.compact_invitation_picture(p_values->'message_image'),status=v_status,recipient_snapshot=recipient,invitation_code_snapshot=h.invite_code,revision=CASE WHEN p_id IS NULL THEN 1 ELSE revision+1 END,updated_at=clock_timestamp() WHERE id=v_id;
 END IF;
 INSERT INTO public.invitation_delivery_audit(queue_id,actor_user_id,action,previous_value,new_value,reason) SELECT v_id,auth.uid(),CASE WHEN p_id IS NULL THEN 'created' ELSE v_status END,CASE WHEN p_id IS NULL THEN NULL ELSE to_jsonb(q)-'invitation_code_snapshot' END,to_jsonb(n)-'invitation_code_snapshot',nullif(btrim(p_values->>'reason'),'') FROM public.invitation_send_queue n WHERE n.id=v_id;
 RETURN v_id;
END $$;


--
-- Name: admin_save_features(boolean, boolean, text, jsonb, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_save_features(p_food boolean, p_other boolean, p_stage text, p_introduction jsonb, p_expected jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
 PERFORM app_private.require_permission('settings','edit');
 IF p_food IS NULL OR p_other IS NULL OR p_stage IS NULL OR p_stage NOT IN ('interest','selection') OR p_introduction IS NULL OR jsonb_typeof(p_introduction)<>'object' THEN RAISE EXCEPTION 'Invalid feature settings';END IF;
 IF EXISTS(SELECT 1 FROM jsonb_each(p_introduction) x WHERE jsonb_typeof(x.value)<>'string' OR length(x.value#>>'{}')>6000 OR NOT EXISTS(SELECT 1 FROM public.event_languages l WHERE l.language_code=x.key)) THEN RAISE EXCEPTION 'Invalid food explanation';END IF;
 UPDATE public.event_settings e SET food_enabled=p_food,other_enabled=p_other,food_stage=p_stage,food_introduction=p_introduction
 WHERE id=1 AND jsonb_build_object('food_enabled',e.food_enabled,'other_enabled',e.other_enabled,'food_stage',e.food_stage,'food_introduction',e.food_introduction)=p_expected;
 IF NOT FOUND THEN RAISE EXCEPTION 'Feature settings changed; refresh before saving';END IF;
END $$;


-- Food-interest replies are plain guest message templates, not delivery records.
CREATE FUNCTION public.admin_save_food_interest_reply(p_values jsonb,p_fallback_values jsonb,p_expected jsonb) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE entry record;token text[];current_value jsonb;kind text;values_to_save jsonb;
BEGIN
 PERFORM app_private.require_permission('languages','edit');
 IF p_values IS NULL OR p_fallback_values IS NULL OR jsonb_typeof(p_values)<>'object' OR jsonb_typeof(p_fallback_values)<>'object' OR p_expected IS NULL THEN RAISE EXCEPTION 'Invalid food interest reply';END IF;
 PERFORM pg_advisory_xact_lock(19421,7752);
 SELECT coalesce(jsonb_agg(jsonb_build_object('template_key',template_key,'language_code',language_code,'body',body) ORDER BY template_key,language_code),'[]') INTO current_value FROM public.message_templates WHERE template_key IN ('food-interest-reply','food-interest-reply-no-deadline') AND channel='manual' AND is_active;
 IF current_value IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'Food interest reply changed; refresh before saving';END IF;
 FOR kind IN SELECT unnest(ARRAY['food-interest-reply','food-interest-reply-no-deadline']) LOOP
  values_to_save:=CASE kind WHEN 'food-interest-reply' THEN p_values ELSE p_fallback_values END;
  FOR entry IN SELECT * FROM jsonb_each(values_to_save) LOOP
   IF jsonb_typeof(entry.value)<>'string' OR length(entry.value#>>'{}')>6000 OR NOT EXISTS(SELECT 1 FROM public.event_languages WHERE language_code=entry.key) THEN RAISE EXCEPTION 'Invalid food interest reply';END IF;
   IF EXISTS(SELECT 1 FROM public.message_templates WHERE template_key=kind AND channel='manual' AND language_code=entry.key AND body=entry.value#>>'{}' AND is_active) THEN CONTINUE;END IF;
   IF NOT app_private.valid_placeholder_text(entry.value#>>'{}') OR (kind='food-interest-reply-no-deadline' AND entry.value#>>'{}' ~ '\{rsvp_deadline') THEN RAISE EXCEPTION 'Invalid food interest reply placeholder';END IF;
   FOR token IN SELECT regexp_matches(entry.value#>>'{}','\{rsvp_deadline:([+-][0-9]{1,3})\}','g') LOOP
    IF abs(token[1]::integer)>366 THEN RAISE EXCEPTION 'Invalid food interest reply placeholder';END IF;
   END LOOP;
   IF btrim(entry.value#>>'{}')='' THEN DELETE FROM public.message_templates WHERE template_key=kind AND language_code=entry.key AND channel='manual';
   ELSE INSERT INTO public.message_templates(template_key,language_code,channel,body) VALUES(kind,entry.key,'manual',entry.value#>>'{}') ON CONFLICT(template_key,language_code,channel) DO UPDATE SET body=excluded.body,is_active=true;END IF;
  END LOOP;
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.admin_save_food_interest_reply(jsonb,jsonb,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_save_food_interest_reply(jsonb,jsonb,jsonb) TO authenticated;

-- Guest food wording belongs to Languages; feature switches retain Settings permissions.
CREATE FUNCTION public.admin_save_food_explanation(p_introduction jsonb, p_expected jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
 PERFORM app_private.require_permission('languages','edit');
 IF p_introduction IS NULL OR jsonb_typeof(p_introduction)<>'object' OR p_expected IS NULL THEN RAISE EXCEPTION 'Invalid food explanation';END IF;
 IF EXISTS(SELECT 1 FROM jsonb_each(p_introduction) x WHERE jsonb_typeof(x.value)<>'string' OR length(x.value#>>'{}')>6000 OR NOT EXISTS(SELECT 1 FROM public.event_languages l WHERE l.language_code=x.key)) THEN RAISE EXCEPTION 'Invalid food explanation';END IF;
 UPDATE public.event_settings SET food_introduction=p_introduction WHERE id=1 AND food_introduction=p_expected;
 IF NOT FOUND THEN RAISE EXCEPTION 'Food explanation changed; refresh before saving';END IF;
END $$;
REVOKE ALL ON FUNCTION public.admin_save_food_explanation(jsonb,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_save_food_explanation(jsonb,jsonb) TO authenticated;

--
-- Name: admin_save_food_category(uuid, text, uuid, text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_save_food_category(p_category_id uuid, p_name text, p_parent_id uuid, p_expected_name text DEFAULT NULL::text, p_expected_parent uuid DEFAULT NULL::uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE current public.food_categories;v_name text:=btrim(coalesce(p_name,''));v_id uuid;v_order integer;
BEGIN
 PERFORM app_private.require_permission('food','edit');PERFORM pg_advisory_xact_lock(19421,7745);
 IF length(v_name)=0 OR length(v_name)>120 THEN RAISE EXCEPTION 'Enter a valid category name';END IF;
 IF p_parent_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.food_categories WHERE id=p_parent_id) THEN RAISE EXCEPTION 'Parent category not found';END IF;
 SELECT coalesce(max(sort_order),0)+1 INTO v_order FROM public.food_categories WHERE parent_id IS NOT DISTINCT FROM p_parent_id;
 IF p_category_id IS NULL THEN INSERT INTO public.food_categories(name,parent_id,sort_order) VALUES(v_name,p_parent_id,v_order) RETURNING id INTO v_id;RETURN v_id;END IF;
 SELECT * INTO current FROM public.food_categories WHERE id=p_category_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Category not found';END IF;
 IF current.name IS DISTINCT FROM p_expected_name OR current.parent_id IS DISTINCT FROM p_expected_parent THEN RAISE EXCEPTION 'Category changed; reload before saving';END IF;
 PERFORM public.admin_rename_food_category(p_category_id,v_name);
 UPDATE public.food_categories SET parent_id=p_parent_id,sort_order=CASE WHEN current.parent_id IS DISTINCT FROM p_parent_id THEN v_order ELSE sort_order END WHERE id=p_category_id;
 RETURN p_category_id;
END $$;


--
-- Name: admin_save_food_group(uuid, text, jsonb, text, uuid[], timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_save_food_group(p_id uuid, p_name text, p_translations jsonb, p_category text, p_item_ids uuid[], p_expected_updated timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE target uuid:=coalesce(p_id,gen_random_uuid()); existing public.food_groups;
BEGIN
 PERFORM app_private.require_permission('food','edit');PERFORM pg_advisory_xact_lock(19421,7745);
 IF p_name IS NULL OR length(btrim(p_name)) NOT BETWEEN 1 AND 120 OR p_translations IS NULL OR jsonb_typeof(p_translations)<>'object' OR EXISTS(SELECT 1 FROM jsonb_each(p_translations) e WHERE jsonb_typeof(e.value)<>'string' OR length(e.value#>>'{}')>120 OR NOT EXISTS(SELECT 1 FROM public.event_languages WHERE language_code=e.key)) THEN RAISE EXCEPTION 'Invalid Food Group';END IF;
 IF p_category IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.food_categories WHERE name=p_category) THEN RAISE EXCEPTION 'Choose an existing category';END IF;
 IF p_item_ids IS NULL OR cardinality(p_item_ids)<2 OR cardinality(p_item_ids)>100 OR array_position(p_item_ids,NULL) IS NOT NULL OR (SELECT count(DISTINCT x) FROM unnest(p_item_ids) x)<>cardinality(p_item_ids) THEN RAISE EXCEPTION 'Choose at least two different food items';END IF;
 SELECT * INTO existing FROM public.food_groups WHERE id=target FOR UPDATE;
 IF p_id IS NOT NULL AND (NOT FOUND OR existing.updated_at IS DISTINCT FROM p_expected_updated) THEN RAISE EXCEPTION 'Food Group changed; refresh before saving';END IF;
 PERFORM 1 FROM public.food_items WHERE id=ANY(p_item_ids) OR food_group_id=target ORDER BY id FOR UPDATE;
 IF (SELECT count(*) FROM public.food_items WHERE id=ANY(p_item_ids))<>cardinality(p_item_ids) OR EXISTS(SELECT 1 FROM public.food_items WHERE id=ANY(p_item_ids) AND food_group_id IS NOT NULL AND food_group_id<>target) THEN RAISE EXCEPTION 'An item is unavailable or already belongs to a Food Group';END IF;
 IF EXISTS(SELECT 1 FROM public.food_claims c JOIN public.food_items f ON f.id=c.food_item_id WHERE f.id=ANY(p_item_ids) OR f.food_group_id=target) THEN RAISE EXCEPTION 'Resolve existing commitments before changing a Food Group';END IF;
 INSERT INTO public.food_groups(id,name,translations,category) VALUES(target,btrim(p_name),p_translations,p_category) ON CONFLICT(id) DO UPDATE SET name=excluded.name,translations=excluded.translations,category=excluded.category,updated_at=clock_timestamp();
 UPDATE public.food_items SET food_group_id=NULL WHERE food_group_id=target AND NOT(id=ANY(p_item_ids));
 UPDATE public.food_items SET food_group_id=target WHERE id=ANY(p_item_ids);
 RETURN target;
END $$;


--
-- Name: admin_save_food_translations(uuid, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_save_food_translations(p_food_item_id uuid, p_changes jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE v_type text; v_type_key text; change jsonb; v_key text;
BEGIN PERFORM app_private.require_admin_operation('admin_save_food_translations');
 PERFORM app_private.require_live_session();
 IF NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501'; END IF;
 IF jsonb_typeof(p_changes) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid food translations'; END IF;
 IF jsonb_array_length(p_changes)>300 THEN RAISE EXCEPTION 'Too many translations in one save'; END IF;
 SELECT quantity_type INTO v_type FROM public.food_items WHERE id=p_food_item_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Food item not found'; END IF;
 v_type_key:=CASE WHEN v_type IN ('Batch(s)','Piece(s)','Tray(s)','Packet(s)','Kg','Grams')
  THEN 'ui:'||v_type ELSE 'ui:Food type: '||v_type END;
 FOR change IN SELECT value FROM jsonb_array_elements(p_changes) LOOP
  v_key:=change->>'key';
  IF v_key IS NULL OR v_key NOT IN (v_type_key,'food:'||p_food_item_id||':name','food:'||p_food_item_id||':description')
    THEN RAISE EXCEPTION 'Invalid food translation key'; END IF;
  PERFORM public.admin_save_translation(v_key,change->>'language',change->>'value');
  IF v_key='food:'||p_food_item_id||':description' AND change->>'language'='en' AND btrim(change->>'value')='' THEN
   UPDATE public.food_items SET description_en='' WHERE id=p_food_item_id;
  END IF;
 END LOOP;
END $$;


--
-- Name: admin_save_guest_details(uuid, uuid, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_save_guest_details(p_guest_id uuid, p_household_id uuid, p_values jsonb) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
DECLARE target uuid:=p_guest_id; household uuid; phone_value text;mobile_value text;email_value text;method_value text;
 salutation jsonb:=nullif(p_values->'invitation_salutation','null'::jsonb);nickname_value text;
BEGIN
 PERFORM app_private.require_permission('households','edit');
 PERFORM pg_advisory_xact_lock(19421,7744);
 IF jsonb_typeof(p_values) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid guest details';END IF;
 phone_value:=nullif(btrim(p_values->>'phone'),'');mobile_value:=nullif(btrim(p_values->>'mobile'),'');email_value:=nullif(btrim(p_values->>'email'),'');method_value:=nullif(p_values->>'preferred_contact_method','');
 IF char_length(coalesce(phone_value,''))>80 OR char_length(coalesce(mobile_value,''))>80 OR char_length(coalesce(email_value,''))>254 THEN RAISE EXCEPTION 'Guest contact field exceeds maximum length';END IF;
 IF email_value IS NOT NULL AND email_value !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN RAISE EXCEPTION 'Invalid guest email';END IF;
 IF method_value IS NOT NULL AND method_value NOT IN ('sms','whatsapp','email') THEN RAISE EXCEPTION 'Invalid guest contact method';END IF;
 IF method_value IN ('sms','whatsapp') AND mobile_value IS NULL THEN RAISE EXCEPTION 'Enter a mobile number for SMS or WhatsApp';END IF;
 IF method_value='email' AND email_value IS NULL THEN RAISE EXCEPTION 'Enter an email address for email contact';END IF;
 IF NOT app_private.valid_invitation_salutation(salutation) THEN RAISE EXCEPTION 'Invalid invitation salutation';END IF;
 IF salutation ? 'nickname' THEN
  nickname_value:=btrim(salutation->>'nickname',E' \t');
  IF nickname_value='' THEN salutation:=salutation-'nickname';
  ELSE salutation:=jsonb_set(salutation,'{nickname}',to_jsonb(nickname_value));END IF;
 END IF;
 IF target IS NULL THEN
  target:=public.admin_create_guest(p_household_id,p_values);
 ELSE
  SELECT g.household_id INTO household FROM public.guests g JOIN public.households h ON h.id=g.household_id WHERE g.id=target AND g.archived_at IS NULL AND h.archived_at IS NULL FOR UPDATE OF g,h;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active guest not found';END IF;
  IF p_household_id IS NOT NULL AND p_household_id<>household THEN RAISE EXCEPTION 'Guest household mismatch';END IF;
  PERFORM public.admin_update_guest(target,p_values->>'first_name',p_values->>'last_name',p_values->>'courtesy_title',p_values->>'relation',p_values->>'language',coalesce((p_values->>'is_child')::boolean,false),p_values->>'dietary_requirements',p_values->>'notes');
 END IF;
 UPDATE public.guests SET phone=phone_value,mobile=mobile_value,email=email_value,preferred_contact_method=method_value,
  invitation_salutation=CASE WHEN p_values ? 'invitation_salutation' THEN nullif(salutation,'{}'::jsonb) ELSE invitation_salutation END,
  updated_at=now() WHERE id=target;
 RETURN target;
END $_$;


--
-- Name: admin_save_household(uuid, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION app_private.household_session_snapshot(p_household uuid) RETURNS jsonb
 LANGUAGE sql STABLE SET search_path TO '' AS $$
 SELECT jsonb_build_object(
  'defaults',coalesce((SELECT jsonb_agg(jsonb_build_object('session_id',session_id,'is_invited',is_invited) ORDER BY session_id) FROM public.household_session_defaults WHERE household_id=p_household),'[]'::jsonb),
  'overrides',coalesce((SELECT jsonb_agg(jsonb_build_object('guest_id',o.guest_id,'session_id',o.session_id,'is_invited',o.is_invited) ORDER BY o.guest_id,o.session_id) FROM public.guest_session_overrides o JOIN public.guests g ON g.id=o.guest_id WHERE g.household_id=p_household AND g.archived_at IS NULL),'[]'::jsonb));
$$;
REVOKE ALL ON FUNCTION app_private.household_session_snapshot(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.admin_save_household(p_id uuid, p_values jsonb) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE h public.households%ROWTYPE; v_id uuid:=p_id; parent uuid:=nullif(p_values->>'parent_id','')::uuid;
BEGIN
 PERFORM app_private.require_admin_operation('admin_save_household');
 IF jsonb_typeof(p_values) IS DISTINCT FROM 'object' OR nullif(btrim(p_values->>'household_name'),'') IS NULL OR length(p_values->>'household_name')>140 THEN RAISE EXCEPTION 'Household name is required (maximum 140 characters)';END IF;
 IF length(coalesce(p_values->>'last_name',''))>140 THEN RAISE EXCEPTION 'Household last name is too long';END IF;
 IF length(coalesce(p_values->>'phone',''))>80 OR length(coalesce(p_values->>'notes',''))>2000 THEN RAISE EXCEPTION 'Household field too long';END IF;
 IF length(coalesce(p_values->>'postal_address',''))>1000 THEN RAISE EXCEPTION 'Contact field too long';END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 IF p_id IS NOT NULL THEN
  SELECT * INTO h FROM public.households WHERE id=p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Household not found';END IF;
  IF h.archived_at IS NOT NULL THEN RAISE EXCEPTION 'Restore household before editing';END IF;
  PERFORM app_private.require_record_revision(h,p_values->>'expected_revision');
  IF (h.planning_group_id IS DISTINCT FROM p_values->>'planning_group_id' OR h.relation_group_id IS DISTINCT FROM nullif(p_values->>'relation_group_id','')::uuid)
   AND EXISTS(SELECT 1 FROM public.households WHERE parent_id=p_id) THEN RAISE EXCEPTION 'Move child households before changing this household grouping';END IF;
 END IF;
 IF parent IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.households WHERE id=parent AND archived_at IS NULL AND planning_group_id=p_values->>'planning_group_id' AND relation_group_id IS NOT DISTINCT FROM nullif(p_values->>'relation_group_id','')::uuid) THEN RAISE EXCEPTION 'Parent must be active and in the same top-level group and relation group';END IF;
 IF v_id IS NULL THEN
  INSERT INTO public.households(household_name,last_name,planning_group_id,language,relation_group_id,parent_id,phone,postal_address,notes)
  VALUES(btrim(p_values->>'household_name'),nullif(btrim(p_values->>'last_name'),''),p_values->>'planning_group_id',p_values->>'language',nullif(p_values->>'relation_group_id','')::uuid,parent,nullif(btrim(p_values->>'phone'),''),nullif(btrim(p_values->>'postal_address'),''),nullif(btrim(p_values->>'notes'),''))
  RETURNING id INTO v_id;
 ELSE
  UPDATE public.households SET household_name=btrim(p_values->>'household_name'),last_name=CASE WHEN p_values ? 'last_name' THEN nullif(btrim(p_values->>'last_name'),'') ELSE h.last_name END,planning_group_id=p_values->>'planning_group_id',language=p_values->>'language',
   relation_group_id=nullif(p_values->>'relation_group_id','')::uuid,parent_id=parent,phone=nullif(btrim(p_values->>'phone'),''),
   postal_address=nullif(btrim(p_values->>'postal_address'),''),notes=nullif(btrim(p_values->>'notes'),''),updated_at=now() WHERE id=v_id;
 END IF;
 IF p_values ? 'session_assignments' THEN
  PERFORM app_private.require_admin_operation('admin_save_session_assignments');
  IF p_values->'session_assignments_expected' IS DISTINCT FROM app_private.household_session_snapshot(v_id) THEN RAISE EXCEPTION 'Session invitations changed; refresh before saving';END IF;
  PERFORM public.admin_save_session_assignments(v_id,p_values->'session_assignments');
 END IF;
 RETURN v_id;
END $$;


--
-- Name: admin_save_household_with_food(uuid, jsonb, boolean, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_save_household_with_food(p_id uuid, p_values jsonb, p_food boolean, p_expected_food boolean) RETURNS uuid
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE household_id uuid;contact_id uuid;
BEGIN
 household_id:=public.admin_save_household(p_id,p_values);
 IF p_values ? 'primary_contact' THEN
  contact_id:=public.admin_save_contact((p_values->'primary_contact'->>'id')::uuid,household_id,p_values->'primary_contact');
  PERFORM public.admin_set_household_primary_contact(household_id,contact_id);
 ELSIF p_values ? 'primary_contact_id' THEN
  PERFORM public.admin_set_household_primary_contact(household_id,(p_values->>'primary_contact_id')::uuid);
 ELSIF p_values ? 'primary_guest_id' THEN
  PERFORM public.admin_set_household_primary_guest(household_id,(p_values->>'primary_guest_id')::uuid);
 END IF;
 IF p_food IS NOT NULL THEN
  PERFORM public.admin_set_food_access(household_id,p_food,p_expected_food,'Updated from Household details');
 END IF;
 RETURN household_id;
END $$;


--
-- Name: admin_save_invitation_template(uuid, jsonb, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_save_invitation_template(p_id uuid,p_values jsonb,p_expected jsonb DEFAULT NULL) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE target uuid:=coalesce(p_id,gen_random_uuid());key text:='invitation:'||target::text;existing jsonb;v record;channels text[];language_tags text[];label text;subject_text text;body_text text;image jsonb;venue uuid;session uuid;saved integer:=0;enabled text[];short_text text;
BEGIN
 PERFORM app_private.require_permission('settings','edit');PERFORM pg_advisory_xact_lock(19421,7744);
 existing:=app_private.invitation_template(target);
 IF p_id IS NOT NULL AND (existing IS NULL OR existing IS DISTINCT FROM p_expected) THEN RAISE EXCEPTION 'Template changed; reload before saving';END IF;
 IF jsonb_typeof(p_values) IS DISTINCT FROM 'object' OR jsonb_typeof(p_values->'channels') IS DISTINCT FROM 'array' OR jsonb_typeof(p_values->'versions') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid invitation template';END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_values->'channels') x WHERE jsonb_typeof(x)<>'string') THEN RAISE EXCEPTION 'Choose at least one service';END IF;
 channels:=ARRAY(SELECT jsonb_array_elements_text(p_values->'channels'));label:=btrim(coalesce(p_values->>'name',''));
 IF NOT app_private.valid_template_channels(channels) OR length(label) NOT BETWEEN 1 AND 120 THEN RAISE EXCEPTION 'Enter a template name and choose at least one service';END IF;
 IF p_values ? 'language_tags' AND jsonb_typeof(p_values->'language_tags') IS DISTINCT FROM 'array' THEN
  RAISE EXCEPTION 'Choose valid template language tags';
 END IF;
 language_tags:=ARRAY(SELECT jsonb_array_elements_text(coalesce(p_values->'language_tags',existing->'language_tags','[]'::jsonb)));
 IF EXISTS(
  SELECT 1 FROM jsonb_array_elements(coalesce(p_values->'language_tags','[]'::jsonb)) tag WHERE jsonb_typeof(tag)<>'string'
 ) OR EXISTS(
  SELECT 1 FROM unnest(language_tags) tag WHERE NOT EXISTS(SELECT 1 FROM public.event_languages WHERE language_code=tag)
 ) OR cardinality(language_tags)<>(SELECT count(DISTINCT tag) FROM unnest(language_tags) tag) THEN
  RAISE EXCEPTION 'Choose valid template language tags';
 END IF;
 IF EXISTS(SELECT 1 FROM public.message_templates WHERE template_key LIKE 'invitation:%' AND template_key<>key AND lower(template_name)=lower(label)) THEN RAISE EXCEPTION 'Choose a different template name';END IF;
 DELETE FROM public.message_templates WHERE template_key=key;
 FOR v IN SELECT * FROM jsonb_each(p_values->'versions') LOOP
  IF jsonb_typeof(v.value) IS DISTINCT FROM 'object' OR NOT EXISTS(SELECT 1 FROM public.event_languages WHERE language_code=v.key) THEN RAISE EXCEPTION 'Choose an event language';END IF;
  IF v.value ? 'options' AND jsonb_typeof(v.value->'options') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Choose valid content options';END IF;
  enabled:=ARRAY(SELECT jsonb_array_elements_text(coalesce(v.value->'options','["subject","message","picture"]'::jsonb)));
  IF cardinality(enabled) NOT BETWEEN 1 AND 4 OR NOT enabled<@ARRAY['subject','message','shortMessage','picture']::text[] OR array_position(enabled,NULL) IS NOT NULL OR cardinality(enabled)<>(SELECT count(DISTINCT x) FROM unnest(enabled) x) THEN RAISE EXCEPTION 'Choose valid content options';END IF;
  subject_text:=btrim(coalesce(v.value->>'subject',''),E' \t\r\n');body_text:=btrim(coalesce(v.value->>'body',''),E' \t\r\n');image:=nullif(v.value->'message_image','null'::jsonb);short_text:=btrim(coalesce(v.value->>'short_body',''));
  IF length(short_text)>4000 OR short_text ~ E'[\r\n]' OR NOT app_private.valid_placeholder_text(short_text,'delivery') OR ('shortMessage'=ANY(enabled) AND strpos(short_text,'{invitation_link}')=0) THEN RAISE EXCEPTION 'Include a valid invitation link in the short message';END IF;
  IF body_text='' THEN body_text:='{invitation_link}';END IF;
  IF length(subject_text)>300 OR subject_text ~ E'[\r\n]' OR length(body_text)>4000 OR strpos(body_text,'{invitation_link}')=0 OR NOT app_private.valid_placeholder_text(subject_text,'delivery') OR NOT app_private.valid_placeholder_text(body_text,'delivery') THEN RAISE EXCEPTION 'Include a valid invitation link placeholder and message';END IF;
  IF image IS NOT NULL THEN PERFORM app_private.validate_private_jpeg(image);END IF;
  venue:=nullif(v.value->>'context_venue_id','')::uuid;session:=nullif(v.value->>'context_session_id','')::uuid;
  IF venue IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.event_locations WHERE id=venue AND archived_at IS NULL) THEN RAISE EXCEPTION 'Choose an active venue';END IF;
  IF session IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.event_sessions WHERE id=session AND is_active AND (venue IS NULL OR location_id=venue)) THEN RAISE EXCEPTION 'Choose a session at the selected venue';END IF;
  INSERT INTO public.message_templates(template_key,template_name,delivery_channels,delivery_language_tags,language_code,channel,subject,body,message_image,context_venue_id,context_session_id,content_options,short_body)
   VALUES(key,label,channels,language_tags,v.key,'manual',nullif(subject_text,''),body_text,image,venue,session,enabled,short_text);
  saved:=saved+1;
 END LOOP;
 IF saved=0 THEN RAISE EXCEPTION 'Add a message in at least one language';END IF;
 RETURN target;
END $$;


--
-- Name: admin_save_language(text, text, boolean, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_save_language(p_code text, p_name text, p_enabled boolean, p_order integer) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
BEGIN PERFORM app_private.require_admin_operation('admin_save_language');
 IF auth.uid() IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501';END IF;
 IF p_code IS NULL OR p_code !~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$' OR length(p_code)>16 OR nullif(btrim(p_name),'') IS NULL OR length(p_name)>80 OR p_enabled IS NULL OR p_order IS NULL THEN RAISE EXCEPTION 'Enter a language code, name, enabled state and order';END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 INSERT INTO public.event_languages(language_code,display_name,enabled,sort_order) VALUES(p_code,btrim(p_name),p_enabled,p_order)
 ON CONFLICT(language_code) DO UPDATE SET display_name=excluded.display_name,enabled=excluded.enabled,sort_order=excluded.sort_order;
END $_$;


--
-- Name: admin_save_other(uuid, jsonb, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_save_other(p_id uuid, p_values jsonb, p_expected_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE old public.other_items%ROWTYPE;result public.other_items%ROWTYPE;category uuid:=(p_values->>'category_id')::uuid;
BEGIN PERFORM app_private.require_admin_operation('admin_save_other');
 PERFORM app_private.require_live_session();IF NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501';END IF;
 IF p_id IS NULL OR jsonb_typeof(p_values) IS DISTINCT FROM 'object' OR nullif(btrim(p_values->>'item'),'') IS NULL OR length(p_values->>'item')>1000 OR length(coalesce(p_values->>'notes',''))>4000 OR length(coalesce(p_values->>'assigned_to',''))>300 OR p_values->>'status' IS NULL OR p_values->>'status' NOT IN ('open','assigned','in_progress','done') OR (p_values->>'sort_order') IS NULL OR (p_values->>'sort_order')::integer<0 THEN RAISE EXCEPTION 'Enter valid item details';END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 IF NOT EXISTS(SELECT 1 FROM public.other_categories WHERE id=category) THEN RAISE EXCEPTION 'Choose a category';END IF;
 SELECT * INTO old FROM public.other_items WHERE id=p_id FOR UPDATE;
 IF FOUND THEN
  -- Stable client UUIDs make new-row retries safe after an uncertain response.
  IF p_expected_updated_at IS NULL THEN
   IF old.item=btrim(p_values->>'item') AND coalesce(old.notes,'')=btrim(coalesce(p_values->>'notes','')) AND coalesce(old.assigned_to,'')=btrim(coalesce(p_values->>'assigned_to','')) AND old.status=p_values->>'status' AND old.category_id=category THEN RETURN to_jsonb(old);END IF;
   RAISE EXCEPTION 'Item changed; reload before saving';
  END IF;
  IF old.updated_at IS DISTINCT FROM p_expected_updated_at THEN RAISE EXCEPTION 'Item changed; reload before saving';END IF;
  UPDATE public.other_items SET item=btrim(p_values->>'item'),notes=nullif(btrim(p_values->>'notes'),''),assigned_to=nullif(btrim(p_values->>'assigned_to'),''),status=p_values->>'status',category_id=category,sort_order=(p_values->>'sort_order')::integer,updated_at=clock_timestamp() WHERE id=p_id RETURNING * INTO result;
 ELSE
  IF p_expected_updated_at IS NOT NULL THEN RAISE EXCEPTION 'Item not found';END IF;
  INSERT INTO public.other_items(id,item,notes,assigned_to,status,category_id,sort_order) VALUES(p_id,btrim(p_values->>'item'),nullif(btrim(p_values->>'notes'),''),nullif(btrim(p_values->>'assigned_to'),''),p_values->>'status',category,(p_values->>'sort_order')::integer) RETURNING * INTO result;
 END IF;
 RETURN to_jsonb(result);
END $$;


--
-- Name: admin_save_other_category(uuid, text, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_save_other_category(p_id uuid, p_name text, p_expected_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE result public.other_categories%ROWTYPE;
BEGIN PERFORM app_private.require_admin_operation('admin_save_other_category');
 PERFORM app_private.require_live_session();IF NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501';END IF;
 IF nullif(btrim(p_name),'') IS NULL OR length(p_name)>120 THEN RAISE EXCEPTION 'Enter a category name';END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 IF p_id IS NULL THEN
  SELECT * INTO result FROM public.other_categories WHERE name=btrim(p_name);IF FOUND THEN RETURN to_jsonb(result);END IF;
  INSERT INTO public.other_categories(name,sort_order) VALUES(btrim(p_name),(SELECT coalesce(max(sort_order),0)+1 FROM public.other_categories)) RETURNING * INTO result;
 ELSE
  SELECT * INTO result FROM public.other_categories WHERE id=p_id FOR UPDATE;IF NOT FOUND OR result.updated_at IS DISTINCT FROM p_expected_updated_at THEN RAISE EXCEPTION 'Category changed; reload before saving';END IF;
  UPDATE public.other_categories SET name=btrim(p_name),updated_at=clock_timestamp() WHERE id=p_id RETURNING * INTO result;
 END IF;
 RETURN to_jsonb(result);
END $$;


--
-- Name: admin_save_planning_configuration(jsonb, jsonb, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_save_planning_configuration(p_config jsonb, p_expected_config jsonb, p_preset text, p_expected_preset text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
 PERFORM app_private.require_permission('settings','edit');
 IF NOT app_private.valid_planning_configuration(p_config) OR p_preset IS NULL OR (p_preset IS DISTINCT FROM p_expected_preset AND p_preset NOT IN ('wedding','reunion','conference','custom')) THEN
  RAISE EXCEPTION 'Enter valid event planning settings.';
 END IF;
 UPDATE public.event_settings SET planning_config=p_config,event_type=p_preset,updated_at=now()
 WHERE id=1 AND planning_config=p_expected_config AND event_type=p_expected_preset;
 IF NOT FOUND THEN RAISE EXCEPTION 'Planning settings changed. Refresh and try again.';END IF;
END $$;


--
-- Name: admin_save_session(uuid, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_save_session(p_id uuid, p_values jsonb) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
DECLARE v_id uuid:=p_id;s public.event_sessions%ROWTYPE;v_location uuid:=nullif(p_values->>'location_id','')::uuid;v_start timestamptz:=nullif(p_values->>'starts_at','')::timestamptz;v_end timestamptz:=nullif(p_values->>'ends_at','')::timestamptz;v_rsvp boolean:=coalesce((p_values->>'requires_rsvp')::boolean,true);v_active boolean:=coalesce((p_values->>'is_active')::boolean,true);
BEGIN PERFORM app_private.require_admin_operation('admin_save_session');
 IF auth.uid() IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501';END IF;
 IF nullif(btrim(p_values->>'name'),'') IS NULL OR length(p_values->>'name')>140 OR p_values->>'session_key' IS NULL OR p_values->>'session_key' !~ '^[a-z0-9_-]{1,80}$' THEN RAISE EXCEPTION 'Enter a session name and valid key';END IF;
 IF v_end IS NOT NULL AND (v_start IS NULL OR v_end<=v_start) THEN RAISE EXCEPTION 'End must follow start';END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 -- Same household locks as submission and membership changes; eligibility cannot race RSVP.
 PERFORM 1 FROM public.households ORDER BY id FOR UPDATE;
 IF v_location IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.event_locations WHERE id=v_location AND archived_at IS NULL) THEN RAISE EXCEPTION 'Choose an active venue';END IF;
 IF v_id IS NOT NULL THEN
 SELECT * INTO s FROM public.event_sessions WHERE id=v_id FOR UPDATE;IF NOT FOUND THEN RAISE EXCEPTION 'Session not found';END IF;
 PERFORM app_private.require_record_revision(s,p_values->>'expected_revision');
 IF (s.requires_rsvp<>v_rsvp OR s.is_active<>v_active) AND (EXISTS(SELECT 1 FROM public.rsvp_response_audit WHERE session_id=v_id) OR EXISTS(SELECT 1 FROM public.guest_session_responses WHERE session_id=v_id) OR EXISTS(SELECT 1 FROM public.rsvp_submissions r JOIN public.guests g ON g.household_id=r.household_id LEFT JOIN public.household_session_defaults d ON d.household_id=r.household_id AND d.session_id=v_id LEFT JOIN public.guest_session_overrides o ON o.guest_id=g.id AND o.session_id=v_id WHERE coalesce(o.is_invited,d.is_invited,false))) THEN RAISE EXCEPTION 'Session eligibility is protected by RSVP history; scheduling details can still be edited';END IF;
 ELSE
 INSERT INTO public.event_sessions(session_key,name,sort_order)
 SELECT p_values->>'session_key',btrim(p_values->>'name'),coalesce(max(sort_order),0)+1 FROM public.event_sessions
 RETURNING id INTO v_id;
 END IF;
 UPDATE public.event_sessions SET session_key=p_values->>'session_key',name=btrim(p_values->>'name'),location_id=v_location,starts_at=v_start,ends_at=v_end,requires_rsvp=v_rsvp,is_active=v_active,sort_order=coalesce((p_values->>'sort_order')::integer,sort_order) WHERE id=v_id;
 RETURN v_id;
END $_$;


--
-- Name: admin_save_session_assignments(uuid, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_save_session_assignments(p_household_id uuid, p_assignments jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE h public.households%ROWTYPE;x jsonb;sid uuid;gid uuid;v boolean;b boolean;
BEGIN PERFORM app_private.require_admin_operation('admin_save_session_assignments');
 IF auth.uid() IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501';END IF;
 IF jsonb_typeof(p_assignments) IS DISTINCT FROM 'array' OR jsonb_array_length(p_assignments)>2000 THEN RAISE EXCEPTION 'Invalid session assignments';END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 SELECT * INTO h FROM public.households WHERE id=p_household_id FOR UPDATE;
 IF NOT FOUND OR h.archived_at IS NOT NULL THEN RAISE EXCEPTION 'Active household required';END IF;
 IF h.rsvp_state<>'open' OR EXISTS(SELECT 1 FROM public.rsvp_submissions WHERE household_id=h.id) OR EXISTS(SELECT 1 FROM public.rsvp_response_audit WHERE household_id=h.id) THEN RAISE EXCEPTION 'Invitation changes are blocked by RSVP history';END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_assignments) e GROUP BY e->>'session_id',coalesce(e->>'guest_id','') HAVING count(*)>1) THEN RAISE EXCEPTION 'Duplicate session assignment';END IF;
 FOR x IN SELECT * FROM jsonb_array_elements(p_assignments) LOOP
 sid:=(x->>'session_id')::uuid;gid:=nullif(x->>'guest_id','')::uuid;
 IF jsonb_typeof(x) IS DISTINCT FROM 'object' OR NOT x ? 'is_invited' OR (jsonb_typeof(x->'is_invited') NOT IN ('boolean','null')) THEN RAISE EXCEPTION 'Invalid invitation value';END IF;
 v:=(x->>'is_invited')::boolean;
 IF NOT EXISTS(SELECT 1 FROM public.event_sessions WHERE id=sid) THEN RAISE EXCEPTION 'Session not found';END IF;
 IF gid IS NULL THEN
 IF v IS NULL THEN RAISE EXCEPTION 'Household invitation must be yes or no';END IF;
 SELECT is_invited INTO b FROM public.household_session_defaults WHERE household_id=h.id AND session_id=sid;
 INSERT INTO public.household_session_defaults VALUES(h.id,sid,v) ON CONFLICT(household_id,session_id) DO UPDATE SET is_invited=excluded.is_invited;
 ELSE
 IF NOT EXISTS(SELECT 1 FROM public.guests WHERE id=gid AND household_id=h.id AND archived_at IS NULL) THEN RAISE EXCEPTION 'Guest must belong to this household';END IF;
 SELECT is_invited INTO b FROM public.guest_session_overrides WHERE guest_id=gid AND session_id=sid;
 IF v IS NULL THEN DELETE FROM public.guest_session_overrides WHERE guest_id=gid AND session_id=sid;
 ELSE INSERT INTO public.guest_session_overrides VALUES(gid,sid,v) ON CONFLICT(guest_id,session_id) DO UPDATE SET is_invited=excluded.is_invited;END IF;
 END IF;
 IF b IS DISTINCT FROM v THEN INSERT INTO public.management_audit(household_id,entity_type,entity_id,actor_user_id,action,before_value,after_value) VALUES(h.id,'session_invitations',coalesce(gid,h.id),auth.uid(),'assign',jsonb_build_object('session_id',sid,'guest_id',gid,'is_invited',b),jsonb_build_object('session_id',sid,'guest_id',gid,'is_invited',v));END IF;
 END LOOP;
END $$;


--
-- Name: admin_save_translation(text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_save_translation(p_key text, p_language text, p_value text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
 IF (p_key='welcome' AND NOT app_private.valid_placeholder_text(p_value,'event')) OR (p_key ~ '^venue:[^:]+:(welcome|notes)$' AND NOT app_private.valid_placeholder_text(p_value,'venue')) OR (p_key ~ '^session:[^:]+:description$' AND NOT app_private.valid_placeholder_text(p_value)) THEN RAISE EXCEPTION 'The text contains an unsupported placeholder.';END IF;
 PERFORM app_private.require_admin_operation('admin_save_translation');
 PERFORM app_private.require_live_session();
 IF NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.event_languages WHERE language_code=p_language AND enabled) THEN RAISE EXCEPTION 'Choose an enabled language'; END IF;
 PERFORM app_private.store_translation(p_key,p_language,p_value);
END $$;


--
-- Name: admin_save_translations(jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_save_translations(p_changes jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE change jsonb;
BEGIN PERFORM app_private.require_admin_operation('admin_save_translations');
 PERFORM app_private.require_live_session();
 IF NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501'; END IF;
 IF jsonb_typeof(p_changes) IS DISTINCT FROM 'array' OR jsonb_array_length(p_changes)>300 THEN RAISE EXCEPTION 'Invalid translations'; END IF;
 FOR change IN SELECT value FROM jsonb_array_elements(p_changes) LOOP
  PERFORM public.admin_save_translation(change->>'key',change->>'language',change->>'value');
 END LOOP;
END $$;


--
-- Name: admin_save_venue(uuid, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_save_venue(p_id uuid, p_values jsonb) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE v_id uuid:=p_id;venue public.event_locations;v_archived boolean:=coalesce((p_values->>'archived')::boolean,false);
BEGIN PERFORM app_private.require_admin_operation('admin_save_venue');
 IF auth.uid() IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501';END IF;
 IF nullif(btrim(p_values->>'name'),'') IS NULL OR length(p_values->>'name')>140 OR length(coalesce(p_values->>'address',''))>1000 OR length(coalesce(p_values->>'notes',''))>2000 OR length(coalesce(p_values->>'map_url',''))>2000 THEN RAISE EXCEPTION 'Enter valid venue details';END IF;
 IF length(coalesce(p_values->>'welcome_fo',''))>4000 OR length(coalesce(p_values->>'welcome_en',''))>4000 OR length(coalesce(p_values->>'welcome_de',''))>4000 THEN RAISE EXCEPTION 'Welcome message too long (maximum 4000 characters per language)';END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_timezone_names WHERE name=p_values->>'timezone') THEN RAISE EXCEPTION 'Invalid venue timezone';END IF;
 IF nullif(p_values->>'map_url','') IS NOT NULL AND p_values->>'map_url' !~ '^https://[^ /]+' THEN RAISE EXCEPTION 'Map link must use HTTPS';END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 IF v_id IS NOT NULL THEN
 SELECT * INTO venue FROM public.event_locations WHERE id=v_id FOR UPDATE;IF NOT FOUND THEN RAISE EXCEPTION 'Venue not found';END IF;
 PERFORM app_private.require_record_revision(venue,p_values->>'expected_revision');
 IF v_archived AND EXISTS(SELECT 1 FROM public.event_sessions WHERE location_id=v_id AND is_active) THEN RAISE EXCEPTION 'Move or deactivate linked sessions before archiving this venue';END IF;
 ELSE INSERT INTO public.event_locations(name) VALUES(btrim(p_values->>'name')) RETURNING id INTO v_id;END IF;
 UPDATE public.event_locations SET name=btrim(p_values->>'name'),address=nullif(btrim(p_values->>'address'),''),map_url=nullif(btrim(p_values->>'map_url'),''),notes=nullif(btrim(p_values->>'notes'),''),timezone=p_values->>'timezone',welcome_en=CASE WHEN p_values ? 'welcome_en' THEN nullif(btrim(p_values->>'welcome_en'),'') ELSE welcome_en END,country_code=nullif(upper(btrim(p_values->>'country_code')),''),archived_at=CASE WHEN v_archived THEN coalesce(archived_at,now()) ELSE NULL END WHERE id=v_id;
 IF p_values ? 'welcome_fo' THEN
  PERFORM app_private.store_translation('venue:'||v_id||':welcome','fo',coalesce(p_values->>'welcome_fo',''));
 END IF;
 IF p_values ? 'welcome_de' THEN
  PERFORM app_private.store_translation('venue:'||v_id||':welcome','de',coalesce(p_values->>'welcome_de',''));
 END IF;
 RETURN v_id;
END $$;


--
-- Name: admin_save_venue_with_translations(uuid, jsonb, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_save_venue_with_translations(p_id uuid, p_values jsonb, p_translations jsonb) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE venue_id uuid; translation record;
BEGIN PERFORM app_private.require_admin_operation('admin_save_venue_with_translations');
 PERFORM app_private.require_live_session();
 IF NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501'; END IF;
 IF jsonb_typeof(p_translations) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid venue translations'; END IF;
 IF (SELECT count(*) FROM jsonb_object_keys(p_translations))>300 THEN RAISE EXCEPTION 'Too many translations in one save'; END IF;
 venue_id:=public.admin_save_venue(p_id,p_values);
 FOR translation IN SELECT key,value FROM jsonb_each(p_translations) LOOP
  IF jsonb_typeof(translation.value) IS DISTINCT FROM 'string' OR length(translation.value #>> '{}')>4000 THEN
   RAISE EXCEPTION 'Welcome message too long (maximum 4000 characters per language)';
  END IF;
  PERFORM public.admin_save_translation('venue:'||venue_id||':welcome',translation.key,translation.value #>> '{}');
 END LOOP;
 RETURN venue_id;
END $$;


--
-- Name: admin_session_invitation_locks(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_session_invitation_locks() RETURNS uuid[]
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN PERFORM app_private.require_admin_operation('admin_session_invitation_locks');
 PERFORM app_private.require_live_session();
 IF NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501'; END IF;
 RETURN ARRAY(
  SELECT h.id FROM public.households h
  WHERE h.archived_at IS NULL AND (
   h.rsvp_state<>'open'
   OR EXISTS(SELECT 1 FROM public.rsvp_submissions r WHERE r.household_id=h.id)
   OR EXISTS(SELECT 1 FROM public.rsvp_response_audit r WHERE r.household_id=h.id)
  )
 );
END $$;


--
-- Name: admin_set_archived(text, uuid, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_set_archived(p_entity text, p_id uuid, p_archived boolean) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
DECLARE h public.households%ROWTYPE; hid uuid; existing timestamptz;
BEGIN PERFORM app_private.require_admin_operation('admin_set_archived');
 IF auth.uid() IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501'; END IF;
 IF p_entity NOT IN ('households','guests','household_contacts') OR p_entity IS NULL OR p_archived IS NULL THEN RAISE EXCEPTION 'Invalid archive request'; END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 IF p_entity='households' THEN hid:=p_id;
 ELSIF p_entity='guests' THEN SELECT household_id INTO hid FROM public.guests WHERE id=p_id;
 ELSE SELECT household_id INTO hid FROM public.household_contacts WHERE id=p_id; END IF;
 SELECT * INTO h FROM public.households WHERE id=hid FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Record not found'; END IF;
 IF p_entity<>'households' AND h.archived_at IS NOT NULL THEN RAISE EXCEPTION 'Restore the household first'; END IF;
 IF p_entity IN ('households','guests') AND (h.rsvp_state<>'open' OR EXISTS(SELECT 1 FROM public.rsvp_submissions WHERE household_id=hid)) THEN RAISE EXCEPTION 'Records with submitted RSVPs cannot be archived or restored'; END IF;
 IF p_entity='guests' AND (EXISTS(SELECT 1 FROM public.guest_session_responses WHERE guest_id=p_id) OR EXISTS(SELECT 1 FROM public.rsvp_response_audit WHERE guest_id=p_id)) THEN RAISE EXCEPTION 'Guest has RSVP history'; END IF;
 IF p_entity='households' THEN
 IF p_archived AND (h.food_confirmed OR EXISTS(SELECT 1 FROM public.food_claims WHERE household_id=hid) OR EXISTS(SELECT 1 FROM public.households WHERE parent_id=hid AND archived_at IS NULL) OR EXISTS(SELECT 1 FROM public.invitation_send_queue WHERE household_id=hid AND status IN ('draft','ready')) OR EXISTS(SELECT 1 FROM public.guests g JOIN public.guest_session_responses r ON r.guest_id=g.id WHERE g.household_id=hid) OR EXISTS(SELECT 1 FROM public.rsvp_response_audit WHERE household_id=hid)) THEN RAISE EXCEPTION 'Resolve food commitments, active child households, invitation queues or RSVP history before archiving'; END IF;
 IF NOT p_archived AND EXISTS(SELECT 1 FROM public.households WHERE id=h.parent_id AND archived_at IS NOT NULL) THEN RAISE EXCEPTION 'Restore the parent household first'; END IF;
 END IF;
 IF p_entity='household_contacts' AND p_archived THEN UPDATE public.household_contacts SET is_primary=false WHERE id=p_id; END IF;
 EXECUTE format('UPDATE public.%I SET archived_at=$1,updated_at=now() WHERE id=$2',p_entity) USING CASE WHEN p_archived THEN now() ELSE NULL END,p_id;
END $_$;


--
-- Name: admin_set_food_access(uuid, boolean, boolean, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_set_food_access(p_household_id uuid, p_enabled boolean, p_expected boolean, p_reason text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE h public.households%ROWTYPE;
BEGIN PERFORM app_private.require_admin_operation('admin_set_food_access');
 IF auth.uid() IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501';END IF;
 IF p_enabled IS NULL OR nullif(btrim(p_reason),'') IS NULL OR length(p_reason)>2000 THEN RAISE EXCEPTION 'Food access and reason required';END IF;
 SELECT * INTO h FROM public.households WHERE id=p_household_id FOR UPDATE;
 IF NOT FOUND OR h.archived_at IS NOT NULL THEN RAISE EXCEPTION 'Active household required';END IF;
 IF h.food IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'Food access changed; refresh and try again';END IF;
 IF h.food=p_enabled THEN RETURN;END IF;
 IF p_enabled AND NOT EXISTS(SELECT 1 FROM public.guests WHERE household_id=h.id AND archived_at IS NULL) THEN RAISE EXCEPTION 'Add a guest before enabling food access';END IF;
 IF NOT p_enabled AND (h.food_confirmed OR EXISTS(SELECT 1 FROM public.food_claims WHERE household_id=h.id)) THEN RAISE EXCEPTION 'Food commitments exist; access cannot be disabled';END IF;
 UPDATE public.households SET food=p_enabled WHERE id=h.id;
 INSERT INTO public.management_audit(household_id,entity_type,entity_id,actor_user_id,action,before_value,after_value) VALUES(h.id,'food_access',h.id,auth.uid(),'permission_change',jsonb_build_object('enabled',h.food),jsonb_build_object('enabled',p_enabled,'reason',btrim(p_reason)));
END $$;


--
-- Name: admin_set_food_category(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_set_food_category(p_food_item_id uuid, p_category text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE v_old_category text;v_new_category text;v_next integer;
BEGIN PERFORM app_private.require_admin_operation('admin_set_food_category');
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501'; END IF;
  v_new_category:=btrim(coalesce(p_category,''));
  IF length(v_new_category)>120 THEN RAISE EXCEPTION 'Category is too long'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(19421,7745);
  SELECT category INTO v_old_category FROM public.food_items WHERE id=p_food_item_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Food item not found'; END IF;
  IF v_new_category<>'' AND NOT EXISTS(SELECT 1 FROM public.food_categories WHERE name=v_new_category) THEN
    RAISE EXCEPTION 'Create the food category before assigning it';
  END IF;
  IF v_old_category IS NOT DISTINCT FROM nullif(v_new_category,'') THEN RETURN; END IF;
  SELECT coalesce(max(sort_order),0)+1 INTO v_next FROM public.food_items WHERE category IS NOT DISTINCT FROM nullif(v_new_category,'');
  UPDATE public.food_items SET category=nullif(v_new_category,''),sort_order=v_next,updated_at=now() WHERE id=p_food_item_id;
END $$;


--
-- Name: admin_set_food_selection(uuid, uuid, integer, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_set_food_selection(p_household_id uuid, p_food_item_id uuid, p_quantity integer, p_expected_quantity integer) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE h public.households%ROWTYPE;
BEGIN PERFORM app_private.require_admin_operation('admin_set_food_selection');
 PERFORM app_private.require_live_session();
 IF NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501'; END IF;
 IF p_expected_quantity IS NULL OR p_expected_quantity<0 THEN RAISE EXCEPTION 'Expected quantity required'; END IF;
 SELECT * INTO h FROM public.households WHERE id=p_household_id AND archived_at IS NULL FOR UPDATE;
 IF NOT FOUND OR NOT h.food OR (h.food_confirmed AND p_expected_quantity=0) THEN RAISE EXCEPTION 'Food claims unavailable'; END IF;
 PERFORM app_private.save_food_selection(h.id,p_food_item_id,p_quantity,NULL,p_expected_quantity);
END $$;


--
-- Name: admin_set_food_stage(text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_set_food_stage(p_stage text, p_expected_stage text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
 PERFORM app_private.require_permission('food','edit');
 IF p_stage IS NULL OR p_stage NOT IN ('interest','selection') THEN RAISE EXCEPTION 'Choose a valid food stage';END IF;
 UPDATE public.event_settings SET food_stage=p_stage WHERE id=1 AND food_stage=p_expected_stage;
 IF NOT FOUND THEN RAISE EXCEPTION 'Food stage changed; refresh before saving';END IF;
END $$;


--
-- Name: admin_set_household_parent(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_set_household_parent(p_household_id uuid, p_parent_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE v_planning_group text; v_group uuid; v_old_parent uuid; v_parent_planning_group text; v_parent_group uuid; v_next integer;
BEGIN PERFORM app_private.require_admin_operation('admin_set_household_parent');
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(19421,7744);
  SELECT planning_group_id,relation_group_id,parent_id INTO v_planning_group,v_group,v_old_parent
    FROM public.households WHERE id=p_household_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Household not found'; END IF;
  IF p_parent_id IS NOT NULL THEN
    IF p_parent_id=p_household_id THEN RAISE EXCEPTION 'A household cannot be its own parent'; END IF;
    SELECT planning_group_id,relation_group_id INTO v_parent_planning_group,v_parent_group
      FROM public.households WHERE id=p_parent_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Parent household not found'; END IF;
    IF v_planning_group<>v_parent_planning_group OR v_group IS DISTINCT FROM v_parent_group THEN
      RAISE EXCEPTION 'Parent must belong to the same top-level group and relation group';
    END IF;
  END IF;
  IF v_old_parent IS NOT DISTINCT FROM p_parent_id THEN RETURN; END IF;
  SELECT coalesce(max(sort_order),0)+1 INTO v_next FROM public.households
    WHERE planning_group_id=v_planning_group AND relation_group_id IS NOT DISTINCT FROM v_group AND parent_id IS NOT DISTINCT FROM p_parent_id;
  -- The existing guard_household_parent trigger prevents any ancestor cycle.
  UPDATE public.households SET parent_id=p_parent_id,sort_order=v_next,updated_at=now() WHERE id=p_household_id;
END $$;


--
-- Name: admin_set_household_primary_contact(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_set_household_primary_contact(p_household_id uuid, p_contact_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE contact public.household_contacts;
BEGIN
 PERFORM app_private.require_permission('households','edit');
 PERFORM pg_advisory_xact_lock(19421,7744);
 SELECT * INTO contact FROM public.household_contacts WHERE id=p_contact_id AND household_id=p_household_id AND archived_at IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'Choose an active contact from this household';END IF;
 IF NOT app_private.valid_primary_contact_delivery(contact.contact_type,contact.preferred_method,contact.contact_value) THEN
  RAISE EXCEPTION 'Matching contact details required';
 END IF;
 PERFORM public.admin_set_household_primary_guest(p_household_id,NULL);
 UPDATE public.household_contacts SET is_household_primary=true,updated_at=now() WHERE id=p_contact_id;
END $$;


--
-- Name: admin_set_household_primary_guest(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_set_household_primary_guest(p_household_id uuid, p_guest_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE guest public.guests;
BEGIN
 PERFORM app_private.require_permission('households','edit');
 PERFORM pg_advisory_xact_lock(19421,7744);
 IF p_guest_id IS NOT NULL THEN
  SELECT * INTO guest FROM public.guests
 WHERE id=p_guest_id AND NOT is_child AND archived_at IS NULL
 AND EXISTS(SELECT 1 FROM public.households source WHERE source.id=guests.household_id AND source.archived_at IS NULL);
  IF NOT FOUND THEN RAISE EXCEPTION 'Choose an active non-child guest from an active household';END IF;
  IF NOT app_private.valid_primary_contact_delivery(
   CASE WHEN guest.preferred_contact_method='email' THEN 'email' ELSE 'phone' END,
   guest.preferred_contact_method,
   CASE WHEN guest.preferred_contact_method='email' THEN guest.email ELSE guest.mobile END
  ) THEN RAISE EXCEPTION 'Matching contact details required';END IF;
 END IF;
 UPDATE public.households SET primary_guest_id=p_guest_id,updated_at=now()
 WHERE id=p_household_id AND archived_at IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'Active household not found';END IF;
 UPDATE public.household_contacts SET is_household_primary=NULL,updated_at=now()
 WHERE household_id=p_household_id AND is_household_primary IS TRUE;
END $$;


--
-- Name: admin_set_invitation_access(uuid, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_set_invitation_access(p_id uuid, p_permissions jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
 PERFORM app_private.require_permission('full');IF NOT app_private.valid_permissions(p_permissions) THEN RAISE EXCEPTION 'Invalid access permissions';END IF;
 PERFORM pg_advisory_xact_lock(42319,11);PERFORM 1 FROM public.admin_invitations WHERE id=p_id AND status='pending' FOR UPDATE;IF NOT FOUND THEN RAISE EXCEPTION 'Pending invitation not found';END IF;
 INSERT INTO app_private.pending_admin_permissions VALUES(p_id,p_permissions) ON CONFLICT(invitation_id) DO UPDATE SET permissions=excluded.permissions;
 INSERT INTO public.admin_invitation_audit(invitation_id,actor_user_id,action,email,details) SELECT id,auth.uid(),'permissions_changed',email,jsonb_build_object('permissions',p_permissions) FROM public.admin_invitations WHERE id=p_id;
END $$;


--
-- Name: admin_set_language_preferences(text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_set_language_preferences(p_default text, p_fallback text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN PERFORM app_private.require_admin_operation('admin_set_language_preferences');
 IF auth.uid() IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501';END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 UPDATE public.event_settings SET default_language=p_default,fallback_language=p_fallback,updated_at=now() WHERE id=1;
 IF NOT FOUND THEN RAISE EXCEPTION 'Event settings not found';END IF;
END $$;


--
-- Name: admin_set_member_state(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_set_member_state(p_user_id uuid, p_state text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE a public.admins%ROWTYPE;
BEGIN
 PERFORM app_private.require_permission('administrators','edit');IF p_state NOT IN ('active','suspended') OR p_state IS NULL THEN RAISE EXCEPTION 'Invalid administrator state';END IF;
 PERFORM pg_advisory_xact_lock(42319,11);SELECT * INTO a FROM public.admins WHERE user_id=p_user_id FOR UPDATE;IF NOT FOUND THEN RAISE EXCEPTION 'Administrator not found';END IF;
 IF a.access_permissions->>'preset'='full' AND NOT public.admin_has_permission('full') THEN RAISE EXCEPTION 'Only Full administrators can change a Full administrator' USING ERRCODE='42501';END IF;
 IF p_state='suspended' AND a.access_state='active' AND a.access_permissions->>'preset'='full' AND (SELECT count(*) FROM public.admins WHERE access_state='active' AND access_permissions->>'preset'='full')<=1 THEN RAISE EXCEPTION 'Keep at least one active Full administrator';END IF;
 IF p_state='active' AND NOT EXISTS(SELECT 1 FROM auth.users WHERE id=p_user_id AND email_confirmed_at IS NOT NULL) THEN RAISE EXCEPTION 'A verified Auth account is required';END IF;
 UPDATE public.admins SET access_state=p_state WHERE user_id=p_user_id;
 IF p_state='suspended' THEN INSERT INTO app_private.admin_session_revocations(session_id,user_id,revoked_by) SELECT id,user_id,auth.uid() FROM auth.sessions WHERE user_id=p_user_id ON CONFLICT DO NOTHING;END IF;
 INSERT INTO app_private.admin_access_audit(actor_id,subject_id,action,details) VALUES(auth.uid(),p_user_id,p_state,jsonb_build_object('before',a.access_state));
END $$;


--
-- Name: admin_update_guest(uuid, text, text, text, text, text, boolean, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_update_guest(p_guest_id uuid, p_first_name text, p_last_name text, p_courtesy_title text, p_relation text, p_language text, p_is_child boolean, p_dietary_requirements text, p_notes text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_first text := NULLIF(pg_catalog.btrim(p_first_name), '');
  v_last text := NULLIF(pg_catalog.btrim(p_last_name), '');
  v_title text := NULLIF(pg_catalog.btrim(p_courtesy_title), '');
  v_relation text := NULLIF(pg_catalog.btrim(p_relation), '');
  v_dietary text := NULLIF(pg_catalog.btrim(p_dietary_requirements), '');
  v_notes text := NULLIF(pg_catalog.btrim(p_notes), '');
BEGIN PERFORM app_private.require_admin_operation('admin_update_guest');
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'Administrator access required' USING ERRCODE='42501';
  END IF;
  IF p_guest_id IS NULL OR v_first IS NULL OR pg_catalog.char_length(v_first)>120 THEN
    RAISE EXCEPTION 'A first name of at most 120 characters is required';
  END IF;
  IF pg_catalog.char_length(COALESCE(v_last,''))>120 OR
     pg_catalog.char_length(COALESCE(v_relation,''))>160 OR
     pg_catalog.char_length(COALESCE(v_dietary,''))>1000 OR
     pg_catalog.char_length(COALESCE(v_notes,''))>2000 THEN
    RAISE EXCEPTION 'Guest field exceeds maximum length';
  END IF;
  IF v_title IS NOT NULL AND v_title NOT IN ('Mr.','Ms.','Son','Daughter') THEN
    RAISE EXCEPTION 'Invalid courtesy title';
  END IF;
  IF p_language IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.event_languages WHERE language_code=p_language) THEN
    RAISE EXCEPTION 'Invalid guest language';
  END IF;
  IF p_is_child IS NULL THEN
    RAISE EXCEPTION 'Guest child flag is required';
  END IF;

  UPDATE public.guests
  SET first_name=v_first, last_name=v_last,
      courtesy_title=v_title, relation=v_relation,
      language=p_language, is_child=p_is_child,
      dietary_requirements=v_dietary, notes=v_notes,
      updated_at=pg_catalog.now()
  WHERE id=p_guest_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Guest not found';
  END IF;
END
$$;


--
-- Name: admin_update_member(uuid, text, jsonb, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_update_member(p_user_id uuid, p_name text, p_permissions jsonb, p_expected jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE a public.admins%ROWTYPE;
BEGIN
 PERFORM app_private.require_permission('administrators','edit');PERFORM pg_advisory_xact_lock(42319,11);
 SELECT * INTO a FROM public.admins WHERE user_id=p_user_id FOR UPDATE;IF NOT FOUND THEN RAISE EXCEPTION 'Administrator not found';END IF;
 IF a.access_permissions IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'Access changed. Refresh before saving.' USING ERRCODE='40001';END IF;
 IF a.access_permissions->>'preset'='full' AND NOT public.admin_has_permission('full') THEN RAISE EXCEPTION 'Only Full administrators can change a Full administrator' USING ERRCODE='42501';END IF;
 IF p_permissions IS NOT NULL AND p_permissions IS DISTINCT FROM a.access_permissions THEN PERFORM public.admin_save_access(p_user_id,p_permissions,p_expected);END IF;
 IF p_name IS DISTINCT FROM a.name THEN PERFORM public.admin_rename_member(p_user_id,p_name);END IF;
END $$;


--
-- Name: confirm_household_food(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.confirm_household_food(p_code text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE v_id uuid;
BEGIN PERFORM app_private.require_food_selection_stage(); IF NOT EXISTS(SELECT 1 FROM public.event_settings WHERE id=1 AND is_published=true) THEN RAISE EXCEPTION 'Event is not published' USING ERRCODE='42501'; END IF;
 SELECT id INTO v_id FROM public.households WHERE archived_at IS NULL AND invite_code=p_code AND food=true FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Invalid food invitation'; END IF;
 UPDATE public.households SET food_confirmed=true,food_confirmed_at=coalesce(food_confirmed_at,now()) WHERE id=v_id AND NOT food_confirmed;
END $$;


--
-- Name: confirm_household_food(text, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.confirm_household_food(p_code text, p_expected_claims jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
DECLARE h public.households;expected jsonb;actual jsonb;
BEGIN
 PERFORM app_private.require_food_selection_stage();
 IF p_expected_claims IS NULL OR jsonb_typeof(p_expected_claims)<>'array' THEN RAISE EXCEPTION 'Invalid food review';END IF;
 IF jsonb_array_length(p_expected_claims) NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Invalid food review';END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_expected_claims) c WHERE jsonb_typeof(c)<>'object' OR NOT(c ?& ARRAY['food_item_id','quantity']) OR (SELECT count(*) FROM jsonb_object_keys(c))<>2 OR coalesce(c->>'food_item_id','') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' OR jsonb_typeof(c->'quantity')<>'number' OR c->>'quantity' !~ '^[1-9][0-9]{0,3}$' OR (c->>'quantity')::integer>1000) THEN RAISE EXCEPTION 'Invalid food review';END IF;
 IF (SELECT count(DISTINCT (c->>'food_item_id')::uuid) FROM jsonb_array_elements(p_expected_claims) c)<>jsonb_array_length(p_expected_claims) THEN RAISE EXCEPTION 'Invalid food review';END IF;
 IF NOT EXISTS(SELECT 1 FROM public.event_settings WHERE id=1 AND is_published) THEN RAISE EXCEPTION 'Event is not published' USING ERRCODE='42501';END IF;
 SELECT * INTO h FROM public.households WHERE invite_code=p_code AND archived_at IS NULL FOR UPDATE;
 IF NOT FOUND OR p_code !~ '^[A-HJ-NP-Z2-9]{8}$' THEN RAISE EXCEPTION 'Invalid invitation';END IF;
 SELECT jsonb_agg(jsonb_build_array((c->>'food_item_id')::uuid,(c->>'quantity')::integer) ORDER BY (c->>'food_item_id')::uuid) INTO expected FROM jsonb_array_elements(p_expected_claims) c;
 SELECT jsonb_agg(jsonb_build_array(food_item_id,quantity) ORDER BY food_item_id) INTO actual FROM public.food_claims WHERE household_id=h.id;
 IF actual IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Food selections changed; review them again';END IF;
 IF h.food_confirmed THEN RETURN;END IF;
 PERFORM public.confirm_household_food(p_code);
END $_$;


--
-- Name: get_household_food(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_household_food(p_code text) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
 SELECT app_private.guest_food(h.id,false) FROM public.households h CROSS JOIN public.event_settings e
 WHERE e.id=1 AND e.is_published AND e.food_enabled AND h.invite_code=p_code AND h.archived_at IS NULL AND (h.food OR e.food_stage='interest')
$$;


--
-- Name: get_invitation_logged(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_invitation_logged(p_code text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE invitation jsonb;
BEGIN
 invitation:=public.get_invitation_v2(p_code);
 IF invitation IS NOT NULL THEN PERFORM public.record_invitation_open(p_code);END IF;
 RETURN invitation;
END $$;


--
-- Name: get_invitation_v2(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_invitation_v2(p_code text) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $_$
 SELECT app_private.guest_invitation(h)||jsonb_build_object('eventData',app_private.guest_event_for_household(h.id)) FROM public.households h
 WHERE p_code ~ '^[A-HJ-NP-Z2-9]{8}$' AND h.invite_code=p_code AND h.archived_at IS NULL
 AND EXISTS(SELECT 1 FROM public.guests g WHERE g.household_id=h.id AND g.archived_at IS NULL)
 AND EXISTS(SELECT 1 FROM public.event_settings WHERE id=1 AND is_published)
$_$;


--
-- Name: get_language_configuration(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_language_configuration() RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
 SELECT jsonb_build_object('languages',(SELECT coalesce(jsonb_agg(to_jsonb(l) ORDER BY sort_order,language_code),'[]') FROM public.event_languages l WHERE enabled),
 'default_language',e.default_language,'fallback_language',e.fallback_language,
 'translations',(SELECT coalesce(jsonb_agg(to_jsonb(c)),'[]') FROM public.event_content c JOIN public.event_languages l USING(language_code) WHERE l.enabled AND c.content_key LIKE 'ui:%'))
 FROM public.event_settings e WHERE e.id=1
$$;


--
-- Name: get_public_event(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_public_event() RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$ SELECT NULL::jsonb $$;


--
-- Name: get_public_event_v2(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_public_event_v2() RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$ SELECT NULL::jsonb $$;


--
-- Name: guard_household_parent(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.guard_household_parent() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE found_cycle boolean;
BEGIN
 IF NEW.parent_id IS NULL THEN RETURN NEW; END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 WITH RECURSIVE ancestry(id,parent_id,path) AS (
  SELECT h.id,h.parent_id,ARRAY[h.id] FROM public.households h WHERE h.id=NEW.parent_id
  UNION ALL
  SELECT p.id,p.parent_id,a.path||p.id FROM public.households p JOIN ancestry a ON p.id=a.parent_id
  WHERE NOT p.id=ANY(a.path)
 ) SELECT EXISTS(SELECT 1 FROM ancestry WHERE id=NEW.id OR parent_id=NEW.id) INTO found_cycle;
 IF NEW.parent_id=NEW.id OR found_cycle THEN RAISE EXCEPTION 'Household hierarchy cycle'; END IF;
 RETURN NEW;
END $$;


--
-- Name: guest_gateway_allow_request(text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.guest_gateway_allow_request(p_ip_hash text,p_code text,p_action text) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $_$
DECLARE v_period timestamptz;v_limit integer;v_key text;v_ok boolean;v_code text:=upper(coalesce(p_code,''));v_n integer;
BEGIN
 IF p_ip_hash !~ '^[a-f0-9]{64}$'
 OR p_action NOT IN ('add_household_guest','set_household_food_group','set_household_food_interest','get_invitation_v2','get_household_food','set_household_food_claim','confirm_household_food','submit_household_rsvp','submit_household_response','acknowledge_household_visit')
 OR v_code !~ '^[A-HJ-NP-Z2-9]{8}$' THEN RETURN false;END IF;
 v_period:=date_trunc('minute',clock_timestamp());
 FOR v_n IN 1..4 LOOP
  IF v_n=1 THEN v_key:='ip:'||p_ip_hash;v_limit:=40;
  ELSIF v_n=2 THEN v_key:='code:'||md5(v_code);v_limit:=20;
  ELSIF v_n=3 THEN v_key:='global';v_limit:=2500;
  ELSE
   IF p_action<>'acknowledge_household_visit' THEN EXIT;END IF;
   v_key:='visit:'||md5(v_code);v_limit:=10;
  END IF;
  INSERT INTO public.guest_gateway_rate_limits(key_hash,period_start,request_count) VALUES(v_key,v_period,1)
  ON CONFLICT(key_hash,period_start) DO UPDATE SET request_count=public.guest_gateway_rate_limits.request_count+1
   WHERE public.guest_gateway_rate_limits.request_count<v_limit RETURNING true INTO v_ok;
  IF coalesce(v_ok,false)=false THEN RETURN false;END IF;v_ok:=false;
 END LOOP;
 RETURN true;
END $_$;


--
-- Name: is_admin(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_admin() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
 SELECT app_private.session_is_live() AND EXISTS(SELECT 1 FROM public.admins WHERE user_id=auth.uid() AND access_state='active')
$$;


--
-- Name: prevent_history_mutation(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.prevent_history_mutation() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN RAISE EXCEPTION 'Historical records are immutable'; END $$;


--
-- Name: record_invitation_open(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.record_invitation_open(p_code text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE h public.households%ROWTYPE;
BEGIN
 SELECT * INTO h FROM public.households WHERE invite_code=p_code FOR UPDATE;
 IF NOT FOUND OR h.archived_at IS NOT NULL OR NOT EXISTS(SELECT 1 FROM public.event_settings WHERE id=1 AND is_published) OR NOT EXISTS(SELECT 1 FROM public.guests WHERE household_id=h.id AND archived_at IS NULL) THEN RETURN;END IF;
 -- Coalesce repeated loads from the same household into one opening every 15 minutes.
 IF NOT EXISTS(SELECT 1 FROM public.invitation_access_audit WHERE household_id=h.id AND created_at>clock_timestamp()-interval '15 minutes') THEN INSERT INTO public.invitation_access_audit(household_id) VALUES(h.id);END IF;
END $$;


--
-- Name: set_household_food_claim(text, uuid, integer, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_household_food_claim(p_code text, p_food_item_id uuid, p_quantity integer, p_notes text DEFAULT NULL::text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE h public.households%ROWTYPE;
BEGIN PERFORM app_private.require_food_selection_stage();
 IF NOT EXISTS(SELECT 1 FROM public.event_settings WHERE id=1 AND is_published) THEN RAISE EXCEPTION 'Event is not published' USING ERRCODE='42501'; END IF;
 SELECT * INTO h FROM public.households WHERE invite_code=p_code AND archived_at IS NULL FOR UPDATE;
 IF NOT FOUND OR NOT h.food OR h.food_confirmed THEN RAISE EXCEPTION 'Food claims unavailable'; END IF;
 IF p_quantity>0 AND h.food_interest IS FALSE THEN RAISE EXCEPTION 'Food answer already confirmed';END IF;
 PERFORM 1 FROM public.food_items WHERE id=p_food_item_id FOR UPDATE; IF EXISTS(SELECT 1 FROM public.food_items WHERE id=p_food_item_id AND food_group_id IS NOT NULL) THEN RAISE EXCEPTION 'Choose the complete Food Group';END IF; PERFORM app_private.save_food_selection(h.id,p_food_item_id,p_quantity,p_notes,NULL);
IF p_quantity>0 THEN UPDATE public.households SET food_interest=true WHERE id=h.id AND food_interest IS DISTINCT FROM true;END IF; END $$;


--
-- Name: set_household_food_group(text, uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_household_food_group(p_code text, p_group_id uuid, p_quantity integer) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
DECLARE h public.households; item uuid; total integer;
BEGIN PERFORM app_private.require_food_selection_stage();
 IF p_code IS NULL OR p_code !~ '^[A-HJ-NP-Z2-9]{8}$' OR p_quantity IS NULL OR p_quantity NOT IN (0,1) THEN RAISE EXCEPTION 'Invalid group selection';END IF;
 IF NOT EXISTS(SELECT 1 FROM public.event_settings WHERE id=1 AND is_published) THEN RAISE EXCEPTION 'Event is not published' USING ERRCODE='42501';END IF;
 SELECT * INTO h FROM public.households WHERE invite_code=p_code AND archived_at IS NULL FOR UPDATE;
 IF NOT FOUND OR NOT h.food OR h.food_confirmed THEN RAISE EXCEPTION 'Food claims unavailable';END IF;
 IF p_quantity>0 AND h.food_interest IS FALSE THEN RAISE EXCEPTION 'Food answer already confirmed';END IF;
 PERFORM pg_advisory_xact_lock(19421,7745);
 PERFORM 1 FROM public.food_items WHERE food_group_id=p_group_id ORDER BY id FOR UPDATE;
 SELECT count(*) INTO total FROM public.food_items WHERE food_group_id=p_group_id;
 IF total<2 THEN RAISE EXCEPTION 'Food Group unavailable';END IF;
 IF EXISTS(SELECT 1 FROM public.food_claims c JOIN public.food_items f ON f.id=c.food_item_id WHERE c.household_id=h.id AND f.food_group_id=p_group_id AND c.quantity<>1) THEN RAISE EXCEPTION 'Contact the organizer to change this commitment';END IF;
 FOR item IN SELECT id FROM public.food_items WHERE food_group_id=p_group_id ORDER BY id LOOP
  PERFORM app_private.save_food_selection(h.id,item,p_quantity,NULL,NULL);
 END LOOP;
IF p_quantity>0 THEN UPDATE public.households SET food_interest=true WHERE id=h.id AND food_interest IS DISTINCT FROM true;END IF; END $_$;


--
-- Name: set_household_food_interest(text, boolean, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_household_food_interest(p_code text, p_interest boolean, p_expected_interest boolean DEFAULT NULL::boolean) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
DECLARE h public.households;
BEGIN
 IF p_code IS NULL OR p_code !~ '^[A-HJ-NP-Z2-9]{8}$' OR p_interest IS NULL THEN RAISE EXCEPTION 'Invalid food interest response';END IF;
 PERFORM 1 FROM public.event_settings WHERE id=1 AND is_published AND food_enabled FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Event is not published' USING ERRCODE='42501';END IF;
 SELECT * INTO h FROM public.households WHERE invite_code=p_code AND archived_at IS NULL FOR UPDATE;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM public.guests WHERE household_id=h.id AND archived_at IS NULL) THEN RAISE EXCEPTION 'Invalid invitation';END IF;
 IF h.food_interest IS NOT DISTINCT FROM p_interest THEN RETURN app_private.guest_food(h.id,false);END IF;
 IF h.food_interest IS NOT NULL THEN RAISE EXCEPTION 'Food answer already confirmed';END IF;
 IF h.food_interest IS DISTINCT FROM p_expected_interest THEN RAISE EXCEPTION 'Food answer changed; refresh before saving';END IF;
 IF NOT p_interest AND (h.food_confirmed OR EXISTS(SELECT 1 FROM public.food_claims WHERE household_id=h.id)) THEN RAISE EXCEPTION 'Contact the organizer to change existing food commitments';END IF;
 UPDATE public.households SET food_interest=p_interest WHERE id=h.id;
 RETURN app_private.guest_food(h.id,false);
END $_$;


--
-- Name: submit_household_rsvp(text, uuid, jsonb, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.submit_household_rsvp(p_code text, p_request_id uuid, p_responses jsonb, p_comment text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
DECLARE h public.households%ROWTYPE;d public.event_settings%ROWTYPE;v_expected integer;v_actual integer;v_id uuid;v_number integer;v_snapshot jsonb;v_comment text:=nullif(btrim(p_comment),'');v_prior public.rsvp_submissions%ROWTYPE;
BEGIN IF NOT EXISTS(SELECT 1 FROM public.event_settings WHERE id=1 AND is_published=true) THEN RAISE EXCEPTION 'Event is not published' USING ERRCODE='42501'; END IF;
IF p_comment IS NOT NULL AND length(p_comment)>2000 THEN RAISE EXCEPTION 'RSVP comment must be at most 2000 characters';END IF;
IF p_code IS NULL OR p_code !~ '^[A-HJ-NP-Z2-9]{8}$' OR p_request_id IS NULL OR jsonb_typeof(p_responses) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid submission'; END IF;
SELECT * INTO h FROM public.households WHERE invite_code=p_code FOR UPDATE;
IF NOT FOUND THEN RAISE EXCEPTION 'Invalid invitation'; END IF;
SELECT * INTO v_prior FROM public.rsvp_submissions WHERE household_id=h.id AND request_id=p_request_id;
IF FOUND THEN
 SELECT coalesce(jsonb_agg(jsonb_build_object('guest_id',(x->>'guest_id')::uuid,'session_id',(x->>'session_id')::uuid,'status',x->>'status') ORDER BY x->>'guest_id',x->>'session_id'),'[]'::jsonb) INTO v_snapshot FROM jsonb_array_elements(p_responses) x;
 IF v_prior.comment IS DISTINCT FROM v_comment OR v_prior.submission_snapshot IS DISTINCT FROM v_snapshot THEN RAISE EXCEPTION 'Submission already processed with different answers';END IF;
 RETURN jsonb_build_object('submission_id',v_prior.id,'already_processed',true);
END IF;
IF h.rsvp_state<>'open' OR h.latest_rsvp_submission_id IS NOT NULL
 OR EXISTS(SELECT 1 FROM public.rsvp_submissions WHERE household_id=h.id) THEN RAISE EXCEPTION 'RSVP is locked'; END IF;
SELECT * INTO d FROM public.event_settings WHERE id=1;
IF NOT FOUND THEN RAISE EXCEPTION 'Event not configured'; END IF;
IF d.rsvp_deadline IS NOT NULL AND clock_timestamp()>d.rsvp_deadline AND (h.late_submission_until IS NULL OR clock_timestamp()>h.late_submission_until) THEN RAISE EXCEPTION 'RSVP deadline passed'; END IF;
IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_responses) x WHERE jsonb_typeof(x)<>'object' OR (x->>'guest_id') IS NULL OR (x->>'session_id') IS NULL OR (x->>'status') IS NULL OR x->>'status' NOT IN ('attending','declined')) THEN RAISE EXCEPTION 'Invalid response entry'; END IF;
IF EXISTS(SELECT 1 FROM (SELECT (x->>'guest_id')::uuid guest_id,(x->>'session_id')::uuid session_id,count(*) n FROM jsonb_array_elements(p_responses) x GROUP BY 1,2 HAVING count(*)<>1) z) THEN RAISE EXCEPTION 'Duplicate response'; END IF;
SELECT count(*) INTO v_expected FROM public.effective_session_invitations v WHERE v.household_id=h.id AND v.requires_rsvp;
SELECT count(*) INTO v_actual FROM jsonb_array_elements(p_responses) x JOIN public.effective_session_invitations v ON v.guest_id=(x->>'guest_id')::uuid AND v.session_id=(x->>'session_id')::uuid WHERE v.household_id=h.id AND v.requires_rsvp;
IF v_expected<>v_actual OR jsonb_array_length(p_responses)<>v_expected THEN RAISE EXCEPTION 'Incomplete or unauthorized responses'; END IF;
SELECT coalesce(max(submission_number),0)+1 INTO v_number FROM public.rsvp_submissions WHERE household_id=h.id;
SELECT coalesce(jsonb_agg(jsonb_build_object('guest_id',(x->>'guest_id')::uuid,'session_id',(x->>'session_id')::uuid,'status',x->>'status') ORDER BY x->>'guest_id',x->>'session_id'),'[]'::jsonb) INTO v_snapshot FROM jsonb_array_elements(p_responses) x;
INSERT INTO public.rsvp_submissions(household_id,submission_number,request_id,submission_snapshot,comment) VALUES(h.id,v_number,p_request_id,v_snapshot,v_comment) RETURNING id INTO v_id;
DELETE FROM public.guest_session_responses r USING public.guests g WHERE r.guest_id=g.id AND g.household_id=h.id;
INSERT INTO public.guest_session_responses(guest_id,session_id,rsvp_status,last_submission_id) SELECT (x->>'guest_id')::uuid,(x->>'session_id')::uuid,x->>'status',v_id FROM jsonb_array_elements(p_responses) x;
INSERT INTO public.rsvp_response_audit(household_id,guest_id,session_id,action,new_status) SELECT h.id,(x->>'guest_id')::uuid,(x->>'session_id')::uuid,'submission',x->>'status' FROM jsonb_array_elements(p_responses) x;
UPDATE public.households SET rsvp_state='locked',rsvp_submitted_at=now(),latest_rsvp_submission_id=v_id,late_submission_until=NULL WHERE id=h.id;
INSERT INTO public.rsvp_household_audit(household_id,action,submission_id) VALUES(h.id,'submitted',v_id);
RETURN jsonb_build_object('submission_id',v_id,'submission_number',v_number,'already_processed',false);
END $_$;


--
-- Name: admin_access_audit; Type: TABLE; Schema: app_private; Owner: -
--

CREATE TABLE app_private.admin_access_audit (
    id bigint NOT NULL,
    actor_id uuid NOT NULL,
    subject_id uuid NOT NULL,
    action text NOT NULL,
    details jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


--
-- Name: admin_access_audit_id_seq; Type: SEQUENCE; Schema: app_private; Owner: -
--

ALTER TABLE app_private.admin_access_audit ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME app_private.admin_access_audit_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: admin_session_revocations; Type: TABLE; Schema: app_private; Owner: -
--

CREATE TABLE app_private.admin_session_revocations (
    session_id uuid NOT NULL,
    user_id uuid NOT NULL,
    revoked_by uuid NOT NULL,
    revoked_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


--
-- Name: admin_invitation_audit; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.admin_invitation_audit (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    invitation_id uuid NOT NULL,
    actor_user_id uuid NOT NULL,
    action text NOT NULL,
    email text NOT NULL,
    details jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


--
-- Name: admin_membership_audit; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.admin_membership_audit (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    actor_id uuid NOT NULL,
    subject_id uuid NOT NULL,
    action text NOT NULL,
    details jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT admin_membership_audit_action_check CHECK ((action = ANY (ARRAY['add'::text, 'remove'::text, 'rename'::text])))
);


--
-- Name: admin_session_audit; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.admin_session_audit (
    id bigint NOT NULL,
    actor_user_id uuid NOT NULL,
    session_id uuid NOT NULL,
    action text NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT admin_session_audit_action_check CHECK ((action = ANY (ARRAY['login'::text, 'logout_requested'::text])))
);


--
-- Name: admins; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.admins (
    user_id uuid NOT NULL,
    name text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    access_state text DEFAULT 'active'::text NOT NULL,
    access_permissions jsonb DEFAULT app_private.permission_preset('full'::text) NOT NULL,
    CONSTRAINT admins_access_permissions_check CHECK (app_private.valid_permissions(access_permissions)),
    CONSTRAINT admins_access_state_check CHECK ((access_state = ANY (ARRAY['active'::text, 'suspended'::text, 'restored'::text])))
);


--
-- Name: event_configuration_audit; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_configuration_audit (
    id bigint NOT NULL,
    entity_type text NOT NULL,
    entity_id uuid NOT NULL,
    actor_user_id uuid NOT NULL,
    before_value jsonb,
    after_value jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: event_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    session_key text NOT NULL,
    name text NOT NULL,
    location_id uuid,
    starts_at timestamp with time zone,
    ends_at timestamp with time zone,
    requires_rsvp boolean DEFAULT true NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    CONSTRAINT event_sessions_check CHECK (((starts_at IS NULL) OR (ends_at IS NULL) OR (ends_at > starts_at))),
    CONSTRAINT event_sessions_description_check CHECK ((length(description) <= 12000))
);


--
-- Name: valid_invitation_salutation(jsonb); Type: FUNCTION; Schema: app_private; Owner: -
--

CREATE FUNCTION app_private.valid_invitation_salutation(value jsonb) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
 SELECT CASE
  WHEN value IS NULL THEN true
  WHEN jsonb_typeof(value) <> 'object' THEN false
  ELSE (value - ARRAY['pattern','nickname','show_titles','show_repeated_surname']) = '{}'::jsonb
   AND (NOT value ? 'pattern' OR (
    jsonb_typeof(value->'pattern') = 'string' AND length(value->>'pattern') <= 200
    AND value->>'pattern' !~ E'[\r\n]' AND value->>'pattern' ~* '\{(titles|firstname|lastname|relation|nickname)\}'
    AND regexp_replace(value->>'pattern','\{(titles|firstname|lastname|relation|nickname)\}','','gi') !~ '[{}]'))
   AND (NOT value ? 'nickname' OR (
    jsonb_typeof(value->'nickname') = 'string' AND length(value->>'nickname') <= 100 AND value->>'nickname' !~ E'[{}\r\n]'))
   AND (NOT value ? 'show_titles' OR jsonb_typeof(value->'show_titles') = 'boolean')
   AND (NOT value ? 'show_repeated_surname' OR jsonb_typeof(value->'show_repeated_surname') = 'boolean')
 END
$$;
REVOKE ALL ON FUNCTION app_private.valid_invitation_salutation(jsonb) FROM PUBLIC,anon,authenticated,service_role;


--
-- Name: guests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.guests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    household_id uuid NOT NULL,
    first_name text NOT NULL,
    last_name text,
    relation text,
    language text,
    is_child boolean DEFAULT false NOT NULL,
    rsvp_status text DEFAULT 'pending'::text NOT NULL,
    dietary_requirements text,
    notes text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    courtesy_title text,
    archived_at timestamp with time zone,
    sort_order integer,
    phone text,
    mobile text,
    email text,
    preferred_contact_method text,
    invitation_salutation jsonb,
    CONSTRAINT guests_courtesy_title_check CHECK (((courtesy_title IS NULL) OR (courtesy_title = ANY (ARRAY['Mr.'::text, 'Ms.'::text, 'Son'::text, 'Daughter'::text])))),
    CONSTRAINT guests_email_check CHECK (((email IS NULL) OR (char_length(email) <= 254))),
    CONSTRAINT guests_invitation_salutation_check CHECK (app_private.valid_invitation_salutation(invitation_salutation)),
    CONSTRAINT guests_mobile_check CHECK (((mobile IS NULL) OR (char_length(mobile) <= 80))),
    CONSTRAINT guests_phone_check CHECK (((phone IS NULL) OR (char_length(phone) <= 80))),
    CONSTRAINT guests_preferred_contact_method_check CHECK (((preferred_contact_method IS NULL) OR (preferred_contact_method = ANY (ARRAY['sms'::text, 'whatsapp'::text, 'email'::text])))),
    CONSTRAINT guests_rsvp_status_check CHECK ((rsvp_status = ANY (ARRAY['pending'::text, 'attending'::text, 'declined'::text]))),
    CONSTRAINT guests_sort_order_check CHECK (((sort_order IS NULL) OR (sort_order >= 0)))
);


--
-- Name: invitation_access_audit; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invitation_access_audit (
    id bigint NOT NULL,
    household_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


--
-- Name: invitation_delivery_audit; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invitation_delivery_audit (
    id bigint NOT NULL,
    queue_id uuid NOT NULL,
    actor_user_id uuid NOT NULL,
    action text NOT NULL,
    previous_value jsonb,
    new_value jsonb,
    reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: invitation_send_queue; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invitation_send_queue (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    household_id uuid NOT NULL,
    contact_id uuid,
    channel text NOT NULL,
    message_subject text,
    message_body text NOT NULL,
    message_image jsonb,
    status text DEFAULT 'draft'::text NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    recipient_snapshot jsonb DEFAULT '{}'::jsonb NOT NULL,
    invitation_code_snapshot text,
    CONSTRAINT invitation_send_queue_channel_check CHECK ((channel = ANY (ARRAY['whatsapp'::text, 'sms'::text, 'email'::text, 'postal'::text, 'manual'::text]))),
    CONSTRAINT invitation_send_queue_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'ready'::text, 'sent'::text, 'cancelled'::text, 'failed'::text])))
);


--
-- Name: management_audit; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.management_audit (
    id bigint NOT NULL,
    household_id uuid NOT NULL,
    entity_type text NOT NULL,
    entity_id uuid NOT NULL,
    actor_user_id uuid NOT NULL,
    action text NOT NULL,
    before_value jsonb,
    after_value jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: rsvp_household_audit; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.rsvp_household_audit (
    id bigint NOT NULL,
    household_id uuid NOT NULL,
    actor_user_id uuid,
    action text NOT NULL,
    submission_id uuid,
    reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT rsvp_household_audit_action_check CHECK ((action = ANY (ARRAY['submitted'::text, 'reopened'::text, 'late_submission_authorized'::text, 'admin_locked'::text]))),
    CONSTRAINT rsvp_household_audit_check CHECK (((action <> ALL (ARRAY['reopened'::text, 'late_submission_authorized'::text, 'admin_locked'::text])) OR ((actor_user_id IS NOT NULL) AND (length(btrim(reason)) > 0))))
);


--
-- Name: rsvp_response_audit; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.rsvp_response_audit (
    id bigint NOT NULL,
    household_id uuid NOT NULL,
    guest_id uuid NOT NULL,
    session_id uuid NOT NULL,
    actor_user_id uuid,
    action text NOT NULL,
    previous_status text,
    new_status text NOT NULL,
    reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT rsvp_response_audit_action_check CHECK ((action = ANY (ARRAY['submission'::text, 'admin_correction'::text]))),
    CONSTRAINT rsvp_response_audit_check CHECK (((action <> 'admin_correction'::text) OR ((actor_user_id IS NOT NULL) AND (length(btrim(reason)) > 0)))),
    CONSTRAINT rsvp_response_audit_new_status_check CHECK ((new_status = ANY (ARRAY['attending'::text, 'declined'::text])))
);


--
-- Name: administration_log_entries; Type: VIEW; Schema: app_private; Owner: -
--

CREATE VIEW app_private.administration_log_entries AS
 SELECT ('management:'::text || (m.id)::text) AS event_key,
    m.created_at AS occurred_at,
        CASE m.entity_type
            WHEN 'households'::text THEN 'households'::text
            WHEN 'guests'::text THEN 'guests'::text
            WHEN 'household_contacts'::text THEN 'contacts'::text
            WHEN 'food_access'::text THEN 'food'::text
            WHEN 'food_interest'::text THEN 'food'::text
            WHEN 'session_invitations'::text THEN 'rsvp'::text
            WHEN 'rsvp_guest_addition'::text THEN 'rsvp'::text
            ELSE 'households'::text
        END AS category,
        CASE
            WHEN (m.entity_type = 'session_invitations'::text) THEN 'invitations_changed'::text
            WHEN (m.action = 'insert'::text) THEN 'add'::text
            WHEN (m.action = 'delete'::text) THEN 'delete'::text
            WHEN ((m.action = 'update'::text) AND ((m.before_value ->> 'archived_at'::text) IS DISTINCT FROM (m.after_value ->> 'archived_at'::text))) THEN
            CASE
                WHEN ((m.after_value ->> 'archived_at'::text) IS NULL) THEN 'restore'::text
                ELSE 'archive'::text
            END
            WHEN (m.action = ANY (ARRAY['update'::text, 'permission_change'::text])) THEN 'update'::text
            ELSE m.action
        END AS action,
    m.household_id,
    m.actor_user_id,
    COALESCE(NULLIF(concat_ws(' '::text, (m.after_value ->> 'first_name'::text), (m.after_value ->> 'last_name'::text)), ''::text), (m.after_value ->> 'contact_name'::text), (m.after_value ->> 'household_name'::text), m.entity_type) AS subject,
    CASE WHEN m.entity_type = 'rsvp_guest_addition' THEN
        jsonb_build_object('entity', m.entity_type, 'before', m.before_value, 'after', m.after_value-'note', 'note', m.after_value->>'note')
        ELSE jsonb_build_object('entity', m.entity_type, 'before', m.before_value, 'after', m.after_value)
    END AS details
   FROM public.management_audit m
UNION ALL
 SELECT ('rsvp-household:'::text || r.id) AS event_key,
    r.created_at AS occurred_at,
    'rsvp'::text AS category,
    r.action,
    r.household_id,
    r.actor_user_id,
    'Household RSVP'::text AS subject,
    jsonb_build_object('reason', r.reason, 'submission_id', r.submission_id) AS details
   FROM public.rsvp_household_audit r
UNION ALL
 SELECT ('rsvp-response:'::text || r.id) AS event_key,
    r.created_at AS occurred_at,
    'rsvp'::text AS category,
        CASE r.action
            WHEN 'submission'::text THEN 'response_submitted'::text
            ELSE 'response_corrected'::text
        END AS action,
    r.household_id,
    r.actor_user_id,
    concat_ws(' '::text, g.first_name, g.last_name) AS subject,
    jsonb_build_object('session', s.name, 'before', r.previous_status, 'after', r.new_status, 'reason', r.reason) AS details
   FROM ((public.rsvp_response_audit r
     LEFT JOIN public.guests g ON ((g.id = r.guest_id)))
     LEFT JOIN public.event_sessions s ON ((s.id = r.session_id)))
UNION ALL
 SELECT ('delivery:'::text || a.id) AS event_key,
    a.created_at AS occurred_at,
    'invitations'::text AS category,
        CASE a.action
            WHEN 'confirmed_sent'::text THEN 'sent'::text
            ELSE a.action
        END AS action,
    q.household_id,
    a.actor_user_id,
    'Invitation delivery'::text AS subject,
    jsonb_build_object('channel', q.channel, 'reason', a.reason, 'before_status', (a.previous_value ->> 'status'::text), 'after_status', (a.new_value ->> 'status'::text)) AS details
   FROM (public.invitation_delivery_audit a
     JOIN public.invitation_send_queue q ON ((q.id = a.queue_id)))
UNION ALL
 SELECT ('opened:'::text || a.id) AS event_key,
    a.created_at AS occurred_at,
    'invitations'::text AS category,
    'opened'::text AS action,
    a.household_id,
    NULL::uuid AS actor_user_id,
    'Invitation opened'::text AS subject,
    jsonb_build_object('recording', 'Successful invitation load; repeated loads within 15 minutes are grouped') AS details
   FROM public.invitation_access_audit a
UNION ALL
 SELECT ('configuration:'::text || a.id) AS event_key,
    a.created_at AS occurred_at,
        CASE a.entity_type
            WHEN 'event_locations'::text THEN 'venues'::text
            ELSE 'sessions'::text
        END AS category,
        CASE
            WHEN (a.before_value IS NULL) THEN 'add'::text
            WHEN ((a.before_value ->> 'archived_at'::text) IS DISTINCT FROM (a.after_value ->> 'archived_at'::text)) THEN
            CASE
                WHEN ((a.after_value ->> 'archived_at'::text) IS NULL) THEN 'restore'::text
                ELSE 'archive'::text
            END
            ELSE 'update'::text
        END AS action,
    NULL::uuid AS household_id,
    a.actor_user_id,
    COALESCE((a.after_value ->> 'name'::text), a.entity_type) AS subject,
    jsonb_build_object('before', a.before_value, 'after', a.after_value) AS details
   FROM public.event_configuration_audit a
UNION ALL
 SELECT ('membership:'::text || a.id) AS event_key,
    a.created_at AS occurred_at,
    'administrators'::text AS category,
    a.action,
    NULL::uuid AS household_id,
    a.actor_id AS actor_user_id,
    COALESCE((a.details ->> 'name'::text), 'Administrator access'::text) AS subject,
    jsonb_build_object('subject_id', a.subject_id, 'details', a.details) AS details
   FROM public.admin_membership_audit a
UNION ALL
 SELECT ('app-session:'::text || a.id) AS event_key,
    a.created_at AS occurred_at,
    'login'::text AS category,
    a.action,
    NULL::uuid AS household_id,
    a.actor_user_id,
    'Administrator session'::text AS subject,
    jsonb_build_object('source', 'Verified app session') AS details
   FROM public.admin_session_audit a
UNION ALL
 SELECT ('auth:'::text || a.id) AS event_key,
    a.created_at AS occurred_at,
    'login'::text AS category,
    COALESCE((a.payload ->> 'action'::text), 'auth_event'::text) AS action,
    NULL::uuid AS household_id,
    u.id AS actor_user_id,
    'Authentication'::text AS subject,
    jsonb_build_object('source', 'Auth service', 'provider', (a.payload ->> 'provider'::text)) AS details
   FROM (auth.audit_log_entries a
     LEFT JOIN auth.users u ON (((u.id)::text = (a.payload ->> 'actor_id'::text))))
  WHERE (a.created_at IS NOT NULL)
UNION ALL
 SELECT ('admin-invitation:'::text || a.id) AS event_key,
    a.created_at AS occurred_at,
    'administrators'::text AS category,
    a.action,
    NULL::uuid AS household_id,
    a.actor_user_id,
    a.email AS subject,
    a.details
   FROM public.admin_invitation_audit a
UNION ALL
 SELECT ('access:'::text || (a.id)::text) AS event_key,
    a.created_at AS occurred_at,
    'administrators'::text AS category,
    a.action,
    NULL::uuid AS household_id,
    a.actor_id AS actor_user_id,
    COALESCE(( SELECT admins.name
           FROM public.admins
          WHERE (admins.user_id = a.subject_id)), 'Former administrator'::text) AS subject,
    a.details
   FROM app_private.admin_access_audit a;


--
-- Name: invitation_code_registry; Type: TABLE; Schema: app_private; Owner: -
--

CREATE TABLE app_private.invitation_code_registry (
    code text NOT NULL,
    household_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: pending_admin_permissions; Type: TABLE; Schema: app_private; Owner: -
--

CREATE TABLE app_private.pending_admin_permissions (
    invitation_id uuid NOT NULL,
    permissions jsonb NOT NULL,
    CONSTRAINT pending_admin_permissions_permissions_check CHECK (app_private.valid_permissions(permissions))
);


--
-- Name: admin_invitations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.admin_invitations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    email text NOT NULL,
    name text NOT NULL,
    invited_by uuid NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    delivery_state text DEFAULT 'sending'::text NOT NULL,
    attempt_id uuid DEFAULT gen_random_uuid() NOT NULL,
    attempts integer DEFAULT 1 NOT NULL,
    last_attempt_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    sent_at timestamp with time zone,
    expires_at timestamp with time zone DEFAULT (clock_timestamp() + '7 days'::interval) NOT NULL,
    accepted_by uuid,
    accepted_at timestamp with time zone,
    last_error_code text,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT admin_invitations_delivery_state_check CHECK ((delivery_state = ANY (ARRAY['sending'::text, 'sent'::text, 'failed'::text]))),
    CONSTRAINT admin_invitations_email_check CHECK (((email = lower(btrim(email))) AND ((length(email) >= 3) AND (length(email) <= 254)))),
    CONSTRAINT admin_invitations_name_check CHECK (((length(name) >= 1) AND (length(name) <= 120))),
    CONSTRAINT admin_invitations_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'accepted'::text, 'cancelled'::text])))
);


--
-- Name: admin_session_audit_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.admin_session_audit ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.admin_session_audit_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: backup_restore_audit; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.backup_restore_audit (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    actor_user_id uuid NOT NULL,
    checksum text NOT NULL,
    source_created_at timestamp with time zone,
    restored_counts jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


--
-- Name: guest_session_overrides; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.guest_session_overrides (
    guest_id uuid NOT NULL,
    session_id uuid NOT NULL,
    is_invited boolean NOT NULL
);


--
-- Name: household_session_defaults; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.household_session_defaults (
    household_id uuid NOT NULL,
    session_id uuid NOT NULL,
    is_invited boolean DEFAULT true NOT NULL
);


--
-- Name: effective_session_invitations; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.effective_session_invitations WITH (security_invoker='true') AS
 SELECT g.id AS guest_id,
    g.household_id,
    s.id AS session_id,
    s.requires_rsvp
   FROM ((((public.guests g
     JOIN public.households h ON ((h.id = g.household_id)))
     CROSS JOIN public.event_sessions s)
     LEFT JOIN public.household_session_defaults d ON (((d.household_id = g.household_id) AND (d.session_id = s.id))))
     LEFT JOIN public.guest_session_overrides o ON (((o.guest_id = g.id) AND (o.session_id = s.id))))
  WHERE ((g.archived_at IS NULL) AND (h.archived_at IS NULL) AND s.is_active AND COALESCE(o.is_invited, d.is_invited, false));


--
-- Name: event_configuration_audit_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.event_configuration_audit ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.event_configuration_audit_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: event_locations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_locations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    address text,
    map_url text,
    notes text,
    sort_order integer DEFAULT 0 NOT NULL,
    timezone text DEFAULT 'UTC'::text NOT NULL,
    country_code text,
    archived_at timestamp with time zone,
    welcome_en text,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    CONSTRAINT event_locations_country_code_check CHECK ((country_code ~ '^[A-Z]{2}$'::text)),
    CONSTRAINT event_locations_welcome_en_check CHECK ((length(welcome_en) <= 4000))
);


--
-- Name: event_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_settings (
    id integer DEFAULT 1 NOT NULL,
    event_name text NOT NULL,
    event_type text DEFAULT 'other'::text NOT NULL,
    default_language text NOT NULL,
    timezone text DEFAULT 'Atlantic/Faroe'::text NOT NULL,
    website_url text,
    rsvp_deadline timestamp with time zone,
    is_published boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    event_date date,
    fallback_language text DEFAULT 'en'::text NOT NULL,
    introduction text DEFAULT ''::text NOT NULL,
    invitation_message text DEFAULT ''::text NOT NULL,
    planning_config jsonb DEFAULT '{"groups": [{"id": "general", "names": {"de": "Allgemein", "en": "General", "fo": "Alment"}}], "labels": {"guests": {}, "households": {}}}'::jsonb NOT NULL,
    food_stage text DEFAULT 'interest'::text NOT NULL,
    food_enabled boolean DEFAULT true NOT NULL,
    other_enabled boolean DEFAULT true NOT NULL,
    food_introduction jsonb DEFAULT '{}'::jsonb NOT NULL,
    guest_title_visibility jsonb DEFAULT '{}'::jsonb NOT NULL,
    show_repeated_surname boolean DEFAULT true NOT NULL,
    guest_interface_modes jsonb DEFAULT '{}'::jsonb NOT NULL,
    invitation_picture_album jsonb DEFAULT '[]'::jsonb NOT NULL,
    guest_background jsonb,
    guest_theme_toggle boolean DEFAULT true NOT NULL,
    guest_theme_default text DEFAULT 'dark'::text NOT NULL,
    guest_design jsonb,
    notification_preferences jsonb,
    event_time time,
    organizer_name text,
    organizer_email text,
    organizer_phone text,
    food_deadline timestamptz,
    CONSTRAINT event_placeholder_details_check CHECK (length(coalesce(organizer_name,''))<=200 AND length(coalesce(organizer_email,''))<=320 AND length(coalesce(organizer_phone,''))<=80 AND (organizer_email IS NULL OR organizer_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$')),
    CONSTRAINT event_planning_configuration_check CHECK (app_private.valid_planning_configuration(planning_config)),
    CONSTRAINT event_settings_food_introduction_check CHECK ((jsonb_typeof(food_introduction) = 'object'::text)),
    CONSTRAINT event_settings_food_stage_check CHECK ((food_stage = ANY (ARRAY['interest'::text, 'selection'::text]))),
    CONSTRAINT event_settings_guest_background_check CHECK (((guest_background IS NULL) OR ((jsonb_typeof(guest_background) = 'object'::text) AND (jsonb_typeof((guest_background -> 'image'::text)) = 'string'::text) AND (length((guest_background ->> 'image'::text)) <= 2000000) AND ((guest_background ->> 'image'::text) ~ '^data:image/jpeg;base64,[A-Za-z0-9+/=]+$'::text)))),
    CONSTRAINT event_settings_guest_design_check CHECK (app_private.valid_guest_design(guest_design)),
    CONSTRAINT event_settings_guest_theme_default_check CHECK ((guest_theme_default = ANY (ARRAY['system'::text, 'light'::text, 'dark'::text]))),
    CONSTRAINT event_settings_id_check CHECK ((id = 1)),
    CONSTRAINT event_settings_notification_preferences_check CHECK (app_private.valid_notification_preferences(notification_preferences))
);


--
-- Name: event_translations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_translations (
    event_id integer NOT NULL,
    language_code text NOT NULL,
    introduction text,
    invitation_message text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid,
    CONSTRAINT event_translations_introduction_check CHECK ((length(introduction) <= 12000)),
    CONSTRAINT event_translations_invitation_message_check CHECK ((length(invitation_message) <= 12000)),
    CONSTRAINT event_translations_language_code_check CHECK ((language_code <> 'en'::text))
);


--
-- Name: food_categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.food_categories (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    parent_id uuid,
    CONSTRAINT food_category_no_self_parent CHECK ((parent_id IS DISTINCT FROM id))
);


--
-- Name: food_category_translations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.food_category_translations (
    food_category_id uuid NOT NULL,
    language_code text NOT NULL,
    name text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid,
    CONSTRAINT food_category_translations_language_code_check CHECK ((language_code <> 'en'::text)),
    CONSTRAINT food_category_translations_name_check CHECK ((length(name) <= 12000))
);


--
-- Name: food_item_translations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.food_item_translations (
    food_item_id uuid NOT NULL,
    language_code text NOT NULL,
    name text,
    user_comment text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid,
    CONSTRAINT food_item_translations_language_code_check CHECK ((language_code <> 'en'::text)),
    CONSTRAINT food_item_translations_name_check CHECK ((length(name) <= 12000)),
    CONSTRAINT food_item_translations_user_comment_check CHECK ((length(user_comment) <= 12000))
);


--
-- Name: food_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.food_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    category text,
    name_en text NOT NULL,
    description_en text,
    quantity_needed integer DEFAULT 1 NOT NULL,
    active boolean DEFAULT true NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    admin_comment text,
    recipe_text text,
    quantity_type text DEFAULT 'Piece(s)'::text NOT NULL,
    venue_ids uuid[],
    food_group_id uuid,
    archived_at timestamp with time zone,
    CONSTRAINT food_items_admin_comment_check CHECK ((length(admin_comment) <= 4000)),
    CONSTRAINT food_items_quantity_needed_check CHECK ((quantity_needed >= 0)),
    CONSTRAINT food_items_quantity_type_check CHECK (((quantity_type = btrim(quantity_type)) AND ((length(quantity_type) >= 1) AND (length(quantity_type) <= 60)))),
    CONSTRAINT food_items_recipe_text_check CHECK ((length(recipe_text) <= 12000)),
    CONSTRAINT food_items_source_name_nonempty CHECK ((btrim(name_en) <> ''::text))
);


--
-- Name: food_type_translations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.food_type_translations (
    food_type_name text NOT NULL,
    language_code text NOT NULL,
    name text,
    plural_name text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid,
    CONSTRAINT food_type_translations_language_code_check CHECK ((language_code <> 'en'::text)),
    CONSTRAINT food_type_translations_name_check CHECK ((length(name) <= 12000)),
    CONSTRAINT food_type_translations_plural_name_check CHECK ((length(plural_name) <= 12000))
);


--
-- Name: session_translations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.session_translations (
    session_id uuid NOT NULL,
    language_code text NOT NULL,
    name text,
    description text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid,
    CONSTRAINT session_translations_description_check CHECK ((length(description) <= 12000)),
    CONSTRAINT session_translations_language_code_check CHECK ((language_code <> 'en'::text)),
    CONSTRAINT session_translations_name_check CHECK ((length(name) <= 12000))
);


--
-- Name: translation_overrides; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.translation_overrides (
    translation_key text NOT NULL,
    category text NOT NULL,
    source_text text NOT NULL,
    language_code text NOT NULL,
    value text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid,
    CONSTRAINT translation_overrides_category_check CHECK ((category = ANY (ARRAY['interface'::text, 'food'::text, 'types'::text]))),
    CONSTRAINT translation_overrides_source_text_check CHECK ((length(source_text) <= 800)),
    CONSTRAINT translation_overrides_translation_key_check CHECK ((length(translation_key) <= 800)),
    CONSTRAINT translation_overrides_value_check CHECK ((length(value) <= 12000))
);


--
-- Name: venue_translations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.venue_translations (
    venue_id uuid NOT NULL,
    language_code text NOT NULL,
    name text,
    welcome_message text,
    guest_notes text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid,
    CONSTRAINT venue_translations_guest_notes_check CHECK ((length(guest_notes) <= 12000)),
    CONSTRAINT venue_translations_language_code_check CHECK ((language_code <> 'en'::text)),
    CONSTRAINT venue_translations_name_check CHECK ((length(name) <= 12000)),
    CONSTRAINT venue_translations_welcome_message_check CHECK ((length(welcome_message) <= 12000))
);


--
-- Name: event_content; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.event_content WITH (security_invoker='true') AS
 SELECT ('ui:'::text || translation_overrides.source_text) AS content_key,
    translation_overrides.language_code,
    translation_overrides.value AS content_value
   FROM public.translation_overrides
UNION ALL
 SELECT ('ui:Food type: '::text || food_type_translations.food_type_name) AS content_key,
    food_type_translations.language_code,
    food_type_translations.name AS content_value
   FROM public.food_type_translations
  WHERE (food_type_translations.name IS NOT NULL)
UNION ALL
 SELECT 'welcome'::text AS content_key,
    event_translations.language_code,
    event_translations.introduction AS content_value
   FROM public.event_translations
  WHERE (event_translations.introduction IS NOT NULL)
UNION ALL
 SELECT 'welcome'::text AS content_key,
    'en'::text AS language_code,
    event_settings.introduction AS content_value
   FROM public.event_settings
  WHERE (event_settings.introduction <> ''::text)
UNION ALL
 SELECT 'invite'::text AS content_key,
    event_translations.language_code,
    event_translations.invitation_message AS content_value
   FROM public.event_translations
  WHERE (event_translations.invitation_message IS NOT NULL)
UNION ALL
 SELECT 'invite'::text AS content_key,
    'en'::text AS language_code,
    event_settings.invitation_message AS content_value
   FROM public.event_settings
  WHERE (event_settings.invitation_message <> ''::text)
UNION ALL
 SELECT (('food:'::text || food_item_translations.food_item_id) || ':name'::text) AS content_key,
    food_item_translations.language_code,
    food_item_translations.name AS content_value
   FROM public.food_item_translations
  WHERE (food_item_translations.name IS NOT NULL)
UNION ALL
 SELECT (('food:'::text || food_item_translations.food_item_id) || ':description'::text) AS content_key,
    food_item_translations.language_code,
    food_item_translations.user_comment AS content_value
   FROM public.food_item_translations
  WHERE (food_item_translations.user_comment IS NOT NULL)
UNION ALL
 SELECT (('food-category:'::text || food_category_translations.food_category_id) || ':name'::text) AS content_key,
    food_category_translations.language_code,
    food_category_translations.name AS content_value
   FROM public.food_category_translations
  WHERE (food_category_translations.name IS NOT NULL)
UNION ALL
 SELECT (('venue:'::text || venue_translations.venue_id) || ':name'::text) AS content_key,
    venue_translations.language_code,
    venue_translations.name AS content_value
   FROM public.venue_translations
  WHERE (venue_translations.name IS NOT NULL)
UNION ALL
 SELECT (('venue:'::text || venue_translations.venue_id) || ':welcome'::text) AS content_key,
    venue_translations.language_code,
    venue_translations.welcome_message AS content_value
   FROM public.venue_translations
  WHERE (venue_translations.welcome_message IS NOT NULL)
UNION ALL
 SELECT (('venue:'::text || venue_translations.venue_id) || ':notes'::text) AS content_key,
    venue_translations.language_code,
    venue_translations.guest_notes AS content_value
   FROM public.venue_translations
  WHERE (venue_translations.guest_notes IS NOT NULL)
UNION ALL
 SELECT (('session:'::text || session_translations.session_id) || ':name'::text) AS content_key,
    session_translations.language_code,
    session_translations.name AS content_value
   FROM public.session_translations
  WHERE (session_translations.name IS NOT NULL)
UNION ALL
 SELECT (('session:'::text || session_translations.session_id) || ':description'::text) AS content_key,
    session_translations.language_code,
    session_translations.description AS content_value
   FROM public.session_translations
  WHERE (session_translations.description IS NOT NULL)
UNION ALL
 SELECT (('food:'::text || food_items.id) || ':name'::text) AS content_key,
    'en'::text AS language_code,
    food_items.name_en AS content_value
   FROM public.food_items
  WHERE (food_items.name_en IS NOT NULL)
UNION ALL
 SELECT (('food:'::text || food_items.id) || ':description'::text) AS content_key,
    'en'::text AS language_code,
    food_items.description_en AS content_value
   FROM public.food_items
  WHERE (food_items.description_en IS NOT NULL)
UNION ALL
 SELECT (('food-category:'::text || food_categories.id) || ':name'::text) AS content_key,
    'en'::text AS language_code,
    food_categories.name AS content_value
   FROM public.food_categories
UNION ALL
 SELECT (('venue:'::text || event_locations.id) || ':name'::text) AS content_key,
    'en'::text AS language_code,
    event_locations.name AS content_value
   FROM public.event_locations
UNION ALL
 SELECT (('venue:'::text || event_locations.id) || ':welcome'::text) AS content_key,
    'en'::text AS language_code,
    event_locations.welcome_en AS content_value
   FROM public.event_locations
  WHERE (event_locations.welcome_en IS NOT NULL)
UNION ALL
 SELECT (('venue:'::text || event_locations.id) || ':notes'::text) AS content_key,
    'en'::text AS language_code,
    event_locations.notes AS content_value
   FROM public.event_locations
  WHERE (event_locations.notes IS NOT NULL)
UNION ALL
 SELECT (('session:'::text || event_sessions.id) || ':name'::text) AS content_key,
    'en'::text AS language_code,
    event_sessions.name AS content_value
   FROM public.event_sessions
UNION ALL
 SELECT (('session:'::text || event_sessions.id) || ':description'::text) AS content_key,
    'en'::text AS language_code,
    event_sessions.description AS content_value
   FROM public.event_sessions;


--
-- Name: event_languages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.event_languages (
    language_code text NOT NULL,
    display_name text NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    CONSTRAINT event_language_code_format CHECK ((language_code ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'::text)),
    CONSTRAINT event_languages_language_code_check CHECK (((length(language_code) >= 2) AND (length(language_code) <= 16)))
);


--
-- Name: food_claims; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.food_claims (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    food_item_id uuid NOT NULL,
    household_id uuid NOT NULL,
    quantity integer DEFAULT 1 NOT NULL,
    notes text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT food_claims_quantity_check CHECK ((quantity > 0))
);


--
-- Name: food_groups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.food_groups (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    translations jsonb DEFAULT '{}'::jsonb NOT NULL,
    category text,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT food_groups_name_check CHECK (((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 120))),
    CONSTRAINT food_groups_translations_check CHECK ((jsonb_typeof(translations) = 'object'::text))
);


--
-- Name: food_item_types; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.food_item_types (
    name text NOT NULL,
    CONSTRAINT food_item_types_name_check CHECK (((name = btrim(name)) AND ((length(name) >= 1) AND (length(name) <= 60))))
);


--
-- Name: guest_gateway_rate_limits; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.guest_gateway_rate_limits (
    key_hash text NOT NULL,
    period_start timestamp with time zone NOT NULL,
    request_count integer DEFAULT 1 NOT NULL,
    CONSTRAINT guest_gateway_rate_limits_request_count_check CHECK ((request_count >= 0))
);


--
-- Name: guest_session_responses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.guest_session_responses (
    guest_id uuid NOT NULL,
    session_id uuid NOT NULL,
    rsvp_status text NOT NULL,
    last_submission_id uuid,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT guest_session_responses_rsvp_status_check CHECK ((rsvp_status = ANY (ARRAY['attending'::text, 'declined'::text])))
);


--
-- Name: household_contacts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.household_contacts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    household_id uuid NOT NULL,
    contact_name text,
    contact_type text NOT NULL,
    contact_value text NOT NULL,
    language_code text,
    is_primary boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    archived_at timestamp with time zone,
    preferred_method text,
    guest_id uuid,
    is_household_primary boolean,
    CONSTRAINT active_household_primary_contact CHECK (((is_household_primary IS NOT TRUE) OR (archived_at IS NULL))),
    CONSTRAINT household_contacts_contact_type_check CHECK ((contact_type = ANY (ARRAY['email'::text, 'phone'::text, 'postal'::text, 'other'::text]))),
    CONSTRAINT household_contacts_contact_value_check CHECK ((length(btrim(contact_value)) > 0)),
    CONSTRAINT household_contacts_preferred_method_check CHECK ((preferred_method = ANY (ARRAY['whatsapp'::text, 'sms'::text, 'email'::text, 'postal'::text, 'manual'::text])))
);


--
-- Name: invitation_access_audit_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.invitation_access_audit ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.invitation_access_audit_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: invitation_deliveries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invitation_deliveries (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    queue_id uuid NOT NULL,
    confirmed_by uuid NOT NULL,
    confirmed_at timestamp with time zone DEFAULT now() NOT NULL,
    recipient_snapshot jsonb NOT NULL,
    message_snapshot jsonb NOT NULL,
    delivery_note text
);


--
-- Name: invitation_delivery_audit_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.invitation_delivery_audit ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.invitation_delivery_audit_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: management_audit_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.management_audit ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.management_audit_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: message_templates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.message_templates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    template_key text NOT NULL,
    language_code text NOT NULL,
    channel text NOT NULL,
    subject text,
    body text NOT NULL,
    message_image jsonb,
    is_active boolean DEFAULT true NOT NULL,
    context_venue_id uuid,
    context_session_id uuid,
    template_name text,
    delivery_channels text[],
    content_options text[],
    short_body text,
    delivery_language_tags text[],
    CONSTRAINT message_templates_channel_check CHECK ((channel = ANY (ARRAY['whatsapp'::text, 'sms'::text, 'email'::text, 'postal'::text, 'manual'::text])))
);


--
-- Name: other_categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.other_categories (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT other_categories_name_check CHECK (((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 120)))
);


--
-- Name: other_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.other_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    item text NOT NULL,
    assigned_to text,
    status text DEFAULT 'open'::text NOT NULL,
    notes text,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    category_id uuid NOT NULL,
    archived_at timestamp with time zone,
    CONSTRAINT other_status CHECK ((status = ANY (ARRAY['open'::text, 'assigned'::text, 'in_progress'::text, 'done'::text])))
);


--
-- Name: relation_groups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.relation_groups (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    planning_group_id text,
    CONSTRAINT relation_groups_planning_group_id_check CHECK ((planning_group_id ~ '^[a-z][a-z0-9_]{0,63}$'::text))
);


--
-- Name: rsvp_household_audit_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.rsvp_household_audit ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.rsvp_household_audit_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: rsvp_response_audit_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.rsvp_response_audit ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.rsvp_response_audit_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: rsvp_submissions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.rsvp_submissions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    household_id uuid NOT NULL,
    submission_number integer NOT NULL,
    request_id uuid NOT NULL,
    submitted_at timestamp with time zone DEFAULT now() NOT NULL,
    submission_snapshot jsonb NOT NULL,
    source text DEFAULT 'guest'::text NOT NULL,
    comment text,
    CONSTRAINT rsvp_submissions_comment_check CHECK (((comment IS NULL) OR (length(comment) <= 2000))),
    CONSTRAINT rsvp_submissions_source_check CHECK ((source = ANY (ARRAY['guest'::text, 'admin'::text]))),
    CONSTRAINT rsvp_submissions_submission_number_check CHECK ((submission_number > 0))
);


--
-- Name: FUNCTION append_guest_order(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.append_guest_order() FROM PUBLIC;


--
-- Name: FUNCTION audit_event_configuration(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.audit_event_configuration() FROM PUBLIC;


--
-- Name: FUNCTION audit_management(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.audit_management() FROM PUBLIC;


--
-- Name: FUNCTION backup_columns(t text); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.backup_columns(t text) FROM PUBLIC;


--
-- Name: FUNCTION backup_payload(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.backup_payload() FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.backup_payload(jsonb),app_private.backup_counts(),app_private.backup_template_tables(jsonb,text[]),
 app_private.backup_snapshot_images(jsonb,jsonb),app_private.backup_snapshot_refs(jsonb,jsonb),app_private.backup_draft_text(text,text,text)
 FROM PUBLIC,anon,authenticated,service_role;


--
-- Name: FUNCTION backup_selected_tables(selection jsonb); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.backup_selected_tables(selection jsonb) FROM PUBLIC;


--
-- Name: FUNCTION backup_selection(mode text, sections text[], include_logs boolean); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.backup_selection(mode text, sections text[], include_logs boolean) FROM PUBLIC;


--
-- Name: FUNCTION backup_tables(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.backup_tables() FROM PUBLIC;


--
-- Name: FUNCTION check_primary_guest(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.check_primary_guest() FROM PUBLIC;


--
-- Name: FUNCTION clear_archived_household_primary_contact(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.clear_archived_household_primary_contact() FROM PUBLIC;


--
-- Name: FUNCTION clear_archived_household_primary_guests(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.clear_archived_household_primary_guests() FROM PUBLIC;


--
-- Name: FUNCTION clear_ineligible_primary_guest(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.clear_ineligible_primary_guest() FROM PUBLIC;


--
-- Name: FUNCTION food_venue_eligible(p_household uuid, p_venues uuid[]); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.food_venue_eligible(p_household uuid, p_venues uuid[]) FROM PUBLIC;


--
-- Name: FUNCTION guard_empty_invitation_code(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.guard_empty_invitation_code() FROM PUBLIC;


--
-- Name: FUNCTION guard_food_capacity(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.guard_food_capacity() FROM PUBLIC;


--
-- Name: FUNCTION guard_food_category_tree(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.guard_food_category_tree() FROM PUBLIC;


--
-- Name: FUNCTION guard_food_group_change(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.guard_food_group_change() FROM PUBLIC;


--
-- Name: FUNCTION guard_guest_customization(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.guard_guest_customization() FROM PUBLIC;


--
-- Name: FUNCTION guard_household_planning_group(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.guard_household_planning_group() FROM PUBLIC;


--
-- Name: FUNCTION guard_item_archive_column(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.guard_item_archive_column() FROM PUBLIC;


--
-- Name: FUNCTION guard_language_preferences(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.guard_language_preferences() FROM PUBLIC;


--
-- Name: FUNCTION guard_language_removal(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.guard_language_removal() FROM PUBLIC;


--
-- Name: FUNCTION guard_management_parent(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.guard_management_parent() FROM PUBLIC;


--
-- Name: FUNCTION guard_notification_preferences(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.guard_notification_preferences() FROM PUBLIC;


--
-- Name: FUNCTION guard_planning_group_removal(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.guard_planning_group_removal() FROM PUBLIC;


--
-- Name: FUNCTION guard_profile_language(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.guard_profile_language() FROM PUBLIC;


--
-- Name: FUNCTION guard_relation_group_scope(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.guard_relation_group_scope() FROM PUBLIC;


--
-- Name: FUNCTION guest_event(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.guest_event() FROM PUBLIC;


--
-- Name: FUNCTION guest_event_for_household(p_household uuid); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.guest_event_for_household(p_household uuid) FROM PUBLIC;


--
-- Name: FUNCTION guest_food(v_household uuid, p_sample boolean); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.guest_food(v_household uuid, p_sample boolean) FROM PUBLIC;


--
-- Name: FUNCTION guest_food_base(v_household uuid, p_sample boolean); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.guest_food_base(v_household uuid, p_sample boolean) FROM PUBLIC;


--
-- Name: TABLE households; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.households TO authenticated;


--
-- Name: FUNCTION guest_invitation(h public.households); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.guest_invitation(h public.households) FROM PUBLIC;


--
-- Name: FUNCTION issue_codes_on_publication(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.issue_codes_on_publication() FROM PUBLIC;


--
-- Name: FUNCTION item_dependencies(p_entity text, p_id uuid); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.item_dependencies(p_entity text, p_id uuid) FROM PUBLIC;


--
-- Name: FUNCTION lock_food_category_tree(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.lock_food_category_tree() FROM PUBLIC;


--
-- Name: FUNCTION lock_publication(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.lock_publication() FROM PUBLIC;


--
-- Name: FUNCTION permission_preset(p text); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.permission_preset(p text) FROM PUBLIC;


--
-- Name: FUNCTION project_backup(b jsonb, mode text, sections text[], include_logs boolean); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.project_backup(b jsonb, mode text, sections text[], include_logs boolean) FROM PUBLIC;


--
-- Name: FUNCTION require_admin_operation(op text); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.require_admin_operation(op text) FROM PUBLIC;


--
-- Name: FUNCTION require_food_selection_stage(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.require_food_selection_stage() FROM PUBLIC;


--
-- Name: FUNCTION require_live_session(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.require_live_session() FROM PUBLIC;


--
-- Name: FUNCTION require_permission(p_section text, p_level text); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.require_permission(p_section text, p_level text) FROM PUBLIC;


--
-- Name: FUNCTION reset_invitation_access(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.reset_invitation_access() FROM PUBLIC;


--
-- Name: FUNCTION restore_backup(b jsonb); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.restore_backup(b jsonb) FROM PUBLIC;


--
-- Name: FUNCTION save_food_selection(p_household_id uuid, p_food_item_id uuid, p_quantity integer, p_notes text, p_expected_quantity integer); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.save_food_selection(p_household_id uuid, p_food_item_id uuid, p_quantity integer, p_notes text, p_expected_quantity integer) FROM PUBLIC;


--
-- Name: FUNCTION save_food_selection_base(p_household_id uuid, p_food_item_id uuid, p_quantity integer, p_notes text, p_expected_quantity integer); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.save_food_selection_base(p_household_id uuid, p_food_item_id uuid, p_quantity integer, p_notes text, p_expected_quantity integer) FROM PUBLIC;


--
-- Name: FUNCTION seal_backup(payload jsonb); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.seal_backup(payload jsonb) FROM PUBLIC;


--
-- Name: FUNCTION select_backup(b jsonb, mode text, sections text[], include_logs boolean); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.select_backup(b jsonb, mode text, sections text[], include_logs boolean) FROM PUBLIC;


--
-- Name: FUNCTION session_is_live(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.session_is_live() FROM PUBLIC;


--
-- Name: FUNCTION store_translation(p_key text, p_language text, p_value text); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.store_translation(p_key text, p_language text, p_value text) FROM PUBLIC;


--
-- Name: FUNCTION sync_archived_invitation_code(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.sync_archived_invitation_code() FROM PUBLIC;


--
-- Name: FUNCTION sync_guest_invitation_codes(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.sync_guest_invitation_codes() FROM PUBLIC;


--
-- Name: FUNCTION sync_invitation_code(p_household_id uuid); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.sync_invitation_code(p_household_id uuid) FROM PUBLIC;


--
-- Name: FUNCTION translation_keys(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.translation_keys() FROM PUBLIC;


--
-- Name: FUNCTION valid_guest_design(design jsonb); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.valid_guest_design(design jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION app_private.valid_guest_design(design jsonb) TO authenticated;


--
-- Name: FUNCTION valid_notification_preferences(p jsonb); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.valid_notification_preferences(p jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION app_private.valid_notification_preferences(p jsonb) TO authenticated;


--
-- Name: FUNCTION valid_permissions(p jsonb); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.valid_permissions(p jsonb) FROM PUBLIC;


--
-- Name: FUNCTION valid_primary_contact_delivery(p_type text, p_method text, p_value text); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.valid_primary_contact_delivery(p_type text, p_method text, p_value text) FROM PUBLIC;


--
-- Name: FUNCTION validate_backup(b jsonb); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.validate_backup(b jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_private.validate_backup(jsonb,boolean),app_private.validate_backup_snapshots(jsonb,boolean) FROM PUBLIC,anon,authenticated,service_role;


--
-- Name: FUNCTION validate_backup_selection(payload jsonb); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.validate_backup_selection(payload jsonb) FROM PUBLIC;


--
-- Name: FUNCTION validate_food_category_tree(p_categories jsonb); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.validate_food_category_tree(p_categories jsonb) FROM PUBLIC;


--
-- Name: FUNCTION validate_food_item_settings(); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.validate_food_item_settings() FROM PUBLIC;


--
-- Name: FUNCTION validate_private_jpeg(background jsonb); Type: ACL; Schema: app_private; Owner: -
--

REVOKE ALL ON FUNCTION app_private.validate_private_jpeg(background jsonb) FROM PUBLIC;


--
-- Name: FUNCTION add_household_guest(p_code text, p_guest_id uuid, p_first_name text, p_last_name text, p_is_child boolean); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.add_household_guest(p_code text, p_guest_id uuid, p_first_name text, p_last_name text, p_is_child boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.add_household_guest(p_code text, p_guest_id uuid, p_first_name text, p_last_name text, p_is_child boolean) TO service_role;


--
-- Name: FUNCTION admin_accept_invitation(p_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_accept_invitation(p_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_accept_invitation(p_id uuid) TO authenticated;


--
-- Name: FUNCTION admin_add_existing_user(p_email text, p_name text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_add_existing_user(p_email text, p_name text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_add_existing_user(p_email text, p_name text) TO authenticated;


--
-- Name: FUNCTION admin_add_venue_food(p_venue_id uuid, p_food_item_ids uuid[]); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_add_venue_food(p_venue_id uuid, p_food_item_ids uuid[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_add_venue_food(p_venue_id uuid, p_food_item_ids uuid[]) TO authenticated;


--
-- Name: FUNCTION admin_authorize_device_send(p_queue_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_authorize_device_send(p_queue_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_authorize_device_send(p_queue_id uuid) TO authenticated;


--
-- Name: FUNCTION admin_authorize_late_rsvp(p_household_id uuid, p_until timestamp with time zone, p_reason text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_authorize_late_rsvp(p_household_id uuid, p_until timestamp with time zone, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_authorize_late_rsvp(p_household_id uuid, p_until timestamp with time zone, p_reason text) TO authenticated;


--
-- Name: FUNCTION admin_cancel_invitation(p_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_cancel_invitation(p_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_cancel_invitation(p_id uuid) TO authenticated;


--
-- Name: FUNCTION admin_confirm_invitation_sent(p_queue_id uuid, p_note text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_confirm_invitation_sent(p_queue_id uuid, p_note text) FROM PUBLIC;


--
-- Name: FUNCTION admin_correct_rsvp(p_guest_id uuid, p_session_id uuid, p_status text, p_reason text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_correct_rsvp(p_guest_id uuid, p_session_id uuid, p_status text, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_correct_rsvp(p_guest_id uuid, p_session_id uuid, p_status text, p_reason text) TO authenticated;


--
-- Name: FUNCTION admin_create_guest(p_household_id uuid, p_values jsonb); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_create_guest(p_household_id uuid, p_values jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_create_guest(p_household_id uuid, p_values jsonb) TO authenticated;


--
-- Name: FUNCTION admin_delete_archived_record(p_entity text, p_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_delete_archived_record(p_entity text, p_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_delete_archived_record(p_entity text, p_id uuid) TO authenticated;


--
-- Name: FUNCTION admin_delete_food_category(p_category_id uuid, p_expected_name text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_delete_food_category(p_category_id uuid, p_expected_name text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_delete_food_category(p_category_id uuid, p_expected_name text) TO authenticated;


--
-- Name: FUNCTION admin_delete_food_group(p_id uuid, p_expected_updated timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_delete_food_group(p_id uuid, p_expected_updated timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_delete_food_group(p_id uuid, p_expected_updated timestamp with time zone) TO authenticated;


--
-- Name: FUNCTION admin_delete_other_category(p_category_id uuid, p_expected_updated_at timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_delete_other_category(p_category_id uuid, p_expected_updated_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_delete_other_category(p_category_id uuid, p_expected_updated_at timestamp with time zone) TO authenticated;


--
-- Name: FUNCTION admin_edit_session_households(p_session_id uuid, p_add uuid[], p_remove uuid[]); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_edit_session_households(p_session_id uuid, p_add uuid[], p_remove uuid[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_edit_session_households(p_session_id uuid, p_add uuid[], p_remove uuid[]) TO authenticated;


--
-- Name: FUNCTION admin_edit_venue_food(p_venue_id uuid, p_add uuid[], p_remove uuid[]); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_edit_venue_food(p_venue_id uuid, p_add uuid[], p_remove uuid[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_edit_venue_food(p_venue_id uuid, p_add uuid[], p_remove uuid[]) TO authenticated;


--
-- Name: FUNCTION admin_export_backup(p_mode text, p_sections text[], p_include_logs boolean); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_export_backup(p_mode text, p_sections text[], p_include_logs boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_export_backup(p_mode text, p_sections text[], p_include_logs boolean) TO authenticated;


--
-- Name: FUNCTION admin_finish_invitation(p_id uuid, p_attempt_id uuid, p_sent boolean, p_error_code text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_finish_invitation(p_id uuid, p_attempt_id uuid, p_sent boolean, p_error_code text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_finish_invitation(p_id uuid, p_attempt_id uuid, p_sent boolean, p_error_code text) TO service_role;


--
-- Name: FUNCTION admin_get_access(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_get_access() FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_get_access() TO authenticated;


--
-- Name: FUNCTION admin_guest_preview(p_household_id uuid, p_sample boolean); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_guest_preview(p_household_id uuid, p_sample boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_guest_preview(p_household_id uuid, p_sample boolean) TO authenticated;


--
-- Name: FUNCTION admin_has_permission(p_section text, p_level text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_has_permission(p_section text, p_level text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_has_permission(p_section text, p_level text) TO authenticated;


--
-- Name: FUNCTION admin_item_lifecycle(p_entity text, p_id uuid, p_action text, p_expected_updated_at timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_item_lifecycle(p_entity text, p_id uuid, p_action text, p_expected_updated_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_item_lifecycle(p_entity text, p_id uuid, p_action text, p_expected_updated_at timestamp with time zone) TO authenticated;


--
-- Name: FUNCTION admin_list_invitations(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_list_invitations() FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_list_invitations() TO authenticated;


--
-- Name: FUNCTION admin_list_members(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_list_members() FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_list_members() TO authenticated;


--
-- Name: FUNCTION admin_list_sessions(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_list_sessions() FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_list_sessions() TO authenticated;


--
-- Name: FUNCTION admin_load_data(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_load_data() FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_load_data() TO authenticated;
REVOKE ALL ON FUNCTION public.admin_load_data(boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_load_data(boolean) TO authenticated;


--
-- Name: FUNCTION admin_lookup_verified_user(p_email text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_lookup_verified_user(p_email text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_lookup_verified_user(p_email text) TO authenticated;


--
-- Name: FUNCTION admin_manage_relation_group(p_action text, p_id uuid, p_name text, p_planning_group_id text, p_direction integer, p_expected jsonb); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_manage_relation_group(p_action text, p_id uuid, p_name text, p_planning_group_id text, p_direction integer, p_expected jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_manage_relation_group(p_action text, p_id uuid, p_name text, p_planning_group_id text, p_direction integer, p_expected jsonb) TO authenticated;


--
-- Name: FUNCTION admin_move_food_category(p_category_id uuid, p_direction integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_move_food_category(p_category_id uuid, p_direction integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_move_food_category(p_category_id uuid, p_direction integer) TO authenticated;


--
-- Name: FUNCTION admin_move_food_item(p_food_item_id uuid, p_direction integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_move_food_item(p_food_item_id uuid, p_direction integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_move_food_item(p_food_item_id uuid, p_direction integer) TO authenticated;


--
-- Name: FUNCTION admin_move_guest(p_guest_id uuid, p_household_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_move_guest(p_guest_id uuid, p_household_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_move_guest(p_guest_id uuid, p_household_id uuid) TO authenticated;


--
-- Name: FUNCTION admin_move_household(p_household_id uuid, p_direction integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_move_household(p_household_id uuid, p_direction integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_move_household(p_household_id uuid, p_direction integer) TO authenticated;


--
-- Name: FUNCTION admin_move_language(p_code text, p_direction integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_move_language(p_code text, p_direction integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_move_language(p_code text, p_direction integer) TO authenticated;


--
-- Name: FUNCTION admin_move_other_category(p_category_id uuid, p_direction integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_move_other_category(p_category_id uuid, p_direction integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_move_other_category(p_category_id uuid, p_direction integer) TO authenticated;


--
-- Name: FUNCTION admin_move_session(p_session_id uuid, p_direction integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_move_session(p_session_id uuid, p_direction integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_move_session(p_session_id uuid, p_direction integer) TO authenticated;


--
-- Name: FUNCTION admin_move_venue(p_venue_id uuid, p_direction integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_move_venue(p_venue_id uuid, p_direction integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_move_venue(p_venue_id uuid, p_direction integer) TO authenticated;


--
-- Name: FUNCTION admin_my_invitation(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_my_invitation() FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_my_invitation() TO authenticated;


--
-- Name: FUNCTION admin_order_guest(p_guest_id uuid, p_direction integer, p_expected_order uuid[]); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_order_guest(p_guest_id uuid, p_direction integer, p_expected_order uuid[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_order_guest(p_guest_id uuid, p_direction integer, p_expected_order uuid[]) TO authenticated;


--
-- Name: FUNCTION admin_prepare_invitation(p_email text, p_name text, p_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_prepare_invitation(p_email text, p_name text, p_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_prepare_invitation(p_email text, p_name text, p_id uuid) TO authenticated;


--
-- Name: FUNCTION admin_preview_backup(p_backup jsonb, p_mode text, p_sections text[], p_include_logs boolean); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_preview_backup(p_backup jsonb, p_mode text, p_sections text[], p_include_logs boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_preview_backup(p_backup jsonb, p_mode text, p_sections text[], p_include_logs boolean) TO authenticated;


--
-- Name: FUNCTION admin_query_logs(p_search text, p_category text, p_action text, p_from timestamp with time zone, p_to timestamp with time zone, p_before_at timestamp with time zone, p_before_key text, p_limit integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_query_logs(p_search text, p_category text, p_action text, p_from timestamp with time zone, p_to timestamp with time zone, p_before_at timestamp with time zone, p_before_key text, p_limit integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_query_logs(p_search text, p_category text, p_action text, p_from timestamp with time zone, p_to timestamp with time zone, p_before_at timestamp with time zone, p_before_key text, p_limit integer) TO authenticated;


--
-- Name: FUNCTION admin_query_logs_filtered(text, text[], text[], text, timestamp with time zone, timestamp with time zone, timestamp with time zone, text, integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_query_logs_filtered(text, text[], text[], text, timestamp with time zone, timestamp with time zone, timestamp with time zone, text, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_query_logs_filtered(text, text[], text[], text, timestamp with time zone, timestamp with time zone, timestamp with time zone, text, integer) TO authenticated;


--
-- Name: FUNCTION admin_record_delivery_sent(p_queue_id uuid, p_expected_revision integer, p_note text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_record_delivery_sent(p_queue_id uuid, p_expected_revision integer, p_note text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_record_delivery_sent(p_queue_id uuid, p_expected_revision integer, p_note text) TO authenticated;
REVOKE ALL ON FUNCTION public.admin_record_delivery_sent(uuid, integer, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_record_delivery_sent(uuid, integer, text, jsonb) TO authenticated;


--
-- Name: FUNCTION admin_record_session(p_action text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_record_session(p_action text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_record_session(p_action text) TO authenticated;


--
-- Name: FUNCTION admin_record_share_handoff(p_queue_id uuid, p_expected_revision integer, p_handoff_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_record_share_handoff(p_queue_id uuid, p_expected_revision integer, p_handoff_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_record_share_handoff(p_queue_id uuid, p_expected_revision integer, p_handoff_id uuid) TO authenticated;


--
-- Name: FUNCTION admin_remove_member(p_user_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_remove_member(p_user_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_remove_member(p_user_id uuid) TO authenticated;


--
-- Name: FUNCTION admin_rename_food_category(p_category_id uuid, p_name text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_rename_food_category(p_category_id uuid, p_name text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_rename_food_category(p_category_id uuid, p_name text) TO authenticated;


--
-- Name: FUNCTION admin_rename_member(p_user_id uuid, p_name text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_rename_member(p_user_id uuid, p_name text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_rename_member(p_user_id uuid, p_name text) TO authenticated;


--
-- Name: FUNCTION admin_restore_backup(p_backup jsonb, p_confirmation text, p_mode text, p_sections text[], p_include_logs boolean); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_restore_backup(p_backup jsonb, p_confirmation text, p_mode text, p_sections text[], p_include_logs boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_restore_backup(p_backup jsonb, p_confirmation text, p_mode text, p_sections text[], p_include_logs boolean) TO authenticated;


--
-- Name: FUNCTION admin_revoke_other_sessions(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_revoke_other_sessions() FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_revoke_other_sessions() TO authenticated;


--
-- Name: FUNCTION admin_revoke_session(p_session_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_revoke_session(p_session_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_revoke_session(p_session_id uuid) TO authenticated;


--
-- Name: FUNCTION admin_save_access(p_user_id uuid, p_permissions jsonb, p_expected jsonb); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_save_access(p_user_id uuid, p_permissions jsonb, p_expected jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_save_access(p_user_id uuid, p_permissions jsonb, p_expected jsonb) TO authenticated;


--
-- Name: FUNCTION admin_save_contact(p_id uuid, p_household_id uuid, p_values jsonb); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_save_contact(p_id uuid, p_household_id uuid, p_values jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_save_contact(p_id uuid, p_household_id uuid, p_values jsonb) TO authenticated;


--
-- Name: FUNCTION admin_save_delivery(p_id uuid, p_household_id uuid, p_values jsonb, p_expected_revision integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_save_delivery(p_id uuid, p_household_id uuid, p_values jsonb, p_expected_revision integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_save_delivery(p_id uuid, p_household_id uuid, p_values jsonb, p_expected_revision integer) TO authenticated;


--
-- Name: FUNCTION admin_save_features(p_food boolean, p_other boolean, p_stage text, p_introduction jsonb, p_expected jsonb); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_save_features(p_food boolean, p_other boolean, p_stage text, p_introduction jsonb, p_expected jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_save_features(p_food boolean, p_other boolean, p_stage text, p_introduction jsonb, p_expected jsonb) TO authenticated;


--
-- Name: FUNCTION admin_save_food_category(p_category_id uuid, p_name text, p_parent_id uuid, p_expected_name text, p_expected_parent uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_save_food_category(p_category_id uuid, p_name text, p_parent_id uuid, p_expected_name text, p_expected_parent uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_save_food_category(p_category_id uuid, p_name text, p_parent_id uuid, p_expected_name text, p_expected_parent uuid) TO authenticated;


--
-- Name: FUNCTION admin_save_food_group(p_id uuid, p_name text, p_translations jsonb, p_category text, p_item_ids uuid[], p_expected_updated timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_save_food_group(p_id uuid, p_name text, p_translations jsonb, p_category text, p_item_ids uuid[], p_expected_updated timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_save_food_group(p_id uuid, p_name text, p_translations jsonb, p_category text, p_item_ids uuid[], p_expected_updated timestamp with time zone) TO authenticated;


--
-- Name: FUNCTION admin_save_food_translations(p_food_item_id uuid, p_changes jsonb); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_save_food_translations(p_food_item_id uuid, p_changes jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_save_food_translations(p_food_item_id uuid, p_changes jsonb) TO authenticated;


--
-- Name: FUNCTION admin_save_guest_details(p_guest_id uuid, p_household_id uuid, p_values jsonb); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_save_guest_details(p_guest_id uuid, p_household_id uuid, p_values jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_save_guest_details(p_guest_id uuid, p_household_id uuid, p_values jsonb) TO authenticated;


--
-- Name: FUNCTION admin_save_household(p_id uuid, p_values jsonb); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_save_household(p_id uuid, p_values jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_save_household(p_id uuid, p_values jsonb) TO authenticated;


--
-- Name: FUNCTION admin_save_household_with_food(p_id uuid, p_values jsonb, p_food boolean, p_expected_food boolean); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_save_household_with_food(p_id uuid, p_values jsonb, p_food boolean, p_expected_food boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_save_household_with_food(p_id uuid, p_values jsonb, p_food boolean, p_expected_food boolean) TO authenticated;


--
-- Name: FUNCTION admin_save_invitation_template(p_language text, p_channel text, p_subject text, p_body text, p_image jsonb); Type: ACL; Schema: public; Owner: -
--


--
-- Name: FUNCTION admin_save_language(p_code text, p_name text, p_enabled boolean, p_order integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_save_language(p_code text, p_name text, p_enabled boolean, p_order integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_save_language(p_code text, p_name text, p_enabled boolean, p_order integer) TO authenticated;


--
-- Name: FUNCTION admin_save_other(p_id uuid, p_values jsonb, p_expected_updated_at timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_save_other(p_id uuid, p_values jsonb, p_expected_updated_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_save_other(p_id uuid, p_values jsonb, p_expected_updated_at timestamp with time zone) TO authenticated;


--
-- Name: FUNCTION admin_save_other_category(p_id uuid, p_name text, p_expected_updated_at timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_save_other_category(p_id uuid, p_name text, p_expected_updated_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_save_other_category(p_id uuid, p_name text, p_expected_updated_at timestamp with time zone) TO authenticated;


--
-- Name: FUNCTION admin_save_planning_configuration(p_config jsonb, p_expected_config jsonb, p_preset text, p_expected_preset text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_save_planning_configuration(p_config jsonb, p_expected_config jsonb, p_preset text, p_expected_preset text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_save_planning_configuration(p_config jsonb, p_expected_config jsonb, p_preset text, p_expected_preset text) TO authenticated;


--
-- Name: FUNCTION admin_save_session(p_id uuid, p_values jsonb); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_save_session(p_id uuid, p_values jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_save_session(p_id uuid, p_values jsonb) TO authenticated;


--
-- Name: FUNCTION admin_save_session_assignments(p_household_id uuid, p_assignments jsonb); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_save_session_assignments(p_household_id uuid, p_assignments jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_save_session_assignments(p_household_id uuid, p_assignments jsonb) TO authenticated;


--
-- Name: FUNCTION admin_save_translation(p_key text, p_language text, p_value text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_save_translation(p_key text, p_language text, p_value text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_save_translation(p_key text, p_language text, p_value text) TO authenticated;


--
-- Name: FUNCTION admin_save_translations(p_changes jsonb); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_save_translations(p_changes jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_save_translations(p_changes jsonb) TO authenticated;


--
-- Name: FUNCTION admin_save_venue(p_id uuid, p_values jsonb); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_save_venue(p_id uuid, p_values jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_save_venue(p_id uuid, p_values jsonb) TO authenticated;


--
-- Name: FUNCTION admin_save_venue_with_translations(p_id uuid, p_values jsonb, p_translations jsonb); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_save_venue_with_translations(p_id uuid, p_values jsonb, p_translations jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_save_venue_with_translations(p_id uuid, p_values jsonb, p_translations jsonb) TO authenticated;


--
-- Name: FUNCTION admin_session_invitation_locks(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_session_invitation_locks() FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_session_invitation_locks() TO authenticated;


--
-- Name: FUNCTION admin_set_archived(p_entity text, p_id uuid, p_archived boolean); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_set_archived(p_entity text, p_id uuid, p_archived boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_set_archived(p_entity text, p_id uuid, p_archived boolean) TO authenticated;


--
-- Name: FUNCTION admin_set_food_access(p_household_id uuid, p_enabled boolean, p_expected boolean, p_reason text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_set_food_access(p_household_id uuid, p_enabled boolean, p_expected boolean, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_set_food_access(p_household_id uuid, p_enabled boolean, p_expected boolean, p_reason text) TO authenticated;


--
-- Name: FUNCTION admin_set_food_category(p_food_item_id uuid, p_category text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_set_food_category(p_food_item_id uuid, p_category text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_set_food_category(p_food_item_id uuid, p_category text) TO authenticated;


--
-- Name: FUNCTION admin_set_food_selection(p_household_id uuid, p_food_item_id uuid, p_quantity integer, p_expected_quantity integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_set_food_selection(p_household_id uuid, p_food_item_id uuid, p_quantity integer, p_expected_quantity integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_set_food_selection(p_household_id uuid, p_food_item_id uuid, p_quantity integer, p_expected_quantity integer) TO authenticated;


--
-- Name: FUNCTION admin_set_food_stage(p_stage text, p_expected_stage text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_set_food_stage(p_stage text, p_expected_stage text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_set_food_stage(p_stage text, p_expected_stage text) TO authenticated;


--
-- Name: FUNCTION admin_set_household_parent(p_household_id uuid, p_parent_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_set_household_parent(p_household_id uuid, p_parent_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_set_household_parent(p_household_id uuid, p_parent_id uuid) TO authenticated;


--
-- Name: FUNCTION admin_set_household_primary_contact(p_household_id uuid, p_contact_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_set_household_primary_contact(p_household_id uuid, p_contact_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_set_household_primary_contact(p_household_id uuid, p_contact_id uuid) TO authenticated;


--
-- Name: FUNCTION admin_set_household_primary_guest(p_household_id uuid, p_guest_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_set_household_primary_guest(p_household_id uuid, p_guest_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_set_household_primary_guest(p_household_id uuid, p_guest_id uuid) TO authenticated;


--
-- Name: FUNCTION admin_set_invitation_access(p_id uuid, p_permissions jsonb); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_set_invitation_access(p_id uuid, p_permissions jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_set_invitation_access(p_id uuid, p_permissions jsonb) TO authenticated;


--
-- Name: FUNCTION admin_set_language_preferences(p_default text, p_fallback text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_set_language_preferences(p_default text, p_fallback text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_set_language_preferences(p_default text, p_fallback text) TO authenticated;


--
-- Name: FUNCTION admin_set_member_state(p_user_id uuid, p_state text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_set_member_state(p_user_id uuid, p_state text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_set_member_state(p_user_id uuid, p_state text) TO authenticated;


--
-- Name: FUNCTION admin_update_guest(p_guest_id uuid, p_first_name text, p_last_name text, p_courtesy_title text, p_relation text, p_language text, p_is_child boolean, p_dietary_requirements text, p_notes text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_update_guest(p_guest_id uuid, p_first_name text, p_last_name text, p_courtesy_title text, p_relation text, p_language text, p_is_child boolean, p_dietary_requirements text, p_notes text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_update_guest(p_guest_id uuid, p_first_name text, p_last_name text, p_courtesy_title text, p_relation text, p_language text, p_is_child boolean, p_dietary_requirements text, p_notes text) TO authenticated;


--
-- Name: FUNCTION admin_update_member(p_user_id uuid, p_name text, p_permissions jsonb, p_expected jsonb); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_update_member(p_user_id uuid, p_name text, p_permissions jsonb, p_expected jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_update_member(p_user_id uuid, p_name text, p_permissions jsonb, p_expected jsonb) TO authenticated;


--
-- Name: FUNCTION confirm_household_food(p_code text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.confirm_household_food(p_code text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.confirm_household_food(p_code text) TO service_role;


--
-- Name: FUNCTION confirm_household_food(p_code text, p_expected_claims jsonb); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.confirm_household_food(p_code text, p_expected_claims jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.confirm_household_food(p_code text, p_expected_claims jsonb) TO service_role;


--
-- Name: FUNCTION get_household_food(p_code text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_household_food(p_code text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_household_food(p_code text) TO service_role;


--
-- Name: FUNCTION get_invitation_logged(p_code text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_invitation_logged(p_code text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_invitation_logged(p_code text) TO service_role;


--
-- Name: FUNCTION get_invitation_v2(p_code text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_invitation_v2(p_code text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_invitation_v2(p_code text) TO service_role;


--
-- Name: FUNCTION get_language_configuration(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_language_configuration() FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_language_configuration() TO anon;
GRANT ALL ON FUNCTION public.get_language_configuration() TO authenticated;


--
-- Name: FUNCTION get_public_event(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_public_event() FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_public_event() TO anon;
GRANT ALL ON FUNCTION public.get_public_event() TO authenticated;


--
-- Name: FUNCTION get_public_event_v2(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_public_event_v2() FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_public_event_v2() TO anon;
GRANT ALL ON FUNCTION public.get_public_event_v2() TO authenticated;


--
-- Name: FUNCTION guard_household_parent(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.guard_household_parent() FROM PUBLIC;


--
-- Name: FUNCTION guest_gateway_allow_request(p_ip_hash text, p_code text, p_action text); Type: ACL; Schema: public; Owner: -
--

REVOKE EXECUTE ON FUNCTION public.guest_gateway_allow_request(text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.guest_gateway_allow_request(text,text,text) TO service_role;


--
-- Name: FUNCTION is_admin(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_admin() TO authenticated;


--
-- Name: FUNCTION prevent_history_mutation(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.prevent_history_mutation() FROM PUBLIC;


--
-- Name: FUNCTION record_invitation_open(p_code text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.record_invitation_open(p_code text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.record_invitation_open(p_code text) TO service_role;


--
-- Name: FUNCTION set_household_food_claim(p_code text, p_food_item_id uuid, p_quantity integer, p_notes text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.set_household_food_claim(p_code text, p_food_item_id uuid, p_quantity integer, p_notes text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.set_household_food_claim(p_code text, p_food_item_id uuid, p_quantity integer, p_notes text) TO service_role;


--
-- Name: FUNCTION set_household_food_group(p_code text, p_group_id uuid, p_quantity integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.set_household_food_group(p_code text, p_group_id uuid, p_quantity integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.set_household_food_group(p_code text, p_group_id uuid, p_quantity integer) TO service_role;


--
-- Name: FUNCTION set_household_food_interest(p_code text, p_interest boolean, p_expected_interest boolean); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.set_household_food_interest(p_code text, p_interest boolean, p_expected_interest boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.set_household_food_interest(p_code text, p_interest boolean, p_expected_interest boolean) TO service_role;


--
-- Name: FUNCTION submit_household_rsvp(p_code text, p_request_id uuid, p_responses jsonb, p_comment text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.submit_household_rsvp(p_code text, p_request_id uuid, p_responses jsonb, p_comment text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.submit_household_rsvp(p_code text, p_request_id uuid, p_responses jsonb, p_comment text) TO service_role;


--
-- Name: TABLE admin_membership_audit; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.admin_membership_audit TO authenticated;


--
-- Name: TABLE event_configuration_audit; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.event_configuration_audit TO authenticated;


--
-- Name: TABLE event_sessions; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.event_sessions TO authenticated;


--
-- Name: TABLE guests; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.guests TO authenticated;


--
-- Name: TABLE invitation_delivery_audit; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.invitation_delivery_audit TO authenticated;


--
-- Name: TABLE invitation_send_queue; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.invitation_send_queue TO authenticated;


--
-- Name: TABLE management_audit; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.management_audit TO authenticated;


--
-- Name: TABLE rsvp_household_audit; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.rsvp_household_audit TO authenticated;


--
-- Name: TABLE rsvp_response_audit; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.rsvp_response_audit TO authenticated;


--
-- Name: TABLE backup_restore_audit; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.backup_restore_audit TO authenticated;


--
-- Name: TABLE guest_session_overrides; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.guest_session_overrides TO authenticated;


--
-- Name: TABLE household_session_defaults; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.household_session_defaults TO authenticated;


--
-- Name: TABLE event_locations; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.event_locations TO authenticated;


--
-- Name: TABLE event_settings; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.event_settings TO authenticated;


--
-- Name: TABLE event_translations; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.event_translations TO authenticated;


--
-- Name: TABLE food_categories; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.food_categories TO authenticated;


--
-- Name: TABLE food_category_translations; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.food_category_translations TO authenticated;


--
-- Name: TABLE food_item_translations; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.food_item_translations TO authenticated;


--
-- Name: TABLE food_items; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.food_items TO authenticated;


--
-- Name: TABLE food_type_translations; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.food_type_translations TO authenticated;


--
-- Name: TABLE session_translations; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.session_translations TO authenticated;


--
-- Name: TABLE translation_overrides; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.translation_overrides TO authenticated;


--
-- Name: TABLE venue_translations; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.venue_translations TO authenticated;


--
-- Name: TABLE event_content; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.event_content TO authenticated;


--
-- Name: TABLE event_languages; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.event_languages TO authenticated;


--
-- Name: TABLE food_claims; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.food_claims TO authenticated;


--
-- Name: TABLE food_groups; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.food_groups TO authenticated;


--
-- Name: TABLE food_item_types; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.food_item_types TO authenticated;


--
-- Name: TABLE guest_session_responses; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.guest_session_responses TO authenticated;


--
-- Name: TABLE household_contacts; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.household_contacts TO authenticated;


--
-- Name: TABLE invitation_deliveries; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.invitation_deliveries TO authenticated;


--
-- Name: TABLE message_templates; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,UPDATE ON TABLE public.message_templates TO authenticated;


--
-- Name: TABLE other_categories; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.other_categories TO authenticated;


--
-- Name: TABLE other_items; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.other_items TO authenticated;


--
-- Name: TABLE relation_groups; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.relation_groups TO authenticated;


--
-- Name: TABLE rsvp_submissions; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.rsvp_submissions TO authenticated;


--
-- PostgreSQL database dump complete
--




-- Safe initial defaults, before audit triggers are installed.
INSERT INTO public.event_languages ("display_name", "enabled", "language_code", "sort_order") VALUES ('English', true, 'en', 1);
INSERT INTO public.event_languages ("display_name", "enabled", "language_code", "sort_order") VALUES ('Føroyskt', true, 'fo', 2);
INSERT INTO public.event_languages ("display_name", "enabled", "language_code", "sort_order") VALUES ('Deutsch', true, 'de', 3);
INSERT INTO public.event_settings ("default_language", "event_date", "event_name", "event_type", "fallback_language", "food_enabled", "food_introduction", "food_stage", "guest_background", "guest_design", "guest_theme_default", "guest_theme_toggle", "id", "introduction", "invitation_message", "is_published", "notification_preferences", "other_enabled", "planning_config", "rsvp_deadline", "timezone", "website_url") VALUES ('en', NULL, 'My event', 'other', 'en', true, '{}', 'interest', NULL, NULL, 'dark', true, 1, '', '', false, NULL, true, '{"groups":[{"id":"general","names":{"de":"Allgemein","en":"General","fo":"Alment"}}],"labels":{"guests":{},"households":{}}}', NULL, 'UTC', NULL);

--
-- PostgreSQL database dump
--



SET LOCAL statement_timeout = 0;
SET LOCAL lock_timeout = 0;
SET LOCAL idle_in_transaction_session_timeout = 0;
SET LOCAL transaction_timeout = 0;
SET LOCAL client_encoding = 'UTF8';
SET LOCAL standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', true);
SET LOCAL check_function_bodies = false;
SET LOCAL xmloption = content;
SET LOCAL client_min_messages = warning;
SET LOCAL row_security = off;

SET LOCAL default_tablespace = '';

--
-- Name: admin_access_audit admin_access_audit_pkey; Type: CONSTRAINT; Schema: app_private; Owner: -
--

ALTER TABLE ONLY app_private.admin_access_audit
    ADD CONSTRAINT admin_access_audit_pkey PRIMARY KEY (id);


--
-- Name: admin_session_revocations admin_session_revocations_pkey; Type: CONSTRAINT; Schema: app_private; Owner: -
--

ALTER TABLE ONLY app_private.admin_session_revocations
    ADD CONSTRAINT admin_session_revocations_pkey PRIMARY KEY (session_id);


--
-- Name: invitation_code_registry invitation_code_registry_pkey; Type: CONSTRAINT; Schema: app_private; Owner: -
--

ALTER TABLE ONLY app_private.invitation_code_registry
    ADD CONSTRAINT invitation_code_registry_pkey PRIMARY KEY (code);


--
-- Name: pending_admin_permissions pending_admin_permissions_pkey; Type: CONSTRAINT; Schema: app_private; Owner: -
--

ALTER TABLE ONLY app_private.pending_admin_permissions
    ADD CONSTRAINT pending_admin_permissions_pkey PRIMARY KEY (invitation_id);


--
-- Name: admin_invitation_audit admin_invitation_audit_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_invitation_audit
    ADD CONSTRAINT admin_invitation_audit_pkey PRIMARY KEY (id);


--
-- Name: admin_invitations admin_invitations_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_invitations
    ADD CONSTRAINT admin_invitations_email_key UNIQUE (email);


--
-- Name: admin_invitations admin_invitations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_invitations
    ADD CONSTRAINT admin_invitations_pkey PRIMARY KEY (id);


--
-- Name: admin_membership_audit admin_membership_audit_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_membership_audit
    ADD CONSTRAINT admin_membership_audit_pkey PRIMARY KEY (id);


--
-- Name: admin_session_audit admin_session_audit_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_session_audit
    ADD CONSTRAINT admin_session_audit_pkey PRIMARY KEY (id);


--
-- Name: admin_session_audit admin_session_audit_session_id_action_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_session_audit
    ADD CONSTRAINT admin_session_audit_session_id_action_key UNIQUE (session_id, action);


--
-- Name: admins admins_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admins
    ADD CONSTRAINT admins_pkey PRIMARY KEY (user_id);


--
-- Name: backup_restore_audit backup_restore_audit_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.backup_restore_audit
    ADD CONSTRAINT backup_restore_audit_pkey PRIMARY KEY (id);


--
-- Name: event_configuration_audit event_configuration_audit_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_configuration_audit
    ADD CONSTRAINT event_configuration_audit_pkey PRIMARY KEY (id);


--
-- Name: event_languages event_languages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_languages
    ADD CONSTRAINT event_languages_pkey PRIMARY KEY (language_code);


--
-- Name: event_locations event_locations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_locations
    ADD CONSTRAINT event_locations_pkey PRIMARY KEY (id);


--
-- Name: event_sessions event_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_sessions
    ADD CONSTRAINT event_sessions_pkey PRIMARY KEY (id);


--
-- Name: event_sessions event_sessions_session_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_sessions
    ADD CONSTRAINT event_sessions_session_key_key UNIQUE (session_key);


--
-- Name: event_settings event_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_settings
    ADD CONSTRAINT event_settings_pkey PRIMARY KEY (id);


--
-- Name: event_translations event_translations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_translations
    ADD CONSTRAINT event_translations_pkey PRIMARY KEY (event_id, language_code);


--
-- Name: food_categories food_categories_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.food_categories
    ADD CONSTRAINT food_categories_name_key UNIQUE (name);


--
-- Name: food_categories food_categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.food_categories
    ADD CONSTRAINT food_categories_pkey PRIMARY KEY (id);


--
-- Name: food_category_translations food_category_translations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.food_category_translations
    ADD CONSTRAINT food_category_translations_pkey PRIMARY KEY (food_category_id, language_code);


--
-- Name: food_claims food_claims_food_item_id_household_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.food_claims
    ADD CONSTRAINT food_claims_food_item_id_household_id_key UNIQUE (food_item_id, household_id);


--
-- Name: food_claims food_claims_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.food_claims
    ADD CONSTRAINT food_claims_pkey PRIMARY KEY (id);


--
-- Name: food_groups food_groups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.food_groups
    ADD CONSTRAINT food_groups_pkey PRIMARY KEY (id);


--
-- Name: food_item_translations food_item_translations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.food_item_translations
    ADD CONSTRAINT food_item_translations_pkey PRIMARY KEY (food_item_id, language_code);


--
-- Name: food_item_types food_item_types_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.food_item_types
    ADD CONSTRAINT food_item_types_pkey PRIMARY KEY (name);


--
-- Name: food_items food_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.food_items
    ADD CONSTRAINT food_items_pkey PRIMARY KEY (id);


--
-- Name: food_type_translations food_type_translations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.food_type_translations
    ADD CONSTRAINT food_type_translations_pkey PRIMARY KEY (food_type_name, language_code);


--
-- Name: guest_gateway_rate_limits guest_gateway_rate_limits_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.guest_gateway_rate_limits
    ADD CONSTRAINT guest_gateway_rate_limits_pkey PRIMARY KEY (key_hash, period_start);


--
-- Name: guest_session_overrides guest_session_overrides_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.guest_session_overrides
    ADD CONSTRAINT guest_session_overrides_pkey PRIMARY KEY (guest_id, session_id);


--
-- Name: guest_session_responses guest_session_responses_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.guest_session_responses
    ADD CONSTRAINT guest_session_responses_pkey PRIMARY KEY (guest_id, session_id);


--
-- Name: guests guests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.guests
    ADD CONSTRAINT guests_pkey PRIMARY KEY (id);


--
-- Name: household_contacts household_contacts_id_household_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.household_contacts
    ADD CONSTRAINT household_contacts_id_household_id_key UNIQUE (id, household_id);


--
-- Name: household_contacts household_contacts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.household_contacts
    ADD CONSTRAINT household_contacts_pkey PRIMARY KEY (id);


--
-- Name: household_session_defaults household_session_defaults_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.household_session_defaults
    ADD CONSTRAINT household_session_defaults_pkey PRIMARY KEY (household_id, session_id);


--
-- Name: households households_invite_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.households
    ADD CONSTRAINT households_invite_code_key UNIQUE (invite_code);


--
-- Name: households households_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.households
    ADD CONSTRAINT households_pkey PRIMARY KEY (id);


--
-- Name: invitation_access_audit invitation_access_audit_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invitation_access_audit
    ADD CONSTRAINT invitation_access_audit_pkey PRIMARY KEY (id);


--
-- Name: invitation_deliveries invitation_deliveries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invitation_deliveries
    ADD CONSTRAINT invitation_deliveries_pkey PRIMARY KEY (id);


--
-- Name: invitation_deliveries invitation_deliveries_queue_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invitation_deliveries
    ADD CONSTRAINT invitation_deliveries_queue_id_key UNIQUE (queue_id);


--
-- Name: invitation_delivery_audit invitation_delivery_audit_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invitation_delivery_audit
    ADD CONSTRAINT invitation_delivery_audit_pkey PRIMARY KEY (id);


--
-- Name: invitation_send_queue invitation_send_queue_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invitation_send_queue
    ADD CONSTRAINT invitation_send_queue_pkey PRIMARY KEY (id);


--
-- Name: management_audit management_audit_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.management_audit
    ADD CONSTRAINT management_audit_pkey PRIMARY KEY (id);


--
-- Name: message_templates message_templates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.message_templates
    ADD CONSTRAINT message_templates_pkey PRIMARY KEY (id);


--
-- Name: message_templates message_templates_template_key_language_code_channel_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.message_templates
    ADD CONSTRAINT message_templates_template_key_language_code_channel_key UNIQUE (template_key, language_code, channel);




--
-- Name: other_categories other_categories_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.other_categories
    ADD CONSTRAINT other_categories_name_key UNIQUE (name);


--
-- Name: other_categories other_categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.other_categories
    ADD CONSTRAINT other_categories_pkey PRIMARY KEY (id);


--
-- Name: relation_groups relation_groups_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.relation_groups
    ADD CONSTRAINT relation_groups_name_key UNIQUE (name);


--
-- Name: relation_groups relation_groups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.relation_groups
    ADD CONSTRAINT relation_groups_pkey PRIMARY KEY (id);


--
-- Name: rsvp_household_audit rsvp_household_audit_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rsvp_household_audit
    ADD CONSTRAINT rsvp_household_audit_pkey PRIMARY KEY (id);


--
-- Name: rsvp_response_audit rsvp_response_audit_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rsvp_response_audit
    ADD CONSTRAINT rsvp_response_audit_pkey PRIMARY KEY (id);


--
-- Name: rsvp_submissions rsvp_submissions_household_id_request_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rsvp_submissions
    ADD CONSTRAINT rsvp_submissions_household_id_request_id_key UNIQUE (household_id, request_id);


--
-- Name: rsvp_submissions rsvp_submissions_household_id_submission_number_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rsvp_submissions
    ADD CONSTRAINT rsvp_submissions_household_id_submission_number_key UNIQUE (household_id, submission_number);


--
-- Name: rsvp_submissions rsvp_submissions_id_household_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rsvp_submissions
    ADD CONSTRAINT rsvp_submissions_id_household_id_key UNIQUE (id, household_id);


--
-- Name: rsvp_submissions rsvp_submissions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rsvp_submissions
    ADD CONSTRAINT rsvp_submissions_pkey PRIMARY KEY (id);


--
-- Name: session_translations session_translations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_translations
    ADD CONSTRAINT session_translations_pkey PRIMARY KEY (session_id, language_code);


--
-- Name: other_items other_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.other_items
    ADD CONSTRAINT other_items_pkey PRIMARY KEY (id);


--
-- Name: translation_overrides translation_overrides_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.translation_overrides
    ADD CONSTRAINT translation_overrides_pkey PRIMARY KEY (translation_key, language_code);


--
-- Name: translation_overrides translation_overrides_source_text_language_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.translation_overrides
    ADD CONSTRAINT translation_overrides_source_text_language_code_key UNIQUE (source_text, language_code);


--
-- Name: venue_translations venue_translations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.venue_translations
    ADD CONSTRAINT venue_translations_pkey PRIMARY KEY (venue_id, language_code);


--
-- Name: admin_access_audit_actor; Type: INDEX; Schema: app_private; Owner: -
--

CREATE INDEX admin_access_audit_actor ON app_private.admin_access_audit USING btree (actor_id, created_at DESC);


--
-- Name: admin_access_audit_subject; Type: INDEX; Schema: app_private; Owner: -
--

CREATE INDEX admin_access_audit_subject ON app_private.admin_access_audit USING btree (subject_id, created_at DESC);


--
-- Name: admin_session_revocations_actor; Type: INDEX; Schema: app_private; Owner: -
--

CREATE INDEX admin_session_revocations_actor ON app_private.admin_session_revocations USING btree (revoked_by);


--
-- Name: admin_session_revocations_user; Type: INDEX; Schema: app_private; Owner: -
--

CREATE INDEX admin_session_revocations_user ON app_private.admin_session_revocations USING btree (user_id);


--
-- Name: admin_invitation_audit_actor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX admin_invitation_audit_actor ON public.admin_invitation_audit USING btree (actor_user_id);


--
-- Name: admin_invitation_audit_invitation; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX admin_invitation_audit_invitation ON public.admin_invitation_audit USING btree (invitation_id);


--
-- Name: admin_invitation_audit_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX admin_invitation_audit_time ON public.admin_invitation_audit USING btree (created_at DESC, id DESC);


--
-- Name: admin_invitations_acceptor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX admin_invitations_acceptor ON public.admin_invitations USING btree (accepted_by);


--
-- Name: admin_invitations_inviter; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX admin_invitations_inviter ON public.admin_invitations USING btree (invited_by);


--
-- Name: admin_membership_log_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX admin_membership_log_time ON public.admin_membership_audit USING btree (created_at DESC, id DESC);


--
-- Name: admin_session_log_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX admin_session_log_time ON public.admin_session_audit USING btree (created_at DESC, id DESC);


--
-- Name: backup_restore_actor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX backup_restore_actor ON public.backup_restore_audit USING btree (actor_user_id);


--
-- Name: event_configuration_audit_log_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_configuration_audit_log_time ON public.event_configuration_audit USING btree (created_at DESC, id DESC);


--
-- Name: event_translations_actor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX event_translations_actor ON public.event_translations USING btree (updated_by);


--
-- Name: food_categories_parent_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX food_categories_parent_order_idx ON public.food_categories USING btree (parent_id, sort_order, id);


--
-- Name: food_category_translations_actor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX food_category_translations_actor ON public.food_category_translations USING btree (updated_by);


--
-- Name: food_claims_household_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX food_claims_household_idx ON public.food_claims USING btree (household_id);


--
-- Name: food_claims_item_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX food_claims_item_idx ON public.food_claims USING btree (food_item_id);


--
-- Name: food_item_translations_actor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX food_item_translations_actor ON public.food_item_translations USING btree (updated_by);


--
-- Name: food_items_group_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX food_items_group_idx ON public.food_items USING btree (food_group_id) WHERE (food_group_id IS NOT NULL);


--
-- Name: food_type_translations_actor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX food_type_translations_actor ON public.food_type_translations USING btree (updated_by);


--
-- Name: guests_household_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX guests_household_idx ON public.guests USING btree (household_id);


--
-- Name: guests_language; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX guests_language ON public.guests USING btree (language);


--
-- Name: household_contact_guest; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX household_contact_guest ON public.household_contacts USING btree (guest_id) WHERE (guest_id IS NOT NULL);


--
-- Name: household_contacts_household_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX household_contacts_household_idx ON public.household_contacts USING btree (household_id);


--
-- Name: household_one_primary_contact; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX household_one_primary_contact ON public.household_contacts USING btree (household_id) WHERE (is_household_primary IS TRUE);


--
-- Name: household_primary_contact_per_type; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX household_primary_contact_per_type ON public.household_contacts USING btree (household_id, contact_type) WHERE is_primary;


--
-- Name: households_language; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX households_language ON public.households USING btree (language);


--
-- Name: households_parent_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX households_parent_idx ON public.households USING btree (parent_id);


--
-- Name: households_primary_guest_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX households_primary_guest_idx ON public.households USING btree (primary_guest_id) WHERE (primary_guest_id IS NOT NULL);


--
-- Name: households_relation_group_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX households_relation_group_idx ON public.households USING btree (relation_group_id);


--
-- Name: invitation_access_log_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX invitation_access_log_time ON public.invitation_access_audit USING btree (created_at DESC, id DESC);


--
-- Name: invitation_access_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX invitation_access_time ON public.invitation_access_audit USING btree (household_id, created_at DESC);


--
-- Name: invitation_delivery_audit_queue_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX invitation_delivery_audit_queue_idx ON public.invitation_delivery_audit USING btree (queue_id, created_at DESC);


--
-- Name: invitation_delivery_log_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX invitation_delivery_log_time ON public.invitation_delivery_audit USING btree (created_at DESC, id DESC);


--
-- Name: invitation_queue_household_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX invitation_queue_household_status_idx ON public.invitation_send_queue USING btree (household_id, status);


--
-- Name: invitation_share_handoff_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX invitation_share_handoff_id_idx ON public.invitation_delivery_audit USING btree (queue_id, ((new_value ->> 'handoff_id'::text))) WHERE (action = 'share_handoff_completed'::text);


--
-- Name: management_audit_household_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX management_audit_household_time ON public.management_audit USING btree (household_id, created_at DESC);


--
-- Name: management_audit_log_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX management_audit_log_time ON public.management_audit USING btree (created_at DESC, id DESC);


--
-- Name: other_items_category; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX other_items_category ON public.other_items USING btree (category_id);




--
-- Name: rsvp_household_audit_household_time_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rsvp_household_audit_household_time_idx ON public.rsvp_household_audit USING btree (household_id, created_at DESC);


--
-- Name: rsvp_household_log_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rsvp_household_log_time ON public.rsvp_household_audit USING btree (created_at DESC, id DESC);


--
-- Name: rsvp_response_audit_household_time_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rsvp_response_audit_household_time_idx ON public.rsvp_response_audit USING btree (household_id, created_at DESC);


--
-- Name: rsvp_response_log_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rsvp_response_log_time ON public.rsvp_response_audit USING btree (created_at DESC, id DESC);


--
-- Name: rsvp_submissions_household_time_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX rsvp_submissions_household_time_idx ON public.rsvp_submissions USING btree (household_id, submitted_at DESC);


--
-- Name: session_translations_actor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX session_translations_actor ON public.session_translations USING btree (updated_by);


--
-- Name: translation_overrides_actor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX translation_overrides_actor ON public.translation_overrides USING btree (updated_by);


--
-- Name: venue_translations_actor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX venue_translations_actor ON public.venue_translations USING btree (updated_by);


--
-- Name: admin_access_audit immutable_admin_access; Type: TRIGGER; Schema: app_private; Owner: -
--

CREATE TRIGGER immutable_admin_access BEFORE DELETE OR UPDATE ON app_private.admin_access_audit FOR EACH ROW EXECUTE FUNCTION public.prevent_history_mutation();


--
-- Name: guests append_guest_order; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER append_guest_order BEFORE INSERT OR UPDATE OF is_child, household_id ON public.guests FOR EACH ROW EXECUTE FUNCTION app_private.append_guest_order();


--
-- Name: event_sessions audit_session; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER audit_session AFTER INSERT OR UPDATE ON public.event_sessions FOR EACH ROW EXECUTE FUNCTION app_private.audit_event_configuration();


--
-- Name: event_locations audit_venue; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER audit_venue AFTER INSERT OR UPDATE ON public.event_locations FOR EACH ROW EXECUTE FUNCTION app_private.audit_event_configuration();


--
-- Name: household_contacts clear_archived_household_primary_contact; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER clear_archived_household_primary_contact BEFORE UPDATE OF archived_at ON public.household_contacts FOR EACH ROW EXECUTE FUNCTION app_private.clear_archived_household_primary_contact();


--
-- Name: households clear_archived_household_primary_guests; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER clear_archived_household_primary_guests AFTER UPDATE OF archived_at ON public.households FOR EACH ROW WHEN (((old.archived_at IS NULL) AND (new.archived_at IS NOT NULL))) EXECUTE FUNCTION app_private.clear_archived_household_primary_guests();


--
-- Name: guests clear_primary_guest; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER clear_primary_guest AFTER UPDATE OF is_child, archived_at, household_id ON public.guests FOR EACH ROW EXECUTE FUNCTION app_private.clear_ineligible_primary_guest();


--
-- Name: household_contacts contact_language_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER contact_language_guard BEFORE INSERT OR UPDATE OF language_code ON public.household_contacts FOR EACH ROW EXECUTE FUNCTION app_private.guard_profile_language('language_code');


--
-- Name: household_contacts contact_management_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER contact_management_audit AFTER INSERT OR UPDATE ON public.household_contacts FOR EACH ROW EXECUTE FUNCTION app_private.audit_management();


--
-- Name: food_items food_capacity_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER food_capacity_guard BEFORE UPDATE OF quantity_needed ON public.food_items FOR EACH ROW EXECUTE FUNCTION app_private.guard_food_capacity();


--
-- Name: food_items guard_food_archive; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER guard_food_archive BEFORE UPDATE OF archived_at ON public.food_items FOR EACH ROW EXECUTE FUNCTION app_private.guard_item_archive_column();


--
-- Name: food_categories guard_food_category_tree; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER guard_food_category_tree AFTER INSERT OR UPDATE OF parent_id ON public.food_categories FOR EACH ROW EXECUTE FUNCTION app_private.guard_food_category_tree();


--
-- Name: food_items guard_food_group_change; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER guard_food_group_change BEFORE UPDATE OF food_group_id ON public.food_items FOR EACH ROW EXECUTE FUNCTION app_private.guard_food_group_change();


--
-- Name: event_settings guard_guest_customization; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER guard_guest_customization BEFORE UPDATE OF guest_background, guest_design ON public.event_settings FOR EACH ROW EXECUTE FUNCTION app_private.guard_guest_customization();


--
-- Name: households guard_household_planning_group; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER guard_household_planning_group BEFORE INSERT OR UPDATE OF planning_group_id ON public.households FOR EACH ROW EXECUTE FUNCTION app_private.guard_household_planning_group();


--
-- Name: households guard_household_relation_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER guard_household_relation_scope BEFORE INSERT OR UPDATE OF planning_group_id, relation_group_id ON public.households FOR EACH ROW EXECUTE FUNCTION app_private.guard_relation_group_scope();


--
-- Name: event_settings guard_notification_preferences; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER guard_notification_preferences BEFORE UPDATE OF notification_preferences ON public.event_settings FOR EACH ROW EXECUTE FUNCTION app_private.guard_notification_preferences();


--
-- Name: other_items guard_other_archive; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER guard_other_archive BEFORE UPDATE OF archived_at ON public.other_items FOR EACH ROW EXECUTE FUNCTION app_private.guard_item_archive_column();


--
-- Name: event_settings guard_planning_group_removal; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER guard_planning_group_removal BEFORE UPDATE OF planning_config ON public.event_settings FOR EACH ROW EXECUTE FUNCTION app_private.guard_planning_group_removal();


--
-- Name: relation_groups guard_relation_group_scope; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER guard_relation_group_scope BEFORE INSERT OR DELETE OR UPDATE ON public.relation_groups FOR EACH ROW EXECUTE FUNCTION app_private.guard_relation_group_scope();


--
-- Name: guests guest_language_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER guest_language_guard BEFORE INSERT OR UPDATE OF language ON public.guests FOR EACH ROW EXECUTE FUNCTION app_private.guard_profile_language('language');


--
-- Name: guests guest_management_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER guest_management_audit AFTER INSERT OR UPDATE ON public.guests FOR EACH ROW EXECUTE FUNCTION app_private.audit_management();


--
-- Name: households household_language_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER household_language_guard BEFORE INSERT OR UPDATE OF language ON public.households FOR EACH ROW EXECUTE FUNCTION app_private.guard_profile_language('language');


--
-- Name: households household_management_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER household_management_audit AFTER INSERT OR UPDATE ON public.households FOR EACH ROW EXECUTE FUNCTION app_private.audit_management();


--
-- Name: households household_parent_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER household_parent_guard BEFORE INSERT OR UPDATE OF parent_id ON public.households FOR EACH ROW EXECUTE FUNCTION public.guard_household_parent();


--
-- Name: households household_primary_guest; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER household_primary_guest BEFORE INSERT OR UPDATE OF primary_guest_id ON public.households FOR EACH ROW EXECUTE FUNCTION app_private.check_primary_guest();


--
-- Name: admin_invitation_audit immutable_admin_invitation_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER immutable_admin_invitation_audit BEFORE DELETE OR UPDATE ON public.admin_invitation_audit FOR EACH ROW EXECUTE FUNCTION public.prevent_history_mutation();


--
-- Name: admin_membership_audit immutable_admin_membership_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER immutable_admin_membership_audit BEFORE DELETE OR UPDATE ON public.admin_membership_audit FOR EACH ROW EXECUTE FUNCTION public.prevent_history_mutation();


--
-- Name: admin_session_audit immutable_admin_session; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER immutable_admin_session BEFORE DELETE OR UPDATE ON public.admin_session_audit FOR EACH ROW EXECUTE FUNCTION public.prevent_history_mutation();


--
-- Name: backup_restore_audit immutable_backup_restore_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER immutable_backup_restore_audit BEFORE DELETE OR UPDATE ON public.backup_restore_audit FOR EACH ROW EXECUTE FUNCTION public.prevent_history_mutation();


--
-- Name: event_configuration_audit immutable_event_configuration_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER immutable_event_configuration_audit BEFORE DELETE OR UPDATE ON public.event_configuration_audit FOR EACH ROW EXECUTE FUNCTION public.prevent_history_mutation();


--
-- Name: invitation_access_audit immutable_invitation_access; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER immutable_invitation_access BEFORE DELETE OR UPDATE ON public.invitation_access_audit FOR EACH ROW EXECUTE FUNCTION public.prevent_history_mutation();


--
-- Name: invitation_deliveries immutable_invitation_deliveries; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER immutable_invitation_deliveries BEFORE DELETE OR UPDATE ON public.invitation_deliveries FOR EACH ROW EXECUTE FUNCTION public.prevent_history_mutation();


--
-- Name: invitation_delivery_audit immutable_invitation_delivery_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER immutable_invitation_delivery_audit BEFORE DELETE OR UPDATE ON public.invitation_delivery_audit FOR EACH ROW EXECUTE FUNCTION public.prevent_history_mutation();


--
-- Name: management_audit immutable_management_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER immutable_management_audit BEFORE DELETE OR UPDATE ON public.management_audit FOR EACH ROW EXECUTE FUNCTION public.prevent_history_mutation();


--
-- Name: rsvp_household_audit immutable_rsvp_household_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER immutable_rsvp_household_audit BEFORE DELETE OR UPDATE ON public.rsvp_household_audit FOR EACH ROW EXECUTE FUNCTION public.prevent_history_mutation();


--
-- Name: rsvp_response_audit immutable_rsvp_response_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER immutable_rsvp_response_audit BEFORE DELETE OR UPDATE ON public.rsvp_response_audit FOR EACH ROW EXECUTE FUNCTION public.prevent_history_mutation();


--
-- Name: rsvp_submissions immutable_rsvp_submissions; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER immutable_rsvp_submissions BEFORE DELETE OR UPDATE ON public.rsvp_submissions FOR EACH ROW EXECUTE FUNCTION public.prevent_history_mutation();


--
-- Name: admin_invitations invitation_access_default; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER invitation_access_default AFTER INSERT OR UPDATE OF status ON public.admin_invitations FOR EACH ROW EXECUTE FUNCTION app_private.reset_invitation_access();


--
-- Name: households invitation_code_archive; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER invitation_code_archive AFTER UPDATE OF archived_at ON public.households FOR EACH ROW EXECUTE FUNCTION app_private.sync_archived_invitation_code();


--
-- Name: households invitation_code_empty_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER invitation_code_empty_guard BEFORE INSERT OR UPDATE OF invite_code ON public.households FOR EACH ROW EXECUTE FUNCTION app_private.guard_empty_invitation_code();


--
-- Name: guests invitation_code_membership; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER invitation_code_membership AFTER INSERT OR DELETE OR UPDATE OF household_id, archived_at ON public.guests FOR EACH ROW EXECUTE FUNCTION app_private.sync_guest_invitation_codes();


--
-- Name: event_settings issue_codes_on_publication; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER issue_codes_on_publication AFTER UPDATE OF is_published ON public.event_settings FOR EACH ROW WHEN ((new.is_published AND (NOT old.is_published))) EXECUTE FUNCTION app_private.issue_codes_on_publication();


--
-- Name: event_settings language_preferences_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER language_preferences_guard BEFORE INSERT OR UPDATE OF default_language, fallback_language ON public.event_settings FOR EACH ROW EXECUTE FUNCTION app_private.guard_language_preferences();


--
-- Name: event_languages language_removal_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER language_removal_guard BEFORE DELETE OR UPDATE ON public.event_languages FOR EACH ROW EXECUTE FUNCTION app_private.guard_language_removal();


--
-- Name: food_categories lock_food_category_tree; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER lock_food_category_tree BEFORE INSERT OR UPDATE OF parent_id ON public.food_categories FOR EACH ROW EXECUTE FUNCTION app_private.lock_food_category_tree();


--
-- Name: event_settings lock_planning_configuration; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER lock_planning_configuration BEFORE UPDATE OF planning_config ON public.event_settings FOR EACH STATEMENT EXECUTE FUNCTION app_private.lock_publication();


--
-- Name: event_settings lock_publication; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER lock_publication BEFORE UPDATE OF is_published ON public.event_settings FOR EACH STATEMENT EXECUTE FUNCTION app_private.lock_publication();


--
-- Name: households management_parent_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER management_parent_guard BEFORE INSERT OR UPDATE OF parent_id, planning_group_id, relation_group_id, archived_at ON public.households FOR EACH ROW EXECUTE FUNCTION app_private.guard_management_parent();


--
-- Name: food_items validate_food_item_settings; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER validate_food_item_settings BEFORE INSERT OR UPDATE OF quantity_type, venue_ids ON public.food_items FOR EACH ROW EXECUTE FUNCTION app_private.validate_food_item_settings();


--
-- Name: admin_access_audit admin_access_audit_actor_id_fkey; Type: FK CONSTRAINT; Schema: app_private; Owner: -
--

ALTER TABLE ONLY app_private.admin_access_audit
    ADD CONSTRAINT admin_access_audit_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES auth.users(id);


--
-- Name: admin_access_audit admin_access_audit_subject_id_fkey; Type: FK CONSTRAINT; Schema: app_private; Owner: -
--

ALTER TABLE ONLY app_private.admin_access_audit
    ADD CONSTRAINT admin_access_audit_subject_id_fkey FOREIGN KEY (subject_id) REFERENCES auth.users(id);


--
-- Name: admin_session_revocations admin_session_revocations_revoked_by_fkey; Type: FK CONSTRAINT; Schema: app_private; Owner: -
--

ALTER TABLE ONLY app_private.admin_session_revocations
    ADD CONSTRAINT admin_session_revocations_revoked_by_fkey FOREIGN KEY (revoked_by) REFERENCES auth.users(id);


--
-- Name: admin_session_revocations admin_session_revocations_user_id_fkey; Type: FK CONSTRAINT; Schema: app_private; Owner: -
--

ALTER TABLE ONLY app_private.admin_session_revocations
    ADD CONSTRAINT admin_session_revocations_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);


--
-- Name: pending_admin_permissions pending_admin_permissions_invitation_id_fkey; Type: FK CONSTRAINT; Schema: app_private; Owner: -
--

ALTER TABLE ONLY app_private.pending_admin_permissions
    ADD CONSTRAINT pending_admin_permissions_invitation_id_fkey FOREIGN KEY (invitation_id) REFERENCES public.admin_invitations(id);


--
-- Name: admin_invitation_audit admin_invitation_audit_actor_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_invitation_audit
    ADD CONSTRAINT admin_invitation_audit_actor_user_id_fkey FOREIGN KEY (actor_user_id) REFERENCES auth.users(id);


--
-- Name: admin_invitation_audit admin_invitation_audit_invitation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_invitation_audit
    ADD CONSTRAINT admin_invitation_audit_invitation_id_fkey FOREIGN KEY (invitation_id) REFERENCES public.admin_invitations(id);


--
-- Name: admin_invitations admin_invitations_accepted_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_invitations
    ADD CONSTRAINT admin_invitations_accepted_by_fkey FOREIGN KEY (accepted_by) REFERENCES auth.users(id);


--
-- Name: admin_invitations admin_invitations_invited_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_invitations
    ADD CONSTRAINT admin_invitations_invited_by_fkey FOREIGN KEY (invited_by) REFERENCES auth.users(id);


--
-- Name: admin_session_audit admin_session_audit_actor_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admin_session_audit
    ADD CONSTRAINT admin_session_audit_actor_user_id_fkey FOREIGN KEY (actor_user_id) REFERENCES auth.users(id);


--
-- Name: admins admins_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.admins
    ADD CONSTRAINT admins_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: backup_restore_audit backup_restore_audit_actor_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.backup_restore_audit
    ADD CONSTRAINT backup_restore_audit_actor_user_id_fkey FOREIGN KEY (actor_user_id) REFERENCES auth.users(id);


--
-- Name: event_configuration_audit event_configuration_audit_actor_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_configuration_audit
    ADD CONSTRAINT event_configuration_audit_actor_user_id_fkey FOREIGN KEY (actor_user_id) REFERENCES auth.users(id);


--
-- Name: event_sessions event_sessions_location_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_sessions
    ADD CONSTRAINT event_sessions_location_id_fkey FOREIGN KEY (location_id) REFERENCES public.event_locations(id) ON DELETE RESTRICT;


--
-- Name: event_settings event_settings_default_language_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_settings
    ADD CONSTRAINT event_settings_default_language_fkey FOREIGN KEY (default_language) REFERENCES public.event_languages(language_code);


--
-- Name: event_settings event_settings_fallback_language_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_settings
    ADD CONSTRAINT event_settings_fallback_language_fkey FOREIGN KEY (fallback_language) REFERENCES public.event_languages(language_code);


--
-- Name: event_translations event_translations_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_translations
    ADD CONSTRAINT event_translations_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.event_settings(id) ON DELETE CASCADE;


--
-- Name: event_translations event_translations_language_code_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_translations
    ADD CONSTRAINT event_translations_language_code_fkey FOREIGN KEY (language_code) REFERENCES public.event_languages(language_code);


--
-- Name: event_translations event_translations_updated_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.event_translations
    ADD CONSTRAINT event_translations_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth.users(id);


--
-- Name: food_categories food_categories_parent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.food_categories
    ADD CONSTRAINT food_categories_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.food_categories(id) ON DELETE RESTRICT;


--
-- Name: food_category_translations food_category_translations_food_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.food_category_translations
    ADD CONSTRAINT food_category_translations_food_category_id_fkey FOREIGN KEY (food_category_id) REFERENCES public.food_categories(id) ON DELETE CASCADE;


--
-- Name: food_category_translations food_category_translations_language_code_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.food_category_translations
    ADD CONSTRAINT food_category_translations_language_code_fkey FOREIGN KEY (language_code) REFERENCES public.event_languages(language_code);


--
-- Name: food_category_translations food_category_translations_updated_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.food_category_translations
    ADD CONSTRAINT food_category_translations_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth.users(id);


--
-- Name: food_claims food_claims_food_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.food_claims
    ADD CONSTRAINT food_claims_food_item_id_fkey FOREIGN KEY (food_item_id) REFERENCES public.food_items(id) ON DELETE RESTRICT;


--
-- Name: food_claims food_claims_household_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.food_claims
    ADD CONSTRAINT food_claims_household_id_fkey FOREIGN KEY (household_id) REFERENCES public.households(id) ON DELETE RESTRICT;


--
-- Name: food_groups food_groups_category_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.food_groups
    ADD CONSTRAINT food_groups_category_fkey FOREIGN KEY (category) REFERENCES public.food_categories(name) ON UPDATE CASCADE ON DELETE SET NULL;


--
-- Name: food_item_translations food_item_translations_food_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.food_item_translations
    ADD CONSTRAINT food_item_translations_food_item_id_fkey FOREIGN KEY (food_item_id) REFERENCES public.food_items(id) ON DELETE CASCADE;


--
-- Name: food_item_translations food_item_translations_language_code_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.food_item_translations
    ADD CONSTRAINT food_item_translations_language_code_fkey FOREIGN KEY (language_code) REFERENCES public.event_languages(language_code);


--
-- Name: food_item_translations food_item_translations_updated_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.food_item_translations
    ADD CONSTRAINT food_item_translations_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth.users(id);


--
-- Name: food_items food_items_food_group_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.food_items
    ADD CONSTRAINT food_items_food_group_id_fkey FOREIGN KEY (food_group_id) REFERENCES public.food_groups(id);


--
-- Name: food_type_translations food_type_translations_food_type_name_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.food_type_translations
    ADD CONSTRAINT food_type_translations_food_type_name_fkey FOREIGN KEY (food_type_name) REFERENCES public.food_item_types(name) ON DELETE CASCADE;


--
-- Name: food_type_translations food_type_translations_language_code_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.food_type_translations
    ADD CONSTRAINT food_type_translations_language_code_fkey FOREIGN KEY (language_code) REFERENCES public.event_languages(language_code);


--
-- Name: food_type_translations food_type_translations_updated_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.food_type_translations
    ADD CONSTRAINT food_type_translations_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth.users(id);


--
-- Name: guest_session_overrides guest_session_overrides_guest_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.guest_session_overrides
    ADD CONSTRAINT guest_session_overrides_guest_id_fkey FOREIGN KEY (guest_id) REFERENCES public.guests(id) ON DELETE RESTRICT;


--
-- Name: guest_session_overrides guest_session_overrides_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.guest_session_overrides
    ADD CONSTRAINT guest_session_overrides_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.event_sessions(id) ON DELETE RESTRICT;


--
-- Name: guest_session_responses guest_session_responses_guest_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.guest_session_responses
    ADD CONSTRAINT guest_session_responses_guest_id_fkey FOREIGN KEY (guest_id) REFERENCES public.guests(id) ON DELETE RESTRICT;


--
-- Name: guest_session_responses guest_session_responses_last_submission_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.guest_session_responses
    ADD CONSTRAINT guest_session_responses_last_submission_id_fkey FOREIGN KEY (last_submission_id) REFERENCES public.rsvp_submissions(id) ON DELETE RESTRICT;


--
-- Name: guest_session_responses guest_session_responses_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.guest_session_responses
    ADD CONSTRAINT guest_session_responses_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.event_sessions(id) ON DELETE RESTRICT;


--
-- Name: guests guests_household_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.guests
    ADD CONSTRAINT guests_household_id_fkey FOREIGN KEY (household_id) REFERENCES public.households(id) ON DELETE RESTRICT;


--
-- Name: guests guests_language_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.guests
    ADD CONSTRAINT guests_language_fk FOREIGN KEY (language) REFERENCES public.event_languages(language_code);


--
-- Name: household_contacts household_contacts_guest_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.household_contacts
    ADD CONSTRAINT household_contacts_guest_id_fkey FOREIGN KEY (guest_id) REFERENCES public.guests(id) ON DELETE RESTRICT;


--
-- Name: household_contacts household_contacts_household_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.household_contacts
    ADD CONSTRAINT household_contacts_household_id_fkey FOREIGN KEY (household_id) REFERENCES public.households(id) ON DELETE RESTRICT;


--
-- Name: household_contacts household_contacts_language_code_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.household_contacts
    ADD CONSTRAINT household_contacts_language_code_fkey FOREIGN KEY (language_code) REFERENCES public.event_languages(language_code);


--
-- Name: households household_latest_submission_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.households
    ADD CONSTRAINT household_latest_submission_fk FOREIGN KEY (latest_rsvp_submission_id, id) REFERENCES public.rsvp_submissions(id, household_id) ON DELETE RESTRICT;


--
-- Name: household_session_defaults household_session_defaults_household_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.household_session_defaults
    ADD CONSTRAINT household_session_defaults_household_id_fkey FOREIGN KEY (household_id) REFERENCES public.households(id) ON DELETE RESTRICT;


--
-- Name: household_session_defaults household_session_defaults_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.household_session_defaults
    ADD CONSTRAINT household_session_defaults_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.event_sessions(id) ON DELETE RESTRICT;


--
-- Name: households households_language_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.households
    ADD CONSTRAINT households_language_fk FOREIGN KEY (language) REFERENCES public.event_languages(language_code);


--
-- Name: households households_parent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.households
    ADD CONSTRAINT households_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.households(id) ON DELETE RESTRICT;


--
-- Name: households households_primary_guest_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.households
    ADD CONSTRAINT households_primary_guest_id_fkey FOREIGN KEY (primary_guest_id) REFERENCES public.guests(id) ON DELETE SET NULL;


--
-- Name: households households_relation_group_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.households
    ADD CONSTRAINT households_relation_group_id_fkey FOREIGN KEY (relation_group_id) REFERENCES public.relation_groups(id) ON DELETE SET NULL;


--
-- Name: invitation_access_audit invitation_access_audit_household_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invitation_access_audit
    ADD CONSTRAINT invitation_access_audit_household_id_fkey FOREIGN KEY (household_id) REFERENCES public.households(id);


--
-- Name: invitation_deliveries invitation_deliveries_confirmed_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invitation_deliveries
    ADD CONSTRAINT invitation_deliveries_confirmed_by_fkey FOREIGN KEY (confirmed_by) REFERENCES auth.users(id) ON DELETE RESTRICT;


--
-- Name: invitation_deliveries invitation_deliveries_queue_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invitation_deliveries
    ADD CONSTRAINT invitation_deliveries_queue_id_fkey FOREIGN KEY (queue_id) REFERENCES public.invitation_send_queue(id) ON DELETE RESTRICT;


--
-- Name: invitation_delivery_audit invitation_delivery_audit_actor_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invitation_delivery_audit
    ADD CONSTRAINT invitation_delivery_audit_actor_user_id_fkey FOREIGN KEY (actor_user_id) REFERENCES auth.users(id) ON DELETE RESTRICT;


--
-- Name: invitation_delivery_audit invitation_delivery_audit_queue_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invitation_delivery_audit
    ADD CONSTRAINT invitation_delivery_audit_queue_id_fkey FOREIGN KEY (queue_id) REFERENCES public.invitation_send_queue(id) ON DELETE RESTRICT;


--
-- Name: invitation_send_queue invitation_send_queue_contact_id_household_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invitation_send_queue
    ADD CONSTRAINT invitation_send_queue_contact_id_household_id_fkey FOREIGN KEY (contact_id, household_id) REFERENCES public.household_contacts(id, household_id) ON DELETE RESTRICT;


--
-- Name: invitation_send_queue invitation_send_queue_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invitation_send_queue
    ADD CONSTRAINT invitation_send_queue_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE RESTRICT;


--
-- Name: invitation_send_queue invitation_send_queue_household_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invitation_send_queue
    ADD CONSTRAINT invitation_send_queue_household_id_fkey FOREIGN KEY (household_id) REFERENCES public.households(id) ON DELETE RESTRICT;


--
-- Name: management_audit management_audit_actor_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.management_audit
    ADD CONSTRAINT management_audit_actor_user_id_fkey FOREIGN KEY (actor_user_id) REFERENCES auth.users(id);


--
-- Name: message_templates message_templates_language_code_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.message_templates
    ADD CONSTRAINT message_templates_language_code_fkey FOREIGN KEY (language_code) REFERENCES public.event_languages(language_code);


--
-- Name: other_items other_items_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.other_items
    ADD CONSTRAINT other_items_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.other_categories(id);


--
-- Name: rsvp_household_audit rsvp_household_audit_actor_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rsvp_household_audit
    ADD CONSTRAINT rsvp_household_audit_actor_user_id_fkey FOREIGN KEY (actor_user_id) REFERENCES auth.users(id) ON DELETE RESTRICT;


--
-- Name: rsvp_household_audit rsvp_household_audit_household_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rsvp_household_audit
    ADD CONSTRAINT rsvp_household_audit_household_id_fkey FOREIGN KEY (household_id) REFERENCES public.households(id) ON DELETE RESTRICT;


--
-- Name: rsvp_household_audit rsvp_household_audit_submission_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rsvp_household_audit
    ADD CONSTRAINT rsvp_household_audit_submission_id_fkey FOREIGN KEY (submission_id) REFERENCES public.rsvp_submissions(id) ON DELETE RESTRICT;


--
-- Name: rsvp_response_audit rsvp_response_audit_actor_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rsvp_response_audit
    ADD CONSTRAINT rsvp_response_audit_actor_user_id_fkey FOREIGN KEY (actor_user_id) REFERENCES auth.users(id) ON DELETE RESTRICT;


--
-- Name: rsvp_response_audit rsvp_response_audit_guest_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rsvp_response_audit
    ADD CONSTRAINT rsvp_response_audit_guest_id_fkey FOREIGN KEY (guest_id) REFERENCES public.guests(id) ON DELETE RESTRICT;


--
-- Name: rsvp_response_audit rsvp_response_audit_household_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rsvp_response_audit
    ADD CONSTRAINT rsvp_response_audit_household_id_fkey FOREIGN KEY (household_id) REFERENCES public.households(id) ON DELETE RESTRICT;


--
-- Name: rsvp_response_audit rsvp_response_audit_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rsvp_response_audit
    ADD CONSTRAINT rsvp_response_audit_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.event_sessions(id) ON DELETE RESTRICT;


--
-- Name: rsvp_submissions rsvp_submissions_household_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rsvp_submissions
    ADD CONSTRAINT rsvp_submissions_household_id_fkey FOREIGN KEY (household_id) REFERENCES public.households(id) ON DELETE RESTRICT;


--
-- Name: session_translations session_translations_language_code_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_translations
    ADD CONSTRAINT session_translations_language_code_fkey FOREIGN KEY (language_code) REFERENCES public.event_languages(language_code);


--
-- Name: session_translations session_translations_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_translations
    ADD CONSTRAINT session_translations_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.event_sessions(id) ON DELETE CASCADE;


--
-- Name: session_translations session_translations_updated_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session_translations
    ADD CONSTRAINT session_translations_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth.users(id);


--
-- Name: translation_overrides translation_overrides_language_code_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.translation_overrides
    ADD CONSTRAINT translation_overrides_language_code_fkey FOREIGN KEY (language_code) REFERENCES public.event_languages(language_code);


--
-- Name: translation_overrides translation_overrides_updated_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.translation_overrides
    ADD CONSTRAINT translation_overrides_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth.users(id);


--
-- Name: venue_translations venue_translations_language_code_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.venue_translations
    ADD CONSTRAINT venue_translations_language_code_fkey FOREIGN KEY (language_code) REFERENCES public.event_languages(language_code);


--
-- Name: venue_translations venue_translations_updated_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.venue_translations
    ADD CONSTRAINT venue_translations_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth.users(id);


--
-- Name: venue_translations venue_translations_venue_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.venue_translations
    ADD CONSTRAINT venue_translations_venue_id_fkey FOREIGN KEY (venue_id) REFERENCES public.event_locations(id) ON DELETE CASCADE;


--
-- Name: admin_access_audit; Type: ROW SECURITY; Schema: app_private; Owner: -
--

ALTER TABLE app_private.admin_access_audit ENABLE ROW LEVEL SECURITY;

--
-- Name: admin_session_revocations; Type: ROW SECURITY; Schema: app_private; Owner: -
--

ALTER TABLE app_private.admin_session_revocations ENABLE ROW LEVEL SECURITY;

--
-- Name: invitation_code_registry; Type: ROW SECURITY; Schema: app_private; Owner: -
--

ALTER TABLE app_private.invitation_code_registry ENABLE ROW LEVEL SECURITY;

--
-- Name: pending_admin_permissions; Type: ROW SECURITY; Schema: app_private; Owner: -
--

ALTER TABLE app_private.pending_admin_permissions ENABLE ROW LEVEL SECURITY;

--
-- Name: food_item_types admin_add; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_add ON public.food_item_types FOR INSERT TO authenticated WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: event_languages admin_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_insert ON public.event_languages FOR INSERT TO authenticated WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: event_locations admin_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_insert ON public.event_locations FOR INSERT TO authenticated WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: event_sessions admin_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_insert ON public.event_sessions FOR INSERT TO authenticated WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: event_settings admin_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_insert ON public.event_settings FOR INSERT TO authenticated WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: food_categories admin_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_insert ON public.food_categories FOR INSERT TO authenticated WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: food_items admin_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_insert ON public.food_items FOR INSERT TO authenticated WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: guest_session_overrides admin_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_insert ON public.guest_session_overrides FOR INSERT TO authenticated WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: household_contacts admin_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_insert ON public.household_contacts FOR INSERT TO authenticated WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: household_session_defaults admin_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_insert ON public.household_session_defaults FOR INSERT TO authenticated WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: invitation_send_queue admin_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_insert ON public.invitation_send_queue FOR INSERT TO authenticated WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: message_templates admin_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_insert ON public.message_templates FOR INSERT TO authenticated WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: other_items admin_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_insert ON public.other_items FOR INSERT TO authenticated WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: relation_groups admin_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_insert ON public.relation_groups FOR INSERT TO authenticated WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: admin_invitation_audit; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.admin_invitation_audit ENABLE ROW LEVEL SECURITY;

--
-- Name: admin_invitations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.admin_invitations ENABLE ROW LEVEL SECURITY;

--
-- Name: admin_membership_audit; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.admin_membership_audit ENABLE ROW LEVEL SECURITY;

--
-- Name: admin_membership_audit admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.admin_membership_audit FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: backup_restore_audit admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.backup_restore_audit FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: event_configuration_audit admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.event_configuration_audit FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: event_languages admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.event_languages FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: event_locations admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.event_locations FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: event_sessions admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.event_sessions FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: event_settings admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.event_settings FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: event_translations admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.event_translations FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: food_categories admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.food_categories FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: food_category_translations admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.food_category_translations FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: food_claims admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.food_claims FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: food_item_translations admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.food_item_translations FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: food_item_types admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.food_item_types FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: food_items admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.food_items FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: food_type_translations admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.food_type_translations FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: guest_session_overrides admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.guest_session_overrides FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: guest_session_responses admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.guest_session_responses FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: guests admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.guests FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: household_contacts admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.household_contacts FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: household_session_defaults admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.household_session_defaults FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: households admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.households FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: invitation_deliveries admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.invitation_deliveries FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: invitation_delivery_audit admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.invitation_delivery_audit FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: invitation_send_queue admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.invitation_send_queue FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: management_audit admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.management_audit FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: message_templates admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.message_templates FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: other_categories admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.other_categories FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: other_items admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.other_items FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: relation_groups admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.relation_groups FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: rsvp_household_audit admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.rsvp_household_audit FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: rsvp_response_audit admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.rsvp_response_audit FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: rsvp_submissions admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.rsvp_submissions FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: session_translations admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.session_translations FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: translation_overrides admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.translation_overrides FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: venue_translations admin_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_read ON public.venue_translations FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: admin_session_audit; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.admin_session_audit ENABLE ROW LEVEL SECURITY;

--
-- Name: event_languages admin_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_update ON public.event_languages FOR UPDATE TO authenticated USING (( SELECT public.is_admin() AS is_admin)) WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: event_locations admin_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_update ON public.event_locations FOR UPDATE TO authenticated USING (( SELECT public.is_admin() AS is_admin)) WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: event_sessions admin_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_update ON public.event_sessions FOR UPDATE TO authenticated USING (( SELECT public.is_admin() AS is_admin)) WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: event_settings admin_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_update ON public.event_settings FOR UPDATE TO authenticated USING (( SELECT public.is_admin() AS is_admin)) WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: food_categories admin_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_update ON public.food_categories FOR UPDATE TO authenticated USING (( SELECT public.is_admin() AS is_admin)) WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: food_items admin_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_update ON public.food_items FOR UPDATE TO authenticated USING (( SELECT public.is_admin() AS is_admin)) WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: guest_session_overrides admin_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_update ON public.guest_session_overrides FOR UPDATE TO authenticated USING (( SELECT public.is_admin() AS is_admin)) WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: household_contacts admin_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_update ON public.household_contacts FOR UPDATE TO authenticated USING (( SELECT public.is_admin() AS is_admin)) WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: household_session_defaults admin_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_update ON public.household_session_defaults FOR UPDATE TO authenticated USING (( SELECT public.is_admin() AS is_admin)) WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: invitation_send_queue admin_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_update ON public.invitation_send_queue FOR UPDATE TO authenticated USING (( SELECT public.is_admin() AS is_admin)) WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: message_templates admin_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_update ON public.message_templates FOR UPDATE TO authenticated USING (( SELECT public.is_admin() AS is_admin)) WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: other_items admin_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_update ON public.other_items FOR UPDATE TO authenticated USING (( SELECT public.is_admin() AS is_admin)) WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: relation_groups admin_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_update ON public.relation_groups FOR UPDATE TO authenticated USING (( SELECT public.is_admin() AS is_admin)) WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: admins; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.admins ENABLE ROW LEVEL SECURITY;

--
-- Name: backup_restore_audit; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.backup_restore_audit ENABLE ROW LEVEL SECURITY;

--
-- Name: event_configuration_audit; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.event_configuration_audit ENABLE ROW LEVEL SECURITY;

--
-- Name: event_languages; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.event_languages ENABLE ROW LEVEL SECURITY;

--
-- Name: event_locations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.event_locations ENABLE ROW LEVEL SECURITY;

--
-- Name: event_sessions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.event_sessions ENABLE ROW LEVEL SECURITY;

--
-- Name: event_settings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.event_settings ENABLE ROW LEVEL SECURITY;

--
-- Name: event_translations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.event_translations ENABLE ROW LEVEL SECURITY;

--
-- Name: food_categories; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.food_categories ENABLE ROW LEVEL SECURITY;

--
-- Name: food_category_translations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.food_category_translations ENABLE ROW LEVEL SECURITY;

--
-- Name: food_claims; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.food_claims ENABLE ROW LEVEL SECURITY;

--
-- Name: food_groups; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.food_groups ENABLE ROW LEVEL SECURITY;

--
-- Name: food_groups food_groups_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY food_groups_read ON public.food_groups FOR SELECT TO authenticated USING (public.admin_has_permission('food'::text));


--
-- Name: food_item_translations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.food_item_translations ENABLE ROW LEVEL SECURITY;

--
-- Name: food_item_types; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.food_item_types ENABLE ROW LEVEL SECURITY;

--
-- Name: food_items; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.food_items ENABLE ROW LEVEL SECURITY;

--
-- Name: food_type_translations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.food_type_translations ENABLE ROW LEVEL SECURITY;

--
-- Name: guest_gateway_rate_limits; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.guest_gateway_rate_limits ENABLE ROW LEVEL SECURITY;

--
-- Name: guest_session_overrides; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.guest_session_overrides ENABLE ROW LEVEL SECURITY;

--
-- Name: guest_session_responses; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.guest_session_responses ENABLE ROW LEVEL SECURITY;

--
-- Name: guests; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.guests ENABLE ROW LEVEL SECURITY;

--
-- Name: household_contacts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.household_contacts ENABLE ROW LEVEL SECURITY;

--
-- Name: household_session_defaults; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.household_session_defaults ENABLE ROW LEVEL SECURITY;

--
-- Name: households; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.households ENABLE ROW LEVEL SECURITY;

--
-- Name: invitation_access_audit; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.invitation_access_audit ENABLE ROW LEVEL SECURITY;

--
-- Name: invitation_deliveries; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.invitation_deliveries ENABLE ROW LEVEL SECURITY;

--
-- Name: invitation_delivery_audit; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.invitation_delivery_audit ENABLE ROW LEVEL SECURITY;

--
-- Name: invitation_send_queue; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.invitation_send_queue ENABLE ROW LEVEL SECURITY;

--
-- Name: message_templates invitation_template_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY invitation_template_delete ON public.message_templates AS RESTRICTIVE FOR DELETE TO authenticated USING ((template_key NOT LIKE 'invitation:%'));


--
-- Name: message_templates invitation_template_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY invitation_template_insert ON public.message_templates AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK ((template_key NOT LIKE 'invitation:%'));


--
-- Name: message_templates invitation_template_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY invitation_template_update ON public.message_templates AS RESTRICTIVE FOR UPDATE TO authenticated USING ((template_key NOT LIKE 'invitation:%')) WITH CHECK ((template_key NOT LIKE 'invitation:%'));


--
-- Name: management_audit; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.management_audit ENABLE ROW LEVEL SECURITY;

--
-- Name: message_templates; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.message_templates ENABLE ROW LEVEL SECURITY;

--
-- Name: other_categories; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.other_categories ENABLE ROW LEVEL SECURITY;

--
-- Name: other_items; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.other_items ENABLE ROW LEVEL SECURITY;

--
-- Name: relation_groups; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.relation_groups ENABLE ROW LEVEL SECURITY;

--
-- Name: rsvp_household_audit; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.rsvp_household_audit ENABLE ROW LEVEL SECURITY;

--
-- Name: rsvp_response_audit; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.rsvp_response_audit ENABLE ROW LEVEL SECURITY;

--
-- Name: rsvp_submissions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.rsvp_submissions ENABLE ROW LEVEL SECURITY;

--
-- Name: admin_invitation_audit section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.admin_invitation_audit AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('administrators'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: admin_invitations section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.admin_invitations AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('administrators'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: admin_membership_audit section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.admin_membership_audit AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('administrators'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: admin_session_audit section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.admin_session_audit AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('administrators'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: admins section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.admins AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('administrators'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: backup_restore_audit section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.backup_restore_audit AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('full'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: event_configuration_audit section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.event_configuration_audit AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('venues'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: event_languages section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.event_languages AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: event_locations section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.event_locations AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('venues'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: event_sessions section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.event_sessions AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('venues'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: event_settings section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.event_settings AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('settings'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: event_translations section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.event_translations AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: food_categories section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.food_categories AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('food'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: food_category_translations section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.food_category_translations AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: food_claims section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.food_claims AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('food'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: food_item_translations section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.food_item_translations AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: food_item_types section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.food_item_types AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('food'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: food_items section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.food_items AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('food'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: food_type_translations section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.food_type_translations AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: guest_gateway_rate_limits section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.guest_gateway_rate_limits AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('full'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: guest_session_overrides section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.guest_session_overrides AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: guest_session_responses section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.guest_session_responses AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: guests section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.guests AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('households'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: household_contacts section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.household_contacts AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('households'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: household_session_defaults section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.household_session_defaults AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: households section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.households AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('households'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: invitation_access_audit section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.invitation_access_audit AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: invitation_deliveries section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.invitation_deliveries AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: invitation_delivery_audit section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.invitation_delivery_audit AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: invitation_send_queue section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.invitation_send_queue AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: management_audit section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.management_audit AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('households'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: message_templates section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.message_templates AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: other_categories section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.other_categories AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('other'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: other_items section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.other_items AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('other'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: relation_groups section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.relation_groups AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('households'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: rsvp_household_audit section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.rsvp_household_audit AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: rsvp_response_audit section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.rsvp_response_audit AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: rsvp_submissions section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.rsvp_submissions AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: session_translations section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.session_translations AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: translation_overrides section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.translation_overrides AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: venue_translations section_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_delete ON public.venue_translations AS RESTRICTIVE FOR DELETE TO authenticated USING (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: admin_invitation_audit section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.admin_invitation_audit AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('administrators'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: admin_invitations section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.admin_invitations AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('administrators'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: admin_membership_audit section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.admin_membership_audit AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('administrators'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: admin_session_audit section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.admin_session_audit AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('administrators'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: admins section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.admins AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('administrators'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: backup_restore_audit section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.backup_restore_audit AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('full'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: event_configuration_audit section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.event_configuration_audit AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('venues'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: event_languages section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.event_languages AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: event_locations section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.event_locations AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('venues'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: event_sessions section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.event_sessions AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('venues'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: event_settings section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.event_settings AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('settings'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: event_translations section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.event_translations AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: food_categories section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.food_categories AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('food'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: food_category_translations section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.food_category_translations AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: food_claims section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.food_claims AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('food'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: food_item_translations section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.food_item_translations AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: food_item_types section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.food_item_types AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('food'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: food_items section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.food_items AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('food'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: food_type_translations section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.food_type_translations AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: guest_gateway_rate_limits section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.guest_gateway_rate_limits AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('full'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: guest_session_overrides section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.guest_session_overrides AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: guest_session_responses section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.guest_session_responses AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: guests section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.guests AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('households'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: household_contacts section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.household_contacts AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('households'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: household_session_defaults section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.household_session_defaults AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: households section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.households AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('households'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: invitation_access_audit section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.invitation_access_audit AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: invitation_deliveries section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.invitation_deliveries AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: invitation_delivery_audit section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.invitation_delivery_audit AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: invitation_send_queue section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.invitation_send_queue AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: management_audit section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.management_audit AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('households'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: message_templates section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.message_templates AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: other_categories section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.other_categories AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('other'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: other_items section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.other_items AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('other'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: relation_groups section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.relation_groups AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('households'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: rsvp_household_audit section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.rsvp_household_audit AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: rsvp_response_audit section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.rsvp_response_audit AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: rsvp_submissions section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.rsvp_submissions AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: session_translations section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.session_translations AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: translation_overrides section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.translation_overrides AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: venue_translations section_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_insert ON public.venue_translations AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: admin_invitation_audit section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.admin_invitation_audit AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('administrators'::text) AS admin_has_permission));


--
-- Name: admin_invitations section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.admin_invitations AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('administrators'::text) AS admin_has_permission));


--
-- Name: admin_membership_audit section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.admin_membership_audit AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('administrators'::text) AS admin_has_permission));


--
-- Name: admin_session_audit section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.admin_session_audit AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('administrators'::text) AS admin_has_permission));


--
-- Name: admins section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.admins AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('administrators'::text) AS admin_has_permission));


--
-- Name: backup_restore_audit section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.backup_restore_audit AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('full'::text) AS admin_has_permission));


--
-- Name: event_configuration_audit section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.event_configuration_audit AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('venues'::text) AS admin_has_permission));


--
-- Name: event_languages section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.event_languages AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('languages'::text) AS admin_has_permission));


--
-- Name: event_locations section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.event_locations AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('venues'::text) AS admin_has_permission));


--
-- Name: event_sessions section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.event_sessions AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('venues'::text) AS admin_has_permission));


--
-- Name: event_settings section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.event_settings AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('settings'::text) AS admin_has_permission));


--
-- Name: event_translations section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.event_translations AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('languages'::text) AS admin_has_permission));


--
-- Name: food_categories section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.food_categories AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('food'::text) AS admin_has_permission));


--
-- Name: food_category_translations section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.food_category_translations AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('languages'::text) AS admin_has_permission));


--
-- Name: food_claims section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.food_claims AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('food'::text) AS admin_has_permission));


--
-- Name: food_item_translations section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.food_item_translations AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('languages'::text) AS admin_has_permission));


--
-- Name: food_item_types section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.food_item_types AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('food'::text) AS admin_has_permission));


--
-- Name: food_items section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.food_items AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('food'::text) AS admin_has_permission));


--
-- Name: food_type_translations section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.food_type_translations AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('languages'::text) AS admin_has_permission));


--
-- Name: guest_gateway_rate_limits section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.guest_gateway_rate_limits AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('full'::text) AS admin_has_permission));


--
-- Name: guest_session_overrides section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.guest_session_overrides AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('invites'::text) AS admin_has_permission));


--
-- Name: guest_session_responses section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.guest_session_responses AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('invites'::text) AS admin_has_permission));


--
-- Name: guests section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.guests AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('households'::text) AS admin_has_permission));


--
-- Name: household_contacts section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.household_contacts AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('households'::text) AS admin_has_permission));


--
-- Name: household_session_defaults section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.household_session_defaults AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('invites'::text) AS admin_has_permission));


--
-- Name: households section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.households AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('households'::text) AS admin_has_permission));


--
-- Name: invitation_access_audit section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.invitation_access_audit AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('invites'::text) AS admin_has_permission));


--
-- Name: invitation_deliveries section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.invitation_deliveries AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('invites'::text) AS admin_has_permission));


--
-- Name: invitation_delivery_audit section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.invitation_delivery_audit AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('invites'::text) AS admin_has_permission));


--
-- Name: invitation_send_queue section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.invitation_send_queue AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('invites'::text) AS admin_has_permission));


--
-- Name: management_audit section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.management_audit AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('households'::text) AS admin_has_permission));

CREATE POLICY rsvp_notes_read ON public.management_audit AS RESTRICTIVE FOR SELECT TO authenticated USING (
    entity_type NOT IN ('rsvp_guest_addition','food_interest') OR (
        (SELECT public.admin_has_permission('full'))
        AND (entity_type<>'food_interest' OR (SELECT public.admin_has_permission('food','view')))
    )
);


--
-- Name: message_templates section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.message_templates AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('invites'::text) AS admin_has_permission));


--
-- Name: other_categories section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.other_categories AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('other'::text) AS admin_has_permission));


--
-- Name: other_items section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.other_items AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('other'::text) AS admin_has_permission));


--
-- Name: relation_groups section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.relation_groups AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('households'::text) AS admin_has_permission));


--
-- Name: rsvp_household_audit section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.rsvp_household_audit AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('full') AS admin_has_permission));


--
-- Name: rsvp_response_audit section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.rsvp_response_audit AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('full') AS admin_has_permission));


--
-- Name: rsvp_submissions section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.rsvp_submissions AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('invites'::text) AS admin_has_permission));


--
-- Name: session_translations section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.session_translations AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('languages'::text) AS admin_has_permission));


--
-- Name: translation_overrides section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.translation_overrides AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('languages'::text) AS admin_has_permission));


--
-- Name: venue_translations section_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_read ON public.venue_translations AS RESTRICTIVE FOR SELECT TO authenticated USING (( SELECT public.admin_has_permission('languages'::text) AS admin_has_permission));


--
-- Name: admin_invitation_audit section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.admin_invitation_audit AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('administrators'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('administrators'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: admin_invitations section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.admin_invitations AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('administrators'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('administrators'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: admin_membership_audit section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.admin_membership_audit AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('administrators'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('administrators'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: admin_session_audit section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.admin_session_audit AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('administrators'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('administrators'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: admins section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.admins AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('administrators'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('administrators'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: backup_restore_audit section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.backup_restore_audit AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('full'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('full'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: event_configuration_audit section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.event_configuration_audit AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('venues'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('venues'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: event_languages section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.event_languages AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: event_locations section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.event_locations AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('venues'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('venues'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: event_sessions section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.event_sessions AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('venues'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('venues'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: event_settings section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.event_settings AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('settings'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('settings'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: event_translations section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.event_translations AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: food_categories section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.food_categories AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('food'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('food'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: food_category_translations section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.food_category_translations AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: food_claims section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.food_claims AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('food'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('food'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: food_item_translations section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.food_item_translations AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: food_item_types section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.food_item_types AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('food'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('food'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: food_items section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.food_items AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('food'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('food'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: food_type_translations section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.food_type_translations AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: guest_gateway_rate_limits section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.guest_gateway_rate_limits AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('full'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('full'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: guest_session_overrides section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.guest_session_overrides AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: guest_session_responses section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.guest_session_responses AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: guests section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.guests AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('households'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('households'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: household_contacts section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.household_contacts AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('households'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('households'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: household_session_defaults section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.household_session_defaults AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: households section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.households AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('households'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('households'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: invitation_access_audit section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.invitation_access_audit AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: invitation_deliveries section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.invitation_deliveries AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: invitation_delivery_audit section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.invitation_delivery_audit AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: invitation_send_queue section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.invitation_send_queue AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: management_audit section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.management_audit AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('households'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('households'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: message_templates section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.message_templates AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: other_categories section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.other_categories AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('other'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('other'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: other_items section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.other_items AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('other'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('other'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: relation_groups section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.relation_groups AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('households'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('households'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: rsvp_household_audit section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.rsvp_household_audit AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: rsvp_response_audit section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.rsvp_response_audit AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: rsvp_submissions section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.rsvp_submissions AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('invites'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: session_translations section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.session_translations AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: translation_overrides section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.translation_overrides AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: venue_translations section_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY section_update ON public.venue_translations AS RESTRICTIVE FOR UPDATE TO authenticated USING (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission)) WITH CHECK (( SELECT public.admin_has_permission('languages'::text, 'edit'::text) AS admin_has_permission));


--
-- Name: session_translations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.session_translations ENABLE ROW LEVEL SECURITY;

--
-- Name: translation_overrides; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.translation_overrides ENABLE ROW LEVEL SECURITY;

--
-- Name: venue_translations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.venue_translations ENABLE ROW LEVEL SECURITY;

--
-- PostgreSQL database dump complete
--




NOTIFY pgrst, 'reload schema';
-- Operational first-install state; contains no credentials and is not application backup data.
CREATE TABLE app_private.installation_state (
    id boolean PRIMARY KEY DEFAULT true CHECK (id),
    installation_id uuid NOT NULL,
    schema_version text NOT NULL,
    release_version text NOT NULL,
    installer_hash text NOT NULL CHECK (installer_hash ~ '^[a-f0-9]{64}$'),
    site_url text NOT NULL,
    first_admin_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
    admin_email text,
    progress jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(progress) = 'object'),
    initialized_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE app_private.installation_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.installation_state FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE app_private.installation_state TO service_role;

-- Only completion/lock booleans and schema version are public; never expose setup details or admin identity.
CREATE FUNCTION public.get_setup_status() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
 SELECT jsonb_build_object(
  'initialized', EXISTS (SELECT 1 FROM public.admins WHERE access_state='active')
    AND COALESCE((SELECT initialized_at IS NOT NULL FROM app_private.installation_state WHERE id),true),
  'setup_locked', EXISTS (SELECT 1 FROM public.admins)
    OR EXISTS (SELECT 1 FROM app_private.installation_state WHERE id AND initialized_at IS NOT NULL)
    OR EXISTS (SELECT 1 FROM public.event_settings WHERE is_published),
  'schema_version','20261114034908')
$$;
REVOKE ALL ON FUNCTION public.get_setup_status() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_setup_status() TO anon,authenticated,service_role;


-- BEGIN SHARED INVITATION SNAPSHOTS
-- A picture snapshot holds the exact data URI. Crop and filename remain properties of each use.
CREATE FUNCTION app_private.invitation_snapshot_id(p_kind text,p_content jsonb) RETURNS text
 LANGUAGE sql IMMUTABLE STRICT SET search_path TO '' AS $$
 SELECT encode(sha256(convert_to(p_kind||':'||p_content::text,'UTF8')),'hex')
$$;
CREATE TABLE app_private.invitation_snapshots (
 id text PRIMARY KEY,
 kind text NOT NULL CHECK (kind IN ('picture','template')),
 content jsonb NOT NULL,
 CONSTRAINT invitation_snapshot_content_check CHECK (
  id=app_private.invitation_snapshot_id(kind,content) AND
  CASE kind WHEN 'picture' THEN jsonb_typeof(content)='string' ELSE jsonb_typeof(content)='object' END
 )
);
ALTER TABLE app_private.invitation_snapshots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.invitation_snapshots FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER immutable_invitation_snapshots BEFORE UPDATE OR DELETE ON app_private.invitation_snapshots
 FOR EACH ROW EXECUTE FUNCTION public.prevent_history_mutation();
ALTER TABLE public.invitation_send_queue ADD COLUMN template_snapshot_ref text
 REFERENCES app_private.invitation_snapshots(id) ON DELETE RESTRICT;
CREATE INDEX invitation_send_queue_template_snapshot_idx ON public.invitation_send_queue(template_snapshot_ref)
 WHERE template_snapshot_ref IS NOT NULL;

CREATE FUNCTION app_private.invitation_picture_ref(p_picture jsonb) RETURNS text
 LANGUAGE sql IMMUTABLE STRICT SET search_path TO '' AS $$
 SELECT p_picture->>'picture_ref'
$$;
CREATE FUNCTION app_private.validate_invitation_picture_metadata(p_picture jsonb,p_dimensions integer[]) RETURNS void
 LANGUAGE plpgsql IMMUTABLE SET search_path TO '' AS $$
BEGIN
 IF jsonb_typeof(p_picture) IS DISTINCT FROM 'object'
  OR (p_picture-ARRAY['picture_ref','name','crop'])<>'{}'::jsonb
  OR (p_picture ? 'picture_ref' AND (jsonb_typeof(p_picture->'picture_ref') IS DISTINCT FROM 'string'
        OR p_picture->>'picture_ref' !~ '^[0-9a-f]{64}$'))
  OR length(coalesce(p_picture->>'name',''))>180
  OR p_dimensions IS NULL OR cardinality(p_dimensions)<>2 OR array_position(p_dimensions,NULL) IS NOT NULL
  OR p_dimensions[1] NOT BETWEEN 1 AND 2400 OR p_dimensions[2] NOT BETWEEN 1 AND 2400
 THEN RAISE EXCEPTION 'Invalid invitation picture.';END IF;
 PERFORM app_private.validate_private_jpeg_crop(p_picture->'crop',p_dimensions);
END $$;

CREATE FUNCTION app_private.store_invitation_snapshot(p_kind text,p_content jsonb) RETURNS text
 LANGUAGE plpgsql SET search_path TO '' AS $$
DECLARE ref text:=app_private.invitation_snapshot_id(p_kind,p_content);
BEGIN
 -- Avoid revalidating and attempting to store large bytes already interned.
 IF NOT EXISTS(SELECT 1 FROM app_private.invitation_snapshots WHERE id=ref) THEN
  INSERT INTO app_private.invitation_snapshots(id,kind,content) VALUES(ref,p_kind,p_content)
  ON CONFLICT (id) DO NOTHING;
 END IF;
 RETURN ref;
END $$;

CREATE FUNCTION app_private.expand_invitation_picture(p_picture jsonb) RETURNS jsonb
 LANGUAGE plpgsql STABLE STRICT SET search_path TO '' AS $$
DECLARE ref text:=app_private.invitation_picture_ref(p_picture);picture jsonb;
BEGIN
 IF ref IS NULL THEN RETURN p_picture;END IF;
 SELECT content INTO picture FROM app_private.invitation_snapshots WHERE id=ref AND kind='picture';
 IF NOT FOUND THEN RAISE EXCEPTION 'Invalid invitation picture.';END IF;
 RETURN (p_picture-'picture_ref')||jsonb_build_object('image',picture);
END $$;

CREATE FUNCTION app_private.compact_invitation_picture(p_picture jsonb) RETURNS jsonb
 LANGUAGE plpgsql SET search_path TO '' AS $$
DECLARE picture jsonb;dimensions integer[];
BEGIN
 IF p_picture IS NULL OR p_picture='null'::jsonb THEN RETURN NULL;END IF;
 -- Do not resolve a submitted marker mixed with uploaded bytes.
 IF (p_picture ? 'picture_ref') AND (p_picture ? 'image') THEN
  RAISE EXCEPTION 'Invalid invitation picture.';
 END IF;
 picture:=app_private.expand_invitation_picture(p_picture);
 IF octet_length(picture::text)>2000000 THEN RAISE EXCEPTION 'Choose a JPEG under 1.4 MB.';END IF;
 dimensions:=app_private.private_jpeg_dimensions(picture->>'image');
 PERFORM app_private.validate_invitation_picture_metadata(p_picture-'image',dimensions);
 IF p_picture ? 'picture_ref' THEN RETURN p_picture;END IF;
 RETURN (p_picture-'image')||jsonb_build_object('picture_ref',
  app_private.store_invitation_snapshot('picture',picture->'image'));
END $$;

-- Album entries can reuse an existing picture without creating album-only snapshots.
CREATE FUNCTION app_private.compact_invitation_album(p_album jsonb) RETURNS jsonb
 LANGUAGE sql STABLE STRICT SET search_path TO '' AS $$
 SELECT coalesce(jsonb_agg(CASE WHEN s.id IS NULL THEN entry ELSE jsonb_set(entry,'{picture}',
  ((entry->'picture')-'image')||jsonb_build_object('picture_ref',s.id)) END ORDER BY ord),'[]'::jsonb)
 FROM jsonb_array_elements(p_album) WITH ORDINALITY a(entry,ord)
 LEFT JOIN app_private.invitation_snapshots s ON s.kind='picture' AND
  s.id=app_private.invitation_snapshot_id('picture',entry->'picture'->'image')
$$;

CREATE FUNCTION app_private.expand_invitation_album(p_album jsonb) RETURNS jsonb
 LANGUAGE sql STABLE STRICT SET search_path TO '' AS $$
 SELECT coalesce(jsonb_agg(CASE WHEN entry->'picture' ? 'picture_ref' THEN
  jsonb_set(entry,'{picture}',app_private.expand_invitation_picture(entry->'picture')) ELSE entry END
  ORDER BY ord),'[]'::jsonb)
 FROM jsonb_array_elements(p_album) WITH ORDINALITY a(entry,ord)
$$;

-- Project the saved template version with compact pictures for hashing and retention.
-- The same document is hydrated at the established browser API boundaries.
CREATE FUNCTION app_private.invitation_template_documents(p_id uuid) RETURNS SETOF jsonb
 LANGUAGE sql STABLE SET search_path TO '' AS $$
 SELECT jsonb_build_object('id',substring(template_key FROM 12),'name',min(template_name),
  'channels',min(to_jsonb(delivery_channels)::text)::jsonb,
  'language_tags',coalesce(min(to_jsonb(delivery_language_tags)::text)::jsonb,'[]'::jsonb),'revision',min(id::text),
  'versions',jsonb_object_agg(language_code,jsonb_build_object('subject',coalesce(subject,''),'body',body,
   'message_image',message_image,'context_venue_id',context_venue_id,'context_session_id',context_session_id,
   'options',coalesce(content_options,ARRAY['subject','message','picture']::text[]),'short_body',coalesce(short_body,''))))
 FROM public.message_templates
 WHERE template_key LIKE 'invitation:%' AND is_active AND (p_id IS NULL OR template_key='invitation:'||p_id::text)
 GROUP BY template_key
$$;

CREATE FUNCTION app_private.expand_invitation_template(p_template jsonb) RETURNS jsonb
 LANGUAGE sql STABLE STRICT SET search_path TO '' AS $$
 SELECT jsonb_set(p_template,'{versions}',(
  SELECT jsonb_object_agg(key,jsonb_set(value,'{message_image}',
    coalesce(app_private.expand_invitation_picture(value->'message_image'),'null'::jsonb)))
  FROM jsonb_each(p_template->'versions')
 ))
$$;

REVOKE ALL ON FUNCTION app_private.invitation_snapshot_id(text,jsonb),
 app_private.private_jpeg_dimensions(text),app_private.validate_private_jpeg_crop(jsonb,integer[]),
 app_private.invitation_picture_ref(jsonb),app_private.validate_invitation_picture_metadata(jsonb,integer[]),
 app_private.store_invitation_snapshot(text,jsonb),app_private.expand_invitation_picture(jsonb),
 app_private.compact_invitation_album(jsonb),app_private.expand_invitation_album(jsonb),
 app_private.compact_invitation_picture(jsonb),app_private.invitation_template_documents(uuid),
 app_private.expand_invitation_template(jsonb) FROM PUBLIC,anon,authenticated,service_role;
-- END SHARED INVITATION SNAPSHOTS

-- Invitation pictures are private JPEGs, never remote URLs or executable formats.
CREATE FUNCTION app_private.validate_invitation_picture() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
 NEW.message_image:=app_private.compact_invitation_picture(NEW.message_image);
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app_private.validate_invitation_picture() FROM PUBLIC;
CREATE TRIGGER validate_invitation_picture BEFORE INSERT OR UPDATE OF message_image ON public.message_templates FOR EACH ROW EXECUTE FUNCTION app_private.validate_invitation_picture();
CREATE TRIGGER validate_invitation_picture BEFORE INSERT OR UPDATE OF message_image ON public.invitation_send_queue FOR EACH ROW EXECUTE FUNCTION app_private.validate_invitation_picture();

CREATE FUNCTION app_private.guard_invitation_preferences() RETURNS trigger
 LANGUAGE plpgsql SET search_path TO '' AS $$
DECLARE entry jsonb;picture jsonb;
BEGIN
 IF TG_OP='UPDATE' AND current_user IN ('anon','authenticated') AND (OLD.invitation_picture_album IS DISTINCT FROM NEW.invitation_picture_album OR OLD.guest_title_visibility IS DISTINCT FROM NEW.guest_title_visibility OR OLD.show_repeated_surname IS DISTINCT FROM NEW.show_repeated_surname) THEN RAISE EXCEPTION 'Use the invitation preferences editor.' USING ERRCODE='42501';END IF;
 IF jsonb_typeof(NEW.guest_title_visibility) IS DISTINCT FROM 'object' OR EXISTS(SELECT 1 FROM jsonb_each(NEW.guest_title_visibility) x WHERE jsonb_typeof(x.value)<>'boolean' OR NOT EXISTS(SELECT 1 FROM public.event_languages l WHERE l.language_code=x.key)) THEN RAISE EXCEPTION 'Invalid guest title visibility';END IF;
 IF TG_OP='UPDATE' AND OLD.invitation_picture_album IS NOT DISTINCT FROM NEW.invitation_picture_album THEN RETURN NEW;END IF;
 IF jsonb_typeof(NEW.invitation_picture_album) IS DISTINCT FROM 'array' OR jsonb_array_length(NEW.invitation_picture_album)>12 THEN RAISE EXCEPTION 'The picture album can contain up to 12 pictures.';END IF;
 FOR entry IN SELECT value FROM jsonb_array_elements(NEW.invitation_picture_album) LOOP
  IF jsonb_typeof(entry) IS DISTINCT FROM 'object' OR jsonb_typeof(entry->'picture') IS DISTINCT FROM 'object' OR (entry-ARRAY['id','name','picture'])<>'{}'::jsonb OR jsonb_typeof(entry->'id') IS DISTINCT FROM 'string' OR (entry->>'id') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' OR jsonb_typeof(entry->'name') IS DISTINCT FROM 'string' OR length(btrim(entry->>'name')) NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Invalid album picture';END IF;
  picture:=entry->'picture';
  IF picture ? 'picture_ref' THEN
   IF current_user IN ('anon','authenticated') OR picture ? 'image' THEN RAISE EXCEPTION 'Invalid album picture';END IF;
   picture:=app_private.expand_invitation_picture(picture);
  END IF;
  PERFORM app_private.validate_private_jpeg(picture);
  IF (picture-ARRAY['image','name','crop'])<>'{}'::jsonb OR (picture->'crop'->>'sourceWidth')::integer>2400 OR (picture->'crop'->>'sourceHeight')::integer>2400 THEN RAISE EXCEPTION 'Invalid album picture';END IF;
 END LOOP;
 IF (SELECT count(*) FROM jsonb_array_elements(NEW.invitation_picture_album))<>(SELECT count(DISTINCT value->>'id') FROM jsonb_array_elements(NEW.invitation_picture_album)) THEN RAISE EXCEPTION 'Invalid album picture';END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app_private.guard_invitation_preferences() FROM PUBLIC;
CREATE TRIGGER guard_invitation_preferences BEFORE INSERT OR UPDATE OF invitation_picture_album,guest_title_visibility,show_repeated_surname ON public.event_settings FOR EACH ROW EXECUTE FUNCTION app_private.guard_invitation_preferences();


CREATE FUNCTION public.admin_save_invitation_picture(p_id uuid,p_name text,p_image jsonb,p_expected text) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE current_album jsonb;next_album jsonb;record_id uuid:=coalesce(p_id,gen_random_uuid());
BEGIN
 PERFORM app_private.require_permission('settings','edit');
 SELECT invitation_picture_album INTO current_album FROM public.event_settings WHERE id=1 FOR UPDATE;
 IF p_expected IS DISTINCT FROM md5(current_album::text) THEN RAISE EXCEPTION 'Picture album changed; refresh before saving';END IF;
 IF p_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(current_album) x WHERE x->>'id'=p_id::text) THEN RAISE EXCEPTION 'Album picture not found';END IF;
 IF p_image ? 'picture_ref' THEN RAISE EXCEPTION 'Invalid album picture';END IF;
 SELECT coalesce(jsonb_agg(x ORDER BY ord),'[]'::jsonb) INTO next_album FROM jsonb_array_elements(current_album) WITH ORDINALITY a(x,ord) WHERE x->>'id'<>record_id::text;
 IF p_image IS NOT NULL THEN next_album:=next_album||jsonb_build_array(jsonb_build_object('id',record_id,'name',btrim(p_name),'picture',p_image));ELSIF p_id IS NULL THEN RAISE EXCEPTION 'Choose JPEG';END IF;
 UPDATE public.event_settings SET invitation_picture_album=app_private.compact_invitation_album(next_album) WHERE id=1;
END $$;
REVOKE ALL ON FUNCTION public.admin_save_invitation_picture(uuid,text,jsonb,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_save_invitation_picture(uuid,text,jsonb,text) TO authenticated;

-- Venue/session timestamps: current schema only; unknown historical dates stay null.
CREATE FUNCTION app_private.stamp_event_record() RETURNS trigger
 LANGUAGE plpgsql SET search_path TO '' AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  NEW.created_at:=clock_timestamp();
  NEW.updated_at:=NEW.created_at;
 ELSE
  NEW.created_at:=OLD.created_at;
  IF (to_jsonb(NEW)-'created_at'-'updated_at') IS DISTINCT FROM (to_jsonb(OLD)-'created_at'-'updated_at') OR pg_trigger_depth()>1 THEN
   NEW.updated_at:=clock_timestamp();
  ELSE
   NEW.updated_at:=OLD.updated_at;
  END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app_private.stamp_event_record() FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION app_private.stamp_translated_event_record() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE target uuid;
BEGIN
 IF TG_OP='UPDATE' AND (to_jsonb(NEW)-'updated_at'-'updated_by') IS NOT DISTINCT FROM (to_jsonb(OLD)-'updated_at'-'updated_by') THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='venue_translations' THEN
  target:=CASE WHEN TG_OP='DELETE' THEN OLD.venue_id ELSE NEW.venue_id END;
  UPDATE public.event_locations SET updated_at=clock_timestamp() WHERE id=target;
 ELSE
  target:=CASE WHEN TG_OP='DELETE' THEN OLD.session_id ELSE NEW.session_id END;
  UPDATE public.event_sessions SET updated_at=clock_timestamp() WHERE id=target;
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION app_private.stamp_translated_event_record() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER event_locations_timestamps BEFORE INSERT OR UPDATE ON public.event_locations FOR EACH ROW EXECUTE FUNCTION app_private.stamp_event_record();
CREATE TRIGGER event_sessions_timestamps BEFORE INSERT OR UPDATE ON public.event_sessions FOR EACH ROW EXECUTE FUNCTION app_private.stamp_event_record();
CREATE TRIGGER venue_translations_record_timestamp AFTER INSERT OR UPDATE OR DELETE ON public.venue_translations FOR EACH ROW EXECUTE FUNCTION app_private.stamp_translated_event_record();
CREATE TRIGGER session_translations_record_timestamp AFTER INSERT OR UPDATE OR DELETE ON public.session_translations FOR EACH ROW EXECUTE FUNCTION app_private.stamp_translated_event_record();

-- Stable local backup origin is operational metadata, never replaced by a restore.
CREATE TABLE app_private.backup_origin (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 installation_id uuid NOT NULL DEFAULT gen_random_uuid()
);
INSERT INTO app_private.backup_origin(singleton) VALUES(true);
ALTER TABLE app_private.backup_origin ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.backup_origin FROM PUBLIC,anon,authenticated,service_role;

-- The file origin is a comparison hint. Restore validation still checks the complete backup.
CREATE FUNCTION public.admin_backup_restore_options(p_source_installation_id text DEFAULT NULL) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
 PERFORM app_private.require_admin_operation('admin_restore_backup');
 RETURN jsonb_build_object(
  'destination_empty',app_private.occupied_backup_table() IS NULL,
  'destination_unpublished',(SELECT is_published FROM public.event_settings WHERE id=1) IS FALSE,
  'same_installation',coalesce(p_source_installation_id=(SELECT installation_id::text FROM app_private.backup_origin WHERE singleton),false)
 );
END $$;
REVOKE ALL ON FUNCTION public.admin_backup_restore_options(text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.admin_backup_restore_options(text) TO authenticated;

CREATE TABLE app_private.restore_safety_receipts (
 operation text DEFAULT 'replace' NOT NULL CHECK (operation IN ('replace','wipe','clear','planning_restart')),
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 actor uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 session_id uuid NOT NULL,
 source_checksum text NOT NULL,
 destination_state text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE app_private.restore_safety_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.restore_safety_receipts FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION app_private.event_replacement_tables() RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path TO '' AS $$
 SELECT array_agg(t ORDER BY ord) FROM unnest(app_private.backup_tables()) WITH ORDINALITY x(t,ord)
 WHERE t NOT IN ('public.admin_membership_audit','public.admin_invitations','public.admin_invitation_audit','public.backup_restore_audit')
$$;
CREATE FUNCTION app_private.replacement_state() RETURNS text LANGUAGE plpgsql STABLE SET search_path TO '' AS $$
DECLARE data jsonb:='{}';t text;rows jsonb;
BEGIN
 FOREACH t IN ARRAY app_private.backup_tables() LOOP
  EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY to_jsonb(r)::text),''[]''::jsonb) FROM %s r',t) INTO rows;
  data:=data||jsonb_build_object(t,rows);
 END LOOP;
 RETURN encode(sha256(convert_to(data::text,'UTF8')),'hex');
END $$;
CREATE FUNCTION app_private.require_event_replacement(b jsonb) RETURNS void LANGUAGE plpgsql SET search_path TO '' AS $$
BEGIN
 PERFORM app_private.require_permission('full');
 PERFORM app_private.validate_backup(b);
 IF b->'payload'->>'installation_id' IS DISTINCT FROM (SELECT installation_id::text FROM app_private.backup_origin WHERE singleton) THEN RAISE EXCEPTION 'Replacement requires a backup from this installation';END IF;
 IF b->'payload'->'selection'->>'mode'<>'backup' OR NOT (b->'payload'->'selection'->'sections' @> '["venues","households","food","other","wording"]'::jsonb) THEN RAISE EXCEPTION 'Replacement requires a complete Full backup';END IF;
 IF (SELECT is_published FROM public.event_settings WHERE id=1) IS DISTINCT FROM false THEN RAISE EXCEPTION 'Replacement destination must be unpublished';END IF;
END $$;
CREATE FUNCTION app_private.replacement_candidate(b jsonb,restart_planning boolean) RETURNS jsonb LANGUAGE plpgsql SET search_path TO '' AS $$
DECLARE sections text[];
BEGIN
 IF NOT restart_planning THEN
  PERFORM app_private.require_event_replacement(b);
  RETURN b;
 END IF;
 PERFORM app_private.require_permission('full');
 PERFORM app_private.validate_backup(b);
 IF b#>>'{payload,selection,mode}' IS DISTINCT FROM 'template' THEN RAISE EXCEPTION 'Restart planning requires a Partial backup';END IF;
 IF (SELECT is_published FROM public.event_settings WHERE id=1) IS DISTINCT FROM false THEN RAISE EXCEPTION 'Restart planning destination must be unpublished';END IF;
 -- Apply the planning projection even if every eligible section is already selected.
 sections:=ARRAY(SELECT value FROM jsonb_array_elements_text(b#>'{payload,selection,sections}') WHERE value NOT IN ('drafts','code_reservations'));
 IF NOT 'picture_album'=ANY(sections)
   AND jsonb_array_length(b#>'{payload,tables,public.event_settings,0,invitation_picture_album}')>0 THEN
  sections:=array_append(sections,'picture_album');
 END IF;
 RETURN app_private.project_backup(b,'template',sections,false);
END $$;
CREATE FUNCTION app_private.preview_event_replacement(p_backup jsonb,restart_planning boolean) RETURNS jsonb LANGUAGE plpgsql SET search_path TO '' AS $$
DECLARE candidate jsonb;report jsonb;state text;current_counts jsonb;preserved text[];
BEGIN
 candidate:=app_private.replacement_candidate(p_backup,restart_planning);
 report:=app_private.validate_backup(candidate);
 PERFORM pg_advisory_xact_lock(19421,7744);
 state:=app_private.replacement_state();
 current_counts:=app_private.backup_counts();
 preserved:=ARRAY(SELECT t FROM unnest(app_private.backup_tables()) t
  WHERE NOT t=ANY(app_private.event_replacement_tables()) OR (restart_planning AND t='app_private.invitation_code_registry'));
 BEGIN
  PERFORM app_private.restore_backup_data(candidate,true,false,restart_planning);
  RAISE EXCEPTION USING ERRCODE='P0199',MESSAGE='replacement_preview_rollback';
 EXCEPTION WHEN SQLSTATE 'P0199' THEN RETURN report||jsonb_build_object('can_restore',true,'destination_state',state,'current_counts',current_counts,'preserved_tables',preserved);
 WHEN OTHERS THEN RETURN report||jsonb_build_object('can_restore',false,'reason',SQLERRM);
 END;
END $$;
CREATE FUNCTION app_private.prepare_event_replacement(p_backup jsonb,p_expected_state text,restart_planning boolean) RETURNS jsonb LANGUAGE plpgsql SET search_path TO '' AS $$
DECLARE token uuid;state text;safety_backup jsonb;t text;
 operation text:=CASE WHEN restart_planning THEN 'planning_restart' ELSE 'replace' END;
BEGIN
 PERFORM app_private.replacement_candidate(p_backup,restart_planning);
 PERFORM pg_advisory_xact_lock(19421,7744);
 FOREACH t IN ARRAY app_private.backup_tables() LOOP EXECUTE format('LOCK TABLE %s IN SHARE MODE',t::regclass);END LOOP;
 state:=app_private.replacement_state();
 IF state IS DISTINCT FROM p_expected_state THEN RAISE EXCEPTION 'Destination changed; validate the backup again';END IF;
 safety_backup:=app_private.seal_backup(app_private.backup_payload());
 IF restart_planning THEN PERFORM app_private.validate_backup(safety_backup);END IF;
 DELETE FROM app_private.restore_safety_receipts WHERE created_at<clock_timestamp()-interval '30 minutes';
 INSERT INTO app_private.restore_safety_receipts(actor,session_id,source_checksum,destination_state,operation)
 VALUES(auth.uid(),(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'session_id')::uuid,p_backup->>'checksum',state,operation) RETURNING id INTO token;
 RETURN jsonb_build_object('token',token,'safety_backup',safety_backup,'destination_state',state);
END $$;
CREATE FUNCTION app_private.apply_event_replacement(p_backup jsonb,p_confirmation text,p_safety_token uuid,restart_planning boolean) RETURNS jsonb LANGUAGE plpgsql SET search_path TO '' AS $$
DECLARE receipt app_private.restore_safety_receipts%ROWTYPE;candidate jsonb;result jsonb;t text;
 expected_operation text:=CASE WHEN restart_planning THEN 'planning_restart' ELSE 'replace' END;
 confirmation_prefix text:=CASE WHEN restart_planning THEN 'RESTART ' ELSE 'REPLACE ' END;
BEGIN
 candidate:=app_private.replacement_candidate(p_backup,restart_planning);
 IF p_confirmation IS DISTINCT FROM confirmation_prefix||coalesce(candidate#>>'{payload,tables,public.event_settings,0,event_name}','') THEN
  RAISE EXCEPTION USING MESSAGE=CASE WHEN restart_planning THEN 'Type RESTART followed by the source event name' ELSE 'Type REPLACE followed by the source event name' END;
 END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 FOREACH t IN ARRAY app_private.backup_tables() LOOP EXECUTE format('LOCK TABLE %s IN ACCESS EXCLUSIVE MODE',t::regclass);END LOOP;
 SELECT * INTO receipt FROM app_private.restore_safety_receipts WHERE id=p_safety_token AND operation=expected_operation AND actor=auth.uid() AND session_id=(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'session_id')::uuid FOR UPDATE;
 IF NOT FOUND OR receipt.created_at<clock_timestamp()-interval '30 minutes' OR receipt.source_checksum IS DISTINCT FROM p_backup->>'checksum' THEN
  RAISE EXCEPTION USING MESSAGE=CASE WHEN restart_planning THEN 'Download a fresh safety backup before restarting planning' ELSE 'Download a fresh safety backup before replacement' END;
 END IF;
 IF receipt.destination_state IS DISTINCT FROM app_private.replacement_state() THEN RAISE EXCEPTION 'Destination changed; validate the backup again';END IF;
 result:=app_private.restore_backup_data(candidate,true,false,restart_planning);
 DELETE FROM app_private.restore_safety_receipts WHERE id=p_safety_token;
 IF restart_planning THEN RETURN result||jsonb_build_object('planning_restarted',true,'current_access_preserved',true);END IF;
 RETURN result||jsonb_build_object('event_data_replaced',true,'current_access_preserved',true);
END $$;
CREATE FUNCTION public.admin_preview_event_replacement(p_backup jsonb) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $$
 SELECT app_private.preview_event_replacement(p_backup,false)
$$;
CREATE FUNCTION public.admin_prepare_event_replacement(p_backup jsonb,p_expected_state text) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $$
 SELECT app_private.prepare_event_replacement(p_backup,p_expected_state,false)
$$;
CREATE FUNCTION public.admin_replace_event_data(p_backup jsonb,p_confirmation text,p_safety_token uuid) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $$
 SELECT app_private.apply_event_replacement(p_backup,p_confirmation,p_safety_token,false)
$$;
CREATE FUNCTION public.admin_preview_planning_restart(p_backup jsonb) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $$
 SELECT app_private.preview_event_replacement(p_backup,true)
$$;
CREATE FUNCTION public.admin_prepare_planning_restart(p_backup jsonb,p_expected_state text) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $$
 SELECT app_private.prepare_event_replacement(p_backup,p_expected_state,true)
$$;
CREATE FUNCTION public.admin_restart_planning(p_backup jsonb,p_confirmation text,p_safety_token uuid) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $$
 SELECT app_private.apply_event_replacement(p_backup,p_confirmation,p_safety_token,true)
$$;
REVOKE ALL ON FUNCTION app_private.event_replacement_tables(),app_private.replacement_state(),app_private.require_event_replacement(jsonb),
 app_private.replacement_candidate(jsonb,boolean),app_private.preview_event_replacement(jsonb,boolean),
 app_private.prepare_event_replacement(jsonb,text,boolean),app_private.apply_event_replacement(jsonb,text,uuid,boolean)
 FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.admin_preview_event_replacement(jsonb),public.admin_prepare_event_replacement(jsonb,text),public.admin_replace_event_data(jsonb,text,uuid),
 public.admin_preview_planning_restart(jsonb),public.admin_prepare_planning_restart(jsonb,text),public.admin_restart_planning(jsonb,text,uuid)
 FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.admin_preview_event_replacement(jsonb),public.admin_prepare_event_replacement(jsonb,text),public.admin_replace_event_data(jsonb,text,uuid),
 public.admin_preview_planning_restart(jsonb),public.admin_prepare_planning_restart(jsonb,text),public.admin_restart_planning(jsonb,text,uuid)
 TO authenticated;

REVOKE ALL ON FUNCTION app_private.restore_backup_data(jsonb,boolean,boolean,boolean) FROM PUBLIC,anon,authenticated,service_role;

-- BEGIN GENERATED PLACEHOLDER CONTRACT
CREATE FUNCTION app_private.valid_placeholder_text(value text, scope text DEFAULT 'invitation') RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path TO '' AS $$
DECLARE names text[]:=CASE scope WHEN 'event' THEN ARRAY['event_name','event_date','event_time','event_timezone','organizer_name','organizer_email','organizer_phone','rsvp_deadline','food_deadline','food_stage']::text[] WHEN 'venue' THEN ARRAY['event_name','event_date','event_time','event_timezone','organizer_name','organizer_email','organizer_phone','rsvp_deadline','food_deadline','food_stage','household_name','guest_names','guest_count','invited_sessions','invited_venues','invitation_link','rsvp_status','unanswered_guest_count','venue_name','venue_address','venue_map_link']::text[] WHEN 'delivery' THEN ARRAY['event_name','event_date','event_time','event_timezone','organizer_name','organizer_email','organizer_phone','rsvp_deadline','food_deadline','food_stage','household_name','guest_names','guest_count','invited_sessions','invited_venues','invitation_link','rsvp_status','unanswered_guest_count','venue_name','venue_address','venue_map_link','session_name','session_date','session_start','session_end','session_timezone','contact_salutation']::text[] ELSE ARRAY['event_name','event_date','event_time','event_timezone','organizer_name','organizer_email','organizer_phone','rsvp_deadline','food_deadline','food_stage','household_name','guest_names','guest_count','invited_sessions','invited_venues','invitation_link','rsvp_status','unanswered_guest_count','venue_name','venue_address','venue_map_link','session_name','session_date','session_start','session_end','session_timezone']::text[] END; item text[]; rest text:=coalesce(value,'');
BEGIN
 IF length(rest)>12000 THEN RETURN false;END IF;
 FOR item IN SELECT regexp_matches(rest,'\{([a-z][a-z0-9_]*)(:([+-][0-9]{1,3}))?\}','g') LOOP
  IF NOT item[1]=ANY(names) OR (item[3] IS NOT NULL AND (NOT item[1]=ANY(ARRAY['rsvp_deadline','food_deadline','event_date','session_date']::text[]) OR abs(item[3]::integer)>366)) THEN RETURN false;END IF;
 END LOOP;
 RETURN regexp_replace(rest,'\{([a-z][a-z0-9_]*)(:([+-][0-9]{1,3}))?\}','','g') !~ '[{}]';
END $$;
REVOKE ALL ON FUNCTION app_private.valid_placeholder_text(text,text) FROM PUBLIC,anon,authenticated,service_role;
-- END GENERATED PLACEHOLDER CONTRACT


ALTER TABLE public.message_templates ADD CONSTRAINT message_templates_context_venue_id_fkey FOREIGN KEY (context_venue_id) REFERENCES public.event_locations(id) ON DELETE SET NULL;
ALTER TABLE public.message_templates ADD CONSTRAINT message_templates_context_session_id_fkey FOREIGN KEY (context_session_id) REFERENCES public.event_sessions(id) ON DELETE SET NULL;

CREATE FUNCTION app_private.invitation_templates() RETURNS jsonb LANGUAGE sql STABLE SET search_path TO '' AS $$
 SELECT coalesce(jsonb_agg(app_private.expand_invitation_template(document)
   ORDER BY document->>'name',document->>'id'),'[]'::jsonb)
 FROM app_private.invitation_template_documents(NULL) document
$$;
CREATE FUNCTION app_private.invitation_template(p_id uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path TO '' AS $$
 SELECT app_private.expand_invitation_template(document)
 FROM app_private.invitation_template_documents(p_id) document WHERE p_id IS NOT NULL
$$;
CREATE FUNCTION app_private.valid_template_channels(value text[]) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO '' AS $$
 SELECT coalesce(cardinality(value) BETWEEN 1 AND 5 AND array_ndims(value)=1 AND array_position(value,NULL) IS NULL
  AND value<@ARRAY['email','messages','sms','whatsapp','manual']::text[] AND cardinality(value)=(SELECT count(DISTINCT item) FROM unnest(value) item),false)
$$;

-- Overview matches the effective household service and explicit template language tags.
-- The caller holds the delivery/administration lock so creation and template edits are serialized.
CREATE FUNCTION app_private.matches_bulk_draft_template(
 h public.households,p_channel text,p_template_id uuid,p_template_revision uuid
) RETURNS boolean LANGUAGE plpgsql STABLE SET search_path TO '' AS $$
DECLARE contact public.household_contacts;guest public.guests;service text;match_count integer;match_id uuid;match_revision uuid;
BEGIN
 SELECT * INTO contact FROM public.household_contacts
 WHERE household_id=h.id AND is_household_primary IS TRUE AND archived_at IS NULL;
 SELECT g.* INTO guest FROM public.guests g JOIN public.households source ON source.id=g.household_id
 WHERE g.id=h.primary_guest_id AND NOT g.is_child AND g.archived_at IS NULL AND source.archived_at IS NULL;

 IF contact.id IS NOT NULL THEN
  service:=CASE
   WHEN contact.contact_type='email' THEN 'email'
   WHEN contact.contact_type='phone' AND contact.preferred_method IN ('sms','whatsapp') THEN contact.preferred_method
   WHEN contact.contact_type='phone' AND contact.preferred_method IS NULL THEN 'messages'
   ELSE 'manual'
  END;
 ELSE
  service:=CASE
   WHEN guest.preferred_contact_method='email' AND nullif(guest.email,'') IS NOT NULL THEN 'email'
   WHEN nullif(guest.mobile,'') IS NOT NULL AND guest.preferred_contact_method IN ('sms','whatsapp') THEN guest.preferred_contact_method
   WHEN nullif(guest.mobile,'') IS NOT NULL AND guest.preferred_contact_method IS NULL THEN 'messages'
   WHEN nullif(guest.mobile,'') IS NULL AND guest.preferred_contact_method IS NULL AND nullif(guest.email,'') IS NOT NULL THEN 'email'
   ELSE 'manual'
  END;
 END IF;
 IF p_channel IS DISTINCT FROM (CASE service WHEN 'messages' THEN 'sms' ELSE service END) THEN RETURN false;END IF;

 -- Consistent with the template projection, group the version rows before counting matches.
 SELECT count(*),min(id)::uuid,min(revision)::uuid INTO match_count,match_id,match_revision
 FROM (
  SELECT substring(template_key FROM 12) AS id,min(id::text) AS revision
  FROM public.message_templates WHERE template_key LIKE 'invitation:%' AND is_active
  GROUP BY template_key
  HAVING min(to_jsonb(delivery_channels)::text)::jsonb ? service
     AND min(to_jsonb(delivery_language_tags)::text)::jsonb ? h.language
  LIMIT 2
 ) matching;
 RETURN match_count=1 AND match_id IS NOT DISTINCT FROM p_template_id AND match_revision IS NOT DISTINCT FROM p_template_revision;
END $$;
REVOKE ALL ON FUNCTION app_private.matches_bulk_draft_template(public.households,text,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.admin_delete_invitation_template(p_id uuid,p_expected jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
 PERFORM app_private.require_permission('settings','edit');PERFORM pg_advisory_xact_lock(19421,7744);
 IF app_private.invitation_template(p_id) IS NULL OR app_private.invitation_template(p_id) IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'Template changed; reload before deleting';END IF;
 DELETE FROM public.message_templates WHERE template_key='invitation:'||p_id::text;
END $$;
ALTER TABLE public.message_templates ADD CONSTRAINT template_content_options_check CHECK (content_options IS NULL OR (cardinality(content_options) BETWEEN 1 AND 4 AND array_ndims(content_options)=1 AND array_position(content_options,NULL) IS NULL AND content_options<@ARRAY['subject','message','shortMessage','picture']::text[]));
ALTER TABLE public.message_templates ADD CONSTRAINT template_short_body_check CHECK (short_body IS NULL OR (length(short_body)<=4000 AND short_body !~ E'[\r\n]' AND app_private.valid_placeholder_text(short_body,'delivery') AND (NOT coalesce('shortMessage'=ANY(content_options),false) OR strpos(short_body,'{invitation_link}')>0)));
ALTER TABLE public.message_templates ADD CONSTRAINT template_delivery_language_tags_check CHECK (
 delivery_language_tags IS NULL OR (template_key LIKE 'invitation:%' AND (
  cardinality(delivery_language_tags)=0 OR
  (array_ndims(delivery_language_tags)=1 AND array_position(delivery_language_tags,NULL) IS NULL)
 ))
);
ALTER TABLE public.message_templates ADD CONSTRAINT named_invitation_template_check CHECK (
 (template_key NOT LIKE 'invitation:%' AND template_key<>'invitation' AND template_name IS NULL AND delivery_channels IS NULL)
 OR (template_key ~ '^invitation:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' AND channel='manual'
  AND template_name IS NOT NULL AND length(btrim(template_name)) BETWEEN 1 AND 120 AND app_private.valid_template_channels(delivery_channels))
);
REVOKE ALL ON FUNCTION app_private.invitation_templates(),app_private.invitation_template(uuid),app_private.valid_template_channels(text[]) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.admin_save_invitation_template(uuid,jsonb,jsonb),public.admin_delete_invitation_template(uuid,jsonb) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.admin_save_invitation_template(uuid,jsonb,jsonb),public.admin_delete_invitation_template(uuid,jsonb) TO authenticated;

CREATE FUNCTION app_private.guest_interface_defaults(e public.event_settings,p_mode text) RETURNS jsonb LANGUAGE sql STABLE SET search_path TO '' AS $$
 SELECT jsonb_build_object('guest_show_titles',NULL,'guest_title_visibility',CASE WHEN p_mode='phone' THEN (SELECT coalesce(jsonb_object_agg(language_code,false),'{}') FROM public.event_languages) ELSE e.guest_title_visibility END,'show_repeated_surname',e.show_repeated_surname,'guest_name_layout',CASE WHEN p_mode='phone' THEN 'above' ELSE 'inline' END,'guest_design',e.guest_design,'guest_background',e.guest_background,'guest_theme_toggle',e.guest_theme_toggle,'guest_theme_default',e.guest_theme_default,'notification_preferences',e.notification_preferences)||coalesce(e.guest_interface_modes->p_mode,'{}')||jsonb_build_object('guest_title_visibility',(CASE WHEN p_mode='phone' THEN (SELECT coalesce(jsonb_object_agg(language_code,false),'{}') FROM public.event_languages) ELSE e.guest_title_visibility END)||coalesce(e.guest_interface_modes->p_mode->'guest_title_visibility','{}'))
$$;
CREATE FUNCTION app_private.validate_guest_interface_modes(value jsonb,p_languages text[] DEFAULT NULL) RETURNS void LANGUAGE plpgsql SET search_path TO '' AS $$
DECLARE m record;k record;
BEGIN
 IF jsonb_typeof(value) IS DISTINCT FROM 'object' OR value-ARRAY['phone','wide','collapse_completed_responses']<>'{}' THEN RAISE EXCEPTION 'Invalid guest interface modes';END IF;
 IF value ? 'collapse_completed_responses' AND jsonb_typeof(value->'collapse_completed_responses') IS DISTINCT FROM 'boolean' THEN
  RAISE EXCEPTION 'Invalid response display setting';
 END IF;
 FOR m IN SELECT * FROM jsonb_each(value-'collapse_completed_responses') LOOP
 IF jsonb_typeof(m.value) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid guest interface mode';END IF;
 FOR k IN SELECT * FROM jsonb_each(m.value) LOOP
 CASE k.key
 WHEN 'guest_title_visibility' THEN IF jsonb_typeof(k.value) IS DISTINCT FROM 'object' OR EXISTS(SELECT 1 FROM jsonb_each(k.value) x WHERE jsonb_typeof(x.value)<>'boolean' OR NOT x.key=ANY(coalesce(p_languages,ARRAY(SELECT language_code FROM public.event_languages)))) THEN RAISE EXCEPTION 'Invalid title languages';END IF;
 WHEN 'guest_show_titles','show_repeated_surname','guest_theme_toggle' THEN IF jsonb_typeof(k.value) IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'Invalid guest interface choice';END IF;
 WHEN 'guest_name_layout' THEN IF k.value NOT IN ('"above"','"inline"') THEN RAISE EXCEPTION 'Invalid guest name layout';END IF;
 WHEN 'guest_theme_default' THEN IF k.value NOT IN ('"system"','"light"','"dark"') THEN RAISE EXCEPTION 'Invalid guest appearance';END IF;
 WHEN 'guest_design' THEN IF NOT app_private.valid_guest_design(nullif(k.value,'null'::jsonb)) THEN RAISE EXCEPTION 'Invalid guest design';END IF;
 WHEN 'guest_background' THEN IF k.value<>'null' THEN PERFORM app_private.validate_private_jpeg(k.value);END IF;
 WHEN 'notification_preferences' THEN IF NOT app_private.valid_notification_preferences(nullif(k.value,'null'::jsonb)) THEN RAISE EXCEPTION 'Invalid status message preferences';END IF;
 ELSE RAISE EXCEPTION 'Unknown guest interface option';END CASE;
 END LOOP;END LOOP;
END $$;
CREATE FUNCTION app_private.guard_guest_interface_modes() RETURNS trigger LANGUAGE plpgsql SET search_path TO '' AS $$
BEGIN
 IF TG_OP='UPDATE' AND current_user IN ('anon','authenticated') AND NEW.guest_interface_modes IS DISTINCT FROM OLD.guest_interface_modes THEN RAISE EXCEPTION 'Use the guest interface editor' USING ERRCODE='42501';END IF;
 PERFORM app_private.validate_guest_interface_modes(NEW.guest_interface_modes);RETURN NEW;
END $$;
CREATE TRIGGER guard_guest_interface_modes BEFORE INSERT OR UPDATE OF guest_interface_modes ON public.event_settings FOR EACH ROW EXECUTE FUNCTION app_private.guard_guest_interface_modes();
CREATE FUNCTION public.admin_save_guest_interface(p_mode text,p_values jsonb,p_expected jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE e public.event_settings%ROWTYPE;effective jsonb;k text;
BEGIN
 PERFORM app_private.require_permission('settings','edit');PERFORM pg_advisory_xact_lock(19421,7744);
 IF p_mode IS NULL OR p_mode NOT IN ('phone','wide') OR jsonb_typeof(p_values) IS DISTINCT FROM 'object' OR jsonb_typeof(p_expected) IS DISTINCT FROM 'object' OR p_values='{}' THEN RAISE EXCEPTION 'Invalid guest interface update';END IF;
 PERFORM app_private.validate_guest_interface_modes(jsonb_build_object(p_mode,p_values));
 SELECT * INTO STRICT e FROM public.event_settings WHERE id=1 FOR UPDATE;effective:=app_private.guest_interface_defaults(e,p_mode);
 FOR k IN SELECT jsonb_object_keys(p_values) LOOP
 IF NOT p_expected ? k OR (effective->k) IS DISTINCT FROM (p_expected->k) THEN RAISE EXCEPTION 'Guest interface changed; reload before saving';END IF;
 IF k IN ('guest_show_titles','guest_title_visibility') AND p_values->k IS DISTINCT FROM effective->k THEN PERFORM app_private.require_permission('languages','edit');END IF;
 END LOOP;
 UPDATE public.event_settings SET guest_interface_modes=jsonb_set(guest_interface_modes,ARRAY[p_mode],coalesce(guest_interface_modes->p_mode,'{}')||p_values) WHERE id=1;
END $$;
CREATE FUNCTION public.admin_save_response_display(
 p_collapse_completed_responses boolean,p_expected_collapse_completed_responses boolean
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
 PERFORM app_private.require_permission('settings','edit');
 IF p_collapse_completed_responses IS NULL OR p_expected_collapse_completed_responses IS NULL THEN
  RAISE EXCEPTION 'Invalid response display setting';
 END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 UPDATE public.event_settings
 SET guest_interface_modes=jsonb_set(guest_interface_modes,ARRAY['collapse_completed_responses'],to_jsonb(p_collapse_completed_responses))
 WHERE id=1 AND coalesce((guest_interface_modes->>'collapse_completed_responses')::boolean,true)=p_expected_collapse_completed_responses;
 IF NOT FOUND THEN RAISE EXCEPTION 'Guest interface changed; reload before saving';END IF;
 RETURN p_collapse_completed_responses;
END $$;
CREATE FUNCTION app_private.public_guest_interface_modes(value jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path TO '' AS $$
 SELECT coalesce(jsonb_object_agg(key,CASE WHEN v ? 'notification_preferences' THEN v||jsonb_build_object('notification_preferences',jsonb_build_object('guest',v->'notification_preferences'->'guest')) ELSE v END),'{}') FROM jsonb_each(value) x(key,v)
 WHERE key IN ('phone','wide')
$$;
REVOKE ALL ON FUNCTION app_private.guest_interface_defaults(public.event_settings,text),app_private.validate_guest_interface_modes(jsonb,text[]),app_private.guard_guest_interface_modes(),app_private.public_guest_interface_modes(jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.admin_save_guest_interface(text,jsonb,jsonb),public.admin_save_response_display(boolean,boolean) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.admin_save_guest_interface(text,jsonb,jsonb),public.admin_save_response_display(boolean,boolean) TO authenticated;

CREATE FUNCTION app_private.require_wipe(b jsonb) RETURNS void LANGUAGE plpgsql SET search_path TO '' AS $$
BEGIN
 PERFORM app_private.require_permission('full');PERFORM app_private.validate_backup(b);
 IF b->'payload'->'selection'->>'mode'<>'backup' OR NOT (b->'payload'->'selection'->'sections' @> '["venues","households","food","other","wording"]'::jsonb) THEN RAISE EXCEPTION 'Wipe requires a complete Full backup';END IF;
 IF (SELECT is_published FROM public.event_settings WHERE id=1) IS DISTINCT FROM false THEN RAISE EXCEPTION 'Wipe destination must be unpublished';END IF;
END $$;
CREATE FUNCTION app_private.wipe_state() RETURNS text LANGUAGE sql STABLE SET search_path TO '' AS $$
 SELECT encode(sha256(convert_to(app_private.replacement_state()||coalesce((SELECT jsonb_agg(to_jsonb(a) ORDER BY user_id)::text FROM public.admins a),'[]')||(SELECT installation_id::text FROM app_private.backup_origin WHERE singleton),'UTF8')),'hex')
$$;
CREATE FUNCTION public.admin_preview_wipe(p_backup jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE report jsonb;state text;result jsonb;counts jsonb;
BEGIN
 PERFORM app_private.require_wipe(p_backup);PERFORM pg_advisory_xact_lock(42319,11);PERFORM pg_advisory_xact_lock(19421,7744);LOCK TABLE public.admins IN SHARE ROW EXCLUSIVE MODE;
 report:=app_private.validate_backup(p_backup);state:=app_private.wipe_state();counts:=app_private.backup_counts();
 BEGIN
 result:=app_private.restore_backup_data(p_backup,true,true);
 RAISE EXCEPTION USING ERRCODE='P0199',MESSAGE='wipe_preview_rollback';
 EXCEPTION WHEN SQLSTATE 'P0199' THEN RETURN report||jsonb_build_object('can_restore',true,'destination_state',state,'current_counts',counts,'preserves_current_admin',true,'disables_other_admins',true);
 WHEN OTHERS THEN RETURN report||jsonb_build_object('can_restore',false,'reason',SQLERRM);
 END;
END $$;
CREATE FUNCTION public.admin_prepare_wipe(p_backup jsonb,p_expected_state text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE token uuid;state text;candidate jsonb;t text;
BEGIN
 PERFORM app_private.require_wipe(p_backup);PERFORM pg_advisory_xact_lock(42319,11);PERFORM pg_advisory_xact_lock(19421,7744);LOCK TABLE public.admins IN SHARE ROW EXCLUSIVE MODE;
 FOREACH t IN ARRAY app_private.backup_tables() LOOP EXECUTE format('LOCK TABLE %s IN SHARE MODE',t::regclass);END LOOP;
 state:=app_private.wipe_state();IF state IS DISTINCT FROM p_expected_state THEN RAISE EXCEPTION 'Destination changed; validate the backup again';END IF;
 candidate:=app_private.seal_backup(app_private.backup_payload());
 DELETE FROM app_private.restore_safety_receipts WHERE created_at<clock_timestamp()-interval '30 minutes';
 INSERT INTO app_private.restore_safety_receipts(actor,session_id,source_checksum,destination_state,operation) VALUES(auth.uid(),(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'session_id')::uuid,p_backup->>'checksum',state,'wipe') RETURNING id INTO token;
 RETURN jsonb_build_object('token',token,'safety_backup',candidate,'destination_state',state);
END $$;
CREATE FUNCTION public.admin_wipe_restore(p_backup jsonb,p_confirmation text,p_safety_token uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE receipt app_private.restore_safety_receipts%ROWTYPE;result jsonb;t text;
BEGIN
 PERFORM app_private.require_wipe(p_backup);
 IF p_confirmation IS DISTINCT FROM 'WIPE '||coalesce(p_backup->'payload'->'tables'->'public.event_settings'->0->>'event_name','') THEN RAISE EXCEPTION 'Type WIPE followed by the source event name';END IF;
 PERFORM pg_advisory_xact_lock(42319,11);PERFORM pg_advisory_xact_lock(19421,7744);LOCK TABLE public.admins IN SHARE ROW EXCLUSIVE MODE;
 FOREACH t IN ARRAY app_private.backup_tables() LOOP EXECUTE format('LOCK TABLE %s IN ACCESS EXCLUSIVE MODE',t::regclass);END LOOP;
 SELECT * INTO receipt FROM app_private.restore_safety_receipts WHERE id=p_safety_token AND actor=auth.uid() AND session_id=(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'session_id')::uuid AND operation='wipe' FOR UPDATE;
 IF NOT FOUND OR receipt.created_at<clock_timestamp()-interval '30 minutes' OR receipt.source_checksum IS DISTINCT FROM p_backup->>'checksum' THEN RAISE EXCEPTION 'Download a fresh safety backup before replacement';END IF;
 IF receipt.destination_state IS DISTINCT FROM app_private.wipe_state() THEN RAISE EXCEPTION 'Destination changed; validate the backup again';END IF;
 result:=app_private.restore_backup_data(p_backup,true,true);DELETE FROM app_private.restore_safety_receipts WHERE id=p_safety_token;
 RETURN result||jsonb_build_object('application_data_replaced',true,'current_access_preserved',true,'other_administrators_disabled',true);
END $$;
REVOKE ALL ON FUNCTION app_private.require_wipe(jsonb),app_private.wipe_state() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.admin_preview_wipe(jsonb),public.admin_prepare_wipe(jsonb,text),public.admin_wipe_restore(jsonb,text,uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.admin_preview_wipe(jsonb),public.admin_prepare_wipe(jsonb,text),public.admin_wipe_restore(jsonb,text,uuid) TO authenticated;


-- Retire only an unsent draft; audit rows and message snapshots remain available.
CREATE FUNCTION public.admin_delete_delivery_draft(p_id uuid,p_expected_revision integer) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE q public.invitation_send_queue%ROWTYPE;
BEGIN
 PERFORM app_private.require_permission('invites','edit');PERFORM pg_advisory_xact_lock(19421,7744);
 SELECT * INTO q FROM public.invitation_send_queue WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR q.revision IS DISTINCT FROM p_expected_revision THEN RAISE EXCEPTION 'Delivery changed; refresh and try again';END IF;
 IF q.status<>'draft' OR EXISTS(SELECT 1 FROM public.invitation_deliveries WHERE queue_id=q.id) OR EXISTS(SELECT 1 FROM public.invitation_delivery_audit WHERE queue_id=q.id AND action IN ('share_handoff_completed','confirmed_sent','sent','draft_deleted')) THEN RAISE EXCEPTION 'Only unsent drafts can be deleted';END IF;
 UPDATE public.invitation_send_queue SET status='cancelled',revision=revision+1,updated_at=clock_timestamp() WHERE id=q.id;
 INSERT INTO public.invitation_delivery_audit(queue_id,actor_user_id,action,previous_value,new_value) SELECT q.id,auth.uid(),'draft_deleted',to_jsonb(q)-'invitation_code_snapshot',to_jsonb(n)-'invitation_code_snapshot' FROM public.invitation_send_queue n WHERE n.id=q.id;
END $$;
REVOKE ALL ON FUNCTION public.admin_delete_delivery_draft(uuid,integer) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.admin_delete_delivery_draft(uuid,integer) TO authenticated;


-- BEGIN SHORTCUTS PHASE A
-- Phase A: durable Shortcuts outcomes are distinct from operator-confirmed Sent.
-- Queue snapshots remain the sole copy of recipient, text and private JPEG data.
ALTER TABLE public.invitation_send_queue
 ADD COLUMN handed_to_shortcuts_at timestamptz,
 ADD COLUMN shortcuts_processed_at timestamptz,
 ADD COLUMN verified_sent_at timestamptz,
 ADD COLUMN shortcuts_error text,
 ADD COLUMN shortcuts_attempt_id uuid,
 ADD COLUMN shortcuts_batch_id uuid;

CREATE TABLE public.invitation_shortcut_batches (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 mode text NOT NULL CHECK(mode IN ('live','dry_run','live_test')),
 created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires_at timestamptz NOT NULL,
 revoked_at timestamptz
);
CREATE TABLE public.invitation_shortcut_items (
 batch_id uuid NOT NULL REFERENCES public.invitation_shortcut_batches(id) ON DELETE RESTRICT,
 queue_id uuid NOT NULL REFERENCES public.invitation_send_queue(id) ON DELETE RESTRICT,
 ordinal integer NOT NULL CHECK(ordinal BETWEEN 1 AND 10),
 expected_revision integer NOT NULL CHECK(expected_revision>0),
 PRIMARY KEY(batch_id,queue_id), UNIQUE(batch_id,ordinal)
);
CREATE TABLE public.invitation_shortcut_attempts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 batch_id uuid NOT NULL,
 queue_id uuid NOT NULL,
 attempt_number integer NOT NULL CHECK(attempt_number>0),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','claimed','processed','partial','failed','unknown','skipped')),
 claim_id uuid UNIQUE,
 started_at timestamptz,
 completed_at timestamptz,
 text_processed boolean NOT NULL DEFAULT false,
 photo_processed boolean NOT NULL DEFAULT false,
 error_stage text CHECK(error_stage IN ('claim','text','photo','device','callback','unknown')),
 error_message text CHECK(length(error_message)<=240),
 result_event_id uuid UNIQUE,
 result_hash text CHECK(result_hash ~ '^[0-9a-f]{64}$'),
 FOREIGN KEY(batch_id,queue_id) REFERENCES public.invitation_shortcut_items(batch_id,queue_id) ON DELETE RESTRICT,
 UNIQUE(batch_id,queue_id), UNIQUE(queue_id,attempt_number),
 CHECK((result_event_id IS NULL)=(result_hash IS NULL))
);
CREATE INDEX invitation_shortcut_items_queue_idx ON public.invitation_shortcut_items(queue_id);
CREATE INDEX invitation_shortcut_attempts_queue_idx ON public.invitation_shortcut_attempts(queue_id,attempt_number DESC);
ALTER TABLE public.invitation_shortcut_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invitation_shortcut_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invitation_shortcut_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.invitation_shortcut_batches,public.invitation_shortcut_items,public.invitation_shortcut_attempts FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.invitation_shortcut_batches,public.invitation_shortcut_items,public.invitation_shortcut_attempts TO authenticated;
CREATE POLICY shortcut_batches_read ON public.invitation_shortcut_batches FOR SELECT TO authenticated USING(public.admin_has_permission('invites'));
CREATE POLICY shortcut_items_read ON public.invitation_shortcut_items FOR SELECT TO authenticated USING(public.admin_has_permission('invites'));
CREATE POLICY shortcut_attempts_read ON public.invitation_shortcut_attempts FOR SELECT TO authenticated USING(public.admin_has_permission('invites'));

-- Runtime secrets and leases are deliberately absent from application backups.
CREATE TABLE app_private.shortcut_runtime (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 generation uuid NOT NULL DEFAULT gen_random_uuid(),
 enabled boolean NOT NULL DEFAULT false,
 test_enabled boolean NOT NULL DEFAULT false,
 test_household_ids uuid[] NOT NULL DEFAULT '{}',
 test_phones text[] NOT NULL DEFAULT '{}',
 show_database_connection boolean NOT NULL DEFAULT false
);
INSERT INTO app_private.shortcut_runtime(singleton) VALUES(true);
CREATE TABLE app_private.invitation_shortcut_capabilities (
 batch_id uuid PRIMARY KEY REFERENCES public.invitation_shortcut_batches(id) ON DELETE CASCADE,
 token_hash text NOT NULL UNIQUE CHECK(token_hash ~ '^[0-9a-f]{64}$'),
 creator_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 session_id uuid NOT NULL,
 installation_id uuid NOT NULL,
 generation uuid NOT NULL,
 expires_at timestamptz NOT NULL,
 scopes text[] NOT NULL DEFAULT ARRAY['manifest','image','claim','results']
);
CREATE TABLE app_private.invitation_shortcut_leases (
 attempt_id uuid PRIMARY KEY REFERENCES public.invitation_shortcut_attempts(id) ON DELETE CASCADE,
 expires_at timestamptz NOT NULL
);
CREATE TABLE app_private.shortcut_rate_limits (
 subject_id uuid NOT NULL,
 bucket text NOT NULL CHECK(bucket IN ('create','manifest','image','claim','results')),
 period_start timestamptz NOT NULL,
 request_count integer NOT NULL CHECK(request_count>0),
 PRIMARY KEY(subject_id,bucket,period_start)
);
ALTER TABLE app_private.shortcut_runtime ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.invitation_shortcut_capabilities ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.invitation_shortcut_leases ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.shortcut_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.shortcut_runtime,app_private.invitation_shortcut_capabilities,app_private.invitation_shortcut_leases,app_private.shortcut_rate_limits FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION app_private.revoke_shortcut_capabilities() RETURNS void LANGUAGE plpgsql SET search_path TO '' AS $$
BEGIN
 -- Use non-null keys to clear every row with safeupdate enabled.
 DELETE FROM app_private.invitation_shortcut_capabilities WHERE batch_id IS NOT NULL;
 DELETE FROM app_private.invitation_shortcut_leases WHERE attempt_id IS NOT NULL;
 DELETE FROM app_private.shortcut_rate_limits WHERE subject_id IS NOT NULL;
 DELETE FROM app_private.shortcut_gateway_rate_limits WHERE key_hash IS NOT NULL;
 UPDATE app_private.shortcut_runtime SET generation=gen_random_uuid(),enabled=false,test_enabled=false,test_household_ids='{}',test_phones='{}' WHERE singleton;
END $$;
REVOKE ALL ON FUNCTION app_private.revoke_shortcut_capabilities() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION app_private.shortcut_limit(p_subject uuid,p_bucket text) RETURNS void LANGUAGE plpgsql SET search_path TO '' AS $$
DECLARE n integer; ceiling integer:=CASE p_bucket WHEN 'create' THEN 20 WHEN 'manifest' THEN 60 WHEN 'image' THEN 120 WHEN 'claim' THEN 60 WHEN 'results' THEN 120 ELSE 0 END;
BEGIN
 INSERT INTO app_private.shortcut_rate_limits(subject_id,bucket,period_start,request_count)
 VALUES(p_subject,p_bucket,date_trunc('minute',clock_timestamp()),1)
 ON CONFLICT(subject_id,bucket,period_start) DO UPDATE SET request_count=app_private.shortcut_rate_limits.request_count+1
 WHERE app_private.shortcut_rate_limits.request_count<ceiling RETURNING request_count INTO n;
 IF n IS NULL THEN RAISE EXCEPTION 'Shortcuts request limit exceeded' USING ERRCODE='P0001';END IF;
END $$;
REVOKE ALL ON FUNCTION app_private.shortcut_limit(uuid,text) FROM PUBLIC,anon,authenticated,service_role;

-- Bounded pre-authentication buckets protect invalid capability guesses too.
CREATE TABLE app_private.shortcut_gateway_rate_limits (
 key_hash text NOT NULL CHECK(key_hash ~ '^[0-9a-f]{64}$'),
 bucket text NOT NULL CHECK(bucket IN ('source','token','global')),
 period_start timestamptz NOT NULL,
 request_count integer NOT NULL,
 PRIMARY KEY(key_hash,bucket,period_start)
);
ALTER TABLE app_private.shortcut_gateway_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.shortcut_gateway_rate_limits FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.shortcut_gateway_allow_request(p_source_hash text,p_token_hash text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE entry record; n integer;
BEGIN
 IF p_source_hash IS NULL OR p_source_hash !~ '^[0-9a-f]{64}$' OR p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN RETURN false;END IF;
 DELETE FROM app_private.shortcut_gateway_rate_limits WHERE period_start<clock_timestamp()-interval '10 minutes';
 -- Admit globally before allocating per-source/token rows, even for random guesses.
 INSERT INTO app_private.shortcut_gateway_rate_limits(key_hash,bucket,period_start,request_count)
 VALUES(repeat('0',64),'global',date_trunc('minute',clock_timestamp()),1)
 ON CONFLICT(key_hash,bucket,period_start) DO UPDATE SET request_count=app_private.shortcut_gateway_rate_limits.request_count+1
 WHERE app_private.shortcut_gateway_rate_limits.request_count<1000 RETURNING request_count INTO n;
 IF n IS NULL THEN RETURN false;END IF;
 FOR entry IN SELECT * FROM (VALUES(p_source_hash,'source',120),(p_token_hash,'token',180)) limits(hash,bucket,ceiling) LOOP
  INSERT INTO app_private.shortcut_gateway_rate_limits(key_hash,bucket,period_start,request_count)
  VALUES(entry.hash,entry.bucket,date_trunc('minute',clock_timestamp()),1)
  ON CONFLICT(key_hash,bucket,period_start) DO UPDATE SET request_count=app_private.shortcut_gateway_rate_limits.request_count+1
  WHERE app_private.shortcut_gateway_rate_limits.request_count<entry.ceiling RETURNING request_count INTO n;
  IF n IS NULL THEN RETURN false;END IF;
 END LOOP;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.shortcut_gateway_allow_request(text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.shortcut_gateway_allow_request(text,text) TO service_role;

CREATE FUNCTION app_private.shortcut_phone(p_value text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path TO '' AS $$
 SELECT regexp_replace(regexp_replace(coalesce(p_value,''),'[ .()/\-]','','g'),'^00','+')
$$;
REVOKE ALL ON FUNCTION app_private.shortcut_phone(text) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION app_private.freeze_shortcut_queue_snapshot() RETURNS trigger LANGUAGE plpgsql SET search_path TO '' AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM public.invitation_shortcut_items WHERE queue_id=OLD.id)
 AND (NEW.household_id,NEW.contact_id,NEW.channel,NEW.message_subject,NEW.message_body,NEW.message_image,NEW.recipient_snapshot,NEW.invitation_code_snapshot)
 IS DISTINCT FROM (OLD.household_id,OLD.contact_id,OLD.channel,OLD.message_subject,OLD.message_body,OLD.message_image,OLD.recipient_snapshot,OLD.invitation_code_snapshot)
 THEN RAISE EXCEPTION 'Delivery snapshot belongs to a Shortcuts batch; create a new delivery';END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app_private.freeze_shortcut_queue_snapshot() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER freeze_shortcut_queue_snapshot BEFORE UPDATE ON public.invitation_send_queue FOR EACH ROW EXECUTE FUNCTION app_private.freeze_shortcut_queue_snapshot();

CREATE FUNCTION public.admin_create_shortcut_batch(p_items jsonb,p_mode text DEFAULT 'live',p_retry boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE b uuid:=gen_random_uuid(); token text:=replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-','');
 expiry timestamptz:=clock_timestamp()+interval '30 minutes'; sid uuid; one record; q public.invitation_send_queue; h public.households;
 prior public.invitation_shortcut_attempts; rt app_private.shortcut_runtime; phone text; n integer; raw jsonb;
BEGIN
 PERFORM app_private.require_permission('sendInvites');
 PERFORM app_private.require_live_session();
 IF p_mode IS NULL OR p_mode NOT IN ('live','dry_run','live_test') OR p_retry IS NULL THEN RAISE EXCEPTION 'Choose a valid Shortcuts mode';END IF;
 IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 10 THEN RAISE EXCEPTION 'Choose between 1 and 10 ready WhatsApp deliveries';END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_items) x WHERE jsonb_typeof(x) IS DISTINCT FROM 'object' OR x-ARRAY['queue_id','expected_revision']<>'{}' OR nullif(x->>'queue_id','') IS NULL OR coalesce(x->>'expected_revision','') !~ '^[1-9][0-9]{0,8}$')
 OR (SELECT count(DISTINCT x->>'queue_id') FROM jsonb_array_elements(p_items) x)<>jsonb_array_length(p_items) THEN RAISE EXCEPTION 'Choose distinct deliveries and their current revisions';END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 IF NOT EXISTS(SELECT 1 FROM public.event_settings WHERE id=1 AND is_published) THEN RAISE EXCEPTION 'Event is not published';END IF;
 SELECT * INTO rt FROM app_private.shortcut_runtime WHERE singleton;
 IF NOT coalesce(rt.enabled,false) THEN RAISE EXCEPTION 'Apple Shortcuts is disabled. Enable the experimental feature in Interface settings.' USING ERRCODE='55000';END IF;
 IF p_mode<>'live' AND (NOT rt.test_enabled OR cardinality(rt.test_household_ids)<>6 OR (SELECT count(DISTINCT x) FROM unnest(rt.test_household_ids) x)<>6 OR cardinality(rt.test_phones)<>2 OR (SELECT count(DISTINCT x) FROM unnest(rt.test_phones) x)<>2 OR EXISTS(SELECT 1 FROM unnest(rt.test_phones) x WHERE x !~ '^[+][1-9][0-9]{6,14}$')) THEN RAISE EXCEPTION 'Synthetic Shortcuts test runtime is not configured';END IF;
 PERFORM app_private.shortcut_limit(auth.uid(),'create');
 sid:=nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'session_id';
 INSERT INTO public.invitation_shortcut_batches(id,mode,created_by,expires_at) VALUES(b,p_mode,auth.uid(),expiry);
 FOR one IN SELECT value,ordinality FROM jsonb_array_elements(p_items) WITH ORDINALITY LOOP
  raw:=one.value;
  SELECT * INTO q FROM public.invitation_send_queue WHERE id=(raw->>'queue_id')::uuid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Delivery not found';END IF;
  SELECT * INTO h FROM public.households WHERE id=q.household_id;
  phone:=app_private.shortcut_phone(q.recipient_snapshot->>'contact_value');
  IF q.status<>'ready' OR q.channel<>'whatsapp' OR q.revision<>(raw->>'expected_revision')::integer OR h.archived_at IS NOT NULL OR h.invite_code IS NULL OR q.invitation_code_snapshot IS DISTINCT FROM h.invite_code OR NOT EXISTS(SELECT 1 FROM public.guests WHERE household_id=h.id AND archived_at IS NULL) OR phone !~ '^[+][1-9][0-9]{6,14}$' OR nullif(btrim(q.message_body),'') IS NULL OR q.message_body ~ '[{}]' OR coalesce(q.message_subject,'') ~ '[{}]' OR q.message_body !~ ('https://[^[:space:]<>]+[?]='||h.invite_code||'([&#[:space:]]|$)') THEN RAISE EXCEPTION 'Refresh and save this ready WhatsApp delivery before batching';END IF;
  IF p_mode<>'live' AND (NOT h.id=ANY(rt.test_household_ids) OR NOT phone=ANY(rt.test_phones)) THEN RAISE EXCEPTION 'Delivery is outside the synthetic test allowlist';END IF;
  IF q.message_image IS NOT NULL THEN PERFORM app_private.validate_private_jpeg(app_private.expand_invitation_picture(q.message_image));END IF;
  SELECT * INTO prior FROM public.invitation_shortcut_attempts WHERE queue_id=q.id ORDER BY attempt_number DESC LIMIT 1 FOR UPDATE;
  n:=1;
  IF FOUND THEN
   n:=prior.attempt_number+1;
   IF prior.state='processed' OR EXISTS(SELECT 1 FROM public.invitation_shortcut_attempts WHERE queue_id=q.id AND state='processed') THEN RAISE EXCEPTION 'Processed deliveries cannot be repeated; create a new delivery';END IF;
   IF NOT p_retry THEN RAISE EXCEPTION 'Explicit retry acknowledgment is required for this delivery';END IF;
   IF prior.state='pending' AND EXISTS(SELECT 1 FROM public.invitation_shortcut_batches WHERE id=prior.batch_id AND expires_at>clock_timestamp() AND revoked_at IS NULL) THEN RAISE EXCEPTION 'Delivery already belongs to an active batch';END IF;
   IF prior.state='claimed' AND EXISTS(SELECT 1 FROM app_private.invitation_shortcut_leases WHERE attempt_id=prior.id AND expires_at>clock_timestamp()) THEN RAISE EXCEPTION 'Delivery already has an active Shortcuts claim';END IF;
   IF prior.state IN ('pending','claimed') THEN UPDATE public.invitation_shortcut_attempts SET state='unknown',error_stage='claim',error_message='Previous attempt expired; its device outcome is unknown' WHERE id=prior.id;END IF;
  END IF;
  INSERT INTO public.invitation_shortcut_items(batch_id,queue_id,ordinal,expected_revision) VALUES(b,q.id,one.ordinality,q.revision);
  INSERT INTO public.invitation_shortcut_attempts(batch_id,queue_id,attempt_number,text_processed,photo_processed) VALUES(b,q.id,n,coalesce(prior.text_processed,false),coalesce(prior.photo_processed,false));
 END LOOP;
 INSERT INTO app_private.invitation_shortcut_capabilities(batch_id,token_hash,creator_id,session_id,installation_id,generation,expires_at)
 SELECT b,encode(sha256(convert_to(token,'UTF8')),'hex'),auth.uid(),sid,o.installation_id,rt.generation,expiry FROM app_private.backup_origin o WHERE singleton;
 RETURN jsonb_build_object('batch_id',b,'capability',token,'expires_at',expiry,'mode',p_mode,'count',jsonb_array_length(p_items));
END $$;
REVOKE ALL ON FUNCTION public.admin_create_shortcut_batch(jsonb,text,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.admin_create_shortcut_batch(jsonb,text,boolean) TO authenticated;

CREATE FUNCTION public.admin_manage_shortcut_batch(p_batch_id uuid,p_action text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE b public.invitation_shortcut_batches; token text; expiry timestamptz:=clock_timestamp()+interval '30 minutes'; sid uuid;
BEGIN
 PERFORM app_private.require_permission('sendInvites');
 IF p_action IS NULL OR p_action NOT IN ('renew','revoke') THEN RAISE EXCEPTION 'Choose renew or revoke';END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 SELECT * INTO b FROM public.invitation_shortcut_batches WHERE id=p_batch_id FOR UPDATE;
 IF NOT FOUND OR (b.created_by<>auth.uid() AND NOT public.admin_has_permission('full')) THEN RAISE EXCEPTION 'Batch owner or full administrator access required' USING ERRCODE='42501';END IF;
 IF p_action='revoke' THEN
  UPDATE public.invitation_shortcut_batches SET revoked_at=coalesce(revoked_at,clock_timestamp()) WHERE id=b.id;
  DELETE FROM app_private.invitation_shortcut_capabilities WHERE batch_id=b.id;
  DELETE FROM app_private.invitation_shortcut_leases WHERE attempt_id IN(SELECT id FROM public.invitation_shortcut_attempts WHERE batch_id=b.id);
  UPDATE public.invitation_shortcut_attempts SET state=CASE WHEN state='claimed' THEN 'unknown' ELSE 'skipped' END,error_stage='claim',error_message='cancelled' WHERE batch_id=b.id AND state IN ('pending','claimed');
  UPDATE public.invitation_send_queue z SET shortcuts_error='unknown' FROM public.invitation_shortcut_attempts x WHERE x.batch_id=b.id AND x.state='unknown' AND z.id=x.queue_id AND z.shortcuts_attempt_id=x.id;
  RETURN jsonb_build_object('batch_id',b.id,'revoked',true);
 END IF;
 IF b.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'Revoked batches cannot be renewed';END IF;
 IF NOT coalesce((SELECT enabled FROM app_private.shortcut_runtime WHERE singleton),false) THEN RAISE EXCEPTION 'Apple Shortcuts is disabled. Enable the experimental feature in Interface settings.' USING ERRCODE='55000';END IF;
 IF NOT EXISTS(SELECT 1 FROM public.event_settings WHERE id=1 AND is_published) THEN RAISE EXCEPTION 'Event is not published';END IF;
 PERFORM app_private.shortcut_limit(auth.uid(),'create');
 token:=replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-','');
 sid:=nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'session_id';
 INSERT INTO app_private.invitation_shortcut_capabilities(batch_id,token_hash,creator_id,session_id,installation_id,generation,expires_at)
 SELECT b.id,encode(sha256(convert_to(token,'UTF8')),'hex'),auth.uid(),sid,o.installation_id,r.generation,expiry FROM app_private.backup_origin o CROSS JOIN app_private.shortcut_runtime r WHERE o.singleton AND r.singleton
 ON CONFLICT(batch_id) DO UPDATE SET token_hash=excluded.token_hash,creator_id=excluded.creator_id,session_id=excluded.session_id,installation_id=excluded.installation_id,generation=excluded.generation,expires_at=excluded.expires_at;
 UPDATE public.invitation_shortcut_batches SET expires_at=expiry WHERE id=b.id;
 RETURN jsonb_build_object('batch_id',b.id,'capability',token,'expires_at',expiry,'mode',b.mode,'count',(SELECT count(*) FROM public.invitation_shortcut_items WHERE batch_id=b.id));
END $$;
REVOKE ALL ON FUNCTION public.admin_manage_shortcut_batch(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.admin_manage_shortcut_batch(uuid,text) TO authenticated;

CREATE FUNCTION public.dispatch_shortcut_batch(p_batch_id uuid,p_token_hash text,p_action text,p_payload jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE cap app_private.invitation_shortcut_capabilities; b public.invitation_shortcut_batches; a public.invitation_shortcut_attempts;
 q public.invitation_send_queue; claim uuid; eid uuid; result text; details jsonb; normalized jsonb; fingerprint text; stage text; errmsg text; text_ok boolean; photo_ok boolean; invitations jsonb; states jsonb; feature_enabled boolean;
BEGIN
 IF p_action IS NULL OR p_action NOT IN ('manifest','image','claim','results') OR jsonb_typeof(p_payload) IS DISTINCT FROM 'object' OR octet_length(p_payload::text)>4096 THEN RAISE EXCEPTION 'Invalid Shortcuts request';END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 SELECT * INTO cap FROM app_private.invitation_shortcut_capabilities WHERE batch_id=p_batch_id AND token_hash=p_token_hash FOR UPDATE;
 IF NOT FOUND OR cap.expires_at<=clock_timestamp() OR NOT p_action=ANY(cap.scopes)
 OR cap.installation_id IS DISTINCT FROM (SELECT installation_id FROM app_private.backup_origin WHERE singleton)
 OR cap.generation IS DISTINCT FROM (SELECT generation FROM app_private.shortcut_runtime WHERE singleton)
 OR NOT EXISTS(SELECT 1 FROM auth.sessions s JOIN auth.users u ON u.id=s.user_id WHERE s.id=cap.session_id AND s.user_id=cap.creator_id AND (to_jsonb(s)->>'not_after' IS NULL OR (to_jsonb(s)->>'not_after')::timestamptz>clock_timestamp()))
 OR EXISTS(SELECT 1 FROM app_private.admin_session_revocations WHERE session_id=cap.session_id)
 OR NOT EXISTS(SELECT 1 FROM public.admins WHERE user_id=cap.creator_id AND access_state='active' AND coalesce((access_permissions->>'sendInvites')::boolean,false) AND access_permissions->'sections'->>'invites' IN ('view','edit'))
 OR NOT EXISTS(SELECT 1 FROM public.event_settings WHERE id=1 AND is_published)
 THEN RAISE EXCEPTION 'Shortcuts capability expired or revoked' USING ERRCODE='42501';END IF;
 SELECT enabled INTO feature_enabled FROM app_private.shortcut_runtime WHERE singleton;
 IF p_action IN ('claim','image') AND NOT coalesce(feature_enabled,false) THEN RAISE EXCEPTION 'Apple Shortcuts is disabled. Enable the experimental feature in Interface settings.' USING ERRCODE='55000';END IF;
 PERFORM app_private.shortcut_limit(p_batch_id,p_action);
 SELECT * INTO b FROM public.invitation_shortcut_batches WHERE id=p_batch_id;
 IF b.revoked_at IS NOT NULL OR (b.mode<>'live' AND NOT EXISTS(
  SELECT 1 FROM app_private.shortcut_runtime r WHERE r.singleton AND r.test_enabled AND cardinality(r.test_household_ids)=6 AND cardinality(r.test_phones)=2
  AND NOT EXISTS(SELECT 1 FROM public.invitation_shortcut_items i JOIN public.invitation_send_queue queued ON queued.id=i.queue_id WHERE i.batch_id=b.id AND (NOT queued.household_id=ANY(r.test_household_ids) OR NOT app_private.shortcut_phone(queued.recipient_snapshot->>'contact_value')=ANY(r.test_phones)))
 )) THEN RAISE EXCEPTION 'Shortcuts capability expired or revoked' USING ERRCODE='42501';END IF;
 -- Expired claims have an unknown outcome. They never re-enter the manifest.
 UPDATE public.invitation_shortcut_attempts x SET state='unknown',error_stage='claim',error_message='Device outcome unknown after claim timeout'
 WHERE x.batch_id=b.id AND x.state='claimed' AND NOT EXISTS(SELECT 1 FROM app_private.invitation_shortcut_leases l WHERE l.attempt_id=x.id AND l.expires_at>clock_timestamp());
 UPDATE public.invitation_send_queue z SET shortcuts_error='unknown' FROM public.invitation_shortcut_attempts x WHERE x.batch_id=b.id AND x.state='unknown' AND z.id=x.queue_id AND z.shortcuts_attempt_id=x.id AND x.result_event_id IS NULL;
 IF p_action='manifest' THEN
  IF p_payload<>'{}' THEN RAISE EXCEPTION 'Invalid manifest request';END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('attempt_id',x.id,'delivery_id',queued.id,'household_name',concat_ws(' ',nullif(h.household_name,''),nullif(h.last_name,'')),'phone',app_private.shortcut_phone(queued.recipient_snapshot->>'contact_value'),'message',queued.message_body,'image',queued.message_image IS NOT NULL,'invitation_code',queued.invitation_code_snapshot) ORDER BY i.ordinal),'[]') INTO invitations
  FROM public.invitation_shortcut_attempts x JOIN public.invitation_shortcut_items i ON i.batch_id=x.batch_id AND i.queue_id=x.queue_id JOIN public.invitation_send_queue queued ON queued.id=x.queue_id JOIN public.households h ON h.id=queued.household_id
  WHERE x.batch_id=b.id AND x.state='pending' AND queued.status='ready' AND queued.revision=i.expected_revision AND queued.invitation_code_snapshot=h.invite_code AND h.archived_at IS NULL AND EXISTS(SELECT 1 FROM public.guests g WHERE g.household_id=h.id AND g.archived_at IS NULL)
  AND NOT EXISTS(SELECT 1 FROM public.invitation_shortcut_attempts done WHERE done.queue_id=x.queue_id AND done.state='processed');
  SELECT coalesce(jsonb_agg(jsonb_build_object('attempt_id',id,'delivery_id',queue_id,'state',state) ORDER BY attempt_number),'[]') INTO states FROM public.invitation_shortcut_attempts WHERE batch_id=b.id;
  IF NOT coalesce(feature_enabled,false) THEN invitations:='[]'::jsonb;END IF;
  RETURN jsonb_build_object('schema_version',1,'batch_id',b.id,'mode',b.mode,'invitations',invitations,'statuses',states,'expires_at',cap.expires_at);
 END IF;
 IF coalesce(p_payload->>'attempt_id','') !~ '^[0-9a-fA-F-]{36}$' THEN RAISE EXCEPTION 'Invalid attempt';END IF;
 SELECT * INTO a FROM public.invitation_shortcut_attempts WHERE id=(p_payload->>'attempt_id')::uuid AND batch_id=b.id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Attempt does not belong to this batch' USING ERRCODE='42501';END IF;
 SELECT * INTO q FROM public.invitation_send_queue WHERE id=a.queue_id FOR UPDATE;
 IF p_action='results' THEN
  IF p_payload-ARRAY['attempt_id','event_id','claim_id','channel','result','details']<>'{}' OR p_payload->>'channel' IS DISTINCT FROM 'whatsapp' OR coalesce(p_payload->>'event_id','') !~ '^[0-9a-fA-F-]{36}$' OR coalesce(p_payload->>'claim_id','') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' OR jsonb_typeof(p_payload->'details') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid callback';END IF;
  details:=p_payload->'details'; result:=p_payload->>'result'; eid:=(p_payload->>'event_id')::uuid;
  IF result IS NULL OR result NOT IN ('processed','partial','failed','unknown','skipped') OR details-ARRAY['text_action_completed','photo_action_completed','error_stage','error_code']<>'{}' OR jsonb_typeof(details->'text_action_completed') IS DISTINCT FROM 'boolean' OR jsonb_typeof(details->'photo_action_completed') IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'Invalid callback result';END IF;
  text_ok:=(details->>'text_action_completed')::boolean; photo_ok:=(details->>'photo_action_completed')::boolean;
  stage:=nullif(details->>'error_stage',''); errmsg:=nullif(details->>'error_code','');
  IF stage IS NOT NULL AND stage NOT IN ('text','photo','unknown') THEN RAISE EXCEPTION 'Invalid callback error stage';END IF;
  IF errmsg IS NOT NULL AND errmsg NOT IN ('action_failed','image_fetch_failed','cancelled','unknown') THEN RAISE EXCEPTION 'Invalid callback error code';END IF;
  IF result='processed' AND (stage IS NOT NULL OR errmsg IS NOT NULL) THEN RAISE EXCEPTION 'Processed results cannot contain an error stage or code';END IF;
  IF (p_payload->>'claim_id')::uuid IS DISTINCT FROM a.claim_id THEN RAISE EXCEPTION 'Callback claim does not match the attempt';END IF;
  IF (a.text_processed AND NOT text_ok) OR (a.photo_processed AND NOT photo_ok) THEN RAISE EXCEPTION 'Callback cannot discard completed actions';END IF;
  IF result='processed' AND (NOT text_ok OR (q.message_image IS NOT NULL AND NOT photo_ok)) THEN RAISE EXCEPTION 'Processed requires all text and photo actions';END IF;
  IF result='partial' AND NOT (text_ok OR photo_ok) THEN RAISE EXCEPTION 'Partial requires a completed action';END IF;
  normalized:=jsonb_build_object('attempt_id',a.id,'event_id',eid,'claim_id',a.claim_id,'channel','whatsapp','result',result,'details',jsonb_build_object('text_action_completed',text_ok,'photo_action_completed',photo_ok,'error_stage',stage,'error_code',errmsg));
  fingerprint:=encode(sha256(convert_to(normalized::text,'UTF8')),'hex');
  IF a.result_event_id IS NOT NULL THEN
   IF a.result_event_id=eid AND a.result_hash=fingerprint THEN RETURN jsonb_build_object('accepted',true,'idempotent',true,'state',a.state);END IF;
   RAISE EXCEPTION 'Callback conflicts with the recorded result';
  END IF;
  IF EXISTS(SELECT 1 FROM public.invitation_shortcut_attempts WHERE result_event_id=eid) THEN RAISE EXCEPTION 'Callback event belongs to another attempt';END IF;
  IF a.claim_id IS NULL OR a.state NOT IN ('claimed','unknown') THEN RAISE EXCEPTION 'Claim the attempt before recording its result';END IF;
  UPDATE public.invitation_shortcut_attempts SET state=result,completed_at=clock_timestamp(),text_processed=text_ok,photo_processed=photo_ok,error_stage=stage,error_message=errmsg,result_event_id=eid,result_hash=fingerprint WHERE id=a.id;
  DELETE FROM app_private.invitation_shortcut_leases WHERE attempt_id=a.id;
  UPDATE public.invitation_send_queue SET shortcuts_processed_at=CASE WHEN result='processed' THEN clock_timestamp() ELSE shortcuts_processed_at END,shortcuts_error=CASE WHEN result='processed' THEN NULL ELSE coalesce(errmsg,result||coalesce(': '||stage,'')) END,shortcuts_attempt_id=a.id,shortcuts_batch_id=b.id WHERE id=q.id AND (shortcuts_attempt_id IS NULL OR shortcuts_attempt_id=a.id);
  RETURN jsonb_build_object('accepted',true,'idempotent',false,'state',result);
 END IF;
 IF q.status<>'ready' OR q.revision IS DISTINCT FROM (SELECT expected_revision FROM public.invitation_shortcut_items WHERE batch_id=b.id AND queue_id=q.id) OR NOT EXISTS(SELECT 1 FROM public.households h WHERE h.id=q.household_id AND h.archived_at IS NULL AND h.invite_code=q.invitation_code_snapshot AND EXISTS(SELECT 1 FROM public.guests g WHERE g.household_id=h.id AND g.archived_at IS NULL)) THEN RAISE EXCEPTION 'Delivery is no longer ready';END IF;
 IF a.state='pending' AND EXISTS(SELECT 1 FROM public.invitation_shortcut_attempts WHERE queue_id=q.id AND state='processed') THEN RAISE EXCEPTION 'Delivery already has a processed attempt';END IF;
 IF p_action='image' THEN
  IF p_payload-ARRAY['attempt_id']<>'{}' OR a.state NOT IN ('pending','claimed') THEN RAISE EXCEPTION 'Image unavailable for this attempt';END IF;
  IF q.message_image IS NULL THEN RAISE EXCEPTION 'Invitation has no image';END IF;
  RETURN jsonb_build_object('image',app_private.expand_invitation_picture(q.message_image)->>'image','name',q.message_image->>'name');
 END IF;
 IF p_payload-ARRAY['attempt_id','claim_id']<>'{}' OR coalesce(p_payload->>'claim_id','') !~ '^[0-9a-fA-F-]{36}$' THEN RAISE EXCEPTION 'Invalid claim';END IF;
 claim:=(p_payload->>'claim_id')::uuid;
 IF a.state<>'pending' THEN RETURN jsonb_build_object('claimed',false,'state',a.state,'attempt_id',a.id);END IF;
 UPDATE public.invitation_shortcut_attempts SET state='claimed',claim_id=claim,started_at=clock_timestamp() WHERE id=a.id;
 INSERT INTO app_private.invitation_shortcut_leases(attempt_id,expires_at) VALUES(a.id,clock_timestamp()+interval '5 minutes');
 UPDATE public.invitation_send_queue SET handed_to_shortcuts_at=coalesce(handed_to_shortcuts_at,clock_timestamp()),shortcuts_error=NULL,shortcuts_attempt_id=a.id,shortcuts_batch_id=b.id WHERE id=q.id;
 RETURN jsonb_build_object('claimed',true,'state','claimed','attempt_id',a.id,'mode',b.mode,'required_actions',jsonb_build_object('text',NOT a.text_processed,'photo',q.message_image IS NOT NULL AND NOT a.photo_processed),'completed_actions',jsonb_build_object('text',a.text_processed,'photo',a.photo_processed));
END $$;
REVOKE ALL ON FUNCTION public.dispatch_shortcut_batch(uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.dispatch_shortcut_batch(uuid,text,text,jsonb) TO service_role;

-- Qualified household visits start here. Historical invitation_access_audit rows remain
-- coalesced raw invitation loads and are never promoted to qualified visits.
ALTER TABLE public.households ADD COLUMN first_visited_at timestamptz,
 ADD COLUMN last_visited_at timestamptz,
 ADD COLUMN visit_count bigint NOT NULL DEFAULT 0 CHECK(visit_count>=0),
 ADD CONSTRAINT households_visit_order CHECK(first_visited_at IS NULL OR last_visited_at>=first_visited_at);

-- Operational capabilities are deliberately absent from backup_tables(). A restore
-- rotates the event generation and deletes receipts, even on the same installation.
CREATE TABLE app_private.guest_visit_scope (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 generation uuid NOT NULL DEFAULT gen_random_uuid()
);
INSERT INTO app_private.guest_visit_scope(singleton) VALUES(true);
CREATE TABLE app_private.guest_visit_receipts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 installation_id uuid NOT NULL,
 generation uuid NOT NULL,
 household_id uuid NOT NULL REFERENCES public.households(id) ON DELETE CASCADE,
 session_id uuid NOT NULL,
 issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '5 minutes',
 acknowledged_at timestamptz,
 UNIQUE(installation_id,generation,household_id,session_id)
);
CREATE INDEX guest_visit_receipts_expiry ON app_private.guest_visit_receipts(expires_at);
ALTER TABLE app_private.guest_visit_scope ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.guest_visit_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.guest_visit_scope,app_private.guest_visit_receipts FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION app_private.revoke_guest_visit_receipts() RETURNS void
 LANGUAGE plpgsql SET search_path TO '' AS $$
BEGIN
 UPDATE app_private.guest_visit_scope SET generation=gen_random_uuid() WHERE singleton;
 DELETE FROM app_private.guest_visit_receipts WHERE id IS NOT NULL;
END $$;
REVOKE ALL ON FUNCTION app_private.revoke_guest_visit_receipts() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.issue_household_visit_receipt(p_code text,p_session_id uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE v_generation uuid;v_installation uuid;v_household uuid;v_receipt app_private.guest_visit_receipts;
BEGIN
 IF p_session_id IS NULL OR p_code IS NULL OR p_code !~ '^[A-HJ-NP-Z2-9]{8}$' THEN RETURN NULL;END IF;
 SELECT generation INTO v_generation FROM app_private.guest_visit_scope WHERE singleton FOR SHARE;
 SELECT installation_id INTO v_installation FROM app_private.backup_origin WHERE singleton;
 SELECT h.id INTO v_household FROM public.households h
 WHERE h.invite_code=p_code AND h.archived_at IS NULL
 AND EXISTS(SELECT 1 FROM public.event_settings WHERE id=1 AND is_published)
 AND EXISTS(SELECT 1 FROM public.guests WHERE household_id=h.id AND archived_at IS NULL);
 IF v_household IS NULL THEN RETURN NULL;END IF;
 DELETE FROM app_private.guest_visit_receipts WHERE expires_at<clock_timestamp()-interval '1 day';
 INSERT INTO app_private.guest_visit_receipts(installation_id,generation,household_id,session_id)
 VALUES(v_installation,v_generation,v_household,p_session_id)
 ON CONFLICT(installation_id,generation,household_id,session_id) DO NOTHING;
 SELECT * INTO v_receipt FROM app_private.guest_visit_receipts
 WHERE installation_id=v_installation AND generation=v_generation AND household_id=v_household AND session_id=p_session_id;
 IF v_receipt.expires_at<=clock_timestamp() OR v_receipt.acknowledged_at IS NOT NULL THEN RETURN NULL;END IF;
 RETURN jsonb_build_object('id',v_receipt.id,'sessionId',p_session_id);
END $$;

CREATE FUNCTION public.acknowledge_household_visit(p_code text,p_receipt_id uuid,p_session_id uuid) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE v_generation uuid;v_installation uuid;v_receipt app_private.guest_visit_receipts;h public.households;v_now timestamptz;
BEGIN
 IF p_session_id IS NULL OR p_receipt_id IS NULL OR p_code IS NULL OR p_code !~ '^[A-HJ-NP-Z2-9]{8}$' THEN RETURN false;END IF;
 SELECT generation INTO v_generation FROM app_private.guest_visit_scope WHERE singleton FOR SHARE;
 SELECT installation_id INTO v_installation FROM app_private.backup_origin WHERE singleton;
 SELECT * INTO v_receipt FROM app_private.guest_visit_receipts
 WHERE id=p_receipt_id AND session_id=p_session_id AND installation_id=v_installation AND generation=v_generation FOR UPDATE;
 IF NOT FOUND OR v_receipt.expires_at<=clock_timestamp() THEN RETURN false;END IF;
 SELECT * INTO h FROM public.households WHERE id=v_receipt.household_id AND invite_code=p_code FOR UPDATE;
 IF NOT FOUND OR h.archived_at IS NOT NULL
 OR NOT EXISTS(SELECT 1 FROM public.event_settings WHERE id=1 AND is_published)
 OR NOT EXISTS(SELECT 1 FROM public.guests WHERE household_id=h.id AND archived_at IS NULL) THEN RETURN false;END IF;
 v_now:=clock_timestamp();
 IF v_receipt.expires_at<=v_now THEN RETURN false;END IF;
 IF v_receipt.acknowledged_at IS NOT NULL THEN RETURN true;END IF;
 UPDATE app_private.guest_visit_receipts SET acknowledged_at=v_now WHERE id=v_receipt.id;
 -- The household lock makes simultaneous receipts/reloads count at most once in
 -- 15 minutes. Acknowledged receipts remain consumed even when coalesced here.
 IF h.last_visited_at IS NULL OR h.last_visited_at<=v_now-interval '15 minutes' THEN
  UPDATE public.households SET first_visited_at=coalesce(first_visited_at,v_now),last_visited_at=v_now,visit_count=visit_count+1 WHERE id=h.id;
 END IF;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.issue_household_visit_receipt(text,uuid),public.acknowledge_household_visit(text,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.issue_household_visit_receipt(text,uuid),public.acknowledge_household_visit(text,uuid,uuid) TO service_role;

CREATE FUNCTION public.admin_invitation_activity(p_household_id uuid) RETURNS jsonb
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
 PERFORM app_private.require_permission('invites');
 RETURN (
  SELECT jsonb_build_object(
   'first_visited_at',h.first_visited_at,
   'last_visited_at',h.last_visited_at,
   'visit_count',h.visit_count,
   'invitation_loads',(
    SELECT jsonb_build_object('first_at',min(a.created_at),'last_at',max(a.created_at),'count',count(*))
    FROM public.invitation_access_audit a WHERE a.household_id=h.id
   )
  )
  FROM public.households h WHERE h.id=p_household_id
 );
END $$;
REVOKE ALL ON FUNCTION public.admin_invitation_activity(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.admin_invitation_activity(uuid) TO authenticated;

CREATE FUNCTION public.submit_household_response(p_code text,p_request_id uuid,p_responses jsonb,p_comment text,p_food_interest boolean) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE v_rsvp jsonb; v_food_stage text; v_prior_food_interest boolean;
BEGIN
 IF p_food_interest IS NULL OR jsonb_typeof(p_responses) IS DISTINCT FROM 'array' THEN
  RAISE EXCEPTION 'Invalid submission';
 END IF;
 IF jsonb_array_length(p_responses)=0 THEN RAISE EXCEPTION 'Invalid submission';END IF;
 -- Take the settings lock before the household lock, as the food write does.
 SELECT food_stage INTO v_food_stage FROM public.event_settings WHERE id=1 AND is_published AND food_enabled FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Event is not published' USING ERRCODE='42501';END IF;
 v_rsvp:=public.submit_household_rsvp(p_code,p_request_id,p_responses,p_comment);
 SELECT h.food_interest INTO v_prior_food_interest FROM public.households h
 WHERE h.invite_code=p_code AND h.archived_at IS NULL AND (h.food OR v_food_stage='interest')
 AND EXISTS(SELECT 1 FROM public.guests g WHERE g.household_id=h.id AND g.archived_at IS NULL);
 IF NOT FOUND THEN RAISE EXCEPTION 'Food answer unavailable';END IF;
 IF (v_rsvp->>'already_processed')::boolean THEN
  IF v_prior_food_interest IS DISTINCT FROM p_food_interest THEN
   RAISE EXCEPTION 'Submission already processed with different answers';
  END IF;
 ELSIF v_prior_food_interest IS NOT NULL THEN
  RAISE EXCEPTION 'Food answer already confirmed';
 END IF;
 RETURN jsonb_build_object('rsvp',v_rsvp,'food',public.set_household_food_interest(p_code,p_food_interest,NULL));
END $$;
REVOKE ALL ON FUNCTION public.submit_household_response(text,uuid,jsonb,text,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.submit_household_response(text,uuid,jsonb,text,boolean) TO service_role;

-- END SHORTCUTS PHASE A

-- Optional device delivery is an application-wide opt-in, independent of user metadata.
CREATE FUNCTION public.admin_set_shortcuts_enabled(p_enabled boolean,p_expected boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE current_enabled boolean;
BEGIN
 PERFORM app_private.require_permission('settings','edit');
 IF p_enabled IS NULL OR p_expected IS NULL THEN RAISE EXCEPTION 'Choose whether to enable Apple Shortcuts';END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 SELECT enabled INTO current_enabled FROM app_private.shortcut_runtime WHERE singleton FOR UPDATE;
 IF NOT FOUND OR current_enabled IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'Experimental feature setting changed. Refresh and try again.';END IF;
 UPDATE app_private.shortcut_runtime SET enabled=p_enabled WHERE singleton;
 RETURN jsonb_build_object('enabled',p_enabled);
END $$;
REVOKE ALL ON FUNCTION public.admin_set_shortcuts_enabled(boolean,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.admin_set_shortcuts_enabled(boolean,boolean) TO authenticated;

CREATE FUNCTION public.admin_save_experimental_settings(
 p_apple_shortcuts_enabled boolean,p_show_database_connection boolean,
 p_expected_apple_shortcuts_enabled boolean,p_expected_show_database_connection boolean
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE current_shortcuts boolean; current_connection boolean;
BEGIN
 PERFORM app_private.require_permission('settings','edit');
 IF p_apple_shortcuts_enabled IS NULL OR p_show_database_connection IS NULL
  OR p_expected_apple_shortcuts_enabled IS NULL OR p_expected_show_database_connection IS NULL THEN
  RAISE EXCEPTION 'Choose both experimental settings';
 END IF;
 PERFORM pg_advisory_xact_lock(19421,7744);
 SELECT enabled,show_database_connection INTO current_shortcuts,current_connection
 FROM app_private.shortcut_runtime WHERE singleton FOR UPDATE;
 IF NOT FOUND OR current_shortcuts IS DISTINCT FROM p_expected_apple_shortcuts_enabled
  OR current_connection IS DISTINCT FROM p_expected_show_database_connection THEN
  RAISE EXCEPTION 'Experimental feature setting changed. Refresh and try again.';
 END IF;
 UPDATE app_private.shortcut_runtime
 SET enabled=p_apple_shortcuts_enabled,show_database_connection=p_show_database_connection
 WHERE singleton;
 -- Database-only administrators do not see the existing Invites or Settings change marker.
 IF current_connection IS DISTINCT FROM p_show_database_connection THEN
  PERFORM app_private.queue_admin_change(ARRAY['exportBackup','restoreBackup']);
 END IF;
 RETURN jsonb_build_object('apple_shortcuts_enabled',p_apple_shortcuts_enabled,
  'show_database_connection',p_show_database_connection);
END $$;
REVOKE ALL ON FUNCTION public.admin_save_experimental_settings(boolean,boolean,boolean,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.admin_save_experimental_settings(boolean,boolean,boolean,boolean) TO authenticated;

-- Explicit application-only allowlist. Never truncate Auth, Storage or other schemas.
CREATE FUNCTION app_private.wipe_all_tables() RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path TO '' AS $$
 SELECT ARRAY[
  'public.admin_invitation_audit','public.admin_invitations','public.admin_membership_audit','public.admin_session_audit','public.admins',
  'public.backup_restore_audit','public.event_configuration_audit','public.event_languages','public.event_locations','public.event_sessions','public.event_settings','public.event_translations',
  'public.food_categories','public.food_category_translations','public.food_claims','public.food_groups','public.food_item_translations','public.food_item_types','public.food_items','public.food_type_translations',
  'public.guest_gateway_rate_limits','public.guest_session_overrides','public.guest_session_responses','public.guests','public.household_contacts','public.household_session_defaults','public.households',
  'public.invitation_access_audit','public.invitation_deliveries','public.invitation_delivery_audit','public.invitation_send_queue','public.invitation_shortcut_attempts','public.invitation_shortcut_batches','public.invitation_shortcut_items',
  'public.management_audit','public.message_templates','public.other_categories','public.other_items','public.relation_groups','public.rsvp_household_audit','public.rsvp_response_audit','public.rsvp_submissions',
  'public.session_translations','public.translation_overrides','public.venue_translations',
  'app_private.admin_access_audit','app_private.pending_admin_permissions','app_private.invitation_shortcut_capabilities','app_private.invitation_shortcut_leases',
  'app_private.shortcut_rate_limits','app_private.shortcut_gateway_rate_limits','app_private.guest_visit_receipts','app_private.restore_safety_receipts',
  'app_private.invitation_snapshots'
 ]::text[]
$$;

CREATE FUNCTION app_private.wipe_all_state() RETURNS text LANGUAGE plpgsql STABLE SET search_path TO '' AS $$
DECLARE result jsonb:='{}';t text;rows jsonb;
BEGIN
 FOREACH t IN ARRAY app_private.wipe_all_tables() LOOP
  IF t='app_private.restore_safety_receipts' THEN CONTINUE;END IF;
  EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text),''[]''::jsonb) FROM %s x',t::regclass) INTO rows;
  result:=result||jsonb_build_object(t,rows);
 END LOOP;
 result:=result||jsonb_build_object('installation',(SELECT to_jsonb(x) FROM app_private.backup_origin x WHERE singleton),'setup',(SELECT to_jsonb(x) FROM app_private.installation_state x WHERE id),'shortcuts',(SELECT to_jsonb(x) FROM app_private.shortcut_runtime x WHERE singleton));
 RETURN encode(sha256(convert_to(result::text,'UTF8')),'hex');
END $$;

CREATE FUNCTION app_private.wipe_all_counts() RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path TO '' AS $$
DECLARE result jsonb:='{}';t text;n bigint;
BEGIN
 FOREACH t IN ARRAY app_private.wipe_all_tables() LOOP
  IF t NOT LIKE 'public.%' THEN CONTINUE;END IF;
  EXECUTE format('SELECT count(*) FROM %s',t::regclass) INTO n;
  result:=result||jsonb_build_object(t,n);
 END LOOP;
 RETURN result;
END $$;

CREATE FUNCTION app_private.require_wipe_all(p_keep_current_admin boolean) RETURNS void LANGUAGE plpgsql SET search_path TO '' AS $$
BEGIN
 PERFORM app_private.require_permission('full');
 IF p_keep_current_admin IS NULL THEN RAISE EXCEPTION 'Choose whether to retain the current administrator';END IF;
 IF (SELECT is_published FROM public.event_settings WHERE id=1) IS DISTINCT FROM false THEN RAISE EXCEPTION 'Unpublish the event before wiping application data';END IF;
END $$;

CREATE FUNCTION public.admin_preview_wipe_all(p_keep_current_admin boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE t text;
BEGIN
 PERFORM app_private.require_wipe_all(p_keep_current_admin);
 PERFORM pg_advisory_xact_lock(42319,11);PERFORM pg_advisory_xact_lock(19421,7744);
 FOREACH t IN ARRAY app_private.wipe_all_tables() LOOP EXECUTE format('LOCK TABLE %s IN SHARE MODE',t::regclass);END LOOP;
 PERFORM app_private.require_wipe_all(p_keep_current_admin);
 RETURN jsonb_build_object('can_wipe',true,'keep_current_admin',p_keep_current_admin,'event_name',(SELECT event_name FROM public.event_settings WHERE id=1),'destination_state',app_private.wipe_all_state(),'current_counts',app_private.wipe_all_counts(),'auth_accounts_preserved',true,'connection_configuration_preserved',true);
END $$;

CREATE FUNCTION public.admin_prepare_wipe_all(p_keep_current_admin boolean,p_expected_state text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE state text;token uuid;candidate jsonb;t text;created timestamptz;
BEGIN
 PERFORM app_private.require_wipe_all(p_keep_current_admin);
 IF p_expected_state IS NULL OR p_expected_state !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'Review the current application data before wiping';END IF;
 PERFORM pg_advisory_xact_lock(42319,11);PERFORM pg_advisory_xact_lock(19421,7744);
 FOREACH t IN ARRAY app_private.wipe_all_tables() LOOP EXECUTE format('LOCK TABLE %s IN SHARE MODE',t::regclass);END LOOP;
 PERFORM app_private.require_wipe_all(p_keep_current_admin);
 state:=app_private.wipe_all_state();
 IF state IS DISTINCT FROM p_expected_state THEN RAISE EXCEPTION 'Destination changed; review the wipe again';END IF;
 candidate:=app_private.seal_backup(app_private.backup_payload());
 DELETE FROM app_private.restore_safety_receipts WHERE created_at<clock_timestamp()-interval '30 minutes';
 INSERT INTO app_private.restore_safety_receipts(actor,session_id,source_checksum,destination_state,operation)
 VALUES(auth.uid(),(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'session_id')::uuid,'wipe-all:'||p_keep_current_admin::text,state,'clear') RETURNING id,created_at INTO token,created;
 RETURN jsonb_build_object('token',token,'safety_backup',candidate,'current_counts',app_private.wipe_all_counts(),'destination_state',state,'keep_current_admin',p_keep_current_admin,'expires_at',created+interval '5 minutes');
END $$;

CREATE FUNCTION public.admin_wipe_all(p_keep_current_admin boolean,p_confirmation text,p_safety_token uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE receipt app_private.restore_safety_receipts%ROWTYPE;v_actor uuid;sid uuid;t text;current_admin public.admins%ROWTYPE;
 destination_url text;setup app_private.installation_state%ROWTYPE;
BEGIN
 PERFORM app_private.require_wipe_all(p_keep_current_admin);
 IF p_confirmation IS DISTINCT FROM 'WIPE' THEN RAISE EXCEPTION 'Type WIPE to clear all application data';END IF;
 v_actor:=auth.uid();sid:=(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'session_id')::uuid;
 PERFORM pg_advisory_xact_lock(42319,11);PERFORM pg_advisory_xact_lock(19421,7744);
 FOREACH t IN ARRAY app_private.wipe_all_tables() LOOP EXECUTE format('LOCK TABLE %s IN ACCESS EXCLUSIVE MODE',t::regclass);END LOOP;
 PERFORM app_private.require_wipe_all(p_keep_current_admin);
 SELECT * INTO receipt FROM app_private.restore_safety_receipts WHERE id=p_safety_token AND operation='clear' AND actor=auth.uid() AND session_id=sid FOR UPDATE;
 IF NOT FOUND OR receipt.created_at<clock_timestamp()-interval '5 minutes' OR receipt.source_checksum IS DISTINCT FROM 'wipe-all:'||p_keep_current_admin::text THEN RAISE EXCEPTION 'Prepare and download a fresh safety backup before wiping';END IF;
 IF receipt.destination_state IS DISTINCT FROM app_private.wipe_all_state() THEN RAISE EXCEPTION 'Destination changed; review the wipe again';END IF;
 SELECT * INTO current_admin FROM public.admins WHERE user_id=v_actor;
 SELECT website_url INTO destination_url FROM public.event_settings WHERE id=1;
 SELECT * INTO setup FROM app_private.installation_state WHERE id;
 -- Auth credentials/accounts remain managed by Supabase. Revoke only application
 -- access, including still-valid JWTs, for all earlier sessions except the retained one.
 INSERT INTO app_private.admin_session_revocations(session_id,user_id,revoked_by)
 SELECT s.id,s.user_id,v_actor FROM auth.sessions s
 WHERE NOT(p_keep_current_admin AND s.id=sid AND s.user_id=v_actor)
 ON CONFLICT(session_id) DO NOTHING;
 EXECUTE 'TRUNCATE TABLE '||array_to_string(app_private.wipe_all_tables(),',')||' RESTART IDENTITY RESTRICT';
 DELETE FROM app_private.installation_state WHERE id;
 IF p_keep_current_admin THEN
  INSERT INTO public.admins SELECT (current_admin).*;
  IF setup.id IS NOT NULL THEN INSERT INTO app_private.installation_state SELECT (setup).*;END IF;
 END IF;
 INSERT INTO public.event_languages(display_name,enabled,language_code,sort_order) VALUES ('English',true,'en',1),('Føroyskt',true,'fo',2),('Deutsch',true,'de',3);
 INSERT INTO public.event_settings(id,event_name,default_language,timezone,website_url) VALUES(1,'My event','en','UTC',destination_url);
 PERFORM app_private.revoke_shortcut_capabilities();
 PERFORM app_private.revoke_guest_visit_receipts();
 PERFORM app_private.queue_admin_change(ARRAY['reset']);
 RETURN jsonb_build_object('application_data_cleared',true,'current_admin_retained',p_keep_current_admin,'sign_out_required',NOT p_keep_current_admin,'schema_ready',true,'setup_required',NOT p_keep_current_admin,'auth_accounts_preserved',true,'connection_configuration_preserved',true,'unpublished',true);
END $$;
REVOKE ALL ON FUNCTION app_private.wipe_all_tables(),app_private.wipe_all_state(),app_private.wipe_all_counts(),app_private.require_wipe_all(boolean) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.admin_preview_wipe_all(boolean),public.admin_prepare_wipe_all(boolean,text),public.admin_wipe_all(boolean,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.admin_preview_wipe_all(boolean),public.admin_prepare_wipe_all(boolean,text),public.admin_wipe_all(boolean,text,uuid) TO authenticated;

-- Admin change detection is operational state, outside Full and Partial backups.
-- Collect affected permissions per transaction. Publish its marker only after
-- the event writes complete, so readers see the same committed data and marker.
CREATE TABLE app_private.admin_change_clock (
 singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
 revisions jsonb NOT NULL DEFAULT jsonb_build_object('reset',gen_random_uuid())
);
INSERT INTO app_private.admin_change_clock DEFAULT VALUES;

CREATE TABLE app_private.admin_change_pending (
 transaction_id xid8 PRIMARY KEY,
 sections text[] NOT NULL
);
ALTER TABLE app_private.admin_change_clock ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.admin_change_pending ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.admin_change_clock,app_private.admin_change_pending FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION app_private.queue_admin_change(sections text[]) RETURNS void
 LANGUAGE sql SET search_path TO '' AS $$
 INSERT INTO app_private.admin_change_pending AS pending(transaction_id,sections)
 VALUES (pg_current_xact_id(),sections)
 ON CONFLICT (transaction_id) DO UPDATE SET sections=ARRAY(
  SELECT DISTINCT unnest(pending.sections||excluded.sections)
 ) WHERE NOT excluded.sections <@ pending.sections
$$;

CREATE FUNCTION app_private.commit_admin_change() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE affected text[]; revision uuid:=gen_random_uuid();
BEGIN
 DELETE FROM app_private.admin_change_pending WHERE transaction_id=NEW.transaction_id
 RETURNING sections INTO affected;
 UPDATE app_private.admin_change_clock
 SET revisions=revisions||(SELECT jsonb_object_agg(section,revision) FROM unnest(affected) section)
 WHERE singleton AND affected IS NOT NULL;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER commit_admin_change AFTER INSERT ON app_private.admin_change_pending
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.commit_admin_change();

CREATE FUNCTION app_private.track_admin_change() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE sections text[]:=string_to_array(TG_ARGV[0],','); before_data jsonb; after_data jsonb;
 ignored text[]:=ARRAY['updated_at','visited','visited_at','first_visited_at','last_visited_at','visit_count'];
 shared_household_fields text[]:=ARRAY['notes','postal_address','food','food_confirmed','food_interest'];
BEGIN
 -- Guest and service activity are outside the administrator-save prompt.
 IF auth.uid() IS NULL THEN RETURN NULL; END IF;
 IF TG_OP='UPDATE' THEN
  IF TG_TABLE_NAME='households' THEN
   before_data:=to_jsonb(OLD)-ignored;
   after_data:=to_jsonb(NEW)-ignored;
   IF before_data IS NOT DISTINCT FROM after_data THEN RETURN NULL; END IF;
   IF before_data-shared_household_fields IS NOT DISTINCT FROM after_data-shared_household_fields THEN
    sections:=ARRAY['households'];
    IF ARRAY[before_data->'food',before_data->'food_confirmed',before_data->'food_interest']
     IS DISTINCT FROM ARRAY[after_data->'food',after_data->'food_confirmed',after_data->'food_interest'] THEN
     sections:=sections||ARRAY['food'];
    END IF;
   END IF;
  ELSIF TG_TABLE_NAME='event_settings' THEN
   IF to_jsonb(OLD)-'updated_at' IS NOT DISTINCT FROM to_jsonb(NEW)-'updated_at' THEN RETURN NULL; END IF;
   IF (OLD.event_name,OLD.event_date,OLD.timezone,OLD.default_language,OLD.fallback_language,
       OLD.is_published,OLD.food_stage,OLD.food_enabled,OLD.other_enabled,OLD.planning_config,OLD.notification_preferences->'admin',
       coalesce(OLD.guest_interface_modes#>'{phone,notification_preferences}',OLD.notification_preferences)->'admin',
       coalesce(OLD.guest_interface_modes#>'{wide,notification_preferences}',OLD.notification_preferences)->'admin')
       IS DISTINCT FROM
      (NEW.event_name,NEW.event_date,NEW.timezone,NEW.default_language,NEW.fallback_language,
       NEW.is_published,NEW.food_stage,NEW.food_enabled,NEW.other_enabled,NEW.planning_config,NEW.notification_preferences->'admin',
       coalesce(NEW.guest_interface_modes#>'{phone,notification_preferences}',NEW.notification_preferences)->'admin',
       coalesce(NEW.guest_interface_modes#>'{wide,notification_preferences}',NEW.notification_preferences)->'admin') THEN
    sections:=sections||ARRAY['event'];
   END IF;
  ELSIF OLD IS NOT DISTINCT FROM NEW THEN
   RETURN NULL;
  END IF;
 END IF;
 PERFORM app_private.queue_admin_change(sections);
 RETURN NULL;
END $$;

DO $admin_change_triggers$
DECLARE target record;
BEGIN
 FOR target IN SELECT * FROM (VALUES
  ('public.event_settings','settings,languages'),
  ('public.event_languages','event'),
  ('public.translation_overrides','event'),
  ('public.event_translations','languages,settings'),
  ('public.households','households,invites,food'),
  ('public.guests','households,invites,food'),
  ('public.relation_groups','households,invites,food'),
  ('public.household_contacts','households,invites'),
  ('public.household_session_defaults','invites,food'),
  ('public.guest_session_overrides','invites,food'),
  ('public.guest_session_responses','invites'),
  ('public.rsvp_submissions','invites'),
  ('public.event_locations','venues,languages,households,invites,food'),
  ('public.event_sessions','venues,languages,households,invites,food'),
  ('public.venue_translations','venues,languages'),
  ('public.session_translations','venues,languages'),
  ('public.food_items','food,languages'),
  ('public.food_categories','food,languages'),
  ('public.food_item_types','food,languages'),
  ('public.food_groups','food'),
  ('public.food_claims','food'),
  ('public.food_item_translations','food,languages'),
  ('public.food_category_translations','food,languages'),
  ('public.food_type_translations','food,languages'),
  ('public.other_items','other'),
  ('public.other_categories','other'),
  ('public.message_templates','invites,settings,languages'),
  ('public.invitation_send_queue','invites'),
  ('public.invitation_deliveries','invites'),
  ('public.invitation_shortcut_batches','invites'),
  ('public.invitation_shortcut_items','invites'),
  ('app_private.shortcut_runtime','invites,settings')
 ) AS watched(table_name,sections) LOOP
  IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid=target.table_name::regclass
   AND tgname='track_admin_change' AND NOT tgisinternal) THEN
   EXECUTE format('CREATE TRIGGER track_admin_change AFTER INSERT OR UPDATE OR DELETE ON %s FOR EACH ROW EXECUTE FUNCTION app_private.track_admin_change(%L)',target.table_name::regclass,target.sections);
  END IF;
 END LOOP;
END $admin_change_triggers$;

CREATE FUNCTION public.admin_change_marker() RETURNS text
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
 PERFORM app_private.require_live_session();
 IF NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required. Sign in again.' USING ERRCODE='PT401'; END IF;
 RETURN (SELECT md5(jsonb_object_agg(section,revision)::text)
  FROM app_private.admin_change_clock c CROSS JOIN LATERAL jsonb_each(c.revisions) AS m(section,revision)
  WHERE c.singleton AND (section IN ('reset','event') OR public.admin_has_permission(section)));
END $$;

-- Include the restore generation so a pre-restore edit is stale even when a
-- returned row retains a legacy timestamp. Link visits do not edit the profile.
CREATE FUNCTION app_private.record_edit_revision(row_value anyelement, reset_revision text) RETURNS text
 LANGUAGE sql STABLE SET search_path TO '' SET timezone TO 'UTC' AS $$
 SELECT md5(jsonb_build_array(reset_revision,
  to_jsonb(row_value)-ARRAY['visited','visited_at','first_visited_at','last_visited_at','visit_count'])::text)
$$;

CREATE FUNCTION app_private.require_record_revision(row_value anyelement, expected_revision text) RETURNS void
 LANGUAGE plpgsql STABLE SET search_path TO '' AS $$
BEGIN
 IF expected_revision IS DISTINCT FROM app_private.record_edit_revision(row_value,
    (SELECT revisions->>'reset' FROM app_private.admin_change_clock WHERE singleton)) THEN
  RAISE EXCEPTION 'This record changed since you opened it. Refresh to review the latest version.';
 END IF;
END $$;

REVOKE ALL ON FUNCTION app_private.queue_admin_change(text[]),app_private.commit_admin_change(),
 app_private.track_admin_change(),app_private.record_edit_revision(anyelement,text),
 app_private.require_record_revision(anyelement,text),public.admin_change_marker()
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.admin_change_marker() TO authenticated;
-- End of admin change detection.

-- Private Realtime messages invalidate Overview only. Event facts return through
-- the authenticated read below, never through the broadcast.
DO $guest_overview_access$
BEGIN
 IF to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NULL
 OR to_regprocedure('realtime.topic()') IS NULL
 OR NOT EXISTS (SELECT 1 FROM pg_class WHERE oid=to_regclass('realtime.messages') AND relrowsecurity) THEN
  RETURN;
 END IF;
 IF NOT EXISTS (SELECT FROM pg_policy WHERE polrelid='realtime.messages'::regclass AND polname='rsvp_guest_overview_read') THEN
  CREATE POLICY rsvp_guest_overview_read ON realtime.messages
 FOR SELECT TO authenticated USING (extension='broadcast' AND
  CASE (SELECT realtime.topic())
   WHEN 'rsvp:guest-overview:invites' THEN (SELECT public.admin_has_permission('invites'))
   WHEN 'rsvp:guest-overview:food' THEN (SELECT public.admin_has_permission('food'))
   ELSE false END);
 END IF;
 -- Other applications may add broad permissive policies on this provider table.
 -- Those policies must not broaden subscriptions or allow client broadcasts here.
 IF NOT EXISTS (SELECT FROM pg_policy WHERE polrelid='realtime.messages'::regclass AND polname='rsvp_guest_overview_anonymous_scope') THEN
  CREATE POLICY rsvp_guest_overview_anonymous_scope ON realtime.messages
 AS RESTRICTIVE FOR SELECT TO anon USING (
  coalesce((SELECT realtime.topic()) NOT IN ('rsvp:guest-overview:invites','rsvp:guest-overview:food'),true)
  AND coalesce(topic NOT IN ('rsvp:guest-overview:invites','rsvp:guest-overview:food'),true));
 END IF;
 IF NOT EXISTS (SELECT FROM pg_policy WHERE polrelid='realtime.messages'::regclass AND polname='rsvp_guest_overview_read_scope') THEN
  CREATE POLICY rsvp_guest_overview_read_scope ON realtime.messages
 AS RESTRICTIVE FOR SELECT TO authenticated USING (
  (((SELECT realtime.topic()) IS DISTINCT FROM 'rsvp:guest-overview:invites'
    AND topic IS DISTINCT FROM 'rsvp:guest-overview:invites')
   OR (extension='broadcast' AND (SELECT public.admin_has_permission('invites'))))
  AND (((SELECT realtime.topic()) IS DISTINCT FROM 'rsvp:guest-overview:food'
    AND topic IS DISTINCT FROM 'rsvp:guest-overview:food')
   OR (extension='broadcast' AND (SELECT public.admin_has_permission('food')))));
 END IF;
 IF NOT EXISTS (SELECT FROM pg_policy WHERE polrelid='realtime.messages'::regclass AND polname='rsvp_guest_overview_server_only') THEN
  CREATE POLICY rsvp_guest_overview_server_only ON realtime.messages
 AS RESTRICTIVE FOR INSERT TO anon,authenticated WITH CHECK (
  coalesce((SELECT realtime.topic()) NOT IN ('rsvp:guest-overview:invites','rsvp:guest-overview:food'),true)
  AND coalesce(topic NOT IN ('rsvp:guest-overview:invites','rsvp:guest-overview:food'),true));
 END IF;
END $guest_overview_access$;

CREATE FUNCTION app_private.guest_overview_realtime_available() RETURNS boolean
 LANGUAGE sql STABLE SET search_path TO '' AS $$
 SELECT to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NOT NULL
 AND 4=(SELECT count(*) FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid
  WHERE c.oid=to_regclass('realtime.messages') AND c.relrowsecurity
  AND p.polname IN ('rsvp_guest_overview_read','rsvp_guest_overview_read_scope',
   'rsvp_guest_overview_anonymous_scope','rsvp_guest_overview_server_only'))
$$;

CREATE FUNCTION app_private.signal_guest_overview() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' SET lock_timeout TO '150ms' AS $$
DECLARE topic text:=TG_ARGV[0]; sent text:='rsvp.guest_overview_'||topic;
BEGIN
 -- Administrator edits use their existing Refresh/Dismiss signal. Combined or
 -- grouped guest writes can emit at most once per section in the transaction.
 IF auth.uid() IS NOT NULL OR current_setting(sent,true)='sent'
 OR NOT app_private.guest_overview_realtime_available() THEN RETURN NULL; END IF;
 BEGIN
  EXECUTE 'SELECT realtime.send(''{}''::jsonb,''changed'',$1,true)'
   USING 'rsvp:guest-overview:'||topic;
  PERFORM set_config(sent,'sent',true);
 EXCEPTION WHEN OTHERS THEN
  -- A provider outage or missing daily partition cannot undo a guest save.
  RAISE DEBUG 'Guest Overview signal unavailable (%)',SQLSTATE;
 END;
 RETURN NULL;
END $$;

CREATE TRIGGER guest_overview_visit AFTER UPDATE OF visit_count ON public.households
 FOR EACH ROW WHEN (OLD.visit_count IS DISTINCT FROM NEW.visit_count)
 EXECUTE FUNCTION app_private.signal_guest_overview('invites');
CREATE TRIGGER guest_overview_submission AFTER INSERT ON public.rsvp_submissions
 FOR EACH ROW EXECUTE FUNCTION app_private.signal_guest_overview('invites');
CREATE TRIGGER guest_overview_interest AFTER UPDATE OF food_interest ON public.households
 FOR EACH ROW WHEN (OLD.food_interest IS DISTINCT FROM NEW.food_interest)
 EXECUTE FUNCTION app_private.signal_guest_overview('food');
CREATE TRIGGER guest_overview_claim_membership AFTER INSERT OR DELETE ON public.food_claims
 FOR EACH ROW EXECUTE FUNCTION app_private.signal_guest_overview('food');
CREATE TRIGGER guest_overview_claim_quantity AFTER UPDATE OF quantity ON public.food_claims
 FOR EACH ROW WHEN (OLD.quantity IS DISTINCT FROM NEW.quantity)
 EXECUTE FUNCTION app_private.signal_guest_overview('food');

CREATE FUNCTION public.admin_guest_overview() RETURNS jsonb
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $$
DECLARE i boolean;f boolean;realtime_available boolean;
BEGIN
 PERFORM app_private.require_live_session();
 IF NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required. Sign in again.' USING ERRCODE='PT401'; END IF;
 i:=public.admin_has_permission('invites');
 f:=public.admin_has_permission('food');
 realtime_available:=(i OR f) AND app_private.guest_overview_realtime_available();
 RETURN jsonb_build_object(
  'realtime',realtime_available,
  'topics',to_jsonb(array_remove(ARRAY[
   CASE WHEN i THEN 'rsvp:guest-overview:invites' END,
   CASE WHEN f THEN 'rsvp:guest-overview:food' END],NULL)),
  'households',CASE WHEN i OR f THEN coalesce((SELECT jsonb_agg(jsonb_build_object('id',h.id)
   || CASE WHEN i THEN jsonb_build_object('visit_count',h.visit_count,'first_visited_at',h.first_visited_at,
    'last_visited_at',h.last_visited_at,'rsvp_state',h.rsvp_state) ELSE '{}'::jsonb END
   || CASE WHEN f THEN jsonb_build_object('food_interest',h.food_interest) ELSE '{}'::jsonb END)
   FROM public.households h),'[]'::jsonb) ELSE '[]'::jsonb END,
  'guests',CASE WHEN i OR f THEN coalesce((SELECT jsonb_agg(jsonb_build_object(
   'id',g.id,'household_id',g.household_id,'is_child',g.is_child,'archived_at',g.archived_at))
   FROM public.guests g),'[]'::jsonb) ELSE '[]'::jsonb END,
  'responses',CASE WHEN i THEN coalesce((SELECT jsonb_agg(jsonb_build_object(
   'guest_id',r.guest_id,'session_id',r.session_id,'rsvp_status',r.rsvp_status))
   FROM public.guest_session_responses r),'[]'::jsonb) ELSE '[]'::jsonb END,
  'submissions',CASE WHEN i THEN (SELECT count(*) FROM public.rsvp_submissions) ELSE 0 END,
  'claims',CASE WHEN f THEN coalesce((SELECT jsonb_agg(jsonb_build_object(
   'household_id',c.household_id,'food_item_id',c.food_item_id,'quantity',c.quantity))
   FROM public.food_claims c),'[]'::jsonb) ELSE '[]'::jsonb END,
  'overrides',CASE WHEN i OR f THEN coalesce((SELECT jsonb_agg(jsonb_build_object(
   'guest_id',o.guest_id,'session_id',o.session_id,'is_invited',o.is_invited))
   FROM public.guest_session_overrides o),'[]'::jsonb) ELSE '[]'::jsonb END);
END $$;
REVOKE ALL ON FUNCTION app_private.guest_overview_realtime_available(),app_private.signal_guest_overview(),
 public.admin_guest_overview() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.admin_guest_overview() TO authenticated;
-- End of the guest Overview feed.

-- BEGIN RSVP PHOTO EDGE SCHEMA
CREATE TABLE app_private.rsvp_photo_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  mode text NOT NULL DEFAULT 'supabase' CHECK (mode IN ('supabase','drive-copy','drive-only')),
  uploads_open boolean NOT NULL DEFAULT false,
  uploads_before_rsvp boolean,
  uploads_after_rsvp boolean,
  guest_album_visible boolean NOT NULL DEFAULT false,
  guest_album_before_rsvp boolean,
  guest_album_after_rsvp boolean,
  max_per_household integer NOT NULL DEFAULT 20 CHECK (max_per_household BETWEEN 1 AND 100),
  guest_upload_concurrency integer NOT NULL DEFAULT 2 CHECK (guest_upload_concurrency BETWEEN 1 AND 3),
  max_upload_bytes integer NOT NULL DEFAULT 8388608 CHECK (max_upload_bytes IN (2097152,4194304,6291456,8388608)),
  convert_heic boolean NOT NULL DEFAULT true,
  resize_oversized boolean NOT NULL DEFAULT true,
  drive_folder jsonb,
  drive_credential jsonb,
  storage_plan jsonb,
  manual_order uuid[] NOT NULL DEFAULT '{}'
);
INSERT INTO app_private.rsvp_photo_settings(singleton) VALUES(true);

CREATE TABLE app_private.rsvp_photos (
  id uuid PRIMARY KEY,
  household_id uuid,
  household_name text,
  guest_name text,
  mode text NOT NULL CHECK (mode IN ('supabase','drive-copy','drive-only','planned')),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 255),
  mime_type text NOT NULL CHECK (mime_type IN ('image/jpeg','image/png','image/webp')),
  byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 8388608),
  file_path text UNIQUE,
  drive_id text UNIQUE,
  drive_folder text,
  thumbnail_size integer,
  image_width integer,
  image_height integer,
  taken_at timestamp without time zone,
  capture_checked boolean NOT NULL DEFAULT false,
  display_metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(display_metadata) = 'object'),
  metadata_revision integer NOT NULL DEFAULT 0 CHECK (metadata_revision >= 0),
  retired_path text,
  move_checksum text,
  staged_supabase_path text,
  drive_cleanup_checksum text,
  trashed_at timestamptz,
  trash_drive_pending boolean NOT NULL DEFAULT false,
  operation_token uuid,
  operation_expires_at timestamptz,
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved','pending','approved','hidden')),
  uploaded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  storage_plan jsonb,
  storage_state jsonb,
  CONSTRAINT rsvp_photo_legacy_path CHECK (mode = 'planned' OR (mode = 'drive-only') = (file_path IS NULL)),
  CONSTRAINT rsvp_photo_planned_state CHECK (
    (mode = 'planned' AND storage_state IS NOT NULL) OR
    (mode <> 'planned' AND storage_state IS NULL AND storage_plan IS NULL)
  ),
  CONSTRAINT rsvp_photo_thumbnail_size CHECK (thumbnail_size BETWEEN 12 AND 524288),
  CONSTRAINT rsvp_photo_image_dimensions CHECK (
    (image_width IS NULL AND image_height IS NULL) OR
    coalesce(image_width BETWEEN 1 AND 8192 AND image_height BETWEEN 1 AND 8192,false)
  ),
  CONSTRAINT rsvp_photo_retired_path CHECK (
    (retired_path IS NULL AND move_checksum IS NULL) OR
    (retired_path IS NOT NULL AND mode = 'drive-only' AND drive_id IS NOT NULL AND coalesce(move_checksum ~ '^[a-f0-9]{64}$',false))
  ),
  CONSTRAINT rsvp_photo_staged_supabase_path CHECK (
    staged_supabase_path IS NULL OR (
      mode = 'drive-only' AND retired_path IS NULL AND drive_id IS NOT NULL AND drive_folder IS NOT NULL
      AND char_length(staged_supabase_path) <= 300 AND left(staged_supabase_path,37) = id::text || '/'
      AND staged_supabase_path ~ '^[a-f0-9-]{36}/[A-Za-z0-9][A-Za-z0-9_.-]*$'
    )
  ),
  CONSTRAINT rsvp_photo_drive_cleanup CHECK (
    drive_cleanup_checksum IS NULL OR (
      mode = 'supabase' AND file_path IS NOT NULL AND drive_id IS NOT NULL AND drive_folder IS NOT NULL
      AND drive_cleanup_checksum ~ '^[a-f0-9]{64}$'
    )
  ),
  CONSTRAINT rsvp_photo_trash_state CHECK (
    (trashed_at IS NULL OR status <> 'reserved')
    AND (NOT trash_drive_pending OR (trashed_at IS NOT NULL AND drive_id IS NOT NULL))
  )
);
ALTER TABLE app_private.rsvp_photo_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_private.rsvp_photos ENABLE ROW LEVEL SECURITY;

CREATE INDEX rsvp_photos_household_status_idx ON app_private.rsvp_photos (household_id, status, uploaded_at)
  WHERE household_id IS NOT NULL;
CREATE INDEX rsvp_photos_expired_reservation_idx ON app_private.rsvp_photos (uploaded_at) WHERE status = 'reserved';

CREATE FUNCTION app_private.rsvp_photo_json(p_photo app_private.rsvp_photos) RETURNS jsonb
LANGUAGE sql STABLE STRICT SET search_path TO '' AS $$
  SELECT jsonb_build_object(
    'id',p_photo.id,'householdId',p_photo.household_id,'mode',p_photo.mode,
    'householdName',p_photo.household_name,'guestName',p_photo.guest_name,
    'name',p_photo.name,'type',p_photo.mime_type,'size',p_photo.byte_size,'path',p_photo.file_path,
    'driveId',p_photo.drive_id,'driveFolder',p_photo.drive_folder,'status',p_photo.status,
    'thumbnailSize',p_photo.thumbnail_size,'takenAt',p_photo.taken_at,'captureChecked',p_photo.capture_checked,
    'width',p_photo.image_width,'height',p_photo.image_height,
    'displayMetadata',p_photo.display_metadata,'metadataRevision',p_photo.metadata_revision,
    'retiredPath',p_photo.retired_path,'moveChecksum',p_photo.move_checksum,
    'stagedSupabasePath',p_photo.staged_supabase_path,'driveCleanupChecksum',p_photo.drive_cleanup_checksum,
    'trashedAt',p_photo.trashed_at,'trashDrivePending',p_photo.trash_drive_pending,
    'uploadedAt',p_photo.uploaded_at
  ) || CASE WHEN p_photo.mode = 'planned' THEN jsonb_build_object(
    'storagePlan',p_photo.storage_plan,'storageState',p_photo.storage_state
  ) ELSE '{}'::jsonb END
$$;

CREATE FUNCTION app_private.rsvp_photo_filename_part(p_label text, p_fallback text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path TO '' AS $$
  SELECT coalesce(nullif(trim(BOTH '-' FROM left(regexp_replace(
    regexp_replace(normalize(translate(replace(replace(p_label,'Æ','Ae'),'æ','ae'),'ØøÐð','OoDd'), NFKD),
      U&'[\0300-\036f]', '', 'g'), '[^A-Za-z0-9]+', '-', 'g'), 64)), ''), p_fallback)
$$;

CREATE FUNCTION app_private.rsvp_photo_providers(p_values jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path TO '' AS $$
  SELECT CASE WHEN jsonb_typeof(p_values) IS DISTINCT FROM 'array' THEN false ELSE
    jsonb_array_length(p_values) <= 3 AND
    (SELECT count(DISTINCT value) = jsonb_array_length(p_values)
       AND coalesce(bool_and(value IN ('"disk"'::jsonb,'"supabase"'::jsonb,'"drive"'::jsonb)),true)
     FROM jsonb_array_elements(p_values)) END
$$;

CREATE FUNCTION app_private.rsvp_photo_valid_plan(p_plan jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path TO '' AS $$
  SELECT CASE WHEN jsonb_typeof(p_plan) IS DISTINCT FROM 'object'
    OR NOT app_private.rsvp_photo_providers(p_plan->'providers')
    OR NOT app_private.rsvp_photo_providers(p_plan->'targets') THEN false ELSE coalesce(
    p_plan - ARRAY['providers','primary','approach','targets'] = '{}'::jsonb
    AND p_plan->'providers' ? (p_plan->>'primary')
    AND NOT (p_plan->'targets' ? (p_plan->>'primary'))
    AND p_plan->'targets' <@ (p_plan->'providers')
    AND CASE p_plan->>'approach'
      WHEN 'keep' THEN jsonb_array_length(p_plan->'targets') = 0
      WHEN 'copy-approval' THEN jsonb_array_length(p_plan->'targets') > 0
      WHEN 'copy-upload' THEN jsonb_array_length(p_plan->'targets') > 0
      WHEN 'move-approval' THEN jsonb_array_length(p_plan->'targets') = 1
      ELSE false END, false) END
$$;

CREATE FUNCTION app_private.rsvp_photo_valid_storage_state(p_storage jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path TO '' AS $$
  SELECT CASE WHEN jsonb_typeof(p_storage) IS DISTINCT FROM 'object'
    OR NOT app_private.rsvp_photo_providers(p_storage->'copies')
    OR NOT app_private.rsvp_photo_providers(p_storage->'staged') THEN false ELSE coalesce(
    p_storage - ARRAY['copies','staged','autoDone','cleanup'] = '{}'::jsonb
    AND jsonb_typeof(p_storage->'autoDone') = 'boolean'
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(p_storage->'staged') AS staged(value)
      WHERE p_storage->'copies' ? staged.value)
    AND CASE WHEN p_storage->'cleanup' = 'null'::jsonb THEN true
      WHEN jsonb_typeof(p_storage->'cleanup') IS DISTINCT FROM 'object'
        OR NOT app_private.rsvp_photo_providers(p_storage->'cleanup'->'remove') THEN false
      ELSE (p_storage->'cleanup') - ARRAY['keep','remove','checksum'] = '{}'::jsonb
        AND jsonb_array_length(p_storage->'cleanup'->'remove') > 0
        AND p_storage->'copies' ? (p_storage->'cleanup'->>'keep')
        AND NOT (p_storage->'cleanup'->'remove' ? (p_storage->'cleanup'->>'keep'))
        AND p_storage->'cleanup'->'remove' <@ (p_storage->'copies')
        AND p_storage->'cleanup'->>'checksum' ~ '^[a-f0-9]{64}$'
      END, false) END
$$;

CREATE FUNCTION app_private.rsvp_photo_stage_allowed(
  p_household_id uuid, p_guest boolean, p_before boolean, p_after boolean
) RETURNS boolean
LANGUAGE sql STABLE SET search_path TO '' AS $$
  SELECT CASE WHEN p_household_id IS NULL THEN NOT p_guest AND p_before ELSE EXISTS (
    SELECT FROM public.households h
    WHERE h.id=p_household_id AND h.archived_at IS NULL
      AND EXISTS (SELECT FROM public.guests g WHERE g.household_id=h.id AND g.archived_at IS NULL)
      AND (NOT p_guest OR (h.invite_code IS NOT NULL
        AND EXISTS (SELECT FROM public.event_settings WHERE id=1 AND is_published)))
      AND CASE WHEN EXISTS (SELECT FROM public.rsvp_submissions WHERE household_id=h.id)
        THEN p_after ELSE p_before END
  ) END
$$;

CREATE FUNCTION public.rsvp_photo_state(p_action text, p_args jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE
  prefs app_private.rsvp_photo_settings;
  photo app_private.rsvp_photos;
  patch jsonb;
  upload_preferences_arg jsonb;
  photo_id uuid;
  target_photo_id uuid;
  manual_order_arg uuid[];
  manual_position integer;
  capture_time timestamp without time zone;
  expected_revision integer;
  household_id_arg uuid;
  uploads_before_arg boolean;
  uploads_after_arg boolean;
  uploads_patch boolean;
  album_before_arg boolean;
  album_after_arg boolean;
  album_patch boolean;
  selected_mode text;
  drive_id_arg text;
  drive_folder_arg text;
  file_path_arg text;
  photo_name text;
  household_name_arg text;
  guest_name_arg text;
  photographer_id_arg uuid;
  size_arg integer;
  storage_plan_arg jsonb;
  storage_state_arg jsonb;
  cleanup_left jsonb;
  expires_before timestamptz := statement_timestamp() - interval '1 day';
BEGIN
  IF jsonb_typeof(p_args) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Invalid photo request' USING ERRCODE = 'PT400';
  END IF;

  CASE p_action
  WHEN 'settings' THEN
    IF p_args ? 'patch' THEN
      patch := p_args->'patch';
      upload_preferences_arg := patch->'uploadPreferences';
      IF jsonb_typeof(patch) IS DISTINCT FROM 'object'
         OR patch - ARRAY['mode','storagePlan','uploadsOpen','uploadsBeforeRsvp','uploadsAfterRsvp',
           'guestAlbumVisible','guestAlbumBeforeRsvp','guestAlbumAfterRsvp','maxPerHousehold','driveFolder',
           'uploadPreferences'] <> '{}'::jsonb
         OR (patch ? 'mode' AND NOT coalesce(patch->>'mode' IN ('supabase','drive-copy','drive-only'), false))
         OR (patch ? 'storagePlan' AND (patch ? 'mode' OR NOT app_private.rsvp_photo_valid_plan(patch->'storagePlan')))
         OR (patch ? 'uploadsOpen' AND (jsonb_typeof(patch->'uploadsOpen') IS DISTINCT FROM 'boolean'
           OR patch ?| ARRAY['uploadsBeforeRsvp','uploadsAfterRsvp']))
         OR (patch ? 'uploadsBeforeRsvp' AND jsonb_typeof(patch->'uploadsBeforeRsvp') IS DISTINCT FROM 'boolean')
         OR (patch ? 'uploadsAfterRsvp' AND jsonb_typeof(patch->'uploadsAfterRsvp') IS DISTINCT FROM 'boolean')
         OR (patch ? 'guestAlbumVisible' AND (jsonb_typeof(patch->'guestAlbumVisible') IS DISTINCT FROM 'boolean'
           OR patch ?| ARRAY['guestAlbumBeforeRsvp','guestAlbumAfterRsvp']))
         OR (patch ? 'guestAlbumBeforeRsvp' AND jsonb_typeof(patch->'guestAlbumBeforeRsvp') IS DISTINCT FROM 'boolean')
         OR (patch ? 'guestAlbumAfterRsvp' AND jsonb_typeof(patch->'guestAlbumAfterRsvp') IS DISTINCT FROM 'boolean')
         OR (patch ? 'maxPerHousehold' AND (
           jsonb_typeof(patch->'maxPerHousehold') IS DISTINCT FROM 'number'
           OR NOT coalesce(patch->>'maxPerHousehold' ~ '^([1-9][0-9]?|100)$', false)
         ))
         OR (patch ? 'uploadPreferences' AND (
           jsonb_typeof(upload_preferences_arg) IS DISTINCT FROM 'object'
           OR upload_preferences_arg = '{}'::jsonb
           OR upload_preferences_arg - ARRAY['guestConcurrency','maxBytes','convertHeic','resizeOversized'] <> '{}'::jsonb
           OR (upload_preferences_arg ? 'guestConcurrency' AND (
             jsonb_typeof(upload_preferences_arg->'guestConcurrency') IS DISTINCT FROM 'number'
             OR NOT coalesce(upload_preferences_arg->>'guestConcurrency' IN ('1','2','3'), false)
           ))
           OR (upload_preferences_arg ? 'maxBytes' AND (
             jsonb_typeof(upload_preferences_arg->'maxBytes') IS DISTINCT FROM 'number'
             OR NOT coalesce(upload_preferences_arg->>'maxBytes' IN ('2097152','4194304','6291456','8388608'), false)
           ))
           OR (upload_preferences_arg ? 'convertHeic' AND jsonb_typeof(upload_preferences_arg->'convertHeic') IS DISTINCT FROM 'boolean')
           OR (upload_preferences_arg ? 'resizeOversized' AND jsonb_typeof(upload_preferences_arg->'resizeOversized') IS DISTINCT FROM 'boolean')
         )) THEN
        RAISE EXCEPTION 'Invalid photo settings' USING ERRCODE = 'PT400';
      END IF;
      IF patch ? 'driveFolder' AND patch->'driveFolder' <> 'null'::jsonb THEN
        IF jsonb_typeof(patch->'driveFolder') IS DISTINCT FROM 'object'
           OR (patch->'driveFolder') - ARRAY['id','name'] <> '{}'::jsonb
           OR jsonb_typeof(patch->'driveFolder'->'id') IS DISTINCT FROM 'string'
           OR NOT coalesce(patch->'driveFolder'->>'id' ~ '^[A-Za-z0-9_-]{1,200}$', false)
           OR jsonb_typeof(patch->'driveFolder'->'name') IS DISTINCT FROM 'string'
           OR NOT coalesce(char_length(patch->'driveFolder'->>'name') BETWEEN 1 AND 255, false) THEN
          RAISE EXCEPTION 'Invalid Drive folder' USING ERRCODE = 'PT400';
        END IF;
      END IF;
      SELECT * INTO STRICT prefs FROM app_private.rsvp_photo_settings WHERE singleton FOR UPDATE;
      IF patch ? 'mode' AND prefs.storage_plan IS NOT NULL THEN
        RAISE EXCEPTION 'Use the storage plan to change photo providers' USING ERRCODE = 'PT409';
      END IF;
      storage_plan_arg := CASE WHEN patch ? 'storagePlan' THEN patch->'storagePlan' ELSE prefs.storage_plan END;
      IF (upload_preferences_arg IS NULL OR patch - 'uploadPreferences' <> '{}'::jsonb)
        AND storage_plan_arg->'providers' ? 'drive' AND (
        prefs.drive_credential IS NULL OR
        (CASE WHEN patch ? 'driveFolder' THEN patch->'driveFolder' ELSE prefs.drive_folder END)->>'id' IS NULL
      ) THEN
        RAISE EXCEPTION 'Connect Google Drive and choose a folder before enabling it' USING ERRCODE = 'PT409';
      END IF;
      -- Resolve both stages against the same locked row before updating legacy aggregates.
      uploads_patch := patch ?| ARRAY['uploadsOpen','uploadsBeforeRsvp','uploadsAfterRsvp'];
      IF uploads_patch THEN
        uploads_before_arg := coalesce((patch->>'uploadsBeforeRsvp')::boolean, (patch->>'uploadsOpen')::boolean,
          prefs.uploads_before_rsvp, prefs.uploads_open);
        uploads_after_arg := coalesce((patch->>'uploadsAfterRsvp')::boolean, (patch->>'uploadsOpen')::boolean,
          prefs.uploads_after_rsvp, prefs.uploads_open);
      END IF;
      album_patch := patch ?| ARRAY['guestAlbumVisible','guestAlbumBeforeRsvp','guestAlbumAfterRsvp'];
      IF album_patch THEN
        album_before_arg := coalesce((patch->>'guestAlbumBeforeRsvp')::boolean, (patch->>'guestAlbumVisible')::boolean,
          prefs.guest_album_before_rsvp, prefs.guest_album_visible);
        album_after_arg := coalesce((patch->>'guestAlbumAfterRsvp')::boolean, (patch->>'guestAlbumVisible')::boolean,
          prefs.guest_album_after_rsvp, prefs.guest_album_visible);
      END IF;
      UPDATE app_private.rsvp_photo_settings AS s SET
        mode = coalesce(patch->>'mode',s.mode),
        storage_plan = storage_plan_arg,
        uploads_open = CASE WHEN uploads_patch THEN uploads_before_arg OR uploads_after_arg ELSE s.uploads_open END,
        uploads_before_rsvp = CASE WHEN uploads_patch THEN uploads_before_arg ELSE s.uploads_before_rsvp END,
        uploads_after_rsvp = CASE WHEN uploads_patch THEN uploads_after_arg ELSE s.uploads_after_rsvp END,
        guest_album_visible = CASE WHEN album_patch THEN album_before_arg OR album_after_arg ELSE s.guest_album_visible END,
        guest_album_before_rsvp = CASE WHEN album_patch THEN album_before_arg ELSE s.guest_album_before_rsvp END,
        guest_album_after_rsvp = CASE WHEN album_patch THEN album_after_arg ELSE s.guest_album_after_rsvp END,
        max_per_household = coalesce((patch->>'maxPerHousehold')::integer,s.max_per_household),
        guest_upload_concurrency = coalesce((upload_preferences_arg->>'guestConcurrency')::integer,s.guest_upload_concurrency),
        max_upload_bytes = coalesce((upload_preferences_arg->>'maxBytes')::integer,s.max_upload_bytes),
        convert_heic = coalesce((upload_preferences_arg->>'convertHeic')::boolean,s.convert_heic),
        resize_oversized = coalesce((upload_preferences_arg->>'resizeOversized')::boolean,s.resize_oversized),
        drive_folder = CASE WHEN patch ? 'driveFolder' THEN nullif(patch->'driveFolder','null'::jsonb)
                            ELSE s.drive_folder END
        WHERE s.singleton RETURNING * INTO prefs;
    ELSE
      SELECT * INTO STRICT prefs FROM app_private.rsvp_photo_settings WHERE singleton;
    END IF;
    uploads_before_arg := coalesce(prefs.uploads_before_rsvp,prefs.uploads_open);
    uploads_after_arg := coalesce(prefs.uploads_after_rsvp,prefs.uploads_open);
    album_before_arg := coalesce(prefs.guest_album_before_rsvp,prefs.guest_album_visible);
    album_after_arg := coalesce(prefs.guest_album_after_rsvp,prefs.guest_album_visible);
    RETURN jsonb_build_object(
      'mode',prefs.mode,'uploadsOpen',uploads_before_arg OR uploads_after_arg,
      'uploadsBeforeRsvp',uploads_before_arg,'uploadsAfterRsvp',uploads_after_arg,
      'guestAlbumVisible',album_before_arg OR album_after_arg,
      'guestAlbumBeforeRsvp',album_before_arg,'guestAlbumAfterRsvp',album_after_arg,
      'maxPerHousehold',prefs.max_per_household,'driveFolder',prefs.drive_folder,'manualOrder',prefs.manual_order,
      'uploadPreferences',jsonb_build_object('guestConcurrency',prefs.guest_upload_concurrency,
        'maxBytes',prefs.max_upload_bytes,'convertHeic',prefs.convert_heic,'resizeOversized',prefs.resize_oversized)
    ) || CASE WHEN prefs.storage_plan IS NULL THEN '{}'::jsonb
              ELSE jsonb_build_object('storagePlan',prefs.storage_plan) END;

  WHEN 'album_access', 'upload_access' THEN
    IF p_args - ARRAY['householdId','guest'] <> '{}'::jsonb
       OR jsonb_typeof(p_args->'guest') IS DISTINCT FROM 'boolean'
       OR (p_args->'householdId' IS DISTINCT FROM 'null'::jsonb AND NOT coalesce(
         jsonb_typeof(p_args->'householdId') = 'string'
         AND p_args->>'householdId' ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$',false)) THEN
      RAISE EXCEPTION 'Invalid photo access request' USING ERRCODE = 'PT400';
    END IF;
    household_id_arg := (p_args->>'householdId')::uuid;
    SELECT * INTO STRICT prefs FROM app_private.rsvp_photo_settings WHERE singleton;
    IF p_action = 'upload_access' THEN
      RETURN to_jsonb(app_private.rsvp_photo_stage_allowed(household_id_arg, (p_args->>'guest')::boolean,
        coalesce(prefs.uploads_before_rsvp,prefs.uploads_open), coalesce(prefs.uploads_after_rsvp,prefs.uploads_open)));
    END IF;
    RETURN to_jsonb(app_private.rsvp_photo_stage_allowed(household_id_arg, (p_args->>'guest')::boolean,
      coalesce(prefs.guest_album_before_rsvp,prefs.guest_album_visible),
      coalesce(prefs.guest_album_after_rsvp,prefs.guest_album_visible)));

  WHEN 'guest_photographers' THEN
    IF p_args - ARRAY['householdId','guest'] <> '{}'::jsonb
       OR jsonb_typeof(p_args->'guest') IS DISTINCT FROM 'boolean'
       OR NOT coalesce(p_args->>'householdId' ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$',false) THEN
      RAISE EXCEPTION 'Invalid photo household' USING ERRCODE = 'PT400';
    END IF;
    household_id_arg := (p_args->>'householdId')::uuid;
    IF NOT app_private.rsvp_photo_stage_allowed(household_id_arg, (p_args->>'guest')::boolean, true, true) THEN
      RAISE EXCEPTION 'Photo household is unavailable' USING ERRCODE = 'PT403';
    END IF;
    RETURN (
      WITH guests AS (
        SELECT g.id, g.sort_order, g.created_at,
          coalesce(nullif(left(btrim(concat_ws(' ',g.first_name,g.last_name)),120),''),'Guest') AS name,
          CASE WHEN g.id = c.guest_id THEN 1 WHEN g.id = h.primary_guest_id THEN 2 END AS priority
        FROM public.households h
        JOIN public.guests g ON g.household_id = h.id AND g.archived_at IS NULL
        LEFT JOIN public.household_contacts c ON c.household_id = h.id
          AND c.is_household_primary AND c.archived_at IS NULL
        WHERE h.id = household_id_arg
      )
      SELECT jsonb_build_object(
        'photographers', coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) ORDER BY sort_order,created_at,id),'[]'::jsonb),
        'primaryGuestId', (array_agg(id ORDER BY priority) FILTER (WHERE priority IS NOT NULL))[1]
      ) FROM guests
    );

  WHEN 'move_photo' THEN
    IF p_args - ARRAY['id','targetId','after'] <> '{}'::jsonb
       OR jsonb_typeof(p_args->'after') IS DISTINCT FROM 'boolean'
       OR NOT coalesce(p_args->>'id' ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$',false)
       OR NOT coalesce(p_args->>'targetId' ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$',false) THEN
      RAISE EXCEPTION 'Invalid photo move' USING ERRCODE = 'PT400';
    END IF;
    photo_id := (p_args->>'id')::uuid;
    target_photo_id := (p_args->>'targetId')::uuid;
    IF photo_id = target_photo_id THEN
      RAISE EXCEPTION 'Choose another photo as the move target' USING ERRCODE = 'PT400';
    END IF;
    SELECT * INTO STRICT prefs FROM app_private.rsvp_photo_settings WHERE singleton FOR UPDATE;
    SELECT coalesce(array_agg(p.id ORDER BY saved.position NULLS LAST,p.uploaded_at DESC,p.id),'{}')
      INTO manual_order_arg
      FROM app_private.rsvp_photos AS p
      LEFT JOIN unnest(prefs.manual_order) WITH ORDINALITY AS saved(id,position) ON saved.id = p.id
      WHERE p.status <> 'reserved' AND p.trashed_at IS NULL;
    IF NOT (photo_id = ANY(manual_order_arg) AND target_photo_id = ANY(manual_order_arg)) THEN
      RAISE EXCEPTION 'Photo move is unavailable' USING ERRCODE = 'PT404';
    END IF;
    manual_order_arg := array_remove(manual_order_arg,photo_id);
    manual_position := array_position(manual_order_arg,target_photo_id);
    IF p_args->'after' = 'true'::jsonb THEN manual_position := manual_position + 1; END IF;
    manual_order_arg := manual_order_arg[1:manual_position - 1] || ARRAY[photo_id] || manual_order_arg[manual_position:];
    UPDATE app_private.rsvp_photo_settings SET manual_order = manual_order_arg WHERE singleton;
    RETURN jsonb_build_object('manualOrder',manual_order_arg);

  WHEN 'credential' THEN
    IF p_args ? 'value' THEN
      IF jsonb_typeof(p_args->'value') NOT IN ('object','null') OR length((p_args->'value')::text) > 16384 THEN
        RAISE EXCEPTION 'Invalid photo credential' USING ERRCODE = 'PT400';
      END IF;
      UPDATE app_private.rsvp_photo_settings AS s
        SET drive_credential = nullif(p_args->'value','null'::jsonb)
        WHERE s.singleton
          AND (NOT (p_args ? 'expected') OR s.drive_credential IS NOT DISTINCT FROM nullif(p_args->'expected','null'::jsonb))
          AND (NOT (p_args ? 'expectedDriveFolder') OR s.drive_folder->>'id' IS NOT DISTINCT FROM p_args->>'expectedDriveFolder')
        RETURNING * INTO prefs;
      IF NOT FOUND THEN RAISE EXCEPTION 'Photo credential changed' USING ERRCODE = 'PT409'; END IF;
    ELSE
      SELECT * INTO STRICT prefs FROM app_private.rsvp_photo_settings WHERE singleton;
    END IF;
    RETURN prefs.drive_credential;

  WHEN 'drive_disconnect' THEN
    SELECT * INTO STRICT prefs FROM app_private.rsvp_photo_settings WHERE singleton FOR UPDATE;
    IF prefs.drive_credential IS DISTINCT FROM nullif(p_args->'expected','null'::jsonb) THEN
      RAISE EXCEPTION 'Photo credential changed' USING ERRCODE = 'PT409';
    END IF;
    IF prefs.storage_plan->'providers' ? 'drive' OR EXISTS (
      SELECT FROM app_private.rsvp_photos AS p WHERE p.drive_id IS NOT NULL OR (
        p.trashed_at IS NULL AND p.storage_plan->'targets' ? 'drive' AND p.storage_state->>'autoDone' = 'false'
        AND (p.status <> 'reserved' OR p.uploaded_at >= expires_before)
      )
    ) THEN RETURN 'false'::jsonb; END IF;
    UPDATE app_private.rsvp_photo_settings SET mode = 'supabase', drive_folder = NULL, drive_credential = NULL
      WHERE singleton;
    RETURN 'true'::jsonb;

  WHEN 'reserve', 'reserve_named' THEN
    IF NOT coalesce(p_args->>'id' ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$',false)
       OR (p_args ? 'photographerId' AND (p_action <> 'reserve_named' OR p_args->>'householdId' IS NULL
           OR NOT coalesce(p_args->>'photographerId' ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$',false)))
       OR NOT coalesce(jsonb_typeof(p_args->'size') = 'number' AND p_args->>'size' ~ '^[1-9][0-9]{0,6}$',false)
       OR (p_action = 'reserve' AND (jsonb_typeof(p_args->'name') IS DISTINCT FROM 'string'
           OR NOT coalesce(char_length(p_args->>'name') BETWEEN 1 AND 255,false)))
       OR NOT coalesce(p_args->>'type' IN ('image/jpeg','image/png','image/webp'),false)
       OR NOT coalesce(p_args->>'mode' IN ('supabase','drive-copy','drive-only')
          OR (p_action = 'reserve_named' AND p_args->>'mode' = 'planned'),false) THEN
      RAISE EXCEPTION 'Invalid photo reservation' USING ERRCODE = 'PT400';
    END IF;
    photo_id := (p_args->>'id')::uuid;
    household_id_arg := (p_args->>'householdId')::uuid;
    selected_mode := p_args->>'mode';
    size_arg := (p_args->>'size')::integer;
    file_path_arg := p_args->>'path';
    photo_name := p_args->>'name';
    drive_id_arg := p_args->>'driveId';
    drive_folder_arg := p_args->>'driveFolder';
    storage_plan_arg := p_args->'storagePlan';
    IF size_arg > 8388608 THEN
      RAISE EXCEPTION 'Photo is too large' USING ERRCODE = 'PT413';
    END IF;
    IF selected_mode = 'planned' THEN
      IF NOT app_private.rsvp_photo_valid_plan(storage_plan_arg) OR file_path_arg IS NOT NULL
         OR (storage_plan_arg->>'primary' = 'drive') <> (drive_id_arg IS NOT NULL)
         OR (drive_id_arg IS NOT NULL AND drive_id_arg !~ '^[A-Za-z0-9_-]{1,200}$')
         OR (storage_plan_arg->'providers' ? 'drive') <> (drive_folder_arg IS NOT NULL)
         OR (drive_folder_arg IS NOT NULL AND drive_folder_arg !~ '^[A-Za-z0-9_-]{1,200}$') THEN
        RAISE EXCEPTION 'Invalid photo storage plan' USING ERRCODE = 'PT400';
      END IF;
      storage_state_arg := jsonb_build_object('copies','[]'::jsonb,
        'staged',jsonb_build_array(storage_plan_arg->>'primary'),'autoDone',false,'cleanup',null);
    ELSIF storage_plan_arg IS NOT NULL OR (p_action = 'reserve' AND (
         ((selected_mode = 'drive-only') <> (file_path_arg IS NULL))
         OR (file_path_arg IS NOT NULL AND NOT coalesce(
           char_length(file_path_arg) <= 300 AND file_path_arg ~ '^[A-Za-z0-9][A-Za-z0-9_./-]*$'
           AND file_path_arg !~ '(^|/)\.{1,2}(/|$)'
           AND file_path_arg !~ '//|/$', false))))
       OR (drive_id_arg IS NOT NULL AND (selected_mode <> 'drive-only' OR drive_id_arg !~ '^[A-Za-z0-9_-]{1,200}$'))
       OR (drive_folder_arg IS NOT NULL AND (selected_mode = 'supabase' OR drive_folder_arg !~ '^[A-Za-z0-9_-]{1,200}$')) THEN
      RAISE EXCEPTION 'Invalid photo destination' USING ERRCODE = 'PT400';
    END IF;

    -- The singleton lock serializes only reservation checks and settings changes;
    -- uploading and all remote I/O occur after this transaction.
    SELECT * INTO STRICT prefs FROM app_private.rsvp_photo_settings WHERE singleton FOR UPDATE;
    IF size_arg > prefs.max_upload_bytes THEN
      RAISE EXCEPTION 'Photo is too large' USING ERRCODE = 'PT413';
    END IF;
    IF (selected_mode = 'planned' AND storage_plan_arg IS DISTINCT FROM prefs.storage_plan)
       OR (selected_mode <> 'planned' AND (prefs.storage_plan IS NOT NULL OR selected_mode <> prefs.mode)) THEN
      RAISE EXCEPTION 'Photo settings changed. Try again.' USING ERRCODE = 'PT409';
    END IF;
    IF (selected_mode IN ('drive-only','drive-copy') OR drive_folder_arg IS NOT NULL) AND
       (drive_folder_arg IS NULL OR drive_folder_arg IS DISTINCT FROM prefs.drive_folder->>'id'
         OR (selected_mode = 'planned' AND prefs.drive_credential IS NULL)) THEN
      RAISE EXCEPTION 'Drive folder changed. Try again.' USING ERRCODE = 'PT409';
    END IF;
    IF household_id_arg IS NOT NULL THEN
      -- RSVP submission takes an exclusive household lock before writing its first submission.
      PERFORM FROM public.households WHERE id = household_id_arg FOR SHARE;
      IF NOT app_private.rsvp_photo_stage_allowed(household_id_arg, true,
        coalesce(prefs.uploads_before_rsvp,prefs.uploads_open), coalesce(prefs.uploads_after_rsvp,prefs.uploads_open)) THEN
        RAISE EXCEPTION 'Photo collection is closed' USING ERRCODE = 'PT403';
      END IF;
      IF (SELECT count(*) FROM app_private.rsvp_photos AS p
          WHERE p.household_id = household_id_arg AND p.trashed_at IS NULL
            AND (p.status <> 'reserved' OR p.uploaded_at >= expires_before)) >= prefs.max_per_household THEN
        RAISE EXCEPTION 'Household photo limit reached' USING ERRCODE = 'PT409';
      END IF;
    END IF;
    IF (SELECT count(*) FROM app_private.rsvp_photos) >= 5000 THEN
      RAISE EXCEPTION 'Photo limit reached' USING ERRCODE = 'PT409';
    END IF;
    IF p_action = 'reserve_named' THEN
      IF household_id_arg IS NULL THEN
        SELECT e.event_name INTO household_name_arg FROM public.event_settings e WHERE e.id = 1;
        SELECT a.name INTO guest_name_arg FROM public.admins a
          WHERE a.user_id = (p_args->>'adminId')::uuid AND a.access_state = 'active'
          AND a.access_permissions->'sections'->>'settings' = 'edit';
        IF NOT FOUND THEN RAISE EXCEPTION 'Photo upload is forbidden' USING ERRCODE = 'PT403'; END IF;
        household_name_arg := coalesce(nullif(btrim(household_name_arg),''),'Event');
        guest_name_arg := coalesce(nullif(btrim(guest_name_arg),''),'Organizer');
      ELSE
        SELECT h.household_name INTO household_name_arg FROM public.households h
          WHERE h.id = household_id_arg AND h.archived_at IS NULL
          AND EXISTS (SELECT FROM public.event_settings e WHERE e.id = 1 AND e.is_published);
        IF NOT FOUND THEN RAISE EXCEPTION 'Photo upload is forbidden' USING ERRCODE = 'PT403'; END IF;
        photographer_id_arg := (p_args->>'photographerId')::uuid;
        IF photographer_id_arg IS NULL THEN
          SELECT CASE WHEN count(*) = 1 THEN min(btrim(concat_ws(' ',g.first_name,g.last_name))) END
            INTO guest_name_arg FROM public.guests g WHERE g.household_id = household_id_arg AND g.archived_at IS NULL;
        ELSE
          SELECT left(btrim(concat_ws(' ',g.first_name,g.last_name)),120) INTO guest_name_arg
            FROM public.guests g WHERE g.id = photographer_id_arg AND g.household_id = household_id_arg
            AND g.archived_at IS NULL;
          IF NOT FOUND THEN RAISE EXCEPTION 'Photographer is unavailable' USING ERRCODE = 'PT400'; END IF;
        END IF;
        household_name_arg := coalesce(nullif(btrim(household_name_arg),''),'Household');
        guest_name_arg := coalesce(nullif(guest_name_arg,''),'Guest');
      END IF;
      photo_name := app_private.rsvp_photo_filename_part(household_name_arg,
          CASE WHEN household_id_arg IS NULL THEN 'Event' ELSE 'Household' END)
        || '_' || app_private.rsvp_photo_filename_part(guest_name_arg,
          CASE WHEN household_id_arg IS NULL THEN 'Organizer' ELSE 'Guest' END)
        || '_' || to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYYMMDD"T"HH24MISSUS"Z"')
        || CASE p_args->>'type' WHEN 'image/jpeg' THEN '.jpg' WHEN 'image/png' THEN '.png' ELSE '.webp' END;
      file_path_arg := CASE WHEN selected_mode IN ('supabase','drive-copy') THEN photo_id::text || '/' || photo_name END;
    END IF;
    INSERT INTO app_private.rsvp_photos
      (id,household_id,household_name,guest_name,mode,name,mime_type,byte_size,file_path,drive_id,drive_folder,
        storage_plan,storage_state)
      VALUES (photo_id,household_id_arg,household_name_arg,guest_name_arg,selected_mode,photo_name,
        p_args->>'type',size_arg,file_path_arg,drive_id_arg,drive_folder_arg,storage_plan_arg,storage_state_arg)
      RETURNING * INTO photo;

  WHEN 'list' THEN
    household_id_arg := (p_args->>'householdId')::uuid;
    RETURN coalesce((
      SELECT jsonb_agg(app_private.rsvp_photo_json(p) ORDER BY coalesce(p.trashed_at,p.uploaded_at) DESC,p.id)
      FROM app_private.rsvp_photos AS p
      WHERE (household_id_arg IS NULL OR p.household_id = household_id_arg)
        AND CASE WHEN p_args->'deletingOnly' = 'true'::jsonb
                 THEN household_id_arg IS NULL AND p.trashed_at IS NOT NULL
                   AND p_args->'approvedOnly' IS DISTINCT FROM 'true'::jsonb
                 WHEN p.trashed_at IS NOT NULL THEN household_id_arg IS NULL
                   AND p_args->'includeDeleting' = 'true'::jsonb
                   AND p_args->'approvedOnly' IS DISTINCT FROM 'true'::jsonb
                 WHEN p_args->'approvedOnly' = 'true'::jsonb THEN p.status = 'approved'
                 WHEN p_args->'includeReserved' = 'true'::jsonb
                 THEN household_id_arg IS NULL OR p.status <> 'reserved' OR p.uploaded_at >= expires_before
                 ELSE p.status <> 'reserved' END
    ),'[]'::jsonb);

  WHEN 'expired' THEN
    -- The backend may remove the private file first, then delete its reservation.
    RETURN coalesce((
      SELECT jsonb_agg(app_private.rsvp_photo_json(p) ORDER BY p.uploaded_at,p.id)
      FROM (
        SELECT * FROM app_private.rsvp_photos WHERE status = 'reserved' AND uploaded_at < expires_before
        ORDER BY uploaded_at,id LIMIT 100
      ) AS p
    ),'[]'::jsonb);

  WHEN 'row' THEN
    SELECT * INTO photo FROM app_private.rsvp_photos WHERE id = (p_args->>'id')::uuid
      AND (trashed_at IS NULL OR p_args->'includeDeleting' = 'true'::jsonb);

  WHEN 'edit_metadata' THEN
    patch := p_args->'metadata';
    IF p_args - ARRAY['id','expectedRevision','metadata'] <> '{}'::jsonb
       OR NOT coalesce(p_args->>'id' ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$',false)
       OR NOT coalesce(jsonb_typeof(p_args->'expectedRevision') = 'number'
          AND p_args->>'expectedRevision' ~ '^(0|[1-9][0-9]{0,9})$',false)
       OR jsonb_typeof(patch) IS DISTINCT FROM 'object' OR patch = '{}'::jsonb
       OR patch - ARRAY['householdName','guestName','takenAt','comment'] <> '{}'::jsonb THEN
      RAISE EXCEPTION 'Invalid photo metadata' USING ERRCODE = 'PT400';
    END IF;
    IF (p_args->>'expectedRevision')::bigint > 2147483647 OR EXISTS (
      SELECT FROM jsonb_each(patch) AS item(key,value)
      WHERE jsonb_typeof(item.value) NOT IN ('string','null')
        OR char_length(item.value #>> '{}') > CASE WHEN item.key = 'comment' THEN 1000 ELSE 120 END
    ) THEN
      RAISE EXCEPTION 'Invalid photo metadata' USING ERRCODE = 'PT400';
    END IF;
    IF patch->>'takenAt' IS NOT NULL THEN
      IF patch->>'takenAt' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]{1,6})?)?$' THEN
        RAISE EXCEPTION 'Invalid photo capture date' USING ERRCODE = 'PT400';
      END IF;
      BEGIN
        capture_time := (patch->>'takenAt')::timestamp without time zone;
      EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
        RAISE EXCEPTION 'Invalid photo capture date' USING ERRCODE = 'PT400';
      END;
      patch := jsonb_set(patch,'{takenAt}',to_jsonb(capture_time));
    END IF;
    expected_revision := (p_args->>'expectedRevision')::integer;
    SELECT * INTO photo FROM app_private.rsvp_photos
      WHERE id = (p_args->>'id')::uuid AND status <> 'reserved' AND trashed_at IS NULL FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Photo is unavailable' USING ERRCODE = 'PT404'; END IF;
    IF photo.metadata_revision <> expected_revision THEN
      RAISE EXCEPTION 'Photo details changed' USING ERRCODE = 'PT409';
    END IF;
    patch := photo.display_metadata || patch;
    IF patch IS DISTINCT FROM photo.display_metadata THEN
      IF photo.metadata_revision = 2147483647 THEN
        RAISE EXCEPTION 'Photo metadata revision limit reached' USING ERRCODE = 'PT409';
      END IF;
      UPDATE app_private.rsvp_photos SET display_metadata = patch, metadata_revision = metadata_revision + 1
        WHERE id = photo.id RETURNING * INTO photo;
    END IF;

  WHEN 'lock' THEN
    UPDATE app_private.rsvp_photos AS p SET
      operation_token = (p_args->>'token')::uuid,
      operation_expires_at = clock_timestamp() + interval '8 minutes'
    WHERE p.id = (p_args->>'id')::uuid AND (p.operation_token IS NULL OR p.operation_expires_at <= clock_timestamp())
    RETURNING * INTO photo;
    IF NOT FOUND THEN RAISE EXCEPTION 'Photo operation in progress or unavailable' USING ERRCODE = 'PT409'; END IF;

  WHEN 'unlock' THEN
    UPDATE app_private.rsvp_photos AS p SET operation_token = NULL, operation_expires_at = NULL
    WHERE p.id = (p_args->>'id')::uuid AND p.operation_token = (p_args->>'token')::uuid;

  WHEN 'guest_edit_photographer', 'thumbnail_ready', 'storage_adopt', 'storage_update', 'move_ref', 'move_commit', 'move_clean', 'sync_finish',
       'move_supabase_stage', 'move_supabase_commit', 'move_drive_clean', 'delete_mark', 'delete_drive_done', 'delete_finalize' THEN
    SELECT * INTO photo FROM app_private.rsvp_photos AS p
    WHERE p.id = (p_args->>'id')::uuid AND p.operation_token = (p_args->>'token')::uuid
      AND p.operation_expires_at > clock_timestamp() FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Photo operation is unavailable' USING ERRCODE = 'PT409'; END IF;
    IF photo.trashed_at IS NOT NULL AND p_action NOT IN ('delete_mark','delete_drive_done','delete_finalize') THEN
      RAISE EXCEPTION 'Photo deletion is in progress' USING ERRCODE = 'PT409';
    END IF;
    IF photo.mode = 'planned' AND p_action IN ('move_ref','move_commit','move_clean',
      'move_supabase_stage','move_supabase_commit','move_drive_clean','sync_finish') THEN
      RAISE EXCEPTION 'Use the storage plan for this photo' USING ERRCODE = 'PT409';
    END IF;
    CASE p_action
    WHEN 'guest_edit_photographer' THEN
      IF p_args - ARRAY['id','token','householdId','photographerId'] <> '{}'::jsonb
         OR NOT coalesce(p_args->>'householdId' ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$',false)
         OR NOT coalesce(p_args->>'photographerId' ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$',false) THEN
        RAISE EXCEPTION 'Invalid photo attribution' USING ERRCODE = 'PT400';
      END IF;
      household_id_arg := (p_args->>'householdId')::uuid;
      IF photo.household_id IS DISTINCT FROM household_id_arg OR photo.status <> 'pending'
         OR NOT app_private.rsvp_photo_stage_allowed(household_id_arg, true, true, true) THEN
        RAISE EXCEPTION 'Guest photo cannot be changed' USING ERRCODE = 'PT403';
      END IF;
      SELECT coalesce(nullif(left(btrim(concat_ws(' ',g.first_name,g.last_name)),120),''),'Guest') INTO guest_name_arg
        FROM public.guests g WHERE g.id = (p_args->>'photographerId')::uuid
        AND g.household_id = household_id_arg AND g.archived_at IS NULL;
      IF NOT FOUND THEN RAISE EXCEPTION 'Photographer is unavailable' USING ERRCODE = 'PT400'; END IF;
      IF (CASE WHEN photo.display_metadata ? 'guestName' THEN photo.display_metadata->>'guestName'
               ELSE photo.guest_name END) IS DISTINCT FROM guest_name_arg THEN
        IF photo.metadata_revision = 2147483647 THEN
          RAISE EXCEPTION 'Photo metadata revision limit reached' USING ERRCODE = 'PT409';
        END IF;
        UPDATE app_private.rsvp_photos SET display_metadata = photo.display_metadata || jsonb_build_object('guestName',guest_name_arg),
          metadata_revision = photo.metadata_revision + 1 WHERE id = photo.id RETURNING * INTO photo;
      END IF;
    WHEN 'thumbnail_ready' THEN
      size_arg := (p_args->>'size')::integer;
      IF photo.status = 'reserved' OR NOT coalesce(size_arg BETWEEN 12 AND 524288,false) THEN
        RAISE EXCEPTION 'Thumbnail is unavailable' USING ERRCODE = 'PT409';
      END IF;
      UPDATE app_private.rsvp_photos SET thumbnail_size = size_arg,
        image_width = CASE WHEN p_args ?& ARRAY['width','height'] THEN (p_args->>'width')::integer ELSE image_width END,
        image_height = CASE WHEN p_args ?& ARRAY['width','height'] THEN (p_args->>'height')::integer ELSE image_height END,
        taken_at = coalesce((p_args->>'takenAt')::timestamp without time zone,taken_at),
        capture_checked = capture_checked OR (p_args ? 'takenAt')
      WHERE id = photo.id RETURNING * INTO photo;
    WHEN 'storage_adopt' THEN
      IF photo.mode <> 'planned' THEN
        IF photo.status = 'reserved' OR photo.retired_path IS NOT NULL OR photo.drive_cleanup_checksum IS NOT NULL
           OR photo.staged_supabase_path IS NOT NULL THEN
          RAISE EXCEPTION 'Complete the earlier photo operation before changing storage' USING ERRCODE = 'PT409';
        END IF;
        storage_state_arg := jsonb_build_object(
          'copies',CASE WHEN photo.mode = 'drive-only' THEN '["drive"]'::jsonb
                        WHEN photo.mode = 'drive-copy' AND photo.status <> 'pending' AND photo.drive_id IS NOT NULL
                        THEN '["supabase","drive"]'::jsonb ELSE '["supabase"]'::jsonb END,
          'staged',CASE WHEN photo.drive_id IS NOT NULL AND (photo.mode = 'supabase'
                        OR (photo.mode = 'drive-copy' AND photo.status = 'pending'))
                        THEN '["drive"]'::jsonb ELSE '[]'::jsonb END,
          'autoDone',true,'cleanup',null);
        -- Keep the legacy object path and Drive references so the adopted row can read its original files.
        UPDATE app_private.rsvp_photos SET mode = 'planned', storage_state = storage_state_arg
          WHERE id = photo.id RETURNING * INTO photo;
      END IF;
    WHEN 'storage_update' THEN
      storage_state_arg := p_args->'storageState';
      IF photo.mode <> 'planned' OR NOT app_private.rsvp_photo_valid_storage_state(storage_state_arg) OR
         p_args - ARRAY['id','token','storageState','driveId','driveFolder'] <> '{}'::jsonb OR
         (photo.status <> 'reserved' AND storage_state_arg->'copies' = '[]'::jsonb) OR
         (photo.storage_state->'autoDone' = 'true'::jsonb AND storage_state_arg->'autoDone' <> 'true'::jsonb) THEN
        RAISE EXCEPTION 'Invalid photo storage state' USING ERRCODE = 'PT400';
      END IF;
      IF EXISTS (
        SELECT FROM jsonb_array_elements_text(storage_state_arg->'copies') AS copy(provider)
        WHERE NOT (photo.storage_state->'copies' ? copy.provider OR photo.storage_state->'staged' ? copy.provider)
      ) OR EXISTS (
        SELECT FROM jsonb_array_elements_text(photo.storage_state->'copies') AS copy(provider)
        WHERE NOT (storage_state_arg->'copies' ? copy.provider
          OR coalesce(photo.storage_state->'cleanup'->'remove' ? copy.provider,false))
      ) THEN
        RAISE EXCEPTION 'Stage new copies and record cleanup before removing verified copies' USING ERRCODE = 'PT409';
      END IF;
      IF storage_state_arg->'cleanup' <> 'null'::jsonb AND photo.thumbnail_size IS NULL THEN
        RAISE EXCEPTION 'Build a thumbnail before removing an original' USING ERRCODE = 'PT409';
      END IF;
      IF photo.storage_state->'cleanup' <> 'null'::jsonb THEN
        SELECT coalesce(jsonb_agg(removal.provider),'[]'::jsonb) INTO cleanup_left
          FROM jsonb_array_elements_text(photo.storage_state->'cleanup'->'remove') AS removal(provider)
          WHERE storage_state_arg->'copies' ? removal.provider;
        IF (cleanup_left = '[]'::jsonb AND storage_state_arg->'cleanup' <> 'null'::jsonb)
           OR (cleanup_left <> '[]'::jsonb AND (
             storage_state_arg->'cleanup'->'keep' IS DISTINCT FROM photo.storage_state->'cleanup'->'keep'
             OR storage_state_arg->'cleanup'->'checksum' IS DISTINCT FROM photo.storage_state->'cleanup'->'checksum'
             OR NOT (storage_state_arg->'cleanup'->'remove' <@ cleanup_left
               AND cleanup_left <@ (storage_state_arg->'cleanup'->'remove'))
           )) THEN
          RAISE EXCEPTION 'Complete pending photo cleanup before changing it' USING ERRCODE = 'PT409';
        END IF;
      END IF;
      drive_id_arg := CASE WHEN p_args ? 'driveId' THEN p_args->>'driveId' ELSE photo.drive_id END;
      drive_folder_arg := CASE WHEN p_args ? 'driveFolder' THEN p_args->>'driveFolder' ELSE photo.drive_folder END;
      IF (drive_id_arg IS NOT NULL AND (drive_id_arg !~ '^[A-Za-z0-9_-]{1,200}$' OR drive_folder_arg IS NULL))
         OR (drive_folder_arg IS NOT NULL AND drive_folder_arg !~ '^[A-Za-z0-9_-]{1,200}$')
         OR ((storage_state_arg->'copies' ? 'drive' OR storage_state_arg->'staged' ? 'drive') <> (drive_id_arg IS NOT NULL))
         OR (photo.drive_id IS NOT NULL AND drive_id_arg IS NOT NULL AND drive_id_arg <> photo.drive_id)
         OR (photo.drive_folder IS NOT NULL AND drive_folder_arg IS NOT NULL AND drive_folder_arg <> photo.drive_folder) THEN
        RAISE EXCEPTION 'Photo Drive reference does not match storage state' USING ERRCODE = 'PT409';
      END IF;
      IF drive_id_arg IS NOT NULL AND photo.drive_id IS NULL THEN
        SELECT * INTO STRICT prefs FROM app_private.rsvp_photo_settings WHERE singleton FOR UPDATE;
        IF prefs.drive_credential IS NULL OR drive_folder_arg IS DISTINCT FROM coalesce(photo.drive_folder,prefs.drive_folder->>'id') THEN
          RAISE EXCEPTION 'Drive folder changed. Try again.' USING ERRCODE = 'PT409';
        END IF;
      END IF;
      UPDATE app_private.rsvp_photos SET storage_state = storage_state_arg, drive_id = drive_id_arg,
        drive_folder = drive_folder_arg WHERE id = photo.id RETURNING * INTO photo;
    WHEN 'move_ref' THEN
      drive_id_arg := p_args->>'driveId';
      drive_folder_arg := p_args->>'driveFolder';
      SELECT * INTO STRICT prefs FROM app_private.rsvp_photo_settings WHERE singleton FOR UPDATE;
      IF photo.status = 'reserved' OR photo.file_path IS NULL OR photo.drive_id IS NOT NULL
         OR photo.drive_cleanup_checksum IS NOT NULL
         OR prefs.drive_credential IS NULL
         OR NOT coalesce(drive_id_arg ~ '^[A-Za-z0-9_-]{1,200}$',false)
         OR NOT coalesce(drive_folder_arg ~ '^[A-Za-z0-9_-]{1,200}$',false)
         OR drive_folder_arg IS DISTINCT FROM coalesce(photo.drive_folder,prefs.drive_folder->>'id') THEN
        RAISE EXCEPTION 'Destination is unavailable for this photo' USING ERRCODE = 'PT409';
      END IF;
      UPDATE app_private.rsvp_photos SET drive_id = drive_id_arg, drive_folder = drive_folder_arg
        WHERE id = photo.id RETURNING * INTO photo;
    WHEN 'move_commit' THEN
      IF photo.status = 'reserved' OR photo.thumbnail_size IS NULL OR photo.file_path IS NULL
         OR photo.drive_cleanup_checksum IS NOT NULL
         OR photo.drive_id IS NULL OR photo.drive_id IS DISTINCT FROM p_args->>'driveId'
         OR photo.drive_folder IS DISTINCT FROM p_args->>'driveFolder'
         OR NOT coalesce(p_args->>'checksum' ~ '^[a-f0-9]{64}$',false) THEN
        RAISE EXCEPTION 'Verified Drive destination or thumbnail is unavailable' USING ERRCODE = 'PT409';
      END IF;
      UPDATE app_private.rsvp_photos SET mode = 'drive-only', retired_path = photo.file_path,
        move_checksum = p_args->>'checksum', file_path = NULL
        WHERE id = photo.id RETURNING * INTO photo;
    WHEN 'move_clean' THEN
      IF photo.drive_cleanup_checksum IS NOT NULL THEN
        RAISE EXCEPTION 'Drive cleanup is pending' USING ERRCODE = 'PT409';
      END IF;
      UPDATE app_private.rsvp_photos SET retired_path = NULL, move_checksum = NULL WHERE id = photo.id RETURNING * INTO photo;
    WHEN 'move_supabase_stage', 'move_supabase_commit' THEN
      file_path_arg := p_args->>'path';
      IF photo.status = 'reserved' OR photo.retired_path IS NOT NULL OR photo.drive_cleanup_checksum IS NOT NULL
         OR photo.drive_id IS NULL OR photo.drive_id IS DISTINCT FROM p_args->>'driveId'
         OR photo.drive_folder IS NULL OR photo.drive_folder IS DISTINCT FROM p_args->>'driveFolder' THEN
        RAISE EXCEPTION 'Verified Supabase destination is unavailable' USING ERRCODE = 'PT409';
      END IF;
      IF p_action = 'move_supabase_stage' THEN
        IF photo.mode <> 'drive-only' OR NOT coalesce(char_length(file_path_arg) <= 300
           AND left(file_path_arg,37) = photo.id::text || '/'
           AND file_path_arg ~ '^[a-f0-9-]{36}/[A-Za-z0-9][A-Za-z0-9_.-]*$',false)
           OR (photo.staged_supabase_path IS NOT NULL AND photo.staged_supabase_path IS DISTINCT FROM file_path_arg) THEN
          RAISE EXCEPTION 'Supabase staging path is unavailable' USING ERRCODE = 'PT409';
        END IF;
        UPDATE app_private.rsvp_photos SET staged_supabase_path = file_path_arg WHERE id = photo.id RETURNING * INTO photo;
      ELSE
        IF file_path_arg IS NULL OR file_path_arg IS DISTINCT FROM coalesce(photo.file_path,photo.staged_supabase_path)
           OR NOT coalesce(p_args->>'checksum' ~ '^[a-f0-9]{64}$',false) THEN
          RAISE EXCEPTION 'Verified Supabase destination is unavailable' USING ERRCODE = 'PT409';
        END IF;
        UPDATE app_private.rsvp_photos SET mode = 'supabase', file_path = file_path_arg, staged_supabase_path = NULL,
          drive_cleanup_checksum = p_args->>'checksum' WHERE id = photo.id RETURNING * INTO photo;
      END IF;
    WHEN 'move_drive_clean' THEN
      IF photo.mode <> 'supabase' OR (photo.drive_cleanup_checksum IS NULL AND photo.drive_id IS NOT NULL) THEN
        RAISE EXCEPTION 'Drive cleanup is unavailable' USING ERRCODE = 'PT409';
      END IF;
      UPDATE app_private.rsvp_photos SET drive_id = NULL, drive_folder = NULL, drive_cleanup_checksum = NULL
        WHERE id = photo.id RETURNING * INTO photo;
    WHEN 'delete_mark' THEN
      IF p_args ? 'householdId' AND (
        p_args->>'householdId' IS NULL OR photo.household_id IS DISTINCT FROM (p_args->>'householdId')::uuid
        OR photo.status <> 'pending' OR NOT app_private.rsvp_photo_stage_allowed(photo.household_id, true, true, true)
      ) THEN
        RAISE EXCEPTION 'Guest photo cannot be deleted' USING ERRCODE = 'PT403';
      END IF;
      IF photo.status = 'reserved' THEN
        RAISE EXCEPTION 'Photo upload is incomplete' USING ERRCODE = 'PT409';
      END IF;
      IF photo.trashed_at IS NULL THEN
        UPDATE app_private.rsvp_photos SET trashed_at = clock_timestamp(), trash_drive_pending = photo.drive_id IS NOT NULL
          WHERE id = photo.id RETURNING * INTO photo;
      END IF;
    WHEN 'delete_drive_done' THEN
      IF photo.trashed_at IS NULL THEN
        RAISE EXCEPTION 'Photo deletion has not started' USING ERRCODE = 'PT409';
      END IF;
      IF photo.trash_drive_pending THEN
        UPDATE app_private.rsvp_photos SET trash_drive_pending = false WHERE id = photo.id RETURNING * INTO photo;
      END IF;
    WHEN 'delete_finalize' THEN
      IF photo.trashed_at IS NULL OR photo.trash_drive_pending THEN
        RAISE EXCEPTION 'Photo deletion is incomplete' USING ERRCODE = 'PT409';
      END IF;
      DELETE FROM app_private.rsvp_photos WHERE id = photo.id RETURNING * INTO photo;
    WHEN 'sync_finish' THEN
      IF photo.status <> 'reserved' OR photo.mode <> 'drive-only' OR photo.drive_id IS NULL
         OR photo.drive_id IS DISTINCT FROM p_args->>'driveId' OR photo.drive_folder IS DISTINCT FROM p_args->>'driveFolder' THEN
        RAISE EXCEPTION 'Drive reservation is unavailable' USING ERRCODE = 'PT409';
      END IF;
      UPDATE app_private.rsvp_photos SET status = 'pending' WHERE id = photo.id RETURNING * INTO photo;
    END CASE;

  WHEN 'finish' THEN
    SELECT * INTO photo FROM app_private.rsvp_photos WHERE id = (p_args->>'id')::uuid FOR UPDATE;
    IF photo.trashed_at IS NOT NULL THEN RAISE EXCEPTION 'Photo deletion is in progress' USING ERRCODE = 'PT409'; END IF;
    IF FOUND AND photo.status = 'reserved' THEN
      -- Organizer recovery bypasses the guest policy. Completed receipts remain retryable.
      IF photo.household_id IS NOT NULL AND p_args->'guest' IS DISTINCT FROM 'false'::jsonb THEN
        SELECT * INTO STRICT prefs FROM app_private.rsvp_photo_settings WHERE singleton FOR SHARE;
        PERFORM FROM public.households WHERE id = photo.household_id FOR SHARE;
        IF NOT app_private.rsvp_photo_stage_allowed(photo.household_id, true,
          coalesce(prefs.uploads_before_rsvp,prefs.uploads_open), coalesce(prefs.uploads_after_rsvp,prefs.uploads_open)) THEN
          RAISE EXCEPTION 'Photo collection is closed' USING ERRCODE = 'PT403';
        END IF;
      END IF;
      -- Only organizer Drive recovery supplies the matching verified file reference after expiry.
      IF (photo.uploaded_at < expires_before AND NOT coalesce(
          photo.mode = 'planned' AND photo.storage_plan->>'primary' = 'drive'
          AND photo.drive_id = p_args->>'driveId' AND photo.drive_folder = p_args->>'driveFolder',false))
         OR (photo.mode = 'drive-only' AND photo.drive_id IS NULL) THEN
        RAISE EXCEPTION 'Photo reservation is unavailable' USING ERRCODE = 'PT409';
      END IF;
      IF photo.mode = 'planned' AND (
         photo.operation_token IS NULL OR photo.operation_token IS DISTINCT FROM (p_args->>'token')::uuid
         OR photo.operation_expires_at <= clock_timestamp()
         OR NOT (photo.storage_state->'copies' ? (photo.storage_plan->>'primary'))
         OR (photo.storage_plan->>'approach' = 'copy-upload' AND (
           photo.storage_state->'autoDone' <> 'true'::jsonb
           OR NOT (photo.storage_plan->'targets' <@ (photo.storage_state->'copies'))
         ))) THEN
        RAISE EXCEPTION 'Photo upload or automatic copies are incomplete' USING ERRCODE = 'PT409';
      END IF;
      UPDATE app_private.rsvp_photos SET status = 'pending' WHERE id = photo.id RETURNING * INTO photo;
    END IF;

  WHEN 'drive_ref' THEN
    drive_id_arg := p_args->>'driveId';
    drive_folder_arg := p_args->>'driveFolder';
    IF NOT coalesce(drive_id_arg ~ '^[A-Za-z0-9_-]{1,200}$',false)
       OR NOT coalesce(drive_folder_arg ~ '^[A-Za-z0-9_-]{1,200}$',false) THEN
      RAISE EXCEPTION 'Invalid Drive file reference' USING ERRCODE = 'PT400';
    END IF;
    SELECT * INTO photo FROM app_private.rsvp_photos WHERE id = (p_args->>'id')::uuid FOR UPDATE;
    IF photo.trashed_at IS NOT NULL OR photo.drive_cleanup_checksum IS NOT NULL THEN
      RAISE EXCEPTION 'Photo is unavailable for Drive copy' USING ERRCODE = 'PT409';
    END IF;
    IF FOUND AND photo.drive_id IS NULL THEN
      SELECT * INTO STRICT prefs FROM app_private.rsvp_photo_settings WHERE singleton FOR UPDATE;
      IF prefs.drive_credential IS NULL OR photo.mode <> 'drive-copy' OR photo.status = 'reserved' OR
         photo.drive_folder IS DISTINCT FROM drive_folder_arg THEN
        RAISE EXCEPTION 'Photo is unavailable for Drive copy' USING ERRCODE = 'PT409';
      END IF;
      UPDATE app_private.rsvp_photos SET drive_id = drive_id_arg WHERE id = photo.id RETURNING * INTO photo;
    END IF;

  WHEN 'approve' THEN
    SELECT * INTO photo FROM app_private.rsvp_photos WHERE id = (p_args->>'id')::uuid FOR UPDATE;
    IF photo.trashed_at IS NOT NULL THEN RAISE EXCEPTION 'Photo deletion is in progress' USING ERRCODE = 'PT409'; END IF;
    IF FOUND AND photo.status <> 'approved' THEN
      IF photo.status <> 'pending' OR (photo.mode IN ('drive-copy','drive-only') AND photo.drive_id IS NULL) THEN
        RAISE EXCEPTION 'Photo upload is incomplete' USING ERRCODE = 'PT409';
      END IF;
      IF photo.mode = 'planned' AND (
         photo.operation_token IS NULL OR photo.operation_token IS DISTINCT FROM (p_args->>'token')::uuid
         OR photo.operation_expires_at <= clock_timestamp() OR photo.storage_state->'copies' = '[]'::jsonb
         OR photo.storage_state->'cleanup' <> 'null'::jsonb
         OR (photo.storage_plan->>'approach' IN ('copy-approval','move-approval') AND photo.storage_state->'autoDone' <> 'true'::jsonb)
      ) THEN
        RAISE EXCEPTION 'Photo approval or automatic copies are incomplete' USING ERRCODE = 'PT409';
      END IF;
      UPDATE app_private.rsvp_photos SET status = 'approved' WHERE id = photo.id RETURNING * INTO photo;
    END IF;

  WHEN 'hide', 'unhide' THEN
    SELECT * INTO photo FROM app_private.rsvp_photos WHERE id = (p_args->>'id')::uuid FOR UPDATE;
    IF photo.trashed_at IS NOT NULL THEN RAISE EXCEPTION 'Photo deletion is in progress' USING ERRCODE = 'PT409'; END IF;
    IF FOUND THEN
      IF photo.status NOT IN ('approved','hidden') THEN
        RAISE EXCEPTION 'Photo has not been approved' USING ERRCODE = 'PT409';
      END IF;
      IF (p_action = 'hide' AND photo.status = 'approved') OR
         (p_action = 'unhide' AND photo.status = 'hidden') THEN
        UPDATE app_private.rsvp_photos
          SET status = CASE WHEN p_action = 'hide' THEN 'hidden' ELSE 'approved' END
          WHERE id = photo.id RETURNING * INTO photo;
      END IF;
    END IF;

  ELSE
    RAISE EXCEPTION 'Unknown photo operation' USING ERRCODE = 'PT400';
  END CASE;
  RETURN CASE WHEN photo.id IS NULL THEN NULL ELSE app_private.rsvp_photo_json(photo) END;
END
$$;

REVOKE ALL ON app_private.rsvp_photo_settings,app_private.rsvp_photos FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION app_private.rsvp_photo_json(app_private.rsvp_photos),
  app_private.rsvp_photo_filename_part(text,text), app_private.rsvp_photo_providers(jsonb),
  app_private.rsvp_photo_valid_plan(jsonb), app_private.rsvp_photo_valid_storage_state(jsonb),
  app_private.rsvp_photo_stage_allowed(uuid,boolean,boolean,boolean),
  public.rsvp_photo_state(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.rsvp_photo_state(text,jsonb) TO service_role;

CREATE FUNCTION public.rsvp_photo_bucket_usage() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path TO '' AS $$
BEGIN
  IF to_regclass('storage.objects') IS NULL THEN RETURN NULL; END IF;
  RETURN (
    SELECT jsonb_build_object(
      'bytes', coalesce(sum(CASE WHEN o.metadata->>'size' ~ '^[0-9]{1,18}$' THEN (o.metadata->>'size')::bigint END),0),
      'objects', count(*)
    )
    FROM storage.objects AS o
    WHERE o.bucket_id = 'rsvp-photos'
  );
END;
$$;
REVOKE ALL ON FUNCTION public.rsvp_photo_bucket_usage() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.rsvp_photo_bucket_usage() TO service_role;

DO $rsvp_photo_storage$
BEGIN
  IF to_regclass('storage.buckets') IS NOT NULL THEN
    INSERT INTO storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
      VALUES ('rsvp-photos','rsvp-photos',false,8388608,ARRAY['image/jpeg','image/png','image/webp'])
      ON CONFLICT (id) DO NOTHING;
    IF NOT EXISTS (
      SELECT 1 FROM storage.buckets WHERE id = 'rsvp-photos' AND public = false
        AND file_size_limit <= 8388608
        AND allowed_mime_types <@ ARRAY['image/jpeg','image/png','image/webp']
    ) THEN
      RAISE EXCEPTION 'The existing RSVP photo bucket is not private with the expected upload limits';
    END IF;
  END IF;
END
$rsvp_photo_storage$;
-- END RSVP PHOTO EDGE SCHEMA

COMMIT;
