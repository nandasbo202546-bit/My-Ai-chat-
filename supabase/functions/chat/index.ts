const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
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

async function serviceGet(path: string) {
  const key = requiredEnv("SUPABASE_SERVICE_ROLE_KEY");
  const response = await fetch(`${requiredEnv("SUPABASE_URL")}${path}`, {
    headers: { apikey: key, Authorization: `Bearer ${key}` },
  });
  if (!response.ok) throw new Error(`Could not load server configuration (${response.status})`);
  return response.json();
}

async function getAuthorizedUser(request: Request) {
  const authorization = request.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) return null;
  const response = await fetch(`${requiredEnv("SUPABASE_URL")}/auth/v1/user`, {
    headers: { apikey: requiredEnv("SUPABASE_ANON_KEY"), Authorization: authorization },
  });
  return response.ok ? response.json() : null;
}

function openAiEvent(text: string) {
  return `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`;
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const user = await getAuthorizedUser(request);
    if (!user) return json({ error: "Login လုပ်ပါ။" }, 401);

    const body = await request.json();
    if (!Array.isArray(body.messages) || body.messages.length === 0 || body.messages.length > 60) {
      return json({ error: "စကားဝိုင်းအချက်အလက် မမှန်ပါ။" }, 400);
    }
    const messages = body.messages.map((message: { role?: string; content?: string }) => {
      if (!["user", "assistant"].includes(message.role || "") || typeof message.content !== "string" || message.content.length > 12000) {
        throw new Error("မက်ဆေ့ချ်အချက်အလက် မမှန်ပါ။");
      }
      return { role: message.role, content: message.content };
    });

    const [settingsRows] = await Promise.all([
      serviceGet("/rest/v1/app_settings?id=eq.1&select=provider,system_prompt"),
    ]);
    const settings = settingsRows?.[0];
    if (!settings) return json({ error: "AI ဆက်တင် မပြည့်စုံပါ။ Admin ကို ဆက်သွယ်ပါ။" }, 503);
    const provider = settings.provider === "gemini" ? "gemini" : "groq";
    const keys = await serviceGet(`/rest/v1/provider_api_keys?provider=eq.${provider}&select=api_key&limit=1`);
    const apiKey = keys?.[0]?.api_key;
    if (!apiKey) return json({ error: "AI API key မသတ်မှတ်ရသေးပါ။ Admin ကို ဆက်သွယ်ပါ။" }, 503);

    const isGemini = provider === "gemini";
    const upstreamUrl = isGemini
      ? "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse"
      : "https://api.groq.com/openai/v1/chat/completions";
    const upstream = await fetch(upstreamUrl, {
      method: "POST",
      signal: request.signal,
      headers: isGemini
        ? { "Content-Type": "application/json", "x-goog-api-key": apiKey }
        : { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(isGemini
        ? {
          systemInstruction: { parts: [{ text: settings.system_prompt }] },
          contents: messages.map((message: { role: string; content: string }) => ({
            role: message.role === "assistant" ? "model" : "user",
            parts: [{ text: message.content }],
          })),
          generationConfig: { temperature: 0.7 },
        }
        : {
          model: "openai/gpt-oss-120b",
          messages: [
            { role: "system", content: settings.system_prompt },
            ...messages,
          ],
          temperature: 0.7,
          stream: true,
        }),
    });

    if (!upstream.ok) {
      const data = await upstream.json().catch(() => null);
      const message = data?.error?.message || data?.message || `AI provider returned ${upstream.status}`;
      return json({ error: message }, upstream.status);
    }
    if (!upstream.body) return json({ error: "AI provider မှ stream response မရရှိပါ။" }, 502);

    if (!isGemini) {
      return new Response(upstream.body, {
        headers: {
          ...corsHeaders,
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          "X-Accel-Buffering": "no",
        },
      });
    }

    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const stream = new ReadableStream({
      async start(controller) {
        const emitLine = (line: string) => {
          if (!line.startsWith("data:")) return;
          const payload = line.slice(5).trim();
          if (!payload || payload === "[DONE]") return;
          try {
            const event = JSON.parse(payload);
            if (event.error) {
              controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ error: { message: event.error.message || "Gemini request မအောင်မြင်ပါ။" } })}\n\n`));
              return;
            }
            const text = (event.candidates?.[0]?.content?.parts || [])
              .map((part: { text?: string }) => part.text || "")
              .join("");
            if (text) controller.enqueue(new TextEncoder().encode(openAiEvent(text)));
          } catch {
            controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ error: { message: "Gemini response ကို ဖတ်မရပါ။" } })}\n\n`));
          }
        };

        try {
          while (true) {
            const { done, value } = await reader.read();
            buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() || "";
            lines.forEach(emitLine);
            if (done) break;
          }
          if (buffer.trim()) emitLine(buffer);
          controller.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
          controller.close();
        } catch (error) {
          controller.error(error);
        }
      },
      cancel() {
        reader.cancel();
      },
    });
    return new Response(stream, {
      headers: {
        ...corsHeaders,
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "တောင်းဆိုမှု မအောင်မြင်ပါ။";
    const status = message.includes("မမှန်ပါ") || message.includes("မက်ဆေ့ချ်")
      ? 400
      : 500;
    return json({ error: message }, status);
  }
});
