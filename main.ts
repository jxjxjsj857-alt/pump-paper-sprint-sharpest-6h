// Pump.fun Paper Sprint: Sharpest 6h Trader Wins — entry bot (agent-fun/replay/v2).
//
// Strategy, from replaying the kit's dev window slot by slot:
//   * Most launches bleed after the first slots once the 1.25%-per-side curve
//     fees and the 2-slot latency are counted; broad momentum, dip-buying and
//     riding near-completion curves all lost money on dev.
//   * The one pocket that paid was a *strong, crowded launch*: within 2 slots
//     of creation the curve already holds 10-30 SOL of real reserves and at
//     least 10 distinct non-creator wallets have bought, with the creator not
//     yet selling. Those are bought immediately (size capped by the harness
//     at 1% of real reserves) and scalped: +15% take profit, -12% stop, out
//     after 6 slots either way. Holding longer turned the same entries
//     sharply negative on dev, so the exit is deliberately impatient.
//   * Adds only into strength: while a position is open and the price is at
//     least 8% above the entry decision price, later batches top it up
//     (each within the 1% cap) to at most 0.6 SOL total. False starts stay
//     at the first small clip; runners get size.
//   * Buy slippage is capped at 20%: a fill that would land far above the
//     decision price is refused for free instead of chasing.
//   * Guardrail insurance: the bar needs round trips of >= 0.01 SOL on at
//     least 20 coins. If, 4.5 hours into the window, fewer than 23 coins
//     have round-tripped or are open, the bot makes small 0.02 SOL probe
//     round trips on the most liquid curve it has not traded, one at a time,
//     until the count is safe. Probes are sold as soon as they fill.
//
// Deterministic: no clock, no randomness, no network, no environment reads.
// Every decision is a pure function of the batch stream; iteration is over
// insertion-ordered maps fed by that stream, so the two graded executions
// produce byte-identical action logs.

