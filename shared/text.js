// Vietnamese instruction text and number formatting for OSRM maneuvers

const DIR = {
  left: 'Rẽ trái',
  right: 'Rẽ phải',
  'slight left': 'Chếch trái',
  'slight right': 'Chếch phải',
  'sharp left': 'Quẹo gắt trái',
  'sharp right': 'Quẹo gắt phải',
  uturn: 'Quay đầu',
  straight: 'Đi thẳng',
}

export function instruction(step) {
  if (!step) return ''
  const { type, modifier, exit, name, text: given } = step
  if (given && type !== 'arrive' && type !== 'waypoint') return given
  const dir = DIR[modifier] || 'Đi tiếp'
  let text
  switch (type) {
    case 'arrive':
      return 'Đến nơi'
    case 'waypoint':
      return name ? `Qua điểm dừng: ${name}` : 'Qua điểm dừng'
    case 'roundabout':
    case 'rotary':
      text = exit ? `Vòng xuyến, lối ra thứ ${exit}` : 'Vào vòng xuyến'
      break
    case 'roundabout turn':
      text = `Vòng xuyến, ${dir.toLowerCase()}`
      break
    case 'exit roundabout':
      text = 'Ra khỏi vòng xuyến'
      break
    case 'ferry':
      text = 'Lên phà'
      break
    case 'fork':
      text = modifier && modifier.includes('left') ? 'Giữ bên trái' : modifier && modifier.includes('right') ? 'Giữ bên phải' : 'Đi thẳng'
      break
    case 'merge':
      text = 'Nhập làn'
      break
    case 'on ramp':
      text = `${dir}, lên đường nhánh`
      break
    case 'off ramp':
      text = `${dir}, ra đường nhánh`
      break
    case 'end of road':
      text = `Cuối đường, ${dir.toLowerCase()}`
      break
    case 'new name':
    case 'continue':
      text = modifier === 'straight' || !modifier ? 'Đi tiếp' : dir
      break
    default:
      text = dir
  }
  return name ? `${text} vào ${name}` : text
}

export function formatDistance(m) {
  if (m >= 10000) return `${Math.round(m / 1000)} km`
  if (m >= 1000) return `${(m / 1000).toFixed(1)} km`
  if (m >= 100) return `${Math.round(m / 10) * 10} m`
  return `${Math.max(0, Math.round(m / 5) * 5)} m`
}

export function formatDuration(sec) {
  const min = Math.round(sec / 60)
  if (min < 60) return `${min} phút`
  return `${Math.floor(min / 60)}g${String(min % 60).padStart(2, '0')}p`
}

export function formatClock(date) {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

const COMPASS = ['Bắc', 'Đông Bắc', 'Đông', 'Đông Nam', 'Nam', 'Tây Nam', 'Tây', 'Tây Bắc']

export function compassName(bearingDeg) {
  return COMPASS[Math.round((((bearingDeg % 360) + 360) % 360) / 45) % 8]
}
