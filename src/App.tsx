/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Award,
  Bell,
  BookOpen,
  Building2,
  Calendar,
  ClipboardCheck,
  CreditCard,
  Database,
  FileText,
  Globe,
  GraduationCap,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquare,
  Newspaper,
  ShieldAlert,
  UserCheck,
  UserCog,
  Users,
} from 'lucide-react';
import { MotionConfig } from 'motion/react';
import { toast } from 'sonner';
import { ApiError, apiFetch, setAuthToken } from './lib/api.ts';
import type { AuthUser, NotificationItem, PublicBootstrapData } from './types/domain.ts';
import {
  canAccessStaffWorkspace,
  getPrimaryRoleTitle,
  getVisibleStaffTabs,
  hasFinancialAccess,
  hasUserPermission,
} from '../shared/permissions.ts';
import { Toaster } from './components/ui/sonner.tsx';
import { Sheet, SheetContent } from './components/ui/sheet.tsx';
import { PublicWebsite, type PublicPageKey } from './components/public/PublicWebsite.tsx';
import { PortalPanelTransition } from './components/motion/MotionPrimitives.tsx';
import { PortalAuthGate } from './components/auth/PortalAuthGate.tsx';
import { ApplicantPortal } from './components/portal/ApplicantPortal.tsx';
import { StudentGuardianPortal } from './components/portal/StudentGuardianPortal.tsx';
import { StaffAdminPortal } from './components/staff/StaffAdminPortal.tsx';

type AppViewMode = 'public' | 'auth' | 'workspace';

interface NavItem {
  id: string;
  group: 'Admissions' | 'Family & Student' | 'Staff & Administration';
  label: string;
  icon: typeof LayoutDashboard;
}

const PUBLIC_PATHS: Record<string, PublicPageKey> = {
  '/': 'home',
  '/about': 'about',
  '/academics': 'academics',
  '/admissions': 'admissions',
  '/campus': 'campus',
  '/news': 'news',
  '/contact': 'contact',
};

function parseRouteFromPath(): { mode: AppViewMode; page: PublicPageKey } {
  const path = window.location.pathname.toLowerCase();
  if (path.startsWith('/portal')) {
    return { mode: 'auth', page: 'home' };
  }
  return { mode: 'public', page: PUBLIC_PATHS[path] || 'home' };
}

