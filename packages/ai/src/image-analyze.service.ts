/// <reference types="multer" />
import { ForbiddenException, Injectable } from '@nestjs/common';
import type { ConfigurationService } from '@packages/config';
import type { PluginSwitch } from '@packages/plugin/plugin.interface';
import type { OpenAIService } from './openai/openai.service';

function denyImageAnalysis(): Promise<never> {
	return Promise.resolve().then(() => {
		throw new ForbiddenException('Use an approved image review.');
	});
}

/**
 * @deprecated Existing imports must fail closed. Neither an upload nor a URL carries the
 * employee's image approval. Use the signed protected-analysis job and its review flow.
 */
@Injectable()
export class ImageAnalyzeService {
	// Legacy callers still supply credentials. Explicitly discard these arguments without
	// inspecting them, attaching them to the exception or retaining them on the instance.
	constructor(
		...dependencies: [ConfigurationService, OpenAIService, PluginSwitch?]
	) {
		void dependencies;
	}

	public analyzeImages(files: Express.Multer.File[]): Promise<never> {
		void files;
		return denyImageAnalysis();
	}

	public analyzeImageUrls(urls: string[]): Promise<never> {
		void urls;
		return denyImageAnalysis();
	}
}
