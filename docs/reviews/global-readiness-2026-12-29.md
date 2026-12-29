# KinetiRx global pharmacy POS review — 2026-12-29

Reviewed the public marketing site at https://kinetirx.nodedr.com/, the local Raktim94/KinetiRx source, and a running preview of the real dashboard component with synthetic records. No production patient records or pharmacy transactions were accessed or changed. This is a scoped product/code review, not certification that all defects have been found or that any country’s legal requirements are met.

## Prioritized findings

| Priority | Issue | Finding |
| --- | --- | --- |
| P0 | [#13](https://github.com/Raktim94/KinetiRx/issues/13) | Checkout changes invoice, stock, dues and register through separate requests; needs an atomic, idempotent server transaction. |
| P1 | [#14](https://github.com/Raktim94/KinetiRx/issues/14) | GST/CGST/SGST assumptions need explicit country profiles rather than a currency-only switch. |
| P1 | [#15](https://github.com/Raktim94/KinetiRx/issues/15) | Store locale/timezone, translation, RTL and currency precision need app-wide support. |
| P1 | [#16](https://github.com/Raktim94/KinetiRx/issues/16) | Indian phone normalization and suffix matching can confuse international identities. |
| P1 | [#17](https://github.com/Raktim94/KinetiRx/issues/17) | Misleading dashboard figures, charts, navigation and visual hierarchy. Fixed in this change, pending release. |
| P1 | [#18](https://github.com/Raktim94/KinetiRx/issues/18) | Stable batch identity, server dispensing validation and recall handling need development. |
| P1 | [#19](https://github.com/Raktim94/KinetiRx/issues/19) | Optimistic writes need confirmed, failed and recoverable sync states. |
| P2 | [#20](https://github.com/Raktim94/KinetiRx/issues/20) | Unbounded record lists and a large initial JavaScript bundle need pagination, server summaries and code splitting. |
| P2 | [#21](https://github.com/Raktim94/KinetiRx/issues/21) | Website language and product-fit claims need clear international scope and limitations. |
| P1 | [#22](https://github.com/Raktim94/KinetiRx/issues/22) | Three dependency advisories were confirmed; upstream Dependabot updates now resolve all three. |

Each issue contains code evidence and acceptance criteria. Fix P0 checkout consistency before expanding real multi-counter deployments. Country support should be explicit and validated per market.

## Dashboard changes

- Today’s sales come from dated invoice totals when present; an older register and future sales cannot contaminate the result. The existing manual register total remains the fallback when there are no invoices.
- Customer credit, actual recorded sale payments and expected drawer cash are separate. Cash is labelled an estimate, not a physical count; signed deficits remain visible.
- Removed fabricated stock chart quantities and guessed purchase valuations. Named batch alerts distinguish expired stock, the next six months, missing expiry, zero stock and fractional low stock. Untracked services are excluded.
- The six-month horizon is anchored on the first day of the month, including at month end. The expiry and follow-up detail lists no longer use fixed dates from 2026; today’s sales drill-down filters its date.
- Inventory actions open the editable inventory screen. Buttons support keyboard focus and the sales/expense table provides a readable alternative to decorative charts.
- Dashboard currency rendering uses Intl and ISO codes, including zero/three-decimal currencies. This does not add app-wide timezone, tax or translation support.

## Design application

Applied [raktim-ranjit-design-skill v2.2.0](https://github.com/Raktim94/raktim-ranjit-design-skill/blob/main/SKILL.md). Mode: Operate; scope: dashboard screen redesign; variance 4, motion 1, density 7. The batch-attention queue is the signature feature. Existing blue action tokens and IBM Plex Sans are retained. Decorative glows, pulsing live claims, tiny chart labels and fabricated analytics were removed. Source routes and public props remain compatible.

## Verification

- Ten Node regression tests: stale/past/future dates; zero totals; invoice-versus-register totals; expired/current/edge/outside-horizon stock; service and untracked exclusions; fractional stock; payments and credit; expense dates; signed cash estimate.
- TypeScript check and production build passed. npm audit reports zero vulnerabilities after the upstream dependency updates.
- Mechanical design scan: Floor 0 FAIL, Reflex 0.
- Playwright preview captured at widths 375, 768, 1280, 1440 and 1920. No horizontal overflow was observed. Empty data, long medicine names, large KWD amounts, dark theme and reduced motion were exercised. Screenshots were inspected.
- Keyboard focus outline verified. New sale and editable inventory navigation exercised. Actual expiry/sales detail components tested with synthetic records.
- Sampled normal/muted/link text contrast against section surfaces: light 13.85 / 5.27 / 5.54; dark 12.62 / 6.05 / 5.65.
- A fresh-context source review found inventory navigation, cash-label and fractional-stock issues; corrected before delivery.

Not verified: authenticated production UI, a production release/deployment, backend checkout transactions, real peripheral devices, full accessibility conformance, Lighthouse, all global regulatory requirements, or disconnected checkout. The React application requires JavaScript; no JavaScript-disabled functionality is claimed. Existing large-bundle warning remains tracked in #20. The connected cash detail calculation now shares the same register-date cash estimate, removes invented fallback amounts, preserves signed deficits and explicitly distinguishes estimates from a physical count. The dashboard cash action opens the editable register.

## Screenshots

All records shown are synthetic local fixtures, not patient data.

![Dashboard, light theme](dashboard-light.png)

![Dashboard, dark theme](dashboard-dark.png)

![Dashboard, mobile with a large three-decimal currency amount](dashboard-mobile.png)
