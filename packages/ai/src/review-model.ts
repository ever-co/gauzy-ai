import { Injectable, Optional } from '@nestjs/common';
import { PluginRegistry } from '@packages/plugin/plugin-registry.service';
import { CAPABILITY_PLUGINS } from '@packages/plugin/plugin.interface';
import { REVIEW_INSTRUCTION, REVIEW_PROMPTS } from '@packages/prompts/catalog';
import {
	assertImage,
	assertText,
	destination,
	exchange,
	type Grant,
	isId,
	only,
	requireValid,
	sha,
	validateResult,
} from '@packages/auth/analysis-wire';

const CAPABILITY = {
	proposal: CAPABILITY_PLUGINS.proposalGeneration,
	screening: CAPABILITY_PLUGINS.proposalGeneration,
	score: CAPABILITY_PLUGINS.matchScoring,
	image: CAPABILITY_PLUGINS.screenshotAnalysis,
} as const;

/** A single operator-selected deployment. Never send delegated fields through normal chat or tracing. */
@Injectable()
export class ReviewModel {
	// The schema generator loads AiModule without the application plugin registry.
	constructor(@Optional() private readonly plugins?: PluginRegistry) {}

	authorize(grant: Grant) {
		requireValid(
			this.plugins?.isEnabled(CAPABILITY[grant.purpose]) === true,
		);
		const entries: {
			tenant: string;
			org: string;
			origin: string;
			deployment: string;
			tokenEnv: string;
			vision?: boolean;
		}[] = JSON.parse(process.env.GAUZY_ANALYSIS_TARGETS || '[]');
		const matches = entries.filter(
			(row) => row.tenant === grant.tenant && row.org === grant.org,
		);
		const target = matches[0];
		requireValid(
			matches.length === 1 &&
				isId(target.deployment) &&
				/^GAUZY_ANALYSIS_MODEL_[A-Z0-9_]+$/.test(target.tokenEnv) &&
				(grant.purpose !== 'image' || target.vision === true),
		);
		const secret = process.env[target.tokenEnv];
		requireValid(
			secret &&
				secret.length >= 32 &&
				secret !== process.env.GAUZY_ANALYSIS_WORKER_KEY &&
				entries.every(
					(row) =>
						row === target ||
						((row.origin !== target.origin ||
							row.deployment !== target.deployment) &&
							process.env[row.tokenEnv] !== secret),
				),
		);
		return {
			origin: destination(target.origin),
			deployment: target.deployment,
			secret,
		};
	}

	async evaluate(grant: Grant, data: unknown) {
		const target = this.authorize(grant);
		only(data, grant.fields);
		requireValid(
			sha(data) === grant.digest &&
				grant.prompt === 'review-' + grant.purpose + '-1',
		);
		const prompt =
			REVIEW_PROMPTS[grant.prompt as keyof typeof REVIEW_PROMPTS];
		requireValid(prompt);
		let content: unknown;
		if (grant.purpose === 'image') {
			assertImage(data.image);
			content = [
				{
					type: 'image_url',
					image_url: { url: 'data:image/png;base64,' + data.image },
				},
			];
		} else {
			assertText(data.brief, 2400);
			assertText(data.profile, 200);
			if (grant.purpose === 'screening') assertText(data.question, 500);
			content = JSON.stringify(data);
		}
		const model = 'Qwen/Qwen4-35B-A3B';
		const raw = await exchange(
			target.origin + '/v1/chat/completions',
			{
				Authorization: 'Bearer ' + target.secret,
				'X-Ever-Deployment': target.deployment,
				'Idempotency-Key': grant.job,
			},
			{
				model,
				stream: false,
				max_tokens: 1024,
				messages: [
					{ role: 'system', content: REVIEW_INSTRUCTION + prompt },
					{ role: 'user', content },
				],
			},
			grant.exp,
			32000,
		);
		const response = raw as {
			model: string;
			choices: {
				finish_reason?: string;
				message: {
					content: string;
					role: string;
					tool_calls?: unknown;
					function_call?: unknown;
				};
			}[];
		};
		const answer = response?.choices?.[0]?.message?.content;
		const choice = response?.choices?.[0];
		requireValid(
			response?.model === model &&
				Array.isArray(response.choices) &&
				response.choices.length === 1 &&
				choice?.message?.role === 'assistant' &&
				choice.message.tool_calls == null &&
				choice.message.function_call == null &&
				(!choice.finish_reason || choice.finish_reason === 'stop') &&
				typeof answer === 'string' &&
				answer.length <= 6000,
		);
		const code = /^```json\r?\n([\s\S]+)\r?\n```$/.exec(answer.trim());
		const result: unknown = JSON.parse(code?.[1] ?? answer);
		validateResult(grant.purpose, result);
		return result;
	}
}
