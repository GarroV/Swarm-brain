// Persistent writers save source content first. The entries trigger atomically enqueues its
// current version; the product background tick is the only persistent indexing worker.
export function deferredEmbedding(..._args: unknown[]): Promise<null> {
  return Promise.resolve(null);
}
