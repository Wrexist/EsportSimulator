/**
 * Press conferences (Phase 5.3).
 *
 * Before a big match of the managed club (a final, a derby against the
 * biggest rival, a top-10 clash, a promotion or relegation decider) the week
 * tick raises one press conference: an inbox decision whose deadline is match
 * day and whose stated default is "the club sends no one: no effect". At most
 * one per match week, and only for a match still to be played.
 *
 * It asks 2–3 questions picked from context: the match, an active storyline
 * (or a player in form), and the club's form. Every answer applies exactly
 * the effects it shows, through engine/event-choice.ts: squad morale, one
 * named player's morale or loyalty, board confidence, followers. Nothing
 * touches the opponent. A bold claim about the match is also settled by the
 * result (settlePressStakes): backed up with a win, thrown back at you after
 * a loss.
 *
 * Engine safe: no store, no React. Deterministic: no RNG.
 */

import type { GameEventSaveData, GameSave, MatchSaveData, TeamSaveData } from "../save-types"
import type { StoryArc } from "./types"
import { applyChoiceEffects, type ChoiceEffects, type ChoiceTarget } from "../event-choice"
import { FIRST_HOURS_RIVAL as FH, LEAGUE_TUNING, STORY_TUNING as S } from "@/lib/balance-tuning"
import { getMatchTone } from "@/lib/match-stakes"
import { getRivalryBetween, isDerby } from "../history-tracker"
import { captainId } from "../personality"
import { divisionOfTeam, isLeagueMatchId, playedInSplit, tablePosition } from "../season/regional-league"
import { careerRivalOf, isCareerRivalMatch, rivalReasonRef } from "../content/career-rival"
import { biggestRival } from "./arcs/rivalry"
import { divisionRef, fmtRating, formOver, logBeat, nameOf } from "./common"
import { weekRef } from "@/lib/season-week"

import { t, tn, tRefEn, ORDINAL_REF, LIST_REF, STORED_REF, type TextRef } from "@/lib/i18n"
import { PRESS_PREFIX, pressDataOf, pressEventId, type PressAnswer, type PressData, type PressQuestion, type PressReason } from "./press-view"

export * from "./press-view"

const official = (m: { isScrim?: boolean; tournamentId?: string | null }) => !m.isScrim && !!m.tournamentId && m.tournamentId !== "SCRIM"
const rankOf = (t: TeamSaveData | undefined) => (t?.worldRanking && t.worldRanking > 0 ? t.worldRanking : 999)

interface BigMatch { reason: PressReason; detail: TextRef | null }

/** A line as a translation key plus its English copy (the copy is what older readers and the ledger keep). */
function said(key: string, params?: TextRef["params"], count?: number): { text: string; ref: TextRef } {
    const ref: TextRef = { key, ...(params ? { params } : {}), ...(count !== undefined ? { count } : {}) }
    return { text: tRefEn(ref), ref }
}
const answer = (id: string, key: string, effects: ChoiceEffects, afterResult?: PressAnswer["afterResult"]): PressAnswer =>
    ({ id, ...said(`press.a.${key}`), effects, ...(afterResult ? { afterResult } : {}) })

const h2hRef = (r: { wins: number; losses: number }): TextRef =>
    ({ key: r.wins > r.losses ? "press.h2h.lead" : r.wins < r.losses ? "press.h2h.trail" : "press.h2h.level", params: { w: r.wins, l: r.losses } })

/** Places above the club a cup opponent must be for a cup giant tie (the giant-killer arc's rank gap). */
const giantGap = (rank: number) => Math.max(S.GIANT_RANK_GAP, Math.ceil(rank * S.GIANT_RANK_SHARE))

/** Once-only id of a manager's debut press conference at a club (kept by the save compactor). */
export const debutPressOnceId = (teamId: string, tenureStart: number) => `once:press:debut:${teamId}:${tenureStart}`

type ReasonSave = Pick<GameSave, "teams" | "tournaments" | "league"> & Partial<Pick<GameSave, "completedMatches" | "managerDetails" | "acknowledgedEventIds" | "draftCup" | "proCareer">>

/**
 * The manager's first official match at the club: none played since his spell
 * began (managerDetails.tenureStartWeek, week 1 for a new career) and no debut
 * press yet. Needs the match history; without it, never.
 */
