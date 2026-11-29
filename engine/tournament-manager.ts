import { SeededRNG } from "./rng"
import { cupRunRef, eventText } from "@/lib/news-ref"
import { debug } from "@/lib/debug-logger"
import {
    GameSave,
    TournamentSaveData,
    BracketMatchSaveData,
    TournamentGroupSaveData,
    CompletedMatchSaveData,
    PlayerSaveData,
    TeamSaveData
} from "./save-types"
import { LeagueEngine } from "./league-engine"
import { STAFF_EFFECTS } from "@/types"
import { QualificationEngine } from "./tournament-qualification"
import { eventMatchesTrimmed, getTournamentMVP } from "./tournament-stats"
import { recordOfficialMatch } from "./official-stats"
import { resultForSave } from "./processors/match-detail"
import { resolveTournamentIdentity } from "./circuit-engine"
import { buildSaveIndexes, buildBracketIndex } from "@/store/indexes"
import type { TournamentDefinition } from "@/data/tournament-calendar"
import {
    stableTeamIdNumber,
    bracketMatchSeed,
    resolveCompletedWinner as resolveCompletedWinnerFn,
    normalizeStage as normalizeStageFn,
    getBracketRoundNumber as getBracketRoundNumberFn,
} from "./tournament/seeding-helpers"
import {
    addBracketMatch as addBracketMatchFn,
    assignMatchDay as assignMatchDayFn,
    scheduleBracketMatch as scheduleBracketMatchFn,
} from "./tournament/bracket-scheduling"
import {
    handleOpeningResult as handleOpeningResultFn,
    handleUpperSemiResult as handleUpperSemiResultFn,
    handleUpperFinalResult as handleUpperFinalResultFn,
    handleLowerResult as handleLowerResultFn,
} from "./tournament/double-elim-handlers"
import {
    setupSwissStage as setupSwissStageFn,
    generateSwissRound as generateSwissRoundFn,
    handleSwissResult as handleSwissResultFn,
    generateSwissPlayoffs as generateSwissPlayoffsFn,
    swissOrder,
} from "./tournament/swiss-handlers"
import { setupLeagueSchedule as setupLeagueScheduleFn } from "./tournament/league-schedule"
import { clashes, clubEventWindows, eventWeight, feederSlots, hasRankedInvites, qualifierEntryBlock, rankedInvitees, regionAllows } from "./tournament/qualification-path"
import { isQualificationForTournament } from "./circuit-engine"
import { instanceName } from "@/lib/tournament-instances"

// Lazy-cached require to avoid circular import at module load time
import type { MatchEngine } from "./match-engine"
import type { MatchAnalyzer } from "./match-analyzer"
let _matchEngineInstance: MatchEngine | null = null
let _MatchAnalyzer: typeof MatchAnalyzer | null = null
function getMatchEngine(): MatchEngine {
    if (!_matchEngineInstance) {
        const { MatchEngine } = require("./match-engine")
        _matchEngineInstance = new MatchEngine()
    }
    return _matchEngineInstance!
}
function getMatchAnalyzer(): typeof MatchAnalyzer {
    if (!_MatchAnalyzer) {
        _MatchAnalyzer = require("./match-analyzer").MatchAnalyzer
    }
    return _MatchAnalyzer!
}

/** Winner's net rounds over a series (the rating's margin-of-victory input). */
function roundDifferential(result: { maps?: Array<{ homeScore?: number; awayScore?: number }> }, homeWon: boolean): number {
    let home = 0, away = 0
    for (const m of result.maps ?? []) { home += m.homeScore || 0; away += m.awayScore || 0 }
    return homeWon ? home - away : away - home
}

/** Get coach tactical bonus for a team from save data */
function getCoachTacticalBonus(save: GameSave, team: { staffIds: string[] }): number {
    const coach = save.staff?.find(s => team.staffIds?.includes(s.id) && s.role === "coach")
    return coach ? STAFF_EFFECTS.COACH.tacticBonus(coach.level) : 0
}

/**
 * A final place. Teams knocked out in the same round get consecutive
 * positions (prize tables are per position) and share a block
 * `tiedFrom`..`tiedThrough` (QF losers 5-8, Round-of-16 losers 9-16).
 */
export type Placement = { teamId: string, position: number, tiedFrom?: number, tiedThrough?: number }

/**
 * Circuit points for a place. Teams in one shared block get the same points:
 * the block's average, so the total handed out stays the same. Without this
 * the bracket slot decided who got 600 and who 400 for the same
 * quarter-final exit.
 */
export function circuitPointsForPlacement(table: Record<number, number>, placement: Placement): number {
    const first = placement.tiedFrom ?? placement.position
    const last = Math.max(first, placement.tiedThrough ?? placement.position)
    let total = 0
    for (let pos = first; pos <= last; pos++) total += table[pos] ?? 0
    return Math.round(total / (last - first + 1))
}

export class TournamentManager {
    /** Generate an elimination event if the eliminated team is the player's team */
    private static notifyPlayerElimination(save: GameSave, tournament: TournamentSaveData, teamId: string): void {
        if (teamId !== save.playerTeamId) return
        const elimId = `elim_${tournament.id}_${save.currentWeek}`
        if (save.eventsLog.some(e => e.id === elimId)) return
        save.eventsLog.unshift({
            id: elimId,
            type: "MEDIA",
            week: save.currentWeek,
            data: {
                ...eventText({ key: "evn.elim.t" }, { key: "evn.elim.m", params: { event: cupRunRef(tournament) ?? tournament.name } }),
                tournamentId: tournament.id
            },
            acknowledged: false
        })
    }

    private static resolveCompletedWinner(
        completed: CompletedMatchSaveData,
        homeTeamId?: string,
        awayTeamId?: string,
    ): string | undefined {
        return resolveCompletedWinnerFn(completed, homeTeamId, awayTeamId)
    }

    static repairTournamentProgression(save: GameSave, tournamentId?: string): void {
        const idx = buildSaveIndexes(save)
        const tournaments = tournamentId
            ? save.tournaments.filter(t => t.id === tournamentId)
            : save.tournaments

        tournaments.forEach((tournament) => {
            if (!tournament.playoffBracket || tournament.playoffBracket.length === 0) return

            let guard = 0
            let changed = true
            while (changed && guard < 20) {
                changed = false
                guard++

                const byId = new Map<string, BracketMatchSaveData>(
                    tournament.playoffBracket.map(match => [match.id, match])
                )

                const orderedMatches = [...tournament.playoffBracket].sort((a, b) => {
                    if ((a.week || 0) !== (b.week || 0)) return (a.week || 0) - (b.week || 0)
                    return a.id.localeCompare(b.id)
                })

                for (const match of orderedMatches) {
                    // Backfill from completed records if available.
                    const completedRecord = idx.completedMatchIndex.get(match.id) ?? save.completedMatches.find(m => m.id === match.id)
                    if (completedRecord && !match.isCompleted) {
                        const resolvedWinner = this.resolveCompletedWinner(completedRecord, match.homeTeamId, match.awayTeamId)
                        if (resolvedWinner) {
                            match.isCompleted = true
                            match.winnerId = resolvedWinner
                            if (match.homeTeamId && match.awayTeamId) {
                                match.loserId = resolvedWinner === match.homeTeamId ? match.awayTeamId : match.homeTeamId
                            }
                            save.scheduledMatches = save.scheduledMatches.filter(m => m.id !== match.id)
                            this.routeRepairedProgression(save, tournament, match, resolvedWinner, match.loserId)
                            changed = true
                        }
                        continue
                    }

                    if (match.isCompleted) continue

                    // Repair participant assignment from source winners.
                    if ((!match.homeTeamId || !match.awayTeamId) && match.sourceMatchIds && match.sourceMatchIds.length > 0) {
                        const sourceMatches = match.sourceMatchIds
                            .map(id => byId.get(id))
                            .filter((m): m is BracketMatchSaveData => !!m)

                        for (let slot = 0; slot < 2; slot++) {
                            const source = sourceMatches[slot]
                            const participant = source?.isCompleted
                                ? (match.stage === "3rd Place Decider" ? source.loserId : source.winnerId)
                                : undefined
                            const key = slot === 0 ? 'homeTeamId' : 'awayTeamId'
                            if (!match[key] && participant) {
                                match[key] = participant
                                changed = true
                            }
                        }
                    }

                    if (!match.homeTeamId || !match.awayTeamId) continue

                    // Invalid self-match branch; auto-advance once instead of deadlocking bracket.
                    if (match.homeTeamId === match.awayTeamId) {
                        match.isCompleted = true
                        const autoWinnerId = match.homeTeamId
                        match.winnerId = autoWinnerId
                        save.scheduledMatches = save.scheduledMatches.filter(m => m.id !== match.id)
                        this.handlePlayoffProgression(save, tournament, match, autoWinnerId)
                        changed = true
                        continue
                    }

                    const alreadyScheduled = save.scheduledMatches.some(m => m.id === match.id)
                    const alreadyCompleted = save.completedMatches.some(m => m.id === match.id)
                    if (!alreadyScheduled && !alreadyCompleted) {
                        this.scheduleBracketMatch(save, match)
                        changed = true
                    }
                }
            }

            const grandFinal = tournament.playoffBracket.find(m => m.stage === "Grand Final")
            if (grandFinal?.isCompleted && grandFinal.winnerId && !tournament.isCompleted) {
                tournament.isCompleted = true
                tournament.winnerId = grandFinal.winnerId

                // Calculate Tournament MVP if not already set, and only from
                // the whole event (SMOKEC-06: not from matches left after trimming).
                if (!tournament.mvpPlayerId && !eventMatchesTrimmed(tournament, save.completedMatches)) {
                    const mvp = getTournamentMVP(save.completedMatches, tournament.id, save.players, save.teams)
                    if (mvp) {
                        tournament.mvpPlayerId = mvp.playerId
                        tournament.mvpRating = mvp.avgRating
                    }
                }
            }
        })
    }

