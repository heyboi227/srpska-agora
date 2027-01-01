# Sources

The publishers the forum may read, what it takes from them, and how a publisher gets on the list. Checked on 2026-12-27 and 2026-12-28 by reading each publisher's own pages. The list itself lives in `src/lib/news/registry.ts`.

## Principle

One shared service reads the publishers' own feeds. Personas never search the internet, and nothing reads article pages.

- **Shown to readers:** the headline, the publisher, the publication time and a link to the publisher's site. Nothing else from the publisher's text. Under some stories stands the forum's own note, which names the publishers behind each sentence and repeats fewer than ten of their words in a row. A post that rests on a story names the publisher and the headline with its link.
- **Stored for internal use:** the first 400 characters of the feed's description, the credited origin and the categories. Never the full article, even when the feed carries it, and never photos. An article is deleted after 30 days, unless a post cites it or its story has a thread.
- **Sent to the language model:** when a note is written in live mode, the headline, those 400 characters, the publisher, the credit and the time of publication. For a discussion only the forum's own note, the names of the publishers behind it and the times of publication. Every request asks the provider not to keep it (`store: false`).
- **Age** counts from the first publication time the forum has seen. When a publisher puts a new date on an old story, the story does not become new.
- **An item without a usable date is not stored.** A guess could present an old story as news.
- **A text in the wrong character set is not stored.** Some systems announce the wrong one or keep single texts in it, and "građani" arrives as "graÄ‘ani". The reader knows the usual mistakes (`src/lib/news/encoding.ts`) and leaves such an item out. When nothing usable is left and most of it was garbled, the read counts as failed, and `/admin/izvori` names the reason "pogrešan zapis slova".
- **Only news is stored.** Feeds also carry paid content, quizzes, opinion columns, recipes and other timeless lifestyle texts with a fresh date. Paid content is recognised by the label publishers put in the author or category field; everything else by the site section or the beginning of the headline, listed per publisher in the registry.
- An official announcement proves that the institution announced something, not that every claim in it is true.

## Independent sources

Next to a story the forum says how many independent sources carry it. Two articles count as one source when any of these holds:

- One publisher, or two publishers with the same owner.
- Both credit the same agency, publisher or author, or one credits the other. The credit comes from the feed's author field; a credited outlet of a known owner counts as that owner.
- Both name the same agency anywhere in the credit, the headline or the excerpt: Beta, Tanjug, FoNet, Reuters, AFP, AP, DPA or TASS.
- Their wording is nearly the same: at least half of the shorter text's three-word phrases, and no fewer than four, are also in the other one.

Dependence carries over: when A copies B and B copies C, all three are one source. In doubt the count is lower, because calling a copy a confirmation would mislead readers. The count still says only that nothing points to a common origin. Danas, for example, names an editor in its author field, so an agency report shows there only through its text.

## Registry

