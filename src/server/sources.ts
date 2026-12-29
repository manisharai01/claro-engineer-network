import { DISTRICTS } from '../shared/districts.ts'
import type { SourceKind } from '../shared/types.ts'

/**
 * Where the scout may look. Adding a state means adding lines here, the code stays the same.
 * Every entry was opened and read before it was added (28 December 2026).
 *
 * Left out on purpose: IndiaMART, Justdial, Google Places and social media. Their terms limit
 * copying or storing, and the assignment says individuals are reached by sign-up only.
 */
export interface Source {
  key: string
  name: string
  kind: SourceKind
  /** 'auto': the program reads it. 'hand': the site does not let programs in, so a person copies the page. */
  access: 'auto' | 'hand'
  states: string[] | 'all'
  type: 'pdf' | 'register' | 'portal' | 'deactivated'
  url: string
  covers: string
  asOf: string
  /** Shown to the person who does the lookup. */
  steps?: string[]
}

export const SOURCES: Source[] = [
  {
    key: 'pmsuryaghar',
    name: 'PM Surya Ghar vendor list',
    kind: 'portal',
    access: 'hand',
    states: 'all',
    type: 'portal',
    url: 'https://pmsuryaghar.gov.in/#/registered-vendors',
    covers: 'Vendors registered on the national rooftop solar portal, with installations per district and customer ratings',
    asOf: 'live',
    steps: [
      'Open the page on a computer, pick the state and the district and press Apply.',
      'Press "Load More" at the end of the list until the installation counts are small. 60 vendors are enough.',
      'Save the page with Ctrl+S (Mac: Cmd+S), type "Webpage, Complete". Copying does not work, the page does not give out the names.',
      'Choose the saved file here.',
    ],
  },
  {
    key: 'pmsg_deactivated',
    name: 'PM Surya Ghar deactivated vendors',
    kind: 'deactivated',
    access: 'hand',
    states: 'all',
    type: 'deactivated',
    url: 'https://pmsuryaghar.gov.in/#/list-of-deactivated-vendors',
    covers: 'Vendors that were switched off on the national portal, with date and reason',
    asOf: 'live',
    steps: [
      'Open the page and choose 100 rows at the bottom right.',
      'Search for the power company of the state, for example MSEDCL or TGNPDCL. Select the table, copy it and paste it here.',
      'Search for the name of the state too and paste that result below. The list uses both names.',
    ],
  },
  {
    key: 'tgredco_2023',
    name: 'TGREDCO empanelled suppliers 2023-24',
    kind: 'state_list',
    access: 'auto',
    states: ['TELANGANA'],
    type: 'pdf',
    url: 'https://tgredco.telangana.gov.in/Updates_2023/Finalised_suppliers_list_1.pdf',
    covers: 'Suppliers approved by the Telangana renewable energy agency, with address, phone and email',
    asOf: '2023-24',
  },
  {
    key: 'tgnpdcl_2020',
    name: 'TGNPDCL empanelled vendors 2020-21',
    kind: 'older_list',
    access: 'auto',
    states: ['TELANGANA'],
    type: 'pdf',
    url: 'https://tgnpdcl.com/Utilites/List%20of%20Emapnelled%20Vendors.pdf',
    covers: 'Rooftop solar vendors approved by the power utility of northern Telangana',
    asOf: '2020-21',
  },
  {
    key: 'msedcl_2021',
    name: 'MSEDCL empanelled agencies 2021',
    kind: 'older_list',
    access: 'auto',
    states: ['MAHARASHTRA'],
    type: 'pdf',
    url: 'https://css.mahadiscom.in/UI/ROOFTOP/Images/Details_of_Agencies.pdf',
    covers: 'Rooftop solar agencies approved by the Maharashtra power utility, by zone',
    asOf: '2021',
  },
  {
    key: 'udyam',
    name: 'Udyam business register',
    kind: 'business_register',
    access: 'auto',
    states: 'all',
    type: 'register',
    url: 'https://udyamregistration.gov.in/searchregistration.aspx',
    covers: 'Registered small businesses in any district of India, by type of work, with address',
    asOf: 'live',
  },
]

export const sourceByKey = (key: string) => SOURCES.find((s) => s.key === key)
export const sourcesFor = (state: string) => SOURCES.filter((s) => s.states === 'all' || s.states.includes(state))

export const STATES = ['TELANGANA', 'ANDHRA PRADESH', 'MADHYA PRADESH', 'MAHARASHTRA'] as const

/** Everyday or older spellings of district names, and how the official list writes them. */
const DISTRICT_ALIASES: Record<string, string> = {
  HANAMKONDA: 'HANUMAKONDA',
  HANMAKONDA: 'HANUMAKONDA',
  'WARANGAL URBAN': 'HANUMAKONDA',
  'WARANGAL RURAL': 'WARANGAL',
  RANGAREDDY: 'RANGA REDDI',
  'RANGA REDDY': 'RANGA REDDI',
  JANGAON: 'JANGOAN',
  CHITTOOR: 'CHITOOR',
  ANANTAPUR: 'ANANTHAPUR',
  NANDED: 'NAN DED',
}

const plain = (s: string) =>
  s.toUpperCase().replace(/\((.*?)\)/g, ' $1 ').replace(/[^A-Z]+/g, ' ').replace(/\bDIST(RICT)?\b/g, ' ').replace(/\s+/g, ' ').trim()

/** Turns any spelling of a district into the official one. An unknown name comes back cleaned but unchanged. */
export function cleanDistrict(name: string | null | undefined): string | null {
  const n = name ? plain(name) : ''
  if (!n) return null
  if (DISTRICT_ALIASES[n]) return DISTRICT_ALIASES[n]
  const squeezed = n.replaceAll(' ', '')
  for (const list of Object.values(DISTRICTS)) {
    const hit = list.find((d) => d.replace(/[^A-Z]/g, '') === squeezed)
    if (hit) return hit
  }
  return n
}

const spellingsIn = (state: string) => [
  ...(DISTRICTS[state] ?? []).map((d) => [plain(d), d] as const),
  ...Object.entries(DISTRICT_ALIASES).filter(([, d]) => DISTRICTS[state]?.includes(d)),
]

/** Every district of this state that a piece of text names. */
export const districtsInText = (text: string, state: string): string[] =>
  [...new Set(spellingsIn(state).filter(([word]) => ` ${plain(text)} `.includes(` ${word} `)).map(([, d]) => d))]

/** The last district of this state that a piece of text names. */
export function districtInText(text: string | null, state: string): string | null {
  if (!text) return null
  const t = ` ${plain(text)} `
  let best: { d: string; at: number; len: number } | null = null
  for (const [word, d] of spellingsIn(state)) {
    const at = t.lastIndexOf(` ${word} `)
    if (at >= 0 && (!best || at > best.at || (at === best.at && word.length > best.len))) best = { d, at, len: word.length }
  }
  return best?.d ?? null
}
