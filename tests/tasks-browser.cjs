const {selectWorkTab}=require("./helpers/language-ui.cjs");
// Real task screens, synthetic event and administrator only.
const {chromium,webkit}=require('playwright');
const {createPublicFoodHarness,routeSyntheticSdk}=require("./helpers/public-browser-site.cjs");
const {createFoodHarness}=require("./helpers/food-browser-harness.cjs");
const {server,mock,cleanup}=process.env.RSVP_TEST_SITE_ROOT
  ? createFoodHarness("tasks",{root:process.env.RSVP_TEST_SITE_ROOT})
  : createPublicFoodHarness("tasks");
const assert=require("node:assert/strict"),path=require("node:path");
const fixture = `
fixtures.event_settings[0].default_language='en';
fixtures.households[0].household_name='Ava & Theo Bell';
fixtures.households[1].household_name='Iris Shaw';
fixtures.event_locations=[{id:'hall',name:'Harbour Hall',sort_order:1},{id:'garden',name:'Rose Garden',sort_order:2}];
fixtures.event_sessions[0].location_id='hall';
fixtures.event_sessions.push({id:'ceremony',session_key:'ceremony',name:'Ceremony',location_id:'garden',requires_rsvp:true,is_active:true,sort_order:0});
fixtures.other_categories=[{id:'venue',name:'Things to do',updated_at:'2026-10-01T12:00:00Z',sort_order:0},{id:'supplies',name:'Stuff to bring',updated_at:'2026-10-01T12:00:00Z',translations:{fo:'At hava við',de:'Mitbringen'},sort_order:1}];
fixtures.other_items=[
  ['Check the sound system','venue','ceremony',null,'Alex','in_progress','2027-02-16','high'],
  ['Arrange the chairs','venue','ceremony',h1,null,'assigned','2027-02-19','normal'],
  ['Print the seating plan','venue',s1,h2,null,'done','2027-02-15','normal'],
  ['Set out place cards','venue',s1,null,null,'open','2027-02-18','high'],
  ['Collect flowers','supplies','ceremony',h2,null,'done','2027-02-19','normal'],
  ['Pack spare candles','supplies',s1,null,null,'open',null,'low'],
].map(([item,category_id,session_id,household_id,assigned_to,status,due_date,priority],i)=>
  ({item,category_id,session_id,household_id,assigned_to,status,due_date,priority,id:'t'+i,updated_at:'2026-11-01T12:00:00Z'}));
fixtures.other_items.push({...fixtures.other_items[0],id:'old',archived_at:'2026-12-01T00:00:00Z'});
const eventState=window.__taskEvent={event:"event-1",revision:0,reads:0,loads:0};
const eventMarker=()=>eventState.event+":"+eventState.revision;
const beforeTasks=client.rpc;
client.rpc=async(name,args)=>{
 if(name==="admin_change_marker"||name==="admin_task_change_marker"){
   eventState.reads++;
   if(name==="admin_change_marker")return {data:eventMarker()};
   if(eventState.failRead){eventState.failRead=false;return {error:{message:"Offline"}};}
   const versions=rows=>Object.fromEntries(rows.map(r=>[r.id,r.updated_at]));
   const data={marker:eventMarker(),tasks:versions(fixtures.other_items),otherCategories:versions(fixtures.other_categories)};
   if(eventState.remoteTask)data.tasks.t4="newer-task";
   if(eventState.remoteCategory)data.otherCategories.supplies="newer-category";
   return {data};
 }
 const result=await beforeTasks(name,args);
 if(name==="admin_load_data"){
   eventState.loads++;
   result.data.change_marker=eventMarker();
   result.data.tasks=structuredClone(result.data.tasks);
   result.data.otherCategories=structuredClone(result.data.otherCategories);
 }
 return result;
};
const taskRpc=window.__managementRpc;
window.__managementRpc=(name,args)=>{
 if(name==='admin_save_other_category'){
   window.__categoryWrite=args;
   if(window.__failCategory){window.__failCategory=false;return {data:null,error:{message:'Try again'}};}
   const row=fixtures.other_categories.find(c=>c.id===args.p_id)||{id:'extra',sort_order:2};
   Object.assign(row,{name:args.p_name,translations:args.p_translations??row.translations,updated_at:new Date().toISOString()});
   if(!args.p_id)fixtures.other_categories.push(row);
   eventState.revision++;
   return {data:row,error:null};
 }
 if(name==='admin_save_other'){
   const row={id:args.p_id,...args.p_values,updated_at:new Date().toISOString()};
   const old=fixtures.other_items.find(t=>t.id===row.id);
   if(old)Object.assign(old,row);else fixtures.other_items.push(row);
   window.__taskWrite=row;
   eventState.revision++;
   return {data:row,error:null};
 }
 return taskRpc(name,args);
};`;
async function run(browser, language, reader = false) {
  const page = await browser.newPage({viewport:{width:1260,height:970}, colorScheme:"dark",locale:"en-GB"});
  await page.clock.setFixedTime(new Date("2027-02-18T10:00:00Z"));
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  page.setDefaultTimeout(6000);
  await page.addInitScript(lang=>localStorage.setItem("rsvp-interface-language",lang),language);
  const readonly = reader==="off" ? "fixtures.event_settings[0].other_enabled=false;" :
    reader==="denied" ? 'window.__accessPermissions.preset="custom";window.__accessPermissions.sections.other="none";' :
    reader ? 'window.__accessPermissions.preset="custom";Object.assign(window.__accessPermissions.sections,{other:"view",households:"none",venues:"none"});' : "";
  await routeSyntheticSdk(page,mock+"\n"+fixture+readonly);
  await page.goto("http://127.0.0.1:"+server.address().port+"/admin/");
  await page.waitForSelector("#inviteOverviewCounts .invite-stat-row");
  if (reader==="off" || reader==="denied") {
    assert.equal(await page.locator("#overviewTasks,[data-overview-setting=tasks]").count(),0);
    await page.close();
    return;
  }
  const refreshPrompt=page.locator("dialog.admin-change-alert");
  const checkEvent=async(expected=false)=>{
    const before=await page.evaluate(()=>({...window.__taskEvent}));
    await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
    await page.waitForFunction(n=>window.__taskEvent.reads>n,before.reads);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await refreshPrompt.isVisible(),expected,"only changes missing from this tab should prompt");
    assert.equal(await page.evaluate(()=>window.__taskEvent.loads),before.loads,"checking after a save never reloads the event");
  };
  const card=page.locator("#overviewTasks"), counts=card.locator("[data-task-filter] b");
  if (!await page.locator("#statsGrid").isVisible()) await page.locator("#inviteOverviewToggle").click();
  assert.deepEqual(await counts.allTextContents(),["1","1","2","1","2"]);
  assert.equal(await card.locator("progress").getAttribute("aria-valuetext"),"2 / 6 "+{en:"completed",de:"erledigt",fo:"lidnar"}[language]);
  if (!reader && language==="en") {
    if(process.env.TASK_SCREENSHOTS) await page.locator("#overviewPanel").screenshot({path:path.join(process.env.TASK_SCREENSHOTS,"Overview.png")});
    assert.deepEqual(await page.evaluate(() => {
      const rows = [{id:1,session_id:"a"},{id:2,venue_id:"hall"},{id:3,session_id:"b",venue_id:"hall"},{id:4}];
      return window.RSVP_ADMIN_TASKS.taskRows({tasks:rows},{id:"a",location_id:"hall"}).map(row=>row.id);
    }),[1,2]);
    for(const [key, ids] of Object.entries({overdue:["t0"],today:["t3"],unassigned:["t3","t5"],in_progress:["t0"],done:["t2","t4"]})) {
      await card.locator('[data-task-filter="'+key+'"]').click();
      assert.deepEqual(await page.locator("#otherRows .task-row").evaluateAll(rows=>rows.map(row=>row.dataset.otherId).sort()),ids);
      await page.locator("#taskProgress .task-clear").click();
      assert.equal(await page.locator("#otherRows .task-row").count(),6);
      await selectWorkTab(page,"invites");
    }
    await page.locator('[data-invite-session="ceremony"]').click();
    assert.deepEqual(await counts.allTextContents(),["1","0","0","1","1"]);
    await card.locator(".task-overview-link").click();
    assert.equal(await page.locator("#otherRows .task-row").count(),3);
    assert.match(await page.locator("#taskProgress .task-clear").innerText(),/Ceremony/);
    await selectWorkTab(page,"invites");
    await page.locator('[data-invite-session=""]').click();
  }
  await page.setViewportSize({width:375,height:810});
  const toggle=card.locator(".task-overview-toggle");
  assert.ok(await card.locator("#overviewTaskCounts").isHidden());
  await toggle.click();
  assert.ok(await card.locator("#overviewTaskCounts").isVisible());
  assert.ok(await card.evaluate(node=>node.scrollWidth<=node.clientWidth+1));
  await page.setViewportSize({width:1260,height:970});
  await card.locator(".task-overview-link").click();
  const panel=page.locator('[data-panel="other"]'), dialog=page.locator(".task-dialog");
  assert.equal(await page.locator("[data-tab=other]").innerText(),{en:"Tasks",de:"Aufgaben",fo:"Uppgávur"}[language]);
  const task = id => panel.locator('[data-other-id="'+id+'"]');
  assert.equal(await panel.locator(".task-row").count(),6);
  assert.equal(await panel.locator(".task-date .task-late").count(),1);
  assert.equal(await panel.locator("progress").getAttribute("value"),"2");
  const tabs=panel.locator("#taskCategoryTabs [role=tab]");
  assert.deepEqual(await tabs.locator("span").allTextContents(),["6","4","2"]);
  const labels={en:"Stuff to bring",de:"Mitbringen",fo:"At hava við"};
  assert.ok((await tabs.last().innerText()).includes(labels[language]));
  const choose = async (name,value) => {
    const input=page.locator('[name="'+name+'"][value="'+value+'"]');
    await input.locator("xpath=ancestor::details/summary").click();
    await input.check();
  };
  const toolbar=page.locator("#taskButtons");
  if(reader) {
    assert.equal(await toolbar.locator("#taskOrder:visible,#taskAdd:visible").count(),0);
    assert.ok(await page.locator("#taskCategoryAdd").isHidden());
  } else {
    assert.deepEqual(await toolbar.locator("button:visible").evaluateAll(bs=>bs.map(b=>b.id)),
      ["taskOrder","taskSearchToggle"]);
    const firstHeader=panel.locator(".other-category > summary").first();
    assert.equal((await firstHeader.boundingBox()).height,39,"desktop category heading matches Food");
    for(const control of [firstHeader.locator(".admin-row-icon").first(),task("t1").locator("button"),task("t1").locator("select")])
      assert.equal((await control.boundingBox()).height,29,"desktop row and category controls match Food");
    assert.equal(await task("t1").locator("strong").evaluate(el=>getComputedStyle(el).fontWeight),"600");
    const detailsHeight=(await task("t1").boundingBox()).height;
    await choose("taskDensity","compact");
    const compactHeight=(await task("t1").boundingBox()).height;
    assert.ok(compactHeight < detailsHeight && compactHeight === 34,"single-line compact row matches Food");
    await choose("taskDensity","details");
    await page.locator("#taskOrder").click();
    assert.equal(await panel.locator("[data-order-boundary]:visible").count(),4);
    await page.locator("#taskOrder").click();
    assert.equal(await panel.locator("[data-order-boundary]:visible").count(),0);
  }
  await page.locator("#taskSearchToggle").click();
  const search=page.locator("#taskSearch");
  await search.fill("Mitbringen");
  assert.equal(await panel.locator(".task-row").count(),2);
  await search.fill("sound system");
  assert.deepEqual(await tabs.locator("span").allTextContents(),["1","1","0"]);
  await search.press("Escape");
  assert.ok(await search.isHidden());
  await tabs.first().press("End");
  assert.ok(await tabs.last().evaluate(tab=>tab===document.activeElement));
  assert.equal(await tabs.last().getAttribute("aria-selected"),"true");
  assert.deepEqual(await panel.locator(".task-row").evaluateAll(rows=>rows.map(r=>r.dataset.otherId)),["t4","t5"]);
  assert.equal(await panel.locator("progress").getAttribute("max"),"2");
  assert.equal(await panel.locator(".other-category-title").count(),0);
  assert.equal(await panel.locator("#taskCategoryTools").isVisible(),!reader);
  if (!reader) {
    await page.locator("#taskCategoryTools button:visible").first().click();
    assert.equal(await dialog.locator("[name=category_id]").inputValue(),"supplies");
    await page.keyboard.press("Escape");
    await dialog.waitFor({state:"detached"});
  }
  await tabs.last().press("ArrowLeft");
  assert.ok(await task("t1").isVisible());
  if (!reader && language==="en") {
    const addCategory = page.locator("#taskCategoryAdd");
    const {width, height} = await addCategory.boundingBox();
    assert.equal(height, width, "the category plus stays square on desktop");
    await panel.locator("#taskCategoryTools").getByRole("button",{name:"Edit category"}).click();
    const editor=page.locator('dialog[data-popup-key="task-category"]');
    const field=editor.locator("input:visible");
    const lang=code=>editor.locator('[role=tab][data-language="'+code+'"]').click();
    const save=editor.locator("button[type=submit]");
    assert.ok(await save.isDisabled());
    await field.fill("Renamed draft");
    await lang("de");
    await field.fill("Aufgaben");
    await lang("en");
    assert.equal(await field.inputValue(),"Renamed draft");
    await editor.getByRole("button",{name:"Cancel",exact:true}).click();
    await editor.waitFor({state:"detached"});
    assert.ok((await tabs.nth(1).innerText()).includes("Things to do"));
    await page.setViewportSize({width:320,height:740});
    for(const control of [panel.locator("#taskCategoryTools .admin-row-icon").first(),task("t1").locator("button"),task("t1").locator("select")]){
      const target=await control.boundingBox();
      assert.ok(target.height>=44 && target.width>=44,"keep touch-sized task controls");
    }
    const mobile = await addCategory.boundingBox();
    assert.ok(mobile.width >= 44 && mobile.height === mobile.width, "keep a square touch target");
    await addCategory.click();
    assert.ok(await save.isDisabled());
    await field.fill("Transport");
    await lang("de");
    await field.fill("Fahrten");
    await lang("fo");
    await field.fill("Flutningur");
    assert.ok(await editor.evaluate(e=>e.scrollWidth<=e.clientWidth+1));
    if (process.env.TASK_SCREENSHOTS) await editor.screenshot({path:path.join(process.env.TASK_SCREENSHOTS,"Task-category-popup.png")});
    await page.evaluate(()=>window.__failCategory=true);
    await save.click();
    await editor.locator('[data-state="error"]').waitFor();
    assert.equal(await field.inputValue(),"Flutningur");
    await save.click();
    await editor.waitFor({state:"detached"});
    assert.deepEqual((await page.evaluate(()=>window.__categoryWrite)).p_translations,{de:"Fahrten",fo:"Flutningur"});
    await checkEvent();
    assert.ok((await tabs.last().innerText()).includes("Transport"));
    assert.equal(await tabs.last().getAttribute("aria-selected"),"true");
    await page.locator("#taskCategoryTools button:visible").first().click();
    assert.equal(await dialog.locator("[name=category_id]").inputValue(),"extra");
    await page.keyboard.press("Escape");
    await dialog.waitFor({state:"detached"});
    await page.setViewportSize({width:1260,height:970});
    await selectWorkTab(page,"invites");
    await card.locator(".task-overview-link").click();
    assert.equal(await tabs.first().getAttribute("aria-selected"),"true");
  } else await tabs.nth(1).press("Home");
  assert.equal(await panel.locator(".task-row").count(),6);
  if (reader) {
    assert.equal(await panel.locator(".task-row select,#taskAdd:visible").count(),0);
    await task("t1").locator("button").click();
    assert.equal(await dialog.locator("input,select,textarea").count(),0);
    assert.doesNotMatch(await dialog.innerText(),/Ava|Rose Garden/);
    await page.close();
    return;
  }
  await page.locator("#taskProgress .task-late").click();
  assert.equal(await panel.locator(".task-row").count(),1);
  await page.locator("#taskProgress .task-late").click();
  await choose("taskGroup","session");
  assert.equal(await panel.locator(".other-category").count(),2);
  await choose("taskSort","priority");
  assert.equal(await panel.locator('[data-group="session:ceremony"] .task-row').first().getAttribute("data-other-id"),"t0");
  const shot=async (selector,name)=>{
    if(process.env.TASK_SCREENSHOTS && language==="en") await page.locator(selector).screenshot({path:path.join(process.env.TASK_SCREENSHOTS,name+".png")});
  };
  await shot('[data-panel=other]',"Tasks");
  await tabs.nth(2).click();
  assert.equal(await panel.locator(".task-row").count(),2);
  await page.locator("#taskArchiveTab").click();
  assert.equal(await page.locator("#taskArchiveCount").textContent(),"1");
  assert.ok(await page.locator("#taskProgress").isHidden());
  assert.ok(await page.locator("#taskOrder").isHidden());
  assert.deepEqual((await tabs.locator("span").allTextContents()).slice(0,3),["1","1","0"]);
  assert.equal(await panel.locator(".task-row").count(),1);
  await tabs.nth(1).click();
  assert.ok(await task("old").isVisible());
  await page.locator("#taskActiveTab").click();
  await tabs.first().click();
  await choose("taskGroup","assignee");
  assert.equal(await panel.locator(".task-assignee").count(),0);
  await choose("taskGroup","venue");
  assert.equal(await panel.locator(".other-category").count(),2);
  await choose("taskGroup","status");
  await task("t0").locator("select").selectOption("done");
  await panel.locator('[data-group="status:done"] [data-other-id="t0"]').waitFor();
  await checkEvent();
  assert.equal(await panel.locator("progress").getAttribute("value"),"3");
  assert.equal(await panel.locator(".task-date .task-late").count(),0);
  assert.deepEqual(await counts.allTextContents(),["0","1","2","0","3"]);
  await choose("taskDensity","compact");
  assert.equal(await page.locator("#otherRows").getAttribute("data-density"),"compact");
  await page.setViewportSize({width:390,height:780});
  await page.waitForSelector('#otherRows[data-profile="phone"]');
  assert.equal(await page.locator("#otherRows").getAttribute("data-density"),"compact");
  await page.setViewportSize({width:1280,height:900});
  await choose("taskDensity","details");
  assert.equal(await page.locator("#otherRows").getAttribute("data-density"),"details");
  await choose("taskGroup","none");
  await task("t1").locator("button").click();
  assert.equal(await dialog.locator("[name=venue_id]").inputValue(),"garden");
  assert.ok(await dialog.locator("[name=venue_id]").isDisabled());
  assert.ok(await dialog.locator("button[type=submit]").isDisabled());
  assert.ok(await dialog.locator("h2[data-ui-action=edit] svg").isVisible());
  assert.deepEqual(await dialog.locator(".task-footer button").evaluateAll(nodes =>
    nodes.map(node => node.dataset.uiAction || "cancel")), ["archive", "cancel", "save"]);
  await shot(".task-dialog","Task-editor");
  const date=dialog.locator("[data-date-entry]");
  assert.equal(await date.inputValue(),"19/02/2027");
  await date.fill("31/02/2027");
  assert.ok(await date.evaluate(n=>!n.validity.valid));
  assert.ok(await dialog.locator("button[type=submit]").isDisabled());
  await date.fill("20/02/2027");
  assert.equal(await dialog.locator("[name=due_date]").inputValue(),"2027-02-20");
  const messages=await page.evaluate(()=>[
    window.RSVP.safeError({message:"Enter a valid due date"}),
    window.RSVP.safeError({message:"Unmapped provider error"}),
    window.RSVP_I18N.t("Archive"),window.RSVP_I18N.t("Save"),
  ]);
  assert.equal(messages[0],{en:"Enter a valid due date",de:"Gib ein gültiges Fälligkeitsdatum ein.",fo:"Áset eina gilda freist."}[language]);
  assert.equal(messages[1],"Unmapped provider error");
  assert.notEqual(messages[2],messages[3]);
  await dialog.locator("[name=session_id]").selectOption("");
  await dialog.locator("[name=venue_id]").selectOption("hall");
  await dialog.locator("[name=priority]").selectOption("low");
  await dialog.locator("[name=assignee]").selectOption({label:"Iris Shaw"});
  await dialog.locator("button[type=submit]").click();
  await dialog.waitFor({state:"detached"});
  const data=await page.evaluate(()=>window.__taskWrite);
  assert.equal(data.session_id,null);
  assert.equal(data.venue_id,"hall");
  assert.equal(data.household_id,"22222222-2222-4222-8222-222222222222");
  assert.equal(data.priority,"low");
  assert.equal(data.due_date,"2027-02-20");
  if(language==="en"){
    // A save in this tab must not mask an overlapping admin edit, even within Tasks.
    await page.evaluate(()=>{window.__taskEvent.remoteTask=true;window.__taskEvent.revision++;});
    await checkEvent(true);
    await refreshPrompt.getByText("Dismiss").click();
    await refreshPrompt.waitFor({state:"detached"});
    await checkEvent();
    await page.evaluate(()=>{window.__taskEvent.remoteTask=false;window.__taskEvent.remoteCategory=true;});
    await task("t0").locator("select").selectOption("open");
    await task("t0").locator("select[data-status=open]").waitFor();
    await checkEvent(true);
    await refreshPrompt.getByText("Dismiss").click();
    await refreshPrompt.waitFor({state:"detached"});
    await page.evaluate(()=>{window.__taskEvent.remoteCategory=false;window.__taskEvent.event="event-2";});
    await task("t0").locator("select").selectOption("done");
    await task("t0").locator("select[data-status=done]").waitFor();
    await checkEvent(true);
    await refreshPrompt.getByText("Dismiss").click();
    await refreshPrompt.waitFor({state:"detached"});
    await page.evaluate(()=>{window.__taskEvent.failRead=true;});
    await task("t0").locator("select").selectOption("open");
    await task("t0").locator("select[data-status=open]").waitFor();
    await checkEvent();
    await checkEvent();
    await page.evaluate(()=>{window.__taskEvent.event="event-3";});
    await checkEvent(true);
    await refreshPrompt.getByText("Dismiss").click();
    await refreshPrompt.waitFor({state:"detached"});
  }else await checkEvent();
  await page.setViewportSize({width:375,height:740});
  await page.waitForSelector('#otherRows[data-profile="phone"]');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await tabs.nth(2).click();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await shot('[data-panel=other]',"Task-category-phone");
  await page.locator("#taskCategoryTools button:visible").first().click();
  assert.equal(await dialog.locator("[name=category_id]").inputValue(),"supplies");
  await dialog.locator("input[name=item]").fill("Lights");
  assert.equal(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1),true);
  assert.ok(await dialog.locator("button[type=submit]").evaluate(b=>b.getBoundingClientRect().bottom<=innerHeight));
  await page.keyboard.press("Escape");
  await page.locator(".inline-confirmation").waitFor();
  const prompt=await page.locator(".inline-confirmation").innerText();
  assert.match(prompt,{en:/Discard changes/i,de:/Änderungen verwerfen/i,fo:/Vraka broytingar/i}[language]);
  assert.deepEqual(errors,[]);
  await page.close();
}
(async()=>{
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  try {
    const engines = process.env.RSVP_TEST_BROWSER ? [{chromium,webkit}[process.env.RSVP_TEST_BROWSER]] : [chromium,webkit];
    for (const engine of engines) {
      const browser=await engine.launch();
      try {
        for(const lang of ["en","de","fo"]) await run(browser,lang);
        await run(browser,"en",true);
        await run(browser,"en","off");
        await run(browser,"en","denied");
        console.log("PASS",engine.name(),"task category tabs, grouping, priorities, deadlines, saved assignments, permission and EN/DE/FO popup checks.");
      } finally { await browser.close(); }
    }
  } finally { server.close(cleanup); }
})().catch(e=>{console.error(e);process.exitCode=1;});
