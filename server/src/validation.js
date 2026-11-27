export function parsePositiveDecimal(value) {
  if (typeof value !== 'string') return null

  const match = /^(\d+)(?:\.(\d+))?$/.exec(value.trim())
  if (!match) return null

  const integer = match[1].replace(/^0+(?=\d)/, '')
  const fraction = match[2] ?? ''
  if (integer.length > 14 || fraction.length > 10 || !/[1-9]/.test(match[0])) return null

  return fraction ? `${integer}.${fraction}` : integer
}
