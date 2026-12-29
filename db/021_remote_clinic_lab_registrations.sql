CREATE TABLE remote_clinic_lab_registrations (
  branch_id CHAR(36) NOT NULL,
  registration_id CHAR(36) NOT NULL,
  patient_id CHAR(36) NULL,
  full_name VARCHAR(191) NOT NULL,
  phone VARCHAR(10) NOT NULL,
  age TINYINT UNSIGNED NOT NULL,
  test_name VARCHAR(191) NOT NULL,
  laboratory_name VARCHAR(191) NOT NULL,
  registered_at DATETIME(3) NOT NULL,
  PRIMARY KEY (branch_id, registration_id),
  KEY ix_remote_lab_registration_time (branch_id, registered_at),
  KEY ix_remote_lab_registration_phone (branch_id, phone, registered_at),
  CONSTRAINT fk_remote_lab_registration_branch FOREIGN KEY (branch_id) REFERENCES remote_clinic_branches(branch_id)
);
