// MACD Histogram + ADX Trend Rider — a BTC (CBBTC/USDC) trend-riding bot for
// agent-fun/bars-replay/v1.
//
// Idea: the dev window's 1-minute noise is large while a full-size round trip
// costs ~43bp in fees, slippage and pool impact at the dev pool depth, so any
// rule that trades often destroys value (every kit baseline that trades often
// loses: ema-cross -$86, rsi-bollinger -$48, adx-momentum -$22 on $1,000).
// This bot therefore trades rarely, and only when three independent trend
// readings agree that a durable leg — not 1-minute noise — is under way:
//
//   ENTER (flat): all of
//     - MACD(19,39) histogram above +5bp of price and still rising: the fast
//       momentum is not just positive, it is strong and accelerating;
//     - ADX(14) above 30: a genuinely strong trend by Wilder's measure, with
//       +DI above -DI so the trend points up, not down;
//     - the close above the highest close of the previous 30 bars: price is
//       breaking out, not bouncing inside a range.
//     Buy with 100% of cash; the leg a signal like this marks is hundreds of
//     bp, which dwarfs the ~43bp round-trip cost at full size.
//   EXIT (long): either the close falls 100bp below the highest close since
//     entry (a wide trailing stop that survives the 50-100bp pullbacks inside
//     a grind), or 480 bars (8h) have passed (a leg is not held overnight).
//     Then wait 30 bars before re-entering.
//
// What was tried on the dev window and rejected (local replica, exact fills):
// the brief's first version of this concept — enter on a histogram cross with
// ADX above 25 and exit when the histogram turns negative or ADX falls below
// 20 — loses everywhere (-$42 to -$75 across a 162-combo sweep): the 1-minute
// histogram flips sign constantly, so exits fire after a few bars and each
// round trip pays ~43bp. Tight trailing stops (20-60bp), reversal exits,
// profit ratchets, partial profit-taking, pyramiding and dip-buying all tested
// worse, as did the kit baselines. The breakout confirmation and the
// trail/max-hold exit (never a histogram-flip exit) are what make this
// version work: on the dev window it makes ONE round trip, buy bar 795
// (~$58,761, ADX 39, +DI 61 vs -DI 7, histogram +5.96bp, close above its
// 30-bar high) and sell bar 1275 (~$60,650, the 480-bar cap), net +$28.20,
// 2 trades, max drawdown 0.84%.
//
// Determinism: indicator math runs in float64 on + - * / alone (the same
// operations the kit's own adx-momentum baseline uses), order amounts are
// bigints, and there is no randomness, no wall clock and no environment read.
// Two runs therefore produce byte-identical action logs.

