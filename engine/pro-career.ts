/**
 * C10: pro career. Instead of running a club you play as one young pro.
 *
 * The club's staff run everything else: chores are delegated, the coach picks
 * the best role-balanced five on form (overall rating) every week, and every club
 * decision is answered with its stated default. What stays yours: your
 * player's week (training focus, rest-or-play), the matches, offers from
 * bigger clubs and, late on, when to retire. Retiring ends the pro career and
 * the save continues as a normal manager career at the club you finished at.
 */

import { choiceText, eventText } from "@/lib/news-ref"
import type { GameSave, PlayerSaveData, TeamSaveData } from "./save-types"
import { EventType, PlayerRole } from "@/types/enums"
import { SeededRNG, deriveSeed } from "./rng"
import { generateProspect, prospectToPlayerData } from "./prospect-generator"
import { evaluatePlayer } from "./player-evaluation"
import { switchClubManagement } from "./club-management"
import { closeStint, openStint } from "./manager-timeline"
import { fillAIRosterToFive } from "./ai/club-budget"
import { DELEGATION_AREAS } from "./delegation"
import { isOpenDecision } from "./decision-deadlines"
import { bestAILineup } from "./ai/lineup"
import { ensureBoardState } from "./board-expectations"
import { queueMoment } from "./moments"
import { SENIOR_ROSTER_MAX } from "./roster-rules"
import { restoreOpeningContract } from "./content/early-content"
import { clearCareerRival } from "./content/career-rival"

export interface ProCareerState {
    playerId: string
    startWeek: number
    /** Clubs played for, in order. */
    clubs: { teamId: string; fromWeek: number }[]
    /** Week of the last club offer (offers come at most every PRO_TUNING.OFFER_EVERY weeks). */
    lastOfferWeek?: number
    /** Set when the pro retires; the save carries on as a manager career. */
    retiredWeek?: number
    /** Personal match goals: rating targets set and met in the matches the pro played. */
    goals?: { set: number; hit: number; last?: ProGoalResult }
}

export interface ProGoalResult {
    matchId: string
    week: number
    rating: number
    target: number
    hit: boolean
}

export const PRO_TUNING = {
    START_AGE: 17,
    /** The new pro starts this many overall points under the club's weakest starter. */
    START_BELOW_STARTERS: 2,
    START_POTENTIAL: [84, 92] as const,
    /** Weeks between club offers. */
    OFFER_EVERY: 8,
    /** An offering club is at most this much reputation above the current one (one step up, not a leap). */
    OFFER_MAX_REP_STEP: 25,
    /** The pro must be at least this many overall points better than the offering club's weakest starter. */
    OFFER_MARGIN: 1,
    /** From this age the pro is asked each season end whether to retire. */
    RETIRE_ASK_FROM: 34,
    RETIRE_AT: 38,
    /** The club renews the pro's contract with this many weeks left, for RENEW_WEEKS. */
    RENEW_WITHIN: 12,
    RENEW_WEEKS: 104,
    /** The club raises the pro's wage to his rating's wage once that is this much above what he is paid. */
    RAISE_WHEN_BEHIND: 1.25,
    /** Personal match goal: the rating a starter is asked for, by squad rank (best player first, then everyone else). */
    GOAL_RATING_BY_RANK: [1.1, 1.05] as const,
    GOAL_RATING_BASE: 1.0,
    /** Meeting the goal: clubs scout the pro this many weeks sooner, and his morale rises. */
    GOAL_SCOUT_WEEKS: 1,
    GOAL_MORALE: 3,
}

export const PRO_ROLES: { role: PlayerRole; label: string }[] = [
    { role: PlayerRole.RIFLER, label: "Rifler" },
    { role: PlayerRole.ENTRY_FRAGGER, label: "Entry" },
    { role: PlayerRole.AWPER, label: "AWPer" },
    { role: PlayerRole.SUPPORT, label: "Support" },
    { role: PlayerRole.IGL, label: "IGL" },
]

type ProSave = Pick<GameSave, "proCareer">

export function isProActive(save: ProSave): boolean {
    return !!save.proCareer && save.proCareer.retiredWeek == null
}

