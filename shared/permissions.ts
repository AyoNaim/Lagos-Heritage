export const ROLE_CODES = [
  'SUPER_ADMIN',
  'SCHOOL_ADMIN',
  'ADMISSIONS_OFFICER',
  'FINANCE_OFFICER',
  'ACADEMIC_ADMIN',
  'TEACHER',
  'STUDENT',
  'GUARDIAN',
  'APPLICANT',
] as const;

export type RoleCode = (typeof ROLE_CODES)[number];

export const STAFF_ROLE_CODES: readonly RoleCode[] = [
  'SUPER_ADMIN',
  'SCHOOL_ADMIN',
  'ACADEMIC_ADMIN',
  'FINANCE_OFFICER',
  'ADMISSIONS_OFFICER',
  'TEACHER',
] as const;

export const PERMISSION_CODES = [
  'student.read',
  'student.create',
  'student.update',
  'student.archive',
  'admission.review',
  'admission.approve',
  'admission.enrol',
  'payment.read',
  'payment.reconcile',
  'finance.summary.read',
  'result.enter',
  'result.approve',
  'result.publish',
  'result.correct',
  'result.moderate_all',
  'attendance.manage',
  'timetable.manage',
  'content.publish',
  'audit.read',
  'settings.manage',
  'user.manage',
] as const;

export type PermissionCode = (typeof PERMISSION_CODES)[number];

export type StaffWorkspaceTab =
  | 'OVERVIEW'
  | 'TEACHER'
  | 'ACADEMICS'
  | 'ADMISSIONS'
  | 'FINANCE'
  | 'CLASSES'
  | 'USERS';

export interface RoleMetadata {
  code: RoleCode;
  label: string;
  shortTitle: string;
  description: string;
  isStaff: boolean;
}

export const ROLE_META: Record<RoleCode, RoleMetadata> = {
  SUPER_ADMIN: {
    code: 'SUPER_ADMIN',
    label: 'Proprietor / System Owner',
    shortTitle: 'Proprietor',
    description: 'Full institutional oversight, role/permission governance, and system configuration.',
    isStaff: true,
  },
  SCHOOL_ADMIN: {
    code: 'SCHOOL_ADMIN',
    label: 'Principal & Head of School',
    shortTitle: 'Principal',
    description: 'Academic & operational leadership, admissions oversight, CMS, and compliance without direct bursar ledger privileges.',
    isStaff: true,
  },
  ACADEMIC_ADMIN: {
    code: 'ACADEMIC_ADMIN',
    label: 'Vice Principal, Academics',
    shortTitle: 'VP Academics',
    description: 'Approves and publishes results, manages sessions, subjects, class timetables, and assessment integrity.',
    isStaff: true,
  },
  FINANCE_OFFICER: {
    code: 'FINANCE_OFFICER',
    label: 'School Bursar & Finance Officer',
    shortTitle: 'Bursar',
    description: 'Dedicated Remita billing, fee schedules, invoices, bank reconciliation, adjustments, and financial audit.',
    isStaff: true,
  },
  ADMISSIONS_OFFICER: {
    code: 'ADMISSIONS_OFFICER',
    label: 'Registrar & Admissions Officer',
    shortTitle: 'Admissions',
    description: 'Reviews prospective applications, verifies documents, records entrance decisions, and completes enrolment.',
    isStaff: true,
  },
  TEACHER: {
    code: 'TEACHER',
    label: 'Subject & Form Teacher',
    shortTitle: 'Teacher',
    description: 'Strictly scoped to assigned subjects and form classes for attendance, assignments, score entry, and teaching timetable.',
    isStaff: true,
  },
  STUDENT: {
    code: 'STUDENT',
    label: 'Enrolled Student',
    shortTitle: 'Student',
    description: 'Views personal profile, class timetable, coursework, published report cards, and fee status.',
    isStaff: false,
  },
  GUARDIAN: {
    code: 'GUARDIAN',
    label: 'Parent / Guardian',
    shortTitle: 'Guardian',
    description: 'Manages linked children, pays school fees via Remita, downloads receipts and report cards, and contacts teachers.',
    isStaff: false,
  },
  APPLICANT: {
    code: 'APPLICANT',
    label: 'Prospective Applicant',
    shortTitle: 'Applicant',
    description: 'Completes admission applications, pays application and acceptance fees via Remita, and downloads letters.',
    isStaff: false,
  },
};

