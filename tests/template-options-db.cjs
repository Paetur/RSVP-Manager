// Current template options and guarded draft retirement on a disposable database.
const assert = require("node:assert/strict");
const { createDatabase, signIn, withRecordRevision } = require("./helpers/alpha-database.cjs");
(async () => {
  const db = await createDatabase();
  const value = async (sql, args = []) => (await db.query(sql, args)).rows[0].v;
  try {
    await signIn(db);
    const content = { subject: "Retained {event_name}", body: "Full {household_name} · {rsvp_deadline:+4} · {invitation_link}", short_body: "Short {invitation_link}", options: ["shortMessage"] };
    const values = { name: "Short invitation", channels: ["sms", "whatsapp"], versions: { en: content } };
    const id = await value("SELECT public.admin_save_invitation_template(NULL,$1) v", [values]);
    const load = () => value("SELECT public.admin_load_data() v");
    const named = (await load()).invitationTemplates.find(t => t.id === id);
    assert.deepEqual(named.versions.en.options, ["shortMessage"]);
    assert.equal(named.versions.en.body, content.body, "disabled full message is retained");
    assert.equal(named.versions.en.short_body, content.short_body);
    for (const invalid of [{ options: [] }, { options: ["unsupported"] }, { options: ["shortMessage"], short_body: "No link" }, { short_body: "Line\n{invitation_link}" }]) {
      await assert.rejects(db.query("SELECT public.admin_save_invitation_template($1,$2,$3)", [id, { ...values, versions: { en: { ...content, ...invalid } } }, named]), /option|short message/);
    }
    for (const token of ["{not_supported}", "{invite-deadline}", "{invite-deadline:+4}"]) {
      await assert.rejects(db.query("SELECT public.admin_save_invitation_template($1,$2,$3)", [id, { ...values, versions: { en: { ...content, body: token + " {invitation_link}" } } }, named]), /valid invitation link/);
      await assert.rejects(db.query("SELECT public.admin_save_invitation_template($1,$2,$3)", [id, { ...values, versions: { en: { ...content, short_body: token + " {invitation_link}" } } }, named]), /short message/);
    }
    assert.deepEqual((await load()).invitationTemplates.find(t => t.id === id), named, "rejected placeholder changes preserve the saved template exactly");
    const household = await value("SELECT public.admin_save_household(NULL,$1) v", [{ household_name: "Synthetic", planning_group_id: "general", language: "en" }]);
    await db.query("SELECT public.admin_create_guest($1,$2)", [household, { first_name: "Example" }]);
    const draft = await value("SELECT public.admin_save_delivery(NULL,$1,$2,NULL) v", [household, { channel: "manual", status: "draft", message_body: "Snapshot {invitation_link}" }]);
    const removable = await value("SELECT public.admin_save_invitation_template(NULL,$1) v", [{ ...values, name: "Removable template" }]);
    const expected = (await load()).invitationTemplates.find(t => t.id === removable);
    await assert.rejects(db.query("SELECT public.admin_delete_invitation_template($1,$2)", [removable, { ...expected, name: "Stale name" }]), /changed/);
    const beforeDelete = await value("SELECT public.admin_export_backup() v");
    await db.query("SELECT public.admin_delete_invitation_template($1,$2)", [removable, expected]);
    assert.equal((await load()).invitationTemplates.some(t => t.id === removable), false, "deleted template disappears");
    assert.equal(await value("SELECT count(*)::int v FROM public.message_templates WHERE template_key=$1", ["invitation:" + removable]), 0, "all template content rows are removed");
    const afterDelete = await value("SELECT public.admin_export_backup() v");
    for (const table of ["public.invitation_send_queue", "public.invitation_deliveries", "public.invitation_delivery_audit"])
      assert.deepEqual(afterDelete.payload.tables[table], beforeDelete.payload.tables[table], "template deletion retains delivery snapshots and audit: " + table);
    await assert.rejects(db.query("SELECT public.admin_delete_invitation_template($1,$2)", [removable, expected]), /changed/);
    await assert.rejects(db.query("SELECT public.admin_delete_delivery_draft($1,99)", [draft]), /changed/);
    await db.query("SELECT public.admin_delete_delivery_draft($1,1)", [draft]);
    assert.equal((await load()).queue.some(q => q.id === draft), false, "deleted draft disappears from active delivery lists");
    await assert.rejects(db.query("SELECT public.admin_delete_delivery_draft($1,2)", [draft]), /unsent drafts/);
    const backup = await value("SELECT public.admin_export_backup() v");
    assert.equal(backup.payload.tables["public.message_templates"][0].short_body, content.short_body);
    const queue = backup.payload.tables["public.invitation_send_queue"];
    assert.equal(queue.length, 1, "backup retains the deletion marker");
    assert.ok(queue[0].draft_deleted_at);
    assert.equal(queue[0].message_body, "");
    assert.equal(backup.payload.tables["public.invitation_delivery_audit"].filter(row => row.queue_id === draft).length, 2, "creation and deletion history survive");
    assert.ok(!JSON.stringify(backup).includes("Snapshot {invitation_link}"), "neither history nor the queue retains the draft text");
    const loadTemplate = async id => (await load()).invitationTemplates.find(template => template.id === id);
    const createTemplate = attrs => value("SELECT public.admin_save_invitation_template(NULL,$1) v", [{ ...values, ...attrs }]);
    const messageTemplateValues = {
      name: "Tagged Messages template", channels: ["messages"], language_tags: ["en", "fo"],
      versions: { en: content, fo: content },
    };
    const messageTemplateId = await createTemplate(messageTemplateValues);
    const messages = await loadTemplate(messageTemplateId);
    assert.deepEqual(named.language_tags, [], "pre-tagging template content language does not imply a tag");
    assert.deepEqual(messages.language_tags, ["en", "fo"]);
    for (const tags of ["en", [null], ["xx"], ["en", "en"]]) {
      await assert.rejects(createTemplate({ ...messageTemplateValues, name: "Invalid tagged template", language_tags: tags }), /language tags/);
    }
    const smsTemplateId = await createTemplate({ name: "Tagged SMS template", channels: ["sms"], language_tags: ["en"] });
    const sms = await loadTemplate(smsTemplateId);
    const createFamily = async (name, language, method) => {
      const id = await value("SELECT public.admin_save_household(NULL,$1) v", [{ household_name: name, planning_group_id: "general", language }]);
      const details = { first_name: "Kim", mobile: "5551234567", preferred_contact_method: "sms" };
      const guest = await value("SELECT public.admin_save_guest_details(NULL,$1,$2) v", [id, details]);
      await db.query("SELECT public.admin_set_household_primary_guest($1,$2)", [id, guest]);
      if (method !== "sms") await db.query("SELECT public.admin_save_guest_details($1,$2,$3)", [guest, id, { ...details, preferred_contact_method: method }]);
      return id;
    };
    const generate = (household, template, channel = "messages", options = {}) => value("SELECT public.admin_save_delivery(NULL,$1,$2,NULL) v", [household, {
      channel, status: "draft", only_if_missing: true, template_id: template.id, template_revision: template.revision, message_body: "Matched {invitation_link}",
      ...options,
    }]);
    const choose = (household, template, channel) => generate(household, template, channel, { template_selected: true });
    const messagesFamily = await createFamily("Messages family", "en", null);
    const germanFamily = await createFamily("German family", "de", null);
    const smsFamily = await createFamily("SMS family", "en", "sms");
    assert.equal(await generate(messagesFamily, sms), null, "SMS and Messages match distinct templates");
    assert.equal(await generate(smsFamily, messages, "sms"), null, "Text-Only cannot use Photo & Text templates");
    assert.equal(await generate(messagesFamily, messages, "sms"), null, "a phone without a preference now uses Photo & Text");
    assert.equal(await generate(messagesFamily, messages, "whatsapp"), null, "a shared template does not opt a household into WhatsApp");
    assert.equal(await generate(germanFamily, messages), null, "no exact language tag means no draft");
    assert.equal(await generate(messagesFamily, messages, "email"), null, "stale household channel cannot create a draft");
    const whatsappFamily = await createFamily("WhatsApp family", "en", "whatsapp");
    const whatsappDraft = await generate(whatsappFamily, messages, "whatsapp");
    assert.ok(whatsappDraft, "generic Photo & Text templates match an explicit WhatsApp route");
    assert.equal(await value("SELECT channel v FROM public.invitation_send_queue WHERE id=$1", [whatsappDraft]), "whatsapp");
    const duplicateId = await createTemplate({ ...messageTemplateValues, name: "Legacy WhatsApp template", channels: ["whatsapp"] });
    const legacy = await loadTemplate(duplicateId);
    const explicitFamily = await createFamily("Photo & Text family", "en", "messages");
    assert.equal(await generate(explicitFamily, legacy), null, "a legacy WhatsApp template and a Photo & Text template conflict");
    const legacyDraft = await choose(explicitFamily, legacy);
    assert.ok(legacyDraft);
    assert.equal(await value("SELECT channel v FROM public.invitation_send_queue WHERE id=$1", [legacyDraft]), "messages");
    const once = { format_override: true };
    assert.equal(await generate(smsFamily, legacy, "messages", once), null, "a one-time override still requires a unique template");
    assert.equal(await generate(germanFamily, legacy, "messages", { ...once, template_selected: true }), null, "an override still checks language");
    assert.equal(await generate(smsFamily, { ...legacy, revision: messages.revision }, "messages",
      { ...once, template_selected: true }), null, "an override still checks revision");
    const oneTimeFamily = await createFamily("One-time choice", "en", "sms");
    assert.ok(await generate(oneTimeFamily, legacy, "messages", { ...once, template_selected: true }));
    assert.equal(await value("SELECT invitation_method v FROM public.households WHERE id=$1", [oneTimeFamily]), null);
    assert.equal(await value("SELECT preferred_contact_method v FROM public.guests WHERE household_id=$1", [oneTimeFamily]), "sms");
    assert.equal(await generate(oneTimeFamily, sms, "sms"), null, "one-time choices retain the duplicate guard");
    for (const invalid of [false, "true", null, 1]) {
      await assert.rejects(generate(smsFamily, messages, "messages", { format_override: invalid }), /valid delivery details/);
    }
    await assert.rejects(generate(smsFamily, messages, "manual", once), /valid delivery details/);
    await assert.rejects(generate(smsFamily, messages, "messages", { ...once, only_if_missing: false }), /valid delivery details/);
    assert.equal(await generate(messagesFamily, messages), null, "a concurrent matching template prevents generation");
    const alternateId = await createTemplate({ ...messageTemplateValues, name: "Third Messages template", channels: ["messages", "whatsapp"] });
    const alternate = await loadTemplate(alternateId);
    const pickerFamily = await createFamily("Picker family", "en", null);
    for (const invalid of [false, "true", null, 1]) {
      await assert.rejects(generate(pickerFamily, alternate, "sms", { template_selected: invalid }), /valid delivery details/);
    }
    await assert.rejects(generate(pickerFamily, alternate, "sms", { template_selected: true, only_if_missing: false }), /valid delivery details/);
    await assert.rejects(generate(pickerFamily, alternate, "sms", {
      template_selected: true, source_template_id: messages.id, source_template_revision: messages.revision,
    }), /valid delivery details/);
    assert.equal(await choose(pickerFamily, sms), null, "an explicit choice still requires the matching service");
    assert.equal(await choose(germanFamily, alternate), null, "an explicit choice still requires the household language");
    assert.equal(await choose(pickerFamily, alternate, "email"), null, "the selected channel must still match");
    assert.equal(await choose(pickerFamily, { ...alternate, revision: messages.revision }), null, "a different template's revision is rejected");
    assert.equal(await generate(pickerFamily, alternate), null, "bulk generation still skips three matches");
    const selectedDraft = await choose(pickerFamily, alternate);
    assert.ok(selectedDraft, "an organizer can choose a template among three matches");
    assert.equal(await choose(pickerFamily, messages), null, "a second choice cannot overwrite or duplicate the draft");
    await db.query("SELECT public.admin_delete_invitation_template($1,$2)", [alternateId, alternate]);
    assert.equal(await choose(messagesFamily, alternate), null, "a deleted template is unavailable");
    const tables = (await value("SELECT public.admin_export_backup() v")).payload.tables;
    const saved = tables["public.invitation_send_queue"].filter(row => row.household_id === pickerFamily);
    assert.deepEqual(saved.map(row => row.id), [selectedDraft]);
    const snapshot = tables["app_private.invitation_snapshots"].find(row => row.id === saved[0].template_snapshot_ref);
    assert.equal(snapshot.content.id, alternate.id, "the saved draft retains the chosen template after deletion");
    assert.equal(snapshot.content.revision, alternate.revision);
    await db.query("SELECT public.admin_delete_invitation_template($1,$2)", [duplicateId, await loadTemplate(duplicateId)]);
    await db.query("SELECT public.admin_save_invitation_template($1,$2,$3)", [messageTemplateId, { ...messageTemplateValues, name: "Updated Messages template" }, messages]);
    assert.equal(await generate(messagesFamily, messages), null, "a concurrent template edit invalidates the old revision");
    assert.equal(await choose(messagesFamily, messages), null, "an explicit choice rejects the stale revision too");
    const updatedMessages = await loadTemplate(messageTemplateId);
    assert.ok(await generate(messagesFamily, updatedMessages), "two versions of one tagged template count as one match");
    assert.equal(await generate(messagesFamily, updatedMessages), null, "a second generation preserves the existing draft");
    const textOnly = await generate(smsFamily, sms, "sms", { message_image: { name: "stale.jpg" } });
    assert.ok(textOnly, "the untagged legacy template does not make the SMS match ambiguous");
    assert.equal(await value("SELECT message_image v FROM public.invitation_send_queue WHERE id=$1", [textOnly]), null,
      "a stale client cannot attach a picture to a Text-Only draft");

    const email = await loadTemplate(await createTemplate({ name: "Email", channels: ["email"], language_tags: ["en"] }));
    const source = await createFamily("Shared primary", "en", "sms");
    const guest = await value("SELECT primary_guest_id v FROM public.households WHERE id=$1", [source]);
    const home = { household_name: "Different format", planning_group_id: "general", language: "en" };
    const shared = await value("SELECT public.admin_save_household_with_food(NULL,$1,NULL,NULL) v",
      [{ ...home, primary_guest_id: guest, invitation_method: "messages" }]);
    await db.query("SELECT public.admin_create_guest($1,$2)", [shared, { first_name: "Example" }]);
    const edit = async fields => value("SELECT public.admin_save_household($1,$2) v",
      [shared, await withRecordRevision(db, "households", shared, { ...home, ...fields })]);
    const method = () => value("SELECT invitation_method v FROM public.households WHERE id=$1", [shared]);
    await edit({});
    assert.equal(await method(), "messages", "unrelated household edits preserve the override");
    await assert.rejects(edit({ invitation_method: "manual" }), /invitation_method/);
    assert.equal(await generate(shared, sms, "sms"), null, "a shared guest's preference cannot replace the household format");
    assert.equal(await generate(shared, email, "email", once), null, "no email address is available for this override");
    await assert.rejects(edit({ invitation_method: "email" }), /Matching contact details required/);
    assert.equal(await method(), "messages", "rejected format changes preserve the current override");
    await edit({ invitation_method: "whatsapp" });
    assert.equal(await method(), "whatsapp", "a compatible change does not require reselecting the primary");
    const changePrimary = async primary_guest_id => value("SELECT public.admin_save_household_with_food($1,$2,NULL,NULL) v",
      [shared, await withRecordRevision(db, "households", shared, { ...home, primary_guest_id })]);
    await changePrimary(null);
    assert.equal(await method(), "whatsapp", "removing a primary preserves the household's preference");
    await edit({ invitation_method: "email" });
    assert.equal(await method(), "email", "a household can save a preference before choosing a recipient");
    assert.equal(await generate(shared, email, "email"), null, "a household preference alone cannot supply a missing recipient");
    await edit({ invitation_method: null });
    assert.equal(await method(), null);
    await changePrimary(guest);
    assert.ok(await generate(shared, updatedMessages, "messages", once), "one-time format changes can use a single matching template");
    assert.equal(await method(), null);
    assert.ok(await generate(source, sms, "sms"), "another household with that guest keeps its own default");

    const contactFamily = await createFamily("Separate contact", "en", "sms");
    const contact = await value("SELECT public.admin_save_contact(NULL,$1,$2) v", [contactFamily, {
      contact_type: "phone", contact_value: "+15550109999", preferred_method: "messages",
    }]);
    await db.query("SELECT public.admin_set_household_primary_contact($1,$2)", [contactFamily, contact]);
    const switchContact = async invitation_method => value("SELECT public.admin_save_household($1,$2) v",
      [contactFamily, await withRecordRevision(db, "households", contactFamily,
        { ...home, household_name: "Separate contact", invitation_method })]);
    await assert.rejects(switchContact("email"), /Matching contact details required/);
    await switchContact("messages");
    assert.equal(await generate(contactFamily, email, "email", once), null, "a phone contact cannot receive an email override");
    const contactDraft = await generate(contactFamily, updatedMessages);
    assert.equal(await value("SELECT contact_id v FROM public.invitation_send_queue WHERE id=$1", [contactDraft]), contact);
    assert.equal(await value("SELECT recipient_snapshot->>'contact_value' v FROM public.invitation_send_queue WHERE id=$1",
      [contactDraft]), "+15550109999");
    assert.equal(await value("SELECT is_published v FROM public.event_settings WHERE id=1"), false, "generating drafts does not publish");
    await assert.rejects(db.query("SELECT app_private.matches_bulk_draft_template(NULL,'sms',NULL,NULL)"), /permission denied/);
    await assert.rejects(db.query("SELECT app_private.matches_draft_template(NULL,'sms',NULL,NULL,true)"), /permission denied/);
    await db.exec("RESET ROLE; UPDATE public.admins SET access_permissions=app_private.permission_preset('view'); SET ROLE authenticated");
    await assert.rejects(choose(messagesFamily, updatedMessages), /permission/);
    await assert.rejects(db.query("SELECT public.admin_delete_delivery_draft($1,2)", [draft]), /permission/);
    await assert.rejects(db.query("SELECT public.admin_delete_invitation_template($1,$2)", [id, named]), /permission/);
    await db.exec("SET ROLE anon");
    await assert.rejects(db.query("SELECT public.admin_delete_delivery_draft($1,2)", [draft]), /permission/);
    await assert.rejects(db.query("SELECT public.admin_delete_invitation_template($1,$2)", [id, named]), /permission/);
    console.log("PASS template options, guarded deletion, service/language matching, explicit choices, snapshot retention, stale revisions and duplicate prevention.");
  } finally { await db.close(); }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
