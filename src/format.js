// Torrent names and remote messages must never inject terminal control sequences.
export const clean = value => String(value).replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')
export function bytes(value) {
  let n = Math.max(0, value || 0)
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let i = 0
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++ }
  return `${n.toFixed(i ? 1 : 0)} ${units[i]}`
}
export function duration(seconds) {
  if (seconds === null || !Number.isFinite(seconds)) return 'unknown'
  const s = Math.max(0, Math.ceil(seconds))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`
  return `${Math.floor(s / 3600)}h ${Math.floor(s % 3600 / 60)}m`
}
