import { Inject, Injectable } from '@nestjs/common';
import { DATABASE_CONNECTION, type DatabaseConnection } from '@/infrastructure/database';
import { agentRuns } from '@/modules/agent/schemas/agent.schema';
import { eq, sql, and } from 'drizzle-orm';

@Injectable()
export class AgentRunRepository {
  constructor(@Inject(DATABASE_CONNECTION) private readonly db: DatabaseConnection) {}

  create(data: {
    id: string;
    sessionId: string;
    parentRunId?: string;
    agentId?: string;
    traceId?: string;
    status?: string;
    triggerType?: string;
    model?: string;
    provider?: string;
    startedAt?: string;
    metadata?: Record<string, unknown>;
  }) {
    return this.db
      .insert(agentRuns)
      .values({
        id: data.id,
        sessionId: data.sessionId,
        parentRunId: data.parentRunId,
        agentId: data.agentId,
        traceId: data.traceId,
        status: data.status || 'running',
        triggerType: data.triggerType || 'http',
        model: data.model,
        provider: data.provider,
        startedAt: data.startedAt || new Date().toISOString(),
        metadata: data.metadata,
      })
      .returning()
      .get();
  }

  /**
   * Create a run row only if it does not exist yet. Sub-agent runs are first
   * observed through the bus (run.started) and may race with another listener;
   * idempotent insertion keeps lineage durable without double rows.
   */
  createIfAbsent(data: {
    id: string;
    sessionId: string;
    parentRunId?: string;
    agentId?: string;
    traceId?: string;
    status?: string;
    triggerType?: string;
    model?: string;
    provider?: string;
    startedAt?: string;
    metadata?: Record<string, unknown>;
  }) {
    return this.db
      .insert(agentRuns)
      .values({
        id: data.id,
        sessionId: data.sessionId,
        parentRunId: data.parentRunId,
        agentId: data.agentId,
        traceId: data.traceId,
        status: data.status || 'running',
        triggerType: data.triggerType || 'http',
        model: data.model,
        provider: data.provider,
        startedAt: data.startedAt || new Date().toISOString(),
        metadata: data.metadata,
      })
      .onConflictDoNothing()
      .returning()
      .get();
  }

  update(id: string, data: {
    status?: string;
    inputTokens?: number;
    outputTokens?: number;
    reasoningTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    totalTokens?: number;
    totalCost?: number;
    durationMs?: number;
    toolCallsCount?: number;
    errorMessage?: string | null;
    stopReason?: string | null;
    completedAt?: string;
    metadata?: Record<string, unknown>;
  }) {
    return this.db
      .update(agentRuns)
      .set(data)
      .where(eq(agentRuns.id, id))
      .returning()
      .get();
  }

  findById(id: string) {
    return this.db
      .select()
      .from(agentRuns)
      .where(eq(agentRuns.id, id))
      .get();
  }

  findBySessionId(sessionId: string) {
    return this.db
      .select()
      .from(agentRuns)
      .where(eq(agentRuns.sessionId, sessionId))
      .orderBy(sql`${agentRuns.createdAt} DESC`)
      .all();
  }

  /**
   * Latest run still marked 'running' for the session. Call cleanupStaleRuns
   * first so a zombie row can't block the session forever.
   */
  findActiveBySessionId(sessionId: string) {
    return this.db
      .select()
      .from(agentRuns)
      .where(
        and(eq(agentRuns.sessionId, sessionId), eq(agentRuns.status, 'running')),
      )
      .orderBy(sql`${agentRuns.startedAt} DESC`)
      .limit(1)
      .get();
  }

  /** All runs still marked 'running' (boot recovery / resumable discovery). */
  findRunning() {
    return this.db
      .select()
      .from(agentRuns)
      .where(eq(agentRuns.status, 'running'))
      .orderBy(sql`${agentRuns.startedAt} DESC`)
      .all();
  }

