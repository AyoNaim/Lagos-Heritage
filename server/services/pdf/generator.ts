import PDFDocument from 'pdfkit';
import { db } from '../../db/supabase.ts';

function collectPdfBuffer(
  buildFn: (doc: PDFKit.PDFDocument) => void,
  options?: { layout?: 'portrait' | 'landscape'; margin?: number }
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      layout: options?.layout ?? 'portrait',
      margin: options?.margin ?? 48,
    });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    buildFn(doc);
    doc.end();
  });
}

interface SchoolHeaderInfo {
  school_name: string;
  motto: string;
  address: string;
  city: string;
  phone: string;
  email: string;
  mission?: string;
  vision?: string;
  philosophy?: string;
  academic_period_label?: string;
}

function drawSchoolHeader(doc: PDFKit.PDFDocument, school: SchoolHeaderInfo, subtitle: string) {
  doc.rect(48, 44, doc.page.width - 96, 68).fill('#14532D');
  doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(16).text(school.school_name.toUpperCase(), 64, 58);
  doc.font('Helvetica').fontSize(9).fillColor('#E7E5E4').text(`${school.motto}  |  ${school.address}, ${school.city}`, 64, 79);
  doc.text(`${school.phone}  |  ${school.email}`, 64, 93);

  doc.fillColor('#1C1917').font('Helvetica-Bold').fontSize(13).text(subtitle, 48, 128);
  doc.moveTo(48, 148).lineTo(doc.page.width - 48, 148).strokeColor('#D6D3D1').stroke();
  doc.y = 160;
}

