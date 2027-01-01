CREATE TABLE clinic_services (
  id CHAR(36) PRIMARY KEY,
  branch_id CHAR(36) NOT NULL,
  name VARCHAR(191) NOT NULL,
  code VARCHAR(64) NULL,
  price DECIMAL(10,2) NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  version BIGINT UNSIGNED NOT NULL DEFAULT 1,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_clinic_service_branch_code (branch_id, code),
  KEY ix_clinic_service_active_name (branch_id, is_active, name)
);

ALTER TABLE clinic_prescription_items
  ADD COLUMN service_id CHAR(36) NULL,
  ADD KEY ix_clinic_prescription_service (service_id),
  ADD CONSTRAINT fk_clinic_prescription_service FOREIGN KEY (service_id) REFERENCES clinic_services(id);
