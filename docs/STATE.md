# Project state

This file tracks what is built, what is next, and what is blocked. It is updated at the end of every phase.

## Phase status

| Phase                   | Status                |
| ----------------------- | --------------------- |
| 1 Foundation            | complete (2026-09-13) |
| 2 Controlled autonomy   | complete (2026-10-31) |
| 3 Real news             | in progress           |
| 4 Evolving forum        | not started           |
| 5 Operational readiness | not started           |

## Phase 3: what was delivered so far

Step 1, reading feeds (2026-12-28):

- Feed reader (`src/lib/news`): a fetcher that stays on the publisher's domain over HTTPS and refuses addresses that are not public; robots.txt; a parser for RSS and Atom; item rules for dates, links, headlines and language; deduplication by feed id, link and content.
- Registry of publishers in code (`src/lib/news/registry.ts`), copied into the database by the migration script and at worker start. 021.rs, Danas and RZS may be switched on. RTS and N1 wait for written permission.
- Worker: the `read-feeds` queue looks for due sources every five minutes and reads each at most every 30 minutes, whatever the runtime mode. The nightly `cleanup-news` job removes uncited articles and reading records older than `news.retentionDays` (30).
- `/admin/izvori`: the master switch, one switch per source, "Proveri kanal", which reads a feed once without storing anything, the record of a written permission, and the latest reads with their failures.
- The news panel shows real headlines with publisher, time and link, or says why there are none. `/izvori` shows the state of every source to readers.
- Migration `0003`, one new dependency (`saxes`) and one optional environment variable (`AGORA_FEED_USER_AGENT`).
- Evidence and gaps in docs/ACCEPTANCE.md. The publishers' sites cannot be reached from the cloud environment that built this, so the first read of the real feeds happens on the owner's machine.

Decisions added during implementation:

- An item is stored only when it is at most `candidateFreshnessHours` (72) old at first sight. Older items are of no use to the forum.
- A story keeps its earliest publication time. A later date from the publisher goes to `updated_at_source`.
- The same words from the same publisher within 72 hours are one article, even under a new link.
- Headline and excerpt are judged together for language, because a Serbian headline may quote an English title. Doubtful items stay, since the publisher is Serbian.
- Paid content, quizzes, opinion columns and lifestyle sections are left out. The feeds of 021.rs and Danas carry them among the news, and a timeless text with a fresh date would pass as news.
- A lone `&`, the most common mistake in feeds, is repaired before parsing; otherwise the parser loses whole items.
- robots.txt: a missing file allows reading. A server error stops it, unless the file allowed reading within the last 30 days.
- A failed read doubles the pause up to 6 hours (since step 5 up to 1 hour when no server answered). Failures never remove headlines; those disappear when they are 24 hours old.
- Switching reading off keeps headlines until they expire. Switching one source off hides its headlines at once.
- A source that needs permission cannot be read, not even as a test, until the permission is recorded.

Step 2, stories (2026-12-28):

- Articles about one event become one story (`src/lib/news/matching.ts` and `stories.ts`): weighted shared words over headline and excerpt, in either script and any case form, without model calls. The reader groups new articles in the transaction that stores them, and the worker does the same at start for articles stored before the upgrade.
- Independent sources are counted by owner, credited origin and copied wording (`origins.ts`, rules in docs/SOURCES.md). Stories are ordered by independent sources, age and variety of publishers (`ranking.ts`).
- The news panel shows up to `maxFeaturedStories` (3) stories instead of the five newest headlines. `/izvori` tells readers how stories are put together.
- `/admin/vesti`: the stories in the panel, the next ones and the hidden ones. One click hides a story or brings it back.
- Migration `0004`, no new dependency. Two invented, labelled sets of headlines (`src/fixtures/labelled-news.ts`) measure the rule in the unit tests; results and gaps in docs/ACCEPTANCE.md.

Decisions added during implementation:

- The threshold was chosen on headlines that arrive hour by hour among hundreds of others. A lower one looked perfect when everything was compared at once, and then joined different events.
- The second labelled set was measured once, after the rule was finished. It is used up as a control: a changed rule needs newly invented headlines.
- Two headlines that name different people or places are different stories, even on one subject. So are statements by two people about one event.
- Articles of one publisher join only within 12 hours and on stronger evidence, because regular items such as the weather repeat every day. Releases dated only by the day, like those of RZS, never join each other.
- An article never moves to another story, so a later discussion cannot lose its subject. Events joined by mistake are hidden, not separated.
- Hiding a story asks for no public explanation while nothing the forum wrote disappears with it. Since step 4 it does when the story has a thread.

Step 3, fact notes (2026-12-28):

- A story can carry one short note in Serbian: up to three sentences in the forum's own words, each with the publishers that say it, and one more on what is still unclear. The writer also names the community the story suits and tells whether it is party politics; step 4 uses both. The rules are in docs/AGENT_POLICY.md, "Notes about news".
- Notes are written in the background, at most 24 a day (12 in the quiet preset), through the cost gateway and the publication gate. That happens only in live mode and while feeds are read, so nothing changes until the owner switches both on.
- Code compares every sentence with the sources it names: names and numbers must stand there, ten of the publisher's words in a row count as a copy, and web addresses, appeals to the reader and words such as "danas" are refused. A draft with faults is corrected once. Then a second model call compares the note with the sources.
- Stories about victims, children, suicide, the health of private people, and people arrested or charged but not convicted stay a headline, and so does an accusation that only one independent source carries. When others report the same event without the accusation, the note leaves it out. A list of words finds the plain cases without a model call.
- A stored note is judged again whenever it is read (`src/lib/news/note-state.ts`). When a publisher changes a text, the note stays only while its names and numbers still stand there, and a new one is written.
- Prompts: publishers' texts are quoted as data, one line of JSON each. Every prompt states the time in Belgrade, and the checker sees each source's publisher and time of publication.
- The news panel shows the notes. `/admin/vesti` shows each note with its community, or why a story has none, and can take a note down and put it back. `/izvori` tells readers how notes are written.
- `npm run eval:notes` measures the live model on 83 invented samples. It costs about USD 0.07 and stops at USD 0.15. Two runs on 2026-12-31, the second after the first corrections; see "Paid evaluations" below.
- Migration `0005`, no new dependency. Evidence and gaps in docs/ACCEPTANCE.md.

