import { useCallback, useEffect, useState } from 'react';
import { apiFetch, formatNaira } from '../../lib/api.ts';
import {
  getPrimaryRoleTitle,
  hasAcademicRegistryAccess,
  hasFinancialAccess,
  hasStrictPermission,
  hasUserPermission,
} from '../../../shared/permissions.ts';
import type { AuthUser, PublicBootstrapData } from '../../types/domain.ts';
import { TeacherWorkspace } from './TeacherWorkspace.tsx';
import { AdmissionsAdminPanel } from './AdmissionsAdminPanel.tsx';
import { AcademicsGovernancePanel } from './AcademicsGovernancePanel.tsx';
import { FinanceAndAuditPanel } from './FinanceAndAuditPanel.tsx';
import { ClassesAndStaffDirectoryPanel } from './ClassesAndStaffDirectoryPanel.tsx';
import { UserRoleManagementPanel } from './UserRoleManagementPanel.tsx';

interface StaffAdminPortalProps {
  user: AuthUser;
  activeTab: string;
  bootstrap: PublicBootstrapData;
  onRefreshPublic: () => void;
}

interface AdminOverviewData {
  totalStudents: number;
  activeStaff?: number;
  studentsByClass: Array<{ class_name: string; student_count: number }>;
  admissionCounts: { pending_review: number; awaiting_enrolment: number; total_applications: number } | null;
  financeSummary: { total_billed: number; total_collected: number; total_outstanding: number } | null;
  pendingResultApprovals: number | null;
  pendingProfileCorrections: number | null;
  recentPayments: Array<{
    id: number;
    internal_ref: string;
    rrr: string | null;
    payment_category: string;
    amount: number;
    status: string;
    first_name: string | null;
    last_name: string | null;
  }>;
  teacherStats?: { assigned_subjects: number; form_arms: number } | null;
  capabilities?: {
    canSeeFinance: boolean;
    canSeeAdmissions: boolean;
    canSeeResultApprovals: boolean;
    canSeeStudentRegistry: boolean;
  };
}

