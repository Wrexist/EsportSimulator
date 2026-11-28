/**
 * The weekly report's Progress block (progression update B5): what grew this
 * week, in a handful of short lines. Manager XP and level, whole-number OVR
 * steps, a board objective that changed status, the league position and the
 * club goals finished.
 *
 * Like the rest of the report it is diff based: the week's baseline snapshot
 * and the snapshot after the tick each carry a small `ProgressSnapshot`, and
 * only what differs between the two becomes a line. The report stores numbers
 * and ids only; the text is composed when it is shown (components/report/
 * progress-view.ts), so it follows the language.
 *
 * Engine safe (the week processor snapshots the club through week-changes):
 * no React, no store, no text.
 */

import type { BoardObjective, GameSave, ManagerDetails, ManagerXpSource } from "@/engine/save-types"
import { managerTotalXp, managerXpLogEntries, managerXpProgress } from "@/engine/manager-progression"
import { objectiveProgressNow, type ObjectiveProgressSource } from "@/engine/board-expectations"
import { divisionWithPendingResults, playedInSplit, tablePosition } from "@/engine/season/regional-league"
import { clubGoalsDoneInWeek } from "@/engine/club-goals"
import { matchRating, overallFromMatchRating } from "@/engine/match-rating"
import { bottomLevelOf, zoneFor } from "@/components/league/league-view"

/** What the Progress block compares, taken with every report snapshot (saved in the week's baseline). */
export interface ProgressSnapshot {
    /** managerTotalXp: every XP point earned so far (absent without a manager). */
    xp?: number
    level?: number
    /** xpLog entries already logged for the snapshot's week (so the next report names only newer gains). */
    xpLogged?: number
    /** Board objective key (id:target:division) → status, objectives that have one. */
    board?: Record<string, NonNullable<BoardObjective["status"]>>
    /** The club's regional league place: division id, position, size, in the promotion places. */
    league?: { division: string; position: number; size: number; promotion: boolean }
    /** Club goals already finished in the snapshot's week. */
    goalsLogged?: string[]
}

/** The slice of a save (or the store) a progress snapshot reads. All optional: a missing part gives no line. */
export interface ProgressSource {
    currentWeek: number
    playerTeamId?: string | null
    managerDetails?: Pick<ManagerDetails, "level" | "xp" | "xpLog"> | null
    boardState?: { teamId?: string; objectives?: BoardObjective[] } | null
    league?: GameSave["league"]
    completedMatches?: unknown[]
    clubGoals?: GameSave["clubGoals"]
    teams: unknown[]
}

/** OVR the way the squad screen shows it (evaluatePlayer(p).overallRating, engine/player-evaluation.ts). */
export function playerOvr(player: unknown): number {
    return overallFromMatchRating(matchRating(player as never))
}

const objectiveKey = (o: Pick<BoardObjective, "id" | "target" | "divisionId">) => `${o.id}:${o.target}:${o.divisionId ?? ""}`

export function snapshotProgress(source: ProgressSource, teamId: string): ProgressSnapshot | undefined {
    try {
        const md = source.managerDetails
        const snap: ProgressSnapshot = md ? {
            xp: managerTotalXp(md),
            level: Math.max(1, md.level || 1),
            xpLogged: managerXpLogEntries(md.xpLog).filter(e => e.week === source.currentWeek).length,
        } : {}
        const progressSource = { ...source, playerTeamId: teamId } as unknown as ObjectiveProgressSource
        const objectives = source.boardState && (!source.boardState.teamId || source.boardState.teamId === teamId) ? source.boardState.objectives ?? [] : []
        const board: Record<string, NonNullable<BoardObjective["status"]>> = {}
        for (const o of objectives) {
            const status = objectiveProgressNow(progressSource, o).status
            if (status) board[objectiveKey(o)] = status
        }
        if (Object.keys(board).length) snap.board = board
        const split = source.league?.current
        const raw = split?.divisions.find(d => d.teamIds.includes(teamId))
        if (split && raw) {
            const division = divisionWithPendingResults(raw, source.completedMatches as GameSave["completedMatches"])
            const position = tablePosition(division, teamId)
            // Before the club's first league match the order is only the draw.
            if (position !== undefined && playedInSplit(division, teamId) > 0) {
                const size = division.standings.length
                snap.league = { division: division.id, position, size, promotion: zoneFor(position, size, division.level, bottomLevelOf(split, division.region)) === "promotion" }
            }
        }
        const goals = clubGoalsDoneInWeek(source, source.currentWeek)
        if (goals.length) snap.goalsLogged = goals
        return Object.keys(snap).length ? snap : undefined
    } catch {
        // The Progress block is a bonus: a source it cannot read gives no snapshot, never a failed report.
        return undefined
    }
}

