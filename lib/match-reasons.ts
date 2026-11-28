/**
 * "Why we won" for the result screen: the three recorded factors that leaned
 * hardest toward the result, and one line per player on what drove their
 * rating. Built only from the round log (kills, openings, trades, clutches,
 * grenade damage, buys) and the public scoreboard, like match-insights.
 *
 * Each factor gets a rough swing in rounds so they can be ranked against
 * each other. The weights are deliberately simple; the lines say what
 * happened, not a proof of cause.
 */
import type { MatchEvent, MatchResult, PlayerMatchStats, RoundResult } from '@/types'
import { coachCallLabel } from '@/engine/match/coach-calls'
import { t, tn } from '@/lib/i18n'

export interface MatchReason {
    key: 'opening' | 'trades' | 'clutches' | 'pistols' | 'buys' | 'utility' | 'multikills'
    /** Rough rounds this factor moved toward the managed team (negative = toward the opponent). */
    swing: number
    text: string
}

export interface PlayerReason { playerId: string; rating: number; line: string }

export interface MatchReasons {
    reasons: MatchReason[]
    players: PlayerReason[]
    /** Mid-round coach calls (R2), when any were made. */
    calls: CallsReason | null
    /** Anti-strat counters (R3), when any were played. */
    counters: CounterLine[]
}

/** One anti-strat counter over a map: how often it ran, how often it met their habit, and the rounds won. */
export interface CounterLine {
    map: string
    side: 'ct' | 't'
    label: string
    rounds: number
    /** Rounds where they kept to the habit the counter plays against. */
    met: number
    won: number
    text: string
}

/** R3: each counter the manager picked, per map and side, from the rounds it was played on. */
export function counterLines(result: MatchResult, teamId: string): CounterLine[] {
    const lines = new Map<string, CounterLine>()
    for (const map of result.maps) {
        for (const r of map.rounds ?? []) {
            const side = r.plan?.counter
            if (!side || !r.plan) continue
            const site = side === 'ct' ? (r.plan.ctSetup === 'stack-A' ? 'A' : 'B') : r.plan.site
            const key = `${map.map}:${side}`
            const line = lines.get(key) ?? { map: map.map, side, label: side === 'ct' ? t('why.counter.ctLabel', { site: site ?? '' }) : t('why.counter.tLabel', { site: site ?? '' }), rounds: 0, met: 0, won: 0, text: '' }
            line.rounds++
            if (side === 'ct' ? r.plan.read === 'right' : r.plan.ctHabit) line.met++
            if (r.winningTeamId === teamId) line.won++
            lines.set(key, line)
        }
    }
    return [...lines.values()].map(l => ({
        ...l,
        text: l.side === 'ct'
            ? t('why.counter.ct', { rounds: l.rounds, met: l.met, won: l.won })
            : t('why.counter.t', { rounds: l.rounds, met: l.met, won: l.won }),
    }))
}

/** One mid-round call and what it did to its round. */
export interface CallLine {
    map: string
    round: number
    label: string
    /** 'won' = the call turned a lost round into a win, 'lost' = the reverse, null = same result either way. */
    flipped: 'won' | 'lost' | null
}

export interface CallsReason {
    calls: CallLine[]
    /** Rounds the calls won minus rounds they lost. */
    swing: number
    text: string
}

/**
 * Each call is judged against the same round played with the calls before it
 * but not this one (recorded when the call was made); its own result is the
 * next call's comparison, or the round's result for the last call.
 */
export function coachCallsReason(result: MatchResult, teamId: string): CallsReason | null {
    const calls: CallLine[] = []
    for (const map of result.maps) {
        for (const r of map.rounds ?? []) {
            const made = r.managerCall?.coachCalls ?? []
            const won = r.winningTeamId === teamId
            made.forEach((c, i) => {
                const withIt = i + 1 < made.length ? made[i + 1].without === 'won' : won
                const without = c.without === 'won'
                calls.push({ map: map.map, round: r.roundNumber, label: coachCallLabel(c.kind), flipped: withIt === without ? null : withIt ? 'won' : 'lost' })
            })
        }
    }
    if (!calls.length) return null
    const gained = calls.filter(c => c.flipped === 'won').length
    const cost = calls.filter(c => c.flipped === 'lost').length
    const parts = [tn('why.calls.made', calls.length)]
    if (gained) parts.push(tn('why.calls.gained', gained))
    if (cost) parts.push(tn('why.calls.cost', cost))
    if (!gained && !cost) parts.push(calls.length === 1 ? t('why.calls.noneOne') : t('why.calls.none'))
    const text = parts.join(' ')
    return { calls, swing: gained - cost, text }
}

const BUY_RANK: Record<string, number> = { PISTOL: 0, ECO: 0, FORCE: 1, SEMIBUY: 2, FULL: 3, 'DOUBLE AWP': 3 }

