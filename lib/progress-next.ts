/**
 * "Up next" on Home (progression update B1): one next step at each time
 * scale, chosen from the systems that already exist. Pure: reads the save
 * (or the store, same fields) and returns structured cells with numbers, ids
 * and links; the words are put together at render time
 * (components/dashboard/UpNextStrip.tsx), so they follow the language.
 *
 * Priority rules (each cell takes the first that applies):
 *
 *   This week   1. decisions waiting (the inbox's open choices and offers,
 *                  the count the Decisions panel shows)
 *               2. the next own fixture (any week; due now, this week or later)
 *               3. unused training sessions this week
 *               4. "Advance the week". While the first-session guide is on a
 *                  step before "week", this becomes "No match this week"
 *                  instead, so the strip never tells the player to skip the
 *                  step the guide asks for.
 *
 *   This split  1. the club's division while its split is running: the
 *                  table situation (the league card's words; the rounds to
 *                  play before the first one), rounds left in the tooltip
 *                  and the split's progress as the meter
 *               2. the first board objective at risk (board order: league,
 *                  ranking, money, trophies), read live like Home's board card
 *               3. outside a split: when the next split is drawn
 *               4. nothing (the cell is left out)
 *
 *   Career      1. a legacy goal that is nearly reached: one of the goals
 *                  whose count only grows (trophies, Majors, clubs with a
 *                  trophy, promotions, seasons at one club) at least
 *                  LEGACY_CLOSE of the way to its next level and further
 *                  along than the level target below
 *               2. the level target: XP to the next level that opens
 *                  something (engine/manager-unlocks.ts), else to the next level
 *                  (not in a sandbox career: it earns no manager XP, so
 *                  the cell goes on to rule 3 at any level)
 *               3. at the level cap: the next club goal when the Club goals
 *                  card is not on the screen, else the nearest growing
 *                  legacy goal, else any open legacy goal, else "top level"
 *                  (the one gold, reached state)
 *               The next club goal is never repeated on Home while the Club
 *               goals card beside the strip names it. Both measures in rule 1
 *               only move forward between level-ups, so the cell changes only
 *               when one of them actually passes the other or is reached.
 *
 * Where it is not shown (null): a Draft Cup or Weekly Challenge run, an
 * active pro career (the Pro panel under it already holds his match goal and
 * when clubs scout him; filling the strip from it would repeat that panel),
 * and between clubs. Sandbox saves show it, without the level target.
 */

import type { BoardObjective, GameSave, LeagueDivision, MatchSaveData } from "@/engine/save-types"
import { managerTotalXp, managerXpBlocked, managerXpProgress, MANAGER_LEVEL_CAP } from "@/engine/manager-progression"
import { levelUnlocks, nextUnlockStep, type LevelUnlock } from "@/engine/manager-unlocks"
import { objectiveProgressNow } from "@/engine/board-expectations"
import { clubGoalsView } from "@/engine/club-goals"
import { legacyProgress, type LegacyView } from "@/engine/legacy-goals"
import { isProActive } from "@/engine/pro-career"
import { divisionWithPendingResults } from "@/engine/season/regional-league"
import type { TextRef } from "@/lib/i18n"
import { firstSessionNextStep, restoreFirstSession, type FirstSessionStep } from "@/lib/first-session"
import { fixtureBlockRef } from "@/lib/playable-match"
import { homeDecisions } from "@/components/inbox/inbox-model"
import { bottomLevelOf, divisionRounds, leagueTableRows, type LeagueTableRow } from "@/components/league/league-view"

/** The weekly training sessions a club has when the save does not say (ActionCenter's default). */
const DEFAULT_TRAINING_SLOTS = 10
/** A legacy goal this far to its next level may take the Career cell from the level target. */
export const LEGACY_CLOSE = 2 / 3
/** Legacy goals whose count never falls (world rank and a graduate's rating can), so they cannot flicker. */
const GROWING_LEGACY = new Set(["silverware", "majors", "everywhere", "climb", "loyalty"])

export type WeekCell =
    | { kind: "decisions"; count: number; href: string }
    | {
        kind: "match"; matchId: string; opponentId: string; week: number; day?: number
        /** "now": the fixture can be played today; "week": later this week; "later": a later week. */
        when: "now" | "week" | "later"
        weeksAway: number
        isScrim: boolean
        href: string
    }
    | { kind: "training"; free: number; href: string }
    | { kind: "advance"; href: string }
    /** Guide on an earlier step and nothing to play: never "Advance the week". */
    | { kind: "noMatch"; href: string }

export type SplitCell =
    | {
        kind: "race"
        divisionId: string
        divisionName: string
        level: number
        /** The division table as Home's league card reads it (this week's results counted). */
        rows: LeagueTableRow[]
        teamId: string
        played: number
        total: number
        roundsLeft: number
        /** 0–100: rounds played of the split. */
        pct: number
        href: string
    }
    | { kind: "board"; objective: BoardObjective; href: string }
    | { kind: "between"; split: { split: 1 | 2; season: number }; href: string }

