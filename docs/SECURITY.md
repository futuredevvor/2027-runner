# Security design and review checklist

This repository is a **prototype**, not audited, not deployed and not production-ready.

## Intended on-chain invariants

- Fixed UTC activation independent of local host clock.
- No buy before the Solana Clock passes the activation time.
- Immutable creator namespace, mint, keeper, cap and cooldown.
- SOL vault PDA signs only for two reconstructed, allowlisted v2 buy CPIs, plus known system/SPL instructions needed to wrap and unwrap SOL.
- Canonical pool PDA and bonding curve PDA, SOL quote, expected program IDs, official account order and treasury ATA binding.
- Exact output and maximum input; actual locked token balance must increase by at least the requested amount; transaction fails atomically on mismatch.
- Net treasury debit bounded by maximum cost plus bounded rent allowance; minimum SOL reserve maintained.
- No sell, transfer-out, close-config, arbitrary CPI or admin withdrawal instructions.

These are design intentions enforced by source code; they do not prove the absence of bugs.

## Dependencies and limitations

- The current implementation is restricted to regular SOL-paired Pump.fun creator-fee coins and PumpSwap v2. Not all existing coins or future upgrades will be compatible.
- Pump and PumpSwap are external upgradeable programs. Their future semantics are outside this project's control. An ABI mismatch should fail rather than permit arbitrary routing. A deployed integration and SBF build must be tested separately.
- The authorized keeper chooses trade timing and amount. Quoting is not a trusted oracle. Market manipulation, malicious keeper pricing, front-running, MEV or unstable liquidity can cause economic loss even if the contract enforces a cost cap and exact output. Caps/cooldowns are rate limits, not price integrity guarantees.
- If the keeper key is lost, the protocol has no rotation path. If an immutable program is broken, treasury funds can be permanently inaccessible. If the program is still upgradeable, the upgrade authority can change these properties. No liquidity or return is guaranteed.
- The treasury base-token account is intended to hold tokens permanently, not automatically burn them. External mint freeze authority or token extensions can affect functionality.
- Fee sharing applies to eligible creator revenue, not all platform trading fees. Fees paid before routing are outside this program.
- The SOL reserve and minimum executable trade mean small residual balances remain. Some funding may be spent on external program account rent. Stats report net SOL change, not total DEX fee or gross swap volume.
- All mainnet operations are explicit opt-ins. Fee routing is irreversible once the sharing config admin is revoked.
- Host unit tests and ABI fixture tests are not integration tests or an audit.

## Review checklist

1. Verify exact deployed Pump instructions and accounts against chain simulation.
2. Build SBF and examine stack/compute limits. Run controlled-clock integration tests.
3. Adversarially test account aliases, unauthorized keeper, noncanonical pools, alternate mints, before-start clock, invalid amounts, insufficient reserves, direct SOL and WSOL donations, and failures during CPI.
4. Independently audit PDA signer propagation, SPL raw layouts, and economic exposure.
5. Verify deployed bytecode, upgrade authority and sharing config publicly before any claim of immutability.