interface Side { openings: number; openingRoundsWon: number; trades: number; clutches: number; pistols: number; underdog: number; utility: number; multikills: number }
const emptySide = (): Side => ({ openings: 0, openingRoundsWon: 0, trades: 0, clutches: 0, pistols: 0, underdog: 0, utility: 0, multikills: 0 })

interface PlayerTally { openings: number; openingDeaths: number; trades: number; clutches: string[]; multikills: number; utility: number }
const emptyTally = (): PlayerTally => ({ openings: 0, openingDeaths: 0, trades: 0, clutches: [], multikills: 0, utility: 0 })

function kills(r: RoundResult): MatchEvent[] {
    return (r.events ?? []).filter(e => e.type === 'KILL').sort((a, b) => a.time - b.time)
}

export function buildMatchReasons(args: { result: MatchResult; teamId: string; isHome: boolean; ownLineup: string[]; opponentLineup: string[] }): MatchReasons {
    const { result, teamId, isHome, ownLineup, opponentLineup } = args
    const ownSet = new Set(ownLineup), oppSet = new Set(opponentLineup)
    const own = emptySide(), opp = emptySide()
    const tally = new Map<string, PlayerTally>()
    const tallyOf = (id: string) => { let x = tally.get(id); if (!x) { x = emptyTally(); tally.set(id, x) } return x }
    const sideOf = (id?: string) => !id ? undefined : ownSet.has(id) ? own : oppSet.has(id) ? opp : undefined
    let opportunities = 0

    for (const map of result.maps) {
        for (const r of map.rounds ?? []) {
            const ownWon = r.winningTeamId === teamId
            const ks = kills(r)
            if (ks.length) {
                const first = ks.find(e => e.isOpening) ?? ks[0]
                const s = sideOf(first.playerId)
                if (s) {
                    s.openings++
                    if ((s === own) === ownWon) s.openingRoundsWon++
                    opportunities++
                    tallyOf(first.playerId!).openings++
                    if (first.victimId) tallyOf(first.victimId).openingDeaths++
                }
            }
            const perPlayer = new Map<string, number>()
            for (const e of ks) {
                if (!e.playerId) continue
                perPlayer.set(e.playerId, (perPlayer.get(e.playerId) ?? 0) + 1)
                if (e.isTrade) { const s = sideOf(e.playerId); if (s) s.trades++; tallyOf(e.playerId).trades++ }
            }
            for (const [pid, n] of perPlayer) if (n >= 4) { const s = sideOf(pid); if (s) s.multikills++; tallyOf(pid).multikills++ }
            for (const e of r.events ?? []) {
                if (e.type !== 'CLUTCH' || !e.playerId) continue
                const s = sideOf(e.playerId)
                if (s) s.clutches++
                tallyOf(e.playerId).clutches.push(e.details ?? 'clutch')
            }
            for (const u of r.utility ?? []) {
                if (!u.dmg) continue
                const s = sideOf(u.playerId)
                if (s) s.utility += u.dmg
                tallyOf(u.playerId).utility += u.dmg
            }
            if (r.roundNumber === 1 || r.roundNumber === 13) (ownWon ? own : opp).pistols++
            const ownBuy = r.buys ? (isHome ? r.buys.home : r.buys.away) : undefined
            const oppBuy = r.buys ? (isHome ? r.buys.away : r.buys.home) : undefined
            if (ownBuy && oppBuy && ownBuy !== 'PISTOL' && BUY_RANK[ownBuy] !== undefined && BUY_RANK[oppBuy] !== undefined) {
                if (ownWon && BUY_RANK[ownBuy] < BUY_RANK[oppBuy]) own.underdog++
                if (!ownWon && BUY_RANK[oppBuy] < BUY_RANK[ownBuy]) opp.underdog++
            }
        }
    }

    const reasons: MatchReason[] = []
    if (opportunities > 0) {
        const conv = (s: Side) => s.openings ? Math.round((s.openingRoundsWon / s.openings) * 100) : 0
        // An opening kill is worth about a third of a round over winning the duel 50/50.
        reasons.push({
            key: 'opening', swing: (own.openings - opp.openings) * 0.35,
            text: t('why.opening', { own: own.openings, opp: opp.openings, ownPct: conv(own), oppPct: conv(opp) }),
        })
    }
    if (own.trades + opp.trades > 0) reasons.push({
        key: 'trades', swing: (own.trades - opp.trades) * 0.25,
        text: t(own.trades >= opp.trades ? 'why.trades.ahead' : 'why.trades.behind', { own: own.trades, opp: opp.trades }),
    })
    if (own.clutches + opp.clutches > 0) reasons.push({
        key: 'clutches', swing: own.clutches - opp.clutches,
        text: t('why.clutches', { own: own.clutches, opp: opp.clutches }),
    })
    if (own.pistols + opp.pistols > 0) reasons.push({
        key: 'pistols', swing: (own.pistols - opp.pistols) * 1.5,
        text: t('why.pistols', { own: own.pistols, opp: opp.pistols }),
    })
    if (own.underdog + opp.underdog > 0) reasons.push({
        key: 'buys', swing: own.underdog - opp.underdog,
        text: t(own.underdog >= opp.underdog ? 'why.buys.ahead' : 'why.buys.behind', { own: own.underdog, opp: opp.underdog }),
    })
    if (own.utility + opp.utility > 0) reasons.push({
        key: 'utility', swing: (own.utility - opp.utility) / 300,
        text: t('why.utility', { own: own.utility, opp: opp.utility }),
    })
    if (own.multikills + opp.multikills > 0) reasons.push({
        // A four-kill round is usually won, but often would have been anyway.
        key: 'multikills', swing: (own.multikills - opp.multikills) * 0.6,
        text: t('why.multikills', { own: own.multikills, opp: opp.multikills }),
    })

    const won = result.winnerId === teamId
    const leaning = reasons.filter(r => (won ? r.swing > 0 : r.swing < 0)).sort((a, b) => Math.abs(b.swing) - Math.abs(a.swing))

    const players: PlayerReason[] = []
    for (const id of ownLineup) {
        const s: PlayerMatchStats | undefined = result.playerStats?.[id]
        if (!s) continue
        players.push({ playerId: id, rating: s.rating, line: playerLine(s, tally.get(id) ?? emptyTally()) })
    }
    players.sort((a, b) => b.rating - a.rating)

    return { reasons: leaning.slice(0, 3), players, calls: coachCallsReason(result, teamId), counters: counterLines(result, teamId) }
}

