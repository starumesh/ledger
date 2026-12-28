# Card EMIs

**Why:** A purchase turned into EMIs on a credit card is billed a little each month, and what is left of it blocks the card's limit. Ledger knew neither.

**Approved on 2026-12-28.**

## What it does

- **Add loan** in Settings asks what it is paid from, in one list of accounts and credit cards. An account gives an ordinary loan, which remembers it for paying EMIs. A credit card gives a card EMI: card, name, monthly EMI, months left and outstanding amount.
- Each month's EMI is added to the card's bill on its bill day and waits to be confirmed. It stops after the last month.
- The card on the ledger shows only what is available, with its EMIs taken off. Card health splits what is used into bills and purchases and what is left on EMIs, and says how much of a bill is EMIs. Settings shows the months left and when they close.

## Rules

- Available limit = limit − unpaid purchases already made − what is left on EMIs not billed yet. An EMI is either a purchase or part of what is left, never both.
- What is left falls evenly with each EMI. Left blank, the outstanding amount is EMI × months left.
- Months left counts the bills after today.
- A statement's own outstanding total is used as it is for its month, because banks include EMIs in it. Later purchases and payments change it, and EMIs billed later do not add to it again.
- An EMI does not count in months before the one it was added in.
- Family never shows what is left on one.
- Everything here is hidden until the database can store it.

## Approaches

1. **A repeating card entry that also knows what is left (chosen).** Bills, confirming and end dates already work.
2. A loan linked to a card. Its EMI would leave the bank as well as the card bill, and count twice.
3. The whole amount as one purchase. The first bill would be far too high.

## Left out

Turning a purchase that is already entered into EMIs. Until then, delete the purchase, or both count.