export const DEFAULT_ROLE_PERMISSIONS: Record<RoleCode, readonly PermissionCode[]> = {
  SUPER_ADMIN: [...PERMISSION_CODES],
  SCHOOL_ADMIN: [
    'student.read',
    'student.create',
    'student.update',
    'student.archive',
    'admission.review',
    'admission.approve',
    'admission.enrol',
    'result.approve',
    'result.publish',
    'result.correct',
    'attendance.manage',
    'timetable.manage',
    'content.publish',
    'audit.read',
    'settings.manage',
  ],
  ADMISSIONS_OFFICER: ['admission.review', 'admission.approve', 'admission.enrol', 'student.read'],
  FINANCE_OFFICER: ['payment.read', 'payment.reconcile', 'finance.summary.read', 'student.read', 'audit.read'],
  ACADEMIC_ADMIN: [
    'student.read',
    'result.enter',
    'result.approve',
    'result.publish',
    'result.correct',
    'result.moderate_all',
    'attendance.manage',
    'timetable.manage',
    'settings.manage',
  ],
  TEACHER: ['student.read', 'result.enter', 'attendance.manage'],
  STUDENT: [],
  GUARDIAN: [],
  APPLICANT: [],
};

export interface AuthPrincipalLike {
  roles: string[];
  permissions: string[];
}

export function hasUserRole(user: AuthPrincipalLike | null | undefined, ...roles: string[]): boolean {
  if (!user) return false;
  return roles.some((r) => user.roles.includes(r));
}

export function hasUserPermission(user: AuthPrincipalLike | null | undefined, ...perms: string[]): boolean {
  if (!user) return false;
  if (user.roles.includes('SUPER_ADMIN')) {
    return perms.every((p) => user.permissions.includes(p)) || perms.some((p) => user.permissions.includes(p));
  }
  return perms.some((p) => user.permissions.includes(p));
}

export function hasStrictPermission(user: AuthPrincipalLike | null | undefined, perm: string): boolean {
  if (!user) return false;
  return user.permissions.includes(perm) || user.roles.includes('SUPER_ADMIN');
}

export function hasFinancialAccess(user: AuthPrincipalLike | null | undefined): boolean {
  if (!user) return false;
  return (
    user.roles.includes('SUPER_ADMIN') ||
    user.roles.includes('FINANCE_OFFICER') ||
    user.permissions.includes('payment.read') ||
    user.permissions.includes('payment.reconcile')
  );
}

export function hasAcademicRegistryAccess(user: AuthPrincipalLike | null | undefined): boolean {
  if (!user) return false;
  return (
    user.roles.includes('SUPER_ADMIN') ||
    user.roles.includes('SCHOOL_ADMIN') ||
    user.roles.includes('ACADEMIC_ADMIN')
  );
}

export function isPureTeacher(user: AuthPrincipalLike | null | undefined): boolean {
  if (!user) return false;
  return (
    user.roles.includes('TEACHER') &&
    !user.roles.includes('SUPER_ADMIN') &&
    !user.roles.includes('SCHOOL_ADMIN') &&
    !user.roles.includes('ACADEMIC_ADMIN')
  );
}

export function canAccessStaffWorkspace(user: AuthPrincipalLike | null | undefined): boolean {
  if (!user) return false;
  return STAFF_ROLE_CODES.some((r) => user.roles.includes(r));
}

export function getVisibleStaffTabs(user: AuthPrincipalLike | null | undefined): StaffWorkspaceTab[] {
  if (!user || !canAccessStaffWorkspace(user)) return [];

  const tabs: StaffWorkspaceTab[] = ['OVERVIEW'];

  if (user.roles.includes('TEACHER') || hasStrictPermission(user, 'result.enter')) {
    if (
      user.roles.includes('TEACHER') ||
      (!user.roles.includes('SCHOOL_ADMIN') && !user.roles.includes('FINANCE_OFFICER') && !user.roles.includes('ADMISSIONS_OFFICER'))
    ) {
      tabs.push('TEACHER');
    }
  }

  if (
    hasUserPermission(user, 'result.approve', 'result.publish', 'result.correct', 'timetable.manage', 'settings.manage', 'content.publish') ||
    hasAcademicRegistryAccess(user)
  ) {
    tabs.push('ACADEMICS');
  }

  if (hasUserPermission(user, 'admission.review', 'admission.approve', 'admission.enrol')) {
    tabs.push('ADMISSIONS');
  }

  if (hasFinancialAccess(user)) {
    tabs.push('FINANCE');
  }

  if (
    hasAcademicRegistryAccess(user) ||
    hasUserPermission(user, 'student.create', 'student.update', 'student.archive')
  ) {
    tabs.push('CLASSES');
  }

  if (user.roles.includes('SUPER_ADMIN') || hasStrictPermission(user, 'user.manage')) {
    tabs.push('USERS');
  }

  return Array.from(new Set(tabs));
}

export function getPrimaryRoleTitle(user: AuthPrincipalLike | null | undefined): string {
  if (!user || user.roles.length === 0) return 'Portal User';
  const ordered: RoleCode[] = [
    'SUPER_ADMIN',
    'SCHOOL_ADMIN',
    'FINANCE_OFFICER',
    'ACADEMIC_ADMIN',
    'ADMISSIONS_OFFICER',
    'TEACHER',
    'GUARDIAN',
    'STUDENT',
    'APPLICANT',
  ];
  for (const code of ordered) {
    if (user.roles.includes(code)) {
      return ROLE_META[code].label;
    }
  }
  return user.roles[0];
}
