import { describe, expect, it } from 'vitest'
import { amountsIn, lintMessage } from '../src/core/lint.ts'
import type { OfferLine } from '../src/shared/types.ts'

const offer: OfferLine[] = [{ item: 'joining_kit', qty: 1 }, { item: 'referral_bonus', qty: 2 }]
const good = 'Hello {name}, Claro Energy is building a solar installer network near you. Members get a joining kit and ₹200 for each engineer they refer, up to 2. Details: {link} Reply STOP to opt out.'
const en = (text: string) => lintMessage({ text, lang: 'en', kind: 'first', offer })

describe('message checks', () => {
  it('lets an honest message through', () => expect(en(good)).toEqual([]))

  it.each([
    ['no way to opt out', good.replace('Reply STOP to opt out.', ''), 'opt out'],
    ['no link', good.replace('{link}', ''), '{link}'],
    ['no sender', good.replace('Claro Energy', 'We'), 'who is writing'],
    ['fake urgency', good + ' Hurry, only today!', 'urgency'],
    ['fake urgency with places', good + ' Only 3 places left.', 'urgency'],
    ['fake urgency with speed', good + ' Join fast, the offer ends on Friday.', 'urgency'],
    ['promised income', good + ' Earn ₹200 per day.', 'income'],
    ['a bonus that comes every month', good + ' You get monthly bonuses.', 'income'],
    ['guaranteed work', good + ' Guaranteed jobs.', 'income'],
    ['false link to the government', good + ' We are government approved.', 'government'],
    ['an amount that is not in the offer', good.replace('₹200', '₹500'), '₹500'],
    ['what the kit costs us, as if it were money for them', good.replace('a joining kit', 'a joining kit worth ₹350'), '₹350 is not money'],
    ['an item that is not in the offer', good + ' You also get a training.', 'the offer has no training session'],
    ['a payment promise that is not in the offer', good + ' You get paid within 3 working days.', 'the offer has no faster payment'],
    ['a name from the program', good + ' The referral_bonus is paid once.', 'plain words'],
    ['the sender only in Telugu letters', good.replace('Claro Energy', 'క్లారో ఎనర్జీ'), 'English letters'],
    ['a word that puts firms down', good + ' Unregistered firms are welcome too.', 'Do not call a business'],
    ['a phone number', good + ' Call 90000 00001.', 'phone'],
    ['another website', good + ' www.example.org', 'links'],
    ['a forgotten placeholder', good + ' [Your Name]', 'placeholder'],
  ])('stops a message with %s', (_n, text, word) => {
    expect(en(text).join(' ')).toContain(word)
  })

  it('reads amounts written the Indian way and in Telugu or Hindi digits', () => {
    expect(amountsIn('₹1,000 and Rs. 350 and 200/-')).toEqual([1000, 350, 200])
    expect(amountsIn('₹౨౦౦')).toEqual([200])
    expect(amountsIn('२०० रुपये')).toEqual([200])
    expect(amountsIn('200 రూపాయలు')).toEqual([200])
  })

  it('checks that the regional text is really in the regional language', () => {
    const te = 'నమస్కారం {name}, Claro Energy మీ ప్రాంతంలో సోలార్ ఇన్‌స్టాలర్ల నెట్‌వర్క్‌ను నిర్మిస్తోంది. ఒక్కో రిఫరల్‌కు ₹200. వివరాలు: {link} వద్దనుకుంటే STOP అని పంపండి.'
    expect(lintMessage({ text: te, lang: 'te', kind: 'first', offer })).toEqual([])
    expect(lintMessage({ text: good, lang: 'te', kind: 'first', offer }).join()).toContain('regional language')
  })
})
