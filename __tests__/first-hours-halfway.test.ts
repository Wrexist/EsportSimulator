/**
 * First-hours beats (2026-11-29), item 6a: the halfway-table moment.
 */
import { drawDueLeagueSplit, processLeagueWeek } from "@/engine/season/regional-league"
import { buildHalfwayMoment, halfwayOnceId, halfwayReached, halfwayRound, queueHalfwayTableMoment } from "@/engine/content/halfway-table"
import { dismissMoment, momentHeadline, restoreMomentQueue, type HalfwayTableMoment } from "@/engine/moments"
import { compactPersistentState } from "@/engine/processors/save-compactor"
import type { CompletedMatchSaveData, GameSave, LeagueDivision } from "@/engine/save-types"
import { makeWorld } from "./league-fixtures"

const ME = "t_EU_35"

/** Play every league fixture of `week`; the managed club's matches carry player stats (its p1 is the standout). */
function playWeek(save: GameSave, week: number, meWins = true): void {
    const due = save.scheduledMatches.filter(m => m.week === week && m.tournamentId?.startsWith("league_"))
    for (const m of due) {
        const mine = m.homeTeamId === ME || m.awayTeamId === ME
        const homeWins = mine ? (m.homeTeamId === ME) === meWins : true
        const playerStats: Record<string, { rating: number; kills: number; deaths: number }> = {}
        if (mine) [1, 2, 3, 4, 5].forEach(k => { playerStats[`${ME}_p${k}`] = { rating: k === 1 ? 1.31 : 0.95, kills: k === 1 ? 20 : 12, deaths: 14 } })
        const result = { winnerId: homeWins ? m.homeTeamId : m.awayTeamId, homeScore: homeWins ? 1 : 0, awayScore: homeWins ? 0 : 1, maps: [{ homeScore: homeWins ? 13 : 9, awayScore: homeWins ? 9 : 13 }], playerStats }
        save.completedMatches.push({ ...m, result } as unknown as CompletedMatchSaveData)
    }
    const ids = new Set(due.map(m => m.id))
    save.scheduledMatches = save.scheduledMatches.filter(m => !ids.has(m.id))
}

function freshLeague() {
    const save = makeWorld({ EU: 40 }, ME)
    drawDueLeagueSplit(save)
    const div = save.league!.current!.divisions.find(d => d.teamIds.includes(ME))!
    return { save, div }
}

const halfwayMoments = (save: GameSave) => (save.momentQueue ?? []).filter((m): m is HalfwayTableMoment => m.kind === "halfway-table")

describe("halfway round", () => {
    test("a double round robin of ten clubs has 18 rounds; the halfway round is 9", () => {
        const { div } = freshLeague()
        expect(div.format).toBe("DOUBLE")
        expect(halfwayRound(div)).toEqual({ round: 9, rounds: 18 })
        expect(halfwayRound({ fixtures: [] })).toEqual({ round: 0, rounds: 0 })
    })

    test("reached only when every first-half fixture has a result and the division still runs", () => {
        const { div } = freshLeague()
        expect(halfwayReached(div)).toBe(false)
        const played: LeagueDivision = { ...div, fixtures: div.fixtures.map(f => (f.round <= 9 ? { ...f, result: { winnerId: f.home, homeMaps: 1, awayMaps: 0, homeRounds: 13, awayRounds: 5 } } : f)) }
        expect(halfwayReached(played)).toBe(true)
        expect(halfwayReached({ ...played, completed: true })).toBe(false)
        const allPlayed = { ...played, fixtures: played.fixtures.map(f => ({ ...f, result: { winnerId: f.home, homeMaps: 1, awayMaps: 0, homeRounds: 13, awayRounds: 5 } })) }
        expect(halfwayReached(allPlayed)).toBe(false)
    })
})

