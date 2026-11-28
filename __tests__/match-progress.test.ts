/**
 * Progression update A2: the result screen's manager XP row and league row
 * (lib/match-progress.ts). Fixture saves only; the amounts come from the
 * groundwork helpers, never from today's numbers.
 */
import { resultLeagueLine, resultManagerXp, isLatestClubMatch } from "@/lib/match-progress"
import { managerXpProgress, MANAGER_LEVEL_CAP, ManagerProgression } from "@/engine/manager-progression"
import { matchManagerXpAmount } from "@/engine/processors/match-manager-xp"
import { computeStandings } from "@/engine/season/regional-league"
import type { CompletedMatchSaveData, GameSave, LeagueDivision, LeagueFixture } from "@/engine/save-types"

const ME = "me"
const DIV = "league_s1_p1_europe_d3"

function match(id: string, opts: Partial<CompletedMatchSaveData> & { won?: boolean; opp?: string } = {}): CompletedMatchSaveData {
    const won = opts.won ?? true
    const { won: _w, opp, ...rest } = opts
    void _w
    return {
        id, week: 5, day: 2, homeTeamId: ME, awayTeamId: opp ?? "opp", tournamentId: "friendly", format: "BO1",
        result: { homeScore: won ? 1 : 0, awayScore: won ? 0 : 1, maps: [{ map: "de_mirage", finalScore: { team1: won ? 13 : 9, team2: won ? 9 : 13 }, rounds: [] }], playerStats: {}, winnerId: won ? ME : (opp ?? "opp"), mvpPlayerId: "" },
        ...rest,
    } as unknown as CompletedMatchSaveData
}

function save(over: Partial<GameSave> = {}, md: { level: number; xp: number } = { level: 3, xp: 300 }): GameSave {
    return {
        currentWeek: 5, playerTeamId: ME, staff: [], completedMatches: [],
        managerDetails: { name: "M", level: md.level, xp: md.xp, reputation: 50, careerWins: 0, careerLosses: 0, championships: 0 },
        ...over,
    } as unknown as GameSave
}

