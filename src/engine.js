import { SKYBLOCK_SOURCES } from './sources.js';
import {
  cleanName,
  formatCoins,
  wikiUrlForName,
  buildBazaarFlipPlaybook,
  buildReverseNpcPlaybook,
  buildNpcFlipPlaybook,
  buildCraftFlipPlaybook,
  buildForgeFlipPlaybook,
  buildKatFlipPlaybook,
  buildBitsPlaybook,
  buildFusionPlaybook,
  buildBookFlipPlaybook,
  buildCopperFlipPlaybook,
  buildTaskPlaybook,
  buildMinionPlaybook
} from './playbooks.js';
import { computeCompoundFlips } from './compound.js';
import { computeEwmaHistory, orderBookVwap, safeSmoothedSellPrice, buildTierPricingAudit } from './stats.js';
import { computeMinionsLive } from './minions.js';
import {
  MAGIC_FIND_CONFIG,
  loadDungeonBenchmarks,
  buildTaskEmpiricalEval,
  computeKuudraKeyCosts,
  computeLivePetSpreads,
  buildPetLevelingTasks,
  buildCuratedForagingTasks,
  classifyShardHuntingTask
} from './benchmarks.js';

const USER_AGENT = 'SkyBlockProfitTracker/2.0 (Live Multi-Source Statistical Aggregator)';

function ahBinTax(price) {
  if (!price || price <= 0) return 0;
  let listingRate = 0.01;
  if (price >= 100_000_000) listingRate = 0.025;
  else if (price >= 10_000_000) listingRate = 0.02;
  const claimRate = price >= 1_000_000 ? 0.01 : 0;
  return price * (listingRate + claimRate);
}

