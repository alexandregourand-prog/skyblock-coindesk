/**
 * Execution Playbooks & Wiki/Tutorial Method Generator
 * Translates every live profitable action into concrete, step-by-step in-game
 * execution instructions, exact slash commands, risk guards, and verified wiki links.
 */

const WIKI_BASE = 'https://hypixelskyblock.minecraft.wiki/w/';
const COFL_ITEM = 'https://sky.coflnet.com/item/';
const FIN_ITEM = 'https://skyblock.finance/items/';

export function wikiUrlForName(name) {
  const clean = String(name || '')
    .replace(/§[0-9a-fk-or]/gi, '')
    .replace(/^\[Lvl \d+\]\s*/i, '')
    .trim()
    .replace(/\s+/g, '_');
  return `${WIKI_BASE}${encodeURIComponent(clean)}`;
}

export function cleanName(raw) {
  return String(raw || '')
    .replace(/§[0-9a-fk-or]/gi, '')
    .replace(/[\uE000-\uF8FF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatCoins(n) {
  if (n == null || Number.isNaN(n)) return '—';
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(1)}k`;
  return `${sign}${Math.round(abs).toLocaleString('en-US')}`;
}

export function buildBazaarFlipPlaybook(flip, taxRate, mayorContext) {
  const name = cleanName(flip.itemName);
  const taxPct = (taxRate * 100).toFixed(2);
  const derpyNote = mayorContext?.isDerpy
    ? 'Mayor Derpy is active: Bazaar sell tax is DOUBLED (2x). Margin thresholds are adjusted accordingly.'
    : 'Tip: Upgrade Account Upgrade "Bazaar Flipper" at Elizabeth in the Community Center to cut tax from 1.25% down to 1.00%.';

  const steps = [
    `Open the Bazaar anywhere with /bz (requires Booster Cookie) or walk to the Bazaar Agent at Hub (-32, 71, -76).`,
    `Search for "${name}" or use the direct command /bz ${name}.`,
    `Click "Create Buy Order" → choose Top Order +0.1 coins (target ≈ ${formatCoins(flip.buyOrderPrice)} coins/unit). Avoid placing oversized single orders if hourly volume is modest; split into 2–3 orders if competing with undercutters.`,
    `Wait for your Buy Order to fill (est. ${flip.buyFillLabel}). If undercut, cancel and re-list at Top Order +0.1 only if the net spread remains above ${(taxRate * 100 + 0.5).toFixed(2)}%.`,
    `Claim filled items and immediately click "Create Sell Offer" → Best Offer -0.1 coins (target ≈ ${formatCoins(flip.sellOfferPrice)} coins/unit).`,
    `Collect coins once sold. After ${taxPct}% Bazaar tax, expected net profit is +${formatCoins(flip.profitPerUnit)} coins/unit (${flip.roiPct.toFixed(1)}% ROI).`
  ];

  const risks = [];
  if (flip.isManipulated) {
    risks.push('HIGH MANIPULATION RISK: Current sell offer diverges sharply from historical median or order book is thin. Do NOT insta-buy; wait for normalization.');
  }
  if (flip.hourlyVolume < 150) {
    risks.push('Low liquidity: Order fill may take longer and high competition can erode the spread quickly.');
  }
  risks.push(derpyNote);

  return {
    methodTitle: 'Bazaar Order-Book Spread Flip',
    difficulty: 'Beginner · Active Trading',
    location: 'Hub Bazaar (-32, 71, -76) or /bz',
    commands: [`/bz ${name}`, '/warp hub'],
    steps,
    risks,
    links: [
      { label: 'Bazaar Wiki Guide', url: `${WIKI_BASE}Bazaar` },
      { label: 'Item Wiki', url: wikiUrlForName(name) },
      { label: 'SkyCofl History', url: `${COFL_ITEM}${encodeURIComponent(flip.itemTag)}` },
      { label: 'Skyblock Finance Chart', url: `${FIN_ITEM}${encodeURIComponent(flip.itemTag)}` }
    ]
  };
}

export function buildReverseNpcPlaybook(item) {
  const name = cleanName(item.itemName);
  const modeText =
    item.instaProfit > 0
      ? `INSTANT ARBITRAGE AVAILABLE: Insta-Buy on Bazaar at ${formatCoins(item.instaBuyPrice)} and sell directly to any NPC for ${formatCoins(item.npcSellPrice)} (+${formatCoins(item.instaProfit)}/unit guaranteed, 0% tax).`
      : `BUY-ORDER ARBITRAGE: Place a Buy Order at ${formatCoins(item.buyOrderPrice)} (+0.1 over top order) and sell filled items to any NPC for ${formatCoins(item.npcSellPrice)} (+${formatCoins(item.orderProfit)}/unit guaranteed).`;

  return {
    methodTitle: 'Risk-Free Reverse NPC Arbitrage (Bazaar → NPC)',
    difficulty: 'Zero Risk · Instant Liquidity',
    location: 'Bazaar → Any NPC Shop (or Booster Cookie Trade Menu)',
    commands: [`/bz ${name}`, '/trades', '/warp hub'],
    steps: [
      modeText,
      `Open Bazaar (/bz ${name}). ${item.instaProfit > 0 ? 'Use "Buy Instantly" up to the profitable depth.' : 'Place a Buy Order at Top Order +0.1 coins and wait for sellers to dump into your order.'}`,
      `Open any Hub NPC shop (e.g., Farm Merchant / Adventurer / Builder) or open the Booster Cookie /trades menu from anywhere.`,
      `Click the items in your inventory to sell them directly to the NPC for a guaranteed ${formatCoins(item.npcSellPrice)} coins each (zero Bazaar tax!).`,
      `Hypixel caps NPC sales at 200,000,000 coins per profile per day — at ${formatCoins(item.npcSellPrice)}/unit, you can sell up to ${item.maxUnitsPerDay.toLocaleString('en-US')} units/day for up to +${formatCoins(item.maxDailyProfit)} risk-free daily profit.`
    ],
    risks: [
      'Zero market-loss risk: NPC sell price is hardcoded by Hypixel and cannot drop below floor.',
      'Daily NPC sell cap is 200M coins/profile/day (resets daily). Prioritize the highest profit-per-NPC-coin ratio to maximize the 200M cap.',
      item.instaProfit > 0
        ? 'Instant-buy depth can evaporate within seconds as other traders sweep cheap sell offers — verify unit price before clicking Buy Instantly.'
        : 'Buy orders require sellers to insta-sell into your order; check weekly sell volume.'
    ],
    links: [
      { label: 'NPCs Wiki', url: `${WIKI_BASE}NPCs` },
      { label: 'Item Wiki', url: wikiUrlForName(name) },
      { label: 'SkyCofl History', url: `${COFL_ITEM}${encodeURIComponent(item.itemTag)}` },
      { label: 'Skyblock Finance', url: `${FIN_ITEM}${encodeURIComponent(item.itemTag)}` }
    ]
  };
}

export function buildNpcFlipPlaybook(flip, mayorContext) {
  const name = cleanName(flip.itemName);
  const npc = cleanName(flip.npcName || 'Hub Merchant');
  const limit = mayorContext?.isDiaz ? '6,400 items/day (Mayor Diaz 10x Shopping Spree ACTIVE!)' : '640 items/day (10 stacks per NPC shop item)';
  const costLines = (flip.costs || []).map((c) => `${c.amount}× ${cleanName(c.itemName || c.itemTag)}`);

  return {
    methodTitle: 'NPC Shop → Bazaar / Auction House Flip',
    difficulty: 'Beginner · Daily Easy Coins',
    location: `${npc} NPC Shop`,
    commands: ['/warp hub', `/bz ${name}`, `/ah ${name}`],
    steps: [
      `Travel to ${npc} (check Hub merchants, Dwarven Mines, Crimson Isle, or Garden depending on the NPC).`,
      costLines.length > 0
        ? `Bring/buy the required shop currency or trade items: ${costLines.join(', ')} (total cost ≈ ${formatCoins(flip.npcBuyPrice)} coins).`
        : `Purchase "${name}" from ${npc} for ${formatCoins(flip.npcBuyPrice)} coins each.`,
      `Note daily merchant buy limit: ${limit}. Tip: For raw items (like Packed Ice, Dandelions, Quartz, Coal), compact them into Enchanted form via Personal Compactor or /craft before selling on Bazaar.`,
      `Resell "${name}" on Bazaar (/bz) or Auction House (/ah) for ≈ ${formatCoins(flip.sellPrice)} coins (est. profit +${formatCoins(flip.profit)} per unit).`,
      `Use Sell Offers rather than Insta-Sell when volume is healthy to capture an extra 2–10% spread.`
    ],
    risks: [
      'Most Hub NPC shops enforce a strict 640 items/day buy cap per player (expanded to 6,400 under Diaz).',
      'Some specialty NPCs (e.g., Crimson Isle, Dwarven Mines, Rift, Slayers) require reputation, HotM, or quest unlocks — verify requirements on the NPC wiki page.'
    ],
    links: [
      { label: `${npc} Wiki`, url: wikiUrlForName(npc) },
      { label: 'Item Wiki', url: wikiUrlForName(name) },
      { label: 'SkyCofl Item', url: `${COFL_ITEM}${encodeURIComponent(flip.itemId)}` }
    ]
  };
}

export function buildCraftFlipPlaybook(flip, mayorContext) {
  const name = cleanName(flip.itemName);
  const ingSummary = (flip.ingredients || [])
    .map((ing) => `${ing.count}× ${cleanName(ing.itemName || ing.itemId)} (${formatCoins(ing.liveCost || ing.cost)})`)
    .join(', ');
  const reqText = flip.reqCollection
    ? `Requires ${flip.reqCollection.name} Collection Level ${flip.reqCollection.level}.`
    : 'Verify recipe unlock in Collections / Slayer / Carpentry before buying ingredients.';

  return {
    methodTitle: 'Crafting Arbitrage (Buy Materials → Craft → Sell)',
    difficulty: 'Intermediate · Medium Liquidity',
    location: 'Bazaar / AH → /craft (Crafting Table) → AH / Bazaar',
    commands: ['/craft', `/ah ${name}`, `/bz ${name}`],
    steps: [
      `Verify unlock requirement: ${reqText}`,
      `Acquire ingredients via Bazaar Buy Orders (cheaper: ${formatCoins(flip.buyOrderCraftCost)}) or Insta-Buy (${formatCoins(flip.instaCraftCost)}): ${ingSummary || 'See ingredient list below'}.`,
      `Open Crafting Table (/craft with Booster Cookie or SkyBlock Menu) and craft "${name}" (use Supercraft if unlocked for 1-click bulk crafting).`,
      `List "${name}" on ${flip.isBazaarOutput ? 'Bazaar as a Sell Offer' : 'Auction House as a BIN listing'} just under lowest BIN / best offer (target ≈ ${formatCoins(flip.sellPrice)} coins).`,
      `After taxes (${formatCoins(flip.estimatedTax)} coins), expected net profit is +${formatCoins(flip.netProfit)} coins (${flip.roiPct.toFixed(1)}% ROI).`
    ],
    risks: [
      mayorContext?.isDerpy && !flip.isBazaarOutput
        ? 'WARNING: Mayor Derpy closes the Auction House! Only craft Bazaar-sellable items during Derpy.'
        : 'Check daily sales volume before crafting multiple copies — low-volume AH items can take hours to sell and get undercut.',
      'Compare Buy-Order craft cost vs Insta-Buy craft cost; always verify the lowest BIN on /ah before purchasing ingredients.'
    ],
    links: [
      { label: 'Item Wiki & Recipe', url: wikiUrlForName(name) },
      { label: 'SkyCofl Craft Data', url: `${COFL_ITEM}${encodeURIComponent(flip.itemId)}` }
    ]
  };
}

export function buildForgeFlipPlaybook(flip, quickForgeLvl, mayorContext) {
  const name = cleanName(flip.itemName);
  const ingSummary = (flip.ingredients || [])
    .map((ing) => `${ing.count}× ${cleanName(ing.itemName || ing.itemId)}`)
    .join(', ');
  const reqs = Object.entries(flip.requirements || {})
    .map(([k, v]) => `${k} ${v}`)
    .join(', ');

  return {
    methodTitle: 'Dwarven Mines Forge Passive Flip',
    difficulty: 'Low Effort · Passive Time-Gated',
    location: 'The Forge, Dwarven Mines (/warp forge)',
    commands: ['/warp forge', `/bz ${name}`, `/ah ${name}`],
    steps: [
      `Requirements: HotM ${flip.requiredHotMLevel || 1}${reqs ? ` (${reqs})` : ''}. Unlock all 5 Forge Slots via Heart of the Mountain Peak of the Mountain / HotM tiers to multiply hourly profit by 5x.`,
      `Buy forging ingredients via Bazaar Buy Orders (saves 3–8% vs insta-buy): ${ingSummary || 'See ingredients below'} (cost ≈ ${formatCoins(flip.craftCost)}).`,
      `Run /warp forge, talk to Forger NPC, open an empty Forge slot, select "${name}", and start forging.`,
      `Effective forge time is ${flip.effectiveDurationLabel} (base ${flip.baseDurationLabel}${quickForgeLvl > 0 ? `, Quick Forge Lv.${quickForgeLvl}` : ''}${mayorContext?.hasMoltenForge ? ', + Cole Molten Forge -25% ACTIVE!' : ''}).`,
      `When finished (even while offline!), claim the forged item and sell on ${flip.isBazaarOutput ? 'Bazaar (Sell Offer)' : 'Auction House (BIN)'} for ≈ ${formatCoins(flip.sellPrice)} → +${formatCoins(flip.netProfit)} net profit/slot (+${formatCoins(flip.profitPerHour)}/hr per slot, or +${formatCoins(flip.profitPerHour * 5)}/hr across 5 slots!).`
    ],
    risks: [
      'Price risk during long forge durations (>6h): favor high-volume items (Refined Mithril/Titanium, Gemstone Mixture, Plates, Keys, Drill Parts) that sell reliably.',
      'Re-queueing promptly maximizes effective coins/hr; match forge duration to your sleep/play schedule (e.g. 30m–2h active, 8h–12h overnight).'
    ],
    links: [
      { label: 'Forge Wiki Guide', url: `${WIKI_BASE}Forge` },
      { label: 'Item Wiki', url: wikiUrlForName(name) },
      { label: 'SkyCofl Forge Item', url: `${COFL_ITEM}${encodeURIComponent(flip.itemId)}` }
    ]
  };
}

export function buildKatFlipPlaybook(flip, mayorContext) {
  const name = cleanName(flip.petName);
  const mats = Object.entries(flip.materials || {})
    .map(([k, v]) => `${v}× ${cleanName(k.replace(/_/g, ' '))}`)
    .join(', ');

  return {
    methodTitle: 'Kat Pet Rarity Upgrade Flip',
    difficulty: 'Passive · Single-Slot Time-Gated',
    location: 'Kat the Pet Sitter, Hub Pet Care Building (24, 71, -93)',
    commands: ['/warp hub', `/ah ${name}`],
    steps: [
      `Buy a ${flip.baseRarity} ${name} Pet on Auction House at/near lowest BIN (≈ ${formatCoins(flip.purchaseCost)} coins; higher pet levels cut Kat's coin fee by up to 30%!).`,
      mats ? `Buy required upgrade materials from Bazaar: ${mats} (≈ ${formatCoins(flip.materialCost)} coins).` : `No extra item materials needed beyond Kat's coin fee.`,
      `Bring the pet, materials, and ${formatCoins(flip.upgradeCost)} coins to Kat in the Hub Pet Care building (east of Hub portal).`,
      `Wait ${flip.hoursLabel} for Kat to upgrade ${flip.baseRarity} → ${flip.targetRarity}. (Optional: Kat Flowers from Bit Shop skip 24 hours per flower — only worth using if daily profit exceeds Kat Flower cost!)`,
      `Claim your upgraded ${flip.targetRarity} ${name} Pet and list on AH BIN near median (${formatCoins(flip.median)} coins) for ≈ +${formatCoins(flip.netProfit)} net profit after AH taxes.`
    ],
    risks: [
      mayorContext?.isDerpy ? 'WARNING: Mayor Derpy closes the Auction House — you cannot buy/sell pets until Derpy leaves.' : 'Kat only upgrades ONE pet at a time per profile — compare profit/hour AND total profit.',
      'Verify the actual lowest BIN of the target rarity on /ah (not just median), because pet level and held pet items can skew average prices.'
    ],
    links: [
      { label: 'Kat Wiki Guide', url: `${WIKI_BASE}Kat` },
      { label: `${name} Pet Wiki`, url: wikiUrlForName(`${name} Pet`) },
      { label: 'SkyCofl Pet Data', url: `${COFL_ITEM}${encodeURIComponent(flip.itemTag)}` }
    ]
  };
}

export function buildBitsPlaybook(item, cookieInfo) {
  const name = cleanName(item.itemName);
  return {
    methodTitle: 'Bits Shop Conversion (Booster Cookie → Bits → Coins)',
    difficulty: 'Passive · Zero Effort While Playing',
    location: 'Elizabeth — Community Center, Hub (0, 71, -101) or /bits',
    commands: ['/bits', '/bz Booster Cookie', `/ah ${name}`],
    steps: [
      `Buy & eat a Booster Cookie from Bazaar (≈ ${formatCoins(cookieInfo.buyOrderPrice)} buy order / ${formatCoins(cookieInfo.instaBuyPrice)} insta-buy) to earn ${cookieInfo.bitsPerCookie.toLocaleString('en-US')} Bits over 4 days at Fame Rank "${cookieInfo.fameRankName}" (${cookieInfo.multiplier}x).`,
      `Earn Bits passively just by playing SkyBlock (480+ bits every 30 min + dungeon/slayer/boss completions).`,
      `Open the Bits Shop (/bits or Elizabeth in Community Center) and purchase "${name}" for ${item.bitsCost.toLocaleString('en-US')} Bits.`,
      `Sell "${name}" on ${item.market === 'Bazaar' ? 'Bazaar (Sell Offer)' : 'Auction House (BIN)'} for ≈ ${formatCoins(item.sellPrice)} coins → ${Math.round(item.coinsPerBit).toLocaleString('en-US')} net coins/bit after tax!`,
      `At this rate, 1 Booster Cookie yields ${formatCoins(item.cookieRevenue)} coins vs ${formatCoins(cookieInfo.buyOrderPrice)} cost = ${item.cookieNetProfit >= 0 ? '+' : ''}${formatCoins(item.cookieNetProfit)} net coin profit per cookie (plus 4 days of Cookie buffs!).`
    ],
    risks: [
      'Lower Fame Ranks (1.0x–1.3x) may lose a small amount of coins per cookie — eating cookies increases your Fame Rank over time until cookies become pure profit.',
      'Check AH sales volume for Bit Shop items; God Potions and Kismet Feathers sell almost instantly, while rare upgrades sell slower.'
    ],
    links: [
      { label: 'Bits Shop Wiki', url: `${WIKI_BASE}Bits_Shop` },
      { label: 'Booster Cookie Wiki', url: `${WIKI_BASE}Booster_Cookie` },
      { label: 'Item Wiki', url: wikiUrlForName(name) }
    ]
  };
}

export function buildFusionPlaybook(flip) {
  const outName = cleanName(flip.outputName);
  const inputsText = (flip.inputList || []).map((i) => `${i.count}× ${cleanName(i.name)}`).join(' + ');
  return {
    methodTitle: 'Attribute Shard Fusion Machine Arbitrage',
    difficulty: 'Intermediate · Fast Bazaar Cycle',
    location: 'Hunting / Fusion Machine & Bazaar (/bz)',
    commands: [`/bz ${outName}`, '/warp galatea'],
    steps: [
      `Place Bazaar Buy Orders for input shards: ${inputsText} (total cost ≈ ${formatCoins(flip.inputCost)} coins).`,
      `Take the shards to the Fusion Machine and fuse them to produce ${flip.outputCount}× ${outName}.`,
      `Sell ${flip.outputCount}× ${outName} on Bazaar via Sell Offer for ≈ ${formatCoins(flip.outputValue)} coins.`,
      `Net profit per fusion: +${formatCoins(flip.profit)} coins (${flip.roiPct.toFixed(1)}% ROI). Check skyshards.com for deeper multi-step optimal chains.`
    ],
    risks: [
      'Attribute shard prices move rapidly during Foraging/Hunting updates — verify both input liquidity and output sell volume before buying in bulk.'
    ],
    links: [
      { label: 'SkyShards Optimal Solver', url: 'https://skyshards.com/' },
      { label: 'Attribute Shards Wiki', url: `${WIKI_BASE}Attributes` },
      { label: 'SkyCofl Output Shard', url: `${COFL_ITEM}${encodeURIComponent(flip.output)}` }
    ]
  };
}

export function buildBookFlipPlaybook(flip) {
  const startName = cleanName(flip.startName);
  const endName = cleanName(flip.endName);
  return {
    methodTitle: 'Enchanted Book Anvil Combine Flip',
    difficulty: 'Beginner · Active Bazaar Trading',
    location: 'Bazaar (/bz) → Anvil (/av with Booster Cookie)',
    commands: [`/bz ${startName}`, `/bz ${endName}`, '/av'],
    steps: [
      `Place Bazaar Buy Orders for 2× "${startName}" (cost per combine ≈ ${formatCoins(flip.combineCost)} coins).`,
      `Open an Anvil (/av with Booster Cookie or Hub Blacksmith) and combine 2× "${startName}" into 1× "${endName}" (costs a small amount of XP levels — bring Grand Experience Bottles if needed).`,
      `List "${endName}" as a Bazaar Sell Offer (≈ ${formatCoins(flip.sellPrice)} coins).`,
      `Estimated hourly profit at current book turnover: +${formatCoins(flip.profitPerHour)}/hr (hourly volume: ${flip.hourlyVolume} books/hr).`
    ],
    risks: [
      'Higher-tier ultimate/special books have lower hourly volume; never lock your entire purse into slow-moving Tier V books.',
      'Factor in Grand XP Bottle cost if combining high-level enchantments.'
    ],
    links: [
      { label: 'Enchanting Wiki', url: `${WIKI_BASE}Enchantments` },
      { label: 'SkyCofl Start Book', url: `${COFL_ITEM}${encodeURIComponent(flip.startTag)}` },
      { label: 'SkyCofl Output Book', url: `${COFL_ITEM}${encodeURIComponent(flip.endTag)}` }
    ]
  };
}

export function buildCopperFlipPlaybook(flip, bestSkymart) {
  const cropName = cleanName(flip.itemName);
  return {
    methodTitle: 'Garden Greenhouse Copper Analysis & SkyMart Conversion',
    difficulty: 'Intermediate · Garden Economy',
    location: 'The Garden (/warp garden) → Greenhouse / SkyMart',
    commands: ['/warp garden', `/bz ${cropName}`],
    steps: [
      `Buy "${cropName}" on Bazaar for ≈ ${formatCoins(flip.buyPrice)} coins.`,
      `Analyze the crop in your Garden Greenhouse (analysis cost: ${formatCoins(flip.analyzeCost)} coins) to generate ${flip.copperYield.toLocaleString('en-US')} Copper (cost: ${formatCoins(flip.coinsPerCopper)} coins per Copper).`,
      bestSkymart
        ? `Spend Copper at SkyMart on "${cleanName(bestSkymart.name)}" (${bestSkymart.copperCost} Copper → sells for ≈ ${formatCoins(bestSkymart.sellPrice)} coins = ${formatCoins(bestSkymart.coinsPerCopper)} coins/Copper).`
        : `Spend Copper at SkyMart on the highest coins/Copper item (e.g., Green Thumb I, Dedication I, Composter upgrades, or Lotus equipment).`,
      `Sell the SkyMart item on Auction House / Bazaar to realize ≈ ${flip.estimatedNetProfit >= 0 ? '+' : ''}${formatCoins(flip.estimatedNetProfit)} net coin value per analysis cycle.`
    ],
    risks: [
      'Copper-to-coins value depends on SkyMart item AH/Bazaar liquidity; verify Green Thumb / Dedication book prices before mass-converting.'
    ],
    links: [
      { label: 'Garden Wiki', url: `${WIKI_BASE}Garden` },
      { label: 'SkyMart Wiki', url: `${WIKI_BASE}SkyMart` },
      { label: 'SkyLayouts Planner', url: 'https://skylayouts.io/' }
    ]
  };
}

export function buildTaskPlaybook(task) {
  const steps = (task.steps || []).map((s) => (typeof s === 'string' ? s : s.text));
  const reqs = (task.requirements || []).map((r) => r.label).filter(Boolean);
  const commands = [];
  if (task.warp) commands.push(task.warp);
  if (task.drops && task.drops[0]) commands.push(`/bz ${cleanName(task.drops[0].itemName)}`);

  const links = [];
  if (task.wikiUrl) links.push({ label: `${task.name} Wiki Guide`, url: task.wikiUrl });
  if (task.whereWikiUrl && task.whereWikiUrl !== task.wikiUrl) {
    links.push({ label: `${task.where || task.island} Zone Wiki`, url: task.whereWikiUrl });
  }
  links.push({ label: 'SkyCofl Task Telemetry', url: `https://sky.coflnet.com/tasks/${encodeURIComponent(task.slug)}` });

  const risks = [];
  if (!task.available && task.availabilityNote) {
    risks.push(`EVENT-GATED: ${task.availabilityNote}`);
  }
  if (reqs.length > 0) {
    risks.push(`Hard Requirements: ${reqs.join(' · ')}`);
  }
  risks.push(
    `Community telemetry: ${task.contributors || 0} tracked players across ${(task.communityTrackedHours || 0).toFixed(1)}h; actual coins/hr scales with your gear, Fortune/Wisdom/Magic Find, and route efficiency.`
  );

  return {
    methodTitle: `${task.category} Active Money-Making Method`,
    difficulty: reqs.length > 0 ? reqs.slice(0, 2).join(' · ') : 'Active Gameplay',
    location: `${task.where || task.island || 'SkyBlock'}${task.warp ? ` (${task.warp})` : ''}`,
    commands,
    steps: steps.length > 0 ? steps : [task.description || `Farm ${task.name} and sell drops on Bazaar/AH.`],
    risks,
    links
  };
}

export function buildMinionPlaybook(minion, slots = 25) {
  const products = (minion.productTags || []).join(', ');
  return {
    methodTitle: 'Passive Island Minion Farm',
    difficulty: '100% Passive · Earns While Offline',
    location: 'Private Island (/is) + MinionAH / Craft',
    commands: ['/is', `/bz ${minion.productTags?.[0] || ''}`.trim()],
    steps: [
      `Acquire Tier ${minion.tier} ${minion.name}s (craft from collections or trade on minionah.com). Single-minion setup cost ≈ ${formatCoins(minion.setupCost)} coins.`,
      `Equip optimal upgrades: Super Compactor 3000 (prevents filling in ${minion.hoursToFill}h), Enchanted Lava Bucket / Plasma Bucket fuel, and Diamond Spreading or Corrupt Soil + Enchanted Hopper (for NPC-stable setups).`,
      `Place across all ${slots} unlocked minion slots on your Private Island (/is). At 1 minion = ${formatCoins(minion.coinsPerDay)}/day, ${slots} slots yield ≈ ${formatCoins(minion.coinsPerDay * slots)}/day (${formatCoins((minion.coinsPerDay * slots) / 24)}/hr) passively!`,
      `Harvest before storage fills (${minion.hoursToFill}h) and sell ${products || 'products'} via Bazaar Sell Offers. Estimated payback time: ${minion.paybackDays} days.`
    ],
    risks: [
      'Bazaar-dependent minions fluctuate heavily when metas shift; compare payback days carefully before investing hundreds of millions.',
      'For zero-maintenance AFK income, Slime/Sheep minions with Corrupt Soil + Enchanted Hopper generate stable NPC coins without Bazaar risk.'
    ],
    links: [
      { label: 'Minions Wiki Guide', url: `${WIKI_BASE}Minions` },
      { label: 'MinionAH Marketplace', url: 'https://minionah.com/' },
      { label: 'HyMinions Calculator', url: 'https://hyminions.herokuapp.com/' }
    ]
  };
}
