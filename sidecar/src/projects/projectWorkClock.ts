import type { ServerEvent } from '@droidex/protocol';
import type { Project } from './types.js';

/**
 * How long a project has spent working: the stretches in which its lead or any
 * of its threads is mid-turn. Days with nothing running never count, and nor
 * does a turn stopped on an approval or a question. A running stretch is held
 * in memory and only saved once it settles, so a sidecar that dies mid-turn
 * loses that stretch instead of counting the time it was down.
 */
export class ProjectWorkClock {
  private readonly since = new WeakMap<Project, number>();

  /** True when the project started or stopped working. */
  update(project: Project, working: boolean, now: number): boolean {
    const since = this.since.get(project);
    if (working === (since !== undefined)) return false;
    if (since === undefined) {
      this.since.set(project, now);
    } else {
      this.settle(project, since, now);
      this.since.delete(project);
    }
    return true;
  }

  /** When the running stretch began, while one is running. */
  workingSince(project: Project): number | undefined {
    return this.since.get(project);
  }

  /** Banks every running stretch so far, before a save that must keep it. */
  settleAll(projects: Iterable<Project>, now: number): void {
    for (const project of projects) {
      const since = this.since.get(project);
      if (since === undefined) continue;
      this.settle(project, since, now);
      this.since.set(project, now);
    }
  }

  private settle(project: Project, since: number, now: number): void {
    project.workedMs = (project.workedMs ?? 0) + Math.max(0, now - since);
  }
}

/** The conversation an event can start or stop working, for the events that can. */
export function workChangeSession(event: ServerEvent): string | undefined {
  switch (event.type) {
    case 'session.updated':
      return event.session.appSessionId;
    // A question answered in its own chat settles without an event; the turn's
    // next event is the first sign that it carries on.
    case 'event.appended':
      return event.event.appSessionId;
    case 'approval.requested':
      return event.request.appSessionId;
    case 'question.requested':
      return event.question.appSessionId;
    case 'secret.requested':
      return event.request.appSessionId;
    case 'secret.run_requested':
      return event.run.appSessionId;
    case 'session.closed':
    case 'interaction.cancelled':
    case 'question.answered':
      return event.appSessionId;
    default:
      return undefined;
  }
}
