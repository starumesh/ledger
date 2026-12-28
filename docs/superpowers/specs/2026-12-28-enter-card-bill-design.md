# Enter a card's total bill from the card

**Why:** A card's due looks as if it can only come from entered purchases. A total can already be typed, but only through "Enter the figures without a file" inside Upload statement, where nobody looks for it.

**Approved on 2026-12-28.** `2026-12-28-card-outstanding-design.md` came later. It replaces the rule below that the higher figure stays, and adds the outstanding amount.

## What it does

- Each credit card at the top of the ledger has an **Enter bill** button. It opens a short form for that card with **Total due** and **Due date**. The date starts as the card's due date in the month on screen.
- When a total is saved for that card and month, typed or read from a PDF, the button reads **Edit bill** and the form opens with the saved figures.
- Before saving, the form says what the due becomes and how much of it is already entered as purchases.
- Saving shows a message with Undo. The bill is paid with a Card bill payment, as before.

## Rules

- Totals do not change. Purchases count towards the total. If they add up to more, the higher figure stays.
- The due date must be in the month on screen, so editing never leaves a second bill in another month.
- Editing keeps the statement date and outstanding amount that a PDF gave.
- The button is hidden while bills cannot be stored.
- Upload statement works as before. No database change.

## Approaches

1. **Button on the card (chosen).** It sits where the missing due is noticed.
2. "Card bill" type in the Add entry form. Easy to confuse with Card bill payment.
3. The typed total always wins over purchases. Changes the totals in the app and the database, so it was left out.

## Build

- `src/domain/statements.ts`: `cardBillNotes` and `cardBillProblems`, tested in `tests/statementUploads.test.ts`.
- `src/views/cardBillSheet.tsx`: the form. It shares saving and undo with `src/views/statementSheet.tsx`.
- `src/views/ledger/deck.tsx` and `index.tsx`: the button and opening the form.
- `tests/browser/cardBill.spec.ts`: enter, edit, undo and a date outside the month.
- `src/styles.css` and `src/components/screenChange.ts`: pop-ups opened under the top bar and the phone's tabs, which hid Save bill. The slide between screens caused it, so its layer now exists only while a screen slides.