function formatDurationMinutes(minutes) {
  if (!minutes || minutes <= 0) return '<1m';
  const totalSec = Math.round(minutes * 60);
  const d = Math.floor(totalSec / 86400);
  const h = Math.floor((totalSec % 86400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  return `${Math.max(1, m)}m`;
}

function formatFillSeconds(sec) {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return 'Fast (<1m)';
  if (sec < 60) return `${Math.round(sec)}s`;
  if (sec < 3600) return `${Math.round(sec / 60)}m`;
  return `${(sec / 3600).toFixed(1)}h`;
}

function prettifyTag(tag) {
  if (!tag) return '';
  if (tag.startsWith('ENCHANTMENT_')) {
    const rest = tag.replace('ENCHANTMENT_', '');
    const parts = rest.split('_');
    const lvl = parts.pop();
    const roman = { '1': 'I', '2': 'II', '3': 'III', '4': 'IV', '5': 'V', '6': 'VI', '7': 'VII', '8': 'VIII', '9': 'IX', '10': 'X' }[lvl] || lvl;
    return `${parts.map((w) => w[0] + w.slice(1).toLowerCase()).join(' ')} ${roman}`;
  }
  return (
    tag
      .replace(/^SHARD_/, '')
      .split('_')
      .map((w) => (w ? w[0] + w.slice(1).toLowerCase() : ''))
      .join(' ') + (tag.startsWith('SHARD_') ? ' Shard' : '')
  );
}

export class SkyBlockEngine {
  constructor() {
    this.pollIntervalMs = 12_000; // Default 12s (strictly <=20s)
    this.tickCount = 0;
    this.lastFastTickAt = 0;
    this.nextFastTickAt = 0;
    this.fastTimer = null;
    this.medTimer = null;
    this.slowTimer = null;
    this.staticTimer = null;
    this.isFastPolling = false;

    this.raw = {
      bazaar: null,
      itemsById: new Map(),
      npcSellById: new Map(),
      election: null,
      firesales: [],
      auctionsEnded: null,
      coflBzSpread: [],
      coflBzSpreadMap: new Map(),
      coflBzBooks: [],
      coflFusion: [],
      coflNpc: [],
      coflCraft: [],
      coflForge: [],
      coflKat: [],
      coflCopper: [],
      coflTasks: [],
      coflMinions: null,
      coflPricesNeu: {},
      coflPricesChange: {},
      coflNextAhUpdate: null,
      skyHelperPrices: {},
      bitShopRecipes: [],
      skymartRecipes: {},
      fameRanks: []
    };

    this.prevBzPrices = new Map();
    this.bzDeltas = new Map();
    this.feedHealth = new Map();
    this.snapshot = null;
    this.clients = new Set();
    this.itemHistoryCache = new Map();
    this.dungeonBenchmarks = loadDungeonBenchmarks();
  }

  async fetchJson(feedId, url, timeoutMs = 8000) {
    const t0 = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: controller.signal
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const latencyMs = Date.now() - t0;
      this.feedHealth.set(feedId, {
        id: feedId,
        url,
        status: 'ok',
        latencyMs,
        lastFetchAt: Date.now(),
        error: null
      });
      return data;
    } catch (err) {
      const latencyMs = Date.now() - t0;
      const prev = this.feedHealth.get(feedId);
      this.feedHealth.set(feedId, {
        id: feedId,
        url,
        status: 'degraded',
        latencyMs,
        lastFetchAt: prev?.lastFetchAt || null,
        error: err.name === 'AbortError' ? 'Timeout' : err.message
      });
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async start() {
    this.dungeonBenchmarks = loadDungeonBenchmarks();
    await Promise.all([
      this.pollStatic(),
      this.pollSlow(),
      this.pollMedium(),
      this.pollFast(false)
    ]);
    this.recomputeAndBroadcast();

    this.scheduleFastLoop();
    this.medTimer = setInterval(() => this.pollMedium(), 45_000);
    this.slowTimer = setInterval(() => this.pollSlow(), 150_000);
    this.staticTimer = setInterval(() => this.pollStatic(), 1_800_000);
  }

  scheduleFastLoop() {
    if (this.fastTimer) clearInterval(this.fastTimer);
    this.nextFastTickAt = Date.now() + this.pollIntervalMs;
    this.fastTimer = setInterval(() => {
      this.pollFast(true);
    }, this.pollIntervalMs);
  }

  setPollInterval(seconds) {
    const clamped = Math.max(5, Math.min(20, Math.round(Number(seconds) || 12)));
    this.pollIntervalMs = clamped * 1000;
    this.scheduleFastLoop();
    this.recomputeAndBroadcast();
    return clamped;
  }

  async forceRefresh() {
    this.dungeonBenchmarks = loadDungeonBenchmarks();
    await this.pollFast(true);
    this.scheduleFastLoop();
    return this.snapshot;
  }

  async pollStatic() {
    const [items, neuPrices, shPrices, elizabeth, skymart, fame] = await Promise.all([
      this.fetchJson('hypixel-items', 'https://api.hypixel.net/v2/resources/skyblock/items', 12000),
      this.fetchJson('cofl-prices-neu', 'https://sky.coflnet.com/api/prices/neu', 10000),
      this.fetchJson('skyhelper-prices', 'https://raw.githubusercontent.com/SkyHelperBot/Prices/main/prices.json', 10000),
      this.fetchJson('neu-elizabeth', 'https://raw.githubusercontent.com/NotEnoughUpdates/NotEnoughUpdates-REPO/master/items/ELIZABETH_NPC.json', 10000),
      this.fetchJson('neu-skymart', 'https://raw.githubusercontent.com/NotEnoughUpdates/NotEnoughUpdates-REPO/master/constants/skymart.json', 10000),
      this.fetchJson('skyhanni-fame', 'https://raw.githubusercontent.com/hannibal002/SkyHanni-REPO/main/constants/FameRank.json', 10000)
    ]);

    if (items?.items) {
      const byId = new Map();
      const npcMap = new Map();
      for (const it of items.items) {
        byId.set(it.id, it);
        if (it.npc_sell_price && it.npc_sell_price > 0) npcMap.set(it.id, it.npc_sell_price);
      }
      this.raw.itemsById = byId;
      this.raw.npcSellById = npcMap;
    }
    if (neuPrices && typeof neuPrices === 'object') this.raw.coflPricesNeu = neuPrices;
    if (shPrices && typeof shPrices === 'object') this.raw.skyHelperPrices = shPrices;
    if (elizabeth?.recipes) this.raw.bitShopRecipes = elizabeth.recipes;
    if (skymart && typeof skymart === 'object') this.raw.skymartRecipes = skymart;
    if (fame?.fame_rank) {
      this.raw.fameRanks = Object.entries(fame.fame_rank)
        .map(([key, v]) => ({
          key,
          name: v.name,
          fameRequired: v.fame_required,
          multiplier: v.bits_multiplier
        }))
        .sort((a, b) => a.multiplier - b.multiplier);
    }
  }

  async pollSlow() {
    const [election, firesales, forge, kat, tasks, minions] = await Promise.all([
      this.fetchJson('hypixel-election', 'https://api.hypixel.net/v2/resources/skyblock/election', 9000),
      this.fetchJson('hypixel-firesales', 'https://api.hypixel.net/v2/skyblock/firesales', 9000),
      this.fetchJson('cofl-forge', 'https://sky.coflnet.com/api/flip/forge', 10000),
      this.fetchJson('cofl-kat', 'https://sky.coflnet.com/api/kat/profit', 10000),
      this.fetchJson('cofl-tasks', 'https://sky.coflnet.com/api/tasks', 12000),
      this.fetchJson('cofl-minions', 'https://sky.coflnet.com/api/minions/best', 10000)
    ]);

    if (election?.mayor) this.raw.election = election;
    if (firesales?.sales) this.raw.firesales = firesales.sales;
    if (Array.isArray(forge)) this.raw.coflForge = forge;
    if (Array.isArray(kat)) this.raw.coflKat = kat;
    if (Array.isArray(tasks)) this.raw.coflTasks = tasks;
    if (minions?.minions) this.raw.coflMinions = minions;
  }

  async pollMedium() {
    const [ended, craft, copper, priceChange, nextAh] = await Promise.all([
      this.fetchJson('hypixel-auctions-ended', 'https://api.hypixel.net/v2/skyblock/auctions_ended', 9000),
      this.fetchJson('cofl-craft', 'https://sky.coflnet.com/api/craft/profit', 10000),
      this.fetchJson('cofl-copper', 'https://sky.coflnet.com/api/flip/copper', 9000),
      this.fetchJson('cofl-price-change', 'https://sky.coflnet.com/api/prices/change', 10000),
      this.fetchJson('cofl-next-ah', 'https://sky.coflnet.com/api/flip/update/when', 7000)
    ]);

    if (ended?.auctions) this.raw.auctionsEnded = ended;
    if (Array.isArray(craft)) this.raw.coflCraft = craft;
    if (Array.isArray(copper)) this.raw.coflCopper = copper;
    if (priceChange && typeof priceChange === 'object') this.raw.coflPricesChange = priceChange;
    if (typeof nextAh === 'string') this.raw.coflNextAhUpdate = nextAh;
  }

  async pollFast(shouldBroadcast = true) {
    if (this.isFastPolling) return;
    this.isFastPolling = true;
    try {
      const [bz, spread, books, fusion, npc] = await Promise.all([
        this.fetchJson('hypixel-bazaar', 'https://api.hypixel.net/v2/skyblock/bazaar', 7000),
        this.fetchJson('cofl-bz-spread', 'https://sky.coflnet.com/api/flip/bazaar/spread', 7000),
        this.fetchJson('cofl-bz-books', 'https://sky.coflnet.com/api/flip/bazaar/books', 7000),
        this.fetchJson('cofl-fusion', 'https://sky.coflnet.com/api/flip/fusion', 7000),
        this.fetchJson('cofl-npc', 'https://sky.coflnet.com/api/flip/npc', 7000)
      ]);

      if (bz?.products) {
        const newDeltas = new Map();
        for (const [id, p] of Object.entries(bz.products)) {
          const curBuy = p.buy_summary?.[0]?.pricePerUnit ?? p.quick_status?.buyPrice ?? 0;
          const prevBuy = this.prevBzPrices.get(id);
          if (prevBuy && prevBuy > 0 && curBuy > 0) {
            const pct = ((curBuy - prevBuy) / prevBuy) * 100;
            if (Math.abs(pct) >= 0.01) newDeltas.set(id, pct);
          }
          if (curBuy > 0) this.prevBzPrices.set(id, curBuy);
        }
        this.bzDeltas = newDeltas;
        this.raw.bazaar = bz;
      }

      if (Array.isArray(spread)) {
        this.raw.coflBzSpread = spread;
        const m = new Map();
        for (const row of spread) {
          if (row?.flip?.itemTag) m.set(row.flip.itemTag, row);
        }
        this.raw.coflBzSpreadMap = m;
      }
      if (Array.isArray(books)) this.raw.coflBzBooks = books;
      if (Array.isArray(fusion)) this.raw.coflFusion = fusion;
      if (Array.isArray(npc)) this.raw.coflNpc = npc;

      this.tickCount += 1;
      this.lastFastTickAt = Date.now();
      this.nextFastTickAt = this.lastFastTickAt + this.pollIntervalMs;

      if (shouldBroadcast) this.recomputeAndBroadcast();
    } finally {
      this.isFastPolling = false;
    }
  }

  getItemName(tag) {
    if (tag && tag.startsWith('ENCHANTMENT_')) return prettifyTag(tag);
    const cofl = this.raw.coflBzSpreadMap.get(tag);
    if (cofl?.itemName) return cleanName(cofl.itemName);
    const meta = this.raw.itemsById.get(tag);
    if (meta?.name) return cleanName(meta.name);
    return prettifyTag(tag);
  }

  getLivePrice(tag, mode = 'sellOffer') {
    const bzProd = this.raw.bazaar?.products?.[tag];
    if (bzProd) {
      const topSellOffer = bzProd.buy_summary?.[0]?.pricePerUnit ?? bzProd.quick_status?.buyPrice ?? 0;
      const topBuyOrder = bzProd.sell_summary?.[0]?.pricePerUnit ?? bzProd.quick_status?.sellPrice ?? 0;
      if (mode === 'buyOrder') return topBuyOrder > 0 ? topBuyOrder + 0.1 : topSellOffer;
      if (mode === 'instaBuy') return topSellOffer;
      if (mode === 'instaSell') return topBuyOrder;
      return topSellOffer > 0 ? Math.max(0.1, topSellOffer - 0.1) : topBuyOrder;
    }
    if (tag.includes(';')) {
      const bzKey = `ENCHANTMENT_${tag.replace(';', '_')}`;
      const p2 = this.raw.bazaar?.products?.[bzKey];
      if (p2) {
        const topSellOffer = p2.buy_summary?.[0]?.pricePerUnit ?? p2.quick_status?.buyPrice ?? 0;
        const topBuyOrder = p2.sell_summary?.[0]?.pricePerUnit ?? p2.quick_status?.sellPrice ?? 0;
        return mode === 'buyOrder' ? topBuyOrder + 0.1 : topSellOffer;
      }
    }
    const neu = this.raw.coflPricesNeu?.[tag];
    if (neu && neu > 0) return neu;
    const sh = this.raw.skyHelperPrices?.[tag.toLowerCase()];
    if (sh && sh > 0) return sh;
    return 0;
  }

  /**
   * Computes statistically smoothed sell price for any item tag (BZ or AH).
   */
  getSmoothedSellStats(tag, rawSpot, fallbackMedian = 0, fallbackDailyVol = 0) {
    const bz = this.raw.bazaar?.products?.[tag];
    const ch = this.raw.coflPricesChange?.[tag];
    const cofl = this.raw.coflBzSpreadMap.get(tag);
    if (bz?.quick_status) {
      const qs = bz.quick_status;
      const spot = rawSpot > 0 ? rawSpot : (bz.buy_summary?.[0]?.pricePerUnit ?? qs.buyPrice ?? 0);
      const vwap = orderBookVwap(bz.buy_summary, 16) || spot;
      const dailyVol = Math.min(qs.buyMovingWeek || 0, qs.sellMovingWeek || 0) / 7;
      return safeSmoothedSellPrice({
        spotPrice: spot,
        vwapPrice: vwap,
        recentPrice: ch?.recent || 0,
        medianPrice: cofl?.flip?.medianBuyPrice || fallbackMedian,
        monthlyPrice: ch?.monthly || 0,
        dailyVolume: dailyVol || fallbackDailyVol,
        isBazaar: true
      });
    }
    return safeSmoothedSellPrice({
      spotPrice: rawSpot,
      vwapPrice: rawSpot,
      recentPrice: ch?.recent || 0,
      medianPrice: fallbackMedian,
      monthlyPrice: ch?.monthly || 0,
      dailyVolume: fallbackDailyVol || ch?.volume || 0,
      isBazaar: false
    });
  }

  getMayorContext() {
    const elec = this.raw.election;
    const mayor = elec?.mayor || null;
    const minister = mayor?.minister || null;
    const allPerks = [
      ...(mayor?.perks || []).map((p) => ({ name: p.name, description: cleanName(p.description), source: mayor.name })),
      ...(minister?.perk ? [{ name: minister.perk.name, description: cleanName(minister.perk.description), source: `${minister.name} (Minister)` }] : [])
    ];
    const perkNames = new Set(allPerks.map((p) => (p.name || '').toLowerCase()));
    const mayorName = (mayor?.name || '').toLowerCase();

    return {
      year: elec?.current?.year || null,
      mayorName: mayor?.name || 'Unknown',
      mayorKey: mayor?.key || '',
      ministerName: minister?.name || null,
      perks: allPerks,
      isDerpy: mayorName === 'derpy' || perkNames.has('quadruple taxes'),
      isDiaz: mayorName === 'diaz' || perkNames.has('shopping spree'),
      hasMoltenForge: perkNames.has('molten forge'),
      hasMiningFiesta: perkNames.has('mining fiesta'),
      hasFishingFestival: perkNames.has('fishing festival'),
      hasMythological: perkNames.has('mythological ritual'),
      hasEzPz: perkNames.has('ezpz') || perkNames.has('benediction'),
      economicImpacts: [
        perkNames.has('molten forge') ? 'Cole Molten Forge: Forge durations reduced by 25% (+33% forge coins/hr!)' : null,
        perkNames.has('mining fiesta') ? 'Mining Fiesta: 2x Mining Drops & Glossy Gemstone drops active during events' : null,
        mayorName === 'derpy' || perkNames.has('quadruple taxes') ? 'Derpy Active: Bazaar taxes doubled (2x) and Auction House CLOSED' : null,
        mayorName === 'diaz' || perkNames.has('shopping spree') ? 'Diaz Shopping Spree: NPC daily buy limits expanded 10x (6,400/day)' : null,
        perkNames.has('pathfinder') || perkNames.has('slayer xp buff') ? 'Aatrox Active: Slayer quests buffed — Slayer drops & carries elevated' : null,
        perkNames.has('mythological ritual') ? 'Diana Active: Griffin Burrow grinding & Chimera/Daedalus market active' : null
      ].filter(Boolean)
    };
  }

  recomputeAndBroadcast() {
    const now = Date.now();
    const mayor = this.getMayorContext();
    this.dungeonBenchmarks = loadDungeonBenchmarks(mayor);
    const baseBzTax = 0.0125 * (mayor.isDerpy ? 2 : 1);
    const bzProducts = this.raw.bazaar?.products || {};

    // =========================================================================
    // 0. RECURSIVE MULTI-STEP COMPOUND RECIPES (computed early so Craft/Forge can share buildRootForItem!)
    // =========================================================================
    const compoundResult = computeCompoundFlips({
      bzProducts,
      coflBzSpreadMap: this.raw.coflBzSpreadMap,
      coflCraftList: this.raw.coflCraft,
      coflForgeList: this.raw.coflForge,
      coflPricesNeu: this.raw.coflPricesNeu,
      coflPricesChange: this.raw.coflPricesChange,
      skyHelperPrices: this.raw.skyHelperPrices,
      itemsById: this.raw.itemsById,
      bzDeltas: this.bzDeltas,
      mayor,
      baseBzTax,
      getItemName: (tag) => this.getItemName(tag)
    });
    const compoundInstantFlips = compoundResult.instantCompounds;
    const compoundForgeFlips = compoundResult.forgeCompounds;

    let smoothedCappedCount = 0;

    // Tier-Monotonicity Audit (flags illogical flat/inverted enchant ladders like Kuudra T4->T5 Lv.IV vs Lv.V)
    const tierAudit = buildTierPricingAudit(bzProducts);

    // =========================================================================
    // 1. LIVE BAZAAR SPREAD FLIPS (VWAP + Empirical Bayes + Tier-Monotonicity)
    // =========================================================================
    const bazaarFlips = [];
    for (const [tag, prod] of Object.entries(bzProducts)) {
      const qs = prod.quick_status;
      if (!qs) continue;
      const topSellOffer = prod.buy_summary?.[0]?.pricePerUnit ?? qs.buyPrice ?? 0;
      const topBuyOrder = prod.sell_summary?.[0]?.pricePerUnit ?? qs.sellPrice ?? 0;
      if (topSellOffer <= 0 || topBuyOrder <= 0) continue;

      const buyHrVol = (qs.buyMovingWeek || 0) / 168;
      const sellHrVol = (qs.sellMovingWeek || 0) / 168;
      const hourlyVolume = Math.min(buyHrVol, sellHrVol);
      if (hourlyVolume < 5) continue;

      const cofl = this.raw.coflBzSpreadMap.get(tag);
      const coflFlip = cofl?.flip;
      const medianBuy = coflFlip?.medianBuyPrice || 0;
      const buyDepth = prod.sell_summary?.length || 0;
      const sellDepth = prod.buy_summary?.length || 0;

      // Apply Depth-Weighted VWAP + Multi-Day Empirical Bayes Smoothing to Sell Offer!
      const priceStats = this.getSmoothedSellStats(tag, topSellOffer, medianBuy, hourlyVolume * 24);
      const tierAnomaly = tierAudit.auditMap.get(tag) || null;
      if (tierAnomaly && priceStats.safeSellPrice > tierAnomaly.rationalCap) {
        priceStats.safeSellPrice = tierAnomaly.rationalCap;
        priceStats.wasCapped = true;
        priceStats.tierAnomaly = tierAnomaly;
      }
      if (priceStats.wasCapped) smoothedCappedCount += 1;

      const buyVwap = orderBookVwap(prod.sell_summary, 16) || topBuyOrder;
      const buyOrderPrice = Math.max(topBuyOrder, buyVwap) + 0.1;
      const sellOfferPrice = Math.max(0.1, priceStats.safeSellPrice - 0.1);
      const netSell = sellOfferPrice * (1 - baseBzTax);
      const profitPerUnit = netSell - buyOrderPrice;
      if (profitPerUnit <= 0) continue;

      const roiPct = (profitPerUnit / buyOrderPrice) * 100;

      const isManipulated = Boolean(
        cofl?.isManipulated ||
          priceStats.isOutlier ||
          Boolean(tierAnomaly && tierAnomaly.severity === 'INVERTED') ||
          (medianBuy > 0 && topSellOffer > medianBuy * 1.45) ||
          (roiPct > 90 && hourlyVolume < 300) ||
          buyDepth < 2 ||
          sellDepth < 2
      );

      const captureShare = 0.12;
      const directEstCph = profitPerUnit * hourlyVolume * captureShare;
      const coflCph = coflFlip?.profitPerHour || 0;
      const coinsPerHour = coflCph > 0 ? Math.min(directEstCph * 1.25, coflCph) : directEstCph;
      const suggestedQty = Math.max(1, Math.min(Math.round(hourlyVolume * 0.15), Math.floor(25_000_000 / Math.max(1, buyOrderPrice))));
      const capitalRequired = buyOrderPrice * Math.min(suggestedQty, Math.max(1, Math.round(hourlyVolume * 0.08)));

      const cphBreakdown = {
        formula: `+${formatCoins(profitPerUnit)}/u × ${Math.round(hourlyVolume).toLocaleString()}/hr × 12% order-book share = ${formatCoins(coinsPerHour)}/hr`,
        lines: [
          `Smoothed Safe Sell Offer: ${formatCoins(sellOfferPrice)} (Spot: ${formatCoins(topSellOffer)}, VWAP-16: ${formatCoins(priceStats.vwapPrice)}, Multi-Day Base: ${formatCoins(priceStats.baselinePrice)})`,
          ...(tierAnomaly ? [`Tier-Monotonicity Cap: ${tierAnomaly.reason}`] : []),
          `Net Unit Spread: ${formatCoins(sellOfferPrice)} × (1 − ${(baseBzTax * 100).toFixed(2)}% tax) − ${formatCoins(buyOrderPrice)} Buy Order = +${formatCoins(profitPerUnit)}/u (${roiPct.toFixed(1)}% ROI)`,
          `Order-Book Turnover: min(Buy ${Math.round(buyHrVol)}/hr, Sell ${Math.round(sellHrVol)}/hr) = ${Math.round(hourlyVolume).toLocaleString()} units/hr`,
          `Realistic Share Cap: 12% of hourly turnover = ${Math.round(hourlyVolume * captureShare).toLocaleString()} units/hr → ${formatCoins(coinsPerHour)}/hr (Fill est: Buy ${formatFillSeconds(coflFlip?.estimatedBuyFillSeconds)}, Sell ${formatFillSeconds(coflFlip?.estimatedSellFillSeconds)})`
        ]
      };

      const item = {
        itemTag: tag,
        itemName: this.getItemName(tag),
        buyOrderPrice,
        sellOfferPrice,
        spotSellPrice: topSellOffer,
        profitPerUnit,
        roiPct,
        hourlyVolume: Math.round(hourlyVolume),
        weeklyVolume: Math.min(qs.buyMovingWeek || 0, qs.sellMovingWeek || 0),
        buyOrders: qs.buyOrders || 0,
        sellOrders: qs.sellOrders || 0,
        coinsPerHour,
        cphBreakdown,
        priceStats,
        tierAnomaly,
        capitalRequired,
        medianBuyPrice: medianBuy,
        isManipulated,
        buyFillLabel: formatFillSeconds(coflFlip?.estimatedBuyFillSeconds),
        sellFillLabel: formatFillSeconds(coflFlip?.estimatedSellFillSeconds),
        deltaPct: this.bzDeltas.get(tag) || 0
      };
      item.playbook = buildBazaarFlipPlaybook(item, baseBzTax, mayor);
      bazaarFlips.push(item);
    }
    bazaarFlips.sort((a, b) => {
      if (a.isManipulated !== b.isManipulated) return a.isManipulated ? 1 : -1;
      return b.coinsPerHour - a.coinsPerHour;
    });

    // =========================================================================
    // 2. LIVE REVERSE NPC ARBITRAGE (Risk-Free, Hypixel Bazaar vs Items NPC)
    // =========================================================================
    const reverseNpcFlips = [];
    for (const [tag, npcPrice] of this.raw.npcSellById.entries()) {
      const prod = bzProducts[tag];
      if (!prod?.quick_status) continue;
      const qs = prod.quick_status;
      const instaBuyPrice = orderBookVwap(prod.buy_summary, 32) || prod.buy_summary?.[0]?.pricePerUnit || qs.buyPrice || 0;
      const topBuyOrder = prod.sell_summary?.[0]?.pricePerUnit ?? qs.sellPrice ?? 0;
      const buyOrderPrice = topBuyOrder > 0 ? topBuyOrder + 0.1 : 0;

      const instaProfit = instaBuyPrice > 0 ? npcPrice - instaBuyPrice : -1;
      const orderProfit = buyOrderPrice > 0 ? npcPrice - buyOrderPrice : -1;
      const bestProfit = Math.max(instaProfit, orderProfit);
      if (bestProfit <= 0.5) continue;

      const weeklySellVol = qs.sellMovingWeek || 0;
      if (weeklySellVol < 200 && instaProfit <= 0) continue;

      const maxUnitsByCap = Math.floor(200_000_000 / npcPrice);
      const realisticUnitsPerDay = Math.min(maxUnitsByCap, 12_000);
      const realisticUnitsPerHr = Math.min(maxUnitsByCap, 2_240);
      const mode = instaProfit > 0 ? 'INSTANT' : 'BUY_ORDER';
      const activeProfit = mode === 'INSTANT' ? instaProfit : orderProfit;
      if (activeProfit < 20) continue;

      const maxDailyProfit = realisticUnitsPerDay * activeProfit;
      const hourlySupply = weeklySellVol / 168;
      const effUnitsHr =
        mode === 'INSTANT'
          ? Math.min(realisticUnitsPerHr, Math.max(10, prod.quick_status.buyVolume || hourlySupply))
          : Math.min(realisticUnitsPerHr, hourlySupply * 0.25);
      const estCoinsPerHour = Math.min(maxDailyProfit, activeProfit * effUnitsHr);

      const entryCost = mode === 'INSTANT' ? instaBuyPrice : buyOrderPrice;
      const roiPct = (activeProfit / Math.max(1, entryCost)) * 100;

      const cphBreakdown = {
        formula: `(${formatCoins(npcPrice)} NPC − ${formatCoins(entryCost)} BZ) × ${Math.round(effUnitsHr).toLocaleString()} u/hr = ${formatCoins(estCoinsPerHour)}/hr`,
        lines: [
          `Hardcoded Hypixel NPC Sell Price: ${formatCoins(npcPrice)} (0% tax, zero market crash risk)`,
          `Bazaar Entry (${mode === 'INSTANT' ? 'VWAP-32 Insta-Buy' : 'Buy Order +0.1'}): ${formatCoins(entryCost)} → +${formatCoins(activeProfit)}/unit`,
          `Daily 200M NPC Cap: max ${maxUnitsByCap.toLocaleString()} units/day (capped at ${realisticUnitsPerDay.toLocaleString()} realistic clicks = ${formatCoins(maxDailyProfit)}/day)`,
          `Hourly Fill/Click Rate: ${Math.round(effUnitsHr).toLocaleString()} units/hr (from ${Math.round(hourlySupply).toLocaleString()}/hr supply) → ${formatCoins(estCoinsPerHour)}/hr`
        ]
      };

      const row = {
        itemTag: tag,
        itemName: this.getItemName(tag),
        mode,
        npcSellPrice: npcPrice,
        instaBuyPrice,
        buyOrderPrice,
        instaProfit,
        orderProfit,
        bestProfit: activeProfit,
        roiPct,
        weeklyVolume: weeklySellVol,
        maxUnitsPerDay: realisticUnitsPerDay,
        maxDailyProfit,
        coinsPerHour: estCoinsPerHour,
        cphBreakdown,
        capitalRequired: Math.min(entryCost * Math.min(realisticUnitsPerDay, 32), 25_000_000),
        deltaPct: this.bzDeltas.get(tag) || 0
      };
      row.playbook = buildReverseNpcPlaybook(row);
      reverseNpcFlips.push(row);
    }
    reverseNpcFlips.sort((a, b) => {
      if ((a.mode === 'INSTANT') !== (b.mode === 'INSTANT')) return a.mode === 'INSTANT' ? -1 : 1;
      return b.coinsPerHour - a.coinsPerHour;
    });

    // =========================================================================
    // 3. NPC SHOP -> BAZAAR / AH FLIPS (Statistically Smoothed Sell Price)
    // =========================================================================
    const npcFlips = [];
    for (const row of this.raw.coflNpc) {
      if (!row.itemId || !row.sellPrice || row.profit <= 0) continue;
      const liveBz = bzProducts[row.itemId];
      const spotSell = liveBz
        ? (liveBz.buy_summary?.[0]?.pricePerUnit ?? liveBz.quick_status?.buyPrice ?? row.sellPrice)
        : row.sellPrice;
      const priceStats = this.getSmoothedSellStats(row.itemId, spotSell, row.sellPrice, row.volume || 20);
      const safeGross = priceStats.safeSellPrice > 0 ? priceStats.safeSellPrice : spotSell;
      const liveSell = liveBz ? safeGross * (1 - baseBzTax) : safeGross - ahBinTax(safeGross);
      const netProfit = liveSell - (row.npcBuyPrice || 0);
      if (netProfit <= 0) continue;

      const dailyCap = mayor.isDiaz ? 6400 : 640;
      const cappedUnits = Math.min(dailyCap, Math.max(1, Math.round(row.volume || 64)));
      const estDaily = netProfit * cappedUnits;
      const cphBreakdown = {
        formula: `+${formatCoins(netProfit)}/u × ${cappedUnits.toLocaleString()} daily cap = ${formatCoins(estDaily)}/day (~2m run)`,
        lines: [
          `NPC Buy Cost: ${formatCoins(row.npcBuyPrice || 0)} at ${cleanName(row.npcName || 'Merchant')}`,
          `Smoothed Net Sell: ${formatCoins(liveSell)} (Spot: ${formatCoins(spotSell)}, after tax)`,
          `Daily Merchant Limit: ${dailyCap.toLocaleString()} items/day${mayor.isDiaz ? ' (Diaz 10x active!)' : ''}`,
          `Est. Daily Profit: ${cappedUnits.toLocaleString()} units × +${formatCoins(netProfit)} = ${formatCoins(estDaily)}/day`
        ]
      };
      const item = {
        itemId: row.itemId,
        itemName: cleanName(row.itemName || this.getItemName(row.itemId)),
        npcName: cleanName(row.npcName || 'Merchant'),
        npcBuyPrice: row.npcBuyPrice || 0,
        sellPrice: liveSell,
        profit: netProfit,
        roiPct: row.npcBuyPrice > 0 ? (netProfit / row.npcBuyPrice) * 100 : 0,
        volume: Math.round(row.volume || 0),
        costs: row.costs || [],
        estDailyProfit: estDaily,
        coinsPerHour: Math.min(estDaily, netProfit * Math.min(640, Math.max(1, row.volume || 10))),
        cphBreakdown,
        priceStats,
        capitalRequired: (row.npcBuyPrice || 0) * Math.min(640, Math.max(1, Math.round(row.volume || 1)))
      };
      item.playbook = buildNpcFlipPlaybook(item, mayor);
      npcFlips.push(item);
    }
    npcFlips.sort((a, b) => b.estDailyProfit - a.estDailyProfit);

    // =========================================================================
    // 4. CRAFT FLIPS (Smoothed Sell + Root-Ingredient Expansion + Coins/Hr Math)
    // =========================================================================
    const craftFlips = [];
    for (const c of this.raw.coflCraft) {
      if (!c.itemId || !c.sellPrice) continue;
      const isBzOut = Boolean(bzProducts[c.itemId]);
      if (mayor.isDerpy && !isBzOut) continue;

      const rawSpotOut = isBzOut
        ? (bzProducts[c.itemId].buy_summary?.[0]?.pricePerUnit ?? c.sellPrice)
        : c.sellPrice;
      const vol = c.volume || 0;
      if (vol < 2) continue;

      const priceStats = this.getSmoothedSellStats(c.itemId, rawSpotOut, c.median || 0, vol);
      if (priceStats.isOutlier && vol < 10) continue;
      if (priceStats.wasCapped) smoothedCappedCount += 1;

      const liveOutPrice = priceStats.safeSellPrice;

      let liveBuyOrderCost = 0;
      let liveInstaCost = 0;
      const ingredients = (c.ingredients || []).map((ing) => {
        const bzIng = bzProducts[ing.itemId];
        let unitBo = ing.buyOrderUnitPrice || ing.buyOrderCost / Math.max(1, ing.count);
        let unitInsta = ing.instaBuyUnitPrice || ing.cost / Math.max(1, ing.count);
        if (bzIng) {
          const bo = bzIng.sell_summary?.[0]?.pricePerUnit ?? bzIng.quick_status?.sellPrice;
          const ib = orderBookVwap(bzIng.buy_summary, 8) || bzIng.buy_summary?.[0]?.pricePerUnit || bzIng.quick_status?.buyPrice;
          if (bo > 0) unitBo = bo + 0.1;
          if (ib > 0) unitInsta = ib;
        }
        const costBo = Math.min(ing.craftCost || Infinity, unitBo * ing.count);
        const costIb = unitInsta * ing.count;
        liveBuyOrderCost += costBo;
        liveInstaCost += costIb;
        return {
          itemId: ing.itemId,
          itemName: this.getItemName(ing.itemId),
          count: ing.count,
          liveCost: costBo,
          instaCost: costIb
        };
      });

      const craftCost = liveBuyOrderCost > 0 ? liveBuyOrderCost : c.buyOrderCraftCost || c.craftCost || 0;
      const instaCost = liveInstaCost > 0 ? liveInstaCost : c.craftCost || craftCost;
      const estimatedTax = isBzOut ? liveOutPrice * baseBzTax : ahBinTax(liveOutPrice);
      const netProfit = liveOutPrice - estimatedTax - craftCost;
      if (netProfit <= 5000 || craftCost <= 0) continue;

      const roiPct = (netProfit / craftCost) * 100;
      if (roiPct > 300 && vol < 12) continue;

      const hrVol = vol / 24;
      const hourlyCrafts = Math.max(0.2, Math.min(hrVol * 0.45, isBzOut ? 20 : 6));
      const coinsPerHour = netProfit * hourlyCrafts;
      const rootTree = compoundResult.buildRootForItem(c.itemId);

      const cphBreakdown = {
        formula: `+${formatCoins(netProfit)}/craft × ${hourlyCrafts.toFixed(2)} crafts/hr = ${formatCoins(coinsPerHour)}/hr`,
        lines: [
          `Smoothed Safe Sell: ${formatCoins(liveOutPrice)} (Spot: ${formatCoins(rawSpotOut)}, Multi-Day Base: ${formatCoins(priceStats.baselinePrice)}, Reliability: ${priceStats.reliabilityScore}/100)`,
          `Net / Craft: ${formatCoins(liveOutPrice)} − ${formatCoins(estimatedTax)} tax − ${formatCoins(craftCost)} mats = +${formatCoins(netProfit)} (${roiPct.toFixed(1)}% ROI)`,
          `Daily Turnover Cap: ${Math.round(vol)}/day ÷ 24h = ${hrVol.toFixed(2)}/hr × 45% capture (max ${isBzOut ? 20 : 6}/hr) = ${hourlyCrafts.toFixed(2)} crafts/hr`,
          `Est. Coins/Hr: +${formatCoins(netProfit)} × ${hourlyCrafts.toFixed(2)} = ${formatCoins(coinsPerHour)}/hr`
        ]
      };

      const row = {
        itemId: c.itemId,
        itemName: cleanName(c.itemName || this.getItemName(c.itemId)),
        isBazaarOutput: isBzOut,
        sellPrice: liveOutPrice,
        spotSellPrice: rawSpotOut,
        median: c.median || liveOutPrice,
        priceStats,
        buyOrderCraftCost: craftCost,
        instaCraftCost: instaCost,
        estimatedTax,
        netProfit,
        roiPct,
        volume: Math.round(vol),
        coinsPerHour,
        cphBreakdown,
        capitalRequired: craftCost,
        reqCollection: c.reqCollection || null,
        ingredients,
        rootTree
      };
      row.playbook = buildCraftFlipPlaybook(row, mayor);
      craftFlips.push(row);
    }
    craftFlips.sort((a, b) => b.coinsPerHour - a.coinsPerHour);

    // =========================================================================
    // 5. DWARVEN MINES FORGE FLIPS (Smoothed Sell + Root Tree + Coins/Hr Math)
    // =========================================================================
    const forgeFlips = [];
    const moltenMult = mayor.hasMoltenForge ? 0.75 : 1.0;
    for (const f of this.raw.coflForge) {
      const cd = f.craftData;
      if (!cd?.itemId || !cd.sellPrice) continue;
      const isBzOut = Boolean(bzProducts[cd.itemId]);
      const rawSpotOut = isBzOut
        ? (bzProducts[cd.itemId].buy_summary?.[0]?.pricePerUnit ?? cd.sellPrice)
        : cd.sellPrice;
      const vol = cd.volume || 0;
      const priceStats = this.getSmoothedSellStats(cd.itemId, rawSpotOut, cd.median || 0, vol);
      if (priceStats.isOutlier && vol < 6) continue;
      if (priceStats.wasCapped) smoothedCappedCount += 1;

      const liveOutPrice = priceStats.safeSellPrice;

      let liveCost = 0;
      const ingredients = (cd.ingredients || []).map((ing) => {
        const bzIng = bzProducts[ing.itemId];
        let cost = ing.buyOrderCost || ing.cost || 0;
        if (bzIng) {
          const bo = bzIng.sell_summary?.[0]?.pricePerUnit ?? bzIng.quick_status?.sellPrice;
          if (bo > 0) cost = (bo + 0.1) * ing.count;
        }
        liveCost += cost;
        return { itemId: ing.itemId, itemName: this.getItemName(ing.itemId), count: ing.count, liveCost: cost };
      });
      const craftCost = liveCost > 0 ? liveCost : cd.buyOrderCraftCost || cd.craftCost || 0;
      const tax = isBzOut ? liveOutPrice * baseBzTax : ahBinTax(liveOutPrice);
      const netProfit = liveOutPrice - tax - craftCost;
      if (netProfit <= 0 || craftCost <= 0) continue;

      const baseMinutes = Math.max(0.5, f.duration || 30);
      const effMinutes = baseMinutes * moltenMult;
      const profitPerHour = netProfit / (effMinutes / 60);
      const rootTree = compoundResult.buildRootForItem(cd.itemId);

      const cphBreakdown = {
        formula: `+${formatCoins(netProfit)}/slot ÷ ${(effMinutes / 60).toFixed(2)}h × 5 slots = ${formatCoins(profitPerHour * 5)}/hr`,
        lines: [
          `Smoothed Safe Sell: ${formatCoins(liveOutPrice)} (Spot: ${formatCoins(rawSpotOut)}, Reliability: ${priceStats.reliabilityScore}/100)`,
          `Net / Slot: ${formatCoins(liveOutPrice)} − ${formatCoins(tax)} tax − ${formatCoins(craftCost)} mats = +${formatCoins(netProfit)}`,
          `Forge Cycle: ${formatDurationMinutes(baseMinutes)} base${mayor.hasMoltenForge ? ' × 0.75 (Cole Molten Forge)' : ''} = ${formatDurationMinutes(effMinutes)} (further cut up to −30% with Quick Forge Lv.20)`,
          `5-Slot Passive Rate: ${formatCoins(profitPerHour)}/hr/slot × 5 = ${formatCoins(profitPerHour * 5)}/hr`
        ]
      };

      const row = {
        itemId: cd.itemId,
        itemName: cleanName(cd.itemName || this.getItemName(cd.itemId)),
        isBazaarOutput: isBzOut,
        sellPrice: liveOutPrice,
        spotSellPrice: rawSpotOut,
        priceStats,
        craftCost,
        estimatedTax: tax,
        netProfit,
        roiPct: (netProfit / craftCost) * 100,
        baseDurationMinutes: baseMinutes,
        effectiveDurationMinutes: effMinutes,
        baseDurationLabel: formatDurationMinutes(baseMinutes),
        effectiveDurationLabel: formatDurationMinutes(effMinutes),
        profitPerHour,
        profitPerHour5Slots: profitPerHour * 5,
        cphBreakdown,
        requiredHotMLevel: f.requiredHotMLevel || 1,
        requirements: f.requirements || {},
        volume: Math.round(vol),
        capitalRequired: craftCost,
        ingredients,
        rootTree
      };
      row.playbook = buildForgeFlipPlaybook(row, 0, mayor);
      forgeFlips.push(row);
    }
    forgeFlips.sort((a, b) => b.profitPerHour - a.profitPerHour);

    // =========================================================================
    // 6. KAT PET UPGRADE FLIPS (Smoothed Median + Explicit Coins/Hr Math)
    // =========================================================================
    const katByKey = new Map();
    for (const k of this.raw.coflKat) {
      const core = k.coreData;
      if (!core?.name || !k.median || k.volume < 1) continue;
      let liveMatCost = 0;
      const mats = core.materials || {};
      for (const [mTag, qty] of Object.entries(mats)) {
        const p = this.getLivePrice(mTag, 'buyOrder');
        liveMatCost += p > 0 ? p * qty : 0;
      }
      const materialCost = liveMatCost > 0 ? liveMatCost : k.materialCost || 0;
      const totalCost = (k.purchaseCost || 0) + (k.upgradeCost || 0) + materialCost;

      const petTag = core.itemTag || `PET_${cleanName(core.name).toUpperCase().replace(/\s+/g, '_')}`;
      const priceStats = this.getSmoothedSellStats(petTag, k.median, k.median, k.volume);
      const safeSell = priceStats.safeSellPrice > 0 ? priceStats.safeSellPrice : k.median;
      const tax = ahBinTax(safeSell);
      const netProfit = safeSell - tax - totalCost;
      if (netProfit <= 50_000 || totalCost <= 0) continue;

      const petName = cleanName(core.name).replace(/_/g, ' ');
      const dedupeKey = `${petName}:${core.baseRarity}->${k.targetRarity}`;
      const existing = katByKey.get(dedupeKey);
      if (existing && existing.netProfit >= netProfit) continue;

      const hours = Math.max(0.01, core.hours || 1);
      const profitPerHour = netProfit / Math.max(0.25, hours);
      const cphBreakdown = {
        formula: `+${formatCoins(netProfit)} ÷ ${hours.toFixed(1)}h Kat timer = ${formatCoins(profitPerHour)}/hr`,
        lines: [
          `Total Cost: ${formatCoins(k.purchaseCost || 0)} base pet + ${formatCoins(k.upgradeCost || 0)} Kat fee + ${formatCoins(materialCost)} mats = ${formatCoins(totalCost)}`,
          `Smoothed Target Sell: ${formatCoins(safeSell)} − ${formatCoins(tax)} AH tax = +${formatCoins(netProfit)} net`,
          `Single-Slot Kat Timer: ${formatDurationMinutes(hours * 60)} → ${formatCoins(profitPerHour)}/hr passive`
        ]
      };
      const row = {
        petName,
        itemTag: petTag,
        baseRarity: core.baseRarity,
        targetRarity: k.targetRarity,
        purchaseCost: k.purchaseCost || 0,
        upgradeCost: k.upgradeCost || 0,
        materialCost,
        totalCost,
        median: safeSell,
        priceStats,
        estimatedTax: tax,
        netProfit,
        roiPct: (netProfit / totalCost) * 100,
        hours,
        hoursLabel: formatDurationMinutes(hours * 60),
        profitPerHour,
        cphBreakdown,
        volume: Number((k.volume || 0).toFixed(1)),
        materials: mats,
        capitalRequired: totalCost
      };
      row.playbook = buildKatFlipPlaybook(row, mayor);
      katByKey.set(dedupeKey, row);
    }
    const katFlips = Array.from(katByKey.values()).sort((a, b) => b.netProfit - a.netProfit);

    // =========================================================================
    // 7. BITS-TO-COINS & BOOSTER COOKIE ROI (Smoothed Sell Prices!)
    // =========================================================================
    const cookieProd = bzProducts.BOOSTER_COOKIE;
    const cookieInstaBuy = cookieProd?.buy_summary?.[0]?.pricePerUnit ?? cookieProd?.quick_status?.buyPrice ?? 13_800_000;
    const cookieBuyOrder = (cookieProd?.sell_summary?.[0]?.pricePerUnit ?? cookieProd?.quick_status?.sellPrice ?? 13_500_000) + 0.1;
    const defaultFame = this.raw.fameRanks.find((f) => f.key === 'PATRON') || { name: 'Patron', multiplier: 1.6 };
    const defaultCookieInfo = {
      instaBuyPrice: cookieInstaBuy,
      buyOrderPrice: cookieBuyOrder,
      fameRankName: defaultFame.name,
      multiplier: defaultFame.multiplier,
      bitsPerCookie: Math.round(4800 * defaultFame.multiplier)
    };

    const bitShopItems = [];
    for (const r of this.raw.bitShopRecipes) {
      const res = r.result;
      const bitCostEntry = (r.cost || []).find((c) => c.startsWith('SKYBLOCK_BIT:'));
      if (!res || !bitCostEntry) continue;
      const bitsCost = parseInt(bitCostEntry.split(':')[1], 10);
      if (!bitsCost || bitsCost <= 0) continue;

      const bzKey = res.includes(';') ? `ENCHANTMENT_${res.replace(';', '_')}` : res;
      const activeTag = bzProducts[bzKey] ? bzKey : res;
      const isBz = Boolean(bzProducts[res] || bzProducts[bzKey]);
      const rawPrice = this.getLivePrice(res, 'sellOffer') || this.getLivePrice(bzKey, 'sellOffer');
      if (!rawPrice || rawPrice <= 0) continue;

      const priceStats = this.getSmoothedSellStats(activeTag, rawPrice, 0, isBz ? 200 : 15);
      const safeSell = priceStats.safeSellPrice > 0 ? priceStats.safeSellPrice : rawPrice;
      const tax = isBz ? safeSell * baseBzTax : ahBinTax(safeSell);
      const netSell = safeSell - tax;
      const coinsPerBit = netSell / bitsCost;
      const cookieRevenue = coinsPerBit * defaultCookieInfo.bitsPerCookie;
      const cookieNetProfit = cookieRevenue - cookieBuyOrder;

      const item = {
        itemTag: activeTag,
        itemName: this.getItemName(activeTag),
        bitsCost,
        market: isBz ? 'Bazaar' : 'Auction House',
        sellPrice: safeSell,
        spotSellPrice: rawPrice,
        priceStats,
        netSellPrice: netSell,
        coinsPerBit,
        cookieRevenue,
        cookieNetProfit
      };
      item.playbook = buildBitsPlaybook(item, defaultCookieInfo);
      bitShopItems.push(item);
    }
    bitShopItems.sort((a, b) => b.coinsPerBit - a.coinsPerBit);

    // =========================================================================
    // 8. ATTRIBUTE SHARD FUSIONS (Smoothed Sell + Coins/Hr Breakdown)
    // =========================================================================
    const fusionFlips = [];
    for (const f of this.raw.coflFusion) {
      if (!f.output) continue;
      const inputs = f.inputs || {};
      let liveInCost = 0;
      const inputList = Object.entries(inputs).map(([tag, count]) => {
        const unit = this.getLivePrice(tag, 'buyOrder');
        const c = unit > 0 ? unit * count : 0;
        liveInCost += c;
        return { tag, name: this.getItemName(tag), count, unitPrice: unit, totalCost: c };
      });
      const inputCost = liveInCost > 0 ? liveInCost : f.inputCost || 0;
      const spotOutUnit = this.getLivePrice(f.output, 'sellOffer');
      const priceStats = this.getSmoothedSellStats(f.output, spotOutUnit, 0, (f.volume || 0) / 7);
      const safeOutUnit = priceStats.safeSellPrice > 0 ? priceStats.safeSellPrice : spotOutUnit;
      const grossOut = safeOutUnit > 0 ? safeOutUnit * (f.outputCount || 1) : f.outputValue || 0;
      const netOut = grossOut * (1 - baseBzTax);
      const profit = netOut - inputCost;
      if (profit <= 0 || inputCost <= 0) continue;

      const roiPct = (profit / inputCost) * 100;
      const hrVol = Math.min(f.volume || 0, f.inputVolume || f.volume || 0) / 168;
      const fusionsHr = Math.min(50, Math.max(4, hrVol * 0.25));
      const coinsPerHour = profit * fusionsHr;
      const cphBreakdown = {
        formula: `+${formatCoins(profit)}/fusion × ${fusionsHr.toFixed(1)} fusions/hr = ${formatCoins(coinsPerHour)}/hr`,
        lines: [
          `Inputs Buy-Order Cost: ${formatCoins(inputCost)} (${inputList.map((i) => `${i.count}× ${i.name}`).join(' + ')})`,
          `Smoothed Output Value: ${f.outputCount || 1}× ${formatCoins(safeOutUnit)} × (1 − ${(baseBzTax * 100).toFixed(2)}% tax) = ${formatCoins(netOut)}`,
          `Throughput Cap: 25% of ${hrVol.toFixed(1)}/hr shard turnover (max 50/hr) = ${fusionsHr.toFixed(1)}/hr → ${formatCoins(coinsPerHour)}/hr`
        ]
      };
      const row = {
        output: f.output,
        outputName: this.getItemName(f.output),
        outputCount: f.outputCount || 1,
        inputList,
        inputCost,
        outputValue: netOut,
        priceStats,
        profit,
        roiPct,
        volume: Math.round(f.volume || 0),
        coinsPerHour,
        cphBreakdown,
        capitalRequired: inputCost * 5
      };
      row.playbook = buildFusionPlaybook(row);
      fusionFlips.push(row);
    }
    fusionFlips.sort((a, b) => b.coinsPerHour - a.coinsPerHour);

    // =========================================================================
    // 9. ENCHANTED BOOK COMBINE FLIPS (Smoothed Sell + Tier-Monotonicity Guard)
    // =========================================================================
    const bookFlips = [];
    for (const b of this.raw.coflBzBooks) {
      if (!b.startTag || !b.endTag || b.profitPerHour <= 0) continue;
      const startPrice = this.getLivePrice(b.startTag, 'buyOrder');
      const spotEnd = this.getLivePrice(b.endTag, 'sellOffer');
      const priceStats = this.getSmoothedSellStats(b.endTag, spotEnd, 0, (b.hourlyVolume || 1) * 24);
      let endPrice = priceStats.safeSellPrice > 0 ? priceStats.safeSellPrice : spotEnd;

      // Guard against illogical/flat/inverted tier pricing (e.g. L4 priced ~= L5 from Kuudra T4->T5)
      const endTierAnomaly = tierAudit.auditMap.get(b.endTag) || null;
      const startTierAnomaly = tierAudit.auditMap.get(b.startTag) || null;
      if (endTierAnomaly && endPrice > endTierAnomaly.rationalCap) {
        endPrice = endTierAnomaly.rationalCap;
        priceStats.safeSellPrice = endPrice;
        priceStats.wasCapped = true;
        priceStats.tierAnomaly = endTierAnomaly;
      }

      // Compute exact combine multiplier (usually 2^(endLvl - startLvl), fallback 2)
      const mStart = b.startTag.match(/_(\d+)$/);
      const mEnd = b.endTag.match(/_(\d+)$/);
      const lvlDiff = mStart && mEnd ? Math.max(1, Number(mEnd[1]) - Number(mStart[1])) : 1;
      const booksNeeded = Math.pow(2, lvlDiff);
      const combineCost = startPrice * booksNeeded;
      const netUnitProfit = endPrice * (1 - baseBzTax) - combineCost;
      const hrVol = b.hourlyVolume || 0;
      const liveCph = netUnitProfit > 0 && hrVol > 0 ? netUnitProfit * Math.min(hrVol * 0.5, 40) : 0;
      if (liveCph <= 0) continue;
      const cphBreakdown = {
        formula: `+${formatCoins(netUnitProfit)}/book × ${Math.min(hrVol * 0.5, 40).toFixed(1)} combines/hr = ${formatCoins(liveCph)}/hr`,
        lines: [
          `Combine Cost: ${booksNeeded}× ${formatCoins(startPrice)} = ${formatCoins(combineCost)}`,
          `Smoothed Sell: ${formatCoins(endPrice)} × (1 − ${(baseBzTax * 100).toFixed(2)}%) = +${formatCoins(netUnitProfit)}/combine`,
          ...(endTierAnomaly ? [`Tier-Monotonicity Cap: ${endTierAnomaly.reason}`] : []),
          `Volume Capture: 50% of ${hrVol}/hr output volume (capped at 40/hr) → ${formatCoins(liveCph)}/hr`
        ]
      };
      const row = {
        startTag: b.startTag,
        endTag: b.endTag,
        startName: this.getItemName(b.startTag),
        endName: this.getItemName(b.endTag),
        booksNeeded,
        combineCost,
        sellPrice: endPrice,
        priceStats,
        tierAnomaly: endTierAnomaly || startTierAnomaly,
        unitProfit: netUnitProfit,
        hourlyVolume: hrVol,
        profitPerHour: liveCph,
        cphBreakdown,
        capitalRequired: combineCost * Math.max(1, Math.min(4, hrVol || 1))
      };
      row.playbook = buildBookFlipPlaybook(row);
      bookFlips.push(row);
    }
    bookFlips.sort((a, b) => b.profitPerHour - a.profitPerHour);

    // =========================================================================
    // 10. GARDEN SKYMART COPPER VALUE & COPPER FLIPS
    // =========================================================================
    const skymartItems = [];
    for (const [tag, data] of Object.entries(this.raw.skymartRecipes || {})) {
      if (data.currency !== 'copper' || !data.price || data.price <= 0) continue;
      const bzKey = tag.includes(';') ? `ENCHANTMENT_${tag.replace(';', '_')}` : tag;
      const spotP = this.getLivePrice(tag, 'sellOffer') || this.getLivePrice(bzKey, 'sellOffer');
      if (!spotP || spotP <= 0) continue;
      const st = this.getSmoothedSellStats(bzProducts[bzKey] ? bzKey : tag, spotP, 0, 20);
      const sellPrice = st.safeSellPrice > 0 ? st.safeSellPrice : spotP;
      const net = sellPrice * (1 - 0.02);
      skymartItems.push({
        tag,
        name: cleanName(data.display || this.getItemName(tag)),
        copperCost: data.price,
        sellPrice,
        coinsPerCopper: net / data.price
      });
    }
    skymartItems.sort((a, b) => b.coinsPerCopper - a.coinsPerCopper);
    const bestSkymart = skymartItems[0] || null;

    const copperFlips = [];
    for (const c of this.raw.coflCopper) {
      if (!c.itemTag || !c.copperYield) continue;
      const liveBuy = this.getLivePrice(c.itemTag, 'buyOrder') || c.buyPrice || 0;
      const totalCost = liveBuy + (c.analyzeCost || 0);
      const coinsPerCopper = totalCost / c.copperYield;
      const copperValue = bestSkymart ? c.copperYield * bestSkymart.coinsPerCopper : 0;
      const estNet = copperValue - totalCost;
      const row = {
        itemTag: c.itemTag,
        itemName: this.getItemName(c.itemTag),
        buyPrice: liveBuy,
        analyzeCost: c.analyzeCost || 0,
        totalCost,
        copperYield: c.copperYield,
        coinsPerCopper,
        estimatedNetProfit: estNet,
        volume: c.volume || 0
      };
      row.playbook = buildCopperFlipPlaybook(row, bestSkymart);
      copperFlips.push(row);
    }
    copperFlips.sort((a, b) => a.coinsPerCopper - b.coinsPerCopper);

    // =========================================================================
    // 11. ACTIVE GAMEPLAY TASKS (Kuudra Keys, Dungeon Shards, RNG Meter, Kismet,
    //     Learning Curves, Sven T5, Foraging 2026, Shard Hunting PBH, Pet Leveling!)
    // =========================================================================
    const priceResolver = (tag, mode = 'sellOffer') => {
      if (!tag) return 0;
      if (mode === 'buyOrder' || mode === 'instaBuy') {
        return this.getLivePrice(tag, mode);
      }
      const bz = bzProducts[tag];
      if (bz?.quick_status) {
        const spot = bz.sell_summary?.[0]?.pricePerUnit ?? bz.quick_status.sellPrice ?? 0;
        const st = this.getSmoothedSellStats(tag, spot, 0, 200);
        let safeP = st.safeSellPrice > 0 ? st.safeSellPrice : spot;
        const ta = tierAudit.auditMap.get(tag);
        if (ta && safeP > ta.rationalCap) safeP = ta.rationalCap;
        return safeP;
      }
      return this.getLivePrice(tag, 'sellOffer');
    };

    const kuudraKeys = computeKuudraKeyCosts(priceResolver);
    const petMarket = computeLivePetSpreads(this.raw.skyHelperPrices, {
      coflPricesNeu: this.raw.coflPricesNeu,
      priceResolver
    });
    const kismetPrice = this.getLivePrice('KISMET_FEATHER', 'instaBuy') || 1_500_000;

    const activeTasks = [];
    for (const t of this.raw.coflTasks) {
      if (!t.slug || !t.coinsPerHour || t.coinsPerHour <= 0) continue;
      let liveCph = t.coinsPerHour;
      const tierAdjustments = [];

      const drops = (t.drops || []).slice(0, 10).map((d) => {
        const bzProd = bzProducts[d.itemTag];
        let liveUnit = d.priceEach || 0;
        let tierAnomaly = null;
        if (bzProd) {
          const spot = bzProd.sell_summary?.[0]?.pricePerUnit ?? bzProd.quick_status?.sellPrice ?? 0;
          const st = this.getSmoothedSellStats(d.itemTag, spot, d.priceEach || 0, 500);
          let safeP = st.safeSellPrice > 0 ? st.safeSellPrice : spot;

          // Apply Tier-Monotonicity Cap on illogical lower-tier loot drops (e.g. Kuudra T4 Strong Mana IV!)
          const ta = tierAudit.auditMap.get(d.itemTag);
          if (ta && safeP > ta.rationalCap) {
            const oldP = safeP;
            safeP = ta.rationalCap;
            tierAnomaly = ta;
            tierAdjustments.push(
              `${this.getItemName(d.itemTag)} capped ${formatCoins(oldP)} → ${formatCoins(safeP)} (${ta.ratioToHigherPct}% of Lv.${ta.higherLevel} @ ${formatCoins(ta.higherPrice)} despite 2× combine ratio)`
            );
          } else if (ta && (d.priceEach || 0) > ta.rationalCap) {
            tierAnomaly = ta;
            tierAdjustments.push(
              `${this.getItemName(d.itemTag)} valued at ${formatCoins(safeP)} vs inflated Cofl spot ${formatCoins(d.priceEach)} (Lv.${ta.higherLevel} @ ${formatCoins(ta.higherPrice)})`
            );
          }

          if (safeP > 0) {
            const delta = (safeP - (d.priceEach || safeP)) * (d.ratePerHour || 0);
            liveCph += delta;
            liveUnit = safeP;
          }
        }
        return {
          itemTag: d.itemTag,
          itemName: cleanName(d.itemName || this.getItemName(d.itemTag)),
          ratePerHour: d.ratePerHour || 0,
          priceEach: liveUnit,
          contributionPerHour: (d.ratePerHour || 0) * liveUnit,
          tierAnomaly
        };
      });

      // Normalize categories cleanly:
      // Separate Dungeons, Kuudra, Slayers, Mining, Farming (incl. Garden), Foraging, Fishing, Shard Hunting, Pet Leveling
      let cleanCategory = t.category || 'Gameplay';
      if (cleanCategory === 'Garden') cleanCategory = 'Farming';
      if (cleanCategory === 'Hunting') cleanCategory = 'Shard Hunting';

      const baseTask = {
        slug: t.slug,
        name: cleanName(t.name),
        category: cleanCategory,
        rawCategory: t.category || 'Gameplay',
        description: cleanName(t.description || ''),
        coinsPerHour: Math.max(0, liveCph),
        baselineCoinsPerHour: t.coinsPerHour,
        communityTrackedHours: t.communityTrackedHours || 0,
        contributors: t.contributors || 0,
        island: t.island || '',
        where: t.where || '',
        warp: t.warp || '',
        wikiUrl: t.wikiUrl || wikiUrlForName(t.name),
        whereWikiUrl: t.whereWikiUrl || null,
        available: t.available !== false,
        availabilityNote: t.availabilityNote || null,
        requirements: (t.requirements || []).map((r) => r.label).filter(Boolean),
        steps: t.steps || [],
        drops
      };

      // Re-classify shard-specific mob farming tasks (Shellwise, Bambuleaf, Matcho, X/Y/Z) into Shard Hunting
      if (baseTask.category === 'Mob Farming' && classifyShardHuntingTask(baseTask)) {
        baseTask.category = 'Shard Hunting';
      }

      const empirical = buildTaskEmpiricalEval(baseTask, this.dungeonBenchmarks, {
        priceResolver,
        kuudraKeys,
        petMarket,
        mayor,
        kismetPrice,
        tierAdjustments
      });

      if (empirical.displayNameOverride) {
        baseTask.name = empirical.displayNameOverride;
      }

      // Append Catacombs Attribute Shard drops to the task's drop list so users see them transparently!
      if (empirical.shardItems?.length) {
        const pfRate = empirical.paces?.pf?.ratePerHour || 6;
        for (const sh of empirical.shardItems) {
          baseTask.drops.push({
            itemTag: sh.tag,
            itemName: `${sh.name} (${sh.source})`,
            ratePerHour: Number((sh.ratePerRun * pfRate).toFixed(2)),
            priceEach: sh.unitPrice,
            contributionPerHour: sh.evPerRun * pfRate,
            isShardBonus: true
          });
        }
      }

      baseTask.empirical = empirical;
      baseTask.cphBreakdown = empirical.cphBreakdown;
      baseTask.communityCoinsPerHour = empirical.paces.pf.coinsPerHour;
      baseTask.realisticCoinsPerHour =
        empirical.wikiMath?.comparison?.hybridPfCph != null
          ? empirical.wikiMath.comparison.hybridPfCph
          : empirical.paces.pf.coinsPerHour;
      baseTask.coinsPerHour = baseTask.realisticCoinsPerHour;
      baseTask.playbook = buildTaskPlaybook(baseTask);
      activeTasks.push(baseTask);
    }

    // Add curated live-priced 2026 Foraging (Agatha/Miria Contests) & Live Pet Leveling methods!
    const curatedTasks = [
      ...buildCuratedForagingTasks(priceResolver, petMarket),
      ...buildPetLevelingTasks(petMarket, mayor)
    ];
    for (const ct of curatedTasks) {
      if (ct.empirical && !ct.empirical.magicFind) {
        ct.empirical.magicFind = {
          affected: false,
          isSlayer: false,
          communityBaselineMf: MAGIC_FIND_CONFIG.communityBaselineMf,
          note: `${ct.category} scales with Sweep / Fortune / Pet Growth (0.28 Pet Luck revamp) rather than Magic Find.`
        };
      }
      ct.communityCoinsPerHour = ct.coinsPerHour;
      ct.playbook = buildTaskPlaybook(ct);
      activeTasks.push(ct);
    }

    activeTasks.sort((a, b) => b.coinsPerHour - a.coinsPerHour);

    // =========================================================================
    // 12. UPDATED PASSIVE MINIONS (54 Minions · Post-2025 Corrupt Soil Nerf · Transparent Formula)
    // =========================================================================
    const minionBundle = computeMinionsLive({
      bzProducts,
      npcSellById: this.raw.npcSellById,
      coflBzSpreadMap: this.raw.coflBzSpreadMap,
      coflPricesChange: this.raw.coflPricesChange,
      coflPricesNeu: this.raw.coflPricesNeu,
      coflMinions: this.raw.coflMinions,
      baseBzTax
    });

    const minions = minionBundle.evaluated.map((m) => {
      const item = {
        ...m,
        cphBreakdown: {
          formula: `${formatCoins(m.coinsPerDay)}/day × 25 slots ÷ 24h = ${formatCoins(m.coinsPerHour * 25)}/hr`,
          lines: m.formulaLines
        }
      };
      item.playbook = buildMinionPlaybook(item, 25);
      return item;
    });

    // =========================================================================
    // 13. LIVE MARKET MOVERS & ENDED AUCTIONS TAPE
    // =========================================================================
    const movers = [];
    for (const [tag, ch] of Object.entries(this.raw.coflPricesChange || {})) {
      if (!ch || typeof ch.now !== 'number' || typeof ch.recent !== 'number' || ch.recent <= 0) continue;
      if ((ch.volume || 0) < 3 || ch.now < 50_000) continue;
      const diff = ch.now - ch.recent;
      const pct = (diff / ch.recent) * 100;
      if (Math.abs(pct) < 4 || Math.abs(pct) > 400) continue;
      const monthPct = ch.monthly && ch.monthly > 0 ? ((ch.now - ch.monthly) / ch.monthly) * 100 : null;
      movers.push({
        itemTag: tag,
        itemName: this.getItemName(tag),
        currentPrice: ch.now,
        recentPrice: ch.recent,
        change24h: diff,
        pct24h: pct,
        monthPct,
        volume: Number((ch.volume || 0).toFixed(1)),
        isBazaar: Boolean(bzProducts[tag])
      });
    }
    movers.sort((a, b) => Math.abs(b.pct24h) - Math.abs(a.pct24h));

    const recentSales = (this.raw.auctionsEnded?.auctions || [])
      .slice()
      .sort((a, b) => (b.price || 0) - (a.price || 0))
      .slice(0, 35)
      .map((a) => ({
        auctionId: a.auction_id,
        price: a.price,
        bin: Boolean(a.bin),
        timestamp: a.timestamp
      }));

    // =========================================================================
    // 14. UNIFIED "BEST PROFITABLE ACTIONS RIGHT NOW" LEADERBOARD
    // =========================================================================
    const unified = [];

    for (const t of activeTasks.slice(0, 45)) {
      unified.push({
        id: `task:${t.slug}`,
        actionType: 'Gameplay',
        subType: t.category,
        title: t.name,
        subtitle: `${t.where || t.island} · ${t.empirical?.paces?.pf?.cycleLabel || 'Realistic pace'}`,
        coinsPerHour: t.coinsPerHour,
        profitPerAction: t.empirical?.evPerUnit || t.coinsPerHour,
        actionUnit: t.empirical?.unitLabel === 'runs/hr' ? '/run' : t.empirical?.unitLabel === 'bosses/hr' ? '/boss' : '/hr',
        capitalRequired: 0,
        roiPct: null,
        volumeLabel: `${t.contributors}p · ${t.communityTrackedHours.toFixed(0)}h`,
        effortType: 'Active Gameplay',
        riskLevel: t.available ? 'Empirical' : 'Event-Gated',
        isManipulated: false,
        reliabilityScore: t.contributors >= 50 ? 92 : t.contributors >= 15 ? 78 : 60,
        wasCapped: false,
        itemTag: t.drops[0]?.itemTag || null,
        deltaPct: t.drops[0]?.itemTag ? this.bzDeltas.get(t.drops[0].itemTag) || 0 : 0,
        playbook: t.playbook,
        extra: {
          drops: t.drops,
          requirements: t.requirements,
          warp: t.warp,
          cphBreakdown: t.cphBreakdown,
          empirical: t.empirical
        }
      });
    }

    for (const f of bazaarFlips.filter((x) => !x.isManipulated).slice(0, 35)) {
      unified.push({
        id: `bz:${f.itemTag}`,
        actionType: 'Bazaar Flip',
        subType: 'Order-Book Spread',
        title: f.itemName,
        subtitle: `Buy ${Math.round(f.buyOrderPrice).toLocaleString()} → Safe Sell ${Math.round(f.sellOfferPrice).toLocaleString()}`,
        coinsPerHour: f.coinsPerHour,
        profitPerAction: f.profitPerUnit,
        actionUnit: '/unit',
        capitalRequired: f.capitalRequired,
        roiPct: f.roiPct,
        volumeLabel: `${f.hourlyVolume.toLocaleString()}/hr`,
        effortType: 'Active Trading',
        riskLevel: f.hourlyVolume >= 500 ? 'Low Risk' : 'Moderate',
        isManipulated: f.isManipulated,
        reliabilityScore: f.priceStats?.reliabilityScore || 80,
        wasCapped: Boolean(f.priceStats?.wasCapped),
        itemTag: f.itemTag,
        deltaPct: f.deltaPct,
        playbook: f.playbook,
        extra: {
          buyOrderPrice: f.buyOrderPrice,
          sellOfferPrice: f.sellOfferPrice,
          priceStats: f.priceStats,
          cphBreakdown: f.cphBreakdown
        }
      });
    }

    for (const r of reverseNpcFlips.slice(0, 15)) {
      unified.push({
        id: `revnpc:${r.itemTag}`,
        actionType: 'Reverse NPC',
        subType: r.mode === 'INSTANT' ? 'Instant Risk-Free' : 'Order Risk-Free',
        title: r.itemName,
        subtitle: `BZ → NPC (${r.mode === 'INSTANT' ? 'Insta-Buy' : 'Buy Order'}) · Max ${(r.maxDailyProfit / 1e6).toFixed(1)}M/day`,
        coinsPerHour: r.coinsPerHour,
        profitPerAction: r.bestProfit,
        actionUnit: '/unit',
        capitalRequired: r.capitalRequired,
        roiPct: r.roiPct,
        volumeLabel: `${Math.round(r.weeklyVolume / 168).toLocaleString()}/hr`,
        effortType: 'Zero-Risk Arbitrage',
        riskLevel: 'Zero Risk',
        isManipulated: false,
        reliabilityScore: 99,
        wasCapped: false,
        itemTag: r.itemTag,
        deltaPct: r.deltaPct,
        playbook: r.playbook,
        extra: { cphBreakdown: r.cphBreakdown }
      });
    }

    for (const c of craftFlips.slice(0, 25)) {
      unified.push({
        id: `craft:${c.itemId}`,
        actionType: 'Craft Flip',
        subType: c.isBazaarOutput ? 'Bazaar Output' : 'AH BIN Output',
        title: c.itemName,
        subtitle: `Craft ${c.ingredients.length} mats → Smoothed ${c.isBazaarOutput ? 'BZ' : 'AH'}`,
        coinsPerHour: c.coinsPerHour,
        profitPerAction: c.netProfit,
        actionUnit: '/craft',
        capitalRequired: c.capitalRequired,
        roiPct: c.roiPct,
        volumeLabel: `${c.volume}/day`,
        effortType: 'Active Trading',
        riskLevel: c.volume >= 20 ? 'Low Risk' : 'Moderate',
        isManipulated: false,
        reliabilityScore: c.priceStats?.reliabilityScore || 75,
        wasCapped: Boolean(c.priceStats?.wasCapped),
        itemTag: c.itemId,
        deltaPct: this.bzDeltas.get(c.itemId) || 0,
        playbook: c.playbook,
        extra: {
          ingredients: c.ingredients,
          rootTree: c.rootTree,
          priceStats: c.priceStats,
          cphBreakdown: c.cphBreakdown
        }
      });
    }

    for (const fg of forgeFlips.slice(0, 15)) {
      unified.push({
        id: `forge:${fg.itemId}`,
        actionType: 'Forge Flip',
        subType: `HotM ${fg.requiredHotMLevel} · ${fg.effectiveDurationLabel}`,
        title: `${fg.itemName} (5 Slots)`,
        subtitle: `${fg.effectiveDurationLabel}/cycle · ${mayor.hasMoltenForge ? 'Cole -25% active' : 'Base speed'}`,
        coinsPerHour: fg.profitPerHour5Slots,
        profitPerAction: fg.netProfit,
        actionUnit: '/slot',
        capitalRequired: fg.capitalRequired * 5,
        roiPct: fg.roiPct,
        volumeLabel: `${fg.volume}/day`,
        effortType: 'Passive Time-Gated',
        riskLevel: 'Low Risk',
        isManipulated: false,
        reliabilityScore: fg.priceStats?.reliabilityScore || 80,
        wasCapped: Boolean(fg.priceStats?.wasCapped),
        itemTag: fg.itemId,
        deltaPct: this.bzDeltas.get(fg.itemId) || 0,
        playbook: fg.playbook,
        extra: {
          ingredients: fg.ingredients,
          rootTree: fg.rootTree,
          priceStats: fg.priceStats,
          cphBreakdown: fg.cphBreakdown
        }
      });
    }

    for (const k of katFlips.slice(0, 12)) {
      unified.push({
        id: `kat:${k.itemTag}:${k.baseRarity}:${k.targetRarity}`,
        actionType: 'Kat Pet Flip',
        subType: `${k.baseRarity} → ${k.targetRarity}`,
        title: `${k.petName} Pet (${k.baseRarity} → ${k.targetRarity})`,
        subtitle: `${k.hoursLabel} wait · +${Math.round(k.netProfit / 1e3).toLocaleString()}k profit`,
        coinsPerHour: k.profitPerHour,
        profitPerAction: k.netProfit,
        actionUnit: '/upgrade',
        capitalRequired: k.capitalRequired,
        roiPct: k.roiPct,
        volumeLabel: `${k.volume}/day`,
        effortType: 'Passive Time-Gated',
        riskLevel: 'Moderate',
        isManipulated: false,
        reliabilityScore: k.priceStats?.reliabilityScore || 70,
        wasCapped: Boolean(k.priceStats?.wasCapped),
        itemTag: k.itemTag,
        deltaPct: 0,
        playbook: k.playbook,
        extra: { priceStats: k.priceStats, cphBreakdown: k.cphBreakdown }
      });
    }

    for (const fs of fusionFlips.slice(0, 10)) {
      unified.push({
        id: `fusion:${fs.output}`,
        actionType: 'Shard Fusion',
        subType: 'Fusion Machine',
        title: `${fs.outputCount}× ${fs.outputName}`,
        subtitle: fs.inputList.map((i) => `${i.count}× ${i.name}`).join(' + '),
        coinsPerHour: fs.coinsPerHour,
        profitPerAction: fs.profit,
        actionUnit: '/fusion',
        capitalRequired: fs.capitalRequired,
        roiPct: fs.roiPct,
        volumeLabel: `${fs.volume.toLocaleString()}/wk`,
        effortType: 'Active Trading',
        riskLevel: 'Moderate',
        isManipulated: false,
        reliabilityScore: fs.priceStats?.reliabilityScore || 75,
        wasCapped: Boolean(fs.priceStats?.wasCapped),
        itemTag: fs.output,
        deltaPct: this.bzDeltas.get(fs.output) || 0,
        playbook: fs.playbook,
        extra: { priceStats: fs.priceStats, cphBreakdown: fs.cphBreakdown }
      });
    }

    for (const m of minions.slice(0, 8)) {
      unified.push({
        id: `minion:${m.id}`,
        actionType: 'Minions',
        subType: `25× Tier ${m.tier} Passive`,
        title: `${m.name} T${m.tier} (25 slots)`,
        subtitle: `${m.effCooldownSec}s eff · Payback ${m.paybackDays}d`,
        coinsPerHour: m.coinsPerHour * 25,
        profitPerAction: m.coinsPerDay * 25,
        actionUnit: '/day',
        capitalRequired: m.setupCost * 25,
        roiPct: m.paybackDays > 0 && m.paybackDays < 999 ? 100 / m.paybackDays : 0,
        volumeLabel: '24/7 Offline',
        effortType: 'Passive Offline',
        riskLevel: 'Low Risk',
        isManipulated: false,
        reliabilityScore: 95,
        wasCapped: false,
        itemTag: m.productTags[0] || null,
        deltaPct: 0,
        playbook: m.playbook,
        extra: { cphBreakdown: m.cphBreakdown, minionDetail: m }
      });
    }

    for (const cm of compoundInstantFlips.slice(0, 20)) {
      unified.push({
        id: `compound-craft:${cm.itemId}`,
        actionType: 'Compound Recipe',
        subType: `${cm.chainDepth}-Step ${cm.hasAnvil ? 'Anvil' : 'Craft'}`,
        title: `${cm.itemName} (${cm.chainDepth}-Step)`,
        subtitle: `Saves +${Math.round(cm.compoundSavings / 1e3).toLocaleString()}k vs 1-step · ${cm.shoppingList.length} base mats`,
        coinsPerHour: cm.coinsPerHour,
        profitPerAction: cm.netProfit,
        actionUnit: '/chain',
        capitalRequired: cm.capitalRequired,
        roiPct: cm.roiPct,
        volumeLabel: `${cm.dailyVolume}/day`,
        effortType: 'Active Trading',
        riskLevel: cm.compoundUnlocked ? 'Compound Alpha' : cm.dailyVolume >= 20 ? 'Low Risk' : 'Moderate',
        isManipulated: false,
        reliabilityScore: cm.priceStats?.reliabilityScore || 80,
        wasCapped: Boolean(cm.priceStats?.wasCapped),
        itemTag: cm.itemId,
        deltaPct: cm.deltaPct,
        playbook: cm.playbook,
        extra: {
          shoppingList: cm.shoppingList,
          stages: cm.stages,
          treeNodes: cm.treeNodes,
          rootTree: cm.rootTree,
          priceStats: cm.priceStats,
          cphBreakdown: cm.cphBreakdown,
          compoundMeta: {
            direct1StepCost: cm.direct1StepCost,
            compoundCost: cm.compoundCost,
            compoundSavings: cm.compoundSavings,
            compoundUnlocked: cm.compoundUnlocked,
            chainDepth: cm.chainDepth
          }
        }
      });
    }

    for (const cf of compoundForgeFlips.slice(0, 12)) {
      unified.push({
        id: `compound-forge:${cf.itemId}`,
        actionType: 'Compound Recipe',
        subType: `${cf.chainDepth}-Step Forge Chain`,
        title: `${cf.itemName} (${cf.chainDepth}-Step Forge)`,
        subtitle: `${cf.totalForgeLabel} · Saves +${Math.round(cf.compoundSavings / 1e3).toLocaleString()}k vs direct`,
        coinsPerHour: cf.coinsPerHour,
        profitPerAction: cf.netProfit,
        actionUnit: '/chain',
        capitalRequired: cf.capitalRequired,
        roiPct: cf.roiPct,
        volumeLabel: `${cf.dailyVolume}/day`,
        effortType: 'Passive Time-Gated',
        riskLevel: cf.compoundUnlocked ? 'Compound Alpha' : 'Low Risk',
        isManipulated: false,
        reliabilityScore: cf.priceStats?.reliabilityScore || 82,
        wasCapped: Boolean(cf.priceStats?.wasCapped),
        itemTag: cf.itemId,
        deltaPct: cf.deltaPct,
        playbook: cf.playbook,
        extra: {
          shoppingList: cf.shoppingList,
          stages: cf.stages,
          treeNodes: cf.treeNodes,
          rootTree: cf.rootTree,
          priceStats: cf.priceStats,
          cphBreakdown: cf.cphBreakdown,
          compoundMeta: {
            direct1StepCost: cf.direct1StepCost,
            compoundCost: cf.compoundCost,
            compoundSavings: cf.compoundSavings,
            compoundUnlocked: cf.compoundUnlocked,
            chainDepth: cf.chainDepth
          }
        }
      });
    }

    unified.sort((a, b) => b.coinsPerHour - a.coinsPerHour);

    const healthObj = Object.fromEntries(this.feedHealth.entries());
    const sourcesWithHealth = SKYBLOCK_SOURCES.map((s) => {
      let liveTelemetry = healthObj[s.id] || null;
      if (s.id === 'skycofl-api') liveTelemetry = healthObj['cofl-bz-spread'] || healthObj['cofl-tasks'] || null;
      if (s.id === 'neu-repo') liveTelemetry = healthObj['neu-elizabeth'] || null;
      if (s.id === 'skyhanni-repo') liveTelemetry = healthObj['skyhanni-fame'] || null;
      return { ...s, telemetry: liveTelemetry };
    });

    const bzLastUpdated = this.raw.bazaar?.lastUpdated || null;
    this.snapshot = {
      meta: {
        generatedAt: now,
        tickCount: this.tickCount,
        pollIntervalSec: Math.round(this.pollIntervalMs / 1000),
        nextFastTickAt: this.nextFastTickAt,
        bazaarLastUpdated: bzLastUpdated,
        bazaarUpstreamAgeSec: bzLastUpdated ? Math.max(0, Math.round((now - bzLastUpdated) / 1000)) : null,
        bazaarProductsCount: Object.keys(bzProducts).length,
        totalItemsCatalog: this.raw.itemsById.size,
        recipeGraphCount: compoundResult.recipeCount,
        smoothedCappedCount,
        tierAnomaliesCount: tierAudit.anomalies.length,
        nextAhUpdateIso: this.raw.coflNextAhUpdate,
        activeTasksCount: activeTasks.length,
        wikiModeledCount: activeTasks.filter((x) => x.empirical?.wikiMath?.hasWikiTable).length,
        minionsCount: minions.length,
        firesalesCount: this.raw.firesales.length
      },
      mayor,
      firesales: this.raw.firesales,
      cookieInfo: defaultCookieInfo,
      fameRanks: this.raw.fameRanks,
      bestSkymart,
      skymartItems: skymartItems.slice(0, 20),
      dungeonBenchmarks: this.dungeonBenchmarks,
      magicFindConfig: MAGIC_FIND_CONFIG,
      kuudraKeys,
      kismetPrice,
      petMarket: {
        pets: petMarket.pets.slice(0, 35),
        bestBySkill: petMarket.bestBySkill,
        secondBestBySkill: petMarket.secondBestBySkill,
        gdrag: petMarket.gdrag,
        jade: petMarket.jade,
        rose: petMarket.rose,
        boostItemPrices: petMarket.boostItemPrices,
        expShareItemPrice: petMarket.expShareItemPrice,
        expShareBreakEvenNormal: petMarket.expShareBreakEvenNormal,
        expShareBreakEvenDiana: petMarket.expShareBreakEvenDiana,
        combatEpicVsRareBreakEven: petMarket.combatEpicVsRareBreakEven,
        alchemySpeedVi: petMarket.alchemySpeedVi,
        petGrowthConfig: petMarket.petGrowthConfig
      },
      tierAnomalies: tierAudit.anomalies.slice(0, 35),
      minionMarket: minionBundle.liveMarket,
      minionFuels: minionBundle.fuels,
      minionSpecs: minionBundle.specs,
      summary: {
        topOverall: unified[0] || null,
        topBazaarFlip: bazaarFlips.find((x) => !x.isManipulated) || bazaarFlips[0] || null,
        topReverseNpc: reverseNpcFlips[0] || null,
        topCompound: compoundInstantFlips[0] || compoundForgeFlips[0] || null,
        topForge5Slot: forgeFlips[0] || null,
        topBitItem: bitShopItems[0] || null,
        topCraftFlip: craftFlips[0] || null,
        topKatFlip: katFlips[0] || null,
        topActiveTask: activeTasks[0] || null,
        topMinion: minions[0] || null
      },
      unified: unified.slice(0, 140),
      bazaarFlips: bazaarFlips.slice(0, 100),
      reverseNpcFlips: reverseNpcFlips.slice(0, 60),
      npcFlips: npcFlips.slice(0, 60),
      craftFlips: craftFlips.slice(0, 80),
      forgeFlips: forgeFlips.slice(0, 60),
      compoundInstantFlips: compoundInstantFlips.slice(0, 80),
      compoundForgeFlips: compoundForgeFlips.slice(0, 60),
      katFlips: katFlips.slice(0, 60),
      bitShopItems: bitShopItems.slice(0, 40),
      fusionFlips: fusionFlips.slice(0, 30),
      bookFlips: bookFlips.slice(0, 30),
      copperFlips: copperFlips.slice(0, 30),
      activeTasks,
      minions,
      movers: movers.slice(0, 30),
      recentSales,
      sources: sourcesWithHealth
    };

    this.broadcastSSE(this.snapshot);
  }

  addClient(res) {
    this.clients.add(res);
    if (this.snapshot) {
      res.write(`event: snapshot\ndata: ${JSON.stringify(this.snapshot)}\n\n`);
    }
  }

  removeClient(res) {
    this.clients.delete(res);
  }

  broadcastSSE(payload) {
    if (this.clients.size === 0) return;
    const msg = `event: snapshot\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of this.clients) {
      try {
        res.write(msg);
      } catch {
        this.clients.delete(res);
      }
    }
  }

  async getItemDetail(tag) {
    const cleanTag = String(tag || '').trim().toUpperCase();
    const cached = this.itemHistoryCache.get(cleanTag);
    if (cached && Date.now() - cached.fetchedAt < 15_000) {
      return cached.data;
    }

    const bzProd = this.raw.bazaar?.products?.[cleanTag] || null;
    const itemMeta = this.raw.itemsById.get(cleanTag) || null;
    const priceChange = this.raw.coflPricesChange?.[cleanTag] || null;

    let rawHour = [];
    let rawDay = [];
    let rawWeek = [];

    if (bzProd) {
      const [h1, d1, w1] = await Promise.all([
        this.fetchJson(`hist-h-${cleanTag}`, `https://sky.coflnet.com/api/bazaar/${encodeURIComponent(cleanTag)}/history/hour`, 6000),
        this.fetchJson(`hist-d-${cleanTag}`, `https://sky.coflnet.com/api/bazaar/${encodeURIComponent(cleanTag)}/history/day`, 6000),
        this.fetchJson(`hist-w-${cleanTag}`, `https://sky.coflnet.com/api/bazaar/${encodeURIComponent(cleanTag)}/history/week`, 6000)
      ]);
      if (Array.isArray(h1)) rawHour = h1.map((p) => ({ ts: p.timestamp, buy: p.buy, sell: p.sell })).reverse();
      if (Array.isArray(d1)) rawDay = d1.map((p) => ({ ts: p.timestamp, buy: p.buy, sell: p.sell })).reverse();
      if (Array.isArray(w1)) rawWeek = w1.map((p) => ({ ts: p.timestamp, buy: p.buy, sell: p.sell })).reverse();
    } else {
      const [d1, w1] = await Promise.all([
        this.fetchJson(`ah-hist-d-${cleanTag}`, `https://sky.coflnet.com/api/item/price/${encodeURIComponent(cleanTag)}/history/day`, 6000),
        this.fetchJson(`ah-hist-w-${cleanTag}`, `https://sky.coflnet.com/api/item/price/${encodeURIComponent(cleanTag)}/history/week`, 6000)
      ]);
      if (Array.isArray(d1)) rawDay = d1.map((p) => ({ ts: p.time, buy: p.avg, sell: p.min, volume: p.volume }));
      if (Array.isArray(w1)) rawWeek = w1.map((p) => ({ ts: p.time, buy: p.avg, sell: p.min, volume: p.volume }));
    }

    // Compute IQR/MAD outlier-winsorized EWMA over 1H, 24H, and 7D series!
    const ewmaHour = computeEwmaHistory(rawHour, 0.25);
    const ewmaDay = computeEwmaHistory(rawDay, 0.22);
    const ewmaWeek = computeEwmaHistory(rawWeek, 0.18);

    const spot = bzProd
      ? (bzProd.buy_summary?.[0]?.pricePerUnit ?? bzProd.quick_status?.buyPrice ?? 0)
      : (this.raw.coflPricesNeu?.[cleanTag] || this.raw.skyHelperPrices?.[cleanTag.toLowerCase()] || priceChange?.now || 0);
    const priceStats = this.getSmoothedSellStats(
      cleanTag,
      spot,
      ewmaWeek.statsBuy.median || ewmaDay.statsBuy.median || 0,
      priceChange?.volume || 0
    );

    const primaryStats = ewmaWeek.points.length >= 4 ? ewmaWeek : ewmaDay.points.length >= 4 ? ewmaDay : ewmaHour;

    const detail = {
      itemTag: cleanTag,
      itemName: this.getItemName(cleanTag),
      isBazaar: Boolean(bzProd),
      tier: itemMeta?.tier || null,
      category: itemMeta?.category || null,
      npcSellPrice: itemMeta?.npc_sell_price || null,
      quickStatus: bzProd?.quick_status || null,
      buySummary: (bzProd?.buy_summary || []).slice(0, 8),
      sellSummary: (bzProd?.sell_summary || []).slice(0, 8),
      lowestBin: this.raw.coflPricesNeu?.[cleanTag] || this.raw.skyHelperPrices?.[cleanTag.toLowerCase()] || null,
      priceChange,
      priceStats,
      ewmaSummary: {
        windowLabel: ewmaWeek.points.length >= 4 ? '7-Day Multi-Day' : ewmaDay.points.length >= 4 ? '24-Hour' : '1-Hour',
        latestEwma: primaryStats.latestEwmaBuy,
        median: primaryStats.statsBuy.median,
        trimmedMean: primaryStats.statsBuy.trimmedMean,
        q1: primaryStats.statsBuy.q1,
        q3: primaryStats.statsBuy.q3,
        iqrFenceLow: primaryStats.statsBuy.iqrFenceLow,
        iqrFenceHigh: primaryStats.statsBuy.iqrFenceHigh,
        mad: primaryStats.statsBuy.mad,
        cvPct: Number((primaryStats.statsBuy.cvPct || 0).toFixed(1)),
        rejectedOutliers: primaryStats.statsBuy.rejectedOutliers,
        sampleCount: primaryStats.statsBuy.count
      },
      historyHour: ewmaHour.points,
      historyDay: ewmaDay.points,
      historyWeek: ewmaWeek.points,
      wikiUrl: wikiUrlForName(this.getItemName(cleanTag)),
      coflUrl: `https://sky.coflnet.com/item/${encodeURIComponent(cleanTag)}`,
      financeUrl: bzProd ? `https://skyblock.finance/items/${encodeURIComponent(cleanTag)}` : null
    };

    this.itemHistoryCache.set(cleanTag, { fetchedAt: Date.now(), data: detail });
    return detail;
  }
}
