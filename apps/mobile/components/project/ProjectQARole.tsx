import { qaRowView, type ProjectQASummary } from '@verity/mobile';

import { Button, Group, Row, SectionHeader, StatusTag, TileMark } from '../ui';

/**
 * The project's pinned Roles group with its QA row (docs/ci-supervision.md):
 * whether QA needs you, watches failing work or sees all clear, and in a few
 * words what it does. Green only after a fresh, complete check.
 */
export function ProjectQARole({
  summary,
  canManage,
  onOpen,
  onTurnOn,
  selected = false,
}: {
  summary: ProjectQASummary;
  canManage: boolean;
  onOpen: () => void;
  onTurnOn: () => void;
  /** QA is open beside the project (the wide layout's right column). */
  selected?: boolean;
}) {
  const view = qaRowView(summary);
  const off = view.state === 'off';
  const quiet = off || view.state === 'paused';
  const attention = view.state === 'needsYou' || view.state === 'access';
  const tag =
    view.state === 'needsYou' ? (
      <StatusTag intent="needsSetup" label="Needs you" />
    ) : view.state === 'access' ? (
      <StatusTag intent="needsSetup" label="Check access" />
    ) : view.state === 'watching' ? (
      <StatusTag intent={summary.qaRepair ? 'action' : 'unknown'} label="Watching" />
    ) : view.state === 'clear' ? (
      <StatusTag intent="ready" label="All clear" />
    ) : undefined;
  return (
    <>
      <SectionHeader title="Roles" />
      <Group>
        {off ? (
          <Row
            title="QA"
            subtitle={view.subtitle}
            leading={{ icon: 'shield', quiet: true }}
            action={
              canManage ? (
                <Button label="Turn on" size="small" variant="secondary" onPress={onTurnOn} />
              ) : undefined
            }
          />
        ) : (
          <Row
            title="QA"
            subtitle={view.subtitle}
            tag={tag}
            leading={{
              icon: 'shield',
              ...(attention
                ? { intent: 'needsSetup' as const }
                : view.state === 'clear'
                  ? { intent: 'ready' as const }
                  : {}),
              ...(quiet ? { quiet: true } : {}),
              ...(summary.qaRepair
                ? { marks: { bottom: <TileMark tone="action" glyph="loader" /> } }
                : {}),
            }}
            active={selected}
            navigates
            onPress={onOpen}
            accessibilityHint="Opens the project's QA"
          />
        )}
      </Group>
    </>
  );
}
