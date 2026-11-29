/**
 * Save Manager
 * Phase 5: Fail-safe save system with atomic transactions
 * 
 * GUARANTEES:
 * - No corruption via atomic writes with backup
 * - No duplication via unique IDs and dedup
 * - No undefined state via validation and defaults
 * - Rollback/resume for interrupted week ticks
 */

import {
    GameSave,
    WeekTickState,
    SaveSlotMetadata,
    STORAGE_KEYS,
    CURRENT_SAVE_VERSION,
    validateSaveStructure,
    collectValidationErrors,
    repairSave,
    PlayerPreview,
} from "./save-types"
import { validateSaveSchema } from "./save-schema"
import { parseUntrustedJson } from "../lib/json-safe"

// ===== LOAD/SAVE ERROR CODES =====

/**
 * Discriminator for SaveManager.loadGame failures so the UI can route to the
 * right recovery dialog.
 *
 * - NOT_FOUND: no data at the requested key
 * - CORRUPTED: parse/schema/structure validation failed
 * - INTEGRITY_FAILED: hash mismatch (corruption or partial write)
 * - NEWER_VERSION: save was written by a build with a higher saveVersion
 * - WRITE_FAILED: write-side failure surfaced from saveGame
 * - UNKNOWN: anything else
 */
export type SaveErrorCode =
    | "NOT_FOUND"
    | "CORRUPTED"
    | "INTEGRITY_FAILED"
    | "NEWER_VERSION"
    | "CLOUD_CONFLICT"
    | "WRITE_FAILED"
    | "UNKNOWN"

const TMP_SUFFIX = ".tmp"

/** The disk layer's per-value ceiling (electron/main.js, electron/ipc-policy.js). */
export const SAVE_MAX_BYTES = 32 * 1024 * 1024
/** Warn the player from three quarters of the ceiling. */
export const SAVE_WARN_BYTES = 24 * 1024 * 1024
export const SAVE_TOO_LARGE_MESSAGE = "This career's save is too large to write. Your last save is safe; start a new career or contact support with this save."
/** Cached main-menu summary of each save (see getSaveSlots). */
const SLOT_META_PREFIX = "esports_slotmeta_"
/** How many earlier saves each save remembers by hash (a few weeks of day-step saves). */
const ANCESTOR_DEPTH = 64
export const CLOUD_BEHIND_WARNING = "Steam Cloud did not take this save. Your progress is safe on this PC, but the Cloud copy is older, so another PC would load an earlier week."
export const SAVE_SIZE_WARNING = "This career's save is getting very large. It still saves, but very long careers can reach the save size limit."

/** UTF-8 size of a save text, exact only when it could be near the limits. */
export function saveSizeBytes(text: string): number {
    // Every UTF-16 unit is at most 3 UTF-8 bytes, so short texts skip encoding.
    if (text.length * 3 <= SAVE_WARN_BYTES) return text.length
    return new TextEncoder().encode(text).length
}
// Unreadable primary bytes are moved here before any recovery replaces them.
// Shares the backup prefix so explicit career deletion still removes it.
const CORRUPT_SUFFIX = "_corrupt"
/** Backup copies attemptRecovery tries, newest → oldest, then legacy. */
const RECOVERY_SUFFIXES = ["_1", "_2", "_3", "", "_local", "_cloud"] as const
import { runMigrationLadder } from "./save-migrations"
import { SaveIntegrityManager } from "./save-integrity"
import { FOUNDING_LEGENDS } from "./hall-of-fame-data"
import { evaluatePlayer } from "./player-evaluation"
import { isMajorTournament } from "./official-stats"
import { generateSeed } from "./rng"
import { AsyncStorage, asyncStorage } from "./storage-adapter"
import { steamService } from "./steam-service"
import { perfTrace } from "./perf-trace"
import { LIVE_CHECKPOINT_PREFIX } from "../lib/live-checkpoint-store"
import { debug } from "@/lib/debug-logger"
import { createDefaultTactics } from "./default-tactics"

// ===== SAVE MANAGER =====

export class SaveManager {
    private storage: AsyncStorage
    private integrity: SaveIntegrityManager
    private saveChain: Promise<unknown> = Promise.resolve()
    // Length + full-content hash (not the text) of the primary this manager
    // last wrote and read back. Holding the full serialized save kept a second
    // copy of the career (about 25 MB by week 52) alive all session (L27.A3).
    // `week` is that save's career week, so backups can step once per week.
    private lastVerifiedPrimary: { key: string; length: number; fingerprint: string; week: number } | null = null
    /** Per save key: the hash of the copy this career last loaded or wrote, then its ancestors. */
    private lineage = new Map<string, string[]>()
    /** Saves whose Steam Cloud copy is known to be behind this PC (warned once until an upload succeeds). */
    private cloudBehindWarned = new Set<string>()

    constructor(storage: AsyncStorage = asyncStorage) {
        this.storage = storage
        this.integrity = new SaveIntegrityManager(storage)
    }

    private getWeekTickStateKey(saveId?: string): string {
        return saveId ? `${STORAGE_KEYS.WEEK_TICK_STATE}_${saveId}` : STORAGE_KEYS.WEEK_TICK_STATE
    }

    // Integrity hashing (compute / verify) lives in engine/save-integrity.ts.
    // Routed through `this.integrity` so SaveManager doesn't have to know
    // about WebCrypto fallbacks or v2/v3 signature formats.
    private verifyIntegrityHash(save: Record<string, unknown>): Promise<boolean> {
        return this.integrity.verifyIntegrityHash(save)
    }

    private async parseAndValidateSaveCandidate(
        data: string,
        expectedSaveId: string
    ): Promise<
        | { ok: true; migrated: GameSave; updatedAtMs: number; fromVersion: number }
        | { ok: false; error: SaveErrorCode; message?: string }
    > {
        // Reject obviously-bogus payloads BEFORE handing them to JSON.parse —
        // a hand-crafted multi-GB save would otherwise OOM the renderer
        // during the parse step. 32 MiB is comfortably above the largest
        // realistic save (full career, full bracket history, all logs)
        // and well below anything that could exhaust device memory.
        const MAX_SAVE_BYTES = 32 * 1024 * 1024
        if (typeof data !== "string" || data.length === 0) {
            return { ok: false, error: "CORRUPTED", message: "Save payload is empty" }
        }
        if (data.length > MAX_SAVE_BYTES) {
            return {
                ok: false,
                error: "CORRUPTED",
                message: `Save payload exceeds ${MAX_SAVE_BYTES / 1024 / 1024} MiB (got ${(data.length / 1024 / 1024).toFixed(1)} MiB) — refusing to parse`,
            }
        }

        let parsed: Record<string, unknown>
        try {
            parsed = parseUntrustedJson<Record<string, unknown>>(data)
        } catch {
            return { ok: false, error: "CORRUPTED", message: "Save file is not valid JSON" }
        }

        if (parsed?.saveId && parsed.saveId !== expectedSaveId) {
            return { ok: false, error: "CORRUPTED", message: "Save ID mismatch" }
        }

        // Schema check happens before integrity check so we can detect a
        // forward-version save (a v8 save that arrived in a v6 build) before
        // we waste time hashing it.
        const schema = validateSaveSchema(parsed)
        if (!schema.ok && schema.newerVersion) {
            return {
                ok: false,
                error: "NEWER_VERSION",
                message: schema.issues[0],
            }
        }

        if (!(await this.verifyIntegrityHash(parsed))) {
            return { ok: false, error: "INTEGRITY_FAILED", message: "Save integrity check failed (signature does not match contents)" }
        }

        let migrated: GameSave
        try {
            migrated = this.migrateSave(parsed)
        } catch (err) {
            const fromVersion = typeof parsed.saveVersion === "number" ? parsed.saveVersion : 0
            return {
                ok: false,
                error: "CORRUPTED",
                message: `Save version ${fromVersion} could not be upgraded to version ${CURRENT_SAVE_VERSION}: ${err instanceof Error ? err.message : "migration failed"}`,
            }
        }

        // Re-validate after migration in case migration produced an inconsistent
        // structure (defensive — should not happen, but cheap to check).
        const postSchema = validateSaveSchema(migrated)
        if (!postSchema.ok) {
            return {
                ok: false,
                error: "CORRUPTED",
                message: postSchema.issues[0],
            }
        }

        if (!validateSaveStructure(migrated)) {
            const errors = collectValidationErrors(migrated)
            return { ok: false, error: "CORRUPTED", message: errors[0] || "Structural validation failed" }
        }

        const updatedAtMs = Number.isFinite(new Date(migrated.updatedAt).getTime())
            ? new Date(migrated.updatedAt).getTime()
            : 0

        const fromVersion = typeof parsed.saveVersion === "number" ? parsed.saveVersion : 0
        return { ok: true, migrated, updatedAtMs, fromVersion }
    }

