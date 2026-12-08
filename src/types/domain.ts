export interface SchoolProfile {
  schoolName: string;
  shortName: string;
  motto: string;
  mission: string;
  vision: string;
  philosophy: string;
  history: string;
  address: string;
  city: string;
  country: string;
  phone: string;
  email: string;
  officeHours: string;
  uniformColours: string;
  academicPeriodLabel: 'Term' | 'Semester';
  allowSubmitBeforeFee: boolean;
  allowPartPayment: boolean;
}

export interface AuthUser {
  id: number;
  email: string | null;
  username: string | null;
  fullName: string;
  phone: string | null;
  roles: string[];
  permissions: string[];
}

export interface LeadershipProfile {
  id: number;
  staff_code: string;
  full_name: string;
  designation: string;
  department: string;
  staff_category: string;
  qualification: string | null;
  bio: string | null;
  leadership_rank: number;
  record_origin: string;
}

export interface ClassArmPopulation {
  class_arm_id: number;
  class_id: number;
  class_code: string;
  class_name: string;
  section: string;
  level_order: number;
  arm_name: string;
  capacity: number;
  room_label: string | null;
  class_teacher_user_id: number | null;
  class_teacher_name: string | null;
  active_population: number;
}

export interface InstitutionalMetrics {
  active_students: number;
  active_staff: number;
  total_classes: number;
  total_arms: number;
  pending_admissions?: number;
  total_billed?: number;
  total_collected?: number;
}

export interface StaffDirectoryEntry {
  id: number;
  user_id: number;
  staff_code: string;
  full_name: string;
  email: string | null;
  phone: string | null;
  department: string;
  designation: string;
  staff_category: string;
  qualification: string | null;
  employment_status: string;
  is_public_leadership: boolean;
  leadership_rank: number;
  record_origin: string;
}

export interface PublicBootstrapData {
  school: SchoolProfile;
  activeSession: { id: number; name: string } | null;
  activePeriod: { id: number; name: string; starts_on: string; ends_on: string } | null;
  classes: Array<{ id: number; code: string; name: string; section: string; level_order: number }>;
  subjects: Array<{ id: number; code: string; name: string; department: string; level_scope: string }>;
  admissionPeriods: Array<{
    id: number;
    title: string;
    application_fee: number;
    acceptance_fee: number;
    opens_on: string;
    closes_on: string;
    requirements_summary: string;
  }>;
  announcements: Array<{
    id: number;
    title: string;
    summary: string;
    body: string;
    category: string;
    audience: string;
    published_at: string;
  }>;
  events: Array<{
    id: number;
    title: string;
    event_date: string;
    location: string;
    category: string;
    description: string;
  }>;
  gallery: Array<{
    id: number;
    title: string;
    category: string;
    description: string;
    cover_image: string;
    photos: Array<{ id: number; image_url: string; caption: string; sort_order: number }>;
  }>;
  publicDocuments: Array<{
    id: number;
    title: string;
    category: string;
    description: string;
    file_type: string;
    doc_slug: string;
  }>;
  gradingScale: Array<{ grade: string; min_score: number; max_score: number; remark: string }>;
  assessmentComponents: Array<{ name: string; code: string; max_score: number; is_exam: number | boolean }>;
  leadership: LeadershipProfile[];
  classPopulations: ClassArmPopulation[];
  metrics: InstitutionalMetrics | null;
}

export interface NotificationItem {
  id: number;
  title: string;
  message: string;
  category: string;
  is_read: number | boolean;
  created_at: string;
}
