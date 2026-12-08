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

describe('Vercel Serverless App Factory', () => {
  it('constructs Express application cleanly with serverless options enabled', () => {
    const app = createApp({ ensureDbOnRequest: true });
    assert.equal(typeof app, 'function');
  });
});