export function proPlayer(save: GameSave): PlayerSaveData | undefined {
    const id = save.proCareer?.playerId
    return id ? save.players.find(p => p.id === id) : undefined
}

export const ovrOf = (p: PlayerSaveData, week?: number): number => evaluatePlayer(p, undefined, undefined, week).overallRating

/** Stats that make a player his role; a new pro is strongest in them. */
const SIGNATURE: Record<string, readonly string[]> = {
    [PlayerRole.AWPER]: ["awp", "reaction"],
    [PlayerRole.ENTRY_FRAGGER]: ["entry", "reaction", "rifle"],
    [PlayerRole.IGL]: ["leader", "tactic"],
    [PlayerRole.SUPPORT]: ["grenades", "teamwork"],
    [PlayerRole.RIFLER]: ["rifle", "skill"],
}

const SHIFTED_STATS = ["skill", "awp", "rifle", "pistol", "grenades", "creativity", "clutch", "tactic", "entry", "trading", "leader", "teamwork", "reaction", "eyesight"] as const

/** Moves the skill stats together until the overall rating is as close to `target` as it gets. */
function tuneToOverall(base: PlayerSaveData, target: number, week: number): PlayerSaveData {
    const at = (shift: number): PlayerSaveData => {
        const p = { ...base } as Record<string, unknown>
        for (const k of SHIFTED_STATS) {
            const v = base[k as keyof PlayerSaveData]
            if (typeof v === "number") p[k] = Math.max(1, Math.min(99, Math.round(v + shift)))
        }
        return p as unknown as PlayerSaveData
    }
    let lo = -40, hi = 40
    for (let i = 0; i < 14; i++) {
        const mid = (lo + hi) / 2
        if (ovrOf(at(mid), week) < target) lo = mid
        else hi = mid
    }
    return at(hi)
}

/**
 * The coach's starting five: the best five by overall rating once each role
 * missing from the five is counted against it (MODES-10: the same pick the
 * computer clubs make, engine/ai/lineup.ts), so the club's only IGL is not
 * left on the bench. Starters first, then the bench, each best first.
 */
export function coachLineup(save: GameSave, team: TeamSaveData): void {
    const rating = new Map(team.rosterIds.map(id => {
        const p = save.players.find(x => x.id === id)
        const unavailable = !p || p.isRetired || (p.injury && p.injury.weeksRemaining > 0)
        return [id, unavailable ? -1 : ovrOf(p!, save.currentWeek)]
    }))
    const available = team.rosterIds.map(id => save.players.find(p => p.id === id)).filter((p): p is PlayerSaveData => !!p && rating.get(p.id)! >= 0)
    const five = new Set(bestAILineup(available, save.currentWeek).five.map(p => p.id))
    const order = team.rosterIds.map((id, i) => ({ id, i }))
    order.sort((a, b) => Number(five.has(b.id)) - Number(five.has(a.id)) || (rating.get(b.id)! - rating.get(a.id)!) || a.i - b.i)
    team.rosterIds = order.map(o => o.id)
}

export interface ProStatus {
    player: PlayerSaveData
    team: TeamSaveData
    ovr: number
    /** 1 = best in the squad. */
    squadRank: number
    squadSize: number
    starter: boolean
    weeksUntilOffers: number
}

export function proStatus(save: GameSave): ProStatus | null {
    const player = proPlayer(save)
    const team = save.teams.find(t => t.id === save.playerTeamId)
    if (!player || !team || !save.proCareer) return null
    const ovr = ovrOf(player, save.currentWeek)
    const ratings = team.rosterIds.map(id => save.players.find(p => p.id === id)).filter((p): p is PlayerSaveData => !!p).map(p => ovrOf(p, save.currentWeek))
    const squadRank = 1 + ratings.filter(r => r > ovr).length
    const since = save.proCareer.lastOfferWeek ?? save.proCareer.startWeek
    return {
        player, team, ovr, squadRank, squadSize: ratings.length,
        starter: team.rosterIds.indexOf(player.id) > -1 && team.rosterIds.indexOf(player.id) < 5,
        weeksUntilOffers: Math.max(0, since + PRO_TUNING.OFFER_EVERY - save.currentWeek),
    }
}

