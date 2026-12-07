import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowDown,
  ArrowRight,
  BookOpen,
  Calendar,
  ChevronDown,
  Download,
  ExternalLink,
  Mail,
  MapPin,
  Menu,
  Phone,
  Shield,
  Users,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { toast } from 'sonner';
import type { PublicBootstrapData } from '../../types/domain.ts';
import { apiFetch, formatNaira } from '../../lib/api.ts';
import { ProgressiveImage } from '../common/ProgressiveImage.tsx';
import {
  EDITORIAL_EASE,
  ImageReveal,
  PageTransition,
  ParallaxBackdrop,
  ScrollReveal,
  StaggerGroup,
  StaggerItem,
} from '../motion/MotionPrimitives.tsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog.tsx';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '../ui/sheet.tsx';

export type PublicPageKey =
  | 'home'
  | 'about'
  | 'academics'
  | 'admissions'
  | 'campus'
  | 'news'
  | 'contact';

const IMG_COURTYARD = '/images/campus/campus-courtyard.jpg';
const IMG_ARCHITECTURE = '/images/campus/campus-architecture.jpg';
const IMG_CLASSROOM_STUDENTS = '/images/campus/classroom-students.jpg';
const IMG_CLASSROOM_DISCUSSION = '/images/campus/classroom-discussion.jpg';
const IMG_CLASSROOM_INTERIOR = '/images/campus/classroom-interior.jpg';
const IMG_LAB = '/images/campus/science-lab.jpg';
const IMG_LIBRARY = '/images/campus/school-library.jpg';
const IMG_ICT = '/images/campus/ict-lab.jpg';
const IMG_ATHLETICS = '/images/campus/athletics-track.jpg';

interface PublicWebsiteProps {
  data: PublicBootstrapData;
  currentPage: PublicPageKey;
  onNavigate: (page: PublicPageKey) => void;
  onEnterPortal: (mode?: 'login' | 'apply') => void;
}

