import {
    GameSave,
    TeamSaveData,
    PlayerSaveData,
} from "./save-types"
import { reconcileTeamRoles } from "./role-reconciler"
import { setAILineup } from "./ai/lineup"
import type { Role } from "../types"
import { SeededRNG, generateSeed } from "./rng"
import { TrainingManager } from "./training-manager"
import { applyRosterChangePenalty } from "./chemistry-engine"
import { generateProspectBatch } from "./prospect-generator"
import { aiProspectPotential } from "./development-rates"

/** Weekly chance an AI club with room finds a prospect (was 0.05: too few young players joined, and by season ten the median rostered age was 29). */
export const AI_YOUTH_SCOUT_CHANCE = 0.12
import {
    manageStaff as manageStaffFn,
    manageSponsors as manageSponsorsFn,
    manageFacilities as manageFacilitiesFn,
    manageAcademy as manageAcademyFn,
} from "./ai/infrastructure"
import { getPlayerIndex as getPlayerIndexFn } from "./ai/player-index"
import {
    scoreSigningCandidate as scoreSigningCandidateFn,
    signFreeAgent as signFreeAgentFn,
    releaseWorstPlayer as releaseWorstPlayerFn,
    manageRoster as manageRosterFn,
} from "./ai/roster-management"
import {
    listPlayerForTransfer as listPlayerForTransferFn,
    processAITransferMarket as processAITransferMarketFn,
    processAIToAITransfers as processAIToAITransfersFn,
} from "./ai/transfer-market"
import { logger } from "@/lib/logger"
import { recalculateTeamSynergy } from "./processors/team-synergy-recalc"
import { hallOfFameAchievements, inductIntoHallOfFame, qualifiesForHallOfFame } from "./hall-of-fame-manager"
import { recruitmentSalary } from "./recruitment"
import { ensurePersonality } from "./personality"
import { aiCanCommit, aiClubBudget } from "./ai/club-budget"
import { freeAgentsBySkill, renewExpiringContracts, upgradeFromFreeAgency } from "./ai/squad-maintenance"
import { applyTierBands, isUnrankedTeamId, refreshWorldRankings as refreshWorldRankingsFn, tiersAreBanded } from "./world-ranking"

type AITrainingRole = Role
/** The roles a starting five needs (team-edge ROLE_SET), as training roles. */
const AI_TRAINING_ROLE: Record<AITrainingRole, string> = { igl: "IGL", awper: "AWPER", entry: "ENTRY_FRAGGER", support: "SUPPORT", rifler: "RIFLER" }
/** Which missing role a computer club retrains for first. */
const AI_TRAINING_PRIORITY: AITrainingRole[] = ["igl", "awper", "entry", "support", "rifler"]
/** Who fits a role best (the role reconciler's fit scores; Rifler: firepower). */
const AI_TRAINING_FIT: Record<AITrainingRole, (p: PlayerSaveData) => number> = {
    igl: p => (p.leader || 0) * 0.5 + (p.tactic || 0) * 0.5,
    awper: p => (p.awp || 0) * 0.7 + (p.reaction || 0) * 0.3,
    entry: p => (p.reaction || 0) * 0.6 + (p.rifle || 0) * 0.4,
    support: p => (p.grenades || 0) * 0.6 + (p.teamwork || 0) * 0.4,
    rifler: p => ((p.skill || 0) + (p.rifle || 0)) / 2,
}

/**
 * SMOKED-02: a computer club with nobody for IGL or AWPer, and nobody
 * training for it, names its best fit from a role it holds twice (or a role
 * outside the five), as a finished retraining would (locked, so the role
 * reconciler keeps it). Without this, a club whose IGL left kept playing
 * without one for good when nobody in the squad met the IGL profile.
 */