    private static addRegistrationQualification(
        save: GameSave,
        tournamentId: string,
        teamId: string,
        qualifiedVia: string
    ): void {
        save.tournamentQualifications = QualificationEngine.registerTeam(
            save.tournamentQualifications,
            tournamentId,
            teamId,
            qualifiedVia
        )
    }

    /**
     * Initialize a new tournament with groups and brackets
     */
    static initializeTournament(
        save: GameSave,
        tournamentId: string,
        teamIds: string[],
        rng: SeededRNG
    ): void {
        const idx = buildSaveIndexes(save)
        const tournament = idx.tournamentIndex.get(tournamentId) ?? save.tournaments.find(t => t.id === tournamentId)
        if (!tournament) {
            debug.error(`[Tournament] initializeTournament failed: Tournament ${tournamentId} not found!`)
            return
        }

        const identity = resolveTournamentIdentity(tournament.id, tournament.startWeek)
        tournament.seriesId = tournament.seriesId || identity.seriesId
        tournament.instanceId = tournament.instanceId || identity.instanceId
        tournament.seasonNumber = tournament.seasonNumber || identity.seasonNumber

        // Safety: Deduplicate team IDs
        const uniqueTeamIds = [...new Set(teamIds)]
        if (uniqueTeamIds.length !== teamIds.length) {
            debug.warn(`[Tournament] Removed ${teamIds.length - uniqueTeamIds.length} duplicate teams from ${tournament.name}`)
        }

        tournament.teamIds = uniqueTeamIds
        tournament.isCompleted = false
        tournament.currentStage = "Bracket"
        tournament.playoffBracket = []

        // 1. Check Format First
        if (tournament.format === "league") {
            tournament.currentStage = "League Play"
            this.setupLeagueSchedule(save, tournament, uniqueTeamIds, rng)
            return
        }

        // Real double-elimination: two GSL-style groups (each an 8-team
        // double-elim producing 1st/2nd/3rd) that feed the playoff bridge
        // (checkAndStartPlayoffs → generatePlayoffs). Requires an even field of
        // >= 16 so each group has the >= 8 teams createDoubleElimGroup needs to
        // build a full upper+lower bracket; otherwise fall back to single-elim.
        if (tournament.format === "double_elim") {
            if (uniqueTeamIds.length >= 16 && uniqueTeamIds.length % 2 === 0) {
                this.setupDoubleElim(save, tournament, uniqueTeamIds, rng)
            } else {
                this.setupGenericBracket(save, tournament, uniqueTeamIds, rng)
            }
            return
        }

        if (tournament.format === "bracket") {
            this.setupGenericBracket(save, tournament, uniqueTeamIds, rng)
            return
        }

        // 2. Initialize Groups/Brackets based on participant count (Swiss for 16/24)
        if (uniqueTeamIds.length === 24) {
            // majors: Preliminary Swiss (16 teams) + Top 8 Legends
            // For now, let's do a 24-team Swiss or 16-team Swiss with 8 byes
            // Better: Simple 16-team Swiss for the current tournament context if 16, 
            // but for 24, we'll do 3 groups of 8 or a 24-team Swiss.
            // USER specifically asked for Swiss.
            tournament.currentStage = "Swiss Stage"
            this.setupSwissStage(save, tournament, uniqueTeamIds, rng)
        } else if (uniqueTeamIds.length === 16) {
            tournament.currentStage = "Swiss Stage"
            this.setupSwissStage(save, tournament, uniqueTeamIds, rng)
        } else {
            // Generic Bracket for all other power-of-2 sizes (8, 32, 64, 128)
            this.setupGenericBracket(save, tournament, uniqueTeamIds, rng)
        }
    }

    private static setupSwissStage(
        save: GameSave,
        tournament: TournamentSaveData,
        teamIds: string[],
        rng: SeededRNG,
    ): void {
        setupSwissStageFn(save, tournament, teamIds, rng)
    }

    private static generateSwissRound(
        save: GameSave,
        tournament: TournamentSaveData,
        roundNum: number,
        rng: SeededRNG,
    ): void {
        generateSwissRoundFn(save, tournament, roundNum, rng)
    }

    /**
     * Real double-elimination setup: split the seeded field into two balanced
     * GSL groups. Each group is an independent 8-team double-elim
     * (createDoubleElimGroup) that resolves to 1st (upper-final winner), 2nd
     * (lower-final winner) and 3rd (lower-final loser); once BOTH groups finish,
     * handleLowerResult → checkAndStartPlayoffs → generatePlayoffs builds the
     * top-6 playoff bracket (QF/SF/GF).
     */
    private static setupDoubleElim(
        save: GameSave,
        tournament: TournamentSaveData,
        teamIds: string[],
        rng: SeededRNG
    ): void {
        tournament.currentStage = "Group Stage"
        tournament.groups = []
        // Snake the seeded field across two balanced groups (1→A, 2→B, 3→A, …).
        const groupA: string[] = []
        const groupB: string[] = []
        teamIds.forEach((id, i) => { (i % 2 === 0 ? groupA : groupB).push(id) })
        tournament.groups.push(this.createDoubleElimGroup(save, tournament, "Group A", groupA, rng))
        tournament.groups.push(this.createDoubleElimGroup(save, tournament, "Group B", groupB, rng))
    }

    private static createDoubleElimGroup(
        save: GameSave,
        tournament: TournamentSaveData,
        groupName: string,
        teamIds: string[],
        rng: SeededRNG
    ): TournamentGroupSaveData {
        const groupId = `${tournament.id}_${groupName.replace(" ", "_")}`
        const matchIds: string[] = []
        const startWeek = tournament.startWeek
        const openingMatchCount = Math.floor(teamIds.length / 2)

        if (teamIds.length < 2 || teamIds.length % 2 !== 0) {
            debug.warn(`[Tournament] createDoubleElimGroup requires even number of teams, got ${teamIds.length}`)
            return { id: groupId, name: groupName, teamIds, matches: [] }
        }

        // Setup Opening Matches (N teams -> N/2 matches)
        for (let i = 0; i < openingMatchCount; i++) {
            const matchId = `${groupId}_opening_${i}`
            const match: BracketMatchSaveData = {
                id: matchId,
                tournamentId: tournament.id,
                stage: `${groupName} Opening`,
                homeTeamId: teamIds[i * 2],
                awayTeamId: teamIds[i * 2 + 1],
                isCompleted: false,
                week: startWeek,
                format: "BO3",
                seed: rng.int(0, 999999),
                sourceMatchIds: []
            }
            this.addBracketMatch(tournament, match)
            this.scheduleBracketMatch(save, match)
            matchIds.push(matchId)
        }

        // Setup Upper Semis (N/2 opening matches -> N/4 upper semi matches)
        const upperSemiCount = Math.floor(openingMatchCount / 2)
        for (let i = 0; i < upperSemiCount; i++) {
            const matchId = `${groupId}_upper_semi_${i}`
            const match: BracketMatchSaveData = {
                id: matchId,
                tournamentId: tournament.id,
                stage: `${groupName} Upper Semi`,
                isCompleted: false,
                week: startWeek + 1,
                format: "BO3",
                seed: rng.int(0, 999999),
                sourceMatchIds: [`${groupId}_opening_${i * 2}`, `${groupId}_opening_${i * 2 + 1}`]
            }
            this.addBracketMatch(tournament, match)
            matchIds.push(matchId)
        }

        // Setup Upper Final (1 match) — only if there are 2+ upper semi matches
        if (upperSemiCount >= 2) {
            const upperFinalId = `${groupId}_upper_final`
            const upperFinal: BracketMatchSaveData = {
                id: upperFinalId,
                tournamentId: tournament.id,
                stage: `${groupName} Upper Final`,
                isCompleted: false,
                week: startWeek + 2,
                format: "BO3",
                seed: rng.int(0, 999999),
                sourceMatchIds: [`${groupId}_upper_semi_0`, `${groupId}_upper_semi_1`]
            }
            this.addBracketMatch(tournament, upperFinal)
            matchIds.push(upperFinalId)
        }

        return {
            id: groupId,
            name: groupName,
            teamIds,
            matches: matchIds
        }
    }

    private static addBracketMatch(tournament: TournamentSaveData, match: BracketMatchSaveData): void {
        addBracketMatchFn(tournament, match)
    }

    private static normalizeStage(stage: string): string {
        return normalizeStageFn(stage)
    }

    private static getBracketRoundNumber(match: BracketMatchSaveData): number {
        return getBracketRoundNumberFn(match)
    }