export function StaffAdminPortal({ user, activeTab, bootstrap, onRefreshPublic }: StaffAdminPortalProps) {
  const [overview, setOverview] = useState<AdminOverviewData | null>(null);

  const loadOverview = useCallback(async () => {
    try {
      const res = await apiFetch<AdminOverviewData>('/api/admin/overview');
      setOverview(res);
    } catch {
      // ignore if user role doesn't use overview
    }
  }, []);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  if (
    activeTab === 'classes' &&
    (hasAcademicRegistryAccess(user) || hasUserPermission(user, 'student.create', 'student.update', 'student.archive'))
  ) {
    return <ClassesAndStaffDirectoryPanel />;
  }
  if (activeTab === 'teacher' && (hasStrictPermission(user, 'result.enter') || hasStrictPermission(user, 'attendance.manage'))) {
    return <TeacherWorkspace teacherUserId={user.id} />;
  }
  if (activeTab === 'admissions' && hasUserPermission(user, 'admission.review', 'admission.approve', 'admission.enrol')) {
    return <AdmissionsAdminPanel onRefreshOverview={loadOverview} />;
  }
  if (
    activeTab === 'academics' &&
    (hasAcademicRegistryAccess(user) ||
      hasUserPermission(user, 'result.approve', 'result.publish', 'result.correct', 'timetable.manage', 'settings.manage'))
  ) {
    return <AcademicsGovernancePanel onRefreshOverview={loadOverview} />;
  }
  if (activeTab === 'finance' && hasFinancialAccess(user)) {
    return (
      <FinanceAndAuditPanel
        mode="finance"
        bootstrap={bootstrap}
        onRefreshPublic={onRefreshPublic}
        onRefreshOverview={loadOverview}
      />
    );
  }
  if (activeTab === 'students' && hasUserPermission(user, 'student.read')) {
    return (
      <FinanceAndAuditPanel
        mode="students"
        bootstrap={bootstrap}
        onRefreshPublic={onRefreshPublic}
        onRefreshOverview={loadOverview}
      />
    );
  }
  if (activeTab === 'cms' && hasUserPermission(user, 'content.publish')) {
    return (
      <FinanceAndAuditPanel
        mode="cms"
        bootstrap={bootstrap}
        onRefreshPublic={onRefreshPublic}
        onRefreshOverview={loadOverview}
      />
    );
  }
  if (activeTab === 'audit' && hasUserPermission(user, 'audit.read')) {
    return (
      <FinanceAndAuditPanel
        mode="audit"
        bootstrap={bootstrap}
        onRefreshPublic={onRefreshPublic}
        onRefreshOverview={loadOverview}
      />
    );
  }
  if (activeTab === 'users' && (user.roles.includes('SUPER_ADMIN') || hasStrictPermission(user, 'user.manage'))) {
    return <UserRoleManagementPanel currentUserId={user.id} />;
  }

  const canSeeFinance = Boolean(overview?.capabilities?.canSeeFinance && overview?.financeSummary);
  const canSeeAdmissions = Boolean(overview?.capabilities?.canSeeAdmissions && overview?.admissionCounts);
  const canSeeResults = Boolean(overview?.capabilities?.canSeeResultApprovals);

  return (
    <div className="space-y-6">
      <div className="border-b border-[#C8C4BA] pb-4">
        <p className="editorial-kicker text-[#8E6E46]">{getPrimaryRoleTitle(user)}</p>
        <h2 className="font-serif text-2xl sm:text-3xl text-[#292A26] mt-1">Operational Overview</h2>
      </div>

      {overview ? (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-5">
              <p className="text-xs text-[#5F6058]">Enrolled Students</p>
              <p className="text-2xl font-mono font-semibold text-[#292A26] tabular-nums mt-1.5">
                {overview.totalStudents ?? 0}
              </p>
              <p className="text-xs text-[#5F6058] mt-1">
                {overview.activeStaff ?? 0} active staff
                {overview.pendingProfileCorrections !== null
                  ? ` · ${overview.pendingProfileCorrections} correction(s)`
                  : ''}
              </p>
            </div>

            {canSeeAdmissions && overview.admissionCounts && (
              <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-5">
                <p className="text-xs text-[#5F6058]">Admissions Pipeline</p>
                <p className="text-2xl font-mono font-semibold text-[#292A26] tabular-nums mt-1.5">
                  {overview.admissionCounts.pending_review || 0}
                </p>
                <p className="text-xs text-[#5F6058] mt-1">
                  {overview.admissionCounts.awaiting_enrolment || 0} accepted awaiting enrolment
                </p>
              </div>
            )}

            {canSeeFinance && overview.financeSummary && (
              <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-5">
                <p className="text-xs text-[#5F6058]">Verified Fee Collections</p>
                <p className="text-2xl font-mono font-semibold text-[#14532D] tabular-nums mt-1.5">
                  {formatNaira(overview.financeSummary.total_collected ?? 0)}
                </p>
                <p className="text-xs text-[#5F6058] mt-1">
                  Outstanding: {formatNaira(overview.financeSummary.total_outstanding ?? 0)}
                </p>
              </div>
            )}

            {canSeeResults && (
              <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-5">
                <p className="text-xs text-[#5F6058]">Pending Result Approvals</p>
                <p className="text-2xl font-mono font-semibold text-[#292A26] tabular-nums mt-1.5">
                  {overview.pendingResultApprovals ?? 0}
                </p>
                <p className="text-xs text-[#5F6058] mt-1">Submitted by subject teachers</p>
              </div>
            )}

            {overview.teacherStats && (
              <>
                <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-5">
                  <p className="text-xs text-[#5F6058]">Assigned Teaching Subjects</p>
                  <p className="text-2xl font-mono font-semibold text-[#14532D] tabular-nums mt-1.5">
                    {overview.teacherStats.assigned_subjects}
                  </p>
                  <p className="text-xs text-[#5F6058] mt-1">Active term allocations</p>
                </div>
                <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-5">
                  <p className="text-xs text-[#5F6058]">Form Class Arm(s)</p>
                  <p className="text-2xl font-mono font-semibold text-[#292A26] tabular-nums mt-1.5">
                    {overview.teacherStats.form_arms}
                  </p>
                  <p className="text-xs text-[#5F6058] mt-1">Roll-call &amp; pastoral oversight</p>
                </div>
              </>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {overview.studentsByClass && overview.studentsByClass.length > 0 && (
              <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-5 sm:p-6 space-y-3">
                <h3 className="font-serif text-lg text-[#292A26]">Active Class Distribution</h3>
                <div className="divide-y divide-[#C8C4BA]/70 text-sm">
                  {overview.studentsByClass.map((c) => (
                    <div key={c.class_name} className="py-2.5 flex items-center justify-between gap-3">
                      <span className="text-[#292A26] font-medium">{c.class_name}</span>
                      <span className="font-mono text-[#5F6058] tabular-nums">{c.student_count} enrolled</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {canSeeFinance && (
              <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-5 sm:p-6 space-y-3">
                <h3 className="font-serif text-lg text-[#292A26]">Recent Fee &amp; Admission Transactions</h3>
                <div className="divide-y divide-[#C8C4BA]/70 text-xs">
                  {(overview.recentPayments || []).map((p) => (
                    <div key={p.id} className="py-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-medium text-[#292A26] truncate">{p.payment_category}</p>
                        <p className="font-mono text-[#5F6058] truncate">
                          {p.internal_ref} {p.rrr ? `· RRR ${p.rrr}` : ''}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <p className="font-mono font-semibold tabular-nums">{formatNaira(p.amount)}</p>
                        <p className={p.status === 'VERIFIED' ? 'text-[#14532D] font-semibold' : 'text-[#8E6E46]'}>
                          {p.status}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </>
      ) : (
        <div className="h-32 bg-[#EAE5DA] animate-pulse" />
      )}
    </div>
  );
}
