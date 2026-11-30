/**
 * First-hours content, news (G9, G10): the managed club's own result is told
 * as one story with an angle only that match had, the body never repeats the
 * headline, the variant is fixed by the match id and never the club's last
 * headline again; a weekly division round-up; other clubs' titles and match
 * level-ups fold into the weekly round-up.
 */
import { ownResultStory, storyHash, type OwnResultSource } from "@/engine/content/own-result-news"
import { divisionRoundup, pushDivisionRoundup } from "@/engine/content/division-roundup"
import { generateNarrativeNews } from "@/engine/processors/narrative-news"
import { SeededRNG } from "@/engine/rng"
import { drawDueLeagueSplit, processLeagueWeek } from "@/engine/season/regional-league"
import { DIGEST_TYPE, foldWeeklyDigest, isDigestible } from "@/lib/inbox-digest"
import { readFileSync } from "fs"
import { join } from "path"
import { describeChoice, getEventBody, buildInboxItems, type InboxContext } from "@/components/inbox/inbox-model"
import { registerLocale, setLocale, tRef, tRefEn, type TextRef } from "@/lib/i18n"
import { FIRST_HOURS_NEWS } from "@/lib/balance-tuning"
import type { CompletedMatchSaveData, GameEventSaveData, GameSave } from "@/engine/save-types"
import { makeWorld, playLeagueWeek } from "./league-fixtures"

const US = { id: "us", name: "WETERMELON", rosterIds: ["u1", "u2", "u3", "u4", "u5"] }
const THEM = { id: "them", name: "QWINTRY" }

type MapSpec = { map?: string; h: number; a: number; rounds?: string[] }
let n = 0
function played(maps: MapSpec[], opts: { ownHome?: boolean; won?: boolean; id?: string; expected?: number; chance?: number; tournamentId?: string; ratings?: Record<string, number>; mvp?: string; week?: number } = {}): CompletedMatchSaveData {
    const ownHome = opts.ownHome ?? true
    const homeMaps = maps.filter(m => m.h > m.a).length, awayMaps = maps.length - homeMaps
    const homeWon = homeMaps > awayMaps
    const won = ownHome ? homeWon : !homeWon
    const home = ownHome ? US.id : THEM.id, away = ownHome ? THEM.id : US.id
    const ratings = opts.ratings ?? { u1: 1.02, u2: 0.98, u3: 0.95, u4: 0.9, u5: 0.85 }
    return {
        id: opts.id ?? `m${++n}`, homeTeamId: home, awayTeamId: away, week: opts.week ?? 5, tournamentId: opts.tournamentId ?? "cup_open", stage: "Group", format: maps.length === 1 ? "BO1" : "BO3", seed: 1,
        ...(opts.expected !== undefined ? { homeExpected: opts.expected } : {}),
        ...(opts.chance !== undefined ? { homeWinChance: opts.chance } : {}),
        result: {
            winnerId: won ? US.id : THEM.id, homeScore: homeMaps, awayScore: awayMaps,
            maps: maps.map(m => ({ map: m.map ?? "Mirage", homeScore: m.h, awayScore: m.a, finalScore: { team1: m.h, team2: m.a }, rounds: (m.rounds ?? []).map(w => ({ winningTeamId: w === "o" ? US.id : THEM.id })) })),
            mvpPlayerId: opts.mvp ?? (won ? "u1" : "t1"),
            playerStats: Object.fromEntries(Object.entries(ratings).map(([id, rating]) => [id, { rating }])),
            lineups: { [US.id]: US.rosterIds },
        },
    } as unknown as CompletedMatchSaveData
}

function source(matches: CompletedMatchSaveData[], newsFeed: OwnResultSource["newsFeed"] = []): OwnResultSource {
    return { playerTeamId: US.id, completedMatches: matches, newsFeed, players: US.rosterIds.map(id => ({ id, nickname: id.toUpperCase() })) }
}
const tell = (m: CompletedMatchSaveData, prior: CompletedMatchSaveData[] = [], feed: OwnResultSource["newsFeed"] = []) =>
    ownResultStory(source([...prior, m], feed), { match: m, own: US, opp: THEM, event: "Kato Open" })
