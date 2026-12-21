import { ForbiddenException } from '@nestjs/common';

/**
 * Legacy requests lack a signed purpose, employee and expiry. A deployment using
 * protected analysis must never fall back to those requests, even on a bad setting.
 */
export function requireStandaloneAnalysis(): void {
	const mode = process.env.GAUZY_ANALYSIS_ENABLED;
	if (mode !== undefined && mode !== 'false') {
		throw new ForbiddenException('Use an approved employee review.');
	}
}
