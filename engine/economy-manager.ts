import { TacticalStrategy } from "@/types"
import { SeededRNG } from "./rng"
import { EconomyEngine } from "./economy-engine"
import type { TeamSaveData, SponsorSaveData, PlayerSaveData, ContractSaveData, StaffSaveData } from "./save-types"
import {
    MATCH_CONSTANTS,
    getLossBonus,
} from "../lib/constants"
import { ROUND_ECONOMY_TUNING, SPONSOR_TUNING, sponsorWageBase } from "../lib/balance-tuning"

/**
 * EconomyManager handles all game-specific financial logic including
 * round bonuses, kill rewards, equipment costs, and strategic team buying behavior.
 * Updated to July 2025 Meta (CT Team-wide kill bonus).
 */

export enum WeaponType {
  PISTOL = "PISTOL",
  SMG = "SMG",
  RIFLE = "RIFLE",
  SNIPER = "SNIPER", // AWP
  SHOTGUN = "SHOTGUN",
  KNIFE = "KNIFE",
  UTILITY = "UTILITY"
}

export interface Weapon {
  id: string
  name: string
  type: WeaponType
  price: number
  killReward: number
  power: number // 0-100 impact on win probability
}

export const WEAPONS: Record<string, Weapon> = {
  // Pistols
  GLOCK: { id: "glock", name: "Glock-18", type: WeaponType.PISTOL, price: 0, killReward: 300, power: 15 },
  USP: { id: "usp", name: "USP-S", type: WeaponType.PISTOL, price: 0, killReward: 300, power: 18 },
  P250: { id: "p250", name: "P250", type: WeaponType.PISTOL, price: 300, killReward: 300, power: 25 },
  DEAGLE: { id: "deagle", name: "Desert Eagle", type: WeaponType.PISTOL, price: 700, killReward: 300, power: 42 },
  DUALIES: { id: "dualies", name: "Dual Berettas", type: WeaponType.PISTOL, price: 300, killReward: 300, power: 22 },
  TEC9: { id: "tec9", name: "Tec-9", type: WeaponType.PISTOL, price: 500, killReward: 300, power: 35 },
  FIVESEVEN: { id: "fiveseven", name: "Five-SeveN", type: WeaponType.PISTOL, price: 500, killReward: 300, power: 35 },

  // SMGs
  MAC10: { id: "mac10", name: "MAC-10", type: WeaponType.SMG, price: 1050, killReward: 600, power: 45 },
  MP9: { id: "mp9", name: "MP9", type: WeaponType.SMG, price: 1250, killReward: 600, power: 48 },
  MP7: { id: "mp7", name: "MP7", type: WeaponType.SMG, price: 1500, killReward: 600, power: 50 },
  UMP45: { id: "ump45", name: "UMP-45", type: WeaponType.SMG, price: 1200, killReward: 600, power: 48 },
  PPBIZON: { id: "ppbizon", name: "PP-Bizon", type: WeaponType.SMG, price: 1400, killReward: 600, power: 42 },
  P90: { id: "p90", name: "P90", type: WeaponType.SMG, price: 2350, killReward: 300, power: 55 },

  // Rifles
  AK47: { id: "ak47", name: "AK-47", type: WeaponType.RIFLE, price: 2700, killReward: 300, power: 85 },
  M4A4: { id: "m4a4", name: "M4A4", type: WeaponType.RIFLE, price: 3000, killReward: 300, power: 82 },
  M4A1S: { id: "m4a1s", name: "M4A1-S", type: WeaponType.RIFLE, price: 2900, killReward: 300, power: 82 },
  GALIL: { id: "galil", name: "Galil AR", type: WeaponType.RIFLE, price: 1800, killReward: 300, power: 65 },
  FAMAS: { id: "famas", name: "FAMAS", type: WeaponType.RIFLE, price: 2050, killReward: 300, power: 62 },
  AUG: { id: "aug", name: "AUG", type: WeaponType.RIFLE, price: 3300, killReward: 300, power: 85 },
  SG553: { id: "sg553", name: "SG 553", type: WeaponType.RIFLE, price: 3000, killReward: 300, power: 85 },

  // Sniper
  AWP: { id: "awp", name: "AWP", type: WeaponType.SNIPER, price: 4750, killReward: 100, power: 95 },
  SSG08: { id: "ssg08", name: "SSG 08", type: WeaponType.SNIPER, price: 1700, killReward: 300, power: 55 },

  // Shotguns
  NOVA: { id: "nova", name: "Nova", type: WeaponType.SHOTGUN, price: 1050, killReward: 900, power: 35 },
  XM1014: { id: "xm1014", name: "XM1014", type: WeaponType.SHOTGUN, price: 2000, killReward: 600, power: 50 }, // CS2: $600 (script-v1 killRewardFor agrees)
  MAG7: { id: "mag7", name: "MAG-7", type: WeaponType.SHOTGUN, price: 1300, killReward: 900, power: 45 },
}

