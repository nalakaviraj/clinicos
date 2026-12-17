CREATE TABLE clinic_appointments (
  id CHAR(36) PRIMARY KEY,
  branch_id CHAR(36) NOT NULL,
  patient_id CHAR(36) NOT NULL,
  doctor_id CHAR(36) NOT NULL,
  visit_id CHAR(36) NULL,
  start_at DATETIME(3) NOT NULL,
  end_at DATETIME(3) NOT NULL,
  status ENUM('BOOKED', 'CONFIRMED', 'ARRIVED', 'CANCELLED', 'COMPLETED', 'NO_SHOW') NOT NULL DEFAULT 'BOOKED',
  reminder_channel ENUM('SMS', 'WHATSAPP') NOT NULL DEFAULT 'SMS',
  notes VARCHAR(2000) NULL,
  version BIGINT UNSIGNED NOT NULL DEFAULT 1,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_appointment_patient FOREIGN KEY (patient_id) REFERENCES clinic_patients(id),
  CONSTRAINT fk_appointment_doctor FOREIGN KEY (doctor_id) REFERENCES clinic_users(id),
  CONSTRAINT fk_appointment_visit FOREIGN KEY (visit_id) REFERENCES clinic_visits(id),
  UNIQUE KEY uq_appointment_visit (visit_id),
  KEY ix_appointment_branch_start (branch_id, start_at, status),
  KEY ix_appointment_doctor_slot (branch_id, doctor_id, start_at, end_at, status),
  KEY ix_appointment_patient_slot (branch_id, patient_id, start_at, end_at, status)
);

CREATE TABLE clinic_appointment_reminders (
  id CHAR(36) PRIMARY KEY,
  appointment_id CHAR(36) NOT NULL,
  branch_id CHAR(36) NOT NULL,
  channel ENUM('SMS', 'WHATSAPP') NOT NULL,
  recipient VARCHAR(40) NOT NULL,
  message VARCHAR(500) NOT NULL,
  status ENUM('PENDING', 'SENT', 'FAILED', 'CANCELLED') NOT NULL DEFAULT 'PENDING',
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  sent_at TIMESTAMP(3) NULL,
  CONSTRAINT fk_appointment_reminder FOREIGN KEY (appointment_id) REFERENCES clinic_appointments(id) ON DELETE CASCADE,
  KEY ix_appointment_reminder_queue (branch_id, status, created_at)
);
