import { readLaunchScreen, type LaunchScreen } from '../../domain/launch'
import { mapSupabaseError } from '../errors'
import type { AccountKind } from '../../domain/accounts'
import type { Joint } from '../../domain/joint'
import { db } from './client'
import { getProfile } from './account'

export type Category = { id: string; name: string; kind: 'income' | 'expense'; enabled: boolean; isSystem: boolean }

/** `mergedInto` is the category it was merged into, or null. It is missing while categories cannot be merged yet. */
export type CategorySetting = Category & { mergedInto?: string | null }

export type Account = {
  id: string
  name: string
  kind: AccountKind
  openingBalance: string
  openingOn: string
  enabled: boolean
  lastFour?: string | null
  /** How far below zero an overdraft may go. Null when that is not known. */
  overdraftLimit?: string | null
  /** Set while two people use it. */
  joint?: Joint | null
  /** True for what is left of a joint account that someone stopped using. */
  wasJoint?: boolean
}

/** Which parts of the screens show, plus the launch screen, which is kept with them. */
export type Widgets = { [key: string]: boolean | string }

let settingsSaves: Promise<unknown> = Promise.resolve()

/** Runs Settings saves one after another, so the last change wins. Reads wait for them, so the next screen is up to date. */
function saveInOrder<T>(save: () => Promise<T>): Promise<T> {
  const run = settingsSaves.then(save)
  settingsSaves = run.catch(() => undefined)
  return run
}

/** Waits for changes in Settings that are still on their way, so that a screen does not read what was there before. */
export const settingsSaved = (): Promise<unknown> => settingsSaves

export const toCategory = (row: any): Category => ({
  id: row.id,
  name: row.name,
  kind: row.kind,
  enabled: row.enabled,
  isSystem: row.is_system,
})

export async function listCategories(): Promise<Category[]> {
  await settingsSaves
  const { data, error } = await db().from('categories').select('id, name, kind, enabled, is_system').order('kind').order('name')
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map(toCategory)
}

/** The categories for Settings, which also has to know the merged ones. */
export async function listCategorySettings(): Promise<CategorySetting[]> {
  await settingsSaves
  // Every column, because the one for merged categories is missing until its migration has been applied.
  const { data, error } = await db().from('categories').select('*').order('kind').order('name')
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map((row) => ({ ...toCategory(row), mergedInto: row.merged_into }))
}

export function saveCategory(input: { id?: string; name: string; kind: 'income' | 'expense'; enabled: boolean }): Promise<void> {
  const payload = { name: input.name.trim(), kind: input.kind, enabled: input.enabled }
  return saveInOrder(async () => {
    const { error } = input.id
      ? await db().from('categories').update(payload).eq('id', input.id)
      : await db().from('categories').insert(payload)
    if (error) throw mapSupabaseError(error)
  })
}

export const toAccount = (row: any): Account => ({
  id: row.id,
  name: row.name,
  kind: row.kind,
  openingBalance: String(row.opening_balance),
  openingOn: row.opening_on,
  enabled: row.enabled,
  lastFour: row.last_four,
  overdraftLimit: row.overdraft_limit == null ? null : String(row.overdraft_limit),
  ...(row.joint ? { joint: row.joint as Joint } : {}),
  ...(row.was_joint ? { wasJoint: true } : {}),
})

/** One's own accounts, and the joint ones of someone else. */
export async function listAccounts(): Promise<Account[]> {
  const all = await db().rpc('account_rows')
  if (!all.error) return (all.data as unknown[]).map(toAccount)
  if (!['PGRST202', '42883'].includes(all.error.code)) throw mapSupabaseError(all.error)
  // Every column, because the last 4 digits are missing until their migration has been applied.
  const { data, error } = await db().from('financial_accounts').select('*').order('name')
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map(toAccount)
}