function isDebut(save: ReasonSave, teamId: string): boolean {
    if (!save.completedMatches) return false
    const since = save.managerDetails?.tenureStartWeek ?? 1
    if (save.acknowledgedEventIds?.includes(debutPressOnceId(teamId, since))) return false
    return !save.completedMatches.some(m => m.week >= since && (m.homeTeamId === teamId || m.awayTeamId === teamId) && official(m))
}

/** Why a fixture is a big match for the managed club, or null. */
export function bigMatchReason(save: ReasonSave, match: Pick<MatchSaveData, "id" | "homeTeamId" | "awayTeamId" | "stage" | "tournamentId">, teamId: string): BigMatch | null {
    const team = save.teams.find(t => t.id === teamId)
    const oppId = match.homeTeamId === teamId ? match.awayTeamId : match.homeTeamId
    const opp = save.teams.find(t => t.id === oppId)
    if (!team || !opp || !official(match)) return null
    const event = match.tournamentId ? save.tournaments.find(t => t.id === match.tournamentId) : undefined
    if (!isLeagueMatchId(match.id) && getMatchTone(match.stage ?? undefined, true) === "championship") return { reason: "FINAL", detail: event?.name ? { key: "press.detail.final", params: { event: event.name } } : { key: "press.detail.finalPlain" } }
    const rival = biggestRival(team)
    const rivalry = getRivalryBetween(team, oppId)
    if ((rival && rival.opponentTeamId === oppId) || isDerby(rivalry?.intensity)) return { reason: "DERBY", detail: rivalry && rivalry.matchesPlayed > 0 ? { key: "press.detail.derby", params: { team: team.name, h2h: h2hRef(rivalry) } } : null }
    if (rankOf(team) <= 10 && rankOf(opp) <= 10) return { reason: "TOP10", detail: { key: "press.detail.top10", params: { rank: rankOf(team), oppRank: rankOf(opp) } } }
    if (isLeagueMatchId(match.id)) {
        const division = divisionOfTeam(save, teamId)
        const pos = tablePosition(division, teamId)
        if (division && pos) {
            const left = division.fixtures.filter(f => !f.result && (f.home === teamId || f.away === teamId)).length
            const bottomLevel = Math.max(...(save.league?.current?.divisions ?? []).filter(d => d.region === division.region).map(d => d.level))
            const n = division.teamIds.length
            const promotion = division.level > 1 && Math.abs(pos - LEAGUE_TUNING.PROMOTED) <= 1
            const relegation = division.level < bottomLevel && pos >= n - LEAGUE_TUNING.RELEGATED && pos <= n - LEAGUE_TUNING.RELEGATED + 1
            if (left > 0 && left <= S.PRESS_DECIDER_ROUNDS && (promotion || relegation)) {
                return { reason: "DECIDER", detail: { key: promotion ? "press.detail.promotion" : "press.detail.survival", count: left, params: { pos: { key: ORDINAL_REF, count: pos }, division: divisionRef(division.name) } } }
            }
        }
    }
    // First hours (FIRST_HOURS_RIVAL): the small club's big matches. Not in a
    // Draft Cup or Weekly Challenge, nor for a pro (the press is the manager's).
    if (save.draftCup || save.proCareer) return null
    if (isDebut(save, teamId)) return { reason: "DEBUT", detail: { key: "press.detail.debut" } }
    if (isLeagueMatchId(match.id)) {
        const division = divisionOfTeam(save, teamId)
        const pos = tablePosition(division, teamId), oppPos = tablePosition(division, oppId)
        if (division && pos && oppPos && pos <= FH.TOP_CLASH_TABLE_TOP && oppPos <= FH.TOP_CLASH_TABLE_TOP && playedInSplit(division, teamId) >= FH.TOP_CLASH_MIN_PLAYED) {
            return { reason: "TOP_CLASH", detail: { key: "press.detail.topClash", params: { pos: { key: ORDINAL_REF, count: pos }, oppPos: { key: ORDINAL_REF, count: oppPos }, division: divisionRef(division.name) } } }
        }
        return null
    }
    const rank = rankOf(team), oppRank = rankOf(opp)
    if (rank < 999 && oppRank < 999 && oppRank <= rank - giantGap(rank)) return { reason: "CUP_GIANT", detail: { key: "press.detail.cupGiant", params: { rank, oppRank } } }
    return null
}

// ---------------------------------------------------------------- questions

