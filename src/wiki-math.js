// =============================================================================
// POST-0.27.3 / 0.28 WIKI MATHEMATICAL DROP TABLES & MAGIC FIND ENGINE
// =============================================================================
// Implements Hypixel SkyBlock 0.27.3 (Nov 17, 2026) Magic Find Rework +
// SkyBlock 0.28 (Dec 8, 2026) T5 Wolf Slayer & Pet Luck -> Pet Growth Revamp:
//   - Magic Find hard cap reduced 900 -> 500
//   - Magic Find now affects ALL mob/slayer/fishing drops (not just <5%)
//   - Magic Find behaves like a Fortune stat: overflow past 100% grants
//     guaranteed extra drops + fractional chance at next multiple:
//         E[qty] = q0 * p0 * (1 + min(500, MF) / 100)
//   - All overworld Slayers use unified independent-roll tables where every
//     drop rolls independently per kill (including Boss tokens & Shards)
//   - Slayer Fragments (0.28 Packmaster Attribute) are NOT affected by MF
//   - Looting reworked to grant flat Magic Find (up to +25 MF)
//   - Slayer levels grant Slayer-specific MF (+1 at Lv 1-8, +2 at Lv 9 = +10 MF)
//   - Pet Luck replaced with Pet Growth (+1% Pet XP per point); pet drops now
//     drop as COMMON at unified boosted rates & scale solely with Magic Find
//   - Dungeon & Kuudra reward chests are NOT affected by Magic Find (only
//     Catacombs mob drops like Ice Spray Wand / Watcher fragments scale w/ MF)
// =============================================================================

export const MAGIC_FIND_CONFIG = {
  version: '0.27.3 / 0.28',
  cap: 500,
  defaultMf: 175,
  communityBaselineMf: 165,
  lootingDefault: 25, // Looting V/VII (+25 MF post-0.27.3)
  slayerLevel9Bonus: 10, // +1 MF at Lv 1-8, +2 MF at Lv 9
  presets: [
    { key: 'early', mf: 95, label: 'Early (95 MF)', desc: 'God Pot + Cookie + Starter Bestiary/Combat' },
    { key: 'mid', mf: 175, label: 'Mid-Late (175 MF)', desc: 'Combat 50 + Looting V (+25) + Solid Bestiary' },
    { key: 'endgame', mf: 255, label: 'Endgame (255 MF)', desc: 'Combat 60 + High Bestiary + Enrichments + Looting V' },
    { key: 'hypermax', mf: 350, label: 'Hypermax (350 MF)', desc: 'Max Permanent MF + Bestiary 100 + Event Buffs' },
    { key: 'cap', mf: 500, label: 'Hard Cap (500 MF)', desc: '0.27.3 Stat Hard Cap (500 MF)' }
  ]
};

/**
 * Computes effective post-0.27.3 Magic Find multiplier (1 + min(500, mf)/100).
 * Under 0.27.3 Fortune-style drop mechanics, expected quantity scales strictly
 * linearly with (1 + MF/100) for all drop probabilities p0 in (0, 1].
 */
export function calcMagicFindMult(mf = MAGIC_FIND_CONFIG.defaultMf) {
  const clamped = Math.max(0, Math.min(MAGIC_FIND_CONFIG.cap, Number(mf) || 0));
  return 1 + clamped / 100;
}

/**
 * Determines whether a task's drops are affected by Magic Find under 0.27.3/0.28.
 */
export function classifyMagicFindEligibility(task) {
  const slug = (task.slug || '').toLowerCase();
  const cat = task.category || '';
  const name = (task.name || '').toLowerCase();

  if (cat === 'Kuudra' || slug.startsWith('kuudra-')) {
    return {
      affected: false,
      isSlayer: false,
      communityBaselineMf: MAGIC_FIND_CONFIG.communityBaselineMf,
      note: 'Kuudra reward chests are NOT affected by Magic Find.'
    };
  }
  if (cat === 'Dungeon' || /^(f|m)[1-7]$/.test(slug)) {
    return {
      affected: false,
      isSlayer: false,
      hasMobDropSubpool: true,
      communityBaselineMf: MAGIC_FIND_CONFIG.communityBaselineMf,
      note: 'Dungeon reward chests are NOT affected by Magic Find (only minor Catacombs mob drops like Ice Spray Wand / Watcher Giants scale with MF).'
    };
  }
  if (cat === 'Slayer' || /slayer|voidgloom|demonlord|sven|revenant|tarantula|vampire/.test(slug)) {
    const isVamp = /vamp|bloodfiend|rift/.test(slug + ' ' + name);
    return {
      affected: true,
      isSlayer: true,
      isRiftSlayer: isVamp,
      slayerBonusMf: isVamp ? 6 : MAGIC_FIND_CONFIG.slayerLevel9Bonus,
      communityBaselineMf: isVamp ? 50 : MAGIC_FIND_CONFIG.communityBaselineMf,
      note: isVamp
        ? 'Riftstalker Bloodfiend uses unified mob table post-0.27.3 (+6 Rift Slayer MF at Lv.5).'
        : '0.27.3 Unified Slayer Table: ALL boss drops (incl. Boss tokens, 100% drops & Shards) roll independently and scale Fortune-style by (1 + MF/100), plus +10 Slayer-specific MF at Lv.9 (0.28 Slayer Fragments from Packmaster attribute are NOT affected by MF).'
    };
  }
  if (cat === 'Fishing' || /fishing|worm|jawbus|bayou|atoll/.test(slug)) {
    return {
      affected: true,
      isSlayer: false,
      communityBaselineMf: MAGIC_FIND_CONFIG.communityBaselineMf,
      note: '0.27.3 Sea Creature Drops: ALL mob drops scale Fortune-style by (1 + MF/100); Lootshare uses YOUR own Magic Find.'
    };
  }
  if (cat === 'Combat' || cat === 'Mob Farming' || /ghost|automaton|zealot|scatha|arachne|duke|ashfang|magma|dragon|guardian|walker|yog|bal|diana|myth/.test(slug)) {
    return {
      affected: true,
      isSlayer: false,
      communityBaselineMf: MAGIC_FIND_CONFIG.communityBaselineMf,
      note: '0.27.3 Mob Drops: ALL drops (incl. 100% drops & 0.28 Common Pet drops) scale Fortune-style by (1 + MF/100).'
    };
  }
  if (cat === 'Shard Hunting') {
    return {
      affected: false,
      isSlayer: false,
      communityBaselineMf: MAGIC_FIND_CONFIG.communityBaselineMf,
      note: 'Attribute Shard captures scale with Hunter Fortune (HF), not Magic Find (secondary mob drops like Sorrow/Plasma on Ghosts do scale with MF).'
    };
  }
  return {
    affected: false,
    isSlayer: false,
    communityBaselineMf: MAGIC_FIND_CONFIG.communityBaselineMf,
    note: `${cat || 'Gathering'} scales with Fortune / Sweep / Pet Growth (0.28) rather than Magic Find.`
  };
}

// =============================================================================
// OFFICIAL WIKI & PATCH 0.27.3 / 0.28 MATHEMATICAL DROP TABLES
// =============================================================================

