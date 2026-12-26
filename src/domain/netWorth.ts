import { holdingFigures, type Investment, type InvestmentMovement } from './investments'
import { parsePaise } from './money'

/** The figures a holding was given for one day, and when they were typed in. */
export type InvestmentValue = Pick<Investment, 'invested' | 'currentValue' | 'valuedOn' | 'valuedAt'>

export type InvestmentHistory = {
  /** Every set of figures kept for each holding, by its id, oldest first. */
  values: Map<string, InvestmentValue[]>
  /** The day each closed holding stopped being held. */
  closedOn: Map<string, string>
}

/** What the accounts hold, and what is owed on cards and loans, at the end of a day. */
export type Balances = { day: string; cash: string; cards: string; loans: string }

export type NetWorthPoint = {
  day: string
  cash: bigint
  investments: bigint
  cards: bigint
  loans: bigint
  total: bigint
  /** Holdings and accounts that were not in the point before, by name. They move the line without being a gain. */
  added: string[]
}

type AccountLike = { name: string; openingBalance: string; openingOn: string }

const firstValue = (history: InvestmentHistory, id: string) => history.values.get(id)?.[0]?.valuedOn ?? null
const monthOf = (day: string) => day.slice(0, 7)

/**
 * The first day net worth can be worked out for. Values from before the app started keeping them are not known,
 * so the line begins with the first one rather than leave investments out. Holdings bought in the month
 * they were added were not missing before that.
 */
export function netWorthStart(investments: Investment[], history: InvestmentHistory): string {
  const known = investments.flatMap((investment) => {
    const day = firstValue(history, investment.id)
    return day ? [{ day, missingBefore: !investment.startedOn || monthOf(investment.startedOn) < monthOf(day) }] : []
  })
  if (!known.some((item) => item.missingBefore)) return '0001-01-01'
  return known.map((item) => item.day).sort()[0]
}

/** What one holding stood at on a past day, or null when it was not held or has no figures from that early. */
export function holdingValueOn(investment: Investment, history: InvestmentHistory, movements: InvestmentMovement[], day: string): bigint | null {
  const closed = history.closedOn.get(investment.id)
  if (closed && day >= closed) return null
  const figures = (history.values.get(investment.id) ?? []).filter((value) => value.valuedOn <= day).at(-1)
  if (!figures) return null
  return holdingFigures({ ...investment, ...figures }, movements.filter((movement) => movement.day <= day)).value
}

/** Net worth on each day given. The last day is today, where every holding counts at its present figure, as in Wealth. */
export function netWorthPoints(balances: Balances[], investments: Investment[], history: InvestmentHistory, movements: InvestmentMovement[], accounts: AccountLike[]): NetWorthPoint[] {
  return balances.map((balance, index) => {
    const last = index === balances.length - 1
    const worth = investments.reduce((sum, investment) => sum + (last
      ? investment.enabled ? holdingFigures(investment, movements).value : 0n
      : holdingValueOn(investment, history, movements, balance.day) ?? 0n), 0n)
    const [cash, cards, loans] = [balance.cash, balance.cards, balance.loans].map(parsePaise)
    const before = balances[index - 1]?.day
    const isNew = (day: string | null) => Boolean(before && day && day > before && day <= balance.day)
    return {
      day: balance.day,
      cash,
      investments: worth,
      cards,
      loans,
      total: cash + worth - cards - loans,
      added: [
        ...accounts.filter((account) => isNew(account.openingOn) && parsePaise(account.openingBalance) !== 0n).map((account) => account.name),
        ...investments.filter((investment) => isNew(firstValue(history, investment.id)) && !(before && investment.startedOn > before)).map((investment) => investment.name),
      ],
    }
  })
}

/** Four or so even steps with round values that cover every total, lowest first. */
export function axisTicks(totals: number[]): number[] {
  let low = Math.min(...totals)
  let high = Math.max(...totals)
  // A line may leave zero out, but a small change should not look like a big one.
  const room = Math.max((high - low) * 0.1, Math.max(Math.abs(low), Math.abs(high)) * 0.05, 1)
  const floor = low
  const ceiling = high
  low -= room
  high += room
  if (floor >= 0 && low < 0) low = 0
  if (ceiling <= 0 && floor < 0 && high > 0) high = 0
  const rough = (high - low) / 4
  const unit = 10 ** Math.floor(Math.log10(rough))
  const step = [1, 2, 2.5, 5, 10].map((size) => size * unit).find((size) => size >= rough * 0.999)!
  const first = Math.floor(low / step)
  const count = Math.ceil(high / step) - first
  return Array.from({ length: count + 1 }, (_, index) => (first + index) * step)
}
