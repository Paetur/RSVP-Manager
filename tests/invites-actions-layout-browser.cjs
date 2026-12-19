// Action layout uses public assets and synthetic records only.
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const { chromium } = require("playwright");
const { createPublicFoodHarness, routeSyntheticSdk } = require("./helpers/public-browser-site.cjs");
const { refreshFixture, toggleFixtureTheme, setFixtureInviteRows, ensureInviteSelection } = require("./helpers/admin-toolbar.cjs");
const { householdPopup, expandInvitedHousehold, openHouseholdPopup, closeHouseholdPopup } = require("./helpers/household-popups.cjs");
const { server, mock, extra, cleanup } = createPublicFoodHarness("invites-actions-layout");
const seed = `
 fixtures.event_settings[0].food_enabled=true;
 fixtures.event_settings[0].food_stage='interest';
 const readyHousehold=fixtures.households.find(h=>h.id===h2);
 readyHousehold.food_interest=true;
 fixtures.invitation_send_queue.push({
  id:'action-layout-earlier-sent',household_id:readyHousehold.id,channel:'manual',status:'sent',
  revision:1,created_at:'2026-11-14T12:00:00Z',updated_at:'2026-11-14T18:00:00Z',
  invitation_code_snapshot:readyHousehold.invite_code,message_body:'Earlier synthetic invitation',
 });
 fixtures.invitation_send_queue.push({
  id:'action-layout-ready',household_id:readyHousehold.id,channel:'messages',status:'ready',
  revision:1,created_at:'2026-11-15T12:00:00Z',updated_at:'2026-11-15T12:00:00Z',
  invitation_code_snapshot:readyHousehold.invite_code,message_body:'Synthetic ready invitation',
  recipient_snapshot:{contact_name:'Alex Linden',contact_type:'phone',contact_value:'+12025550111'},
 });
`;

async function refresh(page) {
 await refreshFixture(page);
 await page.waitForFunction(() => !document.getElementById('refreshButton').disabled);
}

async function assertRightmostSelection(page) {
 const aligned = await page.locator('#inviteRows .invite-household > summary').evaluateAll(rows => rows.every(row => {
  const checkbox = row.querySelector('[data-bulk-select]')?.closest('label');
  const box = row.getBoundingClientRect(), style = getComputedStyle(row);
  const inset = parseFloat(style.paddingRight) + parseFloat(style.borderRightWidth);
  return checkbox && Math.abs(checkbox.getBoundingClientRect().right - (box.right - inset)) <= 1;
 }));
 assert.equal(aligned,true,'selection labels align to the far right of every row');
}

const compactActionSelector = [
 '[data-household-popup-menu]',
 '.invite-popup-menu',
 '.invite-preview',
 '.invite-edit-household',
 '[data-invitation-popup-trigger]',
 '[data-rsvp-popup-trigger]',
].join(',');

function householdActionLabels(actions) {
 return actions.locator('[data-expanded-popup-action]').allTextContents();
}

async function expandedHouseholdGeometry(page, initialRows) {
 const host = page.locator('#inviteRows');
 const household = host.locator('[data-invite-household="22222222-2222-4222-8222-222222222222"]');
 const row = household.locator(':scope > summary');
 const expandedActions = household.locator('.invite-expanded-popup-actions');
 for (const rows of [1,2]) {
  await setFixtureInviteRows(page, rows);
  assert.equal(await host.getAttribute('data-rows'), String(rows));
  assert.equal(await row.locator(compactActionSelector).count(), 0, 'compact rows contain no household action shortcuts');
  assert.equal(await expandedActions.isVisible(), false, 'household actions are hidden while the row is collapsed');
  await expandInvitedHousehold(household);
  assert.deepEqual(await householdActionLabels(expandedActions), ['Household','Invitation','RSVP','Preview']);
  const chips = expandedActions.locator('.invite-copy-pill');
  assert.equal(await chips.count(), 4, 'expanded actions use the rounded Invites chips');
  const placement = await expandedActions.evaluate(group => {
   const buttons = [...group.querySelectorAll('[data-expanded-popup-action]')];
   const groupBox = group.getBoundingClientRect();
   const boxes = buttons.map(control => control.getBoundingClientRect());
   return {
    leftAligned: boxes[0].left <= groupBox.left + 2,
    separate: boxes.every((box,i) => !i || boxes[i-1].right <= box.left + 1 || boxes[i-1].bottom <= box.top + 1),
    within: boxes.every(box => box.left >= groupBox.left - 1 && box.right <= groupBox.right + 1),
   };
  });
  assert.deepEqual(placement, {leftAligned:true,separate:true,within:true}, 'expanded actions start at the left and fit their group');
  for (const panel of ['invitation','rsvp']) {
   const direct = expandedActions.locator(`[data-${panel}-popup-trigger]`);
   const popup = await openHouseholdPopup(page, household, panel);
   await closeHouseholdPopup(popup);
   await direct.and(page.locator(':focus')).waitFor();
   assert.equal(await household.evaluate(node=>node.open),true,'popup actions keep the household expanded');
  }
  await row.locator('.invite-compact-name').click();
  await expandedActions.waitFor({state:'hidden'});
  await ensureInviteSelection(page);
  await assertRightmostSelection(page);
  await page.locator('#inviteSelectionToggle').click();
 }
 await setFixtureInviteRows(page, initialRows);
}

async function expandedHouseholdPermissions(page) {
 const household = page.locator('#inviteRows .invite-household').first();
 const actions = await expandInvitedHousehold(household);
 const edit = actions.locator('[data-expanded-popup-action="household"]');
 const preview = actions.locator('[data-expanded-popup-action="preview"]');
 await edit.press('Enter');
 const dialog = page.locator('dialog.household-details-dialog[open]');
 await dialog.getByRole('button',{name:'Cancel',exact:true}).click();
 await dialog.waitFor({state:'hidden'});
 await edit.and(page.locator(':focus')).waitFor();
 assert.equal(await preview.getAttribute('target'), '_blank');
 const previewUrl = await household.evaluate(row=>window.RSVP.guestPreviewURL(row.dataset.inviteHousehold));
 assert.equal(await preview.getAttribute('href'), previewUrl);

 const permissions = await page.evaluate(()=>structuredClone(window.__accessPermissions));
 await page.evaluate(original=>{
  window.__accessPermissions = {...original,preset:'custom',sections:{...original.sections,households:'view'}};
 }, permissions);
 await refresh(page);
 await expandInvitedHousehold(household);
 assert.deepEqual(await householdActionLabels(actions), ['Invitation','RSVP','Preview'], 'Household requires edit access');

 await page.evaluate(original=>{
  window.__accessPermissions = {...original,preset:'custom',sections:{...original.sections,venues:'none'}};
 }, permissions);
 await refresh(page);
 await expandInvitedHousehold(household);
 assert.deepEqual(await householdActionLabels(actions), ['Household','Invitation','RSVP'], 'Preview requires view access to its guest page data');

 await page.evaluate(original=>{ window.__accessPermissions = original; }, permissions);
 await refresh(page);
 if (await household.evaluate(row=>row.open)) await household.locator(':scope > summary .invite-compact-name').click();
}

