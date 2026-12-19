# SkyBlock CoinDesk — Live Hypixel SkyBlock Profit & Economy Terminal

A zero-dependency, self-updating **Node.js 20+** trading & profit terminal for **Hypixel SkyBlock** that aggregates live market telemetry every **≤ 20 seconds** (default **12s SSE**, adjustable `5s–20s`).

## Quick Start with Git (Zero-Download Auto-Updating)

Requires **Git** (you already have it!) and **Node.js 20+ LTS** ([nodejs.org](https://nodejs.org/)). Zero `npm install` needed!

```bash
git clone https://github.com/alexandregourand-prog/skyblock-coindesk.git
cd skyblock-coindesk
```

- **Windows**: Double-click `start-windows.bat` (auto-runs `git pull --ff-only` on every launch, starts the server, and opens `http://127.0.0.1:3456` in your browser).
- **macOS / Linux**: Run `./start-mac-linux.sh` (or `git pull && npm start`).

To manually update at any time without downloading anything:
```bash
git pull
```

---

## Core Intelligence Features

### 1. Statistical Anti-Outlier & Multi-Day Price Smoothing (`src/stats.js`)
Blocks absurd one-time sell spikes and thin-order-book manipulation across Bazaar, Craft, Forge, Compound, Kat, Bits, and Minions:
- **Depth-Weighted Order-Book VWAP** across top Bazaar book levels (ignores 1-unit troll listings).
- **Tukey IQR Fences (`[Q1 − 1.5·IQR, Q3 + 1.5·IQR]`)** + **Iglewicz–Hoaglin MAD Modified Z-Score (`|Mᵢ| > 3.5`)** + **10% Trimmed Mean** over 7-Day, 24-Hour, and 1-Hour history.
- **Multi-Day Consensus Baseline** (`recent 24–48h` + `median` + `30d monthly` anchor with automatic bad-anchor down-weighting).
- **Empirical Bayes (James–Stein) Volume-Credibility Shrinkage**:
  $$w_V = \frac{V}{V + V_0}, \qquad P_{\text{EB}} = w_V \cdot P_{\text{VWAP}} + (1 - w_V) \cdot P_{\text{base}}, \qquad P_{\text{safe}} = \min\!\left(P_{\text{VWAP}},\; P_{\text{EB}}(1 + \delta_{\text{cap}})\right)$$
- **Outlier-Winsorized EWMA (`7D / 24H / 1H`)** plotted live over raw spot prices with red outlier markers in every Playbook drawer.

### 2. Multi-Step Compound Recipes & Root-to-Final Processes (`src/compound.js`)
- Runs cycle-safe Bellman–Ford optimization over **3,195 NEU Crafting, Dwarven Forge & SkyHanni-verified Anvil Book recipes**.
- Detects **Compound Alpha** chains (items unprofitable in 1 step that become profitable when sub-ingredients are crafted/forged).
- Includes a **1-click toggle** in the Playbook drawer between **Optimal Hybrid Path** and **Full Process from Root Ingredients** (100% raw base materials → bottom-up stages → final item).

### 3. Updated 54-Minion Money/Day Calculator (`src/minions.js`, `data/minions.json`)
- Compiled directly from NEU-REPO Tier 11 & Tier 12 generator specs with **post-Jan 28, 2025 Corrupt Soil nerf** mechanics (`CORRUPTED_FRAGMENT` = 1 coin NPC, `SULPHUR_ORE` = 10c NPC / live smoothed BZ).
- Interactive Fuel (`None`, `E. Lava +25%`, `Magma +30%`, `Plasma +35%`, `Hamster Wheel +50%`, `Foul Flesh +90%`, `Hyper Catalyst 4x`), Upgrades (`Diamond Spreading`, `Corrupt Soil`, `Berberis Fuel Injector +15% + 288 Lush Berberis/d`, `Flycatcher +20%`, `Mithril Infusion +10%`, `Beacon V +10%`), Sell Modes (`Best BZ/NPC`, `90% Hopper AFK`, `NPC Only`), and `1–31` island slots.
- Every minion displays its exact step-by-step **Coins/Day formula** (`T_eff`, `Harvests/Day`, per-drop unit revenue, upgrade bonuses, consumable fuel upkeep, setup cost, and payback days).

### 4. Empirical Process Runtimes & Profile-Sampled Endgame Dungeon Benchmarks (`src/benchmarks.js`, `data/dungeon_benchmarks.json`)
- **Endgame Dungeon Floors (`F5–F7`, `M3–M7`)**: Built from live random endgame SkyBlock profiles sampled via Soopy API v2 (filtered strictly to **`> 20 completions`** per floor and cleaned via Tukey IQR fencing), converting median S+ PB to real sustained runtimes across **Perm Party**, **Party Finder (Realistic)**, and **Chill/Budget** modes (`PB × multiplier + inter-run downtime`).
- **Slayers, Kuudra & Gameplay**: Re-evaluated with spawn + kill + downtime cycle models, mandatory Slayer spawn fees (`50k–100k/boss`), Kuudra key costs, and Mining/Farming session setup overhead.
- Every single action across all 11 tabs exposes its transparent **Coins/Hour equation** inside the Playbook drawer.

---

## Live Data Sources Integrated
- **Hypixel Public API v2** (`/v2/skyblock/bazaar`, `/v2/resources/skyblock/items`, `/v2/resources/skyblock/election`, `/v2/skyblock/firesales`, `/v2/skyblock/auctions_ended`)
- **SkyCofl API** (`/api/flip/bazaar/spread`, `books`, `fusion`, `npc`, `/api/craft/profit`, `/api/flip/forge`, `/api/kat/profit`, `/api/flip/copper`, `/api/tasks`, `/api/prices/neu`, `/api/prices/change`, `history/week|day|hour`)
- **NotEnoughUpdates-REPO** (`items/*_GENERATOR_*.json`, `ELIZABETH_NPC.json`, `skymart.json`, 3,195 recipes)
- **SkyHanni-REPO** (`FameRank.json`, verified combinable enchantments)
- **SkyHelperBot Prices** (`prices.json`)
- **Soopy API v2** (endgame `>20 completion` Catacombs floor PB benchmark sampling)