/** Pistol < SMG/shotgun < rifle < sniper; used to tell a planned primary from its sidearm. */
function weaponTier(weapon: Weapon): number {
  if (weapon.type === WeaponType.PISTOL) return 1
  if (weapon.type === WeaponType.SNIPER) return 4
  if (weapon.type === WeaponType.RIFLE) return 3
  return 2
}

export class EconomyManager {
  static MAX_CASH = MATCH_CONSTANTS.MAX_MONEY
  static ROUND_START_CASH = MATCH_CONSTANTS.START_MONEY

  static getLossBonus(streak: number): number {
    return getLossBonus(streak)
  }

  /**
   * Calculates the win bonus for a team.
   * @param winType ELIMINATION | BOMB | DEFUSE | TIME
   */
  static getWinBonus(winType: string): number {
    if (winType === "BOMB_EXPLODED" || winType === "BOMB_DEFUSE") return 3500
    return 3250
  }

  /**
   * July 2025 Meta: CTs get $50 team-wide for every kill.
   */
  static getCTTeamKillBonus(): number {
    return 50
  }

  /**
   * T side gets $800 bonus if the bomb was planted but they lost.
   */
  static getTPlantLossBonus(): number {
    return 800
  }

  /**
   * Strategic Buy Logic:
   * Decides what a team should do based on their average cash.
   * Updated for Phase 60: Economy Style affects thresholds.
   * @param aveCash Team's average cash
   * @param economyStyle Team's economy preference (force = more aggressive, eco = more conservative)
   */
  static getTeamStrategy(
    aveCash: number,
    economyStyle?: "standard" | "force" | "eco"
  ): "ECO" | "FORCE" | "SEMIBUY" | "FULL" | "PISTOL" {
    // Economy style adjusts thresholds
    // Force: -500 to thresholds (buy earlier)
    // Eco: +500 to thresholds (save longer)
    const modifier = economyStyle === "force" ? -500 : economyStyle === "eco" ? 500 : 0

    // ROUND_ECONOMY_TUNING: FULL as soon as a rifle + helmet is affordable
    // (was $4,500, so the default bought a Galil with full-buy money and the
    // manager's "FULL" call looked dominant).
    // Never "PISTOL": that buy resets every weapon to the starting pistol and is
    // for half starts only (the series runner forces it on rounds 1 and 13). A
    // low-cash team mid-half saves (ECO) and keeps rifles it saved (AUDIT17
    // MATCHENGINE-01: a $0 time-loss save used to lose its AK-47s here).
    const T = ROUND_ECONOMY_TUNING
    if (aveCash < T.FORCE_MIN_AVG_CASH + modifier) return "ECO"
    if (aveCash < T.SEMIBUY_MIN_AVG_CASH + modifier) return "FORCE"
    if (aveCash < T.FULL_MIN_AVG_CASH + modifier) return "SEMIBUY"
    return "FULL"
  }

