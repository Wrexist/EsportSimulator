/**
 * Sponsor tier gates as the Sponsors screen shows them (progression A4,
 * NEWPLAYER-14). The rules are signSponsor's (store/slices/
 * team-facilities-slice.ts PREMIUM_TIER_RANK_THRESHOLD and
 * ELITE_TIER_RANK_THRESHOLD; the computer clubs use the same in
 * engine/ai/infrastructure.ts): Premium needs a top-30 world ranking, Elite
 * a top-10 ranking, a Major title or a Major appearance. A test checks the
 * numbers against the store, so this text cannot promise what the store
 * does not enforce.
 */

import type { SponsorSaveData } from "@/engine/save-types"
import { t, tn } from "@/lib/i18n"

export const PREMIUM_RANK = 30
export const ELITE_RANK = 10
/** worldRanking fallback the store uses for an unranked club. */
const UNRANKED = 999

export interface SponsorGates {
    /** World ranking, or UNRANKED. */
    ranking: number
    premiumOpen: boolean
    eliteOpen: boolean
}

export function sponsorTierGates(input: { worldRanking?: number; hasMajorTrophy: boolean; hasMajorAppearance: boolean }): SponsorGates {
    const ranking = input.worldRanking || UNRANKED
    return {
        ranking,
        premiumOpen: ranking <= PREMIUM_RANK,
        eliteOpen: ranking <= ELITE_RANK || input.hasMajorTrophy || input.hasMajorAppearance,
    }
}

/** True when this offer's tier is still locked for the club (not a slot, name or cooldown lock). */
export function tierLocked(offer: Pick<SponsorSaveData, "tier">, gates: SponsorGates): boolean {
    return (offer.tier === "PREMIUM" && !gates.premiumOpen) || (offer.tier === "ELITE" && !gates.eliteOpen)
}

/**
 * One line for the tiers still locked, e.g. "Premium unlocks at top 30 ·
 * Elite at top 10 or a Major appearance · you are #158". Null when both are open.
 */
export function lockedTiersText(gates: SponsorGates): string | null {
    if (gates.premiumOpen && gates.eliteOpen) return null
    const params = { premium: PREMIUM_RANK, elite: ELITE_RANK }
    const rules = !gates.premiumOpen && !gates.eliteOpen ? t("sp.locks.both", params)
        : !gates.premiumOpen ? t("sp.locks.premium", params)
        : t("sp.locks.elite", params)
    return gates.ranking >= UNRANKED ? rules : t("sp.locks.withRank", { rules, rank: gates.ranking })
}

/** The folded row for offers whose tier is locked: "2 locked offers · Premium unlocks at …". */
export function lockedOffersText(count: number, gates: SponsorGates): string | null {
    const rules = lockedTiersText(gates)
    if (count <= 0 || !rules) return null
    return t("sp.locks.offers", { offers: tn("sp.locks.count", count), rules })
}
