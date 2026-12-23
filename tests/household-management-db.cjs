// Disposable PostgreSQL (PGlite). No network, production data or credentials.
const { withRecordRevision } = require("./helpers/alpha-database.cjs");
const {PGlite}=require('@electric-sql/pglite');
const fs=require('node:fs');const assert=require('node:assert/strict');
(async()=>{
 let db;
 if(process.env.DATABASE_URL){const {Client}=require('pg');const client=new Client({connectionString:process.env.DATABASE_URL});await client.connect();db={query:(s,p)=>client.query(s,p),exec:s=>client.query(s),close:()=>client.end()};}else db=new PGlite();
 let checks=0;
 const q=(s,p=[])=>db.query(s,p);
 const scalar=async(s,p)=>(await q(s,p)).rows[0].value;
 async function reject(s,p,pattern){await assert.rejects(()=>q(s,p),pattern);checks++;}
 await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY,email text);CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid,created_at timestamptz NOT NULL DEFAULT now());CREATE TABLE auth.audit_log_entries(id uuid PRIMARY KEY,payload json,created_at timestamptz NOT NULL DEFAULT now()); CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$; GRANT USAGE ON SCHEMA auth TO authenticated,anon; GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated,anon;`);
 await db.exec(fs.readFileSync('supabase/migrations/20261114034908_baseline.sql','utf8'));
 await db.exec("UPDATE public.event_settings SET food_stage='selection' WHERE id=1");
 await db.exec(`INSERT INTO auth.users VALUES('11111111-1111-4111-8111-111111111111','test@example.invalid'),('22222222-2222-4222-8222-222222222222','other@example.invalid');INSERT INTO public.admins(user_id,name) VALUES('11111111-1111-4111-8111-111111111111','Test');INSERT INTO auth.sessions(id,user_id) VALUES('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5','11111111-1111-4111-8111-111111111111');SET request.jwt.claims='{"sub":"11111111-1111-4111-8111-111111111111","session_id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5"}';SET request.jwt.claim.sub='11111111-1111-4111-8111-111111111111'; SET ROLE authenticated;`);
 const values={household_name:'Test household',planning_group_id:'general',language:'fo'};
 const create=async(v={})=>scalar('select public.admin_save_household(null,$1) value',[{...values,...v}]);
 const h1=await create();const h2=await create({household_name:'Destination'});checks+=2;
 assert.equal(await scalar('select invite_code value from public.households where id=$1',[h1]),null);checks++;
 const g=await scalar('select public.admin_create_guest($1,$2) value',[h1,{first_name:'Test',last_name:'Guest',is_child:true,notes:'Initial'}]);checks++;
 assert.equal(await scalar('select invite_code value from public.households where id=$1',[h1]),null);checks++;
 await q('update public.event_settings set is_published=true where id=1');
 const code=await scalar('select invite_code value from public.households where id=$1',[h1]);assert.match(code,/^[A-HJ-NP-Z2-9]{8}$/);checks++;
 await reject('select public.admin_create_guest($1,$2)',[h1,{first_name:''}],/first name/);
 assert.equal(await scalar('select count(*)::int value from public.guests'),1);checks++;
 await q('select public.admin_save_household($1,$2)',[h1, await withRecordRevision(db, "households", h1, {...values,phone:'+298 123456',postal_address:'Test address',notes:'Note'})]);
 assert.equal(await scalar('select invite_code value from public.households where id=$1',[h1]),code);checks++;
 assert.equal(await scalar('select phone value from public.households where id=$1',[h1]),'+298 123456');
 assert.equal(await scalar('select postal_address value from public.households where id=$1',[h1]),'Test address');checks+=2;
 const child=await create({household_name:'Child',parent_id:h1});
 await reject('select public.admin_set_household_parent($1,$2)',[h1,child],/cycle/);
 await reject('select public.admin_save_household($1,$2)',[h1, await withRecordRevision(db, "households", h1, {...values,planning_group_id:'another_group'})],/child households/);
 await q('select public.admin_set_household_parent($1,null)',[child]);
 const foVenue=await scalar('select public.admin_save_venue(null,$1) value',[{name:'Faroe venue',country_code:'FO',timezone:'Atlantic/Faroe',address:'Synthetic FO address'}]);
 const deVenue=await scalar('select public.admin_save_venue(null,$1) value',[{name:'German venue',country_code:'DE',timezone:'Europe/Berlin',address:'Synthetic DE address'}]);
 const sessionValues={session_key:'test-dinner',name:'Dinner',location_id:foVenue,starts_at:'2027-02-20T18:00:00Z',ends_at:'2027-02-20T21:00:00Z',is_active:true,requires_rsvp:true};
 await q('select public.admin_save_venue($1,$2)',[foVenue, await withRecordRevision(db, "locations", foVenue, {name:'Faroe venue',timezone:'Atlantic/Faroe',welcome_en:'Venue-specific hello'})]);
 assert.equal(await scalar('select welcome_en value from public.event_locations where id=$1',[foVenue]),'Venue-specific hello');checks++;
 await q('select public.admin_save_venue($1,$2)',[foVenue, await withRecordRevision(db, "locations", foVenue, {name:'Faroe venue',timezone:'Atlantic/Faroe'})]);
 assert.equal(await scalar('select welcome_en value from public.event_locations where id=$1',[foVenue]),'Venue-specific hello');checks++;
 const s1=await scalar('select public.admin_save_session(null,$1) value',[sessionValues]);
 const s2=await scalar('select public.admin_save_session(null,$1) value',[{session_key:'test-party',name:'Party',location_id:deVenue,starts_at:'2027-02-27T17:00:00Z'}]);
 checks+=4;
 await reject('select public.admin_save_venue($1,$2)',[foVenue, await withRecordRevision(db, "locations", foVenue, {name:'Faroe venue',timezone:'Atlantic/Faroe',archived:true})],/linked sessions/);
 await reject('select public.admin_save_session($1,$2)',[s1, await withRecordRevision(db, "sessions", s1, {...sessionValues,ends_at:'2027-02-20T15:00:00Z'})],/End must follow/);
 await reject('select public.admin_save_venue(null,$1)',[{name:'Bad venue',timezone:'Invalid/Timezone'}],/Invalid venue timezone/);
 await q('select public.admin_save_session_assignments($1,$2)',[h1,JSON.stringify([{session_id:s1,is_invited:true}])]);
 await q('select public.admin_save_session_assignments($1,$2)',[h2,JSON.stringify([{session_id:s2,is_invited:true}])]);
 await q('select public.admin_move_guest($1,$2)',[g,h2]);
 assert.equal(await scalar('select household_id value from public.guests where id=$1',[g]),h2);
 assert.equal(await scalar('select invite_code value from public.households where id=$1',[h1]),null);checks++;
 await db.exec('RESET ROLE');
 const invites=(await q('select session_id from public.effective_session_invitations where guest_id=$1',[g])).rows.map(x=>x.session_id);assert.deepEqual(invites,[s1]);checks+=2;await db.exec('SET ROLE authenticated');
 await q('select public.admin_save_session_assignments($1,$2)',[h2,JSON.stringify([{session_id:s2,guest_id:g,is_invited:true}])]);
 await db.exec('RESET ROLE');assert.equal(await scalar('select count(*)::int value from public.effective_session_invitations where guest_id=$1',[g]),2);checks++;await db.exec('SET ROLE authenticated');
 await q('select public.admin_save_session_assignments($1,$2)',[h2,JSON.stringify([{session_id:s2,guest_id:g,is_invited:null}])]);
 assert.equal(await scalar('select count(*)::int value from public.guest_session_overrides where guest_id=$1 and session_id=$2',[g,s2]),0);checks++;
 await q('select public.admin_save_session_assignments($1,$2)',[h2,JSON.stringify([{session_id:s2,guest_id:g,is_invited:false}])]);
 await reject('select public.admin_save_session_assignments($1,$2)',[h1,JSON.stringify([{session_id:s2,guest_id:g,is_invited:true}])],/belong to this household/);
 await reject('select public.admin_save_session_assignments($1,$2)',[h2,JSON.stringify([{session_id:s2,guest_id:g,is_invited:true},{session_id:s2,guest_id:g,is_invited:false}])],/Duplicate/);
 await q('select public.admin_save_session_assignments($1,$2)',[h2,JSON.stringify([
   {session_id:s1,is_invited:true},
   {session_id:s2,is_invited:false},
 ])]);

 const c=await scalar('select public.admin_save_contact(null,$1,$2) value',[h2,{contact_name:'First',contact_type:'email',contact_value:'first@example.invalid',is_primary:true,preferred_method:'email'}]);
 const c2=await scalar('select public.admin_save_contact(null,$1,$2) value',[h2,{contact_name:'Second',contact_type:'email',contact_value:'second@example.invalid',is_primary:true}]);
 assert.equal(await scalar('select is_primary value from public.household_contacts where id=$1',[c]),false);checks++;
 const linkedValues={guest_id:g,contact_name:'Linked guest',contact_type:'phone',contact_value:'+298 123456',language_code:'fo'};
 const linked=await scalar('select public.admin_save_contact(null,$1,$2) value',[h1,linkedValues]);
 assert.equal(await scalar('select guest_id value from public.household_contacts where id=$1',[linked]),g);assert.equal(await scalar('select household_id value from public.guests where id=$1',[g]),h2);checks+=2;
 await q('select public.admin_save_contact($1,$2,$3)',[linked,h1,{contact_name:'Stored label',contact_type:'phone',contact_value:'+298 234567'}]);
 assert.equal(await scalar('select guest_id value from public.household_contacts where id=$1',[linked]),g);checks++;
 await q('select public.admin_save_contact($1,$2,$3)',[linked,h1,{...linkedValues,guest_id:null}]);
 assert.equal(await scalar('select guest_id value from public.household_contacts where id=$1',[linked]),null);checks++;
 await q('select public.admin_save_contact($1,$2,$3)',[linked,h1,linkedValues]);
 await reject('select public.admin_save_contact(null,$1,$2)',[h1,{...linkedValues,guest_id:'99999999-9999-4999-8999-999999999999'}],/active guest/);
 await reject('select public.admin_save_contact(null,$1,$2)',[h1,{...linkedValues,contact_value:''}],/valid contact details/);
 await reject('select public.admin_save_contact($1,$2,$3)',[c,h1,{contact_type:'email',contact_value:'x'}],/not found/);
 await q("select public.admin_set_archived('household_contacts',$1,true)",[c2]);
 assert.equal(await scalar('select is_primary value from public.household_contacts where id=$1',[c2]),false);checks++;
 await q("select public.admin_set_archived('household_contacts',$1,false)",[c2]);checks++;
 await q("select public.admin_set_archived('guests',$1,true)",[g]);
 await reject('select public.admin_save_contact(null,$1,$2)',[h1,linkedValues],/active guest/);
 await q('select public.admin_save_contact($1,$2,$3)',[linked,h1,{...linkedValues,contact_value:'+298 345678'}]);checks++;
 await db.exec('RESET ROLE');assert.equal(await scalar('select count(*)::int value from public.effective_session_invitations where guest_id=$1',[g]),0);checks++;await db.exec('SET ROLE authenticated');
 await q("select public.admin_set_archived('guests',$1,false)",[g]);checks++;
 // Publish only this disposable database to exercise gateway functions.
 await q('update public.event_settings set is_published=true where id=1');
 await db.exec('RESET ROLE');
 let code2=await scalar('select invite_code value from public.households where id=$1',[h2]);
 await q("select public.admin_set_archived('households',$1,true)",[h2]);
 await reject('select public.admin_save_contact(null,$1,$2)',[h1,linkedValues],/active guest/);
 assert.equal(await scalar('select public.get_invitation_v2($1) value',[code2]),null);checks++;
 await reject('select public.submit_household_rsvp($1,gen_random_uuid(),$2)',[code2,'[]'],/Invalid invitation/);
 await reject('select public.set_household_food_claim($1,gen_random_uuid(),1)',[code2],/unavailable/);
 await reject('select public.confirm_household_food($1)',[code2],/Invalid food/);
 assert.equal(await scalar('select public.get_household_food($1) value',[code2]),null);checks++;
 await q("select public.admin_set_archived('households',$1,false)",[h2]);
 assert.equal(await scalar('select public.get_invitation_v2($1) value',[code2]),null);checks++;
 code2=await scalar('select invite_code value from public.households where id=$1',[h2]);
 const request='33333333-3333-4333-8333-333333333333';
 const originalComment='Original household comment';
 const firstSubmission=await scalar('select public.submit_household_rsvp($1,$2,$3,$4) value',[code2,request,JSON.stringify([{guest_id:g,session_id:s1,status:'attending'}]),originalComment]);checks++;
 await reject('select public.admin_move_guest($1,$2)',[g,h1],/RSVP history/);
 await reject('select public.admin_save_session_assignments($1,$2)',[h2,JSON.stringify([{session_id:s1,is_invited:false}])],/RSVP history/);
 await reject("select public.admin_set_archived('guests',$1,true)",[g],/submitted RSVPs/);
 await reject('select public.admin_create_guest($1,$2)',[h2,{first_name:'Late'}],/without submitted RSVPs/i);
 await reject('select public.admin_save_session($1,$2)',[s1, await withRecordRevision(db, "sessions", s1, {...sessionValues,requires_rsvp:false})],/protected/);
 await q('select public.admin_save_session($1,$2)',[s1, await withRecordRevision(db, "sessions", s1, {...sessionValues,name:'Updated dinner',starts_at:'2027-02-20T19:00:00Z'})]);checks++;
 await reject('select public.admin_move_guest($1,$2)',[g,h1],/RSVP history/);
 await q("select public.admin_update_guest($1,'Edited','Guest',null,null,null,false,null,'Updated')",[g]);checks++;
 assert.equal(await scalar("select count(*)::int value from public.management_audit where household_id=$1 and entity_type='guests'",[h1])>0,true);checks++;
 assert.equal(await scalar("select count(*)::int value from public.management_audit where before_value ? 'invite_code' or after_value ? 'invite_code'"),0);checks++;
 await reject("update public.management_audit set action='tamper'",[],/immutable/);
 // Delivery lifecycle, immutable confirmation and stale-editor protection.
 await db.exec('SET ROLE authenticated');
 const dh=await create({household_name:'Delivery household'});
 const dg=await scalar('select public.admin_save_guest_details(null,$1,$2) value',[dh,{first_name:'Delivery',email:'delivery@example.invalid',preferred_contact_method:'email'}]);
 await q('select public.admin_set_household_primary_guest($1,$2)',[dh,dg]);
 const dv={channel:'email',message_subject:'Invitation',message_body:'Synthetic message',status:'draft'};
 const draftTemplate=await scalar('select public.admin_save_invitation_template(null,$1) value',[{name:'Delivery tests',channels:['email','manual'],language_tags:['fo'],versions:{en:{body:'Synthetic {invitation_link}'}}}]);
 const draftSnapshot=(await scalar('select public.admin_load_data() value')).invitationTemplates.find(template=>template.id===draftTemplate);
 const onlyMissing={only_if_missing:true,template_id:draftTemplate,template_revision:draftSnapshot.revision};
 const prepareDraft=(household,extra={})=>scalar('select public.admin_save_delivery(null,$1,$2,null) value',[household,{...dv,...onlyMissing,...extra}]);
 const dq=await prepareDraft(dh);assert.ok(dq);checks++;
 assert.equal(await prepareDraft(dh,{message_body:'Duplicate preparation'}),null);checks++;
 assert.equal(await scalar('select message_body value from public.invitation_send_queue where id=$1',[dq]),dv.message_body);checks++;
 await reject('select public.admin_save_delivery(null,$1,$2,null)',[dh,{...dv,only_if_missing:'true'}],/Only-if-missing/);
 await reject('select public.admin_save_delivery(null,$1,$2,null)',[dh,{...dv,only_if_missing:true}],/requires a template and revision/);
 await reject('select public.admin_save_delivery(null,$1,$2,null)',[dh,{...dv,...onlyMissing,only_if_missing:false}],/only available for new missing drafts/);
 await reject('select public.admin_save_delivery(null,$1,$2,null)',[dh,{...dv,only_if_missing:true,status:'ready'}],/Only-if-missing/);
 await reject('select public.admin_save_delivery($1,$2,$3,1)',[dq,dh,{...dv,only_if_missing:true}],/Only-if-missing/);
 await reject('select public.admin_record_delivery_sent($1,1,null)',[dq],/ready/);
 await reject('select public.admin_save_delivery($1,$2,$3,0)',[dq,dh,{...dv,status:'ready'}],/changed/);
 await q('select public.admin_save_delivery($1,$2,$3,1)',[dq,dh,{...dv,status:'ready'}]);checks++;
 assert.equal(await prepareDraft(dh),null);checks++;
 await reject('select public.admin_record_delivery_sent($1,1,null)',[dq],/changed/);
 const delivery=await scalar("select public.admin_record_delivery_sent($1,2,'Sent manually') value",[dq]);
 assert.equal(await scalar("select public.admin_record_delivery_sent($1,2,'Retry') value",[dq]),delivery);checks++;
 assert.equal(await scalar('select count(*)::int value from public.invitation_deliveries where queue_id=$1',[dq]),1);checks++;
 await reject('select public.admin_save_delivery($1,$2,$3,3)',[dq,dh,dv],/read-only/);
 await reject("update public.invitation_send_queue set status='draft' where id=$1",[dq],/permission denied/);
 await reject('select public.admin_confirm_invitation_sent($1,null)',[dq],/permission denied/);
 await reject('select public.admin_save_delivery(null,$1,$2,null)',[dh,{...dv,contact_id:c}],/this household/);
 assert.equal(await prepareDraft(dh),null);checks++;
 const df=await scalar('select public.admin_save_delivery(null,$1,$2,null) value',[dh,{...dv,only_if_missing:false}]);
 await reject('select public.admin_save_delivery($1,$2,$3,1)',[df,dh,{...dv,status:'failed'}],/reason required/);
 await q('select public.admin_save_delivery($1,$2,$3,1)',[df,dh,{...dv,status:'failed',reason:'No connection'}]);
 await q('select public.admin_save_delivery($1,$2,$3,2)',[df,dh,{...dv,status:'cancelled',reason:'Use another channel'}]);checks+=2;
 const empty=await create({household_name:'Empty delivery household'});
 await reject('select public.admin_save_delivery(null,$1,$2,null)',[empty,{...dv,...onlyMissing}],/with guests/);
 const noEmail=await create({household_name:'Missing email'});await q('select public.admin_create_guest($1,$2)',[noEmail,{first_name:'No email'}]);
 await reject('select public.admin_save_delivery(null,$1,$2,null)',[noEmail,{...dv,status:'ready'}],/Recipient details/);
 const resetDraft=await prepareDraft(noEmail,{channel:'manual'});
 await q('select public.admin_save_delivery($1,$2,$3,1)',[resetDraft,noEmail,{...dv,channel:'manual',status:'failed',reason:'Synthetic failure'}]);
 assert.equal(await prepareDraft(noEmail,{channel:'manual'}),null);checks++;
 await q('select public.admin_save_delivery($1,$2,$3,2)',[resetDraft,noEmail,{...dv,channel:'manual',status:'cancelled',reason:'Retired draft'}]);
 assert.ok(await prepareDraft(noEmail,{channel:'manual'}));checks++;
 assert.equal(await scalar('select status value from public.invitation_send_queue where id=$1',[resetDraft]),'cancelled');checks++;
 const stale=await scalar('select public.admin_save_delivery(null,$1,$2,null) value',[dh,{...dv,status:'ready'}]);
 await q("select public.admin_set_archived('guests',$1,true)",[dg]);
 await reject('select public.admin_record_delivery_sent($1,1,null)',[stale],/Invitation has changed/);
 await q("select public.admin_set_archived('guests',$1,false)",[dg]);
 // A draft prepared during bulk Mark Sent is confirmed against the reviewed row
 // under the delivery lock, without fetching another dashboard.
 const bulkHousehold = await create({household_name:'Synthetic bulk SMS'});
 const bulkGuest = await scalar('select public.admin_save_guest_details(null,$1,$2) value',[bulkHousehold,{
   first_name:'Synthetic', mobile:'+15550101234', preferred_contact_method:'sms',
 }]);
 await q('select public.admin_set_household_primary_guest($1,$2)',[bulkHousehold,bulkGuest]);
 const priorBulkCode = await scalar('select invite_code value from public.households where id=$1',[bulkHousehold]);
 const bulkValues = {channel:'sms',status:'draft',message_body:'{invitation_link}'};
 const bulkQueue = await scalar('select public.admin_save_delivery(null,$1,$2,null) value',[bulkHousehold,bulkValues]);
 // Removing and restoring the only active guest rotates the code without changing the draft revision.
 await q("select public.admin_set_archived('guests',$1,true)",[bulkGuest]);
 await q("select public.admin_set_archived('guests',$1,false)",[bulkGuest]);
 await q('select public.admin_set_household_primary_guest($1,$2)',[bulkHousehold,bulkGuest]);
 const bulkCode = await scalar('select invite_code value from public.households where id=$1',[bulkHousehold]);
 assert.notEqual(bulkCode,priorBulkCode);checks++;
 const bulkMessage = 'https://example.invalid/?=' + bulkCode;
 const prepare = 'select public.admin_save_delivery($1,$2,$3,1)';
 await reject(prepare,[bulkQueue,bulkHousehold,{...bulkValues,status:'ready',
   message_body:'https://example.invalid/?='+priorBulkCode,expected_invitation_code:priorBulkCode}],/Invitation has changed/);
 await reject(prepare,[bulkQueue,bulkHousehold,{...bulkValues,status:'ready',
   message_body:bulkMessage,expected_invitation_code:null}],/Invitation has changed/);
 assert.equal(await scalar('select status value from public.invitation_send_queue where id=$1',[bulkQueue]),'draft');checks++;
 await q(prepare,[bulkQueue,bulkHousehold,{...bulkValues,status:'ready',
   message_body:bulkMessage,expected_invitation_code:bulkCode}]);
 const reviewed = {
   household_id:bulkHousehold, actor_user_id:'11111111-1111-4111-8111-111111111111',
   channel:'sms', invitation_code:bulkCode, body:bulkMessage, service:'sms',
   recipient_value:'+15550101234', recipient_type:'sms',
 };
 const confirmReviewed = 'select public.admin_record_delivery_sent($1,$2,null,$3) value';
 await reject(confirmReviewed,[bulkQueue,1,reviewed],/Delivery changed/);
 for (const changes of [
   {actor_user_id:'22222222-2222-4222-8222-222222222222'}, {household_id:dh},
   {channel:'whatsapp'}, {invitation_code:'WRONG'}, {body:'Wrong message'},
   {service:'messages'}, {recipient_value:'+15550105678'}, {recipient_type:'phone'},
 ]) await reject(confirmReviewed,[bulkQueue,2,{...reviewed,...changes}],/Delivery changed/);
 // Changing the preferred route does not reclassify a prepared SMS.
 await db.exec('RESET ROLE');
 await q("UPDATE public.guests SET preferred_contact_method='messages' WHERE id=$1",[bulkGuest]);
 await db.exec('SET ROLE authenticated');
 await reject(confirmReviewed,[bulkQueue,2,{...reviewed,service:'messages'}],/Delivery changed/);
 const newer = await scalar('select public.admin_save_delivery(null,$1,$2,null) value',[bulkHousehold,bulkValues]);
 await reject('select public.admin_save_delivery($1,$2,$3,2)',[
   bulkQueue,bulkHousehold,{status:'draft',only_if_ready:true},
 ],/Delivery changed/);
 await reject('select public.admin_save_delivery($1,$2,$3,2)',[
   bulkQueue,bulkHousehold,{...bulkValues,status:'ready',message_body:bulkMessage,expected_invitation_code:bulkCode},
 ],/Delivery changed/);
 await reject(confirmReviewed,[bulkQueue,2,reviewed],/Delivery changed/);
 await q('select public.admin_save_delivery($1,$2,$3,1)',[
   newer,bulkHousehold,{...bulkValues,status:'cancelled',reason:'Synthetic supersession test'},
 ]);
 await db.exec('SET ROLE anon');
 await reject(confirmReviewed,[bulkQueue,2,reviewed],/permission denied/);
 await db.exec('SET ROLE authenticated');
 assert.equal(await scalar('select status value from public.invitation_send_queue where id=$1',[bulkQueue]),'ready');checks++;
 const confirmed = await scalar(confirmReviewed,[bulkQueue,2,reviewed]);
 assert.ok(confirmed);checks++;
 assert.equal(await scalar("SELECT message_snapshot->>'channel' value FROM public.invitation_deliveries WHERE id=$1",[confirmed]),'sms');checks++;
 assert.equal(await scalar('select public.admin_record_delivery_sent($1,2,null) value',[bulkQueue]),confirmed);checks++;
 // Food access is independent of RSVP and never removes commitments.
 await reject("select public.admin_set_food_access($1,true,false,'')",[dh],/reason required/);
 await reject("select public.admin_set_food_access($1,true,false,'Enable')",[empty],/Add a guest/);
 await q("select public.admin_set_food_access($1,true,false,'Enable contributions')",[dh]);checks++;
 await reject("select public.admin_set_food_access($1,false,false,'Stale')",[dh],/changed/);
 await q("select public.admin_set_food_access($1,false,true,'Disable contributions')",[dh]);checks++;
 await q("select public.admin_set_food_access($1,true,false,'Enable again')",[dh]);
 await db.exec('RESET ROLE');
 const foodId=await scalar("insert into public.food_items(name_en,quantity_needed,active) values('Test commitments',2,true) returning id value");
 const dhCode=await scalar('select invite_code value from public.households where id=$1',[dh]);
 await q('select public.set_household_food_claim($1,$2,1)',[dhCode,foodId]);
 await db.exec('SET ROLE authenticated');
 await reject("select public.admin_set_food_access($1,false,true,'Disable')",[dh],/commitments exist/);
 assert.equal(await scalar('select count(*)::int value from public.food_claims where household_id=$1',[dh]),1);checks++;
 // Corrections preserve submission snapshots and original lock state.
 const originalSnapshot=await scalar('select submission_snapshot value from public.rsvp_submissions where household_id=$1',[h2]);
 await q("select public.admin_correct_rsvp($1,$2,'declined','Guest called')",[g,s1]);
 assert.equal(await scalar('select rsvp_status value from public.guest_session_responses where guest_id=$1 and session_id=$2',[g,s1]),'declined');checks++;
 assert.deepEqual(await scalar('select submission_snapshot value from public.rsvp_submissions where household_id=$1',[h2]),originalSnapshot);checks++;
 await reject("select public.admin_correct_rsvp($1,$2,null,'Invalid')",[g,s1],/Valid response/);
 await reject("select public.admin_correct_rsvp($1,$2,'attending',repeat('x',2001))",[g,s1],/2000/);
 await reject("select public.admin_correct_rsvp($1,$2,'attending','Not invited')",[dg,s1],/not invited/);
 await q("select public.admin_authorize_late_rsvp($1,now()+interval '1 day','Travel confirmation')",[dh]);checks++;
 await reject("select public.admin_authorize_late_rsvp($1,now()-interval '1 day','Past')",[dh],/future expiry/);
 await reject("select public.admin_authorize_late_rsvp($1,now()+interval '1 day',null)",[h2],/RSVP is locked/);
 assert.equal(await scalar('select late_submission_until value from public.households where id=$1',[h2]),null);checks++;

 // An organizer can add a forgotten child and answer for them while the RSVP is locked.
 const editRsvpSql='select public.admin_edit_household_rsvp($1,$2,$3,$4,$5)';
 const addedChild='dc370cd4-ab42-45b5-8cf7-9545ddfe91af';
 const childDraft={id:addedChild,first_name:'Forgotten child',is_child:true};
 const childReply={guest_id:addedChild,session_id:s1,status:'attending',expected_status:null};
 await reject(editRsvpSql,[h2,'locked',firstSubmission.submission_id,{guests:[childDraft]},null],/Answer each required RSVP/i);
 const changes={guests:[childDraft],responses:[childReply]};
 const correctionNote='Household confirmed by phone';
 await q(editRsvpSql,[h2,'locked',firstSubmission.submission_id,changes,'  '+correctionNote+'  ']);
 await q(editRsvpSql,[h2,'locked',firstSubmission.submission_id,changes,'  '+correctionNote+'  ']);
 assert.deepEqual(await scalar(`select jsonb_agg(jsonb_build_object('note',a.after_value->>'note','by_admin',a.actor_user_id=auth.uid())) value
   from public.management_audit a where a.household_id=$1 and a.entity_type='rsvp_guest_addition'`,[h2]),[
   {note:correctionNote,by_admin:true},
 ]);checks+=3;
 assert.equal(await scalar('select latest_rsvp_submission_id value from public.households where id=$1',[h2]),firstSubmission.submission_id);
 assert.deepEqual((await q(`select action, previous_status, new_status, reason, actor_user_id=auth.uid() as recorded_by_admin
   from public.rsvp_response_audit where guest_id=$1 and session_id=$2`,[addedChild,s1])).rows,[{
   action:'admin_correction',previous_status:null,new_status:'attending',reason:correctionNote,recorded_by_admin:true,
 }]);
 await db.exec('SET ROLE service_role');
 const correctedInvitation=await scalar('select public.get_invitation_v2($1) value',[code2]);
 assert.equal(correctedInvitation.household.id,h2);
 assert.equal(correctedInvitation.household.rsvp_state,'locked');
 assert.equal(correctedInvitation.household.rsvp_comment,originalComment);
 assert.equal(correctedInvitation.household.can_add_guests,false);
 assert.equal(correctedInvitation.household.can_submit_rsvp,false);
 assert.equal(correctedInvitation.guests.find(guest=>guest.id===addedChild)?.is_child,true);
 assert.deepEqual(correctedInvitation.invitations.find(link=>link.guest_id===addedChild),{
   guest_id:addedChild,session_id:s1,requires_rsvp:true,response:'attending',
   rsvp_deadline_mode:'event',rsvp_deadline:null,rsvp_locked:true,can_submit_rsvp:false,
 });
 assert.equal(correctedInvitation.invitations.find(link=>link.guest_id===g&&link.session_id===s1)?.response,'declined');
 await reject("select public.add_household_guest($1,gen_random_uuid(),'Unexpected child','',true)",[code2],/cannot be added after an RSVP submission/);
 const revisedAnswers=[{guest_id:g,session_id:s1,status:'declined'},{guest_id:addedChild,session_id:s1,status:'attending'}];
 await reject('select public.submit_household_rsvp($1,gen_random_uuid(),$2,$3)',[code2,JSON.stringify(revisedAnswers),originalComment],/RSVP is locked/);
 await db.exec('SET ROLE authenticated');
 assert.deepEqual(await scalar(`select jsonb_build_object('snapshot',submission_snapshot,'comment',comment) value from public.rsvp_submissions where id=$1`,[firstSubmission.submission_id]),{
   snapshot:originalSnapshot,comment:originalComment,
 });
 checks+=12;

 // Unified logs: authorization, literal search, deterministic pagination, session verification and opening coalescence.
 const queryLogs=async(v={})=>scalar('select public.admin_query_logs($1,$2,$3,$4,$5,$6,$7,$8) value',[v.search||'',v.category||'',v.action||'',v.from||null,v.to||null,v.before_at||null,v.before_key||null,v.limit||5]);
 const filteredLogSql='select public.admin_query_logs_filtered($1,$2,$3,$4,$5,$6,$7,$8,$9) value';
 const filteredLogs=({search='',categories=[],actions=[],actor='all',from=null,to=null,before_at=null,before_key=null,limit=100}={})=>
   scalar(filteredLogSql,[search,categories,actions,actor,from,to,before_at,before_key,limit]);
 let firstPage=await queryLogs();assert.equal(firstPage.entries.length,5);assert.equal(firstPage.has_more,true);checks+=2;
 const seen=new Set();let page=firstPage;while(true){for(const e of page.entries){assert.ok(!seen.has(e.event_key));seen.add(e.event_key);}if(!page.has_more)break;const last=page.entries.at(-1);page=await queryLogs({before_at:last.occurred_at,before_key:last.event_key});}assert.ok(seen.size>20);checks++;
 const searched=await queryLogs({search:'dELivery HOUSEHOLD',category:'households',limit:100});assert.ok(searched.entries.length>0);assert.ok(searched.entries.every(e=>e.category==='households'&&e.household_name?.toLowerCase().includes('delivery household')));checks++;
 assert.equal((await queryLogs({search:'%'})).entries.length,0);checks++;
 await reject("select public.admin_query_logs('', 'invalid')",[],/Invalid log category/);
 await reject("select public.admin_query_logs('', '', '',null,null,now(),null,5)",[],/Invalid log filters/);
 await reject("select public.admin_query_logs('', '', '',now(),now()-interval '1 day')",[],/Invalid log filters/);
 await reject('select * from public.admin_session_audit',[],/permission denied/);
 await q("select set_config('request.jwt.claims','{}',false)");await reject("select public.admin_record_session('login')",[],/Verified sign-in session|Administrator access required/);
 await db.exec('RESET ROLE');
 const authSession='88888888-8888-4888-8888-888888888888';
 await q('insert into auth.sessions(id,user_id) values($1,$2)',[authSession,'11111111-1111-4111-8111-111111111111']);
 await q("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:'11111111-1111-4111-8111-111111111111',session_id:authSession})]);
 await db.exec('SET ROLE authenticated');
 await q("select public.admin_record_session('login')");await q("select public.admin_record_session('login')");
 assert.equal((await queryLogs({category:'login'})).entries.length,1);checks++;
 await q("select public.admin_record_session('logout_requested')");assert.equal((await queryLogs({category:'login'})).entries.length,2);checks++;
 await db.exec('RESET ROLE');
 await q("insert into auth.audit_log_entries(id,payload) values(gen_random_uuid(),$1)",[JSON.stringify({action:'login',actor_id:'11111111-1111-4111-8111-111111111111',provider:'email',access_token:'secret-must-not-appear'})]);
 await db.exec('SET ROLE authenticated');
 const loginLogs=await queryLogs({category:'login'});assert.equal(loginLogs.entries.length,3);assert.ok(!JSON.stringify(loginLogs).includes('secret-must-not-appear'));checks+=2;
 await db.exec('SET ROLE service_role');
 await q('select public.get_invitation_logged($1)',[code2]);await q('select public.get_invitation_logged($1)',[code2]);
 assert.equal(await scalar("select public.get_invitation_logged('AAAAAAAA') value"),null);checks++;
 await db.exec('SET ROLE authenticated');const opened=await queryLogs({category:'invitations',action:'opened'});assert.equal(opened.entries.length,1);assert.equal(opened.entries[0].household_id,h2);checks+=2;
 const guestLogs=await filteredLogs({categories:['rsvp','invitations'],actor:'guest'});
 assert.deepEqual(guestLogs.actions,['opened','response_submitted','submitted']);
 assert.deepEqual([...new Set(guestLogs.entries.map(entry=>entry.action))].sort(),guestLogs.actions);
 assert.ok(guestLogs.entries.every(entry=>entry.household_id===h2&&entry.actor_user_id===null));
 const adminRsvp=await filteredLogs({categories:['rsvp'],actions:['response_corrected','response_submitted'],actor:'admin'});
 assert.ok(adminRsvp.entries.length>0);
 assert.ok(adminRsvp.entries.every(entry=>entry.action==='response_corrected'));
 assert.ok(!adminRsvp.actions.includes('response_submitted'));
 const combined=await filteredLogs({
   categories:['rsvp','invitations'],actions:['response_corrected','response_submitted','opened'],
 });
 assert.deepEqual([...new Set(combined.entries.map(entry=>entry.action))].sort(),['opened','response_corrected','response_submitted']);
 const adminLogin=await filteredLogs({categories:['login'],actor:'admin'});
 assert.equal(adminLogin.entries.length,2);
 assert.ok(adminLogin.entries.every(entry=>entry.event_key.startsWith('app-session:')));
 assert.ok((await filteredLogs({categories:['login']})).entries.some(entry=>entry.event_key.startsWith('auth:')));
 const sameFilterPages=[];
 let guestPage=await filteredLogs({categories:['rsvp','invitations'],actor:'guest',limit:1});
 while(true){
   sameFilterPages.push(...guestPage.entries.map(entry=>entry.event_key));
   if(!guestPage.has_more) break;
   const {occurred_at,event_key}=guestPage.entries.at(-1);
   guestPage=await filteredLogs({categories:['rsvp','invitations'],actor:'guest',limit:1,before_at:occurred_at,before_key:event_key});
 }
 assert.deepEqual(sameFilterPages,guestLogs.entries.map(entry=>entry.event_key));
 checks+=11;
 await assert.rejects(()=>filteredLogs({categories:['rsvp','invalid']}),/Invalid log category/);checks++;
 await assert.rejects(()=>filteredLogs({actor:'unknown'}),/Invalid log filters/);checks++;
 const deliveryLogs=await queryLogs({category:'invitations',action:'sent'});assert.ok(deliveryLogs.entries.length>0);assert.ok(!JSON.stringify(deliveryLogs).includes('Synthetic message'));checks++;
 await db.exec('RESET ROLE');await q('update public.event_settings set is_published=false where id=1');await db.exec('SET ROLE service_role');
 assert.equal(await scalar('select public.get_invitation_logged($1) value',[dhCode]),null);checks++;
 await db.exec('RESET ROLE');await q('update public.event_settings set is_published=true where id=1');await db.exec('SET ROLE authenticated');
 await db.exec("SET ROLE authenticated;SET request.jwt.claim.sub='22222222-2222-4222-8222-222222222222'");
 for(const [sql,args] of [ ['select public.admin_save_household(null,$1)',[values]],['select public.admin_create_guest($1,$2)',[h1,{first_name:'No'}]],['select public.admin_move_guest($1,$2)',[g,h1]],["select public.admin_set_archived('guests',$1,true)",[g]],['select public.admin_save_contact(null,$1,$2)',[h1,{contact_type:'email',contact_value:'x'}]]])await reject(sql,args,/Administrator (access|session)/);
 await reject('select public.admin_save_delivery(null,$1,$2,null)',[dh,dv],/Administrator (access|session)/);
 await reject("select public.admin_set_food_access($1,false,true,'Denied')",[dh],/Administrator (access|session)/);
 await reject("select public.admin_correct_rsvp($1,$2,'attending','Denied')",[g,s1],/Administrator (access|session)/);
 await reject('select public.admin_query_logs()',[],/Administrator (access|session)/);
 await reject(filteredLogSql,['',[],[],'all',null,null,null,null,5],/Administrator (access|session)/);
 await reject("select public.admin_record_session('login')",[],/Administrator (access|session)/);
 assert.equal(await scalar('select count(*)::int value from public.management_audit'),0);checks++;
 await db.exec("SET ROLE anon;SET request.jwt.claim.sub=''");
 await reject('select public.admin_save_household(null,$1)',[values],/permission denied/);
 await reject('select * from public.management_audit',[],/permission denied/);
 await reject('select public.admin_query_logs()',[],/permission denied/);
 await reject(filteredLogSql,['',[],[],'all',null,null,null,null,5],/permission denied/);
 await reject("select public.get_invitation_logged('AAAAAAAA')",[],/permission denied/);
 await reject("select public.record_invitation_open('AAAAAAAA')",[],/permission denied/);
 await reject('select public.admin_save_venue(null,$1)',[{name:'No',timezone:'UTC'}],/permission denied/);
 await reject('select public.admin_save_session_assignments($1,$2)',[h1,'[]'],/permission denied/);

 if(process.env.DATABASE_URL){
   await db.exec("RESET ROLE;SET request.jwt.claim.sub='11111111-1111-4111-8111-111111111111'");
   const {Client}=require('pg');
   const clients=[new Client({connectionString:process.env.DATABASE_URL}),new Client({connectionString:process.env.DATABASE_URL})];
   await Promise.all(clients.map(async c=>{await c.connect();await c.query("SET request.jwt.claim.sub='11111111-1111-4111-8111-111111111111'");await c.query("SELECT set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:'11111111-1111-4111-8111-111111111111',session_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5'})]);}));
   try{
     const editHousehold=await create({household_name:'Concurrent admin edits'});
     const anotherHousehold=await create({household_name:'Independent admin edits'});
     const editValues=(id)=>withRecordRevision(db,"households",id,
       {...values,household_name:'Concurrent admin edits'});
     const firstEdit=await editValues(editHousehold);
     const independentEdit=await editValues(anotherHousehold);
     const editRace=await Promise.allSettled(clients.map((client,index)=>
       client.query('select public.admin_save_household($1,$2)',
         [editHousehold,{...firstEdit,notes:'Concurrent editor '+index}])));
     assert.equal(editRace.filter(result=>result.status==='fulfilled').length,1);
     assert.match(editRace.find(result=>result.status==='rejected').reason.message,/This record changed since you opened it/);
     await clients[1].query('select public.admin_save_household($1,$2)',[anotherHousehold,independentEdit]);checks++;
     const race=await create({household_name:'Concurrent RSVP'});
     await q('select public.admin_create_guest($1,$2)',[race,{first_name:'Concurrent'}]);
     const raceCode=await scalar('select invite_code value from public.households where id=$1',[race]);
     const results=await Promise.allSettled(clients.map(c=>c.query('select public.submit_household_rsvp($1,gen_random_uuid(),$2)',[raceCode,'[]'])));
     assert.equal(results.filter(x=>x.status==='fulfilled').length,1);assert.match(results.find(x=>x.status==='rejected').reason.message,/locked/);checks++;
     const retryHousehold=await create({household_name:'Concurrent retries'});
     await q('select public.admin_create_guest($1,$2)',[retryHousehold,{first_name:'Retry'}]);
     const retryCode=await scalar('select invite_code value from public.households where id=$1',[retryHousehold]);
     const retryResults=await Promise.all(clients.map(c=>c.query('select public.submit_household_rsvp($1,$2,$3) result',[retryCode,'44444444-4444-4444-8444-444444444444','[]'])));
     assert.equal(retryResults.filter(r=>r.rows[0].result.already_processed).length,1);checks++;
     const foodHouseholds=await Promise.all([create({household_name:'Food A'}),create({household_name:'Food B'})]);
     for(const id of foodHouseholds)await q('select public.admin_create_guest($1,$2)',[id,{first_name:'Food'}]);
     await q('update public.households set food=true where id=any($1::uuid[])',[foodHouseholds]);
     const codes=await Promise.all(foodHouseholds.map(id=>scalar('select invite_code value from public.households where id=$1',[id])));
     const food=await scalar("insert into public.food_items(name_en,quantity_needed) values('Test food',1) returning id value");
     const claims=await Promise.allSettled(clients.map((c,i)=>c.query('select public.set_household_food_claim($1,$2,1)',[codes[i],food])));
     assert.equal(claims.filter(r=>r.status==='fulfilled').length,1);assert.equal(await scalar('select sum(quantity)::int value from public.food_claims where food_item_id=$1',[food]),1);checks++;
     const archiveRace=await create({household_name:'Archive race'});
     await q('update public.households set food=true where id=$1',[archiveRace]);
     await q('select public.admin_create_guest($1,$2)',[archiveRace,{first_name:'Archive'}]);
     const archiveCode=await scalar('select invite_code value from public.households where id=$1',[archiveRace]);
     const food2=await scalar("insert into public.food_items(name_en,quantity_needed) values('Archive food',1) returning id value");
     const archiveResults=await Promise.allSettled([clients[0].query("select public.admin_set_archived('households',$1,true)",[archiveRace]),clients[1].query('select public.set_household_food_claim($1,$2,1)',[archiveCode,food2])]);
     assert.equal(archiveResults.filter(r=>r.status==='fulfilled').length,1);checks++;
   }finally{await Promise.all(clients.map(c=>c.end()));}
 }
 await db.close();console.log(`PASS: ${checks} household lifecycle, history, guest API and permission assertions on disposable PostgreSQL`);
})().catch(e=>{console.error(e);process.exit(1);});
