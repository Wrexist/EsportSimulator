"use client"

/**
 * Staff management slice.
 *
 * Four actions for the player team's coaching/analyst/psych staff:
 *
 *   - refreshStaffMarket — regenerate the 20-slot weekly market using
 *     a SeededRNG derived from save.lastRngSeed (deterministic on
 *     re-rolls within the same week).
 *
 *   - hireStaff — sign a market staff member with negotiated terms.
 *     Caps roster at 5 total and 1 per role. Logs the sign-on fee as
 *     an OTHER expense (a one-off, not a wage), posts a news item.
 *
 *   - renewStaffContract — extend an existing staff member's contract
 *     with validated bounds.
 *
 *   - requestStaffMarketRefresh — the manager's Refresh button: free once
 *     per week (staffMarketRefreshWeek), then about one week of the average
 *     market wage (engine/staff-economy.ts), booked as WAGES_STAFF.
 *
 *   - fireStaff — remove a staff member from their team's staffIds
 *     and the global staff array, paying severance (two weeks' wage or the
 *     rest of the contract, WAGES_STAFF). Posts a news item.
 *
 * All write paths use parseBoundedInt against MAX_STAFF_SALARY_PER_WEEK /
 * MAX_CONTRACT_LENGTH_WEEKS / MAX_SIGNING_BONUS so the UI can't smuggle
 * malformed numbers through.
 */

import type { SliceCreator, StoreState } from "@/store/types"
import { StaffGenerator } from "@/engine/staff-generator"
import { SeededRNG, generateSeed } from "@/engine/rng"
import {
    nextDeterministicId,
    nextRandomInt,
    parseBoundedInt,
    MAX_STAFF_SALARY_PER_WEEK,
    MAX_CONTRACT_LENGTH_WEEKS,
    MAX_SIGNING_BONUS,
} from "@/store/utils/helpers"

import { formatCurrency } from "@/lib/utils-extended"
import { liveText, type TextRef, tRefEn } from "@/lib/i18n"
import { staffRefreshCost, staffSeverance } from "@/engine/staff-economy"
import { proRunsNoClub, proStaffRunRefusal } from "@/store/utils/pro-guard"
import { syncClubGoals } from "@/store/utils/club-goals-sync"
const MAX_STAFF_PER_TEAM = 5
const MAX_PER_ROLE = 1
const DEFAULT_CONTRACT_WEEKS = 52
const MARKET_SLOT_COUNT = 20
const NEWS_FEED_CAP = 50

/** A hire or renewal result; `ref` shows the message in the active language. */
export interface StaffResult { success: boolean; message: string; ref?: TextRef }

const failed = (key: string, params?: TextRef["params"]): StaffResult => {
    const ref: TextRef = { key, ...(params ? { params } : {}) }
    return { success: false, message: tRefEn(ref), ref }
}
const TERMS: TextRef = { key: "stf.err.terms" }

export interface StaffManagementActions {
    refreshStaffMarket: () => void
    /** The manager's Refresh: free once per week, then a fee (SQUAD-16). */
    requestStaffMarketRefresh: () => { success: boolean; message: string; cost: number }
    hireStaff: (
        staffId: string,
        terms?: { salary?: number; duration?: number; signingBonus?: number },
    ) => StaffResult
    renewStaffContract: (
        staffId: string,
        salary: number,
        duration: number,
    ) => StaffResult
    fireStaff: (staffId: string) => void
}

/** Regenerate the 20-slot market in place (seeded from lastRngSeed). */
function regenerateMarket(state: Pick<StoreState, "lastRngSeed" | "marketStaff" | "currentWeek">): void {
    const rng = new SeededRNG(state.lastRngSeed ?? generateSeed())
    // Staff released by clubs stay listed (ENGINE-03).
    const released = StaffGenerator.recentlyReleased(state.marketStaff ?? [], state.currentWeek)
    state.marketStaff = [
        ...released,
        ...StaffGenerator.generateWeeklyMarket(
            state.currentWeek,
            Math.max(0, MARKET_SLOT_COUNT - released.length),
            rng,
        ),
    ]
    state.lastRngSeed = rng.getState()
}

