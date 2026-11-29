"use client"

/**
 * Tournament slice.
 *
 * Holds the tournament-related store actions: registerForTournament,
 * withdrawFromTournament, checkTournamentEligibility, qualifyForTournament,
 * awardCircuitPoints.
 *
 * Extracted from game-store.ts. Reads/writes go through state.teams.find()
 * — see ARCHITECTURE.md: Immer's draft graph can't share a draft between a
 * Map and an Array, so mutations through state._teamIndex.get() never
 * reach state.teams[i].
 */

import { liveText } from "@/lib/i18n"
import type { TournamentActions, SliceCreator } from "@/store/types"
import { FULL_TOURNAMENT_CALENDAR, CIRCUIT_POINTS, type TournamentDefinition } from "@/data/tournament-calendar"
import {
    buildInstanceId,
    getSeasonFromTournamentId,
    getSeasonFromWeek,
    getSeriesIdFromTournamentId,
    isQualificationForTournament,
    normalizeQualificationStatus,
    resolveTournamentIdentity,
} from "@/engine/circuit-engine"
import { seniorRosterEligibility } from "@/engine/recruitment"
import { QualificationEngine } from "@/engine/tournament-qualification"
import { checkAchievements } from "@/engine/steam-service"
import { nextDeterministicId } from "@/store/utils/helpers"
import { eventText, newsText } from "@/lib/news-ref"
import { instanceName } from "@/lib/tournament-instances"
import { eventRegionName } from "@/lib/display-names"
import { WITHDRAWN, registerBlockText, withdrawFromEvent } from "@/engine/tournament/qualification-path"
import type { GameSave } from "@/engine/save-types"

