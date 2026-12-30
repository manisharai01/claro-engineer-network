import { lazy, StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { loadFirst } from './memory.ts'
import './style.css'
import { usePath } from './ui.tsx'

// People who get a link load only the small join page, not the team's screens
const Team = lazy(() => import('./Team.tsx'))
const Join = lazy(() => import('./pages/Join.tsx'))
const Board = lazy(() => import('./pages/Board.tsx'))

loadFirst(location.pathname)

// After an update of the site the old files are gone. A page that is still open loads itself again, but never in a loop
addEventListener('vite:preloadError', () => {
  if (Date.now() - Number(sessionStorage.getItem('reloaded')) < 30_000) return
  sessionStorage.setItem('reloaded', String(Date.now()))
  location.reload()
})

function App() {
  const [, first, second] = usePath().split('/')
  return (
    <Suspense fallback={null}>
      {first === 'join' && second ? <Join token={second} key={second} /> : first === 'board' && second ? <Board code={second} key={second} /> : <Team />}
    </Suspense>
  )
}
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