    /**
     * Discard any leftover .tmp staging file for a save key. Called on load
     * to clean up after a crash mid-write.
     */
    private async clearStaleTmp(key: string): Promise<void> {
        const tmpKey = key + TMP_SUFFIX
        const tmp = await this.storage.getItem(tmpKey)
        if (tmp !== null) {
            await this.storage.removeItem(tmpKey)
        }
    }

    /**
     * Replace the primary during recovery without destroying what it held.
     * Differing bytes are copied to <backup>_corrupt first; if that copy
     * fails, the primary is left untouched, so the old bytes survive either way.
     */
    private async replacePrimaryPreserving(key: string, saveId: string, replacement: string): Promise<void> {
        try {
            const current = await this.storage.getItem(key)
            if (current !== null && current !== replacement) {
                await this.storage.setItem(STORAGE_KEYS.BACKUP_PREFIX + saveId + CORRUPT_SUFFIX, current)
            }
            await this.storage.setItem(key, replacement)
        } catch (error) {
            // Primary stays as-is; the next verified save retries the replacement.
            debug.warn("[SaveManager] Could not promote recovered save:", error instanceof Error ? error.message : error)
        }
    }

    // ===== SAVE OPERATIONS =====

    /**
     * Create a new save
     */
    createSave(name: string, initialData: Partial<GameSave>): GameSave {
        const saveId = `save_${Date.now()}_${generateSeed().toString(36)}`
        const now = new Date().toISOString()

        const save: GameSave = {
            // Metadata
            saveVersion: CURRENT_SAVE_VERSION,
            firstSession: initialData.firstSession,
            selectedWeeklyActivity: initialData.selectedWeeklyActivity ?? null,
            customTactics: initialData.customTactics ?? createDefaultTactics(),
            watchlistedPlayerIds: initialData.watchlistedPlayerIds ?? [],
            savedSearches: initialData.savedSearches ?? [],
            delegation: initialData.delegation ?? {},
            ...(initialData.draftCup ? { draftCup: initialData.draftCup } : {}),
            ...(initialData.mapRecords ? { mapRecords: initialData.mapRecords } : {}),
            ...(initialData.mapRotation ? { mapRotation: initialData.mapRotation } : {}),
            ...(initialData.sandbox ? { sandbox: initialData.sandbox } : {}),
            ...(initialData.proCareer ? { proCareer: initialData.proCareer } : {}),
            activeMatchId: initialData.activeMatchId ?? null,
            activeMatchState: initialData.activeMatchState ?? null,
            // A new slot must never inherit another career's worker ownership.
            physicalMatchPreview: null,
            saveId,
            saveName: name,
            createdAt: now,
            updatedAt: now,

            // Game state
            currentWeek: initialData.currentWeek ?? 1,
            currentDay: initialData.currentDay ?? ((initialData.timeMode === "HYBRID_DAILY") ? 0 : 6),
            timeMode: initialData.timeMode ?? "WEEKLY",
            gameStartDate: initialData.gameStartDate ?? now,

            // Manager Career
            playerTeamId: initialData.playerTeamId ?? initialData.teams?.[0]?.id ?? "unknown",
            managerDetails: initialData.managerDetails ?? {
                name: name,
                level: 1,
                xp: 0,
                reputation: 0,
                careerWins: 0,
                careerLosses: 0,
                championships: 0
            },

            // Entities
            teams: initialData.teams ?? [],
            players: initialData.players ?? [],
            contracts: initialData.contracts ?? [],
            tournaments: initialData.tournaments ?? [],
            staff: initialData.staff ?? [],

            // Matches
            scheduledMatches: initialData.scheduledMatches ?? [],
            completedMatches: initialData.completedMatches ?? [],
            scheduledActivities: initialData.scheduledActivities ?? [],

            // Finance
            financeLedger: initialData.financeLedger ?? [],

            // Events
            eventsLog: initialData.eventsLog ?? [],
            acknowledgedEventIds: initialData.acknowledgedEventIds ?? [],

            // Phase 23: Hall of Fame
            hallOfFame: initialData.hallOfFame ?? FOUNDING_LEGENDS,

            // RNG
            lastRngSeed: initialData.lastRngSeed ?? generateSeed(),

            // Transfer History
            transferHistory: initialData.transferHistory ?? [],

            // Legacy/Optional
            legendaryPlayers: initialData.legendaryPlayers ?? [],

            // Transaction
            weekTickState: null,

            // New Phase Fields
            scoutedPlayers: initialData.scoutedPlayers ?? [],
            circuitPoints: initialData.circuitPoints ?? [],
            tournamentQualifications: initialData.tournamentQualifications ?? [],
            newsFeed: initialData.newsFeed ?? [],
            marketStaff: initialData.marketStaff ?? [],

            // Phase 70: Youth Academy
            academyPlayers: initialData.academyPlayers ?? [],
            academyMatchHistory: initialData.academyMatchHistory ?? [],
            academyRoster: initialData.academyRoster ?? { IGL: null, Entry: null, AWPer: null, Support: null, Rifler: null },
            academyTrainingSchedule: initialData.academyTrainingSchedule ?? {},
            academyWeeklyReports: initialData.academyWeeklyReports ?? [],
            academyScoutingMissions: initialData.academyScoutingMissions ?? [],
            academyPendingProspects: initialData.academyPendingProspects ?? []
        }

        return save
    }

    /**
     * Save game to storage with atomic backup
     */
    async saveGame(save: GameSave): Promise<{ success: boolean; error?: string; repairs?: string[]; sizeWarning?: string; cloudWarning?: string }> {
        // Capture at invocation, before another caller mutates its working state.
        const cloneStart = perfTrace.now()
        const snapshot = structuredClone(save)
        perfTrace.step("save.01_clone", cloneStart)
        const operation = this.saveChain.then(() => this.commitSave(snapshot))
        this.saveChain = operation.catch(() => {})
        return operation
    }

