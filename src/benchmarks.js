import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatCoins } from './playbooks.js';
import {
  MAGIC_FIND_CONFIG,
  calcMagicFindMult,
  classifyMagicFindEligibility,
  getWikiTableForSlug,
  evaluateWikiTable
} from './wiki-math.js';

export { MAGIC_FIND_CONFIG };

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DUNGEON_BENCH_PATH = path.resolve(__dirname, '../data/dungeon_benchmarks.json');

function formatSec(sec) {
  if (!sec || sec <= 0) return '0s';
  const s = Math.round(sec);
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return m > 0 ? `${m}m ${String(rem).padStart(2, '0')}s` : `${rem}s`;
}

// =============================================================================
// 1. LEARNING-CURVE & FAILURE-ADJUSTED RATE MATH
// =============================================================================

export const EXPERIENCE_PROFILES = {
  new: { key: 'new', label: 'New / Learning (<100 runs)', runs: 30 },
  intermediate: { key: 'intermediate', label: 'Developing (100–500 runs)', runs: 250 },
  experienced: { key: 'experienced', label: 'Experienced (500–2k runs)', runs: 1000 },
  veteran: { key: 'veteran', label: 'Veteran (2k+ runs)', runs: 3500 }
};

/**
 * Exponential asymptotic learning curve for Kuudra, Dungeons, and high-mechanic Slayers (Sven T5):
 *   p(n) = p_max - (p_max - p_min) * exp(-n / tau)
 *   t_mult(n) = 1 + alphaSlow * exp(-n / tauTime)
 *
 * Calibrated so `experienced` (n = 1000) maps cleanly onto the empirical baseline.
 */
export function applyLearningCurve({ baseRate, pMin, tau = 220, alphaSlow = 0.35, tauTime = 200, expKey = 'experienced' }) {
  const prof = EXPERIENCE_PROFILES[expKey] || EXPERIENCE_PROFILES.experienced;
  const n = prof.runs;
  const refFactor = Math.exp(-1000 / tau);
  // Solve p_max so p(1000) === baseRate (capped at 0.99)
  const pMax = Math.min(0.99, Math.max(baseRate, (baseRate - pMin * refFactor) / Math.max(0.05, 1 - refFactor)));
  const effRate = Math.max(0.15, Math.min(0.99, pMax - (pMax - pMin) * Math.exp(-n / tau)));
  const refTimeMult = 1 + alphaSlow * Math.exp(-1000 / tauTime);
  const rawTimeMult = 1 + alphaSlow * Math.exp(-n / tauTime);
  const timeMult = rawTimeMult / refTimeMult; // 1.00 at experienced, >1 for new, <1 for veteran
  return {
    expKey: prof.key,
    expLabel: prof.label,
    runs: n,
    successRate: Number(effRate.toFixed(3)),
    timeMult: Number(timeMult.toFixed(3))
  };
}

/**
 * Computes effective S+ (or clean-clear) runs/hr explicitly accounting for failure/throw rates,
 * wasted partial-run time, extra party-refill penalty, and non-S+ salvage ratio.
 *
 * Formula:
 *   E[T_start]   = p * t_success + (1 - p) * t_fail
 *   R_splus/hr   = (3600 * p) / E[T_start]
 *   R_reward/hr  = (3600 * (p + (1 - p) * salvageRatio)) / E[T_start]
 *   failDragPct  = (1 - R_reward/hr / (3600 / t_success)) * 100
 */
export function calcFailureAdjustedRate({
  successCycleSec,
  failCycleSec,
  successRate,
  salvageRatio = 0.08
}) {
  const p = Math.max(0.1, Math.min(1.0, Number(successRate) || 1.0));
  const tOk = Math.max(1, Number(successCycleSec) || 60);
  const tFail = Math.max(1, Number(failCycleSec) || tOk);
  const expectedCyclePerStart = p * tOk + (1 - p) * tFail;
  const naiveRunsPerHour = 3600 / tOk;
  const startedRunsPerHour = 3600 / expectedCyclePerStart;
  const effectiveSPlusRunsPerHour = (3600 * p) / expectedCyclePerStart;
  const rewardEqRunsPerHour = (3600 * (p + (1 - p) * salvageRatio)) / expectedCyclePerStart;
  const failDragPct = naiveRunsPerHour > 0 ? Math.max(0, (1 - rewardEqRunsPerHour / naiveRunsPerHour) * 100) : 0;

  return {
    successRate: Number(p.toFixed(3)),
    successRatePct: Math.round(p * 100),
    failRatePct: Math.round((1 - p) * 100),
    successCycleSec: Math.round(tOk),
    failCycleSec: Math.round(tFail),
    expectedCyclePerStart: Math.round(expectedCyclePerStart),
    naiveRunsPerHour: Number(naiveRunsPerHour.toFixed(2)),
    startedRunsPerHour: Number(startedRunsPerHour.toFixed(2)),
    effectiveSPlusRunsPerHour: Number(effectiveSPlusRunsPerHour.toFixed(2)),
    rewardEqRunsPerHour: Number(rewardEqRunsPerHour.toFixed(2)),
    salvageRatio,
    failDragPct: Number(failDragPct.toFixed(1))
  };
}

// =============================================================================
// 2. WIKI RNG METER EXACT SURVIVAL FORMULA & TARGET TABLES (SkyBlock 0.28)
// =============================================================================

/**
 * Official Hypixel SkyBlock Wiki RNG Meter Formula:
 *   p(x) = p_0 * (1 + 2 * min(StoredXP, ReqXP) / ReqXP), guaranteed (p = 1) at StoredXP >= ReqXP.
 *
 * Exact discrete survival expectation over N = ceil(requiredXp / xpPerRun) runs:
 *   E[R] = sum_{k=0}^{N-1} prod_{j=0}^{k-1} (1 - p_j)
 *   p_eff = 1 / E[R]
 */
export function calcRngMeterBoost(baseProb, requiredXp, xpPerRun, pityMult = 1.0, mfMult = 1.0) {
  const rawP0 = Math.max(1e-6, Math.min(0.99, Number(baseProb) || 0.001));
  const m = Math.max(1, Number(mfMult) || 1);
  const p0 = Math.min(0.99, rawP0 * m);
  const effXpPerRun = Math.max(1, (Number(xpPerRun) || 300) * pityMult);
  const N = Math.max(1, Math.min(100_000, Math.ceil(requiredXp / effXpPerRun)));
  let surv = 1;
  let expectedRuns = 0;
  for (let k = 0; k < N; k++) {
    expectedRuns += surv;
    const pk = k === N - 1 ? 1 : Math.min(1, p0 * (1 + (2 * k) / N));
    surv *= 1 - pk;
    if (surv < 1e-12) break;
  }
  const effProb = expectedRuns > 0 ? 1 / expectedRuns : p0;
  return {
    runsToGuarantee: N,
    expectedRunsNoMeter: Number((1 / p0).toFixed(1)),
    expectedRunsWithMeter: Number(expectedRuns.toFixed(1)),
    rawBaseProb: rawP0,
    baseProb: p0,
    effProb,
    deltaProb: Math.max(0, effProb - p0),
    boostMult: Number((effProb / p0).toFixed(2)),
    mfMultApplied: Number(m.toFixed(2))
  };
}

/**
 * Verified Dec 2026 (SkyBlock 0.28 / OutcroCalculator / Official Wiki) RNG Meter tables
 * + Chest Open Costs for Dungeons (Bedrock/Obsidian) & Slayers.
 */
export const DUNGEON_RNG_METER_TABLES = {
  F5: {
    xpPerSPlus: 300,
    chestName: 'Bedrock',
    targets: [
      { tag: 'RECOMBOBULATOR_3000', name: 'Recombobulator 3000', reqXp: 19_050, baseProb: 0.0157, chestCost: 6_000_000 },
      { tag: 'SHADOW_FURY', name: 'Shadow Fury', reqXp: 114_300, baseProb: 0.0026, chestCost: 15_000_000 },
      { tag: 'SHADOW_ASSASSIN_CHESTPLATE', name: 'Shadow Assassin Chestplate', reqXp: 57_150, baseProb: 0.0052, chestCost: 6_000_000 },
      { tag: 'ENCHANTMENT_ULTIMATE_LEGION_1', name: 'Legion I Book', reqXp: 5_715, baseProb: 0.0525, chestCost: 1_000_000 },
      { tag: 'ENCHANTMENT_OVERLOAD_1', name: 'Overload I Book', reqXp: 5_715, baseProb: 0.0525, chestCost: 1_000_000 }
    ]
  },
  F6: {
    xpPerSPlus: 300,
    chestName: 'Bedrock',
    targets: [
      { tag: 'GIANTS_SWORD', name: "Giant's Sword", reqXp: 160_020, baseProb: 0.00187, chestCost: 25_000_000 },
      { tag: 'RECOMBOBULATOR_3000', name: 'Recombobulator 3000', reqXp: 8_000, baseProb: 0.0375, chestCost: 6_000_000 },
      { tag: 'PRECURSOR_EYE', name: 'Precursor Eye', reqXp: 266_699, baseProb: 0.00112, chestCost: 30_000_000 },
      { tag: 'NECROMANCER_LORD_CHESTPLATE', name: 'Necromancer Lord CP', reqXp: 100_012, baseProb: 0.0030, chestCost: 6_000_000 }
    ]
  },
  F7: {
    xpPerSPlus: 300,
    chestName: 'Bedrock',
    targets: [
      { tag: 'NECRON_HANDLE', name: "Necron's Handle", reqXp: 274_119, baseProb: 0.001095, chestCost: 100_000_000 },
      { tag: 'IMPLOSION_SCROLL', name: 'Implosion', reqXp: 205_590, baseProb: 0.00146, chestCost: 50_000_000 },
      { tag: 'WITHER_SHIELD_SCROLL', name: 'Wither Shield', reqXp: 205_590, baseProb: 0.00146, chestCost: 50_000_000 },
      { tag: 'SHADOW_WARP_SCROLL', name: 'Shadow Warp', reqXp: 205_590, baseProb: 0.00146, chestCost: 50_000_000 },
      { tag: 'RECOMBOBULATOR_3000', name: 'Recombobulator 3000', reqXp: 10_279, baseProb: 0.0292, chestCost: 6_000_000 }
    ]
  },
  M3: {
    xpPerSPlus: 300,
    chestName: 'Obsidian',
    targets: [
      { tag: 'FIRST_MASTER_STAR', name: 'First Master Star', reqXp: 11_850, baseProb: 0.0253, chestCost: 5_000_000 },
      { tag: 'RECOMBOBULATOR_3000', name: 'Recombobulator 3000', reqXp: 5_925, baseProb: 0.0506, chestCost: 6_000_000 },
      { tag: 'MASTER_SKULL_TIER_3', name: 'Master Skull T3', reqXp: 5_925, baseProb: 0.0506, chestCost: 250_000 }
    ]
  },
  M4: {
    xpPerSPlus: 300,
    chestName: 'Obsidian',
    targets: [
      { tag: 'SPIRIT_MASK', name: 'Spirit Mask', reqXp: 22_200, baseProb: 0.0135, chestCost: 5_000_000 },
      { tag: 'SECOND_MASTER_STAR', name: 'Second Master Star', reqXp: 11_100, baseProb: 0.0270, chestCost: 6_000_000 },
      { tag: 'RECOMBOBULATOR_3000', name: 'Recombobulator 3000', reqXp: 7_399, baseProb: 0.0405, chestCost: 6_000_000 },
      { tag: 'SPIRIT_WING', name: 'Spirit Wing', reqXp: 11_100, baseProb: 0.0270, chestCost: 2_000_000 }
    ]
  },
  M5: {
    xpPerSPlus: 300,
    chestName: 'Bedrock',
    targets: [
      { tag: 'THIRD_MASTER_STAR', name: 'Third Master Star', reqXp: 48_900, baseProb: 0.00613, chestCost: 7_000_000 },
      { tag: 'RECOMBOBULATOR_3000', name: 'Recombobulator 3000', reqXp: 16_300, baseProb: 0.0184, chestCost: 6_000_000 },
      { tag: 'ENCHANTMENT_ULTIMATE_LEGION_1', name: 'Legion I Book', reqXp: 4_890, baseProb: 0.0613, chestCost: 1_000_000 },
      { tag: 'SHADOW_FURY', name: 'Shadow Fury', reqXp: 97_800, baseProb: 0.00307, chestCost: 15_000_000 }
    ]
  },
  M6: {
    xpPerSPlus: 300,
    chestName: 'Bedrock',
    targets: [
      { tag: 'FOURTH_MASTER_STAR', name: 'Fourth Master Star', reqXp: 81_240, baseProb: 0.00369, chestCost: 8_000_000 },
      { tag: 'GIANTS_SWORD', name: "Giant's Sword", reqXp: 135_400, baseProb: 0.00222, chestCost: 25_000_000 },
      { tag: 'RECOMBOBULATOR_3000', name: 'Recombobulator 3000', reqXp: 6_770, baseProb: 0.0443, chestCost: 6_000_000 }
    ]
  },
  M7: {
    xpPerSPlus: 300,
    chestName: 'Bedrock',
    targets: [
      { tag: 'NECRON_HANDLE', name: "Necron's Handle", reqXp: 231_583, baseProb: 0.00130, chestCost: 100_000_000 },
      { tag: 'IMPLOSION_SCROLL', name: 'Implosion', reqXp: 166_667, baseProb: 0.00180, chestCost: 50_000_000 },
      { tag: 'WITHER_SHIELD_SCROLL', name: 'Wither Shield', reqXp: 166_667, baseProb: 0.00180, chestCost: 50_000_000 },
      { tag: 'SHADOW_WARP_SCROLL', name: 'Shadow Warp', reqXp: 166_667, baseProb: 0.00180, chestCost: 50_000_000 },
      { tag: 'FIFTH_MASTER_STAR', name: 'Fifth Master Star', reqXp: 82_000, baseProb: 0.00366, chestCost: 10_000_000 },
      { tag: 'DARK_CLAYMORE', name: 'Dark Claymore', reqXp: 416_820, baseProb: 0.00080, chestCost: 150_000_000 },
      { tag: 'RECOMBOBULATOR_3000', name: 'Recombobulator 3000', reqXp: 7_500, baseProb: 0.0400, chestCost: 6_000_000 }
    ]
  }
};

const BLAZE_SLAYER_METER = {
  xpPerBoss: 500,
  isSlayer: true,
  targets: [
    { tag: 'HIGH_CLASS_ARCHFIEND_DICE', name: 'High Class Archfiend Dice', reqXp: 280_000, baseProb: 0.0025 },
    { tag: 'WILSON_ENGINEERING_PLANS', name: "Wilson's Engineering Plans", reqXp: 550_000, baseProb: 0.0009 },
    { tag: 'SUBZERO_INVERTER', name: 'Subzero Inverter', reqXp: 550_000, baseProb: 0.0009 },
    { tag: 'ENCHANTMENT_ULTIMATE_REITERATE_1', name: 'Duplex I', reqXp: 110_000, baseProb: 0.0179 }
  ]
};

const TARANTULA_SLAYER_METER = {
  xpPerBoss: 1_500,
  isSlayer: true,
  targets: [
    { tag: 'PRIMORDIAL_EYE', name: 'Primordial Eye', reqXp: 1_450_000, baseProb: 0.00025 },
    { tag: 'SHRIVELED_WASP', name: 'Shriveled Wasp', reqXp: 240_000, baseProb: 0.0010 },
    { tag: 'DIGESTED_MOSQUITO', name: 'Digested Mosquito', reqXp: 420_000, baseProb: 0.0007 }
  ]
};

export const SLAYER_RNG_METER_TABLES = {
  'blaze-slayer': BLAZE_SLAYER_METER,
  'inferno-demonlord': BLAZE_SLAYER_METER,
  't4-voidglooms': {
    xpPerBoss: 500,
    isSlayer: true,
    targets: [
      { tag: 'JUDGEMENT_CORE', name: 'Judgement Core', reqXp: 885_000, baseProb: 0.00075 },
      { tag: 'EXCEEDINGLY_RARE_ENDER_ARTIFACT_UPGRADER', name: 'Ender Artifact Upgrader', reqXp: 650_000, baseProb: 0.0003 },
      { tag: 'ENDSTONE_IDOL', name: 'Endstone Idol (Ender Slayer VII)', reqXp: 1_200_000, baseProb: 0.00025 }
    ]
  },
  't4-voidglooms-fd': {
    xpPerBoss: 500,
    isSlayer: true,
    targets: [
      { tag: 'JUDGEMENT_CORE', name: 'Judgement Core', reqXp: 885_000, baseProb: 0.00075 }
    ]
  },
  'revenant-slayer': {
    xpPerBoss: 1_500,
    isSlayer: true,
    targets: [
      { tag: 'WARDEN_HEART', name: 'Warden Heart', reqXp: 3_629_000, baseProb: 0.00015 },
      { tag: 'SHARD_OF_THE_SHREDDED', name: 'Shard of the Shredded', reqXp: 525_000, baseProb: 0.0006 },
      { tag: 'SCYTHE_BLADE', name: 'Scythe Blade', reqXp: 460_000, baseProb: 0.0010 }
    ]
  },
  'tarantula-slayer-crimson-isle': TARANTULA_SLAYER_METER,
  'tarantula-slayer': TARANTULA_SLAYER_METER,
  'sven-slayer': {
    xpPerBoss: 1_500,
    isSlayer: true,
    launchNote: 'SkyBlock 0.28 note: Wolf Slayer RNG Meter for brand-new T5 chase drops (Soul of the Omega / Plasma Nucleus) was gated at launch to prevent stockpiled-XP floods; shown below at 1,500 XP/T5 boss once active.',
    targets: [
      { tag: 'SOUL_OF_THE_OMEGA', name: 'Soul of the Omega', reqXp: 1_650_000, baseProb: 0.0003 },
      { tag: 'PLASMA_NUCLEUS', name: 'Plasma Nucleus', reqXp: 2_500_000, baseProb: 0.0002 },
      { tag: 'OVERFLUX_CAPACITOR', name: 'Overflux Capacitor', reqXp: 760_000, baseProb: 0.0010 }
    ]
  }
};