export async function generateReportCardPdf(resultId: number): Promise<Buffer> {
  const school = await db.queryOne<SchoolHeaderInfo>('SELECT * FROM school_settings WHERE id = 1');
  if (!school) throw new Error('School profile settings missing.');

  const result = await db.queryOne<Record<string, unknown>>(
    `SELECT r.*, s.admission_number, s.first_name, s.last_name, s.middle_name, s.gender, s.date_of_birth,
            ap.name as period_name, ac.name as session_name,
            c.name as class_name, ca.arm_name
     FROM results r
     JOIN students s ON s.id = r.student_id
     JOIN academic_periods ap ON ap.id = r.academic_period_id
     JOIN academic_sessions ac ON ac.id = ap.session_id
     JOIN class_arms ca ON ca.id = r.class_arm_id
     JOIN classes c ON c.id = ca.class_id
     WHERE r.id = $1 AND r.status IN ('PUBLISHED', 'LOCKED')`,
    [resultId]
  );

  if (!result) throw new Error('Published report card not found.');

  const [subjects, components, attSummary] = await Promise.all([
    db.query<Record<string, unknown>>(
      `SELECT rs.*, sub.name as subject_name, sub.code as subject_code
       FROM result_subjects rs
       JOIN subjects sub ON sub.id = rs.subject_id
       WHERE rs.result_id = $1
       ORDER BY sub.name ASC`,
      [resultId]
    ),
    db.query<{ id: number; code: string; name: string; max_score: number }>(
      'SELECT id, code, name, max_score FROM assessment_components WHERE is_active = TRUE ORDER BY sort_order ASC'
    ),
    db.queryOne<{ present_days: number; late_days: number; absent_days: number; total_days: number }>(
      `SELECT
         SUM(CASE WHEN status = 'PRESENT' THEN 1 ELSE 0 END)::INTEGER as present_days,
         SUM(CASE WHEN status = 'LATE' THEN 1 ELSE 0 END)::INTEGER as late_days,
         SUM(CASE WHEN status = 'ABSENT' THEN 1 ELSE 0 END)::INTEGER as absent_days,
         COUNT(*)::INTEGER as total_days
       FROM attendance_records WHERE student_id = $1 AND academic_period_id = $2`,
      [Number(result.student_id), Number(result.academic_period_id)]
    ),
  ]);

  const subjectIds = subjects.map((s) => Number(s.id));
  const allScores = subjectIds.length > 0
    ? await db.query<{ result_subject_id: number; component_id: number; score: number }>(
        'SELECT result_subject_id, component_id, score FROM assessment_scores WHERE result_subject_id = ANY($1::bigint[])',
        [subjectIds]
      )
    : [];

  const scoreBySubj = new Map<number, Map<number, number>>();
  for (const sc of allScores) {
    const rsid = Number(sc.result_subject_id);
    if (!scoreBySubj.has(rsid)) scoreBySubj.set(rsid, new Map());
    scoreBySubj.get(rsid)!.set(Number(sc.component_id), Number(sc.score));
  }

  return collectPdfBuffer((doc) => {
    drawSchoolHeader(doc, school, `OFFICIAL ACADEMIC REPORT CARD — ${String(result.session_name)} (${String(result.period_name)})`);

    const fullName = [result.first_name, result.middle_name, result.last_name].filter(Boolean).join(' ');
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#1C1917');
    doc.text(`Student Name: ${fullName}`, 48, doc.y);
    doc.font('Helvetica').text(
      `Admission No: ${String(result.admission_number)}   |   Class: ${String(result.class_name)} ${String(result.arm_name)}   |   Gender: ${String(result.gender)}`,
      48,
      doc.y + 4
    );
    doc.text(
      `Attendance: ${attSummary?.present_days || 0} Present · ${attSummary?.late_days || 0} Late · ${attSummary?.absent_days || 0} Absent (out of ${attSummary?.total_days || 0} recorded days)`,
      48,
      doc.y + 4
    );

    doc.moveDown(1.2);
    let y = doc.y;

    doc.rect(48, y, doc.page.width - 96, 22).fill('#F5F5F4');
    doc.fillColor('#1C1917').font('Helvetica-Bold').fontSize(8.5);
    doc.text('SUBJECT', 54, y + 7, { width: 145 });
    let x = 205;
    for (const c of components) {
      doc.text(`${c.code} (${c.max_score})`, x, y + 7, { width: 52, align: 'right' });
      x += 54;
    }
    doc.text('TOTAL', x, y + 7, { width: 42, align: 'right' });
    doc.text('GRADE', x + 46, y + 7, { width: 42, align: 'center' });
    y += 24;

    let grandTotal = 0;
    for (const subj of subjects) {
      const scoreMap = scoreBySubj.get(Number(subj.id)) || new Map<number, number>();
      doc.font('Helvetica').fontSize(9).fillColor('#1C1917');
      doc.text(String(subj.subject_name), 54, y + 5, { width: 145 });
      let sx = 205;
      for (const c of components) {
        const val = scoreMap.get(Number(c.id));
        doc.text(val !== undefined ? String(val) : '-', sx, y + 5, { width: 52, align: 'right' });
        sx += 54;
      }
      doc.font('Helvetica-Bold').text(String(subj.total_score), sx, y + 5, { width: 42, align: 'right' });
      doc.text(String(subj.grade), sx + 46, y + 5, { width: 42, align: 'center' });
      grandTotal += Number(subj.total_score || 0);

      doc.moveTo(48, y + 20).lineTo(doc.page.width - 48, y + 20).strokeColor('#E7E5E4').stroke();
      y += 22;
    }

    const avg = subjects.length > 0 ? (grandTotal / subjects.length).toFixed(1) : '0.0';
    y += 12;
    doc.font('Helvetica-Bold').fontSize(10).text(`Overall Average: ${avg}%   |   Subjects Recorded: ${subjects.length}`, 48, y);
    if (result.promotion_status) {
      doc.text(`Promotion / Academic Standing: ${String(result.promotion_status)}`, 48, y + 16);
      y += 18;
    }

    y += 24;
    doc.font('Helvetica-Bold').fontSize(9).text('Class Teacher Remarks:', 48, y);
    doc.font('Helvetica').text(String(result.class_teacher_remark || 'Satisfactory conduct.'), 48, y + 12, { width: 495 });
    y += 38;
    doc.font('Helvetica-Bold').text('Principal / Academic Approval Remarks:', 48, y);
    doc.font('Helvetica').text(String(result.principal_remark || 'Approved for term publication.'), 48, y + 12, { width: 495 });

    y += 48;
    doc.moveTo(48, y).lineTo(220, y).strokeColor('#78716C').stroke();
    doc.fontSize(8).fillColor('#57534E').text('Verified Academic Office Signature', 48, y + 6);
    doc.text(`Published: ${String(result.published_at || new Date().toISOString())}`, 320, y + 6, { align: 'right', width: 225 });
  });
}

