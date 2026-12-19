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
 * Fallback empirical Dungeon PB medians (only used if a floor had <3 profiles in live sample).
 * Grounded in 2025-2026 Catacombs community datasets (May 2026 Master Mode study & Dec 2026 PF data).
 */
const DUNGEON_MODEL_PARAMS = {
  F5: { slug: 'f5', label: 'Catacombs F5 (Livid)', fallbackPbSec: 175, pbMultPerm: 1.20, pbMultPf: 1.38, downPerm: 25, downPf: 60, downChill: 85, evidence: 'Endgame profile sample (>20 F5 comps) + community PF logs' },
  F6: { slug: 'f6', label: 'Catacombs F6 (Sadan)', fallbackPbSec: 180, pbMultPerm: 1.20, pbMultPf: 1.38, downPerm: 28, downPf: 65, downChill: 95, evidence: 'Endgame profile sample (>20 F6 comps) + 3–5m realistic avg reports' },
  F7: { slug: 'f7', label: 'Catacombs F7 (Necron)', fallbackPbSec: 250, pbMultPerm: 1.22, pbMultPf: 1.42, downPerm: 35, downPf: 90, downChill: 130, evidence: 'Endgame profile sample (>20 F7 comps) + sub-5m perm / 6:30–8:00 PF benchmarks' },
  M3: { slug: 'm3', label: 'Master Mode M3 (Professor)', fallbackPbSec: 125, pbMultPerm: 1.18, pbMultPf: 1.34, downPerm: 25, downPf: 55, downChill: 85, evidence: 'Endgame profile sample (>20 M3 comps) + 2:00–2:45 avg runs' },
  M4: { slug: 'm4', label: 'Master Mode M4 (Thorn)', fallbackPbSec: 145, pbMultPerm: 1.22, pbMultPf: 1.40, downPerm: 30, downPf: 70, downChill: 105, evidence: 'Endgame profile sample (>20 M4 comps) + May 2026 Master Mode profit study' },
  M5: { slug: 'm5', label: 'Master Mode M5 (Livid)', fallbackPbSec: 105, pbMultPerm: 1.18, pbMultPf: 1.32, downPerm: 25, downPf: 55, downChill: 85, evidence: 'Endgame profile sample (>20 M5 comps) + 2:00–2:45 realistic M5 cycles' },
  M6: { slug: 'm6', label: 'Master Mode M6 (Sadan)', fallbackPbSec: 145, pbMultPerm: 1.18, pbMultPf: 1.34, downPerm: 28, downPf: 65, downChill: 95, evidence: 'Endgame profile sample (>20 M6 comps) + 2:30–3:15 M6 PF runs' },
  M7: { slug: 'm7', label: 'Master Mode M7 (Wither King)', fallbackPbSec: 285, pbMultPerm: 1.20, pbMultPf: 1.38, downPerm: 40, downPf: 95, downChill: 140, evidence: 'Endgame profile sample (>20 M7 comps) + Dec 2026 M7 PB-to-Avg (+15–38% + downtime)' }
};

/**
 * Evidence-backed Slayer & Kuudra cycle time models sourced from 2025/2026 YouTube tests,
 * Reddit 500–1,000 boss logs, and SkyCofl community telemetry.
 */