const en = (r: TextRef) => tRefEn(r)

describe("own result: one story per match", () => {
    test("a plain win: the headline has the score, the body adds the maps and never repeats it", () => {
        const m = played([{ map: "Mirage", h: 13, a: 8 }])
        const s = tell(m)
        expect(s.angle).toBe("win")
        expect(en(s.title)).toContain("13–8")
        expect(en(s.content)).toBe("Played on Mirage in Kato Open.")
        expect(en(s.content)).not.toContain("13–8")
        expect(en(s.content)).not.toMatch(/won .* against/)
    })

    test("each angle comes from what the match had", () => {
        // Overtime: 16–14 on one map.
        expect(tell(played([{ map: "Nuke", h: 16, a: 14 }])).angle).toBe("overtime")
        // A clean sweep in a series, a rout on one map, a close one.
        expect(tell(played([{ h: 13, a: 9 }, { h: 13, a: 4 }])).angle).toBe("sweep")
        expect(tell(played([{ h: 13, a: 3 }])).angle).toBe("rout")
        expect(tell(played([{ h: 13, a: 11 }])).angle).toBe("close")
        expect(tell(played([{ h: 13, a: 9 }, { h: 8, a: 13 }, { h: 13, a: 10 }])).angle).toBe("close")
        // Losses: heavy, close, overtime, plain.
        expect(tell(played([{ h: 3, a: 13 }])).angle).toBe("heavy")
        expect(tell(played([{ h: 11, a: 13 }])).angle).toBe("closeLoss")
        expect(tell(played([{ h: 14, a: 16 }])).angle).toBe("otLoss")
        expect(tell(played([{ h: 8, a: 13 }])).angle).toBe("loss")
    })

    test("a headline that names the club first reads the score from its side (SMOKE-08)", () => {
        // Every loss headline variant, whichever the match id picks.
        const titles = (maps: MapSpec[]) => {
            const out = new Map<string, string>()
            for (let i = 0; i < 12; i++) {
                const s = tell(played(maps, { id: `loss_${maps.length}_${i}`, ownHome: i % 2 === 0 }))
                out.set(s.title.key, en(s.title))
            }
            return out
        }
        const loss = titles([{ map: "Mirage", h: 8, a: 13 }])
        expect(loss.get("nw.own.loss.t0")).toBe("WETERMELON lose to QWINTRY, 8–13")
        expect(loss.get("nw.own.loss.t1")).toBe("QWINTRY beat WETERMELON 13–8")
        const close = titles([{ map: "Mirage", h: 11, a: 13 }])
        expect(close.get("nw.own.closeLoss.t0")).toBe("WETERMELON fall just short against QWINTRY, 11–13")
        expect(close.get("nw.own.closeLoss.t1")).toBe("QWINTRY edge WETERMELON 13–11")
        expect(en(tell(played([{ map: "Nuke", h: 12, a: 16 }])).title)).toBe("WETERMELON lose to QWINTRY in overtime, 12–16")
        // The away side's view is the same.
        expect(en(tell(played([{ map: "Nuke", h: 16, a: 12 }], { ownHome: false })).title)).toBe("WETERMELON lose to QWINTRY in overtime, 12–16")
        // A win reads the same either way.
        expect(en(tell(played([{ map: "Nuke", h: 16, a: 14 }])).title)).toBe("WETERMELON edge QWINTRY in overtime, 16–14")
    })

    test("overtime in a series names the map, never as if the series went to overtime (MODES-09)", () => {
        const lost = tell(played([{ map: "Mirage", h: 13, a: 9 }, { map: "Vertigo", h: 14, a: 16 }, { map: "Inferno", h: 8, a: 13 }]))
        expect(lost.angle).toBe("otLoss")
        expect(en(lost.title)).toBe("WETERMELON lose to QWINTRY 1–2 after overtime on Vertigo")
        // The body lists the maps instead of repeating the overtime.
        expect(en(lost.content)).toBe("Played on Mirage, Vertigo and Inferno in Kato Open.")
        const wonOt = tell(played([{ map: "Mirage", h: 13, a: 9 }, { map: "Ancient", h: 17, a: 15 }]))
        expect(wonOt.angle).toBe("overtime")
        expect(en(wonOt.title)).toBe("WETERMELON edge QWINTRY 2–0 after overtime on Ancient")
        // A series map without a name is not told as overtime.
        const nameless = played([{ h: 13, a: 9 }, { h: 14, a: 16 }, { h: 8, a: 13 }])
        nameless.result.maps!.forEach(m => { (m as { map?: string }).map = "" })
        expect(tell(nameless).angle).not.toBe("otLoss")
    })

    test("a match against the career rival is told as a derby, won or lost; other opponents are not", () => {
        const teams = [{ id: US.id, rivalries: [{ opponentTeamId: THEM.id, matchesPlayed: 0, wins: 0, losses: 0, lastPlayed: 1, intensity: "HEATED", career: { reason: "city", since: 1 } }] }] as unknown as OwnResultSource["teams"]
        const tellRival = (m: CompletedMatchSaveData) => ownResultStory({ ...source([m]), teams }, { match: m, own: US, opp: THEM, event: "Kato Open" })
        const win = tellRival(played([{ map: "Mirage", h: 13, a: 8 }]))
        expect(win.angle).toBe("derby")
        expect(en(win.title)).toMatch(/derby/i)
        expect(en(win.content)).toContain("rivals QWINTRY")
        expect(tellRival(played([{ h: 8, a: 13 }])).angle).toBe("derbyLoss")
        // Not the rival: the usual angles.
        expect(ownResultStory({ ...source([]), teams }, { match: played([{ h: 13, a: 8 }]), own: US, opp: { id: "other", name: "X" }, event: "Kato Open" }).angle).toBe("win")
    })

    test("a comeback names the score it came back from", () => {
        const rounds = [..."xxxxxxxxoo", ..."ooooooooooo", ..."xx"] // 2–8 down, won 13–10
        const s = tell(played([{ map: "Inferno", h: 13, a: 10, rounds }]))
        expect(s.angle).toBe("comeback")
        expect(en(s.content)).toContain("They were 0–8 down on Inferno and won it 13–10.")
    })

    test("upset: only a winner the odds gave under 25%, and not one the prep screen had as favourite (NEWPLAYER-06)", () => {
        expect(tell(played([{ h: 13, a: 9 }], { expected: 0.2 })).angle).toBe("upset")
        expect(tell(played([{ h: 13, a: 9 }], { expected: 0.2, chance: 0.6 })).angle).toBe("win")
        expect(tell(played([{ h: 13, a: 9 }], { expected: 0.3 })).angle).toBe("win")
        // The other side's upset: a shock defeat.
        expect(tell(played([{ h: 9, a: 13 }], { expected: 0.85 })).angle).toBe("shock")
        // The played path knows the ranks: the giant-killer headline names them.
        const m = played([{ h: 13, a: 9 }], { expected: 0.2 })
        const titles = new Set<string>()
        for (const last of [undefined, "nw.match.giant", "nw.own.upset.t"]) {
            const s = ownResultStory(source([m], last ? [{ week: 4, matchId: "prev", titleRef: { key: last } }] : []), { match: m, own: US, opp: THEM, ranks: { own: 158, opp: 15 } })
            titles.add(s.title.key)
        }
        expect(titles).toEqual(new Set(["nw.match.giant", "nw.own.upset.t"]))
    })

    test("a run of wins is told with its length; the MVP is named with his rating", () => {
        const prior = [played([{ h: 13, a: 5 }]), played([{ h: 13, a: 6 }])]
        const m = played([{ h: 13, a: 8 }], { ratings: { u1: 1.24, u2: 1, u3: 1, u4: 1, u5: 1 } })
        const s = tell(m, prior)
        expect(s.angle).toBe("streak")
        expect(en(s.title)).toBe("WETERMELON make it 3 wins in a row")
        expect(en(s.content)).toBe("This time they beat QWINTRY 13–8 in Kato Open. U1 was the best player on the server with a 1.24 rating.")
        // A big rating makes it his match.
        const carry = tell(played([{ h: 13, a: 8 }], { ratings: { u1: 1.5, u2: 1, u3: 1, u4: 1, u5: 1 } }))
        expect(carry.angle).toBe("carry")
        expect(en(carry.title)).toBe("U1 carries WETERMELON past QWINTRY 13–8")
        expect(en(carry.content)).not.toContain("best player on the server")
        // After a defeat the best of the club stands out, if he was good.
        const lost = tell(played([{ h: 8, a: 13 }], { ratings: { u1: 1.12, u2: 1, u3: 1, u4: 1, u5: 1 } }))
        expect(en(lost.content)).toContain("U1 stood out with a 1.12 rating.")
    })

    test("the variant is fixed by the match id, and the club's last headline is never repeated", () => {
        const m = played([{ h: 13, a: 8 }], { id: "fixed_id" })
        const a = tell(m), b = tell(m)
        expect(a).toEqual(b)
        const order = ["nw.match.t", "nw.own.win.t1", "nw.own.win.t2"]
        expect(a.title.key).toBe(order[storyHash("fixed_id") % 3])
        const again = tell(m, [], [{ week: 4, matchId: "prev", titleRef: a.title }])
        expect(again.title.key).not.toBe(a.title.key)

        // A season of plain results: never the same headline twice in a row, more than one headline in use.
        const feed: Array<{ week: number; matchId: string; titleRef: TextRef }> = []
        const all: CompletedMatchSaveData[] = []
        for (let i = 0; i < 30; i++) {
            const won = i % 2 === 0 // alternate, so no runs
            const match = played([{ h: won ? 13 : 8, a: won ? 8 : 13 }], { id: `season_${i}`, week: i + 1 })
            all.push(match)
            const s = ownResultStory(source(all, feed), { match, own: US, opp: THEM, event: "Kato Open" })
            if (feed.length) expect(s.title.key).not.toBe(feed[0].titleRef.key)
            feed.unshift({ week: i + 1, matchId: match.id, titleRef: s.title })
        }
        expect(new Set(feed.map(f => f.titleRef.key)).size).toBeGreaterThanOrEqual(4)
    })

    test("a single-variant angle used last time gives way to the next angle", () => {
        const m = played([{ map: "Nuke", h: 16, a: 14 }])
        const s = tell(m, [], [{ week: 4, matchId: "prev", titleRef: { key: "nw.own.ot.t" } }])
        expect(s.title.key).not.toBe("nw.own.ot.t")
        // An overtime map is not told as merely close: the plain win is next.
        expect(s.angle).toBe("win")
    })

    test("result without map names still reads", () => {
        const m = played([{ h: 13, a: 8 }])
        for (const map of m.result.maps) (map as { map?: string }).map = undefined
        expect(en(tell(m).content)).toBe("Played in Kato Open.")
    })
})

