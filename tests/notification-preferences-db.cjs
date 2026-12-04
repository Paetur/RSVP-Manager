// Isolated schema and synthetic identities; never connects to a live database.
const { PGlite } = require("@electric-sql/pglite"),
  fs = require("node:fs"),
  assert = require("node:assert/strict");
(async () => {
  const db = new PGlite(),
    q = (sql, a = []) => db.query(sql, a),
    v = async (sql, a = []) => (await q(sql, a)).rows[0].v;
  try {
    await db.exec(
      "CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role BYPASSRLS;CREATE SCHEMA auth;CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,email_confirmed_at timestamptz,encrypted_password text);CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid,created_at timestamptz DEFAULT now());CREATE TABLE auth.audit_log_entries(id uuid PRIMARY KEY,payload json,created_at timestamptz DEFAULT now());CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;GRANT USAGE ON SCHEMA auth TO authenticated,anon;",
    );
    await db.exec(fs.readFileSync("supabase/install.sql", "utf8"));
    const id = "11111111-1111-4111-8111-111111111111",
      session = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      restricted = "22222222-2222-4222-8222-222222222222",
      restrictedSession = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    await q(
      "INSERT INTO auth.users VALUES($1,'admin@example.invalid',now(),'unused')",
      [id],
    );
    await q("INSERT INTO public.admins(user_id,name) VALUES($1,'Example')", [
      id,
    ]);
    await q("INSERT INTO auth.sessions(id,user_id) VALUES($1,$2)", [
      session,
      id,
    ]);
    await q("INSERT INTO auth.users VALUES($1,'food@example.invalid',now(),'unused')", [restricted]);
    await q("INSERT INTO public.admins(user_id,name,access_permissions) VALUES($1,'Food admin',jsonb_set(app_private.permission_preset('custom'),'{sections,food}','\"view\"'))", [restricted]);
    await q("INSERT INTO auth.sessions(id,user_id) VALUES($1,$2)", [restrictedSession, restricted]);
    const asAdmin = (user = id, sessionId = session) => q(
      "SELECT set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)",
      [user, JSON.stringify({ sub: user, session_id: sessionId })],
    );
    await asAdmin();
    assert.equal(
      await v(
        "SELECT notification_preferences v FROM public.event_settings WHERE id=1",
      ),
      null,
    );
    const prefs = {
      admin: {
        preset: "errors",
        types: ["error"],
        autoDismiss: false,
        showTimestamp: false,
      },
      guest: {
        preset: "custom",
        types: ["warning", "error"],
        autoDismiss: true,
        showTimestamp: true,
      },
    };
    for (const scope of ["admin", "guest"]) {
      for (const autoDismiss of [null, "true", 5]) {
        assert.equal(
          await v("SELECT app_private.valid_notification_preferences($1) v", [
            { ...prefs, [scope]: { ...prefs[scope], autoDismiss } },
          ]),
          false,
        );
      }
      for (const autoDismiss of [true, false]) {
        assert.equal(
          await v("SELECT app_private.valid_notification_preferences($1) v", [
            { ...prefs, [scope]: { ...prefs[scope], autoDismiss } },
          ]),
          true,
        );
      }
    }
    for (const scope of ["admin", "guest"]) {
      for (const showTimestamp of [null, "true", 5])
        assert.equal(
          await v("SELECT app_private.valid_notification_preferences($1) v", [
            { ...prefs, [scope]: { ...prefs[scope], showTimestamp } },
          ]),
          false,
        );
      for (const showTimestamp of [true, false])
        assert.equal(
          await v("SELECT app_private.valid_notification_preferences($1) v", [
            { ...prefs, [scope]: { ...prefs[scope], showTimestamp } },
          ]),
          true,
        );
    }
    assert.equal(
      await v("SELECT app_private.valid_notification_preferences($1) v", [
        {
          admin: { preset: "all", types: [] },
          guest: { preset: "errors", types: ["error"] },
        },
      ]),
      true,
      "Legacy scopes without optional flags remain valid",
    );
    assert.equal(
      await v("SELECT app_private.translation_keys()->>'Show timestamps' v"),
      "interface.messages.status_messages_show_timestamp",
    );
    assert.equal(
      await v("SELECT app_private.valid_notification_preferences($1) v", [
        { admin: prefs.admin, guest: { preset: "all", types: [] } },
      ]),
      true,
    );
    assert.equal(
      await v(
        "SELECT app_private.translation_keys()->>'Hide messages after 5 seconds' v",
      ),
      "interface.messages.status_messages_auto_dismiss",
    );
    assert.equal(
      await v(
        "SELECT app_private.translation_keys()?'Hide guest messages after 5 seconds' v",
      ),
      false,
    );
    const fallback = {
      admin: { preset: "all", types: [] },
      guest: { preset: "errors", types: ["error"] },
    };
    await q(
      "UPDATE public.event_settings SET notification_preferences=$1 WHERE id=1",
      [fallback],
    );
    await db.exec("SET ROLE authenticated");
    const save = (values, expected, mode = "wide") =>
      q("SELECT public.admin_save_guest_interface($1,$2,$3)", [
        mode,
        { notification_preferences: values },
        { notification_preferences: expected },
      ]);
    const load = () => v("SELECT public.admin_load_data() v");
    const marker = () => v("SELECT public.admin_change_marker() v");
    await asAdmin(restricted, restrictedSession);
    const beforeScopedSave = await load();
    assert.deepEqual(beforeScopedSave.settings.notification_preferences, { admin: fallback.admin });
    assert.equal(Object.hasOwn(beforeScopedSave.settings, "guest_interface_modes"), false);
    await asAdmin();
    await save(prefs, fallback);
    assert.deepEqual(
      (await v("SELECT public.admin_load_data() v")).settings
        .guest_interface_modes.wide.notification_preferences,
      prefs,
    );
    await asAdmin(restricted, restrictedSession);
    const afterScopedSave = await load();
    assert.deepEqual(afterScopedSave.settings.guest_interface_modes, {
      wide: { notification_preferences: { admin: prefs.admin } },
    });
    assert.notEqual(afterScopedSave.change_marker, beforeScopedSave.change_marker, "Admin changes reach signed-in administrators without Settings access");
    await asAdmin();
    const guestOnly = { ...prefs, guest: { ...prefs.guest, showTimestamp: false } };
    await save(guestOnly, prefs);
    await asAdmin(restricted, restrictedSession);
    assert.equal(await marker(), afterScopedSave.change_marker, "Guest-only changes do not change the shared marker");
    await asAdmin();
    await save(prefs, guestOnly);
    const phonePrefs = { ...prefs, admin: { ...prefs.admin, showTimestamp: true } };
    await save(phonePrefs, fallback, "phone");
    await asAdmin(restricted, restrictedSession);
    assert.deepEqual((await load()).settings.guest_interface_modes, {
      phone: { notification_preferences: { admin: phonePrefs.admin } },
      wide: { notification_preferences: { admin: prefs.admin } },
    });
    await asAdmin();
    await assert.rejects(() => save(prefs, fallback), /changed/);
    for (const bad of [
      { ...prefs, extra: true },
      { ...prefs, guest: { preset: "unknown", types: [] } },
      { ...prefs, guest: { preset: "custom", types: ["error", "error"] } },
      { ...prefs, guest: { preset: "custom", types: ["bad"] } },
      { ...prefs, guest: { preset: "custom", types: null } },
      { ...prefs, guest: { preset: "custom", types: [], extra: true } },
      {},
    ])
      await assert.rejects(() => save(bad, prefs), /Invalid/);
    await assert.rejects(
      () =>
        q(
          "UPDATE public.event_settings SET notification_preferences=null WHERE id=1",
        ),
      /editor|permission denied/,
    );
    const preview = await v("SELECT public.admin_guest_preview(null,true) v");
    assert.deepEqual(preview.eventData.event.guest_interface_modes.wide.notification_preferences, {
      guest: prefs.guest,
    });
    assert.equal(
      (await v("SELECT public.admin_load_data() v")).settings.is_published,
      false,
    );
    await db.exec("RESET ROLE");
    const payload = await v("SELECT app_private.backup_payload() v");
    assert.equal(payload.schema_version, "20261114034908");
    assert.deepEqual(
      payload.tables["public.event_settings"][0].guest_interface_modes.wide.notification_preferences,
      prefs,
    );
    assert.deepEqual(payload.tables["public.event_settings"][0].notification_preferences, fallback);
    const envelope = { format: "rsvp-application-backup", version: 3, payload };
    envelope.checksum = await v(
      "SELECT encode(sha256(convert_to($1::jsonb::text,'UTF8')),'hex') v",
      [payload],
    );
    await q("SELECT app_private.validate_backup($1)", [envelope]);
    await q(
      "UPDATE public.admins SET access_permissions=jsonb_set(jsonb_set(app_private.permission_preset('view'),'{preset}',to_jsonb('custom'::text)),'{sections,settings}',to_jsonb('none'::text)) WHERE user_id=$1",
      [id],
    );
    await db.exec("SET ROLE authenticated");
    const inviteAdminSettings = (await load()).settings;
    assert.deepEqual(inviteAdminSettings.notification_preferences, { admin: fallback.admin });
    assert.deepEqual(inviteAdminSettings.guest_interface_modes, {
      phone: { notification_preferences: { admin: phonePrefs.admin } },
      wide: { notification_preferences: { admin: prefs.admin } },
    });
    await assert.rejects(() => save(null, prefs), /permissions/);
    await db.exec(
      "RESET ROLE;SELECT set_config('request.jwt.claim.sub','',false);SET ROLE anon",
    );
    await assert.rejects(() => save(prefs, fallback), /permission denied/);
    assert.equal(await v("SELECT public.get_public_event_v2() v"), null);
    await assert.rejects(
      () => q("SELECT notification_preferences FROM public.event_settings"),
      /permission denied/,
    );
    console.log(
      "PASS notification preferences SQL: validation, Settings/edit permission, stale-save and direct-write guards, private guest-only/admin-only projections, backup contract and unpublished/anonymous boundaries.",
    );
  } finally {
    await db.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