export function appointEmptySpecialists(team: TeamSaveData, players: PlayerSaveData[]): void {
    const squad = players.filter(p => !p.isRetired && !p.id.startsWith("pro_"))
    if (squad.length < 5) return
    const fielded = new Set(Object.values(AI_TRAINING_ROLE))
    for (const role of ["igl", "awper"] as const) {
        const id = AI_TRAINING_ROLE[role]
        if (squad.some(p => p.role === id) || (team.activeRoleTraining ?? []).some(t => t.targetRole === role)) continue
        const fit = AI_TRAINING_FIT[role]
        const pick = squad.filter(p => !fielded.has(p.role) || squad.filter(q => q.role === p.role).length > 1)
            .sort((a, b) => fit(b) - fit(a) || a.id.localeCompare(b.id))[0]
        if (!pick) continue
        pick.role = id
        pick.roleLocked = true
    }
}

/**
 * AI Manager
 * Phase 7: The Intelligent Opponent
 * 
 * Logic for non-player teams to manage rosters and finances.
 */
export class AIManager {
    private static fallbackRng = new SeededRNG(generateSeed())

    private static roll(rng?: SeededRNG): number {
        return rng ? rng.next() : this.fallbackRng.next()
    }

    // getPlayerIndex implementation extracted to engine/ai/player-index.ts
    // (Phase K2). Facade kept so internal AIManager callers don't change.
    private static getPlayerIndex(save: GameSave): Map<string, PlayerSaveData> {
        return getPlayerIndexFn(save)
    }

    /**
     * Score a candidate free-agent / transfer target.
     *
     * Combines current skill, growth headroom (potential - skill), age bonus
     * for youth, role-coverage bonus when the team is missing the role, and
     * a value-for-money divisor so AI doesn't always go for the most
     * expensive player.
     */
    // Roster management implementation extracted to
    // engine/ai/roster-management.ts (Phase K3). Facades preserved
    // so internal AIManager callers don't need to change.
    private static scoreSigningCandidate(
        player: PlayerSaveData,
        weeklySalary: number,
        missingRoles: Set<string>
    ): number {
        return scoreSigningCandidateFn(player, weeklySalary, missingRoles)
    }

    /**
     * Process weekly AI decisions for all AI-controlled teams
     */
    static processWeeklyAI(save: GameSave, playerTeamId: string, rng?: SeededRNG, isTransferWindow: boolean = true) {
        const activeRng = rng ?? new SeededRNG(save.lastRngSeed ?? generateSeed())
        const aiTeams = save.teams.filter(t => t.id !== playerTeamId)
        // AI_SQUAD_TUNING: renew keepers every week; upgrade from free agency in windows.
        const playersById = new Map(save.players.map(p => [p.id, p]))
        const freeAgentPool = isTransferWindow ? freeAgentsBySkill(save) : []

        aiTeams.forEach(team => {
            this.adaptTeamStrategy(team, save, activeRng)
            renewExpiringContracts(team, save, playersById)
            if (isTransferWindow || team.rosterIds.length < 5) {
                this.manageRoster(team, save)
            }
            if (isTransferWindow) {
                const signed = upgradeFromFreeAgency(team, save, freeAgentPool, playersById)
                if (signed) freeAgentPool.splice(freeAgentPool.indexOf(signed), 1)
            }
            this.manageFinances(team, save)
            this.considerRoleTraining(team, save, activeRng)
            // Infrastructure investment (staff / sponsors / facilities /
            // academy) extracted to engine/ai/infrastructure.ts (Phase H3).
            // Routed through module imports so AIManager doesn't have to
            // re-house ~280 lines of self-contained per-team decisions.
            manageStaffFn(team, save, activeRng)
            manageSponsorsFn(team, save, activeRng)
            manageFacilitiesFn(team, save, activeRng)
            manageAcademyFn(team, save, activeRng)

            // Phase 10: Role Refinement (Team-Based)
            // Same players in the same (save) order; a Set instead of a roster scan per player.
            const rosterIds = new Set(team.rosterIds)
            const teamPlayers = save.players.filter(p => rosterIds.has(p.id))
            reconcileTeamRoles(teamPlayers)
            appointEmptySpecialists(team, teamPlayers)
            // G5: field the best role-balanced five (roles are fresh from the reconciler).
            setAILineup(team, playersById, save.currentWeek)
        })

        // Process Global Transfer Market only during transfer windows
        if (isTransferWindow) {
            this.processAITransferMarket(save, playerTeamId, activeRng)
        }
        if (!rng) save.lastRngSeed = activeRng.getState()
    }

