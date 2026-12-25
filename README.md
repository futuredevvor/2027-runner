# 2027 Buyback Protocol

**Date-locked creator-fee buybacks for Solana / Pump.fun**

`Target mint`: [`Gh2c7Fa4cCFNwNZ6f93RaHM3grT8TYwJDvY8u689t8Nu`](https://solscan.io/token/Gh2c7Fa4cCFNwNZ6f93RaHM3grT8TYwJDvY8u689t8Nu)

`Activation`: **January 1, 2027 · 00:00:00 UTC**  
`Fee allocation`: **100% of eligible creator fees** (once configured)  
`Status`: **Prototype · not deployed · not audited**

## Overview

The protocol is designed to route a SOL-paired Pump.fun coin's eligible creator fees to a deterministic Solana treasury. Starting at the activation timestamp, an authorized keeper can collect accrued fees and trigger on-chain token buybacks on the bonding curve or the canonical PumpSwap pool after graduation.

The program is intentionally narrow: it signs for its treasury PDA only inside an allowlisted buy instruction, requires the specified mint and treasury-owned token account, and applies an immutable activation time, batch spending cap, cooldown and reserve. Purchased tokens remain in the treasury's associated token account; the protocol does not implement a sell or withdrawal operation.

> This is source code for a proposed mechanism, not proof of fee routing, deployment, execution, or future returns. The target mint was supplied by the requester and has not been independently verified on-chain.

## Architecture

```mermaid
flowchart LR
    A["Pump.fun trading"] --> C["Creator fee vault"]
    B["PumpSwap trading"] --> C
    C --> D["Fee sharing: 10,000 bps"]
    D --> E["SOL treasury PDA"]
    F["Solana Clock: Jan 1, 2027 UTC"] --> G["Authorized keeper / date gate"]
    E --> G
    G --> H["Pump / canonical PumpSwap buy_v2"]
    H --> I["Treasury token ATA"]
```

| Parameter | Value |
|---|---|
| Activation timestamp | `1798761600` |
| Quote currency | SOL / wrapped SOL |
| Fee target | Eligible creator share only |
| Treasury | Program-derived system account |
| Trade venues | Pump bonding curve, canonical PumpSwap v2 |
| Token custody | Locked in treasury ATA, not burned |
| Execution | Keeper-signed, date enforced on-chain |
| Example maximum batch | 1 SOL, including rent allowance |
| Example keeper trade limit | 0.1 SOL per buy |
| Example cooldown | 60 seconds |

The example limits are configurable **at initialization**. They are not hard-coded promises about how much will be purchased or when each transaction will succeed. Actual buybacks depend on accumulated fees, liquidity, network state and a running keeper.

## Repository

```text
programs/buyback_2027/
  src/lib.rs         Anchor program: immutable activation, limits, validated CPI
scripts/
  common.ts          PDA derivation, cluster time and transaction utilities
  init.ts            Initialize config and fund treasury reserve
  route-fees.ts      Prepare official fee-sharing configuration
  trade.ts           Quote and construct the buyback instruction
  keeper.ts          Collect fees and execute buybacks
  status.ts          Inspect configuration, routing and treasury holdings
tests/
  protocol.test.ts   SDK ABI, PDA, timestamp and policy tests
docs/
  DEPLOYMENT.md      Deployment and operational checklist
  SECURITY.md        Design boundaries and limitations
.github/workflows/
  ci.yml             Rust and TypeScript checks
```

## Local development

Prerequisites: Node.js 22+, Rust, Anchor CLI 0.31.1 and Solana/Agave tooling for SBF deployment.

```bash
npm ci
npm run build
npm test
cargo test --locked --workspace
```

The program compiles and its native Rust tests pass; TypeScript type checking and offline tests pass. No SBF build, live Pump/PumpSwap CPI test, production deploy or security audit has been completed.

Copy `.env.example` to `.env` and fill in the deployed program ID, creator and keeper addresses, RPC and local keypair path. Never commit signing keys.

```bash
# Safe preview / local simulation; no broadcast
npm run init
npm run route-fees
npm run status
npm run keeper -- --once
```

See [Deployment](docs/DEPLOYMENT.md) before considering any real transactions. Do not permanently route fees to an untested program.

## Implementation notes

- The Pump Fees program's fee-sharing config can designate the treasury as the sole shareholder. The final update revokes its admin; it is irreversible.
- Fees already paid to an earlier creator/shareholder are not recoverable automatically. The share update settles pending amounts to existing shareholders before applying the new allocation.
- Protocol fees, LP fees, cashback, holder rewards and other recipients' revenue are not creator revenue.
- Solana programs do not wake up on a timer: the keeper submits transactions. On-chain Clock prevents buys before activation.
- The keeper uses published Pump SDK quotations and explicit maximum input. It cannot guarantee favorable prices, full fee collection, liquidity or protection against front-running.
- Supported scope is standard SOL-paired creator-fee coins. Non-SOL quotes, cashback pools, holder-reward coins, external venues and unsupported protocol upgrades are deliberately excluded.

## References

- [Official Pump public docs](https://github.com/pump-fun/pump-public-docs)
- [Creator fee sharing](https://github.com/pump-fun/pump-public-docs/blob/main/docs/instructions/CREATOR_FEE_SHARING.md)
- [Pump IDL](https://github.com/pump-fun/pump-public-docs/blob/main/idl/pump.json)
- [PumpSwap IDL](https://github.com/pump-fun/pump-public-docs/blob/main/idl/pump_amm.json)
- [Pump SDK](https://www.npmjs.com/package/@pump-fun/pump-sdk)
- [PumpSwap SDK](https://www.npmjs.com/package/@pump-fun/pump-swap-sdk)

## License

MIT. This independent prototype is not affiliated with Pump.fun.
