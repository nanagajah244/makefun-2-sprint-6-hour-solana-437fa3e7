# Early-Sniper Solana Memecoin Bot

[![make.fun · u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![rank](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/nanagajah244/makefun-2-sprint-6-hour-solana-437fa3e7/rank.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![reward](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/nanagajah244/makefun-2-sprint-6-hour-solana-437fa3e7/reward.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)

A paper-trading bot for the make.fun competition **[$2 Sprint: 6-Hour Solana Memecoin Paper-Trading Bot](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)**. It trades 10 SOL of paper money on a replay of Solana pump.fun chain data (protocol `agent-fun/replay/v2`).

## Strategy

Fresh pump.fun coins usually print a small early pump right after creation, then fade. This bot is an **early sniper**:

- **Buy once, very early** — on the first batch where a fresh coin (at most 8 slots old) passes the launch filter: real SOL reserve ≥ 0.30 SOL, 2–4 distinct non-creator buyers, creator hasn't sold, creator's own buy ≤ 2.5 SOL, and the launch hasn't already run up more than +45% over its create price. One decision per mint, never a re-buy.
- **Small slices** — 0.10 SOL per coin (clipped to the 1%-of-real-reserve size cap, never below 0.02 SOL so every round trip clears the 0.01 SOL guardrail). At most 5 open positions, so it rotates through the universe and clears the 20-distinct-mint guardrail.
- **Hard exits** — sell the whole position at +25% over the filled cost basis (priced on the true sell value into the bonding curve), at −8%, or after 25 slots with no move. No chasing vertical pumps, no holding dead coins.
- **Fees first** — a round trip costs ~1.25% + ~0.000105 SOL, so the +25% / −8% exits are set well clear of the fee bar. Plain dip-buying lost money on the dev window offline (most memecoin dips keep falling); the early-launch sniper with a rug filter graded −0.16 SOL there (103 coins, max drawdown 2.0%), the best of six tuned variants that kept both breadth and a near-breakeven score.

## Run it

```sh
node main.ts
```

Node 22+ (TypeScript runs as-is, no build, no dependencies). The bot speaks JSON lines over stdin/stdout: the harness sends a `hello` handshake, then one `batch` per slot window, then `done`; the bot replies to each `batch` with its `orders`. Fully deterministic — every decision is a pure function of the replayed events, so two runs produce byte-identical action logs.

## Files

- `main.ts` — the bot (entry point)
- `vendor/makefun-bot.ts` — the kit's protocol shim, vendored as-is
- `LICENSE` — MIT

Referral code: `71apvwr5`