// ---------------------------------------------------------------- the block

/** Most OVR steps kept in a saved report (the view shows fewer and folds the rest). */
export const PROGRESS_MAX_OVR_STEPS = 8

export interface OvrStep {
    /** Player id (its name is in the report's `names`). */
    id: string
    from: number
    to: number
    /** One of the starting five. */
    starter?: true
}

export interface ReportProgress {
    xp?: {
        gained: number
        /** Level after the week. */
        level: number
        /** Level before, when it rose this week. */
        from?: number
        /** XP still missing for the next level; absent at the level cap. */
        toNext?: number
        /** Gains logged this week that were not matches, e.g. { promotion: 300 }. */
        sources?: Partial<Record<ManagerXpSource, number>>
    }
    /** Whole-number OVR steps, ups first (biggest first), then drops. */
    ovr?: OvrStep[]
    /** Steps beyond the ones kept. */
    ovrMore?: number
    /** Board objectives whose status changed this week. */
    board?: Array<{ id: BoardObjective["id"]; status: NonNullable<BoardObjective["status"]> }>
    league?: { from: number; to: number; size: number; promotion?: "in" | "out" }
    /** Club goals finished this week, in table order. */
    goals?: string[]
}

export interface PlayerOvrLike {
    id: string
    ovr?: number
}

export interface SnapshotLike {
    week: number
    players: PlayerOvrLike[]
    progress?: ProgressSnapshot
}

export interface ProgressInput {
    /** The week's baseline club snapshot (lib/week-changes.ts ClubSnapshot). */
    start: SnapshotLike | null
    /** The club after the tick. */
    end: SnapshotLike | null
    /** The save after the tick (the XP log and club goals are read from it). */
    state: {
        managerDetails?: Pick<ManagerDetails, "level" | "xp" | "xpLog"> | null
        clubGoals?: GameSave["clubGoals"]
        draftCup?: unknown
        proCareer?: { retiredWeek?: number | null } | null
    }
}

const MATCH_SOURCES = new Set<ManagerXpSource>(["match", "scrim"])
const BOARD_ORDER: Record<BoardObjective["id"], number> = { league: 0, ranking: 1, trophies: 2, finance: 3 }

