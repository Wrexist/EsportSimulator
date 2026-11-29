"use client"
import { Trans } from "@/lib/trans"
import { formatDecimal, formatPercent, t, tn } from "@/lib/i18n"

import { LoadChip } from "@/components/squad/LoadChip"
import React, { useCallback, useMemo, useState } from "react"
import Link from "next/link"
import dynamic from "next/dynamic"
import { useRouter } from "next/navigation"
import { ArrowUpRight, Crosshair, Repeat2 } from "lucide-react"
import { useShallow } from "zustand/react/shallow"
import { useGameStore } from "@/store/game-store"
import { useCurrentTeam } from "@/hooks/useCurrentTeam"
import { DrillManager } from "@/engine/drill-manager"
import { potentialOvr } from "@/lib/potential-ovr"
import type { PlayerSaveData } from "@/engine/save-types"
import type { CustomTactics } from "@/types"
import { cn } from "@/lib/utils"
import { formatCurrency } from "@/lib/utils-extended"
import { toast } from "@/lib/toast"
import { Button } from "@/components/ui/button"
import { PlayerPortrait } from "@/components/ui/asset-images"
import { Panel } from "@/src/components/ui/Panel"
import { RoleTag } from "@/src/components/ui/RoleTag"
import { Kpi, KpiStrip } from "@/src/components/ui/Kpi"
import { ScreenHeader } from "@/src/components/ui/ScreenHeader"
import { Meter } from "@/src/components/ui/Meter"
import { focusLabel as weeklyFocusLabel, drillStatLabel, statLabel, stopRetrainingText, trainingModifiers } from "@/components/training/weekly-training"
import { storedText } from "@/lib/stored-text"
import { drillClubFactors, drillGainsForPlayer, isMoraleDrill, moraleDrillUsed, type DrillContext } from "@/engine/drill-gains"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"

const RoleTrainingModal = dynamic(() => import("@/components/training/RoleTrainingModal").then(m => m.RoleTrainingModal), { ssr: false })
const WeaponTrainingModal = dynamic(() => import("@/components/training/WeaponTrainingModal").then(m => m.WeaponTrainingModal), { ssr: false })
const PlaybookEditor = dynamic(() => import("@/components/tactics/PlaybookEditor").then(m => m.PlaybookEditor), { ssr: false })
const TacticalLoadoutEditor = dynamic(() => import("@/components/match/TacticalLoadoutEditor").then(m => m.TacticalLoadoutEditor), { ssr: false })

/** Team drills refuse to run when an eligible player is at or above this fatigue (team-drills-slice). */
const EXHAUSTION_THRESHOLD = 90
const STRATEGIES = ["ECO", "FORCE", "SEMIBUY", "FULL", "DOUBLE AWP"] as const

function fatigueTone(fatigue: number) {
    if (fatigue >= EXHAUSTION_THRESHOLD) return "negative" as const
    if (fatigue >= 60) return "caution" as const
    return "neutral" as const
}

/**
 * Week hub → Training tab: what runs outside the weekly update — team drills
 * (apply at once, use a slot), individual programmes (role retraining, paid
 * weapon drills), the playbook of calls per map and the buy loadouts. Each player's weekly focus is set in
 * the week plan.
 */
