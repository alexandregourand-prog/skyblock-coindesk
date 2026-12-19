import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanName, formatCoins, wikiUrlForName } from './playbooks.js';
import { orderBookVwap, safeSmoothedSellPrice } from './stats.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RECIPES_PATH = path.resolve(__dirname, '../data/recipes.json');

let cachedRecipeDb = null;

export function loadRecipeDb() {
  if (cachedRecipeDb) return cachedRecipeDb;
  try {
    const raw = fs.readFileSync(RECIPES_PATH, 'utf-8');
    cachedRecipeDb = JSON.parse(raw);
  } catch (err) {
    console.warn('[CompoundEngine] Failed to load data/recipes.json:', err.message);
    cachedRecipeDb = { recipeCount: 0, recipes: [], names: {} };
  }
  return cachedRecipeDb;
}

function ahBinTax(price) {
  if (!price || price <= 0) return 0;
  let listingRate = 0.01;
  if (price >= 100_000_000) listingRate = 0.025;
  else if (price >= 10_000_000) listingRate = 0.02;
  const claimRate = price >= 1_000_000 ? 0.01 : 0;
  return price * (listingRate + claimRate);
}

function formatDurationSec(sec) {
  if (!sec || sec <= 0) return 'Instant';
  if (sec < 60) return `${Math.round(sec)}s`;
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  return `${Math.max(1, m)}m`;
}

/**
 * Identifies uncrafting / de-compacting recipes (e.g., 1 DIAMOND_BLOCK -> 9 DIAMOND)
 * so root-ingredient expansion always goes bottom-up from raw resources -> compacted -> final.
 */
function isUncraftingRecipe(r) {
  const entries = Object.entries(r.inputs || {});
  if (entries.length !== 1) return false;
  const [inId, inQty] = entries[0];
  const outCount = r.outCount || 1;
  if (inQty === 1 && outCount >= 4) return true;
  if (inId.endsWith('_BLOCK') && !r.out.endsWith('_BLOCK')) return true;
  if (inId.startsWith('ENCHANTED_') && !r.out.startsWith('ENCHANTED_')) return true;
  return false;
}

/**
 * Runs cycle-safe fixed-point Bellman-Ford optimization over the SkyBlock recipe hypergraph.
 * Finds globally cheapest multi-step (compound) acquisition paths for every craftable/forgeable item.
 */
function solveRecipeGraph({ recipes, allowedTypes, getDirectBuy, forgeSpeedMult }) {
  const best = new Map();
  const allIds = new Set();

  for (const r of recipes) {
    if (!allowedTypes.has(r.type)) continue;
    allIds.add(r.out);
    for (const k of Object.keys(r.inputs)) allIds.add(k);
  }

  for (const id of allIds) {
    const buy = getDirectBuy(id);
    if (buy && buy.buyOrder > 0) {
      best.set(id, {
        cost: buy.buyOrder,
        instaCost: buy.instaBuy > 0 ? buy.instaBuy : buy.buyOrder,
        directBuy: buy.buyOrder,
        directInsta: buy.instaBuy > 0 ? buy.instaBuy : buy.buyOrder,
        market: buy.market,
        depth: 0,
        recipe: null,
        ancestors: new Set([id]),
        forgeSec: 0,
        method: 'buy'
      });
    }
  }

  const activeRecipes = recipes.filter((r) => allowedTypes.has(r.type));

  for (let pass = 0; pass < 8; pass++) {
    let changed = false;
    for (const r of activeRecipes) {
      let totalCost = 0;
      let totalInsta = 0;
      let maxChildDepth = 0;
      let childForgeSec = 0;
      let valid = true;

      for (const [inId, qty] of Object.entries(r.inputs)) {
        const node = best.get(inId);
        if (!node || !Number.isFinite(node.cost) || node.cost <= 0) {
          valid = false;
          break;
        }
        if (node.ancestors.has(r.out)) {
          valid = false;
          break;
        }
        totalCost += node.cost * qty;
        totalInsta += node.instaCost * qty;
        if (node.depth > maxChildDepth) maxChildDepth = node.depth;
        if (node.forgeSec > 0) childForgeSec += node.forgeSec * qty;
      }

      if (!valid) continue;

      const outCount = Math.max(1, r.outCount || 1);
      const unitCost = totalCost / outCount;
      const unitInsta = totalInsta / outCount;
      const stepForge = r.type === 'forge' ? (r.durationSec || 0) * forgeSpeedMult : 0;
      const unitForgeSec = stepForge + childForgeSec / outCount;

      const cur = best.get(r.out);
      const curCost = cur ? cur.cost : Infinity;

      if (unitCost < curCost * 0.9985) {
        const mergedAncestors = new Set([r.out]);
        for (const inId of Object.keys(r.inputs)) {
          const node = best.get(inId);
          for (const a of node.ancestors) mergedAncestors.add(a);
        }
        best.set(r.out, {
          cost: unitCost,
          instaCost: unitInsta,
          directBuy: cur?.directBuy || 0,
          directInsta: cur?.directInsta || 0,
          market: cur?.market || null,
          depth: maxChildDepth + 1,
          recipe: r,
          ancestors: mergedAncestors,
          forgeSec: unitForgeSec,
          method: r.type
        });
        changed = true;
      }
    }
    if (!changed) break;
  }

  return best;
}

