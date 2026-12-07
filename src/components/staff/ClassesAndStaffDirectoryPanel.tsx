import { useCallback, useEffect, useState } from 'react';
import { Award, BookOpen, GraduationCap, Users } from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch } from '../../lib/api.ts';
import type { ClassArmPopulation, StaffDirectoryEntry } from '../../types/domain.ts';

interface EnrolledStudentRow {
  id: number;
  admission_number: string;
  first_name: string;
  last_name: string;
  gender: string;
  academic_status: string;
  record_origin: string;
  class_arm_id: number;
  enrolment_status: string;
}

interface TeacherAssignmentRow {
  id: number;
  class_arm_id: number;
  subject_id: number;
  teacher_user_id: number;
  subject_name: string;
  subject_code: string;
  teacher_name: string;
}

interface ClassesApiPayload {
  classArms: ClassArmPopulation[];
  enrolledStudents: EnrolledStudentRow[];
  teacherAssignments: TeacherAssignmentRow[];
  staffDirectory: StaffDirectoryEntry[];
}

export function ClassesAndStaffDirectoryPanel() {
  const [data, setData] = useState<ClassesApiPayload | null>(null);
  const [selectedArmId, setSelectedArmId] = useState<number>(0);
  const [sectionFilter, setSectionFilter] = useState<'ALL' | 'JUNIOR' | 'SENIOR'>('ALL');
  const [viewMode, setViewMode] = useState<'classes' | 'staff'>('classes');

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<ClassesApiPayload>('/api/admin/classes');
      const arms = res.classArms || [];
      setData({
        classArms: arms,
        enrolledStudents: res.enrolledStudents || [],
        teacherAssignments: res.teacherAssignments || [],
        staffDirectory: res.staffDirectory || [],
      });
      if (arms.length > 0 && selectedArmId === 0) {
        setSelectedArmId(Number(arms[0].class_arm_id));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to load class populations and staff directory.');
    }
  }, [selectedArmId]);

  useEffect(() => {
    load();
  }, [load]);

  if (!data) {
    return (
      <div className="space-y-4">
        <div className="h-12 bg-slate-200 rounded-xl animate-pulse w-1/2" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <div className="h-32 bg-slate-200 rounded-xl animate-pulse" />
          <div className="h-32 bg-slate-200 rounded-xl animate-pulse" />
          <div className="h-32 bg-slate-200 rounded-xl animate-pulse" />
        </div>
      </div>
    );
  }

  const filteredArms = data.classArms.filter((arm) =>
    sectionFilter === 'ALL' ? true : arm.section === sectionFilter
  );
  const selectedArm =
    filteredArms.find((arm) => Number(arm.class_arm_id) === Number(selectedArmId)) || filteredArms[0] || null;

  const roster = selectedArm
    ? data.enrolledStudents.filter((s) => Number(s.class_arm_id) === Number(selectedArm.class_arm_id))
    : [];
  const armSubjects = selectedArm
    ? data.teacherAssignments.filter((ta) => Number(ta.class_arm_id) === Number(selectedArm.class_arm_id))
    : [];

  const totalEnrolledAcrossArms = data.classArms.reduce((acc, a) => acc + Number(a.active_population || 0), 0);

  return (
    <div className="space-y-6">
      <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="editorial-kicker text-[#8E6E46]">
            Current Session Registry · {data.classArms.length} Arms · {totalEnrolledAcrossArms} Active Students
          </p>
          <h2 className="font-serif text-xl sm:text-2xl text-[#292A26] mt-1">
            Classes, Student Rosters &amp; Leadership Directory
          </h2>
        </div>

        <div className="flex flex-wrap gap-2 self-start lg:self-auto">
          <button
            type="button"
            onClick={() => setViewMode('classes')}
            className={`px-3.5 py-2 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap border transition-colors ${
              viewMode === 'classes'
                ? 'bg-[#14532D] text-[#FCFBF8] border-[#14532D]'
                : 'bg-[#F5F2EB] text-[#292A26] border-[#C8C4BA] hover:bg-[#EAE5DA]'
            }`}
          >
            <GraduationCap className="w-3.5 h-3.5" /> Class Arms &amp; Rosters
          </button>
          <button
            type="button"
            onClick={() => setViewMode('staff')}
            className={`px-3.5 py-2 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap border transition-colors ${
              viewMode === 'staff'
                ? 'bg-[#14532D] text-[#FCFBF8] border-[#14532D]'
                : 'bg-[#F5F2EB] text-[#292A26] border-[#C8C4BA] hover:bg-[#EAE5DA]'
            }`}
          >
            <Users className="w-3.5 h-3.5" /> Principal &amp; Staff Directory
          </button>
        </div>
      </div>

      {viewMode === 'classes' && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-1 p-1 bg-slate-100 rounded-lg">
              {(['ALL', 'JUNIOR', 'SENIOR'] as const).map((sec) => (
                <button
                  key={sec}
                  type="button"
                  onClick={() => setSectionFilter(sec)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap ${
                    sectionFilter === sec ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {sec === 'ALL' ? 'All Secondary Arms' : sec === 'JUNIOR' ? 'Junior Secondary (JSS 1–3)' : 'Senior Secondary (SS 1–3)'}
                </button>
              ))}
            </div>
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              Showing {filteredArms.length} class arm(s)
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            {filteredArms.map((arm) => {
              const active = selectedArm && Number(selectedArm.class_arm_id) === Number(arm.class_arm_id);
              const pop = Number(arm.active_population || 0);
              return (
                <button
                  key={arm.class_arm_id}
                  type="button"
                  onClick={() => setSelectedArmId(Number(arm.class_arm_id))}
                  className={`text-left border p-4 transition-colors space-y-2 ${
                    active
                      ? 'bg-[#14532D] text-[#FCFBF8] border-[#14532D]'
                      : 'bg-[#FCFBF8] text-[#292A26] border-[#C8C4BA] hover:border-[#14532D]'
                  }`}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-serif text-lg">
                      {arm.class_name} {arm.arm_name}
                    </span>
                    <span className={`font-mono text-xs tabular-nums ${active ? 'text-[#EAE5DA]' : 'text-[#14532D] font-medium'}`}>
                      {pop} / {arm.capacity}
                    </span>
                  </div>
                  <p className={`text-xs truncate ${active ? 'text-[#EAE5DA]' : 'text-[#5F6058]'}`}>
                    Class Teacher: {arm.class_teacher_name || 'Unassigned'}
                  </p>
                  <p className={`text-[11px] font-mono ${active ? 'text-[#C8C4BA]' : 'text-[#8E6E46]'}`}>
                    {arm.room_label || 'Main Wing'} · {arm.section}
                  </p>
                </button>
              );
            })}
          </div>

          {selectedArm && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-8 bg-[#FCFBF8] border border-[#C8C4BA] p-5 sm:p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#C8C4BA] pb-3">
                  <div>
                    <p className="editorial-kicker text-[#8E6E46]">
                      {selectedArm.section} SECONDARY · {selectedArm.room_label || 'Academic Block'}
                    </p>
                    <h3 className="font-serif text-xl text-[#292A26] mt-0.5">
                      {selectedArm.class_name} {selectedArm.arm_name} — Student Roster ({roster.length} enrolled)
                    </h3>
                  </div>
                  <span className="text-xs text-[#5F6058]">
                    Class Teacher: <strong className="text-[#292A26]">{selectedArm.class_teacher_name || 'Assigned via Registry'}</strong>
                  </span>
                </div>

                {roster.length === 0 ? (
                  <p className="text-sm text-[#5F6058] py-6 text-center">No active student enrolments recorded in this arm yet.</p>
                ) : (
                  <div className="overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
                    <table className="w-full min-w-[460px] text-xs text-left">
                      <thead>
                        <tr className="border-b border-[#C8C4BA] text-[#5F6058]">
                          <th className="py-2.5 pr-3 font-medium">Admission #</th>
                          <th className="py-2.5 px-3 font-medium">Student Name</th>
                          <th className="py-2.5 px-3 font-medium">Gender</th>
                          <th className="py-2.5 pl-3 font-medium text-right">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#C8C4BA]/60">
                        {roster.map((st) => (
                          <tr key={st.id} className="hover:bg-[#F5F2EB]">
                            <td className="py-2.5 pr-3 font-mono font-semibold text-[#292A26]">{st.admission_number}</td>
                            <td className="py-2.5 px-3 font-medium text-[#292A26]">
                              {st.first_name} {st.last_name}
                            </td>
                            <td className="py-2.5 px-3 text-[#5F6058]">{st.gender}</td>
                            <td className="py-2.5 pl-3 text-right text-[#14532D] font-medium">{st.academic_status}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-4 sm:p-6 space-y-4">
                <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                  <BookOpen className="w-4 h-4 text-emerald-900 shrink-0" /> Subject Teachers ({armSubjects.length})
                </h3>
                {armSubjects.length === 0 ? (
                  <p className="text-xs text-slate-500">No subject allocations recorded for this arm yet.</p>
                ) : (
                  <div className="divide-y divide-slate-100 text-xs">
                    {armSubjects.map((ta) => (
                      <div key={ta.id} className="py-2.5 space-y-0.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-slate-900">{ta.subject_name}</span>
                          <span className="font-mono text-slate-500">{ta.subject_code}</span>
                        </div>
                        <p className="text-slate-600">{ta.teacher_name}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {viewMode === 'staff' && (
        <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#C8C4BA] pb-3">
            <h3 className="font-serif text-xl text-[#292A26] flex items-center gap-2">
              <Award className="w-5 h-5 text-[#14532D] shrink-0" /> School Leadership, Teaching &amp; Registry Personnel
            </h3>
            <span className="text-xs text-[#5F6058] font-mono tabular-nums">{data.staffDirectory.length} active profiles</span>
          </div>

          <div className="overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
            <table className="w-full min-w-[600px] text-xs text-left">
              <thead>
                <tr className="border-b border-[#C8C4BA] text-[#5F6058]">
                  <th className="py-2.5 pr-3 font-medium">Staff ID</th>
                  <th className="py-2.5 px-3 font-medium">Name &amp; Contact</th>
                  <th className="py-2.5 px-3 font-medium">Designation &amp; Department</th>
                  <th className="py-2.5 px-3 font-medium">Category</th>
                  <th className="py-2.5 pl-3 font-medium">Qualification</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#C8C4BA]/60">
                {data.staffDirectory.map((staff) => (
                  <tr key={staff.id} className="hover:bg-[#F5F2EB]">
                    <td className="py-3 pr-3 font-mono font-semibold text-[#292A26] whitespace-nowrap">{staff.staff_code}</td>
                    <td className="py-3 px-3">
                      <div className="font-medium text-[#292A26]">{staff.full_name}</div>
                      <div className="text-[#5F6058] font-mono text-[11px]">{staff.email || staff.phone || '—'}</div>
                    </td>
                    <td className="py-3 px-3">
                      <div className="font-medium text-[#292A26]">{staff.designation}</div>
                      <div className="text-[#5F6058]">{staff.department}</div>
                    </td>
                    <td className="py-3 px-3 text-[#292A26]">{staff.staff_category}</td>
                    <td className="py-3 pl-3 text-[#5F6058]">{staff.qualification || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