    /**
     * Adapt AI tactical identity weekly to prevent static meta exploitation.
     */
    private static adaptTeamStrategy(team: TeamSaveData, save: GameSave, rng: SeededRNG): void {
        // Enforce minimum cooldown between strategy changes to prevent erratic weekly flipping.
        const MIN_STRATEGY_COOLDOWN = 4 // weeks
        if (save.currentWeek - (team.lastStrategyChangeWeek ?? 0) < MIN_STRATEGY_COOLDOWN) return
        // Keep strategic inertia; only pivot some weeks.
        if (this.roll(rng) > 0.35) return

        const recent = (team.recentForm || []).slice(-5)
        const wins = recent.filter(r => r === "W").length
        const losses = recent.filter(r => r === "L").length
        const inFinancialPressure =
            team.financialState === "RISK" ||
            team.financialState === "CRISIS" ||
            team.financialState === "INSOLVENT" ||
            (team.weeklyNet || 0) < 0

        // Peek at the upcoming opponent so playstyle adaptation can factor
        // in the rock-paper-scissors counter (aggressive>structured,
        // structured>balanced, balanced>aggressive).
        const nextMatch = save.scheduledMatches.find(m =>
            m.week === save.currentWeek + 1 &&
            (m.homeTeamId === team.id || m.awayTeamId === team.id)
        )
        const opponentId = nextMatch
            ? (nextMatch.homeTeamId === team.id ? nextMatch.awayTeamId : nextMatch.homeTeamId)
            : undefined
        const opponent = opponentId ? save.teams.find(t => t.id === opponentId) : undefined
        const counterMap: Record<string, NonNullable<TeamSaveData["playstyle"]>> = {
            aggressive: "balanced",   // balanced beats aggressive
            structured: "aggressive", // aggressive beats structured
            balanced: "structured",   // structured beats balanced
        }
        const counterToOpponent = opponent?.playstyle ? counterMap[opponent.playstyle] : undefined

        // Economy adaptation
        if (inFinancialPressure || team.budget < 50_000) {
            team.economyStyle = "eco"
        } else if (losses >= 3 && team.budget > 100_000) {
            team.economyStyle = "force"
        } else {
            team.economyStyle = this.roll(rng) < 0.25 ? "force" : "standard"
        }

        // Playstyle adaptation:
        //  - On a hot streak, double down on aggression (it's working).
        //  - On a cold streak, swap to structured to stabilize.
        //  - Low chemistry → structured (less reliant on coordination).
        //  - Otherwise: 60% chance to deliberately counter the upcoming
        //    opponent's known playstyle, else pick from a neutral pool. The
        //    weighted-counter behavior makes AI teams feel scout-aware.
        if (wins >= 4) {
            team.playstyle = this.roll(rng) < 0.65 ? "aggressive" : "balanced"
        } else if (losses >= 3) {
            team.playstyle = this.roll(rng) < 0.55 ? "structured" : "default"
        } else if ((team.chemistry || 50) < 50) {
            team.playstyle = "structured"
        } else if (counterToOpponent && this.roll(rng) < 0.6) {
            team.playstyle = counterToOpponent
        } else {
            const styles: Array<NonNullable<TeamSaveData["playstyle"]>> = ["balanced", "default", "aggressive"]
            team.playstyle = styles[Math.floor(this.roll(rng) * styles.length)]
        }

        // Record that strategy changed this week (cooldown enforcement)
        team.lastStrategyChangeWeek = save.currentWeek

        // Opponent anti-strat targeting for upcoming week.
        if (!nextMatch || this.roll(rng) < 0.2) {
            team.targetPlayerId = undefined
            return
        }
        if (!opponent || opponent.rosterIds.length === 0) {
            team.targetPlayerId = undefined
            return
        }

        const playerIndex = this.getPlayerIndex(save)
        const opponentPlayers = opponent.rosterIds
            .map(pid => playerIndex.get(pid))
            .filter((p): p is PlayerSaveData => !!p)

        // O(n) reduce instead of O(n log n) sort to find the best player
        const bestOpponent = opponentPlayers.length > 0
            ? opponentPlayers.reduce((best, p) =>
                (p.skill + p.potential * 0.2) > (best.skill + best.potential * 0.2) ? p : best,
                opponentPlayers[0])
            : undefined

        team.targetPlayerId = bestOpponent?.id
    }