/**
 * Unfolds the optimal compound path for target `rootId` into a flattened leaf shopping list,
 * ordered bottom-up stages, and a visual tree.
 */
function buildCompoundTree(rootId, rootRecipe, bestMap, getName, getDirectBuy, forgeSpeedMult) {
  const leafTotals = new Map();
  const stageMap = new Map();
  const treeNodes = [];

  function walk(id, qtyNeeded, forcedRecipe, level, visited) {
    if (visited.has(id) || level > 10) return 0;
    const node = bestMap.get(id);
    const rec = forcedRecipe || (node && node.recipe ? node.recipe : null);

    if (!rec) {
      const buy = getDirectBuy(id);
      const unit = buy?.buyOrder || node?.directBuy || node?.cost || 0;
      const insta = buy?.instaBuy || node?.directInsta || unit;
      const existing = leafTotals.get(id);
      if (existing) {
        existing.count += qtyNeeded;
      } else {
        leafTotals.set(id, {
          itemId: id,
          itemName: getName(id),
          count: qtyNeeded,
          unitPrice: unit,
          instaUnit: insta,
          market: buy?.market || 'Bazaar'
        });
      }
      treeNodes.push({
        indent: level,
        action: 'BUY',
        itemId: id,
        itemName: getName(id),
        qty: qtyNeeded,
        cost: unit * qtyNeeded,
        market: buy?.market || 'Bazaar'
      });
      return 0;
    }

    const outCount = Math.max(1, rec.outCount || 1);
    const craftsNeeded = qtyNeeded / outCount;
    const actionLabel = rec.type === 'forge' ? 'FORGE' : rec.type === 'anvil' ? 'ANVIL' : 'CRAFT';
    const stepForgeSec = rec.type === 'forge' ? (rec.durationSec || 0) * forgeSpeedMult : 0;

    let subCost = 0;
    const childInputs = [];
    for (const [inId, inQty] of Object.entries(rec.inputs)) {
      const reqQty = inQty * craftsNeeded;
      const cNode = bestMap.get(inId);
      subCost += (cNode?.cost || 0) * reqQty;
      childInputs.push({
        id: inId,
        name: getName(inId),
        qty: Math.round(reqQty * 100) / 100,
        method: cNode?.recipe ? (cNode.recipe.type === 'forge' ? 'Forge' : cNode.recipe.type === 'anvil' ? 'Anvil' : 'Craft') : 'Buy'
      });
    }

    const directAlt = (getDirectBuy(id)?.buyOrder || 0) * qtyNeeded;
    treeNodes.push({
      indent: level,
      action: actionLabel,
      itemId: id,
      itemName: getName(id),
      qty: Math.round(qtyNeeded * 100) / 100,
      cost: subCost,
      directAlt,
      durationSec: stepForgeSec,
      req: rec.req || null
    });

    const nextVisited = new Set(visited);
    nextVisited.add(id);

    let maxChildStageDepth = 0;
    for (const [inId, inQty] of Object.entries(rec.inputs)) {
      const reqQty = inQty * craftsNeeded;
      const cDepth = walk(inId, reqQty, null, level + 1, nextVisited);
      if (cDepth > maxChildStageDepth) maxChildStageDepth = cDepth;
    }

    const myStageDepth = maxChildStageDepth + 1;
    const sKey = `${myStageDepth}|${rec.type}|${id}`;
    const prev = stageMap.get(sKey);
    if (prev) {
      prev.outputQty += qtyNeeded;
      prev.stageCost += subCost;
      prev.directAlt += directAlt;
      for (const ci of childInputs) {
        const ex = prev.inputs.find((x) => x.id === ci.id);
        if (ex) ex.qty += ci.qty;
        else prev.inputs.push({ ...ci });
      }
    } else {
      stageMap.set(sKey, {
        stageDepth: myStageDepth,
        type: rec.type,
        action: actionLabel,
        outputId: id,
        outputName: getName(id),
        outputQty: Math.round(qtyNeeded * 100) / 100,
        inputs: childInputs,
        durationSec: stepForgeSec,
        req: rec.req || null,
        stageCost: subCost,
        directAlt
      });
    }
    return myStageDepth;
  }

  const totalDepth = walk(rootId, 1, rootRecipe, 0, new Set());

  const shoppingList = Array.from(leafTotals.values())
    .map((x) => ({
      ...x,
      count: Math.ceil(x.count),
      totalCost: x.unitPrice * x.count,
      instaTotalCost: x.instaUnit * x.count
    }))
    .sort((a, b) => b.totalCost - a.totalCost);

  const stages = Array.from(stageMap.values()).sort((a, b) => a.stageDepth - b.stageDepth);

  return {
    chainDepth: totalDepth || 1,
    shoppingList,
    stages,
    treeNodes
  };
}

