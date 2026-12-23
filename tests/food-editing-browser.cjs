// Actual UI with synthetic APIs. No real account, database or invitation is contacted.
const {chromium}=require('playwright'),{mock}=require('./helpers/admin-fixture.cjs'),http=require('node:http'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=process.cwd(),out=path.join(root,'artifacts/food-editing');
const server=http.createServer((req,res)=>{let name=new URL(req.url,'http://localhost').pathname;if(name.endsWith('/'))name+='index.html';const p=path.resolve(root,'.'+name);if(!p.startsWith(root+path.sep)||!fs.existsSync(p)){res.writeHead(404);return res.end();}res.setHeader('content-type',({'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json'}[path.extname(p)]||'text/plain'));res.end(path.extname(p)==='.html'?fs.readFileSync(p,'utf8').replace(/ integrity="[^"]+"/g,''):fs.readFileSync(p));});
const extra=`
fixtures.event_settings[0].default_language='en';fixtures.event_settings[0].fallback_language='en';fixtures.event_languages=['en','fo','de'].map((language_code,sort_order)=>({language_code,display_name:language_code,enabled:true,sort_order}));
fixtures.food_categories=[{id:cat1,name:'Snacks',sort_order:1},{id:cat2,name:'Drinks',sort_order:2}];
const gid='44444444-4444-4444-8444-444444444444';
fixtures.food_items=[{id:'55555555-1111-4111-8111-111111111111',name_en:'Chips',category:'Snacks',quantity_needed:5,active:true,quantity_type:'Piece(s)',food_group_id:gid},{id:'55555555-2222-4222-8222-222222222222',name_en:'Nuts',category:'Snacks',quantity_needed:5,active:true,quantity_type:'Piece(s)',food_group_id:gid},{id:'55555555-3333-4333-8333-333333333333',name_en:'Coffee',category:'Drinks',quantity_needed:5,active:true,quantity_type:'Piece(s)'},{id:'55555555-4444-4444-8444-444444444444',name_en:'Juice',category:'Drinks',quantity_needed:5,active:true,quantity_type:'Piece(s)'}];fixtures.food_claims=[];
window.__groups=[{id:gid,name:'Chips & nuts',translations:{de:'Chips & Nüsse'},category:'Snacks',updated_at:'2026-11-11T09:00:00Z',item_ids:fixtures.food_items.slice(0,2).map(i=>i.id)}];
window.__invite={household:{id:h2,name:'Example household',language:'de',rsvp_state:'open',can_add_guests:true},guests:[{id:'66666666-6666-4666-8666-666666666666',first_name:'Alex',last_name:'Example'}],invitations:[{guest_id:'66666666-6666-4666-8666-666666666666',session_id:s1,requires_rsvp:true}]};
const earlier=client.rpc;client.rpc=async(name,args)=>{if(name==='get_public_event_v2')return {data:{event:{event_name:'Synthetic celebration',event_date:'2027-02-20',timezone:'Europe/Berlin',default_language:'de'},content:{},sessions:[{id:s1,name:'Celebration',location_id:cat1,starts_at:'2027-02-20T09:30:00Z',ends_at:'2027-02-20T18:00:00Z'}],locations:[{id:cat1,name:'Calvary Chapel HD',timezone:'Europe/Berlin',map_url:'https://maps.example.invalid/',address:'Example street'}],translations:[{content_key:'food-category:'+cat1+':name',language_code:'de',content_value:'Knabbereien'}]}};
if(name==='admin_load_data'){const r=await earlier(name,args);r.data.foodGroups=window.__groups;return r;}
if(name==='admin_save_food_group'){window.__groupSave=args;const id=args.p_id||crypto.randomUUID();for(const item of fixtures.food_items)if(args.p_item_ids.includes(item.id))item.food_group_id=id;window.__groups.push({id,name:args.p_name,translations:args.p_translations,category:args.p_category,item_ids:args.p_item_ids,updated_at:new Date().toISOString()});return {data:id};}
return earlier(name,args);};
client.functions={invoke:async(name,request)=>{const {action,args}=request.body;if(action==='get_invitation_v2')return {data:window.__invite};
if(action==='get_household_food')return {data:{items:fixtures.food_items.map(i=>({...i,claimed_total:fixtures.food_claims.filter(c=>c.food_item_id===i.id).reduce((n,c)=>n+c.quantity,0)})),claims:fixtures.food_claims,groups:window.__groups,categories:fixtures.food_categories,confirmed:!!window.__foodConfirmed}};
if(action==='add_household_guest'){window.__addRequests=window.__addRequests||[];window.__addRequests.push(args);if(!window.__invite.guests.some(g=>g.id===args.p_guest_id)){window.__invite.guests.push({id:args.p_guest_id,first_name:args.p_first_name,last_name:args.p_last_name,is_child:args.p_is_child});window.__invite.invitations.push({guest_id:args.p_guest_id,session_id:s1,requires_rsvp:true});}if(window.__failAdd){window.__failAdd=false;return {error:{message:'Synthetic lost response'}};}return {data:window.__invite};}
if(action==='set_household_food_group'){window.__groupRequests=window.__groupRequests||[];window.__groupRequests.push(args);if(window.__failGroup){window.__failGroup=false;return {error:{message:'Synthetic shortage'}};}const group=window.__groups.find(g=>g.id===args.p_group_id);fixtures.food_claims=fixtures.food_claims.filter(c=>!group.item_ids.includes(c.food_item_id));if(args.p_quantity)for(const id of group.item_ids)fixtures.food_claims.push({food_item_id:id,quantity:1});return {data:null};}
if(action==='confirm_household_food'){window.__foodConfirmed=true;return {data:null};}return {data:null};}};
`;

const editingExtra=`
window.__groups[0].translations.fo='Kips og nøtir';
const editingRpc=client.rpc;client.rpc=async(name,args)=>{
 if(name==='admin_save_food_translations'||name==='admin_save_translations'){
  if(window.__denyTranslation)return {error:{message:'Synthetic translation save denied'}};
  window.__translationSaves=(window.__translationSaves||0)+1;
  for(const c of args.p_changes){fixtures.event_content=fixtures.event_content.filter(v=>v.content_key!==c.key||v.language_code!==c.language);fixtures.event_content.push({content_key:c.key,language_code:c.language,content_value:c.value});}
  return {data:null};
 }
 return editingRpc(name,args);
};
const editingFrom=client.from;client.from=function(name){const q=editingFrom.call(client,name);if(name==='food_items')q.update=values=>({eq:async(key,value)=>{window.__foodWrites=(window.__foodWrites||0)+1;Object.assign(fixtures.food_items.find(i=>i[key]===value),values);return {error:null};}});return q;};
`;
(async()=>{fs.mkdirSync(out,{recursive:true});await new Promise(r=>server.listen(0,'127.0.0.1',r));let browser;
try{browser=await chromium.launch();const base='http://127.0.0.1:'+server.address().port;
for(const [width,hasTouch] of [[390,true],[1024,true],[1280,false]]){
 const page=await browser.newPage({viewport:{width,height:1100},hasTouch}),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.addInitScript(()=>localStorage.setItem('rsvp-interface-language','en'));await page.route('**/supabase.min.js',r=>r.fulfill({contentType:'text/javascript',body:mock+'\n'+extra+'\n'+editingExtra}));await page.goto(base+'/admin/');await page.waitForFunction(()=>document.querySelector('#inviteOverviewCounts .invite-stat-row'));await page.locator('[data-tab=food]').click();await page.locator('#foodGroupsTab').click();
 assert.equal(await page.locator('#foodAddCategory').evaluate(n=>!!n.closest('#foodCategoriesSection')),true);assert.equal(await page.locator('#foodAddGroupHost').evaluate(n=>!!n.closest('#foodGroupsSection')),true);assert.equal(await page.locator('#foodCategoriesTab').textContent(),'Food categories & items');
 assert.equal(await page.locator('summary .action-symbol,button .action-symbol').count(),0);
 const addGroup=page.locator('#foodAddGroupHost>details');await addGroup.locator('summary').click();assert.equal(await addGroup.locator('input[type=text]').count(),1,'group form has one language name');await addGroup.getByRole('button',{name:'Cancel',exact:true}).click();
 await page.locator('#foodCategoriesTab').click();
 const category=page.locator('[data-food-category-id]').first();await category.locator(':scope>summary').getByRole('button',{name:'Rename food category',exact:true}).click();const rename=page.locator('dialog.food-category-dialog');
 const categorySave=rename.getByRole('button',{name:'Save',exact:true});
 assert.ok(await categorySave.isDisabled());
 assert.equal(await rename.getByRole('button',{name:'Language',exact:true}).count(),0);
 await rename.locator('#categoryTab-de').click();
 await rename.getByRole('textbox').fill('Knabbereien');
 await rename.locator('#categoryTab-en').click();
 assert.equal(await rename.getByRole('textbox').inputValue(),'Snacks');
 await page.evaluate(()=>document.documentElement.dataset.theme='dark');
 await rename.screenshot({path:path.join(out,'category-editor-'+width+'.png')});
 await page.evaluate(()=>window.__denyTranslation=true);
 await categorySave.click();
 await rename.getByText(/Synthetic translation save denied/).waitFor();
 await rename.locator('#categoryTab-de').click();
 assert.equal(await rename.getByRole('textbox').inputValue(),'Knabbereien');
 await page.evaluate(()=>window.__denyTranslation=false);
 await categorySave.click();
 await rename.waitFor({state:'detached'});
 await category.locator(':scope>summary').getByRole('button',{name:'Rename food category',exact:true}).click();
 await rename.locator('#categoryTab-de').click();
 assert.equal(await rename.getByRole('textbox').inputValue(),'Knabbereien');
 await rename.getByRole('button',{name:'Cancel',exact:true}).click();
 const item=category.locator('.food-compact-item').first();assert.equal(await item.getByRole('button',{name:'Move to category',exact:true}).count(),0);await item.getByRole('button',{name:'Edit food item',exact:true}).click();let form=page.locator('dialog .food-edit-form');assert.equal(await form.locator('select[name=category]').count(),1);await form.locator('select[name=category]').selectOption('Drinks');assert.equal(await page.evaluate(()=>window.__foodWrites||0),0);await form.getByRole('button',{name:'Cancel',exact:true}).click();await item.getByRole('button',{name:'Edit food item',exact:true}).click();assert.equal(await form.locator('select[name=category]').inputValue(),'Snacks');
 await form.locator('input[name=name_en]').fill('Unsaved chips');await form.locator('select[name=category]').selectOption('Drinks');
 assert.equal(await form.locator('[data-food-language]').count(),0);
 await form.locator('#editFoodTab-de').click();
 await form.locator('[name=name_de]').fill('Kartoffelchips');
 await form.locator('#editFoodTab-en').click();
 assert.equal(await form.locator('input[name=name_en]').inputValue(),'Unsaved chips');assert.equal(await form.locator('select[name=category]').inputValue(),'Drinks');assert.equal(await form.locator('button[type=submit]').isEnabled(),true,'restored item draft stays saveable');
 const unitLayout=await form.evaluate(f=>{
   const box=n=>n.getBoundingClientRect();
   const select=box(f.elements.namedItem('type')),pencil=box(f.querySelector('.food-type-tools button'));
   const name=box(f.elements.namedItem('name_en')),unit=box(f.querySelector('.food-unit-control'));
   return {
     gap:pencil.left-select.right,right:pencil.right,limit:unit.right,nameRight:name.right,
     width:pencil.width,height:pencil.height,selectHeight:select.height,
     centerOffset:(pencil.top+pencil.bottom-select.top-select.bottom)/2,
   };
 });
 assert.ok(Math.abs(unitLayout.gap-8)<1,JSON.stringify(unitLayout));
 assert.ok(unitLayout.right<=unitLayout.limit+1,JSON.stringify(unitLayout));
 assert.ok(unitLayout.right<=unitLayout.nameRight+1,JSON.stringify(unitLayout));
 // Touch sizing applies to the pencil independently of the unit field.
 const actionSize=hasTouch?36:44;
 assert.deepEqual([unitLayout.width,unitLayout.height],[actionSize,actionSize]);
 assert.equal(unitLayout.selectHeight,44);
 assert.ok(Math.abs(unitLayout.centerOffset)<1,JSON.stringify(unitLayout));
 assert.equal(await form.locator('textarea:visible').count(),2);
 assert.ok(await form.evaluate(n=>n.closest('dialog').scrollWidth<=n.closest('dialog').clientWidth+1));
 assert.equal(await form.locator('.food-guest-visibility').count(),1);
 await page.evaluate(()=>document.documentElement.dataset.theme='dark');await page.screenshot({path:path.join(out,'food-editors-'+width+'.png'),fullPage:true});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);await form.getByRole('button',{name:'Save',exact:true}).click();await page.waitForFunction(()=>window.__foodWrites===1);assert.equal(await page.evaluate(()=>window.__fixtures.food_items[0].category),'Drinks');
 await page.waitForFunction(()=>window.__fixtures.event_content.some(row=>row.language_code==='de' && row.content_value==='Kartoffelchips'));
 assert.deepEqual(errors,[]);await page.close();
}
const page=await browser.newPage();await page.addInitScript(()=>localStorage.setItem('rsvp-interface-language','de'));await page.route('**/supabase.min.js',r=>r.fulfill({contentType:'text/javascript',body:mock+'\n'+extra+'\n'+editingExtra}));await page.goto(base+'/admin/');await page.waitForFunction(()=>document.querySelector('#inviteOverviewCounts .invite-stat-row'));await page.locator('[data-tab=food]').click();await page.locator('#foodGroupsTab').click();const group=page.locator('#foodGroupsHost .food-group-admin').first();assert.equal(await group.locator('.form-reading strong').innerText(),'Chips & Nüsse');await group.getByRole('button',{name:'Bearbeiten · Chips & Nüsse',exact:true}).click();assert.equal(await group.locator('input[type=text]').count(),1);assert.equal(await group.locator('input[type=text]').inputValue(),'Chips & Nüsse');await group.locator('input[type=text]').fill('Nüsse und Chips');await group.locator('button[type=submit]').click();await page.waitForFunction(()=>!!window.__groupSave);assert.equal(await page.evaluate(()=>window.__groupSave.p_name),'Chips & nuts');assert.equal(await page.evaluate(()=>window.__groupSave.p_translations.de),'Nüsse und Chips');assert.equal(await page.evaluate(()=>window.__groupSave.p_translations.fo),'Kips og nøtir');
console.log('PASS Food editors: Add order/labels, separate panels, selected-language group names, saved category dropdown, category language tabs and item translations, failed-save drafts, reload preservation and mobile/iPad dark layouts');
}finally{if(browser)await browser.close();await new Promise(r=>server.close(r));}})().catch(e=>{console.error(e);process.exitCode=1;});
