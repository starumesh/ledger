import type { Investment, InvestmentKind } from './investments'

export type GuideId = 'savings' | 'fd' | 'rd' | 'post-office' | 'nsc' | 'kvp' | 'scss' | 'debt-fund' | 'equity-fund' | 'gold' | 'ppf' | 'sukanya' | 'epf' | 'nps' | 'stocks' | 'crypto'

/** Something true only for a while. After `until` the page stops showing it and points to the official page instead. */
export type GuideFact = { label: string; text: string; until: string }

export type GuidePage = {
  id: GuideId
  name: string
  group: string
  summary: string
  facts: GuideFact[]
  /** What the person should answer for themselves before choosing. */
  checks: string[]
  suits: string
  avoid: string
  sources: { name: string; url: string }[]
  /** The section that Add investment opens with. None for money that stays in a bank account. */
  adds?: { kind: InvestmentKind; section?: string }
}

/** When every page was last compared with its official pages. Change it only after doing that again. */
export const GUIDE_CHECKED = '2026-12-27'

/** KVP runs until the money doubles, which depends on its rate. About 10 years is close enough to say what fits. */
const KVP_MONTHS = 120

/** Tax rules can change with each Budget, from 1 April. */
const TAX_UNTIL = '2027-03-31'
const RULES_UNTIL = '2027-12-31'

const rule = (label: string, text: string, until = RULES_UNTIL): GuideFact => ({ label, text, until })
const tax = (text: string) => rule('Tax', text, TAX_UNTIL)
/** The guide never quotes an interest rate. They change often, so people are sent to whoever sets or pays them. */
const rate = (who: string, where = 'the official page below, or ask your bank or post office') => rule('Interest rate', `${who} Check today’s rate on ${where}.`)
const FIXED_BY_GOVERNMENT = 'Set by the government, which can change it every 3 months for new deposits.'
const MOVES_WITH_GOVERNMENT = 'Set by the government, which can change it every 3 months for your whole balance.'

const INDIA_POST = { name: 'India Post: savings schemes and rates', url: 'https://www.indiapost.gov.in/banking-services/savings' }
const NSI = (name: string, path: string) => ({ name: `National Savings Institute: ${name}`, url: `https://www.nsiindia.gov.in/${path}` })
const DICGC = { name: 'Deposit insurance: common questions', url: 'https://www.dicgc.org.in/FAQs' }
const AMFI = { name: 'Mutual fund association: types of fund', url: 'https://www.amfiindia.com/investor/knowledge-center-info?zoneName=CategorizationOfMutualFundSchemes' }
const TAX = { name: 'Income Tax Department', url: 'https://www.incometaxindia.gov.in' }

const INSURED = 'Insured up to ₹5 lakh for each person in each bank, with interest counted in that limit.'
const GOVERNMENT = 'Backed by the Government of India.'
const TAXED = 'Interest is taxed at your income tax rate.'

export const GUIDE_GROUPS = ['Easy to reach', 'Fixed return for a set time', 'Value moves with the market', 'Long-term and retirement']

