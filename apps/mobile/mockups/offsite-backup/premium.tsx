import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '../../components/Icon';
import {
  CardRow,
  CardText,
  Eyebrow,
  IconTile,
  PremiumCard,
  Tag,
  TrailingValue,
} from '../../components/premium/PremiumChrome';
import { premiumFeatures } from '../../components/premium/premiumFeatures';
import { SettingsScaffold } from '../../components/settings/SettingsChrome';
import { Toggle } from '../../components/ui';
import { ignore } from './parts';

/** Today's Premium page with the proposed feature; it opens Backup, where the location is switched on. */
export default function Premium() {
  const { theme } = useUnistyles();
  const available = premiumFeatures.filter((feature) => feature.settingsKey !== null);
  const soon = premiumFeatures.filter((feature) => feature.id === 'teams');
  return (
    <SettingsScaffold title="Verity Premium" detail>
      <View style={styles.stack}>
        <PremiumCard selected>
          <IconTile name="zap" accent />
          <CardText title="Subscription" subtitle="Connected to Uplink" />
          <Tag label="Active" tone="ok" />
        </PremiumCard>
        <CardRow
          title="Subscription key"
          subtitle="Stored encrypted on your server"
          trailing={<TrailingValue>Replace</TrailingValue>}
          onPress={ignore}
        />
      </View>
      <View style={styles.stack}>
        <Eyebrow>Features</Eyebrow>
        {available.map((feature) => (
          <PremiumCard key={feature.id}>
            <CardText title={feature.name} subtitle={feature.description} />
            <Toggle value />
          </PremiumCard>
        ))}
        <PremiumCard onPress={ignore} accessibilityLabel="Verity Backup, open Backup settings">
          <CardText title="Verity Backup" subtitle="Remote copy only you can open" />
          <TrailingValue>Set up</TrailingValue>
          <Icon name="chevron-right" size={18} color={theme.colors.textMuted} />
        </PremiumCard>
        {soon.map((feature) => (
          <PremiumCard key={feature.id} soft>
            <IconTile name={feature.icon} />
            <CardText title={feature.name} subtitle={feature.description} />
            <Tag label="Soon" />
          </PremiumCard>
        ))}
      </View>
    </SettingsScaffold>
  );
}

const styles = StyleSheet.create((theme) => ({ stack: { gap: theme.spacing.sm } }));
