'use client'

import type { ModePreference as Mode } from '@/themes/mode'
import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { readUserModePreference, writeUserModePreference } from '@/themes/mode'

interface DeviceContextProps {
  isMobile: boolean
  mode: Mode
  isDark: boolean
  setMode: (mode: Mode) => void
}

const DeviceContext = createContext<DeviceContextProps>({
  isMobile: false,
  mode: 'system',
  isDark: false,
  setMode: () => {},
})

export const DeviceProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [isMobile, setIsMobile] = useState(false)
  const [isDark, setIsDark] = useState(false)
  const [mode, setModeState] = useState<Mode>('system')

  useEffect(() => {
    if (typeof window === 'undefined')
      return
    const mql = window.matchMedia('(max-width: 768px)')
    setIsMobile(mql.matches)
    const handleChange = (event: MediaQueryListEvent) => setIsMobile(event.matches)
    mql.addEventListener('change', handleChange)
    return () => mql.removeEventListener('change', handleChange)
  }, [])

  const applyMode = useCallback((next: Mode) => {
    const dark = next === 'dark' || (next === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
    const root = document.documentElement
    root.classList.toggle('dark', dark)
    root.style.colorScheme = dark ? 'dark' : 'light'
    setIsDark(dark)
    setModeState(next)
  }, [])

  useLayoutEffect(() => {
    applyMode(readUserModePreference())
  }, [applyMode])

  useEffect(() => {
    if (mode !== 'system')
      return
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const handleChange = () => applyMode('system')
    media.addEventListener('change', handleChange)
    return () => media.removeEventListener('change', handleChange)
  }, [applyMode, mode])

  const setMode = useCallback((next: Mode) => {
    writeUserModePreference(next)
    applyMode(next)
  }, [applyMode])

  const value = useMemo(
    () => ({ isMobile, isDark, mode, setMode }),
    [isMobile, isDark, mode, setMode],
  )

  return (
    <DeviceContext.Provider value={value}>
      {children}
    </DeviceContext.Provider>
  )
}

export const useDevice = () => useContext(DeviceContext)
