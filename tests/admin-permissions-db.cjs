// Disposable PostgreSQL only. Never changes hosted memberships or sends messages.
const fs=require('node:fs'),assert=require('node:assert/strict'),{PGlite}=require('@electric-sql/pglite');
(async()=>{const db=new PGlite();try{
const q=(sql,args=[])=>db.query(sql,args),value=async(sql,args=[])=>(await q(sql,args)).rows[0].value;
await db.exec(`CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role BYPASSRLS;CREATE SCHEMA auth;CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,email_confirmed_at timestamptz,encrypted_password text);CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid,created_at timestamptz DEFAULT now(),not_after timestamptz,user_agent text,refreshed_at timestamptz,updated_at timestamptz);CREATE TABLE auth.audit_log_entries(id uuid PRIMARY KEY,payload json,created_at timestamptz DEFAULT now());CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;GRANT USAGE ON SCHEMA auth TO authenticated,anon;`);
for(const file of fs.readdirSync('supabase/migrations').filter(f=>f.endsWith('.sql')).sort())await db.exec(fs.readFileSync('supabase/migrations/'+file,'utf8'));
const owner='11111111-1111-4111-8111-111111111111',viewer='22222222-2222-4222-8222-222222222222',custom='33333333-3333-4333-8333-333333333333',sid='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',vsid='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',csid='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3',other='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4';
await q("INSERT INTO auth.users(id,email,email_confirmed_at) VALUES($1,'owner@example.invalid',now()),($2,'viewer@example.invalid',now()),($3,'custom@example.invalid',now())",[owner,viewer,custom]);await q("INSERT INTO public.admins(user_id,name) VALUES($1,'Owner')",[owner]);await q("INSERT INTO public.admins(user_id,name,access_permissions) VALUES($1,'Viewer',app_private.permission_preset('view')),($2,'Custom',app_private.permission_preset('custom'))",[viewer,custom]);await q('INSERT INTO auth.sessions(id,user_id) VALUES($1,$2),($3,$4),($5,$6),($7,$2)',[sid,owner,vsid,viewer,csid,custom,other]);
await q("UPDATE auth.sessions SET refreshed_at='2026-11-08T13:00:00Z' WHERE id=$1",[sid]);
await q("UPDATE auth.sessions SET updated_at='2026-11-08T13:00:00Z' WHERE id=$1",[vsid]);
async function as(uid,session){await db.exec('RESET ROLE');await q("SELECT set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)",[uid,JSON.stringify({sub:uid,session_id:session})]);await db.exec('SET ROLE authenticated');}
const reject=async(sql,args=[],pattern=/not allowed|access|permission|row-level security|Full administrator|Suspend|verified|expired|revoked/i)=>assert.rejects(()=>q(sql,args),pattern);
await as(owner,sid);assert.equal(await value('SELECT public.is_admin() value'),true);const full=(await value('SELECT public.admin_get_access() value')).permissions;const household=await value("SELECT public.admin_save_household(null,'{\"household_name\":\"Private household\",\"planning_group_id\":\"general\",\"language\":\"en\",\"notes\":\"Private internal notes\"}') value");
const originalPlanning=await value('SELECT planning_config value FROM public.event_settings WHERE id=1');
const planning={groups:[{id:'speakers',names:{en:'Speakers',de:'Vortragende'}},...originalPlanning.groups],labels:{households:{en:'Bookings'},guests:{en:'Participants'}}};
const savePlanning='SELECT public.admin_save_planning_configuration($1,$2,$3,$4)';
await reject(savePlanning,[{...planning,groups:[]},originalPlanning,'conference','other'],/valid event planning/);
await q(savePlanning,[planning,originalPlanning,'conference','other']);
await reject(savePlanning,[planning,originalPlanning,'conference','other'],/changed/);
await reject(savePlanning,[{...planning,groups:planning.groups.slice(0,1)},planning,'conference','conference'],/Move households/);
await reject('SELECT public.admin_save_household(null,$1)',[{household_name:'Wrong group',planning_group_id:'missing',language:'en'}],/existing household group/);
const speaker=await value('SELECT public.admin_save_household(null,$1) value',[{household_name:'Example speaker',planning_group_id:'speakers',language:'en'}]);
assert.equal(await value('SELECT planning_group_id value FROM public.households WHERE id=$1',[speaker]),'speakers');
assert.deepEqual((await value('SELECT public.admin_load_data() value')).settings.planning_config,planning);
await q('UPDATE public.event_settings SET is_published=true WHERE id=1');
for(const rpc of ['get_public_event','get_public_event_v2'])assert.equal(await value('SELECT public.'+rpc+'() value'),null);
await q('UPDATE public.event_settings SET is_published=false WHERE id=1');
const sessions=await value('SELECT public.admin_list_sessions() value');
assert.equal(Date.parse(sessions.find(s=>s.id===sid).refreshed_at),Date.parse('2026-11-08T13:00:00Z'));
assert.equal(sessions.find(s=>s.id===vsid).refreshed_at,null,'An updated timestamp is not a refresh');
const previewQuery='SELECT public.admin_guest_preview($1,$2) value';
await q('SELECT public.admin_create_guest($1,$2)',[household,{first_name:'Draft guest'}]);
assert.equal(await value('SELECT invite_code value FROM public.households WHERE id=$1',[household]),null);
assert.equal((await value(previewQuery,[household,false])).invitation.guests[0].first_name,'Draft guest');
const sample=await value(previewQuery,[null,true]);
assert.equal(sample.eventData.event.is_published,false);
assert.equal(sample.invitation.guests[0].id,'sample');
assert.deepEqual(sample.food.claims,[]);
assert.equal(await value('SELECT public.get_public_event_v2() value'),null);
assert.equal(await value("SELECT has_function_privilege('anon','public.admin_guest_preview(uuid,boolean)','execute') value"),false);
const saveTemplate="SELECT public.admin_save_invitation_template(NULL,jsonb_build_object('name',gen_random_uuid()::text,'channels',jsonb_build_array($2::text),'versions',jsonb_build_object($1::text,jsonb_build_object('subject',$3::text,'body',$4::text))))";
const templateArgs=['en','email','Invite from {event_name}','Hello {household_name}\n{invitation_link}'];
const emailTemplate=(await q(saveTemplate,templateArgs)).rows[0].admin_save_invitation_template;
await reject(saveTemplate,['en','sms','','Missing link'],/link placeholder/);
await reject(saveTemplate,['en','email','{unknown}','{invitation_link}'],/placeholder/);
await q(saveTemplate,['en','sms','Subject','{invitation_link}']); // A shared template retains its dormant email subject.
await reject("INSERT INTO public.message_templates(template_key,template_name,delivery_channels,language_code,channel,body) VALUES('invitation:'||gen_random_uuid(),'Unchecked',ARRAY['sms'],'en','manual','{invitation_link}')");
assert.equal((await q("UPDATE public.message_templates SET body='Unchecked {invitation_link}' WHERE template_key=$1 RETURNING body",['invitation:'+emailTemplate])).rows.length,0);
await q(saveTemplate,['en','sms','','{invitation_link}']);
const linkOnly=(await q(saveTemplate,['en','sms','',''])).rows[0].admin_save_invitation_template;
assert.equal(await value("SELECT body value FROM public.message_templates WHERE template_key=$1",['invitation:'+linkOnly]),'{invitation_link}');
const named=(await value('SELECT public.admin_load_data() value')).invitationTemplates;
assert.equal(named.length,4);
const emailVersion=named.find(t=>t.channels.includes('email')).versions.en;
assert.equal(emailVersion.subject,templateArgs[2]);assert.equal(emailVersion.body,templateArgs[3]);
assert.equal(emailVersion.message_image,null);assert.equal(emailVersion.context_venue_id,null);assert.equal(emailVersion.context_session_id,null);
const view=JSON.parse(JSON.stringify(full));view.preset='view';for(const k of Object.keys(view.sections))view.sections[k]='view';for(const k of ['sendInvites','revokeSessions','exportBackup','restoreBackup'])view[k]=false;await reject('SELECT public.admin_save_access($1,$2,$3)',[owner,view,full],/Full administrator/);
await as(viewer,vsid);await reject(savePlanning,[planning,planning,'conference','conference']);assert.equal((await value(previewQuery,[null,false])).invitation,null);await reject(saveTemplate,templateArgs);assert.equal(await value("SELECT public.admin_has_permission('food') value"),true);assert.equal(await value("SELECT public.admin_has_permission('food','edit') value"),false);await reject('SELECT public.admin_save_household(null,$1)',[{household_name:'Denied',planning_group_id:'general',language:'en'}]);await reject('SELECT public.admin_export_backup()');await reject('SELECT public.admin_query_logs()');await reject('SELECT public.admin_save_access($1,$2,$2)',[viewer,full]);await reject('SELECT public.admin_prepare_invitation(\'new@example.invalid\',\'New\')');
// Invites View can read scoped RSVP history. The denial sweep below covers write RPCs.
await q('SELECT public.admin_household_rsvp_history($1)',[household]);
const checks=(await q("SELECT p.proname,ARRAY(SELECT format_type(t,NULL) FROM unnest(p.proargtypes::oid[]) t) types FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname LIKE 'admin_%' AND p.proname NOT IN ('admin_has_permission','admin_get_access','admin_load_data','admin_list_members','admin_list_invitations','admin_my_invitation','admin_accept_invitation','admin_finish_invitation','admin_record_session','admin_list_sessions','admin_revoke_session','admin_revoke_other_sessions','admin_session_invitation_locks','admin_guest_preview','admin_invitation_activity','admin_household_rsvp_history','admin_change_marker','admin_guest_overview')")).rows;for(const f of checks){await reject('SELECT public.'+f.proname+'('+f.types.map(t=>'NULL::'+t).join(',')+')');}assert.ok(checks.length>35);
await reject("INSERT INTO public.food_categories(name) VALUES('Denied')");await reject("INSERT INTO public.other_categories(name) VALUES('Denied')");assert.equal((await value('SELECT public.admin_list_sessions() value')).length,1);
await as(owner,sid);let perms=await value("SELECT app_private.permission_preset('custom') value").catch(()=>null); // helpers are intentionally not callable by authenticated
assert.equal(perms,null);await db.exec('RESET ROLE');perms=await value("SELECT app_private.permission_preset('custom') value");perms.sections.food='edit';perms.sections.invites='view';perms.sendInvites=true;await as(owner,sid);let original=(await value('SELECT public.admin_list_members() value')).find(a=>a.user_id===custom).access_permissions;await q('SELECT public.admin_save_access($1,$2,$3)',[custom,perms,original]);
await as(custom,csid);await reject(previewQuery,[null,true]);assert.equal(await value("SELECT public.admin_has_permission('sendInvites') value"),true);assert.equal((await q('SELECT * FROM public.households')).rows.length,0,'no direct household reads');const data=await value('SELECT public.admin_load_data() value');assert.ok(data.households.some(h=>h.id===household));assert.equal(data.households.find(h=>h.id===household).notes,undefined,'invites lookup does not leak household notes');assert.deepEqual(data.tasks,[]);assert.equal(data.invitationTemplates.find(t=>t.channels.includes('email')).versions.en.body,templateArgs[3]);await reject(saveTemplate,templateArgs);assert.deepEqual(data.admins,undefined);await q("INSERT INTO public.food_categories(name) VALUES('Allowed')");await reject("SELECT public.admin_save_delivery(null,$1,'{}',null)",[household]);await reject('SELECT public.admin_set_member_state($1,\'suspended\')',[owner]);await reject('SELECT public.admin_revoke_session($1)',[sid]);
// Invitation editing alone cannot use the scoped manual-sending RPC.
await as(owner,sid);
const draftOnly={...perms,sections:{...perms.sections,invites:'edit'},sendInvites:false};
await q('SELECT public.admin_save_access($1,$2,$3)',[custom,draftOnly,perms]);
await as(custom,csid);
await reject("SELECT public.admin_record_delivery_sent($1,1,null,'{}'::jsonb)",[household],/not allowed/);
await as(owner,sid);await q('SELECT public.admin_set_member_state($1,\'suspended\')',[custom]);await as(custom,csid);assert.equal(await value('SELECT public.is_admin() value'),false);await reject('SELECT public.admin_get_access()');await reject('SELECT public.admin_load_data()');assert.equal((await q('SELECT * FROM public.food_categories')).rows.length,0);
await as(owner,sid);await q('SELECT public.admin_set_member_state($1,\'active\')',[custom]);await as(custom,csid);assert.equal(await value('SELECT public.is_admin() value'),false,'reenabling does not reactivate revoked sessions');await as(owner,sid);await reject('SELECT public.admin_remove_member($1)',[viewer],/Suspend/);await q('SELECT public.admin_set_member_state($1,\'suspended\')',[viewer]);await q('SELECT public.admin_remove_member($1)',[viewer]);await q('SELECT public.admin_revoke_session($1)',[other]);assert.equal((await value('SELECT public.admin_list_sessions() value')).some(s=>s.id===other),false);await q('SELECT public.admin_revoke_session($1)',[sid]);await reject('SELECT public.admin_get_access()');assert.equal(await value('SELECT public.is_admin() value'),false);
await db.exec('RESET ROLE');assert.equal(await value('SELECT is_published value FROM public.event_settings WHERE id=1'),false);assert.ok(await value('SELECT count(*)::int value FROM app_private.admin_access_audit')>=5);console.log('PASS real permissions: live sessions, last Full administrator, read-only RPC/direct writes, private lookups, independent sending, suspension/re-enable, removal, revocation and audit.');
}finally{await db.close();}})().catch(e=>{console.error(e.message);process.exitCode=1;});