/**
 * The rating the pro is asked for in his next match: higher for the squad's
 * best players. Null when he is not in the starting five (or no pro career).
 */
export function proMatchGoal(save: GameSave): number | null {
    if (!isProActive(save)) return null
    const status = proStatus(save)
    if (!status || !status.starter) return null
    return PRO_TUNING.GOAL_RATING_BY_RANK[status.squadRank - 1] ?? PRO_TUNING.GOAL_RATING_BASE
}

/**
 * Judges the pro's rating in a finished match against his goal. Meeting it
 * brings the next club scouting a week closer and lifts his morale. Returns
 * the result, or null when he did not play or there is no goal (bench,
 * no active pro career, match already judged). Pass the goal read before
 * the match's results were applied, so the target judged is the one shown.
 */
export function recordProMatch(save: GameSave, matchId: string, rating: number | undefined, goal?: number | null): ProGoalResult | null {
    if (rating == null || !Number.isFinite(rating) || !save.proCareer || !isProActive(save)) return null
    // The goal as it stood before the match (the match's XP can move the squad order).
    const target = goal === undefined ? proMatchGoal(save) : goal
    if (target == null) return null
    const goals = save.proCareer.goals ?? { set: 0, hit: 0 }
    if (goals.last?.matchId === matchId) return null
    const hit = rating >= target
    const result: ProGoalResult = { matchId, week: save.currentWeek, rating: Math.round(rating * 100) / 100, target, hit }
    save.proCareer.goals = { set: goals.set + 1, hit: goals.hit + (hit ? 1 : 0), last: result }
    if (hit) {
        save.proCareer.lastOfferWeek = (save.proCareer.lastOfferWeek ?? save.proCareer.startWeek) - PRO_TUNING.GOAL_SCOUT_WEEKS
        const player = proPlayer(save)
        if (player) player.morale = Math.min(100, (player.morale ?? 50) + PRO_TUNING.GOAL_MORALE)
    }
    return result
}

/** Weekly wage the club pays its pro, by rating. */
export function proWage(ovr: number): number {
    return Math.round(150 + Math.max(0, ovr - 40) * 40)
}

const middle = (xs: number[]): number => {
    const v = [...xs].sort((a, b) => a - b), m = Math.floor(v.length / 2)
    return v.length % 2 ? v[m] : Math.round((v[m - 1] + v[m]) / 2)
}

/**
 * Owner decision B5 (MODES-10): the wage `team` pays the pro. At most the
 * middle wage of the starting five the coach would field without him, so a
 * rookie on the bench never out-earns the starters. Once he is rated at least
 * as high as the middle of those five, his full rating wage (proWage). With no
 * known starter wages, proWage as before.
 */
export function proClubWage(save: GameSave, team: TeamSaveData, player: PlayerSaveData): number {
    const ovr = ovrOf(player, save.currentWeek)
    const full = proWage(ovr)
    const squad = team.rosterIds.map(id => save.players.find(p => p.id === id)).filter((p): p is PlayerSaveData => !!p && p.id !== player.id && !p.isRetired)
    const five = bestAILineup(squad, save.currentWeek).five
    const wages = five.map(p => save.contracts.find(c => c.playerId === p.id && c.teamId === team.id)?.salaryPerWeek ?? 0).filter(w => w > 0)
    if (!wages.length || ovr >= middle(five.map(p => ovrOf(p, save.currentWeek)))) return full
    return Math.min(full, middle(wages))
}

export interface ProStartInput { nickname: string; role: PlayerRole; nationality?: string }

/** START-49: a pro's nickname may not repeat a player's already in the world (case and spacing ignored). */
export function proNicknameTaken(nickname: string, players: ReadonlyArray<{ nickname?: string }>): boolean {
    const name = nickname.trim().toLowerCase()
    return !!name && players.some(p => (p.nickname ?? "").trim().toLowerCase() === name)
}

