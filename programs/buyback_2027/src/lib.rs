use anchor_lang::prelude::*;
use anchor_lang::solana_program::pubkey;
use anchor_lang::solana_program::{
    instruction::{AccountMeta, Instruction},
    program::invoke_signed,
    system_instruction,
};

declare_id!("G9845UW5TfcXQDzsqus87kExkZvWLzKDR3ZVgm2onA97");

pub const START_TS: i64 = 1_798_761_600; // 2027-01-01 00:00:00 UTC
pub const RESERVE: u64 = 2_000_000;
pub const RENT_OVERHEAD: u64 = 15_000_000;
const MIN_COOLDOWN: u32 = 30;
const PUMP: Pubkey = pubkey!("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");
const AMM: Pubkey = pubkey!("pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA");
const TOKEN: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN_2022: Pubkey = pubkey!("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const ATA: Pubkey = pubkey!("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const WSOL: Pubkey = pubkey!("So11111111111111111111111111111111111111112");
const BUY_V2: [u8; 8] = [184, 23, 238, 97, 103, 197, 211, 61];
const CURVE_DISCRIMINATOR: [u8; 8] = [23, 183, 248, 55, 96, 216, 172, 96];
const POOL_DISCRIMINATOR: [u8; 8] = [241, 154, 109, 4, 17, 177, 109, 188];

#[program]
pub mod buyback_2027 {
    use super::*;
    pub fn initialize(
        ctx: Context<Initialize>,
        keeper: Pubkey,
        max_batch: u64,
        cooldown: u32,
    ) -> Result<()> {
        require!(
            max_batch > RENT_OVERHEAD && cooldown >= MIN_COOLDOWN,
            BuybackError::InvalidPolicy
        );
        require!(keeper != Pubkey::default(), BuybackError::InvalidPolicy);
        require!(
            ctx.accounts.mint.key() != WSOL && valid_token_program(*ctx.accounts.mint.owner),
            BuybackError::InvalidMint
        );
        let c = &mut ctx.accounts.config;
        c.creator = ctx.accounts.creator.key();
        c.mint = ctx.accounts.mint.key();
        c.keeper = keeper;
        c.token_program = *ctx.accounts.mint.owner;
        c.max_batch = max_batch;
        c.cooldown = cooldown;
        c.bump = ctx.bumps.config;
        c.vault_bump = ctx.bumps.vault;
        c.last_buy_ts = 0;
        c.total_spent = 0;
        c.total_bought = 0;
        c.buy_count = 0;
        emit!(Initialized {
            config: c.key(),
            mint: c.mint,
            vault: ctx.accounts.vault.key(),
            keeper,
            start_ts: START_TS
        });
        Ok(())
    }

    /// The CPI is assembled here, not supplied by the caller. Only the two
    /// v2 exact-output buy instructions are permitted; there is no sell or withdrawal.
    pub fn execute_buyback<'info>(
        ctx: Context<'_, '_, 'info, 'info, ExecuteBuyback<'info>>,
        venue: u8,
        amount_out: u64,
        max_cost: u64,
    ) -> Result<()> {
        let c = &mut ctx.accounts.config;
        let now = Clock::get()?.unix_timestamp;
        check_policy(
            now,
            c.last_buy_ts,
            c.cooldown,
            c.max_batch,
            amount_out,
            max_cost,
            ctx.accounts.vault.lamports(),
        )?;
        let vault = ctx.accounts.vault.to_account_info();
        let base = ctx.accounts.base_ata.to_account_info();
        let quote = ctx.accounts.quote_ata.to_account_info();
        let vkey = vault.key();
        let mint = c.mint;
        let token_program = c.token_program;
        require_keys_eq!(
            base.key(),
            ata(vkey, mint, token_program),
            BuybackError::InvalidAccount
        );
        let before_tokens = token_amount(&base, mint, vkey, token_program)?;
        require_keys_eq!(
            quote.key(),
            ata(vkey, WSOL, TOKEN),
            BuybackError::InvalidAccount
        );
        let before_sol = vault.lamports();
        let config_key = c.key();
        let bump = [c.vault_bump];
        let seeds: &[&[u8]] = &[b"vault", config_key.as_ref(), &bump];
        let signer = &[seeds];
        let a = ctx.remaining_accounts;
        let (program, user_index, writable): (Pubkey, usize, &[usize]) = match venue {
            0 => {
                require!(a.len() == 27, BuybackError::InvalidAccount);
                verify_curve(a, mint, vkey, base.key(), quote.key(), token_program)?;
                (
                    PUMP,
                    13,
                    &[6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 20, 21],
                )
            }
            1 => {
                require!(a.len() == 17, BuybackError::InvalidAccount);
                verify_pool(a, mint, vkey, base.key(), quote.key(), token_program)?;
                // Fund the canonical WSOL ATA inside this same instruction. The
                // keeper creates the ATA outside via idempotent ATA creation.
                token_amount(&quote, WSOL, vkey, TOKEN)?;
                invoke_signed(
                    &system_instruction::transfer(&vkey, &quote.key(), max_cost),
                    &[
                        vault.clone(),
                        quote.clone(),
                        ctx.accounts.system_program.to_account_info(),
                    ],
                    signer,
                )?;
                // SPL Token SyncNative (17). Never sign any caller-supplied token instruction.
                invoke_signed(
                    &Instruction {
                        program_id: TOKEN,
                        accounts: vec![AccountMeta::new(quote.key(), false)],
                        data: vec![17],
                    },
                    &[
                        quote.clone(),
                        ctx.accounts.spl_token_program.to_account_info(),
                    ],
                    signer,
                )?;
                (AMM, 1, &[0, 1, 5, 6, 7, 8, 12, 14])
            }
            _ => return err!(BuybackError::InvalidVenue),
        };
        require_keys_eq!(
            ctx.accounts.venue_program.key(),
            program,
            BuybackError::InvalidVenue
        );
        require!(
            ctx.accounts.venue_program.executable,
            BuybackError::InvalidVenue
        );
        // Reject spoofing the funding or custody accounts in unrelated slots.
        let (base_index, quote_index) = if venue == 0 { (14, 15) } else { (5, 6) };
        for (i, ai) in a.iter().enumerate() {
            if ai.key() == vkey {
                require!(i == user_index, BuybackError::InvalidAccount);
            }
            if ai.key() == base.key() {
                require!(i == base_index, BuybackError::InvalidAccount);
            }
            if ai.key() == quote.key() {
                require!(i == quote_index, BuybackError::InvalidAccount);
            }
        }
        let mut data = BUY_V2.to_vec();
        data.extend_from_slice(&amount_out.to_le_bytes());
        data.extend_from_slice(&max_cost.to_le_bytes());
        if venue == 0 {
            data.push(0);
        } // partial_fill = false
        let metas = a
            .iter()
            .enumerate()
            .map(|(i, ai)| {
                if writable.contains(&i) {
                    AccountMeta::new(ai.key(), i == user_index)
                } else {
                    AccountMeta::new_readonly(ai.key(), i == user_index)
                }
            })
            .collect();
        let mut infos = a.to_vec();
        infos.push(ctx.accounts.venue_program.to_account_info());
        invoke_signed(
            &Instruction {
                program_id: program,
                accounts: metas,
                data,
            },
            &infos,
            signer,
        )?;
        if venue == 1 {
            // SPL Token CloseAccount (9): all unspent WSOL and account rent
            // return to the vault, never to the keeper.
            invoke_signed(
                &Instruction {
                    program_id: TOKEN,
                    accounts: vec![
                        AccountMeta::new(quote.key(), false),
                        AccountMeta::new(vkey, false),
                        AccountMeta::new_readonly(vkey, true),
                    ],
                    data: vec![9],
                },
                &[
                    quote.clone(),
                    vault.clone(),
                    vault.clone(),
                    ctx.accounts.spl_token_program.to_account_info(),
                ],
                signer,
            )?;
        }
        let bought = token_amount(&base, mint, vkey, token_program)?
            .checked_sub(before_tokens)
            .ok_or(BuybackError::InsufficientOutput)?;
        require!(bought >= amount_out, BuybackError::InsufficientOutput);
        let spent = before_sol.saturating_sub(vault.lamports());
        require!(
            spent
                <= max_cost
                    .checked_add(RENT_OVERHEAD)
                    .ok_or(BuybackError::Arithmetic)?
                && vault.lamports() >= RESERVE,
            BuybackError::Overspend
        );
        c.last_buy_ts = now;
        c.total_spent = c
            .total_spent
            .checked_add(spent)
            .ok_or(BuybackError::Arithmetic)?;
        c.total_bought = c
            .total_bought
            .checked_add(bought)
            .ok_or(BuybackError::Arithmetic)?;
        c.buy_count = c.buy_count.checked_add(1).ok_or(BuybackError::Arithmetic)?;
        emit!(BuybackExecuted {
            config: c.key(),
            mint,
            venue,
            spent,
            bought,
            timestamp: now
        });
        Ok(())
    }
}