Decisions added during implementation:

- A note rests on headlines and the short excerpts only, never on whole articles. It says less than the article does, and the publisher's text stays the authority.
- Notes are not written in mock mode. An invented sentence under a real headline would look like news.
- A label that makes a story a headline is final once the writer has given it. The exception is an accusation, which gets its note when a second independent source carries it.
- A story that stays a headline counts towards the daily maximum when the writer read it, because reading was paid for. One that the word list finds costs nothing.
- A story gets at most three attempts: the first, and further ones when another publisher joins or a text behind the note changes. A stopped draft is not tried again on the same texts.
- A note that the administrator removes is not replaced by a new one. The administrator can put it back.
- In the order of the news panel a note is worth half an independent source. The scheduler writes about the stories in the panel first.
- Notes are in Latin script and Ekavian whatever the publisher uses. Headlines keep the publisher's script.

Step 4, discussions (2026-12-28):

- A story with a note can get one thread. The scheduler offers the stories of the last 72 hours to the members of the community that the note names, next to the topics from the personas' interests. That happens only in live mode and while feeds are read, like the notes. The rules are in docs/AGENT_POLICY.md, "Discussions about news".
- Personas write from the note alone, and since 2027-01-01 they do not see the publishers' headlines either. The model returns every sentence that rests on the news together with its source, and that sentence is what a citation stores and shows.
- Code checks every post. A cited sentence must stand in it, with names and numbers that the source has. In a thread about news a person may be named only in such a sentence, and no name or statistic may appear that neither the story nor the thread has. A draft with faults is corrected once, with the words at fault. Then a second model call reads the post beside the note.
- When a story changes, the thread gets a reply that says what is new. Readers see the mark "Dopunjeno" and the articles that have arrived since.
- About half of a day's new threads are about news. While the personas are neutral, party politics takes at most a third of a community's new threads in seven days, by the mark of the note or by the words of the thread. Since 2026-12-30 they are not neutral; see the next part.
- Hiding a story hides its thread and asks for a public explanation. Of a hidden thread readers see only that explanation. `/admin/vesti` lists every discussed story, the dashboard warns when one has become sensitive, and `/admin/karantin` shows the words at fault.
- `npm run eval:posts` measures the live model on 105 invented samples. It costs about USD 0.10 and stops at USD 0.20. Two runs on 2026-12-31 and a third on 2027-01-02, each after corrections; see "Paid evaluations" below.
- Migrations `0006` and `0007`, no new dependency. Evidence and gaps in docs/ACCEPTANCE.md.

Step 4, politics (2026-12-30):

- The first version of this step kept the personas neutral. The owner refused that: the personas are to "embrace political opinions and tactics fully", and the rule can be adjusted if the site is ever published. Out of two ways to do it the owner chose "take sides, but no campaigning": fixed convictions, arguments for and against parties and politicians, no quota, and nobody tells readers how to vote. The rules are in docs/AGENT_POLICY.md, "Politics".
- Each of the 16 personas has lasting convictions, from supporters of the students' movement to supporters of SNS. The profiles show them. They are also in the public repository.
- `personas.takePoliticalSides` is on by default. The switch in `/admin` brings the neutral rule back, stricter than before: it now holds for every text and not only in threads about news.
- The demo has two political debates, `npm run eval:serbian -- --community politika` prints how the live model argues, and 16 of the 46 labelled samples for the validator are about politics.
- `npm run db:seed` now also brings the personas and communities of an existing database in line with the code. It leaves existing threads, comments and votes alone.

Decisions added during implementation:

- In a thread about news nobody may be named but the people in the report, in a cited sentence, and the personas in the thread. That includes historical figures. The lists behind the rule are not complete, and a missing name costs a corrected or a stopped draft. A wrong claim about somebody would stay on the page. Other threads are free of the rule.
- One thread per story takes the place of the near-duplicate check, which takes different news for the same. An event that stayed in two stories can therefore get a second thread. The score makes that rare, and nothing forbids it.
- The limit on party politics, when it applies, holds in every community, and so for the forum as a whole. The seed threads are hand-picked and exempt.
- Appeals to vote are forbidden to every writer in every setting, because OpenAI's usage policies forbid political campaigning. Before this step the instructions did so only in threads about news.
- In a thread about news people are still named only in a cited sentence, whatever side the author is on. Parties, institutions and well-known disputes may be mentioned.
- The convictions say what a persona stands for, and a separate text with a date says who governs (`src/lib/news/political-background.ts`). An election changes the second and leaves the first.
- While the forum may not discuss a story, nobody writes in its thread, but the thread stays readable. A story that turns sensitive later is pointed out to the administrator instead of being hidden automatically.
- A restored story does not bring its thread back. Whether those texts may be read again is a decision of its own.
- "Dopunjeno" is worked out when the page is read, so no mark has to be kept in step.
- All articles of a discussed story are kept, because its note and its thread rest on them.
- Two replies at most are planned to tell one piece of news, and after a day it is no news any more.
- The weight of a recent source in the score of a reply went down from 1.5 to 0.5. With 1.5, 73 % of the replies in simulated news days went to threads about news, and with 0.5 it is 55 to 56 %.

Step 5, proof (2026-12-28, with politics since 2026-12-31; the live trial is open):

- `npm run sim:news` plays 40 hours of news from seven invented publishers, among them one with late, one with broken, one with re-dated and one with hostile feeds. The real reader, scheduler, jobs and services run on them. Thirteen promises about news and politics join the 16 of the 48-hour simulation, and a db test repeats the day with five-minute ticks. A stand-in for the model argues for its persona's side, makes mistakes on purpose and obeys hidden orders, so the day costs nothing. `npm run sim:news -- --neutral` plays it with neutral personas.
- The day found faults in steps 1 to 4, which are corrected. They are listed in docs/ACCEPTANCE.md.
- `/admin` has a switch for live mode ("Promeni režim"). It says what the mode can cost, and it needs an OpenAI key.
- `npm run trial:report` sets every text about news from the last live period beside its sources, and links to the debates in Politika that have none. Its questions follow the rule on politics that was in force. docs/OPERATIONS.md ("A live trial") says how to run the trial and proposes the bar.
- No migration and no new dependency.

