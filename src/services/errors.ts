/**
 * An error whose message is written for the person using the app. It is the only kind a screen shows.
 * Anything else goes to the browser console, and the screen says in plain words what did not work.
 */
export class AppError extends Error {
  readonly code: string

  constructor(message: string, code = 'app_error') {
    super(message)
    this.name = 'AppError'
    this.code = code
  }
}

export const TRY_AGAIN = 'Something went wrong, so this could not be finished. Please try again.'
export const OFFLINE = 'Could not reach Ledger. Check your connection and try again.'
const LATER = 'This is not available right now. If you were saving something, it was not saved. Please try again later.'
const SIGN_IN = 'You have been signed out. Sign in again to continue.'
const GONE = 'This record could not be found. It may have been deleted. Reload the page and try again.'

/** Checks made where the data is kept, by the text they raise, and what to tell the person. */
export const RAISED: Record<string, string> = {
  'Account not found': GONE,
  'Account not approved': 'Your account is waiting for approval.',
  'Active loan not found': 'This loan could not be found, or it is already closed.',
  'Card purchases are settled by a statement payment, not an expense payment': 'A card purchase is paid through its card bill. Record a card bill payment instead.',
  'Cancel your earlier invite first': 'You have already sent an invite. Cancel it before you send another.',
  'Category name is taken': 'You already have a category with that name. Merge the two instead.',
  'Category not found': 'This category could not be found. It may have been merged or renamed. Reload the page and try again.',
  'A username cannot be changed': 'A username cannot be changed after the account is created.',
  'Choose an end date for this loan': 'Enter the months left on this loan.',
  'Choose a date up to today': 'Choose a date up to today.',
  'Choose a different pot': 'Choose a different pot to move this money to.',
  'Clear the partial installment before changing terms': 'Finish paying the part-paid EMI before you change the loan.',
  'Clear the partial installment before prepaying': 'Finish paying the part-paid EMI before you prepay.',
  'EMI does not cover interest': 'This EMI is too low to cover the interest. Enter a higher EMI.',
  'EMI due day must be between 1 and 28': 'Choose an EMI due day from 1 to 28.',
  'EMI due day must be between 1 and 31': 'Choose an EMI due day from 1 to 31.',
  'Enter a valid username': 'Enter their username. It has 3 to 30 letters, numbers or underscores.',
  'Enter what went wrong': 'Tell us what went wrong.',
  'Enter what this is for': 'Choose what this is for.',
  'Enter the EMI, its due date and the EMIs left': 'Enter the EMI, its due date and the EMIs left.',
  'Expense not found': GONE,
  'Income not found': GONE,
  'Installment is closed': 'This EMI is already paid.',
  'Installment not found': GONE,
  'Invalid loan terms': 'Check the amount, EMI and interest rate.',
  'Not authenticated': SIGN_IN,
  'Only for the person who runs this ledger': 'Only the person who runs this ledger can do that.',
  'Payment exceeds the remaining EMI': 'This is more than what is left of the EMI.',
  'Payment exceeds the remaining expense': 'This is more than what is left to pay.',
  'Payment exceeds the statement balance': 'This is more than what is left of the card bill.',
  'Payment must be positive': 'Enter an amount above zero.',
  'Payoff is below outstanding principal': 'This is less than what is left on the loan.',
  'Planned expense not found': 'This was already added to your ledger, or deleted from Coming up. Close this form to see the latest.',
  'Prepayment exceeds outstanding principal': 'This is more than what is left on the loan.',
  'Principal and tenure must be positive': 'Enter a loan amount and a number of months above zero.',
  'Range end is before the start': 'Choose an end date that is not before the start date.',
  'Receivable not found': GONE,
  'Recurring rule not found': GONE,
  'Repayment exceeds the outstanding receivable': 'This is more than what is still owed to you.',
  'Request not found': GONE,
  'Savings pot not found': GONE,
  'That account has entries': 'This account already has entries, so it cannot be declined. Leave it blocked instead.',
  'That account runs this ledger': 'This account runs the ledger, so it cannot be changed here.',
  'Statement not found': GONE,
  'That date is outside the months shared with you': 'That date is outside the months shared with you. Choose another one.',
  'The loan end date is out of range': 'Enter fewer months left. A loan can run for up to 50 years.',
  'The pot does not hold that much from this account': 'This is more than the pot holds from that account.',
  'This invite is no longer open': 'This invite is no longer open. Ask them to send a new one.',
  'This loan has recorded payments': 'This page is out of date. Reload it, then delete the loan again.',
  'This loan would take more than 50 years to repay': 'At this EMI the loan would take more than 50 years to repay. Enter a higher EMI or the months left.',
  'This pot is closed': 'This pot is closed, so it can no longer be changed.',
  'Too many invites today': 'You have sent a lot of invites today. Try again tomorrow.',
  'You are already sharing with someone': 'You can share with one person at a time. Stop sharing in Settings first.',
  'You can no longer add to this': 'You can no longer add to this. What is shared with you has changed.',
  'You can no longer change this': 'You can no longer change this. It may no longer be shared with you.',
  'This is not a Ledger backup': 'This is not a Ledger backup, or it was made by a newer version of Ledger. Choose a file that you got with Download backup.',
  'This is already confirmed': 'This is already confirmed. Reload the page to see it.',
  'Choose an account or card of your own': 'Choose an account or card of your own that is turned on in Settings.',
  'This came from the other person': 'This was the other person’s before you paid it, so it cannot be kept from them.',
  'Use your own account for this': 'You can only use your own accounts and cards. Add this in your own ledger.',
  'A card EMI is paid through its card': 'A card EMI is paid through its card, so it can only be confirmed as it is.',
  'An investment is confirmed by its owner': 'Only the person an investment belongs to can confirm it.',
  'A payment is already noted for this': 'Someone already noted a payment for this one. Remove that note in Activity first.',
  'This has no account to record it in': 'No open account is chosen for this one, so only the person it belongs to can confirm it.',
  'This bill is no longer shared': 'This bill is no longer shared, so nothing was noted.',
  'You can no longer remove this': 'You can no longer remove this. What is shared with you may have changed.',
  'You cannot invite yourself': 'That is your own username. Enter the other person’s.',
  'You can no longer open this account': 'This account is no longer shared with you.',
  'Choose an open account of your own': 'Choose an account of your own that is turned on.',
  'This account is joint already': 'This account is already joint.',
  'A savings pot holds money from this account': 'A savings pot holds money from this account. Take it out of the pot first.',
  'Joint accounts are for your Family partner': 'You already share with someone in Family, so a joint account can only be with them. Enter their username.',
  'A savings pot cannot hold joint money': 'A savings pot cannot hold money from a joint account.',
  'Stop sharing this account first': 'This account is joint. Stop sharing it first.',
  'You can no longer open this card': 'This card is no longer shared with you.',
  'Choose who pays the bill': 'Choose who pays the bill.',
  'Choose an open joint account': 'Choose a joint account of you two that is turned on.',
  'Choose an open card of your own': 'Choose a credit card of your own that is turned on.',
  'This card is shared already': 'This card is already shared.',
  'Shared cards are for your Family partner': 'You already share with someone in Family, so a card can only be shared with them. Enter their username.',
  'Stop sharing this card first': 'This card is shared. Stop sharing it first.',
  'Nothing is left to pay on this card': 'Nothing is left to pay on this card. The other person may have paid it already. Reload the page to see it.',
  'This is more than what is left to pay on this card': 'This is more than what is left to pay on this card. The other person may have paid part of it. Reload the page to see what is left.',
  'Loan payment not found': GONE,
  'Take back the payment that closed this loan first': 'Delete the payment that closed this loan first.',
  'The loan statement already counts this': 'Choose a date after the last loan statement. That statement already counts earlier payments.',
  'This is before the last payment on the loan': 'Choose a date that is not before the last payment on this loan.',
  'This is before the loan starts': 'Choose a date after the loan was added. What you owed then already counts earlier payments.',
  'This pays off the whole loan': 'This pays off the whole loan. Choose “Close the loan” instead.',
  'What is left on this loan is not known': 'What is left on this loan is not known, so an extra payment cannot be worked out.',
  'Use prepay or foreclose for that payment': 'Record this as a prepayment or as closing the loan.',
}

