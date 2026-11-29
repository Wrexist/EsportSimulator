/**
 * Club goals: the chain of short goals that takes over from the first-session
 * guide (progression update B2). Twenty goals in four chapters, each a pure
 * read of the save, so they can be checked at any time and shown anywhere.
 *
 * Pattern of engine/milestone-checker.ts and engine/legacy-goals.ts: stable
 * ids, fired once. The record is the optional save field `clubGoals`
 * (goal id → week it was completed). The first check of a career records
 * every goal it already meets at week 0, quietly: no toast and no XP, so an
 * older career does not get a pile of rewards, and nobody is asked to do what
 * they already did. A new career takes that first check when it is created.
 *
 * Club goals belong to the career and stay with it through a job change, but
 * the first check at a new club is silent too (ClubGoalsState.rebase): what
 * that club already meets is not the manager's work and pays nothing.
 *
 * Chapters run in order for display; a goal of a later chapter that comes
 * true early is simply recorded. A finished chapter is recorded too, so its
 * XP is paid once.
 *
 * Not in a Draft Cup or Weekly Challenge run, not in an active pro career,
 * not between clubs. Sandbox saves record goals but earn no XP. No RNG, no
 * clock: everything reads the save.
 */
import type { CompletedMatchSaveData, GameSave, TeamSaveData } from "./save-types"
import type { TextRef } from "@/lib/i18n"
import { PROGRESSION_TUNING } from "@/lib/balance-tuning"
import { availableStarters } from "@/lib/first-session"
import { awardManagerXp } from "./manager-progression"
import { isOfficialMatch } from "./personality"
import { isProActive } from "./pro-career"
import { isLeagueMatchId } from "./season/regional-league"
import { TEAM_TIER_THRESHOLDS } from "./tier-system"
import { formatCurrency } from "@/lib/utils-extended"

/** Goal id → the week it was completed (0 = already met when club goals arrived). */
export interface ClubGoalsState {
    done: Record<string, number>
    /** Chapter number ("1".."4") → the week it was finished (0 = already finished at the first check). */
    chapters?: Record<string, number>
    /**
     * Set when the manager takes a new club (engine/club-management.ts): the
     * next check is silent like a career's first one, so goals the new club
     * already meets are recorded at week 0 without toasts or XP. The record
     * so far is kept; the check clears the flag.
     */
    rebase?: true
}

export type ClubGoalChapter = 1 | 2 | 3 | 4

export interface ClubGoal {
    id: string
    chapter: ClubGoalChapter
    /** The screen where the goal is done. */
    href: (save: GameSave, team: TeamSaveData) => string
    /** True when the career meets the goal now (save only). */
    isMet: (save: GameSave, team: TeamSaveData) => boolean
    /** While open: a concrete next move that replaces the "why" line (null: keep it). */
    hint?: (save: GameSave, team: TeamSaveData) => TextRef | null
}

export const CLUB_GOAL_CHAPTERS = 4
/** Weeks the "all club goals done" line stays on Home after the last chapter is finished. */
export const CLUB_GOALS_DONE_SHOW_WEEKS = 4

/** Facilities a club is given, not built: a created club's training room, and the two rooms old saves got on load. */
const GIVEN_FACILITY_IDS = new Set(["room_train", "room_rec"])
/** The world rank cutoffs of the Semi-Pro and Pro club tiers (engine/tier-system.ts). */
const SEMI_PRO_RANK = TEAM_TIER_THRESHOLDS.semiPro
const PRO_RANK = TEAM_TIER_THRESHOLDS.pro
/**
 * Premium sponsors sign only inside this world rank (store/slices/team-facilities-slice.ts
 * PREMIUM_TIER_RANK_THRESHOLD, shown by components/sponsorships/sponsor-tiers.ts PREMIUM_RANK).
 * Kept here so the engine does not read a screen module; club-goals.test.ts checks the three agree.
 */
const PREMIUM_RANK = 30
/**
 * The fee of one scouting mission (store/slices/scouting-slice.ts SCOUTING_COST_BASIC).
 * Kept here so the engine does not read a store module; club-goals.test.ts checks they agree.
 */
export const SCOUT_MISSION_COST = 3000

const owns = (teamId: string) => (m: { homeTeamId?: string; awayTeamId?: string }) => m.homeTeamId === teamId || m.awayTeamId === teamId

