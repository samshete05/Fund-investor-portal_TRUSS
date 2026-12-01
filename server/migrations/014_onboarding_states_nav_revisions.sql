ALTER TABLE investor_applications
  DROP CONSTRAINT IF EXISTS investor_applications_status_check;

UPDATE investor_applications SET status='submitted' WHERE status='pending';

ALTER TABLE investor_applications
  ALTER COLUMN status SET DEFAULT 'draft',
  ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS applicant_response TEXT;

UPDATE investor_applications
SET submitted_at=created_at
WHERE status <> 'draft' AND submitted_at IS NULL;

ALTER TABLE investor_applications
  ADD CONSTRAINT investor_applications_status_check
  CHECK (status IN ('draft', 'submitted', 'under_review', 'more_information_required', 'approved', 'rejected'));

ALTER TABLE investor_application_reviews
  DROP CONSTRAINT IF EXISTS investor_application_reviews_previous_status_check;

UPDATE investor_application_reviews SET previous_status='submitted' WHERE previous_status='pending';

ALTER TABLE investor_application_reviews
  ADD CONSTRAINT investor_application_reviews_previous_status_check
  CHECK (previous_status IN ('draft', 'submitted', 'under_review', 'more_information_required', 'approved', 'rejected'));

ALTER TABLE investor_application_reviews
  DROP CONSTRAINT IF EXISTS investor_application_reviews_new_status_check;

ALTER TABLE investor_application_reviews
  ADD CONSTRAINT investor_application_reviews_new_status_check
  CHECK (new_status IN ('under_review', 'more_information_required', 'approved', 'rejected'));

CREATE TABLE IF NOT EXISTS investor_application_status_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  application_id BIGINT NOT NULL REFERENCES investor_applications(id) ON DELETE CASCADE,
  actor_clerk_user_id TEXT NOT NULL,
  previous_status TEXT CHECK (previous_status IS NULL OR previous_status IN ('draft', 'submitted', 'under_review', 'more_information_required', 'approved', 'rejected')),
  new_status TEXT NOT NULL CHECK (new_status IN ('draft', 'submitted', 'under_review', 'more_information_required', 'approved', 'rejected')),
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS investor_application_status_events_application_idx
  ON investor_application_status_events (application_id, created_at DESC);

ALTER TABLE investor_provider_workflows
  ADD COLUMN IF NOT EXISTS kyc_review_status TEXT NOT NULL DEFAULT 'not_reviewed',
  ADD COLUMN IF NOT EXISTS kyc_reviewed_by_clerk_user_id TEXT,
  ADD COLUMN IF NOT EXISTS kyc_reviewed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS kyc_review_note TEXT;

ALTER TABLE investor_provider_workflows
  DROP CONSTRAINT IF EXISTS investor_provider_workflows_kyc_review_status_check;

ALTER TABLE investor_provider_workflows
  ADD CONSTRAINT investor_provider_workflows_kyc_review_status_check
  CHECK (kyc_review_status IN ('not_reviewed', 'proceed', 'hold'));

CREATE OR REPLACE FUNCTION portal.list_admin_applications()
RETURNS SETOF investor_applications
LANGUAGE sql STABLE AS $$
  SELECT a.* FROM investor_applications a
  ORDER BY CASE a.status
    WHEN 'submitted' THEN 0
    WHEN 'under_review' THEN 1
    WHEN 'more_information_required' THEN 2
    WHEN 'draft' THEN 3
    ELSE 4
  END, COALESCE(a.submitted_at, a.created_at) DESC
$$;