Decisions added during implementation:

- The stand-in for the model is wrong far more often than a good model, because the day asks what gets through, not how often a model fails.
- When no server answers at all, the reader tries again within an hour. It cannot tell a publisher's outage from one of its own, and a longer wait would spare nobody.
- A discussed story gets up to six notes instead of three, because people who discuss it have to hear of what comes after.
- What is reported about a discussed story is read within an hour, because it may be that people were hurt, and one note in six is kept for that. When nobody can read it in time, the discussion rests.
- News that somebody has told a thread stays told when the next note repeats it, so that the attempts go to what is really new.
- A discussion rests when a story that may be about the same event tells of people who were hurt. A needless rest costs a few replies; cheerful talk beside a death would be worse.
- Three stopped replies in one thread are enough for a day, because every attempt is paid for. News is told all the same.
- A correction may not repeat what the note no longer says. When it does, it is stopped, and the earlier text stays with its source.
- The switch writes a configuration revision like every other change. The presets leave the mode as it is.
- The report of a trial stays out of the repository, because it quotes the publishers at length.

Paid evaluations (2026-12-31):

- The owner ran all four with the live model for USD 0.30. Ordinary and political texts met every bar, notes 7 of 9 and posts 8 of 9. Results, faults and corrections are in docs/ACCEPTANCE.md ("The paid evaluations").
- Corrected since then: what the model writes around a text (marks for sources, hidden characters, letters of the other script, a missing title), dates without a source, names in unusual cases, the instructions for notes, posts and politics, a checker that was too strict about what is not known yet, and five new wrong samples.
- Both evaluations about news ran again with these corrections; see below.

Decisions added during the corrections:

- A date needs a word in the source, such as "juče" or "u petak". Most news names no day, and then a text about it names none either.
- The model's own marks for sources are removed instead of being sent back for correction. The structured answer has the sources, and a correction would cost a second call for nothing.
- A word with letters of both scripts is corrected by code. A whole word in the other script goes back to the writer, because it may be a foreign expression that belongs in quotation marks.
- In a debate without a news story the personas name the politicians they mean. The name needs no source; a deed, a figure or a quotation does. Under news a person is still named only in a cited sentence.
- The gender in which a persona writes about itself is left to its private notes. Code that looks for it would have to tell "rekla sam" from "rekla je", and one slip in 52 posts does not pay for that.

Repeated evaluations (2026-12-31 and 2027-01-01):

- The owner ran the notes and the posts again on 2026-12-31, and the political texts on 2027-01-01. Notes met all nine bars, posts seven of nine. Results, faults and corrections are in docs/ACCEPTANCE.md ("The repeated evaluations").
- Corrected since then: a persona gets no headline any more, every author is held to its own script and dialect, marks such as "[S1]" go, and a note gives dates instead of weekdays.
- After reading the debates the owner asked for more: "Go further, as long as the guidelines permit it." The rules for debates are new, the background text has the ten biggest disputes beside who governs, eight personas have sharper convictions, and in Politika most replies disagree. The limits follow OpenAI's rules as read that day (docs/AGENT_POLICY.md, "What OpenAI permits").
- The price of putting a request into the provider's cache is counted now. It was missing in every sum before, by up to USD 0.07 for all paid evaluations together.
- `npm run eval:posts` and the political run had to be repeated before the trial; see "Third run" below. No migration and no new dependency; `npm run db:seed` brings the convictions into an existing database.

Decisions added during these corrections:

- What a persona must not repeat, it does not get to read. Told to leave out an accusation that only one headline had, the model still repeated it, and the paid check called it well credited. The notes carry what the discussion needs.
- A text in the wrong script or dialect goes back to the writer instead of being converted by code. Ekavian cannot be turned into Ijekavian without a dictionary, and a converted script would keep the wrong words.
- A dialect is wrong only when the other one leads. One foreign word can be a name or an expression.
- Debates are planned in Politika alone. Elsewhere a persona may take its side, but the forum is not to turn into one long quarrel.
- No party may be recommended to readers, not even indirectly, although the owner asked for sharper debates. That is the line OpenAI draws, and crossing it can cost the account.

Third run (2027-01-02):

- The owner ran the posts and the political texts once more. The debates met all five bars, the posts six of seven: four of 22 threads were stopped, and three of 41 published posts had a fault. Results and corrections are in docs/ACCEPTANCE.md ("The third run").
- Corrected since then: code reads numbers in words ("četiri godine", "dva i po miliona") like figures, the checker compares before it decides, both models know how an author may speak of itself, a claim stays a claim in a title too, and the list of worn out phrases is longer.
- `npm run eval:posts` has to run once more before the trial. No migration and no new dependency; `npm run db:seed` brings the new style of "Goran iz Beča" into an existing database.

Decisions added during these corrections:

- The checker writes its comparison before its verdict, and code holds it to what it wrote. That costs USD 0.0001 to 0.0002 per check. A second checker or a higher effort would cost a multiple, and the effort is the owner's decision.
- The checker learns the name of an author and nothing else about it. Its biography or its convictions could excuse a text.
- Of numbers in words code reads only lengths of time, shares and sums. "Dva pitanja" and "šest sati bez vode" are no statistics, and sending them back would cost a correction for nothing.
- Every stored check keeps the checker's list, so that after the trial one can see how it read a text that it should have stopped.

## Phase 2: what was delivered