/** What drove one player's rating: up to two strengths, then the main weakness. */
export function playerLine(s: PlayerMatchStats, p: PlayerTally): string {
    const good: string[] = [], bad: string[] = []
    const adr = Math.round(s.adr)
    if (p.clutches.length) good.push(p.clutches.length === 1 ? t('why.p.clutch', { details: p.clutches[0] }) : tn('why.p.clutches', p.clutches.length))
    if (p.multikills) good.push(tn('why.p.multikills', p.multikills))
    if (p.openings >= 3 && p.openings > p.openingDeaths) good.push(tn('why.p.openings', p.openings))
    if (adr >= 85) good.push(t('why.p.adr', { adr }))
    if (p.trades >= 3) good.push(tn('why.p.trades', p.trades))
    if (p.utility >= 150) good.push(t('why.p.utility', { n: p.utility }))
    if (p.openingDeaths >= 3 && p.openingDeaths > p.openings) bad.push(tn('why.p.diedFirst', p.openingDeaths))
    if (adr < 60) bad.push(t('why.p.lowAdr', { adr }))
    if (s.kast < 60) bad.push(t('why.p.kast', { pct: 100 - Math.round(s.kast) }))
    const parts = [...good.slice(0, 2), ...bad.slice(0, 1)]
    // Nothing stood out: "steady" only for an ordinary rating; a low one (the
    // screen marks it red and lists the player as struggling) is a quiet game (MATCHDAY-09).
    if (!parts.length) return t(s.rating < 0.9 ? 'why.p.quiet' : 'why.p.steady', { kills: s.kills, deaths: s.deaths, adr })
    const text = parts.join(', ')
    return text.charAt(0).toUpperCase() + text.slice(1) + '.'
}

/**
 * C1: one line on how the result is judged against the pre-match odds
 * (ranking points). Morale and form move by resultSurpriseFactor, so an
 * expected result moves them less and an upset more.
 *
 * NEWPLAYER-06: `winChance` is the win chance the prep screen showed (the
 * managed side's, recorded with the result). "An upset", "Expected", "A
 * setback" and "the stronger side" are only said when it agrees; otherwise
 * the line names the ranking points' effect on morale and form alone.
 */
export function oddsLine(expected: number | undefined, won: boolean, winChance?: number): string | null {
    if (typeof expected !== 'number' || !Number.isFinite(expected)) return null
    const pct = Math.round(expected * 100)
    if (pct >= 40 && pct <= 60) return t('why.odds.even', { pct })
    const known = typeof winChance === 'number' && Number.isFinite(winChance)
    const underdog = !known || winChance! < 0.5
    const favourite = !known || winChance! > 0.5
    if (won) return pct < 40
        ? t(underdog ? 'why.odds.upset' : 'why.odds.upsetPlain', { pct })
        : t(favourite ? 'why.odds.expected' : 'why.odds.expectedPlain', { pct })
    return pct > 60
        ? t(favourite ? 'why.odds.setback' : 'why.odds.setbackPlain', { pct })
        : t(underdog ? 'why.odds.stronger' : 'why.odds.strongerPlain', { pct })
}
