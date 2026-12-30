import type { Config } from '@netlify/functions'

/**
 * After a few quiet minutes Netlify puts the server to sleep, and the next visitor waits three seconds for it.
 * This keeps it awake in the daytime in India, 8:30 to 21:25. The question does not touch the database.
 */
export default async () => {
  await fetch(new URL('/api/health', process.env.URL))
}

export const config: Config = { schedule: '*/5 3-15 * * *' }