    private async commitSave(save: GameSave): Promise<{ success: boolean; error?: string; repairs?: string[]; sizeWarning?: string; cloudWarning?: string }> {
        try {
            // saveGame captured a detached snapshot before joining the write queue.
            let stepStart = perfTrace.now()
            const step = (label: string) => { perfTrace.step(`save.${label}`, stepStart); stepStart = perfTrace.now() }

            // Auto-repair common issues before validation
            const repairs = repairSave(save)
            if (repairs && repairs.length > 0) {
                debug.warn(`[SaveManager] Auto-repaired save: ${repairs.join("; ")}`)
            }

            // Validate after repair
            if (!validateSaveStructure(save)) {
                const errors = collectValidationErrors(save)
                const detail = errors.length > 0 ? errors[0] : "unknown"
                return { success: false, error: `Invalid save: ${detail}` }
            }

            // Update timestamp
            const schema = validateSaveSchema(save)
            if (!schema.ok) return { success: false, error: schema.issues[0] }
            save.updatedAt = new Date().toISOString()
            // Each save names the copies it grew from, so a later load can
            // tell a stale Steam Cloud copy from one played on another PC.
            const parents = this.lineage.get(STORAGE_KEYS.SAVE_PREFIX + save.saveId)
            if (parents) save.ancestorHashes = parents.slice(0, ANCESTOR_DEPTH)
            step("02_repairValidate")
            // The signed payload is also reused for the stored text below, so
            // a commit serializes the save once instead of twice (L27).
            const payload = this.integrity.serializeForIntegrity(save as unknown as Record<string, unknown>)
            save.integrityHash = await this.integrity.computeIntegrityHashFromPayload(payload)
            step("03_integrityHash")

            const key = STORAGE_KEYS.SAVE_PREFIX + save.saveId
            const tmpKey = key + TMP_SUFFIX
            const backupKey = STORAGE_KEYS.BACKUP_PREFIX + save.saveId

            // 1. Rotate backups (keep last 3) before overwriting. The previous
            //    primary becomes backup_1 — equivalent to slot-N.backup.json.
            //    Reads are mutually independent (we're snapshotting the current
            //    state of all three slots) and so are writes (each writes to a
            //    different key). Batch each phase with Promise.all so the
            //    rotation is two RTTs instead of six. If a backup-write fails
            //    the older copy stays in place — no atomicity worse than the
            //    serial version, since primary `key` is still untouched here.
            const [existing, backup1Old, backup2Old] = await Promise.all([
                this.storage.getItem(key),
                this.storage.getItem(backupKey + "_1"),
                this.storage.getItem(backupKey + "_2"),
            ])
            // Length first (free); the full-content hash only when it could match.
            const known = this.lastVerifiedPrimary
            const knownPrimary = !!existing && known?.key === key && known.length === existing.length
                && known.fingerprint === await saveTextFingerprint(existing)
            const previous = existing && !knownPrimary ? await this.parseAndValidateSaveCandidate(existing, save.saveId) : null
            if (previous && !previous.ok && previous.error === "NEWER_VERSION") return { success: false, error: previous.message }
            // Serialised before the backups move: a save too large to write
            // must not rotate the previous primary into the backups either.
            const serialized = serializeSignedSave(save, payload)
            step("05_stringify")
            const sizeBytes = saveSizeBytes(serialized)
            if (sizeBytes > SAVE_MAX_BYTES) {
                // The disk layer refuses values this large; say why instead of "free space".
                return { success: false, error: SAVE_TOO_LARGE_MESSAGE }
            }
            // Backups step once per career week, not per save: day steps and
            // periodic saves inside a week would otherwise cycle all three
            // copies within days and leave no older week to fall back to.
            // The week is read from the primary on disk, so a restart inside
            // a week does not rotate it again. A primary in an older save
            // version always rotates: its original bytes are the copy to keep.
            const primaryWeek = knownPrimary ? known!.week
                : previous?.ok && previous.fromVersion === CURRENT_SAVE_VERSION ? previous.migrated.currentWeek
                : undefined
            if (existing && (knownPrimary || previous?.ok) && primaryWeek === save.currentWeek) {
                // The previous primary is this week's too; overwrite it below.
            } else if (existing && (knownPrimary || previous?.ok)) {
                // Oldest first: partial rotation cannot replace every good backup
                // with a corrupted primary, or overwrite a copy before it is retained.
                if (backup2Old) await this.storage.setItem(backupKey + "_3", backup2Old)
                if (backup1Old) await this.storage.setItem(backupKey + "_2", backup1Old)
                await this.storage.setItem(backupKey + "_1", existing)
            } else if (existing) {
                // An unreadable primary (corrupt, or a failed migration) is
                // kept aside rather than silently overwritten by this save.
                await this.storage.setItem(backupKey + CORRUPT_SUFFIX, existing)
            }
            step("04_rotateBackups")

            // 2. Atomic write: stage to <key>.tmp first. If we crash between
            //    here and step 4, the existing primary is untouched and the
            //    stale .tmp will be discarded by clearStaleTmp() on next load.
            // Hash the new primary while the staging/commit writes are in flight
            // (chunked, so it interleaves with storage I/O). Never rejects.
            const serializedFingerprint = saveTextFingerprint(serialized)
            await this.storage.setItem(tmpKey, serialized)

            // 3. Verify staging succeeded before committing. Concurrent IDB
            //    transactions can delay reads — retry once on mismatch.
            let stagingVerified = false
            for (let vAttempt = 0; vAttempt < 2 && !stagingVerified; vAttempt++) {
                const verification = await this.storage.getItem(tmpKey)
                if (verification === serialized) {
                    stagingVerified = true
                } else if (vAttempt === 0) {
                    await new Promise(r => setTimeout(r, 50))
                    await this.storage.setItem(tmpKey, serialized)
                }
            }
            if (!stagingVerified) {
                await this.storage.removeItem(tmpKey)
                return { success: false, error: "Staging write verification failed" }
            }

            // 4. Commit: copy tmp into primary key, then drop tmp. Underlying
            //    storage (electron-store / IndexedDB) provides atomicity at
            //    the per-key level, so this is effectively a rename.
            await this.storage.setItem(key, serialized)

            let verified = false
            for (let vAttempt = 0; vAttempt < 2 && !verified; vAttempt++) {
                const verification = await this.storage.getItem(key)
                if (verification === serialized) {
                    verified = true
                } else if (vAttempt === 0) {
                    await new Promise(r => setTimeout(r, 50))
                    await this.storage.setItem(key, serialized)
                }
            }
            if (!verified) {
                if (existing) {
                    await this.storage.setItem(key, existing)
                }
                await this.storage.removeItem(tmpKey)
                return { success: false, error: "Commit verification failed" }
            }

            await this.storage.removeItem(tmpKey)
            step("06_writeVerify")

            // 4. Update current save ID
            this.lastVerifiedPrimary = { key, length: serialized.length, fingerprint: await serializedFingerprint, week: save.currentWeek }
            await this.storage.setItem(STORAGE_KEYS.CURRENT_SAVE_ID, save.saveId)

            this.lineage.set(key, [save.integrityHash!, ...(save.ancestorHashes ?? [])].slice(0, ANCESTOR_DEPTH))

            // 5. Upload to Steam Cloud (non-blocking, don't fail save on cloud error)
            let cloudWarning: string | undefined
            try {
                const uploaded = await steamService.uploadSaveToCloud(save.saveId, serialized)
                if (uploaded) this.cloudBehindWarned.delete(save.saveId)
                else if (!this.cloudBehindWarned.has(save.saveId) && (await steamService.listCloudSaveIds()).includes(save.saveId)) {
                    // A Cloud copy exists but refused this one: say so once.
                    this.cloudBehindWarned.add(save.saveId)
                    cloudWarning = CLOUD_BEHIND_WARNING
                }
            } catch (cloudError) {
                debug.warn("[SaveManager] Cloud sync failed (save is still local):", cloudError instanceof Error ? cloudError.message : cloudError)
            }
            step("07_cloud")

            // Save size monitoring: tell the player well before the hard limit.
            const sizeWarning = sizeBytes > SAVE_WARN_BYTES ? SAVE_SIZE_WARNING : undefined
            if (sizeWarning) debug.warn(`[SaveManager] Save is ${(sizeBytes / (1024 * 1024)).toFixed(1)} MB of ${SAVE_MAX_BYTES / (1024 * 1024)} MB`)

            return { success: true, repairs: repairs && repairs.length > 0 ? repairs : undefined, sizeWarning, cloudWarning }
        } catch (error) {
            return {
                success: false,
                error: error instanceof Error ? error.message : "Unknown save error",
            }
        }
    }

