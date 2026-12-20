-- =============================================
-- 025: EDITOR VERSIONS, LEAVE AND COVER, SHARED LINKS
-- =============================================
-- Run AFTER 021_college_department_hierarchy.sql (safe to re-run). Adds tables and one
-- column; it does not change or delete existing data.
--
-- Until it is run the app still generates, edits, imports and exports timetables. The cover
-- desk, leave requests, shared links and restoring replaced versions need it.

BEGIN;

-- ---------------------------------------------
-- 1. Replaced versions stay recoverable
--    Publishing removes the replaced sections from the previous published timetable.
--    A copy is now kept on that job: [[section, subject, faculty, room, day, start, end], ...]
-- ---------------------------------------------
ALTER TABLE timetable_jobs ADD COLUMN IF NOT EXISTS archived_slots JSONB;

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

  SELECT COUNT(*), MIN(f.code || ' / ' || r.name || ' on day ' || n.day_of_week || ' P' || n.start_period)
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

  -- Keep a full copy of every published timetable this one replaces (new in 025)
  UPDATE timetable_jobs j
  SET archived_slots = (
    SELECT jsonb_agg(jsonb_build_array(o.section_id, o.subject_id, o.faculty_id, o.classroom_id, o.day_of_week, o.start_period, o.end_period))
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

-- ---------------------------------------------
-- 2. Leave: requested by a teacher, or recorded by a department administrator
--    start_period / end_period NULL = the whole day
-- ---------------------------------------------
CREATE TABLE IF NOT EXISTS faculty_leaves (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  college_id UUID NOT NULL REFERENCES timetable_administrators(id) ON DELETE CASCADE,
  faculty_id UUID NOT NULL REFERENCES faculty(id) ON DELETE CASCADE,
  from_date DATE NOT NULL,
  to_date DATE NOT NULL,
  start_period INTEGER CHECK (start_period BETWEEN 1 AND 8),
  end_period INTEGER CHECK (end_period BETWEEN 1 AND 8),
  reason VARCHAR(300),
  status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  decided_by UUID,
  decided_at TIMESTAMP WITH TIME ZONE,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  CHECK (to_date >= from_date),
  CHECK ((start_period IS NULL) = (end_period IS NULL)),
  CHECK (start_period IS NULL OR end_period >= start_period)
);
CREATE INDEX IF NOT EXISTS idx_faculty_leaves_college_dates ON faculty_leaves(college_id, from_date, to_date);
CREATE INDEX IF NOT EXISTS idx_faculty_leaves_faculty ON faculty_leaves(faculty_id);

-- ---------------------------------------------
-- 3. Cover: who takes one class on one date. The weekly timetable does not change.
-- ---------------------------------------------
CREATE TABLE IF NOT EXISTS cover_assignments (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  college_id UUID NOT NULL REFERENCES timetable_administrators(id) ON DELETE CASCADE,
  department_id UUID NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
  cover_date DATE NOT NULL,
  section_id UUID NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
  subject_id UUID NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  classroom_id UUID REFERENCES classrooms(id) ON DELETE SET NULL,
  start_period INTEGER NOT NULL CHECK (start_period BETWEEN 1 AND 8),
  end_period INTEGER NOT NULL CHECK (end_period BETWEEN 1 AND 8),
  absent_faculty_id UUID NOT NULL REFERENCES faculty(id) ON DELETE CASCADE,
  cover_faculty_id UUID NOT NULL REFERENCES faculty(id) ON DELETE CASCADE,
  notified_at TIMESTAMP WITH TIME ZONE,
  created_by UUID,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  UNIQUE (cover_date, section_id, start_period),
  -- Two departments assigning the same teacher at the same moment: only one succeeds
  UNIQUE (cover_date, cover_faculty_id, start_period)
);
CREATE INDEX IF NOT EXISTS idx_cover_college_date ON cover_assignments(college_id, cover_date);
CREATE INDEX IF NOT EXISTS idx_cover_faculty ON cover_assignments(cover_faculty_id, cover_date);

-- ---------------------------------------------
-- 4. Read-only link to a department's published timetable (students, notice boards, calendars)
-- ---------------------------------------------
CREATE TABLE IF NOT EXISTS timetable_shares (
  department_id UUID PRIMARY KEY REFERENCES departments(id) ON DELETE CASCADE,
  college_id UUID NOT NULL REFERENCES timetable_administrators(id) ON DELETE CASCADE,
  token VARCHAR(64) NOT NULL UNIQUE,
  created_by UUID,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

-- Row level security with no policy: the browser's anonymous key cannot read or write these
-- tables. Only the app server can, after checking the session (SUPABASE_SERVICE_ROLE_KEY).
ALTER TABLE faculty_leaves ENABLE ROW LEVEL SECURITY;
ALTER TABLE cover_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE timetable_shares ENABLE ROW LEVEL SECURITY;

COMMIT;

-- Make the new tables visible to the API straight away
NOTIFY pgrst, 'reload schema';
