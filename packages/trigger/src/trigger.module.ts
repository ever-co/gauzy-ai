import { TypeOrmModule } from '@nestjs/typeorm';
import { ProtectedAnalysisJob } from '@packages/entities/protectedAnalysisJob.entity';
import { ReviewModel } from '@packages/ai/review-model';
import { AnalysisJobs } from './analysis-jobs.service';
import { AnalysisController } from './analysis.controller';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TriggerService } from './trigger.service';
import config, { ConfigurationService } from '@packages/config';

/**
 * Trigger.dev integration: configures the SDK when `TRIGGER_DEV_ENABLED=true` so the API can
 * trigger event tasks. The tasks themselves (src/trigger) run on Trigger.dev workers; when
 * disabled, the in-process SchedulerService (packages/ops) runs the periodic jobs.
 */
@Module({
	controllers: [AnalysisController],
	imports: [TypeOrmModule.forFeature([ProtectedAnalysisJob]), ConfigModule.forRoot({ load: [config] })],
	providers: [ConfigurationService, TriggerService, ReviewModel, AnalysisJobs],
	exports: [TriggerService],
})
export class TriggerModule {}