  /**
   * Enhanced Role-specific buying behavior with Armor Level.
   */
  static getPlayerBuyV2(
    cash: number,
    strategy: "ECO" | "FORCE" | "SEMIBUY" | "FULL" | "PISTOL" | "DOUBLE AWP",
    role: string,
    isCT: boolean,
    rng: SeededRNG,
    customTactic?: TacticalStrategy
  ): { weapon: Weapon, armorLevel: 0 | 1 | 2, kit: boolean } {
    let weapon = isCT ? WEAPONS.USP : WEAPONS.GLOCK
    let armorLevel: 0 | 1 | 2 = 0
    let kit = false

    // If custom tactic provided, try to fulfill it within budget
    if (customTactic) {
      let currentCost = 0
      const primary = WEAPONS[(customTactic.primaryWeaponId || "").toUpperCase()] || weapon
      const secondary = WEAPONS[(customTactic.secondaryWeaponId || "").toUpperCase()] || weapon

      // L21: a planned primary the player cannot afford falls back to the
      // standard role buy for this call (an AWP slot short of $4,750 takes a
      // rifle), exactly as uncontrolled teams do. Previously the slot dropped
      // to its pistol, so the default loadouts quietly handicapped the
      // managed team on marginal FULL buys (-4 pp round share, L21 paired run).
      if (cash < primary.price && weaponTier(primary) > weaponTier(secondary)) {
        return EconomyManager.getPlayerBuyV2(cash, strategy, role === "AWPER" && cash < WEAPONS.AWP.price ? "RIFLER" : role, isCT, rng)
      }

      // Try Primary
      if (cash >= primary.price) {
        weapon = primary
        currentCost += primary.price
      } else if (cash >= secondary.price) {
        weapon = secondary
        currentCost += secondary.price
      }

      // Try Armor
      const desiredArmor = customTactic.armorTier === "HEAVY" ? 2 : (customTactic.armorTier === "LIGHT" ? 1 : 0)
      const armorCost = desiredArmor === 2 ? 1000 : (desiredArmor === 1 ? 650 : 0)

      if (cash - currentCost >= armorCost) {
        armorLevel = desiredArmor
        currentCost += armorCost
      }

      // Try Kit
      if (isCT && customTactic.hasKit && cash - currentCost >= 400) {
        kit = true
      }

      return { weapon, armorLevel, kit }
    }

    if (strategy === "PISTOL") {
      // Standard pistol round buy: P250 or Utility (simplified to P250/Dualies for now)
      if (cash >= 650 && role === "SUPPORT") {
        armorLevel = 1 // Vest on pistol
      } else if (cash >= 300) {
        weapon = isCT ? (role === "ENTRY" ? WEAPONS.DUALIES : WEAPONS.P250) : WEAPONS.P250
      }
    } else if (strategy === "ECO") {
      // Save for next round, maybe a P250 if we have surplus
      // Sometimes buy P250 + Vest if flushed with cash but saving? Rarely.
      if (cash > 2500) {
        weapon = WEAPONS.P250
      }
    } else if (strategy === "FORCE") {
      // Force: SMG + Vest (Light Armor)
      weapon = isCT ? WEAPONS.MP9 : WEAPONS.MAC10
      armorLevel = 1

    } else if (strategy === "SEMIBUY") {
      // Semibuy: Galil/Famas + Helmet
      armorLevel = 2
      weapon = isCT ? WEAPONS.FAMAS : WEAPONS.GALIL

    } else if (strategy === "FULL") {
      // Full Buy: 1 AWP, Rest AK/M4 + Helmet + Kit
      armorLevel = 2
      if (role === "AWPER") {
        weapon = WEAPONS.AWP
      } else {
        weapon = isCT ? WEAPONS.M4A4 : WEAPONS.AK47
      }
      if (isCT) kit = true

    } else if (strategy === "DOUBLE AWP") {
      // Double AWP: 2 AWPs, Rest AK/M4 + Helmet + Kit
      armorLevel = 2
      // We handle the "who buys AWP" logic in the caller (performBuyPhase) via role assignment or budget check
      // But here we rely on the role passed in.
      // Assuming performBuyPhase correctly assigns 'AWPER' role or we need to handle it here?
      // performBuyPhase handles the 'awpsToBuy' count and temporarily sets role to AWPER.
      // So we just trust 'role' here.
      if (role === "AWPER") {
        weapon = WEAPONS.AWP
      } else {
        weapon = isCT ? WEAPONS.M4A4 : WEAPONS.AK47
      }
      if (isCT) kit = true
    }

    return { weapon, armorLevel, kit }
  }