    /**
     * Simulate pending AI bracket matches, but ONLY from rounds that the player has completed.
     * This prevents bracket skipping by ensuring rounds complete in order.
     */
    private static simulateAllPendingBracketMatches(
        save: GameSave,
        tournament: TournamentSaveData,
        playerTeamId: string,
        rng: SeededRNG
    ): void {
        if (!tournament.playoffBracket) return
        const idx = buildSaveIndexes(save)

        // Find the player's CURRENT incomplete match (earliest incomplete round they're in)
        const playerIncompleteMatches = tournament.playoffBracket.filter(m =>
            !m.isCompleted &&
            (m.homeTeamId === playerTeamId || m.awayTeamId === playerTeamId)
        )

        // Get the player's current round (the earliest incomplete round they need to play)
        let playerCurrentRound = Infinity
        if (playerIncompleteMatches.length > 0) {
            playerCurrentRound = Math.min(...playerIncompleteMatches.map(m => this.getBracketRoundNumber(m)))
        }

        const matchEngine = getMatchEngine()
        const MatchAnalyzer = getMatchAnalyzer()

        // Keep looping until no more matches can be simulated
        // (handles dependency chains where simulating one match enables another)
        let madeProgress = true
        while (madeProgress) {
            madeProgress = false

            for (const bracketMatch of tournament.playoffBracket) {
                // Skip if already completed
                if (bracketMatch.isCompleted || bracketMatch.week > save.currentWeek) continue

                // Skip if missing teams
                if (!bracketMatch.homeTeamId || !bracketMatch.awayTeamId) continue

                // Already decided elsewhere (e.g. a forfeit recorded by the
                // week processor): never play it a second time. Close the row
                // with the recorded winner so the bracket matches the results
                // list and the winner advances.
                const recorded = idx.completedMatchIndex.get(bracketMatch.id) ?? save.completedMatches.find(m => m.id === bracketMatch.id)
                if (recorded) {
                    const recordedWinner = recorded.result?.winnerId
                        || (recorded.result && recorded.result.homeScore !== recorded.result.awayScore
                            ? (recorded.result.homeScore > recorded.result.awayScore ? recorded.homeTeamId : recorded.awayTeamId)
                            : undefined)
                    const recordedLoser = recordedWinner === bracketMatch.homeTeamId ? bracketMatch.awayTeamId : bracketMatch.homeTeamId
                    if (recordedWinner && (recordedWinner === bracketMatch.homeTeamId || recordedWinner === bracketMatch.awayTeamId)) {
                        this.processMatchResult(save, tournament.id, bracketMatch.id, recordedWinner, recordedLoser)
                        madeProgress = madeProgress || bracketMatch.isCompleted
                    }
                    continue
                }

                // Skip player matches
                if (bracketMatch.homeTeamId === playerTeamId || bracketMatch.awayTeamId === playerTeamId) continue

                // ROUND SYNCHRONIZATION: Only simulate AI matches from rounds BEFORE the player's current round
                // This prevents the bracket from skipping ahead while the player is still playing
                const matchRound = this.getBracketRoundNumber(bracketMatch)
                if (matchRound >= playerCurrentRound) {
                    // This match is in the same round or later than the player - wait for player to complete their round
                    continue
                }

                // This is an AI vs AI match from a previous round that's ready to be simulated
                const homeTeam = idx.teamIndex.get(bracketMatch.homeTeamId!) ?? save.teams.find(t => t.id === bracketMatch.homeTeamId)
                const awayTeam = idx.teamIndex.get(bracketMatch.awayTeamId!) ?? save.teams.find(t => t.id === bracketMatch.awayTeamId)
                if (!homeTeam || !awayTeam) continue

                // Same lineup rule as the week processor: injured players
                // don't play. A side without five healthy players is left to
                // the week processor, which records the forfeit.
                const healthy = (team: TeamSaveData) => team.rosterIds
                    .map(id => idx.playerIndex.get(id) ?? save.players.find(p => p.id === id))
                    .filter((p): p is PlayerSaveData => p !== undefined && !p.injury)
                    .slice(0, 5)
                const homePlayers = healthy(homeTeam)
                const awayPlayers = healthy(awayTeam)
                if (homePlayers.length < 5 || awayPlayers.length < 5) continue

                // Simulate the match
                const matchForSim = {
                    id: bracketMatch.id,
                    homeTeamId: bracketMatch.homeTeamId,
                    awayTeamId: bracketMatch.awayTeamId,
                    tournamentId: bracketMatch.tournamentId,
                    stage: bracketMatch.stage,
                    week: bracketMatch.week,
                    format: bracketMatch.format,
                    seed: bracketMatch.seed,
                    day: save.scheduledMatches.find(m => m.id === bracketMatch.id)?.day ?? 5
                }

                const homeTeamStaff = (save.staff || []).filter(s => s.teamId === homeTeam.id)
                const awayTeamStaff = (save.staff || []).filter(s => s.teamId === awayTeam.id)
                const result = matchEngine.simulateMatch(matchForSim, homeTeam, awayTeam, homePlayers, awayPlayers, rng, getCoachTacticalBonus(save, homeTeam), getCoachTacticalBonus(save, awayTeam), homeTeamStaff, awayTeamStaff, save.playerTeamId)

                // Mark as complete
                bracketMatch.isCompleted = true
                const homeWon = result.homeScore > result.awayScore
                bracketMatch.winnerId = homeWon ? homeTeam.id : awayTeam.id
                bracketMatch.loserId = homeWon ? awayTeam.id : homeTeam.id

                // Add to completed matches
                const completedMatch: CompletedMatchSaveData = {
                    ...matchForSim,
                    result: resultForSave(result, matchForSim, save.playerTeamId), // ENGINE-09
                    analysis: MatchAnalyzer.analyze(matchForSim, result, homeTeam.name, awayTeam.name, homePlayers, awayPlayers)
                }
                save.completedMatches.push(completedMatch)
                recordOfficialMatch(save, completedMatch, result, { player: id => idx.playerIndex.get(id), team: id => idx.teamIndex.get(id), tournamentTier: tournament.tier })

                // Remove from scheduled if present
                save.scheduledMatches = save.scheduledMatches.filter(m => m.id !== bracketMatch.id)

                // Update ELO
                const scoreDiff = Math.abs(result.homeScore - result.awayScore)
                LeagueEngine.updateEloAfterMatch(save, bracketMatch.winnerId, bracketMatch.loserId!, scoreDiff, tournament.tier, undefined, undefined,
                    roundDifferential(result, homeWon), { tournamentId: tournament.id, stage: bracketMatch.stage, maps: result.maps?.length ?? 0 })

                // Process progression (assigns winner to next round)
                this.routeRepairedProgression(save, tournament, bracketMatch, bracketMatch.winnerId, bracketMatch.loserId)

                madeProgress = true
            }
        }

    }

