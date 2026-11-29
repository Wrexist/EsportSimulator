"use client"
import { formatDecimal, formatPercent, t, tn } from "@/lib/i18n"
import { countryName } from "@/lib/country"

import { LoadChip } from "@/components/squad/LoadChip"
import { useGameStore } from "@/store/game-store"
import { useShallow } from "zustand/react/shallow"
import { useCurrentTeam } from "@/hooks/useCurrentTeam"
import { Button } from "@/components/ui/button"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { TeamLogoDisplay } from "@/components/ui/TeamLogoDisplay"
import { PlayerPortrait } from "@/components/ui/asset-images"
import { CountryFlag } from "@/components/ui/CountryFlag"
import { EmptyState } from "@/src/components/ui/EmptyState"
import { Panel } from "@/src/components/ui/Panel"
import { RatingChip } from "@/src/components/ui/RatingChip"
import { Meter } from "@/src/components/ui/Meter"
import { RoleTag } from "@/src/components/ui/RoleTag"
import { Kpi, KpiStrip } from "@/src/components/ui/Kpi"
import { ScreenHeader } from "@/src/components/ui/ScreenHeader"
import { TrophyCabinet } from "@/components/squad/TrophyCabinet"
import { DressingRoomPanel } from "@/components/squad/DressingRoomPanel"
import { PersonalityChips } from "@/components/player/PersonalityChips"
import { captainId } from "@/engine/personality"
import { SENIOR_ROSTER_MAX, squadFullMessage } from "@/engine/roster-rules"
import { PERSONALITY_TUNING } from "@/lib/balance-tuning"
import { AlertCircle, ArrowRightLeft, ArrowUpRight, Users, Plus, Star, CheckCircle2, Activity } from "lucide-react"
import dynamic from "next/dynamic"
const ChemistryMatrix = dynamic(() => import("@/components/squad/ChemistryMatrix"), { ssr: false })
import { motion, AnimatePresence } from "framer-motion"
import { useFocusTrap } from "@/lib/accessibility"
import { evaluatePlayer } from "@/engine/player-evaluation"
import { startingFiveOvr } from "@/lib/team-ovr"
import { potentialOvr } from "@/lib/potential-ovr"
import { potentialRevealText, promotionTerms } from "@/app/academy/_components/academy-facts"
import { visibleAcademyPotential } from "@/engine/academy-engine"
import { storedText } from "@/lib/stored-text"
import { playerEnergyPercent } from "@/lib/player-energy"
import { formatCurrency } from "@/lib/utils-extended"
import { cn } from "@/lib/utils"
import { useState, useMemo, useCallback, useEffect, memo, type KeyboardEvent, type ReactNode } from "react"
const SynergyChart = dynamic(() => import("@/components/squad/SynergyChart").then(m => m.SynergyChart), { ssr: false })
const SystemBonuses = dynamic(() => import("@/components/squad/SystemBonuses").then(m => m.SystemBonuses), { ssr: false })
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { ErrorBoundary } from "@/components/ui/error-boundary"

/** The actions column: pinned to the right edge with the panel behind it. */
const STICKY_ACTIONS = "sticky right-0 z-[1] w-36 bg-panel shadow-[-12px_0_12px_-12px_rgba(0,0,0,0.7)]"
/** SQUAD-17: its header cell takes the header row's colour and casts no shadow on the header. */
const STICKY_ACTIONS_HEAD = "sticky right-0 z-[1] w-36 bg-[var(--surface-800)]"

/** Contract weeks left → tone: red inside a month, amber inside a quarter. */
function contractTone(weeksLeft: number): string {
  if (weeksLeft <= 4) return "text-negative"
  if (weeksLeft <= 13) return "text-caution"
  return "text-ink-2"
}

type RosterRowProps = {
  player: any
  teamId: string
  index: number
  slot: number
  isCaptain: boolean
  isBench: boolean
  isSelected: boolean
  isSwapTarget: boolean
  weeksLeft: number
  salary: number
  retraining?: { weeksCompleted: number; totalWeeks: number }
  swapIdle: boolean
  /** False in a pro career: the coach picks the five (Audit 17 MODES-13). */
  canSwap: boolean
  onOpen: (playerId: string) => void
  onSwapInitiate: (index: number) => void
  onSwapExecute: (targetIndex: number) => void
  onSwapCancel: () => void
  onTreatInjury: (playerId: string) => void
}

