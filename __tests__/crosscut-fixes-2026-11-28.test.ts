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

describe("CROSSCUT-06: the desktop log is not rewritten for every screen change after boot", () => {
    const src = read("electron/main.js")
    const between = (a: string, b: string) => src.slice(src.indexOf(a), src.indexOf(b, src.indexOf(a)))
    test("in-place navigations after boot are not logged; routine lines are flushed on a timer", () => {
        const nav = between("on('did-start-navigation'", "on('dom-ready'")
        expect(nav).toMatch(/if \(isInPlace && bootCompleted\) return;/)
        expect(nav).toContain("if (bootCompleted) scheduleDebugFlush(); else flushDebugLog();")
        // The boot grace still arms on the first app navigation (electron-boot-grace.test.ts).
        expect(nav).toContain("armBootWatchdog(NAVIGATION_GRACE_MS)")
        const consoleMessage = between("on('console-message'", "on('did-fail-load'")
        expect(consoleMessage).toContain("if (bootCompleted) scheduleDebugFlush(); else flushDebugLog();")
    })
    test("a pending write is never lost: a direct flush clears the timer, quitting writes it", () => {
        const flush = between("const flushDebugLog = () => {", "};")
        expect(flush).toMatch(/clearTimeout\(debugFlushTimer\); debugFlushTimer = null;/)
        expect(src).toMatch(/app\.on\('will-quit', \(\) => \{ if \(debugFlushTimer\) flushDebugLog\(\); \}\);/)
        // Crash and failure paths keep their immediate flush.
        expect(between("on('render-process-gone'", "if (!bootCompleted && !bootFailed)")).toContain("flushDebugLog();")
        expect(between("const failBoot = (reason, detail) => {", "showErrorPage(")).toContain("flushDebugLog();")
    })
})

describe("CROSSCUT-11: the advance More menu works from the keyboard", () => {
    const src = read("components/report/AdvanceControl.tsx")
    const menu = src.slice(src.indexOf("function SecondaryMenu"))
    test("opening focuses the first item, arrows walk, Escape closes without going back a screen", () => {
        expect(menu).toContain(`menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()`)
        expect(menu).toMatch(/\["ArrowDown", "ArrowUp", "Home", "End"\]/)
        expect(menu).toMatch(/e\.key === "Escape"\) \{ e\.preventDefault\(\); setOpen\(false\); triggerRef\.current\?\.focus\(\)/)
        expect(menu).toMatch(/role="menu" aria-label=\{t\("advance\.moreOptions"\)\}/)
    })
})

describe("I18N-08: below 80rem the week line leaves out the time mode", () => {
    test("full line from 80rem, short line below", () => {
        const topBar = read("components/layout/TopBar.tsx")
        expect(topBar).toMatch(/<span className="hidden @min-\[80rem\]\/topbar:inline">\s*\{timeMode === "HYBRID_DAILY"\s*\? t\("topbar\.weekDayLine"/)
        expect(topBar).toMatch(/<span className="@min-\[80rem\]\/topbar:hidden">\s*\{timeMode === "HYBRID_DAILY"\s*\? t\("topbar\.weekDayShort"/)
    })
})
