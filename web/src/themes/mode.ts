export type ModePreference = 'light' | 'dark' | 'system'

export function readUserModePreference(): ModePreference {
  try {
    const mode = localStorage.getItem('theme')
    if (mode === 'light' || mode === 'dark')
      return mode
  }
  catch {}
  return 'system'
}

export function writeUserModePreference(mode: ModePreference) {
  try {
    if (mode === 'system')
      localStorage.removeItem('theme')
    else
      localStorage.setItem('theme', mode)
  }
  catch {
    // 存储不可用时仍允许本页切换。
  }
}
