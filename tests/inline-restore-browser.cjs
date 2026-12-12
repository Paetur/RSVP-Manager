// Actual UI with synthetic APIs, backups and decisions only.
const {chromium,webkit}=require("playwright"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const {createFoodHarness}=require("./helpers/food-browser-harness.cjs");
const {reopenDatabaseAfterRecovery,selectDatabaseTab}=require("./helpers/admin-toolbar.cjs");
const {server,mock,extra}=createFoodHarness("inline-restore");
const seed=`
window.__replacementCalls=JSON.parse(sessionStorage.getItem('syntheticReplacementCalls')||'[]');
window.__restoreOptionsRequests=[];
window.__restoreOptionsResponses=[];
if(window.__delegatedRestoreFixture)window.__accessPermissions={...window.__accessPermissions,preset:'custom'};
fixtures.event_settings[0].is_published=false;
fixtures.event_locations=[{id:'aaaaaaaa-3333-4333-8333-aaaaaaaaaaaa',name:'Sample venue',timezone:'UTC',sort_order:0}];
fixtures.food_items[0].recipe_text='Ingredients:\\nPotatoes and herbs.\\nRoast until golden.';
const recoveryFile={format:'rsvp-application-backup',version:3,checksum:'synthetic',payload:{installation_id:'11c9efb8-18d7-4c22-819b-d8144cb5090f',selection:{mode:'backup',sections:['venues','households','food','other','wording'],include_logs:true},tables:{'public.event_settings':[{event_name:'Sample recovery'}]}}};
window.__recoveryFile=recoveryFile;
const transferFile={...recoveryFile,checksum:'synthetic-transfer',payload:{...recoveryFile.payload,
 installation_id:'22c9efb8-18d7-4c22-819b-d8144cb5090f'}};
window.__transferFile=transferFile;
const planningFile={...recoveryFile,checksum:'synthetic-planning',payload:{...recoveryFile.payload,
 installation_id:'33c9efb8-18d7-4c22-819b-d8144cb5090f',selection:{mode:'template',sections:['households','language_text','drafts'],include_logs:false},
 tables:{'public.event_settings':[{event_name:'Sample planning'}]}}};
window.__planningFile=planningFile;
const comparisonReport={
  counts:{'public.rsvp_submissions':2,'public.households':3,'public.food_items':5,'public.food_categories':0},
  current_counts:{'public.rsvp_submissions':1,'public.households':4,'public.food_items':5,'public.food_categories':0},
  event_name:'Sample recovery',destination_state:'checked-state',
};
const inlineRpc=client.rpc;client.rpc=async(name,args)=>{
 if(name==='admin_backup_restore_options'){
  window.__restoreOptionsRequests.push(args);
  if(window.__failRestoreOptions)return {error:{message:'Synthetic options network failure'}};
  const source=args.p_source_installation_id;
  const data={destination_empty:!!window.__emptyRestoreDestination,destination_unpublished:!window.__publishedRestoreDestination,
   same_installation:source===recoveryFile.payload.installation_id};
  if(window.__holdTransferOptions&&source===transferFile.payload.installation_id)
    await new Promise(resolve=>window.__releaseTransferOptions=resolve);
  window.__restoreOptionsResponses.push(source);
  return {data};
 }
 if(['admin_preview_backup','admin_preview_event_replacement','admin_prepare_event_replacement','admin_replace_event_data','admin_preview_wipe','admin_prepare_wipe','admin_wipe_restore','admin_restore_backup','admin_preview_planning_restart','admin_prepare_planning_restart','admin_restart_planning'].includes(name)){
  window.__replacementCalls.push({name,args});
  sessionStorage.setItem('syntheticReplacementCalls',JSON.stringify(window.__replacementCalls));
 }
 if(name==='admin_preview_wipe'&&window.__holdWipePreview)
   await new Promise(resolve=>window.__releaseWipePreview=resolve);
 if(name==='admin_prepare_wipe'&&window.__holdWipeSafety)
   await new Promise(resolve=>window.__releaseWipeSafety=resolve);
 if(['admin_preview_event_replacement','admin_preview_wipe'].includes(name))return {data:{
  ...comparisonReport,current_counts:window.__matchingRehearsal?comparisonReport.counts:comparisonReport.current_counts,
  can_restore:!(name==='admin_preview_wipe'&&window.__denyWipe),reason:window.__denyWipe?'Synthetic wipe validation refused':'',
 }};
 if(name==='admin_prepare_wipe'&&window.__staleWipeSafety)return {error:{message:'Destination changed; validate the backup again'}};
 if(name==='admin_prepare_wipe'&&window.__failSafety)return {error:{message:'Synthetic safety download failed'}};
 if(['admin_prepare_event_replacement','admin_prepare_wipe'].includes(name))return {data:{token:'safety-token',safety_backup:recoveryFile}};
 if(name==='admin_preview_planning_restart')return {data:{can_restore:true,counts:{'public.households':3,'public.invitation_send_queue':0,'app_private.invitation_code_registry':0},
  current_counts:{'public.households':4,'public.invitation_send_queue':1,'app_private.invitation_code_registry':2},
  selection:{mode:'template',sections:['households','language_text'],include_logs:false},
  preserved_tables:['app_private.invitation_code_registry'],event_name:'Sample planning',destination_state:'planning-state'}};
 if(name==='admin_prepare_planning_restart')return {data:{token:'planning-safety-token',safety_backup:recoveryFile}};
 if(name==='admin_restart_planning')return {data:{restored:true}};
 if(name==='admin_wipe_restore')return {data:{restored:true}};
 if(name==='admin_preview_backup')return {data:{can_restore:true,counts:{'public.households':3},event_name:'Sample recovery'}};
 if(name==='admin_restore_backup'&&window.__cleanDestinationChanged){
  window.__emptyRestoreDestination=false;
  return {error:{message:'Restore requires an empty application destination; public.households contains records'}};
 }
 if(name==='admin_replace_event_data'){if(window.__replaceFail){window.__replaceFail=false;return {error:{message:'Destination changed; validate the backup again'}};}return {data:{event_data_replaced:true}};}
 return inlineRpc(name,args);
};`;
(async()=>{
 await new Promise(r=>server.listen(0,"127.0.0.1",r));const base=process.env.RSVP_TEST_BASE_URL||"http://127.0.0.1:"+server.address().port;
 const output=process.env.RSVP_INLINE_ARTIFACTS||path.join(process.cwd(),"artifacts","inline-restore");fs.mkdirSync(output,{recursive:true});
 const reportOnly=process.env.RSVP_RESTORE_REPORT_ONLY==="1";
 const browser=await (process.env.RSVP_TEST_BROWSER==="webkit"?webkit:chromium).launch();try{
  for(const width of [320,390,1160]){
   const p=await browser.newPage({viewport:{width,height:1000}}),errors=[],native=[];
   p.on("pageerror",e=>errors.push(e.message));p.on("dialog",d=>{native.push(d.message());d.dismiss()});
   let receivedDownloads=0;
   p.on('download',()=>receivedDownloads++);
   await p.addInitScript(()=>localStorage.setItem("rsvp-interface-language","en"));
   await p.route("**/supabase.min.js",r=>r.fulfill({contentType:"text/javascript",body:mock+"\n"+extra+"\n"+seed}));
   await p.route("**/js/config.js?*",r=>r.fulfill({contentType:"text/javascript",body:'window.RSVP_CONFIG={supabaseUrl:"http://127.0.0.1:54321",supabaseKey:"sb_publishable_synthetic"};'}));
   await p.route("**/admin/",async r=>{const response=await r.fetch();await r.fulfill({response,body:(await response.text()).replace(/ integrity="[^"]+"/g,"")})});
   await p.goto(base+"/admin/");await p.waitForFunction(()=>document.querySelector("#inviteOverviewCounts .invite-stat-row"));
   await p.locator('[data-tab="food"]').click();
   await p.evaluate(()=>{window.__decision=null;window.RSVP_INLINE.confirm('Delete the synthetic record?',{action:'Delete',trigger:document.getElementById('addFoodType')}).then(v=>window.__decision=v)});
   const decision=p.locator('.inline-confirmation');await decision.getByRole('button',{name:'Cancel',exact:true}).click();assert.equal(await p.evaluate(()=>window.__decision),false);
   const manageUnits=p.locator('#addFoodType');await manageUnits.click();
   const units=p.getByRole('dialog',{name:'Manage units',exact:true});await units.waitFor();
   assert.ok(await units.evaluate(n=>n.matches(':modal')),'units open above the workspace');
   await units.getByRole('button',{name:'Close',exact:true}).click();
   await units.waitFor({state:'detached'});
   await p.waitForFunction(()=>document.activeElement?.id==='addFoodType');
   await p.locator('#settingsToggle').click();await p.locator('[data-settings-tab="placeholders"]').click();
   assert.equal(await p.locator('#placeholderReference').getByText('{rsvp_deadline}',{exact:true}).isVisible(),true);assert.equal(await p.locator('#placeholderReference').getByText('{organizer_email}',{exact:true}).isVisible(),true);
   await p.locator('[data-settings-tab="backups"]').click();
   const backupTab=p.locator('#databaseTabBackup'), restoreTab=p.locator('#databaseTabRestore');
   assert.equal(await backupTab.getAttribute('aria-selected'),'true','Database opens on Backup');
   assert.equal(await p.locator('#databaseRestorePanel').isVisible(),false);
   await backupTab.focus();await p.keyboard.press('ArrowRight');
   assert.equal(await restoreTab.getAttribute('aria-selected'),'true','the right arrow opens Restore');
   assert.equal(await restoreTab.evaluate(tab=>tab===document.activeElement),true);
   const choices=p.locator('#backupRestoreDestination'), action=p.locator('#restoreBackupAction'),
     summary=p.locator('#backupPreview'), file=p.locator('#backupFile'),
     alternatives=p.locator('#backupRestoreAlternatives'), eligibilityStatus=p.locator('#backupRestoreOptionsStatus'),
     retryOptions=p.locator('#backupRetryRestoreOptions');
   const route=(operation)=>p.locator('#backupRestoreDestination[data-restore-operation="'+operation+'"]');
   const replaceLabel='Restore this installation', wipeLabel='Import event and suspend other administrators',
     restartLabel='Restart planning', optionsChanged='Restore options changed. Review them before continuing.';
   const stage=(name)=>action.and(p.getByRole('button',{name,exact:true}));
   const optionsMessage=(message)=>eligibilityStatus.and(p.getByText(message,{exact:true}));
   const reportTable=summary.locator('.backup-restore-differences'),
     details=summary.locator('.backup-restore-table-details'),
     technicalTable=details.getByRole('table',{includeHidden:true});
   const rowCells=async(table,name)=>{
    const cells=await table.getByRole('row').filter({has:p.getByRole('rowheader',{name,exact:true})}).locator('th, td').allTextContents();
    return cells.map(text=>text.replace('−','-'));
   };
   const waitForComparison=()=>reportTable.getByRole('rowheader',{name:'Households',exact:true}).waitFor();
   const upload=async(name,fixture)=>file.setInputFiles({
    name,mimeType:'application/json',buffer:Buffer.from(JSON.stringify(await p.evaluate(key=>window[key],fixture))),
   });
   const chooseOtherRestore=async(operation,label)=>{
    await alternatives.locator('summary').click();
    const option=alternatives.locator('#backupUseAlternative');
    assert.equal(await option.textContent(),label);
    await option.click();
    await route(operation).waitFor();
    assert.equal(await alternatives.evaluate(node=>node.open),false);
    assert.equal(await alternatives.locator('summary').evaluate(node=>node===document.activeElement),true);
   };
   const choose=(name)=>decision.getByRole('button',{name,exact:true}).click();
   const downloadSafety=async()=>{
    const download=p.waitForEvent('download');
    await stage('Download safety backup').click();
    return download;
   };
   assert.equal(await file.isVisible(),true,'restore starts at file selection');
   assert.equal(await p.locator('#databaseRestorePanel').getByRole('radio').count(),0);
   assert.equal(await action.count(),1,'restore uses one action throughout');
   assert.equal(await action.isVisible(),false,'a file is required');
   assert.equal(await choices.isVisible(),false);
   assert.equal(await p.evaluate(()=>window.__restoreOptionsRequests.length),0);
   await upload('sample.json','__recoveryFile');
   await route('replace').waitFor();
   assert.equal(await choices.getByText(replaceLabel,{exact:true}).isVisible(),true);
   assert.equal(await alternatives.isVisible(),true);
   assert.equal(await alternatives.getByRole('button',{name:wipeLabel,exact:true}).isVisible(),false);
   assert.deepEqual(await p.evaluate(()=>window.__restoreOptionsRequests[0]),{
    p_source_installation_id:await p.evaluate(()=>window.__recoveryFile.payload.installation_id),
   });
   await stage('Validate backup').click();
   await waitForComparison();
   await summary.getByText('Restore rehearsal passed',{exact:true}).waitFor();
   assert.equal(await summary.getByText('The rehearsal made no changes.',{exact:true}).isVisible(),true);
   assert.equal(await summary.getByText('2 with different counts · 2 with matching counts',{exact:true}).isVisible(),true);
   const comparisonColumns=reportTable.getByRole('columnheader');
   assert.equal(await comparisonColumns.count(),4);
   for(const [index,name] of ['Table','Current','In backup','Difference'].entries()){
    assert.equal(await comparisonColumns.nth(index).and(reportTable.getByRole('columnheader',{name,exact:true})).count(),1);
   }
   const differenceColumn=comparisonColumns.last();
   assert.equal(await differenceColumn.getByText('±',{exact:true}).isVisible(),width<=400);
   assert.equal(await differenceColumn.getByText('Difference',{exact:true}).evaluate(label=>label.getBoundingClientRect().width<=1),width<=400);
   for(const cell of [
    comparisonColumns.nth(1),reportTable.getByRole('rowheader',{name:'Households',exact:true}),
    ...await reportTable.locator('tbody tr td:last-child').all(),
   ]){
    const lines=await cell.evaluate(heading=>{
     const text=document.createRange();
     text.selectNodeContents(heading);
     return text.getClientRects().length;
    });
    assert.equal(lines,1,(await cell.textContent())+' stays on one line');
   }
   assert.deepEqual(await reportTable.locator('tbody th').allTextContents(),['Households','RSVP submissions'],'decreases appear first and matching counts are folded');
   assert.deepEqual(await rowCells(reportTable,'Households'),['Households','4','3','-1']);
   assert.deepEqual(await rowCells(reportTable,'RSVP submissions'),['RSVP submissions','1','2','+1']);
   assert.equal(await details.locator('summary').textContent(),'All table counts (4)');
   assert.equal(await technicalTable.isVisible(),false,'technical table is folded after rehearsal');
   await details.locator('summary').press('Enter');
   assert.equal(await technicalTable.isVisible(),true);
   assert.deepEqual(await rowCells(technicalTable,'public.food_items'),['public.food_items','5','5','0']);
   assert.deepEqual(await rowCells(technicalTable,'public.food_categories'),['public.food_categories','0','0','0']);
   assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,'all table counts fit the viewport');
   await details.locator('summary').click();
   assert.equal(await technicalTable.isVisible(),false);
   if(reportOnly){
    assert.deepEqual(errors,[]);assert.deepEqual(native,[]);
    await summary.screenshot({path:path.join(output,`${width}-restore-rehearsal.png`)});
    await p.close();
    continue;
   }
   assert.equal(await stage(replaceLabel).count(),0,'final action is hidden until a safety download');
   assert.equal(await p.locator('#restoreBackupConfirmation').count(),0,'restore requires no typed confirmation');
   await downloadSafety();
   await selectDatabaseTab(p,'backup');
   await selectDatabaseTab(p,'restore');
   assert.equal(await stage(replaceLabel).isEnabled(),true,'switching tabs retains the file and safety receipt');
   await stage(replaceLabel).click();
   assert.equal(await decision.getByText('Are you really sure. This can NOT be undone',{exact:true}).isVisible(),true);
   await choose('No');
   assert.equal(await p.evaluate(()=>window.__replacementCalls.filter(x=>x.name==='admin_replace_event_data').length),0,'No does not restore');
   assert.equal(await stage(replaceLabel).isEnabled(),true,'No retains validation and safety receipt');
   assert.equal(await p.locator('[data-settings-tab="backups"]').getAttribute('aria-selected'),'true','No stays in Database');
   await p.evaluate(empty=>{
    window.__replaceFail=true;
    window.__emptyRestoreDestination=empty;
   },width===390);
   await stage(replaceLabel).click();
   await choose('Yes');
   await optionsMessage(optionsChanged).waitFor();
   await p.locator('#restoreBackupAction:visible:enabled').waitFor();
   assert.equal(await stage('Validate backup').isEnabled(),true,'failed/stale replacement resets the action');
   assert.equal(await p.locator('[data-settings-tab="backups"]').getAttribute('aria-selected'),'true','a failed replacement stays in Database');
   if(width===390){
    assert.equal(await route('clean').isVisible(),true,'a changed destination gets a fresh recommendation');
    assert.equal(await stage(replaceLabel).count(),0,'the old final action does not carry over');
    await p.evaluate(()=>window.__emptyRestoreDestination=false);
    await upload('sample.json','__recoveryFile');
    await route('replace').waitFor();
   }
   await stage('Validate backup').click();
   await downloadSafety();
   await stage(replaceLabel).click();
   await choose('Yes');
   await reopenDatabaseAfterRecovery(p,'restore');
   assert.equal(await p.evaluate(()=>window.__replacementCalls.filter(x=>x.name==='admin_replace_event_data').length),2);
   assert.equal(await p.evaluate(()=>window.__replacementCalls.some(x=>x.name==='admin_restore_backup')),false,'replace uses its dedicated endpoint');
   assert.equal(await p.evaluate(()=>window.__replacementCalls.filter(x=>x.name==='admin_replace_event_data').at(-1).args.p_confirmation),'REPLACE Sample recovery');

   assert.equal(await choices.isVisible(),false,'a new file is required');
   await upload('sample.json','__recoveryFile');
   await route('replace').waitFor();
   await chooseOtherRestore('wipe',wipeLabel);
   await p.evaluate(()=>{window.__holdWipePreview=true;window.__denyWipe=true;});
   await stage('Validate backup').click();
   await p.waitForFunction(()=>typeof window.__releaseWipePreview==='function');
   await chooseOtherRestore('replace',replaceLabel);
   await chooseOtherRestore('wipe',wipeLabel);
   await p.evaluate(()=>{window.__holdWipePreview=false;window.__releaseWipePreview();});
   await p.locator('#restoreBackupAction:enabled').waitFor();
   assert.equal(await summary.innerText(),'','a destination change discards pending validation');
   assert.equal(await stage('Validate backup').isEnabled(),true);

   await stage('Validate backup').click();
   await summary.getByText('Synthetic wipe validation refused',{exact:false}).waitFor();
   assert.equal(await reportTable.isVisible(),false,'a refused rehearsal does not compare projected changes');
   assert.equal(await stage('Validate backup').isEnabled(),true);
   assert.equal(await p.evaluate(()=>window.__replacementCalls.filter(x=>x.name==='admin_prepare_wipe').length),0);
   await p.evaluate(()=>{window.__denyWipe=false;window.__staleWipeSafety=true;});
   await stage('Validate backup').click();
   await stage('Download safety backup').click();
   await optionsMessage(optionsChanged).waitFor();
   await p.locator('#restoreBackupAction:visible:enabled').waitFor();
   await route('replace').waitFor();
   await chooseOtherRestore('wipe',wipeLabel);
   assert.equal(await stage('Validate backup').isEnabled(),true,'stale destination state requires fresh validation');
   await p.evaluate(()=>{window.__staleWipeSafety=false;window.__failSafety=true;});
   await stage('Validate backup').click();
   await stage('Download safety backup').click();
   await p.locator('#replacementSafetyStatus').getByText('Synthetic safety download failed',{exact:true}).waitFor();
   assert.equal(await stage('Download safety backup').isEnabled(),true,'failed safety preparation never exposes the final action');
   const downloadsBeforeSwitch=receivedDownloads;
   await p.evaluate(()=>{window.__failSafety=false;window.__holdWipeSafety=true;});
   await stage('Download safety backup').click();
   await p.waitForFunction(()=>typeof window.__releaseWipeSafety==='function');
   await chooseOtherRestore('replace',replaceLabel);
   await chooseOtherRestore('wipe',wipeLabel);
   await p.evaluate(()=>{window.__holdWipeSafety=false;window.__releaseWipeSafety();});
   await p.locator('#restoreBackupAction:enabled').waitFor();
   assert.equal(receivedDownloads,downloadsBeforeSwitch,'obsolete safety responses do not download a file');
   await stage('Validate backup').click();
   await downloadSafety();
   await waitForComparison();
   const preparation=await p.evaluate(()=>window.__replacementCalls.slice(-2));
   assert.deepEqual(preparation.map(x=>x.name),['admin_preview_wipe','admin_prepare_wipe']);
   assert.equal(preparation.at(-1).args.p_expected_state,'checked-state');
   await stage(wipeLabel).click();
   await choose('No');
   assert.equal(await p.evaluate(()=>window.__replacementCalls.filter(x=>x.name==='admin_wipe_restore').length),0);
   assert.equal(await stage(wipeLabel).isEnabled(),true);
   assert.equal(await p.locator('[data-settings-tab="backups"]').getAttribute('aria-selected'),'true','No stays in Database for Wipe restore');
   await stage(wipeLabel).click();
   await choose('Yes');
   await reopenDatabaseAfterRecovery(p,'restore');
   assert.equal(await p.evaluate(()=>window.__replacementCalls.find(x=>x.name==='admin_wipe_restore').args.p_confirmation),'WIPE Sample recovery');
   assert.equal(await choices.isVisible(),false,'a fresh file is required after reload');
   assert.equal(await action.isVisible(),false);

   if(width===390){
    await p.evaluate(()=>window.__publishedRestoreDestination=true);
    await upload('transfer.json','__transferFile');
    await optionsMessage('Unpublish the event before restoring a backup.').waitFor();
    assert.equal(await choices.isVisible(),false);
    assert.equal(await action.isVisible(),false);
    await p.evaluate(()=>{window.__publishedRestoreDestination=false;window.__failRestoreOptions=true;});
    await retryOptions.click();
    await optionsMessage('Could not check restore options. Try again.').waitFor();
    assert.equal(await action.isVisible(),false);
    await p.evaluate(()=>window.__failRestoreOptions=false);
    await retryOptions.click();
    await route('wipe').waitFor();
    assert.equal(await choices.getByText(wipeLabel,{exact:true}).isVisible(),true);
    assert.equal(await alternatives.isVisible(),false,'an external Full backup has one available route on an existing destination');
    assert.equal(await stage('Validate backup').isEnabled(),true);
    if(process.env.RSVP_RESTORE_ROUTE_PREVIEW){
     await p.locator('[data-settings-panel="backups"]').screenshot({path:process.env.RSVP_RESTORE_ROUTE_PREVIEW});
    }

    await p.evaluate(()=>{window.__emptyRestoreDestination=true;window.__cleanDestinationChanged=true;});
    await upload('clean-transfer.json','__transferFile');
    await route('clean').waitFor();
    await stage('Validate backup').click();
    await summary.getByText('Row counts in this backup',{exact:true}).waitFor();
    const cleanCounts=summary.getByRole('table');
    assert.deepEqual(await cleanCounts.locator('thead th').allTextContents(),['Table','In backup']);
    assert.deepEqual(await rowCells(cleanCounts,'Households'),['Households','3']);
    assert.equal(await reportTable.isVisible(),false,'empty destination has only the backup counts');
    const wipeRequestsBefore=await p.evaluate(()=>window.__replacementCalls.filter(x=>x.name==='admin_wipe_restore').length);
    await stage('Restore backup').click();
    await choose('Yes');
    await optionsMessage(optionsChanged).waitFor();
    await route('wipe').waitFor();
    assert.equal(await stage('Validate backup').isEnabled(),true,'an occupied destination requires fresh validation');
    assert.equal(await stage(wipeLabel).count(),0,'the old Clean confirmation cannot authorize import');
    assert.equal(await p.evaluate(()=>window.__replacementCalls.filter(x=>x.name==='admin_wipe_restore').length),wipeRequestsBefore);

    await p.evaluate(()=>window.__holdTransferOptions=true);
    await upload('late-transfer.json','__transferFile');
    await p.waitForFunction(()=>typeof window.__releaseTransferOptions==='function');
    assert.equal(await action.isVisible(),false,'eligibility must resolve before validation');
    await upload('planning.json','__planningFile');
    await route('restart').waitFor();
    await p.evaluate(()=>{window.__holdTransferOptions=false;window.__releaseTransferOptions();});
    await p.waitForFunction(()=>window.__restoreOptionsResponses.at(-1)===window.__transferFile.payload.installation_id);
    assert.equal(await choices.getByText(restartLabel,{exact:true}).isVisible(),true,'late Full eligibility cannot replace the latest Partial route');
    assert.equal(await alternatives.isVisible(),false,'a Partial file cannot select the Full import');
    await stage('Validate backup').click();
    await p.locator('#backupRestoreContents').getByText('Cleared planning sections: Venues & sessions, Food, Other, Invitation templates, Picture album',{exact:true}).waitFor();
    await summary.getByText('Kept on this installation (1)',{exact:true}).waitFor();
    assert.deepEqual(await rowCells(reportTable,'Invitation send queue'),['Invitation send queue','1','0','-1']);
    assert.equal(await reportTable.locator('tbody tr').count(),2,'the preserved registry does not count as a decrease');
    await details.locator('summary').click();
    assert.deepEqual(await rowCells(technicalTable,'app_private.invitation_code_registry'),['app_private.invitation_code_registry','2','0','Preserved']);
    assert.equal(await stage(restartLabel).count(),0,'restart requires a protected Full safety download');
    const saved=fs.readFileSync(await (await downloadSafety()).path());
    const envelope=JSON.parse(saved);
    assert.equal(envelope.payload.selection.mode,'backup');
    assert.equal(envelope.payload.selection.include_logs,true);
    await stage(restartLabel).click();
    await choose('No');
    assert.equal(await p.evaluate(()=>window.__replacementCalls.some(x=>x.name==='admin_restart_planning')),false);
    await stage(restartLabel).click();
    await choose('Yes');
    await reopenDatabaseAfterRecovery(p,'restore');
    const planningCalls=await p.evaluate(()=>window.__replacementCalls.filter(x=>x.name.includes('planning')));
    assert.deepEqual(planningCalls.map(x=>x.name),['admin_preview_planning_restart','admin_prepare_planning_restart','admin_restart_planning']);
    assert.equal(planningCalls[1].args.p_expected_state,'planning-state');
    assert.equal(planningCalls[2].args.p_confirmation,'RESTART Sample planning');
    assert.equal(planningCalls[2].args.p_safety_token,'planning-safety-token');
    assert.equal(planningCalls[2].args.p_backup.checksum,'synthetic-planning');

    await file.setInputFiles({name:'full-safety.json',mimeType:'application/json',buffer:saved});
    await route('replace').waitFor();
    await stage('Validate backup').click();
    await waitForComparison();
    await downloadSafety();
    await stage(replaceLabel).click();
    await choose('Yes');
    await reopenDatabaseAfterRecovery(p,'restore');
    assert.equal(await p.evaluate(()=>window.__replacementCalls.filter(x=>x.name==='admin_replace_event_data').at(-1).args.p_backup.checksum),'synthetic');

    await p.addInitScript(()=>window.__delegatedRestoreFixture=true);
    await p.locator('#mainSectionToggle').click();
    await p.reload();
    await reopenDatabaseAfterRecovery(p,'restore');
    await upload('occupied.json','__recoveryFile');
    await optionsMessage('This backup would replace existing data. A Full administrator is required.').waitFor();
    assert.equal(await action.isVisible(),false);
    assert.equal(await alternatives.isVisible(),false);
    await p.evaluate(()=>window.__emptyRestoreDestination=true);
    await upload('empty.json','__recoveryFile');
    await route('clean').waitFor();
    assert.equal(await choices.getByText('Restore to empty installation',{exact:true}).isVisible(),true);
    assert.equal(await alternatives.isVisible(),false,'delegated restore never offers to suspend administrators');
    assert.equal(await stage('Validate backup').isEnabled(),true);
   }
   if(width===1160){
    await p.evaluate(()=>window.__matchingRehearsal=true);
    await upload('matching.json','__recoveryFile');
    await route('replace').waitFor();
    await stage('Validate backup').click();
    await summary.getByText('0 with different counts · 4 with matching counts',{exact:true}).waitFor();
    assert.equal(await reportTable.isVisible(),false,'equal counts need no difference table');
    assert.equal(await details.locator('summary').isVisible(),true,'matching counts still have technical details');
    assert.equal(await stage('Download safety backup').isEnabled(),true,'matching counts retain the safety step');
   }
   assert.equal(await p.locator('dialog').count(),0,'no modal dialog elements');
   for(const theme of ['light','dark']){await p.evaluate(t=>document.documentElement.dataset.theme=t,theme);assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);await p.screenshot({path:path.join(output,`${width}-${theme}-backups.png`),fullPage:true})}
   assert.deepEqual(errors,[]);assert.deepEqual(native,[]);await p.close();
  }
  console.log(reportOnly
   ? 'PASS restore rehearsal comparisons, keyboard disclosure, exact counts, and phone/desktop fit.'
   : 'PASS file-first restore routes, rehearsal comparisons and technical details, delayed and failed eligibility, delegated restore and publication gates, guarded rollback and import, planning restart and Full safety recovery, default navigation, and phone/theme fit without native popups.');
 }finally{await browser.close();await new Promise(r=>server.close(r))}
})().catch(e=>{console.error(e);process.exitCode=1;server.close()});
