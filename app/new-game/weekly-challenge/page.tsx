"use client"

/** Weekly Challenge: this week's Draft Cup, the same start for everyone (engine/weekly-challenge.ts). */

import dynamic from "next/dynamic"

/**
 * WEEKLY-01 (audit 28): rendered in the browser only. The page is prerendered
 * at build time, so server HTML would carry the build week's challenge (rule,
 * dates) and every later week would fail to hydrate (React #418). The week
 * comes from the player's clock, so the screen is never rendered on the server.
 */
const DraftCupScreen = dynamic(() => import("@/components/draft-cup/DraftCupScreen").then(m => m.DraftCupScreen), {
    ssr: false,
    loading: () => <div className="min-h-dvh bg-ink" aria-busy="true" />,
})

export default function WeeklyChallengePage() {
    return <DraftCupScreen weekly />
}