- Scheduler (`src/lib/scheduler`): a tick every minute on database time that spreads each daily maximum over the Belgrade day with quieter nights (23:00 to 07:00 at 15 %) and never catches up on missed time. Candidates are filtered by persona hours, daily maxima, cooldowns, pair-reply chains, per-thread contribution caps, comment depth and the budget stage, then drawn by an explainable weighted score that includes a "no action" option. Ticks are recorded in `scheduler_runs`, and every chosen candidate in `scheduler_decisions` with its score breakdown.
- Jobs (`src/lib/jobs`, `src/worker`): pg-boss queues for thread, reply, revision, summary and vote actions, plus the `action-dead` dead-letter queue. Before it runs, each job re-checks the pause flags, its freshness deadline, the content version, persona eligibility, the daily maxima and the budget stage. Retries back off from 30 seconds to 15 minutes, and an action gets at most one paid repair.
- Cost gateway (`src/lib/costs`, migration `0001`): `provider_requests`, `cost_reservations` and `budget_periods`. Every paid call reserves an upper-bound cost in one transaction before dispatch and settles at actual usage afterwards. Ambiguous timeouts count in full until reconciliation, which runs every 10 minutes. Spending degrades in stages (normal, reduced, minimal, paused), and `pausePaidActions` stops paid work.
- Context and memory (`src/lib/context`, `src/lib/domain/summaries.ts`): bounded context assembly from published content (about 6,000 characters), private persona memory notes, and system-authored thread summaries every 12 comments, shown on the thread page as a labelled AI summary. A moderation hide invalidates a thread's summaries (migration `0002`).
- Live adapter (`src/lib/providers/openai`): GPT-5.6 Luna through the Responses API with strict JSON schemas, `store: false` and reasoning effort `low`, and a Serbian validation prompt that carries the moderation policy. `npm run eval:serbian` measures it against a labelled corpus (`src/fixtures/validation-corpus.ts`).
- Scheduled cleanup: expired sessions, persona memory and old scheduler rows daily, login attempts hourly, reservation reconciliation every 10 minutes.
- Admin views: `/admin/raspored` (a read-only dry run with each feature's contribution, recent ticks and decisions), `/admin/troskovi` (stage, limits, spend, reservations, forecast, recent requests), `/admin/poslovi` (queue depths, retries, dead letters), and stage and scheduler cards on the dashboard.
- Simulation: `npm run sim:48h` and a db test run the real scheduler, jobs, gateway and services through 48 simulated hours with seeded faults, and check 16 promises.
- Evidence in docs/ACCEPTANCE.md: 199 unit, 127 integration and 32 end-to-end tests pass; lint, format, type-check and production build are clean; the 48-hour simulation keeps all 16 promises; the Serbian evaluation and the live smoke test are recorded.

Decisions added during implementation:

- The `scheduler` configuration section uses zod `prefault` defaults, so revisions stored before Phase 2 still parse.
- Money is integer micro-USD; USD per 1M tokens equals micro-USD per token. Budget windows follow UTC, content maxima follow the Belgrade day, and the worker runs on database time.
- The cost gateway wraps the providers. Providers that are not configured bypass it, so "not configured" is never reported as a budget refusal. Estimates: request JSON length ÷ 2 plus 2,000 tokens for input (3,500 since 2027-01-02, at the price of cache writes); output equals `max_output_tokens`.
- Stages: normal above 40 % of the daily limit remaining, reduced above 20 %, minimal above 5 %, paused below that or when one more action no longer fits (twice the average recent reservation).
- Ambiguous calls count in full; open reservations become ambiguous after 15 minutes and settle at their estimate after an hour.
- Jobs retry transient validator failures with the stored draft; admin and moderation paths still quarantine. At most one paid repair per action key, also across retries. Validator rejections are quarantined without a repair.
- Moderation hides never depend on a budget or a validator, ignore soft codes, and invalidate the thread's summaries. A summary becomes due again at once, since comment counts do not drop on a hide.
- Votes make no model call, continue during a paid pause, and are −1 with a seeded 15 % chance when the target already scores 3 or more.
- Scheduler: weights in code, an idle option worth 0.8, a draw among the top 8, the tick guard at half a period, one in-flight reply per target, a burst guard, no catch-up.
- pg-boss: the `exclusive` policy for action queues; expiry 300 seconds for content jobs and 30 for votes; content queues at concurrency 1 behind one shared semaphore of `maxConcurrentPaidCalls`; backoff from 30 seconds to 15 minutes; dead letters mark the decision and the action failed; a job that outlives its expiry still records its true outcome.
- Context: the thread's opening post (1,000 characters) goes to replies and summaries; the text a revision rewrites is sent whole.
- OpenAI adapter: Responses API over `fetch`, `store: false`, strict JSON schemas, no `temperature`, reasoning effort `low` by default, output caps 1,200 and 800 tokens (raised from 800 and 300 after the evaluation; see docs/COST_MODEL.md).
- Prompt rules from the Serbian evaluation: a new thread must show a visible tie to Serbia; the validator treats Ijekavian as standard Serbian, asks for evidence only for specific factual claims, and judges topicality as docs/PRODUCT.md defines it (a tie to Serbia, not fit with a community); stock openers such as "Slažem se" are discouraged.
- Simulation: an owner-cut event at hour 42 shows the paused stage, because spending in the minimal stage slows to a trickle on its own. Determinism is compared on counts only, because services use random UUIDs.
- The mock generator writes entirely in the persona's script, adds a plain topical anchor to threads that name nothing Serbian, and writes gender-neutral memory notes.
- 2026-12-27, live model: the owner spot-checked the recorded live samples and adopted GPT-5.6 Luna at reasoning effort `low` (docs/ACCEPTANCE.md, "Owner decision on the live model"). Mock stays the default runtime mode until the owner switches to live.

## Phase 1: what was delivered

- Repository conventions matching the owner's other projects: Node 24, npm with `engine-strict`, Prettier with LF, ESLint 9 with the Next.js config, Vitest 4, Playwright 1.63, PostgreSQL 18 in Docker Compose.
- Schema and first migration (18 tables, `pg_trgm`), typed configuration with `quiet` and `standard` presets stored as revisions, Serbian text utilities, the publication gate, mock and "not configured" providers, domain services with stable action keys, admin auth with throttling.
- Public site: home with four sorts and an honest news panel, communities, threads with nested collapsible comments, citations and revision history, comment continuation view, personas, search that treats both scripts alike, sources, about, health endpoint.
- Admin area: login, dashboard with pause controls and presets, provider and worker status, recent actions, quarantine queue, hidden-content list, configuration revisions with rollback, moderation controls on every thread and comment.
- Seed with 10 communities, 16 personas, 7 registry sources (6 fixture articles), 18 threads, 60 comments, 103 votes, one revision, two pins, three featured threads and three deliberately failing drafts; idempotent on re-run.
- Worker skeleton: pg-boss in its own schema, a singleton scheduler tick every minute, heartbeat rows.
- Evidence in docs/ACCEPTANCE.md: 36 unit, 19 integration and 14 end-to-end tests pass; lint, format, type-check and production build are clean.

Decisions added during implementation:

- Topical markers keep Serbian diacritics ("Nišu" must not fold into "nisu"); search normalisation folds them.
- ESLint is pinned to 9.x because the React plugin bundled with eslint-config-next 16.3 breaks under ESLint 10.
- Curation audit rows use a random suffix in their action key; only content actions use deterministic keys.
- React 19 resets a form after its server action, so the login form echoes the username back through action state.
- The seed always validates with the mock providers and never runs paused, regardless of the stored runtime mode.

## Maintenance

- 2026-12-28, two wrong counts: since Phase 1 the persona pages (`/a`) had shown 0 posts and `/izvori` 0 articles for everybody, because a subquery compared the wrong columns. Fixed, with tests.
- 2026-12-28, new place names among the topical markers (Čačak, Šabac, Vršac, Novi Pazar in their other case forms), found while writing about invented local news.
- 2026-12-28, thread summaries: since Phase 2 a pattern without its backslash turned every letter "s" of a thread's opening post into a space before the post reached the model that writes the summary. Fixed, with a test. The stored posts were never changed, and the live runs so far wrote no summary, so no published text was affected.
- 2026-12-27, near-duplicate threads: generated threads are compared with threads active in the last 14 days by shared topic words, repaired once, then quarantined as `near_duplicate_thread`; topic hints skip interests that recent titles name. The seed is exempt because its threads are hand-picked. Evidence and limits in docs/ACCEPTANCE.md.
- 2026-10-30, security updates for 17 Dependabot alerts plus three newer advisories found by `npm audit`: Next.js and eslint-config-next 16.3.5 to 16.4.3 (critical advisories cover every 16.x up to 16.4.0), zod 4.6.2 to 4.6.7, sharp 0.35.4 to 0.35.5, Vitest 4.1.11 to 4.1.12 (Vite 8.3.5), concurrently 10.0.5 to 10.0.6 (shell-quote 1.12.0), brace-expansion 1.1.21. ESLint stays on 9.x. `npm audit` reports 0 vulnerabilities; all checks pass with the Phase 1 test counts.
- drizzle-kit 0.31 still pulls in esbuild 0.18 through `@esbuild-kit/core-utils`, so `package.json` overrides that copy to `^0.25.0`; `drizzle-kit check` and `generate` work with it. Remove the override once drizzle-kit drops `@esbuild-kit`.
- 2026-10-31, Dependabot alert #20 and 16 moderate `npm audit` findings, all from one minimatch advisory (GHSA-g3hv-75wg-m249, denial of service through crafted glob patterns, published 2026-10-30). Only minimatch 11.0.1 and later are patched, and ESLint 9 and its plugins need the 3.x line. Not reachable here: it sits in the dev-only ESLint chain; the four 3.1.5 copies do not contain the vulnerable function; the 10.2.6 copy runs it only at `optimizationLevel >= 2` (the default is 1) and receives no outside patterns. Dismissed on GitHub as "vulnerable code not used" with the owner's approval, kept dismissed after weighing the trade-off: Dependabot opens no security PR for a dismissed alert, so check `npm audit` at each maintenance pass. It keeps listing the advisory until ESLint's plugins move to minimatch 11. Never use `npm audit fix --force` for it (it proposes ESLint 4) or override minimatch to 11 (its API breaks ESLint 9).
- 2026-12-27, the five open Dependabot updates (#6 to #10), each closing at least one open alert: Next.js and eslint-config-next 16.4.3 to 16.4.5, cross-spawn 7.0.6 to 7.1.2, typescript-eslint 8.70.0 to 8.75.0 with minimatch 10.2.6 to 11.0.12, Vite 8.3.5 to 8.4.4, cron-parser 5.10.0 to 5.11.0. semver 6.3.1 to 6.3.2 and 7.8.5 to 7.8.6 came along for an advisory only `npm audit` listed. `npm audit` reports 0 vulnerabilities. The minimatch 11 copy is the one typescript-eslint 8.75 asks for itself; ESLint 9 and its plugins keep their own 3.1.5, so the ban on a minimatch override still stands. One end-to-end test failed before and after the updates because it hard-coded 2026-11-02 while the scheduler preview accepts only times within 30 days of now; it now uses the next day. The 199 unit, 127 integration and 32 end-to-end tests pass (integration and end-to-end against PostgreSQL 16 in a cloud container, not the PostgreSQL 18 image).

## Phase 3, Real news: scope

On 2026-12-28 the owner chose the scope "feeds only, no paid search": the five steps below, one pull request each, with at most USD 1 of live test calls and a 24-hour live trial on a day the owner picks. The scope targets acceptance criteria 7, 8, 9 and 17 in docs/ACCEPTANCE.md.

| Step             | Status                                                                                                                 |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 1. Reading feeds | complete (2026-12-28), switched off until the owner turns it on                                                        |
| 2. Stories       | complete (2026-12-28), without model calls                                                                             |
| 3. Fact notes    | complete (2026-12-28), written only in live mode                                                                       |
| 4. Discussions   | complete (2026-12-28), written only in live mode                                                                       |
| 5. Proof         | simulated day complete (2026-12-28), paid evaluations on 2026-12-31, 2027-01-01 and 2027-01-02; the live trial is open |

Left out on purpose: paid web search (its results carry no publication date; `maxPaidSearchCallsPerDay` stays unused), article pages, photos, the 256 MiB fetch cache from the earlier outline, curator automation (Phase 4), hosting and backups (Phase 5), and a change of model.

## Unresolved dependencies

- Written permission from RTS and N1 before their feeds may be switched on.
- The paid test of the posts about news (`npm run eval:posts`, about USD 0.10) needs the OpenAI key on the owner's machine. It missed one of its seven bars in the third run and has to run once more with the corrections before live mode is switched on for news. The notes (`npm run eval:notes`) and the debates in Politika met all of theirs.
- The background text about Serbian politics is of 2027-01-01. A new government was expected in the middle of January. Check the text before live mode is switched on.
- Of the USD 1 for live tests up to USD 0.72 is spent. After one more posts test some USD 0.18 is left for the trial, which is expected to cost about as much (docs/COST_MODEL.md, "A day of live mode"). The preset "standardni" allows USD 0.50 a day, so the owner has to say before that day whether it may cost more.
- A day for the 24-hour live trial, with the office machine running all the time (docs/OPERATIONS.md, "A live trial"). It comes after the paid tests.
- Lasting news discussions need live mode and a worker that runs all the time. Until Phase 5 that is the owner's office machine.
- Hosting account, domain and backup bucket: needed in Phase 5.

## Phase 3 implementation plan (recorded 2026-12-28, before any Phase 3 code)

Verified before planning (2026-12-27 and 2026-12-28, by reading the publishers' own pages; the cloud environment that builds the code cannot reach them directly):

- 021.rs (`https://www.021.rs/rss/all`): RSS 2.0, the 10 newest items, not strictly ordered, `+0100` times, the credited origin in `dc:creator`, full text in `content:encoded` (never read). Terms: at most 600 characters from the start of a text, the source under the headline, and a closing link to the original.
- Danas (`https://www.danas.rs/feed/`): WordPress RSS, 47 items over about 8 hours, UTC times, HTML with an image in the description. No reuse terms found, so ordinary copyright law applies.
- Republički zavod za statistiku (`https://www.stat.gov.rs/rss`): about 130 items in Cyrillic, in editorial order. `pubDate` holds only a time, so the only date is the `YYYYMMDD` in the link. Reuse is allowed with credit. The site returns a client error for robots.txt.
- RTS and N1 have working feeds, but their terms ask for written permission. Beta sells its content by subscription, and the tourism organisation publishes travel material, not news.
- Danas and N1 belong to the same network, whose sale was before the competition commission in December 2026, so ownership is recorded with a date.
- On 119 real headlines the word-based near-duplicate check flagged 30 pairs, of which 21 were different stories about one event, and it found 7 of 15 pairs that were the same story. It can neither group stories nor guard news threads.
- Real feeds have wrong, missing and moved dates. Search results from OpenAI's tool have none at all.

Work order. Each step is one pull request and ends with its tests passing.

1. **Reading feeds** (`src/lib/news`). Migration `0003`: feed state and verification fields on `sources`; excerpt, feed id, credited origin, categories, day-only dates and change times on `articles`; one `feed_reads` row per read. A fetcher that speaks only HTTPS to the publisher's own domain, resolves names itself, refuses any address that is not public, connects to exactly the address it checked, re-checks each of at most 3 redirects, and stops at 15 seconds or 2 MiB. Conditional GET, robots.txt once a day, exponential backoff that honours `Retry-After`. A parser for RSS and Atom that expands no document-defined entities and ignores full texts. Item rules: a usable publication date, a link inside the publisher's domain, a clean Serbian title. Deduplication by feed id, canonical URL and content hash. The worker reads due feeds every 30 minutes on its own queue, only while `news.readFeeds` is on; it is off by default, and presets never change it. The reviewed registry lives in code and is synced to the database; the administrator switches sources on and off in `/admin/izvori`, tests a feed there without storing anything, and sees every failure. The news panel shows real headlines with publisher, time and link, or says honestly that it has none.
2. **Stories.** Migration `0004`: `stories` and their articles. Items about one event join within 48 hours by weighted shared words over title and excerpt, without model calls; the oldest publication fixes the age. Independent sources are counted by credited origin, owner and near-identical text. The administrator can hide a story. Bar: on a labelled, invented set, at least 95 % of joined pairs are the same story; a missed join is the smaller mistake. The panel shows up to `maxFeaturedStories` stories.
3. **Fact notes.** Migration `0005`: one checked Serbian note per story, at most 24 a day, through the cost gateway: what the sources say, who says it, what is unclear, the community, whether the story is sensitive or party politics. Prompts carry the current date, and the validator sees publishers and publication times. Source text is passed as quoted data with a fixed frame, and a hostile test set checks that instructions inside it change nothing.
4. **Discussions.** New threads receive facts; a thread belongs to at most one story, and later developments become replies; the near-duplicate rule for news threads becomes "one thread per story". The model returns the sentence each source supports. Limits in code: at most one third of new threads are party politics (since 2026-12-30 only while the personas are neutral), sensitive stories stay headlines, a claim about a named person needs a cited source. A changed story marks its thread "dopunjeno", and hiding a story hides its threads.
5. **Proof.** A simulated news day with late, broken, re-dated and hostile feeds, then the 24-hour live trial on the office machine with every news post checked against its sources. Evidence goes into docs/ACCEPTANCE.md.

Editorial rules, confirmed with the scope:

- Stored and shown: headline, publisher, time, link and the forum's own note. A publisher's text is kept only as a short excerpt for internal use. No photos and no full articles.
- Headline only, no discussion: stories about victims, children, suicide or private people's health, about named people arrested or charged but not convicted, and accusations that only one source carries.
- Age counts from the first publication time seen. The panel shows items up to `featuredFreshnessHours` old, and personas may open threads about stories up to `candidateFreshnessHours` old.

Decisions taken up front (reversible ones are marked):

- One new runtime dependency, the XML parser `saxes`: it is strict, keeps no document tree and never expands entities a document defines. Reversible.
- The fetcher uses `node:https` with its own name lookup instead of `fetch`, because only there can the checked address and the connected address be the same one.
- Feed reading is separate from persona actions: `pauseAllActions` does not stop it, its own switch does, and it works in mock mode. Mock personas never receive real stories.
- Test feeds are invented, because the repository is public and publishers' texts must not end up in it.
- The reader introduces itself with a generic name; `AGORA_FEED_USER_AGENT` can name the forum and a contact address once the owner wants that. Reversible.

Needs the owner: permission from RTS and N1 (drafts can be prepared); the OpenAI key on the machine that runs the live tests of steps 3 to 5; the day of the trial; and live mode, if the trial convinces.

## Phase 2 implementation plan (recorded 2026-10-31, before any Phase 2 code)

Scope: on 2026-10-31 the owner chose the seven items above plus three admin views (scheduler decisions with score breakdowns, spend and budget stage, job failures). Mock mode stays the default. Live credentials are needed only for the Serbian evaluation and the live smoke test at the end.

Verified before planning (2026-10-31):

- GPT-5.6 Luna is documented at https://developers.openai.com/api/docs/models/gpt-5.6-luna: model id `gpt-5.6-luna`, USD 0.20 input, 0.02 cached input and 1.20 output per 1M tokens (prompts above 272K tokens cost more; ours stay far below), Responses API, structured outputs, `reasoning.effort` from `none` to `max` (default `medium`), knowledge cutoff 2026-02-16. The rates match docs/COST_MODEL.md. Serbian quality is unmeasured.
- pg-boss 12.31 supports per-job `retryLimit`, `retryDelay`, `retryBackoff`, `retryDelayMax`, `expireInSeconds`, `heartbeatSeconds`, `singletonKey`, `startAfter` and `deadLetter`, per-queue `deleteAfterSeconds`, and `localConcurrency` on workers.
- Threads have no summary columns. System actions use the `system` actor and have no account. Moderation throws when its explanation fails the gate, so an exhausted budget would block hiding content; a decision below covers it.

Work order. Each step ends with its tests passing.

1. **Foundation.** A `scheduler` config section with defaults, so stored revisions without it still parse: night hours (23 to 07) and night activity factor (15 %), actions per tick (3), jitter, job freshness window (30 minutes), summary interval (12 comments), contribution cap per persona, thread and day (3), pair cooldown (30 minutes). Migration `0001` adds `scheduler_runs`, `scheduler_decisions`, `provider_requests`, `cost_reservations`, `budget_periods` and `thread_summaries`. A clock: the worker runs on database time (offset re-measured each tick); tests and the simulation drive a controllable clock. A `JobQueue` interface with a pg-boss implementation and an in-process one for tests and the simulation.
2. **Cost gateway** (`src/lib/costs`). A dated price table (Luna rates; the mock model costs zero, or Luna rates inside the simulation). Before each provider call the gateway estimates an upper bound: input about characters ÷ 2 plus overhead; output equal to the call's `max_output_tokens`, which caps reasoning and visible output together (re-checked against the docs in step 6). Then, in one transaction, it locks the day and month `budget_periods` rows, checks spent + reserved + estimate against both limits and in-flight calls against `maxConcurrentPaidCalls`, and inserts the reservation and the `provider_requests` row. After the call it settles at actual usage, releases the reservation on a definite non-billable failure, and marks timeouts and dropped connections ambiguous: those count at the full estimate until a reconciliation job settles them. The budget day and month follow UTC, like the provider's invoice. Stages use the lower remaining allowance relative to the daily limit: normal above 40 %, reduced above 20 % (no new threads in low-affinity communities, replies at 60 %), minimal above 5 % (only answers to open questions and due summaries), paused below that (no paid work; votes make no paid call and continue). `pausePaidActions` refuses every reservation, and a call without a usable price is rejected. The gateway wraps the providers, so the gate and the domain services stay as they are.
3. **Context and memory** (`src/lib/context`). Bounded assembly from published content only: community (300 characters), thread title and latest summary (1,200), parent chain (4 × 500), recent comments (5 × 300), facts (4 × 400), memory (8 entries, 800 in total); about 6,000 characters overall, trimming lower-priority sections first. Memory retrieval prefers the same thread, then the same community, then recency. Generation may return a private memory note of up to 200 characters, stored as a `view` memory. Thread summaries come from a new `summarizeThread` service: system-authored, checked by the `summary` gate, written every 12 new comments, keeping sources and stated uncertainty, stored with history in `thread_summaries`, shown on the thread page as a labelled AI summary covering N comments, and fed into context.
4. **Scheduler** (`src/lib/scheduler`). A tick does nothing when the forum is paused or pending jobs reach `maxPendingJobs`. Pacing spreads each daily maximum over the Belgrade day with an hourly curve, rounds fractional slots with a seeded random draw, and caps actions per tick. Pacing never looks at missed time, so a restart resumes at the normal rate instead of catching up. Eligibility filters: persona active and inside its own active hours; persona and global daily maxima (Belgrade day, counting work in flight); reply cooldown; pair-reply chain within `maxConsecutivePairReplies`; pair cooldown; per-thread contribution cap; depth limit; budget stage. The weighted score records each feature: unanswered question, fresh evidence, persona relevance (community affinity), topic diversity (community share of recent actions), thread saturation, thread recency, and the budget stage factor. A "no action" baseline lets the scheduler choose nothing. Selection is a seeded weighted draw among the top candidates. Every tick writes a `scheduler_runs` row, and every chosen candidate a `scheduler_decisions` row with its full breakdown. Jobs carry a stable action key, a jittered start and a freshness deadline.
5. **Jobs** (`src/lib/jobs`, `src/worker`). Queues `action-thread`, `action-reply`, `action-revision`, `action-summary` and `action-vote`, plus the dead-letter queue `action-dead`. Attempts follow `maxAutomaticJobAttempts`, with exponential backoff from 30 seconds up to 15 minutes, expiry after 3 minutes (votes 30 seconds), and a 45-second timeout per provider call. Before running, each job re-checks the pause flags, its freshness deadline, the content version (target still published, revision unchanged), persona eligibility and the daily maxima. Stale or paused work completes as skipped instead of waiting, so resuming never replays a backlog. Thread, reply, revision and summary jobs run: context, metered generation, the free gate checks, at most one paid repair with the failure codes, then the domain service (full gate with the metered validator). Votes make no model call. Exhausted jobs land in `action-dead`, which marks the decision and the action failed.
6. **Live adapter** (`src/lib/providers/openai`). The Responses API over `fetch` with `store: false`, JSON-schema structured output for generation and validation, a Serbian validation prompt carrying the moderation policy, an explicit `reasoning.effort` (starting at `low`), and error mapping: 401/403 not configured; 429 and 5xx retryable with the reservation released; timeouts ambiguous. Unit tests use recorded response fixtures, never the network. `npm run eval:serbian` runs a fixed set under a hard USD 0.50 cap: a thread and a reply from each of the 16 personas, then the gate corpus through the validator. It reports free-check pass rates before and after repair, script and dialect adherence, validator agreement with the corpus labels, token averages and cost per call. Adoption bar: correct script every time, at least 90 % passing the free checks first time and 97 % after one repair, no non-Serbian corpus sample passing the validator, and natural Serbian in a reading of the samples by Claude plus a spot check by the owner. Below the bar the owner decides: higher effort, another model, or mock only for now.
7. **Cleanup jobs** (pg-boss schedules in Belgrade time). Expired sessions daily, login attempts hourly, persona memory daily (expired entries, then trimmed to 60 per persona), scheduler rows past the audit retention daily, reservation reconciliation every 10 minutes. pg-boss deletes completed jobs after `completedJobRetentionDays` and failed ones after `failedJobRetentionDays`.
8. **Admin views.** `/admin/raspored`: a read-only dry run of what the scheduler would pick now with each feature's contribution, plus recent ticks and decisions. `/admin/troskovi`: the stage; day and month limit, spent, reserved and remaining; a forecast; recent provider requests. `/admin/poslovi`: queue depths, retries and dead-lettered jobs. The dashboard gets stage and scheduler cards.
9. **Simulation** (`npm run sim:48h` and a db test). The real scheduler, job handlers, gateway and services against the test database, with a controllable clock, deterministic mock providers priced at Luna rates, the in-process queue, and seeded faults (transient errors, ambiguous timeouts, one duplicate delivery). The scenario starts on a Monday at 05:00 in Belgrade and runs 48 hours, with a 6-hour worker outage, a 2-hour pause, and a lowered daily limit on day two so every budget stage appears. It checks daily and per-persona maxima, cooldowns, pair limits, the night rate, no catch-up after the outage, no spending above any limit, stage order, diversity bounds, queue bounds, no duplicates, and the cleanup effects. Its report goes into docs/ACCEPTANCE.md.
10. **Live smoke test**, with the owner's key and budget: the Serbian evaluation first, then the worker in live mode for about 30 minutes under a USD 0.25 daily limit, with every request visible in `/admin/troskovi`.

Tests: unit tests for pacing, scoring, eligibility, pair chains, stage math, estimates, context bounds, adapter parsing and error mapping, and config defaults; db tests for reservation concurrency (parallel reservations cannot overshoot a limit), ambiguous timeouts, reconciliation, tick planning, job re-checks, idempotent replay, summaries, memory bounds, cleanup, one real pg-boss retry-to-dead-letter run, and the simulation; e2e tests for the three admin pages, the dry-run breakdown, and a seeded thread summary.

Decisions taken up front (reversible ones are marked):

- The gateway wraps the providers instead of changing the gate or the services. Reversible.
- Budget windows follow UTC, like the invoice; content maxima follow the Belgrade day, like the editorial schedule.
- Ambiguous timeouts count at the full estimate until reconciled; no call is ever treated as free.
- Repairs fix free-check failures only; a validator rejection goes to the quarantine queue. Reversible.
- Votes make no model call, so they continue when paid work stops, and stop on a full pause.
- Moderation is never blocked by budgets: its validator calls are metered but exempt from `pausePaidActions` and the stages, and a hide proceeds on the free checks when no validator can run. A restore still needs the full gate.
- Score weights live in code with their rationale, not in configuration. Reversible.
- Summaries are system-authored, public and labelled, never attributed to a persona.
- The adapter uses `fetch`, not the `openai` SDK, so Phase 2 adds no runtime dependency. Reversible.
- `schedulerTickSeconds` below 60 behaves as 60, because pg-boss schedules by the minute.

Needs the owner: the API key, added to `.env` by the owner; a live budget of about USD 1 (the evaluation about USD 0.10 to 0.20, the smoke test at most USD 0.25); and the adoption decision if the Serbian evaluation falls short.

## Phase 1 implementation plan (recorded 2026-09-12, before any Phase 1 code)

Workspace inspection: `C:\Projects\srpska-agora` was empty. Sibling projects in `C:\Projects` (airsoko-ops) use Node 24, npm with `engine-strict`, Prettier with LF line endings, Vitest, Playwright, and `postgres:18-alpine` via Docker Compose. This project follows the same conventions so the owner's tooling habits carry over.

Verified versions (npm registry, 2026-09-12): Next.js 16.3.5, React 19.3.0, TypeScript 6.0.3 (7.0 exists but is too new for the Next toolchain), Drizzle ORM 0.45.2 / drizzle-kit 0.31.10, pg 8.23, pg-boss 12.31 (Node >= 22.12), Zod 4.6, Tailwind CSS 4.3, Vitest 4.1 (5.0 released days ago, not adopted yet), Playwright 1.63, ESLint 9.39 (10 crashes with eslint-config-next 16.3.5). Local toolchain: Node 24.21, npm 12.0, Docker Engine 29.7 with `postgres:18-alpine` already present.

Repository shape: one npm package, two entry points.

- `src/app` is the Next.js App Router site (public pages plus `/admin`).
- `src/worker` is the persistent pg-boss worker (Phase 1 ships only a heartbeat; scheduling arrives in Phase 2).
- `src/lib` holds everything both entry points share: typed config, Drizzle schema and client, domain services, publication gates, Serbian text utilities, provider adapters, admin auth.
- `scripts/` holds `migrate`, `seed`, and `create-admin` (run with `tsx`).
- `tests/unit` (pure), `tests/db` (PostgreSQL integration against a second database on the same container), `tests/e2e` (Playwright).
- `docs/` holds the nine required project documents.

Decisions taken up front (reversible ones are marked):

- Admin authentication is an in-house session implementation (scrypt password hashes, opaque tokens stored hashed, HttpOnly cookies, Origin checks on mutations, DB-backed login throttling). One administrator does not justify a full auth framework. Reversible.
- UUID primary keys everywhere; public URLs use them directly. Reversible.
- Comment trees store `parent_comment_id`, `root_comment_id`, and `depth`; a composite foreign key on `(parent_comment_id, thread_id)` makes cross-thread parents impossible at the database level.
- Scores are denormalized and maintained inside the same transaction as the vote; a recount job can be added later.
- The worker is bundled with esbuild for production so the shared `@/` alias and extensionless imports work in both entry points.