    /**
     * Simulate all AI matches in the same stage as the player team
     * This ensures all teams complete their round before anyone advances
     */
    static simulateConcurrentMatches(
        save: GameSave,
        tournamentId: string,
        playerTeamId: string,
        playerMatchStage: string,
        rng: SeededRNG
    ): void {
        const idx = buildSaveIndexes(save)
        const tournament = idx.tournamentIndex.get(tournamentId) ?? save.tournaments.find(t => t.id === tournamentId)
        if (!tournament || !tournament.playoffBracket) return

        // First, simulate ALL pending AI bracket matches (catches stragglers from previous rounds)
        this.simulateAllPendingBracketMatches(save, tournament, playerTeamId, rng)

        // Normalize the player's match stage for comparison
        const playerStageNormalized = this.normalizeStage(playerMatchStage)

        // Find ALL matches in the SAME STAGE that are AI vs AI (regardless of week)
        // Also match by round number from match ID if stage comparison fails
        const playerRoundMatch = playerMatchStage.match(/r(\d+)/i) || (tournamentId + "_" + playerMatchStage).match(/r(\d+)/i)
        const playerRound = playerRoundMatch ? playerRoundMatch[1] : null

        const concurrentMatches = save.scheduledMatches.filter(m => {
            if (m.tournamentId !== tournamentId || m.week > save.currentWeek) return false
            if (m.homeTeamId === playerTeamId || m.awayTeamId === playerTeamId) return false
            // Already has a result (e.g. a forfeit): never play it twice.
            if (idx.completedMatchIndex.has(m.id)) return false

            // Match by stage name
            if (m.stage && this.normalizeStage(m.stage) === playerStageNormalized) return true

            // Also match by round number in match ID (e.g., "tournament_r1_m2")
            if (playerRound) {
                const matchRound = m.id.match(/_r(\d+)_m/i)
                if (matchRound && matchRound[1] === playerRound) return true
            }

            return false
        })

        if (concurrentMatches.length === 0) {
            // Already handled by simulateAllPendingBracketMatches
            return
        }

        const matchEngine = getMatchEngine()

        for (const match of concurrentMatches) {
            const homeTeam = idx.teamIndex.get(match.homeTeamId) ?? save.teams.find(t => t.id === match.homeTeamId)
            const awayTeam = idx.teamIndex.get(match.awayTeamId) ?? save.teams.find(t => t.id === match.awayTeamId)
            if (!homeTeam || !awayTeam) continue

            const homePlayers = homeTeam.rosterIds.map(id => idx.playerIndex.get(id) ?? save.players.find(p => p.id === id)).filter((p): p is PlayerSaveData => p !== undefined)
            const awayPlayers = awayTeam.rosterIds.map(id => idx.playerIndex.get(id) ?? save.players.find(p => p.id === id)).filter((p): p is PlayerSaveData => p !== undefined)

            if (homePlayers.length < 5 || awayPlayers.length < 5) continue

            const homeTeamStaff = (save.staff || []).filter(s => s.teamId === homeTeam.id)
            const awayTeamStaff = (save.staff || []).filter(s => s.teamId === awayTeam.id)
            const result = matchEngine.simulateMatch(match, homeTeam, awayTeam, homePlayers, awayPlayers, rng, getCoachTacticalBonus(save, homeTeam), getCoachTacticalBonus(save, awayTeam), homeTeamStaff, awayTeamStaff, save.playerTeamId)

            const completedMatch: CompletedMatchSaveData = {
                ...match,
                result: resultForSave(result, match, save.playerTeamId), // ENGINE-09
                analysis: getMatchAnalyzer().analyze(match, result, homeTeam.name, awayTeam.name, homePlayers, awayPlayers)
            }

            save.completedMatches.push(completedMatch)
            recordOfficialMatch(save, completedMatch, result, { player: id => idx.playerIndex.get(id), team: id => idx.teamIndex.get(id), tournamentTier: tournament.tier })
            save.scheduledMatches = save.scheduledMatches.filter(m => m.id !== match.id)

            const winnerId = result.homeScore > result.awayScore ? homeTeam.id : awayTeam.id
            const loserId = result.homeScore > result.awayScore ? awayTeam.id : homeTeam.id

            // Process progression for this AI match
            this.processMatchResult(save, tournamentId, match.id, winnerId, loserId)

            // Phase 19: Elo Update (Unified)
            const scoreDiff = Math.abs(result.homeScore - result.awayScore)
            const isDraw = scoreDiff === 0

            // Update Recent Form
            const updateForm = (teamId: string, outcome: "W" | "L" | "D") => {
                const team = idx.teamIndex.get(teamId) ?? save.teams.find(t => t.id === teamId)
                if (team) {
                    if (!team.recentForm) team.recentForm = []
                    team.recentForm.push(outcome)
                    if (team.recentForm.length > 5) team.recentForm.shift()
                }
            }

            if (isDraw) {
                updateForm(homeTeam.id, "D")
                updateForm(awayTeam.id, "D")
            } else {
                updateForm(winnerId, "W")
                updateForm(loserId, "L")

                LeagueEngine.updateEloAfterMatch(
                    save,
                    winnerId,
                    loserId,
                    scoreDiff,
                    tournament.tier,
                    undefined,
                    undefined,
                    roundDifferential(result, winnerId === homeTeam.id),
                    { tournamentId: tournament.id, stage: match.stage, maps: result.maps?.length ?? 0 },
                )
            }
        }
    }

    /**
     * Assign a day (0-6) to a match, avoiding conflicts for the same teams
     * Prefers weekend days (Sat=5, Sun=6, Fri=4) then works backwards
     */
    private static assignMatchDay(
        save: GameSave,
        teamIds: string[],
        week: number,
        preferredDays?: number[],
    ): number {
        return assignMatchDayFn(save, teamIds, week, preferredDays)
    }

    private static scheduleBracketMatch(save: GameSave, match: BracketMatchSaveData): void {
        scheduleBracketMatchFn(save, match)
    }

    /**
     * Simulate a single bracket match immediately (used to progress brackets when sibling match is pending)
     */
    private static simulateSingleBracketMatch(save: GameSave, tournament: TournamentSaveData, bracketMatch: BracketMatchSaveData): void {
        if (!bracketMatch.homeTeamId || !bracketMatch.awayTeamId) return
        if (bracketMatch.isCompleted) return

        const idx = buildSaveIndexes(save)
        const homeTeam = idx.teamIndex.get(bracketMatch.homeTeamId) ?? save.teams.find(t => t.id === bracketMatch.homeTeamId)
        const awayTeam = idx.teamIndex.get(bracketMatch.awayTeamId) ?? save.teams.find(t => t.id === bracketMatch.awayTeamId)
        if (!homeTeam || !awayTeam) {
            debug.warn(`[Tournament] Cannot simulate ${bracketMatch.id}: Teams not found`)
            // Award walkover to whichever team exists
            if (homeTeam && !awayTeam) {
                bracketMatch.winnerId = bracketMatch.homeTeamId
                bracketMatch.isCompleted = true
            } else if (awayTeam && !homeTeam) {
                bracketMatch.winnerId = bracketMatch.awayTeamId
                bracketMatch.isCompleted = true
            }
            return
        }

        const homePlayers = homeTeam.rosterIds.map(id => idx.playerIndex.get(id) ?? save.players.find(p => p.id === id)).filter((p): p is PlayerSaveData => p !== undefined)
        const awayPlayers = awayTeam.rosterIds.map(id => idx.playerIndex.get(id) ?? save.players.find(p => p.id === id)).filter((p): p is PlayerSaveData => p !== undefined)

        if (homePlayers.length < 5 || awayPlayers.length < 5) {
            debug.warn(`[Tournament] Cannot simulate ${bracketMatch.id}: Not enough players (${homePlayers.length} vs ${awayPlayers.length})`)
            // Award walkover to the team with enough players.
            if (homePlayers.length >= 5) {
                bracketMatch.winnerId = bracketMatch.homeTeamId
                bracketMatch.isCompleted = true
            } else if (awayPlayers.length >= 5) {
                bracketMatch.winnerId = bracketMatch.awayTeamId
                bracketMatch.isCompleted = true
            } else {
                // BOTH teams understaffed: bracket would otherwise stall
                // forever waiting for a winner that never arrives. Use a
                // deterministic tiebreaker (higher roster count → higher
                // ELO → coin-flip seeded by match ID) so the bracket
                // progresses and remains reproducible across saves.
                let winnerId: string
                if (homePlayers.length !== awayPlayers.length) {
                    winnerId = homePlayers.length > awayPlayers.length
                        ? bracketMatch.homeTeamId
                        : bracketMatch.awayTeamId
                } else if (homeTeam.elo !== awayTeam.elo) {
                    winnerId = homeTeam.elo > awayTeam.elo
                        ? bracketMatch.homeTeamId
                        : bracketMatch.awayTeamId
                } else {
                    const matchSeed = Array.from(bracketMatch.id).reduce(
                        (acc, ch) => ((acc * 31) + ch.charCodeAt(0)) >>> 0,
                        0,
                    )
                    winnerId = (matchSeed & 1) === 0
                        ? bracketMatch.homeTeamId
                        : bracketMatch.awayTeamId
                }
                debug.warn(`[Tournament] Both teams in ${bracketMatch.id} understaffed (${homePlayers.length} vs ${awayPlayers.length}) — forced walkover to ${winnerId}`)
                bracketMatch.winnerId = winnerId
                bracketMatch.isCompleted = true
            }
            return
        }

        const matchEngine = getMatchEngine()
        const MatchAnalyzer = getMatchAnalyzer()
        const fallbackSeed = Math.max(
            1,
            Array.from(bracketMatch.id).reduce((acc, ch) => ((acc * 31) + ch.charCodeAt(0)) >>> 0, 0)
        )
        const resolvedSeed = (typeof bracketMatch.seed === "number" && bracketMatch.seed > 0)
            ? bracketMatch.seed
            : fallbackSeed
        bracketMatch.seed = resolvedSeed
        const rng = new SeededRNG(resolvedSeed)

        // Create a match object for simulation
        const matchForSim = {
            id: bracketMatch.id,
            homeTeamId: bracketMatch.homeTeamId,
            awayTeamId: bracketMatch.awayTeamId,
            tournamentId: bracketMatch.tournamentId,
            stage: bracketMatch.stage,
            week: bracketMatch.week,
            format: bracketMatch.format,
            seed: bracketMatch.seed
        }

        const homeTeamStaff = (save.staff || []).filter(s => s.teamId === homeTeam.id)
        const awayTeamStaff = (save.staff || []).filter(s => s.teamId === awayTeam.id)
        const result = matchEngine.simulateMatch(matchForSim, homeTeam, awayTeam, homePlayers, awayPlayers, rng, getCoachTacticalBonus(save, homeTeam), getCoachTacticalBonus(save, awayTeam), homeTeamStaff, awayTeamStaff, save.playerTeamId)

        // Mark bracket match as complete
        bracketMatch.isCompleted = true
        const homeWon = result.homeScore > result.awayScore
        bracketMatch.winnerId = homeWon ? homeTeam.id : awayTeam.id
        bracketMatch.loserId = homeWon ? awayTeam.id : homeTeam.id

        // Create completed match record
        const completedMatch: CompletedMatchSaveData = {
            ...matchForSim,
            result: resultForSave(result, matchForSim, save.playerTeamId), // ENGINE-09
            analysis: MatchAnalyzer.analyze(matchForSim, result, homeTeam.name, awayTeam.name, homePlayers, awayPlayers)
        }
        save.completedMatches.push(completedMatch)
        recordOfficialMatch(save, completedMatch, result, { player: id => idx.playerIndex.get(id), team: id => idx.teamIndex.get(id), tournamentTier: tournament.tier })

        // Remove from scheduled if it was there
        save.scheduledMatches = save.scheduledMatches.filter(m => m.id !== bracketMatch.id)

        // Update ELO
        const scoreDiff = Math.abs(result.homeScore - result.awayScore)
        LeagueEngine.updateEloAfterMatch(
            save,
            bracketMatch.winnerId,
            bracketMatch.loserId!,
            scoreDiff,
            tournament.tier,
            undefined,
            undefined,
            roundDifferential(result, homeWon),
            { tournamentId: tournament.id, stage: bracketMatch.stage, maps: result.maps?.length ?? 0 },
        )

        // Process this match's progression (will add winner to next round)
        this.handlePlayoffProgression(save, tournament, bracketMatch, bracketMatch.winnerId, bracketMatch.loserId)
    }

