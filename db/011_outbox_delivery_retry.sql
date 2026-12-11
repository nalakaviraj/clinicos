ALTER TABLE clinic_outbox
  MODIFY COLUMN delivery_status ENUM('PENDING', 'IN_FLIGHT', 'DELIVERED', 'BLOCKED') NOT NULL DEFAULT 'PENDING',
  ADD COLUMN attempt_count INT UNSIGNED NOT NULL DEFAULT 0,
  ADD COLUMN next_attempt_at TIMESTAMP(3) NULL DEFAULT CURRENT_TIMESTAMP(3),
  ADD COLUMN locked_until TIMESTAMP(3) NULL,
  ADD COLUMN last_error VARCHAR(500) NULL,
  ADD KEY ix_outbox_dispatch (branch_id, delivery_status, next_attempt_at);