describe("manager XP row", () => {
    test("the club's latest match this week: amount and XP to the next level, from the groundwork helpers", () => {
        const m = match("m1")
        const s = save({ completedMatches: [match("old", { week: 4 }), m] })
        const row = resultManagerXp(s, m)!
        const prog = managerXpProgress(s.managerDetails)
        expect(row).toEqual({ amount: matchManagerXpAmount(s, ME, true, false), kind: "toNext", level: prog.level, xpToNext: prog.xpToNext, pct: prog.pct })
    })

    test("a loss and a scrim show their own amounts", () => {
        const loss = match("l", { won: false })
        expect(resultManagerXp(save({ completedMatches: [loss] }), loss)!.amount).toBe(matchManagerXpAmount(save(), ME, false, false))
        const scrim = match("s", { tournamentId: "SCRIM" })
        const row = resultManagerXp(save({ completedMatches: [scrim] }), scrim)!
        expect(row.amount).toBe(matchManagerXpAmount(save(), ME, true, true))
        expect(row.kind).toBe("toNext")
    })

    test("the match that raised the level says so", () => {
        const m = match("m1")
        const amount = matchManagerXpAmount(save(), ME, true, false)
        // Level 4 with less XP inside it than this match gave: the gain crossed the line.
        const row = resultManagerXp(save({ completedMatches: [m] }, { level: 4, xp: Math.max(0, amount - 1) }), m)!
        expect(row).toMatchObject({ kind: "reached", level: 4 })
        // The same XP left at level 1 cannot be a level-up.
        expect(resultManagerXp(save({ completedMatches: [m] }, { level: 1, xp: 0 }), m)!.kind).toBe("toNext")
    })

    test("SMOKED-04: the match's own record wins over the guess when a club goal paid right after it", () => {
        const amount = matchManagerXpAmount(save(), ME, true, false)
        // The match raised the level (3 → 4); a club goal then added XP, so the bar holds more than the gain.
        const levelled = match("m1", { managerXp: { amount, fromLevel: 3, toLevel: 4 } })
        expect(resultManagerXp(save({ completedMatches: [levelled] }, { level: 4, xp: amount + 50 }), levelled)).toMatchObject({ kind: "reached", level: 4, amount })
        // The match did not raise the level; a club goal right after did (4, with less XP than the gain).
        const plain = match("m2", { managerXp: { amount, fromLevel: 3, toLevel: 3 } })
        const s = save({ completedMatches: [plain] }, { level: 4, xp: 10 })
        const prog = managerXpProgress(s.managerDetails)
        expect(resultManagerXp(s, plain)).toEqual({ amount, kind: "toNext", level: 4, xpToNext: prog.xpToNext, pct: prog.pct })
        // A level reached by this match, then passed by a later gain: still "level 4 reached", the meter full.
        expect(resultManagerXp(save({ completedMatches: [levelled] }, { level: 5, xp: 10 }), levelled)).toMatchObject({ kind: "reached", level: 4, pct: 100, xpToNext: 0 })
        // The stored amount is the one shown (an analyst talent bought later does not change it).
        const odd = match("m3", { managerXp: { amount: 37, fromLevel: 3, toLevel: 3 } })
        expect(resultManagerXp(save({ completedMatches: [odd] }), odd)!.amount).toBe(37)
        // A damaged record is ignored: back to the rules and the guess.
        const bad = match("m4", { managerXp: { amount: "x" } as never })
        expect(resultManagerXp(save({ completedMatches: [bad] }), bad)!.amount).toBe(amount)
    })

    test("SMOKED-05: a match with no event is a scrim for XP, as the engine counts it", () => {
        const noEvent = match("n", { tournamentId: undefined })
        expect(resultManagerXp(save({ completedMatches: [noEvent] }), noEvent)!.amount).toBe(matchManagerXpAmount(save(), ME, true, true))
        const flagged = match("f", { isScrim: true })
        expect(resultManagerXp(save({ completedMatches: [flagged] }), flagged)!.amount).toBe(matchManagerXpAmount(save(), ME, true, true))
    })

    test("at the level cap only the amount shows", () => {
        const m = match("m1")
        const row = resultManagerXp(save({ completedMatches: [m] }, { level: MANAGER_LEVEL_CAP, xp: ManagerProgression.getXPForLevel(MANAGER_LEVEL_CAP) * 3 }), m)!
        expect(row.kind).toBe("amount")
    })

    test("an older result shows the amount only: the bar has moved since", () => {
        const older = match("a")
        const newer = match("b", { day: 4 })
        const s = save({ completedMatches: [older, newer] }, { level: 4, xp: 1 })
        expect(resultManagerXp(s, older)!.kind).toBe("amount")
        expect(resultManagerXp(s, newer)!.kind).toBe("reached")
        // Last week's match after the week tick: amount only, even though it is the latest.
        const lastWeek = match("c", { week: 4 })
        expect(resultManagerXp(save({ completedMatches: [lastWeek] }), lastWeek)!.kind).toBe("amount")
        // Matches of other clubs played after ours do not make ours old.
        const ours = match("d")
        const theirs = match("e", { homeTeamId: "x", awayTeamId: "y" })
        expect(isLatestClubMatch(save({ completedMatches: [ours, theirs] }), ours, ME)).toBe(true)
    })

    test("no row in a Draft Cup, a Weekly Challenge, a pro career, a sandbox, a forfeit or a match of other clubs", () => {
        const m = match("m1")
        const base = { completedMatches: [m] }
        expect(resultManagerXp(save({ ...base, draftCup: { difficulty: "normal" } as never }), m)).toBeNull()
        expect(resultManagerXp(save({ ...base, draftCup: { difficulty: "normal", weekly: { key: "2026-W48", rule: "r" } } as never }), m)).toBeNull()
        expect(resultManagerXp(save({ ...base, proCareer: { playerId: "p" } as never }), m)).toBeNull()
        // A retired pro is a manager again.
        expect(resultManagerXp(save({ ...base, proCareer: { playerId: "p", retiredWeek: 3 } as never }), m)).not.toBeNull()
        expect(resultManagerXp(save({ ...base, sandbox: { enabledWeek: 1 } as never }), m)).toBeNull()
        const forfeit = match("f", { result: { homeScore: 1, awayScore: 0, maps: [], playerStats: {}, winnerId: ME, mvpPlayerId: "" } as never })
        expect(resultManagerXp(save({ completedMatches: [forfeit] }), forfeit)).toBeNull()
        const neutral = match("n", { homeTeamId: "x", awayTeamId: "y" })
        expect(resultManagerXp(save({ completedMatches: [neutral] }), neutral)).toBeNull()
        expect(resultManagerXp(save(), null)).toBeNull()
    })
})