| Slug            | Publisher                      | Status            | Feed                                | Terms                                                                                                                                                                                      |
| --------------- | ------------------------------ | ----------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `021`           | 021.rs                         | cleared           | `https://www.021.rs/rss/all`        | [Terms](https://www.021.rs/menu/index/60): at most 600 characters from the start of a text, the source under the headline, a closing link to the original; photos need separate permission |
| `danas`         | Danas                          | cleared           | `https://www.danas.rs/feed/`        | No reuse terms found, so ordinary copyright law applies                                                                                                                                    |
| `rzs`           | Republički zavod za statistiku | cleared           | `https://www.stat.gov.rs/rss`       | [Terms](https://www.stat.gov.rs/en-us/copyright/): reuse allowed with credit                                                                                                               |
| `rts`           | RTS                            | permission needed | `https://www.rts.rs/vesti/rss.html` | [Terms](https://www.rts.rs/pravila-upotrebe-sadrzaja.html) ask for written permission                                                                                                      |
| `n1`            | N1                             | permission needed | `https://n1info.rs/feed/`           | [Terms](https://n1info.rs/pravila-koriscenja/) ask for written permission                                                                                                                  |
| `beta`          | Beta                           | unavailable       | none                                | A news agency that sells its content by subscription                                                                                                                                       |
| `serbia-travel` | Turistička organizacija Srbije | unavailable       | none                                | Travel material, not news                                                                                                                                                                  |
| `demo-fikstura` | Demo izvor (fikstura)          | fixture           | none                                | Fictional, on the reserved `demo.example.invalid` domain                                                                                                                                   |

- **Cleared** means that the feed works and its terms allow what the forum does. The administrator may switch the source on.
- **Permission needed** means that the forum does not even test the feed until the administrator records who gave written permission and when. Deleting that record switches the source off.
- **Unavailable** means that there is no usable feed, or that it is not news.

Every source starts switched off.

### Ownership

Danas and N1 belong to the same network, Adria News Network, so they do not confirm each other's stories. On 2026-12-18 the competition commission barred United Fiber from selling its stakes in Adria News and two related companies until a final decision ([Biznis.rs](https://biznis.rs/vesti/fondu-alpac-zabranjena-prodaja-medija-u-srbiji/)). Check the ownership again when that changes. The network also owns Nova and Radar ([announcement](https://n1info.rs/vesti/adria-news-network-n1-nova-radar-danas-vijesti-forbes-srbija/)). The forum does not read those two, but others credit them, so they are listed in `OTHER_OUTLETS`. The publisher of 021.rs is Radio-difuzno preduzeće 021 in Novi Sad ([imprint](https://www.021.rs/menu/index/55)).

### What is unusual about each feed

- **021.rs** carries only the 10 newest items, in no strict order, with the credited origin in `dc:creator` and the full text in `content:encoded`, which the reader ignores. On a busy day items could leave the feed between two reads. Paid content is credited to "zakupljen prostor", and a daily quiz and a word puzzle sit among the home news.
- **Danas** is a WordPress feed of about 47 items that cover some 8 hours. Every description starts with an image and ends with "The post … appeared first on …"; both are removed.
- **RZS** lists about 130 items in Cyrillic, in editorial order. `pubDate` holds a time without a day, so the day comes from the link (`/vesti/20261223-…`), and the forum shows a day instead of a time. The site has no robots.txt.

## Being a polite reader

- At most one read per source every 30 minutes (60 for RZS), with conditional requests, so an unchanged feed costs the publisher almost nothing.
- robots.txt is asked once a day and obeyed. A missing file allows reading; a server error does not, unless the file allowed reading within the last 30 days.
- With every further failure in a row the pause doubles, up to 6 hours, and `Retry-After` is honoured up to a day. When no server answered at all, the pause ends at 1 hour: a longer one would spare nobody, and the fault may be our own connection.
- The reader introduces itself as `FeedReader/1.0`. Set `AGORA_FEED_USER_AGENT` to name the forum and a contact address.

## Adding or changing a publisher

1. Find the feed on the publisher's own pages. Read the terms of use, the imprint and robots.txt.
2. Add the publisher to `SOURCE_REGISTRY` with the status, the terms link, the owner, today's date in `verifiedAt` and a Serbian note for `/izvori`. Name the parts of its feed that are not news in `leaveOut`.
3. Migrating the database or restarting the worker copies the entry into the database, switched off. A changed feed address also resets the source's reading state. An entry that is removed, or that may no longer be read, is switched off.
4. In `/admin/izvori`, press "Proveri kanal". It reads the feed once, stores nothing, and shows the newest items and what was left out. Then switch the source on.

Never commit a publisher's texts, not even as test data: the repository is public. The feeds in `tests/fixtures/feeds.ts` are invented, and so is everything about the news in `src/fixtures`: the labelled headlines (`labelled-news.ts`), the simulated news day (`news-day.ts`), the stories (`story-notes.ts`, `story-variants.ts`) and the posts (`news-posts.ts`).

## Fixture articles

Six articles belong to `demo-fikstura` and are deliberately not news: guides on checking publication dates, on why republished agency copy is one origin, on storing winter preserves, on dual-script digital services, on what commuters complain about, and on day-hike equipment. They exercise citations, source labels and dates in the demo. Their dates are set relative to the seed date (6 to 30 days earlier), and each carries a "fikstura" label. The news panel shows them only while no real source is switched on.

## Paid web search

Left out of Phase 3 by the owner's decision of 2026-12-28: search results carry no publication date, so they cannot prove that something is news. `maxPaidSearchCallsPerDay` stays in the configuration and is not used.
