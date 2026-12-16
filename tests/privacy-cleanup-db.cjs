// Disposable PostgreSQL only. Test both ways activity history can be omitted.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { createDatabase, signIn } = require("./helpers/alpha-database.cjs");
const { createShortcutFixture } = require("./helpers/shortcut-fixture.cjs");
const { saveTemplate } = require("./helpers/named-template.cjs");

const queue = "public.invitation_send_queue";
const audit = "public.invitation_delivery_audit";
const snapshots = "app_private.invitation_snapshots";
const privateImage = {
  name: "deleted-only.jpg",
  image: "data:image/jpeg;base64," + fs.readFileSync("tests/fixtures/customization.jpg").toString("base64"),
  crop: { x: 0, y: 0, width: 3, height: 2, sourceWidth: 3, sourceHeight: 2 },
};

async function select(db, expression, args = []) {
  return (await db.query("SELECT " + expression + " AS value", args)).rows[0].value;
}

function assertClean(row) {
  assert.equal(row.status, "cancelled");
  assert.ok(row.draft_deleted_at);
  assert.equal(row.cancelled_at, null);
  assert.equal(row.message_body, "");
  assert.deepEqual(row.recipient_snapshot, {});
  for (const field of ["message_subject", "contact_id", "invitation_code_snapshot", "message_image", "template_snapshot_ref"])
    assert.equal(row[field], null, field);
}

function assertPrivateTextGone(backup) {
  const file = JSON.stringify(backup);
  for (const marker of ["DELETE-PRIVATE", "LEGACY-PRIVATE", privateImage.name, privateImage.image])
    assert.ok(!file.includes(marker), "private draft content retained");
}

async function checkDeliveries(db, ids, image) {
  for (const compact of [true, false]) {
    const loaded = await select(db, "public.admin_load_data($1)", [compact]);
    const byId = new Map(loaded.queue.map(row => [row.id, row]));
    assert.ok(!byId.has(ids.deleted));
    assert.equal(byId.get(ids.draft).status, "draft");
    assert.equal(byId.get(ids.cancelled).status, "cancelled");
    assert.equal(byId.get(ids.failed).status, "failed");
    assert.equal(byId.get(ids.handoff).status, "draft");
    assert.equal(byId.get(ids.sent).status, "sent");
    assert.equal(loaded.deliveries.length, 1);
    assert.equal(loaded.deliveries[0].queue_id, ids.sent);
    if (!compact) assert.deepEqual(loaded.deliveries[0].message_snapshot.message_image, image);
  }
  for (const id of [ids.handoff, ids.shortcut]) {
    await assert.rejects(db.query("SELECT public.admin_delete_delivery_draft($1,2)", [id]), /unsent|handed|shortcut/i);
  }
  assert.equal(await select(db, "(SELECT count(*)::int FROM public.invitation_shortcut_attempts WHERE queue_id=$1)", [ids.shortcut]), 1);
}

async function checkPermissions(db, state) {
  const denied = async () => {
    await assert.rejects(db.query("SELECT public.admin_preview_privacy_cleanup()"), /permission|administrator|session/i);
    await assert.rejects(db.query("SELECT public.admin_apply_privacy_cleanup($1)", [state]), /permission|administrator|session/i);
  };
  const claims = await select(db, "current_setting('request.jwt.claims')");
  await select(db, "set_config('request.jwt.claims','{}',false)");
  await denied();
  await select(db, "set_config('request.jwt.claims',$1,false)", [claims]);
  for (const role of ["anon", "service_role"]) {
    await db.exec("SET ROLE " + role);
    await denied();
  }
  await db.exec("RESET ROLE; UPDATE public.admins SET access_permissions=app_private.permission_preset('view'); SET ROLE authenticated");
  await denied();
  await db.exec("RESET ROLE; UPDATE public.admins SET access_permissions=app_private.permission_preset('full'); SET ROLE authenticated");
}

