import assert from 'node:assert/strict';
import fs from 'node:fs';
import {PGlite} from '@electric-sql/pglite';

const db=new PGlite();
const admin='00000000-0000-0000-0000-000000000001';
const otherAdmin='00000000-0000-0000-0000-000000000002';
const tour='10000000-0000-0000-0000-000000000001';
const general='10000000-0000-0000-0000-000000000002';
const as=async(role,user='')=>{
 await db.exec('reset role');
 await db.query("select set_config('request.jwt.claim.sub',$1,false)",[user]);
 await db.exec(`set role ${role}`);
};
const scalar=async(sql,args=[]) => (await db.query(`select ${sql} as result`,args)).rows[0].result;
const save=(...values)=>scalar('to_jsonb(public.hub_save_announcement($1,$2,$3,$4,$5,$6,$7,$8,$9,$10))',values);
const snapshot=()=>scalar('public.hub_notification_snapshot()');
try {
 await db.exec(`
  create role anon;
  create role authenticated;
  create role service_role bypassrls;
  create schema auth;
  create function auth.uid() returns uuid language sql stable
   as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
  grant usage on schema auth to anon, authenticated;
  create schema cron;
  create function cron.schedule(text,text,text) returns int language sql as $$ select 1 $$;
  create publication supabase_realtime;
  create table public.admin_users(user_id uuid primary key);
  grant select on public.admin_users to service_role;
  insert into public.admin_users values ('${admin}'),('${otherAdmin}');
  create function public.staff_hub_is_admin() returns boolean language sql stable security definer set search_path=''
   as $$ select exists(select 1 from public.admin_users where user_id=auth.uid()) $$;
  create table public.staff_hub_weeks(week_start date, revision bigint, state jsonb);
  create table public.staff_hub_directory(slot int, name text);
  insert into public.staff_hub_directory values (0,'Alex'),(1,'Ruby');
  create function public.staff_hub_shift_bounds(text) returns text[] language sql immutable
   as $$ select array['17:00','21:00'] $$;
  create function public.staff_hub_request_key(jsonb) returns text language sql immutable as $$ select $1->>'id' $$;
  create function public.staff_hub_request_kind(jsonb) returns text language sql immutable as $$ select $1->>'kind' $$;
  grant insert,update,select on public.staff_hub_weeks to anon,authenticated;
 `);
 for(const file of fs.readdirSync('supabase/migrations').filter(name =>
   /^20261206\d{6}_.*\.sql$|^\d{14}_staff_hub_(liquor_.*|announcements|quiet_unavailable_(?:marks|clears)|(?:hide|purge)_expired_tour_activity|app_badges|latest_badges)\.sql$/.test(name)).sort()){
   await db.exec(fs.readFileSync(`supabase/migrations/${file}`,'utf8')
     .replace(/^create extension if not exists (?:pg_net|pg_cron);\r?\n/gm,''));
 }
 await db.exec(`
 -- Match the existing service role SELECT privilege in Supabase.
 grant select on public.hub_announcements to service_role;
 insert into public.hub_push_devices values
 ('https://example.test/admin',gen_random_uuid(),'${admin}','',''),
 ('https://example.test/other-admin',gen_random_uuid(),'${otherAdmin}','',''),
 ('https://example.test/staff-one',gen_random_uuid(),null,'',''),
 ('https://example.test/staff-two',gen_random_uuid(),null,'','');
 `);
 const tourArgs=[tour,0,'tour',null,'Use front door','2099-12-12','12:00',25,3,28];
 const generalArgs=[general,0,'general','Safety briefing','Read the updated checklist.','2099-12-13',null,null,null,null];
 await as('anon');
 await assert.rejects(save(...tourArgs),{code:'42501'});
 await as('authenticated','00000000-0000-0000-0000-000000000099');
 await assert.rejects(save(...tourArgs),{code:'42501'});
 await assert.rejects(db.query('select public.hub_delete_announcement($1,1)',[tour]),{code:'42501'});
 await as('authenticated',admin);
 await assert.rejects(db.query('update public.hub_announcements set notes=\'other\''),{code:'42501'});
 await assert.rejects(save(...tourArgs.slice(0,5),'2000-10-01',...tourArgs.slice(6)),{code:'22023'});
 const created=await save(...tourArgs);
 assert.equal(created.title,'Tour Group Booking');
 assert.equal(new Date(created.expires_at).toISOString(),'2099-12-12T13:00:00.000Z');
 assert.deepEqual(await save(...tourArgs),created);
 let edited=await save(tour,1,'tour',null,'Quiet update','2099-12-12','12:00',25,3,28);
 assert.equal(edited.revision,2);
 edited=await save(tour,2,'tour',null,'Quiet update','2099-12-13','13:15',30,4,34);
 assert.equal(edited.revision,3);
 assert.equal((await save(tour,2,'tour',null,'Quiet update','2099-12-13','13:15',30,4,34)).revision,3);
 await assert.rejects(save(tour,2,'tour',null,'Other change','2099-12-13','13:15',30,4,34),{code:'40001'});
 await save(...generalArgs);
 assert.equal((await snapshot()).notices.length,0);
 await as('anon');
 let staff=await snapshot();
 assert(Number.isSafeInteger(staff.badge_at));
 await assert.rejects(scalar('public.hub_push_badge_snapshot($1)',['https://example.test/staff-one']),{code:'42501'});
 assert.deepEqual(staff.notices.map(item=>item.kind),['announcement_new','announcement_updated','announcement_new']);
 assert.match(staff.notices[2].message,/Tour Group · 12 Dec, 12:00 pm\n25 guests \+ 3 drivers · 28 meals/);
 assert.equal(staff.announcements.length,2);

 const week='2099-12-07';
 const first={cells:[['','','','59']],requests:[],transfers:[],serviceRequests:[]};
 await db.query('insert into public.staff_hub_weeks values($1,1,$2)',[week,first]);
 const second={...first,cells:[['','','','']],transfers:[{from:0,to:1,col:3,source:'59',target:'',status:'pending'}]};
 await db.query('update public.staff_hub_weeks set revision=2,state=$2 where week_start=$1',[week,second]);
 assert.equal((await snapshot()).notices.length,3);
 await as('authenticated',admin);
 let manager=await snapshot();
 assert.deepEqual(manager.notices.map(item=>item.kind),['pending','changed']);
 assert.match(manager.notices[0].message,/Transfer · Alex → Ruby.*Dinner/);
 assert.match(manager.notices[0].message,/Alex.*Dinner.*17:00–21:00 → No shift/);
 const published={...second,published:{cells:second.cells}};
 await db.query('update public.staff_hub_weeks set revision=3,state=$2 where week_start=$1',[week,published]);
 await db.query('update public.staff_hub_weeks set revision=4,state=$2 where week_start=$1',
   [week,{...published,cells:[['','','','59']]}]);
 assert.equal((await snapshot()).notices.length,2);
 await as('authenticated',otherAdmin);
 assert.equal((await snapshot()).notices.length,3);

 await as('service_role');
 const staffBadge=await scalar('public.hub_push_badge_snapshot($1)',['https://example.test/staff-one']);
 assert.equal(staffBadge.adminId,null);
 assert(!staffBadge.ordinary.includes(String(staff.notices[2].id)));
 assert(staffBadge.ordinary.includes(String(staff.notices[1].id)));
 const managerBadge=await scalar('public.hub_push_badge_snapshot($1)',['https://example.test/admin']);
 assert.equal(managerBadge.adminId,admin);
 assert.deepEqual(new Set(managerBadge.ordinary),new Set(manager.notices.map(item=>String(item.id))));
 assert.equal(await scalar('public.hub_push_badge_snapshot($1)',['https://example.test/unknown']),null);
 const {rows:jobs}=await db.query('select * from public.hub_claim_push()');
 assert.equal(jobs.filter(item=>item.kind.startsWith('announcement_')).length,6);
 assert(jobs.filter(item=>item.kind.startsWith('announcement_')).every(item=>item.endpoint.includes('staff-')&&item.announcement_id));
 assert.equal(jobs.filter(item=>item.kind==='published').length,2);
 assert.equal(jobs.filter(item=>item.endpoint.endsWith('/other-admin')&&item.kind==='changed').length,2);
 assert.equal(jobs.filter(item=>item.endpoint.endsWith('/admin')&&item.kind==='changed').length,1);
 assert.equal((await db.query('select * from public.hub_claim_push()')).rows.length,0);

 await as('authenticated',admin);
 await assert.rejects(db.query('select public.hub_delete_announcement($1,2)',[tour]),{code:'40001'});
 await db.query('select public.hub_delete_announcement($1,3)',[tour]);
 await db.query('select public.hub_delete_announcement($1,3)',[tour]);
 await as('anon');
 staff=await snapshot();
 assert.equal(staff.notices.filter(item=>item.kind==='announcement_cancelled').length,1);
 assert.deepEqual(staff.announcements.map(item=>item.id),[general]);
 assert(staff.notices.some(item=>item.kind==='published'));
 await as('service_role');
 const afterCancel=await scalar('public.hub_push_badge_snapshot($1)',['https://example.test/staff-one']);
 for(const notice of staff.notices.filter(n=>n.announcement_id===tour)){
   assert(!afterCancel.ordinary.includes(String(notice.id)));
 }
 await as('postgres');
 await db.query("update public.hub_announcements set expires_at=now()-interval '1 minute' where id=$1",[general]);
 await as('authenticated',admin);
 manager=await snapshot();
 assert.deepEqual(manager.announcements.map(item=>item.id),[general]);
 await as('anon');
 assert.equal((await snapshot()).announcements.length,0);
 await as('authenticated',admin);
 await db.query('select public.hub_delete_announcement($1,1)',[general]);
 await as('anon');
 assert.equal((await snapshot()).notices.filter(item=>item.kind==='announcement_cancelled').length,1);
 // A staff availability mark survives the write without creating a notice or push.
 const quietWeek='2099-12-14';
 const blank={...first,cells:[['','','','']]};
 await db.query('insert into public.staff_hub_weeks values($1,1,$2)',[quietWeek,blank]);
 const unavailable={...first,cells:[['','','unavailable','']]};
 await db.query('update public.staff_hub_weeks set revision=2,state=$2 where week_start=$1',[quietWeek,unavailable]);
 assert.equal(await scalar("(select state#>>'{cells,0,2}' from public.staff_hub_weeks where week_start=$1)",[quietWeek]),'unavailable');
 await as('authenticated',admin);
 assert(!(await snapshot()).notices.some(item=>item.week_start===quietWeek));
 await as('service_role');
 assert.equal((await db.query('select * from public.hub_claim_push() where week_start=$1',[quietWeek])).rows.length,0);

 // Clearing the mark also saves without a notice or push.
 await as('anon');
 await db.query('update public.staff_hub_weeks set revision=3,state=$2 where week_start=$1',[quietWeek,blank]);
 assert.equal(await scalar("(select state#>>'{cells,0,2}' from public.staff_hub_weeks where week_start=$1)",[quietWeek]),'');
 await as('authenticated',admin);
 assert(!(await snapshot()).notices.some(item=>item.week_start===quietWeek));
 await as('service_role');
 assert.equal((await db.query('select * from public.hub_claim_push() where week_start=$1',[quietWeek])).rows.length,0);

 // A pending transfer in the same write is still delivered to admins.
 await as('anon');
 const mixed={...unavailable,cells:[['','','unavailable',''],['','','unavailable','']],transfers:second.transfers};
 await db.query('update public.staff_hub_weeks set revision=4,state=$2 where week_start=$1',[quietWeek,mixed]);
 await as('authenticated',admin);
 const mixedNotices=(await snapshot()).notices.filter(item=>item.week_start===quietWeek);
 assert.deepEqual(mixedNotices.map(item=>item.kind),['pending']);
 assert.match(mixedNotices[0].message,/Transfer/);
 assert.doesNotMatch(mixedNotices[0].message,/Unavailable/);
 await as('service_role');
 const mixedPush=(await db.query('select * from public.hub_claim_push() where week_start=$1',[quietWeek])).rows;
 assert.equal(mixedPush.length,2);
 assert(mixedPush.every(item=>item.kind==='pending'));

 // Active tours, reschedules and cancellations share the Sydney midnight deadline.
 const nightTour='10000000-0000-0000-0000-000000000003';
 const nightCancellation='10000000-0000-0000-0000-000000000004';
 await as('authenticated',admin);
 await save(nightTour,...tourArgs.slice(1));
 const rescheduled=await save(nightTour,1,'tour',null,'Late arrival','2099-12-14','19:30',25,3,28);
 await save(nightCancellation,...tourArgs.slice(1));
 await db.query('select public.hub_delete_announcement($1,1)',[nightCancellation]);
 await as('anon');
 staff=await snapshot();
 assert.equal(staff.notices.filter(n=>n.announcement_id===nightTour).length,2);
 assert(staff.notices.filter(n=>n.announcement_id===nightTour).every(n=>n.tour_expires_at===rescheduled.expires_at));
 assert(staff.notices.some(n=>n.announcement_id===nightCancellation&&n.kind==='announcement_cancelled'&&n.tour_expires_at));
 await as('postgres');
 await db.query("update public.hub_announcements set expires_at=now()-interval '1 second' where id=any($1::uuid[])",
   [[nightTour,nightCancellation]]);
 assert.equal(await scalar('(select count(*)::int from public.hub_announcements where id=any($1::uuid[]))',[[nightTour,nightCancellation]]),2);
 assert.equal(await scalar('(select count(*)::int from public.hub_notices where announcement_id=any($1::uuid[]))',[[nightTour,nightCancellation]]),4);
 await as('authenticated',admin);
 assert(!(await snapshot()).announcements.some(item=>item.id===nightTour));
 await as('anon');
 staff=await snapshot();
 assert(!staff.announcements.some(item=>item.id===nightTour));
 assert(!staff.notices.some(item=>[nightTour,nightCancellation].includes(item.announcement_id)));
 assert(staff.notices.some(item=>item.announcement_id===general));
 await as('service_role');
 const midnightPush=await db.query('select * from public.hub_claim_push() where announcement_id=any($1::uuid[])',
   [[nightTour,nightCancellation]]);
 assert.equal(midnightPush.rows.length,0);
 await assert.rejects(scalar('public.hub_purge_expired_tours()'),{code:'42501'});
 await as('authenticated',admin);
 await assert.rejects(scalar('public.hub_purge_expired_tours()'),{code:'42501'});
 await as('postgres');
 const dueIds=[nightTour,nightCancellation];
 const queuedBefore=await scalar('(select count(*)::int from public.hub_push_queue q join public.hub_notices n on n.id=q.notice_id where n.announcement_id=any($1::uuid[]))',[dueIds]);
 assert(queuedBefore>0);
 assert.equal(await scalar('public.hub_purge_expired_tours()'),2);
 assert.equal(await scalar('(select count(*)::int from public.hub_announcements where id=any($1::uuid[]))',[dueIds]),0);
 assert.equal(await scalar('(select count(*)::int from public.hub_notices where announcement_id=any($1::uuid[]))',[dueIds]),0);
 assert.equal(await scalar('(select count(*)::int from public.hub_push_queue q left join public.hub_notices n on n.id=q.notice_id where n.id is null)'),0);
 assert.equal(await scalar('(select count(*)::int from public.hub_announcements where id=any($1::uuid[]))',[[tour,general]]),2);
 assert.equal(await scalar('public.hub_purge_expired_tours()'),0);

 console.log('Announcements DB passed: authority, atomic notices, payloads, no-op and retry, staff audience, grouped roster changes, publish, expiry and cancellation.');
} finally {
 await db.close();
}
