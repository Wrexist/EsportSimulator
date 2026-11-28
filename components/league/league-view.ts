/**
 * Read-only view helpers for the regional league (Phase 4.7): table rows
 * with promotion/relegation zones and form, split progress, the previous
 * split's outcome, and the label every screen uses for a league fixture.
 * Pure functions over the save's league state; nothing here mutates it.
 */

import type {
    LeagueDivision,
    LeagueFixture,
    LeagueRegion,
    LeagueSplit,
    LeagueSplitSummary,
    LeagueState,
} from "@/engine/save-types"
import { isLeagueMatchId, weekOfSeason } from "@/engine/season/regional-league"
import { LEAGUE_TUNING, leagueCentralPayment } from "@/lib/balance-tuning"
import { ordinalLabel, t, tn } from "@/lib/i18n"
import { formatCurrency, formatSignedCurrency } from "@/lib/utils-extended"
import { divisionLevelName, divisionName, regionName as displayRegionName, stageName } from "@/lib/display-names"

export const LEAGUE_REGIONS: LeagueRegion[] = ["EUROPE", "CIS", "AMERICAS", "ASIA_PACIFIC"]

/** A league region's name in the active language. */
export function regionName(region: LeagueRegion): string {
    return displayRegionName(region)
}

// ---------------------------------------------------------------- labels

interface FixtureLike {
    id?: string | null
    tournamentId?: string | null
    stage?: string | null
}

/** True for a regional league fixture (scheduled or completed). */
export function isLeagueFixture(m: FixtureLike | null | undefined): boolean {
    return !!m && (isLeagueMatchId(m.tournamentId) || isLeagueMatchId(m.id))
}

/**
 * The competition label of a league fixture: its stage text, e.g.
 * "Europe Division 3 · Round 5". Null for anything that is not a league
 * fixture, so callers fall back to their tournament/scrim naming.
 */
export function leagueStageLabel(m: FixtureLike | null | undefined): string | null {
    if (!isLeagueFixture(m)) return null
    return m?.stage?.trim() ? stageName(m.stage) : t("common.regionalLeague")
}

/** "Europe Division 3 · Round 5" → "Europe Division 3" (the division part of the stage). */
export function leagueDivisionLabel(m: FixtureLike | null | undefined): string | null {
    const stage = leagueStageLabel(m)
    return stage ? stage.split(" · ")[0] : null
}

// ---------------------------------------------------------------- table

export type LeagueZone = "promotion" | "relegation" | null

/** Deepest division level of a region in this split (no relegation from it). */
export function bottomLevelOf(split: Pick<LeagueSplit, "divisions"> | undefined, region: LeagueRegion): number {
    const levels = (split?.divisions ?? []).filter(d => d.region === region).map(d => d.level)
    return levels.length ? Math.max(...levels) : 1
}

/**
 * Promotion/relegation zone of a table position, with the engine's rules:
 * the top PROMOTED go up unless this is division 1, the bottom RELEGATED go
 * down unless this is the region's lowest division.
 */
export function zoneFor(position: number, size: number, level: number, bottomLevel: number): LeagueZone {
    if (position < 1 || position > size) return null
    if (level > 1 && position <= LEAGUE_TUNING.PROMOTED) return "promotion"
    if (level < bottomLevel && position > size - LEAGUE_TUNING.RELEGATED) return "relegation"
    return null
}

/** One line per zone rule of a division, e.g. "Top 2 promoted to Division 2". */
export function zoneRules(level: number, bottomLevel: number): string[] {
    const rules: string[] = []
    if (level > 1) rules.push(t("league.rule.promoted", { count: LEAGUE_TUNING.PROMOTED, division: divisionLevelName(level - 1) }))
    else rules.push(t("league.rule.title"))
    if (level < bottomLevel) rules.push(t("league.rule.relegated", { count: LEAGUE_TUNING.RELEGATED, division: divisionLevelName(level + 1) }))
    return rules
}

// ---------------------------------------------------------------- pay and the next rung

/** What a division level pays (LEAGUE_TUNING; the last table value covers every deeper level). */
export interface DivisionPay {
    level: number
    /** Central payment per week. */
    centralPayment: number
    /** Split prize pool. */
    prizePool: number
    /** First place's share of the pool. */
    firstPrize: number
}

export function divisionPay(level: number): DivisionPay {
    const lvl = Math.max(1, Math.floor(Number.isFinite(level) ? level : 1))
    const pools = LEAGUE_TUNING.SPLIT_PRIZE_POOL_BY_LEVEL
    const prizePool = pools[Math.min(pools.length, lvl) - 1]
    return { level: lvl, centralPayment: leagueCentralPayment(lvl), prizePool, firstPrize: Math.round(prizePool * LEAGUE_TUNING.SPLIT_PRIZE_SHARES[0]) }
}