  /**
   * Generates a financial report for the UI.
   * Matches the logic in EconomyEngine for consistency.
   */
  generateFinancialReport(
    team: TeamSaveData,
    players: PlayerSaveData[] = [],
    staff: StaffSaveData[] = [],
    contracts: ContractSaveData[] = [],
    settlementWeek?: number,
    academyProspectCount = 0,
  ) {
    const report = EconomyEngine.processWeeklyFinances(team, players, contracts, staff, settlementWeek, academyProspectCount)
    return {
      weeklyIncome: {
        sponsors: report.income.sponsors,
        fanbaseBonus: report.income.fanbase,
        leagueShare: report.income.leagueShare,
        total: report.income.total,
      },
      weeklyExpenses: {
        playerSalaries: report.expenses.playerWages + report.expenses.staffWages,
        facilities: report.expenses.facilities,
        equipment: report.expenses.equipment,
        academy: report.expenses.academy,
        total: report.expenses.total,
      },
      netCashflow: report.net,
      merchandiseSales: { hypeMultiplier: Math.max(0, Math.min(100, team.merchHype || 10)) / 10 },
    }
  }
}

export class SponsorGenerator {
  private static SPONSOR_NAMES = {
    TECH: ["HyperZ", "Logitex", "Raven", "IronArc", "Corsaire", "Cortex", "AMPro"],
    ENERGY: ["Meteor", "Surge Fuel", "Volt", "Boltrock", "Apex Mountain"],
    BETTING: ["Wagerway", "ArenaBet", "1xBit", "PrizeStrike", "Staked"],
    LIFESTYLE: ["Hondrive", "BMVK", "DHX", "Masterchip", "Visto", "Cybase"]
  }

  private static hashString(input: string): number {
    let hash = 2166136261
    for (let i = 0; i < input.length; i++) {
      hash ^= input.charCodeAt(i)
      hash = Math.imul(hash, 16777619)
    }
    return hash >>> 0
  }

  private static createRng(seed: number): () => number {
    let t = seed || 1
    return () => {
      t += 0x6d2b79f5
      let r = Math.imul(t ^ (t >>> 15), 1 | t)
      r ^= r + Math.imul(r ^ (r >>> 7), 61 | r)
      return ((r ^ (r >>> 14)) >>> 0) / 4294967296
    }
  }

  static generateOffers(team: TeamSaveData, currentWeek: number = 1) {
    // Generate 3 offers: Standard, Premium, Elite
    return [
      this.createOffer(team, "STANDARD", currentWeek),
      this.createOffer(team, "PREMIUM", currentWeek),
      this.createOffer(team, "ELITE", currentWeek)
    ]
  }

  private static createOffer(team: TeamSaveData, tier: "STANDARD" | "PREMIUM" | "ELITE", currentWeek: number) {
    const followers = team.followers || 1000
    const reputation = team.reputation || 10
    const teamId = team.id || team.name || "unknown_team"
    const rng = this.createRng(this.hashString(`${teamId}:${currentWeek}:${tier}`))

    // Base Calculation
    let baseWeekly = followers * 0.05 + reputation * 200
    if (tier === "PREMIUM") baseWeekly *= 2.5
    if (tier === "ELITE") baseWeekly *= 6.0

    // Deterministic weekly variance (+- 20%)
    baseWeekly = Math.floor(baseWeekly * (0.8 + rng() * 0.4))

    // Selection
    let category: keyof typeof SponsorGenerator.SPONSOR_NAMES
    if (tier === "STANDARD") category = "TECH"
    else if (tier === "PREMIUM") category = rng() > 0.5 ? "ENERGY" : "BETTING"
    else category = "LIFESTYLE"

    const name = this.SPONSOR_NAMES[category][Math.floor(rng() * this.SPONSOR_NAMES[category].length)]

    // Requirements
    let req = "None"
    if (tier === "PREMIUM") req = "Top 30 Ranking"
    if (tier === "ELITE") req = "Top 10 Ranking or Major Participant"

    // Goals
    const goals = this.generateGoals(tier, rng, currentWeek, teamId)

    return {
      id: `offer_${teamId}_${currentWeek}_${tier}`,
      name: `${name} ${tier === "ELITE" ? "Global" : "Esports"}`,
      tier,
      weeklyPayout: baseWeekly,
      remainingWeeks: tier === "ELITE" ? 48 : tier === "PREMIUM" ? 24 : 12,
      requirements: req,
      goals
    }
  }

