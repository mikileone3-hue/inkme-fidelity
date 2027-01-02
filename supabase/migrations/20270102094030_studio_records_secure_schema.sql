-- InkMe Studio records: hardened persistence layer.
-- This migration is committed to the recovery branch only. It has NOT been
-- applied to the connected Supabase project.
begin;

create table if not exists public.studio_billing_accounts (
  id uuid primary key default gen_random_uuid(),
  studio_id uuid not null references public.studios(id),
  customer_id uuid not null references public.customers(id),
  appointment_id uuid not null references public.appointments(id),
  total_cents bigint not null check (total_cents >= 0),
  total_operations jsonb not null default '{}'::jsonb
    check (jsonb_typeof(total_operations) = 'object'),
  created_at timestamptz not null default now(),
  unique (studio_id, appointment_id),
  unique (id, studio_id, customer_id, appointment_id)
);

create table if not exists public.studio_payment_entries (
  id uuid primary key default gen_random_uuid(),
  studio_id uuid not null references public.studios(id),
  customer_id uuid not null references public.customers(id),
  appointment_id uuid not null references public.appointments(id),
  account_id uuid not null,
  operation_id uuid not null,
  amount_cents bigint not null check (amount_cents > 0),
  payment_date date not null,
  method text not null check (length(btrim(method)) between 1 and 80),
  reverses_id uuid unique references public.studio_payment_entries(id),
  reason text,
  created_at timestamptz not null default now(),
  unique (studio_id, operation_id),
  foreign key (account_id, studio_id, customer_id, appointment_id)
    references public.studio_billing_accounts(id, studio_id, customer_id, appointment_id),
  check (reverses_id is null or length(btrim(coalesce(reason, ''))) > 0)
);

create table if not exists public.studio_consent_templates (
  id uuid primary key default gen_random_uuid(),
  studio_id uuid not null references public.studios(id),
  operation_id uuid not null,
  version integer not null check (version > 0),
  title text not null check (length(btrim(title)) between 1 and 160),
  declaration text not null check (length(btrim(declaration)) between 1 and 12000),
  questions jsonb not null default '[]'::jsonb check (jsonb_typeof(questions) = 'array'),
  active boolean not null default false,
  created_at timestamptz not null default now(),
  unique (studio_id, version),
  unique (studio_id, operation_id),
  unique (id, studio_id, version)
);

create table if not exists public.studio_consents (
  id uuid primary key default gen_random_uuid(),
  studio_id uuid not null references public.studios(id),
  customer_id uuid not null references public.customers(id),
  appointment_id uuid not null references public.appointments(id),
  operation_id uuid not null,
  template_id uuid not null,
  template_version integer not null,
  supersedes_id uuid references public.studio_consents(id),
  name text not null,
  surname text not null,
  treatment text not null,
  declaration text not null,
  question_snapshot jsonb not null check (jsonb_typeof(question_snapshot) = 'array'),
  answers jsonb not null check (jsonb_typeof(answers) = 'object'),
  signature_png text not null check (signature_png like 'data:image/png;base64,%'),
  signed_at timestamptz not null default now(),
  signed_by uuid not null references auth.users(id),
  unique (studio_id, operation_id),
  foreign key (template_id, studio_id, template_version)
    references public.studio_consent_templates(id, studio_id, version)
);

create index if not exists studio_payment_entries_appointment_idx
  on public.studio_payment_entries(studio_id, appointment_id, created_at);
create index if not exists studio_consents_customer_idx
  on public.studio_consents(studio_id, customer_id, signed_at desc);

alter table public.studio_billing_accounts enable row level security;
alter table public.studio_payment_entries enable row level security;
alter table public.studio_consent_templates enable row level security;
alter table public.studio_consents enable row level security;

drop policy if exists studio_records_read_accounts on public.studio_billing_accounts;
create policy studio_records_read_accounts on public.studio_billing_accounts
  for select to authenticated using (
    exists (select 1 from public.studios s where s.id = studio_id and s.owner_id = (select auth.uid()))
  );
