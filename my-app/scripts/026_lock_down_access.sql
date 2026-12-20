-- =============================================
-- 026: LOCK DOWN DATABASE ACCESS
-- =============================================
-- Run AFTER 000, 021 and 025 (safe to re-run). Deploy the matching app version at the same
-- time: older versions of the app read these tables directly and stop working.
--
-- Before this script the "anon" key, which every visitor's browser receives, could read and
-- change every table, including password hashes. Now:
--   * Password, session, registration and notification tables: app server only (service role).
--   * Everything else: the browser sends its session token in the x-session-token header and
--     sees only its own college. Department administrators change only their own department.
--   * Timetables are written only by the app server and the edge functions.
--   * Teachers' phone numbers (their sign-in secret) and email addresses: app server only.
--
-- Running it signs everyone out once.
-- =============================================

BEGIN;

-- ---------------------------------------------
-- 1. Who is asking? Resolved from the session token, never from anything else in the request
-- ---------------------------------------------
CREATE OR REPLACE FUNCTION app_scope(OUT role TEXT, OUT user_id UUID, OUT college_id UUID, OUT department_id UUID)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_token TEXT := NULLIF(current_setting('request.headers', true), '')::json ->> 'x-session-token';
  v_role TEXT;
  v_user UUID;
  v_college UUID;
  v_department UUID;
BEGIN
  IF v_token IS NULL OR length(v_token) < 16 THEN RETURN; END IF;

  SELECT s.user_type, s.user_id INTO v_role, v_user
  FROM user_sessions s WHERE s.session_token = v_token AND s.expires_at > now();

  IF v_role = 'college_admin' THEN
    SELECT c.id INTO v_college FROM timetable_administrators c WHERE c.id = v_user AND c.is_active;
  ELSIF v_role = 'department_admin' THEN
    SELECT a.college_id, a.department_id INTO v_college, v_department
    FROM department_admins a JOIN timetable_administrators c ON c.id = a.college_id AND c.is_active
    WHERE a.id = v_user AND a.is_active;
  ELSIF v_role = 'faculty' THEN
    SELECT f.college_id INTO v_college
    FROM faculty f JOIN timetable_administrators c ON c.id = f.college_id AND c.is_active
    WHERE f.id = v_user AND f.is_active;
  END IF;

  -- Deactivated accounts and system administrators have no college, so they see nothing here
  IF v_college IS NULL THEN RETURN; END IF;
  role := v_role; user_id := v_user; college_id := v_college; department_id := v_department;
END $$;

-- Policies call these as (SELECT app_college()), which PostgreSQL evaluates once per query
CREATE OR REPLACE FUNCTION app_role() RETURNS TEXT LANGUAGE sql STABLE SET search_path = public, pg_temp AS 'SELECT s.role FROM app_scope() s';
CREATE OR REPLACE FUNCTION app_user() RETURNS UUID LANGUAGE sql STABLE SET search_path = public, pg_temp AS 'SELECT s.user_id FROM app_scope() s';
CREATE OR REPLACE FUNCTION app_college() RETURNS UUID LANGUAGE sql STABLE SET search_path = public, pg_temp AS 'SELECT s.college_id FROM app_scope() s';
CREATE OR REPLACE FUNCTION app_department() RETURNS UUID LANGUAGE sql STABLE SET search_path = public, pg_temp AS 'SELECT s.department_id FROM app_scope() s';

-- ---------------------------------------------
-- 1b. An approved registration keeps the password its owner chose, instead of a generated one
--     sent by email
-- ---------------------------------------------
CREATE OR REPLACE FUNCTION approve_registration_request(
  p_request_id UUID,
  p_admin_id UUID
)
RETURNS JSON AS $$
DECLARE
  v_request RECORD;
  v_new_admin_id UUID;
