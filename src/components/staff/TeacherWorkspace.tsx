import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { BookOpen, Calendar, CheckSquare, ClipboardList, Download, Lock, MessageSquare } from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch, downloadSignedResource } from '../../lib/api.ts';

interface TeacherWorkspaceData {
  activePeriod: { id: number; name: string; session_name: string } | null;
  teacherAssignments: Array<{
    id: number;
    class_arm_id: number;
    subject_id: number;
    class_name: string;
    arm_name: string;
    subject_name: string;
    subject_code: string;
  }>;
  formClassArms?: Array<{ id: number; arm_name: string; class_name: string }>;
  components: Array<{ id: number; code: string; name: string; max_score: number }>;
  students: Array<{ id: number; admission_number: string; first_name: string; last_name: string; class_arm_id: number; class_name: string; arm_name: string }>;
  scores: Array<{
    student_id: number;
    class_arm_id: number;
    result_status: string;
    subject_status?: string;
    subject_id: number;
    total_score: number;
    grade: string;
    subject_remark: string | null;
    components: Array<{ component_id: number; score: number }>;
  }>;
  timetable: Array<{ day_of_week: string; period_number: number; start_time: string; end_time: string; class_name: string; arm_name: string; subject_name: string; venue: string }>;
  homework: Array<{
    id: number;
    title: string;
    subject_name: string;
    class_name: string;
    arm_name: string;
    due_date: string;
    max_points: number;
    submissions: Array<{ id: number; first_name: string; last_name: string; admission_number: string; submission_text: string; score: number | null; status: string }>;
  }>;
  threads: Array<{
    id: number;
    subject: string;
    first_name: string;
    last_name: string;
    guardian_name: string;
    messages: Array<{ id: number; sender_name: string; body: string }>;
  }>;
}

