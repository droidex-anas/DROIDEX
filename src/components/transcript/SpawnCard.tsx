import { lazy, Suspense } from 'react';
import { isTeammateSaveCall, messagedTeammate } from '../../lib/tools';
import { loadTeammateMessage } from './lazyCards';
import { stringArg, type Spawn, type SpawnsProps } from './spawns';

const ChatSpawns = lazy(() => import('./ChatSpawns'));
const TeammateMessage = lazy(loadTeammateMessage);

const isSave = ({ call }: Spawn) => isTeammateSaveCall(call);
const isWork = ({ call, result }: Spawn) =>
  (messagedTeammate(call, result) ?? stringArg(call, 'teammate')) !== undefined;

/** A teammate is someone the user knows, so what it was given reads as itself at work on it. */
export function SpawnCard({ spawns, sessionLive }: SpawnsProps) {
  const started = spawns.filter((spawn) => !isSave(spawn));
  const work = started.filter(isWork);
  const chats = started.filter((spawn) => !isWork(spawn));
  // As tall as what it stands for, so nothing below it moves.
  const draw = (spawn: Spawn, height: string) => (
    <Suspense key={spawn.call.id} fallback={<div className={height} aria-busy="true" />}>
      <TeammateMessage {...spawn} sessionLive={sessionLive} />
    </Suspense>
  );
  return (
    <>
      {spawns.filter(isSave).map((spawn) => draw(spawn, 'h-16'))}
      {/* Right under each other, so a line that goes leaves no gap. */}
      {work.length > 0 && <div>{work.map((spawn) => draw(spawn, 'h-control-md'))}</div>}
      {chats.length > 0 && (
        <Suspense fallback={<div style={{ height: 30 + 52 * chats.length }} aria-busy="true" />}>
          <ChatSpawns spawns={chats} sessionLive={sessionLive} />
        </Suspense>
      )}
    </>
  );
}