/**
 * Unfolds the FULL process all the way down to true ROOT/RAW ingredients
 * (ignoring intermediate market shortcuts) so players can inspect every raw
 * material and every bottom-up crafting/forging stage from scratch.
 */
function buildRootProcessTree(rootId, rootRecipe, canonicalRecipeByOut, getName, getDirectBuy, forgeSpeedMult) {
  const rootLeafTotals = new Map();
  const rootStageMap = new Map();
  const rootNodes = [];
  let maxDepth = 0;

  function walkRoot(id, qtyNeeded, forcedRecipe, level, visited) {
    if (visited.has(id) || level > 8) {
      const buy = getDirectBuy(id);
      const unit = buy?.buyOrder || 0;
      const ex = rootLeafTotals.get(id);
      if (ex) ex.count += qtyNeeded;
      else {
        rootLeafTotals.set(id, {
          itemId: id,
          itemName: getName(id),
          count: qtyNeeded,
          unitPrice: unit,
          instaUnit: buy?.instaBuy || unit,
          market: buy?.market || 'Raw / Farmed'
        });
      }
      rootNodes.push({
        indent: level,
        action: 'ROOT',
        itemId: id,
        itemName: getName(id),
        qty: Math.round(qtyNeeded * 100) / 100,
        cost: unit * qtyNeeded,
        market: buy?.market || 'Raw / Farmed'
      });
      return { depth: 0, cost: unit * qtyNeeded };
    }

    const rec = forcedRecipe || canonicalRecipeByOut.get(id) || null;
    if (!rec) {
      const buy = getDirectBuy(id);
      const unit = buy?.buyOrder || 0;
      const ex = rootLeafTotals.get(id);
      if (ex) ex.count += qtyNeeded;
      else {
        rootLeafTotals.set(id, {
          itemId: id,
          itemName: getName(id),
          count: qtyNeeded,
          unitPrice: unit,
          instaUnit: buy?.instaBuy || unit,
          market: buy?.market || 'Raw / Farmed'
        });
      }
      rootNodes.push({
        indent: level,
        action: 'ROOT',
        itemId: id,
        itemName: getName(id),
        qty: Math.round(qtyNeeded * 100) / 100,
        cost: unit * qtyNeeded,
        market: buy?.market || 'Raw / Farmed'
      });
      return { depth: 0, cost: unit * qtyNeeded };
    }

    const outCount = Math.max(1, rec.outCount || 1);
    const craftsNeeded = qtyNeeded / outCount;
    const actionLabel = rec.type === 'forge' ? 'FORGE' : rec.type === 'anvil' ? 'ANVIL' : 'CRAFT';
    const stepForgeSec = rec.type === 'forge' ? (rec.durationSec || 0) * forgeSpeedMult : 0;

    // Reserve node slot so parent prints above children
    const nodeIdx = rootNodes.length;
    rootNodes.push({
      indent: level,
      action: actionLabel,
      itemId: id,
      itemName: getName(id),
      qty: Math.round(qtyNeeded * 100) / 100,
      cost: 0,
      durationSec: stepForgeSec,
      req: rec.req || null
    });

    const nextVisited = new Set(visited);
    nextVisited.add(id);

    let subCost = 0;
    let maxChildDepth = 0;
    const childInputs = [];

    for (const [inId, inQty] of Object.entries(rec.inputs)) {
      const reqQty = inQty * craftsNeeded;
      const res = walkRoot(inId, reqQty, null, level + 1, nextVisited);
      subCost += res.cost;
      if (res.depth > maxChildDepth) maxChildDepth = res.depth;
      childInputs.push({
        id: inId,
        name: getName(inId),
        qty: Math.round(reqQty * 100) / 100
      });
    }

    rootNodes[nodeIdx].cost = subCost;
    const myDepth = maxChildDepth + 1;
    if (myDepth > maxDepth) maxDepth = myDepth;

    const sKey = `${myDepth}|${rec.type}|${id}`;
    const prev = rootStageMap.get(sKey);
    if (prev) {
      prev.outputQty += qtyNeeded;
      prev.stageCost += subCost;
      for (const ci of childInputs) {
        const ex = prev.inputs.find((x) => x.id === ci.id);
        if (ex) ex.qty += ci.qty;
        else prev.inputs.push({ ...ci });
      }
    } else {
      rootStageMap.set(sKey, {
        stageDepth: myDepth,
        type: rec.type,
        action: actionLabel,
        outputId: id,
        outputName: getName(id),
        outputQty: Math.round(qtyNeeded * 100) / 100,
        inputs: childInputs,
        durationSec: stepForgeSec,
        req: rec.req || null,
        stageCost: subCost
      });
    }

    return { depth: myDepth, cost: subCost };
  }

  const res = walkRoot(rootId, 1, rootRecipe, 0, new Set());
  const rootMaterials = Array.from(rootLeafTotals.values())
    .map((x) => ({
      ...x,
      count: Math.ceil(x.count),
      totalCost: x.unitPrice * x.count,
      instaTotalCost: x.instaUnit * x.count
    }))
    .sort((a, b) => b.totalCost - a.totalCost);

  const rootStages = Array.from(rootStageMap.values()).sort((a, b) => a.stageDepth - b.stageDepth);

  return {
    depth: maxDepth || 1,
    totalRootCost: res.cost,
    rootMaterials,
    rootStages,
    rootNodes: rootNodes.slice(0, 65)
  };
}

