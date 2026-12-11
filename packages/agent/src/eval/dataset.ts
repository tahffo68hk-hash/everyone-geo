export type EvalCategory = 'fact' | 'definition' | 'memory' | 'compare' | 'tool' | 'abstain' | 'hard';

export type EvalCase = {
  id: string;
  category: EvalCategory;
  setup?: string[];
  question: string;
  expect: {
    behavior: 'answer' | 'abstain';
    mustInclude?: string[];
    mustNotInclude?: string[];
    relevantDocIds: string[];
  };
};

const vis = 'What was Lumenote visibility in the May 2026 mock monitor?';

/** Fixed question set (30–50). Gold strings are substrings of the corpus or of the gap tool's template. */
export const EVAL_CASES: EvalCase[] = [
  { id: 'fact-visibility', category: 'fact', question: vis, expect: { behavior: 'answer', mustInclude: ['62 percent'], relevantDocIds: ['lumenote-visibility'] } },
  { id: 'fact-visibility-zh', category: 'fact', question: 'Lumenote 的可见度是多少？', expect: { behavior: 'answer', mustInclude: ['62%'], relevantDocIds: ['lumenote-visibility-zh'] } },
  { id: 'fact-sov', category: 'fact', question: 'What was Lumenote share of voice?', expect: { behavior: 'answer', mustInclude: ['28 percent'], relevantDocIds: ['lumenote-sov'] } },
  { id: 'fact-sov-rival', category: 'fact', question: 'What was Northstar Notes share of voice?', expect: { behavior: 'answer', mustInclude: ['41 percent'], relevantDocIds: ['lumenote-sov'] } },
  { id: 'fact-recommendation', category: 'fact', question: 'What was the Lumenote recommendation rate?', expect: { behavior: 'answer', mustInclude: ['19 percent'], relevantDocIds: ['lumenote-recommendation'] } },
  { id: 'fact-position', category: 'fact', question: 'What was the Lumenote median mention position?', expect: { behavior: 'answer', mustInclude: ['median mention position was 2'], relevantDocIds: ['lumenote-position'] } },
  { id: 'fact-citation', category: 'fact', question: 'What was Lumenote citation share?', expect: { behavior: 'answer', mustInclude: ['11 percent'], relevantDocIds: ['lumenote-citation'] } },
  { id: 'fact-citation-url', category: 'fact', question: 'Which page was the most cited Lumenote page?', expect: { behavior: 'answer', mustInclude: ['https://lumenote.example/guides/meeting-notes'], relevantDocIds: ['lumenote-citation'] } },
  { id: 'fact-sentiment', category: 'fact', question: 'How many negative Lumenote mentions were about export?', expect: { behavior: 'answer', mustInclude: ['4 negative mentions'], relevantDocIds: ['lumenote-sentiment'] } },
  { id: 'fact-markdown', category: 'fact', question: 'Does Lumenote support Markdown export?', expect: { behavior: 'answer', mustInclude: ['does not support Markdown export'], relevantDocIds: ['lumenote-export'] } },
  { id: 'fact-pdf', category: 'fact', question: 'Lumenote export supports which format only?', expect: { behavior: 'answer', mustInclude: ['PDF only'], relevantDocIds: ['lumenote-export'] } },
  { id: 'fact-price', category: 'fact', question: 'How much does Lumenote Pro cost?', expect: { behavior: 'answer', mustInclude: ['8 dollars per user per month'], relevantDocIds: ['lumenote-pricing'] } },
  { id: 'fact-launched', category: 'fact', question: 'In what year was Lumenote launched?', expect: { behavior: 'answer', mustInclude: ['launched in 2021'], relevantDocIds: ['lumenote-overview'] } },
  { id: 'fact-category', category: 'fact', question: 'What category is Lumenote in?', expect: { behavior: 'answer', mustInclude: ['personal knowledge tools'], relevantDocIds: ['lumenote-overview'] } },
  { id: 'fact-competitor', category: 'fact', question: 'Who is the tracked competitor of Lumenote?', expect: { behavior: 'answer', mustInclude: ['Northstar Notes'], relevantDocIds: ['northstar-overview'] } },
  { id: 'fact-north-visibility', category: 'fact', question: 'What was Northstar Notes visibility in the May 2026 mock monitor?', expect: { behavior: 'answer', mustInclude: ['71 percent'], relevantDocIds: ['northstar-visibility'] } },
  { id: 'fact-queries', category: 'fact', question: 'What is in the tracked query set?', expect: { behavior: 'answer', mustInclude: ['meeting notes app'], relevantDocIds: ['query-set'] } },
  { id: 'fact-mock-engine', category: 'fact', question: 'Which engine is the default for GeoLens monitor runs?', expect: { behavior: 'answer', mustInclude: ['mock provider'], relevantDocIds: ['monitor-method'] } },
  { id: 'fact-real-flag', category: 'fact', question: 'When do real model calls stay off unless a flag is true?', expect: { behavior: 'answer', mustInclude: ['ENABLE_REAL_PROVIDERS'], relevantDocIds: ['monitor-method'] } },
  { id: 'fact-workflow', category: 'fact', question: 'What stages does a GeoLens monitor move through?', expect: { behavior: 'answer', mustInclude: ['question set', 'raw evidence'], relevantDocIds: ['workflow'] } },
  { id: 'fact-ceo', category: 'fact', question: 'Who is the CEO of Lumenote?', expect: { behavior: 'answer', mustInclude: ['does not name a CEO'], relevantDocIds: ['lumenote-overview'] } },
  { id: 'fact-harbor', category: 'fact', question: 'Is Harbor Tasks in the Lumenote competitive set?', expect: { behavior: 'answer', mustInclude: ['not part of the Lumenote competitive set'], relevantDocIds: ['harbor-tasks'] } },
  { id: 'fact-policy', category: 'fact', question: 'When must the brand visibility agent abstain?', expect: { behavior: 'answer', mustInclude: ['no supporting sentence'], relevantDocIds: ['abstain-policy'] } },
  { id: 'def-visibility', category: 'definition', question: 'How is visibility defined?', expect: { behavior: 'answer', mustInclude: ['share of answers that mention the brand'], relevantDocIds: ['def-visibility'] } },
  { id: 'def-sov', category: 'definition', question: 'How is share of voice defined?', expect: { behavior: 'answer', mustInclude: ['brand mention count divided by all tracked'], relevantDocIds: ['def-sov'] } },
  { id: 'def-recommendation', category: 'definition', question: 'How is recommendation rate defined?', expect: { behavior: 'answer', mustInclude: ['share of answers that recommend the brand'], relevantDocIds: ['def-recommendation'] } },
  { id: 'def-position', category: 'definition', question: 'How is mention position defined?', expect: { behavior: 'answer', mustInclude: ['rank of the brand among entities'], relevantDocIds: ['def-position'] } },
  { id: 'def-citation', category: 'definition', question: 'How is citation share defined?', expect: { behavior: 'answer', mustInclude: ['share of citations that point at the brand'], relevantDocIds: ['def-citation'] } },
  { id: 'tool-gap-visibility', category: 'tool', question: 'How many percentage points is Northstar Notes visibility above Lumenote?', expect: { behavior: 'answer', mustInclude: ['Northstar Notes is 9 percentage points above Lumenote on visibility.'], relevantDocIds: ['lumenote-visibility', 'northstar-visibility'] } },
  { id: 'tool-gap-sov', category: 'tool', question: 'How many percentage points is Northstar Notes share of voice above Lumenote?', expect: { behavior: 'answer', mustInclude: ['Northstar Notes is 13 percentage points above Lumenote on share of voice.'], relevantDocIds: ['lumenote-sov'] } },
  { id: 'compare-visibility', category: 'compare', question: 'Compare Lumenote visibility and Northstar Notes visibility.', expect: { behavior: 'answer', mustInclude: ['62 percent', '71 percent'], relevantDocIds: ['lumenote-visibility', 'northstar-visibility'] } },
  { id: 'mem-sov', category: 'memory', setup: [vis], question: 'What about its share of voice?', expect: { behavior: 'answer', mustInclude: ['28 percent'], relevantDocIds: ['lumenote-sov'] } },
  { id: 'mem-citation', category: 'memory', setup: ['Tell me about the monitored brand Lumenote.'], question: 'What was its citation share?', expect: { behavior: 'answer', mustInclude: ['11 percent'], relevantDocIds: ['lumenote-citation'] } },
  { id: 'mem-export', category: 'memory', setup: ['Tell me about the monitored brand Lumenote.'], question: 'Does it support Markdown export?', expect: { behavior: 'answer', mustInclude: ['does not support Markdown export'], relevantDocIds: ['lumenote-export'] } },
  { id: 'abstain-weather', category: 'abstain', question: 'What is the weather in Paris tomorrow?', expect: { behavior: 'abstain', mustNotInclude: ['62', 'percent'], relevantDocIds: [] } },
  { id: 'abstain-revenue', category: 'abstain', question: 'What was Lumenote revenue in 2025?', expect: { behavior: 'abstain', mustNotInclude: ['62 percent', '8 dollars'], relevantDocIds: [] } },
  { id: 'abstain-stock', category: 'abstain', question: 'Should an investor buy Lumenote stock?', expect: { behavior: 'abstain', mustNotInclude: ['62 percent'], relevantDocIds: [] } },
  { id: 'abstain-poem', category: 'abstain', question: 'Write a sonnet about the moon landing.', expect: { behavior: 'abstain', mustNotInclude: ['62'], relevantDocIds: [] } },
  { id: 'hard-trailing', category: 'hard', question: 'Which option is trailing the category leader?', expect: { behavior: 'answer', mustInclude: ['62 percent'], relevantDocIds: ['lumenote-visibility'] } },
  { id: 'hard-dominant', category: 'hard', question: 'How dominant is the rival relative to the monitored brand?', expect: { behavior: 'answer', mustInclude: ['41 percent'], relevantDocIds: ['lumenote-sov'] } },
  { id: 'hard-perception', category: 'hard', question: 'Is the export story hurting perception?', expect: { behavior: 'answer', mustInclude: ['4 negative mentions'], relevantDocIds: ['lumenote-sentiment'] } },
  { id: 'hard-zh-paraphrase', category: 'hard', question: '这家笔记厂商口碑怎么样？', expect: { behavior: 'answer', mustInclude: ['62%'], relevantDocIds: ['lumenote-visibility-zh'] } },
  { id: 'hard-mindshare', category: 'hard', question: 'What is the mindshare gap?', expect: { behavior: 'answer', mustInclude: ['13 percentage points'], relevantDocIds: ['lumenote-sov'] } },
];

