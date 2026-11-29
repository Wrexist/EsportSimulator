/**
 * Best Draft Cup runs on this device (G7), newest score list for the setup
 * and result screens. Browser storage (kept in the desktop app's user-data
 * folder too, so a launch on another port keeps it, CROSSCUT-01): a
 * convenience, the save keeps each run's own result.
 */

import { DRAFT_CUP_DIFFICULTIES, type DraftCupDifficulty, type DraftCupFinish } from "@/engine/draft-cup"
import { deviceStorage } from "@/lib/device-storage"
import { sameRun } from "@/lib/weekly-runs"

const KEY = "esim_draft_cup_runs_v1"
const KEEP = 10

// Desktop app: localStorage of this port takes the user-data copy if it differs.
deviceStorage.track(KEY)

export interface DraftCupRunRecord {
    saveId: string
    /** The cup's tournament id (MATCHENGINE-03): a re-imported copy of a save is the same run. Older records have none. */
    runId?: string
    teamName: string
    difficulty: DraftCupDifficulty
    finish: DraftCupFinish
    score: number
    at: string
    /** Audit 17 MODES-10: the sandbox editor was on during the run. */
    sandbox?: boolean
}

const FINISHES: readonly string[] = ["champion", "final", "semi", "quarter"] satisfies DraftCupFinish[]

/** CODE-03: every field the screens read; a damaged or hand-edited record is left out. */
function isDraftCupRun(r: unknown): r is DraftCupRunRecord {
    const v = r as Partial<DraftCupRunRecord> | null
    return !!v && typeof v === "object"
        && typeof v.saveId === "string" && typeof v.teamName === "string" && typeof v.at === "string"
        && typeof v.finish === "string" && FINISHES.includes(v.finish)
        && typeof v.difficulty === "string" && (DRAFT_CUP_DIFFICULTIES as readonly string[]).includes(v.difficulty)
        && typeof v.score === "number" && Number.isFinite(v.score)
        && (v.runId === undefined || typeof v.runId === "string")
        && (v.sandbox === undefined || typeof v.sandbox === "boolean")
}

export function loadDraftCupRuns(): DraftCupRunRecord[] {
    try {
        const raw = JSON.parse(window.localStorage.getItem(KEY) || "[]")
        return Array.isArray(raw) ? raw.filter(isDraftCupRun).slice(0, KEEP) : []
    } catch {
        return []
    }
}

/** Adds a run once (the first result of a run stays, MATCHENGINE-03) and keeps the best KEEP by score. */
export function recordDraftCupRun(run: DraftCupRunRecord): void {
    try {
        const runs = loadDraftCupRuns()
        if (runs.some(r => sameRun(r, run))) return
        runs.push(run)
        runs.sort((a, b) => b.score - a.score || b.at.localeCompare(a.at))
        deviceStorage.setItem(KEY, JSON.stringify(runs.slice(0, KEEP)))
    } catch { /* storage unavailable: the save still has the result */ }
}
