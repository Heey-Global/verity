import { useState } from 'react';

import { SettingsScaffold } from '../../components/settings/SettingsChrome';
import { Button, Card, TextField } from '../../components/ui';
import { ignore } from '../ai-accounts/parts';

/** An existing provider. Adding one opens the same form with empty fields. */
export default function Account() {
  const [label, setLabel] = useState('DeepInfra');
  const [baseUrl, setBaseUrl] = useState('https://api.deepinfra.com/v1/openai');
  const [apiKey, setApiKey] = useState('');

  return (
    <SettingsScaffold
      title="OpenCode"
      detail
      footer={<Button label="Save changes" onPress={ignore} fullWidth />}
    >
      <Card stacked>
        <TextField label="Name" value={label} onChangeText={setLabel} />
        <TextField
          label="Provider address"
          value={baseUrl}
          onChangeText={setBaseUrl}
          keyboardType="url"
          literal
        />
        <TextField
          label="API key"
          value={apiKey}
          onChangeText={setApiKey}
          placeholder="Leave blank to keep the current key"
          secret
          literal
        />
      </Card>
    </SettingsScaffold>
  );
}
