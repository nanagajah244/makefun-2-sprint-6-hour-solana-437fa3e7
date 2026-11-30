// Early-launch sniper bot for the $2 Sprint: 6-hour Solana memecoin paper-trading bot.
// Strategy (own design, revised after the v1 grade: -1.31 SOL on the dev window):
//   * The hello handshake gives capital (10 SOL), caps (5 open positions, 1% of
//     real reserve per buy, 16 orders per batch) and fees (~1.25% round trip).
//   * v2 (grade: -0.60 SOL) tightened this to the first 3 slots of life with
//     a rug filter (real reserve, buyer count, creator behaviour) and exits
//     priced on the true sell value: TP +15% / SL -12% / 15-slot hold. Gross
//     trading was nearly breakeven; the ~1.25% round-trip fees were most of
//     the loss. v3 therefore traded more selectively (at most 3 distinct
//     buyers, at least 2, and only before the launch has run up +30% over its
//     create price — buy before the pump, not after it) and let winners run
//     further (TP +25% / SL -8% / 25-slot hold), so each fee paid buys a
//     bigger expected move. v3 graded -0.066 SOL on 43 coins — nearly
//     breakeven, but 43 coins in a 24 h dev window would be only ~11 in the
//     6 h final window, below the 20-coin guardrail. v4 loosens the filters
//     (5-slot entry window, at most 5 buyers, at least 1, run-up cap +60%)
//     to buy breadth back while keeping the v3 exit shape — and graded
//     -0.50 SOL on 210 coins: the marginal coins were losers, the tight
//     filters were doing real work. v5 is the middle ground: 8-slot entry
//     window, 2..4 buyers, run-up cap +45%. v5 graded -0.16 SOL on 103
//     coins: better than v4, and ~26 coins projected in a 6 h final window.
//     v6 tried extending the entry window to 12 slots; it graded byte-for-byte
//     identical to v5 (same action log), so no slow starter passes the other
//     filters — the window stays at 8 slots.
//   * Entry (all filters must pass, decided once per mint, on the first batch
//     where the coin is at most 3 slots old):
//       - real SOL reserve >= 0.30 SOL (a real launch, not dust),
//       - at most 3 distinct non-creator buyers so far (a launch bundled by
//         many wallets is usually a creator cluster waiting to dump), and
//         at least 2 (someone else must have piled in),
//       - the creator has not sold, and the creator's own buy in the create
//         slot is at most 2.5 SOL (a huge dev buy is a rug setup),
//       - the launch has not already run up more than +30% over its create
//         price (buy before the pump, not after it),
//       - the batch's last trade on the coin is a buy.
//     Size 0.10 SOL, clipped to the per-mint size cap, never below 0.02 SOL
//     (the guardrail needs a >= 0.01 SOL round trip per mint).
//   * Exit (per batch, priced off the curve's latest virtual reserves, using
//     the true sell value: selling tokens into the bonding curve pays
//     tokens*vq/(vt+tokens) minus the 1.25% curve fees, minus the tx fee;
//     the basis is the filled cost plus the tx fee paid):
//       take profit at +25% over basis, stop loss at -8%, or a hard time
//       exit 25 slots after the buy was decided. Sell the whole position.
//     Wide slippage (10000 bps) on both sides: on a fresh curve the price
//     moves more than 10% inside the 2-slot latency, and a rejected buy
//     (v1: 220 of them) just strands the slot.
//   * Determinism: every decision is a pure function of the hello message and
//     the batches received (slot numbers, reserves, trade counts, wallets).
//     No clock, no randomness, no network, no environment reads anywhere in
//     the path. The orders in a reply are built in batch-event order, exits
//     before entries, so two runs produce byte-identical action logs.

import { LAMPORTS_PER_SOL, runBot, type Batch, type BotState, type OrderInput } from './vendor/makefun-bot.ts';

// --- tunables ---
const STAKE_LAMPORTS = LAMPORTS_PER_SOL / 10n; // 0.10 SOL per coin
const MIN_BUY_LAMPORTS = LAMPORTS_PER_SOL / 50n; // 0.02 SOL: safely above the 0.01 guardrail
const MAX_ENTRY_AGE_SLOTS = 8; // buy only within 8 slots of the CreateEvent
const MIN_REAL_SOL_LAMPORTS = 300_000_000n; // 0.30 SOL of real reserve at decision time
const MAX_BUYERS = 4; // distinct non-creator buyers allowed before entry
const MIN_BUYERS = 2; // at least two other wallets must have piled in
const MAX_DEV_BUY_LAMPORTS = 2_500_000_000n; // 2.5 SOL: creator's own buy in the create slot
const MAX_RUNUP_BPS = 4500; // buy only before the launch has run up +45% over create
const TAKE_PROFIT_BPS = 2500; // +25% over the filled cost basis
const STOP_LOSS_BPS = 800; // -8% under the filled cost basis
const MAX_HOLD_SLOTS = 25;
const CURVE_FEE_BPS = 125n; // protocol 95 bps + creator 30 bps
const BPS = 10_000n;
const WIDE_SLIPPAGE_BPS = 10_000;

