import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Deployment adds an empty receipt table. Existing jobs and workflows are unchanged. */
export class ProtectedAnalysis1797450000000 implements MigrationInterface {
	name = 'ProtectedAnalysis1797450000000';

	async up(runner: QueryRunner) {
		await runner.query(`CREATE TABLE IF NOT EXISTS "protected_analysis_job" (
			"job" varchar(36) PRIMARY KEY,
			"fingerprint" varchar(64) NOT NULL,
			"state" varchar(16) NOT NULL,
			"expires" integer NOT NULL,
			"sealed" text
		)`);
	}

	async down(runner: QueryRunner) {
		await runner.query('DROP TABLE IF EXISTS "protected_analysis_job"');
	}
}
