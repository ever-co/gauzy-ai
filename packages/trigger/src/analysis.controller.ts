import { timingSafeEqual } from 'node:crypto';
import {
	Body,
	Controller,
	Header,
	Headers,
	HttpCode,
	Post,
	NotFoundException,
	UseGuards,
} from '@nestjs/common';
import { Public } from '@packages/core/decorators/public.decorator';
import { ExternalSchedulerGuard } from '@packages/plugin/external-scheduler.guard';
import { isJob, only, requireValid } from '@packages/auth/analysis-wire';
import { AnalysisJobs } from './analysis-jobs.service';

function serviceOnly(headers: Record<string, unknown>) {
	requireValid(
		process.env.GAUZY_ANALYSIS_ENABLED === 'true' &&
			[
				'cookie',
				'origin',
				'authorization',
				'tenant-id',
				'x-app-id',
				'x-api-key',
				'x-service-token',
			].every((name) => headers[name] === undefined),
	);
}

/** The tenant guard is deliberately replaced with dedicated proof checks for both server routes. */
@Public()
@Controller('api/protected-analysis')
export class AnalysisController {
	private readonly jobs: AnalysisJobs;

	constructor(jobs: AnalysisJobs) {
		this.jobs = jobs;
	}

	@Post('jobs')
	@HttpCode(200)
	@Header('Cache-Control', 'no-store')
	async enqueue(
		@Headers() headers: Record<string, unknown>,
		@Body() body: unknown,
	) {
		try {
			serviceOnly(headers);
			requireValid(!headers['x-analysis-worker']);
			return await this.jobs.enqueue(body);
		} catch {
			throw new NotFoundException();
		}
	}

	@Post('run')
	@HttpCode(200)
	@Header('Cache-Control', 'no-store')
	@UseGuards(ExternalSchedulerGuard)
	async run(
		@Headers() headers: Record<string, unknown>,
		@Body() body: unknown,
	) {
		try {
			serviceOnly(headers);
			const key = process.env.GAUZY_ANALYSIS_WORKER_KEY;
			const supplied = headers['x-analysis-worker'];
			requireValid(
				process.env.GAUZY_ANALYSIS_DISPATCH === 'trigger' &&
					process.env.TRIGGER_DEV_ENABLED === 'true' &&
					headers['x-scheduler'] === 'trigger-dev' &&
					key &&
					key.length >= 32 &&
					typeof supplied === 'string' &&
					Buffer.byteLength(key) === Buffer.byteLength(supplied) &&
					timingSafeEqual(Buffer.from(key), Buffer.from(supplied)),
			);
			only(body, ['job']);
			requireValid(isJob(body.job));
			return await this.jobs.run(body.job);
		} catch {
			throw new NotFoundException();
		}
	}
}
