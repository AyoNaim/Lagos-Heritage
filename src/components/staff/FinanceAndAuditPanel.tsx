import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  FileSpreadsheet,
  FileText,
  Landmark,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch, downloadAuthorizedCsv, downloadSignedResource, formatNaira } from '../../lib/api.ts';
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

interface RemitaConfigStatus {
  environment: 'DEMO' | 'LIVE';
  profile: string;
  isProductionNode: boolean;
  hasPublicKey: boolean;
  hasSecretKey: boolean;
  hasBillerId: boolean;
  hasBillOrServiceTypeId: boolean;
  hasMerchantEChannelCredentials: boolean;
  hasWebhookSecret: boolean;
  canGenerateRrr: boolean;
  canSimulateDemo: boolean;
  supportsInlineCheckout: boolean;
  acceptPartPaymentPolicy: boolean;
  missingRequirements: string[];
}

interface FinanceOverviewData {
  configStatus: RemitaConfigStatus;
  summary: {
    totalInvoiced: number;
    totalCollected: number;
    totalOutstanding: number;
    invoiceCount: number;
    pendingRrrAttempts: number;
    verifiedPaymentsCount: number;
  };
  invoices: Array<{
    id: number;
    invoice_number: string;
    fee_category: string;
    description: string;
    total_amount: number;
    amount_paid: number;
    adjustment_amount: number;
    status: string;
    due_date: string | null;
    payer_name: string;
    admission_number: string | null;
    first_name: string | null;
    last_name: string | null;
    application_ref: string | null;
    period_name: string | null;
    session_name: string | null;
    latest_internal_ref: string | null;
    latest_rrr: string | null;
    latest_attempt_status: string | null;
    receipt_id: number | null;
    receipt_number: string | null;
  }>;
  attempts: Array<{
    id: number;
    invoice_id: number;
    internal_transaction_reference: string;
    remita_rrr: string | null;
    expected_amount: number;
    status: string;
    checkout_mode: string;
    gateway_status_code: string | null;
    retry_count: number;
    failure_reason: string | null;
    initiated_at: string;
    last_checked_at: string | null;
    verified_at: string | null;
    invoice_number: string | null;
    payer_name: string | null;
    fee_category: string | null;
  }>;
  reconciliationRuns: Array<{
    id: number;
    trigger_source: string;
    started_at: string;
    completed_at: string | null;
    checked_count: number;
    verified_count: number;
    failed_count: number;
    still_pending_count: number;
    actor_name: string | null;
  }>;
  feeCategories: Array<{ id: number; name: string }>;
  periods: Array<{ id: number; name: string; session_name: string; is_active: boolean }>;
  classArms: Array<{ id: number; arm_name: string; class_name: string }>;
  students: Array<{ id: number; admission_number: string; first_name: string; last_name: string; class_name: string | null; arm_name: string | null }>;
}

interface RemitaBillerItem {
  billerId: string;
  billerName: string;
  category?: string;
}

interface RemitaServiceTypeItem {
  serviceTypeId: string;
  serviceTypeName: string;
  fixedAmount?: number;
  fixedPrice?: boolean;
  acceptPartPayment?: boolean;
  currency?: string;
  customFields?: Array<Record<string, unknown>>;
}

