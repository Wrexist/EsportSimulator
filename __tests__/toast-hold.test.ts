/**
 * SMOKEA-03: toasts fired at the week tick wait while the weekly report is on
 * screen, and are released whenever it goes (closed, navigated away, reload).
 */
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { holdToasts, toastHoldStore, toastsHeld } from "@/components/ui/toast-hold"

jest.mock("@/engine/worker/week-processor-bridge", () => {
    const { WeekProcessorBridge } = require("@/engine/worker/week-processor-client")
    return { weekProcessorBridge: new WeekProcessorBridge(() => { throw new Error("No browser worker in Node fixture") }) }
})

describe("the toast hold", () => {
    afterEach(() => toastHoldStore.setState({ holds: 0 }))

    test("a hold counts until its release; a second release of the same hold does nothing", () => {
        expect(toastsHeld()).toBe(false)
        const a = holdToasts()
        const b = holdToasts()
        expect(toastsHeld()).toBe(true)
        a()
        a()
        expect(toastsHeld()).toBe(true)
        b()
        expect(toastsHeld()).toBe(false)
    })

    test("the toast stack renders nothing while held and the same toasts once released", () => {
        const { useGameStore } = jest.requireActual("@/store/game-store")
        const { ToastNotifications } = jest.requireActual("@/components/ui/ToastNotifications")
        const gameInitial = { ...useGameStore.getInitialState() }
        const holdInitial = { ...toastHoldStore.getInitialState() }
        // A server render reads each store's initial state.
        Object.assign(useGameStore.getInitialState(), { toasts: [{ id: "t1", message: "Manager level 4.", type: "level_up" }] })
        const render = (holds: number) => {
            Object.assign(toastHoldStore.getInitialState(), { holds })
            return renderToStaticMarkup(createElement(ToastNotifications))
        }
        try {
            expect(render(1)).not.toContain("Manager level 4.")
            expect(render(0)).toContain("Manager level 4.")
        } finally {
            Object.assign(useGameStore.getInitialState(), gameInitial)
            Object.assign(toastHoldStore.getInitialState(), holdInitial)
        }
    })

    test("the weekly report holds the toasts from inside its dialog, so it releases whenever the dialog unmounts", () => {
        const src: string = jest.requireActual("node:fs").readFileSync(jest.requireActual("node:path").join(process.cwd(), "components/report/WeekReportModal.tsx"), "utf8")
        const dialog = src.slice(src.indexOf('role="dialog"'))
        expect(dialog).toContain("<HoldToasts />")
        expect(src).toMatch(/function HoldToasts\(\) \{\s*useHoldToasts\(\)/)
    })
})
