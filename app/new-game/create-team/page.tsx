"use client"
import { t } from "@/lib/i18n"

import { loadCareerDraft, saveCareerDraft, clearCareerDraft, restorableCreateTeamStep } from '@/lib/new-career-draft'
import { useState, useEffect, useRef } from "react"
import Image from "next/image"
import { useRouter } from "next/navigation"
import { debug } from "@/lib/debug-logger"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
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
import { ArrowLeft, ArrowRight, Check } from "lucide-react"
import { toast } from "@/lib/toast"
import { useGameStore } from "@/store/game-store"
import { useShallow } from "zustand/react/shallow"
import {
    CustomTeamData,
    GameDifficulty,
    TeamRegion,
    DIFFICULTY_SETTINGS,
    REGION_INFO,
    PRESET_COLORS,
    CLUB_NAME_MAX
} from "@/types/team-creator"
import { snapshotLoader } from "@/data"
import { clubIdentityClash, createdClubEmblemSeed } from "@/engine/team-creator"
import { createdClubStartRank } from "@/lib/career-start-preview"
import { TeamLogoDisplay } from "@/components/ui/TeamLogoDisplay"
import { RosterBuilderModal } from "@/components/onboarding/RosterBuilderModal"
import { customClubStartingCash, describeClubChallenge } from "@/lib/club-expectations"
import { ImageUploader } from "@/components/ui/ImageUploader"
import { formatCurrency } from "@/lib/utils-extended"
import { Panel } from "@/src/components/ui/Panel"
import { ScreenHeader } from "@/src/components/ui/ScreenHeader"

// Wizard steps
type WizardStep = "name" | "region" | "colors" | "difficulty" | "review"

// Labels are translation keys, read with t() when the page renders.
const STEPS: { id: WizardStep; label: string; title: string; subtitle: string }[] = [
    { id: "name", label: "ct.step.name", title: "ct.step.name.title", subtitle: "ct.step.name.sub" },
    { id: "region", label: "ct.step.region", title: "ct.step.region.title", subtitle: "ct.step.region.sub" },
    { id: "colors", label: "ct.step.colors", title: "ct.step.colors.title", subtitle: "ct.step.colors.sub" },
    { id: "difficulty", label: "ct.step.difficulty", title: "ct.step.difficulty.title", subtitle: "ct.step.difficulty.sub" },
    { id: "review", label: "ct.step.review", title: "ct.step.review.title", subtitle: "ct.step.review.sub" },
]

// Club region -> regional qualifier it enters first (engine/processors/auto-registration-processor.ts).
const QUALIFIER_FOR: Record<TeamRegion, "EU" | "NA" | "ASIA"> = {
    EU: "EU", CIS: "EU", NA: "NA", SA: "NA", ASIA: "ASIA", OCEANIA: "ASIA",
}

const fieldLabel = "block text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3"

/**
 * The club's crest preview, drawn by the component and with the emblem seed
 * the game uses for the created club (START-12): the uploaded logo, or the
 * club's emblem in its colour pair.
 */
function CrestPreview({ team, size }: { team: CustomTeamData; size: number }) {
    const name = team.name.trim() || t("ct.logoAlt")
    return (
        <TeamLogoDisplay
            size={size}
            team={{
                name,
                shortName: team.shortName,
                customTeamData: {
                    emblemSeed: createdClubEmblemSeed(team.name),
                    logoData: team.logoData,
                    primaryColor: team.primaryColor,
                    secondaryColor: team.secondaryColor,
                    logoIndex: team.logoIndex,
                },
            }}
        />
    )
}