export const GUIDE: GuidePage[] = [
  {
    id: 'savings', name: 'Savings account', group: 'Easy to reach',
    summary: 'Money in your bank account that you can use at any time.',
    facts: [
      rule('Getting the money out', 'At any time, at no cost.'),
      rule('How it earns', 'Interest at a rate your bank sets, usually lower than a fixed deposit. Ask your bank for today’s rate.'),
      rule('Can the value fall?', 'No.'),
      rule('If the bank fails', INSURED),
      tax('Interest is taxed at your income tax rate. Part of it may be exempt.'),
    ],
    checks: ['What rate does your bank pay today?', 'Is there a minimum balance, and a charge for going below it?', 'Is your total in this bank under ₹5 lakh?'],
    suits: 'Emergency money, and goals a few months away.', avoid: 'Money you will not need for years. Rising prices can outpace the interest.',
    sources: [DICGC],
  },
  {
    id: 'fd', name: 'Fixed deposit (FD)', group: 'Fixed return for a set time',
    summary: 'Money left with a bank for a set time, at a rate fixed on the day you open it.',
    facts: [
      rule('Getting the money out', 'At maturity. Many can be broken early for a lower rate, but some cannot be broken at all.'),
      rule('How it earns', 'Fixed interest. Each bank sets its own rates, so ask a few banks on the same day and compare.'),
      rule('Can the value fall?', 'No. The rate stays the same until maturity.'),
      rule('If the bank fails', INSURED),
      tax(TAXED),
    ],
    checks: ['Does it mature before you need the money?', 'Can you break it early, and what does that cost?', 'Is your total in this bank under ₹5 lakh, with interest?', 'What is left after tax and rising prices?'],
    suits: 'Money you already have, for a goal with a known date.', avoid: 'Money you may need any day, unless the deposit can be broken early.',
    sources: [DICGC, TAX], adds: { kind: 'fd' },
  },
  {
    id: 'rd', name: 'Recurring deposit (RD)', group: 'Fixed return for a set time',
    summary: 'The same amount saved every month, at a fixed rate.',
    facts: [
      rule('Getting the money out', 'At maturity. Banks often start at 12 months and may take a small part of the interest if you leave early. A post office RD runs for 5 years and can be closed after 3, but then earns only the savings account rate.'),
      rule('How it earns', 'Fixed interest on each monthly deposit. Banks set their own rates, so ask yours, or the post office, for today’s rate.'),
      rule('Can the value fall?', 'No.'),
      rule('If the bank fails', `${INSURED} A post office RD is backed by the Government of India.`),
      tax(TAXED),
    ],
    checks: ['Can you pay the same amount every month?', 'What happens if you miss a month?', 'Does it end before you need the money?'],
    suits: 'Building up to a goal from your monthly income.', avoid: 'Goals less than a year away, or income that changes a lot.',
    sources: [NSI('recurring deposit rules', 'writereaddata/SchemeRules/RECURRINGDEPOSITSCHEMERule.pdf'), DICGC], adds: { kind: 'rd' },
  },
  {
    id: 'post-office', name: 'Post office time deposit', group: 'Fixed return for a set time',
    summary: 'A fixed deposit with the post office for 1, 2, 3 or 5 years.',
    facts: [
      rate(FIXED_BY_GOVERNMENT, 'the official page below, or ask at the post office'),
      rule('Getting the money out', 'At maturity. Nothing can come out in the first 6 months. After that you can close it for a lower rate.'),
      rule('Can the value fall?', 'No.'),
      rule('Who stands behind it', GOVERNMENT),
      rule('Limits', 'From ₹1,000, with no upper limit.'),
      tax(TAXED),
    ],
    checks: ['Does a 1, 2, 3 or 5 year term end before your date?', 'Is a bank paying more for the same time?', 'Can you reach the post office when it matures?'],
    suits: 'Goals 1 to 5 years away, with no worry about a bank failing.', avoid: 'Money you may need within a year.',
    sources: [INDIA_POST, NSI('time deposit rules', 'writereaddata/SchemeRules/TimeDepositSchemeRule.pdf')], adds: { kind: 'fd' },
  },
  {
    id: 'nsc', name: 'National Savings Certificate (NSC)', group: 'Fixed return for a set time',
    summary: 'A 5 year government certificate that pays everything at the end.',
    facts: [
      rate(FIXED_BY_GOVERNMENT),
      rule('Getting the money out', 'After 5 years. It can close early only in a few cases, such as the holder’s death or a court order.'),
      rule('Can the value fall?', 'No.'),
      rule('Who stands behind it', GOVERNMENT),
      rule('Limits', 'From ₹1,000, with no upper limit.'),
      tax('The tax treatment of the interest and the deposit depends on your tax regime. Check it before you count on a tax benefit.'),
    ],
    checks: ['Are you sure you will not need this money for 5 years?', 'Which tax regime do you use?', 'Do you have emergency money kept elsewhere?'],
    suits: 'A one-time amount for a goal more than 5 years away.', avoid: 'Any goal sooner than 5 years.',
    sources: [INDIA_POST, NSI('NSC rules', 'writereaddata/SchemeRules/NationalSavingsCertificatesRule.pdf')], adds: { kind: 'nsc' },
  },
  {
    id: 'kvp', name: 'Kisan Vikas Patra (KVP)', group: 'Fixed return for a set time',
    summary: 'A government certificate that doubles your money at maturity. Anyone can buy it, not only farmers.',
    facts: [
      rate(FIXED_BY_GOVERNMENT),
      rule('Getting the money out', 'When it has doubled, which takes about 10 years. The exact time depends on the rate on the day you buy. You can close it after 2 years and 6 months, for less.'),
      rule('Can the value fall?', 'No.'),
      rule('Who stands behind it', GOVERNMENT),
      rule('Limits', 'From ₹1,000, with no upper limit.'),
      tax('Check how the interest is taxed before you buy.'),
    ],
    checks: ['Can this money stay put for about 10 years?', 'Would a shorter deposit at a similar rate suit you better?'],
    suits: 'A one-time amount for a goal about 10 years away.', avoid: 'Money you may need in the first 2 years and 6 months.',
    sources: [INDIA_POST, NSI('KVP rules', 'InternalPage.aspx?Id_Pk=170')], adds: { kind: 'other', section: 'Kisan Vikas Patra (KVP)' },
  },
  {
    id: 'scss', name: 'Senior Citizens’ Savings Scheme', group: 'Fixed return for a set time',
    summary: 'A 5 year government deposit for older people that pays interest every 3 months.',
    facts: [
      rate(FIXED_BY_GOVERNMENT),
      rule('Who can open it', 'People aged 60 or over. Some who retired early can open it from 55, and retired defence staff from 50.'),
      rule('Getting the money out', 'After 5 years. Leaving after 1 year costs 1.5% of the deposit, and after 2 years 1%.'),
      rule('Can the value fall?', 'No.'),
      rule('Who stands behind it', GOVERNMENT),
      rule('Limits', 'From ₹1,000 up to ₹30 lakh for each person.'),
      tax(TAXED),
    ],
    checks: ['Do you meet the age rule?', 'Do you want the interest paid out, rather than added up?', 'Can the deposit stay for 5 years?'],
    suits: 'Regular income after retirement.', avoid: 'Growing money for a goal, since the interest is paid out.',
    sources: [INDIA_POST, NSI('all schemes and limits', 'InternalPage.aspx?Id_Pk=27')], adds: { kind: 'other', section: 'Senior Citizens’ Savings Scheme' },
  },
  {
    id: 'debt-fund', name: 'Debt and liquid funds', group: 'Value moves with the market',
    summary: 'Mutual funds that lend to governments and companies. Liquid funds lend for up to 91 days, so they move the least.',
    facts: [
      rule('Getting the money out', 'Most can be sold on any working day, with the money usually in your bank in 1 to 3 working days. Some charge for leaving early.'),
      rule('How it earns', 'From the interest on what the fund holds, less its yearly charge. Nothing is promised.'),
      rule('Can the value fall?', 'Yes. Funds that lend for longer, or to weaker companies, can fall more.'),
      rule('If something goes wrong', 'There is no insurance. Your money is in what the fund holds, and you carry its losses.'),
      tax('For most debt funds bought since April 2023, gains are taxed at your income tax rate, however long you hold them.'),
    ],
    checks: ['How long are the loans this fund holds?', 'Who does it lend to?', 'What does it charge each year, and is it a direct or a regular plan?', 'Is there a charge for leaving early?'],
    suits: 'Money you want to reach within days, if small falls are fine.', avoid: 'Money that must not fall at all.',
    sources: [AMFI, TAX], adds: { kind: 'sip' },
  },
  {
    id: 'equity-fund', name: 'Index and other equity funds', group: 'Value moves with the market',
    summary: 'Mutual funds that hold shares of many companies. An index fund simply follows a list such as the Nifty 50.',
    facts: [
      rule('Getting the money out', 'Most can be sold on any working day, with the money usually in your bank in 1 to 3 working days. Tax-saving (ELSS) funds lock each payment for 3 years.'),
      rule('How it earns', 'From the rise in share prices and dividends, less its yearly charge. Nothing is promised.'),
      rule('Can the value fall?', 'Yes, sharply, and it can take years to recover.'),
      rule('If something goes wrong', 'There is no insurance. You carry the losses.'),
      tax('Gains are taxed at 20% if you sell within 12 months. After that, gains above ₹1.25 lakh in a year are taxed at 12.5%.'),
    ],
    checks: ['Could you wait if it fell by a third just before your date?', 'What does the fund charge each year?', 'Is it a direct plan, or a regular plan that pays a seller?', 'When will you move the money somewhere steadier as your date gets close?'],
    suits: 'Goals at least 5 years away, when you can wait out a fall.', avoid: 'Emergency money, or a goal with a date that cannot move.',
    sources: [AMFI, TAX], adds: { kind: 'sip' },
  },
  {
    id: 'gold', name: 'Gold funds (ETF)', group: 'Value moves with the market',
    summary: 'A fund that holds gold. You own units instead of coins or jewellery.',
    facts: [
      rule('Getting the money out', 'Sold on the stock exchange on any trading day. You need a demat account.'),
      rule('How it earns', 'Only from a rise in the gold price. It pays no interest.'),
      rule('Can the value fall?', 'Yes. Gold can stay low for years.'),
      rule('If something goes wrong', 'There is no insurance. You carry the losses.'),
      tax('Gains are taxed, and the rate depends on how long you held the units. Check the current rule.'),
      rule('Government gold bonds', 'No new Sovereign Gold Bonds have been sold since February 2024. Older ones can still be bought from other people on the stock exchange.', TAX_UNTIL),
    ],
    checks: ['What does the fund charge each year?', 'How much of your money is already in gold or jewellery?', 'Are there enough buyers and sellers for this fund each day?'],
    suits: 'A small part of longer goals, or buying gold later.', avoid: 'Short goals, or your whole pot.',
    sources: [AMFI, TAX], adds: { kind: 'other', section: 'Gold' },
  },
  {
    id: 'ppf', name: 'Public Provident Fund (PPF)', group: 'Long-term and retirement',
    summary: 'A 15 year government savings account with a yearly limit.',
    facts: [
      rate(MOVES_WITH_GOVERNMENT),
      rule('Getting the money out', '15 years after the end of the year you open it. Part can come out from the 7th year, once a year.'),
      rule('Can the value fall?', 'No.'),
      rule('Who stands behind it', GOVERNMENT),
      rule('Limits', '₹500 to ₹1.5 lakh a year. One account for each person, and no joint accounts.'),
      tax('The interest is tax-free. Deposits lower your taxable income only under the old tax regime.'),
    ],
    checks: ['Can this money stay for 15 years?', 'Have you already used this year’s ₹1.5 lakh limit?', 'Can you pay in at least ₹500 every year?'],
    suits: 'Retirement, and goals 15 or more years away.', avoid: 'Goals sooner than that, unless your account is already old.',
    sources: [INDIA_POST, NSI('PPF rules', 'InternalPage.aspx?Id_Pk=169')], adds: { kind: 'ppf' },
  },
  {
    id: 'sukanya', name: 'Sukanya Samriddhi', group: 'Long-term and retirement',
    summary: 'A government savings account for a daughter’s education and marriage.',
    facts: [
      rate(MOVES_WITH_GOVERNMENT),
      rule('Who can open it', 'A parent or guardian, for a girl under 10.'),
      rule('Getting the money out', '21 years after opening. Up to half can come out for education once she is 18 or has passed class 10. It can close early for her marriage from 18.'),
      rule('Can the value fall?', 'No.'),
      rule('Who stands behind it', GOVERNMENT),
      rule('Limits', '₹250 to ₹1.5 lakh a year, for the first 15 years.'),
      tax('The interest is tax-free. Deposits lower your taxable income only under the old tax regime.'),
    ],
    checks: ['Is she under 10 today?', 'Will half the money be enough when college starts?', 'Can you pay in every year for 15 years?'],
    suits: 'A young daughter’s education or marriage.', avoid: 'Any other goal.',
    sources: [INDIA_POST, NSI('Sukanya rules', 'writereaddata/SchemeRules/SukanyaSamriddhiAccountSchemeRule.pdf')], adds: { kind: 'other', section: 'Sukanya Samriddhi' },
  },
  {
    id: 'epf', name: 'Provident fund (EPF)', group: 'Long-term and retirement',
    summary: 'Retirement savings from your salary, with your employer paying in too.',
    facts: [
      rule('Who can have it', 'People whose employer is part of the scheme. You cannot open it yourself.'),
      rule('Getting the money out', 'Mostly at retirement. After 12 months as a member, part can come out for needs such as illness, education, marriage or a home. A share must stay in, and that share and the wait after leaving a job are being changed.', TAX_UNTIL),
      rule('How it earns', 'Interest at a rate announced once a year. Check it on the official page below.'),
      rule('Can the value fall?', 'No.'),
      tax('Leaving before 5 years of service, or paying in large amounts, can bring tax. Check before you withdraw.'),
    ],
    checks: ['Are your account number (UAN), bank and Aadhaar details up to date?', 'Did you move your balance over from your last job?', 'What would a withdrawal now take from your retirement?'],
    suits: 'Retirement.', avoid: 'Counting on it for a goal before retirement.',
    sources: [{ name: 'EPFO', url: 'https://www.epfindia.gov.in' }], adds: { kind: 'epf' },
  },
  {
    id: 'nps', name: 'National Pension System (NPS)', group: 'Long-term and retirement',
    summary: 'A retirement account that you invest in shares and bonds.',
    facts: [
      rule('Getting the money out', 'From age 60 or after 15 years, whichever comes first. If you have more than ₹12 lakh by then, at least 20% must buy a regular pension. Leaving sooner means at least 80% must, unless the amount is small.'),
      rule('How it earns', 'From the shares and bonds you choose, less charges. Nothing is promised.'),
      rule('Can the value fall?', 'Yes, more so the more you keep in shares.'),
      rule('Who watches over it', 'The government’s pension regulator. The value is not guaranteed.'),
      tax('Part of what you take out may be taxed, and the pension is taxed as income.'),
    ],
    checks: ['Are you happy for part of it to become a pension?', 'How much do you want in shares?', 'Does your employer pay in?'],
    suits: 'Retirement.', avoid: 'Any goal before retirement.',
    sources: [{ name: 'Pension regulator: rules for leaving', url: 'https://www.pib.gov.in/PressReleasePage.aspx?PRID=2206763&reg=3&lang=1' }], adds: { kind: 'other', section: 'National Pension System (NPS)' },
  },
  {
    id: 'stocks', name: 'Shares of a company', group: 'Value moves with the market',
    summary: 'Owning a part of one company. This guide explains them but never matches them to a pot.',
    facts: [
      rule('Getting the money out', 'Sold on the stock exchange on any trading day, if there are buyers.'),
      rule('How it earns', 'From a rise in the price, and dividends if the company pays them.'),
      rule('Can the value fall?', 'Yes, even to nothing if the company fails.'),
      tax('Gains are taxed at 20% if you sell within 12 months. After that, gains above ₹1.25 lakh in a year are taxed at 12.5%.'),
    ],
    checks: ['Do you understand how the company makes money?', 'How much of your money is in this one company?', 'Is the person suggesting it registered with SEBI?'],
    suits: 'Money you can afford to lose, after your goals are covered.', avoid: 'Any pot with a date.',
    sources: [{ name: 'SEBI investor site', url: 'https://investor.sebi.gov.in' }, TAX], adds: { kind: 'stocks' },
  },
  {
    id: 'crypto', name: 'Crypto', group: 'Value moves with the market',
    summary: 'Digital coins such as Bitcoin. This guide explains them but never matches them to a pot.',
    facts: [
      rule('Getting the money out', 'Through an exchange, if it is working and allows withdrawals.'),
      rule('Can the value fall?', 'Yes, very quickly, and even to nothing.'),
      rule('If something goes wrong', 'There is no insurance, and little protection if an exchange fails or is hacked.'),
      tax('Gains are taxed at a flat 30%, and a loss cannot lower the tax on anything else.'),
    ],
    checks: ['Could you lose all of this money?', 'Who holds the coins, you or the exchange?', 'Have you kept a record of each trade for tax?'],
    suits: 'Only money you can afford to lose.', avoid: 'Any pot.',
    sources: [TAX], adds: { kind: 'crypto' },
  },
]