/**
 * MODES-19: the player a pro in `role` has to pass at a club: the starter in
 * that role in the five the coach would field (bestAILineup, as coachLineup
 * picks it), with his OVR. Null when nobody in that role starts there.
 */
export function proRival(roster: PlayerSaveData[], role: PlayerRole, week?: number): { player: PlayerSaveData; ovr: number } | null {
    const five = bestAILineup(roster.filter(p => !p.isRetired && !(p.injury && p.injury.weeksRemaining > 0)), week ?? 1).five
    const rated = five.filter(p => p.role === role).map(player => ({ player, ovr: ovrOf(player, week) }))
    return rated.sort((a, b) => b.ovr - a.ovr || a.player.id.localeCompare(b.player.id))[0] ?? null
}

/**
 * Creates the pro at the managed club (a 17-year-old a little behind the
 * starters, with a high ceiling), hands the club to its staff and opens
 * the pro career. Returns the player, or null when the club is missing.
 */
export function startProCareer(save: GameSave, input: ProStartInput): PlayerSaveData | null {
    const team = save.teams.find(t => t.id === save.playerTeamId)
    if (!team || save.proCareer) return null
    // First hours: the new career's short opening deal is a manager's story, not a pro's.
    restoreOpeningContract(save)
    const rng = new SeededRNG(deriveSeed(save.saveId, "pro-start", input.nickname))
    const identity = generateProspect("LOCAL", input.nationality, rng)
    const base = prospectToPlayerData(identity, save.currentWeek, rng) as unknown as PlayerSaveData
    // Audit 17 MODES-20: "just behind their starters" means the five the coach
    // would field (coachLineup), not the first five in roster order.
    const squad = team.rosterIds.map(id => save.players.find(p => p.id === id)).filter((p): p is PlayerSaveData => !!p)
    const starters = bestAILineup(squad, save.currentWeek).five
    const weakest = starters.length ? Math.min(...starters.map(p => ovrOf(p, save.currentWeek))) : 45
    const nickname = input.nickname.trim().slice(0, 24) || identity.nickname
    const shaped = tuneToOverall({
        ...base,
        id: `pro_${save.saveId}`,
        nickname,
        name: `${identity.firstName} "${nickname}" ${identity.lastName}`,
        ...Object.fromEntries((SIGNATURE[input.role] ?? []).map(k => {
            const stats = SHIFTED_STATS.map(s => Number((base as unknown as Record<string, unknown>)[s]) || 50)
            return [k, Math.min(99, Math.max(Number((base as unknown as Record<string, unknown>)[k]) || 50, Math.max(...stats) + 4))]
        })),
        role: input.role,
        roleLocked: true,
        age: PRO_TUNING.START_AGE,
        tier: "ROOKIE",
        morale: 75, form: 55, fatigue: 0, health: 100, energy: 100, maxEnergy: 100, loyalty: 70,
    } as PlayerSaveData, Math.max(30, weakest - PRO_TUNING.START_BELOW_STARTERS), save.currentWeek)
    const [pLo, pHi] = PRO_TUNING.START_POTENTIAL
    const player: PlayerSaveData = { ...shaped, potential: rng.int(pLo, pHi) }
    save.players.push(player)
    const wage = proClubWage(save, team, player)
    team.rosterIds.push(player.id)
    save.contracts.push({ playerId: player.id, teamId: team.id, salaryPerWeek: wage, startWeek: save.currentWeek, endWeek: save.currentWeek + PRO_TUNING.RENEW_WEEKS, buyout: 0 })
    // Audit 28 MODES-08: the staff run every chore but the league matches:
    // those are the pro's to play (the switch sits on /staff, which he can't open).
    save.delegation = Object.fromEntries(DELEGATION_AREAS.filter(a => a !== "matches").map(a => [a, true]))
    save.proCareer = { playerId: player.id, startWeek: save.currentWeek, clubs: [{ teamId: team.id, fromWeek: save.currentWeek }] }
    // The manager's career rival is not the pro's story (first hours: none in a pro career).
    clearCareerRival(save)
    coachLineup(save, team)
    save.eventsLog.unshift({
        id: `pro_start_${save.saveId}`, type: "CAREER_UPDATE", week: save.currentWeek, acknowledged: false,
        data: {
            teamId: team.id, playerId: player.id,
            ...eventText({ key: "pcr.start.t", params: { name: nickname, club: team.name } },
                { key: "pcr.start.m", params: { name: nickname, age: PRO_TUNING.START_AGE, role: { key: `market.role.${input.role}` } } }),
        },
    })
    return player
}

