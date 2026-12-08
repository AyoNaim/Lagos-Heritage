import { Router } from 'express';
import { z } from 'zod';
import { positiveIntId } from '../../shared/contracts.ts';
import { db } from '../db/supabase.ts';
import { authenticateMiddleware, type AuthenticatedRequest, writeAuditLog } from '../lib/security.ts';
import { invoiceService } from '../services/payments/invoice-service.ts';
import { centralPaymentService } from '../services/payments/payment-service.ts';

export const portalRouter = Router();

async function getLinkedChildrenForUser(userId: number) {
  return db.query<Record<string, unknown>>(
    `SELECT s.*, sg.relationship_type, sg.is_primary, sg.is_financial_contact, sg.is_academic_contact, sg.can_view_results,
            c.name as class_name, ca.arm_name, ca.id as class_arm_id,
            ap.name as period_name, ac.name as session_name
     FROM guardians g
     JOIN student_guardians sg ON sg.guardian_id = g.id AND sg.verified_by_school = TRUE
     JOIN students s ON s.id = sg.student_id
     LEFT JOIN student_enrollments se ON se.student_id = s.id AND se.academic_period_id = (SELECT id FROM academic_periods WHERE is_active = TRUE LIMIT 1)
     LEFT JOIN class_arms ca ON ca.id = se.class_arm_id
     LEFT JOIN classes c ON c.id = ca.class_id
     LEFT JOIN academic_periods ap ON ap.id = se.academic_period_id
     LEFT JOIN academic_sessions ac ON ac.id = ap.session_id
     WHERE g.user_id = $1
     ORDER BY sg.is_primary DESC, s.first_name ASC`,
    [userId]
  );
}

async function getOwnStudentRecord(userId: number) {
  return db.queryOne<Record<string, unknown>>(
    `SELECT s.*, c.name as class_name, ca.arm_name, ca.id as class_arm_id,
            ap.name as period_name, ac.name as session_name
     FROM students s
     LEFT JOIN student_enrollments se ON se.student_id = s.id AND se.academic_period_id = (SELECT id FROM academic_periods WHERE is_active = TRUE LIMIT 1)
     LEFT JOIN class_arms ca ON ca.id = se.class_arm_id
     LEFT JOIN classes c ON c.id = ca.class_id
     LEFT JOIN academic_periods ap ON ap.id = se.academic_period_id
     LEFT JOIN academic_sessions ac ON ac.id = ap.session_id
     WHERE s.user_id = $1`,
    [userId]
  );
}