    /**
     * Process match result and move teams forward in the tournament
     */
    static processMatchResult(save: GameSave, tournamentId: string, matchId: string, winnerId: string, loserId: string): void {
        // Only the tournament is needed: a full buildSaveIndexes here walked
        // every player, contract and completed match once per result. The
        // last row with the id wins, as it did in the index.
        let tournament: TournamentSaveData | undefined
        for (let i = save.tournaments.length - 1; i >= 0 && !tournament; i--) {
            if (save.tournaments[i].id === tournamentId) tournament = save.tournaments[i]
        }
        if (!tournament || !tournament.playoffBracket) return

        const bracketMap = buildBracketIndex(tournament.playoffBracket)
        const bracketMatch = bracketMap.get(matchId) ?? tournament.playoffBracket.find((m: BracketMatchSaveData) => m.id === matchId)
        if (!bracketMatch) return

        // Idempotency guard. processMatchResult is called from both
        // atomic-week-processor and tournament-manager.simulateConcurrent,
        // and the same match can flow through both paths in adjacent
        // ticks. Without this check, MVP calculation, qualification and
        // placement would run a second time and double-write tournament
        // state. Re-applying winnerId is fine — re-running progression
        // handlers (handleOpeningResult etc) is not.
        if (bracketMatch.isCompleted) {
            return
        }

        if (winnerId === loserId || ![bracketMatch.homeTeamId, bracketMatch.awayTeamId].includes(winnerId)
            || ![bracketMatch.homeTeamId, bracketMatch.awayTeamId].includes(loserId)) return
        bracketMatch.isCompleted = true
        bracketMatch.winnerId = winnerId
        bracketMatch.loserId = loserId
        // The row keeps the score, so the bracket still reads once the result
        // has left the capped completedMatches list (COMP-09).
        for (let i = save.completedMatches.length - 1; i >= 0; i--) {
            const record = save.completedMatches[i]
            if (record.id !== matchId) continue
            if (record.result) {
                const sameSides = record.homeTeamId === bracketMatch.homeTeamId
                bracketMatch.homeScore = sameSides ? record.result.homeScore : record.result.awayScore
                bracketMatch.awayScore = sameSides ? record.result.awayScore : record.result.homeScore
            }
            break
        }

        // Logical progression
        if (bracketMatch.id.includes("opening")) {
            this.handleOpeningResult(save, tournament, bracketMatch, winnerId, loserId)
        } else if (bracketMatch.id.includes("upper_semi")) {
            this.handleUpperSemiResult(save, tournament, bracketMatch, winnerId, loserId)
        } else if (bracketMatch.id.includes("upper_final")) {
            this.handleUpperFinalResult(save, tournament, bracketMatch, winnerId, loserId)
        } else if (bracketMatch.id.includes("lower")) {
            this.handleLowerResult(save, tournament, bracketMatch, winnerId, loserId)
        } else if (bracketMatch.id.includes("swiss")) {
            this.handleSwissResult(save, tournament, bracketMatch, winnerId, loserId)
        } else {
            // Generic Bracket Progression (QF, SF, Rounds, etc)
            // This handles "Quarter-final", "Semi-final", "Round of 64", etc.
            this.handlePlayoffProgression(save, tournament, bracketMatch, winnerId, loserId)

            // CHECK FOR TOURNAMENT COMPLETION
            if (bracketMatch.stage === "Grand Final" && bracketMatch.isCompleted) {
                tournament.isCompleted = true
                tournament.winnerId = winnerId

                // Calculate Tournament MVP (SMOKEC-06: only from the whole event)
                const mvp = eventMatchesTrimmed(tournament, save.completedMatches) ? null : getTournamentMVP(save.completedMatches, tournament.id, save.players, save.teams)
                if (mvp) {
                    tournament.mvpPlayerId = mvp.playerId
                    tournament.mvpRating = mvp.avgRating
                }


            }
        }
    }

    /**
     * Final places. Teams knocked out in the same round share a block
     * (`tiedFrom`..`tiedThrough`); see Placement and circuitPointsForPlacement.
     */
    static calculatePlacements(save: GameSave, tournament: TournamentSaveData): Placement[] {
        const placements: Placement[] = []

        // Round-robin leagues have no playoff bracket stages (every match is a
        // "League Match"), so final placement is simply the standings order.
        // `standings` is kept sorted by the standings processor's
        // compareStandings (points → wins → head-to-head → map/round diff), so
        // index+1 is the placement. Without this, league prize distribution
        // would only place teams with ≥3 losses (the Swiss-fallback branch
        // below) at positions 9+, leaving the champion with no prize.
        if (tournament.format === "league") {
            if (tournament.standings) {
                tournament.standings.forEach((s, idx) => {
                    placements.push({ teamId: s.teamId, position: idx + 1 })
                })
            }
            return placements
        }

        if (!tournament.playoffBracket) return placements

        // 1. Winner & Runner-up (Grand Final)
        const grandFinal = tournament.playoffBracket.find(m => m.stage === "Grand Final")
        if (grandFinal && grandFinal.isCompleted && grandFinal.winnerId && grandFinal.loserId) {
            placements.push({ teamId: grandFinal.winnerId, position: 1 })
            placements.push({ teamId: grandFinal.loserId, position: 2 })
        }

        // 2. 3rd Place (Decider if exists, else Semis losers)
        const thirdDecider = tournament.playoffBracket.find(m => m.stage === "3rd Place Decider")
        if (thirdDecider && thirdDecider.isCompleted && thirdDecider.winnerId && thirdDecider.loserId) {
            placements.push({ teamId: thirdDecider.winnerId, position: 3 })
            placements.push({ teamId: thirdDecider.loserId, position: 4 })
        } else {
            // Find Semi-final losers — assign positions 3 and 4 sequentially
            const semis = tournament.playoffBracket.filter(m => m.stage.includes("Semi-final"))
            let semiPosition = 3
            semis.forEach(m => {
                if (m.isCompleted && m.loserId) {
                    if (!placements.find(p => p.teamId === m.loserId)) {
                        placements.push({ teamId: m.loserId, position: semiPosition++ })
                    }
                }
            })
        }

        // 3. Quarter-final losers (5th-8th) — assign unique positions
        const qfs = tournament.playoffBracket.filter(m => m.stage.includes("Quarter-final"))
        const qfLosers = qfs.filter(m => m.isCompleted && m.loserId).map(m => m.loserId!)
        let qfPosition = 5
        qfLosers.forEach(loserId => {
            placements.push({ teamId: loserId, position: qfPosition++, tiedFrom: 5, tiedThrough: 4 + qfLosers.length })
        })

        // 3b. Earlier-round losers for pure single-elim brackets.
        // getStageName labels first rounds "Round of N Match X" (16-/32-team
        // majors); their losers had no placement, so a 16-team single-elim left
        // its eight Round-of-16 losers with zero circuit points/prize even though
        // the tier tables (e.g. S_TIER 9-16) and the 16-place prize split define
        // their share. Slot each Round-of-N loser block into the bottom half of
        // that round's field: Round of 16 → 9-16, Round of 32 → 17-32, etc.
        // Within a block, rank by team ELO desc (stronger teams place higher —
        // points differ inside a block, e.g. S_TIER 9-12=200 vs 13-16=100).
        const roundOfLosers = new Map<number, string[]>()
        tournament.playoffBracket.forEach(m => {
            const ro = m.stage.match(/Round of (\d+)/i)
            if (ro && m.isCompleted && m.loserId && !placements.some(p => p.teamId === m.loserId)) {
                const size = parseInt(ro[1], 10)
                const list = roundOfLosers.get(size) ?? []
                list.push(m.loserId)
                roundOfLosers.set(size, list)
            }
        })
        if (roundOfLosers.size > 0) {
            const eloOf = (teamId: string) => {
                const team = save.teams.find(t => t.id === teamId)
                return team?.elo ?? (team?.worldRanking ? 2000 - team.worldRanking : 1000)
            }
            for (const size of [...roundOfLosers.keys()].sort((a, b) => b - a)) {
                const losers = roundOfLosers.get(size)!.sort((a, b) => {
                    const d = eloOf(b) - eloOf(a)
                    return d !== 0 ? d : stableTeamIdNumber(a) - stableTeamIdNumber(b)
                })
                let pos = size / 2 + 1
                const blockStart = pos
                const blockEnd = size / 2 + losers.length
                losers.forEach(teamId => placements.push({ teamId, position: pos++, tiedFrom: blockStart, tiedThrough: blockEnd }))
            }
        }

        // 4. Swiss field — place EVERY remaining participant, not just 3-loss
        // teams. Teams still mid-table when playoffs triggered (wins<3 AND
        // losses<3), and surplus 3-win teams that missed the top-8 cut, used to
        // finish with no placement → no prize, no circuit points. Rank all
        // not-yet-placed standings by record and slot them into the next open
        // positions so the whole Swiss field is rewarded.
        // A two-stage Major places its stage-2 table first, then the clubs
        // that went out in stage 1 (17th-24th).
        if (tournament.format === "swiss" && tournament.standings) {
            const placed = new Set(placements.map(p => p.teamId))
            const remaining: { teamId: string }[] = []
            for (const s of [...swissOrder(tournament.standings), ...swissOrder(tournament.swissStage1 ?? [])]) {
                if (placed.has(s.teamId)) continue
                placed.add(s.teamId)
                remaining.push(s)
            }
            let nextPos = placements.length > 0 ? Math.max(...placements.map(p => p.position)) + 1 : 1
            remaining.forEach(s => placements.push({ teamId: s.teamId, position: nextPos++ }))
        }

        if (tournament.format === "double_elim") {
            const placed = new Set(placements.map(p => p.teamId))
            const eliminationDepth = (teamId: string) => {
                const loss = tournament.playoffBracket?.find(m => m.isCompleted && m.loserId === teamId && m.id.includes('_lower_'))
                return loss?.id.includes('_lower_r2') ? 3 : loss?.id.includes('_lower_semi') ? 2 : 1
            }
            const remaining = tournament.teamIds.filter(id => !placed.has(id)).sort((a, b) =>
                eliminationDepth(b) - eliminationDepth(a) || a.localeCompare(b))
            let position = Math.max(0, ...placements.map(p => p.position)) + 1
            remaining.forEach(teamId => placements.push({ teamId, position: position++ }))
        }

        return placements.sort((a, b) => a.position - b.position)
    }

