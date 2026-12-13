import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {auth:{persistSession:false}});
const cors = {"Access-Control-Allow-Origin":"*", "Access-Control-Allow-Headers":"apikey, authorization, content-type, x-client-info"};
function json(data: unknown, status = 200) {
  return Response.json(data, {status, headers: {...cors,"Cache-Control":"no-store"}});
}
async function config() {
  const read = () => db.from("hub_push_config").select("*").eq("id",true).single().throwOnError();
  let {data} = await read();
  if (!data.public_key) {
    const keys = webpush.generateVAPIDKeys();
    await db.from("hub_push_config").update({public_key:keys.publicKey,private_key:keys.privateKey}).eq("id",true).is("public_key",null).throwOnError();
    ({data} = await read());
  }
  return data;
}
Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response(null,{headers:cors});
  if (!["GET","POST"].includes(req.method)) return json({},405);
  try {
    const settings = await config();
    if (req.method === "GET") return json({publicKey:settings.public_key});
    if (req.headers.get("x-hub-dispatch") !== settings.dispatch_key) return json({},403);
    const {data:jobs} = await db.rpc("hub_claim_push").throwOnError();
    const badges = new Map<string,Promise<unknown>>();
    async function readBadge(endpoint: string) {
      try {
        const {data,error} = await db.rpc("hub_push_badge_snapshot",{p_endpoint:endpoint});
        return error ? null : data;
      } catch { return null; }
    }
    async function send(job) {
      try {
        if (!badges.has(job.endpoint)) badges.set(job.endpoint,readBadge(job.endpoint));
        const badge = await badges.get(job.endpoint);
        await webpush.sendNotification({endpoint:job.endpoint,keys:{p256dh:job.p256dh,auth:job.auth_key}},
          JSON.stringify({kind:job.kind,week:job.week_start,message:job.message,id:job.notice_id,announcement:job.announcement_id,badge}),
          {TTL:3600,timeout:8000,vapidDetails:{subject:"https://foodworldgourmetcafe.github.io/Staff/",publicKey:settings.public_key,privateKey:settings.private_key}});
        await db.from("hub_push_queue").delete().eq("id",job.job_id).throwOnError();
      } catch (error) {
        if (error.statusCode === 404 || error.statusCode === 410)
          await db.from("hub_push_devices").delete().eq("endpoint",job.endpoint).eq("auth_key",job.auth_key).throwOnError();
        // Other deliveries remain in the queue for a retry after the lease expires.
      }
    }
    for (let i=0;i<jobs.length;i+=10) await Promise.all(jobs.slice(i,i+10).map(send));
    return json({claimed:jobs.length});
  } catch { return json({error:"Notification service unavailable"},503); }
});
