// Published files and real controllers; account, RPC and backup encoding are synthetic.
// All account, batch and wipe operations use the synthetic SDK.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { createPublicFoodHarness, routeSyntheticSdk } = require("./helpers/public-browser-site.cjs");
const { refreshFixture, reopenDatabaseAfterRecovery, selectDatabaseTab } = require("./helpers/admin-toolbar.cjs");
const { openHouseholdPopup, closeHouseholdPopup } = require("./helpers/household-popups.cjs");
const { server, mock, extra, cleanup } = createPublicFoodHarness("experimental-interface");

const integration = `
fixtures.event_settings[0].apple_shortcuts_enabled=false;
fixtures.event_settings[0].show_database_connection=JSON.parse(sessionStorage.getItem('syntheticDatabaseConnection') ?? 'false');
fixtures.invitation_send_queue.push({id:'99999999-1111-4111-8111-111111111111',household_id:h2,
 revision:1,status:'ready',channel:'whatsapp',invitation_code_snapshot:fixtures.households.find(row=>row.id===h2).invite_code,
 message_body:'Synthetic invitation https://example.invalid/?invite=EFGHJKLM',
 recipient_snapshot:{contact_name:'Synthetic recipient',contact_value:'+12025550101'}});
window.__experimentalWrites=[];window.__authWrites=[];window.__wipeCalls=[];window.__wipePreparationCalls=[];
client.auth.getUser=async()=>({data:{user:sessionStorage.getItem('syntheticWipeSignedOut')?null:{id:h1,email:'test-admin@example.invalid',user_metadata:{
 rsvp_interface_language:'en',rsvp_interface_appearance:'dark',rsvp_interface_time_format:'24',unrelated:'preserved'}}}});
client.auth.signOut=async()=>{sessionStorage.setItem('syntheticWipeSignedOut','true');return {error:null};};
client.auth.updateUser=async values=>{window.__authWrites.push(values);return client.auth.getUser();};
const experimentalRpc=client.rpc;
client.rpc=async(name,args)=>{
 if(name==='admin_load_data'&&window.__failExperimentalReload){window.__failExperimentalReload=false;return {error:{message:'Synthetic reload failure'}};}
 if(name==='admin_save_experimental_settings'){
  window.__experimentalWrites.push(structuredClone(args));
  if(window.__holdExperimental)await new Promise(resolve=>window.__releaseExperimental=resolve);
  if(window.__failExperimental){window.__failExperimental=false;return {error:{message:'Synthetic offline'}};}
  if(window.__malformedExperimental){window.__malformedExperimental=false;return {data:{apple_shortcuts_enabled:true,show_database_connection:'true'}};}
  if(window.__accessPermissions.sections.settings!=='edit')return {error:{message:'Synthetic permission changed'}};
  const settings=fixtures.event_settings[0];
  if(args.p_expected_apple_shortcuts_enabled!==settings.apple_shortcuts_enabled||
     args.p_expected_show_database_connection!==settings.show_database_connection)return {error:{message:'Synthetic stale value'}};
  settings.apple_shortcuts_enabled=args.p_apple_shortcuts_enabled;
  settings.needs_attention_enabled=args.p_needs_attention_enabled;
  settings.show_database_connection=args.p_show_database_connection;
  sessionStorage.setItem('syntheticDatabaseConnection',JSON.stringify(settings.show_database_connection));
  if(window.__failReloadAfterExperimental){window.__failReloadAfterExperimental=false;window.__failExperimentalReload=true;}
  return {data:{apple_shortcuts_enabled:settings.apple_shortcuts_enabled,show_database_connection:settings.show_database_connection,needs_attention_enabled:settings.needs_attention_enabled}};
 }
 if(name==='admin_preview_wipe_all'){
  window.__wipePreparationCalls.push({name,args:structuredClone(args)});
  return {data:{can_wipe:true,keep_current_admin:args.p_keep_current_admin,
  destination_state:'synthetic-destination-state',event_name:'Synthetic celebration',current_counts:{'public.households':3,'public.guests':2,'public.admins':1}}};}
 if(name==='admin_prepare_wipe_all'){
  window.__wipePreparationCalls.push({name,args:structuredClone(args)});
  return {data:{token:'99999999-2222-4222-8222-222222222222',
  keep_current_admin:args.p_keep_current_admin,destination_state:'synthetic-destination-state',
  current_counts:{'public.households':3},expires_at:new Date(Date.now()+300000).toISOString(),
  safety_backup:{format:'synthetic-backup',synthetic:true}}};}
 if(name==='get_setup_status')return {data:{initialized:false,setup_locked:false}};
 if(name==='admin_wipe_all'){
  window.__wipeCalls.push(name);
  if(!window.__testWipeCompletion)throw Error('Unexpected wipe in synthetic integration test');
  const calls=JSON.parse(sessionStorage.getItem('syntheticWipeCompletions')||'[]');
  calls.push(structuredClone(args));
  sessionStorage.setItem('syntheticWipeCompletions',JSON.stringify(calls));
  if(window.__failWipeCompletion)return {error:{message:'Synthetic wipe failed'}};
  const retained=args.p_keep_current_admin;
  return {data:{application_data_cleared:true,current_admin_retained:retained,sign_out_required:!retained,setup_required:!retained}};
 }
 if(name==='admin_create_shortcut_batch'){
  window.__wipeCalls.push(name);throw Error('Unexpected send operation in synthetic integration test');
 }
 return experimentalRpc(name,args);
};
`;