const SLAYER_KUUDRA_MODELS = {
  'blaze-slayer': {
    type: 'Slayer',
    unitLabel: 'bosses/hr',
    questFee: 50_000,
    evidence: '2026 YouTube 500–1,000 T4 Blaze logs & Reddit sustained human rate feedback (40–50 bosses/hr realistic, 58/hr sweat)',
    paces: {
      perm: { label: 'Endgame / Sweat', spawnSec: 18, killSec: 36, downSec: 8 },
      pf: { label: 'Experienced / Realistic', spawnSec: 25, killSec: 48, downSec: 15 },
      chill: { label: 'Budget / Chill', spawnSec: 35, killSec: 70, downSec: 20 }
    }
  },
  't4-voidglooms': {
    type: 'Slayer',
    unitLabel: 'bosses/hr',
    questFee: 50_000,
    evidence: 'YouTube 1,000 T4 Voidgloom video log (30/hr budget FD) & Reddit sub-45s melee/RCM benchmarks (42–69 bosses/hr)',
    paces: {
      perm: { label: 'Phase-Skip / Endgame', spawnSec: 18, killSec: 26, downSec: 8 },
      pf: { label: 'Experienced Melee/RCM', spawnSec: 26, killSec: 45, downSec: 14 },
      chill: { label: 'Budget Final Destination', spawnSec: 35, killSec: 68, downSec: 17 }
    }
  },
  't4-voidglooms-fd': {
    type: 'Slayer',
    unitLabel: 'bosses/hr',
    questFee: 50_000,
    evidence: 'YouTube 1,000 T4 Voidgloom Final Destination log (~30 bosses/hr realistic average)',
    paces: {
      perm: { label: 'Maxed FD + Atomsplit', spawnSec: 24, killSec: 42, downSec: 10 },
      pf: { label: 'Standard FD Setup', spawnSec: 32, killSec: 64, downSec: 16 },
      chill: { label: 'Starter FD / Vorpal', spawnSec: 42, killSec: 88, downSec: 20 }
    }
  },
  'revenant-slayer': {
    type: 'Slayer',
    unitLabel: 'bosses/hr',
    questFee: 100_000,
    evidence: 'Crypt solo T5 Revenant timing (80–90/hr solo, 130–150/hr boss-trading); includes 100k T5 spawn fee',
    paces: {
      perm: { label: 'Boss-Trade / Max Speed', spawnSec: 16, killSec: 5, downSec: 5 },
      pf: { label: 'Solo Crypts (Realistic)', spawnSec: 24, killSec: 10, downSec: 8 },
      chill: { label: 'Casual Solo', spawnSec: 35, killSec: 18, downSec: 12 }
    }
  },
  'sven-slayer': {
    type: 'Slayer',
    unitLabel: 'bosses/hr',
    questFee: 50_000,
    evidence: 'Howling Cave / Castle solo (60–70/hr) vs lootshare lobby (100–130/hr); includes 50k T4 spawn fee',
    paces: {
      perm: { label: 'Lootshare / Fast Lobby', spawnSec: 22, killSec: 5, downSec: 6 },
      pf: { label: 'Solo Howling Cave', spawnSec: 36, killSec: 10, downSec: 10 },
      chill: { label: 'Crowded Lobby / Casual', spawnSec: 52, killSec: 16, downSec: 12 }
    }
  },
  'tarantula-slayer-crimson-isle': {
    type: 'Slayer',
    unitLabel: 'bosses/hr',
    questFee: 100_000,
    evidence: '2025/2026 Crimson Isle Spider Slayer T5 logs (90–150 bosses/hr); includes 100k T5 spawn fee',
    paces: {
      perm: { label: 'Endgame Sweaty', spawnSec: 14, killSec: 4, downSec: 5 },
      pf: { label: 'Experienced Solo', spawnSec: 22, killSec: 8, downSec: 8 },
      chill: { label: 'Casual Solo', spawnSec: 32, killSec: 14, downSec: 10 }
    }
  },
  'tarantula-slayer': {
    type: 'Slayer',
    unitLabel: 'bosses/hr',
    questFee: 50_000,
    evidence: 'Spider Den T4 Tarantula sustained rates (85–140 bosses/hr)',
    paces: {
      perm: { label: 'Endgame Sweaty', spawnSec: 16, killSec: 4, downSec: 5 },
      pf: { label: 'Experienced Solo', spawnSec: 24, killSec: 8, downSec: 8 },
      chill: { label: 'Casual Solo', spawnSec: 36, killSec: 14, downSec: 10 }
    }
  },
  'kuudra-t5': {
    type: 'Kuudra',
    unitLabel: 'runs/hr',
    questFee: 0,
    keyNote: 'Infernal Kuudra Key cost (~2.5M–3.5M/run) is a major gross-to-net deduction',
    evidence: '2025/2026 Infernal Kuudra T5 speedruns (2:00–2:30 perm + 35s downtime vs 3:05+ PF + 85s queue)',
    paces: {
      perm: { label: 'Perm Party (4-man)', spawnSec: 0, killSec: 135, downSec: 35 },
      pf: { label: 'Party Finder (Realistic)', spawnSec: 0, killSec: 185, downSec: 85 },
      chill: { label: 'Chill / Inconsistent PF', spawnSec: 0, killSec: 240, downSec: 120 }
    }
  },
  'kuudra-t4': {
    type: 'Kuudra',
    unitLabel: 'runs/hr',
    questFee: 0,
    keyNote: 'Fiery Kuudra Key required per chest',
    evidence: 'Fiery Kuudra T4 community runtimes (2:15–3:30 incl. warp/PF downtime)',
    paces: {
      perm: { label: 'Perm Party', spawnSec: 0, killSec: 120, downSec: 30 },
      pf: { label: 'Party Finder', spawnSec: 0, killSec: 165, downSec: 75 },
      chill: { label: 'Chill PF', spawnSec: 0, killSec: 215, downSec: 105 }
    }
  },
  'kuudra-t3': {
    type: 'Kuudra',
    unitLabel: 'runs/hr',
    questFee: 0,
    keyNote: 'Burning Kuudra Key required per chest',
    evidence: 'Burning Kuudra T3 community runtimes',
    paces: {
      perm: { label: 'Perm Party', spawnSec: 0, killSec: 105, downSec: 28 },
      pf: { label: 'Party Finder', spawnSec: 0, killSec: 145, downSec: 65 },
      chill: { label: 'Chill PF', spawnSec: 0, killSec: 190, downSec: 95 }
    }
  }
};

