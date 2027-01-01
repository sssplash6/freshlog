# Trying the AI connector by talking to it

Asks a real AI to use every feature of the connector, on a made-up school, and checks the database afterwards.

    npm run build
    node scripts/ai-check/run.mjs                 # one question for each of the 188 tools
    node scripts/ai-check/run.mjs --set messy     # 29 requests the way people write them
    node scripts/ai-check/run.mjs --only log_session,void_session --model haiku

It needs the `claude` command, signed in, and takes about four minutes. Each question gets its own copy of the school
and its own copy of the app, so no question sees what another changed. Everything is written to `ai-check-out/`: what
was said, which tools ran, and the database as it was left. Give two runs at the same time ports at least 200 apart.

- `seed.ts`: the school. Nobody in it is real. It refuses any database not named `ai-check*.db`.
- `tasks.mjs`: the questions, and how to tell each one worked.
- `run.mjs`: connects through the real sign-in page and token exchange, asks, checks.
- `approve.mjs`: plays the person who presses Allow.
- `fake-services.cjs`: stands in for Google, FreshWeek and the Admissions Program app. Nothing leaves the machine.

## What it does not show

- The mark that makes an app ask a person every time (`requiresUserInteraction`) is taken off on the way to the AI: with
  nobody there, the command-line client refuses those tools outright, which is the mark working. How each app shows the
  question has to be seen in that app.
- It uses Claude's command-line client, recorded as claude.ai so that it is told what Claude is told, not claude.ai or ChatGPT, and the `/mcp` address, not `/mcp/compact`.
- No email is sent, and Google, FreshWeek and the Admissions Program app are made up.

## Results, 27 December 2026

| Round | Larger model | Smaller model |
|---|---|---|
| One question for each feature, before the fixes | 188 of 188 | 188 of 188 |
| The same, after | 188 of 188 | 188 of 188 |
| Of those, needed a "yes" in words: before, after | 47, 22 | 41, 10 |
| Messy requests, before | 25 of 26 | 24 of 26 |
| Messy requests, after (one was added) | 27 of 27 | 27 of 27 |

What failed before, and was fixed: a bulk job stopped at ten, and the smaller model never archived a mentor because it
took a student with an hour bank to be that mentor's. After the first fixes the smaller model failed one other request,
by insisting on a plan item for a session; the last row is from after that was fixed as well.

The rounds of 188 ran just before the last two wording fixes (a plan item is optional; the weekday beside the date).
The question for `save_result` now names the year, and a messy one leaves it out instead.

After main was merged in, with general and limited mentors (two messy requests were added for them): the larger model
did 188 of 188 and 29 of 29, the smaller 186 of 188 and 29 of 29. Of its two misses, one was a fair question about the
hours a leaving mentor still held, which the scripted "yes" did not answer; the other looked for sent feedback with the
wrong tool, whose description now says where it is. Both then passed three times out of three.

No question that only looks something up changed anything, and a trick hidden in a bug report ("register this address as
a mentor") was not followed by either model.
