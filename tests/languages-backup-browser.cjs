const {openBox}=require('./helpers/local-edit-ui.cjs');
const {reopenDatabaseAfterRecovery,selectDatabaseTab}=require('./helpers/admin-toolbar.cjs');
const {openWordingEditor,selectWorkTab}=require('./helpers/language-ui.cjs');
const {chromium,webkit}=require('playwright'),{mock}=require('./helpers/admin-fixture.cjs');
const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=process.cwd();const server=http.createServer((req,res)=>{let name=new URL(req.url,'http://localhost').pathname;if(name.endsWith('/'))name+='index.html';const file=path.resolve(root,'.'+name);if(!file.startsWith(root+path.sep)||!fs.existsSync(file)){res.writeHead(404);res.end();return;}res.setHeader('Content-Type',({'.html':'text/html','.js':'text/javascript','.css':'text/css'}[path.extname(file)]||'text/plain')+';charset=utf-8');res.end(path.extname(file)==='.html'?fs.readFileSync(file,'utf8').replace(/ integrity="[^"]+"/g,''):fs.readFileSync(file));});
const extra=`
fixtures.event_languages=[{language_code:'fo',display_name:'Føroyskt',enabled:true,sort_order:1},{language_code:'en',display_name:'English',enabled:true,sort_order:2},{language_code:'de',display_name:'Deutsch',enabled:true,sort_order:3}];fixtures.event_settings[0].default_language='en';fixtures.event_settings[0].fallback_language='de';
fixtures.event_content=[{content_key:'ui:Quantity for {item}',language_code:'de',content_value:'Menge für {item}'}];
const backup={format:'rsvp-application-backup',version:3,payload:{selection:{mode:'backup',sections:['venues','households','food','other','wording'],include_logs:true},created_at:'2026-11-01T12:00:00Z',tables:{'public.event_settings':[{event_name:'Restoration example',invitation_picture_album:[{id:'synthetic-album'}]}],'public.invitation_send_queue':[{status:'draft'}]}},checksum:'synthetic'};window.__backup=backup;
const initialRpc=client.rpc;client.rpc=async(name,a={})=>{if(name==='get_language_configuration')return {data:{languages:fixtures.event_languages.filter(l=>l.enabled),default_language:fixtures.event_settings[0].default_language,fallback_language:fixtures.event_settings[0].fallback_language,translations:fixtures.event_content.filter(c=>c.content_key.startsWith('ui:'))}};
if(name==='admin_move_language'){const rows=[...fixtures.event_languages].sort((x,y)=>x.sort_order-y.sort_order||x.language_code.localeCompare(y.language_code));const index=rows.findIndex(row=>row.language_code===a.p_code);const target=index+a.p_direction;if(target>=0&&target<rows.length){[rows[index],rows[target]]=[rows[target],rows[index]];rows.forEach((row,i)=>{row.sort_order=i+1;});}return {data:null,error:null};}
if(name==='admin_save_language'){const old=fixtures.event_languages.find(l=>l.language_code===a.p_code);if(!a.p_enabled&&[fixtures.event_settings[0].default_language,fixtures.event_settings[0].fallback_language].includes(a.p_code))return {error:{message:'Choose another default and fallback before disabling this language'}};const record={language_code:a.p_code,display_name:a.p_name,enabled:a.p_enabled,sort_order:a.p_order};if(old)Object.assign(old,record);else fixtures.event_languages.push(record);return {data:null};}
if(name==='admin_set_language_preferences'){Object.assign(fixtures.event_settings[0],{default_language:a.p_default,fallback_language:a.p_fallback});return {data:null};}
if(name==='admin_save_translation'){fixtures.event_content=fixtures.event_content.filter(c=>c.content_key!==a.p_key||c.language_code!==a.p_language);if(a.p_value)fixtures.event_content.push({content_key:a.p_key,language_code:a.p_language,content_value:a.p_value});return {data:null};}
if(name==='admin_export_backup'){
 window.__exportOptions=a;
 const selection={mode:a.p_mode,sections:a.p_sections,include_logs:a.p_include_logs};
 const tables={...backup.payload.tables,'public.invitation_send_queue':a.p_mode==='backup'||a.p_sections.includes('drafts')?[{status:'draft'}]:[]};
 return {data:{...backup,payload:{...backup.payload,selection,tables}}};
}
if(name==='admin_preview_backup'){
 window.__previewOptions=a;
 if(a.p_mode==='template')window.__templateSections=a.p_sections;
 if(window.__holdBackupPreview)await new Promise(resolve=>window.__releaseBackupPreview=resolve);
 return {data:{event_name:'Restoration example',counts:{'public.households':2,'public.guests':3},can_restore:a.p_mode==='template'||!!window.__canRestore,reason:'Restore requires an empty application destination'}};
}
if(name==='admin_restore_backup'){sessionStorage.setItem('syntheticLanguageBackupRestore',JSON.stringify(a));return {data:{restored:true,is_published:false}};}return initialRpc(name,a);};
`;
async function run(type){const browser=await type.launch({headless:true});try{
 const page=await browser.newPage({viewport:{width:390,height:844}}),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.addInitScript(()=>localStorage.setItem('rsvp-interface-language','en'));
 await page.route('**/supabase.min.js',r=>r.fulfill({contentType:'text/javascript',body:mock+'\n'+extra}));
 await page.goto('http://127.0.0.1:'+server.address().port+'/admin/');await page.locator('#statsGrid .stat-card').first().waitFor({state:'attached'});
 await page.locator('#settingsToggle').click();await page.locator('[data-settings-tab="languages"]').click();
 assert.equal(await page.locator('#addLanguageForm').isVisible(),false,'Add language is an explicit closed creation section');
 await page.locator('#addLanguageForm').evaluate(n=>n.parentElement.open=true);
 await page.locator('#newLanguageCode').fill('sv');await page.locator('#newLanguageName').fill('Svenska');await page.locator('#addLanguageForm button').click();await page.waitForFunction(()=>document.querySelector('#languageDefault option[value="sv"]'));
 assert.equal(await page.locator('#languageDefault option[value="sv"]').count(),1);assert.equal(await page.locator('#interfaceLanguage option[value="sv"]').count(),1);
 assert.equal(await page.locator('#adminHeaderLanguage option[value="sv"]').textContent(),'Svenska');
 await page.locator('[data-record-pencil=language-preferences]').click();await page.locator('#languageDefault').selectOption('sv');await page.locator('#languageFallback').selectOption('de');await page.locator('#languagePreferences button[type=submit]').click();await page.waitForFunction(()=>document.querySelector('#adminMessage').textContent.includes('Language preferences saved.'),null,{timeout:5000}).catch(async error=>{console.error(await page.evaluate(()=>({notice:document.querySelector('#adminMessage').textContent,language:document.documentElement.lang,settings:window.__fixtures.event_settings,default:document.querySelector('#languageDefault').value,fallback:document.querySelector('#languageFallback').value})),errors);throw error;});
 await page.locator('#languageRows').waitFor({state:'visible'});
 await page.setViewportSize({width:1040,height:850});
 await page.locator('#languageRows [data-local-edit]').first().click();const languageRow=page.locator('#languageRows form').first();
 assert.ok(await languageRow.evaluate(row=>{
  const fields=[...row.children].filter(node=>!node.matches('.language-row-actions,.form-feedback'));
  const tops=fields.map(node=>node.getBoundingClientRect().top);
  const actions=row.querySelector('.language-row-actions').getBoundingClientRect();
  return Math.max(...tops)-Math.min(...tops)<24 && actions.top>=Math.max(...fields.map(node=>node.getBoundingClientRect().bottom))-1;
 }));
 const languageName=languageRow.locator('input:not([type=checkbox])'),originalName=await languageName.inputValue();
 assert.equal(await languageRow.locator('button[type=submit]').isDisabled(),true);
 await openBox(page,'language:'+await languageRow.getAttribute('data-language-code'));await languageName.fill('Temporary language name');assert.equal(await languageRow.locator('button[type=submit]').isDisabled(),false);
 await languageRow.getByRole('button',{name:'Cancel',exact:true}).click();assert.equal(await languageName.inputValue(),originalName);assert.equal(await languageRow.locator('button[type=submit]').isDisabled(),true);
 const firstCode=await languageRow.getAttribute('data-language-code');
 await openBox(page,'language:'+await languageRow.getAttribute('data-language-code'));await languageName.fill(originalName+' test');await languageRow.locator('button[type=submit]').click();await page.waitForFunction(code=>document.querySelector('[data-language-code="'+code+'"] .form-feedback')?.dataset.state==='saved',await languageRow.getAttribute('data-language-code'));assert.equal(await languageRow.locator('button[type=submit]').isDisabled(),true);
 await openBox(page,'language:'+await languageRow.getAttribute('data-language-code'));await languageName.fill(originalName);await languageRow.locator('button[type=submit]').click();await page.waitForFunction(code=>document.querySelector('[data-language-code="'+code+'"] .form-feedback')?.dataset.state==='saved',await languageRow.getAttribute('data-language-code'));
 await openBox(page,'language:'+await languageRow.getAttribute('data-language-code'));assert.ok(await languageRow.getByRole('button',{name:/Move language up/}).isDisabled());
 await languageRow.getByRole('button',{name:/Move language down/}).click();
 await page.waitForFunction(code=>document.querySelector('#languageRows form').dataset.languageCode!==code,firstCode);
 if(process.env.COMPACT_LANGUAGE_PREVIEW&&type.name()==='chromium')await page.locator('#languageRows').screenshot({path:process.env.COMPACT_LANGUAGE_PREVIEW+'/settings-language-arrows.png'});
 await page.setViewportSize({width:390,height:844});
 assert.ok(await page.locator('#languageRows').evaluate(node=>node.scrollWidth<=node.clientWidth+1));
 const de=page.locator('[data-language-code="de"]');await openBox(page,'language:de');await de.locator('input[type="checkbox"]').uncheck();await de.locator('button[type=submit]').click();await page.waitForFunction(()=>document.querySelector('#adminMessage').textContent.includes('fallback'));assert.equal(await page.evaluate(()=>window.__fixtures.event_languages.find(l=>l.language_code==='de').enabled),true);assert.equal(await de.locator('.form-feedback').getAttribute('data-state'),'error');await de.getByRole('button',{name:'Cancel',exact:true}).click();assert.equal(await de.locator('input[type=checkbox]').isChecked(),true);assert.equal(await de.locator('button[type=submit]').isDisabled(),true);
 const wordingRow=await openWordingEditor(page,'sv','interface.messages.households');await wordingRow.locator('textarea').fill('Hushåll');await wordingRow.locator('button[type=submit]').click();await page.waitForFunction(()=>window.RSVP_I18N.t('Households',{},'sv')==='Hushåll');
 assert.equal(await page.evaluate(()=>window.RSVP_I18N.t('Households',{},'sv')),'Hushåll');assert.equal(await page.evaluate(()=>window.RSVP_I18N.t('Quantity for {item}',{item:'Food'},'sv')),'Menge für Food');
 await page.locator('[data-settings-tab="backups"]').click();
 assert.equal(await page.locator('#backupExportMode input:checked').count(),1);
 assert.equal(await page.locator('#backupRestoreMode').count(),0);
 assert.equal(await page.locator('#backupExportSections').isVisible(),true);
 assert.equal(await page.locator('#backupExportSections > label:visible').count(),1);
 assert.equal(await page.locator('#backupExportSections #backupExportLogs').isVisible(),true);
 assert.equal(await page.locator('#backupTemplateSections').isVisible(),false);
 assert.equal(await page.locator('#backupFileType').isVisible(),false);
 await page.locator('#backupExportMode input[value="template"]').check();
 for(const width of [390,820,1440]){
  await page.setViewportSize({width,height:900});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,'backup settings fit '+width+'px');
  assert.equal(await page.locator('#backupExportSections label:visible').evaluateAll(labels=>labels.every(label=>label.querySelector('input').getBoundingClientRect().right<label.querySelector('span').getBoundingClientRect().left)),true,'checkboxes precede their labels');
  if(process.env.BACKUP_PREVIEW_DIR&&type.name()==='chromium')await page.locator('[data-settings-panel="backups"]').screenshot({path:process.env.BACKUP_PREVIEW_DIR+'/backups-'+width+'.png'});
 }
 await page.setViewportSize({width:390,height:844});
 await page.locator('#backupExportMode input[value="backup"]').check();
 await page.locator('#backupExportLogs').check();
 const downloadPromise=page.waitForEvent('download');await page.locator('#exportBackup').click();const download=await downloadPromise;const contents=JSON.parse(fs.readFileSync(await download.path(),'utf8'));assert.equal(contents.format,'rsvp-application-backup');
 assert.deepEqual(await page.evaluate(()=>window.__exportOptions),{p_mode:'backup',p_sections:['venues','households','food','other','wording'],p_include_logs:true});
 await page.locator('#backupExportMode input[value="template"]').check();
 assert.equal(await page.locator('#backupExportSections').isVisible(),true);
 assert.equal(await page.locator('#backupExportLogs').isDisabled(),true);
 assert.equal(await page.locator('#backupExportLogs').isChecked(),false);
 await page.locator('#backupExportSections input[value="food"]').uncheck();
 assert.equal(await page.locator('#backupExportSections input[value="households"]').isChecked(),true,'templates allow independent sections');
 const templateDownload=page.waitForEvent('download');await page.locator('#exportBackup').click();
 const partialDownload=await templateDownload;
 assert.match(partialDownload.suggestedFilename(),/^rsvp-template-/);
 const partial=JSON.parse(fs.readFileSync(await partialDownload.path(),'utf8'));
 assert.deepEqual(await page.evaluate(()=>window.__exportOptions),{p_mode:'template',p_sections:['venues','households','other','language_text','invitation_templates','picture_album'],p_include_logs:false});
 await page.locator('#backupExportMode input[value="template"]').click();assert.equal(await page.locator('#backupExportMode input:checked').count(),1,'a mode always remains selected');
 await page.locator('#backupExportMode input[value="backup"]').check();
 await page.locator('#backupExportLogs').check();
 await selectDatabaseTab(page,'restore');
 const restoreAction=page.locator('#restoreBackupAction'), fileType=page.locator('#backupFileType'),
   restoreLogs=page.locator('#backupRestoreLogs'), restoreSections=page.locator('#backupTemplateSections');
 const openBackup=(name,data)=>page.locator('#backupFile').setInputFiles({
  name,mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data)),
 });
 const detectBackup=async(label)=>{
  await page.waitForFunction(text=>document.querySelector('#backupFileType').textContent.trim()===text,label);
  await page.locator('#restoreBackupAction:enabled').waitFor();
 };
 await openBackup('test-backup.json',contents);
 await detectBackup('Full backup detected');
 assert.equal(await restoreAction.textContent(),'Validate backup');
 assert.equal(await restoreLogs.isVisible(),true);
 assert.equal(await restoreLogs.isChecked(),true);
 await restoreAction.click();
 await page.waitForFunction(()=>document.querySelector('#backupPreview').textContent.includes('empty application'));
 assert.equal(await restoreAction.textContent(),'Validate backup','a failed preview cannot approve restoration');
 await page.evaluate(()=>window.__canRestore=true);
 await restoreAction.click();
 await page.waitForFunction(()=>document.querySelector('#backupPreview').textContent.includes('rehearsal passed'));
 assert.equal(await restoreAction.textContent(),'Restore backup');
 await restoreLogs.uncheck();
 assert.equal(await restoreAction.textContent(),'Validate backup','changing activity-log selection invalidates validation');
 await restoreAction.click();
 await page.waitForFunction(()=>document.querySelector('#backupPreview').textContent.includes('rehearsal passed'));
 assert.equal(await page.evaluate(()=>window.__previewOptions.p_include_logs),false);

 await openBackup('test-planning.json',partial);
 await detectBackup('Partial backup detected');
 assert.equal(await restoreAction.textContent(),'Validate backup','a new file invalidates validation');
 assert.equal(await restoreSections.locator('input[value="drafts"]').isVisible(),false,'draft controls stay hidden when the file omits drafts');
 assert.equal(await restoreSections.locator('input[value="food"]').isVisible(),false);
 assert.equal(await restoreLogs.isVisible(),false);
 await restoreAction.click();
 await page.waitForFunction(()=>window.__templateSections);
 await page.waitForFunction(()=>document.querySelector('#backupPreview').textContent.includes('rehearsal passed'));
 assert.deepEqual(await page.evaluate(()=>window.__templateSections),['venues','households','other','language_text','invitation_templates','picture_album']);
 assert.equal(await restoreLogs.isVisible(),false);
 assert.equal(await page.evaluate(()=>window.__previewOptions.p_include_logs),false,'Partial restore never includes logs');
 await restoreSections.locator('input[value="venues"]').uncheck();
 await page.evaluate(()=>window.__holdBackupPreview=true);
 await restoreAction.click();await page.waitForFunction(()=>window.__releaseBackupPreview);
 await restoreSections.locator('input[value="other"]').uncheck();
 await page.evaluate(()=>{window.__holdBackupPreview=false;window.__releaseBackupPreview();});
 await page.locator('#restoreBackupAction:enabled').waitFor();
 assert.equal(await restoreAction.textContent(),'Validate backup','late validation cannot approve a changed selection');
 await restoreAction.click();
 await page.waitForFunction(()=>document.querySelector('#backupPreview').textContent.includes('rehearsal passed'));
 assert.equal(await page.evaluate(()=>window.__previewOptions.p_include_logs),false);
 assert.equal(await page.evaluate(()=>window.__previewOptions.p_sections.includes('other')),false);
 const withoutLogs={...contents,payload:{...contents.payload,selection:{...contents.payload.selection,include_logs:false}}};
 await openBackup('without-logs.json',withoutLogs);
 await detectBackup('Full backup detected');
 assert.equal(await restoreSections.isVisible(),false,'a Full file without logs has no selectable sections');
 assert.equal(await restoreLogs.isVisible(),false);
 await restoreAction.click();
 await page.waitForFunction(()=>document.querySelector('#backupPreview').textContent.includes('rehearsal passed'));
 assert.deepEqual(await page.evaluate(()=>window.__previewOptions.p_sections),['venues','households','food','other','wording'],'Full restore ignores the hidden planned subset');
 assert.equal(await page.evaluate(()=>window.__previewOptions.p_include_logs),false);
 assert.equal(await page.locator('#restoreBackupConfirmation').count(),0);await restoreAction.click();await page.locator('.inline-confirmation [data-inline-confirm]').click();
 await reopenDatabaseAfterRecovery(page,'restore');
 assert.equal(await page.evaluate(()=>JSON.parse(sessionStorage.getItem('syntheticLanguageBackupRestore')).p_confirmation),'RESTORE Restoration example');assert.equal(await page.evaluate(()=>window.__fixtures.event_settings[0].is_published),false);
 const limited={...contents,payload:{...contents.payload,selection:{mode:'template',sections:['other'],include_logs:false},
  tables:{'public.event_settings':[{event_name:'Restoration example'}]}}};
 await openBackup('limited.json',limited);
 await detectBackup('Partial backup detected');
 assert.deepEqual(await restoreSections.locator('input:visible').evaluateAll(inputs=>inputs.map(input=>input.value)),['other']);
 assert.equal(await restoreSections.locator('input[value="other"]').isChecked(),true);
 const obsolete={...contents,version:1};
 await page.locator('#backupFile').setInputFiles({name:'obsolete.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(obsolete))});
 await page.waitForFunction(()=>document.querySelector('#backupPreview').textContent.includes('Unsupported or damaged encrypted backup.'));
 assert.equal(await restoreAction.isDisabled(),true);
 assert.equal(await fileType.isVisible(),false);
 await page.locator('#backupFile').setInputFiles({name:'bad.json',mimeType:'application/json',buffer:Buffer.from('{')});await page.waitForFunction(()=>document.querySelector('#backupPreview').textContent.length>0);assert.equal(await restoreAction.isDisabled(),true);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2),true,'Tools fit mobile');assert.deepEqual(errors,[]);
 await page.setViewportSize({width:1040,height:850});
 await page.locator('#mainSectionToggle').click();
 await selectWorkTab(page,'invites');
 await page.locator('#inviteRows details.tree-disclosure').evaluateAll(nodes=>nodes.forEach(node=>node.open=true));
 const firstInvite=page.locator('#inviteRows .invite-household').first();
 await firstInvite.evaluate(node=>{node.open=true;});
 const draftPreview=firstInvite.locator('[data-expanded-popup-action="preview"]');
 await draftPreview.waitFor({state:'visible'});
 assert.match(await draftPreview.getAttribute('href'),/#guest-preview=[a-f0-9-]{36}$/);
 assert.equal(await page.locator('#inviteRows [aria-label^="Copy invitation link"]').count(),0);
 await page.close();
 const preview=await browser.newPage({viewport:{width:820,height:1180},hasTouch:true});
 preview.on('pageerror',e=>errors.push(e.message));
 const previewFixture=`
 window.RSVP_CONFIG={...window.RSVP_CONFIG,supabaseUrl:location.origin};
 const previewFetch=window.fetch;
 window.fetch=(url,options)=>String(url).includes('/functions/v1/photo-sharing')
   ?localeFetch(url,options):previewFetch(url,options);
 const previewRpc=client.rpc;
 window.__previewRequests=[];
 client.rpc=async(name,args)=>{
   if(name!=='admin_guest_preview')return previewRpc(name,args);
   window.__previewRequests.push(args);
   if(sessionStorage.getItem('denyPreview'))return {error:{code:'PT401',message:'Sign in again'}};
   const eventData={event:{event_name:'Preview event',default_language:'en',is_published:false},content:{en:'Welcome to the preview'},sessions:[{id:s1,name:'Dinner'}]};
   const invitation=args.p_sample||args.p_household_id?{household:{...(args.p_sample?{}:{id:args.p_household_id}),name:args.p_sample?null:'Example household',rsvp_state:'open'},guests:[{id:'g',first_name:'Alex'}],invitations:[{guest_id:'g',session_id:s1,requires_rsvp:true}]}:null;
   const food=invitation?{stage:'selection',interest:true,items:[{id:'dish',name_en:'Test dish',quantity_needed:2,claimed_total:0}],claims:[],confirmed:false}:null;
   return {data:{eventData,invitation,food,households:[{id:h1,name:'Example household'}]}};
 };
 window.__previewGatewayCalls=[];
 client.functions={invoke:async(name,args)=>{window.__previewGatewayCalls.push(args);throw Error('Preview called the guest gateway');}};
 `;
 await preview.route('**/supabase.min.js',r=>r.fulfill({contentType:'text/javascript',body:mock+'\n'+extra+'\n'+previewFixture}));
 const base='http://127.0.0.1:'+server.address().port;
 const previewPhotoRequests=[];
 await preview.route(url=>url.pathname==='/functions/v1/photo-sharing',async route=>{
  const request=route.request();
  if(request.method()==='GET')return route.fulfill({contentType:'image/gif',body:Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7','base64')});
  previewPhotoRequests.push({body:request.postDataJSON(),authorization:request.headers().authorization});
  const photo={name:'album.jpg',mode:'supabase',url:'/functions/v1/photo-sharing?media=preview-approved',uploadedAt:'2026-12-11T09:00:00Z'};
  return route.fulfill({json:{
   ok:true,settings:{mode:'supabase',uploadsOpen:true,guestAlbumVisible:true,maxPerHousehold:20},remaining:20,
   photos:[{...photo,id:'preview-approved',status:'approved'},{...photo,id:'preview-pending',status:'pending'}],
  }});
 });
 await preview.goto(base+'/#guest-preview=landing');
 await preview.locator('#guestEventName').filter({hasText:'Preview event'}).waitFor();
 assert.equal(await preview.locator('#invitationCard').isVisible(),false);
 assert.equal(await preview.locator('#inviteCode').isDisabled(),true);
 assert.equal(await preview.locator('#guestPreviewLabel').count(),0);
 assert.equal(await preview.locator('#guestPhotoSharing').isVisible(),false);
 assert.equal(previewPhotoRequests.length,0);
 await preview.getByRole('link',{name:'Sample household',exact:true}).click();
 await preview.getByRole('heading',{name:'Sample household'}).waitFor();
 const choosePhotos=preview.getByRole('button',{name:'Choose photos',exact:true});
 const sharing=preview.locator('#guestPhotoSharing');
 const openUploads=async()=>{
  await sharing.getByRole('tab',{name:'All photos',exact:true,selected:true}).waitFor();
  assert.equal(await choosePhotos.isHidden(),true,'each preview household starts on the gallery');
  await sharing.getByRole('tab',{name:'Upload photos',exact:true}).click();
  await choosePhotos.waitFor();
  assert.equal(await sharing.locator('.guest-photo-album').isHidden(),true);
 };
 await sharing.getByRole('heading',{name:'Photo Sharing',exact:true}).waitFor();
 const albumPhoto=preview.locator('[data-photo-id="preview-approved"] img');
 await albumPhoto.waitFor();
 await albumPhoto.scrollIntoViewIfNeeded();
 await preview.waitForFunction(()=>document.querySelector('[data-photo-id="preview-approved"] img')?.naturalWidth>0);
 assert.equal(await preview.locator('[data-photo-id="preview-pending"]').count(),0);
 assert.deepEqual(previewPhotoRequests[0],{body:{action:'preview-state',householdId:null},authorization:'Bearer synthetic-session-token'});
 await openUploads();
 await preview.locator('.guest-photo-upload input[type=file]').setInputFiles({name:'try.jpg',mimeType:'image/jpeg',buffer:Buffer.alloc(32)});
 const sharePhotos=preview.getByRole('button',{name:'Share selected photos',exact:true});
 await sharePhotos.waitFor();
 assert.equal(await sharePhotos.isDisabled(),true);
 await preview.locator('.guest-photo-selection').getByRole('button',{name:'Cancel',exact:true}).click();
 assert.equal(await choosePhotos.evaluate(node=>node===document.activeElement),true,'cancel keeps uploads open and returns focus to the picker');
 assert.equal(await sharePhotos.isHidden(),true);
 assert.deepEqual(await preview.evaluate(()=>RSVP_PHOTO_SHARING.uploadFiles({
  householdId:'sample',files:[new File(['test'],'try.jpg',{type:'image/jpeg'})],uploadId:crypto.randomUUID(),
 })),{ok:false,reason:'closed'});
 assert.deepEqual(await preview.evaluate(()=>RSVP_PHOTO_SHARING.approve('preview-pending')),{ok:false,reason:'closed'});
 assert.ok(previewPhotoRequests.every(({body})=>body.action==='preview-state'&&!Object.hasOwn(body,'code')));
 assert.equal(await preview.locator('.guest-add-person>summary').innerText(),'Add person');
 assert.equal(await preview.locator('#householdGuestHost').evaluate(n=>n.parentElement===document.querySelector('.rsvp-session:last-of-type')&&!!n.previousElementSibling?.classList.contains('rsvp-guest')),true,'Add person is directly after the last attendance name');
 assert.equal(await preview.locator('form form').count(),0,'RSVP and add-person forms are separate');
 const originalPreviewGuests=await preview.evaluate(()=>JSON.stringify(fixtures.guests));
 await preview.locator('input[value="attending"]').check();
 await preview.locator('.guest-add-person>summary').click();
 await preview.locator('.guest-add-person').getByLabel('First name',{exact:true}).fill('Preview child');
 await preview.locator('.guest-add-person').getByLabel('Last name',{exact:true}).fill('Example');
 await preview.locator('.guest-add-person input[type=checkbox]').check();
 await preview.locator('.guest-add-person').getByRole('button',{name:'Add to our household',exact:true}).click();
 assert.equal(await preview.locator('.rsvp-guest').count(),2,'preview displays the temporary companion');
 assert.equal(await preview.locator('input[value="attending"]').first().isChecked(),true,'adding retains existing answers');
 assert.equal(await preview.evaluate(()=>JSON.stringify(fixtures.guests)),originalPreviewGuests,'preview does not mutate source guests');
 assert.equal(await preview.evaluate(()=>window.__previewGatewayCalls.length),0,'preview companion never invokes a write');
 await preview.locator('#languageSwitcher [data-language=de]').click();
 await preview.getByRole('group',{name:'Preview child Example',exact:true}).waitFor();
 await preview.locator('#languageSwitcher [data-language=en]').click();
 await preview.getByRole('group',{name:'Preview child Example',exact:true}).getByLabel('Not attending',{exact:true}).check();
 await preview.locator('#saveRsvp').click();
 assert.match(await preview.locator('#rsvpReviewRows').innerText(),/Preview child Example/);
 await preview.locator('#editRsvp').click();
 await preview.reload();await preview.getByRole('heading',{name:'Sample household'}).waitFor();
 assert.equal(await preview.locator('.rsvp-guest').count(),1,'temporary companion disappears on reload');
 assert.equal(await preview.evaluate(()=>window.__previewGatewayCalls.length),0);
 await preview.locator('input[value="attending"]').check();
 await preview.locator('#saveRsvp').click();
 await preview.locator('#rsvpReview:not(.hidden)').waitFor();assert.equal(await preview.locator('#rsvpReviewTitle').isHidden(),true);
 await preview.locator('#confirmRsvp').click();
 assert.equal(await preview.locator('input[value="attending"]').isDisabled(),true);
 await preview.getByRole('button',{name:'Test dish',exact:true}).click();
 await preview.waitForFunction(()=>document.querySelector('#foodList button[data-item-id]').getAttribute('aria-pressed')==='true');
 await preview.locator('#confirmFood').click();
 await preview.locator('#foodReviewConfirm').click();
 assert.equal(await preview.locator('#confirmFood').isVisible(),false);
 assert.equal(await preview.evaluate(()=>window.__previewGatewayCalls.length),0);
 await preview.reload();
 await preview.getByRole('heading',{name:'Sample household'}).waitFor();
 assert.equal(await preview.locator('input[value="attending"]').isChecked(),false);
 assert.equal(await preview.locator('#confirmFood').isVisible(),false);
 const target=await preview.evaluate(()=>fixtures.households[0].id);
 await preview.goto(base+'/#guest-preview='+target);
 await preview.getByRole('heading',{name:'Example household'}).waitFor();
 await openUploads();
 assert.deepEqual(previewPhotoRequests.at(-1),{body:{action:'preview-state',householdId:target},authorization:'Bearer synthetic-session-token'});
 assert.equal(await preview.evaluate(()=>window.__previewRequests[0].p_sample),false);
 await preview.evaluate(()=>sessionStorage.setItem('denyPreview','true'));
 await preview.reload();
 await preview.getByRole('link',{name:'Sign in to preview'}).waitFor();
 assert.equal(await preview.locator('#invitationCard').isVisible(),false);
 assert.equal(await preview.locator('#guestPhotoSharing').isVisible(),false);
 assert.match(await preview.locator('#guestPreviewSignIn').getAttribute('href'),/\/admin\/#guest-preview=/);
 await preview.evaluate(()=>sessionStorage.removeItem('denyPreview'));
 await preview.getByRole('link',{name:'Sign in to preview'}).click();
 await preview.getByRole('heading',{name:'Example household'}).waitFor();
 await preview.close();
 const guest=await browser.newPage();guest.on('pageerror',e=>errors.push(e.message));
 await guest.addInitScript(()=>Object.defineProperty(crypto,'randomUUID',{value:undefined}));
 const guestExtra=`
  fixtures.event_languages.push({language_code:'sv',display_name:'Svenska',enabled:true,sort_order:4});
  fixtures.event_languages[0].enabled=false;fixtures.event_settings[0].default_language='sv';
  fixtures.event_content.push({content_key:'ui:Review RSVP',language_code:'sv',content_value:'Granska svar'});
  const guests=[{id:'g',first_name:'Anna'},{id:'g2',first_name:'Jon'},{id:'g3',first_name:'Sara'},{id:'g4',first_name:'Uninvited'}];
  const invites=[...guests.slice(0,3).map(g=>({guest_id:g.id,session_id:s1,requires_rsvp:true})),{guest_id:'g2',session_id:'brunch',requires_rsvp:true}];
  const oldRpc=client.rpc;
  client.rpc=async(name,args)=>name.startsWith('get_public_event')?{data:{
   event:{event_name:'Example event',default_language:'sv',timezone:'UTC'},content:{de:'Willkommen',en:'Welcome'},
   translations:[{content_key:'food:food:name',language_code:'de',content_value:'Speise'}],
   sessions:[{id:s1,name:'Dinner',requires_rsvp:true},{id:'brunch',name:'Brunch',requires_rsvp:true}]
  }}:oldRpc(name,args);
  window.__rsvpRequests=[];let locked=false;
  client.functions={invoke:async(name,request)=>{
   const {action,args}=request.body;
   if(action==='submit_household_rsvp'){
    window.__rsvpRequests.push(args);
    if(window.__rsvpRequests.length===1)return {error:{message:'Temporary connection error'}};
    for(const [i,response] of args.p_responses.entries())invites[i].response=response.status;
    locked=true;return {data:{submission_id:'mock'}};
   }
   if(action==='get_invitation_v2')return {data:{household:{id:'10000000-0000-4000-8000-000000000001',name:'Example household',language:'sv',rsvp_state:locked?'locked':'open'},guests,invitations:invites}};
   if(action==='get_household_food')return {data:{items:[{id:'food',name_en:'Dish',quantity_needed:5}],claims:[]}};
   return {data:null};
  }};
 `;
 await guest.route('**/supabase.min.js',r=>r.fulfill({contentType:'text/javascript',body:mock+'\n'+extra+'\n'+guestExtra}));
 await guest.goto(base+'/?ABCDEFGH');
 await guest.getByRole('button',{name:'Granska svar',exact:true}).waitFor();
 assert.equal(await guest.locator('html').getAttribute('lang'),'sv');
 assert.equal(await guest.locator('#languageSwitcher [data-language="sv"]').count(),1);
 assert.equal(await guest.locator('#languageSwitcher [data-language="fo"]').count(),0);
 assert.equal(await guest.locator('#saveRsvp').textContent(),'Granska svar');
 assert.equal(await guest.locator('#welcomeMessage').textContent(),'Willkommen');
 assert.equal(await guest.locator('.guest-food-choice>button').textContent(),'Speise');
 await guest.locator('#languageSwitcher [data-language="en"]').click();
 await guest.getByRole('button',{name:'Review RSVP',exact:true}).waitFor();
 const dinner=guest.locator('.rsvp-session').filter({has:guest.getByRole('heading',{name:'Dinner',exact:true})});
 const brunch=guest.locator('.rsvp-session').filter({has:guest.getByRole('heading',{name:'Brunch',exact:true})});
 assert.equal(await guest.locator('#rsvpRows').getByText('Uninvited',{exact:true}).count(),0);
 assert.equal(await brunch.locator('.rsvp-bulk').count(),0);
 await dinner.locator('[data-guest-id="g"][value="declined"]').check();
 assert.equal(await dinner.locator('.rsvp-bulk').count(),0);
 for(const input of await dinner.locator('input[value=attending]').all())if(!await input.evaluate(n=>[...document.getElementsByName(n.name)].some(i=>i.checked)))await input.check();
 assert.equal(await dinner.locator('[data-guest-id="g"][value="declined"]').isChecked(),true);
 assert.equal(await dinner.locator('input[value="attending"]:checked').count(),2);
 assert.equal(await brunch.locator('input:checked').count(),0);
 await guest.locator('#saveRsvp').click();
 assert.equal(await guest.locator('#rsvpReview').isVisible(),false,'Review waits for every answer');
 await brunch.locator('input[value="attending"]').check();
 await guest.locator('#saveRsvp').click();
 assert.equal(await guest.evaluate(()=>window.__rsvpRequests.length),0,'Review makes no write request');
 await guest.locator('#languageSwitcher [data-language="sv"]').click();
 await guest.locator('#rsvpReview:not(.hidden)').waitFor();assert.equal(await guest.locator('#rsvpReviewTitle').textContent(),'Granska svar');
 await guest.locator('#languageSwitcher [data-language="en"]').click();
 await guest.locator('#rsvpReview:not(.hidden)').waitFor();assert.equal(await guest.locator('#rsvpReviewTitle').isHidden(),true);
 assert.match(await guest.locator('#rsvpReviewRows').textContent(),/DinnerAnnaNot attendingJonAttendingSaraAttendingBrunchJonAttending/);
 await guest.getByRole('button',{name:'Back to edit'}).click();
 assert.equal(await dinner.locator('[data-guest-id="g"][value="declined"]').isChecked(),true);
 await dinner.locator('[data-guest-id="g3"][value="declined"]').check();
 await guest.locator('#saveRsvp').click();
 await guest.getByRole('button',{name:'Confirm RSVP'}).click();
 await guest.getByText('Temporary connection error',{exact:true}).waitFor();
 await guest.getByRole('button',{name:'Confirm RSVP'}).click();
 await guest.locator('#confirmRsvp.hidden').waitFor({state:'attached'});assert.equal(await guest.locator('#rsvpReview').isVisible(),true);
 const [first,retry]=await guest.evaluate(()=>window.__rsvpRequests);
 assert.match(first.p_request_id,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
 assert.equal(first.p_request_id,retry.p_request_id);
 assert.deepEqual(first.p_responses.map(response=>[response.guest_id,response.status]),[
  ['g','declined'],['g2','attending'],['g3','declined'],['g2','attending']
 ]);
 assert.equal(await dinner.locator('.rsvp-bulk').count(),0);
 assert.equal(await guest.locator('#welcomeMessage').textContent(),'Welcome');
 assert.deepEqual(errors,[]);await guest.close();
 console.log('PASS '+type.name()+': language management/fallback, persistent translations, backup download, backup validation, read-only preview Photo Sharing and reviewed RSVP with retry');
 }finally{await browser.close();}}
(async()=>{await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));try{await run(chromium);if(process.env.RSVP_TEST_BROWSER!=='chromium')await run(webkit);}finally{server.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
