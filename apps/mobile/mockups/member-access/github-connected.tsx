import { GitHubAccount } from './github-parts';

/** After the member connected their own GitHub account. */
export default function GitHubAccountConnected() {
  return <GitHubAccount login="alex-dev" />;
}