export default function CreateTeamPage() {
    const router = useRouter()
    const { initializeCustomTeam, activeSaveId, storeLoading, rosterSize } = useGameStore(useShallow(state => ({
        initializeCustomTeam: state.initializeCustomTeam,
        activeSaveId: state.saveId,
        storeLoading: !state._hasHydrated || state.isLoading,
        rosterSize: state.teams.find(team => team.id === state.playerTeamId)?.rosterIds?.length ?? 0,
    })))
    // START-10/11: the world's clubs (no career is loaded on this screen), for
    // the name and tag check and the world rank a new club starts at.
    const [worldClubs, setWorldClubs] = useState<{ name: string; shortName?: string }[] | null>(null)
    useEffect(() => {
        let live = true
        const ready = snapshotLoader.getSnapshot() ? Promise.resolve() : snapshotLoader.loadSnapshot().then(() => undefined)
        ready.then(() => { if (live) setWorldClubs([...(snapshotLoader.getSnapshot()?.teams ?? [])]) })
            .catch(err => debug.error("Create team: world clubs failed", err))
        return () => { live = false }
    }, [])
    const startRank = worldClubs ? createdClubStartRank(worldClubs.length) : null
    const getStoreError = () => useGameStore.getState().error

    // Wizard state
    const [currentStep, setCurrentStep] = useState<WizardStep>("name")
    const [isCreating, setIsCreating] = useState(false)
    const [showRosterBuilder, setShowRosterBuilder] = useState(false)

    // Manager name (passed from previous page or stored)
    const [managerName, setManagerName] = useState("")

    // Team data
    const [teamData, setTeamData] = useState<CustomTeamData>({
        name: "",
        shortName: "",
        region: "EU",
        difficulty: "normal",
        logoIndex: 0,
        primaryColor: PRESET_COLORS[0].primary,
        secondaryColor: PRESET_COLORS[0].secondary,
    })

    const creatingRef = useRef(false)
    const [draftReady, setDraftReady] = useState(false)
    const [draftSaved, setDraftSaved] = useState(true)
    // SMOKE-B-17: the career this wizard already started (its roster builder was open when the page reloaded).
    const [resumeSaveId, setResumeSaveId] = useState<string | null>(null)
    useEffect(() => {
        const draft = loadCareerDraft()
        if (draft) { setManagerName(draft.managerName); if (draft.custom) setTeamData(draft.custom) }
        if (draft?.createdSaveId) setResumeSaveId(draft.createdSaveId)
        // START-68: a reload returns to the step the player was on.
        setCurrentStep(restorableCreateTeamStep(draft))
        setDraftReady(true)
    }, [])
    // Once the store has reloaded the career, reopen its roster builder; a
    // career that is gone (or already has its five) leaves the wizard as it is.
    useEffect(() => {
        if (!resumeSaveId || storeLoading) return
        if (activeSaveId === resumeSaveId && rosterSize < 5) {
            creatingRef.current = true
            setShowRosterBuilder(true)
        } else {
            saveCareerDraft({ createdSaveId: undefined })
        }
        setResumeSaveId(null)
    }, [resumeSaveId, storeLoading, activeSaveId, rosterSize])
    useEffect(() => {
        if (draftReady && !isCreating && !showRosterBuilder) setDraftSaved(saveCareerDraft({ managerName, custom: teamData, ctStep: currentStep }))
    }, [draftReady, managerName, teamData, isCreating, currentStep, showRosterBuilder])
    // START-68: a restored later step still needs a club name and tag no other club uses.
    useEffect(() => {
        if (!worldClubs || currentStep === "name") return
        const clash = clubIdentityClash(teamData.name, teamData.shortName, worldClubs)
        if (clash.name || clash.tag) setCurrentStep("name")
        // eslint-disable-next-line react-hooks/exhaustive-deps -- checked once, when the world's clubs arrive
    }, [worldClubs])

    // Navigation guard - warn about unsaved changes
    const hasUnsavedChanges = teamData.name.trim() !== "" || managerName.trim() !== ""

    useEffect(() => {
        const handleBeforeUnload = (e: BeforeUnloadEvent) => {
            // The setup draft is restored on reload, so only warn when it could not be stored.
            if (hasUnsavedChanges && !showRosterBuilder && !draftSaved) {
                e.preventDefault()
                e.returnValue = "" // Required for Chrome
                return ""
            }
        }

        window.addEventListener("beforeunload", handleBeforeUnload)
        return () => window.removeEventListener("beforeunload", handleBeforeUnload)
    }, [hasUnsavedChanges, showRosterBuilder, draftSaved])

    // Validation errors
    const [errors, setErrors] = useState<Record<string, string>>({})

    // Exit confirmation (in-app dialog, not window.confirm — sandboxed Electron
    // suppresses window.confirm, which silently no-op'd the only Back/exit on this
    // hideChrome page).
    const [showExitConfirm, setShowExitConfirm] = useState(false)

    const currentStepIndex = STEPS.findIndex(s => s.id === currentStep)
    const step = STEPS[currentStepIndex]

    // Validate current step
    const validateStep = (): boolean => {
        const newErrors: Record<string, string> = {}

        switch (currentStep) {
            case "name":
                if (!managerName.trim()) {
                    newErrors.managerName = t("ng.err.nameEmpty")
                } else if (managerName.trim().length < 2) {
                    newErrors.managerName = t("ng.err.nameShort")
                }
                if (!teamData.name.trim()) {
                    newErrors.teamName = t("ct.err.teamEmpty")
                } else if (teamData.name.trim().length < 2) {
                    newErrors.teamName = t("ct.err.teamShort")
                } else if (clubIdentityClash(teamData.name, "", worldClubs ?? []).name) {
                    newErrors.teamName = t("ct.err.teamTaken")
                }
                if (!teamData.shortName.trim()) {
                    newErrors.shortName = t("ct.err.tagEmpty")
                } else if (teamData.shortName.length < 2 || teamData.shortName.length > 5) {
                    newErrors.shortName = t("ct.err.tagLength")
                } else if (clubIdentityClash("", teamData.shortName, worldClubs ?? []).tag) {
                    newErrors.shortName = t("ct.err.tagTaken")
                }
                break
            case "region":
                if (!teamData.region) newErrors.region = t("ct.err.region")
                break
            case "difficulty":
                if (!teamData.difficulty) newErrors.difficulty = t("ct.err.difficulty")
                break
        }

        setErrors(newErrors)
        return Object.keys(newErrors).length === 0
    }

    const goNext = () => {
        if (!validateStep()) return
        const nextIndex = currentStepIndex + 1
        if (nextIndex < STEPS.length) setCurrentStep(STEPS[nextIndex].id)
    }

    const goPrev = () => {
        const prevIndex = currentStepIndex - 1
        if (prevIndex >= 0) {
            setCurrentStep(STEPS[prevIndex].id)
        } else {
            // Back to new-game; confirm in-app (window.confirm is suppressed in sandboxed Electron).
            if (hasUnsavedChanges) {
                setShowExitConfirm(true)
                return
            }
            leaveToPathChoice()
        }
    }

    // Back to the path choice this page was opened from, not the club list (START-07).
    const leaveToPathChoice = () => {
        saveCareerDraft({ step: "welcome", ctStep: "name" })
        router.push("/new-game")
    }

    const difficultySettings = DIFFICULTY_SETTINGS[teamData.difficulty]
    const startingCash = customClubStartingCash(difficultySettings.startingBudget)

    const handleCreateTeam = async () => {
        if (isCreating || creatingRef.current) return
        if (managerName.trim().length < 2 || teamData.name.trim().length < 2 || teamData.shortName.trim().length < 2) { setCurrentStep('name'); return }
        creatingRef.current = true
        setIsCreating(true)

        try {
            await initializeCustomTeam(managerName.trim(), teamData)

            // initializeCustomTeam sets error instead of throwing
            const storeError = getStoreError()
            if (storeError) {
                toast.error(t("ct.err.create"), { description: storeError, duration: 8000 })
                creatingRef.current = false
                setIsCreating(false)
                return
            }

            // SMOKE-B-17: until the roster is signed, a reload reopens the builder for this career.
            clearCareerDraft()
            const createdSaveId = useGameStore.getState().saveId
            if (createdSaveId) saveCareerDraft({ managerName: managerName.trim(), custom: teamData, ctStep: "review", createdSaveId })
            setShowRosterBuilder(true)
        } catch (err) {
            const msg = err instanceof Error ? err.message : t("ct.err.unexpected")
            debug.error("Failed to create team:", err)
            toast.error(t("ct.err.create"), { description: msg, duration: 8000 })
            creatingRef.current = false
            setIsCreating(false)
        }
    }

    const handleRosterComplete = () => {
        clearCareerDraft()
        setShowRosterBuilder(false)
        // Replace: Back/Escape from Home must not reopen the setup (START-05).
        router.replace("/")
    }

    const renderError = (key: string) => errors[key] ? <p className="text-xs font-medium text-negative">{errors[key]}</p> : null

    const renderStepContent = () => {
        switch (currentStep) {
            case "name":
                return (
                    <div className="space-y-5">
                        <div className="space-y-2">
                            <label htmlFor="ct-manager" className={fieldLabel}>{t("ng.managerName")}</label>
                            <Input
                                id="ct-manager"
                                type="text"
                                placeholder={t("ng.namePlaceholder")}
                                value={managerName}
                                maxLength={32}
                                aria-invalid={!!errors.managerName || undefined}
                                onChange={(e) => {
                                    setManagerName(e.target.value)
                                    if (errors.managerName) setErrors({ ...errors, managerName: "" })
                                }}
                                className="h-11"
                            />
                            {renderError("managerName")}
                        </div>
                        <div className="space-y-2">
                            <label htmlFor="ct-team" className={fieldLabel}>{t("ct.teamName")}</label>
                            <Input
                                id="ct-team"
                                type="text"
                                placeholder={t("ct.teamPlaceholder")}
                                value={teamData.name}
                                maxLength={CLUB_NAME_MAX}
                                aria-invalid={!!errors.teamName || undefined}
                                aria-describedby="ct-team-count"
                                onChange={(e) => {
                                    setTeamData({ ...teamData, name: e.target.value.slice(0, CLUB_NAME_MAX) })
                                    if (errors.teamName) setErrors({ ...errors, teamName: "" })
                                }}
                                className="h-11"
                            />
                            <p id="ct-team-count" className="text-right text-xs tabular-nums text-ink-3">{teamData.name.length}/{CLUB_NAME_MAX}</p>
                            {renderError("teamName")}
                        </div>
                        <div className="space-y-2">
                            <label htmlFor="ct-tag" className={fieldLabel}>{t("ct.tag")}</label>
                            <Input
                                id="ct-tag"
                                type="text"
                                placeholder={t("ct.tagPlaceholder")}
                                value={teamData.shortName}
                                aria-invalid={!!errors.shortName || undefined}
                                aria-describedby="ct-tag-hint"
                                onChange={(e) => {
                                    // START-66: filter first, then cap, so a pasted "NA-VI1" keeps "NAVI1".
                                    const value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 5)
                                    setTeamData({ ...teamData, shortName: value })
                                    if (errors.shortName) setErrors({ ...errors, shortName: "" })
                                }}
                                className="h-11 w-40 font-mono uppercase tracking-[0.2em]"
                            />
                            <p id="ct-tag-hint" className="text-xs text-ink-3">{t("ct.tagHint")}</p>
                            {renderError("shortName")}
                        </div>
                    </div>
                )

            case "region":
                return (
                    <ul className="divide-y divide-line rounded-md border border-line" role="radiogroup" aria-label={t("ct.step.region.title")}>
                        {(Object.entries(REGION_INFO) as [TeamRegion, typeof REGION_INFO[TeamRegion]][]).map(([key]) => {
                            const selected = teamData.region === key
                            return (
                                <li key={key}>
                                    <button
                                        type="button"
                                        role="radio"
                                        aria-checked={selected}
                                        onClick={() => setTeamData({ ...teamData, region: key })}
                                        className={cn("flex w-full items-center gap-3 border-l-2 px-4 py-3 text-left transition-colors", selected ? "border-gold bg-hover" : "border-transparent hover:bg-raised")}
                                    >
                                        <span className="w-16 text-xs font-semibold text-ink-3">{key}</span>
                                        <span className="min-w-0 flex-1">
                                            <span className="block text-sm font-semibold text-ink-1">{t(`ct.region.${key}`)}</span>
                                            <span className="block text-xs text-ink-3">{t(`ct.enters.${QUALIFIER_FOR[key]}`)}</span>
                                        </span>
                                        {selected && <Check size={16} className="text-gold" />}
                                    </button>
                                </li>
                            )
                        })}
                    </ul>
                )

            case "colors":
                return (
                    <div className="space-y-6">
                        <div>
                            <p className={cn(fieldLabel, "mb-2")}>{t("ct.colourPair")}</p>
                            <div className="grid grid-cols-6 gap-2" role="radiogroup" aria-label={t("ct.colourPair")}>
                                {PRESET_COLORS.map((colors, index) => {
                                    const selected = teamData.logoIndex === index
                                    return (
                                        <button
                                            key={index}
                                            type="button"
                                            role="radio"
                                            aria-checked={selected}
                                            aria-label={t("ct.colourPairN", { n: index + 1 })}
                                            onClick={() => setTeamData({ ...teamData, logoIndex: index, primaryColor: colors.primary, secondaryColor: colors.secondary })}
                                            className={cn("relative aspect-square rounded-md border-2 transition-colors", selected ? "border-gold" : "border-transparent hover:border-line-strong")}
                                            style={{ background: `linear-gradient(135deg, ${colors.primary} 0%, ${colors.secondary} 100%)` }}
                                        >
                                            {selected && <Check className="absolute inset-0 m-auto text-ink-1" size={18} />}
                                        </button>
                                    )
                                })}
                            </div>
                        </div>
                        <div>
                            <p className={cn(fieldLabel, "mb-2")}>{t("ct.customLogo")}</p>
                            <ImageUploader
                                value={teamData.logoData}
                                onChange={(logoData) => setTeamData({ ...teamData, logoData })}
                                maxSize={200}
                            />
                        </div>
                    </div>
                )

            case "difficulty":
                return (
                    <div className="space-y-3">
                        <p className="text-xs text-ink-3">{draftSaved ? t("ct.draftSaved") : t("ct.draftNotSaved")}</p>
                        <ul className="divide-y divide-line rounded-md border border-line" role="radiogroup" aria-label={t("ct.step.difficulty")}>
                            {(Object.entries(DIFFICULTY_SETTINGS) as [GameDifficulty, typeof DIFFICULTY_SETTINGS[GameDifficulty]][]).map(([key, settings]) => {
                                const selected = teamData.difficulty === key
                                return (
                                    <li key={key}>
                                        <button
                                            type="button"
                                            role="radio"
                                            aria-checked={selected}
                                            onClick={() => setTeamData({ ...teamData, difficulty: key })}
                                            className={cn("flex w-full items-start gap-4 border-l-2 px-4 py-3 text-left transition-colors", selected ? "border-gold bg-hover" : "border-transparent hover:bg-raised")}
                                        >
                                            <span className="min-w-0 flex-1">
                                                <span className="block text-sm font-semibold text-ink-1">{t(`ct.diff.${key}`)}</span>
                                                <span className="block text-xs text-ink-3">{t(`ct.diff.${key}.desc`)}</span>
                                            </span>
                                            <dl className="grid shrink-0 grid-cols-3 gap-4 text-right">
                                                <div><dt className="text-[11px] text-ink-3">{t("ct.cash")}</dt><dd className="text-sm font-semibold tabular-nums text-ink-1">{formatCurrency(customClubStartingCash(settings.startingBudget), "$", false)}</dd></div>
                                                <div><dt className="text-[11px] text-ink-3">{t("ct.rep")}</dt><dd className="text-sm font-semibold tabular-nums text-ink-1">{settings.startingReputation}</dd></div>
                                                <div><dt className="text-[11px] text-ink-3">{t("ct.income")}</dt><dd className="text-sm font-semibold tabular-nums text-ink-1">{settings.incomeMultiplier}×</dd></div>
                                            </dl>
                                        </button>
                                    </li>
                                )
                            })}
                        </ul>
                        <p className="text-xs text-ink-3">{t("ct.incomeNote")}</p>
                    </div>
                )

            case "review": {
                // A created club enters the world ranking last (START-11).
                const challenge = describeClubChallenge({ worldRanking: startRank ?? 200, reputation: difficultySettings.startingReputation, starters: 0, budget: startingCash, custom: true })
                return (
                    <div className="space-y-4">
                        <dl className="divide-y divide-line rounded-md border border-line text-sm">
                            {[
                                [t("ct.manager"), managerName],
                                [t("ct.club"), `${teamData.name} [${teamData.shortName}]`],
                                [t("ct.step.region"), t(`ct.region.${teamData.region}`)],
                                [t("ct.step.difficulty"), t(`ct.diff.${teamData.difficulty}`)],
                                [t("ct.startingCash"), formatCurrency(startingCash, "$", false)],
                                [t("ct.reputation"), difficultySettings.startingReputation],
                            ].map(([label, value]) => (
                                <div key={label as string} className="flex justify-between px-4 py-2">
                                    <dt className="text-ink-3">{label}</dt>
                                    <dd className="font-semibold text-ink-1">{value}</dd>
                                </div>
                            ))}
                        </dl>
                        <section aria-labelledby="custom-expectations-title" className="rounded-md border border-line bg-shell p-4">
                            <h3 id="custom-expectations-title" className={fieldLabel}>{t("ng.expect")}</h3>
                            <p className="mt-2 text-sm text-ink-1">{t("ng.boardTarget", { goal: t(`ng.goal.${challenge.tier}`), rank: challenge.rankTarget })}</p>
                            <ul className="mt-2 list-disc space-y-1 pl-5 text-xs leading-relaxed text-ink-2">
                                {challenge.notes.map(note => <li key={note}>{note}</li>)}
                            </ul>
                        </section>
                    </div>
                )
            }
        }
    }

    return (
        <div className="relative min-h-dvh overflow-clip bg-ink">
            {/* Mounted only once the club exists: the builder reads its roster when it opens (MODES-19). */}
            {showRosterBuilder && <RosterBuilderModal
                isOpen
                onComplete={handleRosterComplete}
                teamColors={{ primary: teamData.primaryColor, secondary: teamData.secondaryColor }}
            />}

            <Image
                src="/esport-ui-assets/backgrounds/club-campus-dusk.webp"
                alt=""
                fill
                priority
                sizes="100vw"
                className="pointer-events-none select-none object-cover object-center opacity-50 saturate-[0.7]"
            />
            <div aria-hidden="true" className="absolute inset-0 bg-linear-to-r from-ink from-35% via-ink/90 via-60% to-ink/40" />

            {/* SMOKE-B-17: while a reload decides whether to reopen the roster builder, the wizard stays hidden. */}
            <div className={cn("relative z-10 mx-auto flex min-h-dvh w-full max-w-[1240px] gap-12 px-12 py-10", resumeSaveId && "invisible")}>
                <div className="flex w-full max-w-[620px] flex-col gap-6">
                    <button type="button" onClick={goPrev} className="inline-flex w-fit items-center gap-2 rounded-sm text-sm font-medium text-ink-3 hover:text-ink-1">
                        <ArrowLeft size={16} /> {currentStepIndex === 0 ? t("ng.step1.title") : t(STEPS[currentStepIndex - 1].label)}
                    </button>

                    <ScreenHeader eyebrow={t("ct.eyebrow", { n: currentStepIndex + 1, total: STEPS.length })} title={t(step.title)} subtitle={t(step.subtitle)} />

                    {/* Stepper */}
                    <ol className="grid grid-cols-5 gap-2" aria-label={t("ct.steps")}>
                        {STEPS.map((s, index) => {
                            const isActive = index === currentStepIndex
                            const isComplete = index < currentStepIndex
                            return (
                                <li key={s.id} aria-current={isActive ? "step" : undefined}>
                                    <span className={cn("block h-1 rounded-full", isActive ? "bg-gold" : isComplete ? "bg-ink-2" : "bg-hover")} />
                                    <span className={cn("mt-1.5 flex items-center gap-1 text-xs", isActive ? "font-semibold text-ink-1" : "text-ink-3")}>
                                        {isComplete && <Check size={12} />} {t(s.label)}
                                    </span>
                                </li>
                            )
                        })}
                    </ol>

                    <Panel>{renderStepContent()}</Panel>

                    {/* START-51: the wizard's buttons stay in view on a short window; SMOKE-B-18: on an opaque bar. */}
                    <div className="sticky bottom-0 z-10 -mx-2 flex justify-between border-t border-line bg-ink px-2 py-3">
                        <Button variant="outline" onClick={goPrev} className="gap-2">
                            <ArrowLeft size={16} /> {currentStepIndex === 0 ? t("ng.cancel") : t("ng.back")}
                        </Button>
                        {currentStep === "review" ? (
                            <Button onClick={handleCreateTeam} disabled={isCreating} aria-busy={isCreating || undefined} className="gap-2 px-5">
                                {isCreating ? t("ct.creating") : t("ct.createStart")}
                            </Button>
                        ) : (
                            <Button onClick={goNext} className="gap-2 px-5">
                                {t("ct.continue")} <ArrowRight size={16} />
                            </Button>
                        )}
                    </div>
                </div>

                {/* Live preview */}
                <aside className="hidden flex-1 items-start pt-[104px] lg:flex" aria-label={t("ct.previewAria")}>
                    <div className="sticky top-10 w-full max-w-[380px] rounded-[10px] border border-line-strong bg-panel p-6">
                        <p className={fieldLabel}>{t("ct.preview")}</p>
                        <div className="mt-4 flex items-center gap-4">
                            <CrestPreview team={teamData} size={88} />
                            <div className="min-w-0">
                                {/* MODES-13 (audit 28): a long name (up to CLUB_NAME_MAX) steps down a size and may take three lines, so the narrow column at 1024 never cuts it. */}
                                <p className={cn("line-clamp-3 break-words font-display font-bold uppercase leading-none text-ink-1", teamData.name.length > 18 ? "text-2xl" : "text-3xl")} title={teamData.name || undefined}>{teamData.name || t("ct.yourClub")}</p>
                                <p className="mt-1.5 text-sm text-ink-3">{teamData.shortName || t("ct.tagFallback")} · {t(`ct.region.${teamData.region}`)}</p>
                            </div>
                        </div>
                        <dl className="mt-6 divide-y divide-line border-y border-line text-sm">
                            <div className="flex justify-between py-2"><dt className="text-ink-3">{t("ct.manager")}</dt><dd className="font-semibold text-ink-1">{managerName || "—"}</dd></div>
                            <div className="flex justify-between py-2"><dt className="text-ink-3">{t("ct.step.difficulty")}</dt><dd className="font-semibold text-ink-1">{t(`ct.diff.${teamData.difficulty}`)}</dd></div>
                            <div className="flex justify-between py-2"><dt className="text-ink-3">{t("ct.startingCash")}</dt><dd className="font-semibold tabular-nums text-ink-1">{/* MODES-16 (audit 17): exact, as the review table beside it */}{formatCurrency(startingCash, "$", false)}</dd></div>
                            <div className="flex justify-between py-2"><dt className="text-ink-3">{t("ct.worldRank")}</dt><dd className="font-semibold tabular-nums text-ink-1">{startRank ? `#${startRank}` : "—"}</dd></div>
                        </dl>
                        <p className="mt-3 text-xs text-ink-3">{t("ct.previewNote")}</p>
                    </div>
                </aside>
            </div>

            <AlertDialog open={showExitConfirm} onOpenChange={setShowExitConfirm}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>{t("ct.leave.title")}</AlertDialogTitle>
                        <AlertDialogDescription>
                            {t("ct.leave.body")}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>{t("ct.leave.keep")}</AlertDialogCancel>
                        <AlertDialogAction onClick={leaveToPathChoice} className="bg-gold text-gold-on hover:bg-gold-hover">
                            {t("ct.leave.go")}
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </div>
    )
}