export function FinanceAndAuditPanel({ mode, bootstrap, onRefreshPublic, onRefreshOverview }: FinanceAndAuditPanelProps) {
  const [finance, setFinance] = useState<FinanceOverviewData | null>(null);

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
    periodId: 1,
    targetScope: 'CLASS_ARM' as 'CLASS_ARM' | 'STUDENT' | 'SELECTED_STUDENTS' | 'ALL_ACTIVE',
    classArmId: 0,
    studentId: 0,
    selectedStudentIds: [] as number[],
    amount: 45000,
    dueDate: '2026-12-20',
    description: 'Development & Laboratory Levy',
  });

  const [manualForm, setManualForm] = useState({
    invoiceId: 0,
    amount: '',
    paymentChannel: 'BANK_TRANSFER' as 'BANK_TELLER' | 'BANK_TRANSFER' | 'POS' | 'CHEQUE' | 'MANUAL_CASH',
    bankReference: '',
    note: '',
  });

  const [adjustTarget, setAdjustTarget] = useState<FinanceOverviewData['invoices'][number] | null>(null);
  const [adjustForm, setAdjustForm] = useState({
    adjustmentType: 'DISCOUNT' as 'DISCOUNT' | 'SCHOLARSHIP' | 'WAIVER' | 'CORRECTION' | 'REFUND' | 'REVERSED',
    direction: 'CREDIT_REDUCE' as 'CREDIT_REDUCE' | 'DEBIT_INCREASE',
    amount: '',
    reason: '',
    referenceCode: '',
  });

  const [billers, setBillers] = useState<RemitaBillerItem[]>([]);
  const [selectedBillerId, setSelectedBillerId] = useState('');
  const [serviceTypes, setServiceTypes] = useState<RemitaServiceTypeItem[]>([]);
  const [selectedServiceDetail, setSelectedServiceDetail] = useState<RemitaServiceTypeItem | null>(null);
  const [discoveringRemita, setDiscoveringRemita] = useState(false);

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
        const res = await apiFetch<FinanceOverviewData>('/api/payments/admin/overview');
        setFinance(res);
        setAssignForm((prev) => ({
          ...prev,
          feeCategoryId: prev.feeCategoryId || res.feeCategories[0]?.id || 1,
          periodId:
            res.periods.find((p) => p.is_active)?.id || prev.periodId || res.periods[0]?.id || 1,
          classArmId: prev.classArmId || res.classArms[0]?.id || 0,
          studentId: prev.studentId || res.students[0]?.id || 0,
        }));
        const firstUnpaid = res.invoices.find(
          (inv) => !['PAID', 'WAIVED', 'REVERSED'].includes(inv.status) && inv.total_amount - inv.amount_paid > 0
        );
        if (firstUnpaid && manualForm.invoiceId === 0) {
          setManualForm((p) => ({ ...p, invoiceId: firstUnpaid.id }));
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
  }, [mode, searchQ, armFilter, studentPage, auditPage, manualForm.invoiceId]);

  useEffect(() => {
    load();
  }, [load]);

  const handleAssignFee = async (e: FormEvent) => {
    e.preventDefault();
    const payload = {
      feeCategoryId: assignForm.feeCategoryId,
      periodId: assignForm.periodId,
      targetScope: assignForm.targetScope,
      classArmId: assignForm.targetScope === 'CLASS_ARM' ? assignForm.classArmId : undefined,
      studentId: assignForm.targetScope === 'STUDENT' ? assignForm.studentId : undefined,
      studentIds: assignForm.targetScope === 'SELECTED_STUDENTS' ? assignForm.selectedStudentIds : undefined,
      description: assignForm.description,
      amount: Number(assignForm.amount),
      dueDate: assignForm.dueDate,
    };
    await toast.promise(
      apiFetch<{ assignedCount: number; skippedDuplicates: number }>('/api/payments/admin/charges', {
        method: 'POST',
        body: JSON.stringify(payload),
      }).then(async (res) => {
        await load();
        onRefreshOverview();
        return res;
      }),
      {
        loading: 'Generating student fee invoices...',
        success: (res) =>
          `Generated ${res.assignedCount} invoice(s) (${res.skippedDuplicates} duplicate(s) skipped).`,
        error: (err) => (err instanceof Error ? err.message : 'Fee assignment failed.'),
      }
    );
  };

  const handleManualReconcile = async (e: FormEvent) => {
    e.preventDefault();
    await toast.promise(
      apiFetch<{ receiptNumber?: string; receipt?: { receipt_number: string } }>('/api/payments/admin/manual-payment', {
        method: 'POST',
        body: JSON.stringify({
          invoiceId: manualForm.invoiceId,
          amount: Number(manualForm.amount),
          paymentChannel: manualForm.paymentChannel,
          bankReference: manualForm.bankReference,
          note: manualForm.note,
        }),
      }).then(async (res) => {
        setManualForm((p) => ({ ...p, amount: '', bankReference: '', note: '' }));
        await load();
        onRefreshOverview();
        return res;
      }),
      {
        loading: 'Recording manual bank settlement & issuing official receipt...',
        success: (res) =>
          `Settled! Official Receipt: ${res.receiptNumber || res.receipt?.receipt_number || 'Issued'}`,
        error: (err) => (err instanceof Error ? err.message : 'Manual settlement failed.'),
      }
    );
  };

  const handleApplyAdjustment = async (e: FormEvent) => {
    e.preventDefault();
    if (!adjustTarget) return;
    await toast.promise(
      apiFetch<{ invoice: unknown }>('/api/payments/admin/adjustments', {
        method: 'POST',
        body: JSON.stringify({
          invoiceId: adjustTarget.id,
          adjustmentType: adjustForm.adjustmentType,
          direction: adjustForm.adjustmentType === 'CORRECTION' ? adjustForm.direction : undefined,
          amount: Number(adjustForm.amount),
          reason: adjustForm.reason,
          referenceCode: adjustForm.referenceCode || undefined,
        }),
      }).then(async (res) => {
        setAdjustTarget(null);
        setAdjustForm({
          adjustmentType: 'DISCOUNT',
          direction: 'CREDIT_REDUCE',
          amount: '',
          reason: '',
          referenceCode: '',
        });
        await load();
        onRefreshOverview();
        return res;
      }),
      {
        loading: 'Applying audited invoice adjustment...',
        success: 'Invoice adjustment recorded in ledger.',
        error: (err) => (err instanceof Error ? err.message : 'Adjustment failed.'),
      }
    );
  };

  const handleVerifyRemitaAdmin = async (
    rrr: string | null,
    internalRef: string,
    simulateOutcome?: 'SUCCESS' | 'FAILED'
  ) => {
    await toast.promise(
      apiFetch<{ message: string; status: string }>('/api/payments/verify', {
        method: 'POST',
        body: JSON.stringify({
          rrr: rrr || undefined,
          internalRef,
          ...(simulateOutcome ? { simulateOutcome } : {}),
        }),
      }).then(async (res) => {
        await load();
        onRefreshOverview();
        return res;
      }),
      {
        loading: 'Verifying Remita payment status with server...',
        success: (res) => `${res.status}: ${res.message}`,
        error: (err) => (err instanceof Error ? err.message : 'Verification failed.'),
      }
    );
  };

  const handleBatchReconcile = async () => {
    await toast.promise(
      apiFetch<{ checked: number; verified: number; failed: number; stillPending: number }>(
        '/api/payments/admin/reconcile',
        { method: 'POST' }
      ).then(async (res) => {
        await load();
        onRefreshOverview();
        return res;
      }),
      {
        loading: 'Reconciling pending Remita RRR attempts...',
        success: (res) =>
          `Checked ${res.checked}: ${res.verified} verified, ${res.failed} failed/expired, ${res.stillPending} pending.`,
        error: (err) => (err instanceof Error ? err.message : 'Batch reconciliation failed.'),
      }
    );
  };

  const handleDiscoverBillers = async () => {
    setDiscoveringRemita(true);
    try {
      const res = await apiFetch<{ billers: RemitaBillerItem[]; rawCount: number }>('/api/payments/admin/remita/billers');
      setBillers(res.billers);
      setServiceTypes([]);
      setSelectedServiceDetail(null);
      toast.success(`Loaded ${res.billers.length} Remita biller(s) (${res.rawCount} total).`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to discover Remita billers.');
    } finally {
      setDiscoveringRemita(false);
    }
  };

  const handleDiscoverServices = async (billerId: string) => {
    setSelectedBillerId(billerId);
    setSelectedServiceDetail(null);
    setDiscoveringRemita(true);
    try {
      const res = await apiFetch<{ serviceTypes: RemitaServiceTypeItem[] }>(
        `/api/payments/admin/remita/service-types?billerId=${encodeURIComponent(billerId)}`
      );
      setServiceTypes(res.serviceTypes);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to fetch biller service types.');
    } finally {
      setDiscoveringRemita(false);
    }
  };

  const handleInspectCustomFields = async (serviceTypeId: string) => {
    setDiscoveringRemita(true);
    try {
      const res = await apiFetch<{ serviceType: RemitaServiceTypeItem }>(
        `/api/payments/admin/remita/custom-fields?serviceTypeId=${encodeURIComponent(serviceTypeId)}`
      );
      setSelectedServiceDetail(res.serviceType);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to inspect custom fields.');
    } finally {
      setDiscoveringRemita(false);
    }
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
          {/* Gateway Health & Bursary Summary */}
          <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-serif text-lg text-[#292A26] flex items-center gap-2">
                  <Landmark className="w-4 h-4 text-[#14532D]" /> Remita Gateway &amp; Bursary Operations
                </h3>
                <p className="text-xs text-slate-500">
                  Environment: <span className="font-mono font-semibold text-slate-800">{finance.configStatus.environment}</span> ·
                  Profile: <span className="font-mono font-semibold text-slate-800">{finance.configStatus.profile}</span>
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleBatchReconcile}
                  className="px-3 py-1.5 rounded-lg bg-[#14532D] text-white text-xs font-medium inline-flex items-center gap-1.5 hover:bg-emerald-900"
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Reconcile Pending Remita Payments
                </button>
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
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-[11px]">
              {[
                { label: 'Public Key', ok: finance.configStatus.hasPublicKey },
                { label: 'Secret Key', ok: finance.configStatus.hasSecretKey },
                { label: 'Biller / Service ID', ok: finance.configStatus.hasBillOrServiceTypeId },
                { label: 'Webhook Secret', ok: finance.configStatus.hasWebhookSecret },
                { label: 'Inline Widget', ok: finance.configStatus.supportsInlineCheckout },
                { label: 'Part Payment Policy', ok: finance.configStatus.acceptPartPaymentPolicy },
              ].map((item) => (
                <div
                  key={item.label}
                  className={`px-2.5 py-2 border flex items-center justify-between gap-1 ${
                    item.ok ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900' : 'border-slate-200 bg-white text-slate-600'
                  }`}
                >
                  <span>{item.label}</span>
                  {item.ok ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" /> : <span className="font-mono">—</span>}
                </div>
              ))}
            </div>

            {finance.configStatus.missingRequirements.length > 0 && (
              <div className="border border-amber-300 bg-amber-50/80 px-3.5 py-2.5 text-xs text-amber-950 space-y-1">
                <div className="font-semibold flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0" /> Remita Configuration Notes
                </div>
                <ul className="list-disc pl-4 space-y-0.5">
                  {finance.configStatus.missingRequirements.map((req, idx) => (
                    <li key={idx}>{req}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 pt-1">
              <div className="border border-[#E2DFD7] bg-white p-3">
                <div className="text-[11px] uppercase tracking-wider text-slate-500">Total Invoiced</div>
                <div className="font-mono text-sm font-bold text-slate-900 mt-0.5 tabular-nums">
                  {formatNaira(finance.summary.totalInvoiced)}
                </div>
              </div>
              <div className="border border-[#E2DFD7] bg-white p-3">
                <div className="text-[11px] uppercase tracking-wider text-slate-500">Collected</div>
                <div className="font-mono text-sm font-bold text-emerald-900 mt-0.5 tabular-nums">
                  {formatNaira(finance.summary.totalCollected)}
                </div>
              </div>
              <div className="border border-[#E2DFD7] bg-white p-3">
                <div className="text-[11px] uppercase tracking-wider text-slate-500">Outstanding</div>
                <div className="font-mono text-sm font-bold text-amber-900 mt-0.5 tabular-nums">
                  {formatNaira(finance.summary.totalOutstanding)}
                </div>
              </div>
              <div className="border border-[#E2DFD7] bg-white p-3">
                <div className="text-[11px] uppercase tracking-wider text-slate-500">Pending RRR Queue</div>
                <div className="font-mono text-sm font-bold text-slate-900 mt-0.5 tabular-nums">
                  {finance.summary.pendingRrrAttempts}
                </div>
              </div>
              <div className="border border-[#E2DFD7] bg-white p-3">
                <div className="text-[11px] uppercase tracking-wider text-slate-500">Verified Payments</div>
                <div className="font-mono text-sm font-bold text-slate-900 mt-0.5 tabular-nums">
                  {finance.summary.verifiedPaymentsCount}
                </div>
              </div>
            </div>
          </div>

          {/* Charge Assignment & Manual Bank Settlement */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <form onSubmit={handleAssignFee} className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-3">
              <h3 className="font-semibold text-slate-900">Assign Student Fee / Batch Charge</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <select
                  value={assignForm.feeCategoryId}
                  onChange={(e) => setAssignForm({ ...assignForm, feeCategoryId: Number(e.target.value) })}
                  className="px-3 py-2 rounded-lg border border-slate-300"
                >
                  {finance.feeCategories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <select
                  value={assignForm.periodId}
                  onChange={(e) => setAssignForm({ ...assignForm, periodId: Number(e.target.value) })}
                  className="px-3 py-2 rounded-lg border border-slate-300"
                >
                  {finance.periods.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.session_name} · {p.name}
                    </option>
                  ))}
                </select>
                <select
                  value={assignForm.targetScope}
                  onChange={(e) =>
                    setAssignForm({
                      ...assignForm,
                      targetScope: e.target.value as typeof assignForm.targetScope,
                    })
                  }
                  className="px-3 py-2 rounded-lg border border-slate-300"
                >
                  <option value="CLASS_ARM">Class Arm</option>
                  <option value="STUDENT">Single Student</option>
                  <option value="SELECTED_STUDENTS">Multiple Selected Students</option>
                  <option value="ALL_ACTIVE">All Active Students</option>
                </select>
                {assignForm.targetScope === 'CLASS_ARM' && (
                  <select
                    value={assignForm.classArmId}
                    onChange={(e) => setAssignForm({ ...assignForm, classArmId: Number(e.target.value) })}
                    className="px-3 py-2 rounded-lg border border-slate-300"
                  >
                    {finance.classArms.map((ca) => (
                      <option key={ca.id} value={ca.id}>
                        {ca.class_name} {ca.arm_name}
                      </option>
                    ))}
                  </select>
                )}
                {assignForm.targetScope === 'STUDENT' && (
                  <select
                    value={assignForm.studentId}
                    onChange={(e) => setAssignForm({ ...assignForm, studentId: Number(e.target.value) })}
                    className="px-3 py-2 rounded-lg border border-slate-300"
                  >
                    {finance.students.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.admission_number} · {s.first_name} {s.last_name}
                      </option>
                    ))}
                  </select>
                )}
                {assignForm.targetScope === 'ALL_ACTIVE' && (
                  <div className="px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-600 flex items-center">
                    Targets all active students ({finance.students.length})
                  </div>
                )}
                <input
                  type="number"
                  min={100}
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

              {assignForm.targetScope === 'SELECTED_STUDENTS' && (
                <div className="max-h-32 overflow-y-auto border border-slate-200 bg-white p-2 space-y-1 text-xs">
                  {finance.students.map((s) => {
                    const checked = assignForm.selectedStudentIds.includes(s.id);
                    return (
                      <label key={s.id} className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setAssignForm((prev) => ({
                              ...prev,
                              selectedStudentIds: checked
                                ? prev.selectedStudentIds.filter((id) => id !== s.id)
                                : [...prev.selectedStudentIds, s.id],
                            }))
                          }
                        />
                        <span className="font-mono text-slate-500">{s.admission_number}</span>
                        <span>
                          {s.first_name} {s.last_name} ({s.class_name || '—'} {s.arm_name || ''})
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}

              <input
                required
                value={assignForm.description}
                onChange={(e) => setAssignForm({ ...assignForm, description: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs"
                placeholder="Fee charge description"
              />
              <button type="submit" className="px-4 py-2 rounded-lg bg-[#14532D] text-white text-xs font-medium hover:bg-emerald-900">
                Generate Student Invoices
              </button>
            </form>

            <form onSubmit={handleManualReconcile} className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-3">
              <h3 className="font-semibold text-slate-900">Controlled Manual Bank Settlement</h3>
              <p className="text-xs text-slate-500">
                Records teller, POS, or verified bank transfers into the central ledger and issues an official receipt.
              </p>
              <select
                value={manualForm.invoiceId}
                onChange={(e) => setManualForm({ ...manualForm, invoiceId: Number(e.target.value) })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs"
              >
                <option value={0}>Select unpaid or partial invoice...</option>
                {finance.invoices
                  .filter((inv) => !['PAID', 'WAIVED', 'REVERSED'].includes(inv.status) && inv.total_amount - inv.amount_paid > 0)
                  .map((inv) => (
                    <option key={inv.id} value={inv.id}>
                      {inv.invoice_number} · {inv.payer_name} — {inv.description} (Bal:{' '}
                      {formatNaira(Math.max(0, inv.total_amount - inv.amount_paid))})
                    </option>
                  ))}
              </select>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                <input
                  type="number"
                  min={1}
                  required
                  placeholder="Amount NGN"
                  value={manualForm.amount}
                  onChange={(e) => setManualForm({ ...manualForm, amount: e.target.value })}
                  className="px-3 py-2 rounded-lg border border-slate-300 font-mono"
                />
                <select
                  value={manualForm.paymentChannel}
                  onChange={(e) =>
                    setManualForm({ ...manualForm, paymentChannel: e.target.value as typeof manualForm.paymentChannel })
                  }
                  className="px-2 py-2 rounded-lg border border-slate-300"
                >
                  <option value="BANK_TRANSFER">Bank Transfer</option>
                  <option value="BANK_TELLER">Bank Teller</option>
                  <option value="POS">Bursary POS</option>
                  <option value="CHEQUE">Cheque</option>
                  <option value="MANUAL_CASH">Bursary Cash</option>
                </select>
                <input
                  required
                  placeholder="Bank Ref / Teller #"
                  value={manualForm.bankReference}
                  onChange={(e) => setManualForm({ ...manualForm, bankReference: e.target.value })}
                  className="px-3 py-2 rounded-lg border border-slate-300 font-mono"
                />
              </div>
              <input
                required
                minLength={4}
                placeholder="Audit evidence note (e.g. Verified Zenith Bank statement credit)"
                value={manualForm.note}
                onChange={(e) => setManualForm({ ...manualForm, note: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs"
              />
              <button
                type="submit"
                disabled={manualForm.invoiceId <= 0}
                className="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-40"
              >
                Record Settlement &amp; Issue Receipt
              </button>
            </form>
          </div>

          {/* Invoices Ledger */}
          <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-serif text-lg text-[#292A26]">Invoices &amp; Official Receipts</h3>
              <span className="text-xs text-slate-500 font-mono">{finance.invoices.length} invoice(s)</span>
            </div>
            <div className="overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
              <table className="w-full min-w-[760px] text-xs text-left">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-3 font-medium">Invoice #</th>
                    <th className="py-2 px-3 font-medium">Payer / Student</th>
                    <th className="py-2 px-3 font-medium">Category</th>
                    <th className="py-2 px-3 font-medium text-right">Total</th>
                    <th className="py-2 px-3 font-medium text-right">Paid</th>
                    <th className="py-2 px-3 font-medium text-right">Balance</th>
                    <th className="py-2 px-3 font-medium">Status</th>
                    <th className="py-2 pl-3 font-medium text-right">Documents &amp; Adjustment</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {finance.invoices.map((inv) => {
                    const balance = Math.max(0, Number(inv.total_amount) - Number(inv.amount_paid));
                    return (
                      <tr key={inv.id}>
                        <td className="py-2.5 pr-3 font-mono whitespace-nowrap">
                          <div className="font-semibold text-slate-900">{inv.invoice_number}</div>
                          {inv.latest_rrr && <div className="text-[11px] text-slate-500">RRR {inv.latest_rrr}</div>}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-medium text-slate-900">{inv.payer_name}</div>
                          <div className="text-[11px] text-slate-500 font-mono">
                            {inv.admission_number || inv.application_ref || 'External'} · {inv.period_name || 'Admissions'}
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          <div>{inv.fee_category}</div>
                          <div className="text-[11px] text-slate-500 truncate max-w-[180px]">{inv.description}</div>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">{formatNaira(inv.total_amount)}</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-emerald-900">
                          {formatNaira(inv.amount_paid)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold">
                          {formatNaira(balance)}
                        </td>
                        <td className="py-2.5 px-3 font-semibold">{inv.status}</td>
                        <td className="py-2.5 pl-3 text-right whitespace-nowrap space-x-2">
                          <button
                            type="button"
                            onClick={() => downloadSignedResource('INVOICE', inv.id, `invoice-${inv.invoice_number}.pdf`)}
                            className="inline-flex items-center gap-1 text-slate-700 hover:underline font-medium"
                          >
                            <FileText className="w-3 h-3" /> Invoice
                          </button>
                          {inv.receipt_id && (
                            <button
                              type="button"
                              onClick={() =>
                                downloadSignedResource(
                                  'RECEIPT',
                                  inv.receipt_id!,
                                  `receipt-${inv.receipt_number || inv.id}.pdf`
                                )
                              }
                              className="inline-flex items-center gap-1 text-emerald-900 hover:underline font-medium"
                            >
                              <Download className="w-3 h-3" /> Receipt
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setAdjustTarget(inv);
                              setAdjustForm({
                                adjustmentType: 'DISCOUNT',
                                direction: 'CREDIT_REDUCE',
                                amount: '',
                                reason: '',
                                referenceCode: '',
                              });
                            }}
                            className="inline-flex items-center gap-1 text-amber-900 hover:underline font-medium"
                          >
                            <SlidersHorizontal className="w-3 h-3" /> Adjust
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Remita RRR Attempts Queue */}
          <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-serif text-lg text-[#292A26]">Remita RRR Payment Attempts &amp; Verification Queue</h3>
              <span className="text-xs text-slate-500 font-mono">{finance.attempts.length} recent attempt(s)</span>
            </div>
            <div className="overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
              <table className="w-full min-w-[720px] text-xs text-left">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-3 font-medium">Internal Ref / RRR</th>
                    <th className="py-2 px-3 font-medium">Invoice / Payer</th>
                    <th className="py-2 px-3 font-medium text-right">Amount</th>
                    <th className="py-2 px-3 font-medium">Mode</th>
                    <th className="py-2 px-3 font-medium">Status</th>
                    <th className="py-2 pl-3 font-medium text-right">Server Verification</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {finance.attempts.map((att) => {
                    const canVerify = ['PENDING', 'VERIFYING', 'VERIFICATION_UNAVAILABLE'].includes(att.status);
                    return (
                      <tr key={att.id}>
                        <td className="py-2.5 pr-3 font-mono">
                          <div className="font-semibold text-slate-900">{att.internal_transaction_reference}</div>
                          <div className="text-[11px] text-slate-500">
                            {att.remita_rrr ? `RRR ${att.remita_rrr}` : 'No RRR yet'}
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          <div>{att.payer_name || '—'}</div>
                          <div className="text-[11px] text-slate-500 font-mono">{att.invoice_number || '—'}</div>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold">
                          {formatNaira(att.expected_amount)}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[11px]">{att.checkout_mode}</td>
                        <td className="py-2.5 px-3">
                          <span className="font-semibold">{att.status}</span>
                          {att.gateway_status_code && (
                            <span className="ml-1 font-mono text-[11px] text-slate-500">({att.gateway_status_code})</span>
                          )}
                          {att.failure_reason && <div className="text-[11px] text-red-700">{att.failure_reason}</div>}
                        </td>
                        <td className="py-2.5 pl-3 text-right whitespace-nowrap space-x-2">
                          {canVerify && (
                            <>
                              <button
                                type="button"
                                onClick={() => handleVerifyRemitaAdmin(att.remita_rrr, att.internal_transaction_reference)}
                                className="text-emerald-900 font-medium hover:underline"
                              >
                                Verify Remita
                              </button>
                              {finance.configStatus.canSimulateDemo && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleVerifyRemitaAdmin(
                                        att.remita_rrr,
                                        att.internal_transaction_reference,
                                        'SUCCESS'
                                      )
                                    }
                                    className="text-sky-800 font-medium hover:underline"
                                  >
                                    Sandbox Confirm
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleVerifyRemitaAdmin(
                                        att.remita_rrr,
                                        att.internal_transaction_reference,
                                        'FAILED'
                                      )
                                    }
                                    className="text-red-700 font-medium hover:underline"
                                  >
                                    Sandbox Fail
                                  </button>
                                </>
                              )}
                            </>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Reconciliation Runs + Remita Biller Discovery */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-3">
              <h3 className="font-semibold text-slate-900">Recent Reconciliation Runs</h3>
              {finance.reconciliationRuns.length === 0 ? (
                <p className="text-xs text-slate-500">No background or manual reconciliation runs recorded yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500">
                        <th className="py-1.5 pr-2 font-medium">Started</th>
                        <th className="py-1.5 px-2 font-medium">Source</th>
                        <th className="py-1.5 px-2 font-medium text-right">Checked</th>
                        <th className="py-1.5 pl-2 font-medium text-right">Verified</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {finance.reconciliationRuns.map((run) => (
                        <tr key={run.id}>
                          <td className="py-1.5 pr-2 font-mono text-[11px]">{String(run.started_at).slice(0, 19)}</td>
                          <td className="py-1.5 px-2 font-mono text-[11px]">{run.trigger_source}</td>
                          <td className="py-1.5 px-2 text-right font-mono">{run.checked_count}</td>
                          <td className="py-1.5 pl-2 text-right font-mono text-emerald-900 font-semibold">
                            {run.verified_count}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-semibold text-slate-900">Remita Biller &amp; Service Discovery</h3>
                  <p className="text-xs text-slate-500">
                    Inspect school Biller IDs, Service Type IDs, and custom fields from Remita.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={discoveringRemita}
                  onClick={handleDiscoverBillers}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-slate-50 disabled:opacity-50"
                >
                  <Search className="w-3.5 h-3.5" /> Discover Billers
                </button>
              </div>
              {billers.length > 0 && (
                <div className="space-y-2 text-xs">
                  <select
                    value={selectedBillerId}
                    onChange={(e) => e.target.value && handleDiscoverServices(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300"
                  >
                    <option value="">Select Remita biller ({billers.length})...</option>
                    {billers.map((b) => (
                      <option key={b.billerId} value={b.billerId}>
                        {b.billerName} ({b.billerId})
                      </option>
                    ))}
                  </select>
                  {serviceTypes.length > 0 && (
                    <div className="border border-slate-200 bg-white p-2 space-y-1 max-h-36 overflow-y-auto">
                      {serviceTypes.map((st) => (
                        <div key={st.serviceTypeId} className="flex items-center justify-between gap-2 py-1 border-b border-slate-100 last:border-0">
                          <div>
                            <div className="font-medium text-slate-900">{st.serviceTypeName}</div>
                            <div className="font-mono text-[11px] text-slate-500">ID: {st.serviceTypeId}</div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleInspectCustomFields(st.serviceTypeId)}
                            className="text-emerald-900 font-medium hover:underline shrink-0"
                          >
                            Inspect Fields
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  {selectedServiceDetail && (
                    <div className="border border-emerald-200 bg-emerald-50/50 p-2.5 text-[11px] font-mono">
                      <div>Service: {selectedServiceDetail.serviceTypeName} ({selectedServiceDetail.serviceTypeId})</div>
                      <div>Part Payment: {String(selectedServiceDetail.acceptPartPayment ?? 'N/A')}</div>
                      <div>
                        Custom Fields: {selectedServiceDetail.customFields?.length || 0}
                      </div>
                    </div>
                  )}
                </div>
              )}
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

      <Dialog open={Boolean(adjustTarget)} onOpenChange={(open) => (!open ? setAdjustTarget(null) : undefined)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Audited Invoice Adjustment</DialogTitle>
            <DialogDescription>
              Apply a discount, scholarship waiver, correction, or refund note to{' '}
              <span className="font-mono font-semibold">{adjustTarget?.invoice_number}</span>.
            </DialogDescription>
          </DialogHeader>
          {adjustTarget && (
            <form onSubmit={handleApplyAdjustment} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <select
                  value={adjustForm.adjustmentType}
                  onChange={(e) =>
                    setAdjustForm({
                      ...adjustForm,
                      adjustmentType: e.target.value as typeof adjustForm.adjustmentType,
                    })
                  }
                  className="px-3 py-2 rounded-lg border border-slate-300"
                >
                  <option value="DISCOUNT">DISCOUNT</option>
                  <option value="SCHOLARSHIP">SCHOLARSHIP</option>
                  <option value="WAIVER">WAIVER</option>
                  <option value="CORRECTION">CORRECTION</option>
                  <option value="REFUND">REFUND</option>
                  <option value="REVERSED">REVERSED</option>
                </select>
                <input
                  type="number"
                  min={1}
                  required
                  placeholder="Amount (NGN)"
                  value={adjustForm.amount}
                  onChange={(e) => setAdjustForm({ ...adjustForm, amount: e.target.value })}
                  className="px-3 py-2 rounded-lg border border-slate-300 font-mono"
                />
              </div>
              {adjustForm.adjustmentType === 'CORRECTION' && (
                <select
                  value={adjustForm.direction}
                  onChange={(e) =>
                    setAdjustForm({ ...adjustForm, direction: e.target.value as typeof adjustForm.direction })
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs"
                >
                  <option value="CREDIT_REDUCE">Reduce Invoice Total (Credit)</option>
                  <option value="DEBIT_INCREASE">Increase Invoice Total (Debit)</option>
                </select>
              )}
              <input
                placeholder="Optional reference code (e.g. SCH-2026-04)"
                value={adjustForm.referenceCode}
                onChange={(e) => setAdjustForm({ ...adjustForm, referenceCode: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs font-mono"
              />
              <textarea
                required
                minLength={5}
                rows={3}
                placeholder="Mandatory audit justification..."
                value={adjustForm.reason}
                onChange={(e) => setAdjustForm({ ...adjustForm, reason: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-xs"
              />
              <DialogFooter>
                <button
                  type="button"
                  onClick={() => setAdjustTarget(null)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium"
                >
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 rounded-lg bg-[#14532D] text-white text-xs font-medium">
                  Apply Adjustment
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
