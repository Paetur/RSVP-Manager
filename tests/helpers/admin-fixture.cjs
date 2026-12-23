// Synthetic browser data. All invitation codes and record IDs below are fabricated.
const mock = [
"window.RSVP_CONFIG={supabaseUrl:'https://synthetic.invalid',supabaseKey:'sb_publishable_synthetic'};",
"window.__fetchCount=0;",
"const h1='11111111-1111-4111-8111-111111111111',h2='22222222-2222-4222-8222-222222222222',h3='33333333-3333-4333-8333-333333333333';",
"const s1='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',cat1='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',cat2='cccccccc-cccc-4ccc-8ccc-cccccccccccc';",
"const fixtures={",
" event_settings:[{id:1,event_name:'Example celebration',event_type:'wedding',event_date:'2027-02-20',default_language:'fo',timezone:'Europe/Berlin',website_url:'https://synthetic.invalid/',rsvp_deadline:null,is_published:false,planning_config:{groups:[{id:'group_a',names:{en:'Example group A'}},{id:'group_b',names:{en:'Example group B'}}],labels:{households:{},guests:{}}}}],",
" event_sessions:[{id:s1,session_key:'dinner',name:'Dinner',sort_order:1,is_active:true,requires_rsvp:true}],",
" event_locations:[],",
" households:[{id:h1,household_name:'Example parent',invite_code:null,planning_group_id:'group_b',relation_group_id:cat1,parent_id:null,sort_order:1,rsvp_state:'open',language:'fo'},{id:h2,household_name:'Example child',invite_code:'EFGHJKLM',planning_group_id:'group_b',relation_group_id:cat1,parent_id:h1,sort_order:2,rsvp_state:'open',language:'fo'},{id:h3,household_name:'Example hill family',invite_code:'HJKLMNPQ',planning_group_id:'group_a',relation_group_id:cat2,parent_id:null,sort_order:1,rsvp_state:'open',language:'de'}],",
" guests:[{id:'55555555-5555-4555-8555-555555555555',household_id:h2,first_name:'Example',last_name:'Guest',language:'fo',is_child:false,relation:'Cousin',notes:'Invitation note',rsvp_status:'pending'},{id:'77777777-7777-4777-8777-777777777777',household_id:h2,first_name:'Nested',last_name:'Guest',language:'en',is_child:true,rsvp_status:'pending'}],",
" food_categories:[{id:cat1,name:'Main dishes',sort_order:1},{id:cat2,name:'Desserts',sort_order:2}],",
" food_items:[{id:'66666666-6666-4666-8666-666666666666',category:'Main dishes',name_en:'Sample dish',sort_order:1,quantity_needed:4,active:true}],",
" relation_groups:[{id:cat1,name:'Family',sort_order:1},{id:cat2,name:'Family',sort_order:1}],",
" guest_session_overrides:[],household_contacts:[],management_audit:[],food_claims:[],rsvp_submissions:[],household_session_defaults:[{household_id:h1,session_id:s1,is_invited:true}],event_content:[]",
"};",
"const client={auth:{getSession:async()=>({data:{session:{access_token:'synthetic-session-token'}}}),getUser:async()=>({data:{user:{id:h1,email:'test-admin@example.invalid',user_metadata:window.__personalProfile||{rsvp_interface_language:localStorage.getItem('rsvp-interface-language'),rsvp_interface_appearance:localStorage.getItem('event-appearance'),rsvp_interface_time_format:localStorage.getItem('rsvp-time-format')}}}}),refreshSession:async()=>{window.__refreshCount=(window.__refreshCount||0)+1;return {data:{session:{access_token:'synthetic-refreshed-token'}}};},signOut:async()=>({error:null})},rpc:async(name,args)=>{if(name==='admin_save_guest_details'){const result=args.p_guest_id?await client.rpc('admin_update_guest',Object.fromEntries(Object.entries({guest_id:args.p_guest_id,...args.p_values}).map(([k,v])=>['p_'+k,v]))):await client.rpc('admin_create_guest',{p_household_id:args.p_household_id,p_values:args.p_values});if(!result.error){const guest=fixtures.guests.find(g=>g.id===(args.p_guest_id||result.data));Object.assign(guest,{phone:args.p_values.phone,mobile:args.p_values.mobile,email:args.p_values.email,preferred_contact_method:args.p_values.preferred_contact_method});window.__guestContactSaves=(window.__guestContactSaves||0)+1;}return result;}if(name==='admin_move_household'){const row=fixtures.households.find(h=>h.id===args.p_household_id),rows=fixtures.households.filter(h=>h.parent_id===row.parent_id&&h.planning_group_id===row.planning_group_id&&h.relation_group_id===row.relation_group_id&&!h.archived_at).sort((a,b)=>(a.sort_order||0)-(b.sort_order||0)||a.household_name.localeCompare(b.household_name)),index=rows.findIndex(h=>h.id===row.id),target=index+args.p_direction;if(target>=0&&target<rows.length){[rows[index],rows[target]]=[rows[target],rows[index]];rows.forEach((h,i)=>h.sort_order=i+1);}return {data:null,error:null};}if(name==='admin_order_guest'){const row=fixtures.guests.find(g=>g.id===args.p_guest_id),rows=fixtures.guests.filter(g=>g.household_id===row.household_id&&!g.archived_at).sort((a,b)=>(a.sort_order??Infinity)-(b.sort_order??Infinity)||Number(!!a.is_child)-Number(!!b.is_child)||a.first_name.localeCompare(b.first_name)),index=rows.findIndex(g=>g.id===row.id),target=index+args.p_direction;if(target>=0&&target<rows.length){[rows[index],rows[target]]=[rows[target],rows[index]];rows.forEach((g,i)=>g.sort_order=i+1);}return {data:null,error:null};}if(name==='admin_set_household_primary_guest'){fixtures.households.find(h=>h.id===args.p_household_id).primary_guest_id=args.p_guest_id;return {data:null,error:null};}if(name==='admin_save_translations'){for(const change of args.p_changes){const result=await client.rpc('admin_save_translation',{p_key:change.key,p_language:change.language,p_value:change.value});if(result.error)return result;}return {data:null,error:null};}if(window.__managementRpc){const r=window.__managementRpc(name,args);if(r)return r;}if(name==='admin_update_guest'){window.__lastGuestUpdate=args;const guest=fixtures.guests.find(g=>g.id===args.p_guest_id);if(!guest)return {data:null,error:{message:'No guest'}};Object.assign(guest,{first_name:args.p_first_name,last_name:args.p_last_name,courtesy_title:args.p_courtesy_title,relation:args.p_relation,language:args.p_language,is_child:args.p_is_child,dietary_requirements:args.p_dietary_requirements,notes:args.p_notes});return {data:null,error:null};}return name==='is_admin'?{data:true}:name==='admin_list_members'?{data:[{name:'Example admin',email:'test-admin@example.invalid',user_id:h1}]}:{data:null,error:null};},from(name){return {select(){if(name==='event_settings')window.__fetchCount++;const query={eq(){return query;},order(){return query;},limit(){return query;},then(resolve){return Promise.resolve({data:fixtures[name]||[],error:null}).then(resolve);}};return query;}}}};",
"window.__fixtures=fixtures;window.__calls=[];",
`const fixtureFrom = client.from.bind(client);
client.from = table => {
  const fixture = fixtureFrom(table);
  if (!["invitation_send_queue", "invitation_deliveries"].includes(table)) return fixture;
  const select = fixture.select.bind(fixture);
  fixture.select = (fields = "*") => {
    const query = select(fields);
    const eq = query.eq.bind(query);
    query.eq = (key, value) => {
      const match = eq(key, value);
      match.maybeSingle = async () => {
        const override = window.__readScopedFixture?.({ table, fields, key, value });
        if (override) return override;
        const row = fixtures[table].find(item => item[key] === value);
        if (!row) return { data: null };
        if (fields === "*") return { data: structuredClone(row) };
        const columns = fields.split(",").map(field => field.trim());
        return { data: Object.fromEntries(columns.map(field => [field, row[field]])) };
      };
      return match;
    };
    return query;
  };
  return fixture;
};`,
"window.__managementRpc=(name,args)=>{window.__calls.push({name,args});if(window.__failNext){window.__failNext=false;return {error:{message:'Simulated save failure'}};}let data=null;if(name==='admin_save_household_with_food'){const {primary_guest_id,primary_contact_id,primary_contact,...values}=args.p_values;const household=fixtures.households.find(h=>h.id===args.p_id);Object.assign(household,values,args.p_food===null?{}:{food:args.p_food});if(primary_guest_id!==undefined||primary_contact_id||primary_contact){for(const contact of fixtures.household_contacts.filter(c=>c.household_id===args.p_id))contact.is_household_primary=null;household.primary_guest_id=primary_guest_id??null;if(primary_contact_id)fixtures.household_contacts.find(c=>c.id===primary_contact_id).is_household_primary=true;if(primary_contact){let contact=fixtures.household_contacts.find(c=>c.id===primary_contact.id);if(!contact){contact={id:crypto.randomUUID(),household_id:args.p_id};fixtures.household_contacts.push(contact);}Object.assign(contact,{...primary_contact,id:contact.id,is_household_primary:true});}}return {data:args.p_id,error:null};}if(name==='admin_save_household'){if(args.p_id)Object.assign(fixtures.households.find(h=>h.id===args.p_id),args.p_values);else{data=crypto.randomUUID();fixtures.households.push({id:data,...args.p_values,invite_code:'TESTABCD',rsvp_state:'open'});}}else if(name==='admin_create_guest'){data=crypto.randomUUID();fixtures.guests.push({id:data,household_id:args.p_household_id,...args.p_values,rsvp_status:'pending'});}else if(name==='admin_move_guest'){fixtures.guests.find(g=>g.id===args.p_guest_id).household_id=args.p_household_id;}else if(name==='admin_set_archived'){fixtures[args.p_entity].find(x=>x.id===args.p_id).archived_at=args.p_archived?new Date().toISOString():null;}else if(name==='admin_save_contact'){if(args.p_id)Object.assign(fixtures.household_contacts.find(c=>c.id===args.p_id),args.p_values);else{data=crypto.randomUUID();fixtures.household_contacts.push({id:data,household_id:args.p_household_id,...args.p_values});}}else if(name==='admin_save_venue'||name==='admin_save_venue_with_translations'){if(args.p_id)Object.assign(fixtures.event_locations.find(v=>v.id===args.p_id),args.p_values,{welcome_en:args.p_translations?.en});else{data=crypto.randomUUID();fixtures.event_locations.push({id:data,...args.p_values,welcome_en:args.p_translations?.en});}}else if(name==='admin_save_session'){if(args.p_id)Object.assign(fixtures.event_sessions.find(v=>v.id===args.p_id),args.p_values);else{data=crypto.randomUUID();fixtures.event_sessions.push({id:data,...args.p_values});}}else if(name==='admin_save_session_assignments'){window.__lastAssignments=args;for(const a of args.p_assignments){const table=a.guest_id?fixtures.guest_session_overrides:fixtures.household_session_defaults;const key=a.guest_id?'guest_id':'household_id';const id=a.guest_id||args.p_household_id;const i=table.findIndex(x=>x[key]===id&&x.session_id===a.session_id);if(i>=0)table.splice(i,1);if(a.is_invited!==null)table.push({[key]:id,session_id:a.session_id,is_invited:a.is_invited});}}else return null;return {data,error:null};};",
"fixtures.guest_session_responses=[];fixtures.invitation_send_queue=[];fixtures.invitation_deliveries=[];fixtures.invitation_delivery_audit=[];fixtures.rsvp_household_audit=[];fixtures.rsvp_response_audit=[];\nconst priorManagement=window.__managementRpc;window.__managementRpc=(name,a)=>{if(name==='admin_save_household'&&window.__permissionOnce){window.__permissionOnce=false;return {error:{code:'42501',message:'permission denied for function admin_save_household'}};}let data=null;const now=new Date().toISOString();const h=fixtures.households.find(h=>h.id===a?.p_household_id);if(name==='admin_set_food_access'){h.food=a.p_enabled;}else if(name==='admin_correct_rsvp'){let r=fixtures.guest_session_responses.find(r=>r.guest_id===a.p_guest_id&&r.session_id===a.p_session_id);if(r)r.rsvp_status=a.p_status;else fixtures.guest_session_responses.push({guest_id:a.p_guest_id,session_id:a.p_session_id,rsvp_status:a.p_status});}else if(name==='admin_authorize_late_rsvp'){h.late_submission_until=a.p_until;}else if(name==='admin_save_delivery'){if(a.p_id){const q=fixtures.invitation_send_queue.find(q=>q.id===a.p_id);Object.assign(q,a.p_values,{revision:q.revision+1,updated_at:now});data=q.id;}else{data=crypto.randomUUID();fixtures.invitation_send_queue.push({id:data,household_id:a.p_household_id,...a.p_values,revision:1,created_at:now,updated_at:now,recipient_snapshot:{contact_name:h.household_name,contact_value:h.household_name}});}}else if(name==='admin_record_delivery_sent'){const q=fixtures.invitation_send_queue.find(q=>q.id===a.p_queue_id);q.status='sent';q.revision++;q.updated_at=now;data=crypto.randomUUID();fixtures.invitation_deliveries.push({id:data,queue_id:q.id,confirmed_at:now,confirmed_by:h1,delivery_note:a.p_note});}else return priorManagement(name,a);window.__calls.push({name,args:a});return {data,error:null};};\n",
`window.__logFixtures=Array.from({length:55},(_,i)=>({
  event_key:'sample:'+String(100-i),occurred_at:new Date(Date.UTC(2026,9,31,12,59-i)).toISOString(),
  category:['households','rsvp','invitations','login'][i%4],action:['update','response_corrected','opened','login'][i%4],
  household_id:i%4===3?null:h2,household_name:i%4===3?null:'Example child',
  subject:['Example child','Edited Guest','Invitation opened','Administrator session'][i%4],
  actor_user_id:i%4===2?null:h1,actor:i%4===2?'Guest':'Example admin',
  details:i%4===0?{before:{language:'fo',phone:'+298 123456'},after:{language:'de',phone:'+298 654321'}}:
    {reason:i%4===1?'Guest confirmed their updated plans.':null,source:'Synthetic preview'}
}));
const priorLogRpc=window.__managementRpc;
window.__managementRpc=(name,args)=>{
  if(!['admin_query_logs','admin_query_logs_filtered'].includes(name))return priorLogRpc(name,args);
  window.__lastLogQuery=args;
  window.__calls.push({name,args});
  const categories=args.p_categories||[args.p_category].filter(Boolean);
  const includedActions=args.p_actions||[args.p_action].filter(Boolean);
  const actor=args.p_actor||'all';
  const isGuest=e=>!e.actor_user_id&&(
    e.category==='rsvp'&&['submitted','response_submitted'].includes(e.action)||
    e.category==='invitations'&&e.action==='opened'
  );
  const isAdmin=e=>e.actor_user_id&&!e.event_key.startsWith('auth:');
  const scoped=window.__logFixtures.filter(e=>
    (!categories.length||categories.includes(e.category))&&
    (actor==='all'||(actor==='guest'?isGuest(e):isAdmin(e)))
  );
  const actions=[...new Set(scoped.map(e=>e.action))].sort();
  const entries=scoped.filter(e=>
    (!includedActions.length||includedActions.includes(e.action))&&
    (!args.p_search||JSON.stringify(e).toLowerCase().includes(args.p_search.toLowerCase()))&&
    (!args.p_from||e.occurred_at>=args.p_from)&&(!args.p_to||e.occurred_at<args.p_to)&&
    (!args.p_before_at||e.occurred_at<args.p_before_at||
      (e.occurred_at===args.p_before_at&&e.event_key<args.p_before_key))
  ).sort((a,b)=>b.occurred_at.localeCompare(a.occurred_at)||b.event_key.localeCompare(a.event_key));
  return {data:{entries:entries.slice(0,args.p_limit),has_more:entries.length>args.p_limit,actions},error:null};
};`,
`const beforeRsvpEditRpc=window.__managementRpc;
window.__managementRpc=(name,args)=>{
  if(name!=='admin_edit_household_rsvp')return beforeRsvpEditRpc(name,args);
  window.__calls.push({name,args});
  if(window.__failRsvpEdit){window.__failRsvpEdit=false;return {error:{message:'Synthetic RSVP save failure'}};}
  const h=fixtures.households.find(row=>row.id===args.p_household_id);
  const {guests=[],responses=[],food}=args.p_changes;
  for(const {sessions=[],...guest} of guests){
    fixtures.guests.push({...guest,household_id:h.id});
    for(const {session_id,invited} of sessions)if(invited!==null)
      fixtures.guest_session_overrides.push({guest_id:guest.id,session_id,is_invited:invited});
  }
  for(const {guest_id,session_id,status} of responses){
    const existing=fixtures.guest_session_responses.find(r=>r.guest_id===guest_id&&r.session_id===session_id);
    if(existing)existing.rsvp_status=status;
    else fixtures.guest_session_responses.push({guest_id,session_id,rsvp_status:status});
  }
  if(food)h.food_interest=food.interest;
  return {data:null,error:null};
};`,
"window.__adminInvitations=[{id:'99999999-9999-4999-8999-999999999991',email:'alex@example.invalid',name:'Alex Example',status:'pending',delivery_state:'sent',expires_at:'2027-01-01T12:00:00Z'},{id:'99999999-9999-4999-8999-999999999992',email:'jo@example.invalid',name:'Jo Example',status:'pending',delivery_state:'failed',last_error_code:'email_address_not_authorized',expires_at:'2027-01-01T12:00:00Z'}];\nconst originalInvitationRpc=client.rpc;client.rpc=async(name,args)=>{if(name==='is_admin'&&window.__invitedOnly)return {data:false};if(name==='admin_my_invitation')return {data:{id:'99999999-9999-4999-8999-999999999993',email:'invited@example.invalid',name:'Invited Example',needs_password:true}};if(name==='admin_accept_invitation'){window.__invitedOnly=false;window.__acceptedInvitation=args;return {data:null,error:null};}if(name==='admin_list_invitations')return {data:window.__adminInvitations};if(name==='admin_cancel_invitation'){window.__adminInvitations=window.__adminInvitations.filter(i=>i.id!==args.p_id);return {data:null,error:null};}return originalInvitationRpc(name,args);};client.auth.updateUser=async values=>{if(values.password)window.__passwordUpdated=true;if(values.data)window.__personalProfile={...(await client.auth.getUser()).data.user.user_metadata,...values.data};return client.auth.getUser();};\n",
"const permissionSections=['venues','households','food','other','invites','languages','settings','administrators'];window.__accessPermissions={preset:'full',sections:Object.fromEntries(permissionSections.map(k=>[k,'edit'])),sendInvites:true,exportBackup:true,restoreBackup:true,revokeSessions:true};const beforeAccessRpc=client.rpc;client.rpc=async(name,args)=>{if(name==='admin_authorize_device_send')return {data:true};if(name==='admin_get_access')return {data:{user_id:h1,state:'active',permissions:window.__accessPermissions,session_id:s1}};if(name==='admin_list_sessions')return {data:[]};if(name==='admin_list_members'){const result=await beforeAccessRpc(name,args);return {data:(result.data||[]).map(a=>({...a,access_state:a.access_state||'active',access_permissions:a.access_permissions||window.__accessPermissions}))};}if(name==='admin_load_data'){window.__fetchCount++;return {data:{languages:fixtures.event_languages||[],settings:fixtures.event_settings[0]||null,sessions:fixtures.event_sessions,locations:fixtures.event_locations,households:fixtures.households,guests:fixtures.guests,food:fixtures.food_items,claims:fixtures.food_claims,submissions:fixtures.rsvp_submissions,defaults:fixtures.household_session_defaults,content:fixtures.event_content,relationGroups:fixtures.relation_groups,foodCategories:fixtures.food_categories,foodTypes:fixtures.food_item_types||[],contacts:fixtures.household_contacts,overrides:fixtures.guest_session_overrides,responses:fixtures.guest_session_responses,queue:fixtures.invitation_send_queue,deliveries:fixtures.invitation_deliveries,tasks:fixtures.other_items||[],otherCategories:fixtures.other_categories||[]}};}return beforeAccessRpc(name,args);};",
"window.supabase={createClient:()=>client};const localeFetch=window.fetch.bind(window);window.fetch=async(url,options)=>{if(String(url).includes('/locales/')||String(url).includes('/version.json'))return localeFetch(url,options);if(String(url).includes('/functions/v1/admin-invitations')){if(!options.headers.Authorization.startsWith('Bearer synthetic-'))throw Error('Missing invitation session');window.__invitationSends=(window.__invitationSends||0)+1;const a=JSON.parse(options.body);if(window.__failInvitation){window.__failInvitation=false;return new Response(JSON.stringify({error:'Configure custom SMTP before sending.'}),{status:400});}if(!a.id)window.__adminInvitations.push({id:crypto.randomUUID(),email:a.email,name:a.name,delivery_state:'sent',status:'pending',expires_at:'2027-01-01T12:00:00Z'});return new Response(JSON.stringify({message:'Invitation email accepted by the email service.'}),{status:200});}if(String(url).includes('/rest/v1/rpc/')){if(!/^Bearer synthetic-/.test(options.headers.Authorization))throw Error('Missing explicit session token');const name=String(url).split('/').pop();const r=await client.rpc(name,JSON.parse(options.body));return new Response(JSON.stringify(r.error||(r.data??null)),{status:r.error?(r.error.code==='42501'?401:400):200,headers:{'Content-Type':'application/json'}});}throw Error('Unexpected fetch');};"
].join('\n');

// Adapt legacy synthetic fixtures to the invitation-scoped event envelope.
module.exports = {mock:mock+`
const restoreOptionsRpc=client.rpc;
client.rpc=async(name,args)=>{
  if(name==='admin_backup_restore_options')return {data:{
    destination_empty:true,
    destination_unpublished:fixtures.event_settings[0]?.is_published===false,
    same_installation:false
  }};
  return restoreOptionsRpc(name,args);
};
window.supabase.createClient=()=>new Proxy(client,{get(target,key){if(key==='functions')return {invoke:async(...args)=>{const result=await target.functions.invoke(...args);if(args[1]?.body?.action==='get_household_food'&&result?.data&&result.data.interest===undefined)result.data={...result.data,stage:'selection',interest:true};if(args[1]?.body?.action==='get_invitation_v2'&&result?.data&&!result.data.eventData)result.data={...result.data,eventData:(await target.rpc('get_public_event_v2')).data};return result;}};return target[key];}});
`};
