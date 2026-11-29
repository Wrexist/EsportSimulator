"use client"
import { intlLocale, t, tn } from "@/lib/i18n"

/**
 * G7: Draft Cup setup and draft. Name the side and pick a difficulty, then
 * draft one player per role from a random pool under the points budget.
 * The world the pool came from is handed to initializeNewGame as is.
 *
 * Weekly Challenge (`weekly`): the same screens with this week's fixed deal
 * (engine/weekly-challenge.ts): world, opponents, pool, difficulty and
 * budget come from the week, the rule may limit ages, and there is no new pool.
 */

import { useEffect, useMemo, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { useShallow } from "zustand/react/shallow"
import { ArrowLeft, Check, Loader2, RefreshCw } from "lucide-react"
import { useGameStore } from "@/store/game-store"
import { loadCareerDraft, clearCareerDraft, saveCareerDraft } from "@/lib/new-career-draft"
import { buildDraftCupWorld } from "@/lib/draft-cup-world"
import { clearDraftCupBoard, dealFitsWorld, loadDraftCupBoard, saveDraftCupBoard, sideOnlyBoard, type DraftCupDeal } from "@/lib/draft-cup-board"
import {
    buildDraftPool, clubStrength, draftSpent, pickCupField,
    DRAFT_BUDGET, DRAFT_CUP_DIFFICULTIES, DRAFT_CUP_DIFFICULTY, DRAFT_REROLLS, DRAFT_ROLES,
    type DraftCupDifficulty, type DraftOption, type DraftPool, type DraftRole,
} from "@/engine/draft-cup"
import type { DraftCupSetup } from "@/engine/draft-cup-setup"
import { nextWeeklyChangeAt, ruleAllows, weeklyChallenge, weeklyChallengeForKey, type WeeklyChallenge } from "@/engine/weekly-challenge"
import { pastWeeklyBests, weeklyBest, type WeeklyRunRecord } from "@/lib/weekly-runs"
import { weeklyChangeText, weeklyLabel, weeklyRuleBody, weeklyRuleName } from "@/lib/weekly-text"
import { generateSeed } from "@/engine/rng"
import { clubIdentityClash } from "@/engine/team-creator"
import type { GameSave } from "@/engine/save-types"
import { PRESET_COLORS } from "@/types/team-creator"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { PlayerPortrait, TeamLogoImage } from "@/components/ui/asset-images"
import { CountryFlag } from "@/components/ui/CountryFlag"
import { Panel } from "@/src/components/ui/Panel"
import { ScreenHeader } from "@/src/components/ui/ScreenHeader"
import { toast } from "@/lib/toast"
import { debug } from "@/lib/debug-logger"
import { cn } from "@/lib/utils"
import { goBackOr } from "@/lib/navigation-back"

const SWATCHES = PRESET_COLORS.slice(0, 8)

type Picks = Partial<Record<DraftRole, DraftOption>>

/** A stored deal's picks, as the options they name. */
const picksOf = (deal: DraftCupDeal): Picks => {
    const picked: Picks = {}
    for (const role of DRAFT_ROLES) {
        const option = deal.pool[role].find(o => o.playerId === deal.picks[role])
        if (option) picked[role] = option
    }
    return picked
}
const pickIds = (picks: Picks) => Object.fromEntries(DRAFT_ROLES.filter(r => picks[r]).map(r => [r, picks[r]!.playerId]))

export function DraftCupScreen({ weekly = false }: { weekly?: boolean }) {
    const router = useRouter()
    /** This week's challenge, fixed when the screen opens (a run that starts on Sunday night keeps its week). */
    const [challenge] = useState<WeeklyChallenge | null>(() => weekly ? weeklyChallenge() : null)
    const budget = challenge?.rule.budget ?? DRAFT_BUDGET
    const allow = challenge ? (p: { age?: number }) => ruleAllows(challenge.rule, p) : undefined
    const ageRule = challenge?.rule.maxAge != null || challenge?.rule.minAge != null
    const { initializeNewGame } = useGameStore(useShallow(s => ({ initializeNewGame: s.initializeNewGame })))

    const [managerName, setManagerName] = useState("")
    const [teamName, setTeamName] = useState(() => t("dc.defaultTeam"))
    const [shortName, setShortName] = useState("DRF")
    const [swatch, setSwatch] = useState(0)
    const [difficulty, setDifficulty] = useState<DraftCupDifficulty>(() => challenge?.rule.difficulty ?? "pro")
    const [step, setStep] = useState<"setup" | "draft">("setup")
    const [world, setWorld] = useState<GameSave | null>(null)
    const [opponentIds, setOpponentIds] = useState<string[]>([])
    const [pool, setPool] = useState<DraftPool | null>(null)
    const [picks, setPicks] = useState<Picks>({})
    const [rerolls, setRerolls] = useState(weekly ? 0 : DRAFT_REROLLS)
    /** Difficulty the current pool was dealt for: going Back keeps the deal, so Back is not a free reroll. */
    const [dealtFor, setDealtFor] = useState<DraftCupDifficulty | null>(null)
    /** Every deal so far, by difficulty: switching away and back restores it instead of dealing a fresh pool (START-19). */
    const dealsRef = useRef<Partial<Record<DraftCupDifficulty, { opponentIds: string[]; pool: DraftPool; picks: Picks }>>>({})
    const [busy, setBusy] = useState<null | "world" | "start">(null)
    const startingRef = useRef(false)
    /** Seed of the world the pool is dealt from: kept with the board, so a reload rebuilds the same players. */
    const [worldSeed, setWorldSeed] = useState(() => challenge?.worldSeed ?? generateSeed())
    /** The stored board has been read (nothing is written over it before that). */
    const [restored, setRestored] = useState(false)
    /** START-50: the team name or tag is already a club in the world (so in the bracket too). */
    const [clash, setClash] = useState({ name: false, tag: false })
    /** START-84 (audit 28): the names were edited, so a too-short name is a mistake to flag, not a first-paint error. */
    const [namesTouched, setNamesTouched] = useState(false)

    // A reload reopens the setup or the draft board where the player left it.
    useEffect(() => {
        let cancelled = false
        const loaded = loadDraftCupBoard(weekly)
        // A weekly board from an earlier week is not this week's deal: only the names carry over.
        const board = loaded && challenge && loaded.worldSeed !== challenge.worldSeed
            ? { ...loaded, worldSeed: challenge.worldSeed, difficulty: challenge.rule.difficulty, rerolls: 0, step: "setup" as const, deal: undefined, otherDeals: undefined }
            : loaded
        if (!board) {
            setManagerName(loadCareerDraft()?.managerName ?? "")
            setRestored(true)
            return
        }
        setManagerName(board.managerName || (loadCareerDraft()?.managerName ?? ""))
        setTeamName(board.teamName)
        setShortName(board.shortName)
        setSwatch(board.swatch)
        setDifficulty(challenge?.rule.difficulty ?? board.difficulty)
        setRerolls(weekly ? 0 : board.rerolls)
        setWorldSeed(board.worldSeed)
        const stored = board.deal
        // The deal comes back on the setup step too, so a reload is never a free new pool.
        if (!stored) { setRestored(true); return }
        setBusy("world")
        buildDraftCupWorld(board.worldSeed).then(w => {
            if (cancelled) return
            setWorld(w)
            const playerIds = new Set(w.players.map(p => p.id)), teamIds = new Set(w.teams.map(tm => tm.id))
            if (dealFitsWorld(stored, playerIds, teamIds, challenge && { world: w, challenge })) {
                setOpponentIds(stored.opponentIds)
                setPool(stored.pool)
                setPicks(picksOf(stored))
                setDealtFor(stored.difficulty)
                setStep(board.step)
                // MODES-01 (audit 17): the other difficulties' deals come back too.
                for (const other of Object.values(board.otherDeals ?? {})) {
                    if (other && dealFitsWorld(other, playerIds, teamIds)) dealsRef.current[other.difficulty] = { opponentIds: other.opponentIds, pool: other.pool, picks: picksOf(other) }
                }
            }
        }).catch(err => {
            debug.error("Draft Cup world failed:", err)
        }).finally(() => {
            if (cancelled) return
            setBusy(null)
            setRestored(true)
        })
        return () => { cancelled = true }
    }, [weekly, challenge])

    useEffect(() => {
        if (!restored || startingRef.current) return
        // dealsRef is updated before the state that triggers this save (startDraft).
        const otherDeals = Object.fromEntries(DRAFT_CUP_DIFFICULTIES.filter(d => d !== dealtFor && dealsRef.current[d]).map(d => {
            const other = dealsRef.current[d]!
            return [d, { difficulty: d, opponentIds: other.opponentIds, pool: other.pool, picks: pickIds(other.picks) }]
        }))
        saveDraftCupBoard({
            version: 1, step, worldSeed, managerName, teamName, shortName, swatch, difficulty, rerolls,
            ...(pool && dealtFor ? { deal: { difficulty: dealtFor, opponentIds, pool, picks: pickIds(picks) } } : {}),
            ...(Object.keys(otherDeals).length ? { otherDeals } : {}),
        }, weekly)
    }, [restored, step, worldSeed, managerName, teamName, shortName, swatch, difficulty, rerolls, pool, dealtFor, opponentIds, picks, weekly])

    const playersById = useMemo(() => new Map((world?.players ?? []).map(p => [p.id, p])), [world])
    const teamsById = useMemo(() => new Map((world?.teams ?? []).map(tm => [tm.id, tm])), [world])
    const pickList = DRAFT_ROLES.map(r => picks[r]).filter((o): o is DraftOption => !!o)
    const spent = draftSpent(pickList)
    const left = budget - spent
    const complete = pickList.length === DRAFT_ROLES.length && spent <= budget
    const nameOk = managerName.trim().length >= 2 && teamName.trim().length >= 2 && shortName.trim().length >= 2
    const colors = SWATCHES[swatch]
    const fieldStrength = opponentIds.length
        ? opponentIds.reduce((s, id) => s + clubStrength(teamsById.get(id)!, playersById as never), 0) / opponentIds.length
        : 0
    const fiveStrength = pickList.length ? pickList.reduce((s, o) => s + o.overall, 0) / pickList.length : 0

    const deal = (w: GameSave, diff: DraftCupDifficulty) => {
        const byId = new Map(w.players.map(p => [p.id, p]))
        const field = pickCupField(w.teams, byId as never, diff, challenge?.fieldSeed ?? generateSeed())
        setOpponentIds(field)
        setPool(buildDraftPool(w.players, w.teams, field, challenge?.poolSeed ?? generateSeed(), allow))
        setPicks({})
        setDealtFor(diff)
    }

    const startDraft = async () => {
        if (!nameOk || busy) return
        setBusy("world")
        try {
            const w = world ?? await buildDraftCupWorld(worldSeed)
            setWorld(w)
            // The placeholder club is replaced by the drafted side, so its name is free.
            const found = clubIdentityClash(teamName, shortName, w.teams.filter(tm => tm.id !== w.playerTeamId))
            setClash(found)
            if (found.name || found.tag) return
            // A new difficulty needs a new field; the reroll count carries over.
            // A difficulty dealt before gets its old deal back (no free reroll).
            if (!pool || dealtFor !== difficulty) {
                if (pool && dealtFor) dealsRef.current[dealtFor] = { opponentIds, pool, picks }
                const earlier = dealsRef.current[difficulty]
                if (earlier) {
                    setOpponentIds(earlier.opponentIds)
                    setPool(earlier.pool)
                    setPicks(earlier.picks)
                    setDealtFor(difficulty)
                } else deal(w, difficulty)
            }
            setStep("draft")
        } catch (err) {
            debug.error("Draft Cup world failed:", err)
            toast.error(t("dc.err.load"), { description: t("dc.err.loadBody") })
        } finally {
            setBusy(null)
        }
    }

    const reroll = () => {
        if (!world || rerolls <= 0 || weekly) return
        setPool(buildDraftPool(world.players, world.teams, opponentIds, generateSeed()))
        setPicks({})
        setRerolls(r => r - 1)
    }

    const choose = (option: DraftOption) => {
        setPicks(prev => {
            if (prev[option.role]?.playerId === option.playerId) { const next = { ...prev }; delete next[option.role]; return next }
            return { ...prev, [option.role]: option }
        })
    }

    const startCup = async () => {
        if (!world || !complete || startingRef.current) return
        startingRef.current = true
        setBusy("start")
        const setup: DraftCupSetup = {
            teamName: teamName.trim(),
            shortName: shortName.trim(),
            primaryColor: colors.primary,
            secondaryColor: colors.secondary,
            difficulty,
            budget,
            picks: DRAFT_ROLES.map(role => ({ playerId: picks[role]!.playerId, role, price: picks[role]!.price })),
            opponentIds,
            ...(challenge ? { weekly: { key: challenge.key, rule: challenge.rule.id } } : {}),
        }
        try {
            await initializeNewGame(managerName.trim(), world.playerTeamId, undefined, { draftCup: { world: structuredClone(world), setup } })
            if (useGameStore.getState().error) throw Error(useGameStore.getState().error!)
            clearCareerDraft()
            // WEEKLY-06 / NEWPLAYER-12 (audit 28): "Try again" keeps the side; the week's deal is dealt again.
            if (weekly) saveDraftCupBoard(sideOnlyBoard({ version: 1, step, worldSeed, managerName: managerName.trim(), teamName: teamName.trim(), shortName: shortName.trim(), swatch, difficulty, rerolls: 0 }), true)
            else clearDraftCupBoard()
            // Replace: Back/Escape from Home must not reopen the draft (START-05).
            router.replace("/")
        } catch (err) {
            debug.error("Draft Cup start failed:", err)
            toast.error(t("dc.err.start"), { description: t("dc.err.startBody") })
            startingRef.current = false
            setBusy(null)
        }
    }

    if (step === "setup") {
        return (
            <div className="mx-auto flex min-h-dvh w-full max-w-[880px] flex-col gap-6 bg-ink px-8 py-8 [@media(max-height:800px)]:gap-4 [@media(max-height:800px)]:py-6">
                {/* START-40: back to where the player came from (main menu or New career), never out of the app.
                    MODES-01 (audit 17): the board is kept, so coming back is not a fresh pool. */}
                <button type="button" onClick={() => { saveCareerDraft({ step: "welcome" }); goBackOr(router, "/main-menu") }} className="inline-flex w-fit items-center gap-2 rounded-sm text-sm font-medium text-ink-3 hover:text-ink-1">
                    <ArrowLeft size={16} /> {t("ng.back")}
                </button>
                {challenge
                    ? <ScreenHeader eyebrow={t("wch.step1", { week: weeklyLabel(challenge) })} title={t("wch.title")}
                        subtitle={t("wch.subtitle", { budget })} />
                    : <ScreenHeader eyebrow={t("dc.step1")} title={t("dc.title")}
                        subtitle={t("dc.subtitle", { budget: DRAFT_BUDGET })} />}

                <Panel title={t("dc.yourSide")}>
                    <div className="grid gap-4 sm:grid-cols-[1fr_160px]">
                        <label className="space-y-1.5">
                            <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{t("ng.managerName")}</span>
                            <Input value={managerName} maxLength={32} onChange={e => { setManagerName(e.target.value); setNamesTouched(true) }} placeholder={t("ng.namePlaceholder")} className="h-10" />
                        </label>
                        <div />
                        <label className="space-y-1.5">
                            <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{t("ct.teamName")}</span>
                            <Input value={teamName} maxLength={28} aria-invalid={clash.name || undefined} onChange={e => { setTeamName(e.target.value); setNamesTouched(true); if (clash.name) setClash(c => ({ ...c, name: false })) }} className="h-10" />
                            {clash.name && <span className="block text-xs font-medium text-negative">{t("ct.err.teamTaken")}</span>}
                        </label>
                        <label className="space-y-1.5">
                            <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{t("dc.tag")}</span>
                            {/* START-66: filter first, then cap at five. */}
                            <Input value={shortName} aria-invalid={clash.tag || undefined} onChange={e => { setShortName(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 5)); setNamesTouched(true); if (clash.tag) setClash(c => ({ ...c, tag: false })) }} className="h-10 uppercase" />
                            <span className="block text-xs text-ink-3">{t("ct.tagHint")}</span>
                            {clash.tag && <span className="block text-xs font-medium text-negative">{t("ct.err.tagTaken")}</span>}
                        </label>
                    </div>
                    <div className="mt-4 flex flex-wrap items-center gap-3">
                        <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{t("dc.colours")}</span>
                        <div role="radiogroup" aria-label={t("dc.teamColours")} className="flex flex-wrap gap-2">
                            {SWATCHES.map((c, i) => (
                                <button key={c.primary} type="button" role="radio" aria-checked={i === swatch} aria-label={t("dc.colourN", { n: i + 1 })} onClick={() => setSwatch(i)}
                                    className={cn("h-8 w-8 rounded-full border-2 transition-transform", i === swatch ? "scale-110 border-ink-1" : "border-transparent hover:scale-105")}
                                    style={{ background: `linear-gradient(135deg, ${c.primary} 50%, ${c.secondary} 50%)` }} />
                            ))}
                        </div>
                    </div>
                </Panel>

                {challenge ? <WeeklyRulePanel challenge={challenge} /> : <Panel title={t("ng.difficulty")}>
                    <div role="radiogroup" aria-label={t("ng.difficulty")} className="grid gap-3 sm:grid-cols-3">
                        {DRAFT_CUP_DIFFICULTIES.map(d => {
                            const info = DRAFT_CUP_DIFFICULTY[d]
                            const on = d === difficulty
                            return (
                                <button key={d} type="button" role="radio" aria-checked={on} onClick={() => setDifficulty(d)}
                                    className={cn("rounded-md border p-3 text-left transition-colors", on ? "border-gold bg-raised" : "border-line hover:border-ink-3")}>
                                    <span className="flex items-baseline justify-between gap-2">
                                        <span className="font-display text-xl font-bold uppercase tracking-[0.02em] text-ink-1">{t(`dc.diff.${d}`)}</span>
                                        <span className="text-xs tabular-nums text-ink-3">{t("dc.score", { n: info.scoreMultiplier.toLocaleString(intlLocale()) })}</span>
                                    </span>
                                    <span className="mt-1 block text-xs leading-relaxed text-ink-2">{t(`dc.diff.${d}.hint`)}</span>
                                </button>
                            )
                        })}
                    </div>
                </Panel>}

                {/* START-76 (audit 28): the only action stays on screen at 1280x720 and 1024x640 (as Create team, START-51). */}
                <div className="sticky bottom-0 z-10 -mx-2 flex items-center justify-between gap-4 border-t border-line bg-ink px-2 py-3">
                    <p className="text-xs text-ink-3">{t("dc.ownSave")}</p>
                    {!nameOk && <p className={cn("ml-auto text-right text-xs", namesTouched ? "text-caution" : "text-ink-3")}>{t("dc.namesShort")}</p>}
                    <Button onClick={startDraft} disabled={!nameOk || !!busy || !restored} aria-busy={busy === "world" || undefined} className="h-12 px-6 font-display text-xl font-bold tracking-[0.04em]">
                        {busy === "world" ? <><Loader2 className="animate-spin" /> {t("dc.building")}</> : t("dc.startDraft")}
                    </Button>
                </div>
            </div>
        )
    }

    return (
        <div className="mx-auto flex h-dvh w-full max-w-[1680px] flex-col gap-4 bg-ink px-8 py-6">
            <ScreenHeader eyebrow={challenge ? t("wch.step2", { rule: weeklyRuleName(challenge.rule) }) : t("dc.step2", { difficulty: t(`dc.diff.${difficulty}`) })} title={t("dc.draftTitle")}
                // WEEKLY-03 (audit 28): a narrower subtitle keeps Back on the title row (the rule is in the eyebrow
                // and on the setup), so the opponents list keeps its height.
                subtitle={<span className="block max-w-[720px]">{challenge ? `${t("dc.draftSub")} ${t("wch.fixedPool")}` : t("dc.draftSub")}</span>}
                aside={
                    <>
                        <Button variant="ghost" onClick={() => setStep("setup")} className="gap-2"><ArrowLeft size={16} /> {t("ng.back")}</Button>
                        {!challenge && <Button variant="outline" onClick={reroll} disabled={rerolls <= 0} className="gap-2">
                            <RefreshCw size={15} /> {t("dc.newPool", { n: rerolls })}
                        </Button>}
                    </>
                } />

            <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
                <div className="min-h-0 space-y-4 overflow-y-auto pr-1">
                    {pool && DRAFT_ROLES.map(role => (
                        <Panel key={role} title={t(`dc.role.${role}`)} padded={false}
                            actions={picks[role] ? <span className="text-xs font-semibold text-gold">{picks[role]!.nickname}</span> : <span className="text-xs text-ink-3">{t("dc.pickOne")}</span>}>
                            <ul className="grid grid-cols-2 gap-2 p-3 md:grid-cols-3 2xl:grid-cols-6">
                                {pool[role].map(o => {
                                    const p = playersById.get(o.playerId)
                                    const selected = picks[role]?.playerId === o.playerId
                                    const room = left + (picks[role]?.price ?? 0)
                                    const affordable = o.price <= room
                                    const club = o.fromTeamId ? teamsById.get(o.fromTeamId) : undefined
                                    return (
                                        <li key={o.playerId}>
                                            <button type="button" onClick={() => (affordable || selected) && choose(o)} aria-pressed={selected} aria-disabled={!affordable && !selected}
                                                title={!affordable && !selected ? tn("dc.overBudget", o.price - room) : undefined}
                                                className={cn("flex h-full w-full flex-col gap-2 rounded-md border p-2.5 text-left transition-colors",
                                                    selected ? "border-gold bg-raised" : "border-line hover:border-ink-3",
                                                    !affordable && !selected && "cursor-not-allowed opacity-45 hover:border-line")}>
                                                <span className="flex items-center gap-2">
                                                    <span className="h-9 w-9 shrink-0 overflow-hidden rounded bg-raised">
                                                        <PlayerPortrait src={p?.portraitPath} seed={o.playerId} alt={o.nickname} size={36} />
                                                    </span>
                                                    <span className="min-w-0">
                                                        <span className="block truncate text-sm font-semibold text-ink-1">{o.nickname}</span>
                                                        <span className="flex items-center gap-1 text-xs text-ink-3">
                                                            {/* WEEKLY-16 (audit 28): on an age week the age is the rule, so it says what it is. */}
                                                            {p?.nationality && <CountryFlag country={p.nationality} size={11} />} {ageRule && p?.age != null ? t("player.ageYrs", { age: p.age }) : p?.age}
                                                        </span>
                                                    </span>
                                                    {selected && <Check size={16} className="ml-auto shrink-0 text-gold" aria-hidden="true" />}
                                                </span>
                                                <span className="truncate text-xs text-ink-3">{club?.name ?? t("dc.freeAgent")}</span>
                                                <span className="mt-auto flex items-end justify-between gap-2">
                                                    <span title={t("dc.ovrHint")}>
                                                        <span className="block text-[10px] font-semibold uppercase tracking-[0.08em] text-ink-3">{t("common.ovr")}</span>
                                                        <span className="font-display text-2xl font-bold leading-none tabular-nums text-ink-1">{o.overall}</span>
                                                    </span>
                                                    {/* MODES-15: the chip is the price in draft points; say so. */}
                                                    <span title={t("dc.priceHint")} className="text-right">
                                                        <span className="block text-[10px] font-semibold uppercase tracking-[0.08em] text-ink-3">{t("dc.price")}</span>
                                                        <span className={cn("rounded px-1.5 py-0.5 text-sm font-bold tabular-nums", selected ? "bg-gold text-ink" : "bg-raised text-ink-1")}>{o.price}</span>
                                                    </span>
                                                </span>
                                            </button>
                                        </li>
                                    )
                                })}
                            </ul>
                        </Panel>
                    ))}
                </div>

                {/* START-41 / MODES-02 (audit 17): Start the cup stays on screen down to 1024x640.
                    WEEKLY-03 / NEWPLAYER-16 / MODES-16 (audit 28): the opponents list keeps a floor of three
                    rows (the side and the list scroll together below it), and on short windows the pick list
                    leaves the side card (each role's header shows the pick), so all seven fit at 1280x720. */}
                <aside className="flex min-h-0 flex-col gap-4">
                    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
                    <Panel className="shrink-0" title={teamName} actions={<span className="text-xs text-ink-3">{shortName}</span>}>
                        <div>
                            <div className="flex items-baseline justify-between">
                                <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{t("dc.budget")}</span>
                                <span className={cn("font-display text-2xl font-bold tabular-nums", left < 0 ? "text-negative" : "text-ink-1")}>{spent} / {budget}</span>
                            </div>
                            <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-raised" role="meter" aria-label={t("dc.pointsSpent")} aria-valuemin={0} aria-valuemax={budget} aria-valuenow={spent}>
                                <div className="h-full bg-gold transition-[width]" style={{ width: `${Math.min(100, (spent / budget) * 100)}%` }} />
                            </div>
                        </div>
                        <ul className="mt-4 space-y-1.5 [@media(max-height:820px)]:hidden">
                            {DRAFT_ROLES.map(role => (
                                <li key={role} className="flex items-center justify-between gap-2 text-sm">
                                    <span className="text-ink-3">{t(`dc.role.${role}`)}</span>
                                    {picks[role]
                                        ? <span className="flex items-center gap-2 font-semibold text-ink-1">{picks[role]!.nickname}<span className="tabular-nums text-ink-3">{picks[role]!.price}</span></span>
                                        : <span className="text-ink-3">–</span>}
                                </li>
                            ))}
                        </ul>
                        <p className="mt-4 border-t border-line pt-3 text-xs leading-relaxed text-ink-3">
                            {/* MODES-16 (audit 28): no "OVR –" before the first pick. */}
                            {fiveStrength ? t("dc.fiveVs", { five: fiveStrength.toFixed(0), field: fieldStrength.toFixed(0) }) : t("dc.fieldVs", { field: fieldStrength.toFixed(0) })}
                        </p>
                    </Panel>

                    <Panel title={`${t("dc.opponents")} · ${opponentIds.length}`} padded={false} className="flex min-h-[140px] flex-1 flex-col overflow-hidden" bodyClassName="min-h-0 flex-1 overflow-y-auto">
                        <ul>
                            {opponentIds.map(id => {
                                const club = teamsById.get(id)
                                if (!club) return null
                                return (
                                    <li key={id} className="flex h-8 items-center gap-2.5 border-b border-line px-4 last:border-b-0">
                                        <TeamLogoImage src={club.logoPath} alt="" size={20} />
                                        <span className="min-w-0 flex-1 truncate text-sm text-ink-1">{club.name}</span>
                                        <span className="text-xs tabular-nums text-ink-3" title={t("dc.ovrHint")}>{clubStrength(club, playersById as never).toFixed(0)}</span>
                                    </li>
                                )
                            })}
                        </ul>
                    </Panel>
                    </div>

                    <Button onClick={startCup} disabled={!complete || !!busy} aria-busy={busy === "start" || undefined} className="h-12 w-full shrink-0 font-display text-xl font-bold tracking-[0.04em]">
                        {busy === "start" ? <><Loader2 className="animate-spin" /> {t("ng.starting")}</> : complete ? t("dc.startCup") : t("dc.pickMore", { n: DRAFT_ROLES.length - pickList.length })}
                    </Button>
                </aside>
            </div>
        </div>
    )
}