    /**
     * Load game from storage.
     *
     * The error code on failure tells callers which dialog to surface:
     *   NEWER_VERSION → "update the game"
     *   CORRUPTED / INTEGRITY_FAILED → "this save appears corrupted, skip or attempt recovery"
     */
    async loadGame(saveId: string, cloudChoice?: "local" | "cloud"): Promise<{
        save: GameSave | null
        error?: string
        errorCode?: SaveErrorCode
        restoredFromBackup?: boolean
        /** Player-facing account of a backup recovery; set with restoredFromBackup. */
        recoveryMessage?: string
    }> {
        try {
            const key = STORAGE_KEYS.SAVE_PREFIX + saveId
            const backupKey = STORAGE_KEYS.BACKUP_PREFIX + saveId
            let restoredFromBackup = false
            let recoveryMessage: string | undefined

            // Discard any stale staging file from an interrupted previous write.
            await this.saveChain
            // Cleanup is optional; a read-only disk must still allow last-good loading.
            try { await this.clearStaleTmp(key) } catch { /* retry cleanup after the next successful save */ }

            // Primary local read and Steam Cloud read are independent — the
            // cloud value is used regardless of whether primary succeeds (for
            // conflict resolution further down). Fire both at once so the
            // happy-path load isn't gated on a 50-500ms Steam IPC RTT.
            const [primaryRead, cloudRead] = await Promise.allSettled([
                this.storage.getItem(key),
                steamService.downloadSaveFromCloud(saveId),
            ])
            if (primaryRead.status === "rejected") throw primaryRead.reason
            let localData = primaryRead.value
            const cloudData: string | null = cloudRead.status === "fulfilled" ? cloudRead.value : null

            // If primary not found, try rotating backups (newest first).
            // Kept sequential — almost always a no-op on the happy path.
            if (!localData) {
                for (const suffix of ["_1", "_2", "_3", "", "_local", "_cloud"]) {
                    const candidate = await this.storage.getItem(backupKey + suffix)
                    if (candidate && (await this.parseAndValidateSaveCandidate(candidate, saveId)).ok) {
                        localData = candidate
                        restoredFromBackup = true
                        recoveryMessage = "The latest save file was missing, so the most recent valid backup was loaded. Progress since that backup is not included."
                        debug.warn(`Loaded from backup${suffix || " (legacy)"} - primary save was missing`)
                        break
                    }
                }
            }

            if (!localData && cloudData) {
                debug.warn("Loaded save from Steam Cloud - local save missing")
                // Validate before promoting any remote bytes into the local primary.
            }

            if (!localData && !cloudData) {
                return { save: null, error: "Save not found", errorCode: "NOT_FOUND" }
            }

            // Parse/validate both candidates in parallel — each is a full
            // JSON.parse + structural check + (for SHA verified saves) an
            // async hash compute, so sequencing them doubled wall time
            // whenever cloud data was present.
            const [localCandidate, cloudCandidate] = await Promise.all([
                this.parseAndValidateSaveCandidate(localData ?? "", saveId),
                cloudData
                    ? this.parseAndValidateSaveCandidate(cloudData, saveId)
                    : Promise.resolve(null),
            ])

            // Never downgrade a future-format primary to an older backup or Cloud copy.
            if (!localCandidate.ok && localCandidate.error === "NEWER_VERSION") {
                return { save: null, error: localCandidate.message, errorCode: "NEWER_VERSION" }
            }

            // Track the strongest signal across attempted candidates so we can
            // surface a precise error if everything fails.
            let bestErrorCode: SaveErrorCode = "CORRUPTED"
            let bestErrorMessage: string | undefined

            const recordError = (
                candidate: { ok: false; error: SaveErrorCode; message?: string }
            ) => {
                // NEWER_VERSION dominates everything — if any candidate is from
                // the future, that's the most actionable signal.
                if (candidate.error === "NEWER_VERSION") {
                    bestErrorCode = "NEWER_VERSION"
                    bestErrorMessage = candidate.message
                    return
                }
                if (bestErrorCode === "NEWER_VERSION") return
                if (candidate.error === "INTEGRITY_FAILED" && bestErrorCode !== "INTEGRITY_FAILED") {
                    bestErrorCode = "INTEGRITY_FAILED"
                    bestErrorMessage = candidate.message
                } else if (!bestErrorMessage) {
                    bestErrorMessage = candidate.message
                }
            }

            if (localCandidate.ok && cloudCandidate?.ok) {
                const comparable = (save: GameSave) => { const { updatedAt, integrityHash, ancestorHashes, ...data } = save; return JSON.stringify(data) }
                // One copy grew from the other (an upload failed, or the
                // other PC was only behind): the newer one wins without asking.
                const grewFrom = (child: GameSave, parent: GameSave) => !!parent.integrityHash && !!child.ancestorHashes?.includes(parent.integrityHash)
                    && child.currentWeek >= parent.currentWeek
                if (!cloudChoice && comparable(localCandidate.migrated) !== comparable(cloudCandidate.migrated)) {
                    if (grewFrom(localCandidate.migrated, cloudCandidate.migrated)) cloudChoice = "local"
                    else if (grewFrom(cloudCandidate.migrated, localCandidate.migrated)) cloudChoice = "cloud"
                }
                if (comparable(localCandidate.migrated) !== comparable(cloudCandidate.migrated) && !cloudChoice) {
                    const describe = (save: GameSave) => `week ${save.currentWeek}, day ${(save.currentDay || 0) + 1} (${save.updatedAt})`
                    return { save: null, errorCode: "CLOUD_CONFLICT", error: `This PC: ${describe(localCandidate.migrated)}. Steam Cloud: ${describe(cloudCandidate.migrated)}. Choose a copy; both will be retained locally before loading.` }
                }
                if (cloudChoice && cloudData && localData) {
                    await this.storage.setItem(backupKey + "_cloud", cloudData)
                    await this.storage.setItem(backupKey + "_local", localData)
                }
            }
            if (cloudChoice === "local" && !localCandidate.ok) return { save: null, errorCode: localCandidate.error, error: "The selected local copy is invalid. No other copy was substituted." }
            if (cloudChoice === "cloud" && !cloudCandidate?.ok) return { save: null, errorCode: cloudCandidate && !cloudCandidate.ok ? cloudCandidate.error : "NOT_FOUND", error: "The selected Cloud copy is unavailable or invalid. No other copy was substituted." }

            let selected: { ok: true; migrated: GameSave; updatedAtMs: number } | null = null
            let selectedSource: "local" | "cloud" = "local"

            if (localCandidate.ok) {
                selected = localCandidate
            } else {
                recordError(localCandidate)
            }

            if (cloudCandidate) {
                if (cloudCandidate.ok) {
                    if (!selected) {
                        selected = cloudCandidate
                        selectedSource = "cloud"
                    } else if (cloudChoice === "cloud" || (cloudChoice !== "local" && this.cloudCandidateSupersedes(cloudCandidate, selected))) {
                        selected = cloudCandidate
                        selectedSource = "cloud"
                    }
                } else {
                    recordError(cloudCandidate)
                }
            }

            // If primary + cloud both failed validation, try backup slots for corruption recovery
            if (!selected) {
                for (const suffix of ["_1", "_2", "_3", "", "_local", "_cloud"]) {
                    const backupData = await this.storage.getItem(backupKey + suffix)
                    if (!backupData) continue
                    const backupCandidate = await this.parseAndValidateSaveCandidate(backupData, saveId)
                    if (backupCandidate.ok) {
                        selected = backupCandidate
                        selectedSource = "local"
                        restoredFromBackup = true
                        recoveryMessage = `The latest save could not be read (${bestErrorMessage || "unreadable"}), so the most recent valid backup was loaded. Progress since that backup is not included. The unreadable copy was kept.`
                        debug.warn(`Restored from backup${suffix || " (legacy)"} - primary save was corrupted`)
                        await this.replacePrimaryPreserving(key, saveId, backupData)
                        break
                    } else {
                        recordError(backupCandidate)
                    }
                }
            }

            if (!selected) {
                return {
                    save: null,
                    error: bestErrorMessage || "Save integrity check failed (file is corrupted or incomplete)",
                    errorCode: bestErrorCode,
                }
            }

            if (selectedSource === "cloud" && cloudData && cloudData !== localData) {
                // Preserve local candidate in backup and promote cloud save as source-of-truth.
                if (localData && localCandidate.ok) {
                    await this.storage.setItem(backupKey, localData)
                    await this.storage.setItem(key, cloudData)
                } else {
                    await this.replacePrimaryPreserving(key, saveId, cloudData)
                }
            } else if (restoredFromBackup && localCandidate.ok && localData) {
                await this.storage.setItem(key, localData)
            }

            this.lineage.set(key, selected.migrated.integrityHash
                ? [selected.migrated.integrityHash, ...(selected.migrated.ancestorHashes ?? [])].slice(0, ANCESTOR_DEPTH)
                : (selected.migrated.ancestorHashes ?? []).slice(0, ANCESTOR_DEPTH))
            return { save: selected.migrated, restoredFromBackup: restoredFromBackup || undefined, recoveryMessage: restoredFromBackup ? recoveryMessage : undefined }
        } catch (error) {
            return {
                save: null,
                error: error instanceof Error ? error.message : "Unknown load error",
                errorCode: "UNKNOWN",
            }
        }
    }

