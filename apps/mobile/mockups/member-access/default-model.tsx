import {
  SettingsChoiceRow,
  SettingsDisclosure,
  SettingsGroup,
  SettingsListPanel,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';
import { ignore } from './parts';

/**
 * Agents as a member sees it: Allowed and Functions are project rules for
 * managers, so only the person's own default model is left, built from
 * app/project/[id]/settings/model.tsx.
 */
export default function DefaultModel() {
  return (
    <SettingsScaffold title="Agents" detail state={{ error: undefined, saving: false }}>
      <SettingsGroup
        title="Default model"
        description="New sessions you start in this project use this model. A session can still switch to another allowed one."
      >
        <SettingsListPanel>
          <SettingsChoiceRow
            title="Automatic"
            subtitle="First allowed model · currently Claude Opus 5.5"
            selected
            onPress={ignore}
          />
          <SettingsChoiceRow
            title="Claude Opus 5.5"
            subtitle="claude-opus-5-5"
            selected={false}
            onPress={ignore}
          />
          <SettingsChoiceRow
            title="Claude Sonnet 5.5"
            subtitle="claude-sonnet-5-5"
            selected={false}
            onPress={ignore}
          />
        </SettingsListPanel>
        <SettingsDisclosure title="More models">
          <SettingsListPanel>
            <SettingsChoiceRow
              title="Claude Haiku 5.5"
              subtitle="claude-haiku-5-5"
              selected={false}
              onPress={ignore}
            />
          </SettingsListPanel>
        </SettingsDisclosure>
      </SettingsGroup>
    </SettingsScaffold>
  );
}
