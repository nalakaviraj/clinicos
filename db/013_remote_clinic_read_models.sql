ALTER TABLE remote_clinic_events
  ADD COLUMN projection_status ENUM('APPLIED', 'UNSUPPORTED') NOT NULL DEFAULT 'UNSUPPORTED',
  ADD COLUMN projection_error VARCHAR(500) NULL;

CREATE TABLE remote_clinic_patients (
  branch_id CHAR(36) NOT NULL,
  patient_id CHAR(36) NOT NULL,
  mrn VARCHAR(40) NOT NULL,
  first_name VARCHAR(100) NOT NULL,
  last_name VARCHAR(100) NOT NULL,
  phone VARCHAR(30) NOT NULL,
  address VARCHAR(500) NOT NULL,
  assigned_doctor VARCHAR(160) NOT NULL,
  version BIGINT UNSIGNED NOT NULL,
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (branch_id, patient_id),
  UNIQUE KEY uq_remote_patient_mrn (branch_id, mrn),
  KEY ix_remote_patient_search (branch_id, last_name, first_name),
  CONSTRAINT fk_remote_patient_branch FOREIGN KEY (branch_id) REFERENCES remote_clinic_branches(branch_id)
);

CREATE TABLE remote_clinic_visits (
  branch_id CHAR(36) NOT NULL,
  visit_id CHAR(36) NOT NULL,
  patient_id CHAR(36) NOT NULL,
  chart_number VARCHAR(40) NOT NULL,
  visit_date DATE NOT NULL,
  status VARCHAR(40) NOT NULL,
  queue_token VARCHAR(40) NULL,
  doctor_token VARCHAR(40) NULL,
  pos_sale_id VARCHAR(100) NULL,
  version BIGINT UNSIGNED NOT NULL,
  vitals JSON NULL,
  consultation JSON NULL,
  created_at DATETIME(3) NOT NULL,
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (branch_id, visit_id),
  UNIQUE KEY uq_remote_visit_chart (branch_id, chart_number),
  KEY ix_remote_visit_status (branch_id, status, visit_date),
  KEY ix_remote_visit_patient (branch_id, patient_id, visit_date),
  CONSTRAINT fk_remote_visit_branch FOREIGN KEY (branch_id) REFERENCES remote_clinic_branches(branch_id),
  CONSTRAINT fk_remote_visit_patient FOREIGN KEY (branch_id, patient_id) REFERENCES remote_clinic_patients(branch_id, patient_id)
);
