/**
 * Social reach model: followings grow with the club and the player's record,
 * engagement keeps a real platform's shape, and everything is deterministic.
 */
import {
    engagement, fanHandle, playerFollowers, postSegments, socialSeed, stampHours,
    topReplies, trendingTags, viewsOf, REPLY_POOL_SIZE,
} from "@/lib/social-reach"
import { generateSocialPosts, type SocialFeedInput } from "@/lib/social-generator"
import { setLocale, registerLocale, tRefEn } from "@/lib/i18n"
import { postText, postTime, compactCount } from "@/lib/social-text"
import type { CompletedMatchSaveData, PlayerSaveData, TeamSaveData } from "@/engine/save-types"

const player = (over: Partial<PlayerSaveData> = {}) => ({ id: "p1", nickname: "ace", skill: 75, ...over }) as PlayerSaveData
const team = (followers: number) => ({ followers, fanbase: 0 }) as TeamSaveData

describe("playerFollowers", () => {
    test("grows with the club's following and with titles", () => {
        const small = playerFollowers(player(), team(20_000))
        const big = playerFollowers(player(), team(1_500_000))
        expect(big).toBeGreaterThan(small * 3)
        const champion = playerFollowers(player({ majorWins: 2, careerTrophies: 5 }), team(1_500_000))
        expect(champion).toBeGreaterThan(big * 1.8)
    })

    test("stars take a larger share than squad players", () => {
        expect(playerFollowers(player({ skill: 92 }), team(500_000))).toBeGreaterThan(playerFollowers(player({ skill: 60 }), team(500_000)) * 2)
    })

    test("a free agent keeps only a personal base, and the count is stable", () => {
        const free = playerFollowers(player({ skill: 60 }))
        expect(free).toBeGreaterThanOrEqual(300)
        expect(free).toBeLessThan(5000)
        expect(playerFollowers(player(), team(80_000))).toBe(playerFollowers(player(), team(80_000)))
    })
})

describe("engagement", () => {
    test("big accounts reach a smaller share per post, but more people in total", () => {
        const small = engagement(10_000, "neutral", 1)
        const big = engagement(1_000_000, "neutral", 1)
        expect(big.likes).toBeGreaterThan(small.likes)
        expect(big.likes / 1_000_000).toBeLessThan(small.likes / 10_000)
    })

    test("a loss draws more replies per like than a win; a title spikes likes", () => {
        const win = engagement(200_000, "win", 7)
        const loss = engagement(200_000, "loss", 7)
        const big = engagement(200_000, "big", 7)
        expect(loss.replies / loss.likes).toBeGreaterThan(win.replies / win.likes)
        expect(big.likes).toBeGreaterThan(win.likes * 1.5)
        // A lost final still spikes, and keeps a loss's heavy replies.
        const lostFinal = engagement(200_000, "bigLoss", 7)
        expect(lostFinal.likes).toBeGreaterThan(loss.likes * 1.5)
        expect(lostFinal.replies / lostFinal.likes).toBeGreaterThan(win.replies / win.likes)
    })

    test("views run far ahead of likes, reposts below them", () => {
        for (let s = 1; s < 40; s++) {
            const e = engagement(50_000, "win", s)
            expect(e.views).toBeGreaterThan(e.likes * 15)
            expect(e.reposts).toBeLessThan(e.likes)
        }
    })

    test("older posts without views get them from likes, stably", () => {
        const post = { id: "old", likes: 100 }
        expect(viewsOf(post)).toBe(viewsOf(post))
        expect(viewsOf(post)).toBeGreaterThan(1000)
        expect(viewsOf({ ...post, views: 42 })).toBe(42)
    })
})

