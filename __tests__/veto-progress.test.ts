/**
 * FIXES-02: a map veto in progress survives a page reload (lib/veto-progress.ts).
 */
import {
    clearVetoProgress, readVetoProgress, restoreVetoProgress, vetoProgressKey, writeVetoProgress, VETO_PROGRESS_STORAGE_KEY, type VetoProgressTurn,
} from '@/lib/veto-progress'

const POOL = ['de_mirage', 'de_inferno', 'de_nuke', 'de_ancient', 'de_anubis', 'de_overpass', 'de_dust2']
const MATCH = { id: 'm1', seed: 42, homeTeamId: 'H', awayTeamId: 'A', format: 'BO3' }
// The BO3 sequence of the veto page for a seven-map pool.
const BO3: VetoProgressTurn[] = [
    { team: 'home', action: 'BAN' }, { team: 'away', action: 'BAN' },
    { team: 'home', action: 'PICK' }, { team: 'away', action: 'SIDE_PICK' },
    { team: 'away', action: 'PICK' }, { team: 'home', action: 'SIDE_PICK' },
    { team: 'home', action: 'BAN' }, { team: 'away', action: 'BAN' },
    { team: 'auto', action: 'DECIDER' }, { team: 'away', action: 'SIDE_PICK' },
]
const key = vetoProgressKey(MATCH, POOL)
const expectFor = { key, sequence: BO3, pool: POOL, teamIds: ['H', 'A'] }

function memoryStore() {
    const m = new Map<string, string>()
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m }
}

describe('FIXES-02: veto progress', () => {
    const history: VetoProgressTurn[] = [
        { team: 'home', action: 'BAN', mapId: 'de_nuke' },
        { team: 'away', action: 'BAN', mapId: 'de_ancient' },
        { team: 'home', action: 'PICK', mapId: 'de_mirage' },
        { team: 'away', action: 'SIDE_PICK', mapId: 'de_mirage' },
    ]

    it('resumes the turns made, with the maps left and the sides chosen', () => {
        const r = restoreVetoProgress({ key, history, sides: { de_mirage: 'A' } }, expectFor)!
        expect(r.history).toEqual(history)
        expect(r.sides).toEqual({ de_mirage: 'A' })
        expect(r.available).toEqual(['de_inferno', 'de_anubis', 'de_overpass', 'de_dust2'])
    })

    it('survives a write and a read through storage (the reload)', () => {
        const store = memoryStore()
        writeVetoProgress({ key, history, sides: { de_mirage: 'A' } }, store)
        const r = restoreVetoProgress(readVetoProgress(store), expectFor)
        expect(r?.history).toHaveLength(4)
        // A finished veto drops it; another veto's clear leaves it.
        clearVetoProgress('other', store)
        expect(store.m.has(VETO_PROGRESS_STORAGE_KEY)).toBe(true)
        clearVetoProgress(key, store)
        expect(readVetoProgress(store)).toBeNull()
    })

    it('never resumes another match, career, format or map pool', () => {
        const stored = { key, history, sides: { de_mirage: 'A' } }
        expect(restoreVetoProgress(stored, { ...expectFor, key: vetoProgressKey({ ...MATCH, id: 'm2' }, POOL) })).toBeNull()
        expect(restoreVetoProgress(stored, { ...expectFor, key: vetoProgressKey({ ...MATCH, seed: 7 }, POOL) })).toBeNull()
        expect(restoreVetoProgress(stored, { ...expectFor, key: vetoProgressKey({ ...MATCH, format: 'BO1' }, POOL) })).toBeNull()
        expect(restoreVetoProgress(stored, { ...expectFor, key: vetoProgressKey(MATCH, POOL.slice(1)) })).toBeNull()
    })

    it('rejects progress that does not fit the veto (start fresh, as before)', () => {
        const bad = (h: unknown, sides: unknown = { de_mirage: 'A' }) => restoreVetoProgress({ key, history: h, sides }, expectFor)
        expect(bad([])).toBeNull()
        expect(bad([{ team: 'away', action: 'BAN', mapId: 'de_nuke' }])).toBeNull() // wrong club for the turn
        expect(bad([{ team: 'home', action: 'BAN', mapId: 'de_vertigo' }])).toBeNull() // not in the pool
        expect(bad([{ team: 'home', action: 'BAN', mapId: 'de_nuke' }, { team: 'away', action: 'BAN', mapId: 'de_nuke' }])).toBeNull() // banned twice
        expect(bad([...history.slice(0, 3), { team: 'away', action: 'SIDE_PICK', mapId: 'de_nuke' }])).toBeNull() // side on another map
        expect(bad(history, {})).toBeNull() // side pick without a side
        expect(bad(history, { de_mirage: 'X' })).toBeNull() // a club not in the match
        expect(bad([...history, ...history, ...history])).toBeNull() // longer than the veto
        expect(restoreVetoProgress(null, expectFor)).toBeNull()
        expect(restoreVetoProgress('junk', expectFor)).toBeNull()
    })

    it('storage that throws never breaks the page', () => {
        const broken = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('full') }, removeItem: () => { throw new Error('denied') } }
        expect(readVetoProgress(broken)).toBeNull()
        expect(() => writeVetoProgress({ key, history, sides: {} }, broken)).not.toThrow()
        expect(() => clearVetoProgress(key, broken)).not.toThrow()
    })
})
