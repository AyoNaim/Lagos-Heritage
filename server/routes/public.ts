import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db/supabase.ts';
import { generateProspectusPdf } from '../services/pdf/generator.ts';

export const publicRouter = Router();

publicRouter.get('/bootstrap', async (_req, res) => {
  try {
    const settings = await db.queryOne<Record<string, unknown>>('SELECT * FROM school_settings WHERE id = 1');
    if (!settings) {
      res.status(503).json({
        error: 'Database schema initialized but school profile is not seeded yet.',
        code: 'DATABASE_EMPTY',
      });
      return;
    }

    const [
      activeSession,
      activePeriod,
      classes,
      subjects,
      admissionPeriods,
      announcements,
      events,
      albums,
      photos,
      publicDocuments,
      gradingScale,
      assessmentComponents,
      leadership,
      classPopulations,
      metrics,
    ] = await Promise.all([
      db.queryOne('SELECT * FROM academic_sessions WHERE is_active = TRUE LIMIT 1'),
      db.queryOne('SELECT * FROM academic_periods WHERE is_active = TRUE LIMIT 1'),
      db.query('SELECT * FROM classes ORDER BY level_order ASC'),
      db.query('SELECT * FROM subjects ORDER BY department ASC, name ASC'),
      db.query('SELECT * FROM admission_periods WHERE is_open = TRUE ORDER BY id ASC'),
      db.query(
        `SELECT id, title, summary, body, category, audience, published_at
         FROM announcements
         WHERE status = 'PUBLISHED' AND audience IN ('ALL', 'PUBLIC')
         ORDER BY published_at DESC LIMIT 12`
      ),
      db.query(
        `SELECT id, title, event_date, location, category, description
         FROM events WHERE status = 'PUBLISHED'
         ORDER BY event_date ASC LIMIT 12`
      ),
      db.query<Record<string, unknown>>("SELECT * FROM gallery_albums WHERE status = 'PUBLISHED' ORDER BY id ASC"),
      db.query<Record<string, unknown>>('SELECT id, album_id, image_url, caption, sort_order FROM gallery_photos ORDER BY sort_order ASC'),
      db.query("SELECT id, title, category, description, file_type, doc_slug FROM public_documents WHERE status = 'PUBLISHED' ORDER BY id ASC"),
      db.query('SELECT grade, min_score, max_score, remark FROM grading_scales ORDER BY min_score DESC'),
      db.query('SELECT name, code, max_score, is_exam FROM assessment_components WHERE is_active = TRUE ORDER BY sort_order ASC'),
      db.query(
        `SELECT sp.id, sp.staff_code, u.full_name, sp.designation, sp.department, sp.staff_category,
                sp.qualification, sp.bio, sp.leadership_rank, sp.record_origin
         FROM staff_profiles sp
         JOIN users u ON u.id = sp.user_id
         WHERE sp.is_public_leadership = TRUE AND sp.employment_status = 'ACTIVE'
         ORDER BY sp.leadership_rank ASC`
      ),
      db.query('SELECT * FROM v_class_populations ORDER BY level_order ASC, arm_name ASC'),
      db.queryOne(
        `SELECT active_students, active_staff, total_classes, total_arms
         FROM v_institutional_metrics`
      ),
    ]);

    const photosByAlbum = new Map<number, Array<Record<string, unknown>>>();
    for (const p of photos) {
      const aid = Number(p.album_id);
      if (!photosByAlbum.has(aid)) photosByAlbum.set(aid, []);
      photosByAlbum.get(aid)!.push(p);
    }

    const albumsWithPhotos = albums.map((album) => ({
      ...album,
      photos: photosByAlbum.get(Number(album.id)) || [],
    }));

    res.json({
      school: {
        schoolName: settings.school_name,
        shortName: settings.short_name,
        motto: settings.motto,
        mission: settings.mission,
        vision: settings.vision,
        philosophy: settings.philosophy,
        history: settings.history,
        address: settings.address,
        city: settings.city,
        country: settings.country,
        phone: settings.phone,
        email: settings.email,
        officeHours: settings.office_hours,
        uniformColours: settings.uniform_colours,
        academicPeriodLabel: settings.academic_period_label,
        allowSubmitBeforeFee: Boolean(settings.allow_submit_before_fee),
        allowPartPayment: Boolean(settings.allow_part_payment),
      },
      activeSession,
      activePeriod,
      classes,
      subjects,
      admissionPeriods,
      announcements,
      events,
      gallery: albumsWithPhotos,
      publicDocuments,
      gradingScale,
      assessmentComponents,
      leadership,
      classPopulations,
      metrics,
    });
  } catch (err) {
    console.error('[Public Bootstrap Error]', err);
    res.status(500).json({ error: 'Unable to retrieve public institutional records.' });
  }
});

const contactSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(150),
  phone: z.string().trim().max(40).optional(),
  subject: z.string().trim().min(3).max(160),
  message: z.string().trim().min(10).max(2000),
});

publicRouter.post('/contact', async (req, res) => {
  const parsed = contactSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please complete all required inquiry fields accurately.' });
    return;
  }

  try {
    const { fullName, email, phone, subject, message } = parsed.data;
    const inserted = await db.queryOne<{ id: number }>(
      'INSERT INTO contact_inquiries (full_name, email, phone, subject, message) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [fullName, email, phone || null, subject, message]
    );

    res.status(201).json({
      id: Number(inserted?.id || 0),
      message: 'Your inquiry has been received by the Admissions & Registry Office.',
    });
  } catch (err) {
    console.error('[Contact Inquiry Error]', err);
    res.status(500).json({ error: 'Unable to record inquiry at this time.' });
  }
});

publicRouter.get('/documents/:slug', async (req, res) => {
  const slug = String(req.params.slug || '').replace(/[^a-z0-9-]/gi, '');
  try {
    const docRow = await db.queryOne<{ title: string }>(
      "SELECT title FROM public_documents WHERE doc_slug = $1 AND status = 'PUBLISHED'",
      [slug]
    );
    if (!docRow) {
      res.status(404).json({ error: 'Public document not found.' });
      return;
    }
    const pdfBuffer = await generateProspectusPdf(slug);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="lagos-heritage-${slug}.pdf"`);
    res.send(pdfBuffer);
  } catch (err) {
    console.error('[Public PDF Document Error]', err);
    res.status(500).json({ error: 'Unable to generate PDF document.' });
  }
});
