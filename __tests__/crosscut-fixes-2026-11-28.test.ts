/**
 * Crosscut audit 2026-11-28: layout, accessibility and desktop-app fixes.
 */
import { readFileSync, existsSync } from "fs"
import { join } from "path"
import { colors } from "@/src/design/tokens"

const root = join(__dirname, "..")
const read = (file: string) => readFileSync(join(root, file), "utf8")

describe("CROSSCUT-01: colour-vision modes swap the palette instead of simulating colour blindness", () => {
    const css = read("app/globals.css")
    const block = (selector: string) => {
        const start = css.indexOf(`${selector} {`)
        expect(start).toBeGreaterThan(-1)
        return css.slice(start, css.indexOf("}", start))
    }

    test("no SVG colour-matrix filter on the page any more", () => {
        expect(css).not.toMatch(/filter:\s*url\(['"]?#(deuteranopia|protanopia|tritanopia)-filter/)
        expect(existsSync(join(root, "components/ui/ColorblindFilters.tsx"))).toBe(false)
        expect(read("app/layout.tsx")).not.toMatch(/ColorblindFilters/)
    })

    test("positive/negative read a variable whose default is the design token", () => {
        const config = read("tailwind.config.ts")
        expect(config).toMatch(/positive: "var\(--status-positive\)"/)
        expect(config).toMatch(/negative: "var\(--status-negative\)"/)
        const start = css.indexOf(":root {\n    --status-positive")
        expect(start).toBeGreaterThan(-1)
        const base = css.slice(start, css.indexOf("}", start))
        expect(base.toLowerCase()).toContain(`--status-positive: ${colors.positive.toLowerCase()}`)
        expect(base.toLowerCase()).toContain(`--status-negative: ${colors.negative.toLowerCase()}`)
    })

    test("red-green modes use blue for good and orange for bad; tritanopia moves good away from gold", () => {
        const redGreen = block("html.colorblind-protanopia")
        expect(css).toMatch(/html\.colorblind-deuteranopia,\s*html\.colorblind-protanopia \{/)
        expect(redGreen).toContain("--status-positive: #5aa9ff")
        expect(redGreen).toContain("--status-negative: #ff8a3d")
        expect(redGreen).toMatch(/--color-emerald-400/)
        expect(redGreen).toMatch(/--color-red-400/)
        const tritan = block("html.colorblind-tritanopia")
        expect(tritan).toContain("--status-positive: #00c2a8")
        expect(tritan).not.toContain("--status-negative")
    })
})

describe("CROSSCUT-02: the title screen's stylesheet is not preloaded on every screen", () => {
    test("the top bar's main-menu logotype link is not prefetched", () => {
        const topBar = read("components/layout/TopBar.tsx")
        expect(topBar).toMatch(/<Link href="\/main-menu" prefetch=\{false\}/)
    })
})

describe("I18N-08: the top bar leaves room for the hub labels below 80rem", () => {
    const topBar = read("components/layout/TopBar.tsx")
    test("the compact date has no year; the full date shows from 80rem", () => {
        expect(topBar).toMatch(/formatGameCalendarDate\(currentDate, \{ weekday: "short", day: "numeric", month: "short" \}\)/)
        expect(topBar).toMatch(/formatGameCalendarRange\(currentDate, weekEnd, \{ day: "numeric", month: "short" \}\)/)
        expect(topBar).toMatch(/topbar-date hidden [^"]*@min-\[80rem\]\/topbar:inline/)
    })
    test("the hidden measuring copy uses the same padding as the visible labels", () => {
        expect(topBar).toMatch(/nav-hub whitespace-nowrap px-2 [^"]*@max-\[80rem\]\/topbar:px-1\.5/)
        expect(topBar).toMatch(/hubsFit \? "px-2 @max-\[80rem\]\/topbar:px-1\.5 2xl:px-3"/)
    })
})