const bold = (): ChoiceEffects => ({ morale: S.PRESS_BOLD_MORALE, fans: S.PRESS_BOLD_FANS, board: S.PRESS_BOLD_BOARD })
/** What a bold claim about the match costs or earns once it is played. */
const boldStakes = (): NonNullable<PressAnswer["afterResult"]> => ({
    win: { fans: S.PRESS_BOLD_WIN_FANS, board: S.PRESS_BOLD_WIN_BOARD },
    loss: { morale: S.PRESS_BOLD_LOSS_MORALE, board: S.PRESS_BOLD_LOSS_BOARD },
})
const measured = (): ChoiceEffects => ({ board: S.PRESS_MEASURED_BOARD })
const NO_COMMENT_ID = "no_comment"
const noComment = (): PressAnswer => ({ id: NO_COMMENT_ID, ...said("press.noComment"), effects: {} })

function matchQuestion(save: GameSave, team: TeamSaveData, opp: TeamSaveData, match: MatchSaveData, big: BigMatch): PressQuestion {
    const event = match.tournamentId ? save.tournaments.find(t => t.id === match.tournamentId) : undefined
    switch (big.reason) {
        case "FINAL": return {
            id: "match", topic: "MATCH",
            ...(event?.name ? said("press.q.final", { event: event.name, opp: opp.name, rank: rankOf(opp) }) : said("press.q.finalPlain", { opp: opp.name, rank: rankOf(opp) })),
            answers: [answer("bold", "final.bold", bold(), boldStakes()), answer("measured", "final.measured", measured())],
        }
        case "DERBY": {
            const r = getRivalryBetween(team, opp.id)
            const career = r?.career ?? careerRivalOf(opp)?.career
            return {
                id: "match", topic: "MATCH",
                ...(r && r.matchesPlayed > 0 ? said("press.q.derby", { opp: opp.name, n: r.matchesPlayed + 1, team: team.name, h2h: h2hRef(r) })
                    : career && careerRivalOf(team)?.opponentTeamId === opp.id ? said("press.q.derbyFirst", { opp: opp.name, why: rivalReasonRef(career, team.name, opp.name) })
                    : said("press.q.derbyPlain", { opp: opp.name })),
                answers: [answer("bold", "derby.bold", bold(), boldStakes()), answer("measured", "derby.measured", measured())],
            }
        }
        case "TOP10": return {
            id: "match", topic: "MATCH",
            ...said("press.q.top10", { opp: opp.name, oppRank: rankOf(opp), team: team.name, rank: rankOf(team) }),
            answers: [answer("bold", "top10.bold", bold(), boldStakes()), answer("measured", "top10.measured", measured())],
        }
        case "DECIDER": return {
            id: "match", topic: "MATCH",
            ...said("press.q.decider", { team: team.name, detail: big.detail ?? "" }),
            answers: [answer("bold", "decider.bold", bold(), boldStakes()), answer("measured", "decider.measured", measured())],
        }
        case "DEBUT": return {
            id: "match", topic: "MATCH",
            ...said("press.q.debut", { team: team.name, opp: opp.name }),
            answers: [answer("bold", "debut.bold", bold(), boldStakes()), answer("measured", "debut.measured", measured())],
        }
        case "TOP_CLASH": return {
            id: "match", topic: "MATCH",
            ...said("press.q.topClash", { team: team.name, opp: opp.name, ...(big.detail?.params ?? {}) }),
            answers: [answer("bold", "topClash.bold", bold(), boldStakes()), answer("measured", "topClash.measured", measured())],
        }
        case "CUP_GIANT": return {
            id: "match", topic: "MATCH",
            ...said("press.q.cupGiant", { team: team.name, opp: opp.name, rank: rankOf(team), oppRank: rankOf(opp) }),
            answers: [answer("bold", "cupGiant.bold", bold(), boldStakes()), answer("measured", "cupGiant.measured", measured())],
        }
    }
}

/** Debut press: the board's league target for the season, promised or not. */
function targetQuestion(save: GameSave, team: TeamSaveData): PressQuestion | null {
    const o = save.boardState?.teamId === team.id ? save.boardState.objectives?.find(x => x.id === "league" && x.divisionId) : undefined
    const division = o ? save.league?.current?.divisions.find(d => d.id === o.divisionId) : undefined
    if (!o || !division || !(o.target > 0)) return null
    return {
        id: "target", topic: "FORM",
        ...said("press.q.target", { team: team.name, pos: { key: ORDINAL_REF, count: o.target }, division: divisionRef(division.name) }),
        answers: [
            answer("promise", "target.promise", { board: FH.TARGET_PROMISE_BOARD, morale: FH.TARGET_PROMISE_MORALE }),
            answer("patience", "target.patience", { board: FH.TARGET_PATIENCE_BOARD, morale: FH.TARGET_PATIENCE_MORALE }),
        ],
    }
}