// Module-level + memoized so a row only re-renders when its own props change.
const RosterRow = memo(function RosterRow({
  player, teamId, index, slot, isCaptain, isBench, isSelected, isSwapTarget, weeksLeft, salary, retraining, swapIdle, canSwap,
  onOpen, onSwapInitiate, onSwapExecute, onSwapCancel, onTreatInjury,
}: RosterRowProps) {
  const apps = player.personality?.apps
  const sittingOut = apps?.teamId === teamId && apps.regular && apps.benched >= PERSONALITY_TUNING.BENCH_MATCHES && !player.injury ? apps.benched as number : 0
  const activate = () => {
    if (isSwapTarget) onSwapExecute(index)
    else if (swapIdle) onOpen(player.id)
  }
  const onKeyDown = (e: KeyboardEvent<HTMLTableRowElement>) => {
    if (e.target !== e.currentTarget) return
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); activate() }
  }
  return (
    <tr
      data-slot="table-row"
      data-state={isSelected ? "selected" : undefined}
      tabIndex={0}
      aria-label={isSwapTarget ? t("squad.row.swapInto", { slot, name: player.nickname }) : t("squad.row.open", { name: player.nickname })}
      onClick={activate}
      onKeyDown={onKeyDown}
      className={cn(
        "group h-14 cursor-pointer border-b border-line outline-none transition-colors focus-visible:bg-hover",
        isSwapTarget && "bg-gold/5 hover:bg-gold/10",
        player.injury && "bg-negative/5",
      )}
    >
      <td className="w-10 pl-4 text-xs font-semibold tabular-nums text-ink-3">{isSwapTarget ? <ArrowRightLeft size={14} className="text-gold" /> : slot}</td>
      <td className="py-2 pr-2">
        <div className="flex min-w-0 items-center gap-3">
          <div className="h-10 w-10 shrink-0 overflow-hidden rounded bg-raised">
            <PlayerPortrait src={player.portraitPath} seed={player.id} alt={player.nickname} size={40} />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate text-[15px] font-semibold text-ink-1 group-hover:text-gold">{player.nickname}</span>
              {isCaptain && (
                <span title={t("squad.row.captainTitle")} aria-label={t("squad.row.captain")} className="inline-flex h-4 w-4 items-center justify-center rounded-sm border border-gold/60 text-[11px] font-bold leading-none text-gold">C</span>
              )}
              {sittingOut > 0 && (
                <span title={tn("squad.row.benchedTitle", sittingOut)} className="rounded-sm bg-caution/15 px-1.5 py-0.5 text-[11px] font-semibold text-caution">
                  {t("squad.row.benched", { n: sittingOut })}
                </span>
              )}
              {/* SQUAD-14: listing and retraining show in the roster, as on the profile. */}
              {player.forSale && (
                <span className="whitespace-nowrap rounded-sm border border-line-strong px-1.5 py-0.5 text-[11px] font-semibold text-ink-1">
                  {t("player.listed")}{player.transferListingPrice ? ` · ${formatCurrency(player.transferListingPrice, "$", true)}` : ""}
                </span>
              )}
              {retraining && (
                <span className="whitespace-nowrap rounded-sm bg-gold/15 px-1.5 py-0.5 text-[11px] font-semibold text-gold">
                  {t("player.retraining", { done: retraining.weeksCompleted, total: retraining.totalWeeks })}
                </span>
              )}
              {player.injury && (
                <span className="inline-flex items-center gap-1 rounded-sm bg-negative/15 px-1.5 py-0.5 text-[11px] font-semibold text-negative">
                  <Activity size={11} /> {t("squad.row.injured", { weeks: t("common.weeksShort", { count: player.injury.weeksRemaining }) })}
                </span>
              )}
            </div>
            <div className="mt-0.5 flex items-center gap-1.5 text-xs text-ink-3">
              <CountryFlag country={player.nationality} size={14} />
              {/* Many generated players carry the nickname as their name; don't repeat it. */}
              <span className="truncate">{player.name && player.name !== player.nickname ? player.name : countryName(player.nationality).toUpperCase()}</span>
            </div>
          </div>
        </div>
      </td>
      <td className="px-2"><RoleTag role={player.role} /></td>
      <td className="hidden px-2 2xl:table-cell"><PersonalityChips player={player} /></td>
      <td className="px-2 text-center"><RatingChip value={player.evaluation.overallRating} /></td>
      <td className="px-2 text-center text-sm tabular-nums text-ink-2">{player.age}</td>
      <td className="px-2"><Meter value={player.morale} label={t("common.morale")} trackClassName="w-10" /></td>
      <td className="px-2"><Meter value={player.form} label={t("squad.col.form")} trackClassName="w-10" /></td>
      <td className="px-2"><Meter value={playerEnergyPercent(player)} label={t("common.energy")} trackClassName="w-10" /></td>
      <td className="hidden px-2 2xl:table-cell"><LoadChip player={player} /></td>
      {/* SQUAD-21: one unit for every row, so 51 sits visibly below 94. */}
      <td className={cn("px-2 text-right text-sm tabular-nums", contractTone(weeksLeft))}>
        {t("common.weeksShort", { count: weeksLeft })}
      </td>
      <td className="px-2 text-right text-sm tabular-nums text-ink-2">{formatCurrency(salary, "$", false)}</td>
      {/* SQUAD-01: the actions stay in view when the table scrolls sideways. */}
      {/* SQUAD-78 (audit 28): the opaque sticky cell carries the row's tint on top (swap target, injury), so the row doesn't end in a dark block. */}
      <td
        className={cn(
          STICKY_ACTIONS, "pr-4 text-right",
          (isSwapTarget || isSelected || player.injury) && "before:pointer-events-none before:absolute before:inset-0",
          // Same precedence as the row's own classes: the selected row's gold (premium-ui.css, SMOKEA-04) wins, then the injury tint; the swap hover still shows.
          isSelected ? "before:bg-gold/[0.08]" : player.injury ? "before:bg-negative/5" : isSwapTarget && "before:bg-gold/5",
          isSwapTarget && "group-hover:before:bg-gold/10",
        )}
        onClick={e => e.stopPropagation()}
      >
        <div className="relative flex items-center justify-end gap-2">
          {player.injury && player.injury.weeksRemaining > 0 && (
            <ConfirmDialog
              title={t("squad.treat.title")}
              description={t("squad.treat.body")}
              onConfirm={() => onTreatInjury(player.id)}
              confirmText={t("squad.treat.confirm")}
              icon="info"
            >
              <Button size="sm" variant="outline" className="h-8 gap-1 px-2 text-xs">
                <Plus size={12} /> {t("squad.treat.button")}
              </Button>
            </ConfirmDialog>
          )}
          {isSelected ? (
            <Button size="sm" variant="outline" className="h-8 px-3 text-xs" onClick={onSwapCancel}>{t("squad.cancel")}</Button>
          ) : isBench && swapIdle && canSwap ? (
            <Button size="sm" variant="outline" className="h-8 gap-1.5 px-3 text-xs" onClick={() => onSwapInitiate(index)}>
              <ArrowRightLeft size={13} /> {t("squad.swapIn")}
            </Button>
          ) : null}
        </div>
      </td>
    </tr>
  )
})

