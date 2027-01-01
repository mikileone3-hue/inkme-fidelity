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

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return response({ error: "Metodo non consentito" }, 405);

  try {
    const url = Deno.env.get("SUPABASE_URL");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !anonKey || !serviceKey) {
      return response({ error: "Configurazione server incompleta" }, 500);
    }

    const authorization = req.headers.get("Authorization");
    if (!authorization) return response({ error: "Autenticazione richiesta" }, 401);

    const authClient = createClient(url, anonKey, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false },
    });
    const { data: { user }, error: authError } = await authClient.auth.getUser();
    if (authError || !user) return response({ error: "Sessione non valida" }, 401);

    const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
    const body = await req.json();
    if (String(body.action || "") !== "create") {
      return response({ error: "Operazione non riconosciuta" }, 400);
    }

    const customerId = String(body.customer_id || "");
    if (!/^[0-9a-f-]{36}$/i.test(customerId)) {
      return response({ error: "Cliente non valido" }, 400);
    }

    const { data: studios, error: studiosError } = await admin
      .from("studios").select("id").eq("owner_id", user.id);
    if (studiosError || !studios?.length) {
      return response({ error: "Studio non autorizzato" }, 403);
    }

    const { data: customer, error: customerError } = await admin
      .from("customers")
      .select("id,phone,studio_id,auth_user_id,is_archived")
      .eq("id", customerId)
      .in("studio_id", studios.map((studio) => studio.id))
      .maybeSingle();

    if (customerError || !customer) return response({ error: "Cliente non trovato" }, 404);
    if (customer.is_archived || !customer.auth_user_id) {
      return response({ error: "Il cliente non ha un account attivo da recuperare." }, 409);
    }

    const phone = String(customer.phone || "").replace(/\D/g, "");
    const normalizedPhone = phone.length === 10 ? "39" + phone : phone;
    if (!/^39[0-9]{10}$/.test(normalizedPhone)) {
      return response({ error: "Il numero del cliente non è valido." }, 409);
    }

    const internalEmail = `${normalizedPhone}@login.inkme.invalid`;
    const { data: linkData, error: linkError } = await admin.auth.admin.generateLink({
      type: "recovery",
      email: internalEmail,
    });

    if (linkError || !linkData?.properties?.hashed_token) {
      console.error("Client recovery link generation failed", linkError);
      return response({ error: "Generazione recupero password non riuscita." }, 500);
    }

    return response({
      success: true,
      phone: normalizedPhone,
      token_hash: linkData.properties.hashed_token,
      expires_in: 3600,
    });
  } catch (error) {
    console.error("inkme-client-password-reset", error);
    return response({ error: "Errore interno del server" }, 500);
  }
});