const playerFx = (id: string, name: string, morale?: number, loyalty?: number): ChoiceEffects["players"] => [{ id, name, ...(morale ? { morale } : {}), ...(loyalty ? { loyalty } : {}) }]

const PRESS_LINE = "You told the press, "
const askedBefore = (arc: StoryArc) => arc.log.some(l => l.text.startsWith(PRESS_LINE))

/** A question from an active managed storyline (one the press has not asked about yet first), skipping the ones `skip` rules out. */
function storyQuestion(save: GameSave, team: TeamSaveData, arcs: readonly StoryArc[], skip: (q: PressQuestion) => boolean = () => false): PressQuestion | null {
    const ordered = [...arcs.filter(a => !askedBefore(a)), ...arcs.filter(askedBefore)]
    for (const arc of ordered) {
        if (arc.state !== "ACTIVE" || !arc.managed || arc.teamId !== team.id) continue
        const q = arcQuestion(save, team, arc)
        if (q && !skip(q)) return q
    }
    return null
}

/** The press question about one storyline, or null when it has none (or its player left). */
function arcQuestion(save: GameSave, team: TeamSaveData, arc: StoryArc): PressQuestion | null {
    const player = (id: string | undefined) => (id ? save.players.find(p => p.id === id && team.rosterIds.includes(id)) : undefined)
    const p = player(arc.playerIds[0])
    const n = nameOf(p)
    switch (arc.kind) {
        case "SLUMP": {
            if (!p) return null
            const r = formOver(p, team.id, S.SLUMP_MAPS)
            return {
                id: "story", topic: "STORY", arcId: arc.id,
                ...said(r !== null ? "press.q.slump" : "press.q.slumpBelow", { name: n, rating: r !== null ? fmtRating(r) : "0.90", maps: S.SLUMP_MAPS }),
                answers: [
                    answer("trust", "slump.trust", { players: playerFx(p.id, n, S.PRESS_PLAYER_BACK_MORALE) }),
                    answer("earn", "slump.earn", { players: playerFx(p.id, n, S.PRESS_PLAYER_CRITICISE_MORALE), board: S.PRESS_PLAYER_CRITICISE_BOARD }),
                    noComment(),
                ],
            }
        }
        case "CONTRACT_STANDOFF": {
            if (!p) return null
            return {
                id: "story", topic: "STORY", arcId: arc.id,
                ...said("press.q.contract", { name: n, week: weekRef(Number(arc.facts.endWeek)) }),
                answers: [
                    answer("want", "contract.want", { players: playerFx(p.id, n, S.PRESS_PLAYER_BACK_MORALE, S.PRESS_PLAYER_STAY_LOYALTY) }),
                    answer("bigger", "contract.bigger", { players: playerFx(p.id, n, S.PRESS_PLAYER_CRITICISE_MORALE), board: S.PRESS_PLAYER_CRITICISE_BOARD }),
                    noComment(),
                ],
            }
        }
        case "RISING_STAR": {
            if (!p) return null
            return {
                id: "story", topic: "STORY", arcId: arc.id,
                ...said("press.q.rising", { name: n, rating: fmtRating(Number(arc.facts.rating)), maps: String(arc.facts.maps) }),
                answers: [
                    answer("not", "rising.not", { players: playerFx(p.id, n, S.PRESS_PLAYER_BACK_MORALE, S.PRESS_PLAYER_STAY_LOYALTY) }),
                    answer("price", "rising.price", { players: playerFx(p.id, n, S.PRESS_PLAYER_CRITICISE_MORALE), board: S.PRESS_PLAYER_CRITICISE_BOARD }),
                    noComment(),
                ],
            }
        }
        case "LAST_DANCE": {
            if (!p) return null
            return {
                id: "story", topic: "STORY", arcId: arc.id,
                ...said("press.q.lastDance", { name: n, age: p.age }),
                answers: [
                    answer("more", "lastDance.more", { players: playerFx(p.id, n, S.PRESS_PLAYER_BACK_MORALE) }),
                    noComment(),
                ],
            }
        }
        case "RIFT": {
            const b = player(arc.playerIds[1])
            if (!p || !b) return null
            return {
                id: "story", topic: "STORY", arcId: arc.id,
                ...said("press.q.rift", { a: n, b: nameOf(b) }),
                answers: [
                    answer("united", "rift.united", { morale: S.PRESS_TEAM_MORALE }),
                    answer("healthy", "rift.healthy", { players: playerFx(p.id, n, S.PRESS_PLAYER_CRITICISE_MORALE), board: S.PRESS_PLAYER_CRITICISE_BOARD }),
                    noComment(),
                ],
            }
        }
        case "BOARD_PRESSURE": {
            const c = Math.round(save.boardState?.confidence ?? 0)
            return {
                id: "story", topic: "STORY", arcId: arc.id,
                ...said("press.q.board", { confidence: c }),
                answers: [
                    answer("judge", "board.judge", { fans: S.PRESS_FORM_FANS, board: S.PRESS_BOLD_BOARD }),
                    answer("accept", "board.accept", { board: S.PRESS_MEASURED_BOARD, morale: -S.PRESS_TEAM_MORALE }),
                ],
            }
        }
        case "GIANT_KILLER": return {
            id: "story", topic: "STORY", arcId: arc.id,
            ...said("press.q.giant", { team: team.name, clubs: { key: LIST_REF, params: Object.fromEntries(arc.clubIds.map((id, i) => [i, save.teams.find(x => x.id === id)?.name ?? { key: "press.aTopSide" }])) } }),
            answers: [answer("bold", "giant.bold", bold()), answer("measured", "giant.measured", measured())],
        }
        default: return null
    }
}

