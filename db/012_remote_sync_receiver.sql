CREATE TABLE remote_clinic_branches (
  branch_id CHAR(36) PRIMARY KEY,
  branch_name VARCHAR(160) NOT NULL,
  token_hash BINARY(32) NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  last_received_at TIMESTAMP(3) NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
);

CREATE TABLE remote_clinic_events (
  branch_id CHAR(36) NOT NULL,
  event_id CHAR(36) NOT NULL,
  aggregate_type VARCHAR(50) NOT NULL,
  aggregate_id CHAR(36) NOT NULL,
  aggregate_version BIGINT UNSIGNED NOT NULL,
  event_type VARCHAR(100) NOT NULL,
  occurred_at DATETIME(3) NOT NULL,
  payload JSON NOT NULL,
  payload_hash BINARY(32) NOT NULL,
  received_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (branch_id, event_id),
  UNIQUE KEY uq_remote_aggregate_version (branch_id, aggregate_type, aggregate_id, aggregate_version),
  KEY ix_remote_branch_received (branch_id, received_at),
  CONSTRAINT fk_remote_event_branch FOREIGN KEY (branch_id) REFERENCES remote_clinic_branches(branch_id)
);
