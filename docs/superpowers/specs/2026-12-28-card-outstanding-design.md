# Outstanding before the bill date, and entered amounts that always win

Follows `2026-12-28-enter-card-bill-design.md` and replaces its rule that the higher figure stays.

**Agreed on 2026-12-28.**

- Before the bill date the card's button reads **Enter outstanding**, or **Edit outstanding** once saved. From the bill date on it reads **Enter bill** or **Edit bill**. An outstanding amount becomes the bill amount on the bill date. It follows the month on screen.
- The amount entered is the bill, even when the entries add up to more. Entries stay as records, except those below. Without an entered amount, the bill is the total of its entries.
- An entry added after an outstanding amount was entered, and before the bill date, is added on top of it. The bill is then an added-up one: its row says so and shows what was entered, and changing or deleting such an entry changes the bill, even later. Entries added from the bill date on do not change it. Entering the amount again starts from that amount.
- The Card bill due row says "Entered by you", "Outstanding entered by you" or "Added up from your entries".
- Deleting an entry lowers a bill that is added up, and leaves an entered one as it is. Deleting an entered bill goes back to the total of its entries. The delete step says which.
- Entries on an entered bill are paid together, once the whole bill is.
- An amount read from a PDF counts as entered, because it is checked before it is saved.

`supabase/migrations/20270105090000_entered_card_bills.sql` applies the same rules to Projected closing, net worth and Family, and adds new entries on top of an outstanding amount. The app and the database must both have it, or their totals differ when entries exceed the entered amount.