export type CareerCell =
    | {
        kind: "level"
        level: number
        /** The level aimed at: the next one that opens something, else the next level. */
        targetLevel: number
        /** What the target level opens (empty when nothing is left to open). */
        unlocks: LevelUnlock[]
        xpToTarget: number
        /** 0–100 from the last level that opened something (or level 1) to the target. */
        pct: number
        href: string
    }
    | { kind: "legacy"; goalId: string; target: number; value: number; pct: number; href: string }
    | { kind: "clubGoal"; goalId: string; titleRef: TextRef; href: string }
    | { kind: "top"; level: number; href: string }

export interface UpNext {
    week: WeekCell
    split: SplitCell | null
    /** Null only in a sandbox career below the level cap with no club or legacy goal open. */
    career: CareerCell | null
}

/** The parts of a save (or the store) the strip reads. */
export type UpNextSource = Pick<GameSave,
    "currentWeek" | "playerTeamId" | "teams" | "players" | "scheduledMatches" | "completedMatches" | "eventsLog" | "league"
> & Partial<Pick<GameSave,
    "currentDay" | "timeMode" | "managerDetails" | "boardState" | "firstSession" | "draftCup" | "proCareer" | "sandbox"
    | "gameOverReason" | "recordBook" | "clubGoals" | "staff" | "tournaments" | "transferHistory" | "scoutedPlayers" | "activeScoutingMission"
>>

export interface UpNextOptions {
    /** True when the Club goals card is on the same screen (Home, once the guide has ended): the strip does not repeat its goal. */
    clubGoalsShown?: boolean
}

/** True when the strip applies to this save (not a cup run, a pro career or between clubs). */
export function upNextApplies(save: Pick<UpNextSource, "draftCup" | "proCareer" | "gameOverReason" | "playerTeamId" | "teams">): boolean {
    if (save.draftCup) return false
    if (isProActive(save)) return false
    if (save.gameOverReason) return false
    return !!save.playerTeamId && save.teams.some(t => t.id === save.playerTeamId)
}

/** The guide's current step while it runs, else null. */
export function guideStep(save: Pick<UpNextSource, "firstSession">): FirstSessionStep | null {
    const guide = restoreFirstSession(save.firstSession)
    return guide.status === "active" ? firstSessionNextStep(guide) : null
}

// ---------------------------------------------------------------- this week

function ownNextMatch(save: UpNextSource, teamId: string): MatchSaveData | undefined {
    return save.scheduledMatches
        .filter(m => m.homeTeamId === teamId || m.awayTeamId === teamId)
        .sort((a, b) => a.week - b.week || (a.day ?? 6) - (b.day ?? 6))[0]
}

export function weekCell(save: UpNextSource, step: FirstSessionStep | null = guideStep(save)): WeekCell {
    const teamId = save.playerTeamId!
    const team = save.teams.find(t => t.id === teamId)
    const ctx = {
        currentWeek: save.currentWeek,
        playerTeamId: teamId,
        rosterIds: new Set(team?.rosterIds ?? []),
        playerName: () => undefined,
    }
    const open = homeDecisions(save.eventsLog ?? [], ctx)
    const count = open.choices.length + open.offers
    if (count > 0) return { kind: "decisions", count, href: "?inbox=decisions" }

    const next = ownNextMatch(save, teamId)
    if (next) {
        const thisWeek = next.week <= save.currentWeek
        // Home's hero: due once its day has come (any day in the weekly calendar).
        const due = thisWeek && (save.timeMode !== "HYBRID_DAILY" || (next.day ?? 6) <= (save.currentDay ?? 0))
        const blocked = due && !!fixtureBlockRef({ playerTeamId: teamId, scheduledMatches: save.scheduledMatches, currentWeek: save.currentWeek, teams: save.teams, players: save.players }, next)
        return {
            kind: "match",
            matchId: next.id,
            opponentId: next.homeTeamId === teamId ? next.awayTeamId : next.homeTeamId,
            week: next.week,
            ...(next.day !== undefined ? { day: next.day } : {}),
            when: due ? "now" : thisWeek ? "week" : "later",
            weeksAway: Math.max(0, next.week - save.currentWeek),
            isScrim: !!next.isScrim,
            href: blocked ? "/transfers" : due ? `/match/${next.id}/tactics` : "/schedule",
        }
    }

    const free = team ? Math.max(0, (team.maxTrainingSlots ?? DEFAULT_TRAINING_SLOTS) - (team.trainingSlotsUsed ?? 0)) : 0
    if (free > 0) return { kind: "training", free, href: "/training" }
    if (step && step !== "week") return { kind: "noMatch", href: "/schedule" }
    return { kind: "advance", href: "/week" }
}

// ---------------------------------------------------------------- this split

const OBJECTIVE_ORDER: BoardObjective["id"][] = ["league", "ranking", "finance", "trophies"]

