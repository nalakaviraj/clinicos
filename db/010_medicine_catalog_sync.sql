CREATE TABLE clinic_medicines (
  id CHAR(36) PRIMARY KEY,
  branch_id CHAR(36) NOT NULL,
  external_product_id BIGINT UNSIGNED NOT NULL,
  sku VARCHAR(191) NULL,
  name VARCHAR(191) NOT NULL,
  generic_name VARCHAR(191) NULL,
  unit VARCHAR(100) NULL,
  category VARCHAR(191) NULL,
  selling_price DECIMAL(10,2) NOT NULL DEFAULT 0,
  available_stock DECIMAL(12,2) NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  synced_at TIMESTAMP(3) NOT NULL,
  UNIQUE KEY uq_clinic_medicine_external (branch_id, external_product_id),
  KEY ix_clinic_medicine_search (branch_id, is_active, name),
  KEY ix_clinic_medicine_sku (branch_id, sku)
);

CREATE TABLE clinic_medicine_sync_state (
  branch_id CHAR(36) PRIMARY KEY,
  last_synced_at TIMESTAMP(3) NULL,
  medication_count INT UNSIGNED NOT NULL DEFAULT 0,
  last_status ENUM('success', 'failed') NULL,
  last_error VARCHAR(500) NULL
);

ALTER TABLE clinic_prescription_items
  ADD COLUMN external_product_id BIGINT UNSIGNED NULL,
  ADD KEY ix_clinic_prescription_external_product (external_product_id);
