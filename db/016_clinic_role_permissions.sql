-- Customizable access for the branch receptionist and doctor groups. Admin remains a fixed full-access role.
CREATE TABLE clinic_role_permissions (
  branch_id CHAR(36) NOT NULL,
  role VARCHAR(32) NOT NULL,
  permission_key VARCHAR(64) NOT NULL,
  enabled BOOLEAN NOT NULL,
  updated_by CHAR(36) NOT NULL,
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (branch_id, role, permission_key),
  CONSTRAINT fk_role_permission_actor FOREIGN KEY (updated_by) REFERENCES clinic_users(id),
  KEY ix_role_permissions_actor (updated_by)
);
