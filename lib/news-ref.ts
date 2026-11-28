/**
 * A news item's title and body written with translation keys: the save keeps
 * the English text (title, content) next to the keys (titleRef, contentRef),
 * and the feed shows the active language (lib/news-text.ts). Engine safe.
 */
import { tRefEn, type TextRef } from "./i18n"

export function newsText(title: TextRef, content: TextRef): { title: string; content: string; titleRef: TextRef; contentRef: TextRef } {
    return { title: tRefEn(title), content: tRefEn(content), titleRef: title, contentRef: content }
}

/** An inbox event's title and message: English text plus the keys the inbox shows in the active language. */
export function eventText(title: TextRef, message: TextRef): { title: string; message: string; titleRef: TextRef; messageRef: TextRef } {
    return { title: tRefEn(title), message: tRefEn(message), titleRef: title, messageRef: message }
}

/** An event answer's English text and its translation key. */
export function choiceText(ref: TextRef): { text: string; ref: TextRef } {
    return { text: tRefEn(ref), ref }
}

/** SMOKEB-01: a cup run's own cup (Draft Cup or Weekly Challenge) as a translatable value; undefined for any other event. */
export function cupRunRef(tournament: { id: string; name: string } | undefined): TextRef | undefined {
    if (!tournament?.id.startsWith("draft_cup_")) return undefined
    return { key: tournament.name === "Weekly Challenge" ? "wch.title" : "dc.title" }
}

const REGION_ID: Record<string, string> = { Europe: "EUROPE", CIS: "CIS", Americas: "AMERICAS", "Asia-Pacific": "ASIA_PACIFIC" }
/** A stored division name ("Europe Division 2") as a translatable value; anything else as stored. */
export function divisionRef(name: string): TextRef | string {
    const m = /^(Europe|CIS|Americas|Asia-Pacific) Division (\d+)$/.exec(name.trim())
    return m ? { key: "league.divisionName", params: { region: { key: `region.${REGION_ID[m[1]]}` }, level: Number(m[2]) } } : name
}