  /** Latest interrupted run for a session (offered to the UI for Resume). */
  findInterruptedBySessionId(sessionId: string) {
    return this.db
      .select()
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.sessionId, sessionId),
          eq(agentRuns.status, 'interrupted'),
        ),
      )
      .orderBy(sql`${agentRuns.startedAt} DESC`)
      .limit(1)
      .get();
  }

  /**
   * Boot reconciliation: a row still 'running' at startup is a crash remnant.
   * Mark it interrupted so it no longer blocks the session but stays resumable.
   */
  interruptAllRunning(reason = 'Interrupted by restart') {
    return this.db
      .update(agentRuns)
      .set({
        status: 'interrupted',
        errorMessage: reason,
        stopReason: 'interrupted',
        completedAt: sql`datetime('now')`,
        durationMs: sql`CAST((julianday('now') - julianday(${agentRuns.startedAt})) * 86400000 AS INTEGER)`,
      })
      .where(eq(agentRuns.status, 'running'))
      .run();
  }

  /** Move an interrupted run back to live before the kernel resumes it. */
  markRunning(id: string) {
    return this.db
      .update(agentRuns)
      .set({
        status: 'running',
        errorMessage: null,
        stopReason: null,
        completedAt: null,
        durationMs: null,
        startedAt: new Date().toISOString(),
      })
      .where(eq(agentRuns.id, id))
      .run();
  }

  /** A newer run supersedes stale interrupted runs in the same session. */
  dismissInterruptedForSession(
    sessionId: string,
    reason = 'Superseded by a newer run',
  ) {
    return this.db
      .update(agentRuns)
      .set({
        status: 'cancelled',
        errorMessage: reason,
        stopReason: 'superseded',
        completedAt: sql`datetime('now')`,
      })
      .where(
        and(
          eq(agentRuns.sessionId, sessionId),
          eq(agentRuns.status, 'interrupted'),
        ),
      )
      .run();
  }

  incrementToolCallsCount(id: string) {
    return this.db
      .update(agentRuns)
      .set({
        toolCallsCount: sql`COALESCE(${agentRuns.toolCallsCount}, 0) + 1`,
      })
      .where(eq(agentRuns.id, id))
      .run();
  }

  cleanupStaleRuns(sessionId: string, staleThresholdMs = 5 * 60 * 1000) {
    const threshold = new Date(Date.now() - staleThresholdMs).toISOString();
    // Only mark stale if NO run_events activity in the window — a long LM Studio
    // generation can exceed 5 min wall-clock while still actively streaming tokens.
    // Checking startedAt alone false-fails live runs (green check + "stale" leftover).
    return this.db
      .update(agentRuns)
      .set({
        status: 'failed',
        errorMessage: 'Run timed out (stale)',
        completedAt: sql`datetime('now')`,
        durationMs: sql`CAST((julianday('now') - julianday(${agentRuns.startedAt})) * 86400000 AS INTEGER)`,
        stopReason: 'stale_timeout',
      })
      .where(
        sql`${agentRuns.sessionId} = ${sessionId}
            AND ${agentRuns.status} = 'running'
            AND ${agentRuns.startedAt} < ${threshold}
            AND NOT EXISTS (
              SELECT 1 FROM run_events re
              WHERE re.run_id = ${agentRuns.id}
                AND re.occurred_at >= ${threshold}
            )
            -- A run blocked on human input is not stale: killing it drops the
            -- pending question/approval the user is about to answer.
            AND NOT EXISTS (
              SELECT 1 FROM hitl_requests hr
              WHERE hr.run_id = ${agentRuns.id}
                AND hr.status = 'pending'
            )`
      )
      .run();
  }

  /** Clear stale errorMessage when a later completeRun overwrites status. */
  clearErrorMessage(id: string) {
    return this.db
      .update(agentRuns)
      .set({ errorMessage: null, stopReason: null })
      .where(eq(agentRuns.id, id))
      .run();
  }
}
