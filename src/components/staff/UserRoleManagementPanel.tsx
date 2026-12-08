import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { KeyRound, Plus, ShieldCheck, UserCheck, UserX } from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch } from '../../lib/api.ts';
import {
  PERMISSION_CODES,
  ROLE_META,
  STAFF_ROLE_CODES,
  type PermissionCode,
  type RoleCode,
} from '../../../shared/permissions.ts';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog.tsx';

interface UserOverrideRecord {
  id: number;
  effect: 'GRANT' | 'REVOKE';
  permission_code: string;
  reason: string;
  expires_at: string | null;
  granted_by_name: string | null;
}

interface StaffUserRow {
  id: number;
  email: string | null;
  username: string | null;
  full_name: string;
  phone: string | null;
  status: 'ACTIVE' | 'PENDING_CLAIM' | 'SUSPENDED' | 'ARCHIVED';
  staff_code: string | null;
  department: string | null;
  designation: string | null;
  staff_category: string | null;
  roles: string[];
  overrides: UserOverrideRecord[];
}

export function UserRoleManagementPanel({ currentUserId }: { currentUserId: number }) {
  const [users, setUsers] = useState<StaffUserRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreateModal, setShowCreateModal] = useState(false);

  const [createForm, setCreateForm] = useState({
    fullName: '',
    email: '',
    username: '',
    phone: '+234 ',
    password: '',
    roles: ['TEACHER'] as RoleCode[],
    staffCode: '',
    department: 'Sciences',
    designation: 'Subject Teacher',
    staffCategory: 'TEACHING' as 'LEADERSHIP' | 'TEACHING' | 'ADMINISTRATION' | 'FINANCE' | 'SUPPORT',
    qualification: 'B.Sc. (Ed)',
  });

  const [roleModalUser, setRoleModalUser] = useState<StaffUserRow | null>(null);
  const [selectedRoles, setSelectedRoles] = useState<RoleCode[]>([]);
  const [roleReason, setRoleReason] = useState('');

  const [overrideModalUser, setOverrideModalUser] = useState<StaffUserRow | null>(null);
  const [overridePerm, setOverridePerm] = useState<PermissionCode>('payment.read');
  const [overrideEffect, setOverrideEffect] = useState<'GRANT' | 'REVOKE' | 'CLEAR'>('GRANT');
  const [overrideReason, setOverrideReason] = useState('');

  const [statusModalUser, setStatusModalUser] = useState<StaffUserRow | null>(null);
  const [nextStatus, setNextStatus] = useState<'ACTIVE' | 'SUSPENDED' | 'ARCHIVED'>('SUSPENDED');
  const [statusReason, setStatusReason] = useState('');

  const loadUsers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ users: StaffUserRow[] }>('/api/admin/users');
      setUsers(res.users || []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to load staff & role directory.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadUsers();
  }, [loadUsers]);

  const handleCreateUser = async (e: FormEvent) => {
    e.preventDefault();
    await toast.promise(
      apiFetch<{ message: string }>('/api/admin/users', {
        method: 'POST',
        body: JSON.stringify(createForm),
      }).then(async (res) => {
        setShowCreateModal(false);
        setCreateForm({
          fullName: '',
          email: '',
          username: '',
          phone: '+234 ',
          password: '',
          roles: ['TEACHER'],
          staffCode: '',
          department: 'Sciences',
          designation: 'Subject Teacher',
          staffCategory: 'TEACHING',
          qualification: 'B.Sc. (Ed)',
        });
        await loadUsers();
        return res;
      }),
      {
        loading: 'Provisioning staff account and assigning roles...',
        success: (res) => res.message,
        error: (err) => (err instanceof Error ? err.message : 'Unable to create staff account.'),
      }
    );
  };

  const handleSaveRoles = async (e: FormEvent) => {
    e.preventDefault();
    if (!roleModalUser) return;
    await toast.promise(
      apiFetch<{ message: string }>(`/api/admin/users/${roleModalUser.id}/roles`, {
        method: 'PATCH',
        body: JSON.stringify({ roles: selectedRoles, reason: roleReason }),
      }).then(async (res) => {
        setRoleModalUser(null);
        setRoleReason('');
        await loadUsers();
        return res;
      }),
      {
        loading: 'Updating user roles and revoking stale sessions...',
        success: (res) => res.message,
        error: (err) => (err instanceof Error ? err.message : 'Role update failed.'),
      }
    );
  };

  const handleSaveOverride = async (e: FormEvent) => {
    e.preventDefault();
    if (!overrideModalUser) return;
    await toast.promise(
      apiFetch<{ message: string }>(`/api/admin/users/${overrideModalUser.id}/overrides`, {
        method: 'POST',
        body: JSON.stringify({
          permissionCode: overridePerm,
          effect: overrideEffect,
          reason: overrideReason,
        }),
      }).then(async (res) => {
        setOverrideModalUser(null);
        setOverrideReason('');
        await loadUsers();
        return res;
      }),
      {
        loading: 'Applying audited permission override...',
        success: (res) => res.message,
        error: (err) => (err instanceof Error ? err.message : 'Override update failed.'),
      }
    );
  };

  const handleSaveStatus = async (e: FormEvent) => {
    e.preventDefault();
    if (!statusModalUser) return;
    await toast.promise(
      apiFetch<{ message: string }>(`/api/admin/users/${statusModalUser.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus, reason: statusReason }),
      }).then(async (res) => {
        setStatusModalUser(null);
        setStatusReason('');
        await loadUsers();
        return res;
      }),
      {
        loading: 'Updating user account status...',
        success: (res) => res.message,
        error: (err) => (err instanceof Error ? err.message : 'Status update failed.'),
      }
    );
  };

  const toggleRoleSelection = (code: RoleCode, list: RoleCode[], setList: (next: RoleCode[]) => void) => {
    if (list.includes(code)) {
      if (list.length === 1) return;
      setList(list.filter((c) => c !== code));
    } else {
      setList([...list, code]);
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <p className="editorial-kicker text-[#8E6E46]">Role-Based Governance &amp; Separation of Duties</p>
          <h2 className="font-serif text-xl sm:text-2xl text-[#292A26] flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-[#14532D] shrink-0" /> Staff Accounts, Roles &amp; Permission Overrides
          </h2>
          <p className="text-xs text-[#5F6058]">
            Financial ledgers belong strictly to Finance / Bursar and Proprietor. Self-escalation and removing the sole active Proprietor are blocked.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowCreateModal(true)}
          className="px-4 py-2.5 rounded-lg bg-[#14532D] text-white text-xs font-medium hover:bg-emerald-900 inline-flex items-center gap-2 whitespace-nowrap self-start"
        >
          <Plus className="w-4 h-4" /> Provision Staff Account
        </button>
      </div>

      {loading && users.length === 0 ? (
        <div className="h-40 bg-[#EAE5DA] animate-pulse" />
      ) : (
        <div className="bg-[#FCFBF8] border border-[#C8C4BA] p-4 sm:p-6">
          <div className="overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
            <table className="w-full min-w-[760px] text-xs text-left">
              <thead>
                <tr className="border-b border-[#C8C4BA] text-[#5F6058]">
                  <th className="py-2.5 pr-3 font-medium">Staff Member</th>
                  <th className="py-2.5 px-3 font-medium">Department / Title</th>
                  <th className="py-2.5 px-3 font-medium">Assigned Roles</th>
                  <th className="py-2.5 px-3 font-medium">Permission Overrides</th>
                  <th className="py-2.5 px-3 font-medium">Status</th>
                  <th className="py-2.5 pl-3 font-medium text-right">Governance Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#C8C4BA]/60">
                {users.map((u) => {
                  const isSelf = u.id === currentUserId;
                  return (
                    <tr key={u.id} className="align-top">
                      <td className="py-3 pr-3">
                        <p className="font-semibold text-[#292A26]">
                          {u.full_name} {isSelf && <span className="text-[10px] font-mono text-[#14532D]">(You)</span>}
                        </p>
                        <p className="font-mono text-[11px] text-[#5F6058]">{u.email || u.username}</p>
                        {u.staff_code && <p className="font-mono text-[10px] text-[#8E6E46]">{u.staff_code}</p>}
                      </td>
                      <td className="py-3 px-3">
                        <p className="text-[#292A26] font-medium">{u.designation || 'Staff Member'}</p>
                        <p className="text-[#5F6058]">{u.department || 'General'}</p>
                      </td>
                      <td className="py-3 px-3 space-y-1">
                        {u.roles.map((r) => (
                          <div key={r} className="font-mono text-[11px] text-[#14532D] font-semibold">
                            {ROLE_META[r as RoleCode]?.shortTitle || r} ({r})
                          </div>
                        ))}
                      </td>
                      <td className="py-3 px-3 space-y-1">
                        {u.overrides.length === 0 ? (
                          <span className="text-[#5F6058]">Role defaults only</span>
                        ) : (
                          u.overrides.map((ov) => (
                            <div
                              key={ov.id}
                              className={`text-[11px] font-mono ${ov.effect === 'GRANT' ? 'text-emerald-800' : 'text-red-700'}`}
                            >
                              {ov.effect}: {ov.permission_code}
                            </div>
                          ))
                        )}
                      </td>
                      <td className="py-3 px-3 font-mono font-semibold">
                        <span
                          className={
                            u.status === 'ACTIVE'
                              ? 'text-[#14532D]'
                              : u.status === 'SUSPENDED'
                                ? 'text-amber-700'
                                : 'text-red-700'
                          }
                        >
                          {u.status}
                        </span>
                      </td>
                      <td className="py-3 pl-3 text-right space-x-2 whitespace-nowrap">
                        <button
                          type="button"
                          disabled={isSelf}
                          onClick={() => {
                            setRoleModalUser(u);
                            setSelectedRoles(u.roles as RoleCode[]);
                            setRoleReason('');
                          }}
                          className="text-[#14532D] font-medium hover:underline disabled:opacity-40"
                        >
                          Edit Roles
                        </button>
                        <button
                          type="button"
                          disabled={isSelf}
                          onClick={() => {
                            setOverrideModalUser(u);
                            setOverridePerm('payment.read');
                            setOverrideEffect('GRANT');
                            setOverrideReason('');
                          }}
                          className="text-[#292A26] font-medium hover:underline disabled:opacity-40 inline-flex items-center gap-1"
                        >
                          <KeyRound className="w-3 h-3" /> Override
                        </button>
                        <button
                          type="button"
                          disabled={isSelf}
                          onClick={() => {
                            setStatusModalUser(u);
                            setNextStatus(u.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE');
                            setStatusReason('');
                          }}
                          className="text-red-700 font-medium hover:underline disabled:opacity-40 inline-flex items-center gap-1"
                        >
                          {u.status === 'ACTIVE' ? <UserX className="w-3 h-3" /> : <UserCheck className="w-3 h-3" />}
                          {u.status === 'ACTIVE' ? 'Suspend' : 'Reactivate'}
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

      {/* Provision Staff Account Modal */}
      <Dialog open={showCreateModal} onOpenChange={setShowCreateModal}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Provision New Staff Account</DialogTitle>
            <DialogDescription>Creates a staff profile, login credentials, and explicit role assignments.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateUser} className="space-y-3.5 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                required
                placeholder="Full Name"
                value={createForm.fullName}
                onChange={(e) => setCreateForm({ ...createForm, fullName: e.target.value })}
                className="px-3 py-2 rounded-lg border border-slate-300"
              />
              <input
                required
                type="email"
                placeholder="School Email"
                value={createForm.email}
                onChange={(e) => setCreateForm({ ...createForm, email: e.target.value })}
                className="px-3 py-2 rounded-lg border border-slate-300"
              />
              <input
                required
                placeholder="Username (e.g. bursar.asst)"
                value={createForm.username}
                onChange={(e) => setCreateForm({ ...createForm, username: e.target.value })}
                className="px-3 py-2 rounded-lg border border-slate-300 font-mono"
              />
              <input
                required
                type="password"
                minLength={8}
                placeholder="Initial Password (min 8 chars)"
                value={createForm.password}
                onChange={(e) => setCreateForm({ ...createForm, password: e.target.value })}
                className="px-3 py-2 rounded-lg border border-slate-300"
              />
              <input
                required
                placeholder="Staff Code (e.g. LHC-STF-022)"
                value={createForm.staffCode}
                onChange={(e) => setCreateForm({ ...createForm, staffCode: e.target.value })}
                className="px-3 py-2 rounded-lg border border-slate-300 font-mono"
              />
              <input
                required
                placeholder="Department"
                value={createForm.department}
                onChange={(e) => setCreateForm({ ...createForm, department: e.target.value })}
                className="px-3 py-2 rounded-lg border border-slate-300"
              />
              <input
                required
                placeholder="Designation"
                value={createForm.designation}
                onChange={(e) => setCreateForm({ ...createForm, designation: e.target.value })}
                className="px-3 py-2 rounded-lg border border-slate-300"
              />
              <select
                value={createForm.staffCategory}
                onChange={(e) =>
                  setCreateForm({ ...createForm, staffCategory: e.target.value as typeof createForm.staffCategory })
                }
                className="px-3 py-2 rounded-lg border border-slate-300"
              >
                <option value="TEACHING">TEACHING</option>
                <option value="ADMINISTRATION">ADMINISTRATION</option>
                <option value="FINANCE">FINANCE</option>
                <option value="LEADERSHIP">LEADERSHIP</option>
                <option value="SUPPORT">SUPPORT</option>
              </select>
            </div>
            <input
              required
              placeholder="Qualification (e.g. M.Ed, ACA)"
              value={createForm.qualification}
              onChange={(e) => setCreateForm({ ...createForm, qualification: e.target.value })}
              className="w-full px-3 py-2 rounded-lg border border-slate-300"
            />
            <div className="space-y-1.5 pt-1">
              <p className="font-semibold text-slate-700">Assigned Roles</p>
              <div className="grid grid-cols-2 gap-2">
                {STAFF_ROLE_CODES.map((rc) => (
                  <label key={rc} className="flex items-center gap-2 border border-slate-200 rounded p-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={createForm.roles.includes(rc)}
                      onChange={() =>
                        toggleRoleSelection(rc, createForm.roles, (next) => setCreateForm({ ...createForm, roles: next }))
                      }
                      className="accent-emerald-900"
                    />
                    <span>{ROLE_META[rc].shortTitle}</span>
                  </label>
                ))}
              </div>
            </div>
            <DialogFooter>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="px-4 py-2 rounded-lg border border-slate-300 font-medium"
              >
                Cancel
              </button>
              <button type="submit" className="px-4 py-2 rounded-lg bg-[#14532D] text-white font-medium">
                Create Staff Account
              </button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Edit Roles Modal */}
      <Dialog open={Boolean(roleModalUser)} onOpenChange={(o) => (!o ? setRoleModalUser(null) : undefined)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Edit Roles — {roleModalUser?.full_name}</DialogTitle>
            <DialogDescription>Updates user roles, invalidates active sessions, and logs an audit entry.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveRoles} className="space-y-4 text-xs">
            <div className="space-y-2">
              {STAFF_ROLE_CODES.map((rc) => (
                <label key={rc} className="flex items-start gap-2.5 border border-slate-200 rounded p-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={selectedRoles.includes(rc)}
                    onChange={() => toggleRoleSelection(rc, selectedRoles, setSelectedRoles)}
                    className="mt-0.5 accent-emerald-900"
                  />
                  <div>
                    <p className="font-semibold text-slate-900">
                      {ROLE_META[rc].label} ({rc})
                    </p>
                    <p className="text-slate-500">{ROLE_META[rc].description}</p>
                  </div>
                </label>
              ))}
            </div>
            <textarea
              required
              minLength={4}
              rows={2}
              placeholder="Mandatory audit justification..."
              value={roleReason}
              onChange={(e) => setRoleReason(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-300"
            />
            <DialogFooter>
              <button type="button" onClick={() => setRoleModalUser(null)} className="px-4 py-2 rounded-lg border border-slate-300">
                Cancel
              </button>
              <button type="submit" className="px-4 py-2 rounded-lg bg-[#14532D] text-white font-medium">
                Save Role Assignments
              </button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Permission Override Modal */}
      <Dialog open={Boolean(overrideModalUser)} onOpenChange={(o) => (!o ? setOverrideModalUser(null) : undefined)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Permission Override — {overrideModalUser?.full_name}</DialogTitle>
            <DialogDescription>
              Explicitly grant, revoke, or clear an individual permission without altering base institutional roles.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveOverride} className="space-y-4 text-xs">
            <div>
              <label className="block font-medium text-slate-700 mb-1">Permission Code</label>
              <select
                value={overridePerm}
                onChange={(e) => setOverridePerm(e.target.value as PermissionCode)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono"
              >
                {PERMISSION_CODES.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Effect</label>
              <select
                value={overrideEffect}
                onChange={(e) => setOverrideEffect(e.target.value as typeof overrideEffect)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300"
              >
                <option value="GRANT">GRANT explicit permission</option>
                <option value="REVOKE">REVOKE permission</option>
                <option value="CLEAR">CLEAR override (restore role default)</option>
              </select>
            </div>
            <textarea
              required
              minLength={4}
              rows={2}
              placeholder="Documented reason for override..."
              value={overrideReason}
              onChange={(e) => setOverrideReason(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-300"
            />
            <DialogFooter>
              <button type="button" onClick={() => setOverrideModalUser(null)} className="px-4 py-2 rounded-lg border border-slate-300">
                Cancel
              </button>
              <button type="submit" className="px-4 py-2 rounded-lg bg-[#14532D] text-white font-medium">
                Apply Override
              </button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Account Status Modal */}
      <Dialog open={Boolean(statusModalUser)} onOpenChange={(o) => (!o ? setStatusModalUser(null) : undefined)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Update Account Status — {statusModalUser?.full_name}</DialogTitle>
            <DialogDescription>Suspending immediately revokes all active login sessions.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveStatus} className="space-y-4 text-xs">
            <select
              value={nextStatus}
              onChange={(e) => setNextStatus(e.target.value as typeof nextStatus)}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono"
            >
              <option value="ACTIVE">ACTIVE</option>
              <option value="SUSPENDED">SUSPENDED</option>
              <option value="ARCHIVED">ARCHIVED</option>
            </select>
            <textarea
              required
              minLength={4}
              rows={2}
              placeholder="Mandatory audit reason..."
              value={statusReason}
              onChange={(e) => setStatusReason(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-300"
            />
            <DialogFooter>
              <button type="button" onClick={() => setStatusModalUser(null)} className="px-4 py-2 rounded-lg border border-slate-300">
                Cancel
              </button>
              <button type="submit" className="px-4 py-2 rounded-lg bg-red-700 text-white font-medium">
                Confirm Status Update
              </button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