// Reproduce pre-upgrade rows after the additive marker backfill, including an
// otherwise indistinguishable cancellation without evidence of a deletion.
async function testHistoricalCleanup(db, add, image) {
  const preview = () => select(db, "public.admin_preview_privacy_cleanup()");
  const apply = state => select(db, "public.admin_apply_privacy_cleanup($1)", [state]);
  const read = id => select(db, "(SELECT to_jsonb(q) FROM public.invitation_send_queue q WHERE id=$1)", [id]);
  const retire = async id => {
    await db.exec("RESET ROLE");
    const before = await read(id);
    await db.query("UPDATE public.invitation_send_queue SET status='cancelled',draft_deleted_at=now(),revision=revision+1 WHERE id=$1", [id]);
    await db.query("INSERT INTO public.invitation_delivery_audit(queue_id,actor_user_id,action,previous_value,new_value) VALUES($1,auth.uid(),'draft_deleted',$2,$3)",
      [id, before, await read(id)]);
    await db.exec("SET ROLE authenticated");
  };
  const shared = await add("LEGACY-PRIVATE shared", "draft", { message_image: image });
  await retire(shared);
  const first = await preview();
  assert.equal(first.deleted_drafts, 1);
  assert.ok(first.shared_pictures > 0);
  assert.equal(first.orphan_pictures, 0);

  await saveTemplate(db, { channel: "manual", image: privateImage, body: "Fixture {invitation_link}" });
  const template = (await select(db, "public.admin_load_data()")).invitationTemplates[0];
  const legacy = await add("LEGACY-PRIVATE exclusive", "draft", {
    source_template_id: template.id, source_template_revision: template.revision, message_image: privateImage,
  });
  await db.query("SELECT public.admin_delete_invitation_template($1,$2)", [template.id, template]);
  await retire(legacy);
  const ambiguous = await add("Keep ambiguous cancellation", "draft");
  await db.exec("RESET ROLE");
  await db.query("UPDATE public.invitation_send_queue SET status='cancelled' WHERE id=$1", [ambiguous]);
  const unchanged = await read(ambiguous);
  const legacyBefore = await read(legacy);
  await db.exec("SET ROLE authenticated");

  assert.equal(await read(legacy), null, "a direct query does not reveal an old deleted message");
  assert.equal(await read(ambiguous), null, "unverified cancellations await review");
  assert.equal(await select(db, "(SELECT count(*)::int FROM public.invitation_delivery_audit WHERE queue_id=$1)", [legacy]), 0,
    "old draft audit snapshots must not bypass the queue read policy");
  await assert.rejects(apply(first.state), /changed|preview|review/i);
  await assert.rejects(apply(null), /changed|preview|review/i);
  const beforeCleanup = await select(db, "public.admin_export_backup()");
  const report = await preview();
  assert.equal(report.deleted_drafts, 2);
  assert.ok(report.historical_copies >= 2);
  assert.equal(report.orphan_pictures, 1);
  assert.equal(report.orphan_templates, 1);
  assert.equal(report.manual_review, 1);
  assert.ok(report.estimated_bytes > 0);
  assert.ok(report.state);
  assert.ok(Object.entries(report).every(([key, value]) => key === "state" || Number.isSafeInteger(value)),
    "privacy preview should disclose counts and an opaque state only");
  assertPrivateTextGone(report);
  await checkPermissions(db, report.state);
  // Deleting a new draft must not apply the pending historical cleanup.
  const fresh = await add("DELETE-PRIVATE new", "draft", { message_image: privateImage });
  await db.query("SELECT public.admin_delete_delivery_draft($1,1)", [fresh]);
  assert.deepEqual(await preview(), report, "deleting an unrelated draft must leave the old cleanup plan intact");
  await db.exec("RESET ROLE");
  assertClean(await read(fresh));
  assert.deepEqual(await read(legacy), legacyBefore, "preview and denied requests changed the row");
  await db.exec("SET ROLE authenticated");
  const result = await apply((await preview()).state);
  assert.equal(result.deleted_drafts, 0);
  assert.equal(result.historical_copies, 0);
  assert.equal(result.manual_review, 1);
  await assert.rejects(apply(report.state), /changed|preview|review/i);
  await checkUnsafeReplacement(db, beforeCleanup);
  await db.exec("RESET ROLE");
  assertClean(await read(shared));
  assertClean(await read(legacy));
  assert.deepEqual(await read(ambiguous), unchanged);
  assert.equal(await select(db, "(SELECT count(*)::int FROM app_private.invitation_snapshots WHERE id=ANY($1))",
    [[legacyBefore.message_image.picture_ref, legacyBefore.template_snapshot_ref]]), 0);
  await assert.rejects(db.query("UPDATE public.invitation_delivery_audit SET reason='rewritten' WHERE queue_id=$1", [legacy]), /immutable/i);
  await assert.rejects(db.query("DELETE FROM app_private.invitation_snapshots WHERE kind='picture'"), /immutable/i);
  await db.exec("SET ROLE authenticated");
}

