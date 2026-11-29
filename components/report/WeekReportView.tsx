"use client"

/**
 * Weekly report body (Phase 4 stream 4.1): headline KPIs, player changes
 * with causes, money by line, team changes, matches and warnings. Every row
 * is a sum of recorded change entries (lib/week-changes.ts).
 */

import { useState, type ReactNode } from "react"
import Link from "next/link"
import { Activity, AlertTriangle, FileWarning, Wallet } from "lucide-react"
import { cn } from "@/lib/utils"
import { officialMatches, type WeekReport } from "@/lib/week-report"
import { FormGuide } from "@/src/components/ui/FixtureBanner"
import { formatMoney, matchCountText, moneyLines, playerGroups, resultsLabel, teamRows, unansweredRows, warningText, type ReportMode, type Tone } from "./report-model"
import { progressLines, progressLineText, type ProgressLine, type ProgressTone } from "./progress-view"
import { t, tn } from "@/lib/i18n"
import { weekLabelShort } from "@/lib/season-week"
import { useGameStore } from "@/store/game-store"

/**
 * MODES-07/14: which club figures the report shows. A Draft Cup run has no
 * money, world rank or board to speak of; in a pro career the staff run the
 * money and the board judges them, not the player.
 */
export function useReportMode(): ReportMode {
    return useGameStore(s => s.draftCup ? "cup" : s.proCareer && s.proCareer.retiredWeek == null ? "pro" : "club")
}
const KPI_COLUMNS: Record<number, string> = { 2: "sm:grid-cols-2", 3: "sm:grid-cols-3", 4: "sm:grid-cols-4", 5: "sm:grid-cols-5" }
import { stageName } from "@/lib/display-names"
import { cupDisplayName } from "@/lib/weekly-text"

const TONE_TEXT: Record<Tone, string> = { up: "text-positive", down: "text-negative", neutral: "text-ink-2" }

/**
 * NEWPLAYER-23: the player list starts with each player's main change; every
 * row is one click away, and that choice is remembered on this device.
 */
const PLAYER_ROWS_KEY = "esm:week-report-player-rows"
function readShowAllRows(): boolean {
    try { return typeof localStorage !== "undefined" && localStorage.getItem(PLAYER_ROWS_KEY) === "all" } catch { return false }
}
function writeShowAllRows(all: boolean): void {
    try { localStorage.setItem(PLAYER_ROWS_KEY, all ? "all" : "main") } catch { /* storage denied: this view only */ }
}

