"use client"

/**
 * Transfer & contract slice.
 *
 * Six actions managing roster moves and contracts:
 *
 *   - transferPlayer — the workhorse. Handles release-to-FA, full
 *     trades, and free-agent signings. Validates fees + contracts,
 *     enforces strategic-refusal (won't trade to a near-future opponent),
 *     destination-roster cap (7), source/destination team budget,
 *     destination-already-owns guards. Updates ledger, transfer history,
 *     news feed, synergy, and (if player team) Steam achievement.
 *
 *   - listPlayerForTransfer / unlistPlayerForTransfer — toggle the
 *     `forSale` flag with bounded listing price.
 *
 *   - acceptTransferOffer — AI is offering for one of our players. Computes
 *     a tier-scaled salary + tournament-OVR-aware contract length, then
 *     delegates to transferPlayer. Refuses on match-week. Detects
 *     "sold for more than bought" for PROFIT_MASTER achievement.
 *
 *   - renewContract — +10% salary, +52 weeks. Requires 26 weeks of
 *     runway against the delta.
 *
 *   - releasePlayer — the manager releases one of his senior players: the
 *     rest of the contract is paid at once (engine/roster-rules.ts) and the
 *     player becomes a free agent. Never below a starting five.
 *
 *   - promotePlayer — academy → senior roster. Drops the academy entry,
 *     clears any roster-slot mapping, creates a basic contract.
 */

import { liveText } from "@/lib/i18n"
import type { SliceCreator, StoreState } from "@/store/types"
import type { GameSave, TeamSaveData } from "@/engine/save-types"
import { fillAIRosterToFive } from "@/engine/ai/club-budget"
import { checkAchievements } from "@/engine/steam-service"
import { academyHeldPlayerIds, recruitmentBudget, recruitmentSalary } from "@/engine/recruitment"
import { renewalSalary } from "@/engine/personality"
import { AI_SQUAD_TUNING } from "@/lib/balance-tuning"
import { soundManager } from "@/lib/sound-manager"
import { applyRosterChangePenalty } from "@/engine/chemistry-engine"
import { recalculateTeamSynergy } from "@/engine/processors/team-synergy-recalc"
import { getBoardSanctionedFee } from "@/engine/board-expectations"
import {
    nextDeterministicId,
    parseBoundedInt,
    MAX_TRANSFER_FEE,
    MAX_PLAYER_SALARY_PER_WEEK,
    MAX_CONTRACT_LENGTH_WEEKS,
} from "@/store/utils/helpers"

import { formatCurrency } from "@/lib/utils-extended"
import { CLAUSE_TUNING, sanitizeClauseFields, settleSellOn, type NewContractTerms } from "@/engine/contract-clauses"
import { releaseSettlement, SENIOR_ROSTER_MAX, SENIOR_ROSTER_MIN, squadFullMessage, strategicRefusalWeek } from "@/engine/roster-rules"
import { newsText } from "@/lib/news-ref"
import { proRunsNoClub, proStaffRunRefusal } from "@/store/utils/pro-guard"
import { syncClubGoals } from "@/store/utils/club-goals-sync"
import { freeAgentRefusal } from "@/engine/free-agent-level"
const MAX_ROSTER_SIZE = SENIOR_ROSTER_MAX
const RENEWAL_RUNWAY_WEEKS = 26
const RENEWAL_EXTENSION_WEEKS = 52
const NEWS_FEED_CAP = 50
const MAX_FUTURE_WEEK = 100_000

const PROMOTION_CONTRACT_WEEKS_REMAINING = 104
const PROMOTION_SALARY_RATIO = 20_000 / 100
const PROMOTION_BUYOUT_RATIO = 400_000 / 100

export interface TransferContractActions {
    transferPlayer: (
        playerId: string,
        fromTeamId: string | null,
        toTeamId: string,
        fee: number,
        newContract?: NewContractTerms,
    ) => { success: boolean; message?: string }
    listPlayerForTransfer: (playerId: string, price: number) => void
    unlistPlayerForTransfer: (playerId: string) => void
    /** `sellOn`: take a lower fee for a share of his next transfer fee (G13). */
    acceptTransferOffer: (eventId: string, options?: { sellOn?: boolean }) => void
    renewContract: (playerId: string) => void
    promotePlayer: (playerId: string) => void
    releasePlayer: (playerId: string) => { success: boolean; message: string }
}

/**
 * SQUAD-23: a player who leaves the managed club stays well known to it: an
 * Expert report from this week, so his profile doesn't fall back to an
 * unscouted range a minute after he played for you. A better report is kept.
 */
