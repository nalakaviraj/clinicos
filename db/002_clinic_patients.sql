-- Patient identity and reception registration. Apply to a fresh clinicOS dev DB.
CREATE TABLE clinic_patients (
  id CHAR(36) PRIMARY KEY,
  branch_id CHAR(36) NOT NULL,
  mrn VARCHAR(40) NOT NULL,
  first_name VARCHAR(100) NOT NULL,
  last_name VARCHAR(100) NOT NULL,
  phone VARCHAR(20) NOT NULL,
  address VARCHAR(500) NOT NULL,
  assigned_doctor VARCHAR(160) NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_branch_mrn (branch_id, mrn),
  KEY ix_branch_phone (branch_id, phone)
);

ALTER TABLE clinic_visits
  ADD COLUMN chart_number VARCHAR(40) NOT NULL,
  ADD COLUMN queue_token VARCHAR(40) NOT NULL,
  ADD CONSTRAINT fk_visit_patient FOREIGN KEY (patient_id) REFERENCES clinic_patients(id),
  ADD UNIQUE KEY uq_branch_chart (branch_id, chart_number),
  ADD UNIQUE KEY uq_branch_token (branch_id, queue_token);
