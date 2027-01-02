import { useState } from 'react'
import { AppError, plainError } from '../services/errors'
import { Banner, Button } from '../components/ui'
import { listCounts, readBackupHeader, type BackupHeader, type ImportResult } from '../domain/backup'
import * as api from '../services/repository'

/** Far more than a lifetime of entries. */
const LARGEST = 50_000_000

type Chosen = { text: string; header: BackupHeader; result: ImportResult }

export function ImportPanel({ backups, onImported, onError, onInfo }: { /** Whether a backup can be imported yet. */ backups: boolean; onImported: () => Promise<void>; onError: (message: string) => void; onInfo: (message: string) => void }) {
  const [chosen, setChosen] = useState<Chosen | null>(null)
  const [busy, setBusy] = useState<'' | 'reading' | 'adding'>('')

  const run = async (kind: 'reading' | 'adding', work: () => Promise<void>) => {
    onError('')
    onInfo('')
    setBusy(kind)
    try {
      await work()
    } catch (err) {
      onError(plainError(err, 'Could not import this file.'))
    } finally {
      setBusy('')
    }
  }

  const choose = (file: File | undefined) => {
    if (!file) return
    setChosen(null)
    void run('reading', async () => {
      if (/\.csv$/i.test(file.name)) throw new AppError('A CSV file is for spreadsheets and cannot be imported. Choose a file that you got with Download backup.')
      const text = file.size > LARGEST ? '' : await file.text()
      const header = readBackupHeader(text)
      if (!header) throw new AppError('This is not a Ledger backup. Choose a file that you got with Download backup.')
      setChosen({ text, header, result: await api.importBackup(text, false) })
    })
  }

  const add = (text: string) => void run('adding', async () => {
    const { added } = await api.importBackup(text, true)
    setChosen(null)
    onInfo(`Added ${listCounts(added).join(', ') || 'nothing, because everything was already here'}.`)
    await onImported().catch((err) => console.error('Reading the lists again failed:', err))
  })

  const importOldData = () => {
    const raw = window.localStorage.getItem('ledger.v1')
    if (!raw) return onInfo('No previous ledger data was found in this browser.')
    let parsed: unknown
    try { parsed = JSON.parse(raw) } catch { return onError('The saved browser data could not be read.') }
    api.importLegacyPayload(parsed).then((result) => onInfo(result.message)).catch((err) => onError(plainError(err)))
  }

  return (
    <div className="settings-export">
      {backups && <>
        <h3>From a backup</h3>
        <p>Choose a file that you got with Download backup. You see what it would add before anything is saved. Importing only adds what is missing, and never changes or removes what you have.</p>
        {chosen ? <Preview chosen={chosen} busy={busy === 'adding'} onAdd={() => add(chosen.text)} onCancel={() => setChosen(null)} /> : (
          <label className={`btn ghost file-button${busy ? ' is-busy' : ''}`}>
            {busy ? 'Reading…' : 'Choose a backup'}
            <input type="file" accept="application/json,.json" disabled={busy !== ''} onChange={(event) => { choose(event.target.files?.[0]); event.target.value = '' }} />
          </label>
        )}
        <h3>From this browser</h3>
      </>}
      <p>If this browser still has entries from an older version of Ledger, you can copy them into this account. Entries with the same name, amount and date are skipped.</p>
      <Button tone={backups ? 'ghost' : 'primary'} onClick={importOldData}>Import from this browser</Button>
    </div>
  )
}

function Preview({ chosen: { header, result }, busy, onAdd, onCancel }: { chosen: Chosen; busy: boolean; onAdd: () => void; onCancel: () => void }) {
  const added = listCounts(result.added)
  const kept = listCounts(result.kept)
  return (
    <div className="import-preview" role="group" aria-label="What this backup adds">
      <p><strong>Backup of {new Date(header.madeAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })}</strong>{header.username && ` from ${header.username}`}</p>
      {added.length ? <>
        <p>This will be added:</p>
        <ul>{added.map((line) => <li key={line}>{line}</li>)}</ul>
        {kept.length > 0 && <p className="hint">Already here, and left as it is: {kept.join(', ')}.</p>}
        {result.sameLedger && <Banner tone="info">None of this is in your ledger now. Anything in it that you deleted on purpose will come back.</Banner>}
        {!result.sameLedger && result.inUse && <Banner tone="info">This backup is from another ledger. Its accounts, cards and entries are added beside yours, even where the names match, and there is no button to undo it.</Banner>}
      </> : <p>Everything in this backup is already in your ledger, so there is nothing to add.</p>}
      <div className="row">
        {added.length > 0 && <Button onClick={onAdd} disabled={busy}>{busy ? 'Adding…' : 'Add to my ledger'}</Button>}
        <Button tone="ghost" onClick={onCancel} disabled={busy}>{added.length ? 'Cancel' : 'Close'}</Button>
      </div>
    </div>
  )
}