const SCOUT_RANKS = ["BASIC", "ADVANCED", "EXPERT", "ELITE"] as const
function rememberFormerPlayer(state: StoreState, playerId: string): void {
    state.scoutedPlayers = state.scoutedPlayers || []
    const entry = state.scoutedPlayers.find(s => s.playerId === playerId)
    if (!entry) state.scoutedPlayers.push({ playerId, scoutedWeek: state.currentWeek, scoutLevel: "EXPERT" })
    else if (SCOUT_RANKS.indexOf(entry.scoutLevel) < SCOUT_RANKS.indexOf("EXPERT")) {
        entry.scoutLevel = "EXPERT"
        entry.scoutedWeek = state.currentWeek
    }
}

/**
 * Take a player off a club's roster into free agency: contract ended,
 * listing and role training cleared, synergy recomputed, and the standard
 * roster-change chemistry penalty. Shared by the free release path of
 * transferPlayer and the manager's paid release.
 */
function releaseToFreeAgency(state: StoreState, team: TeamSaveData, playerId: string): void {
    team.rosterIds = team.rosterIds.filter(id => id !== playerId)
    // Released player can't be in active role training.
    if (team.activeRoleTraining) {
        const hadTraining = team.activeRoleTraining.some(t => t.playerId === playerId)
        team.activeRoleTraining = team.activeRoleTraining.filter(t => t.playerId !== playerId)
        if (hadTraining) {
            team.trainingSlotsUsed = Math.max(0, (team.trainingSlotsUsed || 0) - 1)
        }
    }
    recalculateTeamSynergy(team, state.players)
    // A release is a roster change: apply the standard chemistry
    // penalty + lastRosterChangeWeek bump, consistent with the
    // trade path and academy promotions. Without this a release
    // was "free" chemistry-wise and never reset the roster
    // stability clock (weekly chemistry growth + LOYAL_TEAM).
    applyRosterChangePenalty(team, state.currentWeek, 1)
    state.contracts = state.contracts.filter(c => c.playerId !== playerId || c.teamId !== team.id)
    const releasedPlayer = state.players.find(p => p.id === playerId)
    if (releasedPlayer) {
        releasedPlayer.forSale = false
        releasedPlayer.transferListingPrice = undefined
        releasedPlayer.weeksOnTransferList = undefined
    }
}