export default function App() {
  const initialRoute = parseRouteFromPath();
  const [viewMode, setViewMode] = useState<AppViewMode>(initialRoute.mode);
  const [publicPage, setPublicPage] = useState<PublicPageKey>(initialRoute.page);
  const [authTab, setAuthTab] = useState<'login' | 'apply'>('login');

  const [bootstrap, setBootstrap] = useState<PublicBootstrapData | null>(null);
  const [bootFailure, setBootFailure] = useState<{
    message: string;
    code?: string;
    missingVars?: string[];
  } | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [notifOpen, setNotifOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [activeNavId, setActiveNavId] = useState<string>('');

  const loadBootstrap = useCallback(async () => {
    setBootFailure(null);
    try {
      const data = await apiFetch<PublicBootstrapData>('/api/public/bootstrap');
      if (!data || typeof data !== 'object' || !data.school) {
        throw new ApiError('Public bootstrap payload is incomplete or malformed.', 502, 'INVALID_BOOTSTRAP');
      }
      setBootstrap({
        ...data,
        classes: data.classes || [],
        subjects: data.subjects || [],
        admissionPeriods: data.admissionPeriods || [],
        announcements: data.announcements || [],
        events: data.events || [],
        gallery: data.gallery || [],
        publicDocuments: data.publicDocuments || [],
        gradingScale: data.gradingScale || [],
        assessmentComponents: data.assessmentComponents || [],
        leadership: data.leadership || [],
        classPopulations: data.classPopulations || [],
      });
    } catch (err) {
      if (err instanceof ApiError) {
        setBootFailure({
          message: err.message,
          code: err.code,
          missingVars: err.missingVars,
        });
      } else {
        setBootFailure({
          message: err instanceof Error ? err.message : 'Unable to load school platform.',
        });
      }
    }
  }, []);

  const loadMe = useCallback(async () => {
    try {
      const res = await apiFetch<{ user: AuthUser; notifications: NotificationItem[] }>('/api/auth/me');
      setUser(res.user);
      setNotifications(res.notifications || []);
    } catch {
      // keep existing session user if refresh transient
    }
  }, []);

  useEffect(() => {
    loadBootstrap();
  }, [loadBootstrap]);

  useEffect(() => {
    const onPopState = () => {
      const parsed = parseRouteFromPath();
      if (parsed.mode === 'auth') {
        setViewMode(user ? 'workspace' : 'auth');
      } else {
        setViewMode('public');
        setPublicPage(parsed.page);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [user]);

  const navItems = useMemo<NavItem[]>(() => {
    if (!user) return [];
    const items: NavItem[] = [];
    const hasRole = (r: string) => user.roles.includes(r);

    if (canAccessStaffWorkspace(user)) {
      const visibleTabs = new Set(getVisibleStaffTabs(user));

      if (visibleTabs.has('OVERVIEW')) {
        items.push({ id: 'staff:overview', group: 'Staff & Administration', label: 'Overview', icon: LayoutDashboard });
      }
      if (visibleTabs.has('CLASSES')) {
        items.push({
          id: 'staff:classes',
          group: 'Staff & Administration',
          label: 'Classes & Staff',
          icon: GraduationCap,
        });
      }
      if (visibleTabs.has('TEACHER')) {
        items.push({ id: 'staff:teacher', group: 'Staff & Administration', label: 'Teacher Desk', icon: BookOpen });
      }
      if (visibleTabs.has('ADMISSIONS')) {
        items.push({ id: 'staff:admissions', group: 'Staff & Administration', label: 'Admissions', icon: ClipboardCheck });
      }
      if (visibleTabs.has('ACADEMICS')) {
        items.push({
          id: 'staff:academics',
          group: 'Staff & Administration',
          label: 'Academics & Policies',
          icon: Award,
        });
      }
      if (hasUserPermission(user, 'student.read')) {
        items.push({ id: 'staff:students', group: 'Staff & Administration', label: 'Student Registry', icon: Users });
      }
      if (visibleTabs.has('FINANCE') && hasFinancialAccess(user)) {
        items.push({ id: 'staff:finance', group: 'Staff & Administration', label: 'Finance & Remita', icon: CreditCard });
      }
      if (hasUserPermission(user, 'content.publish')) {
        items.push({ id: 'staff:cms', group: 'Staff & Administration', label: 'News & Notices', icon: Newspaper });
      }
      if (hasUserPermission(user, 'audit.read')) {
        items.push({ id: 'staff:audit', group: 'Staff & Administration', label: 'Audit Logs', icon: ShieldAlert });
      }
      if (visibleTabs.has('USERS')) {
        items.push({ id: 'staff:users', group: 'Staff & Administration', label: 'Staff & Roles', icon: UserCog });
      }
    }

    if (hasRole('STUDENT') || hasRole('GUARDIAN')) {
      items.push({ id: 'portal:overview', group: 'Family & Student', label: 'Student Overview', icon: LayoutDashboard });
      items.push({ id: 'portal:results', group: 'Family & Student', label: 'Results & Reports', icon: Award });
      items.push({ id: 'portal:fees', group: 'Family & Student', label: 'Fees & Remita', icon: CreditCard });
      items.push({ id: 'portal:academics', group: 'Family & Student', label: 'Timetable & Attendance', icon: Calendar });
      items.push({ id: 'portal:homework', group: 'Family & Student', label: 'Assignments', icon: BookOpen });
      items.push({ id: 'portal:profile', group: 'Family & Student', label: 'Verified Profile', icon: UserCheck });
      if (hasRole('GUARDIAN')) {
        items.push({ id: 'portal:messages', group: 'Family & Student', label: 'Teacher Messages', icon: MessageSquare });
      }
    }

    if (hasRole('APPLICANT')) {
      items.push({ id: 'applicant:applications', group: 'Admissions', label: 'My Applications', icon: FileText });
    }

    return items;
  }, [user]);

  useEffect(() => {
    if (navItems.length > 0 && !navItems.some((item) => item.id === activeNavId)) {
      setActiveNavId(navItems[0].id);
    }
  }, [navItems, activeNavId]);

  const navigatePublic = (page: PublicPageKey) => {
    setPublicPage(page);
    setViewMode('public');
    const targetPath = page === 'home' ? '/' : `/${page}`;
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
  };

  const handleEnterPortal = (mode: 'login' | 'apply' = 'login') => {
    setAuthTab(mode);
    if (window.location.pathname !== '/portal') {
      window.history.pushState({}, '', '/portal');
    }
    if (user) {
      setViewMode('workspace');
      loadMe();
    } else {
      setViewMode('auth');
    }
  };

  const handleAuthenticated = async (authedUser: AuthUser) => {
    setUser(authedUser);
    setViewMode('workspace');
    setActiveNavId('');
    const params = new URLSearchParams(window.location.search);
    const paymentRef = params.get('paymentRef') || params.get('orderId');
    const rrrParam = params.get('rrr') || params.get('RRR');

    if (window.location.pathname !== '/portal') {
      window.history.pushState({}, '', '/portal');
    } else if (paymentRef || rrrParam) {
      window.history.replaceState({}, '', '/portal');
    }
    await loadMe();

    if (paymentRef || rrrParam) {
      try {
        const res = await apiFetch<{ status: string; message: string }>('/api/payments/verify', {
          method: 'POST',
          body: JSON.stringify({
            ...(paymentRef ? { internalRef: paymentRef } : {}),
            ...(rrrParam ? { rrr: rrrParam } : {}),
          }),
        });
        toast.info(`Remita Return Verification (${res.status}): ${res.message}`);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Unable to verify payment callback on server.');
      }
    }
  };

  const handleSignOut = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // clear local session regardless
    }
    setAuthToken(null);
    setUser(null);
    setNotifications([]);
    setNotifOpen(false);
    setViewMode('auth');
    toast.info('Signed out of portal workspace.');
  };

  const handleMarkNotificationsRead = async () => {
    const nextOpen = !notifOpen;
    setNotifOpen(nextOpen);
    if (nextOpen && notifications.some((n) => !n.is_read)) {
      try {
        await apiFetch('/api/portal/notifications/read', { method: 'POST' });
        setNotifications((prev) => prev.map((n) => ({ ...n, is_read: 1 })));
      } catch {
        // ignore
      }
    }
  };

  if (bootFailure) {
    const isSupabaseMissing = bootFailure.code === 'SUPABASE_NOT_CONFIGURED';
    return (
      <MotionConfig reducedMotion="user">
        <Toaster />
        <div className="min-h-screen bg-[#FBF9F5] flex items-center justify-center p-4 sm:p-6">
          <div className="max-w-lg w-full bg-white border border-stone-200 rounded-xl p-6 sm:p-8 space-y-5 shadow-xs">
            <div className="flex items-start gap-3">
              <div className="p-2.5 rounded-lg bg-emerald-50 text-[#14532D] shrink-0">
                <Database className="w-5 h-5" />
              </div>
              <div className="space-y-1 min-w-0">
                <h1 className="font-serif text-xl sm:text-2xl text-stone-900">
                  {isSupabaseMissing ? 'Supabase PostgreSQL Configuration Required' : 'Database Connection Interrupted'}
                </h1>
                <p className="text-sm text-stone-600 leading-relaxed break-words">{bootFailure.message}</p>
              </div>
            </div>

            {isSupabaseMissing && (
              <div className="rounded-lg bg-stone-50 border border-stone-200 p-4 text-xs text-stone-700 space-y-2">
                <p className="font-semibold text-stone-900">
                  Add your Supabase connection environment variables in the runtime Secrets panel:
                </p>
                <ul className="list-disc pl-4 space-y-1 font-mono text-[11px] text-stone-700 break-all">
                  {(bootFailure.missingVars && bootFailure.missingVars.length > 0
                    ? bootFailure.missingVars
                    : ['DATABASE_URL', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']
                  ).map((v) => (
                    <li key={v}>{v}</li>
                  ))}
                </ul>
                <p className="text-stone-600 pt-1">
                  Once configured, the server automatically applies versioned PostgreSQL migrations and idempotently
                  seeds all classes, arms, leadership, and student rosters.
                </p>
              </div>
            )}

            <button
              type="button"
              onClick={loadBootstrap}
              className="w-full sm:w-auto px-5 py-2.5 rounded-lg bg-[#14532D] text-white text-sm font-medium hover:bg-emerald-900 transition-colors"
            >
              Retry Connection
            </button>
          </div>
        </div>
      </MotionConfig>
    );
  }

  if (!bootstrap) {
    return (
      <MotionConfig reducedMotion="user">
        <Toaster />
        <div className="min-h-screen bg-[#FBF9F5] flex items-center justify-center p-4 sm:p-6">
          <div className="max-w-lg w-full space-y-4">
            <div className="h-8 bg-stone-200 rounded w-1/2 animate-pulse" />
            <div className="h-48 bg-stone-200 rounded-xl animate-pulse" />
            <div className="grid grid-cols-3 gap-4">
              <div className="h-24 bg-stone-200 rounded-lg animate-pulse" />
              <div className="h-24 bg-stone-200 rounded-lg animate-pulse" />
              <div className="h-24 bg-stone-200 rounded-lg animate-pulse" />
            </div>
          </div>
        </div>
      </MotionConfig>
    );
  }

  if (viewMode === 'public') {
    return (
      <MotionConfig reducedMotion="user">
        <Toaster />
        <PublicWebsite
          data={bootstrap}
          currentPage={publicPage}
          onNavigate={navigatePublic}
          onEnterPortal={handleEnterPortal}
        />
      </MotionConfig>
    );
  }

  if (viewMode === 'auth' || !user) {
    return (
      <MotionConfig reducedMotion="user">
        <Toaster />
        <PortalAuthGate
          school={bootstrap.school}
          initialTab={authTab}
          onAuthenticated={handleAuthenticated}
          onBackToSite={() => navigatePublic('home')}
        />
      </MotionConfig>
    );
  }

  const currentNav = navItems.find((n) => n.id === activeNavId) || navItems[0];
  const unreadCount = notifications.filter((n) => !n.is_read).length;
  const groups = Array.from(new Set(navItems.map((n) => n.group)));

  const renderWorkspaceContent = () => {
    if (!currentNav) {
      return (
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-600">
          Your account is authenticated, but no active portal workspace roles are currently assigned.
        </div>
      );
    }

    const [scope, subTab] = currentNav.id.split(':');
    if (scope === 'staff') {
      return (
        <PortalPanelTransition panelKey={currentNav.id}>
          <StaffAdminPortal
            user={user}
            activeTab={subTab}
            bootstrap={bootstrap}
            onRefreshPublic={loadBootstrap}
          />
        </PortalPanelTransition>
      );
    }
    if (scope === 'portal') {
      return (
        <PortalPanelTransition panelKey={currentNav.id}>
          <StudentGuardianPortal user={user} activeTab={subTab} />
        </PortalPanelTransition>
      );
    }
    return (
      <PortalPanelTransition panelKey={currentNav.id}>
        <ApplicantPortal user={user} bootstrap={bootstrap} />
      </PortalPanelTransition>
    );
  };

  const sidebarContent = (
    <div className="flex flex-col h-full bg-[#FCFBF8] border-r border-[#C8C4BA]">
      <div className="h-16 px-5 border-b border-[#C8C4BA] flex items-center gap-2.5 shrink-0">
        <Building2 className="w-5 h-5 text-[#14532D] shrink-0" />
        <div className="min-w-0">
          <p className="font-serif text-sm font-semibold text-[#292A26] truncate">{bootstrap.school.shortName} Portal</p>
          <p className="text-[11px] font-mono text-[#5F6058] truncate">{bootstrap.activeSession?.name || 'Academic Session'}</p>
        </div>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-5 space-y-6" aria-label="Portal workspace navigation">
        {groups.map((groupName) => (
          <div key={groupName} className="space-y-1">
            <p className="px-3 text-[10px] font-medium uppercase tracking-[0.14em] text-[#8E6E46] mb-1.5">{groupName}</p>
            {navItems
              .filter((item) => item.group === groupName)
              .map((item) => {
                const Icon = item.icon;
                const isActive = currentNav?.id === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveNavId(item.id);
                      setMobileNavOpen(false);
                    }}
                    className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                      isActive
                        ? 'bg-[#14532D] text-[#FCFBF8]'
                        : 'text-[#292A26] hover:bg-[#EAE5DA]'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
          </div>
        ))}
      </nav>

      <div className="p-4 border-t border-[#C8C4BA] space-y-3 shrink-0 bg-[#F5F2EB]">
        <div className="px-1">
          <p className="text-xs font-semibold text-[#292A26] truncate">{user.fullName}</p>
          <p className="text-[11px] font-medium text-[#14532D] truncate">{getPrimaryRoleTitle(user)}</p>
          <p className="text-[10px] font-mono text-[#5F6058] truncate">{user.roles.join(' · ')}</p>
        </div>
        <button
          type="button"
          onClick={() => navigatePublic('home')}
          className="w-full flex items-center gap-2 px-3 py-2 border border-[#C8C4BA] bg-[#FCFBF8] text-xs font-medium text-[#292A26] hover:bg-[#EAE5DA] transition-colors whitespace-nowrap"
        >
          <Globe className="w-3.5 h-3.5 shrink-0 text-[#14532D]" /> Public School Website
        </button>
      </div>
    </div>
  );

  return (
    <MotionConfig reducedMotion="user">
      <Toaster />
      <div className="min-h-screen bg-[#F5F2EB] text-[#292A26] flex">
        {/* Fixed 240px Desktop Sidebar */}
        <aside className="hidden lg:block w-60 shrink-0 sticky top-0 h-screen">{sidebarContent}</aside>

        {/* Accessible Sheet Mobile Drawer */}
        <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
          <SheetContent side="left" className="p-0 w-[min(85vw,18rem)] lg:hidden bg-[#FCFBF8] border-r border-[#C8C4BA]">
            {sidebarContent}
          </SheetContent>
        </Sheet>

        {/* Main Workspace Canvas */}
        <div className="flex-1 min-w-0 flex flex-col">
          <header className="sticky top-0 z-30 h-16 bg-[#FCFBF8]/95 backdrop-blur-sm border-b border-[#C8C4BA] px-3 sm:px-8 flex items-center justify-between gap-2 sm:gap-4">
            <div className="flex items-center gap-2 sm:gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileNavOpen(true)}
                className="lg:hidden p-2 border border-[#C8C4BA] text-[#292A26] hover:bg-[#EAE5DA] shrink-0"
                aria-label="Open workspace navigation"
              >
                <Menu className="w-5 h-5" />
              </button>
              <div className="flex items-center gap-2 text-sm min-w-0">
                <span className="text-[#5F6058] hidden sm:inline whitespace-nowrap">{currentNav?.group || 'Portal'}</span>
                <span className="text-[#C8C4BA] hidden sm:inline">/</span>
                <h1 className="font-serif text-lg sm:text-xl text-[#292A26] truncate">{currentNav?.label || 'Workspace'}</h1>
              </div>
            </div>

            <div className="flex items-center gap-2 sm:gap-3 shrink-0">
              <div className="relative">
                <button
                  type="button"
                  onClick={handleMarkNotificationsRead}
                  className="relative p-2 border border-[#C8C4BA] bg-[#F5F2EB] text-[#292A26] hover:bg-[#EAE5DA] transition-colors"
                  aria-label="Notifications"
                >
                  <Bell className="w-4 h-4" />
                  {unreadCount > 0 && (
                    <span className="absolute -top-1.5 -right-1.5 w-4 h-4 bg-[#14532D] text-[#FCFBF8] text-[10px] font-mono flex items-center justify-center">
                      {unreadCount}
                    </span>
                  )}
                </button>

                {notifOpen && (
                  <div className="absolute right-0 mt-2 w-72 sm:w-80 max-w-[calc(100vw-2rem)] bg-[#FCFBF8] border border-[#C8C4BA] shadow-md p-4 space-y-3 z-50">
                    <div className="flex items-center justify-between border-b border-[#C8C4BA] pb-2">
                      <span className="text-xs font-semibold uppercase tracking-wider text-[#292A26]">Notifications</span>
                      <button
                        type="button"
                        onClick={() => setNotifOpen(false)}
                        className="text-xs text-[#5F6058] hover:text-[#292A26]"
                      >
                        Close
                      </button>
                    </div>
                    {notifications.length === 0 ? (
                      <p className="text-xs text-[#5F6058] py-2">No recent notifications.</p>
                    ) : (
                      <div className="divide-y divide-[#C8C4BA]/60 max-h-64 overflow-y-auto">
                        {notifications.map((n) => (
                          <div key={n.id} className="py-2.5 space-y-0.5">
                            <p className="text-xs font-semibold text-[#292A26]">{n.title}</p>
                            <p className="text-xs text-[#5F6058]">{n.message}</p>
                            <p className="text-[10px] font-mono text-[#8E6E46]">{String(n.created_at).slice(0, 16)}</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={handleSignOut}
                className="inline-flex items-center gap-1.5 px-3 py-2 border border-[#C8C4BA] bg-[#F5F2EB] text-xs font-medium text-[#292A26] hover:bg-[#EAE5DA] transition-colors whitespace-nowrap"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Sign Out</span>
              </button>
            </div>
          </header>

          <main className="flex-1 min-w-0 p-4 sm:p-8 max-w-7xl w-full mx-auto">{renderWorkspaceContent()}</main>
        </div>
      </div>
    </MotionConfig>
  );
}
