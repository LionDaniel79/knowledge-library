-- Keep direct DELETE off the web role. Only the specified completed version is removed.
CREATE OR REPLACE FUNCTION public.library_delete_completion(
  p_owner text, p_id uuid, p_expected_version integer
)
RETURNS boolean LANGUAGE sql STRICT SECURITY DEFINER SET search_path = pg_catalog
AS $delete_completion$
  WITH removed AS (
    DELETE FROM public.library_cycles
    WHERE owner_id = p_owner AND id = p_id
      AND version = p_expected_version AND status = 'completed'
    RETURNING id
  )
  SELECT EXISTS (SELECT 1 FROM removed);
$delete_completion$;

REVOKE ALL ON FUNCTION public.library_delete_completion(text,uuid,integer) FROM PUBLIC;
DO $grant_completion_delete$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'library_web_runtime') THEN
    GRANT EXECUTE ON FUNCTION public.library_delete_completion(text,uuid,integer) TO library_web_runtime;
  END IF;
END
$grant_completion_delete$;
