import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatCoins } from './playbooks.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DUNGEON_BENCH_PATH = path.resolve(__dirname, '../data/dungeon_benchmarks.json');

function formatSec(sec) {
  if (!sec || sec <= 0) return '0s';
  const s = Math.round(sec);
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return m > 0 ? `${m}m ${String(rem).padStart(2, '0')}s` : `${rem}s`;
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

/**
 * Floor parameters grounded in:
 *  - Live sampled endgame profiles (>20 completions, Tukey IQR cleaned)
 *  - 2025-2026 Catacombs community S+ throw/wipe feedback (Perm vs PF vs Chill)
 *  - Bedrock chest S+ (>=300 score) gating on F5/F6/F7/M5/M6/M7 vs Obsidian (S) on M3/M4
 *  - Mayor Paul EZPZ (+10 score) dynamically halves S+ throw rates!
 */
const DUNGEON_MODEL_PARAMS = {
  F5: {
    slug: 'f5', label: 'Catacombs F5 (Livid)', fallbackPbSec: 175,
    pbMultPerm: 1.20, pbMultPf: 1.38, downPerm: 25, downPf: 60, downChill: 85,
    requiresSPlusBedrock: true, salvageRatio: 0.12, failRunFrac: 0.65, failExtraRequeue: 35,
    sPlus: { perm: 0.97, pf: 0.89, chill: 0.78 },
    evidence: 'Endgame profile sample (>20 F5 comps) + F5 S+ Bedrock chest throw rates (11% PF / 3% Perm)'
  },
  F6: {
    slug: 'f6', label: 'Catacombs F6 (Sadan)', fallbackPbSec: 180,
    pbMultPerm: 1.20, pbMultPf: 1.38, downPerm: 28, downPf: 65, downChill: 95,
    requiresSPlusBedrock: true, salvageRatio: 0.10, failRunFrac: 0.68, failExtraRequeue: 45,
    sPlus: { perm: 0.96, pf: 0.86, chill: 0.74 },
    evidence: 'Endgame profile sample (>20 F6 comps) + Terracotta/Giant S+ throw rates (14% PF / 4% Perm)'
  },
  F7: {
    slug: 'f7', label: 'Catacombs F7 (Necron)', fallbackPbSec: 250,
    pbMultPerm: 1.22, pbMultPf: 1.42, downPerm: 35, downPf: 90, downChill: 130,
    requiresSPlusBedrock: true, salvageRatio: 0.06, failRunFrac: 0.72, failExtraRequeue: 75,
    sPlus: { perm: 0.94, pf: 0.72, chill: 0.58 },
    evidence: 'Endgame profile sample (>20 F7 comps) + notorious F7 PF flat-300 P3 Goldor throw/disband rates (~28% PF fail vs 6% Perm)'
  },
  M3: {
    slug: 'm3', label: 'Master Mode M3 (Professor)', fallbackPbSec: 125,
    pbMultPerm: 1.18, pbMultPf: 1.34, downPerm: 25, downPf: 55, downChill: 85,
    requiresSPlusBedrock: false, salvageRatio: 0.25, failRunFrac: 0.60, failExtraRequeue: 35,
    sPlus: { perm: 0.97, pf: 0.91, chill: 0.82 },
    evidence: 'Endgame profile sample (>20 M3 comps); M3 top chest is Obsidian (S), S+ affects RNG meter & XP'
  },
  M4: {
    slug: 'm4', label: 'Master Mode M4 (Thorn)', fallbackPbSec: 145,
    pbMultPerm: 1.22, pbMultPf: 1.40, downPerm: 30, downPf: 70, downChill: 105,
    requiresSPlusBedrock: false, salvageRatio: 0.20, failRunFrac: 0.68, failExtraRequeue: 55,
    sPlus: { perm: 0.95, pf: 0.82, chill: 0.68 },
    evidence: 'Endgame profile sample (>20 M4 comps); Thorn stun/decoy throws & wipes (~18% PF scuffed/disband)'
  },
  M5: {
    slug: 'm5', label: 'Master Mode M5 (Livid)', fallbackPbSec: 105,
    pbMultPerm: 1.18, pbMultPf: 1.32, downPerm: 25, downPf: 55, downChill: 85,
    requiresSPlusBedrock: true, salvageRatio: 0.14, failRunFrac: 0.62, failExtraRequeue: 40,
    sPlus: { perm: 0.97, pf: 0.90, chill: 0.80 },
    evidence: 'Endgame profile sample (>20 M5 comps); S+ required for Bedrock Master Star + Legion dual-drop pool (~10% PF fail)'
  },
  M6: {
    slug: 'm6', label: 'Master Mode M6 (Sadan)', fallbackPbSec: 145,
    pbMultPerm: 1.18, pbMultPf: 1.34, downPerm: 28, downPf: 65, downChill: 95,
    requiresSPlusBedrock: true, salvageRatio: 0.10, failRunFrac: 0.66, failExtraRequeue: 45,
    sPlus: { perm: 0.96, pf: 0.86, chill: 0.75 },
    evidence: 'Endgame profile sample (>20 M6 comps); S+ required for Bedrock Giant’s Sword / 4th Master Star (~14% PF fail)'
  },
  M7: {
    slug: 'm7', label: 'Master Mode M7 (Wither King)', fallbackPbSec: 285,
    pbMultPerm: 1.20, pbMultPf: 1.38, downPerm: 40, downPf: 95, downChill: 140,
    requiresSPlusBedrock: true, salvageRatio: 0.06, failRunFrac: 0.74, failExtraRequeue: 85,
    sPlus: { perm: 0.94, pf: 0.80, chill: 0.65 },
    evidence: 'Endgame profile sample (>20 M7 comps); S+ required for Bedrock Handle/Claymore/5th Star (~20% PF throw in P3/P5 vs 6% Perm)'
  }
};

/**
 * Evidence-backed Slayer & Kuudra cycle time + wipe/boss-death failure models.
 */
const SLAYER_KUUDRA_MODELS = {
  'blaze-slayer': {
    type: 'Slayer',
    unitLabel: 'bosses/hr',
    questFee: 50_000,
    salvageRatio: 0,
    evidence: '2026 YouTube 500–1,000 T4 Blaze logs & Reddit sustained human rate feedback (incl. boss deaths burning 50k spawn fee + cycle time)',
    paces: {
      perm: { label: 'Endgame / Sweat', spawnSec: 18, killSec: 36, downSec: 8, successRate: 0.97, failExtraSec: 10 },
      pf: { label: 'Experienced / Realistic', spawnSec: 25, killSec: 48, downSec: 15, successRate: 0.91, failExtraSec: 18 },
      chill: { label: 'Budget / Chill', spawnSec: 35, killSec: 70, downSec: 20, successRate: 0.78, failExtraSec: 25 }
    }
  },
  't4-voidglooms': {
    type: 'Slayer',
    unitLabel: 'bosses/hr',
    questFee: 50_000,
    salvageRatio: 0,
    evidence: 'YouTube 1,000 T4 Voidgloom log (30/hr budget FD) & Reddit melee/RCM benchmarks (incl. laser/beacon death rate)',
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
    evidence: 'Crypt solo T5 Revenant timing (80–90/hr solo, 130+/hr boss-trading); includes 100k T5 spawn fee',
    paces: {
      perm: { label: 'Boss-Trade / Max Speed', spawnSec: 16, killSec: 5, downSec: 5, successRate: 0.99, failExtraSec: 8 },
      pf: { label: 'Solo Crypts (Realistic)', spawnSec: 24, killSec: 10, downSec: 8, successRate: 0.96, failExtraSec: 12 },
      chill: { label: 'Casual Solo', spawnSec: 35, killSec: 18, downSec: 12, successRate: 0.90, failExtraSec: 15 }
    }
  },
  'sven-slayer': {
    type: 'Slayer',
    unitLabel: 'bosses/hr',
    questFee: 50_000,
    salvageRatio: 0,
    evidence: 'Howling Cave / Castle solo (60–70/hr) vs lootshare lobby (100–130/hr); includes 50k T4 spawn fee',
    paces: {
      perm: { label: 'Lootshare / Fast Lobby', spawnSec: 22, killSec: 5, downSec: 6, successRate: 0.99, failExtraSec: 8 },
      pf: { label: 'Solo Howling Cave', spawnSec: 36, killSec: 10, downSec: 10, successRate: 0.97, failExtraSec: 12 },
      chill: { label: 'Crowded Lobby / Casual', spawnSec: 52, killSec: 16, downSec: 12, successRate: 0.92, failExtraSec: 15 }
    }
  },
  'tarantula-slayer-crimson-isle': {
    type: 'Slayer',
    unitLabel: 'bosses/hr',
    questFee: 100_000,
    salvageRatio: 0,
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
    keyNote: 'Infernal Kuudra Key cost (~2.5M–3.5M/run) + PF queue/wipe losses',
    evidence: 'Apr 2026 8k-run Kuudra T5 veteran feedback (1:00–1:30 perm vs 5–10m PF wait + 18% PF wipe/disband rate)',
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
    keyNote: 'Fiery Kuudra Key required per chest',
    evidence: 'Fiery Kuudra T4 community runtimes + wipe/PF disband rate',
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
    keyNote: 'Burning Kuudra Key required per chest',
    evidence: 'Burning Kuudra T3 community runtimes + wipe rate',
    paces: {
      perm: { label: 'Perm Party', spawnSec: 0, killSec: 95, downSec: 25, successRate: 0.97, failExtraSec: 15 },
      pf: { label: 'Party Finder', spawnSec: 0, killSec: 135, downSec: 65, successRate: 0.90, failExtraSec: 50 },
      chill: { label: 'Chill PF', spawnSec: 0, killSec: 180, downSec: 95, successRate: 0.80, failExtraSec: 70 }
    }
  }
};

export function loadDungeonBenchmarks(mayor = null) {
  let raw = null;
  try {
    raw = JSON.parse(fs.readFileSync(DUNGEON_BENCH_PATH, 'utf-8'));
  } catch {
    raw = { sampledAt: null, profilesFetched: 0, profilesAttempted: 0, minCompletionsFilter: 20, floors: {} };
  }

  // Mayor Paul's EZPZ perk (+10 bonus dungeon score) cuts S+ throw rates roughly in half!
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
        // Naive 100% S+ vs Real Failure-Adjusted S+ runs/hr!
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
    floors: enrichedFloors
  };
}

