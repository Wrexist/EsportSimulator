/**
 * The Draft Cup setup and draft board, kept on this device so a reload, the
 * setup's Back button or a restart reopens the board with the same pool,
 * field, picks and rerolls left (Audit 17 MODES-01: kept per tab, Back twice
 * or a restart dealt a fresh pool with the reroll still unused). The board is
 * cleared only when the cup starts.
 *
 * The world is not stored (it is several MB): its seed is, and the same seed
 * rebuilds the same players (lib/draft-cup-world.ts). A deal that no longer
 * fits the rebuilt world (new game data) is dropped and dealt again.
 */
import { DRAFT_CUP_DIFFICULTIES, DRAFT_REROLLS, DRAFT_ROLES, type DraftCupDifficulty, type DraftOption, type DraftPool, type DraftRole, type DraftSourcePlayer, type DraftSourceTeam } from "@/engine/draft-cup"
import { weeklyChallenge, weeklyDealMatches, type WeeklyChallenge } from "@/engine/weekly-challenge"
import { t } from "@/lib/i18n"

const KEY = "esim_draft_cup_board_v1"
/** The Weekly Challenge keeps its own board: its deal is fixed, a normal run's board is not touched. */
const WEEKLY_KEY = "esim_weekly_board_v1"
const keyOf = (weekly?: boolean) => weekly ? WEEKLY_KEY : KEY

export interface DraftCupBoard {
    version: 1
    step: "setup" | "draft"
    worldSeed: number
    managerName: string
    teamName: string
    shortName: string
    swatch: number
    difficulty: DraftCupDifficulty
    rerolls: number
    /** The current deal, absent before the first draft. */
    deal?: DraftCupDeal
    /** Earlier deals for the other difficulties: switching back restores them (no free reroll by switching). */
    otherDeals?: Partial<Record<DraftCupDifficulty, DraftCupDeal>>
}

export interface DraftCupDeal { difficulty: DraftCupDifficulty; opponentIds: string[]; pool: DraftPool; picks: Partial<Record<DraftRole, string>> }

const isOption = (o: unknown): o is DraftOption => {
    const v = o as DraftOption
    return !!v && typeof v.playerId === "string" && typeof v.nickname === "string" && typeof v.overall === "number"
        && typeof v.price === "number" && typeof v.fromTeamId === "string" && (DRAFT_ROLES as readonly string[]).includes(v.role)
}

export function normalizeDraftCupBoard(raw: unknown): DraftCupBoard | null {
    const v = raw as Partial<DraftCupBoard> | null
    if (!v || v.version !== 1 || !Number.isInteger(v.worldSeed)) return null
    if (v.step !== "setup" && v.step !== "draft") return null
    if (typeof v.teamName !== "string" || typeof v.shortName !== "string" || typeof v.managerName !== "string") return null
    if (!DRAFT_CUP_DIFFICULTIES.includes(v.difficulty as DraftCupDifficulty)) return null
    const board: DraftCupBoard = {
        version: 1, step: v.step, worldSeed: v.worldSeed as number, managerName: v.managerName.slice(0, 32),
        teamName: v.teamName.slice(0, 28), shortName: v.shortName.slice(0, 5),
        swatch: Number.isInteger(v.swatch) && (v.swatch as number) >= 0 && (v.swatch as number) < 8 ? v.swatch as number : 0,
        difficulty: v.difficulty as DraftCupDifficulty,
        rerolls: Number.isInteger(v.rerolls) ? Math.max(0, Math.min(DRAFT_REROLLS, v.rerolls as number)) : DRAFT_REROLLS,
    }
    const deal = normalizeDeal(v.deal)
    if (deal) board.deal = deal
    else if (board.step === "draft") board.step = "setup"
    const others = v.otherDeals && typeof v.otherDeals === "object" ? v.otherDeals : {}
    for (const diff of DRAFT_CUP_DIFFICULTIES) {
        const other = normalizeDeal(others[diff])
        if (other && other.difficulty === diff && diff !== deal?.difficulty) (board.otherDeals ??= {})[diff] = other
    }
    return board
}