export function TeacherWorkspace({ teacherUserId }: { teacherUserId: number }) {
  const [data, setData] = useState<TeacherWorkspaceData | null>(null);
  const [selectedAssignmentIdx, setSelectedAssignmentIdx] = useState(0);
  const [subTab, setSubTab] = useState<'scores' | 'attendance' | 'homework' | 'timetable' | 'messages'>('scores');
  const [scoreInputs, setScoreInputs] = useState<Record<string, Record<number, string>>>({});
  const [remarkInputs, setRemarkInputs] = useState<Record<string, string>>({});
  const [attDate, setAttDate] = useState(new Date().toISOString().slice(0, 10));
  const [attStates, setAttStates] = useState<Record<number, 'PRESENT' | 'ABSENT' | 'LATE' | 'EXCUSED'>>({});
  const [hwForm, setHwForm] = useState({ title: '', instructions: '', dueDate: '2026-12-18', maxPoints: 20 });
  const [replyDrafts, setReplyDrafts] = useState<Record<number, string>>({});
  const [gradeDrafts, setGradeDrafts] = useState<Record<number, { score: string; feedback: string }>>({});

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<TeacherWorkspaceData>('/api/teacher/workspace');
      setData(res);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to load teacher workspace.');
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  if (!data) {
    return <div className="h-40 bg-slate-200 rounded-xl animate-pulse" />;
  }

  const activeAssignment = data.teacherAssignments[selectedAssignmentIdx];
  const classStudents = activeAssignment
    ? data.students.filter((s) => Number(s.class_arm_id) === Number(activeAssignment.class_arm_id))
    : [];

  const getScoreRecord = (studentId: number) =>
    activeAssignment
      ? data.scores.find(
          (sc) => Number(sc.student_id) === Number(studentId) && Number(sc.subject_id) === Number(activeAssignment.subject_id)
        )
      : undefined;

  const isRecordLocked = (rec: ReturnType<typeof getScoreRecord>) =>
    Boolean(
      rec &&
        (['SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'PUBLISHED', 'LOCKED'].includes(rec.result_status) ||
          (rec.subject_status && rec.subject_status !== 'DRAFT'))
    );

  const handleSaveScore = async (studentId: number, submitForReview: boolean) => {
    if (!activeAssignment) return;
    const key = `${studentId}:${activeAssignment.subject_id}`;
    const existing = getScoreRecord(studentId);
    const localInputs = scoreInputs[key] || {};

    const scoresPayload = data.components.map((comp) => {
      const existingVal = existing?.components.find((c) => Number(c.component_id) === Number(comp.id))?.score ?? 0;
      const val = localInputs[comp.id] !== undefined ? Number(localInputs[comp.id]) : Number(existingVal);
      return { componentId: Number(comp.id), score: Number.isNaN(val) ? 0 : val };
    });

    await toast.promise(
      apiFetch<{ total: number; grade: string; status: string }>('/api/teacher/scores', {
        method: 'POST',
        body: JSON.stringify({
          studentId: Number(studentId),
          classArmId: Number(activeAssignment.class_arm_id),
          subjectId: Number(activeAssignment.subject_id),
          scores: scoresPayload,
          remark: remarkInputs[key] ?? existing?.subject_remark ?? '',
          submitForReview,
        }),
      }).then(async (res) => {
        await load();
        return res;
      }),
      {
        loading: submitForReview ? 'Submitting subject result for approval...' : 'Saving draft assessment scores...',
        success: (res) => `Saved (${res.status}): Total ${res.total} (${res.grade}).`,
        error: (err) => (err instanceof Error ? err.message : 'Score validation failed.'),
      }
    );
  };

  const handleBulkSaveScores = async (submitForReview: boolean) => {
    if (!activeAssignment || !data.activePeriod) return;
    const editableStudents = classStudents.filter((st) => !isRecordLocked(getScoreRecord(st.id)));
    if (editableStudents.length === 0) {
      toast.info('All students in this subject sheet are already submitted or locked.');
      return;
    }
    const entries = editableStudents.map((st) => {
      const key = `${st.id}:${activeAssignment.subject_id}`;
      const existing = getScoreRecord(st.id);
      const localInputs = scoreInputs[key] || {};
      const scoresObj: Record<string, number> = {};
      for (const comp of data.components) {
        const existingVal = existing?.components.find((c) => Number(c.component_id) === Number(comp.id))?.score ?? 0;
        const val = localInputs[comp.id] !== undefined ? Number(localInputs[comp.id]) : Number(existingVal);
        scoresObj[String(comp.id)] = Number.isNaN(val) ? 0 : val;
      }
      return {
        studentId: Number(st.id),
        scores: scoresObj,
        subjectRemark: remarkInputs[key] ?? existing?.subject_remark ?? '',
      };
    });

    await toast.promise(
      apiFetch<{ message: string }>('/api/teacher/scores/bulk', {
        method: 'POST',
        body: JSON.stringify({
          classArmId: Number(activeAssignment.class_arm_id),
          subjectId: Number(activeAssignment.subject_id),
          periodId: Number(data.activePeriod.id),
          submitForReview,
          entries,
        }),
      }).then(async (res) => {
        await load();
        return res;
      }),
      {
        loading: submitForReview ? 'Submitting entire class sheet...' : 'Saving all draft scores...',
        success: (res) => res.message || 'Class scores saved.',
        error: (err) => (err instanceof Error ? err.message : 'Bulk score save failed.'),
      }
    );
  };

  const handleSaveAttendance = async () => {
    if (!activeAssignment) return;
    const entries = classStudents.map((st) => ({
      studentId: Number(st.id),
      status: attStates[st.id] || 'PRESENT',
    }));

    await toast.promise(
      apiFetch<{ message: string }>('/api/teacher/attendance', {
        method: 'POST',
        body: JSON.stringify({
          classArmId: Number(activeAssignment.class_arm_id),
          attendanceDate: attDate,
          entries,
        }),
      }),
      {
        loading: 'Saving attendance roll-call...',
        success: (res) => res.message,
        error: (err) => (err instanceof Error ? err.message : 'Unable to save attendance.'),
      }
    );
  };

  const handleCreateHomework = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeAssignment) return;
    await toast.promise(
      apiFetch<{ message: string }>('/api/teacher/assignments', {
        method: 'POST',
        body: JSON.stringify({
          classArmId: Number(activeAssignment.class_arm_id),
          subjectId: Number(activeAssignment.subject_id),
          ...hwForm,
        }),
      }).then(async (res) => {
        setHwForm({ title: '', instructions: '', dueDate: '2026-12-18', maxPoints: 20 });
        await load();
        return res;
      }),
      {
        loading: 'Publishing homework assignment...',
        success: (res) => res.message,
        error: (err) => (err instanceof Error ? err.message : 'Unable to create assignment.'),
      }
    );
  };

  const handleGradeSubmission = async (subId: number) => {
    const g = gradeDrafts[subId];
    if (!g) return;
    await toast.promise(
      apiFetch(`/api/teacher/submissions/${subId}/grade`, {
        method: 'POST',
        body: JSON.stringify({ score: Number(g.score || 0), feedback: g.feedback }),
      }).then(() => load()),
      {
        loading: 'Saving grade and feedback...',
        success: 'Homework submission graded.',
        error: (err) => (err instanceof Error ? err.message : 'Unable to grade submission.'),
      }
    );
  };

  const handleReplyThread = async (threadId: number) => {
    const body = replyDrafts[threadId] || '';
    if (!body.trim()) return;
    await toast.promise(
      apiFetch('/api/portal/messages', {
        method: 'POST',
        body: JSON.stringify({ threadId, body }),
      }).then(async () => {
        setReplyDrafts((p) => ({ ...p, [threadId]: '' }));
        await load();
      }),
      {
        loading: 'Sending reply to guardian...',
        success: 'Reply delivered.',
        error: (err) => (err instanceof Error ? err.message : 'Reply failed.'),
      }
    );
  };

  return (
    <div className="space-y-6">
      <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <p className="text-xs text-slate-500">
            Assigned Teaching Context · {data.activePeriod?.session_name} ({data.activePeriod?.name})
            {data.formClassArms && data.formClassArms.length > 0 && (
              <span className="ml-2 font-medium text-emerald-900">
                · Form Class: {data.formClassArms.map((fa) => `${fa.class_name} ${fa.arm_name}`).join(', ')}
              </span>
            )}
          </p>
          <select
            value={selectedAssignmentIdx}
            onChange={(e) => setSelectedAssignmentIdx(Number(e.target.value))}
            className="mt-1 w-full sm:w-auto max-w-full px-3 py-2 rounded-lg border border-slate-300 text-sm font-medium text-slate-900"
          >
            {data.teacherAssignments.map((a, i) => (
              <option key={a.id} value={i}>
                {a.class_name} {a.arm_name} — {a.subject_name} ({a.subject_code})
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap gap-1 p-1 bg-slate-100 rounded-lg">
          {[
            { id: 'scores', label: 'Score Entry', icon: ClipboardList },
            { id: 'attendance', label: 'Attendance', icon: CheckSquare },
            { id: 'homework', label: 'Homework', icon: BookOpen },
            { id: 'timetable', label: 'Timetable', icon: Calendar },
            { id: 'messages', label: 'Parent Threads', icon: MessageSquare },
          ].map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setSubTab(t.id as typeof subTab)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap ${
                  subTab === t.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {subTab === 'scores' && activeAssignment && (
        <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-semibold text-slate-900">
                Continuous Assessment &amp; Exam Entry — {activeAssignment.class_name} {activeAssignment.arm_name} (
                {activeAssignment.subject_name})
              </h3>
              <p className="text-xs text-slate-500">
                Submitted, approved, and published results are locked from direct edits.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => handleBulkSaveScores(false)}
                className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-medium text-slate-800 hover:bg-slate-50"
              >
                Save All Drafts
              </button>
              <button
                type="button"
                onClick={() => handleBulkSaveScores(true)}
                className="px-3 py-1.5 rounded-lg bg-[#14532D] text-white text-xs font-medium hover:bg-emerald-900"
              >
                Submit All Class Scores
              </button>
            </div>
          </div>

          <div className="overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
            <table className="w-full min-w-[680px] text-sm text-left">
              <thead>
                <tr className="border-b border-slate-200 text-xs text-slate-500">
                  <th className="py-2 pr-3 font-medium">Student</th>
                  {data.components.map((c) => (
                    <th key={c.id} className="py-2 px-2 font-medium text-center">
                      {c.code} (/{c.max_score})
                    </th>
                  ))}
                  <th className="py-2 px-2 font-medium text-center">Total / Grade</th>
                  <th className="py-2 px-2 font-medium">Remark</th>
                  <th className="py-2 pl-2 font-medium text-right">Workflow</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {classStudents.map((st) => {
                  const key = `${st.id}:${activeAssignment.subject_id}`;
                  const rec = getScoreRecord(st.id);
                  const isLocked = isRecordLocked(rec);
                  return (
                    <tr key={st.id}>
                      <td className="py-3 pr-3">
                        <div className="font-medium text-slate-900 flex items-center gap-1.5">
                          <span>
                            {st.first_name} {st.last_name}
                          </span>
                          {isLocked && (
                            <span title="Locked from direct edits" className="inline-flex">
                              <Lock className="w-3 h-3 text-amber-700 shrink-0" />
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-xs text-slate-500">{st.admission_number}</div>
                      </td>
                      {data.components.map((c) => {
                        const savedVal = rec?.components.find((x) => Number(x.component_id) === Number(c.id))?.score ?? '';
                        const val = scoreInputs[key]?.[c.id] ?? String(savedVal);
                        return (
                          <td key={c.id} className="py-3 px-2 text-center">
                            <input
                              type="number"
                              min={0}
                              max={c.max_score}
                              disabled={Boolean(isLocked)}
                              value={val}
                              onChange={(e) =>
                                setScoreInputs((prev) => ({
                                  ...prev,
                                  [key]: { ...(prev[key] || {}), [c.id]: e.target.value },
                                }))
                              }
                              className="w-16 px-2 py-1 rounded border border-slate-300 text-center font-mono text-xs tabular-nums disabled:bg-slate-100"
                            />
                          </td>
                        );
                      })}
                      <td className="py-3 px-2 text-center font-mono text-xs font-semibold tabular-nums">
                        {rec ? `${rec.total_score} (${rec.grade})` : '—'}
                        {rec && <div className="text-[11px] font-normal text-slate-500">{rec.result_status}</div>}
                      </td>
                      <td className="py-3 px-2">
                        <input
                          disabled={Boolean(isLocked)}
                          placeholder="Remark..."
                          value={remarkInputs[key] ?? rec?.subject_remark ?? ''}
                          onChange={(e) => setRemarkInputs((p) => ({ ...p, [key]: e.target.value }))}
                          className="w-36 px-2 py-1 rounded border border-slate-300 text-xs disabled:bg-slate-100"
                        />
                      </td>
                      <td className="py-3 pl-2 text-right space-x-1.5 whitespace-nowrap">
                        <button
                          type="button"
                          disabled={Boolean(isLocked)}
                          onClick={() => handleSaveScore(st.id, false)}
                          className="px-2.5 py-1.5 rounded border border-slate-300 text-xs font-medium hover:bg-slate-50 disabled:opacity-40"
                        >
                          Save Draft
                        </button>
                        <button
                          type="button"
                          disabled={Boolean(isLocked)}
                          onClick={() => handleSaveScore(st.id, true)}
                          className="px-2.5 py-1.5 rounded bg-[#14532D] text-white text-xs font-medium hover:bg-emerald-900 disabled:opacity-40"
                        >
                          Submit
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'attendance' && activeAssignment && (
        <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <h3 className="font-semibold text-slate-900">
              Daily Roll Call — {activeAssignment.class_name} {activeAssignment.arm_name}
            </h3>
            <div className="flex flex-wrap items-center gap-3">
              <input
                type="date"
                value={attDate}
                onChange={(e) => setAttDate(e.target.value)}
                className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-mono"
              />
              <button
                type="button"
                onClick={handleSaveAttendance}
                className="px-4 py-2 rounded-lg bg-[#14532D] text-white text-xs font-medium hover:bg-emerald-900 whitespace-nowrap"
              >
                Save Attendance
              </button>
            </div>
          </div>
          <div className="divide-y divide-slate-100">
            {classStudents.map((st) => {
              const cur = attStates[st.id] || 'PRESENT';
              return (
                <div key={st.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <span className="font-medium text-sm text-slate-900">
                      {st.first_name} {st.last_name}
                    </span>
                    <span className="font-mono text-xs text-slate-500 ml-2">{st.admission_number}</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {(['PRESENT', 'LATE', 'ABSENT', 'EXCUSED'] as const).map((status) => (
                      <button
                        key={status}
                        type="button"
                        onClick={() => setAttStates((p) => ({ ...p, [st.id]: status }))}
                        className={`px-3 py-1 rounded text-xs font-medium border ${
                          cur === status ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-700 border-slate-300'
                        }`}
                      >
                        {status}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {subTab === 'homework' && activeAssignment && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <form onSubmit={handleCreateHomework} className="lg:col-span-5 bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-4">
            <h3 className="font-semibold text-slate-900">
              Publish Assignment ({activeAssignment.class_name} {activeAssignment.arm_name})
            </h3>
            <input
              required
              placeholder="Assignment title"
              value={hwForm.title}
              onChange={(e) => setHwForm({ ...hwForm, title: e.target.value })}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
            />
            <textarea
              required
              rows={3}
              placeholder="Instructions & resources"
              value={hwForm.instructions}
              onChange={(e) => setHwForm({ ...hwForm, instructions: e.target.value })}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                type="date"
                value={hwForm.dueDate}
                onChange={(e) => setHwForm({ ...hwForm, dueDate: e.target.value })}
                className="px-3 py-2 rounded-lg border border-slate-300 text-sm"
              />
              <input
                type="number"
                min={1}
                max={100}
                value={hwForm.maxPoints}
                onChange={(e) => setHwForm({ ...hwForm, maxPoints: Number(e.target.value) })}
                className="px-3 py-2 rounded-lg border border-slate-300 text-sm font-mono"
              />
            </div>
            <button type="submit" className="w-full py-2.5 rounded-lg bg-[#14532D] text-white text-xs font-medium hover:bg-emerald-900">
              Publish Homework
            </button>
          </form>

          <div className="lg:col-span-7 space-y-4">
            {data.homework.map((h) => (
              <div key={h.id} className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-5 space-y-3">
                <div className="flex flex-wrap justify-between items-start gap-2">
                  <div>
                    <p className="text-xs text-slate-500">
                      {h.class_name} {h.arm_name} · {h.subject_name} · Due {h.due_date}
                    </p>
                    <h4 className="font-semibold text-slate-900">{h.title}</h4>
                  </div>
                  <span className="font-mono text-xs text-slate-600">{h.submissions.length} submissions</span>
                </div>
                {h.submissions.map((sub) => (
                  <div key={sub.id} className="border-t border-slate-100 pt-3 text-xs space-y-2">
                    <p className="font-medium text-slate-800">
                      {sub.first_name} {sub.last_name} ({sub.admission_number}) — {sub.status}
                    </p>
                    <p className="text-slate-600 bg-slate-50 p-2 rounded">{sub.submission_text}</p>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="number"
                        placeholder={`Score /${h.max_points}`}
                        value={gradeDrafts[sub.id]?.score ?? String(sub.score ?? '')}
                        onChange={(e) =>
                          setGradeDrafts((p) => ({
                            ...p,
                            [sub.id]: { score: e.target.value, feedback: p[sub.id]?.feedback || '' },
                          }))
                        }
                        className="w-full sm:w-24 px-2 py-1.5 rounded border border-slate-300 font-mono"
                      />
                      <input
                        placeholder="Feedback..."
                        value={gradeDrafts[sub.id]?.feedback ?? ''}
                        onChange={(e) =>
                          setGradeDrafts((p) => ({
                            ...p,
                            [sub.id]: { score: p[sub.id]?.score || '', feedback: e.target.value },
                          }))
                        }
                        className="flex-1 min-w-0 px-2 py-1.5 rounded border border-slate-300"
                      />
                      <button
                        type="button"
                        onClick={() => handleGradeSubmission(sub.id)}
                        className="px-3 py-1.5 rounded bg-slate-900 text-white whitespace-nowrap"
                      >
                        Grade
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}

      {subTab === 'timetable' && (
        <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-semibold text-slate-900">My Weekly Teaching Timetable</h3>
              <p className="text-xs text-slate-500">
                Monday–Friday teaching schedule for {data.activePeriod?.session_name} ({data.activePeriod?.name})
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                toast.promise(
                  downloadSignedResource('TEACHER_TIMETABLE', teacherUserId, `teaching-timetable-${teacherUserId}.pdf`),
                  {
                    loading: 'Generating signed teaching timetable PDF...',
                    success: 'Teaching timetable PDF downloaded.',
                    error: (e) => (e instanceof Error ? e.message : 'Download failed.'),
                  }
                )
              }
              className="px-4 py-2 rounded-lg bg-[#14532D] text-white text-xs font-medium hover:bg-emerald-900 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" /> Download Timetable PDF
            </button>
          </div>

          {data.timetable.length === 0 ? (
            <p className="text-sm text-slate-500 py-4">No teaching timetable slots assigned yet for this term.</p>
          ) : (
            <div className="overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
              <table className="w-full min-w-[700px] text-xs text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-300 bg-stone-50 text-slate-600">
                    <th className="py-2.5 px-3 font-semibold w-24">Period</th>
                    {['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'].map((day) => (
                      <th key={day} className="py-2.5 px-3 font-semibold">
                        {day}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {Array.from(new Set(data.timetable.map((t) => t.period_number)))
                    .sort((a, b) => a - b)
                    .map((periodNum) => (
                      <tr key={periodNum} className="align-top">
                        <td className="py-3 px-3 font-mono font-semibold text-slate-800 bg-stone-50/60">
                          P{periodNum}
                        </td>
                        {['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'].map((day) => {
                          const slot = data.timetable.find(
                            (t) => t.day_of_week === day && t.period_number === periodNum
                          );
                          return (
                            <td key={day} className="py-2.5 px-3 border-l border-slate-100">
                              {slot ? (
                                <div className="space-y-0.5">
                                  <p className="font-semibold text-slate-900">{slot.subject_name}</p>
                                  <p className="text-emerald-900 font-medium">
                                    {slot.class_name} {slot.arm_name}
                                  </p>
                                  <p className="font-mono text-[11px] text-slate-500">
                                    {slot.start_time}–{slot.end_time} · {slot.venue}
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
      )}

      {subTab === 'messages' && (
        <div className="space-y-4">
          {data.threads.length === 0 ? (
            <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-8 text-center text-sm text-slate-500">
              No guardian message threads assigned yet.
            </div>
          ) : (
            data.threads.map((t) => (
              <div key={t.id} className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-5 space-y-3">
                <div>
                  <p className="text-xs text-slate-500">
                    Guardian: {t.guardian_name} (re: {t.first_name} {t.last_name})
                  </p>
                  <h4 className="font-semibold text-slate-900">{t.subject}</h4>
                </div>
                <div className="space-y-2">
                  {t.messages.map((m) => (
                    <div key={m.id} className="bg-slate-50 p-3 rounded-lg text-xs">
                      <strong>{m.sender_name}:</strong> {m.body}
                    </div>
                  ))}
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    placeholder="Reply to parent/guardian..."
                    value={replyDrafts[t.id] || ''}
                    onChange={(e) => setReplyDrafts((p) => ({ ...p, [t.id]: e.target.value }))}
                    className="flex-1 min-w-0 px-3 py-2 rounded-lg border border-slate-300 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => handleReplyThread(t.id)}
                    className="px-4 py-2 rounded-lg bg-[#14532D] text-white text-xs font-medium whitespace-nowrap"
                  >
                    Send Reply
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
