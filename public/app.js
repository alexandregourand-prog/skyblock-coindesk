/* SkyBlock CoinDesk — Live SSE Client, Statistical Smoothing, Minions $/Day, Empirical Runtimes & Playbooks */

const state = {
  snapshot: null,
  activeTab: 'radar',
  subTab: {
    radar: 'ALL',
    npc: 'reverse',
    'craft-forge': 'craft',
    compound: 'instant',
    'kat-bits': 'bits',
    specialty: 'fusion',
    gameplay: 'ALL',
    minions: 'ALL',
    sources: 'ALL'
  },
  search: '',
  maxPurse: Infinity,
  effort: 'all',
  hideManipulated: true,
  userTaxBase: 0.0125,
  quickForgeLevel: 20,
  forgeSlots: 5,
  fameRankKey: 'PATRON',
  minionSlots: 25,
  minionCfg: {
    fuel: 'lava',
    sellMode: 'best',
    diamondSpreading: true,
    corruptSoil: true,
    berberis: true,
    flycatcher: false,
    mithrilInfusion: false,
    beaconV: false
  },
  paceMode: 'pf', // 'perm' | 'pf' | 'chill'
  datasetMode: 'hybrid', // 'hybrid' | 'wiki' | 'community'
  magicFind: 175, // 0..500 (SkyBlock 0.27.3 hard cap = 500)
  includeSlayerMfBonus: true, // +10 Slayer-specific MF at Slayer Lv.9
  wikiTablesOnly: false, // Filter Active Methods to tasks with verified Wiki drop tables
  experienceLevel: 'experienced', // 'new' | 'intermediate' | 'experienced' | 'veteran'
  customSuccessRate: null, // null = empirical learning-curve auto, or number 0.40..1.00
  includeRngMeter: true,
  includeKismet: true,
  includePetLeveling: false, // Toggle passive 0.28 Pet Growth leveling profit onto Active Methods
  petSetup: 'endgame', // 'early' | 'endgame' | 'diana' | 'reindeer'
  petBoostOverride: 'auto', // 'auto' | 'none' | 'all_skills' | 'cretan' | 'rare' | 'epic' | 'heph_urn'
  includeExpShare: true,
  includePetSideLoot: true, // Toggle side wood/mineshaft/mob loot on Pet Leveling tab
  shardToolFilter: 'all', // 'all' | 'no_pbh' | 'pbh'
  compoundBuyMode: 'order',
  compoundMinDepth: 2,
  compoundAlphaOnly: false,
  chartRange: 'week', // 'week' | 'day' | 'hour'
  treeViewMode: 'optimal', // 'optimal' | 'root'
  activeDrawerRow: null,
  activeItemDetail: null
};

const $ = (id) => document.getElementById(id);

function fmtCoins(n) {
  if (n == null || !Number.isFinite(n)) return '—';
  const sign = n < 0 ? '-' : '';
  const a = Math.abs(n);
  if (a >= 1e9) return `${sign}${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${sign}${(a / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${sign}${(a / 1e3).toFixed(1)}k`;
  return `${sign}${Math.round(a).toLocaleString('en-US')}`;
}

function fmtPct(n) {
  if (n == null || !Number.isFinite(n)) return '—';
  return `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`;
}

function fmtSec(sec) {
  if (!sec || sec <= 0) return '0s';
  const s = Math.round(sec);
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return m > 0 ? `${m}m ${String(rem).padStart(2, '0')}s` : `${rem}s`;
}

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function effectiveBzTax() {
  const isDerpy = Boolean(state.snapshot?.mayor?.isDerpy);
  return state.userTaxBase * (isDerpy ? 2 : 1);
}

function quickForgeReduction(lvl) {
  if (lvl <= 0) return 0;
  if (lvl >= 20) return 0.30;
  return 0.105 + lvl * 0.005;
}

function formatMinutes(min) {
  if (!min || min <= 0) return '<1m';
  const sec = Math.round(min * 60);
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  return `${Math.max(1, m)}m`;
}

function showToast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => t.classList.add('hidden'), 2200);
}

function copyCommand(cmd) {
  navigator.clipboard?.writeText(cmd).then(
    () => showToast(`Copied: ${cmd}`),
    () => showToast(`Command: ${cmd}`)
  );
}

function deltaHtml(pct) {
  if (!pct || Math.abs(pct) < 0.05) return '';
  const cls = pct > 0 ? 'delta-up' : 'delta-down';
  const arrow = pct > 0 ? '▲' : '▼';
  return `<span class="${cls}">${arrow}${Math.abs(pct).toFixed(1)}%</span>`;
}

function smoothingBadgesHtml(priceStats) {
  if (!priceStats) return '';
  const rel = priceStats.reliabilityScore || 0;
  const relCls = rel >= 80 ? 'badge-green' : rel >= 55 ? 'badge-amber' : 'badge-red';
  const capped = priceStats.wasCapped
    ? `<span class="badge badge-gold" title="Spot spike (+${priceStats.spikePct}%) statistically capped via multi-day Empirical Bayes smoothing">Smoothed</span>`
    : '';
  return `<span class="badge ${relCls}" title="Statistical Price Reliability Score (0-100): volume credibility + multi-day anchor stability">Rel ${rel}</span> ${capped}`;
}

// === CLIENT-SIDE LIVE MINION FORMULA ENGINE (60 FPS RECALCULATION) ===
function evalMinionClient(spec, market, fuels, cfg, slots) {
  const fuel = fuels?.[cfg.fuel] || { id: 'lava', name: 'Enchanted Lava Bucket (+25%)', speedPct: 0.25, outputMult: 1, consumable: false, bzTag: 'ENCHANTED_LAVA_BUCKET', hoursPerUnit: 0 };
  const useDia = Boolean(cfg.diamondSpreading);
  const useCorrupt = Boolean(cfg.corruptSoil && spec.isMobMinion);
  const useBerb = Boolean(cfg.berberis && spec.isFarmingMinion);
  const useFly = Boolean(cfg.flycatcher);
  const useInf = Boolean(cfg.mithrilInfusion);
  const useBcn = Boolean(cfg.beaconV);
  const sellMode = cfg.sellMode || 'best';

  let speedBonus = 0;
  const speedParts = [];
  if (fuel.speedPct > 0) {
    speedBonus += fuel.speedPct;
    speedParts.push(`${fuel.name.split(' (')[0]} +${Math.round(fuel.speedPct * 100)}%`);
  }
  if (useBerb) {
    speedBonus += 0.15;
    speedParts.push('Berberis +15%');
  }
  if (useFly) {
    speedBonus += 0.20;
    speedParts.push('Flycatcher +20%');
  }
  if (useInf) {
    speedBonus += 0.10;
    speedParts.push('Mithril Inf. +10%');
  }
  if (useBcn) {
    speedBonus += 0.10;
    speedParts.push('Beacon V +10%');
  }

  const effCooldown = spec.baseCooldownSec / (1 + speedBonus);
  const actionsPerDay = 86400 / effCooldown;
  const aph = spec.actionsPerHarvest || 2;
  const outMult = fuel.outputMult || 1;
  const harvestsPerDay = (actionsPerDay / aph) * outMult;

  let primaryDay = 0;
  let totalItemsPerHarvest = 0;
  const dropLines = [];
  for (const d of spec.liveDrops || []) {
    totalItemsPerHarvest += d.qty;
    const unitsDay = harvestsPerDay * d.qty;
    let unitP = d.npcPerRaw;
    let ch = 'NPC';
    if (sellMode === 'hopper') {
      unitP = d.npcPerRaw * 0.9;
      ch = '90% Hopper';
    } else if (sellMode === 'npc') {
      unitP = d.npcPerRaw;
      ch = 'NPC';
    } else if (d.bzPerRawNet > d.npcPerRaw) {
      unitP = d.bzPerRawNet;
      ch = 'BZ Smoothed';
    } else {
      unitP = d.npcPerRaw;
      ch = 'NPC Floor';
    }
    const rev = unitsDay * unitP;
    primaryDay += rev;
    dropLines.push({ rawTag: d.rawTag, compactedTag: d.compactedTag, unitsDay: Math.round(unitsDay), unitP: Number(unitP.toFixed(2)), ch, rev });
  }

  let diaDay = 0;
  let diaUnits = 0;
  if (useDia) {
    diaUnits = harvestsPerDay * totalItemsPerHarvest * 0.1;
    const u = sellMode === 'hopper' ? market.diamondNpc * 0.9 : sellMode === 'npc' ? market.diamondNpc : Math.max(market.diamondBzPerRawNet, market.diamondNpc);
    diaDay = diaUnits * u;
  }

  let corruptDay = 0;
  let corruptSul = 0;
  let corruptFrag = 0;
  if (useCorrupt) {
    const sulU = sellMode === 'hopper' ? market.sulphurNpc * 0.9 : sellMode === 'npc' ? market.sulphurNpc : Math.max(market.sulphurBzPerRawNet, market.sulphurNpc);
    const fragU = sellMode === 'npc' ? market.corruptFragNpc : market.corruptFragNpc * 0.9;
    corruptSul = harvestsPerDay * sulU;
    corruptFrag = harvestsPerDay * fragU;
    corruptDay = corruptSul + corruptFrag;
  }

  let berbDay = 0;
  if (useBerb) {
    const bU = sellMode === 'hopper' ? market.berberisNpc * 0.9 : sellMode === 'npc' ? market.berberisNpc : Math.max(market.berberisBzPerRawNet, market.berberisNpc);
    berbDay = 288 * bU;
  }

  let fuelUpkeep = 0;
  if (fuel.consumable && fuel.hoursPerUnit > 0) {
    fuelUpkeep = (24 / fuel.hoursPerUnit) * (market.fuelCosts?.[cfg.fuel] || 0);
  }

  const grossDay = primaryDay + diaDay + corruptDay + berbDay;
  const netDay = grossDay - fuelUpkeep;
  const netHr = netDay / 24;

  // Explicit Offline NPC & 90% Hopper AFK benchmarks (always calculated alongside active sellMode!)
  let rawNpcPrimaryDay = 0;
  for (const d of spec.liveDrops || []) {
    rawNpcPrimaryDay += harvestsPerDay * d.qty * (d.npcPerRaw || 1);
  }
  const rawNpcDiaDay = useDia ? diaUnits * market.diamondNpc : 0;
  const rawNpcCorruptDay = useCorrupt ? harvestsPerDay * (market.sulphurNpc + market.corruptFragNpc) : 0;
  const rawNpcBerbDay = useBerb ? 288 * market.berberisNpc : 0;
  const offlineNpcGross = rawNpcPrimaryDay + rawNpcDiaDay + rawNpcCorruptDay + rawNpcBerbDay;
  const offlineNpcDay = offlineNpcGross - fuelUpkeep;
  const offlineHopperDay = offlineNpcGross * 0.9 - fuelUpkeep;
  const npcGuaranteedPct = netDay > 0 ? Math.min(100, Math.round((Math.max(0, offlineHopperDay) / netDay) * 100)) : 0;

  let upgCost = sellMode === 'hopper' || useCorrupt ? market.upgrades.ENCHANTED_HOPPER : market.upgrades.SUPER_COMPACTOR_3000;
  if (!fuel.consumable && fuel.bzTag) upgCost += market.fuelCosts?.[cfg.fuel] || 0;
  if (useDia) upgCost += market.upgrades.DIAMOND_SPREADING;
  if (useCorrupt) upgCost += market.upgrades.CORRUPT_SOIL;
  if (useBerb) upgCost += market.upgrades.BERBERIS_FUEL_INJECTOR;
  if (useFly) upgCost += market.upgrades.FLYCATCHER_UPGRADE;
  if (useInf) upgCost += market.upgrades.MITHRIL_INFUSION;

  const setupCost = (spec.minionCraftCost || 500000) + upgCost;
  const paybackDays = netDay > 0 ? Number((setupCost / netDay).toFixed(1)) : 9999;

  const formulaLines = [
    `Effective Cooldown = ${spec.baseCooldownSec}s ÷ (1 + ${Math.round(speedBonus * 100)}%) = ${effCooldown.toFixed(2)}s${speedParts.length ? ` [${speedParts.join(', ')}]` : ''}`,
    `Harvests / Day = (86,400s ÷ ${effCooldown.toFixed(2)}s) ÷ ${aph} action${aph > 1 ? 's/harvest' : '/catch'}${outMult > 1 ? ` × ${outMult}x` : ''} = ${Math.round(harvestsPerDay).toLocaleString()} harvests/day`,
    `Primary Drops = ${dropLines.map((x) => `${x.unitsDay.toLocaleString()}× ${x.rawTag} @ ${x.unitP}c (${x.ch})`).join(' + ')} = +${fmtCoins(primaryDay)}/day`,
    ...(useDia ? [`Diamond Spreading = ${Math.round(harvestsPerDay).toLocaleString()} × ${totalItemsPerHarvest.toFixed(2)} items × 10% = ${Math.round(diaUnits).toLocaleString()} diamonds → +${fmtCoins(diaDay)}/day`] : []),
    ...(useCorrupt ? [`Corrupt Soil (Post-Jan 2025 Nerf) = ${Math.round(harvestsPerDay).toLocaleString()} Sulphur (+${fmtCoins(corruptSul)}) + Corrupted Frags @ ${sellMode === 'npc' ? '1.0c' : '0.9c'} (+${fmtCoins(corruptFrag)}) = +${fmtCoins(corruptDay)}/day`] : []),
    ...(useBerb ? [`Berberis Fuel Injector = 288 Lush Berberis/day (1 per 5m fixed) → +${fmtCoins(berbDay)}/day`] : []),
    ...(fuelUpkeep > 0 ? [`Consumable Fuel Cost = −${fmtCoins(fuelUpkeep)}/day (${fuel.name})`] : []),
    `Offline NPC Benchmarks (1 Minion): 100% NPC Sell = ${fmtCoins(offlineNpcDay)}/d · 90% Hopper AFK = ${fmtCoins(offlineHopperDay)}/d (${npcGuaranteedPct}% guaranteed offline)`,
    `Total (${slots} Slots) = ${fmtCoins(netDay * slots)}/day (${sellMode === 'hopper' ? '90% Hopper' : sellMode === 'npc' ? '100% NPC' : 'Best BZ/NPC'}) · ${fmtCoins(offlineNpcDay * slots)}/d (100% NPC) · ${fmtCoins(offlineHopperDay * slots)}/d (90% Hopper AFK)`
  ];

  const cphBreakdown = {
    formula: `${fmtCoins(netDay)}/day × ${slots} slots = ${fmtCoins(netDay * slots)}/day (Offline 90% Hopper: ${fmtCoins(offlineHopperDay * slots)}/d · 100% NPC: ${fmtCoins(offlineNpcDay * slots)}/d)`,
    lines: formulaLines
  };

  return {
    id: spec.id,
    name: spec.name,
    tier: spec.tier,
    category: spec.category,
    isMobMinion: spec.isMobMinion,
    isFarmingMinion: spec.isFarmingMinion,
    baseCooldownSec: spec.baseCooldownSec,
    effCooldownSec: Number(effCooldown.toFixed(2)),
    speedBonusPct: Math.round(speedBonus * 100),
    harvestsPerDay: Math.round(harvestsPerDay),
    primaryDay,
    bonusDay: diaDay + corruptDay + berbDay,
    diaDay,
    corruptDay,
    berbDay,
    fuelUpkeep,
    coinsPerDay: netDay,
    coinsPerHour: netHr,
    offlineNpcDay,
    offlineHopperDay,
    npcGuaranteedPct,
    setupCost,
    minionCraftCost: spec.minionCraftCost,
    upgCost,
    paybackDays,
    productTags: (spec.drops || []).map((d) => d.compactedTag || d.rawTag),
    req: spec.req,
    note: spec.note,
    dropLines,
    cphBreakdown
  };
}

// === LIVE SSE CONNECTION ===
let sseSource = null;
function connectSSE() {
  if (sseSource) sseSource.close();
  const dot = $('sse-dot');
  const lbl = $('sse-label');

  sseSource = new EventSource('/api/stream');
  sseSource.addEventListener('open', () => {
    dot.className = 'status-dot connected';
    lbl.textContent = 'LIVE · SSE';
  });
  sseSource.addEventListener('snapshot', (ev) => {
    try {
      state.snapshot = JSON.parse(ev.data);
      dot.className = 'status-dot connected';
      lbl.textContent = `LIVE · ${state.snapshot.meta.pollIntervalSec}s`;
      $('poll-select').value = String(state.snapshot.meta.pollIntervalSec);
      renderAll();
    } catch (e) {
      console.error('Snapshot parse failed:', e);
    }
  });
  sseSource.onerror = () => {
    dot.className = 'status-dot error';
    lbl.textContent = 'Reconnecting...';
  };
}

setInterval(() => {
  const snap = state.snapshot;
  if (!snap?.meta) return;
  const now = Date.now();
  const intervalMs = snap.meta.pollIntervalSec * 1000;
  const remainingMs = Math.max(0, snap.meta.nextFastTickAt - now);
  const elapsedPct = Math.min(100, Math.max(0, ((intervalMs - remainingMs) / intervalMs) * 100));
  $('countdown-bar').style.width = `${elapsedPct}%`;
  $('countdown-label').textContent = `Next refresh: ${(remainingMs / 1000).toFixed(0)}s`;

  if (snap.meta.bazaarLastUpdated) {
    const bzAge = Math.max(0, Math.round((now - snap.meta.bazaarLastUpdated) / 1000));
    $('upstream-age').textContent = `BZ Age: ${bzAge}s`;
  }
}, 250);

// === HEADER / SIDEBAR / KPI RENDERING ===
function renderChrome() {
  const s = state.snapshot;
  if (!s) return;

  $('tick-stat').textContent = `Tick #${s.meta.tickCount}`;

  $('cnt-radar').textContent = s.unified.length;
  $('cnt-bazaar').textContent = s.bazaarFlips.length;
  $('cnt-npc').textContent = s.reverseNpcFlips.length + s.npcFlips.length;
  $('cnt-craft-forge').textContent = s.craftFlips.length + s.forgeFlips.length;
  $('cnt-compound').textContent = (s.compoundInstantFlips?.length || 0) + (s.compoundForgeFlips?.length || 0);
  $('cnt-kat-bits').textContent = s.katFlips.length + s.bitShopItems.length;
  $('cnt-specialty').textContent = s.fusionFlips.length + s.bookFlips.length + s.copperFlips.length;
  $('cnt-gameplay').textContent = s.activeTasks.length;
  $('cnt-minions').textContent = s.minionSpecs?.length || s.minions.length;
  $('cnt-movers').textContent = s.movers.length + s.recentSales.length;
  $('cnt-sources').textContent = s.sources.length;

  $('mayor-year').textContent = s.mayor.year ? `Year ${s.mayor.year}` : 'Live';
  $('mayor-name').textContent = `Mayor ${s.mayor.mayorName}`;
  $('mayor-minister').textContent = s.mayor.ministerName ? `Minister: ${s.mayor.ministerName}` : '';
  const impUl = $('mayor-impacts');
  if (s.mayor.economicImpacts.length) {
    impUl.innerHTML = s.mayor.economicImpacts.map((x) => `<li>• ${esc(x)}</li>`).join('');
  } else {
    impUl.innerHTML = '<li>• Standard economy taxes & limits active.</li>';
  }

  const showKpi = state.activeTab === 'radar';
  $('kpi-strip').classList.toggle('hidden', !showKpi);
  if (showKpi) {
    const top = s.summary.topOverall;
    if (top) {
      $('kpi-overall-val').textContent = `${fmtCoins(top.coinsPerHour)}/hr`;
      $('kpi-overall-meta').textContent = `${top.title} (${top.actionType})`;
      $('kpi-top-overall').onclick = () =>
        openPlaybook(
          top.title,
          top.actionType,
          top.itemTag,
          top.playbook,
          [
            { label: 'Est. Coins / Hour', val: `${fmtCoins(top.coinsPerHour)}/hr`, cls: 'val-gold' },
            { label: `Profit (${top.actionUnit})`, val: fmtCoins(top.profitPerAction), cls: 'val-green' },
            { label: 'Capital Needed', val: top.capitalRequired > 0 ? fmtCoins(top.capitalRequired) : 'Gear-based' }
          ],
          top.extra
        );
    }

    const bz = s.summary.topBazaarFlip;
    if (bz) {
      $('kpi-bz-val').textContent = `${fmtCoins(bz.coinsPerHour)}/hr`;
      $('kpi-bz-meta').textContent = `${bz.itemName} · +${fmtCoins(bz.profitPerUnit)}/u (Rel ${bz.priceStats?.reliabilityScore || 85})`;
      $('kpi-top-bz').onclick = () =>
        openPlaybook(
          bz.itemName,
          'Bazaar Spread Flip',
          bz.itemTag,
          bz.playbook,
          [
            { label: 'Buy Order', val: fmtCoins(bz.buyOrderPrice) },
            { label: 'Smoothed Sell', val: fmtCoins(bz.sellOfferPrice) },
            { label: 'Net / Unit', val: `+${fmtCoins(bz.profitPerUnit)}`, cls: 'val-green' }
          ],
          { priceStats: bz.priceStats, cphBreakdown: bz.cphBreakdown }
        );
    }

    const rnpc = s.summary.topReverseNpc;
    if (rnpc) {
      $('kpi-revnpc-val').textContent = `+${fmtCoins(rnpc.bestProfit)}/u`;
      $('kpi-revnpc-meta').textContent = `${rnpc.itemName} (${rnpc.mode === 'INSTANT' ? 'Instant!' : 'Order'} · ${fmtCoins(rnpc.maxDailyProfit)}/day)`;
      $('kpi-top-revnpc').onclick = () =>
        openPlaybook(
          rnpc.itemName,
          'Reverse NPC Arbitrage',
          rnpc.itemTag,
          rnpc.playbook,
          [
            { label: 'NPC Floor', val: fmtCoins(rnpc.npcSellPrice), cls: 'val-gold' },
            { label: rnpc.mode === 'INSTANT' ? 'BZ Insta-Buy' : 'BZ Buy Order', val: fmtCoins(rnpc.mode === 'INSTANT' ? rnpc.instaBuyPrice : rnpc.buyOrderPrice) },
            { label: 'Risk-Free Profit', val: `+${fmtCoins(rnpc.bestProfit)}/u`, cls: 'val-green' }
          ],
          { cphBreakdown: rnpc.cphBreakdown }
        );
    }

    const bit = s.summary.topBitItem;
    if (bit && s.cookieInfo) {
      $('kpi-cookie-val').textContent = `${Math.round(bit.coinsPerBit).toLocaleString()} c/bit`;
      $('kpi-cookie-meta').textContent = `${bit.itemName} · Cookie ${fmtCoins(s.cookieInfo.buyOrderPrice)}`;
      $('kpi-top-cookie').onclick = () =>
        openPlaybook(
          bit.itemName,
          'Bits Shop Conversion',
          bit.itemTag,
          bit.playbook,
          [
            { label: 'Bits Cost', val: bit.bitsCost.toLocaleString() },
            { label: 'Coins / Bit', val: `${Math.round(bit.coinsPerBit).toLocaleString()}`, cls: 'val-gold' },
            { label: 'Smoothed Sell', val: fmtCoins(bit.sellPrice), cls: 'val-green' }
          ],
          { priceStats: bit.priceStats }
        );
    }
  }
}

const TAB_HEADERS = {
  radar: ['Profit Radar — Statistically Smoothed SkyBlock Actions', 'Unified live ranking protected by Depth-VWAP, Empirical Bayes multi-day shrinkage, and Tukey IQR/MAD outlier rejection every ≤20s. Click any row for exact Coins/Hr formulas & 7D EWMA charts.'],
  bazaar: ['Live Bazaar Spread Flips (VWAP & Multi-Day Smoothed)', 'Every sell target is depth-weighted and shrunk toward multi-day consensus to block one-time sell spikes and thin-book manipulation.'],
  npc: ['Risk-Free Reverse NPC Arbitrage & NPC Shop Flips', 'Guaranteed zero-risk Bazaar → NPC arbitrage (200M/day sell cap) and Merchant → Bazaar flips with smoothed market sell prices.'],
  'craft-forge': ['Crafting Arbitrage & Dwarven Mines Forge Flips', 'Statistically smoothed sell prices, live Bazaar ingredient re-pricing, and full Root-to-Final raw ingredient breakdown inside every playbook.'],
  compound: ['Multi-Step Compound Recipes & Root-to-Final Processes', 'Solves 3,195 NEU + Anvil recipes with Empirical Bayes anti-outlier smoothing. Toggle Optimal Hybrid Path vs Full Process from Root Ingredients in any drawer.'],
  'kat-bits': ['Kat Pet Rarity Upgrades & Bits Shop Optimizer', 'Statistically smoothed Kat pet upgrade spreads and Booster Cookie → Bits → Coins returns across all SkyHanni Fame Ranks.'],
  specialty: ['Attribute Shard Fusions, Book Combines & Garden Copper', 'Smoothed live Fusion Machine shard flips, Enchanted Book combines, and Greenhouse Copper SkyMart conversion values.'],
  gameplay: ['Active Money-Making Methods — Dual-Dataset & 0.27.3 Magic Find Engine', 'Compare Hybrid (Empirical Kill/Clear Times × Wiki Drop Tables), Pure Wiki Math, and Community Telemetry side-by-side with live SkyBlock 0.27.3 Magic Find (0–500 cap), 0.28 Pet Growth, RNG Meter, and Kismet math.'],
  minions: ['Updated Passive Minions (54 Minions · Transparent Coins/Day Math)', 'Post-Jan 2025 Corrupt Soil nerf (1c frag / 10c Sulphur), Berberis Fuel Injector, Diamond Spreading, and consumable fuel upkeep — all recalculated live with step-by-step $/day formulas.'],
  movers: ['Market Movers & Live Ended Auction House Tape', 'Fast-moving items (Now vs Recent & 30d trends) alongside live realized Hypixel Auction House sales.'],
  sources: ['SkyBlock Economic Databases, APIs & Tracker Directory', 'Live-verified catalog of 28 Hypixel SkyBlock economic APIs, repositories, trackers, calculators, and wikis with live latency checks.']
};

