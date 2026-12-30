# Engineer Network

An operations manager types a goal, for example *"Find 20 reliable solar installers near Warangal and get them to join us."* The system makes a plan, finds real businesses in public sources, checks them against each other, scores them, and writes a campaign for each group. A person approves. Only then can a message go to a tester, who joins on a mobile page and sees the leaderboard of the district.

This is a hiring assignment. It is not an official Claro Energy product, and it contacts nobody except people who agreed to test it.

- [Product and design note](docs/design-note.pdf)
- [AI report](docs/ai-report.pdf)

## Run it on a laptop

You need Node 22 or newer. No database to install.

```bash
npm install
cp .env.example .env      # set the two passwords and ANTHROPIC_API_KEY
npm run build
npm start                 # http://localhost:3400, log in as "admin" or "reviewer"
```

Three ways to try it without a key:

```bash
npm test                  # all tests, no internet needed
npm run demo              # http://localhost:3401, the real screens with an invented town and a scripted AI (login "admin", password "demo")
npm run local-ai          # http://localhost:3400, real sources with a small model on your laptop
```

The last one needs [Ollama](https://ollama.com) and `ollama pull qwen3.5:4b` once. It is free and good for trying every step, but slow, and a small model makes many mistakes. Its results are kept in a separate database.

Hand lookups (see below) can be sent from files: `npm run lookups`, or `npm run lookups -- https://the-site` for the hosted app.

## How it works

```mermaid
flowchart LR
  G[Goal] --> P[Planner]
  P --> S[Scout]
  S --> R[Reader]
  R --> DB[(Records and evidence)]
  DB --> A[Analyst]
  A --> SC[Score by fixed rules]
  SC --> C[Campaign manager]
  C --> T[Translator checks the regional text]
  T --> H{A person approves}
  H --> J[Join page and leaderboard]
  J --> L[Learner]
  L -->|suggestions, a person picks| C
```

| Agent | What it does | What it cannot do |
|---|---|---|
| Planner | Goal → districts, sources, number of leads | Use a source or district that is not in our list |
| Scout | Chooses which source to open next | See raw page text |
| Reader | Raw text → clean records | Use any tool. What is not on the page is thrown away |
| Analyst | Compares sources, opens the company website, notes mismatches | Give points |
| Campaign manager | Groups leads, writes offer and messages | Go over a limit, approve, send |
| Translator | Translates the regional text back, so a manager can check it | See the English original |
| Learner | Suggests changes from the results | Change a campaign by itself |

The order of the steps is fixed in code ([runs.ts](src/server/runs.ts)). Every finished stage is saved, so a goal that stops goes on from there. Lists and firms that are done are not paid twice.

**Pages open at once.** The browser keeps every answer while the tab is open. A page shows what is kept, asks the server again in the background and changes only when the new answer is there. The other pages are read ahead, with several answers in one request. Closing the tab or logging out deletes what was kept ([memory.ts](src/web/memory.ts)).

## Where to change things

| I want to change… | File |
|---|---|
| Budget, limit per engineer, offer items, score points, AI spending limit | [src/shared/policy.ts](src/shared/policy.ts) |
| A source, or add one | [src/server/sources.ts](src/server/sources.ts) |
| What the AI is told | [prompts/](prompts) |
| How the trust score is worked out | [src/core/score.ts](src/core/score.ts) |
| When two records are the same business | [src/core/match.ts](src/core/match.ts) |
| What a message may not say | [src/core/lint.ts](src/core/lint.ts) |
| Texts of the join page | [src/shared/join-text.ts](src/shared/join-text.ts) |
| Login, passwords, who may do what | [src/server/auth.ts](src/server/auth.ts), [src/server/people.ts](src/server/people.ts) |

A **lower** money limit needs only `policy.ts`. A **higher** one also needs a new migration in `netlify/database/migrations`, because the database refuses more than ₹50,000 and ₹1,000 by itself.

## Rules built into the code

- **Money.** ₹50,000 per goal and ₹1,000 per engineer are checked when a campaign is written, edited and approved, and again by the database itself. When all places are taken, nobody can join any more.
- **Approval.** Editing an approved campaign makes it a draft again. The system has no way to send a message. It opens WhatsApp with the text, and a person sends it to a tester.
- **Web text is data.** The agent that reads pages has no tools. Its answers are checked against the page. Text that tries to give orders is logged.
- **Evidence.** Every fact has a source link, a quote and a saved copy.
- **Polite reading.** robots.txt, a clear name, a pause between calls. No CAPTCHA is bypassed: such sites are looked up by a person on the Lookups page and marked "looked up by hand".
- **Accounts.** One per person, in the database, so each approval shows who made it. Passwords are kept only as salted scrypt hashes. A new password or a removed account ends the open sessions at once. Only an admin manages people and can delete all data by hand.
- **Private people.** Rows of a register that are only a person's name are left out. No Aadhaar, PAN or bank details. The leaderboard shows a first name only, and only with consent.
- **Deletion.** All collected data is deleted 30 days after the review date, by a daily job or by an admin. Without a date it is deleted 60 days after the first goal.
- **AI spending.** $0.75 per goal and $3 in 24 hours, then the work stops. After a daily stop it can go on the next day. After 20 web searches a goal goes on without search. On free hosting credits there is one more stop at $1 in 30 days, with your own Anthropic key `AI_MONTH_LIMIT` sets one. Deleting the data does not set these limits back to zero.

## Tests

`npm test` runs 213 tests, also on every push: offer limits, score, matching, saved portal pages, honest messages, made-up records, a page with hidden orders, sites that are down, an AI that forgets a source or opens the wrong one, a whole goal with a scripted AI, two approvals at the same moment, joining, privacy of the leaderboard, accounts, deletion and what the browser keeps.

The Goa vendor list from the assignment was the check for the PDF reader: all 49 firms are read correctly, also with addresses over two or three lines, two phone numbers in one cell and five empty addresses. The automatic test uses a small invented list with the same difficulties, because real firms do not belong in the code.

## Put it online

The repository is ready for Netlify: site, functions, database and AI access come from [netlify.toml](netlify.toml) and the `netlify` folder.

1. Connect the repository to a new Netlify project.
2. Set `ADMIN_PASSWORD` and `REVIEWER_PASSWORD` as environment variables. Set `ANTHROPIC_API_KEY` too, or leave it out to use Netlify's AI Gateway.
3. Deploy. The database tables are created by the deploy.
4. Log in as `admin` and add the others on the People page.

The two passwords are used once: the first login makes the accounts `admin` (Claro Admin) and `reviewer` (Claro Reviewer) from them. After that they are changed in the app. If the only admin password is lost, delete that row in the table `users`, and the next login makes the account from `ADMIN_PASSWORD` again.

On Netlify's free plan the AI and the hosting share 300 credits a month, and at zero the site goes offline. That is why the app stops the AI at $1 in 30 days when it runs on the gateway. `AI_MONTH_LIMIT` changes this, up to $1.20. With your own Anthropic key the AI does not use these credits, and `AI_MONTH_LIMIT` is the only monthly stop. When a key is wrong, expired or out of credit, the goal stops at once with Claude's own message and can go on later.

Netlify puts a quiet server to sleep, and waking it takes about three seconds. [warm.mts](netlify/functions/warm.mts) keeps it awake from 8:30 to 21:25 in India. It does not touch the database and needs less than half a credit a day.

The planner and the campaign manager use Claude Opus 5.6, which needs an account with normal 30-day data retention. Everything that reads many pages uses Claude Haiku 5.5. Both can be changed with `MODEL_SMART` and `MODEL_FAST`.

## Known limits

- PM Surya Ghar does not let programs in. A person opens the vendor list of a district, saves the page and gives the file to the Lookups page, which takes about 3 minutes. Without it a goal still runs, but no firm can reach "verified", because only this list shows finished installations.
- The hosted app runs in the US, and the TGNPDCL site does not answer from there. Its PDF was added by hand on the Lookups page. On a laptop in India the program reads it by itself.
- Some company websites are built in the browser with JavaScript. The program sees only their title. It says so and asks a person to open the site, it does not claim that the phone is missing there.
- I found no vendor list of the state with contacts for Andhra Pradesh and Madhya Pradesh. Goals there use the Udyam register, company websites and hand lookups, so fewer firms reach "verified".
- The Telugu, Hindi and Marathi texts were not read by a native speaker yet.
- The unit costs of the offer items are my assumptions.