  /**
   * Generate 3-5 varied sponsor offers using SeededRNG.
   * Offer count and tier distribution scale with team reputation.
   */
  static generateVariedOffers(team: TeamSaveData, currentWeek: number, rng: SeededRNG, weeklyWageBill?: number): SponsorSaveData[] {
    const reputation = team.reputation || 10
    // SPONSOR_TUNING: one deal's effective income (payout x reputation
    // factor) stays within its tier's share of the club's wage bill. Omitted
    // wage bill (legacy callers/tests) means no wage cap.
    const capBase = weeklyWageBill === undefined ? Infinity
      : sponsorWageBase(weeklyWageBill, reputation) / EconomyEngine.sponsorReputationFactor(reputation)
    const teamId = team.id || team.name || "unknown_team"

    // Determine offer count and tier distribution based on reputation
    let tiers: ("STANDARD" | "PREMIUM" | "ELITE")[]
    if (reputation > 70) {
      tiers = ["STANDARD", "PREMIUM", "PREMIUM", "ELITE", "ELITE"]
    } else if (reputation > 30) {
      const hasTwoPremium = rng.bool(0.5)
      tiers = hasTwoPremium
        ? ["STANDARD", "PREMIUM", "PREMIUM", "ELITE"]
        : ["STANDARD", "STANDARD", "PREMIUM", "ELITE"]
    } else {
      tiers = ["STANDARD", "STANDARD", "PREMIUM"]
    }

    const allCategories: (keyof typeof SponsorGenerator.SPONSOR_NAMES)[] = ["TECH", "ENERGY", "BETTING", "LIFESTYLE"]
    // MARKET-18 (2026-11-28): no offer from a brand the club already has, or
    // one still on its re-sign cooldown: signSponsor would refuse it.
    const baseName = (n: string) => n.replace(/ (Esports|Global)$/, "")
    const usedNames = new Set<string>([
      ...(team.sponsors ?? []).map(sp => baseName(sp.name)),
      ...Object.entries(team.sponsorCooldowns ?? {}).filter(([, until]) => until > currentWeek).map(([n]) => baseName(n)),
    ])

    const offers: SponsorSaveData[] = tiers.map((tier, index) => {
      const offerRng = new SeededRNG(rng.int(1, 2147483646))

      // Pick a category - varied across offers
      const shuffledCategories = offerRng.shuffle(allCategories)
      const category = shuffledCategories[0]
      let name: string
      // Avoid duplicate sponsor names
      const candidates = this.SPONSOR_NAMES[category].filter(n => !usedNames.has(n))
      if (candidates.length > 0) {
        name = candidates[Math.floor(offerRng.next() * candidates.length)]
      } else {
        // Fallback to any unused name from any category
        const allNames = Object.values(this.SPONSOR_NAMES).flat().filter(n => !usedNames.has(n))
        name = allNames.length > 0 ? allNames[Math.floor(offerRng.next() * allNames.length)] : "Generic Esports"
      }
      usedNames.add(name)

      // Value scaling based on reputation band (SPONSOR_TUNING)
      const [low, high] = reputation > 80 ? SPONSOR_TUNING.BASE_RANGE_REP_80
        : reputation > 60 ? SPONSOR_TUNING.BASE_RANGE_REP_60
        : reputation > 40 ? SPONSOR_TUNING.BASE_RANGE_REP_40
        : SPONSOR_TUNING.BASE_RANGE_LOW
      let baseWeekly = offerRng.range(low, high)
      // Where this offer rolled in its band (0..1): spreads the wage cap too,
      // so capped offers of one tier still differ.
      const roll = high > low ? (baseWeekly - low) / (high - low) : 0.5

      // Tier multiplier
      if (tier === "PREMIUM") baseWeekly *= SPONSOR_TUNING.PREMIUM_MULTIPLIER
      if (tier === "ELITE") baseWeekly *= SPONSOR_TUNING.ELITE_MULTIPLIER
      baseWeekly = Math.floor(baseWeekly)

      // B7: category brand profile — a non-cash weekly trade-off so the choice
      // isn't just "biggest number". Cash already scales with tier; the brand
      // decides the side-effects (and betting pays a premium for its baggage).
      let brandEffect: SponsorSaveData["brandEffect"]
      if (category === "BETTING") {
        baseWeekly = Math.floor(baseWeekly * 1.3) // controversial money pays more
        brandEffect = { reputationPerWeek: -0.3, moralePerWeek: -0.3 }
      } else if (category === "ENERGY") {
        brandEffect = { followerGrowthPerWeek: 300 }
      } else if (category === "LIFESTYLE") {
        brandEffect = { followerGrowthPerWeek: 500, reputationPerWeek: 0.2, moralePerWeek: 0.2 }
      } // TECH stays neutral
      // MARKET-03: the cap is per tier (and carries the betting premium), so
      // it no longer flattens every offer to one figure.
      const spread = 1 - SPONSOR_TUNING.OFFER_CAP_SPREAD + 2 * SPONSOR_TUNING.OFFER_CAP_SPREAD * roll
      const wageCap = capBase * SPONSOR_TUNING.TIER_SHARE_OF_WAGE_BILL[tier] * spread
        * (category === "BETTING" ? SPONSOR_TUNING.BETTING_CAP_PREMIUM : 1)
      const hardCap = capBase * SPONSOR_TUNING.MAX_SHARE_OF_WAGE_BILL
      if (Number.isFinite(wageCap)) baseWeekly = Math.min(baseWeekly, Math.floor(Math.min(wageCap, hardCap)))

      // Contract duration: 12-52 weeks
      let duration: number
      if (tier === "ELITE") duration = offerRng.int(36, 52)
      else if (tier === "PREMIUM") duration = offerRng.int(20, 36)
      else duration = offerRng.int(12, 24)

      // Requirements
      let req = "None"
      if (tier === "PREMIUM") req = "Top 30 Ranking"
      if (tier === "ELITE") req = "Top 10 Ranking or Major Participant"

      // Goals
      const goalRng = () => offerRng.next()
      const goals = this.generateGoals(tier, goalRng, currentWeek, teamId)
      // Make goal IDs unique per offer index
      goals.forEach((g, gi) => { g.id = `goal_${teamId}_${currentWeek}_${tier}_${index}_${gi}` })

      return {
        id: `offer_${teamId}_${currentWeek}_${tier}_${index}`,
        name: `${name} ${tier === "ELITE" ? "Global" : "Esports"}`,
        tier,
        weeklyPayout: baseWeekly,
        remainingWeeks: duration,
        requirements: req,
        goals,
        brandEffect
      }
    })

    // MARKET-02: a higher tier never pays less than a lower one in the same
    // week (the per-offer roll and the betting premium could put a Premium or a
    // betting Standard above an Elite). Lower tiers are all within the hard
    // cap, so lifting a higher tier to their best keeps it within the cap too.
    const rank = { STANDARD: 0, PREMIUM: 1, ELITE: 2 } as const
    for (const tier of ["PREMIUM", "ELITE"] as const) {
      const floor = Math.max(0, ...offers.filter(o => rank[o.tier] < rank[tier]).map(o => o.weeklyPayout))
      for (const o of offers) if (o.tier === tier && o.weeklyPayout < floor) o.weeklyPayout = floor
    }
    return offers
  }

