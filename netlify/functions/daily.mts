import type { Config } from '@netlify/functions'
import { deleteIfDue } from '../../src/server/retention.ts'
import { db } from '../shared.ts'

/** Once a day: deletes all collected data when its time is up. */
export default async () => {
  console.log((await deleteIfDue(db)) ? 'All collected data was deleted.' : 'Nothing to delete today.')
}

export const config: Config = { schedule: '30 20 * * *' }