    private static handleSwissResult(save: GameSave, tournament: TournamentSaveData, match: BracketMatchSaveData, winnerId: string, loserId: string): void {
        handleSwissResultFn(save, tournament, match, winnerId, loserId, {
            setupGenericBracket: (s, t, ids, r, w, keep) => this.setupGenericBracket(s, t, ids, r, w, keep),
            notifyPlayerElimination: (s, t, id) => this.notifyPlayerElimination(s, t, id),
        })
    }

    private static generateSwissPlayoffs(save: GameSave, tournament: TournamentSaveData): void {
        generateSwissPlayoffsFn(save, tournament, {
            setupGenericBracket: (s, t, ids, r, w, keep) => this.setupGenericBracket(s, t, ids, r, w, keep),
            notifyPlayerElimination: (s, t, id) => this.notifyPlayerElimination(s, t, id),
        })
    }

    private static handleOpeningResult(save: GameSave, tournament: TournamentSaveData, match: BracketMatchSaveData, winnerId: string, loserId: string): void {
        handleOpeningResultFn(save, tournament, match, winnerId, loserId)
    }

    private static handleUpperSemiResult(save: GameSave, tournament: TournamentSaveData, match: BracketMatchSaveData, winnerId: string, loserId: string): void {
        handleUpperSemiResultFn(save, tournament, match, winnerId, loserId)
    }

    private static handleUpperFinalResult(save: GameSave, tournament: TournamentSaveData, match: BracketMatchSaveData, winnerId: string, loserId: string): void {
        handleUpperFinalResultFn(save, tournament, match, winnerId, loserId)
    }

    private static handleLowerResult(save: GameSave, tournament: TournamentSaveData, match: BracketMatchSaveData, winnerId: string, loserId: string): void {
        handleLowerResultFn(save, tournament, match, winnerId, loserId, {
            checkAndStartPlayoffs: (s, tid) => this.checkAndStartPlayoffs(s, tid),
            notifyPlayerElimination: (s, t, id) => this.notifyPlayerElimination(s, t, id),
        })
    }

    /**
     * Schedule a bracket match — but if both slots resolved to the SAME team
     * (a degenerate self-match, e.g. two source matches with the same winner),
     * auto-advance the lone team immediately instead of letting
     * scheduleBracketMatch silently drop it, which would stall the bracket
     * until the next repair pass. Mirrors repairTournamentProgression's
     * self-match handling so progression and repair stay in lockstep.
     */
    private static scheduleOrAutoAdvanceBracketMatch(save: GameSave, tournament: TournamentSaveData, m: BracketMatchSaveData): void {
        if (m.homeTeamId && m.awayTeamId && m.homeTeamId === m.awayTeamId) {
            m.isCompleted = true
            m.winnerId = m.homeTeamId
            save.scheduledMatches = save.scheduledMatches.filter(sm => sm.id !== m.id)
            this.handlePlayoffProgression(save, tournament, m, m.homeTeamId)
            return
        }
        this.scheduleBracketMatch(save, m)
    }

    private static handlePlayoffProgression(save: GameSave, tournament: TournamentSaveData, match: BracketMatchSaveData, winnerId: string, loserId?: string): void {
        const nextMatch = tournament.playoffBracket?.find((m: BracketMatchSaveData) => m.stage !== "3rd Place Decider" && m.sourceMatchIds?.includes(match.id))
        if (nextMatch) {
            if (nextMatch.sourceMatchIds?.[0] === match.id) nextMatch.homeTeamId = winnerId
            else nextMatch.awayTeamId = winnerId

            // NOTE: Do NOT auto-simulate sibling matches here!
            // This was causing brackets to skip rounds. Sibling matches should be simulated
            // naturally through the weekly processing or when the player's round is completed.
            // The next match will only be scheduled when BOTH source matches have completed
            // through natural progression.

            // Only schedule the next match if BOTH teams are ready (both source matches completed)
            if (nextMatch.homeTeamId && nextMatch.awayTeamId) this.scheduleOrAutoAdvanceBracketMatch(save, tournament, nextMatch)
        }

        // Special case for 3rd place decider
        if (match.stage.includes("Semi-final") && loserId) {
            const decider = tournament.playoffBracket?.find((m: BracketMatchSaveData) => m.stage === "3rd Place Decider")
            if (decider) {
                if (decider.sourceMatchIds?.[0] === match.id) decider.homeTeamId = loserId
                else decider.awayTeamId = loserId
                if (decider.homeTeamId && decider.awayTeamId) this.scheduleOrAutoAdvanceBracketMatch(save, tournament, decider)
            }
        }

        // ELIMINATION CHECK (Single Elimination)
        // Any loss here = Eliminated (unless it's a 3rd place decider, but even then tournament is over for them)
        // A round-robin league ("League Match" fixtures) also lands here, and
        // a single loss there eliminates no one: the club plays out the
        // league (HOME-04).
        if (loserId && tournament.format !== "league") {
            save.tournamentQualifications = QualificationEngine.updateStatus(
                save.tournamentQualifications,
                tournament.id,
                loserId,
                "ELIMINATED"
            )
            this.notifyPlayerElimination(save, tournament, loserId)
        }
    }

    /**
     * Route a backfilled/repaired bracket match to its FORMAT-SPECIFIC
     * progression handler, mirroring processMatchResult's dispatch.
     *
     * repairTournamentProgression completes matches that never flowed through
     * processMatchResult — most importantly forfeited tournament matches, which
     * the week processor records as completed but does NOT route (it forfeits
     * and `continue`s). Previously repair sent EVERY such match through the
     * generic single-elim handlePlayoffProgression, which for Swiss never
     * updates standings/advances rounds (soft-locking the stage) and for
     * double-elim wrongly ELIMINATES the loser instead of dropping them to the
     * lower bracket. Dispatching by match-id prefix here keeps forfeits (and any
     * other repair-completed match) on the same path as played matches.
     */
    private static routeRepairedProgression(
        save: GameSave,
        tournament: TournamentSaveData,
        match: BracketMatchSaveData,
        winnerId: string,
        loserId?: string,
    ): void {
        const id = match.id
        if (loserId !== undefined) {
            if (id.includes("opening")) { this.handleOpeningResult(save, tournament, match, winnerId, loserId); return }
            if (id.includes("upper_semi")) { this.handleUpperSemiResult(save, tournament, match, winnerId, loserId); return }
            if (id.includes("upper_final")) { this.handleUpperFinalResult(save, tournament, match, winnerId, loserId); return }
            if (id.includes("lower")) { this.handleLowerResult(save, tournament, match, winnerId, loserId); return }
            if (id.includes("swiss")) { this.handleSwissResult(save, tournament, match, winnerId, loserId); return }
        }
        this.handlePlayoffProgression(save, tournament, match, winnerId, loserId)
    }

    private static checkAndStartPlayoffs(save: GameSave, tournamentId: string): void {
        const idx = buildSaveIndexes(save)
        const tournament = idx.tournamentIndex.get(tournamentId) ?? save.tournaments.find(t => t.id === tournamentId)
        if (!tournament || !tournament.groups || tournament.groups.length < 2) return

        const bracketMap = tournament.playoffBracket ? buildBracketIndex(tournament.playoffBracket) : undefined
        const getPlacements = (groupId: string) => {
            const uf = bracketMap?.get(`${groupId}_upper_final`) ?? tournament.playoffBracket?.find((m: BracketMatchSaveData) => m.id === `${groupId}_upper_final`)
            const lf = bracketMap?.get(`${groupId}_lower_final`) ?? tournament.playoffBracket?.find((m: BracketMatchSaveData) => m.id === `${groupId}_lower_final`)
            if (uf?.isCompleted && lf?.isCompleted) {
                return { first: uf.winnerId!, second: lf.winnerId!, third: lf.loserId! }
            }
            return null
        }

        const pA = getPlacements(tournament.groups[0].id)
        const pB = getPlacements(tournament.groups[1].id)

        if (pA && pB) this.generatePlayoffs(save, tournament, pA, pB)
    }

