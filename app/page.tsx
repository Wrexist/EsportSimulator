"use client"

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import { eventRegionName, stageName } from "@/lib/display-names"
import { useRouter } from "next/navigation"
import Link from "next/link"
import Image from "next/image"
import { useGameStore } from "@/store/game-store"
import { useShallow } from "zustand/react/shallow"
import { NewsFeed } from "@/components/dashboard/NewsFeed"
import { ActionCenter } from "@/components/dashboard/ActionCenter"
import { GettingStartedChecklist } from "@/components/dashboard/GettingStartedChecklist"
import { ClubGoalsCard } from "@/components/dashboard/ClubGoalsCard"
import { UpNextStrip } from "@/components/dashboard/UpNextStrip"
import { DemoTour } from "@/components/demo/DemoTour"
import { LastWeekPanel } from "@/components/report/LastWeekPanel"
import { StorylinesPanel } from "@/components/storylines/StorylinesPanel"
import { DismissalJobMarket } from "@/components/career/DismissalJobMarket"
import { BoardConfidenceChip } from "@/components/career/BoardConfidence"
import { graceWeeksLeft, liveObjectives, objectiveLabel } from "@/components/career/board-view"
import { LeagueSnapshot } from "@/components/league/LeagueSnapshot"
import { leagueStageLabel } from "@/components/league/league-view"
import { Button } from "@/components/ui/button"
import { TeamLogoDisplay } from "@/components/ui/TeamLogoDisplay"
import { PlayerPortrait } from "@/components/ui/asset-images"
import { Panel } from "@/src/components/ui/Panel"
import { Kpi, KpiStrip } from "@/src/components/ui/Kpi"
import { Meter } from "@/src/components/ui/Meter"
import { RatingChip } from "@/src/components/ui/RatingChip"
import { DraftCupBracket } from "@/components/draft-cup/DraftCupBracket"
import { RosterBuilderModal } from "@/components/onboarding/RosterBuilderModal"
import { ProCareerPanel } from "@/components/pro/ProCareerPanel"
import { RoleTag } from "@/src/components/ui/RoleTag"
import { ScreenHeader } from "@/src/components/ui/ScreenHeader"
import { FixtureBanner, FormGuide, type FormResult } from "@/src/components/ui/FixtureBanner"
import { Activity, ArrowUpRight, Loader2 } from "lucide-react"
import { cn } from "@/lib/utils"
import { formatCurrency, formatSignedCurrency } from "@/lib/utils-extended"
import { instanceName, matchEventName } from "@/lib/tournament-instances"
import { FULL_TOURNAMENT_CALENDAR, getTournamentById } from "@/data/tournament-calendar"
import { gameCalendarDate, formatGameCalendarDate } from "@/lib/game-calendar"
import { seasonOfWeek, weekLabelShort, weekNumberText } from "@/lib/season-week"
import { EconomyEngine, weeklyUpkeep } from "@/engine/economy-engine"
import { cashRunway, roleTrainingCost } from "@/engine/finance-forecast"
import { evaluatePlayer } from "@/engine/player-evaluation"
import { startingFiveOvr, teamOvr as clubOvr } from "@/lib/team-ovr"
import { getBoardSanctionedFee, getTierTargets } from "@/engine/board-expectations"
import { isLeagueMatchId } from "@/engine/season/regional-league"
import { boardStartTargets } from "@/lib/club-expectations"
import { LoadChip } from "@/components/squad/LoadChip"
import { fixtureBlockReason } from "@/lib/playable-match"
import { sideScore } from "@/lib/week-changes"
import { careerRivalInfoBetween } from "@/engine/content/career-rival"
import { ordinalLabel, t, tn } from "@/lib/i18n"

// I18N-02: qualifiers too (12 calendar events), never the raw "QUALIFIER".
const tierLabel = (tier: string) => ["S_TIER", "A_TIER", "B_TIER", "C_TIER", "QUALIFIER"].includes(tier) ? t(`common.tier.${tier}`) : tier
/** HOME-13: runway beyond two years is shown as "2+ years"; under half a season it is a caution. */
const RUNWAY_LONG_WEEKS = 104
const RUNWAY_SHORT_WEEKS = 26
/** Short names for the board's objectives (the full sentence is the row's tooltip and on Club → Board). */
const OBJECTIVE_SHORT = new Set(["league", "ranking", "finance"])

/** Small link for panel headers. */
function PanelLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="inline-flex items-center gap-1 rounded-sm text-xs font-semibold text-ink-3 hover:text-ink-1">
      {children} <ArrowUpRight size={12} />
    </Link>
  )
}

const FINANCE_STATE: Record<string, { className: string }> = {
  STABLE: { className: "text-positive" },
  TIGHT: { className: "text-caution" },
  RISK: { className: "text-caution" },
  CRISIS: { className: "text-negative" },
  INSOLVENT: { className: "text-negative" },
}

