import { describe, expect, it } from 'vitest'
import { asLines, inWords } from '../src/web/lines.ts'

describe('the log on the screen', () => {
  const text = (v: unknown) => asLines(v).map((l) => '  '.repeat(l.depth) + l.text)

  it('shows details as lines, without brackets and quotes', () => {
    expect(text([{ tool: 'search_web', input: { query: 'Hillpeak solar' } }, { tool: 'check_offer', input: { offer: [{ qty: 3, item: 'referral_bonus' }], places: 7, website: null } }]))
      .toEqual(['search web', '  query: Hillpeak solar', 'check offer', '  offer:', '    qty: 3, item: referral bonus', '  places: 7', '  website: –'])
    expect(text({ flags: [], parts: ['Rating 15/15: 5 from 168', 'Call 9000000011'], businessId: 72 })).toEqual(['flags: none', 'parts:', '  Rating 15/15: 5 from 168', '  Call 9000000011', 'business id: 72'])
  })

  it('writes the names of tools as words and leaves links and emails alone', () => {
    expect(inWords('Next: try_segment, check_offer. From https://lake.in/about_us and my_shop@lake.in')).toBe('Next: try segment, check offer. From https://lake.in/about_us and my_shop@lake.in')
  })

  it('writes sources and dates the way people do', () => {
    const names = { tgredco_2023: 'State list 2023', pmsuryaghar: 'PM Surya Ghar vendor list', pmsg_deactivated: 'Deactivated vendors' }
    expect(inWords('Used: tgredco_2023, pmsuryaghar (both), pmsg_deactivated. Saved on 2026-12-28.', names)).toBe('Used: State list 2023, PM Surya Ghar vendor list (both), Deactivated vendors. Saved on 28 Dec 2026.')
    expect(inWords('From pmsuryaghar.gov.in and https://lake.in/2026-12-28/list, phone 0870-2444-646', names)).toBe('From pmsuryaghar.gov.in and https://lake.in/2026-12-28/list, phone 0870-2444-646')
    expect(asLines({ source: 'pmsuryaghar', district: 'Warangal' }, names).map((l) => l.text)).toEqual(['source: PM Surya Ghar vendor list', 'district: Warangal'])
  })

  it('shows the rule of a group as a sentence', () => {
    expect(text({ rule: { all: [{ op: '>=', field: 'installs', value: 50 }, { op: '==', field: 'localAddress', value: true }] } })).toEqual(['rule: at least 50 installations here, and with a local address'])
  })
})