    private static generatePlayoffs(save: GameSave, tournament: TournamentSaveData, pA: { first: string, second: string, third: string }, pB: { first: string, second: string, third: string }): void {
        tournament.currentStage = "Playoffs"
        // Start the playoff bracket the week AFTER the group stage resolved. This
        // only runs from checkAndStartPlayoffs (once both double-elim groups
        // finish), so anchoring to the current week guarantees future-dated
        // matches regardless of how long the group stage took (the old
        // endWeek-1 offset could land in the past).
        const startWeek = save.currentWeek + 1
        // Hashed per career/week/match so the same pairing in a later season
        // gets a fresh stream (fixed 101/102/201/... repeated the winner).
        const seedFor = (matchId: string) => bracketMatchSeed(save, matchId)

        const qf1: BracketMatchSaveData = { id: `${tournament.id}_qf_1`, tournamentId: tournament.id, stage: "Quarter-final 1", homeTeamId: pA.second, awayTeamId: pB.third, isCompleted: false, week: startWeek, format: "BO3", seed: seedFor(`${tournament.id}_qf_1`), sourceMatchIds: [] }
        const qf2: BracketMatchSaveData = { id: `${tournament.id}_qf_2`, tournamentId: tournament.id, stage: "Quarter-final 2", homeTeamId: pB.second, awayTeamId: pA.third, isCompleted: false, week: startWeek, format: "BO3", seed: seedFor(`${tournament.id}_qf_2`), sourceMatchIds: [] }

        this.addBracketMatch(tournament, qf1)
        this.addBracketMatch(tournament, qf2)
        this.scheduleBracketMatch(save, qf1)
        this.scheduleBracketMatch(save, qf2)

        const sf1: BracketMatchSaveData = { id: `${tournament.id}_sf_1`, tournamentId: tournament.id, stage: "Semi-final 1", awayTeamId: pB.first, isCompleted: false, week: startWeek + 1, format: "BO3", seed: seedFor(`${tournament.id}_sf_1`), sourceMatchIds: [qf1.id] }
        const sf2: BracketMatchSaveData = { id: `${tournament.id}_sf_2`, tournamentId: tournament.id, stage: "Semi-final 2", awayTeamId: pA.first, isCompleted: false, week: startWeek + 1, format: "BO3", seed: seedFor(`${tournament.id}_sf_2`), sourceMatchIds: [qf2.id] }
        this.addBracketMatch(tournament, sf1)
        this.addBracketMatch(tournament, sf2)

        this.addBracketMatch(tournament, { id: `${tournament.id}_grand_final`, tournamentId: tournament.id, stage: "Grand Final", isCompleted: false, week: startWeek + 2, format: "BO5", seed: seedFor(`${tournament.id}_grand_final`), sourceMatchIds: [sf1.id, sf2.id] })
        this.addBracketMatch(tournament, { id: `${tournament.id}_3rd_place_decider`, tournamentId: tournament.id, stage: "3rd Place Decider", isCompleted: false, week: startWeek + 2, format: "BO3", seed: seedFor(`${tournament.id}_3rd_place_decider`), sourceMatchIds: [sf1.id, sf2.id] })
    }

    private static setupGenericBracket(
        save: GameSave,
        tournament: TournamentSaveData,
        teamIds: string[],
        rng: SeededRNG,
        startWeekOverride?: number,
        /** Seed in the order given (a Swiss stage's order) instead of by Elo. */
        keepSeedOrder = false,
    ): void {
        const idx = buildSaveIndexes(save)
        let numTeams = teamIds.length
        // Pad to next power of 2 with BYE slots if needed
        const paddedTeamIds = [...teamIds]
        if ((numTeams & (numTeams - 1)) !== 0) {
            const nextPow2 = Math.pow(2, Math.ceil(Math.log2(numTeams)))
            while (paddedTeamIds.length < nextPow2) paddedTeamIds.push("BYE")
            numTeams = nextPow2
        }

        // Seed by ELO/world ranking instead of pure random shuffle
        // Secondary sort by team ID ensures deterministic ordering for teams with identical ELO
        // Sort real teams by ELO, then append BYE entries as lowest seeds
        const realTeams = paddedTeamIds.filter(id => id !== "BYE")
        const byeCount = paddedTeamIds.length - realTeams.length
        const sorted = keepSeedOrder ? [...realTeams] : [...realTeams].sort((a, b) => {
            const teamA = idx.teamIndex.get(a) ?? save.teams.find(t => t.id === a)
            const teamB = idx.teamIndex.get(b) ?? save.teams.find(t => t.id === b)
            const eloA = teamA?.elo ?? (teamA?.worldRanking ? (2000 - (teamA?.worldRanking ?? 50)) : 1000)
            const eloB = teamB?.elo ?? (teamB?.worldRanking ? (2000 - (teamB?.worldRanking ?? 50)) : 1000)
            if (eloB !== eloA) return eloB - eloA
            return (stableTeamIdNumber(a) - stableTeamIdNumber(b))
        })
        // BYE entries go at the bottom so top seeds get byes
        for (let b = 0; b < byeCount; b++) sorted.push("BYE")
        // Apply standard tournament seeding (1v16, 8v9, 4v13, 5v12, ...)
        const applySeeding = (teams: string[]): string[] => {
            let seeds = [1, 2]
            while (seeds.length < teams.length) {
                const complement = seeds.length * 2 + 1
                seeds = seeds.flatMap(seed => [seed, complement - seed])
            }
            return seeds.slice(0, teams.length).map(seed => teams[seed - 1])
        }
        const shuffled = applySeeding(sorted)
        const totalRounds = Math.log2(numTeams)
        // A playoff stage after a Swiss stage (startWeekOverride) plays one
        // round a week from the override; spreading it over the whole event's
        // length pushed the final past the week the event is due to end.
        const duration = startWeekOverride !== undefined
            ? Math.max(1, totalRounds - 1)
            : Math.max(1, tournament.endWeek - tournament.startWeek) // Minimum 1 week
        const startWeek = startWeekOverride ?? tournament.startWeek

        const matches: BracketMatchSaveData[] = []
        const matchesByRound: BracketMatchSaveData[][] = []

        // Helper to get stage name
        const getStageName = (teamsInRound: number, matchIndex: number): string => {
            if (teamsInRound === 2) return "Grand Final"
            if (teamsInRound === 4) return `Semi-final ${matchIndex + 1}`
            if (teamsInRound === 8) return `Quarter-final ${matchIndex + 1}`
            return `Round of ${teamsInRound} Match ${matchIndex + 1}`
        }

        // Generate Rounds
        let currentRoundTeams = numTeams
        let previousRoundMatches: BracketMatchSaveData[] = []

        for (let round = 1; round <= totalRounds; round++) {
            const numMatches = currentRoundTeams / 2
            const currentRoundMatches: BracketMatchSaveData[] = []

            // Determine Week for this round
            // Distribute rounds evenly across duration
            // simple linear mapping: (round-1) / (totalRounds-1) * duration
            // But we want Finals to be at the very end.
            let roundWeekOffset: number
            if (totalRounds === 1) {
                roundWeekOffset = 0
            } else {
                roundWeekOffset = Math.floor(((round - 1) / (totalRounds - 1)) * (duration))
            }
            // Cap at endWeek (though duration calculation should handle it)
            if (startWeekOverride === undefined && startWeek + roundWeekOffset >= tournament.endWeek) {
                roundWeekOffset = Math.max(0, tournament.endWeek - startWeek - 1)
            }

            const roundWeek = startWeek + roundWeekOffset

            for (let i = 0; i < numMatches; i++) {
                const matchId = `${tournament.id}_r${round}_m${i + 1}`
                const stageName = getStageName(currentRoundTeams, i)

                const match: BracketMatchSaveData = {
                    id: matchId,
                    tournamentId: tournament.id,
                    stage: stageName,
                    isCompleted: false,
                    week: roundWeek,
                    format: currentRoundTeams === 2 ? "BO5" : "BO3", // GF is BO5
                    seed: rng.int(0, 999999),
                    sourceMatchIds: []
                }

                // Link Logic
                if (round === 1) {
                    // First round: assign teams directly
                    match.homeTeamId = shuffled[i * 2]
                    match.awayTeamId = shuffled[i * 2 + 1]
                    // Auto-complete BYE matches so the real team advances
                    if (match.homeTeamId === "BYE" || match.awayTeamId === "BYE") {
                        match.isCompleted = true
                        match.winnerId = match.homeTeamId === "BYE" ? match.awayTeamId : match.homeTeamId
                        // Keep original team IDs intact - winnerId is what matters for progression
                    }
                } else {
                    // Subsequent rounds: link to previous matches
                    const m1 = previousRoundMatches[i * 2]
                    const m2 = previousRoundMatches[i * 2 + 1]
                    match.sourceMatchIds = [m1.id, m2.id]
                }

                currentRoundMatches.push(match)
                matches.push(match)
            }

            previousRoundMatches = currentRoundMatches
            matchesByRound.push(currentRoundMatches)
            currentRoundTeams /= 2
        }

        // COMP-05: a one-week knockout plays each round on its own days, so
        // the final is on the Sunday of its week (weekend-first days left one
        // round a weekend, three weekends for an 8-club event). Marked on the
        // event, so a bracket drawn by an older build keeps its old days.
        if (startWeekOverride === undefined && tournament.format === "bracket" && duration === 1 && totalRounds >= 2) {
            tournament.knockoutDays = true
        }

        // Add all matches to save
        matches.forEach(m => this.addBracketMatch(tournament, m))
        matches.forEach(m => {
            // Schedule only if ready and not already completed (BYE matches)
            if (m.homeTeamId && m.awayTeamId && !m.isCompleted) {
                this.scheduleBracketMatch(save, m)
            }
            // Propagate BYE winners to next round immediately
            if (m.isCompleted && m.winnerId) {
                this.handlePlayoffProgression(save, tournament, m, m.winnerId)
            }
        })

        // Add 3rd Place Decider if applicable (only for > 4 teams)
        if (numTeams >= 4) {
            const sfRound = matchesByRound[matchesByRound.length - 2]
            // SF1 and SF2
            const deciderId = `${tournament.id}_3rd_place_decider`
            const gfMatch = matches[matches.length - 1] // Last match added is GF

            const decider: BracketMatchSaveData = {
                id: deciderId,
                tournamentId: tournament.id,
                stage: "3rd Place Decider",
                isCompleted: false,
                week: gfMatch.week,
                format: "BO3",
                seed: rng.int(0, 999999),
                sourceMatchIds: sfRound.map(m => m.id)
            }
            this.addBracketMatch(tournament, decider)
            // Will be scheduled when SFs complete
        }
    }

