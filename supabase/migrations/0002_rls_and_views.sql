-- Migration 0002: Authoritative Views & Supabase Row Level Security (RLS) Policies

-- 1. Single-Source-of-Truth Views (No manually entered/stale student population counters)
CREATE OR REPLACE VIEW v_class_populations AS
SELECT
  c.id AS class_id,
  c.code AS class_code,
  c.name AS class_name,
  c.section,
  c.level_order,
  ca.id AS class_arm_id,
  ca.arm_name,
  ca.capacity,
  ca.class_teacher_user_id,
  u.full_name AS class_teacher_name,
  COUNT(DISTINCT CASE WHEN s.academic_status = 'ACTIVE' AND se.status = 'ENROLLED' AND ap.is_active = TRUE THEN s.id END)::INTEGER AS active_population
FROM classes c
JOIN class_arms ca ON ca.class_id = c.id
LEFT JOIN users u ON u.id = ca.class_teacher_user_id
LEFT JOIN academic_periods ap ON ap.is_active = TRUE
LEFT JOIN student_enrollments se ON se.class_arm_id = ca.id AND se.academic_period_id = ap.id
LEFT JOIN students s ON s.id = se.student_id
GROUP BY c.id, c.code, c.name, c.section, c.level_order, ca.id, ca.arm_name, ca.capacity, ca.class_teacher_user_id, u.full_name
ORDER BY c.level_order ASC, ca.arm_name ASC;

CREATE OR REPLACE VIEW v_institutional_metrics AS
SELECT
  (SELECT COUNT(*)::INTEGER FROM students WHERE academic_status = 'ACTIVE') AS active_students,
  (SELECT COUNT(*)::INTEGER FROM staff_profiles WHERE employment_status = 'ACTIVE') AS active_staff,
  (SELECT COUNT(*)::INTEGER FROM classes) AS total_classes,
  (SELECT COUNT(*)::INTEGER FROM class_arms) AS total_arms,
  (SELECT COUNT(*)::INTEGER FROM admission_applications WHERE status IN ('SUBMITTED', 'UNDER_REVIEW', 'INFORMATION_REQUIRED')) AS pending_admissions,
  (SELECT COALESCE(SUM(amount_due - discount_amount), 0)::NUMERIC(12,2) FROM student_fee_obligations) AS total_billed,
  (SELECT COALESCE(SUM(amount_paid), 0)::NUMERIC(12,2) FROM student_fee_obligations) AS total_collected;

-- 2. Helper Functions for RLS Authorization Checks
CREATE OR REPLACE FUNCTION public.current_app_user_id()
RETURNS BIGINT
LANGUAGE sql
STABLE
SECURITY DEFINER
AS $$
  SELECT id FROM public.users WHERE auth_uid = auth.uid() LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.has_app_role(role_code TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles ur
    JOIN public.roles r ON r.id = ur.role_id
    WHERE ur.user_id = public.current_app_user_id()
      AND r.code = role_code
  );
$$;

-- 3. Enable Row Level Security on All Tables
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE students ENABLE ROW LEVEL SECURITY;
ALTER TABLE student_enrollments ENABLE ROW LEVEL SECURITY;
ALTER TABLE guardians ENABLE ROW LEVEL SECURITY;
ALTER TABLE student_guardians ENABLE ROW LEVEL SECURITY;
ALTER TABLE results ENABLE ROW LEVEL SECURITY;
ALTER TABLE result_subjects ENABLE ROW LEVEL SECURITY;
ALTER TABLE assessment_scores ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE student_fee_obligations ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE admission_applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE admission_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE message_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE announcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE events ENABLE ROW LEVEL SECURITY;
ALTER TABLE gallery_albums ENABLE ROW LEVEL SECURITY;
ALTER TABLE gallery_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE school_settings ENABLE ROW LEVEL SECURITY;

-- 4. Public Website Read-Only Policies (Anonymous visitors can ONLY read published public content)
DROP POLICY IF EXISTS public_read_settings ON school_settings;
CREATE POLICY public_read_settings ON school_settings FOR SELECT USING (TRUE);

DROP POLICY IF EXISTS public_read_announcements ON announcements;
CREATE POLICY public_read_announcements ON announcements FOR SELECT USING (status = 'PUBLISHED' AND audience IN ('ALL', 'PUBLIC'));

DROP POLICY IF EXISTS public_read_events ON events;
CREATE POLICY public_read_events ON events FOR SELECT USING (status = 'PUBLISHED');

DROP POLICY IF EXISTS public_read_gallery_albums ON gallery_albums;
CREATE POLICY public_read_gallery_albums ON gallery_albums FOR SELECT USING (status = 'PUBLISHED');

