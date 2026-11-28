/**
 * Audit 2026-11-28, area "start": first signing, picker text, welcome mail and Help.
 */
import path from "node:path"
import { SnapshotLoader } from "@/data/snapshot-loader"
import type { GameSave, PlayerSaveData } from "@/engine/save-types"
import { evaluatePlayer } from "@/engine/player-evaluation"
import { startingSwapFor } from "@/lib/lineup-upgrade"

jest.setTimeout(120_000)

let save: GameSave
beforeAll(async () => {
    const loader = new SnapshotLoader(path.join(process.cwd(), "public/data/snapshot"))
    await loader.loadSnapshot()
    save = loader.createCareerFromSnapshot("A28", loader.getSnapshot()!.teams[0].id, 1, 2811)!
})

const KEYS = ["skill", "awp", "rifle", "pistol", "grenades", "creativity", "clutch", "tactic", "leader", "teamwork", "reaction", "eyesight"] as const

describe("NEWPLAYER-04: Start him keeps the roles covered", () => {
    const make = (id: string, role: string, delta: number): PlayerSaveData => {
        const p = { ...save.players.find(x => !x.isRetired && x.skill > 60)!, id, role, injury: undefined } as PlayerSaveData
        for (const k of KEYS) (p as unknown as Record<string, number>)[k] = Math.max(1, Math.min(100, (p as unknown as Record<string, number>)[k] + delta))
        return p
    }
    const ovr = (p: PlayerSaveData) => evaluatePlayer(p).overallRating

    test("a Support for a five with two riflers replaces a rifler, not the only Entry", () => {
        const five = [make("igl", "IGL", 0), make("awp", "AWPER", 0), make("entry", "ENTRY_FRAGGER", -12), make("r1", "RIFLER", -6), make("r2", "RIFLER", -2)]
        const signing = make("sup", "SUPPORT", 4)
        const players = [...five, signing]
        expect(ovr(five[2])).toBeLessThan(ovr(five[3]))
        const swap = startingSwapFor([...five.map(p => p.id), signing.id], players, signing.id)!
        expect(swap.starterId).toBe("r1")
    })

    test("same role first; not better than a starter: no swap", () => {
        const five = [make("igl", "IGL", 0), make("awp", "AWPER", 0), make("entry", "ENTRY_FRAGGER", -12), make("r1", "RIFLER", -6), make("sup", "SUPPORT", -2)]
        const ids = five.map(p => p.id)
        expect(startingSwapFor([...ids, "sup2"], [...five, make("sup2", "SUPPORT", 4)], "sup2")!.starterId).toBe("sup")
        expect(startingSwapFor([...ids, "weak"], [...five, make("weak", "SUPPORT", -30)], "weak")).toBeNull()
    })
})

describe("START-77: a reload of the club picker deals the same world", () => {
    test("the draft keeps the world seed; the same seed builds and shuffles the same world", async () => {
        const { normalizeCareerDraft } = await import("@/lib/new-career-draft")
        expect(normalizeCareerDraft({ version: 1, managerName: "Neo", worldSeed: 12345 })!.worldSeed).toBe(12345)
        expect(normalizeCareerDraft({ version: 1, managerName: "Neo", worldSeed: "x" })!.worldSeed).toBeUndefined()
        expect(normalizeCareerDraft({ version: 1, managerName: "Neo", worldSeed: -3 })!.worldSeed).toBeUndefined()
        const { randomizeWorld } = await import("@/engine/random-world")
        const { deriveSeed } = await import("@/engine/rng")
        const loader = new SnapshotLoader(path.join(process.cwd(), "public/data/snapshot"))
        await loader.loadSnapshot()
        const first = loader.getSnapshot()!.teams[0].id
        const a = loader.createCareerFromSnapshot("", first, 1, 777)!, b = loader.createCareerFromSnapshot("", first, 1, 777)!
        randomizeWorld(a, deriveSeed(777, "random-world")); randomizeWorld(b, deriveSeed(777, "random-world"))
        expect(a.saveId).not.toBe(b.saveId) // every career still gets its own save id
        expect(a.teams.map(t => t.rosterIds)).toEqual(b.teams.map(t => t.rosterIds))
        expect(a.players.map(p => [p.nickname, p.skill, p.role])).toEqual(b.players.map(p => [p.nickname, p.skill, p.role]))
    })
    test("the picker builds its world from the draft's seed and stores it", () => {
        const fs = jest.requireActual("node:fs") as typeof import("node:fs")
        const src = fs.readFileSync("app/new-game/page.tsx", "utf8")
        expect(src).toContain("const seed = loadCareerDraft()?.worldSeed ?? generateSeed()")
        expect(src).toContain("createCareerFromSnapshot(\"\", snapshot.teams[0].id, 1, seed)")
        expect(src).toContain("...(worldSeed ? { worldSeed } : {})")
    })
})

