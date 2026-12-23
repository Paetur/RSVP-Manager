// Two disposable databases. No production data, connections, emails or Auth writes.
const {PGlite}=require('@electric-sql/pglite');const fs=require('node:fs'),assert=require('node:assert/strict');
const sourceAdmin='11111111-1111-4111-8111-111111111111',destAdmin='22222222-2222-4222-8222-222222222222',session='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const migrations=fs.readdirSync('supabase/migrations').filter(f=>f.endsWith('.sql')).sort();let checks=0;
async function setup(admin,installer=false){const db=new PGlite();await db.exec(`CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role BYPASSRLS;CREATE SCHEMA auth;CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,email_confirmed_at timestamptz,encrypted_password text);CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid,created_at timestamptz DEFAULT now());CREATE TABLE auth.audit_log_entries(id uuid PRIMARY KEY,payload json,created_at timestamptz DEFAULT now());CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;GRANT USAGE ON SCHEMA auth TO authenticated,anon;`);
 if(installer)await db.exec(fs.readFileSync('supabase/install.sql','utf8'));else for(const file of migrations)await db.exec(fs.readFileSync('supabase/migrations/'+file,'utf8'));
 await db.exec("UPDATE public.event_settings SET food_stage='selection' WHERE id=1");
 assert.equal((await db.query("SELECT count(*)::integer AS n FROM information_schema.columns WHERE table_schema='public' AND table_name='households' AND column_name='family_name'")).rows[0].n,0,'Fresh installer and migrations must omit the retired household family_name column');
 await db.query("INSERT INTO auth.users VALUES($1,'admin@example.invalid',now(),'not-exported')",[admin]);await db.query("INSERT INTO public.admins(user_id,name) VALUES($1,'Test')",[admin]);await db.query('INSERT INTO auth.sessions(id,user_id) VALUES($1,$2)',[session,admin]);
 await db.query("SELECT set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)",[admin,JSON.stringify({sub:admin,session_id:session})]);await db.exec('SET ROLE authenticated');return db;}
