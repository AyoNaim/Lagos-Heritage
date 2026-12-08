import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../server/db/supabase.ts';
import { generateTimetablePdf } from '../server/services/pdf/generator.ts';
import { bulkResultScoreEntrySchema } from '../shared/contracts.ts';
import { createApp } from '../server/app.ts';

describe('Timetable PDF Generation & Bulk Scores', () => {
  it('generates valid PDF buffers for both TEACHER and CLASS_ARM timetables', async () => {
    const queryOneMock = mock.method(db, 'queryOne', async (sql: string) => {
      if (sql.includes('FROM school_settings')) {
        return {
          school_name: 'Lagos Heritage College',
          motto: 'Integrity, Scholarship, Service',
          address: '24 Admiralty Way, Lekki Phase 1',
          city: 'Lagos',
          phone: '+234 800 555 0199',
          email: 'info@lagosheritage.edu.ng',
        };
      }
      if (sql.includes('FROM academic_periods')) {
        return { id: 1, name: 'First Term', session_name: '2026/2027' };
      }
      if (sql.includes('FROM users u')) {
        return { full_name: 'Mr. Tunde Balogun', staff_code: 'LHC-TCH-014', department: 'Sciences' };
      }
      if (sql.includes('FROM class_arms ca')) {
        return { class_name: 'JSS 1', arm_name: 'A', form_teacher: 'Mr. Tunde Balogun' };
      }
      return null;
    });

    const queryMock = mock.method(db, 'query', async () => [
      {
        period_number: 1,
        day_of_week: 'Monday',
        start_time: '08:00',
        end_time: '08:45',
        venue: 'Science Block 1',
        subject_name: 'Mathematics',
        subject_code: 'MTH',
        class_name: 'JSS 1',
        arm_name: 'A',
        teacher_name: 'Mr. Tunde Balogun',
      },
      {
        period_number: 2,
        day_of_week: 'Wednesday',
        start_time: '08:45',
        end_time: '09:30',
        venue: 'Lab B',
        subject_name: 'Basic Science',
        subject_code: 'BSC',
        class_name: 'JSS 1',
        arm_name: 'A',
        teacher_name: 'Mr. Tunde Balogun',
      },
    ]);

    try {
      const teacherPdf = await generateTimetablePdf({ mode: 'TEACHER', targetId: 14 });
      assert.equal(teacherPdf.subarray(0, 5).toString('utf8'), '%PDF-');
      assert.ok(teacherPdf.length > 500);

      const classPdf = await generateTimetablePdf({ mode: 'CLASS_ARM', targetId: 1 });
      assert.equal(classPdf.subarray(0, 5).toString('utf8'), '%PDF-');
      assert.ok(classPdf.length > 500);
    } finally {
      queryOneMock.mock.restore();
      queryMock.mock.restore();
    }
  });

  it('validates bulk result score entries and rejects out-of-range marks', () => {
    const validBulk = bulkResultScoreEntrySchema.safeParse({
      classArmId: 1,
      subjectId: 3,
      periodId: 1,
      submitForReview: true,
      entries: [
        { studentId: 10, scores: { CA1: 18, CA2: 19, EXAM: 52 }, subjectRemark: 'Strong analytical grasp.' },
        { studentId: 11, scores: { CA1: 14, CA2: 15, EXAM: 45 } },
      ],
    });
    assert.equal(validBulk.success, true);

    const invalidBulk = bulkResultScoreEntrySchema.safeParse({
      classArmId: 1,
      subjectId: 3,
      periodId: 1,
      entries: [{ studentId: 10, scores: { CA1: 120 } }],
    });
    assert.equal(invalidBulk.success, false);
  });
});

