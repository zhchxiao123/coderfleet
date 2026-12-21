// A worker lives on its project's machine. Only the controller owns the conversation.
import type { Turn, RecordValue } from './state.js';
import type { WorkspaceProject } from './conf.js';
import type { CommandKind, Reply } from './control.js';

export interface RunOptions {
  cwd?: string;
  preamble?: string;
  readOnly?: boolean;
  suggestions?: boolean;
  closeBranch?: boolean;
}
export type WorkerRef = Pick<
  Turn,
  'id' | 'projectId' | 'projectUid' | 'account' | 'launchedAt' | 'createdAt' | 'controlReady' | 'controlToken'
>;
export interface WorkerSample {
  offset: number;
  length: number;
  data: string;
  instance?: string;
  exit?: number;
  failure?: string;
  pending?: boolean;
}
export interface ControlInput {
  id: string;
  kind: CommandKind;
  payload: RecordValue;
  wait?: boolean;
}
export interface Execution {
  start(project: WorkspaceProject, turn: Turn, run: RunOptions): Promise<void>;
  sample(project: WorkspaceProject, ref: WorkerRef, offset: number): Promise<WorkerSample>;
  control(project: WorkspaceProject, ref: WorkerRef, input: ControlInput): Promise<Reply | undefined>;
  stop(project: WorkspaceProject, ref: WorkerRef): Promise<void>;
}
export class Uncertain extends Error {}
export const CHUNK = 256 * 1024;
