-- Delete only the selected active reading cycle; never grant general table DELETE.
CREATE OR REPLACE FUNCTION public.library_delete_active_reading(
  p_owner text, p_id uuid, p_expected_version integer
)
RETURNS boolean LANGUAGE sql STRICT SECURITY DEFINER SET search_path = pg_catalog
AS $delete_reading$
  WITH removed AS (
    DELETE FROM public.library_cycles
    WHERE owner_id = p_owner AND id = p_id
      AND version = p_expected_version AND status = 'reading'
    RETURNING id
  )
  SELECT EXISTS (SELECT 1 FROM removed);
$delete_reading$;

REVOKE ALL ON FUNCTION public.library_delete_active_reading(text,uuid,integer) FROM PUBLIC;
DO $grant_reading_delete$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'library_web_runtime') THEN
    GRANT EXECUTE ON FUNCTION public.library_delete_active_reading(text,uuid,integer) TO library_web_runtime;
  END IF;
END
$grant_reading_delete$;
