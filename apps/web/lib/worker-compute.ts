/**
 * Runs the key work in a worker so the page stays alive while it signs. A
 * browser that cannot start the worker does the work on the page instead.
 */

import { type Compute, inlineCompute, setCompute } from '@tenzro/keys';

interface Job {
  resolve(value: never): void;
  reject(error: Error): void;
  inline(): Promise<unknown>;
}

let started = false;

export function startSigningWorker(): void {
  if (started || typeof Worker === 'undefined') return;
  started = true;
  let worker: Worker;
  try {
    worker = new Worker(new URL('./sign.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return;
  }
  const jobs = new Map<number, Job>();
  let next = 0;
  worker.onmessage = (e: MessageEvent) => {
    const job = jobs.get(e.data.id);
    if (!job) return;
    jobs.delete(e.data.id);
    if (e.data.error) job.reject(new Error(e.data.error));
    else job.resolve(e.data.result as never);
  };
  worker.onerror = () => {
    // The worker did not load: finish what waits here, and stay here.
    setCompute(inlineCompute);
    worker.terminate();
    for (const job of jobs.values()) job.inline().then(job.resolve as never, job.reject);
    jobs.clear();
  };
  const run = <T>(op: string, args: unknown[], inline: () => Promise<T>) =>
    new Promise<T>((resolve, reject) => {
      const id = next++;
      jobs.set(id, { resolve: resolve as Job['resolve'], reject, inline });
      worker.postMessage({ id, op, args });
    });
  const compute: Compute = {
    publicKeys: (prf, label) =>
      run('publicKeys', [prf, label], () => inlineCompute.publicKeys(prf, label)),
    sign: (request) => run('sign', [request], () => inlineCompute.sign(request)),
  };
  setCompute(compute);
}