export const guidePage = (id: GuideId): GuidePage => GUIDE.find((page) => page.id === id)!

/** Whether a fact can still be shown as it stands. */
export const isCurrent = (fact: GuideFact, today: string) => fact.until >= today

const holds = (text: string, ...words: string[]) => words.some((word) => text.includes(word))

/** The page about something the person holds, or null when the guide has none. */
export function guideFor(investment: Pick<Investment, 'kind' | 'section' | 'name' | 'institution'>): GuideId | null {
  const text = `${investment.section} ${investment.name}`.toLowerCase()
  switch (investment.kind) {
    case 'fd': return holds(`${text} ${investment.institution.toLowerCase()}`, 'post office') ? 'post-office' : 'fd'
    case 'sip': return holds(text, 'gold') ? 'gold' : holds(text, 'liquid', 'debt', 'overnight', 'gilt', 'money market', 'bond') ? 'debt-fund' : 'equity-fund'
    case 'bonds': return null
    case 'other': return holds(text, 'gold') ? 'gold' : holds(text, 'national pension', 'nps') ? 'nps' : holds(text, 'sukanya') ? 'sukanya'
      : holds(text, 'senior citizen', 'scss') ? 'scss' : holds(text, 'kisan vikas', 'kvp') ? 'kvp' : null
    default: return investment.kind
  }
}

