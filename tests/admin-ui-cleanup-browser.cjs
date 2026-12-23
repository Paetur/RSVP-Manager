// Synthetic UI acceptance and previews only. No external database or real account changes.
const {webkit,chromium}=require('playwright'),{mock}=require('./helpers/admin-fixture.cjs');
const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=process.cwd(),out=process.env.UI_PREVIEW||path.join(root,'artifacts/admin-ui-cleanup');
const server=http.createServer((req,res)=>{let name=new URL(req.url,'http://localhost').pathname;if(name.endsWith('/'))name+='index.html';const p=path.resolve(root,'.'+name);if(!p.startsWith(root+path.sep)||!fs.existsSync(p)){res.writeHead(404);return res.end();}res.setHeader('content-type',({'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json'}[path.extname(p)]||'text/plain'));res.end(path.extname(p)==='.html'?fs.readFileSync(p,'utf8').replace(/ integrity="[^"]+"/g,''):fs.readFileSync(p));});
const extra=`fixtures.event_settings[0].default_language='en';fixtures.event_settings[0].fallback_language='en';
fixtures.event_languages=[{language_code:'fo',display_name:'Føroyskt',enabled:true,sort_order:1},{language_code:'en',display_name:'English',enabled:true,sort_order:2},{language_code:'de',display_name:'Deutsch',enabled:true,sort_order:3}];
fixtures.event_locations=[{id:'venue',name:'Garden hall',address:'12 Example Road',country_code:'DE',timezone:'Europe/Berlin',notes:'Parking behind the hall',welcome_en:'Welcome to the garden celebration.',map_url:'https://example.invalid/map',sort_order:1}];fixtures.event_sessions[0].location_id='venue';fixtures.event_sessions[0].starts_at='2027-02-20T15:00:00Z';
fixtures.food_items=[{id:'food-available',category:'Main dishes',name_en:'Garden salad',quantity_needed:4,quantity_type:'Tray(s)',active:true,sort_order:1,description_en:'Please keep chilled.'},{id:'food-full',category:'Main dishes',name_en:'Fresh bread',quantity_needed:2,quantity_type:'Batch(s)',active:true,sort_order:2},{id:'food-hidden',category:'Main dishes',name_en:'Chocolate cake',quantity_needed:3,quantity_type:'Piece(s)',active:false,sort_order:3}];fixtures.food_claims=[{household_id:h2,food_item_id:'food-full',quantity:2}];
fixtures.other_categories=[{id:'other',name:'Preparations',sort_order:1}];fixtures.other_items=[{id:'task',category_id:'other',item:'Arrange chairs',notes:'Leave the aisle clear',assigned_to:'Example helper',status:'open',sort_order:1,updated_at:'2026-11-08T10:00:00Z'}];
const oldRpc=client.rpc;client.rpc=async(name,args)=>{if(name==='admin_save_venue_with_translations'){window.__venueCalls=(window.__venueCalls||0)+1;if(window.__holdVenue)await new Promise(resolve=>window.__releaseVenue=resolve);if(window.__failVenue)return {data:null,error:{message:'Synthetic connection failure'}};Object.assign(fixtures.event_locations[0],args.p_values);return {data:'venue',error:null};}return oldRpc(name,args);};`;
(async()=>{await new Promise(r=>server.listen(0,'127.0.0.1',r));fs.mkdirSync(out,{recursive:true});const browser=await (process.env.RSVP_TEST_BROWSER==='chromium'?chromium:webkit).launch({headless:true});try{
 const page=await browser.newPage({viewport:{width:1100,height:950},hasTouch:true});const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.addInitScript(()=>localStorage.setItem('rsvp-interface-language','en'));await page.route('**/supabase.min.js',route=>route.fulfill({contentType:'text/javascript',body:mock+'\n'+extra}));
 const base='http://127.0.0.1:'+server.address().port;
 await page.route('**maps.google.com/**',r=>r.fulfill({contentType:'text/html',body:'Map fixture'}));
 await page.goto(base+'/admin/');await page.locator('#adminApp:not(.hidden)').waitFor();await page.evaluate(()=>document.documentElement.dataset.theme='dark');
 assert.equal(await page.locator('.section-current .section-icon-label').innerText(),'Home');
 assert.equal(await page.locator('[data-tab=invites]').innerText(),'Main');
 await page.locator('[data-tab=venues]').click();const venue=page.locator('#venueList>details').first();await venue.locator(':scope>summary').click();
 let form=venue.locator('form.management-form');
 await form.waitFor();
 assert.equal(await venue.locator('.form-reading').isVisible(),false);
 const save=()=>form.getByRole('button',{name:'Save',exact:true});assert.equal(await save().isEnabled(),false);
 const name=()=>form.getByLabel('Venue name',{exact:true});await name().fill('Changed draft');assert.equal(await save().isEnabled(),true);
 const summary=venue.locator(':scope>summary');
 await summary.press('Enter');
 await form.waitFor({state:'hidden'});
 await summary.press('Enter');
 await form.waitFor();
 assert.equal(await name().inputValue(),'Changed draft');
 assert.equal(await summary.evaluate(node=>node===document.activeElement),true);
 await form.getByRole('button',{name:'Cancel',exact:true}).click();assert.equal(await name().inputValue(),'Garden hall');assert.equal(await form.isVisible(),false);
 assert.match(await venue.locator('.form-reading').innerText(),/Parking behind the hall/);
 await page.screenshot({path:path.join(out,'venues-view.png'),fullPage:true});
 await venue.locator('[data-record-pencil]').click();await name().fill('Garden pavilion');await page.evaluate(()=>{window.__failVenue=true;window.__holdVenue=true;});await save().click();
 await form.locator('.form-feedback').filter({hasText:'Saving…'}).waitFor();assert.equal(await save().isEnabled(),false);
 await page.evaluate(()=>{window.__holdVenue=false;window.__releaseVenue();});await form.locator('.form-feedback[data-state=error]').waitFor();assert.equal(await name().inputValue(),'Garden pavilion');
 await page.screenshot({path:path.join(out,'venue-edit-error.png'),fullPage:true});
 await page.evaluate(()=>window.__failVenue=false);await save().click();await page.waitForFunction(()=>window.__fixtures.event_locations[0].name==='Garden pavilion');
 await page.locator('#venueList .form-feedback[data-state=saved]').waitFor({state:'attached'});form=page.locator('#venueList form.management-form');assert.equal(await form.isVisible(),false);
 await page.screenshot({path:path.join(out,'venue-edit-saved.png'),fullPage:true});
 for(const access of ['edit','view']){
   await page.evaluate(level=>{
     window.__accessPermissions.preset='custom';
     window.__accessPermissions.sections.venues=level;
   },access);
   await page.locator('#refreshButton').click();
   await page.locator('#refreshButton:enabled').waitFor();
   await page.locator('[data-panel="venues"][data-permission-edit="'+(access==='edit')+'"]').waitFor();
   for(const [tab,list] of [['venues','#venueList'],['sessions','#sessionsList']]){
     await page.locator('[data-venue-tab="'+tab+'"]').click();
     const row=page.locator(list+'>details').first();
     await row.locator(':scope>summary').press('Enter');
     if(access==='edit'){
       await row.locator('form.management-form').waitFor();
       assert.ok(await row.locator('form button[type=submit]').isDisabled());
     }else{
       await row.locator('.form-reading').waitFor();
       assert.equal(await row.locator('form.management-form,[data-record-pencil]').filter({visible:true}).count(),0);
       assert.equal(await row.locator('.record-open').count(),0);
     }
   }
 }
 await page.locator('[data-tab=food]').click();
 await page.locator('#foodCategoriesTab').click();
 const food=page.locator('#adminFoodList');
 assert.ok(await food.locator('.food-item-counter[title^="Available"]').isVisible());
 for(const [state,label] of [['fully-assigned','Fully assigned'],['hidden-dish','Hidden']]){
   const counter=food.locator('.food-item-counter.'+state);
   assert.ok(await counter.locator('svg').isVisible());
   assert.equal((await counter.locator('.sr-only').textContent()).trim(),label);
 }
 await page.screenshot({path:path.join(out,'food-states.png'),fullPage:true});
 await page.locator('#settingsToggle').click();assert.equal(await page.locator('.section-current .section-icon-label').innerText(),'Settings');
 assert.equal(await page.locator('#eventSettingsForm input:visible').count(),0);await page.screenshot({path:path.join(out,'event-settings-view.png'),fullPage:true});
 await page.locator('#contentLanguagesToggle').click();assert.equal(await page.locator('.section-current .section-icon-label').innerText(),'Languages');await page.screenshot({path:path.join(out,'language-read-view.png'),fullPage:true});
 assert.deepEqual(errors,[]);await page.close();
 console.log('PASS venue/session access, Save/Cancel/failed retry, inline feedback, food states, active labels.');
}finally{await browser.close();await new Promise(r=>server.close(r));}})().catch(e=>{console.error(e);process.exitCode=1;server.close();});