async function checkUnsafeReplacement(db, file) {
  const review = await select(db, "public.admin_preview_event_replacement($1)", [file]);
  assert.equal(review.can_restore, false);
  assert.match(review.reason, /deleted draft|delivery history/i);
}

async function prepareFiles() {
  const { db, createBatch, image, households, deliveries } = await createShortcutFixture({ count: 1 });
  try {
    const household = households[0], ids = { shortcut: deliveries[0].queue_id };
    const add = (body, status, options = {}) => select(db, "public.admin_save_delivery(NULL,$1,$2,NULL)",
      [household, { channel: "manual", status, message_body: body, ...options }]);
    const change = (id, values) => select(db, "public.admin_save_delivery($1,$2,$3,1)", [id, household, values]);
    const toDraft = id => change(id, { only_if_ready: true, status: "draft" });
    await createBatch();
    await toDraft(ids.shortcut);
    const contact = await select(db, "(SELECT id FROM public.household_contacts WHERE household_id=$1)", [household]);
    assert.ok(contact);
    ids.deleted = await add("DELETE-PRIVATE body", "ready", {
      message_subject: "DELETE-PRIVATE subject", message_image: privateImage, contact_id: contact,
    });
    await toDraft(ids.deleted);
    const beforeDeletion = await select(db, "public.admin_export_backup()");
    await db.query("SELECT public.admin_delete_delivery_draft($1,2)", [ids.deleted]);
    const checkPictureRemoved = async () => {
      await db.exec("RESET ROLE");
      assert.equal(await select(db, "(SELECT count(*)::int FROM app_private.invitation_snapshots WHERE content=to_jsonb($1::text))",
        [privateImage.image]), 0, "an exclusive picture from an earlier draft revision must not survive deletion");
      await db.exec("SET ROLE authenticated");
    };
    await checkPictureRemoved();
    const edited = await add("DELETE-PRIVATE first revision", "draft", { message_image: privateImage });
    await change(edited, { channel: "manual", status: "draft", message_body: "DELETE-PRIVATE revision two", message_image: image });
    await db.query("SELECT public.admin_delete_delivery_draft($1,2)", [edited]);
    await checkPictureRemoved();
    for (const status of ["cancelled", "failed"]) {
      ids[status] = await add("Preserve " + status, "ready");
      await change(ids[status], { status, reason: "Optional reason", channel: "manual", message_body: "Unused" });
    }
    ids.handoff = await add("Handed off", "ready");
    const beforeHandoff = await select(db, "public.admin_export_backup()");
    await db.query("SELECT public.admin_record_share_handoff($1,1,gen_random_uuid())", [ids.handoff]);
    await toDraft(ids.handoff);
    ids.sent = await add("Confirmed", "ready", { message_image: image });
    await db.query("SELECT public.admin_record_delivery_sent($1,1,NULL)", [ids.sent]);
    ids.draft = await add("Normal draft", "draft");
    const auditValue = await select(db, "(SELECT new_value FROM public.invitation_delivery_audit WHERE queue_id=$1)", [ids.draft]);
    assert.deepEqual(auditValue, { status: "draft", revision: 1 });
    await db.exec("UPDATE public.event_settings SET is_published=false WHERE id=1");
    await checkDeliveries(db, ids, image);
    await checkUnsafeReplacement(db, beforeDeletion);
    await checkUnsafeReplacement(db, beforeHandoff);
    assertPrivateTextGone(await select(db, "public.admin_export_backup()"));
    await testHistoricalCleanup(db, add, image);
    await checkDeliveries(db, ids, image);

    const files = {};
    for (const logs of [true, false]) {
      const file = files[logs] = await select(db, "public.admin_export_backup(p_include_logs=>$1)", [logs]);
      const tables = file.payload.tables;
      assertPrivateTextGone(file);
      const row = id => tables[queue].find(item => item.id === id);
      assertClean(row(ids.deleted));
      assert.ok(row(ids.cancelled).cancelled_at && row(ids.failed).failed_at && row(ids.handoff).share_handoff_at);
      assert.equal(tables[audit].length > 0, logs);
      assert.equal(JSON.stringify(tables[audit]).includes("Optional reason"), logs);
      assert.ok(tables[snapshots].some(item => item.content === image.image));
    }
    const partial = await select(db, "public.admin_export_backup('template',ARRAY['households','drafts'],false)");
    assert.deepEqual(partial.payload.tables[queue].map(item => item.id), [ids.draft]);
    assertPrivateTextGone(partial);

    const review = await select(db, "public.admin_preview_event_replacement($1)", [files.false]);
    assert.ok(review.can_restore, review.reason);
    const safe = await select(db, "public.admin_prepare_event_replacement($1,$2)", [files.false, review.destination_state]);
    assertPrivateTextGone(safe.safety_backup);
    await db.query("SELECT public.admin_replace_event_data($1,$2,$3)", [files.false, "REPLACE " + review.event_name, safe.token]);
    await checkDeliveries(db, ids, image);
    return { files, ids, image, partial };
  } finally { await db.close(); }
}

