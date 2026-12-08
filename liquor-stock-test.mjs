import assert from 'node:assert/strict';
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';

const db = new PGlite();
const manager = '00000000-0000-0000-0000-000000000001';
const firstRequest = randomUUID();
const migrationFolder = 'supabase/migrations';

async function as(role, user = '') {
 await db.exec('reset role');
 await db.query("select set_config('request.jwt.claim.sub', $1, false)", [user]);
 await db.exec(`set role ${role}`);
}

async function rpc(sql, params = []) {
 return (await db.query(`select ${sql} as result`, params)).rows[0].result;
}

try {
 await db.exec(`
  create role anon;
  create role authenticated;
  create role service_role;
  create schema auth;
  create function auth.uid() returns uuid language sql stable as $$
   select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  grant usage on schema auth to anon, authenticated;
  create schema cron;
  create function cron.schedule(text,text,text) returns int language sql as $$ select 1 $$;
  create publication supabase_realtime;
  create table public.admin_users(user_id uuid primary key);
  create function public.staff_hub_is_admin() returns boolean language sql stable security definer
  set search_path = '' as $$ select exists(select 1 from public.admin_users where user_id=auth.uid()) $$;
  create table public.staff_hub_weeks(week_start date, revision bigint, state jsonb);
  create function public.staff_hub_shift_bounds(text) returns text[] language sql immutable
  as $$ select array['10:00', '15:00']::text[] $$;
  insert into public.admin_users values ('${manager}');
  insert into public.staff_hub_weeks values ('2026-12-07', 1, '{}');
 `);
 for (const file of fs.readdirSync(migrationFolder).filter(name => name.endsWith('.sql')).sort()) {
   const sql = fs.readFileSync(`${migrationFolder}/${file}`, 'utf8')
     .replace(/^create extension if not exists (?:pg_net|pg_cron);\r?\n/gm, '');
   await db.exec(sql);
 }
 await db.exec(`insert into public.hub_push_devices values
   ('https://example.test/manager', gen_random_uuid(), '${manager}', '', ''),
   ('https://example.test/employee', gen_random_uuid(), null, '', '')`);

 const stock = code => rpc('public.hub_liquor_stock($1)', [code]);
 const report = (code, items, request = randomUUID()) =>
   rpc('public.hub_liquor_report($1,$2::smallint[],$3)', [code, items, request]);
 const restock = (code, expected) => rpc('public.hub_liquor_restock($1,$2)', [code, JSON.stringify(expected)]);
 const rotate = () => rpc('public.hub_liquor_rotate_code()');
 const mark = notices => rpc('public.hub_liquor_mark_seen($1::bigint[])', [notices]);

 await as('anon');
 await assert.rejects(stock(null), {code:'42501'});
 await assert.rejects(report('invalid', [1]), {code:'42501'});
 await assert.rejects(rotate(), {code:'42501'});
 await assert.rejects(mark([1]), {code:'42501'});

 await as('authenticated', manager);
 const code = await rotate();
 assert.match(code, /^[0-9a-f-]{36}$/);
 assert.deepEqual(await stock(null), {manager:true, items:[]});
 await assert.rejects(report(code, [1]), {code:'42501'});

 await as('anon');
 const catalog = (await stock(code)).items;
 assert.equal(catalog.length, 15);
 assert.equal(await report(code, [1, 1, 7, 9, 14], firstRequest), 4);
 const repeated = await Promise.all([report(code, [7, 9]), report(code, [9, 14])]);
 assert.deepEqual(repeated, [0, 0]);
 const staffItems = (await stock(code)).items.filter(item => item.notice);
 assert.deepEqual(staffItems.map(item => item.id), [1, 7, 9, 14]);
 assert(staffItems.every(item => !item.seen && item.notice === staffItems[0].notice));
 assert.equal((await db.query("select * from public.hub_notices where kind='liquor_stock'")).rows.length, 0);

 await as('authenticated', manager);
 const purchaseList = (await stock(null)).items;
 assert.deepEqual(purchaseList, staffItems);
 const {rows: notices} = await db.query("select id, kind, message from public.hub_notices where kind='liquor_stock'");
 assert.equal(notices.length, 1);
 assert.match(notices[0].message, /^4 items out of stock\nCorona, Pure Blonde, Wolf Blass Cabernet Sauvignon, Yalumba Riesling$/);
 await mark([notices[0].id]);
 await assert.rejects(restock(code, {1: staffItems[0].notice}), {code:'42501'});

 await as('anon');
 const firstNotice = staffItems[0].notice;
 assert((await stock(code)).items.filter(item => item.notice).every(item => item.seen));
 assert.equal(await restock(code, {1: firstNotice}), 1);
 assert.equal(await report(code, [1], firstRequest), 0);
 assert.equal(await report(code, [1]), 1);
 assert.equal(await restock(code, {1: firstNotice}), 0);
 const latest = (await stock(code)).items.filter(item => item.notice);
 assert(latest[0].notice > firstNotice);
 assert.equal(latest[0].seen, false);
 assert.equal(await restock(code, Object.fromEntries(latest.map(item => [item.id, item.notice]))), 4);

 await as('authenticated', manager);
 assert.deepEqual(await stock(null), {manager:true, items:[]});
 assert.equal((await db.query("select * from public.hub_notices where kind='liquor_stock'")).rows.length, 2);
 const replacement = await rotate();
 await as('service_role');
 const {rows: queued} = await db.query('select kind, endpoint from public.hub_claim_push()');
 assert.deepEqual(queued, Array(2).fill({kind:'liquor_stock', endpoint:'https://example.test/manager'}));
 await as('anon');
 await assert.rejects(stock(code), {code:'42501'});
 assert.equal((await stock(replacement)).items.length, 15);
 console.log('Liquor stock passed: access roles, batched reports, duplicate suppression, receipts, restock, stale requests and code rotation.');
} catch (error) {
 console.error(error.message, error.code || '');
 process.exitCode = 1;
} finally {
 await db.close();
}