export const WIKI_DROP_TABLES = {
  // ---------------------------------------------------------------------------
  // 1. SLAYERS (POST-0.27.3 UNIFIED TABLES + 0.28 SVEN T5 & SLAYER FRAGMENTS)
  // ---------------------------------------------------------------------------
  'sven-slayer': {
    label: 'Sven Packmaster T5 (Packmaster Soul)',
    sourceNote: 'SkyBlock 0.28 T5 Wolf Slayer + 0.27.3 Magic Find Rework (Unified Independent Table)',
    unitName: 'boss',
    unitLabel: 'bosses/hr',
    mfAffected: true,
    isSlayer: true,
    questFee: 100_000,
    slayerXpPerBoss: 1500,
    theoreticalRates: { perm: 72, pf: 48, chill: 30 },
    drops: [
      { tag: 'WOLF_TOOTH', name: 'Wolf Tooth', qty: 64, prob: 1.0, note: '100% Boss Token (scales w/ MF post-0.27.3)' },
      { tag: 'GOLDEN_TOOTH', name: 'Golden Tooth', qty: 1, prob: 0.10 },
      { tag: 'HAMSTER_WHEEL', name: 'Hamster Wheel', qty: 4, prob: 0.05, note: '0.27.3 RC2: 5% base' },
      { tag: 'SHARD_PACKMASTER', name: 'Packmaster Shard', qty: 1, prob: 0.01, note: 'Lv.7 unlock (scales w/ MF)' },
      { tag: 'SHARD_PARAGON', name: 'Paragon Shard', qty: 1, prob: 0.002, note: '0.27.3: affected by MF' },
      { tag: 'SLAYENT_RING', name: "Slayen't Ring", qty: 1, prob: 0.0015 },
      { tag: 'EVER_REGENERATING_HEART', name: 'Ever-Regenerating Heart', qty: 1, prob: 0.0015 },
      { tag: 'OVERFLUX_CAPACITOR', name: 'Overflux Capacitor', qty: 1, prob: 0.001 },
      { tag: 'BOWL_OF_FRESH_AIR', name: 'Bowl of Fresh Air', qty: 1, prob: 0.001 },
      { tag: 'NATURE_SPIRIT', name: 'Nature Spirit', qty: 1, prob: 0.00075 },
      { tag: 'POINTY_EYE', name: 'Pointy Eye', qty: 1, prob: 0.00075 },
      { tag: 'SOUL_OF_THE_OMEGA', name: 'Soul of the Omega', qty: 1, prob: 0.0003 },
      { tag: 'PLASMA_NUCLEUS', name: 'Plasma Nucleus', qty: 1, prob: 0.0002, note: '0.28: moved from Darker Auction' },
      { tag: 'DYE_CELESTE', name: 'Celeste Dye', qty: 1, prob: 0.00001, note: '1/100,000 T5 rate' }
    ]
  },

  'blaze-slayer': {
    label: 'Inferno Demonlord T4 (Blaze Slayer)',
    sourceNote: 'SkyBlock 0.27.3 RC2 Unified Table + 0.28 Inferno Fragments (Non-MF Attribute) + 0.24.5 Demonlord Shards',
    unitName: 'boss',
    unitLabel: 'bosses/hr',
    mfAffected: true,
    isSlayer: true,
    questFee: 150_000,
    slayerXpPerBoss: 500,
    theoreticalRates: { perm: 52, pf: 35, chill: 21 },
    drops: [
      { tag: 'DERELICT_ASHE', name: 'Derelict Ashe', qty: 80, prob: 1.0, note: '0.27.3 RC2: 64-96x (avg 80) Boss Token' },
      { tag: 'INFERNO_FRAGMENT', name: 'Inferno Fragment (0.28 Minibosses)', qty: 1, prob: 0.095, mfAffected: false, note: '0.28 Packmaster Attribute — NOT affected by MF' },
      { tag: 'ENCHANTED_BLAZE_POWDER', name: 'Enchanted Blaze Powder', qty: 28, prob: 0.05, note: '0.27.3 RC2: 5% base' },
      { tag: 'ARROW_BUNDLE_MAGMA', name: 'Bundle of Magma Arrows', qty: 1, prob: 0.05, note: '0.27.3 RC2: 5% base' },
      { tag: 'MANA_DISINTEGRATOR', name: 'Mana Disintegrator', qty: 1, prob: 0.0356 },
      { tag: 'SCORCHED_BOOKS', name: 'Scorched Books', qty: 1, prob: 0.0203 },
      { tag: 'KELVIN_INVERTER', name: 'Kelvin Inverter', qty: 1, prob: 0.025, note: '0.27.3 RC2: 2.5% base' },
      { tag: 'BLAZE_ROD_DISTILLATE', name: 'Blaze Rod Distillate', qty: 20, prob: 0.0457 },
      { tag: 'GLOWSTONE_DUST_DISTILLATE', name: 'Glowstone Distillate', qty: 20, prob: 0.0457 },
      { tag: 'MAGMA_CREAM_DISTILLATE', name: 'Magma Cream Distillate', qty: 20, prob: 0.0457 },
      { tag: 'NETHER_STALK_DISTILLATE', name: 'Nether Wart Distillate', qty: 20, prob: 0.0457 },
      { tag: 'CRUDE_GABAGOOL_DISTILLATE', name: 'Gabagool Distillate', qty: 20, prob: 0.0254 },
      { tag: 'SCORCHED_POWER_CRYSTAL', name: 'Scorched Power Crystal', qty: 1, prob: 0.0305 },
      { tag: 'FLAWED_OPAL_GEM', name: 'Flawed Opal Gemstone', qty: 320, prob: 0.0279 },
      { tag: 'SHARD_BURNINGSOUL', name: 'Demonlord Shard', qty: 4, prob: 0.02, note: '0.27.3 RC2: 4x @ 2%' },
      { tag: 'ENCHANTMENT_ULTIMATE_REITERATE_1', name: 'Duplex I', qty: 1, prob: 0.0179 },
      { tag: 'ENCHANTMENT_FIRE_ASPECT_3', name: 'Fire Aspect III', qty: 1, prob: 0.0127 },
      { tag: 'ARCHFIEND_DICE', name: 'Archfiend Dice', qty: 1, prob: 0.01, note: '0.27.3 RC2: 1% base' },
      { tag: 'HIGH_CLASS_ARCHFIEND_DICE', name: 'High Class Archfiend Dice', qty: 1, prob: 0.0025 },
      { tag: 'WILSON_ENGINEERING_PLANS', name: "Wilson's Engineering Plans", qty: 1, prob: 0.0009 },
      { tag: 'SUBZERO_INVERTER', name: 'Subzero Inverter', qty: 1, prob: 0.0009 },
      { tag: 'DYE_FLAME', name: 'Flame Dye', qty: 1, prob: 0.000004, note: '0.27.3: 1/250,000' }
    ]
  },

  't4-voidglooms': {
    label: 'Voidgloom Seraph T4 (Enderman Slayer)',
    sourceNote: 'SkyBlock 0.27.3 RC2 Unified Table (Judgement Core 0.075%, Endstone Idol, 0.28 Voidgloom Fragments)',
    unitName: 'boss',
    unitLabel: 'bosses/hr',
    mfAffected: true,
    isSlayer: true,
    questFee: 50_000,
    slayerXpPerBoss: 500,
    theoreticalRates: { perm: 72, pf: 45, chill: 26 },
    drops: [
      { tag: 'NULL_SPHERE', name: 'Null Sphere', qty: 130, prob: 1.0, note: '105-155x Boss Token (scales w/ MF)' },
      { tag: 'VOIDGLOOM_FRAGMENT', name: 'Voidgloom Fragment (0.28 Minibosses)', qty: 1, prob: 0.022, mfAffected: false, note: '0.28 Packmaster Attribute — NOT affected by MF' },
      { tag: 'TWILIGHT_ARROW_POISON', name: 'Twilight Arrow Poison', qty: 62, prob: 0.05, note: '0.27.3 RC2: 5% base' },
      { tag: 'NULL_ATOM', name: 'Null Atom', qty: 1, prob: 0.05 },
      { tag: 'ENCHANTMENT_MANA_STEAL_1', name: 'Mana Steal I', qty: 1, prob: 0.0423 },
      { tag: 'TRANSMISSION_TUNER', name: 'Transmission Tuner', qty: 1, prob: 0.0211 },
      { tag: 'ENCHANTMENT_SMARTY_PANTS_1', name: 'Smarty Pants I', qty: 1, prob: 0.0176 },
      { tag: 'HAZMAT_ENDERMAN', name: 'Hazmat Enderman', qty: 1, prob: 0.0155 },
      { tag: 'SUMMONING_EYE', name: 'Summoning Eye', qty: 1, prob: 0.0056 },
      { tag: 'SINFUL_DICE', name: 'Sinful Dice', qty: 1, prob: 0.0046 },
      { tag: 'ETHERWARP_MERGER', name: 'Etherwarp Merger', qty: 1, prob: 0.0042 },
      { tag: 'POCKET_ESPRESSO_MACHINE', name: 'Pocket Espresso Machine', qty: 1, prob: 0.0039 },
      { tag: 'HANDY_BLOOD_CHALICE', name: 'Handy Blood Chalice', qty: 1, prob: 0.0018 },
      { tag: 'JUDGEMENT_CORE', name: 'Judgement Core', qty: 1, prob: 0.00075, note: '0.27.3 RC2: 0.075% base' },
      { tag: 'EXCEEDINGLY_RARE_ENDER_ARTIFACT_UPGRADER', name: 'Ender Artifact Upgrader', qty: 1, prob: 0.0003 },
      { tag: 'ENDSTONE_IDOL', name: 'Endstone Idol (Ender Slayer VII)', qty: 1, prob: 0.00025 },
      { tag: 'DYE_BYZANTIUM', name: 'Byzantium Dye', qty: 1, prob: 0.000004, note: '0.27.3: 1/250,000' }
    ]
  },

  'tarantula-slayer': {
    label: 'Tarantula Broodfather T5 (Primordial)',
    sourceNote: 'SkyBlock 0.27.3 RC2 Unified Table + 0.28 Tarantula Fragments & Primordial Shards',
    unitName: 'boss',
    unitLabel: 'bosses/hr',
    mfAffected: true,
    isSlayer: true,
    questFee: 100_000,
    slayerXpPerBoss: 1500,
    theoreticalRates: { perm: 85, pf: 58, chill: 38 },
    drops: [
      { tag: 'TARANTULA_WEB', name: 'Tarantula Web', qty: 64, prob: 1.0, note: '100% Boss Token (scales w/ MF)' },
      { tag: 'TARANTULA_FRAGMENT', name: 'Tarantula Fragment (0.28 Minibosses)', qty: 1, prob: 0.018, mfAffected: false, note: '0.28 Packmaster Attribute — NOT affected by MF' },
      { tag: 'SHARD_PRIMORDIAL', name: 'Primordial Shard', qty: 1, prob: 0.012 },
      { tag: 'TOXIC_ARROW_POISON', name: 'Toxic Arrow Poison', qty: 64, prob: 0.05, note: '0.27.3 RC2: 5% base' },
      { tag: 'TARANTULA_SILK', name: 'Tarantula Silk', qty: 1, prob: 0.05, note: '0.27.3 RC2: 5% base' },
      { tag: 'SPIDER_CATALYST', name: 'Spider Catalyst', qty: 1, prob: 0.01, note: '0.27.3 RC2: 1% base' },
      { tag: 'TARANTULA_CATALYST', name: 'Tarantula Catalyst', qty: 1, prob: 0.0043 },
      { tag: 'FLY_SWATTER', name: 'Fly Swatter', qty: 1, prob: 0.0021 },
      { tag: 'TARANTULA_TALISMAN', name: 'Tarantula Talisman', qty: 1, prob: 0.0021 },
      { tag: 'VIAL_OF_VENOM', name: 'Vial of Venom', qty: 1, prob: 0.0014 },
      { tag: 'SHRIVELED_WASP', name: 'Shriveled Wasp', qty: 1, prob: 0.001 },
      { tag: 'DIGESTED_MOSQUITO', name: 'Digested Mosquito', qty: 1, prob: 0.0007 },
      { tag: 'ENSNARED_SNAIL', name: 'Ensnared Snail', qty: 1, prob: 0.0006 },
      { tag: 'PRIMORDIAL_EYE', name: 'Primordial Eye', qty: 1, prob: 0.00025 },
      { tag: 'DYE_BRICK_RED', name: 'Brick Red Dye', qty: 1, prob: 0.00001, note: '0.27.3: 1/100,000 T5' }
    ]
  },

  'revenant-slayer': {
    label: 'Revenant Horror T5 (Atoned Horror)',
    sourceNote: 'SkyBlock 0.27.3 Unified Table + 0.28 Revenant Fragments (Non-MF Attribute)',
    unitName: 'boss',
    unitLabel: 'bosses/hr',
    mfAffected: true,
    isSlayer: true,
    questFee: 100_000,
    slayerXpPerBoss: 1500,
    theoreticalRates: { perm: 95, pf: 68, chill: 45 },
    drops: [
      { tag: 'REVENANT_FLESH', name: 'Revenant Flesh', qty: 63.5, prob: 1.0, note: '100% Boss Token (scales w/ MF)' },
      { tag: 'REVENANT_FRAGMENT', name: 'Revenant Fragment (0.28 Minibosses)', qty: 1, prob: 0.016, mfAffected: false, note: '0.28 Packmaster Attribute — NOT affected by MF' },
      { tag: 'FOUL_FLESH', name: 'Foul Flesh', qty: 3.5, prob: 0.10 },
      { tag: 'REVENANT_VISCERA', name: 'Revenant Viscera', qty: 1.5, prob: 0.10 },
      { tag: 'SHARD_REVENANT', name: 'Revenant Shard', qty: 1, prob: 0.0136 },
      { tag: 'REVENANT_CATALYST', name: 'Revenant Catalyst', qty: 1, prob: 0.0086 },
      { tag: 'SHARD_PARAGON', name: 'Paragon Shard', qty: 1, prob: 0.002 },
      { tag: 'BEHEADED_HORROR', name: 'Beheaded Horror', qty: 1, prob: 0.0014 },
      { tag: 'SCYTHE_BLADE', name: 'Scythe Blade', qty: 1, prob: 0.001 },
      { tag: 'SHARD_OF_THE_SHREDDED', name: 'Shard of the Shredded', qty: 1, prob: 0.0006 },
      { tag: 'SEVERED_HAND', name: 'Severed Hand (Smite VII)', qty: 1, prob: 0.0005 },
      { tag: 'WARDEN_HEART', name: 'Warden Heart', qty: 1, prob: 0.00015 },
      { tag: 'DYE_MATCHA', name: 'Matcha Dye', qty: 1, prob: 0.00001, note: '0.27.3: 1/100,000 T5' }
    ]
  },

  // ---------------------------------------------------------------------------
  // 2. KUUDRA T1–T5 (OFFICIAL WIKI KUUDRA/LOOT + KUUDRA PET +20% ESSENCE + TENTACLES)
  // ---------------------------------------------------------------------------
  'kuudra-t5': {
    label: 'Kuudra Infernal (T5) Chest Table',
    sourceNote: 'Official Wiki Kuudra/Loot + Leg Kuudra Pet (+20% Essence) + Tentacles/Teeth + 0.27.3 Dye (Not MF-affected)',
    unitName: 'clear',
    unitLabel: 'clears/hr',
    mfAffected: false,
    isKuudra: true,
    theoreticalRates: { perm: 30, pf: 16, chill: 10 },
    drops: [
      { tag: 'ESSENCE_CRIMSON', name: 'Crimson Essence (Free+Paid+Pet+Salvage)', qty: 3450, prob: 1.0, note: '200 Free + 2,000 Paid + 20% Kuudra Pet + bonus rolls + armor salvage' },
      { tag: 'KUUDRA_TENTACLE', name: 'Kuudra Tentacle / Teeth Value', qty: 1, prob: 0.25, note: 'Boss tentacle & Kuudra Teeth conversion (~0.25/clear)' },
      { tag: 'SHARD_KRAKEN', name: 'Kraken Shard (Slot 5)', qty: 1.5, prob: 1.0, note: '50% 1x / 50% 2x guaranteed' },
      { tag: 'ENCHANTMENT_STRONG_MANA_5', name: 'Strong Mana V', qty: 1, prob: 0.0972 },
      { tag: 'ENCHANTMENT_MANA_VAMPIRE_5', name: 'Mana Vampire V', qty: 1, prob: 0.0972 },
      { tag: 'ENCHANTMENT_FEROCIOUS_MANA_5', name: 'Ferocious Mana V', qty: 1, prob: 0.0972 },
      { tag: 'ENCHANTMENT_HARDENED_MANA_5', name: 'Hardened Mana V', qty: 1, prob: 0.0972 },
      { tag: 'HEAVY_PEARL', name: 'Heavy Pearl (Slot 2)', qty: 3, prob: 0.0785, note: '3x @ 5.89% + 10x @ 0.59%' },
      { tag: 'SHARD_BEZAL', name: 'Bezal Shard', qty: 1, prob: 0.0993 },
      { tag: 'SHARD_MAGMA_SLUG', name: 'Magma Slug Shard', qty: 1, prob: 0.0916 },
      { tag: 'SHARD_KADA_KNIGHT', name: 'Kada Knight Shard', qty: 1, prob: 0.0673 },
      { tag: 'SHARD_WITHER_SPECTER', name: 'Wither Specter Shard', qty: 1, prob: 0.0673 },
      { tag: 'SHARD_MATCHO', name: 'Matcho Shard', qty: 1, prob: 0.0673 },
      { tag: 'SHARD_LAVA_FLAME', name: 'Lava Flame Shard', qty: 1, prob: 0.0552 },
      { tag: 'SHARD_FIRE_EEL', name: 'Fire Eel Shard', qty: 1, prob: 0.0419 },
      { tag: 'SHARD_FLARE', name: 'Flare Shard', qty: 1, prob: 0.0419 },
      { tag: 'SHARD_BARBARIAN_DUKE_X', name: 'Barbarian Duke X Shard', qty: 1, prob: 0.0419 },
      { tag: 'SHARD_HELLWISP', name: 'Hellwisp Shard', qty: 1, prob: 0.0342 },
      { tag: 'SHARD_XYZ', name: 'XYZ Shard', qty: 1, prob: 0.0276 },
      { tag: 'SHARD_TAURUS', name: 'Taurus Shard', qty: 1, prob: 0.0144 },
      { tag: 'SHARD_CINDER_BAT', name: 'Cinderbat Shard', qty: 1, prob: 0.0144 },
      { tag: 'SHARD_LORD_JAWBUS', name: 'Lord Jawbus Shard', qty: 1, prob: 0.0110 },
      { tag: 'SHARD_DAEMON', name: 'Daemon Shard', qty: 1, prob: 0.0110 },
      { tag: 'SHARD_MOLTENFISH', name: 'Moltenfish Shard', qty: 1, prob: 0.0110 },
      { tag: 'SHARD_ANANKE', name: 'Ananke Shard', qty: 1, prob: 0.0011 },
      { tag: 'WHEEL_OF_FATE', name: 'Wheel of Fate', qty: 1, prob: 0.0165 },
      { tag: 'MANDRAA', name: 'Mandraa', qty: 1, prob: 0.0123 },
      { tag: 'BURNING_KUUDRA_CORE', name: 'Burning Kuudra Core', qty: 1, prob: 0.0051 },
      { tag: 'ENCHANTMENT_ULTIMATE_FATAL_TEMPO_1', name: 'Fatal Tempo I', qty: 1, prob: 0.0022 },
      { tag: 'ENCHANTMENT_ULTIMATE_INFERNO_1', name: 'Inferno I', qty: 1, prob: 0.0022 },
      { tag: 'HELLSTORM_STAFF', name: 'Hellstorm Wand', qty: 1, prob: 0.0010 },
      { tag: 'TORMENTOR', name: 'Tormentor', qty: 1, prob: 0.0010 },
      { tag: 'TENTACLE_DYE', name: 'Tentacle Dye', qty: 1, prob: 0.0001, note: '0.27.3: 1/10,000 Infernal' }
    ]
  },

  'kuudra-t4': {
    label: 'Kuudra Fiery (T4) Chest Table',
    sourceNote: 'Official Wiki Kuudra/Loot + Kuudra Pet (+20% Essence) + Tier-Price Guard (Not MF-affected)',
    unitName: 'clear',
    unitLabel: 'clears/hr',
    mfAffected: false,
    isKuudra: true,
    theoreticalRates: { perm: 28, pf: 16, chill: 10 },
    drops: [
      { tag: 'ESSENCE_CRIMSON', name: 'Crimson Essence (Free+Paid+Pet+Salvage)', qty: 1380, prob: 1.0, note: '100 Free + 800 Paid + 20% Kuudra Pet + bonus/salvage' },
      { tag: 'KUUDRA_TENTACLE', name: 'Kuudra Tentacle', qty: 1, prob: 0.18 },
      { tag: 'SHARD_KRAKEN', name: 'Kraken Shard (Slot 5)', qty: 1.25, prob: 1.0, note: '75% 1x / 25% 2x guaranteed' },
      { tag: 'ENCHANTMENT_STRONG_MANA_4', name: 'Strong Mana IV (Tier-Guarded)', qty: 1, prob: 0.1047 },
      { tag: 'ENCHANTMENT_MANA_VAMPIRE_4', name: 'Mana Vampire IV (Tier-Guarded)', qty: 1, prob: 0.1047 },
      { tag: 'ENCHANTMENT_FEROCIOUS_MANA_4', name: 'Ferocious Mana IV (Tier-Guarded)', qty: 1, prob: 0.1047 },
      { tag: 'ENCHANTMENT_HARDENED_MANA_4', name: 'Hardened Mana IV (Tier-Guarded)', qty: 1, prob: 0.1047 },
      { tag: 'HEAVY_PEARL', name: 'Heavy Pearl (3x)', qty: 3, prob: 0.0635 },
      { tag: 'SHARD_BEZAL', name: 'Bezal Shard', qty: 1, prob: 0.1055 },
      { tag: 'SHARD_MAGMA_SLUG', name: 'Magma Slug Shard', qty: 1, prob: 0.0879 },
      { tag: 'SHARD_KADA_KNIGHT', name: 'Kada Knight Shard', qty: 1, prob: 0.0715 },
      { tag: 'SHARD_WITHER_SPECTER', name: 'Wither Specter Shard', qty: 1, prob: 0.0715 },
      { tag: 'SHARD_MATCHO', name: 'Matcho Shard', qty: 1, prob: 0.0715 },
      { tag: 'SHARD_LAVA_FLAME', name: 'Lava Flame Shard', qty: 1, prob: 0.0586 },
      { tag: 'SHARD_FIRE_EEL', name: 'Fire Eel Shard', qty: 1, prob: 0.0445 },
      { tag: 'SHARD_FLARE', name: 'Flare Shard', qty: 1, prob: 0.0445 },
      { tag: 'SHARD_BARBARIAN_DUKE_X', name: 'Barbarian Duke X Shard', qty: 1, prob: 0.0445 },
      { tag: 'SHARD_HELLWISP', name: 'Hellwisp Shard', qty: 1, prob: 0.0364 },
      { tag: 'SHARD_XYZ', name: 'XYZ Shard', qty: 1, prob: 0.0293 },
      { tag: 'WHEEL_OF_FATE', name: 'Wheel of Fate', qty: 1, prob: 0.0140 },
      { tag: 'MANDRAA', name: 'Mandraa', qty: 1, prob: 0.0108 },
      { tag: 'BURNING_KUUDRA_CORE', name: 'Burning Kuudra Core', qty: 1, prob: 0.0032 },
      { tag: 'ENCHANTMENT_ULTIMATE_FATAL_TEMPO_1', name: 'Fatal Tempo I', qty: 1, prob: 0.0018 },
      { tag: 'ENCHANTMENT_ULTIMATE_INFERNO_1', name: 'Inferno I', qty: 1, prob: 0.0018 },
      { tag: 'TENTACLE_DYE', name: 'Tentacle Dye', qty: 1, prob: 0.00005, note: '0.27.3: 1/20,000 Fiery' }
    ]
  },

  'kuudra-t3': {
    label: 'Kuudra Burning (T3) Chest Table',
    sourceNote: 'Official Wiki Kuudra/Loot + Kuudra Pet (+20% Essence); Not MF-affected',
    unitName: 'clear',
    unitLabel: 'clears/hr',
    mfAffected: false,
    isKuudra: true,
    theoreticalRates: { perm: 32, pf: 20, chill: 13 },
    drops: [
      { tag: 'ESSENCE_CRIMSON', name: 'Crimson Essence (Free+Paid+Pet+Salvage)', qty: 750, prob: 1.0 },
      { tag: 'KUUDRA_TENTACLE', name: 'Kuudra Tentacle', qty: 1, prob: 0.14 },
      { tag: 'SHARD_KRAKEN', name: 'Kraken Shard (Slot 5)', qty: 1, prob: 1.0 },
      { tag: 'ENCHANTMENT_STRONG_MANA_3', name: 'Strong Mana III', qty: 1, prob: 0.1281 },
      { tag: 'ENCHANTMENT_MANA_VAMPIRE_3', name: 'Mana Vampire III', qty: 1, prob: 0.1281 },
      { tag: 'ENCHANTMENT_FEROCIOUS_MANA_3', name: 'Ferocious Mana III', qty: 1, prob: 0.1281 },
      { tag: 'ENCHANTMENT_HARDENED_MANA_3', name: 'Hardened Mana III', qty: 1, prob: 0.1281 },
      { tag: 'SHARD_BEZAL', name: 'Bezal Shard', qty: 1, prob: 0.1242 },
      { tag: 'SHARD_MAGMA_SLUG', name: 'Magma Slug Shard', qty: 1, prob: 0.1035 },
      { tag: 'SHARD_KADA_KNIGHT', name: 'Kada Knight Shard', qty: 1, prob: 0.0841 },
      { tag: 'SHARD_WITHER_SPECTER', name: 'Wither Specter Shard', qty: 1, prob: 0.0841 },
      { tag: 'SHARD_MATCHO', name: 'Matcho Shard', qty: 1, prob: 0.0841 },
      { tag: 'SHARD_LAVA_FLAME', name: 'Lava Flame Shard', qty: 1, prob: 0.0690 },
      { tag: 'WHEEL_OF_FATE', name: 'Wheel of Fate', qty: 1, prob: 0.0125 },
      { tag: 'MANDRAA', name: 'Mandraa', qty: 1, prob: 0.0096 },
      { tag: 'BURNING_KUUDRA_CORE', name: 'Burning Kuudra Core', qty: 1, prob: 0.0012 },
      { tag: 'ENCHANTMENT_ULTIMATE_FATAL_TEMPO_1', name: 'Fatal Tempo I', qty: 1, prob: 0.0016 },
      { tag: 'ENCHANTMENT_ULTIMATE_INFERNO_1', name: 'Inferno I', qty: 1, prob: 0.0016 },
      { tag: 'TENTACLE_DYE', name: 'Tentacle Dye', qty: 1, prob: 0.0000333, note: '0.27.3: 1/30,000 Burning' }
    ]
  },

  'kuudra-t2': {
    label: 'Kuudra Hot (T2) Chest Table',
    sourceNote: 'Official Wiki Kuudra/Loot + Kuudra Pet (+20% Essence); Not MF-affected',
    unitName: 'clear',
    unitLabel: 'clears/hr',
    mfAffected: false,
    isKuudra: true,
    theoreticalRates: { perm: 34, pf: 22, chill: 14 },
    drops: [
      { tag: 'ESSENCE_CRIMSON', name: 'Crimson Essence (Free+Paid+Pet+Salvage)', qty: 385, prob: 1.0 },
      { tag: 'KUUDRA_TENTACLE', name: 'Kuudra Tentacle', qty: 1, prob: 0.10 },
      { tag: 'SHARD_KRAKEN', name: 'Kraken Shard (Slot 5)', qty: 1, prob: 1.0 },
      { tag: 'ENCHANTMENT_STRONG_MANA_2', name: 'Strong Mana II', qty: 1, prob: 0.1971 },
      { tag: 'ENCHANTMENT_MANA_VAMPIRE_2', name: 'Mana Vampire II', qty: 1, prob: 0.1971 },
      { tag: 'ENCHANTMENT_FEROCIOUS_MANA_2', name: 'Ferocious Mana II', qty: 1, prob: 0.1971 },
      { tag: 'ENCHANTMENT_HARDENED_MANA_2', name: 'Hardened Mana II', qty: 1, prob: 0.1971 },
      { tag: 'SHARD_BEZAL', name: 'Bezal Shard', qty: 1, prob: 0.1711 },
      { tag: 'SHARD_MAGMA_SLUG', name: 'Magma Slug Shard', qty: 1, prob: 0.1426 },
      { tag: 'WHEEL_OF_FATE', name: 'Wheel of Fate', qty: 1, prob: 0.0119 },
      { tag: 'ENCHANTMENT_ULTIMATE_FATAL_TEMPO_1', name: 'Fatal Tempo I', qty: 1, prob: 0.0013 },
      { tag: 'ENCHANTMENT_ULTIMATE_INFERNO_1', name: 'Inferno I', qty: 1, prob: 0.0013 },
      { tag: 'TENTACLE_DYE', name: 'Tentacle Dye', qty: 1, prob: 0.000025, note: '0.27.3: 1/40,000 Hot' }
    ]
  },

  'kuudra-t1': {
    label: 'Kuudra Basic (T1) Chest Table',
    sourceNote: 'Official Wiki Kuudra/Loot + Kuudra Pet (+20% Essence); Not MF-affected',
    unitName: 'clear',
    unitLabel: 'clears/hr',
    mfAffected: false,
    isKuudra: true,
    theoreticalRates: { perm: 38, pf: 25, chill: 16 },
    drops: [
      { tag: 'ESSENCE_CRIMSON', name: 'Crimson Essence (Paid+Pet+Salvage)', qty: 200, prob: 1.0 },
      { tag: 'KUUDRA_TENTACLE', name: 'Kuudra Tentacle', qty: 1, prob: 0.08 },
      { tag: 'SHARD_KRAKEN', name: 'Kraken Shard (Slot 5)', qty: 1, prob: 1.0 },
      { tag: 'ENCHANTMENT_STRONG_MANA_1', name: 'Strong Mana I', qty: 1, prob: 0.2187 },
      { tag: 'ENCHANTMENT_MANA_VAMPIRE_1', name: 'Mana Vampire I', qty: 1, prob: 0.2187 },
      { tag: 'ENCHANTMENT_FEROCIOUS_MANA_1', name: 'Ferocious Mana I', qty: 1, prob: 0.2187 },
      { tag: 'ENCHANTMENT_HARDENED_MANA_1', name: 'Hardened Mana I', qty: 1, prob: 0.2187 },
      { tag: 'SHARD_BEZAL', name: 'Bezal Shard', qty: 1, prob: 0.1869 },
      { tag: 'WHEEL_OF_FATE', name: 'Wheel of Fate', qty: 1, prob: 0.0053 },
      { tag: 'ENCHANTMENT_ULTIMATE_FATAL_TEMPO_1', name: 'Fatal Tempo I', qty: 1, prob: 0.0003 },
      { tag: 'ENCHANTMENT_ULTIMATE_INFERNO_1', name: 'Inferno I', qty: 1, prob: 0.0003 },
      { tag: 'TENTACLE_DYE', name: 'Tentacle Dye', qty: 1, prob: 0.00002, note: '0.27.3: 1/50,000 Basic' }
    ]
  },

  // ---------------------------------------------------------------------------
  // 3. CATACOMBS DUNGEONS (WIKI BEDROCK + OBSIDIAN + SHARDS + MOB DROPS)
  // Calibrated to exact single-chest-open Wiki odds (Recomb 4-9%, Fuming 5-8%)
  // ---------------------------------------------------------------------------
  m7: {
    label: 'The Catacombs M7 (S+ Bedrock + Shards)',
    sourceNote: 'Wiki S+ Bedrock/Obsidian Chests + Catacombs Shards (Chests NOT MF-affected; Mob drops MF-affected)',
    unitName: 'S+ run',
    unitLabel: 'S+/hr',
    mfAffected: false,
    isDungeon: true,
    theoreticalRates: { perm: 9.2, pf: 6.4, chill: 4.0 },
    drops: [
      { tag: 'NECRON_HANDLE', name: "Necron's Handle", qty: 1, prob: 0.00130, chestCost: 100_000_000, mfAffected: false },
      { tag: 'DARK_CLAYMORE', name: 'Dark Claymore', qty: 1, prob: 0.00143, chestCost: 150_000_000, mfAffected: false },
      { tag: 'IMPLOSION_SCROLL', name: 'Implosion Scroll', qty: 1, prob: 0.00174, chestCost: 50_000_000, mfAffected: false },
      { tag: 'SHADOW_WARP_SCROLL', name: 'Shadow Warp Scroll', qty: 1, prob: 0.00174, chestCost: 50_000_000, mfAffected: false },
      { tag: 'WITHER_SHIELD_SCROLL', name: 'Wither Shield Scroll', qty: 1, prob: 0.00174, chestCost: 50_000_000, mfAffected: false },
      { tag: 'FIFTH_MASTER_STAR', name: 'Fifth Master Star', qty: 1, prob: 0.00525, chestCost: 9_000_000, mfAffected: false },
      { tag: 'FOURTH_MASTER_STAR', name: 'Fourth Master Star', qty: 1, prob: 0.00720, chestCost: 8_000_000, mfAffected: false },
      { tag: 'THIRD_MASTER_STAR', name: 'Third Master Star', qty: 1, prob: 0.00910, chestCost: 7_000_000, mfAffected: false },
      { tag: 'SECOND_MASTER_STAR', name: 'Second Master Star', qty: 1, prob: 0.01100, chestCost: 6_000_000, mfAffected: false },
      { tag: 'FIRST_MASTER_STAR', name: 'First Master Star', qty: 1, prob: 0.01300, chestCost: 5_000_000, mfAffected: false },
      { tag: 'ENCHANTMENT_THUNDERLORD_7', name: 'Thunderlord VII', qty: 1, prob: 0.00180, chestCost: 2_000_000, mfAffected: false },
      { tag: 'RECOMBOBULATOR_3000', name: 'Recombobulator 3000 (Bedrock+Obs)', qty: 1, prob: 0.095, chestCost: 6_000_000, mfAffected: false },
      { tag: 'FUMING_POTATO_BOOK', name: 'Fuming Potato Book', qty: 1, prob: 0.068, chestCost: 0, mfAffected: false },
      { tag: 'WITHER_CATALYST', name: 'Wither Catalyst', qty: 1, prob: 0.12, chestCost: 0, mfAffected: false },
      { tag: 'ENCHANTMENT_ULTIMATE_ONE_FOR_ALL_1', name: 'One For All I', qty: 1, prob: 0.018, chestCost: 2_000_000, mfAffected: false },
      { tag: 'ESSENCE_WITHER', name: 'Wither Essence', qty: 80, prob: 1.0, mfAffected: false },
      { tag: 'SHARD_POWER_DRAGON', name: 'Power Dragon Shard (Emerald+)', qty: 1, prob: 1.0, mfAffected: false },
      { tag: 'SHARD_APEX_DRAGON', name: 'Apex Dragon Shard (Emerald+)', qty: 1, prob: 1.0, mfAffected: false },
      { tag: 'SHARD_WITHER', name: 'Wither Shard', qty: 1, prob: 0.30, mfAffected: false },
      { tag: 'SHARD_MIMIC', name: 'Mimic Shard', qty: 1, prob: 0.42, mfAffected: false },
      { tag: 'SHARD_PRINCE', name: 'Prince Shard', qty: 1, prob: 0.42, mfAffected: false },
      { tag: 'ICE_SPRAY_WAND', name: 'Ice Spray Wand (FA Mob Drop)', qty: 1, prob: 0.0020, mfAffected: true, note: '0.5% × ~0.4 Frozen Adventurers/run (MF applies!)' },
      { tag: 'GIANT_FRAGMENT_LASER', name: "L.A.S.R.'s Eye (Watcher Giant)", qty: 1, prob: 0.055, mfAffected: true, note: '35% Watcher drop when LASR spawns (MF applies!)' }
    ]
  },

  m6: {
    label: 'The Catacombs M6 (S+ Bedrock + Shards)',
    sourceNote: 'Wiki S+ Bedrock/Obsidian Chests + Catacombs Shards (Chests NOT MF-affected)',
    unitName: 'S+ run',
    unitLabel: 'S+/hr',
    mfAffected: false,
    isDungeon: true,
    theoreticalRates: { perm: 20.5, pf: 13.5, chill: 9.0 },
    drops: [
      { tag: 'FOURTH_MASTER_STAR', name: 'Fourth Master Star', qty: 1, prob: 0.0085, chestCost: 8_000_000, mfAffected: false },
      { tag: 'THIRD_MASTER_STAR', name: 'Third Master Star', qty: 1, prob: 0.0110, chestCost: 7_000_000, mfAffected: false },
      { tag: 'GIANTS_SWORD', name: "Giant's Sword", qty: 1, prob: 0.00142, chestCost: 25_000_000, mfAffected: false },
      { tag: 'ENCHANTMENT_GIANT_KILLER_7', name: 'Giant Killer VII', qty: 1, prob: 0.00150, chestCost: 2_000_000, mfAffected: false },
      { tag: 'RECOMBOBULATOR_3000', name: 'Recombobulator 3000', qty: 1, prob: 0.068, chestCost: 6_000_000, mfAffected: false },
      { tag: 'FUMING_POTATO_BOOK', name: 'Fuming Potato Book', qty: 1, prob: 0.075, chestCost: 0, mfAffected: false },
      { tag: 'ENCHANTMENT_ULTIMATE_SWARM_1', name: 'Swarm I', qty: 1, prob: 0.085, chestCost: 0, mfAffected: false },
      { tag: 'ESSENCE_WITHER', name: 'Wither Essence', qty: 55, prob: 1.0, mfAffected: false },
      { tag: 'SHARD_MIMIC', name: 'Mimic Shard', qty: 1, prob: 0.40, mfAffected: false },
      { tag: 'SHARD_PRINCE', name: 'Prince Shard', qty: 1, prob: 0.40, mfAffected: false },
      { tag: 'ICE_SPRAY_WAND', name: 'Ice Spray Wand (FA Mob Drop)', qty: 1, prob: 0.0018, mfAffected: true }
    ]
  },

  m5: {
    label: 'The Catacombs M5 (S+ Bedrock + Shards)',
    sourceNote: 'Wiki S+ Bedrock/Obsidian Chests + Catacombs Shards (Chests NOT MF-affected)',
    unitName: 'S+ run',
    unitLabel: 'S+/hr',
    mfAffected: false,
    isDungeon: true,
    theoreticalRates: { perm: 24.0, pf: 16.0, chill: 11.0 },
    drops: [
      { tag: 'THIRD_MASTER_STAR', name: 'Third Master Star', qty: 1, prob: 0.0110, chestCost: 7_000_000, mfAffected: false },
      { tag: 'SECOND_MASTER_STAR', name: 'Second Master Star', qty: 1, prob: 0.0125, chestCost: 6_000_000, mfAffected: false },
      { tag: 'SHADOW_FURY', name: 'Shadow Fury', qty: 1, prob: 0.0028, chestCost: 15_000_000, mfAffected: false },
      { tag: 'RECOMBOBULATOR_3000', name: 'Recombobulator 3000', qty: 1, prob: 0.048, chestCost: 6_000_000, mfAffected: false },
      { tag: 'FUMING_POTATO_BOOK', name: 'Fuming Potato Book', qty: 1, prob: 0.072, chestCost: 0, mfAffected: false },
      { tag: 'ENCHANTMENT_ULTIMATE_LEGION_1', name: 'Legion I', qty: 1, prob: 0.16, chestCost: 1_000_000, mfAffected: false },
      { tag: 'ENCHANTMENT_OVERLOAD_1', name: 'Overload I', qty: 1, prob: 0.095, chestCost: 500_000, mfAffected: false },
      { tag: 'MASTER_SKULL_TIER_4', name: 'Master Skull T4', qty: 1, prob: 0.0055, chestCost: 500_000, mfAffected: false },
      { tag: 'ESSENCE_WITHER', name: 'Wither Essence', qty: 45, prob: 1.0, mfAffected: false },
      { tag: 'SHARD_MIMIC', name: 'Mimic Shard', qty: 1, prob: 0.35, mfAffected: false },
      { tag: 'SHARD_PRINCE', name: 'Prince Shard', qty: 1, prob: 0.35, mfAffected: false },
      { tag: 'ICE_SPRAY_WAND', name: 'Ice Spray Wand (FA Mob Drop)', qty: 1, prob: 0.0015, mfAffected: true }
    ]
  },

  m4: {
    label: 'The Catacombs M4 (S+ Obsidian + Thorn Shard)',
    sourceNote: 'Wiki S+ Obsidian Chest + Thorn/Mimic/Prince Shards (Chests NOT MF-affected)',
    unitName: 'S+ run',
    unitLabel: 'S+/hr',
    mfAffected: false,
    isDungeon: true,
    theoreticalRates: { perm: 20.0, pf: 13.5, chill: 9.0 },
    drops: [
      { tag: 'SECOND_MASTER_STAR', name: 'Second Master Star', qty: 1, prob: 0.0140, chestCost: 6_000_000, mfAffected: false },
      { tag: 'FIRST_MASTER_STAR', name: 'First Master Star', qty: 1, prob: 0.0160, chestCost: 5_000_000, mfAffected: false },
      { tag: 'SPIRIT_MASK', name: 'Spirit Mask', qty: 1, prob: 0.0028, chestCost: 5_000_000, mfAffected: false },
      { tag: 'RECOMBOBULATOR_3000', name: 'Recombobulator 3000', qty: 1, prob: 0.055, chestCost: 6_000_000, mfAffected: false },
      { tag: 'FUMING_POTATO_BOOK', name: 'Fuming Potato Book', qty: 1, prob: 0.068, chestCost: 0, mfAffected: false },
      { tag: 'SPIRIT_WING', name: 'Spirit Wing', qty: 1, prob: 0.032, chestCost: 2_000_000, mfAffected: false },
      { tag: 'SPIRIT_BONE', name: 'Spirit Bone', qty: 1, prob: 0.038, chestCost: 2_000_000, mfAffected: false },
      { tag: 'ESSENCE_WITHER', name: 'Wither Essence', qty: 35, prob: 1.0, mfAffected: false },
      { tag: 'SHARD_THORN', name: 'Thorn Shard (Emerald+)', qty: 1, prob: 0.45, mfAffected: false },
      { tag: 'SHARD_MIMIC', name: 'Mimic Shard', qty: 1, prob: 0.30, mfAffected: false },
      { tag: 'SHARD_PRINCE', name: 'Prince Shard', qty: 1, prob: 0.30, mfAffected: false }
    ]
  },

  m3: {
    label: 'The Catacombs M3 (S+ Obsidian + Shards)',
    sourceNote: 'Wiki S+ Obsidian Chest + Catacombs Shards (Chests NOT MF-affected)',
    unitName: 'S+ run',
    unitLabel: 'S+/hr',
    mfAffected: false,
    isDungeon: true,
    theoreticalRates: { perm: 27.0, pf: 18.0, chill: 12.0 },
    drops: [
      { tag: 'FIRST_MASTER_STAR', name: 'First Master Star', qty: 1, prob: 0.0170, chestCost: 5_000_000, mfAffected: false },
      { tag: 'RECOMBOBULATOR_3000', name: 'Recombobulator 3000', qty: 1, prob: 0.050, chestCost: 6_000_000, mfAffected: false },
      { tag: 'FUMING_POTATO_BOOK', name: 'Fuming Potato Book', qty: 1, prob: 0.058, chestCost: 0, mfAffected: false },
      { tag: 'MASTER_SKULL_TIER_3', name: 'Master Skull T3', qty: 1, prob: 0.018, chestCost: 250_000, mfAffected: false },
      { tag: 'ESSENCE_WITHER', name: 'Wither Essence', qty: 30, prob: 1.0, mfAffected: false },
      { tag: 'SHARD_MIMIC', name: 'Mimic Shard', qty: 1, prob: 0.25, mfAffected: false },
      { tag: 'SHARD_PRINCE', name: 'Prince Shard', qty: 1, prob: 0.25, mfAffected: false }
    ]
  },

  f7: {
    label: 'The Catacombs F7 (S+ Bedrock + Shards)',
    sourceNote: 'Wiki S+ Bedrock/Obsidian Chests + Wither/Mimic Shards (Chests NOT MF-affected)',
    unitName: 'S+ run',
    unitLabel: 'S+/hr',
    mfAffected: false,
    isDungeon: true,
    theoreticalRates: { perm: 9.8, pf: 6.5, chill: 4.2 },
    drops: [
      { tag: 'NECRON_HANDLE', name: "Necron's Handle", qty: 1, prob: 0.00109, chestCost: 100_000_000, mfAffected: false },
      { tag: 'IMPLOSION_SCROLL', name: 'Implosion Scroll', qty: 1, prob: 0.00145, chestCost: 50_000_000, mfAffected: false },
      { tag: 'SHADOW_WARP_SCROLL', name: 'Shadow Warp Scroll', qty: 1, prob: 0.00145, chestCost: 50_000_000, mfAffected: false },
      { tag: 'WITHER_SHIELD_SCROLL', name: 'Wither Shield Scroll', qty: 1, prob: 0.00145, chestCost: 50_000_000, mfAffected: false },
      { tag: 'AUTO_RECOMBOBULATOR', name: 'Auto Recombobulator', qty: 1, prob: 0.0040, chestCost: 10_000_000, mfAffected: false },
      { tag: 'RECOMBOBULATOR_3000', name: 'Recombobulator 3000', qty: 1, prob: 0.045, chestCost: 6_000_000, mfAffected: false },
      { tag: 'FUMING_POTATO_BOOK', name: 'Fuming Potato Book', qty: 1, prob: 0.048, chestCost: 0, mfAffected: false },
      { tag: 'WITHER_CATALYST', name: 'Wither Catalyst', qty: 1, prob: 0.11, chestCost: 0, mfAffected: false },
      { tag: 'ENCHANTMENT_ULTIMATE_ONE_FOR_ALL_1', name: 'One For All I', qty: 1, prob: 0.015, chestCost: 2_000_000, mfAffected: false },
      { tag: 'ESSENCE_WITHER', name: 'Wither Essence', qty: 45, prob: 1.0, mfAffected: false },
      { tag: 'SHARD_WITHER', name: 'Wither Shard', qty: 1, prob: 0.25, mfAffected: false },
      { tag: 'SHARD_MIMIC', name: 'Mimic Shard', qty: 1, prob: 0.35, mfAffected: false },
      { tag: 'SHARD_PRINCE', name: 'Prince Shard', qty: 1, prob: 0.35, mfAffected: false },
      { tag: 'GIANT_FRAGMENT_LASER', name: "L.A.S.R.'s Eye (Watcher Giant)", qty: 1, prob: 0.055, mfAffected: true, note: '35% Watcher mob drop (MF applies!)' }
    ]
  },

  f6: {
    label: 'The Catacombs F6 (S+ Bedrock + Shards)',
    sourceNote: 'Wiki S+ Bedrock/Obsidian Chests + Catacombs Shards (Chests NOT MF-affected)',
    unitName: 'S+ run',
    unitLabel: 'S+/hr',
    mfAffected: false,
    isDungeon: true,
    theoreticalRates: { perm: 22.0, pf: 14.5, chill: 9.5 },
    drops: [
      { tag: 'GIANTS_SWORD', name: "Giant's Sword", qty: 1, prob: 0.00110, chestCost: 25_000_000, mfAffected: false },
      { tag: 'PRECURSOR_EYE', name: 'Precursor Eye', qty: 1, prob: 0.0018, chestCost: 30_000_000, mfAffected: false },
      { tag: 'RECOMBOBULATOR_3000', name: 'Recombobulator 3000', qty: 1, prob: 0.042, chestCost: 6_000_000, mfAffected: false },
      { tag: 'FUMING_POTATO_BOOK', name: 'Fuming Potato Book', qty: 1, prob: 0.048, chestCost: 0, mfAffected: false },
      { tag: 'ENCHANTMENT_ULTIMATE_SWARM_1', name: 'Swarm I', qty: 1, prob: 0.055, chestCost: 0, mfAffected: false },
      { tag: 'ESSENCE_WITHER', name: 'Wither Essence', qty: 30, prob: 1.0, mfAffected: false },
      { tag: 'SHARD_MIMIC', name: 'Mimic Shard', qty: 1, prob: 0.30, mfAffected: false },
      { tag: 'SHARD_PRINCE', name: 'Prince Shard', qty: 1, prob: 0.30, mfAffected: false }
    ]
  },

  f5: {
    label: 'The Catacombs F5 (S+ Bedrock + Shards)',
    sourceNote: 'Wiki S+ Bedrock/Obsidian Chests + Catacombs Shards (Chests NOT MF-affected)',
    unitName: 'S+ run',
    unitLabel: 'S+/hr',
    mfAffected: false,
    isDungeon: true,
    theoreticalRates: { perm: 25.0, pf: 16.5, chill: 11.0 },
    drops: [
      { tag: 'SHADOW_FURY', name: 'Shadow Fury', qty: 1, prob: 0.0022, chestCost: 15_000_000, mfAffected: false },
      { tag: 'SHADOW_ASSASSIN_CHESTPLATE', name: 'Shadow Assassin Chestplate', qty: 1, prob: 0.0045, chestCost: 6_000_000, mfAffected: false },
      { tag: 'RECOMBOBULATOR_3000', name: 'Recombobulator 3000', qty: 1, prob: 0.032, chestCost: 6_000_000, mfAffected: false },
      { tag: 'FUMING_POTATO_BOOK', name: 'Fuming Potato Book', qty: 1, prob: 0.042, chestCost: 0, mfAffected: false },
      { tag: 'ENCHANTMENT_ULTIMATE_LEGION_1', name: 'Legion I', qty: 1, prob: 0.075, chestCost: 1_000_000, mfAffected: false },
      { tag: 'ENCHANTMENT_OVERLOAD_1', name: 'Overload I', qty: 1, prob: 0.055, chestCost: 500_000, mfAffected: false },
      { tag: 'ESSENCE_WITHER', name: 'Wither Essence', qty: 24, prob: 1.0, mfAffected: false },
      { tag: 'SHARD_MIMIC', name: 'Mimic Shard', qty: 1, prob: 0.25, mfAffected: false },
      { tag: 'SHARD_PRINCE', name: 'Prince Shard', qty: 1, prob: 0.25, mfAffected: false }
    ]
  },

  // ---------------------------------------------------------------------------
  // 4. POST-0.27.3 / 0.28 MAGIC-FIND-AFFECTED MOB, MINING & FISHING TABLES
  // ---------------------------------------------------------------------------
  'ghost-the-mist': {
    label: 'Ghosts (The Mist — 0.27.3 Drop Table)',
    sourceNote: 'SkyBlock 0.27.3 Patch Notes (Volta 1%, Sorrow 0.4%, Plasma 0.4%, Ghostly Boots 0.02% @ ~3,400 kills/hr)',
    unitName: 'kill',
    unitLabel: 'kills/hr',
    mfAffected: true,
    theoreticalRates: { perm: 4400, pf: 3400, chill: 2100 },
    drops: [
      { tag: 'PLASMA', name: 'Plasma', qty: 1, prob: 0.004, note: '0.27.3: 0.4% base (MF scales!)' },
      { tag: 'SORROW', name: 'Sorrow', qty: 1, prob: 0.004, note: '0.27.3: 0.4% base (MF scales!)' },
      { tag: 'VOLTA', name: 'Volta', qty: 1, prob: 0.01, note: '0.27.3: 1% base' },
      { tag: 'GHOST_BOOTS', name: 'Ghostly Boots', qty: 1, prob: 0.0002, note: '0.27.3: 0.02% base' },
      { tag: 'SHARD_GHOST', name: 'Ghost Shard (Salt/Hunt)', qty: 1, prob: 0.115, mfAffected: false, note: 'Hunter Fortune scaled (~390/hr)' }
    ]
  },

  'ghost-hunting': {
    label: 'Ghosts (Hunting Focus — 0.27.3 Drop Table)',
    sourceNote: 'SkyBlock 0.27.3 Patch Notes (PBH slower kills/hr ~1,500/hr + higher Ghost Shard capture)',
    unitName: 'kill',
    unitLabel: 'kills/hr',
    mfAffected: true,
    theoreticalRates: { perm: 2100, pf: 1500, chill: 950 },
    drops: [
      { tag: 'PLASMA', name: 'Plasma', qty: 1, prob: 0.004 },
      { tag: 'SORROW', name: 'Sorrow', qty: 1, prob: 0.004 },
      { tag: 'VOLTA', name: 'Volta', qty: 1, prob: 0.01 },
      { tag: 'SHARD_GHOST', name: 'Ghost Shard (PBH Capture)', qty: 1, prob: 0.24, mfAffected: false, note: 'Hunter Fortune scaled' }
    ]
  },

  automaton: {
    label: 'Automaton Farming (0.27.3 Drop Table)',
    sourceNote: 'SkyBlock 0.27.3 Patch Notes (All 6 Robot Parts 5% each + 8x Rough Sapphire 100%)',
    unitName: 'kill',
    unitLabel: 'kills/hr',
    mfAffected: true,
    theoreticalRates: { perm: 520, pf: 360, chill: 230 },
    drops: [
      { tag: 'SYNTHETIC_HEART', name: 'Synthetic Heart', qty: 1, prob: 0.05, note: '0.27.3: 5% base (MF scales!)' },
      { tag: 'CONTROL_SWITCH', name: 'Control Switch', qty: 1, prob: 0.05 },
      { tag: 'SUPERLITE_MOTOR', name: 'Superlite Motor', qty: 1, prob: 0.05 },
      { tag: 'ROBOTRON_REFLECTOR', name: 'Robotron Reflector', qty: 1, prob: 0.05 },
      { tag: 'FTX_3070', name: 'FTX 3070', qty: 1, prob: 0.05 },
      { tag: 'ELECTRON_TRANSMITTER', name: 'Electron Transmitter', qty: 1, prob: 0.05 },
      { tag: 'ROUGH_SAPPHIRE_GEM', name: 'Rough Sapphire Gemstone', qty: 8, prob: 1.0, note: '100% drop (Fortune MF overflow!)' }
    ]
  },

  'key-guardian': {
    label: 'Key Guardian (0.27.3 Drop Table)',
    sourceNote: 'SkyBlock 0.27.3 Patch Notes (1x Jungle Key 100% + 32x Flawed Amethyst 100% @ ~16 spawns/hr)',
    unitName: 'kill',
    unitLabel: 'kills/hr',
    mfAffected: true,
    theoreticalRates: { perm: 24, pf: 16, chill: 10 },
    drops: [
      { tag: 'JUNGLE_KEY', name: 'Jungle Key', qty: 1, prob: 1.0, note: '100% base (Fortune MF overflow!)' },
      { tag: 'FLAWED_AMETHYST_GEM', name: 'Flawed Amethyst Gemstone', qty: 32, prob: 1.0 }
    ]
  },

  'scatha-mining': {
    label: 'Scatha Mining (0.28 Pet Revamp + 0.27.3 MF)',
    sourceNote: 'SkyBlock 0.28 Pet Revamp (COMMON Scatha 0.75%, Pet Luck removed -> MF only!) @ ~7 Scathas/hr',
    unitName: 'Scatha',
    unitLabel: 'Scathas/hr',
    mfAffected: true,
    theoreticalRates: { perm: 10, pf: 7, chill: 4.5 },
    drops: [
      { tag: 'SCATHA;0', name: 'COMMON Scatha Pet (0.28 Unified)', qty: 1, prob: 0.0075, note: '0.28: all Scathas drop COMMON at 0.75% base (MF scales!)' },
      { tag: 'FLAWED_AMETHYST_GEM', name: 'Flawed Amethyst Gemstone', qty: 32, prob: 1.0 },
      { tag: 'FLAWED_JADE_GEM', name: 'Flawed Jade Gemstone', qty: 32, prob: 1.0 },
      { tag: 'FLAWED_SAPPHIRE_GEM', name: 'Flawed Sapphire Gemstone', qty: 32, prob: 1.0 },
      { tag: 'FLAWED_AMBER_GEM', name: 'Flawed Amber Gemstone', qty: 32, prob: 1.0 },
      { tag: 'FLAWED_TOPAZ_GEM', name: 'Flawed Topaz Gemstone', qty: 32, prob: 1.0 },
      { tag: 'SHARD_SCATHA', name: 'Scatha Shard', qty: 1, prob: 0.35, mfAffected: false, note: 'Hunter Fortune scaled' }
    ]
  },

  'zealots-fd': {
    label: 'Zealot Bruisers (0.27.3 Drop Table)',
    sourceNote: 'SkyBlock 0.27.3 (8x Ender Pearl 100%, 5% E. Pearl, ~1/310 Special Zealot w/ Mythic Enderman)',
    unitName: 'kill',
    unitLabel: 'kills/hr',
    mfAffected: true,
    theoreticalRates: { perm: 1650, pf: 1150, chill: 750 },
    drops: [
      { tag: 'SUMMONING_EYE', name: 'Summoning Eye (Special Zealot)', qty: 1, prob: 1 / 310, mfAffected: false, note: 'Spawn chance scales w/ Enderman pet & Zealot Luck, not MF' },
      { tag: 'ENCHANTED_ENDER_PEARL', name: 'Enchanted Ender Pearl', qty: 1, prob: 0.05, note: '0.27.3: 5% base (MF scales!)' },
      { tag: 'ENDER_PEARL', name: 'Ender Pearl', qty: 8, prob: 1.0 }
    ]
  },

  'crimson-hotspot-fishing': {
    label: 'Crimson Hotspot Lava Fishing (0.27.3 Table)',
    sourceNote: 'SkyBlock 0.27.3 RC2 Weighted Hotspot Sea Creature Table (Fried Chicken, Witch, Scuttler, Jawbus 1.25% Vial, Thunder 4% Flash)',
    unitName: 'catch',
    unitLabel: 'SC/hr',
    mfAffected: true,
    theoreticalRates: { perm: 290, pf: 215, chill: 145 },
    drops: [
      { tag: 'FRIED_FEATHER', name: 'Fried Feather (Fried Chicken 10%)', qty: 1, prob: 0.062 },
      { tag: 'SINGED_POWDER', name: 'Singed Powder (Fireproof Witch 2.5%)', qty: 1, prob: 0.0018 },
      { tag: 'SCORCHED_CRAB_STICK', name: 'Scorched Crab Stick (Fiery Scuttler 100%)', qty: 1, prob: 0.024 },
      { tag: 'MAGMA_FISH_SILVER', name: 'Silver Magmafish (Weighted SC avg)', qty: 0.28, prob: 1.0 },
      { tag: 'MAGMA_LORD_FRAGMENT', name: 'Magma Lord Fragment (Jawbus 50%)', qty: 1, prob: 0.00065 },
      { tag: 'RADIOACTIVE_VIAL', name: 'Radioactive Vial (Jawbus 1.25%)', qty: 1, prob: 0.000016, note: '0.27.3 RC2: 1.25% on Jawbus (~0.13% catch weight)' },
      { tag: 'ENCHANTMENT_ULTIMATE_FLASH_1', name: 'Flash I (Thunder 4%)', qty: 1, prob: 0.00022, note: '0.27.3 RC2: doubled to 4% base on Thunder' },
      { tag: 'SHARD_THUNDER', name: 'Thunder Shard (Thunder 50%)', qty: 1, prob: 0.0028 },
      { tag: 'CHAIN_END_TIMES', name: 'Chain of the End Times (Ragnarok 2%)', qty: 1, prob: 0.000020 },
      { tag: 'BRIMSTONE_HANDLE', name: 'Brimstone Handle (Ragnarok 1.5%)', qty: 1, prob: 0.000015 },
      { tag: 'BURNT_TEXTS', name: 'Burnt Texts (Ragnarok 1%)', qty: 1, prob: 0.000010 },
      { tag: 'SCUTTLER_SHELL', name: 'Scuttler Shell (Fiery Scuttler 0.3%)', qty: 1, prob: 0.000072 },
      { tag: 'DYE_CARMINE', name: 'Carmine Dye (0.27.3 Brackets)', qty: 1, prob: 0.000006 }
    ]
  },

  'crimson-fishing': {
    label: 'Crimson Isle Lava Fishing (0.27.3 Table)',
    sourceNote: 'SkyBlock 0.27.3 RC2 Non-Hotspot Weighted Sea Creature Table (Jawbus 1.25% Vial, Thunder 4% Flash)',
    unitName: 'catch',
    unitLabel: 'SC/hr',
    mfAffected: true,
    theoreticalRates: { perm: 270, pf: 200, chill: 135 },
    drops: [
      { tag: 'MAGMA_FISH_SILVER', name: 'Silver Magmafish (Weighted SC avg)', qty: 0.26, prob: 1.0 },
      { tag: 'MAGMA_FISH', name: 'Magmafish (Weighted SC avg)', qty: 9.5, prob: 1.0 },
      { tag: 'MAGMA_LORD_FRAGMENT', name: 'Magma Lord Fragment (Jawbus 50%)', qty: 1, prob: 0.00080 },
      { tag: 'RADIOACTIVE_VIAL', name: 'Radioactive Vial (Jawbus 1.25%)', qty: 1, prob: 0.000020 },
      { tag: 'BOBBIN_SCRIPTURES', name: "Bobbin' Scriptures (Jawbus 2.5%)", qty: 1, prob: 0.000040 },
      { tag: 'ENCHANTMENT_ULTIMATE_FLASH_1', name: 'Flash I (Thunder 4%)', qty: 1, prob: 0.00028 },
      { tag: 'SHARD_THUNDER', name: 'Thunder Shard (Thunder 50%)', qty: 1, prob: 0.0035 }
    ]
  },

  'bayou-hotspot-fishing': {
    label: 'Backwater Bayou Hotspot Fishing (0.27.3 Table)',
    sourceNote: 'SkyBlock 0.27.3 Weighted Table (Alligator Skin 75%, Broken Radar 2.5%, Titanoboa 0.5%, Wiki Tiki 0.66%)',
    unitName: 'catch',
    unitLabel: 'SC/hr',
    mfAffected: true,
    theoreticalRates: { perm: 280, pf: 205, chill: 140 },
    drops: [
      { tag: 'ALLIGATOR_SKIN', name: 'Alligator Skin (75%)', qty: 1, prob: 0.0145 },
      { tag: 'BROKEN_RADAR', name: 'Broken Radar (Snapping Turtle 2.5%)', qty: 1, prob: 0.0028 },
      { tag: 'RUSTY_COIN', name: 'Rusty Coin (Bayou Junk)', qty: 1, prob: 0.040 },
      { tag: 'ENCHANTED_WATER_LILY', name: 'Enchanted Lily Pad (Weighted avg)', qty: 0.25, prob: 1.0 },
      { tag: 'TITANOBOA_SHED', name: 'Titanoboa Shed (0.5%)', qty: 1, prob: 0.000018 },
      { tag: 'SNAKE_EYES', name: 'Snake Eyes (1.1%)', qty: 1, prob: 0.000038 },
      { tag: 'TIKI_MASK', name: 'Tiki Mask (Wiki Tiki 0.66%)', qty: 1, prob: 0.000012 },
      { tag: 'TROUBLED_BUBBLE', name: 'Troubled Bubble (Wiki Tiki 2%)', qty: 1, prob: 0.000036 },
      { tag: 'BOBBIN_SCRIPTURES', name: "Bobbin' Scriptures (2.5%)", qty: 1, prob: 0.00014 }
    ]
  },

  'water-fishing': {
    label: 'Hub Water Fishing (0.28 Fishing Outpost Revamp)',
    sourceNote: 'SkyBlock 0.28 Hub Sea Creatures (100 Fishing Speed Cap in Hub -> ~105 SC/hr; Hub Guardian & Water Hydra)',
    unitName: 'catch',
    unitLabel: 'SC/hr',
    mfAffected: true,
    theoreticalRates: { perm: 120, pf: 105, chill: 75 },
    drops: [
      { tag: 'GLISTENING_SCALE', name: 'Glistening Scale (Hub Guardian 100%)', qty: 1, prob: 0.035 },
      { tag: 'HYDRA_HEART', name: 'Hydra Heart (Water Hydra 100%)', qty: 1, prob: 0.0020 },
      { tag: 'WATER_HYDRA_HEAD', name: 'Water Hydra Head (25%)', qty: 1, prob: 0.0005 },
      { tag: 'ENDSTONE_ROSE', name: 'Wilted Rose (Outpost Protector 50%)', qty: 1, prob: 0.060 },
      { tag: 'LEECH_SUCKER', name: 'Leech Sucker (Sea Leech 25%)', qty: 1, prob: 0.080 },
      { tag: 'ENCHANTED_RAW_FISH', name: 'Enchanted Raw Cod (Weighted avg)', qty: 0.45, prob: 1.0 }
    ]
  }
};

