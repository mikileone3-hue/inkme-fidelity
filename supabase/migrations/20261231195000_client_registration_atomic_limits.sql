-- Atomic server-side throttling for public studio registration requests.
-- This migration is committed to the recovery branch only; it is NOT applied remotely.

begin;

create or replace function public.inkme_registration_create_request(
  p_studio_id uuid,
  p_full_name text,
  p_phone text,
  p_fingerprint text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ip_count integer;
  v_phone_count integer;
begin
  if p_studio_id is null
     or p_full_name is null
     or length(btrim(p_full_name)) not between 2 and 120
     or p_phone is null
     or p_phone !~ '^39[0-9]{10}
    raise exception 'Dati richiesta non validi';
  end if;

  if not exists (
    select 1 from public.studios s where s.id = p_studio_id
  ) then
    raise exception 'Studio non disponibile';
  end if;

  -- All requests acquire locks in the same order: fingerprint, then studio/phone.
  -- Counts and insert therefore execute as one serialized transaction for each key.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('inkme-registration-ip:' || p_fingerprint, 0)
  );
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('inkme-registration-phone:' || p_studio_id::text || ':' || p_phone, 0)
  );

  if exists (
    select 1 from public.studio_registration_requests r
    where r.studio_id = p_studio_id
      and r.phone_normalized = p_phone
      and r.status = 'pending'
  ) then
    return jsonb_build_object('success', true, 'duplicate', true);
  end if;

  select count(*)::integer into v_ip_count
  from public.studio_registration_requests r
  where r.request_fingerprint = p_fingerprint
    and r.created_at >= now() - interval '1 hour';

  if v_ip_count >= 5 then
    raise exception 'Troppe richieste da questo dispositivo. Riprova più tardi.';
  end if;

  select count(*)::integer into v_phone_count
  from public.studio_registration_requests r
  where r.studio_id = p_studio_id
    and r.phone_normalized = p_phone
    and r.created_at >= now() - interval '24 hours';

  if v_phone_count >= 3 then
    raise exception 'Troppe richieste per questo numero. Riprova più tardi.';
  end if;

  insert into public.studio_registration_requests (
    studio_id, full_name, phone, phone_normalized, request_fingerprint
  ) values (
    p_studio_id, btrim(p_full_name), '+' || p_phone, p_phone, p_fingerprint
  );

  return jsonb_build_object('success', true, 'duplicate', false);
end;
$$;

revoke all on function public.inkme_registration_create_request(uuid,text,text,text)
  from public, anon, authenticated;
grant execute on function public.inkme_registration_create_request(uuid,text,text,text)
  to service_role;

commit;

     or p_fingerprint is null
     or p_fingerprint !~ '^[0-9a-f]{64}
    raise exception 'Dati richiesta non validi';
  end if;

  if not exists (
    select 1 from public.studios s where s.id = p_studio_id
  ) then
    raise exception 'Studio non disponibile';
  end if;

  -- All requests acquire locks in the same order: fingerprint, then studio/phone.
  -- Counts and insert therefore execute as one serialized transaction for each key.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('inkme-registration-ip:' || p_fingerprint, 0)
  );
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('inkme-registration-phone:' || p_studio_id::text || ':' || p_phone, 0)
  );

  select count(*)::integer into v_ip_count
  from public.studio_registration_requests r
  where r.request_fingerprint = p_fingerprint
    and r.created_at >= now() - interval '1 hour';

  if v_ip_count >= 5 then
    raise exception 'Troppe richieste da questo dispositivo. Riprova più tardi.';
  end if;

  select count(*)::integer into v_phone_count
  from public.studio_registration_requests r
  where r.studio_id = p_studio_id
    and r.phone_normalized = p_phone
    and r.created_at >= now() - interval '24 hours';

  if v_phone_count >= 3 then
    raise exception 'Troppe richieste per questo numero. Riprova più tardi.';
  end if;

  if exists (
    select 1 from public.studio_registration_requests r
    where r.studio_id = p_studio_id
      and r.phone_normalized = p_phone
      and r.status = 'pending'
  ) then
    return jsonb_build_object('success', true, 'duplicate', true);
  end if;

  insert into public.studio_registration_requests (
    studio_id, full_name, phone, phone_normalized, request_fingerprint
  ) values (
    p_studio_id, btrim(p_full_name), '+' || p_phone, p_phone, p_fingerprint
  );

  return jsonb_build_object('success', true, 'duplicate', false);
end;
$$;

revoke all on function public.inkme_registration_create_request(uuid,text,text,text)
  from public, anon, authenticated;
grant execute on function public.inkme_registration_create_request(uuid,text,text,text)
  to service_role;

commit;
 then
    raise exception 'Dati richiesta non validi';
  end if;

  if not exists (
    select 1 from public.studios s where s.id = p_studio_id
  ) then
    raise exception 'Studio non disponibile';
  end if;

  -- All requests acquire locks in the same order: fingerprint, then studio/phone.
  -- Counts and insert therefore execute as one serialized transaction for each key.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('inkme-registration-ip:' || p_fingerprint, 0)
  );
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('inkme-registration-phone:' || p_studio_id::text || ':' || p_phone, 0)
  );

  select count(*)::integer into v_ip_count
  from public.studio_registration_requests r
  where r.request_fingerprint = p_fingerprint
    and r.created_at >= now() - interval '1 hour';

  if v_ip_count >= 5 then
    raise exception 'Troppe richieste da questo dispositivo. Riprova più tardi.';
  end if;

  select count(*)::integer into v_phone_count
  from public.studio_registration_requests r
  where r.studio_id = p_studio_id
    and r.phone_normalized = p_phone
    and r.created_at >= now() - interval '24 hours';

  if v_phone_count >= 3 then
    raise exception 'Troppe richieste per questo numero. Riprova più tardi.';
  end if;

  if exists (
    select 1 from public.studio_registration_requests r
    where r.studio_id = p_studio_id
      and r.phone_normalized = p_phone
      and r.status = 'pending'
  ) then
    return jsonb_build_object('success', true, 'duplicate', true);
  end if;

  insert into public.studio_registration_requests (
    studio_id, full_name, phone, phone_normalized, request_fingerprint
  ) values (
    p_studio_id, btrim(p_full_name), '+' || p_phone, p_phone, p_fingerprint
  );

  return jsonb_build_object('success', true, 'duplicate', false);
end;
$$;

revoke all on function public.inkme_registration_create_request(uuid,text,text,text)
  from public, anon, authenticated;
grant execute on function public.inkme_registration_create_request(uuid,text,text,text)
  to service_role;

commit;
