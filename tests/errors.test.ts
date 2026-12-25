import { describe, expect, it } from 'vitest'
import { lacksPurchaseDate } from '../src/services/errors'

describe('missing purchase date column', () => {
  it('recognises a database without the column and no other failure', () => {
    expect(lacksPurchaseDate({ code: 'PGRST204', message: "Could not find the 'purchase_date' column of 'expenses' in the schema cache" })).toBe(true)
    expect(lacksPurchaseDate({ code: '42703', message: 'column "purchase_date" of relation "expenses" does not exist' })).toBe(true)
    expect(lacksPurchaseDate({ code: '22007', message: 'invalid input for purchase_date' })).toBe(false)
    expect(lacksPurchaseDate({ code: 'PGRST204', message: "Could not find the 'notes' column of 'expenses'" })).toBe(false)
  })
})
