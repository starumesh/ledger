import { useState } from 'react'
import { Icon } from '../components/icons'
import { tagProblem, type Tag } from '../domain/tags'
import { plainError } from '../services/errors'
import * as api from '../services/repository'
import { Pencil, Trash } from './settings'

/** The tags in Settings: rename and delete. New ones come from the entry form. */
export function TagSettings({ tags, confirm, onConfirm, onTags, onError, onInfo }: { tags: Tag[]; confirm: string; onConfirm: (id: string) => void; onTags: (tags: Tag[] | null) => void; onError: (error: string) => void; onInfo: (info: string) => void }) {
  const [editing, setEditing] = useState('')
  const [name, setName] = useState('')
  const change = async (work: () => Promise<void>, done: string) => {
    onError('')
    try {
      await work()
      setEditing('')
      onConfirm('')
      onTags(await api.listTags())
      onInfo(done)
    } catch (err) {
      onError(plainError(err, 'Could not save the tag.'))
    }
  }
  const rename = (id: string) => {
    const problem = tagProblem(name)
    if (problem) return onError(problem)
    void change(() => api.renameTag(id, name), `Tag saved as ${name.trim()}.`)
  }
  return (
    <>
      <p>A tag says who an expense was for, such as Child or Parents. Choose or add one in the entry form, and filter by it under Categories in Insights. Deleting a tag keeps its entries.</p>
      {tags.length > 0 && <div className="ledger-table">
        <table>
          <thead><tr><th>Name</th><th className="actions-head"></th></tr></thead>
          <tbody>
            {tags.map((tag) => (
              <tr key={tag.id}>
                <td>{editing === tag.id ? <input className="inline-input" aria-label="Tag name" autoFocus value={name} onChange={(event) => setName(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') rename(tag.id) }} /> : tag.name}</td>
                <td>
                  <div className="row-actions">
                    {editing === tag.id
                      ? <button type="button" className="edit-icon" aria-label="Save tag" onClick={() => rename(tag.id)}><Icon name="check" size={18} /></button>
                      : <Pencil label={`Rename tag ${tag.name}`} onClick={() => { setEditing(tag.id); setName(tag.name) }} />}
                    <Trash label={`Delete tag ${tag.name}`} confirm={confirm === tag.id} onAsk={() => onConfirm(tag.id)} onConfirm={() => void change(() => api.deleteTag(tag.id), `${tag.name} deleted. Its entries are kept.`)} />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>}
    </>
  )
}