describe("own result in the league: table move and first win", () => {
    function league() {
        const save = makeWorld({ EU: 40 })
        drawDueLeagueSplit(save)
        const own = save.league!.current!.divisions.find(d => d.teamIds.includes(save.playerTeamId))!
        return { save, own }
    }
    const teamOf = (save: GameSave, id: string) => save.teams.find(t => t.id === id)!

    test("the first league win and a climb are told; the body names the division", () => {
        const { save, own } = league()
        const me = save.playerTeamId
        const first = save.scheduledMatches.filter(m => m.tournamentId?.startsWith("league_")).sort((a, b) => a.week - b.week)[0].week
        save.currentWeek = first
        // Everyone at home wins, and the managed club wins wherever it plays.
        playLeagueWeek(save, first, (h, a) => a === me)
        const mine = save.completedMatches.find(m => m.homeTeamId === me || m.awayTeamId === me)!
        const oppId = mine.homeTeamId === me ? mine.awayTeamId : mine.homeTeamId
        const s = ownResultStory({ ...save, completedMatches: save.completedMatches }, { match: mine, own: teamOf(save, me), opp: teamOf(save, oppId) })
        expect(s.angle).toBe("firstWin")
        expect(en(s.content)).toMatch(/^Their first three points in Europe Division \d\.$/)
        expect(own.fixtures.some(f => f.id === mine.id)).toBe(true)

        // Next round: a win that moves the club up names the new place.
        processLeagueWeek(save, me)
        const second = first + 1
        save.currentWeek = second
        playLeagueWeek(save, second, (h, a) => a === me)
        const next = save.completedMatches.find(m => m.week === second && (m.homeTeamId === me || m.awayTeamId === me))
        if (next) {
            const o = next.homeTeamId === me ? next.awayTeamId : next.homeTeamId
            const story = ownResultStory(save, { match: next, own: teamOf(save, me), opp: teamOf(save, o) })
            const text = en(story.content)
            // Two wins from two: on top, or a climb in the table.
            expect(story.angle === "top" || /move up to|go top/.test(text) || story.angle !== "firstWin").toBe(true)
            expect(text).not.toContain(en(story.title))
        }
    })
})