    /**
     * Decide whether a valid cloud save should replace a valid local save
     * during load-time conflict resolution.
     *
     * currentWeek is a monotonic gameplay-progress signal — the week processor
     * only ever advances it (it is never decremented anywhere in the engine).
     * Comparing it FIRST means a stale cloud copy can no longer demote newer
     * local progress purely because it carries a larger wall-clock updatedAt:
     * clock skew between two machines (or a second PC whose clock runs ahead)
     * previously let a save that is older in gameplay terms win and get
     * promoted to primary, silently losing the newer session. Only when both
     * copies sit on the SAME week — the common case of repeated mid-week saves
     * on one machine, where currentWeek and updatedAt move together — do we
     * fall back to the original >1s wall-clock tiebreak.
     */
    private cloudCandidateSupersedes(
        cloud: { migrated: GameSave; updatedAtMs: number },
        local: { migrated: GameSave; updatedAtMs: number }
    ): boolean {
        const cloudWeek = cloud.migrated.currentWeek ?? 0
        const localWeek = local.migrated.currentWeek ?? 0
        if (cloudWeek !== localWeek) return cloudWeek > localWeek
        return cloud.updatedAtMs > local.updatedAtMs + 1000
    }

    /**
     * Explicitly walk all backup slots and the cloud copy for a save, ignoring
     * the (presumed corrupted) primary. Used by the "Attempt Recovery" UI
     * action when the user opts in after a corrupted-load dialog.
     *
     * Promotes the recovered candidate to primary on success.
     */
    async attemptRecovery(saveId: string): Promise<{
        save: GameSave | null
        error?: string
        errorCode?: SaveErrorCode
    }> {
        try {
            const key = STORAGE_KEYS.SAVE_PREFIX + saveId
            const backupKey = STORAGE_KEYS.BACKUP_PREFIX + saveId

            await this.clearStaleTmp(key)

            let bestErrorCode: SaveErrorCode = "NOT_FOUND"
            let bestErrorMessage: string | undefined

            // Backups, newest → oldest, then legacy.
            for (const suffix of RECOVERY_SUFFIXES) {
                const data = await this.storage.getItem(backupKey + suffix)
                if (!data) continue
                const candidate = await this.parseAndValidateSaveCandidate(data, saveId)
                if (candidate.ok) {
                    await this.replacePrimaryPreserving(key, saveId, data)
                    debug.warn(`[SaveManager] Recovered save ${saveId} from backup${suffix || " (legacy)"}`)
                    return { save: candidate.migrated }
                }
                if (candidate.error === "NEWER_VERSION") {
                    bestErrorCode = "NEWER_VERSION"
                    bestErrorMessage = candidate.message
                } else if (bestErrorCode !== "NEWER_VERSION") {
                    bestErrorCode = candidate.error
                    bestErrorMessage = candidate.message
                }
            }

            // Last resort: cloud.
            try {
                const cloud = await steamService.downloadSaveFromCloud(saveId)
                if (cloud) {
                    const candidate = await this.parseAndValidateSaveCandidate(cloud, saveId)
                    if (candidate.ok) {
                        await this.replacePrimaryPreserving(key, saveId, cloud)
                        debug.warn(`[SaveManager] Recovered save ${saveId} from Steam Cloud`)
                        return { save: candidate.migrated }
                    }
                    if (candidate.error === "NEWER_VERSION") {
                        bestErrorCode = "NEWER_VERSION"
                        bestErrorMessage = candidate.message
                    } else if (bestErrorCode !== "NEWER_VERSION") {
                        bestErrorCode = candidate.error
                        bestErrorMessage = candidate.message
                    }
                }
            } catch {
                // Cloud unavailable — already captured the on-disk state above.
            }

            return {
                save: null,
                error: bestErrorMessage || "No recoverable backup or cloud copy was found.",
                errorCode: bestErrorCode,
            }
        } catch (error) {
            return {
                save: null,
                error: error instanceof Error ? error.message : "Unknown recovery error",
                errorCode: "UNKNOWN",
            }
        }
    }

    /**
     * Load current/last played save
     */
    async loadCurrentSave(): Promise<{ save: GameSave | null; error?: string; restoredFromBackup?: boolean }> {
        const currentId = await this.storage.getItem(STORAGE_KEYS.CURRENT_SAVE_ID)
        if (!currentId) {
            return { save: null, error: "No current save" }
        }
        return this.loadGame(currentId)
    }

    /**
     * Delete a save
     */
    async deleteSave(saveId: string): Promise<{ success: boolean }> {
        try {
            await this.storage.removeItem(STORAGE_KEYS.SAVE_PREFIX + saveId)
            // Remove all backup slots (legacy + numbered)
            const backupKey = STORAGE_KEYS.BACKUP_PREFIX + saveId
            await this.storage.removeItem(backupKey)
            await this.storage.removeItem(backupKey + "_1")
            await this.storage.removeItem(backupKey + "_2")
            await this.storage.removeItem(backupKey + "_3")
            await this.storage.removeItem(backupKey + "_local")
            await this.storage.removeItem(backupKey + "_cloud")
            await this.storage.removeItem(backupKey + CORRUPT_SUFFIX)
            // A live-match checkpoint would otherwise outlive its career.
            await this.storage.removeItem(LIVE_CHECKPOINT_PREFIX + saveId)
            this.lineage.delete(STORAGE_KEYS.SAVE_PREFIX + saveId)
            await this.storage.removeItem(SLOT_META_PREFIX + saveId)

            // Clear current if this was it
            const current = await this.storage.getItem(STORAGE_KEYS.CURRENT_SAVE_ID)
            if (current === saveId) {
                await this.storage.removeItem(STORAGE_KEYS.CURRENT_SAVE_ID)
            }

            // Delete from Steam Cloud
            await steamService.deleteCloudFile(`save_${saveId}.json`)

            return { success: true }
        } catch {
            return { success: false }
        }
    }

    /**
     * Delete ALL saves (Nuke)
     */
    async deleteAllSaves(): Promise<{ success: boolean }> {
        try {
            const keys = await this.storage.getAllKeys()
            const saveIds = new Set<string>()
            for (const key of keys) {
                if (key.startsWith(STORAGE_KEYS.SAVE_PREFIX) && !key.endsWith(TMP_SUFFIX)) {
                    saveIds.add(key.slice(STORAGE_KEYS.SAVE_PREFIX.length))
                }
                if (key.startsWith(STORAGE_KEYS.SAVE_PREFIX) ||
                    key.startsWith(SLOT_META_PREFIX) ||
                    key.startsWith(STORAGE_KEYS.BACKUP_PREFIX) ||
                    key.startsWith(LIVE_CHECKPOINT_PREFIX) ||
                    key === STORAGE_KEYS.CURRENT_SAVE_ID ||
                    key.startsWith(STORAGE_KEYS.WEEK_TICK_STATE)) {
                    await this.storage.removeItem(key)
                }
            }
            this.lineage.clear()
            // Steam Cloud copies too, or the menu lists them again as cloud careers.
            for (const id of await steamService.listCloudSaveIds?.() || []) saveIds.add(id)
            for (const id of saveIds) await steamService.deleteCloudFile(`save_${id}.json`)
            return { success: true }
        } catch {
            return { success: false }
        }
    }

    private async readSlotMeta(metaKey: string, stamp: string, slotId: string): Promise<SaveSlotMetadata | null> {
        try {
            const raw = await this.storage.getItem(metaKey)
            if (!raw) return null
            const meta = JSON.parse(raw) as { stamp?: string; slot?: SaveSlotMetadata }
            return meta.stamp === stamp && meta.slot?.slotId === slotId ? meta.slot : null
        } catch {
            return null
        }
    }

