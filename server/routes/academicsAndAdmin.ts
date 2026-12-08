import { Router } from 'express';
import { z } from 'zod';
import {
  bulkResultScoreEntrySchema,
  createStaffUserSchema,
  formatZodFieldErrors,
  permissionOverrideSchema,
  positiveIntId,
  timetableSlotSchema,
  updateUserRolesSchema,
  updateUserStatusSchema,
} from '../../shared/contracts.ts';
import { ROLE_CODES } from '../../shared/permissions.ts';
import { db, runInTransaction, type DbSession } from '../db/supabase.ts';
import {
  canTeacherManageClassArm,
  hasAcademicOversightPrivilege,
  hasFinancialPrivilege,
  hasPermission,
} from '../lib/authorization.ts';
import { parsePositiveIntId, sendErrorResponse } from '../lib/errors.ts';
import {
  authenticateMiddleware,
  type AuthenticatedRequest,
  hashPassword,
  requirePermission,
  revokeAllUserSessions,
  writeAuditLog,
} from '../lib/security.ts';
import { invoiceService } from '../services/payments/invoice-service.ts';
import { centralPaymentService } from '../services/payments/payment-service.ts';

export const staffAdminRouter = Router();

async function resolveGrade(session: Pick<DbSession, 'queryOne'>, total: number): Promise<string> {
  const row = await session.queryOne<{ grade: string }>(
    'SELECT grade FROM grading_scales WHERE $1 >= min_score AND $1 <= max_score ORDER BY min_score DESC LIMIT 1',
    [total]
  );
  return row?.grade || 'F9';
}

// =========================
// TEACHER WORKSPACE ROUTES
// =========================
staffAdminRouter.get(
  '/teacher/workspace',
  authenticateMiddleware,
  requirePermission('result.enter', 'attendance.manage'),
  async (req: AuthenticatedRequest, res) => {
    const teacherId = req.user!.id;
    const isAdminOverride =
      req.user!.roles.includes('SUPER_ADMIN') ||
      req.user!.roles.includes('ACADEMIC_ADMIN') ||
      req.user!.permissions.includes('result.moderate_all');

    try {
      const activePeriod = await db.queryOne<{ id: number; name: string; session_name: string }>(
        `SELECT ap.*, ac.name as session_name FROM academic_periods ap
         JOIN academic_sessions ac ON ac.id = ap.session_id WHERE ap.is_active = TRUE LIMIT 1`
      );

      if (!activePeriod) {
        res.json({
          activePeriod: null,
          teacherAssignments: [],
          formClassArms: [],
          students: [],
          scores: [],
          timetable: [],
          homework: [],
          threads: [],
          attendanceRecords: [],
        });
        return;
      }

      const periodId = Number(activePeriod.id);

      const [
        teacherAssignments,
        formClassArms,
        components,
        students,
        existingScores,
        timetable,
        homework,
        threadsRaw,
        attendanceToday,
      ] = await Promise.all([
        isAdminOverride
          ? db.query<Record<string, unknown>>(
              `SELECT ta.*, c.name as class_name, ca.arm_name, sub.name as subject_name, sub.code as subject_code
               FROM teacher_assignments ta
               JOIN class_arms ca ON ca.id = ta.class_arm_id
               JOIN classes c ON c.id = ca.class_id
               JOIN subjects sub ON sub.id = ta.subject_id
               WHERE ta.academic_period_id = $1
               ORDER BY c.level_order ASC, ca.arm_name ASC, sub.name ASC`,
              [periodId]
            )
          : db.query<Record<string, unknown>>(
              `SELECT ta.*, c.name as class_name, ca.arm_name, sub.name as subject_name, sub.code as subject_code
               FROM teacher_assignments ta
               JOIN class_arms ca ON ca.id = ta.class_arm_id
               JOIN classes c ON c.id = ca.class_id
               JOIN subjects sub ON sub.id = ta.subject_id
               WHERE ta.academic_period_id = $1 AND ta.teacher_user_id = $2
               ORDER BY c.level_order ASC, ca.arm_name ASC, sub.name ASC`,
              [periodId, teacherId]
            ),
        db.query<Record<string, unknown>>(
          `SELECT ca.id, ca.arm_name, c.name as class_name
           FROM class_arms ca
           JOIN classes c ON c.id = ca.class_id
           WHERE $1 = TRUE OR ca.class_teacher_user_id = $2
           ORDER BY c.level_order ASC, ca.arm_name ASC`,
          [isAdminOverride, teacherId]
        ),
        db.query('SELECT id, code, name, max_score::FLOAT8 as max_score, sort_order, is_exam FROM assessment_components WHERE is_active = TRUE ORDER BY sort_order ASC'),
        isAdminOverride
          ? db.query<Record<string, unknown>>(
              `SELECT s.id, s.admission_number, s.first_name, s.last_name, s.record_origin, se.class_arm_id,
                      c.name as class_name, ca.arm_name
               FROM student_enrollments se
               JOIN students s ON s.id = se.student_id
               JOIN class_arms ca ON ca.id = se.class_arm_id
               JOIN classes c ON c.id = ca.class_id
               WHERE se.academic_period_id = $1 AND se.status = 'ENROLLED' AND s.academic_status = 'ACTIVE'
               ORDER BY s.last_name ASC, s.first_name ASC`,
              [periodId]
            )
          : db.query<Record<string, unknown>>(
              `SELECT DISTINCT s.id, s.admission_number, s.first_name, s.last_name, s.record_origin, se.class_arm_id,
                      c.name as class_name, ca.arm_name
               FROM student_enrollments se
               JOIN students s ON s.id = se.student_id
               JOIN class_arms ca ON ca.id = se.class_arm_id
               JOIN classes c ON c.id = ca.class_id
               WHERE se.academic_period_id = $1
                 AND se.status = 'ENROLLED'
                 AND s.academic_status = 'ACTIVE'
                 AND (
                   ca.class_teacher_user_id = $2
                   OR EXISTS (
                     SELECT 1 FROM teacher_assignments ta
                     WHERE ta.class_arm_id = se.class_arm_id
                       AND ta.academic_period_id = se.academic_period_id
                       AND ta.teacher_user_id = $2
                   )
                 )
               ORDER BY s.last_name ASC, s.first_name ASC`,
              [periodId, teacherId]
            ),
        isAdminOverride
          ? db.query<Record<string, unknown>>(
              `SELECT r.student_id, r.class_arm_id, r.status as result_status,
                      rs.id as result_subject_id, rs.subject_id, rs.total_score::FLOAT8 as total_score,
                      rs.grade, rs.subject_remark, rs.status as subject_status
               FROM results r
               JOIN result_subjects rs ON rs.result_id = r.id
               WHERE r.academic_period_id = $1`,
              [periodId]
            )
          : db.query<Record<string, unknown>>(
              `SELECT r.student_id, r.class_arm_id, r.status as result_status,
                      rs.id as result_subject_id, rs.subject_id, rs.total_score::FLOAT8 as total_score,
                      rs.grade, rs.subject_remark, rs.status as subject_status
               FROM results r
               JOIN result_subjects rs ON rs.result_id = r.id
               JOIN teacher_assignments ta
                 ON ta.class_arm_id = r.class_arm_id
                AND ta.subject_id = rs.subject_id
                AND ta.academic_period_id = r.academic_period_id
                AND ta.teacher_user_id = $2
               WHERE r.academic_period_id = $1`,
              [periodId, teacherId]
            ),
        isAdminOverride
          ? db.query(
              `SELECT t.*, c.name as class_name, ca.arm_name, sub.name as subject_name, sub.code as subject_code
               FROM timetables t
               JOIN class_arms ca ON ca.id = t.class_arm_id
               JOIN classes c ON c.id = ca.class_id
               JOIN subjects sub ON sub.id = t.subject_id
               WHERE t.academic_period_id = $1
               ORDER BY CASE day_of_week WHEN 'Monday' THEN 1 WHEN 'Tuesday' THEN 2 WHEN 'Wednesday' THEN 3 WHEN 'Thursday' THEN 4 ELSE 5 END, t.period_number ASC`,
              [periodId]
            )
          : db.query(
              `SELECT t.*, c.name as class_name, ca.arm_name, sub.name as subject_name, sub.code as subject_code
               FROM timetables t
               JOIN class_arms ca ON ca.id = t.class_arm_id
               JOIN classes c ON c.id = ca.class_id
               JOIN subjects sub ON sub.id = t.subject_id
               WHERE t.academic_period_id = $1 AND t.teacher_user_id = $2
               ORDER BY CASE day_of_week WHEN 'Monday' THEN 1 WHEN 'Tuesday' THEN 2 WHEN 'Wednesday' THEN 3 WHEN 'Thursday' THEN 4 ELSE 5 END, t.period_number ASC`,
              [periodId, teacherId]
            ),
        isAdminOverride
          ? db.query<Record<string, unknown>>(
              `SELECT a.*, a.due_date::TEXT as due_date, c.name as class_name, ca.arm_name, sub.name as subject_name
               FROM assignments a
               JOIN class_arms ca ON ca.id = a.class_arm_id
               JOIN classes c ON c.id = ca.class_id
               JOIN subjects sub ON sub.id = a.subject_id
               WHERE a.academic_period_id = $1
               ORDER BY a.due_date DESC`,
              [periodId]
            )
          : db.query<Record<string, unknown>>(
              `SELECT a.*, a.due_date::TEXT as due_date, c.name as class_name, ca.arm_name, sub.name as subject_name
               FROM assignments a
               JOIN class_arms ca ON ca.id = a.class_arm_id
               JOIN classes c ON c.id = ca.class_id
               JOIN subjects sub ON sub.id = a.subject_id
               WHERE a.academic_period_id = $1 AND a.teacher_user_id = $2
               ORDER BY a.due_date DESC`,
              [periodId, teacherId]
            ),
        isAdminOverride
          ? db.query<Record<string, unknown>>(
              `SELECT mt.*, s.first_name, s.last_name, u.full_name as guardian_name
               FROM message_threads mt
               JOIN students s ON s.id = mt.student_id
               JOIN users u ON u.id = mt.guardian_user_id
               ORDER BY mt.updated_at DESC`
            )
          : db.query<Record<string, unknown>>(
              `SELECT mt.*, s.first_name, s.last_name, u.full_name as guardian_name
               FROM message_threads mt
               JOIN students s ON s.id = mt.student_id
               JOIN users u ON u.id = mt.guardian_user_id
               WHERE mt.staff_user_id = $1
               ORDER BY mt.updated_at DESC`,
              [teacherId]
            ),
        isAdminOverride
          ? db.query(
              'SELECT id, student_id, class_arm_id, attendance_date::TEXT as attendance_date, status, note FROM attendance_records WHERE academic_period_id = $1 ORDER BY attendance_date DESC LIMIT 100',
              [periodId]
            )
          : db.query(
              `SELECT ar.id, ar.student_id, ar.class_arm_id, ar.attendance_date::TEXT as attendance_date, ar.status, ar.note
               FROM attendance_records ar
               JOIN class_arms ca ON ca.id = ar.class_arm_id
               WHERE ar.academic_period_id = $1
                 AND (
                   ca.class_teacher_user_id = $2
                   OR EXISTS (
                     SELECT 1 FROM teacher_assignments ta
                     WHERE ta.class_arm_id = ar.class_arm_id
                       AND ta.academic_period_id = ar.academic_period_id
                       AND ta.teacher_user_id = $2
                   )
                 )
               ORDER BY ar.attendance_date DESC LIMIT 100`,
              [periodId, teacherId]
            ),
      ]);

      // Batch secondary lookups cleanly (no N+1)
      const rsIds = existingScores.map((s) => Number(s.result_subject_id));
      const allCompScores =
        rsIds.length > 0
          ? await db.query<{ result_subject_id: number; component_id: number; score: number }>(
              'SELECT result_subject_id, component_id, score::FLOAT8 as score FROM assessment_scores WHERE result_subject_id = ANY($1::bigint[])',
              [rsIds]
            )
          : [];
      const compMap = new Map<number, Array<{ component_id: number; score: number }>>();
      for (const cs of allCompScores) {
        const key = Number(cs.result_subject_id);
        if (!compMap.has(key)) compMap.set(key, []);
        compMap.get(key)!.push({ component_id: Number(cs.component_id), score: Number(cs.score) });
      }
      const scoresWithComponents = existingScores.map((row) => ({
        ...row,
        student_id: Number(row.student_id),
        class_arm_id: Number(row.class_arm_id),
        result_subject_id: Number(row.result_subject_id),
        subject_id: Number(row.subject_id),
        total_score: Number(row.total_score),
        components: compMap.get(Number(row.result_subject_id)) || [],
      }));

      const hwIds = homework.map((h) => Number(h.id));
      const allSubs =
        hwIds.length > 0
          ? await db.query<Record<string, unknown>>(
              `SELECT subm.*, subm.score::FLOAT8 as score, s.first_name, s.last_name, s.admission_number
               FROM assignment_submissions subm
               JOIN students s ON s.id = subm.student_id
               WHERE subm.assignment_id = ANY($1::bigint[])`,
              [hwIds]
            )
          : [];
      const subMap = new Map<number, Array<Record<string, unknown>>>();
      for (const sub of allSubs) {
        const key = Number(sub.assignment_id);
        if (!subMap.has(key)) subMap.set(key, []);
        subMap.get(key)!.push({
          ...sub,
          id: Number(sub.id),
          assignment_id: Number(sub.assignment_id),
          student_id: Number(sub.student_id),
        });
      }
      const homeworkWithSubmissions = homework.map((h) => ({
        ...h,
        id: Number(h.id),
        class_arm_id: Number(h.class_arm_id),
        subject_id: Number(h.subject_id),
        max_points: Number(h.max_points),
        submissions: subMap.get(Number(h.id)) || [],
      }));

      const threadIds = threadsRaw.map((t) => Number(t.id));
      const allMsgs =
        threadIds.length > 0
          ? await db.query<Record<string, unknown>>(
              'SELECT m.*, u.full_name as sender_name FROM messages m JOIN users u ON u.id = m.sender_user_id WHERE m.thread_id = ANY($1::bigint[]) ORDER BY m.created_at ASC',
              [threadIds]
            )
          : [];
      const msgMap = new Map<number, Array<Record<string, unknown>>>();
      for (const m of allMsgs) {
        const key = Number(m.thread_id);
        if (!msgMap.has(key)) msgMap.set(key, []);
        msgMap.get(key)!.push(m);
      }
      const threads = threadsRaw.map((t) => ({
        ...t,
        id: Number(t.id),
        student_id: Number(t.student_id),
        messages: msgMap.get(Number(t.id)) || [],
      }));

      res.json({
        activePeriod: {
          ...activePeriod,
          id: Number(activePeriod.id),
        },
        teacherAssignments: teacherAssignments.map((ta) => ({
          ...ta,
          id: Number(ta.id),
          teacher_user_id: Number(ta.teacher_user_id),
          class_arm_id: Number(ta.class_arm_id),
          subject_id: Number(ta.subject_id),
          academic_period_id: Number(ta.academic_period_id),
        })),
        formClassArms: formClassArms.map((fa) => ({
          ...fa,
          id: Number(fa.id),
        })),
        components: components.map((c: Record<string, unknown>) => ({
          ...c,
          id: Number(c.id),
          max_score: Number(c.max_score),
          sort_order: Number(c.sort_order),
        })),
        students: students.map((s) => ({
          ...s,
          id: Number(s.id),
          class_arm_id: Number(s.class_arm_id),
        })),
        scores: scoresWithComponents,
        timetable,
        homework: homeworkWithSubmissions,
        threads,
        attendanceRecords: attendanceToday,
      });
    } catch (err) {
      console.error('[Teacher Workspace Error]', err);
      res.status(500).json({ error: 'Unable to load teacher workspace.' });
    }
  }
);