drop policy if exists studio_records_read_payments on public.studio_payment_entries;
create policy studio_records_read_payments on public.studio_payment_entries
  for select to authenticated using (
    exists (select 1 from public.studios s where s.id = studio_id and s.owner_id = (select auth.uid()))
  );
drop policy if exists studio_records_read_templates on public.studio_consent_templates;
create policy studio_records_read_templates on public.studio_consent_templates
  for select to authenticated using (
    exists (select 1 from public.studios s where s.id = studio_id and s.owner_id = (select auth.uid()))
  );
drop policy if exists studio_records_read_consents on public.studio_consents;
create policy studio_records_read_consents on public.studio_consents
  for select to authenticated using (
    exists (select 1 from public.studios s where s.id = studio_id and s.owner_id = (select auth.uid()))
  );

revoke all on public.studio_billing_accounts, public.studio_payment_entries,
  public.studio_consent_templates, public.studio_consents from anon, authenticated;
grant select on public.studio_billing_accounts, public.studio_payment_entries,
  public.studio_consent_templates, public.studio_consents to authenticated;

create or replace function public.inkme_studio_lock_appointment(
  p_studio_id uuid, p_appointment_id uuid
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare v_customer uuid;
begin
  if auth.uid() is null or not exists (
    select 1 from public.studios s where s.id = p_studio_id and s.owner_id = auth.uid()
  ) then raise exception 'Studio non autorizzato'; end if;
  select a.customer_id into v_customer from public.appointments a
    where a.id = p_appointment_id and a.studio_id = p_studio_id
    for update;
  if not found or v_customer is null or not exists (
    select 1 from public.customers c where c.id = v_customer and c.studio_id = p_studio_id
  ) then raise exception 'Seduta o cliente non disponibile'; end if;
  return v_customer;
end;
$$;

create or replace function public.inkme_studio_set_payment_total(
  p_studio_id uuid, p_appointment_id uuid, p_total_cents bigint, p_operation_id uuid
) returns jsonb language plpgsql security definer set search_path = ''
as $$
declare v_customer uuid; v_account uuid; v_ops jsonb; v_paid bigint;
begin
  if p_total_cents is null or p_total_cents < 0 or p_operation_id is null then
    raise exception 'Totale o identificativo non valido';
  end if;
  v_customer := public.inkme_studio_lock_appointment(p_studio_id, p_appointment_id);
  select a.id, a.total_operations into v_account, v_ops
    from public.studio_billing_accounts a
    where a.studio_id=p_studio_id and a.appointment_id=p_appointment_id for update;
  if v_account is not null and v_ops ? p_operation_id::text then
    if (v_ops->>p_operation_id::text)::bigint is distinct from p_total_cents then
      raise exception 'Identificativo operazione già utilizzato';
    end if;
    return jsonb_build_object('id',v_account,'existing',true);
  end if;
  select coalesce(sum(case when e.reverses_id is null then e.amount_cents else -e.amount_cents end),0)
    into v_paid from public.studio_payment_entries e
    where e.studio_id=p_studio_id and e.appointment_id=p_appointment_id;
  if p_total_cents < v_paid then raise exception 'Totale inferiore al versato'; end if;
  if v_account is null then
    insert into public.studio_billing_accounts(studio_id,customer_id,appointment_id,total_cents,total_operations)
    values(p_studio_id,v_customer,p_appointment_id,p_total_cents,jsonb_build_object(p_operation_id::text,p_total_cents))
    returning id into v_account;
  else
    update public.studio_billing_accounts set total_cents=p_total_cents,
      total_operations=coalesce(v_ops,'{}'::jsonb)||jsonb_build_object(p_operation_id::text,p_total_cents)
      where id=v_account;
  end if;
  return jsonb_build_object('id',v_account,'total_cents',p_total_cents,'paid_cents',v_paid);
end;
$$;

create or replace function public.inkme_studio_record_payment(
  p_studio_id uuid,p_appointment_id uuid,p_amount_cents bigint,
  p_payment_date date,p_method text,p_operation_id uuid
) returns jsonb language plpgsql security definer set search_path = ''
as $$
declare v_customer uuid; v_account uuid; v_total bigint; v_paid bigint; v_old public.studio_payment_entries%rowtype; v_id uuid;
begin
  if p_amount_cents is null or p_amount_cents<=0 or p_payment_date is null
    or nullif(btrim(p_method),'') is null or length(btrim(p_method))>80 or p_operation_id is null
    then raise exception 'Pagamento non valido'; end if;
  v_customer:=public.inkme_studio_lock_appointment(p_studio_id,p_appointment_id);
  select * into v_old from public.studio_payment_entries
    where studio_id=p_studio_id and operation_id=p_operation_id;
  if found then
    if v_old.appointment_id<>p_appointment_id or v_old.amount_cents<>p_amount_cents
      or v_old.payment_date<>p_payment_date or v_old.method<>btrim(p_method) or v_old.reverses_id is not null
      then raise exception 'Identificativo operazione già utilizzato'; end if;
    return jsonb_build_object('id',v_old.id,'existing',true);
  end if;
  select a.id,a.total_cents into v_account,v_total from public.studio_billing_accounts a
    where a.studio_id=p_studio_id and a.appointment_id=p_appointment_id for update;
  if not found then raise exception 'Totale non registrato'; end if;
  select coalesce(sum(case when e.reverses_id is null then e.amount_cents else -e.amount_cents end),0)
    into v_paid from public.studio_payment_entries e
    where e.studio_id=p_studio_id and e.appointment_id=p_appointment_id;
  if p_amount_cents>v_total-v_paid then raise exception 'Importo superiore al residuo'; end if;
  insert into public.studio_payment_entries(studio_id,customer_id,appointment_id,account_id,operation_id,amount_cents,payment_date,method)
    values(p_studio_id,v_customer,p_appointment_id,v_account,p_operation_id,p_amount_cents,p_payment_date,btrim(p_method))
    returning id into v_id;
  return jsonb_build_object('id',v_id,'remaining_cents',v_total-v_paid-p_amount_cents);
end;
$$;

create or replace function public.inkme_studio_reverse_payment(
  p_studio_id uuid,p_entry_id uuid,p_reason text,p_operation_id uuid
) returns jsonb language plpgsql security definer set search_path = ''
as $$
declare v_original public.studio_payment_entries%rowtype; v_old public.studio_payment_entries%rowtype; v_id uuid;
begin
  if p_operation_id is null or nullif(btrim(p_reason),'') is null or length(btrim(p_reason))>500
    then raise exception 'Motivo rettifica necessario'; end if;
  select * into v_original from public.studio_payment_entries
    where id=p_entry_id and studio_id=p_studio_id;
  if not found or v_original.reverses_id is not null then raise exception 'Pagamento originale non disponibile'; end if;
  perform public.inkme_studio_lock_appointment(p_studio_id,v_original.appointment_id);
  select * into v_old from public.studio_payment_entries where studio_id=p_studio_id and operation_id=p_operation_id;
  if found then
    if v_old.reverses_id is distinct from p_entry_id or v_old.reason is distinct from btrim(p_reason)
      then raise exception 'Identificativo operazione già utilizzato'; end if;
    return jsonb_build_object('id',v_old.id,'existing',true);
  end if;
  if exists(select 1 from public.studio_payment_entries e where e.studio_id=p_studio_id and e.reverses_id=p_entry_id)
    then raise exception 'Pagamento già rettificato'; end if;
  insert into public.studio_payment_entries(studio_id,customer_id,appointment_id,account_id,operation_id,amount_cents,payment_date,method,reverses_id,reason)
    values(p_studio_id,v_original.customer_id,v_original.appointment_id,v_original.account_id,p_operation_id,
      v_original.amount_cents,current_date,v_original.method,p_entry_id,btrim(p_reason)) returning id into v_id;
  return jsonb_build_object('id',v_id);
end;
$$;

create or replace function public.inkme_studio_save_consent_template(
  p_studio_id uuid,p_template jsonb,p_operation_id uuid
) returns jsonb language plpgsql security definer set search_path = ''
as $$
declare v_version integer; v_id uuid; v_old public.studio_consent_templates%rowtype;
begin
  if p_operation_id is null or jsonb_typeof(p_template) is distinct from 'object'
    or nullif(btrim(p_template->>'title'),'') is null
    or nullif(btrim(p_template->>'declaration'),'') is null
    or jsonb_typeof(p_template->'questions') is distinct from 'array'
    then raise exception 'Modello non valido'; end if;
  if auth.uid() is null or not exists (
    select 1 from public.studios s where s.id=p_studio_id and s.owner_id=auth.uid()
  ) then raise exception 'Studio non autorizzato'; end if;
  perform pg_advisory_xact_lock(hashtextextended('inkme-template:'||p_studio_id::text,0));
  select * into v_old from public.studio_consent_templates t where t.studio_id=p_studio_id and t.operation_id=p_operation_id;
  if found then
    if v_old.title<>btrim(p_template->>'title') or v_old.declaration<>btrim(p_template->>'declaration')
      or v_old.questions<>p_template->'questions' then
      raise exception 'Identificativo operazione già utilizzato';
    end if;
    return jsonb_build_object('id',v_old.id,'version',v_old.version,'active',v_old.active,'existing',true);
  end if;
  select coalesce(max(t.version),0)+1 into v_version from public.studio_consent_templates t where t.studio_id=p_studio_id;
  if coalesce((p_template->>'active')::boolean,false) then
    update public.studio_consent_templates set active=false where studio_id=p_studio_id and active=true;
  end if;
  insert into public.studio_consent_templates(studio_id,operation_id,version,title,declaration,questions,active)
  values(p_studio_id,p_operation_id,v_version,btrim(p_template->>'title'),btrim(p_template->>'declaration'),
    p_template->'questions',coalesce((p_template->>'active')::boolean,false)) returning id into v_id;
  return jsonb_build_object('id',v_id,'version',v_version);
end;
$$;

create or replace function public.inkme_studio_sign_consent(
  p_studio_id uuid,p_document jsonb,p_operation_id uuid
) returns jsonb language plpgsql security definer set search_path = ''
as $$
declare v_appointment uuid; v_customer uuid; v_template_id uuid; v_template public.studio_consent_templates%rowtype;
  v_old public.studio_consents%rowtype; v_previous uuid; v_id uuid; v_name text; v_surname text; v_treatment text;
begin
  if p_operation_id is null or jsonb_typeof(p_document) is distinct from 'object'
    or nullif(p_document->>'appointment_id','') is null or nullif(p_document->>'template_id','') is null
    then raise exception 'Documento non valido'; end if;
  v_appointment:=(p_document->>'appointment_id')::uuid;
  v_template_id:=(p_document->>'template_id')::uuid;
  v_previous:=nullif(p_document->>'supersedes_id','')::uuid;
  v_name:=btrim(coalesce(p_document->>'name',''));
  v_surname:=btrim(coalesce(p_document->>'surname',''));
  v_treatment:=btrim(coalesce(p_document->>'treatment',''));
  if length(v_name) not between 1 and 100 or length(v_surname) not between 1 and 100
    or length(v_treatment) not between 1 and 2000
    or coalesce(p_document->>'signature_png','') not like 'data:image/png;base64,%'
    or length(p_document->>'signature_png')>700000
    or jsonb_typeof(p_document->'answers') is distinct from 'object'
    then raise exception 'Dati o firma non validi'; end if;
  v_customer:=public.inkme_studio_lock_appointment(p_studio_id,v_appointment);
  select * into v_old from public.studio_consents c where c.studio_id=p_studio_id and c.operation_id=p_operation_id;
  if found then
    if v_old.appointment_id<>v_appointment or v_old.customer_id<>v_customer
      or v_old.template_id<>v_template_id
      or v_old.template_version is distinct from (p_document->>'template_version')::integer
      or v_old.supersedes_id is distinct from v_previous
      or v_old.name<>v_name or v_old.surname<>v_surname or v_old.treatment<>v_treatment
      or v_old.declaration<>p_document->>'declaration'
      or v_old.question_snapshot is distinct from p_document->'question_snapshot'
      or v_old.answers is distinct from p_document->'answers'
      or v_old.signature_png<>p_document->>'signature_png' then
      raise exception 'Identificativo operazione già utilizzato';
    end if;
    return jsonb_build_object('id',v_old.id,'existing',true);
  end if;
  select * into v_template from public.studio_consent_templates t
    where t.id=v_template_id and t.studio_id=p_studio_id and t.active=true;
  if not found or v_template.version is distinct from (p_document->>'template_version')::integer
    or v_template.declaration is distinct from p_document->>'declaration'
    or v_template.questions is distinct from p_document->'question_snapshot'
    then raise exception 'Modello non disponibile o versione cambiata'; end if;
  if v_previous is not null and not exists(select 1 from public.studio_consents c
    where c.id=v_previous and c.studio_id=p_studio_id and c.appointment_id=v_appointment and c.customer_id=v_customer)
    then raise exception 'Versione precedente non disponibile'; end if;
  if exists(select 1 from jsonb_array_elements(v_template.questions) q
    where nullif(q->>'id','') is null or nullif(q->>'label','') is null
      or coalesce(q->>'type','') not in ('text','checkbox')
      or coalesce((q->>'required')::boolean,false) not in (true,false))
    then raise exception 'Configurazione domande del modello non valida'; end if;
  if exists(select 1 from jsonb_array_elements(v_template.questions) q
    where coalesce((q->>'required')::boolean,false)
      and (not (p_document->'answers' ? (q->>'id'))
        or (q->>'type'='text' and nullif(btrim(p_document->'answers'->>(q->>'id')),'') is null)
        or (q->>'type'='checkbox' and p_document->'answers'->(q->>'id') is distinct from 'true'::jsonb)))
    then raise exception 'Risposte obbligatorie mancanti'; end if;
  if exists(select 1 from jsonb_array_elements(v_template.questions) q
    where p_document->'answers' ? (q->>'id')
      and ((q->>'type'='checkbox' and jsonb_typeof(p_document->'answers'->(q->>'id')) <> 'boolean')
        or (q->>'type'='text' and jsonb_typeof(p_document->'answers'->(q->>'id')) <> 'string')))
    then raise exception 'Formato delle risposte non valido'; end if;
  insert into public.studio_consents(studio_id,customer_id,appointment_id,operation_id,template_id,template_version,
    supersedes_id,name,surname,treatment,declaration,question_snapshot,answers,signature_png,signed_at,signed_by)
  values(p_studio_id,v_customer,v_appointment,p_operation_id,v_template.id,v_template.version,v_previous,
    v_name,v_surname,v_treatment,v_template.declaration,v_template.questions,p_document->'answers',
    p_document->>'signature_png',now(),auth.uid()) returning id into v_id;
  return jsonb_build_object('id',v_id);
end;
$$;

revoke all on function public.inkme_studio_lock_appointment(uuid,uuid) from public, anon;
revoke all on function public.inkme_studio_set_payment_total(uuid,uuid,bigint,uuid) from public, anon;
revoke all on function public.inkme_studio_record_payment(uuid,uuid,bigint,date,text,uuid) from public, anon;
revoke all on function public.inkme_studio_reverse_payment(uuid,uuid,text,uuid) from public, anon;
revoke all on function public.inkme_studio_save_consent_template(uuid,jsonb,uuid) from public, anon;
revoke all on function public.inkme_studio_sign_consent(uuid,jsonb,uuid) from public, anon;
grant execute on function public.inkme_studio_lock_appointment(uuid,uuid) to authenticated;
grant execute on function public.inkme_studio_set_payment_total(uuid,uuid,bigint,uuid) to authenticated;
grant execute on function public.inkme_studio_record_payment(uuid,uuid,bigint,date,text,uuid) to authenticated;
grant execute on function public.inkme_studio_reverse_payment(uuid,uuid,text,uuid) to authenticated;
grant execute on function public.inkme_studio_save_consent_template(uuid,jsonb,uuid) to authenticated;
grant execute on function public.inkme_studio_sign_consent(uuid,jsonb,uuid) to authenticated;

commit;