portalRouter.get('/context', authenticateMiddleware, async (req: AuthenticatedRequest, res) => {
  const user = req.user!;
  const isGuardian = user.roles.includes('GUARDIAN');
  const isStudent = user.roles.includes('STUDENT');

  try {
    const [linkedChildren, ownStudent, activePeriod, announcements, events, notifications] = await Promise.all([
      isGuardian ? getLinkedChildrenForUser(user.id) : Promise.resolve([]),
      isStudent ? getOwnStudentRecord(user.id) : Promise.resolve(null),
      db.queryOne<Record<string, unknown>>(
        `SELECT ap.*, ac.name as session_name
         FROM academic_periods ap JOIN academic_sessions ac ON ac.id = ap.session_id
         WHERE ap.is_active = TRUE LIMIT 1`
      ),
      db.query(
        `SELECT id, title, summary, body, category, audience, published_at
         FROM announcements
         WHERE status = 'PUBLISHED' AND audience = ANY($1::text[])
         ORDER BY published_at DESC LIMIT 10`,
        [['ALL', 'PUBLIC', isGuardian ? 'GUARDIANS' : 'STUDENTS']]
      ),
      db.query("SELECT * FROM events WHERE status = 'PUBLISHED' ORDER BY event_date ASC LIMIT 8"),
      db.query('SELECT * FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20', [user.id]),
    ]);

    const requestedStudentId = Number(req.query.studentId || 0);
    let activeStudent: Record<string, unknown> | null = null;
    let guardianAccess: Record<string, unknown> | null = null;

    if (ownStudent) {
      activeStudent = ownStudent;
    } else if (linkedChildren.length > 0) {
      activeStudent = linkedChildren.find((c) => Number(c.id) === requestedStudentId) || linkedChildren[0];
      guardianAccess = {
        relationshipType: activeStudent.relationship_type,
        isPrimary: Boolean(activeStudent.is_primary),
        isFinancialContact: Boolean(activeStudent.is_financial_contact),
        isAcademicContact: Boolean(activeStudent.is_academic_contact),
        canViewResults: Boolean(activeStudent.can_view_results),
      };
    }

    if (!activeStudent) {
      res.json({
        mode: user.roles.includes('APPLICANT') ? 'APPLICANT' : 'UNLINKED',
        linkedChildren: [],
        activeStudent: null,
        guardianAccess: null,
        activePeriod,
        announcements,
        events,
        notifications,
      });
      return;
    }

    const studentId = Number(activeStudent.id);
    const classArmId = Number(activeStudent.class_arm_id || 0);
    const activePeriodId = Number(activePeriod?.id || 0);

    const canSeeResults = !guardianAccess || Boolean(guardianAccess.canViewResults);
    const canSeeFinance = !guardianAccess || Boolean(guardianAccess.isFinancialContact);

    if (canSeeFinance) {
      await invoiceService.ensureStudentInvoices(studentId);
    }

    const [
      resultsRaw,
      attendanceRecords,
      attendanceSummary,
      timetable,
      assignments,
      feeObligations,
      invoices,
      payments,
      paymentConfig,
      guardians,
      correctionRequests,
      messageThreadsRaw,
      classTeachers,
    ] = await Promise.all([
      canSeeResults
        ? db.query<Record<string, unknown>>(
            `SELECT r.*, ap.name as period_name, ac.name as session_name, c.name as class_name, ca.arm_name
             FROM results r
             JOIN academic_periods ap ON ap.id = r.academic_period_id
             JOIN academic_sessions ac ON ac.id = ap.session_id
             JOIN class_arms ca ON ca.id = r.class_arm_id
             JOIN classes c ON c.id = ca.class_id
             WHERE r.student_id = $1 AND r.status IN ('PUBLISHED', 'LOCKED')
             ORDER BY ac.name DESC, ap.sequence_order DESC`,
            [studentId]
          )
        : Promise.resolve([]),
      db.query(
        `SELECT attendance_date::TEXT as attendance_date, status, note
         FROM attendance_records
         WHERE student_id = $1 AND academic_period_id = $2
         ORDER BY attendance_date DESC LIMIT 30`,
        [studentId, activePeriodId]
      ),
      db.queryOne(
        `SELECT
           SUM(CASE WHEN status = 'PRESENT' THEN 1 ELSE 0 END)::INTEGER as present,
           SUM(CASE WHEN status = 'LATE' THEN 1 ELSE 0 END)::INTEGER as late,
           SUM(CASE WHEN status = 'ABSENT' THEN 1 ELSE 0 END)::INTEGER as absent,
           SUM(CASE WHEN status = 'EXCUSED' THEN 1 ELSE 0 END)::INTEGER as excused,
           COUNT(*)::INTEGER as total
         FROM attendance_records WHERE student_id = $1 AND academic_period_id = $2`,
        [studentId, activePeriodId]
      ),
      classArmId
        ? db.query(
            `SELECT t.*, sub.name as subject_name, sub.code as subject_code, u.full_name as teacher_name
             FROM timetables t
             JOIN subjects sub ON sub.id = t.subject_id
             JOIN users u ON u.id = t.teacher_user_id
             WHERE t.class_arm_id = $1 AND t.academic_period_id = $2
             ORDER BY CASE day_of_week
               WHEN 'Monday' THEN 1 WHEN 'Tuesday' THEN 2 WHEN 'Wednesday' THEN 3 WHEN 'Thursday' THEN 4 ELSE 5 END,
               t.period_number ASC`,
            [classArmId, activePeriodId]
          )
        : Promise.resolve([]),
      classArmId
        ? db.query(
            `SELECT a.*, a.due_date::TEXT as due_date, sub.name as subject_name, u.full_name as teacher_name,
                    subm.id as submission_id, subm.submission_text, subm.score::FLOAT8 as submission_score,
                    subm.teacher_feedback, subm.status as submission_status, subm.submitted_at
             FROM assignments a
             JOIN subjects sub ON sub.id = a.subject_id
             JOIN users u ON u.id = a.teacher_user_id
             LEFT JOIN assignment_submissions subm ON subm.assignment_id = a.id AND subm.student_id = $1
             WHERE a.class_arm_id = $2 AND a.academic_period_id = $3
             ORDER BY a.due_date ASC`,
            [studentId, classArmId, activePeriodId]
          )
        : Promise.resolve([]),
      canSeeFinance
        ? db.query(
            `SELECT o.*, o.original_amount::FLOAT8 as original_amount, o.amount_due::FLOAT8 as amount_due,
                    o.discount_amount::FLOAT8 as discount_amount, o.adjustment_amount::FLOAT8 as adjustment_amount,
                    o.amount_paid::FLOAT8 as amount_paid, o.due_date::TEXT as due_date,
                    fc.name as category_name, ap.name as period_name, ac.name as session_name
             FROM student_fee_obligations o
             JOIN fee_categories fc ON fc.id = o.fee_category_id
             JOIN academic_periods ap ON ap.id = o.academic_period_id
             JOIN academic_sessions ac ON ac.id = ap.session_id
             WHERE o.student_id = $1
             ORDER BY o.due_date ASC`,
            [studentId]
          )
        : Promise.resolve([]),
      canSeeFinance
        ? db.query(
            `SELECT inv.id, inv.invoice_number, inv.fee_obligation_id, inv.fee_category, inv.invoice_type, inv.description,
                    inv.subtotal::FLOAT8 as subtotal, inv.discount::FLOAT8 as discount, inv.adjustment_amount::FLOAT8 as adjustment_amount,
                    inv.total_amount::FLOAT8 as total_amount, inv.amount_paid::FLOAT8 as amount_paid,
                    inv.currency, inv.issued_at, inv.due_at, inv.status,
                    ap.name as period_name, ac.name as session_name,
                    pa.id as active_attempt_id, pa.internal_transaction_reference as active_internal_ref,
                    pa.remita_rrr as active_rrr, pa.status as active_attempt_status,
                    pa.checkout_mode, pa.rrr_expires_at,
                    rc.id as latest_receipt_id, rc.receipt_number as latest_receipt_number
             FROM invoices inv
             LEFT JOIN academic_periods ap ON ap.id = inv.academic_period_id
             LEFT JOIN academic_sessions ac ON ac.id = inv.academic_session_id
             LEFT JOIN LATERAL (
               SELECT * FROM payment_attempts pa2 WHERE pa2.invoice_id = inv.id ORDER BY pa2.created_at DESC LIMIT 1
             ) pa ON TRUE
             LEFT JOIN LATERAL (
               SELECT id, receipt_number FROM receipts r2 WHERE r2.invoice_id = inv.id ORDER BY r2.issued_at DESC LIMIT 1
             ) rc ON TRUE
             WHERE inv.student_id = $1
             ORDER BY inv.due_at ASC`,
            [studentId]
          )
        : Promise.resolve([]),
      canSeeFinance
        ? db.query(
            `SELECT pt.*, pt.amount::FLOAT8 as amount, rc.id as receipt_id, rc.receipt_number,
                    inv.invoice_number, inv.id as invoice_id, ap.name as period_name, ac.name as session_name
             FROM payment_transactions pt
             LEFT JOIN LATERAL (
               SELECT id, receipt_number FROM receipts r WHERE r.transaction_id = pt.id OR r.internal_ref = pt.internal_ref ORDER BY r.issued_at DESC LIMIT 1
             ) rc ON TRUE
             LEFT JOIN payment_attempts pa ON pa.internal_transaction_reference = pt.internal_ref
             LEFT JOIN invoices inv ON inv.id = pa.invoice_id
             LEFT JOIN academic_periods ap ON ap.id = inv.academic_period_id
             LEFT JOIN academic_sessions ac ON ac.id = inv.academic_session_id
             WHERE pt.student_id = $1
             ORDER BY pt.created_at DESC`,
            [studentId]
          )
        : Promise.resolve([]),
      canSeeFinance ? centralPaymentService.getSafeGatewayConfigStatus() : Promise.resolve(null),
      db.query(
        `SELECT u.full_name, u.email, u.phone, sg.relationship_type, sg.is_primary, sg.is_financial_contact
         FROM student_guardians sg
         JOIN guardians g ON g.id = sg.guardian_id
         JOIN users u ON u.id = g.user_id
         WHERE sg.student_id = $1`,
        [studentId]
      ),
      db.query('SELECT * FROM profile_correction_requests WHERE student_id = $1 ORDER BY created_at DESC LIMIT 10', [
        studentId,
      ]),
      isGuardian
        ? db.query<Record<string, unknown>>(
            `SELECT mt.*, u.full_name as staff_name
             FROM message_threads mt
             JOIN users u ON u.id = mt.staff_user_id
             WHERE mt.student_id = $1 AND mt.guardian_user_id = $2
             ORDER BY mt.updated_at DESC`,
            [studentId, user.id]
          )
        : Promise.resolve([]),
      classArmId
        ? db.query(
            `SELECT DISTINCT u.id, u.full_name, sub.name as subject_name
             FROM teacher_assignments ta
             JOIN users u ON u.id = ta.teacher_user_id
             JOIN subjects sub ON sub.id = ta.subject_id
             WHERE ta.class_arm_id = $1`,
            [classArmId]
          )
        : Promise.resolve([]),
    ]);

    // Batch-fetch subjects and component scores for published results (no N+1)
    let results: Array<Record<string, unknown>> = [];
    if (resultsRaw.length > 0) {
      const rIds = resultsRaw.map((r) => Number(r.id));
      const allSubjects = await db.query<Record<string, unknown>>(
        `SELECT rs.*, rs.total_score::FLOAT8 as total_score, sub.name as subject_name, sub.code as subject_code
         FROM result_subjects rs
         JOIN subjects sub ON sub.id = rs.subject_id
         WHERE rs.result_id = ANY($1::bigint[]) ORDER BY sub.name ASC`,
        [rIds]
      );
      const rsIds = allSubjects.map((s) => Number(s.id));
      const allComponents =
        rsIds.length > 0
          ? await db.query<Record<string, unknown>>(
              `SELECT asc_sc.result_subject_id, asc_sc.score::FLOAT8 as score, acmp.name, acmp.code, acmp.max_score::FLOAT8 as max_score
               FROM assessment_scores asc_sc
               JOIN assessment_components acmp ON acmp.id = asc_sc.component_id
               WHERE asc_sc.result_subject_id = ANY($1::bigint[])
               ORDER BY acmp.sort_order ASC`,
              [rsIds]
            )
          : [];

      const compByRs = new Map<number, Array<Record<string, unknown>>>();
      for (const c of allComponents) {
        const key = Number(c.result_subject_id);
        if (!compByRs.has(key)) compByRs.set(key, []);
        compByRs.get(key)!.push(c);
      }

      const subjByR = new Map<number, Array<Record<string, unknown>>>();
      for (const s of allSubjects) {
        const rkey = Number(s.result_id);
        if (!subjByR.has(rkey)) subjByR.set(rkey, []);
        subjByR.get(rkey)!.push({ ...s, components: compByRs.get(Number(s.id)) || [] });
      }

      results = resultsRaw.map((r) => ({ ...r, subjects: subjByR.get(Number(r.id)) || [] }));
    }

    // Batch-fetch thread messages
    let messageThreads: Array<Record<string, unknown>> = [];
    if (messageThreadsRaw.length > 0) {
      const tIds = messageThreadsRaw.map((t) => Number(t.id));
      const msgs = await db.query<Record<string, unknown>>(
        `SELECT m.*, u.full_name as sender_name
         FROM messages m JOIN users u ON u.id = m.sender_user_id
         WHERE m.thread_id = ANY($1::bigint[]) ORDER BY m.created_at ASC`,
        [tIds]
      );
      const msgMap = new Map<number, Array<Record<string, unknown>>>();
      for (const m of msgs) {
        const tid = Number(m.thread_id);
        if (!msgMap.has(tid)) msgMap.set(tid, []);
        msgMap.get(tid)!.push(m);
      }
      messageThreads = messageThreadsRaw.map((t) => ({ ...t, messages: msgMap.get(Number(t.id)) || [] }));
    }

    res.json({
      mode: isGuardian ? 'GUARDIAN' : 'STUDENT',
      linkedChildren,
      activeStudent,
      guardianAccess,
      guardians,
      activePeriod,
      results,
      attendanceSummary,
      attendanceRecords,
      timetable,
      assignments,
      feeObligations,
      invoices,
      payments,
      paymentConfig,
      correctionRequests,
      messageThreads,
      classTeachers,
      announcements,
      events,
      notifications,
    });
  } catch (err) {
    console.error('[Portal Context Error]', err);
    res.status(500).json({ error: 'Unable to load student/guardian portal context.' });
  }
});