const attendanceSchema = z.object({
  classArmId: positiveIntId,
  attendanceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  entries: z.array(
    z.object({
      studentId: positiveIntId,
      status: z.enum(['PRESENT', 'ABSENT', 'LATE', 'EXCUSED']),
      note: z.string().max(200).optional(),
      correctionReason: z.string().max(300).optional(),
    })
  ),
});

staffAdminRouter.post(
  '/teacher/attendance',
  authenticateMiddleware,
  requirePermission('attendance.manage'),
  async (req: AuthenticatedRequest, res) => {
    const parsed = attendanceSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid attendance payload.' });
      return;
    }

    try {
      const activePeriod = await db.queryOne<{ id: number }>(
        'SELECT id FROM academic_periods WHERE is_active = TRUE LIMIT 1'
      );
      if (!activePeriod) {
        res.status(400).json({ error: 'No active academic period.' });
        return;
      }

      const periodId = Number(activePeriod.id);
      const allowedArm = await canTeacherManageClassArm(req.user!, parsed.data.classArmId, periodId);
      if (!allowedArm) {
        res.status(403).json({ error: 'You are not assigned to mark attendance for this class arm.' });
        return;
      }

      const enrolledRows = await db.query<{ student_id: number }>(
        `SELECT student_id FROM student_enrollments
         WHERE class_arm_id = $1 AND academic_period_id = $2 AND status = 'ENROLLED'`,
        [parsed.data.classArmId, periodId]
      );
      const enrolledSet = new Set(enrolledRows.map((r) => Number(r.student_id)));
      for (const item of parsed.data.entries) {
        if (!enrolledSet.has(item.studentId)) {
          res.status(400).json({ error: `Student #${item.studentId} is not actively enrolled in the selected class arm.` });
          return;
        }
      }

      const audits: Array<{ id: number; prev: string; next: string; reason: string }> = [];

      await runInTransaction(async (tx) => {
        for (const item of parsed.data.entries) {
          const existing = await tx.queryOne<{ id: number; status: string }>(
            'SELECT id, status FROM attendance_records WHERE student_id = $1 AND academic_period_id = $2 AND attendance_date = $3',
            [item.studentId, periodId, parsed.data.attendanceDate]
          );

          if (existing) {
            if (existing.status !== item.status) {
              const reason = item.correctionReason?.trim() || 'Teacher roll-call update';
              await tx.execute('UPDATE attendance_records SET status = $1, note = $2 WHERE id = $3', [
                item.status,
                item.note || null,
                Number(existing.id),
              ]);
              await tx.execute(
                'INSERT INTO attendance_corrections (attendance_id, previous_status, new_status, reason, corrected_by_user_id) VALUES ($1, $2, $3, $4, $5)',
                [Number(existing.id), existing.status, item.status, reason, req.user!.id]
              );
              audits.push({ id: Number(existing.id), prev: existing.status, next: item.status, reason });
            }
          } else {
            await tx.execute(
              `INSERT INTO attendance_records (student_id, class_arm_id, academic_period_id, attendance_date, status, note, recorded_by_user_id)
               VALUES ($1, $2, $3, $4, $5, $6, $7)`,
              [
                item.studentId,
                parsed.data.classArmId,
                periodId,
                parsed.data.attendanceDate,
                item.status,
                item.note || null,
                req.user!.id,
              ]
            );
          }
        }
      });

      for (const a of audits) {
        await writeAuditLog({
          actorUserId: req.user!.id,
          actorName: req.user!.fullName,
          action: 'ATTENDANCE_CORRECTED',
          entityType: 'attendance_record',
          entityId: a.id,
          previousValue: a.prev,
          newValue: a.next,
          reason: a.reason,
        });
      }

      res.json({ message: 'Class attendance saved with audit trail.' });
    } catch (err) {
      console.error('[Save Attendance Error]', err);
      res.status(500).json({ error: 'Unable to save attendance roll-call.' });
    }
  }
);

const scoreEntrySchema = z.object({
  studentId: positiveIntId,
  classArmId: positiveIntId,
  subjectId: positiveIntId,
  scores: z.array(z.object({ componentId: positiveIntId, score: z.coerce.number().min(0, 'Score cannot be negative.') })).min(1),
  remark: z.string().trim().max(300).optional(),
  submitForReview: z.boolean().optional(),
});