/** The best club that wants the pro now: one step up in reputation, where he would start. */
export function findOfferingClub(save: GameSave): TeamSaveData | undefined {
    const player = proPlayer(save)
    const current = save.teams.find(t => t.id === save.playerTeamId)
    if (!player || !current) return undefined
    const ovr = ovrOf(player, save.currentWeek)
    let best: TeamSaveData | undefined
    for (const t of save.teams) {
        // SMOKE-B-05: a club with a full squad has no place to sign him (the
        // same cap the pro setup applies to its clubs, MODES-20).
        if (t.id === current.id || t.rosterIds.length < 5 || t.rosterIds.length >= SENIOR_ROSTER_MAX) continue
        if (t.reputation <= current.reputation || t.reputation > current.reputation + PRO_TUNING.OFFER_MAX_REP_STEP) continue
        const starters = t.rosterIds.slice(0, 5).map(id => save.players.find(p => p.id === id)).filter((p): p is PlayerSaveData => !!p)
        if (starters.length < 5) continue
        const weakest = Math.min(...starters.map(p => ovrOf(p, save.currentWeek)))
        if (ovr < weakest + PRO_TUNING.OFFER_MARGIN) continue
        // Audit 17 MODES-11: the offer promises a starting place, so the club's
        // coach must field him: he joins a copy of the squad and has to be in
        // the role-balanced five the coach would pick (coachLineup).
        const squad = t.rosterIds.map(id => save.players.find(p => p.id === id)).filter((p): p is PlayerSaveData => !!p && p.id !== player.id)
        if (!bestAILineup([...squad, player], save.currentWeek).five.some(p => p.id === player.id)) continue
        if (!best || t.reputation > best.reputation || (t.reputation === best.reputation && t.id < best.id)) best = t
    }
    return best
}

/**
 * SMOKE-B-10: the starter the pro would push out of the five the club's coach
 * fields (coachLineup's pick, with and without him), or undefined when he
 * would not start there.
 */
export function offerDisplaces(save: GameSave, team: TeamSaveData, player: PlayerSaveData): PlayerSaveData | undefined {
    const squad = team.rosterIds.map(id => save.players.find(p => p.id === id)).filter((p): p is PlayerSaveData => !!p && p.id !== player.id)
    const before = bestAILineup(squad, save.currentWeek).five
    const after = new Set(bestAILineup([...squad, player], save.currentWeek).five.map(p => p.id))
    if (!after.has(player.id)) return undefined
    return before.find(p => !after.has(p.id))
}

/**
 * Moves the pro to `toTeamId`: the new club signs him on a fresh contract,
 * replaces its weakest starter's place in the order, and its staff take over
 * as the career's club.
 */
export function moveProPlayer(save: GameSave, toTeamId: string): boolean {
    const player = proPlayer(save)
    const from = save.teams.find(t => t.id === save.playerTeamId)
    const to = save.teams.find(t => t.id === toTeamId)
    if (!player || !from || !to || from.id === to.id || !save.proCareer) return false
    from.rosterIds = from.rosterIds.filter(id => id !== player.id)
    save.contracts = save.contracts.filter(c => c.playerId !== player.id)
    const wage = proClubWage(save, to, player)
    to.rosterIds.push(player.id)
    save.contracts.push({ playerId: player.id, teamId: to.id, salaryPerWeek: wage, startWeek: save.currentWeek, endWeek: save.currentWeek + PRO_TUNING.RENEW_WEEKS, buyout: 0 })
    closeStint(save, "moved")
    switchClubManagement(save, from, to)
    save.managerDetails.lastJobChangeWeek = save.currentWeek
    save.managerDetails.tenureStartWeek = save.currentWeek + 1
    openStint(save)
    save.proCareer.clubs.push({ teamId: to.id, fromWeek: save.currentWeek })
    if (from.rosterIds.length < 5) fillAIRosterToFive(save, from)
    coachLineup(save, to)
    save.eventsLog.unshift({
        id: `pro_moved_${to.id}_${save.currentWeek}`, type: "CAREER_UPDATE", week: save.currentWeek, acknowledged: false,
        data: { teamId: to.id, playerId: player.id, ...eventText({ key: "pcr.moved.t", params: { name: player.nickname, club: to.name } }, { key: "pcr.moved.m", params: { name: player.nickname, club: to.name } }) },
    })
    return true
}