CREATE OR REPLACE FUNCTION portal.submit_investor_application(p JSONB)
RETURNS TABLE(id BIGINT, status TEXT, created_at TIMESTAMPTZ)
LANGUAGE plpgsql AS $$
DECLARE
  v_application_id BIGINT;
  v_previous_status TEXT;
  v_status TEXT;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p->>'clerkUserId', 0));
  v_status := CASE WHEN p->>'submissionStatus' = 'draft' THEN 'draft' ELSE 'submitted' END;

  SELECT a.id, a.status INTO v_application_id, v_previous_status
  FROM investor_applications a
  WHERE a.clerk_user_id=p->>'clerkUserId'
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO investor_applications (
      clerk_user_id, first_name, last_name, email, phone, country_of_residence, postal_code,
      referral_source, linkedin_url, investor_type, investment_vehicle, accredited_status,
      qualified_purchaser_status, investment_horizon, risk_comfort, investment_experience,
      liquid_worth_range, privacy_notice_accepted, privacy_notice_accepted_at,
      institution_name, institution_people_count, representative_title, representative_phone,
      status, submitted_at
    ) VALUES (
      p->>'clerkUserId', p->>'firstName', p->>'lastName', p->>'email', p->>'phone',
      p->>'countryOfResidence', p->>'postalCode', p->>'referralSource', p->>'linkedInUrl',
      p->>'investorType', p->>'investmentVehicle', p->>'accreditedStatus',
      p->>'qualifiedPurchaserStatus', p->>'investmentHorizon', p->>'riskComfort',
      p->>'investmentExperience', p->>'liquidWorthRange', (p->>'privacyAccepted')::BOOLEAN, NOW(),
      p->>'institutionName', NULLIF(p->>'institutionPeopleCount', '')::INTEGER,
      p->>'representativeTitle', p->>'representativePhone', v_status,
      CASE WHEN v_status='submitted' THEN NOW() ELSE NULL END
    ) RETURNING investor_applications.id INTO v_application_id;
  ELSIF v_previous_status IN ('draft', 'rejected', 'more_information_required') THEN
    UPDATE investor_applications SET
      first_name=p->>'firstName', last_name=p->>'lastName', email=p->>'email', phone=p->>'phone',
      country_of_residence=p->>'countryOfResidence', postal_code=p->>'postalCode',
      referral_source=p->>'referralSource', linkedin_url=p->>'linkedInUrl',
      investor_type=p->>'investorType', investment_vehicle=p->>'investmentVehicle',
      accredited_status=p->>'accreditedStatus', qualified_purchaser_status=p->>'qualifiedPurchaserStatus',
      investment_horizon=p->>'investmentHorizon', risk_comfort=p->>'riskComfort',
      investment_experience=p->>'investmentExperience', liquid_worth_range=p->>'liquidWorthRange',
      privacy_notice_accepted=(p->>'privacyAccepted')::BOOLEAN, privacy_notice_accepted_at=NOW(),
      institution_name=p->>'institutionName',
      institution_people_count=NULLIF(p->>'institutionPeopleCount', '')::INTEGER,
      representative_title=p->>'representativeTitle', representative_phone=p->>'representativePhone',
      status=v_status, submitted_at=CASE WHEN v_status='submitted' THEN NOW() ELSE NULL END,
      applicant_response=NULL, admin_note=NULL, reviewed_by_clerk_user_id=NULL,
      reviewed_at=NULL, updated_at=NOW()
    WHERE investor_applications.id=v_application_id;
  END IF;

  IF v_previous_status IS DISTINCT FROM v_status THEN
    INSERT INTO investor_application_status_events
      (application_id, actor_clerk_user_id, previous_status, new_status)
    VALUES (v_application_id, p->>'clerkUserId', v_previous_status, v_status);
  END IF;

  RETURN QUERY
  SELECT a.id, a.status, a.created_at FROM investor_applications a WHERE a.id=v_application_id;
END;
$$;

CREATE OR REPLACE FUNCTION portal.submit_investor_draft(p_clerk_user_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_application investor_applications%ROWTYPE;
BEGIN
  SELECT * INTO v_application
  FROM investor_applications
  WHERE clerk_user_id=p_clerk_user_id AND status='draft'
  FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'not_draft'); END IF;

  UPDATE investor_applications
  SET status='submitted', submitted_at=NOW(), updated_at=NOW()
  WHERE id=v_application.id;
  INSERT INTO investor_application_status_events
    (application_id, actor_clerk_user_id, previous_status, new_status)
  VALUES (v_application.id, p_clerk_user_id, 'draft', 'submitted');

  RETURN jsonb_build_object('outcome', 'submitted', 'application',
    jsonb_build_object('id', v_application.id, 'status', 'submitted'));