fn valid_token_program(key: Pubkey) -> bool {
    key == TOKEN || key == TOKEN_2022
}
fn pda(program: Pubkey, seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &program).0
}
fn ata(owner: Pubkey, mint: Pubkey, token: Pubkey) -> Pubkey {
    pda(ATA, &[owner.as_ref(), token.as_ref(), mint.as_ref()])
}
fn key_at(a: &[AccountInfo], i: usize, k: Pubkey) -> Result<()> {
    require_keys_eq!(a[i].key(), k, BuybackError::InvalidAccount);
    Ok(())
}
fn token_amount(ai: &AccountInfo, mint: Pubkey, authority: Pubkey, program: Pubkey) -> Result<u64> {
    require_keys_eq!(*ai.owner, program, BuybackError::InvalidAccount);
    let d = ai.try_borrow_data()?;
    // SPL Token and Token-2022 share the 165-byte base account layout.
    require!(
        d.len() >= 165
            && &d[0..32] == mint.as_ref()
            && &d[32..64] == authority.as_ref()
            && d[108] == 1
            && d[72..76] == [0; 4]
            && d[129..133] == [0; 4],
        BuybackError::InvalidAccount
    );
    Ok(u64::from_le_bytes(d[64..72].try_into().unwrap()))
}
fn verify_curve(
    a: &[AccountInfo],
    mint: Pubkey,
    vault: Pubkey,
    base: Pubkey,
    quote: Pubkey,
    token: Pubkey,
) -> Result<()> {
    key_at(a, 1, mint)?;
    key_at(a, 2, WSOL)?;
    key_at(a, 3, token)?;
    key_at(a, 4, TOKEN)?;
    key_at(a, 5, ATA)?;
    key_at(a, 10, pda(PUMP, &[b"bonding-curve", mint.as_ref()]))?;
    key_at(a, 13, vault)?;
    key_at(a, 14, base)?;
    key_at(a, 15, quote)?;
    key_at(a, 24, anchor_lang::system_program::ID)?;
    key_at(a, 26, PUMP)?;
    require_keys_eq!(*a[10].owner, PUMP, BuybackError::InvalidAccount);
    let d = a[10].try_borrow_data()?;
    require!(
        d.len() >= 115 && d[0..8] == CURVE_DISCRIMINATOR && d[48] == 0,
        BuybackError::InvalidAccount
    );
    require!(
        &d[83..115] == WSOL.as_ref() || d[83..115] == [0; 32],
        BuybackError::InvalidAccount
    );
    Ok(())
}
fn verify_pool(
    a: &[AccountInfo],
    mint: Pubkey,
    vault: Pubkey,
    base: Pubkey,
    quote: Pubkey,
    token: Pubkey,
) -> Result<()> {
    let creator = pda(PUMP, &[b"pool-authority", mint.as_ref()]);
    let pool = pda(
        AMM,
        &[
            b"pool",
            &[0, 0],
            creator.as_ref(),
            mint.as_ref(),
            WSOL.as_ref(),
        ],
    );
    key_at(a, 0, pool)?;
    key_at(a, 1, vault)?;
    key_at(a, 3, mint)?;
    key_at(a, 4, WSOL)?;
    key_at(a, 5, base)?;
    key_at(a, 6, quote)?;
    key_at(a, 7, ata(pool, mint, token))?;
    key_at(a, 8, ata(pool, WSOL, TOKEN))?;
    key_at(a, 9, token)?;
    key_at(a, 10, TOKEN)?;
    key_at(a, 11, anchor_lang::system_program::ID)?;
    key_at(a, 16, AMM)?;
    require_keys_eq!(*a[0].owner, AMM, BuybackError::InvalidAccount);
    let d = a[0].try_borrow_data()?;
    require!(
        d.len() >= 107
            && d[0..8] == POOL_DISCRIMINATOR
            && &d[11..43] == creator.as_ref()
            && &d[43..75] == mint.as_ref()
            && &d[75..107] == WSOL.as_ref(),
        BuybackError::InvalidAccount
    );
    Ok(())
}
fn check_policy(
    now: i64,
    last: i64,
    cooldown: u32,
    max_batch: u64,
    amount: u64,
    max_cost: u64,
    balance: u64,
) -> Result<()> {
    require!(now >= START_TS, BuybackError::NotStarted);
    require!(
        last == 0 || now >= last.saturating_add(i64::from(cooldown)),
        BuybackError::Cooldown
    );
    let budget = max_cost
        .checked_add(RENT_OVERHEAD)
        .ok_or(BuybackError::Arithmetic)?;
    require!(
        amount > 0 && max_cost > 0 && budget <= max_batch,
        BuybackError::InvalidPolicy
    );
    require!(
        balance
            >= budget
                .checked_add(RESERVE)
                .ok_or(BuybackError::Arithmetic)?,
        BuybackError::InsufficientFunds
    );
    Ok(())
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    /// CHECK: mint owner is validated in initialize.
    pub mint: UncheckedAccount<'info>,
    #[account(init, payer = creator, space = 8 + Config::INIT_SPACE, seeds = [b"config", creator.key().as_ref(), mint.key().as_ref()], bump)]
    pub config: Account<'info, Config>,
    #[account(seeds = [b"vault", config.key().as_ref()], bump)]
    pub vault: SystemAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ExecuteBuyback<'info> {
    pub keeper: Signer<'info>,
    #[account(mut, has_one = keeper, seeds = [b"config", config.creator.as_ref(), config.mint.as_ref()], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [b"vault", config.key().as_ref()], bump = config.vault_bump)]
    pub vault: SystemAccount<'info>,
    /// CHECK: exact ATA, mint, authority, owner and account state verified.
    #[account(mut)]
    pub base_ata: UncheckedAccount<'info>,
    /// CHECK: exact WSOL ATA; account state verified for AMM swaps.
    #[account(mut)]
    pub quote_ata: UncheckedAccount<'info>,
    /// CHECK: hardcoded program IDs and executable flag enforced before invocation.
    pub venue_program: UncheckedAccount<'info>,
    /// CHECK: address is the legacy SPL Token program.
    #[account(address = TOKEN)]
    pub spl_token_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub creator: Pubkey,
    pub mint: Pubkey,
    pub keeper: Pubkey,
    pub token_program: Pubkey,
    pub max_batch: u64,
    pub cooldown: u32,
    pub bump: u8,
    pub vault_bump: u8,
    pub last_buy_ts: i64,
    pub total_spent: u64,
    pub total_bought: u64,
    pub buy_count: u64,
}

