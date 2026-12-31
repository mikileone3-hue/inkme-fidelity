import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { SignJWT, importPKCS8 } from "npm:jose@5.9.6";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  try {
    if (req.method !== "POST") {
      return json({ error: "Metodo non consentito" }, 405);
    }

    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return json({ error: "Autenticazione richiesta" }, 401);
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });

    const {
      data: { user },
      error: authError,
    } = await userClient.auth.getUser();

    if (authError || !user) {
      return json({ error: "Utente non autenticato" }, 401);
    }

    const { data: studioId, error: studioError } =
      await userClient.rpc("inkme_my_studio_id");

    if (studioError || !studioId) {
      return json({ error: "Studio non trovato o accesso negato" }, 403);
    }

    const { customer_id, title, body, event_type = "service_custom" } = await req.json();

    if (
      typeof customer_id !== "string" ||
      typeof title !== "string" ||
      typeof body !== "string" ||
      !["service_custom", "points_added", "reward_redeemed"].includes(event_type) ||
      !title.trim() ||
      !body.trim()
    ) {
      return json({ error: "Dati della notifica non validi" }, 400);
    }

    const adminClient = createClient(supabaseUrl, serviceKey);

    const { data: customer, error: customerError } = await adminClient
      .from("customers")
      .select("id, auth_user_id")
      .eq("id", customer_id)
      .eq("studio_id", studioId)
      .eq("is_archived", false)
      .maybeSingle();

    if (customerError) {
      console.error("Errore verifica cliente:", customerError);
      return json({ error: "Errore nella verifica del cliente" }, 500);
    }

    if (!customer || !customer.auth_user_id) {
      return json({ error: "Cliente non trovato, archiviato o non attivato" }, 404);
    }

    const recordLog = async (
      status: "sent" | "partial" | "failed" | "skipped",
      errorMessage: string | null,
      accepted: boolean,
    ): Promise<boolean> => {
      const now = new Date().toISOString();
      try {
        const { error } = await adminClient.from("notification_logs").insert({
          studio_id: studioId,
          customer_id: customer.id,
          event_type,
          channel: "push",
          recipient: String(customer.id),
          title: title.trim(),
          body: body.trim(),
          status,
          error_message: errorMessage,
          created_at: now,
          sent_at: accepted ? now : null,
        });
        if (error) {
          console.error("Registrazione storico non riuscita.");
          return false;
        }
        return true;
      } catch {
        console.error("Registrazione storico non riuscita.");
        return false;
      }
    };

    // Fail closed: no preference row or explicit opt-out means no service push.
    const { data: preferences, error: preferencesError } = await adminClient
      .from("customer_notification_preferences")
      .select("service_notifications")
      .eq("customer_id", customer.id)
      .eq("studio_id", studioId)
      .maybeSingle();

    if (preferencesError) {
      const logSaved = await recordLog("failed", "Lettura preferenze non riuscita.", false);
      return json({ error: "Lettura preferenze non riuscita.", log_saved: logSaved }, 500);
    }

    if (!preferences || preferences.service_notifications !== true) {
      const logSaved = await recordLog("skipped", "Consenso di servizio assente.", false);
      return json({
        success: false,
        sent: 0,
        skipped: true,
        log_saved: logSaved,
        reason: "Notifiche di servizio non consentite",
      }, 200);
    }

    const { data: devices, error: devicesError } = await adminClient
      .from("device_tokens")
      .select("token")
      .eq("user_id", customer.auth_user_id)
      .eq("platform", "android");

    if (devicesError) {
      const logSaved = await recordLog("failed", "Recupero dispositivi non riuscito.", false);
      return json({ error: "Recupero dispositivi non riuscito.", log_saved: logSaved }, 500);
    }

    const validDevices = (devices || []).filter(
      (device) => typeof device.token === "string" && device.token.trim().length > 0
    );

    if (validDevices.length === 0) {
      const logSaved = await recordLog("skipped", "Nessun dispositivo Android disponibile.", false);
      return json({ success: false, sent: 0, skipped: true, reason: "no_android_device", error: "Nessun dispositivo Android disponibile.", log_saved: logSaved }, 200);
    }

    try {
      const projectId = Deno.env.get("FIREBASE_PROJECT_ID")!;
      const clientEmail = Deno.env.get("FIREBASE_CLIENT_EMAIL")!;
      const privateKey = Deno.env
        .get("FIREBASE_PRIVATE_KEY")!
        .replace(/\\n/g, "\n");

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

      const tokenResponse = await fetch(
        "https://oauth2.googleapis.com/token",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: new URLSearchParams({
            grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
            assertion,
          }),
        },
      );

      const tokenData = await tokenResponse.json();

      if (!tokenResponse.ok) {
        const logSaved = await recordLog("failed", "Preparazione invio FCM non riuscita.", false);
        return json({ success: false, sent: 0, total: validDevices.length, error: "Preparazione invio FCM non riuscita.", log_saved: logSaved }, 502);
      }

      const results = [];

      for (const device of validDevices) {
        try {
          const response = await fetch(
            `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`,
            {
              method: "POST",
              headers: {
                Authorization: `Bearer ${tokenData.access_token}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                message: {
                  token: device.token,
                  notification: {
                    title: title.trim(),
                    body: body.trim(),
                  },
                },
              }),
            },
          );

          const result = await response.json().catch(() => null);

          results.push({
            success: response.ok,
            ...(response.ok ? {} : { error: result }),
          });
        } catch {
          results.push({ success: false, error: { message: "Invio al dispositivo non riuscito." } });
        }
      }

      const sent = results.filter((r) => r.success).length;

      const failed = results.length - sent;
      const status = sent === 0 ? "failed" : failed === 0 ? "sent" : "partial";
      const logSaved = await recordLog(
        status,
        failed > 0 ? "FCM: " + failed + " dispositivi non accettati su " + results.length + "." : null,
        sent > 0,
      );

      return json({
        success: sent > 0,
        sent,
        failed,
        total: validDevices.length,
        status,
        results,
        log_saved: logSaved,
      });
    } catch {
      const logSaved = await recordLog("failed", "Preparazione invio FCM non riuscita.", false);
      return json({ success: false, sent: 0, total: validDevices.length, error: "Preparazione invio FCM non riuscita.", log_saved: logSaved }, 502);
    }
  } catch (error) {
    console.error("Errore invio push:", error);
    return json({ error: "Errore interno durante l'invio" }, 500);
  }
});