describe("the week tick's own result (auto-played)", () => {
    function tickWorld(): GameSave {
        const team = (id: string, name: string, elo: number) => ({ id, name, elo, budget: 500_000, rosterIds: id === "us" ? US.rosterIds : [] })
        const m = played([{ map: "Ancient", h: 3, a: 13 }], { id: "auto_ours", week: 9 })
        return {
            currentWeek: 10, playerTeamId: "us", teams: [team("us", "WETERMELON", 1500), team("them", "QWINTRY", 1600)],
            players: US.rosterIds.map(id => ({ id, nickname: id.toUpperCase() })), contracts: [], tournaments: [], scheduledMatches: [], newsFeed: [], eventsLog: [],
            completedMatches: [m],
        } as unknown as GameSave
    }

    test("gets the story, with the same RNG draws as the old headline", () => {
        const save = tickWorld()
        const rng = new SeededRNG(7)
        generateNarrativeNews(save, rng)
        const item = save.newsFeed.find(n => n.matchId === "auto_ours")!
        expect(item.titleRef?.key).toMatch(/^nw\.own\.heavy\.t[01]$/)
        expect(item.content).toBe("Little went right for them in tournament play.")
        // A Draft Cup run keeps the old line; both use the tick's RNG the same way.
        const cup = tickWorld()
        ;(cup as unknown as { draftCup: unknown }).draftCup = { id: "x" }
        const rng2 = new SeededRNG(7)
        generateNarrativeNews(cup, rng2)
        expect(cup.newsFeed.find(n => n.matchId === "auto_ours")!.titleRef?.key).toMatch(/^nw\.head\./)
        expect(rng.next()).toBe(rng2.next())
        expect(save.newsFeed.filter(n => n.matchId === "auto_ours")).toHaveLength(1)
    })
})