function tournamentFor(id?: string | null) {
  if (!id) return undefined
  // Exact id or season instance first, so a qualifier ("…_open_s1") never takes its main event's entry.
  return getTournamentById(id) ?? FULL_TOURNAMENT_CALENDAR.find(t => id.startsWith(`${t.id}_`))
}

export default function Page() {
  const router = useRouter()

  // Consolidated data selectors (single subscription, shallow equality)
  const {
    isInitialized, playerTeamId, teams, players, contracts,
    scheduledMatches, completedMatches, currentWeek, currentDay, academyCount,
    timeMode, _hasHydrated,
    gameOverReason, tournamentQualifications,
    staff, storeLoading, gameStartDate, draftCup, tournaments,
  } = useGameStore(useShallow(s => ({
    draftCup: s.draftCup,
    tournaments: s.tournaments,
    isInitialized: s.isInitialized,
    playerTeamId: s.playerTeamId,
    teams: s.teams,
    players: s.players,
    contracts: s.contracts,
    scheduledMatches: s.scheduledMatches,
    completedMatches: s.completedMatches,
    currentWeek: s.currentWeek,
    academyCount: s.academyPlayers.length,
    currentDay: s.currentDay,
    timeMode: s.timeMode,
    _hasHydrated: s._hasHydrated,
    gameOverReason: s.gameOverReason,
    tournamentQualifications: s.tournamentQualifications,
    staff: s.staff,
    storeLoading: s.isLoading,
    gameStartDate: s.gameStartDate,
  })))

  const boardState = useGameStore(s => s.boardState)
  const league = useGameStore(s => s.league)
  const managerDetails = useGameStore(s => s.managerDetails)
  const tenureStartWeek = managerDetails?.tenureStartWeek
  // MODES-01/07: in a pro career the staff run the club: no board or finance cards.
  const proActive = useGameStore(s => !!s.proCareer && s.proCareer.retiredWeek == null)
  // MODES-19: a created club short of five can reopen the roster builder (it
  // was lost when the app reloaded while the builder was open).
  const [rosterBuilderOpen, setRosterBuilderOpen] = useState(false)

  // The season recap and the awards ceremony are the season review moment
  // now (components/moments/SeasonReviewMomentView); past reviews replay
  // from the trophy room and the awards message.

  // Robust session check: isInitialized is the primary flag,
  // but we also check if we have teams and a playerTeamId as a fallback.
  const isSessionActive = isInitialized || (teams.length > 0 && !!playerTeamId)

  useEffect(() => {
    if (_hasHydrated && !isSessionActive && !storeLoading) {
      router.push('/main-menu')
    }
  }, [_hasHydrated, isSessionActive, storeLoading, router])

  const playerTeam = useMemo(() => teams.find(t => t.id === playerTeamId), [teams, playerTeamId])
  const playersById = useMemo(() => new Map(players.map(p => [p.id, p])), [players])
  const teamsById = useMemo(() => new Map(teams.map(t => [t.id, t])), [teams])
  const leagueDayById = useMemo(() => new Map(scheduledMatches.filter(m => isLeagueMatchId(m.id)).map(m => [m.id, m.day])), [scheduledMatches])

  // Starting five with the same evaluation the Squad screen uses, so OVR matches everywhere.
  const starters = useMemo(() => {
    if (!playerTeam) return []
    return (playerTeam.rosterIds || []).slice(0, 5)
      .map(id => playersById.get(id))
      .filter((p): p is NonNullable<typeof p> => !!p)
      .map(p => ({ player: p, ovr: evaluatePlayer(p).overallRating }))
  }, [playerTeam, playersById])

  const teamOvr = useMemo(() => {
    return startingFiveOvr(starters.map(x => x.ovr)) ?? 0
  }, [starters])

  const nextMatch = useMemo(() => {
    return scheduledMatches
      .filter(m => m.homeTeamId === playerTeamId || m.awayTeamId === playerTeamId)
      .sort((a, b) => {
        if (a.week !== b.week) return a.week - b.week
        return (a.day ?? 6) - (b.day ?? 6)
      })[0]
  }, [scheduledMatches, playerTeamId])

  const opponent = useMemo(() => {
    if (!nextMatch) return undefined
    const id = nextMatch.homeTeamId === playerTeamId ? nextMatch.awayTeamId : nextMatch.homeTeamId
    return teams.find(t => t.id === id)
  }, [nextMatch, playerTeamId, teams])

  // Same starting-five rule as the club's own OVR: an empty slot counts as 0 (HOME-16, SQUAD-06).
  const opponentOvr = useMemo(() => clubOvr(opponent, players, playersById), [opponent, players, playersById])

  const tournament = useMemo(() => tournamentFor(nextMatch?.tournamentId), [nextMatch])
  // The event's name with the year it is played in: the saved instance's name,
  // else the calendar name dated by the match week (never the data's "2025").
  const tournamentName = useMemo(() => {
    if (!nextMatch || !tournament) return undefined
    const stored = tournaments.find(t => t.id === nextMatch.tournamentId)?.name
    return matchEventName(stored, tournament?.name, nextMatch.tournamentId, nextMatch.week, gameStartDate)
  }, [nextMatch, tournaments, tournament, gameStartDate])

  // Last five official results (oldest first) for any team. Scrims never count,
  // so before the first official match the guide says "No matches yet", like
  // the season record next to it (HOME-16).
  const formFor = useCallback((teamId: string | undefined | null): FormResult[] => {
    if (!teamId) return []
    const played = completedMatches.filter(m => !m.isScrim && (m.homeTeamId === teamId || m.awayTeamId === teamId))
    return played.slice(-5).map(m => m.result.winnerId === teamId ? "W" : "L")
  }, [completedMatches])

  const isMatchLive = !!nextMatch
    && nextMatch.week === currentWeek
    && (timeMode === "WEEKLY" || (nextMatch.day ?? 6) <= currentDay)
  // A due fixture the store would refuse to simulate (a side below five
  // players): never offer Play for it, explain instead. The week can still
  // advance; the week tick resolves it by forfeit.
  const matchBlockReason = useMemo(() => (
    isMatchLive && nextMatch
      ? fixtureBlockReason({ playerTeamId, scheduledMatches, currentWeek, teams, players }, nextMatch)
      : null
  ), [isMatchLive, nextMatch, playerTeamId, scheduledMatches, currentWeek, teams, players])

  // Upcoming tournaments where we're registered but matches haven't been drawn yet
  const upcomingTournaments = useMemo(() => {
    if (nextMatch) return [] // Don't need this if we already have a concrete match
    const currentCalendarWeek = ((currentWeek - 1) % 52) + 1
    return tournamentQualifications
      .filter(q => q.teamId === playerTeamId && (q.status === "QUALIFIED" || q.status === "REGISTERED" || q.status === "INVITED"))
      .map(q => {
        const seriesId = q.seriesId || q.tournamentId.replace(/_s\d+$/, "")
        return FULL_TOURNAMENT_CALENDAR.find(t => t.id === seriesId)
      })
      .filter((t): t is NonNullable<typeof t> => !!t && t.startWeek > currentCalendarWeek)
      .sort((a, b) => a.startWeek - b.startWeek)
      .slice(0, 2)
      .map(t => {
        const weeksUntil = t.startWeek - currentCalendarWeek
        // SMOKE-A-10: the name the event's saved instance carries (a qualifier takes its event's year).
        return { ...t, weeksUntil, name: instanceName(t, seasonOfWeek(currentWeek), gameStartDate) }
      })
  }, [nextMatch, tournamentQualifications, playerTeamId, currentWeek, gameStartDate])

  // Financial projection for the next weekly settlement (same engine the week tick uses)
  const financialReport = useMemo(() => {
    if (!playerTeam) return null
    return EconomyEngine.processWeeklyFinances(playerTeam, players, contracts, staff, currentWeek + 1, academyCount)
  }, [playerTeam, players, contracts, staff, currentWeek, academyCount])

  const recentResults = useMemo(() => {
    return completedMatches
      .filter(m => m.homeTeamId === playerTeamId || m.awayTeamId === playerTeamId)
      .slice(-5)
      .reverse()
  }, [completedMatches, playerTeamId])

  const season = Math.ceil(Math.max(1, currentWeek) / 52)
  const weekInSeason = ((Math.max(1, currentWeek) - 1) % 52) + 1
  const seasonStartWeek = (season - 1) * 52 + 1

  const seasonRecord = useMemo(() => {
    const games = completedMatches.filter(m => !m.isScrim && m.week >= seasonStartWeek && (m.homeTeamId === playerTeamId || m.awayTeamId === playerTeamId))
    const wins = games.filter(m => m.result.winnerId === playerTeamId).length
    return { wins, losses: games.length - wins }
  }, [completedMatches, seasonStartWeek, playerTeamId])

  if (!_hasHydrated || (storeLoading && !isSessionActive)) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center gap-3 text-sm text-ink-3" role="status">
        <Loader2 size={16} className="animate-spin" /> {t("home.loading")}
      </div>
    )
  }

  // If still not active after hydration, we'll be redirected by useEffect, but show nothing for now
  if (!isSessionActive) return null

  // Game over: a dismissed manager gets the job market (Phase 4.4).
  if (gameOverReason) return <DismissalJobMarket />


  // ---- Next fixture hero ----
  const renderHero = () => {
    if (nextMatch && playerTeam) {
      const matchDate = gameStartDate
        ? formatGameCalendarDate(gameCalendarDate(gameStartDate, nextMatch.week, nextMatch.day ?? 6), { weekday: "short", month: "short", day: "numeric" })
        : null
      const countdown = (() => {
        if (isMatchLive) return t("home.matchDay")
        const daily = timeMode === "HYBRID_DAILY"
        if (daily) {
          const days = Math.max(0, (nextMatch.week - currentWeek) * 7 + (nextMatch.day ?? 6) - currentDay)
          return days === 0 ? t("home.today") : tn("home.matchInDays", days)
        }
        const weeks = Math.max(0, nextMatch.week - currentWeek)
        return weeks === 0 ? t("home.thisWeek") : tn("home.matchInWeeks", weeks)
      })()
      const leagueStage = leagueStageLabel(nextMatch)
      const competitionName = nextMatch.isScrim ? t("common.scrim") : leagueStage ?? tournamentName ?? (nextMatch.stage ? stageName(nextMatch.stage) : undefined) ?? t("common.match")
      const competition = (
        <span className="flex min-w-0 items-center gap-2.5">
          {leagueStage && <span className="shrink-0 rounded-sm border border-line-strong px-1.5 py-0.5 text-[11px] font-semibold uppercase leading-none tracking-[0.06em] text-ink-2">{t("common.league")}</span>}
          {!nextMatch.isScrim && tournament?.logoPath && (
            <Image src={tournament.logoPath} alt="" width={20} height={20} className="h-5 w-5 object-contain" />
          )}
          <span className="truncate font-semibold text-ink-1">{competitionName}</span>
          {!nextMatch.isScrim && tournament && <span className="text-ink-3">{tierLabel(tournament.tier)}</span>}
          {nextMatch.stage && !nextMatch.isScrim && tournament && <span className="truncate text-ink-3">· {stageName(nextMatch.stage)}</span>}
          {nextMatch.isScrim && <span className="text-ink-3">{t("home.practiceMatch")}</span>}
          {!nextMatch.isScrim && careerRivalInfoBetween(playerTeam, opponent) && <span className="shrink-0 font-semibold text-ink-2" data-testid="home-derby">· {t("home.derby")}</span>}
        </span>
      )
      const when = (
        <span className="flex items-center gap-2">
          <span className={cn("font-semibold", isMatchLive ? "text-gold" : "text-ink-1")}>{countdown}</span>
          <span className="text-ink-3">{matchDate ? t("home.whenWeekDate", { week: weekNumberText(nextMatch.week, currentWeek), date: matchDate }) : t("home.whenWeek", { week: weekNumberText(nextMatch.week, currentWeek) })}</span>
        </span>
      )
      const action = isMatchLive && matchBlockReason
        ? <Button asChild variant="outline" className="h-10 px-6"><Link href="/transfers">{t("home.findPlayer")}</Link></Button>
        : isMatchLive
          ? <Button asChild variant="outline" className="h-10 px-6"><Link href={`/match/${nextMatch.id}/tactics`}>{t("home.goToMatch")}</Link></Button>
          : <Button asChild variant="outline" className="h-10 px-6"><Link href="/squad">{t("home.prepareLineup")}</Link></Button>
      const footnote = isMatchLive && matchBlockReason
        ? <span role="status" className="text-caution">{matchBlockReason}</span>
        : isMatchLive ? t("home.matchFootnote") : undefined
      return (
        <FixtureBanner
          art="/esport-ui-assets/backgrounds/match-command-arena.webp"
          competition={competition}
          when={when}
          home={{ team: playerTeam, name: playerTeam.name, meta: draftCup ? t("home.draftedSide") : t("common.worldRank", { rank: playerTeam.worldRanking ?? "—" }), form: formFor(playerTeamId), ovr: teamOvr }}
          away={{ team: opponent, name: opponent?.name ?? t("common.tbd"), meta: opponent ? t("common.worldRank", { rank: opponent.worldRanking ?? "—" }) : undefined, form: opponent ? formFor(opponent.id) : [], ovr: opponentOvr }}
          center={
            <>
              <span className="font-display text-4xl font-bold uppercase leading-none text-ink-3">{t("common.vs")}</span>
              <span className="mt-1 rounded-sm border border-line-strong px-2 py-0.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-2">{nextMatch.format}</span>
            </>
          }
          action={action}
          footnote={footnote}
        />
      )
    }

    if (upcomingTournaments.length > 0 && playerTeam) {
      const ev = upcomingTournaments[0]
      return (
        <FixtureBanner
          art="/esport-ui-assets/backgrounds/match-command-arena.webp"
          competition={
            <span className="flex items-center gap-2.5">
              {ev.logoPath && <Image src={ev.logoPath} alt="" width={20} height={20} className="h-5 w-5 object-contain" />}
              <span className="font-semibold text-ink-1">{ev.name}</span>
              <span className="text-ink-3">{tierLabel(ev.tier)}</span>
            </span>
          }
          when={<span className="font-semibold text-ink-1">{tn("home.startsIn", ev.weeksUntil)}</span>}
          home={{ team: playerTeam, name: playerTeam.name, meta: draftCup ? t("home.draftedSide") : t("common.worldRank", { rank: playerTeam.worldRanking ?? "—" }), form: formFor(playerTeamId), ovr: teamOvr }}
          away={{ team: null, name: t("common.tbd"), meta: t("home.drawnAtStart") }}
          action={<Button asChild variant="outline" className="h-10 px-6"><Link href="/schedule">{t("home.viewSchedule")}</Link></Button>}
          footnote={upcomingTournaments[1] ? tn("home.thenEvent", upcomingTournaments[1].weeksUntil, { name: upcomingTournaments[1].name }) : undefined}
        />
      )
    }

    return (
      <Panel className="rounded-[10px] border-line-strong" padded={false}>
        <div className="flex flex-wrap items-center justify-between gap-6 p-6">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-3">{t("home.nextFixture")}</p>
            <p className="mt-1 font-display text-3xl font-bold uppercase leading-none text-ink-1">{t("home.noMatch")}</p>
            <p className="mt-2 text-sm text-ink-2">{t("home.noMatchHint")}</p>
          </div>
          <Button asChild variant="outline" className="h-10 px-6"><Link href="/schedule">{t("home.openSchedule")}</Link></Button>
        </div>
      </Panel>
    )
  }

  // ---- Board / season objective ----
  const fallbackTargets = boardStartTargets(playerTeam?.worldRanking, playerTeam?.reputation)
  const expectationTier = boardState?.seasonExpectation ?? fallbackTargets.tier
  const tierTargets = getTierTargets(expectationTier)
  const rankTarget = boardState?.rankTarget ?? fallbackTargets.rankTarget
  const worldRank = playerTeam?.worldRanking ?? 0
  const trophiesThisSeason = (playerTeam?.trophies ?? []).filter(t => t.week >= seasonStartWeek).length
  const sanctioned = boardState && playerTeam ? getBoardSanctionedFee(boardState, playerTeam.budget) : null
  const rankOnTrack = worldRank > 0 && worldRank <= rankTarget
  // Phase 4.4: the board's real objectives (league finish, ranking, budget),
  // read now so they match the league card and the header (HOME-02).
  const objectives = liveObjectives(boardState?.objectives, { teams, playerTeamId: playerTeamId ?? "", currentWeek, managerDetails, league, completedMatches })
  const objectiveProgress = (o: (typeof objectives)[number]) => o.current === undefined ? "—"
    : o.id === "finance" ? formatCurrency(o.current) : o.id === "ranking" ? `#${o.current}` : o.id === "trophies" ? `${o.current}` : ordinalLabel(o.current)
  const objectiveTarget = (o: (typeof objectives)[number]) =>
    o.id === "finance" ? formatCurrency(o.target) : o.id === "ranking" ? `#${o.target}` : o.id === "trophies" ? `${o.target}` : ordinalLabel(o.target)

  const finance = financialReport
  const financeState = FINANCE_STATE[finance?.state ?? "STABLE"] ?? FINANCE_STATE.STABLE
  // SMOKE-A-11: the net and runway /finances shows (role retraining included, runway from today's funds).
  const homeNet = (finance?.net ?? 0) - (playerTeam ? roleTrainingCost(playerTeam) : 0)
  const homeRunway = cashRunway(playerTeam?.budget ?? 0, homeNet)
  // NEWPLAYER-14: the cash objective is judged at season end; with a weekly loss, show where the funds are heading.
  // This week's settlement and every one up to week 52's (the board judges after the season's last tick).
  const cashAtSeasonEnd = (playerTeam?.budget ?? 0) + homeNet * Math.max(0, 53 - weekInSeason)

  // G7: a Draft Cup run shows its round and record instead of the season.
  const cupBracket = draftCup ? (tournaments.find(t => t.id === draftCup.tournamentId)?.playoffBracket ?? []).filter(m => m.homeTeamId === draftCup.teamId || m.awayTeamId === draftCup.teamId) : []
  const cupStage = cupBracket.find(m => !m.isCompleted)?.stage.replace(/ \d+$/, "")
  const cupRound = cupStage ? stageName(cupStage) : undefined
  const cupWins = cupBracket.filter(m => m.isCompleted && m.winnerId === draftCup?.teamId).length

  return (
    // Same content width as every other screen (CROSSCUT-09).
    <div className="mx-auto max-w-[1600px] space-y-5 pb-12">
      {rosterBuilderOpen && playerTeam && (
        <RosterBuilderModal
          isOpen
          onComplete={() => setRosterBuilderOpen(false)}
          teamColors={{ primary: playerTeam.customTeamData?.primaryColor ?? "", secondary: playerTeam.customTeamData?.secondaryColor ?? "" }}
        />
      )}
      {draftCup ? (
      <ScreenHeader
        eyebrow={draftCup.weekly
          // Weekly Challenge: the mode and this run's rule instead of the Draft Cup label.
          ? `${t("wch.title")} · ${t(`wch.rule.${draftCup.weekly.rule}`)}${timeMode === "HYBRID_DAILY" ? ` · ${t("wch.day", { day: currentDay + 1 })}` : ""}`
          : timeMode === "HYBRID_DAILY"
          ? t("home.cupEyebrowDay", { difficulty: t(`dc.diff.${draftCup.difficulty}`), day: currentDay + 1 })
          : t("home.cupEyebrow", { difficulty: t(`dc.diff.${draftCup.difficulty}`) })}
        title={playerTeam?.name ?? "Draft Cup"}
        subtitle={t("home.cupSubtitle")}
        leading={playerTeam && (
          <div className="flex h-16 w-16 items-center justify-center rounded-lg border border-line bg-panel">
            <TeamLogoDisplay team={playerTeam} size={52} />
          </div>
        )}
        aside={
          <KpiStrip>
            <Kpi label={t("common.round")} value={cupRound ?? "—"} />
            <Kpi label={t("home.seriesWon")} value={t("home.seriesWonValue", { wins: cupWins })} />
            <Kpi label={t("common.teamOvr")} value={<RatingChip value={teamOvr} size="lg" bare />} />
          </KpiStrip>
        }
      />
      ) : (
      <ScreenHeader
        eyebrow={timeMode === "HYBRID_DAILY"
          ? t("home.eyebrowDay", { season, week: weekInSeason, day: currentDay + 1 })
          : t("home.eyebrow", { season, week: weekInSeason })}
        title={t("home.title")}
        subtitle={playerTeam ? [playerTeam.name, playerTeam.region ? eventRegionName(playerTeam.region) : ""].filter(Boolean).join(" · ") : undefined}
        leading={playerTeam && (
          <div className="flex h-16 w-16 items-center justify-center rounded-lg border border-line bg-panel">
            <TeamLogoDisplay team={playerTeam} size={52} />
          </div>
        )}
        aside={
          <KpiStrip>
            <Kpi label={t("home.worldRank")} value={`#${worldRank || "—"}`} />
            <Kpi label={t("common.teamOvr")} value={<RatingChip value={teamOvr} size="lg" bare />} />
            <Kpi label={t("home.seasonRecord")} value={`${seasonRecord.wins}–${seasonRecord.losses}`} />
            <Kpi label={t("common.trophies")} value={playerTeam?.trophies?.length ?? 0} />
          </KpiStrip>
        }
      />
      )}
      {/* Progression B1: one next step per time scale (hidden in a cup run, a pro career and between clubs). */}
      <UpNextStrip />

      {/* The first-session guide sits at the top of the right rail but comes
          first in the DOM, so keyboard order matches what the eye reads first
          (CROSSCUT-11). Below xl it simply leads the single column. */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_400px] xl:grid-rows-[auto_1fr] xl:gap-y-0">
        <div className="min-w-0 empty:hidden xl:col-start-2 xl:row-start-1 xl:pb-4">
          <GettingStartedChecklist />
          <ClubGoalsCard />
        </div>
        <div className="min-w-0 space-y-4 xl:col-start-1 xl:row-span-2 xl:row-start-1">
          <ProCareerPanel />
          {renderHero()}
          {/* HOME-07: below xl the single column would put Decisions two screens down; here they follow the hero. */}
          <ActionCenter className="xl:hidden" />

          {/* HOME-08: panels keep their own height (no empty block under the five starters). */}
          <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
            {/* Squad status */}
            <Panel title={t("home.squadStatus")} actions={<PanelLink href="/squad">{t("home.squad")}</PanelLink>} padded={false} className="overflow-hidden">
              <table data-slot="table" className="w-full border-collapse text-left">
                <thead data-slot="table-header">
                  <tr className="border-b border-line">
                    <th data-slot="table-head" className="pl-4">{t("home.starter")}</th>
                    <th data-slot="table-head" className="px-2">{t("common.role")}</th>
                    <th data-slot="table-head" className="px-2 text-center">{t("common.ovr")}</th>
                    <th data-slot="table-head" className="px-2">{t("common.morale")}</th>
                    {/* HOME-20: load (fatigue and this week's injury chance), the value the medical
                        team's workload warnings use; training energy stays on the Training screen. */}
                    <th data-slot="table-head" className="pr-4" title={t("squad.col.loadTitle")}>{t("squad.col.load")}</th>
                  </tr>
                </thead>
                <tbody>
                  {starters.map(({ player, ovr }) => (
                    <tr key={player.id} data-slot="table-row" className="h-12 border-b border-line last:border-b-0">
                      <td className="py-1.5 pl-4 pr-2">
                        <Link href={`/player/${player.id}`} className="flex min-w-0 items-center gap-2.5 rounded-sm hover:text-gold">
                          <span className="h-8 w-8 shrink-0 overflow-hidden rounded bg-raised">
                            <PlayerPortrait src={player.portraitPath} seed={player.id} alt={player.nickname} size={32} />
                          </span>
                          <span className="truncate text-sm font-semibold text-ink-1">{player.nickname}</span>
                          {player.injury && (
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-sm bg-negative/15 px-1.5 py-0.5 text-[11px] font-semibold text-negative">
                              <Activity size={11} /> {t("common.weeksShort", { count: player.injury.weeksRemaining })}
                            </span>
                          )}
                        </Link>
                      </td>
                      <td className="px-2"><RoleTag role={player.role} /></td>
                      <td className="px-2 text-center"><RatingChip value={ovr} size="sm" /></td>
                      <td className="px-2"><Meter value={player.morale} label={t("common.morale")} trackClassName="w-8 xl:w-12" /></td>
                      <td className="pr-4"><LoadChip player={player} showRisk={false} /></td>
                    </tr>
                  ))}
                  {starters.length < 5 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-3 text-sm text-caution">
                        {tn("home.startersMissing", 5 - starters.length)}{" "}
                        <Link href="/transfers" className="font-semibold underline underline-offset-2">{t("home.findPlayers")}</Link>
                        {playerTeam?.customTeamData && !draftCup && !proActive && (
                          <>{" · "}<button type="button" onClick={() => setRosterBuilderOpen(true)} className="rounded-sm font-semibold underline underline-offset-2">{t("home.openRosterBuilder")}</button></>
                        )}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </Panel>

            <div className="min-w-0 space-y-4">
            {/* G7: a Draft Cup run has its bracket instead of a league and a board. */}
            {draftCup ? <DraftCupBracket /> : <>
            {/* League position (Phase 4.7) */}
            {playerTeamId && (
              <LeagueSnapshot league={league} playerTeamId={playerTeamId} teamsById={teamsById} dayById={leagueDayById} gameStartDate={gameStartDate} completedMatches={completedMatches} />
            )}

            {/* Board objectives; the chip opens Club → Board */}
            {!proActive && <Panel eyebrow={t("home.board")} title={t(`board.expectation.${expectationTier}`)} actions={<BoardConfidenceChip board={boardState} graceLeft={graceWeeksLeft(currentWeek, tenureStartWeek)} />} bodyClassName="pt-1">
              <dl className="divide-y divide-line text-sm">
                {objectives.length > 0 ? objectives.map(o => (
                  <div key={o.id} className="flex items-center justify-between gap-3 py-2">
                    <dt className="min-w-0 text-ink-3 leading-snug [overflow-wrap:anywhere]" title={objectiveLabel(o)}>{OBJECTIVE_SHORT.has(o.id) ? t(`home.objective.${o.id}`) : objectiveLabel(o)}</dt>
                    <dd className="shrink-0 text-xs tabular-nums">
                      <span className="text-ink-3">{t("home.target", { value: objectiveTarget(o) })}</span>
                      {o.id === "finance" && o.status === "ON_TRACK" && homeNet < 0 && cashAtSeasonEnd < o.target
                        ? <span className="ml-2 text-caution" title={t("home.now", { value: objectiveProgress(o) })}>{t("home.onPace", { value: formatCurrency(Math.round(cashAtSeasonEnd)) })}</span>
                        : <span className={cn("ml-2", o.current === undefined ? "text-ink-3" : o.status === "ON_TRACK" || o.status === "MET" ? "text-positive" : "text-caution")}>{t("home.now", { value: objectiveProgress(o) })}</span>}
                    </dd>
                  </div>
                )) : (
                  <>
                    <div className="flex items-center justify-between py-2">
                      <dt className="text-ink-3">{t("home.finishRanked")}</dt>
                      <dd className="tabular-nums text-ink-1">
                        {t("home.rankOrBetter", { rank: rankTarget })}
                        <span className={cn("ml-2 text-xs", rankOnTrack ? "text-positive" : "text-ink-3")}>{t("home.now", { value: `#${worldRank || "—"}` })}</span>
                      </dd>
                    </div>
                    <div className="flex items-center justify-between py-2">
                      <dt className="text-ink-3">{t("common.trophies")}</dt>
                      <dd className="tabular-nums text-ink-1">
                        {tierTargets.trophyTarget > 0 ? t("home.trophiesOf", { won: trophiesThisSeason, target: tierTargets.trophyTarget }) : t("home.trophiesNoneRequired", { won: trophiesThisSeason })}
                      </dd>
                    </div>
                  </>
                )}
              </dl>
              {sanctioned && sanctioned.fraction < 1 && (
                <p className="mt-3 text-xs text-ink-3">
                  {t("home.feeCap", { pct: Math.round(sanctioned.fraction * 100), max: formatCurrency(sanctioned.maxFee) })}
                </p>
              )}
            </Panel>}
            </>}
            </div>
          </div>

          <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
            {/* Finances strip */}
            {!draftCup && !proActive && <Panel
              title={t("home.finances")}
              actions={<><span className={cn("text-xs font-semibold", financeState.className)}>{t(`home.finance.${FINANCE_STATE[finance?.state ?? "STABLE"] ? finance?.state ?? "STABLE" : "STABLE"}`)}</span><PanelLink href="/finances">{t("home.ledger")}</PanelLink></>}
              padded={false}
            >
              <div className="grid grid-cols-2 divide-x divide-line border-b border-line">
                <Kpi className="px-4 py-3" label={t("common.funds")} value={formatCurrency(playerTeam?.budget ?? 0, "$", Math.abs(playerTeam?.budget ?? 0) >= 1_000_000)} />
                <Kpi
                  className="px-4 py-3"
                  label={t("home.netWeek")}
                  value={<span className={homeNet < 0 ? "text-negative" : "text-ink-1"}>{formatSignedCurrency(homeNet)}</span>}
                  // HOME-13: "Runway 955 weeks" says nothing; past two years it reads "2+ years", under half a season in caution.
                  hint={finance && homeNet < 0
                    ? homeRunway > RUNWAY_LONG_WEEKS ? t("home.runwayLong") : <span className={homeRunway < RUNWAY_SHORT_WEEKS ? "text-caution" : undefined}>{tn("home.runway", homeRunway)}</span>
                    : t("home.projected")}
                />
              </div>
              <dl className="grid grid-cols-3 divide-x divide-line text-sm">
                <div className="px-4 py-2.5">
                  <dt className="text-xs text-ink-3">{t("home.income")}</dt>
                  <dd className="tabular-nums text-ink-1">{formatSignedCurrency(finance?.income.total ?? 0)}</dd>
                </div>
                <div className="px-4 py-2.5">
                  <dt className="text-xs text-ink-3">{t("home.wages")}</dt>
                  <dd className="tabular-nums text-ink-1">{formatCurrency(-((finance?.expenses.playerWages ?? 0) + (finance?.expenses.staffWages ?? 0)))}</dd>
                </div>
                <div className="px-4 py-2.5">
                  <dt className="text-xs text-ink-3">{t("home.upkeep")}</dt>
                  <dd className="tabular-nums text-ink-1">{formatCurrency(-weeklyUpkeep(finance))}</dd>
                </div>
              </dl>
            </Panel>}

            {/* Recent results */}
            <Panel title={t("home.recentResults")} actions={<PanelLink href="/schedule">{t("home.schedule")}</PanelLink>} padded={false}>
              {recentResults.length === 0 ? (
                <p className="px-4 py-3 text-sm text-ink-3">{t("home.noMatchesPlayed")}</p>
              ) : (
                <ul className="divide-y divide-line">
                  {recentResults.map(m => {
                    const won = m.result.winnerId === playerTeamId
                    const oppId = m.homeTeamId === playerTeamId ? m.awayTeamId : m.homeTeamId
                    const opp = teams.find(t => t.id === oppId)
                    const comp = m.isScrim ? t("common.scrim") : leagueStageLabel(m) ?? tournamentFor(m.tournamentId)?.shortName ?? (m.stage ? stageName(m.stage) : undefined) ?? t("common.match")
                    return (
                      <li key={m.id}>
                        <Link href={`/match/${m.id}/result`} className="flex h-11 items-center gap-3 px-4 transition-colors hover:bg-raised">
                          <FormGuide results={[won ? "W" : "L"]} />
                          <TeamLogoDisplay team={opp} size={22} />
                          {/* The opponent's name wins the space; a long league label truncates (HOME-15). */}
                          <span className="min-w-[6rem] flex-1 truncate text-sm font-semibold text-ink-1">{opp?.name ?? t("common.unknown")}</span>
                          <span className="hidden min-w-0 max-w-[45%] truncate text-xs text-ink-3 sm:inline" title={`${comp} · ${weekLabelShort(m.week, currentWeek)}`}>{comp} · {weekLabelShort(m.week, currentWeek)}</span>
                          {/* HOME-05: never squeezed below its width, so "13–11" stays on one line at 1280. */}
                          <span className="min-w-12 shrink-0 whitespace-nowrap text-right font-display text-lg font-bold tabular-nums text-ink-1">{sideScore(m.result, m.homeTeamId === playerTeamId)}</span>
                        </Link>
                      </li>
                    )
                  })}
                </ul>
              )}
            </Panel>
          </div>

          {/* Two columns (xl and up): the rail is far taller than this column,
              so News sits here instead of leaving the bottom half empty (HOME-19, HOME-09). */}
          <Panel title={t("home.news")} padded={false} className="hidden xl:block">
            <div className="max-h-[420px] overflow-y-auto">
              <NewsFeed limit={8} />
            </div>
          </Panel>
        </div>

        {/* Right rail: decisions first */}
        <aside className="min-w-0 space-y-4 xl:col-start-2 xl:row-start-2">
          <DemoTour />
          <ActionCenter className="hidden xl:block" />
          {/* MODES-05 (audit 28): no storyline starts in a cup run. */}
          {!draftCup && <StorylinesPanel />}
          <LastWeekPanel />
          <Panel title={t("home.news")} padded={false} className="xl:hidden">
            <div className="max-h-[420px] overflow-y-auto">
              <NewsFeed limit={8} />
            </div>
          </Panel>
        </aside>
      </div>
    </div>
  )
}
