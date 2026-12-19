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
  customSuccessRate: null, // null = empirical floor/mode default, or number 0.40..1.00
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
    `1 Minion Net = ${fmtCoins(grossDay)} − ${fmtCoins(fuelUpkeep)} = ${fmtCoins(netDay)}/day (${fmtCoins(netHr)}/hr)`,
    `Total (${slots} Slots) = ${fmtCoins(netDay)} × ${slots} = ${fmtCoins(netDay * slots)}/day (${fmtCoins(netHr * slots)}/hr)`
  ];

  const cphBreakdown = {
    formula: `${fmtCoins(netDay)}/day × ${slots} slots = ${fmtCoins(netDay * slots)}/day (${fmtCoins(netHr * slots)}/hr)`,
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
  gameplay: ['Active Money-Making Methods — Empirical Runtimes & Profile Benchmarks', 'Re-evaluated using sampled >20-completion endgame profiles (Tukey IQR cleaned) and 2025/2026 Slayer/Kuudra timing logs. Switch Party/Pace mode to inspect real Coins/Hr math.'],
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
    pills = [
      ['ALL', `All (${s?.activeTasks?.length || 0})`],
      ['Dungeon', 'Dungeons'],
      ['Slayer', 'Slayer'],
      ['Kuudra', 'Kuudra'],
      ['Mining', 'Mining'],
      ['Farming', 'Farming'],
      ['Hunting', 'Hunting'],
      ['Fishing', 'Fishing'],
      ['Mob Farming', 'Mob Farming'],
      ['Foraging', 'Foraging'],
      ['Garden', 'Garden'],
      ['Daily', 'Dailies']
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
    ctx.classList.remove('hidden');
    ctx.innerHTML = `
      <div class="context-controls">
        <label class="inline-control">
          <span>Party / Pace</span>
          <select id="pace-select" class="select-sm">
            <option value="perm" ${state.paceMode === 'perm' ? 'selected' : ''}>Perm Party / Endgame</option>
            <option value="pf" ${state.paceMode === 'pf' ? 'selected' : ''}>Party Finder / Realistic</option>
            <option value="chill" ${state.paceMode === 'chill' ? 'selected' : ''}>Chill / Budget</option>
          </select>
        </label>
        <label class="inline-control">
          <span>S+ / Clear Rate</span>
          <select id="splus-select" class="select-sm">
            <option value="auto" ${csr == null ? 'selected' : ''}>Empirical by Floor (Auto)</option>
            <option value="1.0" ${csr === 1.0 ? 'selected' : ''}>100% S+ (Zero Fails)</option>
            <option value="0.95" ${csr === 0.95 ? 'selected' : ''}>95% S+ (Sweat Perm)</option>
            <option value="0.85" ${csr === 0.85 ? 'selected' : ''}>85% S+ (Good PF)</option>
            <option value="0.75" ${csr === 0.75 ? 'selected' : ''}>75% S+ (Avg F7/M7 PF)</option>
            <option value="0.60" ${csr === 0.60 ? 'selected' : ''}>60% S+ (Scuffed PF)</option>
            <option value="0.50" ${csr === 0.50 ? 'selected' : ''}>50% S+ (Heavy Throws)</option>
          </select>
        </label>
        <span class="val-muted">Models S+ Bedrock loss, wasted throw/wipe time &amp; extra PF requeue.</span>
      </div>
      <div style="display:flex; gap:6px; flex-wrap:wrap;">
        ${db?.paulEzPzActive ? '<span class="badge badge-green">Paul EZPZ +10 Score Active (Fail Rates Halved!)</span>' : ''}
        <span class="badge badge-gold">${db?.profilesFetched || 0} Endgame Profiles (&gt;20 Comps · IQR)</span>
      </div>
    `;
    $('pace-select').addEventListener('change', (e) => {
      state.paceMode = e.target.value;
      renderView();
    });
    $('splus-select').addEventListener('change', (e) => {
      state.customSuccessRate = e.target.value === 'auto' ? null : Number(e.target.value);
      renderView();
    });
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
            <option value="best" ${mc.sellMode === 'best' ? 'selected' : ''}>Best BZ / NPC (Collect)</option>
            <option value="hopper" ${mc.sellMode === 'hopper' ? 'selected' : ''}>90% Enchanted Hopper (AFK)</option>
            <option value="npc" ${mc.sellMode === 'npc' ? 'selected' : ''}>100% NPC Floor</option>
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
      ? `Active Methods (${s.activeTasks.length} Tasks · Empirical Runtimes & Profile Benchmarks)`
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
        { priceStats: f.priceStats, cphBreakdown: f.cphBreakdown }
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
    el.innerHTML = `
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>Book Combine</th>
              <th class="num">2× Input</th>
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
                <td><strong>2× ${esc(b.startName)} → ${esc(b.endName)}</strong></td>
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
          'Enchanted Book Combine',
          b.endTag,
          b.playbook,
          [
            { label: '2× Input Cost', val: fmtCoins(b.combineCost) },
            { label: 'Profit / Combine', val: `+${fmtCoins(b.unitProfit)}`, cls: 'val-green' },
            { label: 'Coins / Hr', val: `${fmtCoins(b.profitPerHour)}/hr`, cls: 'val-gold' }
          ],
          { priceStats: b.priceStats, cphBreakdown: b.cphBreakdown }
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

function recalcWithSuccessOverride(t, pObj, overrideP) {
  if (!pObj) return { cph: t.coinsPerHour, rate: 0, sPct: 100, dragPct: 0, cycleLabel: '—' };
  const emp = t.empirical;
  if (overrideP == null || !emp?.supportsSuccessOverride) {
    return {
      cph: pObj.coinsPerHour,
      rate: pObj.ratePerHour,
      sPct: pObj.successRatePct ?? 100,
      dragPct: pObj.failDragPct ?? 0,
      cycleLabel: pObj.cycleLabel
    };
  }
  const p = Math.max(0.1, Math.min(1, overrideP));
  const tOk = pObj.cycleSec || 180;
  const tFail = pObj.failCycleSec || tOk;
  const salv = emp.salvageRatio || 0;
  const expT = p * tOk + (1 - p) * tFail;
  const effSPlus = (3600 * p) / expT;
  const rewardEq = (3600 * (p + (1 - p) * salv)) / expT;
  const naive = 3600 / tOk;
  const dragPct = Math.max(0, (1 - rewardEq / naive) * 100);
  const feeDrain = emp.questFee > 0 ? emp.questFee * ((1 - p) / p) : 0;
  const cph = emp.questFee > 0 ? Math.max(0, (emp.evPerUnit - feeDrain) * effSPlus) : Math.max(0, emp.evPerUnit * rewardEq);
  return {
    cph,
    rate: Number(effSPlus.toFixed(2)),
    sPct: Math.round(p * 100),
    dragPct: Number(dragPct.toFixed(1)),
    cycleLabel: pObj.cycleLabel
  };
}

function renderGameplay(s, el) {
  const cat = state.subTab.gameplay;
  const pace = state.paceMode;
  const paceLabel = pace === 'perm' ? 'Perm / Endgame' : pace === 'chill' ? 'Chill / Budget' : 'Realistic / PF';
  const ovP = state.customSuccessRate;

  // Endgame Dungeon Profile Benchmark Strip (visible on ALL or Dungeon)
  let benchHtml = '';
  const db = s.dungeonBenchmarks;
  if (db?.floors && (cat === 'ALL' || cat === 'Dungeon')) {
    const order = ['F5', 'F6', 'F7', 'M3', 'M4', 'M5', 'M6', 'M7'];
    benchHtml = `
      <div class="bench-strip">
        <div class="bench-head">
          <span class="bench-title">Endgame Dungeon Floor Benchmarks (&gt;${db.minCompletionsFilter || 20} Comps · IQR Cleaned · S+ Failure Adjusted)</span>
          <span class="bench-sub">${db.profilesFetched || 0} live profiles (med Cata ${db.medianSampledCataLevel || '—'}) · Mode: <strong class="val-gold">${paceLabel}</strong> · S+ Rate: <strong class="val-gold">${ovP != null ? `${Math.round(ovP * 100)}% (Custom)` : 'Empirical/Floor'}</strong></span>
        </div>
        <div class="bench-grid">
          ${order
            .map((fl) => {
              const b = db.floors[fl];
              if (!b) return '';
              const p = b.paces[pace] || b.paces.pf;
              let effRate = p.runsPerHour;
              let sPct = p.sPlusRatePct;
              let dragPct = p.failDragPct;
              if (ovP != null) {
                const expT = ovP * p.totalCycleSec + (1 - ovP) * p.failCycleSec;
                effRate = Number(((3600 * ovP) / expT).toFixed(2));
                const req = (3600 * (ovP + (1 - ovP) * (b.salvageRatio || 0))) / expT;
                sPct = Math.round(ovP * 100);
                dragPct = Number(Math.max(0, (1 - req / p.naiveRunsPerHour) * 100).toFixed(1));
              }
              return `
                <div class="bench-card">
                  <div class="bench-floor">
                    <span>${fl}</span>
                    <span class="badge ${sPct >= 90 ? 'badge-green' : sPct >= 75 ? 'badge-amber' : 'badge-red'}" style="font-size:10px;">${sPct}% S+ · n=${b.profilesOver20}</span>
                  </div>
                  <div class="bench-metric">Med PB: <strong style="color:var(--text-primary);">${fmtSec(b.pbMedianSec)}</strong> <span class="val-muted">(${fmtSec(b.pbQ1Sec)}–${fmtSec(b.pbQ3Sec)})</span></div>
                  <div class="bench-metric">Eff. S+: <strong class="val-gold">${effRate}/hr</strong> <span class="val-muted">(${p.cycleLabel})</span></div>
                  <div style="font-size:10.5px; color:var(--text-muted);">${dragPct > 0 ? `<span style="color:var(--amber);">−${dragPct}% fail drag</span> · ` : ''}Med ${b.medianCompletions} runs · Cata ${b.medianCataLevel}</div>
                </div>
              `;
            })
            .join('')}
        </div>
      </div>
    `;
  }

  const rows = s.activeTasks
    .map((t) => {
      const pObj = t.empirical?.paces?.[pace];
      const adj = recalcWithSuccessOverride(t, pObj, ovP);
      const sTag = t.empirical?.supportsSuccessOverride ? ` · ${adj.sPct}% ok` : '';
      const cycleText = pObj ? `${adj.cycleLabel} · ${adj.rate} ${t.empirical.unitLabel}${sTag}` : '—';
      return { ...t, adjCph: adj.cph, adjMeta: adj, cycleText, activePaceObj: pObj };
    })
    .filter((t) => {
      if (cat !== 'ALL' && t.category !== cat) return false;
      return matchesSearch(t.name, t.category, t.where, t.island, t.description, t.requirements.join(' '));
    })
    .sort((a, b) => b.adjCph - a.adjCph);

  if (!rows.length) {
    el.innerHTML = `${benchHtml}<div class="empty-state">No gameplay methods match your search or category filter.</div>`;
    return;
  }

  el.innerHTML = `
    ${benchHtml}
    <div class="table-scroll">
      <table class="data-table">
        <thead>
          <tr>
            <th>#</th>
            <th>Method &amp; Location</th>
            <th>Category / Status</th>
            <th class="num">${paceLabel} Coins/Hr</th>
            <th class="num">Eff. Rate &amp; S+ %</th>
            <th class="num">Sample</th>
            <th>Formula</th>
          </tr>
        </thead>
        <tbody>
          ${rows
            .map(
              (t, i) => `
            <tr data-idx="${i}">
              <td class="mono val-muted">${i + 1}</td>
              <td>
                <div class="item-cell">
                  <span class="item-title">${esc(t.name)}</span>
                  <span class="item-sub">${esc(t.where || t.island)}${t.warp ? ` · <span class="mono">${esc(t.warp)}</span>` : ''}</span>
                </div>
              </td>
              <td>
                <div style="display:flex; flex-direction:column; gap:2px; align-items:flex-start;">
                  <span class="badge badge-blue">${esc(t.category)}</span>
                  ${t.available ? '<span style="font-size:10.5px; color:var(--green);">Available</span>' : '<span style="font-size:10.5px; color:var(--amber);">Event-Gated</span>'}
                </div>
              </td>
              <td class="num">
                <div class="cost-compare">
                  <span class="val-gold">${fmtCoins(t.adjCph)}/hr</span>
                  ${t.adjMeta.dragPct > 0 ? `<span style="font-size:10.5px; color:var(--amber);">−${t.adjMeta.dragPct}% fail drag</span>` : ''}
                </div>
              </td>
              <td class="num val-muted" style="font-size:12px;">${esc(t.cycleText)}</td>
              <td class="num val-muted">${t.contributors}p · ${t.communityTrackedHours.toFixed(0)}h</td>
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
      const t = rows[Number(tr.dataset.idx)];
      openPlaybook(
        t.name,
        `${t.category} · ${t.empirical?.modelType || 'Empirical Model'}`,
        t.drops[0]?.itemTag || null,
        t.playbook,
        [
          { label: `${paceLabel} / Hr`, val: `${fmtCoins(t.adjCph)}/hr`, cls: 'val-gold' },
          { label: t.empirical?.supportsSuccessOverride ? 'S+ / Clear Rate' : 'Active Pace', val: t.empirical?.supportsSuccessOverride ? `${t.adjMeta.sPct}% (−${t.adjMeta.dragPct}% drag)` : t.adjMeta.cycleLabel },
          { label: 'Tracked Sample', val: `${t.contributors}p (${t.communityTrackedHours.toFixed(0)}h)` }
        ],
        { drops: t.drops, requirements: t.requirements, cphBreakdown: t.cphBreakdown, empirical: t.empirical }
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
      <span><strong>Updated Post-2025 Mechanics:</strong> Corrupted Fragment NPC = <strong class="val-gold">1c</strong> (nerfed from 20c), Sulphur NPC = <strong>10c</strong> (BZ ~${(market.sulphurBzPerRawNet || 0).toFixed(1)}c), Berberis Injector = <strong>+15% speed + 288 Lush Berberis/d</strong> (Farming minions).</span>
      <span class="mono val-muted">Click any minion for full step-by-step $/Day equation</span>
    </div>
    <div class="table-scroll">
      <table class="data-table">
        <thead>
          <tr>
            <th>Minion</th>
            <th class="num">Eff. Time</th>
            <th class="num">Primary + Bonus</th>
            <th class="num">${slots} Slots/Day</th>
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
                  <span>${fmtCoins(m.primaryDay)} + ${fmtCoins(m.bonusDay)}</span>
                  ${m.fuelUpkeep > 0 ? `<span class="val-red" style="font-size:11px;">−${fmtCoins(m.fuelUpkeep)} fuel</span>` : `<span style="font-size:11px; color:var(--text-muted);">1× ${fmtCoins(m.coinsPerDay)}/d</span>`}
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
          `Apply selected loadout: Fuel (${fuels[state.minionCfg.fuel]?.name || 'E. Lava'}) + ${state.minionCfg.sellMode === 'hopper' ? 'Enchanted Hopper (90% AFK)' : 'Super Compactor 3000'}${state.minionCfg.diamondSpreading ? ' + Diamond Spreading' : ''}${m.isMobMinion && state.minionCfg.corruptSoil ? ' + Corrupt Soil' : ''}${m.isFarmingMinion && state.minionCfg.berberis ? ' + Berberis Fuel Injector' : ''}.`,
          `Place across ${slots} minion slots → ${fmtCoins(m.coinsPerDay * slots)}/day (${fmtCoins(m.coinsPerHour * slots)}/hr) with ${m.paybackDays < 999 ? `${m.paybackDays} days` : 'N/A'} payback.`,
          `Note: ${m.note}`
        ],
        risks: [
          'Post-Jan 2025 Corrupt Soil Nerf: Corrupted Fragment NPC value is 1 coin (down from 20c), so Sulphur (10c NPC / BZ Enchanted Sulphur) & primary drops drive profit.',
          'All Bazaar product prices are statistically smoothed over multi-day anchors to protect against temporary manipulation spikes.'
        ],
        links: [
          { label: 'Minions Wiki Guide', url: 'https://hypixelskyblock.minecraft.wiki/w/Minions' },
          { label: 'MinionAH Marketplace', url: 'https://minionah.com/' }
        ]
      };
      openPlaybook(
        `${m.name} T${m.tier} (${slots} Slots)`,
        `Passive Minion Money/Day Calculator · ${m.category}`,
        m.productTags[0] || null,
        pb,
        [
          { label: `${slots} Slots / Day`, val: fmtCoins(m.coinsPerDay * slots), cls: 'val-gold' },
          { label: '1 Minion / Day', val: fmtCoins(m.coinsPerDay), cls: 'val-green' },
          { label: `Payback (${fmtCoins(m.setupCost * slots)})`, val: m.paybackDays < 999 ? `${m.paybackDays} days` : '—' }
        ],
        { cphBreakdown: m.cphBreakdown, minionDrops: m.dropLines }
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
                      return `
                        <div class="pace-card ${state.paceMode === pk ? 'active' : ''}">
                          <div style="font-size:10.5px; font-weight:700; color:var(--text-muted); text-transform:uppercase;">${esc(p.label)}</div>
                          <div class="mono val-gold" style="font-size:13.5px; margin-top:2px;">${fmtCoins(p.coinsPerHour)}/hr</div>
                          <div class="mono" style="font-size:11px; color:var(--text-secondary);">${esc(p.cycleLabel)} · ${p.ratePerHour} ${esc(row.extra.empirical.unitLabel)}</div>
                          ${p.successRatePct != null && p.successRatePct < 100 ? `<div class="mono" style="font-size:10.5px; color:var(--amber); margin-top:2px;">${p.successRatePct}% S+/ok (−${p.failDragPct}% fail drag)</div>` : ''}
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
        <h3>Hourly Drop Value Breakdown (Smoothed Live Prices)</h3>
        <div class="book-col">
          ${row.extra.drops
            .slice(0, 8)
            .map((d) => {
              const rateStr = d.ratePerHour > 0 && d.ratePerHour < 0.1 ? d.ratePerHour.toFixed(3) : d.ratePerHour.toFixed(1);
              return `<div class="book-row"><span>${esc(d.itemName)} (${rateStr}/hr)</span><span class="val-gold">${fmtCoins(d.contributionPerHour)}/hr</span></div>`;
            })
            .join('')}
        </div>
      </div>
    `;
  }

  $('drawer-body').innerHTML = `
    <div class="drawer-stats">
      ${(row.stats || [])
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

    ${formulaHtml}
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