/** The week's Progress block, or undefined when nothing on it happened (a quiet week shows no block). */
export function buildWeekProgress(input: ProgressInput): ReportProgress | undefined {
    const { start, end, state } = input
    // A Draft Cup run is not a career; nothing here belongs to it.
    if (state.draftCup || !start || !end) return undefined
    // MODES: in a pro career the player is not the manager: no manager XP, board or club goals.
    const pro = !!state.proCareer && state.proCareer.retiredWeek == null
    const a = start.progress, b = end.progress
    const out: ReportProgress = {}

    if (!pro && a && b && typeof a.xp === "number" && typeof b.xp === "number" && typeof a.level === "number" && typeof b.level === "number") {
        const gained = Math.round(b.xp - a.xp)
        const rose = b.level > a.level
        if (gained > 0 || rose) {
            const prog = managerXpProgress(state.managerDetails)
            const sources: Partial<Record<ManagerXpSource, number>> = {}
            for (const e of newLogEntries(state.managerDetails?.xpLog, a.xpLogged ?? 0, start.week, end.week)) {
                if (MATCH_SOURCES.has(e.source) || !(e.amount > 0)) continue
                sources[e.source] = (sources[e.source] ?? 0) + e.amount
            }
            out.xp = {
                gained: Math.max(0, gained),
                level: b.level,
                ...(rose ? { from: a.level } : {}),
                ...(!prog.atCap && prog.level === b.level ? { toNext: prog.xpToNext } : {}),
                ...(Object.keys(sources).length ? { sources } : {}),
            }
        }
    }

    // Whole-number OVR steps. A player missing from either snapshot, or a
    // snapshot from before OVR was recorded, gives no step (no fake jumps).
    const before = new Map(start.players.map(p => [p.id, p.ovr]))
    const starters = new Set(end.players.slice(0, 5).map(p => p.id))
    const steps: OvrStep[] = []
    for (const p of end.players) {
        const from = before.get(p.id)
        if (typeof from !== "number" || typeof p.ovr !== "number" || from === p.ovr) continue
        steps.push({ id: p.id, from, to: p.ovr, ...(starters.has(p.id) ? { starter: true as const } : {}) })
    }
    steps.sort((x, y) => {
        const dx = x.to - x.from, dy = y.to - y.from
        if ((dx > 0) !== (dy > 0)) return dx > 0 ? -1 : 1
        return Math.abs(dy) - Math.abs(dx)
    })
    if (steps.length) {
        out.ovr = steps.slice(0, PROGRESS_MAX_OVR_STEPS)
        if (steps.length > PROGRESS_MAX_OVR_STEPS) out.ovrMore = steps.length - PROGRESS_MAX_OVR_STEPS
    }

    if (!pro && a?.board && b?.board) {
        const changed: NonNullable<ReportProgress["board"]> = []
        for (const [key, status] of Object.entries(b.board)) {
            const was = a.board[key]
            if (!was || was === status) continue
            changed.push({ id: key.split(":")[0] as BoardObjective["id"], status })
        }
        changed.sort((x, y) => (BOARD_ORDER[x.id] ?? 9) - (BOARD_ORDER[y.id] ?? 9))
        if (changed.length) out.board = changed
    }

    const la = a?.league, lb = b?.league
    if (la && lb && la.division === lb.division && (la.position !== lb.position || la.promotion !== lb.promotion)) {
        out.league = {
            from: la.position, to: lb.position, size: lb.size,
            ...(la.promotion !== lb.promotion ? { promotion: lb.promotion ? "in" as const : "out" as const } : {}),
        }
    }

    if (!pro && a && b) {
        const already = new Set(a.goalsLogged ?? [])
        const goals: string[] = []
        // Weeks from the baseline's to the end's: a goal finished in the
        // baseline week before the baseline was taken belongs to last week.
        for (let w = start.week; w <= Math.max(start.week, end.week); w++) {
            for (const id of clubGoalsDoneInWeek(state, w)) if (!already.has(id) && !goals.includes(id)) goals.push(id)
        }
        if (goals.length) out.goals = goals
    }

    return Object.keys(out).length ? out : undefined
}

/**
 * XP log entries added between two snapshots. The log is in time order and
 * only drops its oldest entries, so the baseline week's first `logged`
 * entries were there before; everything after them, and every later week up
 * to the end snapshot's, is new.
 */
function newLogEntries(log: ManagerDetails["xpLog"], logged: number, from: number, to: number): NonNullable<ManagerDetails["xpLog"]> {
    const out: NonNullable<ManagerDetails["xpLog"]> = []
    let seenInFrom = 0
    for (const e of managerXpLogEntries(log)) {
        if (e.week < from || e.week > Math.max(from, to)) continue
        if (e.week === from && seenInFrom++ < logged) continue
        out.push(e)
    }
    return out
}