    /**
     * Get all save slot metadata
     */
    async getSaveSlots(): Promise<SaveSlotMetadata[]> {
        const slots: SaveSlotMetadata[] = []
        const keys = await this.storage.getAllKeys()
        const keySet = new Set(keys)

        for (const key of keys) {
            if (!key.startsWith(STORAGE_KEYS.SAVE_PREFIX) || key.endsWith(TMP_SUFFIX)) continue

            try {
                const data = await this.storage.getItem(key)
                if (!data) continue
                // The menu summary of a save is cached next to it, keyed by the
                // save's length and tail (which holds its integrity hash), so the
                // menu does not parse and rate every career on each visit.
                const metaKey = SLOT_META_PREFIX + key.slice(STORAGE_KEYS.SAVE_PREFIX.length)
                // "m3": slot summaries gained the career difficulty (audit 17 MODES-17) and the
                // official record, cup round and pro (START-48/57); "m4": a Weekly Challenge run's
                // week and rule (WEEKLY-11, audit 28). Older cached ones are rebuilt once.
                const stamp = `${CURRENT_SAVE_VERSION}:m4:${data.length}:${data.slice(-160)}`
                const cached = await this.readSlotMeta(metaKey, stamp, key)
                if (cached) { slots.push(cached); continue }

                const parsed = parseUntrustedJson<GameSave>(data)

                // Identify Player Team
                let playerTeamId = parsed.playerTeamId
                // Fallback for V2 saves: Check finance ledger for player team ID
                if (!playerTeamId && parsed.financeLedger && parsed.financeLedger.length > 0) {
                    playerTeamId = parsed.financeLedger[0].teamId
                }
                // Between clubs (sacked, folded, or started without a club) the
                // save still points at the last (or a placeholder) club: show no club.
                const betweenClubs = !!parsed.gameOverReason
                const playerTeam = betweenClubs ? undefined : parsed.teams.find(t => t.id === playerTeamId) || parsed.teams[0]

                // Get Preview Players (Rich Data)
                const topPlayerPreviews: PlayerPreview[] = []
                const topPlayerPortraits: string[] = [] // Legacy support

                if (playerTeam && parsed.players) {
                    (playerTeam.rosterIds || []).slice(0, 5).forEach(id => {
                        const p = parsed.players.find(pl => pl.id === id)
                        if (p) {
                            // Legacy
                            if (p.portraitPath) topPlayerPortraits.push(p.portraitPath)

                            // Rich Preview
                            const currentYear = 2025 + Math.floor((parsed.currentWeek || 1) / 52)
                            const eval_ = evaluatePlayer(p, undefined, currentYear, parsed.currentWeek)
                            topPlayerPreviews.push({
                                id: p.id,
                                nickname: p.nickname,
                                nationality: p.nationality || "Unknown",
                                portraitPath: p.portraitPath || "/player_placeholder.webp",
                                ovr: eval_.overallRating
                            })
                        }
                    })
                }

                // Calculate Team Rating using full evaluation engine
                let teamOvr = 0
                if (playerTeam && parsed.players) {
                    const currentYear = 2025 + Math.floor((parsed.currentWeek || 1) / 52)
                    const roster = parsed.players.filter(p => playerTeam.rosterIds.includes(p.id))
                    if (roster.length > 0) {
                        teamOvr = Math.round(roster.reduce((acc, p) => acc + evaluatePlayer(p, undefined, currentYear, parsed.currentWeek).overallRating, 0) / roster.length)
                    }
                }

                // Titles are the club's trophies, as the trophy room counts them.
                // managerDetails.championships only counts S-tier wins, so a
                // club with ten titles showed "Titles 0" here.
                const trophies = playerTeam?.trophies || []
                const majorWins = trophies.filter(t => isMajorTournament(t.tournamentId)).length

                slots.push({
                    slotId: key,
                    saveId: parsed.saveId,
                    saveName: parsed.saveName,
                    currentWeek: parsed.currentWeek,
                    teamName: betweenClubs ? (parsed.gameOverReason === "UNEMPLOYED" ? "Looking for a first club" : "Between clubs") : playerTeam?.name ?? null,
                    ...(betweenClubs ? { betweenClubs: true } : {}),
                    ...(parsed.sandbox ? { sandbox: true } : {}),
                    ...(parsed.proCareer && parsed.proCareer.retiredWeek == null ? { pro: parsed.players?.find((p: { id: string }) => p.id === parsed.proCareer!.playerId)?.nickname ?? "Pro" } : {}),
                    ...(parsed.draftCup ? { draftCup: { difficulty: parsed.draftCup.difficulty, ...(parsed.draftCup.weekly ? { weekly: { key: parsed.draftCup.weekly.key, rule: parsed.draftCup.weekly.rule } } : {}), finish: parsed.draftCup.result?.finish, score: parsed.draftCup.result?.score, ...(parsed.draftCup.result ? {} : { round: draftCupRound(parsed) }) } } : {}),
                    ...(!parsed.draftCup && !parsed.proCareer && !betweenClubs
                        ? playerTeam?.customTeamData?.difficulty ? { difficulty: { kind: "created" as const, id: playerTeam.customTeamData.difficulty } }
                            : parsed.difficulty ? { difficulty: { kind: "club" as const, id: parsed.difficulty } } : {}
                        : {}),
                    teamLogo: playerTeam?.logoPath,
                    teamPreview: playerTeam ? {
                        id: playerTeam.id,
                        name: playerTeam.name,
                        logoPath: playerTeam.logoPath,
                        branding: playerTeam.branding,
                        customTeamData: playerTeam.customTeamData,
                    } : undefined,
                    updatedAt: parsed.updatedAt,
                    isEmpty: false,
                    stats: parsed.managerDetails ? {
                        ...slotRecord(parsed),
                        tournamentsWon: trophies.length,
                        majorWins
                    } : undefined,

                    topPlayerPreviews,
                    topPlayerPortraits,
                    teamOvr,
                    budget: playerTeam?.budget,

                    // NEW: Date/Time Data
                    gameStartDate: parsed.gameStartDate,

                    // NEW: Trophy Data (last 5 trophies)
                    trophies: trophies.slice(-5).map(t => ({
                        tournamentId: t.tournamentId,
                        tournamentName: t.tournamentName,
                        tier: t.tier || "C_TIER",
                        logoPath: t.trophyPath,
                        week: t.week
                    }))
                })
                try { await this.storage.setItem(metaKey, JSON.stringify({ stamp, slot: slots[slots.length - 1] })) }
                catch { /* the cache is optional */ }
            } catch {
                // A corrupt save must stay visible — silently dropping it
                // hides a file that attemptRecovery could still restore.
                // Surface it as a flagged slot instead of skipping it. Its last
                // cached summary (any stamp) still names the club and the save
                // (START-36), so the player can tell which career it is.
                let known: SaveSlotMetadata | undefined
                try {
                    const raw = await this.storage.getItem(SLOT_META_PREFIX + key.slice(STORAGE_KEYS.SAVE_PREFIX.length))
                    const meta = raw ? JSON.parse(raw) as { slot?: SaveSlotMetadata } : undefined
                    if (meta?.slot?.slotId === key) known = meta.slot
                } catch { /* no usable summary */ }
                const corruptId = key.slice(STORAGE_KEYS.SAVE_PREFIX.length)
                // START-58: Recover reads these copies (and Steam Cloud); with none it can only fail.
                const backupKey = STORAGE_KEYS.BACKUP_PREFIX + corruptId
                const hasBackup = RECOVERY_SUFFIXES.some(suffix => keySet.has(backupKey + suffix))
                    || (await steamService.listCloudSaveIds?.() || []).includes(corruptId)
                slots.push({
                    slotId: key,
                    saveId: corruptId || null,
                    saveName: typeof known?.saveName === "string" && known.saveName ? known.saveName : "Corrupted save",
                    currentWeek: null,
                    teamName: typeof known?.teamName === "string" && known.teamName ? known.teamName : null,
                    updatedAt: null,
                    isEmpty: false,
                    isCorrupted: true,
                    ...(hasBackup ? {} : { noBackup: true }),
                })
            }
        }

        const known = new Set(slots.map(slot => slot.saveId))
        for (const id of await steamService.listCloudSaveIds?.() || []) {
            if (!known.has(id)) slots.push({ slotId: `cloud:${id}`, saveId: id, saveName: `Steam Cloud career (${id.slice(-8)})`, currentWeek: null, teamName: null, updatedAt: null, isEmpty: false })
        }
        return slots.sort((a, b) => {
            if (!a.updatedAt) return 1
            if (!b.updatedAt) return -1
            return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
        })
    }