/** A forfeit has no maps: it was not played. */
function played(m: CompletedMatchSaveData): boolean {
    const maps = (m.result as { maps?: unknown[] } | undefined)?.maps
    return !(Array.isArray(maps) && maps.length === 0)
}

function won(m: CompletedMatchSaveData, teamId: string): boolean {
    const r = m.result
    if (!r) return false
    if (r.winnerId) return r.winnerId === teamId
    return m.homeTeamId === teamId ? r.homeScore > r.awayScore : r.awayScore > r.homeScore
}

function wins(save: GameSave, teamId: string, filter: (m: CompletedMatchSaveData) => boolean): number {
    return (save.completedMatches ?? []).filter(m => owns(teamId)(m) && played(m) && filter(m) && won(m, teamId)).length
}

/** The club's world rank; 0 when unranked. */
const rank = (team: TeamSaveData) => team.worldRanking && team.worldRanking > 0 ? team.worldRanking : 0
const rankWithin = (team: TeamSaveData, cutoff: number) => rank(team) > 0 && rank(team) <= cutoff

function staffOfRole(save: GameSave, team: TeamSaveData, role: string) {
    return (save.staff ?? []).find(s => s.role === role && s.teamId === team.id && team.staffIds?.includes(s.id)
        && (s.contractEndWeek == null || s.contractEndWeek > save.currentWeek))
}
function activeStaffOfRole(save: GameSave, team: TeamSaveData, role: string): boolean {
    return !!staffOfRole(save, team, role)
}

/**
 * FIXES-05: the scout goal stalled for weeks in the first hours playthrough (Home said "Hire a
 * scout and scout a player" with only why it matters). While it is open, Home names the
 * cheapest way: the cheapest scout on the staff market and his listed wage, then one mission
 * at its fee; with a scout already hired, the mission alone.
 */
function scoutHint(save: GameSave, team: TeamSaveData): TextRef | null {
    const cost = formatCurrency(SCOUT_MISSION_COST, "$", true)
    const hired = staffOfRole(save, team, "scout")
    if (hired) return { key: "goal.scout.hintMission", params: { name: hired.name, cost } }
    const cheapest = (save.marketStaff ?? [])
        .filter(s => s.role === "scout" && Number.isFinite(s.salaryPerWeek) && s.salaryPerWeek > 0)
        .sort((a, b) => a.salaryPerWeek - b.salaryPerWeek || a.id.localeCompare(b.id))[0]
    if (!cheapest) return null
    return { key: "goal.scout.hintHire", params: { name: cheapest.name, wage: formatCurrency(cheapest.salaryPerWeek, "$", true), cost } }
}

/** League wins: the finished splits' tables plus the split being played (results survive the match-log cap there). */
function leagueWins(save: GameSave, teamId: string): number {
    const league = save.league
    let fromTables = 0
    for (const split of league?.history ?? []) {
        for (const d of split.divisions) {
            const row = d.table.find(r => r[0] === teamId)
            if (row) fromTables += row[2]
        }
    }
    const current = league?.current
    if (current && !(league?.history ?? []).some(h => h.id === current.id)) {
        for (const d of current.divisions) fromTables += d.standings.find(s => s.teamId === teamId)?.wins ?? 0
    }
    return Math.max(fromTables, wins(save, teamId, m => isLeagueMatchId(m.id)))
}

/** Final table positions (1-based, with the division size) of every finished split the club played. */
function splitFinishes(save: GameSave, teamId: string): Array<{ position: number; size: number }> {
    const out: Array<{ position: number; size: number }> = []
    const seen = new Set<string>()
    for (const split of save.league?.history ?? []) {
        seen.add(split.id)
        for (const d of split.divisions) {
            const i = d.table.findIndex(r => r[0] === teamId)
            if (i >= 0) out.push({ position: i + 1, size: d.table.length })
        }
    }
    const current = save.league?.current
    if (current?.completed && !seen.has(current.id)) {
        for (const d of current.divisions) {
            const i = d.standings.findIndex(s => s.teamId === teamId)
            if (i >= 0) out.push({ position: i + 1, size: d.standings.length })
        }
    }
    return out
}

function wasPromoted(save: GameSave, teamId: string): boolean {
    if ((save.league?.history ?? []).some(s => s.divisions.some(d => d.promoted?.includes(teamId)))) return true
    if ((save.league?.current?.divisions ?? []).some(d => d.promoted?.includes(teamId))) return true
    return (save.recordBook?.honours ?? []).some(h => h.userClub?.teamId === teamId && h.userClub?.tierMove === "promoted")
}