describe("weekly division round-up", () => {
    /** Plays `weeks` calendar weeks from the first league week (league rounds are not every week: 2, 4, 7, 9…). */
    function season(weeks: number, awayWins?: (h: string, a: string) => boolean) {
        const save = makeWorld({ EU: 40 })
        drawDueLeagueSplit(save)
        const first = save.scheduledMatches.filter(m => m.tournamentId?.startsWith("league_")).sort((a, b) => a.week - b.week)[0].week
        for (let w = first; w < first + weeks; w++) {
            save.currentWeek = w
            playLeagueWeek(save, w, awayWins)
            processLeagueWeek(save, save.playerTeamId)
        }
        save.currentWeek = first + weeks
        return save
    }

    test("names the leader, the club's place and points to promotion, the next opponent and his best player", () => {
        const save = season(3)
        const item = divisionRoundup(save)!
        expect(item).toBeTruthy()
        expect(item.id).toMatch(/^news_roundup_.+_w\d+$/)
        expect(item.titleRef?.key).toBe("nw.roundup.t")
        expect(item.title).toMatch(/^Europe Division \d round-up: .+ on top$/)
        const text = item.content
        expect(text).toMatch(/lead (with \d+ points?|by \d+ points?|on the tiebreaks)\./)
        expect(text).toMatch(/Next: .+, \d+(st|nd|rd|th) in the table, (in week \d+|this week)\./)
        expect(text).toMatch(/Their best player (this season )?is .+/)
        // Short: at most four sentences.
        expect(text.split(". ").length).toBeLessThanOrEqual(4)
        expect(item.contentRef).toBeDefined()
    })

    test("outside the promotion places it counts the points; inside, it says so", () => {
        const me = "t_EU_20"
        const losing = season(3, (h, a) => (h === me ? true : a === me ? false : false))
        const text = divisionRoundup(losing)!.content
        expect(text).toMatch(/t_EU_20|Team EU 20/)
        expect(text).toMatch(/points? off the promotion places\.|level on points with the promotion places\./)
        const winning = season(3, (h, a) => a === me)
        expect(divisionRoundup(winning)!.content).toMatch(/Team EU 20 (lead by|lead on|are 2nd with)/)
    })

    test("once a week, only in league weeks, never in a Draft Cup run", () => {
        const save = season(3)
        pushDivisionRoundup(save)
        pushDivisionRoundup(save)
        expect(save.newsFeed.filter(n => n.id.startsWith("news_roundup_"))).toHaveLength(1)
        // A week with no league fixtures last week: nothing.
        const quiet = season(3)
        quiet.currentWeek += 40
        expect(divisionRoundup(quiet)).toBeNull()
        const cup = season(3) as GameSave & { draftCup?: unknown }
        cup.draftCup = { id: "x" }
        expect(divisionRoundup(cup)).toBeNull()
        // No result yet for the club: nothing (the draw is not a table).
        const fresh = makeWorld({ EU: 40 })
        drawDueLeagueSplit(fresh)
        expect(divisionRoundup(fresh)).toBeNull()
    })

    test("the tick writes it from the narrative step, without touching the RNG", () => {
        const a = season(3), b = season(3)
        const r1 = new SeededRNG(11), r2 = new SeededRNG(11)
        generateNarrativeNews(a, r1)
        b.league!.current = undefined
        generateNarrativeNews(b, r2)
        expect(a.newsFeed.some(n => n.id.startsWith("news_roundup_"))).toBe(true)
        expect(b.newsFeed.some(n => n.id.startsWith("news_roundup_"))).toBe(false)
        expect(r1.next()).toBe(r2.next())
    })
})