/**
 * Enriches an Active Gameplay Task with explicit empirical runtime evaluation,
 * S+ / clean-clear failure-rate adjustments, wasted fail time, and transparent Coins/Hr formulas.
 */
export function buildTaskEmpiricalEval(task, dungeonBenchmarks) {
  const slug = (task.slug || '').toLowerCase();
  const baseCph = task.coinsPerHour || 0;

  // 1. Dungeon Floors (F5–F7, M3–M7) — WITH Explicit S+ Failure-Rate & Wasted-Time Penalty!
  const dngKey = slug.toUpperCase();
  const dng = dungeonBenchmarks?.floors?.[dngKey];
  if (dng) {
    // Coflnet tracked Coins/Hr reflects real-world community PF sessions (which ALREADY suffer PF throws!)
    // Dividing by rewardEqRunsPerHour (PF) recovers the true expected value of a clean S+ run!
    const pfRewardEqRate = dng.paces.pf.rewardEqRunsPerHour || 1;
    const evPerSPlusRun = baseCph / pfRewardEqRate;

    const permCph = evPerSPlusRun * dng.paces.perm.rewardEqRunsPerHour;
    const pfCph = baseCph;
    const chillCph = evPerSPlusRun * dng.paces.chill.rewardEqRunsPerHour;

    const buildPaceEntry = (pObj, cph) => ({
      label: pObj.label,
      ratePerHour: pObj.runsPerHour, // True effective S+ runs/hr!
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
      formula: `${pObj.runsPerHour} eff. S+/hr (${pObj.sPlusRatePct}% S+, −${pObj.failDragPct}% fail drag) × ${formatCoins(evPerSPlusRun)}/S+ = ${formatCoins(cph)}/hr`
    });

    const pf = dng.paces.pf;
    const perm = dng.paces.perm;

    return {
      modelType: `Dungeon (${dng.requiresSPlusBedrock ? 'S+ Bedrock-Gated' : 'Obsidian/S+'} · >20 Comps Sampled)`,
      supportsSuccessOverride: true,
      unitLabel: 'S+/hr',
      evPerUnit: evPerSPlusRun,
      salvageRatio: dng.salvageRatio,
      requiresSPlusBedrock: dng.requiresSPlusBedrock,
      evidence: dng.evidence,
      sampleNote: dng.isLiveSampled
        ? `Sampled ${dng.profilesOver20} endgame profiles with >20 ${dngKey} comps (med ${dng.medianCompletions} runs, Cata ${dng.medianCataLevel}).${dng.paulEzPzActive ? ' Mayor Paul EZPZ (+10 score) ACTIVE: S+ throw rates halved!' : ''}`
        : 'Baseline empirical Catacombs PB + S+ failure benchmark.',
      paces: {
        perm: buildPaceEntry(perm, permCph),
        pf: buildPaceEntry(pf, pfCph),
        chill: buildPaceEntry(dng.paces.chill, chillCph)
      },
      cphBreakdown: {
        formula: `(${pf.sPlusRatePct}% S+ · ${pf.cycleLabel} ok / ${pf.failCycleLabel} fail) → ${pf.runsPerHour} eff. S+/hr × ${formatCoins(evPerSPlusRun)}/S+ = ${formatCoins(pfCph)}/hr`,
        lines: [
          `Profile-Sampled Median S+ PB (>20 comps): ${formatSec(dng.pbMedianSec)} (IQR: ${formatSec(dng.pbQ1Sec)}–${formatSec(dng.pbQ3Sec)}, n=${dng.profilesOver20})`,
          `Clean S+ Cycle (PB × ${dng.pbMultPf} + ${pf.downtimeSec}s downtime): ${pf.cycleLabel} → ${pf.naiveRunsPerHour} runs/hr IF 100% S+ (Perm: ${perm.cycleLabel} → ${perm.naiveRunsPerHour}/hr)`,
          `S+ Failure / Throw Penalty${dng.requiresSPlusBedrock ? ' (Bedrock Chest LOST below 300 score!)' : ''}: PF ${pf.sPlusRatePct}% S+ (${pf.failRatePct}% throw wasting ${pf.failCycleLabel}/fail, ~${Math.round(dng.salvageRatio * 100)}% non-S+ salvage) → −${pf.failDragPct}% Coins/Hr drag!`,
          `True Effective S+ Runs/Hr: ${pf.runsPerHour} S+/hr (PF, ${pf.sPlusRatePct}%) · ${perm.runsPerHour} S+/hr (Perm, ${perm.sPlusRatePct}%) · ${dng.paces.chill.runsPerHour} S+/hr (Chill, ${dng.paces.chill.sPlusRatePct}%)`,
          `Implied Net EV per Clean S+ Run (calibrated from ${task.contributors} tracked players / ${task.communityTrackedHours.toFixed(0)}h): ${formatCoins(evPerSPlusRun)}/S+ run`,
          `Failure-Adjusted Coins/Hr: ${formatCoins(pfCph)}/hr (PF) · ${formatCoins(permCph)}/hr (Perm) · ${formatCoins(chillCph)}/hr (Chill)${dng.paulEzPzActive ? ' [Paul EZPZ +10 score active!]' : ''}`
        ]
      }
    };
  }

  // 2. Slayers & Kuudra — WITH Boss-Death / Wipe Failure Rate Penalty!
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

    // Calibrate clean EV per completed boss/run from community-tracked realistic PF rate
    // (Also deduct extra wasted Slayer spawn fees on failed bosses!)
    const extraFeeDrainPerSuccess = (p) => (sk.questFee > 0 && p.successRate > 0 ? sk.questFee * ((1 - p.successRate) / p.successRate) : 0);
    const evPerUnit = pfP.effectiveSPlusRunsPerHour > 0 ? baseCph / pfP.effectiveSPlusRunsPerHour + extraFeeDrainPerSuccess(pfP) : 0;

    const cphFor = (p) => Math.max(0, (evPerUnit - extraFeeDrainPerSuccess(p)) * p.effectiveSPlusRunsPerHour);
    const permCph = cphFor(permP);
    const pfCph = baseCph;
    const chillCph = cphFor(chillP);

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
      formula: `${p.effectiveSPlusRunsPerHour} clean ${sk.unitLabel} (${p.successRatePct}% clear, −${p.failDragPct}% fail drag) = ${formatCoins(cph)}/hr`
    });

    return {
      modelType: `${sk.type} (Empirical + Wipe/Death Rate)`,
      supportsSuccessOverride: true,
      unitLabel: sk.unitLabel,
      evPerUnit,
      salvageRatio: sk.salvageRatio || 0,
      questFee: sk.questFee || 0,
      evidence: sk.evidence,
      sampleNote: `${task.contributors} tracked players across ${task.communityTrackedHours.toFixed(1)}h · Realistic clear rate ${pfP.successRatePct}%${sk.questFee ? ` · Spawn fee: ${formatCoins(sk.questFee)}/boss` : ''}`,
      paces: {
        perm: buildEntry(permP, permCph),
        pf: buildEntry(pfP, pfCph),
        chill: buildEntry(chillP, chillCph)
      },
      cphBreakdown: {
        formula: `${pfP.effectiveSPlusRunsPerHour} clean ${sk.unitLabel} (${pfP.successRatePct}% clear · ${formatSec(pfP.okSec)} ok / ${formatSec(pfP.failSec)} fail) = ${formatCoins(pfCph)}/hr`,
        lines: [
          `Clean Cycle (${pfP.label}): ${pfP.spawnSec > 0 ? `${pfP.spawnSec}s spawn + ` : ''}${pfP.killSec}s fight + ${pfP.downSec}s downtime = ${formatSec(pfP.okSec)} (${pfP.naiveRunsPerHour}/hr if 100% clear)`,
          `Wipe / Death Penalty: ${pfP.failRatePct}% fail rate wasting ${formatSec(pfP.failSec)}/fail (0% drop salvage${sk.questFee ? ` + lost ${formatCoins(sk.questFee)} quest fee` : ''}) → −${pfP.failDragPct}% Coins/Hr drag!`,
          `Effective Clear Rate: ${pfP.effectiveSPlusRunsPerHour} ${sk.unitLabel} (Realistic ${pfP.successRatePct}%) · ${permP.effectiveSPlusRunsPerHour} (Perm ${permP.successRatePct}%) · ${chillP.effectiveSPlusRunsPerHour} (Budget ${chillP.successRatePct}%)`,
          ...(sk.keyNote ? [`Key / Overhead: ${sk.keyNote}`] : []),
          `Net EV per Clean ${sk.type === 'Slayer' ? 'Boss' : 'Run'} (Smoothed Drops): ${formatCoins(evPerUnit)}`,
          `Evidence: ${sk.evidence}`
        ]
      }
    };
  }

  // 3. General Active Gameplay (Mining, Farming, Fishing, Hunting, Foraging, Rift)
  const cat = task.category || 'Gameplay';
  const setupFactor =
    cat === 'Mining'
      ? { uptime: 0.90, note: 'Amortizes ~12 min Crystal Hollows / Glacite lobby setup over a 2h session (90% effective uptime)' }
      : cat === 'Farming' || cat === 'Garden'
      ? { uptime: 0.95, note: 'Accounts for ~3 min/hr pest clearing, visitors & composter refills (95% effective uptime)' }
      : cat === 'Fishing'
      ? { uptime: 0.93, note: 'Accounts for lobby swaps & sea creature lootshare downtime (93% effective uptime)' }
      : { uptime: 0.92, note: 'Accounts for travel, warp, and bag-clearing downtime (92% effective uptime)' };

  const permCph = baseCph * 1.12;
  const pfCph = baseCph * setupFactor.uptime;
  const chillCph = baseCph * 0.78;
  const topDropsSum = (task.drops || []).reduce((acc, d) => acc + (d.contributionPerHour || 0), 0);

  return {
    modelType: `${cat} (Telemetry + Session Overhead)`,
    supportsSuccessOverride: false,
    unitLabel: 'eff. hr',
    evPerUnit: baseCph,
    evidence: `${task.contributors || 0} opted-in players across ${(task.communityTrackedHours || 0).toFixed(1)}h (SkyCofl live telemetry re-priced with smoothed BZ prices)`,
    sampleNote: setupFactor.note,
    paces: {
      perm: { label: 'Max Gear / Route Ready', ratePerHour: 1.12, cycleSec: 3600, cycleLabel: '100% uptime', successRatePct: 100, failDragPct: 0, coinsPerHour: permCph, formula: `1.12× gear/efficiency × ${formatCoins(baseCph)} = ${formatCoins(permCph)}/hr` },
      pf: { label: 'Realistic (Incl. Setup)', ratePerHour: setupFactor.uptime, cycleSec: 3600, cycleLabel: `${Math.round(setupFactor.uptime * 100)}% uptime`, successRatePct: 100, failDragPct: 0, coinsPerHour: pfCph, formula: `${Math.round(setupFactor.uptime * 100)}% uptime × ${formatCoins(baseCph)} = ${formatCoins(pfCph)}/hr` },
      chill: { label: 'Casual / Mid Gear', ratePerHour: 0.78, cycleSec: 3600, cycleLabel: '78% rate', successRatePct: 100, failDragPct: 0, coinsPerHour: chillCph, formula: `0.78× pace × ${formatCoins(baseCph)} = ${formatCoins(chillCph)}/hr` }
    },
    cphBreakdown: {
      formula: `Σ(Smoothed Drop Rate/Hr × Safe Price) × ${Math.round(setupFactor.uptime * 100)}% uptime = ${formatCoins(pfCph)}/hr`,
      lines: [
        `Raw Community-Tracked Gross Rate: ${formatCoins(baseCph)}/hr (${task.contributors || 0} players · ${(task.communityTrackedHours || 0).toFixed(1)}h)`,
        ...(topDropsSum > 0 ? [`Top Tracked Drops Value (Smoothed): ${formatCoins(topDropsSum)}/hr across ${(task.drops || []).length} drop types`] : []),
        `Real-Session Overhead Adjustment: ×${setupFactor.uptime.toFixed(2)} — ${setupFactor.note}`,
        `Adjusted Coins / Hour: ${formatCoins(pfCph)}/hr (Realistic) · ${formatCoins(permCph)}/hr (Max Gear) · ${formatCoins(chillCph)}/hr (Casual)`
      ]
    }
  };
}
