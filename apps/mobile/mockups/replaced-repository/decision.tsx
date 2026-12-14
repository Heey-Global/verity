import { Button, Card, Group, SectionHeader, Text } from '../../components/ui';
import { ProjectPageSample } from '../project-status/parts';

const ignore = () => undefined;

/**
 * The repository was deleted and recreated empty on GitHub: Verity followed the
 * new repository but uploads nothing until someone decides, from the same stacked
 * attention card the QA consent uses.
 */
export default function DecisionMockup() {
  return (
    <ProjectPageSample
      name="Sellfast"
      description="Shop and checkout"
      project={{ state: 'active', lifecycleState: 'active', provisionError: null }}
      needsYou={
        <>
          <SectionHeader title="Needs you · 1" />
          <Card stacked attention>
            <Text>heey-global/sellfast was recreated on GitHub</Text>
            <Text variant="footnote">
              The new repository is empty. This server still has the project&apos;s previous
              history. Upload it to the new repository, or start empty and keep the previous history
              only on this server.
            </Text>
            <Group>
              <Button label="Upload previous history" onPress={ignore} />
              <Button label="Start empty" variant="secondary" onPress={ignore} />
            </Group>
          </Card>
        </>
      }
    />
  );
}