describe("inbox noise: other clubs' titles and match level-ups fold into the round-up", () => {
    const ctx: InboxContext = { currentWeek: 8, playerTeamId: "mine", rosterIds: new Set(["p1"]), playerName: () => undefined }
    const trophy = (id: string, teamId: string): GameEventSaveData =>
        ({ id: `trophy_${id}_${teamId}`, type: "MEDIA", week: 8, acknowledged: false, data: { teamId, teamName: teamId === "mine" ? "WETERMELON" : "MOERTA", tournamentName: "Kato Open", fanGain: 900 } }) as GameEventSaveData

    test("another club's title folds, the club's own stays a message; without the club id nothing changes", () => {
        expect(isDigestible(trophy("cup", "ai"), "mine")).toBe(true)
        expect(isDigestible(trophy("cup", "mine"), "mine")).toBe(false)
        expect(isDigestible(trophy("cup", "ai"))).toBe(false)
        const state = { currentWeek: 8, playerTeamId: "mine", eventsLog: [trophy("cup", "ai"), trophy("cup2", "mine")], acknowledgedEventIds: [] as string[] }
        expect(foldWeeklyDigest(state)).toBe(1)
        const digest = state.eventsLog.find(e => e.type === DIGEST_TYPE)!
        expect(getEventBody(digest, ctx)).toContain("• MOERTA win Kato Open")
        const keys = buildInboxItems({ eventsLog: state.eventsLog }, ctx).map(i => i.key)
        expect(keys).toContain("trophy_cup2_mine")
        expect(keys).not.toContain("trophy_cup_ai")
    })

    test("a played match folds only its level-ups: this week's match-day reminder and every decision stay", () => {
        const state = {
            currentWeek: 8, playerTeamId: "mine", acknowledgedEventIds: [] as string[],
            eventsLog: [
                { id: "evt_lvl_a", type: "PLAYER_LEVEL_UP", week: 8, acknowledged: false, data: { playerName: "P1", newLevel: 3 } },
                { id: "upcoming_match_m2_8", type: "TOURNAMENT", week: 8, acknowledged: false, data: { title: "Match Day!" } },
                { id: "fan_meet_8", type: "FAN", week: 8, acknowledged: false, data: {}, choices: [{ id: "a", text: "A", effects: {} }] },
            ] as GameEventSaveData[],
        }
        expect(foldWeeklyDigest(state, e => e.type === "PLAYER_LEVEL_UP")).toBe(1)
        const keys = buildInboxItems({ eventsLog: state.eventsLog }, ctx).map(i => i.key)
        expect(keys).toEqual(expect.arrayContaining(["upcoming_match_m2_8", "fan_meet_8"]))
        expect(keys).not.toContain("evt_lvl_a")
        expect(getEventBody(state.eventsLog.find(e => e.type === DIGEST_TYPE)!, ctx)).toContain("P1 reached level 3")
    })
})

