import {
	createCipheriv,
	createDecipheriv,
	createHash,
	randomBytes,
} from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThanOrEqual, Repository } from 'typeorm';
import {
	ProtectedAnalysisJob,
	type AnalysisState,
} from '@packages/entities/protectedAnalysisJob.entity';
import { verifyAnalysisGrant } from '@packages/auth/analysis-grant';
import {
	destination,
	exchange,
	type Grant,
	isJob,
	only,
	requireValid,
	sha,
	signed,
	timestamp,
} from '@packages/auth/analysis-wire';
import { ReviewModel } from '@packages/ai/review-model';
import { TriggerService } from './trigger.service';
import { TRIGGER_TASKS } from './trigger.tasks';

function sealKey() {
	const secret = process.env.GAUZY_ANALYSIS_SIGNING_KEY;
	requireValid(secret && secret.length >= 44);
	return createHash('sha256')
		.update('analysis-receipt-v1:')
		.update(secret)
		.digest();
}

function seal(grant: string) {
	const iv = randomBytes(12);
	const cipher = createCipheriv('aes-256-gcm', sealKey(), iv, {
		authTagLength: 16,
	});
	const sealed = Buffer.concat([
		cipher.update(grant, 'utf8'),
		cipher.final(),
	]);
	return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString(
		'base64url',
	);
}

function open(value: string) {
	const bytes = Buffer.from(value, 'base64url');
	// A receipt contains a 12-byte IV, a full 16-byte tag and a non-empty sealed grant.
	requireValid(bytes.length > 28 && bytes.toString('base64url') === value);
	const cipher = createDecipheriv(
		'aes-256-gcm',
		sealKey(),
		bytes.subarray(0, 12),
		{ authTagLength: 16 },
	);
	cipher.setAuthTag(bytes.subarray(12, 28));
	return Buffer.concat([
		cipher.update(bytes.subarray(28)),
		cipher.final(),
	]).toString('utf8');
}

@Injectable()
export class AnalysisJobs {
	private readonly jobs: Repository<ProtectedAnalysisJob>;
	private readonly model: ReviewModel;
	private readonly trigger: TriggerService;

	constructor(
		@InjectRepository(ProtectedAnalysisJob)
		jobs: Repository<ProtectedAnalysisJob>,
		model: ReviewModel,
		trigger: TriggerService,
	) {
		this.jobs = jobs;
		this.model = model;
		this.trigger = trigger;
	}

	private requireDispatch() {
		const mode = process.env.GAUZY_ANALYSIS_DISPATCH;
		requireValid(
			mode === 'inline' ||
				(mode === 'trigger' &&
					process.env.TRIGGER_DEV_ENABLED === 'true' &&
					this.trigger.isEnabled() &&
					(process.env.GAUZY_ANALYSIS_WORKER_KEY?.length ?? 0) >= 32),
		);
		return mode;
	}

	private authorize(token: string) {
		const grant = verifyAnalysisGrant(token);
		const origin = destination(process.env.GAUZY_ANALYSIS_PEER_ORIGIN);
		const target = this.model.authorize(grant);
		const dispatch = this.requireDispatch();
		return {
			grant,
			origin,
			dispatch,
			fingerprint: sha([token, origin, target, dispatch]),
		};
	}

	private summary(row: ProtectedAnalysisJob) {
		return { job: row.job, state: row.state };
	}

	private async lookup(job: string) {
		const row = await this.jobs.findOneBy({ job });
		requireValid(row);
		return row;
	}

	private async update(
		job: string,
		from: AnalysisState,
		state: AnalysisState,
	) {
		const change = await this.jobs.update(
			{ job, state: from },
			{ state, sealed: null },
		);
		return change.affected === 1;
	}

	async enqueue(body: unknown) {
		only(body, ['grant']);
		const token = body.grant;
		requireValid(typeof token === 'string');
		const { grant, fingerprint, dispatch } = this.authorize(token);
		const { job } = grant;
		// Expired grants cannot be resubmitted. Sweep old receipts on each authorized admission.
		await this.jobs.delete({ expires: LessThanOrEqual(timestamp()) });
		try {
			await this.jobs.insert({
				job,
				fingerprint,
				expires: grant.exp,
				state: 'queued',
				sealed: seal(token),
			});
		} catch {
			const stored = await this.lookup(job);
			requireValid(stored.fingerprint === fingerprint);
			return this.summary(stored);
		}
		try {
			// A grant or worker can be withdrawn while the receipt is persisted.
			requireValid(this.authorize(token).fingerprint === fingerprint);
			if (dispatch === 'inline') return this.run(job);
			requireValid(
				await this.trigger.trigger(TRIGGER_TASKS.protectedAnalysis, {
					job,
				}),
			);
		} catch {
			await this.update(job, 'queued', 'denied');
		}
		return this.summary(await this.lookup(job));
	}

	private call(
		grant: Grant,
		origin: string,
		token: string,
		action: 'read' | 'return',
		body: object,
	) {
		const proof = signed(
			{
				iss: 'gauzy-ai',
				aud: 'gauzy',
				job: grant.job,
				grant: sha(token),
				action,
				digest: sha(body),
				iat: timestamp(),
			},
			'gauzy-analysis-proof',
		);
		return exchange(
			origin + '/api/integration/ai/analysis/' + action,
			{ 'X-Analysis-Proof': proof },
			body,
			grant.exp,
		);
	}

	async run(job: string) {
		requireValid(isJob(job));
		this.requireDispatch();
		const row = await this.lookup(job);
		// Claim before any read. The conditional update applies across concurrent workers and API replicas.
		if (
			row.state !== 'queued' ||
			!(await this.update(job, 'queued', 'running'))
		)
			return this.summary(await this.lookup(job));
		let terminal: AnalysisState = 'denied';
		try {
			requireValid(row.sealed);
			const token = open(row.sealed);
			const { grant, origin, fingerprint } = this.authorize(token);
			requireValid(
				job === grant.job &&
					row.fingerprint === fingerprint &&
					grant.exp === row.expires,
			);
			const input = await this.call(grant, origin, token, 'read', {
				job,
			});
			only(input, ['fields']);
			requireValid(this.authorize(token).fingerprint === fingerprint);
			const result = await this.model.evaluate(grant, input.fields);
			requireValid(this.authorize(token).fingerprint === fingerprint);
			const receipt = await this.call(grant, origin, token, 'return', {
				job,
				result,
			});
			only(receipt, ['job', 'state']);
			requireValid(receipt.job === job && receipt.state === 'returned');
			terminal = 'returned';
		} catch {
			// A failure is final. No result or upstream exception is copied into traces or a retry.
		}
		await this.update(job, 'running', terminal);
		return this.summary(await this.lookup(job));
	}
}
