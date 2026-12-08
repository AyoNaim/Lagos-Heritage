import { db } from '../db/supabase.ts';
import type { AuthenticatedUser } from './security.ts';

export function hasPermission(user: AuthenticatedUser | undefined, ...codes: string[]): boolean {
  if (!user) return false;
  if (user.roles.includes('SUPER_ADMIN')) {
    return true;
  }
  return codes.some((code) => user.permissions.includes(code));
}

export function hasFinancialPrivilege(user: AuthenticatedUser | undefined): boolean {
  if (!user) return false;
  return (
    user.roles.includes('SUPER_ADMIN') ||
    user.roles.includes('FINANCE_OFFICER') ||
    user.permissions.includes('payment.read') ||
    user.permissions.includes('payment.reconcile')
  );
}

export function hasAcademicOversightPrivilege(user: AuthenticatedUser | undefined): boolean {
  if (!user) return false;
  return (
    user.roles.includes('SUPER_ADMIN') ||
    user.roles.includes('SCHOOL_ADMIN') ||
    user.roles.includes('ACADEMIC_ADMIN')
  );
}

export async function canAccessStudent(
  user: AuthenticatedUser,
  studentId: number,
  options?: {
    requireFinancial?: boolean;
    requireResultAccess?: boolean;
    academicPeriodId?: number;
  }
): Promise<boolean> {
  const requireFinancial = options?.requireFinancial ?? false;
  const requireResultAccess = options?.requireResultAccess ?? false;

  // 1. Staff privilege check strictly segmented by concern
  if (requireFinancial) {
    if (hasFinancialPrivilege(user)) {
      return true;
    }
  } else {
    if (
      user.roles.includes('SUPER_ADMIN') ||
      user.roles.includes('SCHOOL_ADMIN') ||
      user.roles.includes('ACADEMIC_ADMIN') ||
      user.permissions.includes('result.moderate_all') ||
      user.permissions.includes('admission.enrol')
    ) {
      return true;
    }

    // Finance Officer may look up basic student identity strictly during payment reconciliation
    if (user.roles.includes('FINANCE_OFFICER') && !requireResultAccess) {
      return true;
    }
  }

  // 2. Student self-access
  const studentRow = await db.queryOne<{ user_id: number | null }>(
    'SELECT user_id FROM students WHERE id = $1',
    [studentId]
  );
  if (!studentRow) return false;
  if (Number(studentRow.user_id) === user.id) return true;

  // 3. Verified Guardian family link
  if (user.roles.includes('GUARDIAN')) {
    const guardianLink = await db.queryOne<{
      id: number;
      is_financial_contact: boolean;
      is_academic_contact: boolean;
      can_view_results: boolean;
    }>(
      `SELECT sg.id, sg.is_financial_contact, sg.is_academic_contact, sg.can_view_results
       FROM student_guardians sg
       JOIN guardians g ON g.id = sg.guardian_id
       WHERE sg.student_id = $1 AND g.user_id = $2 AND sg.verified_by_school = TRUE`,
      [studentId, user.id]
    );
    if (guardianLink) {
      if (requireFinancial) {
        return Boolean(guardianLink.is_financial_contact);
      }
      if (requireResultAccess) {
        return Boolean(guardianLink.can_view_results);
      }
      return true;
    }
  }

  // 4. Scoped Teacher access (ONLY non-financial academic records for enrolled students in assigned class/form arm)
  if (!requireFinancial && user.roles.includes('TEACHER')) {
    const periodFilter = options?.academicPeriodId
      ? 'se.academic_period_id = $3'
      : 'ap.is_active = TRUE';
    const params: unknown[] = options?.academicPeriodId
      ? [studentId, user.id, options.academicPeriodId]
      : [studentId, user.id];

    const taughtOrForm = await db.queryOne<{ id: number }>(
      `SELECT se.id
       FROM student_enrollments se
       JOIN academic_periods ap ON ap.id = se.academic_period_id
       JOIN class_arms ca ON ca.id = se.class_arm_id
       LEFT JOIN teacher_assignments ta
         ON ta.class_arm_id = se.class_arm_id
        AND ta.academic_period_id = se.academic_period_id
        AND ta.teacher_user_id = $2
       WHERE se.student_id = $1
         AND ${periodFilter}
         AND (ta.id IS NOT NULL OR ca.class_teacher_user_id = $2)
       LIMIT 1`,
      params
    );
    if (taughtOrForm) return true;
  }

  return false;
}

