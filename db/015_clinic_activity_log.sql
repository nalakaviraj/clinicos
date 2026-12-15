-- Branch-scoped security and workflow activity metadata. Do not store clinical note values here.
CREATE TABLE clinic_activity_log (
  id CHAR(36) PRIMARY KEY,
  branch_id CHAR(36) NOT NULL,
  actor_user_id CHAR(36) NULL,
  actor_name VARCHAR(160) NOT NULL,
  actor_role VARCHAR(32) NOT NULL,
  action VARCHAR(64) NOT NULL,
  entity_type VARCHAR(40) NOT NULL,
  entity_id CHAR(36) NULL,
  occurred_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_activity_actor FOREIGN KEY (actor_user_id) REFERENCES clinic_users(id) ON DELETE SET NULL,
  KEY ix_activity_branch_time (branch_id, occurred_at),
  KEY ix_activity_branch_entity (branch_id, entity_type, entity_id, occurred_at)
);