/** Trophies won since the manager took the club over. */
function trophiesWon(save: GameSave, team: TeamSaveData): number {
    const from = save.managerDetails?.tenureStartWeek ?? 1
    return (team.trophies ?? []).filter(t => t.week >= from).length
}

function reachedFinal(save: GameSave, team: TeamSaveData): boolean {
    const mine = owns(team.id)
    if ((save.completedMatches ?? []).some(m => m.stage === "Grand Final" && mine(m))) return true
    if ((save.scheduledMatches ?? []).some(m => m.stage === "Grand Final" && mine(m))) return true
    if ((save.tournaments ?? []).some(t => (t.playoffBracket ?? []).some(m => m.stage === "Grand Final" && mine(m)))) return true
    // A trophy is a final won (division titles included).
    return trophiesWon(save, team) > 0
}

const fixed = (href: string) => () => href

/** The goal table, in display order. Ids are stable: they are stored in saves. */
export const CLUB_GOALS: readonly ClubGoal[] = [
    // Chapter 1 · Find your feet
    { id: "five", chapter: 1, href: fixed("/transfers"), isMet: (save, team) => availableStarters(team, save.players ?? []) >= 5 },
    { id: "sponsor", chapter: 1, href: fixed("/sponsorships"), isMet: (_save, team) => (team.sponsors ?? []).length > 0 },
    { id: "coach", chapter: 1, href: fixed("/staff"), isMet: (save, team) => activeStaffOfRole(save, team, "coach") },
    { id: "scrimWin", chapter: 1, href: fixed("/schedule"), isMet: (save, team) => wins(save, team.id, m => !!m.isScrim) > 0 },
    { id: "officialWin", chapter: 1, href: fixed("/schedule"), isMet: (save, team) => wins(save, team.id, isOfficialMatch) > 0 },
    // Chapter 2 · Build a club
    { id: "facility", chapter: 2, href: fixed("/basecamp"), isMet: (_save, team) => (team.facilities ?? []).some(f => f.level >= 2 || !GIVEN_FACILITY_IDS.has(f.id)) },
    {
        id: "scout", chapter: 2,
        href: (save, team) => activeStaffOfRole(save, team, "scout") ? "/scouting" : "/staff",
        // A mission needs a scout on the staff, so a report or a mission running means both are done.
        isMet: save => !!save.activeScoutingMission || (save.scoutedPlayers ?? []).length > 0,
        hint: scoutHint,
    },
    {
        id: "signing", chapter: 2, href: fixed("/transfers"),
        isMet: (save, team) => (save.transferHistory ?? []).some(r => r.toTeamId === team.id && (r.type === "TRANSFER" || r.type === "SIGNING")),
    },
    {
        // Proposal: "register for an event". The club is also entered for open events on its own, so a
        // registration cannot be told apart in the save; playing a tournament match can.
        id: "tournament", chapter: 2, href: fixed("/tournaments"),
        isMet: (save, team) => (save.completedMatches ?? []).some(m => owns(team.id)(m) && played(m) && isOfficialMatch(m) && !isLeagueMatchId(m.id)),
    },
    { id: "leagueWins", chapter: 2, href: fixed("/league"), isMet: (save, team) => leagueWins(save, team.id) >= 3 },
    // Chapter 3 · Climb
    { id: "topHalf", chapter: 3, href: fixed("/league"), isMet: (save, team) => splitFinishes(save, team.id).some(f => f.position <= Math.floor(f.size / 2)) },
    { id: "top150", chapter: 3, href: fixed("/rankings"), isMet: (_save, team) => rankWithin(team, SEMI_PRO_RANK) },
    {
        // A club in its region's top division has nothing to be promoted to: met.
        id: "promotion", chapter: 3, href: fixed("/league"),
        isMet: (save, team) => team.leagueDivisionLevel === 1 || wasPromoted(save, team.id),
    },
    { id: "final", chapter: 3, href: fixed("/tournaments"), isMet: (save, team) => reachedFinal(save, team) },
    { id: "trophy", chapter: 3, href: fixed("/tournaments"), isMet: (save, team) => trophiesWon(save, team) > 0 },
    // Chapter 4 · Contend (Premium last: it needs the top 30 first)
    { id: "top85", chapter: 4, href: fixed("/rankings"), isMet: (_save, team) => rankWithin(team, PRO_RANK) },
    { id: "academy", chapter: 4, href: fixed("/academy"), isMet: (_save, team) => (team.academyFacility?.level ?? 0) >= 1 },
    // A region with fewer divisions is already there.
    { id: "division3", chapter: 4, href: fixed("/league"), isMet: (_save, team) => typeof team.leagueDivisionLevel === "number" && team.leagueDivisionLevel >= 1 && team.leagueDivisionLevel <= 3 },
    { id: "top30", chapter: 4, href: fixed("/rankings"), isMet: (_save, team) => rankWithin(team, PREMIUM_RANK) },
    { id: "premium", chapter: 4, href: fixed("/sponsorships"), isMet: (_save, team) => (team.sponsors ?? []).some(s => s.tier === "PREMIUM" || s.tier === "ELITE") },
]