export const createTransferContractSlice: SliceCreator<TransferContractActions> = (set, get) => ({
    transferPlayer: (playerId, fromTeamId, toTeamId, fee, newContract) => {
        const before = get()
        if (proRunsNoClub(before) && (toTeamId === before.playerTeamId || fromTeamId === before.playerTeamId
            || !!before.teams.find(t => t.id === before.playerTeamId)?.rosterIds.includes(playerId))) return proStaffRunRefusal()
        let result: { success: boolean; message?: string } = { success: false, message: "Unknown error" }
        set((state) => {
            // === Release-to-Free-Agency path ===
            // Triggered by the UI passing toTeamId === "FA".
            if (toTeamId === "FA") {
                const sourceTeam = fromTeamId && fromTeamId !== "FA"
                    ? (state.teams.find(t => t.id === fromTeamId))
                    : state.teams.find(t => t.rosterIds.includes(playerId))
                if (!sourceTeam?.rosterIds.includes(playerId) || !state.players.some(p => p.id === playerId)) {
                    result = { success: false, message: "Player is not on the source team's roster." }
                    return
                }
                releaseToFreeAgency(state, sourceTeam, playerId)
                result = { success: true, message: "Player released to free agency" }
                return
            }

            // === Trade / Signing path ===
            const toTeam = state.teams.find(t => t.id === toTeamId)
            if (!toTeam) {
                result = { success: false, message: "Target team not found" }
                return
            }

            const feeValidation = parseBoundedInt(fee, "Transfer fee", 0, MAX_TRANSFER_FEE)
            if (!feeValidation.ok) {
                result = { success: false, message: feeValidation.message }
                return
            }
            const normalizedFee = feeValidation.value

            const transferPlayerRecord = state.players.find(p => p.id === playerId)
            if (!transferPlayerRecord) {
                result = { success: false, message: "Player not found" }
                return
            }
            if (academyHeldPlayerIds(state).has(playerId)) {
                result = { success: false, message: "This player belongs to an academy. Use academy promotion; they are not a free agent." }
                return
            }
            if (transferPlayerRecord.isRetired) {
                result = { success: false, message: liveText({ key: "lv.retired", params: { name: transferPlayerRecord.nickname } }) }
                return
            }

            if (fromTeamId && fromTeamId !== "FA" && fromTeamId === toTeamId) {
                result = { success: false, message: "Cannot transfer a player to the same team" }
                return
            }

            if (toTeam.rosterIds.includes(playerId)) {
                result = { success: false, message: "Player is already on the destination team" }
                return
            }
            if (toTeam.rosterIds.length >= MAX_ROSTER_SIZE) {
                result = {
                    success: false,
                    message: toTeam.id === state.playerTeamId
                        ? squadFullMessage(toTeam.rosterIds.length)
                        : `${toTeam.name} roster is full (max ${MAX_ROSTER_SIZE} players)`,
                }
                return
            }

            // FA-signing of a player who's actually owned: refuse with the owner's name.
            let fromTeam: TeamSaveData | null = null
            if (!fromTeamId || fromTeamId === "FA") {
                const currentOwner = state.teams.find(t => t.rosterIds.includes(playerId))
                if (currentOwner) {
                    result = { success: false, message: liveText({ key: "lv.ownedBy", params: { club: currentOwner.name } }) }
                    return
                }
                // B8 (MARKET-12): a free agent won't join a club far below his level
                // (engine/free-agent-level.ts; the deal panel says so before any offer).
                const levelRefusal = freeAgentRefusal(state, transferPlayerRecord, toTeam)
                if (levelRefusal) {
                    result = { success: false, message: liveText({ key: "terms.levelRefusal", params: { name: transferPlayerRecord.nickname, level: levelRefusal.level, club: levelRefusal.clubLevel } }) }
                    return
                }
            } else {
                // Real source team — also run the strategic-refusal check.
                fromTeam = state.teams.find(t => t.id === fromTeamId)
                    ?? null
                if (!fromTeam) {
                    result = { success: false, message: "Source team not found" }
                    return
                }
                if (!fromTeam.rosterIds.includes(playerId)) {
                    result = { success: false, message: "Player is not on the source team roster" }
                    return
                }
                // SQUAD-04: a sale may not break the managed club's starting
                // five (the same quorum releasePlayer enforces).
                if (fromTeam.id === state.playerTeamId && fromTeam.rosterIds.length <= SENIOR_ROSTER_MIN) {
                    result = { success: false, message: liveText({ key: "lv.minRosterSell", params: { min: SENIOR_ROSTER_MIN } }) }
                    return
                }

                // Strategic refusal: won't trade to a team we're playing in the next 3 weeks
                // (engine/roster-rules.ts; the deal panel states the same rule up front).
                const week = strategicRefusalWeek(state.scheduledMatches, state.currentWeek, fromTeamId, toTeamId)
                if (week !== null) {
                    result = {
                        success: false,
                        message: liveText({ key: "lv.rivalReject", params: { week } }),
                    }
                    return
                }
            }

            // Validate any inbound contract.
            let normalizedContract: NewContractTerms | undefined
            if (!newContract) {
                result = { success: false, message: "Agree a player contract before completing the signing." }
                return
            }
            if (newContract) {
                const salaryValidation = parseBoundedInt(newContract.salaryPerWeek, "Contract salary", 1, MAX_PLAYER_SALARY_PER_WEEK)
                if (!salaryValidation.ok) { result = { success: false, message: salaryValidation.message }; return }
                const startWeekValidation = parseBoundedInt(newContract.startWeek, "Contract start week", 0, MAX_FUTURE_WEEK)
                if (!startWeekValidation.ok) { result = { success: false, message: startWeekValidation.message }; return }
                const endWeekValidation = parseBoundedInt(newContract.endWeek, "Contract end week", 1, MAX_FUTURE_WEEK)
                if (!endWeekValidation.ok) { result = { success: false, message: endWeekValidation.message }; return }
                const buyoutValidation = parseBoundedInt(newContract.buyout, "Contract buyout", 0, MAX_TRANSFER_FEE)
                if (!buyoutValidation.ok) { result = { success: false, message: buyoutValidation.message }; return }

                if (endWeekValidation.value <= startWeekValidation.value) {
                    result = { success: false, message: "Contract end week must be after start week" }
                    return
                }
                if (endWeekValidation.value - startWeekValidation.value > MAX_CONTRACT_LENGTH_WEEKS) {
                    result = { success: false, message: "Contract length exceeds maximum allowed duration" }
                    return
                }

                if (startWeekValidation.value !== state.currentWeek || endWeekValidation.value <= state.currentWeek) {
                    result = { success: false, message: "A new signing must start this week and expire in a future week." }
                    return
                }
                normalizedContract = {
                    salaryPerWeek: salaryValidation.value,
                    startWeek: startWeekValidation.value,
                    endWeek: endWeekValidation.value,
                    buyout: buyoutValidation.value,
                    ...sanitizeClauseFields(newContract),
                }
            }

            // Destination must be able to afford the fee.
            if (!Number.isFinite(toTeam.budget) || toTeam.budget < normalizedFee) {
                result = { success: false, message: liveText({ key: "lv.cantAfford", params: { club: toTeam.name } }) }
                return
            }

            // Board war-chest (player team buying only): a doubting board
            // won't sanction blowing the budget on one blockbuster fee.
            if (toTeamId === state.playerTeamId && normalizedFee > 0) {
                const sanction = getBoardSanctionedFee(state.boardState, toTeam.budget)
                if (normalizedFee > sanction.maxFee) {
                    result = {
                        success: false,
                        message: liveText({ key: "lv.boardCap", params: { fee: formatCurrency(normalizedFee, "$", false), confidence: state.boardState?.confidence ?? "?", max: formatCurrency(sanction.maxFee, "$", false), pct: Math.round(sanction.fraction * 100) } }),
                    }
                    return
                }
            }

            // Apply from-team side: drop roster entry, credit fee, clean training.
            if (fromTeam) {
                fromTeam.rosterIds = fromTeam.rosterIds.filter(id => id !== playerId)
                fromTeam.budget += normalizedFee
                if (fromTeam.id === state.playerTeamId) rememberFormerPlayer(state, playerId)

                if (fromTeam.activeRoleTraining) {
                    const hadTraining = fromTeam.activeRoleTraining.some(t => t.playerId === playerId)
                    fromTeam.activeRoleTraining = fromTeam.activeRoleTraining.filter(t => t.playerId !== playerId)
                    if (hadTraining) {
                        fromTeam.trainingSlotsUsed = Math.max(0, (fromTeam.trainingSlotsUsed || 0) - 1)
                    }
                }
            }

            // Apply to-team side: add to roster, debit fee.
            toTeam.rosterIds.push(playerId)
            // SQUAD-02: the manager signed him for the role on his contract;
            // the weekly role reconciler must not quietly make him a rifler.
            if (toTeamId === state.playerTeamId && transferPlayerRecord.role) transferPlayerRecord.roleLocked = true
            toTeam.budget -= normalizedFee

            // Contract write — drop any existing contracts for this player first
            // so we never end up with two active contracts on the same ID.
            if (normalizedContract) {
                // G13: a club that sold him earlier with a sell-on takes its share of this fee.
                const seller = fromTeam
                if (seller) settleSellOn(state, state.contracts.find(c => c.playerId === playerId && c.teamId === seller.id), transferPlayerRecord.nickname || playerId, normalizedFee)
                state.contracts = state.contracts.filter(c => c.playerId !== playerId)
                state.contracts.push({ playerId, teamId: toTeamId, ...normalizedContract })
            }

            // Always clear the listing flag on a successful move.
            const updatedPlayer = state.players.find(p => p.id === playerId)
            if (updatedPlayer) {
                updatedPlayer.forSale = false
                updatedPlayer.transferListingPrice = undefined
                updatedPlayer.weeksOnTransferList = undefined
            }

            // Ledger entries (paired EXPENSE/INCOME on real trades).
            if (normalizedFee > 0) {
                const playerName = transferPlayerRecord.nickname || playerId
                state.financeLedger.push({
                    id: nextDeterministicId(state, "fin_transfer_out", playerId, toTeamId),
                    week: state.currentWeek,
                    teamId: toTeamId,
                    type: "EXPENSE",
                    category: "TRANSFER_OUT",
                    amount: normalizedFee,
                    description: `${fromTeam ? "Transfer Fee" : "Signing Bonus"}: ${playerName}`,
                    balance: toTeam.budget,
                })

                if (fromTeamId && fromTeamId !== "FA" && fromTeam) {
                    state.financeLedger.push({
                        id: nextDeterministicId(state, "fin_transfer_in", playerId, fromTeamId),
                        week: state.currentWeek,
                        teamId: fromTeamId,
                        type: "INCOME",
                        category: "TRANSFER_IN",
                        amount: normalizedFee,
                        description: `Transfer Received: ${playerName}`,
                        balance: fromTeam.budget,
                    })
                }
            }

            // Transfer history + news headline.
            if (state.transferHistory) {
                const player = state.players.find(p => p.id === playerId)
                let fromName = "Free Agent"
                if (fromTeamId && fromTeamId !== "FA") {
                    const fTeam = state.teams.find(t => t.id === fromTeamId)
                    if (fTeam) fromName = fTeam.name
                }

                state.transferHistory.push({
                    id: `transfer_${state.currentWeek}_${playerId}_${toTeamId}_${state.transferHistory.length}`,
                    week: state.currentWeek,
                    type: "TRANSFER",
                    playerId,
                    playerName: player?.nickname || "Unknown",
                    fromTeamId: fromTeamId || null,
                    fromTeamName: fromName,
                    toTeamId,
                    toTeamName: toTeam.name,
                    fee: normalizedFee,
                })

                state.newsFeed.unshift({
                    id: nextDeterministicId(state, "news_tr", playerId, toTeamId),
                    ...newsText(
                        { key: "nw.joins.t", params: { name: player?.nickname ?? { key: "dl.thePlayer" }, team: toTeam.name } },
                        normalizedFee > 0
                            ? { key: "nw.joins.fee", params: { name: player?.nickname ?? { key: "dl.thePlayer" }, from: fromName, team: toTeam.name, fee: formatCurrency(normalizedFee, "$", false) } }
                            : { key: "nw.joins.free", params: { name: player?.nickname ?? { key: "dl.thePlayer" }, from: fromName, team: toTeam.name } },
                    ),
                    category: "TRANSFER",
                    playerId,
                    teamId: toTeamId,
                    week: state.currentWeek, day: state.currentDay,
                })
                if (state.newsFeed.length > NEWS_FEED_CAP) state.newsFeed.pop()
            }

            // Synergy + roster-change chemistry penalty for both teams.
            const recalcTeams: TeamSaveData[] = [toTeam]
            if (fromTeam) recalcTeams.push(fromTeam)
            for (const team of recalcTeams) {
                recalculateTeamSynergy(team, state.players)
                applyRosterChangePenalty(team, state.currentWeek, 1)
            }
            // Roster invariant (Phase 4.6): an AI club that sells its fifth
            // player replaces him at once, so it never forfeits mid-week.
            if (fromTeam && fromTeam.id !== state.playerTeamId && fromTeam.rosterIds.length === 4) {
                fillAIRosterToFive(state as unknown as GameSave, fromTeam)
            }

            // Steam: First Transfer achievement (player-team only).
            if (toTeamId === state.playerTeamId || (fromTeamId && fromTeamId === state.playerTeamId)) {
                try {
                    checkAchievements({ completedTransfer: true })
                } catch {
                    // Silent fail for achievements — cosmetic only.
                }
            }

            result = { success: true, message: "Transfer successful" }
        })
        // "Sign a player" (and "Field a full starting five") tick at the signing, not at the next check.
        if (result.success && toTeamId === get().playerTeamId) syncClubGoals(get, set)
        return result
    },

    listPlayerForTransfer: (playerId, price) => {
        if (proRunsNoClub(get())) return
        let listed = false
        set((state) => {
            const player = state.players.find(p => p.id === playerId)
            const normalizedPrice = parseBoundedInt(price, "Transfer listing price", 0, MAX_TRANSFER_FEE)
            if (!normalizedPrice.ok || !player) return

            player.forSale = true
            player.transferListingPrice = normalizedPrice.value
            listed = true
        })
        if (listed && typeof window !== "undefined") soundManager.play("transfer")
    },

    unlistPlayerForTransfer: (playerId) => {
        if (proRunsNoClub(get())) return
        set((state) => {
            const player = state.players.find(p => p.id === playerId)
            if (!player) return
            player.forSale = false
            player.transferListingPrice = undefined
        })
    },

    acceptTransferOffer: (eventId, options) => {
        if (proRunsNoClub(get())) return
        const currentState = get()
        const event = currentState.eventsLog.find(e => e.id === eventId)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        if (!event || !event.data || event.type !== "TRANSFER_OFFER" || event.selectedChoiceId) return

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { playerId, teamId, offerAmount: bid } = event.data as any
        // G13: a sell-on share costs a cut of the fee now.
        const offerAmount = options?.sellOn ? Math.round(Number(bid) * (1 - CLAUSE_TUNING.SELL_ON_FEE_CUT)) : bid
        const playerTeamId = get().playerTeamId

        const listed = currentState.players.find(p => p.id === playerId)
        const owner = currentState.teams.find(t => t.rosterIds.includes(playerId))
        const expiresWeek = Number(event.data.expiresWeek ?? event.week + 2)
        if (!listed || listed.isRetired || !listed.forSale || owner?.id !== playerTeamId || currentState.currentWeek >= expiresWeek) {
            set(draft => { const stale = draft.eventsLog.find(e => e.id === eventId); if (stale) { stale.selectedChoiceId = "expired"; stale.acknowledged = true } })
            get().addToast({ message: "This offer is no longer valid: it expired or the player's listing or ownership changed.", type: "warning" })
            return
        }

        // Refuse if we have a match this week — we need the roster intact.
        const freshState = get()
        const hasMatchThisWeek = freshState.scheduledMatches.some(m =>
            m.week === freshState.currentWeek && !m.result &&
            (m.homeTeamId === playerTeamId || m.awayTeamId === playerTeamId)
        )
        if (hasMatchThisWeek) {
            get().addToast({
                message: "Cannot sell player! You have a match scheduled this week.",
                type: "info",
            })
            return
        }

        // Generate the AI's contract offer based on player OVR + buying
        // team tier. Snapshot state once so the three reads come from a
        // consistent point in time + use the O(1) indexes when available.
        const snapshot = get()
        const player = snapshot.players.find(p => p.id === playerId)
        const buyingTeam = snapshot.teams.find(t => t.id === teamId)
        const currentWeek = snapshot.currentWeek

        if (!player || !buyingTeam) return
        const newSalary = recruitmentSalary(player, currentWeek, buyingTeam)
        const contractLength = 52
        if (!recruitmentBudget(snapshot, buyingTeam)(newSalary, offerAmount)) {
            get().addToast({ message: "The buying club can no longer afford this fee and the player's wages. Reject the offer or wait for a new bid.", type: "warning" })
            return
        }

        const transferResult = get().transferPlayer(
            playerId,
            playerTeamId,
            teamId,
            offerAmount,
            {
                salaryPerWeek: newSalary,
                startWeek: currentWeek,
                endWeek: currentWeek + contractLength,
                buyout: Math.round(newSalary * contractLength * 1.5),
                ...(options?.sellOn ? { sellOn: { teamId: playerTeamId!, pct: CLAUSE_TUNING.SELL_ON_SHARE } } : {}),
            },
        )

        if (!transferResult.success) {
            get().addToast({
                message: transferResult.message || "Transfer failed.",
                type: "info",
            })
            return
        }

        // PROFIT_MASTER: sold for more than we originally paid.
        const latestTransferHistory = get().transferHistory
        const originalBuy = [...latestTransferHistory]
            .reverse()
            .find(r => r.playerId === playerId && r.toTeamId === playerTeamId && r.fee > 0)
        if (originalBuy && offerAmount > originalBuy.fee) {
            checkAchievements({ profitableSale: true })
        }

        // Mark the event resolved.
        set((draft) => {
            const liveEvent = draft.eventsLog.find(e => e.id === eventId)
            if (!liveEvent || liveEvent.selectedChoiceId) return
            liveEvent.selectedChoiceId = "accept"
            liveEvent.acknowledged = true
            // MARKET-14 (2026-11-17): the resolved card names what was received
            // (the fee less the sell-on cut) and the share kept.
            if (liveEvent.data) {
                liveEvent.data.receivedFee = offerAmount
                if (options?.sellOn) liveEvent.data.sellOnPct = CLAUSE_TUNING.SELL_ON_SHARE
            }
            if (!draft.acknowledgedEventIds.includes(eventId)) {
                draft.acknowledgedEventIds.push(eventId)
            }
            // MARKET-09: the other open bids for him close with the sale.
            for (const other of draft.eventsLog) {
                if (other.id === eventId || other.type !== "TRANSFER_OFFER" || other.selectedChoiceId) continue
                const data = other.data as { playerId?: string; soldToTeamName?: string } | undefined
                if (!data || data.playerId !== playerId) continue
                other.selectedChoiceId = "sold"
                other.acknowledged = true
                data.soldToTeamName = buyingTeam.name
                if (!draft.acknowledgedEventIds.includes(other.id)) draft.acknowledgedEventIds.push(other.id)
            }
        })

        // Audio cue lands after the state commit so the visual roster +
        // budget changes paint together with the sound. Selling is a sale,
        // not a signing.
        if (typeof window !== "undefined") {
            soundManager.play("sale")
        }
    },

    renewContract: (playerId) => {
        let toastMsg = ""
        let renewed = false
        let toastType: "info" | "warning" = "info"
        set((state) => {
            const contract = state.contracts.find(c => c.playerId === playerId)
            if (!contract) {
                toastMsg = "Contract not found."
                toastType = "warning"
                return
            }
            if (contract.endWeek <= state.currentWeek) {
                toastMsg = "Contract has already expired - sign the player as a free agent instead."
                toastType = "warning"
                return
            }
            // Only the player team can renew its own contracts — guard against a
            // playerId that isn't on the player's roster (the budget gate below
            // is the player team's, so without this it could extend a rival's
            // contract on the player's dime).
            if (contract.teamId !== state.playerTeamId) {
                toastMsg = "You can only renew your own players' contracts."
                toastType = "warning"
                return
            }
            const team = state.teams.find(t => t.id === state.playerTeamId)
            if (!team) return

            // +10% salary (Phase 5.2: Loyal +5%, Mercenary +20%), +52 weeks.
            // Require at least 26 weeks of runway against the *delta* (not the
            // full salary) so renewals aren't gated by absolute wage levels.
            const renewing = state.players.find(p => p.id === playerId)
            const newSalary = renewing ? renewalSalary(renewing, contract.salaryPerWeek, state.currentWeek) : Math.round(contract.salaryPerWeek * AI_SQUAD_TUNING.RENEWAL_SALARY_MULTIPLIER)
            if (!team.rosterIds.includes(playerId)) {
                toastMsg = "Player is no longer on your roster."
                toastType = "warning"
                return
            }
            if (!Number.isSafeInteger(newSalary) || newSalary < 1 || newSalary > MAX_PLAYER_SALARY_PER_WEEK ||
                contract.endWeek + RENEWAL_EXTENSION_WEEKS > MAX_FUTURE_WEEK ||
                contract.endWeek + RENEWAL_EXTENSION_WEEKS - state.currentWeek > MAX_CONTRACT_LENGTH_WEEKS) {
                toastMsg = "Renewal exceeds the maximum salary or remaining contract length."
                toastType = "warning"
                return
            }
            const weeklyCost = newSalary - contract.salaryPerWeek
            const minBudgetNeeded = weeklyCost * RENEWAL_RUNWAY_WEEKS
            if (!Number.isFinite(team.budget) || team.budget < minBudgetNeeded) {
                toastMsg = "Insufficient budget to renew this contract."
                toastType = "warning"
                return
            }

            contract.salaryPerWeek = newSalary
            contract.endWeek += RENEWAL_EXTENSION_WEEKS
            // NOTE: `minBudgetNeeded` is an affordability GATE (require runway
            // against the salary delta), not an upfront fee. It must not be
            // deducted — the raised weekly salary is already charged every week
            // by the finance processor. Deducting it here double-charged the
            // team 26× the delta with no ledger entry.
            toastMsg = "Contract renewed successfully."
            toastType = "info"
            renewed = true
        })
        if (toastMsg) {
            get().addToast({ message: toastMsg, type: toastType })
        }
        if (renewed && typeof window !== "undefined") soundManager.play("contractSign")
    },

    releasePlayer: (playerId) => {
        if (proRunsNoClub(get())) return proStaffRunRefusal()
        let result: { success: boolean; message: string } = { success: false, message: "Player not found." }
        set((state) => {
            const team = state.teams.find(t => t.id === state.playerTeamId)
            const player = state.players.find(p => p.id === playerId)
            // Only the manager's own senior players (AI clubs manage their own rosters).
            if (!team || !player || !team.rosterIds.includes(playerId)) {
                result = { success: false, message: "You can only release players on your own senior roster." }
                return
            }
            if (state.gameOverReason) {
                result = { success: false, message: "Your organization has been dissolved." }
                return
            }
            if (state.activeMatchId) {
                result = { success: false, message: "Finish the match in progress first." }
                return
            }
            if (team.rosterIds.length <= SENIOR_ROSTER_MIN) {
                result = { success: false, message: liveText({ key: "lv.minRoster", params: { min: SENIOR_ROSTER_MIN } }) }
                return
            }
            const contract = state.contracts.find(c => c.playerId === playerId && c.teamId === team.id && c.endWeek > state.currentWeek)
            const cost = releaseSettlement(contract, state.currentWeek)
            if (!Number.isFinite(team.budget) || team.budget < cost.amount) {
                result = {
                    success: false,
                    message: liveText({ key: "lv.releaseCost", params: { name: player.nickname, amount: formatCurrency(cost.amount, "$", false), weeks: { key: "sl.weeks", count: cost.weeksLeft }, wage: formatCurrency(cost.wage, "$", false), budget: formatCurrency(Math.max(0, team.budget || 0), "$", false) } }),
                }
                return
            }

            team.budget -= cost.amount
            if (cost.amount > 0) {
                state.financeLedger.push({
                    id: nextDeterministicId(state, "fin_release", playerId),
                    week: state.currentWeek,
                    teamId: team.id,
                    type: "EXPENSE",
                    category: "WAGES_PLAYER",
                    amount: cost.amount,
                    description: `Contract settlement: ${player.nickname} (${cost.weeksLeft} weeks)`,
                    balance: team.budget,
                })
            }
            const chemistryBefore = team.chemistry ?? 50
            releaseToFreeAgency(state, team, playerId)
            rememberFormerPlayer(state, playerId)
            const chemistryLost = Math.round(chemistryBefore - (team.chemistry ?? 50))
            state.transferHistory = state.transferHistory || []
            state.transferHistory.push({
                id: nextDeterministicId(state, "release", playerId),
                week: state.currentWeek,
                type: "RELEASE",
                playerId,
                playerName: player.nickname,
                fromTeamId: team.id,
                fromTeamName: team.name,
                toTeamId: null,
                toTeamName: "Free Agent",
                fee: 0,
            })
            result = {
                success: true,
                message: cost.amount > 0
                    ? `${player.nickname} released. Paid ${formatCurrency(cost.amount, "$", false)}, the rest of his contract; team chemistry −${chemistryLost}.`
                    : `${player.nickname} released; team chemistry −${chemistryLost}.`,
            }
        })
        if (result.success) {
            const s = get()
            if (s.isInitialized && s.saveId) void s.saveGame?.()?.catch(() => { /* surfaced by saveGame */ })
        }
        return result
    },

    promotePlayer: (playerId) => {
        if (proRunsNoClub(get())) return
        set((state) => {
            const team = state.teams.find(t => t.id === state.playerTeamId)
            if (!team) return

            // Phase 70 academy first: drop entry, clear slot binding, attach contract.
            const academyIdx = state.academyPlayers?.findIndex(p => p.playerId === playerId) ?? -1
            if (academyIdx >= 0 && state.academyPlayers) {
                const academyEntry = state.academyPlayers[academyIdx]
                if (team.rosterIds.length < MAX_ROSTER_SIZE) {
                    state.academyPlayers.splice(academyIdx, 1)

                    if (state.academyRoster) {
                        for (const role of Object.keys(state.academyRoster) as Array<keyof typeof state.academyRoster>) {
                            if (state.academyRoster[role] === academyEntry.id) {
                                state.academyRoster[role] = null
                            }
                        }
                    }
                    team.rosterIds.push(playerId)

                    // Basic contract scaled to player's potential.
                    const playerData = state.players.find(p => p.id === playerId)
                    const potential = playerData?.potential ?? 50
                    state.contracts.push({
                        playerId,
                        teamId: team.id,
                        salaryPerWeek: Math.floor(potential * PROMOTION_SALARY_RATIO),
                        // ContractSaveData uses startWeek/endWeek — the finance
                        // processor expires contracts on `endWeek <= currentWeek`.
                        // Previously this wrote a non-schema `weeksRemaining` with
                        // no endWeek, so promoted players had an undefined endWeek
                        // and their contract never expired (and payroll showed NaN).
                        startWeek: state.currentWeek,
                        endWeek: state.currentWeek + PROMOTION_CONTRACT_WEEKS_REMAINING,
                        buyout: Math.floor(potential * PROMOTION_BUYOUT_RATIO),
                    })

                    // Roster changed: recompute synergy + apply the standard
                    // chemistry penalty, mirroring academy-slice promoteProspect.
                    // Without this the legacy promotion path was "free"
                    // chemistry-wise and never reset lastRosterChangeWeek.
                    recalculateTeamSynergy(team, state.players)
                    applyRosterChangePenalty(team, state.currentWeek, 1)
                }
                return
            }

            // Legacy: youthAcademyIds path (pre-Phase 70 saves).
            if (team.youthAcademyIds?.includes(playerId)) {
                team.youthAcademyIds = team.youthAcademyIds.filter(id => id !== playerId)
                if (team.rosterIds.length < MAX_ROSTER_SIZE) {
                    team.rosterIds.push(playerId)
                    recalculateTeamSynergy(team, state.players)
                    applyRosterChangePenalty(team, state.currentWeek, 1)
                }
            }
        })
    },
})
