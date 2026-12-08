export type CorpusDoc = {
  id: string;
  title: string;
  text: string;
  tags: string[];
};

/**
 * Fixed knowledge base for the brand-visibility agent.
 * Facts are synthetic demo data about "Lumenote", not measurements from a live customer.
 */
export const CORPUS: CorpusDoc[] = [
  {
    id: 'lumenote-overview',
    title: 'Lumenote product overview',
    tags: ['brand', 'lumenote'],
    text: 'Lumenote is a personal knowledge and meeting-notes product in the personal knowledge tools category. The monitored brand name is Lumenote. Lumenote launched in 2021. This corpus does not name a CEO for Lumenote.',
  },
  {
    id: 'lumenote-visibility',
    title: 'Lumenote visibility May 2026',
    tags: ['metric', 'visibility', 'lumenote'],
    text: 'In the May 2026 mock monitor of 40 answers, Lumenote visibility was 62 percent. Visibility counts answers that mention the brand at least once.',
  },
  {
    id: 'lumenote-visibility-zh',
    title: 'Lumenote 可见度',
    tags: ['metric', 'visibility', 'lumenote', 'zh'],
    text: '2026 年 5 月的监测中，Lumenote 可见度是 62%。可见度表示至少提到品牌一次的回答占比。',
  },
  {
    id: 'northstar-visibility',
    title: 'Northstar Notes visibility May 2026',
    tags: ['metric', 'visibility', 'northstar'],
    text: 'Northstar Notes visibility was 71 percent in the same May 2026 mock monitor. Northstar Notes is ahead of Lumenote on visibility.',
  },
  {
    id: 'lumenote-sov',
    title: 'Share of voice May 2026',
    tags: ['metric', 'sov', 'lumenote', 'northstar'],
    text: 'Lumenote share of voice was 28 percent. Northstar Notes share of voice was 41 percent. Share of voice uses tracked brand and competitor mentions only.',
  },
  {
    id: 'lumenote-recommendation',
    title: 'Lumenote recommendation rate',
    tags: ['metric', 'recommendation', 'lumenote'],
    text: 'Lumenote recommendation rate was 19 percent in the May 2026 mock monitor.',
  },
  {
    id: 'lumenote-position',
    title: 'Lumenote mention position',
    tags: ['metric', 'position', 'lumenote'],
    text: 'Lumenote median mention position was 2. A smaller mention position means the brand is named earlier in the answer.',
  },
  {
    id: 'lumenote-citation',
    title: 'Lumenote citation share',
    tags: ['metric', 'citation', 'lumenote'],
    text: 'Lumenote citation share was 11 percent. The most cited Lumenote page was https://lumenote.example/guides/meeting-notes.',
  },
  {
    id: 'lumenote-sentiment',
    title: 'Lumenote sentiment',
    tags: ['metric', 'sentiment', 'lumenote'],
    text: 'Lumenote sentiment in the May 2026 monitor was mostly neutral. The monitor recorded 4 negative mentions about export.',
  },
  {
    id: 'lumenote-export',
    title: 'Lumenote export',
    tags: ['product', 'lumenote'],
    text: 'Lumenote export supports PDF only. Lumenote does not support Markdown export in this 2026 corpus.',
  },
  {
    id: 'lumenote-pricing',
    title: 'Lumenote pricing',
    tags: ['product', 'lumenote'],
    text: 'Lumenote Pro costs 8 dollars per user per month.',
  },
  {
    id: 'northstar-overview',
    title: 'Northstar Notes overview',
    tags: ['brand', 'northstar'],
    text: 'Northstar Notes is the tracked competitor of Lumenote. Northstar Notes is also a meeting-notes product.',
  },
  {
    id: 'query-set',
    title: 'Tracked query set',
    tags: ['monitor', 'queries'],
    text: 'The tracked query set is meeting notes app, best note tool for teams, and how to export meeting notes.',
  },
  {
    id: 'monitor-method',
    title: 'How a GeoLens monitor run is stored',
    tags: ['monitor', 'method'],
    text: 'GeoLens monitor runs store immutable raw evidence. The default engine for GeoLens monitor runs is the mock provider. Real model calls stay off unless ENABLE_REAL_PROVIDERS is true.',
  },
  {
    id: 'workflow',
    title: 'GeoLens monitor stages',
    tags: ['monitor', 'workflow'],
    text: 'A GeoLens monitor moves from question set to monitor run to raw evidence to a visibility report.',
  },
  {
    id: 'def-visibility',
    title: 'Definition of visibility',
    tags: ['definition', 'visibility'],
    text: 'Visibility is defined as the share of answers that mention the brand at least once. Visibility is not a promised lift.',
  },
  {
    id: 'def-sov',
    title: 'Definition of share of voice',
    tags: ['definition', 'sov'],
    text: 'Share of voice is defined as the brand mention count divided by all tracked brand and competitor mentions.',
  },
  {
    id: 'def-recommendation',
    title: 'Definition of recommendation rate',
    tags: ['definition', 'recommendation'],
    text: 'Recommendation rate is defined as the share of answers that recommend the brand.',
  },
  {
    id: 'def-position',
    title: 'Definition of mention position',
    tags: ['definition', 'position'],
    text: 'Mention position is defined as the rank of the brand among entities named in one answer.',
  },
  {
    id: 'def-citation',
    title: 'Definition of citation share',
    tags: ['definition', 'citation'],
    text: 'Citation share is defined as the share of citations that point at the brand own pages.',
  },
  {
    id: 'abstain-policy',
    title: 'Abstain policy',
    tags: ['policy'],
    text: 'The brand visibility agent must abstain when the knowledge base has no supporting sentence. The agent must not invent metrics.',
  },
  {
    id: 'harbor-tasks',
    title: 'Harbor Tasks',
    tags: ['distractor'],
    text: 'Harbor Tasks is an unrelated task manager. Harbor Tasks is not part of the Lumenote competitive set.',
  },
];
