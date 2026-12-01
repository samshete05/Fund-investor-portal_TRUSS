ALTER TABLE investor_applications
  ALTER COLUMN phone DROP NOT NULL,
  ALTER COLUMN postal_code DROP NOT NULL,
  ALTER COLUMN investor_type DROP NOT NULL,
  ALTER COLUMN investment_vehicle DROP NOT NULL,
  ALTER COLUMN accredited_status DROP NOT NULL,
  ALTER COLUMN qualified_purchaser_status DROP NOT NULL,
  ALTER COLUMN investment_horizon DROP NOT NULL,
  ALTER COLUMN risk_comfort DROP NOT NULL,
  ALTER COLUMN investment_experience DROP NOT NULL,
  ALTER COLUMN liquid_worth_range DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS investor_kind TEXT,
  ADD COLUMN IF NOT EXISTS workflow_key TEXT,
  ADD COLUMN IF NOT EXISTS workflow_version TEXT,
  ADD COLUMN IF NOT EXISTS workflow_jurisdiction TEXT,
  ADD COLUMN IF NOT EXISTS workflow_fund_id BIGINT REFERENCES funds(id),
  ADD COLUMN IF NOT EXISTS application_answers JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS application_field_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS acknowledged_documents JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE investor_applications
  DROP CONSTRAINT IF EXISTS investor_applications_investor_kind_check;

ALTER TABLE investor_applications
  ADD CONSTRAINT investor_applications_investor_kind_check
  CHECK (investor_kind IS NULL OR investor_kind IN ('individual', 'organization'));

ALTER TABLE investor_application_reviews
  ADD COLUMN IF NOT EXISTS workflow_key TEXT,
  ADD COLUMN IF NOT EXISTS workflow_version TEXT,
  ADD COLUMN IF NOT EXISTS acknowledged_documents JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE OR REPLACE FUNCTION portal.review_investor_application(p_id BIGINT, p_status TEXT, p_note TEXT, p_reviewer TEXT)
RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_application investor_applications%ROWTYPE;
BEGIN
  SELECT * INTO v_application
  FROM investor_applications
  WHERE id=p_id AND is_demo=FALSE
  FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'not_found'); END IF;
  IF v_application.status NOT IN ('submitted', 'under_review')
     OR p_status NOT IN ('under_review', 'more_information_required', 'approved', 'rejected')
     OR (p_status='under_review' AND v_application.status='under_review')
     OR (p_status IN ('more_information_required', 'rejected') AND NULLIF(BTRIM(p_note), '') IS NULL) THEN
    RETURN jsonb_build_object('outcome', 'not_reviewable');
  END IF;

  UPDATE investor_applications
  SET status=p_status, admin_note=p_note, reviewed_by_clerk_user_id=p_reviewer,
      reviewed_at=NOW(), updated_at=NOW()
  WHERE id=p_id;

  INSERT INTO investor_application_reviews (
    application_id, reviewer_clerk_user_id, previous_status, new_status, note,
    workflow_key, workflow_version, acknowledged_documents
  ) VALUES (
    p_id, p_reviewer, v_application.status, p_status, p_note,
    v_application.workflow_key, v_application.workflow_version, v_application.acknowledged_documents
  );
  INSERT INTO investor_application_status_events
    (application_id, actor_clerk_user_id, previous_status, new_status, note)
  VALUES (p_id, p_reviewer, v_application.status, p_status, p_note);

  RETURN jsonb_build_object('outcome', 'reviewed', 'application',
    jsonb_build_object('id', p_id, 'status', p_status, 'adminNote', p_note));
END;
$$;
