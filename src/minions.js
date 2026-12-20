import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { safeSmoothedSellPrice, orderBookVwap } from './stats.js';
import { formatCoins } from './playbooks.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MINIONS_PATH = path.resolve(__dirname, '../data/minions.json');

let cachedMinionDb = null;

export function loadMinionDb() {
  if (cachedMinionDb) return cachedMinionDb;
  try {
    cachedMinionDb = JSON.parse(fs.readFileSync(MINIONS_PATH, 'utf-8'));
  } catch (err) {
    console.warn('[MinionEngine] Failed to load data/minions.json:', err.message);
    cachedMinionDb = { count: 0, minions: [] };
  }
  return cachedMinionDb;
}

export const MINION_FUELS = {
  none: { id: 'none', name: 'No Fuel', speedPct: 0, outputMult: 1, consumable: false, bzTag: null, hoursPerUnit: 0 },
  lava: { id: 'lava', name: 'Enchanted Lava Bucket (+25%)', speedPct: 0.25, outputMult: 1, consumable: false, bzTag: 'ENCHANTED_LAVA_BUCKET', hoursPerUnit: 0 },
  magma: { id: 'magma', name: 'Magma Bucket (+30%)', speedPct: 0.30, outputMult: 1, consumable: false, bzTag: 'MAGMA_BUCKET', hoursPerUnit: 0 },
  plasma: { id: 'plasma', name: 'Plasma Bucket (+35%)', speedPct: 0.35, outputMult: 1, consumable: false, bzTag: 'PLASMA_BUCKET', hoursPerUnit: 0 },
  hamster: { id: 'hamster', name: 'Hamster Wheel (+50%, 24h)', speedPct: 0.50, outputMult: 1, consumable: true, bzTag: 'HAMSTER_WHEEL', hoursPerUnit: 24 },
  foul_flesh: { id: 'foul_flesh', name: 'Foul Flesh (+90%, 5h)', speedPct: 0.90, outputMult: 1, consumable: true, bzTag: 'FOUL_FLESH', hoursPerUnit: 5 },
  hyper_catalyst: { id: 'hyper_catalyst', name: 'Hyper Catalyst (4x Drops, 6h)', speedPct: 0, outputMult: 4, consumable: true, bzTag: 'HYPER_CATALYST', hoursPerUnit: 6 }
};

/**
 * Computes smoothed Bazaar sell price + live buy-order cost for any tag.
 */
function getSmoothedBzUnit(tag, bzProducts, coflBzSpreadMap, coflPricesChange, baseBzTax) {
  const prod = bzProducts?.[tag];
  if (!prod?.quick_status) return { sellNet: 0, buyOrder: 0, spotSell: 0, wasCapped: false };
  const qs = prod.quick_status;
  const spotSell = prod.buy_summary?.[0]?.pricePerUnit ?? qs.buyPrice ?? 0;
  const vwapSell = orderBookVwap(prod.buy_summary, 16) || spotSell;
  const buyOrder = (prod.sell_summary?.[0]?.pricePerUnit ?? qs.sellPrice ?? 0) + 0.1;
  const ch = coflPricesChange?.[tag];
  const cofl = coflBzSpreadMap?.get(tag);
  const dailyVol = Math.min(qs.buyMovingWeek || 0, qs.sellMovingWeek || 0) / 7;

  const st = safeSmoothedSellPrice({
    spotPrice: spotSell,
    vwapPrice: vwapSell,
    recentPrice: ch?.recent || 0,
    medianPrice: cofl?.flip?.medianBuyPrice || 0,
    monthlyPrice: ch?.monthly || 0,
    dailyVolume: dailyVol,
    isBazaar: true
  });

  // For minion products sold on Bazaar, use conservative sellPrice * (1 - tax)
  const sellGross = st.safeSellPrice > 0 ? st.safeSellPrice : spotSell;
  return {
    sellNet: sellGross * (1 - baseBzTax),
    buyOrder: buyOrder > 0.1 ? buyOrder : spotSell,
    spotSell,
    wasCapped: st.wasCapped
  };
}