    /**
     * Handle Signings and Releases
     */
    private static manageRoster(team: TeamSaveData, save: GameSave) {
        manageRosterFn(team, save)
    }

    /**
     * Handle Panic Selling and Budget Controls
     */
    private static manageFinances(team: TeamSaveData, save: GameSave) {
        // If in Crisis (Runway < 3 weeks), sell players
        if (team.financialState === "CRISIS" || team.financialState === "INSOLVENT") {
            this.listPlayerForTransfer(team, save)
        }

        // If Runway is getting low (Risk), stop spending (handled in sign check usually)
    }

    /**
     * AI considers starting role training for a player.
     * ~15% chance per week, only if budget is healthy and slots available.
     */
    private static considerRoleTraining(team: TeamSaveData, save: GameSave, rng: SeededRNG) {
        // Only 15% chance per week
        if (this.roll(rng) > 0.15) return

        // Budget check: need at least $100k to consider training
        if (team.budget < 100_000) return

        // Skip if in financial trouble
        if (team.financialState === "CRISIS" || team.financialState === "INSOLVENT" || team.financialState === "RISK") return

        // Phase 4.4: role training is optional spend ($5k/week for 8 weeks per
        // player), so it follows the same rule as AI facilities and staff: the
        // weekly net must cover it on top of sessions already running. Before,
        // a $100k balance was enough, which emptied small clubs once league
        // income stopped covering everything.
        if (!aiCanCommit(team, aiClubBudget(save, team), TrainingManager.ROLE_TRAINING_COST)) return

        // Slot check
        if ((team.trainingSlotsUsed || 0) >= (team.maxTrainingSlots || 10)) return

        // Find eligible players: no secondary role, not already training, prefer younger
        const teamPlayers = save.players.filter(p =>
            team.rosterIds.includes(p.id) &&
            !p.secondaryRole &&
            !p.injury &&
            (p.energy ?? 100) >= 20
        )

        // Filter out players already in training
        if (!team.activeRoleTraining) team.activeRoleTraining = []
        const trainingIds = new Set(team.activeRoleTraining.map(t => t.playerId))

        // SMOKED-02: retrain only into a role the squad is missing, and never
        // the only holder of a role. A random role (the old rule) retrained
        // a club's only AWPer or IGL into another role and locked it there
        // (TrainingManager.completeTraining), so role sets decayed season by
        // season. A role someone is already training for counts as covered.
        const roster = save.players.filter(p => team.rosterIds.includes(p.id) && !p.isRetired)
        const covered = new Set<string>(roster.map(p => p.role))
        for (const session of team.activeRoleTraining) covered.add(AI_TRAINING_ROLE[session.targetRole as AITrainingRole] ?? "")
        const missing = AI_TRAINING_PRIORITY.find(r => !covered.has(AI_TRAINING_ROLE[r]))
        if (!missing) return
        // A player can move when his role is held twice (or is not one of the five).
        const holders = (role: string) => roster.filter(p => p.role === role).length
        const fielded = new Set(Object.values(AI_TRAINING_ROLE))
        const candidates = teamPlayers.filter(p => !trainingIds.has(p.id) && (!fielded.has(p.role) || holders(p.role) > 1))
        if (candidates.length === 0) return

        // The best fit for the role; younger first on a tie.
        const fit = AI_TRAINING_FIT[missing]
        candidates.sort((a, b) => fit(b) - fit(a) || (a.age || 20) - (b.age || 20) || a.id.localeCompare(b.id))
        TrainingManager.startRoleTraining(save, team.id, candidates[0].id, missing)
    }


