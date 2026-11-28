"use client"

import { useCallback, useEffect, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useGameStore } from "@/store/game-store"
import { useShallow } from "zustand/react/shallow"
import type { SaveSlotMetadata } from "@/engine"
import { Briefcase, Loader2, Play } from "lucide-react"
import { Button } from "@/components/ui/button"
import { TeamLogoImage } from "@/components/ui/asset-images"
import { pendingSettingsReopen, SettingsModal } from "@/components/settings/SettingsModal"
import { Logotype } from "@/components/brand/Logotype"
import { TitleHero } from "@/components/brand/TitleHero"
import { t, tn } from "@/lib/i18n"
import { useLocale } from "@/lib/use-locale"
import { DEMO_LAST_WEEK, FULL_GAME_STORE_URL, IS_DEMO } from "@/lib/edition"
import { DISCORD_INVITE_URL, hasCommunityDiscord } from "@/lib/community"
import { weeklyChallenge } from "@/engine/weekly-challenge"
import { weeklyBest } from "@/lib/weekly-runs"
import { weeklyRuleName } from "@/lib/weekly-text"

/** Weekly Challenge menu hint: this week's rule and the best run on this device (read after mount: device storage). */
function useWeeklyHint(): string | undefined {
    const [hint, setHint] = useState<string>()
    useEffect(() => {
        const challenge = weeklyChallenge()
        const best = weeklyBest(challenge.key)
        const rule = weeklyRuleName(challenge.rule)
        setHint(best ? t("menu.weeklyBest", { rule, score: best.score }) : rule)
    }, [])
    return hint
}

/** "Season 2 · Week 14" from an absolute career week. */
function seasonWeekLabel(week: number | null | undefined): string {
    const w = Math.max(1, week || 1)
    return t("lg.seasonWeek", { season: Math.ceil(w / 52), week: ((w - 1) % 52) + 1 })
}

type MenuItemProps = {
    label: string
    hint?: string
    onClick?: () => void
    href?: string
    /** Opens in the OS browser (Steam store) instead of routing in the app. */
    external?: boolean
    disabled?: boolean
}

/** A secondary main-menu entry: display type, quiet until hovered or focused (gold edge marks it). */
function MenuItem({ label, hint, onClick, href, external, disabled }: MenuItemProps) {
    const inner = (
        <>
            <span className="shrink-0 font-display text-[26px] font-semibold uppercase leading-none tracking-[0.02em]">{label}</span>
            {/* WEEKLY-05 / START-79 / I18N-03 (audit 28): a long hint wraps to two lines inside the row, never past it. */}
            {hint && <span title={hint} className="ml-auto line-clamp-2 min-w-0 whitespace-normal text-right text-xs font-medium normal-case leading-tight tracking-normal text-ink-3">{hint}</span>}
        </>
    )
    // START-75 (audit 28): shorter rows in a short window, so Settings, Quit and the footer fit at 1024x640.
    const className = "relative h-14 w-full justify-start gap-3 px-4 [@media(max-height:760px)]:h-12 before:absolute before:inset-y-3 before:left-0 before:w-0.5 before:rounded-full before:bg-gold before:opacity-0 before:transition-opacity hover:bg-raised/80 hover:before:opacity-100 focus-visible:before:opacity-100"
    if (href && external) {
        return <Button asChild variant="ghost" className={className}><a href={href} target="_blank" rel="noreferrer">{inner}</a></Button>
    }
    if (href) {
        return <Button asChild variant="ghost" className={className}><Link href={href}>{inner}</Link></Button>
    }
    return <Button variant="ghost" className={className} onClick={onClick} disabled={disabled}>{inner}</Button>
}