describe("halfway-table moment in the week tick", () => {
    test("queued the week round 9 is harvested, never before, and only once per split", () => {
        const { save, div } = freshLeague()
        const round9Week = Math.max(...div.fixtures.filter(f => f.round <= 9).map(f => f.week))
        const queuedAt: number[] = []
        for (let w = 2; w <= 24; w++) {
            save.currentWeek = w
            playWeek(save, w)
            const before = halfwayMoments(save).length
            processLeagueWeek(save, ME)
            if (halfwayMoments(save).length > before) queuedAt.push(w)
            // The player dismisses it right away; the delivered key is remembered.
            for (const m of halfwayMoments(save)) dismissMoment(save, m.key)
        }
        expect(queuedAt).toEqual([round9Week])
        expect(save.acknowledgedEventIds).toContain(halfwayOnceId(div.id))
    })

    test("the once: id stops it again after the delivered keys are gone and survives the compactor", () => {
        const { save, div } = freshLeague()
        for (let w = 2; w <= 30; w++) {
            if (halfwayReached(save.league!.current!.divisions.find(d => d.id === div.id)!)) break
            save.currentWeek = w
            playWeek(save, w)
            processLeagueWeek(save, ME)
        }
        expect(halfwayMoments(save)).toHaveLength(1)
        // Moment queue and delivered keys lost (cap rolled over): the once id still holds.
        save.momentQueue = []
        save.seenMomentKeys = []
        compactPersistentState(save)
        expect(save.acknowledgedEventIds).toContain(halfwayOnceId(div.id))
        expect(queueHalfwayTableMoment(save, ME)).toBe(false)
        expect(save.momentQueue).toHaveLength(0)
    })

    test("the payload: table, place, promotion gap, best player, board line", () => {
        const { save, div } = freshLeague()
        save.boardState = { teamId: ME, confidence: 60, seasonExpectation: "MID", expectationSetSeason: 1, lastReviewedSeason: 0, onNotice: false, objectives: [{ id: "league", label: "x", target: 4, divisionId: div.id }] } as unknown as GameSave["boardState"]
        for (let w = 2; w <= 30 && halfwayMoments(save).length === 0; w++) {
            save.currentWeek = w
            playWeek(save, w, true)
            processLeagueWeek(save, ME)
        }
        const m = halfwayMoments(save)[0]
        expect(m).toBeDefined()
        expect(m.key).toBe(`halfway:${div.id}`)
        expect(m.round).toBe(9)
        expect(m.rounds).toBe(18)
        expect(m.rows).toHaveLength(10)
        expect(m.rows[m.position - 1].teamId).toBe(ME)
        // Division 4 of 4: promotion zone of 2, no relegation.
        expect(m.zone).toBe("promotion")
        expect(m.zoneSize).toBe(2)
        expect(m.relegationSize).toBe(0)
        const pts = (i: number) => m.rows[i].points
        expect(m.gap).toBe(m.position <= 2 ? pts(m.position - 1) - pts(2) : pts(1) - pts(m.position - 1))
        expect(m.best).toMatchObject({ playerId: `${ME}_p1`, rating: 1.31 })
        expect(m.best!.matches).toBeGreaterThanOrEqual(8)
        // Won every match: top of the table, ahead of the board's 4th.
        expect(m.position).toBe(1)
        expect(m.board).toEqual({ mood: "ahead", target: 4 })
        expect(momentHeadline(m)).toContain("Halfway")
        // A queue restored from a save keeps it.
        expect(restoreMomentQueue(JSON.parse(JSON.stringify(save.momentQueue)))).toHaveLength(1)
    })

    test("board moods and the title race in Division 1", () => {
        const save = makeWorld({ EU: 40 }, "t_EU_3")
        drawDueLeagueSplit(save)
        const split = save.league!.current!
        const div = split.divisions.find(d => d.teamIds.includes("t_EU_3"))!
        expect(div.level).toBe(1)
        const withBoard = (target: number) => ({ ...save, boardState: { teamId: "t_EU_3", objectives: [{ id: "league", target, divisionId: div.id }] } }) as unknown as GameSave
        const at = (pos: number, target: number) => {
            const standings = [...div.standings]
            const i = standings.findIndex(s => s.teamId === "t_EU_3")
            const [me] = standings.splice(i, 1)
            standings.splice(pos - 1, 0, me)
            return buildHalfwayMoment(withBoard(target), split, { ...div, standings }, "t_EU_3")!
        }
        expect(at(1, 4).board?.mood).toBe("ahead")
        expect(at(4, 4).board?.mood).toBe("onTrack")
        expect(at(6, 4).board?.mood).toBe("behind")
        expect(at(7, 4).board?.mood).toBe("worried")
        expect(at(1, 1).board?.mood).toBe("onTrack")
        const m = at(3, 4)
        expect(m.zone).toBe("title")
        expect(m.zoneSize).toBe(1)
        expect(m.relegationSize).toBe(2)
        // A pro career has no board line.
        expect(buildHalfwayMoment({ ...withBoard(4), proCareer: { retiredWeek: null } } as unknown as GameSave, split, div, "t_EU_3")!.board).toBeUndefined()
    })

    test("in the relegation places, or with survival as the board's target, the gap to safety (MODES-08)", () => {
        const save = makeWorld({ EU: 40 }, "t_EU_3")
        drawDueLeagueSplit(save)
        const split = save.league!.current!
        const div = split.divisions.find(d => d.teamIds.includes("t_EU_3"))!
        const n = div.standings.length
        const safeLine = n - 2
        const withBoard = (target?: number) => ({ ...save, boardState: target ? { teamId: "t_EU_3", objectives: [{ id: "league", target, divisionId: div.id }] } : undefined }) as unknown as GameSave
        const at = (pos: number, target?: number) => {
            const standings = div.standings.map((s, i) => ({ ...s, points: (n - i) * 3 }))
            const i = standings.findIndex(s => s.teamId === "t_EU_3")
            const [me] = standings.splice(i, 1)
            standings.splice(pos - 1, 0, me)
            standings.forEach((s, k) => { s.points = (n - k) * 3 })
            return buildHalfwayMoment(withBoard(target), split, { ...div, standings }, "t_EU_3")!
        }
        // Last place, no board: 2 places below the line, 6 points behind the last safe place.
        expect(at(n).safety).toEqual({ line: safeLine, gap: 6 })
        // Safe, with survival as the target: points clear of the first relegation place.
        expect(at(safeLine - 1, safeLine).safety).toEqual({ line: safeLine, gap: 6 })
        // Safe with another target: the promotion or title gap only.
        expect(at(safeLine - 1, 4).safety).toBeUndefined()
        expect(at(2).safety).toBeUndefined()
        // The region's lowest division has no relegation: never.
        const { save: low, div: bottom } = freshLeague()
        expect(buildHalfwayMoment(low, low.league!.current!, bottom, ME)!.safety).toBeUndefined()
    })

    test("not in a Draft Cup, and not for a club that arrives long after the halfway round", () => {
        const { save } = freshLeague()
        for (let w = 2; w <= 24; w++) { save.currentWeek = w; playWeek(save, w) }
        // Every result is in, but none was harvested yet: the draft cup blocks it.
        const cup = { ...save, draftCup: { teamId: ME } } as unknown as GameSave
        cup.momentQueue = []
        const split = cup.league!.current!
        for (const d of split.divisions) for (const f of d.fixtures) if (f.round <= 9) f.result = { winnerId: f.home, homeMaps: 1, awayMaps: 0, homeRounds: 13, awayRounds: 5 }
        expect(queueHalfwayTableMoment(cup, ME)).toBe(false)
        // Weeks after the halfway round (a new job mid-split): none.
        const late = { ...save, draftCup: undefined, currentWeek: 22, momentQueue: [], acknowledgedEventIds: [] } as unknown as GameSave
        expect(queueHalfwayTableMoment(late, ME)).toBe(false)
    })
})