(async () => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let browser;
  const checks = [];
  try {
    browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1160, height: 900 } });
    const page = await context.newPage(), errors = [], requests = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", request => requests.push(request.url()));
    await page.addInitScript(() => localStorage.setItem("rsvp-interface-language", "en"));
    await routeSyntheticSdk(page, mock + "\n" + extra + "\n" + integration);
    await page.goto("http://127.0.0.1:" + server.address().port + "/admin/");
    await page.waitForFunction(() => document.querySelector("#inviteOverviewCounts .invite-stat-row"));
    const card = page.locator('#settingsInterfaceGeneral > [data-settings-card="experimental-shortcuts"]');
    const summary = card.locator("#shortcutExperimentalSummary");
    const helper = card.getByText("Shortcuts synthetic test helper", { exact: true });
    const checkbox = page.locator("#shortcutExperimentalEnabled");
    const showConnection = page.locator("#showDatabaseConnectionTab");
    const save = page.locator("#saveShortcutExperimental");
    const cancel = page.locator("#cancelShortcutExperimental");
    const savedNotice = page.locator('#shortcutExperimentalStatus[data-state="saved"]');
    const writes = () => page.evaluate(() => window.__experimentalWrites);
    const experimentalWrite = (shortcuts, connection, expectedShortcuts, expectedConnection) => ({
      p_apple_shortcuts_enabled: shortcuts,
      p_show_database_connection: connection,
      p_expected_apple_shortcuts_enabled: expectedShortcuts,
      p_expected_show_database_connection: expectedConnection,
      p_needs_attention_enabled: false, p_expected_needs_attention_enabled: false,
    });
    const interfaceTab = async () => {
      if (!await page.locator("#adminApp").evaluate(node => node.classList.contains("showing-settings")))
        await page.locator("#settingsToggle").click();
      await page.locator('[data-settings-tab="checklist"]').click();
      if (await page.locator("#interfaceExperimentalTab").isEnabled()) await page.locator("#interfaceExperimentalTab").click();
    };
    const invitesTab = async () => {
      await page.locator("#mainSectionToggle").click();
      await page.locator('[data-tab="invites"]').click();
    };
    const workspace = page.locator('[data-panel="invites"] > #shortcutWorkspace');
    const refreshed = async () => {
      const prior = await page.evaluate(() => window.__fetchCount);
      await refreshFixture(page);
      await page.waitForFunction(prior => window.__fetchCount > prior && !document.getElementById("refreshButton").disabled, prior);
    };
    await invitesTab();
    assert.equal(await workspace.evaluate(node => node.hidden), true);
    assert.equal(await page.locator("#shortcutBatchHost").isHidden(), true);
    await interfaceTab();
    await page.locator('[data-settings-tab="backups"]').click();
    const initialConnection = page.locator("#databaseTabConnection");
    assert.equal(await initialConnection.isVisible(), true, "Connection stays visible when unavailable");
    assert.equal(await initialConnection.isDisabled(), true, "Connection starts disabled");
    await interfaceTab();
    assert.equal(await page.getByRole("tab", { name: "Experimental", exact: true }).isVisible(), true);
    assert.equal(await helper.isHidden(), true, "standard builds have no synthetic helper link");
    const helperUrl = "https://127.0.0.1:8443/shortcuts-test.html";
    await page.evaluate(url => { window.RSVP_CONFIG.shortcutsTestHelperUrl = url; }, helperUrl);
    await refreshed();
    assert.equal(await helper.isVisible(), true, "synthetic testing is available while real Shortcuts is disabled");
    assert.equal(await helper.getAttribute("href"), helperUrl);
    assert.equal(await helper.getAttribute("rel"), "noopener noreferrer");
    for (const invalid of [
      "https://elsewhere.invalid/shortcuts-test.html",
      "http://127.0.0.1:8443/shortcuts-test.html",
      helperUrl + "?unexpected=1",
    ]) {
      await page.evaluate(url => { window.RSVP_CONFIG.shortcutsTestHelperUrl = url; }, invalid);
      await refreshed();
      assert.equal(await helper.isHidden(), true);
      assert.equal(await helper.getAttribute("href"), null);
    }
    await page.locator("#interfaceTransportTab").click();
    assert.ok(await page.locator("#transportProtocols").isHidden(), "hosts without TLS management keep the status card");
    assert.ok(await page.locator("[data-tls-status]").isVisible());
    assert.ok(await page.locator("[data-tls-retry]").isHidden());
    await page.locator("#interfaceExperimentalTab").click();
    assert.ok(await summary.isHidden());
    assert.ok(await checkbox.isVisible() && await checkbox.isEnabled());
    assert.ok(await showConnection.isVisible() && await showConnection.isEnabled());
    assert.equal(await card.locator("[data-local-edit]").count(), 0);
    assert.equal(await checkbox.isChecked(), false);
    assert.equal(await showConnection.isChecked(), false, "Connection starts unchecked");
    assert.equal(await save.isDisabled(), true);
    await checkbox.check();
    await showConnection.check();
    assert.equal(await save.isEnabled(), true);
    assert.equal((await writes()).length, 0, "checkbox stages the application setting");
    await cancel.click();
    assert.equal(await checkbox.isChecked(), false);
    assert.equal(await showConnection.isChecked(), false);
    assert.ok(await checkbox.isVisible() && await save.isDisabled());
    assert.equal((await writes()).length, 0, "Cancel has no RPC or Auth side effect");
    checks.push("direct editing with opt-ins off by default, local draft and Cancel");

    await checkbox.check();
    await showConnection.check();
    await page.evaluate(() => { window.__failExperimental = true; });
    await save.click();
    await page.locator('#shortcutExperimentalStatus[data-state="error"]').waitFor();
    assert.equal(await checkbox.isChecked(), true, "failed save preserves the proposed checkbox");
    assert.equal(await save.isEnabled(), true);
    assert.equal(await page.evaluate(() => window.__fixtures.event_settings[0].apple_shortcuts_enabled), false);
    assert.equal(await workspace.evaluate(node => node.hidden), true);
    assert.match(await page.locator("#shortcutExperimentalStatus").innerText(), /could not be saved/);
    checks.push("failed application save preserves draft and disabled feature");
    await page.evaluate(() => { window.__malformedExperimental = true; });
    await save.click();
    await page.waitForFunction(() => document.getElementById("shortcutExperimentalStatus").dataset.state === "error" &&
      document.getElementById("shortcutExperimentalForm").getAttribute("aria-busy") === "false");
    assert.equal(await checkbox.isChecked(), true);
    assert.equal(await save.isEnabled(), true);
    assert.equal(await page.evaluate(() => window.__fixtures.event_settings[0].apple_shortcuts_enabled), false);
    assert.equal(await workspace.evaluate(node => node.hidden), true, "malformed acknowledgment cannot enable the feature");
    checks.push("malformed save acknowledgment is rejected");

    // The personal preferences draft stays editable while the separate application setting saves.
    assert.equal(await page.locator("#personalPreferencesForm").isVisible(), false);
    await page.locator("#interfaceDateTimeTab").click();
    await page.locator('[data-preference-choices="time"] [data-preference-choice="12"]').click();
    assert.equal(await page.locator("#timeFormat").inputValue(), "12");
    assert.equal(await page.locator("#savePersonalPreferences").isEnabled(), true);
    await page.locator("#interfaceExperimentalTab").click();
    await page.evaluate(() => { window.__holdExperimental = true; });
    await save.click();
    await page.locator('#shortcutExperimentalStatus[data-state="saving"]').waitFor();
    assert.equal(await checkbox.isDisabled(), true);
    assert.equal(await showConnection.isDisabled(), true);
    assert.equal(await save.isDisabled(), true);
    assert.equal(await cancel.isDisabled(), true);
    await page.evaluate(() => { window.__holdExperimental = false; window.__releaseExperimental(); });
    await savedNotice.waitFor({ state: "attached" });
    assert.ok(await checkbox.isVisible() && await checkbox.isChecked());
    assert.ok(await showConnection.isChecked() && await save.isDisabled());
    assert.ok(await savedNotice.isVisible(), "Save keeps the editor and acknowledgment visible");
    assert.equal(await page.locator("#timeFormat").inputValue(), "12", "global reload preserves another Interface draft");
    assert.equal(await page.locator("#savePersonalPreferences").isEnabled(), true);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark");
    assert.deepEqual(await page.evaluate(() => window.RSVP.timeOptions()), { hourCycle: "h23" });
    assert.deepEqual(await page.evaluate(() => window.__authWrites), [], "experimental save never writes personal Auth metadata");
    assert.deepEqual(await writes(), Array.from({ length: 3 }, () => experimentalWrite(true, true, false, false)));
    await page.locator("#interfaceDateTimeTab").click();
    await page.locator("#cancelPersonalPreferences").click();
    checks.push("independent application save, busy controls, Auth isolation and personal draft preservation");

    await invitesTab();
    assert.equal(await page.locator("#shortcutWorkspace").count(), 1);
    assert.equal(await workspace.isVisible(), true);
    const invitations = page.locator('[data-panel="invites"] > .panel:has(#bulkInvitesHost)');
    const desktop = page.viewportSize();
    for (const viewport of [desktop, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      const [shortcutsBox, invitesBox] = await Promise.all([workspace.boundingBox(), invitations.boundingBox()]);
      assert.ok(shortcutsBox.y + shortcutsBox.height <= invitesBox.y, "Shortcuts has its own box above the Invites list");
      assert.ok(Math.abs(shortcutsBox.x - invitesBox.x) <= 1 && Math.abs(shortcutsBox.width - invitesBox.width) <= 1,
        "Shortcuts and the Invites list have aligned sides");
    }
    await page.setViewportSize(desktop);
    await page.locator('[data-tab="events"]').click();
    assert.equal(await workspace.isVisible(), false);
    await invitesTab();
    await workspace.locator("summary").first().click();
    const selection = page.locator('[data-shortcut-select="99999999-1111-4111-8111-111111111111"]');
    assert.equal(await selection.isDisabled(), true, "opt-in does not bypass publication");
    assert.match(await page.locator("#shortcutBatchHost").innerText(), /publish/i);
    const serviceFilter = page.locator("#inviteChannelFilter");
    await page.locator("#overviewBreakdown > summary").click();
    await serviceFilter.locator('[data-value="email"]').click();
    assert.equal(await selection.isVisible(), true, "filter changes leave the opened Shortcuts workspace intact");
    await serviceFilter.locator('[data-value="email"]').click();
    await page.evaluate(() => {
      window.__fixtures.event_settings[0].is_published = true;
      window.RSVP_CONFIG.supabaseUrl = "http://127.0.0.1:54321";
    });
    await refreshed();
    assert.equal(await selection.isDisabled(), true, "published opt-in still requires HTTPS callback configuration");
    assert.match(await page.locator("#shortcutBatchHost").innerText(), /HTTPS/);
    await page.evaluate(() => { window.RSVP_CONFIG.supabaseUrl = "https://synthetic.invalid"; });
    await refreshed();
    assert.equal(await selection.isEnabled(), true, "all existing send gates are still evaluated");
    await page.locator('[data-tab="invites"]').click();
    const household = page.locator('[data-panel="invites"] [data-invite-household="22222222-2222-4222-8222-222222222222"]');
    const popup = await openHouseholdPopup(page, household, "invitation");
    const current = popup.locator('[data-invite-delivery-submenu="current"]');
    if (!await current.evaluate(node => node.open)) await current.locator(":scope > summary").click();
    const delivery = current.locator('[data-delivery-id="99999999-1111-4111-8111-111111111111"]');
    assert.equal(await delivery.getByRole("button", { name: "Share invitation", exact: true }).count(), 0);
    assert.equal(await delivery.getByRole("link", { name: "Open WhatsApp", exact: true }).count(), 0);
    await popup.getByRole("button", { name: "Change to Draft", exact: true }).waitFor({ state: "visible" });
    await closeHouseholdPopup(popup);
    await page.locator('[data-tab="events"]').click();
    await invitesTab();
    assert.equal(await selection.isVisible(), true, "switching tabs preserves the opened workspace");
    assert.equal(await selection.isEnabled(), true);
    await page.evaluate(async () => {
      window.__accessPermissions.sendInvites = false;
      await window.RSVP_ADMIN_ACCESS.refresh();
    });
    await refreshed();
    assert.equal(await selection.isDisabled(), true, "experimental opt-in does not grant sending permission");
    await page.evaluate(async () => {
      window.__accessPermissions.sendInvites = true;
      window.__accessPermissions.preset = "custom";
      window.__accessPermissions.sections.settings = "view";
      await window.RSVP_ADMIN_ACCESS.refresh();
    });
    await refreshed();
    await interfaceTab();
    assert.ok(await checkbox.isHidden() && await save.isHidden(), "settings viewers cannot edit the global setting");
    assert.ok(await summary.isVisible());
    assert.match(await summary.innerText(), /Enabled/);
    const priorWrites = (await writes()).length;
    await checkbox.evaluate(node => { node.checked = false; node.dispatchEvent(new Event("change", { bubbles: true })); });
    await showConnection.evaluate(node => { node.checked = false; node.dispatchEvent(new Event("change", { bubbles: true })); });
    await page.locator("#shortcutExperimentalForm").evaluate(node => node.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    assert.equal((await writes()).length, priorWrites, "direct DOM dispatch cannot bypass permission");
    assert.equal(await checkbox.isChecked(), true);
    assert.equal(await showConnection.isChecked(), true);
    await page.evaluate(async () => {
      window.__accessPermissions.preset = "full";
      window.__accessPermissions.sections.settings = "edit";
      window.__fixtures.event_settings[0].is_published = false;
      await window.RSVP_ADMIN_ACCESS.refresh();
    });
    await refreshed();
    await checkbox.uncheck();
    await page.evaluate(() => { window.__failReloadAfterExperimental = true; });
    await save.click();
    await savedNotice.waitFor({ state: "attached" });
    assert.equal(await workspace.evaluate(node => node.hidden), true);
    assert.equal(await page.locator("#shortcutBatchHost").innerText(), "");
    assert.deepEqual(await page.evaluate(() => window.__authWrites), []);
    checks.push("Invites workspace, separate current invitation, publication, HTTPS, send and settings permission gates");
    assert.match(await page.locator("#adminMessage").innerText(), /Synthetic reload failure/,
      "known successful write keeps its acknowledgment while a failed refresh remains visible");
    assert.equal(await page.evaluate(() => window.__fixtures.event_settings[0].apple_shortcuts_enabled), false);
    checks.push("acknowledged save survives a failed refresh without reverting the persisted value");

    await checkbox.check();
    await page.locator("#interfaceExperimentalTab").click();
    await page.evaluate(() => { window.__holdExperimental = true; });
    await save.click();
    await page.locator('#shortcutExperimentalStatus[data-state="saving"]').waitFor();
    await page.evaluate(async () => {
      window.__accessPermissions.preset = "custom";
      window.__accessPermissions.sections.settings = "view";
      await window.RSVP_ADMIN_ACCESS.refresh();
    });
    await refreshed();
    await page.evaluate(() => { window.__holdExperimental = false; window.__releaseExperimental(); });
    await page.waitForFunction(() => document.getElementById("shortcutExperimentalForm").getAttribute("aria-busy") === "false");
    assert.equal(await checkbox.isChecked(), false, "permission loss discards the staged opt-in");
    assert.equal(await workspace.evaluate(node => node.hidden), true);
    await page.evaluate(async () => {
      window.__accessPermissions.preset = "full";
      window.__accessPermissions.sections.settings = "edit";
      await window.RSVP_ADMIN_ACCESS.refresh();
    });
    await refreshed();
    assert.equal(await checkbox.isEnabled(), true, "restored permissions do not leave the card stuck busy");
    assert.equal(await cancel.isEnabled(), true);
    assert.equal(await save.isDisabled(), true);
    await cancel.click();
    checks.push("permission loss during save clears busy state and stale draft without enabling the feature");

    const databaseMenu = page.locator('[data-settings-tab="backups"]');
    const connectionTab = page.locator("#databaseTabConnection");
    const connectionPanel = page.locator("#databaseConnectionPanel");
    const backupTab = page.locator("#databaseTabBackup");
    await databaseMenu.click();
    assert.match(await databaseMenu.innerText(), /Database/);
    assert.equal(await connectionTab.isVisible(), true);
    await selectDatabaseTab(page, "connection");
    assert.equal(await connectionPanel.isVisible(), true);
    await interfaceTab();
    await showConnection.uncheck();
    await save.click();
    await savedNotice.waitFor({ state: "attached" });
    assert.deepEqual((await writes()).at(-1), experimentalWrite(false, false, false, true));
    await databaseMenu.click();
    assert.equal(await connectionTab.isVisible(), true);
    assert.equal(await connectionTab.isDisabled(), true);
    await connectionTab.dispatchEvent("click");
    assert.equal(await connectionPanel.isHidden(), true);
    assert.equal(await backupTab.getAttribute("aria-selected"), "true", "disabling the selected Connection tab falls back to Backup");
    await page.reload();
    await page.waitForFunction(() => document.querySelector("#inviteOverviewCounts .invite-stat-row"));
    await interfaceTab();
    assert.equal(await showConnection.isChecked(), false, "a fresh load uses the saved navigation setting");
    await showConnection.check();
    await save.click();
    await savedNotice.waitFor({ state: "attached" });
    assert.deepEqual((await writes()).at(-1), experimentalWrite(false, true, false, false));
    await databaseMenu.click();
    assert.equal(await connectionTab.isVisible(), true);
    assert.equal(await backupTab.getAttribute("aria-selected"), "true", "showing Connection does not open it automatically");
    await interfaceTab();
    const attention = page.locator("#needsAttentionEnabled");
    assert.equal(await attention.isChecked(), false);
    for (const on of [true, false]) {
      await attention.setChecked(on);
      await save.click();
      await savedNotice.waitFor({ state: "attached" });
      assert.equal(await page.locator("#inviteAttentionTab").evaluate(tab => tab.hidden), !on);
    }
    await databaseMenu.click();
    checks.push("opt-in Needs attention, saved Connection visibility, selection fallback, persistence on reload and re-enabling");

    await selectDatabaseTab(page, "wipe");
    const retain = page.locator("#databaseKeepAdmin");
    assert.equal(await retain.isChecked(), true, "actual R.dom rendering visibly retains the current admin by default");
    assert.equal(await page.locator("#databaseWipeStatus").getAttribute("role"), "status");
    assert.equal(await page.locator("#databaseWipeStatus").getAttribute("aria-live"), "polite");
    await retain.uncheck();
    assert.equal(await retain.isChecked(), false, "retention choice survives its immediate remount");
    await page.locator("#databasePreviewWipe").click();
    await page.locator("#databaseWipePreview").waitFor();
    assert.equal(await retain.isChecked(), false, "retention choice survives review busy/result renders");
    assert.deepEqual(await page.evaluate(() => window.__wipePreparationCalls), [
      { name: "admin_preview_wipe_all", args: { p_keep_current_admin: false } },
    ]);
    await selectDatabaseTab(page, "backup");
    await page.evaluate(() => {
      window.__backupBridge = { calls: [], downloads: [], current: true, hold: false, fail: false };
      const h = window.__backupBridge;
      window.RSVP_BACKUP_CRYPTO = { ...window.RSVP_BACKUP_CRYPTO, canEncrypt: () => true };
      window.RSVP_BACKUP_FILES = { ...window.RSVP_BACKUP_FILES, encode: async (backup, compressed, options) => {
        h.calls.push({ backup, compressed, options });
        if (h.hold) await new Promise(resolve => { h.release = resolve; });
        if (h.fail) throw Error("Synthetic encryption failure");
        return { extension: options ? ".json.enc" : compressed ? ".json.gz" : ".json", blob: new Blob(["SYNTHETIC_ENCODED_BACKUP"], { type: "application/octet-stream" }) };
      } };
      window.RSVP.dl = (filename, blob, type) => h.downloads.push({ filename, size: blob.size, type });
      h.run = () => window.RSVP_ADMIN_TOOLS.downloadSafetyBackup({ synthetic: true }, () => h.current);
    });
    const options = async (compressed, encrypted) => {
      await page.locator("#backupExportCompressed").setChecked(compressed);
      await page.locator("#backupExportEncrypted").setChecked(encrypted);
      if (encrypted) {
        await page.locator("#backupEncryptionPassword").fill("synthetic-backup-password");
        await page.locator("#backupEncryptionConfirm").fill("synthetic-backup-password");
      }
    };
    await options(true, true);
    assert.equal(await page.evaluate(() => window.__backupBridge.run()), true);
    assert.deepEqual(await page.evaluate(() => window.__backupBridge.calls[0]), {
      backup: { synthetic: true }, compressed: true, options: { password: "synthetic-backup-password" },
    });
    assert.equal(await page.locator("#backupEncryptionPassword").inputValue(), "");
    assert.equal(await page.locator("#backupEncryptionConfirm").inputValue(), "");
    await options(false, false);
    assert.equal(await page.evaluate(() => window.__backupBridge.run()), true);
    assert.deepEqual(await page.evaluate(() => window.__backupBridge.calls[1]), { backup: { synthetic: true }, compressed: false, options: null });
    checks.push("safety bridge honors compression/encryption and clears passwords after download");

    await options(true, true);
    await page.evaluate(() => {
      window.__backupBridge.hold = true;
      window.__backupBridge.promise = window.__backupBridge.run();
    });
    await page.waitForFunction(() => window.__backupBridge.calls.length === 3);
    await page.evaluate(() => { const h = window.__backupBridge; h.current = false; h.release(); });
    assert.equal(await page.evaluate(() => window.__backupBridge.promise), false);
    assert.equal(await page.evaluate(() => window.__backupBridge.downloads.length), 2, "late actor/current change prevents download");
    assert.equal(await page.locator("#backupEncryptionPassword").inputValue(), "");
    assert.equal(await page.locator("#backupEncryptionConfirm").inputValue(), "");
    await options(true, true);
    await page.evaluate(() => { Object.assign(window.__backupBridge, { hold: false, current: true, fail: true }); });
    assert.match(await page.evaluate(async () => {
      try { await window.__backupBridge.run(); return "unexpected success"; } catch (error) { return error.message; }
    }), /Synthetic encryption failure/);
    assert.equal(await page.evaluate(() => window.__backupBridge.calls.length), 4, "encoding failure is not retried in plaintext");
    assert.equal(await page.evaluate(() => window.__backupBridge.downloads.length), 2);
    assert.equal(await page.locator("#backupEncryptionPassword").inputValue(), "");
    assert.equal(await page.locator("#backupEncryptionConfirm").inputValue(), "");
    checks.push("late account change and encryption failure clear passwords without download or plaintext fallback");

    // The real R.dom helper supports only selected properties: test the visibly rendered
    // retention choice and receipt through remounts, using the actual rendered controls.
    await options(true, false);
    await selectDatabaseTab(page, "wipe");
    assert.equal(await retain.isChecked(), false, "switching tabs preserves the reviewed retention choice");
    await page.evaluate(() => { window.__backupBridge.fail = false; });
    await page.locator("#databasePrepareWipe").click();
    await page.locator("#databaseWipeAll").waitFor();
    assert.equal(await retain.isChecked(), false, "prepared no-retain choice stays visibly unchecked");
    assert.deepEqual(await page.evaluate(() => window.__wipePreparationCalls.at(-1)), {
      name: "admin_prepare_wipe_all", args: { p_keep_current_admin: false, p_expected_state: "synthetic-destination-state" },
    });
    assert.equal(await page.locator("#databaseWipeConfirmation").count(), 0, "no typed wipe confirmation");
    assert.equal(await page.locator("#databaseWipeAll").isEnabled(), true);
    await refreshed();
    assert.equal(await retain.isChecked(), false, "actual application reload preserves the selected retention option");
    assert.equal(await page.locator("#databaseWipeAll").isEnabled(), true, "safety receipt survives an unchanged application render");
    await retain.check();
    assert.equal(await retain.isChecked(), true);
    assert.equal(await page.locator("#databaseWipeAll").count(), 0, "changing retention invalidates the prepared receipt");
    assert.equal(await page.locator("#databaseWipePreview").count(), 0, "changing retention requires fresh review");
    await page.locator("#databasePreviewWipe").click();
    await page.locator("#databaseWipePreview").waitFor();
    await page.locator("#databasePrepareWipe").click();
    await page.locator("#databaseWipeAll").waitFor();
    assert.equal(await page.locator("#databaseWipeAll").isEnabled(), true, "fresh safety preparation enables the Yes/No action");
    await retain.uncheck();
    assert.equal(await retain.isChecked(), false);
    assert.equal(await page.locator("#databaseWipeAll").count(), 0);
    assert.deepEqual(await page.evaluate(() => window.__wipeCalls), []);
    checks.push("actual R.dom retention defaults, remounts, RPC choices, accessible status and stale-receipt invalidation");

    // Exercise a refused bridge result through the actual integrated wipe controller.
    await page.evaluate(() => { window.RSVP_ADMIN_TOOLS.downloadSafetyBackup = async () => false; });
    await page.locator("#databasePreviewWipe").click();
    await page.locator("#databaseWipePreview").waitFor();
    await page.locator("#databasePrepareWipe").click();
    await page.waitForFunction(() => document.getElementById("databaseWipeStatus").textContent.includes("could not be downloaded"));
    assert.equal(await page.locator("#databaseWipeAll").count(), 0, "refused download cannot issue a usable wipe receipt");
    assert.deepEqual(await page.evaluate(() => window.__wipeCalls), []);
    assert.deepEqual(await page.evaluate(() => window.__authWrites), []);
    checks.push("refused safety download prevents wipe preparation");

    await page.evaluate(() => { window.RSVP_ADMIN_TOOLS.downloadSafetyBackup = async () => true; });
    const prepareWipe = async () => {
      await page.locator("#databasePreviewWipe").click();
      await page.locator("#databasePrepareWipe").click();
      await page.locator("#databaseWipeAll:enabled").waitFor();
    };
    const confirm = page.locator(".inline-confirmation");
    await retain.check();
    await prepareWipe();
    await page.locator("#databaseWipeAll").click();
    await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.__wipeCalls), []);
    assert.equal(await page.locator('[data-settings-tab="backups"]').getAttribute("aria-selected"), "true");
    assert.equal(await page.locator("#databaseWipeAll").isEnabled(), true);

    await page.evaluate(() => { window.__testWipeCompletion = true; window.__failWipeCompletion = true; });
    await page.locator("#databaseWipeAll").click();
    await confirm.getByRole("button", { name: "Wipe all", exact: true }).click();
    await page.locator('#databaseWipeStatus[data-state="error"]').waitFor();
    assert.equal(await page.locator('[data-settings-tab="backups"]').getAttribute("aria-selected"), "true");
    assert.equal(await page.locator("#databaseWipeAll").count(), 0);

    await page.evaluate(() => { window.__failWipeCompletion = false; });
    await prepareWipe();
    await page.locator("#databaseWipeAll").click();
    await confirm.getByRole("button", { name: "Wipe all", exact: true }).click();
    await reopenDatabaseAfterRecovery(page, "wipe");
    assert.equal(await page.evaluate(() => sessionStorage.getItem("syntheticWipeSignedOut")), null);
    assert.equal(await retain.isChecked(), true);

    await page.evaluate(() => {
      window.__testWipeCompletion = true;
      window.RSVP_ADMIN_TOOLS.downloadSafetyBackup = async () => true;
    });
    await retain.uncheck();
    await prepareWipe();
    await page.locator("#databaseWipeAll").click();
    await confirm.getByRole("button", { name: "Wipe all", exact: true }).click();
    await page.waitForURL(url => url.pathname === "/setup.html" && !url.hash);
    await page.locator('[data-step-panel="1"]').waitFor({ state: "visible" });
    assert.equal(await page.evaluate(() => sessionStorage.getItem("syntheticWipeSignedOut")), "true");
    assert.deepEqual(await page.evaluate(() => JSON.parse(sessionStorage.getItem("syntheticWipeCompletions"))), [
      { p_keep_current_admin: true, p_confirmation: "WIPE", p_safety_token: "99999999-2222-4222-8222-222222222222" },
      { p_keep_current_admin: true, p_confirmation: "WIPE", p_safety_token: "99999999-2222-4222-8222-222222222222" },
      { p_keep_current_admin: false, p_confirmation: "WIPE", p_safety_token: "99999999-2222-4222-8222-222222222222" },
    ]);
    checks.push("declined and failed Wipe all stay in Database, retained admin returns to Invites, no admin opens setup");
    assert.deepEqual(errors, []);
    assert.deepEqual(requests.filter(value => {
      const url = new URL(value);
      return url.hostname !== "127.0.0.1" && url.protocol !== "data:" && !url.pathname.endsWith("/supabase.min.js");
    }), [], "published synthetic harness uses local resources and its locally fulfilled SDK only");
    console.log("PASS experimental-interface-browser: " + checks.join("; "));
    await context.close();
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
    cleanup();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