/**
 * The next rung of a division's ladder: the promotion places and what the
 * division above pays, or (in Division 1) what first place means. The
 * relegation zone is not part of it. `lastWeek` is the season week of the
 * division's last round.
 */
export type PromotionTarget =
    | { kind: "promotion"; count: number; to: DivisionPay; payRise: number; lastWeek: number }
    | { kind: "title"; pay: DivisionPay; lastWeek: number }

export function promotionTarget(
    division: Pick<LeagueDivision, "level" | "fixtures">,
    split: Pick<LeagueSplit, "lastWeek">,
): PromotionTarget {
    const weeks = division.fixtures.map(f => f.week).filter(Number.isFinite)
    const lastWeek = weekOfSeason(weeks.length ? Math.max(...weeks) : split.lastWeek)
    if (division.level <= 1) return { kind: "title", pay: divisionPay(1), lastWeek }
    const to = divisionPay(division.level - 1)
    return { kind: "promotion", count: LEAGUE_TUNING.PROMOTED, to, payRise: to.centralPayment - divisionPay(division.level).centralPayment, lastWeek }
}

/**
 * The target as one short line (it must fit Home's card at 1280, HOME-06) and
 * a tooltip with the prize pool and the week of the last round, e.g.
 * "Top 2 go up to Division 7 · $2,800 a week (+$300)".
 */
export function promotionTargetText(target: PromotionTarget): { text: string; title: string } {
    const money = (n: number) => formatCurrency(n, "$", false)
    if (target.kind === "title") {
        const params = { prize: money(target.pay.firstPrize), pool: money(target.pay.prizePool), week: target.lastWeek }
        return { text: t("leagueCard.target.title", params), title: t("leagueCard.target.titleHint", params) }
    }
    const params = {
        count: target.count,
        division: divisionLevelName(target.to.level),
        pay: money(target.to.centralPayment),
        rise: formatSignedCurrency(target.payRise, "$", false),
        pool: money(target.to.prizePool),
        week: target.lastWeek,
    }
    return target.payRise > 0
        ? { text: t("leagueCard.target.up", params), title: t("leagueCard.target.upHint", params) }
        : { text: t("leagueCard.target.upSame", params), title: t("leagueCard.target.upSameHint", params) }
}

/**
 * The promotion/relegation moment's league payment hint: how the new
 * division's weekly payment compares with the one left, in plain words.
 * Reads only the numbers stored on the moment, so older moments render too.
 */
export function centralPaymentHint(pay: { from: number; to: number }, fromLabel: string): string {
    const division = divisionName(fromLabel)
    const amount = formatCurrency(Math.abs(pay.to - pay.from), "$", false)
    if (pay.to > pay.from) return t("mo.payMore", { amount, division })
    if (pay.to < pay.from) return t("mo.payLess", { amount, division })
    return t("mo.paySame", { division })
}

export type FormLetter = "W" | "L"

function involves(f: LeagueFixture, teamId: string): boolean {
    return f.home === teamId || f.away === teamId
}

/** Last `n` league results of a club in a division, oldest first. */
export function teamForm(division: Pick<LeagueDivision, "fixtures">, teamId: string, n = 5): FormLetter[] {
    return division.fixtures
        .filter(f => f.result && involves(f, teamId))
        .sort((a, b) => a.round - b.round)
        .slice(-n)
        .map(f => (f.result!.winnerId === teamId ? "W" : "L"))
}

export interface LeagueTableRow {
    position: number
    teamId: string
    played: number
    wins: number
    losses: number
    points: number
    mapDiff: number
    roundDiff: number
    form: FormLetter[]
    zone: LeagueZone
    isPlayer: boolean
}

/** The division table as display rows (standings order, zones, form). */
export function leagueTableRows(division: LeagueDivision, bottomLevel: number, playerTeamId?: string | null): LeagueTableRow[] {
    const size = division.standings.length
    return division.standings.map((s, i) => ({
        position: i + 1,
        teamId: s.teamId,
        played: s.played,
        wins: s.wins,
        losses: s.losses,
        points: s.points,
        mapDiff: s.mapDiff,
        roundDiff: s.roundDiff,
        form: teamForm(division, s.teamId),
        zone: zoneFor(i + 1, size, division.level, bottomLevel),
        isPlayer: !!playerTeamId && s.teamId === playerTeamId,
    }))
}

export interface TableSituation {
    text: string
    tone: "positive" | "neutral" | "caution" | "negative"
}

