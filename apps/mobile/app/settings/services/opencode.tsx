import { Redirect } from 'expo-router';

/** OpenCode providers are added and chosen under AI Account; older links land there. */
export default function LegacyProviderSettings() {
  return <Redirect href="/settings/ai-accounts" />;
}
