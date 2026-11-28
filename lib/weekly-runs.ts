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
    teamName: string
    finish: DraftCupFinish
    score: number
    at: string
    /** The sandbox editor was on during the run. */
    sandbox?: boolean
}

export function loadWeeklyRuns(): WeeklyRunRecord[] {
    try {
        const raw = JSON.parse(window.localStorage.getItem(KEY) || "[]")
        return Array.isArray(raw)
            ? raw.filter(r => r && typeof r.week === "string" && typeof r.score === "number" && typeof r.teamName === "string")
            : []
    } catch {
        return []
    }
}

/** This week's runs, best first. */
export function weeklyRunsFor(week: string, runs: WeeklyRunRecord[] = loadWeeklyRuns()): WeeklyRunRecord[] {
    return runs.filter(r => r.week === week).sort((a, b) => b.score - a.score || a.at.localeCompare(b.at))
}

/** Best score of a week that counts (sandbox runs do not), or null. */
export function weeklyBest(week: string, runs: WeeklyRunRecord[] = loadWeeklyRuns()): WeeklyRunRecord | null {
    return weeklyRunsFor(week, runs).find(r => !r.sandbox) ?? null
}

/** Adds a run (once per save); keeps the newest weeks. */
export function recordWeeklyRun(run: WeeklyRunRecord): void {
    try {
        const runs = loadWeeklyRuns().filter(r => r.saveId !== run.saveId)
        runs.push(run)
        runs.sort((a, b) => b.week.localeCompare(a.week) || b.score - a.score)
        deviceStorage.setItem(KEY, JSON.stringify(runs.slice(0, KEEP)))
    } catch { /* storage unavailable: the save still has the result */ }
}