export async function generateReceiptPdf(receiptId: number): Promise<Buffer> {
  const school = await db.queryOne<SchoolHeaderInfo>('SELECT * FROM school_settings WHERE id = 1');
  if (!school) throw new Error('School profile settings missing.');

  const receipt = await db.queryOne<Record<string, unknown>>(
    `SELECT rc.*,
            s.admission_number, s.first_name, s.last_name,
            aa.application_ref, aa.candidate_first_name, aa.candidate_last_name,
            inv.invoice_number,
            vp.payment_date::TEXT as verified_payment_date,
            vp.verification_source
     FROM receipts rc
     LEFT JOIN students s ON s.id = rc.student_id
     LEFT JOIN admission_applications aa ON aa.id = rc.applicant_id
     LEFT JOIN invoices inv ON inv.id = rc.invoice_id
     LEFT JOIN verified_payments vp ON vp.id = rc.verified_payment_id
     WHERE rc.id = $1`,
    [receiptId]
  );

  if (!receipt) throw new Error('Official receipt not found.');

  const recordIdentity = receipt.admission_number
    ? `${String(receipt.first_name)} ${String(receipt.last_name)} (${String(receipt.admission_number)})`
    : receipt.application_ref
      ? `${String(receipt.candidate_first_name || '')} ${String(receipt.candidate_last_name || '')} (${String(receipt.application_ref)})`
      : String(receipt.payer_name || 'Applicant / Student');

  return collectPdfBuffer((doc) => {
    drawSchoolHeader(doc, school, 'OFFICIAL VERIFIED PAYMENT RECEIPT');
    const yStart = doc.y + 6;
    doc.rect(48, yStart, doc.page.width - 96, 276).strokeColor('#D6D3D1').stroke();

    const rows: Array<[string, string]> = [
      ['Receipt Number', String(receipt.receipt_number)],
      ['Invoice Number', String(receipt.invoice_number || 'Direct Settlement')],
      ['Remita Retrieval Reference (RRR)', String(receipt.rrr || 'N/A (Manual Bursary Confirmation)')],
      ['Internal Transaction Ref', String(receipt.internal_ref)],
      ['Student / Applicant Record', recordIdentity.trim()],
      ['Payer Name', String(receipt.payer_name)],
      ['Fee Category', String(receipt.payment_category)],
      ['Academic Period / Cycle', String(receipt.academic_period_label || 'Active Session')],
      ['Payment Channel & Status', `${String(receipt.payment_channel || 'REMITA')} · ${String(receipt.payment_status || 'VERIFIED')}`],
      ['Amount Verified Received', `NGN ${Number(receipt.amount).toLocaleString('en-NG', { minimumFractionDigits: 2 })}`],
      ['Payment Date', String(receipt.verified_payment_date || receipt.issued_at)],
      ['Receipt Issue Date (UTC)', String(receipt.issued_at)],
    ];

    let y = yStart + 16;
    for (const [label, value] of rows) {
      doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#57534E').text(label, 64, y, { width: 195 });
      doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#1C1917').text(value, 265, y, { width: 265 });
      y += 21;
    }

    doc.font('Helvetica').fontSize(8.5).fillColor('#57534E').text(
      'This official receipt was generated exclusively after independent server verification in the institutional financial ledger.',
      48,
      yStart + 294,
      { width: doc.page.width - 96 }
    );
  });
}