/** The starter in the best form over his last SLUMP_MAPS maps, if PRESS_STAR_RATING or better (the best one `skip` allows). */
function playerQuestion(save: GameSave, team: TeamSaveData, skip: (q: PressQuestion) => boolean = () => false): PressQuestion | null {
    const stars: Array<{ id: string; name: string; r: number }> = []
    for (const id of team.rosterIds.slice(0, 5)) {
        const p = save.players.find(x => x.id === id)
        const r = formOver(p, team.id, S.SLUMP_MAPS)
        if (p && r !== null && r >= S.PRESS_STAR_RATING) stars.push({ id, name: nameOf(p), r })
    }
    // Best form first; the roster order breaks a tie, as before.
    for (const best of stars.sort((a, b) => b.r - a.r)) {
        const q: PressQuestion = {
            id: "player", topic: "PLAYER",
            ...said("press.q.player", { name: best.name, rating: fmtRating(best.r), maps: S.SLUMP_MAPS }),
            answers: [
                answer("key", "player.key", { players: playerFx(best.id, best.name, S.PRESS_PLAYER_BACK_MORALE) }),
                answer("team", "player.team", { morale: S.PRESS_TEAM_MORALE }),
            ],
        }
        if (!skip(q)) return q
    }
    return null
}

/** Always available: the captain (the manager's pick, else the highest leader stat). */
function captainQuestion(save: GameSave, team: TeamSaveData): PressQuestion | null {
    const id = captainId(team, x => save.players.find(p => p.id === x))
    const p = id ? save.players.find(x => x.id === id) : undefined
    if (!p) return null
    const n = nameOf(p)
    return {
        id: "player", topic: "PLAYER",
        ...said("press.q.captain", { name: n }),
        answers: [
            answer("heart", "captain.heart", { players: playerFx(p.id, n, S.PRESS_PLAYER_BACK_MORALE) }),
            answer("everyone", "captain.everyone", { morale: S.PRESS_TEAM_MORALE }),
        ],
    }
}

/**
 * What a question is about, to tell a repeat: the storyline it comes from, or
 * its line plus the players it names ("N wins from your last N", "Does he keep
 * his place?"). Older saves without a translation key compare the English.
 */
export function pressQuestionSubject(q: Pick<PressQuestion, "arcId" | "ref" | "text" | "answers">): string {
    if (q.arcId) return `story:${q.arcId}`
    const players = [...new Set(q.answers.flatMap(a => a.effects.players?.map(p => p.id) ?? []))].sort()
    return `${q.ref?.key ?? q.text}|${players.join(",")}`
}