    /** Deterministic small hash of a team ID for RNG salting. */
    private static hashTeamId(id: string): number {
        let h = 0
        for (let i = 0; i < id.length; i++) {
            h = ((h * 31) + id.charCodeAt(i)) | 0
        }
        return h >>> 0
    }

    // === ACTIONS ===

    private static signFreeAgent(team: TeamSaveData, save: GameSave) {
        signFreeAgentFn(team, save)
    }

    private static releaseWorstPlayer(team: TeamSaveData, save: GameSave) {
        releaseWorstPlayerFn(team, save)
    }

    // Transfer-market implementations extracted to engine/ai/transfer-market.ts
    // (Phase K4). Facades preserved — public processAIToAITransfers is the
    // external API surface (called by ai-world-processor).
    private static listPlayerForTransfer(team: TeamSaveData, save: GameSave) {
        listPlayerForTransferFn(team, save)
    }

    /**
     * AI Teams making offers for User Players
     */
    private static processAITransferMarket(save: GameSave, playerTeamId: string, rng?: SeededRNG) {
        processAITransferMarketFn(save, playerTeamId, rng)
    }

    // === PHASE 5/7 Integration: Missing Methods ===
    // NOTE: updateElo() removed - use LeagueEngine.updateEloAfterMatch() instead

    static refreshWorldRankings(save: GameSave) {
        // One ranking rule for every caller (engine/world-ranking.ts): Elo,
        // then reputation, then club number; records peaks and rankedElo.
        refreshWorldRankingsFn(save)
    }

