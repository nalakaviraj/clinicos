CREATE TABLE clinic_consultations (
  id CHAR(36) PRIMARY KEY,
  visit_id CHAR(36) NOT NULL,
  branch_id CHAR(36) NOT NULL,
  history TEXT NULL,
  examination TEXT NULL,
  diagnosis VARCHAR(500) NULL,
  treatment_plan TEXT NULL,
  follow_up_date DATE NULL,
  prescription_notes TEXT NULL,
  requires_pos_confirmation BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_consultation_visit (visit_id),
  CONSTRAINT fk_consultation_visit FOREIGN KEY (visit_id) REFERENCES clinic_visits(id),
  KEY ix_consultation_branch (branch_id, created_at)
);

CREATE TABLE clinic_prescription_items (
  id CHAR(36) PRIMARY KEY,
  consultation_id CHAR(36) NOT NULL,
  medication_name VARCHAR(180) NOT NULL,
  dose VARCHAR(120) NOT NULL,
  frequency VARCHAR(120) NOT NULL,
  duration_days SMALLINT UNSIGNED NOT NULL,
  quantity SMALLINT UNSIGNED NOT NULL,
  instructions VARCHAR(500) NULL,
  CONSTRAINT fk_prescription_consultation FOREIGN KEY (consultation_id) REFERENCES clinic_consultations(id),
  KEY ix_prescription_consultation (consultation_id)
);