/** The players a question is about: its storyline's players and the ones its answers name. */
function questionPlayers(q: PressQuestion, arcs: readonly StoryArc[]): string[] {
    const arc = q.arcId ? arcs.find(a => a.id === q.arcId) : undefined
    return [...(arc?.playerIds ?? []), ...q.answers.flatMap(a => a.effects.players?.map(p => p.id) ?? [])]
}

/** Subjects of the questions asked in the club's last `n` press conferences before this week. */
function recentPressSubjects(save: GameSave, teamId: string, n: number): Set<string> {
    const past = save.eventsLog
        .filter(e => e.id.startsWith(PRESS_PREFIX) && e.week < save.currentWeek && ((e.data as { teamId?: string } | undefined)?.teamId ?? teamId) === teamId)
        .sort((a, b) => b.week - a.week)
        .slice(0, n)
    return new Set(past.flatMap(e => pressDataOf(e)?.questions ?? []).filter(q => q.topic !== "MATCH").map(pressQuestionSubject))
}

/** Players with a storyline decision still open in the inbox (the press does not ask about them meanwhile). */
function playersWithOpenDecision(save: GameSave): Set<string> {
    const ids = new Set<string>()
    for (const e of save.eventsLog) {
        // Read but unanswered still counts ("mark all read" sets acknowledged on open decisions).
        const d = (e.data ?? {}) as { storyArcId?: string; playerId?: string; isWithdrawn?: boolean; deadlineWeek?: number }
        if (e.type !== "STORYLINE" || e.selectedChoiceId !== undefined || d.isWithdrawn || (typeof d.deadlineWeek === "number" && d.deadlineWeek < save.currentWeek)) continue
        if (d.playerId) ids.add(d.playerId)
        for (const id of save.storylines?.find(a => a.id === d.storyArcId)?.playerIds ?? []) ids.add(id)
    }
    return ids
}

function formQuestion(save: GameSave, team: TeamSaveData): PressQuestion | null {
    const results: boolean[] = []
    for (let i = save.completedMatches.length - 1; i >= 0 && results.length < 5; i--) {
        const m = save.completedMatches[i]
        if ((m.homeTeamId === team.id || m.awayTeamId === team.id) && official(m) && m.result) results.push(m.result.winnerId === team.id)
    }
    if (results.length === 0) return null
    const w = results.filter(Boolean).length, n = results.length
    const good = w * 2 > n
    return {
        id: "form", topic: "FORM",
        ...said(good ? "press.q.formGood" : "press.q.formBad", { wins: { key: "press.wins", count: w } }, n),
        answers: good
            ? [
                answer("momentum", "form.momentum", { fans: S.PRESS_FORM_FANS, morale: S.PRESS_TEAM_MORALE }),
                answer("granted", "form.granted", measured()),
            ]
            : [
                answer("turn", "form.turn", { morale: S.PRESS_TEAM_MORALE }),
                answer("responsibility", "form.responsibility", { board: S.PRESS_MEASURED_BOARD, morale: -S.PRESS_TEAM_MORALE * 2 }),
            ],
    }
}

/**
 * Raise this week's press conference, if the managed club has a big match
 * this week and none was raised yet. Returns the event (already pushed).
 */