describe("league row", () => {
    const clubs = [ME, "a", "b", "c", "d", "e"]
    function division(results: Array<[string, string, string, number, number]>, extra: LeagueFixture[] = []): LeagueDivision {
        const fixtures: LeagueFixture[] = results.map(([id, home, away, round, week]) => ({ id, home, away, round, week, result: { winnerId: home, homeMaps: 1, awayMaps: 0, homeRounds: 13, awayRounds: 7 } }))
        const div = { id: DIV, region: "EUROPE", level: 3, name: "Europe Division 3", format: "DOUBLE", teamIds: clubs, fixtures: [...fixtures, ...extra], standings: [] } as unknown as LeagueDivision
        div.standings = computeStandings(div)
        return div
    }
    const league = (div: LeagueDivision) => ({ current: { id: "s1p1", season: 1, split: 1, firstWeek: 2, lastWeek: 24, divisions: [div, { ...div, id: "league_s1_p1_europe_d4", level: 4, teamIds: [] }] } }) as unknown as GameSave["league"]
    const leagueMatch = (id: string, week: number) => match(id, { tournamentId: DIV, week, stage: "Europe Division 3 · Round 1" })

    test("the latest league match: place, size and the zone situation", () => {
        const div = division([["r1", ME, "a", 1, 4], ["r1b", "b", "c", 1, 4], ["r2", ME, "b", 2, 5]])
        const m = leagueMatch("r2", 5)
        const line = resultLeagueLine({ league: league(div), completedMatches: [m], playerTeamId: ME }, m)!
        expect(line.position).toBe(1)
        expect(line.size).toBe(clubs.length)
        expect(line.situation?.tone).toBe("positive")
        expect(line.situation?.text).toBe("In the promotion places")
    })

    test("a match played this week but not yet in the table counts (pending results)", () => {
        const open: LeagueFixture = { id: "r2", home: "a", away: ME, round: 2, week: 5 }
        const div = division([["r1", "a", ME, 1, 4], ["r1b", "b", "c", 1, 4]], [open])
        const m = match("r2", { homeTeamId: "a", awayTeamId: ME, tournamentId: DIV, result: { homeScore: 0, awayScore: 1, maps: [{ map: "de_inferno", finalScore: { team1: 5, team2: 13 }, rounds: [] }], playerStats: {}, winnerId: ME, mvpPlayerId: "" } as never })
        const line = resultLeagueLine({ league: league(div), completedMatches: [m], playerTeamId: ME }, m)!
        // 1 win of 2 rounds: level on points with "a" and "b", ahead on head-to-head or difference.
        expect(line.size).toBe(clubs.length)
        expect(line.position).toBeGreaterThanOrEqual(1)
    })

    test("hidden for an earlier league match, another split, a non-league match and the modes", () => {
        const div = division([["r1", ME, "a", 1, 4], ["r2", ME, "b", 2, 5]])
        const lg = league(div)
        const older = leagueMatch("r1", 4)
        expect(resultLeagueLine({ league: lg, completedMatches: [older], playerTeamId: ME }, older)).toBeNull()
        const archived = match("x", { tournamentId: "league_s0_p2_europe_d3" })
        expect(resultLeagueLine({ league: lg, completedMatches: [archived], playerTeamId: ME }, archived)).toBeNull()
        const friendly = match("f")
        expect(resultLeagueLine({ league: lg, completedMatches: [friendly], playerTeamId: ME }, friendly)).toBeNull()
        const latest = leagueMatch("r2", 5)
        expect(resultLeagueLine({ league: lg, completedMatches: [latest], playerTeamId: ME, proCareer: { retiredWeek: null } }, latest)).toBeNull()
        expect(resultLeagueLine({ league: lg, completedMatches: [latest], playerTeamId: ME, draftCup: {} }, latest)).toBeNull()
        expect(resultLeagueLine({ league: lg, completedMatches: [latest], playerTeamId: ME }, latest)).not.toBeNull()
    })
})
