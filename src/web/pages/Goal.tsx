import { useEffect, useRef, useState } from 'react'
import { api, post } from '../api.ts'
import type { RunInfo, StepInfo } from '../types.ts'
import { Button, Link, Loading, Notice, useLoad } from '../ui.tsx'
import Campaigns from './Campaigns.tsx'
import Checks from './Checks.tsx'
import { statusPill } from './Goals.tsx'
import Leads from './Leads.tsx'
import RunLog from './RunLog.tsx'

const STAGES = [['plan', 'Plan'], ['scout', 'Search'], ['analyse', 'Check'], ['campaign', 'Campaigns'], ['done', 'Your approval']] as const
const TABS = [['log', 'What the AI did'], ['leads', 'Leads'], ['campaigns', 'Campaigns'], ['checks', 'Hand check']] as const

export default function Goal({ id, tab }: { id: number; tab: string }) {
  const steps = useRef<StepInfo[]>([])
  const { data, error, reload } = useLoad<RunInfo>(async () => {
    const r = await api<RunInfo>(`/runs/${id}?after=${steps.current.at(-1)?.id ?? 0}`)
    steps.current = [...steps.current, ...r.steps.filter((s) => s.id > (steps.current.at(-1)?.id ?? 0))]
    return { ...r, steps: steps.current }
  }, [id])
  const [version, setVersion] = useState(0)
  const working = !!data && (data.run.status === 'queued' || data.run.status === 'running')
  useEffect(() => {
    if (!working) return
    const t = setInterval(() => void reload(), 2000)
    return () => clearInterval(t)
  }, [working, reload])
  const was = useRef(false)
  useEffect(() => { if (was.current && !working) setVersion((v) => v + 1); was.current = working }, [working])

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
      {tab === 'leads' ? <Leads id={id} key={version} finished={!working} changed={reload} />
        : tab === 'campaigns' ? <Campaigns id={id} key={version} working={working} started={reload} picked={data.counts.picked} />
          : tab === 'checks' ? <Checks id={id} key={version} />
            : <RunLog info={data} working={working} />}
    </>
  )
}
