# Deployment and operations

**Prototype only. Do not direct real creator fees here until an independent audit, SBF build and two real CPI integration tests (before and after migration) are complete.** Creator-fee routing may be irreversible.

## 1. Prepare

1. Confirm the supplied mint is the intended Pump.fun mint, paired with SOL and eligible for creator fees. Confirm the actual current coin creator and any existing sharing configuration.
2. Install compatible Rust, Solana/Agave CLI and Anchor 0.31.1. Run `npm ci`, `npm run build`, `npm test`, and `cargo test --locked --workspace`.
3. Generate a deployed program keypair locally with `anchor build` then run `anchor keys sync` (synchronizes the program ID). Rebuild. Confirm `declare_id!` and Anchor configuration match.
4. Build the SBF artifact, deploy to a test cluster with the required Pump programs, and exercise transactions using that deployment. A regular host build does not verify Solana SBF stack limits or deployed CPI compatibility.
5. Test the pre-date rejection, exact date boundary (controlled test clock), wrong keeper, wrong mint, bad pool, overspend, cooldown, fee distribution, balance accounting, migration and unavailable sale route. Test a nonzero wrapped SOL ATA.
6. Verify external program IDs, official IDL versions and actual live SDK behavior; Pump programs may change independently.

## 2. Configure a reviewed deployment

```bash
cp .env.example .env
# edit .env; use public keys only except the local filesystem path to the signer
# deployment example only; do not run on mainnet before the preceding checklist
anchor deploy --provider.cluster devnet
npm run init
# After simulation and independent verification:
npm run init -- --execute
npm run status
```

The controller uses `CREATOR` as namespace and signer at initialization. The `KEEPER` public key is immutable and should be a separately funded, monitored signer; losing it blocks buybacks. The initial reserve is funded from the creator signer.

Keep the upgrade authority during testing; upgradeable programs cannot promise immutable behavior. After independent audit and verified deployment, consider permanently removing the upgrade authority with the Solana CLI's `program set-upgrade-authority ... --final` command. Confirm the exact address and consequences. Do not revoke an untested program.

## 3. Fee routing

```bash
npm run route-fees
# irreversible, only after completed review:
npm run route-fees -- --execute --confirm-irreversible
npm run status
```

The route script uses official Pump creator-fee sharing and sets the treasury as sole shareholder. That final update revokes sharing admin. Do not execute if the existing mint has a revoked configuration pointing elsewhere. If the combined fee sweep and update is too large, sweep separately using the documented SDK and then retry, checking for new pending fees. If the fee route has already been finalized, verify it without mutating it.

Any fees previously paid to a normal wallet remain there; the creator can explicitly transfer historical proceeds to the verified treasury PDA if desired. Neither a script nor this program can seize arbitrary past wallet balances. Only the mint's designated creator-fee revenue can be routed.

## 4. Keeper

Use a separate local `KEYPAIR` matching the immutable keeper public key. Keep it funded for network fees and ATA creation. Start the keeper in preview:

```bash
npm run keeper -- --once
```

A live keeper must be started by the operator after all checks. It waits until the cluster timestamp reaches Jan 1; then it loops at the configured interval.

```bash
npm run keeper -- --execute
```

Use a process supervisor to restart on failure (e.g. systemd with `Restart=on-failure`). Never put a private key in CI or on GitHub. Logs contain signatures and addresses only. Monitor `npm run status`, vault balances, distribution, transaction errors, and keeper uptime. The program itself cannot initiate transactions.

## 5. Publishing the source

```bash
git init -b main
git add .
git commit -m "Initial 2027 buyback protocol prototype"
gh repo create pump-buyback-2027 --public --source=. --remote=origin --push
```

You need an authenticated GitHub account and should choose visibility deliberately. Publishing does not deploy the code or activate any buybacks. Do not assert live operation until there are verifiable deployed addresses, finalized routing and transactions.
