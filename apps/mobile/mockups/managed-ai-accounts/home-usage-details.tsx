import { ProviderUsageDetailsSheet, ProviderUsageStrip } from '../../components/ProviderUsage';
import { MemberHome } from './home-parts';
import { ignore, USAGE_ROWS } from './parts';

/** A tap on the strip: every account, the default one marked. */
export default function HomeUsageDetailsMockup() {
  return (
    <MemberHome
      usage={<ProviderUsageStrip rows={USAGE_ROWS} />}
      overlay={<ProviderUsageDetailsSheet rows={USAGE_ROWS} onClose={ignore} />}
    />
  );
}
