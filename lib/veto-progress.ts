/**
 * FIXES-02: a map veto in progress survives a page reload.
 *
 * The veto page kept its bans, picks and side choices in React state only and
 * wrote the match once, when the last turn was made, so a reload during the
 * veto started it again from the first ban (first hours playthrough, shot
 * 046_veto_state). The turns made so far are kept on this device under one
 * key (the latest veto only), and a reload resumes from them. The other club's
 * turns are seeded on the turn and the maps left, so a resumed veto makes the
 * same choices it would have made without the reload.
 *
 * Browser storage, not the save: it holds an unfinished screen, never career
 * state; the finished veto is written to the match as before.
 */

export interface VetoProgressTurn {
    team: "home" | "away" | "auto"
    action: "BAN" | "PICK" | "DECIDER" | "SIDE_PICK"
    mapId?: string
}

export interface VetoProgress {
    /** Which veto this is (match, seed, clubs, format, map pool). */
    key: string
    history: VetoProgressTurn[]
    /** MapId → id of the club that starts that map on CT. */
    sides: Record<string, string>
}

export interface RestoredVeto {
    history: VetoProgressTurn[]
    sides: Record<string, string>
    available: string[]
}

export const VETO_PROGRESS_STORAGE_KEY = "esports_veto_progress"

/** Identity of one veto: a progress record for another match, career or pool is never resumed. */
export function vetoProgressKey(m: { id: string; seed: number; homeTeamId: string; awayTeamId: string; format?: string }, pool: readonly string[]): string {
    return [m.id, m.seed, m.homeTeamId, m.awayTeamId, m.format || "BO3", pool.join(",")].join("|")
}

/**
 * The turns to resume, checked against the veto this page runs now (the same
 * sequence of turns, maps from the pool, each map banned or picked once, a
 * side pick names the map just picked and a club of this match). Anything that
 * does not fit gives null: the veto then starts fresh, as before.
 */
export function restoreVetoProgress(
    stored: unknown,
    expect: { key: string; sequence: readonly { team: string; action: string }[]; pool: readonly string[]; teamIds: readonly string[] },
): RestoredVeto | null {
    if (!stored || typeof stored !== "object") return null
    const s = stored as Partial<VetoProgress>
    if (s.key !== expect.key || !Array.isArray(s.history) || s.history.length === 0) return null
    if (s.history.length > expect.sequence.length) return null
    const used = new Set<string>()
    for (let i = 0; i < s.history.length; i++) {
        const turn = s.history[i] as Partial<VetoProgressTurn> | undefined
        const step = expect.sequence[i]
        if (!turn || turn.team !== step.team || turn.action !== step.action) return null
        if (typeof turn.mapId !== "string" || !expect.pool.includes(turn.mapId)) return null
        if (turn.action === "SIDE_PICK") {
            if (s.history[i - 1]?.mapId !== turn.mapId) return null
        } else {
            if (used.has(turn.mapId)) return null
            used.add(turn.mapId)
        }
    }
    const sides: Record<string, string> = {}
    const raw = s.sides && typeof s.sides === "object" ? s.sides : {}
    for (const [mapId, teamId] of Object.entries(raw)) {
        if (!s.history.some(h => h.action === "SIDE_PICK" && h.mapId === mapId)) return null
        if (typeof teamId !== "string" || !expect.teamIds.includes(teamId)) return null
        sides[mapId] = teamId
    }
    // Every side pick made has its side.
    if (s.history.some(h => h.action === "SIDE_PICK" && !sides[h.mapId!])) return null
    return {
        history: s.history.map(h => ({ team: h.team, action: h.action, mapId: h.mapId })),
        sides,
        available: expect.pool.filter(m => !used.has(m)),
    }
}

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">
function local(): Store | null {
    try { return typeof localStorage !== "undefined" ? localStorage : null } catch { return null }
}

export function readVetoProgress(store: Store | null = local()): unknown {
    try {
        const raw = store?.getItem(VETO_PROGRESS_STORAGE_KEY)
        return raw ? JSON.parse(raw) : null
    } catch { return null }
}

export function writeVetoProgress(progress: VetoProgress, store: Store | null = local()): void {
    try { store?.setItem(VETO_PROGRESS_STORAGE_KEY, JSON.stringify(progress)) } catch { /* storage full or denied: a reload starts the veto again */ }
}

/** Drops the kept progress of this veto (it is finished and saved on the match). */
export function clearVetoProgress(key: string, store: Store | null = local()): void {
    try {
        const kept = readVetoProgress(store) as Partial<VetoProgress> | null
        if (kept?.key === key) store?.removeItem(VETO_PROGRESS_STORAGE_KEY)
    } catch { /* nothing kept */ }
}
