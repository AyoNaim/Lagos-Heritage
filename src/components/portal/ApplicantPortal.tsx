import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { CheckCircle2, CreditCard, Download, FileText, Plus, Send, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch, downloadSignedResource, formatNaira } from '../../lib/api.ts';
import type { AuthUser, PublicBootstrapData } from '../../types/domain.ts';
import { RemitaCheckoutModal, type ActiveRemitaPayment } from '../common/RemitaCheckoutModal.tsx';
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

interface ApplicantPortalProps {
  user: AuthUser;
  bootstrap: PublicBootstrapData;
}

interface ApplicationItem {
  id: number;
  application_ref: string;
  period_title: string;
  intended_class_name: string;
  candidate_first_name: string;
  candidate_last_name: string;
  status: string;
  application_fee: number;
  acceptance_fee: number;
  application_fee_paid: number;
  acceptance_fee_paid: number;
  offer_letter_notes: string | null;
  documents: Array<{ id: number; document_type: string; original_filename: string; size_bytes: number }>;
  decisions: Array<{ id: number; decision: string; note: string; created_at: string }>;
}

export function ApplicantPortal({ user, bootstrap }: ApplicantPortalProps) {
  const [applications, setApplications] = useState<ApplicationItem[]>([]);
  const [showNewForm, setShowNewForm] = useState(false);
  const [loading, setLoading] = useState(true);
  const [activePayment, setActivePayment] = useState<ActiveRemitaPayment | null>(null);
  const [declineTargetId, setDeclineTargetId] = useState<number | null>(null);
  const [docType, setDocType] = useState<string>('Birth Certificate');

  const [form, setForm] = useState({
    admissionPeriodId: bootstrap.admissionPeriods[0]?.id || 1,
    intendedClassId: bootstrap.classes[0]?.id || 1,
    candidateFirstName: '',
    candidateLastName: '',
    candidateMiddleName: '',
    dateOfBirth: '2014-05-10',
    gender: 'Female' as 'Male' | 'Female' | 'Prefer not to say',
    previousSchool: '',
    previousClass: 'Primary 6',
    homeAddress: '',
    guardianName: user.fullName,
    guardianRelationship: 'Mother',
    guardianEmail: user.email || '',
    guardianPhone: user.phone || '',
    emergencyContact: '',
    academicNotes: '',
  });

  const loadApplications = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ applications: ApplicationItem[] }>('/api/admissions/my-applications');
      setApplications(res.applications);
      if (res.applications.length === 0) setShowNewForm(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to load applications.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadApplications();
  }, [loadApplications]);

  const handleCreateDraft = async (e: FormEvent) => {
    e.preventDefault();
    await toast.promise(
      apiFetch<{ id: number; applicationRef: string }>('/api/admissions/applications', {
        method: 'POST',
        body: JSON.stringify(form),
      }).then(async (res) => {
        setShowNewForm(false);
        await loadApplications();
        return res;
      }),
      {
        loading: 'Saving admission application draft...',
        success: (res) => `Application ${res.applicationRef} saved. Upload documents and complete Remita payment.`,
        error: (err) => (err instanceof Error ? err.message : 'Unable to create application.'),
      }
    );
  };

  const handleFileUpload = async (applicationId: number, e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      await toast.promise(
        apiFetch(`/api/admissions/applications/${applicationId}/documents`, {
          method: 'POST',
          body: JSON.stringify({
            documentType: docType,
            filename: file.name,
            mimeType: file.type || 'application/pdf',
            base64Content: String(reader.result || ''),
          }),
        }).then(() => loadApplications()),
        {
          loading: `Uploading ${file.name} securely...`,
          success: `${file.name} uploaded to private storage.`,
          error: (err) => (err instanceof Error ? err.message : 'Document upload failed.'),
        }
      );
    };
    reader.readAsDataURL(file);
  };

  const handleInitiatePayment = async (applicationId: number, purposeType: 'ADMISSION_FEE' | 'ACCEPTANCE_FEE') => {
    await toast.promise(
      apiFetch<ActiveRemitaPayment>('/api/payments/initiate', {
        method: 'POST',
        body: JSON.stringify({ purposeType, applicationId }),
      }).then((payment) => {
        setActivePayment(payment);
        return payment;
      }),
      {
        loading: 'Generating Remita RRR reference...',
        success: (p) => `Remita RRR ${p.rrr} generated.`,
        error: (err) => (err instanceof Error ? err.message : 'Unable to initiate Remita payment.'),
      }
    );
  };

  const handleSubmitApplication = async (applicationId: number) => {
    await toast.promise(
      apiFetch<{ message: string }>(`/api/admissions/applications/${applicationId}/submit`, {
        method: 'POST',
      }).then(async (res) => {
        await loadApplications();
        return res;
      }),
      {
        loading: 'Submitting admission application...',
        success: (res) => res.message,
        error: (err) => (err instanceof Error ? err.message : 'Unable to submit application.'),
      }
    );
  };

  const handleOfferResponse = async (applicationId: number, response: 'ACCEPT' | 'DECLINE') => {
    await toast.promise(
      apiFetch<{ message: string }>(`/api/admissions/applications/${applicationId}/respond-offer`, {
        method: 'POST',
        body: JSON.stringify({ response }),
      }).then(async (res) => {
        setDeclineTargetId(null);
        await loadApplications();
        return res;
      }),
      {
        loading: 'Recording admission offer response...',
        success: (res) => res.message,
        error: (err) => (err instanceof Error ? err.message : 'Unable to respond to offer.'),
      }
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div className="min-w-0">
          <p className="text-xs font-medium text-slate-500">Prospective Applicant Workspace</p>
          <h2 className="text-xl sm:text-2xl font-semibold text-slate-900">Admission Applications</h2>
        </div>
        <button
          type="button"
          onClick={() => setShowNewForm((v) => !v)}
          className="px-4 py-2 rounded-lg bg-[#14532D] text-white text-sm font-medium hover:bg-emerald-900 inline-flex items-center gap-2 whitespace-nowrap self-start"
        >
          <Plus className="w-4 h-4 shrink-0" />
          {showNewForm ? 'View My Applications' : 'New Application'}
        </button>
      </div>

      {showNewForm && (
        <form onSubmit={handleCreateDraft} className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-6">
          <h3 className="text-lg font-semibold text-slate-900">Candidate &amp; Guardian Application Form</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Admission Cycle</label>
              <select
                value={form.admissionPeriodId}
                onChange={(e) => setForm({ ...form, admissionPeriodId: Number(e.target.value) })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
              >
                {bootstrap.admissionPeriods.map((ap) => (
                  <option key={ap.id} value={ap.id}>
                    {ap.title} ({formatNaira(ap.application_fee)})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Intended Entry Class</label>
              <select
                value={form.intendedClassId}
                onChange={(e) => setForm({ ...form, intendedClassId: Number(e.target.value) })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
              >
                {bootstrap.classes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Candidate First Name</label>
              <input
                required
                value={form.candidateFirstName}
                onChange={(e) => setForm({ ...form, candidateFirstName: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Candidate Last Name</label>
              <input
                required
                value={form.candidateLastName}
                onChange={(e) => setForm({ ...form, candidateLastName: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Date of Birth</label>
              <input
                type="date"
                required
                value={form.dateOfBirth}
                onChange={(e) => setForm({ ...form, dateOfBirth: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Gender</label>
              <select
                value={form.gender}
                onChange={(e) => setForm({ ...form, gender: e.target.value as typeof form.gender })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
              >
                <option value="Female">Female</option>
                <option value="Male">Male</option>
                <option value="Prefer not to say">Prefer not to say</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Previous School</label>
              <input
                required
                value={form.previousSchool}
                onChange={(e) => setForm({ ...form, previousSchool: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Previous / Current Class</label>
              <input
                required
                value={form.previousClass}
                onChange={(e) => setForm({ ...form, previousClass: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Residential Address</label>
            <input
              required
              value={form.homeAddress}
              onChange={(e) => setForm({ ...form, homeAddress: e.target.value })}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 border-t border-slate-200 pt-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Guardian Full Name</label>
              <input
                required
                value={form.guardianName}
                onChange={(e) => setForm({ ...form, guardianName: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Relationship</label>
              <input
                required
                value={form.guardianRelationship}
                onChange={(e) => setForm({ ...form, guardianRelationship: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Emergency Contact Phone</label>
              <input
                required
                value={form.emergencyContact}
                onChange={(e) => setForm({ ...form, emergencyContact: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
              />
            </div>
          </div>

          <button type="submit" className="px-5 py-2.5 rounded-lg bg-[#14532D] text-white text-sm font-medium hover:bg-emerald-900">
            Save Draft Application
          </button>
        </form>
      )}

      {!loading && applications.length === 0 && !showNewForm && (
        <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-8 text-center space-y-3">
          <p className="text-slate-600 text-sm">You have not created an admission application yet.</p>
          <button type="button" onClick={() => setShowNewForm(true)} className="px-4 py-2 rounded-lg bg-[#14532D] text-white text-sm font-medium">
            Begin First Application
          </button>
        </div>
      )}

      <div className="space-y-6">
        {applications.map((app) => (
          <div key={app.id} className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 pb-4">
              <div className="min-w-0">
                <p className="text-xs font-mono text-slate-500 truncate">
                  {app.application_ref} · {app.period_title}
                </p>
                <h3 className="text-lg sm:text-xl font-semibold text-slate-900">
                  {app.candidate_first_name} {app.candidate_last_name} — {app.intended_class_name}
                </h3>
              </div>
              <div className="sm:text-right shrink-0">
                <span className="text-xs font-semibold tracking-wide text-emerald-900">
                  STATUS: {app.status.replaceAll('_', ' ')}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
              <div className="border border-slate-200 rounded-lg p-4 space-y-2">
                <p className="text-xs text-slate-500">1. Application Fee (Remita)</p>
                <p className="font-mono font-semibold text-slate-900 tabular-nums">{formatNaira(app.application_fee)}</p>
                {app.application_fee_paid ? (
                  <p className="text-xs font-medium text-emerald-800 inline-flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" /> Server-Verified Paid
                  </p>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleInitiatePayment(app.id, 'ADMISSION_FEE')}
                    className="w-full py-2 rounded-lg bg-[#14532D] text-white text-xs font-medium hover:bg-emerald-900 inline-flex items-center justify-center gap-1.5"
                  >
                    <CreditCard className="w-3.5 h-3.5" /> Pay via Remita
                  </button>
                )}
              </div>

              <div className="border border-slate-200 rounded-lg p-4 space-y-2">
                <p className="text-xs text-slate-500">2. Admission Form PDF</p>
                <p className="text-xs text-slate-600">Unlocked strictly after Remita verification.</p>
                <button
                  type="button"
                  disabled={!app.application_fee_paid}
                  onClick={() =>
                    toast.promise(
                      downloadSignedResource('ADMISSION_FORM', app.id, `${app.application_ref}-form.pdf`),
                      {
                        loading: 'Preparing admission form PDF...',
                        success: 'Admission form downloaded.',
                        error: (e) => (e instanceof Error ? e.message : 'Download failed.'),
                      }
                    )
                  }
                  className="w-full py-2 rounded-lg border border-slate-300 text-slate-800 text-xs font-medium hover:bg-slate-50 disabled:opacity-40 inline-flex items-center justify-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" /> Download PDF Form
                </button>
              </div>

              <div className="border border-slate-200 rounded-lg p-4 space-y-2">
                <p className="text-xs text-slate-500">3. Submission &amp; Offer</p>
                {['DRAFT', 'PAYMENT_CONFIRMED', 'INFORMATION_REQUIRED'].includes(app.status) ? (
                  <button
                    type="button"
                    onClick={() => handleSubmitApplication(app.id)}
                    className="w-full py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 inline-flex items-center justify-center gap-1.5"
                  >
                    <Send className="w-3.5 h-3.5" /> Submit Application
                  </button>
                ) : app.status === 'ACCEPTED' ? (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => handleOfferResponse(app.id, 'ACCEPT')}
                      className="flex-1 py-2 px-3 rounded-lg bg-emerald-900 text-white text-xs font-medium whitespace-nowrap"
                    >
                      Accept Offer
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeclineTargetId(app.id)}
                      className="px-3 py-2 rounded-lg border border-slate-300 text-xs whitespace-nowrap hover:bg-slate-50"
                    >
                      Decline
                    </button>
                  </div>
                ) : app.status === 'ENROLMENT_PENDING' && !app.acceptance_fee_paid ? (
                  <button
                    type="button"
                    onClick={() => handleInitiatePayment(app.id, 'ACCEPTANCE_FEE')}
                    className="w-full py-2 rounded-lg bg-emerald-900 text-white text-xs font-medium"
                  >
                    Pay Acceptance Fee ({formatNaira(app.acceptance_fee)})
                  </button>
                ) : (
                  <p className="text-xs text-slate-600">Current stage: {app.status.replaceAll('_', ' ')}</p>
                )}
              </div>
            </div>

            <div className="border-t border-slate-200 pt-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs font-semibold text-slate-700">Supporting Documents (Private Access Storage)</p>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={docType}
                    onChange={(e) => setDocType(e.target.value)}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs"
                  >
                    <option>Birth Certificate</option>
                    <option>Passport Photograph</option>
                    <option>Previous School Report</option>
                    <option>Transfer Certificate</option>
                  </select>
                  <label className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-medium text-slate-800 hover:bg-slate-50 cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap">
                    <Upload className="w-3.5 h-3.5" />
                    Upload PDF/JPG/PNG
                    <input type="file" accept=".pdf,.jpg,.jpeg,.png" onChange={(e) => handleFileUpload(app.id, e)} className="hidden" />
                  </label>
                </div>
              </div>
              {app.documents.length > 0 && (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                  {app.documents.map((d) => (
                    <div key={d.id} className="px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="inline-flex items-center gap-2 text-slate-800 min-w-0 break-all">
                        <FileText className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        <span>
                          <strong>{d.document_type}:</strong> {d.original_filename}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          toast.promise(downloadSignedResource('ADMISSION_DOC', d.id, d.original_filename), {
                            loading: 'Fetching signed document...',
                            success: 'Document downloaded.',
                            error: (e) => (e instanceof Error ? e.message : 'Download failed.'),
                          })
                        }
                        className="text-emerald-900 font-medium hover:underline shrink-0"
                      >
                        Signed Download
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {app.decisions.length > 0 && (
              <div className="border-t border-slate-200 pt-3 text-xs text-slate-600 space-y-1">
                <p className="font-semibold text-slate-800">Admissions Decision History</p>
                {app.decisions.map((dec) => (
                  <p key={dec.id} className="break-words">
                    <span className="font-mono text-slate-500">{String(dec.created_at).slice(0, 10)}</span> ·{' '}
                    <strong>{dec.decision}</strong>: {dec.note}
                  </p>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>

      {activePayment && (
        <RemitaCheckoutModal
          payment={activePayment}
          onClose={() => setActivePayment(null)}
          onSettled={() => {
            loadApplications();
          }}
        />
      )}

      <AlertDialog open={declineTargetId !== null} onOpenChange={(open) => (!open ? setDeclineTargetId(null) : undefined)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Decline Admission Offer?</AlertDialogTitle>
            <AlertDialogDescription>
              Declining this admission offer releases the reserved seat in this intake cycle. This action is logged in
              the admissions decision history.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-700 hover:bg-red-800"
              onClick={() => {
                if (declineTargetId !== null) handleOfferResponse(declineTargetId, 'DECLINE');
              }}
            >
              Confirm Decline Offer
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
