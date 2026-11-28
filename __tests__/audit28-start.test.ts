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