function initialsFromName(fullName: string): string {
  const cleaned = fullName.replace(/^(Dr\.|Mr\.|Mrs\.|Ms\.|Chief|Engr\.)\s+/i, '').trim();
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'LH';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function ArchitecturalCrest({ className = 'w-5 h-5' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 28 28"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <rect x="2" y="2" width="24" height="24" stroke="currentColor" strokeWidth="1.25" />
      <line x1="10.5" y1="2" x2="10.5" y2="26" stroke="currentColor" strokeWidth="1" />
      <line x1="2" y1="15.5" x2="26" y2="15.5" stroke="currentColor" strokeWidth="1" />
      <rect x="14.5" y="6" width="7.5" height="5.5" stroke="currentColor" strokeWidth="1" />
    </svg>
  );
}

export function PublicWebsite({
  data,
  currentPage,
  onNavigate,
  onEnterPortal,
}: PublicWebsiteProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [selectedAlbumId, setSelectedAlbumId] = useState<number | 'ALL'>('ALL');
  const [subjectScopeFilter, setSubjectScopeFilter] = useState<'ALL' | 'JUNIOR' | 'SENIOR'>('ALL');
  const [lightboxPhoto, setLightboxPhoto] = useState<{
    image_url: string;
    caption: string;
    albumTitle?: string;
  } | null>(null);
  const [openFaqIdx, setOpenFaqIdx] = useState<number | null>(0);

  const [contactForm, setContactForm] = useState({
    fullName: '',
    email: '',
    phone: '',
    subject: '',
    message: '',
  });
  const [contactBusy, setContactBusy] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 40);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const {
    school,
    activeSession,
    activePeriod,
    classes = [],
    classPopulations = [],
    subjects = [],
    admissionPeriods = [],
    announcements = [],
    events = [],
    gallery = [],
    publicDocuments = [],
    gradingScale = [],
    assessmentComponents = [],
    leadership = [],
    metrics,
  } = data;

  const navigateAndScroll = (page: PublicPageKey) => {
    onNavigate(page);
    setMobileMenuOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleContactSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (contactBusy) return;
    setContactBusy(true);
    const submission = apiFetch<{ message: string }>('/api/public/contact', {
      method: 'POST',
      body: JSON.stringify(contactForm),
    });

    toast.promise(submission, {
      loading: 'Delivering inquiry to the School Registry...',
      success: (res) => {
        setContactForm({ fullName: '', email: '', phone: '', subject: '', message: '' });
        return res.message || 'Your message has been logged by the School Registry.';
      },
      error: (err) => (err instanceof Error ? err.message : 'Unable to send inquiry right now.'),
    });

    try {
      await submission;
    } catch {
      // toast handles feedback
    } finally {
      setContactBusy(false);
    }
  };

  const navItems: Array<{ key: PublicPageKey; label: string }> = [
    { key: 'home', label: 'Home' },
    { key: 'about', label: 'About' },
    { key: 'academics', label: 'Academics' },
    { key: 'admissions', label: 'Admissions' },
    { key: 'campus', label: 'Campus' },
    { key: 'news', label: 'News' },
    { key: 'contact', label: 'Contact' },
  ];

  const juniorArms = useMemo(
    () => (classPopulations || []).filter((c) => c.section === 'JUNIOR'),
    [classPopulations]
  );
  const seniorArms = useMemo(
    () => (classPopulations || []).filter((c) => c.section === 'SENIOR'),
    [classPopulations]
  );

  const juniorStudentCount = juniorArms.reduce((acc, row) => acc + Number(row.active_population || 0), 0);
  const seniorStudentCount = seniorArms.reduce((acc, row) => acc + Number(row.active_population || 0), 0);

  const filteredSubjects = useMemo(() => {
    if (subjectScopeFilter === 'ALL') return subjects;
    return subjects.filter((s) => s.level_scope === subjectScopeFilter || s.level_scope === 'ALL');
  }, [subjects, subjectScopeFilter]);

  const allPhotos = (gallery || []).flatMap((album) =>
    selectedAlbumId === 'ALL' || selectedAlbumId === album.id
      ? (album.photos || []).map((p) => ({ ...p, albumTitle: album.title }))
      : []
  );

  const faqs = [
    {
      q: 'What entry classes are open for admission?',
      a: `Applications are accepted into Junior Secondary (${classes
        .filter((c) => c.section === 'JUNIOR')
        .map((c) => c.name)
        .join(', ')}) and Senior Secondary (${classes
        .filter((c) => c.section === 'SENIOR')
        .map((c) => c.name)
        .join(', ')}) depending on available places across class arms.`,
    },
    {
      q: 'How are admission and school fees processed?',
      a: 'All application, acceptance, and termly school fees are settled via Remita with an official RRR reference. Fee payment statuses are confirmed before official receipts or admission forms are released.',
    },
    {
      q: 'Does a student need a personal email address to use the portal?',
      a: 'No. Younger students without a personal email address receive an official Admission Number and school-issued Activation PIN managed alongside their parent or guardian account.',
    },
    {
      q: 'How does the school protect student academic and identity records?',
      a: 'Access is strictly governed by student, guardian, and staff registry boundaries in alignment with the Nigeria Data Protection Act 2023. Uploaded admissions documents remain private to authorized reviewers.',
    },
  ];

  const leadAnnouncement = announcements[0];
  const secondaryAnnouncements = announcements.slice(1, 4);

  const overDarkHero = currentPage === 'home' && !scrolled;

  return (
    <div className="min-h-screen bg-[#F5F2EB] text-[#292A26] flex flex-col">
      {/* Architectural Header modeled on ABGRIDS clarity & single-baseline restraint */}
      <header
        className={`fixed top-0 inset-x-0 z-40 transition-colors duration-300 border-b ${
          overDarkHero
            ? 'bg-transparent text-[#FCFBF8] border-white/15'
            : 'bg-[#F5F2EB]/95 backdrop-blur-md text-[#292A26] border-[#C8C4BA]'
        }`}
      >
        <div className="editorial-container h-16 md:h-[72px] flex items-center justify-between gap-4 lg:gap-8">
          <button
            type="button"
            onClick={() => navigateAndScroll('home')}
            className="inline-flex items-center gap-2.5 min-w-0 whitespace-nowrap shrink-0 group text-left py-1 focus-visible:outline-2 focus-visible:outline-current"
          >
            <ArchitecturalCrest
              className={`w-5 h-5 shrink-0 transition-colors duration-200 ${
                overDarkHero ? 'text-[#FCFBF8]' : 'text-[#14532D]'
              }`}
            />
            <span className="font-sans font-semibold text-xs sm:text-sm tracking-[0.12em] uppercase truncate">
              {school.schoolName}
            </span>
          </button>

          <nav className="hidden lg:flex items-center gap-7 xl:gap-8" aria-label="Primary navigation">
            {navItems.map((item) => {
              const isActive = currentPage === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => navigateAndScroll(item.key)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`relative py-1.5 text-sm font-medium whitespace-nowrap shrink-0 transition-colors duration-200 ${
                    isActive
                      ? overDarkHero
                        ? 'text-[#FCFBF8]'
                        : 'text-[#292A26]'
                      : overDarkHero
                      ? 'text-[#FCFBF8]/75 hover:text-[#FCFBF8]'
                      : 'text-[#5F6058] hover:text-[#292A26]'
                  }`}
                >
                  <span>{item.label}</span>
                  {isActive && (
                    <motion.span
                      layoutId="public-nav-underline"
                      transition={{ duration: 0.28, ease: EDITORIAL_EASE }}
                      className={`absolute left-0 right-0 -bottom-0.5 h-px ${
                        overDarkHero ? 'bg-[#FCFBF8]' : 'bg-[#14532D]'
                      }`}
                    />
                  )}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => onEnterPortal('login')}
              className={`px-3.5 sm:px-4 py-2 text-xs sm:text-sm font-medium tracking-[0.03em] transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current ${
                overDarkHero
                  ? 'bg-[#FCFBF8] text-[#242520] hover:bg-[#EAE5DA]'
                  : 'bg-[#14532D] text-[#FCFBF8] hover:bg-[#0F3F22]'
              }`}
            >
              Portal &amp; Apply
            </button>

            <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
              <SheetTrigger asChild>
                <button
                  type="button"
                  className={`lg:hidden p-2 border transition-colors shrink-0 ${
                    overDarkHero
                      ? 'border-white/25 text-[#FCFBF8] hover:bg-white/10'
                      : 'border-[#C8C4BA] text-[#292A26] hover:bg-[#EAE5DA]'
                  }`}
                  aria-label="Open navigation menu"
                >
                  <Menu className="w-5 h-5" />
                </button>
              </SheetTrigger>
              <SheetContent side="right" className="bg-[#F5F2EB] border-l border-[#C8C4BA] flex flex-col">
                <SheetHeader className="border-b border-[#C8C4BA] pb-4 text-left">
                  <SheetTitle className="font-serif text-xl text-[#292A26]">{school.schoolName}</SheetTitle>
                  <SheetDescription className="text-xs text-[#5F6058]">
                    {school.city}, {school.country} · {activeSession?.name || '2026/2027'}
                  </SheetDescription>
                </SheetHeader>
                <nav className="flex-1 py-4 divide-y divide-[#C8C4BA]/60" aria-label="Mobile navigation">
                  {navItems.map((item, idx) => (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => navigateAndScroll(item.key)}
                      className={`w-full text-left py-3.5 px-2 text-sm font-medium transition-colors flex items-center justify-between ${
                        currentPage === item.key
                          ? 'text-[#14532D] font-semibold'
                          : 'text-[#292A26] hover:text-[#14532D]'
                      }`}
                    >
                      <span className="inline-flex items-center gap-3">
                        <span className="font-mono text-[11px] text-[#8E6E46]">
                          {String(idx + 1).padStart(2, '0')}
                        </span>
                        <span>{item.label}</span>
                      </span>
                      <ArrowRight className="w-4 h-4 opacity-70" />
                    </button>
                  ))}
                </nav>
                <div className="pt-4 border-t border-[#C8C4BA] space-y-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      onEnterPortal('apply');
                    }}
                    className="w-full py-2.5 bg-[#14532D] text-[#FCFBF8] text-sm font-medium hover:bg-[#0F3F22] transition-colors"
                  >
                    Begin Admission Application
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      onEnterPortal('login');
                    }}
                    className="w-full py-2.5 border border-[#C8C4BA] bg-[#FCFBF8] text-[#292A26] text-sm font-medium hover:bg-[#EAE5DA] transition-colors"
                  >
                    Sign In to School Portal
                  </button>
                </div>
              </SheetContent>
            </Sheet>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className={`flex-1 min-w-0 ${currentPage === 'home' ? '' : 'pt-16 md:pt-[72px]'}`}>
        {currentPage === 'home' && (
          <div>
            {/* Band 1: Full-Bleed Architectural Hero (Dark Obsidian #242520 framed canvas) */}
            <section className="relative min-h-[85vh] lg:min-h-[92vh] flex items-end bg-[#242520] text-[#FCFBF8] overflow-hidden pt-24 pb-10 sm:pb-14 lg:pb-16">
              <ParallaxBackdrop>
                <ProgressiveImage
                  src={IMG_COURTYARD}
                  alt="Covered academic colonnade and landscaped courtyard at Lagos Heritage College"
                  aspectClass="w-full h-full"
                  sizes="100vw"
                  priority
                />
              </ParallaxBackdrop>
              <div
                aria-hidden="true"
                className="absolute inset-0 bg-gradient-to-t from-[#242520] via-[#242520]/65 to-[#242520]/40"
              />

              <div className="relative z-10 editorial-container w-full">
                <StaggerGroup immediate className="space-y-8 lg:space-y-10">
                  <StaggerItem className="max-w-3xl space-y-5">
                    <p className="editorial-kicker text-[#B4A38C]">
                      {school.city}, {school.country} · Est. 2012 · {school.motto}
                    </p>
                    <h1 className="font-serif fluid-display text-[#FCFBF8]">
                      Disciplined scholarship and character built for secondary years.
                    </h1>
                    <p className="text-base sm:text-lg text-[#EAE5DA]/90 leading-relaxed max-w-2xl">
                      {school.mission}
                    </p>
                  </StaggerItem>

                  <StaggerItem className="flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-4">
                    <button
                      type="button"
                      onClick={() => onEnterPortal('apply')}
                      className="group px-6 py-3.5 bg-[#FCFBF8] text-[#242520] text-xs sm:text-sm font-medium tracking-[0.06em] uppercase hover:bg-[#EAE5DA] transition-colors inline-flex items-center justify-center gap-2.5 whitespace-nowrap"
                    >
                      <span>Begin Admission Application</span>
                      <ArrowRight className="w-4 h-4 shrink-0 transition-transform duration-200 group-hover:translate-x-0.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => navigateAndScroll('academics')}
                      className="px-6 py-3.5 border border-white/30 bg-white/5 text-[#FCFBF8] text-xs sm:text-sm font-medium tracking-[0.06em] uppercase hover:bg-white/10 transition-colors inline-flex items-center justify-center whitespace-nowrap"
                    >
                      Explore Curriculum
                    </button>
                  </StaggerItem>

                  <StaggerItem className="pt-6 border-t border-white/15 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-[#C8C4BA]">
                    <span className="font-mono">
                      01 · Main Quadrangle &amp; Covered Colonnade — Junior and Senior Secondary Wings
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const target = document.getElementById('home-ethos-band');
                        target?.scrollIntoView({ behavior: 'smooth' });
                      }}
                      className="inline-flex items-center gap-2 text-[#FCFBF8]/80 hover:text-[#FCFBF8] transition-colors self-start sm:self-auto"
                    >
                      <span>Scroll to explore school &amp; programmes</span>
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                  </StaggerItem>
                </StaggerGroup>
              </div>
            </section>

            {/* Operational Hairline Ledger Strip */}
            <section className="bg-[#F5F2EB] border-b border-[#C8C4BA]">
              <div className="editorial-container py-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6 text-sm">
                <div className="min-w-0">
                  <span className="editorial-kicker block text-[#5F6058]">
                    Active {school.academicPeriodLabel}
                  </span>
                  <span className="font-medium text-[#292A26] mt-1 block">
                    {activeSession?.name || '2026/2027'} · {activePeriod?.name || 'First Term'}
                  </span>
                </div>
                <div className="min-w-0">
                  <span className="editorial-kicker block text-[#5F6058]">Admissions Cycle</span>
                  <span className="font-medium text-[#292A26] mt-1 block">
                    {admissionPeriods[0]?.title || '2026/2027 Intake Open'}
                  </span>
                </div>
                <div className="min-w-0">
                  <span className="editorial-kicker block text-[#5F6058]">Enrolment Scope</span>
                  <span className="font-mono tabular-nums font-medium text-[#292A26] mt-1 block">
                    {metrics
                      ? `${metrics.active_students} Students · ${metrics.total_arms} Arms (${metrics.active_staff} Staff)`
                      : `${classes.length} Class Levels (JSS 1 – SS 3)`}
                  </span>
                </div>
                <div className="min-w-0 lg:text-right flex flex-col lg:items-end justify-center">
                  <span className="editorial-kicker block text-[#5F6058] lg:hidden">Campus Visits</span>
                  <button
                    type="button"
                    onClick={() => navigateAndScroll('contact')}
                    className="group text-[#14532D] font-medium hover:underline underline-offset-4 inline-flex items-center gap-1.5 mt-1 self-start lg:self-end"
                  >
                    <span>Schedule a Campus Visit</span>
                    <ArrowRight className="w-3.5 h-3.5 transition-transform duration-200 group-hover:translate-x-0.5" />
                  </button>
                </div>
              </div>
            </section>

            {/* Band 2: Asymmetric Institutional Ethos & Secondary Wings (ABGRIDS Section 2 cadence) */}
            <section id="home-ethos-band" className="bg-[#F5F2EB] py-16 sm:py-24">
              <div className="editorial-container grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-16 items-start">
                <ScrollReveal className="lg:col-span-7 min-w-0 space-y-8">
                  <div className="space-y-4">
                    <p className="editorial-kicker text-[#8E6E46]">01 · Institutional Ethos · Lagos</p>
                    <h2 className="font-serif fluid-heading text-[#292A26]">
                      Structured mentorship anchored in verified assessment and accountable families.
                    </h2>
                    <p className="text-base text-[#5F6058] leading-relaxed max-w-prose">
                      {school.philosophy} {school.history}
                    </p>
                  </div>

                  {/* Numbered Hairline Pillars matching ABGRIDS 01/02/03 editorial cadence */}
                  <div className="divide-y divide-[#C8C4BA] border-y border-[#C8C4BA]">
                    <div className="py-5 grid grid-cols-1 sm:grid-cols-12 gap-2 sm:gap-6 items-baseline">
                      <span className="sm:col-span-2 font-mono text-xs text-[#8E6E46]">01</span>
                      <h3 className="sm:col-span-4 font-serif text-lg text-[#292A26]">
                        Junior Secondary ({juniorArms.length || 6} Arms)
                      </h3>
                      <p className="sm:col-span-6 text-sm text-[#5F6058] leading-relaxed">
                        Foundational numeracy, integrated sciences, literacy, computing, and BECE preparation ({juniorStudentCount} enrolled across JSS 1–3).
                      </p>
                    </div>
                    <div className="py-5 grid grid-cols-1 sm:grid-cols-12 gap-2 sm:gap-6 items-baseline">
                      <span className="sm:col-span-2 font-mono text-xs text-[#8E6E46]">02</span>
                      <h3 className="sm:col-span-4 font-serif text-lg text-[#292A26]">
                        Senior Secondary ({seniorArms.length || 6} Arms)
                      </h3>
                      <p className="sm:col-span-6 text-sm text-[#5F6058] leading-relaxed">
                        Specialised Sciences, Humanities, and Commercial pathways preparing SS 1–3 learners for WAEC and NECO ({seniorStudentCount} enrolled).
                      </p>
                    </div>
                    <div className="py-5 grid grid-cols-1 sm:grid-cols-12 gap-2 sm:gap-6 items-baseline">
                      <span className="sm:col-span-2 font-mono text-xs text-[#8E6E46]">03</span>
                      <h3 className="sm:col-span-4 font-serif text-lg text-[#292A26]">
                        Guardian Partnership
                      </h3>
                      <p className="sm:col-span-6 text-sm text-[#5F6058] leading-relaxed">
                        Direct class-teacher correspondence, verified termly report cards, attendance tracking, and clear fee ledgers.
                      </p>
                    </div>
                  </div>

                  <div>
                    <button
                      type="button"
                      onClick={() => navigateAndScroll('about')}
                      className="group inline-flex items-center gap-2 text-sm font-medium text-[#14532D] hover:underline underline-offset-4"
                    >
                      <span>Read Governance, Safeguarding &amp; School Profile</span>
                      <ArrowRight className="w-4 h-4 transition-transform duration-200 group-hover:translate-x-0.5" />
                    </button>
                  </div>
                </ScrollReveal>

                <div className="lg:col-span-5 min-w-0 space-y-4">
                  <ImageReveal className="border border-[#C8C4BA] bg-[#EAE5DA]">
                    <ProgressiveImage
                      src={IMG_ARCHITECTURE}
                      alt="Secondary academic wing overlooking the landscaped lawn"
                      aspectClass="aspect-[4/5]"
                      sizes="(max-width: 1024px) 100vw, 40vw"
                    />
                  </ImageReveal>
                  <div className="flex items-baseline justify-between gap-4 border-b border-[#C8C4BA] pb-3 text-xs text-[#5F6058]">
                    <span className="font-mono">Fig. 02 — Secondary Academic Courtyard Wing</span>
                    <span className="uppercase tracking-[0.12em] text-[#8E6E46] shrink-0">Campus Study</span>
                  </div>
                </div>
              </div>
            </section>

            {/* Band 3: Deep Obsidian Manifesto & Institutional Scope (ABGRIDS Section 3 dark band) */}
            <section className="bg-[#242520] text-[#F5F2EB] py-20 sm:py-24">
              <ScrollReveal className="editorial-container space-y-12">
                <div className="max-w-4xl space-y-6">
                  <p className="editorial-kicker text-[#B4A38C]">
                    Educational Philosophy &amp; Accountability
                  </p>
                  <blockquote className="font-serif text-2xl sm:text-4xl lg:text-[2.75rem] leading-[1.14] text-[#FCFBF8]">
                    “Education is not merely recorded in examination scores. It is formed daily in quiet discipline, intellectual curiosity, and moral integrity.”
                  </blockquote>
                  <p className="text-sm sm:text-base text-[#C8C4BA] leading-relaxed max-w-2xl">
                    Every learner transitions through small form arms guided by subject specialists, continuous laboratory inquiry, and transparent communication between teachers and families.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-8 border-t border-white/15 pt-8 text-sm">
                  <div className="space-y-1.5">
                    <span className="editorial-kicker text-[#B4A38C] block">Campus Location</span>
                    <span className="text-[#FCFBF8] block">{school.address}</span>
                  </div>
                  <div className="space-y-1.5">
                    <span className="editorial-kicker text-[#B4A38C] block">School Calendar</span>
                    <span className="text-[#FCFBF8] block">
                      Three-{school.academicPeriodLabel} Year (JSS 1 – SS 3)
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    <span className="editorial-kicker text-[#B4A38C] block">Uniform Identity</span>
                    <span className="text-[#FCFBF8] block">{school.uniformColours}</span>
                  </div>
                  <div className="space-y-1.5">
                    <span className="editorial-kicker text-[#B4A38C] block">Campus Hours</span>
                    <span className="text-[#FCFBF8] block">{school.officeHours}</span>
                  </div>
                </div>
              </ScrollReveal>
            </section>

            {/* Band 4: Learning Environments Showcase (Asymmetric Feature + 3-Bay Plate Grid) */}
            <section className="bg-[#F5F2EB] py-16 sm:py-24 border-b border-[#C8C4BA]">
              <div className="editorial-container space-y-14">
                <ScrollReveal className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#C8C4BA] pb-6">
                  <div className="space-y-2">
                    <p className="editorial-kicker text-[#8E6E46]">02 · Learning Environments</p>
                    <h2 className="font-serif fluid-heading text-[#292A26]">
                      Spaces built for laboratory inquiry, quiet reading &amp; craft.
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => navigateAndScroll('campus')}
                    className="group text-sm font-medium text-[#14532D] hover:underline underline-offset-4 inline-flex items-center gap-2 shrink-0 self-start sm:self-end"
                  >
                    <span>Explore Campus &amp; Photography Archive</span>
                    <ArrowRight className="w-4 h-4 transition-transform duration-200 group-hover:translate-x-0.5" />
                  </button>
                </ScrollReveal>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center">
                  <figure className="lg:col-span-7 min-w-0 space-y-3">
                    <ImageReveal className="border border-[#C8C4BA] bg-[#EAE5DA]">
                      <ProgressiveImage
                        src={IMG_CLASSROOM_STUDENTS}
                        alt="Secondary students reviewing coursework with a subject teacher"
                        aspectClass="aspect-[16/10]"
                        sizes="(max-width: 1024px) 100vw, 58vw"
                      />
                    </ImageReveal>
                    <figcaption className="text-xs font-mono text-[#5F6058]">
                      Fig. 03 — Guided seminar instruction and small-arm peer collaboration.
                    </figcaption>
                  </figure>
                  <ScrollReveal className="lg:col-span-5 min-w-0 space-y-5">
                    <span className="editorial-kicker text-[#5F6058] block">
                      Formative Instruction · Balanced Ratios
                    </span>
                    <h3 className="font-serif text-2xl sm:text-3xl text-[#292A26] leading-snug">
                      Attentive class mentoring from JSS 1 transition to SS 3 graduation.
                    </h3>
                    <p className="text-sm sm:text-base text-[#5F6058] leading-relaxed max-w-prose">
                      Every class arm pairs a dedicated Class Teacher with specialist subject faculty. Weekly continuous assessments, practical notebooks, and supervised afternoon study ensure no learner drifts unnoticed.
                    </p>
                    <div className="pt-4 border-t border-[#C8C4BA] flex flex-wrap gap-x-8 gap-y-2 text-xs">
                      <div>
                        <span className="text-[#5F6058] block">Class Structure</span>
                        <span className="font-mono font-medium text-[#292A26] mt-0.5 block">
                          Arms A &amp; B per Level
                        </span>
                      </div>
                      <div>
                        <span className="text-[#5F6058] block">External Readiness</span>
                        <span className="font-mono font-medium text-[#292A26] mt-0.5 block">
                          BECE · WAEC · NECO
                        </span>
                      </div>
                    </div>
                  </ScrollReveal>
                </div>

                {/* 3-Bay Architectural Facility Plates */}
                <StaggerGroup className="grid grid-cols-1 md:grid-cols-3 gap-8 pt-4">
                  <StaggerItem className="space-y-3.5 min-w-0 border-t border-[#C8C4BA] pt-5">
                    <div className="overflow-hidden border border-[#C8C4BA] bg-[#EAE5DA]">
                      <ProgressiveImage
                        src={IMG_LAB}
                        alt="Analytical glassware and microscopy benches inside a secondary science laboratory"
                        aspectClass="aspect-[4/3]"
                        sizes="(max-width: 768px) 100vw, 33vw"
                        className="hover:scale-[1.02] transition-transform duration-500"
                      />
                    </div>
                    <div className="flex items-center justify-between text-xs text-[#5F6058]">
                      <span className="font-mono text-[#8E6E46]">01 · NATURAL SCIENCES</span>
                      <span>Weekly Practicals</span>
                    </div>
                    <h3 className="font-serif text-xl text-[#292A26]">
                      Physics, Chemistry &amp; Biology Laboratories
                    </h3>
                    <p className="text-sm text-[#5F6058] leading-relaxed">
                      Dedicated wet and dry preparation benches equipped for experimental practicals and external examination readiness.
                    </p>
                  </StaggerItem>

                  <StaggerItem className="space-y-3.5 min-w-0 border-t border-[#C8C4BA] pt-5">
                    <div className="overflow-hidden border border-[#C8C4BA] bg-[#EAE5DA]">
                      <ProgressiveImage
                        src={IMG_LIBRARY}
                        alt="Sunlit school library reading tables and reference shelving"
                        aspectClass="aspect-[4/3]"
                        sizes="(max-width: 768px) 100vw, 33vw"
                        className="hover:scale-[1.02] transition-transform duration-500"
                      />
                    </div>
                    <div className="flex items-center justify-between text-xs text-[#5F6058]">
                      <span className="font-mono text-[#8E6E46]">02 · HUMANITIES</span>
                      <span>Reading Hall</span>
                    </div>
                    <h3 className="font-serif text-xl text-[#292A26]">
                      College Reference Library &amp; Quiet Study
                    </h3>
                    <p className="text-sm text-[#5F6058] leading-relaxed">
                      Timed quiet reading sessions, literature sets, and archival journals supporting disciplined independent study.
                    </p>
                  </StaggerItem>

                  <StaggerItem className="space-y-3.5 min-w-0 border-t border-[#C8C4BA] pt-5">
                    <div className="overflow-hidden border border-[#C8C4BA] bg-[#EAE5DA]">
                      <ProgressiveImage
                        src={IMG_ICT}
                        alt="Structured computer workstations in a secondary ICT computing studio"
                        aspectClass="aspect-[4/3]"
                        sizes="(max-width: 768px) 100vw, 33vw"
                        className="hover:scale-[1.02] transition-transform duration-500"
                      />
                    </div>
                    <div className="flex items-center justify-between text-xs text-[#5F6058]">
                      <span className="font-mono text-[#8E6E46]">03 · COMPUTING</span>
                      <span>Applied Technology</span>
                    </div>
                    <h3 className="font-serif text-xl text-[#292A26]">
                      ICT &amp; Structured Computing Studio
                    </h3>
                    <p className="text-sm text-[#5F6058] leading-relaxed">
                      Supervised workstations supporting algorithmic thinking, spreadsheets, and digital research fluency.
                    </p>
                  </StaggerItem>
                </StaggerGroup>
              </div>
            </section>

            {/* Band 5: School Leadership & Governance Roster (Warm Sand #EAE5DA) */}
            {leadership && leadership.length > 0 && (
              <section className="bg-[#EAE5DA] py-16 sm:py-24 border-b border-[#C8C4BA]">
                <div className="editorial-container space-y-10">
                  <ScrollReveal className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-[#C8C4BA] pb-6">
                    <div className="space-y-2">
                      <p className="editorial-kicker text-[#8E6E46]">
                        03 · School Leadership &amp; Administration
                      </p>
                      <h2 className="font-serif fluid-heading text-[#292A26]">
                        Academic stewardship and registry oversight.
                      </h2>
                    </div>
                    <button
                      type="button"
                      onClick={() => navigateAndScroll('about')}
                      className="group text-sm font-medium text-[#14532D] hover:underline underline-offset-4 inline-flex items-center gap-2 shrink-0 self-start md:self-end"
                    >
                      <span>View Complete Leadership Roster</span>
                      <ArrowRight className="w-4 h-4 transition-transform duration-200 group-hover:translate-x-0.5" />
                    </button>
                  </ScrollReveal>

                  <StaggerGroup className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-8">
                    {leadership.slice(0, 4).map((leader) => (
                      <StaggerItem
                        key={leader.id}
                        className="border-t border-[#292A26]/20 pt-5 flex flex-col justify-between gap-5 min-w-0"
                      >
                        <div className="space-y-3.5">
                          <div className="flex items-center justify-between gap-3">
                            <div
                              aria-hidden="true"
                              className="w-10 h-10 bg-[#14532D] text-[#FCFBF8] font-serif text-base flex items-center justify-center shrink-0"
                            >
                              {initialsFromName(leader.full_name)}
                            </div>
                            <span className="font-mono text-[11px] text-[#5F6058]">
                              {leader.staff_code}
                            </span>
                          </div>
                          <div>
                            <h3 className="font-serif text-xl text-[#292A26] leading-snug">
                              {leader.full_name}
                            </h3>
                            <p className="text-xs font-medium text-[#14532D] mt-1">
                              {leader.designation}
                            </p>
                            <p className="text-xs text-[#5F6058] mt-0.5">{leader.department}</p>
                          </div>
                          {leader.bio && (
                            <p className="text-xs text-[#5F6058] leading-relaxed">{leader.bio}</p>
                          )}
                        </div>
                        <div className="pt-3 border-t border-[#C8C4BA] text-[11px] text-[#5F6058]">
                          <span className="block truncate">{leader.qualification || 'College Governance'}</span>
                        </div>
                      </StaggerItem>
                    ))}
                  </StaggerGroup>
                </div>
              </section>
            )}

            {/* Band 6: Broadsheet Notices, Termly Calendar & Family Portal (#FCFBF8 Bright Ivory) */}
            <section className="bg-[#FCFBF8] py-16 sm:py-24 border-b border-[#C8C4BA]">
              <div className="editorial-container grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-16">
                <ScrollReveal className="lg:col-span-7 min-w-0 space-y-6">
                  <div className="flex items-baseline justify-between border-b border-[#C8C4BA] pb-4 gap-4">
                    <div className="space-y-1">
                      <p className="editorial-kicker text-[#8E6E46]">04 · Broadsheet</p>
                      <h2 className="font-serif text-2xl sm:text-3xl text-[#292A26]">
                        News &amp; Public Notices
                      </h2>
                    </div>
                    <button
                      type="button"
                      onClick={() => navigateAndScroll('news')}
                      className="text-xs font-medium text-[#14532D] hover:underline underline-offset-4 shrink-0"
                    >
                      All Announcements
                    </button>
                  </div>

                  {leadAnnouncement && (
                    <article className="bg-[#F5F2EB] border border-[#C8C4BA] p-6 sm:p-8 space-y-3">
                      <div className="text-xs text-[#5F6058] flex flex-wrap items-center gap-2">
                        <span className="uppercase tracking-[0.1em] text-[#8E6E46] font-medium">
                          {leadAnnouncement.category}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {leadAnnouncement.published_at.slice(0, 10)}
                        </span>
                      </div>
                      <h3 className="font-serif text-2xl text-[#292A26] leading-snug">
                        {leadAnnouncement.title}
                      </h3>
                      <p className="text-sm text-[#5F6058] leading-relaxed max-w-prose">
                        {leadAnnouncement.body}
                      </p>
                    </article>
                  )}

                  <div className="divide-y divide-[#C8C4BA]">
                    {secondaryAnnouncements.map((item) => (
                      <article key={item.id} className="py-5 space-y-1.5">
                        <div className="text-xs text-[#5F6058] flex items-center gap-2">
                          <span className="uppercase tracking-[0.1em] text-[#8E6E46] font-medium">
                            {item.category}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">{item.published_at.slice(0, 10)}</span>
                        </div>
                        <h3 className="font-serif text-xl text-[#292A26]">{item.title}</h3>
                        <p className="text-sm text-[#5F6058] leading-relaxed max-w-prose">{item.summary}</p>
                      </article>
                    ))}
                  </div>
                </ScrollReveal>

                <ScrollReveal delay={0.08} className="lg:col-span-5 min-w-0 space-y-8">
                  <div className="space-y-4">
                    <div className="flex items-baseline justify-between border-b border-[#C8C4BA] pb-4 gap-4">
                      <div className="space-y-1">
                        <p className="editorial-kicker text-[#8E6E46]">Schedule</p>
                        <h2 className="font-serif text-2xl sm:text-3xl text-[#292A26]">
                          Termly Calendar
                        </h2>
                      </div>
                      <span className="text-xs font-mono text-[#5F6058]">{activeSession?.name}</span>
                    </div>
                    <div className="divide-y divide-[#C8C4BA]">
                      {events.slice(0, 4).map((evt) => (
                        <div key={evt.id} className="py-4 first:pt-2 flex items-start gap-4">
                          <div className="font-mono text-xs text-[#8E6E46] font-medium tabular-nums shrink-0 pt-0.5 w-24">
                            {evt.event_date}
                          </div>
                          <div className="min-w-0">
                            <p className="font-medium text-[#292A26] text-sm">{evt.title}</p>
                            <p className="text-xs text-[#5F6058] mt-0.5">
                              {evt.location} · {evt.category}
                            </p>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Admissions & Family Portal Folio */}
                  <div className="border border-[#C8C4BA] bg-[#EAE5DA] p-6 sm:p-7 space-y-4">
                    <p className="editorial-kicker text-[#14532D]">Admissions &amp; Digital Registry</p>
                    <h3 className="font-serif text-2xl text-[#292A26] leading-snug">
                      Apply online or inspect termly student ledgers
                    </h3>
                    <p className="text-sm text-[#5F6058] leading-relaxed">
                      Prospective families submit candidate dossiers and complete Remita RRR fee settlement online. Enrolled families review report cards, attendance, and fee receipts.
                    </p>
                    <div className="pt-2 flex flex-col sm:flex-row flex-wrap gap-3">
                      <button
                        type="button"
                        onClick={() => onEnterPortal('apply')}
                        className="px-5 py-2.5 bg-[#14532D] text-[#FCFBF8] text-xs font-medium tracking-[0.06em] uppercase hover:bg-[#0F3F22] transition-colors"
                      >
                        Start Application
                      </button>
                      <button
                        type="button"
                        onClick={() => onEnterPortal('login')}
                        className="px-5 py-2.5 border border-[#C8C4BA] bg-[#FCFBF8] text-[#292A26] text-xs font-medium tracking-[0.06em] uppercase hover:bg-[#F5F2EB] transition-colors"
                      >
                        Sign In to Portal
                      </button>
                    </div>
                  </div>
                </ScrollReveal>
              </div>
            </section>

            {/* Band 7: Closing Architectural Admissions Callout (ABGRIDS closing section before dark footer) */}
            <section className="bg-[#FCFBF8] py-16 sm:py-24">
              <ScrollReveal className="editorial-container flex flex-col lg:flex-row lg:items-end justify-between gap-8">
                <div className="max-w-2xl space-y-3">
                  <p className="editorial-kicker text-[#8E6E46]">Admissions · Lagos, Nigeria</p>
                  <h2 className="font-serif fluid-heading text-[#292A26]">
                    Considering {school.schoolName} for the {activeSession?.name || '2026/2027'} academic session?
                  </h2>
                </div>
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 shrink-0">
                  <button
                    type="button"
                    onClick={() => onEnterPortal('apply')}
                    className="px-6 py-3.5 bg-[#242520] text-[#FCFBF8] text-xs font-medium tracking-[0.08em] uppercase hover:bg-[#14532D] transition-colors whitespace-nowrap"
                  >
                    Begin Online Application
                  </button>
                  <button
                    type="button"
                    onClick={() => navigateAndScroll('contact')}
                    className="px-6 py-3.5 border border-[#C8C4BA] bg-transparent text-[#292A26] text-xs font-medium tracking-[0.08em] uppercase hover:bg-[#EAE5DA] transition-colors whitespace-nowrap"
                  >
                    Book a Campus Visit
                  </button>
                </div>
              </ScrollReveal>
            </section>
          </div>
        )}

        {currentPage === 'about' && (
          <PageTransition pageKey="about">
            <section className="bg-[#F5F2EB] border-b border-[#C8C4BA] py-14 sm:py-20">
              <div className="editorial-container grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
                <div className="lg:col-span-6 min-w-0 space-y-5">
                  <p className="editorial-kicker text-[#8E6E46]">
                    Institutional Identity &amp; Governance
                  </p>
                  <h1 className="font-serif fluid-display text-[#292A26]">{school.schoolName}</h1>
                  <p className="text-xl font-serif italic text-[#5F6058]">“{school.motto}”</p>
                  <p className="text-base text-[#5F6058] leading-relaxed max-w-prose">
                    {school.history}
                  </p>
                </div>
                <figure className="lg:col-span-6 min-w-0 space-y-2.5">
                  <ImageReveal immediate className="border border-[#C8C4BA] bg-[#EAE5DA]">
                    <ProgressiveImage
                      src={IMG_ARCHITECTURE}
                      alt="Multi-storey secondary school academic building facade and lawn"
                      aspectClass="aspect-[16/10]"
                      sizes="(max-width: 1024px) 100vw, 50vw"
                      priority
                    />
                  </ImageReveal>
                  <figcaption className="text-xs font-mono text-[#5F6058]">
                    Fig. 01 — Architectural exterior of the multi-wing secondary school courtyard.
                  </figcaption>
                </figure>
              </div>
            </section>

            <section className="bg-[#FCFBF8] border-b border-[#C8C4BA] py-14 sm:py-20">
              <div className="editorial-container space-y-12">
                <StaggerGroup className="grid grid-cols-1 md:grid-cols-2 gap-8 lg:gap-12">
                  <StaggerItem className="border-t-2 border-[#292A26] pt-6 space-y-3">
                    <p className="editorial-kicker text-[#8E6E46]">01 · Purpose</p>
                    <h2 className="font-serif text-2xl sm:text-3xl text-[#292A26]">Our Mission</h2>
                    <p className="text-sm sm:text-base text-[#5F6058] leading-relaxed max-w-prose">
                      {school.mission}
                    </p>
                  </StaggerItem>
                  <StaggerItem className="border-t-2 border-[#14532D] pt-6 space-y-3">
                    <p className="editorial-kicker text-[#8E6E46]">02 · Horizon</p>
                    <h2 className="font-serif text-2xl sm:text-3xl text-[#292A26]">Our Vision</h2>
                    <p className="text-sm sm:text-base text-[#5F6058] leading-relaxed max-w-prose">
                      {school.vision}
                    </p>
                  </StaggerItem>
                </StaggerGroup>

                <ScrollReveal className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start pt-8 border-t border-[#C8C4BA]">
                  <div className="lg:col-span-5 min-w-0 space-y-3">
                    <p className="editorial-kicker text-[#8E6E46]">03 · Ethos</p>
                    <h2 className="font-serif text-2xl sm:text-3xl text-[#292A26]">
                      Educational Philosophy
                    </h2>
                    <p className="text-base text-[#5F6058] leading-relaxed max-w-prose">
                      {school.philosophy}
                    </p>
                  </div>
                  <div className="lg:col-span-7 min-w-0 border border-[#C8C4BA] bg-[#EAE5DA] p-6 sm:p-8 space-y-4">
                    <h3 className="font-serif text-xl sm:text-2xl text-[#292A26] flex items-center gap-2.5">
                      <Shield className="w-5 h-5 text-[#14532D] shrink-0" />
                      Safeguarding &amp; Nigeria Data Protection Act (NDPA 2023)
                    </h3>
                    <p className="text-sm text-[#5F6058] leading-relaxed">
                      All student academic records, attendance logs, and guardian relationships are verified by the School Registry before portal access is unlocked. Minors without personal email addresses sign in via assigned Admission Numbers and school-issued PINs under guardian supervision.
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-3 border-t border-[#C8C4BA] text-sm">
                      <div>
                        <span className="editorial-kicker text-[#5F6058] block">Uniform Palette</span>
                        <span className="font-medium text-[#292A26] mt-0.5 block">
                          {school.uniformColours}
                        </span>
                      </div>
                      <div>
                        <span className="editorial-kicker text-[#5F6058] block">Academic Structure</span>
                        <span className="font-medium text-[#292A26] mt-0.5 block">
                          Three-{school.academicPeriodLabel} Calendar (JSS 1 – SS 3)
                        </span>
                      </div>
                    </div>
                  </div>
                </ScrollReveal>
              </div>
            </section>

            {leadership && leadership.length > 0 && (
              <section className="bg-[#EAE5DA] py-14 sm:py-20">
                <div className="editorial-container space-y-8">
                  <ScrollReveal className="border-b border-[#C8C4BA] pb-5 space-y-1.5">
                    <p className="editorial-kicker text-[#8E6E46]">
                      Principal Officers &amp; Registry Directory
                    </p>
                    <h2 className="font-serif fluid-heading text-[#292A26]">
                      School Leadership Roster
                    </h2>
                  </ScrollReveal>
                  <StaggerGroup className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
                    {leadership.map((leader) => (
                      <StaggerItem
                        key={leader.id}
                        className="border-t border-[#292A26]/20 bg-[#FCFBF8] border border-[#C8C4BA] p-6 space-y-4 min-w-0 flex flex-col justify-between"
                      >
                        <div className="space-y-3">
                          <div className="flex items-start gap-3.5">
                            <div className="w-11 h-11 bg-[#14532D] text-[#FCFBF8] font-serif text-base flex items-center justify-center shrink-0">
                              {initialsFromName(leader.full_name)}
                            </div>
                            <div className="min-w-0">
                              <h3 className="font-serif text-xl text-[#292A26]">
                                {leader.full_name}
                              </h3>
                              <p className="text-xs font-medium text-[#14532D] mt-0.5">
                                {leader.designation}
                              </p>
                              <p className="text-xs text-[#5F6058]">{leader.department}</p>
                            </div>
                          </div>
                          {leader.bio && (
                            <p className="text-xs text-[#5F6058] leading-relaxed">{leader.bio}</p>
                          )}
                        </div>
                        <div className="pt-3 border-t border-[#C8C4BA] flex items-center justify-between gap-2 text-[11px] text-[#5F6058]">
                          <span className="truncate">{leader.qualification || 'College Governance'}</span>
                          <span className="font-mono shrink-0">{leader.staff_code}</span>
                        </div>
                      </StaggerItem>
                    ))}
                  </StaggerGroup>
                </div>
              </section>
            )}
          </PageTransition>
        )}

        {currentPage === 'academics' && (
          <PageTransition pageKey="academics">
            <section className="bg-[#F5F2EB] border-b border-[#C8C4BA] py-14 sm:py-20">
              <div className="editorial-container grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
                <div className="lg:col-span-6 min-w-0 space-y-4">
                  <p className="editorial-kicker text-[#8E6E46]">
                    Curriculum &amp; Assessment Governance
                  </p>
                  <h1 className="font-serif fluid-display text-[#292A26]">Academic Programmes</h1>
                  <p className="text-base text-[#5F6058] leading-relaxed max-w-prose">
                    Curriculum pathways, continuous assessment components, and A1–F9 grading thresholds are coordinated centrally by Academic Administration to meet Nigerian BECE and WAEC/NECO secondary standards.
                  </p>
                </div>
                <figure className="lg:col-span-6 min-w-0 space-y-2.5">
                  <ImageReveal immediate className="border border-[#C8C4BA] bg-[#EAE5DA]">
                    <ProgressiveImage
                      src={IMG_CLASSROOM_DISCUSSION}
                      alt="Classroom seminar with students engaging in guided discussion"
                      aspectClass="aspect-[16/10]"
                      sizes="(max-width: 1024px) 100vw, 50vw"
                      priority
                    />
                  </ImageReveal>
                  <figcaption className="text-xs font-mono text-[#5F6058]">
                    Fig. 01 — Interactive seminar discussion supporting analytical literacy.
                  </figcaption>
                </figure>
              </div>
            </section>

            <section className="bg-[#FCFBF8] py-14 sm:py-20">
              <div className="editorial-container space-y-16">
                {classPopulations && classPopulations.length > 0 && (
                  <ScrollReveal className="space-y-5">
                    <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 border-b border-[#C8C4BA] pb-4">
                      <div>
                        <p className="editorial-kicker text-[#8E6E46]">
                          Current Session Class Registry
                        </p>
                        <h2 className="font-serif text-2xl sm:text-3xl text-[#292A26] flex items-center gap-2.5 mt-1">
                          <Users className="w-5 h-5 text-[#14532D]" />
                          Secondary Class Arms &amp; Active Enrolment
                        </h2>
                      </div>
                      <p className="text-xs font-mono text-[#5F6058]">
                        {activeSession?.name || '2026/2027'} Session
                      </p>
                    </div>
                    <div className="border border-[#C8C4BA] bg-[#FCFBF8] overflow-hidden">
                      <div className="overflow-x-auto">
                        <table className="w-full text-sm text-left">
                          <thead className="bg-[#EAE5DA] border-b border-[#C8C4BA] text-xs text-[#292A26] uppercase tracking-wider">
                            <tr>
                              <th className="py-3.5 px-4 font-medium">Class Arm</th>
                              <th className="py-3.5 px-4 font-medium">Wing</th>
                              <th className="py-3.5 px-4 font-medium">Form Teacher</th>
                              <th className="py-3.5 px-4 font-medium text-right">Enrolled / Cap</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#C8C4BA] tabular-nums">
                            {classPopulations.map((arm) => (
                              <tr key={arm.class_arm_id} className="hover:bg-[#F5F2EB] transition-colors">
                                <td className="py-3 px-4 font-medium text-[#292A26] whitespace-nowrap">
                                  {arm.class_name} {arm.arm_name}
                                </td>
                                <td className="py-3 px-4 text-xs text-[#5F6058]">
                                  {arm.section === 'JUNIOR' ? 'Junior Secondary' : 'Senior Secondary'}
                                </td>
                                <td className="py-3 px-4 text-[#292A26]">
                                  {arm.class_teacher_name || 'Assigned via Registry'}
                                </td>
                                <td className="py-3 px-4 text-right font-mono text-[#14532D] font-medium">
                                  {arm.active_population} / {arm.capacity}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </ScrollReveal>
                )}

                <ScrollReveal className="grid grid-cols-1 lg:grid-cols-2 gap-10 items-start">
                  <div className="border border-[#C8C4BA] bg-[#FCFBF8] p-6 sm:p-7 space-y-5 min-w-0">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#C8C4BA] pb-4">
                      <h2 className="font-serif text-2xl text-[#292A26]">Subject Offerings</h2>
                      <div className="flex items-center gap-4 text-xs">
                        {(['ALL', 'JUNIOR', 'SENIOR'] as const).map((scope) => {
                          const active = subjectScopeFilter === scope;
                          return (
                            <button
                              key={scope}
                              type="button"
                              onClick={() => setSubjectScopeFilter(scope)}
                              className={`relative pb-1 font-medium transition-colors ${
                                active ? 'text-[#14532D]' : 'text-[#5F6058] hover:text-[#292A26]'
                              }`}
                            >
                              <span>{scope === 'ALL' ? 'All Levels' : scope === 'JUNIOR' ? 'JSS' : 'SSS'}</span>
                              {active && (
                                <motion.span
                                  layoutId="subject-filter-underline"
                                  className="absolute left-0 right-0 bottom-0 h-px bg-[#14532D]"
                                />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <div className="divide-y divide-[#C8C4BA]">
                      {filteredSubjects.map((sub) => (
                        <div key={sub.id} className="py-3 flex items-center justify-between gap-4 text-sm">
                          <div className="min-w-0">
                            <span className="font-medium text-[#292A26]">{sub.name}</span>
                            <span className="text-[#C8C4BA] mx-2">·</span>
                            <span className="text-[#5F6058] text-xs">{sub.department}</span>
                          </div>
                          <span className="font-mono text-xs text-[#8E6E46] shrink-0">
                            {sub.level_scope}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-8 min-w-0">
                    <div className="border border-[#C8C4BA] bg-[#F5F2EB] p-6 sm:p-7 space-y-4">
                      <h2 className="font-serif text-2xl text-[#292A26]">
                        Continuous Assessment Structure
                      </h2>
                      <p className="text-xs text-[#5F6058]">
                        Active {school.academicPeriodLabel} weighting maintained by the Academic Office:
                      </p>
                      <div className="divide-y divide-[#C8C4BA]">
                        {assessmentComponents.map((comp) => (
                          <div key={comp.code} className="py-3 flex items-center justify-between text-sm">
                            <span className="font-medium text-[#292A26]">{comp.name}</span>
                            <span className="font-mono tabular-nums text-[#14532D] font-medium">
                              {comp.max_score} marks
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="border border-[#C8C4BA] bg-[#FCFBF8] p-6 sm:p-7 space-y-4">
                      <h2 className="font-serif text-2xl text-[#292A26]">Grading Scale (A1 – F9)</h2>
                      <div className="grid grid-cols-3 gap-2 text-xs font-medium text-[#5F6058] pb-2 border-b border-[#C8C4BA] uppercase tracking-wider">
                        <span>Grade</span>
                        <span>Range</span>
                        <span>Standing</span>
                      </div>
                      <div className="divide-y divide-[#C8C4BA]/60">
                        {gradingScale.map((g) => (
                          <div key={g.grade} className="py-2.5 grid grid-cols-3 gap-2 text-sm tabular-nums">
                            <span className="font-mono font-semibold text-[#14532D]">{g.grade}</span>
                            <span className="font-mono text-[#5F6058]">
                              {g.min_score} – {g.max_score}
                            </span>
                            <span className="text-[#292A26]">{g.remark}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </ScrollReveal>
              </div>
            </section>
          </PageTransition>
        )}

        {currentPage === 'admissions' && (
          <PageTransition pageKey="admissions">
            <section className="bg-[#F5F2EB] border-b border-[#C8C4BA] py-14 sm:py-20">
              <div className="editorial-container grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-start">
                <div className="lg:col-span-7 min-w-0 space-y-6">
                  <p className="editorial-kicker text-[#8E6E46]">Online Admissions Office</p>
                  <h1 className="font-serif fluid-display text-[#292A26]">
                    Admissions &amp; Enrolment
                  </h1>
                  <p className="text-base text-[#5F6058] leading-relaxed max-w-prose">
                    Prospective families register an applicant account, upload candidate documents privately, settle the application fee via Remita RRR verification, and monitor review milestones from submission to formal class-arm placement.
                  </p>
                  <div>
                    <button
                      type="button"
                      onClick={() => onEnterPortal('apply')}
                      className="group px-6 py-3.5 bg-[#14532D] text-[#FCFBF8] text-xs sm:text-sm font-medium tracking-[0.06em] uppercase hover:bg-[#0F3F22] transition-colors inline-flex items-center gap-2.5"
                    >
                      <span>Create Applicant Account &amp; Apply Online</span>
                      <ArrowRight className="w-4 h-4 transition-transform duration-200 group-hover:translate-x-0.5" />
                    </button>
                  </div>

                  <figure className="pt-4 space-y-2.5">
                    <ImageReveal immediate className="border border-[#C8C4BA] bg-[#EAE5DA]">
                      <ProgressiveImage
                        src={IMG_CLASSROOM_INTERIOR}
                        alt="Prepared sunlit classroom desks and chalkboard"
                        aspectClass="aspect-[16/9]"
                        sizes="(max-width: 1024px) 100vw, 58vw"
                        priority
                      />
                    </ImageReveal>
                    <figcaption className="text-xs font-mono text-[#5F6058]">
                      Fig. 01 — Prepared secondary classroom workspace ahead of morning form assembly.
                    </figcaption>
                  </figure>
                </div>

                <div className="lg:col-span-5 min-w-0 space-y-6">
                  <div className="border border-[#C8C4BA] bg-[#FCFBF8] p-6 sm:p-7 space-y-5">
                    <h2 className="font-serif text-2xl text-[#292A26]">Open Admission Cycles</h2>
                    {admissionPeriods.map((ap) => (
                      <div
                        key={ap.id}
                        className="space-y-2.5 border-t border-[#C8C4BA] pt-4 first:border-t-0 first:pt-0"
                      >
                        <p className="font-serif text-lg text-[#292A26]">{ap.title}</p>
                        <p className="text-xs text-[#8E6E46] font-mono tabular-nums">
                          Window: {ap.opens_on} to {ap.closes_on}
                        </p>
                        <p className="text-sm text-[#5F6058] leading-relaxed">{ap.requirements_summary}</p>
                        <div className="flex items-center justify-between pt-2 text-sm border-t border-[#C8C4BA]/60">
                          <span className="text-[#5F6058]">Application Fee (Remita)</span>
                          <span className="font-mono font-medium text-[#14532D] tabular-nums">
                            {formatNaira(ap.application_fee)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-sm">
                          <span className="text-[#5F6058]">Acceptance Fee (Upon Offer)</span>
                          <span className="font-mono font-medium text-[#14532D] tabular-nums">
                            {formatNaira(ap.acceptance_fee)}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="border border-[#C8C4BA] bg-[#EAE5DA] p-6 sm:p-7 space-y-3">
                    <h3 className="font-serif text-xl text-[#292A26]">
                      Four-Stage Enrolment Sequence
                    </h3>
                    <ol className="space-y-2.5 text-xs text-[#292A26] leading-relaxed">
                      <li className="flex gap-3">
                        <span className="font-mono text-[#8E6E46]">01</span>
                        <span>Register an Applicant account and select target entry class (JSS 1 – SS 2).</span>
                      </li>
                      <li className="flex gap-3">
                        <span className="font-mono text-[#8E6E46]">02</span>
                        <span>Complete candidate &amp; guardian particulars and upload birth/academic records.</span>
                      </li>
                      <li className="flex gap-3">
                        <span className="font-mono text-[#8E6E46]">03</span>
                        <span>Generate a Remita RRR reference and complete fee verification.</span>
                      </li>
                      <li className="flex gap-3">
                        <span className="font-mono text-[#8E6E46]">04</span>
                        <span>Await Admissions decision, settle acceptance fee, and complete student onboarding.</span>
                      </li>
                    </ol>
                  </div>
                </div>
              </div>
            </section>

            <section className="bg-[#FCFBF8] py-14 sm:py-20">
              <div className="editorial-container space-y-16">
                <ScrollReveal className="space-y-6">
                  <div className="border-b border-[#C8C4BA] pb-4">
                    <p className="editorial-kicker text-[#8E6E46]">Official Literature</p>
                    <h2 className="font-serif text-2xl sm:text-3xl text-[#292A26] mt-1">
                      Downloadable Public Documents
                    </h2>
                  </div>
                  <StaggerGroup className="grid grid-cols-1 md:grid-cols-3 gap-6">
                    {publicDocuments.map((docItem) => (
                      <StaggerItem
                        key={docItem.id}
                        className="border border-[#C8C4BA] bg-[#F5F2EB] p-6 flex flex-col justify-between gap-5"
                      >
                        <div className="space-y-2">
                          <p className="font-mono text-xs text-[#8E6E46]">
                            {docItem.category} · {docItem.file_type}
                          </p>
                          <h3 className="font-serif text-xl text-[#292A26]">{docItem.title}</h3>
                          <p className="text-sm text-[#5F6058] leading-relaxed">{docItem.description}</p>
                        </div>
                        <a
                          href={`/api/public/documents/${docItem.doc_slug}`}
                          className="inline-flex items-center gap-2 text-xs font-medium tracking-[0.06em] uppercase text-[#14532D] hover:underline underline-offset-4"
                        >
                          <Download className="w-4 h-4" />
                          Download PDF
                        </a>
                      </StaggerItem>
                    ))}
                  </StaggerGroup>
                </ScrollReveal>

                <ScrollReveal className="max-w-3xl space-y-5 pt-4 border-t border-[#C8C4BA]">
                  <h2 className="font-serif text-2xl sm:text-3xl text-[#292A26]">
                    Frequently Asked Questions
                  </h2>
                  <div className="divide-y divide-[#C8C4BA] border-y border-[#C8C4BA]">
                    {faqs.map((faq, idx) => (
                      <div key={faq.q} className="py-5">
                        <button
                          type="button"
                          onClick={() => setOpenFaqIdx(openFaqIdx === idx ? null : idx)}
                          className="w-full flex items-center justify-between text-left gap-4 font-medium text-[#292A26]"
                        >
                          <span>{faq.q}</span>
                          <ChevronDown
                            className={`w-4 h-4 shrink-0 transition-transform duration-200 ${
                              openFaqIdx === idx ? 'rotate-180 text-[#14532D]' : 'text-[#5F6058]'
                            }`}
                          />
                        </button>
                        <AnimatePresence initial={false}>
                          {openFaqIdx === idx && (
                            <motion.div
                              initial={{ opacity: 0, height: 0 }}
                              animate={{ opacity: 1, height: 'auto' }}
                              exit={{ opacity: 0, height: 0 }}
                              transition={{ duration: 0.25, ease: EDITORIAL_EASE }}
                              className="overflow-hidden"
                            >
                              <p className="mt-3 text-sm text-[#5F6058] leading-relaxed max-w-prose">
                                {faq.a}
                              </p>
                            </motion.div>
                          )}
                        </AnimatePresence>
                      </div>
                    ))}
                  </div>
                </ScrollReveal>
              </div>
            </section>
          </PageTransition>
        )}

        {currentPage === 'campus' && (
          <PageTransition pageKey="campus">
            <section className="bg-[#F5F2EB] border-b border-[#C8C4BA] py-14 sm:py-20">
              <div className="editorial-container space-y-12">
                <div className="max-w-3xl space-y-4">
                  <p className="editorial-kicker text-[#8E6E46]">
                    Facilities, Student Life &amp; Photography Archive
                  </p>
                  <h1 className="font-serif fluid-display text-[#292A26]">
                    Campus Grounds &amp; Student Life
                  </h1>
                  <p className="text-base text-[#5F6058] leading-relaxed max-w-prose">
                    Academic wings, science laboratories, library study halls, computing workstations, and athletics facilities shaped for balanced intellectual and physical development.
                  </p>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-stretch">
                  <figure className="lg:col-span-7 border border-[#C8C4BA] bg-[#FCFBF8] overflow-hidden flex flex-col min-w-0">
                    <ImageReveal immediate>
                      <ProgressiveImage
                        src={IMG_ATHLETICS}
                        alt="400-metre athletics running track and field facility"
                        aspectClass="aspect-[16/9]"
                        sizes="(max-width: 1024px) 100vw, 58vw"
                        priority
                      />
                    </ImageReveal>
                    <figcaption className="p-6 sm:p-7 space-y-2.5">
                      <p className="editorial-kicker text-[#8E6E46]">Athletics &amp; Co-Curricular Life</p>
                      <h2 className="font-serif text-2xl text-[#292A26]">
                        Sports, Houses &amp; Clubs
                      </h2>
                      <p className="text-sm text-[#5F6058] leading-relaxed max-w-prose">
                        All students belong to one of four college houses and engage weekly in Athletics, Literary &amp; Debate Society, STEM &amp; Robotics Club, and Choral Ensemble.
                      </p>
                    </figcaption>
                  </figure>

                  <div className="lg:col-span-5 border border-[#C8C4BA] bg-[#FCFBF8] p-6 sm:p-8 flex flex-col justify-between space-y-6 min-w-0">
                    <div className="space-y-4">
                      <h2 className="font-serif text-2xl text-[#292A26]">
                        Campus Facilities Directory
                      </h2>
                      <div className="divide-y divide-[#C8C4BA] text-sm">
                        <div className="py-3 flex justify-between gap-4">
                          <span className="font-medium text-[#292A26]">Academic Classrooms</span>
                          <span className="text-[#5F6058] text-right">Junior &amp; Senior Wings</span>
                        </div>
                        <div className="py-3 flex justify-between gap-4">
                          <span className="font-medium text-[#292A26]">Science Laboratories</span>
                          <span className="text-[#5F6058] text-right">Physics, Chemistry, Biology</span>
                        </div>
                        <div className="py-3 flex justify-between gap-4">
                          <span className="font-medium text-[#292A26]">College Library</span>
                          <span className="text-[#5F6058] text-right">Print &amp; Quiet Study</span>
                        </div>
                        <div className="py-3 flex justify-between gap-4">
                          <span className="font-medium text-[#292A26]">ICT &amp; Computing Studio</span>
                          <span className="text-[#5F6058] text-right">Supervised Workstations</span>
                        </div>
                        <div className="py-3 flex justify-between gap-4">
                          <span className="font-medium text-[#292A26]">Sports &amp; Track Complex</span>
                          <span className="text-[#5F6058] text-right">400m Track &amp; Pitch</span>
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => navigateAndScroll('contact')}
                      className="group text-xs font-medium tracking-[0.06em] uppercase text-[#14532D] hover:underline underline-offset-4 inline-flex items-center gap-2 self-start"
                    >
                      <span>Request a Guided Campus Tour</span>
                      <ArrowRight className="w-4 h-4 transition-transform duration-200 group-hover:translate-x-0.5" />
                    </button>
                  </div>
                </div>
              </div>
            </section>

            {/* Interactive School Gallery */}
            <section className="bg-[#FCFBF8] py-14 sm:py-20">
              <div className="editorial-container space-y-8">
                <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-[#C8C4BA] pb-5">
                  <div>
                    <p className="editorial-kicker text-[#8E6E46]">Visual Record</p>
                    <h2 className="font-serif text-2xl sm:text-3xl text-[#292A26] mt-1">
                      School Photography Archive
                    </h2>
                  </div>
                  <div className="flex flex-wrap items-center gap-5 text-xs">
                    <button
                      type="button"
                      onClick={() => setSelectedAlbumId('ALL')}
                      className={`relative pb-1.5 font-medium transition-colors whitespace-nowrap ${
                        selectedAlbumId === 'ALL'
                          ? 'text-[#14532D]'
                          : 'text-[#5F6058] hover:text-[#292A26]'
                      }`}
                    >
                      <span>All Albums</span>
                      {selectedAlbumId === 'ALL' && (
                        <motion.span
                          layoutId="album-filter-underline"
                          className="absolute left-0 right-0 bottom-0 h-px bg-[#14532D]"
                        />
                      )}
                    </button>
                    {gallery.map((alb) => (
                      <button
                        key={alb.id}
                        type="button"
                        onClick={() => setSelectedAlbumId(alb.id)}
                        className={`relative pb-1.5 font-medium transition-colors whitespace-nowrap ${
                          selectedAlbumId === alb.id
                            ? 'text-[#14532D]'
                            : 'text-[#5F6058] hover:text-[#292A26]'
                        }`}
                      >
                        <span>{alb.title}</span>
                        {selectedAlbumId === alb.id && (
                          <motion.span
                            layoutId="album-filter-underline"
                            className="absolute left-0 right-0 bottom-0 h-px bg-[#14532D]"
                          />
                        )}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-8">
                  {allPhotos.map((photo, index) => (
                    <motion.button
                      key={photo.id}
                      type="button"
                      initial={{ opacity: 0, y: 12 }}
                      whileInView={{ opacity: 1, y: 0 }}
                      viewport={{ once: true, amount: 0.1 }}
                      transition={{ duration: 0.45, delay: Math.min(index * 0.04, 0.2), ease: EDITORIAL_EASE }}
                      onClick={() => setLightboxPhoto(photo)}
                      className="group text-left space-y-2.5 focus-visible:outline-2 focus-visible:outline-[#14532D] min-w-0"
                    >
                      <div className="overflow-hidden border border-[#C8C4BA] bg-[#EAE5DA]">
                        <ProgressiveImage
                          src={photo.image_url}
                          alt={photo.caption}
                          aspectClass="aspect-[4/3]"
                          sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw"
                          className="group-hover:scale-[1.025] transition-transform duration-500"
                        />
                      </div>
                      <p className="text-xs font-mono text-[#5F6058] leading-relaxed">
                        Fig. {String(index + 1).padStart(2, '0')} — {photo.caption}
                      </p>
                    </motion.button>
                  ))}
                </div>
              </div>
            </section>
          </PageTransition>
        )}

        {(currentPage === 'news' || currentPage === 'contact') && (
          <PageTransition pageKey={currentPage}>
            {currentPage === 'news' && (
              <section className="bg-[#F5F2EB] border-b border-[#C8C4BA] py-14 sm:py-20">
                <div className="editorial-container grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-16">
                  <div className="lg:col-span-7 min-w-0 space-y-6">
                    <div>
                      <p className="editorial-kicker text-[#8E6E46]">Registry Publications</p>
                      <h1 className="font-serif fluid-display text-[#292A26] mt-1">
                        News &amp; Announcements
                      </h1>
                    </div>
                    <div className="divide-y divide-[#C8C4BA] border-t border-[#C8C4BA]">
                      {announcements.map((a) => (
                        <article key={a.id} className="py-6 space-y-2">
                          <div className="text-xs text-[#5F6058] flex items-center gap-2">
                            <span className="uppercase tracking-[0.1em] text-[#8E6E46] font-medium">
                              {a.category}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">{a.published_at.slice(0, 10)}</span>
                          </div>
                          <h2 className="font-serif text-2xl text-[#292A26]">{a.title}</h2>
                          <p className="text-sm text-[#5F6058] leading-relaxed max-w-prose">
                            {a.body}
                          </p>
                        </article>
                      ))}
                    </div>
                  </div>

                  <div className="lg:col-span-5 min-w-0 space-y-6">
                    <h2 className="font-serif text-2xl sm:text-3xl text-[#292A26]">
                      Academic Calendar &amp; Events
                    </h2>
                    <div className="border border-[#C8C4BA] bg-[#FCFBF8] divide-y divide-[#C8C4BA]">
                      {events.map((e) => (
                        <div key={e.id} className="p-5 space-y-1.5">
                          <div className="flex items-center justify-between text-xs text-[#5F6058] gap-2">
                            <span className="font-mono tabular-nums inline-flex items-center gap-1.5 text-[#8E6E46]">
                              <Calendar className="w-3.5 h-3.5" /> {e.event_date}
                            </span>
                            <span className="uppercase tracking-[0.08em]">{e.category}</span>
                          </div>
                          <p className="font-serif text-lg text-[#292A26]">{e.title}</p>
                          <p className="text-xs text-[#5F6058] leading-relaxed">
                            {e.location} — {e.description}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </section>
            )}

            {/* Contact Section */}
            <section className="bg-[#FCFBF8] py-14 sm:py-20">
              <div className="editorial-container grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-16">
                <div className="lg:col-span-5 min-w-0 space-y-6">
                  <p className="editorial-kicker text-[#8E6E46]">Registry &amp; Enquiries</p>
                  <h1 className="font-serif fluid-heading text-[#292A26]">Contact the School</h1>
                  <p className="text-sm sm:text-base text-[#5F6058] leading-relaxed max-w-prose">
                    Reach the Admissions Desk or General Registry during school hours, or submit a written inquiry below. Inquiries are logged directly with the School Registry.
                  </p>
                  <div className="space-y-4 text-sm text-[#292A26] pt-4 border-t border-[#C8C4BA]">
                    <p className="flex items-start gap-3">
                      <MapPin className="w-4 h-4 text-[#14532D] shrink-0 mt-1" />
                      <span>
                        {school.address}, {school.city}, {school.country}
                      </span>
                    </p>
                    <p className="flex items-center gap-3">
                      <Phone className="w-4 h-4 text-[#14532D] shrink-0" />
                      <span className="font-mono">{school.phone}</span>
                    </p>
                    <p className="flex items-center gap-3">
                      <Mail className="w-4 h-4 text-[#14532D] shrink-0" />
                      <span className="break-all">{school.email}</span>
                    </p>
                    <p className="flex items-center gap-3">
                      <BookOpen className="w-4 h-4 text-[#14532D] shrink-0" />
                      <span>Office Hours: {school.officeHours}</span>
                    </p>
                  </div>
                </div>

                <form
                  onSubmit={handleContactSubmit}
                  className="lg:col-span-7 min-w-0 border border-[#C8C4BA] bg-[#F5F2EB] p-6 sm:p-8 space-y-5"
                >
                  <h2 className="font-serif text-2xl text-[#292A26]">Send an Enquiry</h2>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-[#5F6058] mb-1.5" htmlFor="contact-fullname">
                        Full Name
                      </label>
                      <input
                        id="contact-fullname"
                        required
                        value={contactForm.fullName}
                        onChange={(e) => setContactForm({ ...contactForm, fullName: e.target.value })}
                        className="w-full px-3.5 py-2.5 bg-[#FCFBF8] border border-[#C8C4BA] text-sm text-[#292A26] focus:outline-none focus:border-[#14532D]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-[#5F6058] mb-1.5" htmlFor="contact-email">
                        Email Address
                      </label>
                      <input
                        id="contact-email"
                        type="email"
                        required
                        value={contactForm.email}
                        onChange={(e) => setContactForm({ ...contactForm, email: e.target.value })}
                        className="w-full px-3.5 py-2.5 bg-[#FCFBF8] border border-[#C8C4BA] text-sm text-[#292A26] focus:outline-none focus:border-[#14532D]"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-[#5F6058] mb-1.5" htmlFor="contact-phone">
                        Telephone
                      </label>
                      <input
                        id="contact-phone"
                        value={contactForm.phone}
                        onChange={(e) => setContactForm({ ...contactForm, phone: e.target.value })}
                        className="w-full px-3.5 py-2.5 bg-[#FCFBF8] border border-[#C8C4BA] text-sm text-[#292A26] focus:outline-none focus:border-[#14532D]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-[#5F6058] mb-1.5" htmlFor="contact-subject">
                        Subject
                      </label>
                      <input
                        id="contact-subject"
                        required
                        value={contactForm.subject}
                        onChange={(e) => setContactForm({ ...contactForm, subject: e.target.value })}
                        className="w-full px-3.5 py-2.5 bg-[#FCFBF8] border border-[#C8C4BA] text-sm text-[#292A26] focus:outline-none focus:border-[#14532D]"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#5F6058] mb-1.5" htmlFor="contact-message">
                      Message
                    </label>
                    <textarea
                      id="contact-message"
                      required
                      rows={4}
                      value={contactForm.message}
                      onChange={(e) => setContactForm({ ...contactForm, message: e.target.value })}
                      className="w-full px-3.5 py-2.5 bg-[#FCFBF8] border border-[#C8C4BA] text-sm text-[#292A26] focus:outline-none focus:border-[#14532D]"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={contactBusy}
                    className="px-6 py-3 bg-[#14532D] text-[#FCFBF8] text-xs font-medium tracking-[0.06em] uppercase hover:bg-[#0F3F22] disabled:opacity-50 transition-colors"
                  >
                    {contactBusy ? 'Submitting...' : 'Submit Inquiry'}
                  </button>
                </form>
              </div>
            </section>
          </PageTransition>
        )}
      </main>

      {/* Accessible Lightbox Modal */}
      <Dialog open={!!lightboxPhoto} onOpenChange={(open) => !open && setLightboxPhoto(null)}>
        <DialogContent className="max-w-3xl bg-[#242520] border-[#332C25] text-[#FCFBF8] p-4 sm:p-6">
          <DialogHeader className="text-left">
            <DialogTitle className="text-[#FCFBF8] font-serif text-lg">
              {lightboxPhoto?.albumTitle || 'Campus Photography Archive'}
            </DialogTitle>
            <DialogDescription className="text-[#C8C4BA] text-xs font-mono">
              {lightboxPhoto?.caption}
            </DialogDescription>
          </DialogHeader>
          {lightboxPhoto && (
            <div className="overflow-hidden border border-white/15">
              <ProgressiveImage
                src={lightboxPhoto.image_url}
                alt={lightboxPhoto.caption}
                aspectClass="aspect-[16/10]"
                sizes="(max-width: 768px) 95vw, 720px"
                priority
              />
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Architectural Multi-Column Dark Footer modeled on ABGRIDS Footer */}
      <footer className="bg-[#242520] text-[#F5F2EB] border-t border-[#332C25]">
        <div className="editorial-container pt-16 pb-10">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-10 lg:gap-12 pb-12">
            <div className="md:col-span-5 flex flex-col justify-between gap-6 min-w-0">
              <div className="space-y-4">
                <div className="inline-flex items-center gap-2.5">
                  <ArchitecturalCrest className="w-5 h-5 text-[#B4A38C] shrink-0" />
                  <span className="font-sans font-semibold text-sm tracking-[0.14em] uppercase text-[#FCFBF8]">
                    {school.schoolName}
                  </span>
                </div>
                <p className="font-serif text-xl sm:text-2xl leading-snug text-[#FCFBF8] max-w-md">
                  Disciplined scholarship, residential character, and accountable partnership with families.
                </p>
              </div>
              <div className="space-y-1.5 text-xs text-[#C8C4BA]">
                <p>
                  {school.address}, {school.city}, {school.country}
                </p>
                <p className="font-mono">
                  {school.phone} · {school.email}
                </p>
              </div>
            </div>

            <div className="md:col-span-2 min-w-0">
              <h2 className="font-sans text-xs font-medium tracking-[0.12em] uppercase text-[#B4A38C] mb-5">
                The College
              </h2>
              <ul className="space-y-3 text-sm text-[#EAE5DA]">
                <li>
                  <button
                    type="button"
                    onClick={() => navigateAndScroll('home')}
                    className="hover:text-[#FCFBF8] underline-offset-4 hover:underline transition-colors text-left"
                  >
                    Home
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => navigateAndScroll('about')}
                    className="hover:text-[#FCFBF8] underline-offset-4 hover:underline transition-colors text-left"
                  >
                    About &amp; Governance
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => navigateAndScroll('academics')}
                    className="hover:text-[#FCFBF8] underline-offset-4 hover:underline transition-colors text-left"
                  >
                    Curriculum &amp; Grading
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => navigateAndScroll('campus')}
                    className="hover:text-[#FCFBF8] underline-offset-4 hover:underline transition-colors text-left"
                  >
                    Campus &amp; Gallery
                  </button>
                </li>
              </ul>
            </div>

            <div className="md:col-span-3 min-w-0">
              <h2 className="font-sans text-xs font-medium tracking-[0.12em] uppercase text-[#B4A38C] mb-5">
                Admissions &amp; Portals
              </h2>
              <ul className="space-y-3 text-sm text-[#EAE5DA]">
                <li>
                  <button
                    type="button"
                    onClick={() => navigateAndScroll('admissions')}
                    className="hover:text-[#FCFBF8] underline-offset-4 hover:underline transition-colors text-left"
                  >
                    Admissions &amp; Tuition
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => onEnterPortal('login')}
                    className="hover:text-[#FCFBF8] underline-offset-4 hover:underline transition-colors inline-flex items-center gap-1.5 text-left"
                  >
                    <span>Student &amp; Guardian Portal</span>
                    <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => onEnterPortal('apply')}
                    className="hover:text-[#FCFBF8] underline-offset-4 hover:underline transition-colors text-left"
                  >
                    Online Admission Application
                  </button>
                </li>
                <li>
                  <a
                    href="/api/public/documents/safeguarding"
                    className="hover:text-[#FCFBF8] underline-offset-4 hover:underline transition-colors inline-block"
                  >
                    Safeguarding &amp; Privacy PDF
                  </a>
                </li>
              </ul>
            </div>

            <div className="md:col-span-2 min-w-0">
              <h2 className="font-sans text-xs font-medium tracking-[0.12em] uppercase text-[#B4A38C] mb-5">
                Registry Office
              </h2>
              <ul className="space-y-3 text-sm text-[#EAE5DA]">
                <li>
                  <button
                    type="button"
                    onClick={() => navigateAndScroll('news')}
                    className="hover:text-[#FCFBF8] underline-offset-4 hover:underline transition-colors text-left"
                  >
                    News &amp; Calendar
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => navigateAndScroll('contact')}
                    className="hover:text-[#FCFBF8] underline-offset-4 hover:underline transition-colors text-left"
                  >
                    Contact Registry
                  </button>
                </li>
                <li className="text-xs text-[#C8C4BA] pt-1 leading-relaxed">
                  {school.officeHours}
                </li>
              </ul>
            </div>
          </div>

          <div className="pt-6 border-t border-[#332C25] flex flex-col sm:flex-row justify-between gap-2 text-xs text-[#C8C4BA]">
            <span>
              © {new Date().getFullYear()} {school.schoolName}. All rights reserved.
            </span>
            <span>Remita Verified Fee Processing · NDPA 2023 Safeguarding Compliance</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
