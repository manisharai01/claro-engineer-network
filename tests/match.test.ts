import { describe, expect, it } from 'vitest'
import { cleanEmail, cleanPhone, findMatch, isPlaceholder, isWeakName, looksLikePersonName, nameKey, similarity, websiteFromEmail, type Known } from '../src/core/match.ts'

const known = (id: number, name: string, over: Partial<Known> = {}): Known => ({ id, name, phones: [], emails: [], home: 'WARANGAL', pin: null, ...over })
const found = (name: string, over: Partial<Known> = {}) => ({ name, phones: [], emails: [], home: 'WARANGAL', pin: null, ...over })

describe('matching records', () => {
  it('reads the same name through spaces, M/S and legal words', () => {
    expect(nameKey('M/s Lotusbay Solar Solutions')).toBe(nameKey('LOTUS BAY SOLAR SOLUTIONS'))
    expect(nameKey('Hillpeak Energy Systems Pvt. Ltd.')).toBe(nameKey('HILLPEAK ENERGY SYSTEMS PRIVATE LIMITED'))
  })

  it('merges on a shared phone when the names are close', () => {
    expect(findMatch([known(1, 'Hillpeak Energy Pvt Ltd', { phones: ['9000000001'] })], found('HILLPEAK ENERGYS', { phones: ['9000000001'] })))
      .toEqual({ id: 1, by: 'phone' })
  })

  it('does not merge two different businesses that share a phone, it reports them', () => {
    const r = findMatch([known(1, 'Hillpeak Energy', { phones: ['9000000001'] })], found('Riverside Motors', { phones: ['9000000001'] }))
    expect(r).toMatchObject({ id: null, sharesContactWith: [1] })
  })

  it('"O N Traders" is not found inside "Moon Traders"', () => {
    expect(findMatch([known(1, 'MOON TRADERS')], found('O N TRADERS'))).toMatchObject({ id: null })
  })

  it('knows which names say too little', () => {
    expect(isWeakName('O N TRADERS')).toBe(true)
    expect(isWeakName('QK Enterprises')).toBe(true)
    expect(isWeakName('Hillpeak Energies')).toBe(false)
    expect(isWeakName('QQQ Solar Systems')).toBe(false)
  })

  it('never merges a common name on the name alone, only with the same phone', () => {
    const qk = known(1, 'QK ENTERPRISES', { phones: ['9000000001'] })
    expect(findMatch([qk], found('Q K Enterprises'))).toMatchObject({ id: null, looksLike: [1] })
    expect(findMatch([qk], found('Q K Enterprises', { phones: ['9000000001'] }))).toEqual({ id: 1, by: 'phone' })
  })

  it('the same name in another district is not merged, but two names for one place are', () => {
    const a = known(1, 'LOTUS BAY SOLAR', { home: 'HANUMAKONDA', pin: '506001' })
    expect(findMatch([a], found('Lotus Bay Solar', { home: 'WARANGAL', pin: '506002' }))).toEqual({ id: 1, by: 'name' })
    expect(findMatch([a], found('Lotus Bay Solar', { home: 'NIZAMABAD', pin: '503001' }))).toMatchObject({ id: null, looksLike: [1] })
    expect(findMatch([a], found('Lotus Bay Solar', { home: null }))).toEqual({ id: 1, by: 'name' })
  })

  it('keeps "Green Leaf Energy" and "Green Leaf Energys" apart and asks for a second look', () => {
    expect(findMatch([known(1, 'GREEN LEAF SOLAR ENERGY')], found('M/S GREEN LEAF SOLAR ENERGYS'))).toMatchObject({ id: null, looksLike: [1] })
    expect(findMatch([known(1, 'Lakeview Corporation LLP')], found('LAKEVIEW COPORATION LLP'))).toMatchObject({ id: null, looksLike: [1] })
    expect(findMatch([known(1, 'NEW SOLAR ENERGY')], found('NEW SOLAR ENERGYS'))).toMatchObject({ id: null, looksLike: [1] })
  })
  it('does not suspect two firms that only share the common words', () => {
    for (const [a, b] of [['QK ENTERPRISES', 'ZK ENTERPRISES'], ['Q X R ENTERPRISES', 'Z R ENTERPRISES'], ['QKX Electricals', 'QRX Electricals']]) expect(findMatch([known(1, a!)], found(b!)), `${a} and ${b}`).toMatchObject({ id: null, looksLike: [] })
    expect(similarity('Lotus Energies', 'Lotus Irrigations')).toBeLessThan(0.88)
  })

  it('cleans phones and drops what is not a phone', () => {
    expect(cleanPhone('+91 90000 00001')).toBe('9000000001')
    expect(cleanPhone('09000000001')).toBe('9000000001')
    expect(cleanPhone('0870-2000001')).toBe('8702000001')
    expect(cleanPhone('506002')).toBeNull()
    expect(cleanPhone('9999999999')).toBeNull()
    expect(cleanPhone('+9000000001')).toBe('9000000001')
    expect(cleanPhone('+47 333 78 901')).toBeNull()
    expect(cleanPhone('+4733378901')).toBeNull()
  })

  it('reads masked emails and finds the company website from them', () => {
    expect(cleanEmail('info[at]hillpeak[dot]in')).toBe('info@hillpeak.in')
    expect(cleanEmail('not an email')).toBeNull()
  })

  it('knows the contacts that website templates come with', () => {
    expect(['9876543210', 'someone@example.com', 'info@yourdomain.co.in'].filter(isPlaceholder)).toHaveLength(3)
    expect(['9000000001', 'info@hillpeak.in', 'sales@example-solar.in'].filter(isPlaceholder)).toEqual([])
    expect(websiteFromEmail('info@hillpeak.in')).toBe('hillpeak.in')
    expect(websiteFromEmail('someone@gmail.com')).toBeNull()
  })

  it('leaves out rows that are only a person\'s name', () => {
    expect(looksLikePersonName('KUMARASWAMY TESTREDDY')).toBe(true)
    expect(looksLikePersonName('HILLPEAK SOLAR')).toBe(false)
    expect(looksLikePersonName('LOTUS CONSTRUCTIONS')).toBe(false)
  })
})
