import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_ROLE_PERMISSIONS,
  canAccessStaffWorkspace,
  getPrimaryRoleTitle,
  getVisibleStaffTabs,
  hasFinancialAccess,
  isPureTeacher,
} from '../shared/permissions.ts';
import {
  applicationDraftSchema,
  genderSchema,
  timetableSlotSchema,
} from '../shared/contracts.ts';
import { AppError, parsePositiveIntId } from '../server/lib/errors.ts';
import {
  canAccessStudent,
  canDownloadTimetable,
  hasAcademicOversightPrivilege,
  hasFinancialPrivilege,
} from '../server/lib/authorization.ts';
import { db } from '../server/db/supabase.ts';

describe('Role Separation & RBAC Policies', () => {
  it('excludes all financial permissions from SCHOOL_ADMIN (Principal)', () => {
    const schoolAdminPerms = DEFAULT_ROLE_PERMISSIONS.SCHOOL_ADMIN;
    assert.equal(schoolAdminPerms.includes('payment.read'), false);
    assert.equal(schoolAdminPerms.includes('payment.reconcile'), false);
    assert.equal(schoolAdminPerms.includes('finance.summary.read'), false);
    assert.equal(schoolAdminPerms.includes('user.manage'), false);

    const principal = {
      roles: ['SCHOOL_ADMIN'],
      permissions: [...schoolAdminPerms],
    };
    assert.equal(hasFinancialAccess(principal), false);
    assert.equal(hasVisibleFinanceTab(principal), false);
    assert.equal(getVisibleStaffTabs(principal).includes('FINANCE'), false);
    assert.equal(getVisibleStaffTabs(principal).includes('USERS'), false);
    assert.equal(getPrimaryRoleTitle(principal), 'Principal & Head of School');
  });

  it('grants FINANCE_OFFICER dedicated bursary access without academic result moderation', () => {
    const financePerms = DEFAULT_ROLE_PERMISSIONS.FINANCE_OFFICER;
    assert.equal(financePerms.includes('payment.read'), true);
    assert.equal(financePerms.includes('payment.reconcile'), true);
    assert.equal(financePerms.includes('result.approve'), false);
    assert.equal(financePerms.includes('result.publish'), false);
    assert.equal(financePerms.includes('user.manage'), false);

    const bursar = {
      roles: ['FINANCE_OFFICER'],
      permissions: [...financePerms],
    };
    assert.equal(hasFinancialAccess(bursar), true);
    assert.deepEqual(getVisibleStaffTabs(bursar), ['OVERVIEW', 'FINANCE']);
    assert.equal(getPrimaryRoleTitle(bursar), 'School Bursar & Finance Officer');
  });

  it('separates SUPER_ADMIN Proprietor with full governance including USERS and FINANCE', () => {
    const proprietor = {
      roles: ['SUPER_ADMIN'],
      permissions: [...DEFAULT_ROLE_PERMISSIONS.SUPER_ADMIN],
    };
    const tabs = getVisibleStaffTabs(proprietor);
    assert.equal(canAccessStaffWorkspace(proprietor), true);
    assert.equal(tabs.includes('USERS'), true);
    assert.equal(tabs.includes('FINANCE'), true);
    assert.equal(tabs.includes('ACADEMICS'), true);
    assert.equal(getPrimaryRoleTitle(proprietor), 'Proprietor / System Owner');
  });

  it('identifies pure TEACHER accounts and excludes admin tabs', () => {
    const teacher = {
      roles: ['TEACHER'],
      permissions: [...DEFAULT_ROLE_PERMISSIONS.TEACHER],
    };
    assert.equal(isPureTeacher(teacher), true);
    assert.equal(hasFinancialAccess(teacher), false);
    assert.deepEqual(getVisibleStaffTabs(teacher), ['OVERVIEW', 'TEACHER']);

    const vpAndTeacher = {
      roles: ['ACADEMIC_ADMIN', 'TEACHER'],
      permissions: [...DEFAULT_ROLE_PERMISSIONS.ACADEMIC_ADMIN],
    };
    assert.equal(isPureTeacher(vpAndTeacher), false);
    assert.equal(getVisibleStaffTabs(vpAndTeacher).includes('ACADEMICS'), true);
  });

  it('enforces server authorization boundary for SCHOOL_ADMIN vs FINANCE_OFFICER and scoped teachers', async () => {
    const schoolAdminUser = {
      id: 2,
      email: 'principal@lagosheritage.edu.ng',
      username: 'principal',
      phone: null,
      fullName: 'Dr. Folake Adeyemi',
      roles: ['SCHOOL_ADMIN'],
      permissions: [...DEFAULT_ROLE_PERMISSIONS.SCHOOL_ADMIN],
    };
    const queryOneMock = mock.method(db, 'queryOne', async () => null);
    try {
      assert.equal(hasFinancialPrivilege(schoolAdminUser), false);
      assert.equal(hasAcademicOversightPrivilege(schoolAdminUser), true);
      assert.equal(await canAccessStudent(schoolAdminUser, 10, { requireFinancial: true }), false);

      const teacherUser = {
        id: 14,
        email: 'teacher@lagosheritage.edu.ng',
        username: 'tunde.balogun',
        phone: null,
        fullName: 'Mr. Tunde Balogun',
        roles: ['TEACHER'],
        permissions: [...DEFAULT_ROLE_PERMISSIONS.TEACHER],
      };
      // Teacher NEVER gets financial access and cannot access unassigned students or other teachers' timetables
      assert.equal(await canAccessStudent(teacherUser, 99, { requireFinancial: true }), false);
      assert.equal(await canAccessStudent(teacherUser, 99, { requireFinancial: false }), false);
      assert.equal(await canDownloadTimetable(teacherUser, 'TEACHER', 15), false);
      assert.equal(await canDownloadTimetable(teacherUser, 'TEACHER', 14), true);
    } finally {
      queryOneMock.mock.restore();
    }
  });
});