/** Ends the pro career: he retires, and the save carries on with you as the club's manager. */
export function retirePro(save: GameSave): boolean {
    const player = proPlayer(save)
    if (!player || !save.proCareer || save.proCareer.retiredWeek != null) return false
    const team = save.teams.find(t => t.id === save.playerTeamId)
    player.isRetired = true
    player.retirementWeek = save.currentWeek
    if (team) {
        team.rosterIds = team.rosterIds.filter(id => id !== player.id)
        if (team.rosterIds.length < 5) fillAIRosterToFive(save, team)
    }
    save.contracts = save.contracts.filter(c => c.playerId !== player.id)
    save.proCareer.retiredWeek = save.currentWeek
    // Club goals stay off during the pro career (the staff ran the club). The
    // first check after retirement is silent, like a job change
    // (engine/club-management.ts): what the staff achieved pays nothing.
    if (save.clubGoals) save.clubGoals = { ...save.clubGoals, rebase: true }
    // Audit 17 MODES-22: the manager's tenure starts now: his own chores (the
    // staff's delegation was the pro career's), a new board with its grace
    // period instead of the confidence the staff ran down, and the board brief.
    save.delegation = {}
    if (team) {
        save.boardState = undefined
        save.managerDetails.tenureStartWeek = save.currentWeek + 1
        ensureBoardState(save)
        queueMoment(save, { key: `welcome:${save.saveId}:retired`, kind: "welcome", week: save.currentWeek, teamId: team.id })
    }
    save.eventsLog.unshift({
        id: `pro_retired_${save.currentWeek}`, type: EventType.RETIREMENT, week: save.currentWeek, acknowledged: false,
        data: { playerId: player.id, playerName: player.nickname, teamId: team?.id, ...eventText({ key: "pcr.retired.t", params: { name: player.nickname } }, { key: "pcr.retired.m", params: { name: player.nickname, age: player.age, clubs: { key: "pcr.clubs", count: save.proCareer.clubs.length }, club: team?.name ?? "the club" } }) },
    })
    return true
}

/**
 * The pro's week, run once per week tick after the board: contract renewal,
 * the coach's lineup, a club offer when one is due, and the retirement
 * question late in the career.
 */