function SectionRow({ label, hint }: { label: string; hint?: ReactNode }) {
  return (
    <tr className="border-b border-line bg-shell">
      <td colSpan={13} className="px-4 py-2">
        {/* Label and hint sit together on the left, so a sideways-scrolled table never cuts the hint. */}
        <div className="sticky left-4 flex w-fit items-center gap-3">
          <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{label}</span>
          {hint}
        </div>
      </td>
    </tr>
  )
}

export default function SquadPage() {
  return (
    <ErrorBoundary section="Squad / Roster">
      <SquadPageInner />
    </ErrorBoundary>
  )
}

function SquadPageInner() {
  const { players, playerTeamId, academyPlayers, swapRosterPositions, contracts, currentWeek, treatInjury, promoteProspect, addToast, loading, proActive } = useGameStore(useShallow(state => ({
    players: state.players,
    playerTeamId: state.playerTeamId,
    academyPlayers: state.academyPlayers,
    swapRosterPositions: state.swapRosterPositions,
    contracts: state.contracts,
    currentWeek: state.currentWeek,
    treatInjury: state.treatInjury,
    promoteProspect: state.promoteProspect,
    addToast: state.addToast,
    // A fresh career or a load is still filling the store: wait, don't say "not found".
    loading: !state._hasHydrated || state.isLoading,
    // Audit 17 MODES-13/20: in a pro career the coach picks the five and the staff manage the squad size.
    proActive: !!state.proCareer && state.proCareer.retiredWeek == null,
  })))
  const teamData = useCurrentTeam()
  const router = useRouter()

  const [selectedSwapIndex, setSelectedSwapIndex] = useState<number | null>(null)
  const [promotingProspectId, setPromotingProspectId] = useState<string | null>(null)
  const promoteDialogRef = useFocusTrap(!!promotingProspectId, () => setPromotingProspectId(null))

  // O(1) player-id → player map (was an O(roster × players) scan per render).
  const playerById = useMemo(() => {
    const map = new Map<string, typeof players[number]>()
    for (const p of players) map.set(p.id, p)
    return map
  }, [players])

  // Roster with evaluations, in the manager's order (slot order matters).
  const roster = useMemo(() => {
    if (!teamData) return []
    return (teamData.rosterIds || [])
      .map((id, index) => {
        const player = playerById.get(id)
        if (!player) return null
        return { ...player, evaluation: evaluatePlayer(player), originalIndex: index }
      })
      .filter(Boolean) as any[]
  }, [playerById, teamData])

  const contractByPlayerId = useMemo(() => {
    const m = new Map<string, typeof contracts[number]>()
    for (const c of contracts) m.set(c.playerId, c)
    return m
  }, [contracts])

  const openPlayer = useCallback((playerId: string) => router.push(`/player/${playerId}`), [router])
  const handleSwapInitiate = useCallback((index: number) => setSelectedSwapIndex(index), [])
  const handleCancelSwap = useCallback(() => setSelectedSwapIndex(null), [])
  // SQUAD-20: Esc cancels a pending swap instead of leaving the page. The
  // document listener runs before the shell's window one, which skips
  // events that are already handled (defaultPrevented).
  useEffect(() => {
    if (selectedSwapIndex === null) return
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return
      e.preventDefault()
      setSelectedSwapIndex(null)
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [selectedSwapIndex])
  const handleSwapExecute = useCallback((targetIndex: number) => {
    if (selectedSwapIndex === null) return
    const swapped = swapRosterPositions(playerTeamId!, selectedSwapIndex, targetIndex)
    setSelectedSwapIndex(null)
    if (swapped) addToast({ message: t("squad.lineupUpdated"), type: "info" })
  }, [selectedSwapIndex, swapRosterPositions, playerTeamId, addToast])

  if (!teamData && loading) return <div className="min-h-[50vh]" aria-busy="true" />

  if (!teamData) {
    return (
      <div className="flex min-h-[50vh] flex-col items-center justify-center space-y-4">
        <AlertCircle className="h-12 w-12 text-ink-3 opacity-40" />
        <p className="text-xs font-semibold uppercase tracking-[0.08em] text-ink-3">{t("squad.notFound")}</p>
      </div>
    )
  }

  const activeRoster = roster.slice(0, 5)
  const benchRoster = roster.slice(5)
  const captain = captainId(teamData, id => playerById.get(id))
  const teamOvr = startingFiveOvr(activeRoster.map(p => p.evaluation.overallRating)) ?? 0
  const avgAge = activeRoster.length > 0 ? formatDecimal(activeRoster.reduce((sum, p) => sum + (p.age || 0), 0) / activeRoster.length) : "—"
  const wageBill = roster.reduce((sum, p) => sum + (contractByPlayerId.get(p.id)?.salaryPerWeek ?? 0), 0)
  const season = Math.ceil(currentWeek / 52)
  // SQUAD-15: the promotion wage is the market's for this player at this club.
  const promotingEntry = promotingProspectId ? academyPlayers.find((ap: { id: string }) => ap.id === promotingProspectId) : undefined
  const promotingPlayer = promotingEntry ? playerById.get(promotingEntry.playerId) : undefined
  const promoting = promotingPlayer ? { terms: promotionTerms(promotingPlayer, currentWeek, teamData) } : null
  const squadFull = roster.length >= SENIOR_ROSTER_MAX

  const renderRow = (player: any, slot: number, isBench: boolean) => {
    const idx = player.originalIndex
    const isSelected = selectedSwapIndex === idx
    // Only starters are swap targets for a selected bench player.
    const isSwapTarget = !isBench && selectedSwapIndex !== null && !isSelected
    const contract = contractByPlayerId.get(player.id)
    return (
      <RosterRow
        key={player.id}
        player={player}
        index={idx}
        slot={slot}
        teamId={teamData.id}
        isCaptain={player.id === captain}
        isBench={isBench}
        isSelected={isSelected}
        isSwapTarget={isSwapTarget}
        weeksLeft={contract ? Math.max(0, contract.endWeek - currentWeek) : 0}
        salary={contract?.salaryPerWeek ?? 0}
        retraining={teamData.activeRoleTraining?.find(r => r.playerId === player.id)}
        swapIdle={selectedSwapIndex === null}
        canSwap={!proActive}
        onOpen={openPlayer}
        onSwapInitiate={handleSwapInitiate}
        onSwapExecute={handleSwapExecute}
        onSwapCancel={handleCancelSwap}
        onTreatInjury={treatInjury}
      />
    )
  }

  return (
    <div className="mx-auto max-w-[1600px] space-y-6 pb-16">
      <ScreenHeader
        eyebrow={t("squad.eyebrow", { season })}
        title={teamData.name}
        subtitle={t(proActive ? "squad.subtitlePro" : "squad.subtitle")}
        leading={
          <div className="flex h-16 w-16 items-center justify-center rounded-lg border border-line bg-panel">
            <TeamLogoDisplay team={teamData} size={52} />
          </div>
        }
        aside={
          <KpiStrip>
            <Kpi label={t("common.teamOvr")} value={<RatingChip value={teamOvr} size="lg" bare />} />
            <Kpi label={t("squad.kpi.avgAge")} value={avgAge} />
            <Kpi label={t("squad.kpi.chemistry")} value={formatPercent(teamData.chemistry ?? 0)} />
            <Kpi label={t("squad.kpi.wages")} value={formatCurrency(wageBill, "$", false)} />
          </KpiStrip>
        }
      />

      {/* SQUAD-05: the side panels sit beside the table only from 2xl; at 1280
          they stack below so every column (wage last) fits without scrolling.
          Cells are px-2 with short meters so the wage clears the sticky
          actions column at 1024 and 1920 too. */}
      <div className="grid grid-cols-1 gap-4 2xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-4">
          <Panel padded={false} className="overflow-hidden">
            <div className="overflow-x-auto">
              <table data-slot="table" className="w-full min-w-[860px] border-collapse text-left 2xl:min-w-[1120px]">
                <thead data-slot="table-header">
                  <tr className="border-b border-line">
                    <th data-slot="table-head" className="pl-4">#</th>
                    <th data-slot="table-head">{t("squad.col.player")}</th>
                    <th data-slot="table-head" className="px-2">{t("common.role")}</th>
                    <th data-slot="table-head" className="hidden px-2 2xl:table-cell">{t("squad.col.personality")}</th>
                    <th data-slot="table-head" className="px-2 text-center">{t("common.ovr")}</th>
                    <th data-slot="table-head" className="px-2 text-center">{t("squad.col.age")}</th>
                    <th data-slot="table-head" className="px-2">{t("common.morale")}</th>
                    <th data-slot="table-head" className="px-2">{t("squad.col.form")}</th>
                    <th data-slot="table-head" className="px-2" title={t("squad.col.energyTitle")}>{t("common.energy")}</th>
                    <th data-slot="table-head" className="hidden px-2 2xl:table-cell" title={t("squad.col.loadTitle")}>{t("squad.col.load")}</th>
                    <th data-slot="table-head" className="px-2 text-right">{t("squad.col.contract")}</th>
                    <th data-slot="table-head" className="px-2 text-right">{t("squad.col.wage")}</th>
                    <th data-slot="table-head" className={cn(STICKY_ACTIONS_HEAD, "pr-4")}><span className="sr-only">{t("squad.col.actions")}</span></th>
                  </tr>
                </thead>
                <tbody>
                  <SectionRow
                    label={t("squad.startingFive")}
                    hint={selectedSwapIndex !== null
                      ? <span className="text-xs font-semibold text-gold">{t("squad.chooseStarter")}</span>
                      : <span className="text-xs text-ink-3">{activeRoster.length} / 5{proActive && <> · {t("squad.coachPicks")}</>}</span>}
                  />
                  {activeRoster.length > 0
                    ? [
                      ...activeRoster.map((p, i) => renderRow(p, i + 1, false)),
                      // SQUAD-06: a missing starter is shown as an empty slot.
                      ...Array.from({ length: 5 - activeRoster.length }, (_, i) => (
                        <tr key={`empty-${i}`} className="h-14 border-b border-line bg-caution/5">
                          <td className="w-10 pl-4 text-xs font-semibold tabular-nums text-ink-3">{activeRoster.length + i + 1}</td>
                          <td colSpan={12} className="py-2 pr-3 text-sm text-caution">
                            <Link href="/transfers" className="inline-flex items-center gap-1.5 font-semibold underline-offset-2 hover:underline">
                              <Plus size={13} /> {t("squad.emptySlot")}
                            </Link>
                          </td>
                        </tr>
                      )),
                    ]
                    : (
                      <tr><td colSpan={13} className="p-6">
                        <EmptyState icon={Users} title={t("squad.noActive")} description={t("squad.noActiveHint")} action={{ label: t("squad.browseTransfers"), href: "/transfers" }} />
                      </td></tr>
                    )}
                  <SectionRow
                    label={t("squad.bench")}
                    hint={<span className={cn("text-xs tabular-nums", roster.length >= SENIOR_ROSTER_MAX ? "text-caution" : "text-ink-3")}>{t("squad.benchCount", { bench: benchRoster.length, size: roster.length, max: SENIOR_ROSTER_MAX })}</span>}
                  />
                  {benchRoster.length > 0
                    ? benchRoster.map((p, i) => renderRow(p, i + 6, true))
                    : <tr><td colSpan={13} className="px-4 py-5 text-sm text-ink-3">{t(activeRoster.length < 5 ? "squad.benchEmptyShort" : "squad.benchEmpty")}</td></tr>}
                  {roster.length >= SENIOR_ROSTER_MAX && !proActive && (
                    <tr><td colSpan={13} role="status" className="border-t border-line px-4 py-3 text-xs text-ink-2">{squadFullMessage(roster.length)}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </Panel>

          <SystemBonuses players={activeRoster as any} />

          {/* SQUAD-23: profile and academy sit under the table, so the left
              column doesn't end ~700px before the sidebar at 1920. */}
          <div className={cn("grid grid-cols-1 gap-4", !proActive && "md:grid-cols-2")}>
            <Panel title={t("squad.panel.profile")}>
              <SynergyChart players={activeRoster as any} />
            </Panel>

            {/* MODES-11 (audit 28): a pro career leaves the academy to the club's staff; /academy is closed to the pro. */}
            {!proActive && <Panel
              title={t("squad.panel.academy")}
              actions={<Link href="/academy" className="inline-flex items-center gap-1 text-xs font-semibold text-ink-3 hover:text-gold">{t("squad.academy.manage")} <ArrowUpRight size={12} /></Link>}
              padded={false}
            >
              {academyPlayers && academyPlayers.length > 0 ? (
                <ul className="divide-y divide-line">
                  {academyPlayers.map((ap: any) => {
                    const prospect = playerById.get(ap.playerId)
                    if (!prospect) return null
                    const rating = evaluatePlayer(prospect).overallRating
                    // SQUAD-22: the potential stays hidden until the academy reveals it.
                    const shownPotential = visibleAcademyPotential(ap, prospect) != null ? potentialOvr(prospect, currentWeek) : null
                    return (
                      <li key={ap.id} className="flex items-center gap-3 px-4 py-2.5">
                        <div className="h-8 w-8 shrink-0 overflow-hidden rounded bg-raised">
                          <PlayerPortrait src={prospect.portraitPath} seed={prospect.id} alt={prospect.nickname} size={32} />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold text-ink-1">{prospect.nickname}</p>
                          <p className="flex items-center gap-1 text-xs text-ink-3"><Star size={10} className="text-gold" /> {shownPotential != null
                            ? t("squad.academy.potential", { n: shownPotential })
                            : <span title={t("ac.revealTip")}>{t("player.potential")}: {potentialRevealText(ap.enrolledWeek, teamData.academyFacility?.level || 1, currentWeek)}</span>}</p>
                        </div>
                        <RatingChip value={rating} size="sm" />
                        {ap.readyForPromotion && (
                          <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => setPromotingProspectId(ap.id)}>{t("squad.academy.promote")}</Button>
                        )}
                      </li>
                    )
                  })}
                </ul>
              ) : (
                <div className="p-4"><EmptyState title={t("squad.academy.empty")} action={{ label: t("squad.academy.open"), href: "/academy" }} /></div>
              )}
            </Panel>}
          </div>
        </div>

        <aside className="min-w-0 space-y-4">
          <DressingRoomPanel team={teamData} />

          <Panel title={t("squad.panel.chemistry")} padded={false} bodyClassName="p-2">
            <ChemistryMatrix players={activeRoster as any} synergyMatrix={teamData.synergyMatrix} />
          </Panel>
        </aside>
      </div>

      <TrophyCabinet trophies={(teamData.trophies || []) as any} />

      {/* Promotion confirmation */}
      <AnimatePresence>
        {promotingProspectId && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-modal flex items-center justify-center bg-[#040609]/80 p-4"
          >
            <motion.div
              initial={{ scale: 0.97, opacity: 0, y: 8 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.97, opacity: 0, y: 8 }}
              ref={promoteDialogRef} tabIndex={-1}
              role="dialog"
              aria-modal="true"
              aria-labelledby="modal-title-promote-prospect"
              className="max-h-[calc(100dvh-6rem)] w-full max-w-md overflow-y-auto rounded-[10px] border border-line-strong bg-panel p-6"
            >
              <div className="space-y-5">
                <div className="flex items-center gap-4">
                  <div className="flex h-12 w-12 items-center justify-center rounded-lg bg-positive/10">
                    <CheckCircle2 size={26} className="text-positive" />
                  </div>
                  <div>
                    <h2 id="modal-title-promote-prospect" className="font-display text-2xl font-bold uppercase text-ink-1">{t("squad.promote.title")}</h2>
                    <p className="text-xs text-ink-3">{t("squad.promote.subtitle")}</p>
                  </div>
                </div>

                <dl className="divide-y divide-line rounded-lg border border-line text-sm">
                  <div className="flex justify-between px-4 py-2.5"><dt className="text-ink-3">{t("squad.promote.salary")}</dt><dd className="font-semibold text-ink-1">{promoting ? t("squad.promote.salaryValue", { salary: formatCurrency(promoting.terms.salaryPerWeek, "$", false) }) : "—"}</dd></div>
                  <div className="flex justify-between px-4 py-2.5"><dt className="text-ink-3">{t("squad.promote.contract")}</dt><dd className="font-semibold text-ink-1">{t("squad.promote.contractValue")}</dd></div>
                  <div className="flex justify-between px-4 py-2.5"><dt className="text-ink-3">{t("squad.promote.slot")}</dt><dd className="font-semibold text-ink-1">{t("squad.bench")}</dd></div>
                </dl>

                <p className="text-sm text-ink-2">
                  {t("squad.promote.body")}
                </p>
                {/* SQUAD-10: a full squad can't take him; say so before the click. */}
                {squadFull && <p role="status" className="text-sm text-caution">{squadFullMessage(roster.length)}</p>}

                <div className="flex gap-3">
                  <Button
                    onClick={() => {
                      if (!promoting) return
                      const result = promoteProspect(promotingProspectId, promoting.terms)
                      if (result.success) {
                        addToast({ message: storedText(result.message), type: "info" })
                        setPromotingProspectId(null)
                      } else {
                        // SQUAD-10: a refused promotion says why (it used to do nothing).
                        addToast({ message: storedText(result.message), type: "warning" })
                      }
                    }}
                    disabled={!promoting || squadFull}
                    className="h-11 flex-1"
                  >
                    {t("squad.promote.confirm")}
                  </Button>
                  <Button onClick={() => setPromotingProspectId(null)} variant="outline" className="h-11 flex-1">
                    {t("squad.cancel")}
                  </Button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