/** One line on where a club stands against the zones (rows carry them), in points. */
export function tableSituation(rows: LeagueTableRow[], teamId: string, level: number): TableSituation | null {
    const me = rows.find(r => r.teamId === teamId)
    if (!me) return null
    if (rows.every(r => r.played === 0)) return { text: t("league.situation.noRounds"), tone: "neutral" }
    const pts = (n: number) => tn("league.points", n)
    const size = rows.length
    if (me.zone === "promotion") return { text: t("league.situation.promotion"), tone: "positive" }
    if (me.zone === "relegation") {
        const safe = rows[size - LEAGUE_TUNING.RELEGATED - 1]
        const gap = safe ? safe.points - me.points : 0
        return { text: gap > 0 ? t("league.situation.relegationGap", { points: pts(gap) }) : t("league.situation.relegationLevel"), tone: "negative" }
    }
    if (level === 1) {
        if (me.position === 1) return { text: t("league.situation.top"), tone: "positive" }
        const gap = rows[0].points - me.points
        return { text: gap > 0 ? t("league.situation.behindLeader", { points: pts(gap) }) : t("league.situation.levelLeader"), tone: "neutral" }
    }
    const last = rows[LEAGUE_TUNING.PROMOTED - 1]
    const gap = last ? last.points - me.points : 0
    return { text: gap > 0 ? t("league.situation.offPromotion", { points: pts(gap) }) : t("league.situation.levelPromotion"), tone: "neutral" }
}

/** Map difference only says something beyond W–L when series are longer than one map. */
export function showsMapDiff(division: Pick<LeagueDivision, "standings">): boolean {
    return division.standings.some(s => s.mapDiff !== s.wins - s.losses)
}

export function signed(n: number): string {
    return n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : "0"
}

// ---------------------------------------------------------------- progress

export interface RoundProgress {
    /** Rounds whose every fixture has a result. */
    played: number
    total: number
    /** The round being played next (equals `total` once the division is done). */
    current: number
    completed: boolean
}

export function divisionRounds(division: Pick<LeagueDivision, "fixtures" | "completed">): RoundProgress {
    const rounds = new Map<number, boolean>()
    for (const f of division.fixtures) rounds.set(f.round, (rounds.get(f.round) ?? true) && !!f.result)
    const total = rounds.size ? Math.max(...rounds.keys()) : 0
    const played = [...rounds.values()].filter(Boolean).length
    const completed = !!division.completed || (total > 0 && played >= total)
    return { played, total, current: completed ? total : Math.min(total, played + 1), completed }
}

/** "Split 1 · Round 5 of 18" / "Split 1 · Final table". */
export function splitProgressLabel(split: Pick<LeagueSplit, "split">, division: Pick<LeagueDivision, "fixtures" | "completed">): string {
    const r = divisionRounds(division)
    if (r.total === 0) return t("league.split", { n: split.split })
    return r.completed ? t("league.splitFinal", { n: split.split }) : t("league.splitRound", { n: split.split, round: r.current, total: r.total })
}

/** "Weeks 2–24" in season weeks (the split stores absolute weeks). */
export function splitWeeksLabel(split: Pick<LeagueSplit, "firstWeek" | "lastWeek">): string {
    return t("league.weeksRange", { from: weekOfSeason(split.firstWeek), to: weekOfSeason(split.lastWeek) })
}

/** When the next split is drawn, e.g. "Split 2 is drawn in week 26" / "Season 2 split 1 is drawn in week 1". */
export function nextDrawLabel(split: Pick<LeagueSplit, "split" | "season">): string {
    const next = LEAGUE_TUNING.SPLITS.find(s => s.split > split.split)
    return next
        ? t("league.nextDraw", { n: next.split, week: next.drawWeek })
        : t("league.nextSeasonDraw", { season: split.season + 1, week: LEAGUE_TUNING.SPLITS[0].drawWeek })
}

// ---------------------------------------------------------------- divisions

/** Divisions grouped by region (region order, then level). */
export function divisionsByRegion(split: Pick<LeagueSplit, "divisions"> | undefined): Array<{ region: LeagueRegion; divisions: LeagueDivision[] }> {
    return LEAGUE_REGIONS
        .map(region => ({ region, divisions: (split?.divisions ?? []).filter(d => d.region === region).sort((a, b) => a.level - b.level) }))
        .filter(g => g.divisions.length > 0)
}

// ---------------------------------------------------------------- fixtures

export interface ClubFixture {
    fixture: LeagueFixture
    opponentId: string
    home: boolean
    /** Result from the club's side (set once the table has read it). */
    won?: boolean
    /** "13–9" rounds for a single map, maps otherwise; from the club's side. */
    score?: string
}