  private static generateGoals(
    tier: "STANDARD" | "PREMIUM" | "ELITE",
    rng: () => number,
    currentWeek: number,
    teamId: string
  ) {
    const goals = []
    const count = tier === "ELITE" ? 3 : tier === "PREMIUM" ? 2 : 1

    const potentialGoals = [
      { desc: "Win Matches", target: 5, bonus: 5000 },
      { desc: "Gain Followers", target: 1000, bonus: 2000 },
      { desc: "Win Tournament maps", target: 10, bonus: 8000 },
      { desc: "Maintain Morale > 80", target: 4, bonus: 3000 } // target is weeks
    ]

    const availableTemplates = [...potentialGoals]
    for (let i = 0; i < count; i++) {
      if (availableTemplates.length === 0) break
      const templateIndex = Math.floor(rng() * availableTemplates.length)
      const template = availableTemplates.splice(templateIndex, 1)[0]
      const multiplier = tier === "ELITE" ? 5 : tier === "PREMIUM" ? 2 : 1

      goals.push({
        id: `goal_${teamId}_${currentWeek}_${tier}_${i}`,
        description: template.desc,
        target: template.target * multiplier,
        current: 0,
        bonusPayout: template.bonus * multiplier,
        isCompleted: false
      })
    }

    return goals
  }
}
