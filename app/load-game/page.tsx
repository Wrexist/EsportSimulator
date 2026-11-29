"use client"

import React, { useCallback, useEffect, useState } from "react"
import { DRAFT_CUP_DIFFICULTIES, type DraftCupDifficulty } from "@/engine/draft-cup"
import { cupDisplayName, weeklyRunParts } from "@/lib/weekly-text"
import Link from "next/link"
import { debug } from "@/lib/debug-logger"
import { intlLocale, t, tn } from "@/lib/i18n"
import { useGameStore } from "@/store/game-store"
import { useSettingsStore } from "@/lib/settings-store"
import { useShallow } from "zustand/react/shallow"
import { useRouter } from "next/navigation"
import { AlertCircle, Briefcase, Loader2, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
    AlertDialog,
    AlertDialogContent,
    AlertDialogHeader,
    AlertDialogTitle,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogCancel,
    AlertDialogAction,
} from "@/components/ui/alert-dialog"
import Image from "next/image"
import { TeamLogoImage } from "@/components/ui/asset-images"
import { trophyArtKind } from "@/components/squad/TrophyCabinet"
import { trophyArtFor } from "@/lib/trophy-art"
import { Panel } from "@/src/components/ui/Panel"
import { ScreenHeader } from "@/src/components/ui/ScreenHeader"
import { formatCurrency } from "@/lib/utils-extended"
import { SaveSlotMetadata } from "@/engine"
import { ErrorBoundary } from "@/components/ui/error-boundary"

/** START-57: a running cup's round ("Semi-finals"), or its finish once settled. */
const DC_ROUND_KEY = { quarter: "stage.quarterfinals", semi: "stage.semifinals", final: "stage.grandFinal" } as const
function draftCupProgress(cup: NonNullable<SaveSlotMetadata["draftCup"]>): string {
    if (cup.finish && ["champion", "final", "semi", "quarter"].includes(cup.finish)) return t(`dc.finish.${cup.finish}`)
    return cup.round ? t(DC_ROUND_KEY[cup.round]) : t("lg.inProgress")
}

/** START-58: saves whose recovery found no usable backup, kept for this session. */
const NO_BACKUP_KEY = "esports_no_backup_ids"
function readNoBackupIds(): Set<string> {
    try {
        const raw = sessionStorage.getItem(NO_BACKUP_KEY)
        const ids: unknown = raw ? JSON.parse(raw) : []
        return new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [])
    } catch {
        return new Set()
    }
}

/**
 * G7: "Draft Cup · Pro · Semi-finalists · 455" (or "in progress").
 * WEEKLY-11 (audit 28): a Weekly Challenge run is named by its week and rule
 * ("Weekly Challenge · Week of Dec 7 · Straight draft · Champions · 1833 pts"):
 * its difficulty comes with the rule.
 */
function draftCupSlotLabel(cup: NonNullable<SaveSlotMetadata["draftCup"]>): string {
    const difficulty = DRAFT_CUP_DIFFICULTIES.includes(cup.difficulty as DraftCupDifficulty) ? t(`dc.diff.${cup.difficulty}`) : cup.difficulty
    const finish = cup.finish && ["champion", "final", "semi", "quarter"].includes(cup.finish) ? t(`dc.finish.${cup.finish}`) : undefined
    const mode = cup.weekly ? [t("wch.title"), ...weeklyRunParts(cup.weekly, difficulty)] : [t("dc.title"), difficulty]
    return [...mode, finish ?? t("lg.inProgress"), cup.score != null ? t("lg.pts", { n: cup.score }) : null].filter(Boolean).join(" · ")
}

/** Audit 17 MODES-17: the career's difficulty, in the names the new-career pickers use. */
const CLUB_DIFFICULTIES = new Set(["easy", "normal", "hard"])
const CREATED_DIFFICULTIES = new Set(["story", "normal", "hard", "impossible"])
function difficultyLabel(d: { kind: "created" | "club"; id: string } | undefined): string | null {
    if (!d) return null
    if (d.kind === "created") return CREATED_DIFFICULTIES.has(d.id) ? t(`ct.diff.${d.id}`) : null
    return CLUB_DIFFICULTIES.has(d.id) ? t(`ng.diff.${d.id}`) : null
}

export default function LoadGamePage() {
    return (
        <ErrorBoundary section="Save / Load">
            <LoadGamePageInner />
        </ErrorBoundary>
    )
}