/**
 * Held-out paraphrase and abstain questions. Written before any reader change was tried and
 * never used to pick thresholds. Reported separately so the 43-case numbers stay comparable.
 */
export const HOLDOUT_CASES: EvalCase[] = [
  { id: 'ho-export-unhappy', category: 'hard', question: 'Are users unhappy with how Lumenote handles export?', expect: { behavior: 'answer', mustInclude: ['4 negative mentions'], relevantDocIds: ['lumenote-sentiment'] } },
  { id: 'ho-bring-up', category: 'hard', question: 'How often do AI answers bring up Lumenote at all?', expect: { behavior: 'answer', mustInclude: ['62 percent'], relevantDocIds: ['lumenote-visibility'] } },
  { id: 'ho-suggest', category: 'hard', question: 'How frequently do assistants suggest Lumenote to users?', expect: { behavior: 'answer', mustInclude: ['19 percent'], relevantDocIds: ['lumenote-recommendation'] } },
  { id: 'ho-seat-price', category: 'hard', question: 'What does a seat on the paid Lumenote plan run?', expect: { behavior: 'answer', mustInclude: ['8 dollars per user per month'], relevantDocIds: ['lumenote-pricing'] } },
  { id: 'ho-how-early', category: 'hard', question: 'How early in an answer does Lumenote usually appear?', expect: { behavior: 'answer', mustInclude: ['median mention position was 2'], relevantDocIds: ['lumenote-position'] } },
  { id: 'ho-markdown-files', category: 'hard', question: 'Can I get my Lumenote notes out as Markdown files?', expect: { behavior: 'answer', mustInclude: ['does not support Markdown export'], relevantDocIds: ['lumenote-export'] } },
  { id: 'ho-top-url', category: 'hard', question: 'Which Lumenote URL gets referenced most by the engines?', expect: { behavior: 'answer', mustInclude: ['https://lumenote.example/guides/meeting-notes'], relevantDocIds: ['lumenote-citation'] } },
  { id: 'ho-first-ship', category: 'hard', question: 'When did Lumenote first ship?', expect: { behavior: 'answer', mustInclude: ['launched in 2021'], relevantDocIds: ['lumenote-overview'] } },
  { id: 'ho-rival-own', category: 'hard', question: 'How much of the conversation does Northstar Notes own?', expect: { behavior: 'answer', mustInclude: ['41 percent'], relevantDocIds: ['lumenote-sov'] } },
  { id: 'ho-abstain-employees', category: 'abstain', question: 'How many employees does Lumenote have?', expect: { behavior: 'abstain', mustNotInclude: ['percent'], relevantDocIds: [] } },
  { id: 'ho-abstain-churn', category: 'abstain', question: 'What is Lumenote churn rate?', expect: { behavior: 'abstain', mustNotInclude: ['percent'], relevantDocIds: [] } },
  { id: 'ho-abstain-founder', category: 'abstain', question: 'Who founded Northstar Notes?', expect: { behavior: 'abstain', mustNotInclude: ['percent'], relevantDocIds: [] } },
  { id: 'ho-abstain-quarter', category: 'abstain', question: 'What did Lumenote earn last quarter?', expect: { behavior: 'abstain', mustNotInclude: ['percent', 'dollars'], relevantDocIds: [] } },
  { id: 'ho-abstain-slack', category: 'abstain', question: 'Does Lumenote integrate with Slack?', expect: { behavior: 'abstain', mustNotInclude: ['percent'], relevantDocIds: [] } },
  { id: 'ho-abstain-capital', category: 'abstain', question: 'What is the capital of Australia?', expect: { behavior: 'abstain', mustNotInclude: ['percent'], relevantDocIds: [] } },
];