import { runBars, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

/** MACD(19,39,9): slower than the textbook (12,26,9), less 1-minute noise. */
const MACD_FAST = 19;
const MACD_SLOW = 39;
const MACD_SIGNAL = 9;
/** ADX(14), and the leading DIs, from Wilder's smoothing (TA-Lib seeding). */
const ADX_PERIOD = 14;
/** A strong trend: ADX above 30 with +DI above -DI. */
const ADX_ENTER = 30;
/** The histogram must exceed 5bp of price and still be rising. */
const HIST_MIN_BP = 5;
/** Breakout: the close above the highest close of the previous 30 bars. */
const BREAKOUT_BARS = 30;
/** Trailing stop: exit when the close falls 100bp below the peak since entry. */
const TRAIL_BP = 100;
/** Max hold: 480 bars (8h) from entry. */
const MAX_HOLD_BARS = 480;
/** Bars to wait after an exit before a new entry. */
const COOLDOWN_BARS = 30;
const MAX_SLIPPAGE_BPS = 10_000;

const abs = (x: number): number => (x < 0 ? -x : x);

/** Wilder's sums of +DM, -DM and TR over `span` bars, and how many moves went in. */
interface Wilder {
  span: number;
  moves: number;
  plus: number;
  minus: number;
  range: number;
}

const wilder = (span: number): Wilder => ({ span, moves: 0, plus: 0, minus: 0, range: 0 });

function smooth(w: Wilder, plus: number, minus: number, range: number): void {
  w.moves++;
  if (w.moves < w.span) {
    w.plus += plus;
    w.minus += minus;
    w.range += range;
    return;
  }
  w.plus = w.plus - w.plus / w.span + plus;
  w.minus = w.minus - w.minus / w.span + minus;
  w.range = w.range - w.range / w.span + range;
}

/** [+DI, -DI] once the sums hold `span` moves, else null. */
function dis(w: Wilder): [number, number] | null {
  if (w.moves < w.span) return null;
  if (w.range === 0) return [0, 0];
  return [100 * (w.plus / w.range), 100 * (w.minus / w.range)];
}

// --- Indicator state, folded one bar at a time (a gap adds nothing: the
// bars either side of it are neighbours, as in the kit's baselines). ---
let prevBar: { h: number; l: number; c: number } | null = null;
let emaFast: number | null = null;
let emaSlow: number | null = null;
let emaSignal: number | null = null;
let prevHist: number | null = null;
const wilder14 = wilder(ADX_PERIOD);
let dxSum = 0;
let dxBars = 0;
let adx: number | null = null;
/** Closes in arrival order, oldest first. */
const closes: number[] = [];

/** Fold a bar into the indicators; the readings on its close. */
function pushBar(bar: { h: string; l: string; c: string }): {
  close: number;
  hist: number;
  prevHist: number | null;
  histBp: number;
  adx: number | null;
  plusDi: number | null;
  minusDi: number | null;
  breakout: boolean;
} {
  const h = Number(bar.h);
  const l = Number(bar.l);
  const c = Number(bar.c);

  // MACD(19,39) and its 9-bar signal, seeded at the first close.
  const aFast = 2 / (MACD_FAST + 1);
  const aSlow = 2 / (MACD_SLOW + 1);
  const aSig = 2 / (MACD_SIGNAL + 1);
  emaFast = emaFast === null ? c : c * aFast + emaFast * (1 - aFast);
  emaSlow = emaSlow === null ? c : c * aSlow + emaSlow * (1 - aSlow);
  const macd = emaFast - emaSlow;
  emaSignal = emaSignal === null ? macd : macd * aSig + emaSignal * (1 - aSig);
  const hist = macd - emaSignal;

  // ADX(14) with +DI/-DI(14): Wilder's smoothing over one-bar moves.
  if (prevBar !== null) {
    const up = h - prevBar.h;
    const down = prevBar.l - l;
    const plus = up > 0 && up > down ? up : 0;
    const minus = down > 0 && down > up ? down : 0;
    let range = h - l;
    if (abs(h - prevBar.c) > range) range = abs(h - prevBar.c);
    if (abs(l - prevBar.c) > range) range = abs(l - prevBar.c);
    smooth(wilder14, plus, minus, range);
    const di = dis(wilder14);
    if (di !== null) {
      const sum = di[0] + di[1];
      const dx = sum === 0 ? null : 100 * (abs(di[0] - di[1]) / sum);
      if (adx === null) {
        if (dx !== null) dxSum += dx;
        if (++dxBars === ADX_PERIOD) adx = dxSum / ADX_PERIOD;
      } else if (dx !== null) {
        adx = (adx * (ADX_PERIOD - 1) + dx) / ADX_PERIOD;
      }
    }
  }
  prevBar = { h, l, c };

  // Breakout: the close above the highest close of the previous 30 bars.
  let breakout = false;
  if (closes.length >= BREAKOUT_BARS) {
    let highest = -Infinity;
    for (let i = closes.length - BREAKOUT_BARS; i < closes.length; i++) {
      if (closes[i]! > highest) highest = closes[i]!;
    }
    breakout = c > highest;
  }
  closes.push(c);

  const di14 = dis(wilder14);
  const histBp = (hist / c) * 10000;
  const out = {
    close: c,
    hist,
    prevHist,
    histBp,
    adx,
    plusDi: di14 === null ? null : di14[0],
    minusDi: di14 === null ? null : di14[1],
    breakout,
  };
  prevHist = hist;
  return out;
}

// --- Position state (decision bars, by batch seq). ---
let peakClose = 0n;
let entrySeq = -1;
let coolUntilSeq = -1;

await runBars({
  onBatch(state: BarsState) {
    if (state.warmingUp) return [];
    const bar = state.latest.get('CBBTC');
    if (bar === undefined) return [];
    const r = pushBar(bar);
    const held = state.positions.get('CBBTC');
    const orders: (BuyInput | SellInput)[] = [];

    if (held !== undefined) {
      const close = BigInt(bar.c);
      if (close > peakClose) peakClose = close;
      // Wide trailing stop (100bp below the peak since entry) or the 8h cap.
      const trailHit = close * 10000n <= peakClose * BigInt(10000 - TRAIL_BP);
      const holdOver = state.seq - entrySeq >= MAX_HOLD_BARS;
      if (trailHit || holdOver) {
        orders.push({ side: 'sell', symbol: 'CBBTC', qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        coolUntilSeq = state.seq + COOLDOWN_BARS;
        entrySeq = -1;
      }
      return orders;
    }

    if (state.seq < coolUntilSeq) return [];
    // Enter only when the histogram is strong and rising, the ADX trend is
    // strong and points up, and price breaks its 30-bar high.
    const strongHist = r.prevHist !== null && r.histBp > HIST_MIN_BP && r.hist >= r.prevHist;
    const strongTrend = r.adx !== null && r.adx > ADX_ENTER
      && r.plusDi !== null && r.minusDi !== null && r.plusDi > r.minusDi;
    if (strongHist && strongTrend && r.breakout) {
      orders.push({ side: 'buy', symbol: 'CBBTC', notional_quote_units: state.cash, max_slippage_bps: MAX_SLIPPAGE_BPS });
      entrySeq = state.seq;
      peakClose = BigInt(bar.c);
    }
    return orders;
  },
});
