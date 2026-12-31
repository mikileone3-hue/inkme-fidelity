-- Local proposal. Verify the existing appointments schema and status values before applying.
-- Existing rows remain unchanged. No historical duration is inferred.
ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS duration_minutes integer CHECK (duration_minutes BETWEEN 1 AND 1440),
  ADD COLUMN IF NOT EXISTS notes text,
  ADD COLUMN IF NOT EXISTS project_id uuid,
  ADD COLUMN IF NOT EXISTS project_name text;

-- Serialize overlapping confirmed bookings for the same studio.
-- Existing bookings without a duration occupy 24 hours conservatively.
-- Unchanged scheduling fields do not revalidate historical overlaps.
CREATE FUNCTION public.inkme_studio_check_appointment_overlap()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.status IS NOT DISTINCT FROM OLD.status
       AND NEW.appointment_date IS NOT DISTINCT FROM OLD.appointment_date
       AND NEW.duration_minutes IS NOT DISTINCT FROM OLD.duration_minutes
       AND NEW.studio_id IS NOT DISTINCT FROM OLD.studio_id THEN
      RETURN NEW;
    END IF;
  END IF;
  IF lower(coalesce(NEW.status::text, '')) <> 'confermato'
     OR NEW.appointment_date IS NULL OR NEW.studio_id IS NULL THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.studio_id::text, 0));

  IF EXISTS (
    SELECT 1
    FROM public.appointments a
    WHERE a.studio_id = NEW.studio_id
      AND a.id IS DISTINCT FROM NEW.id
      AND lower(coalesce(a.status::text, '')) = 'confermato'
      AND a.appointment_date < NEW.appointment_date + make_interval(mins => coalesce(NEW.duration_minutes, 1440))
      AND NEW.appointment_date < a.appointment_date + make_interval(mins => coalesce(a.duration_minutes, 1440))
  ) THEN
    RAISE EXCEPTION 'Appuntamento sovrapposto a una seduta confermata'
      USING ERRCODE = '23P01';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER inkme_studio_appointment_overlap
BEFORE INSERT OR UPDATE ON public.appointments
FOR EACH ROW EXECUTE FUNCTION public.inkme_studio_check_appointment_overlap();
