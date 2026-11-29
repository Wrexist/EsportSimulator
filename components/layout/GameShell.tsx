"use client"

import { useRouteScroll } from "@/hooks/use-route-scroll"
import { routeAtmosphere } from "@/lib/ui-assets"
import { COLOR_VISION_MODES } from "@/lib/accessibility-preferences"
import { stopConfetti } from "@/lib/confetti-lazy"
import { TopBar } from "./TopBar"
import { ErrorBoundary } from "./ErrorBoundary"

import { usePathname, useRouter } from "next/navigation"
import { useGameStore } from "@/store/game-store"
import { DismissalJobMarket } from "@/components/career/DismissalJobMarket"
import { DraftCupResult } from "@/components/draft-cup/DraftCupResult"
import { draftCupOutcome } from "@/engine/draft-cup"
import { DemoEnd, DemoWeeksPill } from "@/components/demo/DemoEnd"
import { IS_DEMO, demoWeekCapReached, demoWeeksLeft } from "@/lib/edition"
import { demoTourStopForPath } from "@/lib/demo-tour"
import Link from "next/link"
import { useSettingsStore } from "@/lib/settings-store"
import { Suspense, useEffect, useRef, useState, useCallback } from "react"
import { useShallow } from "zustand/react/shallow"
import type { ExitDialogVariant } from "./ExitConfirmDialog"
import dynamic from "next/dynamic"
import { soundManager } from "@/lib/sound-manager"
import { routeMusicScene } from "@/lib/route-audio"
import { debouncedStorage } from "@/engine/storage-adapter"
import { INBOX_OPEN_KEY, INBOX_TOGGLE_KEY, NUMBER_KEY_ROUTES, isSpaceOwnedByFocus } from "@/lib/keyboard-shortcuts"
import { InboxUrlBridge } from "@/components/inbox/InboxUrlBridge"
import { useInboxDrawer } from "@/components/inbox/inbox-drawer-store"
import { logger } from "@/lib/logger"
import { MotionConfig } from "framer-motion"
import { useAppReducedMotion } from "@/lib/reduced-motion"
import { createSessionPersistence } from "@/lib/session-persistence"
import { hasUnsavedChanges } from "@/lib/unsaved-changes"
import { createSaveSoon } from "@/lib/save-soon"
import { waitForPendingGameSave } from "@/store/game-store"
import { useMomentPending } from "@/components/moments/moment-state"
import { useLocale, useUiLanguageSync } from "@/lib/use-locale"
import { isDevToolsEnabled } from "@/lib/runtime-flags"
import { t } from "@/lib/i18n"
import { escapeGoesBack, requiresCareer } from "@/lib/career-routes"
import { isProHiddenPath } from "@/lib/navigation"
import { windowModeForFullscreen } from "@/lib/window-mode"
import { applyUiScale, effectiveUiScale, stableBaseViewportSize } from "@/lib/ui-scale"

const ExitConfirmDialog = dynamic(() => import("./ExitConfirmDialog").then(mod => mod.ExitConfirmDialog), { ssr: false })
const MatchNavigationGuard = dynamic(() => import("./MatchNavigationGuard").then(mod => mod.MatchNavigationGuard), { ssr: false })
const MomentHost = dynamic(() => import("../moments/MomentHost").then(mod => mod.MomentHost), { ssr: false })
const ToastNotifications = dynamic(() => import("../ui/ToastNotifications").then(mod => mod.ToastNotifications), { ssr: false })
const ReviewAsk = dynamic(() => import("../celebration/ReviewAsk").then(mod => mod.ReviewAsk), { ssr: false })
const LegendPickModal = dynamic(() => import("../celebration/LegendPickModal").then(mod => mod.LegendPickModal), { ssr: false })
const BugReportButton = dynamic(() => import("../ui/BugReportButton").then(mod => mod.BugReportButton), { ssr: false })
const DevTools = dynamic(() => import("../debug/DevTools").then(mod => mod.DevTools), { ssr: false })
const WeekProcessingOverlay = dynamic(() => import("../ui/WeekProcessingOverlay").then(mod => mod.WeekProcessingOverlay), { ssr: false })
const KeyboardShortcutsModal = dynamic(() => import("../ui/KeyboardShortcutsModal").then(mod => mod.KeyboardShortcutsModal), { ssr: false })
// Mounted globally (was previously only on /desktop) so onboarding fires
// regardless of which page the player lands on after a new game.
const TutorialOverlay = dynamic(() => import("../ui/TutorialOverlay").then(mod => mod.TutorialOverlay), { ssr: false })
const InboxDrawer = dynamic(() => import("../inbox/InboxDrawer").then(mod => mod.InboxDrawer), { ssr: false })