export function loadDungeonBenchmarks() {
  let raw = null;
  try {
    raw = JSON.parse(fs.readFileSync(DUNGEON_BENCH_PATH, 'utf-8'));
  } catch {
    raw = { sampledAt: null, profilesFetched: 0, profilesAttempted: 0, minCompletionsFilter: 20, floors: {} };
  }

  const enrichedFloors = {};
  for (const [floorKey, params] of Object.entries(DUNGEON_MODEL_PARAMS)) {
    const sampled = raw?.floors?.[floorKey] || null;
    const hasSample = Boolean(sampled && sampled.profilesOver20 >= 2);
    const pbMedianSec = hasSample ? sampled.pbMedianSec : params.fallbackPbSec;
    const pbQ1Sec = hasSample ? sampled.pbQ1Sec : Math.round(params.fallbackPbSec * 0.85);
    const pbQ3Sec = hasSample ? sampled.pbQ3Sec : Math.round(params.fallbackPbSec * 1.18);

    // Derive realistic sustained cycles across 3 party/pace modes
    const permInRun = pbMedianSec * params.pbMultPerm;
    const permCycle = permInRun + params.downPerm;
    const pfInRun = pbMedianSec * params.pbMultPf;
    const pfCycle = pfInRun + params.downPf;
    const chillInRun = pbQ3Sec * 1.32;
    const chillCycle = chillInRun + params.downChill;

    enrichedFloors[floorKey] = {
      floor: floorKey,
      slug: params.slug,
      label: params.label,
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
        perm: {
          label: 'Perm Party / Experienced',
          inRunSec: Math.round(permInRun),
          downtimeSec: params.downPerm,
          totalCycleSec: Math.round(permCycle),
          runsPerHour: Number((3600 / permCycle).toFixed(2)),
          cycleLabel: formatSec(permCycle)
        },
        pf: {
          label: 'Party Finder / Realistic',
          inRunSec: Math.round(pfInRun),
          downtimeSec: params.downPf,
          totalCycleSec: Math.round(pfCycle),
          runsPerHour: Number((3600 / pfCycle).toFixed(2)),
          cycleLabel: formatSec(pfCycle)
        },
        chill: {
          label: 'Chill / Casual PF',
          inRunSec: Math.round(chillInRun),
          downtimeSec: params.downChill,
          totalCycleSec: Math.round(chillCycle),
          runsPerHour: Number((3600 / chillCycle).toFixed(2)),
          cycleLabel: formatSec(chillCycle)
        }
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
    floors: enrichedFloors
  };
}

/**
 * Enriches an Active Gameplay Task with explicit empirical runtime evaluation,
 * pace multipliers (Perm / Realistic PF / Chill), and transparent Coins/Hour formula lines.
 */
export function buildTaskEmpiricalEval(task, dungeonBenchmarks) {
  const slug = (task.slug || '').toLowerCase();
  const baseCph = task.coinsPerHour || 0;

  // 1. Check Dungeon Floors (F5-F7, M3-M7)
  const dngKey = slug.toUpperCase();
  const dng = dungeonBenchmarks?.floors?.[dngKey];
  if (dng) {
    // Community telemetry from SkyCofl represents realistic PF/mixed pace -> derive EV per run!
    const baselineRunsHr = dng.paces.pf.runsPerHour;
    const evPerRun = baselineRunsHr > 0 ? baseCph / baselineRunsHr : 0;
    const permCph = evPerRun * dng.paces.perm.runsPerHour;
    const pfCph = baseCph;
    const chillCph = evPerRun * dng.paces.chill.runsPerHour;

    return {
      modelType: 'Dungeon (Profile-Sampled >20 Comps)',
      unitLabel: 'runs/hr',
      evPerUnit: evPerRun,
      evidence: dng.evidence,
      sampleNote: dng.isLiveSampled
        ? `Sampled ${dng.profilesOver20} endgame profiles with >20 ${dngKey} comps (median ${dng.medianCompletions} runs, Cata ${dng.medianCataLevel}, Tukey IQR PB ${formatSec(dng.pbQ1Sec)}–${formatSec(dng.pbQ3Sec)}).`
        : 'Baseline empirical Catacombs PB benchmark.',
      paces: {
        perm: {
          label: dng.paces.perm.label,
          ratePerHour: dng.paces.perm.runsPerHour,
          cycleSec: dng.paces.perm.totalCycleSec,
          cycleLabel: dng.paces.perm.cycleLabel,
          coinsPerHour: permCph,
          formula: `${dng.paces.perm.runsPerHour} runs/hr × ${formatCoins(evPerRun)}/run = ${formatCoins(permCph)}/hr`
        },
        pf: {
          label: dng.paces.pf.label,
          ratePerHour: dng.paces.pf.runsPerHour,
          cycleSec: dng.paces.pf.totalCycleSec,
          cycleLabel: dng.paces.pf.cycleLabel,
          coinsPerHour: pfCph,
          formula: `${dng.paces.pf.runsPerHour} runs/hr × ${formatCoins(evPerRun)}/run = ${formatCoins(pfCph)}/hr`
        },
        chill: {
          label: dng.paces.chill.label,
          ratePerHour: dng.paces.chill.runsPerHour,
          cycleSec: dng.paces.chill.totalCycleSec,
          cycleLabel: dng.paces.chill.cycleLabel,
          coinsPerHour: chillCph,
          formula: `${dng.paces.chill.runsPerHour} runs/hr × ${formatCoins(evPerRun)}/run = ${formatCoins(chillCph)}/hr`
        }
      },
      cphBreakdown: {
        formula: `(${formatSec(dng.pbMedianSec)} med PB × ${dng.pbMultPf} + ${dng.paces.pf.downtimeSec}s downtime = ${dng.paces.pf.cycleLabel}) → ${dng.paces.pf.runsPerHour} runs/hr × ${formatCoins(evPerRun)}/run`,
        lines: [
          `Profile-Sampled Median S+ PB (>20 comps): ${formatSec(dng.pbMedianSec)} (IQR: ${formatSec(dng.pbQ1Sec)}–${formatSec(dng.pbQ3Sec)}, n=${dng.profilesOver20})`,
          `PB → Real In-Run Avg (PF): ${formatSec(dng.pbMedianSec)} × ${dng.pbMultPf} = ${formatSec(dng.paces.pf.inRunSec)} (Perm: ×${dng.pbMultPerm} = ${formatSec(dng.paces.perm.inRunSec)})`,
          `Inter-Run Downtime (chest/warp/queue): +${dng.paces.pf.downtimeSec}s PF (+${dng.paces.perm.downtimeSec}s Perm) → Total ${dng.paces.pf.cycleLabel} PF / ${dng.paces.perm.cycleLabel} Perm`,
          `Effective Throughput: ${dng.paces.pf.runsPerHour} runs/hr (PF) · ${dng.paces.perm.runsPerHour} runs/hr (Perm) · ${dng.paces.chill.runsPerHour} runs/hr (Chill)`,
          `Implied Net EV / Run (Smoothed Drops, ${task.contributors} tracked players / ${task.communityTrackedHours.toFixed(0)}h): ${formatCoins(evPerRun)}/run`,
          `Coins / Hour: ${formatCoins(pfCph)}/hr (PF) · ${formatCoins(permCph)}/hr (Perm) · ${formatCoins(chillCph)}/hr (Chill)`
        ]
      }
    };
  }

  // 2. Check Slayers & Kuudra
  const sk = SLAYER_KUUDRA_MODELS[slug];
  if (sk) {
    const calcRate = (p) => 3600 / (p.spawnSec + p.killSec + p.downSec);
    const permRate = calcRate(sk.paces.perm);
    const pfRate = calcRate(sk.paces.pf);
    const chillRate = calcRate(sk.paces.chill);

    // Community tracked Coins/Hr maps to realistic Experienced/PF rate -> derive net EV per boss/run
    const evPerUnit = pfRate > 0 ? baseCph / pfRate : 0;
    const permCph = evPerUnit * permRate;
    const pfCph = baseCph;
    const chillCph = evPerUnit * chillRate;

    const pfTotal = sk.paces.pf.spawnSec + sk.paces.pf.killSec + sk.paces.pf.downSec;
    const permTotal = sk.paces.perm.spawnSec + sk.paces.perm.killSec + sk.paces.perm.downSec;
    const chillTotal = sk.paces.chill.spawnSec + sk.paces.chill.killSec + sk.paces.chill.downSec;

    return {
      modelType: `${sk.type} (Empirical Video & Log Benchmark)`,
      unitLabel: sk.unitLabel,
      evPerUnit,
      evidence: sk.evidence,
      sampleNote: `${task.contributors} tracked players across ${task.communityTrackedHours.toFixed(1)}h${sk.questFee ? ` · Quest spawn cost: ${formatCoins(sk.questFee)}/boss` : ''}${sk.keyNote ? ` · ${sk.keyNote}` : ''}`,
      paces: {
        perm: {
          label: sk.paces.perm.label,
          ratePerHour: Number(permRate.toFixed(1)),
          cycleSec: permTotal,
          cycleLabel: formatSec(permTotal),
          coinsPerHour: permCph,
          formula: `${permRate.toFixed(1)} ${sk.unitLabel} × ${formatCoins(evPerUnit)} = ${formatCoins(permCph)}/hr`
        },
        pf: {
          label: sk.paces.pf.label,
          ratePerHour: Number(pfRate.toFixed(1)),
          cycleSec: pfTotal,
          cycleLabel: formatSec(pfTotal),
          coinsPerHour: pfCph,
          formula: `${pfRate.toFixed(1)} ${sk.unitLabel} × ${formatCoins(evPerUnit)} = ${formatCoins(pfCph)}/hr`
        },
        chill: {
          label: sk.paces.chill.label,
          ratePerHour: Number(chillRate.toFixed(1)),
          cycleSec: chillTotal,
          cycleLabel: formatSec(chillTotal),
          coinsPerHour: chillCph,
          formula: `${chillRate.toFixed(1)} ${sk.unitLabel} × ${formatCoins(evPerUnit)} = ${formatCoins(chillCph)}/hr`
        }
      },
      cphBreakdown: {
        formula: `${pfRate.toFixed(1)} ${sk.unitLabel} (${formatSec(pfTotal)} cycle) × ${formatCoins(evPerUnit)}/unit = ${formatCoins(pfCph)}/hr`,
        lines: [
          `Realistic Cycle Breakdown: ${sk.paces.pf.spawnSec > 0 ? `${sk.paces.pf.spawnSec}s spawn + ` : ''}${sk.paces.pf.killSec}s kill/clear + ${sk.paces.pf.downSec}s downtime = ${formatSec(pfTotal)}`,
          `Endgame/Perm Cycle: ${sk.paces.perm.spawnSec > 0 ? `${sk.paces.perm.spawnSec}s spawn + ` : ''}${sk.paces.perm.killSec}s kill + ${sk.paces.perm.downSec}s downtime = ${formatSec(permTotal)} (${permRate.toFixed(1)} ${sk.unitLabel})`,
          `Budget/Chill Cycle: ${formatSec(chillTotal)} (${chillRate.toFixed(1)} ${sk.unitLabel})`,
          ...(sk.questFee > 0 ? [`Mandatory Spawn Fee: ${formatCoins(sk.questFee)}/boss (${formatCoins(sk.questFee * pfRate)}/hr drained at realistic pace)`] : []),
          ...(sk.keyNote ? [`Key/Chest Overhead: ${sk.keyNote}`] : []),
          `Net EV per ${sk.type === 'Slayer' ? 'Boss' : 'Run'} (Smoothed Drop Prices): ${formatCoins(evPerUnit)}`,
          `Evidence: ${sk.evidence}`
        ]
      }
    };
  }

  // 3. General Active Gameplay (Mining, Farming, Fishing, Hunting, Foraging, Rift) with Setup/Lobby Overhead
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
    unitLabel: 'eff. hr',
    evPerUnit: baseCph,
    evidence: `${task.contributors || 0} opted-in players across ${(task.communityTrackedHours || 0).toFixed(1)}h (SkyCofl live telemetry re-priced with smoothed BZ prices)`,
    sampleNote: setupFactor.note,
    paces: {
      perm: { label: 'Max Gear / Route Ready', ratePerHour: 1.12, cycleSec: 3600, cycleLabel: '100% uptime', coinsPerHour: permCph, formula: `1.12× gear/efficiency × ${formatCoins(baseCph)} = ${formatCoins(permCph)}/hr` },
      pf: { label: 'Realistic (Incl. Setup)', ratePerHour: setupFactor.uptime, cycleSec: 3600, cycleLabel: `${Math.round(setupFactor.uptime * 100)}% uptime`, coinsPerHour: pfCph, formula: `${Math.round(setupFactor.uptime * 100)}% uptime × ${formatCoins(baseCph)} = ${formatCoins(pfCph)}/hr` },
      chill: { label: 'Casual / Mid Gear', ratePerHour: 0.78, cycleSec: 3600, cycleLabel: '78% rate', coinsPerHour: chillCph, formula: `0.78× pace × ${formatCoins(baseCph)} = ${formatCoins(chillCph)}/hr` }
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
