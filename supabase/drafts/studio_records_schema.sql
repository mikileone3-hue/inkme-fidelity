-- BOZZA STRUTTURALE, NON MIGRAZIONE.
-- Il blocco impedisce l'esecuzione accidentale. Non applicare questo file.
-- Le definizioni descrivono i dati richiesti dalla logica applicativa.
DO $$ BEGIN
  RAISE EXCEPTION 'Bozza Studio: schema non pronto per applicazione';
END $$;

CREATE TABLE public.studio_billing_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  studio_id uuid NOT NULL REFERENCES public.studios(id),
  customer_id uuid NOT NULL REFERENCES public.customers(id),
  appointment_id uuid NOT NULL UNIQUE REFERENCES public.appointments(id),
  total_cents bigint NOT NULL CHECK (total_cents >= 0),
  total_operations jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(total_operations) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.studio_payment_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  studio_id uuid NOT NULL REFERENCES public.studios(id),
  customer_id uuid NOT NULL REFERENCES public.customers(id),
  appointment_id uuid NOT NULL REFERENCES public.appointments(id),
  account_id uuid NOT NULL REFERENCES public.studio_billing_accounts(id),
  operation_id uuid NOT NULL,
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  payment_date date NOT NULL,
  method text NOT NULL CHECK (length(btrim(method)) > 0),
  reverses_id uuid UNIQUE REFERENCES public.studio_payment_entries(id),
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (studio_id, operation_id),
  CHECK (reverses_id IS NULL OR length(btrim(coalesce(reason, ''))) > 0)
);

CREATE TABLE public.studio_consent_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  studio_id uuid NOT NULL REFERENCES public.studios(id),
  operation_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  title text NOT NULL,
  declaration text NOT NULL,
  questions jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(questions) = 'array'),
  active boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (studio_id, version),
  UNIQUE (studio_id, operation_id)
);

CREATE TABLE public.studio_consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  studio_id uuid NOT NULL REFERENCES public.studios(id),
  customer_id uuid NOT NULL REFERENCES public.customers(id),
  appointment_id uuid NOT NULL REFERENCES public.appointments(id),
  operation_id uuid NOT NULL,
  template_id uuid NOT NULL REFERENCES public.studio_consent_templates(id),
  template_version integer NOT NULL,
  supersedes_id uuid REFERENCES public.studio_consents(id),
  name text NOT NULL,
  surname text NOT NULL,
  treatment text NOT NULL,
  declaration text NOT NULL,
  question_snapshot jsonb NOT NULL,
  answers jsonb NOT NULL,
  signature_png text NOT NULL,
  signed_at timestamptz NOT NULL DEFAULT now(),
  signed_by uuid REFERENCES auth.users(id),
  UNIQUE (studio_id, operation_id)
);