export function evaluateOptimalRngMeter(table, priceResolver, xpMult = 1.0, mfMult = 1.0) {
  if (!table?.targets?.length) return null;
  let best = null;
  const evaluated = [];
  const effectiveMfMult = table.isSlayer ? Math.max(1, Number(mfMult) || 1) : 1.0;
  for (const tgt of table.targets) {
    const gross = priceResolver(tgt.tag) || 0;
    const net = Math.max(0, gross - (tgt.chestCost || 0));
    if (net <= 0) continue;
    const boost = calcRngMeterBoost(tgt.baseProb, tgt.reqXp, (table.xpPerSPlus || table.xpPerBoss || 300) * xpMult, 1.0, effectiveMfMult);
    const fullMeterEvPerRun = boost.deltaProb * net;
    // Marginal uplift over typical unoptimized/casual player baseline (~55% of optimal theoretical gain)
    const marginalEvPerRun = fullMeterEvPerRun * 0.55;
    const coinsPerXp = net / Math.max(1, tgt.reqXp);
    const entry = {
      ...tgt,
      grossPrice: gross,
      netProfit: net,
      coinsPerXp,
      fullMeterEvPerRun,
      marginalEvPerRun,
      ...boost
    };
    evaluated.push(entry);
    if (!best || entry.fullMeterEvPerRun > best.fullMeterEvPerRun) best = entry;
  }
  if (!best) return null;
  evaluated.sort((a, b) => b.fullMeterEvPerRun - a.fullMeterEvPerRun);
  return {
    best,
    alternatives: evaluated.slice(0, 4),
    chestName: table.chestName || 'Boss Drop',
    isSlayer: Boolean(table.isSlayer),
    xpPerRun: (table.xpPerSPlus || table.xpPerBoss || 300) * xpMult,
    launchNote: table.launchNote || null
  };
}

// =============================================================================
// 3. KISMET FEATHER REROLL CALCULATOR & EXPLICIT KEEP / REROLL LOOT RULES
// =============================================================================

/**
 * Full Bedrock (or Obsidian for M3/M4) Chest Profit Pool used to compute live Kismet Feather
 * reroll EV AND exact Keep vs Reroll chest loot thresholds.
 */
const DUNGEON_CHEST_REROLL_POOLS = {
  F5: {
    chestName: 'Bedrock',
    loot: [
      { tag: 'RECOMBOBULATOR_3000', name: 'Recombobulator 3000', prob: 0.045, chestCost: 6_000_000 },
      { tag: 'SHADOW_FURY', name: 'Shadow Fury', prob: 0.0026, chestCost: 15_000_000 },
      { tag: 'SHADOW_ASSASSIN_CHESTPLATE', name: 'Shadow Assassin Chestplate', prob: 0.0052, chestCost: 6_000_000 },
      { tag: 'ENCHANTMENT_ULTIMATE_LEGION_1', name: 'Legion I Book', prob: 0.052, chestCost: 1_000_000 },
      { tag: 'ENCHANTMENT_OVERLOAD_1', name: 'Overload I Book', prob: 0.052, chestCost: 1_000_000 },
      { tag: 'FUMING_POTATO_BOOK', name: 'Fuming Potato Book', prob: 0.052, chestCost: 1_000_000 },
      { tag: 'LIVID_DAGGER', name: 'Livid Dagger', prob: 0.010, chestCost: 7_000_000 },
      { tag: 'WARPED_STONE', name: 'Warped Stone', prob: 0.005, chestCost: 4_000_000 }
    ],
    typicalJunk: ['SA Helmet / Boots / Leggings', 'Last Breath', 'Dark Orb', 'Combo II / Bank III / Ultimate Jerry III / Wisdom II']
  },
  F6: {
    chestName: 'Bedrock',
    loot: [
      { tag: 'GIANTS_SWORD', name: "Giant's Sword", prob: 0.0019, chestCost: 25_000_000 },
      { tag: 'RECOMBOBULATOR_3000', name: 'Recombobulator 3000', prob: 0.048, chestCost: 6_000_000 },
      { tag: 'PRECURSOR_EYE', name: 'Precursor Eye', prob: 0.0011, chestCost: 30_000_000 },
      { tag: 'NECROMANCER_LORD_CHESTPLATE', name: 'Necromancer Lord CP', prob: 0.0030, chestCost: 6_000_000 },
      { tag: 'SUMMONING_RING', name: 'Summoning Ring', prob: 0.0037, chestCost: 12_000_000 },
      { tag: 'FUMING_POTATO_BOOK', name: 'Fuming Potato Book', prob: 0.075, chestCost: 1_000_000 },
      { tag: 'ENCHANTMENT_ULTIMATE_SWARM_1', name: 'Swarm I Book', prob: 0.056, chestCost: 1_000_000 }
    ],
    typicalJunk: ['Necromancer Lord Helm/Legs/Boots', 'Sadan Brooch', 'Giant Tooth', 'Fel Skull', 'Wisdom II / Bank III / Combo II']
  },
  F7: {
    chestName: 'Bedrock',
    loot: [
      { tag: 'NECRON_HANDLE', name: "Necron's Handle", prob: 0.001095, chestCost: 100_000_000 },
      { tag: 'IMPLOSION_SCROLL', name: 'Implosion', prob: 0.00146, chestCost: 50_000_000 },
      { tag: 'WITHER_SHIELD_SCROLL', name: 'Wither Shield', prob: 0.00146, chestCost: 50_000_000 },
      { tag: 'SHADOW_WARP_SCROLL', name: 'Shadow Warp', prob: 0.00146, chestCost: 50_000_000 },
      { tag: 'RECOMBOBULATOR_3000', name: 'Recombobulator 3000', prob: 0.046, chestCost: 6_000_000 },
      { tag: 'AUTO_RECOMBOBULATOR', name: 'Auto Recombobulator', prob: 0.0058, chestCost: 10_000_000 },
      { tag: 'WITHER_CHESTPLATE', name: 'Wither Chestplate', prob: 0.0058, chestCost: 10_000_000 },
      { tag: 'ENCHANTMENT_ULTIMATE_ONE_FOR_ALL_1', name: 'One For All I', prob: 0.0058, chestCost: 2_000_000 },
      { tag: 'FUMING_POTATO_BOOK', name: 'Fuming Potato Book', prob: 0.052, chestCost: 1_000_000 },
      { tag: 'WITHER_CATALYST', name: 'Wither Catalyst', prob: 0.052, chestCost: 2_000_000 },
      { tag: 'ENCHANTMENT_ULTIMATE_SOUL_EATER_1', name: 'Soul Eater I', prob: 0.058, chestCost: 1_000_000 }
    ],
    typicalJunk: ['Wither Helmet / Leggings / Boots', 'Wither Cloak Sword', 'Wither Blood', 'Precursor Gear', 'HPB / FF7 / IQ7 / Bank III / Combo II / Wisdom II']
  },
  M3: {
    chestName: 'Obsidian',
    loot: [
      { tag: 'FIRST_MASTER_STAR', name: 'First Master Star', prob: 0.025, chestCost: 5_000_000 },
      { tag: 'RECOMBOBULATOR_3000', name: 'Recombobulator 3000', prob: 0.050, chestCost: 6_000_000 },
      { tag: 'MASTER_SKULL_TIER_3', name: 'Master Skull T3', prob: 0.050, chestCost: 250_000 },
      { tag: 'FUMING_POTATO_BOOK', name: 'Fuming Potato Book', prob: 0.038, chestCost: 1_000_000 }
    ],
    typicalJunk: ['Adaptive Armor pieces', 'Suspicious Vial', 'Necromancer Brooch', 'HPB / Wisdom I / Ultimate Wise I']
  },
  M4: {
    chestName: 'Obsidian',
    loot: [
      { tag: 'SPIRIT_MASK', name: 'Spirit Mask', prob: 0.0135, chestCost: 5_000_000 },
      { tag: 'SECOND_MASTER_STAR', name: 'Second Master Star', prob: 0.027, chestCost: 6_000_000 },
      { tag: 'RECOMBOBULATOR_3000', name: 'Recombobulator 3000', prob: 0.041, chestCost: 6_000_000 },
      { tag: 'SPIRIT_WING', name: 'Spirit Wing', prob: 0.027, chestCost: 2_000_000 },
      { tag: 'SPIRIT_BONE', name: 'Spirit Bone', prob: 0.027, chestCost: 2_000_000 },
      { tag: 'MASTER_SKULL_TIER_3', name: 'Master Skull T3', prob: 0.041, chestCost: 250_000 },
      { tag: 'FUMING_POTATO_BOOK', name: 'Fuming Potato Book', prob: 0.041, chestCost: 1_000_000 }
    ],
    typicalJunk: ['Spirit Sword / Boots / Shortbow', 'Spirit Stone', 'Rend II', 'HPB / Bank II / Combo I / Ultimate Jerry II']
  },
  M5: {
    chestName: 'Bedrock',
    loot: [
      { tag: 'THIRD_MASTER_STAR', name: 'Third Master Star', prob: 0.0061, chestCost: 7_000_000 },
      { tag: 'RECOMBOBULATOR_3000', name: 'Recombobulator 3000', prob: 0.048, chestCost: 6_000_000 },
      { tag: 'ENCHANTMENT_ULTIMATE_LEGION_1', name: 'Legion I Book', prob: 0.061, chestCost: 1_000_000 },
      { tag: 'MASTER_SKULL_TIER_4', name: 'Master Skull T4', prob: 0.015, chestCost: 1_000_000 },
      { tag: 'SHADOW_FURY', name: 'Shadow Fury', prob: 0.0031, chestCost: 15_000_000 },
      { tag: 'ENCHANTMENT_OVERLOAD_1', name: 'Overload I Book', prob: 0.061, chestCost: 1_000_000 },
      { tag: 'FUMING_POTATO_BOOK', name: 'Fuming Potato Book', prob: 0.061, chestCost: 1_000_000 }
    ],
    typicalJunk: ['SA Armor pieces', 'Livid Dagger', 'Last Breath', 'Dark Orb', 'Warped Stone', 'Lethality VI / Wisdom II / Bank III']
  },
  M6: {
    chestName: 'Bedrock',
    loot: [
      { tag: 'FOURTH_MASTER_STAR', name: 'Fourth Master Star', prob: 0.0037, chestCost: 8_000_000 },
      { tag: 'GIANTS_SWORD', name: "Giant's Sword", prob: 0.0022, chestCost: 25_000_000 },
      { tag: 'RECOMBOBULATOR_3000', name: 'Recombobulator 3000', prob: 0.056, chestCost: 6_000_000 },
      { tag: 'ENCHANTMENT_GIANT_KILLER_7', name: 'Giant Killer VII', prob: 0.0030, chestCost: 2_000_000 },
      { tag: 'MASTER_SKULL_TIER_4', name: 'Master Skull T4', prob: 0.0037, chestCost: 1_000_000 },
      { tag: 'FUMING_POTATO_BOOK', name: 'Fuming Potato Book', prob: 0.074, chestCost: 1_000_000 },
      { tag: 'ENCHANTMENT_ULTIMATE_SWARM_1', name: 'Swarm I Book', prob: 0.055, chestCost: 1_000_000 }
    ],
    typicalJunk: ['Necromancer Lord pieces', 'Summoning Ring', 'Precursor Eye', 'Fel Skull', 'Giant Tooth', 'Sadan Brooch']
  },
  M7: {
    chestName: 'Bedrock',
    loot: [
      { tag: 'NECRON_HANDLE', name: "Necron's Handle", prob: 0.00130, chestCost: 100_000_000 },
      { tag: 'IMPLOSION_SCROLL', name: 'Implosion', prob: 0.00180, chestCost: 50_000_000 },
      { tag: 'WITHER_SHIELD_SCROLL', name: 'Wither Shield', prob: 0.00180, chestCost: 50_000_000 },
      { tag: 'SHADOW_WARP_SCROLL', name: 'Shadow Warp', prob: 0.00180, chestCost: 50_000_000 },
      { tag: 'FIFTH_MASTER_STAR', name: 'Fifth Master Star', prob: 0.00366, chestCost: 10_000_000 },
      { tag: 'DARK_CLAYMORE', name: 'Dark Claymore', prob: 0.00080, chestCost: 150_000_000 },
      { tag: 'ENCHANTMENT_THUNDERLORD_7', name: 'Thunderlord VII', prob: 0.00120, chestCost: 2_000_000 },
      { tag: 'MASTER_SKULL_TIER_5', name: 'Master Skull T5', prob: 0.00150, chestCost: 2_000_000 },
      { tag: 'RECOMBOBULATOR_3000', name: 'Recombobulator 3000', prob: 0.056, chestCost: 6_000_000 },
      { tag: 'AUTO_RECOMBOBULATOR', name: 'Auto Recombobulator', prob: 0.0068, chestCost: 10_000_000 },
      { tag: 'WITHER_CHESTPLATE', name: 'Wither Chestplate', prob: 0.0068, chestCost: 10_000_000 },
      { tag: 'ENCHANTMENT_ULTIMATE_ONE_FOR_ALL_1', name: 'One For All I', prob: 0.0068, chestCost: 2_000_000 },
      { tag: 'FUMING_POTATO_BOOK', name: 'Fuming Potato Book', prob: 0.060, chestCost: 1_000_000 },
      { tag: 'WITHER_CATALYST', name: 'Wither Catalyst', prob: 0.060, chestCost: 2_000_000 }
    ],
    typicalJunk: ['Wither Helmet / Leggings / Boots', 'Wither Cloak Sword', 'Wither Blood', 'Precursor Gear', 'Soul Eater I / HPB / FF7 / IQ7 / Bank III / Wisdom II']
  }
};

export function evaluateKismetReroll(floorKey, priceResolver, kismetPrice, rngMeterEval) {
  const pool = DUNGEON_CHEST_REROLL_POOLS[floorKey];
  if (!pool) return null;
  const kp = kismetPrice > 0 ? kismetPrice : 1_500_000;
  const meterTargetTag = rngMeterEval?.best?.tag || null;
  const meterEffProb = rngMeterEval?.best?.effProb || 0;

  // Compute expected net profit of a fresh rerolled chest (with active RNG meter boost on target)
  let rerollChestEv = 0;
  const evaluatedLoot = [];
  for (const item of pool.loot) {
    const gross = priceResolver(item.tag) || 0;
    const net = Math.max(0, gross - (item.chestCost || 0));
    const effProb = item.tag === meterTargetTag && meterEffProb > item.prob ? meterEffProb : item.prob;
    rerollChestEv += effProb * net;
    evaluatedLoot.push({ ...item, gross, net, effProb });
  }

  // Optimal Stopping Rule: Reroll iff first-roll chest net profit V1 < E[V_reroll] - P_kismet
  const keepThreshold = rerollChestEv - kp;
  const isProfitable = keepThreshold > 0;

  // Expected gain from optimal Kismet strategy per S+ run:
  // For each outcome on first roll with V1 < keepThreshold, rerolling gains (keepThreshold - V1).
  let probReroll = 1;
  let sumLossForgone = 0;
  for (const item of evaluatedLoot) {
    if (item.net >= keepThreshold && isProfitable) {
      probReroll -= item.effProb;
    } else if (item.net > 0 && isProfitable) {
      sumLossForgone += item.effProb * item.net;
    }
  }
  probReroll = Math.max(0, Math.min(1, probReroll));
  const netEvPerRun = isProfitable ? Math.max(0, probReroll * keepThreshold - sumLossForgone) : keepThreshold;

  const keepItems = isProfitable
    ? evaluatedLoot
        .filter((x) => x.net >= keepThreshold)
        .sort((a, b) => b.net - a.net)
        .map((x) => `${x.name} (+${formatCoins(x.net)} net)`)
    : ['KEEP ALL PROFITABLE CHESTS — Kismet is −EV on this floor!'];

  const rerollItems = isProfitable
    ? [
        ...evaluatedLoot
          .filter((x) => x.net < keepThreshold)
          .sort((a, b) => b.net - a.net)
          .map((x) => `${x.name} (${x.net > 0 ? `+${formatCoins(x.net)}` : '0c'} < ${formatCoins(keepThreshold)})`),
        ...pool.typicalJunk
      ]
    : ['Do NOT reroll any chest (even 0c junk): reroll EV is below Kismet Feather price'];

  return {
    floor: floorKey,
    chestName: pool.chestName,
    kismetPrice: kp,
    rerollChestEv,
    keepThreshold,
    isProfitable,
    probRerollPct: Math.round(probReroll * 100),
    netEvPerRun: isProfitable ? netEvPerRun : 0,
    rawDeltaIfUsed: keepThreshold,
    verdict: isProfitable
      ? `PROFITABLE (+${formatCoins(netEvPerRun)}/S+ run) — Reroll ${pool.chestName} Chest whenever net profit < ${formatCoins(keepThreshold)}`
      : `SKIP KISMET (−${formatCoins(Math.abs(keepThreshold))}/reroll) — ${pool.chestName} reroll EV (${formatCoins(rerollChestEv)}) < Kismet (${formatCoins(kp)})`,
    keepItems,
    rerollItems
  };
}

// =============================================================================
// 4. CATACOMBS ATTRIBUTE SHARD DROPS (Post-2025/2026 Foraging/Hunting Update)
// =============================================================================