    // ===== ATOMIC WEEK TICK =====

    /**
     * Begin atomic week tick transaction
     */
    async beginWeekTick(save: GameSave): Promise<WeekTickState> {
        const state: WeekTickState = {
            // Track the week being processed after increment in AtomicWeekProcessor.
            weekNumber: save.currentWeek + 1,
            saveId: save.saveId,
            startedAt: new Date().toISOString(),

            trainingComplete: false,
            fatigueRecoveryComplete: false,
            injuryChecksComplete: false,
            financeComplete: false,
            tournamentProcessingComplete: false,
            matchSimulationComplete: false,
            standingsUpdateComplete: false,
            eventGenerationComplete: false,
            worldLogicComplete: false,
            restDayProcessingComplete: false,

            // Filter at the post-increment week (matches what AtomicWeekProcessor
            // actually plays), not save.currentWeek (the pre-increment value).
            // Using the wrong week would silently leave pendingMatchIds empty and
            // any future code that verifies completeness via this field would
            // treat all matches as missing.
            pendingMatchIds: save.scheduledMatches
                .filter(m => m.week === save.currentWeek + 1)
                .map(m => m.id),
            completedMatchIds: [],
            generatedEventIds: [],
        }

        // Persist transaction state
        await this.storage.setItem(this.getWeekTickStateKey(save.saveId), JSON.stringify(state))

        return state
    }

    /**
     * Mark a step as complete in transaction
     */
    async markStepComplete(
        state: WeekTickState,
        step: keyof Omit<WeekTickState, "weekNumber" | "saveId" | "startedAt" | "pendingMatchIds" | "completedMatchIds" | "generatedEventIds" | "errorMessage" | "failedStep">
    ): Promise<void> {
        (state[step] as boolean) = true
        await this.storage.setItem(this.getWeekTickStateKey(state.saveId), JSON.stringify(state))
    }

    /**
     * Record match completion in transaction
     */
    async recordMatchComplete(state: WeekTickState, matchId: string): Promise<void> {
        state.completedMatchIds.push(matchId)
        state.pendingMatchIds = state.pendingMatchIds.filter(id => id !== matchId)
        await this.storage.setItem(this.getWeekTickStateKey(state.saveId), JSON.stringify(state))
    }

    /**
     * Record generated event in transaction
     */
    async recordEventGenerated(state: WeekTickState, eventId: string): Promise<void> {
        state.generatedEventIds.push(eventId)
        await this.storage.setItem(this.getWeekTickStateKey(state.saveId), JSON.stringify(state))
    }

    /**
     * Mark transaction as failed
     */
    async markTransactionFailed(state: WeekTickState, step: string, error: string): Promise<void> {
        state.failedStep = step
        state.errorMessage = error
        await this.storage.setItem(this.getWeekTickStateKey(state.saveId), JSON.stringify(state))
    }

    /**
     * Complete transaction (clear state)
     */
    async completeWeekTick(saveId?: string): Promise<void> {
        await this.storage.removeItem(this.getWeekTickStateKey(saveId))
        // Legacy cleanup for old global key.
        if (saveId) {
            await this.storage.removeItem(STORAGE_KEYS.WEEK_TICK_STATE)
        }
    }

    /**
     * Check for incomplete transaction
     */
    async getIncompleteTransaction(saveId?: string): Promise<WeekTickState | null> {
        const key = this.getWeekTickStateKey(saveId)
        let data = await this.storage.getItem(key)

        // Backward compatibility with legacy global key.
        if (!data && saveId) {
            const legacyData = await this.storage.getItem(STORAGE_KEYS.WEEK_TICK_STATE)
            if (legacyData) {
                try {
                    const legacy = parseUntrustedJson<WeekTickState>(legacyData)
                    if (!legacy.saveId || legacy.saveId === saveId) {
                        legacy.saveId = saveId
                        data = JSON.stringify(legacy)
                        await this.storage.setItem(key, data)
                        await this.storage.removeItem(STORAGE_KEYS.WEEK_TICK_STATE)
                    }
                } catch {
                    // Ignore malformed legacy state.
                }
            }
        }

        if (!data) return null

        try {
            const state = parseUntrustedJson<WeekTickState>(data)
            if (saveId && state.saveId && state.saveId !== saveId) {
                return null
            }
            const requiredFlags: Array<keyof WeekTickState> = [
                "trainingComplete",
                "fatigueRecoveryComplete",
                "injuryChecksComplete",
                "financeComplete",
                "tournamentProcessingComplete",
                "matchSimulationComplete",
                "standingsUpdateComplete",
                "eventGenerationComplete",
                "worldLogicComplete",
                "restDayProcessingComplete"
            ]

            if (!requiredFlags.every(flag => typeof state[flag] === "boolean")) {
                // Incompatible transaction format from older builds; discard resume state.
                await this.completeWeekTick(saveId)
                return null
            }

            // If transaction record exists, always return it for the processor to decide.
            // This preserves resume-after-crash safety for the edge case where all step
            // flags are true but finalization/clear was interrupted.
            return state
        } catch {
            return null
        }
    }

    /**
     * Rollback incomplete transaction
     */
    async rollbackTransaction(saveId: string): Promise<{ success: boolean }> {
        try {
            // Load from backup if available
            const backupKey = STORAGE_KEYS.BACKUP_PREFIX + saveId
            let restored = false
            for (const suffix of ["_1", "_2", "_3", "", "_local", "_cloud"]) {
                const backup = await this.storage.getItem(backupKey + suffix)
                if (backup && (await this.parseAndValidateSaveCandidate(backup, saveId)).ok) {
                    const key = STORAGE_KEYS.SAVE_PREFIX + saveId
                    await this.storage.setItem(key, backup)
                    if (await this.storage.getItem(key) !== backup) return { success: false }
                    restored = true
                    break
                }
            }
            if (!restored) return { success: false }

            // Clear transaction state
            await this.completeWeekTick(saveId)

            return { success: true }
        } catch {
            return { success: false }
        }
    }

    // ===== MIGRATIONS =====

    /**
     * Migrate save to current version. Delegates to the ladder in
     * engine/save-migrations.ts (extracted in Phase H1).
     */
    migrateSave(save: unknown): GameSave {
        return runMigrationLadder(save)
    }

    // ===== UTILITIES =====

    /**
     * Export save as JSON string (for backup/sharing)
     */
    exportSave(save: GameSave): string {
        return JSON.stringify(save, null, 2)
    }

