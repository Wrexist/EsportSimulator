"use client"

import { useEffect } from "react"
import { create } from "zustand"

/**
 * Screens that cover the toast corner and hold the toasts while they are on
 * screen (the weekly report, SMOKEA-03). A count, released when the holding
 * component unmounts, so closing by button, Escape, a link or navigation, and
 * a reload (nothing mounted, nothing held) all let the toasts through. Held
 * toasts are not dropped: they show, with their full time, once released.
 */
const useToastHolds = create<{ holds: number }>(() => ({ holds: 0 }))

/** Hold the toasts; returns the release (calling it twice releases once). */
export function holdToasts(): () => void {
    useToastHolds.setState(s => ({ holds: s.holds + 1 }))
    let released = false
    return () => {
        if (released) return
        released = true
        useToastHolds.setState(s => ({ holds: Math.max(0, s.holds - 1) }))
    }
}

/** Hold the toasts while the calling component is mounted. */
export function useHoldToasts(): void {
    useEffect(() => holdToasts(), [])
}

/** True while something on screen holds the toasts. */
export function useToastsHeld(): boolean {
    return useToastHolds(s => s.holds > 0)
}

/** The same, outside React (tests, logging). */
export function toastsHeld(): boolean {
    return useToastHolds.getState().holds > 0
}

/** The store, for server-render tests (they read its initial state). */
export const toastHoldStore = useToastHolds