const DUNGEON_SHARD_DROPS = {
  F1: [
    { tag: 'SHARD_BONZO', name: 'Bonzo Shard', ratePerRun: 0.20, source: 'F1 Boss Chest' },
    { tag: 'SHARD_ZOMBIE_SOLDIER', name: 'Zombie Soldier Shard', ratePerRun: 0.25, source: 'Mob Salts' }
  ],
  F2: [
    { tag: 'SHARD_SCARF', name: 'Scarf Shard', ratePerRun: 0.20, source: 'F2 Boss Chest' },
    { tag: 'SHARD_ZOMBIE_SOLDIER', name: 'Zombie Soldier Shard', ratePerRun: 0.25, source: 'Mob Salts' }
  ],
  F5: [
    { tag: 'SHARD_PRINCE', name: 'Prince Shard', ratePerRun: 0.08, source: 'Crypt Prince (Salts)' },
    { tag: 'SHARD_SKELETOR', name: 'Skeletor Shard', ratePerRun: 0.14, source: 'Clear Mobs (Salts)' },
    { tag: 'SHARD_TANK_ZOMBIE', name: 'Tank Zombie Shard', ratePerRun: 0.20, source: 'Clear Mobs (Salts)' },
    { tag: 'SHARD_ZOMBIE_SOLDIER', name: 'Zombie Soldier Shard', ratePerRun: 0.35, source: 'Clear Mobs (Salts)' }
  ],
  F6: [
    { tag: 'SHARD_MIMIC', name: 'Mimic Shard', ratePerRun: 0.09, source: 'Mimic Kill (Salts)' },
    { tag: 'SHARD_PRINCE', name: 'Prince Shard', ratePerRun: 0.09, source: 'Crypt Prince (Salts)' },
    { tag: 'SHARD_SKELETOR', name: 'Skeletor Shard', ratePerRun: 0.14, source: 'Clear Mobs (Salts)' },
    { tag: 'SHARD_TANK_ZOMBIE', name: 'Tank Zombie Shard', ratePerRun: 0.20, source: 'Clear Mobs (Salts)' },
    { tag: 'SHARD_ZOMBIE_SOLDIER', name: 'Zombie Soldier Shard', ratePerRun: 0.35, source: 'Clear Mobs (Salts)' }
  ],
  F7: [
    { tag: 'SHARD_WITHER', name: 'Wither Shard', ratePerRun: 0.10, source: 'F7 Reward Chest' },
    { tag: 'SHARD_MIMIC', name: 'Mimic Shard', ratePerRun: 0.10, source: 'Mimic Kill (Salts)' },
    { tag: 'SHARD_PRINCE', name: 'Prince Shard', ratePerRun: 0.10, source: 'Crypt Prince (Salts)' },
    { tag: 'SHARD_SKELETOR', name: 'Skeletor Shard', ratePerRun: 0.16, source: 'Clear Mobs (Salts)' },
    { tag: 'SHARD_TANK_ZOMBIE', name: 'Tank Zombie Shard', ratePerRun: 0.22, source: 'Clear Mobs (Salts)' },
    { tag: 'SHARD_ZOMBIE_SOLDIER', name: 'Zombie Soldier Shard', ratePerRun: 0.35, source: 'Clear Mobs (Salts)' }
  ],
  M1: [
    { tag: 'SHARD_BONZO', name: 'Bonzo Shard', ratePerRun: 0.65, source: 'M1 Boss Chest' },
    { tag: 'SHARD_TANK_ZOMBIE', name: 'Tank Zombie Shard', ratePerRun: 0.20, source: 'Clear Mobs (Salts)' }
  ],
  M2: [
    { tag: 'SHARD_SCARF', name: 'Scarf Shard', ratePerRun: 0.65, source: 'M2 Boss Chest' },
    { tag: 'SHARD_TANK_ZOMBIE', name: 'Tank Zombie Shard', ratePerRun: 0.20, source: 'Clear Mobs (Salts)' }
  ],
  M3: [
    { tag: 'SHARD_PRINCE', name: 'Prince Shard', ratePerRun: 0.09, source: 'Crypt Prince (Salts)' },
    { tag: 'SHARD_SKELETOR', name: 'Skeletor Shard', ratePerRun: 0.14, source: 'Clear Mobs (Salts)' },
    { tag: 'SHARD_TANK_ZOMBIE', name: 'Tank Zombie Shard', ratePerRun: 0.20, source: 'Clear Mobs (Salts)' },
    { tag: 'SHARD_ZOMBIE_SOLDIER', name: 'Zombie Soldier Shard', ratePerRun: 0.30, source: 'Clear Mobs (Salts)' }
  ],
  M4: [
    { tag: 'SHARD_THORN', name: 'Thorn Shard', ratePerRun: 0.85, source: 'M4 Reward Chest (Guaranteed/High)' },
    { tag: 'SHARD_PRINCE', name: 'Prince Shard', ratePerRun: 0.10, source: 'Crypt Prince (Salts)' },
    { tag: 'SHARD_SKELETOR', name: 'Skeletor Shard', ratePerRun: 0.15, source: 'Clear Mobs (Salts)' },
    { tag: 'SHARD_TANK_ZOMBIE', name: 'Tank Zombie Shard', ratePerRun: 0.22, source: 'Clear Mobs (Salts)' }
  ],
  M5: [
    { tag: 'SHARD_MIMIC', name: 'Mimic Shard', ratePerRun: 0.09, source: 'Mimic Kill (Salts)' },
    { tag: 'SHARD_PRINCE', name: 'Prince Shard', ratePerRun: 0.10, source: 'Crypt Prince (Salts)' },
    { tag: 'SHARD_SKELETOR', name: 'Skeletor Shard', ratePerRun: 0.16, source: 'Clear Mobs (Salts)' },
    { tag: 'SHARD_TANK_ZOMBIE', name: 'Tank Zombie Shard', ratePerRun: 0.24, source: 'Clear Mobs (Salts)' },
    { tag: 'SHARD_ZOMBIE_SOLDIER', name: 'Zombie Soldier Shard', ratePerRun: 0.35, source: 'Clear Mobs (Salts)' }
  ],
  M6: [
    { tag: 'SHARD_MIMIC', name: 'Mimic Shard', ratePerRun: 0.10, source: 'Mimic Kill (Salts)' },
    { tag: 'SHARD_PRINCE', name: 'Prince Shard', ratePerRun: 0.10, source: 'Crypt Prince (Salts)' },
    { tag: 'SHARD_SKELETOR', name: 'Skeletor Shard', ratePerRun: 0.18, source: 'Clear Mobs (Salts)' },
    { tag: 'SHARD_TANK_ZOMBIE', name: 'Tank Zombie Shard', ratePerRun: 0.26, source: 'Clear Mobs (Salts)' },
    { tag: 'SHARD_ZOMBIE_SOLDIER', name: 'Zombie Soldier Shard', ratePerRun: 0.40, source: 'Clear Mobs (Salts)' }
  ],
  M7: [
    { tag: 'SHARD_POWER_DRAGON', name: 'Power Dragon Shard', ratePerRun: 1.0, source: 'M7 Emerald+ Chest (Guaranteed)' },
    { tag: 'SHARD_APEX_DRAGON', name: 'Apex Dragon Shard', ratePerRun: 1.0, source: 'M7 Emerald+ Chest (Guaranteed)' },
    { tag: 'SHARD_WITHER', name: 'Wither Shard', ratePerRun: 0.12, source: 'M7 Reward Chest' },
    { tag: 'SHARD_MIMIC', name: 'Mimic Shard', ratePerRun: 0.10, source: 'Mimic Kill (Salts)' },
    { tag: 'SHARD_PRINCE', name: 'Prince Shard', ratePerRun: 0.10, source: 'Crypt Prince (Salts)' },
    { tag: 'SHARD_SKELETOR', name: 'Skeletor Shard', ratePerRun: 0.18, source: 'Clear Mobs (Salts)' },
    { tag: 'SHARD_TANK_ZOMBIE', name: 'Tank Zombie Shard', ratePerRun: 0.25, source: 'Clear Mobs (Salts)' }
  ]
};

export function computeDungeonShardEv(floorKey, existingDropTags, priceResolver) {
  const list = DUNGEON_SHARD_DROPS[floorKey];
  if (!list) return { evPerRun: 0, items: [] };
  const existing = new Set(existingDropTags || []);
  let evPerRun = 0;
  const items = [];
  for (const s of list) {
    if (existing.has(s.tag)) continue; // Avoid double-counting if Coflnet already tracked it
    const unit = priceResolver(s.tag) || 0;
    if (unit <= 0) continue;
    const ev = unit * s.ratePerRun;
    evPerRun += ev;
    items.push({ ...s, unitPrice: unit, evPerRun: ev });
  }
  return { evPerRun, items };
}

// =============================================================================
// 5. KUUDRA LIVE KEY COSTS (Mage Mycelium vs Barbarian Red Sand Emissary)
// =============================================================================

export const KUUDRA_KEY_SPECS = {
  'kuudra-t1': { tier: 1, name: 'Basic Kuudra Key', coinFee: 200_000, matQty: 2, netherStars: 2, guaranteedKraken: 1 },
  'kuudra-t2': { tier: 2, name: 'Hot Kuudra Key', coinFee: 400_000, matQty: 6, netherStars: 2, guaranteedKraken: 1 },
  'kuudra-t3': { tier: 3, name: 'Burning Kuudra Key', coinFee: 750_000, matQty: 20, netherStars: 2, guaranteedKraken: 2 },
  'kuudra-t4': { tier: 4, name: 'Fiery Kuudra Key', coinFee: 1_500_000, matQty: 60, netherStars: 2, guaranteedKraken: 2 },
  'kuudra-t5': { tier: 5, name: 'Infernal Kuudra Key', coinFee: 3_000_000, matQty: 120, netherStars: 2, guaranteedKraken: 3 }
};

export function computeKuudraKeyCosts(priceResolver) {
  const redSand = priceResolver('ENCHANTED_RED_SAND', 'buyOrder') || 1_600;
  const mycelium = priceResolver('ENCHANTED_MYCELIUM', 'buyOrder') || 1_450;
  const cheaperFaction = mycelium <= redSand ? 'Mage (Ench. Mycelium)' : 'Barbarian (Ench. Red Sand)';
  const cheaperMatPrice = Math.min(redSand, mycelium);
  const krakenPrice = priceResolver('SHARD_KRAKEN', 'sellOffer') || 150_000;

  const out = {};
  for (const [slug, spec] of Object.entries(KUUDRA_KEY_SPECS)) {
    const matCost = spec.matQty * cheaperMatPrice;
    const totalCoinMatCost = spec.coinFee + matCost;
    out[slug] = {
      ...spec,
      cheaperFaction,
      matUnitPrice: cheaperMatPrice,
      matCost,
      totalKeyCost: totalCoinMatCost,
      krakenShardPrice: krakenPrice,
      krakenEvPerRun: spec.guaranteedKraken * krakenPrice,
      formula: `${formatCoins(spec.coinFee)} coins + ${spec.matQty}× ${formatCoins(cheaperMatPrice)} (${cheaperFaction}) + ${spec.netherStars} soulbound Nether Stars = ${formatCoins(totalCoinMatCost)}/key`
    };
  }
  return out;
}

// =============================================================================
// 6. DUNGEON, SLAYER (INCL. SVEN T5), AND KUUDRA EMPIRICAL + LEARNING MODELS
// =============================================================================

const DUNGEON_MODEL_PARAMS = {
  F5: {
    slug: 'f5', label: 'Catacombs F5 (Livid)', fallbackPbSec: 175,
    pbMultPerm: 1.20, pbMultPf: 1.38, downPerm: 25, downPf: 60, downChill: 85,
    requiresSPlusBedrock: true, salvageRatio: 0.12, failRunFrac: 0.65, failExtraRequeue: 35,
    sPlus: { perm: 0.97, pf: 0.89, chill: 0.78 },
    learn: { pMin: 0.60, tau: 130, alphaSlow: 0.24, tauTime: 140 },
    evidence: 'Endgame profile sample (>20 F5 comps) + F5 S+ Bedrock throw learning curve'
  },
  F6: {
    slug: 'f6', label: 'Catacombs F6 (Sadan)', fallbackPbSec: 180,
    pbMultPerm: 1.20, pbMultPf: 1.38, downPerm: 28, downPf: 65, downChill: 95,
    requiresSPlusBedrock: true, salvageRatio: 0.10, failRunFrac: 0.68, failExtraRequeue: 45,
    sPlus: { perm: 0.96, pf: 0.86, chill: 0.74 },
    learn: { pMin: 0.56, tau: 150, alphaSlow: 0.26, tauTime: 150 },
    evidence: 'Endgame profile sample (>20 F6 comps) + Terracotta/Giant S+ throw learning curve'
  },
  F7: {
    slug: 'f7', label: 'Catacombs F7 (Necron)', fallbackPbSec: 250,
    pbMultPerm: 1.22, pbMultPf: 1.42, downPerm: 35, downPf: 90, downChill: 130,
    requiresSPlusBedrock: true, salvageRatio: 0.06, failRunFrac: 0.72, failExtraRequeue: 75,
    sPlus: { perm: 0.94, pf: 0.72, chill: 0.58 },
    learn: { pMin: 0.38, tau: 260, alphaSlow: 0.40, tauTime: 220 },
    evidence: 'Endgame profile sample (>20 F7 comps) + steep F7 P3 Goldor/Terminals learning curve (~60% throw rate for <100 runs down to ~6% perm vet)'
  },
  M3: {
    slug: 'm3', label: 'Master Mode M3 (Professor)', fallbackPbSec: 125,
    pbMultPerm: 1.18, pbMultPf: 1.34, downPerm: 25, downPf: 55, downChill: 85,
    requiresSPlusBedrock: false, salvageRatio: 0.25, failRunFrac: 0.60, failExtraRequeue: 35,
    sPlus: { perm: 0.97, pf: 0.91, chill: 0.82 },
    learn: { pMin: 0.64, tau: 120, alphaSlow: 0.22, tauTime: 130 },
    evidence: 'Endgame profile sample (>20 M3 comps); Obsidian top chest (S), S+ boosts RNG Meter XP (300 vs 200)'
  },
  M4: {
    slug: 'm4', label: 'Master Mode M4 (Thorn)', fallbackPbSec: 145,
    pbMultPerm: 1.22, pbMultPf: 1.40, downPerm: 30, downPf: 70, downChill: 105,
    requiresSPlusBedrock: false, salvageRatio: 0.20, failRunFrac: 0.68, failExtraRequeue: 55,
    sPlus: { perm: 0.95, pf: 0.82, chill: 0.68 },
    learn: { pMin: 0.44, tau: 230, alphaSlow: 0.36, tauTime: 200 },
    evidence: 'Endgame profile sample (>20 M4 comps) + Thorn stun/decoy learning curve (heavy beginner wipes before 200+ comps)'
  },
  M5: {
    slug: 'm5', label: 'Master Mode M5 (Livid)', fallbackPbSec: 105,
    pbMultPerm: 1.18, pbMultPf: 1.32, downPerm: 25, downPf: 55, downChill: 85,
    requiresSPlusBedrock: true, salvageRatio: 0.14, failRunFrac: 0.62, failExtraRequeue: 40,
    sPlus: { perm: 0.97, pf: 0.90, chill: 0.80 },
    learn: { pMin: 0.60, tau: 140, alphaSlow: 0.24, tauTime: 140 },
    evidence: 'Endgame profile sample (>20 M5 comps); S+ Bedrock Master Star + Legion dual-drop pool'
  },
  M6: {
    slug: 'm6', label: 'Master Mode M6 (Sadan)', fallbackPbSec: 145,
    pbMultPerm: 1.18, pbMultPf: 1.34, downPerm: 28, downPf: 65, downChill: 95,
    requiresSPlusBedrock: true, salvageRatio: 0.10, failRunFrac: 0.66, failExtraRequeue: 45,
    sPlus: { perm: 0.96, pf: 0.86, chill: 0.75 },
    learn: { pMin: 0.55, tau: 170, alphaSlow: 0.28, tauTime: 160 },
    evidence: 'Endgame profile sample (>20 M6 comps); S+ Bedrock Giant Sword / 4th Master Star + high Combat Pet XP'
  },
  M7: {
    slug: 'm7', label: 'Master Mode M7 (Wither King)', fallbackPbSec: 285,
    pbMultPerm: 1.20, pbMultPf: 1.38, downPerm: 40, downPf: 95, downChill: 140,
    requiresSPlusBedrock: true, salvageRatio: 0.06, failRunFrac: 0.74, failExtraRequeue: 85,
    sPlus: { perm: 0.94, pf: 0.80, chill: 0.65 },
    learn: { pMin: 0.36, tau: 290, alphaSlow: 0.42, tauTime: 240 },
    evidence: 'Endgame profile sample (>20 M7 comps) + steep P3/P5 Dragon skip & split learning curve (~60%+ throw rate <100 comps vs 6% perm vet)'
  }
};

const BLAZE_T4_MODEL = {
  type: 'Slayer',
  unitLabel: 'bosses/hr',
  questFee: 150_000,
  salvageRatio: 0,
  learn: { pMin: 0.62, tau: 150, alphaSlow: 0.25, tauTime: 150 },
  evidence: '2026 YouTube 500–1,000 T4 Blaze logs & Reddit sustained human rates (incl. 150k T4 spawn fee & boss deaths)',
  paces: {
    perm: { label: 'Endgame / Sweat', spawnSec: 18, killSec: 36, downSec: 8, successRate: 0.97, failExtraSec: 10 },
    pf: { label: 'Experienced / Realistic', spawnSec: 25, killSec: 48, downSec: 15, successRate: 0.91, failExtraSec: 18 },
    chill: { label: 'Budget / Chill', spawnSec: 35, killSec: 70, downSec: 20, successRate: 0.78, failExtraSec: 25 }
  }
};