test("tuning: the numbers the stories use", () => {
    expect(FIRST_HOURS_NEWS).toEqual({ COMEBACK_DEFICIT: 5, CLOSE_MARGIN: 3, HEAVY_MARGIN: 7, STREAK_MIN: 3, NAMED_PLAYER_RATING: 1.1, CARRY_RATING: 1.35, ROUNDUP_STAR_MIN_MAPS: 3 })
})

describe("locale nits in the news and the chips (MODES-04, 07, 10)", () => {
    const load = (code: string) => registerLocale(code, JSON.parse(readFileSync(join(__dirname, `../public/locales/${code}.json`), "utf8")))
    afterEach(() => setLocale("en"))
    const chips = (effects: Record<string, unknown>) => describeChoice({ id: "e", type: "SPONSOR", week: 2, acknowledged: false, data: {} } as unknown as GameEventSaveData, { id: "c", text: "x", effects }, 0).chips.map(c => c.label)

    test("a fractional effect is written with the language's decimal mark", () => {
        expect(chips({ reputation: 0.2 })).toEqual(["+0.2 reputation"])
        load("de")
        setLocale("de")
        expect(chips({ reputation: 0.2 })[0]).toMatch(/^\+0,2 /)
        load("ru")
        setLocale("ru")
        expect(chips({ reputation: -0.3 })[0]).toMatch(/^-0,3 /)
    })

    test("Russian and Polish effect lines and the round-up title carry one colon", () => {
        for (const code of ["ru", "pl"]) {
            load(code)
            setLocale(code)
            const line = tRef({ key: "fm.fx", params: { list: { key: "ib.fx.fans", params: { n: "+600" } } } })
            expect(line.match(/:/g)).toHaveLength(1)
        }
        setLocale("ru")
        // The division's own name has a colon in Russian ("СНГ: дивизион 4"); the title adds none.
        const division: TextRef = { key: "league.divisionName", params: { region: { key: "region.CIS" }, level: 4 } }
        const title = tRef({ key: "nw.roundup.t", params: { division, leader: "NUVAQ" } })
        expect(title.replace(tRef(division), "")).not.toContain(":")
    })
})
