import { z } from 'zod';
import { ROLE_CODES, PERMISSION_CODES } from './permissions.ts';

export const GENDER_OPTIONS = ['Male', 'Female'] as const;
export type StudentGender = (typeof GENDER_OPTIONS)[number];

export const genderSchema = z.enum(GENDER_OPTIONS, {
  error: 'Gender must be Male or Female.',
});

export const isoDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format.');

export const hhmmTimeSchema = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time must be in 24-hour HH:MM format (e.g. 08:40).');

export const applicationDraftSchema = z.object({
  admissionPeriodId: z.number().int().positive(),
  intendedClassId: z.number().int().positive(),
  candidateFirstName: z.string().trim().min(2, 'First name must be at least 2 characters.').max(80),
  candidateLastName: z.string().trim().min(2, 'Last name must be at least 2 characters.').max(80),
  candidateMiddleName: z.string().trim().max(80).optional().nullable(),
  dateOfBirth: isoDateSchema,
  gender: genderSchema,
  previousSchool: z.string().trim().min(2, 'Previous school is required.').max(160),
  previousClass: z.string().trim().min(2, 'Previous class is required.').max(60),
  homeAddress: z.string().trim().min(6, 'Home address is required.').max(300),
  guardianName: z.string().trim().min(2, 'Guardian full name is required.').max(120),
  guardianRelationship: z.string().trim().min(2, 'Guardian relationship is required.').max(60),
  guardianEmail: z.string().trim().email('Provide a valid guardian email address.').max(150),
  guardianPhone: z.string().trim().min(7, 'Provide a valid guardian phone number.').max(35),
  emergencyContact: z.string().trim().min(7, 'Emergency contact is required.').max(120),
  academicNotes: z.string().trim().max(800).optional().nullable(),
});

export const resultScoreEntrySchema = z.object({
  studentId: z.number().int().positive(),
  classArmId: z.number().int().positive(),
  subjectId: z.number().int().positive(),
  periodId: z.number().int().positive(),
  scores: z.record(z.string(), z.number().min(0, 'Score cannot be negative.').max(100, 'Score cannot exceed 100.')),
  subjectRemark: z.string().trim().max(240).optional(),
  submitForReview: z.boolean().optional(),
});

export const bulkResultScoreEntrySchema = z.object({
  classArmId: z.number().int().positive(),
  subjectId: z.number().int().positive(),
  periodId: z.number().int().positive(),
  submitForReview: z.boolean().optional(),
  entries: z
    .array(
      z.object({
        studentId: z.number().int().positive(),
        scores: z.record(z.string(), z.number().min(0).max(100)),
        subjectRemark: z.string().trim().max(240).optional(),
      })
    )
    .min(1, 'At least one student score row is required.')
    .max(120),
});

export const timetableSlotSchema = z
  .object({
    periodId: z.number().int().positive(),
    classArmId: z.number().int().positive(),
    subjectId: z.number().int().positive(),
    teacherUserId: z.number().int().positive(),
    dayOfWeek: z.enum(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']),
    periodNumber: z.number().int().min(1).max(9),
    startTime: hhmmTimeSchema,
    endTime: hhmmTimeSchema,
    venue: z.string().trim().min(2, 'Venue / room is required.').max(80),
  })
  .refine((val) => val.endTime > val.startTime, {
    message: 'End time must be strictly after start time.',
    path: ['endTime'],
  });

export const createStaffUserSchema = z.object({
  fullName: z.string().trim().min(3, 'Full name is required.').max(120),
  email: z.string().trim().email('Valid email address is required.').max(150),
  username: z
    .string()
    .trim()
    .min(3)
    .max(60)
    .regex(/^[a-zA-Z0-9._-]+$/, 'Username may contain letters, numbers, dots, underscores, or hyphens.'),
  phone: z.string().trim().max(40).optional().nullable(),
  password: z.string().min(8, 'Initial password must be at least 8 characters.').max(100),
  roles: z.array(z.enum(ROLE_CODES)).min(1, 'Select at least one role.'),
  staffCode: z.string().trim().min(3).max(40),
  department: z.string().trim().min(2).max(80),
  designation: z.string().trim().min(2).max(100),
  staffCategory: z.enum(['LEADERSHIP', 'TEACHING', 'ADMINISTRATION', 'FINANCE', 'SUPPORT']),
  qualification: z.string().trim().min(2).max(140),
  bio: z.string().trim().max(500).optional().nullable(),
  isPublicLeadership: z.boolean().optional(),
});

export const updateUserRolesSchema = z.object({
  roles: z.array(z.enum(ROLE_CODES)).min(1, 'At least one role must remain assigned.'),
  reason: z.string().trim().min(4, 'Provide an audit reason for this role change.').max(300),
});

export const permissionOverrideSchema = z.object({
  permissionCode: z.enum(PERMISSION_CODES),
  effect: z.enum(['GRANT', 'REVOKE', 'CLEAR']),
  reason: z.string().trim().min(4, 'Provide an audit reason for this permission override.').max(300),
  expiresAt: z.string().trim().optional().nullable(),
});

export const updateUserStatusSchema = z.object({
  status: z.enum(['ACTIVE', 'SUSPENDED', 'ARCHIVED']),
  reason: z.string().trim().min(4, 'Provide an audit reason for account status changes.').max(300),
});

export const assignFeeChargeSchema = z.object({
  feeCategoryId: z.number().int().positive(),
  periodId: z.number().int().positive(),
  targetScope: z.enum(['STUDENT', 'SELECTED_STUDENTS', 'CLASS_ARM', 'ALL_ACTIVE']).default('STUDENT'),
  studentId: z.number().int().positive().optional(),
  studentIds: z.array(z.number().int().positive()).optional(),
  classArmId: z.number().int().positive().optional(),
  description: z.string().trim().min(3, 'Charge description is required.').max(200),
  amount: z.number().positive('Amount must be greater than zero.'),
  dueDate: isoDateSchema,
  isMandatory: z.boolean().optional(),
});

export const manualBankPaymentSchema = z.object({
  invoiceId: z.number().int().positive(),
  amount: z.number().positive('Amount must be greater than zero.'),
  paymentChannel: z.enum(['BANK_TELLER', 'BANK_TRANSFER', 'POS', 'CHEQUE', 'MANUAL_CASH']).default('BANK_TRANSFER'),
  bankReference: z.string().trim().min(3, 'Bank reference / teller number is required.').max(120),
  paymentDate: z.string().trim().optional(),
  note: z.string().trim().min(4, 'Audit note is required.').max(400),
});

export const invoiceAdjustmentSchema = z.object({
  invoiceId: z.number().int().positive(),
  adjustmentType: z.enum(['DISCOUNT', 'SCHOLARSHIP', 'WAIVER', 'CORRECTION', 'REFUND', 'REVERSED']),
  amount: z.number().positive('Adjustment amount must be greater than zero.'),
  direction: z.enum(['CREDIT_REDUCE', 'DEBIT_INCREASE']).optional(),
  reason: z.string().trim().min(5, 'Detailed justification is required for invoice adjustments.').max(400),
  referenceCode: z.string().trim().max(100).optional(),
});

export function formatZodFieldErrors(error: z.ZodError): {
  fields: Record<string, string>;
  message: string;
} {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.length > 0 ? issue.path.join('.') : 'form';
    if (!fields[key]) {
      fields[key] = issue.message;
    }
  }
  const firstMessage = error.issues[0]?.message || 'Validation failed.';
  return { fields, message: firstMessage };
}