function normalizeDeal(d: Partial<DraftCupDeal> | undefined): DraftCupDeal | null {
    if (!d || !DRAFT_CUP_DIFFICULTIES.includes(d.difficulty as DraftCupDifficulty) || !Array.isArray(d.opponentIds) || !d.opponentIds.every(id => typeof id === "string")
        || !d.pool || !DRAFT_ROLES.every(role => Array.isArray(d.pool![role]) && d.pool![role].every(isOption))) return null
    const pool = d.pool
    const picks: Partial<Record<DraftRole, string>> = {}
    for (const role of DRAFT_ROLES) {
        const id = d.picks?.[role]
        if (typeof id === "string" && pool[role].some(o => o.playerId === id)) picks[role] = id
    }
    return { difficulty: d.difficulty as DraftCupDifficulty, opponentIds: d.opponentIds, pool, picks }
}

/** Device storage (it survives a restart); a board from the older per-tab storage is read once and moved over. */
export function loadDraftCupBoard(weekly?: boolean): DraftCupBoard | null {
    try {
        const stored = window.localStorage.getItem(keyOf(weekly))
        if (stored) {
            const board = normalizeDraftCupBoard(JSON.parse(stored))
            if (weekly && board?.deal && board.worldSeed !== weeklyChallenge().worldSeed) noteNewWeek(board)
            return board
        }
        if (weekly) return null
        const legacy = window.sessionStorage.getItem(KEY)
        if (legacy) window.sessionStorage.removeItem(KEY)
        return legacy ? normalizeDraftCupBoard(JSON.parse(legacy)) : null
    } catch { return null }
}

export function saveDraftCupBoard(board: DraftCupBoard, weekly?: boolean): void {
    try { window.localStorage.setItem(keyOf(weekly), JSON.stringify(board)) } catch { /* storage denied: the board lasts until reload */ }
}

/** Only when the cup starts: a new run then gets a new deal. */
export function clearDraftCupBoard(weekly?: boolean): void {
    try { window.localStorage.removeItem(keyOf(weekly)); if (!weekly) window.sessionStorage.removeItem(KEY) } catch { /* nothing kept */ }
}

/**
 * WEEKLY-10: a half-done weekly board from an earlier week is not this
 * week's deal (the screen keeps only the names). Say so once: the stale deal
 * is dropped from storage, so the next open does not repeat it.
 */
function noteNewWeek(board: DraftCupBoard): void {
    saveDraftCupBoard({ ...board, step: "setup", deal: undefined, otherDeals: undefined }, true)
    // Loaded on demand: the toast goes through the game store, which this storage helper does not need otherwise.
    void import("@/lib/toast").then(({ toast }) => toast.info(t("wch.newWeek"))).catch(() => { /* no toast surface: the reset still holds */ })
}

/**
 * WEEKLY-06 / NEWPLAYER-12 (audit 28): what a Weekly Challenge keeps when its
 * cup starts: the side (manager, team name, tag, colours), no deal. "Try
 * again" then opens the setup with the same side, and the draft deals the
 * week's fixed pool again.
 */
export function sideOnlyBoard(board: DraftCupBoard): DraftCupBoard {
    const { version, worldSeed, managerName, teamName, shortName, swatch, difficulty, rerolls } = board
    return { version, step: "setup", worldSeed, managerName, teamName, shortName, swatch, difficulty, rerolls }
}

/**
 * True when every option and opponent of a stored deal exists in the rebuilt
 * world. For a Weekly Challenge board (`weekly`), the deal must also be the
 * week's own deal from its seeds (CODE-01: a pool or prices edited in
 * storage, or dealt by a build with other data, is dealt again).
 */
export function dealFitsWorld(
    deal: DraftCupDeal, playerIds: ReadonlySet<string>, teamIds: ReadonlySet<string>,
    weekly?: { world: { players: DraftSourcePlayer[]; teams: DraftSourceTeam[] }; challenge: WeeklyChallenge } | null,
): boolean {
    return deal.opponentIds.every(id => teamIds.has(id)) && DRAFT_ROLES.every(role => deal.pool[role].every(o => playerIds.has(o.playerId)))
        && (!weekly || weeklyDealMatches(weekly.world, weekly.challenge, deal))
}