const LIVE_MATCH_PATH = /^\/match\/[^/]+\/live\/?$/
function isLiveMatchPath(path: string | null | undefined): boolean {
    return !!path && LIVE_MATCH_PATH.test(path)
}

/** Screens open while between clubs: the job market, the wider world and settings. */
const BETWEEN_CLUBS_ROUTES = ["/team/", "/rankings", "/league", "/hall-of-fame", "/settings", "/credits", "/load-game", "/main-menu", "/new-game", "/map-editor", "/dev"]
function isBetweenClubsRoute(pathname: string | null): boolean {
    if (!pathname || pathname === "/") return true
    return BETWEEN_CLUBS_ROUTES.some(r => r.endsWith("/") ? pathname.startsWith(r) : pathname === r || pathname.startsWith(`${r}/`))
}

/**
 * G7: club-running screens a Draft Cup side has no use for (no market, staff, money or facilities).
 * SMOKEB-04: also the league, rankings and hall of fame, whose tabs the run hides (lib/navigation.ts).
 */
const DRAFT_CUP_BLOCKED = ["/transfers", "/academy", "/sponsorships", "/finances", "/scouting", "/staff", "/basecamp", "/equipment", "/league", "/rankings", "/hall-of-fame"]
/** Screens still open once a Draft Cup run is over: its match reports, the trophy room and the cup's bracket (MODES-08, audit 17), and the menus. */
const DRAFT_CUP_OVER_ROUTES = ["/match/", "/trophies", "/tournaments/", "/settings", "/credits", "/load-game", "/main-menu", "/new-game", "/map-editor", "/dev"]
/** Screens still open once a demo career has played its last week: only the menus. */
const DEMO_OVER_ROUTES = ["/settings", "/credits", "/load-game", "/main-menu", "/new-game"]
const routeIn = (pathname: string | null, routes: string[]) =>
    !!pathname && routes.some(r => r.endsWith("/") ? pathname.startsWith(r) : pathname === r || pathname.startsWith(`${r}/`))

/** MODES-01: a club-running screen opened by URL or link in a pro career. */
function ProBlocked() {
    return (
        <div className="mx-auto mt-10 max-w-md rounded-lg border border-line bg-panel p-6 text-center">
            <h1 className="font-display text-2xl font-bold uppercase text-ink-1">{t("shell.proBlocked")}</h1>
            <p className="mt-2 text-sm text-ink-2">{t("shell.proBlockedBody")}</p>
            <Link href="/" className="mt-4 inline-block text-sm font-semibold text-gold hover:underline">{t("shell.backHome")}</Link>
        </div>
    )
}

function DraftCupBlocked() {
    return (
        <div className="mx-auto mt-10 max-w-md rounded-lg border border-line bg-panel p-6 text-center">
            <h1 className="font-display text-2xl font-bold uppercase text-ink-1">{t("shell.dcBlocked")}</h1>
            <p className="mt-2 text-sm text-ink-2">{t("shell.dcBlockedBody")}</p>
            <Link href="/" className="mt-4 inline-block text-sm font-semibold text-gold hover:underline">{t("shell.backHome")}</Link>
        </div>
    )
}

