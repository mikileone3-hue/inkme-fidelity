import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function response(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function normalizePhone(value: unknown) {
  let digits = String(value ?? "").replace(/\D/g, "");
  if (digits.length === 10) digits = "39" + digits;
  return digits;
}

async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return response({ error: "Metodo non consentito" }, 405);

  try {
    const url = Deno.env.get("SUPABASE_URL");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !anonKey || !serviceKey) return response({ error: "Configurazione server incompleta" }, 500);

    const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
    const body = await req.json();
    const action = String(body.action || "");

    if (action === "request") {
      const token = String(body.studio_token || "");
      const fullName = String(body.full_name || "").trim().replace(/\s+/g, " ");
      const phone = normalizePhone(body.phone);
      if (!/^[0-9a-f-]{36}$/i.test(token) ||
          fullName.length < 2 || fullName.length > 120 ||
          !/^39[0-9]{10}$/.test(phone)) {
        return response({ error: "Inserisci nome, cognome e un numero italiano valido." }, 400);
      }

      const { data: studio, error: studioError } = await admin
        .from("studios").select("id").eq("registration_token", token).maybeSingle();
      if (studioError || !studio) return response({ error: "QR dello studio non valido." }, 404);

      // Never store the raw IP. If the proxy supplies no client IP, use a
      // per-request fingerprint rather than placing every visitor in one shared bucket.
      const clientIp = req.headers.get("cf-connecting-ip") ||
        req.headers.get("x-real-ip") ||
        req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
      const userAgent = req.headers.get("user-agent") || "unknown";
      const fingerprint = await sha256(
        clientIp ? clientIp + "|" + userAgent : crypto.randomUUID() + "|" + userAgent
      );

      const { data: created, error: createError } = await admin.rpc(
        "inkme_registration_create_request",
        {
          p_studio_id: studio.id,
          p_full_name: fullName,
          p_phone: phone,
          p_fingerprint: fingerprint,
        }
      );
      if (createError) {
        const message = String(createError.message || "");
        if (/Troppe richieste/i.test(message)) {
          return response({ error: message }, 429);
        }
        console.error("Registration request RPC failed", {
          code: createError.code,
          message,
        });
        return response({ error: "Non è stato possibile inviare la richiesta." }, 500);
      }
      if (!created?.success) {
        return response({ error: "Non è stato possibile inviare la richiesta." }, 500);
      }
      if (created.duplicate) {
        return response({
          success: true,
          message: "Richiesta già inviata. Attendi la conferma dello studio."
        });
      }
      return response({ success: true, message: "Richiesta inviata. Lo studio ti contatterà dopo la verifica." });
    }

    const authorization = req.headers.get("Authorization");
    if (!authorization) return response({ error: "Autenticazione richiesta" }, 401);
    const authClient = createClient(url, anonKey, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false },
    });
    const { data: { user }, error: authError } = await authClient.auth.getUser();
    if (authError || !user) return response({ error: "Sessione non valida" }, 401);

    const { data: studios, error: studioError } = await admin
      .from("studios").select("id").eq("owner_id", user.id);
    if (studioError || !studios?.length) return response({ error: "Studio non autorizzato" }, 403);
    const studioIds = studios.map((s) => s.id);

    if (action === "list") {
      const studioId = String(body.studio_id || "");
      if (!studioIds.includes(studioId)) return response({ error: "Studio non autorizzato" }, 403);
      const { data, error } = await admin.from("studio_registration_requests")
        .select("id,full_name,phone,status,customer_id,created_at,reviewed_at")
        .eq("studio_id", studioId).order("created_at", { ascending: false }).limit(100);
      if (error) return response({ error: "Caricamento richieste non riuscito" }, 500);
      return response({ success: true, requests: data || [] });
    }

    if (action === "approve") {
      const requestId = String(body.request_id || "");
      const { data: request, error: requestError } = await admin
        .from("studio_registration_requests").select("id,studio_id,status")
        .eq("id", requestId).maybeSingle();
      if (requestError || !request || !studioIds.includes(request.studio_id)) {
        return response({ error: "Richiesta non trovata" }, 404);
      }
      const { data, error } = await admin.rpc("inkme_registration_approve", {
        p_request_id: requestId,
        p_actor_id: user.id,
      });
      if (error) return response({ error: error.message || "Approvazione non riuscita" }, 409);
      return response({ success: true, customer_id: data?.customer_id });
    }

    if (action === "reject") {
      const requestId = String(body.request_id || "");
      const { data: request, error: requestError } = await admin
        .from("studio_registration_requests").select("id,studio_id,status")
        .eq("id", requestId).maybeSingle();
      if (requestError || !request || !studioIds.includes(request.studio_id)) {
        return response({ error: "Richiesta non trovata" }, 404);
      }
      if (request.status !== "pending") return response({ error: "Richiesta già gestita" }, 409);
      const { error } = await admin.from("studio_registration_requests")
        .update({ status: "rejected", reviewed_at: new Date().toISOString(), reviewed_by: user.id })
        .eq("id", requestId).eq("studio_id", request.studio_id).eq("status", "pending");
      if (error) return response({ error: "Rifiuto non riuscito" }, 500);
      return response({ success: true });
    }

    return response({ error: "Operazione non riconosciuta" }, 400);
  } catch (error) {
    console.error("inkme-client-registration", error);
    return response({ error: "Errore interno del server" }, 500);
  }
});
