"use client"

/**
 * Weekly report modal (Phase 4 stream 4.1). Opens after a week completes in
 * weekly mode or at the end of a Continue run, which also shows why it
 * stopped. Replaces the old five-line "week in review".
 */

import { useEffect, useRef } from "react"
import Link from "next/link"
import { ArrowRight, ChevronLeft, ChevronRight, X } from "lucide-react"
import { useShallow } from "zustand/react/shallow"
import { useGameStore } from "@/store/game-store"
import { useFocusTrap } from "@/lib/accessibility"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { WeekReportKpis, WeekReportView } from "./WeekReportView"
import { reportHeadline } from "./report-model"
import { t, tn } from "@/lib/i18n"
import { stopActionText, stopReasonText } from "@/lib/advance-stops"
import { useHoldToasts } from "@/components/ui/toast-hold"

/** Mounted while the report is on screen: toasts wait until it closes (SMOKEA-03). */
function HoldToasts() {
    useHoldToasts()
    return null
}

export function WeekReportModal() {
    const { week, history, stop, close, open, dismissStop } = useGameStore(useShallow(s => ({
        week: s.weekReportOpen,
        history: s.weekReports?.history,
        stop: s.advanceStop,
        close: s.closeWeekReport,
        open: s.openWeekReport,
        dismissStop: s.dismissAdvanceStop,
    })))
    const report = week != null ? history?.find(r => r.week === week) ?? null : null
    const isOpen = !!report
    const dialogRef = useFocusTrap(isOpen, close)
    const doneRef = useRef<HTMLButtonElement>(null)

    useEffect(() => {
        if (!isOpen) return
        const timer = setTimeout(() => doneRef.current?.focus(), 50)
        // Document bubble phase: focused controls still get their keys, but
        // Space never reaches the shell's advance hotkey (a window listener)
        // while the report is open. Escape closes; Enter/Space close unless a
        // control has focus (the focused close button closes natively).
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); return }
            // HOME-17: ← / → page through the saved reports, like the chevrons.
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                if ((e.target as HTMLElement | null)?.closest("input, textarea, select, [contenteditable='true']")) return
                const st = useGameStore.getState()
                const reports = st.weekReports?.history ?? []
                const i = reports.findIndex(r => r.week === st.weekReportOpen)
                const target = i < 0 ? undefined : e.key === "ArrowLeft" ? reports[i + 1] : i > 0 ? reports[i - 1] : undefined
                e.preventDefault(); e.stopPropagation()
                if (target) open(target.week)
                return
            }
            if (e.key !== " " && e.key !== "Enter") return
            e.stopPropagation()
            if ((e.target as HTMLElement | null)?.closest("a, button")) return
            e.preventDefault()
            close()
        }
        document.addEventListener("keydown", onKey)
        return () => { clearTimeout(timer); document.removeEventListener("keydown", onKey) }
    }, [isOpen, close, open])

    if (!report || !history) return null
    const index = history.indexOf(report)
    const older = history[index + 1]
    const newer = index > 0 ? history[index - 1] : undefined
    const season = Math.ceil(Math.max(1, report.week) / 52)
    const weekInSeason = ((Math.max(1, report.week) - 1) % 52) + 1
    // The stop belongs to the run that just ended, shown on the latest report only.
    const showStop = !!stop && index === 0 && stop.kind !== "cancelled"
    // Only on the report the run ended with (a later manual advance makes a newer one).
    const runWeeks = index === 0 && stop && report.week === stop.week - 1 ? stop.weeksPlayed ?? 0 : 0

    return (
        <div
            className="fixed inset-0 z-overlay flex items-center justify-center bg-black/70 p-4"
            onMouseDown={e => { if (e.target === e.currentTarget) close() }}
        >
            <div
                ref={dialogRef}
                tabIndex={-1}
                role="dialog"
                aria-modal="true"
                aria-labelledby="week-report-title"
                className="flex max-h-[min(880px,calc(100vh-2rem))] w-[min(1040px,calc(100vw-2rem))] flex-col overflow-hidden rounded-[10px] border border-line-strong bg-shell shadow-[0_30px_80px_-30px_rgba(0,0,0,0.9)]"
            >
                <HoldToasts />
                <header className="flex items-start justify-between gap-4 px-6 pb-4 pt-5">
                    <div className="min-w-0">
                        <p className="premium-eyebrow">{t("wr.eyebrow", { season, week: weekInSeason })}{report.partial ? ` · ${t("wr.partial")}` : ""}</p>
                        <h2 id="week-report-title" className="font-display text-[26px] font-bold leading-tight text-ink-1">{reportHeadline(report)}</h2>
                        {/* HOME-20: a Continue run of several weeks opens its last report; the earlier ones are one click back. */}
                        {runWeeks > 1 && older && (
                            <button type="button" onClick={() => open(older.week)} className="mt-1 text-xs font-semibold text-ink-3 hover:text-ink-1 hover:underline">
                                {tn("wr.runWeeks", runWeeks, { week: ((older.week - 1) % 52) + 1 })}
                            </button>
                        )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                        <button type="button" onClick={() => older && open(older.week)} disabled={!older} aria-label={t("wr.prev")} title={older ? t("common.week", { n: ((older.week - 1) % 52) + 1 }) : undefined} className="flex h-8 w-8 items-center justify-center rounded text-ink-3 hover:bg-raised hover:text-ink-1 disabled:opacity-30">
                            <ChevronLeft size={16} />
                        </button>
                        <button type="button" onClick={() => newer && open(newer.week)} disabled={!newer} aria-label={t("wr.next")} title={newer ? t("common.week", { n: ((newer.week - 1) % 52) + 1 }) : undefined} className="flex h-8 w-8 items-center justify-center rounded text-ink-3 hover:bg-raised hover:text-ink-1 disabled:opacity-30">
                            <ChevronRight size={16} />
                        </button>
                        <button type="button" onClick={close} aria-label={t("wr.close")} className="ml-1 flex h-8 w-8 items-center justify-center rounded text-ink-3 hover:bg-raised hover:text-ink-1">
                            <X size={16} />
                        </button>
                    </div>
                </header>

                <WeekReportKpis report={report} />

                <div className="min-h-0 flex-1 overflow-y-auto p-4">
                    <WeekReportView report={report} />
                </div>

                <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-6 py-3">
                    {showStop && stop ? (
                        <p className="flex min-w-0 items-center gap-2 text-sm" role="status">
                            <span className={cn("shrink-0 text-[11px] font-semibold uppercase tracking-[0.08em]", stop.kind === "match" ? "text-gold" : "text-ink-3")}>
                                {stop.kind === "match" ? t("home.matchDay") : t("advance.stopped")}
                            </span>
                            <span className="truncate font-semibold text-ink-1">{stopReasonText(stop)}</span>
                            {stop.href && stop.actionLabel && (
                                <Link href={stop.href} onClick={() => { close(); if (stop.kind !== "match") dismissStop() }} className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-ink-2 hover:text-ink-1 hover:underline">
                                    {stopActionText(stop)} <ArrowRight size={12} />
                                </Link>
                            )}
                        </p>
                    ) : (
                        <p className="text-xs text-ink-3">{t("wr.footer")}</p>
                    )}
                    {/* "Close report", not "Continue": it only closes; time advances from the top bar (HOME-25). */}
                    <Button ref={doneRef} onClick={close} className="h-10 px-6">
                        {t("wr.close")}
                    </Button>
                </footer>
            </div>
        </div>
    )
}
