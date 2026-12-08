import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Award, Calendar, Download, Settings, ShieldAlert, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch, downloadSignedResource } from '../../lib/api.ts';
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

interface ResultItem {
  id: number;
  admission_number: string;
  first_name: string;
  last_name: string;
  class_name: string;
  arm_name: string;
  period_name: string;
  session_name: string;
  status: string;
  principal_remark: string | null;
  promotion_status: string | null;
  subjects: Array<{
    id: number;
    subject_name: string;
    total_score: number;
    grade: string;
    components: Array<{ component_id: number; code: string; score: number; max_score: number }>;
  }>;
}

interface RevisionItem {
  id: number;
  first_name: string;
  last_name: string;
  admission_number: string;
  subject_name: string;
  component_name: string;
  previous_score: number;
  proposed_score: number;
  reason: string;
  requester_name: string;
  created_at: string;
}

export function AcademicsGovernancePanel({ onRefreshOverview }: { onRefreshOverview: () => void }) {
  const [results, setResults] = useState<ResultItem[]>([]);
  const [revisions, setRevisions] = useState<RevisionItem[]>([]);
  const [acadData, setAcadData] = useState<{
    settings: { academic_period_label: 'Term' | 'Semester'; allow_submit_before_fee: boolean | number; allow_part_payment: boolean | number };
    classArms: Array<{ class_arm_id?: number; id?: number; class_name: string; arm_name: string }>;
    subjects: Array<{ id: number; name: string }>;
    teachers: Array<{ id: number; full_name: string }>;
    timetables: Array<{ id: number; class_name: string; arm_name: string; subject_name: string; teacher_name: string; day_of_week: string; period_number: number; start_time: string; end_time: string; venue: string }>;
  } | null>(null);

  const [ttForm, setTtForm] = useState({
    classArmId: 0,
    subjectId: 0,
    teacherUserId: 0,
    dayOfWeek: 'Friday',
    periodNumber: 1,
    startTime: '08:00',
    endTime: '08:45',
    venue: 'Room S101',
  });

  const [correctionModal, setCorrectionModal] = useState<{
    resultSubjectId: number;
    subjectName: string;
    components: Array<{ component_id: number; code: string; score: number; max_score: number }>;
  } | null>(null);
  const [corrCompId, setCorrCompId] = useState<number>(0);
  const [corrNewScore, setCorrNewScore] = useState<string>('');
  const [corrReason, setCorrReason] = useState<string>('');
  const [lockTargetResult, setLockTargetResult] = useState<ResultItem | null>(null);

  const load = useCallback(async () => {
    try {
      const [resData, cfgData] = await Promise.all([
        apiFetch<{ results: ResultItem[]; revisions: RevisionItem[] }>('/api/admin/results'),
        apiFetch<NonNullable<typeof acadData>>('/api/admin/academics'),
      ]);
      setResults(resData.results);
      setRevisions(resData.revisions);
      const normalizedArms = cfgData.classArms.map((ca) => ({
        ...ca,
        id: Number(ca.class_arm_id || ca.id || 0),
      }));
      setAcadData({ ...cfgData, classArms: normalizedArms });
      if (ttForm.classArmId === 0) {
        setTtForm((p) => ({
          ...p,
          classArmId: normalizedArms[0]?.id || 0,
          subjectId: cfgData.subjects[0]?.id || 0,
          teacherUserId: cfgData.teachers[0]?.id || 0,
        }));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to load academic governance.');
    }
  }, [ttForm.classArmId]);

  useEffect(() => {
    load();
  }, [load]);

  const handleWorkflowTransition = async (resultId: number, status: 'UNDER_REVIEW' | 'APPROVED' | 'PUBLISHED' | 'LOCKED') => {
    await toast.promise(
      apiFetch(`/api/admin/results/${resultId}/workflow`, {
        method: 'POST',
        body: JSON.stringify({ status }),
      }).then(async () => {
        setLockTargetResult(null);
        await load();
        onRefreshOverview();
      }),
      {
        loading: `Transitioning result #${resultId} to ${status}...`,
        success: `Result #${resultId} transitioned to ${status}.`,
        error: (err) => (err instanceof Error ? err.message : 'Workflow transition failed.'),
      }
    );
  };

  const handleCorrectResult = async (e: FormEvent) => {
    e.preventDefault();
    if (!correctionModal) return;
    await toast.promise(
      apiFetch<{ message: string }>('/api/admin/results/correct', {
        method: 'POST',
        body: JSON.stringify({
          resultSubjectId: correctionModal.resultSubjectId,
          componentId: corrCompId,
          newScore: Number(corrNewScore),
          reason: corrReason,
        }),
      }).then(async (res) => {
        setCorrectionModal(null);
        setCorrReason('');
        await load();
        return res;
      }),
      {
        loading: 'Recording audited result correction...',
        success: (res) => res.message,
        error: (err) => (err instanceof Error ? err.message : 'Correction failed.'),
      }
    );
  };

  const handleAddTimetable = async (e: FormEvent) => {
    e.preventDefault();
    if (ttForm.endTime <= ttForm.startTime) {
      toast.error('End time must be strictly after start time.');
      return;
    }
    await toast.promise(
      apiFetch<{ message: string }>('/api/admin/academics/timetables', {
        method: 'POST',
        body: JSON.stringify(ttForm),
      }).then(async (res) => {
        await load();
        return res;
      }),
      {
        loading: 'Checking timetable clashes & scheduling slot...',
        success: (res) => res.message,
        error: (err) => (err instanceof Error ? err.message : 'Timetable conflict detected.'),
      }
    );
  };

  const handleDeleteTimetableSlot = async (slotId: number) => {
    await toast.promise(
      apiFetch<{ message: string }>(`/api/admin/academics/timetables/${slotId}`, {
        method: 'DELETE',
      }).then(async (res) => {
        await load();
        return res;
      }),
      {
        loading: 'Removing timetable slot...',
        success: (res) => res.message,
        error: (err) => (err instanceof Error ? err.message : 'Unable to delete slot.'),
      }
    );
  };

  const handleTogglePolicy = async (
    patch: Partial<{ academicPeriodLabel: 'Term' | 'Semester'; allowSubmitBeforeFee: boolean; allowPartPayment: boolean }>
  ) => {
    if (!acadData) return;
    await toast.promise(
      apiFetch<{ message: string }>('/api/admin/academics/config', {
        method: 'POST',
        body: JSON.stringify({
          academicPeriodLabel: patch.academicPeriodLabel || acadData.settings.academic_period_label,
          allowSubmitBeforeFee: patch.allowSubmitBeforeFee ?? Boolean(acadData.settings.allow_submit_before_fee),
          allowPartPayment: patch.allowPartPayment ?? Boolean(acadData.settings.allow_part_payment),
        }),
      }).then(async (res) => {
        await load();
        return res;
      }),
      {
        loading: 'Updating institutional policy...',
        success: (res) => res.message,
        error: (err) => (err instanceof Error ? err.message : 'Policy update failed.'),
      }
    );
  };

  return (
    <div className="space-y-6">
      {/* Result Approval & Publication Workflow */}
      <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-4">
        <h3 className="font-semibold text-slate-900 flex items-center gap-2">
          <Award className="w-5 h-5 text-emerald-900 shrink-0" /> Result Approval, Publication &amp; Audited Corrections
        </h3>
        <div className="space-y-4">
          {results.map((r) => (
            <div key={r.id} className="border border-slate-200 rounded-lg p-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-mono text-slate-500">
                    {r.session_name} · {r.period_name} · {r.class_name} {r.arm_name}
                  </p>
                  <p className="font-semibold text-slate-900">
                    {r.first_name} {r.last_name} ({r.admission_number}) — Status:{' '}
                    <span className="text-emerald-900">{r.status}</span>
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleWorkflowTransition(r.id, 'UNDER_REVIEW')}
                    className="px-2.5 py-1.5 rounded border border-slate-300 text-xs hover:bg-slate-50"
                  >
                    Under Review
                  </button>
                  <button
                    type="button"
                    onClick={() => handleWorkflowTransition(r.id, 'APPROVED')}
                    className="px-2.5 py-1.5 rounded border border-emerald-700 text-emerald-900 text-xs font-medium hover:bg-emerald-50"
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    onClick={() => handleWorkflowTransition(r.id, 'PUBLISHED')}
                    className="px-3 py-1.5 rounded bg-[#14532D] text-white text-xs font-medium hover:bg-emerald-900"
                  >
                    Publish
                  </button>
                  <button
                    type="button"
                    onClick={() => setLockTargetResult(r)}
                    className="px-2.5 py-1.5 rounded bg-slate-900 text-white text-xs hover:bg-slate-800"
                  >
                    Lock
                  </button>
                </div>
              </div>

              <div className="divide-y divide-slate-100 text-xs">
                {r.subjects.map((sub) => (
                  <div key={sub.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0 break-words">
                      <strong>{sub.subject_name}:</strong> {sub.total_score} ({sub.grade}) —{' '}
                      <span className="font-mono text-slate-500">
                        {sub.components.map((c) => `${c.code}:${c.score}`).join(' · ')}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setCorrectionModal({
                          resultSubjectId: sub.id,
                          subjectName: sub.subject_name,
                          components: sub.components,
                        });
                        setCorrCompId(sub.components[0]?.component_id || 0);
                        setCorrNewScore(String(sub.components[0]?.score ?? 0));
                      }}
                      className="text-amber-800 font-medium hover:underline inline-flex items-center gap-1 shrink-0"
                    >
                      <ShieldAlert className="w-3.5 h-3.5" /> Audited Correction
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        {revisions.length > 0 && (
          <div className="border-t border-slate-200 pt-4 space-y-2">
            <p className="text-xs font-semibold text-slate-800">Immutable Result Revision Trail</p>
            {revisions.map((rev) => (
              <p key={rev.id} className="text-xs text-slate-600 break-words">
                <span className="font-mono text-slate-500">{String(rev.created_at).slice(0, 16)}</span> · {rev.first_name}{' '}
                {rev.last_name} ({rev.subject_name} / {rev.component_name}):{' '}
                <span className="font-mono">
                  {rev.previous_score} → {rev.proposed_score}
                </span>{' '}
                · Reason: <em>{rev.reason}</em> (by {rev.requester_name})
              </p>
            ))}
          </div>
        )}
      </div>

      {/* Conflict-Checked Timetable Builder & School Policies */}
      {acadData && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <form onSubmit={handleAddTimetable} className="lg:col-span-7 bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-4">
            <h3 className="font-semibold text-slate-900 flex items-center gap-2">
              <Calendar className="w-4 h-4 text-emerald-900 shrink-0" /> Conflict-Checked Timetable Scheduler
            </h3>
            <p className="text-xs text-slate-500">
              Automatically rejects double-booked teachers, overlapping class arms, or clashing rooms.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <select
                value={ttForm.classArmId}
                onChange={(e) => setTtForm({ ...ttForm, classArmId: Number(e.target.value) })}
                className="px-3 py-2 rounded-lg border border-slate-300"
              >
                {acadData.classArms.map((ca) => (
                  <option key={ca.id} value={ca.id}>
                    {ca.class_name} {ca.arm_name}
                  </option>
                ))}
              </select>
              <select
                value={ttForm.subjectId}
                onChange={(e) => setTtForm({ ...ttForm, subjectId: Number(e.target.value) })}
                className="px-3 py-2 rounded-lg border border-slate-300"
              >
                {acadData.subjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              <select
                value={ttForm.teacherUserId}
                onChange={(e) => setTtForm({ ...ttForm, teacherUserId: Number(e.target.value) })}
                className="px-3 py-2 rounded-lg border border-slate-300"
              >
                {acadData.teachers.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.full_name}
                  </option>
                ))}
              </select>
              <select
                value={ttForm.dayOfWeek}
                onChange={(e) => setTtForm({ ...ttForm, dayOfWeek: e.target.value })}
                className="px-3 py-2 rounded-lg border border-slate-300"
              >
                {['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'].map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
              <input
                type="number"
                min={1}
                max={9}
                value={ttForm.periodNumber}
                onChange={(e) => setTtForm({ ...ttForm, periodNumber: Number(e.target.value) })}
                className="px-3 py-2 rounded-lg border border-slate-300 font-mono"
                placeholder="Period #"
              />
              <input
                required
                value={ttForm.venue}
                onChange={(e) => setTtForm({ ...ttForm, venue: e.target.value })}
                className="px-3 py-2 rounded-lg border border-slate-300"
                placeholder="Venue (e.g. Room S101)"
              />
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">Start Time</label>
                <input
                  type="time"
                  required
                  value={ttForm.startTime}
                  onChange={(e) => setTtForm({ ...ttForm, startTime: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">End Time</label>
                <input
                  type="time"
                  required
                  value={ttForm.endTime}
                  onChange={(e) => setTtForm({ ...ttForm, endTime: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono"
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button type="submit" className="px-4 py-2 rounded-lg bg-[#14532D] text-white text-xs font-medium hover:bg-emerald-900">
                Schedule Timetable Slot
              </button>
              {ttForm.classArmId > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    toast.promise(
                      downloadSignedResource(
                        'CLASS_TIMETABLE',
                        ttForm.classArmId,
                        `class-timetable-${ttForm.classArmId}.pdf`
                      ),
                      {
                        loading: 'Generating Class Timetable PDF...',
                        success: 'Class Timetable PDF downloaded.',
                        error: (e) => (e instanceof Error ? e.message : 'Download failed.'),
                      }
                    )
                  }
                  className="px-4 py-2 rounded-lg border border-slate-300 text-slate-800 text-xs font-medium hover:bg-slate-50 inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" /> Download Selected Arm PDF
                </button>
              )}
            </div>

            {acadData.timetables.length > 0 && (
              <div className="border-t border-slate-200 pt-3 space-y-2">
                <p className="text-xs font-semibold text-slate-700">
                  Scheduled Slots ({acadData.timetables.length})
                </p>
                <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 text-xs">
                  {acadData.timetables.slice(0, 40).map((slot) => (
                    <div key={slot.id} className="py-2 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="font-semibold text-slate-900">
                          {slot.class_name} {slot.arm_name}
                        </span>{' '}
                        · {slot.subject_name} ({slot.teacher_name})
                        <div className="font-mono text-[11px] text-slate-500">
                          {slot.day_of_week} P{slot.period_number} · {slot.start_time}–{slot.end_time} · {slot.venue}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDeleteTimetableSlot(slot.id)}
                        className="p-1.5 text-red-700 hover:bg-red-50 rounded shrink-0"
                        title="Remove slot"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </form>

          <div className="lg:col-span-5 bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-4">
            <h3 className="font-semibold text-slate-900 flex items-center gap-2">
              <Settings className="w-4 h-4 text-emerald-900 shrink-0" /> Configurable School Policies
            </h3>
            <div className="space-y-3 text-sm">
              <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-3">
                <div>
                  <p className="font-medium text-slate-900">Academic Calendar Terminology</p>
                  <p className="text-xs text-slate-500">Three-Term default or Semester system</p>
                </div>
                <select
                  value={acadData.settings.academic_period_label}
                  onChange={(e) => handleTogglePolicy({ academicPeriodLabel: e.target.value as 'Term' | 'Semester' })}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-medium shrink-0"
                >
                  <option value="Term">Term</option>
                  <option value="Semester">Semester</option>
                </select>
              </div>
              <label className="flex items-center justify-between gap-3 border-b border-slate-100 pb-3 cursor-pointer">
                <div>
                  <p className="font-medium text-slate-900">Allow Part-Payment Instalments</p>
                  <p className="text-xs text-slate-500">Enforced server-side during Remita initiation</p>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(acadData.settings.allow_part_payment)}
                  onChange={(e) => handleTogglePolicy({ allowPartPayment: e.target.checked })}
                  className="w-4 h-4 accent-emerald-900 shrink-0"
                />
              </label>
              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <div>
                  <p className="font-medium text-slate-900">Allow Application Submit Before Fee</p>
                  <p className="text-xs text-slate-500">Configurable admission submission gate</p>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(acadData.settings.allow_submit_before_fee)}
                  onChange={(e) => handleTogglePolicy({ allowSubmitBeforeFee: e.target.checked })}
                  className="w-4 h-4 accent-emerald-900 shrink-0"
                />
              </label>
            </div>
          </div>
        </div>
      )}

      <Dialog open={Boolean(correctionModal)} onOpenChange={(open) => (!open ? setCorrectionModal(null) : undefined)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Audited Result Correction — {correctionModal?.subjectName}</DialogTitle>
            <DialogDescription>
              Preserves the previous score in the immutable revision log and audit trail.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCorrectResult} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Assessment Component</label>
              <select
                value={corrCompId}
                onChange={(e) => setCorrCompId(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
              >
                {correctionModal?.components.map((c) => (
                  <option key={c.component_id} value={c.component_id}>
                    {c.code} (Current: {c.score} / Max: {c.max_score})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Corrected Score</label>
              <input
                type="number"
                required
                value={corrNewScore}
                onChange={(e) => setCorrNewScore(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Documented Reason (Mandatory)</label>
              <textarea
                required
                minLength={6}
                rows={2}
                value={corrReason}
                onChange={(e) => setCorrReason(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
              />
            </div>
            <DialogFooter>
              <button
                type="button"
                onClick={() => setCorrectionModal(null)}
                className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium"
              >
                Cancel
              </button>
              <button type="submit" className="px-4 py-2 rounded-lg bg-[#14532D] text-white text-xs font-medium">
                Approve &amp; Record Correction
              </button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={Boolean(lockTargetResult)} onOpenChange={(open) => (!open ? setLockTargetResult(null) : undefined)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Lock Academic Result?</AlertDialogTitle>
            <AlertDialogDescription>
              Locking report card <strong>#{lockTargetResult?.id}</strong> for{' '}
              <strong>
                {lockTargetResult?.first_name} {lockTargetResult?.last_name}
              </strong>{' '}
              prevents further teacher edits; any later score change requires an audited revision.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (lockTargetResult) handleWorkflowTransition(lockTargetResult.id, 'LOCKED');
              }}
            >
              Confirm Lock Result
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