staffAdminRouter.post(
  '/teacher/scores',
  authenticateMiddleware,
  requirePermission('result.enter'),
  async (req: AuthenticatedRequest, res) => {
    const parsed = scoreEntrySchema.safeParse(req.body);
    if (!parsed.success) {
      const formatted = formatZodFieldErrors(parsed.error);
      res.status(400).json({
        error: formatted.message || 'Invalid score submission.',
        code: 'VALIDATION_ERROR',
        fields: formatted.fields,
      });
      return;
    }

    try {
      const activePeriod = await db.queryOne<{ id: number }>(
        'SELECT id FROM academic_periods WHERE is_active = TRUE LIMIT 1'
      );
      if (!activePeriod) {
        res.status(400).json({ error: 'No active academic period.' });
        return;
      }
      const periodId = Number(activePeriod.id);

      const isAdminOverride =
        req.user!.roles.includes('SUPER_ADMIN') ||
        req.user!.roles.includes('ACADEMIC_ADMIN') ||
        req.user!.permissions.includes('result.moderate_all');

      if (!isAdminOverride) {
        const assigned = await db.queryOne(
          'SELECT id FROM teacher_assignments WHERE teacher_user_id = $1 AND class_arm_id = $2 AND subject_id = $3 AND academic_period_id = $4',
          [req.user!.id, parsed.data.classArmId, parsed.data.subjectId, periodId]
        );
        if (!assigned) {
          res.status(403).json({ error: 'You are not assigned to teach this subject for this class arm.' });
          return;
        }
      }

      const studentEnrolled = await db.queryOne<{ id: number }>(
        `SELECT id FROM student_enrollments
         WHERE student_id = $1 AND class_arm_id = $2 AND academic_period_id = $3 AND status = 'ENROLLED'`,
        [parsed.data.studentId, parsed.data.classArmId, periodId]
      );
      if (!studentEnrolled) {
        res.status(400).json({ error: 'Student is not enrolled in the specified class arm for the active period.' });
        return;
      }

      const compRows = await db.query<{ id: number; name: string; max_score: number }>(
        'SELECT id, name, max_score::FLOAT8 as max_score FROM assessment_components WHERE is_active = TRUE'
      );
      const compMap = new Map(compRows.map((c) => [Number(c.id), c]));

      for (const s of parsed.data.scores) {
        const comp = compMap.get(s.componentId);
        if (!comp) {
          res.status(400).json({ error: 'Invalid assessment component.' });
          return;
        }
        if (s.score > Number(comp.max_score)) {
          res.status(400).json({ error: `${comp.name} score (${s.score}) exceeds configured maximum (${comp.max_score}).` });
          return;
        }
      }

      const saved = await runInTransaction(async (tx) => {
        let resRow = await tx.queryOne<{ id: number; status: string }>(
          'SELECT id, status FROM results WHERE student_id = $1 AND academic_period_id = $2',
          [parsed.data.studentId, periodId]
        );

        if (resRow && ['PUBLISHED', 'LOCKED'].includes(resRow.status)) {
          throw new Error('Published or locked results cannot be edited directly. Submit an audited correction request instead.');
        }

        if (!isAdminOverride && resRow && ['SUBMITTED', 'UNDER_REVIEW', 'APPROVED'].includes(resRow.status)) {
          throw new Error('Submitted or approved results are locked from teacher edits unless returned to draft by Academics.');
        }

        if (!resRow) {
          const inserted = await tx.queryOne<{ id: number }>(
            `INSERT INTO results (student_id, academic_period_id, class_arm_id, status, submitted_by_user_id)
             VALUES ($1, $2, $3, 'DRAFT', $4) RETURNING id`,
            [parsed.data.studentId, periodId, parsed.data.classArmId, req.user!.id]
          );
          resRow = { id: Number(inserted!.id), status: 'DRAFT' };
        }

        const resultId = Number(resRow.id);
        const total = parsed.data.scores.reduce((acc, s) => acc + s.score, 0);
        const grade = await resolveGrade(tx, total);
        const nextSubjectStatus = parsed.data.submitForReview ? 'SUBMITTED' : 'DRAFT';

        let rsRow = await tx.queryOne<{ id: number; status: string }>(
          'SELECT id, status FROM result_subjects WHERE result_id = $1 AND subject_id = $2',
          [resultId, parsed.data.subjectId]
        );

        if (!isAdminOverride && rsRow && rsRow.status !== 'DRAFT') {
          throw new Error('This subject score sheet has already been submitted and is locked from direct teacher edits.');
        }

        if (!rsRow) {
          const insertedRs = await tx.queryOne<{ id: number }>(
            `INSERT INTO result_subjects (result_id, subject_id, total_score, grade, subject_remark, teacher_user_id, status)
             VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
            [resultId, parsed.data.subjectId, total, grade, parsed.data.remark || null, req.user!.id, nextSubjectStatus]
          );
          rsRow = { id: Number(insertedRs!.id), status: nextSubjectStatus };
        } else {
          await tx.execute(
            'UPDATE result_subjects SET total_score = $1, grade = $2, subject_remark = $3, status = $4 WHERE id = $5',
            [total, grade, parsed.data.remark || null, nextSubjectStatus, Number(rsRow.id)]
          );
        }

        const rsId = Number(rsRow.id);
        for (const s of parsed.data.scores) {
          await tx.execute(
            `INSERT INTO assessment_scores (result_subject_id, component_id, score)
             VALUES ($1, $2, $3)
             ON CONFLICT (result_subject_id, component_id) DO UPDATE SET score = EXCLUDED.score`,
            [rsId, s.componentId, s.score]
          );
        }

        if (parsed.data.submitForReview) {
          await tx.execute(
            `UPDATE results SET status = 'SUBMITTED', submitted_by_user_id = $1, updated_at = NOW() WHERE id = $2`,
            [req.user!.id, resultId]
          );
        }

        return { rsId, total, grade, status: nextSubjectStatus };
      });

      await writeAuditLog({
        actorUserId: req.user!.id,
        actorName: req.user!.fullName,
        action: parsed.data.submitForReview ? 'RESULT_SUBMITTED_FOR_REVIEW' : 'RESULT_DRAFT_SAVED',
        entityType: 'result_subject',
        entityId: saved.rsId,
        newValue: `Total:${saved.total} (${saved.grade})`,
      });

      res.json({ total: saved.total, grade: saved.grade, status: saved.status });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to save scores.' });
    }
  }
);

staffAdminRouter.post(
  '/teacher/scores/bulk',
  authenticateMiddleware,
  requirePermission('result.enter'),
  async (req: AuthenticatedRequest, res) => {
    const parsed = bulkResultScoreEntrySchema.safeParse(req.body);
    if (!parsed.success) {
      const formatted = formatZodFieldErrors(parsed.error);
      res.status(400).json({ error: formatted.message, code: 'VALIDATION_ERROR', fields: formatted.fields });
      return;
    }

    const d = parsed.data;
    const isAdminOverride =
      req.user!.roles.includes('SUPER_ADMIN') ||
      req.user!.roles.includes('ACADEMIC_ADMIN') ||
      req.user!.permissions.includes('result.moderate_all');

    try {
      const allowed = await canTeacherManageClassArm(req.user!, d.classArmId, d.periodId, d.subjectId);
      if (!allowed) {
        res.status(403).json({ error: 'You are not assigned to teach this subject in the selected class arm.' });
        return;
      }

      const [compRows, enrolledRows] = await Promise.all([
        db.query<{ id: number; code: string; name: string; max_score: number }>(
          'SELECT id, code, name, max_score::FLOAT8 as max_score FROM assessment_components WHERE is_active = TRUE'
        ),
        db.query<{ student_id: number }>(
          `SELECT student_id FROM student_enrollments
           WHERE class_arm_id = $1 AND academic_period_id = $2 AND status = 'ENROLLED'`,
          [d.classArmId, d.periodId]
        ),
      ]);

      const compByCode = new Map(compRows.map((c) => [c.code, c]));
      const compById = new Map(compRows.map((c) => [String(c.id), c]));
      const enrolledSet = new Set(enrolledRows.map((e) => Number(e.student_id)));

      for (const entry of d.entries) {
        if (!enrolledSet.has(entry.studentId)) {
          res.status(400).json({ error: `Student #${entry.studentId} is not enrolled in this class arm for the selected term.` });
          return;
        }
        for (const [key, val] of Object.entries(entry.scores)) {
          const comp = compById.get(key) || compByCode.get(key);
          if (!comp) {
            res.status(400).json({ error: `Unknown assessment component "${key}".` });
            return;
          }
          if (val < 0 || val > Number(comp.max_score)) {
            res.status(400).json({ error: `${comp.name} score (${val}) exceeds maximum (${comp.max_score}).` });
            return;
          }
        }
      }

      const processedCount = await runInTransaction(async (tx) => {
        let count = 0;
        const nextStatus = d.submitForReview ? 'SUBMITTED' : 'DRAFT';

        for (const entry of d.entries) {
          let resRow = await tx.queryOne<{ id: number; status: string }>(
            'SELECT id, status FROM results WHERE student_id = $1 AND academic_period_id = $2',
            [entry.studentId, d.periodId]
          );

          if (resRow && ['PUBLISHED', 'LOCKED'].includes(resRow.status)) {
            throw new Error(`Student #${entry.studentId} result is already ${resRow.status}.`);
          }
          if (!isAdminOverride && resRow && resRow.status !== 'DRAFT') {
            throw new Error(`Student #${entry.studentId} result is ${resRow.status} and cannot be edited by teacher.`);
          }

          if (!resRow) {
            const ins = await tx.queryOne<{ id: number }>(
              `INSERT INTO results (student_id, academic_period_id, class_arm_id, status, submitted_by_user_id)
               VALUES ($1, $2, $3, 'DRAFT', $4) RETURNING id`,
              [entry.studentId, d.periodId, d.classArmId, req.user!.id]
            );
            resRow = { id: Number(ins!.id), status: 'DRAFT' };
          }

          const resultId = Number(resRow.id);
          const resolvedComponents: Array<{ componentId: number; score: number }> = [];
          for (const [k, val] of Object.entries(entry.scores)) {
            const comp = compById.get(k) || compByCode.get(k);
            if (comp) resolvedComponents.push({ componentId: Number(comp.id), score: val });
          }
          const total = resolvedComponents.reduce((sum, s) => sum + s.score, 0);
          const grade = await resolveGrade(tx, total);

          let rsRow = await tx.queryOne<{ id: number; status: string }>(
            'SELECT id, status FROM result_subjects WHERE result_id = $1 AND subject_id = $2',
            [resultId, d.subjectId]
          );
          if (!isAdminOverride && rsRow && rsRow.status !== 'DRAFT') {
            throw new Error(`Subject score sheet for student #${entry.studentId} is already ${rsRow.status}.`);
          }

          if (!rsRow) {
            const insRs = await tx.queryOne<{ id: number }>(
              `INSERT INTO result_subjects (result_id, subject_id, total_score, grade, subject_remark, teacher_user_id, status)
               VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
              [resultId, d.subjectId, total, grade, entry.subjectRemark || null, req.user!.id, nextStatus]
            );
            rsRow = { id: Number(insRs!.id), status: nextStatus };
          } else {
            await tx.execute(
              'UPDATE result_subjects SET total_score = $1, grade = $2, subject_remark = $3, status = $4 WHERE id = $5',
              [total, grade, entry.subjectRemark || null, nextStatus, Number(rsRow.id)]
            );
          }

          for (const item of resolvedComponents) {
            await tx.execute(
              `INSERT INTO assessment_scores (result_subject_id, component_id, score)
               VALUES ($1, $2, $3)
               ON CONFLICT (result_subject_id, component_id) DO UPDATE SET score = EXCLUDED.score`,
              [Number(rsRow.id), item.componentId, item.score]
            );
          }

          if (d.submitForReview) {
            await tx.execute(
              `UPDATE results SET status = 'SUBMITTED', submitted_by_user_id = $1, updated_at = NOW() WHERE id = $2`,
              [req.user!.id, resultId]
            );
          }
          count += 1;
        }
        return count;
      });

      await writeAuditLog({
        actorUserId: req.user!.id,
        actorName: req.user!.fullName,
        action: d.submitForReview ? 'BULK_RESULTS_SUBMITTED' : 'BULK_RESULTS_DRAFT_SAVED',
        entityType: 'class_arm',
        entityId: d.classArmId,
        newValue: `Subject:${d.subjectId} Students:${processedCount}`,
      });

      res.json({
        processedCount,
        status: d.submitForReview ? 'SUBMITTED' : 'DRAFT',
        message: `${d.submitForReview ? 'Submitted' : 'Saved'} scores for ${processedCount} student(s).`,
      });
    } catch (err) {
      sendErrorResponse(res, err, req.requestId);
    }
  }
);

staffAdminRouter.post(
  '/teacher/assignments',
  authenticateMiddleware,
  requirePermission('result.enter'),
  async (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      classArmId: positiveIntId,
      subjectId: positiveIntId,
      title: z.string().trim().min(3).max(160),
      instructions: z.string().trim().min(5).max(2000),
      dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      maxPoints: z.coerce.number().int().min(1).max(100),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid assignment fields.' });
      return;
    }

    try {
      const activePeriod = await db.queryOne<{ id: number }>(
        'SELECT id FROM academic_periods WHERE is_active = TRUE LIMIT 1'
      );
      if (!activePeriod) {
        res.status(400).json({ error: 'No active academic period.' });
        return;
      }
      const periodId = Number(activePeriod.id);

      const allowed = await canTeacherManageClassArm(req.user!, parsed.data.classArmId, periodId, parsed.data.subjectId);
      if (!allowed) {
        res.status(403).json({ error: 'You are not assigned to teach this subject in the selected class arm.' });
        return;
      }

      const inserted = await db.queryOne<{ id: number }>(
        `INSERT INTO assignments (class_arm_id, subject_id, academic_period_id, teacher_user_id, title, instructions, due_date, max_points)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [
          parsed.data.classArmId,
          parsed.data.subjectId,
          periodId,
          req.user!.id,
          parsed.data.title,
          parsed.data.instructions,
          parsed.data.dueDate,
          parsed.data.maxPoints,
        ]
      );

      res.status(201).json({ id: Number(inserted!.id), message: 'Assignment published to class arm.' });
    } catch (err) {
      console.error('[Create Assignment Error]', err);
      res.status(500).json({ error: 'Unable to publish assignment.' });
    }
  }
);

staffAdminRouter.post(
  '/teacher/submissions/:id/grade',
  authenticateMiddleware,
  requirePermission('result.enter'),
  async (req: AuthenticatedRequest, res) => {
    const subId = Number(req.params.id);
    const score = Number(req.body?.score ?? 0);
    const feedback = String(req.body?.feedback || '').trim();
    if (!Number.isFinite(score) || score < 0) {
      res.status(400).json({ error: 'Score must be a valid non-negative number.' });
      return;
    }

    try {
      const subRow = await db.queryOne<{ teacher_user_id: number; max_points: number }>(
        `SELECT a.teacher_user_id, a.max_points
         FROM assignment_submissions s
         JOIN assignments a ON a.id = s.assignment_id
         WHERE s.id = $1`,
        [subId]
      );
      if (!subRow) {
        res.status(404).json({ error: 'Assignment submission not found.' });
        return;
      }

      const isAdminOverride =
        req.user!.roles.includes('SUPER_ADMIN') || req.user!.permissions.includes('result.moderate_all');
      if (!isAdminOverride && Number(subRow.teacher_user_id) !== req.user!.id) {
        res.status(403).json({ error: 'You are not authorised to grade submissions for another teacher’s assignment.' });
        return;
      }

      if (score > Number(subRow.max_points)) {
        res.status(400).json({ error: `Score (${score}) cannot exceed maximum assignment points (${subRow.max_points}).` });
        return;
      }

      await db.execute(
        `UPDATE assignment_submissions SET score = $1, teacher_feedback = $2, status = 'GRADED', graded_at = NOW() WHERE id = $3`,
        [score, feedback, subId]
      );
      res.json({ message: 'Submission graded.' });
    } catch (err) {
      console.error('[Grade Submission Error]', err);
      res.status(500).json({ error: 'Unable to grade submission.' });
    }
  }
);

// =========================
// ADMIN OPERATIONAL ROUTES
// =========================
staffAdminRouter.get('/admin/overview', authenticateMiddleware, async (req: AuthenticatedRequest, res) => {
  const user = req.user!;
  if (user.roles.every((r) => ['STUDENT', 'GUARDIAN', 'APPLICANT'].includes(r))) {
    res.status(403).json({ error: 'Staff or Administrator role required.' });
    return;
  }

  const canSeeFinance = hasFinancialPrivilege(user) || hasPermission(user, 'finance.summary.read');
  const canSeeAdmissions = hasPermission(user, 'admission.review', 'admission.approve', 'admission.enrol');
  const canSeeResultApprovals = hasPermission(user, 'result.approve', 'result.publish');
  const canSeeStudentRegistry = hasAcademicOversightPrivilege(user) || hasPermission(user, 'student.update', 'student.archive');

  try {
    const [
      metrics,
      classPopulations,
      admissionCounts,
      pendingResultApprovals,
      pendingProfileCorrections,
      recentPayments,
      upcomingEvents,
      teacherStats,
    ] = await Promise.all([
      db.queryOne<{
        active_students: number;
        active_staff: number;
        total_classes: number;
        total_arms: number;
        pending_admissions: number;
        total_billed: number;
        total_collected: number;
      }>(
        `SELECT active_students, active_staff, total_classes, total_arms, pending_admissions,
                total_billed::FLOAT8 as total_billed, total_collected::FLOAT8 as total_collected
         FROM v_institutional_metrics`
      ),
      canSeeStudentRegistry || canSeeAdmissions
        ? db.query(
            `SELECT class_id, class_name, SUM(active_population)::INTEGER as student_count
             FROM v_class_populations
             GROUP BY class_id, class_name, level_order
             ORDER BY level_order ASC`
          )
        : Promise.resolve([]),
      canSeeAdmissions
        ? db.queryOne(
            `SELECT
               SUM(CASE WHEN status IN ('SUBMITTED', 'UNDER_REVIEW', 'INFORMATION_REQUIRED') THEN 1 ELSE 0 END)::INTEGER as pending_review,
               SUM(CASE WHEN status IN ('ACCEPTED', 'ENROLMENT_PENDING') THEN 1 ELSE 0 END)::INTEGER as awaiting_enrolment,
               COUNT(*)::INTEGER as total_applications
             FROM admission_applications`
          )
        : Promise.resolve(null),
      canSeeResultApprovals
        ? db.queryOne<{ cnt: number }>(
            `SELECT COUNT(*)::INTEGER as cnt FROM results WHERE status IN ('SUBMITTED', 'UNDER_REVIEW')`
          )
        : Promise.resolve(null),
      canSeeStudentRegistry
        ? db.queryOne<{ cnt: number }>(
            `SELECT COUNT(*)::INTEGER as cnt FROM profile_correction_requests WHERE status = 'PENDING'`
          )
        : Promise.resolve(null),
      canSeeFinance
        ? db.query(
            `SELECT pt.*, pt.amount::FLOAT8 as amount, s.first_name, s.last_name, s.admission_number
             FROM payment_transactions pt
             LEFT JOIN students s ON s.id = pt.student_id
             ORDER BY pt.created_at DESC LIMIT 8`
          )
        : Promise.resolve([]),
      db.query("SELECT * FROM events WHERE status = 'PUBLISHED' ORDER BY event_date ASC LIMIT 5"),
      user.roles.includes('TEACHER')
        ? db.queryOne<{ assigned_subjects: number; form_arms: number }>(
            `SELECT
               (SELECT COUNT(*)::INTEGER FROM teacher_assignments ta JOIN academic_periods ap ON ap.id = ta.academic_period_id WHERE ta.teacher_user_id = $1 AND ap.is_active = TRUE) as assigned_subjects,
               (SELECT COUNT(*)::INTEGER FROM class_arms ca WHERE ca.class_teacher_user_id = $1) as form_arms`,
            [user.id]
          )
        : Promise.resolve(null),
    ]);

    const totalBilled = canSeeFinance ? Number(metrics?.total_billed || 0) : 0;
    const totalCollected = canSeeFinance ? Number(metrics?.total_collected || 0) : 0;

    res.json({
      totalStudents: Number(metrics?.active_students || 0),
      activeStaff: Number(metrics?.active_staff || 0),
      studentsByClass: classPopulations,
      admissionCounts: canSeeAdmissions
        ? admissionCounts || { pending_review: 0, awaiting_enrolment: 0, total_applications: 0 }
        : null,
      financeSummary: canSeeFinance
        ? {
            total_billed: totalBilled,
            total_collected: totalCollected,
            total_outstanding: Math.max(0, totalBilled - totalCollected),
          }
        : null,
      pendingResultApprovals: canSeeResultApprovals ? Number(pendingResultApprovals?.cnt || 0) : null,
      pendingProfileCorrections: canSeeStudentRegistry ? Number(pendingProfileCorrections?.cnt || 0) : null,
      recentPayments: canSeeFinance ? recentPayments : [],
      upcomingEvents,
      teacherStats,
      capabilities: {
        canSeeFinance,
        canSeeAdmissions,
        canSeeResultApprovals,
        canSeeStudentRegistry,
      },
    });
  } catch (err) {
    console.error('[Admin Overview Error]', err);
    res.status(500).json({ error: 'Unable to load administrative overview metrics.' });
  }
});

// Class Rosters, Populations & School Leadership / Staff Directory
staffAdminRouter.get(
  '/admin/classes',
  authenticateMiddleware,
  async (req: AuthenticatedRequest, res) => {
    if (
      !hasAcademicOversightPrivilege(req.user) &&
      !hasPermission(req.user, 'student.create', 'student.update', 'student.archive', 'user.manage')
    ) {
      res.status(403).json({ error: 'Academic or Registry administration permission required to view institutional class directories.' });
      return;
    }

    try {
      const [armPopulations, enrolledStudents, teacherAssignments, staffDirectory] = await Promise.all([
        db.query('SELECT * FROM v_class_populations ORDER BY level_order ASC, arm_name ASC'),
        db.query(
          `SELECT s.id, s.admission_number, s.first_name, s.last_name, s.gender, s.academic_status,
                  s.record_origin, se.class_arm_id, se.status as enrolment_status
           FROM student_enrollments se
           JOIN academic_periods ap ON ap.id = se.academic_period_id AND ap.is_active = TRUE
           JOIN students s ON s.id = se.student_id
           WHERE se.status = 'ENROLLED' AND s.academic_status = 'ACTIVE'
           ORDER BY s.last_name ASC, s.first_name ASC`
        ),
        db.query(
          `SELECT ta.id, ta.class_arm_id, ta.subject_id, ta.teacher_user_id,
                  sub.name as subject_name, sub.code as subject_code, u.full_name as teacher_name
           FROM teacher_assignments ta
           JOIN academic_periods ap ON ap.id = ta.academic_period_id AND ap.is_active = TRUE
           JOIN subjects sub ON sub.id = ta.subject_id
           JOIN users u ON u.id = ta.teacher_user_id
           ORDER BY sub.name ASC`
        ),
        db.query(
          `SELECT sp.id, sp.user_id, sp.staff_code, u.full_name, u.email, u.phone,
                  sp.department, sp.designation, sp.staff_category, sp.qualification,
                  sp.employment_status, sp.is_public_leadership, sp.leadership_rank, sp.record_origin
           FROM staff_profiles sp
           JOIN users u ON u.id = sp.user_id
           ORDER BY sp.leadership_rank ASC, u.full_name ASC`
        ),
      ]);

      res.json({
        classArms: armPopulations,
        enrolledStudents,
        teacherAssignments,
        staffDirectory,
      });
    } catch (err) {
      console.error('[Admin Classes Directory Error]', err);
      res.status(500).json({ error: 'Unable to fetch class populations and staff directory.' });
    }
  }
);

// Student Records & Identity Integrity (with SQL Pagination & Role-Based Scoping)
staffAdminRouter.get('/admin/students', authenticateMiddleware, requirePermission('student.read'), async (req: AuthenticatedRequest, res) => {
  const user = req.user!;
  const search = String(req.query.q || '').trim().toLowerCase();
  const classArmId = Number(req.query.classArmId || 0);
  const page = Math.max(1, Number(req.query.page || 1));
  const pageSize = Math.min(100, Math.max(5, Number(req.query.pageSize || 25)));
  const offset = (page - 1) * pageSize;

  const hasSchoolWideStudentAccess =
    hasAcademicOversightPrivilege(user) ||
    hasFinancialPrivilege(user) ||
    hasPermission(user, 'admission.review', 'admission.enrol', 'student.update', 'student.archive');

  try {
    const whereClauses: string[] = [];
    const params: unknown[] = [];

    if (!hasSchoolWideStudentAccess) {
      params.push(user.id);
      const tParam = params.length;
      whereClauses.push(
        `se.class_arm_id IN (
          SELECT ca2.id FROM class_arms ca2 WHERE ca2.class_teacher_user_id = $${tParam}
          UNION
          SELECT ta2.class_arm_id FROM teacher_assignments ta2
          JOIN academic_periods ap2 ON ap2.id = ta2.academic_period_id AND ap2.is_active = TRUE
          WHERE ta2.teacher_user_id = $${tParam}
        )`
      );
    }

    if (search) {
      params.push(`%${search}%`);
      const pIdx = params.length;
      whereClauses.push(
        `(LOWER(s.first_name) LIKE $${pIdx} OR LOWER(s.last_name) LIKE $${pIdx} OR LOWER(s.admission_number) LIKE $${pIdx})`
      );
    }
    if (classArmId > 0) {
      params.push(classArmId);
      whereClauses.push(`se.class_arm_id = $${params.length}`);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

    const countRow = await db.queryOne<{ total: number }>(
      `SELECT COUNT(*)::INTEGER as total
       FROM students s
       LEFT JOIN student_enrollments se ON se.student_id = s.id AND se.academic_period_id = (SELECT id FROM academic_periods WHERE is_active = TRUE LIMIT 1)
       ${whereSql}`,
      params
    );

    const limitParam = params.length + 1;
    const offsetParam = params.length + 2;

    const [students, correctionRequests] = await Promise.all([
      db.query<Record<string, unknown>>(
        `SELECT s.*, s.date_of_birth::TEXT as date_of_birth, s.admission_date::TEXT as admission_date,
                c.name as class_name, ca.arm_name, ca.id as class_arm_id,
                (SELECT STRING_AGG(u.full_name || ' (' || sg.relationship_type || ')', ', ')
                 FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id JOIN users u ON u.id = g.user_id
                 WHERE sg.student_id = s.id) as guardian_summary
         FROM students s
         LEFT JOIN student_enrollments se ON se.student_id = s.id AND se.academic_period_id = (SELECT id FROM academic_periods WHERE is_active = TRUE LIMIT 1)
         LEFT JOIN class_arms ca ON ca.id = se.class_arm_id
         LEFT JOIN classes c ON c.id = ca.class_id
         ${whereSql}
         ORDER BY c.level_order ASC NULLS LAST, ca.arm_name ASC NULLS LAST, s.last_name ASC
         LIMIT $${limitParam} OFFSET $${offsetParam}`,
        [...params, pageSize, offset]
      ),
      db.query(
        `SELECT pcr.*, s.admission_number, s.first_name, s.last_name, u.full_name as requester_name
         FROM profile_correction_requests pcr
         JOIN students s ON s.id = pcr.student_id
         JOIN users u ON u.id = pcr.requested_by_user_id
         ORDER BY pcr.created_at DESC LIMIT 30`
      ),
    ]);

    res.json({
      students,
      correctionRequests,
      pagination: {
        page,
        pageSize,
        total: Number(countRow?.total || 0),
        totalPages: Math.max(1, Math.ceil(Number(countRow?.total || 0) / pageSize)),
      },
    });
  } catch (err) {
    console.error('[Admin Students Error]', err);
    res.status(500).json({ error: 'Unable to fetch student registry.' });
  }
});

staffAdminRouter.post(
  '/admin/students/:id/update',
  authenticateMiddleware,
  requirePermission('student.update'),
  async (req: AuthenticatedRequest, res) => {
    const studentId = Number(req.params.id);
    const schema = z.object({
      firstName: z.string().trim().min(2).max(80),
      lastName: z.string().trim().min(2).max(80),
      address: z.string().trim().min(5).max(240),
      academicStatus: z.enum(['ACTIVE', 'TRANSFERRED', 'GRADUATED', 'ARCHIVED']),
      classArmId: z.number().int().positive().optional(),
      reason: z.string().trim().min(5, 'Audit reason is mandatory for student identity edits.').max(300),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid student update.' });
      return;
    }

    try {
      const existing = await db.queryOne<Record<string, unknown>>('SELECT * FROM students WHERE id = $1', [studentId]);
      if (!existing) {
        res.status(404).json({ error: 'Student record not found.' });
        return;
      }

      await runInTransaction(async (tx) => {
        await tx.execute(
          `UPDATE students SET first_name = $1, last_name = $2, address = $3, academic_status = $4, updated_at = NOW() WHERE id = $5`,
          [parsed.data.firstName, parsed.data.lastName, parsed.data.address, parsed.data.academicStatus, studentId]
        );

        if (parsed.data.classArmId) {
          const activePeriod = await tx.queryOne<{ id: number }>(
            'SELECT id FROM academic_periods WHERE is_active = TRUE LIMIT 1'
          );
          if (activePeriod) {
            await tx.execute(
              `INSERT INTO student_enrollments (student_id, academic_period_id, class_arm_id, status)
               VALUES ($1, $2, $3, 'ENROLLED')
               ON CONFLICT (student_id, academic_period_id) DO UPDATE SET class_arm_id = EXCLUDED.class_arm_id`,
              [studentId, Number(activePeriod.id), parsed.data.classArmId]
            );
          }
        }
      });

      await writeAuditLog({
        actorUserId: req.user!.id,
        actorName: req.user!.fullName,
        action: 'STUDENT_RECORD_UPDATED',
        entityType: 'student',
        entityId: studentId,
        previousValue: `${String(existing.first_name)} ${String(existing.last_name)} (${String(existing.academic_status)})`,
        newValue: `${parsed.data.firstName} ${parsed.data.lastName} (${parsed.data.academicStatus})`,
        reason: parsed.data.reason,
      });

      res.json({ message: 'Student record updated and logged in audit history.' });
    } catch (err) {
      console.error('[Student Update Error]', err);
      res.status(500).json({ error: 'Unable to update student record.' });
    }
  }
);

staffAdminRouter.post(
  '/admin/students/:id/archive',
  authenticateMiddleware,
  requirePermission('student.archive'),
  async (req: AuthenticatedRequest, res) => {
    const studentId = Number(req.params.id);
    const reason = String(req.body?.reason || '').trim() || 'Administrative archival via Registry';

    try {
      const existing = await db.queryOne<{ first_name: string; last_name: string; academic_status: string }>(
        'SELECT first_name, last_name, academic_status FROM students WHERE id = $1',
        [studentId]
      );
      if (!existing) {
        res.status(404).json({ error: 'Student record not found.' });
        return;
      }

      await db.execute("UPDATE students SET academic_status = 'ARCHIVED', updated_at = NOW() WHERE id = $1", [
        studentId,
      ]);
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorName: req.user!.fullName,
        action: 'STUDENT_RECORD_ARCHIVED',
        entityType: 'student',
        entityId: studentId,
        previousValue: existing.academic_status,
        newValue: 'ARCHIVED',
        reason,
      });

      res.json({ message: `${existing.first_name} ${existing.last_name} archived safely with audit log.` });
    } catch (err) {
      console.error('[Archive Student Error]', err);
      res.status(500).json({ error: 'Unable to archive student record.' });
    }
  }
);

staffAdminRouter.post(
  '/admin/profile-corrections/:id/resolve',
  authenticateMiddleware,
  requirePermission('student.update'),
  async (req: AuthenticatedRequest, res) => {
    const reqId = Number(req.params.id);
    const approve = req.body?.action === 'APPROVE';
    const note = String(req.body?.note || '').trim() || (approve ? 'Verified by Registry' : 'Rejected');

    try {
      const cr = await db.queryOne<Record<string, unknown>>(
        'SELECT * FROM profile_correction_requests WHERE id = $1',
        [reqId]
      );
      if (!cr || cr.status !== 'PENDING') {
        res.status(404).json({ error: 'Pending correction request not found.' });
        return;
      }

      await runInTransaction(async (tx) => {
        await tx.execute(
          `UPDATE profile_correction_requests
           SET status = $1, reviewed_by_user_id = $2, review_note = $3, reviewed_at = NOW()
           WHERE id = $4`,
          [approve ? 'APPROVED' : 'REJECTED', req.user!.id, note, reqId]
        );

        if (approve && cr.field_name === 'Home Address') {
          await tx.execute(`UPDATE students SET address = $1, updated_at = NOW() WHERE id = $2`, [
            String(cr.proposed_value),
            Number(cr.student_id),
          ]);
        }
      });

      await writeAuditLog({
        actorUserId: req.user!.id,
        actorName: req.user!.fullName,
        action: approve ? 'PROFILE_CORRECTION_APPROVED' : 'PROFILE_CORRECTION_REJECTED',
        entityType: 'student',
        entityId: Number(cr.student_id),
        fieldChanged: String(cr.field_name),
        previousValue: String(cr.current_value),
        newValue: String(cr.proposed_value),
        reason: note,
      });

      res.json({ message: approve ? 'Correction approved.' : 'Correction rejected.' });
    } catch (err) {
      console.error('[Profile Correction Resolve Error]', err);
      res.status(500).json({ error: 'Unable to resolve correction request.' });
    }
  }
);

// Result Approval, Publication & Audited Corrections
staffAdminRouter.get(
  '/admin/results',
  authenticateMiddleware,
  requirePermission('result.approve', 'result.publish'),
  async (_req, res) => {
    try {
      const [resultsRaw, revisions] = await Promise.all([
        db.query<Record<string, unknown>>(
          `SELECT r.*, s.admission_number, s.first_name, s.last_name,
                  c.name as class_name, ca.arm_name, ap.name as period_name, ac.name as session_name
           FROM results r
           JOIN students s ON s.id = r.student_id
           JOIN class_arms ca ON ca.id = r.class_arm_id
           JOIN classes c ON c.id = ca.class_id
           JOIN academic_periods ap ON ap.id = r.academic_period_id
           JOIN academic_sessions ac ON ac.id = ap.session_id
           ORDER BY r.updated_at DESC`
        ),
        db.query(
          `SELECT rr.*, rr.previous_score::FLOAT8 as previous_score, rr.proposed_score::FLOAT8 as proposed_score,
                  sub.name as subject_name, acmp.name as component_name,
                  s.first_name, s.last_name, s.admission_number, u.full_name as requester_name
           FROM result_revisions rr
           JOIN result_subjects rs ON rs.id = rr.result_subject_id
           JOIN results r ON r.id = rs.result_id
           JOIN students s ON s.id = r.student_id
           JOIN subjects sub ON sub.id = rs.subject_id
           JOIN assessment_components acmp ON acmp.id = rr.component_id
           JOIN users u ON u.id = rr.requested_by_user_id
           ORDER BY rr.created_at DESC LIMIT 30`
        ),
      ]);

      const rIds = resultsRaw.map((r) => Number(r.id));
      const allSubjs =
        rIds.length > 0
          ? await db.query<Record<string, unknown>>(
              `SELECT rs.*, rs.total_score::FLOAT8 as total_score, sub.name as subject_name
               FROM result_subjects rs
               JOIN subjects sub ON sub.id = rs.subject_id WHERE rs.result_id = ANY($1::bigint[])`,
              [rIds]
            )
          : [];
      const rsIds = allSubjs.map((s) => Number(s.id));
      const allComps =
        rsIds.length > 0
          ? await db.query<Record<string, unknown>>(
              `SELECT asc_sc.result_subject_id, asc_sc.component_id, asc_sc.score::FLOAT8 as score,
                      acmp.name, acmp.code, acmp.max_score::FLOAT8 as max_score
               FROM assessment_scores asc_sc
               JOIN assessment_components acmp ON acmp.id = asc_sc.component_id
               WHERE asc_sc.result_subject_id = ANY($1::bigint[]) ORDER BY acmp.sort_order ASC`,
              [rsIds]
            )
          : [];

      const compByRs = new Map<number, Array<Record<string, unknown>>>();
      for (const c of allComps) {
        const key = Number(c.result_subject_id);
        if (!compByRs.has(key)) compByRs.set(key, []);
        compByRs.get(key)!.push(c);
      }

      const subjByR = new Map<number, Array<Record<string, unknown>>>();
      for (const s of allSubjs) {
        const key = Number(s.result_id);
        if (!subjByR.has(key)) subjByR.set(key, []);
        subjByR.get(key)!.push({ ...s, components: compByRs.get(Number(s.id)) || [] });
      }

      const results = resultsRaw.map((r) => ({ ...r, subjects: subjByR.get(Number(r.id)) || [] }));
      res.json({ results, revisions });
    } catch (err) {
      console.error('[Admin Results Error]', err);
      res.status(500).json({ error: 'Unable to fetch results.' });
    }
  }
);

staffAdminRouter.post(
  '/admin/results/:id/workflow',
  authenticateMiddleware,
  requirePermission('result.approve', 'result.publish'),
  async (req: AuthenticatedRequest, res) => {
    const resultId = Number(req.params.id);
    const nextState = String(req.body?.status || '');
    const principalRemark = req.body?.principalRemark ? String(req.body.principalRemark).trim() : null;
    const promotionStatus = req.body?.promotionStatus ? String(req.body.promotionStatus).trim() : null;

    if (!['UNDER_REVIEW', 'APPROVED', 'PUBLISHED', 'LOCKED'].includes(nextState)) {
      res.status(400).json({ error: 'Invalid result workflow transition.' });
      return;
    }
    if (
      ['PUBLISHED', 'LOCKED'].includes(nextState) &&
      !req.user!.permissions.includes('result.publish') &&
      !req.user!.roles.includes('SUPER_ADMIN')
    ) {
      res.status(403).json({ error: 'Missing result.publish permission to publish results.' });
      return;
    }

    try {
      const row = await db.queryOne<{ id: number; student_id: number; status: string }>(
        'SELECT id, student_id, status FROM results WHERE id = $1',
        [resultId]
      );
      if (!row) {
        res.status(404).json({ error: 'Result record not found.' });
        return;
      }

      await runInTransaction(async (tx) => {
        await tx.execute(
          `UPDATE results
           SET status = $1,
               principal_remark = COALESCE($2, principal_remark),
               promotion_status = COALESCE($3, promotion_status),
               approved_by_user_id = CASE WHEN $1 IN ('APPROVED', 'PUBLISHED', 'LOCKED') THEN $4 ELSE approved_by_user_id END,
               published_at = CASE WHEN $1 = 'PUBLISHED' THEN NOW() ELSE published_at END,
               updated_at = NOW()
           WHERE id = $5`,
          [nextState, principalRemark, promotionStatus, req.user!.id, resultId]
        );

        await tx.execute('UPDATE result_subjects SET status = $1 WHERE result_id = $2', [nextState, resultId]);

        if (nextState === 'PUBLISHED') {
          const studentUser = await tx.queryOne<{ user_id: number | null; first_name: string }>(
            'SELECT user_id, first_name FROM students WHERE id = $1',
            [Number(row.student_id)]
          );
          if (studentUser?.user_id) {
            await tx.execute('INSERT INTO notifications (user_id, title, message, category) VALUES ($1, $2, $3, $4)', [
              Number(studentUser.user_id),
              'Term Results Published',
              'Your verified academic report card is now available in the portal.',
              'ACADEMICS',
            ]);
          }
        }
      });

      await writeAuditLog({
        actorUserId: req.user!.id,
        actorName: req.user!.fullName,
        action: `RESULT_${nextState}`,
        entityType: 'result',
        entityId: resultId,
        previousValue: row.status,
        newValue: nextState,
      });

      res.json({ status: nextState });
    } catch (err) {
      console.error('[Result Workflow Error]', err);
      res.status(500).json({ error: 'Unable to update result status.' });
    }
  }
);

staffAdminRouter.post(
  '/admin/results/correct',
  authenticateMiddleware,
  requirePermission('result.correct'),
  async (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      resultSubjectId: z.number().int().positive(),
      componentId: z.number().int().positive(),
      newScore: z.number().min(0),
      reason: z.string().trim().min(6, 'A documented reason is required for published result corrections.').max(400),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid correction payload.' });
      return;
    }

    try {
      const comp = await db.queryOne<{ max_score: number; name: string }>(
        'SELECT max_score::FLOAT8 as max_score, name FROM assessment_components WHERE id = $1',
        [parsed.data.componentId]
      );
      if (!comp || parsed.data.newScore > Number(comp.max_score)) {
        res.status(400).json({ error: 'Score exceeds configured maximum for component.' });
        return;
      }

      const prevRow = await db.queryOne<{ score: number }>(
        'SELECT score::FLOAT8 as score FROM assessment_scores WHERE result_subject_id = $1 AND component_id = $2',
        [parsed.data.resultSubjectId, parsed.data.componentId]
      );
      const previousScore = Number(prevRow?.score ?? 0);

      await runInTransaction(async (tx) => {
        await tx.execute(
          `INSERT INTO result_revisions (result_subject_id, component_id, previous_score, proposed_score, reason, status, requested_by_user_id, approved_by_user_id, resolved_at)
           VALUES ($1, $2, $3, $4, $5, 'APPROVED', $6, $6, NOW())`,
          [parsed.data.resultSubjectId, parsed.data.componentId, previousScore, parsed.data.newScore, parsed.data.reason, req.user!.id]
        );

        await tx.execute(
          `INSERT INTO assessment_scores (result_subject_id, component_id, score) VALUES ($1, $2, $3)
           ON CONFLICT (result_subject_id, component_id) DO UPDATE SET score = EXCLUDED.score`,
          [parsed.data.resultSubjectId, parsed.data.componentId, parsed.data.newScore]
        );

        const allScores = await tx.query<{ score: number }>(
          'SELECT score::FLOAT8 as score FROM assessment_scores WHERE result_subject_id = $1',
          [parsed.data.resultSubjectId]
        );
        const newTotal = allScores.reduce((acc, s) => acc + Number(s.score), 0);
        const newGrade = await resolveGrade(tx, newTotal);

        await tx.execute('UPDATE result_subjects SET total_score = $1, grade = $2 WHERE id = $3', [
          newTotal,
          newGrade,
          parsed.data.resultSubjectId,
        ]);
      });

      await writeAuditLog({
        actorUserId: req.user!.id,
        actorName: req.user!.fullName,
        action: 'PUBLISHED_RESULT_CORRECTED',
        entityType: 'result_subject',
        entityId: parsed.data.resultSubjectId,
        fieldChanged: comp.name,
        previousValue: String(previousScore),
        newValue: String(parsed.data.newScore),
        reason: parsed.data.reason,
      });

      res.json({ message: 'Result correction recorded with immutable revision history.' });
    } catch (err) {
      console.error('[Result Correction Error]', err);
      res.status(500).json({ error: 'Unable to save result correction.' });
    }
  }
);

// Finance Management & Controlled Reconciliation
staffAdminRouter.get('/admin/finance', authenticateMiddleware, requirePermission('payment.read'), async (_req, res) => {
  try {
    const [categories, schedules, obligations, transactions, adjustments] = await Promise.all([
      db.query('SELECT * FROM fee_categories ORDER BY id ASC'),
      db.query(
        `SELECT fs.*, fs.amount::FLOAT8 as amount, fs.due_date::TEXT as due_date,
                fc.name as category_name, c.name as class_name, ap.name as period_name, ac.name as session_name
         FROM fee_schedules fs
         JOIN fee_categories fc ON fc.id = fs.fee_category_id
         LEFT JOIN classes c ON c.id = fs.class_id
         JOIN academic_periods ap ON ap.id = fs.academic_period_id
         JOIN academic_sessions ac ON ac.id = ap.session_id
         ORDER BY fs.due_date ASC`
      ),
      db.query(
        `SELECT o.*, o.amount_due::FLOAT8 as amount_due, o.discount_amount::FLOAT8 as discount_amount,
                o.amount_paid::FLOAT8 as amount_paid, o.due_date::TEXT as due_date,
                s.admission_number, s.first_name, s.last_name, fc.name as category_name
         FROM student_fee_obligations o
         JOIN students s ON s.id = o.student_id
         JOIN fee_categories fc ON fc.id = o.fee_category_id
         ORDER BY o.status ASC, o.due_date ASC LIMIT 80`
      ),
      db.query(
        `SELECT pt.*, pt.amount::FLOAT8 as amount, s.admission_number, s.first_name, s.last_name,
                u.full_name as initiator_name, rc.id as receipt_id, rc.receipt_number
         FROM payment_transactions pt
         LEFT JOIN students s ON s.id = pt.student_id
         JOIN users u ON u.id = pt.initiated_by_user_id
         LEFT JOIN receipts rc ON rc.transaction_id = pt.id
         ORDER BY pt.created_at DESC LIMIT 80`
      ),
      db.query(
        `SELECT fa.*, fa.amount::FLOAT8 as amount, u.full_name as performer_name
         FROM financial_adjustments fa
         JOIN users u ON u.id = fa.performed_by_user_id
         ORDER BY fa.created_at DESC LIMIT 30`
      ),
    ]);

    res.json({ categories, schedules, obligations, transactions, adjustments });
  } catch (err) {
    console.error('[Admin Finance Error]', err);
    res.status(500).json({ error: 'Unable to load financial ledger.' });
  }
});

staffAdminRouter.post(
  '/admin/finance/assign-fee',
  authenticateMiddleware,
  requirePermission('payment.reconcile'),
  async (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      feeCategoryId: z.number().int().positive(),
      classId: z.number().int().positive(),
      amount: z.number().positive(),
      dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      description: z.string().trim().min(3).max(160),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid fee schedule assignment.' });
      return;
    }

    try {
      const activePeriod = await db.queryOne<{ id: number }>(
        'SELECT id FROM academic_periods WHERE is_active = TRUE LIMIT 1'
      );
      if (!activePeriod) {
        res.status(400).json({ error: 'No active academic period.' });
        return;
      }

      const result = await invoiceService.assignAdditionalOrTuitionCharge({
        feeCategoryId: parsed.data.feeCategoryId,
        targetScope: 'CLASS',
        classId: parsed.data.classId,
        academicPeriodId: Number(activePeriod.id),
        amount: parsed.data.amount,
        dueDate: parsed.data.dueDate,
        description: parsed.data.description,
        isMandatory: true,
        actorUserId: req.user!.id,
      });

      await writeAuditLog({
        actorUserId: req.user!.id,
        actorName: req.user!.fullName,
        action: 'FEE_OBLIGATIONS_ASSIGNED_TO_CLASS',
        entityType: 'class',
        entityId: parsed.data.classId,
        newValue: `${parsed.data.description} (NGN ${parsed.data.amount} x ${result.assignedCount} students)`,
      });

      res.status(201).json({
        assignedCount: result.assignedCount,
        skippedDuplicates: result.skippedDuplicates,
        message: `Fee and invoices assigned to ${result.assignedCount} enrolled students.`,
      });
    } catch (err) {
      sendErrorResponse(res, err, req.requestId);
    }
  }
);

staffAdminRouter.post(
  '/admin/finance/reconcile-manual',
  authenticateMiddleware,
  requirePermission('payment.reconcile'),
  async (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      obligationId: z.number().int().positive(),
      amount: z.number().positive(),
      method: z.enum(['BANK_TRANSFER', 'BANK_TELLER', 'POS_BURSARY']),
      reference: z.string().trim().min(4).max(80),
      evidenceNote: z.string().trim().min(6, 'Supporting reconciliation evidence is mandatory.').max(400),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid reconciliation payload.' });
      return;
    }

    try {
      const result = await centralPaymentService.recordManualBankPayment({
        obligationId: parsed.data.obligationId,
        amount: parsed.data.amount,
        method: parsed.data.method,
        reference: parsed.data.reference,
        evidenceNote: parsed.data.evidenceNote,
        actorUserId: req.user!.id,
        actorName: req.user!.fullName,
      });

      res.status(201).json({
        receiptNumber: result.receiptNumber,
        internalRef: result.internalRef,
        invoiceId: result.invoiceId,
      });
    } catch (err) {
      sendErrorResponse(res, err, req.requestId);
    }
  }
);

// Academic Configuration & Conflict-Checked Timetable Builder
staffAdminRouter.get(
  '/admin/academics',
  authenticateMiddleware,
  requirePermission('timetable.manage', 'settings.manage', 'result.approve', 'result.publish', 'content.publish'),
  async (req: AuthenticatedRequest, res) => {
    try {
      const payload = await db.withConnection(async (session) => {
        const settings = await session.queryOne('SELECT * FROM school_settings WHERE id = 1');
        const sessions = await session.query('SELECT * FROM academic_sessions ORDER BY name DESC');
        const periods = await session.query(
          `SELECT ap.*, ap.starts_on::TEXT as starts_on, ap.ends_on::TEXT as ends_on, ac.name as session_name
           FROM academic_periods ap
           JOIN academic_sessions ac ON ac.id = ap.session_id
           ORDER BY ac.name DESC, ap.sequence_order ASC`
        );
        const classes = await session.query('SELECT * FROM classes ORDER BY level_order ASC');

        let classArms: Record<string, unknown>[];
        try {
          classArms = await session.query(
            `SELECT vp.*
             FROM v_class_populations vp
             ORDER BY vp.level_order ASC, vp.arm_name ASC`
          );
        } catch (viewErr) {
          const pgCode = (viewErr as { code?: string })?.code;
          if (pgCode !== '42P01') {
            throw viewErr;
          }
          classArms = await session.query(
            `SELECT c.id AS class_id, c.code AS class_code, c.name AS class_name, c.section, c.level_order,
                    ca.id AS class_arm_id, ca.arm_name, ca.capacity, ca.class_teacher_user_id,
                    u.full_name AS class_teacher_name,
                    0::INTEGER AS active_population
             FROM classes c
             JOIN class_arms ca ON ca.class_id = c.id
             LEFT JOIN users u ON u.id = ca.class_teacher_user_id
             ORDER BY c.level_order ASC, ca.arm_name ASC`
          );
        }

        const subjects = await session.query('SELECT * FROM subjects ORDER BY department ASC, name ASC');
        const teachers = await session.query(
          `SELECT DISTINCT u.id, u.full_name, u.email, sp.staff_code, sp.designation, sp.department
           FROM users u
           JOIN user_roles ur ON ur.user_id = u.id
           JOIN roles r ON r.id = ur.role_id
           LEFT JOIN staff_profiles sp ON sp.user_id = u.id
           WHERE r.code IN ('TEACHER', 'ACADEMIC_ADMIN', 'SUPER_ADMIN')
           ORDER BY u.full_name ASC`
        );
        const components = await session.query(
          `SELECT id, name, code, max_score::FLOAT8 as max_score, sort_order, is_exam, is_active
           FROM assessment_components
           ORDER BY sort_order ASC`
        );
        const gradingScales = await session.query(
          `SELECT id, grade, min_score::FLOAT8 as min_score, max_score::FLOAT8 as max_score, remark
           FROM grading_scales
           ORDER BY min_score DESC`
        );
        const timetables = await session.query(
          `SELECT t.*, c.name as class_name, ca.arm_name, sub.name as subject_name, u.full_name as teacher_name
           FROM timetables t
           JOIN class_arms ca ON ca.id = t.class_arm_id
           JOIN classes c ON c.id = ca.class_id
           JOIN subjects sub ON sub.id = t.subject_id
           JOIN users u ON u.id = t.teacher_user_id
           ORDER BY c.level_order ASC, ca.arm_name ASC, t.period_number ASC`
        );

        return { settings, sessions, periods, classes, classArms, subjects, teachers, components, gradingScales, timetables };
      });

      res.json(payload);
    } catch (err) {
      const pgErr = err as { code?: string; message?: string };
      console.error(
        `[Admin Academics Error][${req.requestId || 'no-req-id'}]`,
        pgErr?.code || 'NO_CODE',
        pgErr?.message || err
      );
      const isConnError = Boolean(pgErr?.code && pgErr.code.startsWith('08'));
      res.status(isConnError ? 503 : 500).json({
        error: 'Unable to load academic configuration.',
        code: pgErr?.code || 'ACADEMICS_CONFIG_ERROR',
        ...(req.requestId ? { requestId: req.requestId } : {}),
      });
    }
  }
);

staffAdminRouter.post(
  '/admin/academics/timetables',
  authenticateMiddleware,
  requirePermission('timetable.manage'),
  async (req: AuthenticatedRequest, res) => {
    try {
      const activePeriod = await db.queryOne<{ id: number }>(
        'SELECT id FROM academic_periods WHERE is_active = TRUE LIMIT 1'
      );
      if (!activePeriod && !req.body?.periodId) {
        res.status(400).json({ error: 'No active academic period.' });
        return;
      }

      const normalizedInput = {
        ...req.body,
        periodId: Number(req.body?.periodId || activePeriod!.id),
      };
      const parsed = timetableSlotSchema.safeParse(normalizedInput);
      if (!parsed.success) {
        const formatted = formatZodFieldErrors(parsed.error);
        res.status(400).json({ error: formatted.message, code: 'VALIDATION_ERROR', fields: formatted.fields });
        return;
      }

      const d = parsed.data;
      const periodId = d.periodId;

      const eligibleTeacher = await db.queryOne<{ id: number; status: string }>(
        `SELECT u.id, u.status
         FROM users u
         JOIN user_roles ur ON ur.user_id = u.id
         JOIN roles r ON r.id = ur.role_id
         WHERE u.id = $1 AND r.code IN ('TEACHER', 'ACADEMIC_ADMIN', 'SUPER_ADMIN')
         LIMIT 1`,
        [d.teacherUserId]
      );
      if (!eligibleTeacher || eligibleTeacher.status !== 'ACTIVE') {
        res.status(400).json({ error: 'Selected teacher account is not active or lacks teaching/academic role.' });
        return;
      }

      const [classClash, teacherClash, venueClash] = await Promise.all([
        db.queryOne(
          `SELECT id FROM timetables
           WHERE academic_period_id = $1 AND class_arm_id = $2 AND day_of_week = $3
             AND (period_number = $4 OR (start_time < $5 AND end_time > $6))`,
          [periodId, d.classArmId, d.dayOfWeek, d.periodNumber, d.endTime, d.startTime]
        ),
        db.queryOne(
          `SELECT id FROM timetables
           WHERE academic_period_id = $1 AND teacher_user_id = $2 AND day_of_week = $3
             AND (period_number = $4 OR (start_time < $5 AND end_time > $6))`,
          [periodId, d.teacherUserId, d.dayOfWeek, d.periodNumber, d.endTime, d.startTime]
        ),
        db.queryOne(
          `SELECT id FROM timetables
           WHERE academic_period_id = $1 AND LOWER(venue) = LOWER($2) AND day_of_week = $3
             AND (period_number = $4 OR (start_time < $5 AND end_time > $6))`,
          [periodId, d.venue, d.dayOfWeek, d.periodNumber, d.endTime, d.startTime]
        ),
      ]);

      if (classClash) {
        res.status(409).json({ error: 'Timetable conflict: This class arm already has an overlapping lesson at this time or period.' });
        return;
      }
      if (teacherClash) {
        res.status(409).json({ error: 'Timetable conflict: Selected teacher is already scheduled in another class during this period or time window.' });
        return;
      }
      if (venueClash) {
        res.status(409).json({ error: `Timetable conflict: ${d.venue} is already booked during this period or overlapping time.` });
        return;
      }

      const inserted = await db.queryOne<{ id: number }>(
        `INSERT INTO timetables (academic_period_id, class_arm_id, subject_id, teacher_user_id, day_of_week, period_number, start_time, end_time, venue)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [periodId, d.classArmId, d.subjectId, d.teacherUserId, d.dayOfWeek, d.periodNumber, d.startTime, d.endTime, d.venue]
      );
      const id = Number(inserted!.id);

      await writeAuditLog({
        actorUserId: req.user!.id,
        actorName: req.user!.fullName,
        action: 'TIMETABLE_SLOT_CREATED',
        entityType: 'timetable',
        entityId: String(id),
        newValue: `${d.dayOfWeek} P${d.periodNumber} ${d.startTime}-${d.endTime} (${d.venue})`,
      });

      res.status(201).json({ id, message: 'Timetable slot scheduled with zero conflicts.' });
    } catch (err) {
      sendErrorResponse(res, err, req.requestId);
    }
  }
);

staffAdminRouter.delete(
  '/admin/academics/timetables/:id',
  authenticateMiddleware,
  requirePermission('timetable.manage'),
  async (req: AuthenticatedRequest, res) => {
    try {
      const slotId = parsePositiveIntId(req.params.id, 'timetable slot ID');
      const existing = await db.queryOne<{ id: number; day_of_week: string; period_number: number; venue: string }>(
        'SELECT id, day_of_week, period_number, venue FROM timetables WHERE id = $1',
        [slotId]
      );
      if (!existing) {
        res.status(404).json({ error: 'Timetable slot not found.' });
        return;
      }

      await db.execute('DELETE FROM timetables WHERE id = $1', [slotId]);

      await writeAuditLog({
        actorUserId: req.user!.id,
        actorName: req.user!.fullName,
        action: 'TIMETABLE_SLOT_DELETED',
        entityType: 'timetable',
        entityId: String(slotId),
        previousValue: `${existing.day_of_week} P${existing.period_number} (${existing.venue})`,
      });

      res.json({ message: 'Timetable slot removed.' });
    } catch (err) {
      sendErrorResponse(res, err, req.requestId);
    }
  }
);

staffAdminRouter.post(
  '/admin/academics/config',
  authenticateMiddleware,
  requirePermission('settings.manage'),
  async (req: AuthenticatedRequest, res) => {
    const label = req.body?.academicPeriodLabel === 'Semester' ? 'Semester' : 'Term';
    const allowSubmitBeforeFee = Boolean(req.body?.allowSubmitBeforeFee);
    const allowPartPayment = Boolean(req.body?.allowPartPayment);

    try {
      await db.execute(
        `UPDATE school_settings
         SET academic_period_label = $1, allow_submit_before_fee = $2, allow_part_payment = $3, updated_at = NOW()
         WHERE id = 1`,
        [label, allowSubmitBeforeFee, allowPartPayment]
      );

      await writeAuditLog({
        actorUserId: req.user!.id,
        actorName: req.user!.fullName,
        action: 'ACADEMIC_POLICY_UPDATED',
        entityType: 'school_settings',
        entityId: '1',
        newValue: `Label:${label}, SubmitBeforeFee:${allowSubmitBeforeFee}, PartPay:${allowPartPayment}`,
      });

      res.json({ message: 'Institutional academic and fee policies updated.' });
    } catch (err) {
      console.error('[Academic Config Error]', err);
      res.status(500).json({ error: 'Unable to update academic policies.' });
    }
  }
);

// CMS & School Content Publishing
staffAdminRouter.post(
  '/admin/cms/settings',
  authenticateMiddleware,
  requirePermission('content.publish', 'settings.manage'),
  async (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      schoolName: z.string().trim().min(3).max(120),
      motto: z.string().trim().min(3).max(160),
      mission: z.string().trim().min(10).max(600),
      vision: z.string().trim().min(10).max(600),
      address: z.string().trim().min(5).max(200),
      phone: z.string().trim().min(5).max(40),
      email: z.string().trim().email(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please provide valid school identity settings.' });
      return;
    }

    try {
      const d = parsed.data;
      await db.execute(
        `UPDATE school_settings
         SET school_name = $1, motto = $2, mission = $3, vision = $4, address = $5, phone = $6, email = $7, updated_at = NOW()
         WHERE id = 1`,
        [d.schoolName, d.motto, d.mission, d.vision, d.address, d.phone, d.email]
      );

      await writeAuditLog({
        actorUserId: req.user!.id,
        actorName: req.user!.fullName,
        action: 'SCHOOL_PROFILE_CMS_UPDATED',
        entityType: 'school_settings',
        entityId: '1',
        newValue: d.schoolName,
      });
      res.json({ message: 'Public school identity updated.' });
    } catch (err) {
      console.error('[CMS Settings Error]', err);
      res.status(500).json({ error: 'Unable to update school identity.' });
    }
  }
);

staffAdminRouter.post(
  '/admin/cms/announcements',
  authenticateMiddleware,
  requirePermission('content.publish'),
  async (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      title: z.string().trim().min(3).max(160),
      summary: z.string().trim().min(5).max(300),
      body: z.string().trim().min(10).max(3000),
      category: z.string().trim().min(2).max(60),
      audience: z.enum(['ALL', 'PUBLIC', 'STUDENTS', 'GUARDIANS', 'STAFF']),
      status: z.enum(['DRAFT', 'PUBLISHED']),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid announcement payload.' });
      return;
    }

    try {
      const d = parsed.data;
      const inserted = await db.queryOne<{ id: number }>(
        `INSERT INTO announcements (title, summary, body, category, audience, status, author_user_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [d.title, d.summary, d.body, d.category, d.audience, d.status, req.user!.id]
      );
      const id = Number(inserted!.id);

      await writeAuditLog({
        actorUserId: req.user!.id,
        actorName: req.user!.fullName,
        action: 'ANNOUNCEMENT_SAVED',
        entityType: 'announcement',
        entityId: String(id),
        newValue: `${d.status}: ${d.title}`,
      });

      res.status(201).json({ id, message: `Announcement saved as ${d.status}.` });
    } catch (err) {
      console.error('[CMS Announcement Error]', err);
      res.status(500).json({ error: 'Unable to save announcement.' });
    }
  }
);

// Immutable Audit Trail & Audited CSV Exports (Paginated)
staffAdminRouter.get('/admin/audit-logs', authenticateMiddleware, requirePermission('audit.read'), async (req, res) => {
  const page = Math.max(1, Number(req.query.page || 1));
  const pageSize = Math.min(100, Math.max(10, Number(req.query.pageSize || 40)));
  const offset = (page - 1) * pageSize;

  try {
    const [countRow, logs] = await Promise.all([
      db.queryOne<{ total: number }>('SELECT COUNT(*)::INTEGER as total FROM audit_logs'),
      db.query('SELECT * FROM audit_logs ORDER BY id DESC LIMIT $1 OFFSET $2', [pageSize, offset]),
    ]);

    res.json({
      logs,
      pagination: {
        page,
        pageSize,
        total: Number(countRow?.total || 0),
        totalPages: Math.max(1, Math.ceil(Number(countRow?.total || 0) / pageSize)),
      },
    });
  } catch (err) {
    console.error('[Audit Logs Error]', err);
    res.status(500).json({ error: 'Unable to fetch audit trail.' });
  }
});

function escapeCsvCell(val: unknown): string {
  let str = String(val ?? '');
  if (/^[=+\-@]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

staffAdminRouter.get(
  '/admin/reports/export',
  authenticateMiddleware,
  requirePermission('audit.read'),
  async (req: AuthenticatedRequest, res) => {
    const kind = req.query.type === 'finance' ? 'finance' : 'students';

    if (kind === 'finance' && !hasFinancialPrivilege(req.user)) {
      res.status(403).json({ error: 'Bursar / Finance authorization required to export financial ledgers.' });
      return;
    }

    try {
      await writeAuditLog({
        actorUserId: req.user!.id,
        actorName: req.user!.fullName,
        action: 'SENSITIVE_REPORT_EXPORTED',
        entityType: 'report',
        entityId: kind,
        newValue: `CSV export (${kind})`,
      });

      if (kind === 'finance') {
        const rows = await db.query<Record<string, unknown>>(
          `SELECT pt.internal_ref, pt.rrr, pt.payment_category, pt.amount::FLOAT8 as amount, pt.status, pt.payment_method, pt.created_at,
                  COALESCE(s.admission_number, 'APPLICANT') as student_ref
           FROM payment_transactions pt LEFT JOIN students s ON s.id = pt.student_id
           ORDER BY pt.created_at DESC`
        );

        const csv = [
          'InternalRef,RRR,StudentRef,Category,AmountNGN,Status,Method,CreatedAt',
          ...rows.map((r) =>
            [
              escapeCsvCell(r.internal_ref),
              escapeCsvCell(r.rrr || ''),
              escapeCsvCell(r.student_ref),
              escapeCsvCell(r.payment_category),
              Number(r.amount),
              escapeCsvCell(r.status),
              escapeCsvCell(r.payment_method),
              escapeCsvCell(r.created_at),
            ].join(',')
          ),
        ].join('\n');

        res.setHeader('Content-Type', 'text/csv');
        res.setHeader('Content-Disposition', 'attachment; filename="lagos-heritage-finance-ledger.csv"');
        res.send(csv);
        return;
      }

      const rows = await db.query<Record<string, unknown>>(
        `SELECT s.admission_number, s.first_name, s.last_name, s.gender, s.academic_status, c.name as class_name, ca.arm_name, s.record_origin
         FROM students s
         LEFT JOIN student_enrollments se ON se.student_id = s.id AND se.academic_period_id = (SELECT id FROM academic_periods WHERE is_active = TRUE LIMIT 1)
         LEFT JOIN class_arms ca ON ca.id = se.class_arm_id
         LEFT JOIN classes c ON c.id = ca.class_id
         ORDER BY s.admission_number ASC`
      );

      const csv = [
        'AdmissionNumber,FirstName,LastName,Gender,Status,Class,Arm,Origin',
        ...rows.map((r) =>
          [
            escapeCsvCell(r.admission_number),
            escapeCsvCell(r.first_name),
            escapeCsvCell(r.last_name),
            escapeCsvCell(r.gender),
            escapeCsvCell(r.academic_status),
            escapeCsvCell(r.class_name || ''),
            escapeCsvCell(r.arm_name || ''),
            escapeCsvCell(r.record_origin || ''),
          ].join(',')
        ),
      ].join('\n');

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="lagos-heritage-students.csv"');
      res.send(csv);
    } catch (err) {
      console.error('[Report Export Error]', err);
      res.status(500).json({ error: 'Unable to export report.' });
    }
  }
);

// =========================================================================
// Staff, Roles & Granular Permission Override Management (SUPER_ADMIN / user.manage)
// =========================================================================

staffAdminRouter.get(
  '/admin/users',
  authenticateMiddleware,
  requirePermission('user.manage'),
  async (_req, res) => {
    try {
      const [users, roles, permissions, overrides] = await Promise.all([
        db.query<Record<string, unknown>>(
          `SELECT u.id, u.email, u.username, u.full_name, u.phone, u.status, u.last_login_at, u.created_at,
                  sp.staff_code, sp.department, sp.designation, sp.staff_category, sp.employment_status,
                  COALESCE(ARRAY_AGG(DISTINCT r.code) FILTER (WHERE r.code IS NOT NULL), '{}') as roles
           FROM users u
           LEFT JOIN staff_profiles sp ON sp.user_id = u.id
           LEFT JOIN user_roles ur ON ur.user_id = u.id
           LEFT JOIN roles r ON r.id = ur.role_id
           WHERE sp.id IS NOT NULL OR EXISTS (
             SELECT 1 FROM user_roles ur2 JOIN roles r2 ON r2.id = ur2.role_id
             WHERE ur2.user_id = u.id AND r2.code = ANY($1::text[])
           )
           GROUP BY u.id, sp.id
           ORDER BY u.id ASC`,
          [ROLE_CODES.filter((c) => !['STUDENT', 'GUARDIAN', 'APPLICANT'].includes(c))]
        ),
        db.query('SELECT id, code, name, description FROM roles ORDER BY id ASC'),
        db.query('SELECT id, code, description FROM permissions ORDER BY code ASC'),
        db.query(
          `SELECT upo.id, upo.user_id, upo.effect, upo.reason, upo.expires_at, upo.created_at,
                  p.code as permission_code, u.full_name as granted_by_name
           FROM user_permission_overrides upo
           JOIN permissions p ON p.id = upo.permission_id
           LEFT JOIN users u ON u.id = upo.granted_by
           ORDER BY upo.created_at DESC`
        ),
      ]);

      const overrideMap = new Map<number, Array<Record<string, unknown>>>();
      for (const ov of overrides) {
        const uid = Number(ov.user_id);
        if (!overrideMap.has(uid)) overrideMap.set(uid, []);
        overrideMap.get(uid)!.push(ov);
      }

      const enrichedUsers = users.map((u) => ({
        ...u,
        overrides: overrideMap.get(Number(u.id)) || [],
      }));

      res.json({ users: enrichedUsers, roles, permissions });
    } catch (err) {
      sendErrorResponse(res, err, _req.requestId);
    }
  }
);

staffAdminRouter.post(
  '/admin/users',
  authenticateMiddleware,
  requirePermission('user.manage'),
  async (req: AuthenticatedRequest, res) => {
    const parsed = createStaffUserSchema.safeParse(req.body);
    if (!parsed.success) {
      const formatted = formatZodFieldErrors(parsed.error);
      res.status(400).json({ error: formatted.message, code: 'VALIDATION_ERROR', fields: formatted.fields });
      return;
    }

    const d = parsed.data;
    if (d.roles.includes('SUPER_ADMIN') && !req.user!.roles.includes('SUPER_ADMIN')) {
      res.status(403).json({ error: 'Only an existing SUPER_ADMIN may provision another SUPER_ADMIN.' });
      return;
    }

    try {
      const createdId = await runInTransaction(async (tx) => {
        const dup = await tx.queryOne<{ id: number }>(
          'SELECT id FROM users WHERE lower(email) = $1 OR lower(username) = $2 LIMIT 1',
          [d.email.toLowerCase(), d.username.toLowerCase()]
        );
        if (dup) throw new Error('Email or username is already registered.');

        const insertedUser = await tx.queryOne<{ id: number }>(
          `INSERT INTO users (email, username, full_name, phone, password_hash, email_verified, status, record_origin)
           VALUES ($1, $2, $3, $4, $5, TRUE, 'ACTIVE', 'PRODUCTION') RETURNING id`,
          [d.email.toLowerCase(), d.username, d.fullName, d.phone || null, hashPassword(d.password)]
        );
        const uid = Number(insertedUser!.id);

        for (const rCode of d.roles) {
          const rRow = await tx.queryOne<{ id: number }>('SELECT id FROM roles WHERE code = $1', [rCode]);
          if (rRow) {
            await tx.execute('INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [
              uid,
              Number(rRow.id),
            ]);
          }
        }

        await tx.execute(
          `INSERT INTO staff_profiles (
            user_id, staff_code, department, designation, staff_category, qualification,
            employment_status, bio, is_public_leadership, leadership_rank, record_origin
          ) VALUES ($1, $2, $3, $4, $5, $6, 'ACTIVE', $7, $8, 50, 'PRODUCTION')`,
          [
            uid,
            d.staffCode,
            d.department,
            d.designation,
            d.staffCategory,
            d.qualification,
            d.bio || null,
            Boolean(d.isPublicLeadership),
          ]
        );

        return uid;
      });

      await writeAuditLog({
        actorUserId: req.user!.id,
        actorName: req.user!.fullName,
        action: 'STAFF_USER_CREATED',
        entityType: 'user',
        entityId: createdId,
        newValue: `${d.fullName} Roles:[${d.roles.join(',')}]`,
      });

      res.status(201).json({ id: createdId, message: 'Staff account created with assigned roles.' });
    } catch (err) {
      sendErrorResponse(res, err, req.requestId);
    }
  }
);

staffAdminRouter.patch(
  '/admin/users/:id/roles',
  authenticateMiddleware,
  requirePermission('user.manage'),
  async (req: AuthenticatedRequest, res) => {
    const parsed = updateUserRolesSchema.safeParse(req.body);
    if (!parsed.success) {
      const formatted = formatZodFieldErrors(parsed.error);
      res.status(400).json({ error: formatted.message, code: 'VALIDATION_ERROR', fields: formatted.fields });
      return;
    }

    try {
      const targetUserId = parsePositiveIntId(req.params.id, 'user ID');
      if (targetUserId === req.user!.id) {
        res.status(403).json({ error: 'Self-role modification is blocked for security governance. Another SUPER_ADMIN must perform this change.' });
        return;
      }

      if (parsed.data.roles.includes('SUPER_ADMIN') && !req.user!.roles.includes('SUPER_ADMIN')) {
        res.status(403).json({ error: 'Only SUPER_ADMIN may grant SUPER_ADMIN role.' });
        return;
      }

      const prevRoles = await db.query<{ code: string }>(
        'SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1',
        [targetUserId]
      );
      const prevRoleList = prevRoles.map((r) => r.code);
      if (prevRoleList.length === 0) {
        const exists = await db.queryOne('SELECT id FROM users WHERE id = $1', [targetUserId]);
        if (!exists) {
          res.status(404).json({ error: 'User account not found.' });
          return;
        }
      }

      if (prevRoleList.includes('SUPER_ADMIN') && !parsed.data.roles.includes('SUPER_ADMIN')) {
        const superCount = await db.queryOne<{ cnt: number }>(
          `SELECT COUNT(DISTINCT ur.user_id)::INTEGER as cnt
           FROM user_roles ur
           JOIN roles r ON r.id = ur.role_id
           JOIN users u ON u.id = ur.user_id
           WHERE r.code = 'SUPER_ADMIN' AND u.status = 'ACTIVE'`
        );
        if (Number(superCount?.cnt || 0) <= 1) {
          res.status(400).json({ error: 'Cannot remove SUPER_ADMIN from the sole remaining active Proprietor / System Owner.' });
          return;
        }
      }

      await runInTransaction(async (tx) => {
        await tx.execute('DELETE FROM user_roles WHERE user_id = $1', [targetUserId]);
        for (const rCode of parsed.data.roles) {
          const rRow = await tx.queryOne<{ id: number }>('SELECT id FROM roles WHERE code = $1', [rCode]);
          if (rRow) {
            await tx.execute('INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)', [
              targetUserId,
              Number(rRow.id),
            ]);
          }
        }
      });

      await revokeAllUserSessions(targetUserId);

      await writeAuditLog({
        actorUserId: req.user!.id,
        actorName: req.user!.fullName,
        action: 'USER_ROLES_UPDATED',
        entityType: 'user',
        entityId: targetUserId,
        previousValue: prevRoleList.join(','),
        newValue: parsed.data.roles.join(','),
        reason: parsed.data.reason,
      });

      res.json({ message: 'User roles updated and active sessions refreshed.' });
    } catch (err) {
      sendErrorResponse(res, err, req.requestId);
    }
  }
);

staffAdminRouter.post(
  '/admin/users/:id/overrides',
  authenticateMiddleware,
  requirePermission('user.manage'),
  async (req: AuthenticatedRequest, res) => {
    const parsed = permissionOverrideSchema.safeParse(req.body);
    if (!parsed.success) {
      const formatted = formatZodFieldErrors(parsed.error);
      res.status(400).json({ error: formatted.message, code: 'VALIDATION_ERROR', fields: formatted.fields });
      return;
    }

    try {
      const targetUserId = parsePositiveIntId(req.params.id, 'user ID');
      if (targetUserId === req.user!.id) {
        res.status(403).json({ error: 'Self-permission override is forbidden.' });
        return;
      }

      const perm = await db.queryOne<{ id: number }>('SELECT id FROM permissions WHERE code = $1', [
        parsed.data.permissionCode,
      ]);
      if (!perm) {
        res.status(404).json({ error: 'Permission code not found.' });
        return;
      }

      if (parsed.data.effect === 'CLEAR') {
        await db.execute(
          'DELETE FROM user_permission_overrides WHERE user_id = $1 AND permission_id = $2',
          [targetUserId, Number(perm.id)]
        );
      } else {
        await db.execute(
          `INSERT INTO user_permission_overrides (user_id, permission_id, effect, reason, granted_by, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (user_id, permission_id)
           DO UPDATE SET effect = EXCLUDED.effect, reason = EXCLUDED.reason, granted_by = EXCLUDED.granted_by, expires_at = EXCLUDED.expires_at, created_at = NOW()`,
          [
            targetUserId,
            Number(perm.id),
            parsed.data.effect,
            parsed.data.reason,
            req.user!.id,
            parsed.data.expiresAt || null,
          ]
        );
      }

      await writeAuditLog({
        actorUserId: req.user!.id,
        actorName: req.user!.fullName,
        action: `USER_PERMISSION_OVERRIDE_${parsed.data.effect}`,
        entityType: 'user',
        entityId: targetUserId,
        fieldChanged: parsed.data.permissionCode,
        newValue: parsed.data.effect,
        reason: parsed.data.reason,
      });

      res.json({ message: 'Permission override recorded in audit trail.' });
    } catch (err) {
      sendErrorResponse(res, err, req.requestId);
    }
  }
);

staffAdminRouter.patch(
  '/admin/users/:id/status',
  authenticateMiddleware,
  requirePermission('user.manage'),
  async (req: AuthenticatedRequest, res) => {
    const parsed = updateUserStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      const formatted = formatZodFieldErrors(parsed.error);
      res.status(400).json({ error: formatted.message, code: 'VALIDATION_ERROR', fields: formatted.fields });
      return;
    }

    try {
      const targetUserId = parsePositiveIntId(req.params.id, 'user ID');
      if (targetUserId === req.user!.id && parsed.data.status !== 'ACTIVE') {
        res.status(403).json({ error: 'You cannot suspend or archive your own active administrator account.' });
        return;
      }

      const existing = await db.queryOne<{ status: string }>('SELECT status FROM users WHERE id = $1', [targetUserId]);
      if (!existing) {
        res.status(404).json({ error: 'User account not found.' });
        return;
      }

      await db.execute('UPDATE users SET status = $1, updated_at = NOW() WHERE id = $2', [
        parsed.data.status,
        targetUserId,
      ]);

      if (parsed.data.status !== 'ACTIVE') {
        await revokeAllUserSessions(targetUserId);
        await db.execute(
          `UPDATE staff_profiles SET employment_status = CASE WHEN $1 = 'ARCHIVED' THEN 'ARCHIVED' ELSE 'ON_LEAVE' END WHERE user_id = $2`,
          [parsed.data.status, targetUserId]
        );
      } else {
        await db.execute(`UPDATE staff_profiles SET employment_status = 'ACTIVE' WHERE user_id = $1`, [targetUserId]);
      }

      await writeAuditLog({
        actorUserId: req.user!.id,
        actorName: req.user!.fullName,
        action: 'USER_ACCOUNT_STATUS_CHANGED',
        entityType: 'user',
        entityId: targetUserId,
        previousValue: existing.status,
        newValue: parsed.data.status,
        reason: parsed.data.reason,
      });

      res.json({ message: `User status updated to ${parsed.data.status}.` });
    } catch (err) {
      sendErrorResponse(res, err, req.requestId);
    }
  }
);
