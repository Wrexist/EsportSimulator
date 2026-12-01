/**
 * Club strength in a new career, as the game computes it (team OVR of the
 * starting five), listed in reputation order. Used by the roster update to
 * find ranked clubs that play far below their neighbours in the ranking.
 *
 * Usage: npx tsx scripts/club-strength.ts [out.json]   (default tmp/club-strength.json)
 */
import fs from "node:fs"
import path from "node:path"
import { SnapshotLoader } from "@/data/snapshot-loader"
import { teamOvrMap } from "@/lib/team-ovr"

async function main(): Promise<void> {
    const out = process.argv[2] ?? "tmp/club-strength.json"
    const loader = new SnapshotLoader(path.join(process.cwd(), "public/data/snapshot"))
    const loaded = await loader.loadSnapshot()
    const snapshot = loader.getSnapshot()
    if (!loaded.success || !snapshot) throw new Error(loaded.error ?? "snapshot did not load")
    const world = loader.createCareerFromSnapshot("", snapshot.teams[0].id, 1, 1)
    if (!world) throw new Error("career world could not be built")
    const ovr = teamOvrMap(world.teams, world.players)
    const rows = [...world.teams]
        .sort((a, b) => b.reputation - a.reputation)
        .map(t => ({ id: t.id, name: t.name, reputation: t.reputation, ovr: ovr.get(t.id) ?? 0 }))
    fs.mkdirSync(path.dirname(out), { recursive: true })
    fs.writeFileSync(out, JSON.stringify(rows, null, 2) + "\n")
    console.log(`${rows.length} clubs -> ${out}`)
}

main().catch(err => { console.error(err); process.exit(1) })
