CREATE TABLE IF NOT EXISTS funds (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name TEXT NOT NULL,
  fund_type TEXT NOT NULL CHECK (fund_type IN ('master', 'underlying')),
  asset_class TEXT CHECK (asset_class IN ('private_equity', 'private_credit')),
  currency_code CHAR(3) NOT NULL CHECK (currency_code ~ '^[A-Z]{3}$'),
  token_symbol TEXT,
  token_units_per_fund_unit NUMERIC(24, 10) CHECK (token_units_per_fund_unit IS NULL OR token_units_per_fund_unit > 0),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'closed')),
  description TEXT,
  source_reference TEXT,
  created_by_clerk_user_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((fund_type = 'master' AND asset_class IS NULL) OR (fund_type = 'underlying' AND asset_class IS NOT NULL)),
  CHECK ((token_symbol IS NULL AND token_units_per_fund_unit IS NULL) OR
         (token_symbol IS NOT NULL AND token_units_per_fund_unit IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS funds_type_status_idx ON funds (fund_type, status, name);

CREATE TABLE IF NOT EXISTS fund_holdings (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  master_fund_id BIGINT NOT NULL REFERENCES funds(id),
  underlying_fund_id BIGINT NOT NULL REFERENCES funds(id),
  status TEXT NOT NULL DEFAULT 'selected' CHECK (status IN ('selected', 'active', 'exited')),
  selected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  source_reference TEXT,
  manager_note TEXT,
  created_by_clerk_user_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (master_fund_id, underlying_fund_id),
  CHECK (master_fund_id <> underlying_fund_id)
);

CREATE TABLE IF NOT EXISTS fund_commitments (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  holding_id BIGINT NOT NULL REFERENCES fund_holdings(id),
  commitment_amount NUMERIC(24, 2) NOT NULL CHECK (commitment_amount > 0),
  currency_code CHAR(3) NOT NULL CHECK (currency_code ~ '^[A-Z]{3}$'),
  commitment_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'cancelled')),
  source_reference TEXT NOT NULL,
  source_note TEXT,
  created_by_clerk_user_id TEXT NOT NULL,
  reviewed_by_clerk_user_id TEXT,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS fund_commitment_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  commitment_id BIGINT NOT NULL REFERENCES fund_commitments(id),
  event_type TEXT NOT NULL CHECK (event_type IN ('capital_call', 'capital_contributed', 'commitment_returned')),
  amount NUMERIC(24, 2) NOT NULL CHECK (amount > 0),
  currency_code CHAR(3) NOT NULL CHECK (currency_code ~ '^[A-Z]{3}$'),
  effective_at TIMESTAMPTZ NOT NULL,
  source_reference TEXT NOT NULL,
  source_note TEXT,
  recorded_by_clerk_user_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS fund_commitment_events_commitment_idx
  ON fund_commitment_events (commitment_id, effective_at DESC);

CREATE TABLE IF NOT EXISTS fund_valuation_inputs (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  master_fund_id BIGINT NOT NULL REFERENCES funds(id),
  holding_id BIGINT REFERENCES fund_holdings(id),
  input_type TEXT NOT NULL CHECK (input_type IN ('holding_value', 'cash_asset', 'other_asset')),
  line_item_key TEXT NOT NULL,
  value_amount NUMERIC(24, 2) NOT NULL CHECK (value_amount >= 0),
  currency_code CHAR(3) NOT NULL CHECK (currency_code ~ '^[A-Z]{3}$'),
  valuation_as_of TIMESTAMPTZ NOT NULL,
  source_name TEXT NOT NULL,
  source_reference TEXT NOT NULL,
  source_note TEXT,
  source_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  submitted_by_clerk_user_id TEXT NOT NULL,
  reviewed_by_clerk_user_id TEXT,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((input_type = 'holding_value' AND holding_id IS NOT NULL) OR (input_type <> 'holding_value' AND holding_id IS NULL))
);

CREATE INDEX IF NOT EXISTS fund_valuation_inputs_asof_idx
  ON fund_valuation_inputs (master_fund_id, status, valuation_as_of DESC);
CREATE INDEX IF NOT EXISTS fund_valuation_inputs_holding_idx
  ON fund_valuation_inputs (holding_id, status, valuation_as_of DESC);

CREATE TABLE IF NOT EXISTS fund_expenses_liabilities (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  master_fund_id BIGINT NOT NULL REFERENCES funds(id),
  entry_type TEXT NOT NULL CHECK (entry_type IN ('expense', 'liability')),
  description TEXT NOT NULL,
  amount NUMERIC(24, 2) NOT NULL CHECK (amount >= 0),
  currency_code CHAR(3) NOT NULL CHECK (currency_code ~ '^[A-Z]{3}$'),
  effective_as_of TIMESTAMPTZ NOT NULL,
  due_date DATE,
  source_reference TEXT NOT NULL,
  source_note TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  submitted_by_clerk_user_id TEXT NOT NULL,
  reviewed_by_clerk_user_id TEXT,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS fund_expenses_liabilities_asof_idx
  ON fund_expenses_liabilities (master_fund_id, status, effective_as_of DESC);

CREATE TABLE IF NOT EXISTS investor_commitments (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  application_id BIGINT NOT NULL REFERENCES investor_applications(id),
  master_fund_id BIGINT NOT NULL REFERENCES funds(id),
  requested_amount NUMERIC(24, 2) NOT NULL CHECK (requested_amount > 0),
  currency_code CHAR(3) NOT NULL CHECK (currency_code ~ '^[A-Z]{3}$'),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'documents_sent', 'signed', 'approved', 'rejected', 'cancelled')),
  source_reference TEXT,
  agreement_envelope_id TEXT UNIQUE,
  agreement_version TEXT,
  signed_at TIMESTAMPTZ,
  review_note TEXT,
  reviewed_by_clerk_user_id TEXT,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS investor_commitments_application_idx
  ON investor_commitments (application_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS investor_commitments_active_one_per_fund_idx
  ON investor_commitments (application_id, master_fund_id)
  WHERE status IN ('pending', 'documents_sent', 'signed');

CREATE TABLE IF NOT EXISTS investor_capital_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  application_id BIGINT NOT NULL REFERENCES investor_applications(id),
  master_fund_id BIGINT NOT NULL REFERENCES funds(id),
  event_type TEXT NOT NULL CHECK (event_type IN ('capital_received', 'capital_returned')),
  amount NUMERIC(24, 2) NOT NULL CHECK (amount > 0),
  currency_code CHAR(3) NOT NULL CHECK (currency_code ~ '^[A-Z]{3}$'),
  effective_at TIMESTAMPTZ NOT NULL,
  source_reference TEXT NOT NULL,
  source_note TEXT,
  recorded_by_clerk_user_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS investor_capital_events_application_idx
  ON investor_capital_events (application_id, effective_at DESC);

CREATE TABLE IF NOT EXISTS investor_unit_ledger (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  application_id BIGINT NOT NULL REFERENCES investor_applications(id),
  master_fund_id BIGINT NOT NULL REFERENCES funds(id),
  entry_type TEXT NOT NULL CHECK (entry_type IN ('issue', 'redeem', 'correction')),
  units_delta NUMERIC(24, 10) NOT NULL CHECK (units_delta <> 0),
  effective_at TIMESTAMPTZ NOT NULL,
  source_reference TEXT NOT NULL,
  source_note TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_by_clerk_user_id TEXT NOT NULL,
  reviewed_by_clerk_user_id TEXT,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS investor_unit_ledger_balance_idx
  ON investor_unit_ledger (master_fund_id, application_id, status, effective_at);

CREATE TABLE IF NOT EXISTS fund_nav_snapshots (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  master_fund_id BIGINT NOT NULL REFERENCES funds(id),
  reporting_date DATE NOT NULL,
  valuation_as_of TIMESTAMPTZ NOT NULL,
  currency_code CHAR(3) NOT NULL CHECK (currency_code ~ '^[A-Z]{3}$'),
  total_assets NUMERIC(24, 2) NOT NULL CHECK (total_assets >= 0),
  total_expenses NUMERIC(24, 2) NOT NULL CHECK (total_expenses >= 0),
  total_liabilities NUMERIC(24, 2) NOT NULL CHECK (total_liabilities >= 0),
  net_assets NUMERIC(24, 2) NOT NULL,
  units_outstanding NUMERIC(24, 10) NOT NULL CHECK (units_outstanding > 0),
  nav_per_unit NUMERIC(24, 10) NOT NULL,
  calculation_method TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  submitted_by_clerk_user_id TEXT NOT NULL,
  reviewed_by_clerk_user_id TEXT,
  review_note TEXT,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (net_assets = total_assets - total_expenses - total_liabilities)
);

CREATE INDEX IF NOT EXISTS fund_nav_snapshots_reporting_idx
  ON fund_nav_snapshots (master_fund_id, status, reporting_date DESC);

CREATE TABLE IF NOT EXISTS fund_nav_snapshot_sources (
  snapshot_id BIGINT NOT NULL REFERENCES fund_nav_snapshots(id) ON DELETE CASCADE,
  valuation_input_id BIGINT REFERENCES fund_valuation_inputs(id),
  expense_liability_id BIGINT REFERENCES fund_expenses_liabilities(id),
  CHECK ((valuation_input_id IS NOT NULL AND expense_liability_id IS NULL) OR
         (valuation_input_id IS NULL AND expense_liability_id IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS fund_nav_snapshot_valuation_source_unique_idx
  ON fund_nav_snapshot_sources (snapshot_id, valuation_input_id)
  WHERE valuation_input_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS fund_nav_snapshot_adjustment_source_unique_idx
  ON fund_nav_snapshot_sources (snapshot_id, expense_liability_id)
  WHERE expense_liability_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS fund_reports (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  master_fund_id BIGINT NOT NULL REFERENCES funds(id),
  title TEXT NOT NULL,
  reporting_period_start DATE NOT NULL,
  reporting_period_end DATE NOT NULL,
  document_reference TEXT NOT NULL,
  source_note TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  submitted_by_clerk_user_id TEXT NOT NULL,
  reviewed_by_clerk_user_id TEXT,
  reviewed_at TIMESTAMPTZ,
  review_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (reporting_period_start <= reporting_period_end)
);

CREATE INDEX IF NOT EXISTS fund_reports_investor_idx
  ON fund_reports (master_fund_id, status, reporting_period_end DESC);

CREATE TABLE IF NOT EXISTS fund_distributions (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  master_fund_id BIGINT NOT NULL REFERENCES funds(id),
  distribution_date DATE NOT NULL,
  currency_code CHAR(3) NOT NULL CHECK (currency_code ~ '^[A-Z]{3}$'),
  total_amount NUMERIC(24, 2) NOT NULL CHECK (total_amount > 0),
  allocation_method TEXT NOT NULL DEFAULT 'admin_entered'
    CHECK (allocation_method = 'admin_entered'),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'previewed', 'cancelled')),
  source_reference TEXT NOT NULL,
  source_note TEXT,
  created_by_clerk_user_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS fund_distribution_allocations (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  distribution_id BIGINT NOT NULL REFERENCES fund_distributions(id) ON DELETE CASCADE,
  application_id BIGINT NOT NULL REFERENCES investor_applications(id),
  amount NUMERIC(24, 2) NOT NULL CHECK (amount > 0),
  currency_code CHAR(3) NOT NULL CHECK (currency_code ~ '^[A-Z]{3}$'),
  source_reference TEXT NOT NULL,
  created_by_clerk_user_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (distribution_id, application_id)
);

CREATE TABLE IF NOT EXISTS fund_audit_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_clerk_user_id TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id BIGINT NOT NULL,
  event_type TEXT NOT NULL,
  source_reference TEXT,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS fund_audit_events_entity_idx
  ON fund_audit_events (entity_type, entity_id, created_at DESC);

CREATE TABLE IF NOT EXISTS fund_tokenization_previews (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  master_fund_id BIGINT NOT NULL REFERENCES funds(id),
  application_id BIGINT NOT NULL REFERENCES investor_applications(id),
  units_snapshot NUMERIC(24, 10) NOT NULL CHECK (units_snapshot > 0),
  token_payload JSONB NOT NULL,
  simulation_only BOOLEAN NOT NULL DEFAULT TRUE CHECK (simulation_only = TRUE),
  created_by_clerk_user_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS fund_distribution_previews (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  distribution_id BIGINT NOT NULL REFERENCES fund_distributions(id) ON DELETE CASCADE,
  preview_payload JSONB NOT NULL,
  simulation_only BOOLEAN NOT NULL DEFAULT TRUE CHECK (simulation_only = TRUE),
  created_by_clerk_user_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