/** What a pot needs. `targetDate` is empty when it has none. */
export type PotNeed = { targetDate: string; left: bigint; perYear: bigint; canFall: boolean; mayNeedEarly: boolean }

export type Match = { id: GuideId; fits: boolean; why: string; note?: string }

/** A date some months later, on the last day of the month when that day does not exist. */
export function monthsAfter(date: string, months: number): string {
  const [year, month, day] = date.split('-').map(Number)
  const last = new Date(Date.UTC(year, month - 1 + months + 1, 0))
  return `${last.toISOString().slice(0, 8)}${String(Math.min(day, last.getUTCDate())).padStart(2, '0')}`
}

const LAKH = 1_00_000_00n
/** Paise. */
const INSURED_LIMIT = 5n * LAKH
const YEARLY_LIMIT = 150_000_00n

/**
 * Every type in the guide that a pot could use, the steadiest first and then by how soon the money can come out.
 * All that fit are listed and none is called best. The app shows information, and must not recommend a product.
 */
export function matchPot(need: PotNeed, today: string): Match[] {
  const { targetDate, canFall, mayNeedEarly } = need
  const lasts = (months: number) => targetDate >= monthsAfter(today, months)
  const yes = (id: GuideId, why: string, note?: string): Match => ({ id, fits: true, why, note })
  const no = (id: GuideId, why: string): Match => ({ id, fits: false, why })
  const noDate = 'Add a target date to the pot to see if this fits.'
  /** For types that keep the money until a set day. */
  const locked = (id: GuideId, months: number, lock: string, why: string, note?: string) =>
    !targetDate ? no(id, noDate) : mayNeedEarly ? no(id, `${lock} You may need the money sooner.`) : lasts(months) ? yes(id, why, note) : no(id, `${lock} That is past your date.`)
  const moving = (id: GuideId, months: number, short: string, why: string) =>
    !canFall ? no(id, 'Its value can fall.') : months && !targetDate ? no(id, noDate) : months && mayNeedEarly ? no(id, 'You could have to sell after a fall if you need the money early.') : months && !lasts(months) ? no(id, short) : yes(id, why)

  // PPF counts its 15 years from the end of the financial year it is opened in.
  const [year, month] = today.split('-').map(Number)
  const ppfEnds = `${year + (month > 3 ? 1 : 0) + 15}-03-31`
  const yearly = need.perYear > YEARLY_LIMIT ? 'It takes up to ₹1.5 lakh a year, which is less than this pot needs.' : undefined

  return [
    yes('savings', 'You can use it at any time. It usually earns the least.', need.left > INSURED_LIMIT ? 'Only ₹5 lakh in each bank is insured.' : undefined),
    yes('fd', targetDate && !mayNeedEarly ? 'For money you already have. Choose one that matures before your date.' : 'For money you already have. Choose one that can be broken early, and check the cost.', need.left > INSURED_LIMIT ? 'Only ₹5 lakh in each bank is insured, with interest.' : undefined),
    locked('rd', 12, 'Usually runs for at least 12 months.', 'For saving every month. Choose one that ends before your date.'),
    locked('post-office', 12, 'Runs for at least 1 year.', `For money you already have. ${lasts(60) ? 'Terms of 1, 2, 3 and 5 years' : lasts(36) ? 'Terms of 1, 2 and 3 years' : lasts(24) ? 'Terms of 1 and 2 years' : 'The 1 year term'} would end in time.`),
    locked('scss', 60, 'Runs for 5 years.', 'For people aged 60 or over, and some who retired early. The interest is paid out every 3 months.', need.left > 30n * LAKH ? 'It takes up to ₹30 lakh.' : undefined),
    locked('nsc', 60, 'Locked for 5 years.', 'For money you already have. It pays everything after 5 years.'),
    locked('kvp', KVP_MONTHS, 'Takes about 10 years.', 'For money you already have. It doubles in about 10 years.'),
    !targetDate ? no('ppf', noDate) : mayNeedEarly ? no('ppf', 'Locked for 15 years. You may need the money sooner.') : targetDate >= ppfEnds ? yes('ppf', 'Pay in as you like each year, for 15 years.', yearly) : no('ppf', 'A new account is locked for 15 years. That is past your date.'),
    locked('sukanya', 252, 'Runs for 21 years. Up to half can come out for a daughter’s education once she is 18.', 'Only for a girl under 10. You pay in for the first 15 years.', yearly),
    moving('debt-fund', 0, '', 'Usually in your bank within days. Liquid funds move the least.'),
    moving('gold', 12, 'Your date is too close to wait out a fall.', 'Follows the gold price, and pays no interest.'),
    moving('equity-fund', 60, 'Under 5 years may be too short to recover from a fall.', 'More time to recover from a fall, but nothing is promised.'),
    moving('nps', 180, 'Made for retirement. Leaving before 15 years or age 60 puts most of it into a pension.', 'Only for retirement. Part of it may have to become a pension.'),
  ]
}
