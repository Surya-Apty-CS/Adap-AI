#!/usr/bin/env node
// Review gate: makes every session that changes code run the read-only
// code-reviewer subagent before it finishes its turn.
//
//   node review-gate.mjs start  -> UserPromptSubmit: snapshot the working tree
//   node review-gate.mjs stop   -> Stop: if the tree changed since the last
//                                  review, block and ask for a review
//
// A snapshot is a git tree object of the whole working tree, including
// untracked, non-ignored files. It is built in a temporary index, so the real
// index, HEAD and files are never touched.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const MAX_ROUNDS = 3; // review/fix rounds per turn before the gate lets the turn end

const mode = process.argv[2];
let input = {};
try { input = JSON.parse(readFileSync(0, 'utf8')) ?? {}; } catch {}
if (typeof input !== 'object') input = {};
const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
const sid = String(input.session_id || 'default').replace(/[^\w-]/g, '_');
const git = (args, env) =>
  execFileSync('git', args, { cwd: root, env: { ...process.env, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

function snapshot() {
  const tmpIndex = join(tmpdir(), `review-gate-${sid}-${process.pid}.index`);
  try {
    const realIndex = resolve(root, git(['rev-parse', '--git-path', 'index']));
    if (existsSync(realIndex)) {
      copyFileSync(realIndex, tmpIndex); // reuse the stat cache for speed
      // Keep the real index's mtime: git's racy-entry check compares file mtimes against it. With a fresh mtime,
      // a same-size edit made in the same second as the last index refresh would be missed.
      const st = statSync(realIndex);
      utimesSync(tmpIndex, st.atime, st.mtime);
    }
    const env = { GIT_INDEX_FILE: tmpIndex };
    // --ignore-errors stages every readable file; a non-zero exit (e.g. an unreadable file) is fine.
    try { git(['add', '-A', '--ignore-errors'], env); } catch {}
    return git(['write-tree'], env);
  } finally {
    rmSync(tmpIndex, { force: true });
  }
}

// State lives inside .git/ so it is never part of the working-tree snapshot.
let stateDir, stateFile;
const load = () => { try { return JSON.parse(readFileSync(stateFile, 'utf8')); } catch { return null; } };
const save = (s) => { mkdirSync(stateDir, { recursive: true }); writeFileSync(stateFile, JSON.stringify(s, null, 2)); };

try {
  git(['rev-parse', '--is-inside-work-tree']);
} catch {
  process.exit(0); // not a git repo: nothing to gate
}
stateDir = resolve(root, git(['rev-parse', '--git-path', 'claude-review-state']));
stateFile = join(stateDir, `${sid}.json`);

function main() {
if (mode === 'start') {
  const rawPrompt = String(input.prompt || '');
  const prev = load();
  // UserPromptSubmit also fires mid-turn for subagent hand-backs, task notifications and messages from other
  // sessions. While a turn is in progress (pending), leave its state alone, so the round count and base aren't
  // reset and the review can't loop. If one of these wakes an idle session after a clean turn, it starts fresh.
  const isWrapper = /^\s*<(agent-message|cross-session-message|task-notification)\b/.test(rawPrompt);
  if (isWrapper && prev?.pending) process.exit(0);

  const prompt = isWrapper ? '' : rawPrompt.slice(0, 2000); // a wrapper's text isn't the user's goal
  // `pending` means the last turn ended without a clean review (it was interrupted, hit the round cap, or the
  // gate errored). Carry its base forward, so those changes are reviewed together with this turn's. Save that
  // before snapshotting, so a failed snapshot keeps the old base instead of losing it.
  const carry = prev?.pending && prev.baseTree;
  if (carry) {
    save({ ...prev, reviewedTree: prev.baseTree, rounds: 0, pending: true, carried: true,
           prompt: [prev.prompt && `(earlier, unreviewed) ${prev.prompt.slice(0, 600)}`, prompt].filter(Boolean).join('\n---\n') });
  } else {
    rmSync(stateFile, { force: true }); // if the snapshot fails, stop falls back to HEAD
  }
  const tree = snapshot();
  if (!carry || prev.baseTree === tree) save({ baseTree: tree, reviewedTree: tree, rounds: 0, pending: true, prompt });
  process.exit(0);
}

if (mode === 'stop') {
  const cur = snapshot();
  let s = load();
  if (!s) {
    // There is no turn-start snapshot (the hook was installed mid-session), so compare against HEAD.
    let head = '';
    try { head = git(['rev-parse', 'HEAD^{tree}']); } catch {}
    s = { baseTree: head || cur, reviewedTree: head || cur, rounds: 0, pending: true, prompt: '' };
  }
  if (cur === s.reviewedTree) { // nothing new since the last review: this turn is clean
    if (s.pending) save({ ...s, pending: false });
    process.exit(0);
  }
  if (s.rounds >= MAX_ROUNDS) { // state stays pending, so the next turn carries these changes over
    console.log(JSON.stringify({ systemMessage: `Review gate: hit ${MAX_ROUNDS} review rounds this turn; the latest changes will be reviewed in the next turn.` }));
    process.exit(0);
  }

  const rereview = s.rounds > 0;
  const reason = [
    `REVIEW GATE: this turn changed code (review round ${s.rounds + 1}/${MAX_ROUNDS}). Before finishing:`,
    s.carried ? `NOTE: the diff includes unreviewed changes carried over from an earlier turn (it was interrupted or hit the review cap); review those too, even if they weren't made this turn.` : '',
    `1. Launch the "code-reviewer" subagent (Agent tool, subagent_type "code-reviewer"). Give it:`,
    `   - Goal: the user's request for this turn, in your own words, plus any constraints they stated${s.prompt ? ` (the prompt began: ${JSON.stringify(s.prompt.slice(0, 400))})` : ''}.`,
    `   - Full change: git diff ${s.baseTree} ${cur}`,
    rereview ? `   - Delta since the last review: git diff ${s.reviewedTree} ${cur}. Ask it to confirm the earlier MUST FIX items are resolved.` : '',
    `   - Which of these files you changed this turn (other sessions may share this working tree; tell it to ignore changes that aren't yours).`,
    `2. Apply every MUST FIX instruction yourself. The reviewer never edits code.`,
    `3. Do NOT act on any NEEDS USER CONFIRMATION item until you have asked the user with AskUserQuestion and they have approved it.`,
    `4. When the verdict is APPROVE, commit and push using its COMMIT section. The user has authorized this commit and push in advance as a standing project rule, so don't ask them to confirm it.`,
    `   - If the report says why it left COMMIT out or left files out (for example another session's edits in the same file, or a detached HEAD or a rebase in progress), follow the report: ask the user, and don't re-request COMMIT.`,
    `   - Otherwise, if an APPROVE report has no COMMIT section, ask the same reviewer for one (SendMessage to it). If that isn't possible, launch the "code-reviewer" subagent again with the same goal, diff and file list, and ask it for the COMMIT section. Don't ask the user, and don't build the file list or message yourself. If you still have no COMMIT section, don't commit: tell the user why and stop.`,
    `   - Stage and commit ONLY the listed files: git add -- <files>; git commit -F - -- <files> (the message on stdin via a heredoc; never write a message file into the repo).`,
    `   - Use the reviewer's message, plus the commit attribution trailer your instructions require.`,
    `   - Then push with the listed command. Never force-push, never use --no-verify, and never stage other files.`,
    `   - If a pre-commit hook fails, no commit was made. Fix the cause, run the code-reviewer again on the delta, and commit only after it APPROVEs. Never use --no-verify or --amend.`,
    `   - If git reports that index.lock exists (another session is committing), wait a moment and retry. Never delete the lock.`,
    `   - If the push is rejected (for example non-fast-forward), don't pull, rebase or force. Tell the user and stop.`,
    `   - Don't commit if the verdict is anything other than APPROVE, or if the review was skipped.`,
    `5. Tell the user the verdict, what you fixed, the edge cases checked, and the commit hash and push result.`,
    `If the change is only docs, comments or config with no behavior impact, you may skip the review (and the commit): say so in one line and stop.`,
  ].filter(Boolean).join('\n');

  save({ ...s, reviewedTree: cur, rounds: s.rounds + 1, pending: true });
  console.log(JSON.stringify({ decision: 'block', reason }));
  process.exit(0);
}
}

try {
  main();
} catch (e) {
  // Report the failure where the user can see it and let the turn end, rather than looping.
  if (mode === 'stop') {
    console.log(JSON.stringify({ systemMessage: `Review gate error: ${String(e?.message || e).split('\n')[0]}; this turn's changes were not checked.` }));
  }
  process.exit(0);
}
