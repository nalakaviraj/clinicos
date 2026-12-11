-- Extend the branch consultation record to preserve the fields used in the current Clinic form.
ALTER TABLE clinic_consultations
  ADD COLUMN visit_reason TEXT NULL,
  ADD COLUMN past_conditions TEXT NULL,
  ADD COLUMN current_medications TEXT NULL,
  ADD COLUMN previous_hospitalizations TEXT NULL,
  ADD COLUMN allergies TEXT NULL,
  ADD COLUMN vital_notes TEXT NULL,
  ADD COLUMN is_free_consultation BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN medical_for_work JSON NULL,
  ADD COLUMN referral JSON NULL;

ALTER TABLE clinic_vitals ADD COLUMN notes TEXT NULL;
ALTER TABLE clinic_prescription_items ADD COLUMN service_price DECIMAL(10,2) NULL;
