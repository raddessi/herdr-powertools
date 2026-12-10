# Fork notes

This is a fork of `stefanoginella/herdr-powertools`. It carries changes upstream does not have yet, and offers them back upstream as pull requests. Each entry below is one change the fork carries. When upstream takes a change over, its entry leaves this file.

## Working days in the weekly pace (Agent Usage)

**What it does.** Agent Usage's weekly pace counts 08:00 to midnight on every day, so a person who does not work weekends sees an even-pace line that sits too low on weekdays, "N points over pace" that overstates the lead, and run-out forecasts ("runs dry Sun ~21:30") that assume weekend usage. Shared `agent-usage.workDays` (a list of `Date.getDay()` numbers, for example `[1, 2, 3, 4, 5]`) makes the other days add no usable time. Unset or invalid means every day, so nothing changes until it is set. The chart shades whole days off, and Copilot's monthly window follows the same days.

**Why we added it.** Weekend days counted as full usable days made the forecast and the pace misleading for a Monday to Friday week.

**How it works.** `pace.js` holds the day set (`setWorkDays`, `isWorkDay`, `workDaysSig`). `usableMsBetween` and `addUsableMs` skip a day off, `bends` drops its 08:00, and `evenAt` follows from `usableMsBetween`. `glance.applyWorkDays()` reads the shared value before every render and collection. The setting is part of the snapshot key (`rulesKey()` in `main.js`), so changing it recollects. `main.js` shades days off in `week()` and changes the chart note. Tests are in `pace.test.mjs`. Docs: `docs/usage.md` (Working days) and `docs/agents/usage.md`.