export function createPressConference(save: GameSave): GameEventSaveData | null {
    const team = save.teams.find(t => t.id === save.playerTeamId)
    if (!team || save.gameOverReason) return null
    const week = save.currentWeek
    if (save.eventsLog.some(e => e.id.startsWith(PRESS_PREFIX) && e.week === week)) return null
    const done = new Set(save.completedMatches.filter(m => m.week >= week - 1).map(m => m.id))
    const fixtures = save.scheduledMatches
        .filter(m => m.week === week && (m.homeTeamId === team.id || m.awayTeamId === team.id) && official(m) && !done.has(m.id))
        .sort((a, b) => (a.day ?? 6) - (b.day ?? 6) || a.id.localeCompare(b.id))
    const lastPress = save.eventsLog.reduce((w, e) => e.id.startsWith(PRESS_PREFIX) ? Math.max(w, e.week) : w, -Infinity)
    // The first weeks of a spell may hold press conferences closer together (FIRST_HOURS_RIVAL).
    const tenureStart = save.managerDetails?.tenureStartWeek ?? 1
    const gap = week - tenureStart < FH.PRESS_EARLY_WEEKS ? FH.PRESS_EARLY_MIN_WEEKS_BETWEEN : S.PRESS_MIN_WEEKS_BETWEEN
    for (const match of fixtures) {
        const big = bigMatchReason(save, match, team.id)
        if (!big) continue
        const opp = save.teams.find(t => t.id === (match.homeTeamId === team.id ? match.awayTeamId : match.homeTeamId))!
        // A final, the debut and the career rival's derby never wait.
        const never = big.reason === "FINAL" || big.reason === "DEBUT" || (big.reason === "DERBY" && isCareerRivalMatch(team, opp))
        if (!never && week - lastPress < gap) continue
        // SMOKE-05 / SMOKE-02: no question the last PRESS_REPEAT_CONFERENCES conferences asked, and no
        // question about a player whose storyline decision is open in the inbox. When that leaves too
        // few questions, only the last conference counts, then nothing (a conference is never lost to it).
        const arcs = save.storylines ?? []
        const busy = playersWithOpenDecision(save)
        let questions: PressQuestion[] = []
        for (const n of [FH.PRESS_REPEAT_CONFERENCES, 1, 0]) {
            const recent = n > 0 ? recentPressSubjects(save, team.id, n) : new Set<string>()
            const skip = (q: PressQuestion) => n > 0 && (recent.has(pressQuestionSubject(q)) || questionPlayers(q, arcs).some(id => busy.has(id)))
            const keep = (q: PressQuestion | null) => (q && !skip(q) ? q : null)
            questions = [matchQuestion(save, team, opp, match, big)]
            const second = (big.reason === "DEBUT" ? keep(targetQuestion(save, team)) : null) ?? storyQuestion(save, team, arcs, skip) ?? playerQuestion(save, team, skip)
            if (second) questions.push(second)
            const form = keep(formQuestion(save, team))
            if (form) questions.push(form)
            // Early in a career there may be no story, form or results yet: ask about the captain
            // (the debut asks about him too, as its third question).
            const captain = questions.length < 2 || (big.reason === "DEBUT" && questions.length < 3) ? keep(captainQuestion(save, team)) : null
            if (captain) questions.push(captain)
            if (questions.length >= 2) break
        }
        if (questions.length < 2) return null
        const press: PressData = { reason: big.reason, matchId: match.id, opponentId: opp.id, questions: questions.slice(0, 3) }
        const titleRef: TextRef = { key: "press.title", params: { topic: { key: `press.topic.${big.reason}`, params: { opp: opp.name } } } }
        const messageRef: TextRef = big.detail
            ? { key: "press.msg", count: press.questions.length, params: { team: team.name, opp: opp.name, detail: big.detail } }
            : { key: "press.msgPlain", count: press.questions.length, params: { team: team.name, opp: opp.name } }
        const event = {
            id: pressEventId(match.id),
            type: "PRESS",
            week,
            acknowledged: false,
            data: {
                title: tRefEn(titleRef),
                titleRef,
                message: tRefEn(messageRef),
                messageRef,
                teamId: team.id,
                matchId: match.id,
                deadlineWeek: match.week,
                press,
            },
            choices: [{ id: "no_one", text: "Send no one", effects: {} }],
        } as unknown as GameEventSaveData
        save.eventsLog.push(event)
        if (big.reason === "DEBUT") {
            const once = debutPressOnceId(team.id, tenureStart)
            if (!save.acknowledgedEventIds.includes(once)) save.acknowledgedEventIds.push(once)
        }
        return event
    }
    return null
}

export interface PressTarget extends ChoiceTarget {
    eventsLog: GameEventSaveData[]
    acknowledgedEventIds: string[]
    scheduledMatches: Array<Pick<MatchSaveData, "id">>
    completedMatches: Array<Pick<MatchSaveData, "id">>
    storylines?: StoryArc[]
    gameOverReason?: string | null
}

/** Withdraw the open press conference of a match that has been played. */
export function closePressConference(target: Pick<PressTarget, "eventsLog">, matchId: string): void {
    const e = target.eventsLog.find(x => x.id === pressEventId(matchId))
    if (!e || e.selectedChoiceId !== undefined) return
    e.data = { ...(e.data ?? {}), isWithdrawn: true, withdrawnReason: "The match has been played." }
    e.acknowledged = true
}

/**
 * Face the press: apply the chosen answer of each question (questions left
 * out change nothing) and close the conference. Refused once the match has
 * been played, after the deadline, or for another club's event.
 */