#[event]
pub struct Initialized {
    pub config: Pubkey,
    pub mint: Pubkey,
    pub vault: Pubkey,
    pub keeper: Pubkey,
    pub start_ts: i64,
}
#[event]
pub struct BuybackExecuted {
    pub config: Pubkey,
    pub mint: Pubkey,
    pub venue: u8,
    pub spent: u64,
    pub bought: u64,
    pub timestamp: i64,
}

#[error_code]
pub enum BuybackError {
    #[msg("Buybacks are locked until 2027-01-01 00:00 UTC")]
    NotStarted,
    #[msg("Buyback cooldown has not elapsed")]
    Cooldown,
    #[msg("Invalid policy or amount")]
    InvalidPolicy,
    #[msg("Unsupported base mint")]
    InvalidMint,
    #[msg("Only canonical Pump or PumpSwap v2 buys are allowed")]
    InvalidVenue,
    #[msg("Unexpected account, owner, mint or authority")]
    InvalidAccount,
    #[msg("Insufficient spendable SOL")]
    InsufficientFunds,
    #[msg("Purchased token amount was below the required minimum")]
    InsufficientOutput,
    #[msg("Net SOL debit exceeded the budget")]
    Overspend,
    #[msg("Arithmetic overflow")]
    Arithmetic,
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn date_boundary() {
        assert!(
            check_policy(START_TS - 1, 0, 60, 100_000_000, 1, 10_000_000, 100_000_000).is_err()
        );
        assert!(check_policy(START_TS, 0, 60, 100_000_000, 1, 10_000_000, 100_000_000).is_ok());
    }
    #[test]
    fn cooldown_limits_reserve_and_overflows() {
        assert!(check_policy(
            START_TS + 59,
            START_TS,
            60,
            100_000_000,
            1,
            10_000_000,
            100_000_000
        )
        .is_err());
        assert!(check_policy(
            START_TS + 60,
            START_TS,
            60,
            100_000_000,
            1,
            10_000_000,
            100_000_000
        )
        .is_ok());
        assert!(check_policy(START_TS, 0, 60, 100_000_000, 1, 100_000_000, u64::MAX).is_err());
        assert!(check_policy(START_TS, 0, 60, 100_000_000, 0, 10, 100_000_000).is_err());
        assert!(check_policy(START_TS, 0, 60, 100_000_000, 1, u64::MAX, u64::MAX).is_err());
        assert!(check_policy(
            START_TS,
            0,
            60,
            100_000_000,
            1,
            10_000_000,
            RENT_OVERHEAD + RESERVE + 9_999_999
        )
        .is_err());
    }
}