export default function TrainingPage() {
    const { players, staff, currentWeek, cancelRoleTraining, startRoleTraining, runTeamDrill, customTactics, updateCustomTactic, activeMatchId } = useGameStore(useShallow(state => ({
        players: state.players,
        staff: state.staff,
        currentWeek: state.currentWeek,
        startRoleTraining: state.startRoleTraining,
        cancelRoleTraining: state.cancelRoleTraining,
        runTeamDrill: state.runTeamDrill,
        customTactics: state.customTactics,
        updateCustomTactic: state.updateCustomTactic,
        activeMatchId: state.activeMatchId,
    })))
    // Audit 28 MODES-15: in a pro career the staff run the team drills; the pro runs only his own programme.
    const proPlayerId = useGameStore(state => state.proCareer && state.proCareer.retiredWeek == null ? state.proCareer.playerId : null)
    const team = useCurrentTeam()
    const router = useRouter()
    const drills = DrillManager.getDrills()
    const [selectedDrill, setSelectedDrill] = useState(drills[0]?.id ?? "")
    const [trainingPlayer, setTrainingPlayer] = useState<PlayerSaveData | null>(null)
    const [weaponTrainingPlayer, setWeaponTrainingPlayer] = useState<PlayerSaveData | null>(null)
    const [editing, setEditing] = useState<{ strategy: keyof CustomTactics; side: "ct" | "t" } | null>(null)

    // Roster order, like Squad. Memoized: the global players list is ~1000 entries.
    const playersById = useMemo(() => new Map(players.map(p => [p.id, p])), [players])
    const roster = useMemo(() => {
        return (team?.rosterIds || []).map(id => playersById.get(id)).filter((p): p is PlayerSaveData => !!p && !p.isRetired)
    }, [playersById, team?.rosterIds])
    const mods = useMemo(() => trainingModifiers(team ?? undefined, staff, currentWeek), [team, staff, currentWeek])
    const roleTraining = useMemo(() => team?.activeRoleTraining || [], [team?.activeRoleTraining])
    const inRoleTraining = useCallback((id: string) => roleTraining.some(rt => rt.playerId === id), [roleTraining])

    const slotsUsed = team?.trainingSlotsUsed || 0
    const slotsMax = team?.maxTrainingSlots || 10
    const slotsLeft = Math.max(0, slotsMax - slotsUsed)
    const drillPlayers = roster.filter(p => !inRoleTraining(p.id))
    const exhausted = drillPlayers.find(p => (p.fatigue || 0) >= EXHAUSTION_THRESHOLD)
    const drill = drills.find(d => d.id === selectedDrill)
    // SQUAD-01/03: what a drill really adds to each player (engine/drill-gains.ts, the action's own rule).
    const drillCtx = useMemo<DrillContext | null>(() => team ? { team, staff, currentWeek, lookup: id => playersById.get(id) } : null, [team, staff, currentWeek, playersById])
    const drillClub = useMemo(() => drillCtx ? drillClubFactors(drillCtx.team, drillCtx.staff, drillCtx.currentWeek) : null, [drillCtx])
    const gainsOf = (p: PlayerSaveData, rewards: ReadonlyArray<{ stat: string; value: number }>) =>
        drillCtx && drillClub ? drillGainsForPlayer(p, rewards, drillCtx, drillClub).filter(g => g.amount >= 0.05) : []
    const drillBlock = !drill ? t("tr.block.pick")
        : activeMatchId ? t("tr.block.match")
            : slotsLeft === 0 ? t("tr.block.slots")
                : drillPlayers.length === 0 ? t("tr.block.nobody")
                    : exhausted && drill.fatigueCost > 0 ? t("tr.block.exhausted", { name: exhausted.nickname, n: Math.round(exhausted.fatigue) })
                        : isMoraleDrill(drill) && moraleDrillUsed(team ?? {}, currentWeek) ? t("tr.block.moraleWeek")
                            : null

    const runDrill = () => {
        if (!drill || drillBlock) return
        // SQUAD-03: read each player's gains before the drill changes him, for the toast.
        const before = drillPlayers.map(p => ({ name: p.nickname, gains: gainsOf(p, drill.rewards) }))
        const result = runTeamDrill(drill.id, drill.rewards.map(r => ({ stat: r.stat, amount: r.value })), drill.fatigueCost)
        if (result.success) {
            const lines = before.filter(b => b.gains.length).map(b => `${b.name} ${b.gains.map(g => `+${formatDecimal(g.amount, 1)} ${statLabel(g.stat)}`).join(", ")}`)
            const capped = before.filter(b => !b.gains.length).map(b => b.name)
            const description = [tn("tr.trained", drillPlayers.length), ...lines, ...(capped.length ? [t("tr.noGain", { names: capped.join(", ") })] : [])].join(" · ")
            toast.success(t(`tr.drill.${drill.id}`), { description })
        } else toast.error(t("tr.notRun"), { description: storedText(result.message) })
    }

    if (!team) {
        // The career store rehydrates after a full navigation.
        return <div role="status" className="mx-auto max-w-[1600px] py-10 text-sm text-ink-3">{t("tr.loadingSquad")}</div>
    }

    if (roster.length === 0) {
        return (
            <div className="mx-auto max-w-[1600px] space-y-6">
                <ScreenHeader eyebrow={t("tr.eyebrow")} title={t("tr.title")} />
                <Panel>
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <p className="text-sm text-ink-3">{t("tr.noPlayers")}</p>
                        <Button variant="outline" size="sm" asChild><Link href="/transfers">{t("tr.browse")}</Link></Button>
                    </div>
                </Panel>
            </div>
        )
    }

    const gainPct = Math.round((mods.general - 1) * 100)

    return (
        <div className="mx-auto max-w-[1600px] space-y-6 pb-16">
            <ScreenHeader
                eyebrow={t("tr.eyebrowWeek", { season: Math.ceil(Math.max(1, currentWeek) / 52), n: ((Math.max(1, currentWeek) - 1) % 52) + 1 })}
                title={t("tr.title")}
                subtitle={<Trans k="tr.subtitle" tags={{ link: x => <Link href="/week#training-focus" className="font-semibold text-ink-1 underline underline-offset-2">{x}</Link> }} />}
                aside={
                    <KpiStrip>
                        {!proPlayerId && <Kpi label={t("tr.kpi.slots")} value={slotsLeft} hint={t("tr.kpi.slotsOf", { n: slotsMax })} />}
                        <Kpi label={t("tr.kpi.bonus")} value={`+${formatPercent(gainPct)}`} hint={t("tr.kpi.bonusHint", { facility: t("fac.TRAINING.name") })} />
                        <Kpi label={t("tr.kpi.retraining")} value={roleTraining.length} hint={roleTraining.length ? t("tr.perWeek", { amount: formatCurrency(roleTraining.reduce((s, rt) => s + (rt.weeklyCost || 0), 0), "$", false) }) : t("tr.kpi.noOne")} />
                    </KpiStrip>
                }
            />

            {proPlayerId ? (
                <Panel title={t("tr.teamDrills")}>
                    <p className="text-sm text-ink-2" data-testid="training-pro-staff">{t("lv.proStaffRun")}</p>
                </Panel>
            ) : (
            <Panel
                title={t("tr.teamDrills")}
                actions={
                    <div className="flex items-center gap-3">
                        {drillBlock && drill && <span className="hidden text-xs text-caution md:inline">{drillBlock}</span>}
                        <Button size="sm" className="h-8 px-4" onClick={runDrill} disabled={!!drillBlock} title={drillBlock ?? undefined}>
                            {drill ? t("tr.run", { name: t(`tr.drill.${drill.id}`) }) : t("tr.runDrill")}
                        </Button>
                    </div>
                }
            >
                <p className="mb-3 text-sm text-ink-3">
                    {tn("tr.drillIntro", drillPlayers.length)}
                </p>
                <div role="radiogroup" aria-label={t("tr.teamDrills")} className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
                    {drills.map(d => {
                        const selected = d.id === selectedDrill
                        return (
                            <button
                                key={d.id}
                                type="button"
                                role="radio"
                                aria-checked={selected}
                                onClick={() => setSelectedDrill(d.id)}
                                className={cn(
                                    "rounded-md border px-3 py-2.5 text-left transition-colors duration-150",
                                    selected ? "border-gold bg-hover" : "border-line bg-raised hover:border-line-strong",
                                )}
                            >
                                <span className="flex items-baseline justify-between gap-2">
                                    {/* Wraps rather than truncates: long translated drill names were cut at 1280 (I18N-16). */}
                                    <span className="min-w-0 text-sm font-semibold leading-snug text-ink-1">{t(`tr.drill.${d.id}`)}</span>
                                    <span className={cn("shrink-0 text-xs tabular-nums", d.fatigueCost < 0 ? "text-positive" : "text-ink-3")}>
                                        {t("tr.fatigue", { n: d.fatigueCost > 0 ? `+${d.fatigueCost}` : d.fatigueCost === 0 ? "±0" : `−${Math.abs(d.fatigueCost)}` })}
                                    </span>
                                </span>
                                <span className="mt-1.5 flex flex-wrap gap-1">
                                    {d.rewards.map(r => {
                                        // SQUAD-03: how many of the drilled players this reward still moves.
                                        const open = drillPlayers.filter(p => gainsOf(p, [r]).length > 0).length
                                        const partial = drillPlayers.length > 0 && open < drillPlayers.length
                                        return (
                                            <span key={r.stat} className={cn("rounded-sm bg-shell px-1.5 py-0.5 text-xs", open === 0 && drillPlayers.length > 0 ? "text-ink-3" : "text-ink-2")}
                                                title={partial ? t("tr.belowCeiling", { n: open, total: drillPlayers.length }) : undefined}>
                                                +{r.value} {drillStatLabel(r.stat)}{partial && <span className="tabular-nums text-ink-3"> · {open}/{drillPlayers.length}</span>}
                                            </span>
                                        )
                                    })}
                                </span>
                            </button>
                        )
                    })}
                </div>
                {drill && <p className="mt-3 text-sm text-ink-3"><span className="font-semibold text-ink-2">{t(`tr.drill.${drill.id}`)}.</span> {t(`tr.drill.${drill.id}.desc`)}</p>}
            </Panel>
            )}

            <Panel
                title={t("tr.programmes")}
                actions={<Link href="/week#training-focus" className="inline-flex items-center gap-1 text-xs font-semibold text-ink-3 hover:text-ink-1">{t("tr.weeklyFocus")} <ArrowUpRight size={12} /></Link>}
                padded={false}
            >
                <div className="overflow-x-auto">
                    <table data-slot="table" className="w-full min-w-[920px] border-collapse text-left">
                        <thead data-slot="table-header">
                            <tr className="border-b border-line">
                                <th data-slot="table-head" className="pl-4">{t("tr.col.player")}</th>
                                <th data-slot="table-head" className="px-3">{t("tr.col.role")}</th>
                                <th data-slot="table-head" className="px-3" title={t("tr.col.loadTip")}>{t("tr.col.load")}</th>
                                <th data-slot="table-head" className="px-3">{t("tr.col.thisWeek")}</th>
                                <th data-slot="table-head" className="pr-4 text-right"><span className="sr-only">{t("tr.col.actions")}</span></th>
                            </tr>
                        </thead>
                        <tbody>
                            {roster.map(p => {
                                const retraining = roleTraining.find(rt => rt.playerId === p.id)
                                const fatigue = Math.round(p.fatigue || 0)
                                const focusLabel = weeklyFocusLabel(p.trainingFocus || "BALANCED")
                                return (
                                    <tr key={p.id} data-slot="table-row" className="h-14 border-b border-line last:border-0">
                                        <td className="py-2 pl-4 pr-3">
                                            <button type="button" onClick={() => router.push(`/player/${p.id}`)} className="group flex min-w-0 items-center gap-3 text-left">
                                                <span className="h-9 w-9 shrink-0 overflow-hidden rounded bg-raised">
                                                    <PlayerPortrait src={p.portraitPath} seed={p.id} alt={p.nickname} size={36} />
                                                </span>
                                                <span className="min-w-0">
                                                    <span className="block truncate text-[15px] font-semibold text-ink-1 group-hover:text-gold">{p.nickname}</span>
                                                    <span className="block text-xs text-ink-3">{t("tr.lvlPotential", { level: p.level || 1, potential: potentialOvr(p, currentWeek) })}</span>
                                                </span>
                                            </button>
                                        </td>
                                        <td className="px-3"><RoleTag role={p.role} /></td>
                                        <td className="px-3">
                                            <div className="flex items-center gap-2">
                                                <Meter value={fatigue} label={t("tr.fatigueLabel")} tone={fatigueTone(fatigue)} />
                                                <LoadChip player={p} />
                                            </div>
                                        </td>
                                        <td className="px-3 text-sm">
                                            {retraining
                                                ? <span className="text-ink-2">{t("tr.retrainingLine", { role: t(`tr.role.${retraining.targetRole}`), done: retraining.weeksCompleted, total: retraining.totalWeeks, cost: formatCurrency(retraining.weeklyCost || 0, "$", false) })}</span>
                                                : <span className="text-ink-3"><Trans k="tr.weeklyFocusLine" params={{ focus: focusLabel }} tags={{ b: x => <span className="text-ink-2">{x}</span> }} /></span>}
                                        </td>
                                        <td className="pr-4">
                                            {(!proPlayerId || p.id === proPlayerId) && <div className="flex items-center justify-end gap-2">
                                                <Button size="sm" variant="outline" className="h-8 gap-1.5 px-2.5 text-xs" onClick={() => setWeaponTrainingPlayer(p)} disabled={!!p.injury}
                                                    title={p.injury ? t("tr.injured", { type: p.injury.type }) : t("tr.paidWeapon")}>
                                                    <Crosshair size={13} /> {t("tr.weapons")}
                                                </Button>
                                                {retraining ? (
                                                    // SQUAD-20: stopping settles money and loses the weeks done; confirm it.
                                                    <ConfirmDialog
                                                        title={t("tr.stopTitle", { name: p.nickname })}
                                                        description={stopRetrainingText(retraining)}
                                                        confirmText={t("tr.stop")}
                                                        destructive
                                                        onConfirm={() => { cancelRoleTraining(p.id); toast.success(t("tr.cancelled"), { description: t("tr.cancelledBody", { name: p.nickname }) }) }}
                                                    >
                                                        <Button size="sm" variant="ghost" className="h-8 px-2.5 text-xs">
                                                            {t("tr.stop")}
                                                        </Button>
                                                    </ConfirmDialog>
                                                ) : (
                                                    <Button size="sm" variant="outline" className="h-8 gap-1.5 px-2.5 text-xs" onClick={() => setTrainingPlayer(p)} disabled={!!p.injury || !!p.secondaryRole}
                                                        title={p.secondaryRole ? t("tr.twoRoles") : p.injury ? t("tr.injured", { type: p.injury.type }) : t("tr.eightWeek")}>
                                                        <Repeat2 size={13} /> {t("tr.retrain")}
                                                    </Button>
                                                )}
                                            </div>}
                                        </td>
                                    </tr>
                                )
                            })}
                        </tbody>
                    </table>
                </div>
                <p className="border-t border-line px-4 py-3 text-xs leading-relaxed text-ink-3">
                    {t("tr.programmesNote")}
                </p>
            </Panel>

            <div id="playbook" className="scroll-mt-20"><PlaybookEditor /></div>

            <Panel title={t("tr.loadouts")} actions={<span className="text-xs text-ink-3">{t("tr.loadoutsNote")}</span>} padded={false}>
                <table data-slot="table" className="w-full border-collapse text-left">
                    <thead data-slot="table-header">
                        <tr className="border-b border-line">
                            <th data-slot="table-head" className="pl-4">{t("tr.col.buy")}</th>
                            <th data-slot="table-head" className="px-3"><Trans k="tr.ctSide" tags={{ ct: x => <span className="text-side-ct">{x}</span> }} /></th>
                            <th data-slot="table-head" className="pr-4"><Trans k="tr.tSide" tags={{ t: x => <span className="text-side-t">{x}</span> }} /></th>
                        </tr>
                    </thead>
                    <tbody>
                        {STRATEGIES.map(strat => (
                            <tr key={strat} data-slot="table-row" className="h-12 border-b border-line last:border-0">
                                <td className="pl-4 text-sm font-semibold text-ink-1">{t(`tr.buy.${strat}`)}</td>
                                {(["ct", "t"] as const).map(side => (
                                    <td key={side} className={side === "ct" ? "px-3" : "pr-4"}>
                                        <Button size="sm" variant="outline" className="h-8 px-3 text-xs" onClick={() => setEditing({ strategy: strat, side })}>
                                            {t("tr.editLoadout", { side: side.toUpperCase() })}
                                        </Button>
                                    </td>
                                ))}
                            </tr>
                        ))}
                    </tbody>
                </table>
            </Panel>

            {trainingPlayer && (
                <RoleTrainingModal
                    player={trainingPlayer}
                    isOpen={!!trainingPlayer}
                    onClose={() => setTrainingPlayer(null)}
                    onStartTraining={role => {
                        const result = startRoleTraining(trainingPlayer.id, role)
                        if (result.success) {
                            setTrainingPlayer(null)
                            toast.success(t("tr.started"), { description: storedText(result.message) })
                        } else {
                            toast.error(t("tr.couldNotStart"), { description: storedText(result.message) })
                        }
                    }}
                    currentBudget={team.budget || 0}
                    trainingSlotsUsed={slotsUsed}
                    maxTrainingSlots={slotsMax}
                />
            )}

            {weaponTrainingPlayer && (
                <WeaponTrainingModal player={weaponTrainingPlayer} isOpen={!!weaponTrainingPlayer} onClose={() => setWeaponTrainingPlayer(null)} />
            )}

            {editing && (
                <div className="fixed inset-0 top-16 z-modal flex items-center justify-center bg-ink/80 p-4">
                    <TacticalLoadoutEditor
                        side={editing.side}
                        strategyId={editing.strategy}
                        config={customTactics[editing.strategy][editing.side]}
                        playerIds={roster.map(p => p.id)}
                        playerNames={roster.map(p => p.nickname)}
                        playerImages={roster.map(p => p.portraitPath || "")}
                        playerRoles={roster.map(p => String(p.role ?? ""))}
                        onSave={newConfig => {
                            updateCustomTactic(editing.strategy, editing.side, newConfig)
                            toast.success(t("tr.loadoutSaved"), { description: `${editing.strategy} (${editing.side.toUpperCase()})` })
                            setEditing(null)
                        }}
                        onClose={() => setEditing(null)}
                    />
                </div>
            )}
        </div>
    )
}
