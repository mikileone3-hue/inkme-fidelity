-- Hardened, repeatable Studio agenda integrity migration.
-- Not applied to the connected Supabase project.
begin;

alter table public.appointments
  add column if not exists duration_minutes integer,
  add column if not exists notes text,
  add column if not exists project_id uuid,
  add column if not exists project_name text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid='public.appointments'::regclass
      and conname='appointments_duration_minutes_check'
  ) then
    alter table public.appointments
      add constraint appointments_duration_minutes_check
      check (duration_minutes between 1 and 1440) not valid;
  end if;
end $$;

create or replace function public.inkme_studio_check_appointment_overlap()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.duration_minutes is not null and (new.duration_minutes < 1 or new.duration_minutes > 1440) then
    raise exception 'Durata appuntamento non valida';
  end if;

  if new.customer_id is not null and not exists (
    select 1 from public.customers c
    where c.id=new.customer_id and c.studio_id=new.studio_id
  ) then
    raise exception 'Il cliente non appartiene allo studio';
  end if;

  if tg_op='UPDATE' then
    if new.status is not distinct from old.status
      and new.appointment_date is not distinct from old.appointment_date
      and new.duration_minutes is not distinct from old.duration_minutes
      and new.studio_id is not distinct from old.studio_id then
      return new;
    end if;
  end if;

  if lower(coalesce(new.status::text,'')) <> 'confermato'
    or new.appointment_date is null or new.studio_id is null then
    return new;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(new.studio_id::text,0));

  if exists (
    select 1 from public.appointments a
    where a.studio_id=new.studio_id
      and a.id is distinct from new.id
      and lower(coalesce(a.status::text,''))='confermato'
      and a.appointment_date < new.appointment_date
        + make_interval(mins => coalesce(new.duration_minutes,1440))
      and new.appointment_date < a.appointment_date
        + make_interval(mins => coalesce(a.duration_minutes,1440))
  ) then
    raise exception 'Appuntamento sovrapposto a una seduta confermata'
      using errcode='23P01';
  end if;
  return new;
end;
$$;

drop trigger if exists inkme_studio_appointment_overlap on public.appointments;
create trigger inkme_studio_appointment_overlap
before insert or update on public.appointments
for each row execute function public.inkme_studio_check_appointment_overlap();

commit;
