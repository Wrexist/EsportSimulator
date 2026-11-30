/**
 * Smoke test of merged main (2026-11-30): the four merges (audit fixes,
 * progression, social timeline, first-hours content) played together.
 */
import { weekHeadline, type WeekReport } from "@/lib/week-report"
import { generateSocialPosts, type SocialFeedInput } from "@/lib/social-generator"
import { expireDecisions } from "@/engine/decision-deadlines"
import { registerLocale, setLocale, tRef } from "@/lib/i18n"
import type { CompletedMatchSaveData, PlayerSaveData, TeamSaveData } from "@/engine/save-types"

afterEach(() => setLocale("en"))

function report(over: Partial<WeekReport>): Omit<WeekReport, "headline"> {
    return {
        week: 5, teamId: "me", names: {}, changes: [],
        kpis: { rank: [40, 40], budget: [100_000, 100_000] },
        matches: [{ opponentName: "IC BANGA", score: "13–2", won: true, competition: "League" }],
        ...over,
    } as unknown as Omit<WeekReport, "headline">
}

describe("LANG-01: a rivalry beat that tells the match is not followed by the same result", () => {
    test("the result is told once", () => {
        const h = weekHeadline(report({
            story: { kind: "RIVALRY", label: "Rivalry", text: "WETERMELON beat IC BANGA 13–2, Doe1yant the MVP (2.34).", ref: { key: "sl.riv.lineWonMvp", params: { club: "WETERMELON", opp: "IC BANGA", score: "13–2", name: "Doe1yant", rating: " (2.34)" } } },
        }))
        expect(h.match(/IC BANGA/g)).toHaveLength(1)
    })
    test("an older report (English line only) is read the same way", () => {
        const h = weekHeadline(report({ story: { kind: "RIVALRY", label: "Rivalry", text: "WETERMELON beat IC BANGA 13–2." } }))
        expect(h.match(/IC BANGA/g)).toHaveLength(1)
    })
    test("another story keeps the match clause", () => {
        const h = weekHeadline(report({ story: { kind: "SLUMP", label: "Slump", text: "Fr0sh has three poor games.", ref: { key: "sl.slump.t", params: {} } } }))
        expect(h).toMatch(/IC BANGA/)
    })
})

describe("LANG-02: fan takes on a loss name one of the club's own players", () => {
    const own = ["ace", "smokey", "entry", "lurk", "awp"].map(id => ({ id, nickname: id, role: "RIFLER", form: 70 }) as unknown as PlayerSaveData)
    const star = { id: "eliige", nickname: "Eliige", role: "RIFLER", form: 70 } as unknown as PlayerSaveData
    const me = { id: "me", name: "WETERMELON", rosterIds: own.map(p => p.id), followers: 20_000, fanbase: 20_000, reputation: 40, worldRanking: 60 } as unknown as TeamSaveData
    const them = { id: "liq", name: "Liquis", rosterIds: ["eliige"], followers: 90_000, fanbase: 90_000, reputation: 90, worldRanking: 3 } as unknown as TeamSaveData
    const stats = Object.fromEntries([...own.map((p, i) => [p.id, { rating: 0.8 + i * 0.05 }]), ["eliige", { rating: 1.6 }]])
    const loss = { id: "m1", homeTeamId: "me", awayTeamId: "liq", week: 9, result: { homeScore: 0, awayScore: 2, mvpPlayerId: "eliige", playerStats: stats, maps: [{ homeScore: 4, awayScore: 13 }, { homeScore: 6, awayScore: 13 }] } } as unknown as CompletedMatchSaveData
    const input = (seed: string): SocialFeedInput => ({ playerTeam: me, teams: [me, them], players: [...own, star], staff: [], completedMatches: [loss], scheduledMatches: [], currentWeek: 10, saveId: seed })

    test("never the opponent's MVP, and no 'had the lead' after a clear defeat", () => {
        for (let i = 0; i < 40; i++) {
            const fans = generateSocialPosts(input(`s${i}`)).filter(p => p.id.startsWith("sp_match_"))
            for (const p of fans) {
                expect(JSON.stringify(p.contentRef)).not.toContain("Eliige")
                expect(p.contentRef?.key).not.toBe("soc.fanLoss.1")
            }
        }
    })
    test("'keeps this form up' is never said of a player out of form", () => {
        const cold = own.map(p => ({ ...p, form: 40 }))
        for (let i = 0; i < 40; i++) {
            const posts = generateSocialPosts({ ...input(`g${i}`), players: [...cold, star] })
            expect(posts.some(p => p.contentRef?.key === "soc.fanGeneral.3")).toBe(false)
        }
    })
})

describe("LANG-03: an unanswered life event or story beat is reported in the active language", () => {
    test("the report label keeps the saved title key", () => {
        const save = {
            currentWeek: 12, playerTeamId: "me",
            teams: [{ id: "me", rosterIds: ["p1"], budget: 50_000 }],
            players: [{ id: "p1", nickname: "R4DYXx", morale: 70, loyalty: 50, form: 70, fatigue: 0 }],
            acknowledgedEventIds: [], financeLedger: [],
            eventsLog: [{
                id: "life_hot_desk_p1_8", type: "MORALE", week: 8, acknowledged: false,
                data: { teamId: "me", playerId: "p1", title: "R4DYXx asks for a better setup", titleRef: { key: "life.hot_desk.t", params: { name: "R4DYXx" } }, lifeDefault: "no", deadlineWeek: 10, defaultChoiceId: "no" },
                choices: [{ id: "buy", text: "Buy it", effects: { money: -2000, morale: 5 } }, { id: "no", text: "Not now", effects: { morale: -3 } }],
            }],
        }
        const [expired] = expireDecisions(save as never)
        expect(expired.label).toBe("R4DYXx asks for a better setup")
        expect(expired.labelRef).toEqual({ key: "life.hot_desk.t", params: { name: "R4DYXx" } })
    })
})

describe("LANG-14: the colon in 'Other clubs' results' follows the language", () => {
    test("French puts a non-breaking space before it", () => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        registerLocale("fr", require("../public/locales/fr.json"))
        setLocale("fr")
        expect(tRef({ key: "svd.p.colon" })).toBe(" : ")
        setLocale("en")
        expect(tRef({ key: "svd.p.colon" })).toBe(": ")
    })
})