function hasVisibleFinanceTab(user: { roles: string[]; permissions: string[] }) {
  return getVisibleStaffTabs(user).includes('FINANCE');
}

describe('Strict Gender, Timetable & Validation Contracts', () => {
  it('restricts gender strictly to Male or Female', () => {
    assert.equal(genderSchema.safeParse('Male').success, true);
    assert.equal(genderSchema.safeParse('Female').success, true);
    assert.equal(genderSchema.safeParse('Prefer not to say').success, false);
    assert.equal(genderSchema.safeParse('Other').success, false);

    const badDraft = applicationDraftSchema.safeParse({
      admissionPeriodId: 1,
      intendedClassId: 1,
      candidateFirstName: 'Chidi',
      candidateLastName: 'Okafor',
      dateOfBirth: '2014-05-12',
      gender: 'Prefer not to say',
      previousSchool: 'Corona Primary School',
      previousClass: 'Primary 6',
      homeAddress: '12 Bourdillon Road, Ikoyi, Lagos',
      guardianName: 'Ngozi Okafor',
      guardianRelationship: 'Mother',
      guardianEmail: 'ngozi@example.com',
      guardianPhone: '+2348031234567',
      emergencyContact: '+2348031234567',
    });
    assert.equal(badDraft.success, false);
  });

  it('validates timetable endTime is strictly after startTime', () => {
    const valid = timetableSlotSchema.safeParse({
      periodId: 1,
      classArmId: 1,
      subjectId: 2,
      teacherUserId: 14,
      dayOfWeek: 'Monday',
      periodNumber: 1,
      startTime: '08:00',
      endTime: '08:45',
      venue: 'Room 101',
    });
    assert.equal(valid.success, true);

    const invalid = timetableSlotSchema.safeParse({
      periodId: 1,
      classArmId: 1,
      subjectId: 2,
      teacherUserId: 14,
      dayOfWeek: 'Monday',
      periodNumber: 1,
      startTime: '09:00',
      endTime: '08:45',
      venue: 'Room 101',
    });
    assert.equal(invalid.success, false);
  });

  it('rejects non-positive record IDs via parsePositiveIntId', () => {
    assert.equal(parsePositiveIntId('42', 'student ID'), 42);
    assert.throws(() => parsePositiveIntId('0', 'student ID'), AppError);
    assert.throws(() => parsePositiveIntId('-5', 'student ID'), AppError);
    assert.throws(() => parsePositiveIntId('abc', 'student ID'), AppError);
  });
});