    static processAcademyScouting(save: GameSave, team: TeamSaveData, rng: SeededRNG, chanceFactor = 1) {
        // Never auto-manage the player's team — the ai-world-processor loops over
        // ALL teams, and without this guard the player would silently gain an
        // un-consented (and contract-less) prospect on their roster. Mirrors the
        // player-team exclusion every other AI routine already applies.
        if (team.id === save.playerTeamId) return
        // 5% chance per week to discover a youth prospect for AI teams
        // chanceFactor: free-agent pool feedback (FREE_AGENT_TUNING.SCOUTING_FACTOR_MIN).
        if (rng.next() > AI_YOUTH_SCOUT_CHANCE * chanceFactor) return
        if (team.rosterIds.length >= 7) return // Already have enough players

        try {
            // Bug fix: previously passed `team.region` (e.g. "EU", "NA") into
            // the `tier: ScoutingTier` slot, which only accepts
            // "LOCAL" | "REGIONAL" | "INTERNATIONAL". The mismatch silently
            // fell through to the default and produced weaker prospects than
            // intended. Pick a tier based on team prestige so big AI clubs
            // pull stronger talent than tier-2 sides.
            const tier: "LOCAL" | "REGIONAL" | "INTERNATIONAL" =
                team.reputation >= 75 ? "INTERNATIONAL"
                : team.reputation >= 40 ? "REGIONAL"
                : "LOCAL"
            const prospects = generateProspectBatch(1, tier, rng)
            if (prospects.length === 0) return

            const prospect = prospects[0]
            const playerId = `ai_prospect_${team.id}_${save.currentWeek}_${rng.int(1000, 9999)}`
            // Bug fix: previously read `prospect.skill`, `prospect.rifle`, etc.
            // directly. The static import surfaced what the dynamic require
            // hid — the generator nests stats under `prospect.stats`, so every
            // field fell through to the random fallback and AI prospects were
            // effectively all random instead of using the curated generator
            // output.
            const s = prospect.stats
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- prospect data composed inline
            const prospectPlayer: any = {
                id: playerId,
                nickname: prospect.nickname || `Rookie_${rng.int(100, 999)}`,
                firstName: prospect.firstName || "Unknown",
                lastName: prospect.lastName || "Player",
                age: prospect.age || 17,
                nationality: prospect.nationality || "Unknown",
                role: prospect.role || "Rifler",
                skill: s?.skill ?? rng.int(30, 55),
                rifle: s?.rifle ?? rng.int(30, 55),
                awp: s?.awp ?? rng.int(20, 45),
                pistol: s?.pistol ?? rng.int(30, 50),
                grenades: s?.grenades ?? rng.int(25, 50),
                creativity: s?.creativity ?? rng.int(25, 50),
                clutch: s?.clutch ?? rng.int(20, 50),
                tactic: s?.tactic ?? rng.int(25, 50),
                leader: s?.leader ?? rng.int(15, 45),
                teamwork: s?.teamwork ?? rng.int(40, 65),
                morale: s?.morale ?? 75,
                amicability: s?.amicability ?? rng.int(40, 70),
                productivity: s?.productivity ?? rng.int(50, 75),
                stressResistance: s?.stressResistance ?? rng.int(30, 55),
                loyalty: rng.int(40, 70),
                reaction: s?.reaction ?? rng.int(35, 60),
                eyesight: rng.int(50, 80),
                health: rng.int(60, 90),
                strength: rng.int(40, 70),
                endurance: rng.int(50, 80),
                fatigue: 0,
                form: 70,
                energy: 100,
                maxEnergy: 100,
                level: 1,
                xp: 0,
                xpToNextLevel: 1000,
                availableSkillPoints: 0,
                talentPoints: 0,
                unlockedTalentIds: [],
                majorWins: 0,
                matchesPlayed: 0,
                totalKills: 0,
                totalDeaths: 0,
                totalMVPs: 0,
                salary: rng.int(500, 2000),
                contractWeeks: 104,
                // Matched to the world's own spread (development-rates AI_PROSPECT_POTENTIAL),
                // not the user's academy ranges; never below his current skill.
                potential: 0,
            }
            prospectPlayer.potential = Math.max(prospectPlayer.skill + 2, aiProspectPotential(tier, rng))
            // Phase 5.2: the scouted prospect keeps the type he rolled as his archetype.
            ensurePersonality(prospectPlayer, prospect.archetype)
            // Commit the prospect AFTER prospect generation has succeeded —
            // the previous flow wrapped the push + penalty inside the same
            // catch as prospect-generation, so a throw from
            // applyRosterChangePenalty would leave the player + roster id
            // committed but the team chemistry penalty unapplied, putting
            // the save in an inconsistent state.
            const salary = recruitmentSalary(prospectPlayer, save.currentWeek, team)
            // Phase 4.6: a scouted prospect joins only within the club's budget.
            if (!aiCanCommit(team, aiClubBudget(save, team), salary)) return
            prospectPlayer.salary = salary
            save.players.push(prospectPlayer)
            team.rosterIds.push(playerId)
            save.contracts.push({ playerId, teamId: team.id, salaryPerWeek: salary,
                startWeek: save.currentWeek, endWeek: save.currentWeek + 104, buyout: 0 })
        } catch (err) {
            logger.error("[AI] processAcademyScouting failed", err)
            return
        }

        // Apply chemistry penalty outside the catch — if it throws here,
        // we still have a consistent (prospect, roster) pair, and the
        // bubble surfaces the real bug instead of silently swallowing it.
        applyRosterChangePenalty(team, save.currentWeek, 1)
        recalculateTeamSynergy(team, save.players)
    }

