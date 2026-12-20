/**
 * Statistical Price Smoothing & Anti-Outlier Engine
 *
 * Prevents absurd one-time sell spikes and thin-book manipulation from inflating
 * profit projections using:
 *  1. Depth-Weighted Order-Book VWAP
 *  2. Tukey IQR Fences & Iglewicz-Hoaglin MAD Modified Z-Score Outlier Rejection
 *  3. Multi-Day Smoothed Baseline (Recent 24-48h + Median + 30d Monthly Anchor)
 *  4. Empirical Bayes (James-Stein) Volume-Confidence Shrinkage
 *  5. Exponentially Weighted Moving Average (EWMA) over 1H / 24H / 7D series
 */

export function median(values) {
  const arr = values.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (!arr.length) return 0;
  const mid = Math.floor(arr.length / 2);
  return arr.length % 2 === 1 ? arr[mid] : (arr[mid - 1] + arr[mid]) / 2;
}

export function percentile(sortedArr, p) {
  if (!sortedArr.length) return 0;
  const idx = (sortedArr.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sortedArr[lo];
  return sortedArr[lo] + (sortedArr[hi] - sortedArr[lo]) * (idx - lo);
}

/**
 * Iglewicz-Hoaglin Modified Z-Score (MAD) + Tukey IQR Fence outlier filter.
 * Returns cleaned values, rejected outlier count, quartiles, MAD, and volatility.
 */
export function robustSummary(values, zThreshold = 3.5) {
  const raw = values.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (!raw.length) {
    return {
      count: 0,
      retained: 0,
      rejectedOutliers: 0,
      median: 0,
      q1: 0,
      q3: 0,
      iqr: 0,
      mad: 0,
      trimmedMean: 0,
      cvPct: 0,
      cleaned: []
    };
  }

  const med = percentile(raw, 0.5);
  const q1 = percentile(raw, 0.25);
  const q3 = percentile(raw, 0.75);
  const iqr = Math.max(0, q3 - q1);
  const absDevs = raw.map((x) => Math.abs(x - med)).sort((a, b) => a - b);
  const madVal = percentile(absDevs, 0.5);

  const iqrLo = q1 - 1.5 * iqr;
  const iqrHi = q3 + 1.5 * iqr;

  const cleaned = raw.filter((x) => {
    const passIqr = iqr === 0 ? true : x >= iqrLo && x <= iqrHi;
    const modZ = madVal > 0 ? (0.6745 * Math.abs(x - med)) / madVal : 0;
    const passMad = madVal === 0 ? true : modZ <= zThreshold;
    return passIqr && passMad;
  });

  const safe = cleaned.length >= 2 ? cleaned : raw;

  // 10% trimmed mean on cleaned data
  const trimN = Math.floor(safe.length * 0.1);
  const trimmed = safe.slice(trimN, Math.max(trimN + 1, safe.length - trimN));
  const tMean = trimmed.reduce((a, b) => a + b, 0) / trimmed.length;

  // Standard deviation / coefficient of variation on cleaned data
  const mean = safe.reduce((a, b) => a + b, 0) / safe.length;
  const variance = safe.reduce((acc, x) => acc + (x - mean) ** 2, 0) / safe.length;
  const std = Math.sqrt(variance);
  const cvPct = med > 0 ? (std / med) * 100 : 0;

  return {
    count: raw.length,
    retained: safe.length,
    rejectedOutliers: raw.length - safe.length,
    median: med,
    q1,
    q3,
    iqr,
    mad: madVal,
    iqrFenceLow: Math.max(0, iqrLo),
    iqrFenceHigh: iqrHi,
    trimmedMean: tMean,
    stdDev: std,
    cvPct,
    cleaned: safe
  };
}

/**
 * Computes an outlier-resistant EWMA (Exponentially Weighted Moving Average)
 * over chronological time-series points { ts, buy, sell }.
 * Points outside the series IQR/MAD fence are winsorized before smoothing.
 */
export function computeEwmaHistory(points, alpha = 0.22) {
  if (!points || points.length === 0) {
    return { points: [], statsBuy: robustSummary([]), statsSell: robustSummary([]), latestEwmaBuy: 0, latestEwmaSell: 0 };
  }

  const buyVals = points.map((p) => p.buy).filter((v) => v > 0);
  const sellVals = points.map((p) => p.sell).filter((v) => v > 0);
  const statsBuy = robustSummary(buyVals);
  const statsSell = robustSummary(sellVals);

  const clamp = (v, st) => {
    if (!v || v <= 0) return 0;
    if (st.iqr <= 0) return v;
    return Math.min(st.iqrFenceHigh, Math.max(st.iqrFenceLow || st.q1 * 0.5, v));
  };

  let ewmaBuy = 0;
  let ewmaSell = 0;
  const out = points.map((p) => {
    const cb = clamp(p.buy, statsBuy);
    const cs = clamp(p.sell, statsSell);
    const isBuyOutlier = statsBuy.iqr > 0 && p.buy > 0 && (p.buy > statsBuy.iqrFenceHigh || p.buy < statsBuy.iqrFenceLow);
    if (cb > 0) ewmaBuy = ewmaBuy === 0 ? cb : alpha * cb + (1 - alpha) * ewmaBuy;
    if (cs > 0) ewmaSell = ewmaSell === 0 ? cs : alpha * cs + (1 - alpha) * ewmaSell;
    return {
      ...p,
      ewmaBuy: ewmaBuy || p.buy,
      ewmaSell: ewmaSell || p.sell,
      isOutlier: isBuyOutlier
    };
  });

  return {
    points: out,
    statsBuy,
    statsSell,
    latestEwmaBuy: ewmaBuy,
    latestEwmaSell: ewmaSell
  };
}

/**
 * Computes Depth-Weighted VWAP across the first `targetQty` units of a Hypixel Bazaar
 * order summary array (buy_summary or sell_summary), preventing 1-unit troll listings
 * at the top of the book from distorting prices.
 */
export function orderBookVwap(summary, targetQty = 16) {
  if (!Array.isArray(summary) || summary.length === 0) return 0;
  let remaining = Math.max(1, targetQty);
  let weightedSum = 0;
  let filled = 0;

  for (const level of summary) {
    const p = level?.pricePerUnit || 0;
    const amt = level?.amount || 0;
    if (p <= 0 || amt <= 0) continue;
    const take = Math.min(remaining, amt);
    weightedSum += p * take;
    filled += take;
    remaining -= take;
    if (remaining <= 0) break;
  }

  return filled > 0 ? weightedSum / filled : (summary[0]?.pricePerUnit || 0);
}

/**
 * Empirical Bayes / Multi-Day Smoothed Conservative Sell Price Estimator.
 *
 * Combines:
 *  - Depth-weighted live VWAP (P_vwap)
 *  - Multi-day baseline (P_base = weighted average of recent 24-48h, median, and 30d monthly)
 *  - Volume-credibility shrinkage: w_V = V / (V + V0)
 *  - Asymmetric upside cap: P_safe = min(P_vwap, P_eb * (1 + deltaCap))
 *
 * Guarantees that absurd one-time spikes or thin-volume AH outliers are mathematically
 * shrunk back toward multi-day realized prices.
 */
export function safeSmoothedSellPrice({
  spotPrice,
  vwapPrice,
  recentPrice,
  medianPrice,
  monthlyPrice,
  dailyVolume,
  isBazaar = false
}) {
  const spot = Number(spotPrice) || 0;
  const vwap = Number(vwapPrice) > 0 ? Number(vwapPrice) : spot;
  if (vwap <= 0) {
    return {
      spotPrice: 0,
      vwapPrice: 0,
      baselinePrice: 0,
      ebPrice: 0,
      safeSellPrice: 0,
      volumeCredibility: 0,
      spikePct: 0,
      isOutlier: false,
      reliabilityScore: 0,
      wasCapped: false
    };
  }

  // Build multi-day historical consensus baseline P_base
  const anchors = [];
  if (recentPrice > 0) anchors.push({ val: recentPrice, w: 0.50 });
  if (medianPrice > 0) anchors.push({ val: medianPrice, w: 0.30 });
  if (monthlyPrice > 0) anchors.push({ val: monthlyPrice, w: 0.20 });

  // Protect baseline itself against one bad anchor via median check when 3 anchors exist
  let baseline = vwap;
  if (anchors.length >= 2) {
    const anchorMed = median(anchors.map((a) => a.val));
    let wSum = 0;
    let vSum = 0;
    for (const a of anchors) {
      // Down-weight any single anchor that is >2.5x away from anchor median
      const ratio = anchorMed > 0 ? a.val / anchorMed : 1;
      const effW = ratio > 2.5 || ratio < 0.4 ? a.w * 0.15 : a.w;
      vSum += a.val * effW;
      wSum += effW;
    }
    baseline = wSum > 0 ? vSum / wSum : vwap;
  } else if (anchors.length === 1) {
    baseline = anchors[0].val;
  }

  // Empirical Bayes volume-credibility weight w_V = V / (V + V0)
  const vol = Math.max(0, Number(dailyVolume) || 0);
  const v0 = isBazaar ? 80 : 12;
  const wV = vol / (vol + v0);

  // Shrink live VWAP toward multi-day smoothed baseline
  const ebPrice = anchors.length > 0 ? wV * vwap + (1 - wV) * baseline : vwap;

  // Asymmetric upside cap: tighter for low-volume items, looser for high-volume Bazaar items
  const deltaCap = 0.04 + 0.11 * wV; // 4% to 15% max upside above multi-day EB fair value
  const upperCap = anchors.length > 0 ? ebPrice * (1 + deltaCap) : vwap;
  const medianCap = medianPrice > 0 ? medianPrice * (isBazaar ? 1.18 : 1.12) : Infinity;

  const safeSellPrice = Math.min(vwap, upperCap, medianCap);
  const spikePct = baseline > 0 ? ((spot - baseline) / baseline) * 100 : 0;
  const wasCapped = safeSellPrice < vwap * 0.985;
  const isOutlier = anchors.length > 0 && (spikePct > 30 || spot > safeSellPrice * 1.22);

  // Reliability score (0-100): blends volume credibility, anchor coverage, and absence of spike
  const anchorScore = Math.min(1, anchors.length / 2) * 25;
  const volScore = wV * 45;
  const stabilityScore = Math.max(0, 30 - Math.min(30, Math.abs(spikePct) * 0.6));
  const reliabilityScore = Math.round(Math.max(10, Math.min(99, anchorScore + volScore + stabilityScore)));

  return {
    spotPrice: spot,
    vwapPrice: vwap,
    baselinePrice: baseline,
    ebPrice,
    safeSellPrice,
    volumeCredibility: Number(wV.toFixed(3)),
    spikePct: Number(spikePct.toFixed(1)),
    isOutlier,
    wasCapped,
    reliabilityScore,
    deltaCapPct: Number((deltaCap * 100).toFixed(1))
  };
}

/**
 * Tier-Monotonicity & Illogical Pricing Detector for Enchanted Books / Tiered Families.
 *
 * In Hypixel SkyBlock, combining 2× Level L books produces 1× Level (L+1).
 * Therefore, in a rational market, P_fair(L) <= 0.5 × P_fair(L+1).
 * However, loot-table tier upgrades (such as Kuudra T4 dropping Level IV books like
 * Strong Mana IV / Mana Vampire IV / Hardened Mana IV / Ferocious Mana IV while Kuudra T5
 * drops Level V with 10x–40x higher liquidity) frequently leave Level IV listed at nearly
 * the same price as (or higher than!) Level V on thin order books.
 *
 * Returns a Map<itemTag, anomalyAudit> and a sorted summary array of all detected distortions.
 */
const KUUDRA_BOOK_FAMILIES = new Set([
  'STRONG_MANA',
  'FEROCIOUS_MANA',
  'HARDENED_MANA',
  'MANA_VAMPIRE',
  'ULTIMATE_FATAL_TEMPO',
  'ULTIMATE_INFERNO'
]);

export function buildTierPricingAudit(bzProducts) {
  const byFamily = new Map();
  for (const [tag, prod] of Object.entries(bzProducts || {})) {
    if (!tag.startsWith('ENCHANTMENT_') || !prod?.quick_status) continue;
    const m = tag.match(/^ENCHANTMENT_(.+)_(\d+)$/);
    if (!m) continue;
    const family = m[1];
    const level = Number(m[2]);
    if (!Number.isFinite(level) || level < 1 || level > 10) continue;
    const qs = prod.quick_status;
    const topSellOffer = prod.buy_summary?.[0]?.pricePerUnit ?? qs.buyPrice ?? 0;
    const topBuyOrder = prod.sell_summary?.[0]?.pricePerUnit ?? qs.sellPrice ?? 0;
    const vwapOffer = orderBookVwap(prod.buy_summary, 4) || topSellOffer;
    const wkVol = Math.max(qs.buyMovingWeek || 0, qs.sellMovingWeek || 0);
    if (!byFamily.has(family)) byFamily.set(family, new Map());
    byFamily.get(family).set(level, {
      tag,
      family,
      level,
      topSellOffer,
      topBuyOrder,
      vwapOffer,
      wkVol
    });
  }

  const auditMap = new Map();
  const anomalies = [];

  for (const [family, levelsMap] of byFamily.entries()) {
    const levels = Array.from(levelsMap.keys()).sort((a, b) => b - a); // top-down: L_max -> 1
    if (levels.length < 2) continue;

    // Walk top-down to propagate rational 0.5x combine ceilings from liquid higher tiers
    const rationalFloorByLevel = new Map();
    const anchorSourceByLevel = new Map();

    for (const lvl of levels) {
      const cur = levelsMap.get(lvl);
      const curRefPrice = cur.vwapOffer > 0 ? cur.vwapOffer : cur.topBuyOrder;

      // Check direct higher level L+1 (or nearest liquid higher level L+k -> divide by 2^k)
      let bestHigher = null;
      let bestCap = Infinity;
      for (const hiLvl of levels) {
        if (hiLvl <= lvl) continue;
        const hi = levelsMap.get(hiLvl);
        // Higher tier must have meaningful price & liquidity to anchor lower tiers
        const hiRef = rationalFloorByLevel.get(hiLvl) || (hi.vwapOffer > 0 ? hi.vwapOffer : hi.topBuyOrder);
        if (hiRef <= 5_000 || hi.wkVol < 40) continue;
        const stepDiff = hiLvl - lvl;
        const cap = hiRef / Math.pow(2, stepDiff);
        if (cap < bestCap) {
          bestCap = cap;
          bestHigher = { ...hi, hiRef, stepDiff, cap };
        }
      }

      if (bestHigher && Number.isFinite(bestCap)) {
        const effCap = Math.min(curRefPrice > 0 ? curRefPrice : bestCap, bestCap);
        rationalFloorByLevel.set(lvl, effCap);
        anchorSourceByLevel.set(lvl, bestHigher);

        // Detect flat or inverted pricing: listed price exceeds 1.25× the rational 2-for-1 ceiling
        // (i.e. > 62.5% of L+1 price for adjacent tiers, or > L+1 outright)
        const ratioToHigher = bestHigher.hiRef > 0 ? curRefPrice / bestHigher.hiRef : 0;
        const overpayVsRational = bestCap > 0 ? curRefPrice / bestCap : 0;
        const isInverted = bestHigher.stepDiff === 1 && curRefPrice >= bestHigher.hiRef * 0.92;
        const isFlatOrOverpriced = curRefPrice > 15_000 && overpayVsRational >= 1.25;

        if (isFlatOrOverpriced) {
          const isKuudraLootUpgrade = KUUDRA_BOOK_FAMILIES.has(family) && lvl <= 4 && bestHigher.level === 5;
          const severity = isInverted ? 'INVERTED' : 'FLAT';
          const reason = isKuudraLootUpgrade
            ? `Kuudra T${lvl}→T5 loot-upgrade distortion: Lv.${lvl} listed at ${Math.round(ratioToHigher * 100)}% of Lv.${bestHigher.level} despite requiring ${Math.pow(2, bestHigher.stepDiff)}× books (Lv.${bestHigher.level} has ${bestHigher.wkVol.toLocaleString()}/wk vol vs ${cur.wkVol.toLocaleString()}/wk). Rational cap = ${Math.round(bestCap).toLocaleString()}c.`
            : `${severity === 'INVERTED' ? 'Tier-inverted' : 'Flat/overpriced'} book ladder: Lv.${lvl} listed at ${Math.round(ratioToHigher * 100)}% of Lv.${bestHigher.level} despite ${Math.pow(2, bestHigher.stepDiff)}× anvil combine ratio. Rational cap ≤ ${Math.round(bestCap).toLocaleString()}c.`;

          const record = {
            tag: cur.tag,
            family,
            level: lvl,
            higherTag: bestHigher.tag,
            higherLevel: bestHigher.level,
            higherPrice: bestHigher.hiRef,
            higherWkVol: bestHigher.wkVol,
            spotPrice: curRefPrice,
            instaSellPrice: cur.topBuyOrder,
            wkVol: cur.wkVol,
            rationalCap: bestCap,
            ratioToHigherPct: Math.round(ratioToHigher * 100),
            overpayFactor: Number(overpayVsRational.toFixed(2)),
            severity,
            isKuudraLootUpgrade,
            isDistorted: true,
            reason
          };
          auditMap.set(cur.tag, record);
          anomalies.push(record);
        }
      } else if (curRefPrice > 0) {
        rationalFloorByLevel.set(lvl, curRefPrice);
      }
    }
  }

  anomalies.sort((a, b) => (b.isKuudraLootUpgrade ? 1 : 0) - (a.isKuudraLootUpgrade ? 1 : 0) || b.spotPrice - a.spotPrice);
  return { auditMap, anomalies };
}

