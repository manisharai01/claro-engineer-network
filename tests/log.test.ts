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
})