portalRouter.post('/assignments/:id/submit', authenticateMiddleware, async (req: AuthenticatedRequest, res) => {
  const assignmentId = Number(req.params.id);
  const text = String(req.body?.submissionText || '').trim();
  if (text.length < 5) {
    res.status(400).json({ error: 'Please provide your homework response (minimum 5 characters).' });
    return;
  }

  try {
    const student = await db.queryOne<{ id: number }>('SELECT id FROM students WHERE user_id = $1', [req.user!.id]);
    if (!student) {
      res.status(403).json({ error: 'Only an enrolled student account may submit homework.' });
      return;
    }

    const assignment = await db.queryOne<{ id: number; class_arm_id: number; academic_period_id: number }>(
      'SELECT id, class_arm_id, academic_period_id FROM assignments WHERE id = $1',
      [assignmentId]
    );
    if (!assignment) {
      res.status(404).json({ error: 'Assignment not found.' });
      return;
    }

    const enrolled = await db.queryOne<{ id: number }>(
      `SELECT id FROM student_enrollments
       WHERE student_id = $1 AND class_arm_id = $2 AND academic_period_id = $3 AND status = 'ENROLLED'`,
      [Number(student.id), Number(assignment.class_arm_id), Number(assignment.academic_period_id)]
    );
    if (!enrolled) {
      res.status(403).json({ error: 'You are not enrolled in the class arm for this assignment.' });
      return;
    }

    await db.execute(
      `INSERT INTO assignment_submissions (assignment_id, student_id, submission_text, status, submitted_at)
       VALUES ($1, $2, $3, 'SUBMITTED', NOW())
       ON CONFLICT (assignment_id, student_id) DO UPDATE SET submission_text = EXCLUDED.submission_text, submitted_at = NOW()`,
      [assignmentId, Number(student.id), text]
    );

    res.json({ message: 'Assignment submitted successfully.' });
  } catch (err) {
    console.error('[Assignment Submit Error]', err);
    res.status(500).json({ error: 'Unable to submit assignment.' });
  }
});

