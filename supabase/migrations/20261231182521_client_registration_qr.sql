-- Permanent public studio registration QR and moderated client requests.
-- This migration is committed to the recovery branch only. Not applied remotely.
begin;

alter table public.studios
  add column if not exists registration_token uuid not null default gen_random_uuid();

create unique index if not exists studios_registration_token_uidx
  on public.studios(registration_token);

create table if not exists public.studio_registration_requests (
  id uuid primary key default gen_random_uuid(),
  studio_id uuid not null references public.studios(id) on delete cascade,
  full_name text not null check (length(btrim(full_name)) between 2 and 120),
  phone text not null,
  phone_normalized text not null check (phone_normalized ~ '^39[0-9]{10}$'),
  request_fingerprint text not null,
  status text not null default 'pending'
    check (status in ('pending','approved','rejected')),
  customer_id uuid references public.customers(id),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id)
);

create index if not exists studio_registration_requests_queue_idx
  on public.studio_registration_requests(studio_id,status,created_at desc);
create index if not exists studio_registration_requests_phone_idx
  on public.studio_registration_requests(studio_id,phone_normalized,created_at desc);
create unique index if not exists studio_registration_requests_pending_phone_uidx
  on public.studio_registration_requests(studio_id,phone_normalized)
  where status='pending';

alter table public.studio_registration_requests enable row level security;
revoke all on public.studio_registration_requests from anon, authenticated;
grant select on public.studio_registration_requests to service_role;
grant insert,update,delete on public.studio_registration_requests to service_role;

create or replace function public.inkme_registration_approve(
  p_request_id uuid,
  p_actor_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_request public.studio_registration_requests%rowtype;
  v_studio_owner uuid;
  v_matches uuid[];
  v_customer_id uuid;
begin
  select * into v_request
    from public.studio_registration_requests
    where id=p_request_id
    for update;
  if not found or v_request.status <> 'pending' then
    raise exception 'Richiesta non disponibile';
  end if;

  select s.owner_id into v_studio_owner
    from public.studios s where s.id=v_request.studio_id;
  if v_studio_owner is null or v_studio_owner <> p_actor_id then
    raise exception 'Studio non autorizzato';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    v_request.studio_id::text || ':' || v_request.phone_normalized,0
  ));

  select array_agg(c.id) into v_matches
    from public.customers c
    where c.studio_id=v_request.studio_id
      and regexp_replace(coalesce(c.phone,''),'[^0-9]','','g') in (
        v_request.phone_normalized,
        substring(v_request.phone_normalized from 3)
      );

  if coalesce(cardinality(v_matches),0)>1 then
    raise exception 'Più clienti hanno questo numero: verifica manualmente';
  elsif coalesce(cardinality(v_matches),0)=1 then
    v_customer_id:=v_matches[1];
    if exists(select 1 from public.customers c where c.id=v_customer_id and c.is_archived) then
      raise exception 'Il cliente corrispondente è archiviato';
    end if;
    if exists(select 1 from public.customers c where c.id=v_customer_id and c.auth_user_id is not null) then
      raise exception 'Questo numero è già associato a un account';
    end if;
    if exists(select 1 from public.studio_registration_requests r
      where r.customer_id=v_customer_id and r.status='approved') then
      raise exception 'Questo cliente ha già una richiesta approvata';
    end if;
  else
    insert into public.customers(studio_id,name,phone)
      values(v_request.studio_id,v_request.full_name,v_request.phone)
      returning id into v_customer_id;
  end if;

  update public.studio_registration_requests
    set status='approved',customer_id=v_customer_id,
        reviewed_at=now(),reviewed_by=p_actor_id
    where id=p_request_id and status='pending';

  return jsonb_build_object('success',true,'customer_id',v_customer_id);
end;
$$;

revoke all on function public.inkme_registration_approve(uuid,uuid) from public,anon,authenticated;
grant execute on function public.inkme_registration_approve(uuid,uuid) to service_role;

commit;