function buildCompoundPlaybook(item, mayor) {
  const name = cleanName(item.itemName);
  const steps = [];
  const commands = [];

  const topLeaves = item.shoppingList
    .slice(0, 5)
    .map((l) => `${l.count.toLocaleString()}× ${l.itemName} (${formatCoins(l.totalCost)})`)
    .join(', ');
  steps.push(
    `Buy optimal base materials via ${item.shoppingList[0]?.market === 'AH BIN' ? 'AH Lowest BIN' : 'Bazaar Buy Orders'} (${item.shoppingList.length} items, total ${formatCoins(item.compoundCost)} vs ${formatCoins(item.direct1StepCost)} if buying intermediates — saves +${formatCoins(item.compoundSavings)}!): ${topLeaves}${item.shoppingList.length > 5 ? ', …' : ''}.`
  );

  for (const l of item.shoppingList.slice(0, 2)) {
    commands.push(l.market === 'AH BIN' ? `/ah ${l.itemName}` : `/bz ${l.itemName}`);
  }

  let needsCraft = false;
  let needsForge = false;
  let needsAnvil = false;

  for (let i = 0; i < item.stages.length; i++) {
    const st = item.stages[i];
    const inStr = st.inputs.map((x) => `${Math.ceil(x.qty).toLocaleString()}× ${x.name}`).join(' + ');
    if (st.type === 'forge') {
      needsForge = true;
      steps.push(
        `[Stage ${i + 1} · Forge · ${formatDurationSec(st.durationSec)}] At The Forge (/warp forge), forge ${Math.ceil(st.outputQty)}× ${st.outputName} from ${inStr}.${st.req ? ` (${st.req})` : ''}`
      );
    } else if (st.type === 'anvil') {
      needsAnvil = true;
      steps.push(
        `[Stage ${i + 1} · Anvil] Combine ${inStr} at an Anvil (/av) to produce ${Math.ceil(st.outputQty)}× ${st.outputName}.`
      );
    } else {
      needsCraft = true;
      steps.push(
        `[Stage ${i + 1} · Craft] Craft ${Math.ceil(st.outputQty)}× ${st.outputName} via /craft (or Supercraft) using ${inStr}.${st.req ? ` (${st.req})` : ''}`
      );
    }
  }

  if (needsCraft) commands.push('/craft');
  if (needsForge) commands.push('/warp forge');
  if (needsAnvil) commands.push('/av');
  commands.push(item.market === 'Bazaar' ? `/bz ${name}` : `/ah ${name}`);

  const smoothTag = item.priceStats?.wasCapped
    ? ` (statistically smoothed down from ${formatCoins(item.priceStats.spotPrice)} spot spike via multi-day Empirical Bayes cap!)`
    : '';
  steps.push(
    `List ${name} on ${item.market === 'Bazaar' ? 'Bazaar as a Sell Offer' : 'Auction House as a BIN listing'} at smoothed fair value ≈ ${formatCoins(item.sellPrice)} coins${smoothTag} → net profit +${formatCoins(item.netProfit)} after ${formatCoins(item.estimatedTax)} tax (${item.roiPct.toFixed(1)}% ROI).`
  );

  const risks = [];
  if (item.compoundUnlocked) {
    risks.push(
      `COMPOUND ALPHA: Buying the direct 1-step ingredients would lose money (${formatCoins(item.direct1StepProfit)}), whereas compound-crafting the sub-ingredients turns this into +${formatCoins(item.netProfit)} net profit!`
    );
  }
  if (item.priceStats?.wasCapped) {
    risks.push(
      `ANTI-OUTLIER SMOOTHING APPLIED: Live spot (${formatCoins(item.priceStats.spotPrice)}) is ${item.priceStats.spikePct > 0 ? '+' : ''}${item.priceStats.spikePct}% vs multi-day baseline (${formatCoins(item.priceStats.baselinePrice)}). Profit uses conservative smoothed sell ${formatCoins(item.sellPrice)}.`
    );
  }
  if (item.hasForge) {
    risks.push(
      `Time-gated Forge chain: Cumulative forge duration across stages is ${item.totalForgeLabel}${mayor?.hasMoltenForge ? ' (includes Cole Molten Forge -25% bonus!)' : ''}. Run sub-ingredients across multiple Forge slots in parallel to cut wall-clock wait time.`
    );
  }
  if (item.market === 'AH BIN') {
    risks.push(
      `Auction House volume is ${item.dailyVolume}/day — verify active Lowest BIN on /ah before buying bulk ingredients.`
    );
  } else {
    risks.push(
      `Verify Bazaar order-book depth for both base inputs and ${name}; use Buy Orders and Sell Offers to lock in the full compound margin.`
    );
  }
  if (item.req) {
    risks.push(`Recipe Unlock: ${item.req}`);
  }

  return {
    methodTitle: `${item.chainDepth}-Step Compound ${item.hasForge ? 'Craft + Forge' : item.hasAnvil ? 'Anvil Book' : 'Crafting'} Chain`,
    difficulty: item.hasForge ? 'Multi-Stage Passive + Active' : `${item.chainDepth}-Step Multi-Craft`,
    location: item.hasForge ? 'Bazaar → /craft → /warp forge → Market' : item.hasAnvil ? 'Bazaar → /av → Bazaar' : 'Bazaar → /craft (Supercraft) → Market',
    commands: Array.from(new Set(commands)),
    steps,
    risks,
    links: [
      { label: `${name} Wiki`, url: wikiUrlForName(name) },
      { label: 'SkyCofl History', url: `https://sky.coflnet.com/item/${encodeURIComponent(item.itemId)}` },
      ...(item.market === 'Bazaar'
        ? [{ label: 'Skyblock Finance', url: `https://skyblock.finance/items/${encodeURIComponent(item.itemId)}` }]
        : [])
    ]
  };
}

