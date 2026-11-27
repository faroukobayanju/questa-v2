#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:$PATH"

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MANIFEST_PATH="$REPO_ROOT/contracts/questa_vault/Cargo.toml"
WASM_PATH="$REPO_ROOT/contracts/questa_vault/target/wasm32v1-none/release/questa_vault.wasm"
ENV_LOCAL_PATH="$REPO_ROOT/frontend/.env.local"

ensure_key() {
  local name="$1"
  if ! stellar keys public-key "$name" >/dev/null 2>&1; then
    echo "Generating Stellar identity: $name"
    stellar keys generate "$name" --network testnet
  else
    echo "Reusing existing Stellar identity: $name"
  fi

  local pub
  pub="$(stellar keys public-key "$name")"
  local status
  status="$(curl -s -o /dev/null -w "%{http_code}" "https://horizon-testnet.stellar.org/accounts/${pub}")"
  if [ "$status" != "200" ]; then
    echo "Funding $name ($pub) via Testnet Friendbot..."
    stellar keys fund "$name" --network testnet
  else
    echo "Account $name ($pub) is already funded on Testnet."
  fi
}

upsert_env() {
  local file="$1"
  local key="$2"
  local value="$3"
  touch "$file"
  chmod 600 "$file"
  if grep -q "^${key}=" "$file"; then
    awk -v k="$key" -v v="$value" 'BEGIN{FS=OFS="="} $1==k{$0=k"="v} {print}' "$file" > "${file}.tmp"
    mv "${file}.tmp" "$file"
    chmod 600 "$file"
  else
    printf '%s=%s\n' "$key" "$value" >> "$file"
  fi
}

echo "==> Step 1: Ensure Testnet identities (questa-admin, questa-operator, questa-sponsor)"
ensure_key "questa-admin"
ensure_key "questa-operator"
ensure_key "questa-sponsor"

ADMIN_PUBLIC="$(stellar keys public-key questa-admin)"
OPERATOR_PUBLIC="$(stellar keys public-key questa-operator)"
SPONSOR_PUBLIC="$(stellar keys public-key questa-sponsor)"

echo "==> Step 2: Build questa_vault Soroban Wasm"
stellar contract build --manifest-path "$MANIFEST_PATH"

echo "==> Step 3: Deploy questa_vault to Stellar Testnet"
CONTRACT_ID="$(stellar contract deploy \
  --wasm "$WASM_PATH" \
  --source-account questa-admin \
  --network testnet \
  --alias questa_vault | tail -n 1 | tr -d '[:space:]')"

if [[ ! "$CONTRACT_ID" =~ ^C[A-Z0-9]{55}$ ]]; then
  echo "ERROR: Unexpected contract ID format: $CONTRACT_ID" >&2
  exit 1
fi

echo "==> Step 4: Initialize questa_vault with fee_bps = 0"
stellar contract invoke \
  --id "$CONTRACT_ID" \
  --source-account questa-admin \
  --network testnet \
  -- \
  init \
  --admin "$ADMIN_PUBLIC" \
  --treasury "$ADMIN_PUBLIC" \
  --fee_bps 0

echo "==> Step 5: Resolve native XLM SAC ID on Testnet"
XLM_SAC_ID="$(stellar contract id asset --asset native --network testnet | tail -n 1 | tr -d '[:space:]')"

echo "==> Step 6: Verify live get_stats on Stellar Testnet"
STATS_OUTPUT="$(stellar contract invoke \
  --id "$CONTRACT_ID" \
  --source-account questa-admin \
  --network testnet \
  -- \
  get_stats)"
echo "Live get_stats: $STATS_OUTPUT"

echo "==> Step 7: Write Stellar config & secrets into gitignored frontend/.env.local"
OPERATOR_SECRET="$(stellar keys secret questa-operator)"
SPONSOR_SECRET="$(stellar keys secret questa-sponsor)"

upsert_env "$ENV_LOCAL_PATH" "NEXT_PUBLIC_STELLAR_NETWORK" "testnet"
upsert_env "$ENV_LOCAL_PATH" "NEXT_PUBLIC_STELLAR_RPC_URL" "https://soroban-testnet.stellar.org"
upsert_env "$ENV_LOCAL_PATH" "NEXT_PUBLIC_STELLAR_HORIZON_URL" "https://horizon-testnet.stellar.org"
upsert_env "$ENV_LOCAL_PATH" "NEXT_PUBLIC_STELLAR_CONTRACT_ID" "$CONTRACT_ID"
upsert_env "$ENV_LOCAL_PATH" "NEXT_PUBLIC_STELLAR_XLM_SAC_ID" "$XLM_SAC_ID"
upsert_env "$ENV_LOCAL_PATH" "STELLAR_OPERATOR_SECRET" "$OPERATOR_SECRET"
upsert_env "$ENV_LOCAL_PATH" "STELLAR_SPONSOR_SECRET" "$SPONSOR_SECRET"

unset OPERATOR_SECRET SPONSOR_SECRET

echo ""
echo "============================================================"
echo "QUESTA v2 Soroban Vault Deployed to Stellar Testnet"
echo "============================================================"
echo "NEXT_PUBLIC_STELLAR_CONTRACT_ID=$CONTRACT_ID"
echo "NEXT_PUBLIC_STELLAR_XLM_SAC_ID=$XLM_SAC_ID"
echo "ADMIN_PUBLIC=$ADMIN_PUBLIC"
echo "OPERATOR_PUBLIC=$OPERATOR_PUBLIC"
echo "SPONSOR_PUBLIC=$SPONSOR_PUBLIC"
echo "Env updated (secrets redacted): $ENV_LOCAL_PATH"
echo "Explorer: https://stellar.expert/explorer/testnet/contract/$CONTRACT_ID"
echo "============================================================"
