"use client"

/**
 * Advance slice (Phase 4 stream 4.1): "Continue to next decision" and the
 * weekly report's UI state.
 *
 * continueToNextDecision runs the existing advance actions (advanceDay in
 * daily mode, advanceWeek in weekly mode) one step at a time and checks the
 * stop conditions (lib/advance-stops.ts) before every step. It stops on the
 * first signal the manager has not seen yet and says why; a playable match
 * always stops it. Every guard of the underlying actions still applies (no
 * career, game over, loading, the forfeit rules of an unplayable fixture).
 */

import { CONTINUE_WEEK_CAP, makeStop, nextStop, stoppedEventIds, type AdvanceStop, type StopSource } from "@/lib/advance-stops"
import type { WeekReportsState } from "@/lib/week-report"
import { demoWeekCapReached } from "@/lib/edition"
import { STORED_REF } from "@/lib/i18n"

export interface ContinueRunState {
    startedWeek: number
    weeksDone: number
    daysDone: number
    cancelRequested: boolean
}

export interface AdvanceStopNotice extends AdvanceStop {
    week: number
    day: number
    /** Every signal a grouped stop covers ("2 decisions need an answer"). */
    keys?: string[]
    /** HOME-20: weeks the run played (the report opens on the last one only). */
    weeksPlayed?: number
}

export interface AdvanceState {
    /** Last weekly reports + this week's tracker (saved, compact). */
    weekReports: WeekReportsState | null
    /** Transient: a Continue run in progress. */
    continueRun: ContinueRunState | null
    /** Transient: why the last Continue stopped. */
    advanceStop: AdvanceStopNotice | null
    /** Stop keys already shown (Continue passes them next time); saved with the career (HOME-24). */
    advanceSeenKeys: string[]
    /** Transient: week whose report is open in the modal. */
    weekReportOpen: number | null
    /** Transient: week whose report is offered by the compact (daily mode) toast. */
    weekReportToast: number | null
}

export interface AdvanceActions {
    continueToNextDecision: () => Promise<void>
    cancelContinue: () => void
    dismissAdvanceStop: () => void
    /**
     * After a load: show the match stop again when a playable match is due
     * (the notice is transient, so a reload lost its one-click Sim, HOME-16).
     */
    restoreMatchStop: () => void
    openWeekReport: (week?: number) => void
    closeWeekReport: () => void
    dismissWeekReportToast: () => void
}

/** What the slice needs from the rest of the store. */
interface AdvanceHost extends StopSource {
    saveId: string | null
    isLoading: boolean
    error: string | null
    gameOverReason: string | null
    timeMode: "WEEKLY" | "HYBRID_DAILY"
    currentDay: number
    isInitialized: boolean
    advanceDay: () => Promise<void>
    advanceWeek: () => Promise<void>
    saveGame: () => Promise<void>
    /** "League matches" delegated: plays a due league round (delegation-slice). */
    playDelegatedMatch?: () => Promise<boolean>
}

type Store = AdvanceHost & AdvanceState & AdvanceActions
type SetFn = (partial: Partial<Store> | ((draft: Store) => void)) => void

/** Pause between day steps so the date visibly ticks and Cancel can land. */
const DAY_STEP_MS = 140
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

let stepping = false
/**
 * True while a Continue run is executing one of its own steps. The advance
 * actions refuse other callers (e.g. the Space hotkey) during a run so a
 * stray key press cannot advance past a stop.
 */
export function isContinueStepping(): boolean { return stepping }

export const initialAdvanceState: AdvanceState = {
    weekReports: null,
    continueRun: null,
    advanceStop: null,
    advanceSeenKeys: [],
    weekReportOpen: null,
    weekReportToast: null,
}

