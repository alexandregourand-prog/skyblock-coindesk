/**
 * Exhaustive catalog of Hypixel SkyBlock economic APIs, open data repositories,
 * market trackers, flipping platforms, specialized calculators, and wikis.
 * Verified December 2026.
 */

export const SKYBLOCK_SOURCES = [
  // === TIER 1: PRIMARY LIVE APIs (INTEGRATED IN REAL TIME) ===
  {
    id: 'hypixel-bazaar',
    name: 'Hypixel Public API v2 — Bazaar',
    category: 'Official API',
    url: 'https://api.hypixel.net/v2/skyblock/bazaar',
    docsUrl: 'https://api.hypixel.net/',
    integrated: true,
    refreshCadence: '12s poll (upstream ~10-20s)',
    authRequired: 'None',
    cors: true,
    status: 'active',
    description:
      'Authoritative live order-book snapshot of all 2,260+ Bazaar products: top 30 buy orders, top 30 sell offers, instant buy/sell prices, order counts, and 7-day moving volume.',
    usedFor: ['Bazaar Spread Flips', 'Reverse NPC Arbitrage', 'Live Re-pricing of Crafts/Forge/Tasks/Bits']
  },
  {
    id: 'hypixel-items',
    name: 'Hypixel Public API v2 — SkyBlock Items',
    category: 'Official API',
    url: 'https://api.hypixel.net/v2/resources/skyblock/items',
    docsUrl: 'https://api.hypixel.net/',
    integrated: true,
    refreshCadence: '30m poll (static catalog)',
    authRequired: 'None',
    cors: true,
    status: 'active',
    description:
      'Complete metadata for 5,960+ SkyBlock items including 2,435 authoritative NPC sell prices (npc_sell_price), rarity tiers, categories, stats, and soulbound flags.',
    usedFor: ['Reverse NPC Arbitrage', 'Item Metadata & Rarity Tiers']
  },
  {
    id: 'hypixel-election',
    name: 'Hypixel Public API v2 — Election & Mayor',
    category: 'Official API',
    url: 'https://api.hypixel.net/v2/resources/skyblock/election',
    docsUrl: 'https://api.hypixel.net/',
    integrated: true,
    refreshCadence: '3m poll',
    authRequired: 'None',
    cors: true,
    status: 'active',
    description:
      'Live active Mayor, Minister, active perks, and current election candidates. Drives automatic adjustments for Cole (Molten Forge -25%, Mining Fiesta), Derpy (2x BZ tax, AH closed), Diaz (10x NPC buy limit), Diana, Finnegan, Marina, and Paul.',
    usedFor: ['Dynamic Tax/Forge Adjustments', 'Active Event Alerts']
  },
  {
    id: 'hypixel-auctions-ended',
    name: 'Hypixel Public API v2 — Ended Auctions & Active AH',
    category: 'Official API',
    url: 'https://api.hypixel.net/v2/skyblock/auctions_ended',
    docsUrl: 'https://api.hypixel.net/',
    integrated: true,
    refreshCadence: '30s poll (upstream ~60s)',
    authRequired: 'None',
    cors: true,
    status: 'active',
    description:
      'Realized Auction House sales over the last 60 seconds (both BIN and bids) plus paginated active auctions (/v2/skyblock/auctions?page=N) across ~46,000+ live listings.',
    usedFor: ['Live AH Sales Tape', 'Realized Sale Verification']
  },
  {
    id: 'hypixel-firesales',
    name: 'Hypixel Public API v2 — Fire Sales',
    category: 'Official API',
    url: 'https://api.hypixel.net/v2/skyblock/firesales',
    docsUrl: 'https://api.hypixel.net/',
    integrated: true,
    refreshCadence: '3m poll',
    authRequired: 'None',
    cors: true,
    status: 'active',
    description:
      'Active and upcoming SkyBlock Gems Fire Sales (limited cosmetic skins & items) that routinely create temporary market liquidity spikes.',
    usedFor: ['Fire Sale Event Alerts']
  },
  {
    id: 'skycofl-api',
    name: 'SkyCofl / Coflnet REST API & Historical DB',
    category: 'Analytics API & Tracker',
    url: 'https://sky.coflnet.com/',
    docsUrl: 'https://sky.coflnet.com/api/index.html',
    integrated: true,
    refreshCadence: '12s–180s multi-tier poll',
    authRequired: 'Free tier (None) / Premium+ for gated endpoints',
    cors: false,
    status: 'active',
    description:
      'Largest SkyBlock economic database (800M+ archived auctions, full Bazaar history since day 2). Powers spread flips with manipulation detection, Craft/Forge/Kat/NPC/Book/Fusion/Copper flips, 209 active gameplay task estimates with steps, Minion rankings, 24h/7d/30d price movers, and 1H/24H charts.',
    usedFor: ['Manipulation Detection', 'Craft/Forge/Kat/NPC/Fusion/Books/Copper Flips', '209 Active Gameplay Tasks', 'Minions', '1H/24H Price History']
  },

  // === TIER 2: OPEN COMMUNITY DATA REPOSITORIES (INTEGRATED) ===
  {
    id: 'neu-repo',
    name: 'NotEnoughUpdates-REPO (NEU Item & Recipe DB)',
    category: 'Open Data Repository',
    url: 'https://github.com/NotEnoughUpdates/NotEnoughUpdates-REPO',
    docsUrl: 'https://github.com/NotEnoughUpdates/NotEnoughUpdates-REPO',
    integrated: true,
    refreshCadence: '30m poll (GitHub raw)',
    authRequired: 'None',
    cors: true,
    status: 'active',
    description:
      'Community-maintained MIT-licensed database of 8,000+ SkyBlock items, 3x3 crafting recipes, Forge recipes, Kat upgrades, Elizabeth Bit Shop (44 items), SkyMart Copper Shop (69 items), Essence Shops (11 types), and NPC shops.',
    usedFor: ['Bits-to-Coins Calculator', 'SkyMart Copper-to-Coins Valuation']
  },
  {
    id: 'skyhanni-repo',
    name: 'SkyHanni-REPO (Constants & Game Tables)',
    category: 'Open Data Repository',
    url: 'https://github.com/hannibal002/SkyHanni-REPO',
    docsUrl: 'https://github.com/hannibal002/SkyHanni-REPO',
    integrated: true,
    refreshCadence: '30m poll (GitHub raw)',
    authRequired: 'None',
    cors: true,
    status: 'active',
    description:
      'Maintained game constants repository powering SkyHanni: FameRank bit multipliers, Garden/Mining/Slayer/Dungeon/Diana/Rift profit items, Minion drops, and warp data.',
    usedFor: ['Fame Rank Booster Cookie Bit Multipliers']
  },
  {
    id: 'skyhelper-prices',
    name: 'SkyHelperBot Prices JSON',
    category: 'Open Data Repository',
    url: 'https://github.com/SkyHelperBot/Prices',
    docsUrl: 'https://raw.githubusercontent.com/SkyHelperBot/Prices/main/prices.json',
    integrated: true,
    refreshCadence: '10m poll (GitHub raw)',
    authRequired: 'None',
    cors: true,
    status: 'active',
    description:
      'Auto-updated unified JSON mapping 14,900+ SkyBlock item IDs (including enchanted books, pet tiers, skins, and AH items) to current lowest-BIN and Bazaar prices.',
    usedFor: ['AH Lowest-BIN Fallback & Cross-Validation']
  },

  // === TIER 3: EXTERNAL ECONOMIC WEBSITES & TRACKERS (VERIFIED) ===
  {
    id: 'skyblock-finance',
    name: 'Skyblock Finance',
    category: 'Bazaar Tracker',
    url: 'https://skyblock.finance/',
    docsUrl: 'https://skyblock.finance/indices',
    integrated: false,
    refreshCadence: 'Live web charts',
    authRequired: 'None',
    cors: false,
    status: 'active',
    description:
      'Modern financial-grade Bazaar tracker featuring candlestick/historical charts, order-book analytics, newly added Bazaar items feed, and sector Market Indices (Mining Index, Flawless/Perfect Gemstones, Precursor Apparatus).',
    usedFor: ['Deep Charting & Sector Market Indices (linked from items)']
  },
  {
    id: 'skyblock-bz',
    name: 'Skyblock.bz',
    category: 'Flipping Platform',
    url: 'https://skyblock.bz/',
    docsUrl: 'https://skyblock.bz/',
    integrated: false,
    refreshCadence: 'Real-time (Coflnet backend)',
    authRequired: 'None (free tier)',
    cors: true,
    status: 'active',
    description:
      'Dedicated Bazaar flipping web tool providing margin/spread rankings, volume filtering, tax-adjusted flips, and quick order comparison.',
    usedFor: ['Reference Bazaar Flipper']
  },
  {
    id: 'bazaartracker',
    name: 'BazaarTracker',
    category: 'Bazaar Tracker',
    url: 'https://bazaartracker.com/',
    docsUrl: 'https://bazaartracker.com/',
    integrated: false,
    refreshCadence: 'Real-time',
    authRequired: 'None',
    cors: true,
    status: 'active',
    description:
      'Long-running Bazaar price history, NPC-to-Bazaar flip lists, and product margin explorer.',
    usedFor: ['Reference Bazaar & NPC Tracker']
  },
  {
    id: 'notenoughcoins',
    name: 'NotEnoughCoins (NEC)',
    category: 'Flipping Platform',
    url: 'https://notenoughcoins.net/',
    docsUrl: 'https://notenoughcoins.net/guides',
    integrated: false,
    refreshCadence: 'Real-time',
    authRequired: 'Freemium / Paid dashboard',
    cors: true,
    status: 'active',
    description:
      'Modifier-aware AH sniper, Bazaar flipper, Craft & Forge optimizer with compactor/converter math, plus 2026 money-making workflow guides.',
    usedFor: ['Reference AH Sniper & Flipping Guides']
  },
  {
    id: 'skykings',
    name: 'SkyKings Tools & Developer API',
    category: 'Multi-Tool & API',
    url: 'https://skykings.net/tools',
    docsUrl: 'https://skykings.net/api/docs',
    integrated: false,
    refreshCadence: 'Real-time (API key via Discord)',
    authRequired: 'Free API key (Discord login)',
    cors: false,
    status: 'active',
    description:
      '37 free SkyBlock economic tools: Bazaar flips, Forge flips, Kat flips, Book flips, Inflation tracker, Mayor history, Magical Power/Mining Speed calculators, and a free developer API.',
    usedFor: ['Inflation Tracking & Supplemental Calculators']
  },
  {
    id: 'skyshards',
    name: 'SkyShards',
    category: 'Specialized Optimizer',
    url: 'https://skyshards.com/',
    docsUrl: 'https://skyshards.com/',
    integrated: false,
    refreshCadence: 'Live Bazaar pricing',
    authRequired: 'None',
    cors: true,
    status: 'active',
    description:
      'Cost-optimal Attribute Shard fusion path solver computing cheapest multi-step fusion trees and fusion arbitrage profits from live Bazaar shard prices.',
    usedFor: ['Multi-Step Attribute Shard Fusion Optimization (linked from Fusion tab)']
  },
  {
    id: 'skyblocktools-dev',
    name: 'SkyblockTools.dev',
    category: 'Multi-Tool & Calculators',
    url: 'https://skyblocktools.dev/',
    docsUrl: 'https://skyblocktools.dev/',
    integrated: false,
    refreshCadence: 'Live',
    authRequired: 'None',
    cors: false,
    status: 'active',
    description:
      'All-around calculators for Bazaar flipping, Craft profits, RNGesus drop chances, Alchemy/Skill XP cost-per-XP, and Enchanting calculators.',
    usedFor: ['Skill XP Cost & Drop Chance Modeling']
  },
  {
    id: 'skyblock-tools',
    name: 'SkyBlock.tools',
    category: 'Election & Economy Tracker',
    url: 'https://skyblock.tools/',
    docsUrl: 'https://skyblock.tools/',
    integrated: false,
    refreshCadence: 'Live',
    authRequired: 'None',
    cors: false,
    status: 'active',
    description:
      'Clean live SkyBlock election, mayor perk tracker, and utility overview.',
    usedFor: ['Election & Mayor Reference']
  },
  {
    id: 'skytools-app',
    name: 'SkyTools.app',
    category: 'Budget-First Flipper',
    url: 'https://www.skytools.app/',
    docsUrl: 'https://www.skytools.app/',
    integrated: false,
    refreshCadence: 'Live',
    authRequired: 'None',
    cors: false,
    status: 'active',
    description:
      'Budget-first Hypixel SkyBlock economic calculators and tax/margin educational guides.',
    usedFor: ['Budget Flip Planning']
  },
  {
    id: 'skyblockopedia',
    name: 'Skyblockopedia',
    category: 'Guides & Calculators',
    url: 'https://skyblockopedia.com/',
    docsUrl: 'https://skyblockopedia.com/',
    integrated: false,
    refreshCadence: 'Periodic',
    authRequired: 'None',
    cors: false,
    status: 'active',
    description:
      'Up-to-date 2026 guides covering Bazaar tax formulas, break-even margins, and money-making mechanics.',
    usedFor: ['Tax & Mechanic Reference']
  },
  {
    id: 'minionah',
    name: 'MinionAH',
    category: 'Minion Marketplace',
    url: 'https://minionah.com/',
    docsUrl: 'https://minionah.com/',
    integrated: false,
    refreshCadence: 'Live player listings',
    authRequired: 'None to browse',
    cors: false,
    status: 'active',
    description:
      'Dedicated peer-to-peer marketplace for buying and selling SkyBlock Minions (since minions cannot be listed on the in-game Auction House).',
    usedFor: ['Minion Setup Pricing & Trading']
  },
  {
    id: 'hyminions',
    name: 'HyMinions',
    category: 'Minion Calculator',
    url: 'https://hyminions.herokuapp.com/',
    docsUrl: 'https://hyminions.herokuapp.com/info/minions',
    integrated: false,
    refreshCadence: 'Live Bazaar API',
    authRequired: 'None',
    cors: false,
    status: 'active',
    description:
      'Customizable Minion Profit Calculator comparing NPC vs Bazaar sell prices, Diamond Spreading, Super Compactor 3000, fuel tiers, and craft costs.',
    usedFor: ['Detailed Minion Upgrade Simulation']
  },
  {
    id: 'eliteskyblock',
    name: 'EliteSkyBlock (formerly EliteBot.dev)',
    category: 'Farming & Garden Economy',
    url: 'https://eliteskyblock.com/',
    docsUrl: 'https://eliteskyblock.com/',
    integrated: false,
    refreshCadence: 'Live',
    authRequired: 'None',
    cors: false,
    status: 'active',
    description:
      'Premier Garden & Farming analytics platform tracking Farming Weight, Jacob Contest medal brackets, crop rates, and farming setup optimization.',
    usedFor: ['Garden & Jacob Contest Optimization']
  },
  {
    id: 'skylayouts',
    name: 'SkyLayouts',
    category: 'Garden & Greenhouse Optimizer',
    url: 'https://skylayouts.io/',
    docsUrl: 'https://skylayouts.io/',
    integrated: false,
    refreshCadence: 'Static/Interactive',
    authRequired: 'None',
    cors: false,
    status: 'active',
    description:
      'Interactive Garden & Greenhouse layout planner for maximizing passive crop/mutation yields and Copper/hr.',
    usedFor: ['Greenhouse & Garden Passive Profit Layouts']
  },
  {
    id: 'skycrypt',
    name: 'SkyCrypt',
    category: 'Profile & Networth Viewer',
    url: 'https://sky.shiiyu.moe/',
    docsUrl: 'https://sky.shiiyu.moe/',
    integrated: false,
    refreshCadence: 'On-demand Hypixel API',
    authRequired: 'None',
    cors: false,
    status: 'active',
    description:
      'Open-source SkyBlock profile, inventory, collections, skills, slayers, dungeons, and networth analyzer.',
    usedFor: ['Checking Skill/Collection/HotM Requirements']
  },

  // === TIER 4: WIKIS & LEGACY / DEPRECATED SOURCES ===
  {
    id: 'mc-wiki',
    name: 'Hypixel SkyBlock Minecraft Wiki (Active Community Wiki)',
    category: 'Wiki & Execution Guides',
    url: 'https://hypixelskyblock.minecraft.wiki/',
    docsUrl: 'https://hypixelskyblock.minecraft.wiki/api.php',
    integrated: true,
    refreshCadence: 'MediaWiki API / Direct Links',
    authRequired: 'None',
    cors: true,
    status: 'active',
    description:
      'Active community-maintained Hypixel SkyBlock Wiki (replaced both the official wiki after July 2026 end-of-support and the discontinued Fandom wiki). Source of verified item, NPC, Forge, Kat, Kuudra, and zone guides.',
    usedFor: ['Execution Playbook Wiki Links & Mechanics']
  },
  {
    id: 'official-wiki-legacy',
    name: 'Official Hypixel SkyBlock Wiki (Archive)',
    category: 'Wiki (Archived)',
    url: 'https://wiki.hypixel.net/Main_Page',
    docsUrl: 'https://wiki.hypixel.net/',
    integrated: false,
    refreshCadence: 'Archived (EOS July 2026)',
    authRequired: 'None',
    cors: false,
    status: 'archived',
    description:
      'Former Hypixel-hosted wiki; official maintenance ended July 22, 2026. Still online for older baseline mechanics reference.',
    usedFor: ['Legacy Reference Only']
  },
  {
    id: 'moulberry-legacy',
    name: 'Moulberry Bulk API (moulberry.codes)',
    category: 'Legacy Price API',
    url: 'https://moulberry.codes/lowestbin.json',
    docsUrl: 'https://moulberry.codes/',
    integrated: false,
    refreshCadence: 'Offline (HTTP 525 SSL error Dec 2026)',
    authRequired: 'None',
    cors: false,
    status: 'offline',
    description:
      'Historic lowestbin.json / auctions_ended.json mirror originally created for NEU. Currently unreachable (SSL 525); superseded by Coflnet /api/prices/neu and SkyHelperBot/Prices.',
    usedFor: ['Replaced by SkyCofl NEU Prices & SkyHelperBot']
  },
  {
    id: 'hyauctions-legacy',
    name: 'HyAuctions (auctions.craftlink.xyz)',
    category: 'Legacy AH Tracker',
    url: 'https://auctions.craftlink.xyz/',
    docsUrl: 'https://auctions.craftlink.xyz/',
    integrated: false,
    refreshCadence: 'Offline (DNS unresolved Dec 2026)',
    authRequired: 'None',
    cors: false,
    status: 'offline',
    description:
      'Classic SkyBlock Auction House browser and flipper; domain no longer resolves. Superseded by SkyCofl (sky.coflnet.com).',
    usedFor: ['Replaced by SkyCofl']
  }
];
