import { useCallback, useEffect, useRef } from 'react'
import { post } from '../api.ts'
import { ahead, load, tabsOf } from '../memory.ts'
import type { RunInfo } from '../types.ts'
import { Button, Link, Loading, Notice, useLoad } from '../ui.tsx'
import Campaigns from './Campaigns.tsx'
import Checks from './Checks.tsx'
import { statusPill } from './Goals.tsx'
import Leads from './Leads.tsx'
import RunLog from './RunLog.tsx'

const STAGES = [['plan', 'Plan'], ['scout', 'Search'], ['analyse', 'Check'], ['campaign', 'Campaigns'], ['done', 'Your approval']] as const
const TABS = [['log', 'What the AI did'], ['leads', 'Leads'], ['campaigns', 'Campaigns'], ['checks', 'Hand check']] as const

export default function Goal({ id, tab }: { id: number; tab: string }) {
  const { data, error } = useLoad<RunInfo>(`/runs/${id}`)
  // The list of goals shows the state of this one too
  const reload = useCallback(() => load(`/runs/${id}`, '/runs'), [id])
  const working = !!data && (data.run.status === 'queued' || data.run.status === 'running')
  useEffect(() => {
    if (!working) return
    let on = true
    void (async () => {
      while (on) {
        await new Promise((r) => setTimeout(r, 2000))
        if (on) await reload()
      }
    })()
    return () => { on = false }
  }, [working, reload])
  // The other tabs are read now, so that they open without waiting. When the work is done, everything in them is new.
  const here = !!data
  const was = useRef(false)
  useEffect(() => {
    if (here && !working) void (was.current ? load : ahead)(...tabsOf(id))
    was.current = working
  }, [id, here, working])

  if (!data) return <Loading error={error} />
  const { run } = data
  const at = STAGES.findIndex(([k]) => k === run.stage)
  return (
    <>
      <div className="goal-head">
        <div className="grow"><p className="muted small">Goal {run.id} · {run.created_by}</p><h1>{run.goal}</h1></div>
        {statusPill({ status: run.status, drafts: data.counts.drafts })}
      </div>
      <ol className="stages" aria-label="Progress">
        {STAGES.map(([k, label], i) => <li key={k} className={i < at || (k === 'done' && run.status === 'ready') ? 'over' : i === at && run.status !== 'refused' ? 'now' : ''} aria-current={i === at ? 'step' : undefined}>{label}</li>)}
      </ol>
      {run.status === 'refused' && <Notice tone="warn">{run.error}</Notice>}
      {(run.status === 'failed' || run.stuck) && (
        <Notice tone="bad">
          <p>{run.error ?? 'The work stopped without a reason, probably because the server was restarted.'}</p>
          <p className="small">Everything found so far is saved. Going on does not pay for it again.</p>
          <Button run={async () => { await post(`/runs/${id}/resume`); await new Promise((r) => setTimeout(r, 800)); await reload() }}>Go on from here</Button>
        </Notice>
      )}
      <nav className="tabs" aria-label="Goal">{TABS.map(([k, label]) => <Link key={k} to={`/goals/${id}/${k}`} aria-current={tab === k ? 'page' : undefined}>{label}</Link>)}</nav>
      {tab === 'leads' ? <Leads id={id} finished={!working} />
        : tab === 'campaigns' ? <Campaigns id={id} working={working} picked={data.counts.picked} />
          : tab === 'checks' ? <Checks id={id} />
            : <RunLog info={data} working={working} />}
    </>
  )
}
