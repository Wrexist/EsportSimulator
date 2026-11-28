/**
 * I18N / crosscut audit 2026-11-28: text that showed English in every language,
 * percent formatting and English source wording.
 */
import { readFileSync } from "fs"
import { join } from "path"
import { formatPercent, liveText, registerLocale, setLocale, t } from "@/lib/i18n"
import { storedText } from "@/lib/stored-text"
import { ACHIEVEMENTS } from "@/engine/steam-service"
import { EN } from "@/locales/en"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Flag } from "@/src/components/ui/Flag"
import { ARCHETYPE_INFO, contractDemandLines } from "@/engine/personality"
import { PERSONALITY_TUNING as T } from "@/lib/balance-tuning"

const LANGS = ["de", "es", "fr", "pl", "pt-BR", "ru"] as const
const locale = (code: string) => JSON.parse(readFileSync(join(__dirname, "..", "public", "locales", `${code}.json`), "utf8")) as Record<string, string>
const files = Object.fromEntries(LANGS.map(code => [code, locale(code)])) as Record<(typeof LANGS)[number], Record<string, string>>

beforeAll(() => {
    for (const code of LANGS) registerLocale(code, files[code])
})
afterEach(() => setLocale("en"))

describe("I18N-01: achievement names and descriptions are translated", () => {
    const ids = Object.keys(ACHIEVEMENTS)

    test("every achievement has a name and a description in English and in all six languages", () => {
        expect(ids.length).toBeGreaterThanOrEqual(31)
        const en = EN as Record<string, string>
        for (const id of ids) {
            expect(en[`ach.${id}.name`]).toBe(ACHIEVEMENTS[id].name)
            expect(typeof en[`ach.${id}.desc`]).toBe("string")
            for (const code of LANGS) {
                expect(files[code][`ach.${id}.name`]?.trim()).toBeTruthy()
                expect(files[code][`ach.${id}.desc`]?.trim()).toBeTruthy()
            }
        }
        // The English screen text keeps the Steam description, except the one that said "roster" (I18N-14).
        for (const id of ids) if (id !== "LOYAL_TEAM") expect(en[`ach.${id}.desc`]).toBe(ACHIEVEMENTS[id].description)
        expect(en["ach.LOYAL_TEAM.desc"]).toBe("Maintain the same 5-player squad for 3+ years")
    })

    test("no translated name is left in English", () => {
        for (const code of LANGS) {
            const english = ids.filter(id => files[code][`ach.${id}.desc`] === ACHIEVEMENTS[id].description)
            expect({ code, english }).toEqual({ code, english: [] })
        }
    })

    test("the unlock toast names the achievement in the active language", () => {
        const message = liveText({ key: "lv.achievement", params: { name: { key: "ach.FIRST_WIN.name" } } })
        expect(message).toBe("Achievement unlocked: First Victory")
        setLocale("de")
        expect(storedText(message)).toBe("Erfolg freigeschaltet: Erster Sieg")
        setLocale("ru")
        expect(storedText(message)).toBe("Достижение открыто: Первая победа")
        expect(t("ach.UNDERDOG.desc")).toBe(files.ru["ach.UNDERDOG.desc"])
    })
})

describe("I18N-12: smaller hard-coded English", () => {
    test("the player profile's accessible name and a region flag's tooltip follow the language", () => {
        setLocale("de")
        expect(t("player.profileAria", { name: "gl3ro" })).toBe("Profil von gl3ro")
        const asia = renderToStaticMarkup(React.createElement(Flag, { code: "ASIA" }))
        expect(asia).toContain(`title="${files.de["tm.region.ASIA"]}"`)
        expect(renderToStaticMarkup(React.createElement(Flag, { code: "OCE", showName: true }))).toContain(files.de["tm.region.OCEANIA"])
        // A country keeps its country name.
        expect(renderToStaticMarkup(React.createElement(Flag, { code: "Sweden" }))).toContain('title="Schweden"')
        setLocale("en")
        expect(renderToStaticMarkup(React.createElement(Flag, { code: "ASIA" }))).toContain(`title="${(EN as Record<string, string>)["tm.region.ASIA"]}"`)
    })
})