async function geometry(page) {
 const rows = page.locator('#inviteRows'), row = rows.locator('.invite-household > summary');
 assert.equal(await row.locator(compactActionSelector).count(), 0, 'the compact list has no household action shortcuts');
 assert.equal(await row.locator('.invite-create,.invite-share,.invite-row-actions').count(), 0);
 assert.equal(await page.locator('.invite-overview-heading').getByText('Actions',{exact:true}).count(), 0);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1), true, 'the compact list fits the viewport');
 await assertRightmostSelection(page);
}

async function toolbarGeometry(page, width) {
 const heading=page.locator('.invite-box-heading'), selection=heading.locator('#bulkInviteContent');
 const status=heading.locator('#bulkInviteStatus'), hint=status.locator('#bulkInviteHint');
 const select=page.locator('#inviteRows [data-bulk-select]:enabled').first();
 const mode=heading.locator('#inviteSelectionToggle');
 assert.equal(await selection.isVisible(),false,'the action strip is hidden while browsing');
 assert.equal(await hint.isVisible(),true,'unpublished guidance remains visible without a selection');
 assert.equal(await heading.locator('#inviteSearchPanel').isVisible(),false,'Search starts collapsed on every screen');
 assert.equal(await page.locator('#inviteRows [data-bulk-select-all],#inviteRows #inviteSelectionCount').count(),0,'selection controls stay hidden while browsing');
 await mode.press('Enter');
 assert.equal(await mode.getAttribute('aria-pressed'),'true');
 assert.match(await page.locator('#inviteSelectionCount').innerText(),/^0\//);
 await select.check();
 assert.equal(await selection.locator('.bulk-invite-count').innerText(),'1 selected');
 assert.deepEqual(await selection.locator('.bulk-invite-actions button').allTextContents(),['Make draft(s)','Make invitation(s)','Mark sent']);
 const result=await page.locator('[data-panel=invites]').evaluate(host=>{
  const box=selector=>host.querySelector(selector).getBoundingClientRect();
  const heading=box('.invite-box-heading'),toolbar=box('.invite-heading-toolbar'),search=box('#inviteSearchToggle');
  const title=box('.invite-heading-title'), view=box('#inviteViewOptions'), select=box('#inviteSelectionToggle');
  const tabs=box('#inviteViewTabs'), quick=box('#inviteQuickFilters'), action=box('#bulkInvitesHost');
  const group=box('#inviteQuickGrouping > summary'), sort=box('#inviteSort > summary');
  const stats=host.querySelector('#statsGrid');
  const overviewControls=['#inviteGroupTrees','#inviteSessionTree','#inviteLanguageFilter','#inviteChannelFilter'];
  return {
   adminContainsRows:document.getElementById('adminApp').contains(host.querySelector('#inviteRows')),
   statsBeforeInvites:box('#overviewPanel').bottom<=heading.top+1&&host.querySelector('#overviewPanel').contains(stats),
   titleClear:title.right<=toolbar.left+1||title.bottom<=toolbar.top+1,
   compact:Math.abs(select.top-search.top)<2&&search.left>=select.right-1&&search.left-select.right<=12,
   rightAligned:Math.abs(search.right-heading.right)<2&&search.right<=innerWidth+1,
   controlsInOrder:tabs.top>=Math.max(toolbar.bottom,view.bottom)-1&&quick.top>=tabs.bottom-1,
   choicesVisible:[group,sort,view].every(choice=>choice.width>0&&choice.left>=heading.left-1&&choice.right<=heading.right+1&&
    Math.abs(group.top-choice.top)<2&&Math.abs(group.bottom-choice.bottom)<2)&&group.right<=sort.left+1&&sort.right<=view.left+1,
   actionBelow:Math.abs(action.left-heading.left)<2&&Math.abs(action.right-heading.right)<2&&action.top>=quick.bottom-1&&box('#inviteRows').top>=action.bottom-1,
   statusBelow:box('#bulkInviteStatus').top>=box('.bulk-invite-actions').bottom-1,
   overviewControls:overviewControls.every(selector=>stats.contains(host.querySelector(selector))),
  };
 });
 assert.deepEqual(result,{adminContainsRows:true,statsBeforeInvites:true,titleClear:true,compact:true,rightAligned:true,controlsInOrder:true,choicesVisible:true,actionBelow:true,statusBelow:true,overviewControls:true},'toolbar at '+width+'px');
 const calls=await page.evaluate(()=>window.__calls.filter(({name})=>name!=='admin_guest_overview').length);
 await selection.getByRole('button',{name:'Clear',exact:true}).press('Enter');
 assert.equal(await selection.isVisible(),false,'clearing the selection closes the action strip');
 assert.match(await page.locator('#inviteSelectionCount').innerText(),/^0\//);
 assert.equal(await page.locator('#inviteRows [data-bulk-select-all]').evaluate(node=>node===document.activeElement),true);
 assert.equal(await page.evaluate(()=>window.__calls.filter(({name})=>name!=='admin_guest_overview').length),calls,'clearing the selection makes no write');
 await select.check();
 await mode.press('Enter');
 assert.equal(await mode.getAttribute('aria-pressed'),'false');
 assert.equal(await mode.evaluate(node=>node===document.activeElement),true);
 assert.equal(await page.locator('#inviteRows [data-bulk-select-all],#inviteRows #inviteSelectionCount,#inviteRows [data-bulk-select]').count(),0);
 assert.equal(await selection.isVisible(),false,'leaving selection mode clears the selected rows');
 await ensureInviteSelection(page);
 const headerGeometry=()=>heading.evaluate(node=>{
  const box=node.getBoundingClientRect();
  const rows=document.querySelector('#inviteRows').getBoundingClientRect();
  return { height:box.height, gap:rows.top-box.bottom };
 });
 const view=heading.locator('#inviteOrderMenus > details#inviteView'), button=view.locator('summary#inviteViewOptions');
 const fields=view.locator('#inviteShownFieldsHost'), before=await headerGeometry();
 assert.equal(await fields.isVisible(),false);
 await button.press('Enter');
 assert.equal(await fields.isVisible(),true,'View opens the field menu');
 assert.deepEqual(await headerGeometry(),before,'opening View leaves the list in place');
 assert.ok(await fields.evaluate(node=>{
  const bounds=node.getBoundingClientRect(), trigger=document.querySelector('#inviteViewOptions').getBoundingClientRect();
  return bounds.left>=0&&bounds.right<=innerWidth+1&&bounds.top>=trigger.bottom-1&&bounds.height>0;
 }),'View opens below its summary and fits at '+width+'px');
 assert.equal(await fields.locator('select,input[type=radio],[data-invite-done]').count(),0,'View only edits the visible fields');
 assert.equal(await heading.locator('input[name=inviteQuickRowLayout]').count(),0,'Rows is governed by the saved screen preference');
 await fields.locator('button[data-value]').first().press('Escape');
 assert.equal(await fields.isVisible(),false);
 assert.equal(await button.evaluate(node=>node===document.activeElement),true,'Escape returns focus to View');
 assert.deepEqual(await headerGeometry(),before,'closing View leaves the toolbar unchanged');
}

async function searchDisclosure(page, width) {
 const heading=page.locator('.invite-box-heading'), toggle=heading.locator('#inviteSearchToggle');
 const panel=heading.locator('#inviteSearchPanel'), search=panel.locator('#inviteSearch');
 const close=panel.locator('#inviteSearchClose');
 const rows=page.locator('#inviteRows .invite-household'), original=await rows.count();
 const measure=()=>heading.evaluate(node=>{
  const box=selector=>node.querySelector(selector).getBoundingClientRect();
  const field=box('#inviteSearch'), close=box('#inviteSearchClose'), tab=box('#inviteViewTabs');
  const heading=node.getBoundingClientRect(), icon=box('#inviteSearchToggle'), select=box('#inviteSelectionToggle');
  return {
   height:heading.height,
   searchLast:Math.abs(icon.right-heading.right)<2&&icon.left>=select.right-1&&icon.top<select.bottom&&select.top<icon.bottom,
   belowHeading:field.top>=Math.max(icon.bottom,box('h2').bottom,box('.invite-heading-toolbar').bottom)-1,
   fieldWidth:field.width,
   panelWidth:box('#inviteSearchPanel').width,
   inline:close.left>=field.right-1&&field.top<close.bottom&&close.top<field.bottom,
   clear:Math.max(field.bottom,close.bottom)<=tab.top+1,
   viewport:field.left>=0&&close.right<=innerWidth+1&&document.documentElement.scrollWidth<=innerWidth+1,
  };
 });
 assert.equal(await toggle.getAttribute('aria-controls'),'inviteSearchPanel');
 assert.equal(await toggle.getAttribute('aria-expanded'),'false');
 const initial=await measure();
 assert.equal(initial.searchLast,true,'Search starts at the far right after Select at '+width+'px');
 assert.equal(initial.panelWidth,0,'collapsed Search reserves no input space');
 await toggle.click();
 assert.equal(await search.evaluate(node=>node===document.activeElement),true);
 assert.equal(await toggle.getAttribute('aria-expanded'),'true');
 const opened=await measure();
 assert.ok(opened.searchLast&&opened.belowHeading,'Search stays at the far right and opens below the heading at '+width+'px');
 assert.ok(opened.fieldWidth>80&&opened.inline&&opened.clear&&opened.viewport,
   'Search field and close control fit at '+width+'px: '+JSON.stringify(opened));
 await heading.locator('#inviteViewOptions').press('Enter');
 for(const id of ['#inviteQuickGrouping > summary','#inviteSort > summary','#inviteViewOptions','#inviteShownFieldsHost']){
  assert.ok(await heading.locator(id).evaluate(node=>{
   const b=node.getBoundingClientRect();return b.width>0&&b.left>=0&&b.right<=innerWidth+1;
  }),id+' fits while Search is open at '+width+'px');
 }
 await heading.locator('#inviteViewOptions').click();
 assert.equal(await heading.locator('#inviteShownFieldsHost').isVisible(),false);
 assert.equal(await panel.isVisible(),true,'closing View leaves Search open');
 const filter=async()=>{
  await search.fill('synthetic no match');
  assert.equal(await rows.count(),0);
 };
 const expectCleared=async()=>{
  assert.equal(await toggle.getAttribute('aria-expanded'),'false');
  assert.equal(await search.inputValue(),'');
  assert.equal(await panel.isVisible(),false);
  assert.equal(await toggle.evaluate(node=>node===document.activeElement),true,'clearing Search restores focus');
  assert.equal(await rows.count(),original,'clearing Search restores the original rows');
  assert.deepEqual(await measure(),initial,'clearing Search restores the initial geometry');
 };
 await filter(); await close.click(); await expectCleared();
 await toggle.press('Enter');
 await filter(); await search.press('Escape'); await expectCleared();
 await toggle.click(); await filter(); await toggle.click(); await expectCleared();
}

async function groupingChoices(page) {
 const grouping=page.locator('#inviteQuickGrouping'), button=grouping.locator(':scope > summary');
 const closed=async()=>{
  assert.equal(await grouping.evaluate(menu=>menu.open),false);
  assert.equal(await button.evaluate(node=>node===document.activeElement),true,'closing Group by restores focus');
 };
 const rows=page.locator('#inviteRows');
 const selected=rows.locator('[data-bulk-select]:checked');
 const guestId=await page.evaluate(()=>{
  const id=crypto.randomUUID();
  fixtures.guests.push({id,household_id:h3,first_name:'Synthetic'});
  return id;
 });
 await refresh(page);
 await rows.locator('[data-bulk-select]:enabled').first().check();
 const state=()=>page.evaluate(()=>({
  saved:window.RSVP_ADMIN_PREFERENCES.invitesGrouping,
  writes:window.__calls.filter(({name})=>name!=='admin_guest_overview').length,
 }));
 const before=await state();
 await button.press('Enter');
 assert.equal(await grouping.getByRole('radio',{name:'Relational',exact:true}).isChecked(),true);
 await grouping.getByRole('radio',{name:'Format',exact:true}).click();
 await closed();
 assert.equal(await button.locator('strong').textContent(),'Format');
 assert.ok(await rows.locator('[data-invite-service]').count()>0,'choosing Service groups the visible households immediately');
 assert.equal(await selected.count(),1,'grouping preserves the selected household');
 await button.press('Enter');
 await grouping.getByRole('radio',{name:'Format',exact:true}).press('ArrowRight');
 await closed();
 assert.equal(await grouping.locator('input:checked').inputValue(),'none');
 assert.equal(await button.locator('strong').textContent(),'None','keyboard selection updates the closed summary');
 assert.equal(await rows.locator('.invite-overview-group').count(),0,'None shows a single list');
 assert.deepEqual(await rows.locator('.invite-compact-name').allTextContents(),['Example child','Example hill family'],
  'ungrouped households default to name order despite the opposite saved order');
 assert.deepEqual(await state(),before,'toolbar grouping is a view choice and performs no writes');
 await button.press('Enter');
 await grouping.getByRole('radio',{name:'None',exact:true}).press('Escape');
 await closed();
 await refresh(page);
 assert.equal(await rows.locator('.invite-overview-group').count(),0,'data refresh preserves the current grouping');
 assert.equal(await button.locator('strong').textContent(),'None');
 await button.press('Enter');
 await grouping.getByRole('radio',{name:'Relational',exact:true}).click();
 await closed();
 assert.ok(await rows.locator('[data-relation-group-id]').count()>0);
 const fields=page.locator('#inviteShownFieldsHost');
 assert.equal(await fields.isVisible(),false,'grouping is independent of Shown fields');
 await page.locator('#inviteViewOptions').click();
 assert.equal(await fields.isVisible(),true);
 await page.locator('#inviteMoreFilters').press('Enter');
 assert.equal(await fields.isVisible(),false,'opening Filters closes View');
 await page.locator('#inviteFiltersPanel [data-invite-done]').press('Escape');
 await page.locator('#bulkInviteContent').getByRole('button',{name:'Clear',exact:true}).click();
 await page.evaluate(id=>{fixtures.guests=fixtures.guests.filter(guest=>guest.id!==id);},guestId);
 await refresh(page);
}

async function rowsGeometry(page) {
 const rows=page.locator('#inviteRows');
 const screen=await rows.getAttribute('data-screen'), phone=screen==='phone';
 const expandedFood=page.viewportSize().width<=1024;
 assert.equal(await rows.getAttribute('data-rows'),'1','fixture selects the one-row presentation');
 // Live guest counts can refresh independently of these layout controls.
 const state=()=>page.evaluate(()=>({
  shown:[...document.querySelectorAll('#inviteShownFieldsHost [aria-pressed="true"]')].map(n=>n.dataset.value),
  selected:[...document.querySelectorAll('#inviteRows [data-bulk-select]:checked')].map(n=>n.dataset.bulkSelect),
  calls:window.__calls.filter(({name})=>name!=='admin_guest_overview').length,
 }));
 const fields=page.locator('#inviteShownFieldsHost'), options=page.locator('#inviteViewOptions');
 const toggle=async key=>{if(!await fields.isVisible())await options.click();await fields.locator('[data-value="'+key+'"]').click();await page.keyboard.press('Escape');};
 const optionalColumns=['reply'];
 const availableColumns=phone?['householdInfo','serviceInfo','reply']:optionalColumns;
 const before=await state();
 await setFixtureInviteRows(page,2);
 assert.equal(await rows.getAttribute('data-rows'),'2','the selected screen preference changes the rendered row layout');
 const result=await page.locator('#inviteRows').evaluate(host=>{
  const row=host.querySelector('.invite-household > summary'),primary=row.querySelector('.invite-overview-identity'),name=primary.querySelector('.invite-compact-name'),meta=primary.querySelector('.invite-household-meta'),contact=row.querySelector('.invite-overview-service-info .invite-copy-recipient');
  const labels=[...host.querySelectorAll('.invite-overview-heading > span')].map(n=>n.textContent);
  return {inline:!!meta&&!!contact,below:!!meta&&meta.getBoundingClientRect().top>=name.getBoundingClientRect().bottom-1,
   extraColumns:[...row.children].filter(n=>n.matches('.invite-overview-household-info,.invite-overview-recipient')).length,
   headings:labels,pageFits:document.documentElement.scrollWidth<=innerWidth+1,
   fontMatches:getComputedStyle(row.querySelector('.invite-overview-reply')).fontSize===getComputedStyle(name).fontSize};
 });
 assert.equal(result.inline,!phone,'two-row Tablet and Desktop show household details and a Contact control');
 assert.equal(result.below,!phone,'household information sits beneath its name on larger screens');
 assert.equal(result.extraColumns,0,'two rows has no separate secondary detail cells');
 assert.ok(!result.headings.some(label=>['Household info','Recipient','Format'].includes(label)),'no duplicate name or format column');
 assert.equal(result.headings.includes('Contact'),!phone);
 assert.equal(result.pageFits,true,'two-row presentation remains within the viewport');
 assert.equal(result.fontMatches,true,'RSVP font size matches the household row text');
 const twoState=await state();
 assert.deepEqual(twoState.shown,optionalColumns,'choosing two rows enables the saved RSVP column');
 assert.deepEqual(await fields.locator('button[data-value]').evaluateAll(nodes=>nodes.map(node=>node.dataset.value)),availableColumns,'two-row View offers the allowed columns for its screen');
 assert.deepEqual({...twoState,shown:before.shown},before,'two rows preserves selection and backend call history');
 const food=rows.locator(expandedFood?'[data-invite-field=food] .invite-food-interest':'summary .invite-food-interest');
 assert.equal((await food.allTextContents()).filter(value=>value==='Yes').length,1,'the saved food answer appears once in its own field');
 await assertRightmostSelection(page);
 const ready=rows.locator('[data-invite-household="22222222-2222-4222-8222-222222222222"] > summary');
 const format=ready.locator('.invite-overview-delivery .invite-delivery-format');
 assert.equal(await format.innerText(),'Photo & Text','a newer ready invitation replaces the prior send date with its format');
 assert.equal(await ready.locator('.invite-delivery-time:visible').count(),0);
 assert.ok(await format.evaluate(node=>node.getBoundingClientRect().top>=node.parentElement.querySelector('.invite-copy-options').getBoundingClientRect().bottom-1),
  'the format sits below the Invitation and Text actions');
 if(!phone) assert.equal(await ready.locator('.invite-copy-recipient').innerText(),'Alex Linden');
 if(phone) {
  await toggle('householdInfo');
  await toggle('serviceInfo');
  assert.ok(await rows.locator('.invite-overview-identity .invite-household-meta').count()>0,'Phone can opt into Household info below the household name');
  assert.equal(await ready.locator('.invite-phone-extras .invite-copy-recipient').innerText(),'Alex Linden','Phone can opt into the Contact column');
  await assertRightmostSelection(page);
  await toggle('householdInfo');
  await toggle('serviceInfo');
 }
 await toggle('reply');
 assert.equal(await page.locator('#inviteRows .invite-household > summary > .invite-overview-reply').count(),0,'RSVP disappears when hidden');
 assert.equal((await food.allTextContents()).filter(value=>value==='Yes').length,1,'hiding RSVP keeps the separate Food status');
 const required=phone?['.invite-overview-identity','.invite-overview-delivery .invite-copy-invitation']:['.invite-overview-identity .invite-household-meta','.invite-overview-service-info .invite-copy-recipient','.invite-overview-delivery .invite-copy-invitation'];
 for(const selector of required)assert.ok(await page.locator('#inviteRows '+selector).count()>0,'required fields remain visible: '+selector);
 await refresh(page);assert.equal(await rows.getAttribute('data-rows'),'2','ordinary data refresh preserves the chosen row presentation');
 assert.equal(await page.locator('#inviteRows .invite-household > summary > .invite-overview-reply').count(),0,'temporary optional-column choices survive data refresh');
 assert.equal(await rows.locator('.invite-overview-identity .invite-household-meta').count()>0,!phone,'data refresh preserves the selected screen layout');
 await setFixtureInviteRows(page,1);
 assert.equal(await rows.getAttribute('data-rows'),'1','returning to one row uses that screen preference');
 assert.deepEqual((await state()).shown,before.shown,'one row restores its earlier field choices instead of temporary two-row choices');
 await setFixtureInviteRows(page,2);
 assert.deepEqual((await state()).shown,optionalColumns,'each transition to two rows restores its saved optional columns');
 await setFixtureInviteRows(page,1);
 assert.deepEqual((await state()).shown,before.shown,'repeated layout switches retain the one-row choices');
 assert.equal(await format.isVisible(),false,'a single row omits the second line');
 const copy = page.locator('#inviteRows .invite-copy-options').filter({ has: page.locator('.invite-copy-text') }).first();
 assert.ok(await copy.evaluate(cell => {
  const a = cell.querySelector('.invite-copy-invitation .invite-copy-pill').getBoundingClientRect();
  const b = cell.querySelector('.invite-copy-text .invite-copy-pill').getBoundingClientRect();
  return (Math.abs(a.top - b.top) < 1 && a.right <= b.left || a.bottom <= b.top + 1) &&
   Math.max(a.right,b.right) <= cell.getBoundingClientRect().right + 1;
 }), 'Invitation and Text fit without overlapping within their cell');
 assert.equal(await rows.locator('.invite-household > summary > .invite-overview-household-info').count()>0,!phone,'one row restores enabled info columns on larger screens');
 assert.equal(await page.locator('#inviteRows .invite-overview-identity .invite-household-meta,#inviteRows .invite-overview-recipient small').count(),0);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,'one-row presentation remains within the viewport');
 const savedRows=()=>page.evaluate(()=>['phone','tablet','desktop'].map(screen=>window.RSVP_ADMIN_PREFERENCES.getInvitesProfile(screen).rows));
 const saved=await savedRows(),quickBefore=await state();
 if(!await fields.isVisible())await options.click();
 assert.equal(await fields.getByRole('radio').count(),0,'Shown fields contains no temporary row picker');
 const reply=fields.locator('button[data-value="reply"]');
 await reply.press('Space');
 await reply.press('Space');
 assert.deepEqual(await state(),quickBefore,'toggling a field twice restores the view without changing selection or writing data');
 assert.deepEqual(await savedRows(),saved,'changing visible fields never changes saved row preferences');
 await reply.press('Escape');
 assert.equal(await options.evaluate(node=>document.activeElement===node),true);
}

async function mergedInvitesGeometry(page) {
 const result=await page.locator('[data-panel=invites]').evaluate(host=>{
  const action=host.querySelector('#bulkInvitesHost');
  const buttons=[...action.querySelectorAll('.bulk-invite-actions > button')].map(n=>n.getBoundingClientRect());
  const heading=host.querySelector('#inviteRows .invite-overview-heading');
  const headerSelect=heading.querySelector('[data-bulk-select-all]').closest('label');
  const headerTarget=headerSelect.getBoundingClientRect();
  const rows=[...host.querySelectorAll('#inviteRows .invite-household > summary')];
  return {cards:host.querySelectorAll('#statsGrid .stat-card').length,rows:rows.length,
   controls:!action.querySelector('input[type=checkbox]')&&buttons.length===3,
   headerSelection:heading.lastElementChild.contains(headerSelect)&&headerTarget.width>=43.5&&headerTarget.height>=43.5,
   independent:rows.every(row=>[...row.querySelectorAll('button')].every(button=>!button.closest('label'))),
   selected:rows.every(row=>row.querySelectorAll('.invite-overview-select [data-bulk-select]').length===1),
   touch:rows.every(row=>[...row.querySelectorAll('.bulk-invite-select')].every(control=>{const b=control.getBoundingClientRect();return b.width>=43.5&&b.height>=43.5;})),
   compactCopies:rows.every(row=>[...row.querySelectorAll('.invite-copy-recipient,.invite-copy-invitation,.invite-copy-text,.invite-review-action')].every(control=>{
    const b=control.getBoundingClientRect(),pill=control.querySelector('.invite-copy-pill').getBoundingClientRect();
    const touch=matchMedia('(max-width: 700px), (pointer: coarse)').matches;
    return touch ? b.width>=43.5 && b.height>=43.5 && b.width>=pill.width && b.height>=pill.height :
     b.width>=27.5&&b.height>=27.5&&['left','top','width','height'].every(key=>Math.abs(b[key]-pill[key])<=1);
   })),
   singleContact:rows.every(row=>row.querySelectorAll('.invite-copy-recipient').length<=1&&!row.querySelector('.invite-copy-recipient .invite-delivery-format')),
   contained:rows.every(row=>{const a=row.getBoundingClientRect();return [...row.children].every(child=>{const b=child.getBoundingClientRect();return b.left>=a.left-1&&b.right<=a.right+1;});}),
   duplicate:host.querySelectorAll('.bulk-invite-row,.bulk-invite-list').length,
   outlines:[...host.querySelectorAll('#inviteRows .invite-overview-group')].every(group=>{const style=getComputedStyle(group);return parseFloat(style.borderTopWidth)>0&&parseFloat(style.borderBottomLeftRadius)>0;}),
   pageFits:document.documentElement.scrollWidth<=innerWidth+1};
 });
 assert.equal(result.cards,6,'the Overview has six cards with household and guest counts combined');assert.ok(result.rows>0);
 assert.equal(result.controls,true,'Action contains three compact buttons without scope checkboxes');
 assert.equal(result.headerSelection,true,'the rightmost heading keeps the Select all touch target');
 assert.equal(result.independent,true,'copy buttons remain outside selection labels');assert.equal(result.selected,true,'each row has one shared selection control');
 assert.equal(result.touch,true,'selection controls retain 44px targets');
 assert.equal(result.compactCopies,true,'copy hit areas follow visible chips and retain 44px touch targets');
 assert.equal(result.singleContact,true,'the contact copy action is unique and separate from the format');assert.equal(result.contained,true,'shared rows stay contained');
 assert.equal(result.outlines,true,'relational groups use their own outlined boxes');
 assert.equal(result.duplicate,0,'there is no second household list');assert.equal(result.pageFits,true,'merged Invites does not overflow');
}

(async()=>{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const browser=await chromium.launch();
 try {
  for(const width of [1024,1100,1160,1366,1440,820,512,511,390,320]){
   const page=await browser.newPage({viewport:{width,height:1050},hasTouch:width<700}),errors=[];
   page.setDefaultTimeout(10000);page.on('pageerror',error=>errors.push(error.message));
   await page.addInitScript(()=>{if(window===window.top)localStorage.setItem('rsvp-interface-language','en');});
   await routeSyntheticSdk(page,mock+'\n'+extra+'\n'+seed);
   await page.goto('http://127.0.0.1:'+server.address().port+'/admin/');
   await page.waitForFunction(()=>document.querySelector('#inviteOverviewCounts .invite-stat-row'));
   const screen=width>=1024?'desktop':width>=512?'tablet':'phone';
   assert.equal(await page.locator('#inviteRows').getAttribute('data-screen'),screen,'the exact breakpoint chooses the screen profile');
   const initialRows=2;
   const rows=page.locator('#inviteRows'), first=rows.locator('.invite-household').first();
   assert.equal(await rows.getAttribute('data-rows'),String(initialRows),'a fresh account uses the starting row count for its screen');
   assert.equal(await first.locator(':scope > summary').locator(compactActionSelector).count(),0,'fresh profiles leave actions out of compact rows');
   assert.equal(await first.locator('.invite-expanded-popup-actions').isVisible(),false);
   if([320,820,1366].includes(width))await expandedHouseholdGeometry(page,initialRows);
   if(width===1024){
    for(const [size,screen,layout] of [[1023,'tablet',2],[511,'phone',2],[512,'tablet',2],[1024,'desktop',2]]){
     await page.setViewportSize({width:size,height:1050});
     await page.waitForFunction(expected=>document.getElementById('inviteRows').dataset.screen===expected,screen);
     assert.equal(await rows.getAttribute('data-rows'),String(layout),'resizing uses the saved '+screen+' row layout');
    }
   }
   // A legacy account that selected both fields should see one copyable Contact.
   await page.evaluate(()=>{
    const shownFields=['recipient','serviceInfo','delivery','reply','food'];
    window.__fixtureInviteProfiles={
     phone:{shownFields:['delivery','reply'],twoRowColumns:['delivery','reply']},
     tablet:{shownFields},
     desktop:{shownFields},
    };
   });
   await setFixtureInviteRows(page,1);
   await toolbarGeometry(page,width);
   await searchDisclosure(page,width);
   if([390,1366].includes(width))await groupingChoices(page);
   if(width===1366){
    const theme=await page.locator('html').getAttribute('data-theme');
    await toggleFixtureTheme(page);
    await page.waitForFunction(previous=>document.documentElement.dataset.theme!==previous,theme);
    await searchDisclosure(page,width);
    await toggleFixtureTheme(page);
    await page.waitForFunction(previous=>document.documentElement.dataset.theme===previous,theme);
   }
   const fields=page.locator('#inviteShownFieldsHost');
   const options=page.locator('#inviteViewOptions');
   const field=key=>fields.locator('button[data-value='+key+']');
   const toggleField=async(key,visible)=>{
    if(!await fields.isVisible())await options.click();
    await field(key).click();
    assert.equal(await field(key).getAttribute('aria-pressed'),String(visible));
    assert.equal(await fields.isVisible(),true,'View stays open for further field changes');
   };
   if(screen==='phone') {
    await geometry(page);
    assert.deepEqual(await fields.locator('button[data-value]').evaluateAll(nodes=>nodes.map(node=>node.dataset.value)),['householdInfo','serviceInfo','reply','food']);
    assert.deepEqual(await page.locator('#inviteRows .invite-overview-heading > span:not(.invite-overview-select)').allTextContents(),['Household','Invitation','RSVP']);
    assert.equal(await page.locator('#inviteRows .invite-phone-extras').count(),0,'Phone defaults to its compact fields');
    for(const key of ['householdInfo','serviceInfo','food'])await toggleField(key,true);
    assert.deepEqual(await page.locator('#inviteRows .invite-phone-extras').first().locator('.invite-phone-field-label').allTextContents(),['Household info','Contact']);
    await toggleField('reply',false);
    assert.deepEqual(await page.locator('#inviteRows .invite-overview-heading > span:not(.invite-overview-select)').allTextContents(),['Household','Invitation']);
    assert.ok(await page.locator('#inviteRows .invite-expanded-fields [data-invite-field=food]').count()>0,'one-row phones show Food inside the expanded household');
    assert.equal(await rows.locator('summary .invite-food-interest').count(),0);
    await assertRightmostSelection(page);
    for(const key of ['householdInfo','serviceInfo','food'])await toggleField(key,false);
    await toggleField('reply',true);
    await rowsGeometry(page);
   } else {
   assert.doesNotMatch(await options.innerText(),/Household info/);
   assert.equal(await page.locator('#inviteRows .invite-overview-household-info').count(),0,'household detail starts hidden');
   assert.ok(await page.locator('#inviteRows .invite-overview-service-info .invite-copy-recipient').count()>0,'Contact is always available as the copy chip');
   assert.equal(await field('serviceInfo').count()+await field('delivery').count(),0,'required Contact and Invitation are absent from optional Shown choices');
   assert.equal(await field('lastSent').count()+await field('replyInfo').count()+await field('recipient').count(),0,'retired details are absent from View');
   assert.equal(await page.locator('#inviteRows .invite-overview-identity .invite-household-meta,#inviteRows .invite-overview-recipient small').count(),0,'primary lines no longer contain secondary details');
   await options.press('Enter');
   assert.equal(await fields.isVisible(),true);
   await field('food').press('Space');await geometry(page);
   assert.equal(await field('food').getAttribute('aria-pressed'),'false');
   assert.equal(await page.locator('#inviteRows .invite-overview-heading').getByText('Food',{exact:true}).count(),0);
   await page.keyboard.press('Escape');
   assert.equal(await fields.isVisible(),false);
   assert.equal(await options.evaluate(node=>document.activeElement===node),true);
   await refresh(page);
   assert.equal(await field('food').getAttribute('aria-pressed'),'false','refresh retains the temporary one-row Food setting');
   await toggleField('food',true);await geometry(page);
   const foodHeading=page.locator('#inviteRows .invite-overview-heading').getByText('Food',{exact:true});
   const inlineFood=width>1024;
   assert.equal(await foodHeading.count(),Number(inlineFood),'Food has its own column when there is space');
   const foodStatus=rows.locator(inlineFood?'summary .invite-food-interest':'[data-invite-field=food] .invite-food-interest');
   assert.ok((await foodStatus.allTextContents()).includes('Yes'));
   assert.doesNotMatch((await rows.locator('.invite-overview-reply').allTextContents()).join(' '),/F: Y/);
   await toggleField('reply',false);await geometry(page);
   assert.equal(await foodHeading.count(),Number(inlineFood),'hiding RSVP leaves Food in place');
   await toggleField('food',false);
   assert.equal(await fields.locator('button[aria-pressed=true]').count(),0);
   assert.deepEqual(await page.locator('#inviteRows .invite-overview-heading > span:not(.invite-overview-select)').allTextContents(),['Household','Contact','Invitation']);
   assert.equal(await page.locator('#inviteRows .invite-overview-heading > span').count(),4,'required Household, Contact, Invitation and selection remain');
   for(const key of ['reply','food'])await toggleField(key,true);
   assert.doesNotMatch(await options.innerText(),/Household info/);
   await toggleField('householdInfo',true);
   assert.equal(await fields.locator('button[aria-pressed=false]').count(),0);
   assert.deepEqual(await page.locator('#inviteRows .invite-overview-heading > span:not(.invite-overview-select)').allTextContents(),['Household','Household info','Contact','Invitation','RSVP',...(inlineFood?['Food']:[])]);
   const detailCells=await page.locator('#inviteRows .invite-household > summary').first().evaluate(row=>({household:row.querySelector('.invite-overview-household-info')?.textContent,service:row.querySelector('.invite-overview-service-info')?.textContent,order:[...row.children].map(node=>node.className)}));
   assert.match(detailCells.household,/guests?.*[A-Z]{2}/,'household details moved into their own cell');
   assert.ok(detailCells.service,'contact details are represented independently');
   assert.ok(detailCells.order.findIndex(value=>value.split(' ').includes('invite-overview-household-info'))>detailCells.order.findIndex(value=>value.split(' ').includes('invite-overview-identity')));
   await geometry(page);
   await rowsGeometry(page);
   await toggleField('householdInfo',false);
   await options.click();
   assert.equal(await fields.isVisible(),false);
   await page.evaluate(()=>{
    fixtures.event_settings[0].food_stage='selection';
    fixtures.households.find(h=>h.id===h2).food=true;
    fixtures.food_claims.push({household_id:h2,food_item_id:fixtures.food_items[0].id,quantity:2});
   });
   await refresh(page);await geometry(page);
   assert.equal(await foodHeading.count(),Number(inlineFood),'food selection retains its quantity field');
   assert.ok((await foodStatus.allTextContents()).includes('2 items'),'the claimed quantity replaces the interest answer');
   await toggleField('food',false);await geometry(page);await toggleField('food',true);await geometry(page);
   await options.click();
   }
   if(width===820)await expandedHouseholdPermissions(page);
   await page.evaluate(()=>{
    fixtures.event_settings[0].is_published=true;
    const h=fixtures.households.find(h=>h.id===h2);
    h.visit_count=2;
    fixtures.invitation_send_queue=[{id:'action-layout-draft',household_id:h.id,channel:'manual',status:'draft',revision:1,created_at:'2026-11-16T12:00:00Z',updated_at:'2026-11-16T12:00:00Z',invitation_code_snapshot:h.invite_code,recipient_snapshot:{contact_name:'Example',contact_type:'manual',contact_value:'Example'},message_body:'Synthetic invitation '+window.RSVP.invitationURL(h.invite_code)}];
   });
   await refresh(page);await geometry(page);
   const review=page.locator('#inviteRows .invite-review-action');
   assert.equal(await review.innerText(),'Seen (2)','Seen updates the draft label');
   assert.match(await review.getAttribute('aria-label'),/^Review · /,'the visited draft still announces the Review action');
   const draft=review.locator('xpath=ancestor::details[@data-invite-household]');
   assert.equal(await draft.locator(':scope > summary [data-invite-copy="invitation"], :scope > summary [data-invite-copy="message"]').count(),0);
   await review.press('Enter');
   const invitationPopup=householdPopup(page,'invitation');
   const current=invitationPopup.locator('[data-invite-delivery-submenu="drafts"] [data-delivery-id="action-layout-draft"]');
   assert.ok(await current.locator(':scope > .delivery-message').isVisible());
   const ready=invitationPopup.locator('[data-mark-delivery-ready]');
   assert.equal(await ready.evaluate(node=>node===document.activeElement),true,'Review opens the current draft and focuses Make invitation');
   assert.equal(await current.getByRole('button',{name:'Copy message',exact:true}).count(),0);
   assert.equal(await draft.locator(':scope > summary [data-bulk-select]').isChecked(),false,'opening Review does not select the household');
   await closeHouseholdPopup(invitationPopup);
   assert.equal(await review.evaluate(node=>node===document.activeElement),true,'closing Review restores focus to the draft shortcut');

   const household=page.locator('#inviteRows .invite-household').first();
   const publishedActions=await expandInvitedHousehold(household);
   assert.deepEqual(await householdActionLabels(publishedActions),['Household','Invitation','RSVP','Preview'],
    'publication keeps the expanded household actions in the same order');
   await household.locator(':scope > summary .invite-compact-name').click();
   if(width===820)await expandedHouseholdPermissions(page);
   assert.equal(await household.locator('.invite-share,.invite-create').count(),0);
   if(process.env.RSVP_INVITE_PREVIEW_DIR&&[390,820,1366].includes(width)){
    await page.evaluate(()=>{
     const base=fixtures.households.find(h=>h.id===h2);
     const samples=[['Preview email','email','preview@example.invalid','en'],['Preview Messages','messages','+1 (202) 555-0102','de'],['Preview WhatsApp','whatsapp','+1 (202) 555-0103','fo'],['Preview SMS','sms','+1 (202) 555-0104','en']];
     fixtures.invitation_send_queue=[];
     samples.forEach(([name,service,contact,language],index)=>{
      const id=index?crypto.randomUUID():base.id,guest=crypto.randomUUID(),code='MNPQRS2'+(index+2);
      const household=index?{id,household_name:name,primary_guest_id:guest,planning_group_id:base.planning_group_id,relation_group_id:base.relation_group_id,language,invite_code:code,rsvp_state:'open'}:base;
      if(index){fixtures.households.push(household);fixtures.guests.push({id:guest,household_id:id,first_name:'Synthetic',mobile:contact,preferred_contact_method:service==='messages'?null:service});}
      household.invite_code=code;
      fixtures.invitation_send_queue.push({id:crypto.randomUUID(),household_id:id,channel:service==='messages'?'sms':service,status:index%2?'draft':'ready',revision:1,created_at:'2026-11-20T12:00:00Z',updated_at:'2026-11-20T12:00:00Z',invitation_code_snapshot:code,
       recipient_snapshot:{contact_name:'Synthetic contact '+(index+1),contact_type:service==='email'?'email':'phone',contact_value:contact},message_body:'Synthetic invitation for '+name+'\n'+window.RSVP.invitationURL(code)});
     });
    });
    await refresh(page);
    fs.mkdirSync(process.env.RSVP_INVITE_PREVIEW_DIR,{recursive:true,mode:0o700});
    for(const theme of ['light','dark']){
     if(await page.locator('html').getAttribute('data-theme')!==theme)await toggleFixtureTheme(page);
     await page.waitForFunction(value=>document.documentElement.dataset.theme===value,theme);
     await page.screenshot({path:path.join(process.env.RSVP_INVITE_PREVIEW_DIR,'invites-full-'+width+'-'+theme+'.png'),fullPage:true});
     await page.locator('[data-panel=invites]').screenshot({path:path.join(process.env.RSVP_INVITE_PREVIEW_DIR,'invites-'+width+'-'+theme+'.png')});
     if(width===820&&theme==='light'){
      if(!await fields.isVisible())await options.click();
      await page.locator('[data-panel=invites]').screenshot({path:path.join(process.env.RSVP_INVITE_PREVIEW_DIR,'invites-shown-open-820.png')});
      await page.keyboard.press('Escape');
     }
    }
   }
   const manualHousehold=await page.evaluate(()=>{
    const h=fixtures.households.find(h=>h.id===h2);
    fixtures.invitation_send_queue=[{id:'manual-layout-ready',household_id:h.id,channel:'email',status:'ready',revision:1,created_at:'2026-11-20T12:00:00Z',updated_at:'2026-11-20T12:00:00Z',invitation_code_snapshot:h.invite_code,
     recipient_snapshot:{contact_name:'Synthetic layout recipient',contact_value:'a.very.long.synthetic.recipient.for.the.manual.invitation.layout@example.invalid'},
     message_body:'Synthetic layout invitation '+window.RSVP.invitationURL(h.invite_code)}];
    return h.id;
   });
   await refresh(page);
   await page.locator('[data-tab=invites]').click();
   const manualSelection=page.locator('#inviteRows [data-bulk-select="'+manualHousehold+'"]');
   await manualSelection.check();
   await mergedInvitesGeometry(page);
   if(process.env.RSVP_MANUAL_LAYOUT_SCREENSHOT_DIR&&[390,820,1366,1440].includes(width)){
    fs.mkdirSync(process.env.RSVP_MANUAL_LAYOUT_SCREENSHOT_DIR,{recursive:true,mode:0o700});
    await page.locator('#bulkInvitesHost').scrollIntoViewIfNeeded();
    await page.screenshot({path:path.join(process.env.RSVP_MANUAL_LAYOUT_SCREENSHOT_DIR,'manual-overview-'+width+'.png'),fullPage:true});
    await page.locator('#bulkInvitesHost').screenshot({path:path.join(process.env.RSVP_MANUAL_LAYOUT_SCREENSHOT_DIR,'manual-action-'+width+'.png')});
    // Select the rows that enable each action without invoking either write.
    const missingHousehold=await page.evaluate(()=>{
     const id=crypto.randomUUID(),guest=crypto.randomUUID();
     fixtures.households.push({id,household_name:'Synthetic missing draft',primary_guest_id:guest,language:'en',invite_code:'MNPQRSTU',rsvp_state:'open'});
     fixtures.guests.push({id:guest,household_id:id,first_name:'Synthetic',email:'preview@example.invalid',preferred_contact_method:'email'});
     return id;
    });
    await refresh(page);
    const action=page.locator('#bulkInvitesHost');
    const ready=page.locator('#inviteRows [data-bulk-select="'+manualHousehold+'"]');
    const missing=page.locator('#inviteRows [data-bulk-select="'+missingHousehold+'"]');
    const generate=action.getByRole('button',{name:'Make draft(s)',exact:true}),mark=action.getByRole('button',{name:'Mark sent',exact:true});
    for(const theme of ['light','dark']){
     if(await page.locator('html').getAttribute('data-theme')!==theme)await toggleFixtureTheme(page);
     await page.waitForFunction(value=>document.documentElement.dataset.theme===value,theme);
     for(const state of ['disabled','generate','mark-sent']){
      await missing.setChecked(state==='generate');
      await ready.setChecked(state==='mark-sent');
      if(state==='disabled') assert.equal(await action.isVisible(),false);
      else {
       assert.equal(await generate.isEnabled(),state==='generate','selected missing draft controls Generate availability');
       assert.equal(await mark.isEnabled(),state==='mark-sent','selected ready draft controls Mark Sent availability');
      }
      await page.locator('[data-panel=invites]').screenshot({path:path.join(process.env.RSVP_MANUAL_LAYOUT_SCREENSHOT_DIR,'manual-action-'+width+'-'+theme+'-'+state+'.png')});
     }
    }
   }
   assert.deepEqual(errors,[]);
   await page.close();
  }
  console.log('PASS Invites Overview, toolbar and Review: screen profiles, View and Search disclosure, selection mode, Overview cards, expanded household actions, draft keyboard focus, publication gates, and no overflow.');
 } finally {await browser.close();await new Promise(resolve=>server.close(resolve));cleanup();}
})().catch(error=>{console.error(error);process.exitCode=1;});