    /**
     * Import save from JSON string. `errorCode` tells the screen what went
     * wrong without showing schema text (START-30): NEWER_VERSION for a save
     * from a newer build, INVALID for anything that is not a usable save.
     */
    importSave(json: string): { save: GameSave | null; error?: string; errorCode?: "NEWER_VERSION" | "INVALID"; source?: { saveId: string; updatedAt: string } } {
        try {
            const parsed = parseUntrustedJson<Record<string, unknown>>(json)

            // Reject a save written by a newer build before migrating: the
            // migration ladder only runs forward, so a future-version payload
            // would otherwise pass straight through untouched and corrupt state.
            const schema = validateSaveSchema(parsed)
            if (!schema.ok && schema.newerVersion) {
                return { save: null, error: schema.issues[0] || "Save is from a newer game version", errorCode: "NEWER_VERSION" }
            }

            const migrated = this.migrateSave(parsed)

            // Apply the same schema + structure gates loadGame uses, so an
            // imported save is not the least-validated entry point into the
            // game state.
            const postSchema = validateSaveSchema(migrated)
            if (!postSchema.ok) {
                return { save: null, error: postSchema.issues[0] || "Invalid save schema", errorCode: "INVALID" }
            }
            if (!validateSaveStructure(migrated)) {
                return { save: null, error: "Invalid save structure", errorCode: "INVALID" }
            }

            // A new id avoids conflicts with the original. START-59: it is
            // derived from the original id and save time, so the same file
            // imported twice maps to the same career (isDuplicateImport).
            const source = { saveId: String(parsed.saveId ?? ""), updatedAt: String(parsed.updatedAt ?? "") }
            migrated.saveId = source.saveId && source.updatedAt
                ? `imported_${fnv1a64Utf16(`${source.saveId}|${source.updatedAt}`)}`
                : `imported_${Date.now()}_${generateSeed().toString(36)}`
            delete migrated.integrityHash

            return { save: migrated, source }
        } catch (error) {
            return {
                save: null,
                error: error instanceof Error ? error.message : "Invalid JSON",
                errorCode: "INVALID",
            }
        }
    }

    /**
     * START-59: the imported career is already on this device: imported
     * before (same derived id), or the original save unchanged since export.
     */
    async isDuplicateImport(save: GameSave, source?: { saveId: string; updatedAt: string }): Promise<boolean> {
        if (await this.storage.getItem(STORAGE_KEYS.SAVE_PREFIX + save.saveId)) return true
        if (!source?.saveId || !source.updatedAt) return false
        const original = (await this.getSaveSlots()).find(slot => slot.saveId === source.saveId)
        return !!original && original.updatedAt === source.updatedAt
    }

    /**
     * Check storage quota
     */
    async getStorageInfo(): Promise<{ used: number; available: string; saveCount: number }> {
        let used = 0
        let saveCount = 0

        const keys = await this.storage.getAllKeys()

        for (const key of keys) {
            const value = await this.storage.getItem(key)
            if (value) {
                used += key.length + value.length
                if (key.startsWith(STORAGE_KEYS.SAVE_PREFIX)) {
                    saveCount++
                }
            }
        }

        // IndexedDB doesn't have a strict limited quota like localStorage, but we can return text
        return { used, available: "Unlimited (Disk Based)", saveCount }
    }
}

/**
 * Full-content identity of a stored save text, used only to recognise the
 * primary this manager itself wrote and verified, so the next save can rotate
 * it into the backups without re-parsing it (L27), without keeping the whole
 * string alive between saves (L27.A3). Every character is hashed; nothing is
 * sampled, so any change, including a single character, forces validation.
 *
 * SHA-256 (WebCrypto: browser, worker, Node 22/jest) over the raw UTF-16 code
 * units, in 1 Mi-unit chunks whose digests are then hashed together with the
 * length. Code units (not UTF-8) make every string, including lone
 * surrogates, hash exactly, and skip a slow UTF-8 transcode of two-byte save
 * text. Chunking keeps each main-thread slice to a few ms (the digest itself
 * runs off-thread in browsers). The value never leaves this process, so the
 * platform byte order of Uint16Array does not matter.
 * Runtimes without WebCrypto use a full-length 64-bit FNV-1a over every code
 * unit. The exact length is part of the result; callers compare it first.
 */
export async function saveTextFingerprint(text: string): Promise<string> {
    const subtle = typeof globalThis.crypto !== "undefined" ? globalThis.crypto.subtle : undefined
    if (subtle) {
        try {
            const CHUNK = 1 << 20
            const n = text.length
            const chunkCount = Math.max(1, Math.ceil(n / CHUNK))
            const digests = new Uint8Array(32 * chunkCount)
            for (let c = 0; c < chunkCount; c++) {
                const start = c * CHUNK
                const end = Math.min(n, start + CHUNK)
                const units = new Uint16Array(end - start)
                for (let i = start; i < end; i++) units[i - start] = text.charCodeAt(i)
                digests.set(new Uint8Array(await subtle.digest("SHA-256", units)), 32 * c)
            }
            const root = new Uint8Array(await subtle.digest("SHA-256", digests))
            let hex = ""
            for (const byte of root) hex += byte.toString(16).padStart(2, "0")
            return `${n}:sha256u16:${hex}`
        } catch {
            // Full-length fallback below.
        }
    }
    return `${text.length}:fnv64:${fnv1a64Utf16(text)}`
}

/** FNV-1a (64-bit, as two 32-bit halves) over every UTF-16 code unit. */
export function fnv1a64Utf16(text: string): string {
    // 64-bit offset basis 0xcbf29ce484222325, prime 0x100000001b3 (= 2^40 + 0x1b3).
    // Each code unit is fed as two bytes (low, high). (hi:lo) * prime mod 2^64 is
    // hi' = hi*0x1b3 + carry(lo*0x1b3) + (lo << 8), lo' = low 32 bits of lo*0x1b3.
    let hi = 0xcbf29ce4 | 0
    let lo = 0x84222325 | 0
    const n = text.length
    for (let i = 0; i < 2 * n; i++) {
        const c = text.charCodeAt(i >> 1)
        lo ^= (i & 1) === 0 ? c & 0xff : c >>> 8
        const loLo = (lo & 0xffff) * 0x1b3
        const loHi = (lo >>> 16) * 0x1b3 + (loLo >>> 16)
        hi = (Math.imul(hi, 0x1b3) + Math.floor(loHi / 0x10000) + (lo << 8)) | 0
        lo = ((loHi & 0xffff) << 16) | (loLo & 0xffff)
    }
    return (hi >>> 0).toString(16).padStart(8, "0") + (lo >>> 0).toString(16).padStart(8, "0")
}

/**
 * `JSON.stringify(save)` for a save whose `integrityHash` was just set from
 * `payload` (= JSON.stringify of the save without that key). When
 * `integrityHash` is the last own key, the full text is the payload with the
 * signature appended, so the multi-MB save is not serialized a second time.
 * Any other key order falls back to JSON.stringify. Output is identical.
 */
export function serializeSignedSave(save: { integrityHash?: unknown }, payload: string): string {
    const keys = Object.keys(save)
    if (keys[keys.length - 1] === "integrityHash" && typeof save.integrityHash === "string" && payload.length > 2 && payload.endsWith("}")) {
        return `${payload.slice(0, -1)},"integrityHash":${JSON.stringify(save.integrityHash)}}`
    }
    return JSON.stringify(save)
}

export const saveManager = new SaveManager()

/**
 * START-48: the save summary's W–L uses official matches only, like Home and
 * the Career page: the manager's club spells, or (before the first official
 * result opens a spell) the managed club's non-friendly results.
 */
export function slotRecord(save: Pick<GameSave, "managerDetails" | "completedMatches" | "playerTeamId">): { wins: number; losses: number } {
    const stints = save.managerDetails?.stints ?? []
    if (stints.length > 0) return stints.reduce((sum, s) => ({ wins: sum.wins + s.wins, losses: sum.losses + s.losses }), { wins: 0, losses: 0 })
    const teamId = save.playerTeamId
    const games = (save.completedMatches ?? []).filter(m => !m.isScrim && m.result && (m.homeTeamId === teamId || m.awayTeamId === teamId))
    const wins = games.filter(m => m.result!.winnerId === teamId).length
    return { wins, losses: games.length - wins }
}

/** START-57: the round a running Draft Cup is in: quarter-final, then one round per series won. */
export function draftCupRound(save: Pick<GameSave, "tournaments" | "draftCup">): "quarter" | "semi" | "final" {
    const cup = save.draftCup
    const bracket = cup ? save.tournaments?.find(t => t.id === cup.tournamentId)?.playoffBracket ?? [] : []
    const won = bracket.filter(m => m.isCompleted && m.winnerId === cup!.teamId).length
    return (["quarter", "semi", "final"] as const)[Math.min(won, 2)]
}
