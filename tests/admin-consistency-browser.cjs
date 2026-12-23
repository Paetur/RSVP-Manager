const { refreshFixture } = require("./helpers/admin-toolbar.cjs");
const {openBox}=require('./helpers/local-edit-ui.cjs');
const {chromium,webkit}=require('playwright');
const {mock}=require('./helpers/admin-fixture.cjs');
const {selectContentTranslation,openWordingEditor,selectWorkTab}=require('./helpers/language-ui.cjs');
const {parseCsv,importLanguageCsv}=require('../tools/import-language-csv.cjs');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),os=require('node:os'),assert=require('node:assert/strict');
const root=process.cwd(),preview=process.env.CONSISTENCY_PREVIEW;
const server=http.createServer((request,response)=>{
 let name=new URL(request.url,'http://localhost').pathname;if(name.endsWith('/'))name+='index.html';const file=path.resolve(root,'.'+name);
 if(!file.startsWith(root+path.sep)||!fs.existsSync(file)){response.writeHead(404);response.end();return;}
 response.setHeader('Content-Type',({'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json'}[path.extname(file)]||'text/plain')+';charset=utf-8');
 response.end(file.endsWith('.html')?fs.readFileSync(file,'utf8').replace(/ integrity="[^"]+"/g,''):fs.readFileSync(file));
});
const extra=`fixtures.event_languages=[{language_code:'fo',display_name:'Føroyskt',sort_order:1,enabled:true},{language_code:'en',display_name:'English',sort_order:2,enabled:true},{language_code:'de',display_name:'Deutsch',sort_order:3,enabled:true},{language_code:'sv',display_name:'Svenska',sort_order:4,enabled:false}];
fixtures.event_content=['fo','en','de'].map(language_code=>({content_key:'welcome',language_code,content_value:{fo:'Vælkomin til veitsluna.',en:'Welcome to our celebration.',de:'Willkommen zu unserem Fest.'}[language_code]}));
fixtures.event_content.push({content_key:'venue:venue:welcome',language_code:'de',content_value:'Im Saal'});
fixtures.event_locations=[{id:'venue',name:'Main hall',timezone:'UTC',sort_order:0,map_url:'https://maps.example.invalid/main-hall'},{id:'garden',name:'Garden',timezone:'UTC',sort_order:1}];fixtures.event_sessions[0].location_id='venue';
fixtures.food_items[0].description_en='Bring chilled';fixtures.food_items[0].admin_comment='Private supplier note';
fixtures.other_categories=[{id:'other',name:'Preparations',sort_order:0,updated_at:'2026-11-07T12:00:00Z'},{id:'empty',name:'Equipment',sort_order:1,updated_at:'2026-11-07T12:00:00Z'}];fixtures.other_items=[{id:'task',category_id:'other',item:'Arrange chairs',notes:'Keep the entrance clear',assigned_to:'Example helper',status:'open',sort_order:1,updated_at:'2026-11-07T12:00:00Z'}];
const oldFrom=client.from;client.from=function(name){const table=oldFrom.call(this,name);if(name==='food_items')table.insert=async row=>{fixtures.food_items.push({...row,id:'created-food'});window.__createdFood=row;return {error:null};};if(name==='food_item_types')table.insert=async row=>{(fixtures.food_item_types??=[]).push(row);return {error:null};};return table;};
fixtures.event_settings[0].planning_config={groups:[{id:'group_a',names:{en:'Existing group'}},{id:'group_b',names:{en:'Second group'}}],labels:{households:{},guests:{}}};
const original=client.rpc;client.rpc=async(name,args)=>{
if(name==='admin_create_food_item')return client.from('food_items').insert({...args.p_item,name_en:args.p_translations.en.name,notes:args.p_translations.en});
if(name==='admin_save_planning_configuration'){fixtures.event_settings[0].planning_config=args.p_config;fixtures.event_settings[0].event_type=args.p_preset;return {data:null,error:null};}
if(name==='admin_save_food_category'){if(window.__failCategoryRename){window.__failCategoryRename=false;return {data:null,error:{message:'Synthetic category rename failed'}};}const category=fixtures.food_categories.find(row=>row.id===args.p_category_id),previous=category.name;category.name=args.p_name;fixtures.food_items.filter(row=>row.category===previous).forEach(row=>row.category=args.p_name);return {data:null,error:null};}
if(name==='admin_move_venue'){const rows=[...fixtures.event_locations].sort((a,b)=>a.sort_order-b.sort_order);const position=rows.findIndex(row=>row.id===args.p_venue_id),target=position+args.p_direction;if(target>=0&&target<rows.length)[rows[position],rows[target]]=[rows[target],rows[position]];rows.forEach((row,index)=>row.sort_order=index);fixtures.event_locations=rows;return {data:null,error:null};}
if(name==='admin_move_other_category'){const rows=[...fixtures.other_categories].sort((a,b)=>a.sort_order-b.sort_order);const position=rows.findIndex(row=>row.id===args.p_category_id),target=position+args.p_direction;if(target>=0&&target<rows.length)[rows[position],rows[target]]=[rows[target],rows[position]];rows.forEach((row,index)=>{row.sort_order=index;row.updated_at='2026-11-07T13:00:00Z';});fixtures.other_categories=rows;return {data:rows,error:null};}
if(name==='admin_delete_other_category'){window.__categoryDeletes=(window.__categoryDeletes||0)+1;fixtures.other_categories=fixtures.other_categories.filter(row=>row.id!==args.p_category_id);return {data:null,error:null};}
if(name==='admin_save_other_category'){const row=fixtures.other_categories.find(row=>row.id===args.p_id);row.name=args.p_name;row.updated_at='2026-11-07T13:00:00Z';return {data:row,error:null};}
if(name==='admin_save_translation'){window.__wordingSaves=(window.__wordingSaves||0)+1;fixtures.event_content=fixtures.event_content.filter(row=>row.content_key!==args.p_key||row.language_code!==args.p_language);if(args.p_value)fixtures.event_content.push({content_key:args.p_key,language_code:args.p_language,content_value:args.p_value});return {data:null,error:null};}if(name==='admin_save_other'){window.__otherSaves=(window.__otherSaves||0)+1;const row={id:args.p_id,...args.p_values,updated_at:'2026-11-07T12:01:00Z'};const existing=fixtures.other_items.find(item=>item.id===args.p_id);if(existing)Object.assign(existing,row);else fixtures.other_items.push(row);return {data:row,error:null};}return original(name,args);};`;
const changeFixture = `
const changes = window.__eventChanges = { marker: "event-1", reads: 0, writes: [], legacy: false };
fixtures.households[1].record_revision = "household-1";
fixtures.households[1].food = false;
fixtures.household_session_defaults.push({household_id: h2, session_id: s1, is_invited: true});
fixtures.event_locations[0].record_revision = "venue-1";
fixtures.event_sessions[0].record_revision = "session-1";
const records = {
  admin_save_household: fixtures.households,
  admin_save_household_with_food: fixtures.households,
  admin_save_venue_with_translations: fixtures.event_locations,
  admin_save_session: fixtures.event_sessions,
};
const beforeChanges = client.rpc;
client.rpc = async (name, args) => {
  if (name === "admin_change_marker") {
    changes.reads++;
    return { data: changes.marker };
  }
  if (name === "admin_load_data") {
    if (changes.holdRefresh) {
      await new Promise(resolve => { changes.finishRefresh = resolve; });
      changes.holdRefresh = false;
      return { error: { message: "Synthetic refresh failure" } };
    }
    const result = await beforeChanges(name, args);
    if (changes.legacy) {
      for (const key of ["households", "locations", "sessions"])
        result.data[key] = result.data[key].map(({ record_revision, ...record }) => record);
    } else result.data.change_marker = changes.marker;
    return result;
  }
  if (records[name]) {
    changes.writes.push({ name, args });
    const record = records[name].find(row => row.id === args.p_id);
    if (!changes.legacy && record && args.p_values.expected_revision !== record.record_revision)
      return { error: { code: "P0001", message: "This record changed since you opened it. Refresh to review the latest version." } };
    if (changes.legacy && Object.hasOwn(args.p_values, "expected_revision"))
      return { error: { message: "Legacy backend has no expected revision" } };
    if (record) Object.assign(record, args.p_values);
    return { data: args.p_id };
  }
  return beforeChanges(name, args);
};`;

async function checkAdminChanges(page) {
  const dialog = page.getByRole("dialog", { name: "Event data has changed.", exact: true });
  const refresh = dialog.getByRole("button", { name: "Refresh", exact: true });
  const dismiss = dialog.getByRole("button", { name: "Dismiss", exact: true });
  const check = (source = "focus") => page.evaluate(async source => {
    if (source === "timer") window.__checkAdminChanges();
    else if (source === "visibilitychange") document.dispatchEvent(new Event(source));
    else window.dispatchEvent(new Event(source));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, source);
  const reads = () => page.evaluate(() => window.__eventChanges.reads);
  const loads = () => page.evaluate(() => window.__fetchCount);
  const firstLoad = await loads();
  await check();
  assert.equal(await dialog.count(), 0, "the baseline does not prompt");
  await page.evaluate(() => {
    window.__eventChanges.marker = "event-2";
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
  });
  const beforeHidden = await reads();
  await check("timer");
  assert.equal(await reads(), beforeHidden, "the periodic check makes no request while hidden");
  const initialViewport = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => { delete document.hidden; document.querySelector("#mainSectionToggle").focus(); });
  assert.equal(await page.evaluate(() => document.activeElement?.id), "mainSectionToggle");
  await check("visibilitychange");
  await dialog.waitFor();
  assert.equal(await dialog.getByText("Refresh to see the latest.", { exact: true }).count(), 1);
  assert.ok(await dialog.evaluate(node => node.matches(":modal") &&
    Math.abs(node.getBoundingClientRect().left + node.getBoundingClientRect().width / 2 - innerWidth / 2) <= 1));
  assert.deepEqual(await dialog.getByRole("button").allTextContents(), ["Dismiss", "Refresh"]);
  assert.ok(await dismiss.evaluate(node => document.activeElement === node));
  assert.equal(await loads(), firstLoad, "the marker check does not reload event data");
  await dismiss.click();
  await dialog.waitFor({ state: "detached" });
  await page.waitForFunction(() => document.activeElement?.id === "mainSectionToggle", null, { timeout: 5000 });
  await check("timer");
  assert.equal(await dialog.count(), 0, "a repeated dismissed marker does not reopen the dialog");

  await page.evaluate(() => {
    window.__eventChanges.marker = "event-3";
    window.__eventChanges.holdRefresh = true;
  });
  await check("timer");
  await dialog.waitFor();
  await refresh.click();
  await page.waitForFunction(() => typeof window.__eventChanges.finishRefresh === "function");
  assert.ok(await refresh.isDisabled());
  await page.keyboard.press("Escape");
  assert.ok(await dialog.isVisible(), "the prompt remains while refresh is in progress");
  await page.evaluate(() => window.__eventChanges.finishRefresh());
  await dialog.getByText("Could not refresh event data. Try again.", { exact: true }).waitFor();
  await refresh.click();
  await dialog.waitFor({ state: "detached" });
  assert.equal(await loads(), firstLoad + 1, "a successful retry reloads data once");
  await check();
  assert.equal(await dialog.count(), 0, "a successful refresh adopts the new baseline");
  await page.setViewportSize(initialViewport);

  const expectConflict = async ({ editor, input, save, name, revision, value }) => {
    await input.fill(value);
    const requestCount = await reads();
    await check();
    assert.equal(await reads(), requestCount, "dirty editors defer the background check");
    assert.equal(await dialog.count(), 0);
    const loadCount = await loads();
    await save.click();
    await editor.getByText(/This record changed since you opened it\. Your edits are still here\./).waitFor();
    assert.equal(await input.inputValue(), value);
    assert.ok(await save.isEnabled(), "rejected saves leave the original editor usable");
    const sent = await page.evaluate(() => window.__eventChanges.writes.at(-1));
    assert.equal(sent.name, name);
    assert.equal(sent.args.p_values.expected_revision, revision);
    assert.equal(await loads(), loadCount, "a rejected save does not reload over unsaved input");
  };

  await selectWorkTab(page, "venues");
  const venue = page.locator("#venueList > details").first();
  await venue.locator('[data-record-pencil="venue:venue"]').click();
  const venueForm = venue.locator('form[data-form-key="venue:venue"]');
  await page.evaluate(() => {
    window.__eventChanges.marker = "event-4";
    fixtures.event_locations[0].record_revision = "venue-2";
  });
  const beforeEditing = await reads();
  await check();
  assert.equal(await reads(), beforeEditing, "a clean but open editor defers the alert");
  await expectConflict({
    editor: venueForm, input: venueForm.getByLabel("Venue name", { exact: true }),
    save: venueForm.getByRole("button", { name: "Save", exact: true }),
    name: "admin_save_venue_with_translations", revision: "venue-1", value: "Unsaved local venue",
  });
  await venueForm.getByRole("button", { name: "Cancel", exact: true }).click();

  await page.locator('[data-venue-tab="sessions"]').click();
  const session = page.locator("#sessionsList > details").first();
  await session.locator("[data-record-pencil]").click();
  const sessionForm = session.locator("form.management-form");
  await page.evaluate(() => { fixtures.event_sessions[0].record_revision = "session-2"; });
  await expectConflict({
    editor: sessionForm, input: sessionForm.getByLabel("Session name", { exact: true }),
    save: sessionForm.getByRole("button", { name: "Save", exact: true }),
    name: "admin_save_session", revision: "session-1", value: "Unsaved local session",
  });
  await sessionForm.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.locator('[data-venue-tab="venues"]').click();

  await selectWorkTab(page, "households");
  await page.locator("#expandHouseholds").click();
  const household = page.locator('[data-tree-key="household:22222222-2222-4222-8222-222222222222"]');
  const editHousehold = household.locator(":scope > .household-expanded > .household-inline-editor > summary").getByRole("button", { name: /^Edit household:/ });
  await editHousehold.click();
  const householdEditor = page.locator("dialog.household-details-dialog");
  await householdEditor.locator('[data-household-section="details"] > summary').click();
  const householdNote = householdEditor.getByLabel("Household notes", { exact: true });
  const householdSave = householdEditor.locator(".household-form-footer button[type=submit]");
  const householdEdit = { editor: householdEditor, input: householdNote, save: householdSave, revision: "household-1" };
  await page.evaluate(() => { fixtures.households[1].record_revision = "household-2"; });
  await expectConflict({ ...householdEdit, name: "admin_save_household", value: "Unsaved household note" });
  const allowFood = householdEditor.getByLabel("Food access · Dinner", { exact: true });
  await allowFood.setChecked(!await allowFood.isChecked());
  const workingFood = await allowFood.isChecked();
  await expectConflict({ ...householdEdit, name: "admin_save_household_with_food", value: "Unsaved note and food choice" });
  assert.equal(await allowFood.isChecked(), workingFood);
  await householdEditor.getByRole("button", { name: "Cancel", exact: true }).click();

  await page.evaluate(() => { window.__eventChanges.legacy = true; });
  await refreshFixture(page);
  await page.waitForFunction(() => !document.querySelector("#refreshButton").disabled);
  const legacyReads = await reads();
  await check("timer");
  assert.equal(await reads(), legacyReads, "old data payloads do not enable polling");
  await editHousehold.click();
  await householdEditor.locator('[data-household-section="details"] > summary').click();
  await householdNote.fill("Legacy save works");
  await householdSave.click();
  await householdEditor.waitFor({ state: "detached" });
  await household.locator(":scope > .household-expanded > [data-household-detail-key] > summary").click();
  await household.getByText("Legacy save works", { exact: true }).waitFor();
  const legacyWrite = await page.evaluate(() => window.__eventChanges.writes.at(-1));
  assert.equal(legacyWrite.name, "admin_save_household");
  assert.ok(!Object.hasOwn(legacyWrite.args.p_values, "expected_revision"));
  await selectWorkTab(page, "invites");
}

// Compare the rendered selection markers, including when the translation editor moves into Settings.
async function tabIndicator(tabs) {
 return tabs.getByRole('tab', { selected: true }).evaluate(tab => {
  const style = getComputedStyle(tab), marker = getComputedStyle(tab, '::after');
  return {
   underline: marker.content === 'none' ? null : marker.height,
   border: style.borderTopWidth,
   radius: style.borderRadius,
  };
 });
}

// Section menus keep accessible names while their content moves into separate cards.
async function checkSectionTabs(page, name, sharedContent) {
 const tabs = page.getByRole('tablist', { name, exact: true });
 await tabs.waitFor();
 const active = tabs.getByRole('tab', { selected: true });
 assert.equal(await active.count(), 1, name + ' has one selected tab');
 const pane = sharedContent ? page.locator(sharedContent) : page.locator('#' + await active.getAttribute('aria-controls'));
 assert.ok(await pane.isVisible(), name + ' shows the selected content');
 if (!sharedContent) {
  assert.equal(await pane.getAttribute('role'), 'tabpanel');
  assert.equal(await pane.getAttribute('aria-labelledby'), await active.getAttribute('id'));
 }
 assert.ok(await tabs.evaluate(row => !row.closest('.panel, .settings-card')), name + ' navigation is outside the card');
 const row = await tabs.boundingBox();
 const card = await pane.evaluate(node => (node.closest('.panel') || node.querySelector('.panel'))?.getBoundingClientRect());
 assert.ok(card && card.width > 0 && row.y + row.height <= card.y + 1, name + ' navigation appears above its content card');
 assert.equal(await page.locator('.section-heading:visible').count(), 0, name + ' has no repeated section heading');
}
async function run(type){const browser=await type.launch({headless:true});try{
 const page=await browser.newPage({viewport:{width:1024,height:900},hasTouch:true}),errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.addInitScript(()=>{
  localStorage.setItem('rsvp-interface-language','en');
  const start = window.setInterval.bind(window);
  window.setInterval = (callback, delay, ...args) => {
   if (delay === 30000) window.__checkAdminChanges = () => callback(...args);
   return start(callback, delay, ...args);
  };
 });
 // Keep provider scripts outside this synthetic UI test; real map links are checked separately.
 await page.route('**maps.google.com/**',route=>route.fulfill({contentType:'text/html',body:'<p>Map fixture</p>'}));
 await page.route('**/supabase.min.js',route=>route.fulfill({contentType:'text/javascript',body:mock+'\n'+extra+'\n'+changeFixture}));
 await page.route('**/functions/v1/photo-sharing',route=>route.fulfill({status:404,json:{error:'NOT_FOUND'}}));
 await page.goto('http://127.0.0.1:'+server.address().port+'/admin/');await page.locator('#adminApp:not(.hidden)').waitFor();
 await checkAdminChanges(page);
 assert.equal(await page.locator('.topbar .admin-section-menu').count(),1);assert.equal(await page.locator('.topbar .brand,#adminApp .admin-section-menu').count(),0);
 assert.deepEqual(await page.locator('.admin-section-menu > button').evaluateAll(buttons=>buttons.map(button=>button.id)),['mainSectionToggle','contentLanguagesToggle','settingsToggle']);
 assert.deepEqual(await page.locator('#adminTopActions > *').evaluateAll(buttons=>buttons.map(button=>button.id)),['adminHeaderLanguageControl','refreshButton','themeToggle','guestPreviewButton','logout']);
 assert.equal(await page.locator('.admin-heading p').count(),0);assert.match(await page.locator('#adminModeLabel').textContent(),/^Manage invitations/);
 const beforeTheme=await page.locator('html').getAttribute('data-theme');await page.locator('#themeToggle').click();assert.notEqual(await page.locator('html').getAttribute('data-theme'),beforeTheme);await page.locator('#themeToggle').click();
 if(preview&&type.name()==='webkit')await page.screenshot({path:preview+'/header-main.png',fullPage:true});
 if(preview&&type.name()==='webkit')await page.locator('.admin-main-tabs').screenshot({path:preview+'/main-menu.png'});
 assert.deepEqual(await page.locator('.admin-main-tabs [role="tab"]:visible').evaluateAll(tabs=>tabs.map(tab=>tab.dataset.tab)),['invites','events','venues','households','food','photos','other']);
 const homeIndicator = await tabIndicator(page.locator('.admin-main-tabs'));
 await page.locator('#mainPhotosTab').click();
 assert.equal(await page.locator('#mainPhotosTab').getAttribute('aria-selected'),'true');
 await page.locator('#photoReviewHost').getByText('Photo sharing is unavailable.',{exact:true}).waitFor();
 const photoTabs=page.locator('#photoReviewHost').getByRole('tablist',{name:'Photos'});
 await checkSectionTabs(page, 'Photos');
 const sectionIndicator = await tabIndicator(photoTabs);
 assert.notDeepEqual(homeIndicator, sectionIndicator, 'primary and nested tabs have distinct selection markers');
 assert.equal(await photoTabs.getByRole('tab',{selected:true,name:'Review',exact:true}).count(),1);
 assert.equal(await photoTabs.getByRole('tab',{disabled:true}).count(),2,'Albums and Comments stay visible while the service is unavailable');
 await page.locator('#settingsToggle').click();
 await page.locator('#settingsMenuPhotos').click();
 assert.equal(await page.locator('#settingsMenuPhotos').textContent(),'Photos');
 assert.equal(await page.locator('#settingsMenuPhotos').getAttribute('aria-selected'),'true');
 assert.equal(await page.locator('#photoGuestSettings').isVisible(),true);
 assert.equal(await page.locator('#photoSharingSettings').isVisible(),false);
 await page.getByRole('tab',{name:'Storage',exact:true}).click();
 assert.equal(await page.locator('#settingsMenuPhotoSharing').getAttribute('aria-selected'),'true');
 assert.equal(await page.locator('#photoGuestSettings').isVisible(),false);
 await page.locator('#photoSharingSettings').getByRole('tabpanel',{name:'Storage plan',exact:true})
  .getByText('Photo sharing is unavailable.',{exact:true}).waitFor();
 await checkSectionTabs(page, 'Storage');
 await page.locator('#mainSectionToggle').click();
 assert.equal(await page.locator('[data-tab=overview],[data-panel=overview]').count(),0,'Overview remains merged into Invites');
 await selectWorkTab(page,'venues');
 const venueTab=page.locator('[data-venue-tab="venues"]'),sessionTab=page.locator('[data-venue-tab="sessions"]');
 assert.equal(await venueTab.getAttribute('aria-selected'),'true');
 assert.ok(await page.locator('#venueLocationsPanel').isVisible());
 await checkSectionTabs(page, 'Venues & sessions');
 assert.equal(await page.locator('#venueSessionsPanel').isVisible(),false);
 await venueTab.press('ArrowRight');
 assert.equal(await sessionTab.getAttribute('aria-selected'),'true');
 assert.ok(await sessionTab.evaluate(tab=>document.activeElement===tab));
 assert.ok(await page.locator('#venueSessionsPanel').isVisible());
 await checkSectionTabs(page, 'Venues & sessions');
 assert.equal(await page.locator('#venueLocationsPanel').isVisible(),false);
 await sessionTab.press('Home');
 assert.equal(await sessionTab.getAttribute('tabindex'),'-1');
 assert.ok(await venueTab.evaluate(tab=>document.activeElement===tab));
 assert.equal(await page.locator('#newVenueForm').evaluate(node=>!!(node.closest('details').compareDocumentPosition(document.getElementById('venueList'))&Node.DOCUMENT_POSITION_FOLLOWING)),true);
 assert.equal(await page.locator('#newSessionEditor').evaluate(node=>!!(node.closest('details').compareDocumentPosition(document.getElementById('sessionsList'))&Node.DOCUMENT_POSITION_FOLLOWING)),true);
 assert.equal(await page.locator('#sessionsList .venue-map-link').count(),0);

 const venueRow=page.locator('#venueList > details').first();await venueRow.locator(':scope > summary').click();await venueRow.locator('[data-record-pencil]').click();
 assert.equal(await venueRow.getByRole('button',{name:'Translate in Languages',exact:true}).count(),0);
 await selectContentTranslation(page,'venue');
 assert.equal(await page.locator('#foodTranslationGrid [data-translation-record="venue:venue"]').count(),1);
 assert.equal(await page.locator('#foodTranslationGrid [data-translation-record="venue:venue"]').getByLabel('Name · English',{exact:true}).inputValue(),'Main hall');
 await selectWorkTab(page,'venues');
 await page.locator('#venueList > details').first().getByRole('button',{name:'Move venue down',exact:true}).click();
 await page.locator('#venueList > details').first().locator(':scope > summary').getByText('Garden',{exact:true}).waitFor();
 if(preview&&type.name()==='webkit')await page.locator('[data-panel="venues"]').screenshot({path:preview+'/venues.png'});

 await selectContentTranslation(page,'welcome');
 assert.deepEqual(await page.locator('#contentTranslationTabs button').allTextContents(),['Invitation headline','Household','Venues','Sessions','Guests','Food','Overview']);
 await checkSectionTabs(page, 'Translation categories', '#foodTranslationGrid');
 assert.deepEqual(await tabIndicator(page.locator('#contentTranslationTabs')), homeIndicator, 'Languages categories use the Home tab indicator');
 assert.equal(await page.locator('#foodTranslationGrid textarea').count(),3);
 assert.equal(await page.locator('#translationSearch').isVisible(),false);
 assert.equal(await page.locator('#settingLanguage').count(),0);
 assert.equal(await page.locator('#foodTranslationTabs').isVisible(),false);
 assert.equal(await page.locator('#wordingCategoryTabs').isVisible(),false);
 if(preview&&type.name()==='webkit'){await page.evaluate(()=>document.documentElement.dataset.theme='dark');await page.locator('[data-panel="language"]').screenshot({path:preview+'/main-language-tabs.png'});await page.screenshot({path:preview+'/header-languages.png',fullPage:true});}
 await selectContentTranslation(page,'food');assert.deepEqual(await page.locator('#foodTranslationTabs button').allTextContents(),['Food','Categories','Units']);
 await checkSectionTabs(page, 'Food translations', '#foodTranslationGrid');
 const foodCategories=page.getByRole('tablist',{name:'Food categories',exact:true});
 const categoryIndicator=await tabIndicator(foodCategories);
 assert.ok(await foodCategories.evaluate(row=>row.closest('.panel')===document.querySelector('#foodTranslationGrid').closest('.panel')),
  'food categories filter the items inside their card');
 assert.deepEqual(await tabIndicator(page.locator('#foodTranslationTabs')), sectionIndicator, 'Food translations use the nested tab indicator');
 await selectContentTranslation(page,'guests');assert.equal(await page.locator('#foodTranslationTabs').isVisible(),false);
 await openBox(page,'translations:food-interest-reply');const replies=page.locator('[data-translation-record="food-interest-reply"]');assert.equal(await replies.locator('textarea').count(),6);assert.equal(await replies.locator('output').count(),3);
 await selectWorkTab(page,'other');const task=page.locator('[data-other-id="task"]');
 const taskEditor=page.locator('.task-dialog');
 assert.equal(await task.locator('input:visible,textarea:visible').count(),0);
 await task.getByRole('button',{name:/Edit task/}).click();
 await taskEditor.locator('textarea').fill('Bring linen');assert.equal(await page.evaluate(()=>window.__otherSaves||0),0);
 if(preview&&type.name()==='webkit')await taskEditor.screenshot({path:preview+'/task-editor.png'});
 await taskEditor.getByRole('button',{name:'Save',exact:true}).click();await taskEditor.waitFor({state:'hidden'});
 assert.ok((await task.locator('.task-title').textContent()).includes('Bring linen'));
 const gap=await page.locator('.admin-main-tabs').evaluate(nav=>{const events=nav.querySelector('[data-tab=events]').getBoundingClientRect(),invites=nav.querySelector('[data-tab=invites]').getBoundingClientRect();return events.left-invites.right;});assert.ok(gap>=0&&gap<25,'Events follows Invites without an auto margin');
 const category=page.locator('[data-other-category="other"]'),empty=page.locator('[data-other-category="empty"]');
 const addCategory=page.locator('#taskCategoryAdd'),categoryPopup=page.locator('dialog[data-popup-key="task-category"]');
 assert.ok(await addCategory.isVisible());
 assert.equal(await category.locator('[data-order-boundary]').count(),0);
 await page.locator('#taskOrder').click();
 assert.equal(await category.locator(':scope > summary').getByRole('button',{name:'Move category up',exact:true}).isDisabled(),true);
 await category.locator(':scope > summary').getByRole('button',{name:'Edit category',exact:true}).click();await categoryPopup.getByRole('button',{name:'Delete category',exact:true}).click();
 assert.equal(await page.evaluate(()=>window.__categoryDeletes||0),0,'nonempty category cannot delete its items');
 assert.equal(await categoryPopup.locator('button[type=submit]').isDisabled(),true);
 await categoryPopup.locator('input:visible').fill('Event preparations');
 await categoryPopup.getByRole('button',{name:'Save',exact:true}).click();
 await category.locator('.other-category-title').getByText('Event preparations',{exact:true}).waitFor();
 await categoryPopup.waitFor({state:'detached'});
 await category.locator(':scope > summary').getByRole('button',{name:'Add task',exact:true}).click();
 await taskEditor.locator('[name=item]').fill('Bring tablecloths');
 await taskEditor.locator('textarea').fill('Use the white ones');
 await taskEditor.getByRole('button',{name:'Save',exact:true}).click();await taskEditor.waitFor({state:'hidden'});
 await empty.locator(':scope > summary').getByRole('button',{name:'Move category up',exact:true}).click();
 await page.waitForFunction(()=>document.querySelector('.other-category').dataset.otherCategory==='empty');
 assert.equal(await page.locator('.other-category').first().getAttribute('data-other-category'),'empty');
 assert.ok((await category.innerText()).includes('Bring tablecloths'),'reordering retains the saved task');
 for (const width of [320, 390]) {
   await page.setViewportSize({ width, height: 844 });
   assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, 'Other category controls fit mobile');
   const title = await category.locator('.other-category-title').boundingBox();
   const actions = await category.locator('.other-category-actions').boundingBox();
   assert.ok(actions.y >= title.y + title.height, 'Category actions have their own row');
   const buttons = await category.locator('.other-category-actions button').all();
   for (const button of [...buttons, task.locator(':scope > button')]) {
     const box = await button.boundingBox();
     assert.ok(box.width >= 36 && box.height >= 36 && box.x + box.width <= width, 'Other controls fit at touch size');
   }
 }
 await page.setViewportSize({width:1024,height:900});
 if(preview&&type.name()==='webkit')await page.locator('[data-panel="other"]').screenshot({path:preview+'/other-category-controls.png'});

 await empty.locator(':scope > summary').getByRole('button',{name:'Edit category',exact:true}).click();await categoryPopup.getByRole('button',{name:'Delete category',exact:true}).click();await page.locator('.inline-confirmation').getByRole('button',{name:'Delete category',exact:true}).click();await empty.waitFor({state:'detached'});
 await selectWorkTab(page,'food');
 await checkSectionTabs(page, 'Food');
 const foodTabs = page.locator('#foodWorkspaceTabs');
 assert.deepEqual(await foodTabs.getByRole('tab').allTextContents(), ['Food categories & items','Food Groups','Manage units','Archived records']);
 assert.deepEqual(await tabIndicator(foodTabs), sectionIndicator, 'Food uses the nested tab indicator');
 await page.locator('#foodCategoriesTab').press('End');
 await page.locator('#foodArchiveTab:focus').waitFor();
 await checkSectionTabs(page, 'Food');
 await page.locator('#foodArchiveTab').press('ArrowLeft');
 await page.locator('#foodUnitsTab:focus').press('ArrowLeft');
 await page.locator('#foodGroupsTab:focus').waitFor();
 await checkSectionTabs(page, 'Food');
 await page.locator('#foodGroupsTab').press('ArrowLeft');
 await page.locator('#foodCategoriesTab:focus').waitFor();
 await checkSectionTabs(page, 'Food');
 const item=page.locator('.food-compact-item').first();
 assert.equal(await item.evaluate(node=>node.open),false);

 assert.ok(await item.getByText('Bring chilled',{exact:true}).isVisible());
 assert.ok(await item.getByText('Private supplier note',{exact:true}).isVisible());
 if(preview&&type.name()==='webkit')await page.locator('[data-panel="food"]').screenshot({path:preview+'/collapsed-food-comments.png'});

 const foodCategory=page.locator('.food-category').first();
 await page.locator('#foodTools').getByRole('button',{name:'Add item',exact:true}).click();
 assert.equal(await page.locator('#newFoodCategory').inputValue(),'Main dishes');
 assert.ok(await page.locator('dialog:modal #addFoodForm').isVisible());
 assert.equal(await page.locator('summary').filter({hasText:'＋ Add food item'}).count(),0);
 await page.locator('#newFoodName').fill('New sample dish');
 await page.locator('#newFoodPanel-en [name=guest]').fill('Bring chilled');
 if(preview&&type.name()==='webkit')await page.locator('dialog.food-item-dialog').screenshot({path:preview+'/food-create-dialog.png'});
 await page.locator('#addFoodForm button[type=submit]').click();await page.waitForFunction(()=>window.__createdFood?.name_en==='New sample dish');
 assert.equal(await page.evaluate(()=>window.__createdFood.active),true,'New dishes are visible to guests by default');
 assert.equal(await page.evaluate(()=>window.__createdFood.notes.guest),'Bring chilled');
 await page.locator('#addFoodForm').waitFor({state:'hidden'});
 await page.locator('#foodTools').getByRole('button',{name:'Add item',exact:true}).click();await page.locator('#newFoodName').fill('Discard this draft');await page.locator('#cancelFoodCreate').click();

 await foodCategory.locator(':scope > summary').getByRole('button',{name:'Rename food category',exact:true}).click();
 const categoryEditor=page.locator('dialog.food-category-dialog');assert.equal(await categoryEditor.getByRole('button',{name:'Save',exact:true}).isDisabled(),true);
 await categoryEditor.locator('#categoryName').fill('Dinner dishes');await page.evaluate(()=>window.__failCategoryRename=true);
 await categoryEditor.getByRole('button',{name:'Save',exact:true}).click();await categoryEditor.getByText('Error · Synthetic category rename failed',{exact:true}).waitFor();
 assert.equal(await categoryEditor.locator('#categoryName').inputValue(),'Dinner dishes');
 await categoryEditor.getByRole('button',{name:'Save',exact:true}).click();await foodCategory.locator('.food-category-title').getByText('Dinner dishes',{exact:true}).waitFor();
 await categoryEditor.waitFor({state:'detached'});
 const edit=item.getByRole('button',{name:'Edit food item',exact:true});assert.ok(await edit.isVisible());
 assert.equal(await edit.evaluate(button=>!!button.closest('summary .food-header-actions')),true);
 await edit.click();assert.ok(await page.locator('dialog .food-edit-form').isVisible());
 assert.equal(await page.locator('dialog.food-item-dialog').getByRole('button',{name:'Save',exact:true}).isDisabled(),true);
 const itemForm=page.locator('dialog.food-item-dialog');
 assert.equal(await itemForm.locator('[data-food-language]').count(),0);
 assert.equal(await itemForm.getByRole('tab').count(),3);
 await itemForm.locator('#editFoodTab-de').click();
 assert.ok(await itemForm.locator('[name=guest_de]').isVisible());
 assert.equal(await itemForm.getByRole('button',{name:'Save',exact:true}).isDisabled(),true);
 if(preview&&type.name()==='webkit')await itemForm.screenshot({path:preview+'/food-language-tabs.png'});
 if(preview&&type.name()==='webkit')await page.locator('[data-panel="food"]').screenshot({path:preview+'/food-header-actions.png'});
 await page.locator('dialog.food-item-dialog [data-discard]').click();
 await page.locator('#foodUnitsTab').click();const typeManager=page.locator('#foodUnitsHost');
 assert.equal(await typeManager.locator('.type-manager-row').count(),6);
 await typeManager.getByLabel('New food unit',{exact:true}).fill('Basket(s)');
 await typeManager.getByRole('button',{name:'Add unit',exact:true}).click();await typeManager.getByText('Unit added',{exact:true}).waitFor();
 assert.equal(await typeManager.locator('.type-manager-row').count(),7);
 if(preview&&type.name()==='webkit')await typeManager.screenshot({path:preview+'/manage-food-types.png'});
 await typeManager.getByRole('button',{name:'Translate · Basket(s)',exact:true}).click();
 assert.equal(await page.locator('#foodTranslationGrid [data-translation-record="ui:Food type: Basket(s)"]').evaluate(row=>row.open),true);
 assert.equal(await page.locator('#foodTranslationGrid [data-translation-record="ui:Food type: Basket(s)"]').getByLabel('Unit · English',{exact:true}).inputValue(),'Basket(s)');
 await page.locator('#settingsToggle').click();
 await page.locator('[data-settings-tab="backups"]').click();
 await checkSectionTabs(page, 'Database');
 await page.locator('[data-settings-tab="placeholders"]').click();
 await checkSectionTabs(page, 'Placeholder categories', '.placeholder-reference-browser');
 await page.locator('[data-settings-tab="checklist"]').click();
 await checkSectionTabs(page, 'Interface');
 assert.match(await page.locator('#adminModeLabel').textContent(),/^Manage application settings and administrator access/);
 assert.ok(await page.locator('[data-preference-choices="language"]').isVisible());assert.ok(await page.locator('[data-preference-choices="appearance"]').isVisible());assert.equal(await page.locator('#languageToggle,#themeMenu,#closeSettings').count(),0);
 if(preview&&type.name()==='webkit'){await page.locator('[data-preference-choices="appearance"] [data-preference-choice="dark"]').click();await page.mouse.move(0,0);await page.screenshot({path:preview+'/settings-interface.png',fullPage:true});}
 await page.locator('[data-settings-tab="languages"]').click();
 assert.equal(await page.locator('.settings-tabs').getAttribute('role'),'tablist');
 const languageTab=page.locator('#settingsLanguageTabLanguages'), translationTab=page.locator('#settingsLanguageTabTranslations');
 await checkSectionTabs(page, 'Language');
 assert.equal(await languageTab.getAttribute('aria-selected'),'true');
 assert.equal(await page.locator('#languageRows').isVisible(),true);
 assert.equal(await page.locator('#translationEditor').isVisible(),false);
 await languageTab.press('ArrowRight');
 assert.equal(await translationTab.getAttribute('aria-selected'),'true');
 assert.equal(await page.evaluate(()=>document.activeElement.id),'settingsLanguageTabTranslations');
 await checkSectionTabs(page, 'Language');
 await checkSectionTabs(page, 'Translation languages', '#foodTranslationGrid');
 for (const row of ['#settingsLanguageTabs', '#interfaceLanguageTabs']) {
  assert.deepEqual(await tabIndicator(page.locator(row)), sectionIndicator, row + ' remains a submenu in Settings');
 }
 assert.equal(await page.locator('#languageRows').isVisible(),false);
 assert.equal(await page.locator('#contentTranslationTabs').isVisible(),false);
 assert.deepEqual(await page.locator('#interfaceLanguageTabs button').allTextContents(),['Føroyskt','English','Deutsch']);
 const categoryTabs=page.locator('#wordingCategoryTabs');assert.ok(await categoryTabs.isVisible());
 assert.deepEqual(categoryIndicator,await tabIndicator(categoryTabs),'food items and wording use the same compact category tabs');
 const counts=await categoryTabs.locator('.wording-category-count').allTextContents();assert.equal(counts.slice(1).reduce((sum,count)=>sum+Number(count),0),Number(counts[0]),'each phrase has exactly one category');
 assert.equal(await page.locator('.wording-row').count(),25);assert.equal(await page.locator('.wording-edit-form:visible').count(),0);
 // Household introductions have a single editor in Languages. Legacy venue greetings stay stored.
 if(!await page.locator('#translationSearch').isVisible())await page.locator('#translationSearchToggle').click();
 await categoryTabs.locator('[data-translation-tab="invites"]').click();
 await page.locator('#translationSearch').fill('Can you attend?');
 await page.locator('[data-wording-key="interface.messages.please_let_us_know_who_will_attend"] .wording-summary').waitFor();
 await categoryTabs.locator('[data-translation-tab="all"]').click();
 for(const phrase of ['We look forward to celebrating our day with you.', 'Im Saal']){
  await page.locator('#translationSearch').fill(phrase);
  await page.locator('#foodTranslationGrid').getByText('No matching entries.',{exact:true}).waitFor();
  await page.locator('#translationSearch').fill('');
  await page.waitForFunction(()=>document.querySelectorAll('.wording-row').length===25);
 }
 await page.getByRole('button',{name:'Next',exact:true}).click();await page.getByText(/Page 2 of/).waitFor();
 await categoryTabs.locator('[data-translation-tab="households"]').click();await page.getByText(/Page 1 of/).waitFor();
 if(!await page.locator('#translationSearch').isVisible())await page.locator('#translationSearchToggle').click();
 await page.locator('#translationSearch').fill('Households');await page.locator('[data-wording-key="interface.messages.households"]').waitFor();
 await categoryTabs.locator('[data-translation-tab="backups"]').click();await page.locator('[data-wording-key="interface.messages.backup_drafts_require_households"]').waitFor();assert.equal(await page.locator('[data-wording-key="interface.messages.households"]').count(),0);
 await page.locator('#translationSearch').fill('');await categoryTabs.locator('[data-translation-tab="all"]').click();
 await page.getByRole('combobox',{name:'Rows per page',exact:true}).selectOption('10');assert.equal(await page.locator('.wording-row').count(),10);
 let wording=await openWordingEditor(page,'de','interface.messages.households');
 await wording.locator('textarea').fill('Unfinished wording');
 await translationTab.press('Home');
 assert.equal(await languageTab.getAttribute('aria-selected'),'true');
 assert.equal(await page.locator('#translationEditor').isVisible(),false);
 await languageTab.press('End');
 assert.equal(await wording.locator('textarea').inputValue(),'Unfinished wording');
 await categoryTabs.locator('[data-translation-tab="backups"]').click();assert.equal(await page.locator('[data-wording-key="interface.messages.households"]').count(),0);
 await categoryTabs.locator('[data-translation-tab="households"]').click();assert.equal(await wording.locator('textarea').inputValue(),'Unfinished wording');
 await page.locator('#interfaceLanguageTabs [data-translation-tab="en"]').click();
 await page.locator('#interfaceLanguageTabs [data-translation-tab="de"]').click();
 wording=page.locator('[data-wording-key="interface.messages.households"]');assert.equal(await wording.locator('textarea').inputValue(),'Unfinished wording');
 const translated='Haushalte, "Familien"\nWeitere';await wording.locator('textarea').fill(translated);
 assert.equal(await page.evaluate(()=>window.__wordingSaves||0),0);
 await wording.locator('button[type="submit"]').click();await page.waitForFunction(()=>window.RSVP_I18N.t('Households',{},'de')==='Haushalte, "Familien"\nWeitere');
 await page.locator('#translationSearch').fill('');await page.waitForFunction(()=>document.querySelectorAll('.wording-row').length===10);
 await page.waitForFunction(()=>document.querySelector('.wording-row')?.dataset.wordingSource!=='Households');
 assert.equal(await page.evaluate(()=>window.__fixtures.event_content.find(c=>c.content_key==='venue:venue:welcome'&&c.language_code==='de').content_value),'Im Saal');
 await categoryTabs.locator('[data-translation-tab="all"]').click();
 if(preview&&type.name()==='webkit')await page.locator('#translationEditor').screenshot({path:preview+'/settings-wording-categories.png'});
 await languageTab.click();
 await page.getByRole('heading',{name:'Choose enabled languages',exact:true}).waitFor();
 if(preview&&type.name()==='webkit')await page.locator('.settings-page').screenshot({path:preview+'/settings-language-list.png'});
 const language=page.locator('#languageRows [data-language-code="de"]');
 assert.equal(await language.locator('button[type="submit"]').textContent(),'Save');
 const [download]=await Promise.all([page.waitForEvent('download'),page.locator('[data-editor-key="language:de"] .settings-card-heading').getByRole('button',{name:/Export CSV/}).click()]);
 assert.equal(download.suggestedFilename(),'rsvp-locales-v2-de.csv');const csv=fs.readFileSync(await download.path(),'utf8');
 const rows=parseCsv(csv);assert.deepEqual(rows[0],['format_version','catalog_version','language_code','category','key','source','translation']);assert.equal(rows[1][0],'2');assert.match(rows[1][1],/^sha256:[0-9a-f]{64}$/);assert.equal(rows.find(row=>row[5]==='Households')[6],translated);
 const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'rsvp-browser-csv-'));
 try{
  fs.mkdirSync(path.join(temporary,'locales/en'),{recursive:true});
  fs.copyFileSync('locales/aliases.json',path.join(temporary,'locales/aliases.json'));
  for(const category of ['interface','food','types'])fs.copyFileSync('locales/en/'+category+'.json',path.join(temporary,'locales/en',category+'.json'));
  importLanguageCsv(csv,temporary);
  assert.equal(JSON.parse(fs.readFileSync(path.join(temporary,'locales/de/interface.json'),'utf8')).messages.households,translated);
 }finally{fs.rmSync(temporary,{recursive:true,force:true});}
 await page.locator('#mainSectionToggle').click();await selectWorkTab(page,'food');
 await page.locator('#foodCategoriesTab').click();
 await page.evaluate(()=>{window.__fixtures.food_items[0].description_en='Keep chilled. '.repeat(40);});await refreshFixture(page);await page.waitForFunction(()=>!document.getElementById('refreshButton').disabled);
 await item.evaluate(node=>node.open=false);
 const more=page.locator('#adminFoodList .food-compact-item .comment-more').first();await more.waitFor();await more.click();assert.equal(await more.evaluate(node=>node.closest('.food-compact-item').open),false,'reading comments does not expand editor');
 assert.equal(await more.getAttribute('aria-expanded'),'true');
 await more.click();
 await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,'mobile width');
 for(const icon of await page.locator('.topbar .admin-icon-btn:visible').all()){const box=await icon.boundingBox();assert.ok(box.width>=36&&box.height>=36,'toolbar touch targets');}
 const phoneIndicator = await tabIndicator(page.locator('.admin-main-tabs'));
 await page.locator('[data-tab="language"]').click();assert.equal(await page.locator('.admin-main-tabs').isVisible(),false);assert.equal(await page.locator('#contentLanguagesToggle').getAttribute('aria-pressed'),'true');
 assert.deepEqual(await tabIndicator(page.locator('#contentTranslationTabs')), phoneIndicator, 'returning to Languages on a phone restores the primary tab indicator');
 assert.equal(await page.locator('#tabOverflowHint').isVisible(),false);
 const languageTabs=page.locator('#contentTranslationTabs');
 for(const [key,value] of [['End','coverage'],['Home','welcome']]){
  await languageTabs.getByRole('tab',{selected:true}).press(key);
  await page.waitForFunction(value=>{
   const tabs=document.querySelector('#contentTranslationTabs'),selected=tabs.querySelector('[aria-selected="true"]');
   if(selected?.dataset.translationTab!==value)return false;
   const row=tabs.getBoundingClientRect(),tab=selected.getBoundingClientRect();
   return tab.left>=row.left-1&&tab.right<=row.right+1;
  },value);
 }
 await page.locator('#mainSectionToggle').click();
 await page.locator('[data-tab=events]').click();

 await page.locator("#eventTabPlanning").click();
 const planning=page.locator('#planningConfigHost');
 const savePlanning=planning.getByRole('button',{name:'Save'});
 assert.equal(await savePlanning.isDisabled(),true);
 await planning.getByLabel('Event preset').selectOption('conference');
 await planning.getByRole('button',{name:'Use preset suggestions'}).click();
 await planning.locator('.planning-groups fieldset').nth(3).waitFor();
 await planning.locator('.planning-groups fieldset').first().getByLabel('English').fill('Renamed group');
 await savePlanning.click();
 await page.waitForFunction(()=>window.__fixtures.event_settings[0].planning_config.labels.households.en==='Bookings');
 await page.waitForFunction(()=>document.querySelector('[data-tab=households]').textContent==='Bookings');
 assert.deepEqual(await page.evaluate(()=>window.__fixtures.event_settings[0].planning_config.groups.map(g=>g.names.en)),['Renamed group','Second group','Attendees','Speakers']);
 await page.route('**/js/photo-sharing-edge.js?*',route=>route.fulfill({contentType:'text/javascript',body:''}));
 await page.goto('http://127.0.0.1:'+server.address().port+'/admin/#photo-storage-setup');
 await page.reload();
 await page.locator('#adminApp:not(.hidden)').waitFor();
 assert.equal(await page.evaluate(()=>Boolean(window.RSVP_PHOTO_SHARING)),false);
 await page.locator('#photoSharingSettings').getByText('Photo sharing is unavailable.',{exact:true}).waitFor();
 await page.locator('#mainSectionToggle').click();
 await page.locator('#mainPhotosTab').click();
 await page.locator('#photoReviewHost').getByText('Photo sharing is unavailable.',{exact:true}).waitFor();
 assert.deepEqual(errors,[]);await page.close();console.log('PASS '+type.name()+': navigation order, content tabs, Other panels, food header actions, paginated wording drafts and browser CSV-to-JSON round trip');
}finally{await browser.close();}}
(async()=>{if(preview)fs.mkdirSync(preview,{recursive:true});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));try{await run(chromium);if(process.env.RSVP_TEST_BROWSER!=='chromium')await run(webkit);}finally{server.close();}})().catch(error=>{console.error(error);process.exitCode=1;});
