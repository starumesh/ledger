export class AppError extends Error {
  readonly code: string

  constructor(message: string, code = 'app_error') {
    super(message)
    this.name = 'AppError'
    this.code = code
  }
}

export function mapSupabaseError(error: { message?: string; code?: string; status?: number }): AppError {
  const message = error.message ?? 'Request failed'
  if (/invalid login credentials/i.test(message)) return new AppError('Username or password is incorrect.', 'invalid_login')
  if (/email not confirmed/i.test(message)) {
    return new AppError('Sign-in did not start a session. This app does not wait on email confirmation.', 'session_missing')
  }
  if (/already registered|already been registered|user already exists/i.test(message)) {
    return new AppError('That username is already taken.', 'duplicate_username')
  }
  if (/username/i.test(message) && /unique|duplicate|taken/i.test(message)) {
    return new AppError('That username is already taken.', 'duplicate_username')
  }
  if (/failed to fetch|networkerror|network request failed/i.test(message)) {
    return new AppError('Cannot reach Supabase. Check the project URL and your connection.', 'network')
  }
  if (error.code === '42501' || /row-level security|permission denied/i.test(message)) {
    return new AppError('You do not have access to that record.', 'forbidden')
  }
  if (/function.*not found|404/.test(message) && /username-login/i.test(message)) {
    return new AppError('Username sign-in is not deployed yet. Deploy the username-login function.', 'username_login_unavailable')
  }
  return new AppError(message, error.code ?? 'supabase')
}

/** True when the database has not had the card purchase date migration applied yet. */
export function lacksPurchaseDate(error: { message?: string; code?: string }): boolean {
  return (error.code === 'PGRST204' || error.code === '42703') && /purchase_date/.test(error.message ?? '')
}
