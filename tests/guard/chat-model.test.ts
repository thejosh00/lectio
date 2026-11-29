/**
 * I24 (M28, PLAN.md §20): the app's one model call is the learner's chat, through `claude -p` with
 * nothing to act with. No model SDK, and no other code starts `claude`.
 */
import {expect, test} from 'bun:test';
import {readdirSync, readFileSync, statSync} from 'node:fs';
import {join, relative} from 'node:path';
import {claudeArgs} from '../../src/server/chat.ts';

const ROOT = join(import.meta.dir, '..', '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

test('no model SDK is a dependency', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const deps = Object.keys({...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies});
  expect(deps.filter(name => /anthropic|openai|@ai-sdk|^ai$|langchain|cohere|mistral|generative-ai|@google\/genai|ollama|groq/i.test(name))).toEqual([]);
});

test('only src/server/chat.ts starts a process that mentions claude', () => {
  const starters = sourceFiles(join(ROOT, 'src')).filter(path => {
    const text = readFileSync(path, 'utf8');
    return /\b(Bun\.spawn|spawnSync|spawn\(|execFile|exec\(|Bun\.\$)/.test(text) && /claude/i.test(text);
  });
  expect(starters.map(path => relative(ROOT, path))).toEqual(['src/server/chat.ts']);
});

test('the chat runs claude with no tools, no MCP servers, no settings, no skills and no saved session', () => {
  const args = claudeArgs('sonnet');
  expect(args[0]).toBe('-p');
  expect(args[args.indexOf('--tools') + 1]).toBe('');
  expect(args[args.indexOf('--setting-sources') + 1]).toBe('');
  for (const flag of ['--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence']) expect(args).toContain(flag);
  for (const flag of ['--resume', '--continue', '--allowedTools', '--allowed-tools', '--mcp-config', '--add-dir', '--dangerously-skip-permissions', '--permission-mode']) expect(args).not.toContain(flag);
});
