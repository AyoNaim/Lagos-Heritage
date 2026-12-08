import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Award,
  BookOpen,
  Calendar,
  CreditCard,
  Download,
  FileCheck2,
  MessageSquare,
  Send,
  UserCheck,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch, downloadSignedResource, formatNaira } from '../../lib/api.ts';
import type { AuthUser } from '../../types/domain.ts';
import { RemitaCheckoutModal, type ActiveRemitaPayment } from '../common/RemitaCheckoutModal.tsx';

interface StudentGuardianPortalProps {
  user: AuthUser;
  activeTab: string;
}

interface PortalPayload {
  mode: 'STUDENT' | 'GUARDIAN' | 'APPLICANT' | 'UNLINKED';
  linkedChildren: Array<Record<string, unknown>>;
  activeStudent: Record<string, unknown> | null;
  guardianAccess: {
    relationshipType: string;
    isPrimary: boolean;
    isFinancialContact: boolean;
    isAcademicContact: boolean;
    canViewResults: boolean;
  } | null;
  guardians: Array<{ full_name: string; email: string | null; phone: string | null; relationship_type: string; is_primary: number | boolean }>;
  activePeriod: { id: number; name: string; session_name: string } | null;
  results: Array<{
    id: number;
    period_name: string;
    session_name: string;
    class_name: string;
    arm_name: string;
    status: string;
    class_teacher_remark: string | null;
    principal_remark: string | null;
    promotion_status: string | null;
    subjects: Array<{
      id: number;
      subject_name: string;
      total_score: number;
      grade: string;
      subject_remark: string | null;
      components: Array<{ name: string; code: string; score: number; max_score: number }>;
    }>;
  }>;
  attendanceSummary: { present: number; late: number; absent: number; excused: number; total: number } | null;
  attendanceRecords: Array<{ attendance_date: string; status: string; note: string | null }>;
  timetable: Array<{ day_of_week: string; period_number: number; start_time: string; end_time: string; subject_name: string; teacher_name: string; venue: string }>;
  assignments: Array<{
    id: number;
    title: string;
    subject_name: string;
    teacher_name: string;
    instructions: string;
    due_date: string;
    max_points: number;
    submission_id: number | null;
    submission_text: string | null;
    submission_score: number | null;
    teacher_feedback: string | null;
    submission_status: string | null;
  }>;
  feeObligations: Array<{
    id: number;
    description: string;
    category_name: string;
    period_name: string;
    session_name: string;
    amount_due: number;
    discount_amount: number;
    amount_paid: number;
    due_date: string;
    status: string;
  }>;
  invoices?: Array<{
    id: number;
    invoice_number: string;
    fee_category: string;
    description: string;
    subtotal: number;
    discount: number;
    adjustment_amount: number;
    total_amount: number;
    amount_paid: number;
    status: string;
    active_rrr: string | null;
    active_internal_ref: string | null;
    active_attempt_status: string | null;
    latest_receipt_id: number | null;
    latest_receipt_number: string | null;
    period_name: string | null;
    session_name: string | null;
  }>;
  payments: Array<{
    id: number;
    internal_ref: string;
    rrr: string | null;
    payment_category: string;
    amount: number;
    status: string;
    payment_method: string;
    created_at: string;
    receipt_id: number | null;
    receipt_number: string | null;
  }>;
  correctionRequests: Array<{
    id: number;
    field_name: string;
    proposed_value: string;
    reason: string;
    status: string;
    created_at: string;
  }>;
  messageThreads: Array<{
    id: number;
    subject: string;
    staff_name: string;
    messages: Array<{ id: number; sender_name: string; body: string; created_at: string }>;
  }>;
  classTeachers: Array<{ id: number; full_name: string; subject_name: string }>;
  announcements: Array<{ id: number; title: string; summary: string; body: string; category: string; published_at: string }>;
  events: Array<{ id: number; title: string; event_date: string; location: string; category: string }>;
}

