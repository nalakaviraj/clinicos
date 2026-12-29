CREATE TABLE clinic_laboratories (
  id CHAR(36) PRIMARY KEY,
  branch_id CHAR(36) NOT NULL,
  name VARCHAR(191) NOT NULL,
  agent_name VARCHAR(191) NOT NULL,
  phone VARCHAR(10) NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  version BIGINT UNSIGNED NOT NULL DEFAULT 1,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_clinic_laboratory_branch_name (branch_id, name),
  KEY ix_clinic_laboratory_active (branch_id, is_active, name)
);
