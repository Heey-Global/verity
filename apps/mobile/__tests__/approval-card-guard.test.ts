// Every approval looks the same and is readable (docs/design-system.md § 5.8):
// a request is decided on the shared `ApprovalCard`, and no approval shows its
// request as JSON. Both broke silently before — each card copied its own head
// and buttons, and the generic card printed `JSON.stringify(input)` — and both
// looked fine in every test of the card that did it.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative, sep } from 'node:path';

const MOBILE_ROOT = join(__dirname, '..');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const all = files(join(MOBILE_ROOT, 'components'));

/** A component that decides a request, found by name, so a new one is guarded from its first line. */
const DECIDING = /(?:Approval(?:Card|Prompt|Host)|PinnedPlan|InquiryCards)\.tsx$/;
/** What such a component shows of a request. */
const SHOWING = /PermissionRequest(?:Details|Preview)\.tsx$/;

const source = (path: string) => readFileSync(path, 'utf8');
// Settings and assistant cards decide the same requests without "Approval" in the filename.
const DECISION_CALL = /\b(?:decideVerityApproval|decideProjectEgress|decideQAApproval)\s*\(/;
const deciding = all.filter(
  (path) =>
    basename(path) !== 'ApprovalCard.tsx' &&
    (DECIDING.test(path) || (path.endsWith('.tsx') && DECISION_CALL.test(source(path)))),
);
const approvalPath = [
  ...deciding,
  ...all.filter((path) => SHOWING.test(path)),
  join(MOBILE_ROOT, 'app/session/[id].tsx'),
];

const rel = (path: string) => relative(MOBILE_ROOT, path).split(sep).join('/');

it('finds the approval components it guards', () => {
  // A rename that hid them from the pattern would leave nothing guarded.
  expect(deciding.map(rel)).toEqual(
    expect.arrayContaining([
      'components/DockerApprovalCard.tsx',
      'components/NetworkApprovalPrompt.tsx',
      'components/PinnedPlan.tsx',
      'components/QAApprovalCard.tsx',
      'components/project/DevServerApprovalHost.tsx',
      'components/SecretApprovalCard.tsx',
      'components/session/PermissionApprovalCard.tsx',
      'components/settings/ProjectDestinations.tsx',
      'components/verity/HandoffCard.tsx',
    ]),
  );
});

it('never renders a request as JSON', () => {
  const offenders = approvalPath
    .filter((path) => /\bJSON\.stringify\b|\bpermissionInputText\b/.test(source(path)))
    .map(rel);
  expect(offenders).toEqual([]);
});

it('draws decisions only through ApprovalCard', () => {
  // A decision label on a Button of its own means a card drew its own button row.
  const decision = /\blabel=\{?\s*["'`](?:Allow|Deny|Reject|Always allow|Implement|Cancel plan)\b/;
  const ownButtons = approvalPath.filter((path) => decision.test(source(path))).map(rel);
  expect(ownButtons).toEqual([]);
  // Each deciding component renders the shared card, or hands the request to one that does.
  const guarded = new Set(deciding.map((path) => basename(path, '.tsx')));
  const frameless = deciding
    .filter((path) => {
      const text = source(path);
      if (
        /<ApprovalCard\b/.test(text) &&
        /\bApprovalCard\b[^;]*from '(?:\.\/|\.\.\/)*(?:ui|components\/ui)'/s.test(text)
      )
        return false;
      return ![...guarded].some(
        (name) => name !== basename(path, '.tsx') && new RegExp(`<${name}\\b`).test(text),
      );
    })
    .map(rel);
  expect(frameless).toEqual([]);
});
