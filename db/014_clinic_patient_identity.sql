ALTER TABLE clinic_patients
  ADD COLUMN identity_type ENUM('NOID', 'NIC', 'CLERGY', 'SENIOR', 'OTHER') NOT NULL DEFAULT 'NOID',
  ADD COLUMN identity_number VARCHAR(32) NULL,
  ADD COLUMN date_of_birth DATE NULL,
  ADD COLUMN gender ENUM('MALE', 'FEMALE', 'UNKNOWN') NULL,
  ADD UNIQUE KEY uq_branch_patient_identity (branch_id, identity_type, identity_number);