describe("I18N-05: percentages and factors use the language's number style", () => {
    const nb = (s: string) => s.replace(/[\u00a0\u202f]/g, " ")
    test("archetype effects and contract demands", () => {
        const loyal = Math.round(Math.abs(T.WAGE_LOYAL - 1) * 100)
        expect(contractDemandLines("LOYAL", 50)[0]).toContain(`−${loyal}%`)
        expect(ARCHETYPE_INFO.HOTHEAD.effects.join()).toContain(`${T.RESULT_HOTHEAD}×`)
        setLocale("de")
        expect(nb(contractDemandLines("LOYAL", 50)[0])).toContain(`−${loyal} %`)
        // Read in German, not frozen in the language the module loaded in.
        expect(ARCHETYPE_INFO.HOTHEAD.effects.join()).toContain(`${String(T.RESULT_HOTHEAD).replace(".", ",")}×`)
        expect(nb(ARCHETYPE_INFO.PROFESSIONAL.effects.join())).toContain(`+${Math.round((T.TRAINING_PROFESSIONAL - 1) * 100)} %`)
        setLocale("pl")
        expect(contractDemandLines("LOYAL", 50)[0]).toContain(`−${loyal}%`)
    })

    test("no hand-built percentages at the audited call sites", () => {
        const sources = ["app/settings/page.tsx", "engine/personality.ts", "engine/squad-fit.ts", "components/transfer/DealTerms.tsx", "components/squad/ChemistryMatrix.tsx", "app/stats/page.tsx", "app/tournaments/[id]/page.tsx"]
        for (const f of sources) {
            const src = readFileSync(join(__dirname, "..", f), "utf8")
            const hits = src.split("\n").filter(l => !/^\s*(\/\/|\/?\*)/.test(l) && /(\}|\d)%(`|<|\)|"\s*\}|\s|$)/.test(l) && !/(width|left|top|height|translate|unit="%")/.test(l))
            expect({ f, hits }).toEqual({ f, hits: [] })
        }
    })

    test("each translation writes the percent sign the way formatPercent does", () => {
        for (const code of LANGS) {
            setLocale(code)
            const spaced = /\d[\u00a0\u202f]%/.test(formatPercent(23))
            const wrong = Object.entries(files[code])
                .filter(([, v]) => spaced ? /(\}\}|\d) ?%/.test(v) : /(\}\}|\d)[ \u00a0\u202f]%/.test(v))
                .map(([k]) => k)
            expect({ code, wrong }).toEqual({ code, wrong: [] })
        }
    })
})

describe("I18N-14: English screens say squad, not roster", () => {
    test("no English value outside the stored-save table says roster", () => {
        const stored = readFileSync(join(__dirname, "..", "locales", "en", "stored.ts"), "utf8")
        const storedKeys = new Set([...stored.matchAll(/^\s*"([^"]+)":/gm)].map(m => m[1]))
        const hits = Object.entries(EN as Record<string, string>)
            .filter(([k, v]) => !storedKeys.has(k) && /roster/i.test(v.replace(/\{\{roster\}\}/g, "")))
            .map(([k]) => k)
        expect(hits).toEqual([])
        expect(EN["rnd.c.shakeup"]).toContain("shake-up")
        expect(EN["dl.c.losing_run"]).toContain("shake-up")
    })

    test("a deadline saved with the old wording still reads in the player's language", () => {
        setLocale("de")
        expect(storedText("issues the standard roster shakeup warning")).toBe(files.de["dl.c.losing_run"])
        expect(storedText("issues the standard squad shake-up warning")).toBe(files.de["dl.c.losing_run"])
    })
})

describe("I18N-15: English uses British spelling", () => {
    test("centre, organisation, defence, licence", () => {
        const en = EN as Record<string, string>
        expect(en["ac.level.2"]).toBe("Development Centre")
        expect(en["fac.TRAINING.name"]).toBe("Performance Centre")
        expect(en["job.titleFolded"]).toBe("Organisation dissolved")
        expect(en["settings.licensesTitle"]).toBe("Third-party licences")
        // The shipped file keeps its name.
        expect(en["settings.licensesBody"]).toContain("THIRD_PARTY_LICENSES.txt")
        const american = Object.entries(en).filter(([k, v]) => !k.startsWith("svd.") && /\b(Center|[Oo]rganization|Defense|[Ll]icenses?)\b/.test(v.replace(/<file>[^<]*<\/file>/g, ""))).map(([k]) => k)
        expect(american).toEqual([])
    })

    test("a ledger line saved with the old spelling still translates", () => {
        setLocale("de")
        expect(storedText("Performance Center: construction")).toBe(storedText("Performance Centre: construction"))
        expect(storedText("Performance Center: construction")).toContain(files.de["fac.TRAINING.name"])
    })
})