export async function saveAccount(input: { id?: string; name: string; kind: Account['kind']; openingBalance: string; openingOn: string; enabled: boolean; /** Left as it is when undefined. */ lastFour?: string | null; /** Left as it is when undefined. */ overdraftLimit?: string | null }): Promise<string> {
  const payload = {
    name: input.name.trim(),
    kind: input.kind,
    opening_balance: input.openingBalance,
    opening_on: input.openingOn,
    enabled: input.enabled,
    ...(input.lastFour === undefined ? {} : { last_four: input.lastFour }),
    ...(input.overdraftLimit === undefined ? {} : { overdraft_limit: input.overdraftLimit }),
  }
  const query = input.id
    ? db().from('financial_accounts').update(payload).eq('id', input.id)
    : db().from('financial_accounts').insert(payload)
  const { data, error } = await query.select('id').single()
  if (error) throw mapSupabaseError(error)
  return data.id as string
}

let hasLastFour = false

/** Whether the last 4 digits of cards, accounts and loans can be stored yet. Until then their fields are left out. */
export async function canStoreLastFour(): Promise<boolean> {
  if (hasLastFour) return true
  const { error } = await db().from('credit_cards').select('last_four').limit(1)
  if (error) console.warn('The last 4 digits cannot be stored:', error)
  hasLastFour = !error
  return hasLastFour
}

let hasAccountTypes = false

/** Whether overdrafts, pockets and wallets can be stored yet. Until then they are not offered. */
export async function canStoreAccountTypes(): Promise<boolean> {
  if (hasAccountTypes) return true
  const { error } = await db().from('financial_accounts').select('overdraft_limit').limit(1)
  if (error) console.warn('The newer kinds of account cannot be stored:', error)
  hasAccountTypes = !error
  return hasAccountTypes
}

export async function deleteAccount(id: string): Promise<void> {
  const { error } = await db().from('financial_accounts').delete().eq('id', id)
  if (error) throw mapSupabaseError(error)
}

export async function getWidgets(): Promise<Widgets> {
  await settingsSaves
  const { data, error } = await db().from('dashboard_preferences').select('widgets').single()
  if (error) throw mapSupabaseError(error)
  return data.widgets as Widgets
}

export async function getLaunchScreen(): Promise<LaunchScreen> {
  return readLaunchScreen((await getWidgets()).launchScreen)
}

export function saveLaunchScreen(launchScreen: LaunchScreen): Promise<void> {
  return saveInOrder(async () => {
    const { data, error } = await db().from('dashboard_preferences').select('user_id, widgets').single()
    if (error) throw mapSupabaseError(error)
    const saved = await db().from('dashboard_preferences').update({ widgets: { ...data.widgets, launchScreen } }).eq('user_id', data.user_id)
    if (saved.error) throw mapSupabaseError(saved.error)
  })
}

let newestWidgets: Widgets | null = null

export function saveWidgets(widgets: Widgets): Promise<void> {
  newestWidgets = widgets
  return saveInOrder(async () => {
    // Each save holds every switch, so one that has been overtaken is not needed.
    if (widgets !== newestWidgets) return
    const profile = await getProfile()
    const { error } = await db().from('dashboard_preferences').update({ widgets }).eq('user_id', profile.id)
    if (error) throw mapSupabaseError(error)
  })
}

export type Person = { id: string; name: string }

export async function listPeople(): Promise<Person[]> {
  const { data, error } = await db().from('people').select('id, name').order('name')
  if (error) throw mapSupabaseError(error)
  return (data ?? []).map((row) => ({ id: row.id, name: row.name }))
}

export async function savePerson(input: { id?: string; name: string }): Promise<void> {
  const name = input.name.trim()
  const query = input.id
    ? db().from('people').update({ name }).eq('id', input.id)
    : db().from('people').insert({ name })
  const { error } = await query
  if (error) throw mapSupabaseError(error)
}

export async function deletePerson(id: string): Promise<void> {
  const { error } = await db().from('people').delete().eq('id', id)
  if (error) throw mapSupabaseError(error)
}
