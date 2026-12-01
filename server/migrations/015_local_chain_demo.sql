ALTER TABLE fund_distributions
  DROP CONSTRAINT IF EXISTS fund_distributions_status_check;

ALTER TABLE fund_distributions
  ADD COLUMN IF NOT EXISTS approved_by_clerk_user_id TEXT,
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;

ALTER TABLE fund_distributions
  ADD CONSTRAINT fund_distributions_status_check
  CHECK (status IN ('draft', 'previewed', 'approved', 'recorded', 'cancelled'));

ALTER TABLE fund_distributions
  DROP CONSTRAINT IF EXISTS fund_distributions_approval_check;

ALTER TABLE fund_distributions
  ADD CONSTRAINT fund_distributions_approval_check
  CHECK (
    (status NOT IN ('approved', 'recorded')) OR
    (approved_by_clerk_user_id IS NOT NULL AND approved_at IS NOT NULL)
  );

CREATE TABLE IF NOT EXISTS investor_demo_wallets (
  application_id BIGINT PRIMARY KEY REFERENCES investor_applications(id),
  wallet_address TEXT NOT NULL CHECK (wallet_address ~ '^0x[0-9a-fA-F]{40}$'),
  assigned_by_clerk_user_id TEXT NOT NULL,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS investor_demo_wallets_address_idx
  ON investor_demo_wallets (lower(wallet_address));

CREATE TABLE IF NOT EXISTS fund_demo_chain_operations (
  operation_id UUID PRIMARY KEY,
  master_fund_id BIGINT NOT NULL REFERENCES funds(id),
  application_id BIGINT REFERENCES investor_applications(id),
  unit_ledger_entry_id BIGINT REFERENCES investor_unit_ledger(id),
  distribution_id BIGINT REFERENCES fund_distributions(id),
  action TEXT NOT NULL CHECK (action IN ('mint_units', 'burn_units', 'record_distribution')),
  status TEXT NOT NULL DEFAULT 'prepared'
    CHECK (status IN ('prepared', 'submitting', 'submitted', 'confirmed', 'failed')),
  network_name TEXT NOT NULL DEFAULT 'hardhat-local' CHECK (network_name = 'hardhat-local'),
  chain_id BIGINT NOT NULL DEFAULT 31337 CHECK (chain_id = 31337),
  contract_address TEXT CHECK (contract_address IS NULL OR contract_address ~ '^0x[0-9a-fA-F]{40}$'),
  transaction_hash TEXT CHECK (transaction_hash IS NULL OR transaction_hash ~ '^0x[0-9a-fA-F]{64}$'),
  operation_payload JSONB NOT NULL,
  error_code TEXT,
  initiated_by_clerk_user_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  submitted_at TIMESTAMPTZ,
  confirmed_at TIMESTAMPTZ,
  CHECK (
    (action IN ('mint_units', 'burn_units') AND unit_ledger_entry_id IS NOT NULL
      AND application_id IS NOT NULL AND distribution_id IS NULL) OR
    (action = 'record_distribution' AND distribution_id IS NOT NULL
      AND unit_ledger_entry_id IS NULL AND application_id IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS fund_demo_chain_operations_unit_entry_idx
  ON fund_demo_chain_operations (unit_ledger_entry_id)
  WHERE unit_ledger_entry_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS fund_demo_chain_operations_distribution_idx
  ON fund_demo_chain_operations (distribution_id)
  WHERE distribution_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS fund_demo_chain_operations_status_idx
  ON fund_demo_chain_operations (status, created_at DESC);
