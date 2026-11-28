"use client"

/**
 * Team facilities / sponsors / equipment / merch slice.
 *
 * Five actions for upgrading and monetizing the team org:
 *
 *   - upgradeFacility — build a new facility (TRAINING / RECOVERY /
 *     FANZONE / TACTICAL) at $10k or level up an existing one (cost
 *     scales linearly at $25k × current level, max level 5). Posts a
 *     FACILITY news item on success.
 *
 *   - signSponsor — sign one of the available sponsor offers. Caps at
 *     3 sponsors total, 1 per tier, rejects PREMIUM unless world rank
 *     ≤30, rejects ELITE unless team has S_TIER trophy / participation /
 *     top-10 ranking. Removes the offer from sponsorOffers on success.
 *
 *   - purchaseEquipment — delegate to EquipmentManager (static import
 *     instead of the lazy require previously used).
 *
 *   - upgradeMerchStore — level up the team's merch store (capped at 5).
 *     Cost doubles each level starting from $50k (50k → 100k → 200k…).
 *     Logs a MERCH expense.
 *
 *   - toggleMerchItem — add/remove an item from activeMerchItems.
 *     BUG FIX: previously the add path never set result.success=true,
 *     so adding an item silently reported "Team not found". Now both
 *     branches set the correct success message.
 */

import { liveText, tRefEn } from "@/lib/i18n"
import type { SliceCreator } from "@/store/types"
import type { SponsorSaveData, FacilitySaveData } from "@/engine/save-types"
import { EquipmentManager } from "@/engine/equipment-manager"
import { nextDeterministicId, nextRandomInt, parseBoundedInt, MAX_CONTRACT_LENGTH_WEEKS } from "@/store/utils/helpers"

import { FACILITY_TYPES } from "@/engine/organization-effects"

import { formatCurrency } from "@/lib/utils-extended"
import { newsText } from "@/lib/news-ref"
import { proRunsNoClub, proStaffRunRefusal } from "@/store/utils/pro-guard"
import { syncClubGoals } from "@/store/utils/club-goals-sync"
const MAX_FACILITY_LEVEL = 5
const FACILITY_BUILD_COST = 10_000
const FACILITY_UPGRADE_BASE_COST = 25_000
const FACILITY_MONTHLY_COST_EXPONENT = 1.25
const FACILITY_MONTHLY_COST_MULTIPLIER = 2000

const MAX_SPONSORS_PER_TEAM = 3
const PREMIUM_TIER_RANK_THRESHOLD = 30
const ELITE_TIER_RANK_THRESHOLD = 10

const MAX_MERCH_STORE_LEVEL = 5
const MERCH_BASE_UPGRADE_COST = 50_000

// Upper bound for a signed sponsor's weekly payout. Legit generated offers
// top out well under this (ELITE betting at max reputation ≈ $910k); the
// ceiling exists only to reject crafted/corrupt payloads.
const MAX_SPONSOR_WEEKLY_PAYOUT = 5_000_000

// Store-level required to activate each merch line. Mirrors the UI unlock
// table (app/finances/page.tsx) so the fan-income conversion bonus can't be
// farmed by activating locked lines through a direct store call.
const MERCH_ITEM_REQUIRED_LEVEL: Record<string, number> = {
    JERSEY: 1,
    HOODIE: 2,
    CAP: 3,
    CHAIR: 4,
    KEYBOARD: 5,
}

const NEWS_FEED_CAP = 50

function getFacilityDescription(type: string, level: number): string {
    switch (type) {
        case "TRAINING":
            if (level === 1) return "Basic gaming booths for daily practice."
            if (level === 2) return "Upgraded setup with a dedicated analysts corner."
            if (level === 3) return "Professional academy with private practice rooms."
            if (level === 4) return "State-of-the-art lab with bio-metric feedback."
            if (level === 5) return "The Empire Training Center: Apex of esports."
            return "Inactive"
        case "RECOVERY":
            if (level === 1) return "Basic rest area with snacks and drinks."
            if (level === 2) return "Chill zone with gaming chairs and lounges."
            if (level === 3) return "Health suite with physical therapy equipment."
            if (level === 4) return "Performance kitchen and dedicated sleep pods."
            if (level === 5) return "Empire Wellness Retreat: Specialist recovery support."
            return "Inactive"
        case "FANZONE":
            if (level === 1) return "Small local fan club booth."
            if (level === 2) return "Official team store and media studio."
            if (level === 3) return "Interactive museum and fan experience hub."
            if (level === 4) return "Global flagship store and content mansion."
            if (level === 5) return "Empire Fan Plaza: Global cultural center."
            return "Inactive"
        case "TACTICAL":
            if (level === 1) return "Whiteboard and projector setup."
            if (level === 2) return "VOD review station with basic software."
            if (level === 3) return "War room with multi-screen data analysis."
            if (level === 4) return "Data-driven strategic simulator."
            if (level === 5) return "Empire Command Hub: Advanced tactical training."
            return "Inactive"
        default:
            return "Professional facility"
    }
}