describe("replies and text", () => {
    test("top replies never outnumber the post's replies and use real keys", () => {
        expect(topReplies({ id: "a", replies: 0, likes: 50 }, "win")).toEqual([])
        const two = topReplies({ id: "a", replies: 2, likes: 50 }, "win")
        expect(two).toHaveLength(2)
        const three = topReplies({ id: "b", replies: 900, likes: 9000 }, "loss")
        expect(three).toHaveLength(3)
        expect(new Set(three.map(r => r.key)).size).toBe(3)
        for (const r of three) {
            expect(Number(r.key.split(".").pop())).toBeLessThan(REPLY_POOL_SIZE)
            expect(r.handle).toMatch(/^@[a-z]+_?[a-z]+\d*$/)
        }
        expect(topReplies({ id: "b", replies: 900, likes: 9000 }, "loss")).toEqual(three)
    })

    test("fan handles are stable per seed", () => {
        expect(fanHandle(socialSeed("x"))).toBe(fanHandle(socialSeed("x")))
    })

    test("segments split mentions and hashtags at word starts only", () => {
        expect(postSegments("GG @ace and #NaVi! mail@x.com C#")).toEqual([
            { kind: "text", text: "GG " },
            { kind: "mention", text: "@ace" },
            { kind: "text", text: " and " },
            { kind: "tag", text: "#NaVi" },
            { kind: "text", text: "! mail@x.com C#" },
        ])
    })

    test("a number after # is not a tag (\"holds #1\")", () => {
        expect(postSegments("holds #1 now")).toEqual([{ kind: "text", text: "holds #1 now" }])
    })

    test("trending ranks tags by volume", () => {
        const tags = trendingTags([
            { content: "#Quiet win", reposts: 1, replies: 1 },
            { content: "#Loud #loud upset", reposts: 400, replies: 200 },
        ])
        expect(tags[0].tag).toBe("#Loud")
        expect(tags).toHaveLength(2)
    })

    test("intra-week stamps read as hours", () => {
        expect(stampHours("now")).toBe(0)
        expect(stampHours("3h")).toBe(3)
        expect(stampHours("2d")).toBe(48)
        expect(stampHours("30m")).toBe(0.5)
    })
})

describe("timeline text", () => {
    afterEach(() => setLocale("en"))

    test("this week's posts show their age, older ones the in-game date", () => {
        expect(postTime({ week: 10, timestamp: "2h" }, 10, "2026-01-05T00:00:00.000Z")).toBe("2h")
        expect(postTime({ week: 10, timestamp: "1d" }, 10, "2026-01-05T00:00:00.000Z")).toBe("1d")
        expect(postTime({ week: 5, timestamp: "1d" }, 10, "2026-01-05T00:00:00.000Z")).toBe("Feb 7")
    })

    test("counts read short", () => {
        expect(compactCount(842)).toBe("842")
        expect(compactCount(12_400)).toBe("12.4K")
        expect(compactCount(1_200_000)).toBe("1.2M")
    })

    test("generated posts keep a translation key and show the active language", () => {
        const input: SocialFeedInput = {
            playerTeam: { id: "me", name: "Team Me", rosterIds: [], followers: 40_000, fanbase: 0, worldRanking: 4 } as unknown as TeamSaveData,
            teams: [
                { id: "me", name: "Team Me", rosterIds: [], worldRanking: 4 },
                { id: "a", name: "Alpha", rosterIds: [], worldRanking: 1 },
                { id: "b", name: "Bravo", rosterIds: [], worldRanking: 2 },
                { id: "c", name: "Charlie", rosterIds: [], worldRanking: 3 },
            ] as unknown as TeamSaveData[],
            players: [], staff: [], scheduledMatches: [],
            completedMatches: [{ id: "m", homeTeamId: "me", awayTeamId: "a", week: 9, result: { homeScore: 2, awayScore: 0, winnerId: "me" } } as unknown as CompletedMatchSaveData],
            currentWeek: 10, saveId: "s",
        }
        const posts = generateSocialPosts(input)
        const official = posts.find(p => p.id === "sp_official_m")!
        expect(official.contentRef?.key).toBe("soc.official.win")
        expect(official.content).toBe(tRefEn(official.contentRef!))
        expect(official.author).toEqual({ kind: "team", id: "me", followers: 40_000 })
        expect(official.views).toBeGreaterThan(official.likes)
        for (const p of posts) expect(p.content).not.toMatch(/\{\{|soc\./)

        // eslint-disable-next-line @typescript-eslint/no-require-imports
        registerLocale("de", require("../public/locales/de.json"))
        setLocale("de")
        expect(postText(official)).toBe("SIEG! 2–0 gegen Alpha. Stolz auf das Team. #TeamMe")
        // An older post saved in English only stays as it was.
        expect(postText({ content: "old English post" })).toBe("old English post")
    })
})

describe("short counts in German", () => {
    afterEach(() => setLocale("en"))
    test("thousands shorten like a timeline, not in full", () => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        registerLocale("de", require("../public/locales/de.json"))
        setLocale("de")
        expect(compactCount(92_310)).toBe("92,3 Tsd.")
        expect(compactCount(1_240_000)).toMatch(/^1,2\sMio\.$/)
        expect(compactCount(4_200)).toBe("4200")
    })
})
