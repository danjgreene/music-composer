import { useEffect, useState } from 'react'
import type { Score } from '../types'
import { api } from '../api'

// Verovio (engraving engine) is large, so load it only when the score view opens.
type Toolkit = {
  setOptions(o: Record<string, unknown>): void
  loadData(d: string): boolean
  getPageCount(): number
  renderToSVG(page: number): string
}
let toolkitPromise: Promise<Toolkit> | null = null
function getToolkit(): Promise<Toolkit> {
  if (!toolkitPromise) {
    toolkitPromise = (async () => {
      const [{ default: createVerovioModule }, { VerovioToolkit }] = await Promise.all([import('verovio/wasm'), import('verovio/esm')])
      const mod = await createVerovioModule()
      return new VerovioToolkit(mod) as unknown as Toolkit
    })()
  }
  return toolkitPromise
}

export default function ScoreView({ score }: { score: Score }) {
  const [pages, setPages] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [scale, setScale] = useState(32)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    ;(async () => {
      try {
        const [tk, xml] = await Promise.all([getToolkit(), api.exportMusicXml(score)])
        if (cancelled) return
        tk.setOptions({
          scale,
          pageWidth: 2400,
          pageHeight: 3200,
          adjustPageHeight: true,
          footer: 'none',
          header: 'auto',
          breaks: 'auto',
          justifyVertically: false,
        })
        tk.loadData(xml)
        const n = tk.getPageCount()
        const out: string[] = []
        for (let i = 1; i <= n; i++) out.push(tk.renderToSVG(i))
        setPages(out)
      } catch (e) {
        setError((e as Error).message)
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [score, scale])

  return (
    <div className="score-view">
      <div className="row">
        <span className="hint">Engraved full score (concert pitch). Export MusicXML to open it in MuseScore/Sibelius/Dorico.</span>
        <div className="seg">
          <button onClick={() => setScale((s) => Math.max(18, s - 4))}>−</button>
          <button onClick={() => setScale((s) => Math.min(60, s + 4))}>+</button>
        </div>
      </div>
      {loading && <p className="hint">Engraving…</p>}
      {error && <p className="warn">Couldn't engrave: {error}</p>}
      {pages.map((svg, i) => <div key={i} className="score-page" dangerouslySetInnerHTML={{ __html: svg }} />)}
    </div>
  )
}