/**
 * Computes transparent Money/Day & Money/Hour formulas for a single minion given live prices and config.
 */
export function evaluateMinion(minionSpec, liveMarket, cfg = {}) {
  const fuelKey = cfg.fuel || 'lava';
  const fuel = MINION_FUELS[fuelKey] || MINION_FUELS.lava;
  const useDiamondSpreading = cfg.diamondSpreading !== false;
  const useCorruptSoil = Boolean(cfg.corruptSoil && minionSpec.isMobMinion);
  const useBerberis = Boolean(cfg.berberis && minionSpec.isFarmingMinion);
  const useFlycatcher = Boolean(cfg.flycatcher);
  const useMithrilInfusion = Boolean(cfg.mithrilInfusion);
  const useBeaconV = Boolean(cfg.beaconV);
  const sellMode = cfg.sellMode || 'best'; // 'best' | 'hopper' | 'npc'
  const slots = Math.max(1, Math.min(31, Number(cfg.slots) || 25));

  // 1. Speed bonus & effective cooldown: T_eff = T_base / (1 + speedBonus)
  const speedComponents = [];
  let speedBonus = 0;
  if (fuel.speedPct > 0) {
    speedBonus += fuel.speedPct;
    speedComponents.push(`${fuel.name.split(' (')[0]} +${Math.round(fuel.speedPct * 100)}%`);
  }
  if (useBerberis) {
    speedBonus += 0.15;
    speedComponents.push('Berberis Injector +15%');
  }
  if (useFlycatcher) {
    speedBonus += 0.20;
    speedComponents.push('Flycatcher +20%');
  }
  if (useMithrilInfusion) {
    speedBonus += 0.10;
    speedComponents.push('Mithril Infusion +10%');
  }
  if (useBeaconV) {
    speedBonus += 0.10;
    speedComponents.push('Beacon V +10%');
  }

  const baseCooldownSec = minionSpec.baseCooldownSec;
  const effCooldownSec = baseCooldownSec / (1 + speedBonus);
  const actionsPerDay = 86400 / effCooldownSec;
  const actionsPerHarvest = minionSpec.actionsPerHarvest || 2;
  const baseHarvestsPerDay = actionsPerDay / actionsPerHarvest;
  const outputMult = fuel.outputMult || 1;
  const harvestsPerDay = baseHarvestsPerDay * outputMult;

  // 2. Primary drops revenue
  let primaryCoinsDay = 0;
  let totalItemsPerHarvest = 0;
  const dropLines = [];

  for (const d of minionSpec.liveDrops) {
    totalItemsPerHarvest += d.qty;
    const unitsPerDay = harvestsPerDay * d.qty;
    let unitPrice = d.npcPerRaw;
    let channel = 'NPC';
    if (sellMode === 'hopper') {
      unitPrice = d.npcPerRaw * 0.90;
      channel = '90% Hopper';
    } else if (sellMode === 'npc') {
      unitPrice = d.npcPerRaw;
      channel = 'NPC';
    } else {
      if (d.bzPerRawNet > d.npcPerRaw) {
        unitPrice = d.bzPerRawNet;
        channel = 'BZ (Smoothed)';
      } else {
        unitPrice = d.npcPerRaw;
        channel = 'NPC Floor';
      }
    }
    const rev = unitsPerDay * unitPrice;
    primaryCoinsDay += rev;
    dropLines.push({
      rawTag: d.rawTag,
      compactedTag: d.compactedTag,
      qtyPerHarvest: d.qty,
      unitsPerDay: Math.round(unitsPerDay),
      unitPrice: Number(unitPrice.toFixed(2)),
      channel,
      coinsPerDay: rev
    });
  }

  // 3. Diamond Spreading (10% chance per generated primary item)
  let diamondCoinsDay = 0;
  let diamondsPerDay = 0;
  if (useDiamondSpreading) {
    diamondsPerDay = harvestsPerDay * totalItemsPerHarvest * 0.10;
    const diaUnit =
      sellMode === 'hopper'
        ? liveMarket.diamondNpc * 0.90
        : sellMode === 'npc'
        ? liveMarket.diamondNpc
        : Math.max(liveMarket.diamondBzPerRawNet, liveMarket.diamondNpc);
    diamondCoinsDay = diamondsPerDay * diaUnit;
  }

  // 4. Corrupt Soil (post-Jan 28, 2025 nerf: Corrupted Fragment NPC = 1c, Sulphur NPC = 10c)
  let corruptCoinsDay = 0;
  let corruptSulphurCoins = 0;
  let corruptFragCoins = 0;
  if (useCorruptSoil) {
    const sulphurUnit =
      sellMode === 'hopper'
        ? liveMarket.sulphurNpc * 0.90
        : sellMode === 'npc'
        ? liveMarket.sulphurNpc
        : Math.max(liveMarket.sulphurBzPerRawNet, liveMarket.sulphurNpc);
    // Corrupted Fragments are non-compactable; sold at 1c NPC (0.9c in Hopper)
    const fragUnit = sellMode === 'npc' ? liveMarket.corruptFragNpc : liveMarket.corruptFragNpc * 0.90;
    corruptSulphurCoins = harvestsPerDay * sulphurUnit;
    corruptFragCoins = harvestsPerDay * fragUnit;
    corruptCoinsDay = corruptSulphurCoins + corruptFragCoins;
  }

  // 5. Berberis Fuel Injector (Farming minions only: 1 Lush Berberis every 5 min = 288/day fixed)
  let berberisCoinsDay = 0;
  if (useBerberis) {
    const berbUnit =
      sellMode === 'hopper'
        ? liveMarket.berberisNpc * 0.90
        : sellMode === 'npc'
        ? liveMarket.berberisNpc
        : Math.max(liveMarket.berberisBzPerRawNet, liveMarket.berberisNpc);
    berberisCoinsDay = 288 * berbUnit;
  }

  // 6. Consumable fuel daily upkeep
  let fuelUpkeepDay = 0;
  if (fuel.consumable && fuel.hoursPerUnit > 0) {
    const unitsPerDay = 24 / fuel.hoursPerUnit;
    fuelUpkeepDay = unitsPerDay * (liveMarket.fuelCosts[fuelKey] || 0);
  }

  const grossCoinsDay = primaryCoinsDay + diamondCoinsDay + corruptCoinsDay + berberisCoinsDay;
  const netCoinsDay = grossCoinsDay - fuelUpkeepDay;
  const netCoinsHour = netCoinsDay / 24;

  // Explicit Offline NPC profit benchmarks (always computed alongside selected sellMode):
  //  - 100% NPC Sell Floor (collect & sell directly to NPC — immune to Bazaar crashes)
  //  - 90% Enchanted Hopper (infinite 100% Offline AFK — never fills storage)
  let rawNpcPrimaryDay = 0;
  for (const d of minionSpec.liveDrops) {
    rawNpcPrimaryDay += harvestsPerDay * d.qty * d.npcPerRaw;
  }
  const rawNpcDiaDay = useDiamondSpreading ? diamondsPerDay * liveMarket.diamondNpc : 0;
  const rawNpcCorruptDay = useCorruptSoil ? harvestsPerDay * (liveMarket.sulphurNpc + liveMarket.corruptFragNpc) : 0;
  const rawNpcBerbDay = useBerberis ? 288 * liveMarket.berberisNpc : 0;
  const offlineNpcGrossDay = rawNpcPrimaryDay + rawNpcDiaDay + rawNpcCorruptDay + rawNpcBerbDay;
  const offlineNpcDay = offlineNpcGrossDay - fuelUpkeepDay;
  const offlineHopperDay = offlineNpcGrossDay * 0.90 - fuelUpkeepDay;
  const npcGuaranteedPct = netCoinsDay > 0 ? Math.min(100, Math.round((Math.max(0, offlineHopperDay) / netCoinsDay) * 100)) : 0;

  // 7. Live setup cost (1 minion + permanent upgrades/fuel)
  let upgradesCost = sellMode === 'hopper' || useCorruptSoil ? liveMarket.upgrades.ENCHANTED_HOPPER : liveMarket.upgrades.SUPER_COMPACTOR_3000;
  if (!fuel.consumable && fuel.bzTag) upgradesCost += liveMarket.fuelCosts[fuelKey] || 0;
  if (useDiamondSpreading) upgradesCost += liveMarket.upgrades.DIAMOND_SPREADING;
  if (useCorruptSoil) upgradesCost += liveMarket.upgrades.CORRUPT_SOIL;
  if (useBerberis) upgradesCost += liveMarket.upgrades.BERBERIS_FUEL_INJECTOR;
  if (useFlycatcher) upgradesCost += liveMarket.upgrades.FLYCATCHER_UPGRADE;
  if (useMithrilInfusion) upgradesCost += liveMarket.upgrades.MITHRIL_INFUSION;

  const setupCost = minionSpec.minionCraftCost + upgradesCost;
  const paybackDays = netCoinsDay > 0 ? Number((setupCost / netCoinsDay).toFixed(1)) : 9999;

  // Storage fill time estimate (items/day compacted vs maxStorage)
  const rawItemsDay = harvestsPerDay * totalItemsPerHarvest + diamondsPerDay;
  const hoursToFill =
    sellMode === 'hopper'
      ? 9999
      : Math.max(4, Math.min(720, Math.round((minionSpec.maxStorage / Math.max(1, rawItemsDay / 160)) * 24)));

  // Build explicit transparent formula lines for the UI
  const formulaLines = [
    `Effective Cooldown = ${baseCooldownSec}s ÷ (1 + ${(speedBonus * 100).toFixed(0)}%) = ${effCooldownSec.toFixed(2)}s${speedComponents.length ? ` [${speedComponents.join(', ')}]` : ''}`,
    `Harvests / Day = (86,400s ÷ ${effCooldownSec.toFixed(2)}s) ÷ ${actionsPerHarvest} action${actionsPerHarvest > 1 ? 's/harvest' : '/catch'}${outputMult > 1 ? ` × ${outputMult}x fuel` : ''} = ${Math.round(harvestsPerDay).toLocaleString()} harvests/day`,
    `Primary Drops = ${dropLines.map((dl) => `${dl.unitsPerDay.toLocaleString()}× ${dl.rawTag} @ ${dl.unitPrice}c (${dl.channel})`).join(' + ')} = +${formatCoins(primaryCoinsDay)}/day`,
    ...(useDiamondSpreading
      ? [`Diamond Spreading = ${Math.round(harvestsPerDay).toLocaleString()} × ${totalItemsPerHarvest.toFixed(2)} items × 10% = ${Math.round(diamondsPerDay).toLocaleString()} diamonds → +${formatCoins(diamondCoinsDay)}/day`]
      : []),
    ...(useCorruptSoil
      ? [`Corrupt Soil (Post-Jan 2025 Nerf) = ${Math.round(harvestsPerDay).toLocaleString()} Sulphur (+${formatCoins(corruptSulphurCoins)}) + ${Math.round(harvestsPerDay).toLocaleString()} Corrupted Frags @ ${sellMode === 'npc' ? '1.0c' : '0.9c'} (+${formatCoins(corruptFragCoins)}) = +${formatCoins(corruptCoinsDay)}/day`]
      : []),
    ...(useBerberis
      ? [`Berberis Fuel Injector = 288 Lush Berberis/day (1 every 5m fixed) → +${formatCoins(berberisCoinsDay)}/day`]
      : []),
    ...(fuelUpkeepDay > 0
      ? [`Consumable Fuel Upkeep = -${formatCoins(fuelUpkeepDay)}/day (${fuel.name})`]
      : []),
    `Offline NPC Comparison (1 Minion): 100% NPC Sell = ${formatCoins(offlineNpcDay)}/day · 90% Hopper AFK = ${formatCoins(offlineHopperDay)}/day (${npcGuaranteedPct}% of active rate guaranteed offline)`,
    `Total (${slots} Slots) = ${formatCoins(netCoinsDay * slots)}/day Active · ${formatCoins(offlineNpcDay * slots)}/day (100% NPC) · ${formatCoins(offlineHopperDay * slots)}/day (90% Hopper AFK)`
  ];

  return {
    id: minionSpec.id,
    name: minionSpec.name,
    tier: minionSpec.tier,
    category: minionSpec.category,
    isMobMinion: minionSpec.isMobMinion,
    isFarmingMinion: minionSpec.isFarmingMinion,
    baseCooldownSec,
    effCooldownSec: Number(effCooldownSec.toFixed(2)),
    speedBonusPct: Math.round(speedBonus * 100),
    actionsPerHarvest,
    harvestsPerDay: Math.round(harvestsPerDay),
    primaryCoinsDay,
    diamondCoinsDay,
    corruptCoinsDay,
    berberisCoinsDay,
    fuelUpkeepDay,
    grossCoinsDay,
    coinsPerDay: netCoinsDay,
    coinsPerHour: netCoinsHour,
    offlineNpcDay,
    offlineHopperDay,
    npcGuaranteedPct,
    setupCost,
    minionCraftCost: minionSpec.minionCraftCost,
    upgradesCost,
    paybackDays,
    hoursToFill: sellMode === 'hopper' ? 999 : hoursToFill,
    productTags: minionSpec.drops.map((d) => d.compactedTag || d.rawTag),
    req: minionSpec.req,
    note: minionSpec.note,
    dropLines,
    formulaLines
  };
}