export function splitCell(save: UpNextSource): SplitCell | null {
    const teamId = save.playerTeamId!
    const split = save.league?.current
    const ownRaw = split?.divisions.find(d => d.teamIds.includes(teamId))
    if (split && ownRaw && !split.completed && !ownRaw.completed) {
        const own: LeagueDivision = divisionWithPendingResults(ownRaw, save.completedMatches)
        const rounds = divisionRounds(own)
        if (!rounds.completed && rounds.total > 0) {
            const rows = leagueTableRows(own, bottomLevelOf(split, own.region), teamId)
            return {
                kind: "race", divisionId: own.id, divisionName: own.name, level: own.level, rows, teamId,
                played: rounds.played, total: rounds.total, roundsLeft: Math.max(0, rounds.total - rounds.played),
                pct: Math.round((rounds.played / rounds.total) * 100), href: "/league",
            }
        }
    }

    const board = save.boardState
    if (board && board.teamId === teamId && board.objectives?.length) {
        const live = board.objectives.map(o => ({ ...o, ...objectiveProgressNow(save as Parameters<typeof objectiveProgressNow>[0], o) }))
        const atRisk = OBJECTIVE_ORDER.map(id => live.find(o => o.id === id && o.status === "AT_RISK")).find(o => !!o)
        if (atRisk) return { kind: "board", objective: atRisk, href: "/career/board" }
    }

    if (split && (split.completed || ownRaw?.completed)) return { kind: "between", split: { split: split.split, season: split.season }, href: "/league" }
    return null
}

// ---------------------------------------------------------------- career

/** Every XP point needed to reach `level` from level 1. */
const xpToReach = (level: number) => managerTotalXp({ level, xp: 0 })

/** The last level at or below `level` that opened something (1 when none did). */
function lastUnlockLevel(level: number): number {
    for (let l = level; l >= 2; l--) if (levelUnlocks(l).length > 0) return l
    return 1
}

function levelTarget(md: UpNextSource["managerDetails"]): Extract<CareerCell, { kind: "level" }> | null {
    const progress = managerXpProgress(md)
    if (progress.atCap || progress.level >= MANAGER_LEVEL_CAP) return null
    const step = nextUnlockStep(progress.level)
    const href = "/career"
    if (!step) {
        return { kind: "level", level: progress.level, targetLevel: progress.level + 1, unlocks: [], xpToTarget: progress.xpToNext, pct: Math.round(progress.pct), href }
    }
    const total = managerTotalXp(md)
    const from = xpToReach(lastUnlockLevel(progress.level))
    const to = xpToReach(step.level)
    const span = Math.max(1, to - from)
    return {
        kind: "level", level: progress.level, targetLevel: step.level, unlocks: step.unlocks,
        xpToTarget: Math.max(0, to - total),
        pct: Math.round(Math.max(0, Math.min(1, (total - from) / span)) * 100),
        href,
    }
}

/** The open legacy level nearest to done (growing goals only unless `any`); ties keep the table order. */
function nearestLegacy(save: UpNextSource, any: boolean): Extract<CareerCell, { kind: "legacy" }> | null {
    let rows: ReturnType<typeof legacyProgress>
    try { rows = legacyProgress(save as unknown as LegacyView) } catch { return null }
    let best: (typeof rows)[number] | null = null
    for (const r of rows) {
        if (r.next == null) continue
        if (!any && !GROWING_LEGACY.has(r.goal.id)) continue
        if (!best || r.toward > best.toward) best = r
    }
    if (!best || best.next == null) return null
    return { kind: "legacy", goalId: best.goal.id, target: best.next, value: best.value, pct: Math.round(best.toward * 100), href: "/career" }
}

export function careerCell(save: UpNextSource, options: UpNextOptions = {}): CareerCell | null {
    // A sandbox career earns no manager XP (managerXpBlocked): no level target to promise.
    const sandbox = managerXpBlocked(save)
    const level = sandbox ? null : levelTarget(save.managerDetails)
    if (level) {
        const legacy = nearestLegacy(save, false)
        if (legacy && legacy.pct / 100 >= LEGACY_CLOSE && legacy.pct > level.pct) return legacy
        return level
    }
    if (!options.clubGoalsShown) {
        let goals: ReturnType<typeof clubGoalsView> = null
        try { goals = clubGoalsView(save as unknown as GameSave) } catch { goals = null }
        if (goals?.next) return { kind: "clubGoal", goalId: goals.next.id, titleRef: goals.next.titleRef, href: goals.next.href }
    }
    const legacy = nearestLegacy(save, false) ?? nearestLegacy(save, true)
    if (legacy) return legacy
    const progress = managerXpProgress(save.managerDetails)
    // "Top level" is said only at the cap; a sandbox career below it with nothing open leaves the cell out.
    return sandbox && !progress.atCap ? null : { kind: "top", level: progress.level, href: "/career" }
}

// ---------------------------------------------------------------- all three

/** The three cells, or null where the strip is not shown. */
export function upNext(save: UpNextSource, options: UpNextOptions = {}): UpNext | null {
    if (!upNextApplies(save)) return null
    return { week: weekCell(save), split: splitCell(save), career: careerCell(save, options) }
}
