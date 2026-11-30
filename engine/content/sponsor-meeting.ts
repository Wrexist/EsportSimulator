/**
 * Signing a sponsor from an inbox answer (first-month story, "two sponsors
 * want a meeting"). The same rules as the Sponsors page (store
 * signSponsor, store/slices/team-facilities-slice.ts): three slots, one deal
 * per tier, one per brand, the re-sign cooldown, Premium only inside the top
 * PREMIUM_RANK and no Elite. The offer is the week's real offer, copied into
 * the answer when the meeting was set up, so the answer still signs it after
 * the weekly offer refresh.
 *
 * Engine safe and pure: no store, no RNG.
 */

import type { SponsorSaveData, TeamSaveData } from "../save-types"

/** Same limits as store/slices/team-facilities-slice.ts (MAX_SPONSORS_PER_TEAM, PREMIUM_TIER_RANK_THRESHOLD, the payout and length bounds). */
export const SPONSOR_SLOTS = 3
export const PREMIUM_RANK = 30
const MAX_WEEKLY_PAYOUT = 5_000_000
const MAX_WEEKS = 52 * 10

const tierOf = (tier: string) => tier.replace("BASIC", "STANDARD")

/** Why the club cannot sign this offer now, or null when it can. */
export function sponsorSignBlock(team: Pick<TeamSaveData, "sponsors" | "sponsorCooldowns" | "worldRanking">, offer: Pick<SponsorSaveData, "name" | "tier" | "weeklyPayout" | "remainingWeeks">, week: number): string | null {
    const sponsors = team.sponsors ?? []
    if (offer.tier !== "STANDARD" && offer.tier !== "PREMIUM") return "tier"
    if (offer.tier === "PREMIUM" && (team.worldRanking || 999) > PREMIUM_RANK) return "rank"
    if (sponsors.length >= SPONSOR_SLOTS) return "slots"
    if (sponsors.some(s => tierOf(String(s.tier)) === tierOf(String(offer.tier)))) return "tierTaken"
    if (sponsors.some(s => s.name === offer.name)) return "signed"
    const cooldown = team.sponsorCooldowns?.[offer.name]
    if (typeof cooldown === "number" && cooldown > week) return "cooldown"
    if (!Number.isSafeInteger(offer.weeklyPayout) || offer.weeklyPayout < 0 || offer.weeklyPayout > MAX_WEEKLY_PAYOUT) return "terms"
    if (!Number.isSafeInteger(offer.remainingWeeks) || offer.remainingWeeks < 1 || offer.remainingWeeks > MAX_WEEKS) return "terms"
    return null
}

/** Sign the offer (checked first); drops it from the live offer pool. Returns false and changes nothing when blocked. */
export function signSponsorOffer(team: TeamSaveData, offer: SponsorSaveData, week: number, offers?: SponsorSaveData[]): boolean {
    if (sponsorSignBlock(team, offer, week)) return false
    if (!team.sponsors) team.sponsors = []
    team.sponsors.push({ ...offer, signedWeek: week, followerCheckpoint: team.followers || 0, lastProcessedWeek: undefined })
    if (offers) {
        for (let i = offers.length - 1; i >= 0; i--) if (offers[i].id === offer.id || offers[i].name === offer.name) offers.splice(i, 1)
    }
    return true
}