function seasonWeek(week: number | null | undefined) {
    const w = Math.max(1, week || 1)
    return t("lg.seasonWeek", { season: Math.ceil(w / 52), week: ((w - 1) % 52) + 1 })
}

/**
 * The save summary's last titles, drawn with the project trophy art
 * (lib/trophy-art) mapped from each title's tournament and tier at render
 * time. The summary's stored `logoPath` (old tournament PNGs) is not used.
 */
function RecentTitles({ trophies }: { trophies: SaveSlotMetadata["trophies"] }) {
    if (!trophies?.length) return null
    const recent = trophies.slice(-5)
    // SMOKEB-01: a cup run's title by its mode, in the reader's language.
    const names = recent.map(tr => cupDisplayName(tr.tournamentId, tr.tournamentName))
    return (
        <span className="flex items-center gap-0.5" title={names.join(" · ")}>
            <span className="sr-only">{t("lg.recentTitles", { list: names.join(", ") })}</span>
            {recent.map((tr, i) => {
                const art = trophyArtFor(trophyArtKind(tr))
                return <Image key={`${tr.tournamentId}-${tr.week}-${i}`} src={art.src} alt="" aria-hidden="true" width={28} height={28} className="h-7 w-7 object-contain" />
            })}
        </span>
    )
}