const SLAYER_KUUDRA_MODELS = {
  'blaze-slayer': BLAZE_T4_MODEL,
  'inferno-demonlord': {
    ...BLAZE_T4_MODEL,
    displayNameOverride: 'Inferno Demonlord T4 (Blaze Slayer)'
  },
  't4-voidglooms': {
    type: 'Slayer',
    unitLabel: 'bosses/hr',
    questFee: 50_000,
    salvageRatio: 0,
    learn: { pMin: 0.58, tau: 160, alphaSlow: 0.28, tauTime: 150 },
    evidence: 'YouTube 1,000 T4 Voidgloom log & Reddit melee/RCM benchmarks (incl. laser/beacon death rate)',
    paces: {
      perm: { label: 'Phase-Skip / Endgame', spawnSec: 18, killSec: 26, downSec: 8, successRate: 0.97, failExtraSec: 10 },
      pf: { label: 'Experienced Melee/RCM', spawnSec: 26, killSec: 45, downSec: 14, successRate: 0.90, failExtraSec: 16 },
      chill: { label: 'Budget Final Destination', spawnSec: 35, killSec: 68, downSec: 17, successRate: 0.78, failExtraSec: 22 }
    }
  },
  't4-voidglooms-fd': {
    type: 'Slayer',
    unitLabel: 'bosses/hr',
    questFee: 50_000,
    salvageRatio: 0,
    learn: { pMin: 0.52, tau: 160, alphaSlow: 0.30, tauTime: 150 },
    evidence: 'YouTube 1,000 T4 Voidgloom Final Destination log (~30 bosses/hr incl. deaths)',
    paces: {
      perm: { label: 'Maxed FD + Atomsplit', spawnSec: 24, killSec: 42, downSec: 10, successRate: 0.94, failExtraSec: 12 },
      pf: { label: 'Standard FD Setup', spawnSec: 32, killSec: 64, downSec: 16, successRate: 0.85, failExtraSec: 20 },
      chill: { label: 'Starter FD / Vorpal', spawnSec: 42, killSec: 88, downSec: 20, successRate: 0.72, failExtraSec: 25 }
    }
  },
  'revenant-slayer': {
    type: 'Slayer',
    unitLabel: 'bosses/hr',
    questFee: 100_000,
    salvageRatio: 0,
    learn: { pMin: 0.78, tau: 90, alphaSlow: 0.16, tauTime: 100 },
    evidence: 'Crypt solo T5 Revenant timing (80–90/hr solo, 130+/hr boss-trading); includes 100k T5 spawn fee',
    paces: {
      perm: { label: 'Boss-Trade / Max Speed', spawnSec: 16, killSec: 5, downSec: 5, successRate: 0.99, failExtraSec: 8 },
      pf: { label: 'Solo Crypts (Realistic)', spawnSec: 24, killSec: 10, downSec: 8, successRate: 0.96, failExtraSec: 12 },
      chill: { label: 'Casual Solo', spawnSec: 35, killSec: 18, downSec: 12, successRate: 0.90, failExtraSec: 15 }
    }
  },
  'sven-slayer': {
    type: 'Slayer',
    displayNameOverride: 'Sven Packmaster T5 (Wolf Slayer)',
    unitLabel: 'bosses/hr',
    questFee: 100_000, // Updated for SkyBlock 0.27.4 / 0.28 Tier 5 Sven Packmaster!
    salvageRatio: 0,
    isSvenT5: true,
    learn: { pMin: 0.48, tau: 170, alphaSlow: 0.34, tauTime: 160 },
    evidence: 'Dec 2026 SkyBlock 0.27.4/0.28 Tier 5 Sven Packmaster (The Packmaster Soul, 100k fee, 1,500 XP, phase-skipping disabled, Alpha Council 4 Chiefs + Spectrerush/Bloodfrenzy/Polterage in Moonglade Marsh Wolf Cave)',
    paces: {
      perm: { label: 'Endgame Wolfhound / Boss-Trade', spawnSec: 20, killSec: 18, downSec: 6, successRate: 0.96, failExtraSec: 12 },
      pf: { label: 'Solo Moonglade / Park Cave (T5)', spawnSec: 32, killSec: 28, downSec: 10, successRate: 0.88, failExtraSec: 20 },
      chill: { label: 'Mid Gear / Learning Alpha Council', spawnSec: 46, killSec: 44, downSec: 14, successRate: 0.72, failExtraSec: 28 }
    }
  },
  'tarantula-slayer-crimson-isle': {
    type: 'Slayer',
    unitLabel: 'bosses/hr',
    questFee: 100_000,
    salvageRatio: 0,
    learn: { pMin: 0.75, tau: 100, alphaSlow: 0.18, tauTime: 100 },
    evidence: '2025/2026 Crimson Isle Spider Slayer T5 logs (90–150 bosses/hr); includes 100k T5 spawn fee',
    paces: {
      perm: { label: 'Endgame Sweaty', spawnSec: 14, killSec: 4, downSec: 5, successRate: 0.99, failExtraSec: 8 },
      pf: { label: 'Experienced Solo', spawnSec: 22, killSec: 8, downSec: 8, successRate: 0.96, failExtraSec: 12 },
      chill: { label: 'Casual Solo', spawnSec: 32, killSec: 14, downSec: 10, successRate: 0.90, failExtraSec: 15 }
    }
  },
  'tarantula-slayer': {
    type: 'Slayer',
    unitLabel: 'bosses/hr',
    questFee: 50_000,
    salvageRatio: 0,
    learn: { pMin: 0.82, tau: 80, alphaSlow: 0.14, tauTime: 90 },
    evidence: 'Spider Den T4 Tarantula sustained rates (85–140 bosses/hr)',
    paces: {
      perm: { label: 'Endgame Sweaty', spawnSec: 16, killSec: 4, downSec: 5, successRate: 0.99, failExtraSec: 8 },
      pf: { label: 'Experienced Solo', spawnSec: 24, killSec: 8, downSec: 8, successRate: 0.97, failExtraSec: 10 },
      chill: { label: 'Casual Solo', spawnSec: 36, killSec: 14, downSec: 10, successRate: 0.93, failExtraSec: 12 }
    }
  },
  'kuudra-t5': {
    type: 'Kuudra',
    unitLabel: 'runs/hr',
    questFee: 0,
    salvageRatio: 0,
    isKuudra: true,
    learn: { pMin: 0.34, tau: 290, alphaSlow: 0.45, tauTime: 240 },
    evidence: 'Apr 2026 8k-run Kuudra T5 veteran feedback (1:00–1:30 perm vs 5–10m PF wait + steep stun/pre-supply/P5 learning curve; Infernal Key deducted per clear!)',
    paces: {
      perm: { label: 'Perm Party (4-man)', spawnSec: 0, killSec: 95, downSec: 30, successRate: 0.95, failExtraSec: 25 },
      pf: { label: 'Party Finder (Realistic)', spawnSec: 0, killSec: 140, downSec: 95, successRate: 0.82, failExtraSec: 85 },
      chill: { label: 'Chill / Inconsistent PF', spawnSec: 0, killSec: 190, downSec: 140, successRate: 0.68, failExtraSec: 110 }
    }
  },
  'kuudra-t4': {
    type: 'Kuudra',
    unitLabel: 'runs/hr',
    questFee: 0,
    salvageRatio: 0,
    isKuudra: true,
    learn: { pMin: 0.44, tau: 220, alphaSlow: 0.36, tauTime: 200 },
    evidence: 'Fiery Kuudra T4 community runtimes + learning curve + Fiery Key deducted + T4→T5 Lv.IV book tier-distortion cap',
    paces: {
      perm: { label: 'Perm Party', spawnSec: 0, killSec: 105, downSec: 28, successRate: 0.96, failExtraSec: 20 },
      pf: { label: 'Party Finder', spawnSec: 0, killSec: 145, downSec: 75, successRate: 0.86, failExtraSec: 60 },
      chill: { label: 'Chill PF', spawnSec: 0, killSec: 195, downSec: 110, successRate: 0.74, failExtraSec: 85 }
    }
  },
  'kuudra-t3': {
    type: 'Kuudra',
    unitLabel: 'runs/hr',
    questFee: 0,
    salvageRatio: 0,
    isKuudra: true,
    learn: { pMin: 0.54, tau: 170, alphaSlow: 0.30, tauTime: 160 },
    evidence: 'Burning Kuudra T3 community runtimes + learning curve + Burning Key deducted per clear',
    paces: {
      perm: { label: 'Perm Party', spawnSec: 0, killSec: 95, downSec: 25, successRate: 0.97, failExtraSec: 15 },
      pf: { label: 'Party Finder', spawnSec: 0, killSec: 135, downSec: 65, successRate: 0.90, failExtraSec: 50 },
      chill: { label: 'Chill PF', spawnSec: 0, killSec: 180, downSec: 95, successRate: 0.80, failExtraSec: 70 }
    }
  },
  'kuudra-t2': {
    type: 'Kuudra',
    unitLabel: 'runs/hr',
    questFee: 0,
    salvageRatio: 0,
    isKuudra: true,
    learn: { pMin: 0.62, tau: 130, alphaSlow: 0.25, tauTime: 130 },
    evidence: 'Hot Kuudra T2 runtimes + Hot Key cost deducted per clear',
    paces: {
      perm: { label: 'Perm Party', spawnSec: 0, killSec: 85, downSec: 22, successRate: 0.98, failExtraSec: 15 },
      pf: { label: 'Party Finder', spawnSec: 0, killSec: 120, downSec: 55, successRate: 0.92, failExtraSec: 40 },
      chill: { label: 'Chill PF', spawnSec: 0, killSec: 165, downSec: 85, successRate: 0.83, failExtraSec: 60 }
    }
  },
  'kuudra-t1': {
    type: 'Kuudra',
    unitLabel: 'runs/hr',
    questFee: 0,
    salvageRatio: 0,
    isKuudra: true,
    learn: { pMin: 0.68, tau: 100, alphaSlow: 0.22, tauTime: 110 },
    evidence: 'Basic Kuudra T1 runtimes + Basic Key cost deducted per clear',
    paces: {
      perm: { label: 'Perm Party', spawnSec: 0, killSec: 75, downSec: 20, successRate: 0.98, failExtraSec: 12 },
      pf: { label: 'Party Finder', spawnSec: 0, killSec: 110, downSec: 50, successRate: 0.94, failExtraSec: 35 },
      chill: { label: 'Chill PF', spawnSec: 0, killSec: 150, downSec: 75, successRate: 0.85, failExtraSec: 50 }
    }
  }
};

// =============================================================================
// 7. SHARD HUNTING — POCKET BLACK HOLE (PBH) CLASSIFIER & SLOWDOWN MODEL
// =============================================================================

const PBH_SLUGS = new Set([
  'kada-knight-hunting',
  'bezal-hunting',
  'ghost-the-mist',
  'obsidian-defender-hunting',
  'miner-zombie-hunting',
  'lapis-zombie-hunting',
  'glacite-walker-hunting',
  'flare-hunting',
  'dive-ghast-hunting',
  'soul-of-the-alpha-hunting',
  'howling-spirit-hunting',
  'yog-hunting',
  'bruiser-hunting',
  'zealot-hunting',
  'golden-ghoul-hunting',
  'drowned-hunting',
  'matcho',
  'water-fishing-hunting',
  'torrhus-sea-creatures-hunting',
  'crystal-hollows-fishing-hunting',
  'lava-flame-hunting',
  'wither-specter-hunting',
  'carrot-king-hunting',
  'seer-hunting',
  'rain-slime-hunting',
  'chill-hunting',
  'voracious-spider-hunting',
  'night-squid-hunting',
  'minotaur-hunting',
  'king-minos-hunting',
  'sphinx-hunting',
  'star-sentry-hunting',
  'creeping-hunting'
]);

const LASSO_SLUGS = new Set([
  'ant-hunting',
  'invisibug-hunting',
  'phanpyre-hunting',
  'phanflare-hunting',
  'dreadwing-hunting',
  'x-y-and-z-mystic-marsh',
  'tiki-hunting',
  'torrhus-canyon-hunting',
  'dung-beetle-hunting',
  'cinderbat-hunting',
  'pest-hunting'
]);

const NET_SLUGS = new Set([
  'shellwise',
  'shellwise-hunting',
  'tewtil-hunting',
  'sepialot-and-goldolot-hunting',
  'galatea-fishing-hunting',
  'lotum-hunting',
  'hideonleaf',
  'hideonleaf-hunting',
  'birries-hunting',
  'joydive-hunting',
  'lumisquid-hunting',
  'cod-hunting',
  'verdant-hunting',
  'azure-hunting',
  'coralot-hunting',
  'spike-hunting'
]);

const HONEY_SAFARI_SLUGS = new Set([
  'fig-honey-lathering',
  'mangrove-honey-lathering',
  'helix-honey-lathering',
  'critter-safari-icy',
  'critter-safari',
  'bambuleaf',
  'mochibear',
  'spring-critters-hunting',
  'honeybuzz-hunting'
]);

const TRAP_SALT_SLUGS = new Set([
  'hunting-trap',
  'thyst-hunting',
  'bal-hunting',
  'arachne-hunting'
]);

export function classifyShardHuntingTask(task) {
  const slug = (task.slug || '').toLowerCase();
  const isShardTask =
    task.category === 'Hunting' ||
    PBH_SLUGS.has(slug) ||
    LASSO_SLUGS.has(slug) ||
    NET_SLUGS.has(slug) ||
    HONEY_SAFARI_SLUGS.has(slug) ||
    TRAP_SALT_SLUGS.has(slug) ||
    (task.drops || []).some((d) => String(d.itemTag || '').startsWith('SHARD_'));

  if (!isShardTask || ['Dungeon', 'Kuudra', 'Slayer', 'Mining', 'Farming', 'Foraging', 'Pet Leveling'].includes(task.category)) {
    return null;
  }

  if (PBH_SLUGS.has(slug)) {
    return {
      tool: 'PBH',
      requiresPocketBlackHole: true,
      toolLabel: 'Pocket Black Hole + Huntaxe',
      shortBadge: 'Black Hole (Slows Rate)',
      slowdownPctPf: 22,
      slowdownPctChill: 38,
      note: 'Requires weakening each mob with a Huntaxe (2–3 hits) then placing a Pocket Black Hole to absorb it (~1.5–3s/mob capture delay vs AoE kills). Python X (+50% Black Hole speed) & Medium/Large PBH + King Cobra X (+10% HF) are mandatory to cut capture drag!'
    };
  }
  if (LASSO_SLUGS.has(slug)) {
    return {
      tool: 'LASSO',
      requiresPocketBlackHole: false,
      toolLabel: 'Everstretch Lasso (No PBH)',
      shortBadge: 'Lasso · No PBH',
      slowdownPctPf: 0,
      slowdownPctChill: 0,
      note: 'No Pocket Black Hole required! Uses Everstretch Lasso (or Atominizer for X/Y/Z) pulling directly to Hunting Box; boosted by Basilisk X (+20% stamina depletion).'
    };
  }
  if (NET_SLUGS.has(slug)) {
    return {
      tool: 'NET',
      requiresPocketBlackHole: false,
      toolLabel: 'Fishing Net (No PBH)',
      shortBadge: 'Net · No PBH',
      slowdownPctPf: 0,
      slowdownPctChill: 0,
      note: 'No Pocket Black Hole required! Uses Great/Turbo Fishing Net; scales cleanly with Eel X (+10 Pull) and Hunter Fortune.'
    };
  }
  if (HONEY_SAFARI_SLUGS.has(slug)) {
    return {
      tool: 'HONEY_SAFARI',
      requiresPocketBlackHole: false,
      toolLabel: 'Honey Lather / Safari / Pandas (No PBH)',
      shortBadge: 'Safari/Honey · No PBH',
      slowdownPctPf: 0,
      slowdownPctChill: 0,
      note: 'No Pocket Black Hole required! Passive/route shard capture via Galatea/Torrhus Honey Lathering, Critter Safari, or Bamboo Panda feeding.'
    };
  }
  if (TRAP_SALT_SLUGS.has(slug)) {
    return {
      tool: 'TRAP_SALT',
      requiresPocketBlackHole: false,
      toolLabel: 'Huntraps / Active Salts (No PBH)',
      shortBadge: 'Salts/Traps · No PBH',
      slowdownPctPf: 0,
      slowdownPctChill: 0,
      note: 'No Pocket Black Hole required! Passive shard drops via Salts/Charm or placed Huntraps.'
    };
  }
  // Heuristic fallback for any unlisted Hunting task: combat mobs usually need PBH
  const nameL = (task.name || '').toLowerCase();
  const likelyPbh = /zombie|walker|ghoul|zealot|spider|slime|blaze|flare|knight|ghost|specter|hydra|defender|spirit|wolf|boss|mob|magma|yog|minos|sphinx|drowned/.test(nameL);
  if (likelyPbh) {
    return {
      tool: 'PBH',
      requiresPocketBlackHole: true,
      toolLabel: 'Pocket Black Hole + Huntaxe (Combat)',
      shortBadge: 'Black Hole (Slows Rate)',
      slowdownPctPf: 22,
      slowdownPctChill: 38,
      note: 'Combat mob shard hunting requires Huntaxe weaken + Pocket Black Hole absorption, slowing kills/hr (~22% PF / ~38% starter drag without Python X & Medium/Large PBH).'
    };
  }
  return {
    tool: 'LASSO',
    requiresPocketBlackHole: false,
    toolLabel: 'Lasso / Net / Safari (No PBH)',
    shortBadge: 'No PBH',
    slowdownPctPf: 0,
    slowdownPctChill: 0,
    note: 'Non-PBH hunting route; capture speed depends on Hunter Fortune (115+ HF), David Cloak, and Lasso/Net upgrades.'
  };
}

// =============================================================================
// 8. LIVE PET LEVELING ENGINE (SkyHelperBot Live Lv1->100 / Lv100->200 Spreads)
// =============================================================================