DROP POLICY IF EXISTS public_read_gallery_photos ON gallery_photos;
CREATE POLICY public_read_gallery_photos ON gallery_photos FOR SELECT USING (
  EXISTS (SELECT 1 FROM gallery_albums ga WHERE ga.id = gallery_photos.album_id AND ga.status = 'PUBLISHED')
);

DROP POLICY IF EXISTS public_read_public_docs ON public_documents;
CREATE POLICY public_read_public_docs ON public_documents FOR SELECT USING (status = 'PUBLISHED');

DROP POLICY IF EXISTS public_read_leadership ON staff_profiles;
CREATE POLICY public_read_leadership ON staff_profiles FOR SELECT USING (
  is_public_leadership = TRUE
  OR public.has_app_role('SUPER_ADMIN')
  OR public.has_app_role('SCHOOL_ADMIN')
  OR public.has_app_role('ACADEMIC_ADMIN')
  OR user_id = public.current_app_user_id()
);

-- 5. Student & Guardian Strict Family-Link Isolation Policies
DROP POLICY IF EXISTS student_self_or_guardian_or_staff ON students;
CREATE POLICY student_self_or_guardian_or_staff ON students FOR SELECT USING (
  user_id = public.current_app_user_id()
  OR EXISTS (
    SELECT 1 FROM student_guardians sg
    JOIN guardians g ON g.id = sg.guardian_id
    WHERE sg.student_id = students.id AND g.user_id = public.current_app_user_id() AND sg.verified_by_school = TRUE
  )
  OR public.has_app_role('SUPER_ADMIN')
  OR public.has_app_role('SCHOOL_ADMIN')
  OR public.has_app_role('ACADEMIC_ADMIN')
  OR public.has_app_role('ADMISSIONS_OFFICER')
  OR public.has_app_role('FINANCE_OFFICER')
  OR EXISTS (
    SELECT 1 FROM student_enrollments se
    JOIN teacher_assignments ta ON ta.class_arm_id = se.class_arm_id AND ta.academic_period_id = se.academic_period_id
    WHERE se.student_id = students.id AND ta.teacher_user_id = public.current_app_user_id()
  )
);

DROP POLICY IF EXISTS results_access_policy ON results;
CREATE POLICY results_access_policy ON results FOR SELECT USING (
  (
    status IN ('PUBLISHED', 'LOCKED')
    AND (
      EXISTS (SELECT 1 FROM students s WHERE s.id = results.student_id AND s.user_id = public.current_app_user_id())
      OR EXISTS (
        SELECT 1 FROM student_guardians sg
        JOIN guardians g ON g.id = sg.guardian_id
        WHERE sg.student_id = results.student_id AND g.user_id = public.current_app_user_id()
          AND sg.verified_by_school = TRUE AND sg.can_view_results = TRUE
      )
    )
  )
  OR public.has_app_role('SUPER_ADMIN')
  OR public.has_app_role('SCHOOL_ADMIN')
  OR public.has_app_role('ACADEMIC_ADMIN')
  OR EXISTS (
    SELECT 1 FROM teacher_assignments ta
    WHERE ta.class_arm_id = results.class_arm_id AND ta.academic_period_id = results.academic_period_id
      AND ta.teacher_user_id = public.current_app_user_id()
  )
);

DROP POLICY IF EXISTS finance_obligations_policy ON student_fee_obligations;
CREATE POLICY finance_obligations_policy ON student_fee_obligations FOR SELECT USING (
  EXISTS (SELECT 1 FROM students s WHERE s.id = student_fee_obligations.student_id AND s.user_id = public.current_app_user_id())
  OR EXISTS (
    SELECT 1 FROM student_guardians sg
    JOIN guardians g ON g.id = sg.guardian_id
    WHERE sg.student_id = student_fee_obligations.student_id AND g.user_id = public.current_app_user_id()
      AND sg.verified_by_school = TRUE AND sg.is_financial_contact = TRUE
  )
  OR public.has_app_role('SUPER_ADMIN')
  OR public.has_app_role('FINANCE_OFFICER')
  OR public.has_app_role('SCHOOL_ADMIN')
);

DROP POLICY IF EXISTS applications_isolation_policy ON admission_applications;
CREATE POLICY applications_isolation_policy ON admission_applications FOR SELECT USING (
  applicant_user_id = public.current_app_user_id()
  OR public.has_app_role('SUPER_ADMIN')
  OR public.has_app_role('SCHOOL_ADMIN')
  OR public.has_app_role('ADMISSIONS_OFFICER')
);

DROP POLICY IF EXISTS audit_logs_admin_only ON audit_logs;
CREATE POLICY audit_logs_admin_only ON audit_logs FOR SELECT USING (
  public.has_app_role('SUPER_ADMIN')
  OR public.has_app_role('SCHOOL_ADMIN')
  OR public.has_app_role('FINANCE_OFFICER')
);
