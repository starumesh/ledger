import { sameName, type Tag } from '../../domain/tags'
import { AppError, mapSupabaseError } from '../errors'
import { db, everyRow } from './client'

/** True for a failure that only means tags cannot be stored yet. */
const lacksTags = (error: { code?: string }) => ['42P01', '42703', 'PGRST204', 'PGRST205'].includes(error.code ?? '')

/** Who entries can be for, by name. Null while the database cannot store tags yet. */
export async function listTags(): Promise<Tag[] | null> {
  const { data, error } = await db().from('tags').select('id, name').order('name')
  if (error && lacksTags(error)) {
    console.warn('Tags cannot be stored:', error)
    return null
  }
  if (error) throw mapSupabaseError(error)
  return data ?? []
}

/** Adds a tag, or gives back the one that has this name already. */
export async function addTag(name: string): Promise<Tag> {
  const { data, error } = await db().from('tags').insert({ name: name.trim() }).select('id, name').single()
  if (!error) return data
  // Another tab or device may have added it since the list was read.
  const found = error.code === '23505' ? (await listTags())?.find((tag) => sameName(tag.name, name)) : undefined
  if (found) return found
  throw mapSupabaseError(error)
}

export async function renameTag(id: string, name: string): Promise<void> {
  const { error } = await db().from('tags').update({ name: name.trim() }).eq('id', id).select('id').single()
  if (error?.code === '23505') throw new AppError('You already have a tag with that name.')
  if (error) throw mapSupabaseError(error)
}

/** Its entries stay, without a tag. */
export async function deleteTag(id: string): Promise<void> {
  const { error } = await db().from('tags').delete().eq('id', id)
  if (error) throw mapSupabaseError(error)
}

export async function tagOfExpense(id: string): Promise<string | null> {
  const { data, error } = await db().from('expenses').select('tag_id').eq('id', id).maybeSingle()
  if (error) throw mapSupabaseError(error)
  return data?.tag_id ?? null
}

/** The name of the tag of every expense that has one, by the id of the expense. */
export async function tagNames(): Promise<Map<string, string>> {
  const tags = await listTags()
  if (!tags?.length) return new Map()
  const { data, error } = await everyRow<{ id: string; tag_id: string }>(() => db().from('expenses').select('id, tag_id').not('tag_id', 'is', null))
  if (error) throw mapSupabaseError(error)
  const names = new Map(tags.map((tag) => [tag.id, tag.name]))
  return new Map((data ?? []).map((row) => [row.id, names.get(row.tag_id) ?? '']))
}
