-- Optimistic patient edits and a branch-local change history.
ALTER TABLE clinic_patients ADD COLUMN version BIGINT UNSIGNED NOT NULL DEFAULT 1;

CREATE TABLE clinic_patient_changes (
  id CHAR(36) PRIMARY KEY,
  patient_id CHAR(36) NOT NULL,
  branch_id CHAR(36) NOT NULL,
  actor_id CHAR(36) NOT NULL,
  action ENUM('UPDATED') NOT NULL,
  before_record JSON NOT NULL,
  after_record JSON NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_patient_change_patient FOREIGN KEY (patient_id) REFERENCES clinic_patients(id),
  CONSTRAINT fk_patient_change_actor FOREIGN KEY (actor_id) REFERENCES clinic_users(id),
  KEY ix_patient_change_history (branch_id, patient_id, created_at)
);
