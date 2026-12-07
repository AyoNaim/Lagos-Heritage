import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ChevronLeft, ChevronRight, Download, FileSpreadsheet, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch, downloadAuthorizedCsv, formatNaira } from '../../lib/api.ts';
import type { PublicBootstrapData } from '../../types/domain.ts';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog.tsx';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../ui/alert-dialog.tsx';

interface FinanceAndAuditPanelProps {
  mode: 'finance' | 'students' | 'cms' | 'audit';
  bootstrap: PublicBootstrapData;
  onRefreshPublic: () => void;
  onRefreshOverview: () => void;
}

interface PaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

interface StudentRegistryRow {
  id: number;
  admission_number: string;
  first_name: string;
  last_name: string;
  address: string;
  academic_status: string;
  class_name: string;
  arm_name: string;
  class_arm_id: number | null;
  record_origin: string;
  guardian_summary: string;
}

export function FinanceAndAuditPanel({ mode, bootstrap, onRefreshPublic, onRefreshOverview }: FinanceAndAuditPanelProps) {
  const [finance, setFinance] = useState<{
    categories: Array<{ id: number; name: string }>;
    obligations: Array<{ id: number; admission_number: string; first_name: string; last_name: string; description: string; amount_due: number; discount_amount: number; amount_paid: number; status: string }>;
    transactions: Array<{ id: number; internal_ref: string; rrr: string | null; payment_category: string; amount: number; status: string; payment_method: string; first_name: string | null; last_name: string | null }>;
  } | null>(null);

  const [studentsData, setStudentsData] = useState<{
    students: StudentRegistryRow[];
    correctionRequests: Array<{ id: number; admission_number: string; first_name: string; last_name: string; field_name: string; current_value: string; proposed_value: string; reason: string; status: string }>;
    pagination?: PaginationMeta;
  } | null>(null);

  const [auditLogs, setAuditLogs] = useState<
    Array<{ id: number; correlation_id: string; actor_name: string; action: string; entity_type: string; entity_id: string; previous_value: string | null; new_value: string | null; reason: string | null; created_at: string }>
  >([]);
  const [auditPagination, setAuditPagination] = useState<PaginationMeta>({ page: 1, pageSize: 25, total: 0, totalPages: 1 });

  const [assignForm, setAssignForm] = useState({
    feeCategoryId: 1,
    classId: bootstrap.classes[0]?.id || 1,
    amount: 45000,
    dueDate: '2026-12-20',
    description: 'Development & Laboratory Levy',
  });

  const [reconcileForm, setReconcileForm] = useState({
    obligationId: 0,
    amount: '',
    method: 'BANK_TRANSFER' as 'BANK_TRANSFER' | 'BANK_TELLER' | 'POS_BURSARY',
    reference: '',
    evidenceNote: '',
  });

  const [searchQ, setSearchQ] = useState('');
  const [armFilter, setArmFilter] = useState<number>(0);
  const [studentPage, setStudentPage] = useState(1);
  const [auditPage, setAuditPage] = useState(1);

  const [editStudent, setEditStudent] = useState<{
    id: number;
    firstName: string;
    lastName: string;
    address: string;
    academicStatus: string;
    reason: string;
  } | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<StudentRegistryRow | null>(null);

  const [cmsSchool, setCmsSchool] = useState({
    schoolName: bootstrap.school.schoolName,
    motto: bootstrap.school.motto,
    mission: bootstrap.school.mission,
    vision: bootstrap.school.vision,
    address: bootstrap.school.address,
    phone: bootstrap.school.phone,
    email: bootstrap.school.email,
  });

  const [annForm, setAnnForm] = useState({
    title: '',
    summary: '',
    body: '',
    category: 'School Notice',
    audience: 'ALL' as 'ALL' | 'PUBLIC' | 'STUDENTS' | 'GUARDIANS' | 'STAFF',
    status: 'PUBLISHED' as 'DRAFT' | 'PUBLISHED',
  });

  const load = useCallback(async () => {
    try {
      if (mode === 'finance') {
        const res = await apiFetch<typeof finance>('/api/admin/finance');
        setFinance(res);
        const firstUnpaid = res?.obligations.find((o) => o.status !== 'PAID');
        if (firstUnpaid && reconcileForm.obligationId === 0) {
          setReconcileForm((p) => ({ ...p, obligationId: firstUnpaid.id }));
        }
      } else if (mode === 'students') {
        const qs = new URLSearchParams({
          q: searchQ,
          page: String(studentPage),
          pageSize: '15',
          ...(armFilter > 0 ? { classArmId: String(armFilter) } : {}),
        });
        const res = await apiFetch<typeof studentsData>(`/api/admin/students?${qs.toString()}`);
        setStudentsData(res);
      } else if (mode === 'audit') {
        const res = await apiFetch<{ logs: typeof auditLogs; pagination: PaginationMeta }>(
          `/api/admin/audit-logs?page=${auditPage}&pageSize=25`
        );
        setAuditLogs(res.logs);
        if (res.pagination) setAuditPagination(res.pagination);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to load records.');
    }
  }, [mode, searchQ, armFilter, studentPage, auditPage, reconcileForm.obligationId]);

  useEffect(() => {
    load();
  }, [load]);

  const handleAssignFee = async (e: FormEvent) => {
    e.preventDefault();
    await toast.promise(
      apiFetch<{ message: string }>('/api/admin/finance/assign-fee', {
        method: 'POST',
        body: JSON.stringify(assignForm),
      }).then(async (res) => {
        await load();
        onRefreshOverview();
        return res;
      }),
      {
        loading: 'Generating student fee obligations...',
        success: (res) => res.message,
        error: (err) => (err instanceof Error ? err.message : 'Fee assignment failed.'),
      }
    );
  };

  const handleManualReconcile = async (e: FormEvent) => {
    e.preventDefault();
    await toast.promise(
      apiFetch<{ receiptNumber: string }>('/api/admin/finance/reconcile-manual', {
        method: 'POST',
        body: JSON.stringify({
          obligationId: reconcileForm.obligationId,
          amount: Number(reconcileForm.amount),
          method: reconcileForm.method,
          reference: reconcileForm.reference,
          evidenceNote: reconcileForm.evidenceNote,
        }),
      }).then(async (res) => {
        setReconcileForm((p) => ({ ...p, amount: '', reference: '', evidenceNote: '' }));
        await load();
        onRefreshOverview();
        return res;
      }),
      {
        loading: 'Reconciling bank payment & issuing official receipt...',
        success: (res) => `Reconciled! Official Receipt issued: ${res.receiptNumber}`,
        error: (err) => (err instanceof Error ? err.message : 'Reconciliation failed.'),
      }
    );
  };

  const handleVerifyRemitaAdmin = async (rrr: string | null, internalRef: string) => {
    await toast.promise(
      apiFetch<{ message: string; status: string }>('/api/payments/verify', {
        method: 'POST',
        body: JSON.stringify({ rrr: rrr || undefined, internalRef, simulateOutcome: 'SUCCESS' }),
      }).then(async (res) => {
        await load();
        onRefreshOverview();
        return res;
      }),
      {
        loading: 'Verifying Remita RRR payment status...',
        success: (res) => `${res.status}: ${res.message}`,
        error: (err) => (err instanceof Error ? err.message : 'Verification failed.'),
      }
    );
  };

  const handleUpdateStudent = async (e: FormEvent) => {
    e.preventDefault();
    if (!editStudent) return;
    await toast.promise(
      apiFetch<{ message: string }>(`/api/admin/students/${editStudent.id}/update`, {
        method: 'POST',
        body: JSON.stringify(editStudent),
      }).then(async (res) => {
        setEditStudent(null);
        await load();
        onRefreshOverview();
        return res;
      }),
      {
        loading: 'Saving student identity update...',
        success: (res) => res.message,
        error: (err) => (err instanceof Error ? err.message : 'Student update failed.'),
      }
    );
  };

  const handleArchiveStudent = async (student: StudentRegistryRow) => {
    await toast.promise(
      apiFetch<{ message: string }>(`/api/admin/students/${student.id}/archive`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Archived via Student Registry confirmation dialog' }),
      }).then(async (res) => {
        setArchiveTarget(null);
        await load();
        onRefreshOverview();
        return res;
      }),
      {
        loading: `Archiving ${student.first_name} ${student.last_name}...`,
        success: (res) => res.message,
        error: (err) => (err instanceof Error ? err.message : 'Archive failed.'),
      }
    );
  };

  const handleResolveCorrection = async (id: number, action: 'APPROVE' | 'REJECT') => {
    await toast.promise(
      apiFetch<{ message: string }>(`/api/admin/profile-corrections/${id}/resolve`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      }).then(async (res) => {
        await load();
        return res;
      }),
      {
        loading: 'Updating profile correction status...',
        success: (res) => res.message,
        error: (err) => (err instanceof Error ? err.message : 'Failed to resolve request.'),
      }
    );
  };

  const handleSaveSchoolCms = async (e: FormEvent) => {
    e.preventDefault();
    await toast.promise(
      apiFetch<{ message: string }>('/api/admin/cms/settings', {
        method: 'POST',
        body: JSON.stringify(cmsSchool),
      }).then(async (res) => {
        onRefreshPublic();
        return res;
      }),
      {
        loading: 'Publishing school identity settings...',
        success: (res) => res.message,
        error: (err) => (err instanceof Error ? err.message : 'Unable to save CMS identity.'),
      }
    );
  };

  const handleSaveAnnouncement = async (e: FormEvent) => {
    e.preventDefault();
    await toast.promise(
      apiFetch<{ message: string }>('/api/admin/cms/announcements', {
        method: 'POST',
        body: JSON.stringify(annForm),
      }).then(async (res) => {
        setAnnForm({ title: '', summary: '', body: '', category: 'School Notice', audience: 'ALL', status: 'PUBLISHED' });
        onRefreshPublic();
        return res;
      }),
      {
        loading: 'Saving announcement...',
        success: (res) => res.message,
        error: (err) => (err instanceof Error ? err.message : 'Unable to publish announcement.'),
      }
    );
  };

  return (
    <div className="space-y-6">
      {mode === 'finance' && finance && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <form onSubmit={handleAssignFee} className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-3">
              <h3 className="font-semibold text-slate-900">Assign Class Fee Schedule</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <select
                  value={assignForm.feeCategoryId}
                  onChange={(e) => setAssignForm({ ...assignForm, feeCategoryId: Number(e.target.value) })}
                  className="px-3 py-2 rounded-lg border border-slate-300"
                >
                  {finance.categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <select
                  value={assignForm.classId}
                  onChange={(e) => setAssignForm({ ...assignForm, classId: Number(e.target.value) })}
                  className="px-3 py-2 rounded-lg border border-slate-300"
                >
                  {bootstrap.classes.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  required
                  value={assignForm.amount}
                  onChange={(e) => setAssignForm({ ...assignForm, amount: Number(e.target.value) })}
                  className="px-3 py-2 rounded-lg border border-slate-300 font-mono"
                  placeholder="Amount (NGN)"
                />
                <input
                  type="date"
                  required
                  value={assignForm.dueDate}
                  onChange={(e) => setAssignForm({ ...assignForm, dueDate: e.target.value })}
                  className="px-3 py-2 rounded-lg border border-slate-300 font-mono"
                />
              </div>
              <input
                required
                value={assignForm.description}
                onChange={(e) => setAssignForm({ ...assignForm, description: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs"
                placeholder="Fee description"
              />
              <button type="submit" className="px-4 py-2 rounded-lg bg-[#14532D] text-white text-xs font-medium hover:bg-emerald-900">
                Generate Student Obligations
              </button>
            </form>

            <form onSubmit={handleManualReconcile} className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-3">
              <h3 className="font-semibold text-slate-900">Controlled Manual Bank Reconciliation</h3>
              <p className="text-xs text-slate-500">Requires teller/transfer reference and supporting audit evidence.</p>
              <select
                value={reconcileForm.obligationId}
                onChange={(e) => setReconcileForm({ ...reconcileForm, obligationId: Number(e.target.value) })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs"
              >
                {finance.obligations
                  .filter((o) => o.status !== 'PAID')
                  .map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.admission_number} ({o.first_name}) — {o.description} (Bal:{' '}
                      {formatNaira(o.amount_due - o.discount_amount - o.amount_paid)})
                    </option>
                  ))}
              </select>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                <input
                  type="number"
                  required
                  placeholder="Amount NGN"
                  value={reconcileForm.amount}
                  onChange={(e) => setReconcileForm({ ...reconcileForm, amount: e.target.value })}
                  className="px-3 py-2 rounded-lg border border-slate-300 font-mono"
                />
                <select
                  value={reconcileForm.method}
                  onChange={(e) => setReconcileForm({ ...reconcileForm, method: e.target.value as typeof reconcileForm.method })}
                  className="px-2 py-2 rounded-lg border border-slate-300"
                >
                  <option value="BANK_TRANSFER">Bank Transfer</option>
                  <option value="BANK_TELLER">Bank Teller</option>
                  <option value="POS_BURSARY">Bursary POS</option>
                </select>
                <input
                  required
                  placeholder="Bank Ref / Teller #"
                  value={reconcileForm.reference}
                  onChange={(e) => setReconcileForm({ ...reconcileForm, reference: e.target.value })}
                  className="px-3 py-2 rounded-lg border border-slate-300 font-mono"
                />
              </div>
              <input
                required
                minLength={6}
                placeholder="Audit evidence note (e.g. Verified Zenith Bank statement credit)"
                value={reconcileForm.evidenceNote}
                onChange={(e) => setReconcileForm({ ...reconcileForm, evidenceNote: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs"
              />
              <button type="submit" className="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800">
                Reconcile &amp; Issue Receipt
              </button>
            </form>
          </div>

          <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-serif text-lg text-[#292A26]">Financial Transaction Ledger</h3>
              <button
                type="button"
                onClick={() =>
                  toast.promise(downloadAuthorizedCsv('/api/admin/reports/export?type=finance', 'finance-ledger.csv'), {
                    loading: 'Exporting finance CSV...',
                    success: 'Finance ledger exported.',
                    error: (e) => (e instanceof Error ? e.message : 'Export failed.'),
                  })
                }
                className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-slate-50"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" /> Export Finance CSV
              </button>
            </div>
            <div className="overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
              <table className="w-full min-w-[540px] text-xs text-left">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-3 font-medium">Ref / RRR</th>
                    <th className="py-2 px-3 font-medium">Student</th>
                    <th className="py-2 px-3 font-medium">Category</th>
                    <th className="py-2 px-3 font-medium text-right">Amount</th>
                    <th className="py-2 px-3 font-medium">Status</th>
                    <th className="py-2 pl-3 font-medium text-right">Reconcile</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {finance.transactions.map((tx) => (
                    <tr key={tx.id}>
                      <td className="py-2.5 pr-3 font-mono">
                        {tx.internal_ref} {tx.rrr ? `· RRR ${tx.rrr}` : ''}
                      </td>
                      <td className="py-2.5 px-3">{tx.first_name ? `${tx.first_name} ${tx.last_name}` : 'Applicant'}</td>
                      <td className="py-2.5 px-3">{tx.payment_category}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold">{formatNaira(tx.amount)}</td>
                      <td className="py-2.5 px-3 font-semibold">{tx.status}</td>
                      <td className="py-2.5 pl-3 text-right">
                        {tx.status === 'PENDING' && (
                          <button
                            type="button"
                            onClick={() => handleVerifyRemitaAdmin(tx.rrr, tx.internal_ref)}
                            className="text-emerald-900 font-medium hover:underline"
                          >
                            Verify Remita
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {mode === 'students' && studentsData && (
        <div className="space-y-6">
          <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <h3 className="font-semibold text-slate-900">Student Registry</h3>
                {studentsData.pagination && (
                  <p className="text-xs text-slate-500 font-mono tabular-nums">
                    Total matched records: {studentsData.pagination.total}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={armFilter}
                  onChange={(e) => {
                    setArmFilter(Number(e.target.value));
                    setStudentPage(1);
                  }}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs"
                >
                  <option value={0}>All Class Arms</option>
                  {bootstrap.classPopulations.map((arm) => (
                    <option key={arm.class_arm_id} value={arm.class_arm_id}>
                      {arm.class_name} {arm.arm_name} ({arm.active_population})
                    </option>
                  ))}
                </select>
                <input
                  placeholder="Search name or admission #..."
                  value={searchQ}
                  onChange={(e) => {
                    setSearchQ(e.target.value);
                    setStudentPage(1);
                  }}
                  className="flex-1 sm:flex-none min-w-[160px] px-3 py-1.5 rounded-lg border border-slate-300 text-xs"
                />
                <button
                  type="button"
                  onClick={() =>
                    toast.promise(downloadAuthorizedCsv('/api/admin/reports/export?type=students', 'students-registry.csv'), {
                      loading: 'Exporting student registry CSV...',
                      success: 'Student registry exported.',
                      error: (e) => (e instanceof Error ? e.message : 'Export failed.'),
                    })
                  }
                  className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-slate-50"
                >
                  <Download className="w-3.5 h-3.5" /> Export CSV
                </button>
              </div>
            </div>
            <div className="overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
              <table className="w-full min-w-[640px] text-xs text-left">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-3 font-medium">Admission #</th>
                    <th className="py-2 px-3 font-medium">Student Name</th>
                    <th className="py-2 px-3 font-medium">Class</th>
                    <th className="py-2 px-3 font-medium">Guardians</th>
                    <th className="py-2 px-3 font-medium">Status</th>
                    <th className="py-2 pl-3 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {studentsData.students.map((st) => (
                    <tr key={st.id}>
                      <td className="py-2.5 pr-3 font-mono font-semibold whitespace-nowrap">{st.admission_number}</td>
                      <td className="py-2.5 px-3 font-medium text-slate-900">
                        {st.first_name} {st.last_name}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        {st.class_name || '—'} {st.arm_name || ''}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600">{st.guardian_summary || '—'}</td>
                      <td className="py-2.5 px-3">{st.academic_status}</td>
                      <td className="py-2.5 pl-3 text-right space-x-3 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() =>
                            setEditStudent({
                              id: st.id,
                              firstName: st.first_name,
                              lastName: st.last_name,
                              address: st.address,
                              academicStatus: st.academic_status,
                              reason: '',
                            })
                          }
                          className="text-emerald-900 font-medium hover:underline"
                        >
                          Audited Edit
                        </button>
                        {st.academic_status !== 'ARCHIVED' && (
                          <button
                            type="button"
                            onClick={() => setArchiveTarget(st)}
                            className="text-red-700 font-medium hover:underline"
                          >
                            Archive
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {studentsData.pagination && studentsData.pagination.totalPages > 1 && (
              <div className="flex items-center justify-between border-t border-slate-100 pt-3 text-xs text-slate-600">
                <span className="font-mono tabular-nums">
                  Page {studentsData.pagination.page} of {studentsData.pagination.totalPages}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={studentPage <= 1}
                    onClick={() => setStudentPage((p) => Math.max(1, p - 1))}
                    className="px-2.5 py-1.5 rounded border border-slate-300 disabled:opacity-40 inline-flex items-center gap-1"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" /> Prev
                  </button>
                  <button
                    type="button"
                    disabled={studentPage >= studentsData.pagination.totalPages}
                    onClick={() => setStudentPage((p) => p + 1)}
                    className="px-2.5 py-1.5 rounded border border-slate-300 disabled:opacity-40 inline-flex items-center gap-1"
                  >
                    Next <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>

          {studentsData.correctionRequests.length > 0 && (
            <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-3">
              <h4 className="font-semibold text-slate-900 text-sm">Student / Guardian Profile Correction Requests</h4>
              {studentsData.correctionRequests.map((cr) => (
                <div key={cr.id} className="border-t border-slate-100 pt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <strong>
                      {cr.first_name} {cr.last_name} ({cr.admission_number})
                    </strong>{' '}
                    — {cr.field_name}: <span className="line-through text-slate-400">{cr.current_value}</span> →{' '}
                    <span className="font-medium text-slate-900">{cr.proposed_value}</span>
                    <div className="text-slate-500">
                      Reason: {cr.reason} · Status: {cr.status}
                    </div>
                  </div>
                  {cr.status === 'PENDING' && (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => handleResolveCorrection(cr.id, 'APPROVE')}
                        className="px-3 py-1 rounded bg-emerald-900 text-white"
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        onClick={() => handleResolveCorrection(cr.id, 'REJECT')}
                        className="px-3 py-1 rounded border border-slate-300"
                      >
                        Reject
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {mode === 'cms' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <form onSubmit={handleSaveSchoolCms} className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-3">
            <h3 className="font-serif text-lg text-[#292A26]">School Identity &amp; Public Website Details</h3>
            <input
              required
              value={cmsSchool.schoolName}
              onChange={(e) => setCmsSchool({ ...cmsSchool, schoolName: e.target.value })}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
              placeholder="School Name"
            />
            <input
              required
              value={cmsSchool.motto}
              onChange={(e) => setCmsSchool({ ...cmsSchool, motto: e.target.value })}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
              placeholder="School Motto"
            />
            <textarea
              required
              rows={2}
              value={cmsSchool.mission}
              onChange={(e) => setCmsSchool({ ...cmsSchool, mission: e.target.value })}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
              placeholder="Mission Statement"
            />
            <textarea
              required
              rows={2}
              value={cmsSchool.vision}
              onChange={(e) => setCmsSchool({ ...cmsSchool, vision: e.target.value })}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
              placeholder="Vision Statement"
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                required
                value={cmsSchool.phone}
                onChange={(e) => setCmsSchool({ ...cmsSchool, phone: e.target.value })}
                className="px-3 py-2 rounded-lg border border-slate-300 text-sm"
              />
              <input
                type="email"
                required
                value={cmsSchool.email}
                onChange={(e) => setCmsSchool({ ...cmsSchool, email: e.target.value })}
                className="px-3 py-2 rounded-lg border border-slate-300 text-sm"
              />
            </div>
            <button type="submit" className="px-4 py-2 rounded-lg bg-[#14532D] text-white text-xs font-medium">
              Publish School Identity
            </button>
          </form>

          <form onSubmit={handleSaveAnnouncement} className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-3">
            <h3 className="font-semibold text-slate-900">Publish Announcement / Public News</h3>
            <input
              required
              placeholder="Headline"
              value={annForm.title}
              onChange={(e) => setAnnForm({ ...annForm, title: e.target.value })}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
            />
            <input
              required
              placeholder="Summary deck"
              value={annForm.summary}
              onChange={(e) => setAnnForm({ ...annForm, summary: e.target.value })}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
            />
            <textarea
              required
              rows={3}
              placeholder="Full notice body..."
              value={annForm.body}
              onChange={(e) => setAnnForm({ ...annForm, body: e.target.value })}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
            />
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
              <input
                value={annForm.category}
                onChange={(e) => setAnnForm({ ...annForm, category: e.target.value })}
                className="px-3 py-2 rounded-lg border border-slate-300"
              />
              <select
                value={annForm.audience}
                onChange={(e) => setAnnForm({ ...annForm, audience: e.target.value as typeof annForm.audience })}
                className="px-2 py-2 rounded-lg border border-slate-300"
              >
                <option value="ALL">All Audiences</option>
                <option value="PUBLIC">Public Website</option>
                <option value="STUDENTS">Students</option>
                <option value="GUARDIANS">Guardians</option>
              </select>
              <select
                value={annForm.status}
                onChange={(e) => setAnnForm({ ...annForm, status: e.target.value as typeof annForm.status })}
                className="px-2 py-2 rounded-lg border border-slate-300"
              >
                <option value="PUBLISHED">PUBLISHED</option>
                <option value="DRAFT">DRAFT</option>
              </select>
            </div>
            <button type="submit" className="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium">
              Save Announcement
            </button>
          </form>
        </div>
      )}

      {mode === 'audit' && (
        <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold text-slate-900 flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-emerald-900 shrink-0" /> Immutable Append-Only Audit Trail
            </h3>
            <span className="text-xs text-slate-500">Deletion or silent tampering prohibited</span>
          </div>
          <div className="overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
            <table className="w-full min-w-[680px] text-xs text-left">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-3 font-medium">Timestamp</th>
                  <th className="py-2 px-3 font-medium">Actor</th>
                  <th className="py-2 px-3 font-medium">Action</th>
                  <th className="py-2 px-3 font-medium">Entity</th>
                  <th className="py-2 pl-3 font-medium">Change / Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {auditLogs.map((log) => (
                  <tr key={log.id}>
                    <td className="py-2 pr-3 font-mono text-slate-500 whitespace-nowrap">{String(log.created_at).slice(0, 19)}</td>
                    <td className="py-2 px-3 font-medium text-slate-900">{log.actor_name}</td>
                    <td className="py-2 px-3 font-mono text-emerald-900">{log.action}</td>
                    <td className="py-2 px-3 font-mono text-slate-600">
                      {log.entity_type}#{log.entity_id}
                    </td>
                    <td className="py-2 pl-3 text-slate-700 break-words">
                      {log.previous_value && <span className="text-slate-400">{log.previous_value} → </span>}
                      {log.new_value && <span>{log.new_value}</span>}
                      {log.reason && <div className="text-slate-500 italic">Reason: {log.reason}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {auditPagination.totalPages > 1 && (
            <div className="flex items-center justify-between border-t border-slate-100 pt-3 text-xs text-slate-600">
              <span className="font-mono tabular-nums">
                Page {auditPagination.page} of {auditPagination.totalPages} ({auditPagination.total} total)
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={auditPage <= 1}
                  onClick={() => setAuditPage((p) => Math.max(1, p - 1))}
                  className="px-2.5 py-1.5 rounded border border-slate-300 disabled:opacity-40 inline-flex items-center gap-1"
                >
                  <ChevronLeft className="w-3.5 h-3.5" /> Prev
                </button>
                <button
                  type="button"
                  disabled={auditPage >= auditPagination.totalPages}
                  onClick={() => setAuditPage((p) => p + 1)}
                  className="px-2.5 py-1.5 rounded border border-slate-300 disabled:opacity-40 inline-flex items-center gap-1"
                >
                  Next <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      <Dialog open={Boolean(editStudent)} onOpenChange={(open) => (!open ? setEditStudent(null) : undefined)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Audited Student Record Edit</DialogTitle>
            <DialogDescription>Every change requires a reason and is written to the immutable audit trail.</DialogDescription>
          </DialogHeader>
          {editStudent && (
            <form onSubmit={handleUpdateStudent} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  required
                  value={editStudent.firstName}
                  onChange={(e) => setEditStudent({ ...editStudent, firstName: e.target.value })}
                  className="px-3 py-2 rounded-lg border border-slate-300 text-sm"
                />
                <input
                  required
                  value={editStudent.lastName}
                  onChange={(e) => setEditStudent({ ...editStudent, lastName: e.target.value })}
                  className="px-3 py-2 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <input
                required
                value={editStudent.address}
                onChange={(e) => setEditStudent({ ...editStudent, address: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
              />
              <select
                value={editStudent.academicStatus}
                onChange={(e) => setEditStudent({ ...editStudent, academicStatus: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
              >
                <option value="ACTIVE">ACTIVE</option>
                <option value="TRANSFERRED">TRANSFERRED</option>
                <option value="GRADUATED">GRADUATED</option>
                <option value="ARCHIVED">ARCHIVED</option>
              </select>
              <textarea
                required
                minLength={5}
                placeholder="Mandatory audit reason..."
                value={editStudent.reason}
                onChange={(e) => setEditStudent({ ...editStudent, reason: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
              />
              <DialogFooter>
                <button
                  type="button"
                  onClick={() => setEditStudent(null)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium"
                >
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 rounded-lg bg-[#14532D] text-white text-xs font-medium">
                  Save &amp; Log Audit
                </button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog open={Boolean(archiveTarget)} onOpenChange={(open) => (!open ? setArchiveTarget(null) : undefined)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive Student Record?</AlertDialogTitle>
            <AlertDialogDescription>
              This marks <strong>{archiveTarget?.first_name} {archiveTarget?.last_name}</strong> (
              <span className="font-mono">{archiveTarget?.admission_number}</span>) as ARCHIVED, preserving historical
              results and payment ledgers while removing them from active class population counts.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-700 hover:bg-red-800"
              onClick={() => {
                if (archiveTarget) handleArchiveStudent(archiveTarget);
              }}
            >
              Confirm Archive Student
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
