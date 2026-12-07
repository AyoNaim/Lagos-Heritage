import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, FileText, UserPlus } from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch, downloadSignedResource } from '../../lib/api.ts';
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

interface AdminApplication {
  id: number;
  application_ref: string;
  applicant_email: string;
  period_title: string;
  intended_class_name: string;
  candidate_first_name: string;
  candidate_last_name: string;
  previous_school: string;
  guardian_name: string;
  guardian_phone: string;
  status: string;
  application_fee_paid: number | boolean;
  acceptance_fee_paid: number | boolean;
  enrolled_student_id: number | null;
  documents: Array<{ id: number; document_type: string; original_filename: string }>;
}

interface ClassArmOption {
  class_arm_id?: number;
  id?: number;
  class_name: string;
  arm_name: string;
}

export function AdmissionsAdminPanel({ onRefreshOverview }: { onRefreshOverview: () => void }) {
  const [applications, setApplications] = useState<AdminApplication[]>([]);
  const [classArms, setClassArms] = useState<Array<{ id: number; class_name: string; arm_name: string }>>([]);
  const [statusFilter, setStatusFilter] = useState('');
  const [decisionNote, setDecisionNote] = useState<Record<number, string>>({});
  const [enrolArm, setEnrolArm] = useState<Record<number, number>>({});
  const [enrolPin, setEnrolPin] = useState<Record<number, string>>({});
  const [rejectTarget, setRejectTarget] = useState<AdminApplication | null>(null);

  const load = useCallback(async () => {
    try {
      const qs = statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : '';
      const [admRes, acadRes] = await Promise.all([
        apiFetch<{ applications: AdminApplication[] }>(`/api/admissions/admin/list${qs}`),
        apiFetch<{ classArms: ClassArmOption[] }>('/api/admin/academics'),
      ]);
      setApplications(admRes.applications);
      setClassArms(
        acadRes.classArms.map((ca) => ({
          id: Number(ca.class_arm_id || ca.id || 0),
          class_name: ca.class_name,
          arm_name: ca.arm_name,
        }))
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to load admissions.');
    }
  }, [statusFilter]);

  useEffect(() => {
    load();
  }, [load]);

  const handleDecision = async (appId: number, decision: string) => {
    const note = decisionNote[appId] || `Reviewed and marked ${decision} by Admissions Office`;
    await toast.promise(
      apiFetch(`/api/admissions/admin/${appId}/decision`, {
        method: 'POST',
        body: JSON.stringify({ decision, note }),
      }).then(async () => {
        setRejectTarget(null);
        await load();
        onRefreshOverview();
      }),
      {
        loading: `Updating application #${appId} decision...`,
        success: `Application #${appId} marked ${decision}.`,
        error: (err) => (err instanceof Error ? err.message : 'Failed to update decision.'),
      }
    );
  };

  const handleEnrol = async (appId: number) => {
    const classArmId = enrolArm[appId] || classArms[0]?.id;
    if (!classArmId) return;
    await toast.promise(
      apiFetch<{ admissionNumber: string; activationPin: string }>(`/api/admissions/admin/${appId}/enrol`, {
        method: 'POST',
        body: JSON.stringify({
          classArmId,
          activationPin: enrolPin[appId] || undefined,
          requireAcceptanceFee: false,
        }),
      }).then(async (res) => {
        await load();
        onRefreshOverview();
        return res;
      }),
      {
        loading: 'Executing transactional enrolment into school registry...',
        success: (res) => `Enrolled! Admission No: ${res.admissionNumber} · Student PIN: ${res.activationPin}`,
        error: (err) => (err instanceof Error ? err.message : 'Enrolment conversion failed.'),
      }
    );
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <h3 className="text-lg font-semibold text-slate-900">Admissions Review &amp; Enrolment Conversion</h3>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-3 py-2 rounded-lg border border-slate-300 text-xs font-medium self-start sm:self-auto"
        >
          <option value="">All Statuses</option>
          <option value="SUBMITTED">SUBMITTED</option>
          <option value="UNDER_REVIEW">UNDER REVIEW</option>
          <option value="ACCEPTED">ACCEPTED</option>
          <option value="ENROLMENT_PENDING">ENROLMENT PENDING</option>
          <option value="ENROLLED">ENROLLED</option>
          <option value="WAITLISTED">WAITLISTED</option>
          <option value="REJECTED">REJECTED</option>
        </select>
      </div>

      <div className="space-y-4">
        {applications.map((app) => (
          <div key={app.id} className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div className="min-w-0">
                <p className="font-mono text-xs text-slate-500">
                  {app.application_ref} · {app.period_title}
                </p>
                <h4 className="font-semibold text-slate-900">
                  {app.candidate_first_name} {app.candidate_last_name} — Intended: {app.intended_class_name}
                </h4>
                <p className="text-xs text-slate-600 break-words">
                  Previous: {app.previous_school} · Guardian: {app.guardian_name} ({app.guardian_phone})
                </p>
              </div>
              <div className="sm:text-right text-xs shrink-0">
                <div className="font-semibold text-slate-900">{app.status}</div>
                <div className={app.application_fee_paid ? 'text-emerald-800' : 'text-amber-700'}>
                  App Fee: {app.application_fee_paid ? 'VERIFIED PAID' : 'UNPAID'}
                </div>
              </div>
            </div>

            {app.documents.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {app.documents.map((doc) => (
                  <button
                    key={doc.id}
                    type="button"
                    onClick={() =>
                      toast.promise(downloadSignedResource('ADMISSION_DOC', doc.id, doc.original_filename), {
                        loading: 'Preparing signed document...',
                        success: `${doc.document_type} downloaded.`,
                        error: (e) => (e instanceof Error ? e.message : 'Download failed.'),
                      })
                    }
                    className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"
                  >
                    <FileText className="w-3.5 h-3.5" /> {doc.document_type}
                  </button>
                ))}
              </div>
            )}

            {app.status !== 'ENROLLED' ? (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 pt-1">
                <div className="lg:col-span-7 flex flex-wrap gap-2 items-center">
                  <input
                    placeholder="Decision / officer review note..."
                    value={decisionNote[app.id] || ''}
                    onChange={(e) => setDecisionNote((p) => ({ ...p, [app.id]: e.target.value }))}
                    className="flex-1 min-w-[160px] px-3 py-1.5 rounded-lg border border-slate-300 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => handleDecision(app.id, 'UNDER_REVIEW')}
                    className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-medium hover:bg-slate-50"
                  >
                    Review
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDecision(app.id, 'ACCEPTED')}
                    className="px-3 py-1.5 rounded-lg bg-emerald-900 text-white text-xs font-medium hover:bg-emerald-800"
                  >
                    Accept
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDecision(app.id, 'WAITLISTED')}
                    className="px-3 py-1.5 rounded-lg border border-amber-300 text-amber-800 text-xs font-medium hover:bg-amber-50"
                  >
                    Waitlist
                  </button>
                  <button
                    type="button"
                    onClick={() => setRejectTarget(app)}
                    className="px-3 py-1.5 rounded-lg border border-red-200 text-red-700 text-xs font-medium hover:bg-red-50"
                  >
                    Reject
                  </button>
                </div>

                {['ACCEPTED', 'ENROLMENT_PENDING'].includes(app.status) && (
                  <div className="lg:col-span-5 flex flex-wrap items-center gap-2 bg-emerald-50/60 border border-emerald-200 rounded-lg p-2.5">
                    <select
                      value={enrolArm[app.id] || classArms[0]?.id || ''}
                      onChange={(e) => setEnrolArm((p) => ({ ...p, [app.id]: Number(e.target.value) }))}
                      className="px-2 py-1.5 rounded border border-slate-300 text-xs bg-white"
                    >
                      {classArms.map((ca) => (
                        <option key={ca.id} value={ca.id}>
                          {ca.class_name} {ca.arm_name}
                        </option>
                      ))}
                    </select>
                    <input
                      placeholder="PIN (optional)"
                      value={enrolPin[app.id] || ''}
                      onChange={(e) => setEnrolPin((p) => ({ ...p, [app.id]: e.target.value }))}
                      className="w-24 px-2 py-1.5 rounded border border-slate-300 text-xs font-mono bg-white"
                    />
                    <button
                      type="button"
                      onClick={() => handleEnrol(app.id)}
                      className="px-3 py-1.5 rounded bg-[#14532D] text-white text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap"
                    >
                      <UserPlus className="w-3.5 h-3.5" /> Enrol Student
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <p className="text-xs font-medium text-emerald-800 inline-flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 shrink-0" /> Converted to permanent student record (ID #{app.enrolled_student_id}).
              </p>
            )}
          </div>
        ))}
      </div>

      <AlertDialog open={Boolean(rejectTarget)} onOpenChange={(open) => (!open ? setRejectTarget(null) : undefined)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reject Admission Application?</AlertDialogTitle>
            <AlertDialogDescription>
              You are about to mark application <strong>{rejectTarget?.application_ref}</strong> for{' '}
              <strong>
                {rejectTarget?.candidate_first_name} {rejectTarget?.candidate_last_name}
              </strong>{' '}
              as REJECTED. This decision is recorded in the applicant portal and audit trail.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-700 hover:bg-red-800"
              onClick={() => {
                if (rejectTarget) handleDecision(rejectTarget.id, 'REJECTED');
              }}
            >
              Confirm Rejection
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
