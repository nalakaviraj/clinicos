-- First Clinic persistence slice. Apply only to a fresh clinicOS database.
CREATE TABLE clinic_visits (
  id CHAR(36) PRIMARY KEY,
  branch_id CHAR(36) NOT NULL,
  patient_id CHAR(36) NOT NULL,
  status ENUM('WAITING_VITALS', 'WAITING_DOCTOR', 'AWAITING_POS', 'COMPLETED') NOT NULL,
  pos_sale_id VARCHAR(100) NULL,
  completed_at VARCHAR(35) NULL,
  version BIGINT UNSIGNED NOT NULL DEFAULT 0,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_branch_pos_sale (branch_id, pos_sale_id),
  KEY ix_branch_status (branch_id, status),
  KEY ix_branch_patient (branch_id, patient_id)
);

CREATE TABLE clinic_outbox (
  event_id CHAR(36) PRIMARY KEY,
  branch_id CHAR(36) NOT NULL,
  aggregate_type VARCHAR(50) NOT NULL,
  aggregate_id CHAR(36) NOT NULL,
  aggregate_version BIGINT UNSIGNED NOT NULL,
  event_type VARCHAR(100) NOT NULL,
  payload JSON NOT NULL,
  delivery_status ENUM('PENDING', 'DELIVERED', 'BLOCKED') NOT NULL DEFAULT 'PENDING',
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  delivered_at TIMESTAMP(3) NULL,
  UNIQUE KEY uq_aggregate_version (aggregate_type, aggregate_id, aggregate_version),
  KEY ix_delivery (delivery_status, created_at),
  KEY ix_branch (branch_id, created_at)
);
