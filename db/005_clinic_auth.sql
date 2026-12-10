-- Branch scoped staff accounts and opaque session records. Apply after migration 004.
CREATE TABLE clinic_users (
  id CHAR(36) PRIMARY KEY,
  branch_id CHAR(36) NOT NULL,
  email VARCHAR(254) NOT NULL,
  full_name VARCHAR(160) NOT NULL,
  role ENUM('receptionist', 'doctor', 'admin') NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_clinic_user_email (branch_id, email),
  KEY ix_clinic_user_role (branch_id, role, active)
);

CREATE TABLE clinic_sessions (
  token_hash CHAR(64) PRIMARY KEY,
  user_id CHAR(36) NOT NULL,
  branch_id CHAR(36) NOT NULL,
  expires_at TIMESTAMP(3) NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_clinic_session_expiry (expires_at),
  KEY ix_clinic_session_user (user_id),
  CONSTRAINT fk_clinic_session_user FOREIGN KEY (user_id) REFERENCES clinic_users(id) ON DELETE CASCADE
);