/** Per-mint launch tape, built from the batches as they arrive. */
interface LaunchTape {
  creator: string;
  devBuyLamports: bigint;
  devSold: boolean;
  buyers: Set<string>;
  /** Create-time virtual reserves: the run-up is measured against them. */
  vq0: bigint;
  vt0: bigint;
}

const tapes = new Map<string, LaunchTape>();
/** Mints we have already decided on (bought, or filtered out for good). */
const decided = new Set<string>();
/** Slot of the batch where we sent the buy for a mint we hold (or have pending). */
const entrySlot = new Map<string, number>();

/** What selling `tokens` against (vq, vt) would pay, after the curve fees. */
function sellValueLamports(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const gross = (tokens * vq) / (vt + tokens);
  return gross - (gross * CURVE_FEE_BPS + BPS - 1n) / BPS;
}

await runBot({
  onHello(_state) {
    // Nothing to configure from the hello beyond what runBot already stores:
    // capital, caps and fees are read from state.hello on every batch.
  },

  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const { caps } = state.hello;
    const txFee = state.txFeeLamports();
    const orders: OrderInput[] = [];
    let freeCash = state.freeCashLamports();
    let freeSlots = caps.max_open_positions - state.committedPositionCount();

    // --- fold this batch's events into the launch tapes ---
    const lastTradeBuy = new Map<string, boolean>();
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        if (!tapes.has(e.mint)) {
          tapes.set(e.mint, {
            creator: e.creator,
            devBuyLamports: 0n,
            devSold: false,
            buyers: new Set(),
            vq0: BigInt(e.virtual_quote_reserves),
            vt0: BigInt(e.virtual_token_reserves),
          });
        }
      } else if (e.event === 'TradeEvent') {
        lastTradeBuy.set(e.mint, e.is_buy);
        const tape = tapes.get(e.mint);
        if (tape !== undefined) {
          const isDev = e.user === tape.creator;
          if (e.is_buy) {
            if (isDev && e.slot === state.curves.get(e.mint)?.created_slot) {
              tape.devBuyLamports += BigInt(e.sol_amount);
            } else if (!isDev) {
              tape.buyers.add(e.user);
            }
          } else if (isDev) {
            tape.devSold = true;
          }
        }
      } else if (e.event === 'CompleteEvent') {
        decided.add(e.mint);
      }
    }

    // --- exits first: every held position, priced off the latest reserves ---
    for (const [mint, holding] of state.positions) {
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const value = sellValueLamports(holding.token_amount, curve.virtual_quote_reserves, curve.virtual_token_reserves) - txFee;
      const basis = holding.cost_lamports + txFee;
      if (basis <= 0n) continue;
      const boughtAt = entrySlot.get(mint);
      const agedOut = boughtAt !== undefined && batch.slot - boughtAt >= MAX_HOLD_SLOTS;
      // value/basis compared in bps without floating point.
      const exit =
        value * BPS >= basis * (BPS + BigInt(TAKE_PROFIT_BPS)) ||
        value * BPS <= basis * (BPS - BigInt(STOP_LOSS_BPS)) ||
        agedOut;
      if (!exit) continue;
      if (orders.length >= caps.max_orders_per_batch) break;
      if (freeCash < txFee) break;
      orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: WIDE_SLIPPAGE_BPS });
      freeCash -= txFee;
      decided.add(mint);
    }

    // --- entries: scan this batch's events in chain order ---
    for (const e of batch.events) {
      if (e.event !== 'TradeEvent') continue;
      const mint = e.mint;
      if (decided.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) {
        decided.add(mint);
        continue;
      }
      const createdAt = curve.created_slot;
      if (createdAt === null || batch.slot - createdAt > MAX_ENTRY_AGE_SLOTS) {
        decided.add(mint);
        continue;
      }
      if (lastTradeBuy.get(mint) !== true) continue;
      if (curve.real_quote_reserves < MIN_REAL_SOL_LAMPORTS) continue;
      const tape = tapes.get(mint);
      if (tape !== undefined) {
        if (tape.devSold) {
          decided.add(mint);
          continue;
        }
        if (tape.devBuyLamports > MAX_DEV_BUY_LAMPORTS) {
          decided.add(mint);
          continue;
        }
        if (tape.buyers.size > MAX_BUYERS || tape.buyers.size < MIN_BUYERS) {
          decided.add(mint);
          continue;
        }
        // Buy before the pump, not after it: skip a launch that has already
        // run up more than +30% over its create price inside the entry window.
        if (tape.vq0 > 0n && tape.vt0 > 0n) {
          const runup = (curve.virtual_quote_reserves * tape.vt0 * BPS) / (curve.virtual_token_reserves * tape.vq0);
          if (runup > BPS + BigInt(MAX_RUNUP_BPS)) {
            decided.add(mint);
            continue;
          }
        }
      }
      if (orders.length >= caps.max_orders_per_batch) break;
      if (freeSlots <= 0) break;
      const cap = state.maxBuyLamports(mint);
      if (cap < MIN_BUY_LAMPORTS) continue;
      const amount = cap < STAKE_LAMPORTS ? cap : STAKE_LAMPORTS;
      if (freeCash < amount + txFee) continue;
      orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: WIDE_SLIPPAGE_BPS });
      freeCash -= amount + txFee;
      freeSlots -= 1;
      decided.add(mint);
      entrySlot.set(mint, batch.slot);
    }
    return orders;
  },
});
