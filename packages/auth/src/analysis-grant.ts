import {
	checked,
	currentPolicy,
	type Grant,
	isId,
	isJob,
	isPurpose,
	only,
	PERMITTED,
	requireValid,
	timestamp,
} from './analysis-wire';

/** Signed, purpose-specific authority. Possession of a tenant or scheduler credential is insufficient. */
export function verifyAnalysisGrant(token: unknown): Grant {
	const data = checked(token, 'gauzy-analysis-grant');
	assertGrant(data);
	validateLifetime(data);
	return data;
}

function assertGrant(data: unknown): asserts data is Grant {
	only(data, [
		'iss',
		'aud',
		'job',
		'tenant',
		'org',
		'actor',
		'employee',
		'resource',
		'purpose',
		'fields',
		'revision',
		'digest',
		'prompt',
		'schema',
		'iat',
		'exp',
	]);
	requireValid(
		data.iss === 'gauzy' &&
			data.aud === 'gauzy-ai' &&
			isJob(data.job) &&
			isJob(data.resource) &&
			isPurpose(data.purpose) &&
			data.prompt === 'review-' + data.purpose + '-1' &&
			data.schema === 1,
	);
	requireValid(
		JSON.stringify(data.fields) ===
			JSON.stringify(PERMITTED[data.purpose]) &&
			typeof data.digest === 'string' &&
			/^[a-f0-9]{64}$/.test(data.digest),
	);
	validateScopeAndTimes(data);
}

function validateScopeAndTimes(data: Record<string, unknown>) {
	requireValid(
		[data.tenant, data.org, data.actor, data.employee].every(isId),
	);
	requireValid(
		[data.revision, data.iat, data.exp].every(Number.isSafeInteger),
	);
}

function validateLifetime(grant: Grant) {
	const policy = currentPolicy(grant, grant.purpose);
	const now = timestamp();
	requireValid(
		grant.revision === policy.revision &&
			grant.iat <= now &&
			now < grant.exp &&
			grant.exp <= policy.expires &&
			grant.exp - grant.iat <= 120,
	);
}