const goalsOfChapter = (chapter: number) => CLUB_GOALS.filter(g => g.chapter === chapter)

/** The managed club when club goals apply to this save; undefined in a cup run, a pro career or between clubs. */
export function clubGoalsTeam(save: GameSave): TeamSaveData | undefined {
    if (save.draftCup) return undefined
    if (isProActive(save)) return undefined
    if (save.gameOverReason) return undefined
    return (save.teams ?? []).find(t => t.id === save.playerTeamId)
}

/** Ids of the club goals completed in the given week, in table order. */
export function clubGoalsDoneInWeek(save: Pick<GameSave, "clubGoals">, week: number): string[] {
    const done = save.clubGoals?.done ?? {}
    if (!(week > 0)) return []
    return CLUB_GOALS.filter(g => done[g.id] === week).map(g => g.id)
}

/** The goal's one-line title as a translation key. */
export function clubGoalTitleRef(goalId: string): TextRef {
    return { key: `goal.${goalId}.t` }
}

/** Why the goal matters, one line, as a translation key. */
export function clubGoalReasonRef(goalId: string): TextRef {
    return { key: `goal.${goalId}.why` }
}

/** The chapter's name as a translation key. */
export function clubChapterTitleRef(chapter: number): TextRef {
    return { key: `goals.chapter.${chapter}` }
}

export interface ClubGoalsCheck {
    /** First check of this career, or the first at a new club: what is new is recorded at week 0, without toasts or XP. */
    silent: boolean
    /** Goals completed by this check, in table order. */
    goals: string[]
    /** Chapters finished by this check. */
    chapters: number[]
    /** The record after this check. */
    state: ClubGoalsState
}

/**
 * Pure: what this save completes now. Null when club goals do not apply or
 * nothing changed. A silent check (no record yet, or the first at a new club)
 * always returns, so the record is created, or its flag cleared, even when no
 * goal is met.
 */
export function checkClubGoals(save: GameSave): ClubGoalsCheck | null {
    const team = clubGoalsTeam(save)
    if (!team) return null
    const prev = save.clubGoals
    const fresh = !prev || typeof prev.done !== "object" || prev.done === null
    // A new club's first check keeps the career's record and adds what that club already meets, quietly.
    const silent = fresh || prev!.rebase === true
    const done: Record<string, number> = fresh ? {} : { ...prev!.done }
    const chapterDone: Record<string, number> = fresh ? {} : { ...(prev!.chapters ?? {}) }
    const week = silent ? 0 : Math.max(1, save.currentWeek || 1)

    const goals: string[] = []
    for (const goal of CLUB_GOALS) {
        if (done[goal.id] !== undefined) continue
        let met = false
        try { met = goal.isMet(save, team) } catch { met = false }
        if (!met) continue
        done[goal.id] = week
        goals.push(goal.id)
    }
    const chapters: number[] = []
    for (let c = 1; c <= CLUB_GOAL_CHAPTERS; c++) {
        if (chapterDone[String(c)] !== undefined) continue
        if (goalsOfChapter(c).every(g => done[g.id] !== undefined)) {
            chapterDone[String(c)] = week
            chapters.push(c)
        }
    }
    if (!silent && goals.length === 0 && chapters.length === 0) return null
    const state: ClubGoalsState = Object.keys(chapterDone).length ? { done, chapters: chapterDone } : { done }
    return { silent, goals, chapters, state }
}

export interface ClubGoalsApplied extends ClubGoalsCheck {
    /** Manager XP paid by this check (0 when silent or in a sandbox). */
    xp: number
}

/**
 * Record what checkClubGoals found on the save (mutates it) and pay the XP:
 * PROGRESSION_TUNING.CLUB_GOAL_XP per goal and CLUB_CHAPTER_XP per chapter,
 * logged with their sources. Nothing is paid on the silent first check or in
 * a sandbox save.
 */