export function processProWeek(save: GameSave): void {
    if (!isProActive(save) || !save.proCareer) return
    const player = proPlayer(save)
    const team = save.teams.find(t => t.id === save.playerTeamId)
    if (!player || !team) return
    if (player.isRetired) { save.proCareer.retiredWeek = save.currentWeek; return }

    const contract = save.contracts.find(c => c.playerId === player.id)
    // B5: raises and renewals aim at the club's wage for him (proClubWage);
    // a wage is never cut, so older saves keep what he is paid.
    const due = proClubWage(save, team, player)
    if (!contract) {
        save.contracts.push({ playerId: player.id, teamId: team.id, salaryPerWeek: due, startWeek: save.currentWeek, endWeek: save.currentWeek + PRO_TUNING.RENEW_WEEKS, buyout: 0 })
    } else if (contract.endWeek - save.currentWeek <= PRO_TUNING.RENEW_WITHIN) {
        contract.endWeek = save.currentWeek + PRO_TUNING.RENEW_WEEKS
        contract.salaryPerWeek = Math.max(contract.salaryPerWeek, due)
    } else if (due >= contract.salaryPerWeek * PRO_TUNING.RAISE_WHEN_BEHIND) {
        // MODES-08: a pro who has outgrown his deal gets a raise, not a
        // two-year wait for the renewal.
        contract.salaryPerWeek = due
    }
    if (team.rosterIds.length < 5) fillAIRosterToFive(save, team)
    coachLineup(save, team)

    const since = save.proCareer.lastOfferWeek ?? save.proCareer.startWeek
    if (save.currentWeek - since >= PRO_TUNING.OFFER_EVERY) {
        const club = findOfferingClub(save)
        save.proCareer.lastOfferWeek = save.currentWeek
        const id = club ? `pro_offer_${club.id}_${save.currentWeek}` : ""
        if (club && !save.eventsLog.some(e => e.id === id)) {
            const rival = offerDisplaces(save, club, player)
            save.eventsLog.unshift({
                id, type: "CAREER_UPDATE", week: save.currentWeek, acknowledged: false,
                data: {
                    playerId: player.id, teamId: team.id, offeringTeamId: club.id, offeringTeamName: club.name,
                    ...eventText({ key: "pcr.offer.t", params: { club: club.name, name: player.nickname } },
                        rival
                            ? { key: "pcr.offer.mRival", params: { club: club.name, rank: club.worldRanking ?? "–", current: team.name, rival: rival.nickname } }
                            : { key: "pcr.offer.m", params: { club: club.name, rank: club.worldRanking ?? "–", current: team.name } }),
                },
                choices: [
                    { id: "accept", ...choiceText({ key: "pcr.offer.join", params: { club: club.name } }), effects: { follows: { key: "pcr.offer.followsTo", params: { club: club.name } } } },
                    { id: "stay", ...choiceText({ key: "pcr.offer.stay", params: { club: team.name } }), effects: {} },
                ],
            })
        }
    }

    if (save.currentWeek % 52 === 0 && player.age >= PRO_TUNING.RETIRE_ASK_FROM) {
        if (player.age >= PRO_TUNING.RETIRE_AT) { retirePro(save); return }
        const id = `pro_retire_${save.currentWeek}`
        if (!save.eventsLog.some(e => e.id === id)) {
            save.eventsLog.unshift({
                id, type: "CAREER_UPDATE", week: save.currentWeek, acknowledged: false,
                data: { playerId: player.id, teamId: team.id, ...eventText({ key: "pcr.retireAsk.t", params: { name: player.nickname, age: player.age } }, { key: "pcr.retireAsk.m", params: { club: team.name, at: PRO_TUNING.RETIRE_AT } }) },
                choices: [
                    { id: "play_on", ...choiceText({ key: "pcr.retireAsk.play" }), effects: {} },
                    { id: "retire", ...choiceText({ key: "pcr.retireAsk.retire" }), effects: { follows: { key: "pcr.retireAsk.follows" } } },
                ],
            })
        }
    }
}

/** Is this open decision the pro's own (offers, retirement, his workload or knocks)? */
export function isProDecision(save: GameSave, e: { id: string; data?: Record<string, unknown> }): boolean {
    if (e.id.startsWith("pro_")) return true
    return !!save.proCareer && e.data?.playerId === save.proCareer.playerId
}

/**
 * The staff answer every open club decision with its default (bids lapse);
 * the pro's own stay open. Sets each one's deadline to last week so
 * expireDecisions settles it the same way an unanswered decision is settled.
 */
export function handClubDecisionsToStaff(save: GameSave): number {
    if (!isProActive(save)) return 0
    let n = 0
    for (const e of save.eventsLog) {
        // A bid for the pro is the club's to answer too: the staff let it lapse
        // (his moves come as club offers, pro_offer_).
        if (!isOpenDecision(e) || (isProDecision(save, e) && String(e.type) !== "TRANSFER_OFFER")) continue
        if (String(e.type) === "JOB_OFFER") { e.data = { ...e.data, isWithdrawn: true }; e.choices = []; continue }
        if (String(e.type) === "TRANSFER_OFFER") e.data = { ...e.data, expiresWeek: save.currentWeek }
        else e.data = { ...e.data, deadlineWeek: save.currentWeek - 1 }
        n++
    }
    return n
}