    private static setupLeagueSchedule(
        save: GameSave,
        tournament: TournamentSaveData,
        teamIds: string[],
        rng: SeededRNG,
    ): void {
        setupLeagueScheduleFn(save, tournament, teamIds, rng)
    }
    private static setupSimpleBracket(save: GameSave, tournament: TournamentSaveData, teamIds: string[], rng: SeededRNG): void {
        // Fallback: Pair everyone up, give bye to last team if odd count
        const shuffled = rng.shuffle([...teamIds])
        const matchCount = Math.floor(shuffled.length / 2)

        for (let i = 0; i < matchCount; i++) {
            const matchId = `${tournament.id}_match_${i}`
            const match: BracketMatchSaveData = {
                id: matchId,
                tournamentId: tournament.id,
                stage: "Round 1",
                homeTeamId: shuffled[i * 2],
                awayTeamId: shuffled[i * 2 + 1],
                isCompleted: false,
                week: tournament.startWeek,
                format: "BO1",
                seed: rng.int(0, 999999),
                sourceMatchIds: []
            }
            this.addBracketMatch(tournament, match)
            this.scheduleBracketMatch(save, match)
        }

        // Handle bye for odd team count: last team auto-advances
        if (shuffled.length % 2 !== 0) {
            const byeTeamId = shuffled[shuffled.length - 1]
            const byeMatchId = `${tournament.id}_match_bye_${matchCount}`
            const byeMatch: BracketMatchSaveData = {
                id: byeMatchId,
                tournamentId: tournament.id,
                stage: "Round 1",
                homeTeamId: byeTeamId,
                awayTeamId: "BYE",
                isCompleted: true,
                winnerId: byeTeamId,
                week: tournament.startWeek,
                format: "BO1",
                seed: rng.int(0, 999999),
                sourceMatchIds: []
            }
            this.addBracketMatch(tournament, byeMatch)
        }
    }

    static simulateWeeklyRegistrationsV2(save: GameSave, currentWeek: number, rng: SeededRNG): void {
        const { FULL_TOURNAMENT_CALENDAR } = require("@/data/tournament-calendar")
        const idx = buildSaveIndexes(save)

        const currentSeason = Math.max(1, Math.floor((currentWeek - 1) / 52) + 1)
        // Every club's other events, so no club signs up for an event in
        // weeks it already plays a bigger one (COMP-05).
        const otherEvents = clubEventWindows(save)

        FULL_TOURNAMENT_CALENDAR.forEach((def: TournamentDefinition) => {
            // Calculate absolute start week for this season
            let absStartWeek = (currentSeason - 1) * 52 + def.startWeek
            let targetSeason = currentSeason

            // If the start week has already passed this season, look at next season
            if (absStartWeek < currentWeek) {
                absStartWeek += 52
                targetSeason++
            }

            // Check if within registration window (8 weeks lookahead)
            if (absStartWeek <= currentWeek || absStartWeek > currentWeek + 8) return

            // Construct Seasonal ID
            const seasonalId = `${def.id}_s${targetSeason}`

            // Get or create dynamic tournament data
            let tournament = idx.tournamentIndex.get(seasonalId) ?? save.tournaments.find(t => t.id === seasonalId)
            if (!tournament) {
                const duration = def.duration || 1
                tournament = {
                    id: seasonalId,
                    seriesId: def.id,
                    instanceId: seasonalId,
                    seasonNumber: targetSeason,
                    name: instanceName(def, targetSeason, save.gameStartDate),
                    shortName: def.shortName || def.name,
                    tier: def.tier,
                    region: def.region || "INTERNATIONAL",
                    startWeek: absStartWeek,
                    endWeek: absStartWeek + duration,
                    duration: duration,
                    format: def.format,
                    prizePool: def.prizePool,
                    isCompleted: false,
                    teamIds: [],
                    playoffBracket: [],
                    currentStage: "Registration",
                    standings: []
                }
                save.tournaments.push(tournament)
            }

            // Closed qualifiers, qualifier-entry events and league events are
            // never signed up for: their field is the clubs that qualified
            // (qualifier results, ranked invites) plus the ranked fill when the
            // event starts (COMP-08/16). A points event is the top of the
            // circuit points table (COMP-04).
            if (def.entryType === "QUALIFIER" || def.entryType === "LEAGUE" || def.entryType === "POINTS") return

            // Places open to sign-ups: not the ranked invites, not the places
            // the event's qualifiers hand out.
            const capacity = def.slots - (hasRankedInvites(def) ? def.inviteSlots ?? 0 : 0) - feederSlots(def.id)

            // Sign-ups are the registration rows (the instance's team list is
            // cleared every week until the event starts).
            const signedUp = new Set((save.tournamentQualifications || [])
                .filter(q => isQualificationForTournament(q, seasonalId))
                .map(q => q.teamId))
            const registeredCount = (save.tournamentQualifications || [])
                .filter(q => q.status === "REGISTERED" && q.teamId !== save.playerTeamId && isQualificationForTournament(q, seasonalId)).length

            // Skip if full
            if (registeredCount >= capacity) return

            // Registration chance increases as we get closer to start
            const weeksUntilStart = absStartWeek - currentWeek
            const urgency = Math.max(0.1, 1 - (weeksUntilStart / 8))

            // Find eligible teams not yet registered
            const currentTournament = tournament
            const invitees = new Set(rankedInvitees(def, save.teams))
            const potentialTeams = save.teams.filter(team => {
                if (team.id === save.playerTeamId) return false
                if (currentTournament.teamIds.includes(team.id) || signedUp.has(team.id)) return false

                const ranking = team.worldRanking || 100

                if (def.tier === "S_TIER" && ranking > 30) return false
                if (def.tier === "A_TIER" && ranking > 60) return false
                // Invite events: within the required ranking, and not the
                // clubs that get the ranked invites anyway.
                if (def.entryType === "INVITE" && def.requiredRanking && ranking > def.requiredRanking) return false
                if (invitees.has(team.id)) return false
                // Qualifiers: one per target, never while in (or invited to)
                // the event it leads to, regional ones for their region only.
                if (def.qualifierFor && (!regionAllows(def, team) || qualifierEntryBlock(save, team.id, def, targetSeason))) return false
                // Not while playing a bigger event in the same weeks.
                if (clashes(otherEvents.get(team.id), seasonalId, absStartWeek, absStartWeek + Math.max(1, def.duration) - 1, eventWeight(def) + 1)) return false

                return true
            })

            const availableSlots = capacity - registeredCount
            const slotsToFillNow = Math.ceil(availableSlots * urgency * rng.next())

            // A qualifier is the way in for clubs without an invite: the best
            // of them sign up first, so a top club is never left out of the
            // whole path by a random draw (the shuffle keeps ties and the RNG
            // stream as they were).
            const shuffled = rng.shuffle(potentialTeams)
            if (def.qualifierFor) shuffled.sort((a, b) => (a.worldRanking || 999) - (b.worldRanking || 999))
            const candidates = shuffled.slice(0, slotsToFillNow)

            candidates.forEach(team => {
                tournament!.teamIds.push(team.id)
                // Add to qualifications tracking (a sign-up, not an invite)
                this.addRegistrationQualification(save, seasonalId, team.id, "Registered")
                const list = otherEvents.get(team.id) ?? []
                list.push({ id: seasonalId, def, from: absStartWeek, to: absStartWeek + Math.max(1, def.duration) - 1 })
                otherEvents.set(team.id, list)
            })
        })
    }
}