export async function generateInvoicePdf(invoiceId: number): Promise<Buffer> {
  const school = await db.queryOne<SchoolHeaderInfo>('SELECT * FROM school_settings WHERE id = 1');
  if (!school) throw new Error('School profile settings missing.');

  const inv = await db.queryOne<Record<string, unknown>>(
    `SELECT inv.*,
            inv.subtotal::FLOAT8 as subtotal_num,
            inv.discount::FLOAT8 as discount_num,
            inv.adjustment_amount::FLOAT8 as adj_num,
            inv.total_amount::FLOAT8 as total_num,
            inv.amount_paid::FLOAT8 as paid_num,
            s.admission_number, s.first_name, s.last_name,
            aa.application_ref, aa.candidate_first_name, aa.candidate_last_name,
            ac.name as session_name,
            ap.name as term_name
     FROM invoices inv
     LEFT JOIN students s ON s.id = inv.student_id
     LEFT JOIN admission_applications aa ON aa.id = inv.applicant_id
     LEFT JOIN academic_sessions ac ON ac.id = inv.academic_session_id
     LEFT JOIN academic_periods ap ON ap.id = inv.academic_period_id
     WHERE inv.id = $1`,
    [invoiceId]
  );
  if (!inv) throw new Error('Invoice not found.');

  const activeAttempt = await db.queryOne<{
    remita_rrr: string | null;
    internal_transaction_reference: string;
    status: string;
  }>(
    `SELECT COALESCE(pa.remita_rrr, pt.rrr) as remita_rrr,
            pa.internal_transaction_reference,
            pa.status
     FROM payment_attempts pa
     LEFT JOIN payment_transactions pt ON pt.id = pa.transaction_id
     WHERE pa.invoice_id = $1
     ORDER BY (COALESCE(pa.remita_rrr, pt.rrr) IS NOT NULL) DESC, pa.created_at DESC
     LIMIT 1`,
    [invoiceId]
  );

  const subtotal = Number(inv.subtotal_num || 0);
  const discount = Number(inv.discount_num || 0);
  const adj = Number(inv.adj_num || 0);
  const total = Number(inv.total_num || 0);
  const paid = Number(inv.paid_num || 0);
  const balance = Math.max(0, total - paid);

  const subjectName = inv.admission_number
    ? `${String(inv.first_name)} ${String(inv.last_name)} (${String(inv.admission_number)})`
    : inv.application_ref
      ? `${String(inv.candidate_first_name || '')} ${String(inv.candidate_last_name || '')} (${String(inv.application_ref)})`
      : String(inv.payer_name);

  return collectPdfBuffer((doc) => {
    drawSchoolHeader(doc, school, `OFFICIAL SCHOOL FEE INVOICE — ${String(inv.invoice_number)}`);

    const rows: Array<[string, string]> = [
      ['Invoice Number', String(inv.invoice_number)],
      ['Invoice Status', String(inv.status)],
      ['Student / Applicant', subjectName],
      ['Payer', String(inv.payer_name)],
      ['Fee Category', String(inv.fee_category)],
      ['Description', String(inv.description)],
      ['Academic Session / Term', [inv.session_name, inv.term_name].filter(Boolean).join(' — ') || 'Admissions Cycle'],
      ['Currency', String(inv.currency || 'NGN')],
      ['Issue Date (UTC)', String(inv.issued_at).slice(0, 10)],
      ['Due Date (UTC)', String(inv.due_at).slice(0, 10)],
      ['Active Remita RRR', activeAttempt?.remita_rrr ? `${activeAttempt.remita_rrr} (${activeAttempt.status})` : 'Not generated yet'],
      ...(activeAttempt?.internal_transaction_reference
        ? [['Transaction Reference', `${activeAttempt.internal_transaction_reference} (${activeAttempt.status})`] as [string, string]]
        : []),
    ];

    let y = doc.y + 4;
    for (const [k, v] of rows) {
      doc.font('Helvetica-Bold').fontSize(9).fillColor('#57534E').text(k, 48, y, { width: 175 });
      doc.font('Helvetica').fontSize(9.5).fillColor('#1C1917').text(v, 230, y, { width: 315 });
      y += 20;
    }

    y += 10;
    doc.rect(48, y, doc.page.width - 96, 118).fill('#F5F2EB').strokeColor('#C8C4BA').stroke();
    const moneyRows: Array<[string, number, boolean?]> = [
      ['Original Subtotal', subtotal],
      ['Applied Discounts / Scholarships', -discount],
      ['Audited Adjustments', adj],
      ['Total Invoice Payable', total, true],
      ['Verified Amount Paid', paid],
      ['Outstanding Balance Due', balance, true],
    ];

    let my = y + 12;
    for (const [label, amt, bold] of moneyRows) {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9.5).fillColor('#1C1917').text(label, 64, my, { width: 250 });
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').text(
        `NGN ${amt.toLocaleString('en-NG', { minimumFractionDigits: 2 })}`,
        330,
        my,
        { width: 200, align: 'right' }
      );
      my += 17;
    }

    doc.font('Helvetica').fontSize(8.5).fillColor('#57534E').text(
      balance > 0
        ? 'Payment Instructions: Sign in to your Lagos Heritage College portal to generate or copy your Remita Retrieval Reference (RRR), pay through any Nigerian bank branch, internet banking, card, or USSD, and verify payment confirmation directly in the portal.'
        : 'This invoice is fully settled. Download your Official Verified Payment Receipt from the portal finance ledger.',
      48,
      y + 134,
      { width: doc.page.width - 96 }
    );
  });
}