BEGIN
  SELECT * INTO v_request
  FROM registration_requests
  WHERE id = p_request_id AND status = 'pending';

  IF NOT FOUND THEN
    RETURN json_build_object('success', false, 'message', 'Request not found or already processed');
  END IF;

  IF EXISTS (SELECT 1 FROM timetable_administrators WHERE username = v_request.username) THEN
    RETURN json_build_object('success', false, 'message', 'Username already exists');
  END IF;

  IF EXISTS (SELECT 1 FROM timetable_administrators WHERE email = v_request.email) THEN
    RETURN json_build_object('success', false, 'message', 'Email already exists');
  END IF;

  INSERT INTO timetable_administrators (
    username, name, email, phone, institution_name,
    password_hash, is_active, created_by
  ) VALUES (
    v_request.username, v_request.full_name, v_request.email,
    v_request.phone, v_request.institution_name,
    v_request.requested_password, -- already hashed when the request was made
    true, p_admin_id
  ) RETURNING id INTO v_new_admin_id;

  UPDATE registration_requests
  SET status = 'approved', reviewed_by = p_admin_id, reviewed_at = NOW()
  WHERE id = p_request_id;

  RETURN json_build_object(
    'success', true,
    'message', 'Registration approved successfully',
    'admin_id', v_new_admin_id,
    'username', v_request.username,
    'email', v_request.email,
    'name', v_request.full_name
  );
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------
-- 2. Remove every existing policy and privilege, then grant only what the browser needs
-- ---------------------------------------------
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN SELECT tablename, policyname FROM pg_policies WHERE schemaname = 'public' LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', r.policyname, r.tablename);
  END LOOP;
  FOR r IN SELECT c.relname, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v') LOOP
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', r.relname);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', r.relname);
    IF r.relkind <> 'v' THEN EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', r.relname); END IF;
  END LOOP;
  -- Functions that act on the caller's word (publish, approve, hash and so on) are server only
  FOR r IN SELECT p.oid::regprocedure AS f FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.proname IN
             ('publish_timetable_job', 'approve_registration_request', 'reject_registration_request',
              'hash_password', 'verify_password', 'cleanup_expired_sessions', 'trigger_whatsapp_notifications') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.f);
  END LOOP;
END $$;

-- Tables added later start closed as well
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON departments, faculty_availability, classrooms, subjects, subject_faculty, sections, section_subjects TO anon, authenticated;
GRANT SELECT ON academic_years, timetable_jobs, timetable_base, timetable_optimized, committed_timetable TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON faculty TO anon, authenticated;
GRANT SELECT (id, code, name, department_id, college_id, is_active, created_by, created_at, updated_at) ON faculty TO anon, authenticated;

-- The view must apply the reader's rules, not its owner's
ALTER VIEW committed_timetable SET (security_invoker = on);

-- ---------------------------------------------
-- 3. College data: read within the college, written by the college administrator
-- ---------------------------------------------
CREATE POLICY read_years ON academic_years FOR SELECT USING (true);

CREATE POLICY read_college ON departments FOR SELECT USING (college_id = (SELECT app_college()));
CREATE POLICY write_college ON departments FOR ALL
  USING (college_id = (SELECT app_college()) AND (SELECT app_role()) = 'college_admin')
  WITH CHECK (college_id = (SELECT app_college()) AND (SELECT app_role()) = 'college_admin');

CREATE POLICY read_college ON classrooms FOR SELECT USING (college_id = (SELECT app_college()));
CREATE POLICY write_college ON classrooms FOR ALL
  USING (college_id = (SELECT app_college()) AND (SELECT app_role()) = 'college_admin')
  WITH CHECK (college_id = (SELECT app_college()) AND (SELECT app_role()) = 'college_admin');

-- A teacher sees only their own record
CREATE POLICY read_college ON faculty FOR SELECT
  USING (college_id = (SELECT app_college()) AND ((SELECT app_role()) <> 'faculty' OR id = (SELECT app_user())));
