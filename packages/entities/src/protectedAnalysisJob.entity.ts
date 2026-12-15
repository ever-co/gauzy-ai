import { Column, Entity, PrimaryColumn } from 'typeorm';

export type AnalysisState = 'queued' | 'running' | 'returned' | 'denied';

/** A short-lived execution receipt. Source data and generated answers never enter the queue or this table. */
@Entity('protected_analysis_job')
export class ProtectedAnalysisJob {
	@PrimaryColumn({ type: 'varchar', length: 36 }) job: string;
	@Column({ type: 'varchar', length: 64 }) fingerprint: string;
	@Column({ type: 'varchar', length: 16 }) state: AnalysisState;
	@Column({ type: 'integer' }) expires: number;
	@Column({ type: 'text', nullable: true }) sealed: string | null;
}
