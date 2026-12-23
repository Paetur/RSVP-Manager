const { refreshFixture } = require("./helpers/admin-toolbar.cjs");
// Actual application with synthetic API responses; no real accounts or messages.
const {webkit,chromium}=require('playwright'),{mock}=require('./helpers/admin-fixture.cjs'),http=require('node:http'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=process.cwd(),out=process.env.RSVP_TEST_ARTIFACTS||path.join(root,'artifacts/admin-permissions-live');fs.mkdirSync(out,{recursive:true});
const server=http.createServer((req,res)=>{let name=new URL(req.url,'http://localhost').pathname;if(name.endsWith('/'))name+='index.html';const p=path.resolve(root,'.'+name);if(!p.startsWith(root+path.sep)||!fs.existsSync(p)){res.writeHead(404);return res.end();}res.setHeader('content-type',({'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json'}[path.extname(p)]||'text/plain'));res.end(path.extname(p)==='.html'?fs.readFileSync(p,'utf8').replace(/ integrity="[^"]+"/g,''):fs.readFileSync(p));});
const extra=`fixtures.event_settings[0].default_language='en';fixtures.event_settings[0].fallback_language='en';fixtures.event_languages=['fo','en','de'].map((language_code,sort_order)=>({language_code,display_name:language_code,enabled:true,sort_order}));
const view=JSON.parse(JSON.stringify(window.__accessPermissions));view.preset='view';for(const key of Object.keys(view.sections))view.sections[key]='view';for(const key of ['sendInvites','exportBackup','restoreBackup','revokeSessions'])view[key]=false;
window.__members=[{user_id:h1,name:'Alex Example',email:'alex@example.invalid',access_state:'active',access_permissions:JSON.parse(JSON.stringify(window.__accessPermissions))},{user_id:h2,name:'Robin Example',email:'robin@example.invalid',access_state:'active',access_permissions:view}];
const originalAccessRpc=client.rpc;client.rpc=async(name,args)=>{if(window.__revoked&&['admin_get_access','admin_load_data'].includes(name))return {error:{code:'PT401',message:'Administrator session revoked. Sign in again.'}};if(name==='admin_list_members')return {data:window.__members};if(name==='admin_update_member'){window.__accessSaves=(window.__accessSaves||0)+1;const m=window.__members.find(m=>m.user_id===args.p_user_id);m.name=args.p_name;m.access_permissions=args.p_permissions||m.access_permissions;return {data:null};}if(name==='admin_list_sessions')return {data:[{id:s1,user_id:h1,name:'Alex Example',current:true,user_agent:'Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1',created_at:'2026-11-08T09:00:00Z',refreshed_at:'2026-11-08T13:00:00Z'},{id:'unknown-session',user_id:h1,name:'Alex Example',current:false,user_agent:'Unknown',created_at:'2026-11-08T08:00:00Z',last_activity:'2026-11-08T08:00:00Z'}]};const r=await originalAccessRpc(name,args);if(name==='admin_load_data'&&window.__accessPermissions.preset!=='full'){const d=r.data,p=window.__accessPermissions.sections;if(p.households==='none'){d.guests=[];d.households=[];}if(p.food==='none'){d.food=[];d.claims=[];}if(p.other==='none')d.tasks=[];if(p.invites==='none'){d.queue=[];d.responses=[];d.submissions=[];d.defaults=[];}return {data:d};}return r;};`;
const eventLoadGate = `
const readyRpc=client.rpc;
let firstEventRequest=true;
client.rpc=async(name,args)=>{
  if(name==='admin_load_data' && (firstEventRequest || window.__holdEventRefresh)) {
    firstEventRequest=false;
    window.__holdEventRefresh=false;
    const loaded=await new Promise(resolve=>{window.__finishEventLoad=resolve;});
    delete window.__finishEventLoad;
    if(!loaded) return {error:{message:'Synthetic event data unavailable'}};
  }
  return readyRpc(name,args);
};`;
const connectionProbe = `
const connectionRpc=client.rpc;
fixtures.event_settings[0].show_database_connection=true;
window.__connectionRequests=[];
window.RSVP_CONFIG=location.search==='?browser-only' ? {} : {...window.RSVP_CONFIG, serverOnly:'synthetic-unrelated-value'};
client.rpc=(name,args)=>{
  if(name!=='get_setup_status') return connectionRpc(name,args);
  return {abortSignal(signal) {
    window.__connectionRequests.push({name, hasAbortSignal: signal instanceof AbortSignal});
    return new Promise(resolve=>{
      window.__finishConnectionProbe=result=>{
        delete window.__finishConnectionProbe;
        resolve(result);
      };
    });
  }};
};`;
async function readConnectionDownload(page, button) {
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  assert.equal(download.suggestedFilename(), 'config.js');
  const source = fs.readFileSync(await download.path(), 'utf8');
  const assignment = source.match(/window\.RSVP_CONFIG = Object\.freeze\((\{[\s\S]*\})\);\s*$/);
  assert.ok(assignment, 'uses the existing static browser configuration format');
  assert.equal(source.includes('synthetic-unrelated-value'), false);
  assert.equal(source.includes('synthetic-session-token'), false);
  return JSON.parse(assignment[1]);
}
(async()=>{await new Promise(r=>server.listen(0,'127.0.0.1',r));const browser=await (process.env.RSVP_TEST_BROWSER==='chromium'?chromium:webkit).launch();try{const page=await browser.newPage({viewport:{width:1100,height:1050},hasTouch:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
await require("./helpers/admin-toolbar.cjs").autoConfirmInline(page);
await page.addInitScript(() => {
  localStorage.setItem('rsvp-interface-language', 'en');
  localStorage.setItem('rsvp-manager-setup:' + location.origin + '/', JSON.stringify({
    supabaseUrl: 'https://browser-preview.invalid',
    supabaseKey: 'sb_publishable_preview',
  }));
});
await page.route('**/supabase.min.js',r=>r.fulfill({contentType:'text/javascript',body:mock+'\n'+extra+'\n'+eventLoadGate+'\n'+connectionProbe}));
await page.goto('http://127.0.0.1:'+server.address().port+'/admin/');
await page.waitForFunction(()=>typeof window.__finishEventLoad==='function');
assert.equal(await page.locator('#adminApp').isVisible(),false,'event boxes wait for the first successful load');
assert.equal(await page.locator('.admin-section-menu').isVisible(),false,'admin navigation waits for event data');
assert.equal(await page.locator('#guestPreviewButton').isVisible(),false);
assert.equal(await page.locator('#logout').isVisible(),true,'sign-out stays available while loading');
await page.locator('#adminMessage').getByText('Loading event data…',{exact:false}).waitFor();
await page.evaluate(()=>window.__finishEventLoad(false));
await page.locator('#adminMessage').getByText('Synthetic event data unavailable',{exact:false}).waitFor();
assert.equal(await page.locator('#adminApp').isVisible(),false,'a failed load leaves the workspace hidden');
assert.equal(await page.locator('.admin-section-menu').isVisible(),false);
await page.locator('#refreshButton').click();
await page.locator('#adminApp').waitFor({state:'visible'});
await page.waitForFunction(()=>document.querySelector('#inviteOverviewCounts .invite-stat-row'));
assert.equal(await page.locator('.admin-section-menu').isVisible(),true,'successful retry reveals navigation');
await page.evaluate(()=>window.__holdEventRefresh=true);
await page.locator('#refreshButton').click();
await page.waitForFunction(()=>typeof window.__finishEventLoad==='function');
assert.equal(await page.locator('#adminApp').isVisible(),true,'routine refresh retains the loaded workspace');
assert.equal(await page.locator('.admin-section-menu').isVisible(),true);
await page.evaluate(()=>window.__finishEventLoad(true));
await page.locator('#adminMessage').getByText('Event data refreshed.',{exact:false}).waitFor();
await page.locator('#settingsToggle').click();await page.locator('[data-settings-tab=administrators]').click();await page.getByRole('button',{name:'Edit access · Robin Example',exact:true}).click();let editor=page.locator('[data-access-form]');assert.equal(await editor.locator('.permission-manage-members small').innerText(),'Manage members');assert.equal(await editor.getByRole('button',{name:'Save',exact:true}).isDisabled(),true);await editor.getByRole('radio',{name:'Food · Edit',exact:true}).check();assert.equal(await page.evaluate(()=>window.__accessSaves||0),0);editor=page.locator('[data-access-form]');assert.equal(await editor.getByRole('button',{name:'Save',exact:true}).isEnabled(),true);await page.evaluate(()=>document.documentElement.dataset.theme='dark');await editor.screenshot({path:path.join(out,'real-access-editor.png')});await editor.getByRole('button',{name:'Save',exact:true}).click();await page.waitForFunction(()=>window.__accessSaves===1);await page.waitForFunction(()=>!document.querySelector('[data-access-form]'));
await page.locator('#administratorSessionsTab').click();
const sessionRows=page.locator('#adminSessions .admin-member');
await sessionRows.first().waitFor();
assert.equal(await sessionRows.first().getByRole('button',{name:'Revoke session',exact:true}).isVisible(),true);
assert.match(await sessionRows.first().innerText(),/Safari on iPad.*This session/s);
assert.match(await sessionRows.first().innerText(),/Session refreshed/);
assert.match(await sessionRows.nth(1).innerText(),/Browser session/);
assert.doesNotMatch(await sessionRows.nth(1).innerText(),/Session refreshed|Last activity/);
const initialViewport = page.viewportSize();
for (const width of [320, 390, 768]) {
  await page.setViewportSize({ width, height: 850 });
  for (const row of await sessionRows.all()) {
    const fits = await row.evaluate(card => {
      const action = card.querySelector('button');
      const info = card.firstElementChild.getBoundingClientRect();
      const button = action.getBoundingClientRect();
      return action.scrollWidth <= action.clientWidth + 1 &&
        card.scrollWidth <= card.clientWidth + 1 &&
        card.getBoundingClientRect().right <= window.innerWidth + 1 &&
        (button.top >= info.bottom || button.left >= info.right);
    });
    assert.ok(fits, 'Session details and the full revoke label fit without overlap at ' + width);
  }
}
await page.setViewportSize(initialViewport);
await page.locator('#administratorListTab').click();
assert.equal(await page.getByRole('button',{name:'Suspend access',exact:true}).last().isVisible(),true);
// Pending invitations share a narrow column on tablets. Action labels must
// wrap below the recipient before the email is reduced to single characters.
const invitations = page.locator('#adminInvitationsList .admin-invitation-card');
await invitations.first().waitFor();
for (const width of [320, 390, 820]) {
  await page.setViewportSize({ width, height: 900 });
  for (const card of await invitations.all()) {
    const fits = await card.evaluate(row => {
      const info = row.querySelector('.admin-invitation-details').getBoundingClientRect();
      const actions = row.querySelector('.admin-invitation-actions').getBoundingClientRect();
      return info.width >= 160 && actions.top >= info.bottom &&
        row.scrollWidth <= row.clientWidth + 1 &&
        document.documentElement.scrollWidth <= window.innerWidth + 1;
    });
    assert.ok(fits, 'Pending invitation details stay readable with accessible actions at ' + width);
  }
}
await page.setViewportSize(initialViewport);
await page.locator('[data-settings-tab=backups]').click();
const connectionTab = page.locator('#databaseTabConnection');
const connection = page.locator('#databaseConnectionPanel');
const manageProfiles = connection.locator('#databaseManageProfiles');
const profileForm = connection.locator('#databaseBackendForm');
assert.equal(await page.locator('#databaseTabBackup').getAttribute('aria-selected'), 'true');
assert.equal(await connection.isHidden(), true);
await connectionTab.click();
await connection.locator('#databaseConnectionUrl').filter({ hasText: /^https:\/\/synthetic\.invalid$/ }).waitFor();
assert.equal(await connection.locator('#databaseConnectionSource').innerText(), 'Deployed configuration');
assert.equal(await connection.getByText('https://browser-preview.invalid').count(), 0);
assert.deepEqual(await page.evaluate(() => window.__connectionRequests), [], 'opening the tab makes no connection probe');
assert.equal(await profileForm.isHidden(), true);
await manageProfiles.click();
assert.equal(await profileForm.locator('[name="profileUrl"]').isEditable(), false, 'a static install shows the deployed profile read-only');
assert.equal(await connection.locator('#databaseAddBackend').isVisible(), true, 'a Full administrator can add browser-local profiles');
assert.equal(await connection.locator('#databaseSaveBackend').isVisible(), false);
const testConnection = connection.getByRole('button', { name: 'Test connection', exact: true });
const connectionStatus = connection.locator('#databaseBackendStatus');
await testConnection.click();
await connectionStatus.getByText('Testing database connection…', { exact: true }).waitFor();
assert.equal(await testConnection.isDisabled(), true);
await page.evaluate(() => window.__finishConnectionProbe({ error: { message: 'Synthetic network details' } }));
await connectionStatus.getByText('Could not verify the database connection. Try again.', { exact: true }).waitFor();
assert.equal(await testConnection.isEnabled(), true, 'failed probe can be retried');
await testConnection.click();
await page.evaluate(() => window.__finishConnectionProbe({ data: { initialized: true } }));
await connectionStatus.getByText('Database connection successful.', { exact: true }).waitFor();
assert.deepEqual(await page.evaluate(() => window.__connectionRequests), [
  { name: 'get_setup_status', hasAbortSignal: true },
  { name: 'get_setup_status', hasAbortSignal: true },
]);
const downloadConfig = connection.getByRole('button', { name: 'Download config.js', exact: true });
assert.deepEqual(await readConnectionDownload(page, downloadConfig), {
  supabaseUrl: 'https://synthetic.invalid',
  supabaseKey: 'sb_publishable_synthetic',
});
await page.evaluate(()=>{window.__accessPermissions.preset='custom';for(const k of Object.keys(window.__accessPermissions.sections))window.__accessPermissions.sections[k]='none';window.__accessPermissions.sections.food='view';window.__accessPermissions.sections.other='edit';for(const k of ['sendInvites','exportBackup','restoreBackup','revokeSessions'])window.__accessPermissions[k]=false;});await refreshFixture(page);await page.waitForFunction(()=>!document.querySelector('#refreshButton').disabled);await page.locator('#mainSectionToggle').click();assert.equal(await page.locator('[data-tab=households]').isVisible(),true);assert.equal(await page.locator('[data-tab=households]').isDisabled(),true);assert.equal(await page.locator('#contentLanguagesToggle').isVisible(),false);assert.equal(await page.locator('[data-tab=overview]').count(),0);assert.equal(await page.locator('[data-tab=invites]').isDisabled(),true,'Food access does not grant Invites access');assert.equal(await page.locator('[data-tab=food]').getAttribute('aria-selected'),'true','the first allowed work tab opens');await page.locator('[data-tab=food]').focus();await page.keyboard.press('ArrowRight');assert.equal(await page.locator('[data-tab=other]').getAttribute('aria-selected'),'true','keyboard skips unavailable work tabs');assert.equal(await page.locator('[data-tab=other]').evaluate(n=>n===document.activeElement),true);await page.locator('[data-tab=food]').click();await page.locator('#foodCategoriesTab').click();assert.equal(await page.locator('#adminFoodList .edit-only:visible').count(),0);assert.equal(await page.locator('#statsGrid .stat-card').count(),1);assert.equal(await page.locator('#statsGrid').isVisible(),false,'merged Invites statistics stay behind Invites permission');
await page.evaluate(()=>window.__accessPermissions.sections.food='none');await refreshFixture(page);await page.waitForFunction(()=>!document.querySelector('#refreshButton').disabled);assert.equal(await page.locator('[data-panel=food]').isVisible(),false);assert.equal(await page.locator('[data-panel=other]').isVisible(),true,'permission loss falls back to an allowed work tab');
await page.locator('#settingsToggle').click();assert.equal(await page.locator('[data-settings-tab=checklist]').isVisible(),true);assert.equal(await page.locator('[data-settings-tab=application]').isVisible(),true);assert.equal(await page.locator('[data-settings-tab=application]').isDisabled(),true);assert.equal(await page.locator('[data-tab=events]').isVisible(),false);assert.equal(await page.locator('[data-settings-tab=administrators]').isDisabled(),true);assert.equal(await page.locator('[data-settings-panel=checklist] #adminSessionsPanel').isVisible(),true);assert.equal(await page.locator('[data-settings-tab=backups]').isDisabled(),true);
for(const power of ['exportBackup','restoreBackup']) {
  await page.evaluate(power=>{
    window.__accessPermissions.exportBackup=power==='exportBackup';
    window.__accessPermissions.restoreBackup=power==='restoreBackup';
  },power);
  await refreshFixture(page);
  await page.locator('[data-settings-tab=backups]').click();
  const activeTab=power==='exportBackup'?'backup':'restore';
  assert.equal(await page.locator('#databaseTabs [role="tab"]:visible').count(),5,'unavailable Database tabs stay visible');
  assert.equal(await page.locator('#databaseTabPrivacy').isDisabled(),true,'only Full administrators can review deleted drafts');
  const tabs=page.locator('#databaseTabs [role="tab"]:enabled');
  assert.equal(await tabs.count(),2,'only Connection and the separately permitted backup or restore tab are enabled');
  assert.equal(await tabs.first().getAttribute('data-database-tab'),activeTab);
  assert.equal(await tabs.first().getAttribute('aria-selected'),'true');
  await tabs.first().press('ArrowRight');
  assert.equal(await connectionTab.getAttribute('aria-selected'),'true','keyboard skips the restricted tabs');
  if (await profileForm.isHidden()) await manageProfiles.click();
  assert.equal(await profileForm.locator('[name="profileUrl"]').isEditable(), false, 'a backup or restore viewer can inspect the connection');
  assert.equal(await connection.locator('#databaseSaveBackend').isVisible(), false);
  await connectionTab.press('ArrowRight');
  assert.equal(await tabs.first().getAttribute('aria-selected'),'true','keyboard wraps to the permitted backup or restore tab');
}
await page.evaluate(()=>window.__accessPermissions.exportBackup=true);
await refreshFixture(page);
await page.waitForFunction(()=>!document.getElementById('refreshButton').disabled);
const backupTab=page.locator('#databaseTabs [data-database-tab=backup]');
const restoreTab=page.locator('#databaseTabs [data-database-tab=restore]');
await backupTab.click();
for(const [from,key,to] of [[backupTab,'End',connectionTab],[connectionTab,'ArrowRight',backupTab],[backupTab,'ArrowLeft',connectionTab],[connectionTab,'ArrowLeft',restoreTab],[restoreTab,'Home',backupTab]]) {
  await from.focus();
  await page.keyboard.press(key);
  assert.equal(await to.getAttribute('aria-selected'),'true','keyboard activates the next available Database tab');
  assert.equal(await page.evaluate(()=>document.activeElement?.id),await to.getAttribute('id'),key+' focuses the active Database tab');
}
await page.evaluate(()=>{window.__accessPermissions.exportBackup=false;window.__accessPermissions.restoreBackup=false;});
// Settings access grants Events and Application independently from other work sections.
await page.evaluate(()=>window.__accessPermissions.sections.settings='view');await refreshFixture(page);await page.waitForFunction(()=>!document.querySelector('#refreshButton').disabled);await page.locator('#mainSectionToggle').click();await page.locator('[data-tab=events]').click();assert.equal(await page.locator('[data-panel=events]').isVisible(),true);assert.equal(await page.locator('[data-panel=events]').getAttribute('data-permission-edit'),'false');
const eventTabs = page.locator('#eventWorkspaceTabs [role=tab]');
assert.equal(await eventTabs.count(), 3);
for (const tab of await eventTabs.all()) {
  await tab.click();
  assert.equal(await page.locator('[data-panel=events] .settings-card-pencil:visible').count(), 0);
  assert.equal(await page.locator('[data-panel=events] form:visible').count(), 0);
  assert.ok(await page.locator('#' + await tab.getAttribute('aria-controls') + ' .compact-read-grid').first().isVisible());
}
await page.locator('#settingsToggle').click();await page.locator('[data-settings-tab=application]').click();assert.equal(await page.locator('[data-settings-panel=application]').isVisible(),true);assert.equal(await page.locator('[data-settings-panel=application] .publication-card').isVisible(),true);assert.equal(await page.locator('[data-settings-panel=application] .publication-actions').isVisible(),false);assert.equal(await page.locator('#launchChecklist').isVisible(),false,'launch checklist remains Full-administrator only');
await page.locator('#settingsMenuPhotoSharing').click();
assert.equal(await page.locator('#photoSharingSettings').getAttribute('data-permission-edit'),'false');
await page.locator('#mainSectionToggle').click();
await page.locator('#mainPhotosTab').click();
assert.equal(await page.locator('#photoReviewHost').getAttribute('data-permission-edit'),'false');
await page.evaluate(()=>window.__accessPermissions.sections.settings='edit');await refreshFixture(page);await page.waitForFunction(()=>!document.querySelector('#refreshButton').disabled);await page.locator('#mainSectionToggle').click();await page.locator('[data-tab=events]').click();assert.equal(await page.locator('[data-panel=events]').getAttribute('data-permission-edit'),'true');assert.equal(await page.locator('[data-panel=events] .settings-card-pencil:visible').count(),0);for (const id of ['eventTabSettings','eventTabPlanning','eventTabFeatures']) {
  await page.locator('#'+id).click();
  assert.equal(await page.locator('[data-panel=events] form:visible').count(),1);
}await page.locator('#settingsToggle').click();await page.locator('[data-settings-tab=application]').click();assert.equal(await page.locator('[data-settings-panel=application] .publication-actions').isVisible(),true,'publication retains Settings edit permission');
await page.evaluate(()=>{window.__accessPermissions.sections.settings='none';window.__accessPermissions.sections.other='none';});await refreshFixture(page);await page.waitForFunction(()=>!document.querySelector('#refreshButton').disabled);await page.locator('#mainSectionToggle').click();assert.equal(await page.locator('#settingsPage').isVisible(),true,'no allowed main tab falls back to personal settings');assert.equal(await page.locator('[data-settings-panel=checklist]').isVisible(),true);
assert.equal(await page.locator('#overviewTasks,[data-overview-setting=tasks]').count(),0);
assert.equal(await page.locator('#mainPhotosTab').isDisabled(),true);
assert.equal(await page.locator('#settingsMenuPhotoSharing').isDisabled(),true);
await page.setViewportSize({width:820,height:1180});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.screenshot({path:path.join(out,'limited-access-ipad.png'),fullPage:true});await page.evaluate(()=>window.__revoked=true);await refreshFixture(page);await page.locator('#loginPanel:not(.hidden)').waitFor();assert.equal(await page.locator('#adminApp').isVisible(),false);

await page.goto('http://127.0.0.1:' + server.address().port + '/admin/?browser-only');
await page.waitForFunction(() => typeof window.__finishEventLoad === 'function');
await page.evaluate(() => window.__finishEventLoad(true));
await page.locator('#adminApp').waitFor();
await page.locator('#settingsToggle').click();
await page.locator('[data-settings-tab=backups]').click();
await connectionTab.click();
assert.equal(await connection.locator('#databaseConnectionSource').innerText(), 'Browser-only setup');
await manageProfiles.click();
await page.evaluate(() => localStorage.setItem('rsvp-manager-setup:' + location.origin + '/', JSON.stringify({
  supabaseUrl: 'https://other-browser-preview.invalid',
  supabaseKey: 'sb_publishable_other_preview',
})));
await refreshFixture(page);
await page.waitForFunction(() => !document.getElementById('refreshButton').disabled);
await connection.locator('#databaseConnectionUrl').filter({ hasText: /^https:\/\/browser-preview\.invalid$/ }).waitFor();
assert.deepEqual(await readConnectionDownload(page, downloadConfig), {
  supabaseUrl: 'https://browser-preview.invalid',
  supabaseKey: 'sb_publishable_preview',
}, 'export continues to use the active browser-only connection after setup storage changes');
assert.deepEqual(errors,[]);console.log('PASS real access UI: event load gate and retry, scope and Database tab permissions, connection probe and public config download, browser-only config snapshot, view-only editing controls, own sessions, iPad layout and revoked-session login.');}finally{await browser.close();await new Promise(r=>server.close(r));}})().catch(e=>{console.error(e);process.exitCode=1;server.close();});
