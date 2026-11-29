/**
 * The managed club's own result told as one story (first-hours content G9).
 *
 * One news item per official match, with a headline that says what only this
 * match had (an upset, a comeback, overtime, a clean sweep, a heavy defeat, a
 * run of results, a table move, a first league win, the MVP's day) and a body
 * that adds the facts the headline does not repeat: never "X beat Y 13–8" over
 * "X won 13–8 against Y" again.
 *
 * Both paths that record an own result use it: a match played or simulated
 * from its stop (store/slices/match-simulation-slice.ts) and a match the week
 * tick auto-played (engine/processors/narrative-news.ts).
 *
 * Pure and deterministic: reads the save only. The headline variant is chosen
 * by a hash of the match id, never by the tick's RNG, and the club's previous
 * own headline is never used twice in a row.
 */

import type { CompletedMatchSaveData, GameSave, LeagueDivision, NewsFeedItem, TeamSaveData } from "@/engine/save-types"
import { careerRivalOf } from "@/engine/content/career-rival"
import { LIST_REF, ORDINAL_REF, JOIN_REF, type TextParam, type TextRef } from "@/lib/i18n"
import { divisionRef } from "@/lib/news-ref"
import { sideScore } from "@/lib/week-changes"
import { FIRST_HOURS_NEWS } from "@/lib/balance-tuning"
import { MATCH_STRUCTURE } from "@/lib/constants"
import { isOfficialMatch } from "@/engine/personality"
import { divisionWithPendingResults } from "@/engine/season/regional-league"
import { bottomLevelOf, zoneFor } from "@/engine/season/league-zones"

/** Pre-match odds under which the winner's result is an upset (NEWPLAYER-15). */
export const UPSET_NEWS_EXPECTED = 0.25

export type OwnResultAngle =
    | "upset" | "comeback" | "overtime" | "firstWin" | "top" | "streak" | "sweep" | "rout" | "close" | "carry" | "win"
    | "derby" | "shock" | "derbyLoss" | "otLoss" | "heavy" | "lossRun" | "closeLoss" | "loss"

export interface OwnResultSource {
    playerTeamId: string
    completedMatches: readonly CompletedMatchSaveData[]
    newsFeed: readonly Pick<NewsFeedItem, "week" | "matchId" | "titleRef">[]
    players: readonly { id: string; nickname?: string }[]
    league?: GameSave["league"]
    /** The clubs' rivalry records: a match against the career rival is a derby (engine/content/career-rival.ts). */
    teams?: readonly Pick<TeamSaveData, "id" | "rivalries">[]
}

export interface OwnResultInput {
    /** The match as recorded (already in completedMatches). */
    match: CompletedMatchSaveData
    own: { id: string; name: string; rosterIds?: readonly string[] }
    opp: { id: string; name: string }
    /** The competition, as the old body named it (a division, a cup run, an event name). */
    event?: TextParam
    /** World ranks before the match (only the played path knows them): the giant-killer headline names them. */
    ranks?: { own: number; opp: number }
}

export interface OwnResultStory {
    angle: OwnResultAngle
    title: TextRef
    content: TextRef
}

/** FNV-1a: a stable number from a text (the match id). */
export function storyHash(text: string): number {
    let h = 0x811c9dc5
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i)
        h = Math.imul(h, 0x01000193) >>> 0
    }
    return h >>> 0
}

type MapLike = { map?: string; homeScore?: number; awayScore?: number; finalScore?: { team1: number; team2: number }; rounds?: Array<{ winningTeamId?: string }> }

const mapScore = (m: MapLike): [number, number] => [m.finalScore?.team1 ?? m.homeScore ?? 0, m.finalScore?.team2 ?? m.awayScore ?? 0]