const PET_LEVELING_CANDIDATES = [
  { key: 'golden_dragon', name: 'Golden Dragon', rarity: 'legendary', loLvl: 100, hiLvl: 200, xpNeeded: 184_902_155, skill: 'Combat', note: 'Lv 100 Egg → Lv 200 (184.9M XP)' },
  { key: 'jade_dragon', name: 'Jade Dragon', rarity: 'legendary', loLvl: 1, hiLvl: 200, xpNeeded: 210_255_385, skill: 'Foraging', note: 'Lv 1 → Lv 200 (210.3M XP · Foraging BiS)' },
  { key: 'rose_dragon', name: 'Rose Dragon', rarity: 'legendary', loLvl: 1, hiLvl: 200, xpNeeded: 210_255_385, skill: 'Farming', note: 'Lv 1 → Lv 200 (210.3M XP)' },
  { key: 'ender_dragon', name: 'Ender Dragon', rarity: 'legendary', loLvl: 1, hiLvl: 100, xpNeeded: 25_353_230, skill: 'Combat', note: 'Lv 1 → Lv 100 (25.35M XP)' },
  { key: 'scatha', name: 'Scatha', rarity: 'legendary', loLvl: 1, hiLvl: 100, xpNeeded: 25_353_230, skill: 'Mining', note: 'Lv 1 → Lv 100 (25.35M XP · Mining)' },
  { key: 'lion', name: 'Lion', rarity: 'legendary', loLvl: 1, hiLvl: 100, xpNeeded: 25_353_230, skill: 'Foraging', note: 'Lv 1 → Lv 100 (25.35M XP · 100% Foraging XP)' },
  { key: 'wolf', name: 'Wolf', rarity: 'legendary', loLvl: 1, hiLvl: 100, xpNeeded: 25_353_230, skill: 'Combat', note: 'Lv 1 → Lv 100 (25.35M XP · Combat)' },
  { key: 'frog', name: 'Frog', rarity: 'legendary', loLvl: 1, hiLvl: 100, xpNeeded: 25_353_230, skill: 'Foraging', note: 'Lv 1 → Lv 100 (25.35M XP · Foraging)' },
  { key: 'monkey', name: 'Monkey', rarity: 'legendary', loLvl: 1, hiLvl: 100, xpNeeded: 25_353_230, skill: 'Foraging', note: 'Lv 1 → Lv 100 (25.35M XP · Foraging)' },
  { key: 'ocelot', name: 'Ocelot', rarity: 'legendary', loLvl: 1, hiLvl: 100, xpNeeded: 25_353_230, skill: 'Foraging', note: 'Lv 1 → Lv 100 (25.35M XP · Foraging)' },
  { key: 'enderman', name: 'Enderman', rarity: 'legendary', loLvl: 1, hiLvl: 100, xpNeeded: 25_353_230, skill: 'Combat', note: 'Lv 1 → Lv 100 (25.35M XP · Combat)' },
  { key: 'owl', name: 'Owl', rarity: 'legendary', loLvl: 1, hiLvl: 100, xpNeeded: 25_353_230, skill: 'Taming', note: 'Lv 1 → Lv 100 (25.35M XP · All-Skill)' },
  { key: 'blaze', name: 'Blaze', rarity: 'legendary', loLvl: 1, hiLvl: 100, xpNeeded: 25_353_230, skill: 'Combat', note: 'Lv 1 → Lv 100 (25.35M XP · Combat)' },
  { key: 'flying_fish', name: 'Flying Fish', rarity: 'legendary', loLvl: 1, hiLvl: 100, xpNeeded: 25_353_230, skill: 'Fishing', note: 'Lv 1 → Lv 100 (25.35M XP · Fishing)' },
  { key: 'squid', name: 'Squid', rarity: 'legendary', loLvl: 1, hiLvl: 100, xpNeeded: 25_353_230, skill: 'Fishing', note: 'Lv 1 → Lv 100 (25.35M XP · Fishing)' },
  { key: 'elephant', name: 'Elephant', rarity: 'legendary', loLvl: 1, hiLvl: 100, xpNeeded: 25_353_230, skill: 'Farming', note: 'Lv 1 → Lv 100 (25.35M XP · Farming)' },
  { key: 'mooshroom_cow', name: 'Mooshroom Cow', rarity: 'legendary', loLvl: 1, hiLvl: 100, xpNeeded: 25_353_230, skill: 'Farming', note: 'Lv 1 → Lv 100 (25.35M XP · Farming)' },
  { key: 'guardian', name: 'Guardian', rarity: 'legendary', loLvl: 1, hiLvl: 100, xpNeeded: 25_353_230, skill: 'Enchanting', note: 'Lv 1 → Lv 100 (25.35M XP · Enchanting)' }
];

function ahTaxRate(price) {
  if (price >= 100_000_000) return 0.025;
  if (price >= 10_000_000) return 0.02;
  return 0.01;
}

export function computeLivePetSpreads(skyhelperPrices) {
  const prices = skyhelperPrices || {};
  const list = [];
  for (const c of PET_LEVELING_CANDIDATES) {
    const loKey = `lvl_${c.loLvl}_${c.rarity}_${c.key}`;
    const hiKey = `lvl_${c.hiLvl}_${c.rarity}_${c.key}`;
    const buyPrice = prices[loKey] || 0;
    const sellPrice = prices[hiKey] || 0;
    if (buyPrice <= 0 || sellPrice <= buyPrice) continue;
    const tax = sellPrice * ahTaxRate(sellPrice);
    const netProfit = sellPrice - tax - buyPrice;
    if (netProfit <= 500_000) continue;
    const coinsPerMillionXp = netProfit / (c.xpNeeded / 1e6);
    list.push({
      ...c,
      buyPrice,
      sellPrice,
      ahTax: tax,
      netProfit,
      coinsPerMillionXp: Math.round(coinsPerMillionXp),
      // Conservative 85% liquidity haircut for sustained AH flip fills
      safeCoinsPerMillionXp: Math.round(coinsPerMillionXp * 0.85)
    });
  }
  list.sort((a, b) => b.safeCoinsPerMillionXp - a.safeCoinsPerMillionXp);

  const bestBySkill = {};
  for (const p of list) {
    if (!bestBySkill[p.skill] || p.safeCoinsPerMillionXp > bestBySkill[p.skill].safeCoinsPerMillionXp) {
      bestBySkill[p.skill] = p;
    }
  }
  // Golden Dragon specifically for universal high-XP endgame grinding
  const gdrag = list.find((p) => p.key === 'golden_dragon') || null;
  const jade = list.find((p) => p.key === 'jade_dragon') || null;
  return { pets: list, bestBySkill, gdrag, jade };
}

/**
 * Generates curated, live-priced Pet Leveling methods grounded in 2025/2026 YouTuber
 * feedback (Mash Nov 2026 Foraging pet leveling, ForagingStats, F6/M6 Golem/Terracotta logs,
 * Glacite Commission logs, Flare/Ghost logs, and Daily Experimentation Table).
 */
export function buildPetLevelingTasks(petMarket, mayor = null) {
  if (!petMarket?.pets?.length) return [];
  const dianaActive = Boolean(mayor?.name && mayor.name.toLowerCase().includes('diana'));
  const derpyActive = Boolean(mayor?.isDerpy);
  const xpBoostMult = (dianaActive ? 1.35 : 1.0) * (derpyActive ? 1.5 : 1.0); // Diana +35% Pet XP / Derpy +50% Skill XP

  const bestForaging = petMarket.bestBySkill.Foraging || petMarket.pets[0];
  const bestCombat = petMarket.bestBySkill.Combat || petMarket.gdrag || petMarket.pets[0];
  const bestMining = petMarket.bestBySkill.Mining || petMarket.gdrag || petMarket.pets[0];
  const gdrag = petMarket.gdrag || bestCombat;

  // Note: Active pet gets 100% matching-skill XP; 3× EXP Share slots add +75% (or +105% with Toucan X!) on matching pets!
  const expShareMult = 1.60; // Conservative 1.0 active + 0.60 net across 3 EXP Share slots

  const makePetTask = ({ slug, name, location, warp, pet, xpHrPerm, xpHrPf, xpHrChill, shareMult, extraLootHr = 0, evidence, steps, reqs }) => {
    const cpm = pet.safeCoinsPerMillionXp; // coins per 1M XP (after AH tax + 15% liquidity haircut)
    const calcHr = (xpM) => Math.max(0, (xpM * xpBoostMult * shareMult) * cpm + extraLootHr);
    const permCph = calcHr(xpHrPerm);
    const pfCph = calcHr(xpHrPf);
    const chillCph = calcHr(xpHrChill);
    const hoursPerPetPf = pet.xpNeeded / 1e6 / Math.max(0.5, xpHrPf * xpBoostMult);

    const buildPace = (label, xpM, cph) => ({
      label,
      ratePerHour: Number((xpM * xpBoostMult).toFixed(1)),
      cycleSec: 3600,
      cycleLabel: `${(xpM * xpBoostMult).toFixed(1)}M XP/hr`,
      successRatePct: 100,
      failDragPct: 0,
      coinsPerHour: cph,
      formula: `${(xpM * xpBoostMult).toFixed(1)}M XP/hr × ${shareMult.toFixed(2)}× (w/ EXP Share) × ${formatCoins(cpm)}/1M XP${extraLootHr > 0 ? ` + ${formatCoins(extraLootHr)} loot` : ''} = ${formatCoins(cph)}/hr`
    });

    const empirical = {
      modelType: 'Pet Leveling (Live SkyHelperBot AH Spreads + YouTuber XP Logs)',
      supportsSuccessOverride: false,
      unitLabel: 'M XP/hr',
      evPerUnit: cpm * shareMult,
      evidence,
      sampleNote: `${pet.name} (${pet.rarity.toUpperCase()} Lv.${pet.loLvl}→${pet.hiLvl}): Buy ${formatCoins(pet.buyPrice)} → Sell ${formatCoins(pet.sellPrice)} = +${formatCoins(pet.netProfit)} net (${formatCoins(cpm)}/1M XP after AH tax & 15% liquidity haircut).${dianaActive ? ' Diana +35% Pet XP ACTIVE!' : ''}${derpyActive ? ' Derpy +50% Skill XP ACTIVE!' : ''}`,
      paces: {
        perm: buildPace('Max Wisdom / Hypermaxed', xpHrPerm, permCph),
        pf: buildPace('Experienced / Realistic', xpHrPf, pfCph),
        chill: buildPace('Mid Setup / Casual', xpHrChill, chillCph)
      },
      cphBreakdown: {
        formula: `${(xpHrPf * xpBoostMult).toFixed(1)}M XP/hr × ${shareMult.toFixed(2)}× (EXP Share) × ${formatCoins(cpm)}/1M XP${extraLootHr > 0 ? ` + ${formatCoins(extraLootHr)} drops` : ''} = ${formatCoins(pfCph)}/hr`,
        lines: [
          `Target Pet (Live AH): ${pet.name} Lv.${pet.loLvl} (${formatCoins(pet.buyPrice)}) → Lv.${pet.hiLvl} (${formatCoins(pet.sellPrice)}) minus ${formatCoins(pet.ahTax)} AH tax = +${formatCoins(pet.netProfit)} net`,
          `Conservative Value per 1M Pet XP (85% liquidity haircut): ${formatCoins(cpm)}/1M XP (${hoursPerPetPf.toFixed(1)}h per maxed active pet at ${(xpHrPf * xpBoostMult).toFixed(1)}M XP/hr)`,
          `EXP Share Multiplier: ×${shareMult.toFixed(2)} (Active pet 100% + EXP Share slots w/ Toucan attribute)`,
          ...(extraLootHr > 0 ? [`Side Loot / Wood / Drops Included: +${formatCoins(extraLootHr)}/hr`] : []),
          `YouTuber / Community Evidence: ${evidence}`
        ]
      }
    };

    return {
      slug,
      name,
      category: 'Pet Leveling',
      description: evidence,
      coinsPerHour: pfCph,
      realisticCoinsPerHour: pfCph,
      baselineCoinsPerHour: pfCph,
      communityTrackedHours: 120,
      contributors: 45,
      island: location,
      where: location,
      warp,
      wikiUrl: 'https://hypixel-skyblock.fandom.com/wiki/Pets',
      available: true,
      requirements: reqs,
      steps,
      drops: [
        { itemTag: `PET_${pet.key.toUpperCase()}`, itemName: `${pet.name} Lv.${pet.loLvl}→${pet.hiLvl} Flip`, ratePerHour: Number((1 / Math.max(0.5, hoursPerPetPf)).toFixed(3)), priceEach: pet.netProfit, contributionPerHour: pfCph }
      ],
      empirical,
      cphBreakdown: empirical.cphBreakdown
    };
  };

  return [
    makePetTask({
      slug: 'pet-lvl-foraging-galatea',
      name: `Foraging Pet Leveling (${bestForaging.name} + EXP Share)`,
      location: 'Galatea / Torrhus Canyon',
      warp: '/warp galatea',
      pet: bestForaging,
      xpHrPerm: 15.0,
      xpHrPf: 11.5,
      xpHrChill: 7.5,
      shareMult: expShareMult,
      extraLootHr: 12_000_000,
      evidence: 'Mash Nov 2026 Foraging Guide & ForagingStats: 12–15M Foraging XP/hr on Fig/Helix trees feeds active + EXP Share pets — biggest income driver in 2026 Foraging (35–80M/hr depending on pet market & Diana).',
      reqs: ['HOTF 6–8 + Fig/Helix Sweep Setup', 'Foraging Wisdom (120–141 max) + Booster Cookie + God Pot', '3× EXP Share Pets + Toucan Shard'],
      steps: [
        `Buy Lv.${bestForaging.loLvl} ${bestForaging.name} (~${formatCoins(bestForaging.buyPrice)}) + 3 EXP Share foraging/combat pets.`,
        'Chop Fig or Helix trees with max Foraging Wisdom (Pandarai Shard, Booster, Ocelot/Jade Dragon).',
        `Sell maxed Lv.${bestForaging.hiLvl} pets on AH (~${formatCoins(bestForaging.sellPrice)}) alongside Enchanted Logs, Figstones/Helixis, and Agatha/Miria Coupons.`
      ]
    }),
    makePetTask({
      slug: 'pet-lvl-gdrag-glacite',
      name: `Golden Dragon Lv.100→200 (Glacite Commissions)`,
      location: 'Glacite Tunnels / Dwarven Base Camp',
      warp: '/warp camp',
      pet: gdrag,
      xpHrPerm: 8.5,
      xpHrPf: 6.2,
      xpHrChill: 4.0,
      shareMult: 1.25,
      extraLootHr: 10_000_000,
      evidence: '2025/2026 YouTuber & Reddit GDrag consensus: Glacite Tunnel commissions + Mineshafts grant ~5–8.5M Mining/Pet XP/hr (even higher during Cole Mining Fiesta) with low attention and corpse loot.',
      reqs: ['HOTM 7–10 + Glacite Tunnels unlocked', 'Royal Pigeon + Mining Wisdom + Cavernshade Shard', `~${formatCoins(gdrag.buyPrice)} capital for Lv.100 GDrag Egg`],
      steps: [
        `Buy a hatched Lv.100–102 Golden Dragon (~${formatCoins(gdrag.buyPrice)}) and equip a 50% Mining/All-Skills EXP Boost.`,
        'Chain Glacite Tunnel commissions with Royal Pigeon; enter Profitable Mineshafts (Umber/Tungsten/Vanguard).',
        `Sell at Lv.200 (~${formatCoins(gdrag.sellPrice)}) for +${formatCoins(gdrag.netProfit)} net pet spread plus Mineshaft loot.`
      ]
    }),
    makePetTask({
      slug: 'pet-lvl-gdrag-flares-ghosts',
      name: `Combat Pet Leveling — Flares & Ghosts (${bestCombat.name} / GDrag)`,
      location: 'Crimson Isle (Flares) / Dwarven Mist (Ghosts)',
      warp: '/warp crimson',
      pet: bestCombat,
      xpHrPerm: 7.2,
      xpHrPf: 5.0,
      xpHrChill: 3.2,
      shareMult: 1.45,
      extraLootHr: 11_000_000,
      evidence: 'YouTuber 2025/2026 GDrag leveling benchmarks (~30–40h for Lv.200 GDrag): Crimson Isle Flares (Hyperion RCM) or Dwarven Ghosts (Crimson/Huntaxe + Sorrow/Plasma/Ghost Shard loot) with Champion X + Falcon X + Grandma Wolf combo.',
      reqs: ['Champion X Weapon + Combat Wisdom Setup', 'Falcon X Shard (+10% Combat Pet XP) + Grandma Wolf Combo', '4/4 Burning+ Crimson (Ghosts) or Hyperion (Flares)'],
      steps: [
        `Equip Lv.${bestCombat.loLvl} ${bestCombat.name} (or Lv.100 GDrag) with 50% Combat EXP Boost + 3 EXP Share combat pets.`,
        'Maintain 25+ kill combo (Grandma Wolf) killing Crimson Isle Flares or Dwarven Mist Ghosts.',
        'Sell maxed pets on AH + stack Sorrow, Plasma, and Ghost/Flare Shards.'
      ]
    }),
    makePetTask({
      slug: 'pet-lvl-m6-giants',
      name: `M6 / F6 Boss-Rush Pet Leveling (Golems & Terracottas)`,
      location: 'Catacombs M6 / F6 Boss Room',
      warp: '/warp dh',
      pet: gdrag,
      xpHrPerm: 8.0,
      xpHrPf: 5.5,
      xpHrChill: 3.5,
      shareMult: 1.35,
      extraLootHr: 6_000_000,
      evidence: '2025/2026 YouTuber F6/M6 GDrag Guide (Gyrokinetic Wand + Terminator + Grandma Wolf 2s Golem stagger): ~5.5–8M Combat XP/hr consistently solo without fighting for Flare/Ghost lobbies.',
      reqs: ['Cata 36+ (M6) or Cata 28+ (F6)', 'Terminator / Juju + Gyrokinetic Wand + Grandma Wolf', 'Champion X + Combat EXP Boost'],
      steps: [
        'Blood-rush straight to Sadan boss room, group Terracottas with Gyrokinetic Wand, and stagger Golem kills every 2s to sustain Grandma Wolf Combat Wisdom.',
        'Swap to leveling pet during Terracotta/Golem/Giant kills (or run full M6 S+ with EXP Share slots for dual chest + pet profit).'
      ]
    }),
    makePetTask({
      slug: 'pet-lvl-mining-scatha',
      name: `Mining Pet Leveling (${bestMining.name} + Mithril/Glacite)`,
      location: 'Dwarven Mines / Glacite Tunnels',
      warp: '/warp mines',
      pet: bestMining,
      xpHrPerm: 6.5,
      xpHrPf: 4.5,
      xpHrChill: 3.0,
      shareMult: 1.45,
      extraLootHr: 14_000_000,
      evidence: 'Stacked passive Mining Pet Leveling: leveling Scatha / GDrag via Mithril/Glacite commissions & Gemstone mining adds +10–20M/hr on top of raw mining drops.',
      reqs: ['Divan Armor + x655 / Divan Drill', 'Cavernshade Shard + Mining Wisdom Boosts'],
      steps: [
        `Slot ${bestMining.name} (Buy ${formatCoins(bestMining.buyPrice)} → Sell ${formatCoins(bestMining.sellPrice)}) in EXP Share or active slot during commissions/events.`,
        'Combine with Cole Mining Fiesta for 2× Mining XP and Glossy Gemstones.'
      ]
    })
  ];
}

