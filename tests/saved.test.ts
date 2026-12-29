import { describe, expect, it } from 'vitest'
import { readable } from '../src/server/saved.ts'
import { parseRegisterPage } from '../src/server/tools/udyam.ts'
import { portalText } from './helpers/town.ts'

describe('a saved copy on the screen', () => {
  it('shows the vendor list of the portal as a table, with shortened contacts', () => {
    const [list, ...more] = readable({ source_key: 'pmsuryaghar', content: portalText() })
    expect(more).toEqual([])
    expect(list!.head).toEqual(['Vendor', 'Installations', 'Rating', 'Capacity', 'Phone', 'Email'])
    expect(list!.rows).toHaveLength(10)
    for (const row of list!.rows!) {
      expect(row).toHaveLength(6)
      expect(row[0]).toMatch(/[A-Za-z]{3}/)
      expect(Number(row[1])).toBeGreaterThan(0)
    }
    expect(JSON.stringify(list)).not.toMatch(/\d{10}/)
  })

  it('shows who was switched off on the portal', () => {
    const [list] = readable({ source_key: 'pmsg_deactivated', content: '1\nOLD SUN SOLAR\n9000000001\nold@example.in\nState\nMSEDCL\n22-12-2026\nStandard Deactivation\n' })
    expect(list!.rows).toEqual([['OLD SUN SOLAR', '22-12-2026', 'Standard Deactivation', 'MSEDCL', '90••••••01', 'ol••@example.in']])
  })

  it('shows a PDF list page by page, as tables and lines', () => {
    const content = '[page 1]\nList of suppliers ~ for 2023\nSl.No. | Name | Phone\n1 | HILLPEAK ~ ENERGIES | 90000 ~ 00001\n[page 2]\n2 | LOTUS BAY SOLAR | lotus.bay@ ~ example.in\n'
    expect(readable({ source_key: 'tgredco_2023', content })).toEqual([
      { title: 'Page 1' }, { text: 'List of suppliers\nfor 2023' },
      { rows: [['Sl.No.', 'Name', 'Phone'], ['1', 'HILLPEAK\nENERGIES', '90••••••01']] },
      { title: 'Page 2' }, { rows: [['2', 'LOTUS BAY SOLAR', 'lo••@example.in']] },
    ])
  })

  it('shows "&", also where the register writes it twice in code', () => {
    expect(readable({ source_key: 'udyam', content: 'HILLPEAK &amp; SONS | sy.no. 10/A &amp;11 | 506001' })).toEqual([{ rows: [['HILLPEAK & SONS', 'sy.no. 10/A &11', '506001']] }])
    const page = '<table id="example1"><tr><th>Enterprise Name</th><th>Address</th><th>District</th><th>PIN</th></tr><tr><td>HILLPEAK &amp;amp; SONS SOLAR</td><td>10/A &amp;amp;11 LAKE ROAD</td><td>HANUMAKONDA</td><td>506001</td></tr></table>'
    expect(parseRegisterPage(page).records[0]).toMatchObject({ name: 'HILLPEAK & SONS SOLAR', address: '10/A &11 LAKE ROAD', quote: 'HILLPEAK & SONS SOLAR | 10/A &11 LAKE ROAD | HANUMAKONDA | 506001' })
  })

  it('shows a website as its words, never as code', () => {
    const page = (body: string) => readable({ source_key: 'web:hillpeak.in', content: `<!DOCTYPE html><html><head><title>Hillpeak Energies</title></head><body>${body}</body></html>` })
    expect(page('<h1>Rooftop solar</h1><p>For homes and shops in Hanumakonda. Call 9000000011</p>')).toEqual([{ title: 'Hillpeak Energies', text: 'Rooftop solar\nFor homes and shops in Hanumakonda. Call 90••••••11' }])
    expect(page('<div></div>')[0]!.text).toContain('only the title of this website')
    expect(readable({ source_key: 'web:x.in', content: '<html><head><title>Call 9000000011</title></head><body></body></html>' })[0]!.title).toBe('Call 90••••••11')
  })
})