/** Biggest round deficit the club came back from on a map it won, with the score at that point. */
function comebackOf(maps: readonly MapLike[], ownId: string, ownHome: boolean): { down: string; map?: string; final: string } | null {
    let best: { gap: number; down: string; map?: string; final: string } | null = null
    for (const m of maps) {
        const [h, a] = mapScore(m)
        const [own, opp] = ownHome ? [h, a] : [a, h]
        if (own <= opp || !m.rounds?.length) continue
        let o = 0, p = 0
        for (const r of m.rounds) {
            if (r.winningTeamId === ownId) o++
            else p++
            const gap = p - o
            if (gap >= FIRST_HOURS_NEWS.COMEBACK_DEFICIT && (!best || gap > best.gap)) best = { gap, down: `${o}–${p}`, map: m.map, final: `${own}–${opp}` }
        }
    }
    return best && { down: best.down, map: best.map, final: best.final }
}

/** Trailing run of the same result in the club's official matches, up to and including this one. */
function runOf(src: OwnResultSource, matchId: string, won: boolean): number {
    const own = src.completedMatches.filter(m => isOfficialMatch(m) && m.result?.winnerId && (m.homeTeamId === src.playerTeamId || m.awayTeamId === src.playerTeamId))
    const end = own.findIndex(m => m.id === matchId)
    if (end < 0) return 0
    let n = 0
    for (let i = end; i >= 0; i--) {
        if ((own[i].result.winnerId === src.playerTeamId) !== won) break
        n++
    }
    return n
}

interface TableMove {
    division: LeagueDivision
    before?: number
    after: number
    wins: number
    promotion: boolean
}

/** Where this league result left the club in its division, and where it stood just before. */
function tableMove(src: OwnResultSource, matchId: string): TableMove | null {
    const split = src.league?.current
    const div = split?.divisions.find(d => d.fixtures.some(f => f.id === matchId))
    if (!split || !div || div.completed) return null
    // This fixture without its result, then the table with and without the match.
    const base = { ...div, fixtures: div.fixtures.map(f => (f.id === matchId ? { ...f, result: undefined } : f)) }
    const after = divisionWithPendingResults(base, src.completedMatches)
    const before = divisionWithPendingResults(base, src.completedMatches.filter(m => m.id !== matchId))
    const pos = (d: LeagueDivision) => {
        const i = d.standings.findIndex(s => s.teamId === src.playerTeamId)
        return i >= 0 ? i + 1 : undefined
    }
    const now = pos(after)
    const row = after.standings.find(s => s.teamId === src.playerTeamId)
    if (!now || !row || row.played === 0) return null
    const wasPlayed = (before.standings.find(s => s.teamId === src.playerTeamId)?.played ?? 0) > 0
    return {
        division: div,
        before: wasPlayed ? pos(before) : undefined,
        after: now,
        wins: row.wins,
        promotion: zoneFor(now, after.standings.length, div.level, bottomLevelOf(split, div.region)) === "promotion",
    }
}

/** Headline keys only an own result uses (the old plain and giant-killer lines, and every story). */
const OWN_TITLE = /^nw\.(own\.|match\.t$|match\.giant$)/

/** The club's newest own-result headline key (the one not to repeat). */
function lastOwnTitleKey(src: OwnResultSource, matchId: string): string | undefined {
    const own = new Set(src.completedMatches.filter(m => m.id !== matchId && (m.homeTeamId === src.playerTeamId || m.awayTeamId === src.playerTeamId)).map(m => m.id))
    let best: { week: number; key: string } | undefined
    for (const n of src.newsFeed) {
        if (!n.titleRef || !(OWN_TITLE.test(n.titleRef.key) || (n.matchId && own.has(n.matchId)))) continue
        // The feed is stored newest first: the first item of the newest week wins.
        if (!best || n.week > best.week) best = { week: n.week, key: n.titleRef.key }
    }
    return best?.key
}

const ref = (key: string, params?: Record<string, TextParam>, count?: number): TextRef => ({ key, ...(params ? { params } : {}), ...(count !== undefined ? { count } : {}) })