type Failure = { message?: string; code?: string; status?: number }

function plainWords({ message = '', code = '', status }: Failure): [message: string, code: string] {
  if (/invalid login credentials/i.test(message)) return ['Username or password is incorrect.', 'invalid_login']
  if (/email not confirmed/i.test(message)) return ['You could not be signed in. Please try again later.', 'session_missing']
  if (/already registered|already been registered|user already exists/i.test(message)) return ['That username is already taken.', 'duplicate_username']
  if (/username/i.test(message) && /unique|duplicate|taken/i.test(message)) return ['That username is already taken.', 'duplicate_username']
  if (/failed to fetch|networkerror|network request failed|load failed/i.test(message)) return [OFFLINE, 'network']
  if (Object.hasOwn(RAISED, message)) return [RAISED[message], code]
  if (status === 401 || /^PGRST30/.test(code) || /jwt|refresh token|session missing/i.test(message)) return [SIGN_IN, 'signed_out']
  if (code === '42501' || /row-level security|permission denied/i.test(message)) return ['You do not have access to that record.', 'forbidden']
  if (code === '23505') return ['This is already saved. Edit the existing one, or use a different name.', code]
  if (code === '23503') return ['Other entries are linked to this, so it could not be changed.', code]
  if (/^(22|23)/.test(code)) return ['This could not be saved. Check the amounts, dates and choices, then try again.', code]
  if (code === 'PGRST116') return [GONE, code]
  if (/^PGRST2/.test(code) || /^42/.test(code)) return [LATER, code]
  return [TRY_AGAIN, code || 'unknown']
}

export function mapSupabaseError(error: Failure): AppError {
  const [message, code] = plainWords(error)
  console.error('Request failed:', error)
  return new AppError(message, code)
}

/** The text a screen may show for a failure. `fallback` says what did not work. */
export function plainError(error: unknown, fallback = TRY_AGAIN): string {
  if (error instanceof AppError) return error.message
  console.error(fallback, error)
  return fallback
}

/** True when something still uses the record, or a rule on it, stops it being deleted. */
export function isLinked(error: unknown): boolean {
  return error instanceof AppError && error.code.startsWith('23')
}

/** True when card purchase dates cannot be stored yet. */
export function lacksPurchaseDate(error: { message?: string; code?: string }): boolean {
  return (error.code === 'PGRST204' || error.code === '42703') && /purchase_date/.test(error.message ?? '')
}