export async function generateAdmissionFormPdf(applicationId: number): Promise<Buffer> {
  const school = await db.queryOne<SchoolHeaderInfo>('SELECT * FROM school_settings WHERE id = 1');
  if (!school) throw new Error('School profile settings missing.');

  const app = await db.queryOne<Record<string, unknown>>(
    `SELECT a.*, c.name as intended_class_name, ap.title as period_title
     FROM admission_applications a
     JOIN classes c ON c.id = a.intended_class_id
     JOIN admission_periods ap ON ap.id = a.admission_period_id
     WHERE a.id = $1`,
    [applicationId]
  );

  if (!app) throw new Error('Application not found.');
  if (!app.application_fee_paid) {
    throw new Error('Application fee must be verified server-side before downloading the official admission form.');
  }

  return collectPdfBuffer((doc) => {
    drawSchoolHeader(doc, school, `ADMISSION APPLICATION FORM — ${String(app.application_ref)}`);
    const pairs: Array<[string, string]> = [
      ['Admission Cycle', String(app.period_title)],
      ['Current Status', String(app.status)],
      ['Candidate Full Name', [app.candidate_first_name, app.candidate_middle_name, app.candidate_last_name].filter(Boolean).join(' ')],
      ['Date of Birth / Gender', `${String(app.date_of_birth)}  |  ${String(app.gender)}`],
      ['Intended Entry Class', String(app.intended_class_name)],
      ['Previous School & Class', `${String(app.previous_school)} (${String(app.previous_class)})`],
      ['Home Address', String(app.home_address)],
      ['Parent / Guardian', `${String(app.guardian_name)} (${String(app.guardian_relationship)})`],
      ['Guardian Contact', `${String(app.guardian_email)}  |  ${String(app.guardian_phone)}`],
      ['Emergency Contact', String(app.emergency_contact)],
      ['Fee Payment Status', 'VERIFIED PAID VIA REMITA'],
    ];
    let y = doc.y + 8;
    for (const [k, v] of pairs) {
      doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#57534E').text(k, 48, y, { width: 170 });
      doc.font('Helvetica').fontSize(10).fillColor('#1C1917').text(v, 224, y, { width: 320 });
      y += 22;
    }
    if (app.academic_notes) {
      doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#57534E').text('Academic & Extracurricular Notes:', 48, y + 8);
      doc.font('Helvetica').fontSize(9.5).fillColor('#1C1917').text(String(app.academic_notes), 48, y + 24, { width: 495 });
    }
  });
}