export function GameShell({ children }: { children: React.ReactNode }) {
    const pathname = usePathname()
    const { theme, pendingLegendPick, selectLegend, initAchievements, showBugReportButton } = useGameStore(useShallow(state => ({
        theme: state.theme,
        pendingLegendPick: state.pendingLegendPick,
        selectLegend: state.selectLegend,
        initAchievements: state.initAchievements,
        showBugReportButton: state.showBugReportButton,
    })))

    // Full-screen moments (titles, tier moves, signings, welcome) come first;
    // the legend pick of a major opens after its title moment.
    const momentPending = useMomentPending()
    // A blocking screen (title moment, legend pick) must stay on top; the
    // inbox drawer's layer is above it, so the drawer closes and stays shut
    // until the screen is answered (COMP-24).
    const blockingScreen = momentPending || !!pendingLegendPick
    useEffect(() => { if (blockingScreen) useInboxDrawer.getState().close() }, [blockingScreen])

    // The chosen language: its file loads, then everything below re-renders in it.
    useUiLanguageSync(useSettingsStore(state => state.language))
    const locale = useLocale()

    // Keyboard shortcuts modal state
    const [shortcutsOpen, setShortcutsOpen] = useState(false)

    // Exit confirmation dialog state
    const [exitDialog, setExitDialog] = useState<{ open: boolean; variant: ExitDialogVariant } | null>(null)
    const exitResolverRef = useRef<((confirmed: boolean) => void) | null>(null)

    const showExitConfirmRef = useRef<((variant: ExitDialogVariant) => Promise<boolean>) | undefined>(undefined)
    showExitConfirmRef.current = (variant: ExitDialogVariant): Promise<boolean> => {
        return new Promise<boolean>((resolve) => {
            exitResolverRef.current = resolve
            setExitDialog({ open: true, variant })
        })
    }

    // Auto-save off: the unsaved dialog resolves with the player's pick.
    const unsavedResolverRef = useRef<((choice: "save" | "discard" | "stay") => void) | null>(null)
    const chooseUnsavedRef = useRef<() => Promise<"save" | "discard" | "stay">>(() => Promise.resolve("stay"))
    chooseUnsavedRef.current = () => new Promise(resolve => {
        unsavedResolverRef.current = resolve
        setExitDialog({ open: true, variant: "unsaved" })
    })
    const resolveUnsaved = useCallback((choice: "save" | "discard" | "stay") => {
        unsavedResolverRef.current?.(choice)
        unsavedResolverRef.current = null
        setExitDialog(null)
    }, [])

    const handleExitConfirm = useCallback(() => {
        exitResolverRef.current?.(true)
        exitResolverRef.current = null
        setExitDialog(null)
    }, [])

    const handleExitCancel = useCallback(() => {
        exitResolverRef.current?.(false)
        exitResolverRef.current = null
        setExitDialog(null)
    }, [])

    const reducedMotion = useSettingsStore(state => state.reducedMotion)
    const soundEnabled = useSettingsStore(state => state.soundEnabled)
    const motionReduced = useAppReducedMotion()
    const preferencesHydrated = useGameStore(state => state._hasHydrated)

    useEffect(() => {
        try { useSettingsStore.getState().adoptLegacyColorVision(localStorage.getItem("colorblind-mode")) } catch { /* denied storage keeps defaults */ }
        const media = window.matchMedia("(prefers-reduced-motion: reduce)")
        const applyPreferences = () => {
            const settings = useSettingsStore.getState()
            soundManager.setMasterVolume(settings.masterVolume)
            soundManager.setMusicVolume(settings.musicVolume)
            soundManager.setSfxVolume(settings.sfxVolume)
            soundManager.setUiSounds(settings.uiSounds)
            soundManager.setHoverSounds(settings.hoverSounds)
            soundManager.setMuteWhenUnfocused(settings.muteWhenUnfocused)
            document.documentElement.classList.toggle("reduce-motion", settings.reducedMotion || media.matches)
            if (settings.reducedMotion || media.matches) stopConfetti()
            document.documentElement.classList.remove(...COLOR_VISION_MODES.filter(mode => mode !== "off"))
            if (settings.colorVisionMode !== "off") document.documentElement.classList.add(settings.colorVisionMode)
            applyUiScale(effectiveUiScale(settings, stableBaseViewportSize()))
        }
        // The automatic UI scale follows the window size until the player picks one;
        // a picked scale is capped to what fits the window (CROSSCUT-14), so it follows too.
        const applyScaleOnResize = () => {
            applyUiScale(effectiveUiScale(useSettingsStore.getState(), stableBaseViewportSize()))
        }
        applyPreferences()
        const unsubscribe = useSettingsStore.subscribe(applyPreferences)
        media.addEventListener("change", applyPreferences)
        window.addEventListener("resize", applyScaleOnResize)
        return () => { unsubscribe(); media.removeEventListener("change", applyPreferences); window.removeEventListener("resize", applyScaleOnResize) }
    }, [])

    useEffect(() => {
        document.documentElement.classList.add("dark")
        document.documentElement.classList.toggle("onyx", theme === "onyx")
    }, [theme])

    useEffect(() => { initAchievements() }, [initAchievements])

    useEffect(() => {
        const runtimeWindow = window as typeof window & {
            __esimWindowFocused?: boolean
            electron?: {
                onAppClose: (callback: () => void) => (() => void) | void
                acknowledgeAppClose?: () => Promise<boolean>
                confirmAppClose: () => Promise<boolean> | void
                cancelAppClose?: () => Promise<boolean> | void
            }
        }
        const electronBridge = runtimeWindow.electron
        let disposed = false
        const persistence = createSessionPersistence({
            getState: useGameStore.getState,
            getSettings: useSettingsStore.getState,
            flush: async () => { await debouncedStorage.flush(); await waitForPendingGameSave() },
            confirm: variant => showExitConfirmRef.current?.(variant) ?? Promise.resolve(false),
            showSaving: saving => setExitDialog(saving ? { open: true, variant: "saving" } : null),
            onError: error => logger.error("[GameShell] Save/close failed", error),
            hasUnsavedChanges: () => hasUnsavedChanges(useGameStore.getState()),
            chooseUnsaved: () => chooseUnsavedRef.current(),
        })
        const unsubscribeClose = electronBridge?.onAppClose(async () => {
            // Acknowledge receipt before awaiting a save or the player's choice.
            // Electron's watchdog only covers an unresponsive close handler.
            try { await electronBridge.acknowledgeAppClose?.() }
            catch (error) { logger.warn("[GameShell] Close acknowledgement failed", error) }
            const allowClose = await persistence.requestClose()
            if (disposed) return
            if (allowClose) await electronBridge.confirmAppClose()
            else await electronBridge.cancelAppClose?.()
        })
        // Browser tab: a save started on unload never finishes (the leave
        // prompt blocks the page, then the reload tears it down), so with
        // auto-save on each career change is written a moment after it
        // happens. The desktop app saves through its close path above.
        const saveSoon = electronBridge ? null : createSaveSoon({
            subscribe: listener => useGameStore.subscribe(listener),
            getState: useGameStore.getState,
            enabled: () => useSettingsStore.getState().autoSave && !isLiveMatchPath(window.location.pathname),
            hasUnsavedChanges,
            save: () => useGameStore.getState().saveGame(),
        })
        const handleBeforeUnload = (event: BeforeUnloadEvent) => {
            if (electronBridge) return
            const state = useGameStore.getState()
            if (!hasUnsavedChanges(state)) return
            // Progress not on disk yet (auto-save off, or a write still in
            // flight): the browser's own leave prompt is the only warning a
            // tab close can show. Staying lets a running save finish.
            if (useSettingsStore.getState().autoSave && !state.isLoading) void state.saveGame().catch(() => {})
            event.preventDefault()
            event.returnValue = ""
        }
        const handleVisibilityChange = () => {
            runtimeWindow.__esimWindowFocused = !document.hidden
            // Audio follows focus too ("mute when window unfocused" decides whether that silences it).
            soundManager.setForeground(!document.hidden && (typeof document.hasFocus !== "function" || document.hasFocus()))
        }
        window.addEventListener("beforeunload", handleBeforeUnload)
        document.addEventListener("visibilitychange", handleVisibilityChange)
        window.addEventListener("focus", handleVisibilityChange)
        window.addEventListener("blur", handleVisibilityChange)
        handleVisibilityChange()
        return () => {
            disposed = true
            persistence.dispose()
            saveSoon?.dispose()
            unsubscribeClose?.()
            exitResolverRef.current?.(false)
            exitResolverRef.current = null
            unsavedResolverRef.current?.("stay")
            unsavedResolverRef.current = null
            window.removeEventListener("beforeunload", handleBeforeUnload)
            document.removeEventListener("visibilitychange", handleVisibilityChange)
            window.removeEventListener("focus", handleVisibilityChange)
            window.removeEventListener("blur", handleVisibilityChange)
        }
    }, [])

    const inCareer = useGameStore(state => !!state.saveId && !!state.playerTeamId)
    // Between clubs (sacked, club folded, or a career started without a club)
    // there is no club to run: management screens show the job market.
    const betweenClubs = useGameStore(state => inCareer && !!state.gameOverReason)
    const draftCupStage = useGameStore(state => !inCareer || !state.draftCup ? null : draftCupOutcome(state as never) ? "over" : "running")
    const demoOver = useGameStore(state => inCareer && demoWeekCapReached(state))
    const proActive = useGameStore(state => inCareer && !!state.proCareer && state.proCareer.retiredWeek == null)
    const demoWeeks = useGameStore(state => IS_DEMO && inCareer && !state.draftCup ? demoWeeksLeft(state.currentWeek) : 0)
    const markDemoTourVisited = useSettingsStore(state => state.markDemoTourVisited)
    useEffect(() => {
        const stop = IS_DEMO ? demoTourStopForPath(pathname) : null
        if (stop) markDemoTourVisited(stop)
    }, [pathname, markDemoTourVisited])
    const musicScene = routeMusicScene(pathname, inCareer)
    useEffect(() => {
        soundManager.setQuietScene(musicScene === "silent")
        soundManager.setEnabled(preferencesHydrated && soundEnabled)
        if (musicScene === "silent") soundManager.stopMusic()
        else soundManager.startMusic(musicScene)
    }, [musicScene, soundEnabled, preferencesHydrated])
    useEffect(() => () => soundManager.stopMusic(), [])

    const isNewGame = pathname === "/new-game" || pathname?.startsWith("/new-game/")
    const isMainMenu = pathname === "/main-menu"
    // Map Studio draws its own chrome, but only where it exists: with dev tools
    // off it is a 404, which renders inside the shell like every other
    // unknown route (CROSSCUT-10).
    const isMapEditor = isDevToolsEnabled() && (pathname === "/map-editor" || (pathname?.startsWith("/map-editor/") ?? false))
    const hideChrome = isNewGame || isMainMenu || isMapEditor
    // Match screens (veto, tactics, live, result) own the whole view: the
    // onboarding checklist would sit on top of the result headline.
    const isMatchRoute = pathname?.startsWith("/match/") ?? false
    // The live match is full-screen: no sidebar (all locked mid-match) and no
    // top bar (its "Play match" CTA is wrong while the match is running).
    const isLiveMatch = isLiveMatchPath(pathname)

    const viewCareerId = useGameStore(state => state.saveId)
    const mainScrollRef = useRouteScroll(viewCareerId, pathname, !hideChrome)

    // Global Keyboard Shortcuts (consolidated — TopBar no longer registers its own handlers)
    const router = useRouter()

    // CROSSCUT-09: one rule for every career screen opened with no career
    // (stale deep link, deleted save): back to the main menu once the boot
    // load has finished, instead of an empty shell or "Team data not found".
    const storeLoading = useGameStore(state => state.isLoading)
    useEffect(() => {
        if (preferencesHydrated && !storeLoading && !inCareer && requiresCareer(pathname)) router.replace("/main-menu")
    }, [preferencesHydrated, storeLoading, inCareer, pathname, router])

    // START-18: Window mode follows the real window. Electron reports every
    // fullscreen change (F11, the OS, the settings select); the first read
    // covers a window restored fullscreen from the last session.
    useEffect(() => {
        const w = (window as typeof window & { electron?: { window?: { isFullscreen?: () => Promise<boolean>; onFullscreenChange?: (cb: (fs: boolean) => void) => (() => void) | void } } }).electron?.window
        if (!w) return
        const sync = (fs: boolean) => {
            const mode = windowModeForFullscreen(fs)
            if (useSettingsStore.getState().windowMode !== mode) useSettingsStore.getState().setWindowMode(mode)
        }
        w.isFullscreen?.().then(sync).catch(() => { })
        const unsubscribe = w.onFullscreenChange?.(sync)
        return () => { if (typeof unsubscribe === "function") unsubscribe() }
    }, [])
    useEffect(() => {
        const quickSave = async () => {
            const state = useGameStore.getState()
            if (!state.saveId || state.isLoading) return
            try {
                await debouncedStorage.flush()
                await state.saveGame()
                soundManager.play('weekAdvance')
                useGameStore.getState().addToast({ message: t("search.saved"), type: "info", duration: 2500 })
            } catch {
                // Save errors surface via the exit-save path; swallow here so a hotkey
                // press doesn't throw into the window-level keydown listener.
            }
        }

        const toggleFullscreen = async () => {
            const w = (window as typeof window & { electron?: { window?: { isFullscreen: () => Promise<boolean>; setFullscreen: (fs: boolean) => Promise<boolean> } } }).electron?.window
            if (!w) return
            try {
                const fs = await w.isFullscreen()
                await w.setFullscreen(!fs)
                // Settings shows the mode F11 chose (START-18).
                useSettingsStore.getState().setWindowMode(windowModeForFullscreen(!fs))
            } catch {
                // Non-Electron (dev browser) — ignore
            }
        }

        const handler = (e: KeyboardEvent) => {
            // A dialog can consume Escape and unmount before this window listener runs.
            if (e.defaultPrevented) return
            // Don't intercept when a form control owns keyboard handling.
            // SELECT matters for number keys: the Gameplay auto-save interval
            // select has numeric options (2/5/10/15/30) that would otherwise
            // double as both a select type-ahead and a route shortcut.
            const tag = (e.target as HTMLElement)?.tagName
            if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (e.target as HTMLElement)?.isContentEditable) return
            // Don't intercept when a dialog/modal or an open menu/list is on screen:
            // it owns keyboard handling (Esc, Ctrl+Enter, type-ahead). A digit
            // used to change screen under a still-open menu (CROSSCUT-15).
            if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return

            const mod = e.ctrlKey || e.metaKey
            // Mid-match the sidebar is locked; navigation hotkeys must not
            // bypass it (they used to route away and trip the match guard).
            const onLiveMatch = isLiveMatchPath(window.location.pathname)

            // Ctrl/Cmd+S — save
            if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "s") {
                e.preventDefault()
                void quickSave()
                return
            }
            if (onLiveMatch && (e.key === "Escape" || e.key === "F3" || e.key === "F10" || (mod && e.key.toLowerCase() === "l") || (!mod && !e.altKey && (/^[1-9]$/.test(e.key) || e.key.toLowerCase() === INBOX_TOGGLE_KEY)))) return
            // Ctrl/Cmd+L — load screen
            if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "l") {
                e.preventDefault()
                router.push("/load-game")
                return
            }

            // F-keys
            if (e.key === "F1") {
                e.preventDefault()
                setShortcutsOpen(prev => !prev)
                return
            }
            if (e.key === "F2") {
                e.preventDefault()
                void quickSave()
                return
            }
            if (e.key === "F3") {
                e.preventDefault()
                router.push("/load-game")
                return
            }
            if (e.key === "F10") {
                e.preventDefault()
                router.push("/settings")
                return
            }
            if (e.key === "F11") {
                e.preventDefault()
                void toggleFullscreen()
                return
            }

            if (e.key === "Escape") {
                // Not on Home, the main menu or the new-career screens: "back"
                // there reopens a finished setup or leaves the game (START-05).
                if (!escapeGoesBack(window.location.pathname)) return
                e.preventDefault()
                soundManager.play("back")
                router.back()
                return
            }
            if (e.key === "?" || (e.key === "/" && e.shiftKey)) {
                e.preventDefault()
                setShortcutsOpen(prev => !prev)
                return
            }

            // Inbox drawer: I or 2 toggles it (it replaced the /desktop route; START-62).
            // While the drawer is open it handles I and 2 itself (dialog guard above).
            if (!mod && !e.altKey && !hideChrome && (e.key.toLowerCase() === INBOX_TOGGLE_KEY || (!e.shiftKey && e.key === INBOX_OPEN_KEY))) {
                e.preventDefault()
                useInboxDrawer.getState().toggle()
                return
            }

            // 1–9 section shortcuts. Require no modifiers so Ctrl+1 etc. stay free.
            if (!mod && !e.altKey && !e.shiftKey && /^[1-9]$/.test(e.key)) {
                const route = NUMBER_KEY_ROUTES[e.key]
                if (route && !hideChrome) {
                    e.preventDefault()
                    router.push(route)
                    return
                }
            }

            if (e.key === " " && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
                // Space on a focused control presses that control (CROSSCUT-03):
                // it must never also skip days.
                if (isSpaceOwnedByFocus(e.target)) return
                // Don't advance on non-gameplay pages
                const path = window.location.pathname
                if (path.includes('/match/') || path.includes('/settings') || path.includes('/credits') || path.includes('/load-game')) return
                const state = useGameStore.getState()
                const windowFocused = (window as any).__esimWindowFocused !== false
                if (state.saveId && !state.isLoading && !state.continueRun && !hideChrome && windowFocused) {
                    e.preventDefault()
                    soundManager.play('weekAdvance')
                    // Same as the top-bar Continue: run to the next decision.
                    void state.continueToNextDecision()
                }
            }
        }
        window.addEventListener("keydown", handler)
        return () => window.removeEventListener("keydown", handler)
    }, [router, hideChrome])

    return (
        // App-wide MotionConfig. With reduced motion active (in-game setting
        // OR OS preference) every framer-motion animation — including
        // opacity/colour loops that `reducedMotion="always"` alone leaves
        // running — jumps straight to its final value via skipAnimations.
        <MotionConfig reducedMotion={reducedMotion ? "always" : "user"} skipAnimations={motionReduced}>
        <div key={locale} data-route={pathname} data-premium-ui={!isMapEditor && !pathname?.startsWith('/dev')} className={`premium-app relative isolate flex h-dvh liquid-app-bg text-foreground overflow-hidden font-sans selection:bg-gold/30 ${theme === "onyx" ? "onyx" : ""}`}>
            {/* Static light field behind the floating chrome. */}
            <div className="liquid-aurora" />
            {!isMapEditor && !pathname?.startsWith('/dev') && <div aria-hidden="true" className="premium-atmosphere" style={{ backgroundImage: `url("${routeAtmosphere(pathname || '/')}")` }} />}

            {/* Main Layout Area */}
            <div className="flex-1 flex flex-col min-h-0 min-w-0 relative z-10">
                {/* Two-row header (hubs + sub-tabs) - hidden on New Game/Main Menu and the full-screen live match */}
                {!hideChrome && !isLiveMatch && <TopBar />}

                {/* Scrollable Content Area */}
                <main ref={mainScrollRef} id="main-content" tabIndex={-1} className="min-h-0 flex-1 overflow-x-hidden relative overflow-y-auto">
                    {/* Short opacity reveal; routing never waits for an exit animation. */}
                    <div
                        key={pathname}
                        className={hideChrome ? "" : isLiveMatch ? "live-match-page h-full w-full px-4 py-3" : "game-page px-4 py-4 lg:px-6 lg:py-5 pb-8 max-w-[1600px] mx-auto w-full"}
                    >
                        <ErrorBoundary>
                            {!hideChrome && !isMatchRoute && <TutorialOverlay />}
                            {demoOver && !routeIn(pathname, DEMO_OVER_ROUTES) ? <DemoEnd />
                                : betweenClubs && !isBetweenClubsRoute(pathname) ? <DismissalJobMarket blockedRoute />
                                : draftCupStage === "over" && !routeIn(pathname, DRAFT_CUP_OVER_ROUTES) ? <DraftCupResult />
                                : draftCupStage === "running" && routeIn(pathname, DRAFT_CUP_BLOCKED) ? <DraftCupBlocked />
                                : proActive && isProHiddenPath(pathname) ? <ProBlocked />
                                : children}
                        </ErrorBoundary>
                    </div>
                </main>
            </div>

            <MatchNavigationGuard />
            <ToastNotifications />
            {exitDialog && (
                <ExitConfirmDialog
                    open={exitDialog.open}
                    variant={exitDialog.variant}
                    onConfirm={exitDialog.variant === "unsaved" ? () => resolveUnsaved("discard") : handleExitConfirm}
                    onCancel={exitDialog.variant === "unsaved" ? () => resolveUnsaved("stay") : handleExitCancel}
                    onSaveAndExit={() => resolveUnsaved("save")}
                />
            )}
            <MomentHost />
            {
                pendingLegendPick && !momentPending && (
                    <LegendPickModal
                        data={pendingLegendPick}
                        onSelect={selectLegend}
                    />
                )
            }
            {!IS_DEMO && !hideChrome && !isMatchRoute && !momentPending && !pendingLegendPick && <ReviewAsk />}
            {demoWeeks > 0 && !hideChrome && !isLiveMatch && <DemoWeeksPill weeksLeft={demoWeeks} />}
            {!hideChrome && !isLiveMatch && !blockingScreen && (
                <>
                    <Suspense fallback={null}><InboxUrlBridge /></Suspense>
                    <InboxDrawer />
                </>
            )}
            {showBugReportButton && !hideChrome && !isLiveMatch && <BugReportButton />}
            {!isMapEditor && <DevTools />}
            <WeekProcessingOverlay />
            <KeyboardShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
        </div >
        </MotionConfig>
    )
}