export interface TeamFacilitiesActions {
    upgradeFacility: (teamId: string, facilityType: string) => { success: boolean; message: string }
    signSponsor: (teamId: string, sponsor: SponsorSaveData) => { success: boolean; message: string }
    purchaseEquipment: (catalogId: string) => { success: boolean; error?: string }
    upgradeMerchStore: (teamId: string) => { success: boolean; message: string }
    toggleMerchItem: (teamId: string, itemType: string) => { success: boolean; message: string }
}

export const createTeamFacilitiesSlice: SliceCreator<TeamFacilitiesActions> = (set, get) => ({
    upgradeFacility: (teamId, facilityType) => {
        let result = { success: false, message: "Upgrade failed." }
        set((state) => {
            if (proRunsNoClub(state)) { result = proStaffRunRefusal(); return }
            // Always look up via state.teams inside producers. The Map
            // index can't share a draft with the array slot under Immer,
            // so mutations through _teamIndex.get() silently fail to
            // reach state.teams[i] — see store-mutation-propagation test.
            const team = state.teams.find(t => t.id === teamId)
            if (!team || team.id !== state.playerTeamId) {
                result = { success: false, message: "Team not found." }
                return
            }

            if (!FACILITY_TYPES.some(type => type === facilityType) || !Number.isFinite(team.budget)) {
                result = { success: false, message: "Invalid facility or club budget." }; return
            }
            if (!team.facilities) team.facilities = []
            const facility = team.facilities.find(f => f.type === facilityType)

            if (facility) {
                // Upgrade path: cost scales linearly with current level.
                if (!Number.isInteger(facility.level) || facility.level < 1 || facility.level >= MAX_FACILITY_LEVEL) {
                    result = { success: false, message: liveText({ key: "lv.facMax", params: { facility: { key: `fac.${facilityType}.name` } } }) }
                    return
                }
                const cost = facility.level * FACILITY_UPGRADE_BASE_COST
                if (team.budget < cost) {
                    result = { success: false, message: liveText({ key: "lv.needFunds", params: { amount: formatCurrency(cost, "$", false) } }) }
                    return
                }

                team.budget -= cost
                facility.level += 1
                facility.description = getFacilityDescription(facility.type, facility.level)
                facility.monthlyCost = Math.floor(
                    Math.pow(facility.level, FACILITY_MONTHLY_COST_EXPONENT) * FACILITY_MONTHLY_COST_MULTIPLIER
                )

                // Economy invariant #5: ledger the one-time upgrade cost (only
                // the merch upgrade was ledgered before; facility build/upgrade
                // silently left the books).
                state.financeLedger.push({
                    id: nextDeterministicId(state, "fin_fac_upgrade", facilityType, facility.level),
                    week: state.currentWeek,
                    teamId: team.id,
                    type: "EXPENSE",
                    category: "FACILITIES",
                    amount: cost,
                    // SQUAD-26: the facility's name, not its enum (lib/stored-text.ts translates it back).
                    description: tRefEn({ key: "svd.p.facilityUpgrade", params: { facility: { key: `fac.${facility.type}.name` }, level: facility.level } }),
                    balance: team.budget,
                })

                state.newsFeed.unshift({
                    id: nextDeterministicId(state, "news_fac", facilityType, facility.level),
                    ...newsText(
                        { key: "nw.facUp.t", params: { team: team.name, facility: { key: `fac.${facility.type}.name` } } },
                        { key: "nw.facUp.c", params: { team: team.name, facility: { key: `fac.${facility.type}.name` }, level: facility.level } },
                    ),
                    category: "FACILITY",
                    teamId: team.id,
                    week: state.currentWeek, day: state.currentDay,
                    engagement: {
                        likes: nextRandomInt(state, 100, 599),
                        views: nextRandomInt(state, 1000, 5999),
                    },
                })
                if (state.newsFeed.length > NEWS_FEED_CAP) state.newsFeed.pop()
                result = { success: true, message: liveText({ key: "lv.facUp", params: { facility: { key: `fac.${facility.type}.name` }, level: facility.level } }) }
                return
            }

            // Build path: brand-new facility starts at level 1.
            if (team.budget < FACILITY_BUILD_COST) {
                result = { success: false, message: liveText({ key: "lv.needFunds", params: { amount: formatCurrency(FACILITY_BUILD_COST, "$", false) } }) }
                return
            }
            team.budget -= FACILITY_BUILD_COST
            team.facilities.push({
                id: nextDeterministicId(state, "fac", facilityType),
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                type: facilityType as any,
                level: 1,
                description: getFacilityDescription(facilityType, 1),
                monthlyCost: 2000,
            } as FacilitySaveData)

            state.financeLedger.push({
                id: nextDeterministicId(state, "fin_fac_build", facilityType),
                week: state.currentWeek,
                teamId: team.id,
                type: "EXPENSE",
                category: "FACILITIES",
                amount: FACILITY_BUILD_COST,
                description: tRefEn({ key: "svd.p.facilityBuild", params: { facility: { key: `fac.${facilityType}.name` } } }),
                balance: team.budget,
            })

            state.newsFeed.unshift({
                id: nextDeterministicId(state, "news_fac_new", facilityType),
                ...newsText(
                    { key: "nw.facNew.t", params: { team: team.name, facility: { key: `fac.${facilityType}.name` } } },
                    { key: "nw.facNew.c", params: { team: team.name, facility: { key: `fac.${facilityType}.name` } } },
                ),
                category: "FACILITY",
                teamId: team.id,
                week: state.currentWeek, day: state.currentDay,
                engagement: {
                    likes: nextRandomInt(state, 50, 349),
                    views: nextRandomInt(state, 500, 3499),
                },
            })
            if (state.newsFeed.length > NEWS_FEED_CAP) state.newsFeed.pop()
            result = { success: true, message: liveText({ key: "lv.facBuilt", params: { facility: { key: `fac.${facilityType}.name` } } }) }
        })
        if (result.success) syncClubGoals(get, set) // club goals tick at the action
        return result
    },

    signSponsor: (teamId, sponsor) => {
        let result = { success: false, message: "Sponsor signing failed." }
        set((state) => {
            if (proRunsNoClub(state)) { result = proStaffRunRefusal(); return }
            const team = state.teams.find(t => t.id === teamId)
            if (!team || team.id !== state.playerTeamId) {
                result = { success: false, message: "Team not found." }
                return
            }

            const offer = (state.sponsorOffers || []).find(o =>
                sponsor.id ? o.id === sponsor.id : (o.name === sponsor.name && o.tier === sponsor.tier)
            )
            if (!offer) {
                result = { success: false, message: "That sponsor offer is no longer available." }
                return
            }
            sponsor = offer
            if (!["STANDARD", "BASIC", "PREMIUM", "ELITE"].includes(sponsor.tier)) { result = { success: false, message: "Invalid sponsor tier." }; return }
            if (!team.sponsors) team.sponsors = []

            // Slot cap.
            if (team.sponsors.length >= MAX_SPONSORS_PER_TEAM) {
                result = { success: false, message: "All sponsor slots are full." }
                return
            }
            // One per tier; one per name (covers re-clicking the same offer).
            if (team.sponsors.some(s => String(s.tier).replace("BASIC", "STANDARD") === String(sponsor.tier).replace("BASIC", "STANDARD"))) {
                result = { success: false, message: liveText({ key: "lv.sponsorTierTaken", params: { tier: { key: `sp.tier.${String(sponsor.tier).replace("BASIC", "STANDARD")}` } } }) }
                return
            }
            if (team.sponsors.some(s => s.name === sponsor.name)) {
                result = { success: false, message: "This sponsor is already signed." }
                return
            }
            // Re-sign cooldown after a contract lapses (anti-cycling).
            const cooldownWeek = team.sponsorCooldowns?.[sponsor.name]
            if (typeof cooldownWeek === "number" && cooldownWeek > state.currentWeek) {
                result = { success: false, message: liveText({ key: "lv.sponsorCooldown", params: { sponsor: sponsor.name, weeks: { key: "sl.weeks", count: cooldownWeek - state.currentWeek } } }) }
                return
            }

            // Tier gating by world ranking + tournament achievements.
            const ranking = team.worldRanking || 999
            if (sponsor.tier === "PREMIUM" && ranking > PREMIUM_TIER_RANK_THRESHOLD) {
                result = { success: false, message: liveText({ key: "lv.premiumReq", params: { rank: PREMIUM_TIER_RANK_THRESHOLD } }) }
                return
            }
            if (sponsor.tier === "ELITE") {
                const hasMajorTrophy = (team.trophies || []).some(t => t.tier === "S_TIER")
                const hasMajorParticipation = state.completedMatches.some(match => {
                    if (match.homeTeamId !== teamId && match.awayTeamId !== teamId) return false
                    if (!match.tournamentId) return false
                    const tournament = state.tournaments.find(t => t.id === match.tournamentId)
                    return tournament?.tier === "S_TIER"
                })
                const isTopRanked = ranking <= ELITE_TIER_RANK_THRESHOLD
                if (!hasMajorTrophy && !hasMajorParticipation && !isTopRanked) {
                    result = { success: false, message: liveText({ key: "lv.eliteReq", params: { rank: ELITE_TIER_RANK_THRESHOLD } }) }
                    return
                }
            }

            // Hardening: resolve the sponsor from the live offer pool instead of
            // trusting the caller-supplied object. Every real signing goes
            // through state.sponsorOffers; an offer absent from the pool is a
            // crafted/stale payload. Like every peer economy action, clamp the
            // numeric fields through parseBoundedInt so a bogus weeklyPayout
            // can't be spread through unchecked and pay out forever.
            const payoutCheck = parseBoundedInt(offer.weeklyPayout, "Sponsor payout", 0, MAX_SPONSOR_WEEKLY_PAYOUT)
            if (!payoutCheck.ok) {
                result = { success: false, message: payoutCheck.message }
                return
            }
            const weeksCheck = parseBoundedInt(offer.remainingWeeks, "Sponsor duration", 1, MAX_CONTRACT_LENGTH_WEEKS)
            if (!weeksCheck.ok) {
                // Reject like payoutCheck — the old floor-only fallback let an
                // out-of-range remainingWeeks land uncapped in the saved sponsor.
                result = { success: false, message: weeksCheck.message }
                return
            }

            const normalizedSponsor: SponsorSaveData = {
                ...offer,
                id: offer.id || nextDeterministicId(state, "spon", offer.tier, offer.name),
                weeklyPayout: payoutCheck.value,
                remainingWeeks: weeksCheck.value,
                signedWeek: state.currentWeek,
                followerCheckpoint: team.followers || 0,
                lastProcessedWeek: undefined,
            }

            team.sponsors.push(normalizedSponsor)
            // Remove from the available offers pool so the UI doesn't show it
            // as still pickable after signing. Match on id when present, else
            // fall back to name+tier (offers are unique by name) so an id-less
            // offer can't linger as still-pickable.
            state.sponsorOffers = state.sponsorOffers.filter(o =>
                sponsor.id ? o.id !== sponsor.id : !(o.name === sponsor.name && o.tier === sponsor.tier)
            )
            result = { success: true, message: liveText({ key: "lv.sponsorSigned", params: { sponsor: normalizedSponsor.name } }) }
        })
        if (result.success) syncClubGoals(get, set) // club goals tick at the action
        return result
    },

    purchaseEquipment: (catalogId) => {
        let result: { success: boolean; error?: string } = { success: false, error: "" }
        set((state) => {
            if (proRunsNoClub(state)) { result = { success: false, error: proStaffRunRefusal().message }; return }
            const team = state.teams.find(t => t.id === state.playerTeamId)
            if (!team || team.id !== state.playerTeamId) {
                result = { success: false, error: "Team not found" }
                return
            }
            // EquipmentManager debits team.budget internally. Capture the delta and
            // ledger it here — every budget mutation needs a FinanceLedgerEntry
            // (economy invariant #5); the one-time purchase was previously unledgered.
            const budgetBefore = team.budget
            result = EquipmentManager.purchaseEquipment(team, catalogId, state.currentWeek)
            const cost = budgetBefore - team.budget
            if (result.success && cost > 0 && state.financeLedger) {
                state.financeLedger.push({
                    id: `exp_equip_${state.currentWeek}_${team.id}_${catalogId}_${state.financeLedger.length}`,
                    week: state.currentWeek,
                    teamId: team.id,
                    type: "EXPENSE",
                    category: "FACILITIES",
                    amount: cost,
                    // SQUAD-26: the item's name, not its catalog id.
                    description: tRefEn({ key: "svd.p.equipment", params: { item: { key: `gear.item.${catalogId}` } } }),
                    balance: team.budget,
                })
            }
        })
        return result
    },

    upgradeMerchStore: (teamId) => {
        let result = { success: false, message: "" }
        set((state) => {
            if (proRunsNoClub(state)) { result = proStaffRunRefusal(); return }
            const team = state.teams.find(t => t.id === teamId)
            if (!team || team.id !== state.playerTeamId) {
                result = { success: false, message: "Team not found" }
                return
            }

            const currentLevel = team.merchStoreLevel || 1
            if (currentLevel >= MAX_MERCH_STORE_LEVEL) {
                result = { success: false, message: liveText({ key: "lv.storeMax", params: { max: MAX_MERCH_STORE_LEVEL } }) }
                return
            }

            // Cost doubles per level: 50k → 100k → 200k → 400k → 800k.
            const cost = MERCH_BASE_UPGRADE_COST * Math.pow(2, currentLevel - 1)
            if (team.budget < cost) {
                result = { success: false, message: liveText({ key: "lv.needFunds", params: { amount: formatCurrency(cost, "$", false) } }) }
                return
            }

            team.budget -= cost
            team.merchStoreLevel = currentLevel + 1
            // MARKET-09 (2026-11-17): the line this level unlocks goes on sale with it
            // (lines cost nothing to sell, so there is no reason to wait).
            team.activeMerchItems ??= []
            for (const [item, level] of Object.entries(MERCH_ITEM_REQUIRED_LEVEL)) {
                if (level === team.merchStoreLevel && !team.activeMerchItems.includes(item)) team.activeMerchItems.push(item)
            }

            state.financeLedger.push({
                // Include the new level: a player can upgrade several levels in
                // one week (each a separate click), and a week-only id would
                // collide, violating the ledger's unique-id invariant.
                id: `exp_merch_up_${state.currentWeek}_${teamId}_${team.merchStoreLevel}`,
                week: state.currentWeek,
                teamId: teamId,
                type: "EXPENSE",
                // MARKET-14 (2026-11-28): with the store's income ("Merch"), not under facilities.
                category: "MERCH",
                amount: cost,
                description: `Merch Store Upgrade to Level ${team.merchStoreLevel}`,
                balance: team.budget,
            })

            result = { success: true, message: liveText({ key: "lv.storeUp", params: { level: team.merchStoreLevel } }) }
        })
        return result
    },

    toggleMerchItem: (teamId, itemType) => {
        // Bug fix: the previous inline implementation never updated result
        // on the "add" branch, so adding an item silently returned
        // success=false with "Team not found". Both branches now report
        // the correct outcome.
        let result = { success: false, message: "Team not found" }
        set((state) => {
            if (proRunsNoClub(state)) { result = proStaffRunRefusal(); return }
            const team = state.teams.find(t => t.id === teamId)
            if (!team || team.id !== state.playerTeamId) return

            if (!team.activeMerchItems) team.activeMerchItems = []

            if (team.activeMerchItems.includes(itemType)) {
                // Deactivation is always allowed (also lets a player clear an
                // item unlocked at a level they've since... not applicable, but
                // harmless and avoids trapping stale items).
                team.activeMerchItems = team.activeMerchItems.filter(i => i !== itemType)
                result = { success: true, message: liveText({ key: "lv.merchOff", params: { item: { key: `merch.${itemType}` } } }) }
            } else {
                // Gate activation on merch-store level at the action layer — the
                // UI disables locked buttons, but a direct store call could
                // otherwise activate all five lines at level 1 to farm the full
                // +20% fan-income conversion bonus without paying for the levels.
                const requiredLevel = MERCH_ITEM_REQUIRED_LEVEL[itemType]
                if (requiredLevel === undefined) {
                    result = { success: false, message: `Unknown merch item.` }
                    return
                }
                const level = team.merchStoreLevel || 1
                if (level < requiredLevel) {
                    result = { success: false, message: liveText({ key: "lv.merchLocked", params: { item: { key: `merch.${itemType}` }, level: requiredLevel } }) }
                    return
                }
                team.activeMerchItems.push(itemType)
                result = { success: true, message: liveText({ key: "lv.merchOn", params: { item: { key: `merch.${itemType}` } } }) }
            }
        })
        return result
    },
})