export const createTournamentSlice: SliceCreator<TournamentActions> = (set, get) => ({
    registerForTournament: (tournamentId: string) => {
        const state = get()
        const identity = resolveTournamentIdentity(tournamentId, state.currentWeek)
        const baseId = identity.seriesId || getSeriesIdFromTournamentId(tournamentId)
        const definition = FULL_TOURNAMENT_CALENDAR.find(t => t.id === baseId)
        if (!definition) return { success: false, message: "Tournament not found" }
        if (!state.playerTeamId) return { success: false, message: "No player team" }

        let seasonNumber = getSeasonFromTournamentId(tournamentId) ?? identity.seasonNumber
        // If the tournament ID had no embedded season, walk forward through
        // seasons until the season's startWeek lands on/after the current
        // week. Prevents registering for a tournament that's already past.
        if (!getSeasonFromTournamentId(tournamentId)) {
            let absoluteStart = ((seasonNumber - 1) * 52) + definition.startWeek
            while (absoluteStart < state.currentWeek) {
                seasonNumber += 1
                absoluteStart += 52
            }
        }

        const instanceId = buildInstanceId(baseId, seasonNumber)
        // Messages name the event with the year it is played in, as its saved instance will.
        const eventName = (def: TournamentDefinition) => instanceName(def, seasonNumber, state.gameStartDate)

        const team = state.teams.find(t => t.id === state.playerTeamId)
        if (!team) return { success: false, message: "Team not found" }
        const rosterCheck = seniorRosterEligibility(state, team)
        if (!rosterCheck.eligible) return { success: false, message: rosterCheck.reason }
        const entryCheck = QualificationEngine.checkEligibility({ ...definition, id: instanceId }, team, team.worldRanking ?? 999, state.circuitPoints, state.tournamentQualifications)
        if (!entryCheck.canRegister) return { success: false, message: entryCheck.reason }
        if ((seasonNumber - 1) * 52 + definition.startWeek < state.currentWeek) return { success: false, message: "Registration for this tournament has closed" }

        // Already registered for this exact instance? A sign-up taken back
        // may be made again (COMP-03).
        const existing = state.tournamentQualifications.find(q =>
            q.teamId === state.playerTeamId && q.qualifiedVia !== WITHDRAWN && isQualificationForTournament(q, instanceId, state.currentWeek))
        if (existing) return { success: false, message: "Already registered or qualified" }

        // Region, a projected invite, the main event or a sibling qualifier
        // (the rules automatic entry and the computer clubs follow, COMP-07).
        const block = registerBlockText(state, team, definition, seasonNumber, eventName)
        if (block) return { success: false, message: liveText(block.params.region !== undefined ? { key: block.key, params: { region: eventRegionName(block.params.region) } } : block) }

        // Qualifier double-entry guard: can't enter a qualifier if you're
        // already in the main event, or in a sibling qualifier for it.
        if (definition.qualifierFor) {
            const mainTournamentId = buildInstanceId(definition.qualifierFor, seasonNumber)
            const isInMain = state.tournamentQualifications.some(q =>
                isQualificationForTournament(q, mainTournamentId, state.currentWeek) &&
                q.teamId === state.playerTeamId &&
                (q.status === "QUALIFIED" || q.status === "REGISTERED")
            )
            if (isInMain) {
                const mainTournament = FULL_TOURNAMENT_CALENDAR.find(t => t.id === definition.qualifierFor)
                return {
                    success: false,
                    message: liveText(mainTournament?.name ? { key: "lv.qualifiedFor", params: { event: eventName(mainTournament) } } : { key: "lv.qualifiedMain" }),
                }
            }

            const siblingQualifiers = FULL_TOURNAMENT_CALENDAR.filter(
                t => t.qualifierFor === definition.qualifierFor && t.id !== baseId
            )
            for (const sibling of siblingQualifiers) {
                const siblingInstanceId = buildInstanceId(sibling.id, seasonNumber)
                const isInSibling = state.tournamentQualifications.some(q =>
                    isQualificationForTournament(q, siblingInstanceId, state.currentWeek) &&
                    q.teamId === state.playerTeamId &&
                    (q.status === "QUALIFIED" || q.status === "REGISTERED")
                )
                if (isInSibling) {
                    return {
                        success: false,
                        message: liveText({ key: "lv.siblingQualifier", params: { event: eventName(sibling) } }),
                    }
                }
            }
        }

        set(state => {
            if (!state.playerTeamId) return
            const playerTeamId = state.playerTeamId
            state.tournamentQualifications = state.tournamentQualifications.filter(q =>
                !(q.teamId === playerTeamId && q.qualifiedVia === WITHDRAWN && isQualificationForTournament(q, instanceId, state.currentWeek)))
            const registration = normalizeQualificationStatus({
                tournamentId: instanceId,
                seriesId: baseId,
                instanceId,
                seasonNumber,
                teamId: state.playerTeamId,
                status: "REGISTERED",
            }, state.currentWeek)

            state.tournamentQualifications.push(registration)

            state.eventsLog.push({
                id: nextDeterministicId(state, "evt_reg", instanceId),
                type: "TOURNAMENT_UPDATE",
                week: state.currentWeek,
                acknowledged: false,
                data: {
                    tournamentId: instanceId,
                    ...eventText({ key: "evn.registered.t" }, { key: "evn.registered.m", params: { event: eventName(definition) } }),
                    sender: "Tournament Ops",
                    severity: "success",
                },
            })
        })
        return { success: true, message: liveText({ key: "lv.registered", params: { event: eventName(definition) } }) }
    },

    // COMP-03: take back a sign-up or turn down an invite before the event
    // starts (not a place won in a qualifier); the same rule as the invite
    // clash's Skip.
    withdrawFromTournament: (instanceId: string) => {
        const state = get()
        if (!state.playerTeamId) return false
        let done = false
        set(draft => {
            if (draft.playerTeamId) done = withdrawFromEvent(draft as unknown as GameSave, draft.playerTeamId, instanceId)
        })
        return done
    },

    checkTournamentEligibility: (tournamentId: string) => {
        const state = get()
        const seriesId = getSeriesIdFromTournamentId(tournamentId)
        const tournament = FULL_TOURNAMENT_CALENDAR.find(t => t.id === seriesId)
        if (!tournament) return { eligible: false, reason: "Tournament not found" }

        const myTeam = state.teams.find(t => t.id === state.playerTeamId)
        if (!myTeam) return { eligible: false, reason: "Team not found" }
        const rosterCheck = seniorRosterEligibility(state, myTeam)
        if (!rosterCheck.eligible) return rosterCheck

        let seasonNumber = getSeasonFromTournamentId(tournamentId) ?? getSeasonFromWeek(state.currentWeek)
        if (!getSeasonFromTournamentId(tournamentId) && (seasonNumber - 1) * 52 + tournament.startWeek < state.currentWeek) seasonNumber++
        if ((seasonNumber - 1) * 52 + tournament.startWeek < state.currentWeek) return { eligible: false, reason: "Registration for this tournament has closed" }

        if (tournament.qualifierFor) {
            const mainTournamentId = buildInstanceId(tournament.qualifierFor, seasonNumber)
            const isInMain = state.tournamentQualifications.some(q =>
                isQualificationForTournament(q, mainTournamentId, state.currentWeek) &&
                q.teamId === state.playerTeamId &&
                (q.status === "QUALIFIED" || q.status === "REGISTERED")
            )
            if (isInMain) {
                const mainTournament = FULL_TOURNAMENT_CALENDAR.find(t => t.id === mainTournamentId)
                return {
                    eligible: false,
                    reason: `Already qualified for ${mainTournament?.name || "main tournament"}`,
                }
            }
        }

        const eligibility = QualificationEngine.checkEligibility(
            { ...tournament, id: buildInstanceId(tournament.id, seasonNumber) },
            myTeam,
            myTeam.worldRanking || 999,
            state.circuitPoints,
            state.tournamentQualifications,
        )

        return {
            eligible: eligibility.canRegister,
            reason: eligibility.reason,
        }
    },

    qualifyForTournament: (tournamentId, via) => {
        set((state) => {
            const identity = resolveTournamentIdentity(tournamentId, state.currentWeek)
            const exists = state.tournamentQualifications.find(q =>
                q.teamId === state.playerTeamId &&
                isQualificationForTournament(q, identity.instanceId, state.currentWeek)
            )
            if (!exists && state.playerTeamId) {
                state.tournamentQualifications.push(normalizeQualificationStatus({
                    tournamentId: identity.instanceId,
                    seriesId: identity.seriesId,
                    instanceId: identity.instanceId,
                    seasonNumber: identity.seasonNumber,
                    teamId: state.playerTeamId,
                    status: "QUALIFIED",
                    qualifiedVia: via,
                }, state.currentWeek))
            }
        })
    },

    awardCircuitPoints: (teamId: string, tournamentId: string, placement: number) => {
        set(state => {
            const identity = resolveTournamentIdentity(tournamentId, state.currentWeek)
            tournamentId = identity.instanceId
            if (state.circuitPoints.some(entry => entry.teamId === teamId && entry.results.some(result => result.tournamentId === tournamentId))) return
            const tournamentDef = FULL_TOURNAMENT_CALENDAR.find(t => t.id === identity.seriesId)
            const tier = (tournamentDef?.tier || "C_TIER") as keyof typeof CIRCUIT_POINTS
            const tierPoints = CIRCUIT_POINTS[tier] || CIRCUIT_POINTS.C_TIER
            const points = (tierPoints as Record<number, number>)[placement] || 0

            if (points === 0) return

            const entry = state.circuitPoints.find(cp => cp.teamId === teamId)
            if (entry) {
                entry.points += points
                entry.results.push({
                    tournamentId,
                    tournamentName: tournamentDef?.name || "Unknown Tournament",
                    placement,
                    points,
                    week: state.currentWeek,
                })
            } else {
                state.circuitPoints.push({
                    teamId,
                    points,
                    results: [{
                        tournamentId,
                        tournamentName: tournamentDef?.name || "Unknown Tournament",
                        placement,
                        points,
                        week: state.currentWeek,
                    }],
                })
            }

            // Tournament-win narrative news + Major tracking.
            if (placement === 1) {
                const team = state.teams.find(t => t.id === teamId)
                const tournamentName = tournamentDef?.name || "The Tournament"

                if (teamId === state.playerTeamId) {
                    const isMajor = tournamentDef?.tier === "S_TIER"
                    if (isMajor) {
                        state.managerDetails.championships = (state.managerDetails.championships || 0) + 1
                    }
                    // Silent fail for achievements — they're cosmetic only.
                    try { checkAchievements({ wonTournament: true }) } catch { /* ignore */ }
                }

                const newsId = nextDeterministicId(state, "news_win", tournamentId, teamId)
                state.newsFeed.unshift({
                    id: newsId,
                    ...newsText(
                        { key: "nw.cupWin.t", params: { team: team?.name ?? { key: "stf.theClub" }, event: tournamentName } },
                        { key: "nw.cupWin.c", params: { team: team?.name ?? { key: "stf.theClub" }, event: tournamentName } },
                    ),
                    category: "TOURNAMENT",
                    teamId: teamId,
                    week: state.currentWeek, day: state.currentDay,
                })
                if (state.newsFeed.length > 50) state.newsFeed.pop()
            }
        })
    },
})
