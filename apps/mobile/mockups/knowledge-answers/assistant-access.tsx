import {
  SettingsChoiceRow,
  SettingsGroup,
  SettingsListPanel,
  SettingsScaffold,
} from '../../components/settings/SettingsChrome';

const ignore = () => undefined;

/** Project settings › Agents › Assistant: the same three levels, now saying that access includes reading knowledge. */
export default function AssistantAccessMockup() {
  return (
    <SettingsScaffold
      title="Assistant"
      detail
      state={{ error: undefined, saving: false }}
      onRetry={ignore}
    >
      <SettingsGroup
        title="Project access"
        description="Work the assistant starts here runs with your permissions in this project. With access it also reads this project's Wiki, decisions and sources to answer you, and sends nothing from them without your approval."
      >
        <SettingsListPanel>
          <SettingsChoiceRow
            title="Off · no access"
            subtitle="The assistant cannot act in this project or read its knowledge"
            selected={false}
            onPress={ignore}
          />
          <SettingsChoiceRow
            title="Tasks only"
            subtitle="Reads this project’s knowledge and files tasks into its backlog"
            selected
            onPress={ignore}
          />
          <SettingsChoiceRow
            title="Tasks and sessions"
            subtitle="Also hands work to this project’s sessions"
            selected={false}
            onPress={ignore}
          />
        </SettingsListPanel>
      </SettingsGroup>
    </SettingsScaffold>
  );
}
