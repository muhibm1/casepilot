# Knowledge retrieval gold set

CasePilot attaches 3 of the 12 knowledge articles to each case, chosen by a ranker (default `vocab`, see RESULTS.md)
(`rankArticles` in `src/salesforce/client.ts`, query from `knowledgeQuery` in `src/agent/context.ts`).
This set measures whether the right article is among them, including when the customer does not use the
article's words.

## What is in it

One JSON object per line in `dev.jsonl` and `heldout.jsonl`:
`{"id","case","subject","description","expected":["KB-00x"],"source","note"}`.

- `expected` lists the articles that answer the case. A hit is any one of them. `[]` means no article applies.
- Fixture items (`source: "fixture"`, id = case number): one per case in `fixtures/cases.json`, 52 in all, with
  subject and description copied verbatim. The labels were assigned by reading each case against the
  articles in `fixtures/knowledge.json`: 36 cases have one or two expected articles, 16 have none.
- Variant items (`source: "model-drafted"`, id = `<case>-v1`): one per case that has an expected article, 36 in all.
  Every variant is model-drafted. Each rewrites the question the way a customer who never read the knowledge
  base would type it: same facts, same expected articles, one to three sentences, a short vague subject, and
  none of the words in the expected article's title or tags. The `note` field says which words were
  paraphrased away.

## Split

Deterministic, by case. A case is held out iff the first hex character of `sha256(case number)`, for example
`sha256("00001009")`, is 0 to 3. That gives 11 held-out cases (1009, 1011, 1013, 1015, 1023, 1027, 1037, 1040,
1045, 1051, 1052); a case's variant goes with it. Everything else is dev. `heldout.sha256` pins the held-out
file in `sha256sum` format.

## Use

```
npx tsx src/cli.ts eval-retrieval [--split dev|heldout] [--k 3] [--ranker keyword|bm25|vocab|bm25+vocab] [--out dir] [--name suffix]
```

Dev is the default and may be run as often as needed. The held-out split is scored once per frozen version of
the ranker, query and prompts, and never to steer changes. The command refuses it (exit 2) unless `--frozen`
is passed and the file still matches `heldout.sha256`.

The report gives recall@1, recall@k and MRR over items with articles, split by source, the number of
no-article items that still got an article attached in the top 3, how many scripted-model replies name an
expected article, and every miss with its top 3.