export const createAdvanceSlice = (set: SetFn, get: () => Store): AdvanceActions => ({
    continueToNextDecision: async () => {
        const start = get()
        if (start.continueRun || start.isLoading || start.gameOverReason || !start.saveId || !start.playerTeamId || demoWeekCapReached(start)) return
        const saveId = start.saveId
        set({ continueRun: { startedWeek: start.currentWeek, weeksDone: 0, daysDone: 0, cancelRequested: false }, advanceStop: null, weekReportToast: null })

        const seen = new Set(start.advanceSeenKeys)
        let stop: (AdvanceStop & { keys?: string[] }) | null = null
        let lastCompletedWeek: number | null = null
        let advanced = false
        try {
            // Hard bound well above the week cap (7 days per week in daily mode).
            for (let step = 0; step < (CONTINUE_WEEK_CAP + 1) * 8; step++) {
                const s = get()
                if (s.saveId !== saveId) return
                // Demo: the last demo week is done; the end screen takes over.
                if (demoWeekCapReached(s)) break
                // "League matches" delegated: the assistant plays a due league round instead of stopping.
                if (await s.playDelegatedMatch?.()) continue
                stop = nextStop(s, seen)
                if (stop) break
                const run = s.continueRun
                if (!run || run.cancelRequested) { stop = makeStop("cancelled", "cancelled", { key: "stop.paused" }); break }
                if (run.weeksDone >= CONTINUE_WEEK_CAP) {
                    stop = makeStop("cap", "cap", { key: "stop.cap", count: CONTINUE_WEEK_CAP })
                    break
                }

                const week = s.currentWeek, day = s.currentDay
                stepping = true
                try {
                    if (s.timeMode === "HYBRID_DAILY") await s.advanceDay()
                    else await s.advanceWeek()
                } finally {
                    stepping = false
                }

                const after = get()
                if (after.saveId !== saveId) return
                const movedWeek = after.currentWeek !== week
                if (!movedWeek && after.currentDay === day) {
                    stop = makeStop("error", "error", after.error
                        ? { key: "stop.errorWeek", params: { error: { key: STORED_REF, params: { text: after.error } } } }
                        : { key: "stop.errorCalendar" })
                    break
                }
                if (movedWeek) lastCompletedWeek = week
                advanced = true
                set(draft => {
                    if (!draft.continueRun) return
                    draft.continueRun.daysDone += 1
                    if (movedWeek) draft.continueRun.weeksDone += 1
                })
                await pause(s.timeMode === "HYBRID_DAILY" && !movedWeek ? DAY_STEP_MS : 0)
            }
        } finally {
            if (get().saveId === saveId) {
                const end = get()
                // A moment explains itself full-screen; no notice under Continue.
                const notice: AdvanceStopNotice | null = stop && stop.kind !== "moment"
                    ? { key: stop.key, kind: stop.kind, reason: stop.reason, reasonRef: stop.reasonRef, href: stop.href, actionLabel: stop.actionLabel, actionRef: stop.actionRef, week: end.currentWeek, day: end.currentDay, ...(stop.keys ? { keys: stop.keys } : {}), ...(end.continueRun?.weeksDone ? { weeksPlayed: end.continueRun.weeksDone } : {}) }
                    : null
                const covered = stop?.keys ?? (stop ? [stop.key] : [])
                const marks = !!stop && stop.kind !== "moment" && stop.kind !== "match" && stop.kind !== "cancelled" && stop.kind !== "cap" && stop.kind !== "error"
                set(draft => {
                    draft.continueRun = null
                    draft.advanceStop = notice
                    if (marks) {
                        for (const key of covered) if (!draft.advanceSeenKeys.includes(key)) draft.advanceSeenKeys.push(key)
                        if (draft.advanceSeenKeys.length > 200) draft.advanceSeenKeys.splice(0, draft.advanceSeenKeys.length - 200)
                        // A decision or offer stops Continue once per event, for
                        // good: the mark is saved with the event and survives a
                        // refresh of the request and a reload (Phase 4.9).
                        const ids = new Set(stoppedEventIds(covered))
                        if (ids.size) for (const e of draft.eventsLog) if (ids.has(e.id)) e.data = { ...e.data, continueStopped: true }
                    }
                    if (lastCompletedWeek != null && draft.weekReports?.history.some(r => r.week === lastCompletedWeek)) {
                        draft.weekReportOpen = lastCompletedWeek
                    }
                })
                // The days the run passed (day steps are not saved one by one)
                // and the stop marks are saved now, so a reload resumes here.
                const after = get()
                if ((advanced || marks) && after.isInitialized && !after.isLoading) void after.saveGame().catch(() => { /* surfaced by saveGame */ })
            }
        }
    },

    cancelContinue: () => set(draft => { if (draft.continueRun) draft.continueRun.cancelRequested = true }),

    dismissAdvanceStop: () => set({ advanceStop: null }),

    restoreMatchStop: () => {
        const s = get()
        if (s.continueRun || s.advanceStop || s.isLoading || !s.saveId || !s.playerTeamId || s.gameOverReason) return
        const stop = nextStop(s, new Set(s.advanceSeenKeys))
        if (stop?.kind !== "match") return
        set({ advanceStop: { key: stop.key, kind: stop.kind, reason: stop.reason, reasonRef: stop.reasonRef, href: stop.href, actionLabel: stop.actionLabel, actionRef: stop.actionRef, week: s.currentWeek, day: s.currentDay } })
    },

    openWeekReport: (week) => {
        const history = get().weekReports?.history ?? []
        const target = week ?? history[0]?.week
        if (target == null || !history.some(r => r.week === target)) return
        set({ weekReportOpen: target, weekReportToast: null })
    },

    closeWeekReport: () => set({ weekReportOpen: null }),

    dismissWeekReportToast: () => set({ weekReportToast: null }),
})