export function answerPressConference(target: PressTarget, eventId: string, answers: Record<string, string>): { ok: boolean; message: string; applied: number } {
    const e = target.eventsLog.find(x => x.id === eventId)
    const press = pressDataOf(e)
    if (!e || !press) return { ok: false, message: t("press.res.notFound"), applied: 0 }
    const data = (e.data ?? {}) as { isWithdrawn?: boolean; deadlineWeek?: number; teamId?: string }
    if (e.selectedChoiceId !== undefined || data.isWithdrawn || target.gameOverReason) return { ok: false, message: t("press.res.closed"), applied: 0 }
    if (typeof data.deadlineWeek === "number" && target.currentWeek > data.deadlineWeek) return { ok: false, message: t("press.res.closed"), applied: 0 }
    if (data.teamId && data.teamId !== target.playerTeamId) return { ok: false, message: t("press.res.otherClub"), applied: 0 }
    if (target.completedMatches.some(m => m.id === press.matchId) || !target.scheduledMatches.some(m => m.id === press.matchId)) {
        closePressConference(target, press.matchId)
        return { ok: false, message: t("press.res.played"), applied: 0 }
    }
    let applied = 0
    const chosen: Record<string, string> = {}
    for (const q of press.questions) {
        const a = q.answers.find(x => x.id === answers[q.id])
        if (!a) continue
        chosen[q.id] = a.id
        const pseudo = { id: `${e.id}_${q.id}`, type: "PRESS", week: target.currentWeek, acknowledged: true, data: { teamId: target.playerTeamId } } as unknown as GameEventSaveData
        if (applyChoiceEffects(target, pseudo, a.effects, { id: () => `fin_${pseudo.id}`, description: `Press conference: "${a.text}"` })) applied++
        // The story keeps the line once (the press may ask again before a later match).
        const arc = q.arcId ? target.storylines?.find(x => x.id === q.arcId) : undefined
        // Kept with its translation key (I18N-04); the English copy is unchanged.
        const line: { text: string; ref: TextRef } = { text: `${PRESS_LINE}"${a.text}"`, ref: { key: "sl.toldPress", params: { answer: a.ref ?? { key: STORED_REF, params: { text: a.text } } } } }
        if (arc && a.id !== NO_COMMENT_ID && !arc.log.some(l => l.text === line.text)) logBeat(arc, target.currentWeek, line)
    }
    // A bold claim about the match waits for the result (settlePressStakes).
    const stakes = press.questions.map(q => q.answers.find(x => x.id === chosen[q.id])?.afterResult).find(Boolean)
    e.selectedChoiceId = "answered"
    e.data = { ...(e.data ?? {}), pressAnswers: chosen, resolvedWeek: target.currentWeek, ...(stakes ? { pressStakes: stakes } : {}) }
    e.acknowledged = true
    if (!target.acknowledgedEventIds.includes(e.id)) target.acknowledgedEventIds.push(e.id)
    return { ok: true, message: applied ? tn("press.res.answered", Object.keys(chosen).length) : t("press.res.faced"), applied }
}

/**
 * The match a press conference was about has been played: settle the bold
 * claim made there, once. Returns what was applied ("win" / "loss"), or null.
 */
export function settlePressStakes(target: Pick<PressTarget, "eventsLog" | "currentWeek" | "playerTeamId" | "teams" | "players" | "financeLedger" | "boardState">, matchId: string, won: boolean): "win" | "loss" | null {
    const e = target.eventsLog.find(x => x.id === pressEventId(matchId))
    const data = (e?.data ?? {}) as { pressStakes?: PressAnswer["afterResult"]; pressSettled?: string }
    if (!e || e.selectedChoiceId !== "answered" || !data.pressStakes || data.pressSettled) return null
    const outcome = won ? "win" : "loss"
    const pseudo = { id: `${e.id}_result`, type: "PRESS", week: target.currentWeek, acknowledged: true, data: { teamId: target.playerTeamId } } as unknown as GameEventSaveData
    applyChoiceEffects(target, pseudo, data.pressStakes[outcome], { id: () => `fin_${pseudo.id}`, description: won ? "Press conference: the claim was backed up" : "Press conference: the claim came back to bite" })
    e.data = { ...(e.data ?? {}), pressSettled: outcome }
    return outcome
}