export function applyClubGoals(save: GameSave): ClubGoalsApplied | null {
    const check = checkClubGoals(save)
    if (!check) return null
    save.clubGoals = check.state
    let xp = 0
    if (!check.silent && !save.sandbox) {
        for (let i = 0; i < check.goals.length; i++) xp += awardManagerXp(save, PROGRESSION_TUNING.CLUB_GOAL_XP, "clubGoal").amount
        for (let i = 0; i < check.chapters.length; i++) xp += awardManagerXp(save, PROGRESSION_TUNING.CLUB_CHAPTER_XP, "clubChapter").amount
    }
    return { ...check, xp }
}

/** The record a new career starts with: what it already meets, at week 0 (undefined when goals do not apply). */
export function startClubGoals(save: GameSave): ClubGoalsState | undefined {
    const check = checkClubGoals({ ...save, clubGoals: undefined })
    return check?.state
}

export interface ClubGoalRow {
    id: string
    chapter: number
    done: boolean
    titleRef: TextRef
    reasonRef: TextRef
    href: string
}

export interface ClubGoalsView {
    /** The chapter on show: the first one not finished (the last one when all are done). */
    chapter: number
    chapters: number
    chapterTitleRef: TextRef
    /** The goals of that chapter, in order. */
    goals: ClubGoalRow[]
    doneInChapter: number
    totalInChapter: number
    doneTotal: number
    total: number
    /** The first open goal of the chapter on show (null when all are done). */
    next: Omit<ClubGoalRow, "done" | "chapter"> | null
    allDone: boolean
    /** Week the last open chapter was finished (0 = already done at the first check), when all are done. */
    finishedWeek: number | null
    /** "All club goals done" stays a few weeks after it happened, then the card leaves. */
    showAllDone: boolean
}

/**
 * What Home, the "Up next" strip and the weekly report show. Before the first
 * check has run, the goals the career meets count as done (as that check will
 * record them). Null when club goals do not apply.
 */
export function clubGoalsView(save: GameSave): ClubGoalsView | null {
    const team = clubGoalsTeam(save)
    if (!team) return null
    const recorded = save.clubGoals?.done
    const done: Record<string, number> = recorded ? { ...recorded } : (startClubGoals(save)?.done ?? {})
    const isDone = (id: string) => done[id] !== undefined
    const row = (g: ClubGoal): ClubGoalRow => {
        let href = "/"
        try { href = g.href(save, team) } catch { href = "/" }
        let hint: TextRef | null = null
        if (!isDone(g.id) && g.hint) { try { hint = g.hint(save, team) } catch { hint = null } }
        return { id: g.id, chapter: g.chapter, done: isDone(g.id), titleRef: clubGoalTitleRef(g.id), reasonRef: hint ?? clubGoalReasonRef(g.id), href }
    }
    let chapter = CLUB_GOAL_CHAPTERS
    for (let c = 1; c <= CLUB_GOAL_CHAPTERS; c++) {
        if (goalsOfChapter(c).some(g => !isDone(g.id))) { chapter = c; break }
    }
    const goals = goalsOfChapter(chapter).map(row)
    const open = goals.find(g => !g.done)
    const doneTotal = CLUB_GOALS.filter(g => isDone(g.id)).length
    const allDone = doneTotal === CLUB_GOALS.length
    let finishedWeek: number | null = null
    if (allDone) {
        const chapterWeeks = save.clubGoals?.chapters ?? {}
        const weeks = CLUB_GOALS.map(g => done[g.id] ?? 0).concat(Object.values(chapterWeeks))
        finishedWeek = Math.max(0, ...weeks)
    }
    return {
        chapter,
        chapters: CLUB_GOAL_CHAPTERS,
        chapterTitleRef: clubChapterTitleRef(chapter),
        goals,
        doneInChapter: goals.filter(g => g.done).length,
        totalInChapter: goals.length,
        doneTotal,
        total: CLUB_GOALS.length,
        next: open ? { id: open.id, titleRef: open.titleRef, reasonRef: open.reasonRef, href: open.href } : null,
        allDone,
        finishedWeek,
        showAllDone: allDone && finishedWeek !== null && finishedWeek > 0 && save.currentWeek <= finishedWeek + CLUB_GOALS_DONE_SHOW_WEEKS,
    }
}
