import { useState } from 'react'
import { Button, Field } from '../components/ui'
import { canChange, nameProblem } from '../domain/categories'
import { plainError } from '../services/errors'
import * as api from '../services/repository'
import type { CategorySetting } from '../services/repository'
import { Pencil } from './settings'

/** The categories in Settings: add, turn on or off, rename and merge. */
export function CategorySettings({ categories: saved, onCategories, onError, onInfo }: { categories: CategorySetting[]; onCategories: (change: (current: CategorySetting[]) => CategorySetting[]) => void; onError: (error: string) => void; onInfo: (info: string) => void }) {
  const [name, setName] = useState('')
  const [kind, setKind] = useState<'expense' | 'income'>('expense')
  const [editing, setEditing] = useState('')
  // A merged category, or an earlier name of one, is part of another.
  const categories = saved.filter((category) => !category.mergedInto)
  // Missing until the database can rename and merge.
  const canEdit = saved.some((category) => category.mergedInto !== undefined)
  const reload = async () => { const next = await api.listCategorySettings(); onCategories(() => next) }

  const toggle = (category: CategorySetting, enabled: boolean) => {
    const show = (enabled: boolean) => onCategories((current) => current.map((item) => item.id === category.id ? { ...item, enabled } : item))
    show(enabled)
    onError('')
    api.saveCategory({ id: category.id, name: category.name, kind: category.kind, enabled }).catch((err) => { show(!enabled); onError(plainError(err)) })
  }
  const add = async () => {
    onError('')
    if (!name.trim()) return onError('Enter a name.')
    try {
      const merged = saved.find((category) => category.mergedInto && category.kind === kind && category.name.toLowerCase() === name.trim().toLowerCase())
      if (merged) await api.restoreCategory(merged.id)
      else await api.saveCategory({ name, kind, enabled: true })
      setName('')
      await reload()
    } catch (err) {
      onError(plainError(err))
    }
  }

  return (
    <>
      <div className="settings-list">
        {categories.map((category) => editing === category.id
          ? <CategoryEditor key={category.id} category={category} others={categories.filter((other) => other.id !== category.id && canChange(other))} onError={onError} onSaved={async (text) => { setEditing(''); onInfo(text); await reload() }} onClose={() => setEditing('')} />
          : (
            <div key={category.id} className="settings-list-row">
              <label><input type="checkbox" checked={category.enabled} onChange={(event) => toggle(category, event.target.checked)} /><span className="settings-record-name">{category.name}</span></label>
              <span className="settings-tag">{category.kind}</span>
              {canEdit && canChange(category) && <Pencil label={`Rename or merge ${category.name}`} onClick={() => { onError(''); setEditing(category.id) }} />}
            </div>
          ))}
      </div>
      <div className="row">
        <input className="settings-add-input" aria-label="New category" placeholder="New category" value={name} onChange={(event) => setName(event.target.value)} />
        <select className="settings-add-select" aria-label="Kind of category" value={kind} onChange={(event) => setKind(event.target.value as 'expense' | 'income')}><option value="expense">Expense</option><option value="income">Income</option></select>
        <Button onClick={() => void add()}>Add</Button>
      </div>
    </>
  )
}

function CategoryEditor({ category, others, onError, onSaved, onClose }: { category: CategorySetting; others: CategorySetting[]; onError: (error: string) => void; onSaved: (text: string) => Promise<void>; onClose: () => void }) {
  const [name, setName] = useState(category.name)
  const [into, setInto] = useState('')
  const [busy, setBusy] = useState(false)
  const target = others.find((other) => other.id === into)
  const save = async () => {
    onError('')
    const problem = target ? '' : nameProblem(name)
    if (problem) return onError(problem)
    setBusy(true)
    try {
      if (target) await api.mergeCategory(category.id, target.id)
      else await api.renameCategory(category.id, name)
      await onSaved(target ? `${category.name} is now part of ${target.name}.` : `Category saved as ${name.trim()}.`)
    } catch (err) {
      onError(plainError(err, 'Could not save the category.'))
      setBusy(false)
    }
  }
  return (
    <form className="category-editor" onSubmit={(event) => { event.preventDefault(); if (!busy) void save() }}>
      {!target && <Field label="Name"><input value={name} autoFocus onChange={(event) => setName(event.target.value)} /></Field>}
      <Field label="Merge into (optional)"><select value={into} onChange={(event) => setInto(event.target.value)}><option value="">Keep as its own category</option>{others.map((other) => <option key={other.id} value={other.id}>{other.name}</option>)}</select></Field>
      <p className="hint">{target ? `Every ${category.name} entry moves to ${target.name}, and so do new ones. A limit on ${category.name} is removed. This cannot be undone.` : `New ${category.name} entries go to this category under its new name too.`}</p>
      <div className="row"><Button type="submit" disabled={busy}>{busy ? 'Saving…' : target ? `Merge into ${target.name}` : 'Save'}</Button><Button tone="ghost" onClick={onClose}>Cancel</Button></div>
    </form>
  )
}
