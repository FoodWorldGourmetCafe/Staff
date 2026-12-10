import { createClient } from "npm:@supabase/supabase-js@2.110.0";

const url = Deno.env.get("SUPABASE_URL")!;
const authOptions = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false };
const directory = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: authOptions,
});
const publicKey = Deno.env.get("SUPABASE_ANON_KEY")!;
const headers = {
  "Access-Control-Allow-Origin": "https://foodworldgourmetcafe.github.io",
  "Access-Control-Allow-Headers": "apikey, authorization, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
};

function reply(status: number, body: Record<string, string>) {
  return Response.json(body, { status, headers });
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST") return reply(405, { code: "method_not_allowed" });

  try {
    const body = await request.json().catch(() => null);
    if (typeof body?.password !== "string" || !body.password || body.password.length > 1024) {
      return reply(400, { code: "invalid_request" });
    }

    // The shorthand belongs to the sole configured administrator. Email sign-in
    // remains available if the administrator list changes.
    const { data: admins, error: lookupError } = await directory
      .from("admin_users").select("user_id").limit(2);
    if (lookupError || admins?.length !== 1) {
      return reply(503, { code: "alias_unavailable" });
    }

    const id = admins[0].user_id;
    const { data: account, error: accountError } = await directory.auth.admin.getUserById(id);
    if (accountError || !account.user?.email_confirmed_at || !account.user.email) {
      return reply(503, { code: "alias_unavailable" });
    }

    const client = createClient(url, publicKey, { auth: authOptions });
    const { data, error } = await client.auth.signInWithPassword({
      email: account.user.email,
      password: body.password,
    });
    if (error?.status === 429) return reply(429, { code: "rate_limited" });
    if (error && (error.status === undefined || error.status >= 500)) {
      return reply(503, { code: "alias_unavailable" });
    }
    if (error || !data.session || data.user.id !== id) {
      return reply(401, { code: "invalid_credentials" });
    }

    return reply(200, {
      access_token: data.session.access_token,
      refresh_token: data.session.refresh_token,
    });
  } catch {
    return reply(503, { code: "alias_unavailable" });
  }
});
