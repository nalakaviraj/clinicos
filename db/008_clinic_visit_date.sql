-- Separate the encounter date from when the branch server recorded the visit.
ALTER TABLE clinic_visits ADD COLUMN visit_date DATE NULL;
UPDATE clinic_visits SET visit_date = DATE(created_at) WHERE visit_date IS NULL;
ALTER TABLE clinic_visits MODIFY visit_date DATE NOT NULL;
ALTER TABLE clinic_visits ADD KEY ix_branch_visit_date (branch_id, visit_date);