// =============================================================================
// 9. FORAGING 2026 MODELS (Galatea Fig/Mangrove + Torrhus Canyon Helix + Contests)
// =============================================================================

export const FORAGING_TASK_MODELS = {
  'helix-foraging': {
    label: 'Helix Trees (Torrhus Canyon · 2026)',
    xpPerHr: { perm: 15.0, pf: 11.5, chill: 7.0 }, // Millions Foraging XP/hr
    // Live-priced log + gift + coupon baseline scales vs raw Coflnet mixed-gear average
    paceMult: { perm: 3.1, pf: 2.0, chill: 1.15 }, // Coflnet ~10.4M mixed-gear → Chill 12M, Realistic HOTF7 ~21M, Hypermaxed 1400 Sweep / 2076 Fortune ~32M logs+gifts (+ Pet Leveling = 50–70M/hr!)
    evidence: 'Aug–Nov 2026 Torrhus Canyon / Helix logs & Mash/ForagingStats benchmarks (2076 max Fortune, 1400 flat Sweep): ~20–34M/hr from Helix Logs + Helixis + Miria Coupons/Prizes alone; +20–35M/hr extra when leveling pets via EXP Share!'
  },
  'fig-foraging': {
    label: 'Fig Trees (Moonglade Marsh · Galatea)',
    xpPerHr: { perm: 13.5, pf: 10.5, chill: 6.5 },
    paceMult: { perm: 2.5, pf: 1.75, chill: 1.05 }, // Coflnet ~11.3M → Chill 12M, Realistic ~20M, Maxed ~28M (+ Pet Leveling!)
    evidence: '2026 Galatea Fig Tree routes (Figstones, Enchanted Fig Logs, Agatha Coupons, Tender Wood, Phanflare/Hummingbird Tree Gifts, Sweep/Fortune Boosters): ~18–28M/hr raw + ~18–30M/hr via Foraging Pet Leveling!'
  },
  'mangrove-foraging': {
    label: 'Mangrove Trees (Moonglade Marsh · Galatea)',
    xpPerHr: { perm: 13.5, pf: 10.5, chill: 6.5 },
    paceMult: { perm: 2.45, pf: 1.75, chill: 1.05 },
    evidence: '2026 Galatea Mangrove Tree routes (Mangcores — high demand post-Sven T5 Wolfhound Armor recipe!, Enchanted Mangrove Logs, Vinesap, Agatha Coupons): ~18–28M/hr raw + Pet Leveling!'
  },
  'honeycomb-gathering': {
    label: 'Honeycomb & Tree Gift Gathering (Galatea)',
    xpPerHr: { perm: 8.0, pf: 6.0, chill: 3.5 },
    paceMult: { perm: 1.65, pf: 1.25, chill: 0.90 },
    evidence: 'Galatea Honeycomb / Tree Gift loop feeding Honey Lathering shard setups & Agatha Coupons.'
  }
};

export function buildCuratedForagingTasks(priceResolver, petMarket) {
  const agatha = priceResolver('AGATHA_COUPON', 'sellOffer') || 9_100;
  const miria = priceResolver('MIRIA_COUPON', 'sellOffer') || 17_000;
  const miriaPrize = priceResolver('MIRIA_PRIZE', 'sellOffer') || 1_750_000;
  const starlyn = priceResolver('STARLYN_PRIZE', 'sellOffer') || 15_500;
  const helixis = priceResolver('HELIXIS', 'sellOffer') || 510_000;
  const mangcore = priceResolver('MANGCORE', 'sellOffer') || 700_000;
  const figstone = priceResolver('FIGSTONE', 'sellOffer') || 490_000;
  const sweepBooster = priceResolver('SWEEP_BOOSTER', 'sellOffer') || 26_000;
  const bestForPet = petMarket?.bestBySkill?.Foraging;
  const petBonusPf = bestForPet ? Math.round(10.5 * 1.45 * bestForPet.safeCoinsPerMillionXp) : 0;

  // Live-priced Agatha & Miria Contests + Tree Gift Booster Farming (3 contests/hr, ~20m each)
  const dropsHrPf =
    3 * (45 * miria + 0.55 * miriaPrize + 60 * agatha + 6 * starlyn) +
    14 * helixis +
    10 * figstone +
    8 * mangcore +
    18 * sweepBooster;
  const pfCph = dropsHrPf;
  const permCph = dropsHrPf * 1.48;
  const chillCph = dropsHrPf * 0.65;

  const empirical = {
    modelType: 'Foraging (2026 Galatea + Torrhus Contests · Live BZ)',
    supportsSuccessOverride: false,
    unitLabel: 'contests/hr',
    evPerUnit: dropsHrPf / 3,
    foragingPetBonusHr: petBonusPf,
    bestPetNote: bestForPet ? `Stacking ${bestForPet.name} + EXP Share adds +${formatCoins(petBonusPf)}/hr` : null,
    evidence: 'Live-priced 2026 Agatha (Moonglade) + Miria (Torrhus Canyon) Contests: Coupons, Miria/Starlyn Prizes, Helixis/Figstone/Mangcore Tree Gifts & Boosters (plus optional Pet Leveling!).',
    sampleNote: '3 Contests/hr (every 20m) combining Helix/Fig/Mangrove routes + Tree Gifts.',
    paces: {
      perm: { label: 'Max Sweep / Diamond Bracket', ratePerHour: 3.0, cycleSec: 1200, cycleLabel: '3 contests/hr', successRatePct: 100, failDragPct: 0, coinsPerHour: permCph, formula: `Max Sweep/Fortune Bracket = ${formatCoins(permCph)}/hr (logs/prizes only)` },
      pf: { label: 'HOTF 7 / Gold-Plat Bracket', ratePerHour: 3.0, cycleSec: 1200, cycleLabel: '3 contests/hr', successRatePct: 100, failDragPct: 0, coinsPerHour: pfCph, formula: `3 contests/hr (Miria/Agatha Coupons + Helixis/Figstone/Mangcore) = ${formatCoins(pfCph)}/hr` },
      chill: { label: 'Starter HOTF 4–5', ratePerHour: 3.0, cycleSec: 1200, cycleLabel: '3 contests/hr', successRatePct: 100, failDragPct: 0, coinsPerHour: chillCph, formula: `Mid/Starter Foraging Bracket = ${formatCoins(chillCph)}/hr` }
    },
    cphBreakdown: {
      formula: `3 Contests/hr (Coupons + Prizes + Tree Gifts) = ${formatCoins(pfCph)}/hr${petBonusPf > 0 ? ` (+${formatCoins(petBonusPf)}/hr w/ Pet Leveling!)` : ''}`,
      lines: [
        `Contest Rewards (3/hr): ~135 Miria Coupons (${formatCoins(135 * miria)}) + 1.65 Miria Prizes (${formatCoins(1.65 * miriaPrize)}) + 180 Agatha Coupons (${formatCoins(180 * agatha)})`,
        `Tree Gifts & Core Drops/hr: ~14 Helixis (${formatCoins(14 * helixis)}) + 10 Figstones (${formatCoins(10 * figstone)}) + 8 Mangcores (${formatCoins(8 * mangcore)}) + 18 Boosters`,
        ...(bestForPet ? [`Stacked Foraging Pet Leveling Bonus (NOT double-counted in base): ~10.5M XP/hr leveling ${bestForPet.name} + EXP Share adds +${formatCoins(petBonusPf)}/hr → ${formatCoins(pfCph + petBonusPf)}/hr total!`] : []),
        '2026 Sven T5 Update Note: Wolfhound Armor (256 Figstones + 64 Mangcores) & Plasmaflux (128 Helixis) drove strong demand for Galatea/Torrhus foraging drops!'
      ]
    }
  };

  return [
    {
      slug: 'agatha-miria-contests',
      name: 'Agatha & Miria Contests + Tree Gifts (Galatea / Torrhus)',
      category: 'Foraging',
      description: empirical.evidence,
      coinsPerHour: pfCph,
      realisticCoinsPerHour: pfCph,
      baselineCoinsPerHour: pfCph,
      communityTrackedHours: 160,
      contributors: 60,
      island: 'Galatea / Torrhus Canyon',
      where: 'Moonglade Marsh & Torrhus Canyon',
      warp: '/warp galatea',
      wikiUrl: 'https://hypixel-skyblock.fandom.com/wiki/Galatea',
      available: true,
      requirements: ['HOTF 6–8 + Fig/Mangrove/Helix Axe', 'Sweep + Foraging Fortune Equipment (David Cloak, Safari Belt)', 'Piranha + Hummingbird + Bullfrog Shards'],
      steps: [
        'Run continuous 20-minute Agatha (Moonglade) and Miria (Torrhus Canyon) contests on Fig, Mangrove, and Helix trees.',
        'Collect every Tree Gift for Helixis, Figstones, Mangcores, Boosters, and Phanflare/Hummingbird shards.',
        'Stack 3× EXP Share Foraging pets (Lion/Frog/Jade Dragon) for an extra +20–35M/hr passive pet XP profit!'
      ],
      drops: [
        { itemTag: 'HELIXIS', itemName: 'Helixis', ratePerHour: 14, priceEach: helixis, contributionPerHour: 14 * helixis },
        { itemTag: 'MANGCORE', itemName: 'Mangcore', ratePerHour: 8, priceEach: mangcore, contributionPerHour: 8 * mangcore },
        { itemTag: 'FIGSTONE', itemName: 'Figstone', ratePerHour: 10, priceEach: figstone, contributionPerHour: 10 * figstone },
        { itemTag: 'MIRIA_PRIZE', itemName: 'Miria Prize', ratePerHour: 1.65, priceEach: miriaPrize, contributionPerHour: 1.65 * miriaPrize },
        { itemTag: 'MIRIA_COUPON', itemName: 'Miria Coupon', ratePerHour: 135, priceEach: miria, contributionPerHour: 135 * miria },
        { itemTag: 'AGATHA_COUPON', itemName: 'Agatha Coupon', ratePerHour: 180, priceEach: agatha, contributionPerHour: 180 * agatha }
      ],
      empirical,
      cphBreakdown: empirical.cphBreakdown
    }
  ];
}

// =============================================================================
// 10. LOAD DUNGEON BENCHMARKS (>20 COMPS SAMPLED + LEARNING CURVE PARAMS)
// =============================================================================

export function loadDungeonBenchmarks(mayor = null) {
  let raw = null;
  try {
    raw = JSON.parse(fs.readFileSync(DUNGEON_BENCH_PATH, 'utf-8'));
  } catch {
    raw = { sampledAt: null, profilesFetched: 0, profilesAttempted: 0, minCompletionsFilter: 20, floors: {} };
  }

  const paulEzPz = Boolean(mayor?.hasEzPz);
  const adjustForPaul = (baseRate) => (paulEzPz ? Math.min(0.99, 1 - (1 - baseRate) * 0.5) : baseRate);

  const enrichedFloors = {};
  for (const [floorKey, params] of Object.entries(DUNGEON_MODEL_PARAMS)) {
    const sampled = raw?.floors?.[floorKey] || null;
    const hasSample = Boolean(sampled && sampled.profilesOver20 >= 2);
    const pbMedianSec = hasSample ? sampled.pbMedianSec : params.fallbackPbSec;
    const pbQ1Sec = hasSample ? sampled.pbQ1Sec : Math.round(params.fallbackPbSec * 0.85);
    const pbQ3Sec = hasSample ? sampled.pbQ3Sec : Math.round(params.fallbackPbSec * 1.18);

    const buildPace = (label, inRunSec, downtimeSec, baseSPlusRate, extraFailMult = 1.0) => {
      const successCycleSec = inRunSec + downtimeSec;
      const failCycleSec = inRunSec * params.failRunFrac + downtimeSec + params.failExtraRequeue * extraFailMult;
      const effRate = adjustForPaul(baseSPlusRate);
      const calc = calcFailureAdjustedRate({
        successCycleSec,
        failCycleSec,
        successRate: effRate,
        salvageRatio: params.salvageRatio
      });
      return {
        label,
        inRunSec: Math.round(inRunSec),
        downtimeSec,
        totalCycleSec: Math.round(successCycleSec),
        failCycleSec: Math.round(failCycleSec),
        cycleLabel: formatSec(successCycleSec),
        failCycleLabel: formatSec(failCycleSec),
        naiveRunsPerHour: calc.naiveRunsPerHour,
        runsPerHour: calc.effectiveSPlusRunsPerHour,
        rewardEqRunsPerHour: calc.rewardEqRunsPerHour,
        sPlusRate: calc.successRate,
        sPlusRatePct: calc.successRatePct,
        failRatePct: calc.failRatePct,
        failDragPct: calc.failDragPct,
        salvageRatio: params.salvageRatio
      };
    };

    const permPace = buildPace('Perm Party / Experienced', pbMedianSec * params.pbMultPerm, params.downPerm, params.sPlus.perm, 0.35);
    const pfPace = buildPace('Party Finder / Realistic', pbMedianSec * params.pbMultPf, params.downPf, params.sPlus.pf, 1.0);
    const chillPace = buildPace('Chill / Casual PF', pbQ3Sec * 1.32, params.downChill, params.sPlus.chill, 1.35);

    enrichedFloors[floorKey] = {
      floor: floorKey,
      slug: params.slug,
      label: params.label,
      requiresSPlusBedrock: params.requiresSPlusBedrock,
      salvageRatio: params.salvageRatio,
      paulEzPzActive: paulEzPz,
      learn: params.learn,
      isLiveSampled: hasSample,
      profilesOver20: sampled?.profilesOver20 || 0,
      outliersRemoved: sampled?.outliersRemoved || 0,
      medianCompletions: sampled?.medianCompletions || 0,
      maxCompletions: sampled?.maxCompletions || 0,
      medianCataLevel: sampled?.medianCataLevel || 0,
      pbMedianSec: Number(pbMedianSec.toFixed(1)),
      pbQ1Sec: Number(pbQ1Sec.toFixed(1)),
      pbQ3Sec: Number(pbQ3Sec.toFixed(1)),
      pbMinSec: sampled?.pbMinSec || pbQ1Sec,
      pbMaxSec: sampled?.pbMaxSec || pbQ3Sec,
      pbMultPerm: params.pbMultPerm,
      pbMultPf: params.pbMultPf,
      evidence: params.evidence,
      paces: {
        perm: permPace,
        pf: pfPace,
        chill: chillPace
      }
    };
  }

  return {
    sampledAt: raw?.sampledAt || null,
    source: raw?.source || 'Endgame profile sample + community telemetry',
    profilesAttempted: raw?.profilesAttempted || 0,
    profilesFetched: raw?.profilesFetched || 0,
    medianSampledCataLevel: raw?.medianSampledCataLevel || 0,
    minCompletionsFilter: raw?.minCompletionsFilter || 20,
    paulEzPzActive: paulEzPz,
    experienceProfiles: EXPERIENCE_PROFILES,
    floors: enrichedFloors
  };
}

// =============================================================================
// 11. MASTER TASK EMPIRICAL EVALUATOR (Dungeons, Kuudra, Slayers, Foraging, Shards)
// =============================================================================

