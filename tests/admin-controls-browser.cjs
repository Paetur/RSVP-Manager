const {openInterfacePreferences,selectWorkTab}=require('./helpers/language-ui.cjs');
// Geometry regression for native disclosures; uses only synthetic administration data.
const {chromium,webkit}=require('playwright');
const {mock}=require('./helpers/admin-fixture.cjs');
const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=process.cwd();
const server=http.createServer((req,res)=>{
 let pathname=new URL(req.url,'http://localhost').pathname;if(pathname.endsWith('/'))pathname+='index.html';const file=path.resolve(root,'.'+pathname);
 if(!file.startsWith(root+path.sep)||!fs.existsSync(file)){res.writeHead(404);res.end();return;}
 res.setHeader('Content-Type',({'.html':'text/html','.js':'text/javascript','.css':'text/css'}[path.extname(file)]||'text/plain')+';charset=utf-8');res.end(path.extname(file)==='.html'?fs.readFileSync(file,'utf8').replace(/ integrity="[^"]+"/g,''):fs.readFileSync(file));
});
async function run(type){const browser=await type.launch({headless:true});try{
 const page=await browser.newPage({viewport:{width:820,height:1180}}),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.addInitScript(()=>{if(!localStorage.getItem('rsvp-interface-language'))localStorage.setItem('rsvp-interface-language','en');});
 const extra=`fixtures.other_categories=[{id:'cat-one',name:'Tasks',sort_order:0},{id:'cat-two',name:'Equipment',sort_order:1}];fixtures.other_items=Array.from({length:150},(_,i)=>({id:'task-'+i,item:'Task '+String(i).padStart(3,'0'),category_id:'cat-one',notes:'',assigned_to:'',status:'open',sort_order:i,updated_at:'2026-11-01T12:00:00Z'}));window.__reads=[];window.__otherSaves=[];const oldFrom=client.from;client.from=function(name){window.__reads.push(name);const q=oldFrom.call(this,name);if(name==='food_items')q.update=values=>({eq:async(key,value)=>{Object.assign(fixtures.food_items.find(f=>f[key]===value),values);return {error:null};}});return q;};const oldRpc=window.__managementRpc;window.__managementRpc=(name,args)=>{if(name==='admin_save_other'){window.__otherSaves.push(args);if(window.__otherFail){window.__otherFail=false;return {error:{message:'Synthetic item save failed'}};}const value={...args.p_values,id:args.p_id,updated_at:new Date().toISOString()},old=fixtures.other_items.find(r=>r.id===args.p_id);if(old)Object.assign(old,value);else fixtures.other_items.push(value);return {data:value,error:null};}if(name==='admin_save_other_category'){const row={id:crypto.randomUUID(),name:args.p_name,sort_order:2};fixtures.other_categories.push(row);return {data:row,error:null};}return oldRpc(name,args);};`;
 await page.route('**/supabase.min.js',r=>r.fulfill({contentType:'text/javascript',body:mock+'\n'+extra}));await page.goto('http://127.0.0.1:'+server.address().port+'/admin/');await page.waitForFunction(()=>document.querySelector('#inviteOverviewCounts .invite-stat-row'));
 assert.equal(await page.locator('.task-row').count(),0,'Other rows built only when opened');
 await openInterfacePreferences(page);assert.equal(await page.locator('[data-preference-choices="language"]').isVisible(),true);assert.equal(await page.locator('#languageToggle').count(),0);await page.locator('#mainSectionToggle').click();
 await selectWorkTab(page,'other');
 assert.equal(await page.locator('.task-row').count(),150);
 const line=page.locator('[data-other-id="task-0"]'),editor=page.locator('.task-dialog'),first=editor.locator('input[name=item]');
 assert.equal(await line.locator('input').count(),0,'pencil opens the editor');
 await line.getByRole('button',{name:/^Edit task/}).click();
 assert.equal(await editor.locator('[type=submit]').isDisabled(),true);
 await first.evaluate(n=>window.__firstCell=n);const reads=await page.evaluate(()=>window.__reads.length);
 await first.fill('Changed task');assert.equal(await page.evaluate(()=>window.__otherSaves.length),0);assert.equal(await page.evaluate(()=>window.__reads.length),reads);assert.equal(await first.evaluate(n=>n===window.__firstCell),true);
 assert.equal(await first.inputValue(),'Changed task');assert.equal(await first.isEnabled(),true);
 await page.keyboard.press('Escape');
 await page.locator('.inline-confirmation').getByRole('button',{name:'Cancel',exact:true}).click();
 assert.equal(await first.inputValue(),'Changed task');
 await page.evaluate(()=>window.__otherFail=true);
 await editor.getByRole('button',{name:/^Save/}).click();
 await page.waitForFunction(()=>document.querySelector('.task-error').textContent.includes('Synthetic item save failed'));
 assert.equal(await first.inputValue(),'Changed task');assert.equal(await first.isEnabled(),true);
 const beforeSave=await page.evaluate(()=>window.__reads.length);
 await editor.getByRole('button',{name:/^Save/}).click();await editor.waitFor({state:'detached'});
 assert.deepEqual(await page.evaluate(n=>window.__reads.slice(n),beforeSave),[],'saving a row needs no table refresh');
 assert.equal(await page.locator('.task-row').count(),150);
 await page.locator('[data-other-category="cat-two"] > summary').getByRole('button',{name:'Add task',exact:true}).click();
 await first.fill('New equipment');await editor.locator('textarea').fill('Bring this');
 await editor.getByRole('button',{name:/^Save/}).click();await editor.waitFor({state:'detached'});
 assert.equal(await page.locator('.task-row').count(),151);
 // WebKit can move the tab between pointer down and up when Playwright scrolls back from the last task.
 await page.locator('[data-tab="food"]').evaluate(tab=>tab.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'}));
 await selectWorkTab(page,'food');
 await page.locator('#foodCategoriesTab').click();await page.locator('#expandFood').click();assert.equal(await page.locator('#adminFoodList > .food-category').evaluateAll(ns=>ns.every(n=>n.open)),true);assert.equal(await page.locator('.food-compact-item').first().evaluate(n=>n.open),false,'Expand all leaves individual items closed');
 assert.equal(await page.locator('#expandFoodItems,#collapseFoodItems').count(),0);
 await page.locator('.food-compact-item').first().locator(':scope > summary strong').first().click();
 await page.locator('#collapseFood').click();assert.equal(await page.locator('#foodCategoriesSection').isVisible(),true,'Collapse all keeps Food categories & items visible');assert.equal(await page.locator('#adminFoodList > .food-category').evaluateAll(ns=>ns.every(n=>!n.open)),true);assert.equal(await page.locator('.food-compact-item').first().evaluate(n=>n.open),false);await page.locator('#expandFood').click();
 await page.locator('.food-compact-item').first().getByRole('button',{name:'Edit food item',exact:true}).click();const foodEditor=page.locator('dialog .food-edit-form');await foodEditor.locator('select[name=category]').selectOption('Desserts');assert.notEqual(await page.evaluate(()=>window.__fixtures.food_items[0].category),'Desserts','category remains a draft until Save');await foodEditor.getByRole('button',{name:'Save',exact:true}).click();await page.waitForFunction(()=>window.__fixtures.food_items[0].category==='Desserts');
 await openInterfacePreferences(page);await page.locator('#mainSectionToggle').click();assert.equal(await page.locator('[data-preference-choices="language"]').isVisible(),false);
 await openInterfacePreferences(page);await page.locator('[data-preference-choices="language"] [data-preference-choice="de"]').click();await Promise.all([page.waitForNavigation(),page.locator('#savePersonalPreferences').click()]);await page.waitForFunction(()=>document.querySelector('#inviteOverviewCounts .invite-stat-row'));assert.equal(await page.locator('html').getAttribute('lang'),'de');await openInterfacePreferences(page);assert.ok(await page.locator('[data-preference-choices="language"]').isVisible());
 assert.deepEqual(errors,[]);console.log('PASS '+type.name()+': categorized Tasks, popup pencil/save, retained drafts, no typing requests, scoped expansion and icon pop-ups.');
}finally{await browser.close();}}
server.listen(0,'127.0.0.1',async()=>{try{await run(chromium);if(process.env.RSVP_TEST_BROWSER!=='chromium')await run(webkit);}catch(e){console.error(e);process.exitCode=1;}finally{server.close();}});
