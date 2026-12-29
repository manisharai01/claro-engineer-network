import { describe, expect, it } from 'vitest'
import { parseDeactivated, parsePortalList, textOfFile } from '../src/core/portal.ts'

/** The tags of the real page, the firms are invented. A closed card shows rating and installations twice. */
const card = (v: { name: string; person: string; email: string; phone: string; rating: string; count: string; kw: string; installs: string }, open = false) => `
<p-accordiontab _ngcontent-ng-c1="" class="p-element ng-star-inserted"><div class="p-accordion-tab"><div role="heading" class="p-accordion-header"><a role="button" class="p-accordion-header-link" aria-expanded="${open}">
<chevronrighticon class="p-icon-wrapper"><svg width="14" height="14"><path d="M1 1"></path></svg></chevronrighticon><!----><span class="p-accordion-header-text"> </span>
<div class="rp-w-90"><div tabindex="0" class="p-accordion-header-text mb-2"> ${v.name} </div>${open ? '' : `<div class="hidden md:flex"><label tabindex="0">Rating</label><h4>${v.rating}</h4>${v.count ? `<h4>(${v.count})</h4>` : ''}<label>No. of Installations</label><h4>${v.installs}</h4></div>`}</div></a></div>
<div role="region" class="p-toggleable-content"${open ? '' : ' aria-hidden="true" style="height: 0px; visibility: hidden;"'}><label>Contact</label><a tabindex="0"> ${v.person} </a><button><span>View</span></button><button><span>Shortlist Vendor</span></button><button><span>Select Vendor</span></button>
<label>Email(s)</label><span> ${v.email} </span><label>Contact Number(s)</label><a href="tel:${v.phone}"> ${v.phone} </a>
<label>Rating</label><h4>&nbsp;${v.rating}</h4>${v.count ? `<h4>&nbsp;(${v.count})</h4>` : ''}<label>Total Installed Capacity <span>(kWp)</span></label><h4>${v.kw}</h4><label>No. of Installations</label><h4>${v.installs}</h4></div></div></p-accordiontab><!---->`
const FIRMS = [
  { name: 'Hillpeak Energies', person: 'Ravi Person', email: 'info[at]hillpeak[dot]in', phone: '9000000011', rating: '4.8/5', count: '2110', kw: '7184', installs: '2397' },
  { name: 'Müller &amp; Sons Solar', person: 'Asha Person', email: 'sons[dot]solar[at]gmail[dot]com', phone: '9000000012', rating: '5/5', count: '1316', kw: '4356', installs: '1354' },
  { name: 'NEWCOMER SOLAR', person: 'Kiran Person', email: '', phone: '', rating: 'No Rating', count: '', kw: '12.5', installs: '3' },
]
const page = `<!DOCTYPE html>\n<!-- saved from url=(0051)https://pmsuryaghar.gov.in/#/registered-vendors -->\n<html lang="en"><head><style>.a > .b { color: red }</style><script>if (1 < 2) { }</script></head><body><label>State</label><span>TELANGANA</span>
${FIRMS.map((f, i) => card(f, i === 0)).join('')}<footer><a>Contact us</a><h4>15555</h4></footer></body></html>`

describe('a portal page saved by a person', () => {
  it('has every vendor, also those in closed cards, and no contact persons', () => {
    const text = textOfFile(page)
    expect(text).not.toMatch(/Person|15555/)
    expect(parsePortalList(text, 'Nashik').map(({ quote, address, pin, website, ...v }) => v)).toEqual([
      { name: 'Hillpeak Energies', phones: ['9000000011'], emails: ['info@hillpeak.in'], district: 'NASHIK', installs: 2397, rating: 4.8, ratingCount: 2110, capacityKw: 7184 },
      { name: 'Müller & Sons Solar', phones: ['9000000012'], emails: ['sons.solar@gmail.com'], district: 'NASHIK', installs: 1354, rating: 5, ratingCount: 1316, capacityKw: 4356 },
      { name: 'NEWCOMER SOLAR', phones: [], emails: [], district: 'NASHIK', installs: 3, rating: null, ratingCount: null, capacityKw: 12.5 },
    ])
  })

  it('can also be one single file', () => {
    const bytes = [...new TextEncoder().encode(page)].map((b) => (b > 126 || b === 61 ? `=${b.toString(16).toUpperCase().padStart(2, '0')}` : String.fromCharCode(b))).join('')
    const file = `From: <Saved by Blink>\r\nMIME-Version: 1.0\r\nContent-Type: multipart/related;\r\n\r\n------Part\r\nContent-Type: text/html\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n${bytes.replace('Hillpeak Energies', 'Hillpeak=\r\n Energies')}`
    expect(textOfFile(file)).toBe(textOfFile(page))
  })

  it('gives the table of deactivated vendors', () => {
    const row = (n: number, name: string, phone: string, by: string) => `<tr class="x"><td> ${n} </td><td><div> ${name} </div></td><td><div> ${phone} </div></td><td><div> a${n}@example.org </div></td><td><div> State </div></td><td><div> ${by} </div></td><td><div> 24-12-2026 </div></td><td><div> Standard Deactivation </div></td></tr>`
    const table = `<html><body><table><thead><tr><th>Sr.No.</th><th> Vendor Name </th></tr></thead><tbody>${row(1, 'First Solar Point', '9000000021', 'MSEDCL')}${row(2, 'Second Solar', '9000000022', 'SNA ( MADHYA PRADESH )')}</tbody></table></body></html>`
    expect(parseDeactivated(textOfFile(table))).toEqual([
      { name: 'First Solar Point', phone: '9000000021', email: 'a1@example.org', by: 'MSEDCL', date: '24-12-2026', reason: 'Standard Deactivation' },
      { name: 'Second Solar', phone: '9000000022', email: 'a2@example.org', by: 'SNA ( MADHYA PRADESH )', date: '24-12-2026', reason: 'Standard Deactivation' },
    ])
  })

  it('without a list gives nothing, and plain text stays as it is', () => {
    expect(parsePortalList(textOfFile('<html><body><app-root></app-root></body></html>'), 'Nashik')).toEqual([])
    expect(textOfFile('Hillpeak Energies\nCONTACT')).toBe('Hillpeak Energies\nCONTACT')
  })
})