export function StudentGuardianPortal({ activeTab }: StudentGuardianPortalProps) {
  const [selectedChildId, setSelectedChildId] = useState<number | null>(null);
  const [data, setData] = useState<PortalPayload | null>(null);
  const [loading, setLoading] = useState(true);

  const [activePayment, setActivePayment] = useState<ActiveRemitaPayment | null>(null);
  const [customPayAmounts, setCustomPayAmounts] = useState<Record<number, string>>({});
  const [submissionDrafts, setSubmissionDrafts] = useState<Record<number, string>>({});
  const [correctionForm, setCorrectionForm] = useState({ fieldName: 'Home Address', proposedValue: '', reason: '' });
  const [newThread, setNewThread] = useState({ staffUserId: 0, subject: '', body: '' });
  const [threadReplies, setThreadReplies] = useState<Record<number, string>>({});

  const loadContext = useCallback(async (childId?: number | null) => {
    setLoading(true);
    try {
      const qs = childId ? `?studentId=${childId}` : '';
      const res = await apiFetch<PortalPayload>(`/api/portal/context${qs}`);
      setData(res);
      if (res.activeStudent && !childId) {
        setSelectedChildId(Number(res.activeStudent.id));
      }
      if (res.classTeachers.length > 0) {
        setNewThread((prev) => (prev.staffUserId ? prev : { ...prev, staffUserId: res.classTeachers[0].id }));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load portal data.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadContext(selectedChildId);
  }, [loadContext, selectedChildId]);

  const handlePayObligation = async (obligationId: number, maxOutstanding: number) => {
    const customStr = customPayAmounts[obligationId];
    const parsedAmt = customStr ? Number(customStr) : undefined;
    await toast.promise(
      apiFetch<ActiveRemitaPayment>('/api/payments/initiate', {
        method: 'POST',
        body: JSON.stringify({
          purposeType: 'STUDENT_FEE',
          obligationId: Number(obligationId),
          requestedAmount: parsedAmt && parsedAmt > 0 && parsedAmt <= maxOutstanding ? parsedAmt : undefined,
        }),
      }).then((payment) => {
        setActivePayment(payment);
        return payment;
      }),
      {
        loading: 'Initiating Remita fee payment...',
        success: (p) =>
          p.rrr ? `RRR ${p.rrr} ready for checkout.` : `Remita checkout ready (${p.internalRef}).`,
        error: (err) => (err instanceof Error ? err.message : 'Payment initiation failed.'),
      }
    );
  };

  const handleVerifyPendingTx = async (rrr: string | null, internalRef: string) => {
    await toast.promise(
      apiFetch<{ message: string; status: string }>('/api/payments/verify', {
        method: 'POST',
        body: JSON.stringify({ rrr: rrr || undefined, internalRef }),
      }).then(async (res) => {
        await loadContext(selectedChildId);
        return res;
      }),
      {
        loading: 'Checking Remita transaction status...',
        success: (res) => `${res.status}: ${res.message}`,
        error: (err) => (err instanceof Error ? err.message : 'Unable to check payment status.'),
      }
    );
  };

  const handleSubmitAssignment = async (assignmentId: number) => {
    const text = submissionDrafts[assignmentId] || '';
    await toast.promise(
      apiFetch<{ message: string }>(`/api/portal/assignments/${assignmentId}/submit`, {
        method: 'POST',
        body: JSON.stringify({ submissionText: text }),
      }).then(async (res) => {
        await loadContext(selectedChildId);
        return res;
      }),
      {
        loading: 'Submitting assignment work...',
        success: (res) => res.message,
        error: (err) => (err instanceof Error ? err.message : 'Submission failed.'),
      }
    );
  };

  const handleRequestCorrection = async (e: FormEvent) => {
    e.preventDefault();
    if (!data?.activeStudent) return;
    await toast.promise(
      apiFetch<{ message: string }>('/api/portal/profile-corrections', {
        method: 'POST',
        body: JSON.stringify({
          studentId: Number(data.activeStudent.id),
          ...correctionForm,
        }),
      }).then(async (res) => {
        setCorrectionForm({ fieldName: 'Home Address', proposedValue: '', reason: '' });
        await loadContext(selectedChildId);
        return res;
      }),
      {
        loading: 'Sending correction request to Registry...',
        success: (res) => res.message,
        error: (err) => (err instanceof Error ? err.message : 'Failed to submit correction request.'),
      }
    );
  };

  const handleStartThread = async (e: FormEvent) => {
    e.preventDefault();
    if (!data?.activeStudent) return;
    await toast.promise(
      apiFetch('/api/portal/messages', {
        method: 'POST',
        body: JSON.stringify({
          studentId: Number(data.activeStudent.id),
          staffUserId: newThread.staffUserId,
          subject: newThread.subject,
          body: newThread.body,
        }),
      }).then(async () => {
        setNewThread({ staffUserId: data.classTeachers[0]?.id || 0, subject: '', body: '' });
        await loadContext(selectedChildId);
      }),
      {
        loading: 'Delivering message to teacher...',
        success: 'Message sent to teacher.',
        error: (err) => (err instanceof Error ? err.message : 'Unable to send message.'),
      }
    );
  };

  const handleReplyThread = async (threadId: number) => {
    const body = threadReplies[threadId] || '';
    if (!body.trim()) return;
    await toast.promise(
      apiFetch('/api/portal/messages', {
        method: 'POST',
        body: JSON.stringify({ threadId, body }),
      }).then(async () => {
        setThreadReplies((prev) => ({ ...prev, [threadId]: '' }));
        await loadContext(selectedChildId);
      }),
      {
        loading: 'Sending reply...',
        success: 'Reply sent.',
        error: (err) => (err instanceof Error ? err.message : 'Unable to send reply.'),
      }
    );
  };

  if (loading && !data) {
    return (
      <div className="space-y-4">
        <div className="h-10 bg-slate-200 rounded-lg animate-pulse w-1/3" />
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="h-28 bg-slate-200 rounded-xl animate-pulse" />
          <div className="h-28 bg-slate-200 rounded-xl animate-pulse" />
          <div className="h-28 bg-slate-200 rounded-xl animate-pulse" />
        </div>
      </div>
    );
  }

  if (!data || !data.activeStudent) {
    return (
      <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-8 text-center space-y-2">
        <h2 className="text-lg font-semibold text-slate-900">No Enrolled Student Record Linked</h2>
        <p className="text-sm text-slate-600">
          Student portal access is granted only after formal admission and registry enrolment confirmation.
        </p>
      </div>
    );
  }

  const student = data.activeStudent;
  const fullName = [student.first_name, student.middle_name, student.last_name].filter(Boolean).join(' ');
  const totalOutstanding = data.feeObligations.reduce(
    (sum, ob) => sum + Math.max(0, ob.amount_due - ob.discount_amount - ob.amount_paid),
    0
  );

  return (
    <div className="space-y-6">
      <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="text-xs text-slate-500">
            {data.mode === 'GUARDIAN'
              ? `Guardian View (${data.guardianAccess?.relationshipType || 'Verified Parent'})`
              : 'Enrolled Student Account'}
            {' · '}
            {data.activePeriod?.session_name} ({data.activePeriod?.name})
          </p>
          <h2 className="text-lg sm:text-xl font-semibold text-slate-900 mt-0.5 break-words">
            {fullName} — <span className="font-mono text-sm sm:text-base text-emerald-900">{String(student.admission_number)}</span>
          </h2>
          <p className="text-xs text-slate-600 mt-1">
            Class: <strong>{String(student.class_name || 'Unassigned')} {String(student.arm_name || '')}</strong> · Status:{' '}
            {String(student.academic_status)}
          </p>
        </div>

        {data.mode === 'GUARDIAN' && data.linkedChildren.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-slate-500 mr-1">Switch Child:</span>
            {data.linkedChildren.map((child) => {
              const cid = Number(child.id);
              const active = cid === Number(student.id);
              return (
                <button
                  key={cid}
                  type="button"
                  onClick={() => setSelectedChildId(cid)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-[#14532D] text-white border-[#14532D]'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {String(child.first_name)} ({String(child.class_name || '')} {String(child.arm_name || '')})
                </button>
              );
            })}
          </div>
        )}
      </div>

      {activeTab === 'overview' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-5">
              <p className="text-xs text-slate-500">Outstanding Balance</p>
              <p className="text-2xl font-mono font-semibold text-slate-900 tabular-nums mt-1">{formatNaira(totalOutstanding)}</p>
              <p className="text-xs text-slate-500 mt-1">
                {data.feeObligations.filter((f) => f.status !== 'PAID').length} pending obligation(s)
              </p>
            </div>
            <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-5">
              <p className="text-xs text-slate-500">Term Attendance</p>
              <p className="text-2xl font-mono font-semibold text-slate-900 tabular-nums mt-1">
                {data.attendanceSummary?.total
                  ? `${Math.round(((Number(data.attendanceSummary.present || 0) + Number(data.attendanceSummary.late || 0)) / Number(data.attendanceSummary.total)) * 100)}%`
                  : 'N/A'}
              </p>
              <p className="text-xs text-slate-500 mt-1">
                {data.attendanceSummary?.present || 0} present · {data.attendanceSummary?.late || 0} late ·{' '}
                {data.attendanceSummary?.absent || 0} absent
              </p>
            </div>
            <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-5">
              <p className="text-xs text-slate-500">Published Report Cards</p>
              <p className="text-2xl font-mono font-semibold text-slate-900 tabular-nums mt-1">{data.results.length}</p>
              <p className="text-xs text-slate-500 mt-1">Verified academic terms</p>
            </div>
            <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-5">
              <p className="text-xs text-slate-500">Pending Assignments</p>
              <p className="text-2xl font-mono font-semibold text-slate-900 tabular-nums mt-1">
                {data.assignments.filter((a) => !a.submission_id).length}
              </p>
              <p className="text-xs text-slate-500 mt-1">Out of {data.assignments.length} assigned</p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-5 space-y-3">
              <h3 className="font-semibold text-slate-900 flex items-center gap-2">
                <Calendar className="w-4 h-4 text-emerald-900" /> Timetable Preview
              </h3>
              {data.timetable.length === 0 ? (
                <p className="text-sm text-slate-500">No classes published for this arm yet.</p>
              ) : (
                <div className="divide-y divide-slate-100 text-sm">
                  {data.timetable.slice(0, 5).map((t, i) => (
                    <div key={i} className="py-2 flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <span className="font-medium text-slate-900">{t.subject_name}</span>
                        <span className="text-xs text-slate-500 ml-2">({t.venue})</span>
                      </div>
                      <span className="font-mono text-xs text-slate-600 tabular-nums shrink-0">
                        {t.day_of_week.slice(0, 3)} · {t.start_time}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-5 space-y-3">
              <h3 className="font-semibold text-slate-900">School Announcements</h3>
              <div className="divide-y divide-slate-100">
                {(data.announcements || []).slice(0, 4).map((a) => (
                  <div key={a.id} className="py-2.5 space-y-0.5">
                    <p className="text-xs text-slate-500">
                      {a.category} · {String(a.published_at).slice(0, 10)}
                    </p>
                    <p className="text-sm font-medium text-slate-900">{a.title}</p>
                    <p className="text-xs text-slate-600">{a.summary}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'results' && (
        <div className="space-y-6">
          <div className="flex items-center justify-between">
            <h3 className="text-lg font-semibold text-slate-900 flex items-center gap-2">
              <Award className="w-5 h-5 text-emerald-900 shrink-0" /> Verified Academic Results &amp; Report Cards
            </h3>
          </div>
          {data.results.length === 0 ? (
            <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-8 text-center text-sm text-slate-600">
              No published report cards are available yet for this student. Results appear only after Academic Administration review and publication.
            </div>
          ) : (
            data.results.map((res) => (
              <div key={res.id} className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 pb-4">
                  <div className="min-w-0">
                    <p className="text-xs font-mono text-slate-500">
                      {res.session_name} · {res.period_name} · {res.class_name} {res.arm_name}
                    </p>
                    <h4 className="text-lg font-semibold text-slate-900">Termly Academic Report</h4>
                    {res.promotion_status && (
                      <p className="text-xs font-medium text-emerald-900 mt-0.5">{res.promotion_status}</p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      toast.promise(
                        downloadSignedResource('REPORT_CARD', res.id, `report-card-${res.session_name}-${res.period_name}.pdf`),
                        {
                          loading: 'Generating signed report card PDF...',
                          success: 'Report card downloaded.',
                          error: (e) => (e instanceof Error ? e.message : 'Download failed.'),
                        }
                      )
                    }
                    className="px-4 py-2 rounded-lg bg-[#14532D] text-white text-xs font-medium hover:bg-emerald-900 inline-flex items-center gap-2 whitespace-nowrap self-start"
                  >
                    <Download className="w-4 h-4" /> Download PDF Report Card
                  </button>
                </div>

                <div className="overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
                  <table className="w-full min-w-[540px] text-sm text-left">
                    <thead>
                      <tr className="border-b border-slate-200 text-xs text-slate-500">
                        <th className="py-2 pr-4 font-medium">Subject</th>
                        <th className="py-2 px-3 font-medium">Assessment Breakdown</th>
                        <th className="py-2 px-3 font-medium text-right">Total</th>
                        <th className="py-2 px-3 font-medium text-center">Grade</th>
                        <th className="py-2 pl-3 font-medium">Teacher Remark</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {res.subjects.map((sub) => (
                        <tr key={sub.id} className="hover:bg-slate-50/60">
                          <td className="py-2.5 pr-4 font-medium text-slate-900">{sub.subject_name}</td>
                          <td className="py-2.5 px-3 text-xs font-mono text-slate-600 tabular-nums">
                            {sub.components.map((c) => `${c.code}:${c.score}/${c.max_score}`).join(' · ')}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono font-semibold text-slate-900 tabular-nums">{sub.total_score}</td>
                          <td className="py-2.5 px-3 text-center font-mono font-semibold text-emerald-900">{sub.grade}</td>
                          <td className="py-2.5 pl-3 text-xs text-slate-600">{sub.subject_remark || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 text-xs text-slate-700 bg-slate-50 rounded-lg p-4 border border-slate-200">
                  <div>
                    <span className="font-semibold text-slate-900 block mb-0.5">Class Teacher Remarks</span>
                    <span>{res.class_teacher_remark || '—'}</span>
                  </div>
                  <div>
                    <span className="font-semibold text-slate-900 block mb-0.5">Principal Remarks</span>
                    <span>{res.principal_remark || '—'}</span>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {activeTab === 'fees' && (
        <div className="space-y-6">
          <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-4">
            <h3 className="text-lg font-semibold text-slate-900 flex items-center gap-2">
              <CreditCard className="w-5 h-5 text-emerald-900 shrink-0" /> Fee Obligations &amp; Remita Payment
            </h3>
            {data.guardianAccess && !data.guardianAccess.isFinancialContact ? (
              <p className="text-sm text-slate-600">Financial access is restricted to designated financial contacts.</p>
            ) : (
              <div className="divide-y divide-slate-200">
                {data.feeObligations.map((ob) => {
                  const netDue = ob.amount_due - ob.discount_amount;
                  const outstanding = Math.max(0, netDue - ob.amount_paid);
                  return (
                    <div key={ob.id} className="py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                      <div className="space-y-1 min-w-0">
                        <p className="text-xs text-slate-500">
                          {ob.category_name} · {ob.session_name} ({ob.period_name}) · Due {ob.due_date}
                        </p>
                        <p className="font-medium text-slate-900">{ob.description}</p>
                        <p className="text-xs font-mono tabular-nums text-slate-600 break-words">
                          Billed: {formatNaira(netDue)} · Paid: {formatNaira(ob.amount_paid)} · Outstanding:{' '}
                          <strong className="text-slate-900">{formatNaira(outstanding)}</strong> ({ob.status})
                        </p>
                      </div>
                      {outstanding > 0 && (
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="number"
                            min={1000}
                            max={outstanding}
                            placeholder={`Full (${outstanding})`}
                            value={customPayAmounts[ob.id] || ''}
                            onChange={(e) => setCustomPayAmounts((p) => ({ ...p, [ob.id]: e.target.value }))}
                            className="w-full sm:w-36 px-3 py-2 rounded-lg border border-slate-300 text-xs font-mono tabular-nums"
                          />
                          <button
                            type="button"
                            onClick={() => handlePayObligation(ob.id, outstanding)}
                            className="w-full sm:w-auto px-4 py-2 rounded-lg bg-[#14532D] text-white text-xs font-medium hover:bg-emerald-900 whitespace-nowrap"
                          >
                            Pay via Remita
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {data.invoices && data.invoices.length > 0 && (
            <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-4">
              <h3 className="text-lg font-semibold text-slate-900">Student Fee Invoices &amp; Active Remita RRRs</h3>
              <div className="overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
                <table className="w-full min-w-[600px] text-xs text-left">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2 pr-3 font-medium">Invoice #</th>
                      <th className="py-2 px-3 font-medium">Description</th>
                      <th className="py-2 px-3 font-medium text-right">Total</th>
                      <th className="py-2 px-3 font-medium text-right">Paid</th>
                      <th className="py-2 px-3 font-medium">RRR / Status</th>
                      <th className="py-2 pl-3 font-medium text-right">Documents</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.invoices.map((inv) => (
                      <tr key={inv.id}>
                        <td className="py-2.5 pr-3 font-mono font-semibold text-slate-800">{inv.invoice_number}</td>
                        <td className="py-2.5 px-3 text-slate-800">
                          <div>{inv.description}</div>
                          <div className="text-[11px] text-slate-500">{inv.fee_category}</div>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">{formatNaira(inv.total_amount)}</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-emerald-900">
                          {formatNaira(inv.amount_paid)}
                        </td>
                        <td className="py-2.5 px-3 font-mono">
                          <div>{inv.status}</div>
                          {inv.active_rrr && <div className="text-[11px] text-slate-500">RRR {inv.active_rrr}</div>}
                        </td>
                        <td className="py-2.5 pl-3 text-right space-x-2 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() =>
                              toast.promise(
                                downloadSignedResource('INVOICE', inv.id, `${inv.invoice_number}.pdf`),
                                {
                                  loading: 'Downloading Invoice PDF...',
                                  success: 'Invoice PDF downloaded.',
                                  error: (e) => (e instanceof Error ? e.message : 'Download failed.'),
                                }
                              )
                            }
                            className="text-slate-700 font-medium hover:underline inline-flex items-center gap-1"
                          >
                            <Download className="w-3 h-3" /> Invoice
                          </button>
                          {inv.latest_receipt_id && (
                            <button
                              type="button"
                              onClick={() =>
                                toast.promise(
                                  downloadSignedResource(
                                    'RECEIPT',
                                    inv.latest_receipt_id!,
                                    `${inv.latest_receipt_number || 'receipt'}.pdf`
                                  ),
                                  {
                                    loading: 'Downloading Receipt PDF...',
                                    success: 'Official Receipt downloaded.',
                                    error: (e) => (e instanceof Error ? e.message : 'Download failed.'),
                                  }
                                )
                              }
                              className="text-emerald-900 font-medium hover:underline inline-flex items-center gap-1"
                            >
                              <Download className="w-3 h-3" /> Receipt
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-4">
            <h3 className="text-lg font-semibold text-slate-900">Immutable Payment History &amp; Official Receipts</h3>
            <div className="overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
              <table className="w-full min-w-[520px] text-sm text-left">
                <thead>
                  <tr className="border-b border-slate-200 text-xs text-slate-500">
                    <th className="py-2 pr-3 font-medium">Reference / RRR</th>
                    <th className="py-2 px-3 font-medium">Category</th>
                    <th className="py-2 px-3 font-medium text-right">Amount</th>
                    <th className="py-2 px-3 font-medium">Status</th>
                    <th className="py-2 pl-3 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.payments.map((tx) => (
                    <tr key={tx.id}>
                      <td className="py-2.5 pr-3 font-mono text-xs text-slate-700">
                        <div>{tx.internal_ref}</div>
                        {tx.rrr && <div className="text-slate-500">RRR: {tx.rrr}</div>}
                      </td>
                      <td className="py-2.5 px-3 text-slate-900">{tx.payment_category}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums font-medium">{formatNaira(tx.amount)}</td>
                      <td className="py-2.5 px-3 text-xs font-semibold">
                        <span className={tx.status === 'VERIFIED' ? 'text-emerald-800' : tx.status === 'FAILED' ? 'text-red-700' : 'text-amber-700'}>
                          {tx.status}
                        </span>
                      </td>
                      <td className="py-2.5 pl-3 text-right">
                        {tx.receipt_id ? (
                          <button
                            type="button"
                            onClick={() =>
                              toast.promise(downloadSignedResource('RECEIPT', tx.receipt_id!, `${tx.receipt_number}.pdf`), {
                                loading: 'Downloading receipt PDF...',
                                success: 'Receipt downloaded.',
                                error: (e) => (e instanceof Error ? e.message : 'Download failed.'),
                              })
                            }
                            className="text-xs font-medium text-emerald-900 hover:underline inline-flex items-center gap-1"
                          >
                            <Download className="w-3.5 h-3.5" /> Receipt PDF
                          </button>
                        ) : tx.status === 'PENDING' ? (
                          <button
                            type="button"
                            onClick={() => handleVerifyPendingTx(tx.rrr, tx.internal_ref)}
                            className="text-xs font-medium text-slate-700 hover:underline"
                          >
                            Verify Status
                          </button>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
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

      {activeTab === 'academics' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="font-semibold text-slate-900 flex items-center gap-2">
                <Calendar className="w-4 h-4 text-emerald-900 shrink-0" /> Weekly Class Timetable
              </h3>
              {Boolean(student.class_arm_id) && (
                <button
                  type="button"
                  onClick={() =>
                    toast.promise(
                      downloadSignedResource(
                        'CLASS_TIMETABLE',
                        Number(student.class_arm_id),
                        `class-timetable-${String(student.class_name || '')}-${String(student.arm_name || '')}.pdf`
                      ),
                      {
                        loading: 'Generating signed class timetable PDF...',
                        success: 'Class timetable PDF downloaded.',
                        error: (e) => (e instanceof Error ? e.message : 'Download failed.'),
                      }
                    )
                  }
                  className="px-3 py-1.5 rounded-lg bg-[#14532D] text-white text-xs font-medium hover:bg-emerald-900 inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" /> Timetable PDF
                </button>
              )}
            </div>
            {data.timetable.length === 0 ? (
              <p className="text-xs text-slate-500">No timetable slots published for this class arm yet.</p>
            ) : (
              <div className="overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
                <table className="w-full min-w-[640px] text-xs text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-stone-50 text-slate-600">
                      <th className="py-2 px-2.5 font-semibold">Period</th>
                      {['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'].map((day) => (
                        <th key={day} className="py-2 px-2.5 font-semibold">
                          {day.slice(0, 3)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {Array.from(new Set(data.timetable.map((t) => t.period_number)))
                      .sort((a, b) => a - b)
                      .map((periodNum) => (
                        <tr key={periodNum} className="align-top">
                          <td className="py-2.5 px-2.5 font-mono font-semibold text-slate-700 bg-stone-50/60">
                            P{periodNum}
                          </td>
                          {['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'].map((day) => {
                            const slot = data.timetable.find(
                              (t) => t.day_of_week === day && t.period_number === periodNum
                            );
                            return (
                              <td key={day} className="py-2 px-2.5 border-l border-slate-100">
                                {slot ? (
                                  <div>
                                    <p className="font-semibold text-slate-900">{slot.subject_name}</p>
                                    <p className="text-[11px] text-slate-600">{slot.teacher_name}</p>
                                    <p className="font-mono text-[10px] text-slate-500">
                                      {slot.start_time} · {slot.venue}
                                    </p>
                                  </div>
                                ) : (
                                  <span className="text-slate-300">—</span>
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-4">
            <h3 className="font-semibold text-slate-900 flex items-center gap-2">
              <UserCheck className="w-4 h-4 text-emerald-900 shrink-0" /> Attendance Log
            </h3>
            <div className="divide-y divide-slate-100 text-sm">
              {data.attendanceRecords.map((a, idx) => (
                <div key={idx} className="py-2.5 flex items-center justify-between">
                  <span className="font-mono text-xs text-slate-600 tabular-nums">{a.attendance_date}</span>
                  <span
                    className={`text-xs font-semibold ${
                      a.status === 'PRESENT' ? 'text-emerald-800' : a.status === 'LATE' ? 'text-amber-700' : 'text-red-700'
                    }`}
                  >
                    {a.status}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'homework' && (
        <div className="space-y-4">
          <h3 className="text-lg font-semibold text-slate-900 flex items-center gap-2">
            <BookOpen className="w-5 h-5 text-emerald-900 shrink-0" /> Assignments &amp; Homework
          </h3>
          {data.assignments.map((a) => (
            <div key={a.id} className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <p className="text-xs text-slate-500">
                    {a.subject_name} · {a.teacher_name} · Due {a.due_date}
                  </p>
                  <h4 className="text-base font-semibold text-slate-900">{a.title}</h4>
                </div>
                <span className="text-xs font-mono text-slate-600 tabular-nums">Max: {a.max_points} pts</span>
              </div>
              <p className="text-sm text-slate-700">{a.instructions}</p>

              {a.submission_id ? (
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 text-xs space-y-1">
                  <p className="font-semibold text-emerald-900">
                    Status: {a.submission_status} {a.submission_score !== null ? `· Score: ${a.submission_score}/${a.max_points}` : ''}
                  </p>
                  <p className="text-slate-700">{a.submission_text}</p>
                  {a.teacher_feedback && <p className="text-slate-600 italic">Feedback: {a.teacher_feedback}</p>}
                </div>
              ) : data.mode === 'STUDENT' ? (
                <div className="flex flex-col sm:flex-row gap-2 pt-1">
                  <input
                    placeholder="Enter your assignment response or work link..."
                    value={submissionDrafts[a.id] || ''}
                    onChange={(e) => setSubmissionDrafts((p) => ({ ...p, [a.id]: e.target.value }))}
                    className="flex-1 min-w-0 px-3.5 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => handleSubmitAssignment(a.id)}
                    className="px-4 py-2 rounded-lg bg-[#14532D] text-white text-xs font-medium hover:bg-emerald-900 inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <Send className="w-3.5 h-3.5" /> Submit Work
                  </button>
                </div>
              ) : (
                <p className="text-xs text-slate-500">Not yet submitted by student.</p>
              )}
            </div>
          ))}
        </div>
      )}

      {activeTab === 'profile' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-4">
            <h3 className="font-semibold text-slate-900 flex items-center gap-2">
              <FileCheck2 className="w-4 h-4 text-emerald-900 shrink-0" /> Verified Student Profile (Read-Only)
            </h3>
            <dl className="divide-y divide-slate-100 text-sm">
              <div className="py-2.5 flex flex-wrap justify-between gap-2">
                <dt className="text-slate-500">Full Name</dt>
                <dd className="font-medium text-right">{fullName}</dd>
              </div>
              <div className="py-2.5 flex flex-wrap justify-between gap-2">
                <dt className="text-slate-500">Admission Number</dt>
                <dd className="font-mono">{String(student.admission_number)}</dd>
              </div>
              <div className="py-2.5 flex flex-wrap justify-between gap-2">
                <dt className="text-slate-500">Current Class</dt>
                <dd>
                  {String(student.class_name || '')} {String(student.arm_name || '')}
                </dd>
              </div>
              <div className="py-2.5 flex flex-wrap justify-between gap-2">
                <dt className="text-slate-500">Date of Birth</dt>
                <dd className="font-mono">{String(student.date_of_birth)}</dd>
              </div>
              <div className="py-2.5 flex flex-wrap justify-between gap-2">
                <dt className="text-slate-500">Gender</dt>
                <dd>{String(student.gender)}</dd>
              </div>
              <div className="py-2.5 flex flex-wrap justify-between gap-2">
                <dt className="text-slate-500">Address</dt>
                <dd className="sm:text-right max-w-xs break-words">{String(student.address)}</dd>
              </div>
              <div className="py-2.5 flex flex-wrap justify-between gap-2">
                <dt className="text-slate-500">Admission Date</dt>
                <dd className="font-mono">{String(student.admission_date)}</dd>
              </div>
            </dl>
            <div className="pt-2 border-t border-slate-200">
              <p className="text-xs font-semibold text-slate-700 mb-2">Verified Guardians</p>
              {data.guardians.map((g, i) => (
                <p key={i} className="text-xs text-slate-600 break-words">
                  {g.full_name} ({g.relationship_type}) · {g.phone || g.email}
                </p>
              ))}
            </div>
          </div>

          <div className="lg:col-span-5 space-y-6">
            <form onSubmit={handleRequestCorrection} className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-4">
              <h3 className="font-semibold text-slate-900">Request Identity / Contact Correction</h3>
              <p className="text-xs text-slate-600">
                Sensitive identity records cannot be modified directly. Submit a verified request for Registry approval.
              </p>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Field to Correct</label>
                <select
                  value={correctionForm.fieldName}
                  onChange={(e) => {
                    const nextField = e.target.value;
                    setCorrectionForm({
                      ...correctionForm,
                      fieldName: nextField,
                      proposedValue: nextField === 'Gender' ? 'Female' : '',
                    });
                  }}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                >
                  <option>Home Address</option>
                  <option>Full Name</option>
                  <option>Date of Birth</option>
                  <option>Guardian Contact</option>
                  <option>Gender</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Proposed Value</label>
                {correctionForm.fieldName === 'Gender' ? (
                  <select
                    required
                    value={correctionForm.proposedValue || 'Female'}
                    onChange={(e) => setCorrectionForm({ ...correctionForm, proposedValue: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  >
                    <option value="Female">Female</option>
                    <option value="Male">Male</option>
                  </select>
                ) : (
                  <input
                    required
                    value={correctionForm.proposedValue}
                    onChange={(e) => setCorrectionForm({ ...correctionForm, proposedValue: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                )}
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Reason</label>
                <textarea
                  required
                  rows={2}
                  value={correctionForm.reason}
                  onChange={(e) => setCorrectionForm({ ...correctionForm, reason: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <button type="submit" className="w-full py-2.5 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800">
                Submit Correction Request
              </button>
            </form>

            {data.correctionRequests.length > 0 && (
              <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-5 space-y-2">
                <p className="text-xs font-semibold text-slate-800">Recent Requests</p>
                {data.correctionRequests.map((cr) => (
                  <div key={cr.id} className="text-xs text-slate-600 border-t border-slate-100 pt-2">
                    <strong>{cr.field_name}:</strong> {cr.proposed_value} ({cr.status})
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {activeTab === 'messages' && data.mode === 'GUARDIAN' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <form onSubmit={handleStartThread} className="lg:col-span-5 bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-4">
            <h3 className="font-semibold text-slate-900 flex items-center gap-2">
              <MessageSquare className="w-4 h-4 text-emerald-900 shrink-0" /> Contact Child’s Assigned Teacher
            </h3>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Assigned Staff Member</label>
              <select
                value={newThread.staffUserId}
                onChange={(e) => setNewThread({ ...newThread, staffUserId: Number(e.target.value) })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
              >
                {data.classTeachers.map((t) => (
                  <option key={`${t.id}-${t.subject_name}`} value={t.id}>
                    {t.full_name} ({t.subject_name})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Subject</label>
              <input
                required
                value={newThread.subject}
                onChange={(e) => setNewThread({ ...newThread, subject: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Message</label>
              <textarea
                required
                rows={3}
                value={newThread.body}
                onChange={(e) => setNewThread({ ...newThread, body: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
              />
            </div>
            <button type="submit" className="w-full py-2.5 rounded-lg bg-[#14532D] text-white text-xs font-medium hover:bg-emerald-900">
              Send Message
            </button>
          </form>

          <div className="lg:col-span-7 space-y-4">
            {data.messageThreads.map((t) => (
              <div key={t.id} className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-5 space-y-3">
                <div className="border-b border-slate-100 pb-2">
                  <p className="text-xs text-slate-500">With {t.staff_name}</p>
                  <h4 className="font-semibold text-slate-900 text-sm">{t.subject}</h4>
                </div>
                <div className="space-y-2 max-h-60 overflow-y-auto">
                  {t.messages.map((m) => (
                    <div key={m.id} className="text-xs bg-slate-50 rounded-lg p-3">
                      <p className="font-semibold text-slate-800">{m.sender_name}</p>
                      <p className="text-slate-700 mt-0.5">{m.body}</p>
                    </div>
                  ))}
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    placeholder="Write a reply..."
                    value={threadReplies[t.id] || ''}
                    onChange={(e) => setThreadReplies((p) => ({ ...p, [t.id]: e.target.value }))}
                    className="flex-1 min-w-0 px-3 py-2 rounded-lg border border-slate-300 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => handleReplyThread(t.id)}
                    className="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium whitespace-nowrap"
                  >
                    Reply
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {activePayment && (
        <RemitaCheckoutModal
          payment={activePayment}
          onClose={() => setActivePayment(null)}
          onSettled={() => loadContext(selectedChildId)}
        />
      )}
    </div>
  );
}