/** Weekly Challenge: this week's rule, when the next one starts, and the best run on this device. */
function WeeklyRulePanel({ challenge }: { challenge: WeeklyChallenge }) {
    const [best, setBest] = useState<number | null>(null)
    // WEEKLY-15 (audit 28): next week's rule (the rotation is fixed) and the bests of earlier weeks.
    const [past, setPast] = useState<WeeklyRunRecord[]>([])
    useEffect(() => {
        setBest(weeklyBest(challenge.key)?.score ?? null)
        setPast(pastWeeklyBests(challenge.key))
    }, [challenge.key])
    const next = weeklyChallenge(nextWeeklyChangeAt(challenge))
    return (
        <Panel title={t("wch.rule")}>
            <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0 flex-1">
                    <p className="font-display text-2xl font-bold uppercase tracking-[0.02em] text-ink-1">{weeklyRuleName(challenge.rule)}</p>
                    <p className="mt-1 text-sm leading-relaxed text-ink-2">{weeklyRuleBody(challenge.rule)}</p>
                    <p className="mt-2 text-xs text-ink-3">{t("wch.difficulty", { difficulty: t(`dc.diff.${challenge.rule.difficulty}`) })} · {t("wch.next", { date: weeklyChangeText(challenge) })}</p>
                    <p className="mt-1 text-xs text-ink-3">{t("wch.nextWeek", { rule: weeklyRuleName(next.rule) })}</p>
                </div>
                <div className="text-right">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{t("wch.best")}</p>
                    {/* START-84 / WEEKLY-12 (audit 28): words, not a lone dash, before the first run. */}
                    {best != null
                        ? <p className="font-display text-3xl font-bold leading-none tabular-nums text-ink-1">{best}</p>
                        : <p className="mt-1 text-sm text-ink-3">{t("wch.noRun")}</p>}
                </div>
            </div>
            {past.length > 0 && (
                <div className="mt-3 border-t border-line pt-3">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{t("wch.pastWeeks")}</p>
                    <ul className="mt-1.5 space-y-1">
                        {past.map(run => {
                            const week = weeklyChallengeForKey(run.week)
                            return (
                                <li key={run.week} className="flex items-baseline justify-between gap-3 text-sm">
                                    <span className="min-w-0 truncate text-ink-2">{week ? `${weeklyLabel(week)} · ${weeklyRuleName(week.rule)}` : run.week}</span>
                                    <span className="shrink-0 font-semibold tabular-nums text-ink-1">{run.score}</span>
                                </li>
                            )
                        })}
                    </ul>
                </div>
            )}
        </Panel>
    )
}