// ---------------------------------------------------------------- saving

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)
const STATUSES = new Set(["ON_TRACK", "AT_RISK", "MET", "MISSED"])
const OBJECTIVES = new Set(["league", "ranking", "finance", "trophies"])

/** Shape-check a saved Progress block; anything malformed is dropped, a block with nothing left is undefined. */
export function sanitizeProgress(raw: unknown): ReportProgress | undefined {
    if (!isObj(raw)) return undefined
    const out: ReportProgress = {}
    const xp = raw.xp
    if (isObj(xp) && isNum(xp.gained) && isNum(xp.level)) {
        const sources: Partial<Record<ManagerXpSource, number>> = {}
        if (isObj(xp.sources)) for (const [k, v] of Object.entries(xp.sources)) if (isNum(v) && v > 0) sources[k as ManagerXpSource] = v
        out.xp = {
            gained: xp.gained, level: xp.level,
            ...(isNum(xp.from) ? { from: xp.from } : {}),
            ...(isNum(xp.toNext) ? { toNext: xp.toNext } : {}),
            ...(Object.keys(sources).length ? { sources } : {}),
        }
    }
    if (Array.isArray(raw.ovr)) {
        const ovr = raw.ovr.filter((s): s is OvrStep => isObj(s) && typeof s.id === "string" && isNum(s.from) && isNum(s.to))
            .slice(0, PROGRESS_MAX_OVR_STEPS)
            .map(s => ({ id: s.id, from: s.from, to: s.to, ...(s.starter === true ? { starter: true as const } : {}) }))
        if (ovr.length) out.ovr = ovr
        if (ovr.length && isNum(raw.ovrMore) && raw.ovrMore > 0) out.ovrMore = raw.ovrMore
    }
    if (Array.isArray(raw.board)) {
        const board = raw.board.filter((x): x is { id: BoardObjective["id"]; status: NonNullable<BoardObjective["status"]> } =>
            isObj(x) && typeof x.id === "string" && OBJECTIVES.has(x.id) && typeof x.status === "string" && STATUSES.has(x.status))
            .map(x => ({ id: x.id, status: x.status }))
        if (board.length) out.board = board
    }
    const lg = raw.league
    if (isObj(lg) && isNum(lg.from) && isNum(lg.to) && isNum(lg.size)) {
        out.league = { from: lg.from, to: lg.to, size: lg.size, ...(lg.promotion === "in" || lg.promotion === "out" ? { promotion: lg.promotion } : {}) }
    }
    if (Array.isArray(raw.goals)) {
        const goals = raw.goals.filter((g): g is string => typeof g === "string")
        if (goals.length) out.goals = goals
    }
    return Object.keys(out).length ? out : undefined
}

/** Shape-check the Progress values of a saved snapshot (the week's baseline); malformed parts are dropped. */
export function sanitizeProgressSnapshot(raw: unknown): ProgressSnapshot | undefined {
    if (!isObj(raw)) return undefined
    const out: ProgressSnapshot = {}
    if (isNum(raw.xp) && isNum(raw.level)) {
        out.xp = raw.xp
        out.level = raw.level
        out.xpLogged = isNum(raw.xpLogged) ? raw.xpLogged : 0
    }
    if (isObj(raw.board)) {
        const board: NonNullable<ProgressSnapshot["board"]> = {}
        for (const [k, v] of Object.entries(raw.board)) if (typeof v === "string" && STATUSES.has(v)) board[k] = v as NonNullable<BoardObjective["status"]>
        if (Object.keys(board).length) out.board = board
    }
    const lg = raw.league
    if (isObj(lg) && typeof lg.division === "string" && isNum(lg.position) && isNum(lg.size) && typeof lg.promotion === "boolean") {
        out.league = { division: lg.division, position: lg.position, size: lg.size, promotion: lg.promotion }
    }
    if (Array.isArray(raw.goalsLogged)) {
        const goals = raw.goalsLogged.filter((g): g is string => typeof g === "string")
        if (goals.length) out.goalsLogged = goals
    }
    return Object.keys(out).length ? out : undefined
}