export default function MainMenuPage() {
    useLocale() // re-render on a language change
    const weeklyHint = useWeeklyHint()
    const router = useRouter()
    const { listSaves, switchSave, isLoading } = useGameStore(useShallow(state => ({
        listSaves: state.listSaves,
        switchSave: state.switchSave,
        isLoading: state.isLoading,
    })))

    const [saves, setSaves] = useState<SaveSlotMetadata[]>([])
    const [savesLoaded, setSavesLoaded] = useState(false)
    const [isContinuing, setIsContinuing] = useState(false)
    // A language change remounts this page; reopen Settings if it was open (I18N-12).
    const [reopenTab] = useState(pendingSettingsReopen)
    const [isSettingsOpen, setIsSettingsOpen] = useState(reopenTab !== null)
    // Electron exposes a bridge; the browser build has no window to close.
    const [canQuit, setCanQuit] = useState(false)

    const loadSaves = useCallback(async () => {
        try {
            setSaves(await listSaves())
        } catch {
            setSaves([])
        } finally {
            setSavesLoaded(true)
        }
    }, [listSaves])

    useEffect(() => { void loadSaves() }, [loadSaves])
    useEffect(() => { setCanQuit(!!(window as typeof window & { electron?: unknown }).electron) }, [])

    // listSaves() is sorted newest first; corrupted and cloud-only slots go through Load.
    const careers = saves.filter(s => !s.isEmpty && s.saveId)
    // NEWPLAYER-01 (audit 28): a finished Draft Cup or Weekly Challenge run is a result to look at in
    // Load game, not something to continue: Continue opens the newest save that can still be played.
    const latest = careers.find(s => !s.isCorrupted && s.teamName && !s.draftCup?.finish)
    // The Load game hint counts careers, as it says; cup runs are listed there too but are not careers.
    const careerCount = careers.filter(s => !s.draftCup).length

    const handleContinue = async () => {
        if (!latest?.saveId || isContinuing) return
        setIsContinuing(true)
        try {
            // The career already in memory is newer than its file: resume it
            // instead of reloading from disk over this session's progress.
            const live = useGameStore.getState()
            if (live.saveId === latest.saveId && live.playerTeamId && live.isInitialized) {
                router.push("/")
                return
            }
            const ok = await switchSave(latest.saveId)
            // On failure the store records lastLoadError; the load screen explains it.
            router.push(ok ? "/" : "/load-game")
        } finally {
            setIsContinuing(false)
        }
    }

    // In Electron, closing the window runs the shell's save-and-confirm handshake.
    const handleQuit = () => window.close()

    return (
        <div className="relative flex min-h-dvh overflow-hidden bg-ink">
            {/* Project-made key art (public/key-art); the menu side stays near-solid ink. */}
            <TitleHero />

            <div className="relative z-10 flex min-h-dvh w-full max-w-[560px] flex-col px-16 py-14 animate-in fade-in duration-200 [@media(max-height:760px)]:py-6">
                <header>
                    <h1>
                        <Logotype size="hero" subtitle="FPS" label="Esports Manager: FPS" className="[@media(max-height:760px)]:h-[100px] [@media(max-height:760px)]:w-auto" />
                    </h1>
                    {IS_DEMO && (
                        <p className="mt-4 inline-flex items-center gap-2 rounded-full border border-gold/60 px-3 py-1 text-xs font-semibold text-ink-2">
                            <span className="font-bold uppercase tracking-[0.14em] text-gold">{t("menu.demo")}</span>
                            <span>{tn("menu.demoWeeks", DEMO_LAST_WEEK)}</span>
                        </p>
                    )}
                </header>

                <nav aria-label={t("menu.label")} className="mt-auto mb-auto w-full max-w-[400px] space-y-1.5 pt-16 [@media(max-height:760px)]:pt-4">
                    {!savesLoaded ? (
                        <div className="h-[76px] w-full animate-pulse rounded-md bg-panel" aria-hidden="true" />
                    ) : latest ? (
                        <Button
                            onClick={handleContinue}
                            disabled={isContinuing || isLoading}
                            className="mb-3 h-auto w-full justify-start gap-4 px-4 py-3.5 text-left"
                        >
                            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-md bg-gold-on">
                                {latest.betweenClubs
                                    ? <Briefcase size={22} className="text-gold" aria-hidden="true" />
                                    : <TeamLogoImage src={latest.teamLogo} team={latest.teamPreview} alt={latest.teamName || "Club"} size={38} className="size-[38px]" />}
                            </span>
                            <span className="min-w-0 flex-1">
                                <span className="block font-display text-[28px] font-bold uppercase leading-none tracking-[0.02em]">{t("menu.continue")}</span>
                                <span className="mt-1 block truncate text-[13px] font-semibold">
                                    {latest.pro ? `${latest.pro} · ` : ""}{latest.teamName} · {latest.draftCup ? (latest.draftCup.weekly ? t("menu.weekly") : t("menu.draftCup")) : seasonWeekLabel(latest.currentWeek)}
                                </span>
                            </span>
                            {isContinuing ? <Loader2 className="animate-spin" /> : <Play fill="currentColor" />}
                        </Button>
                    ) : (
                        <Button asChild className="mb-3 h-16 w-full justify-start px-4">
                            <Link href="/new-game">
                                <span className="font-display text-[28px] font-bold uppercase leading-none tracking-[0.02em]">{t("menu.newCareer")}</span>
                                <Play fill="currentColor" className="ml-auto" />
                            </Link>
                        </Button>
                    )}

                    {latest && <MenuItem label={t("menu.newCareer")} href="/new-game" />}
                    <MenuItem label={t("menu.weekly")} href="/new-game/weekly-challenge" hint={weeklyHint} />
                    <MenuItem label={t("menu.draftCup")} href="/new-game/draft-cup" hint={t("menu.shortRun")} />
                    <MenuItem
                        label={t("menu.loadGame")}
                        href="/load-game"
                        hint={savesLoaded ? (careerCount === 0 ? t("menu.noSaves") : tn("menu.saves", careerCount)) : undefined}
                    />
                    {IS_DEMO && <MenuItem label={t("menu.fullGame")} href={FULL_GAME_STORE_URL} external />}
                    <MenuItem label={t("menu.settings")} onClick={() => setIsSettingsOpen(true)} />
                    {canQuit && <MenuItem label={t("menu.quit")} onClick={handleQuit} />}
                </nav>

                <footer className="flex w-full max-w-[400px] items-center gap-3 border-t border-line pt-4 text-xs text-ink-3">
                    <span className="font-semibold uppercase tracking-[0.14em]">{t("menu.version")}</span>
                    <span className="tabular-nums text-ink-2">{process.env.NEXT_PUBLIC_GAME_VERSION || "1.0.0"}</span>
                    {hasCommunityDiscord() && (
                        <a href={DISCORD_INVITE_URL} target="_blank" rel="noreferrer" className="ml-auto rounded-sm font-semibold uppercase tracking-[0.14em] hover:text-ink-1 focus-visible:text-ink-1 focus-visible:outline-hidden">{t("menu.discord")}</a>
                    )}
                    <Link href="/credits" className={`${hasCommunityDiscord() ? "" : "ml-auto "}rounded-sm font-semibold uppercase tracking-[0.14em] hover:text-ink-1 focus-visible:text-ink-1 focus-visible:outline-hidden`}>{t("menu.credits")}</Link>
                </footer>
            </div>

            <SettingsModal isOpen={isSettingsOpen} onClose={() => setIsSettingsOpen(false)} initialTab={reopenTab ?? undefined} />
        </div>
    )
}