CREATE POLICY write_college ON faculty FOR ALL
  USING (college_id = (SELECT app_college()) AND (SELECT app_role()) = 'college_admin')
  WITH CHECK (college_id = (SELECT app_college()) AND (SELECT app_role()) = 'college_admin'
    AND (department_id IS NULL OR department_id IN (SELECT id FROM departments)));

CREATE POLICY read_college ON faculty_availability FOR SELECT USING (faculty_id IN (SELECT id FROM faculty));
CREATE POLICY write_college ON faculty_availability FOR ALL
  USING ((SELECT app_role()) = 'college_admin' AND faculty_id IN (SELECT id FROM faculty))
  WITH CHECK ((SELECT app_role()) = 'college_admin' AND faculty_id IN (SELECT id FROM faculty));

-- ---------------------------------------------
-- 4. Department data: read within the college, written by the department's administrator
-- ---------------------------------------------
CREATE POLICY read_college ON subjects FOR SELECT USING (college_id = (SELECT app_college()));
CREATE POLICY write_department ON subjects FOR ALL
  USING (college_id = (SELECT app_college()) AND department_id = (SELECT app_department()))
  WITH CHECK (college_id = (SELECT app_college()) AND department_id = (SELECT app_department()));

CREATE POLICY read_college ON sections FOR SELECT USING (college_id = (SELECT app_college()));
CREATE POLICY write_department ON sections FOR ALL
  USING (college_id = (SELECT app_college()) AND department_id = (SELECT app_department()))
  WITH CHECK (college_id = (SELECT app_college()) AND department_id = (SELECT app_department()));

CREATE POLICY read_college ON subject_faculty FOR SELECT USING (subject_id IN (SELECT id FROM subjects));
CREATE POLICY write_department ON subject_faculty FOR ALL
  USING (subject_id IN (SELECT id FROM subjects WHERE department_id = (SELECT app_department())))
  WITH CHECK (subject_id IN (SELECT id FROM subjects WHERE department_id = (SELECT app_department()))
    AND faculty_id IN (SELECT id FROM faculty));

CREATE POLICY read_college ON section_subjects FOR SELECT USING (section_id IN (SELECT id FROM sections));
CREATE POLICY write_department ON section_subjects FOR ALL
  USING (section_id IN (SELECT id FROM sections WHERE department_id = (SELECT app_department())))
  WITH CHECK (section_id IN (SELECT id FROM sections WHERE department_id = (SELECT app_department()))
    AND subject_id IN (SELECT id FROM subjects) AND faculty_id IN (SELECT id FROM faculty));

-- ---------------------------------------------
-- 5. Timetables: published ones are visible in the college, drafts only to their department
--    and the college administrator
-- ---------------------------------------------
CREATE POLICY read_jobs ON timetable_jobs FOR SELECT
  USING (college_id = (SELECT app_college())
    AND (is_published OR department_id = (SELECT app_department()) OR (SELECT app_role()) = 'college_admin'));
CREATE POLICY read_slots ON timetable_base FOR SELECT USING (job_id IN (SELECT id FROM timetable_jobs));
CREATE POLICY read_slots ON timetable_optimized FOR SELECT USING (job_id IN (SELECT id FROM timetable_jobs));

-- ---------------------------------------------
-- 6. File storage: the old "service role" policy applied to everyone, so anyone could upload
--    or delete. The service role needs no policy.
-- ---------------------------------------------
DO $$
BEGIN
  IF to_regclass('storage.objects') IS NOT NULL THEN
    DROP POLICY IF EXISTS "Service role can manage faculty timetable PDFs" ON storage.objects;
  END IF;
END $$;

-- Sessions created while the tables were open may have been copied: everyone signs in again
DELETE FROM user_sessions;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- Accounts still using the password from the old setup script. If a row appears, change it:
--   UPDATE admin_users SET password_hash = hash_password('a new long password') WHERE username = 'admin';
SELECT username AS change_this_password_now FROM admin_users WHERE password_hash = crypt('admin123', password_hash);
