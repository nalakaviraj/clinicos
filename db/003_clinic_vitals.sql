-- First persisted Vitals record per encounter. Corrections/audit history follow later.
CREATE TABLE clinic_vitals (
  id CHAR(36) PRIMARY KEY,
  visit_id CHAR(36) NOT NULL,
  branch_id CHAR(36) NOT NULL,
  height_cm DECIMAL(6,1) NOT NULL,
  weight_kg DECIMAL(6,1) NOT NULL,
  bp_systolic SMALLINT UNSIGNED NOT NULL,
  bp_diastolic SMALLINT UNSIGNED NOT NULL,
  pulse SMALLINT UNSIGNED NOT NULL,
  temperature_c DECIMAL(4,1) NOT NULL,
  spo2 TINYINT UNSIGNED NOT NULL,
  respiratory_rate SMALLINT UNSIGNED NULL,
  blood_sugar DECIMAL(6,1) NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_vitals_visit (visit_id),
  CONSTRAINT fk_vitals_visit FOREIGN KEY (visit_id) REFERENCES clinic_visits(id),
  KEY ix_vitals_branch (branch_id, created_at)
);

ALTER TABLE clinic_visits ADD COLUMN doctor_token VARCHAR(40) NULL;
