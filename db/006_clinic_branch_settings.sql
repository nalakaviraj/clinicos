-- One local branch server represents one branch/location.
CREATE TABLE clinic_branch_settings (
  branch_id CHAR(36) PRIMARY KEY,
  branch_name VARCHAR(160) NOT NULL,
  timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Colombo',
  updated_by CHAR(36) NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_branch_settings_user FOREIGN KEY (updated_by) REFERENCES clinic_users(id)
);