import { LAMPORTS_PER_SOL, runBot, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

const SOL = Number(LAMPORTS_PER_SOL);

// Entry: strong crowded launch.
const MAX_AGE_SLOTS = 2;
const MIN_REAL_SOL = 10;
const MAX_REAL_SOL = 30;
const MIN_BUYERS = 10;
// Sizing.
const MAX_STAKE_SOL = 0.6;
const MIN_ORDER_SOL = 0.01;
const ADD_STEP = 0.08; // add only >= 8% above the entry decision price
const BUY_SLIPPAGE_BPS = 2_000;
// Exits (against liquidation value vs cost, curve fees included).
const TAKE_PROFIT = 0.15;
const STOP_LOSS = 0.12;
const MAX_HOLD_SLOTS = 6;
// Guardrail probes.
const PROBE_AFTER_SEC = 4.5 * 3600;
const PROBE_TARGET_COINS = 23;
const PROBE_SOL = 0.02;
const PROBE_MIN_REAL_SOL = 10;
const PROBE_MAX_AGE_SLOTS = 2_000;

interface Coin {
  createdSlot: number;
  creator: Pubkey;
  buyers: Set<Pubkey>;
  devSold: boolean;
}

interface Meta {
  entrySlot: number; // slot the first buy filled (approx: decision + latency)
  decisionPrice: number;
  probe: boolean;
}

const coins = new Map<Pubkey, Coin>();
const meta = new Map<Pubkey, Meta>();
const traded = new Set<Pubkey>(); // mints a buy has filled on (never re-entered)
const roundTripped = new Set<Pubkey>();
const probePending = new Set<Pubkey>();
let firstTimestamp: number | null = null;

function priceOf(state: { curves: Map<Pubkey, { virtual_quote_reserves: bigint; virtual_token_reserves: bigint }> }, mint: Pubkey): number {
  const curve = state.curves.get(mint);
  if (curve === undefined || curve.virtual_token_reserves === 0n) return 0;
  return Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
}

await runBot({
  onBatch(state, batch) {
    const orders: OrderInput[] = [];
    const tx = state.txFeeLamports();
    let free = state.freeCashLamports();

    // Fold this batch's events into per-coin launch stats.
    const touched: Pubkey[] = [];
    const touchedSet = new Set<Pubkey>();
    for (const e of batch.events) {
      if (e.block_time !== null && firstTimestamp === null) firstTimestamp = e.block_time;
      if (!touchedSet.has(e.mint)) {
        touchedSet.add(e.mint);
        touched.push(e.mint);
      }
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, { createdSlot: e.slot, creator: e.creator, buyers: new Set(), devSold: false });
      } else if (e.event === 'TradeEvent') {
        let coin = coins.get(e.mint);
        if (coin === undefined) {
          coin = { createdSlot: e.slot, creator: e.creator, buyers: new Set(), devSold: false };
          coins.set(e.mint, coin);
        }
        if (e.is_buy) {
          if (e.user !== coin.creator) coin.buyers.add(e.user);
        } else if (e.user === coin.creator) {
          coin.devSold = true;
        }
      }
    }
    const nowTimestamp = batch.events.reduce<number | null>(
      (acc, e) => (e.block_time !== null && (acc === null || e.block_time > acc) ? e.block_time : acc),
      null,
    );

    // Book-keeping from fills: mark traded coins, record round trips, and
    // stamp a position's entry slot / probe flag when its first buy lands.
    for (const f of batch.fills) {
      if (f.side === 'buy' && f.status === 'filled') {
        traded.add(f.mint);
        if (!meta.has(f.mint)) {
          meta.set(f.mint, {
            entrySlot: f.slot,
            decisionPrice: priceOf(state, f.mint),
            probe: probePending.has(f.mint),
          });
        }
        probePending.delete(f.mint);
      } else if (f.side === 'buy') {
        probePending.delete(f.mint); // rejected/failed probe: may retry another coin
      } else if (f.side === 'sell' && f.status === 'filled') {
        if (!state.positions.has(f.mint)) {
          roundTripped.add(f.mint);
          meta.delete(f.mint);
        }
      }
    }

    const pendingBuys = new Set<Pubkey>();
    const pendingSells = new Set<Pubkey>();
    for (const p of state.pending.values()) {
      if (p.order.side === 'buy') pendingBuys.add(p.order.mint);
      else pendingSells.add(p.order.mint);
    }

    // Exits first, then adds into strength.
    for (const [mint, holding] of state.positions) {
      if (pendingSells.has(mint) || orders.length >= state.hello.caps.max_orders_per_batch) continue;
      const price = priceOf(state, mint);
      const m = meta.get(mint);
      const cost = Number(holding.cost_lamports) / SOL;
      const value = (Number(holding.token_amount) * price * 0.9875) / SOL;
      const ret = cost > 0 ? value / cost - 1 : 0;
      const held = m === undefined ? MAX_HOLD_SLOTS : batch.slot - m.entrySlot;
      if ((m?.probe ?? false) || ret >= TAKE_PROFIT || ret <= -STOP_LOSS || held >= MAX_HOLD_SLOTS) {
        orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: 10_000 });
        free -= tx;
        continue;
      }
      // Add into strength, up to the stake cap.
      if (
        m !== undefined &&
        !pendingBuys.has(mint) &&
        cost < MAX_STAKE_SOL &&
        price >= m.decisionPrice * (1 + ADD_STEP)
      ) {
        const cap = Number(state.maxBuyLamports(mint)) / SOL;
        const amount = Math.min(cap, MAX_STAKE_SOL - cost);
        const lamports = BigInt(Math.floor(amount * SOL));
        if (amount >= MIN_ORDER_SOL && free >= lamports + tx) {
          orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: BUY_SLIPPAGE_BPS });
          free -= lamports + tx;
          pendingBuys.add(mint);
        }
      }
    }

    // New entries: strong crowded launches seen in this batch.
    let committed = state.committedPositionCount();
    for (const mint of touched) {
      if (committed >= state.hello.caps.max_open_positions) break;
      if (orders.length >= state.hello.caps.max_orders_per_batch) break;
      if (traded.has(mint) || state.positions.has(mint) || pendingBuys.has(mint)) continue;
      const coin = coins.get(mint);
      const curve = state.curves.get(mint);
      if (coin === undefined || curve === undefined || curve.complete) continue;
      if (batch.slot - coin.createdSlot > MAX_AGE_SLOTS) continue;
      const realSol = Number(curve.real_quote_reserves) / SOL;
      if (realSol < MIN_REAL_SOL || realSol > MAX_REAL_SOL) continue;
      if (coin.buyers.size < MIN_BUYERS || coin.devSold) continue;
      const cap = Number(state.maxBuyLamports(mint)) / SOL;
      const amount = Math.min(cap, MAX_STAKE_SOL);
      const lamports = BigInt(Math.floor(amount * SOL));
      if (amount < MIN_ORDER_SOL || free < lamports + tx) continue;
      orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: BUY_SLIPPAGE_BPS });
      free -= lamports + tx;
      pendingBuys.add(mint);
      committed += 1;
      // Remember the decision price for the add-into-strength rule; the fill
      // handler keeps this meta if the buy lands.
      meta.set(mint, { entrySlot: batch.slot + state.hello.latency_slots, decisionPrice: priceOf(state, mint), probe: false });
    }

    // Guardrail probes, late in the window only.
    const elapsed = firstTimestamp !== null && nowTimestamp !== null ? nowTimestamp - firstTimestamp : 0;
    const covered = new Set<Pubkey>([...roundTripped, ...state.positions.keys(), ...pendingBuys]);
    const probeOpen = [...meta.values()].some((m) => m.probe) || probePending.size > 0;
    if (
      elapsed > PROBE_AFTER_SEC &&
      covered.size < PROBE_TARGET_COINS &&
      !probeOpen &&
      committed < state.hello.caps.max_open_positions &&
      orders.length < state.hello.caps.max_orders_per_batch
    ) {
      let best: Pubkey | null = null;
      let bestReal = 0;
      for (const [mint, coin] of coins) {
        if (traded.has(mint) || state.positions.has(mint) || pendingBuys.has(mint)) continue;
        if (batch.slot - coin.createdSlot > PROBE_MAX_AGE_SLOTS) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const realSol = Number(curve.real_quote_reserves) / SOL;
        if (realSol >= PROBE_MIN_REAL_SOL && realSol > bestReal) {
          best = mint;
          bestReal = realSol;
        }
      }
      if (best !== null) {
        const cap = Number(state.maxBuyLamports(best)) / SOL;
        const amount = Math.min(cap, PROBE_SOL);
        const lamports = BigInt(Math.floor(amount * SOL));
        if (amount >= MIN_ORDER_SOL && free >= lamports + tx) {
          orders.push({ side: 'buy', mint: best, quote_lamports: lamports, max_slippage_bps: BUY_SLIPPAGE_BPS });
          probePending.add(best);
          meta.set(best, { entrySlot: batch.slot + state.hello.latency_slots, decisionPrice: priceOf(state, best), probe: true });
        }
      }
    }

    return orders;
  },
});