describe('Vercel Serverless App Factory & Admin Academics Route', () => {
  it('constructs Express application cleanly with serverless options enabled', () => {
    const app = createApp({ ensureDbOnRequest: true });
    assert.equal(typeof app, 'function');
  });

  it('serves GET /api/admin/academics without ambiguous SQL ORDER BY columns and falls back if view is missing', async () => {
    const prevDbUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/lagos_heritage_test';
    const executedSql: string[] = [];

    const queryOneMock = mock.method(db, 'queryOne', async (sql: string) => {
      executedSql.push(sql);
      if (sql.includes('FROM sessions')) {
        return { user_id: 2, expires_at: new Date(Date.now() + 60_000).toISOString(), revoked: false };
      }
      if (sql.includes('FROM users WHERE id =')) {
        return {
          id: 2,
          email: 'academic@lagosheritage.edu.ng',
          username: 'academic_admin',
          full_name: 'Academic Admin',
          phone: null,
          status: 'ACTIVE',
        };
      }
      if (sql.includes('FROM school_settings')) {
        return { id: 1, academic_period_label: 'Term', allow_submit_before_fee: false, allow_part_payment: true };
      }
      return null;
    });

    const queryMock = mock.method(db, 'query', async (sql: string) => {
      executedSql.push(sql);
      if (sql.includes('FROM roles r')) {
        return [{ code: 'ACADEMIC_ADMIN' }];
      }
      if (sql.includes('FROM permissions p')) {
        return [{ code: 'timetable.manage' }, { code: 'settings.manage' }, { code: 'result.approve' }];
      }
      if (sql.includes('FROM user_permission_overrides')) {
        return [];
      }
      if (sql.includes('FROM v_class_populations')) {
        const err = new Error('relation "v_class_populations" does not exist') as Error & { code: string };
        err.code = '42P01';
        throw err;
      }
      if (sql.includes('FROM classes c') && sql.includes('JOIN class_arms ca')) {
        return [{ class_id: 1, class_name: 'JSS 1', class_arm_id: 1, arm_name: 'A', active_population: 0 }];
      }
      if (sql.includes('FROM grading_scales')) {
        assert.equal(sql.includes('SELECT *'), false, 'grading_scales query must not mix SELECT * with aliased min_score');
        return [{ id: 1, grade: 'A1', min_score: 75, max_score: 100, remark: 'Excellent' }];
      }
      if (sql.includes('FROM assessment_components')) {
        assert.equal(sql.includes('SELECT *'), false, 'assessment_components query must select explicit columns');
        return [{ id: 1, name: 'Exam', code: 'EXAM', max_score: 60, sort_order: 4, is_exam: true, is_active: true }];
      }
      return [];
    });

    const app = createApp({ ensureDbOnRequest: false });
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const address = server.address() as import('node:net').AddressInfo;
      const response = await fetch(`http://127.0.0.1:${address.port}/api/admin/academics`, {
        headers: { Authorization: 'Bearer test-academic-token' },
      });
      assert.equal(response.status, 200);
      const body = (await response.json()) as Record<string, unknown>;
      assert.ok(body.settings);
      assert.ok(Array.isArray(body.classArms) && body.classArms.length === 1);
      assert.ok(Array.isArray(body.gradingScales) && body.gradingScales.length === 1);
      assert.ok(Array.isArray(body.components) && body.components.length === 1);
      assert.ok(executedSql.some((s) => s.includes('FROM grading_scales')));
    } finally {
      server.close();
      queryOneMock.mock.restore();
      queryMock.mock.restore();
      if (prevDbUrl === undefined) {
        delete process.env.DATABASE_URL;
      } else {
        process.env.DATABASE_URL = prevDbUrl;
      }
    }
  });

  it('normalizes BIGINT string IDs in GET /api/teacher/workspace and accepts coerced IDs in POST /api/teacher/scores', async () => {
    const prevDbUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/lagos_heritage_test';

    const queryOneMock = mock.method(db, 'queryOne', async (sql: string) => {
      if (sql.includes('FROM sessions')) {
        return { user_id: 7, expires_at: new Date(Date.now() + 60_000).toISOString(), revoked: false };
      }
      if (sql.includes('FROM users WHERE id =')) {
        return {
          id: '7',
          email: 'teacher@lagosheritage.edu.ng',
          username: 'teacher',
          full_name: 'Mr. Tunde Balogun',
          phone: null,
          status: 'ACTIVE',
        };
      }
      if (sql.includes('FROM academic_periods')) {
        return { id: '1', name: 'First Term', session_name: '2026/2027' };
      }
      if (sql.includes('FROM teacher_assignments')) {
        return { id: '10' };
      }
      if (sql.includes('FROM student_enrollments')) {
        return { id: '100' };
      }
      return null;
    });

    const queryMock = mock.method(db, 'query', async (sql: string) => {
      if (sql.includes('FROM roles r')) {
        return [{ code: 'TEACHER' }];
      }
      if (sql.includes('FROM permissions p')) {
        return [{ code: 'student.read' }, { code: 'result.enter' }, { code: 'attendance.manage' }];
      }
      if (sql.includes('FROM user_permission_overrides')) {
        return [];
      }
      if (sql.includes('FROM teacher_assignments ta')) {
        return [{ id: '10', teacher_user_id: '7', class_arm_id: '2', subject_id: '5', academic_period_id: '1' }];
      }
      if (sql.includes('FROM class_arms ca')) {
        return [{ id: '2', arm_name: 'A', class_name: 'JSS 1' }];
      }
      if (sql.includes('FROM assessment_components')) {
        return [{ id: '1', code: 'CA1', name: 'First CA', max_score: 15, sort_order: 1, is_exam: false }];
      }
      if (sql.includes('FROM student_enrollments se')) {
        return [{ id: '12', admission_number: 'LHC/001', first_name: 'Ada', last_name: 'Obi', class_arm_id: '2' }];
      }
      return [];
    });

    const app = createApp({ ensureDbOnRequest: false });
    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const address = server.address() as import('node:net').AddressInfo;
      const wsRes = await fetch(`http://127.0.0.1:${address.port}/api/teacher/workspace`, {
        headers: { Authorization: 'Bearer test-teacher-token' },
      });
      assert.equal(wsRes.status, 200);
      const ws = (await wsRes.json()) as {
        activePeriod: { id: unknown };
        teacherAssignments: Array<{ id: unknown; class_arm_id: unknown; subject_id: unknown }>;
        components: Array<{ id: unknown }>;
        students: Array<{ id: unknown; class_arm_id: unknown }>;
      };
      assert.equal(typeof ws.activePeriod.id, 'number');
      assert.equal(typeof ws.teacherAssignments[0].class_arm_id, 'number');
      assert.equal(typeof ws.components[0].id, 'number');
      assert.equal(typeof ws.students[0].id, 'number');

      // Also verify POST /api/teacher/scores accepts PostgreSQL BIGINT-string IDs past Zod validation
      const scoreRes = await fetch(`http://127.0.0.1:${address.port}/api/teacher/scores`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer test-teacher-token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          studentId: '12',
          classArmId: '2',
          subjectId: '5',
          scores: [{ componentId: '1', score: 99 }],
          submitForReview: true,
        }),
      });
      const scoreBody = (await scoreRes.json()) as { error?: string };
      assert.equal(scoreRes.status, 400);
      // Should fail on business max_score check (99 > 15), NOT on Zod "Invalid score submission."
      assert.match(scoreBody.error || '', /exceeds configured maximum/);
    } finally {
      server.close();
      queryOneMock.mock.restore();
      queryMock.mock.restore();
      if (prevDbUrl === undefined) {
        delete process.env.DATABASE_URL;
      } else {
        process.env.DATABASE_URL = prevDbUrl;
      }
    }
  });
});