    static processAITeamLogic(save: GameSave, team: TeamSaveData, _rng: SeededRNG) {
        // This overlaps with processWeeklyAI. 
        // We can delegate to manageRoster/manageFinances here or keep them separate.
        // For now, let's call our new logic.
        this.manageRoster(team, save)
        this.manageFinances(team, save)
    }

    /**
     * AI-to-AI transfers: AI teams trade players with each other during transfer windows.
     * Max 3 transfers per week to prevent market chaos.
     *
     * Two parallel pools feed `availablePlayers`:
     *   (a) Bench dumps — teams with 6+ roster auto-offer their weakest if
     *       they're below the 55-skill floor. Funnel for replacing dead-weight.
     *   (b) Explicit listings — any AI player with `forSale=true` (set by
     *       listPlayerForTransfer during financial crisis) is offered
     *       regardless of roster size. Previously the forSale flag was set
     *       but never honored by the AI market, so crisis teams had nothing
     *       to actually sell. This fix makes the wage-dump pipeline work
     *       end-to-end.
     */
    static processAIToAITransfers(save: GameSave, playerTeamId: string, rng: SeededRNG): void {
        processAIToAITransfersFn(save, playerTeamId, rng)
    }

    static processSeasonEnd(save: GameSave) {
        // Retire old AI players (age 33+ with declining stats)
        const playerIndex = this.getPlayerIndex(save)
        for (const team of save.teams) {
            if (team.id === save.playerTeamId) continue // Skip player team

            const retirementCandidates = team.rosterIds
                .map(id => playerIndex.get(id))
                // Legends retire through EventProcessor.processRetirements
                // (LEGEND_RETIREMENT_AGE), which inducts them.
                .filter((p): p is PlayerSaveData => !!p && !p.isLegendary && (p.age || 20) >= 33 && (p.skill || 50) < 40)

            let teamRetired = false
            for (const player of retirementCandidates) {
                if (team.rosterIds.length <= 5) break // Keep minimum roster
                team.rosterIds = team.rosterIds.filter(id => id !== player.id)
                applyRosterChangePenalty(team, save.currentWeek, 1)
                player.isRetired = true
                player.retirementWeek = save.currentWeek
                save.contracts = save.contracts.filter(contract => contract.playerId !== player.id)
                // Same Hall of Fame judgement as every other retirement path.
                if (qualifiesForHallOfFame(player)) {
                    player.isLegendary = true
                    player.legendaryAchievements = hallOfFameAchievements(player)
                    inductIntoHallOfFame(save, player, save.currentWeek, team.id)
                }
                teamRetired = true
            }
            // Every other roster-mutation path (transfers, academy promotion)
            // recalculates synergy; retirement must too or the matrix goes stale.
            if (teamRetired) recalculateTeamSynergy(team, save.players)
        }

        // Refresh world rankings at season end
        this.refreshWorldRankings(save)
    }

    /**
     * `keepRanking` (loading a save): keep the stored world ranking, which the
     * week tick set, instead of re-ranking on every load (ENGINE-05: a reload
     * moved clubs that a continuous session would not move until the next
     * tick). A save with an unranked club is still ranked.
     */
    static initializeTeamData(save: GameSave, options: { keepRanking?: boolean } = {}) {
        save.teams.forEach(team => {
            // Initialize Elo (Phase 19)
            if (team.elo === undefined) team.elo = 1000
        })

        // Initial Rank Refresh to establish world rankings
        const unranked = save.teams.some(t => !isUnrankedTeamId(t.id) && (t.worldRanking === undefined || t.rankedElo === undefined))
        if (!options.keepRanking || unranked) this.refreshWorldRankings(save)

        // League tiers are world-rank bands (Phase 4.8): a new career (and an
        // older save whose tiers came from Elo thresholds) is banded by the
        // current ranking; a banded save is left alone, so a reload never
        // moves a club mid-season. Season end re-bands (LeagueEngine).
        if (!tiersAreBanded(save)) applyTierBands(save)
    }
}
