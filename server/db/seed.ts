import { db, getSupabaseConfigStatus, runInTransaction } from './supabase.ts';
import { hashPassword } from '../lib/security.ts';

const IMG_CAMPUS = '/images/campus/campus-courtyard.jpg';
const IMG_ARCH = '/images/campus/campus-architecture.jpg';
const IMG_CLASS_STUDENTS = '/images/campus/classroom-students.jpg';
const IMG_CLASS_DISCUSSION = '/images/campus/classroom-discussion.jpg';
const IMG_CLASS_INTERIOR = '/images/campus/classroom-interior.jpg';
const IMG_LAB = '/images/campus/science-lab.jpg';
const IMG_LIB = '/images/campus/school-library.jpg';
const IMG_ICT = '/images/campus/ict-lab.jpg';
const IMG_SPORTS = '/images/campus/athletics-track.jpg';

export async function seedInitialData(): Promise<void> {
  if (!getSupabaseConfigStatus().hasDatabaseUrl) {
    return;
  }

  const existing = await db.queryOne<{ id: number }>('SELECT id FROM school_settings WHERE id = 1');
  if (existing) {
    return;
  }

  await runInTransaction(async (tx) => {
    // Double-check inside transaction for idempotency
    const checkInside = await tx.queryOne<{ id: number }>('SELECT id FROM school_settings WHERE id = 1');
    if (checkInside) return;

    // 1. Roles & Permissions
    const roles: Array<[string, string, string]> = [
      ['SUPER_ADMIN', 'Super Administrator', 'Full institutional oversight and system configuration'],
      ['SCHOOL_ADMIN', 'School Administrator', 'Operational management across students, staff, and CMS'],
      ['ADMISSIONS_OFFICER', 'Admissions Officer', 'Reviews applications, documents, decisions, and enrolment conversion'],
      ['FINANCE_OFFICER', 'Finance Officer', 'Manages fee schedules, payment verification, reconciliation, and reports'],
      ['ACADEMIC_ADMIN', 'Academic Administrator', 'Approves and publishes results, manages sessions, classes, and timetables'],
      ['TEACHER', 'Teaching Staff', 'Enters scores, marks attendance, manages assignments for assigned classes'],
      ['STUDENT', 'Enrolled Student', 'Accesses verified student profile, published results, timetable, and fees'],
      ['GUARDIAN', 'Parent / Guardian', 'Accesses linked children, fees, Remita payments, receipts, and results'],
      ['APPLICANT', 'Prospective Applicant', 'Completes admission applications and tracks admission status'],
    ];
    for (const [code, name, description] of roles) {
      await tx.execute(
        'INSERT INTO roles (code, name, description) VALUES ($1, $2, $3) ON CONFLICT (code) DO NOTHING',
        [code, name, description]
      );
    }

    const permissions: Array<[string, string]> = [
      ['student.read', 'View student records'],
      ['student.create', 'Create student records'],
      ['student.update', 'Modify student identity and records with audit log'],
      ['student.archive', 'Promote, transfer, graduate, or archive students'],
      ['admission.review', 'Inspect admission applications and supporting documents'],
      ['admission.approve', 'Approve, waitlist, or reject admission applications'],
      ['admission.enrol', 'Convert accepted applicants into enrolled students'],
      ['payment.read', 'View fee schedules, transactions, and receipts'],
      ['payment.reconcile', 'Reconcile payments and issue adjustments'],
      ['result.enter', 'Enter continuous assessment and examination scores'],
      ['result.approve', 'Review and approve submitted results'],
      ['result.publish', 'Publish or lock approved results'],
      ['result.correct', 'Approve audited corrections to published results'],
      ['attendance.manage', 'Mark daily attendance and submit audited corrections'],
      ['timetable.manage', 'Create and manage conflict-checked timetables'],
      ['content.publish', 'Publish news, events, gallery, and school profile CMS content'],
      ['audit.read', 'Read immutable audit logs and export compliance reports'],
      ['settings.manage', 'Configure school policies, academic terms, and grading scales'],
      ['user.manage', 'Create staff accounts, assign/revoke roles, and manage permission overrides'],
      ['finance.summary.read', 'View institutional aggregate fee collection metrics'],
      ['result.moderate_all', 'Access and moderate scores across all subjects and class arms'],
    ];
    for (const [code, description] of permissions) {
      await tx.execute(
        'INSERT INTO permissions (code, description) VALUES ($1, $2) ON CONFLICT (code) DO NOTHING',
        [code, description]
      );
    }

    const roleRows = await tx.query<{ id: number; code: string }>('SELECT id, code FROM roles');
    const permRows = await tx.query<{ id: number; code: string }>('SELECT id, code FROM permissions');
    const roleIdMap = new Map(roleRows.map((r) => [r.code, Number(r.id)]));
    const permIdMap = new Map(permRows.map((p) => [p.code, Number(p.id)]));

    const assignPerms = async (roleCode: string, permCodes: string[]) => {
      const rId = roleIdMap.get(roleCode);
      if (!rId) return;
      for (const pCode of permCodes) {
        const pId = permIdMap.get(pCode);
        if (pId) {
          await tx.execute(
            'INSERT INTO role_permissions (role_id, permission_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
            [rId, pId]
          );
        }
      }
    };

    await assignPerms('SUPER_ADMIN', Array.from(permIdMap.keys()));
    await assignPerms('SCHOOL_ADMIN', [
      'student.read', 'student.create', 'student.update', 'student.archive',
      'admission.review', 'admission.approve', 'admission.enrol',
      'result.approve', 'result.publish', 'result.correct',
      'attendance.manage', 'timetable.manage', 'content.publish', 'audit.read', 'settings.manage',
    ]);
    await assignPerms('ADMISSIONS_OFFICER', ['admission.review', 'admission.approve', 'admission.enrol', 'student.read']);
    await assignPerms('FINANCE_OFFICER', ['payment.read', 'payment.reconcile', 'finance.summary.read', 'student.read', 'audit.read']);
    await assignPerms('ACADEMIC_ADMIN', [
      'student.read', 'result.enter', 'result.approve', 'result.publish', 'result.correct', 'result.moderate_all',
      'attendance.manage', 'timetable.manage', 'settings.manage',
    ]);
    await assignPerms('TEACHER', ['student.read', 'result.enter', 'attendance.manage']);

    // 2. Configurable School Profile
    await tx.execute(
      `INSERT INTO school_settings (
        id, school_name, short_name, motto, mission, vision, philosophy, history,
        address, city, country, phone, email, office_hours, uniform_colours,
        academic_period_label, allow_submit_before_fee, allow_part_payment, min_part_payment_percent, sandbox_claimed
      ) VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'Term', FALSE, TRUE, 50, FALSE)
      ON CONFLICT (id) DO NOTHING`,
      [
        'Lagos Heritage College',
        'LHC',
        'Knowledge, Character & Service',
        'To cultivate disciplined inquiry, ethical leadership, and academic distinction across Junior and Senior Secondary education.',
        'To prepare young Nigerian scholars for global citizenship through rigorous teaching, scientific curiosity, and strong moral grounding.',
        'We pair structured Nigerian and international secondary curricula with small-group mentorship, laboratory investigation, and accountable character formation.',
        'Founded in 2012 on the Lekki-Victoria Island corridor (editable by school administration in CMS Settings), Lagos Heritage College serves day and boarding families across Lagos.',
        '14 Admiralty Way, Lekki Phase 1',
        'Lagos',
        'Nigeria',
        '+234 800 542 0190',
        'admissions@lagosheritage.edu.ng',
        'Monday – Friday, 07:30 – 16:00 WAT',
        'Deep Navy, Warm Limestone & Forest Green Trim',
      ]
    );

    // 3. Academic Sessions & Terms
    const s1 = (
      await tx.queryOne<{ id: number }>(
        'INSERT INTO academic_sessions (name, is_active) VALUES ($1, FALSE) RETURNING id',
        ['2025/2026']
      )
    )!.id;
    const s2 = (
      await tx.queryOne<{ id: number }>(
        'INSERT INTO academic_sessions (name, is_active) VALUES ($1, TRUE) RETURNING id',
        ['2026/2027']
      )
    )!.id;

    const pPrev3 = (
      await tx.queryOne<{ id: number }>(
        'INSERT INTO academic_periods (session_id, name, sequence_order, starts_on, ends_on, is_active) VALUES ($1, $2, 3, $3, $4, FALSE) RETURNING id',
        [s1, 'Third Term', '2026-04-20', '2026-07-24']
      )
    )!.id;

    const pCurr1 = (
      await tx.queryOne<{ id: number }>(
        'INSERT INTO academic_periods (session_id, name, sequence_order, starts_on, ends_on, is_active) VALUES ($1, $2, 1, $3, $4, TRUE) RETURNING id',
        [s2, 'First Term', '2026-09-14', '2026-12-18']
      )
    )!.id;

    await tx.execute(
      'INSERT INTO academic_periods (session_id, name, sequence_order, starts_on, ends_on, is_active) VALUES ($1, $2, 2, $3, $4, FALSE)',
      [s2, 'Second Term', '2027-01-11', '2027-04-09']
    );
    await tx.execute(
      'INSERT INTO academic_periods (session_id, name, sequence_order, starts_on, ends_on, is_active) VALUES ($1, $2, 3, $3, $4, FALSE)',
      [s2, 'Third Term', '2027-04-26', '2027-07-23']
    );

    // 4. Classes (JSS 1 – SS 3)
    const classesData: Array<[string, string, 'JUNIOR' | 'SENIOR', number]> = [
      ['JSS1', 'JSS 1', 'JUNIOR', 1],
      ['JSS2', 'JSS 2', 'JUNIOR', 2],
      ['JSS3', 'JSS 3', 'JUNIOR', 3],
      ['SS1', 'SS 1', 'SENIOR', 4],
      ['SS2', 'SS 2', 'SENIOR', 5],
      ['SS3', 'SS 3', 'SENIOR', 6],
    ];
    const classIds = new Map<string, number>();
    for (const [code, name, section, levelOrder] of classesData) {
      const row = await tx.queryOne<{ id: number }>(
        'INSERT INTO classes (code, name, section, level_order) VALUES ($1, $2, $3, $4) RETURNING id',
        [code, name, section, levelOrder]
      );
      classIds.set(code, Number(row!.id));
    }

    // 5. Core Users & Staff/Leadership Profiles (PENDING_CLAIM until user initializes portal passcode)
    const createPendingUser = async (
      email: string | null,
      username: string,
      fullName: string,
      phone: string | null,
      roleCodes: string[]
    ): Promise<number> => {
      const row = await tx.queryOne<{ id: number }>(
        `INSERT INTO users (email, username, full_name, phone, password_hash, email_verified, status, record_origin)
         VALUES ($1, $2, $3, $4, NULL, TRUE, 'PENDING_CLAIM', 'DEMO_SEED') RETURNING id`,
        [email, username, fullName, phone]
      );
      const uid = Number(row!.id);
      for (const rc of roleCodes) {
        const rId = roleIdMap.get(rc);
        if (rId) {
          await tx.execute('INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [uid, rId]);
        }
      }
      return uid;
    };

    const createStaff = async (params: {
      email: string;
      username: string;
      fullName: string;
      phone: string;
      roles: string[];
      staffCode: string;
      department: string;
      designation: string;
      category: 'LEADERSHIP' | 'TEACHING' | 'ADMINISTRATION' | 'FINANCE' | 'SUPPORT';
      qualification: string;
      bio: string;
      isPublicLeadership: boolean;
      leadershipRank: number;
    }): Promise<number> => {
      const uid = await createPendingUser(params.email, params.username, params.fullName, params.phone, params.roles);
      await tx.execute(
        `INSERT INTO staff_profiles (
          user_id, staff_code, department, designation, staff_category, qualification,
          employment_status, bio, is_public_leadership, leadership_rank, record_origin
        ) VALUES ($1, $2, $3, $4, $5, $6, 'ACTIVE', $7, $8, $9, 'DEMO_SEED')`,
        [
          uid,
          params.staffCode,
          params.department,
          params.designation,
          params.category,
          params.qualification,
          params.bio,
          params.isPublicLeadership,
          params.leadershipRank,
        ]
      );
      return uid;
    };

    await createStaff({
      email: 'proprietor@lagosheritage.edu.ng',
      username: 'proprietor',
      fullName: 'Chief (Mrs.) Folashade Adewusi',
      phone: '+234 803 100 2000',
      roles: ['SUPER_ADMIN'],
      staffCode: 'LHC-STF-000',
      department: 'Governing Council',
      designation: 'Proprietor & System Owner',
      category: 'LEADERSHIP',
      qualification: 'M.B.A., F.IoD',
      bio: 'Provides institutional governance, compliance oversight, and executive authorisation across Lagos Heritage College.',
      isPublicLeadership: false,
      leadershipRank: 0,
    });

    const adminUid = await createStaff({
      email: 'principal@lagosheritage.edu.ng',
      username: 'admin',
      fullName: 'Dr. Adebayo Ogunleye',
      phone: '+234 803 100 2001',
      roles: ['SCHOOL_ADMIN'],
      staffCode: 'LHC-STF-001',
      department: 'Executive Leadership',
      designation: 'Principal & Head of School',
      category: 'LEADERSHIP',
      qualification: 'Ph.D. Educational Leadership, M.Ed., B.Sc. (Hons)',
      bio: 'Provides strategic academic oversight, safeguarding governance, and secondary curriculum leadership across Junior and Senior wings.',
      isPublicLeadership: true,
      leadershipRank: 1,
    });

    const academicUid = await createStaff({
      email: 'academics@lagosheritage.edu.ng',
      username: 'academic.admin',
      fullName: 'Mrs. Ngozi Nwosu',
      phone: '+234 803 100 2002',
      roles: ['ACADEMIC_ADMIN'],
      staffCode: 'LHC-STF-002',
      department: 'Academic Office',
      designation: 'Vice Principal, Academics',
      category: 'LEADERSHIP',
      qualification: 'M.Ed. Curriculum Studies, B.A. English',
      bio: 'Oversees scheme-of-work moderation, Continuous Assessment verification, WAEC/BECE readiness, and result publication.',
      isPublicLeadership: true,
      leadershipRank: 2,
    });

    await createStaff({
      email: 'admissions@lagosheritage.edu.ng',
      username: 'admissions.officer',
      fullName: 'Mr. Ibrahim Danjuma',
      phone: '+234 803 100 2003',
      roles: ['ADMISSIONS_OFFICER'],
      staffCode: 'LHC-STF-003',
      department: 'Admissions & Registry',
      designation: 'Registrar & Head of Admissions',
      category: 'ADMINISTRATION',
      qualification: 'M.Sc. Public Administration, B.Sc.',
      bio: 'Coordinates entrance assessments, family onboarding, verified document review, and student enrolment.',
      isPublicLeadership: true,
      leadershipRank: 3,
    });

    await createStaff({
      email: 'bursar@lagosheritage.edu.ng',
      username: 'finance.officer',
      fullName: 'Mrs. Funke Balogun',
      phone: '+234 803 100 2004',
      roles: ['FINANCE_OFFICER'],
      staffCode: 'LHC-STF-004',
      department: 'Bursary & Finance',
      designation: 'School Bursar',
      category: 'FINANCE',
      qualification: 'FCA, B.Sc. Accounting',
      bio: 'Leads Remita fee reconciliation, transparent family ledger administration, and financial audit readiness.',
      isPublicLeadership: true,
      leadershipRank: 4,
    });

    const teacher1Uid = await createStaff({
      email: 'c.okafor@lagosheritage.edu.ng',
      username: 'teacher.okafor',
      fullName: 'Mr. Chidi Okafor',
      phone: '+234 803 100 2005',
      roles: ['TEACHER'],
      staffCode: 'LHC-STF-005',
      department: 'Sciences & Numeracy',
      designation: 'Head of Mathematics & Physics',
      category: 'TEACHING',
      qualification: 'M.Sc. Applied Mathematics, PGDE',
      bio: 'Senior Secondary Physics & Mathematics lead with 11 years preparing SS3 candidates for WAEC Distinction.',
      isPublicLeadership: true,
      leadershipRank: 5,
    });

    const teacher2Uid = await createStaff({
      email: 'a.bello@lagosheritage.edu.ng',
      username: 'teacher.bello',
      fullName: 'Ms. Amina Bello',
      phone: '+234 803 100 2006',
      roles: ['TEACHER'],
      staffCode: 'LHC-STF-006',
      department: 'Languages & Humanities',
      designation: 'Head of English & Literature',
      category: 'TEACHING',
      qualification: 'M.A. English Literature, B.Ed.',
      bio: 'Guides Junior and Senior English seminar writing, debate society, and reading comprehension workshops.',
      isPublicLeadership: true,
      leadershipRank: 6,
    });

    const teacher3Uid = await createStaff({
      email: 'o.adegoke@lagosheritage.edu.ng',
      username: 'teacher.adegoke',
      fullName: 'Mr. Olusegun Adegoke',
      phone: '+234 803 100 2007',
      roles: ['TEACHER'],
      staffCode: 'LHC-STF-007',
      department: 'Sciences & Numeracy',
      designation: 'Senior Chemistry & Biology Teacher',
      category: 'TEACHING',
      qualification: 'B.Sc. Industrial Chemistry, TRCN',
      bio: 'Leads laboratory safety instruction and practical chemistry/biology inquiry.',
      isPublicLeadership: false,
      leadershipRank: 7,
    });

    const teacher4Uid = await createStaff({
      email: 'e.bassey@lagosheritage.edu.ng',
      username: 'teacher.bassey',
      fullName: 'Mrs. Ekaette Bassey',
      phone: '+234 803 100 2008',
      roles: ['TEACHER'],
      staffCode: 'LHC-STF-008',
      department: 'Computing',
      designation: 'ICT & Computer Studies Teacher',
      category: 'TEACHING',
      qualification: 'B.Eng. Computer Engineering, PGDE',
      bio: 'Teaches Python foundations, data literacy, and robotics club across Junior and Senior wings.',
      isPublicLeadership: false,
      leadershipRank: 8,
    });

    const teacher5Uid = await createStaff({
      email: 's.lawal@lagosheritage.edu.ng',
      username: 'teacher.lawal',
      fullName: 'Mr. Sadiq Lawal',
      phone: '+234 803 100 2009',
      roles: ['TEACHER'],
      staffCode: 'LHC-STF-009',
      department: 'Social Sciences',
      designation: 'Economics & Civic Education Teacher',
      category: 'TEACHING',
      qualification: 'B.Sc. Economics, M.Ed.',
      bio: 'Facilitates civic governance, quantitative economics, and inter-house debates.',
      isPublicLeadership: false,
      leadershipRank: 9,
    });

    const teacher6Uid = await createStaff({
      email: 't.obi@lagosheritage.edu.ng',
      username: 'teacher.obi',
      fullName: 'Ms. Theresa Obi',
      phone: '+234 803 100 2010',
      roles: ['TEACHER'],
      staffCode: 'LHC-STF-010',
      department: 'Sciences & Numeracy',
      designation: 'Junior Science & Mathematics Teacher',
      category: 'TEACHING',
      qualification: 'B.Sc. (Ed.) Integrated Science',
      bio: 'Class mentor for Junior Secondary learners transitioning from primary numeracy.',
      isPublicLeadership: false,
      leadershipRank: 10,
    });

    // Family & Applicant Demo Users
    const guardian1Uid = await createPendingUser('folake.adeyemi@example.ng', 'parent.adeyemi', 'Mrs. Folake Adeyemi', '+234 802 555 0144', ['GUARDIAN']);
    const guardian2Uid = await createPendingUser('tunde.bamidele@example.ng', 'parent.bamidele', 'Mr. Tunde Bamidele', '+234 802 555 0199', ['GUARDIAN']);
    const student1Uid = await createPendingUser('tobi.adeyemi@student.lagosheritage.edu.ng', 'LHC/2024/0104', 'Tobi Adeyemi', '+234 802 555 0145', ['STUDENT']);
    const applicant1Uid = await createPendingUser('chinedu.parent@example.ng', 'applicant.demo', 'Mr. Emeka Eze', '+234 809 331 8820', ['APPLICANT']);

    // Class Arms (12 arms across JSS1–SS3 with assigned Class Teachers)
    const armTeacherRotation: Record<string, number> = {
      JSS1A: teacher6Uid,
      JSS1B: teacher2Uid,
      JSS2A: teacher2Uid,
      JSS2B: teacher6Uid,
      JSS3A: teacher4Uid,
      JSS3B: teacher5Uid,
      SS1A: teacher1Uid,
      SS1B: teacher3Uid,
      SS2A: teacher1Uid,
      SS2B: teacher5Uid,
      SS3A: teacher3Uid,
      SS3B: teacher4Uid,
    };

    const armIds = new Map<string, number>();
    for (const [code, cid] of classIds.entries()) {
      for (const arm of ['A', 'B']) {
        const key = `${code}${arm}`;
        const row = await tx.queryOne<{ id: number }>(
          'INSERT INTO class_arms (class_id, arm_name, capacity, class_teacher_user_id) VALUES ($1, $2, 32, $3) RETURNING id',
          [cid, arm, armTeacherRotation[key] ?? teacher1Uid]
        );
        armIds.set(key, Number(row!.id));
      }
    }

    // 6. Subjects & Teacher Assignments across Classes
    const subjectsData: Array<[string, string, string, 'JUNIOR' | 'SENIOR' | 'ALL']> = [
      ['MTH', 'Mathematics', 'Sciences & Numeracy', 'ALL'],
      ['ENG', 'English Language', 'Languages & Humanities', 'ALL'],
      ['BSC', 'Basic Science & Technology', 'Sciences & Numeracy', 'JUNIOR'],
      ['CIV', 'Civic Education', 'Humanities', 'ALL'],
      ['CSC', 'Computer Studies & ICT', 'Computing', 'ALL'],
      ['PHY', 'Physics', 'Sciences & Numeracy', 'SENIOR'],
      ['CHM', 'Chemistry', 'Sciences & Numeracy', 'SENIOR'],
      ['BIO', 'Biology', 'Sciences & Numeracy', 'SENIOR'],
      ['ECO', 'Economics', 'Social Sciences', 'SENIOR'],
      ['LIT', 'Literature in English', 'Languages & Humanities', 'ALL'],
    ];
    const subjIds = new Map<string, number>();
    for (const [code, name, dept, scope] of subjectsData) {
      const row = await tx.queryOne<{ id: number }>(
        'INSERT INTO subjects (code, name, department, level_scope) VALUES ($1, $2, $3, $4) RETURNING id',
        [code, name, dept, scope]
      );
      subjIds.set(code, Number(row!.id));
    }

    const teacherMappings: Array<[number, string, string]> = [
      [teacher1Uid, 'SS1A', 'MTH'],
      [teacher1Uid, 'SS1A', 'PHY'],
      [teacher1Uid, 'SS2A', 'PHY'],
      [teacher1Uid, 'SS3A', 'MTH'],
      [teacher1Uid, 'JSS2A', 'MTH'],
      [teacher2Uid, 'SS1A', 'ENG'],
      [teacher2Uid, 'JSS2A', 'ENG'],
      [teacher2Uid, 'JSS1B', 'ENG'],
      [teacher2Uid, 'SS2B', 'LIT'],
      [teacher3Uid, 'SS1B', 'CHM'],
      [teacher3Uid, 'SS3A', 'BIO'],
      [teacher4Uid, 'JSS3A', 'CSC'],
      [teacher4Uid, 'SS3B', 'CSC'],
      [teacher5Uid, 'JSS3B', 'CIV'],
      [teacher5Uid, 'SS2B', 'ECO'],
      [teacher6Uid, 'JSS1A', 'BSC'],
      [teacher6Uid, 'JSS2B', 'MTH'],
    ];
    for (const [tUid, armKey, subjCode] of teacherMappings) {
      await tx.execute(
        'INSERT INTO teacher_assignments (teacher_user_id, class_arm_id, subject_id, academic_period_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING',
        [tUid, armIds.get(armKey)!, subjIds.get(subjCode)!, pCurr1]
      );
    }

    // 7. Assessment Components & Grading Scale
    const comp1 = (
      await tx.queryOne<{ id: number }>(
        'INSERT INTO assessment_components (name, code, max_score, sort_order, is_exam) VALUES ($1, $2, 15, 1, FALSE) RETURNING id',
        ['First C.A. Test', 'CA1']
      )
    )!.id;
    const comp2 = (
      await tx.queryOne<{ id: number }>(
        'INSERT INTO assessment_components (name, code, max_score, sort_order, is_exam) VALUES ($1, $2, 15, 2, FALSE) RETURNING id',
        ['Second C.A. Test', 'CA2']
      )
    )!.id;
    const comp3 = (
      await tx.queryOne<{ id: number }>(
        'INSERT INTO assessment_components (name, code, max_score, sort_order, is_exam) VALUES ($1, $2, 10, 3, FALSE) RETURNING id',
        ['Practical & Assignments', 'PRAC']
      )
    )!.id;
    const comp4 = (
      await tx.queryOne<{ id: number }>(
        'INSERT INTO assessment_components (name, code, max_score, sort_order, is_exam) VALUES ($1, $2, 60, 4, TRUE) RETURNING id',
        ['Term Examination', 'EXAM']
      )
    )!.id;

    const scales: Array<[string, number, number, string]> = [
      ['A1', 75, 100, 'Distinction'],
      ['B2', 70, 74.99, 'Very Good'],
      ['B3', 65, 69.99, 'Good'],
      ['C4', 60, 64.99, 'Credit'],
      ['C5', 55, 59.99, 'Credit'],
      ['C6', 50, 54.99, 'Credit'],
      ['D7', 45, 49.99, 'Pass'],
      ['E8', 40, 44.99, 'Pass'],
      ['F9', 0, 39.99, 'Needs Support'],
    ];
    for (const [grade, minS, maxS, remark] of scales) {
      await tx.execute(
        'INSERT INTO grading_scales (grade, min_score, max_score, remark) VALUES ($1, $2, $3, $4)',
        [grade, minS, maxS, remark]
      );
    }

    // 8. Populated Student Roster Across EVERY Class & Arm (24 clearly marked DEMO_SEED records)
    const defaultPinHash = hashPassword('2026');

    const insertStudent = async (params: {
      userId: number | null;
      admNo: string;
      firstName: string;
      lastName: string;
      middleName: string | null;
      dob: string;
      gender: 'Male' | 'Female';
      bloodGroup: string;
      address: string;
      admDate: string;
      armKey: string;
    }): Promise<number> => {
      const row = await tx.queryOne<{ id: number }>(
        `INSERT INTO students (
          user_id, admission_number, first_name, last_name, middle_name,
          date_of_birth, gender, blood_group, address, admission_date,
          academic_status, activation_pin_hash, activation_completed, record_origin
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'ACTIVE', $11, TRUE, 'DEMO_SEED')
        RETURNING id`,
        [
          params.userId,
          params.admNo,
          params.firstName,
          params.lastName,
          params.middleName,
          params.dob,
          params.gender,
          params.bloodGroup,
          params.address,
          params.admDate,
          defaultPinHash,
        ]
      );
      const sid = Number(row!.id);
      await tx.execute(
        `INSERT INTO student_enrollments (student_id, academic_period_id, class_arm_id, status)
         VALUES ($1, $2, $3, 'ENROLLED')`,
        [sid, pCurr1, armIds.get(params.armKey)!]
      );
      return sid;
    };

    // Flagship family students (Preserving LHC/2024/0104 & LHC/2025/0211 minor PIN login)
    const st1 = await insertStudent({
      userId: student1Uid,
      admNo: 'LHC/2024/0104',
      firstName: 'Tobi',
      lastName: 'Adeyemi',
      middleName: 'Olumide',
      dob: '2011-04-12',
      gender: 'Male',
      bloodGroup: 'O+',
      address: '22 Bourdillon Road, Ikoyi, Lagos',
      admDate: '2024-09-09',
      armKey: 'SS1A',
    });
    // Also give Tobi prior-term enrolment for historical report card
    await tx.execute(
      `INSERT INTO student_enrollments (student_id, academic_period_id, class_arm_id, status) VALUES ($1, $2, $3, 'COMPLETED')`,
      [st1, pPrev3, armIds.get('JSS3A')!]
    );

    const st2 = await insertStudent({
      userId: null, // Minor student without personal email (uses Admission Number + PIN '2026')
      admNo: 'LHC/2025/0211',
      firstName: 'Kemi',
      lastName: 'Adeyemi',
      middleName: 'Morayo',
      dob: '2013-08-23',
      gender: 'Female',
      bloodGroup: 'O+',
      address: '22 Bourdillon Road, Ikoyi, Lagos',
      admDate: '2025-09-08',
      armKey: 'JSS2A',
    });

    const rosterSeeds: Array<{
      admNo: string;
      firstName: string;
      lastName: string;
      dob: string;
      gender: 'Male' | 'Female';
      armKey: string;
      admDate: string;
    }> = [
      { admNo: 'LHC/2026/0301', firstName: 'Damilola', lastName: 'Bamidele', dob: '2014-03-19', gender: 'Female', armKey: 'JSS1A', admDate: '2026-09-14' },
      { admNo: 'LHC/2026/0302', firstName: 'Favour', lastName: 'Chukwu', dob: '2014-07-04', gender: 'Male', armKey: 'JSS1A', admDate: '2026-09-14' },
      { admNo: 'LHC/2026/0303', firstName: 'Zainab', lastName: 'Musa', dob: '2014-11-11', gender: 'Female', armKey: 'JSS1B', admDate: '2026-09-14' },
      { admNo: 'LHC/2026/0304', firstName: 'Ifeanyi', lastName: 'Nwachukwu', dob: '2014-01-25', gender: 'Male', armKey: 'JSS1B', admDate: '2026-09-14' },
      { admNo: 'LHC/2025/0212', firstName: 'Chisom', lastName: 'Eze', dob: '2013-05-14', gender: 'Female', armKey: 'JSS2A', admDate: '2025-09-08' },
      { admNo: 'LHC/2025/0213', firstName: 'Babatunde', lastName: 'Salami', dob: '2013-09-30', gender: 'Male', armKey: 'JSS2B', admDate: '2025-09-08' },
      { admNo: 'LHC/2025/0214', firstName: 'Aisha', lastName: 'Abdullahi', dob: '2013-02-18', gender: 'Female', armKey: 'JSS2B', admDate: '2025-09-08' },
      { admNo: 'LHC/2024/0105', firstName: 'Eniola', lastName: 'Coker', dob: '2012-06-08', gender: 'Female', armKey: 'JSS3A', admDate: '2024-09-09' },
      { admNo: 'LHC/2024/0106', firstName: 'Kelechi', lastName: 'Onyeka', dob: '2012-10-22', gender: 'Male', armKey: 'JSS3A', admDate: '2024-09-09' },
      { admNo: 'LHC/2024/0107', firstName: 'Hauwa', lastName: 'Suleiman', dob: '2012-04-03', gender: 'Female', armKey: 'JSS3B', admDate: '2024-09-09' },
      { admNo: 'LHC/2024/0108', firstName: 'Tomiwa', lastName: 'Fashola', dob: '2012-12-15', gender: 'Male', armKey: 'JSS3B', admDate: '2024-09-09' },
      { admNo: 'LHC/2024/0109', firstName: 'Nneka', lastName: 'Uche', dob: '2011-01-19', gender: 'Female', armKey: 'SS1A', admDate: '2024-09-09' },
      { admNo: 'LHC/2024/0110', firstName: 'Seyi', lastName: 'Adelabu', dob: '2011-08-29', gender: 'Male', armKey: 'SS1B', admDate: '2024-09-09' },
      { admNo: 'LHC/2024/0111', firstName: 'Mariam', lastName: 'Bello', dob: '2011-03-10', gender: 'Female', armKey: 'SS1B', admDate: '2024-09-09' },
      { admNo: 'LHC/2023/0054', firstName: 'Chidi', lastName: 'Okonkwo', dob: '2010-05-21', gender: 'Male', armKey: 'SS2A', admDate: '2023-09-11' },
      { admNo: 'LHC/2023/0055', firstName: 'Temilade', lastName: 'Ojo', dob: '2010-09-14', gender: 'Female', armKey: 'SS2A', admDate: '2023-09-11' },
      { admNo: 'LHC/2023/0056', firstName: 'Yusuf', lastName: 'Garba', dob: '2010-11-02', gender: 'Male', armKey: 'SS2B', admDate: '2023-09-11' },
      { admNo: 'LHC/2023/0057', firstName: 'Precious', lastName: 'Effiong', dob: '2010-02-27', gender: 'Female', armKey: 'SS2B', admDate: '2023-09-11' },
      { admNo: 'LHC/2022/0012', firstName: 'Moyosore', lastName: 'Akande', dob: '2009-06-17', gender: 'Female', armKey: 'SS3A', admDate: '2022-09-12' },
      { admNo: 'LHC/2022/0013', firstName: 'Obinna', lastName: 'Mba', dob: '2009-10-09', gender: 'Male', armKey: 'SS3A', admDate: '2022-09-12' },
      { admNo: 'LHC/2022/0014', firstName: 'Ruqayyah', lastName: 'Danladi', dob: '2009-04-28', gender: 'Female', armKey: 'SS3B', admDate: '2022-09-12' },
      { admNo: 'LHC/2022/0015', firstName: 'Ibukun', lastName: 'Fagbemi', dob: '2009-12-01', gender: 'Male', armKey: 'SS3B', admDate: '2022-09-12' },
    ];

    const extraStudentIds: number[] = [];
    for (const r of rosterSeeds) {
      const sid = await insertStudent({
        userId: null,
        admNo: r.admNo,
        firstName: r.firstName,
        lastName: r.lastName,
        middleName: null,
        dob: r.dob,
        gender: r.gender,
        bloodGroup: 'O+',
        address: 'Lekki / Victoria Island Corridor, Lagos',
        admDate: r.admDate,
        armKey: r.armKey,
      });
      extraStudentIds.push(sid);
    }

    // Guardians
    const g1 = (
      await tx.queryOne<{ id: number }>(
        `INSERT INTO guardians (user_id, occupation, address, alternate_phone, record_origin)
         VALUES ($1, 'Chartered Architect', '22 Bourdillon Road, Ikoyi, Lagos', '+234 803 771 2200', 'DEMO_SEED') RETURNING id`,
        [guardian1Uid]
      )
    )!.id;
    const g2 = (
      await tx.queryOne<{ id: number }>(
        `INSERT INTO guardians (user_id, occupation, address, alternate_phone, record_origin)
         VALUES ($1, 'Civil Engineer', '18 Chevron Drive, Lekki, Lagos', '+234 803 911 4500', 'DEMO_SEED') RETURNING id`,
        [guardian2Uid]
      )
    )!.id;

    await tx.execute(
      `INSERT INTO student_guardians (student_id, guardian_id, relationship_type, is_primary, is_financial_contact, is_academic_contact, can_view_results, verified_by_school)
       VALUES ($1, $2, 'Parent One', TRUE, TRUE, TRUE, TRUE, TRUE)`,
      [st1, g1]
    );
    await tx.execute(
      `INSERT INTO student_guardians (student_id, guardian_id, relationship_type, is_primary, is_financial_contact, is_academic_contact, can_view_results, verified_by_school)
       VALUES ($1, $2, 'Parent One', TRUE, TRUE, TRUE, TRUE, TRUE)`,
      [st2, g1]
    );
    await tx.execute(
      `INSERT INTO student_guardians (student_id, guardian_id, relationship_type, is_primary, is_financial_contact, is_academic_contact, can_view_results, verified_by_school)
       VALUES ($1, $2, 'Parent One', TRUE, TRUE, TRUE, TRUE, TRUE)`,
      [extraStudentIds[0], g2]
    );

    // 9. Published & Pending Results
    const rPub = (
      await tx.queryOne<{ id: number }>(
        `INSERT INTO results (
          student_id, academic_period_id, class_arm_id, status,
          class_teacher_remark, principal_remark, promotion_status,
          submitted_by_user_id, approved_by_user_id, published_at
        ) VALUES ($1, $2, $3, 'PUBLISHED', $4, $5, $6, $7, $8, NOW()) RETURNING id`,
        [
          st1,
          pPrev3,
          armIds.get('JSS3A')!,
          'Focused, articulate, and demonstrates commendable precision in mathematics and laboratory work.',
          'An exemplary scholarly standard. Promoted to SS 1 Science with distinction.',
          'PROMOTED TO SS 1',
          teacher1Uid,
          academicUid,
        ]
      )
    )!.id;

    const publishedScores: Array<[string, number, number, number, number, string]> = [
      ['MTH', 14, 13, 9, 52, 'Strong analytical command across algebra and geometry.'],
      ['ENG', 13, 12, 8, 49, 'Clear essay structure and expressive comprehension.'],
      ['BSC', 14, 14, 9, 50, 'Consistent curiosity in experimental investigations.'],
      ['CSC', 15, 13, 9, 53, 'Outstanding grasp of algorithmic logic and spreadsheets.'],
      ['CIV', 12, 13, 8, 45, 'Thoughtful participation in civic ethics discussions.'],
    ];

    const calcGrade = (total: number) => {
      const match = scales.find((s) => total >= s[1] && total <= s[2]);
      return match ? match[0] : 'F9';
    };

    for (const [sCode, c1, c2, c3, c4, rem] of publishedScores) {
      const tot = c1 + c2 + c3 + c4;
      const rsRow = await tx.queryOne<{ id: number }>(
        `INSERT INTO result_subjects (result_id, subject_id, total_score, grade, subject_remark, teacher_user_id, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'PUBLISHED') RETURNING id`,
        [rPub, subjIds.get(sCode)!, tot, calcGrade(tot), rem, teacher1Uid]
      );
      const rsId = Number(rsRow!.id);
      await tx.execute('INSERT INTO assessment_scores (result_subject_id, component_id, score) VALUES ($1, $2, $3)', [rsId, comp1, c1]);
      await tx.execute('INSERT INTO assessment_scores (result_subject_id, component_id, score) VALUES ($1, $2, $3)', [rsId, comp2, c2]);
      await tx.execute('INSERT INTO assessment_scores (result_subject_id, component_id, score) VALUES ($1, $2, $3)', [rsId, comp3, c3]);
      await tx.execute('INSERT INTO assessment_scores (result_subject_id, component_id, score) VALUES ($1, $2, $3)', [rsId, comp4, c4]);
    }

    const rSub = (
      await tx.queryOne<{ id: number }>(
        `INSERT INTO results (
          student_id, academic_period_id, class_arm_id, status, class_teacher_remark, submitted_by_user_id
        ) VALUES ($1, $2, $3, 'SUBMITTED', 'Steady progress across mid-term assessments.', $4) RETURNING id`,
        [st1, pCurr1, armIds.get('SS1A')!, teacher1Uid]
      )
    )!.id;
    const rsCurr = await tx.queryOne<{ id: number }>(
      `INSERT INTO result_subjects (result_id, subject_id, total_score, grade, subject_remark, teacher_user_id, status)
       VALUES ($1, $2, 82, 'A1', 'Consistently diligent in Physics practicals.', $3, 'SUBMITTED') RETURNING id`,
      [rSub, subjIds.get('PHY')!, teacher1Uid]
    );
    await tx.execute('INSERT INTO assessment_scores (result_subject_id, component_id, score) VALUES ($1, $2, 13)', [rsCurr!.id, comp1]);
    await tx.execute('INSERT INTO assessment_scores (result_subject_id, component_id, score) VALUES ($1, $2, 12)', [rsCurr!.id, comp2]);
    await tx.execute('INSERT INTO assessment_scores (result_subject_id, component_id, score) VALUES ($1, $2, 9)', [rsCurr!.id, comp3]);
    await tx.execute('INSERT INTO assessment_scores (result_subject_id, component_id, score) VALUES ($1, $2, 48)', [rsCurr!.id, comp4]);

    // 10. Timetables, Attendance & Assignments
    const ttEntries: Array<[string, string, number, string, number, string, string, string]> = [
      ['SS1A', 'MTH', teacher1Uid, 'Monday', 1, '08:00', '08:45', 'Room S101'],
      ['SS1A', 'PHY', teacher1Uid, 'Tuesday', 2, '08:50', '09:35', 'Physics Lab'],
      ['SS1A', 'ENG', teacher2Uid, 'Wednesday', 1, '08:00', '08:45', 'Room S101'],
      ['JSS2A', 'ENG', teacher2Uid, 'Monday', 2, '08:50', '09:35', 'Room J201'],
      ['JSS2A', 'MTH', teacher1Uid, 'Thursday', 3, '09:40', '10:25', 'Room J201'],
    ];
    for (const [armK, sCode, tUid, day, per, stT, endT, venue] of ttEntries) {
      await tx.execute(
        `INSERT INTO timetables (academic_period_id, class_arm_id, subject_id, teacher_user_id, day_of_week, period_number, start_time, end_time, venue)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [pCurr1, armIds.get(armK)!, subjIds.get(sCode)!, tUid, day, per, stT, endT, venue]
      );
    }

    const attEntries: Array<[number, string, string, 'PRESENT' | 'LATE' | 'ABSENT']> = [
      [st1, 'SS1A', '2026-12-01', 'PRESENT'],
      [st1, 'SS1A', '2026-12-02', 'PRESENT'],
      [st1, 'SS1A', '2026-12-03', 'LATE'],
      [st2, 'JSS2A', '2026-12-01', 'PRESENT'],
      [st2, 'JSS2A', '2026-12-02', 'PRESENT'],
    ];
    for (const [sid, armK, dt, status] of attEntries) {
      await tx.execute(
        `INSERT INTO attendance_records (student_id, class_arm_id, academic_period_id, attendance_date, status, recorded_by_user_id)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [sid, armIds.get(armK)!, pCurr1, dt, status, teacher1Uid]
      );
    }

    await tx.execute(
      `INSERT INTO assignments (class_arm_id, subject_id, academic_period_id, teacher_user_id, title, instructions, due_date, max_points)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 20)`,
      [
        armIds.get('SS1A')!,
        subjIds.get('PHY')!,
        pCurr1,
        teacher1Uid,
        'Pendulum Motion & Period Calculation Lab Report',
        'Measure 10 oscillations across 4 string lengths, plot T^2 against L, and state your experimental value for g.',
        '2026-12-15',
      ]
    );
    await tx.execute(
      `INSERT INTO assignments (class_arm_id, subject_id, academic_period_id, teacher_user_id, title, instructions, due_date, max_points)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 20)`,
      [
        armIds.get('JSS2A')!,
        subjIds.get('ENG')!,
        pCurr1,
        teacher2Uid,
        'Narrative Composition: A Day at the Lagos Heritage Science Fair',
        'Write 350 words focusing on vivid sensory detail and paragraph transitions.',
        '2026-12-14',
      ]
    );

    // 11. Fee Categories, Schedules, Obligations & Sample Verified Remita Receipt
    const catTuition = (
      await tx.queryOne<{ id: number }>(
        'INSERT INTO fee_categories (code, name, description) VALUES ($1, $2, $3) RETURNING id',
        ['TUITION', 'Termly Tuition Fee', 'Core academic instruction and laboratory access']
      )
    )!.id;
    const catDev = (
      await tx.queryOne<{ id: number }>(
        'INSERT INTO fee_categories (code, name, description) VALUES ($1, $2, $3) RETURNING id',
        ['DEVELOPMENT', 'Development & ICT Levy', 'Campus technology infrastructure and library resources']
      )
    )!.id;
    await tx.execute(
      'INSERT INTO fee_categories (code, name, description) VALUES ($1, $2, $3)',
      ['EXAM', 'External Examination Charge', 'BECE / WAEC / NECO registration and practical levy']
    );

    await tx.execute(
      'INSERT INTO fee_schedules (fee_category_id, class_id, academic_period_id, amount, due_date, allow_instalment) VALUES ($1, $2, $3, 185000, $4, TRUE)',
      [catTuition, classIds.get('SS1')!, pCurr1, '2026-10-15']
    );
    await tx.execute(
      'INSERT INTO fee_schedules (fee_category_id, class_id, academic_period_id, amount, due_date, allow_instalment) VALUES ($1, $2, $3, 165000, $4, TRUE)',
      [catTuition, classIds.get('JSS2')!, pCurr1, '2026-10-15']
    );

    const obTobiTuition = (
      await tx.queryOne<{ id: number }>(
        `INSERT INTO student_fee_obligations (student_id, fee_category_id, academic_session_id, academic_period_id, description, original_amount, amount_due, discount_amount, amount_paid, due_date, status)
         VALUES ($1, $2, $3, $4, '2026/2027 First Term Tuition (SS 1A)', 185000, 185000, 0, 185000, '2026-10-15', 'PAID') RETURNING id`,
        [st1, catTuition, s2, pCurr1]
      )
    )!.id;
    await tx.execute(
      `INSERT INTO student_fee_obligations (student_id, fee_category_id, academic_session_id, academic_period_id, description, original_amount, amount_due, discount_amount, amount_paid, due_date, status)
       VALUES ($1, $2, $3, $4, '2026/2027 First Term ICT & Lab Levy (SS 1A)', 45000, 45000, 0, 0, '2026-11-30', 'UNPAID')`,
      [st1, catDev, s2, pCurr1]
    );
    await tx.execute(
      `INSERT INTO student_fee_obligations (student_id, fee_category_id, academic_session_id, academic_period_id, description, original_amount, amount_due, discount_amount, amount_paid, due_date, status)
       VALUES ($1, $2, $3, $4, '2026/2027 First Term Tuition (JSS 2A)', 165000, 165000, 0, 90000, '2026-10-15', 'PARTIALLY_PAID')`,
      [st2, catTuition, s2, pCurr1]
    );

    const seedTx = (
      await tx.queryOne<{ id: number }>(
        `INSERT INTO payment_transactions (
          internal_ref, rrr, purpose_type, obligation_id, student_id, initiated_by_user_id,
          payment_category, amount, currency, gateway, payment_method, status, gateway_message, verified_at
        ) VALUES ('LHC-TX-20260918-001', '340298114502', 'STUDENT_FEE', $1, $2, $3, 'Termly Tuition Fee', 185000, 'NGN', 'REMITA', 'REMITA_ONLINE', 'VERIFIED', 'Approved (Verified Seed Settlement)', NOW())
        RETURNING id`,
        [obTobiTuition, st1, guardian1Uid]
      )
    )!.id;

    await tx.execute(
      `INSERT INTO receipts (receipt_number, transaction_id, student_id, payer_name, payment_category, amount, rrr, internal_ref)
       VALUES ('LHC-RCP-2026-00001', $1, $2, 'Mrs. Folake Adeyemi', 'Termly Tuition Fee', 185000, '340298114502', 'LHC-TX-20260918-001')`,
      [seedTx, st1]
    );

    // 12. Admission Period & Sample Applications
    const admPeriodId = (
      await tx.queryOne<{ id: number }>(
        `INSERT INTO admission_periods (title, session_id, application_fee, acceptance_fee, opens_on, closes_on, requirements_summary, is_open)
         VALUES ('2026/2027 Secondary Admissions Intake', $1, 15000, 50000, '2026-01-15', '2027-03-31',
                 'Birth Certificate, Previous School Transcript / Report Card, and Passport Photograph.', TRUE)
         RETURNING id`,
        [s2]
      )
    )!.id;

    const sampleAppId = (
      await tx.queryOne<{ id: number }>(
        `INSERT INTO admission_applications (
          application_ref, applicant_user_id, admission_period_id, intended_class_id,
          candidate_first_name, candidate_last_name, candidate_middle_name, date_of_birth, gender,
          previous_school, previous_class, home_address,
          guardian_name, guardian_relationship, guardian_email, guardian_phone, emergency_contact,
          academic_notes, status, application_fee_paid, acceptance_fee_paid, submitted_at, record_origin
        ) VALUES (
          'LHC-ADM-2026-0419', $1, $2, $3, 'Chinedu', 'Eze', 'Kelechi', '2014-02-19', 'Male',
          'Corona Primary School, Victoria Island', 'Primary 6', '18 Chevron Drive, Lekki, Lagos',
          'Mr. Emeka Eze', 'Father', 'chinedu.parent@example.ng', '+234 809 331 8820', '+234 803 442 1190',
          'Strong interest in Mathematics and Robotics club.', 'ACCEPTED', TRUE, TRUE, NOW(), 'DEMO_SEED'
        ) RETURNING id`,
        [applicant1Uid, admPeriodId, classIds.get('JSS1')!]
      )
    )!.id;

    const admFeeTx = (
      await tx.queryOne<{ id: number }>(
        `INSERT INTO payment_transactions (
          internal_ref, rrr, purpose_type, application_id, initiated_by_user_id,
          payment_category, amount, currency, gateway, payment_method, status, gateway_message, verified_at
        ) VALUES ('LHC-TX-20260920-002', '290184772109', 'ADMISSION_FEE', $1, $2, 'Admission Application Fee', 15000, 'NGN', 'REMITA', 'REMITA_ONLINE', 'VERIFIED', 'Approved', NOW())
        RETURNING id`,
        [sampleAppId, applicant1Uid]
      )
    )!.id;
    await tx.execute(
      `INSERT INTO receipts (receipt_number, transaction_id, student_id, payer_name, payment_category, amount, rrr, internal_ref)
       VALUES ('LHC-RCP-2026-00002', $1, NULL, 'Mr. Emeka Eze', 'Admission Application Fee', 15000, '290184772109', 'LHC-TX-20260920-002')`,
      [admFeeTx]
    );

    // 13. Announcements, Events, Genuine Stock Gallery & Public Documents
    const announcements: Array<[string, string, string, string, string]> = [
      [
        'First Term Continuous Assessment & Open Day Schedule',
        'Parent-Teacher consultation hours and mid-term academic review dates for Junior and Senior Secondary arms.',
        'Parents and guardians are invited to review mid-term Continuous Assessment notebooks and meet subject teachers on Friday, December 11, between 09:00 and 14:00 WAT. Appointments may also be coordinated directly through the Guardian Portal.',
        'Academic Calendar',
        'ALL',
      ],
      [
        '2026/2027 Entrance Assessment & Remita Portal Open',
        'Prospective families applying into JSS 1 – SS 2 may submit applications online and verify RRR fees automatically.',
        'The Admissions Office welcomes online applications for the 2026/2027 academic session. Application forms are generated dynamically after Remita RRR payment confirmation.',
        'Admissions',
        'PUBLIC',
      ],
      [
        'Senior Secondary Science Practicals & Safety Orientation',
        'Updated timetable for SS1–SS3 Physics, Chemistry, and Biology laboratory sessions.',
        'All Senior Secondary students must attend afternoon laboratory practicals in white lab coats. Apparatus checklists are published in the Student Portal under Assignments.',
        'Science Department',
        'STUDENTS',
      ],
    ];
    for (const [title, summary, body, cat, audience] of announcements) {
      await tx.execute(
        `INSERT INTO announcements (title, summary, body, category, audience, status, author_user_id)
         VALUES ($1, $2, $3, $4, $5, 'PUBLISHED', $6)`,
        [title, summary, body, cat, audience, adminUid]
      );
    }

    const events: Array<[string, string, string, string, string]> = [
      ['Parent-Teacher Academic Consultation Day', '2026-12-11', 'Main Assembly Hall & Classrooms', 'Academic', 'Termly review of student progress and subject teacher conferences.'],
      ['End-of-Term Carols & Founders Assembly', '2026-12-17', 'College Auditorium', 'Community', 'Whole-school closing ceremony ahead of the December recess.'],
      ['Second Term Resumption', '2027-01-11', 'Main Campus', 'Calendar', 'Boarding check-in on Sunday Jan 10; classes resume promptly at 07:45 WAT.'],
      ['Annual Inter-House Athletics Meet', '2027-02-19', 'Heritage Sports Complex', 'Sports', 'Track and field finals across all four school houses.'],
    ];
    for (const [title, date, loc, cat, desc] of events) {
      await tx.execute(
        `INSERT INTO events (title, event_date, location, category, description, status)
         VALUES ($1, $2, $3, $4, $5, 'PUBLISHED')`,
        [title, date, loc, cat, desc]
      );
    }

    const albums: Array<[string, string, string, string, Array<[string, string]>]> = [
      [
        'Secondary Learning & Classroom Life',
        'Classrooms',
        'Secondary classroom collaboration, guided seminars, and peer study sessions.',
        IMG_CLASS_STUDENTS,
        [
          [IMG_CLASS_STUDENTS, 'Secondary students reviewing study materials with an instructor.'],
          [IMG_CLASS_DISCUSSION, 'Small-group classroom inquiry and peer discussion session.'],
          [IMG_CLASS_INTERIOR, 'Prepared classroom desks and chalkboard instructional environment.'],
        ],
      ],
      [
        'Laboratories, Reading & Computing Facilities',
        'STEM & Library',
        'School science laboratories, quiet reading hall, and computing workstations.',
        IMG_LAB,
        [
          [IMG_LAB, 'Laboratory microscopy and analytical benchwork apparatus.'],
          [IMG_LIB, 'Reading tables and archival timber reference study hall.'],
          [IMG_ICT, 'Structured desktop workstation row in an instructional ICT lab.'],
        ],
      ],
      [
        'Campus Grounds & Athletics',
        'Campus & Sports',
        'Campus architectural walkways and track-and-field athletics facilities.',
        IMG_SPORTS,
        [
          [IMG_CAMPUS, 'Covered secondary campus colonnade and green quadrangle.'],
          [IMG_ARCH, 'Multi-storey secondary academic wing courtyard.'],
          [IMG_SPORTS, 'All-weather 400m athletics running track lanes and pitch.'],
        ],
      ],
    ];
    for (const [title, cat, desc, cover, photos] of albums) {
      const albRow = await tx.queryOne<{ id: number }>(
        `INSERT INTO gallery_albums (title, category, description, cover_image, status)
         VALUES ($1, $2, $3, $4, 'PUBLISHED') RETURNING id`,
        [title, cat, desc, cover]
      );
      let idx = 1;
      for (const [url, caption] of photos) {
        await tx.execute(
          'INSERT INTO gallery_photos (album_id, image_url, caption, sort_order) VALUES ($1, $2, $3, $4)',
          [albRow!.id, url, caption, idx++]
        );
      }
    }

    const docs: Array<[string, string, string, string]> = [
      ['2026/2027 School Prospectus & Curriculum Guide', 'Admissions', 'Overview of Junior & Senior Secondary tracks, subject clusters, and school ethos.', 'prospectus'],
      ['2026/2027 Academic Term Calendar', 'Calendar', 'Official term resumption dates, examination weeks, and public holidays.', 'calendar'],
      ['Child Safeguarding & NDPA 2023 Data Notice', 'Governance', 'How Lagos Heritage College protects student records and minor privacy.', 'safeguarding'],
    ];
    for (const [title, cat, desc, slug] of docs) {
      await tx.execute(
        `INSERT INTO public_documents (title, category, description, file_type, doc_slug, status)
         VALUES ($1, $2, $3, 'PDF', $4, 'PUBLISHED')`,
        [title, cat, desc, slug]
      );
    }

    await tx.execute(
      `INSERT INTO notifications (user_id, title, message, category)
       VALUES ($1, 'First Term Result Moderation Open', 'SS 1A Physics scores have been submitted by Mr. Okafor for review.', 'ACADEMICS')`,
      [academicUid]
    );
    await tx.execute(
      `INSERT INTO notifications (user_id, title, message, category)
       VALUES ($1, 'Remita Fee Balance Notice', 'A balance of NGN 75,000 remains on JSS 2A First Term Tuition for Kemi Adeyemi.', 'FINANCE')`,
      [guardian1Uid]
    );
  });
}