function SectionTitle({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
    return (
        <div className="flex items-baseline justify-between gap-3 border-b border-line px-4 py-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{children}</h3>
            {aside}
        </div>
    )
}

function KpiCell({ label, value, hint, tone = "neutral" }: { label: string; value: ReactNode; hint?: ReactNode; tone?: Tone }) {
    return (
        <div className="min-w-0 px-4 py-3">
            <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{label}</p>
            <p className={cn("mt-1 font-display text-2xl font-bold leading-none tabular-nums", tone === "neutral" ? "text-ink-1" : TONE_TEXT[tone])}>{value}</p>
            {hint != null && <p className="mt-1 truncate text-xs text-ink-3">{hint}</p>}
        </div>
    )
}

const PROGRESS_TONE: Record<ProgressTone, string> = { normal: "text-ink-1", gold: "text-gold", muted: "text-ink-3" }

/**
 * One Progress line: its parts joined by a quiet dot, with the full text as
 * its title. Clamped to one line, or with `wrap` (the report, SMOKEB-06) free
 * to wrap between parts but never inside one ("Division title +400" stays whole).
 */
export function ProgressLineView({ line, className, wrap = false }: { line: ProgressLine; className?: string; wrap?: boolean }) {
    if (wrap) {
        return (
            <li className={cn("tabular-nums", className)} title={progressLineText(line)}>
                {line.parts.map((p, k) => (
                    <span key={k}>
                        {k > 0 && " "}
                        <span className="whitespace-nowrap">
                            {k > 0 && <span className="text-ink-3">· </span>}
                            <span className={PROGRESS_TONE[p.tone]}>{p.text}</span>
                        </span>
                    </span>
                ))}
            </li>
        )
    }
    return (
        <li className={cn("truncate tabular-nums", className)} title={progressLineText(line)}>
            {line.parts.map((p, k) => (
                <span key={k}>
                    {k > 0 && <span className="text-ink-3"> · </span>}
                    <span className={PROGRESS_TONE[p.tone]}>{p.text}</span>
                </span>
            ))}
        </li>
    )
}

/** B5: what grew this week, at the top of the report; absent in a quiet week. */
export function WeekReportProgress({ report }: { report: WeekReport }) {
    const mode = useReportMode()
    const lines = progressLines(report, mode)
    if (lines.length === 0) return null
    return (
        <section className="rounded-lg border border-line bg-panel" aria-label={t("wr.prog.title")} data-testid="wr-progress">
            <SectionTitle>{t("wr.prog.title")}</SectionTitle>
            {/* Two columns read top to bottom, so a player list stays together. */}
            <ul className="gap-x-6 px-4 py-2.5 text-[13px] md:columns-2">
                {lines.map(line => <ProgressLineView key={line.id} line={line} wrap className="break-inside-avoid py-0.5" />)}
            </ul>
        </section>
    )
}

export function WeekReportKpis({ report }: { report: WeekReport }) {
    const money = moneyLines(report)
    const [r0, r1] = report.kpis.rank
    const [b0, b1] = report.kpis.board
    const [m0, m1] = report.kpis.morale
    const rankMove = r0 != null && r1 != null ? r0 - r1 : 0
    const boardMove = b0 != null && b1 != null ? Math.round(b1 - b0) : 0
    const mode = useReportMode()
    const columns = mode === "cup" ? 2 : mode === "pro" ? 3 : 5
    return (
        <div className={cn("grid grid-cols-2 divide-line border-y border-line sm:divide-x", KPI_COLUMNS[columns])}>
            {mode === "club" && <KpiCell label={t("wr.kpi.money")} value={formatMoney(money.net, true)} tone={money.net > 0 ? "up" : money.net < 0 ? "down" : "neutral"} hint={t("wr.kpi.funds", { amount: formatMoney(report.kpis.budget[1]) })} />}
            <KpiCell label={t("wr.kpi.results")} value={resultsLabel(report)} hint={matchCountText(report) ?? t("wr.kpi.trainingWeek")} />
            {mode !== "cup" && <KpiCell label={t("svd.worldRank")} value={r1 != null ? `#${r1}` : "—"} tone={rankMove > 0 ? "up" : rankMove < 0 ? "down" : "neutral"} hint={rankMove ? `${rankMove > 0 ? "▲" : "▼"} ${tn("wr.kpi.places", Math.abs(rankMove))}` : t("wr.kpi.noChange")} />}
            {mode === "club" && <KpiCell label={t("svd.board")} value={b1 != null ? Math.round(b1) : "—"} tone={boardMove > 0 ? "up" : boardMove < 0 ? "down" : "neutral"} hint={boardMove ? t("wr.kpi.confidence", { n: `${boardMove > 0 ? "+" : "−"}${Math.abs(boardMove)}` }) : t("wr.kpi.confidenceSame")} />}
            <KpiCell label={t("wr.kpi.morale")} value={m1 != null ? Math.round(m1) : "—"} tone={m0 != null && m1 != null && Math.round(m1) !== Math.round(m0) ? (m1 > m0 ? "up" : "down") : "neutral"} hint={m0 != null && m1 != null ? t("wr.kpi.was", { n: Math.round(m0) }) : undefined} />
        </div>
    )
}

export function WeekReportView({ report }: { report: WeekReport }) {
    const players = playerGroups(report)
    const money = moneyLines(report)
    const mode = useReportMode()
    // MODES-02: the board row only where the board is the player's (not a pro career or a cup, NO_BOARD_MODES).
    const team = teamRows(report, mode)
    const unanswered = unansweredRows(report)
    // A scrims-only week: "2 scrims" rather than "No matches" over two rows.
    const matchesAside = officialMatches(report).length === 0 && report.matches.length > 0 ? matchCountText(report) : resultsLabel(report)
    const [showAllRows, setShowAllRows] = useState(readShowAllRows)
    const hiddenRows = players.reduce((n, g) => n + g.rows.length - 1, 0)
    const setRows = (all: boolean) => { setShowAllRows(all); writeShowAllRows(all) }
    return (
        <div className="space-y-4">
            <WeekReportProgress report={report} />
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
                {/* Player changes */}
                <section className="min-w-0 rounded-lg border border-line bg-panel" aria-label={t("wr.players")}>
                    <SectionTitle aside={
                        <span className="flex items-baseline gap-3 text-xs text-ink-3">
                            <span>{t("wr.changeCause")}</span>
                            {hiddenRows > 0 && (
                                <button type="button" onClick={() => setRows(!showAllRows)} aria-expanded={showAllRows} className="font-semibold text-ink-2 hover:text-ink-1 hover:underline" data-testid="wr-rows-toggle">
                                    {showAllRows ? t("wr.showMain") : t("wr.showAll")}
                                </button>
                            )}
                        </span>
                    }>{t("wr.players")}</SectionTitle>
                    {players.length === 0 ? (
                        <p className="px-4 py-3 text-sm text-ink-3">{t("wr.noPlayerChanges")}</p>
                    ) : (
                        <table className="w-full border-collapse text-left text-[13px]">
                            <tbody>
                                {players.map(group => (showAllRows ? group.rows : [group.rows[group.lead]]).map((row, i, shown) => (
                                    <tr key={`${group.id}-${i}`} className={cn("align-top", i === shown.length - 1 && "border-b border-line last:border-b-0")}>
                                        <td className="w-[104px] py-1.5 pl-4 pr-2">
                                            {i === 0 && (
                                                <Link href={`/player/${group.id}`} className="block truncate font-semibold text-ink-1 hover:text-gold">{group.name}</Link>
                                            )}
                                            {i === 0 && !showAllRows && group.rows.length > 1 && (
                                                <button type="button" onClick={() => setRows(true)} className="block text-xs text-ink-3 hover:text-ink-1 hover:underline">{t("wr.more", { n: group.rows.length - 1 })}</button>
                                            )}
                                        </td>
                                        <td className={cn("py-1.5 pr-3 font-semibold tabular-nums", TONE_TEXT[row.tone])}>
                                            {row.parts
                                                ? row.parts.map((p, k) => (
                                                    <span key={k}>
                                                        {k > 0 && <span className="text-ink-3"> · </span>}
                                                        <span className={TONE_TEXT[p.tone]}>{p.text}</span>
                                                    </span>
                                                ))
                                                : row.change}
                                        </td>
                                        <td className="py-1.5 pr-4 text-ink-3">{row.cause}</td>
                                    </tr>
                                )))}
                            </tbody>
                        </table>
                    )}
                </section>

                <div className="min-w-0 space-y-4">
                    {/* Matches */}
                    <section className="rounded-lg border border-line bg-panel" aria-label={t("wr.matches")}>
                        <SectionTitle aside={<span className="text-xs tabular-nums text-ink-3">{matchesAside}</span>}>{t("wr.matches")}</SectionTitle>
                        {report.matches.length === 0 ? (
                            <p className="px-4 py-3 text-sm text-ink-3">{t("wr.noMatches")}</p>
                        ) : (
                            <ul className="divide-y divide-line">
                                {report.matches.map(m => { const competitionText = m.forfeit ? t("wr.forfeit") : m.competition === "Scrim" ? t("wr.scrim") : m.competition === "Match" ? t("wr.match") : cupDisplayName(null, stageName(m.competition)); return (
                                    <li key={m.id}>
                                        <Link href={`/match/${m.id}/result`} className="flex h-10 items-center gap-3 px-4 hover:bg-raised">
                                            <FormGuide results={[m.won ? "W" : "L"]} />
                                            {/* CROSSCUT-07: the opponent keeps its name; a long event name takes the ellipsis. */}
                                            <span className="max-w-[45%] shrink-0 truncate text-sm font-semibold text-ink-1" title={m.opponentName}>{m.opponentName}</span>
                                            <span className="hidden min-w-0 flex-1 truncate text-right text-xs text-ink-3 sm:inline" title={competitionText}>{competitionText}</span>
                                            <span className="ml-auto min-w-12 shrink-0 whitespace-nowrap text-right font-display text-lg font-bold tabular-nums text-ink-1">{m.score}</span>
                                        </Link>
                                    </li>
                                ) })}
                            </ul>
                        )}
                    </section>

                    {/* Money by line (the club's; a Draft Cup run has none to manage) */}
                    {/* MODES-02: in a pro career the staff run the money too. */}
                    {mode === "club" && <section className="rounded-lg border border-line bg-panel" aria-label={t("wr.money")}>
                        <SectionTitle aside={<span className={cn("text-xs font-semibold tabular-nums", money.net < 0 ? "text-negative" : "text-positive")}>{formatMoney(money.net, true)}</span>}>{t("wr.money")}</SectionTitle>
                        {money.income.length + money.expenses.length === 0 ? (
                            <p className="px-4 py-3 text-sm text-ink-3">{t("wr.noMoney")}</p>
                        ) : (
                            <dl className="divide-y divide-line text-[13px]">
                                {[...money.income, ...money.expenses].map(line => (
                                    <div key={`${line.label}-${line.cause}-${line.amount > 0}-${line.week ?? ""}`} className="flex items-baseline justify-between gap-3 px-4 py-1.5">
                                        <dt className="min-w-0">
                                            <span className="text-ink-1">{line.label}</span>
                                            {line.cause && line.cause !== line.label && <span className="ml-2 text-xs text-ink-3">{line.cause}</span>}
                                            {/* MARKET-08 (2026-11-17): the ledger (and the /finances chart) books this row under another week;
                                                NEWPLAYER-19: said as such, so "Wk 2" in the week 1 report does not read as next week's money. */}
                                            {line.week !== undefined && <span className="ml-2 text-xs text-ink-3">· {t("wr.bookedIn", { week: weekLabelShort(line.week, report.week) })}</span>}
                                        </dt>
                                        <dd className={cn("shrink-0 font-semibold tabular-nums", line.amount < 0 ? "text-negative" : "text-positive")}>{formatMoney(line.amount, true)}</dd>
                                    </div>
                                ))}
                            </dl>
                        )}
                    </section>}

                    {/* Team changes */}
                    <section className="rounded-lg border border-line bg-panel" aria-label={t("wr.team")}>
                        <SectionTitle>{t("wr.team")}</SectionTitle>
                        {team.length === 0 ? (
                            <p className="px-4 py-3 text-sm text-ink-3">{t("wr.noTeam")}</p>
                        ) : (
                            <dl className="divide-y divide-line text-[13px]">
                                {team.map(row => (
                                    <div key={row.label} className="grid grid-cols-[120px_auto_minmax(0,1fr)] items-baseline gap-3 px-4 py-1.5">
                                        <dt className="text-ink-3">{row.label}</dt>
                                        <dd className={cn("font-semibold tabular-nums", TONE_TEXT[row.tone])}>{row.change}</dd>
                                        <dd className="truncate text-right text-xs text-ink-3" title={row.cause}>{row.cause}</dd>
                                    </div>
                                ))}
                            </dl>
                        )}
                    </section>

                    {/* Decisions settled by their stated default */}
                    {unanswered.length > 0 && (
                        <section className="rounded-lg border border-line bg-panel" aria-label={t("wr.unansweredAria")}>
                            <SectionTitle aside={<span className="text-xs text-ink-3">{t("wr.defaultApplied")}</span>}>{t("wr.unanswered")}</SectionTitle>
                            <dl className="divide-y divide-line text-[13px]">
                                {unanswered.map((u, i) => (
                                    <div key={`${u.label}-${i}`} className="flex items-baseline justify-between gap-3 px-4 py-1.5">
                                        <dt className="min-w-0 truncate text-ink-1">{u.label}</dt>
                                        <dd className="shrink-0 text-right text-xs text-ink-3">{u.outcome}</dd>
                                    </div>
                                ))}
                            </dl>
                        </section>
                    )}

                    {/* Warnings */}
                    {report.warnings.length > 0 && (
                        <section className="rounded-lg border border-line bg-panel" aria-label={t("wr.warnings")}>
                            <SectionTitle>{t("wr.watch")}</SectionTitle>
                            <ul className="divide-y divide-line text-[13px]">
                                {report.warnings.map((w, i) => {
                                    const Icon = w.kind === "injury" ? Activity : w.kind === "finance" ? Wallet : w.kind === "contract" ? FileWarning : AlertTriangle
                                    const body = (
                                        <>
                                            <Icon size={14} className={w.kind === "injury" || w.kind === "roster" ? "text-negative" : "text-caution"} />
                                            <span className="min-w-0 flex-1 text-ink-1">{warningText(w.label)}</span>
                                        </>
                                    )
                                    return (
                                        <li key={`${w.kind}-${w.subjectId ?? i}`}>
                                            {w.href
                                                ? <Link href={w.href} className="flex items-center gap-2.5 px-4 py-2 hover:bg-raised">{body}</Link>
                                                : <div className="flex items-center gap-2.5 px-4 py-2">{body}</div>}
                                        </li>
                                    )
                                })}
                            </ul>
                        </section>
                    )}
                </div>
            </div>
        </div>
    )
}