export async function generateProspectusPdf(slug: string): Promise<Buffer> {
  const school = await db.queryOne<SchoolHeaderInfo>('SELECT * FROM school_settings WHERE id = 1');
  if (!school) throw new Error('School profile settings missing.');

  const [periods, calendarRows] = await Promise.all([
    db.query<Record<string, unknown>>('SELECT * FROM admission_periods WHERE is_open = TRUE ORDER BY id ASC'),
    db.query<Record<string, string>>(
      `SELECT ap.name, ap.starts_on::TEXT as starts_on, ap.ends_on::TEXT as ends_on, s.name as session_name
       FROM academic_periods ap JOIN academic_sessions s ON s.id = ap.session_id
       ORDER BY s.name DESC, ap.sequence_order ASC LIMIT 6`
    ),
  ]);

  return collectPdfBuffer((doc) => {
    const titleMap: Record<string, string> = {
      prospectus: 'ADMISSIONS PROSPECTUS & CURRICULUM GUIDE',
      calendar: '2026/2027 ACADEMIC CALENDAR & TERM DATES',
      safeguarding: 'SAFEGUARDING, CHILD WELFARE & NDPA 2023 NOTICE',
    };
    drawSchoolHeader(doc, school, titleMap[slug] || 'OFFICIAL INSTITUTIONAL DOCUMENT');

    doc.font('Helvetica-Bold').fontSize(11).fillColor('#1C1917').text('Institutional Profile');
    doc.font('Helvetica').fontSize(9.5).moveDown(0.3).text(
      `${school.mission || ''}\n\n${school.vision || ''}\n\nEducational Philosophy: ${school.philosophy || ''}`,
      { width: 495 }
    );
    doc.moveDown(1);

    if (slug === 'safeguarding') {
      doc.font('Helvetica-Bold').fontSize(11).text('Nigeria Data Protection Act 2023 & Child Data Governance');
      doc.font('Helvetica').fontSize(9.5).moveDown(0.3).text(
        'Student academic, health, and guardian records are processed strictly under verified institutional lawful basis and parental consent provisions (including Section 31 of the Nigeria Data Protection Act 2023). Uploaded identity documents are stored in private access-controlled storage and delivered exclusively via short-lived signed downloads.',
        { width: 495 }
      );
    } else if (slug === 'calendar') {
      doc.font('Helvetica-Bold').fontSize(11).text(`Configured Academic Schedule (${school.academic_period_label || 'Term'} Structure)`);
      doc.moveDown(0.4);
      for (const r of calendarRows) {
        doc.font('Helvetica').fontSize(9.5).text(`${r.session_name} — ${r.name}: ${r.starts_on} to ${r.ends_on}`);
      }
    } else {
      doc.font('Helvetica-Bold').fontSize(11).text('Active Admission Offerings');
      doc.moveDown(0.4);
      for (const p of periods) {
        doc.font('Helvetica').fontSize(9.5).text(
          `${String(p.title)} (Open ${String(p.opens_on)} – ${String(p.closes_on)}) | Application Fee: NGN ${Number(p.application_fee).toLocaleString('en-NG')}`
        );
        doc.text(`Requirements: ${String(p.requirements_summary)}`, { width: 495 });
        doc.moveDown(0.5);
      }
    }
  });
}