// Map alternate slugs to canonical Wiki tables
export const WIKI_TABLE_ALIASES = {
  'inferno-demonlord': 'blaze-slayer',
  't4-voidglooms-fd': 't4-voidglooms',
  'tarantula-slayer-crimson-isle': 'tarantula-slayer',
  'bayou-fishing': 'bayou-hotspot-fishing'
};

export function getWikiTableForSlug(slug) {
  const clean = String(slug || '').toLowerCase();
  const canonical = WIKI_TABLE_ALIASES[clean] || clean;
  return WIKI_DROP_TABLES[canonical] || null;
}

/**
 * Evaluates a Wiki mathematical drop table at live smoothed prices and a given Magic Find.
 * Splits EV into:
 *   - mfScalableBaseEv: expected coins/unit at 0 MF for all MF-affected drops
 *   - fixedEv: expected coins/unit for non-MF drops (chests, shards, slayer fragments, special spawns)
 * So any Magic Find value MF yields EXACTLY:
 *   grossEv(MF) = fixedEv + mfScalableBaseEv * (1 + min(500, MF) / 100)
 */
export function evaluateWikiTable(table, priceResolver, opts = {}) {
  if (!table) return null;
  const mf = opts.mf ?? MAGIC_FIND_CONFIG.defaultMf;
  const slayerBonus = table.isSlayer ? (opts.slayerBonus ?? MAGIC_FIND_CONFIG.slayerLevel9Bonus) : 0;
  const effMf = Math.max(0, Math.min(MAGIC_FIND_CONFIG.cap, mf + slayerBonus));
  const mfMult = 1 + effMf / 100;
  const extraCostPerUnit = (opts.keyCostPerUnit || 0) + (table.questFee || 0);

  let mfScalableBaseEv = 0;
  let fixedEv = 0;
  const drops = [];

  for (const d of table.drops) {
    const rawUnitPrice = priceResolver(d.tag) || 0;
    const chestCost = d.chestCost || 0;
    const netUnitPrice = chestCost > 0 ? Math.max(0, rawUnitPrice - chestCost) : rawUnitPrice;
    const isMf = d.mfAffected !== undefined ? d.mfAffected : Boolean(table.mfAffected);
    const baseExpectedQty = (d.qty || 1) * (d.prob || 0);
    const baseEvPerUnit = baseExpectedQty * netUnitPrice;

    if (isMf) mfScalableBaseEv += baseEvPerUnit;
    else fixedEv += baseEvPerUnit;

    const scaledQty = isMf ? baseExpectedQty * mfMult : baseExpectedQty;
    drops.push({
      tag: d.tag,
      name: d.name,
      qty: d.qty || 1,
      prob: d.prob || 0,
      unitPrice: rawUnitPrice,
      chestCost,
      netUnitPrice,
      mfAffected: isMf,
      baseExpectedQty,
      baseEvPerUnit,
      scaledQty,
      scaledEvPerUnit: isMf ? baseEvPerUnit * mfMult : baseEvPerUnit,
      note: d.note || null
    });
  }

  drops.sort((a, b) => b.scaledEvPerUnit - a.scaledEvPerUnit);

  const grossEvAtDefaultMf = fixedEv + mfScalableBaseEv * mfMult;
  const netEvAtDefaultMf = Math.max(0, grossEvAtDefaultMf - extraCostPerUnit);

  return {
    hasWikiTable: true,
    label: table.label,
    sourceNote: table.sourceNote,
    unitName: table.unitName,
    unitLabel: table.unitLabel,
    mfAffected: Boolean(table.mfAffected),
    isSlayer: Boolean(table.isSlayer),
    isKuudra: Boolean(table.isKuudra),
    isDungeon: Boolean(table.isDungeon),
    slayerBonusMf: slayerBonus,
    defaultMf: mf,
    effectiveMf: effMf,
    mfMult: Number(mfMult.toFixed(3)),
    mfScalableBaseEv,
    fixedEv,
    costPerUnit: extraCostPerUnit,
    questFee: table.questFee || 0,
    keyCostPerUnit: opts.keyCostPerUnit || 0,
    grossEvPerUnit: grossEvAtDefaultMf,
    netEvPerUnit: netEvAtDefaultMf,
    theoreticalRates: table.theoreticalRates,
    drops
  };
}
