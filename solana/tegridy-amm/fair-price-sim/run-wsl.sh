#!/usr/bin/env bash
# TEST ONLY. Builds cp-swap from this checkout the way mainnet takes it now (cargo build-sbf
# 2.3.0, platform-tools v1.54, --arch v3, -- --locked), then runs fair-price-sim's tests against
# it and the deployed source's own v3 build. Run in WSL Ubuntu: Windows' App Control blocks
# freshly built test executables. Writes only under ~/build/fair-price-v3 and ~/build/fp-sim.
#   FP_BASE_SO=<c24947dfb's v3 build, sha256 3bc4fd2c...> [FP_CPI_SO=<cpi_caller.so>] bash run-wsl.sh
# On trunk the base is trunk's own v3 build without the rule (the sweep pack's file, sha256
# 7c4616cf...): FP_BASE_SO=<it> FP_BASE_SHA256=7c4616cf bash run-wsl.sh. tests/sdk_parity.rs
# builds ../jupiter-sdk too, which is copied beside the crate.
set -euo pipefail
export PATH=$HOME/.local/share/solana/install/releases/2.3.0/solana-release/bin:$HOME/.cargo/bin:$PATH
HERE=$(cd "$(dirname "$0")" && pwd)
AMM=$(dirname "$HERE")
: "${FP_BASE_SO:?name the deployed source s v3 build: c24947dfb built with --arch v3, sha256 3bc4fd2c...}"
B=$HOME/build/fair-price-v3
S=$HOME/build/fp-sim
mkdir -p "$B/tegridy-amm" "$S/crate"

rsync -a --delete --exclude target --exclude node_modules --exclude .anchor --exclude fair-price-sim "$AMM/" "$B/tegridy-amm/"
(cd "$B/tegridy-amm/programs/cp-swap" && cargo build-sbf --tools-version v1.54 --arch v3 -- --locked) > "$B/build.log" 2>&1 \
  || { tail -30 "$B/build.log"; exit 1; }
if grep -q "exceeded max offset" "$B/build.log"; then echo "SBF stack frame overflow"; grep -B3 "exceeded max offset" "$B/build.log"; exit 1; fi
FP_NEW_SO=$B/tegridy-amm/target/deploy/raydium_cp_swap.so
echo "new build: $(stat -c %s "$FP_NEW_SO") B, sha256 $(sha256sum "$FP_NEW_SO" | cut -d' ' -f1)"

if [ -z "${FP_CPI_SO:-}" ]; then
  rsync -a --delete --exclude target "$AMM/tests/cpi-caller/" "$B/cpi-caller/"
  (cd "$B/cpi-caller" && cargo build-sbf --tools-version v1.54 --arch v3 -- --locked) > "$B/cpi-build.log" 2>&1 \
    || { tail -30 "$B/cpi-build.log"; exit 1; }
  FP_CPI_SO=$B/cpi-caller/target/deploy/cpi_caller.so
fi

rsync -a --delete --exclude target "$HERE/" "$S/crate/"
rsync -a --delete --exclude target "$AMM/jupiter-sdk/" "$S/jupiter-sdk/"
export FP_NEW_SO FP_BASE_SO FP_CPI_SO FP_FIXTURES=$S/crate/fixtures
cd "$S/crate"
CARGO_TARGET_DIR=$S/target cargo test --locked -- --test-threads=1 --nocapture
