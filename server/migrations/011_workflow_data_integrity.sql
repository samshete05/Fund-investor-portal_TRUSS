DO $migration$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM investor_provider_workflows w
    LEFT JOIN investor_applications a
      ON a.id=w.application_id AND a.clerk_user_id=w.clerk_user_id
    WHERE a.id IS NULL
  ) THEN
    RAISE EXCEPTION 'Cannot add workflow identity constraint: repair investor_provider_workflows rows whose application and Clerk user do not match.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM investor_provider_workflows
    WHERE kyc_status <> 'not_started' AND kyc_case_id IS NULL
  ) THEN
    RAISE EXCEPTION 'Cannot add KYC case constraint: link a provider case to every started KYC workflow.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM investor_provider_workflows
    WHERE esign_status <> 'not_sent' AND esign_envelope_id IS NULL
  ) THEN
    RAISE EXCEPTION 'Cannot add e-sign envelope constraint: link a provider envelope to every started agreement workflow.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM investor_workflow_audit a
    WHERE a.provider_event_id IS NOT NULL
      AND (
        a.provider IS NULL
        OR NOT EXISTS (
          SELECT 1 FROM provider_webhook_events e
          WHERE e.provider=a.provider AND e.provider_event_id=a.provider_event_id
        )
      )
  ) THEN
    RAISE EXCEPTION 'Cannot add webhook audit constraint: attach each callback audit row to its stored provider event.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM fund_positions p
    LEFT JOIN investor_applications a ON a.clerk_user_id=p.clerk_user_id
    WHERE a.id IS NULL
  ) THEN
    RAISE EXCEPTION 'Cannot add fund position identity constraint: link every position to an investor application.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM expressions_of_interest e
    LEFT JOIN investor_applications a ON a.clerk_user_id=e.investor_clerk_user_id
    WHERE a.id IS NULL
  ) THEN
    RAISE EXCEPTION 'Cannot add investor interest identity constraint: link every interest to an investor application.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname='investor_applications_id_clerk_user_id_key'
      AND conrelid='investor_applications'::regclass
  ) THEN
    ALTER TABLE investor_applications
      ADD CONSTRAINT investor_applications_id_clerk_user_id_key UNIQUE (id, clerk_user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname='investor_provider_workflows_application_identity_fkey'
      AND conrelid='investor_provider_workflows'::regclass
  ) THEN
    ALTER TABLE investor_provider_workflows
      DROP CONSTRAINT IF EXISTS investor_provider_workflows_application_id_fkey;
    ALTER TABLE investor_provider_workflows
      ADD CONSTRAINT investor_provider_workflows_application_identity_fkey
      FOREIGN KEY (application_id, clerk_user_id)
      REFERENCES investor_applications (id, clerk_user_id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname='investor_provider_workflows_kyc_case_required_check'
      AND conrelid='investor_provider_workflows'::regclass
  ) THEN
    ALTER TABLE investor_provider_workflows
      ADD CONSTRAINT investor_provider_workflows_kyc_case_required_check
      CHECK (kyc_status = 'not_started' OR kyc_case_id IS NOT NULL);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname='investor_provider_workflows_esign_envelope_required_check'
      AND conrelid='investor_provider_workflows'::regclass
  ) THEN
    ALTER TABLE investor_provider_workflows
      ADD CONSTRAINT investor_provider_workflows_esign_envelope_required_check
      CHECK (esign_status = 'not_sent' OR esign_envelope_id IS NOT NULL);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname='investor_workflow_audit_provider_event_provider_check'
      AND conrelid='investor_workflow_audit'::regclass
  ) THEN
    ALTER TABLE investor_workflow_audit
      ADD CONSTRAINT investor_workflow_audit_provider_event_provider_check
      CHECK (provider_event_id IS NULL OR provider IS NOT NULL);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname='investor_workflow_audit_provider_event_fkey'
      AND conrelid='investor_workflow_audit'::regclass
  ) THEN
    ALTER TABLE investor_workflow_audit
      ADD CONSTRAINT investor_workflow_audit_provider_event_fkey
      FOREIGN KEY (provider, provider_event_id)
      REFERENCES provider_webhook_events (provider, provider_event_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname='fund_positions_investor_application_fkey'
      AND conrelid='fund_positions'::regclass
  ) THEN
    ALTER TABLE fund_positions
      ADD CONSTRAINT fund_positions_investor_application_fkey
      FOREIGN KEY (clerk_user_id)
      REFERENCES investor_applications (clerk_user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname='expressions_of_interest_investor_application_fkey'
      AND conrelid='expressions_of_interest'::regclass
  ) THEN
    ALTER TABLE expressions_of_interest
      ADD CONSTRAINT expressions_of_interest_investor_application_fkey
      FOREIGN KEY (investor_clerk_user_id)
      REFERENCES investor_applications (clerk_user_id);
  END IF;
END
$migration$;