export const createStaffManagementSlice: SliceCreator<StaffManagementActions> = (set, get) => ({
    refreshStaffMarket: () => {
        set((state) => { regenerateMarket(state) })
    },

    requestStaffMarketRefresh: () => {
        const state = get()
        if (proRunsNoClub(state)) return { ...proStaffRunRefusal(), cost: 0 }
        const team = state.teams.find(t => t.id === state.playerTeamId)
        if (!team) return { success: false, message: liveText({ key: "lv.staffRefreshNoClub" }), cost: 0 }
        const { free, cost } = staffRefreshCost(state.marketStaff ?? [], state.currentWeek, state.staffMarketRefreshWeek)
        if (!free && (!Number.isFinite(team.budget) || team.budget < cost)) {
            return {
                success: false,
                message: liveText({ key: "lv.staffRefreshFunds", params: { cost: formatCurrency(cost, "$", false), funds: formatCurrency(Math.max(0, team.budget || 0), "$", false) } }),
                cost,
            }
        }
        set((draft) => {
            regenerateMarket(draft)
            draft.staffMarketRefreshWeek = draft.currentWeek
            if (free || cost <= 0) return
            const club = draft.teams.find(t => t.id === draft.playerTeamId)
            if (!club) return
            club.budget -= cost
            draft.financeLedger.push({
                id: nextDeterministicId(draft, "fin_staff_refresh", String(draft.currentWeek)),
                week: draft.currentWeek,
                teamId: club.id,
                type: "EXPENSE",
                category: "WAGES_STAFF",
                amount: cost,
                description: "Staff market refresh",
                balance: club.budget,
            })
        })
        return { success: true, message: liveText({ key: "st.refreshed" }), cost: free ? 0 : cost }
    },

    hireStaff: (staffId, terms) => {
        if (proRunsNoClub(get())) return failed("lv.proStaffRun")
        let result: StaffResult = { success: false, message: "" }
        set((state) => {
            const staffIndex = state.marketStaff.findIndex(s => s.id === staffId)
            if (staffIndex === -1) {
                result = failed("stf.err.notFound")
                return
            }

            const staffMember = state.marketStaff[staffIndex]
            const team = state.teams.find(t => t.id === state.playerTeamId)
            if (!team) return
            if (state.staff.some(s => s.id === staffId) || state.teams.some(t => t.staffIds.includes(staffId))) {
                result = failed("stf.err.employed"); return
            }

            // Negotiated terms or sensible defaults (full salary, 1 year,
            // 2 weeks' salary as sign-on bonus).
            const rawSalary = terms?.salary ?? staffMember.salaryPerWeek
            const rawDuration = terms?.duration ?? DEFAULT_CONTRACT_WEEKS
            const rawSigningFee = terms?.signingBonus ?? (staffMember.salaryPerWeek * 2)

            const salaryValidation = parseBoundedInt(rawSalary, "Staff salary", 1, MAX_STAFF_SALARY_PER_WEEK)
            if (!salaryValidation.ok) {
                result = { success: false, message: salaryValidation.message, ref: TERMS }
                return
            }
            const durationValidation = parseBoundedInt(rawDuration, "Contract duration", 1, MAX_CONTRACT_LENGTH_WEEKS)
            if (!durationValidation.ok) {
                result = { success: false, message: durationValidation.message, ref: TERMS }
                return
            }
            const signingFeeValidation = parseBoundedInt(rawSigningFee, "Signing bonus", 0, MAX_SIGNING_BONUS)
            if (!signingFeeValidation.ok) {
                result = { success: false, message: signingFeeValidation.message, ref: TERMS }
                return
            }

            const salary = salaryValidation.value
            const duration = durationValidation.value
            const signingFee = signingFeeValidation.value

            if (!Number.isFinite(team.budget) || team.budget < signingFee) {
                result = failed("stf.err.funds", { amount: formatCurrency(signingFee, "$", false) })
                return
            }

            // Roster cap + role uniqueness.
            const currentStaff = state.staff.filter(s => s.teamId === team.id)
            if (currentStaff.length >= MAX_STAFF_PER_TEAM) {
                result = failed("stf.err.full", { max: MAX_STAFF_PER_TEAM })
                return
            }
            const roleCount = currentStaff.filter(s => s.role === staffMember.role).length
            if (roleCount >= MAX_PER_ROLE) {
                result = failed("stf.err.role", { role: { key: `staffRole.${staffMember.role}` } })
                return
            }

            team.budget -= signingFee
            state.financeLedger.push({
                id: nextDeterministicId(state, "fin_hire", staffMember.id),
                week: state.currentWeek,
                teamId: team.id,
                type: "EXPENSE",
                // MARKET-14 (2026-11-17): a one-off fee, not a wage; the description names it.
                category: "OTHER",
                amount: signingFee,
                description: `Hired ${staffMember.name} (${staffMember.role}) - Sign-on Fee`,
                balance: team.budget,
            })

            // Move from market into the team's staff list.
            state.marketStaff.splice(staffIndex, 1)
            state.staff.push({
                ...staffMember,
                teamId: team.id,
                salaryPerWeek: salary,
                // yearsRemaining is the legacy field kept for older UI;
                // contractEndWeek is the canonical expiry.
                yearsRemaining: Math.max(1, Math.ceil(duration / 52)),
                contractEndWeek: state.currentWeek + duration,
                signingBonus: signingFee,
                releasedWeek: undefined,
            })
            team.staffIds.push(staffMember.id)

            const hiredTitle: TextRef = { key: "stf.hiredTitle", params: { name: staffMember.name, team: team.name } }
            const hiredBody: TextRef = { key: "stf.hiredBody", params: { name: staffMember.name, team: team.name, role: { key: `staffRole.${staffMember.role}` }, weeks: { key: "sl.weeks", count: duration } } }
            state.newsFeed.unshift({
                id: nextDeterministicId(state, "news_hire", staffMember.id),
                title: tRefEn(hiredTitle),
                content: tRefEn(hiredBody),
                titleRef: hiredTitle,
                contentRef: hiredBody,
                category: "STAFF",
                teamId: team.id,
                week: state.currentWeek, day: state.currentDay,
                engagement: {
                    likes: nextRandomInt(state, 200, 1199),
                    views: nextRandomInt(state, 1000, 10999),
                },
            })
            if (state.newsFeed.length > NEWS_FEED_CAP) state.newsFeed.pop()

            result = { success: true, message: liveText({ key: "lv.hired", params: { name: staffMember.name } }) }
        })
        if (result.success) syncClubGoals(get, set) // "Hire a coach" ticks now
        return result
    },

    renewStaffContract: (staffId, salary, duration) => {
        if (proRunsNoClub(get())) return failed("lv.proStaffRun")
        let result: StaffResult = { success: false, message: "" }
        set((state) => {
            const staff = state.staff.find(s => s.id === staffId && s.teamId === state.playerTeamId)
            if (!staff) {
                result = failed("stf.err.notFound")
                return
            }

            const salaryValidation = parseBoundedInt(salary, "Staff salary", 1, MAX_STAFF_SALARY_PER_WEEK)
            if (!salaryValidation.ok) {
                result = { success: false, message: salaryValidation.message, ref: TERMS }
                return
            }
            const durationValidation = parseBoundedInt(duration, "Contract duration", 1, MAX_CONTRACT_LENGTH_WEEKS)
            if (!durationValidation.ok) {
                result = { success: false, message: durationValidation.message, ref: TERMS }
                return
            }

            const normalizedSalary = salaryValidation.value
            const normalizedDuration = durationValidation.value

            const team = state.teams.find(t => t.id === state.playerTeamId)
            if (!team?.staffIds.includes(staffId) || (staff.contractEndWeek !== undefined && staff.contractEndWeek <= state.currentWeek)) {
                result = failed("stf.err.inactive")
                return
            }
            const reserve = Math.max(0, normalizedSalary - staff.salaryPerWeek) * 26
            if (!Number.isFinite(team.budget) || team.budget < reserve) {
                result = failed("stf.err.reserve")
                return
            }

            staff.salaryPerWeek = normalizedSalary
            staff.contractEndWeek = state.currentWeek + normalizedDuration
            staff.yearsRemaining = Math.max(1, Math.ceil(normalizedDuration / 52))

            result = { success: true, message: "Contract Renewed!" }
        })
        return result
    },

    fireStaff: (staffId) => {
        // Detect missing staff up-front so the caller (typically a
        // ConfirmDialog) can surface a real error message instead of
        // silently no-op'ing a confirmed action.
        const current = get()
        if (proRunsNoClub(current)) throw new Error(proStaffRunRefusal().message)
        const exists = current.staff.some(s => s.id === staffId)
        if (!exists) {
            throw new Error(`Cannot fire staff member: not found (id=${staffId})`)
        }
        if (!current.staff.some(s => s.id === staffId && s.teamId === current.playerTeamId)) {
            throw new Error("You can only release your own staff.")
        }
        // SQUAD-16: severance, checked before anything changes.
        const member = current.staff.find(s => s.id === staffId)!
        const club = current.teams.find(t => t.id === current.playerTeamId)
        const severance = staffSeverance(member, current.currentWeek)
        if (severance.amount > 0 && (!club || !Number.isFinite(club.budget) || club.budget < severance.amount)) {
            throw new Error(`Releasing ${member.name} costs ${formatCurrency(severance.amount, "$", false)} in severance; the club has ${formatCurrency(Math.max(0, club?.budget || 0), "$", false)}.`)
        }

        set((state) => {
            const staffIndex = state.staff.findIndex(s => s.id === staffId)
            if (staffIndex === -1) return

            const staffMember = state.staff[staffIndex]
            const team = state.teams.find(t => t.id === staffMember.teamId)
            if (team) {
                team.staffIds = team.staffIds.filter(id => id !== staffId)
                if (severance.amount > 0) {
                    team.budget -= severance.amount
                    state.financeLedger.push({
                        id: nextDeterministicId(state, "fin_staff_severance", staffId),
                        week: state.currentWeek,
                        teamId: team.id,
                        type: "EXPENSE",
                        category: "WAGES_STAFF",
                        amount: severance.amount,
                        description: `Staff severance: ${staffMember.name}`,
                        balance: team.budget,
                    })
                }
            }
            state.staff.splice(staffIndex, 1)

            const leftTitle: TextRef = { key: "stf.leftTitle", params: { name: staffMember.name, team: team?.name ?? { key: "stf.theClub" } } }
            const leftBody: TextRef = { key: "stf.leftBody", params: { name: staffMember.name, role: { key: `staffRole.${staffMember.role}` } } }
            state.newsFeed.unshift({
                id: nextDeterministicId(state, "news_fire", staffId),
                title: tRefEn(leftTitle),
                content: tRefEn(leftBody),
                titleRef: leftTitle,
                contentRef: leftBody,
                category: "STAFF",
                teamId: team?.id,
                week: state.currentWeek, day: state.currentDay,
                engagement: {
                    likes: nextRandomInt(state, 20, 219),
                    views: nextRandomInt(state, 200, 2199),
                },
            })
            if (state.newsFeed.length > NEWS_FEED_CAP) state.newsFeed.pop()
        })
    },
})
