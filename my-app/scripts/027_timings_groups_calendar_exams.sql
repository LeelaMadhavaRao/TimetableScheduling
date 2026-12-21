-- =============================================
-- 027: COLLEGE TIMINGS AND RULES, LINKED CLASSES, HOLIDAYS, EXAMS, ASSISTANT
-- =============================================
-- Run AFTER 026 (safe to re-run). Adds tables and columns and widens limits; it does not change
-- or delete existing data. Run it BEFORE the matching app version and edge functions go live.
-- A college that changes nothing keeps the original timings and behaves exactly as before.
-- =============================================

BEGIN;

-- ---------------------------------------------
-- 1. The college week: timings, breaks and rules (shape: supabase/functions/_shared/week.ts)
-- ---------------------------------------------
CREATE TABLE IF NOT EXISTS college_settings (
  college_id UUID PRIMARY KEY REFERENCES timetable_administrators(id) ON DELETE CASCADE,
  week JSONB NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

-- Days 0-6 and periods 1-12 instead of 0-5 and 1-8
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT c.conname, t.relname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public' AND c.contype = 'c'
      AND t.relname IN ('timetable_base', 'timetable_optimized', 'faculty_availability', 'faculty_leaves', 'cover_assignments')
      AND pg_get_constraintdef(c.oid) ~ '(day_of_week|start_period|end_period)'
      AND pg_get_constraintdef(c.oid) ~ '<= (5|6|8)\)'
  LOOP
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', r.relname, r.conname);
  END LOOP;
  FOR r IN SELECT unnest(ARRAY['timetable_base', 'timetable_optimized', 'faculty_availability']) AS relname LOOP
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT IF EXISTS %I', r.relname, 'chk_' || r.relname || '_grid');
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (day_of_week BETWEEN 0 AND 6 AND start_period BETWEEN 1 AND 12 AND end_period BETWEEN start_period AND 12)', r.relname, 'chk_' || r.relname || '_grid');
  END LOOP;
  ALTER TABLE faculty_leaves DROP CONSTRAINT IF EXISTS chk_faculty_leaves_grid;
  ALTER TABLE faculty_leaves ADD CONSTRAINT chk_faculty_leaves_grid CHECK (start_period IS NULL OR (start_period BETWEEN 1 AND 12 AND end_period BETWEEN start_period AND 12));
  ALTER TABLE cover_assignments DROP CONSTRAINT IF EXISTS chk_cover_assignments_grid;
  ALTER TABLE cover_assignments ADD CONSTRAINT chk_cover_assignments_grid CHECK (start_period BETWEEN 1 AND 12 AND end_period BETWEEN start_period AND 12);
END $$;

-- Labs that meet more than once a week: periods of one session (NULL = all weekly periods in one go)
ALTER TABLE subjects ADD COLUMN IF NOT EXISTS block_length INTEGER CHECK (block_length BETWEEN 1 AND 12);

-- A teacher's own daily limit, and times they would rather not teach: ["day-period", ...]
ALTER TABLE faculty ADD COLUMN IF NOT EXISTS max_per_day INTEGER CHECK (max_per_day BETWEEN 1 AND 12);
ALTER TABLE faculty ADD COLUMN IF NOT EXISTS avoid_slots JSONB NOT NULL DEFAULT '[]'::jsonb;
GRANT SELECT (max_per_day, avoid_slots) ON faculty TO anon, authenticated;

-- ---------------------------------------------
-- 2. Linked classes: lab batches and combined classes
-- ---------------------------------------------
CREATE TABLE IF NOT EXISTS class_groups (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  college_id UUID NOT NULL REFERENCES timetable_administrators(id) ON DELETE CASCADE,
  department_id UUID NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
  kind VARCHAR(20) NOT NULL CHECK (kind IN ('batches', 'combined')),
  name VARCHAR(80) NOT NULL,
  section_ids UUID[] NOT NULL,
  sessions INTEGER NOT NULL DEFAULT 1 CHECK (sessions BETWEEN 1 AND 12),
  length INTEGER NOT NULL DEFAULT 1 CHECK (length BETWEEN 1 AND 12),
  batches INTEGER NOT NULL DEFAULT 0 CHECK (batches BETWEEN 0 AND 6),
  -- [{ subjectId, facultyId, roomType }]
  options JSONB NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_class_groups_department ON class_groups(department_id);

-- Rows of one linked session share link_id ("group:session") and never clash with each other
ALTER TABLE timetable_base ADD COLUMN IF NOT EXISTS link_id VARCHAR(60);
ALTER TABLE timetable_base ADD COLUMN IF NOT EXISTS batch VARCHAR(20);
ALTER TABLE timetable_optimized ADD COLUMN IF NOT EXISTS link_id VARCHAR(60);
ALTER TABLE timetable_optimized ADD COLUMN IF NOT EXISTS batch VARCHAR(20);

CREATE OR REPLACE VIEW committed_timetable AS
SELECT o.id, o.job_id, o.section_id, o.subject_id, o.faculty_id, o.classroom_id, o.day_of_week, o.start_period, o.end_period,
  j.college_id, j.department_id, o.link_id, o.batch
FROM timetable_optimized o
JOIN timetable_jobs j ON j.id = o.job_id
WHERE j.is_published = true;
ALTER VIEW committed_timetable SET (security_invoker = on);

-- As in 025, and the kept copy also remembers links and batches
CREATE OR REPLACE FUNCTION publish_timetable_job(p_job_id UUID)
RETURNS JSON AS $$
DECLARE
  v_job RECORD;
  v_conflicts INTEGER;
  v_sample TEXT;
BEGIN
  SELECT * INTO v_job FROM timetable_jobs WHERE id = p_job_id;

  IF NOT FOUND THEN
    RETURN json_build_object('success', false, 'message', 'Timetable job not found');
  END IF;

  IF v_job.status <> 'completed' THEN
    RETURN json_build_object('success', false, 'message', 'Only optimized (completed) timetables can be published');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM timetable_optimized WHERE job_id = p_job_id) THEN
    RETURN json_build_object('success', false, 'message', 'This timetable has no slots to publish');
  END IF;

  -- One publish per college at a time: two departments publishing simultaneously must not
  -- both pass the clash check against the same committed state
  PERFORM pg_advisory_xact_lock(hashtext('publish:' || v_job.college_id::text));

  SELECT COUNT(*), MIN(f.code || ' / ' || r.name || ' on day ' || (n.day_of_week + 1) || ' P' || n.start_period)
  INTO v_conflicts, v_sample
  FROM timetable_optimized n
  JOIN committed_timetable c
    ON c.college_id = v_job.college_id
   AND NOT (c.section_id = ANY(v_job.section_ids))
   AND c.day_of_week = n.day_of_week
   AND c.start_period <= n.end_period
   AND n.start_period <= c.end_period
   AND (c.faculty_id = n.faculty_id OR c.classroom_id = n.classroom_id)
  JOIN faculty f ON f.id = n.faculty_id
  JOIN classrooms r ON r.id = n.classroom_id
  WHERE n.job_id = p_job_id;

  IF v_conflicts > 0 THEN
    RETURN json_build_object(
      'success', false,
      'message', format('%s slot(s) now clash with timetables another department published after this one was generated (e.g. %s). Regenerate to pick up the latest faculty/room occupancy.', v_conflicts, v_sample)
    );
  END IF;

  -- Keep a full copy of every published timetable this one replaces
  UPDATE timetable_jobs j
  SET archived_slots = (
    SELECT jsonb_agg(jsonb_build_array(o.section_id, o.subject_id, o.faculty_id, o.classroom_id, o.day_of_week, o.start_period, o.end_period, o.link_id, o.batch))
    FROM timetable_optimized o
    WHERE o.job_id = j.id
  )
  WHERE j.is_published = true
    AND j.id <> p_job_id
    AND j.college_id = v_job.college_id
    AND j.archived_slots IS NULL
    AND EXISTS (SELECT 1 FROM timetable_optimized o WHERE o.job_id = j.id AND o.section_id = ANY(v_job.section_ids));

  -- The selected sections leave whichever job previously committed them
  DELETE FROM timetable_optimized o
  USING timetable_jobs j
  WHERE o.job_id = j.id
    AND j.is_published = true
    AND j.id <> p_job_id
    AND j.college_id = v_job.college_id
    AND o.section_id = ANY(v_job.section_ids);

  UPDATE timetable_jobs j
  SET is_published = false
  WHERE j.is_published = true
    AND j.id <> p_job_id
    AND j.college_id = v_job.college_id
    AND NOT EXISTS (SELECT 1 FROM timetable_optimized o WHERE o.job_id = j.id);

  UPDATE timetable_jobs
  SET is_published = true, published_at = NOW(), updated_at = NOW()
  WHERE id = p_job_id;

  RETURN json_build_object('success', true, 'message', 'Timetable published. Faculty availability for other departments is updated.');
END;
$$ LANGUAGE plpgsql;
REVOKE ALL ON FUNCTION publish_timetable_job(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION publish_timetable_job(UUID) TO service_role;

-- Two batches of one class can each need cover at the same time
ALTER TABLE cover_assignments DROP CONSTRAINT IF EXISTS cover_assignments_cover_date_section_id_start_period_key;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_cover_one_per_class') THEN
    ALTER TABLE cover_assignments ADD CONSTRAINT uq_cover_one_per_class UNIQUE (cover_date, section_id, start_period, absent_faculty_id);
  END IF;
END $$;

-- ---------------------------------------------
-- 3. Holidays, exam days and events
-- ---------------------------------------------
CREATE TABLE IF NOT EXISTS college_days (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  college_id UUID NOT NULL REFERENCES timetable_administrators(id) ON DELETE CASCADE,
  kind VARCHAR(20) NOT NULL CHECK (kind IN ('holiday', 'exams', 'event')),
  name VARCHAR(100) NOT NULL,
  from_date DATE NOT NULL,
  to_date DATE NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  CHECK (to_date >= from_date)
);
CREATE INDEX IF NOT EXISTS idx_college_days_dates ON college_days(college_id, from_date, to_date);

-- ---------------------------------------------
-- 4. Exam timetables (shape: lib/exams.ts)
-- ---------------------------------------------
CREATE TABLE IF NOT EXISTS exam_timetables (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  college_id UUID NOT NULL REFERENCES timetable_administrators(id) ON DELETE CASCADE,
  department_id UUID NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
  name VARCHAR(100) NOT NULL,
  setup JSONB NOT NULL,
  plan JSONB NOT NULL,
  is_published BOOLEAN NOT NULL DEFAULT false,
  created_by UUID,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_exam_timetables_department ON exam_timetables(department_id);

-- ---------------------------------------------
-- 5. Assistant: questions per account and day, so nobody can run up the bill
-- ---------------------------------------------
CREATE TABLE IF NOT EXISTS assistant_usage (
  user_id UUID NOT NULL,
  used_on DATE NOT NULL DEFAULT CURRENT_DATE,
  questions INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, used_on)
);
CREATE OR REPLACE FUNCTION count_assistant_question(p_user UUID)
RETURNS INTEGER LANGUAGE sql SET search_path = public, pg_temp AS $$
  INSERT INTO assistant_usage (user_id, questions) VALUES (p_user, 1)
  ON CONFLICT (user_id, used_on) DO UPDATE SET questions = assistant_usage.questions + 1
  RETURNING questions;
$$;
REVOKE ALL ON FUNCTION count_assistant_question(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION count_assistant_question(UUID) TO service_role;

-- ---------------------------------------------
-- 6. Access, in the pattern of 026. Timings and holidays are readable inside the college;
--    everything else here is reached only through the app server, which checks the session.
-- ---------------------------------------------
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['college_settings', 'class_groups', 'college_days', 'exam_timetables', 'assistant_usage'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON %I TO service_role', t);
  END LOOP;
END $$;
GRANT SELECT ON college_settings, college_days TO anon, authenticated;
DROP POLICY IF EXISTS read_college ON college_settings;
CREATE POLICY read_college ON college_settings FOR SELECT USING (college_id = (SELECT app_college()));
DROP POLICY IF EXISTS read_college ON college_days;
CREATE POLICY read_college ON college_days FOR SELECT USING (college_id = (SELECT app_college()));

COMMIT;

NOTIFY pgrst, 'reload schema';
