import { ProviderUsageStrip } from '../../components/ProviderUsage';
import { MemberHome } from './home-parts';
import { USAGE_ROWS } from './parts';

/** Home's usage strip: each provider's default account, exactly as today with one account. */
export default function HomeUsageMockup() {
  return <MemberHome usage={<ProviderUsageStrip rows={USAGE_ROWS} />} />;
}
