// Prints the tables project network protection keeps on a host from boot on, as shipped.
import { protectedBuildBootstrapRules } from '../../../packages/server/src/project-egress-build-host.js';
import { projectEgressBootstrapRules } from '../../../packages/server/src/project-egress-host.js';

process.stdout.write(`${projectEgressBootstrapRules()}\n${protectedBuildBootstrapRules()}\n`);