const value=async(db,s,p=[]) =>(await db.query(s,p)).rows[0].value;
const copy=x=>JSON.parse(JSON.stringify(x));
async function checksum(db,b){b.checksum=await value(db,"SELECT encode(sha256(convert_to($1::jsonb::text,'UTF8')),'hex') value",[b.payload]);return b;}
(async()=>{const src=await setup(sourceAdmin),dst=await setup(destAdmin,true);try{
 await src.query("SELECT public.admin_save_language('sv','Svenska',true,4)");await src.query("SELECT public.admin_set_language_preferences('fo','de')");
 await src.query("SELECT public.admin_move_language('sv',-1)");
 assert.equal(await value(src,"SELECT sort_order value FROM public.event_languages WHERE language_code='sv'"),3);
 await src.query("SELECT public.admin_move_language('sv',1)");
 assert.equal(await value(src,"SELECT sort_order value FROM public.event_languages WHERE language_code='sv'"),4);
 checks+=2;
 await assert.rejects(()=>src.query("SELECT public.admin_save_language('de','Deutsch',false,3)"),/default and fallback/);checks++;
 await src.query("SELECT public.admin_save_translation('ui:Quantity for {item}','sv','Mängd för {item}')");
 await assert.rejects(()=>src.query("SELECT public.admin_save_translation('ui:Quantity for {item}','sv','Mängd')"),/placeholders/);checks++;
 await src.query("SELECT public.admin_save_translation('welcome','sv','Välkommen!')");
 const parent=await value(src,"SELECT public.admin_save_household(null,$1) value",[{household_name:'Group',planning_group_id:'general',language:'sv'}]);
 const household=await value(src,"SELECT public.admin_save_household(null,$1) value",[{household_name:'Test household',planning_group_id:'general',language:'sv',parent_id:parent}]);
 const guest=await value(src,"SELECT public.admin_create_guest($1,$2) value",[household,{first_name:'Example',language:'sv'}]);
 assert.equal(await value(src,'SELECT invite_code value FROM public.households WHERE id=$1',[household]),null);checks++;
 await src.query("SELECT public.admin_save_language('sv','Svenska',false,4)");
 await assert.rejects(()=>src.query('SELECT public.admin_create_guest($1,$2)',[household,{first_name:'Blocked',language:'sv'}]),/enabled language/);checks++;
 await src.query("SELECT public.admin_save_language('sv','Svenska',true,4)");
 await src.exec('RESET ROLE');
 // Lock a real synthetic RSVP, preserve a confirmed food claim and task/contribution rows.
 const sid='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',food='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
 await src.query("INSERT INTO public.event_sessions(id,session_key,name) VALUES($1,'dinner','Dinner')",[sid]);
 await src.query('INSERT INTO public.household_session_defaults VALUES($1,$2,true)',[household,sid]);
 const recipes={de:'Zutaten mischen',fo:'Blanda tilfarið'};
 await src.query("INSERT INTO public.food_items(id,name_en,quantity_needed,recipe_text,recipe_translations) VALUES($1,'Food',3,'Mix ingredients',$2)",[food,recipes]);
 await src.query('UPDATE public.households SET food=true WHERE id=$1',[household]);await src.exec('UPDATE public.event_settings SET is_published=true');
 const code=await value(src,'SELECT invite_code value FROM public.households WHERE id=$1',[household]);assert.match(code,/^[A-HJ-NP-Z2-9]{8}$/);checks++;
 await src.query('SELECT public.submit_household_rsvp($1,$2,$3)',[code,session,[{guest_id:guest,session_id:sid,status:'attending'}]]);
 await src.query('SELECT public.set_household_food_claim($1,$2,2,null)',[code,food]);await src.query('SELECT public.confirm_household_food($1)',[code]);
 await src.exec('SET ROLE authenticated');
 for(const [kind,text] of [['guest','Servera kall'],['admin','Kylskåp 2']])
  await src.query('SELECT public.admin_save_food_notes($1,$2,$3)',[food,kind,[{language:'sv',previous:'',value:text}]]);
 const sentDraft=await value(src,'SELECT public.admin_save_delivery(null,$1,$2,null) value',[household,{channel:'manual',status:'ready',message_body:'https://example.invalid/?invite='+code}]);
 await src.query("SELECT public.admin_record_delivery_sent($1,1,'Synthetic delivery')",[sentDraft]);
 await src.exec('RESET ROLE');
 await src.query('INSERT INTO public.invitation_access_audit(id,household_id) OVERRIDING SYSTEM VALUE VALUES(9007199254740993,$1)',[household]);
 // Durable device outcomes and qualified visits survive Full recovery even
 // without activity logs. No bearer, lease or receipt belongs to the file.
 const shortcutBatch='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',shortcutAttempt='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
 await src.query("INSERT INTO public.invitation_shortcut_batches(id,mode,created_by,expires_at) VALUES($1,'live',$2,clock_timestamp()+interval '30 minutes')",[shortcutBatch,sourceAdmin]);
 await src.query('INSERT INTO public.invitation_shortcut_items(batch_id,queue_id,ordinal,expected_revision) SELECT $1,id,1,revision FROM public.invitation_send_queue WHERE id=$2',[shortcutBatch,sentDraft]);
 await src.query("INSERT INTO public.invitation_shortcut_attempts(id,batch_id,queue_id,attempt_number,state,claim_id,started_at,completed_at,text_processed,result_event_id,result_hash) VALUES($1,$2,$3,1,'processed',gen_random_uuid(),clock_timestamp(),clock_timestamp(),true,gen_random_uuid(),repeat('a',64))",[shortcutAttempt,shortcutBatch,sentDraft]);
 await src.query('UPDATE public.invitation_send_queue SET handed_to_shortcuts_at=clock_timestamp(),shortcuts_processed_at=clock_timestamp(),verified_sent_at=clock_timestamp(),shortcuts_batch_id=$1,shortcuts_attempt_id=$2 WHERE id=$3',[shortcutBatch,shortcutAttempt,sentDraft]);
 await src.query("UPDATE public.households SET first_visited_at='2026-11-16 10:00:00+00',last_visited_at='2026-11-16 11:00:00+00',visit_count=2 WHERE id=$1",[household]);
 await src.query("INSERT INTO app_private.invitation_shortcut_capabilities(batch_id,token_hash,creator_id,session_id,installation_id,generation,expires_at) SELECT $1,repeat('f',64),$2,$3,o.installation_id,r.generation,clock_timestamp()+interval '30 minutes' FROM app_private.backup_origin o CROSS JOIN app_private.shortcut_runtime r",[shortcutBatch,sourceAdmin,session]);
 await src.query("INSERT INTO app_private.invitation_shortcut_leases(attempt_id,expires_at) VALUES($1,clock_timestamp()+interval '5 minutes')",[shortcutAttempt]);
 await src.query('INSERT INTO app_private.guest_visit_receipts(installation_id,generation,household_id,session_id) SELECT o.installation_id,s.generation,$1,$2 FROM app_private.backup_origin o CROSS JOIN app_private.guest_visit_scope s',[household,session]);
 await src.exec("INSERT INTO public.other_categories(name) VALUES('Recovery tasks');INSERT INTO public.other_items(item,category_id) VALUES('Chairs',(SELECT id FROM public.other_categories WHERE name='Recovery tasks')),('Prepare venue',(SELECT id FROM public.other_categories WHERE name='Recovery tasks'));UPDATE public.event_settings SET is_published=false;SET ROLE authenticated;");
 await src.exec('RESET ROLE');
 await src.query("UPDATE public.other_items SET household_id=$1,session_id=$2,due_date='2027-02-18',priority='high',status='assigned' WHERE item='Chairs'",[household,sid]);
 await src.exec('SET ROLE authenticated');
 await src.query("SELECT public.admin_prepare_invitation('invited@example.invalid','Recipient')");
 await src.exec('RESET ROLE');await src.query("INSERT INTO auth.users VALUES('99999999-9999-4999-8999-999999999995','former@example.invalid',now(),'not-exported')");await src.query("INSERT INTO public.admins(user_id,name) VALUES('99999999-9999-4999-8999-999999999995','Former admin name')");await src.exec('SET ROLE authenticated');
 await dst.exec('RESET ROLE');await dst.query("INSERT INTO auth.users VALUES('99999999-9999-4999-8999-999999999996','former@example.invalid',now(),'not-exported')");await dst.exec('SET ROLE authenticated');
 await require("./helpers/named-template.cjs").saveTemplate(src, { channel: "email", subject: "{event_name}", body: "Hello {household_name} {invitation_link}" });
 const backup=await value(src,'SELECT public.admin_export_backup() value');
 // Export and import use the same current, explicit section manifest.
 assert.equal(backup.version,3);
 assert.equal(Object.keys(backup.payload.tables).length,46);
 assert.equal(backup.payload.tables['public.households'].find(h=>h.id===household).visit_count,'2');
 for(const name of ['shortcut_runtime','invitation_shortcut_capabilities','invitation_shortcut_leases','shortcut_rate_limits','shortcut_gateway_rate_limits','guest_visit_scope','guest_visit_receipts','restore_safety_receipts'])assert.equal(backup.payload.tables['app_private.'+name],undefined);
 assert.deepEqual(backup.payload.selection,{mode:'backup',sections:['venues','households','food','other','wording'],include_logs:true});
 const exportChoice=(mode,sections,logs)=>value(src,'SELECT public.admin_export_backup($1,$2,$3) value',[mode,sections,logs]);
 const withoutLogs=await exportChoice('backup',['households'],false);
 assert.deepEqual(withoutLogs.payload.selection,{mode:'backup',sections:['venues','households','food'],include_logs:false});
 assert.equal(withoutLogs.payload.tables['public.food_claims'][0].quantity,2);
 assert.equal(withoutLogs.payload.tables['public.rsvp_submissions'].length,1);
 assert.equal(withoutLogs.payload.tables['public.guest_session_responses'].length,1);
 assert.equal(withoutLogs.payload.tables['public.households'].find(h=>h.id===household).food_confirmed,true);
 assert.equal(withoutLogs.payload.tables['public.other_items'].length,0);
 assert.equal(withoutLogs.payload.tables['public.invitation_send_queue'][0].status,'sent');
 assert.equal(withoutLogs.payload.tables['public.invitation_deliveries'].length,1);
 assert.deepEqual(withoutLogs.payload.tables['public.invitation_delivery_audit'],[]);
 for(const name of ['invitation_shortcut_batches','invitation_shortcut_items','invitation_shortcut_attempts'])assert.deepEqual(withoutLogs.payload.tables['public.'+name],backup.payload.tables['public.'+name]);
 assert.ok(withoutLogs.payload.tables['public.invitation_send_queue'][0].shortcuts_processed_at);
 assert.ok(withoutLogs.payload.tables['public.invitation_send_queue'][0].verified_sent_at);
 for(const name of ['public.rsvp_household_audit','public.rsvp_response_audit','public.management_audit','public.invitation_access_audit','public.admin_invitations','public.backup_restore_audit'])assert.deepEqual(withoutLogs.payload.tables[name],[]);
 assert.deepEqual(withoutLogs.payload.sign_in_log_reference,[]);
 assert.deepEqual(withoutLogs.payload.administrator_reference,[]);
 assert.equal(withoutLogs.payload.identities.some(i=>i.email==='former@example.invalid'),false);
 const noLogPreview=await value(dst,'SELECT public.admin_preview_backup($1) value',[withoutLogs]);assert.equal(noLogPreview.can_restore,true,noLogPreview.reason);
 const importNoLogs=await value(dst,"SELECT public.admin_preview_backup($1,'backup',ARRAY['households'],false) value",[backup]);
 assert.equal(importNoLogs.can_restore,true,importNoLogs.reason);assert.equal(importNoLogs.counts['public.management_audit'],0);assert.equal(importNoLogs.counts['public.food_claims'],1);
 assert.equal(await value(dst,'SELECT count(*)::int value FROM public.food_claims'),0,'rehearsals must roll back');
 const otherOnly=await exportChoice('backup',['other'],false);
 assert.equal(otherOnly.payload.tables['public.other_items'].length,2);
 const isolatedTask=otherOnly.payload.tables['public.other_items'].find(r=>r.item==='Chairs');
 assert.equal(isolatedTask.household_id,null);
 assert.equal(isolatedTask.session_id,null);
 assert.equal(isolatedTask.status,'open');
 assert.equal(isolatedTask.priority,'high');
 assert.equal((await value(dst,"SELECT public.admin_preview_backup($1,'backup',ARRAY['other'],false) value",[backup])).can_restore,true);
 checks+=5;
 assert.equal(otherOnly.payload.tables['public.households'].length,0);
 assert.equal((await value(dst,'SELECT public.admin_preview_backup($1) value',[otherOnly])).can_restore,true);
 const settingsOnly=await exportChoice('backup',[],false);assert.equal(settingsOnly.payload.selection.sections.length,0);
 assert.equal((await value(dst,'SELECT public.admin_preview_backup($1) value',[settingsOnly])).can_restore,true);
 const emptyDestination=await setup(destAdmin,true);
 try{
  await emptyDestination.exec('RESET ROLE');
  const scopes=await value(emptyDestination,"SELECT jsonb_build_array((SELECT generation FROM app_private.shortcut_runtime),(SELECT generation FROM app_private.guest_visit_scope)) value");
  await emptyDestination.exec('SET ROLE authenticated');
  await emptyDestination.query('SELECT public.admin_restore_backup($1,$2)',[settingsOnly,'RESTORE My event']);
  await emptyDestination.exec('RESET ROLE');
  const restoredScopes=await value(emptyDestination,"SELECT jsonb_build_array((SELECT generation FROM app_private.shortcut_runtime),(SELECT generation FROM app_private.guest_visit_scope)) value");
  assert.ok(restoredScopes.every((scope,i)=>scope!==scopes[i]),'even an empty selected restore invalidates pre-restore bearers');
 }finally{await emptyDestination.close();}
 const planning=await exportChoice('template',['food','households'],false);
 assert.deepEqual(planning.payload.selection,{mode:'template',sections:['households','food'],include_logs:false});
 assert.deepEqual(planning.payload.tables['public.rsvp_submissions'],[]);
 assert.deepEqual(planning.payload.tables['public.food_claims'],[]);
 for(const name of ['invitation_shortcut_batches','invitation_shortcut_items','invitation_shortcut_attempts'])assert.deepEqual(planning.payload.tables['public.'+name],[]);
 assert.ok(planning.payload.tables['public.households'].every(h=>h.first_visited_at===null&&h.last_visited_at===null&&h.visit_count==='0'));
 assert.deepEqual(planning.payload.sign_in_log_reference,[]);
 assert.deepEqual(planning.payload.identities,[]);
 assert.ok(planning.payload.tables['public.households'].every(h=>h.invite_code===null&&h.rsvp_state==='open'&&!h.food_confirmed));
 assert.equal(planning.payload.tables['public.event_settings'][0].food_stage,'interest');
 assert.equal((await value(dst,'SELECT public.admin_preview_backup($1) value',[planning])).can_restore,true);
 await assert.rejects(()=>dst.query("SELECT public.admin_preview_backup($1,'backup')",[planning]),/Full restore requires a Full backup file/);
 await assert.rejects(()=>dst.query("SELECT public.admin_preview_backup($1,'backup',ARRAY['food'])",[otherOnly]),/not available/);
 await assert.rejects(()=>dst.query("SELECT public.admin_preview_backup($1,'backup',null,true)",[withoutLogs]),/not available/);
 await assert.rejects(()=>exportChoice('unknown',[],false),/valid backup mode/);
 await assert.rejects(()=>exportChoice('backup',['unknown'],false),/valid backup mode/);
 const badSelection=copy(withoutLogs);badSelection.payload.selection.sections=['households'];await checksum(dst,badSelection);
 await assert.rejects(()=>dst.query('SELECT public.admin_preview_backup($1)',[badSelection]),/selection dependencies/);
 const hiddenLogs=copy(backup);hiddenLogs.payload.selection.include_logs=false;await checksum(dst,hiddenLogs);
 await assert.rejects(()=>dst.query('SELECT public.admin_preview_backup($1)',[hiddenLogs]),/excluded section or activity log/);
 const v1=copy(backup);v1.version=1;await assert.rejects(()=>dst.query('SELECT public.admin_preview_backup($1)',[v1]),/Unsupported backup format/);
 assert.equal(backup.payload.selection.include_logs,true,'transformations must not mutate the source file');
 // Restore a Full selected backup without logs, retaining durable outcomes and
 // invalidating destination operational scopes even when it was otherwise empty.
 const selectedDestination=await setup(destAdmin,true);
 try {
  await selectedDestination.exec('RESET ROLE');
  const beforeScopes=await value(selectedDestination,"SELECT jsonb_build_array((SELECT generation FROM app_private.shortcut_runtime),(SELECT generation FROM app_private.guest_visit_scope)) value");
  await selectedDestination.query("INSERT INTO app_private.shortcut_rate_limits(subject_id,bucket,period_start,request_count) VALUES($1,'create',clock_timestamp(),1)",[destAdmin]);
  await selectedDestination.query("INSERT INTO app_private.restore_safety_receipts(actor,session_id,source_checksum,destination_state) VALUES($1,$2,'stale','stale')",[destAdmin,session]);
  await selectedDestination.exec('SET ROLE authenticated');
  const rehearsal=await value(selectedDestination,'SELECT public.admin_preview_backup($1) value',[withoutLogs]);assert.equal(rehearsal.can_restore,true,rehearsal.reason);
  await selectedDestination.exec('RESET ROLE');
  assert.deepEqual(await value(selectedDestination,"SELECT jsonb_build_array((SELECT generation FROM app_private.shortcut_runtime),(SELECT generation FROM app_private.guest_visit_scope)) value"),beforeScopes,'preview must roll generation rotation back');
  assert.equal(await value(selectedDestination,'SELECT count(*)::int value FROM app_private.shortcut_rate_limits'),1);
  await selectedDestination.exec('SET ROLE authenticated');
  await selectedDestination.query('SELECT public.admin_restore_backup($1,$2)',[withoutLogs,'RESTORE My event']);
  assert.equal(await value(selectedDestination,'SELECT count(*)::int value FROM public.food_claims'),1);
  assert.equal(await value(selectedDestination,'SELECT count(*)::int value FROM public.rsvp_submissions'),1);
  assert.equal(await value(selectedDestination,'SELECT count(*)::int value FROM public.management_audit'),0);
  assert.equal(await value(selectedDestination,'SELECT count(*)::int value FROM public.backup_restore_audit'),1,'always retain the new restore audit');
  assert.equal(await value(selectedDestination,'SELECT is_published value FROM public.event_settings'),false);
  const recovered=await value(selectedDestination,'SELECT public.admin_export_backup() value');
  for(const name of ['invitation_shortcut_batches','invitation_shortcut_items','invitation_shortcut_attempts'])assert.equal(recovered.payload.tables['public.'+name].length,1);
  assert.equal(recovered.payload.tables['public.invitation_shortcut_batches'][0].created_by,destAdmin,'durable batch actors map by verified email');
  assert.equal(recovered.payload.tables['public.households'].find(h=>h.id===household).visit_count,'2');
  assert.ok(recovered.payload.tables['public.invitation_send_queue'][0].shortcuts_processed_at);
  await selectedDestination.exec('RESET ROLE');
  const afterScopes=await value(selectedDestination,"SELECT jsonb_build_array((SELECT generation FROM app_private.shortcut_runtime),(SELECT generation FROM app_private.guest_visit_scope)) value");
  assert.ok(afterScopes.every((scope,i)=>scope!==beforeScopes[i]));
  for(const table of ['invitation_shortcut_capabilities','invitation_shortcut_leases','shortcut_rate_limits','shortcut_gateway_rate_limits','guest_visit_receipts','restore_safety_receipts'])assert.equal(await value(selectedDestination,'SELECT count(*)::int value FROM app_private.'+table),0);
 } finally {await selectedDestination.close();}
 checks+=52;
 // Corrected operation matrix: only Full modes may include logs.
 await assert.rejects(()=>exportChoice('template',['food'],true),/Partial backups and restores cannot include activity logs/);
 const defaultPartial=await value(src,"SELECT public.admin_export_backup('template',ARRAY['food']) value");
 assert.equal(defaultPartial.payload.selection.include_logs,false,'Partial export defaults to no history');
 for(const query of ["SELECT public.admin_preview_backup($1,'template',null,true)","SELECT public.admin_restore_backup($1,'RESTORE My event','template',null,true)"])
  await assert.rejects(()=>dst.query(query,[backup]),/Partial backups and restores cannot include activity logs/);
 for(const file of [backup,withoutLogs]){
  const full=await value(dst,"SELECT public.admin_preview_backup($1,'backup',null,null) value",[file]);assert.equal(full.can_restore,true,full.reason);
  const partial=await value(dst,"SELECT public.admin_preview_backup($1,'template',null,null) value",[file]);assert.equal(partial.can_restore,true,partial.reason);assert.equal(partial.selection.include_logs,false);assert.equal(partial.counts['public.management_audit'],0);
 }
 const forbiddenFile=copy(planning);forbiddenFile.payload.selection.include_logs=true;await checksum(dst,forbiddenFile);
 await assert.rejects(()=>dst.query('SELECT public.admin_preview_backup($1)',[forbiddenFile]),/Partial backups and restores cannot include activity logs/);
 const smuggled=copy(planning);smuggled.payload.tables['public.management_audit']=copy(backup.payload.tables['public.management_audit']);smuggled.payload.counts['public.management_audit']=smuggled.payload.tables['public.management_audit'].length;await checksum(dst,smuggled);
 await assert.rejects(()=>dst.query('SELECT public.admin_preview_backup($1)',[smuggled]),/excluded section or activity log/);
 assert.equal(await value(dst,'SELECT count(*)::int value FROM public.households'),0,'rejected combinations must not write records');
 await src.exec('RESET ROLE');
 assert.equal(await value(src,"SELECT to_regclass('app_private.restored_activity_logs') IS NULL value"),true);
 assert.equal(await value(src,"SELECT to_regprocedure('app_private.backup_log_snapshots(jsonb)') IS NULL value"),true);
 assert.equal((await value(src,"SELECT pg_get_viewdef('app_private.administration_log_entries'::regclass,true) value")).includes('restored_activity_logs'),false);
 await src.exec('SET ROLE authenticated');
 // Scoped native exports retain only logs whose referenced records are included.
 const isolated=await exportChoice('backup',['other'],true);
 assert.equal(isolated.payload.tables['public.management_audit'].length,0);
 assert.equal((await value(dst,'SELECT public.admin_preview_backup($1) value',[isolated])).can_restore,true);
 checks+=21;
 // A large omitted section must not trip the 20 MB limit before projection.
 await src.exec("BEGIN;RESET ROLE;UPDATE public.other_items SET item=repeat('x',21000000) WHERE item='Chairs';SET ROLE authenticated");
 try {
  const small=await exportChoice('template',['food'],false);
  assert.equal(small.payload.tables['public.other_items'].length,0);
  assert.ok(JSON.stringify(small).length<1000000);
  await assert.rejects(()=>exportChoice('backup',['other'],false),/exceeds 20 MB/);
 } finally {await src.exec('ROLLBACK');}
 checks+=3;
 const invalidSchema=copy(backup);
 invalidSchema.payload.schema_version='invalid-schema';
 await checksum(dst,invalidSchema);

 const template=await setup(destAdmin,true);
 try{
  const sections=['venues','households','food','wording'];
  const rehearsal=await value(template,"SELECT public.admin_preview_backup($1,'template',$2,false) value",[backup,sections]);
  assert.equal(rehearsal.can_restore,true,rehearsal.reason);
  assert.equal(rehearsal.counts['public.household_session_defaults'],1);
  assert.equal(rehearsal.counts['public.other_items'],0);
  await template.query("SELECT public.admin_restore_backup($1,$3,'template',$2,false)",[backup,sections,'RESTORE '+rehearsal.event_name]);
  assert.equal(await value(template,'SELECT is_published value FROM public.event_settings'),false);
  assert.equal(await value(template,'SELECT invite_code value FROM public.households WHERE id=$1',[household]),null);
  assert.equal(await value(template,'SELECT rsvp_state value FROM public.households WHERE id=$1',[household]),'open');
  assert.equal(await value(template,'SELECT count(*)::int value FROM public.food_claims'),0);
  assert.equal(await value(template,'SELECT count(*)::int value FROM public.rsvp_submissions'),0);
  assert.equal(await value(template,'SELECT count(*)::int value FROM public.message_templates'),1);
  assert.equal((await value(template,'SELECT public.admin_list_members() value')).length,1);
  assert.equal(await value(template,'SELECT count(*)::int value FROM public.other_items'),0);
  assert.equal(await value(template,'SELECT visit_count::text value FROM public.households WHERE id=$1',[household]),'0');
  for(const name of ['invitation_shortcut_batches','invitation_shortcut_items','invitation_shortcut_attempts'])assert.equal(await value(template,'SELECT count(*)::int value FROM public.'+name),0);
  checks+=10;
 }finally{await template.close();}
 const outsider='33333333-3333-4333-8333-333333333333',otherSession='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
 await src.exec('RESET ROLE');await src.query("INSERT INTO auth.users VALUES($1,'outsider@example.invalid',now(),'not-exported')",[outsider]);await src.query('INSERT INTO auth.sessions(id,user_id) VALUES($1,$2)',[otherSession,outsider]);await src.query("SELECT set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)",[outsider,JSON.stringify({sub:outsider,session_id:otherSession})]);await src.exec('SET ROLE authenticated');
 for(const query of ['SELECT public.admin_export_backup()','SELECT public.admin_preview_backup($1)',"SELECT public.admin_restore_backup($1,'RESTORE My event')"]){await assert.rejects(()=>src.query(query,query.includes('$1')?[backup]:[]),/Administrator access required/);checks++;}
 await src.exec('RESET ROLE');await src.query("SELECT set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)",[sourceAdmin,JSON.stringify({sub:sourceAdmin,session_id:session})]);await src.exec('SET ROLE authenticated');
 const filtered=await value(src,'SELECT public.admin_export_backup() value');assert.equal(filtered.payload.identities.some(i=>i.id===outsider),false);checks++;

 assert.equal(backup.payload.tables['public.invitation_access_audit'][0].id,'9007199254740993');checks++;
 assert.ok(backup.checksum);assert.ok(!JSON.stringify(backup).includes('not-exported'));assert.ok(!backup.payload.tables['public.admins']);assert.ok(backup.payload.tables['app_private.invitation_code_registry'].length);checks+=4;
 await src.exec('SET ROLE anon');const publicLanguage=await value(src,'SELECT public.get_language_configuration() value');assert.equal(publicLanguage.fallback_language,'de');assert.equal(publicLanguage.translations.some(c=>c.content_key==='welcome'),false);assert.equal(await value(src,'SELECT public.get_public_event_v2() value'),null);checks+=3;await assert.rejects(()=>src.query('SELECT public.admin_export_backup()'),/permission denied/);await src.exec('RESET ROLE;SET ROLE authenticated');checks++;
 // safeupdate installations reject blanket DML, even inside a restore rehearsal.
 const restoreDefinition=await value(dst,"SELECT pg_get_functiondef(p.oid) value FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='app_private' AND p.proname='restore_backup'");
 for(const statement of restoreDefinition.split(';').filter(sql=>/^\s*(DELETE FROM|UPDATE) public\./i.test(sql)))assert.match(statement,/\bWHERE\b/i,'restore DML must retain an explicit scope');
 checks++;
 let preview=await value(src,'SELECT public.admin_preview_backup($1) value',[backup]);assert.equal(preview.can_restore,false);assert.match(preview.reason,/empty application destination/);checks++;
 const corrupt=copy(backup);corrupt.payload.tables['public.households'][0].household_name='Damaged';await assert.rejects(()=>dst.query('SELECT public.admin_preview_backup($1)',[corrupt]),/checksum/);checks++;
 const unknown=copy(backup);unknown.payload.tables['public.not_allowed']=[];await checksum(dst,unknown);await assert.rejects(()=>dst.query('SELECT public.admin_preview_backup($1)',[unknown]),/table set/);checks++;
 // Actual rehearsal executes all inserts, parent/circular FK restoration, actor mapping and sequence restarts, then rolls back.
 preview=await value(dst,'SELECT public.admin_preview_backup($1) value',[backup]);assert.equal(preview.can_restore,true,preview.reason);checks++;
 assert.equal(await value(dst,'SELECT count(*)::int value FROM public.households'),0);checks++;
 const before=await value(dst,'SELECT default_language value FROM public.event_settings');assert.equal(before,'en');checks++;
 await assert.rejects(()=>dst.query('SELECT public.admin_restore_backup($1,$2)',[backup,'wrong']),/Type RESTORE/);checks++;
 // A late constraint failure rolls back every earlier table and re-enables triggers.
 const invalid=copy(backup);invalid.payload.tables['public.food_claims'][0].quantity=99;await checksum(dst,invalid);
 preview=await value(dst,'SELECT public.admin_preview_backup($1) value',[invalid]);assert.equal(preview.can_restore,false);assert.match(preview.reason,/claims exceed/);assert.equal(await value(dst,'SELECT count(*)::int value FROM public.households'),0);checks+=3;
 const cyclic=copy(backup);cyclic.payload.tables['public.households'].find(h=>h.id===parent).parent_id=household;await checksum(dst,cyclic);preview=await value(dst,'SELECT public.admin_preview_backup($1) value',[cyclic]);assert.equal(preview.can_restore,false);assert.match(preview.reason,/cycle/);checks+=2;
 const branch=copy(cyclic);const outside=copy(branch.payload.tables['public.households'].find(h=>h.id===parent));outside.id='eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';branch.payload.tables['public.households'].unshift(outside);branch.payload.counts['public.households']++;await checksum(dst,branch);preview=await value(dst,'SELECT public.admin_preview_backup($1) value',[branch]);assert.equal(preview.can_restore,false);assert.match(preview.reason,/cycle/);checks+=2;
 const missing=copy(backup);missing.payload.identities[0].email='missing@example.invalid';await checksum(dst,missing);preview=await value(dst,'SELECT public.admin_preview_backup($1) value',[missing]);assert.equal(preview.can_restore,false);assert.match(preview.reason,/historical actor/);checks+=2;
 await assert.rejects(()=>dst.query('SELECT public.admin_preview_backup($1)',[invalidSchema]),/Export a new application backup/);checks++;
 const result=await value(dst,'SELECT public.admin_restore_backup($1,$2) value',[backup,'RESTORE My event']);assert.equal(result.restored,true);checks++;const members=await value(dst,'SELECT public.admin_list_members() value');const former=members.find(a=>a.email==='former@example.invalid');assert.equal(former.name,'Former admin name');assert.equal(former.access_state,'restored');assert.equal(former.access_permissions.preset,'view');checks+=3;
 const restored=(await dst.query('SELECT parent_id,invite_code,rsvp_state,food_confirmed,latest_rsvp_submission_id FROM public.households WHERE id=$1',[household])).rows[0];
 assert.deepEqual((await dst.query('SELECT recipe_text,recipe_translations FROM public.food_items WHERE id=$1',[food])).rows[0],{recipe_text:'Mix ingredients',recipe_translations:recipes});
 assert.deepEqual(await value(dst,'SELECT admin_comment_translations value FROM public.food_items WHERE id=$1',[food]),{sv:'Kylskåp 2'});
 assert.equal(await value(dst,"SELECT user_comment value FROM public.food_item_translations WHERE food_item_id=$1 AND language_code='sv'",[food]),'Servera kall');checks+=2;
 assert.equal(restored.parent_id,parent);assert.equal(restored.invite_code,code);assert.equal(restored.rsvp_state,'locked');assert.equal(restored.food_confirmed,true);assert.ok(restored.latest_rsvp_submission_id);checks+=5;
 assert.equal(await value(dst,'SELECT is_published value FROM public.event_settings'),false);assert.equal(await value(dst,'SELECT fallback_language value FROM public.event_settings'),'de');assert.equal(await value(dst,"SELECT count(*)::int value FROM public.other_items WHERE item='Chairs'"),1);assert.equal(await value(dst,"SELECT count(*)::int value FROM public.other_items WHERE item='Prepare venue'"),1);checks+=4;
 const linkedTask=await value(dst,"SELECT to_jsonb(t) value FROM public.other_items t WHERE item='Chairs'");
 assert.equal(linkedTask.household_id,household);
 assert.equal(linkedTask.session_id,sid);
 assert.equal(linkedTask.priority,'high');
 assert.equal(linkedTask.due_date,'2027-02-18');
 checks+=4;
 const restoredExport=await value(dst,'SELECT public.admin_export_backup() value');
 for(const [table,rows]of Object.entries(backup.payload.tables)){if(table==='public.backup_restore_audit'||table==='public.admin_invitations')continue;const normalized=rows.map(row=>Object.fromEntries(Object.entries(row).map(([key,v])=>[key,v===sourceAdmin?destAdmin:v])));assert.deepEqual(restoredExport.payload.tables[table].map(JSON.stringify).sort(),normalized.map(JSON.stringify).sort(),table+' roundtrip');checks++;}
 assert.equal(restoredExport.payload.tables['public.backup_restore_audit'].length,1);checks++;
 const restoredInvitation=restoredExport.payload.tables['public.admin_invitations'][0];assert.equal(restoredInvitation.id,backup.payload.tables['public.admin_invitations'][0].id);assert.equal(restoredInvitation.status,'cancelled');assert.notEqual(restoredInvitation.attempt_id,backup.payload.tables['public.admin_invitations'][0].attempt_id);checks+=3;
 await dst.exec('RESET ROLE');assert.equal(await value(dst,'SELECT user_id value FROM public.admins'),destAdmin);assert.equal(await value(dst,'SELECT actor_user_id value FROM public.management_audit LIMIT 1'),destAdmin);checks+=2;
 await assert.rejects(()=>dst.query('UPDATE public.rsvp_submissions SET submission_number=99'),/immutable/);checks++;
 assert.equal(await value(dst,"SELECT count(*)::int value FROM pg_trigger WHERE tgrelid='public.households'::regclass AND NOT tgisinternal AND tgenabled='D'"),0);checks++;
 await dst.exec('SET ROLE authenticated');await assert.rejects(()=>dst.query('SELECT public.admin_restore_backup($1,$2)',[backup,'RESTORE My event']),/empty application destination/);checks++;
 console.log('PASS: '+checks+' language, authorization, checksum/schema, non-overwrite, dry-run rollback and cross-identity full restoration checks');
 }finally{await src.close();await dst.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