END;
$$;

CREATE OR REPLACE FUNCTION portal.respond_to_investor_application(p_clerk_user_id TEXT, p_response TEXT)
RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_application investor_applications%ROWTYPE;
BEGIN
  SELECT * INTO v_application
  FROM investor_applications
  WHERE clerk_user_id=p_clerk_user_id AND status='more_information_required'
  FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'not_waiting_for_information'); END IF;

  UPDATE investor_applications
  SET status='submitted', applicant_response=p_response, submitted_at=NOW(), updated_at=NOW()
  WHERE id=v_application.id;
  INSERT INTO investor_application_status_events
    (application_id, actor_clerk_user_id, previous_status, new_status, note)
  VALUES (v_application.id, p_clerk_user_id, 'more_information_required', 'submitted', p_response);

  RETURN jsonb_build_object('outcome', 'submitted', 'application',
    jsonb_build_object('id', v_application.id, 'status', 'submitted', 'applicantResponse', p_response));
END;
$$;

CREATE OR REPLACE FUNCTION portal.review_investor_application(p_id BIGINT, p_status TEXT, p_note TEXT, p_reviewer TEXT)
RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  v_application investor_applications%ROWTYPE;
BEGIN
  SELECT * INTO v_application FROM investor_applications WHERE id=p_id FOR UPDATE;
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

  INSERT INTO investor_application_reviews (application_id, reviewer_clerk_user_id, previous_status, new_status, note)
  VALUES (p_id, p_reviewer, v_application.status, p_status, p_note);
  INSERT INTO investor_application_status_events
    (application_id, actor_clerk_user_id, previous_status, new_status, note)
  VALUES (p_id, p_reviewer, v_application.status, p_status, p_note);

  RETURN jsonb_build_object('outcome', 'reviewed', 'application',
    jsonb_build_object('id', p_id, 'status', p_status, 'adminNote', p_note));
END;
$$;

ALTER TABLE fund_nav_snapshots
  ADD COLUMN IF NOT EXISTS calculation_version TEXT NOT NULL DEFAULT 'legacy-v1',
  ADD COLUMN IF NOT EXISTS revision_number INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS supersedes_snapshot_id BIGINT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname='fund_nav_snapshots_supersedes_fk'
      AND conrelid='fund_nav_snapshots'::regclass
  ) THEN
    ALTER TABLE fund_nav_snapshots
      ADD CONSTRAINT fund_nav_snapshots_supersedes_fk
      FOREIGN KEY (supersedes_snapshot_id) REFERENCES fund_nav_snapshots(id);
  END IF;
END;
$$;

WITH ranked AS (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY master_fund_id, reporting_date ORDER BY created_at, id)::INTEGER AS revision_number
  FROM fund_nav_snapshots
)
UPDATE fund_nav_snapshots snapshot
SET revision_number=ranked.revision_number
FROM ranked
WHERE snapshot.id=ranked.id
  AND snapshot.supersedes_snapshot_id IS NULL;

WITH ordered AS (
  SELECT id, revision_number,
    LAG(id) OVER (PARTITION BY master_fund_id, reporting_date ORDER BY revision_number) AS previous_id
  FROM fund_nav_snapshots
)
UPDATE fund_nav_snapshots snapshot
SET supersedes_snapshot_id=ordered.previous_id
FROM ordered
WHERE snapshot.id=ordered.id
  AND ordered.revision_number > 1
  AND snapshot.supersedes_snapshot_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS fund_nav_snapshot_revision_unique_idx
  ON fund_nav_snapshots (master_fund_id, reporting_date, revision_number);
CREATE UNIQUE INDEX IF NOT EXISTS fund_nav_snapshot_supersedes_unique_idx
  ON fund_nav_snapshots (supersedes_snapshot_id)
  WHERE supersedes_snapshot_id IS NOT NULL;
