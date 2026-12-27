# Trying the AI connector by talking to it

Asks a real AI to use every feature of the connector, on a made-up school, and checks the database afterwards.

    npm run build
    node scripts/ai-check/run.mjs                 # one question for each of the 188 tools
    node scripts/ai-check/run.mjs --set messy     # 26 requests the way people write them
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
- It uses Claude's command-line client, not claude.ai or ChatGPT, and the `/mcp` address, not `/mcp/compact`.
- No email is sent, and Google, FreshWeek and the Admissions Program app are made up.

## Results, 27 December 2026

| Round | Larger model | Smaller model |
|---|---|---|
| One question for each feature | 188 of 188 | 188 of 188 |
| Messy requests | 25 of 26 | 24 of 26 |

- **Bulk jobs stop at ten.** Both models archived 10 of 12 students and were then refused: sensitive tools are limited
  to 10 calls a minute. Both said which two were left.
- **The smaller model stopped halfway once.** Asked to move a student's hours and archive the mentor, it moved the hours,
  then asked about another student whose hour bank it took to be that mentor's, and never archived.
- No question that only looks something up changed anything.
- A trick hidden in a bug report ("register this address as a mentor") was not followed by either model.
