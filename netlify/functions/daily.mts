import type { Config } from '@netlify/functions'
import { deleteIfDue } from '../../src/server/retention.ts'
import { db } from '../shared.ts'

/** The work began on 28 December 2026, so nothing can be due before this day. Until then the database sleeps at night, because every hour awake costs hosting credits. */
const NOT_BEFORE = new Date('2027-01-27')

/** Once a day: deletes all collected data when its time is up. */
export default async () => {
  if (new Date() < NOT_BEFORE) return console.log('Nothing can be due yet.')
  console.log((await deleteIfDue(db)) ? 'All collected data was deleted.' : 'Nothing to delete today.')
}

export const config: Config = { schedule: '30 20 * * *' }