function renderSubTabs() {
  const sub = $('sub-tabs');
  const tab = state.activeTab;
  const ctx = $('context-bar');
  ctx.classList.add('hidden');
  ctx.innerHTML = '';

  $('wrap-purse').classList.toggle('hidden', !['radar', 'bazaar', 'craft-forge', 'compound', 'kat-bits'].includes(tab));
  $('wrap-effort').classList.toggle('hidden', tab !== 'radar');
  $('wrap-manip').classList.toggle('hidden', !['radar', 'bazaar'].includes(tab));

  const s = state.snapshot;
  let pills = [];
  if (tab === 'radar') {
    pills = [
      ['ALL', 'All Types'],
      ['Gameplay', 'Gameplay'],
      ['Compound Recipe', 'Compound'],
      ['Bazaar Flip', 'Bazaar'],
      ['Reverse NPC', 'Reverse NPC'],
      ['Craft Flip', 'Craft'],
      ['Forge Flip', 'Forge'],
      ['Kat Pet Flip', 'Kat'],
      ['Shard Fusion', 'Fusion'],
      ['Minions', 'Minions']
    ];
  } else if (tab === 'npc') {
    pills = [
      ['reverse', `Reverse NPC (${s?.reverseNpcFlips?.length || 0})`],
      ['shops', `NPC Shops (${s?.npcFlips?.length || 0})`]
    ];
  } else if (tab === 'craft-forge') {
    pills = [
      ['craft', `Crafting Flips (${s?.craftFlips?.length || 0})`],
      ['forge', `Dwarven Forge (${s?.forgeFlips?.length || 0})`]
    ];
  } else if (tab === 'compound') {
    pills = [
      ['instant', `Instant Craft & Anvil Chains (${s?.compoundInstantFlips?.length || 0})`],
      ['forge', `Forge + Craft Chains (${s?.compoundForgeFlips?.length || 0})`]
    ];
  } else if (tab === 'kat-bits') {
    pills = [
      ['bits', `Bits Shop (${s?.bitShopItems?.length || 0})`],
      ['kat', `Kat Pet Upgrades (${s?.katFlips?.length || 0})`]
    ];
  } else if (tab === 'specialty') {
    pills = [
      ['fusion', `Shard Fusions (${s?.fusionFlips?.length || 0})`],
      ['books', `Book Combines (${s?.bookFlips?.length || 0})`],
      ['copper', `Garden Copper (${s?.copperFlips?.length || 0})`]
    ];
  } else if (tab === 'gameplay') {
    const tasks = s?.activeTasks || [];
    const cnt = (catName) =>
      catName === 'Other'
        ? tasks.filter((t) => !['Dungeon', 'Kuudra', 'Slayer', 'Mining', 'Farming', 'Foraging', 'Fishing', 'Shard Hunting', 'Pet Leveling'].includes(t.category)).length
        : tasks.filter((t) => t.category === catName).length;
    pills = [
      ['ALL', `All (${tasks.length})`],
      ['Dungeon', `Dungeons (${cnt('Dungeon')})`],
      ['Kuudra', `Kuudra (${cnt('Kuudra')})`],
      ['Slayer', `Slayers (${cnt('Slayer')})`],
      ['Mining', `Mining (${cnt('Mining')})`],
      ['Farming', `Farming (${cnt('Farming')})`],
      ['Foraging', `Foraging (${cnt('Foraging')})`],
      ['Fishing', `Fishing (${cnt('Fishing')})`],
      ['Shard Hunting', `Shard Hunting (${cnt('Shard Hunting')})`],
      ['Pet Leveling', `Pet Leveling (${cnt('Pet Leveling')})`],
      ['Other', `Other (${cnt('Other')})`]
    ];
  } else if (tab === 'minions') {
    pills = [
      ['ALL', `All (${s?.minionSpecs?.length || 54})`],
      ['Farming', 'Farming'],
      ['Combat', 'Combat / Mob'],
      ['Mining', 'Mining'],
      ['Fishing', 'Fishing'],
      ['Foraging', 'Foraging']
    ];
  } else if (tab === 'sources') {
    pills = [
      ['ALL', `All (${s?.sources?.length || 28})`],
      ['integrated', 'Live Integrated Here'],
      ['trackers', 'External Websites & Tools'],
      ['wiki', 'Wikis & Legacy']
    ];
  }

  sub.innerHTML = pills
    .map(
      ([val, label]) =>
        `<button class="pill-tab ${state.subTab[tab] === val ? 'active' : ''}" data-sub="${val}">${esc(label)}</button>`
    )
    .join('');

  sub.querySelectorAll('.pill-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.subTab[tab] = btn.dataset.sub;
      renderAll();
    });
  });

  // === DYNAMIC CONTEXT CALCULATORS ===
  if (tab === 'gameplay') {
    const db = s?.dungeonBenchmarks;
    const csr = state.customSuccessRate;
    const curCat = state.subTab.gameplay;
    const mfPresets = [95, 175, 255, 350, 500];
    const curMf = Math.max(0, Math.min(500, Math.round(Number(state.magicFind) || 0)));
    const presetVal = mfPresets.includes(curMf) ? String(curMf) : 'custom';
    const wikiCount = s?.meta?.wikiModeledCount || (s?.activeTasks || []).filter((t) => t.empirical?.wikiMath).length;
    ctx.classList.remove('hidden');
    ctx.innerHTML = `
      <div class="context-controls" style="width:100%; flex-wrap:wrap; row-gap:8px;">
        <label class="inline-control" title="Switch between Hybrid (Empirical kill/clear speeds × Wiki drop tables), Pure Wiki Math (theoretical clean rates), and Community Telemetry (SkyCofl observed drops)">
          <span>Dataset</span>
          <select id="dataset-mode" class="select-sm">
            <option value="hybrid" ${state.datasetMode === 'hybrid' ? 'selected' : ''}>Hybrid (Empirical × Wiki Math)</option>
            <option value="wiki" ${state.datasetMode === 'wiki' ? 'selected' : ''}>Pure Wiki Math (Theoretical)</option>
            <option value="community" ${state.datasetMode === 'community' ? 'selected' : ''}>Community Telemetry (SkyCofl)</option>
          </select>
        </label>
        <label class="inline-control" title="SkyBlock 0.27.3 Magic Find Rework: Fortune-style universal scaling across ALL mob/slayer/fishing drops, hard cap 500 MF (6.00×). Does NOT affect Dungeon/Kuudra chests or 0.28 Slayer Fragments.">
          <span>0.27.3 MF</span>
          <select id="mf-preset" class="select-sm">
            <option value="95" ${presetVal === '95' ? 'selected' : ''}>95 · Early (1.95×)</option>
            <option value="175" ${presetVal === '175' ? 'selected' : ''}>175 · Mid-Late (2.75×)</option>
            <option value="255" ${presetVal === '255' ? 'selected' : ''}>255 · Endgame (3.55×)</option>
            <option value="350" ${presetVal === '350' ? 'selected' : ''}>350 · Hypermax (4.50×)</option>
            <option value="500" ${presetVal === '500' ? 'selected' : ''}>500 · Hard Cap (6.00×)</option>
            <option value="custom" ${presetVal === 'custom' ? 'selected' : ''}>Custom</option>
          </select>
          <input type="number" id="mf-input" class="mf-input-sm" min="0" max="500" step="5" value="${curMf}" aria-label="Magic Find value (0 to 500)" />
        </label>
        <label class="inline-control">
          <span>Party / Pace</span>
          <select id="pace-select" class="select-sm">
            <option value="perm" ${state.paceMode === 'perm' ? 'selected' : ''}>Perm Party / Endgame</option>
            <option value="pf" ${state.paceMode === 'pf' ? 'selected' : ''}>Party Finder / Realistic</option>
            <option value="chill" ${state.paceMode === 'chill' ? 'selected' : ''}>Chill / Budget</option>
          </select>
        </label>
        <label class="inline-control">
          <span>Experience</span>
          <select id="exp-select" class="select-sm" title="Exponential Learning Curve for Kuudra, Dungeons & Sven T5 fail rates and clear speeds">
            <option value="new" ${state.experienceLevel === 'new' ? 'selected' : ''}>New / Learning (&lt;100 runs)</option>
            <option value="intermediate" ${state.experienceLevel === 'intermediate' ? 'selected' : ''}>Developing (100–500 runs)</option>
            <option value="experienced" ${state.experienceLevel === 'experienced' ? 'selected' : ''}>Experienced (500–2k runs)</option>
            <option value="veteran" ${state.experienceLevel === 'veteran' ? 'selected' : ''}>Veteran (2k+ runs)</option>
          </select>
        </label>
        <label class="inline-control">
          <span>S+ / Clear</span>
          <select id="splus-select" class="select-sm">
            <option value="auto" ${csr == null ? 'selected' : ''}>Learning Curve Auto</option>
            <option value="1.0" ${csr === 1.0 ? 'selected' : ''}>100% (Zero Fails)</option>
            <option value="0.95" ${csr === 0.95 ? 'selected' : ''}>95% (Sweat Perm)</option>
            <option value="0.85" ${csr === 0.85 ? 'selected' : ''}>85% (Good PF)</option>
            <option value="0.75" ${csr === 0.75 ? 'selected' : ''}>75% (Avg F7/M7 PF)</option>
            <option value="0.60" ${csr === 0.60 ? 'selected' : ''}>60% (Scuffed PF)</option>
            <option value="0.45" ${csr === 0.45 ? 'selected' : ''}>45% (Heavy Learning)</option>
          </select>
        </label>
        <label class="checkbox-control" title="SkyBlock 0.27.3 Slayer-specific Magic Find bonus (+1 per Lv 1–8, +2 at Lv 9 = +10 MF on Overworld Slayers)">
          <input type="checkbox" id="chk-slayer-mf" ${state.includeSlayerMfBonus ? 'checked' : ''} />
          <span>+10 Slayer MF</span>
        </label>
        <label class="checkbox-control" title="Include Wiki RNG Meter 3× weight boost (optimal floor/slayer target; MF-scaled for Slayers)">
          <input type="checkbox" id="chk-rng-meter" ${state.includeRngMeter ? 'checked' : ''} />
          <span>Wiki RNG Meter</span>
        </label>
        <label class="checkbox-control" title="Include Kismet Feather reroll EV on profitable (+EV) Dungeon floors">
          <input type="checkbox" id="chk-kismet" ${state.includeKismet ? 'checked' : ''} />
          <span>Kismet (+EV)</span>
        </label>
        <label class="checkbox-control" title="Filter table to Active Methods that have complete Post-0.27.3/0.28 Wiki mathematical drop tables">
          <input type="checkbox" id="chk-wiki-only" ${state.wikiTablesOnly ? 'checked' : ''} />
          <span>Wiki Tables Only</span>
        </label>
        ${
          curCat !== 'Pet Leveling'
            ? `<label class="checkbox-control" title="Toggle SkyBlock 0.28 passive Pet Leveling profit (Active/Exp Share pets) onto all skill-XP Active Methods (Foraging, Mining, Dungeons, Slayers, Farming, Fishing, Combat)">
                 <input type="checkbox" id="chk-pet-lvl" ${state.includePetLeveling ? 'checked' : ''} />
                 <span style="${state.includePetLeveling ? 'color:var(--green); font-weight:600;' : ''}">+ Pet Leveling</span>
               </label>`
            : ''
        }
        ${
          curCat === 'Shard Hunting'
            ? `<label class="inline-control">
                 <span>Tool Filter</span>
                 <select id="pbh-filter" class="select-sm">
                   <option value="all" ${state.shardToolFilter === 'all' ? 'selected' : ''}>All Hunting Tools</option>
                   <option value="no_pbh" ${state.shardToolFilter === 'no_pbh' ? 'selected' : ''}>No Pocket Black Hole (Fast)</option>
                   <option value="pbh" ${state.shardToolFilter === 'pbh' ? 'selected' : ''}>Requires Pocket Black Hole</option>
                 </select>
               </label>`
            : ''
        }
      </div>
      ${
        curCat === 'Pet Leveling' || state.includePetLeveling
          ? `<div class="pet-subbar">
               <span class="badge badge-gold" style="font-size:10.5px;">0.28 Pet Growth</span>
               <label class="inline-control" title="Choose your SkyBlock 0.28 Pet Growth profile (Taming + God Pot + Crest + Falcon X + Mayor Diana / Reindeer Chim V)">
                 <span>Setup</span>
                 <select id="pet-setup" class="select-sm">
                   <option value="early" ${state.petSetup === 'early' ? 'selected' : ''}>Midgame (T40 · 52 PG · 1×33% Share)</option>
                   <option value="endgame" ${state.petSetup === 'endgame' ? 'selected' : ''}>Endgame Optimal (T60 · 77–87 PG · 1×37%)</option>
                   <option value="diana" ${state.petSetup === 'diana' ? 'selected' : ''}>Mayor Diana (+25 PG · 3×47% Share)</option>
                   <option value="reindeer" ${state.petSetup === 'reindeer' ? 'selected' : ''}>Diana Reindeer + Chim V (402 PG · 3× Share)</option>
                 </select>
               </label>
               <label class="inline-control" title="Active Pet XP Boost item (Auto Optimal solves exact SkyBlock 0.28 break-even per pet)">
                 <span>Boost Item</span>
                 <select id="pet-boost-item" class="select-sm">
                   <option value="auto" ${state.petBoostOverride === 'auto' ? 'selected' : ''}>Auto Optimal (Break-Even)</option>
                   <option value="none" ${state.petBoostOverride === 'none' ? 'selected' : ''}>None (+0 PG · 0c)</option>
                   <option value="all_skills" ${state.petBoostOverride === 'all_skills' ? 'selected' : ''}>All Skills (+10 PG)</option>
                   <option value="cretan" ${state.petBoostOverride === 'cretan' ? 'selected' : ''}>Cretan Urn (+30 PG)</option>
                   <option value="rare" ${state.petBoostOverride === 'rare' ? 'selected' : ''}>Rare Skill (+45 PG)</option>
                   <option value="epic" ${state.petBoostOverride === 'epic' ? 'selected' : ''}>Epic Skill (+60 PG)</option>
                   <option value="heph_urn" ${state.petBoostOverride === 'heph_urn' ? 'selected' : ''}>Hephaestus Urn (+60 PG · ~61M)</option>
                 </select>
               </label>
               <label class="checkbox-control" title="Include passive Exp Share slot(s) (1×37% normal, 3×47% Diana; auto-equips 2.9M Exp Share Item only when net profit exceeds break-even)">
                 <input type="checkbox" id="chk-exp-share" ${state.includeExpShare ? 'checked' : ''} />
                 <span>Exp Share</span>
               </label>
               ${
                 curCat === 'Pet Leveling'
                   ? `<label class="checkbox-control" title="Include side logs/mineshaft/mob loot alongside pure Pet Leveling Coins/Hr (uncheck for Pure Pet Profit only)">
                        <input type="checkbox" id="chk-pet-loot" ${state.includePetSideLoot ? 'checked' : ''} />
                        <span>+ Side Loot</span>
                      </label>`
                   : ''
               }
               <span class="mono val-muted" style="font-size:11px;">Exp Share Item BE: <strong class="val-gold">${fmtCoins(state.petSetup === 'diana' || state.petSetup === 'reindeer' ? (s?.petMarket?.expShareBreakEvenDiana || 9090000) : (s?.petMarket?.expShareBreakEvenNormal || 7150000))}</strong> · Combat Epic BE: <strong class="val-gold">${fmtCoins(s?.petMarket?.combatEpicVsRareBreakEven || 48500000)}</strong></span>
             </div>`
          : ''
      }
      <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:4px;">
        ${db?.paulEzPzActive ? '<span class="badge badge-green">Paul EZPZ +10 Score (Fail Rates Halved!)</span>' : ''}
        <span id="mf-status-badge" class="badge badge-gold">0.27.3 MF: ${curMf}/500 (${(1 + curMf / 100).toFixed(2)}×${state.includeSlayerMfBonus ? ' · +10 Slayer' : ''})</span>
        ${state.includePetLeveling && curCat !== 'Pet Leveling' ? '<span class="badge badge-green">+0.28 Pet Leveling ON</span>' : ''}
        <span class="badge badge-blue">${wikiCount} Wiki Math Tables</span>
        <span class="badge badge-gold">Kismet: ${fmtCoins(s?.kismetPrice || 1500000)}</span>
        <span class="badge badge-muted">Kuudra T5 Key: ${fmtCoins(s?.kuudraKeys?.['kuudra-t5']?.totalKeyCost || 3170000)}</span>
        <span class="badge badge-muted">${db?.profilesFetched || 0} Endgame Profiles (&gt;20 Comps)</span>
      </div>
    `;
    const syncMfBadge = () => {
      const b = $('mf-status-badge');
      if (b) {
        const v = Math.max(0, Math.min(500, Math.round(Number(state.magicFind) || 0)));
        b.textContent = `0.27.3 MF: ${v}/500 (${(1 + v / 100).toFixed(2)}×${state.includeSlayerMfBonus ? ' · +10 Slayer' : ''})`;
      }
    };
    const refreshLive = () => {
      renderView();
      if (state.activeDrawerRow) renderDrawerBody();
    };
    $('dataset-mode').addEventListener('change', (e) => {
      state.datasetMode = e.target.value;
      refreshLive();
    });
    $('mf-preset').addEventListener('change', (e) => {
      if (e.target.value !== 'custom') {
        state.magicFind = Number(e.target.value);
        $('mf-input').value = String(state.magicFind);
        syncMfBadge();
        refreshLive();
      }
    });
    $('mf-input').addEventListener('input', (e) => {
      const raw = Number(e.target.value);
      if (!Number.isFinite(raw)) return;
      const clamped = Math.max(0, Math.min(500, Math.round(raw)));
      state.magicFind = clamped;
      $('mf-preset').value = mfPresets.includes(clamped) ? String(clamped) : 'custom';
      syncMfBadge();
      refreshLive();
    });
    $('chk-slayer-mf').addEventListener('change', (e) => {
      state.includeSlayerMfBonus = e.target.checked;
      syncMfBadge();
      refreshLive();
    });
    $('chk-wiki-only').addEventListener('change', (e) => {
      state.wikiTablesOnly = e.target.checked;
      renderView();
    });
    $('pace-select').addEventListener('change', (e) => { state.paceMode = e.target.value; refreshLive(); });
    $('exp-select').addEventListener('change', (e) => { state.experienceLevel = e.target.value; refreshLive(); });
    $('splus-select').addEventListener('change', (e) => { state.customSuccessRate = e.target.value === 'auto' ? null : Number(e.target.value); refreshLive(); });
    $('chk-rng-meter').addEventListener('change', (e) => { state.includeRngMeter = e.target.checked; refreshLive(); });
    $('chk-kismet').addEventListener('change', (e) => { state.includeKismet = e.target.checked; refreshLive(); });
    if ($('chk-pet-lvl')) {
      $('chk-pet-lvl').addEventListener('change', (e) => {
        state.includePetLeveling = e.target.checked;
        renderSubTabs();
        refreshLive();
      });
    }
    if ($('pet-setup')) {
      $('pet-setup').addEventListener('change', (e) => {
        state.petSetup = e.target.value;
        renderSubTabs();
        refreshLive();
      });
    }
    if ($('pet-boost-item')) {
      $('pet-boost-item').addEventListener('change', (e) => {
        state.petBoostOverride = e.target.value;
        refreshLive();
      });
    }
    if ($('chk-exp-share')) {
      $('chk-exp-share').addEventListener('change', (e) => {
        state.includeExpShare = e.target.checked;
        refreshLive();
      });
    }
    if ($('chk-pet-loot')) {
      $('chk-pet-loot').addEventListener('change', (e) => {
        state.includePetSideLoot = e.target.checked;
        refreshLive();
      });
    }
    if ($('pbh-filter')) $('pbh-filter').addEventListener('change', (e) => { state.shardToolFilter = e.target.value; renderView(); });
  } else if (tab === 'compound') {
    const isForgeMode = state.subTab.compound === 'forge';
    const molten = s?.mayor?.hasMoltenForge;
    ctx.classList.remove('hidden');
    ctx.innerHTML = `
      <div class="context-controls">
        <label class="inline-control">
          <span>Input Buying</span>
          <select id="cmp-buy-mode" class="select-sm">
            <option value="order" ${state.compoundBuyMode === 'order' ? 'selected' : ''}>Buy Orders (Max Profit)</option>
            <option value="insta" ${state.compoundBuyMode === 'insta' ? 'selected' : ''}>Insta-Buy (Instant Fill)</option>
          </select>
        </label>
        <label class="inline-control">
          <span>Chain Depth</span>
          <select id="cmp-depth" class="select-sm">
            <option value="2" ${state.compoundMinDepth === 2 ? 'selected' : ''}>2+ Steps</option>
            <option value="3" ${state.compoundMinDepth === 3 ? 'selected' : ''}>3+ Steps</option>
            <option value="4" ${state.compoundMinDepth === 4 ? 'selected' : ''}>4+ Steps (Deep)</option>
          </select>
        </label>
        <label class="checkbox-control">
          <input type="checkbox" id="cmp-alpha" ${state.compoundAlphaOnly ? 'checked' : ''} />
          <span>Compound Alpha Only</span>
        </label>
        ${
          isForgeMode
            ? `<label class="range-control">
                 <span>Quick Forge Lv.<strong class="mono">${state.quickForgeLevel}</strong></span>
                 <input type="range" id="cmp-qf-slider" min="0" max="20" value="${state.quickForgeLevel}" />
               </label>`
            : ''
        }
      </div>
      <div>${isForgeMode && molten ? '<span class="badge badge-gold">Cole Molten Forge -25% Active</span>' : `<span class="badge badge-muted">${s?.meta?.recipeGraphCount?.toLocaleString() || '3,195'} Recipes · Smoothed Prices</span>`}</div>
    `;
    $('cmp-buy-mode').addEventListener('change', (e) => {
      state.compoundBuyMode = e.target.value;
      renderView();
    });
    $('cmp-depth').addEventListener('change', (e) => {
      state.compoundMinDepth = Number(e.target.value);
      renderView();
    });
    $('cmp-alpha').addEventListener('change', (e) => {
      state.compoundAlphaOnly = e.target.checked;
      renderView();
    });
    if ($('cmp-qf-slider')) {
      $('cmp-qf-slider').addEventListener('input', (e) => {
        state.quickForgeLevel = Number(e.target.value);
        renderAll();
      });
    }
  } else if (tab === 'craft-forge' && state.subTab['craft-forge'] === 'forge') {
    const molten = s?.mayor?.hasMoltenForge;
    ctx.classList.remove('hidden');
    ctx.innerHTML = `
      <div class="context-controls">
        <label class="range-control">
          <span>Quick Forge Lv.<strong id="qf-val" class="mono">${state.quickForgeLevel}</strong> (-${Math.round(quickForgeReduction(state.quickForgeLevel) * 100)}%)</span>
          <input type="range" id="qf-slider" min="0" max="20" value="${state.quickForgeLevel}" />
        </label>
        <label class="range-control">
          <span>Active Forge Slots: <strong id="fs-val" class="mono">${state.forgeSlots}</strong></span>
          <input type="range" id="fs-slider" min="1" max="5" value="${state.forgeSlots}" />
        </label>
      </div>
      <div>${molten ? '<span class="badge badge-gold">Mayor Cole Molten Forge ACTIVE (-25% time!)</span>' : '<span class="badge badge-muted">Standard Forge Speed</span>'}</div>
    `;
    $('qf-slider').addEventListener('input', (e) => {
      state.quickForgeLevel = Number(e.target.value);
      renderAll();
    });
    $('fs-slider').addEventListener('input', (e) => {
      state.forgeSlots = Number(e.target.value);
      renderAll();
    });
  } else if (tab === 'kat-bits' && state.subTab['kat-bits'] === 'bits' && s) {
    const ranks = s.fameRanks || [];
    const curRank = ranks.find((r) => r.key === state.fameRankKey) || { key: 'PATRON', name: 'Patron', multiplier: 1.6 };
    const bitsPerCookie = Math.round(4800 * curRank.multiplier);
    const cookieCost = s.cookieInfo?.buyOrderPrice || 13500000;
    const bestBit = s.bitShopItems?.[0];
    const netCookie = bestBit ? bestBit.coinsPerBit * bitsPerCookie - cookieCost : 0;

    ctx.classList.remove('hidden');
    ctx.innerHTML = `
      <div class="context-controls">
        <label class="inline-control">
          <span>Fame Rank</span>
          <select id="fame-select" class="select-sm">
            ${ranks.map((r) => `<option value="${r.key}" ${r.key === curRank.key ? 'selected' : ''}>${esc(r.name)} (${r.multiplier}x · ${Math.round(4800 * r.multiplier).toLocaleString()} bits)</option>`).join('')}
          </select>
        </label>
        <span class="mono-stat">Booster Cookie Buy Order: <strong class="val-gold">${fmtCoins(cookieCost)}</strong></span>
        <span class="mono-stat">Best Cookie Net: <strong class="${netCookie >= 0 ? 'val-green' : 'val-red'}">${netCookie >= 0 ? '+' : ''}${fmtCoins(netCookie)}</strong></span>
      </div>
    `;
    $('fame-select').addEventListener('change', (e) => {
      state.fameRankKey = e.target.value;
      renderAll();
    });
  } else if (tab === 'minions') {
    const mc = state.minionCfg;
    const fuels = s?.minionFuels || {};
    ctx.classList.remove('hidden');
    ctx.innerHTML = `
      <div class="context-controls" style="width:100%;">
        <label class="range-control">
          <span>Slots: <strong class="mono">${state.minionSlots}</strong></span>
          <input type="range" id="minion-slider" min="1" max="31" value="${state.minionSlots}" />
        </label>
        <label class="inline-control">
          <span>Fuel</span>
          <select id="minion-fuel" class="select-sm">
            ${Object.values(fuels).map((f) => `<option value="${f.id}" ${mc.fuel === f.id ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}
          </select>
        </label>
        <label class="inline-control">
          <span>Sell Mode</span>
          <select id="minion-sell" class="select-sm">
            <option value="best" ${mc.sellMode === 'best' ? 'selected' : ''}>Best BZ / NPC (Active Collect)</option>
            <option value="npc" ${mc.sellMode === 'npc' ? 'selected' : ''}>100% NPC Sell (Offline Safe Floor)</option>
            <option value="hopper" ${mc.sellMode === 'hopper' ? 'selected' : ''}>90% Enchanted Hopper (100% Offline AFK)</option>
          </select>
        </label>
        <div class="minion-checks">
          <label class="checkbox-control"><input type="checkbox" id="mc-dia" ${mc.diamondSpreading ? 'checked' : ''} /><span>Diamond Spreading</span></label>
          <label class="checkbox-control"><input type="checkbox" id="mc-corrupt" ${mc.corruptSoil ? 'checked' : ''} /><span>Corrupt Soil (1c Frag)</span></label>
          <label class="checkbox-control"><input type="checkbox" id="mc-berb" ${mc.berberis ? 'checked' : ''} /><span>Berberis (+15% Farm)</span></label>
          <label class="checkbox-control"><input type="checkbox" id="mc-fly" ${mc.flycatcher ? 'checked' : ''} /><span>Flycatcher (+20%)</span></label>
          <label class="checkbox-control"><input type="checkbox" id="mc-inf" ${mc.mithrilInfusion ? 'checked' : ''} /><span>Mithril Inf. (+10%)</span></label>
          <label class="checkbox-control"><input type="checkbox" id="mc-bcn" ${mc.beaconV ? 'checked' : ''} /><span>Beacon V (+10%)</span></label>
        </div>
      </div>
    `;
    $('minion-slider').addEventListener('input', (e) => { state.minionSlots = Number(e.target.value); renderAll(); });
    $('minion-fuel').addEventListener('change', (e) => { state.minionCfg.fuel = e.target.value; renderView(); });
    $('minion-sell').addEventListener('change', (e) => { state.minionCfg.sellMode = e.target.value; renderView(); });
    $('mc-dia').addEventListener('change', (e) => { state.minionCfg.diamondSpreading = e.target.checked; renderView(); });
    $('mc-corrupt').addEventListener('change', (e) => { state.minionCfg.corruptSoil = e.target.checked; renderView(); });
    $('mc-berb').addEventListener('change', (e) => { state.minionCfg.berberis = e.target.checked; renderView(); });
    $('mc-fly').addEventListener('change', (e) => { state.minionCfg.flycatcher = e.target.checked; renderView(); });
    $('mc-inf').addEventListener('change', (e) => { state.minionCfg.mithrilInfusion = e.target.checked; renderView(); });
    $('mc-bcn').addEventListener('change', (e) => { state.minionCfg.beaconV = e.target.checked; renderView(); });
  }
}

// === MAIN TABLE / VIEW RENDERER ===
function matchesSearch(...fields) {
  if (!state.search) return true;
  const q = state.search.toLowerCase();
  return fields.some((f) => String(f || '').toLowerCase().includes(q));
}

function renderView() {
  const s = state.snapshot;
  const container = $('view-container');
  if (!s) return;

  const [rawTitle, subtitle] = TAB_HEADERS[state.activeTab] || TAB_HEADERS.radar;
  const title =
    state.activeTab === 'gameplay'
      ? `Active Methods (${s.activeTasks.length} Tasks · Dual-Dataset & 0.27.3 MF)`
      : rawTitle;
  $('page-title').textContent = title;
  $('page-subtitle').textContent = subtitle;

  const tab = state.activeTab;

  if (tab === 'radar') return renderRadar(s, container);
  if (tab === 'bazaar') return renderBazaar(s, container);
  if (tab === 'npc') return renderNpc(s, container);
  if (tab === 'craft-forge') return renderCraftForge(s, container);
  if (tab === 'compound') return renderCompound(s, container);
  if (tab === 'kat-bits') return renderKatBits(s, container);
  if (tab === 'specialty') return renderSpecialty(s, container);
  if (tab === 'gameplay') return renderGameplay(s, container);
  if (tab === 'minions') return renderMinions(s, container);
  if (tab === 'movers') return renderMovers(s, container);
  if (tab === 'sources') return renderSources(s, container);
}

function renderRadar(s, el) {
  const filterType = state.subTab.radar;
  const rows = s.unified.filter((r) => {
    if (filterType !== 'ALL' && r.actionType !== filterType) return false;
    if (state.effort !== 'all' && r.effortType !== state.effort) return false;
    if (state.hideManipulated && r.isManipulated) return false;
    if (r.capitalRequired > state.maxPurse) return false;
    return matchesSearch(r.title, r.subtitle, r.actionType, r.subType, r.effortType);
  });

  if (!rows.length) {
    el.innerHTML = `<div class="empty-state">No profitable actions match your current search, purse, or style filters.</div>`;
    return;
  }

  el.innerHTML = `
    <div style="padding:9px 14px; border-bottom:1px solid var(--border); background:var(--bg-elevated); font-size:12px; color:var(--text-secondary); display:flex; justify-content:space-between; flex-wrap:wrap; gap:8px;">
      <span><strong>Anti-Outlier Smoothing Active:</strong> Depth-VWAP + Empirical Bayes multi-day shrinkage + Tukey IQR/MAD capping (${s.meta.smoothedCappedCount || 0} spot spikes capped this tick).</span>
      <span class="mono val-muted">Click any row for exact Coins/Hr formula &amp; 7D EWMA chart</span>
    </div>
    <div class="table-scroll">
      <table class="data-table">
        <thead>
          <tr>
            <th>#</th>
            <th>Action / Strategy</th>
            <th>Type / Confidence</th>
            <th class="num">Coins/Hr</th>
            <th class="num">Profit</th>
            <th class="num">Capital</th>
            <th class="num">Volume</th>
            <th>Math</th>
          </tr>
        </thead>
        <tbody>
          ${rows
            .map(
              (r, i) => `
            <tr data-idx="${i}">
              <td class="mono val-muted">${i + 1}</td>
              <td>
                <div class="item-cell">
                  <span class="item-title">
                    ${esc(r.title)}
                    ${r.wasCapped ? '<span class="badge badge-gold">Smoothed</span>' : ''}
                    ${deltaHtml(r.deltaPct)}
                  </span>
                  <span class="item-sub">${esc(r.subtitle)}</span>
                </div>
              </td>
              <td>
                <div style="display:flex; flex-direction:column; gap:3px; align-items:flex-start;">
                  <span class="badge ${
                    r.actionType === 'Gameplay'
                      ? 'badge-blue'
                      : r.actionType === 'Reverse NPC'
                      ? 'badge-green'
                      : r.actionType === 'Forge Flip' || r.actionType === 'Minions' || r.actionType === 'Compound Recipe'
                      ? 'badge-gold'
                      : 'badge-muted'
                  }">${esc(r.actionType)}</span>
                  <span style="font-size:11px; color:var(--text-muted);">Rel ${r.reliabilityScore || 80}/100 · ${esc(r.riskLevel)}</span>
                </div>
              </td>
              <td class="num val-gold">${fmtCoins(r.coinsPerHour)}/hr</td>
              <td class="num val-green">+${fmtCoins(r.profitPerAction)}<span class="val-muted">${esc(r.actionUnit)}</span></td>
              <td class="num">${r.capitalRequired > 0 ? fmtCoins(r.capitalRequired) : '<span class="val-muted">Gear</span>'}</td>
              <td class="num val-muted">${esc(r.volumeLabel)}</td>
              <td><button class="btn-exec" type="button">Math →</button></td>
            </tr>
          `
            )
            .join('')}
        </tbody>
      </table>
    </div>
  `;

  el.querySelectorAll('tbody tr').forEach((tr) => {
    tr.addEventListener('click', () => {
      const r = rows[Number(tr.dataset.idx)];
      openPlaybook(
        r.title,
        `${r.actionType} · ${r.subType}`,
        r.itemTag,
        r.playbook,
        [
          { label: 'Est. Coins / Hr', val: `${fmtCoins(r.coinsPerHour)}/hr`, cls: 'val-gold' },
          { label: `Profit (${r.actionUnit})`, val: `+${fmtCoins(r.profitPerAction)}`, cls: 'val-green' },
          { label: 'Reliability', val: `${r.reliabilityScore || 80}/100` }
        ],
        r.extra
      );
    });
  });
}

function renderBazaar(s, el) {
  const tax = effectiveBzTax();
  const rows = s.bazaarFlips
    .map((f) => {
      const netUnit = f.sellOfferPrice * (1 - tax) - f.buyOrderPrice;
      const roi = f.buyOrderPrice > 0 ? (netUnit / f.buyOrderPrice) * 100 : 0;
      const taxRatio = f.profitPerUnit > 0 ? netUnit / f.profitPerUnit : 1;
      return { ...f, adjProfit: netUnit, adjRoi: roi, adjCph: Math.max(0, f.coinsPerHour * taxRatio) };
    })
    .filter((f) => {
      if (f.adjProfit <= 0) return false;
      if (state.hideManipulated && f.isManipulated) return false;
      if (f.capitalRequired > state.maxPurse) return false;
      return matchesSearch(f.itemName, f.itemTag);
    })
    .sort((a, b) => b.adjCph - a.adjCph);

  if (!rows.length) {
    el.innerHTML = `<div class="empty-state">No Bazaar flips match your filters. Try disabling "Hide Manipulated" or increasing Purse.</div>`;
    return;
  }

  el.innerHTML = `
    <div class="table-scroll">
      <table class="data-table">
        <thead>
          <tr>
            <th>Item</th>
            <th class="num">Buy Order</th>
            <th class="num">Smoothed Sell</th>
            <th class="num">Net / Unit (${(tax * 100).toFixed(2)}%)</th>
            <th class="num">ROI</th>
            <th class="num">Est. Coins/Hr</th>
            <th class="num">Vol/Hr</th>
            <th>Confidence</th>
            <th>Guide</th>
          </tr>
        </thead>
        <tbody>
          ${rows
            .map(
              (f, i) => `
            <tr data-idx="${i}">
              <td>
                <div class="item-cell">
                  <span class="item-title">${esc(f.itemName)} ${deltaHtml(f.deltaPct)}</span>
                  <span class="item-sub mono">${esc(f.itemTag)}</span>
                </div>
              </td>
              <td class="num">${fmtCoins(f.buyOrderPrice)}</td>
              <td class="num">
                <div class="cost-compare">
                  <span>${fmtCoins(f.sellOfferPrice)}</span>
                  ${f.priceStats?.wasCapped ? `<span class="cost-strike">spot: ${fmtCoins(f.spotSellPrice)}</span>` : ''}
                </div>
              </td>
              <td class="num val-green">+${fmtCoins(f.adjProfit)}</td>
              <td class="num">${f.adjRoi.toFixed(1)}%</td>
              <td class="num val-gold">${fmtCoins(f.adjCph)}/hr</td>
              <td class="num val-muted">${f.hourlyVolume.toLocaleString()}</td>
              <td>
                ${
                  f.isManipulated
                    ? '<span class="badge badge-red">Outlier / Manip</span>'
                    : smoothingBadgesHtml(f.priceStats)
                }
                ${f.tierAnomaly ? ' <span class="badge badge-amber" style="font-size:10px;">Tier-Capped</span>' : ''}
              </td>
              <td><button class="btn-exec" type="button">Math →</button></td>
            </tr>
          `
            )
            .join('')}
        </tbody>
      </table>
    </div>
  `;

  el.querySelectorAll('tbody tr').forEach((tr) => {
    tr.addEventListener('click', () => {
      const f = rows[Number(tr.dataset.idx)];
      openPlaybook(
        f.itemName,
        'Bazaar Spread Flip (Statistically Smoothed)',
        f.itemTag,
        f.playbook,
        [
          { label: 'Buy Order Target', val: fmtCoins(f.buyOrderPrice) },
          { label: 'Smoothed Sell Target', val: fmtCoins(f.sellOfferPrice) },
          { label: 'Net / Unit', val: `+${fmtCoins(f.adjProfit)} (${f.adjRoi.toFixed(1)}%)`, cls: 'val-green' }
        ],
        { priceStats: f.priceStats, cphBreakdown: f.cphBreakdown, tierAnomaly: f.tierAnomaly }
      );
    });
  });
}

function renderNpc(s, el) {
  const mode = state.subTab.npc;
  if (mode === 'reverse') {
    const rows = s.reverseNpcFlips.filter((r) => matchesSearch(r.itemName, r.itemTag, r.mode));
    if (!rows.length) {
      el.innerHTML = `<div class="empty-state">No Reverse NPC opportunities right now.</div>`;
      return;
    }
    el.innerHTML = `
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>Item</th>
              <th>Mode</th>
              <th class="num">BZ Entry (VWAP)</th>
              <th class="num">NPC Sell Floor</th>
              <th class="num">Profit/u</th>
              <th class="num">ROI</th>
              <th class="num">Coins/Hr</th>
              <th class="num">Daily Cap</th>
              <th>Guide</th>
            </tr>
          </thead>
          <tbody>
            ${rows
              .map(
                (r, i) => `
              <tr data-idx="${i}">
                <td>
                  <div class="item-cell">
                    <span class="item-title">${esc(r.itemName)} ${deltaHtml(r.deltaPct)}</span>
                    <span class="item-sub">Weekly Supply: ${r.weeklyVolume.toLocaleString()} units</span>
                  </div>
                </td>
                <td><span class="badge ${r.mode === 'INSTANT' ? 'badge-green' : 'badge-blue'}">${r.mode === 'INSTANT' ? 'INSTA-BUY' : 'BUY ORDER'}</span></td>
                <td class="num">${fmtCoins(r.mode === 'INSTANT' ? r.instaBuyPrice : r.buyOrderPrice)}</td>
                <td class="num val-gold">${fmtCoins(r.npcSellPrice)}</td>
                <td class="num val-green">+${fmtCoins(r.bestProfit)}</td>
                <td class="num">${r.roiPct.toFixed(1)}%</td>
                <td class="num val-gold">${fmtCoins(r.coinsPerHour)}/hr</td>
                <td class="num val-muted">${fmtCoins(r.maxDailyProfit)}</td>
                <td><button class="btn-exec" type="button">Math →</button></td>
              </tr>
            `
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `;
    el.querySelectorAll('tbody tr').forEach((tr) => {
      tr.addEventListener('click', () => {
        const r = rows[Number(tr.dataset.idx)];
        openPlaybook(
          r.itemName,
          'Risk-Free Reverse NPC Arbitrage',
          r.itemTag,
          r.playbook,
          [
            { label: 'NPC Floor', val: fmtCoins(r.npcSellPrice), cls: 'val-gold' },
            { label: 'Profit / Unit', val: `+${fmtCoins(r.bestProfit)}`, cls: 'val-green' },
            { label: 'Max Daily (200M Cap)', val: fmtCoins(r.maxDailyProfit) }
          ],
          { cphBreakdown: r.cphBreakdown }
        );
      });
    });
  } else {
    const rows = s.npcFlips.filter((r) => matchesSearch(r.itemName, r.npcName, r.itemId));
    el.innerHTML = `
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>Item</th>
              <th>NPC Merchant</th>
              <th class="num">NPC Cost</th>
              <th class="num">Smoothed Sell</th>
              <th class="num">Profit/u</th>
              <th class="num">Daily Profit</th>
              <th class="num">Vol</th>
              <th>Guide</th>
            </tr>
          </thead>
          <tbody>
            ${rows
              .map(
                (r, i) => `
              <tr data-idx="${i}">
                <td>
                  <div class="item-cell">
                    <span class="item-title">${esc(r.itemName)}</span>
                    <span class="item-sub mono">${esc(r.itemId)}</span>
                  </div>
                </td>
                <td><span class="badge badge-muted">${esc(r.npcName)}</span></td>
                <td class="num">${fmtCoins(r.npcBuyPrice)}</td>
                <td class="num">${fmtCoins(r.sellPrice)}</td>
                <td class="num val-green">+${fmtCoins(r.profit)}</td>
                <td class="num val-gold">${fmtCoins(r.estDailyProfit)}</td>
                <td class="num val-muted">${r.volume.toLocaleString()}</td>
                <td><button class="btn-exec" type="button">Math →</button></td>
              </tr>
            `
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `;
    el.querySelectorAll('tbody tr').forEach((tr) => {
      tr.addEventListener('click', () => {
        const r = rows[Number(tr.dataset.idx)];
        openPlaybook(
          r.itemName,
          `NPC Shop Flip · ${r.npcName}`,
          r.itemId,
          r.playbook,
          [
            { label: 'NPC Cost', val: fmtCoins(r.npcBuyPrice) },
            { label: 'Smoothed Market Sell', val: fmtCoins(r.sellPrice) },
            { label: 'Profit / Unit', val: `+${fmtCoins(r.profit)}`, cls: 'val-green' }
          ],
          { priceStats: r.priceStats, cphBreakdown: r.cphBreakdown }
        );
      });
    });
  }
}

function renderCraftForge(s, el) {
  const mode = state.subTab['craft-forge'];
  if (mode === 'craft') {
    const rows = s.craftFlips.filter(
      (c) => c.capitalRequired <= state.maxPurse && matchesSearch(c.itemName, c.itemId, c.reqCollection?.name)
    );
    el.innerHTML = `
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>Craft Output</th>
              <th>Confidence</th>
              <th class="num">Craft Cost</th>
              <th class="num">Smoothed Sell</th>
              <th class="num">Net / Craft</th>
              <th class="num">ROI</th>
              <th class="num">Coins/Hr</th>
              <th class="num">Vol/d</th>
              <th>Process</th>
            </tr>
          </thead>
          <tbody>
            ${rows
              .map(
                (c, i) => `
              <tr data-idx="${i}">
                <td>
                  <div class="item-cell">
                    <span class="item-title">${esc(c.itemName)}</span>
                    <span class="item-sub">${c.ingredients.length} mats${c.rootTree ? ` · ${c.rootTree.depth}-lvl root tree` : ''}${c.reqCollection ? ` · ${esc(c.reqCollection.name)} ${c.reqCollection.level}` : ''}</span>
                  </div>
                </td>
                <td>${smoothingBadgesHtml(c.priceStats)}</td>
                <td class="num">${fmtCoins(c.buyOrderCraftCost)}</td>
                <td class="num">
                  <div class="cost-compare">
                    <span>${fmtCoins(c.sellPrice)}</span>
                    ${c.priceStats?.wasCapped ? `<span class="cost-strike">spot: ${fmtCoins(c.spotSellPrice)}</span>` : ''}
                  </div>
                </td>
                <td class="num val-green">+${fmtCoins(c.netProfit)}</td>
                <td class="num">${c.roiPct.toFixed(1)}%</td>
                <td class="num val-gold">${fmtCoins(c.coinsPerHour)}/hr</td>
                <td class="num val-muted">${c.volume}/d</td>
                <td><button class="btn-exec" type="button">Root Tree →</button></td>
              </tr>
            `
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `;
    el.querySelectorAll('tbody tr').forEach((tr) => {
      tr.addEventListener('click', () => {
        const c = rows[Number(tr.dataset.idx)];
        openPlaybook(
          c.itemName,
          'Crafting Arbitrage (Smoothed + Root Process)',
          c.itemId,
          c.playbook,
          [
            { label: 'Buy-Order Cost', val: fmtCoins(c.buyOrderCraftCost) },
            { label: 'Net / Craft', val: `+${fmtCoins(c.netProfit)}`, cls: 'val-green' },
            { label: 'Coins / Hr', val: `${fmtCoins(c.coinsPerHour)}/hr`, cls: 'val-gold' }
          ],
          { ingredients: c.ingredients, rootTree: c.rootTree, priceStats: c.priceStats, cphBreakdown: c.cphBreakdown }
        );
      });
    });
  } else {
    const qfMult = 1 - quickForgeReduction(state.quickForgeLevel);
    const slots = state.forgeSlots;
    const rows = s.forgeFlips
      .map((f) => {
        const adjMin = f.effectiveDurationMinutes * qfMult;
        const cph1 = f.netProfit / Math.max(0.01, adjMin / 60);
        return { ...f, adjMin, adjDurLabel: formatMinutes(adjMin), adjCph1: cph1, adjCphSlots: cph1 * slots };
      })
      .filter((f) => f.capitalRequired * slots <= state.maxPurse && matchesSearch(f.itemName, f.itemId))
      .sort((a, b) => b.adjCphSlots - a.adjCphSlots);

    el.innerHTML = `
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>Forge Output</th>
              <th>Confidence</th>
              <th class="num">Time</th>
              <th class="num">Cost</th>
              <th class="num">Net / Slot</th>
              <th class="num">1 Slot/Hr</th>
              <th class="num">${slots} Slots/Hr</th>
              <th class="num">Vol/d</th>
              <th>Process</th>
            </tr>
          </thead>
          <tbody>
            ${rows
              .map(
                (f, i) => `
              <tr data-idx="${i}">
                <td>
                  <div class="item-cell">
                    <span class="item-title">${esc(f.itemName)}</span>
                    <span class="item-sub">HotM ${f.requiredHotMLevel} · ${f.ingredients.length} mats · ${f.isBazaarOutput ? 'Bazaar' : 'AH'}</span>
                  </div>
                </td>
                <td>${smoothingBadgesHtml(f.priceStats)}</td>
                <td class="num">${esc(f.adjDurLabel)}</td>
                <td class="num">${fmtCoins(f.craftCost)}</td>
                <td class="num val-green">+${fmtCoins(f.netProfit)}</td>
                <td class="num">${fmtCoins(f.adjCph1)}/hr</td>
                <td class="num val-gold">${fmtCoins(f.adjCphSlots)}/hr</td>
                <td class="num val-muted">${f.volume}/d</td>
                <td><button class="btn-exec" type="button">Root Tree →</button></td>
              </tr>
            `
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `;
    el.querySelectorAll('tbody tr').forEach((tr) => {
      tr.addEventListener('click', () => {
        const f = rows[Number(tr.dataset.idx)];
        const dynBreakdown = {
          formula: `+${fmtCoins(f.netProfit)}/slot ÷ ${(f.adjMin / 60).toFixed(2)}h × ${slots} slots = ${fmtCoins(f.adjCphSlots)}/hr`,
          lines: [
            ...(f.cphBreakdown?.lines?.slice(0, 2) || []),
            `Quick Forge Lv.${state.quickForgeLevel} (−${Math.round(quickForgeReduction(state.quickForgeLevel) * 100)}%) Adjusted Time: ${f.adjDurLabel}`,
            `${slots}-Slot Passive Throughput: ${fmtCoins(f.adjCph1)}/hr × ${slots} = ${fmtCoins(f.adjCphSlots)}/hr`
          ]
        };
        openPlaybook(
          f.itemName,
          `Dwarven Forge (${slots} Slots · HotM ${f.requiredHotMLevel})`,
          f.itemId,
          f.playbook,
          [
            { label: 'Adjusted Time', val: f.adjDurLabel },
            { label: 'Net / Slot', val: `+${fmtCoins(f.netProfit)}`, cls: 'val-green' },
            { label: `${slots} Slots / Hr`, val: `${fmtCoins(f.adjCphSlots)}/hr`, cls: 'val-gold' }
          ],
          { ingredients: f.ingredients, rootTree: f.rootTree, priceStats: f.priceStats, cphBreakdown: dynBreakdown }
        );
      });
    });
  }
}

function renderCompound(s, el) {
  const mode = state.subTab.compound;
  const rawList = mode === 'forge' ? s.compoundForgeFlips || [] : s.compoundInstantFlips || [];
  const useInsta = state.compoundBuyMode === 'insta';
  const qfMult = mode === 'forge' ? 1 - quickForgeReduction(state.quickForgeLevel) : 1;

  const rows = rawList
    .map((c) => {
      const cost = useInsta ? c.compoundInstaCost : c.compoundCost;
      const net = c.sellPrice - c.estimatedTax - cost;
      const roi = cost > 0 ? (net / cost) * 100 : 0;
      const saved = Math.max(0, c.direct1StepCost - cost);
      const ratio = c.netProfit > 0 ? net / c.netProfit : 1;
      const cph = Math.max(0, (c.coinsPerHour * ratio) / Math.max(0.5, qfMult));
      const adjForgeMin = (c.totalForgeSec * qfMult) / 60;
      const forgeLabel = c.hasForge ? (c.totalForgeSec * qfMult < 60 ? `${Math.round(c.totalForgeSec * qfMult)}s` : formatMinutes(adjForgeMin)) : 'Instant';
      return { ...c, adjCost: cost, adjNet: net, adjRoi: roi, adjSaved: saved, adjCph: cph, adjForgeLabel: forgeLabel };
    })
    .filter((c) => {
      if (c.adjNet <= 0) return false;
      if (c.chainDepth < state.compoundMinDepth) return false;
      if (state.compoundAlphaOnly && !c.compoundUnlocked) return false;
      if (c.adjCost > state.maxPurse) return false;
      return matchesSearch(
        c.itemName,
        c.itemId,
        c.market,
        c.req,
        (c.shoppingList || []).map((x) => x.itemName).join(' '),
        (c.stages || []).map((x) => x.outputName).join(' ')
      );
    })
    .sort((a, b) => b.adjCph - a.adjCph);

  if (!rows.length) {
    el.innerHTML = `<div class="empty-state">No profitable compound recipes match your current filters.</div>`;
    return;
  }

  el.innerHTML = `
    <div class="table-scroll">
      <table class="data-table">
        <thead>
          <tr>
            <th>Compound Output & Chain</th>
            <th>Depth / Rel</th>
            <th class="num">${useInsta ? 'Insta' : 'Optimal'} Cost</th>
            <th class="num">Saved vs 1-Step</th>
            <th class="num">Net Profit</th>
            <th class="num">Coins/Hr</th>
            <th class="num">${mode === 'forge' ? 'Forge Time' : 'Vol/Day'}</th>
            <th>Root Tree</th>
          </tr>
        </thead>
        <tbody>
          ${rows
            .map((c, i) => {
              const chainPreview = (c.stages || []).slice(-3).map((st) => st.outputName).join(' → ');
              return `
                <tr data-idx="${i}">
                  <td>
                    <div class="item-cell">
                      <span class="item-title">
                        ${esc(c.itemName)}
                        ${c.compoundUnlocked ? '<span class="badge badge-gold">ALPHA</span>' : ''}
                        ${c.priceStats?.wasCapped ? '<span class="badge badge-gold">Smoothed</span>' : ''}
                        ${deltaHtml(c.deltaPct)}
                      </span>
                      <span class="item-sub">${esc(chainPreview)} (${c.rootTree ? `${c.rootTree.rootMaterials.length} root mats` : `${c.shoppingList.length} mats`})</span>
                    </div>
                  </td>
                  <td>
                    <div style="display:flex; flex-direction:column; gap:2px; align-items:flex-start;">
                      <span class="badge ${c.hasForge ? 'badge-gold' : c.hasAnvil ? 'badge-green' : 'badge-blue'}">${c.chainDepth}-Step · ${esc(c.market)}</span>
                      <span style="font-size:11px; color:var(--text-muted);">Rel ${c.priceStats?.reliabilityScore || 80}/100</span>
                    </div>
                  </td>
                  <td class="num">
                    <div class="cost-compare">
                      <span>${fmtCoins(c.adjCost)}</span>
                      <span class="cost-strike">1-step: ${fmtCoins(c.direct1StepCost)}</span>
                    </div>
                  </td>
                  <td class="num val-green">+${fmtCoins(c.adjSaved)}</td>
                  <td class="num val-green">+${fmtCoins(c.adjNet)} <span class="val-muted" style="font-size:11px;">(${c.adjRoi.toFixed(0)}%)</span></td>
                  <td class="num val-gold">${fmtCoins(c.adjCph)}/hr</td>
                  <td class="num val-muted">${mode === 'forge' ? esc(c.adjForgeLabel) : `${c.dailyVolume}/d`}</td>
                  <td><button class="btn-exec" type="button">Tree →</button></td>
                </tr>
              `;
            })
            .join('')}
        </tbody>
      </table>
    </div>
  `;

  el.querySelectorAll('tbody tr').forEach((tr) => {
    tr.addEventListener('click', () => {
      const c = rows[Number(tr.dataset.idx)];
      openPlaybook(
        `${c.itemName} (${c.chainDepth}-Step Compound)`,
        c.hasForge ? `Compound Craft + Forge · ${c.adjForgeLabel}` : 'Multi-Step Instant Compound Chain',
        c.itemId,
        c.playbook,
        [
          { label: `${useInsta ? 'Insta' : 'Compound'} Cost`, val: fmtCoins(c.adjCost) },
          { label: 'Saved vs 1-Step', val: `+${fmtCoins(c.adjSaved)}`, cls: 'val-green' },
          { label: 'Net Profit', val: `+${fmtCoins(c.adjNet)} (${c.adjRoi.toFixed(1)}%)`, cls: 'val-gold' }
        ],
        {
          shoppingList: c.shoppingList,
          stages: c.stages,
          treeNodes: c.treeNodes,
          rootTree: c.rootTree,
          priceStats: c.priceStats,
          cphBreakdown: c.cphBreakdown,
          compoundMeta: {
            direct1StepCost: c.direct1StepCost,
            compoundCost: c.adjCost,
            compoundSavings: c.adjSaved,
            compoundUnlocked: c.compoundUnlocked,
            chainDepth: c.chainDepth
          }
        }
      );
    });
  });
}

function renderKatBits(s, el) {
  const mode = state.subTab['kat-bits'];
  if (mode === 'bits') {
    const rank = (s.fameRanks || []).find((r) => r.key === state.fameRankKey) || { name: 'Patron', multiplier: 1.6 };
    const bitsPerCookie = Math.round(4800 * rank.multiplier);
    const cookieCost = s.cookieInfo?.buyOrderPrice || 13500000;
    const rows = s.bitShopItems
      .map((b) => {
        const rev = b.coinsPerBit * bitsPerCookie;
        return { ...b, adjCookieRev: rev, adjCookieNet: rev - cookieCost };
      })
      .filter((b) => matchesSearch(b.itemName, b.itemTag, b.market));

    el.innerHTML = `
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>Bit Shop Item</th>
              <th>Confidence</th>
              <th class="num">Bits Cost</th>
              <th class="num">Smoothed Sell</th>
              <th class="num">Coins/Bit</th>
              <th class="num">Rev / Cookie</th>
              <th class="num">Net / Cookie</th>
              <th>Guide</th>
            </tr>
          </thead>
          <tbody>
            ${rows
              .map(
                (b, i) => `
              <tr data-idx="${i}">
                <td>
                  <div class="item-cell">
                    <span class="item-title">${esc(b.itemName)}</span>
                    <span class="item-sub">${esc(b.market)} · <span class="mono">${esc(b.itemTag)}</span></span>
                  </div>
                </td>
                <td>${smoothingBadgesHtml(b.priceStats)}</td>
                <td class="num">${b.bitsCost.toLocaleString()}</td>
                <td class="num">${fmtCoins(b.netSellPrice)}</td>
                <td class="num val-gold">${Math.round(b.coinsPerBit).toLocaleString()} c/bit</td>
                <td class="num">${fmtCoins(b.adjCookieRev)}</td>
                <td class="num ${b.adjCookieNet >= 0 ? 'val-green' : 'val-red'}">${b.adjCookieNet >= 0 ? '+' : ''}${fmtCoins(b.adjCookieNet)}</td>
                <td><button class="btn-exec" type="button">Guide →</button></td>
              </tr>
            `
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `;
    el.querySelectorAll('tbody tr').forEach((tr) => {
      tr.addEventListener('click', () => {
        const b = rows[Number(tr.dataset.idx)];
        openPlaybook(
          b.itemName,
          `Bits Shop (${rank.name} · ${rank.multiplier}x)`,
          b.itemTag,
          b.playbook,
          [
            { label: 'Coins / Bit', val: `${Math.round(b.coinsPerBit).toLocaleString()}`, cls: 'val-gold' },
            { label: 'Bits Cost', val: b.bitsCost.toLocaleString() },
            { label: 'Net / Cookie', val: `${b.adjCookieNet >= 0 ? '+' : ''}${fmtCoins(b.adjCookieNet)}`, cls: b.adjCookieNet >= 0 ? 'val-green' : 'val-red' }
          ],
          { priceStats: b.priceStats }
        );
      });
    });
  } else {
    const rows = s.katFlips.filter((k) => k.capitalRequired <= state.maxPurse && matchesSearch(k.petName, k.baseRarity, k.targetRarity));
    el.innerHTML = `
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>Pet Upgrade</th>
              <th class="num">Total Cost</th>
              <th class="num">Smoothed Sell</th>
              <th class="num">Net Profit</th>
              <th class="num">Wait</th>
              <th class="num">Coins/Hr</th>
              <th class="num">Vol/d</th>
              <th>Math</th>
            </tr>
          </thead>
          <tbody>
            ${rows
              .map(
                (k, i) => `
              <tr data-idx="${i}">
                <td>
                  <div class="item-cell">
                    <span class="item-title">${esc(k.petName)} Pet</span>
                    <span class="item-sub">${esc(k.baseRarity)} → ${esc(k.targetRarity)}</span>
                  </div>
                </td>
                <td class="num">${fmtCoins(k.totalCost)}</td>
                <td class="num">${fmtCoins(k.median)}</td>
                <td class="num val-green">+${fmtCoins(k.netProfit)}</td>
                <td class="num">${esc(k.hoursLabel)}</td>
                <td class="num val-gold">${fmtCoins(k.profitPerHour)}/hr</td>
                <td class="num val-muted">${k.volume}/d</td>
                <td><button class="btn-exec" type="button">Math →</button></td>
              </tr>
            `
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `;
    el.querySelectorAll('tbody tr').forEach((tr) => {
      tr.addEventListener('click', () => {
        const k = rows[Number(tr.dataset.idx)];
        openPlaybook(
          `${k.petName} (${k.baseRarity} → ${k.targetRarity})`,
          'Kat Pet Rarity Upgrade',
          k.itemTag,
          k.playbook,
          [
            { label: 'Total Investment', val: fmtCoins(k.totalCost) },
            { label: 'Net Profit', val: `+${fmtCoins(k.netProfit)}`, cls: 'val-green' },
            { label: 'Upgrade Time', val: k.hoursLabel, cls: 'val-gold' }
          ],
          { priceStats: k.priceStats, cphBreakdown: k.cphBreakdown }
        );
      });
    });
  }
}

function renderSpecialty(s, el) {
  const mode = state.subTab.specialty;
  if (mode === 'fusion') {
    const rows = s.fusionFlips.filter((f) => matchesSearch(f.outputName, f.output, f.inputList.map((x) => x.name).join(' ')));
    el.innerHTML = `
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>Fusion Output</th>
              <th>Input Shards</th>
              <th class="num">Input Cost</th>
              <th class="num">Smoothed Output</th>
              <th class="num">Profit</th>
              <th class="num">ROI</th>
              <th class="num">Coins/Hr</th>
              <th>Math</th>
            </tr>
          </thead>
          <tbody>
            ${rows
              .map(
                (f, i) => `
              <tr data-idx="${i}">
                <td><strong>${f.outputCount}× ${esc(f.outputName)}</strong></td>
                <td class="val-muted">${f.inputList.map((x) => `${x.count}× ${esc(x.name)}`).join(' + ')}</td>
                <td class="num">${fmtCoins(f.inputCost)}</td>
                <td class="num">${fmtCoins(f.outputValue)}</td>
                <td class="num val-green">+${fmtCoins(f.profit)}</td>
                <td class="num">${f.roiPct.toFixed(1)}%</td>
                <td class="num val-gold">${fmtCoins(f.coinsPerHour)}/hr</td>
                <td><button class="btn-exec" type="button">Math →</button></td>
              </tr>
            `
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `;
    el.querySelectorAll('tbody tr').forEach((tr) => {
      tr.addEventListener('click', () => {
        const f = rows[Number(tr.dataset.idx)];
        openPlaybook(
          `${f.outputCount}× ${f.outputName}`,
          'Attribute Shard Fusion',
          f.output,
          f.playbook,
          [
            { label: 'Input Cost', val: fmtCoins(f.inputCost) },
            { label: 'Profit / Fusion', val: `+${fmtCoins(f.profit)}`, cls: 'val-green' },
            { label: 'ROI', val: `${f.roiPct.toFixed(1)}%`, cls: 'val-gold' }
          ],
          { priceStats: f.priceStats, cphBreakdown: f.cphBreakdown }
        );
      });
    });
  } else if (mode === 'books') {
    const rows = s.bookFlips.filter((b) => matchesSearch(b.startName, b.endName));
    const anomalies = (s.tierAnomalies || []).filter((a) => matchesSearch(a.tag, a.family, a.reason)).slice(0, 10);
    const anomalyStrip = anomalies.length
      ? `
      <div class="bench-strip" style="margin-bottom:12px;">
        <div class="bench-head">
          <span class="bench-title">Illogical / Flat Enchant Tier Pricing Guard (Kuudra T4→T5 &amp; Book Ladders)</span>
          <span class="bench-sub">${s.tierAnomalies.length} distorted tiers detected &amp; capped at ≤ ½× higher tier (2-for-1 combine parity)</span>
        </div>
        <div style="display:grid; grid-template-columns:repeat(auto-fill, minmax(265px, 1fr)); gap:8px; margin-top:6px;">
          ${anomalies
            .map(
              (a) => `
            <div class="bench-card" style="padding:8px 10px;">
              <div class="bench-floor">
                <span style="font-size:12px;">${esc(a.family.replace(/_/g, ' '))} Lv.${a.level} vs Lv.${a.higherLevel}</span>
                <span class="badge ${a.severity === 'INVERTED' ? 'badge-red' : 'badge-amber'}" style="font-size:10px;">${a.severity} (${a.ratioToHigherPct}%)</span>
              </div>
              <div class="bench-metric" style="font-size:11.5px;">Spot Lv.${a.level}: <strong class="val-red">${fmtCoins(a.spotPrice)}</strong> vs Lv.${a.higherLevel}: <strong class="val-green">${fmtCoins(a.higherPrice)}</strong></div>
              <div style="font-size:10.5px; color:var(--text-muted);">Rational Cap: <strong class="val-gold">${fmtCoins(a.rationalCap)}</strong> · Vol: ${a.wkVol.toLocaleString()}/wk vs ${a.higherWkVol.toLocaleString()}/wk${a.isKuudraLootUpgrade ? ' · <span class="val-gold">Kuudra T4→T5</span>' : ''}</div>
            </div>
          `
            )
            .join('')}
        </div>
      </div>
    `
      : '';
    el.innerHTML = `
      ${anomalyStrip}
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>Book Combine</th>
              <th class="num">Input Cost</th>
              <th class="num">Smoothed Sell</th>
              <th class="num">Profit</th>
              <th class="num">Vol/Hr</th>
              <th class="num">Coins/Hr</th>
              <th>Math</th>
            </tr>
          </thead>
          <tbody>
            ${rows
              .map(
                (b, i) => `
              <tr data-idx="${i}">
                <td>
                  <strong>${b.booksNeeded || 2}× ${esc(b.startName)} → ${esc(b.endName)}</strong>
                  ${b.tierAnomaly ? ' <span class="badge badge-amber" style="font-size:10px;">Tier-Capped</span>' : ''}
                </td>
                <td class="num">${fmtCoins(b.combineCost)}</td>
                <td class="num">${fmtCoins(b.sellPrice)}</td>
                <td class="num val-green">+${fmtCoins(b.unitProfit)}</td>
                <td class="num val-muted">${b.hourlyVolume}/hr</td>
                <td class="num val-gold">${fmtCoins(b.profitPerHour)}/hr</td>
                <td><button class="btn-exec" type="button">Math →</button></td>
              </tr>
            `
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `;
    el.querySelectorAll('tbody tr').forEach((tr) => {
      tr.addEventListener('click', () => {
        const b = rows[Number(tr.dataset.idx)];
        openPlaybook(
          `${b.startName} → ${b.endName}`,
          'Enchanted Book Combine (Tier-Monotonicity Verified)',
          b.endTag,
          b.playbook,
          [
            { label: `${b.booksNeeded || 2}× Input Cost`, val: fmtCoins(b.combineCost) },
            { label: 'Profit / Combine', val: `+${fmtCoins(b.unitProfit)}`, cls: 'val-green' },
            { label: 'Coins / Hr', val: `${fmtCoins(b.profitPerHour)}/hr`, cls: 'val-gold' }
          ],
          { priceStats: b.priceStats, cphBreakdown: b.cphBreakdown, tierAnomaly: b.tierAnomaly }
        );
      });
    });
  } else {
    const rows = s.copperFlips.filter((c) => matchesSearch(c.itemName, c.itemTag));
    const best = s.bestSkymart;
    el.innerHTML = `
      <div style="padding: 12px 16px; border-bottom: 1px solid var(--border); background: var(--bg-elevated); font-size: 12.5px; color: var(--text-secondary);">
        Best Live SkyMart Redemption (Smoothed): <strong class="val-gold">${best ? `${esc(best.name)} (${fmtCoins(best.coinsPerCopper)} coins/Copper · ${best.copperCost} Copper)` : '—'}</strong>
      </div>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>Greenhouse Crop</th>
              <th class="num">Total Cost</th>
              <th class="num">Copper Yield</th>
              <th class="num">Coins/Copper</th>
              <th class="num">Est. Net Value</th>
              <th class="num">Volume</th>
              <th>Guide</th>
            </tr>
          </thead>
          <tbody>
            ${rows
              .map(
                (c, i) => `
              <tr data-idx="${i}">
                <td><strong>${esc(c.itemName)}</strong></td>
                <td class="num">${fmtCoins(c.totalCost)}</td>
                <td class="num">${c.copperYield.toLocaleString()}</td>
                <td class="num val-gold">${fmtCoins(c.coinsPerCopper)}/cp</td>
                <td class="num ${c.estimatedNetProfit >= 0 ? 'val-green' : 'val-red'}">${c.estimatedNetProfit >= 0 ? '+' : ''}${fmtCoins(c.estimatedNetProfit)}</td>
                <td class="num val-muted">${c.volume.toLocaleString()}</td>
                <td><button class="btn-exec" type="button">Guide →</button></td>
              </tr>
            `
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `;
    el.querySelectorAll('tbody tr').forEach((tr) => {
      tr.addEventListener('click', () => {
        const c = rows[Number(tr.dataset.idx)];
        openPlaybook(c.itemName, 'Garden Greenhouse Copper Flip', c.itemTag, c.playbook, [
          { label: 'Total Cost', val: fmtCoins(c.totalCost) },
          { label: 'Copper Yield', val: c.copperYield.toLocaleString(), cls: 'val-gold' },
          { label: 'Coins / Copper', val: fmtCoins(c.coinsPerCopper) }
        ]);
      });
    });
  }
}

const EXP_RUNS_CLIENT = { new: 30, intermediate: 250, experienced: 1000, veteran: 3500 };

function applyLearningCurveClient(baseRate, learn, expKey) {
  if (!learn || expKey === 'experienced') return { p: baseRate, timeMult: 1 };
  const n = EXP_RUNS_CLIENT[expKey] || 1000;
  const tau = learn.tau || 220;
  const pMin = learn.pMin ?? 0.45;
  const alphaSlow = learn.alphaSlow ?? 0.30;
  const tauTime = learn.tauTime || 200;
  const refF = Math.exp(-1000 / tau);
  const pMax = Math.min(0.99, Math.max(baseRate, (baseRate - pMin * refF) / Math.max(0.05, 1 - refF)));
  const p = Math.max(0.15, Math.min(0.99, pMax - (pMax - pMin) * Math.exp(-n / tau)));
  const refT = 1 + alphaSlow * Math.exp(-1000 / tauTime);
  const rawT = 1 + alphaSlow * Math.exp(-n / tauTime);
  return { p, timeMult: rawT / refT };
}

function calcRngMeterClient(rawBaseProb, requiredXp, xpPerRun, mfMult = 1) {
  const rawP0 = Math.max(1e-6, Math.min(0.99, Number(rawBaseProb) || 0.001));
  const m = Math.max(1, Number(mfMult) || 1);
  const p0 = Math.min(0.99, rawP0 * m);
  const effXp = Math.max(1, Number(xpPerRun) || 300);
  const N = Math.max(1, Math.min(100000, Math.ceil(requiredXp / effXp)));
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
    baseProb: p0,
    effProb,
    deltaProb: Math.max(0, effProb - p0),
    boostMult: Number((effProb / p0).toFixed(2))
  };
}

const PET_GROWTH_SETUPS_CLIENT = {
  early: { key: 'early', label: 'Midgame (T40 · 52 PG · 1×33% Share)', basePg: 52, falconPg: 5, shareSlots: 1, baseShareRate: 0.18, itemShareBonus: 0.15, isReindeerEngine: false },
  endgame: { key: 'endgame', label: 'Endgame Optimal (T60 · 77–87 PG · 1×37%)', basePg: 77, falconPg: 10, shareSlots: 1, baseShareRate: 0.22, itemShareBonus: 0.15, isReindeerEngine: false },
  diana: { key: 'diana', label: 'Mayor Diana (+25 PG · 3×47% Share)', basePg: 102, falconPg: 10, shareSlots: 3, baseShareRate: 0.32, itemShareBonus: 0.15, isReindeerEngine: false },
  reindeer: { key: 'reindeer', label: 'Diana Reindeer + Chim V (402 PG · 3× Share)', basePg: 402, falconPg: 0, shareSlots: 3, baseShareRate: 0.32, itemShareBonus: 0.15, isReindeerEngine: true }
};

function getBoostOptionsForSkillClient(skill, itemPrices) {
  const ip = itemPrices || {};
  const opts = [
    { key: 'none', name: 'None (+0 PG)', pg: 0, cost: 0 },
    { key: 'all_skills', name: 'All Skills (+10 PG)', pg: 10, cost: ip.allSkills || 55000 },
    { key: 'cretan', name: 'Cretan Urn (+30 PG)', pg: 30, cost: ip.cretanUrn || 245000 }
  ];
  if (skill === 'Combat') {
    opts.push({ key: 'common', name: 'Common Combat (+15 PG)', pg: 15, cost: ip.combatCommon || 30000 });
    opts.push({ key: 'rare', name: 'Rare Combat (+45 PG)', pg: 45, cost: ip.combatRare || 325000 });
    opts.push({ key: 'epic', name: 'Epic Combat (+60 PG)', pg: 60, cost: ip.combatEpic || 3250000 });
  } else if (skill === 'Foraging') {
    opts.push({ key: 'common', name: 'Common Foraging (+15 PG)', pg: 15, cost: ip.foragingCommon || 15000 });
    opts.push({ key: 'epic', name: 'Epic Foraging (+60 PG)', pg: 60, cost: ip.foragingEpic || 201000 });
  } else if (skill === 'Mining') {
    opts.push({ key: 'common', name: 'Common Mining (+15 PG)', pg: 15, cost: ip.miningCommon || 15000 });
    opts.push({ key: 'rare', name: 'Rare Mining (+45 PG)', pg: 45, cost: ip.miningRare || 150000 });
  } else if (skill === 'Farming') {
    opts.push({ key: 'common', name: 'Common Farming (+15 PG)', pg: 15, cost: ip.farmingCommon || 15000 });
    opts.push({ key: 'rare', name: 'Rare Farming (+45 PG)', pg: 45, cost: ip.farmingRare || 350000 });
    opts.push({ key: 'epic', name: 'Epic Farming (+60 PG)', pg: 60, cost: ip.farmingEpic || 950000 });
  } else if (skill === 'Fishing') {
    opts.push({ key: 'common', name: 'Common Fishing (+15 PG)', pg: 15, cost: ip.fishingCommon || 15000 });
    opts.push({ key: 'rare', name: 'Rare Fishing (+45 PG)', pg: 45, cost: ip.fishingRare || 400000 });
    opts.push({ key: 'epic', name: 'Epic Fishing (+60 PG)', pg: 60, cost: ip.fishingEpic || 3000000 });
  }
  opts.push({ key: 'heph_urn', name: 'Hephaestus Urn (+60 PG)', pg: 60, cost: ip.hephUrn || 61500000 });
  return opts;
}

function pickOptimalBoostForPetClient(petNetProfit, skill, basePg, itemPrices, overrideKey = 'auto') {
  const opts = getBoostOptionsForSkillClient(skill, itemPrices);
  if (overrideKey && overrideKey !== 'auto') {
    const exact = opts.find((o) => o.key === overrideKey);
    if (exact) return exact;
    if (overrideKey === 'epic') return opts.find((o) => o.key === 'rare') || opts.find((o) => o.key === 'cretan') || opts[0];
    if (overrideKey === 'rare') return opts.find((o) => o.key === 'epic') || opts.find((o) => o.key === 'cretan') || opts[0];
    return opts[0];
  }
  let best = opts[0];
  let bestScore = -Infinity;
  for (const o of opts) {
    const score = (petNetProfit - o.cost) * (1 + (basePg + o.pg) / 100);
    if (score > bestScore) {
      bestScore = score;
      best = o;
    }
  }
  return best;
}

function buildBoostRoiTableClient(petModel, petEval, petMarket) {
  const activePet = petModel?.activePet;
  if (!activePet || !petEval || !petEval.activeSlotAvailable || petEval.setup?.isReindeerEngine) return [];
  const opts = getBoostOptionsForSkillClient(petModel.grindSkill || 'Combat', petMarket?.boostItemPrices);
  const g0 = petEval.g0;
  const derpyMult = state.snapshot?.mayor?.isDerpy ? 1.5 : 1.0;

  const rows = opts.map((o) => {
    const pgTot = g0 + o.pg;
    const mult = 1 + pgTot / 100;
    if (petModel.isAlchemyBurst) {
      const alch = petModel.alchemyMeta || petMarket?.alchemySpeedVi || { alchWisdom: 115, netCostPerCane: 35000 };
      const xpPerCane = 45000 * (1 + (alch.alchWisdom || 115) / 100) * mult * derpyMult;
      const canes = Math.ceil(activePet.xpNeeded / xpPerCane);
      const brewCost = Math.round(canes * alch.netCostPerCane);
      const batchNet = activePet.netProfit - o.cost - brewCost;
      const cph = batchNet * (petEval.batchesHr || 4);
      return {
        ...o,
        pgTot,
        pgMult: Number(mult.toFixed(2)),
        petXpHr: Number(((activePet.xpNeeded / 1e6) * (petEval.batchesHr || 4)).toFixed(1)),
        canes,
        brewCost,
        activeCph: cph,
        isSelected: o.key === petEval.chosenBoost?.key
      };
    }
    const petXpHr = petEval.pXpHr * petEval.mAct * petEval.bAct * mult;
    const netAfter = activePet.netProfit - o.cost;
    const cpmx = netAfter / (activePet.xpNeeded / 1e6);
    const cph = petXpHr * cpmx;
    return {
      ...o,
      pgTot,
      pgMult: Number(mult.toFixed(2)),
      petXpHr: Number(petXpHr.toFixed(1)),
      activeCph: cph,
      hoursPerPet: Number(((activePet.xpNeeded / 1e6) / Math.max(0.1, petXpHr)).toFixed(1)),
      isSelected: o.key === petEval.chosenBoost?.key
    };
  });

  let bestCph = -Infinity;
  let bestKey = 'none';
  for (const r of rows) {
    if (r.activeCph > bestCph) {
      bestCph = r.activeCph;
      bestKey = r.key;
    }
  }
  return rows.map((r) => ({ ...r, isOptimal: r.key === bestKey }));
}

function evaluatePetModelClient(petModel, petMarket, paceKey = state.paceMode, overrides = {}) {
  if (!petModel || !petMarket) return null;
  const setupsMap = petMarket.petGrowthConfig?.setups || PET_GROWTH_SETUPS_CLIENT;
  const setupKey = overrides.setupKey || state.petSetup || 'endgame';
  const rawSetup = setupsMap[setupKey] || PET_GROWTH_SETUPS_CLIENT.endgame;
  const activeSlotAvailable = petModel.activeSlotAvailable !== false;
  const effectiveSetupKey = !activeSlotAvailable && rawSetup.isReindeerEngine ? 'diana' : setupKey;
  const setup = setupsMap[effectiveSetupKey] || PET_GROWTH_SETUPS_CLIENT.endgame;
  const boostOverride = overrides.boostOverride || state.petBoostOverride || 'auto';
  const useExpShare = overrides.useExpShare !== undefined ? overrides.useExpShare : state.includeExpShare;
  const includeSideLoot = overrides.includeSideLoot !== undefined ? overrides.includeSideLoot : state.includePetSideLoot;
  const derpyMult = state.snapshot?.mayor?.isDerpy ? 1.5 : 1.0;

  const grindSkill = petModel.grindSkill || 'Combat';
  const pXpHr = (petModel.playerXpHr?.[paceKey] ?? petModel.playerXpHr?.pf ?? 2.0) * derpyMult;
  const g0 = setup.basePg + (grindSkill === 'Combat' ? setup.falconPg : 0);
  const itemPrices = petMarket.boostItemPrices || {};
  const expSharePrice = petMarket.expShareItemPrice || 2900000;
  const expShareBreakEven = Math.round(expSharePrice * ((setup.baseShareRate + setup.itemShareBonus) / setup.itemShareBonus));
  const activePet = petModel.activePet || null;
  const sharePet = petModel.sharePet || activePet || null;

  const skillBonusMap = petMarket.petGrowthConfig?.skillBonus || { Mining: 1.5, Fishing: 1.5 };
  const bAct = petModel.skillBonusActive ?? skillBonusMap[grindSkill] ?? 1.0;
  const bShare = petModel.skillBonusShare ?? skillBonusMap[grindSkill] ?? 1.0;
  const mAct = petModel.matchActive ?? 1.0;
  const mShare = petModel.matchShare ?? 1.0;

  let chosenBoost = { key: 'none', name: 'None (+0 PG)', pg: 0, cost: 0 };
  let pgActive = g0;
  let activePetXpHr = 0;
  let activeCph = 0;
  let activeHoursPerPet = 0;
  let activeCpmx = 0;

  if (petModel.isAlchemyBurst && activePet) {
    const alch = petModel.alchemyMeta || petMarket.alchemySpeedVi || { alchWisdom: 115, netCostPerCane: 35000, eCanePrice: 52500 };
    const isReindeerAlch = Boolean(setup.isReindeerEngine && activeSlotAvailable);
    chosenBoost = isReindeerAlch
      ? { key: 'reindeer', name: 'Reindeer + Heph Relic + Chim V', pg: 0, cost: 0 }
      : pickOptimalBoostForPetClient(activePet.netProfit, 'Alchemy', g0, itemPrices, boostOverride);
    pgActive = g0 + chosenBoost.pg;
    const pgMult = 1 + pgActive / 100;
    const xpPerCane = 45000 * (1 + (alch.alchWisdom || 115) / 100) * pgMult * derpyMult;
    const canesPerPet = Math.ceil(activePet.xpNeeded / xpPerCane);
    const brewCost = canesPerPet * alch.netCostPerCane;
    const batchesHr = petModel.batchesPerHr?.[paceKey] ?? 4.0;
    const activeBatchNet = isReindeerAlch ? 0 : activePet.netProfit - chosenBoost.cost - brewCost;

    let shareBatchNet = 0;
    let shareRate = setup.baseShareRate;
    let useShareItem = false;
    let shareCpmx = 0;
    if (useExpShare && sharePet) {
      const rItem = setup.baseShareRate + setup.itemShareBonus;
      useShareItem = sharePet.netProfit > expShareBreakEven;
      shareRate = useShareItem ? rItem : setup.baseShareRate;
      const shNet = useShareItem ? Math.max(0, sharePet.netProfit - expSharePrice) : sharePet.netProfit;
      shareCpmx = Math.round(shNet / (sharePet.xpNeeded / 1e6));
      const grossShareBatch = shNet * shareRate * setup.shareSlots * (activePet.xpNeeded / sharePet.xpNeeded);
      shareBatchNet = isReindeerAlch ? grossShareBatch - brewCost : grossShareBatch;
    }

    activeCph = Math.max(0, activeBatchNet * batchesHr);
    const shareCph = Math.max(0, shareBatchNet * batchesHr);
    const purePetCph = Math.max(0, (activeBatchNet + shareBatchNet) * batchesHr);

    return {
      setupKey,
      effectiveSetupKey,
      setup,
      reindeerFallback: effectiveSetupKey !== setupKey,
      g0,
      pgActive,
      pgMult: Number(pgMult.toFixed(2)),
      pXpHr: Number(pXpHr.toFixed(2)),
      bAct,
      mAct,
      bShare,
      mShare,
      activeSlotAvailable,
      chosenBoost,
      activePet,
      sharePet,
      activePetXpHr: Number(((activePet.xpNeeded / 1e6) * batchesHr).toFixed(1)),
      shareXpHrTotal: Number(((activePet.xpNeeded / 1e6) * batchesHr * shareRate * (useExpShare ? setup.shareSlots : 0)).toFixed(1)),
      activeHoursPerPet: Number((1 / Math.max(0.1, batchesHr)).toFixed(2)),
      activeCpmx: isReindeerAlch ? 0 : Math.round(activeBatchNet / (activePet.xpNeeded / 1e6)),
      shareCpmx,
      activeCph,
      shareCph,
      shareSlots: useExpShare ? setup.shareSlots : 0,
      shareRatePct: Math.round(shareRate * 100),
      useShareItem,
      expSharePrice,
      expShareBreakEven,
      brewCostPerPet: Math.round(brewCost),
      canesPerPet,
      batchesHr,
      isAlchemyBurst: true,
      purePetCph,
      sideLootCph: 0,
      totalCph: purePetCph
    };
  }

  if (setup.isReindeerEngine && activeSlotAvailable) {
    chosenBoost = { key: 'reindeer', name: 'Reindeer + Heph Relic + Chim V', pg: 0, cost: 0 };
    pgActive = g0;
    activeCph = 0;
  } else if (activeSlotAvailable && activePet) {
    chosenBoost = pickOptimalBoostForPetClient(activePet.netProfit, grindSkill, g0, itemPrices, boostOverride);
    pgActive = g0 + chosenBoost.pg;
  }

  const pgMult = 1 + pgActive / 100;
  activePetXpHr = pXpHr * mAct * bAct * pgMult;

  if (!setup.isReindeerEngine && activeSlotAvailable && activePet) {
    const activeNet = Math.max(0, activePet.netProfit - chosenBoost.cost);
    activeCpmx = Math.round(activeNet / (activePet.xpNeeded / 1e6));
    activeCph = activePetXpHr * activeCpmx;
    activeHoursPerPet = (activePet.xpNeeded / 1e6) / Math.max(0.1, activePetXpHr);
  }

  let shareCph = 0;
  let shareRate = setup.baseShareRate;
  let useShareItem = false;
  let shareXpHrTotal = 0;
  let shareCpmx = 0;
  if (useExpShare && sharePet) {
    const rItem = setup.baseShareRate + setup.itemShareBonus;
    useShareItem = sharePet.netProfit > expShareBreakEven;
    shareRate = useShareItem ? rItem : setup.baseShareRate;
    const shareNet = useShareItem ? Math.max(0, sharePet.netProfit - expSharePrice) : sharePet.netProfit;
    shareCpmx = Math.round(shareNet / (sharePet.xpNeeded / 1e6));
    const shareXpPerSlot = pXpHr * mShare * bShare * pgMult * shareRate;
    shareXpHrTotal = shareXpPerSlot * setup.shareSlots;
    shareCph = shareXpHrTotal * shareCpmx;
  }

  const purePetCph = activeCph + shareCph;
  const sideLootCph = includeSideLoot ? (petModel.extraLootHr || 0) : 0;

  return {
    setupKey,
    effectiveSetupKey,
    setup,
    reindeerFallback: effectiveSetupKey !== setupKey,
    g0,
    pgActive,
    pgMult: Number(pgMult.toFixed(2)),
    pXpHr: Number(pXpHr.toFixed(2)),
    bAct,
    mAct,
    bShare,
    mShare,
    activeSlotAvailable,
    chosenBoost,
    activePet,
    sharePet,
    activePetXpHr: Number(activePetXpHr.toFixed(1)),
    shareXpHrTotal: Number(shareXpHrTotal.toFixed(1)),
    activeHoursPerPet: Number(activeHoursPerPet.toFixed(2)),
    activeCpmx,
    shareCpmx,
    activeCph,
    shareCph,
    shareSlots: useExpShare ? setup.shareSlots : 0,
    shareRatePct: Math.round(shareRate * 100),
    useShareItem,
    expSharePrice,
    expShareBreakEven,
    isAlchemyBurst: false,
    purePetCph,
    sideLootCph,
    totalCph: purePetCph + sideLootCph
  };
}

function recalcWithSuccessOverride(t, pObj, overrideP, paceKey = state.paceMode) {
  const emp = t.empirical;
  const wm = emp?.wikiMath || null;
  const mfInfo = emp?.magicFind || {};
  const isSlayer = Boolean(wm?.isSlayer || emp?.rngMeter?.isSlayer || t.category === 'Slayer');
  const slayerBonus = isSlayer && state.includeSlayerMfBonus ? (wm?.slayerBonusMf || mfInfo.slayerBonusMf || 10) : 0;
  const userMf = Math.max(0, Math.min(500, Math.round(Number(state.magicFind) || 0)));
  const effMf = Math.min(500, userMf + slayerBonus);
  const mfMult = 1 + effMf / 100;
  const isMfAffected = Boolean(wm ? wm.mfAffected : mfInfo.affected);
  const hasPartialMf = Boolean(wm && !wm.mfAffected && wm.mfScalableBaseEv > 0);
  const petMarket = state.snapshot?.petMarket || null;

  // Case A: Primary Pet Leveling Task (driven live by SkyBlock 0.28 Pet Growth math)
  if (emp?.petModel && petMarket) {
    const petEval = evaluatePetModelClient(emp.petModel, petMarket, paceKey, {
      includeSideLoot: state.includePetSideLoot
    });
    const cph = petEval ? petEval.totalCph : pObj?.coinsPerHour || t.coinsPerHour;
    const cycleText = petEval
      ? petEval.isAlchemyBurst
        ? `${petEval.batchesHr} batches/h · ${petEval.canesPerPet} canes`
        : petEval.setup?.isReindeerEngine
        ? `${petEval.shareXpHrTotal}M Share XP/h · 402 PG`
        : `${petEval.activePetXpHr}M Pet XP/h · ${petEval.pgActive} PG`
      : pObj?.cycleLabel || '—';

    return {
      cph,
      baseMethodCph: cph,
      communityCph: cph,
      hybridCph: null,
      pureWikiCph: null,
      activeDatasetUsed: 'community',
      hasWiki: false,
      deltaHybridVsCommPct: null,
      effMf,
      slayerBonus,
      mfMult,
      isMfAffected: false,
      hasPartialMf: false,
      evPerUnit: petEval?.activeCpmx || 0,
      commEv: petEval?.activeCpmx || 0,
      wikiGrossEv: 0,
      wikiNetEv: 0,
      wikiFullEv: 0,
      liveMeterFullEv: 0,
      liveMeterBoost: null,
      liveKismetEv: 0,
      feeDrain: 0,
      rate: petEval ? (petEval.isAlchemyBurst ? petEval.batchesHr : petEval.activePetXpHr) : 0,
      hybridRate: 0,
      theoRate: 0,
      sPct: 100,
      dragPct: 0,
      cycleLabel: cycleText,
      cycleText,
      isPetTask: true,
      petEval,
      passivePetEval: null,
      passivePetBonusHr: 0,
      petBonusAdded: 0
    };
  }

  if (!pObj) {
    return {
      cph: t.coinsPerHour,
      baseMethodCph: t.coinsPerHour,
      communityCph: t.coinsPerHour,
      hybridCph: null,
      pureWikiCph: null,
      activeDatasetUsed: 'community',
      hasWiki: false,
      effMf,
      slayerBonus,
      mfMult,
      isMfAffected,
      hasPartialMf,
      rate: 0,
      sPct: 100,
      dragPct: 0,
      cycleLabel: '—',
      cycleText: '—',
      isPetTask: false,
      petEval: null,
      passivePetEval: null,
      passivePetBonusHr: 0,
      petBonusAdded: 0
    };
  }

  const useMeter = state.includeRngMeter;
  const useKismet = state.includeKismet;

  let baseCommCph = pObj.coinsPerHour;
  let rate = pObj.ratePerHour;
  let sPct = pObj.successRatePct ?? 100;
  let dragPct = pObj.failDragPct ?? 0;
  let cycleLabel = pObj.cycleLabel || '—';
  let effSPlus = pObj.ratePerHour || 0;
  let rewardEq = pObj.rewardEqRatePerHour || pObj.ratePerHour || 0;
  let feeDrain = 0;
  let commEv = emp?.evPerUnit || 0;

  if (emp?.supportsSuccessOverride) {
    if (!useMeter && emp.rngMeterMarginalEv > 0) commEv = Math.max(0, commEv - emp.rngMeterMarginalEv);
    if (!useKismet && emp.kismetBonusEv > 0) commEv = Math.max(0, commEv - emp.kismetBonusEv);

    let p = pObj.successRate ?? 1;
    let timeMult = 1;
    if (overrideP != null) {
      p = Math.max(0.1, Math.min(1, overrideP));
    } else if (emp.supportsLearningCurve && emp.learn) {
      const lc = applyLearningCurveClient(p, emp.learn, state.experienceLevel);
      p = lc.p;
      timeMult = lc.timeMult;
    }

    const tOk = (pObj.cycleSec || 180) * timeMult;
    const tFail = (pObj.failCycleSec || tOk) * timeMult;
    const salv = emp.salvageRatio || 0;
    const expT = p * tOk + (1 - p) * tFail;
    effSPlus = (3600 * p) / expT;
    rewardEq = (3600 * (p + (1 - p) * salv)) / expT;
    const naive = 3600 / (pObj.cycleSec || 180);
    dragPct = Number(Math.max(0, (1 - rewardEq / naive) * 100).toFixed(1));
    feeDrain = emp.questFee > 0 ? emp.questFee * ((1 - p) / p) : 0;
    baseCommCph = emp.questFee > 0 ? Math.max(0, (commEv - feeDrain) * effSPlus) : Math.max(0, commEv * rewardEq);
    rate = Number(effSPlus.toFixed(2));
    sPct = Math.round(p * 100);
    cycleLabel = fmtSec(tOk);
  }

  // Apply relative post-0.27.3 Magic Find adjustment to Community Telemetry on MF-affected tasks
  const commRefMf = Math.min(500, 175 + (isSlayer ? 10 : 0));
  const commMfRatio = mfInfo.affected ? (1 + effMf / 100) / (1 + commRefMf / 100) : 1;
  const communityCph = Math.max(0, baseCommCph * commMfRatio);

  // Evaluate Post-0.27.3 / 0.28 Wiki Drop Table live at current MF, RNG Meter & Kismet
  let hybridCph = null;
  let pureWikiCph = null;
  let wikiGrossEv = 0;
  let wikiNetEv = 0;
  let wikiFullEv = 0;
  let liveMeterFullEv = 0;
  let liveMeterBoost = null;
  let liveKismetEv = 0;
  let hybridRate = rate;
  let theoRate = rate;

  if (wm) {
    wikiGrossEv = (wm.fixedEv || 0) + (wm.mfScalableBaseEv || 0) * mfMult;
    wikiNetEv = Math.max(0, wikiGrossEv - (wm.costPerUnit || 0));

    if (useMeter && emp?.rngMeter?.best) {
      const best = emp.rngMeter.best;
      if (emp.rngMeter.isSlayer) {
        liveMeterBoost = calcRngMeterClient(best.rawBaseProb || best.baseProb, best.reqXp, emp.rngMeter.xpPerRun, mfMult);
        liveMeterFullEv = liveMeterBoost.deltaProb * best.netProfit;
      } else {
        liveMeterFullEv = emp.rngMeterFullEv || best.fullMeterEvPerRun || 0;
      }
    }
    liveKismetEv = useKismet ? (wm.kismetBonusEv || emp?.kismetBonusEv || 0) : 0;
    wikiFullEv = wikiNetEv + liveMeterFullEv + liveKismetEv;
    theoRate = wm.theoreticalRates?.[paceKey] ?? wm.theoreticalRates?.pf ?? 1;

    if (emp?.supportsSuccessOverride) {
      hybridRate = Number((emp.questFee > 0 ? effSPlus : rewardEq).toFixed(2));
      hybridCph = emp.questFee > 0 ? Math.max(0, (wikiFullEv - feeDrain) * effSPlus) : Math.max(0, wikiFullEv * rewardEq);
    } else {
      hybridRate = wm.empiricalRates?.[paceKey] ?? wm.empiricalRates?.pf ?? theoRate;
      hybridCph = Math.max(0, wikiFullEv * hybridRate);
    }
    pureWikiCph = Math.max(0, wikiFullEv * theoRate);
  }

  // Case B: Toggleable Passive 0.28 Pet Leveling Overlay for all skill-XP Active Methods
  const passivePetEval =
    emp?.passivePetXp && petMarket
      ? evaluatePetModelClient(emp.passivePetXp, petMarket, paceKey, { includeSideLoot: false })
      : null;
  const passivePetBonusHr = passivePetEval ? Math.round(passivePetEval.purePetCph) : 0;
  const petBonusAdded = state.includePetLeveling && passivePetBonusHr > 0 ? passivePetBonusHr : 0;

  const hasWiki = Boolean(wm);
  const activeDatasetUsed =
    state.datasetMode === 'hybrid' && hasWiki
      ? 'hybrid'
      : state.datasetMode === 'wiki' && hasWiki
      ? 'wiki'
      : 'community';

  const baseMethodCph =
    activeDatasetUsed === 'hybrid'
      ? hybridCph
      : activeDatasetUsed === 'wiki'
      ? pureWikiCph
      : communityCph;
  const cph = baseMethodCph + petBonusAdded;

  const deltaHybridVsCommPct =
    hasWiki && communityCph > 100000 ? Number((((hybridCph - communityCph) / communityCph) * 100).toFixed(1)) : null;

  let cycleText = cycleLabel;
  if (emp?.supportsSuccessOverride) {
    cycleText =
      activeDatasetUsed === 'wiki'
        ? `Theo · ${theoRate} ${wm.unitLabel} · 100% ok`
        : `${cycleLabel} · ${rate} ${emp.unitLabel} · ${sPct}% ok`;
  } else if (hasWiki) {
    cycleText =
      activeDatasetUsed === 'wiki'
        ? `Theo · ${theoRate} ${wm.unitLabel}`
        : activeDatasetUsed === 'hybrid'
        ? `Emp · ${hybridRate} ${wm.unitLabel}`
        : cycleLabel;
  }

  return {
    cph,
    baseMethodCph,
    communityCph,
    hybridCph,
    pureWikiCph,
    activeDatasetUsed,
    hasWiki,
    deltaHybridVsCommPct,
    effMf,
    slayerBonus,
    mfMult,
    isMfAffected,
    hasPartialMf,
    evPerUnit: activeDatasetUsed === 'community' ? commEv : wikiFullEv,
    commEv,
    wikiGrossEv,
    wikiNetEv,
    wikiFullEv,
    liveMeterFullEv,
    liveMeterBoost,
    liveKismetEv,
    feeDrain,
    rate: activeDatasetUsed === 'wiki' ? theoRate : activeDatasetUsed === 'hybrid' ? hybridRate : rate,
    hybridRate,
    theoRate,
    sPct: activeDatasetUsed === 'wiki' ? 100 : sPct,
    dragPct: activeDatasetUsed === 'wiki' ? 0 : dragPct,
    cycleLabel,
    cycleText,
    isPetTask: false,
    petEval: null,
    passivePetEval,
    passivePetBonusHr,
    petBonusAdded
  };
}

function renderGameplay(s, el) {
  const cat = state.subTab.gameplay;
  const pace = state.paceMode;
  const paceLabel = pace === 'perm' ? 'Perm / Endgame' : pace === 'chill' ? 'Chill / Budget' : 'Realistic / PF';
  const expLabels = { new: 'New (<100)', intermediate: 'Dev (100–500)', experienced: 'Exp (500–2k)', veteran: 'Vet (2k+)' };
  const expLabel = expLabels[state.experienceLevel] || 'Exp (500–2k)';
  const dsLabels = { hybrid: 'Hybrid', wiki: 'Wiki Math', community: 'Community' };
  const dsLabel = dsLabels[state.datasetMode] || 'Hybrid';
  const ovP = state.customSuccessRate;
  const curMf = Math.max(0, Math.min(500, Math.round(Number(state.magicFind) || 0)));

  // Category-Specific Intelligence Strips
  let stripHtml = '';
  const db = s.dungeonBenchmarks;

  if (db?.floors && (cat === 'ALL' || cat === 'Dungeon')) {
    const order = ['F5', 'F6', 'F7', 'M3', 'M4', 'M5', 'M6', 'M7'];
    const bySlug = new Map((s.activeTasks || []).map((t) => [t.slug.toUpperCase(), t]));
    stripHtml = `
      ${
        cat === 'ALL'
          ? `<div style="padding:8px 16px; border-bottom:1px solid var(--border); background:var(--bg-surface); font-size:12px; color:var(--text-secondary); display:flex; justify-content:space-between; flex-wrap:wrap; gap:8px;">
               <span><strong>Active Dataset: ${esc(dsLabel)}</strong> · ${
                 state.datasetMode === 'hybrid'
                   ? 'Empirical kill/clear speeds &amp; fail rates × Post-0.27.3/0.28 Wiki Drop Tables'
                   : state.datasetMode === 'wiki'
                   ? 'Clean theoretical benchmark speeds × Post-0.27.3/0.28 Wiki Drop Tables (zero PF fail drag)'
                   : 'SkyCofl community-tracked drop rates re-priced live (with relative 0.27.3 MF scaling)'
               }</span>
               <span class="mono val-muted">0.27.3 MF: <strong class="val-gold">${curMf}/500</strong> (${(1 + curMf / 100).toFixed(2)}× Fortune · Slayers ${state.includeSlayerMfBonus ? '+10 MF' : '+0'})</span>
             </div>`
          : ''
      }
      <div class="bench-strip">
        <div class="bench-head">
          <span class="bench-title">Catacombs Benchmarks (&gt;${db.minCompletionsFilter || 20} Comps · Learning Curve + Shards + Wiki RNG Meter + Kismet)</span>
          <span class="bench-sub">Exp: <strong class="val-gold">${expLabel}</strong> · Pace: <strong class="val-gold">${paceLabel}</strong> · Kismet: <strong class="val-gold">${fmtCoins(s.kismetPrice || 1500000)}</strong> · <span class="val-muted">Chests NOT MF-affected</span></span>
        </div>
        <div class="bench-grid">
          ${order
            .map((fl) => {
              const b = db.floors[fl];
              if (!b) return '';
              const p = b.paces[pace] || b.paces.pf;
              const lc = ovP != null ? { p: ovP, timeMult: 1 } : applyLearningCurveClient(p.sPlusRate, b.learn, state.experienceLevel);
              const tOk = p.totalCycleSec * lc.timeMult;
              const tFail = p.failCycleSec * lc.timeMult;
              const expT = lc.p * tOk + (1 - lc.p) * tFail;
              const effRate = Number(((3600 * lc.p) / expT).toFixed(2));
              const req = (3600 * (lc.p + (1 - lc.p) * (b.salvageRatio || 0))) / expT;
              const sPct = Math.round(lc.p * 100);
              const dragPct = Number(Math.max(0, (1 - req / p.naiveRunsPerHour) * 100).toFixed(1));
              const dTask = bySlug.get(fl);
              const kism = dTask?.empirical?.kismet;
              const rng = dTask?.empirical?.rngMeter?.best;
              return `
                <div class="bench-card">
                  <div class="bench-floor">
                    <span>${fl}</span>
                    <span class="badge ${sPct >= 88 ? 'badge-green' : sPct >= 70 ? 'badge-amber' : 'badge-red'}" style="font-size:10px;">${sPct}% S+ · n=${b.profilesOver20}</span>
                  </div>
                  <div class="bench-metric">Eff. S+: <strong class="val-gold">${effRate}/hr</strong> <span class="val-muted">(${fmtSec(tOk)} · −${dragPct}%)</span></div>
                  <div style="font-size:10.5px; color:var(--text-secondary);">
                    ${kism ? (kism.isProfitable ? `<span class="val-green">Kismet +${fmtCoins(kism.netEvPerRun)}</span>` : `<span class="val-muted">Skip Kismet</span>`) : ''}
                    ${rng ? ` · Meter: <strong>${esc(rng.name.split(' ')[0])}</strong>` : ''}
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      </div>
    `;
  } else if (cat === 'Slayer') {
    const slMf = Math.min(500, curMf + (state.includeSlayerMfBonus ? 10 : 0));
    stripHtml = `
      <div class="bench-strip">
        <div class="bench-head">
          <span class="bench-title">SkyBlock 0.27.3 Magic Find Rework &amp; 0.28 Overworld Slayers (Incl. Sven T5)</span>
          <span class="bench-sub">Effective Slayer MF: <strong class="val-gold">${slMf}/500 (${(1 + slMf / 100).toFixed(2)}× Fortune)</strong> · Dataset: <strong class="val-gold">${esc(dsLabel)}</strong></span>
        </div>
        <div style="font-size:12px; color:var(--text-secondary); margin-top:4px;">
          <strong>Post-0.27.3 Mechanics:</strong> Magic Find scales <strong>ALL</strong> unified boss drops (including 100% Boss Tokens &amp; Demonlord/Packmaster Shards) like Fortune up to the <strong>500 MF cap</strong>, with Slayer Lv.9 granting <strong>+10 Slayer MF</strong>. SkyBlock 0.28 <strong>Slayer Fragments</strong> (Packmaster Attribute) are <em>not</em> affected by MF and stay fixed in the Wiki table.
        </div>
      </div>
    `;
  } else if (cat === 'Fishing') {
    stripHtml = `
      <div class="bench-strip">
        <div class="bench-head">
          <span class="bench-title">SkyBlock 0.27.3 Magic Find &amp; 0.28 Fishing Outpost Revamp</span>
          <span class="bench-sub">Active MF: <strong class="val-gold">${curMf}/500 (${(1 + curMf / 100).toFixed(2)}×)</strong> · Dataset: <strong class="val-gold">${esc(dsLabel)}</strong></span>
        </div>
        <div style="font-size:12px; color:var(--text-secondary); margin-top:4px;">
          <strong>Post-0.27.3 / 0.28 Rules:</strong> Lootshare uses <strong>your own Magic Find</strong>; 0.28 replaced Pet Luck with <strong>Pet Growth</strong> (wild Sea Creature pets drop as COMMON &amp; scale purely with MF); Hub Water Fishing Speed is capped at <strong>100 FS</strong> (~105 SC/hr) with new Hub Guardian &amp; Water Hydra drops.
        </div>
      </div>
    `;
  } else if (cat === 'Kuudra' && s.kuudraKeys) {
    const kList = ['kuudra-t1', 'kuudra-t2', 'kuudra-t3', 'kuudra-t4', 'kuudra-t5'].map((k) => s.kuudraKeys[k]).filter(Boolean);
    stripHtml = `
      <div class="bench-strip">
        <div class="bench-head">
          <span class="bench-title">Live Kuudra Key Costs (Deducted Per Clear) &amp; Learning Curve (${expLabel})</span>
          <span class="bench-sub">Cheaper Emissary Faction: <strong class="val-gold">${esc(kList[0]?.cheaperFaction || 'Mage')}</strong> · Paid/Free Chests NOT MF-Affected · Tier Guard Active</span>
        </div>
        <div class="bench-grid" style="grid-template-columns:repeat(auto-fit, minmax(180px, 1fr));">
          ${kList
            .map(
              (k) => `
            <div class="bench-card">
              <div class="bench-floor"><span>T${k.tier} ${esc(k.name.replace(' Kuudra Key', ''))}</span><span class="badge badge-gold">−${fmtCoins(k.totalKeyCost)}</span></div>
              <div class="bench-metric" style="font-size:11px;">${fmtCoins(k.coinFee)} + ${k.matQty}× mat + 2★</div>
              <div style="font-size:10.5px; color:var(--text-muted);">+${k.guaranteedKraken}× Kraken Shard (${fmtCoins(k.krakenEvPerRun)})</div>
            </div>
          `
            )
            .join('')}
        </div>
      </div>
    `;
  } else if (cat === 'Shard Hunting') {
    const shTasks = (s.activeTasks || []).filter((t) => t.category === 'Shard Hunting');
    const pbhCount = shTasks.filter((t) => t.empirical?.shardHunting?.requiresPocketBlackHole).length;
    const fastCount = shTasks.length - pbhCount;
    stripHtml = `
      <div class="bench-strip">
        <div class="bench-head">
          <span class="bench-title">Shard Hunting — Pocket Black Hole Slowdown Audit</span>
          <span class="bench-sub"><strong class="val-green">${fastCount} No-PBH Methods</strong> (Lasso / Net / Safari / Honey) vs <strong class="val-amber">${pbhCount} Pocket Black Hole Methods</strong> (−22% to −40% capture drag)</span>
        </div>
        <div style="font-size:12px; color:var(--text-secondary); margin-top:4px;">
          Combat shards requiring <strong>Huntaxe + Pocket Black Hole</strong> cannot be AoE one-tapped — absorbing each mob slows kills/hr unless you max <strong>Python X (+50% Black Hole speed)</strong>, <strong>King Cobra X (+10% BH HF)</strong>, and Medium/Large Black Hole.
        </div>
      </div>
    `;
  } else if (cat === 'Foraging') {
    const bp = s.petMarket?.bestBySkill?.Foraging;
    stripHtml = `
      <div class="bench-strip">
        <div class="bench-head">
          <span class="bench-title">2026 Foraging Meta (Galatea Fig/Mangrove + Torrhus Canyon Helix + Contests)</span>
          <span class="bench-sub">Logs/Gifts/Coupons scale with HOTF 7–8 Sweep (max 1400) &amp; Fortune (max 2076) · Not MF-affected</span>
        </div>
        <div style="font-size:12px; color:var(--text-secondary); margin-top:4px;">
          <strong>SkyBlock 0.28 Pet Growth Synergy:</strong> Raw Fig/Mangrove/Helix drops earn ~18–34M/hr on maxed setups, while stacking <strong>10.5–15M Foraging XP/hr</strong> with Epic Foraging Boost (+60 PG · ~201k) + Exp Share${bp ? ` (top live: <strong class="val-gold">${esc(bp.name)} @ ${fmtCoins(bp.netCpmxOptimal || bp.safeCoinsPerMillionXp)}/1M XP</strong>)` : ''} adds huge passive hourly profit! Toggle <em>"+ Pet Leveling"</em> above to add it live.
        </div>
      </div>
    `;
  } else if (cat === 'Pet Leveling' && s.petMarket?.pets?.length) {
    const pm = s.petMarket;
    const activeSetupObj = pm.petGrowthConfig?.setups?.[state.petSetup] || PET_GROWTH_SETUPS_CLIENT[state.petSetup] || PET_GROWTH_SETUPS_CLIENT.endgame;
    const topPets = pm.pets.slice(0, 8);
    stripHtml = `
      <div class="bench-strip">
        <div class="bench-head">
          <span class="bench-title">SkyBlock 0.28 Pet Growth Market (Unskinned Liquid BIN Spreads · Full 2–3.5% BIN Tax)</span>
          <span class="bench-sub">Setup: <strong class="val-gold">${esc(activeSetupObj.label)}</strong> · Side Loot: <strong class="${state.includePetSideLoot ? 'val-green' : 'val-muted'}">${state.includePetSideLoot ? 'Included' : 'Pure Pet Profit Only'}</strong></span>
        </div>
        <div style="font-size:11.5px; color:var(--text-secondary); margin:4px 0 8px; display:flex; flex-wrap:wrap; gap:6px 14px;">
          <span><strong>Mining &amp; Fishing:</strong> 1.5× Pet XP</span>
          <span><strong>Combat Epic (+60) vs Rare (+45) BE:</strong> <span class="mono val-gold">&gt;${fmtCoins(pm.combatEpicVsRareBreakEven || 48500000)}</span> net</span>
          <span><strong>Exp Share Item (${fmtCoins(pm.expShareItemPrice || 2900000)}) BE:</strong> <span class="mono val-gold">${fmtCoins(pm.expShareBreakEvenNormal || 7150000)}</span> (Normal) / <span class="mono val-gold">${fmtCoins(pm.expShareBreakEvenDiana || 9090000)}</span> (Diana)</span>
          ${pm.alchemySpeedVi ? `<span><strong>Alchemy Speed VI Brew:</strong> <span class="mono val-green">${fmtCoins(pm.alchemySpeedVi.brewCostPerLv100Pet)}</span>/Lv.100 (${pm.alchemySpeedVi.canesPerLv100Pet} canes)</span>` : ''}
        </div>
        <div class="bench-grid" style="grid-template-columns:repeat(auto-fit, minmax(195px, 1fr));">
          ${topPets
            .map(
              (p) => `
            <div class="bench-card">
              <div class="bench-floor">
                <span>${esc(p.name)}</span>
                <span class="badge ${p.liquidity === 'High' ? 'badge-green' : p.liquidity === 'Medium' ? 'badge-blue' : 'badge-amber'}" style="font-size:10px;">${esc(p.skill)}</span>
              </div>
              <div class="bench-metric"><strong class="val-gold">${fmtCoins(p.netCpmxOptimal || p.safeCoinsPerMillionXp)}</strong> <span class="val-muted">/ 1M XP</span></div>
              <div style="font-size:10.5px; color:var(--text-muted);">L${p.loLvl} ${fmtCoins(p.buyPrice)} → L${p.hiLvl} ${fmtCoins(p.sellPrice)} (−${p.ahTaxPct || 3}% tax = +${fmtCoins(p.netProfit)})</div>
              <div style="font-size:10px; color:var(--text-secondary); margin-top:2px;">Boost: <strong>${esc((p.optimalBoost?.name || 'Optimal').split(' (')[0])}</strong> · ${p.useExpShareNormal ? '<span class="val-green">Exp Share +EV</span>' : '<span class="val-muted">Free Share Only</span>'}</div>
            </div>
          `
            )
            .join('')}
        </div>
      </div>
    `;
  }

  const knownCats = new Set(['Dungeon', 'Kuudra', 'Slayer', 'Mining', 'Farming', 'Foraging', 'Fishing', 'Shard Hunting', 'Pet Leveling']);
  const rows = s.activeTasks
    .map((t) => {
      const pObj = t.empirical?.paces?.[pace];
      const adj = recalcWithSuccessOverride(t, pObj, ovP, pace);
      return { ...t, adjCph: adj.cph, adjMeta: adj, cycleText: adj.cycleText, activePaceObj: pObj };
    })
    .filter((t) => {
      if (state.wikiTablesOnly && !t.adjMeta.hasWiki) return false;
      if (cat === 'Other') {
        if (knownCats.has(t.category)) return false;
      } else if (cat !== 'ALL' && t.category !== cat) {
        return false;
      }
      if (cat === 'Shard Hunting' && state.shardToolFilter !== 'all') {
        const isPbh = Boolean(t.empirical?.shardHunting?.requiresPocketBlackHole);
        if (state.shardToolFilter === 'pbh' && !isPbh) return false;
        if (state.shardToolFilter === 'no_pbh' && isPbh) return false;
      }
      return matchesSearch(t.name, t.category, t.where, t.island, t.description, (t.requirements || []).join(' '));
    })
    .sort((a, b) => b.adjCph - a.adjCph);

  if (!rows.length) {
    el.innerHTML = `${stripHtml}<div class="empty-state">No gameplay methods match your search, category, or Wiki Tables filter.</div>`;
    return;
  }

  const renderMethodTags = (t) => {
    const emp = t.empirical || {};
    const adj = t.adjMeta;
    const out = [];
    if (adj.isPetTask && adj.petEval) {
      out.push(`<span class="badge badge-gold" style="font-size:10px;" title="SkyBlock 0.28 Pet Growth additive multiplier">${adj.petEval.pgActive} PG (${adj.petEval.pgMult.toFixed(2)}×)</span>`);
      out.push(`<span class="badge badge-green" style="font-size:10px;" title="Optimal/Selected 0.28 Boost Item">${esc(adj.petEval.chosenBoost.name.split(' (')[0])}</span>`);
      if (adj.petEval.isAlchemyBurst) {
        out.push(`<span class="badge badge-amber" style="font-size:10px;" title="Burst arbitrage strictly capped by AH Lv.100 pet daily volume">AH Vol Capped</span>`);
      } else if (adj.petEval.shareSlots > 0) {
        out.push(`<span class="badge badge-blue" style="font-size:10px;">${adj.petEval.shareSlots}×${adj.petEval.shareRatePct}% Share</span>`);
      }
      return out.join(' ');
    }
    if (adj.hasWiki) {
      if (adj.activeDatasetUsed === 'hybrid') {
        out.push(`<span class="badge badge-gold" style="font-size:10px;" title="Empirical kill/clear rates × Post-0.27.3/0.28 Wiki Drop Table">Hybrid</span>`);
      } else if (adj.activeDatasetUsed === 'wiki') {
        out.push(`<span class="badge badge-blue" style="font-size:10px;" title="Clean theoretical rates × Post-0.27.3/0.28 Wiki Drop Table">Wiki Math</span>`);
      } else {
        out.push(`<span class="badge badge-muted" style="font-size:10px;" title="Wiki table available — switch Dataset to Hybrid or Wiki Math to compare">Wiki Avail.</span>`);
      }
    } else {
      out.push(`<span class="badge badge-muted" style="font-size:10px;" title="Community telemetry only (no discrete Wiki drop table)">Telemetry</span>`);
    }
    if (adj.isMfAffected) {
      out.push(`<span class="badge badge-green" style="font-size:10px;" title="${esc(emp.magicFind?.note || 'Post-0.27.3 Magic Find Fortune scaling')}">${adj.effMf} MF · ${adj.mfMult.toFixed(2)}×</span>`);
    } else if (adj.hasWiki && !emp.wikiMath?.mfAffected) {
      out.push(`<span class="badge badge-muted" style="font-size:10px;" title="${esc(emp.magicFind?.note || 'Chests are not affected by Magic Find')}">No Chest MF</span>`);
    }
    if (emp.shardHunting) {
      out.push(
        emp.shardHunting.requiresPocketBlackHole
          ? `<span class="badge badge-red" style="font-size:10px;" title="${esc(emp.shardHunting.note)}">Black Hole (Slows)</span>`
          : `<span class="badge badge-green" style="font-size:10px;" title="${esc(emp.shardHunting.note)}">${esc(emp.shardHunting.shortBadge)}</span>`
      );
    }
    if (emp.kismet) {
      out.push(
        emp.kismet.isProfitable
          ? `<span class="badge badge-green" style="font-size:10px;">Kismet +${fmtCoins(emp.kismet.netEvPerRun)}</span>`
          : `<span class="badge badge-muted" style="font-size:10px;">Skip Kismet</span>`
      );
    }
    if (emp.keyCostPerRun > 0) {
      out.push(`<span class="badge badge-amber" style="font-size:10px;">Key −${fmtCoins(emp.keyCostPerRun)}</span>`);
    }
    if (emp.tierAdjustments?.length) {
      out.push(`<span class="badge badge-gold" style="font-size:10px;" title="Illogical lower-tier book prices capped at ≤ 0.5× higher tier">Tier Guard</span>`);
    }
    if (adj.petBonusAdded > 0) {
      out.push(`<span class="badge badge-green" style="font-size:10px;" title="Passive 0.28 Pet Leveling stacked onto hourly profit">+Pets Active</span>`);
    } else if (!state.includePetLeveling && adj.passivePetBonusHr >= 400000) {
      out.push(`<span class="badge badge-green" style="font-size:10px;" title="Check + Pet Leveling above to stack this SkyBlock 0.28 Pet Growth bonus">+${fmtCoins(adj.passivePetBonusHr)}/h w/ Pets</span>`);
    }
    return out.join(' ');
  };

  el.innerHTML = `
    ${stripHtml}
    <div class="table-scroll">
      <table class="data-table">
        <thead>
          <tr>
            <th>#</th>
            <th>Method &amp; Mechanics</th>
            <th>Category</th>
            <th class="num">Coins/Hr (${dsLabel})</th>
            <th class="num">Eff. Rate &amp; Clear %</th>
            <th>Math</th>
          </tr>
        </thead>
        <tbody>
          ${rows
            .map((t, i) => {
              const adj = t.adjMeta;
              let altLine = '';
              if (adj.isPetTask && adj.petEval) {
                const pe = adj.petEval;
                altLine = `<span style="font-size:10.5px; color:var(--text-muted);">Pure: ${fmtCoins(pe.purePetCph)}/h${pe.sideLootCph > 0 ? ` · Loot: +${fmtCoins(pe.sideLootCph)}/h` : ''}</span>`;
              } else {
                if (adj.petBonusAdded > 0) {
                  altLine += `<span style="font-size:10.5px; color:var(--green);">+${fmtCoins(adj.petBonusAdded)}/h pets</span>`;
                }
                if (adj.hasWiki) {
                  if (state.datasetMode === 'community') {
                    altLine += `<span style="font-size:10.5px; color:var(--blue);">Hybrid: ${fmtCoins(adj.hybridCph + adj.petBonusAdded)}/h</span>`;
                  } else {
                    altLine += `<span style="font-size:10.5px; color:var(--text-muted);">Comm: ${fmtCoins(adj.communityCph + adj.petBonusAdded)}/h</span>`;
                  }
                }
              }
              return `
            <tr data-idx="${i}">
              <td class="mono val-muted">${i + 1}</td>
              <td>
                <div class="item-cell" style="max-width:236px;">
                  <span class="item-title">${esc(t.name)}</span>
                  <span class="item-sub">${esc(t.where || t.island)}${t.warp ? ` · <span class="mono">${esc(t.warp)}</span>` : ''} ${renderMethodTags(t)}</span>
                </div>
              </td>
              <td>
                <div style="display:flex; flex-direction:column; gap:2px; align-items:flex-start;">
                  <span class="badge badge-blue">${esc(t.category)}</span>
                  <span style="font-size:10.5px; color:var(--text-muted);">${t.contributors}p · ${t.communityTrackedHours.toFixed(0)}h</span>
                </div>
              </td>
              <td class="num">
                <div class="cost-compare">
                  <span class="val-gold">${fmtCoins(t.adjCph)}/hr</span>
                  ${altLine}
                  ${adj.dragPct > 0 ? `<span style="font-size:10.5px; color:var(--amber);">−${adj.dragPct}% drag</span>` : ''}
                </div>
              </td>
              <td class="num val-muted" style="font-size:12px;">${esc(t.cycleText)}</td>
              <td><button class="btn-exec" type="button">Math →</button></td>
            </tr>
          `;
            })
            .join('')}
        </tbody>
      </table>
    </div>
  `;

  el.querySelectorAll('tbody tr').forEach((tr) => {
    tr.addEventListener('click', () => {
      const t = rows[Number(tr.dataset.idx)];
      const adj = t.adjMeta;
      openPlaybook(
        t.name,
        `${t.category} · ${t.empirical?.modelType || 'Empirical Model'}`,
        t.drops[0]?.itemTag || null,
        t.playbook,
        [
          { label: adj.isPetTask ? `Total (${paceLabel})` : `${dsLabel}${adj.petBonusAdded > 0 ? '+Pets' : ''} (${paceLabel})`, val: `${fmtCoins(t.adjCph)}/hr`, cls: 'val-gold' },
          {
            label: adj.isPetTask
              ? '0.28 Pet Growth'
              : adj.isMfAffected
              ? '0.27.3 Magic Find'
              : t.empirical?.supportsSuccessOverride
              ? 'Clear / S+ Rate'
              : 'Active Rate',
            val: adj.isPetTask && adj.petEval
              ? `${adj.petEval.pgActive} PG (${adj.petEval.pgMult.toFixed(2)}×)`
              : adj.isMfAffected
              ? `${adj.effMf} MF (${adj.mfMult.toFixed(2)}×)`
              : t.empirical?.supportsSuccessOverride
              ? `${adj.sPct}% (−${adj.dragPct}% drag)`
              : adj.cycleText
          },
          {
            label: adj.isPetTask
              ? 'Pure Pet Profit'
              : adj.petBonusAdded > 0
              ? 'Passive Pet Bonus'
              : adj.hasWiki
              ? 'Community Telemetry'
              : t.empirical?.keyCostPerRun > 0
              ? 'Kuudra Key / Clear'
              : t.empirical?.kismet
              ? 'Kismet Reroll'
              : 'Tracked Sample',
            val: adj.isPetTask && adj.petEval
              ? `${fmtCoins(adj.petEval.purePetCph)}/hr`
              : adj.petBonusAdded > 0
              ? `+${fmtCoins(adj.petBonusAdded)}/hr`
              : adj.hasWiki
              ? `${fmtCoins(adj.communityCph)}/hr`
              : t.empirical?.keyCostPerRun > 0
              ? `−${fmtCoins(t.empirical.keyCostPerRun)}`
              : t.empirical?.kismet
              ? t.empirical.kismet.isProfitable
                ? `+${fmtCoins(t.empirical.kismet.netEvPerRun)}/S+`
                : 'Skip (−EV)'
              : `${t.contributors}p (${t.communityTrackedHours.toFixed(0)}h)`
          }
        ],
        {
          drops: t.drops,
          requirements: t.requirements,
          cphBreakdown: t.cphBreakdown,
          empirical: t.empirical,
          liveTask: t
        }
      );
    });
  });
}

function renderMinions(s, el) {
  const slots = state.minionSlots;
  const catFilter = state.subTab.minions || 'ALL';
  const specs = s.minionSpecs || [];
  const market = s.minionMarket;
  const fuels = s.minionFuels;
  const sellMode = state.minionCfg.sellMode;
  const sellLabel = sellMode === 'hopper' ? '90% Hopper AFK' : sellMode === 'npc' ? '100% NPC Sell' : 'Best BZ / NPC';

  if (!specs.length || !market) {
    el.innerHTML = `<div class="empty-state">Loading updated 54-minion database...</div>`;
    return;
  }

  const rows = specs
    .map((sp) => evalMinionClient(sp, market, fuels, state.minionCfg, slots))
    .filter((m) => {
      if (catFilter !== 'ALL' && m.category !== catFilter) return false;
      return matchesSearch(m.name, m.category, m.productTags.join(' '), m.note);
    })
    .sort((a, b) => b.coinsPerDay - a.coinsPerDay);

  if (!rows.length) {
    el.innerHTML = `<div class="empty-state">No minions match your current category or search filter.</div>`;
    return;
  }

  el.innerHTML = `
    <div style="padding:10px 14px; border-bottom:1px solid var(--border); background:var(--bg-elevated); font-size:12px; color:var(--text-secondary); display:flex; justify-content:space-between; flex-wrap:wrap; gap:8px;">
      <span><strong>Offline NPC &amp; Post-2025 Mechanics:</strong> Showing <strong class="val-gold">${sellLabel}</strong> alongside guaranteed <strong>Offline NPC Profit/Day</strong> (100% NPC floor &amp; 90% Hopper infinite AFK). Corrupted Frag = <strong>1c</strong>, Sulphur = <strong>10c</strong>.</span>
      <span class="mono val-muted">Click any minion for full $/Day + Offline NPC breakdown</span>
    </div>
    <div class="table-scroll">
      <table class="data-table">
        <thead>
          <tr>
            <th>Minion</th>
            <th class="num">Eff. Time</th>
            <th class="num">${slots} Slots (${sellLabel})</th>
            <th class="num">${slots} Slots Offline NPC</th>
            <th class="num">Setup / Payback</th>
            <th>Formula</th>
          </tr>
        </thead>
        <tbody>
          ${rows
            .map(
              (m, i) => `
            <tr data-idx="${i}">
              <td>
                <div class="item-cell">
                  <span class="item-title">
                    ${esc(m.name)} <span class="badge badge-muted">T${m.tier}</span>
                    ${m.isFarmingMinion && state.minionCfg.berberis ? '<span class="badge badge-green">Berberis</span>' : ''}
                    ${m.isMobMinion && state.minionCfg.corruptSoil ? '<span class="badge badge-amber">Corrupt</span>' : ''}
                  </span>
                  <span class="item-sub">${esc(m.category)} · ${esc(m.productTags.join(', '))}</span>
                </div>
              </td>
              <td class="num">
                <div class="cost-compare">
                  <span>${m.effCooldownSec}s <span class="val-muted">(${m.baseCooldownSec}s)</span></span>
                  <span style="font-size:11px; color:var(--text-muted);">${m.harvestsPerDay.toLocaleString()} harv/d</span>
                </div>
              </td>
              <td class="num">
                <div class="cost-compare">
                  <span class="val-gold">${fmtCoins(m.coinsPerDay * slots)}/d</span>
                  <span class="val-green" style="font-size:11px;">${fmtCoins(m.coinsPerHour * slots)}/hr</span>
                </div>
              </td>
              <td class="num">
                <div class="cost-compare">
                  <span style="color:var(--text-primary); font-weight:600;">${fmtCoins(m.offlineHopperDay * slots)}/d <span class="val-muted" style="font-size:10.5px;">(90% Hop)</span></span>
                  <span style="font-size:11px; color:var(--text-muted);">100% NPC: ${fmtCoins(m.offlineNpcDay * slots)}/d · ${m.npcGuaranteedPct}% floor</span>
                </div>
              </td>
              <td class="num">
                <div class="cost-compare">
                  <span>${m.paybackDays < 999 ? `${m.paybackDays}d` : '—'}</span>
                  <span style="font-size:11px; color:var(--text-muted);">${fmtCoins(m.setupCost * slots)}</span>
                </div>
              </td>
              <td><button class="btn-exec" type="button">Math →</button></td>
            </tr>
          `
            )
            .join('')}
        </tbody>
      </table>
    </div>
  `;

  el.querySelectorAll('tbody tr').forEach((tr) => {
    tr.addEventListener('click', () => {
      const m = rows[Number(tr.dataset.idx)];
      const pb = {
        methodTitle: `Passive Island Minion Farm (${m.category})`,
        location: 'Private Island (/is) + MinionAH / Craft',
        commands: ['/is', `/bz ${m.productTags[0] || ''}`.trim()],
        steps: [
          `Craft or trade Tier ${m.tier} ${m.name} (est. minion craft cost ${fmtCoins(m.minionCraftCost)} + upgrades ${fmtCoins(m.upgCost)} = ${fmtCoins(m.setupCost)} each).${m.req ? ` Unlock: ${m.req}.` : ''}`,
          `Apply selected loadout: Fuel (${fuels[state.minionCfg.fuel]?.name || 'E. Lava'}) + ${state.minionCfg.sellMode === 'hopper' ? 'Enchanted Hopper (90% Infinite Offline AFK)' : state.minionCfg.sellMode === 'npc' ? 'Super Compactor 3000 → 100% NPC Sell' : 'Super Compactor 3000 (Best BZ/NPC)'}${state.minionCfg.diamondSpreading ? ' + Diamond Spreading' : ''}${m.isMobMinion && state.minionCfg.corruptSoil ? ' + Corrupt Soil' : ''}${m.isFarmingMinion && state.minionCfg.berberis ? ' + Berberis Fuel Injector' : ''}.`,
          `Across ${slots} slots → ${fmtCoins(m.coinsPerDay * slots)}/day (${sellLabel}) · Guaranteed Offline NPC Floor: ${fmtCoins(m.offlineNpcDay * slots)}/day (100% NPC) or ${fmtCoins(m.offlineHopperDay * slots)}/day (90% Hopper AFK = ${fmtCoins(m.offlineHopperDay * slots * 30)}/month).`,
          `Note: ${m.note}`
        ],
        risks: [
          'Post-Jan 2025 Corrupt Soil Nerf: Corrupted Fragment NPC value is 1 coin (down from 20c), so Sulphur (10c NPC / BZ Enchanted Sulphur) & primary drops drive profit.',
          'Enchanted Hopper sells overflow automatically at 90% NPC forever while offline — zero Bazaar crash risk and zero storage cap.'
        ],
        links: [
          { label: 'Minions Wiki Guide', url: 'https://hypixelskyblock.minecraft.wiki/w/Minions' },
          { label: 'MinionAH Marketplace', url: 'https://minionah.com/' }
        ]
      };
      openPlaybook(
        `${m.name} T${m.tier} (${slots} Slots)`,
        `Passive Minion Money/Day & Offline NPC Calculator · ${m.category}`,
        m.productTags[0] || null,
        pb,
        [
          { label: `${slots} Slots (${sellLabel})`, val: `${fmtCoins(m.coinsPerDay * slots)}/d`, cls: 'val-gold' },
          { label: 'Offline 90% Hopper', val: `${fmtCoins(m.offlineHopperDay * slots)}/d`, cls: 'val-green' },
          { label: '100% NPC Floor', val: `${fmtCoins(m.offlineNpcDay * slots)}/d` }
        ],
        {
          cphBreakdown: m.cphBreakdown,
          minionDrops: m.dropLines,
          minionOffline: {
            slots,
            activeDay: m.coinsPerDay * slots,
            npcDay: m.offlineNpcDay * slots,
            hopperDay: m.offlineHopperDay * slots,
            npcGuaranteedPct: m.npcGuaranteedPct
          }
        }
      );
    });
  });
}

function renderMovers(s, el) {
  const movers = s.movers.filter((m) => matchesSearch(m.itemName, m.itemTag));
  el.innerHTML = `
    <div style="padding: 16px;" class="split-grid">
      <div class="panel-card">
        <div class="panel-card-header">
          <span class="panel-card-title">Fast Market Movers (Now vs Recent)</span>
          <span class="badge badge-muted">SkyCofl Price Change DB</span>
        </div>
        <div class="table-scroll">
          <table class="data-table" style="min-width: 520px;">
            <thead>
              <tr>
                <th>Item</th>
                <th class="num">Current</th>
                <th class="num">Recent Move</th>
                <th class="num">30d Move</th>
                <th class="num">Vol</th>
              </tr>
            </thead>
            <tbody>
              ${movers
                .map(
                  (m, i) => `
                <tr data-mover="${i}">
                  <td>
                    <div class="item-cell">
                      <span class="item-title">${esc(m.itemName)}</span>
                      <span class="item-sub">${m.isBazaar ? 'Bazaar' : 'Auction House'} · <span class="mono">${esc(m.itemTag)}</span></span>
                    </div>
                  </td>
                  <td class="num">${fmtCoins(m.currentPrice)}</td>
                  <td class="num ${m.pct24h >= 0 ? 'val-green' : 'val-red'}">${fmtPct(m.pct24h)}</td>
                  <td class="num val-muted">${m.monthPct != null ? fmtPct(m.monthPct) : '—'}</td>
                  <td class="num val-muted">${m.volume}</td>
                </tr>
              `
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>

      <div class="panel-card">
        <div class="panel-card-header">
          <span class="panel-card-title">Live Realized Auction House Tape (Last 60s)</span>
          <span class="badge badge-gold">Hypixel v2 /auctions_ended</span>
        </div>
        <div class="table-scroll">
          <table class="data-table" style="min-width: 340px;">
            <thead>
              <tr>
                <th>Auction UUID</th>
                <th>Type</th>
                <th class="num">Sold Price</th>
                <th class="num">Time</th>
              </tr>
            </thead>
            <tbody>
              ${s.recentSales
                .map(
                  (a) => `
                <tr style="cursor: default;">
                  <td class="mono val-muted">${esc(a.auctionId.slice(0, 12))}…</td>
                  <td><span class="badge ${a.bin ? 'badge-blue' : 'badge-amber'}">${a.bin ? 'BIN' : 'BID'}</span></td>
                  <td class="num val-gold">${fmtCoins(a.price)}</td>
                  <td class="num val-muted">${new Date(a.timestamp).toLocaleTimeString()}</td>
                </tr>
              `
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  el.querySelectorAll('tr[data-mover]').forEach((tr) => {
    tr.addEventListener('click', () => {
      const m = movers[Number(tr.dataset.mover)];
      openPlaybook(
        m.itemName,
        'Market Volatility & EWMA Inspector',
        m.itemTag,
        {
          methodTitle: 'Volatility & Anti-Outlier Inspection',
          steps: [
            `Compare the raw spot spikes against the smoothed 7-Day EWMA line in the chart below.`,
            `Verify Tukey IQR fences and rejected outlier count before trading into a ${fmtPct(m.pct24h)} move.`,
            `Use ${m.isBazaar ? `/bz ${m.itemName}` : `/ah ${m.itemName}`} in-game to confirm active order depth.`
          ],
          commands: [m.isBazaar ? `/bz ${m.itemName}` : `/ah ${m.itemName}`],
          risks: ['Sudden spikes outside the 7D IQR upper fence frequently retrace sharply.'],
          links: [
            { label: 'SkyCofl History', url: `https://sky.coflnet.com/item/${encodeURIComponent(m.itemTag)}` },
            ...(m.isBazaar ? [{ label: 'Skyblock Finance', url: `https://skyblock.finance/items/${encodeURIComponent(m.itemTag)}` }] : [])
          ]
        },
        [
          { label: 'Current Price', val: fmtCoins(m.currentPrice), cls: 'val-gold' },
          { label: 'Recent Move', val: fmtPct(m.pct24h), cls: m.pct24h >= 0 ? 'val-green' : 'val-red' },
          { label: '30d Move', val: m.monthPct != null ? fmtPct(m.monthPct) : '—' }
        ]
      );
    });
  });
}

function renderSources(s, el) {
  const f = state.subTab.sources;
  const rows = s.sources.filter((src) => {
    if (f === 'integrated' && !src.integrated) return false;
    if (f === 'trackers' && (src.integrated || src.status !== 'active')) return false;
    if (f === 'wiki' && !src.category.includes('Wiki') && src.status === 'active') return false;
    return matchesSearch(src.name, src.category, src.description, src.url);
  });

  el.innerHTML = `
    <div class="sources-grid">
      ${rows
        .map((src) => {
          const tel = src.telemetry;
          const statusBadge =
            src.status === 'offline'
              ? '<span class="badge badge-red">Offline (Legacy)</span>'
              : src.status === 'archived'
              ? '<span class="badge badge-amber">Archived (EOS Jul 2026)</span>'
              : src.integrated && tel?.status === 'ok'
              ? `<span class="badge badge-green">LIVE · ${tel.latencyMs}ms</span>`
              : src.integrated
              ? '<span class="badge badge-gold">Integrated</span>'
              : '<span class="badge badge-blue">Verified Active</span>';

          return `
            <article class="source-card">
              <div class="source-top">
                <div>
                  <div class="source-name">${esc(src.name)}</div>
                  <div style="font-size: 11.5px; color: var(--text-muted); margin-top: 2px;">${esc(src.category)}</div>
                </div>
                ${statusBadge}
              </div>
              <p class="source-desc">${esc(src.description)}</p>
              <div class="source-meta">
                <span class="badge badge-muted">Refresh: ${esc(src.refreshCadence)}</span>
                <span class="badge badge-muted">Auth: ${esc(src.authRequired)}</span>
                <span class="badge badge-muted">CORS: ${src.cors ? 'Yes' : 'Server Proxy'}</span>
              </div>
              <div class="source-links">
                <a href="${esc(src.url)}" target="_blank" rel="noopener noreferrer">Open Endpoint / Site ↗</a>
                ${src.docsUrl && src.docsUrl !== src.url ? `<a href="${esc(src.docsUrl)}" target="_blank" rel="noopener noreferrer">Docs / API ↗</a>` : ''}
              </div>
            </article>
          `;
        })
        .join('')}
    </div>
  `;
}

// === PLAYBOOK SLIDE-OVER DRAWER, EWMA CHART & ROOT-TO-FINAL TREE ===
async function openPlaybook(title, eyebrow, itemTag, playbook, stats, extra = null) {
  state.activeDrawerRow = { title, eyebrow, itemTag, playbook, stats, extra };
  state.activeItemDetail = null;
  state.treeViewMode = extra?.treeNodes?.length ? 'optimal' : 'root';

  $('drawer-eyebrow').textContent = eyebrow || 'Execution Playbook';
  $('drawer-title').textContent = title;
  $('drawer-backdrop').classList.remove('hidden');
  $('playbook-drawer').classList.remove('hidden');

  renderDrawerBody();

  if (itemTag) {
    try {
      const res = await fetch(`/api/detail?tag=${encodeURIComponent(itemTag)}`);
      if (res.ok) {
        state.activeItemDetail = await res.json();
      } else {
        state.activeItemDetail = { error: `HTTP ${res.status}`, historyHour: [], historyDay: [], historyWeek: [], buySummary: [], sellSummary: [] };
      }
      renderDrawerBody();
    } catch (e) {
      console.warn('Item detail load failed:', e);
      state.activeItemDetail = { error: 'Network error', historyHour: [], historyDay: [], historyWeek: [], buySummary: [], sellSummary: [] };
      renderDrawerBody();
    }
  }
}

function closePlaybook() {
  $('drawer-backdrop').classList.add('hidden');
  $('playbook-drawer').classList.add('hidden');
  state.activeDrawerRow = null;
}

function renderSvgChart(points, rangeKey) {
  if (!points || points.length < 2) {
    return `<div style="padding: 26px 0; text-align: center; color: var(--text-muted); font-size: 12px;">No recent historical series available for this timeframe.</div>`;
  }
  const W = 540;
  const H = 152;
  const pad = { t: 12, r: 10, b: 22, l: 60 };
  const vals = points.flatMap((p) => [p.buy, p.sell, p.ewmaBuy].filter((v) => v > 0));
  const minV = Math.min(...vals);
  const maxV = Math.max(...vals);
  const span = Math.max(1, maxV - minV);

  const x = (i) => pad.l + (i / (points.length - 1)) * (W - pad.l - pad.r);
  const y = (v) => pad.t + (1 - (v - minV) / span) * (H - pad.t - pad.b);

  const buildPath = (getter) => {
    let d = '';
    let started = false;
    points.forEach((p, i) => {
      const v = getter(p);
      if (v > 0) {
        d += `${started ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)} `;
        started = true;
      }
    });
    return d.trim();
  };

  const rawBuyPath = buildPath((p) => p.buy);
  const ewmaPath = buildPath((p) => p.ewmaBuy);
  const sellPath = buildPath((p) => p.sell);

  const outlierDots = points
    .map((p, i) =>
      p.isOutlier && p.buy > 0
        ? `<circle cx="${x(i).toFixed(1)}" cy="${y(p.buy).toFixed(1)}" r="3.2" fill="var(--red)" stroke="var(--bg-surface)" stroke-width="1" />`
        : ''
    )
    .join('');

  const fmtTick = (ts) => {
    if (!ts) return '';
    const d = new Date(ts);
    return rangeKey === 'week'
      ? d.toLocaleDateString([], { month: 'short', day: 'numeric' })
      : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  return `
    <svg class="chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
      <line x1="${pad.l}" y1="${pad.t}" x2="${W - pad.r}" y2="${pad.t}" stroke="var(--border)" stroke-dasharray="3 3" />
      <line x1="${pad.l}" y1="${H - pad.b}" x2="${W - pad.r}" y2="${H - pad.b}" stroke="var(--border)" />
      <text x="${pad.l - 6}" y="${pad.t + 4}" text-anchor="end" fill="var(--text-muted)" font-size="10" font-family="JetBrains Mono">${fmtCoins(maxV)}</text>
      <text x="${pad.l - 6}" y="${H - pad.b + 3}" text-anchor="end" fill="var(--text-muted)" font-size="10" font-family="JetBrains Mono">${fmtCoins(minV)}</text>
      <text x="${pad.l}" y="${H - 5}" text-anchor="start" fill="var(--text-muted)" font-size="10" font-family="JetBrains Mono">${esc(fmtTick(points[0].ts))}</text>
      <text x="${W - pad.r}" y="${H - 5}" text-anchor="end" fill="var(--text-muted)" font-size="10" font-family="JetBrains Mono">${esc(fmtTick(points[points.length - 1].ts))}</text>
      ${rawBuyPath ? `<path d="${rawBuyPath}" fill="none" stroke="var(--text-muted)" stroke-opacity="0.55" stroke-width="1.2" />` : ''}
      ${sellPath ? `<path d="${sellPath}" fill="none" stroke="var(--green)" stroke-opacity="0.7" stroke-width="1.3" stroke-dasharray="4 2" />` : ''}
      ${ewmaPath ? `<path d="${ewmaPath}" fill="none" stroke="var(--gold)" stroke-width="2.4" />` : ''}
      ${outlierDots}
    </svg>
    <div style="display:flex; gap:12px; flex-wrap:wrap; font-size:11px; color:var(--text-secondary); margin-top:6px;">
      <span><strong style="color:var(--gold)">━━</strong> Smoothed EWMA</span>
      <span><strong style="color:var(--text-muted)">──</strong> Raw Spot</span>
      <span><strong style="color:var(--green)">╌╌</strong> Buy Order / Min</span>
      <span><strong style="color:var(--red)">●</strong> Rejected Outlier</span>
    </div>
  `;
}

function renderDrawerBody() {
  const row = state.activeDrawerRow;
  if (!row) return;
  const pb = row.playbook || {};
  const det = state.activeItemDetail;
  const empD = row.extra?.empirical;
  const liveTask =
    row.extra?.liveTask ||
    (empD && state.snapshot?.activeTasks?.find((x) => x.name === row.title)) ||
    null;
  const liveAdj = liveTask
    ? recalcWithSuccessOverride(liveTask, liveTask.empirical?.paces?.[state.paceMode], state.customSuccessRate, state.paceMode)
    : null;
  const dsLabels = { hybrid: 'Hybrid', wiki: 'Wiki Math', community: 'Community' };
  const paceLabels = { perm: 'Perm / Endgame', pf: 'Realistic / PF', chill: 'Chill / Budget' };
  const curDsLabel = dsLabels[state.datasetMode] || 'Hybrid';
  const curPaceLabel = paceLabels[state.paceMode] || 'Realistic / PF';

  // Refresh top drawer stats live when switching datasets or 0.28 Pet Growth toggles inside the drawer
  const drawerStats = liveTask && liveAdj
    ? [
        {
          label: liveAdj.isPetTask
            ? `Total (${curPaceLabel})`
            : `${curDsLabel}${liveAdj.petBonusAdded > 0 ? '+Pets' : ''} (${curPaceLabel})`,
          val: `${fmtCoins(liveAdj.cph)}/hr`,
          cls: 'val-gold'
        },
        {
          label: liveAdj.isPetTask
            ? '0.28 Pet Growth'
            : liveAdj.isMfAffected
            ? '0.27.3 Magic Find'
            : empD?.supportsSuccessOverride
            ? 'Clear / S+ Rate'
            : 'Active Rate',
          val: liveAdj.isPetTask && liveAdj.petEval
            ? `${liveAdj.petEval.pgActive} PG (${liveAdj.petEval.pgMult.toFixed(2)}×)`
            : liveAdj.isMfAffected
            ? `${liveAdj.effMf} MF (${liveAdj.mfMult.toFixed(2)}×)`
            : empD?.supportsSuccessOverride
            ? `${liveAdj.sPct}% (−${liveAdj.dragPct}% drag)`
            : liveAdj.cycleText
        },
        {
          label: liveAdj.isPetTask
            ? 'Pure Pet Profit'
            : liveAdj.petBonusAdded > 0
            ? 'Passive Pet Bonus'
            : liveAdj.hasWiki
            ? 'Community Telemetry'
            : empD?.keyCostPerRun > 0
            ? 'Kuudra Key / Clear'
            : empD?.kismet
            ? 'Kismet Reroll'
            : 'Tracked Sample',
          val: liveAdj.isPetTask && liveAdj.petEval
            ? `${fmtCoins(liveAdj.petEval.purePetCph)}/hr`
            : liveAdj.petBonusAdded > 0
            ? `+${fmtCoins(liveAdj.petBonusAdded)}/hr`
            : liveAdj.hasWiki
            ? `${fmtCoins(liveAdj.communityCph)}/hr`
            : empD?.keyCostPerRun > 0
            ? `−${fmtCoins(empD.keyCostPerRun)}`
            : empD?.kismet
            ? empD.kismet.isProfitable
              ? `+${fmtCoins(empD.kismet.netEvPerRun)}/S+`
              : 'Skip (−EV)'
            : `${liveTask.contributors || 0}p (${(liveTask.communityTrackedHours || 0).toFixed(0)}h)`,
          cls: liveAdj.petBonusAdded > 0 || liveAdj.isPetTask ? 'val-green' : ''
        }
      ]
    : row.stats || [];

  // 0. Dual-Dataset & Post-0.27.3 Magic Find Comparison Card
  let datasetCompareHtml = '';
  if (empD && liveAdj && (empD.wikiMath || empD.magicFind)) {
    const wm = empD.wikiMath;
    const mfInfo = empD.magicFind || {};
    const dPct = liveAdj.deltaHybridVsCommPct;
    const dBadge =
      dPct != null
        ? `<span class="badge ${dPct >= 0 ? 'badge-green' : 'badge-amber'}" style="font-size:10px; margin-left:4px;">${dPct >= 0 ? '+' : ''}${dPct}% vs Comm</span>`
        : '';
    datasetCompareHtml = `
      <div class="drawer-section">
        <h3>Dual-Dataset &amp; Post-0.27.3 Magic Find Analysis ${wm ? '(Click to Switch Mode)' : ''}</h3>
        ${
          wm
            ? `<div class="dataset-grid">
                 <button type="button" class="dataset-card ${state.datasetMode === 'hybrid' ? 'active' : ''}" data-ds="hybrid">
                   <div class="stat-mini-label">Hybrid (Emp × Wiki)</div>
                   <div class="stat-mini-val val-gold">${fmtCoins(liveAdj.hybridCph)}/hr</div>
                   <div style="font-size:10.5px; color:var(--text-secondary); margin-top:2px;">${liveAdj.hybridRate} ${esc(wm.unitLabel)}${dBadge}</div>
                 </button>
                 <button type="button" class="dataset-card ${state.datasetMode === 'wiki' ? 'active' : ''}" data-ds="wiki">
                   <div class="stat-mini-label">Pure Wiki Math</div>
                   <div class="stat-mini-val">${fmtCoins(liveAdj.pureWikiCph)}/hr</div>
                   <div style="font-size:10.5px; color:var(--text-secondary); margin-top:2px;">Theo ${liveAdj.theoRate} ${esc(wm.unitLabel)} (100% ok)</div>
                 </button>
                 <button type="button" class="dataset-card ${state.datasetMode === 'community' ? 'active' : ''}" data-ds="community">
                   <div class="stat-mini-label">Community Telemetry</div>
                   <div class="stat-mini-val">${fmtCoins(liveAdj.communityCph)}/hr</div>
                   <div style="font-size:10.5px; color:var(--text-secondary); margin-top:2px;">${liveTask.contributors || 0}p · ${(liveTask.communityTrackedHours || 0).toFixed(0)}h tracked</div>
                 </button>
               </div>`
            : ''
        }
        <div class="formula-card" style="border-left-color: ${liveAdj.isMfAffected ? 'var(--green)' : 'var(--blue)'};">
          <ul class="formula-list">
            <li><strong>0.27.3 Magic Find (${liveAdj.isMfAffected ? 'SCALES DROPS' : liveAdj.hasPartialMf ? 'MOB DROPS ONLY' : 'NOT AFFECTED'}):</strong> ${
              liveAdj.isMfAffected
                ? `<span class="mono val-gold">${liveAdj.effMf}/500 MF</span> (${state.magicFind} base${liveAdj.slayerBonus ? ` + ${liveAdj.slayerBonus} Slayer Lv.9` : ''}) → <strong>${liveAdj.mfMult.toFixed(2)}×</strong> Fortune scaling on ALL eligible drops.`
                : esc(mfInfo.note || 'Dungeon/Kuudra chests and gathering fortunes do not scale with Magic Find.')
            }</li>
            ${mfInfo.note && liveAdj.isMfAffected ? `<li>${esc(mfInfo.note)}</li>` : ''}
            ${wm?.sourceNote ? `<li><strong>Wiki Source:</strong> ${esc(wm.sourceNote)}</li>` : ''}
          </ul>
        </div>
      </div>
    `;
  }

  // 1. Coins/Hr or Coins/Day Transparent Formula Card
  let formulaHtml = '';
  const cphB = row.extra?.cphBreakdown;
  if (cphB) {
    formulaHtml = `
      <div class="drawer-section">
        <h3>Transparent Profit &amp; Time Calculation</h3>
        <div class="formula-card">
          <div class="formula-eq">${esc(cphB.formula)}</div>
          <ul class="formula-list">
            ${(cphB.lines || []).map((ln) => `<li>${esc(ln)}</li>`).join('')}
          </ul>
          ${
            row.extra?.empirical?.paces
              ? `<div class="pace-grid">
                  ${['perm', 'pf', 'chill']
                    .map((pk) => {
                      const p = row.extra.empirical.paces[pk];
                      const pAdj = liveTask ? recalcWithSuccessOverride(liveTask, p, state.customSuccessRate, pk) : null;
                      const showCph = pAdj ? pAdj.cph : p.coinsPerHour;
                      const showSub = pAdj ? pAdj.cycleText : `${p.cycleLabel} · ${p.ratePerHour} ${row.extra.empirical.unitLabel}`;
                      const showDrag = pAdj ? pAdj.sPct < 100 : p.successRatePct != null && p.successRatePct < 100;
                      return `
                        <div class="pace-card ${state.paceMode === pk ? 'active' : ''}">
                          <div style="font-size:10.5px; font-weight:700; color:var(--text-muted); text-transform:uppercase;">${esc(p.label)}</div>
                          <div class="mono val-gold" style="font-size:13.5px; margin-top:2px;">${fmtCoins(showCph)}/hr</div>
                          <div class="mono" style="font-size:11px; color:var(--text-secondary);">${esc(showSub)}</div>
                          ${showDrag ? `<div class="mono" style="font-size:10.5px; color:var(--amber); margin-top:2px;">${pAdj ? pAdj.sPct : p.successRatePct}% S+/ok (−${pAdj ? pAdj.dragPct : p.failDragPct}% fail drag)</div>` : ''}
                        </div>
                      `;
                    })
                    .join('')}
                </div>`
              : ''
          }
        </div>
      </div>
    `;
  }

  // 2. Statistical Anti-Outlier Price Verification Panel
  let statVerifyHtml = '';
  const ps = row.extra?.priceStats || det?.priceStats;
  const es = det?.ewmaSummary;
  if (ps && ps.spotPrice > 0) {
    statVerifyHtml = `
      <div class="drawer-section">
        <h3>Statistical Anti-Outlier Verification (Empirical Bayes + IQR/MAD)</h3>
        <div class="stat-verify-grid">
          <div class="stat-mini">
            <div class="stat-mini-label">Raw Spot</div>
            <div class="stat-mini-val">${fmtCoins(ps.spotPrice)}</div>
          </div>
          <div class="stat-mini">
            <div class="stat-mini-label">Depth VWAP</div>
            <div class="stat-mini-val">${fmtCoins(ps.vwapPrice)}</div>
          </div>
          <div class="stat-mini">
            <div class="stat-mini-label">Multi-Day Base</div>
            <div class="stat-mini-val">${fmtCoins(ps.baselinePrice)}</div>
          </div>
          <div class="stat-mini">
            <div class="stat-mini-label">Safe Sell Used</div>
            <div class="stat-mini-val val-gold">${fmtCoins(ps.safeSellPrice)}</div>
          </div>
        </div>
        <div class="formula-card" style="border-left-color: var(--blue);">
          <ul class="formula-list">
            <li>Empirical Bayes Volume Weight <span class="mono">w_V = V / (V + V₀) = ${(ps.volumeCredibility * 100).toFixed(1)}%</span> · Upside Cap: <span class="mono">+${ps.deltaCapPct}%</span> · Reliability Score: <strong>${ps.reliabilityScore}/100</strong>${ps.wasCapped ? ' <span class="badge badge-gold">SPIKE CAPPED</span>' : ''}</li>
            ${
              es && es.sampleCount > 0
                ? `<li>${esc(es.windowLabel)} Series (${es.sampleCount} pts): EWMA <strong>${fmtCoins(es.latestEwma)}</strong> · Median ${fmtCoins(es.median)} · 10% Trimmed Mean ${fmtCoins(es.trimmedMean)}</li>
                   <li>Tukey IQR Fences: [${fmtCoins(es.iqrFenceLow)} — ${fmtCoins(es.iqrFenceHigh)}] · MAD: ${fmtCoins(es.mad)} · Volatility CV: ${es.cvPct}% · <strong>${es.rejectedOutliers} outliers winsorized</strong></li>`
                : `<li>Spot vs Multi-Day Baseline Divergence: <span class="mono">${ps.spikePct >= 0 ? '+' : ''}${ps.spikePct}%</span></li>`
            }
          </ul>
        </div>
      </div>
    `;
  }

  // 3. 7D / 24H / 1H Price History Chart with EWMA Overlay
  let chartHtml = '';
  if (row.itemTag) {
    let pts = null;
    if (det) {
      if (state.chartRange === 'week' && det.historyWeek?.length) pts = det.historyWeek;
      else if (state.chartRange === 'day' && det.historyDay?.length) pts = det.historyDay;
      else if (state.chartRange === 'hour' && det.historyHour?.length) pts = det.historyHour;
      else pts = det.historyWeek?.length ? det.historyWeek : det.historyDay?.length ? det.historyDay : det.historyHour;
    }
    chartHtml = `
      <div class="drawer-section">
        <div class="chart-box">
          <div class="chart-header">
            <span style="font-size:12px; font-weight:600;">Smoothed EWMA vs Raw History (${esc(row.itemTag)})</span>
            <div style="display:flex; gap:6px;">
              <button class="pill-tab ${state.chartRange === 'week' ? 'active' : ''}" data-cr="week" style="padding:3px 8px; font-size:11px;">7D</button>
              <button class="pill-tab ${state.chartRange === 'day' ? 'active' : ''}" data-cr="day" style="padding:3px 8px; font-size:11px;">24H</button>
              <button class="pill-tab ${state.chartRange === 'hour' ? 'active' : ''}" data-cr="hour" style="padding:3px 8px; font-size:11px;">1H</button>
            </div>
          </div>
          ${det ? renderSvgChart(pts, state.chartRange) : '<div style="padding: 26px 0; text-align:center; color:var(--text-muted); font-size:12px;">Loading 7-Day SkyCofl EWMA &amp; outlier stats...</div>'}
        </div>
      </div>
    `;
  }

  // 4. Live Order Book
  let bookHtml = '';
  if (det?.isBazaar && (det.buySummary.length || det.sellSummary.length)) {
    bookHtml = `
      <div class="drawer-section">
        <h3>Live Hypixel Bazaar Order Book (Top 6)</h3>
        <div class="book-grid">
          <div class="book-col">
            <div class="book-col-title val-green">Top Buy Orders (Insta-Sell)</div>
            ${det.sellSummary
              .slice(0, 6)
              .map((o) => `<div class="book-row"><span>${fmtCoins(o.pricePerUnit)}</span><span class="val-muted">${o.amount.toLocaleString()}</span></div>`)
              .join('')}
          </div>
          <div class="book-col">
            <div class="book-col-title val-gold">Top Sell Offers (Insta-Buy)</div>
            ${det.buySummary
              .slice(0, 6)
              .map((o) => `<div class="book-row"><span>${fmtCoins(o.pricePerUnit)}</span><span class="val-muted">${o.amount.toLocaleString()}</span></div>`)
              .join('')}
          </div>
        </div>
      </div>
    `;
  }

  // 5. Optimal Hybrid Compound Tree vs Full Root-Ingredient Process Tree
  let breakdownHtml = '';
  const hasOptimal = Boolean(row.extra?.treeNodes?.length);
  const hasRoot = Boolean(row.extra?.rootTree?.rootNodes?.length);

  if (hasOptimal || hasRoot) {
    const activeMode = state.treeViewMode === 'root' && hasRoot ? 'root' : hasOptimal ? 'optimal' : 'root';
    const badgeCls = (act) =>
      act === 'FORGE' ? 'badge-gold' : act === 'CRAFT' ? 'badge-blue' : act === 'ANVIL' ? 'badge-green' : act === 'ROOT' ? 'badge-amber' : 'badge-muted';

    const nodes = activeMode === 'root' ? row.extra.rootTree.rootNodes : row.extra.treeNodes;
    const matList = activeMode === 'root' ? row.extra.rootTree.rootMaterials : row.extra.shoppingList;
    const headerTitle =
      activeMode === 'root'
        ? `Full Process from Root Ingredients (${row.extra.rootTree.depth} Levels · Raw Cost ${fmtCoins(row.extra.rootTree.totalRootCost)})`
        : `Optimal Hybrid Path (${row.extra.compoundMeta?.chainDepth || 2} Levels · Saves +${fmtCoins(row.extra.compoundMeta?.compoundSavings || 0)} vs 1-Step)`;

    breakdownHtml += `
      <div class="drawer-section">
        <div class="tree-header-row">
          <h3>${esc(headerTitle)}</h3>
          ${
            hasOptimal && hasRoot
              ? `<div style="display:flex; gap:5px;">
                  <button class="pill-tab ${activeMode === 'optimal' ? 'active' : ''}" data-tv="optimal" style="padding:3px 8px; font-size:11px;">Optimal Hybrid</button>
                  <button class="pill-tab ${activeMode === 'root' ? 'active' : ''}" data-tv="root" style="padding:3px 8px; font-size:11px;">From Root Ingredients</button>
                </div>`
              : ''
          }
        </div>
        <div class="tree-box">
          ${nodes
            .slice(0, 60)
            .map((n) => {
              const padPx = n.indent * 14;
              const prefix = n.indent > 0 ? '└ ' : '';
              return `
                <div class="tree-node" style="padding-left:${padPx}px;">
                  <div class="tree-left">
                    ${prefix ? `<span class="tree-branch">${prefix}</span>` : ''}
                    <span class="badge ${badgeCls(n.action)}" style="font-size:10px; padding:1px 5px;">${esc(n.action)}</span>
                    <span><strong>${Math.ceil(n.qty).toLocaleString()}×</strong> ${esc(n.itemName)}</span>
                  </div>
                  <span class="mono ${n.action === 'BUY' || n.action === 'ROOT' ? 'val-muted' : 'val-gold'}" style="font-size:11.5px;">${fmtCoins(n.cost)}</span>
                </div>
              `;
            })
            .join('')}
        </div>
      </div>
    `;

    if (matList?.length) {
      const totalBo = matList.reduce((a, x) => a + (x.totalCost || 0), 0);
      breakdownHtml += `
        <div class="drawer-section">
          <h3>${activeMode === 'root' ? '100% Root / Raw Base Ingredients' : 'Optimal Shopping List'} (${matList.length} Items · Total ${fmtCoins(totalBo)})</h3>
          <div class="book-col">
            ${matList
              .map(
                (l) =>
                  `<div class="book-row"><span>${l.count.toLocaleString()}× ${esc(l.itemName)} <span class="val-muted">(${esc(l.market)})</span></span><span class="val-gold">${fmtCoins(l.totalCost)}</span></div>`
              )
              .join('')}
          </div>
        </div>
      `;
    }
  } else if (row.extra?.ingredients?.length) {
    breakdownHtml = `
      <div class="drawer-section">
        <h3>Direct Ingredients (Live Bazaar Re-priced)</h3>
        <div class="book-col">
          ${row.extra.ingredients
            .map((ing) => `<div class="book-row"><span>${ing.count}× ${esc(ing.itemName)}</span><span class="val-gold">${fmtCoins(ing.liveCost)}</span></div>`)
            .join('')}
        </div>
      </div>
    `;
  } else if (row.extra?.minionDrops?.length) {
    breakdownHtml = `
      <div class="drawer-section">
        <h3>Per-Drop Daily Yield Breakdown (1 Minion)</h3>
        <div class="book-col">
          ${row.extra.minionDrops
            .map(
              (d) =>
                `<div class="book-row"><span>${d.unitsDay.toLocaleString()}× ${esc(d.rawTag)} @ ${d.unitP}c (${esc(d.ch)})</span><span class="val-gold">+${fmtCoins(d.rev)}/d</span></div>`
            )
            .join('')}
        </div>
      </div>
    `;
  } else if (row.extra?.drops?.length) {
    breakdownHtml = `
      <div class="drawer-section">
        <h3>${empD?.wikiMath ? 'Community Tracked Drop Telemetry (Smoothed Live Prices)' : 'Hourly Drop Value Breakdown (Smoothed Live Prices)'}</h3>
        <div class="book-col">
          ${row.extra.drops
            .slice(0, 8)
            .map((d) => {
              const rateStr = d.ratePerHour > 0 && d.ratePerHour < 0.1 ? d.ratePerHour.toFixed(3) : d.ratePerHour.toFixed(1);
              return `<div class="book-row"><span>${esc(d.itemName)} ${d.isShardBonus ? '<span class="badge badge-blue" style="font-size:9.5px;">Shard Bonus</span>' : ''} ${d.tierAnomaly ? '<span class="badge badge-amber" style="font-size:9.5px;">Tier-Capped</span>' : ''} (${rateStr}/hr)</span><span class="val-gold">${fmtCoins(d.contributionPerHour)}/hr</span></div>`;
            })
            .join('')}
        </div>
      </div>
    `;
  }

  // Deep Mechanics Cards: Post-0.27.3 Wiki Drop Table, Kismet Feather Reroll Guide, Wiki RNG Meter, Pocket Black Hole Audit, Tier Guard, Minions Offline NPC
  let deepIntelHtml = '';

  if (empD?.wikiMath?.drops?.length && liveAdj) {
    const wm = empD.wikiMath;
    const m = liveAdj.mfMult;
    const fmtProb = (p) => {
      if (p >= 0.999) return '100%';
      const pct = p * 100;
      if (pct >= 1) return `${pct.toFixed(2).replace(/\.00$/, '')}%`;
      if (pct >= 0.01) return `${pct.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')}%`;
      return `${pct.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}%`;
    };
    const fmtExpQty = (q, isMf) => {
      if (q >= 1) {
        const txt = `${q >= 10 ? q.toFixed(1) : q.toFixed(2)}×`;
        return isMf && q > 1.001 ? `<span class="val-gold">${txt}</span>` : txt;
      }
      return fmtProb(q);
    };
    const liveDrops = wm.drops
      .map((d) => {
        const effQty = d.mfAffected ? d.baseExpectedQty * m : d.baseExpectedQty;
        const effEv = d.mfAffected ? d.baseEvPerUnit * m : d.baseEvPerUnit;
        return { ...d, effQty, effEv };
      })
      .sort((a, b) => b.effEv - a.effEv);

    deepIntelHtml += `
      <div class="drawer-section">
        <h3>Post-0.27.3 Wiki Mathematical Drop Table (${esc(wm.label)} · ${liveAdj.effMf} MF)</h3>
        <div class="formula-card" style="border-left-color: var(--blue); padding: 10px;">
          <div class="table-scroll" style="border:1px solid var(--border); border-radius:var(--radius-sm); overflow-x:auto;">
            <table class="wiki-drop-table">
              <thead>
                <tr>
                  <th>Drop</th>
                  <th class="num">Base (q × p)</th>
                  <th class="num">E[qty] @ MF</th>
                  <th class="num">Net Price</th>
                  <th class="num">EV / ${esc(wm.unitName)}</th>
                </tr>
              </thead>
              <tbody>
                ${liveDrops
                  .map((d) => {
                    const mfTag =
                      !d.mfAffected && wm.mfAffected
                        ? ' <span class="badge badge-muted" style="font-size:9px; padding:1px 4px;">No MF</span>'
                        : d.mfAffected && !wm.mfAffected
                        ? ' <span class="badge badge-green" style="font-size:9px; padding:1px 4px;">MF ×</span>'
                        : '';
                    const baseLabel = d.qty !== 1 ? `${d.qty}×${fmtProb(d.prob)}` : fmtProb(d.prob);
                    return `
                      <tr>
                        <td>
                          <span>${esc(d.name)}${mfTag}</span>
                          ${d.chestCost > 0 ? `<div style="font-size:10px; color:var(--text-muted);">chest −${fmtCoins(d.chestCost)}</div>` : ''}
                        </td>
                        <td class="num val-muted">${baseLabel}</td>
                        <td class="num">${fmtExpQty(d.effQty, d.mfAffected)}</td>
                        <td class="num">${fmtCoins(d.netUnitPrice)}</td>
                        <td class="num val-gold">+${fmtCoins(d.effEv)}</td>
                      </tr>
                    `;
                  })
                  .join('')}
              </tbody>
            </table>
          </div>
          <ul class="formula-list" style="margin-top:8px;">
            <li>Gross Wiki Drops / ${esc(wm.unitName)}: <strong>${fmtCoins(liveAdj.wikiGrossEv)}</strong> (${fmtCoins(wm.fixedEv)} fixed + ${fmtCoins(wm.mfScalableBaseEv)} × ${m.toFixed(2)}× MF)</li>
            ${wm.costPerUnit > 0 ? `<li>Less ${wm.keyCostPerUnit > 0 ? 'Live Kuudra Key' : 'Slayer Quest Fee'}: <strong class="val-red">−${fmtCoins(wm.costPerUnit)}</strong> → Net Base Drop EV: <strong>${fmtCoins(liveAdj.wikiNetEv)}/${esc(wm.unitName)}</strong></li>` : ''}
            ${liveAdj.liveMeterFullEv > 0 ? `<li>Plus Wiki RNG Meter (3× weight${empD.rngMeter?.isSlayer ? ` @ ${liveAdj.effMf} MF` : ''}): <strong class="val-green">+${fmtCoins(liveAdj.liveMeterFullEv)}/${esc(wm.unitName)}</strong></li>` : ''}
            ${liveAdj.liveKismetEv > 0 ? `<li>Plus Kismet Feather Reroll (+EV): <strong class="val-green">+${fmtCoins(liveAdj.liveKismetEv)}/${esc(wm.unitName)}</strong></li>` : ''}
            <li><strong>Total Wiki EV: ${fmtCoins(liveAdj.wikiFullEv)}/${esc(wm.unitName)}</strong> → Hybrid (${liveAdj.hybridRate} ${esc(wm.unitLabel)}) = <strong class="val-gold">${fmtCoins(liveAdj.hybridCph)}/hr</strong> · Pure Wiki (${liveAdj.theoRate} ${esc(wm.unitLabel)}) = <strong>${fmtCoins(liveAdj.pureWikiCph)}/hr</strong></li>
          </ul>
        </div>
      </div>
    `;
  }

  // SkyBlock 0.28 Pet Growth, Boost Item Break-Even & Exp Share Math Card
  const activePetModel = empD?.petModel || empD?.passivePetXp || null;
  const activePetEval = liveAdj?.petEval || liveAdj?.passivePetEval || null;
  if (activePetModel && activePetEval) {
    const pm = state.snapshot?.petMarket || {};
    const pe = activePetEval;
    const isPrimaryPet = Boolean(empD?.petModel);
    const ap = pe.activePet;
    const sp = pe.sharePet;
    const boostRows = buildBoostRoiTableClient(activePetModel, pe, pm);
    const formulaEqStr = pe.isAlchemyBurst
      ? `${pe.batchesHr} batches/h × (${pe.canesPerPet} canes = −${fmtCoins(pe.brewCostPerPet)}/pet) → ${fmtCoins(pe.activeCph)}/h active + ${fmtCoins(pe.shareCph)}/h Exp Share = ${fmtCoins(pe.purePetCph)}/hr`
      : pe.setup?.isReindeerEngine && pe.activeSlotAvailable
      ? `Reindeer + Heph Relic + Chim V (402 PG = 5.02×) → ${pe.shareSlots}×${pe.shareRatePct}% Exp Share (${pe.shareXpHrTotal}M XP/h) = +${fmtCoins(pe.purePetCph)}/hr pure`
      : pe.activeSlotAvailable && ap
      ? `${pe.pXpHr}M ${activePetModel.grindSkill} XP/h × ${(pe.mAct * pe.bAct).toFixed(2).replace(/\.00$/, '')}× × ${pe.pgMult.toFixed(2)}× (${pe.pgActive} PG) = ${pe.activePetXpHr}M Pet XP/h → +${fmtCoins(pe.purePetCph)}/hr`
      : `Passive Exp Share (${pe.pXpHr}M ${activePetModel.grindSkill} XP/h${pe.bShare > 1 ? ` × ${pe.bShare}×` : ''} × ${pe.pgMult.toFixed(2)}× PG × ${pe.shareSlots}×${pe.shareRatePct}%) = +${fmtCoins(pe.purePetCph)}/hr`;

    deepIntelHtml += `
      <div class="drawer-section">
        <div class="tree-header-row">
          <h3>SkyBlock 0.28 Pet Growth, Boost Break-Even &amp; Exp Share Math</h3>
          ${
            !isPrimaryPet
              ? `<button type="button" class="pill-tab ${state.includePetLeveling ? 'active' : ''}" data-pet-toggle="1" style="padding:3px 9px; font-size:11px;">+ Pet Leveling: ${state.includePetLeveling ? 'ON (+' + fmtCoins(pe.purePetCph) + '/h)' : 'OFF (Click to Add)'}</button>`
              : `<span class="badge badge-gold" style="font-size:10px;">${esc(pe.setup?.label || state.petSetup)}</span>`
          }
        </div>
        <div class="formula-card" style="border-left-color: var(--green); padding: 10px 12px;">
          <div class="formula-eq" style="color:var(--green);">${esc(formulaEqStr)}</div>
          <ul class="formula-list">
            <li><strong>Active Setup:</strong> ${esc(pe.setup?.label || state.petSetup)} (Base <span class="mono">G₀ = ${pe.g0} PG</span> → Total <span class="mono">${pe.pgActive} PG = ${pe.pgMult.toFixed(2)}×</span>)${pe.reindeerFallback ? ' — <em>Reindeer Chim V requires the active pet slot, so passive Exp Share falls back to Mayor Diana 3×47% while wearing your main gear pet.</em>' : ''}</li>
            ${
              pe.activeSlotAvailable && ap && !pe.setup?.isReindeerEngine
                ? `<li><strong>Active Pet (Full BIN Tax ${ap.ahTaxPct || 3}%):</strong> ${esc(ap.name)} Lv.${ap.loLvl} (${fmtCoins(ap.buyPrice)}) → Lv.${ap.hiLvl} (${fmtCoins(ap.sellPrice)}) − ${fmtCoins(ap.ahTax)} BIN tax − ${fmtCoins(pe.chosenBoost.cost)} (${esc(pe.chosenBoost.name)}) = <strong class="val-gold">+${fmtCoins(Math.max(0, ap.netProfit - pe.chosenBoost.cost))} net</strong> (<span class="mono">${fmtCoins(pe.activeCpmx)}/1M XP</span>${!pe.isAlchemyBurst ? ` · ${pe.activeHoursPerPet}h/pet` : ''}) → <strong class="val-green">+${fmtCoins(pe.activeCph)}/hr</strong></li>`
                : !pe.activeSlotAvailable
                ? `<li><strong>Active Pet Slot:</strong> Reserved for your main ${esc(activePetModel.grindSkill)} pet (GDrag / Bal / Elephant / Flying Fish); passive XP flows strictly through Exp Share slot(s).</li>`
                : `<li><strong>Reindeer + Heph Relic + Chim V Engine:</strong> Active slot holds Lv.100 Reindeer (+300 PG) for <span class="mono">402 PG (5.02×)</span>, feeding 3× Exp Share slots simultaneously!</li>`
            }
            ${
              pe.isAlchemyBurst && pm.alchemySpeedVi
                ? `<li><strong>Alchemy Speed VI Cost:</strong> E. Sugar Cane (${fmtCoins(pm.alchemySpeedVi.eCanePrice)}) + Glowstone − 17,499 NPC = <span class="mono">${fmtCoins(pm.alchemySpeedVi.netCostPerCane)}</span>/cane × ${pe.canesPerPet} canes = <strong class="val-red">−${fmtCoins(pe.brewCostPerPet)}/pet</strong> (${fmtCoins(pm.alchemySpeedVi.derpyBrewCostPerLv100Pet)} during Derpy). <span class="val-amber">Strictly capped by AH Lv.100 daily demand!</span></li>`
                : ''
            }
            ${
              sp && pe.shareSlots > 0
                ? `<li><strong>Exp Share (${pe.shareSlots} slot${pe.shareSlots > 1 ? 's' : ''} @ ${pe.shareRatePct}%):</strong> ${esc(sp.name)} (Lv.${sp.loLvl}→${sp.hiLvl} net +${fmtCoins(sp.netProfit)}) — ${
                    pe.useShareItem
                      ? `<span class="val-green">EQUIP ${fmtCoins(pe.expSharePrice)} Exp Share Item</span> (+${fmtCoins(sp.netProfit)} &gt; ${fmtCoins(pe.expShareBreakEven)} break-even)`
                      : `<span class="val-muted">USE FREE SLOT ONLY</span> (+${fmtCoins(sp.netProfit)} ≤ ${fmtCoins(pe.expShareBreakEven)} break-even)`
                  } → ${pe.shareXpHrTotal}M XP/h = <strong class="val-green">+${fmtCoins(pe.shareCph)}/hr</strong></li>`
                : `<li><strong>Exp Share:</strong> Disabled (check <em>Exp Share</em> above to include passive Exp Share slots).</li>`
            }
            ${
              isPrimaryPet && activePetModel.extraLootHr > 0
                ? `<li><strong>Side Loot / Drops:</strong> ${state.includePetSideLoot ? `+${fmtCoins(pe.sideLootCph)}/hr included (Pure Pet: ${fmtCoins(pe.purePetCph)}/hr → Total: ${fmtCoins(pe.totalCph)}/hr)` : `Excluded — showing Pure Pet Leveling profit (${fmtCoins(pe.purePetCph)}/hr)`}</li>`
                : ''
            }
            ${activePetModel.note ? `<li>${esc(activePetModel.note)}</li>` : ''}
          </ul>
          ${
            boostRows.length > 0
              ? `<div style="margin-top:8px;">
                   <div style="font-size:11px; font-weight:600; color:var(--text-secondary); margin-bottom:4px;">Live 0.28 Boost Item Break-Even &amp; ROI Comparison (${esc(ap.name)} · G₀ = ${pe.g0} PG)</div>
                   <div class="table-scroll" style="border:1px solid var(--border); border-radius:var(--radius-sm); overflow-x:auto;">
                     <table class="wiki-drop-table">
                       <thead>
                         <tr>
                           <th>Boost Item (Consumed)</th>
                           <th class="num">Total PG</th>
                           <th class="num">${pe.isAlchemyBurst ? 'Canes/Pet' : 'Pet XP/h'}</th>
                           <th class="num">Item Cost</th>
                           <th class="num">Active Coins/h</th>
                         </tr>
                       </thead>
                       <tbody>
                         ${boostRows
                           .map(
                             (r) => `
                           <tr class="${r.isOptimal ? 'opt-row' : ''}">
                             <td>
                               ${esc(r.name)}
                               ${r.isOptimal ? ' <span class="badge badge-gold" style="font-size:9px; padding:1px 4px;">OPTIMAL</span>' : ''}
                               ${r.isSelected && !r.isOptimal ? ' <span class="badge badge-blue" style="font-size:9px; padding:1px 4px;">SELECTED</span>' : ''}
                             </td>
                             <td class="num">${r.pgTot} (${r.pgMult.toFixed(2)}×)</td>
                             <td class="num">${pe.isAlchemyBurst ? `${r.canes} canes` : `${r.petXpHr}M`}</td>
                             <td class="num ${r.cost > 5000000 ? 'val-red' : 'val-muted'}">${fmtCoins(r.cost)}</td>
                             <td class="num ${r.activeCph >= 0 ? 'val-gold' : 'val-red'}">${r.activeCph >= 0 ? '' : ''}${fmtCoins(r.activeCph)}/h</td>
                           </tr>
                         `
                           )
                           .join('')}
                       </tbody>
                     </table>
                   </div>
                 </div>`
              : ''
          }
          <div style="font-size:10.5px; color:var(--text-muted); margin-top:7px;">
            <strong>0.28 Rules:</strong> Mining &amp; Fishing give <strong>1.5× Pet XP</strong> · Off-skill pets suffer a <strong>1/3× penalty</strong> (only beats on-skill when off-skill CPMX &gt; 3× on-skill) · Never feed <strong>Carrot Candies</strong> (~18.5M cost for 10M XP + permanently ruins BIN resale value!).
          </div>
        </div>
      </div>
    `;
  }

  if (empD?.kismet) {
    const k = empD.kismet;
    deepIntelHtml += `
      <div class="drawer-section">
        <h3>Kismet Feather Reroll Strategy (${esc(k.chestName)} Chest · Live ${fmtCoins(k.kismetPrice)})</h3>
        <div class="formula-card" style="border-left-color: ${k.isProfitable ? 'var(--green)' : 'var(--red)'};">
          <div class="formula-eq" style="color:${k.isProfitable ? 'var(--green)' : 'var(--red)'};">${esc(k.verdict)}</div>
          <ul class="formula-list">
            <li>Expected Reroll Chest Net EV: <strong>${fmtCoins(k.rerollChestEv)}</strong> vs Live Kismet Feather Price: <strong>${fmtCoins(k.kismetPrice)}</strong></li>
            <li>Decision Rule: Reroll iff first-roll chest net profit <span class="mono">V_chest &lt; ${fmtCoins(Math.max(0, k.keepThreshold))}</span>${k.isProfitable ? ` (triggers on ~${k.probRerollPct}% of runs → +${fmtCoins(k.netEvPerRun)}/S+ net)` : ' — NEVER reroll on this floor at current prices'}</li>
          </ul>
          <div class="book-grid" style="margin-top:8px;">
            <div class="book-col">
              <div class="book-col-title val-green">KEEP (Do NOT Use Kismet)</div>
              ${k.keepItems.slice(0, 7).map((it) => `<div class="book-row" style="font-size:11.5px;"><span>${esc(it)}</span></div>`).join('')}
            </div>
            <div class="book-col">
              <div class="book-col-title val-gold">REROLL WITH KISMET</div>
              ${k.rerollItems.slice(0, 7).map((it) => `<div class="book-row" style="font-size:11.5px;"><span>${esc(it)}</span></div>`).join('')}
            </div>
          </div>
        </div>
      </div>
    `;
  }

  if (empD?.rngMeter?.best) {
    const rm = empD.rngMeter;
    const b = rm.best;
    const lb = rm.isSlayer && liveAdj?.liveMeterBoost ? liveAdj.liveMeterBoost : null;
    const dispBase = lb ? lb.baseProb : b.baseProb;
    const dispEff = lb ? lb.effProb : b.effProb;
    const dispBoost = lb ? lb.boostMult : b.boostMult;
    const dispNoMeter = lb ? lb.expectedRunsNoMeter : b.expectedRunsNoMeter;
    const dispWithMeter = lb ? lb.expectedRunsWithMeter : b.expectedRunsWithMeter;
    const dispFullEv = lb ? lb.deltaProb * b.netProfit : b.fullMeterEvPerRun;
    deepIntelHtml += `
      <div class="drawer-section">
        <h3>Wiki RNG Meter Optimization (3× Linear Weight Formula${rm.isSlayer && liveAdj ? ` · @ ${liveAdj.effMf} MF` : ''})</h3>
        <div class="formula-card" style="border-left-color: var(--gold);">
          <div class="formula-eq">Optimal Target: ${esc(b.name)} — ${b.reqXp.toLocaleString()} XP/Score (${b.runsToGuarantee} runs to 100% guarantee)</div>
          <ul class="formula-list">
            <li>Drop Rate Boost: <span class="mono">${(dispBase * 100).toFixed(3)}% → ${(dispEff * 100).toFixed(3)}%</span> (<strong>${dispBoost}×</strong> effective odds · expected runs ${dispNoMeter} → <strong>${dispWithMeter}</strong>)</li>
            <li>Live Net Value: <strong>${fmtCoins(b.netProfit)}</strong> (${fmtCoins(b.grossPrice)}${b.chestCost ? ` − ${fmtCoins(b.chestCost)} chest` : ''}) → Full Meter Value <strong>+${fmtCoins(dispFullEv)}/run</strong></li>
            ${rm.launchNote ? `<li style="color:var(--amber);">${esc(rm.launchNote)}</li>` : ''}
          </ul>
          ${
            rm.alternatives?.length > 1
              ? `<div class="book-col" style="margin-top:6px;">
                  <div class="book-col-title">RNG Meter Target Ranking (Live Net Profit / Meter Score)</div>
                  ${rm.alternatives
                    .map(
                      (alt) =>
                        `<div class="book-row" style="font-size:11.5px;"><span>${esc(alt.name)} (${alt.reqXp.toLocaleString()} XP · ${alt.runsToGuarantee} runs)</span><span class="val-gold">+${fmtCoins(alt.fullMeterEvPerRun)}/run</span></div>`
                    )
                    .join('')}
                </div>`
              : ''
          }
        </div>
      </div>
    `;
  }

  if (empD?.shardHunting) {
    const sh = empD.shardHunting;
    deepIntelHtml += `
      <div class="drawer-section">
        <h3>Shard Hunting Tool &amp; Pocket Black Hole Check</h3>
        <div class="formula-card" style="border-left-color: ${sh.requiresPocketBlackHole ? 'var(--red)' : 'var(--green)'};">
          <div class="formula-eq">${esc(sh.toolLabel)} — ${sh.requiresPocketBlackHole ? `Slows Kills/Hr (−${sh.slowdownPctPf}% PF / −${sh.slowdownPctChill}% Starter)` : 'Zero Pocket Black Hole Slowdown'}</div>
          <ul class="formula-list">
            <li>${esc(sh.note)}</li>
          </ul>
        </div>
      </div>
    `;
  }

  if (row.extra?.tierAnomaly || empD?.tierAdjustments?.length) {
    const ta = row.extra?.tierAnomaly;
    deepIntelHtml += `
      <div class="drawer-section">
        <h3>Illogical Tier Pricing Guard (2-for-1 Book Combine Parity)</h3>
        <div class="formula-card" style="border-left-color: var(--amber);">
          <ul class="formula-list">
            ${ta ? `<li>${esc(ta.reason)}</li>` : ''}
            ${(empD?.tierAdjustments || []).map((line) => `<li>${esc(line)}</li>`).join('')}
          </ul>
        </div>
      </div>
    `;
  }

  if (row.extra?.minionOffline) {
    const mo = row.extra.minionOffline;
    deepIntelHtml += `
      <div class="drawer-section">
        <h3>Offline NPC vs Active Collect Comparison (${mo.slots} Slots)</h3>
        <div class="stat-verify-grid" style="grid-template-columns:repeat(3, 1fr);">
          <div class="stat-mini">
            <div class="stat-mini-label">Selected Mode</div>
            <div class="stat-mini-val val-gold">${fmtCoins(mo.activeDay)}/d</div>
            <div style="font-size:10.5px; color:var(--text-muted);">${fmtCoins(mo.activeDay * 30)}/mo</div>
          </div>
          <div class="stat-mini">
            <div class="stat-mini-label">100% NPC Floor</div>
            <div class="stat-mini-val">${fmtCoins(mo.npcDay)}/d</div>
            <div style="font-size:10.5px; color:var(--text-muted);">${fmtCoins(mo.npcDay * 30)}/mo</div>
          </div>
          <div class="stat-mini">
            <div class="stat-mini-label">90% Hopper AFK</div>
            <div class="stat-mini-val val-green">${fmtCoins(mo.hopperDay)}/d</div>
            <div style="font-size:10.5px; color:var(--text-muted);">${fmtCoins(mo.hopperDay * 30)}/mo (${mo.npcGuaranteedPct}% safe)</div>
          </div>
        </div>
      </div>
    `;
  }

  $('drawer-body').innerHTML = `
    <div class="drawer-stats">
      ${drawerStats
        .map(
          (st) => `
        <div class="stat-box">
          <div class="stat-box-label">${esc(st.label)}</div>
          <div class="stat-box-val ${st.cls || ''}">${esc(st.val)}</div>
        </div>
      `
        )
        .join('')}
    </div>

    ${datasetCompareHtml}
    ${formulaHtml}
    ${deepIntelHtml}
    ${statVerifyHtml}

    ${
      pb.commands?.length
        ? `<div class="drawer-section">
            <h3>In-Game Commands (Click to Copy)</h3>
            <div class="cmd-row">
              ${pb.commands
                .map((c) => `<button class="cmd-chip" type="button" data-cmd="${esc(c)}">${esc(c)} <span class="cmd-copy-hint">Copy</span></button>`)
                .join('')}
            </div>
          </div>`
        : ''
    }

    ${breakdownHtml}
    ${chartHtml}
    ${bookHtml}

    <div class="drawer-section">
      <h3>Step-by-Step Execution Method (${esc(pb.location || 'SkyBlock')})</h3>
      <ol class="step-list">
        ${(pb.steps || [])
          .map(
            (st, idx) => `
          <li class="step-item">
            <span class="step-num">${idx + 1}</span>
            <span>${esc(st)}</span>
          </li>
        `
          )
          .join('')}
      </ol>
    </div>

    ${
      pb.risks?.length
        ? `<div class="drawer-section">
            <h3>Risks, Limits &amp; Evidence</h3>
            <ul class="risk-list">
              ${pb.risks
                .map((rk) => `<li class="risk-item ${rk.includes('HIGH MANIPULATION') || rk.includes('WARNING:') ? 'danger' : ''}">${esc(rk)}</li>`)
                .join('')}
            </ul>
          </div>`
        : ''
    }

    ${
      pb.links?.length
        ? `<div class="drawer-section">
            <h3>Wiki Guides &amp; External Analytics</h3>
            <div class="link-row">
              ${pb.links.map((l) => `<a class="ext-link-btn" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.label)} ↗</a>`).join('')}
            </div>
          </div>`
        : ''
    }
  `;

  $('drawer-body')
    .querySelectorAll('.cmd-chip')
    .forEach((b) => b.addEventListener('click', () => copyCommand(b.dataset.cmd)));

  $('drawer-body')
    .querySelectorAll('button[data-cr]')
    .forEach((b) =>
      b.addEventListener('click', () => {
        state.chartRange = b.dataset.cr;
        renderDrawerBody();
      })
    );

  $('drawer-body')
    .querySelectorAll('button[data-tv]')
    .forEach((b) =>
      b.addEventListener('click', () => {
        state.treeViewMode = b.dataset.tv;
        renderDrawerBody();
      })
    );

  $('drawer-body')
    .querySelectorAll('button[data-ds]')
    .forEach((b) =>
      b.addEventListener('click', () => {
        state.datasetMode = b.dataset.ds;
        const sel = $('dataset-mode');
        if (sel) sel.value = state.datasetMode;
        renderView();
        renderDrawerBody();
      })
    );

  $('drawer-body')
    .querySelectorAll('button[data-pet-toggle]')
    .forEach((b) =>
      b.addEventListener('click', () => {
        state.includePetLeveling = !state.includePetLeveling;
        renderSubTabs();
        renderView();
        renderDrawerBody();
      })
    );
}

function renderAll() {
  renderChrome();
  renderSubTabs();
  renderView();
}

// === EVENT LISTENERS ===
document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.activeTab = btn.dataset.tab;
    $('sidebar').classList.remove('open');
    renderAll();
  });
});

$('search-input').addEventListener('input', (e) => {
  state.search = e.target.value.trim();
  renderView();
});

$('purse-select').addEventListener('change', (e) => {
  state.maxPurse = e.target.value === 'Infinity' ? Infinity : Number(e.target.value);
  renderView();
});

$('effort-select').addEventListener('change', (e) => {
  state.effort = e.target.value;
  renderView();
});

$('hide-manip').addEventListener('change', (e) => {
  state.hideManipulated = e.target.checked;
  renderView();
});

$('tax-select').addEventListener('change', (e) => {
  state.userTaxBase = Number(e.target.value);
  renderView();
});

$('poll-select').addEventListener('change', async (e) => {
  const sec = Number(e.target.value);
  try {
    const r = await fetch('/api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pollIntervalSec: sec })
    });
    if (r.ok) showToast(`Live refresh cadence updated to ${sec}s`);
  } catch {
    showToast('Failed to update refresh cadence');
  }
});

$('btn-refresh').addEventListener('click', async () => {
  $('btn-refresh').textContent = 'Polling...';
  try {
    await fetch('/api/refresh', { method: 'POST' });
    showToast('Fresh data pulled from Hypixel & Coflnet');
  } finally {
    $('btn-refresh').textContent = 'Refresh';
  }
});

$('btn-theme').addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme');
  const next = cur === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  $('btn-theme').textContent = next === 'dark' ? 'Light' : 'Dark';
});

$('mobile-menu-btn').addEventListener('click', () => {
  $('sidebar').classList.toggle('open');
});

$('drawer-close').addEventListener('click', closePlaybook);
$('drawer-backdrop').addEventListener('click', closePlaybook);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closePlaybook();
});

fetch('/api/snapshot')
  .then((r) => (r.ok ? r.json() : null))
  .then((snap) => {
    if (snap && !state.snapshot) {
      state.snapshot = snap;
      renderAll();
    }
  })
  .catch(() => {});

connectSSE();
