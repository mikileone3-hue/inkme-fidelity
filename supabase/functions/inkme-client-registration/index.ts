import { createClient } from "npm:@supabase/supabase-js@2";
import { SignJWT, importPKCS8 } from "npm:jose@5.9.6";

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

function randomClaimToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, "0")
  ).join("");
}

async function notifyStudioOfRegistration(admin: ReturnType<typeof createClient>, studioId: string, fullName: string) {
  try {
    const projectId = Deno.env.get("FIREBASE_PROJECT_ID");
    const clientEmail = Deno.env.get("FIREBASE_CLIENT_EMAIL");
    const privateKeyValue = Deno.env.get("FIREBASE_PRIVATE_KEY");
    if (!projectId || !clientEmail || !privateKeyValue) return;

    const { data: studio } = await admin.from("studios")
      .select("owner_id").eq("id", studioId).maybeSingle();
    if (!studio?.owner_id) return;

    const { data: devices } = await admin.from("device_tokens")
      .select("token").eq("user_id", studio.owner_id).eq("platform", "android");
    const tokens = (devices || []).map((device) => device.token)
      .filter((token): token is string => typeof token === "string" && token.length > 0);
    if (!tokens.length) return;

    const privateKey = privateKeyValue.replace(/\\n/g, "\n");
    const key = await importPKCS8(privateKey, "RS256");
    const now = Math.floor(Date.now() / 1000);
    const assertion = await new SignJWT({
      scope: "https://www.googleapis.com/auth/firebase.messaging",
    })
      .setProtectedHeader({ alg: "RS256", typ: "JWT" })
      .setIssuer(clientEmail)
      .setSubject(clientEmail)
      .setAudience("https://oauth2.googleapis.com/token")
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .sign(key);

    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }),
    });
    const tokenData = await tokenResponse.json();
    if (!tokenResponse.ok || !tokenData.access_token) {
      console.error("Studio registration push: token FCM non ottenuto.");
      return;
    }

    await Promise.all(tokens.map(async (deviceToken) => {
      const result = await fetch(
        `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${tokenData.access_token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            message: {
              token: deviceToken,
              notification: {
                title: "Nuova richiesta cliente",
                body: `${fullName} vuole registrarsi al tuo studio.`,
              },
              android: { notification: { channel_id: "inkme_studio" } },
            },
          }),
        },
      );
      if (!result.ok) console.error("Studio registration push non accettata da FCM.");
    }));
  } catch (error) {
    console.error("Invio push registrazione Studio non riuscito:", error);
  }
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

      const clientIp = req.headers.get("cf-connecting-ip") ||
        req.headers.get("x-real-ip") ||
        req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
      const userAgent = req.headers.get("user-agent") || "unknown";
      const fingerprint = await sha256(
        clientIp ? clientIp + "|" + userAgent : crypto.randomUUID() + "|" + userAgent
      );
      const claimToken = randomClaimToken();
      const claimTokenHash = await sha256(claimToken);

      const { data: created, error: createError } = await admin.rpc(
        "inkme_registration_create_request",
        {
          p_studio_id: studio.id,
          p_full_name: fullName,
          p_phone: phone,
          p_fingerprint: fingerprint,
          p_claim_token_hash: claimTokenHash,
        }
      );
      if (createError) {
        const message = String(createError.message || "");
        if (/Troppe richieste/i.test(message)) return response({ error: message }, 429);
        console.error("Registration request RPC failed", { code: createError.code, message });
        return response({ error: "Non è stato possibile inviare la richiesta." }, 500);
      }
      if (!created?.success || !created?.request_id) {
        return response({ error: "Non è stato possibile inviare la richiesta." }, 500);
      }
      if (!created.duplicate) {
        await notifyStudioOfRegistration(admin, studio.id, fullName);
      }
      return response({
        success: true,
        request_id: created.request_id,
        claim_token: claimToken,
        message: "Richiesta inviata. Attendi l'approvazione dello studio: potrai creare la password direttamente da questo dispositivo.",
      });
    }

    // The 256-bit claim token is returned only to the device that submitted the QR request.
    // It is stored hashed in the database and is required to complete account creation.
    if (action === "check_claim" || action === "claim") {
      const claimToken = String(body.claim_token || "");
      if (!/^[0-9a-f]{64}$/i.test(claimToken)) {
        return response({ error: "Collegamento di registrazione non valido." }, 400);
      }
      const claimHash = await sha256(claimToken);
      const { data: request, error: requestError } = await admin
        .from("studio_registration_requests")
        .select("id,status,phone_normalized,customer_id,claim_expires_at,claimed_at")
        .eq("claim_token_hash", claimHash)
        .maybeSingle();
      if (requestError || !request ||
          !request.claim_expires_at ||
          new Date(request.claim_expires_at).getTime() <= Date.now() ||
          request.claimed_at) {
        return response({ error: "Richiesta scaduta o già utilizzata. Scansiona nuovamente il QR." }, 404);
      }

      if (action === "check_claim") {
        return response({
          success: true,
          status: request.status,
          phone: request.phone_normalized,
        });
      }

      const password = body.password;
      if (request.status !== "approved") return response({ error: "Lo studio non ha ancora approvato la richiesta." }, 409);
      if (typeof password !== "string" || password.length < 8 || password.length > 72) {
        return response({ error: "La password deve contenere da 8 a 72 caratteri." }, 400);
      }
      if (!request.customer_id) return response({ error: "Cliente non associato alla richiesta." }, 409);

      const { data: customer, error: customerError } = await admin
        .from("customers")
        .select("id,auth_user_id,is_archived")
        .eq("id", request.customer_id)
        .maybeSingle();
      if (customerError || !customer || customer.is_archived || customer.auth_user_id) {
        return response({ error: "Questo account non può essere attivato. Contatta lo studio." }, 409);
      }

      const internalEmail = `${request.phone_normalized}@login.inkme.invalid`;
      const { data: created, error: createError } = await admin.auth.admin.createUser({
        email: internalEmail,
        password,
        email_confirm: true,
        user_metadata: { role: "inkme_customer", customer_id: customer.id },
      });
      if (createError || !created.user) {
        console.error("QR registration auth creation failed", createError);
        return response({ error: "Creazione account non riuscita. Riprova o contatta lo studio." }, 409);
      }

      const now = new Date().toISOString();
      const { data: linked, error: linkError } = await admin
        .from("customers")
        .update({
          auth_user_id: created.user.id,
          account_activated_at: now,
          activation_code_hash: null,
          activation_expires_at: null,
        })
        .eq("id", customer.id)
        .is("auth_user_id", null)
        .select("id");
      if (linkError || !linked?.length) {
        await admin.auth.admin.deleteUser(created.user.id);
        console.error("QR registration customer linking failed", linkError);
        return response({ error: "Attivazione non completata. Riprova." }, 409);
      }

      const { data: claimed, error: claimError } = await admin
        .from("studio_registration_requests")
        .update({ claimed_at: now, claim_token_hash: null })
        .eq("id", request.id)
        .is("claimed_at", null)
        .select("id");
      if (claimError || !claimed?.length) {
        await admin.from("customers").update({
          auth_user_id: null,
          account_activated_at: null,
        }).eq("id", customer.id).eq("auth_user_id", created.user.id);
        await admin.auth.admin.deleteUser(created.user.id);
        console.error("QR registration claim finalization failed", claimError);
        return response({ error: "Attivazione non completata. Riprova." }, 409);
      }

      return response({ success: true, phone: request.phone_normalized });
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
        .select("id,full_name,phone,status,customer_id,created_at,reviewed_at,claimed_at,claim_token_hash")
        .eq("studio_id", studioId).order("created_at", { ascending: false }).limit(100);
      if (error) return response({ error: "Caricamento richieste non riuscito" }, 500);
      return response({ success: true, requests: (data || []).map(({ claim_token_hash, ...request }) => ({ ...request, has_claim_token: Boolean(claim_token_hash) })) });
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