/** Tell an own official result as one story: headline, and a body that does not repeat it. */
export function ownResultStory(src: OwnResultSource, input: OwnResultInput): OwnResultStory {
    const { match, own, opp } = input
    const result = match.result
    const ownHome = match.homeTeamId === own.id
    const won = result.winnerId === own.id
    const winnerHome = won === ownHome
    const maps = (result.maps ?? []) as MapLike[]
    const single = maps.length === 1
    const score = sideScore(result, winnerHome)
    const event: TextParam = input.event ?? { key: "nw.head.tournamentPlay" }
    const names = { own: own.name, opp: opp.name, score }
    // A headline that names the club first reads the score from its side: "X lose to Y, 9–13" (SMOKE-08).
    const ownFirst = { ...names, score: sideScore(result, ownHome) }

    // Odds of the side that won (stored before the Elo exchange), and the prep screen's win chance (NEWPLAYER-06).
    const winnerExpected = typeof match.homeExpected === "number" ? (winnerHome ? match.homeExpected : 1 - match.homeExpected) : undefined
    const winnerChance = typeof match.homeWinChance === "number" ? (winnerHome ? match.homeWinChance : 1 - match.homeWinChance) : undefined
    const underdogWon = winnerExpected !== undefined && winnerExpected < UPSET_NEWS_EXPECTED && !(winnerChance !== undefined && winnerChance >= 0.5)

    const [h0, a0] = single ? mapScore(maps[0]) : [0, 0]
    const margin = Math.abs(h0 - a0)
    const loserMaps = Math.min(result.homeScore, result.awayScore)
    const winnerMaps = Math.max(result.homeScore, result.awayScore)
    const overtimeMap = maps.find(m => {
        const [h, a] = mapScore(m)
        const ownWonMap = ownHome ? h > a : a > h
        // A series headline names the map, so a series map without a name is not told as overtime.
        return h + a > MATCH_STRUCTURE.REGULATION_ROUNDS && ownWonMap === won && (single || !!m.map?.trim())
    })
    const sweep = !single && winnerMaps >= 2 && loserMaps === 0
    const lastMap = !single && loserMaps > 0 && winnerMaps - loserMaps === 1
    const close = single ? margin <= FIRST_HOURS_NEWS.CLOSE_MARGIN : lastMap
    const heavy = single ? margin >= FIRST_HOURS_NEWS.HEAVY_MARGIN : sweep
    const comeback = won ? comebackOf(maps, own.id, ownHome) : null
    const run = runOf(src, match.id, won)
    const table = match.tournamentId?.startsWith("league_") ? tableMove(src, match.id) : null
    const division: TextParam = table ? divisionRef(table.division.name) : event
    const derby = careerRivalOf(src.teams?.find(t => t.id === own.id))?.opponentTeamId === opp.id

    // The club's players in this match, best rating first.
    const roster = new Set(result.lineups?.[own.id] ?? own.rosterIds ?? [])
    const stats = Object.entries((result.playerStats ?? {}) as Record<string, { rating?: number }>)
        .map(([playerId, s]) => ({ playerId, rating: s?.rating }))
        .filter(s => roster.has(s.playerId) && typeof s.rating === "number")
        .sort((x, y) => (y.rating ?? 0) - (x.rating ?? 0) || x.playerId.localeCompare(y.playerId))
    const nick = (id: string) => src.players.find(p => p.id === id)?.nickname || id
    const mvpStat = won ? stats.find(s => s.playerId === result.mvpPlayerId) ?? stats[0] : stats[0]
    const named = mvpStat && (mvpStat.rating ?? 0) >= FIRST_HOURS_NEWS.NAMED_PLAYER_RATING ? { name: nick(mvpStat.playerId), rating: (mvpStat.rating ?? 0).toFixed(2) } : undefined
    // Lines that name a map fall back to the competition when a result carries no map names.
    const playedIn = ref("nw.own.playedIn.c", { event })
    const mapNames = maps.map(m => m.map?.trim()).filter((m): m is string => !!m)
    const mapsLead = (key: string): TextRef => mapNames.length === maps.length && maps.length > 0
        ? ref(key, { maps: { key: LIST_REF, params: Object.fromEntries(mapNames.map((m, i) => [`m${i}`, m])) }, event })
        : playedIn
    const mapLead = (key: string, map: string | undefined, params: Record<string, TextParam>): TextRef => (map?.trim() ? ref(key, { ...params, map }) : playedIn)

    // Angles in order of what is most worth telling; each with its headline variants and its own lead line.
    type Angle = { id: OwnResultAngle; titles: TextRef[]; lead: TextRef; covers?: Array<"named" | "table" | "run"> }
    const angles: Angle[] = []
    // Overtime: a single map's headline has its round score; a series names the map that went to overtime
    // ("lose to Y 1–2 after overtime on Vertigo", MODES-09), and its body lists the maps instead.
    const overtimeAngle = (id: OwnResultAngle, key: string, map: string | undefined): Angle => single
        ? { id, titles: [ref(`${key}.t`, ownFirst)], lead: mapLead(`${key}.c`, map, { event }) }
        : { id, titles: [ref(`${key}.tSeries`, { ...ownFirst, map: map?.trim() ?? "" })], lead: mapsLead("nw.own.played.c") }
    if (won) {
        if (underdogWon) angles.push({
            id: "upset",
            titles: [
                ...(input.ranks && input.ranks.own < 999 && input.ranks.opp < 999 ? [ref("nw.match.giant", { winner: own.name, loser: opp.name, score, wr: input.ranks.own, lr: input.ranks.opp })] : []),
                ref("nw.own.upset.t", names),
            ],
            lead: ref("nw.own.upset.c", { opp: opp.name, event }),
        })
        if (derby) angles.push({ id: "derby", titles: [ref("nw.own.derby.t0", names), ref("nw.own.derby.t1", names)], lead: ref("nw.own.derby.c", { opp: opp.name, event }) })
        if (comeback) angles.push({ id: "comeback", titles: [ref("nw.own.comeback.t", names)], lead: mapLead("nw.own.comeback.c", comeback.map, { down: comeback.down, final: comeback.final }) })
        if (overtimeMap) angles.push(overtimeAngle("overtime", "nw.own.ot", overtimeMap.map))
        if (table && table.wins === 1) angles.push({ id: "firstWin", titles: [ref("nw.own.firstWin.t", names)], lead: ref("nw.own.firstWin.c", { division }), covers: ["table"] })
        if (table && table.after === 1 && table.before !== 1) angles.push({ id: "top", titles: [ref("nw.own.top.t", { ...names, division })], lead: ref("nw.own.top.c", { opp: opp.name, score, event: division }), covers: ["table"] })
        if (run >= FIRST_HOURS_NEWS.STREAK_MIN) angles.push({ id: "streak", titles: [ref("nw.own.streak.t", { own: own.name }, run)], lead: ref("nw.own.streak.c", { opp: opp.name, score, event }), covers: ["run"] })
        if (sweep) angles.push({ id: "sweep", titles: [ref("nw.own.sweep.t0", names), ref("nw.own.sweep.t1", names)], lead: mapsLead("nw.own.sweep.c") })
        else if (heavy) angles.push({ id: "rout", titles: [ref("nw.own.rout.t0", names), ref("nw.own.rout.t1", names)], lead: mapLead("nw.own.rout.c", maps[0]?.map, { opp: opp.name, event }) })
        if (named && Number(named.rating) >= FIRST_HOURS_NEWS.CARRY_RATING) angles.push({ id: "carry", titles: [ref("nw.own.carry.t", { ...names, mvp: named.name })], lead: ref("nw.own.carry.c", { mvp: named.name, rating: named.rating, event }), covers: ["named"] })
        if (close && !overtimeMap) angles.push({ id: "close", titles: [ref("nw.own.close.t0", names), ref("nw.own.close.t1", names)], lead: ref(single ? "nw.own.close.c" : "nw.own.close.cSeries", { event }) })
        angles.push({ id: "win", titles: [ref("nw.match.t", { winner: own.name, loser: opp.name, score }), ref("nw.own.win.t1", names), ref("nw.own.win.t2", names)], lead: mapsLead("nw.own.played.c") })
    } else {
        if (underdogWon) angles.push({
            id: "shock",
            titles: [
                ...(input.ranks && input.ranks.own < 999 && input.ranks.opp < 999 ? [ref("nw.match.giant", { winner: opp.name, loser: own.name, score, wr: input.ranks.opp, lr: input.ranks.own })] : []),
                ref("nw.own.shock.t", names),
            ],
            lead: ref("nw.own.shock.c", { opp: opp.name, event }),
        })
        if (derby) angles.push({ id: "derbyLoss", titles: [ref("nw.own.derbyLoss.t0", names), ref("nw.own.derbyLoss.t1", names)], lead: ref("nw.own.derbyLoss.c", { opp: opp.name, event }) })
        if (overtimeMap) angles.push(overtimeAngle("otLoss", "nw.own.otLoss", overtimeMap.map))
        if (run >= FIRST_HOURS_NEWS.STREAK_MIN) angles.push({ id: "lossRun", titles: [ref("nw.own.lossRun.t", { own: own.name }, run)], lead: ref("nw.own.lossRun.c", { opp: opp.name, score, event }), covers: ["run"] })
        if (heavy) angles.push({ id: "heavy", titles: [ref("nw.own.heavy.t0", names), ref("nw.own.heavy.t1", names)], lead: ref("nw.own.heavy.c", { event }) })
        if (close && !overtimeMap) angles.push({ id: "closeLoss", titles: [ref("nw.own.closeLoss.t0", ownFirst), ref("nw.own.closeLoss.t1", names)], lead: ref(single ? "nw.own.close.c" : "nw.own.close.cSeries", { event }) })
        angles.push({ id: "loss", titles: [ref("nw.own.loss.t0", ownFirst), ref("nw.own.loss.t1", names)], lead: mapsLead("nw.own.played.c") })
    }

    // The first angle with a headline that is not the club's last one; variants rotate by the match id.
    const last = lastOwnTitleKey(src, match.id)
    const hash = storyHash(match.id)
    let chosen: { angle: Angle; title: TextRef } | undefined
    for (const angle of angles) {
        const n = angle.titles.length
        for (let i = 0; i < n && !chosen; i++) {
            const title = angle.titles[(hash + i) % n]
            if (title.key !== last) chosen = { angle, title }
        }
        if (chosen) break
    }
    // Every list ends with a plain angle of two or more headlines, so one always differs.
    const pick = chosen ?? { angle: angles[angles.length - 1], title: angles[angles.length - 1].titles[0] }

    // Body: the lead, then the facts the headline and the lead did not tell.
    const covers = new Set(pick.angle.covers ?? [])
    const parts: TextRef[] = [pick.angle.lead]
    if (named && !covers.has("named")) parts.push(ref(won ? "nw.own.mvp" : "nw.own.standout", { name: named.name, rating: named.rating }))
    if (table && !covers.has("table") && table.before !== undefined && table.before !== table.after) {
        const pos = { key: ORDINAL_REF, count: table.after }
        parts.push(table.after === 1 ? ref("nw.own.tableTop", { division })
            : table.after < table.before ? ref(table.promotion ? "nw.own.tableUpPromo" : "nw.own.tableUp", { pos, division })
                : ref("nw.own.tableDown", { pos, division }))
    }
    if (run >= FIRST_HOURS_NEWS.STREAK_MIN && !covers.has("run")) parts.push(ref(won ? "nw.own.runWins" : "nw.own.runLosses", undefined, run))
    const content: TextRef = parts.length === 1 ? parts[0] : { key: JOIN_REF, params: { ...Object.fromEntries(parts.map((p, i) => [`p${i}`, p])), sep: " " } }
    return { angle: pick.angle.id, title: pick.title, content }
}