export async function generateTimetablePdf(params: {
  mode: 'TEACHER' | 'CLASS_ARM';
  targetId: number;
  periodId?: number;
}): Promise<Buffer> {
  const school = await db.queryOne<SchoolHeaderInfo>('SELECT * FROM school_settings WHERE id = 1');
  if (!school) throw new Error('School profile settings missing.');

  const period = params.periodId
    ? await db.queryOne<{ id: number; name: string; session_name: string }>(
        `SELECT ap.id, ap.name, s.name as session_name
         FROM academic_periods ap JOIN academic_sessions s ON s.id = ap.session_id
         WHERE ap.id = $1`,
        [params.periodId]
      )
    : await db.queryOne<{ id: number; name: string; session_name: string }>(
        `SELECT ap.id, ap.name, s.name as session_name
         FROM academic_periods ap JOIN academic_sessions s ON s.id = ap.session_id
         WHERE ap.is_active = TRUE LIMIT 1`
      );
  if (!period) throw new Error('Active academic period not found.');

  let subtitle = '';
  let contextLine = '';
  let slots: Array<Record<string, unknown>> = [];

  if (params.mode === 'TEACHER') {
    const teacher = await db.queryOne<{ full_name: string; staff_code: string | null; department: string | null }>(
      `SELECT u.full_name, sp.staff_code, sp.department
       FROM users u
       LEFT JOIN staff_profiles sp ON sp.user_id = u.id
       WHERE u.id = $1`,
      [params.targetId]
    );
    if (!teacher) throw new Error('Teacher profile not found.');

    subtitle = `TEACHER WEEKLY TIMETABLE — ${String(period.session_name)} (${String(period.name)})`;
    contextLine = `Teacher: ${teacher.full_name}  |  Staff Code: ${teacher.staff_code || 'N/A'}  |  Department: ${teacher.department || 'Teaching'}`;
    slots = await db.query<Record<string, unknown>>(
      `SELECT t.*, sub.name as subject_name, sub.code as subject_code,
              c.name as class_name, ca.arm_name, u.full_name as teacher_name
       FROM timetables t
       JOIN subjects sub ON sub.id = t.subject_id
       JOIN class_arms ca ON ca.id = t.class_arm_id
       JOIN classes c ON c.id = ca.class_id
       JOIN users u ON u.id = t.teacher_user_id
       WHERE t.teacher_user_id = $1 AND t.academic_period_id = $2
       ORDER BY t.period_number ASC, t.day_of_week ASC`,
      [params.targetId, Number(period.id)]
    );
  } else {
    const arm = await db.queryOne<{ class_name: string; arm_name: string; form_teacher: string | null }>(
      `SELECT c.name as class_name, ca.arm_name, u.full_name as form_teacher
       FROM class_arms ca
       JOIN classes c ON c.id = ca.class_id
       LEFT JOIN users u ON u.id = ca.class_teacher_user_id
       WHERE ca.id = $1`,
      [params.targetId]
    );
    if (!arm) throw new Error('Class arm not found.');

    subtitle = `CLASS TIMETABLE — ${arm.class_name} ${arm.arm_name} (${String(period.session_name)}, ${String(period.name)})`;
    contextLine = `Class Arm: ${arm.class_name} ${arm.arm_name}  |  Form Teacher: ${arm.form_teacher || 'Unassigned'}`;
    slots = await db.query<Record<string, unknown>>(
      `SELECT t.*, sub.name as subject_name, sub.code as subject_code,
              c.name as class_name, ca.arm_name, u.full_name as teacher_name
       FROM timetables t
       JOIN subjects sub ON sub.id = t.subject_id
       JOIN class_arms ca ON ca.id = t.class_arm_id
       JOIN classes c ON c.id = ca.class_id
       JOIN users u ON u.id = t.teacher_user_id
       WHERE t.class_arm_id = $1 AND t.academic_period_id = $2
       ORDER BY t.period_number ASC, t.day_of_week ASC`,
      [params.targetId, Number(period.id)]
    );
  }

  const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'] as const;
  const periodNumbers = Array.from(
    new Set([1, 2, 3, 4, 5, 6, 7, ...slots.map((s) => Number(s.period_number))])
  ).sort((a, b) => a - b);

  const slotMap = new Map<string, Record<string, unknown>>();
  for (const s of slots) {
    slotMap.set(`${Number(s.period_number)}:${String(s.day_of_week)}`, s);
  }

  return collectPdfBuffer(
    (doc) => {
      const margin = 40;
      const contentWidth = doc.page.width - margin * 2;
      doc.rect(margin, 36, contentWidth, 58).fill('#14532D');
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(15).text(school.school_name.toUpperCase(), margin + 14, 46);
      doc.font('Helvetica').fontSize(8.5).fillColor('#E7E5E4').text(`${school.address}, ${school.city}  |  ${school.phone}`, margin + 14, 65);
      doc.text(subtitle, margin + 14, 78);

      doc.fillColor('#1C1917').font('Helvetica-Bold').fontSize(9.5).text(contextLine, margin, 106);

      const periodColW = 76;
      const dayColW = (contentWidth - periodColW) / days.length;
      let y = 124;

      // Table Header
      doc.rect(margin, y, contentWidth, 24).fill('#1C1917');
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(8.5);
      doc.text('PERIOD', margin + 6, y + 8, { width: periodColW - 10 });
      days.forEach((day, idx) => {
        doc.text(day.toUpperCase(), margin + periodColW + idx * dayColW + 6, y + 8, {
          width: dayColW - 12,
          align: 'left',
        });
      });
      y += 24;

      const rowHeight = 46;
      for (const pNum of periodNumbers) {
        if (y + rowHeight > doc.page.height - 50) {
          doc.addPage({ size: 'A4', layout: 'landscape', margin });
          y = 40;
        }

        const sampleForTime = days.map((d) => slotMap.get(`${pNum}:${d}`)).find(Boolean);
        const timeStr = sampleForTime ? `${String(sampleForTime.start_time)}–${String(sampleForTime.end_time)}` : '';

        doc.rect(margin, y, contentWidth, rowHeight).strokeColor('#D6D3D1').stroke();
        doc.rect(margin, y, periodColW, rowHeight).fill('#F5F2EB').strokeColor('#D6D3D1').stroke();
        doc.fillColor('#1C1917').font('Helvetica-Bold').fontSize(8.5).text(`Period ${pNum}`, margin + 6, y + 10, {
          width: periodColW - 10,
        });
        if (timeStr) {
          doc.font('Helvetica').fontSize(7.5).fillColor('#57534E').text(timeStr, margin + 6, y + 24, {
            width: periodColW - 10,
          });
        }

        days.forEach((day, idx) => {
          const cellX = margin + periodColW + idx * dayColW;
          doc.moveTo(cellX, y).lineTo(cellX, y + rowHeight).strokeColor('#D6D3D1').stroke();
          const slot = slotMap.get(`${pNum}:${day}`);
          if (slot) {
            const primary = String(slot.subject_name);
            const secondary =
              params.mode === 'TEACHER'
                ? `${String(slot.class_name)} ${String(slot.arm_name)}`
                : String(slot.teacher_name);
            const meta = `${String(slot.start_time)}–${String(slot.end_time)} · ${String(slot.venue)}`;

            doc.font('Helvetica-Bold').fontSize(8).fillColor('#14532D').text(primary, cellX + 6, y + 6, {
              width: dayColW - 12,
              ellipsis: true,
              lineBreak: false,
            });
            doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#1C1917').text(secondary, cellX + 6, y + 18, {
              width: dayColW - 12,
              ellipsis: true,
              lineBreak: false,
            });
            doc.font('Helvetica').fontSize(7).fillColor('#57534E').text(meta, cellX + 6, y + 30, {
              width: dayColW - 12,
              ellipsis: true,
              lineBreak: false,
            });
          } else {
            doc.font('Helvetica').fontSize(7.5).fillColor('#A8A29E').text('Free Period', cellX + 6, y + 18, {
              width: dayColW - 12,
            });
          }
        });

        y += rowHeight;
      }

      doc.font('Helvetica').fontSize(8).fillColor('#57534E').text(
        `Total Scheduled Lessons: ${slots.length}   |   Generated from verified institutional timetable (${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC)`,
        margin,
        Math.min(y + 12, doc.page.height - 32),
        { width: contentWidth }
      );
    },
    { layout: 'landscape', margin: 40 }
  );
}
