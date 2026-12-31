const icons = {
  logo: <><path d="m12 2 9 5v10l-9 5-9-5V7z"/><path d="m3 7 9 5 9-5M12 12v10M7.5 4.5l9 5"/></>,
  dashboard: <><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></>,
  chart: <><path d="M3 3v17h18M8 16v-4m5 4V8m5 8V5"/></>,
  bell: <><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0"/></>,
  folder: <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4l3 3h9a2 2 0 0 1 2 2z"/>,
  people: <><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/><circle cx="9" cy="7" r="4"/></>,
  search: <><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></>,
  plus: <path d="M12 5v14M5 12h14"/>,
  down: <path d="m6 9 6 6 6-6"/>,
  right: <path d="m9 6 6 6-6 6"/>,
  left: <path d="m15 6-6 6 6 6"/>,
  clock: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>,
  check: <><circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/></>,
  alert: <><path d="M10.3 4.1 2.7 18a1.7 1.7 0 0 0 1.5 2.5h15.6a1.7 1.7 0 0 0 1.5-2.5L13.7 4.1a2 2 0 0 0-3.4 0ZM12 9v4m0 3h.01"/></>,
  tasks: <><rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V2h6v2M9 10h6m-6 4h6m-6 4h4"/></>,
  bot: <><rect x="5" y="7" width="14" height="13" rx="3"/><path d="M12 3v4m-9 5v4m18-4v4m-12-3h.01m6 0h.01m-5 4h4"/></>,
  mic: <><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v1a7 7 0 0 0 14 0v-1m-7 8v4m-4 0h8"/></>,
  calendar: <><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18m-13 4h2m4 0h2m-8 3h2"/></>,
  settings: <><path d="M4 7h16M4 12h16M4 17h16"/><circle cx="8" cy="7" r="2" fill="var(--icon-fill, white)"/><circle cx="15" cy="12" r="2" fill="var(--icon-fill, white)"/><circle cx="10" cy="17" r="2" fill="var(--icon-fill, white)"/></>,
  arrow: <path d="M4 12h15m-6-6 6 6-6 6"/>,
  external: <><path d="M13 5h6v6m0-6-8 8M19 13v6H5V5h6"/></>,
  close: <path d="m6 6 12 12M18 6 6 18"/>,
  refresh: <><path d="M20 11a8 8 0 1 0-2.4 6M20 4v7h-7"/></>,
  help: <><circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 1 1 4.4 2.6C12.4 12.2 12 13 12 14m0 3h.01"/></>,
  activity: <path d="M2 12h5l3-8 4 16 3-8h5"/>,
  download: <><path d="M12 3v12m-5-5 5 5 5-5m3 6v4H4v-4"/></>,
  upload: <><path d="M12 16V4m-5 5 5-5 5 5m3 7v4H4v-4"/></>,
  edit: <><path d="m15 5 4 4M5 19l4-.8L20 7l-4-4L5 14z"/></>,
  file: <><path d="M6 3h8l4 4v14H6zM14 3v5h4m-9 4h6m-6 4h6"/></>,
  menu: <path d="M4 6h16M4 12h16M4 18h16"/>,
} as const;

export type IconName = keyof typeof icons;

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{icons[name]}</svg>;
}