const correctionSchema = z.object({
  studentId: positiveIntId,
  fieldName: z.enum(['Full Name', 'Date of Birth', 'Home Address', 'Guardian Contact', 'Gender']),
  proposedValue: z.string().trim().min(2).max(200),
  reason: z.string().trim().min(5).max(400),
});

portalRouter.post('/profile-corrections', authenticateMiddleware, async (req: AuthenticatedRequest, res) => {
  const parsed = correctionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please specify the field, proposed correction, and reason.' });
    return;
  }
  const { studentId, fieldName, proposedValue, reason } = parsed.data;

  if (fieldName === 'Gender' && proposedValue !== 'Male' && proposedValue !== 'Female') {
    res.status(400).json({ error: 'Gender must be Male or Female.' });
    return;
  }

  try {
    const [own, guardianLink, student] = await Promise.all([
      db.queryOne('SELECT id FROM students WHERE id = $1 AND user_id = $2', [studentId, req.user!.id]),
      db.queryOne(
        `SELECT sg.id FROM student_guardians sg
         JOIN guardians g ON g.id = sg.guardian_id
         WHERE sg.student_id = $1 AND g.user_id = $2 AND sg.verified_by_school = TRUE`,
        [studentId, req.user!.id]
      ),
      db.queryOne<Record<string, unknown>>('SELECT * FROM students WHERE id = $1', [studentId]),
    ]);

    if ((!own && !guardianLink) || !student) {
      res.status(403).json({ error: 'You are not authorised to request corrections for this student.' });
      return;
    }

    const currentMap: Record<string, string> = {
      'Full Name': `${String(student.first_name)} ${String(student.last_name)}`,
      'Date of Birth': String(student.date_of_birth),
      'Home Address': String(student.address),
      'Guardian Contact': 'See Guardian Record',
      Gender: String(student.gender),
    };

    await db.execute(
      `INSERT INTO profile_correction_requests (student_id, requested_by_user_id, field_name, current_value, proposed_value, reason)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [studentId, req.user!.id, fieldName, currentMap[fieldName] || '', proposedValue, reason]
    );

    await writeAuditLog({
      actorUserId: req.user!.id,
      actorName: req.user!.fullName,
      action: 'PROFILE_CORRECTION_REQUESTED',
      entityType: 'student',
      entityId: studentId,
      fieldChanged: fieldName,
      previousValue: currentMap[fieldName] || '',
      newValue: proposedValue,
      reason,
    });

    res.status(201).json({ message: 'Correction request submitted for Registry review.' });
  } catch (err) {
    console.error('[Profile Correction Error]', err);
    res.status(500).json({ error: 'Unable to submit correction request.' });
  }
});

portalRouter.post('/messages', authenticateMiddleware, async (req: AuthenticatedRequest, res) => {
  const threadId = Number(req.body?.threadId || 0);
  const studentId = Number(req.body?.studentId || 0);
  const staffUserId = Number(req.body?.staffUserId || 0);
  const subject = String(req.body?.subject || '').trim();
  const body = String(req.body?.body || '').trim();

  if (body.length < 2) {
    res.status(400).json({ error: 'Message body cannot be empty.' });
    return;
  }

  try {
    let resolvedThreadId = threadId;
    if (!resolvedThreadId) {
      const [guardianLink, validStaff] = await Promise.all([
        db.queryOne(
          `SELECT sg.id FROM student_guardians sg
           JOIN guardians g ON g.id = sg.guardian_id
           WHERE sg.student_id = $1 AND g.user_id = $2 AND sg.verified_by_school = TRUE`,
          [studentId, req.user!.id]
        ),
        db.queryOne(
          `SELECT u.id
           FROM users u
           JOIN user_roles ur ON ur.user_id = u.id
           JOIN roles r ON r.id = ur.role_id
           LEFT JOIN student_enrollments se ON se.student_id = $2 AND se.status = 'ENROLLED'
           LEFT JOIN teacher_assignments ta ON ta.teacher_user_id = u.id AND ta.class_arm_id = se.class_arm_id
           LEFT JOIN class_arms ca ON ca.form_teacher_id = u.id AND ca.id = se.class_arm_id
           WHERE u.id = $1
             AND u.status = 'ACTIVE'
             AND r.code IN ('TEACHER', 'ACADEMIC_ADMIN', 'SCHOOL_ADMIN', 'SUPER_ADMIN')
             AND (ta.id IS NOT NULL OR ca.id IS NOT NULL OR r.code IN ('ACADEMIC_ADMIN', 'SCHOOL_ADMIN'))
           LIMIT 1`,
          [staffUserId, studentId]
        ),
      ]);
      if (!guardianLink || !staffUserId || subject.length < 3) {
        res.status(403).json({ error: 'Only verified guardians may open a moderated thread with an assigned teacher.' });
        return;
      }
      if (!validStaff) {
        res.status(400).json({ error: 'Selected recipient is not an authorized teaching or academic staff member for this student.' });
        return;
      }
      const inserted = await db.queryOne<{ id: number }>(
        'INSERT INTO message_threads (student_id, guardian_user_id, staff_user_id, subject) VALUES ($1, $2, $3, $4) RETURNING id',
        [studentId, req.user!.id, staffUserId, subject]
      );
      resolvedThreadId = Number(inserted!.id);
    } else {
      const thread = await db.queryOne<{ guardian_user_id: number; staff_user_id: number }>(
        'SELECT guardian_user_id, staff_user_id FROM message_threads WHERE id = $1',
        [resolvedThreadId]
      );
      if (!thread || (Number(thread.guardian_user_id) !== req.user!.id && Number(thread.staff_user_id) !== req.user!.id)) {
        res.status(403).json({ error: 'You are not a participant in this message thread.' });
        return;
      }
    }

    await db.execute('INSERT INTO messages (thread_id, sender_user_id, body) VALUES ($1, $2, $3)', [
      resolvedThreadId,
      req.user!.id,
      body,
    ]);
    await db.execute('UPDATE message_threads SET updated_at = NOW() WHERE id = $1', [resolvedThreadId]);

    res.status(201).json({ threadId: resolvedThreadId, message: 'Message sent.' });
  } catch (err) {
    console.error('[Portal Message Error]', err);
    res.status(500).json({ error: 'Unable to send message.' });
  }
});

portalRouter.post('/notifications/read', authenticateMiddleware, async (req: AuthenticatedRequest, res) => {
  try {
    await db.execute('UPDATE notifications SET is_read = TRUE WHERE user_id = $1', [req.user!.id]);
    res.json({ ok: true });
  } catch (err) {
    console.error('[Notifications Read Error]', err);
    res.status(500).json({ error: 'Unable to update notification status.' });
  }
});
