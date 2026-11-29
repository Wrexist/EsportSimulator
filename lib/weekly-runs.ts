/**
 * Weekly Challenge runs on this device: every finished run of the recent
 * weeks, so the menu and the result screen can show this week's best.
 * Browser storage, kept in the desktop app's user-data folder too (like
 * lib/draft-cup-runs.ts): a convenience, the save keeps each run's result.
 */

import type { DraftCupFinish } from "@/engine/draft-cup"
import { deviceStorage } from "@/lib/device-storage"

const KEY = "esim_weekly_runs_v1"
/** Runs kept in all (oldest weeks go first). */
const KEEP = 40

deviceStorage.track(KEY)

export interface WeeklyRunRecord {
    /** ISO week of the challenge, e.g. "2026-W50". */
    week: string
    saveId: string
    /**
     * The cup's tournament id (MATCHENGINE-03): it survives an export and
     * re-import (which gets a new saveId), so a copy is the same run. Older
     * records have none and are matched by saveId.
     */
    runId?: string
    teamName: string
    finish: DraftCupFinish
    score: number
    at: string
    /** The sandbox editor was on during the run. */
    sandbox?: boolean
    /** Community data built the run's world (CODE-02): not the week's shared start, so it does not count. */
    modded?: boolean
}

const FINISHES: readonly string[] = ["champion", "final", "semi", "quarter"] satisfies DraftCupFinish[]

/**
 * CODE-03 / WEEKLY-04: every field the menu and the result screen read. A
 * hand-edited, damaged or future-format record is left out, never shown.
 */
function isWeeklyRun(r: unknown): r is WeeklyRunRecord {
    const v = r as Partial<WeeklyRunRecord> | null
    return !!v && typeof v === "object"
        && typeof v.week === "string" && typeof v.saveId === "string" && typeof v.teamName === "string"
        && typeof v.at === "string" && typeof v.finish === "string" && FINISHES.includes(v.finish)
        && typeof v.score === "number" && Number.isFinite(v.score)
        && (v.runId === undefined || typeof v.runId === "string")
        && (v.sandbox === undefined || typeof v.sandbox === "boolean")
        && (v.modded === undefined || typeof v.modded === "boolean")
}

export function loadWeeklyRuns(): WeeklyRunRecord[] {
    try {
        const raw = JSON.parse(window.localStorage.getItem(KEY) || "[]")
        return Array.isArray(raw) ? raw.filter(isWeeklyRun) : []
    } catch {
        return []
    }
}

/** This week's runs, best first (the earlier run first on a tie). */
export function weeklyRunsFor(week: string, runs: WeeklyRunRecord[] = loadWeeklyRuns()): WeeklyRunRecord[] {
    return runs.filter(r => r.week === week).sort((a, b) => b.score - a.score || String(a.at ?? "").localeCompare(String(b.at ?? "")))
}

/** Best score of a week that counts (sandbox runs and runs on community data do not), or null. */
export function weeklyBest(week: string, runs: WeeklyRunRecord[] = loadWeeklyRuns()): WeeklyRunRecord | null {
    return weeklyRunsFor(week, runs).find(r => !r.sandbox && !r.modded) ?? null
}

/**
 * WEEKLY-15 (audit 28): the best counted run of each earlier week on this
 * device, newest week first, at most `limit` weeks.
 */
export function pastWeeklyBests(current: string, runs: WeeklyRunRecord[] = loadWeeklyRuns(), limit = 3): WeeklyRunRecord[] {
    const weeks = [...new Set(runs.map(r => r.week))].filter(w => w < current).sort().reverse()
    const bests: WeeklyRunRecord[] = []
    for (const week of weeks) {
        if (bests.length >= limit) break
        const best = weeklyBest(week, runs)
        if (best) bests.push(best)
    }
    return bests
}

/** Same run: the cup's id when both have one, else the save. */
export const sameRun = (a: { saveId: string; runId?: string }, b: { saveId: string; runId?: string }): boolean =>
    a.runId && b.runId ? a.runId === b.runId : a.saveId === b.saveId

/** Adds a run once: the first result of a run stays (a re-imported copy cannot replace it). Keeps the newest weeks. */
export function recordWeeklyRun(run: WeeklyRunRecord): void {
    try {
        const runs = loadWeeklyRuns()
        if (runs.some(r => sameRun(r, run))) return
        runs.push(run)
        runs.sort((a, b) => b.week.localeCompare(a.week) || b.score - a.score)
        deviceStorage.setItem(KEY, JSON.stringify(runs.slice(0, KEEP)))
    } catch { /* storage unavailable: the save still has the result */ }
}