/**
 * Computes ALL live profitable Compound Recipes (both Instant Compound Crafts/Books
 * and Multi-Stage Compound Forge Chains) directly from NEU's 3,195-recipe graph
 * with full Statistical Anti-Outlier Smoothing and Root-Ingredient Process Expansion.
 */
export function computeCompoundFlips({
  bzProducts,
  coflBzSpreadMap,
  coflCraftList,
  coflForgeList,
  coflPricesNeu,
  coflPricesChange,
  skyHelperPrices,
  itemsById,
  bzDeltas,
  mayor,
  baseBzTax,
  getItemName
}) {
  const db = loadRecipeDb();
  if (!db.recipes.length) {
    return { instantCompounds: [], forgeCompounds: [], recipeCount: 0, buildRootForItem: () => null };
  }

  const coflVolumeMap = new Map();
  const coflSellMap = new Map();
  const coflMedianMap = new Map();
  for (const c of coflCraftList || []) {
    if (!c?.itemId) continue;
    coflVolumeMap.set(c.itemId, c.volume || 0);
    if (c.sellPrice > 0) coflSellMap.set(c.itemId, c.sellPrice);
    if (c.median > 0) coflMedianMap.set(c.itemId, c.median);
  }
  for (const f of coflForgeList || []) {
    const cd = f?.craftData;
    if (!cd?.itemId) continue;
    if (!coflVolumeMap.has(cd.itemId)) coflVolumeMap.set(cd.itemId, cd.volume || 0);
    if (cd.sellPrice > 0 && !coflSellMap.has(cd.itemId)) coflSellMap.set(cd.itemId, cd.sellPrice);
    if (cd.median > 0 && !coflMedianMap.has(cd.itemId)) coflMedianMap.set(cd.itemId, cd.median);
  }

  const getName = (id) => {
    if (id.startsWith('ENCHANTMENT_')) return getItemName(id);
    if (db.names?.[id]) return cleanName(db.names[id]);
    return getItemName(id);
  };

  const NON_BZ_VANILLA_BLOCKS = new Set([
    'COAL_BLOCK', 'DIAMOND_BLOCK', 'GOLD_BLOCK', 'IRON_BLOCK', 'EMERALD_BLOCK',
    'REDSTONE_BLOCK', 'LAPIS_BLOCK', 'HAY_BLOCK', 'QUARTZ_BLOCK', 'SLIME_BLOCK',
    'SNOW_BLOCK', 'MELON_BLOCK', 'GLOWSTONE', 'BRICK', 'NETHER_BRICK'
  ]);

  const getDirectBuy = (id) => {
    const bz = bzProducts[id];
    if (bz?.quick_status) {
      const qs = bz.quick_status;
      const topSellOffer = orderBookVwap(bz.buy_summary, 8) || bz.buy_summary?.[0]?.pricePerUnit || qs.buyPrice || 0;
      const topBuyOrder = bz.sell_summary?.[0]?.pricePerUnit ?? qs.sellPrice ?? 0;
      const weeklySell = qs.sellMovingWeek || 0;
      const npcFloor = itemsById?.get(id)?.npc_sell_price || 0;

      if (topSellOffer > 0 && (qs.buyVolume > 0 || qs.buyMovingWeek > 0)) {
        const orderLooksDead =
          topBuyOrder <= 0 ||
          weeklySell < 250 ||
          topBuyOrder < topSellOffer * 0.30 ||
          (topBuyOrder < topSellOffer * 0.50 && weeklySell < 50_000) ||
          (npcFloor > 0 && topBuyOrder < npcFloor * 0.92);
        const realisticOrder = orderLooksDead
          ? Math.max(topSellOffer, npcFloor)
          : Math.max(topBuyOrder + 0.1, npcFloor);
        return {
          buyOrder: realisticOrder,
          instaBuy: topSellOffer,
          dailySupply: weeklySell / 7,
          market: 'Bazaar'
        };
      }
    }
    if (NON_BZ_VANILLA_BLOCKS.has(id)) return null;
    const neuP = coflPricesNeu?.[id];
    if (neuP && neuP > 0) return { buyOrder: neuP, instaBuy: neuP, dailySupply: 20, market: 'AH BIN' };
    const shP = skyHelperPrices?.[id.toLowerCase()];
    if (shP && shP > 0) return { buyOrder: shP, instaBuy: shP, dailySupply: 15, market: 'AH BIN' };
    return null;
  };

  // Statistically smoothed, anti-outlier selling channel for any output item
  const getSellInfo = (id) => {
    const ch = coflPricesChange?.[id];
    const bz = bzProducts[id];
    if (bz?.quick_status) {
      const qs = bz.quick_status;
      const spotSell = bz.buy_summary?.[0]?.pricePerUnit ?? qs.buyPrice ?? 0;
      const vwapSell = orderBookVwap(bz.buy_summary, 8) || spotSell;
      const topBuyOrder = bz.sell_summary?.[0]?.pricePerUnit ?? qs.sellPrice ?? 0;
      const dailyVol = Math.min(qs.buyMovingWeek || 0, qs.sellMovingWeek || 0) / 7;
      if (spotSell <= 0 || dailyVol < 3) return null;

      const cofl = coflBzSpreadMap?.get(id);
      const medianBuy = cofl?.flip?.medianBuyPrice || 0;
      if (cofl?.isManipulated || (bz.buy_summary?.length || 0) < 2) return null;

      const priceStats = safeSmoothedSellPrice({
        spotPrice: spotSell,
        vwapPrice: vwapSell,
        recentPrice: ch?.recent || 0,
        medianPrice: medianBuy,
        monthlyPrice: ch?.monthly || 0,
        dailyVolume: dailyVol,
        isBazaar: true
      });
      if (priceStats.isOutlier && dailyVol < 25) return null;

      const sellPrice = Math.max(0.1, priceStats.safeSellPrice - 0.1);
      const tax = sellPrice * baseBzTax;
      return { sellPrice, instaSellPrice: topBuyOrder, tax, dailyVolume: dailyVol, market: 'Bazaar', priceStats };
    }

    if (mayor?.isDerpy) return null;

    const vol = coflVolumeMap.get(id) || 0;
    const rawSell = coflSellMap.get(id) || 0;
    const coflMed = coflMedianMap.get(id) || 0;
    if (vol < 2 || rawSell <= 0) return null;
    if (itemsById?.get(id)?.soulbound) return null;

    const priceStats = safeSmoothedSellPrice({
      spotPrice: rawSell,
      vwapPrice: rawSell,
      recentPrice: ch?.recent || 0,
      medianPrice: coflMed,
      monthlyPrice: ch?.monthly || 0,
      dailyVolume: vol,
      isBazaar: false
    });
    if (priceStats.isOutlier && vol < 8) return null;

    const sellPrice = priceStats.safeSellPrice;
    const tax = ahBinTax(sellPrice);
    return { sellPrice, instaSellPrice: sellPrice, tax, dailyVolume: vol, market: 'AH BIN', priceStats };
  };

  const moltenMult = mayor?.hasMoltenForge ? 0.75 : 1.0;

  // Build canonical bottom-up recipe index (excluding uncrafting loops) for full Root-Ingredient expansion
  const canonicalRecipeByOut = new Map();
  for (const r of db.recipes) {
    if (isUncraftingRecipe(r)) continue;
    const existing = canonicalRecipeByOut.get(r.out);
    if (!existing) {
      canonicalRecipeByOut.set(r.out, r);
    } else {
      // Prefer craft/forge with fewer exotic substitutes over anvil when identical output exists
      const score = (x) => (x.type === 'craft' ? 3 : x.type === 'forge' ? 2 : 1);
      if (score(r) > score(existing)) canonicalRecipeByOut.set(r.out, r);
    }
  }

  const instantBest = solveRecipeGraph({
    recipes: db.recipes,
    allowedTypes: new Set(['craft', 'anvil']),
    getDirectBuy,
    forgeSpeedMult: moltenMult
  });

  const fullBest = solveRecipeGraph({
    recipes: db.recipes,
    allowedTypes: new Set(['craft', 'anvil', 'forge']),
    getDirectBuy,
    forgeSpeedMult: moltenMult
  });

  function extractOpportunities(bestMap, mode) {
    const out = [];
    const seenOut = new Set();

    const recipesByOut = new Map();
    for (const r of db.recipes) {
      if (mode === 'instant' && r.type === 'forge') continue;
      if (!recipesByOut.has(r.out)) recipesByOut.set(r.out, []);
      recipesByOut.get(r.out).push(r);
    }

    for (const [outId, rList] of recipesByOut.entries()) {
      const sell = getSellInfo(outId);
      if (!sell) continue;

      let chosen = null;
      for (const r of rList) {
        let compCost = 0;
        let compInsta = 0;
        let direct1Step = 0;
        let hasAllDirect1 = true;
        let maxChildDepth = 0;
        let usesSubCompound = false;
        let hasForge = r.type === 'forge';
        let hasAnvil = r.type === 'anvil';
        let valid = true;

        for (const [inId, qty] of Object.entries(r.inputs)) {
          const cNode = bestMap.get(inId);
          if (!cNode || !Number.isFinite(cNode.cost) || cNode.cost <= 0 || cNode.ancestors.has(outId)) {
            valid = false;
            break;
          }
          compCost += cNode.cost * qty;
          compInsta += cNode.instaCost * qty;
          if (cNode.depth > maxChildDepth) maxChildDepth = cNode.depth;
          if (cNode.depth >= 1) usesSubCompound = true;
          if (cNode.forgeSec > 0) hasForge = true;
          if (cNode.method === 'anvil') hasAnvil = true;

          const dbuy = getDirectBuy(inId);
          if (dbuy && dbuy.buyOrder > 0) direct1Step += dbuy.buyOrder * qty;
          else hasAllDirect1 = false;
        }
        if (!valid) continue;

        const outCount = Math.max(1, r.outCount || 1);
        const unitComp = compCost / outCount;
        const unitCompInsta = compInsta / outCount;
        const unitDirect1 = hasAllDirect1 ? direct1Step / outCount : unitComp;

        if (!chosen || unitComp < chosen.unitComp) {
          chosen = {
            r,
            unitComp,
            unitCompInsta,
            unitDirect1,
            chainDepth: maxChildDepth + 1,
            usesSubCompound,
            hasForge,
            hasAnvil
          };
        }
      }

      if (!chosen) continue;

      if (mode === 'instant') {
        if (!chosen.usesSubCompound || chosen.chainDepth < 2) continue;
      } else {
        if (!chosen.hasForge || chosen.chainDepth < 2) continue;
      }

      const netProfit = sell.sellPrice - sell.tax - chosen.unitComp;
      if (netProfit <= 2_000 || chosen.unitComp <= 0) continue;

      const roiPct = (netProfit / chosen.unitComp) * 100;
      if (roiPct > 300 && sell.dailyVolume < 20) continue;

      const direct1StepProfit = sell.sellPrice - sell.tax - chosen.unitDirect1;
      const compoundSavings = Math.max(0, chosen.unitDirect1 - chosen.unitComp);
      if (compoundSavings < 500 && chosen.unitDirect1 > 0 && compoundSavings / chosen.unitDirect1 < 0.005) {
        continue;
      }

      const tree = buildCompoundTree(outId, chosen.r, bestMap, getName, getDirectBuy, moltenMult);

      let feasible = true;
      for (const leaf of tree.shoppingList) {
        if (leaf.market === 'AH BIN' && leaf.count > 12) {
          feasible = false;
          break;
        }
        if (leaf.market === 'Bazaar') {
          const buyInfo = getDirectBuy(leaf.itemId);
          if (buyInfo && buyInfo.dailySupply > 0 && leaf.count > Math.max(1000, buyInfo.dailySupply * 1.25)) {
            feasible = false;
            break;
          }
        }
      }
      if (!feasible) continue;

      // Also expand FULL root-to-final process from raw base ingredients
      const rootTree = buildRootProcessTree(outId, chosen.r, canonicalRecipeByOut, getName, getDirectBuy, moltenMult);

      const totalForgeSec = tree.stages.reduce(
        (acc, st) => acc + (st.type === 'forge' ? st.durationSec * Math.max(1, st.outputQty) : 0),
        0
      );

      let coinsPerHour = 0;
      let cphBreakdown = null;
      if (chosen.hasForge && totalForgeSec > 0) {
        const longestStage = Math.max(...tree.stages.filter((s) => s.type === 'forge').map((s) => s.durationSec), 60);
        const effWallSec = Math.max(longestStage, totalForgeSec / 5);
        coinsPerHour = netProfit / (effWallSec / 3600);
        cphBreakdown = {
          formula: `Net Profit (${formatCoins(netProfit)}) ÷ Parallel Forge Cycle (${formatDurationSec(effWallSec)}) = ${formatCoins(coinsPerHour)}/hr`,
          lines: [
            `Smoothed Sell Price: ${formatCoins(sell.sellPrice)} − Tax (${formatCoins(sell.tax)}) − Compound Cost (${formatCoins(chosen.unitComp)}) = +${formatCoins(netProfit)}/chain`,
            `Cumulative Forge Time: ${formatDurationSec(totalForgeSec)} across stages (longest single stage: ${formatDurationSec(longestStage)})`,
            `5-Slot Parallel Wall-Clock Time: max(${formatDurationSec(longestStage)}, ${formatDurationSec(totalForgeSec)} ÷ 5) = ${formatDurationSec(effWallSec)}`,
            `Hourly Throughput: +${formatCoins(netProfit)} ÷ ${(effWallSec / 3600).toFixed(2)}h = ${formatCoins(coinsPerHour)}/hr`
          ]
        };
      } else {
        const hrVol = sell.dailyVolume / 24;
        const captureRate = sell.market === 'Bazaar' ? 0.20 : 0.40;
        const volBound = sell.market === 'Bazaar' ? Math.min(hrVol * captureRate, 50) : Math.min(hrVol * captureRate, 6);
        // Realistic human + Bazaar order + Supercraft/Anvil time per chain: 12s + 5s per stage + order fill overhead
        const estCycleSec = 14 + tree.chainDepth * 6 + (chosen.hasAnvil ? 10 : 0);
        const humanBound = 3600 / estCycleSec;
        const effChainsHr = Math.max(0.25, Math.min(volBound, humanBound));
        coinsPerHour = netProfit * effChainsHr;
        cphBreakdown = {
          formula: `Net Profit (${formatCoins(netProfit)}) × ${effChainsHr.toFixed(2)} chains/hr = ${formatCoins(coinsPerHour)}/hr`,
          lines: [
            `Smoothed Sell Price: ${formatCoins(sell.sellPrice)} − Tax (${formatCoins(sell.tax)}) − Compound Cost (${formatCoins(chosen.unitComp)}) = +${formatCoins(netProfit)}/chain`,
            `Market Liquidity Cap: ${sell.dailyVolume.toLocaleString()}/day ÷ 24h = ${hrVol.toFixed(1)}/hr × ${Math.round(captureRate * 100)}% realistic share = ${volBound.toFixed(2)}/hr`,
            `Execution Pace Cap: ~${estCycleSec}s/chain (${tree.chainDepth} stages + BZ order claim) → max ${humanBound.toFixed(0)}/hr`,
            `Effective Rate: min(${volBound.toFixed(2)}, ${humanBound.toFixed(0)}) = ${effChainsHr.toFixed(2)} chains/hr × ${formatCoins(netProfit)} = ${formatCoins(coinsPerHour)}/hr`
          ]
        };
      }

      if (seenOut.has(outId)) continue;
      seenOut.add(outId);

      const item = {
        itemId: outId,
        itemName: getName(outId),
        market: sell.market,
        sellPrice: sell.sellPrice,
        estimatedTax: sell.tax,
        priceStats: sell.priceStats,
        compoundCost: chosen.unitComp,
        compoundInstaCost: chosen.unitCompInsta,
        direct1StepCost: chosen.unitDirect1,
        compoundSavings,
        direct1StepProfit,
        compoundUnlocked: direct1StepProfit <= 0 && netProfit > 0,
        netProfit,
        roiPct,
        dailyVolume: Math.round(sell.dailyVolume),
        coinsPerHour,
        cphBreakdown,
        capitalRequired: chosen.unitComp,
        chainDepth: tree.chainDepth,
        hasForge: chosen.hasForge,
        hasAnvil: chosen.hasAnvil,
        totalForgeSec,
        totalForgeLabel: formatDurationSec(totalForgeSec),
        req: chosen.r.req || null,
        shoppingList: tree.shoppingList,
        stages: tree.stages,
        treeNodes: tree.treeNodes,
        rootTree,
        deltaPct: bzDeltas?.get(outId) || 0
      };
      item.playbook = buildCompoundPlaybook(item, mayor);
      out.push(item);
    }

    out.sort((a, b) => b.coinsPerHour - a.coinsPerHour);
    return out;
  }

  const instantCompounds = extractOpportunities(instantBest, 'instant');
  const forgeCompounds = extractOpportunities(fullBest, 'forge');

  // Helper so regular 1-step Craft & Forge flips can also expose their full Root-to-Final breakdown!
  const buildRootForItem = (itemId) => {
    const rec = canonicalRecipeByOut.get(itemId);
    if (!rec) return null;
    return buildRootProcessTree(itemId, rec, canonicalRecipeByOut, getName, getDirectBuy, moltenMult);
  };

  return {
    instantCompounds,
    forgeCompounds,
    recipeCount: db.recipeCount,
    buildRootForItem
  };
}