/** A club's league fixtures in a division: upcoming (soonest first) and played (newest first). */
export function clubFixtures(division: Pick<LeagueDivision, "fixtures">, teamId: string): { upcoming: ClubFixture[]; played: ClubFixture[] } {
    const mine = division.fixtures.filter(f => involves(f, teamId)).map<ClubFixture>(f => {
        const home = f.home === teamId
        const r = f.result
        if (!r) return { fixture: f, opponentId: home ? f.away : f.home, home }
        const singleMap = r.homeMaps + r.awayMaps <= 1 && (r.homeRounds > 0 || r.awayRounds > 0)
        const [us, them] = singleMap
            ? (home ? [r.homeRounds, r.awayRounds] : [r.awayRounds, r.homeRounds])
            : (home ? [r.homeMaps, r.awayMaps] : [r.awayMaps, r.homeMaps])
        return { fixture: f, opponentId: home ? f.away : f.home, home, won: r.winnerId === teamId, score: r.forfeit ? t("league.forfeitShort") : `${us}–${them}` }
    })
    return {
        upcoming: mine.filter(c => !c.fixture.result).sort((a, b) => a.fixture.week - b.fixture.week || a.fixture.round - b.fixture.round),
        played: mine.filter(c => c.fixture.result).sort((a, b) => b.fixture.round - a.fixture.round),
    }
}

/**
 * Table context for a league match header, e.g. "4th, 9 pts v 6th, 6 pts"
 * (first team first). Null when the fixture's division is not in the
 * current split (an archived split) or either club is missing.
 */
export function leagueMatchContext(
    league: Pick<LeagueState, "current"> | undefined,
    m: { tournamentId?: string | null; homeTeamId: string; awayTeamId: string },
    firstTeamId: string,
): string | null {
    const division = league?.current?.divisions.find(d => d.id === m.tournamentId)
    // Before the first round the order is only the draw: no table to speak of.
    if (!division || division.standings.every(s => s.played === 0)) return null
    const secondTeamId = firstTeamId === m.homeTeamId ? m.awayTeamId : m.homeTeamId
    const at = (id: string) => {
        const i = division.standings.findIndex(s => s.teamId === id)
        return i < 0 ? null : t("league.contextSide", { position: ordinalLabel(i + 1), points: tn("league.points", division.standings[i].points) })
    }
    const a = at(firstTeamId), b = at(secondTeamId)
    return a && b ? t("league.contextVs", { a, b }) : null
}

// ---------------------------------------------------------------- history

export type SplitFate = "promoted" | "relegated" | "stayed"

export interface SplitOutcome {
    splitId: string
    season: number
    split: 1 | 2
    divisionName: string
    level: number
    position: number
    size: number
    points: number
    wins: number
    losses: number
    champion: boolean
    fate: SplitFate
    /** "Division 2" for a move, otherwise null. */
    movedTo: string | null
}

/** The club's most recent finished split (newest archived table that contains it). */
export function previousSplitOutcome(league: Pick<LeagueState, "history"> | undefined, teamId: string): SplitOutcome | null {
    const history: LeagueSplitSummary[] = league?.history ?? []
    for (let i = history.length - 1; i >= 0; i--) {
        const summary = history[i]
        for (const d of summary.divisions) {
            const idx = d.table.findIndex(row => row[0] === teamId)
            if (idx < 0) continue
            const [, points, wins, losses] = d.table[idx]
            const fate: SplitFate = d.promoted?.includes(teamId) ? "promoted" : d.relegated?.includes(teamId) ? "relegated" : "stayed"
            return {
                splitId: summary.id, season: summary.season, split: summary.split,
                divisionName: d.name, level: d.level, position: idx + 1, size: d.table.length,
                points, wins, losses, champion: d.championId === teamId, fate,
                movedTo: fate === "promoted" ? divisionLevelName(d.level - 1) : fate === "relegated" ? divisionLevelName(d.level + 1) : null,
            }
        }
    }
    return null
}

/** One sentence for a finished split, e.g. "3rd of 10 in Europe Division 3 (7W–2L, 21 pts). Promoted to Division 2." */
export function splitOutcomeText(o: SplitOutcome): string {
    const head = t(o.champion ? "league.outcome.champions" : "league.outcome.place", {
        position: ordinalLabel(o.position), size: o.size, division: divisionName(o.divisionName), wins: o.wins, losses: o.losses, points: tn("league.points", o.points),
    })
    if (o.fate === "promoted") return t("league.outcome.promoted", { head, division: o.movedTo ?? "" })
    if (o.fate === "relegated") return t("league.outcome.relegated", { head, division: o.movedTo ?? "" })
    return t("league.outcome.stayed", { head, division: divisionLevelName(o.level) })
}