/**
 * Prepares live-priced minion market bundle and evaluates default rankings for the engine snapshot.
 */
export function computeMinionsLive({
  bzProducts,
  npcSellById,
  coflBzSpreadMap,
  coflPricesChange,
  coflPricesNeu,
  coflMinions,
  baseBzTax
}) {
  const db = loadMinionDb();

  // Map Coflnet minion setup costs as calibration fallback for non-craftable minions (Snow, Flower)
  const coflCostByName = new Map();
  for (const cm of coflMinions?.minions || []) {
    if (cm?.name && cm?.setupCost > 0) {
      coflCostByName.set(cm.name.toLowerCase(), cm.setupCost);
    }
  }

  const buyOrderPrice = (tag) => {
    if (!tag) return 0;
    const p = bzProducts?.[tag];
    if (p?.quick_status) {
      const bo = p.sell_summary?.[0]?.pricePerUnit ?? p.quick_status.sellPrice ?? 0;
      return bo > 0 ? bo + 0.1 : (p.quick_status.buyPrice || 0);
    }
    return coflPricesNeu?.[tag] || 0;
  };

  const diaBz = getSmoothedBzUnit('ENCHANTED_DIAMOND', bzProducts, coflBzSpreadMap, coflPricesChange, baseBzTax);
  const sulBz = getSmoothedBzUnit('ENCHANTED_SULPHUR', bzProducts, coflBzSpreadMap, coflPricesChange, baseBzTax);
  const berbBz = getSmoothedBzUnit('ENCHANTED_LUSH_BERBERIS', bzProducts, coflBzSpreadMap, coflPricesChange, baseBzTax);

  const liveMarket = {
    diamondNpc: npcSellById?.get('DIAMOND') || 8,
    diamondBzPerRawNet: diaBz.sellNet / 160,
    sulphurNpc: npcSellById?.get('SULPHUR_ORE') || 10,
    sulphurBzPerRawNet: sulBz.sellNet / 160,
    corruptFragNpc: npcSellById?.get('CORRUPTED_FRAGMENT') || 1, // Verified 1c post-Jan 28, 2025 nerf!
    berberisNpc: npcSellById?.get('LUSH_BERBERIS') || 3,
    berberisBzPerRawNet: berbBz.sellNet / 160,
    fuelCosts: {
      none: 0,
      lava: buyOrderPrice('ENCHANTED_LAVA_BUCKET') || 65_000,
      magma: buyOrderPrice('MAGMA_BUCKET') || 3_800_000,
      plasma: buyOrderPrice('PLASMA_BUCKET') || 12_000_000,
      hamster: buyOrderPrice('HAMSTER_WHEEL') || 20_000,
      foul_flesh: buyOrderPrice('FOUL_FLESH') || 10_500,
      hyper_catalyst: buyOrderPrice('HYPER_CATALYST') || 295_000
    },
    upgrades: {
      SUPER_COMPACTOR_3000: buyOrderPrice('SUPER_COMPACTOR_3000') || 95_000,
      ENCHANTED_HOPPER: buyOrderPrice('ENCHANTED_HOPPER') || 420_000,
      CORRUPT_SOIL: buyOrderPrice('CORRUPT_SOIL') || 280_000,
      DIAMOND_SPREADING: buyOrderPrice('DIAMOND_SPREADING') || 12_000,
      BERBERIS_FUEL_INJECTOR: buyOrderPrice('BERBERIS_FUEL_INJECTOR') || 180_000,
      FLYCATCHER_UPGRADE: buyOrderPrice('FLYCATCHER_UPGRADE') || 21_500_000,
      MITHRIL_INFUSION: buyOrderPrice('MITHRIL_INFUSION') || 4_900_000
    }
  };

  // Pre-price every minion's drops & craft cost once per tick
  const liveSpecs = db.minions.map((m) => {
    const liveDrops = m.drops.map((d) => {
      const npcPerRaw = npcSellById?.get(d.rawTag) || d.npc || 1;
      const bzObj = getSmoothedBzUnit(d.compactedTag || d.rawTag, bzProducts, coflBzSpreadMap, coflPricesChange, baseBzTax);
      const bzPerRawNet = bzObj.sellNet > 0 ? bzObj.sellNet / (d.ratio || 1) : 0;
      return {
        ...d,
        npcPerRaw,
        bzPerRawNet: Number(bzPerRawNet.toFixed(4)),
        wasCapped: bzObj.wasCapped
      };
    });

    let craftCost = m.t12VendorCoins || 0;
    for (const [matTag, qty] of Object.entries(m.craftMaterials || {})) {
      craftCost += buyOrderPrice(matTag) * qty;
    }
    if (m.prefix === 'SNOW') craftCost = Math.max(craftCost, m.tier === 12 ? 3_500_000 : 1_100_000);
    if (m.prefix === 'FLOWER') craftCost = Math.max(craftCost, 45_000_000);
    if (craftCost < 50_000) {
      const fallback = coflCostByName.get(m.name.toLowerCase());
      craftCost = fallback || 500_000;
    }

    return {
      ...m,
      liveDrops,
      minionCraftCost: Math.round(craftCost)
    };
  });

  // Default server-side evaluation (E. Lava Bucket + Diamond Spreading + Berberis on Farming + Corrupt Soil on Mob, Best Sell)
  const evaluated = liveSpecs
    .map((spec) => {
      const res = evaluateMinion(spec, liveMarket, {
        fuel: 'lava',
        diamondSpreading: true,
        corruptSoil: spec.isMobMinion,
        berberis: spec.isFarmingMinion,
        flycatcher: false,
        mithrilInfusion: false,
        beaconV: false,
        sellMode: 'best',
        slots: 25
      });
      return { ...res, liveDrops: spec.liveDrops };
    })
    .sort((a, b) => b.coinsPerDay - a.coinsPerDay);

  return {
    evaluated,
    liveMarket,
    specs: liveSpecs,
    fuels: MINION_FUELS
  };
}