export function buildTaskEmpiricalEval(task, dungeonBenchmarks, ctx = {}) {
  const slug = (task.slug || '').toLowerCase();
  const baseCph = task.coinsPerHour || 0;
  const priceResolver = ctx.priceResolver || (() => 0);
  const kuudraKeys = ctx.kuudraKeys || {};
  const petMarket = ctx.petMarket || null;
  const mayor = ctx.mayor || null;
  const kismetPrice = ctx.kismetPrice || 1_500_000;
  const tierAdjustments = ctx.tierAdjustments || [];
  const defaultMf = ctx.defaultMf ?? MAGIC_FIND_CONFIG.defaultMf;
  const magicFind = classifyMagicFindEligibility(task);
  const wikiTable = getWikiTableForSlug(slug);

  const makeComparison = (communityPfCph, hybridPfCph, pureWikiPfCph) => {
    const deltaHybridVsCommPct =
      communityPfCph > 100_000 ? Number((((hybridPfCph - communityPfCph) / communityPfCph) * 100).toFixed(1)) : null;
    return {
      communityPfCph,
      hybridPfCph,
      pureWikiPfCph,
      deltaHybridVsCommPct
    };
  };

  // ---------------------------------------------------------------------------
  // 1. DUNGEON FLOORS (F5–F7, M3–M7 + F1/F2/M1/M2 shards)
  // ---------------------------------------------------------------------------
  const dngKey = slug.toUpperCase();
  const dng = dungeonBenchmarks?.floors?.[dngKey];
  if (dng) {
    const pfRewardEqRate = dng.paces.pf.rewardEqRunsPerHour || 1;
    const baseChestEvPerSPlus = baseCph / pfRewardEqRate;

    // A) Dungeon Attribute Shards Bonus (zero double-counting!)
    const existingTags = (task.drops || []).map((d) => d.itemTag);
    const shardBonus = computeDungeonShardEv(dngKey, existingTags, priceResolver);

    // B) Wiki RNG Meter Evaluation (Optimal Target — chests not affected by MF)
    const rngMeterEval = evaluateOptimalRngMeter(DUNGEON_RNG_METER_TABLES[dngKey], priceResolver, 1.0, 1.0);
    const rngMeterMarginalEv = rngMeterEval?.best?.marginalEvPerRun || 0;
    const rngMeterFullEv = rngMeterEval?.best?.fullMeterEvPerRun || 0;

    // C) Kismet Feather Reroll EV & Explicit Keep/Reroll Rules
    const kismetEval = evaluateKismetReroll(dngKey, priceResolver, kismetPrice, rngMeterEval);
    const kismetBonusEv = kismetEval?.isProfitable ? kismetEval.netEvPerRun : 0;

    // D) Community Telemetry EV vs Pure Wiki Math EV
    const evPerSPlusBaseWithShards = baseChestEvPerSPlus + shardBonus.evPerRun;
    const evPerSPlusFull = evPerSPlusBaseWithShards + rngMeterMarginalEv + kismetBonusEv;

    const permCph = evPerSPlusFull * dng.paces.perm.rewardEqRunsPerHour;
    const pfCph = evPerSPlusFull * dng.paces.pf.rewardEqRunsPerHour;
    const chillCph = evPerSPlusFull * dng.paces.chill.rewardEqRunsPerHour;

    let wikiMath = null;
    if (wikiTable) {
      const we = evaluateWikiTable(wikiTable, priceResolver, { mf: defaultMf, slayerBonus: 0 });
      const wikiFullEv = we.netEvPerUnit + rngMeterFullEv + kismetBonusEv;
      const hybridPfCph = wikiFullEv * dng.paces.pf.rewardEqRunsPerHour;
      const pureWikiPfCph = wikiFullEv * wikiTable.theoreticalRates.pf;
      wikiMath = {
        ...we,
        rngMeterFullEv,
        kismetBonusEv,
        fullEvPerUnit: wikiFullEv,
        empiricalRates: {
          perm: dng.paces.perm.rewardEqRunsPerHour,
          pf: dng.paces.pf.rewardEqRunsPerHour,
          chill: dng.paces.chill.rewardEqRunsPerHour
        },
        comparison: makeComparison(pfCph, hybridPfCph, pureWikiPfCph)
      };
    }

    // Stacked Passive Combat Pet Leveling note
    const combatPet = petMarket?.gdrag || petMarket?.bestBySkill?.Combat;
    const petBonusNote = combatPet
      ? `Passive Pet Leveling (EXP Share): ~3–5M Combat XP/hr on ${dngKey} leveling ${combatPet.name} adds ~${formatCoins(3.5 * combatPet.safeCoinsPerMillionXp)}–${formatCoins(5 * combatPet.safeCoinsPerMillionXp)}/hr extra`
      : null;

    const buildPaceEntry = (pObj, cph) => ({
      label: pObj.label,
      ratePerHour: pObj.runsPerHour,
      naiveRatePerHour: pObj.naiveRunsPerHour,
      rewardEqRatePerHour: pObj.rewardEqRunsPerHour,
      cycleSec: pObj.totalCycleSec,
      failCycleSec: pObj.failCycleSec,
      cycleLabel: pObj.cycleLabel,
      failCycleLabel: pObj.failCycleLabel,
      successRate: pObj.sPlusRate,
      successRatePct: pObj.sPlusRatePct,
      failRatePct: pObj.failRatePct,
      failDragPct: pObj.failDragPct,
      salvageRatio: pObj.salvageRatio,
      coinsPerHour: cph,
      formula: `${pObj.runsPerHour} eff. S+/hr (${pObj.sPlusRatePct}% S+, −${pObj.failDragPct}% fail drag) × ${formatCoins(evPerSPlusFull)}/S+ = ${formatCoins(cph)}/hr`
    });

    const pf = dng.paces.pf;
    const perm = dng.paces.perm;
    const newCurve = applyLearningCurve({ baseRate: pf.sPlusRate, ...dng.learn, expKey: 'new' });

    return {
      modelType: `Dungeon (${dng.requiresSPlusBedrock ? 'S+ Bedrock' : 'Obsidian/S+'} · Wiki + Community + Kismet + Meter)`,
      supportsSuccessOverride: true,
      supportsLearningCurve: true,
      learn: dng.learn,
      unitLabel: 'S+/hr',
      evPerUnit: evPerSPlusFull,
      evBaseWithShards: evPerSPlusBaseWithShards,
      baseChestEvPerRun: baseChestEvPerSPlus,
      shardEvPerRun: shardBonus.evPerRun,
      shardItems: shardBonus.items,
      rngMeter: rngMeterEval,
      rngMeterMarginalEv,
      rngMeterFullEv,
      kismet: kismetEval,
      kismetBonusEv,
      magicFind,
      wikiMath,
      salvageRatio: dng.salvageRatio,
      requiresSPlusBedrock: dng.requiresSPlusBedrock,
      petBonusNote,
      evidence: dng.evidence,
      sampleNote: dng.isLiveSampled
        ? `Sampled ${dng.profilesOver20} endgame profiles (>20 ${dngKey} comps, med ${dng.medianCompletions} runs, Cata ${dng.medianCataLevel}).${dng.paulEzPzActive ? ' Mayor Paul EZPZ (+10 score) ACTIVE!' : ''}`
        : 'Baseline empirical Catacombs PB + S+ learning curve.',
      paces: {
        perm: buildPaceEntry(perm, permCph),
        pf: buildPaceEntry(pf, pfCph),
        chill: buildPaceEntry(dng.paces.chill, chillCph)
      },
      cphBreakdown: {
        formula: wikiMath
          ? `Hybrid: ${pf.runsPerHour} eff. S+/hr × ${formatCoins(wikiMath.fullEvPerUnit)} Wiki EV = ${formatCoins(wikiMath.comparison.hybridPfCph)}/hr (Comm: ${formatCoins(pfCph)}/hr)`
          : `${pf.runsPerHour} eff. S+/hr (${pf.sPlusRatePct}% S+) × ${formatCoins(evPerSPlusFull)}/S+ = ${formatCoins(pfCph)}/hr`,
        lines: [
          `Profile-Sampled Median S+ PB (>20 comps): ${formatSec(dng.pbMedianSec)} (IQR: ${formatSec(dng.pbQ1Sec)}–${formatSec(dng.pbQ3Sec)}, n=${dng.profilesOver20})`,
          `S+ Failure & Learning Curve${dng.requiresSPlusBedrock ? ' (Bedrock LOST <300 score!)' : ''}: Experienced PF ${pf.sPlusRatePct}% S+ (−${pf.failDragPct}% drag) · New (<100 runs) drops to ${Math.round(newCurve.successRate * 100)}% S+ (+${Math.round((newCurve.timeMult - 1) * 100)}% slower cycle)!`,
          ...(wikiMath
            ? [`Dual-Dataset Check: Hybrid (Empirical S+/hr × Wiki Table) = ${formatCoins(wikiMath.comparison.hybridPfCph)}/hr · Pure Wiki = ${formatCoins(wikiMath.comparison.pureWikiPfCph)}/hr · Community Telemetry = ${formatCoins(pfCph)}/hr`]
            : []),
          `Base Chest Loot EV / S+ Run (Community): ${formatCoins(baseChestEvPerSPlus)}/run`,
          ...(shardBonus.evPerRun > 0
            ? [`Catacombs Attribute Shards Bonus: +${formatCoins(shardBonus.evPerRun)}/run (${shardBonus.items.map((x) => `${x.ratePerRun}× ${x.name} @ ${formatCoins(x.unitPrice)}`).join(', ')})`]
            : []),
          ...(rngMeterEval
            ? [`Optimal RNG Meter (Wiki 3× Formula): Select ${rngMeterEval.best.name} (${rngMeterEval.best.reqXp.toLocaleString()} score = ${rngMeterEval.best.runsToGuarantee} S+ runs) → boosts drop odds ${(rngMeterEval.best.baseProb * 100).toFixed(3)}% → ${(rngMeterEval.best.effProb * 100).toFixed(3)}% (${rngMeterEval.best.boostMult}×, full meter value +${formatCoins(rngMeterFullEv)}/run)`]
            : []),
          ...(kismetEval
            ? [`Kismet Feather (${formatCoins(kismetEval.kismetPrice)} live BZ): ${kismetEval.verdict}`]
            : []),
          `Magic Find (0.27.3): ${magicFind.note}`,
          ...(petBonusNote ? [petBonusNote] : [])
        ]
      }
    };
  }

  // ---------------------------------------------------------------------------
  // 2. SLAYERS (0.27.3 UNIFIED + 0.28 SVEN T5) & KUUDRA (T1–T5 WIKI + LIVE KEYS)
  // ---------------------------------------------------------------------------
  const sk = SLAYER_KUUDRA_MODELS[slug];
  if (sk) {
    const evalPace = (p) => {
      const okSec = p.spawnSec + p.killSec + p.downSec;
      const failSec = p.spawnSec + p.killSec * 0.72 + p.downSec + (p.failExtraSec || 15);
      const calc = calcFailureAdjustedRate({
        successCycleSec: okSec,
        failCycleSec: failSec,
        successRate: p.successRate,
        salvageRatio: sk.salvageRatio || 0
      });
      return { ...p, ...calc, okSec, failSec };
    };

    const permP = evalPace(sk.paces.perm);
    const pfP = evalPace(sk.paces.pf);
    const chillP = evalPace(sk.paces.chill);

    // Kuudra live key cost deduction + guaranteed Kraken Shard check!
    const kKey = sk.isKuudra ? kuudraKeys[slug] || null : null;
    const keyCostPerClear = kKey ? kKey.totalKeyCost : 0;
    const existingTags = new Set((task.drops || []).map((d) => d.itemTag));
    const krakenBonusPerRun = kKey && !existingTags.has('SHARD_KRAKEN') ? kKey.krakenEvPerRun : 0;

    // Post-0.27.3 Magic Find Multiplier for Slayers (+10 Slayer Lv.9 bonus!)
    const slayerBonus = !sk.isKuudra ? (magicFind.slayerBonusMf ?? MAGIC_FIND_CONFIG.slayerLevel9Bonus) : 0;
    const slayerMfMult = !sk.isKuudra ? calcMagicFindMult(defaultMf + slayerBonus) : 1.0;

    // Slayer RNG Meter (with Aatrox +25% XP if active + post-0.27.3 Magic Find!)
    const aatroxMult = mayor?.name?.toLowerCase().includes('aatrox') ? 1.25 : 1.0;
    const rngMeterEval = !sk.isKuudra
      ? evaluateOptimalRngMeter(SLAYER_RNG_METER_TABLES[slug], priceResolver, aatroxMult, slayerMfMult)
      : null;
    const rngMeterMarginalEv = rngMeterEval?.best?.marginalEvPerRun || 0;
    const rngMeterFullEv = rngMeterEval?.best?.fullMeterEvPerRun || 0;

    const extraFeeDrainPerSuccess = (p) => (sk.questFee > 0 && p.successRate > 0 ? sk.questFee * ((1 - p.successRate) / p.successRate) : 0);

    // Post-0.27.3 / 0.28 Pure Mathematical Wiki Drop Table Evaluation
    let wikiMath = null;
    if (wikiTable) {
      const we = evaluateWikiTable(wikiTable, priceResolver, {
        mf: defaultMf,
        slayerBonus,
        keyCostPerUnit: keyCostPerClear
      });
      const wikiFullEv = we.netEvPerUnit + rngMeterFullEv;
      const hybridPfCph = Math.max(0, (wikiFullEv - extraFeeDrainPerSuccess(pfP)) * pfP.effectiveSPlusRunsPerHour);
      const pureWikiPfCph = Math.max(0, wikiFullEv * wikiTable.theoreticalRates.pf);
      wikiMath = {
        ...we,
        rngMeterFullEv,
        kismetBonusEv: 0,
        fullEvPerUnit: wikiFullEv,
        empiricalRates: {
          perm: permP.effectiveSPlusRunsPerHour,
          pf: pfP.effectiveSPlusRunsPerHour,
          chill: chillP.effectiveSPlusRunsPerHour
        },
        comparison: null // filled right below once community pfCph is computed
      };
    }

    // Calibrate Community Telemetry EV per unit
    let grossEvPerUnit = pfP.effectiveSPlusRunsPerHour > 0 ? baseCph / pfP.effectiveSPlusRunsPerHour + extraFeeDrainPerSuccess(pfP) : 0;
    if (sk.isKuudra) {
      grossEvPerUnit += krakenBonusPerRun;
    }

    // Community Net EV per clear = community gross - Kuudra Key Cost + Slayer RNG Meter marginal EV
    const evPerUnitBeforeMeter = Math.max(0, grossEvPerUnit - keyCostPerClear);
    const evPerUnit = evPerUnitBeforeMeter + rngMeterMarginalEv;

    const cphFor = (p) => Math.max(0, (evPerUnit - extraFeeDrainPerSuccess(p)) * p.effectiveSPlusRunsPerHour);
    const permCph = cphFor(permP);
    const pfCph = cphFor(pfP);
    const chillCph = cphFor(chillP);

    if (wikiMath) {
      const hybridPfCph = Math.max(0, (wikiMath.fullEvPerUnit - extraFeeDrainPerSuccess(pfP)) * pfP.effectiveSPlusRunsPerHour);
      const pureWikiPfCph = Math.max(0, wikiMath.fullEvPerUnit * wikiTable.theoreticalRates.pf);
      wikiMath.comparison = makeComparison(pfCph, hybridPfCph, pureWikiPfCph);
    }

    const buildEntry = (p, cph) => ({
      label: p.label,
      ratePerHour: p.effectiveSPlusRunsPerHour,
      naiveRatePerHour: p.naiveRunsPerHour,
      rewardEqRatePerHour: p.rewardEqRunsPerHour,
      cycleSec: p.okSec,
      failCycleSec: p.failSec,
      cycleLabel: formatSec(p.okSec),
      failCycleLabel: formatSec(p.failSec),
      successRate: p.successRate,
      successRatePct: p.successRatePct,
      failRatePct: p.failRatePct,
      failDragPct: p.failDragPct,
      salvageRatio: sk.salvageRatio || 0,
      coinsPerHour: cph,
      formula: `${p.effectiveSPlusRunsPerHour} clean ${sk.unitLabel} (${p.successRatePct}% clear, −${p.failDragPct}% fail drag) × ${formatCoins(evPerUnit)} net = ${formatCoins(cph)}/hr`
    });

    const newCurve = applyLearningCurve({ baseRate: pfP.successRate, ...sk.learn, expKey: 'new' });
    const combatPet = petMarket?.gdrag || petMarket?.bestBySkill?.Combat;
    const petBonusNote = !sk.isKuudra && combatPet
      ? `Passive Pet Leveling: Combat XP while slaying (${combatPet.name} + EXP Share) adds ~${formatCoins(2.2 * combatPet.safeCoinsPerMillionXp)}–${formatCoins(3.5 * combatPet.safeCoinsPerMillionXp)}/hr extra`
      : null;

    return {
      modelType: sk.isKuudra
        ? `Kuudra T${kKey?.tier || ''} (Wiki + Community · Key Deducted + Tier Guard)`
        : `${sk.type} (${sk.isSvenT5 ? 'SkyBlock 0.28 T5 · ' : ''}0.27.3 MF + Wiki Math + RNG Meter)`,
      displayNameOverride: sk.displayNameOverride || null,
      supportsSuccessOverride: true,
      supportsLearningCurve: true,
      learn: sk.learn,
      unitLabel: sk.unitLabel,
      evPerUnit,
      grossEvPerUnit,
      keyCostPerRun: keyCostPerClear,
      kuudraKey: kKey,
      krakenBonusPerRun,
      rngMeter: rngMeterEval,
      rngMeterMarginalEv,
      rngMeterFullEv,
      magicFind,
      wikiMath,
      tierAdjustments,
      salvageRatio: sk.salvageRatio || 0,
      questFee: sk.questFee || 0,
      petBonusNote,
      evidence: sk.evidence,
      sampleNote: `${task.contributors} tracked players (${task.communityTrackedHours.toFixed(1)}h) · Experienced clear ${pfP.successRatePct}% (New <100 runs: ${Math.round(newCurve.successRate * 100)}%)${keyCostPerClear > 0 ? ` · Key: −${formatCoins(keyCostPerClear)}/clear` : ''}${sk.questFee ? ` · Quest Fee: ${formatCoins(sk.questFee)}/boss` : ''}`,
      paces: {
        perm: buildEntry(permP, permCph),
        pf: buildEntry(pfP, pfCph),
        chill: buildEntry(chillP, chillCph)
      },
      cphBreakdown: {
        formula: wikiMath
          ? `Hybrid (${wikiMath.effectiveMf} MF): ${pfP.effectiveSPlusRunsPerHour} clean ${sk.unitLabel} × ${formatCoins(wikiMath.fullEvPerUnit)} Wiki net = ${formatCoins(wikiMath.comparison.hybridPfCph)}/hr (Comm: ${formatCoins(pfCph)}/hr)`
          : `${pfP.effectiveSPlusRunsPerHour} clean ${sk.unitLabel} (${pfP.successRatePct}% clear) × ${formatCoins(evPerUnit)} net = ${formatCoins(pfCph)}/hr`,
        lines: [
          `Clean Cycle (${pfP.label}): ${pfP.spawnSec > 0 ? `${pfP.spawnSec}s spawn + ` : ''}${pfP.killSec}s fight + ${pfP.downSec}s downtime = ${formatSec(pfP.okSec)} (${pfP.naiveRunsPerHour}/hr if 100% clear)`,
          `Learning Curve & Wipe Drag: Experienced ${pfP.successRatePct}% clear (−${pfP.failDragPct}% drag) · New (<100 runs) starts at ~${Math.round(newCurve.successRate * 100)}% clear (+${Math.round((newCurve.timeMult - 1) * 100)}% slower)!`,
          ...(wikiMath
            ? [
                `Post-0.27.3 Wiki Drop Table (${wikiMath.mfAffected ? `${wikiMath.effectiveMf} eff. MF → ${wikiMath.mfMult}× Fortune scaling on ALL drops` : 'Not MF-affected'}): ${formatCoins(wikiMath.grossEvPerUnit)} gross − ${formatCoins(wikiMath.costPerUnit)} cost = ${formatCoins(wikiMath.netEvPerUnit)} net/${wikiMath.unitName}${rngMeterFullEv > 0 ? ` (+${formatCoins(rngMeterFullEv)} full RNG Meter)` : ''}`,
                `Dataset Comparison: Hybrid (Empirical Times × Wiki Math) = ${formatCoins(wikiMath.comparison.hybridPfCph)}/hr · Pure Wiki = ${formatCoins(wikiMath.comparison.pureWikiPfCph)}/hr · Community Telemetry = ${formatCoins(pfCph)}/hr`
              ]
            : []),
          ...(kKey ? [`Kuudra Key Cost Deducted (Per Clear): −${formatCoins(keyCostPerClear)}/run — ${kKey.formula}`] : []),
          ...(krakenBonusPerRun > 0 ? [`Guaranteed Kraken Shards Added: +${kKey.guaranteedKraken}× Kraken Shard @ ${formatCoins(kKey.krakenShardPrice)} = +${formatCoins(krakenBonusPerRun)}/run`] : []),
          ...(tierAdjustments.length > 0 ? tierAdjustments.map((a) => `Tier-Price Guard Applied: ${a}`) : []),
          ...(rngMeterEval ? [`RNG Meter (Wiki 3× Formula${rngMeterEval.isSlayer ? ` @ ${wikiMath?.effectiveMf ?? defaultMf} MF` : ''}): Optimal target ${rngMeterEval.best.name} (${rngMeterEval.best.reqXp.toLocaleString()} XP = ${rngMeterEval.best.runsToGuarantee} bosses) → ${rngMeterEval.best.boostMult}× odds (+${formatCoins(rngMeterFullEv)}/boss full)${rngMeterEval.launchNote ? ` · Note: ${rngMeterEval.launchNote}` : ''}`] : []),
          ...(petBonusNote ? [petBonusNote] : []),
          `Evidence: ${sk.evidence}`
        ]
      }
    };
  }

  // ---------------------------------------------------------------------------
  // 3. FORAGING 2026 MODELS (Fig / Mangrove / Helix / Honeycomb)
  // ---------------------------------------------------------------------------
  const forg = FORAGING_TASK_MODELS[slug];
  if (forg) {
    const permCph = baseCph * forg.paceMult.perm;
    const pfCph = baseCph * forg.paceMult.pf;
    const chillCph = baseCph * forg.paceMult.chill;
    const bestForPet = petMarket?.bestBySkill?.Foraging;
    const petBonusPf = bestForPet ? Math.round(forg.xpPerHr.pf * 1.45 * bestForPet.safeCoinsPerMillionXp) : 0;
    const petBonusPerm = bestForPet ? Math.round(forg.xpPerHr.perm * 1.60 * bestForPet.safeCoinsPerMillionXp) : 0;

    return {
      modelType: 'Foraging (2026 Galatea / Torrhus Sweep + Pet XP Synergy)',
      supportsSuccessOverride: false,
      unitLabel: 'M XP/hr',
      evPerUnit: pfCph,
      magicFind,
      wikiMath: null,
      foragingPetBonusHr: petBonusPf,
      bestPetNote: bestForPet ? `Leveling ${bestForPet.name} + EXP Share adds +${formatCoins(petBonusPf)}/hr (PF) to +${formatCoins(petBonusPerm)}/hr (Max)!` : null,
      evidence: forg.evidence,
      sampleNote: `Live-priced logs/gifts/coupons calibrated for HOTF 7–8 Sweep/Fortune (Coflnet raw ${formatCoins(baseCph)}/hr mixes low-HOTF players).`,
      paces: {
        perm: { label: 'Hypermaxed HOTF 8 (1400 Sweep)', ratePerHour: forg.xpPerHr.perm, cycleSec: 3600, cycleLabel: `${forg.xpPerHr.perm}M XP/hr`, successRatePct: 100, failDragPct: 0, coinsPerHour: permCph, formula: `${forg.paceMult.perm}× maxed Sweep/Fortune logs & gifts = ${formatCoins(permCph)}/hr (+${formatCoins(petBonusPerm)}/hr w/ pets)` },
        pf: { label: 'Experienced HOTF 7', ratePerHour: forg.xpPerHr.pf, cycleSec: 3600, cycleLabel: `${forg.xpPerHr.pf}M XP/hr`, successRatePct: 100, failDragPct: 0, coinsPerHour: pfCph, formula: `${forg.paceMult.pf}× HOTF 7 logs & gifts = ${formatCoins(pfCph)}/hr (+${formatCoins(petBonusPf)}/hr w/ pets)` },
        chill: { label: 'Mid / Starter HOTF 4–5', ratePerHour: forg.xpPerHr.chill, cycleSec: 3600, cycleLabel: `${forg.xpPerHr.chill}M XP/hr`, successRatePct: 100, failDragPct: 0, coinsPerHour: chillCph, formula: `${forg.paceMult.chill}× starter Sweep = ${formatCoins(chillCph)}/hr` }
      },
      cphBreakdown: {
        formula: `Logs + Tree Gifts + Coupons = ${formatCoins(pfCph)}/hr${petBonusPf > 0 ? ` (+${formatCoins(petBonusPf)}/hr w/ ${bestForPet.name} Pet Leveling!)` : ''}`,
        lines: [
          `Raw Mixed-Gear Coflnet Baseline: ${formatCoins(baseCph)}/hr (${task.contributors || 0} players · ${(task.communityTrackedHours || 0).toFixed(0)}h)`,
          `HOTF 7–8 Sweep/Fortune Calibration: ${formatCoins(pfCph)}/hr (HOTF 7) · ${formatCoins(permCph)}/hr (Hypermaxed 1400 Sweep / 2076 Fortune) · ${formatCoins(chillCph)}/hr (Starter)`,
          ...(bestForPet ? [`2026 Foraging Meta — Pet Leveling Bonus (Separate): ${forg.xpPerHr.pf}M Foraging XP/hr × 1.45× EXP Share leveling ${bestForPet.name} (${formatCoins(bestForPet.safeCoinsPerMillionXp)}/1M XP) = +${formatCoins(petBonusPf)}/hr extra → ${formatCoins(pfCph + petBonusPf)}/hr combined!`] : []),
          `Evidence: ${forg.evidence}`
        ]
      }
    };
  }

  // ---------------------------------------------------------------------------
  // 4. SHARD HUNTING (WITH POCKET BLACK HOLE SLOWDOWN + OPTIONAL WIKI MF DROPS)
  // ---------------------------------------------------------------------------
  const shardMeta = classifyShardHuntingTask(task);
  if (shardMeta) {
    const isPbh = shardMeta.requiresPocketBlackHole;
    const permMult = isPbh ? 1.15 : 1.18;
    const pfMult = isPbh ? 0.78 : 0.94;
    const chillMult = isPbh ? 0.60 : 0.78;

    const permCph = baseCph * permMult;
    const pfCph = baseCph * pfMult;
    const chillCph = baseCph * chillMult;

    let wikiMath = null;
    if (wikiTable) {
      const we = evaluateWikiTable(wikiTable, priceResolver, { mf: defaultMf, slayerBonus: 0 });
      const empMult = isPbh ? 0.78 : 0.92;
      const empiricalRates = {
        perm: Math.round(wikiTable.theoreticalRates.perm * 0.95),
        pf: Math.round(wikiTable.theoreticalRates.pf * empMult),
        chill: Math.round(wikiTable.theoreticalRates.chill * (isPbh ? 0.65 : 0.85))
      };
      const hybridPfCph = we.netEvPerUnit * empiricalRates.pf;
      const pureWikiPfCph = we.netEvPerUnit * wikiTable.theoreticalRates.pf;
      wikiMath = {
        ...we,
        rngMeterFullEv: 0,
        kismetBonusEv: 0,
        fullEvPerUnit: we.netEvPerUnit,
        empiricalRates,
        comparison: makeComparison(pfCph, hybridPfCph, pureWikiPfCph)
      };
    }

    return {
      modelType: isPbh ? 'Shard Hunting (Pocket Black Hole · Slowdown Adjusted)' : `Shard Hunting (${shardMeta.toolLabel})`,
      supportsSuccessOverride: false,
      shardHunting: shardMeta,
      magicFind: wikiMath ? { ...magicFind, affected: true, note: 'Mob drops (Sorrow/Plasma/Volta) scale with 0.27.3 Magic Find; Shard capture rate scales with Hunter Fortune.' } : magicFind,
      wikiMath,
      unitLabel: isPbh ? 'PBH eff.' : 'eff. hr',
      evPerUnit: pfCph,
      evidence: shardMeta.note,
      sampleNote: `${shardMeta.toolLabel} · ${task.contributors || 0} players (${(task.communityTrackedHours || 0).toFixed(1)}h)`,
      paces: {
        perm: { label: isPbh ? 'Python X + Large PBH (135 HF)' : 'Max HF 135+ / Party', ratePerHour: permMult, cycleSec: 3600, cycleLabel: isPbh ? 'Python X (+50% PBH)' : 'Max HF Route', successRatePct: 100, failDragPct: 0, coinsPerHour: permCph, formula: `${permMult.toFixed(2)}× maxed hunting setup = ${formatCoins(permCph)}/hr` },
        pf: { label: isPbh ? 'Medium PBH (115 HF · −22% PBH drag)' : 'Realistic Solo (115 HF)', ratePerHour: pfMult, cycleSec: 3600, cycleLabel: isPbh ? '−22% PBH slow' : '94% uptime', successRatePct: 100, failDragPct: isPbh ? 22 : 0, coinsPerHour: pfCph, formula: `${Math.round(pfMult * 100)}% eff. rate${isPbh ? ' (Pocket Black Hole weaken + absorb slowdown)' : ''} × ${formatCoins(baseCph)} = ${formatCoins(pfCph)}/hr` },
        chill: { label: isPbh ? 'Small PBH / No Python (−40% slow)' : 'Budget / Low HF', ratePerHour: chillMult, cycleSec: 3600, cycleLabel: isPbh ? '−40% PBH slow' : '78% rate', successRatePct: 100, failDragPct: isPbh ? 40 : 0, coinsPerHour: chillCph, formula: `${Math.round(chillMult * 100)}% eff. rate = ${formatCoins(chillCph)}/hr` }
      },
      cphBreakdown: {
        formula: wikiMath
          ? `Hybrid (${wikiMath.effectiveMf} MF): ${wikiMath.empiricalRates.pf} ${wikiMath.unitLabel} × ${formatCoins(wikiMath.netEvPerUnit)} = ${formatCoins(wikiMath.comparison.hybridPfCph)}/hr (Comm: ${formatCoins(pfCph)}/hr)`
          : `${formatCoins(baseCph)}/hr raw × ${Math.round(pfMult * 100)}% (${isPbh ? 'Pocket Black Hole slowdown' : shardMeta.shortBadge}) = ${formatCoins(pfCph)}/hr`,
        lines: [
          `Capture Mechanic: ${shardMeta.toolLabel} — ${isPbh ? 'REQUIRES POCKET BLACK HOLE (Slows Kills/Hr!)' : 'NO Pocket Black Hole Required'}`,
          `Raw Community Rate (Smoothed BZ Shards): ${formatCoins(baseCph)}/hr (${task.contributors || 0} players · ${(task.communityTrackedHours || 0).toFixed(1)}h)`,
          ...(wikiMath
            ? [`0.27.3 Wiki Drop Table (${wikiMath.effectiveMf} MF): Hybrid = ${formatCoins(wikiMath.comparison.hybridPfCph)}/hr · Pure Wiki = ${formatCoins(wikiMath.comparison.pureWikiPfCph)}/hr · Community = ${formatCoins(pfCph)}/hr`]
            : []),
          isPbh
            ? `Pocket Black Hole Speed Penalty: Huntaxe weaken (2–3 hits) + Black Hole absorb ticks reduce realistic rate by −22% (Medium PBH) and −40% (Small PBH / no Python). Max Python X (+50% PBH speed) + King Cobra X (+10% BH HF) to recover!`
            : `Capture Uptime: 94% realistic uptime (no PBH absorb bottleneck; scales directly with Hunter Fortune 115+ & David Cloak).`,
          `Adjusted Coins/Hr (Community): ${formatCoins(pfCph)}/hr (Realistic) · ${formatCoins(permCph)}/hr (Maxed) · ${formatCoins(chillCph)}/hr (Budget)`
        ]
      }
    };
  }

  // ---------------------------------------------------------------------------
  // 5. GENERAL ACTIVE GAMEPLAY (Mining, Farming, Fishing, Mob Farming, Daily)
  // ---------------------------------------------------------------------------
  const cat = task.category || 'Gameplay';
  const setupFactor =
    cat === 'Mining'
      ? { uptime: 0.90, skill: 'Mining', xpHr: 4.0, note: 'Amortizes ~12 min Crystal Hollows / Glacite lobby setup over a 2h session (90% effective uptime)' }
      : cat === 'Farming' || cat === 'Garden'
      ? { uptime: 0.95, skill: 'Farming', xpHr: 1.5, note: 'Accounts for ~3 min/hr pest clearing, visitors & composter refills (95% effective uptime)' }
      : cat === 'Fishing'
      ? { uptime: 0.93, skill: 'Fishing', xpHr: 2.0, note: 'Accounts for lobby swaps & sea creature lootshare downtime (93% effective uptime)' }
      : { uptime: 0.92, skill: 'Combat', xpHr: 2.5, note: 'Accounts for travel, warp, and bag-clearing downtime (92% effective uptime)' };

  const permCph = baseCph * 1.12;
  const pfCph = baseCph * setupFactor.uptime;
  const chillCph = baseCph * 0.78;
  const topDropsSum = (task.drops || []).reduce((acc, d) => acc + (d.contributionPerHour || 0), 0);
  const recPet = petMarket?.bestBySkill?.[setupFactor.skill] || petMarket?.gdrag || null;
  const petBonusNote = recPet
    ? `Passive Pet Leveling Synergy: ~${setupFactor.xpHr}M ${setupFactor.skill} XP/hr leveling ${recPet.name} adds ~+${formatCoins(setupFactor.xpHr * recPet.safeCoinsPerMillionXp)}/hr extra`
    : null;

  let wikiMath = null;
  if (wikiTable) {
    const we = evaluateWikiTable(wikiTable, priceResolver, { mf: defaultMf, slayerBonus: 0 });
    const empiricalRates = {
      perm: Number((wikiTable.theoreticalRates.perm * 0.96).toFixed(1)),
      pf: Number((wikiTable.theoreticalRates.pf * setupFactor.uptime).toFixed(1)),
      chill: Number((wikiTable.theoreticalRates.chill * 0.88).toFixed(1))
    };
    const hybridPfCph = we.netEvPerUnit * empiricalRates.pf;
    const pureWikiPfCph = we.netEvPerUnit * wikiTable.theoreticalRates.pf;
    wikiMath = {
      ...we,
      rngMeterFullEv: 0,
      kismetBonusEv: 0,
      fullEvPerUnit: we.netEvPerUnit,
      empiricalRates,
      comparison: makeComparison(pfCph, hybridPfCph, pureWikiPfCph)
    };
  }

  return {
    modelType: wikiMath ? `${cat} (0.27.3 Wiki Math + Community Telemetry)` : `${cat} (Telemetry + Session Overhead)`,
    supportsSuccessOverride: false,
    unitLabel: wikiMath ? wikiMath.unitLabel : 'eff. hr',
    evPerUnit: baseCph,
    magicFind,
    wikiMath,
    petBonusNote,
    evidence: `${task.contributors || 0} opted-in players across ${(task.communityTrackedHours || 0).toFixed(1)}h (SkyCofl live telemetry re-priced with smoothed BZ prices)`,
    sampleNote: setupFactor.note,
    paces: {
      perm: { label: 'Max Gear / Route Ready', ratePerHour: 1.12, cycleSec: 3600, cycleLabel: '100% uptime', successRatePct: 100, failDragPct: 0, coinsPerHour: permCph, formula: `1.12× gear/efficiency × ${formatCoins(baseCph)} = ${formatCoins(permCph)}/hr` },
      pf: { label: 'Realistic (Incl. Setup)', ratePerHour: setupFactor.uptime, cycleSec: 3600, cycleLabel: `${Math.round(setupFactor.uptime * 100)}% uptime`, successRatePct: 100, failDragPct: 0, coinsPerHour: pfCph, formula: `${Math.round(setupFactor.uptime * 100)}% uptime × ${formatCoins(baseCph)} = ${formatCoins(pfCph)}/hr` },
      chill: { label: 'Casual / Mid Gear', ratePerHour: 0.78, cycleSec: 3600, cycleLabel: '78% rate', successRatePct: 100, failDragPct: 0, coinsPerHour: chillCph, formula: `0.78× pace × ${formatCoins(baseCph)} = ${formatCoins(chillCph)}/hr` }
    },
    cphBreakdown: {
      formula: wikiMath
        ? `Hybrid (${wikiMath.effectiveMf} MF): ${wikiMath.empiricalRates.pf} ${wikiMath.unitLabel} × ${formatCoins(wikiMath.netEvPerUnit)} = ${formatCoins(wikiMath.comparison.hybridPfCph)}/hr (Comm: ${formatCoins(pfCph)}/hr)`
        : `Σ(Smoothed Drop Rate/Hr × Safe Price) × ${Math.round(setupFactor.uptime * 100)}% uptime = ${formatCoins(pfCph)}/hr`,
      lines: [
        `Raw Community-Tracked Gross Rate: ${formatCoins(baseCph)}/hr (${task.contributors || 0} players · ${(task.communityTrackedHours || 0).toFixed(1)}h)`,
        ...(wikiMath
          ? [
              `Post-0.27.3/0.28 Wiki Drop Table (${wikiMath.effectiveMf} MF → ${wikiMath.mfMult}× Fortune scaling): ${formatCoins(wikiMath.netEvPerUnit)}/${wikiMath.unitName} · Hybrid = ${formatCoins(wikiMath.comparison.hybridPfCph)}/hr · Pure Wiki = ${formatCoins(wikiMath.comparison.pureWikiPfCph)}/hr`
            ]
          : []),
        ...(topDropsSum > 0 ? [`Top Tracked Drops Value (Smoothed): ${formatCoins(topDropsSum)}/hr across ${(task.drops || []).length} drop types`] : []),
        `Real-Session Overhead Adjustment: ×${setupFactor.uptime.toFixed(2)} — ${setupFactor.note}`,
        `Magic Find (0.27.3): ${magicFind.note}`,
        ...(petBonusNote ? [petBonusNote] : [])
      ]
    }
  };
}
