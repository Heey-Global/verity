import { Group, Row } from '../../components/ui';

const ignore = () => undefined;

export interface SampleSource {
  kind: 'page' | 'decision' | 'source';
  title: string;
  detail: string;
}

/** The knowledge an answer rests on; each row opens the page in the app. */
export function SourceRows({ sources }: { sources: readonly SampleSource[] }) {
  return (
    <Group>
      {sources.map((source) => (
        <Row
          key={source.title}
          leading={{
            icon:
              source.kind === 'decision'
                ? 'check-square'
                : source.kind === 'source'
                  ? 'paperclip'
                  : 'book-open',
          }}
          title={source.title}
          subtitle={source.detail}
          navigates
          onPress={ignore}
        />
      ))}
    </Group>
  );
}

export const PAIRING_SOURCES: readonly SampleSource[] = [
  { kind: 'page', title: 'Paired devices and browsers', detail: 'Wiki · verity' },
  {
    kind: 'decision',
    title: 'One entry per installation, replaced after first use',
    detail: 'Decision · current · verity',
  },
];
