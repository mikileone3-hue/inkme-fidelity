-- BOZZA NON APPLICABILE DA SOLA.
-- Logica applicativa transazionale per il contratto Studio. Richiede le
-- tabelle indicate in STUDIO-MODULES.md e la preparazione separata dello schema.
-- Non è una migrazione e non è stata eseguita.
DO $$ BEGIN
  RAISE EXCEPTION 'Bozza Studio: integrare e verificare lo schema prima dell’uso';
END $$;

CREATE OR REPLACE FUNCTION public.inkme_studio_lock_appointment(
  p_studio_id uuid, p_appointment_id uuid
) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_customer uuid;
BEGIN
  SELECT customer_id INTO v_customer FROM public.appointments
  WHERE id = p_appointment_id AND studio_id = p_studio_id
  FOR UPDATE;
  IF NOT FOUND OR v_customer IS NULL THEN
    RAISE EXCEPTION 'Seduta o cliente non disponibile';
  END IF;
  RETURN v_customer;
END;
$$;

CREATE OR REPLACE FUNCTION public.inkme_studio_set_payment_total(
  p_studio_id uuid, p_appointment_id uuid, p_total_cents bigint, p_operation_id uuid
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_customer uuid; v_account uuid; v_paid bigint; v_operations jsonb;
BEGIN
  IF p_operation_id IS NULL OR p_total_cents IS NULL OR p_total_cents < 0 THEN
    RAISE EXCEPTION 'Totale non valido';
  END IF;
  v_customer := public.inkme_studio_lock_appointment(p_studio_id, p_appointment_id);
  SELECT id, total_operations INTO v_account, v_operations FROM public.studio_billing_accounts
  WHERE studio_id = p_studio_id AND appointment_id = p_appointment_id;
  IF v_operations ? p_operation_id::text THEN
    IF (v_operations->>p_operation_id::text)::bigint IS DISTINCT FROM p_total_cents THEN
      RAISE EXCEPTION 'Identificativo operazione già utilizzato';
    END IF;
    RETURN jsonb_build_object('id', v_account, 'existing', true);
  END IF;
  SELECT coalesce(sum(CASE WHEN reverses_id IS NULL THEN amount_cents ELSE -amount_cents END), 0)
    INTO v_paid FROM public.studio_payment_entries
  WHERE studio_id = p_studio_id AND appointment_id = p_appointment_id;
  IF p_total_cents < v_paid THEN RAISE EXCEPTION 'Totale inferiore al versato'; END IF;
  IF v_account IS NULL THEN
    INSERT INTO public.studio_billing_accounts(studio_id, customer_id, appointment_id, total_cents, total_operations)
    VALUES (p_studio_id, v_customer, p_appointment_id, p_total_cents,
            jsonb_build_object(p_operation_id::text, p_total_cents)) RETURNING id INTO v_account;
  ELSE
    UPDATE public.studio_billing_accounts SET total_cents = p_total_cents,
      total_operations = coalesce(v_operations, '{}'::jsonb) || jsonb_build_object(p_operation_id::text, p_total_cents)
    WHERE id = v_account;
  END IF;
  RETURN jsonb_build_object('id', v_account, 'total_cents', p_total_cents, 'paid_cents', v_paid);
END;
$$;

CREATE OR REPLACE FUNCTION public.inkme_studio_record_payment(
  p_studio_id uuid, p_appointment_id uuid, p_amount_cents bigint,
  p_payment_date date, p_method text, p_operation_id uuid
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_customer uuid; v_account uuid; v_total bigint; v_paid bigint; v_entry record;
BEGIN
  IF p_operation_id IS NULL OR p_amount_cents IS NULL OR p_amount_cents <= 0
     OR p_payment_date IS NULL OR nullif(btrim(p_method), '') IS NULL THEN
    RAISE EXCEPTION 'Pagamento non valido';
  END IF;
  v_customer := public.inkme_studio_lock_appointment(p_studio_id, p_appointment_id);
  SELECT * INTO v_entry FROM public.studio_payment_entries
  WHERE studio_id = p_studio_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF v_entry.appointment_id <> p_appointment_id OR v_entry.amount_cents <> p_amount_cents
       OR v_entry.payment_date <> p_payment_date OR v_entry.method <> btrim(p_method)
       OR v_entry.reverses_id IS NOT NULL THEN
      RAISE EXCEPTION 'Identificativo operazione già utilizzato';
    END IF;
    RETURN jsonb_build_object('id', v_entry.id, 'existing', true);
  END IF;
  SELECT id, total_cents INTO v_account, v_total FROM public.studio_billing_accounts
  WHERE studio_id = p_studio_id AND appointment_id = p_appointment_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Totale non registrato'; END IF;
  SELECT coalesce(sum(CASE WHEN reverses_id IS NULL THEN amount_cents ELSE -amount_cents END), 0)
    INTO v_paid FROM public.studio_payment_entries
  WHERE studio_id = p_studio_id AND appointment_id = p_appointment_id;
  IF p_amount_cents > v_total - v_paid THEN RAISE EXCEPTION 'Importo superiore al residuo'; END IF;
  INSERT INTO public.studio_payment_entries
    (studio_id, customer_id, appointment_id, account_id, operation_id, amount_cents, payment_date, method)
  VALUES (p_studio_id, v_customer, p_appointment_id, v_account, p_operation_id,
          p_amount_cents, p_payment_date, btrim(p_method)) RETURNING * INTO v_entry;
  RETURN jsonb_build_object('id', v_entry.id, 'remaining_cents', v_total - v_paid - p_amount_cents);
END;
$$;

CREATE OR REPLACE FUNCTION public.inkme_studio_reverse_payment(
  p_studio_id uuid, p_entry_id uuid, p_reason text, p_operation_id uuid
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_original record; v_existing record; v_id uuid;
BEGIN
  IF p_operation_id IS NULL OR nullif(btrim(p_reason), '') IS NULL THEN
    RAISE EXCEPTION 'Motivo rettifica necessario';
  END IF;
  SELECT * INTO v_original FROM public.studio_payment_entries
  WHERE id = p_entry_id AND studio_id = p_studio_id;
  IF NOT FOUND OR v_original.reverses_id IS NOT NULL THEN
    RAISE EXCEPTION 'Pagamento originale non disponibile';
  END IF;
  PERFORM public.inkme_studio_lock_appointment(p_studio_id, v_original.appointment_id);
  SELECT * INTO v_existing FROM public.studio_payment_entries
  WHERE studio_id = p_studio_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF v_existing.reverses_id IS DISTINCT FROM p_entry_id
       OR v_existing.reason IS DISTINCT FROM btrim(p_reason) THEN
      RAISE EXCEPTION 'Identificativo operazione già utilizzato';
    END IF;
    RETURN jsonb_build_object('id', v_existing.id, 'existing', true);
  END IF;
  IF EXISTS (SELECT 1 FROM public.studio_payment_entries
             WHERE studio_id = p_studio_id AND reverses_id = p_entry_id) THEN
    RAISE EXCEPTION 'Pagamento già rettificato';
  END IF;
  INSERT INTO public.studio_payment_entries
    (studio_id, customer_id, appointment_id, account_id, operation_id, amount_cents,
     payment_date, method, reverses_id, reason)
  VALUES (p_studio_id, v_original.customer_id, v_original.appointment_id, v_original.account_id,
          p_operation_id, v_original.amount_cents, current_date, v_original.method, p_entry_id, btrim(p_reason))
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('id', v_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.inkme_studio_save_consent_template(
  p_studio_id uuid, p_template jsonb, p_operation_id uuid
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_version integer; v_id uuid; v_existing record;
BEGIN
  IF p_operation_id IS NULL OR nullif(btrim(p_template->>'title'), '') IS NULL
     OR nullif(btrim(p_template->>'declaration'), '') IS NULL
     OR jsonb_typeof(p_template->'questions') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Modello non valido';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('inkme-template:' || p_studio_id::text, 0));
  SELECT * INTO v_existing FROM public.studio_consent_templates
  WHERE studio_id = p_studio_id AND operation_id = p_operation_id;
  IF FOUND THEN RETURN jsonb_build_object('id', v_existing.id, 'version', v_existing.version); END IF;
  SELECT coalesce(max(version), 0) + 1 INTO v_version FROM public.studio_consent_templates
  WHERE studio_id = p_studio_id;
  INSERT INTO public.studio_consent_templates
    (studio_id, operation_id, version, title, declaration, questions, active)
  VALUES (p_studio_id, p_operation_id, v_version, btrim(p_template->>'title'),
          btrim(p_template->>'declaration'), p_template->'questions',
          coalesce((p_template->>'active')::boolean, false)) RETURNING id INTO v_id;
  RETURN jsonb_build_object('id', v_id, 'version', v_version);
END;
$$;

CREATE OR REPLACE FUNCTION public.inkme_studio_sign_consent(
  p_studio_id uuid, p_document jsonb, p_operation_id uuid
) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  v_appointment uuid := (p_document->>'appointment_id')::uuid;
  v_template_id uuid := (p_document->>'template_id')::uuid;
  v_previous uuid := nullif(p_document->>'supersedes_id', '')::uuid;
  v_customer uuid; v_template record; v_existing record; v_id uuid;
BEGIN
  IF p_operation_id IS NULL OR nullif(btrim(p_document->>'name'), '') IS NULL
     OR nullif(btrim(p_document->>'surname'), '') IS NULL
     OR nullif(btrim(p_document->>'treatment'), '') IS NULL
     OR coalesce(p_document->>'signature_png', '') NOT LIKE 'data:image/png;base64,%'
     OR length(p_document->>'signature_png') < 40 THEN
    RAISE EXCEPTION 'Documento o firma non validi';
  END IF;
  v_customer := public.inkme_studio_lock_appointment(p_studio_id, v_appointment);
  SELECT * INTO v_existing FROM public.studio_consents
  WHERE studio_id = p_studio_id AND operation_id = p_operation_id;
  IF FOUND THEN RETURN jsonb_build_object('id', v_existing.id); END IF;
  SELECT * INTO v_template FROM public.studio_consent_templates
  WHERE id = v_template_id AND studio_id = p_studio_id AND active = true;
  IF NOT FOUND OR v_template.version IS DISTINCT FROM (p_document->>'template_version')::integer
     OR v_template.declaration IS DISTINCT FROM p_document->>'declaration' THEN
    RAISE EXCEPTION 'Modello non disponibile o versione cambiata';
  END IF;
  IF v_previous IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.studio_consents WHERE id = v_previous AND studio_id = p_studio_id
      AND appointment_id = v_appointment AND customer_id = v_customer
  ) THEN RAISE EXCEPTION 'Versione precedente non disponibile'; END IF;
  INSERT INTO public.studio_consents
    (studio_id, customer_id, appointment_id, operation_id, template_id, template_version,
     supersedes_id, name, surname, treatment, declaration, question_snapshot, answers,
     signature_png, signed_at, signed_by)
  VALUES (p_studio_id, v_customer, v_appointment, p_operation_id, v_template.id, v_template.version,
          v_previous, btrim(p_document->>'name'), btrim(p_document->>'surname'),
          btrim(p_document->>'treatment'), v_template.declaration, v_template.questions,
          coalesce(p_document->'answers', '{}'::jsonb), p_document->>'signature_png', now(), auth.uid())
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('id', v_id);
END;
$$;