describe("START-73 / START-74 / START-78: the club picker's roster header", () => {
    const fs = jest.requireActual("node:fs") as typeof import("node:fs")
    const src = fs.readFileSync("app/new-game/page.tsx", "utf8")
    test("the Randomised-world note is one small line in the club header, hidden on short windows", () => {
        expect(src).toContain('{randomWorld && <p className="mt-1 text-xs text-ink-3 [@media(max-height:760px)]:hidden">{t("ng.randomRoster")}</p>}')
        expect(src).not.toContain('px-5 py-3 text-sm text-ink-2">{t("ng.randomRoster")}')
    })
    test("the note no longer says the budget stays or that the roster changes later", () => {
        const { t } = jest.requireActual("@/lib/i18n") as typeof import("@/lib/i18n")
        const note = t("ng.randomRoster")
        expect(note).not.toMatch(/when the career starts|budget[^;]*stay/i)
        expect(note).toMatch(/budget follows the new wages/)
    })
    test("a bench reads 5 / 5 · Bench n", () => {
        expect(src).toContain("Math.min(selectedRoster.length, 5)} / 5")
        expect(src).toContain('t("squad.bench")} ${selectedRoster.length - 5}')
    })
})

describe("START-80: each Settings tab opens at its top", () => {
    test("the scroll container is keyed on the tab", () => {
        const fs = jest.requireActual("node:fs") as typeof import("node:fs")
        expect(fs.readFileSync("components/settings/SettingsModal.tsx", "utf8")).toContain('<div key={activeTab} className="min-h-0 flex-1 overflow-y-auto')
    })
})

describe("START-85: the trial offer counts players in your role with plural text", () => {
    test("1 player / 2 players in your role", () => {
        const { tn } = jest.requireActual("@/lib/i18n") as typeof import("@/lib/i18n")
        expect(tn("pro.offerStats", 1, { ovr: 53 })).toBe("OVR 53 · 1 player in your role")
        expect(tn("pro.offerStats", 2, { ovr: 53 })).toBe("OVR 53 · 2 players in your role")
        const fs = jest.requireActual("node:fs") as typeof import("node:fs")
        expect(fs.readFileSync("app/new-game/pro/page.tsx", "utf8")).toContain('tn("pro.offerStats", offerStats.get(tm.id)!.sameRole')
    })
})

describe("START-83 / NEWPLAYER-22: Help covers the short modes, the randomised world, staff, sponsors and talks", () => {
    const React = jest.requireActual("react") as typeof import("react")
    const { renderToStaticMarkup } = jest.requireActual("react-dom/server") as typeof import("react-dom/server")
    const ids = ["randomised-world", "draft-cup-weekly", "staff", "sponsors", "player-talks"]
    test("every new topic renders in all seven languages with no leftover placeholder", async () => {
        const fs = jest.requireActual("node:fs") as typeof import("node:fs")
        const i18n = await import("@/lib/i18n")
        const { helpTopics } = await import("@/components/ui/help-system")
        try {
            for (const lang of ["en", "de", "es", "fr", "pl", "pt-BR", "ru"]) {
                if (lang !== "en") i18n.registerLocale(lang, JSON.parse(fs.readFileSync(`public/locales/${lang}.json`, "utf8")))
                i18n.setLocale(lang)
                expect(i18n.getLocale()).toBe(lang)
                for (const id of ids) {
                    const topic = helpTopics.find(h => h.id === id)!
                    const text = topic.title + topic.description + renderToStaticMarkup(React.createElement("div", null, topic.content)).replace(/<[^>]+>/g, "")
                    expect([lang, id, /\{\{|help\.\w+\.\w+/.test(text)]).toEqual([lang, id, false])
                }
            }
            i18n.setLocale("en")
            const talks = renderToStaticMarkup(React.createElement("div", null, helpTopics.find(h => h.id === "player-talks")!.content))
            expect(talks).toContain("once every 2 weeks")
            expect(talks).toContain("Promise him a starting place:")
            expect(renderToStaticMarkup(React.createElement("div", null, helpTopics.find(h => h.id === "draft-cup-weekly")!.content))).toContain("100-point budget")
            expect(renderToStaticMarkup(React.createElement("div", null, helpTopics.find(h => h.id === "staff")!.content))).toContain("+10% match strength")
            expect(helpTopics.find(h => h.id === "world-ranking")!.title).toBe("World ranking and ranking points")
        } finally {
            i18n.setLocale("en")
        }
    })
})
