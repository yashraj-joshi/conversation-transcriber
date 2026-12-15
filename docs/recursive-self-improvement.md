# Recursive self-improvement: improving the rules

[self-improvement.md](self-improvement.md) improves the product. This document improves *that* document, and itself:
it decides when a rule is added, whether it works, and when it goes.

It is a habit, not automation. Nothing here runs by itself. A person or an AI assistant follows it, and the owner
approves every change to the rules.

## The loop

Run it after every deploy, and after any problem that reached the live app.

1. **Collect.** What surprised us? Include problems caught late, wrong tests, questions the owner had to ask, and
   work done twice. If nothing did, add a line to the log and stop.
2. **Trace.** For each one, ask *why did our way of working let this through?*, not only *what was the bug?*
3. **Match with the rules.**

   | Finding | Action |
   |---|---|
   | No rule covers it | Consider a new rule |
   | A rule covers it but wasn't followed | Make the rule easier to follow: shorter, earlier, or an automatic test |
   | A rule was followed and it still happened | The rule is wrong or too vague. Rewrite it |
   | A rule cost time and caught nothing | Consider removing it |

4. **Change as little as possible.** Prefer, in this order: an automatic test, a checklist line, a rule, a paragraph.
5. **Predict.** Write in the log what the change should improve and how we will know.
6. **Check the last prediction.** Did the previous change do what it promised? If not, undo or rewrite it. This step
   makes the loop recursive: the method is tested like the product.

## What makes a good rule

- It comes from a real event and links to it.
- It says what to do, in a way that someone else could check.
- It applies to more than one bug. A single bug needs a test, not a rule.
- It fits in a few lines.

## Limits

These keep the loop from making things worse. Changing this section needs the owner's explicit approval.

1. **The owner decides.** An assistant may propose changes to the rules. It may not adopt them alone, and approval of
   a rule is never approval of a deploy, a cost or a deletion.
2. **Never pass by lowering the bar.** Don't weaken or delete a test, limit or checklist line to make something pass.
   If a test is wrong, show why first.
3. **Safety rules only get stronger** without the owner's approval: protecting recordings, privacy, and asking before
   changes to live data.
4. **At most 10 rules.** To add an eleventh, merge or remove one. Rules nobody can remember aren't followed.
5. **One level is enough.** This document covers its own changes. Don't add a third one.
6. **Product first.** If the loop takes longer than about half an hour, write down the rest and stop.

## Measures

Few, and taken from things that already exist. They are for spotting a direction, not a score to chase.

| Measure | Why | 2026-12-15 |
|---|---|---|
| Recordings lost | The one that matters most | 0 known |
| Recording failure tests passing on the live code | Is the live app as safe as we can make it? | 5 of 13, then 13 of 13 after the fixes |
| Problems found after a deploy that a test could have found before it | Do we look early enough? | 7 (R1 to R7) |
| Important gaps the owner had to ask about | Do we report honestly and early? | 1 |
| Number of rules | Is the list still usable? | 8 of 10 |

## Log

Newest first. One entry per run of the loop.

### 2026-12-15: first run

- **Collected:** 8 of 13 recording tests failed on the live code; two wrong tests of our own; one paid test run twice;
  the owner had to ask whether testing was thorough.
- **Traced to:** testing followed what was new (playback), not what would hurt most if it broke (recording). Checks
  on the recording path were planned for after the deploy.
- **Changed:** wrote rules 1 to 8 and the checklists. Added 13 recording tests to the normal browser suite, so rule 1
  doesn't depend on memory.
- **Prediction:** the next release that touches recording, saving, upload or sign-in has no problem found after the
  deploy that one of these tests or rules would have caught.
- **Check at:** the next such deploy. The first one, the recording fixes themselves (T045), went live the same day with
  the checklist followed and no problem found so far.
- **Unsure about:** whether 8 rules is already too many. If one hasn't been useful after three runs, merge or
  remove it.

### Template

```text
### YYYY-MM-DD: <what prompted it>
- Last prediction: held / didn't hold, because …
- Collected:
- Traced to:
- Changed:
- Prediction:
- Check at:
- Unsure about:
```