export async function canTeacherManageClassArm(
  user: AuthenticatedUser,
  classArmId: number,
  academicPeriodId: number,
  subjectId?: number
): Promise<boolean> {
  if (user.roles.includes('SUPER_ADMIN') || hasPermission(user, 'result.moderate_all')) {
    return true;
  }

  if (subjectId) {
    const assignment = await db.queryOne<{ id: number }>(
      `SELECT id FROM teacher_assignments
       WHERE teacher_user_id = $1 AND class_arm_id = $2 AND academic_period_id = $3 AND subject_id = $4
       LIMIT 1`,
      [user.id, classArmId, academicPeriodId, subjectId]
    );
    return Boolean(assignment);
  }

  const formOrSubject = await db.queryOne<{ ok: number }>(
    `SELECT 1 AS ok
     FROM class_arms ca
     LEFT JOIN teacher_assignments ta
       ON ta.class_arm_id = ca.id
      AND ta.academic_period_id = $3
      AND ta.teacher_user_id = $1
     WHERE ca.id = $2
       AND (ca.class_teacher_user_id = $1 OR ta.id IS NOT NULL)
     LIMIT 1`,
    [user.id, classArmId, academicPeriodId]
  );
  return Boolean(formOrSubject);
}

export async function canDownloadTimetable(
  user: AuthenticatedUser,
  scope: 'TEACHER' | 'CLASS_ARM',
  targetId: number,
  academicPeriodId?: number
): Promise<boolean> {
  if (
    hasAcademicOversightPrivilege(user) ||
    hasPermission(user, 'timetable.manage')
  ) {
    return true;
  }

  if (scope === 'TEACHER') {
    return user.id === targetId && user.roles.includes('TEACHER');
  }

  // scope === 'CLASS_ARM'
  if (user.roles.includes('TEACHER')) {
    const periodClause = academicPeriodId ? 'academic_period_id = $3' : 'TRUE';
    const armLink = await db.queryOne<{ ok: number }>(
      `SELECT 1 AS ok
       FROM class_arms ca
       LEFT JOIN teacher_assignments ta ON ta.class_arm_id = ca.id AND ta.teacher_user_id = $1 AND ${periodClause}
       WHERE ca.id = $2 AND (ca.class_teacher_user_id = $1 OR ta.id IS NOT NULL)
       LIMIT 1`,
      academicPeriodId ? [user.id, targetId, academicPeriodId] : [user.id, targetId]
    );
    if (armLink) return true;
  }

  if (user.roles.includes('STUDENT')) {
    const studentArm = await db.queryOne<{ ok: number }>(
      `SELECT 1 AS ok
       FROM student_enrollments se
       JOIN students s ON s.id = se.student_id
       JOIN academic_periods ap ON ap.id = se.academic_period_id
       WHERE s.user_id = $1 AND se.class_arm_id = $2 AND ${academicPeriodId ? 'se.academic_period_id = $3' : 'ap.is_active = TRUE'}
       LIMIT 1`,
      academicPeriodId ? [user.id, targetId, academicPeriodId] : [user.id, targetId]
    );
    if (studentArm) return true;
  }

  if (user.roles.includes('GUARDIAN')) {
    const guardianArm = await db.queryOne<{ ok: number }>(
      `SELECT 1 AS ok
       FROM student_enrollments se
       JOIN student_guardians sg ON sg.student_id = se.student_id
       JOIN guardians g ON g.id = sg.guardian_id
       JOIN academic_periods ap ON ap.id = se.academic_period_id
       WHERE g.user_id = $1 AND sg.verified_by_school = TRUE AND se.class_arm_id = $2
         AND ${academicPeriodId ? 'se.academic_period_id = $3' : 'ap.is_active = TRUE'}
       LIMIT 1`,
      academicPeriodId ? [user.id, targetId, academicPeriodId] : [user.id, targetId]
    );
    if (guardianArm) return true;
  }

  return false;
}

export async function canAccessApplication(
  user: AuthenticatedUser,
  applicationId: number,
  options?: { requireFinancial?: boolean }
): Promise<boolean> {
  const requireFinancial = options?.requireFinancial ?? false;

  if (requireFinancial) {
    if (hasFinancialPrivilege(user)) return true;
  } else {
    if (
      user.roles.includes('SUPER_ADMIN') ||
      hasPermission(user, 'admission.review', 'admission.approve', 'admission.enrol')
    ) {
      return true;
    }
  }

  const appRow = await db.queryOne<{ applicant_user_id: number }>(
    'SELECT applicant_user_id FROM admission_applications WHERE id = $1',
    [applicationId]
  );
  return Boolean(appRow && Number(appRow.applicant_user_id) === user.id);
}
