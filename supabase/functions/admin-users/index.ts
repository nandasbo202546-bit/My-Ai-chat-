const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

function requiredEnv(name: string) {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing server configuration: ${name}`);
  return value;
}

function serviceHeaders() {
  const key = requiredEnv("SUPABASE_SERVICE_ROLE_KEY");
  return { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
}

async function serviceRequest(path: string, init: RequestInit = {}) {
  const response = await fetch(`${requiredEnv("SUPABASE_URL")}${path}`, {
    ...init,
    headers: { ...serviceHeaders(), ...init.headers },
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  if (!response.ok) {
    throw new Error(data?.msg || data?.message || data?.error_description || `Supabase Admin API returned ${response.status}`);
  }
  return data;
}

async function requireAdmin(request: Request) {
  const authorization = request.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) throw new Error("Login လုပ်ပါ။");

  const userResponse = await fetch(`${requiredEnv("SUPABASE_URL")}/auth/v1/user`, {
    headers: {
      apikey: requiredEnv("SUPABASE_ANON_KEY"),
      Authorization: authorization,
    },
  });
  if (!userResponse.ok) throw new Error("Login သက်တမ်းကုန်သွားပါပြီ။ ပြန်ဝင်ပါ။");
  const user = await userResponse.json();
  const profile = await serviceRequest(`/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}&select=role&limit=1`);
  if (profile?.[0]?.role !== "admin") throw new Error("Admin ခွင့်ပြုချက်မရှိပါ။");
  return user;
}

async function ensureNotLastAdmin(userId: string) {
  const admins = await serviceRequest("/rest/v1/profiles?role=eq.admin&select=id");
  if (admins.length <= 1 && admins[0]?.id === userId) {
    throw new Error("နောက်ဆုံး Admin အကောင့်ကို ဖယ်ရှား/ပိတ်လို့မရပါ။");
  }
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "GET" && request.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const admin = await requireAdmin(request);
    const body = request.method === "POST" ? await request.json() : null;

    if (request.method === "GET" || body?.action === "list") {
      const users: { id: string; email?: string; banned_until?: string | null }[] = [];
      for (let page = 1; ; page += 1) {
        const result = await serviceRequest(`/auth/v1/admin/users?page=${page}&per_page=100`);
        const batch = result?.users || [];
        users.push(...batch);
        if (batch.length < 100) break;
      }

      const profiles = await serviceRequest("/rest/v1/profiles?select=id,role");
      const roles = new Map(profiles.map((profile: { id: string; role: string }) => [profile.id, profile.role]));
      return json(users.map(user => ({
        id: user.id,
        email: user.email || "",
        role: roles.get(user.id) || "user",
        disabled: Boolean(user.banned_until && new Date(user.banned_until).getTime() > Date.now()),
      })));
    }

    const action = body?.action;

    if (action === "invite") {
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "မှန်ကန်တဲ့ email လိပ်စာထည့်ပါ။" }, 400);
      const created = await serviceRequest("/auth/v1/admin/users", {
        method: "POST",
        body: JSON.stringify({ email, email_confirm: true }),
      });
      await serviceRequest(`/rest/v1/profiles?id=eq.${encodeURIComponent(created.id)}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ role: "user", email }),
      });
      await serviceRequest(`/auth/v1/otp?redirect_to=${encodeURIComponent(requiredEnv("SUPABASE_SITE_URL"))}`, {
        method: "POST",
        body: JSON.stringify({ email, create_user: false }),
      });
      return json({ id: created.id, email });
    }

    if (action === "set-role") {
      const userId = String(body.userId || "");
      const role = body.role;
      if (!userId || !["admin", "user"].includes(role)) return json({ error: "အချက်အလက် မမှန်ပါ။" }, 400);
      if (userId === admin.id) return json({ error: "ကိုယ့်ကိုယ်ကို Admin မှ ဖယ်ရှားလို့မရပါ။" }, 400);
      if (role === "user") await ensureNotLastAdmin(userId);
      await serviceRequest(`/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ role }),
      });
      return json({ success: true });
    }

    if (action === "set-disabled") {
      const userId = String(body.userId || "");
      const disabled = Boolean(body.disabled);
      if (!userId) return json({ error: "User ID လိုအပ်ပါသည်။" }, 400);
      if (userId === admin.id && disabled) return json({ error: "ကိုယ့်အကောင့်ကို ကိုယ်ပိတ်လို့မရပါ။" }, 400);
      if (disabled) await ensureNotLastAdmin(userId);
      await serviceRequest(`/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
        method: "PUT",
        body: JSON.stringify({ ban_duration: disabled ? "876000h" : "none" }),
      });
      return json({ success: true });
    }

    if (action === "delete") {
      const userId = String(body.userId || "");
      if (!userId || userId === admin.id) return json({ error: "ကိုယ့်အကောင့် သို့မဟုတ် ID မမှန်သော account ကို ဖျက်လို့မရပါ။" }, 400);
      await ensureNotLastAdmin(userId);
      await serviceRequest(`/auth/v1/admin/users/${encodeURIComponent(userId)}`, { method: "DELETE" });
      return json({ success: true });
    }

    return json({ error: `မသိသော action: ${String(action)}` }, 400);
  } catch (error) {
    const message = error instanceof Error ? error.message : "တောင်းဆိုမှု မအောင်မြင်ပါ။";
    const status = message.includes("Admin ခွင့်")
      ? 403
      : message.includes("Login") || message.includes("သက်တမ်းကုန်")
      ? 401
      : message.includes("Missing server configuration")
      ? 500
      : 400;
    return json({ error: message }, status);
  }
});
