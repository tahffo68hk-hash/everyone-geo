import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { BrandAgent } from './agent';
import { KnowledgeIndex } from './index-store';
import { assertEvalFloors, formatEvalMarkdown, runEval } from './eval/run';
import { formatLoadMarkdown, runLoadTest } from './loadtest';
import { buildChatRequest, completeChat } from './synthesizer';

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'eval') {
    const report = runEval();
    const markdown = formatEvalMarkdown(report);
    process.stdout.write(markdown);
    const out = flagValue(args, '--out');
    if (out) {
      const path = resolve(out);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(report, null, 2));
      process.stderr.write(`\nWrote ${path}\n`);
    }
    if (args.includes('--check')) {
      const problems = assertEvalFloors(report);
      if (problems.length) {
        process.stderr.write(`\nEval floor failed: ${problems.join('; ')}\n`);
        process.exitCode = 1;
      }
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
    const local = new BrandAgent().answer(question);
    const passages = local.citations.flatMap(id => {
      const doc = new KnowledgeIndex().getById(id);
      return doc ? [{ id: doc.id, text: doc.text }] : [];
    });
    const request = buildChatRequest({ question, passages });
    process.stderr.write(`Live request would POST ${request.url} (authorization header not printed).\n`);
    const text = await completeChat({ question, passages, allowNetwork: true });
    process.stdout.write(`${JSON.stringify({ local: local.answer, live: text }, null, 2)}\n`);
    return;
  }
  process.stderr.write('Usage: cli.ts eval [--check] [--out file] | loadtest [--duration ms] [--concurrency n] | live [--question text]\n');
  process.exitCode = 1;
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