const formatDate = (dateStr?: string | null) => {
    if (!dateStr) return "—"
    const d = new Date(dateStr)
    if (isNaN(d.getTime())) return "—"
    return d.toLocaleDateString(intlLocale(), { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
}

function LoadGamePageInner() {
    const router = useRouter()
    const { listSaves, switchSave, deleteSaveInSlot, saveId: currentActiveId, careerLoaded, lastLoadError, attemptSaveRecovery, clearLoadError } = useGameStore(useShallow(state => ({
        listSaves: state.listSaves,
        switchSave: state.switchSave,
        deleteSaveInSlot: state.deleteSaveInSlot,
        saveId: state.saveId,
        // START-15: a save that failed to load keeps its id but is not loaded.
        careerLoaded: state.isInitialized && !!state.playerTeamId,
        lastLoadError: state.lastLoadError,
        attemptSaveRecovery: state.attemptSaveRecovery,
        clearLoadError: state.clearLoadError,
    })))
    const { autoSave, autoSaveInterval } = useSettingsStore(useShallow(s => ({ autoSave: s.autoSave, autoSaveInterval: s.autoSaveInterval })))
    const [slots, setSlots] = useState<SaveSlotMetadata[]>([])
    const [isLoading, setIsLoading] = useState(true)
    const [loadingSlotId, setLoadingSlotId] = useState<string | null>(null)
    const [recoveringSlotId, setRecoveringSlotId] = useState<string | null>(null)
    const [deleteTarget, setDeleteTarget] = useState<string | null>(null)
    const [isDeleting, setIsDeleting] = useState(false)
    // START-36: a save whose recovery found no backup can only fail again.
    // START-58: kept for the session, so leaving the page does not offer it again.
    const [noBackupIds, setNoBackupIds] = useState<ReadonlySet<string>>(new Set())
    useEffect(() => { setNoBackupIds(readNoBackupIds()) }, [])

    // useCallback keeps the effect dep stable.
    const refreshSlots = useCallback(async () => {
        setIsLoading(true)
        try {
            setSlots(await listSaves())
        } catch (error) {
            debug.error("Failed to load saves:", error)
            setSlots([])
        } finally {
            setIsLoading(false)
        }
    }, [listSaves])

    useEffect(() => {
        void refreshSlots()
    }, [refreshSlots])

    const handleLoad = async (id: string, cloudChoice?: "local" | "cloud") => {
        setLoadingSlotId(id)
        clearLoadError()
        try {
            const success = await switchSave(id, cloudChoice)
            if (success) {
                try {
                    router.push("/") // Go to dashboard
                } catch (err) {
                    debug.error("Navigation failed:", err)
                }
            }
            // On failure, lastLoadError is set by the store with errorCode + message.
        } finally {
            setLoadingSlotId(null)
        }
    }

    const handleRecover = async (id: string) => {
        setRecoveringSlotId(id)
        try {
            if (await attemptSaveRecovery(id)) router.push("/")
            else if (useGameStore.getState().lastLoadError?.errorCode === "RECOVERY_FAILED") {
                const next = new Set(noBackupIds).add(id)
                setNoBackupIds(next)
                try { sessionStorage.setItem(NO_BACKUP_KEY, JSON.stringify([...next])) } catch { /* the hint is optional */ }
            }
        } finally {
            setRecoveringSlotId(null)
        }
    }

    const handleDelete = async (id: string) => {
        if (isDeleting) return
        setIsDeleting(true)
        clearLoadError()
        try {
            await deleteSaveInSlot(id)
            await refreshSlots()
        } catch (error) {
            debug.error("Failed to delete save:", error)
        } finally {
            setIsDeleting(false)
            setDeleteTarget(null)
        }
    }

    const careers = slots.filter(s => !s.isEmpty && s.saveId)
    // START-20: the confirmation names the career it deletes.
    const deleteSlot = deleteTarget ? careers.find(s => s.saveId === deleteTarget) : undefined
    const deleteName = deleteSlot
        ? (deleteSlot.teamName && deleteSlot.saveName && deleteSlot.teamName !== deleteSlot.saveName ? `${deleteSlot.teamName} (${deleteSlot.saveName})` : deleteSlot.teamName || deleteSlot.saveName || t("lg.unnamed"))
        : ""

    const renderError = (slot: SaveSlotMetadata) => {
        if (!lastLoadError || lastLoadError.saveId !== slot.saveId) return null
        const code = lastLoadError.errorCode
        const isNewerVersion = code === "NEWER_VERSION"
        const isCorrupted = code === "CORRUPTED" || code === "INTEGRITY_FAILED"
        const isCloudConflict = code === "CLOUD_CONFLICT"
        const recoveryFailed = code === "RECOVERY_FAILED"
        // START-58: a corrupted save with no backup left gets Delete, not a Recover that can only fail.
        const noRecovery = !!slot.noBackup || (!!slot.saveId && noBackupIds.has(slot.saveId))
        const heading = isCloudConflict ? t("lg.err.cloud") : isNewerVersion
            ? t("lg.err.newer")
            : recoveryFailed ? t("lg.err.noBackup")
            : isCorrupted ? t("lg.err.corrupt") : t("lg.err.failed")
        const body = isNewerVersion
            ? t("lg.err.newerBody")
            : isCorrupted
                ? t("lg.err.corruptBody", { message: lastLoadError.message })
                : lastLoadError.message
        return (
            <tr className="border-b border-line bg-negative/5">
                <td colSpan={7} className="px-4 py-3">
                    <div className="flex flex-wrap items-start justify-between gap-4">
                        <div className="flex min-w-0 items-start gap-2">
                            <AlertCircle size={16} className="mt-0.5 shrink-0 text-negative" />
                            <div className="min-w-0">
                                <p className="text-sm font-semibold text-ink-1">{heading}</p>
                                <p className="text-xs text-ink-2">{body}</p>
                                {isNewerVersion && <p className="mt-1 font-mono text-xs text-ink-3">{lastLoadError.message}</p>}
                            </div>
                        </div>
                        <div className="flex shrink-0 gap-2">
                            {isNewerVersion ? (
                                <>
                                    <Button size="sm" variant="ghost" onClick={async () => {
                                        try {
                                            await navigator.clipboard.writeText(`Save: ${slot.saveId}\nError: ${lastLoadError.message}\nApp: ${typeof navigator !== "undefined" ? navigator.userAgent : "unknown"}`)
                                        } catch { /* clipboard may be denied */ }
                                        clearLoadError()
                                    }}>{t("lg.copyDetails")}</Button>
                                    <Button size="sm" variant="outline" onClick={clearLoadError}>{t("lg.skip")}</Button>
                                </>
                            ) : isCloudConflict ? (
                                <>
                                    <Button size="sm" variant="outline" disabled={loadingSlotId === slot.saveId} onClick={() => slot.saveId && handleLoad(slot.saveId, "local")}>{t("lg.usePc")}</Button>
                                    <Button size="sm" variant="outline" disabled={loadingSlotId === slot.saveId} onClick={() => slot.saveId && handleLoad(slot.saveId, "cloud")}>{t("lg.useCloud")}</Button>
                                    <Button size="sm" variant="ghost" onClick={clearLoadError}>{t("ng.cancel")}</Button>
                                </>
                            ) : recoveryFailed || (isCorrupted && noRecovery) ? (
                                <>
                                    <Button size="sm" variant="outline" className="text-negative!" disabled={isDeleting} onClick={() => slot.saveId && setDeleteTarget(slot.saveId)}>{t("lg.deleteSave")}</Button>
                                    <Button size="sm" variant="ghost" onClick={clearLoadError}>{t("lg.dismiss")}</Button>
                                </>
                            ) : isCorrupted ? (
                                <>
                                    <Button size="sm" variant="outline" disabled={recoveringSlotId === slot.saveId} onClick={() => slot.saveId && handleRecover(slot.saveId)}>
                                        {recoveringSlotId === slot.saveId ? t("lg.recovering") : t("lg.recoverBackup")}
                                    </Button>
                                    <Button size="sm" variant="ghost" onClick={clearLoadError}>{t("lg.skip")}</Button>
                                </>
                            ) : (
                                <>
                                    <Button size="sm" variant="outline" onClick={() => slot.saveId && handleLoad(slot.saveId)}>{t("ng.retry")}</Button>
                                    <Button size="sm" variant="ghost" onClick={clearLoadError}>{t("lg.dismiss")}</Button>
                                </>
                            )}
                        </div>
                    </div>
                </td>
            </tr>
        )
    }

    return (
        <div className="mx-auto max-w-[1280px] space-y-5 pb-16">
            <ScreenHeader
                eyebrow={t("lg.eyebrow")}
                title={t("lg.title")}
                subtitle={`${isLoading ? "" : `${tn("lg.careers", careers.filter(s => !s.draftCup).length)} `}${autoSave ? t("lg.autoOn", { n: autoSaveInterval }) : t("lg.autoOff")} ${t("lg.backups")}`}
                aside={
                    <>
                        <Button asChild variant="ghost"><Link href="/main-menu">{t("ng.mainMenu")}</Link></Button>
                        <Button asChild variant="outline"><Link href="/new-game">{t("ng.step1.title")}</Link></Button>
                    </>
                }
            />

            <Panel padded={false} className="overflow-hidden">
                {isLoading ? (
                    <p className="flex items-center gap-2 px-4 py-6 text-sm text-ink-3" role="status"><Loader2 size={15} className="animate-spin" /> {t("lg.loadingSaves")}</p>
                ) : careers.length === 0 ? (
                    <div className="flex items-center justify-between gap-4 px-4 py-5">
                        <p className="text-sm text-ink-3">{t("lg.none")}</p>
                        <Button asChild variant="outline" size="sm"><Link href="/new-game">{t("lg.startCareer")}</Link></Button>
                    </div>
                ) : (
                    <table data-slot="table" className="w-full border-collapse text-left">
                        <thead data-slot="table-header">
                            <tr className="border-b border-line">
                                <th data-slot="table-head" className="pl-4">{t("lg.col.career")}</th>
                                <th data-slot="table-head" className="px-3">{t("lg.col.progress")}</th>
                                <th data-slot="table-head" className="px-3 text-right">{t("lg.col.record")}</th>
                                <th data-slot="table-head" className="px-3 text-right">{t("lg.col.titles")}</th>
                                <th data-slot="table-head" className="px-3 text-right">{t("common.funds")}</th>
                                {/* SMOKEC-02: below 1280 the save date folds under the progress, so the Load button stays on screen at 1024. */}
                                <th data-slot="table-head" className="hidden px-3 xl:table-cell">{t("lg.col.lastSaved")}</th>
                                <th data-slot="table-head" className="pr-4"><span className="sr-only">{t("lg.col.actions")}</span></th>
                            </tr>
                        </thead>
                        <tbody>
                            {careers.map(slot => {
                                const isActive = careerLoaded && !!currentActiveId && slot.saveId === currentActiveId
                                const corrupted = !!slot.isCorrupted
                                const busy = loadingSlotId === slot.saveId
                                return (
                                    <React.Fragment key={slot.saveId}>
                                        <tr data-slot="table-row" data-state={isActive ? "selected" : undefined} className="h-16 border-b border-line">
                                            <td className="py-2 pl-4 pr-3">
                                                <div className="flex min-w-0 items-center gap-3">
                                                    <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md border border-line bg-raised">
                                                        {slot.betweenClubs
                                                            ? <Briefcase size={18} className="text-ink-3" aria-hidden="true" />
                                                            : slot.teamName && !corrupted
                                                            ? <TeamLogoImage src={slot.teamLogo} team={slot.teamPreview} alt={slot.teamName} size={34} />
                                                            : <AlertCircle size={18} className={corrupted ? "text-negative" : "text-ink-3"} />}
                                                    </span>
                                                    <div className="min-w-0">
                                                        <h3 className="truncate text-[15px] font-semibold text-ink-1">{slot.teamName || slot.saveName || t("lg.unnamed")}</h3>
                                                        <p className="truncate text-xs text-ink-3">
                                                            {corrupted ? t("lg.unreadable") : slot.draftCup ? draftCupSlotLabel(slot.draftCup) : slot.pro ? `${t("ng.path.pro")} · ${slot.pro}` : slot.saveName || "—"}
                                                            {!corrupted && difficultyLabel(slot.difficulty) && <> · {difficultyLabel(slot.difficulty)}</>}
                                                            {isActive && <span className="ml-2 font-semibold text-gold">{t("lg.loaded")}</span>}
                                                            {slot.sandbox && <span className="ml-2 rounded-sm bg-caution/15 px-1.5 py-0.5 text-[11px] font-semibold text-caution" title={t("lg.sandboxTip")}>{t("ng.sandbox")}</span>}
                                                            {slot.saveId?.startsWith("imported_") && <span className="ml-2 rounded-sm bg-raised px-1.5 py-0.5 text-[11px] font-semibold text-ink-2">{t("lg.imported")}</span>}
                                                        </p>
                                                    </div>
                                                </div>
                                            </td>
                                            <td className="px-3 text-sm text-ink-2">
                                                {slot.draftCup ? draftCupProgress(slot.draftCup) : slot.currentWeek ? seasonWeek(slot.currentWeek) : "—"}
                                                <span className="block text-xs text-ink-3 xl:hidden">{formatDate(slot.updatedAt)}</span>
                                            </td>
                                            <td className="px-3 text-right text-sm tabular-nums text-ink-2">{slot.stats ? `${slot.stats.wins}–${slot.stats.losses}` : "—"}</td>
                                            <td className="px-3">
                                                <div className="flex items-center justify-end gap-2">
                                                    <RecentTitles trophies={slot.trophies} />
                                                    <span className="text-sm tabular-nums text-ink-2">{slot.stats ? slot.stats.tournamentsWon : "—"}</span>
                                                </div>
                                            </td>
                                            <td className="px-3 text-right text-sm tabular-nums text-ink-2">{slot.budget !== undefined && !slot.draftCup && !slot.pro ? formatCurrency(slot.budget) : "—"}</td>
                                            <td className="hidden px-3 text-sm text-ink-3 xl:table-cell">{formatDate(slot.updatedAt)}</td>
                                            <td className="w-44 pr-4">
                                                <div className="flex items-center justify-end gap-1.5">
                                                    {corrupted ? (
                                                        !slot.noBackup && !(slot.saveId && noBackupIds.has(slot.saveId)) && (
                                                            <Button size="sm" variant="outline" disabled={recoveringSlotId === slot.saveId} onClick={() => slot.saveId && handleRecover(slot.saveId)}>
                                                                {recoveringSlotId === slot.saveId ? t("lg.recovering") : t("lg.recover")}
                                                            </Button>
                                                        )
                                                    ) : (
                                                        <Button size="sm" variant="outline" disabled={!!loadingSlotId} onClick={() => slot.saveId && handleLoad(slot.saveId)} aria-busy={busy || undefined}>
                                                            {busy ? <><Loader2 size={13} className="animate-spin" /> {t("lg.loading")}</> : isActive ? t("lg.reload") : t("lg.load")}
                                                        </Button>
                                                    )}
                                                    <Button
                                                        size="icon-sm"
                                                        variant="ghost"
                                                        aria-label={t("lg.deleteAria", { name: slot.teamName || slot.saveName || t("lg.careerWord") })}
                                                        disabled={isDeleting || !!loadingSlotId}
                                                        onClick={() => slot.saveId && setDeleteTarget(slot.saveId)}
                                                    >
                                                        <Trash2 size={15} />
                                                    </Button>
                                                </div>
                                            </td>
                                        </tr>
                                        {renderError(slot)}
                                    </React.Fragment>
                                )
                            })}
                        </tbody>
                    </table>
                )}
            </Panel>

            <AlertDialog open={!!deleteTarget} onOpenChange={(open) => { if (!open) setDeleteTarget(null) }}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>{deleteName ? t("lg.delete.titleNamed", { name: deleteName }) : t("lg.delete.title")}</AlertDialogTitle>
                        <AlertDialogDescription>
                            {t("lg.delete.body")}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel disabled={isDeleting}>{t("ng.cancel")}</AlertDialogCancel>
                        <AlertDialogAction
                            disabled={isDeleting}
                            onClick={() => deleteTarget && handleDelete(deleteTarget)}
                            className="bg-negative text-ink hover:bg-negative/90"
                        >
                            {isDeleting ? t("lg.deleting") : t("lg.delete")}
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </div>
    )
}
