interface SettingsIconProps {
  size?: number
  active?: boolean
}

export function ComputerSettingsIcon({ size = 16, active }: SettingsIconProps) {
  return <svg aria-hidden="true" focusable="false" width={size} height={size} viewBox="0 0 16 16" fill="none"
    stroke="currentColor" strokeWidth={active ? 1.5 : 1.25} strokeLinecap="round" strokeLinejoin="round">
    <rect x="1.75" y="2.5" width="12.5" height="8.75" rx="1.5" />
    <path d="M8 11.25v2.25m-3 0h6" />
  </svg>
}

export function BrowserSettingsIcon({ size = 16, active }: SettingsIconProps) {
  return <svg aria-hidden="true" focusable="false" width={size} height={size} viewBox="0 0 16 16" fill="none"
    stroke="currentColor" strokeWidth={active ? 1.5 : 1.25} strokeLinecap="round" strokeLinejoin="round">
    <rect x="1.75" y="2.5" width="12.5" height="11" rx="1.5" />
    <path d="M1.75 6.25h12.5M4.5 4.4h.15m2.2 0h.15" />
  </svg>
}