(async () => {
  const { files, ids, image, partial } = await prepareFiles();
  for (const [file, logs] of [[files.true, true], [files.true, false], [files.false, false], [partial, false]]) {
    const db = await createDatabase();
    try {
      await signIn(db);
      const name = file.payload.tables["public.event_settings"][0].event_name;
      if (file !== partial) {
        const plan = await select(db, "public.admin_preview_backup($1,'template',ARRAY['households','drafts'],false)", [file]);
        assert.ok(plan.can_restore, plan.reason);
        assert.equal(plan.counts[queue], 1, "only the ordinary draft can be restored into planning");
      }
      await db.query("SELECT public.admin_restore_backup($1,$2,NULL,NULL,$3)", [file, "RESTORE " + name, logs]);
      if (file === partial) {
        assert.deepEqual((await select(db, "public.admin_load_data()")).queue.map(row => row.id), [ids.draft]);
        continue;
      }
      await checkDeliveries(db, ids, image);
      const recovered = await select(db, "public.admin_export_backup()");
      assertPrivateTextGone(recovered);
      assert.equal(recovered.payload.tables[audit].length > 0, logs);
      assert.equal((await select(db, "public.admin_preview_privacy_cleanup()")).manual_review, 1);
      if (!file.payload.selection.include_logs) {
        // Import the event over this populated destination with a different installation identity.
        const review = await select(db, "public.admin_preview_wipe($1)", [file]);
        assert.ok(review.can_restore, review.reason);
        const safe = await select(db, "public.admin_prepare_wipe($1,$2)", [file, review.destination_state]);
        assertPrivateTextGone(safe.safety_backup);
        await db.query("SELECT public.admin_wipe_restore($1,$2,$3)", [file, "WIPE " + name, safe.token]);
        await checkDeliveries(db, ids, image);
      }
    } finally { await db.close(); }
  }
  console.log("PASS deleted drafts, counts-only cleanup, shared pictures, permissions, handoffs, Sent, Shortcuts and Full/Partial restores");
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
