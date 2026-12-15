# Self-improvement: working rules

Rules for anyone changing this project, person or AI assistant. Each one comes from something that really happened.
Read them before planning a change, and use the checklist before a deploy.

The [constitution](../.specify/memory/constitution.md) comes first if the two disagree. How rules are added,
changed and removed is described in [recursive-self-improvement.md](recursive-self-improvement.md).
Codes such as R1 refer to the [2026-12-15 review](2026-12-15-recording-safety-review.md).

## Rules

### 1. Protect the recording first

A recording can't be repeated. A transcript can be made again.

- **Do:** for any change that touches recording, saving, uploading or sign-in, answer at each step: *if this fails,
  where is the audio?* "Nowhere" blocks the release.
- **Do:** never clear audio from one place until the next place has confirmed it.
- **Check:** all tests in [recording-safety.mjs](../frontend/tests/recording-safety.mjs) pass.
- **From:** R1, R2, R3

### 2. Test failures, not only success

- **Do:** for each thing the code depends on, test it missing, slow, refusing and broken halfway. Include the
  device itself: storage, a second tab, an expired sign-in, a double tap.
- **Do:** test exactly at a limit and just past it.
- **Check:** every new dependency or limit has at least one failure test.
- **From:** R1 to R7

### 3. See the test fail before you fix

- **Do:** write the test, run it on the unfixed code, then fix. A test that never failed proves little.
- **Do:** if you can't reproduce a problem, say "found by reading, not reproduced".
- **Check:** the review or commit message gives the result before and after.
- **From:** the method that worked in this review

### 4. Make the test setup match the real one

- **Do:** use separate addresses where the real system has them, the real security policy, and real clicks.
- **Do:** when a test fails, find out whether the app, the test or the measuring tool is wrong before changing code.
- **From:** T1, T2, T4

### 5. Look at the result

- **Do:** view screenshots at phone and desktop size. Passing tests don't show that something looks wrong.
- **Check:** each layout problem found this way becomes a test.
- **From:** P5

### 6. Finish the risky checks before the deploy

- **Do:** run the checks on the most important path first. Don't leave them as follow-up work for the owner.
- **Do:** if a check isn't possible, such as on a real iPhone, say so *before* asking for approval.
- **From:** 005 was deployed with one short recording test

### 7. Report what was not tested

- **Do:** next to "tests pass", list what they don't cover, and separate measured results from expectations.
- **Do:** report a missed goal as missed, even when it improved.
- **From:** P1, and the owner having to ask whether testing was thorough

### 8. Make changes to live data safe to undo

- **Do:** back up, preview, show the cost, get approval, apply, compare with the backup.
- **Do:** check what a copy, rename or delete triggers elsewhere.
- **Do:** save the output of anything slow or paid.
- **From:** P3, T3, and the folder upgrade

## Before every deploy

- [ ] Every offline check in the README passes, and the browser suite passes twice in a row
- [ ] Recording, saving, upload or sign-in changed? The question in rule 1 is answered for each step
- [ ] New failure tests were seen failing first
- [ ] Phone and desktop screenshots were looked at
- [ ] The Terraform plan was read: nothing unexpected is changed or destroyed
- [ ] The approval request lists what was not tested, the cost, and how to go back
- [ ] The owner approved this deploy

## After every deploy

- [ ] The live site and API answer, and the live setup matches the code
- [ ] If the recording path changed: a test recording went through the live system and was removed
- [ ] Anything surprising was written down (see [the loop](recursive-self-improvement.md#the-loop))
