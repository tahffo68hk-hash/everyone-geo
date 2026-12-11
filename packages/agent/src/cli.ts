import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { BrandAgent } from './agent';
import { resolveEmbeddingBackend, type EmbeddingBackendName } from './embeddings';
import { formatAblationMarkdown, runFusionAblation } from './eval/ablate';
import { assertEvalFloors, formatEvalMarkdown, runEval, type CaseSet } from './eval/run';
import { formatLoadMarkdown, runLoadTest } from './loadtest';
import { buildChatRequest, completeChat, resolveSynthesizerMode } from './synthesizer';

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'eval') {
    const embedding = embeddingFlag(args);
    const llm = args.includes('--llm');
    if (llm) {
      const missing = llmPreflight(process.env);
      if (missing.length) {
        process.stderr.write(
          `LLM eval refused (${missing.join(', ')}). No provider was called and no report was written.\n`
          + 'Required: ENABLE_REAL_PROVIDERS=true, AGENT_SYNTHESIZER=openai-compatible, AGENT_API_KEY.\n'
          + 'The offline extractive eval is: pnpm --filter @geo/agent eval -- --check\n',
        );
        process.exitCode = 1;
        return;
      }
    }
    const caseSet = caseSetFlag(args);
    const report = await runEval({
      caseSet,
      embedding,
      synthesis: llm ? 'openai-compatible' : 'extractive',
      allowNetwork: llm,
    });
    const markdown = formatEvalMarkdown(report);
    process.stdout.write(markdown);
    const out = flagValue(args, '--out');
    if (out) {
      const path = resolve(out);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(report, null, 2));
      process.stderr.write(`\nWrote ${path}\n`);
    }
    if (args.includes('--check') && caseSet === 'holdout') {
      process.stderr.write('\nHoldout set is report-only; --check floors apply to the main set.\n');
    } else if (args.includes('--check')) {
      const problems = assertEvalFloors(report);
      if (problems.length) {
        process.stderr.write(`\nEval floor failed: ${problems.join('; ')}\n`);
        process.exitCode = 1;
      }
    }
    return;
  }
  if (command === 'ablate') {
    const rows = await runFusionAblation();
    process.stdout.write(formatAblationMarkdown(rows));
    const out = flagValue(args, '--out');
    if (out) {
      const path = resolve(out);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(rows, null, 2));
      process.stderr.write(`\nWrote ${path}\n`);
    }
    return;
  }
  if (command === 'loadtest') {
    const durationMs = numberFlag(args, '--duration', 2000);
    const concurrency = numberFlag(args, '--concurrency', 8);
    const report = await runLoadTest({ durationMs, concurrency });
    process.stdout.write(`${formatLoadMarkdown(report)}\n`);
    process.stdout.write(`${JSON.stringify(report)}\n`);
    return;
  }
  if (command === 'live') {
    const question = flagValue(args, '--question') || 'What was Lumenote visibility in the May 2026 mock monitor?';
    const agent = await BrandAgent.create({ backend: embeddingFlag(args) });
    const local = await agent.answer(question);
    const passages = local.citations.flatMap(id => {
      const doc = agent.knowledge.getById(id);
      return doc ? [{ id: doc.id, text: doc.text }] : [];
    });
    const request = buildChatRequest({ question, passages });
    process.stderr.write(`Live request would POST ${request.url} (authorization header not printed).\n`);
    const text = await completeChat({ question, passages, allowNetwork: true });
    process.stdout.write(`${JSON.stringify({ local: local.answer, live: text, embedding: agent.embedding }, null, 2)}\n`);
    return;
  }
  process.stderr.write('Usage: cli.ts eval [--check] [--llm] [--set main|holdout] [--embedding minilm|hash|openai] [--out file] | ablate [--out file] | loadtest [--duration ms] [--concurrency n] | live [--question text]\n');
  process.exitCode = 1;
}

function llmPreflight(env: NodeJS.ProcessEnv): string[] {
  const missing: string[] = [];
  if (env.ENABLE_REAL_PROVIDERS !== 'true') missing.push('ENABLE_REAL_PROVIDERS');
  if (env.AGENT_SYNTHESIZER !== 'openai-compatible') missing.push('AGENT_SYNTHESIZER');
  if (!env.AGENT_API_KEY?.trim()) missing.push('AGENT_API_KEY');
  if (resolveSynthesizerMode(env) !== 'openai-compatible' && missing.length === 0) missing.push('AGENT_SYNTHESIZER');
  return missing;
}

function embeddingFlag(args: string[]): EmbeddingBackendName | undefined {
  const raw = flagValue(args, '--embedding');
  if (!raw) return undefined;
  return resolveEmbeddingBackend({ EMBEDDING_BACKEND: raw });
}

function caseSetFlag(args: string[]): CaseSet {
  const raw = flagValue(args, '--set') ?? 'main';
  if (raw === 'main' || raw === 'holdout') return raw;
  throw new Error(`UNKNOWN_CASE_SET:${raw}`);
}

function flagValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index === -1) return undefined;
  return args[index + 1];
}

function numberFlag(args: string[], flag: string, fallback: number): number {
  const raw = flagValue(args, flag);
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`Invalid ${flag}`);
  return value;
}

void main().catch(error => {
  const message = error instanceof Error ? error.message : 'CLI_FAILED';
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
